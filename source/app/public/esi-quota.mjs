const dialog=document.getElementById('esiQuotaDialog');
const status=document.getElementById('esiQuotaStatus');
const rows=document.getElementById('esiQuotaRows');
const time=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Taipei',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
let timer,request;
async function refresh(){
 if(request)return;
 const current=new AbortController();
 request=current;
 try{
  const response=await fetch('/api/esi-quota',{signal:current.signal});
  if(!response.ok)throw Error('读取失败');
  const {rows:observed}=await response.json();
  if(current.signal.aborted)return;
  rows.replaceChildren();
  status.textContent=observed.length?'':'尚未收到额度数据。正常读取合同、技能等 ESI 数据后再查看。';
  observed.sort((a,b)=>Number(b.kind==='blocked')-Number(a.kind==='blocked')||b.observedAt-a.observedAt);
  for(const item of observed){
   const row=rows.insertRow();
   const wait=item.retryAt>item.observedAt?' · '+time.format(item.retryAt)+(item.kind==='legacy'?' 重置':' 可重试'):'';
   const values=item.kind==='legacy'
    ?['公共请求','旧版错误额度',item.remaining+' 次','—',time.format(item.observedAt)+wait]
    :[item.character,item.group||'未提供接口组',item.kind==='blocked'?'限流 '+item.status:item.remaining+' 令牌',item.limit||'—',time.format(item.observedAt)+wait];
   for(const value of values)row.insertCell().textContent=value;
  }
 }catch(error){
  if(!current.signal.aborted)status.textContent='暂时无法读取额度监控。';
 }finally{
  if(request===current)request=null;
 }
}
document.getElementById('esiQuotaOpen').onclick=()=>{
 dialog.showModal();
 refresh();
 timer=setInterval(refresh,3000);
};
dialog.addEventListener('close',()=>{
 clearInterval(timer);
 request?.abort();
 request=null;
});
