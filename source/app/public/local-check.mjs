const $=id=>document.getElementById(id);
const select=$('localRole'),input=$('localText'),status=$('localStatus');
let rows=[],busy=false,locked='';
const lock=$('localLock'),key='eve-local-standing-role-lock';
try{locked=localStorage.getItem(key)||'';}catch{}
function syncLock(){
 select.disabled=busy||!!locked;
 lock.disabled=busy||(!locked&&!select.value);
 lock.textContent=locked?'解锁声望来源':'锁定声望来源';
 lock.setAttribute('aria-pressed',String(!!locked));
}
lock.onclick=()=>{
 locked=locked?'':select.value;
 try{if(locked)localStorage.setItem(key,locked);else localStorage.removeItem(key);}catch{}
 syncLock();
};
function render(){
 $('localRows').replaceChildren(...rows.filter(r=>r.value<0).map(({name,value,entries})=>{
  const tr=document.createElement('tr');
  tr.insertCell().textContent=name;
  tr.insertCell().textContent=value==null?'—':value>0?'+'+value:String(value);
  const mark=document.createElement('span');
  mark.className='local-mark '+(value<=-10?'red':value<0?'orange':value>0?'blue':'');
  mark.textContent=value==null?'未设置':value<=-10?'极差':value<0?'较差':value>0?'友好':'中立';
  tr.insertCell().append(mark);
  tr.insertCell().textContent=entries.map(e=>e.source+" "+(e.value>0?"+":"")+e.value).join(" · ")||"—";return tr;
 }));
}
function clear(){rows=[];render();status.textContent='';}
async function check(){
 if(busy)return;
 clear();
 const names=[...new Map(input.value.split(/\r?\n/).map(n=>n.trim()).filter(Boolean).map(n=>[n.toLowerCase(),n])).values()];
 if(!select.value||!names.length){status.textContent='请选择声望来源并粘贴名单。';return;}
 busy=true;select.disabled=input.disabled=$('localPaste').disabled=$('localRun').disabled=true;
 syncLock();
 status.textContent='正在读取联系人声望…';
 try{
  const connectionId=select.value,warnings=new Set();
  let processed=0,failed=0;
  const summary=()=> '已完成 '+processed+'/'+names.length+' 人 · 负声望 '+rows.filter(r=>r.value<0).length+' 人'+(failed?' · 查询失败 '+failed+' 人':'');
  for(let i=0;i<names.length;i+=100){
   const batch=names.slice(i,i+100);
   let result;
   for(let attempt=0;attempt<2;attempt++){
    try{
     const response=await fetch('/api/local-contacts',{method:'POST',headers:{'Content-Type':'application/json','X-Courier-Request':'1'},body:JSON.stringify({connectionId,names:batch})});
     const data=await response.json().catch(()=>null);
     if(!response.ok||!data)throw Object.assign(Error(data?.error||'HTTP '+response.status),{retry:response.status===504||/504|超时|网络或响应异常/.test(data?.error||'')});
     result=data;break;
    }catch(error){
     if(!attempt&&(error.retry||error instanceof TypeError)){
      status.textContent=summary()+' · 正在重试第 '+(i/100+1)+' 批';
      await new Promise(resolve=>setTimeout(resolve,1200));continue;
     }
     warnings.add(error.message);break;
    }
   }
   if(result){
    processed+=batch.length;
    for(const warning of result.warnings||[])warnings.add(warning);
    rows.push(...result.rows.map(({name,entries})=>({name,entries,value:Math.min(...entries.map(e=>e.value))})).filter(row=>row.value<0));
    rows.sort((a,b)=>a.value-b.value);render();
   }else failed+=batch.length;
   status.textContent=summary();
  }
  status.textContent=summary()+(warnings.size?' · '+[...warnings].join('；'):'');
 }catch(error){status.textContent=error.message;}
 finally{busy=false;select.disabled=input.disabled=$('localPaste').disabled=$('localRun').disabled=false;syncLock();}
}
async function loadRoles(){
 if(location.hash!=='#local-check')return;
 if(busy)return;
 try{
  const response=await fetch('/api/connections'),data=await response.json();
  if(!response.ok)throw Error(data.error);
  const previous=select.value;
  select.replaceChildren(...data.connections.map(c=>new Option(c.name,c.id)));
  select.value=locked|| (data.connections.some(c=>c.id===previous)?previous:data.active||data.connections[0]?.id||'');
  syncLock();
 }catch(error){status.textContent=error.message;}
}
addEventListener('hashchange',loadRoles);
void loadRoles();
$('localRun').onclick=check;
$('localPaste').onclick=async()=>{
 if(busy)return;
 try{input.value=await navigator.clipboard.readText();}
 catch{input.focus();status.textContent='请按 Ctrl+V 粘贴，再点核对名单。';return;}
 await check();
};
input.oninput=clear;
select.onchange=()=>{clear();syncLock();};
syncLock();
