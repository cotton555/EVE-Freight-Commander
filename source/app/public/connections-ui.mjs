const host=document.querySelector('.view[data-view="esi"]');
const esc=v=>String(v??'未知').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
if(host){
 const section=document.createElement('section');section.className='card';section.innerHTML='<div class="card-head"><div><h2>已保存的角色授权</h2><p class="muted">凭证仅在本机保存；按您的设置使用明文存储，访问令牌到期由服务器自动刷新。</p></div><button id="addSavedCharacter">＋ 添加角色</button></div><p id="savedConnectionNotice" role="status"></p><div id="savedConnections" class="connection-cards"></div>';host.append(section);
 const $=id=>document.getElementById(id);
 async function api(path,post=false){const r=await fetch(path,post?{method:'POST',headers:{'X-Courier-Request':'1'}}:{}),v=await r.json();if(!r.ok)throw Error(v.error||'请求失败');return v;}
 let connections=[],batchBusy=false,currentBatch=null;
 const entry=$('addSavedCharacter');
 entry.textContent='在 Chrome 批量授权';
 const resume=document.createElement('button'),cancel=document.createElement('button');
 for(const button of [resume,cancel]){button.type='button';button.className='ghost';button.hidden=true;}
 resume.textContent='重新打开 Chrome';cancel.textContent='取消批次';
 entry.after(resume,cancel);
 function showBatch(batch){
  currentBatch=batch;batchBusy=!!batch;entry.disabled=batchBusy;
  resume.hidden=cancel.hidden=!batch;
 }
 resume.onclick=()=>void batchRequest({...currentBatch,action:'reopen'}).catch(error=>notice.textContent=error.message);
 cancel.onclick=async()=>{
  try{
   await batchRequest({...currentBatch,action:'cancel'});
   sessionStorage.removeItem('eve-auth-batch');showBatch(null);notice.textContent='批次已取消。';
  }catch(error){notice.textContent=error.message;}
 };
 const notice=$('savedConnectionNotice');
 async function batchRequest(body){
  const response=await fetch('/api/auth-batch',{method:'POST',headers:{'X-Courier-Request':'1','Content-Type':'application/json'},body:JSON.stringify(body)});
  const data=await response.json();
  if(!response.ok)throw Error(data.error||'批量授权失败');
  return data;
 }
 async function pollBatch(batch){
  if(batch!==currentBatch)return;
  try{
   const result=await batchRequest(batch);
   if(batch!==currentBatch)return;
   if(result.finished){
    sessionStorage.removeItem('eve-auth-batch');
    notice.textContent='已导入 '+result.count+' 个角色';
    location.reload();return;
   }
   notice.textContent='Chrome 待导入 '+result.count+' 个角色。完成后将在这里显示。';
  }catch(error){
   if(batch!==currentBatch)return;
   notice.textContent=error.message;
   if(/过期|当前会话/.test(error.message)){sessionStorage.removeItem('eve-auth-batch');showBatch(null);return;}
  }
  setTimeout(()=>void pollBatch(batch),1500);
 }
 async function beginBatch(){
  if(batchBusy)return;
  batchBusy=true;entry.disabled=true;
  try{
   const batch=await batchRequest({action:'start'});
   sessionStorage.setItem('eve-auth-batch',JSON.stringify(batch));
   showBatch(batch);void pollBatch(batch);
  }catch(error){batchBusy=false;entry.disabled=false;notice.textContent=error.message;}
 }
 $('login').onclick=beginBatch;
 entry.onclick=beginBatch;
 try{
  const batch=JSON.parse(sessionStorage.getItem('eve-auth-batch')||'null');
  if(batch){showBatch(batch);void pollBatch(batch);}
 }catch{}
 async function load(){try{const d=await api('/api/connections');connections=d.connections;entry.disabled=batchBusy||!d.configured;$('savedConnections').innerHTML=connections.map(c=>`<article class="card"><h3>${esc(c.name)} ${c.id===d.active?'<span class="badge">当前角色</span>':''}</h3><small>Character ID ${c.characterId}</small><p>${c.status==='reauthorize'?'需要重新授权':'已保存连接 · 按需刷新'}</p>${c.reason?`<p>${esc(c.reason)}</p>`:''}<details><summary>已授予权限 · ${c.scopes.length}</summary>${c.scopes.map(scope=>`<small>${esc(scope)}</small>`).join('')}</details><div class="actions"><button class="ghost sm" data-connection="${c.id}" data-action="activate" ${c.id===d.active?'disabled':''}>切换角色</button><button class="ghost sm" data-connection="${c.id}" data-action="status">检查连接</button><button class="ghost sm" data-connection="${c.id}" data-action="disconnect">解绑</button></div></article>`).join('')||'<p class="muted">尚无保存的角色。首次升级后需授权一次，后续自动恢复；不会删除原有运输档案或装箱记录。</p>';}catch(e){$('savedConnectionNotice').textContent=e.message;}}
 section.addEventListener('click',async e=>{const b=e.target.closest('[data-connection]');if(!b)return;const c=connections.find(c=>c.id===b.dataset.connection);if(!c)return;b.disabled=true;try{await api('/api/connections?'+new URLSearchParams({id:c.id,action:b.dataset.action}),true);if(['activate','disconnect'].includes(b.dataset.action)){location.reload();return;}await load();$('savedConnectionNotice').textContent='连接检查成功。';}catch(error){$('savedConnectionNotice').textContent=error.message;}finally{b.disabled=false;}});void load();
}
