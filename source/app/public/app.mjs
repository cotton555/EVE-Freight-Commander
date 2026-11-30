import {vol,esiVol} from './volume.mjs';
import {pickupRequest,watchPickups} from './pickup-ui.mjs';
import {createWorkspaceState} from './workspace-state.mjs';
import {createCargoClient,cargoControls} from './cargo-client.mjs';
import {snapshot,loadSnapshot,planMarkup,planTotals,fleetHead} from './plan-view.mjs';
import {parseImport} from './import.mjs';
import {aggregateRoutes,matchesSystems} from './routes.mjs';
let remainingPlanner=null;
const $=id=>document.getElementById(id),fmt=n=>Number(n).toLocaleString('zh-CN',{maximumFractionDigits:2});
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let contracts=[],selected=new Set(),worker=null;
let dataRevision=0;
let loggedIn=false,esiMode=false,lastSignature="",refreshBusy=false,locationBusy=false;
let routePage=0;
let workspaceManager=null,workspaceReady=false,workspaceTransition=false,activeWorkspace='default',lastWorkspaceSnapshot=null,lastNextRefreshAt=null;
let currentPlan=null,planLocked=false,planOwner='offline',lastFetchedAt=null;
let cargoClient=null,cargoState=null,cargoReady=false;
let pickupEntries=[],pickupOwner=null;
let pickupBlocked=new Set();
function applyPickups(state){
 if(state.owner!==cargoState?.owner)return;
 if(pickupOwner===state.owner&&JSON.stringify(pickupEntries)===JSON.stringify(state.entries))return;
 pickupOwner=state.owner;pickupEntries=state.entries;
 pickupBlocked=new Set(state.entries.filter(entry=>entry.status!=='withdrawn').map(entry=>entry.id));
 render();
}
const pickupButton=$('pickupRegister'),pickupDialog=$('pickupDialog');
function pickupCandidates(){
 const plan=cargoState?.task?.plan;
 return loggedIn&&esiMode&&plan&&currentPlan?plan.result.ships.flatMap((ship,index)=>ship.contracts
  .filter(row=>!row.virtual&&row.status==='outstanding'&&/^\d+$/.test(String(row.id))&&['角色','军团','公开区域'].includes(row.source)&&!(pickupOwner===cargoState.owner&&pickupBlocked.has(String(row.id))))
  .map(row=>({...row,ship:index+1}))):[];
}
function renderPickupButton(){pickupButton.hidden=!pickupCandidates().length;}
async function refreshPickups(){
 if(!loggedIn)return;
 applyPickups(await pickupRequest());
}
let pickupTarget;
pickupButton.onclick=()=>{
 const rows=pickupCandidates();
 if(!rows.length)return;
 pickupTarget={owner:cargoState.owner,revision:cargoState.revision};
 $('pickupRows').innerHTML=rows.map(row=>`<label><input type="checkbox" name="pickup" value="${esc(row.id)}" checked> 船 ${row.ship} · ${esc(row.id)} · ${esc(row.system)} → ${esc(row.destinationSystem)}</label><br>`).join('');
 $('pickupNotice').textContent='';
 pickupDialog.showModal();
};
$('pickupCancel').onclick=()=>pickupDialog.close();
$('pickupForm').onsubmit=async event=>{
 event.preventDefault();
 const ids=new FormData(event.currentTarget).getAll('pickup');
 if(!ids.length){$('pickupNotice').textContent='请选择已接到的合同。';return;}
 $('pickupSubmit').disabled=true;
 try{
  const state=await pickupRequest({...pickupTarget,action:'register',ids});
  applyPickups(state);
  pickupDialog.close();
  notice('本轮已登记 '+ids.length+' 份合同，可前往「我的运输」查看待确认船位。');
 }catch(error){$('pickupNotice').textContent=error.message;}
 finally{$('pickupSubmit').disabled=false;}
};
const checkPickups=()=>{if(!document.hidden)void refreshPickups().catch(()=>{});};
watchPickups(checkPickups);
addEventListener('focus',checkPickups);
setInterval(checkPickups,10000);
const planKey=()=> 'eve-courier-frozen-plan:'+planOwner;
function lockUI(){ renderPickupButton(); $('lockPlan').textContent=planLocked?'解锁全部':'锁定全部';$('lockPlan').disabled=!currentPlan;$('optimize').disabled=!!worker;$('lockInfo').textContent=planLocked?'分配已锁定 · 剩余舱位仍可补单；冻结船只不参与调整':'真实已接合同必须履约；虚拟包裹金额仅参与规划';}
function routeText(){const o=[...routeOrigins],d=[...routeDestinations],f=n=>n.length?n.slice(0,4).map(esc).join('、')+(n.length>4?` 等 ${n.length} 个`:''):'全部星系';return `${f(o)} <span class="arrow">→</span> ${f(d)}`;}
function renderPlanKpis(){const host=$('planKpis');if(!host)return;
 if(currentPlan){const r=currentPlan.result,loaded=r.ships.filter(s=>s.contracts.length).length;$('planTitle').innerHTML=`船只装载方案 <small>已装载 ${loaded} 艘${r.ships.length-loaded?` · 空船 ${r.ships.length-loaded} 艘（已折叠）`:''} · 共 ${r.ships.length} 艘</small>`;return;}
 const pick=fleetChosen(),v=pick.reduce((n,c)=>n+c.volume,0),caps=[...$('capacities').querySelectorAll('input')].map(e=>Number(e.value)||0),cap=caps.reduce((n,c)=>n+c,0);
 $('planTitle').innerHTML='船只装载方案 <small>尚未计算 · 设置路线与船只后点击“开始装箱优化”</small>';
 host.innerHTML=fleetHead({route:routeText(),chip:['idle','未计算'],elapsed:null,locked:false,cells:[['Reward','已勾选合同总奖励',money(pick.reduce((n,c)=>n+c.reward,0)),'ISK',''],['Collateral','已勾选押金合计',money(pick.reduce((n,c)=>n+c.collateral,0)),'ISK',$('budgetEnabled').checked?'押金预算已启用':'押金预算未启用'],['Volume','已勾选总体积',vol(v),'m³',`船队容量 ${fmt(cap)} m³`],['Contracts','已勾选合同',pick.length,'份','计算后显示分配结果'],['Load','可能装载率',cap?Math.min(100,v/cap*100).toFixed(1)+'%':'—','',`${caps.length} 艘船参与`]]});}
