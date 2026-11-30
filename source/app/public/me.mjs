import {vol,esiVol} from './volume.mjs';
import {pickupRequest,pickupLabels,watchPickups} from './pickup-ui.mjs';
import {createWorkspaceState} from './workspace-state.mjs';
import {setupAcceptedPlanner} from './accepted-pack.mjs';
const acceptedPlanner=setupAcceptedPlanner();
const $=id=>document.getElementById(id),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>Number(n||0).toLocaleString('zh-CN',{maximumFractionDigits:2}),money=n=>Math.abs(n)>=1e9?fmt(n/1e9)+'b':Math.abs(n)>=1e6?fmt(n/1e6)+'m':fmt(n);
const stamp=v=>v?new Date(v).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'未提供';
const statuses={in_progress:'运输中',finished:'已完成',failed:'失败',reversed:'撤回',cancelled:'取消',deleted:'删除',finished_contractor:'承运方完成状态（待核对）',finished_issuer:'发布方完成状态（待核对）'};
const pickupPanel=$('pickupPanelTemplate').content.cloneNode(true);
$('accepted-planner').before(pickupPanel);
function renderPickupPanel(){
 const entries=demo?[]:data?.pickups||[];
 $('pickupPanel').hidden=!entries.length;
 $('pickupCount').textContent=entries.filter(row=>['pending','review'].includes(row.status)).length+' 份待核对';
 const current=entries.filter(row=>['pending','review'].includes(row.status)).sort((a,b)=>Number(b.status==='review')-Number(a.status==='review'));
 const archived=entries.filter(row=>!current.includes(row)).sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,20);
 const plans=Map.groupBy(current,row=>row.plan);
 function item(row){
  const actions=['pending','review'].includes(row.status)?` <button type="button" class="ghost sm" data-pickup-action="withdraw" data-id="${esc(row.id)}">没抢到，撤回</button>${row.status==='review'?` <button type="button" class="ghost sm" data-pickup-action="keep" data-id="${esc(row.id)}">接到了，继续等</button>`:''}`:'';
  return `<li>原方案船 ${row.ship} · ${esc(row.id)} · ${esc(row.contract.system)} → ${esc(row.contract.destinationSystem)} · <strong class="pickup-state" data-state="${esc(row.status)}">${esc(pickupLabels[row.status])}</strong>${row.reason?' · '+esc(row.reason):''}${actions}</li>`;
 }
 $('pickupEntries').innerHTML=` ${[...plans].reverse().map(([plan,rows])=>`<h3>装箱方案 · ${esc(stamp(plan))}</h3><ul>${rows.sort((a,b)=>a.ship-b.ship).map(item).join('')}</ul>`).join('')}${archived.length?`<details><summary>最近已确认、冲销及撤回记录</summary><ul>${archived.map(item).join('')}</ul></details>`:''}`;
}
$('pickupEntries').onclick=async event=>{
 const button=event.target.closest('[data-pickup-action]');
 if(!button||!data?.userId)return;
 button.disabled=true;
 try{
  const result=await pickupRequest({owner:data.userId+':'+data.character.id,id:button.dataset.id,action:button.dataset.pickupAction});
  if(result.owner===data.userId+':'+data.character.id){data.pickups=result.entries;render();}
  $('pickupStatus').textContent='';
 }catch(error){$('pickupStatus').textContent=error.message;}
 finally{button.disabled=false;}
};
async function refreshPickupPanel(){
 if(demo||!data?.userId||document.hidden)return;
 const current=data;
 try{
  const result=await pickupRequest();
  if(data!==current||result.owner!==current.userId+':'+current.character.id)return;
  if(JSON.stringify(current.pickups)===JSON.stringify(result.entries))return;
  current.pickups=result.entries;render();
 }catch{}
}
const checkPickupPanel=()=>void refreshPickupPanel();
watchPickups(checkPickupPanel);
addEventListener('focus',checkPickupPanel);
setInterval(checkPickupPanel,10000);
let data=null,busy=false,demo=false,page=0,personalManager=null,personalOwner='',personalReady=false,personalRestoring=false;
// 已接受时长：运输中按“现在 − 接受时间”计算，>1 小时黄色，>2 小时红色；已完成显示接受到完成的用时
function dur(ms){const m=Math.max(0,Math.floor(ms/60000)),d=Math.floor(m/1440),h=Math.floor(m%1440/60);return d?`${d} 天 ${h} 小时`:h?`${h} 小时 ${m%60} 分`:`${m%60} 分钟`;}
function age(c){const t=Date.parse(c.date_accepted);if(!Number.isFinite(t))return '<span class="muted">—</span>';
 if(c.status==='in_progress'){const ms=Date.now()-t;return `<span class="age-pill ${ms>=7200000?'hot':ms>=3600000?'warn':'ok'}" data-age-from="${t}">${dur(ms)}</span>`;}
 const end=Date.parse(c.date_completed);return Number.isFinite(end)?`<span class="age-pill done">用时 ${dur(end-t)}</span>`:'<span class="muted">—</span>';}
