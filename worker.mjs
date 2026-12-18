// The public frontend sends a derived room credential and encrypted entries.
// Only an invitation contains the separate key needed to decrypt those entries.
const allowedOrigin = 'https://crazychenzi.github.io';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const envelope = /^[A-Za-z0-9_-]{38,12000}$/;

function json(data, status = 200) {
  return Response.json(data, {status});
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const headers = {
      'Access-Control-Allow-Origin': allowedOrigin,
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Max-Age': '3600',
      'Cache-Control': 'no-store', 'Vary': 'Origin'
    };
    const url = new URL(request.url);
    if (origin && origin !== allowedOrigin) return json({error:'origin'}, 403);
    if (url.pathname !== '/journal') return json({error:'route'}, 404);
    if (request.method === 'OPTIONS') return new Response(null, {status:204, headers});
    if (!['GET','POST'].includes(request.method)) return new Response(null,{status:405,headers});
    const auth = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('Authorization') || '');
    if (!auth) return new Response(null, {status:401, headers});
    const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(auth[1]));
    const room = Array.from(new Uint8Array(digest), x=>x.toString(16).padStart(2,'0')).join('');
    const stub = env.FAMILIES.get(env.FAMILIES.idFromName(room));
    const result = await stub.fetch(request);
    return new Response(result.body,{status:result.status,headers:{...headers,'Content-Type':'application/json'}});
  }
};

export class FamilyJournal {
  constructor(ctx) {
    this.sql=ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, version INTEGER NOT NULL,
      operation TEXT NOT NULL UNIQUE, box TEXT NOT NULL, UNIQUE (id,version))`);
  }
  async fetch(request) {
    if (request.method==='GET') {
      const cursor=Number(new URL(request.url).searchParams.get('after')||0);
      if(!Number.isSafeInteger(cursor)||cursor<0) return json({error:'cursor'},400);
      const rows=this.sql.exec('SELECT seq,id,version,box FROM events WHERE seq>? ORDER BY seq LIMIT 100',cursor).toArray();
      return json({rows});
    }
    const reader=request.body?.getReader();
    if(!reader)return json({error:'body'},400);
    const decoder=new TextDecoder();
    let size=0,body='';
    for(;;){
      const part=await reader.read();
      if(part.done)break;
      size+=part.value.byteLength;
      if(size>14000){await reader.cancel();return json({error:'size'},413)}
      body+=decoder.decode(part.value,{stream:true});
    }
    let data;
    try{data=JSON.parse(body+decoder.decode())}catch{return json({error:'json'},400)}
    if(!data || !uuid.test(data.id)||!uuid.test(data.operation)||!Number.isSafeInteger(data.base)||data.base<0||
       typeof data.box!=='string'||!envelope.test(data.box))return json({error:'fields'},400);
    // No await between the lookup and insert: all writers for the family use this object.
    const previous=this.sql.exec('SELECT seq,id,version,box FROM events WHERE operation=?',data.operation).toArray()[0];
    if(previous){
      if(previous.id===data.id&&previous.version===data.base+1&&previous.box===data.box)return json({seq:previous.seq});
      return json({error:'conflict'},409);
    }
    const latest=this.sql.exec('SELECT version FROM events WHERE id=? ORDER BY version DESC LIMIT 1',data.id).toArray()[0];
    if((latest?.version??0)!==data.base)return json({error:'conflict'},409);
    const saved=this.sql.exec('INSERT INTO events(id,version,operation,box) VALUES(?,?,?,?) RETURNING seq',
      data.id,data.base+1,data.operation,data.box).toArray()[0];
    return json(saved);
  }
}