function renderCurrentPlan(){if(!currentPlan)return;const opened=[...$('plan').querySelectorAll('.ship-details')].map(d=>d.open),emptyOpen=$('plan').querySelector('.empty-fleet')?.open;$('plan').innerHTML=planMarkup(currentPlan,{money,locked:planLocked,expanded:$('expandDetails').checked,latest:contracts,layout:'fleet'});const k=$('plan').querySelector('.flp-head');if(k){$('planKpis').replaceChildren(k);}if(emptyOpen){const e=$('plan').querySelector('.empty-fleet');if(e)e.open=true;}renderPlanKpis();cargoControls($('plan'),cargoState,cargoClient);persistWorkspace();if(opened.length)for(const [i,d] of [...$('plan').querySelectorAll('.ship-details')].entries())d.open=opened[i]??false;lockUI();}
$('lockPlan').onclick=async()=>{if(!currentPlan||!cargoClient)return;try{await cargoClient.action({action:planLocked?'unlock-all':'lock-all'});}catch(e){notice(e.message,true);}};
function restorePlan(owner){if(planOwner!==owner){planLocked=false;invalidate(true);}planOwner=owner;const saved=loadSnapshot(localStorage,planKey());if(saved){currentPlan=saved;planLocked=true;$('shipCount').value=saved.result.ships.length;capacities();for(const [i,input] of [...$('capacities').querySelectorAll('input')].entries())input.value=saved.result.ships[i].capacity;capSummary();$('group').checked=!!saved.options?.group;$('groupRegion').checked=!!saved.options?.groupRegion;$('budgetEnabled').checked=saved.result.collateralBudget!=null;$('budgetValue').value=saved.result.collateralBudget??'';renderCurrentPlan();}lockUI();}
const routeOrigins=new Set(),routeDestinations=new Set(),summaryOrigins=new Set(),summaryDestinations=new Set(),fleetExcluded=new Set();
const isSummary=el=>!!el.closest('[data-view="routes"]');
function renderPickers(){
  for(const [side,field,values] of [['origin','system',routeOrigins],['destination','destinationSystem',routeDestinations]]){
    const summary=side==="origin"?summaryOrigins:summaryDestinations;
    const names=[...new Set([...contracts.map(c=>c[field]).filter(Boolean),...values,...summary])].sort();
    for(const host of document.querySelectorAll('[data-picker="'+side+'"]'))host.innerHTML='<input class="picker-search" placeholder="搜索英文星系名称" aria-label="搜索可选星系"><div class="picker-options">'+names.map(n=>'<label><input type="checkbox" data-route-side="'+side+'" value="'+esc(n)+'" '+((isSummary(host)?summary:values).has(n)?'checked':'')+'>'+esc(n)+'</label>').join('')+'</div>';
    for(const title of document.querySelectorAll('[data-picker-title="'+side+'"]')){const set=isSummary(title)?summary:values;title.textContent=set.size?[...set].join('、'):'全部星系';}
  }
  const text='出发：'+(routeOrigins.size?[...routeOrigins].join('、'):'全部')+' → 目的：'+(routeDestinations.size?[...routeDestinations].join('、'):'全部')+'；仅匹配实际存在的合同方向';
  for(const el of document.querySelectorAll('[data-route-description]'))el.textContent=isSummary(el)?'出发：'+([...summaryOrigins].join('、')||'全部')+' → 目的：'+([...summaryDestinations].join('、')||'全部'):text;
}
document.addEventListener('change',async e=>{
  const side=e.target.dataset.routeSide;if(!side)return;
  const checked=e.target.checked,value=e.target.value;if(isSummary(e.target)){const set=side==="origin"?summaryOrigins:summaryDestinations;checked?set.add(value):set.delete(value);routePage=0;render();return;}await switchWorkspace(()=>{const values=side==='origin'?routeOrigins:routeDestinations;checked?values.add(value):values.delete(value);$('origin').value='';$('systemQuery').value='';routePage=0;invalidate();render();});
});
document.addEventListener('input',e=>{if(!e.target.classList.contains('picker-search'))return;const q=e.target.value.trim().toLowerCase();for(const label of e.target.nextElementSibling.children)label.hidden=!label.textContent.toLowerCase().includes(q);});
for(const button of document.querySelectorAll('[data-clear-route]'))button.onclick=()=>switchWorkspace(()=>{if(isSummary(button)){summaryOrigins.clear();summaryDestinations.clear();routePage=0;render();return;}routeOrigins.clear();routeDestinations.clear();$('origin').value='';$('systemQuery').value='';routePage=0;invalidate();render();});
const states={outstanding:'未接受',in_progress:'运输中',finished:'已完成',failed:'失败',cancelled:'已取消',rejected:'已拒绝',deleted:'已删除',reversed:'已撤回'};
function notice(text,error=false){$('notice').textContent=text;$('notice').classList.toggle('error',error);}
function planError(message){const box=document.createElement('div');box.className='result plan-error';box.setAttribute('role','alert');box.textContent='无法生成装箱计划：'+message;$('plan').replaceChildren(box);notice(message,true);$('optimize').disabled=planLocked;}
function money(n){const unit=$('unit').value;if(unit==='m'||unit==='auto'&&Math.abs(n)>=1e6&&Math.abs(n)<1e9)return fmt(n/1e6)+'m';if(unit==='b'||unit==='auto'&&Math.abs(n)>=1e9)return fmt(n/1e9)+'b';return fmt(n);}
function visible(){return contracts.filter(c=>{
  const category=$('category').value,search=$('search').value.toLowerCase();
  return (c.source!=='军团'||$('includeRelated').checked||c.companyInternal===true)&&(c.virtual?['corpOutstanding','all','active','candidate','virtual'].includes(category):category==='corpOutstanding'&&c.source==='军团'&&c.status==='outstanding'||category==='all'||category==='active'&&['candidate','accepted'].includes(c.category)||c.category===category)&&(!$('regionFilter').value||(c.originRegion||'未知区域')===$('regionFilter').value)&&(!$('origin').value||c.system===$('origin').value)&&(!search||[c.id,c.name,c.notes,c.origin,c.destination].join(' ').toLowerCase().includes(search))&&($('expired').checked||!c.deadline||Date.parse(c.deadline)>Date.now());
});}
function chosen(){return visible().filter(c=>selected.has(c.id));}
// 多船装箱只用未接受的合同（及虚拟包裹）；已接受的快递在“我的运输”里组合
const unaccepted=c=>c.virtual||c.status!=='in_progress'&&!(pickupOwner===cargoState?.owner&&pickupBlocked.has(String(c.id)));
function fleetVisible(){return contracts.filter(c=>unaccepted(c)&&matchesSystems(c,routeOrigins,routeDestinations)&&(!c.deadline||Date.parse(c.deadline)>Date.now())&&(c.virtual||c.status==='outstanding'&&(c.source!=='军团'||c.companyInternal===true)||!esiMode&&!c.status));}
function fleetChosen(){return fleetVisible().filter(c=>!fleetExcluded.has(c.id));}
function invalidate(force=false){if(planLocked&&force!==true)return;const interrupted=!!worker;if(worker){worker.terminate();worker=null;}currentPlan=null;$('plan').replaceChildren();renderPlanKpis();if(interrupted&&force!==true)$('plan').textContent='合同或筛选条件已变化，计算已取消，请重新生成装箱计划。';lockUI();}
function renderRefreshInfo(){
  const date = value => new Date(value).toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'});
  const status = esiMode && lastFetchedAt
    ? 'ESI 数据时间：'+date(lastFetchedAt)+'（北京时间）'+(lastNextRefreshAt?' · 下次允许拉取：'+date(lastNextRefreshAt):'')
    : esiMode?'ESI 数据时间未知':contracts.some(c=>!c.virtual)?'当前为示例 / 导入数据':'尚未刷新 ESI';
  $('refreshInfo').textContent=status;
  $('routeRefreshInfo').textContent=status;
}
function render(){
  renderRefreshInfo();
  remainingPlanner?.update();
  renderPickers();if(planLocked)renderCurrentPlan();
  const rows=visible().sort((a,b)=>(a.originRegion||'未知区域').localeCompare(b.originRegion||'未知区域')),pick=chosen(),volume=pick.reduce((n,c)=>n+c.volume,0),reward=pick.reduce((n,c)=>n+c.reward,0),collateral=pick.reduce((n,c)=>n+c.collateral,0);
  const regions=new Map();for(const c of rows){const name=c.originRegion||'未知区域';regions.set(name,(regions.get(name)||0)+1);}
  $('regionSummary').innerHTML=[...regions].map(([name,count])=>`<button class="ghost" data-region="${esc(name)}">${esc(name)} · ${count} 份</button>`).join('');
  $('count').textContent=`筛选 ${rows.length} 份 / 勾选 ${pick.length} 份`;
  $('stats').innerHTML=[['总体积',vol(volume),'m³'],['总奖励',money(reward),'ISK'],['总押金',money(collateral),'ISK'],['奖励 / 体积',volume?money(reward/volume):'—','ISK / m³']].map(([k,v,u])=>`<div class="stat"><span>${k}</span><b>${v}</b><span>${u}</span></div>`).join('');
  $('all').checked=rows.length>0&&rows.every(c=>selected.has(c.id));$('all').indeterminate=rows.some(c=>selected.has(c.id))&&!$('all').checked;
  const sharedPool=availablePool();renderRoutes(sharedPool);renderFleetList();if(!currentPlan)renderPlanKpis();renderPickupButton();emit(sharedPool);
  $('rows').innerHTML=rows.length?rows.map(c=>`<tr><td><input type="checkbox" data-id="${esc(c.id)}" ${selected.has(c.id)?'checked':''} aria-label="选择合同 ${esc(c.id)}"></td><td>${esc(c.id)}<span class="badge">${esc(states[c.status]||c.status)}</span><small>${esc(c.source)} · ${esc(({public:'公开',corporation:'军团',personal:'私人指定',alliance:'联盟'})[c.availability]||c.availability||'导入未验证')}</small></td><td>${esc(c.origin)}<small>${esc(c.originRegion||'未知区域')} → ${esc(c.destinationRegion||'未知区域')}</small><small>→ ${esc(c.destination)} · ${esc(c.system)}</small></td><td>${vol(esiVol(c))}</td><td title="${fmt(c.reward)} ISK">${money(c.reward)}</td><td title="${fmt(c.collateral)} ISK">${money(c.collateral)}</td><td>${money(c.reward/c.volume)}</td><td>${c.deadline?esc(new Date(c.deadline).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})):'未提供'}<small>${c.status==='in_progress'?'交付截止':'接受到期'} · 北京时间</small></td></tr>`).join(''):'<tr><td colspan="8" class="empty">没有符合筛选条件的合同 · 读取 ESI 或导入数据开始规划</td></tr>';
  persistWorkspace();
}
function renderRoutes(sharedPool=availablePool()){
  const pool=sharedPool.filter(c=>matchesSystems(c,summaryOrigins,summaryDestinations));
  const q=$('routeSearch').value.trim().toLowerCase(),agg=aggregateRoutes(pool,$('routeGroup').value);
  const min=Math.max(1,Number($('routeMinCount')?.value)||1),packable=$('routePackable')?.checked;
  const matched=agg.routes.filter(r=>(!q||[r.pickup,r.dropoff].join(' ').toLowerCase().includes(q))&&r.count>=min&&(!packable||!/^(未知|地点 )/.test(r.pickup)&&!/^(未知|地点 )/.test(r.dropoff))).sort((a,b)=>b.reward-a.reward);
  const ids=new Set(matched.flatMap(r=>r.ids));const total=aggregateRoutes(pool.filter(c=>ids.has(String(c.id))),$('routeGroup').value).total;
  const size=Number($('routeSize').value),pages=Math.max(1,Math.ceil(matched.length/size));routePage=Math.min(routePage,pages-1);
  const age=t=>{if(t===null)return '未提供';const mins=Math.max(0,Math.floor((Date.now()-t)/60000));const d=Math.floor(mins/1440),h=Math.floor(mins%1440/60);return d?`${d} 天 ${h} 小时`:`${h} 小时 ${mins%60} 分`;};
  const bjTime=t=>new Date(t).toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'}).slice(0,16);
  const cells=(r,i)=>`<td>${r===total?'<b>合计（搜索结果）</b>':`<span class="route-dot c${i%7}"></span>${esc(r.pickup)}<span class="arrow">→</span>${esc(r.dropoff)}`}</td><td class="r">${r.count}</td><td class="r">${fmt(r.reward)}</td><td class="r">${vol(r.volume)}</td><td class="r">${fmt(r.collateral)}</td><td class="r">${fmt(Math.round(r.rate))}</td><td>${age(r.firstIssued)}</td><td>${r.firstIssued===null?'未提供':esc(bjTime(r.firstIssued))}</td><td>${r===total?'':`<button class="route-use" type="button" data-route-ids="${esc(JSON.stringify(r.ids))}">⧉ 按此路线装箱</button>`}</td>`;
  $('routeRows').innerHTML=`<tr class="route-total">${cells(total,0)}</tr>`+(matched.length?matched.slice(routePage*size,(routePage+1)*size).map((r,i)=>`<tr>${cells(r,routePage*size+i)}</tr>`).join(''):'<tr><td colspan="9" class="empty">没有符合条件的路线 · 读取 ESI 或调整筛选</td></tr>');
  $('routePage').textContent=`第 ${routePage+1} / ${pages} 页 · 共 ${matched.length} 条路线 · ${total.count} 份合同`;$('routePrev').disabled=routePage===0;$('routeNext').disabled=routePage>=pages-1;persistWorkspace();
}
function useRoute(list){return switchWorkspace(()=>applyRoute(list));}
function applyRoute(list){const ids=new Set(list);const rows=contracts.filter(c=>ids.has(String(c.id)));if(rows.some(c=>!c.system||!c.destinationSystem))return notice('这条路线的星系尚未补全，请等待地点解析，或导入出发星系和目的星系。',true);fleetExcluded.clear();routeOrigins.clear();routeDestinations.clear();for(const c of rows){routeOrigins.add(c.system);routeDestinations.add(c.destinationSystem);}$('origin').value='';$('regionFilter').value='';$('search').value='';invalidate();render();location.hash='#fleet';}
$('routeRows').onclick=e=>{const b=e.target.closest('[data-route-ids]');if(b)useRoute(JSON.parse(b.dataset.routeIds));};
document.addEventListener('courier:use-route',e=>useRoute(e.detail.ids));
for(const id of ['routeGroup','routeSize','routeSearch','routeMinCount','routePackable'])$(id).addEventListener('input',()=>{routePage=0;renderRoutes();});
$('routePrev').onclick=()=>{routePage=Math.max(0,routePage-1);renderRoutes();};$('routeNext').onclick=()=>{routePage++;renderRoutes();};
$('includeRelated').onchange=()=>{invalidate();render();};
function availablePool(){return contracts.filter(c=>!c.virtual&&(c.status==='outstanding'||!esiMode&&!c.status)&&(c.source!=='军团'||c.companyInternal===true)&&(!c.deadline||Date.parse(c.deadline)>Date.now()));}
function emit(pool){const detail={contracts:contracts.filter(c=>!c.virtual),pool,owner:planOwner,esiMode,loggedIn,fetchedAt:esiMode?lastFetchedAt:null,source:$('source').value,money};window.courierState=detail;document.dispatchEvent(new CustomEvent('courier:render',{detail}));}
function renderFleetList(){if(!$('fleetRows'))return;const rows=fleetVisible(),q=$('fleetSearch').value.trim().toLowerCase(),shown=rows.filter(c=>!q||[c.id,c.system,c.destinationSystem,c.origin,c.destination,money(c.reward)].join(' ').toLowerCase().includes(q)),limit=400;
 const picked=rows.filter(c=>!fleetExcluded.has(c.id)).length;$('fleetCount').textContent=`（已选择 ${picked} / ${rows.length}）`;$('drawerCount').textContent=`${picked} / ${rows.length}`;
 $('fleetAll').checked=rows.length>0&&rows.every(c=>!fleetExcluded.has(c.id));$('fleetAll').indeterminate=rows.some(c=>!fleetExcluded.has(c.id))&&!$('fleetAll').checked;
 const tag=c=>c.virtual?'<span class="badge">虚拟 · '+esc(c.name)+'</span>':c.status==='in_progress'?'<span class="badge orange">运输中</span>':c.availability==='public'?'<span class="badge green">公开</span>':c.availability==='corporation'?'<span class="badge">军团</span>':c.availability==='personal'?'<span class="badge">指定</span>':`<span class="badge gray">${esc(states[c.status]||c.status||'导入')}</span>`;
 $('fleetRows').innerHTML=shown.length?shown.slice(0,limit).map(c=>`<tr><td><input type="checkbox" data-fleet-id="${esc(c.id)}" ${!fleetExcluded.has(c.id)?'checked':''} aria-label="选择合同 ${esc(c.id)}"></td><td>${esc(c.id)}<small>${esc(c.system||'')} → ${esc(c.destinationSystem||'')}</small></td><td class="r">${vol(esiVol(c))}</td><td class="r">${money(c.reward)}</td><td class="r">${money(c.collateral)}</td><td>${tag(c)}</td></tr>`).join('')+(shown.length>limit?`<tr><td colspan="6" class="empty">仅显示前 ${limit} 份，请用搜索缩小范围</td></tr>`:''):'<tr><td colspan="6" class="empty">没有符合当前路线与筛选的合同</td></tr>';}