function wallet(){const host=$('meWallet');if(!host)return;const w=window.courierWallet,icon='<div class="kpi-icon"><svg viewBox="0 0 24 24"><rect x="3.5" y="6" width="17" height="13" rx="3"/><path d="M3.5 10h17M16 14.5h1.5"/></svg></div>';
 if(!w){host.innerHTML=icon+'<div class="kpi-body"><div class="kpi-label">钱包余额</div><div class="kpi-sub">正在读取…</div></div>';return;}
 if(!w.session?.character){host.innerHTML=icon+'<div class="kpi-body"><div class="kpi-label">钱包余额</div><div class="kpi-sub">登录 EVE 后显示 · <a href="/#esi">前往登录</a></div></div>';return;}
 if(!w.wallet?.granted){host.innerHTML=icon+`<div class="kpi-body"><div class="kpi-label">钱包余额</div><div class="kpi-sub">${w.wallet?.error?esc(w.wallet.error):'尚未授权读取钱包'}</div><button type="button" class="ghost sm" data-wallet-login>授权钱包余额</button></div>`;return;}
 const b=Number(w.wallet.balance);host.innerHTML=icon+`<div class="kpi-body"><div class="kpi-label">钱包余额 <small>${esc(w.session.character.name)}</small></div><div class="kpi-value"><b>${money(b)}</b><span class="unit">ISK</span></div><div class="kpi-sub" title="ESI 数据 ${esc(stamp(w.wallet.fetchedAt))}">${b.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})} ISK</div></div>`;}
