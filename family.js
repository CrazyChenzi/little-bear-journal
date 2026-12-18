'use strict';
const api=window.familyCloudOrigin?new URL('/journal',window.familyCloudOrigin).href:null;
const savedFamilyKey='little-bear:family-key';
const familyModeKey='little-bear:family-mode';
const keyPattern=/^[A-Za-z0-9_-]{43}$/;
const utf8=new TextEncoder();
function pack(bytes){return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')}
function unpack(text){
  return Uint8Array.from(atob(text.replaceAll('-','+').replaceAll('_','/')),ch=>ch.charCodeAt(0));
}
async function makeFamily(secret){
  const seed=await crypto.subtle.importKey('raw',unpack(secret),'HKDF',false,['deriveBits','deriveKey']);
  const params=name=>({name:'HKDF',hash:'SHA-256',salt:utf8.encode('little-bear:v1'),info:utf8.encode(name)});
  const access=await crypto.subtle.deriveBits(params('access'),seed,256);
  const auth=Array.from(new Uint8Array(access),n=>n.toString(16).padStart(2,'0')).join('');
  const key=await crypto.subtle.deriveKey(params('encryption'),seed,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  return {secret,auth,key,cursor:0,items:new Map(),reading:null,online:false,timer:null};
}
function cipherParams(id,version,iv){return {name:'AES-GCM',iv,additionalData:utf8.encode(id+'@'+version)}}
async function sealEntry(book,id,version,entry){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const bits=await crypto.subtle.encrypt(cipherParams(id,version,iv),book.key,utf8.encode(JSON.stringify(entry)));
  const box=new Uint8Array(12+bits.byteLength);box.set(iv);box.set(new Uint8Array(bits),12);return pack(box);
}
async function openEntry(book,event){
  const bytes=unpack(event.box);
  const bits=await crypto.subtle.decrypt(cipherParams(event.id,event.version,bytes.slice(0,12)),book.key,bytes.slice(12));
  const value=JSON.parse(new TextDecoder().decode(bits));
  if(value===null)return null;
  if(value.id!==event.id || !Object.hasOwn(names,value.type)||typeof value.note!=='string'||
     typeof value.time!=='string'||typeof value.day!=='string'||
     (['milk','temp'].includes(value.type)&&!Number.isFinite(value.value)))throw Error('invalid entry');
  return {...value,version:event.version};
}
function familyMessage(message=''){
  $('family-error').hidden=!message;$('family-error').textContent=message;
}
function remember(name,value){
  try{if(value===null)localStorage.removeItem(name);else localStorage.setItem(name,value);return true}catch{return false}
}
function recall(name){try{return localStorage.getItem(name)}catch{return null}}
function updateFamilyControls(){
  const active=!!family,known=keyPattern.test(recall(savedFamilyKey)||'');
  $('create-family').hidden=active||!api;
  $('join-family').hidden=active||!api;
  $('invite-family').hidden=!active;$('local-mode').hidden=!active;
  $('resume-family').hidden=active||!known||!api;
  $('forget-family').hidden=!(active||known);
  $('family-copy').textContent=active?'邀请链接含有家庭密钥。持有链接的人都能查看和修改记录。请私下发给家人，并在共享设备上使用后移除本机邀请。':
    api?'家庭手记会加密保存到云端。新建后，把邀请链接发给家人即可共同记录。已有的本机记录仍保存在此设备。':
    '本机记录保存在当前浏览器。家庭云存储正在等待部署。';
}
$('family-button').onclick=()=>{
  familyMessage();$('manual-invite').hidden=true;updateFamilyControls();openDialog($('family-dialog'));
};
$('join-family').onclick=()=>{
  familyMessage();$('join-form').hidden=false;$('join-link').focus();
};
$('family-dialog').addEventListener('close',()=>{
  $('join-form').hidden=true;$('join-link').value='';
});
$('join-form').onsubmit=event=>{
  event.preventDefault();
  let secret;
  try{
    const link=new URL($('join-link').value.trim());
    const home=new URL('./',location.href);
    if(link.origin!==home.origin||![home.pathname,home.pathname+'index.html'].includes(link.pathname))throw Error();
    secret=new URLSearchParams(link.hash.slice(1)).get('family');
    if(!keyPattern.test(secret||''))throw Error();
  }catch{familyMessage('请粘贴家人通过「复制家庭邀请链接」发来的完整链接。');return}
  enterFamily(secret);
};
function statusFamily(book,online){
  if(family!==book)return;
  book.online=online;$('local-status').textContent=online?'家庭同步':'等待同步';
  $('storage-warning').hidden=online;
  if(!online)$('storage-warning').textContent='暂时无法同步家庭手记。请检查网络，连接恢复后会自动重试。';
}
async function callCloud(book,url,options={}){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),15000);
  try{
    const response=await fetch(url,{...options,cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',
      signal:controller.signal,headers:{Authorization:'Bearer '+book.auth,...options.headers}});
    if(!response.ok){const error=new Error('cloud');error.status=response.status;throw error}
    return await response.json();
  }finally{clearTimeout(timer)}
}
async function pullChanges(book){
  let rows;
  do{
    ({rows}=await callCloud(book,api+'?after='+book.cursor));
    if(family!==book)return;
    for(const event of rows){
      const item=await openEntry(book,event);
      if(family!==book)return;
      if(item)book.items.set(event.id,item);else book.items.delete(event.id);
      book.cursor=event.seq;
    }
  }while(rows.length===100);
  if(family===book){records=Array.from(book.items.values());render();statusFamily(book,true)}
}
function syncFamily(book){
  if(family!==book)return Promise.resolve();
  if(!book.reading){
    book.reading=pullChanges(book).catch(error=>{statusFamily(book,false);throw error}).finally(()=>{book.reading=null});
  }
  return book.reading;
}
function scheduleFamily(book,delay=6000){
  clearTimeout(book.timer);
  if(family!==book||document.hidden)return;
  book.timer=setTimeout(async()=>{
    try{await syncFamily(book)}catch{}
    scheduleFamily(book,book.online?6000:15000);
  },delay);
}
let switching=false;
async function enterFamily(secret){
  if(switching || !api || !keyPattern.test(secret))return;
  switching=true;
  try{
    const book=await makeFamily(secret);
    if(family)clearTimeout(family.timer);
    family=book;records=[];render();$('local-status').textContent='正在同步';
    $('storage-warning').hidden=true;
    const retained=remember(savedFamilyKey,secret)&&remember(familyModeKey,'on');
    if(retained&&location.hash.startsWith('#family='))history.replaceState(null,'',location.pathname+location.search);
    $('family-dialog').close();scheduleFamily(book);
    try{await syncFamily(book)}catch{}
    if(!retained)toast('请保留邀请链接，以便下次打开');
  }catch{familyMessage('当前浏览器无法打开加密手记。请使用支持 HTTPS 的现代浏览器。')}
  finally{switching=false;updateFamilyControls()}
}
$('create-family').onclick=()=>enterFamily(pack(crypto.getRandomValues(new Uint8Array(32))));
$('resume-family').onclick=()=>enterFamily(recall(savedFamilyKey));
$('local-mode').onclick=()=>{
  if(family)clearTimeout(family.timer);
  family=null;remember(familyModeKey,null);$('family-dialog').close();refresh();updateFamilyControls();
};
$('forget-family').onclick=()=>{
  if(family)clearTimeout(family.timer);
  family=null;lastSubmission=null;
  $('invite-value').value='';$('manual-invite').hidden=true;
  remember(savedFamilyKey,null);remember(familyModeKey,null);
  if(location.hash.startsWith('#family='))history.replaceState(null,'',location.pathname+location.search);
  $('family-dialog').close();refresh();updateFamilyControls();toast('已从此设备退出家庭手记');
};
$('invite-family').onclick=async()=>{
  if(!family)return;
  const link=new URL('./',location.href);link.hash='family='+family.secret;
  try{await navigator.clipboard.writeText(link.href);toast('家庭邀请链接已复制');$('family-dialog').close()}
  catch{$('manual-invite').hidden=false;$('invite-value').value=link.href;$('invite-value').select()}
};
let saving=false, lastSubmission=null;
async function saveFamilyEntry(entry){
  if(saving||!family)return;
  saving=true;const book=family,id=draftId,base=editing?JSON.parse(original).version:0;
  const signature=JSON.stringify([id,base,entry]);formError('');
  const controls=$('entry-form').querySelectorAll('button');
  controls.forEach(btn=>{btn.disabled=true});
  function preventClose(event){event.preventDefault()}
  $('editor').addEventListener('cancel',preventClose);
  try{
    if(!lastSubmission||lastSubmission.signature!==signature||lastSubmission.book!==book){
      const box=await sealEntry(book,id,base+1,entry);
      lastSubmission={book,signature,payload:{id,base,box,operation:crypto.randomUUID()}};
    }
    const result=await callCloud(book,api,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(lastSubmission.payload)});
    // A poll already in flight may have begun before the write.
    if(book.reading)await book.reading.catch(()=>{});
    if(family!==book)return;
    if(entry){selectedDay=entry.day;if($('filter').value!==entry.type)$('filter').value='all'}
    if(book.cursor<result.seq){
      if(entry)book.items.set(id,{...entry,version:base+1});else book.items.delete(id);
    }
    records=Array.from(book.items.values());render();
    $('editor').close();toast(entry?'已保存到家庭手记':'家庭记录已删除');lastSubmission=null;
    if(book.cursor<result.seq)await syncFamily(book).catch(()=>{});
  }catch(error){
    if(error.status===409){formError('家人已经修改了这条记录。请关闭后查看最新内容，再决定是否修改。');await syncFamily(book).catch(()=>{})}
    else{formError('还未确认保存结果。请检查网络后重试，重复提交会自动合并。');statusFamily(book,false)}
  }finally{
    controls.forEach(btn=>{btn.disabled=false});saving=false;$('editor').removeEventListener('cancel',preventClose);
  }
}
function resumeSync(){
  const book=family;
  if(!book)return;
  clearTimeout(book.timer);
  if(!document.hidden){syncFamily(book).catch(()=>{});scheduleFamily(book)}
}
document.addEventListener('visibilitychange',resumeSync);
window.addEventListener('online',resumeSync);
const invited=new URLSearchParams(location.hash.slice(1)).get('family');
if(api&&keyPattern.test(invited||''))enterFamily(invited);
else if(api&&recall(familyModeKey)==='on'&&keyPattern.test(recall(savedFamilyKey)||''))enterFamily(recall(savedFamilyKey));
