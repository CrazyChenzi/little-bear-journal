// Cloudflare module Worker. For Pages direct uploads, name this file _worker.js.
const webOrigin = 'https://crazychenzi.github.io';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const header = {
  'Access-Control-Allow-Origin': webOrigin,
  'Access-Control-Allow-Headers':'Authorization, Content-Type',
  'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
  'Access-Control-Max-Age':'3600',
  'Cache-Control':'private, no-store',
  'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer',
  'Vary':'Origin'
};
function reply(data,status=200){return Response.json(data,{status,headers:header})}
async function digest(text){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}
let initialized;
function setup(db){
  if(!initialized)initialized=db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, id TEXT NOT NULL,
      version INTEGER NOT NULL, operation TEXT NOT NULL, fingerprint TEXT NOT NULL, box TEXT,
      UNIQUE(room,id,version), UNIQUE(room,operation))`),
    db.prepare('CREATE INDEX IF NOT EXISTS events_visible ON events(room,seq) WHERE box IS NOT NULL')
  ]).catch(error=>{initialized=null;throw error});
  return initialized;
}
async function readChange(request){
  const reader=request.body?.getReader();
  if(!reader)return null;
  let size=0,text='';
  const decoder=new TextDecoder();
  for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    size+=value.byteLength;
    if(size>14000){await reader.cancel();return null}
    text+=decoder.decode(value,{stream:true});
  }
  try{return JSON.parse(text+decoder.decode())}catch{return null}
}
async function handle(request,db){
  const url=new URL(request.url),origin=request.headers.get('Origin');
  if(url.pathname!=='/journal')return reply({error:'route'},404);
  if(origin && origin!==webOrigin)return reply({error:'origin'},403);
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers:header});
  if(!['GET','POST'].includes(request.method))return reply({error:'method'},405);
  const auth=/^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('Authorization')||'');
  if(!auth)return reply({error:'authorization'},401);
  if(!db)return reply({error:'storage unavailable'},503);
  const room=await digest(auth[1]);
  await setup(db);
  if(request.method==='GET'){
    const cursor=Number(url.searchParams.get('after')||0);
    if(!Number.isSafeInteger(cursor)||cursor<0)return reply({error:'cursor'},400);
    const {results}=await db.prepare(
      'SELECT seq,id,version,box FROM events WHERE room=? AND seq>? AND box IS NOT NULL ORDER BY seq LIMIT 100'
    ).bind(room,cursor).all();
    return reply({rows:results});
  }
  const change=await readChange(request);
  if(!change||!uuid.test(change.id)||!uuid.test(change.operation)||!Number.isSafeInteger(change.base)||change.base<0||
    typeof change.box!=='string'||!/^[A-Za-z0-9_-]{38,12000}$/.test(change.box))return reply({error:'fields'},400);
  const {id,operation,base,box}=change;
  const fingerprint=await digest(box);
  // The version check, update, removal of superseded ciphertext and retry receipt are atomic.
  const [, , receipt]=await db.batch([
    db.prepare(`INSERT OR IGNORE INTO events(room,id,version,operation,fingerprint,box)
      SELECT ?,?,?,?,?,? WHERE COALESCE((SELECT MAX(version) FROM events WHERE room=? AND id=?),0)=?`)
      .bind(room,id,base+1,operation,fingerprint,box,room,id,base),
    db.prepare(`UPDATE events SET box=NULL WHERE room=? AND id=? AND version=? AND box IS NOT NULL
      AND EXISTS(SELECT 1 FROM events WHERE room=? AND id=? AND version=? AND operation=? AND fingerprint=?)`)
      .bind(room,id,base,room,id,base+1,operation,fingerprint),
    db.prepare('SELECT seq,id,version,fingerprint FROM events WHERE room=? AND operation=?').bind(room,operation)
  ]);
  const row=receipt.results[0];
  if(!row||row.id!==id||row.version!==base+1||row.fingerprint!==fingerprint)return reply({error:'conflict'},409);
  return reply({seq:row.seq});
}
export default {
  async fetch(request,env){
    try{return await handle(request,env.JOURNAL)}
    catch{return reply({error:'storage unavailable'},503)}
  }
};