document.addEventListener('courier:wallet',wallet);document.addEventListener('click',e=>{if(e.target.closest('[data-wallet-login]'))window.courierWalletLogin?.();});
async function api(path,options){const response=await fetch(path,options),body=await response.json();if(!response.ok)throw Error(body.error);return body;}
function render(){renderPickupPanel();
 if(!data)return;
 acceptedPlanner.update(data,demo);void persistPersonalView();
 $('meIdentity').textContent=(demo?'演示角色 · ': '当前角色 · ')+data.character.name+'（'+data.character.id+'）';$('meAuto').checked=data.auto;
 $('meRefresh').textContent='最后 ESI 数据：'+stamp(data.fetchedAt)+' · 下次允许拉取：'+stamp(data.nextRefreshAt);
 const s=data.summary;$('meStats').innerHTML=[['累计已完成奖励',money(s.totalReward),'ISK · 所有已保存记录'],['运输中预计奖励',money(s.pendingReward),'ISK · '+s.pendingCount+' 份'],['失败合同押金',money(s.failedCollateral),'ISK · 单独列示'],['完成日期不明奖励',money(s.undatedReward),'ISK · 未分配到日期']].map(([label,value,sub])=>`<div class="stat"><span>${label}</span><b>${value}</b><span>${sub}</span></div>`).join('');
 const daily=s.daily.filter(d=>(!$('dateFrom').value||d.date>=$('dateFrom').value)&&(!$('dateTo').value||d.date<=$('dateTo').value));
 $('rangeTotal').textContent='所选日期：完成 '+daily.reduce((n,d)=>n+d.completed,0)+' 份 · 奖励 '+money(daily.reduce((n,d)=>n+d.reward,0))+' ISK';
 $('dailyRows').innerHTML=daily.length?daily.map(d=>`<tr><td>${esc(d.date)}</td><td>${d.accepted}</td><td>${d.completed}</td><td>${vol(d.volume)}</td><td title="${fmt(d.reward)} ISK">${money(d.reward)}</td><td>${d.failed}</td><td>${money(d.failedCollateral)}</td></tr>`).join(''):'<tr><td colspan="7" class="empty">此日期范围暂无记录</td></tr>';
 const q=$('meSearch').value.toLowerCase(),rows=data.contracts.filter(c=>(!$('meStatus').value||c.status===$('meStatus').value)&&(!q||[c.contract_id,c.origin,c.destination].join(' ').toLowerCase().includes(q))).sort((a,b)=>String(b.date_completed||b.date_accepted||b.firstSeenAt).localeCompare(String(a.date_completed||a.date_accepted||a.firstSeenAt)));
 const pages=Math.max(1,Math.ceil(rows.length/50));page=Math.min(page,pages-1);$('meCount').textContent=rows.length+' 份记录';$('mePage').textContent=`第 ${page+1} / ${pages} 页`;$('mePrev').disabled=page===0;$('meNext').disabled=page>=pages-1;
 $('meRows').innerHTML=rows.length?rows.slice(page*50,(page+1)*50).map(c=>`<tr><td>${esc(c.contract_id)}<span class="badge">${esc(statuses[c.status]||c.status)}</span>${c.missingFromLatest?'<small>未在最新接口中出现 · 保留最后状态，待核对</small>':''}</td><td>${esc(c.origin)}<small>→ ${esc(c.destination)}</small></td><td>${esc(stamp(c.date_accepted))}</td><td>${age(c)}</td><td>${esc(stamp(c.date_completed))}</td><td>${vol(esiVol(c))}</td><td>${money(c.reward)}</td><td>${money(c.collateral)}</td><td>${esc(stamp(c.lastSeenAt))}</td></tr>`).join(''):'<tr><td colspan="9" class="empty">尚未记录该角色已接受的合同，刷新即可读取</td></tr>';
}
async function load(sync=false){if(busy)return;busy=true;$('meSync').disabled=true;try{data=await api('/api/personal'+(sync?'?sync=1':''));demo=false;render();$('meNotice').textContent=data.error?'同步未成功，显示已保存记录：'+data.error:'已读取个人档案 · 已完成奖励与运输中预计奖励分开统计';if(sync||data.contracts.some(c=>c.origin.startsWith('地点 ')||c.destination.startsWith('地点 ')))void enrich();}catch(e){$('meNotice').textContent=e.message;$('meAuto').checked=false;}finally{busy=false;$('meSync').disabled=false;}}
async function enrich(){const current=data;if(!current||demo)return;const ids=[...new Set(current.contracts.filter(c=>c.origin.startsWith('地点 ')||c.destination.startsWith('地点 ')).slice(0,100).flatMap(c=>[c.start_location_id,c.end_location_id]).filter(Boolean))];for(let i=0;i<ids.length;i+=20){if(data!==current||demo)return;try{const d=await api('/api/locations?ids='+ids.slice(i,i+20).join(','));const lookup=new Map(d.locations.map(l=>[l.id,l]));for(const c of current.contracts){c.origin=lookup.get(c.start_location_id)?.name||c.origin;c.destination=lookup.get(c.end_location_id)?.name||c.destination;c.system=lookup.get(c.start_location_id)?.system||c.system;c.destinationSystem=lookup.get(c.end_location_id)?.system||c.destinationSystem;}render();}catch{return;}}}
async function monitor(enabled){const result=await api('/api/monitor?enabled='+(enabled?'1':'0'),{method:'POST',headers:{'X-Courier-Request':'1'}});if(data)data.auto=result.auto;return result;}
 $('meAuto').onchange=async()=>{if(demo){$('meAuto').checked=false;return;}try{await monitor($('meAuto').checked);if($('meAuto').checked)await load(true);}catch(e){$('meAuto').checked=false;$('meNotice').textContent=e.message;}};
 $('meSync').onclick=()=>load(true);
 for(const id of ['dateFrom','dateTo','meStatus','meSearch'])$(id).oninput=()=>{page=0;render();};$('clearDates').onclick=()=>{$('dateFrom').value='';$('dateTo').value='';render();};$('mePrev').onclick=()=>{page--;render();};$('meNext').onclick=()=>{page++;render();};
 $('meExport').onclick=()=>{if(!data)return;const a=document.createElement('a'),url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));a.href=url;a.download=(demo?'demo-':'')+'courier-history-'+data.character.id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
 $('meDemo').onclick=()=>{if(busy)return;demo=true;const now=new Date().toISOString(),today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);data={character:{id:'DEMO',name:'运输日志示例'},auto:false,fetchedAt:now,nextRefreshAt:null,summary:{totalReward:269e6,pendingReward:110e6,pendingCount:1,failedCollateral:0,undatedReward:0,daily:[{date:today,accepted:2,completed:1,reward:269e6,volume:465000,failed:0,failedCollateral:0}]},contracts:[{contract_id:'DEMO-1',status:'finished',origin:'Jita IV · Caldari Navy',destination:'C-J6MT · 物流中心',date_accepted:now,date_completed:now,volume:465000,reward:269e6,collateral:3.75e9,lastSeenAt:now},{contract_id:'DEMO-2',acceptor_id:'DEMO',system:'HY-RWO',destinationSystem:'Jita',status:'in_progress',origin:'HY-RWO · 物流中心',destination:'Jita IV · Caldari Navy',date_accepted:now,volume:170000,reward:110e6,collateral:500e6,lastSeenAt:now}]};render();$('meNotice').textContent='演示数据 · 不写入个人真实档案，点击刷新恢复真实记录';};
 setInterval(()=>{if(!demo&&data?.auto&&!busy)void load(false);},30000);
 setInterval(()=>{for(const el of document.querySelectorAll('[data-age-from]')){const ms=Date.now()-Number(el.dataset.ageFrom);el.textContent=dur(ms);el.className='age-pill '+(ms>=7200000?'hot':ms>=3600000?'warn':'ok');}},30000);wallet();
 async function start(){try{const s=await api('/api/session');if(s.character&&s.monitor===null)await monitor(true);}catch(e){$('meNotice').textContent=e.message;}await load(true);}void start();


const personalControls=['dateFrom','dateTo','meStatus','meSearch'];
async function persistPersonalView(){if(!data||demo||personalRestoring)return;const profile=data.userId?data.userId+':'+data.character.id:'offline';if(profile!==personalOwner){personalOwner=profile;personalReady=false;const manager=createWorkspaceState({owner:profile,onError:message=>{$('meNotice').textContent=message;}});personalManager=manager;const saved=await manager.read('deliveries-view');if(manager!==personalManager)return;personalRestoring=true;try{if(saved){for(const [id,value] of Object.entries(saved.fields||{}))if($(id))$(id).value=value;page=saved.page||0;render();}}finally{personalRestoring=false;personalReady=true;}}if(personalReady)personalManager.save('deliveries-view',{fields:Object.fromEntries(personalControls.map(id=>[id,$(id).value])),page});}
addEventListener('pagehide',()=>{void persistPersonalView();void personalManager?.flushAll();});