async function corporationIdentity(){
  try{const c=await api('/api/corporation');const match=c.name.toLowerCase()==='imperial transcontinental logistics';$('corpIdentity').textContent=`实际读取军团：${c.name}（ID ${c.id}） · ${match?'与目标军团一致':'与目标 Imperial Transcontinental Logistics 不一致，请检查登录角色'}`;}catch(e){$('corpIdentity').textContent='军团身份核对失败：'+e.message;}
}
function setData(data,preserve=false){data=[...data.filter(c=>!c.virtual),...(cargoState?.items||[])];const oldSelected=new Set(selected),oldIds=new Set(contracts.map(c=>c.id));const filterValues=Object.fromEntries(["regionFilter","origin","priority"].map(id=>[id,$(id).value]));++dataRevision;invalidate();contracts=data;selected=new Set(data.filter(c=>c.category!=='other'||c.source==='军团'&&c.status==='outstanding').map(c=>c.id));const systems=[...new Set(data.map(c=>c.system))].sort();$('regionFilter').innerHTML='<option value="">全部区域</option>'+[...new Set(data.map(c=>c.originRegion||'未知区域'))].sort().map(r=>`<option value="${esc(r)}">${esc(r)}</option>`).join('');for(const id of ['origin','priority']){$(id).innerHTML=`<option value="">${id==='origin'?'全部星系':'无 · 总奖励优先'}</option>`+systems.map(s=>`<option value="${esc(s)}">${esc(s)}</option>`).join('');}if(preserve){selected=new Set(data.filter(c=>oldIds.has(c.id)?oldSelected.has(c.id):c.category!=="other"||c.source==="军团"&&c.status==="outstanding").map(c=>c.id));for(const [id,value] of Object.entries(filterValues))if([...$(id).options].some(o=>o.value===value))$(id).value=value;}render();}
async function enrichLocations(revision){
  if(locationBusy)return;locationBusy=true;try{
  const ids=[...new Set(contracts.flatMap(c=>[c.start_location_id,c.end_location_id]).filter(Boolean))];
  for(let i=0;i<ids.length;i+=20){
    if(dataRevision!==revision)return;
    try{
      const data=await api('/api/locations?ids='+ids.slice(i,i+20).join(','));if(dataRevision!==revision)return;
      const lookup=new Map(data.locations.map(l=>[l.id,l]));
      contracts=contracts.map(c=>{const a=lookup.get(c.start_location_id),b=lookup.get(c.end_location_id);return {...c,...(a?{origin:a.name,system:a.system,originRegion:a.region||'未知区域',originRegionId:a.regionId}:{}),...(b?{destination:b.name,destinationSystem:b.system,destinationRegion:b.region||'未知区域'}:{})};});
      for(const [id,field,title] of [['regionFilter','originRegion','全部区域'],['origin','system','全部星系'],['priority','system','无 · 总奖励优先']]){
        const previous=$(id).value;$(id).innerHTML=`<option value="">${title}</option>`+[...new Set(contracts.map(c=>c[field]||'未知区域'))].sort().map(v=>`<option value="${esc(v)}">${esc(v)}</option>`).join('');if([...$(id).options].some(o=>o.value===previous))$(id).value=previous;
      }
      invalidate();render();$('locationProgress').textContent=`地点与区域：${Math.min(i+20,ids.length)} / ${ids.length} 已处理（无法访问的地点保留 ID）`;
    }catch(e){if(dataRevision===revision)$('locationProgress').textContent='地点补全暂停：'+e.message+'；合同与金额已可使用';return;}
  }
  }finally{locationBusy=false;}
}
function capacities(){
  const count=Number($('shipCount').value);if(!Number.isInteger(count)||count<1||count>10)return notice('船数须为 1–10 的整数',true);
  const old=[...$('capacities').querySelectorAll('input')].map(e=>e.value);$('capacities').innerHTML=Array.from({length:count},(_,i)=>`<label>船 ${i+1}<input type="number" min="0" step="0.01" value="${esc(old[i]??$('capAll').value??350703)}" aria-label="船 ${i+1} 容量"> m³</label>`).join('');capSummary();invalidate();
}
function capSummary(){const caps=[...$('capacities').querySelectorAll('input')].map(e=>e.value),same=caps.every(v=>v===caps[0]);$('capSummary').textContent=caps.length?(same?`· ${caps.length} 艘 × ${fmt(Number(caps[0])||0)} m³`:`· ${caps.length} 艘，容量各不相同（逐船设置）`):'';if(same&&caps.length)$('capAll').value=caps[0];}
$('capAll').addEventListener('input',()=>{const v=$('capAll').value;if(v===''||Number(v)<0)return;for(const input of $('capacities').querySelectorAll('input'))input.value=v;capSummary();invalidate();render();});
$('capacities').addEventListener('input',()=>{capSummary();renderPlanKpis();});
function drawer(open){document.body.classList.toggle('drawer-open',open);$('drawerToggle').setAttribute('aria-expanded',open);$('contractDrawer').setAttribute('aria-hidden',!open);}
$('drawerToggle').onclick=()=>drawer(!document.body.classList.contains('drawer-open'));$('drawerClose').onclick=()=>drawer(false);
addEventListener('keydown',e=>{if(e.key==='Escape'&&document.body.classList.contains('drawer-open'))drawer(false);});addEventListener('hashchange',()=>drawer(false));
async function api(path,options){const r=await fetch(path,options),data=await r.json();if(!r.ok)throw Error(data.error);return data;}
$('logout').onclick=async()=>{try{persistWorkspace();await workspaceManager?.flushAll();await api('/api/logout',{method:'POST',headers:{'X-Courier-Request':'1'}});workspaceReady=false;location.href='/';}catch(e){notice(e.message,true);}};
async function session(){const s=await api('/api/session');if($('walletAuth'))$('walletAuth').checked=!!s.grants?.wallet;if(s.grants)$('corpAuth').checked=s.grants.corp;loggedIn=!!s.character;restorePlan(s.character?String(s.character.id):'offline');if(!s.character)$('corpAuth').checked=true;$('identity').textContent=s.character?s.character.name:s.configured?'未登录 · 可使用公开合同与导入':'SSO 尚未配置 · 可使用公开合同与导入';$('login').hidden=!!s.character;$('logout').hidden=!s.character;if(loggedIn){$('autoRefresh').checked=s.monitor!==false;if(s.monitor===null)await api('/api/monitor?enabled=1',{method:'POST',headers:{'X-Courier-Request':'1'}});$('autoInfo').textContent=$('autoRefresh').checked?'自动检查已启用 · 个人合同同步留档':'自动检查已暂停';}else{$('autoInfo').textContent='请登录以自动跟踪个人合同';}return s;}
$('regionSummary').onclick=e=>{const b=e.target.closest('button[data-region]');if(b){$('regionFilter').value=b.dataset.region;invalidate();render();}};
let hintTimer,hintVersion=0;
function showHints(names,message=''){
  $('systemHints').innerHTML=names.map(name=>`<button type="button" class="ghost" data-system="${esc(name)}">${esc(name)}</button>`).join('')+(message?`<span class="muted">${esc(message)}</span>`:'');
}
$('systemQuery').oninput=()=>{
  clearTimeout(hintTimer);const version=++hintVersion,q=$('systemQuery').value.trim().toUpperCase();
  if(q.length<2){showHints([],q?'输入至少 2 个字符':'');return;}
  const local=[...new Set(contracts.map(c=>c.system))].filter(n=>n.toUpperCase().includes(q));
  showHints(local,'正在查询星系名称…');
  hintTimer=setTimeout(async()=>{try{const d=await api('/api/systems?q='+encodeURIComponent(q));if(version!==hintVersion)return;const names=[...new Set([...local,...d.systems.map(s=>s.name)])].slice(0,30);showHints(names,names.length?'点击名称筛选出发星系':'没有匹配的星系');}catch(e){if(version===hintVersion)showHints(local,'完整星系列表暂不可用，可选择已载入合同中的星系');}},350);
};
$('systemHints').onclick=e=>{
  const b=e.target.closest('button[data-system]');if(!b)return;
  const name=b.dataset.system;return switchWorkspace(()=>{if(![...$('origin').options].some(o=>o.value===name))$('origin').add(new Option(name,name));
  $('origin').value=name;$('systemQuery').value=name;$('regionFilter').value='';showHints([]);++hintVersion;invalidate();render();});
};
$('clearSystem').onclick=()=>switchWorkspace(()=>{$('origin').value='';$('systemQuery').value='';showHints([]);++hintVersion;clearTimeout(hintTimer);invalidate();render();});
$('source').onchange=()=>switchWorkspace(()=>{esiMode=false;lastSignature='';
  $('publicRegionBox').hidden=$('source').value!=='public';
  $('category').value=$('source').value==='corporation'?'corpOutstanding':'active';
  setData([]);$('locationProgress').textContent='';notice('已切换来源，请点击“刷新合同（ESI）”读取。');
});
async function refreshContracts(automatic=false){
  if(workspaceTransition||refreshBusy||locationBusy||automatic&&(!$('autoRefresh').checked||lastNextRefreshAt>Date.now()))return;
  refreshBusy=true;$('sync').disabled=$('routeRefresh').disabled=$('topSync').disabled=true;if(!automatic)notice('正在读取合同分页（不等待地点解析）…');
  const revision=dataRevision,mode=$('source').value,region=$('region').value;
  try{const d=await api('/api/contracts?'+new URLSearchParams({source:$('source').value,region}));
    if(revision!==dataRevision||mode!==$('source').value||region!==$('region').value)return;
    const signature=JSON.stringify(d.contracts.map(c=>[c.id,c.status,c.acceptor_id,c.reward,c.collateral,c.volume,c.date_accepted,c.date_completed,c.deadline,c.date_issued,c.start_location_id,c.end_location_id,c.companyInternal,c.category,c.availability]));
    lastNextRefreshAt=d.nextRefreshAt?Date.parse(d.nextRefreshAt):null;const changed=signature!==lastSignature;esiMode=true;lastFetchedAt=d.dataFetchedAt||null;lastSignature=signature;
    if(changed||!automatic){const old=new Map(contracts.map(c=>[c.id,c]));const rows=d.contracts.map(c=>{const prior=old.get(c.id);if(!prior)return c;const keepOrigin=prior.start_location_id===c.start_location_id&&c.system?.startsWith('未知');const keepDestination=prior.end_location_id===c.end_location_id&&c.destinationSystem?.startsWith('未知');return {...c,...(keepOrigin?{origin:prior.origin,system:prior.system,originRegion:prior.originRegion,originRegionId:prior.originRegionId}:{}),...(keepDestination?{destination:prior.destination,destinationSystem:prior.destinationSystem,destinationRegion:prior.destinationRegion}:{})};});setData(rows,true);}else render();
    if(d.source==='corporation'&&!automatic){const internal=d.contracts.filter(c=>c.companyInternal).length;$('corpIdentity').textContent='军团 ID '+d.corporationId+' · 内部/指定给军团 '+internal+' 份';void corporationIdentity();}
    $('autoInfo').textContent='最近检查 '+new Date().toLocaleTimeString('zh-CN')+(changed?' · 合同状态已更新':' · 暂无状态变化');
    if(!automatic||changed)notice('已取得 '+d.contracts.length+' 份快递合同。'+d.warnings.join('；'),d.warnings.length>0);
    if(changed||!automatic){$('locationProgress').textContent='正在补齐地点与区域…';void enrichLocations(dataRevision);}
    if(loggedIn)void api('/api/personal?sync=1').catch(e=>{$('autoInfo').textContent='个人档案同步失败：'+e.message;});
  }catch(e){$('autoInfo').textContent='本次检查失败，保留原数据：'+e.message;$('routeRefreshInfo').textContent+=' · 刷新失败，保留原数据';if(!automatic)notice(e.message,true);}
  finally{refreshBusy=false;$('sync').disabled=$('routeRefresh').disabled=$('topSync').disabled=false;}
}
$('sync').onclick=()=>refreshContracts(false);
$('autoRefresh').onchange=async()=>{try{if(loggedIn)await api('/api/monitor?enabled='+($('autoRefresh').checked?'1':'0'),{method:'POST',headers:{'X-Courier-Request':'1'}});$('autoInfo').textContent=$('autoRefresh').checked?'自动检查已启用':'自动检查已暂停';if($('autoRefresh').checked&&loggedIn&&!esiMode)void refreshContracts(false);}catch(e){$('autoRefresh').checked=false;notice(e.message,true);}};
setInterval(()=>{if(esiMode&&$('autoRefresh').checked&&(loggedIn||$('source').value==='public'))void refreshContracts(true);},30000);
$('importToggle').onclick=()=>{$('importBox').hidden=!$('importBox').hidden;};
$('file').onchange=async()=>{const f=$('file').files[0];if(!f)return;if(f.size>5*1024*1024)return notice('文件须小于 5 MB',true);$('paste').value=await f.text();};
$('import').onclick=()=>{try{esiMode=false;lastSignature='';$('autoInfo').textContent='导入模式 · 列表自动刷新暂停，个人跟踪独立运行';const imported=parseImport($('paste').value);$('category').value='active';routeOrigins.clear();routeDestinations.clear();setData(imported);notice(`已导入 ${contracts.length} 份合同。导入替换了当前列表；归属与可接受性未经过 ESI 验证。`);}catch(e){notice(e.message,true);}};
$('export').onclick=()=>{const blob=new Blob([JSON.stringify(chosen(),null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='eve-courier-contracts.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
$('demo').onclick=()=>{esiMode=false;lastSignature='';$('autoInfo').textContent='示例模式 · 列表自动刷新暂停，个人跟踪独立运行';routeOrigins.clear();routeDestinations.clear();$('category').value='active';
  const volumes=[180000,170000,120000,80000,65000,250000,100000,50178,220000,90000,155000,45000];
  setData(volumes.map((volume,i)=>({id:'DEMO-'+(i+1),origin:i%4===0?'Jita IV · Caldari Navy':i%3===0?'UALX-3 · 中转站':'HY-RWO · 物流中心',system:i%4===0?'Jita':i%3===0?'UALX-3':'HY-RWO',destination:i%4===0?'C-J6MT · 物流中心':'Jita IV · Caldari Navy',volume,reward:[90,110,85,60,39,150,72,40,140,65,95,28][i]*1e6,collateral:(i+1)*250e6,status:i===2?'in_progress':'outstanding',category:i===2?'accepted':'candidate',deadline:new Date(Date.now()+86400000*(i+1)).toISOString(),source:'军团',companyInternal:true,availability:'corporation',date_issued:new Date(Date.now()-(i+1)*3600000).toISOString(),destinationSystem:i%4===0?'C-J6MT':'Jita',originRegion:i%4===0?'The Forge':i%3===0?'Immensea':'Catch',destinationRegion:i%4===0?'Immensea':'The Forge'})));notice('已载入演示合同（非真实 ESI 数据）。可调整第二艘容量为 300,178 m³，体验装箱。');
};
for(const id of ['category','origin','regionFilter','search','expired'])$(id).addEventListener('input',()=>{if(id==='origin')return switchWorkspace(()=>{$('systemQuery').value=$('origin').value;showHints([]);++hintVersion;invalidate();render();});invalidate();render();});$('unit').onchange=()=>{render();if(currentPlan)renderCurrentPlan();persistWorkspace();};
$('rows').onchange=e=>{const id=e.target.dataset.id;if(id){e.target.checked?selected.add(id):selected.delete(id);invalidate();render();}};
$('fleetRows').onchange=e=>{const id=e.target.dataset.id;if(id){e.target.checked?selected.add(id):selected.delete(id);invalidate();render();}};
$('fleetRows').onchange=e=>{const id=e.target.dataset.fleetId;if(!id)return;e.target.checked?fleetExcluded.delete(id):fleetExcluded.add(id);invalidate();render();};
$('fleetAll').onchange=()=>{for(const c of fleetVisible())$('fleetAll').checked?fleetExcluded.delete(c.id):fleetExcluded.add(c.id);invalidate();render();};
$('fleetSearch').oninput=renderFleetList;
$('all').onchange=()=>{for(const c of visible())$('all').checked?selected.add(c.id):selected.delete(c.id);invalidate();render();};
$('shipCount').onchange=capacities;for(const [id,other] of [['group','groupRegion'],['groupRegion','group']])$(id).addEventListener('input',()=>{if($(id).checked)$(other).checked=false;invalidate();});for(const id of ['capacities','group','priority','searchEffort','budgetEnabled','budgetValue','volumeFirst'])$(id).addEventListener('input',invalidate);
const effortMs=v=>({deep:30000,deep45:45000,deep60:60000})[v]||4000;
$('optimize').onclick=async()=>{try{await cargoClient?.ready;await cargoClient?.refresh();}catch(e){return notice(e.message,true);}if(!cargoState)return notice('包裹状态尚未读取，请刷新页面',true);
  const rows=fleetChosen();if(!rows.length)return planError('请先勾选符合当前路线和出发星系的未接受合同。');
  const caps=[...$('capacities').querySelectorAll('input')].map(e=>Number(e.value));
  const count=Number($('shipCount').value);if(!Number.isInteger(count)||count<1||count>10||caps.length!==count)return planError('请设置本次实际出发船数（1–10）及对应容量');
  if(caps.some(c=>!Number.isFinite(c)||c<0))return planError('每艘船的剩余容量须为非负数');
  let budget;try{budget=collateralBudget($('budgetEnabled').checked,$('budgetValue').value);}catch(e){return planError(e.message);}
  invalidate();$('goalHint').hidden=true;$('optimize').disabled=true;notice('正在生成装箱计划，体积与金额统一保留两位小数计算。');$('plan').textContent='正在搜索整份合同组合（最多 '+(effortMs($('searchEffort').value)/1000)+' 秒）…';
  try{worker=new Worker('/worker.mjs',{type:'module'});}catch(e){return planError('无法启动装箱计算：'+e.message);}
  worker.onmessage=({data})=>{
    worker.terminate();worker=null;$('optimize').disabled=false;if(data.error){if(cargoState?.task){currentPlan=cargoState.task.plan;renderCurrentPlan();return notice(data.error,true);}return planError(data.error);}cargoClient?.accept(data.cargo);if(!['OPTIMAL','FEASIBLE'].includes(data.result?.status)){if(cargoState?.task){currentPlan=cargoState.task.plan;renderCurrentPlan();}return notice('当前约束无可用新方案，原方案保留：'+data.result?.status,true);}
    try{currentPlan=snapshot(data.result,{group:$('group').checked,groupRegion:$('groupRegion').checked});renderCurrentPlan();notice('装箱计算已完成，请查看下方方案与求解状态。');goalResult(rows,caps,budget,data.result);}catch(e){currentPlan=null;planError('方案显示失败：'+e.message);}
  };
  worker.onerror=()=>{invalidate(true);planError('装箱计算发生错误，请刷新页面后重试');};
  worker.postMessage({rows,capacities:caps,cargoOwner:cargoState.owner,cargoRevision:cargoState.revision,options:{group:$('group').checked,groupRegion:$('groupRegion').checked,stage:'recommendation',...($('volumeFirst').checked?{priority:'volume'}:{}),collateralBudget:budget,timeLimit:effortMs($('searchEffort').value),nodeLimit:($('searchEffort').value==='fast'?1500000:12000000)}});
};
$('expandDetails').onchange=()=>{for(const details of $('plan').querySelectorAll('.ship-details'))details.open=$('expandDetails').checked;};
$('plan').addEventListener('click',e=>{const button=e.target.closest('[data-plan-select-ids]');if(!button)return;try{const ids=JSON.parse(button.dataset.planSelectIds);selected=new Set(ids);render();notice('已只勾选本方案分配到船的合同。接受操作请在游戏内完成；建议先锁定方案。');}catch{notice('方案编号异常，请重新生成。',true);}});
$('plan').addEventListener('toggle',()=>{const details=[...$('plan').querySelectorAll('.ship-details')];$('expandDetails').checked=details.length>0&&details.every(d=>d.open);$('expandDetails').indeterminate=details.some(d=>d.open)&&!$('expandDetails').checked;},true);
capacities();render();session().then(async profile=>{const restored=await initializeWorkspaces(profile);await initializeCargo();checkPickups();if(loggedIn&&$('autoRefresh').checked&&(!restored||esiMode&&(!lastNextRefreshAt||lastNextRefreshAt<=Date.now())))void refreshContracts(false);}).catch(e=>notice(e.message,true));
import {collateralBudget,formatBudget} from './budget.mjs';
// 剩余船队优化已按用户要求暂时下线（remaining-*.mjs 保留在项目中，日后可重新接入）。

const workspaceControls=['source','region','category','origin','priority','regionFilter','search','expired','includeRelated','routeGroup','routeSize','routeSearch','routeMinCount','routePackable','fleetSearch','unit','shipCount','capAll','group','groupRegion','volumeFirst','searchEffort','budgetEnabled','budgetValue','autoRefresh','expandDetails'];
function workspaceKey(){return JSON.stringify([$('source').value,$('region').value,[...routeOrigins].sort(),[...routeDestinations].sort()]);}
function captureWorkspace(){return {version:1,contractCache:true,summaryOrigins:[...summaryOrigins],summaryDestinations:[...summaryDestinations],fleetExcluded:[...fleetExcluded],selected:[...selected],origins:[...routeOrigins],destinations:[...routeDestinations],controls:Object.fromEntries(workspaceControls.filter(id=>$(id)).map(id=>[id,$(id).type==='checkbox'?$(id).checked:$(id).value])),capacities:[...$('capacities').querySelectorAll('input')].map(n=>n.value),plan:currentPlan,locked:planLocked,routePage,esiMode,lastSignature,lastFetchedAt,lastNextRefreshAt,view:location.hash,details:[...document.querySelectorAll('details[id]')].map(d=>[d.id,d.open])};}
function persistWorkspace(){if(!workspaceReady||workspaceTransition)return;lastWorkspaceSnapshot=structuredClone(captureWorkspace());workspaceManager.save(activeWorkspace,lastWorkspaceSnapshot);}
function applyWorkspace(state){if(!state||state.version!==1||!Array.isArray(state.contracts))return false;
 for(const [set,values] of [[routeOrigins,state.fleetExcluded?state.origins:[]],[routeDestinations,state.fleetExcluded?state.destinations:[]],[summaryOrigins,state.summaryOrigins],[summaryDestinations,state.summaryDestinations],[fleetExcluded,state.fleetExcluded]]){set.clear();for(const value of values||[])set.add(value);}
 for(const [id,value] of Object.entries(state.controls||{}))if($(id)){if($(id).type==='checkbox')$(id).checked=!!value;else $(id).value=value;}
 setData(state.contracts);selected=new Set(state.selected||[]);
 for(const id of ['origin','priority','regionFilter'])if(state.controls?.[id]!=null){const value=state.controls[id];if(value&&![...$(id).options].some(o=>o.value===value))$(id).add(new Option(value,value));$(id).value=value;}
 $('shipCount').value=state.capacities?.length||state.controls?.shipCount||3;capacities();for(const [i,n] of [...$('capacities').querySelectorAll('input')].entries())n.value=state.capacities?.[i]??350703;capSummary();
 currentPlan=state.plan?loadSnapshot({getItem:()=>JSON.stringify(state.plan)},''):null;planLocked=!!state.locked&&!!currentPlan;routePage=state.routePage||0;esiMode=!!state.esiMode;lastSignature=state.lastSignature||'';lastFetchedAt=state.lastFetchedAt||null;lastNextRefreshAt=state.lastNextRefreshAt||null;
 $('publicRegionBox').hidden=$('source').value!=='public';render();if(currentPlan)renderCurrentPlan();lockUI();for(const [id,open] of state.details||[])if($(id)?.tagName==='DETAILS')$(id).open=!!open;return true;
}
// 工作分组已按用户要求移除：路线/来源变化不再切换分组，只保存一份页面状态
async function switchWorkspace(mutate){mutate?.();persistWorkspace();}
async function initializeWorkspaces(profile){workspaceTransition=true;const owner=profile?.userId?profile.userId+':'+(profile.character?.id||'account'):'offline';workspaceManager=createWorkspaceState({owner,onError:()=>{}});
 activeWorkspace='main';let saved=await workspaceManager.read('main');if(!saved){const index=await workspaceManager.read('__index');if(index?.lastGroup)saved=await workspaceManager.read(index.lastGroup);}
 // 页面状态只存筛选/勾选/方案；合同列表从服务端缓存读取（旧快照里自带合同的照常使用）
 if(saved&&!Array.isArray(saved.contracts)){try{const r=await fetch('/api/contracts?'+new URLSearchParams({cached:'1',source:saved.controls?.source||'corporation',region:saved.controls?.region||''})),d=await r.json();saved.contracts=r.ok&&d.cached?d.contracts:[];if(r.ok&&d.cached&&!saved.lastFetchedAt)saved.lastFetchedAt=d.dataFetchedAt;}catch{saved.contracts=[];}}
 const restored=applyWorkspace(saved)&&contracts.length>0;workspaceReady=true;workspaceTransition=false;persistWorkspace();if(!location.hash&&saved?.view)location.hash=saved.view;return restored;
}
document.addEventListener('input',e=>{if(e.target.closest('#capacities')||workspaceControls.includes(e.target.id))persistWorkspace();});document.addEventListener('change',e=>{if(workspaceControls.includes(e.target.id)||e.target.matches('[data-id]'))persistWorkspace();});addEventListener('hashchange',persistWorkspace);addEventListener('pagehide',()=>{persistWorkspace();void workspaceManager?.flushAll();});

async function initializeCargo(){
 const legacyPlan=currentPlan,legacyLocked=planLocked;
 cargoClient=createCargoClient({onError:message=>notice(message,true),onChange:value=>{
  const oldPlan=cargoState?.task?.plan;cargoState=value;
  if(worker){worker.terminate();worker=null;}
  setData(contracts.filter(c=>!c.virtual),true);
  if(value.task){const savedPlan=value.task.plan;planLocked=Object.keys(value.task.locks||{}).length>0||value.task.frozen?.some(Boolean);if(!cargoReady||oldPlan?.createdAt!==savedPlan.createdAt){$('shipCount').value=savedPlan.result.ships.length;capacities();for(const [i,n] of [...$('capacities').querySelectorAll('input')].entries())n.value=savedPlan.result.ships[i].capacity;capSummary();}currentPlan=savedPlan;renderCurrentPlan();}
  cargoReady=true;lockUI();
 }});
 await cargoClient.ready;if(!cargoClient.value)throw Error('虚拟包裹状态读取失败');
 if(!cargoClient.value.task&&legacyPlan)await cargoClient.action({action:'adopt',plan:legacyPlan,locked:legacyLocked});
 if(!$('category').querySelector('option[value="virtual"]'))$('category').add(new Option('仅虚拟包裹','virtual'));
}

// ── 最佳奖励 / 最佳装箱：记录同一组输入下两种目标的结果，供对比；奖励模式没装满但候选够装满时提示切换
const goalRuns={};
function goalResult(rows,caps,budget,result){
 const sig=JSON.stringify([rows.map(c=>String(c.id)).sort(),caps,budget,$('group').checked,$('groupRegion').checked]),goal=result.priority==='volume'?'volume':'reward',cap=caps.reduce((n,c)=>n+c,0);
 if(goalRuns.sig!==sig){for(const k of Object.keys(goalRuns))delete goalRuns[k];goalRuns.sig=sig;}
 goalRuns[goal]={reward:result.reward,volume:result.volume,collateral:result.collateral,fill:cap>0?result.volume/cap:0,proven:result.status==='OPTIMAL'};
 const pool=rows.reduce((n,c)=>n+Number(c.volume||0),0),r=goalRuns.reward,v=goalRuns.volume,pct=x=>(x*100).toFixed(1)+'%';
 const line=(name,x,on)=>x?`<span class="goal-run${on?' on':''}"><b>${name}</b> 奖励 ${money(x.reward)} ISK · 装载 ${pct(x.fill)} · ${vol(x.volume)} m³${x.proven?'':' · 未证明最优'}</span>`:'';
 let html='',canFill=goal==='reward'&&cap>0&&pool>=cap*0.99&&r.fill<0.97;
 if(canFill)html+=`<p>候选合同总体积 ${vol(pool)} m³，足够装满这 ${caps.length} 艘船（${fmt(cap)} m³），但最佳奖励方案只装了 ${pct(r.fill)}。</p><button type="button" class="primary sm" data-goal-switch="volume">切换为最佳装箱并重算</button>`;
 if(r&&v)html+=`<div class="goal-compare">${line('最佳奖励',r,goal==='reward')}${line('最佳装箱',v,goal==='volume')}<small>奖励差 ${money(r.reward-v.reward)} ISK · 多装 ${vol(v.volume-r.volume)} m³</small></div>`+(goal==='volume'?'<button type="button" class="ghost sm" data-goal-switch="reward">切回最佳奖励并重算</button>':'');
 $('goalHint').innerHTML=html;$('goalHint').hidden=!html;
}
$('goalHint').addEventListener('click',e=>{const b=e.target.closest('[data-goal-switch]');if(!b||planLocked)return;$('volumeFirst').checked=b.dataset.goalSwitch==='volume';persistWorkspace();$('optimize').click();});
// ── 押金预算：单位格式化、快捷金额、当前角色钱包余额
function setBudget(text){$('budgetValue').value=text;$('budgetEnabled').checked=true;for(const id of ['budgetValue','budgetEnabled'])$(id).dispatchEvent(new Event('input',{bubbles:true}));persistWorkspace();}
$('budgetValue').addEventListener('blur',()=>{const v=$('budgetValue').value.trim();if(!v)return;const f=formatBudget(v);if(f&&f!==v)setBudget(f);else if(f&&!$('budgetEnabled').checked)setBudget(f);});
document.querySelector('.budget-chips').addEventListener('click',e=>{const b=e.target.closest('[data-budget]');if(b)setBudget(b.dataset.budget);});
$('budgetWallet').onclick=async()=>{const info=$('budgetWalletInfo'),btn=$('budgetWallet');btn.disabled=true;info.textContent='正在读取钱包…';
 try{const r=await fetch('/api/main-wallet'),d=await r.json();if(!r.ok)throw Error(d.error||'读取失败');if(!d.granted){info.textContent=d.reason||'当前角色尚未授权钱包';return;}
  const isk=String(Math.floor(d.balance));setBudget(formatBudget(isk)||isk);info.textContent=`${d.name} 余额 ${formatBudget(isk)} · ${new Date(d.fetchedAt).toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit'})}`;}
 catch(e){info.textContent='读取钱包失败：'+e.message;}finally{btn.disabled=false;}};
