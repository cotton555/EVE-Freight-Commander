import {vol,esiVol} from './volume.mjs';
import {pickupTransportRows,pickupLabels} from './pickup-ui.mjs';
import {createCargoClient,cargoControls} from './cargo-client.mjs';
import {createWorkspaceState} from './workspace-state.mjs';
import {acceptedContracts,snapshot,loadSnapshot,planMarkup} from './plan-view.mjs';
import {matchesSystems} from './routes.mjs';
const $=id=>document.getElementById(id),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>Number(n||0).toLocaleString('zh-CN',{maximumFractionDigits:2}),money=n=>n>=1e9?fmt(n/1e9)+'b':n>=1e6?fmt(n/1e6)+'m':fmt(n);
export function setupAcceptedPlanner(){
 let stateManager=null,stateOwner='',stateReady=false,stateRestoring=false;
 let cargoState=null,cargoClient=null,adoptingLegacy=false;
 async function adoptAcceptedLegacy(){if(!planMatchesFleet(current)||isDemo||!stateReady||!current||!cargoClient?.value||cargoState?.task||adoptingLegacy)return;adoptingLegacy=true;try{await cargoClient.action({action:'adopt',plan:current,locked:true});}catch(e){$('acceptedInfo').textContent='原固定方案仍保留：'+e.message;}finally{adoptingLegacy=false;}}
 let owner=null,all=[],rows=[],selected=new Set(),excluded=new Set(),current=null,worker=null,isDemo=false,personal=null;
 const operational=data=>pickupTransportRows(data.pickups||[],data.contracts);
 const planStatuses=data=>[...operational(data),...(data.pickups||[]).filter(entry=>['void','withdrawn'].includes(entry.status)).map(entry=>({id:entry.id,pickupStatus:entry.status}))];
 const origins=new Set(),destinations=new Set(),key=()=> 'eve-courier-accepted-plan:'+owner;
 function stop(){if(worker){worker.terminate();worker=null;}syncButton();}
 // 已锁定/冻结在船上的合同固定参与组合：不能取消勾选、不受路线筛选影响（要移除请先解锁），避免每次改勾选都报“已锁定”
 const isLocked=c=>!isDemo&&cargoState?.owner===stateOwner&&cargoState?.task?.locks?.[c.id]!=null;
 const isOn=c=>isLocked(c)||(c.virtual?selected.has(c.id):!excluded.has(c.id));
 const picked=()=>rows.filter(c=>isLocked(c)||isOn(c)&&matchesSystems(c,origins,destinations));
 $('acceptedClearRoute').onclick=()=>{origins.clear();destinations.clear();render();};
 function syncButton(){if(cancelRun)cancelRun.hidden=!worker;const n=picked().length;$('acceptedOptimize').disabled=!!worker||!n;$('acceptedOptimize').title=n?'':'请先在合同列表中勾选要组合的合同';}
 let autoTimer=null,fleetGeneration=0,runGeneration=0,fleetEditedLocally=false;
 let fleetState=null,fleetSaveTimer=null,fleetSaving=Promise.resolve();
 const capacityInputs=()=>[...$('acceptedCapacities').querySelectorAll('input')];
 const planMatchesFleet=plan=>{const caps=capacityInputs().map(input=>input.value);return !!plan&&plan.result.ships.length===Number($('acceptedShips').value)&&plan.result.ships.length===caps.length&&plan.result.ships.every((ship,i)=>caps[i]!==''&&Math.round(ship.capacity*100)===Math.round(Number(caps[i])*100));};
 async function fleetRequest(body){
  const reply=await fetch('/api/accepted-fleet',body?{method:'POST',headers:{'Content-Type':'application/json','X-Courier-Request':'1'},body:JSON.stringify(body)}:{});
  const data=await reply.json();
  if(!reply.ok)throw Object.assign(Error(data.error||'读取船队失败'),{status:reply.status});
  return data;
 }
 function scheduleFleetSave(){
  clearTimeout(fleetSaveTimer);
  if(isDemo||!stateReady||!fleetState)return;
  const profile=stateOwner,generation=fleetGeneration;
  fleetSaveTimer=setTimeout(()=>{
   fleetSaving=fleetSaving.catch(()=>{}).then(async()=>{
    if(profile!==stateOwner||generation!==fleetGeneration)return;
    const caps=capacityInputs().map(input=>input.value===''?NaN:Number(input.value));
    if(caps.length!==Number($('acceptedShips').value)||caps.some(v=>!Number.isFinite(v)||v<0))return;
    const saved=await fleetRequest({owner:profile,capacities:caps,revision:fleetState.revision});
    if(profile===stateOwner){fleetState=saved;saveAcceptedState();}
   }).catch(error=>{$('acceptedInfo').textContent=error.message;});
  },350);
 }
 function fleetEdited(){fleetEditedLocally=true;fleetGeneration++;runGeneration++;clearTimeout(autoTimer);stop();if(!planMatchesFleet(current))current=null;drawPlan();saveAcceptedState();scheduleFleetSave();}
 function selectionChanged(){render();clearTimeout(autoTimer);if(!picked().length){stop();if(!cargoState?.task)current=null;try{if(!isDemo)localStorage.removeItem(key());}catch{}render();return;}autoTimer=setTimeout(()=>run(true),500);}
 function capacities(){const count=Number($('acceptedShips').value);if(!Number.isInteger(count)||count<1||count>10){$('acceptedInfo').textContent='船数须为 1–10。';return;}const old=[...$('acceptedCapacities').querySelectorAll('input')].map(c=>c.value);$('acceptedCapacities').innerHTML=Array.from({length:count},(_,i)=>`<label>船 ${i+1}<input type="number" min="0" step="0.01" value="${esc(old[i]??$('acceptedCapAll')?.value??350703)}" aria-label="已接受运输船 ${i+1} 容量">m³</label>`).join('');capSummary();}
 function drawPlan(){renderCompletePlans();lockAll.textContent=Object.keys(cargoState?.task?.locks||{}).length?'解锁全部':'锁定全部';lockAll.disabled=isDemo||!current&&!Object.keys(cargoState?.task?.locks||{}).length;if(!current){$('acceptedPlan').innerHTML='<p class="plan-placeholder">尚未组合 · 设置船只后点击“组合已接受快递”。生成后方案自动固定。</p>';if($('acceptedTitle'))$('acceptedTitle').innerHTML='装船方案 <small>尚未计算</small>';return;}const opened=[...$('acceptedPlan').querySelectorAll('.ship-details')].map(d=>d.open);$('acceptedPlan').innerHTML=planMarkup(current,{money,locked:isDemo||!!(Object.keys(cargoState?.task?.locks||{}).length||cargoState?.task?.frozen?.some(Boolean)),latest:all,context:'accepted',characterId:isDemo?null:owner,layout:'fleet',expanded:$('acceptedExpand')?.checked});cargoControls($('acceptedPlan'),isDemo?null:cargoState,cargoClient);const t=$('acceptedTitle');if(t){const n=current.result.ships.filter(x=>x.contracts.length).length;const assigned=current.result.ships.reduce((sum,ship)=>sum+ship.contracts.length,0),waiting=current.result.unassigned.length;t.innerHTML=`装船方案 <small>已装 ${assigned}／${assigned+waiting} 份 · ${waiting?`待装 ${waiting} 份`:'已全部装船'} · ${n}／${current.result.ships.length} 艘已装载</small>`;}for(const [i,d] of [...$('acceptedPlan').querySelectorAll('.ship-details')].entries())d.open=opened[i]??false;}
 function renderCompletePlans(){
  const panel=$('acceptedCompletePlans');
  const plans=isDemo||cargoState?.owner!==stateOwner?[]:cargoState?.completePlans||[];
  panel.hidden=!plans.length;
  if(!plans.length)return;
  const usable=plans.some(plan=>planMatchesFleet(plan));
  const partial=(current?.result.unassigned.length??0)>0;
  const open=panel.querySelector?.('details')?.open??(partial&&usable);
  panel.innerHTML='<details'+(open?' open':'')+'><summary>'+(partial&&usable?'本轮有合同待装 · 查看已保存的完整方案':'已保存的完整方案')+' · '+plans.length+' 个</summary><ul>'+plans.map(plan=>{
   const assigned=plan.result.ships.reduce((count,ship)=>count+ship.contracts.length,0);
   const time=new Date(plan.createdAt).toLocaleString('zh-CN',{hour12:false});
   const detail=plan.result.unassigned.length?'船舱全部装满':'所选合同全部装船';
   return `<li><span>${esc(time)} · ${plan.result.ships.length} 艘 · ${assigned} 份 · ${detail}</span> <button type="button" class="ghost sm" data-complete-plan="${esc(plan.historyId)}" ${!worker&&planMatchesFleet(plan)?'':'disabled'}>应用方案</button></li>`;
  }).join('')+'</ul></details>';
 }
 $('acceptedCompletePlans').onclick=async event=>{
  const button=event.target.closest('[data-complete-plan]');
  if(!button||worker||isDemo)return;
  clearTimeout(autoTimer);
  button.disabled=true;
  try{
   const collateral=collateralBudget($('acceptedBudgetEnabled').checked,$('acceptedBudgetValue').value);
   const value=await cargoClient.action({action:'restore-complete',historyId:button.dataset.completePlan,
    rows:picked(),capacities:capacityInputs().map(input=>Number(input.value)),
    options:{group:$('acceptedGroup').checked,collateralBudget:collateral}});
   if(value.owner===stateOwner&&planMatchesFleet(value.task?.plan)){
    current=value.task.plan;
    render();
    $('acceptedInfo').textContent='已应用保存的完整装箱方案。';
   }
  }catch(error){$('acceptedInfo').textContent=error.message;}
  finally{button.disabled=false;}
 };
 function render(){
   for(const [host,field,set,side] of [['acceptedOrigins','system',origins,'origin'],['acceptedDestinations','destinationSystem',destinations,'destination']])$(host).innerHTML=[...new Set([...rows.map(c=>c[field]),...set])].sort().map(name=>`<label><input type="checkbox" data-accepted-side="${side}" value="${esc(name)}" ${set.has(name)?'checked':''}>${esc(name)}</label>`).join('')||'<span>暂无运输中合同</span>';
   const matched=rows.filter(c=>isLocked(c)||matchesSystems(c,origins,destinations)),pick=matched.filter(isOn);
   const chosen=picked();if(!worker)$('acceptedInfo').textContent=chosen.length?`已勾选 ${chosen.length} / ${rows.length} 份 · ${vol(chosen.reduce((n,c)=>n+c.volume,0))} m³ · 按现有算法组合，未装载合同留待下一趟；虚拟金额仅供规划`:`本人运输中 ${rows.length} 份 · 尚未勾选合同：请在下方列表勾选要组合的合同`;if($('acceptedPickCount'))$('acceptedPickCount').textContent=`已勾选 ${chosen.length} / ${rows.length}`;syncButton();
   $('acceptedRows').innerHTML=matched.length?matched.map(c=>`<tr><td><input type="checkbox" data-accepted-id="${esc(c.id)}" ${isOn(c)?'checked':''} ${isLocked(c)?'disabled title="已锁定在船上，要取消请先在下方方案中解锁"':''} aria-label="参与组合 ${esc(c.id)}"></td><td>${c.virtual?'虚拟 · '+esc(c.name):esc(c.id)}<small>${c.pickupStatus?esc(pickupLabels[c.pickupStatus])+' · ':''}${c.pickupShip?'原方案船 '+c.pickupShip+' · ':''}${c.companyAccepted?'公司承运 · ':''}${esc(c.system)} → ${esc(c.destinationSystem)}</small></td><td>${vol(esiVol(c))}</td><td>${money(c.reward)}</td></tr>`).join(''):'<tr><td colspan="4" class="empty">当前路线没有可组合的本人运输中合同</td></tr>';drawPlan();saveAcceptedState();
 }
 $('acceptedShips').oninput=()=>{capacities();fleetEdited();};
 function capSummary(){const caps=[...$('acceptedCapacities').querySelectorAll('input')].map(e=>e.value),same=caps.every(v=>v===caps[0]);if($('acceptedCapSummary'))$('acceptedCapSummary').textContent=caps.length?(same?`· ${caps.length} 艘 × ${fmt(Number(caps[0])||0)} m³`:`· ${caps.length} 艘，容量各不相同（逐船设置）`):'';if(same&&caps.length&&$('acceptedCapAll'))$('acceptedCapAll').value=caps[0];}
 $('acceptedCapacities').addEventListener('input',()=>{capSummary();fleetEdited();});
 $('acceptedCapAll')?.addEventListener('input',()=>{const v=$('acceptedCapAll').value;if(v===''||Number(v)<0)return;for(const i of $('acceptedCapacities').querySelectorAll('input'))i.value=v;capSummary();fleetEdited();});
 $('acceptedExpand')?.addEventListener('change',()=>{for(const d of $('acceptedPlan').querySelectorAll('.fship-contracts'))d.open=$('acceptedExpand').checked;});
 for(const host of ['acceptedOrigins','acceptedDestinations'])$(host).onchange=e=>{const set=e.target.dataset.acceptedSide==='origin'?origins:destinations;e.target.checked?set.add(e.target.value):set.delete(e.target.value);render();};
 $('acceptedRows').onchange=e=>{const id=e.target.dataset.acceptedId;if(!id)return;const c=rows.find(x=>x.id===id);if(c&&!c.virtual)e.target.checked?excluded.delete(id):excluded.add(id);else e.target.checked?selected.add(id):selected.delete(id);selectionChanged();};
 $('acceptedSelectAll').onclick=()=>{for(const c of rows.filter(c=>matchesSystems(c,origins,destinations)))c.virtual?selected.add(c.id):excluded.delete(c.id);selectionChanged();};
 $('acceptedSelectNone').onclick=()=>{for(const c of rows)c.virtual?selected.delete(c.id):excluded.add(c.id);selectionChanged();};
 $('acceptedClear').onclick=async()=>{if(!confirm('清除当前装船方案，并解除全部锁定和冻结？已保存的完整方案会保留。'))return;stop();clearTimeout(autoTimer);try{if(!isDemo)await cargoClient.action({action:'reset-plan'});current=null;if(!isDemo)localStorage.removeItem(key());render();$('acceptedInfo').textContent='旧方案、锁定和冻结已清除，可按当前选择重新组合。';}catch(e){$('acceptedInfo').textContent=e.message;}};
 const lockAll=document.createElement('button');lockAll.type='button';lockAll.className='ghost';lockAll.textContent='锁定全部';$('acceptedOptimize').before(lockAll);lockAll.onclick=()=>void cargoClient?.action({action:Object.keys(cargoState?.task?.locks||{}).length?'unlock-all':'lock-all'}).catch(e=>{$('acceptedInfo').textContent=e.message;});
 const cancelRun=document.createElement('button');cancelRun.type='button';cancelRun.className='ghost';cancelRun.textContent='取消装箱';cancelRun.hidden=true;$('acceptedOptimize').before(cancelRun);
 cancelRun.onclick=()=>{runGeneration++;clearTimeout(autoTimer);stop();if(planMatchesFleet(cargoState?.task?.plan))current=cargoState.task.plan;render();$('acceptedInfo').textContent='已取消本次计算。';};
 $('acceptedOptimize').onclick=()=>run(false);
 async function run(auto){
   clearTimeout(autoTimer);clearTimeout(fleetSaveTimer);const request=++runGeneration,requestOwner=owner,requestFleet=fleetGeneration;
   stop();
   const stillCurrent=()=>request===runGeneration&&requestOwner===owner&&requestFleet===fleetGeneration;
   if(!isDemo){try{await fleetSaving;await cargoClient.ready;await cargoClient.refresh();if(fleetState?.owner===stateOwner){const latest=await fleetRequest();if(stillCurrent()&&latest.owner===stateOwner&&latest.capacities?.length===capacityInputs().length&&latest.capacities.every((cap,i)=>cap===Number(capacityInputs()[i].value)))fleetState=latest;}}catch(e){$('acceptedInfo').textContent=e.message;return;}if(!stillCurrent())return;if(!stateReady||!fleetState||fleetState.owner!==stateOwner||!cargoState||cargoState.owner!==stateOwner){$('acceptedInfo').textContent='请等待包裹状态读取';return;}}
   const input=picked(),caps=capacityInputs().map(c=>c.value===''?NaN:Number(c.value));
   const count=Number($('acceptedShips').value);if(!Number.isInteger(count)||count<1||count>10||caps.length!==count){$('acceptedInfo').textContent='请设置本次实际出发船数（1–10）及对应容量。';return;}
   if(!input.length){$('acceptedInfo').textContent='请先在合同列表中勾选要组合的合同。';syncButton();return;}if(caps.some(c=>!Number.isFinite(c)||c<0)){ $('acceptedInfo').textContent='每艘船剩余容量须为非负数。';return;}
   let budget;try{budget=collateralBudget($('acceptedBudgetEnabled').checked,$('acceptedBudgetValue').value);}catch(e){$('acceptedInfo').textContent=e.message;return;}
   stop();current=null;if(!isDemo)localStorage.removeItem(key());drawPlan();const group=$('acceptedGroup').checked,effort=({deep:30000,deep45:45000,deep60:60000,deep300:300000})[$('acceptedEffort').value]||4000,deep=effort>4000;
   const active=new Worker('/worker.mjs',{type:'module'});worker=active;renderCompletePlans();syncButton();$('acceptedInfo').textContent=`正在组合已勾选的 ${input.length} 份合同${auto?'（勾选已变化）':''}…`;
   active.onmessage=({data})=>{if(worker!==active||!stillCurrent())return;stop();if(data.error){renderCompletePlans();$('acceptedInfo').textContent=data.error;void fleetRequest().then(latest=>{if(stillCurrent()&&latest.owner===stateOwner&&latest.capacities?.length===caps.length&&latest.capacities.every((cap,i)=>cap===caps[i]))fleetState=latest;}).catch(()=>{});return;}if(!isDemo){if(data.fleet?.owner===stateOwner)fleetState=data.fleet;cargoClient.accept(data.cargo);}if(!['OPTIMAL','FEASIBLE'].includes(data.result?.status)){current=null;if(!isDemo)localStorage.removeItem(key());render();$('acceptedInfo').textContent='本次未找到可行装船方案，请检查容量或增加搜索时间：'+data.result?.status;return;}const next=snapshot(data.result,{group});if(!planMatchesFleet(next)){$('acceptedInfo').textContent='求解结果与当前船队不一致，请重新组合。';return;}current=next;if(!isDemo)try{localStorage.setItem(key(),JSON.stringify(current));}catch{$('acceptedInfo').textContent='当前方案已固定，但浏览器无法持久保存。';}render();};
   active.onerror=()=>{if(worker!==active||!stillCurrent())return;stop();$('acceptedInfo').textContent='本次计算失败，请重新组合。';};active.postMessage({rows:input,capacities:caps,...(isDemo?{preview:true}:{cargoOwner:cargoState.owner,cargoRevision:cargoState.revision,fleetRevision:fleetState.revision}),options:{group,stage:isDemo?'recommendation':'accepted',...(isDemo?{priority:'virtual'}:{}),collateralBudget:budget,timeLimit:effort,nodeLimit:deep?12000000:1500000}});
 }

 const stateControls=['acceptedGroup','acceptedBudgetEnabled','acceptedBudgetValue','acceptedEffort','acceptedExpand'];
 function saveAcceptedState(){if(!stateReady||stateRestoring||isDemo)return;stateManager.save('accepted-workspace',{controls:Object.fromEntries(stateControls.filter(id=>$(id)).map(id=>[id,$(id).type==='checkbox'?$(id).checked:$(id).value])),origins:[...origins],destinations:[...destinations],selected:[...selected],excluded:[...excluded],...(fleetState?.revision===0?{capacities:capacityInputs().map(input=>input.value)}:{})});}
 async function restoreAcceptedState(data){const profile=data.userId?data.userId+':'+data.character.id:'offline';if(profile===stateOwner)return;if(stateOwner){fleetEditedLocally=false;fleetGeneration++;$('acceptedShips').value=$('acceptedShips').defaultValue;$('acceptedCapacities').replaceChildren();capacities();}stateOwner=profile;stateReady=false;fleetState=null;clearTimeout(fleetSaveTimer);const manager=createWorkspaceState({owner:profile,onError:message=>{$('acceptedInfo').textContent=message;}});stateManager=manager;const restoreFleet=fleetGeneration;const [saved,remoteFleet]=await Promise.all([manager.read('accepted-workspace'),fleetRequest().catch(error=>{$('acceptedInfo').textContent=error.message;return null;})]);if(stateManager!==manager)return;if(remoteFleet?.owner===profile)fleetState=remoteFleet;const storedCaps=remoteFleet?.capacities??saved?.capacities;stateRestoring=true;try{if(saved||storedCaps){for(const [id,v] of Object.entries(saved?.controls||{}))if($(id)&&!['acceptedShips','acceptedCapAll'].includes(id)){$(id).type==='checkbox'?$(id).checked=!!v:$(id).value=v;}if(!fleetEditedLocally&&fleetGeneration===restoreFleet&&storedCaps?.length>=1&&storedCaps.length<=10){fleetGeneration++;runGeneration++;clearTimeout(autoTimer);stop();$('acceptedShips').value=storedCaps.length;capacities();for(const [i,n] of [...$('acceptedCapacities').querySelectorAll('input')].entries())n.value=storedCaps[i];capSummary();}origins.clear();destinations.clear();for(const n of saved?.origins||[])origins.add(n);for(const n of saved?.destinations||[])destinations.add(n);selected.clear();for(const id of saved?.selected||[])selected.add(String(id));excluded.clear();for(const id of saved?.excluded||[])excluded.add(String(id));const restored=(cargoState?.owner===profile?cargoState.task?.plan:null)||(saved?.plan?loadSnapshot({getItem:()=>JSON.stringify(saved.plan)},''):null);if(!worker&&planMatchesFleet(restored))current=restored;render();}}finally{stateRestoring=false;stateReady=true;if(fleetEditedLocally||fleetState?.revision===0&&storedCaps)scheduleFleetSave();saveAcceptedState();void adoptAcceptedLegacy();}}
 $('accepted-planner').addEventListener('input',saveAcceptedState);$('accepted-planner').addEventListener('change',saveAcceptedState);addEventListener('pagehide',()=>{saveAcceptedState();void stateManager?.flushAll();});
 capacities();
 cargoClient=createCargoClient({plan:'accepted',onError:message=>{$('acceptedInfo').textContent=message;},onChange:value=>{
  if(isDemo){cargoState=value;return;}const before=cargoState;cargoState=value;
  const oldIds=new Set(before?.items.map(c=>c.id)||[]);all=[...(personal?planStatuses(personal):[]),...value.items];rows=[...(personal?acceptedContracts(operational(personal),personal.character.id):[]),...value.items];for(const c of value.items)if(!oldIds.has(c.id))selected.add(c.id);
  if(!worker&&value.owner===stateOwner&&planMatchesFleet(value.task?.plan))current=value.task.plan;
  render();void adoptAcceptedLegacy();
 }});
 return {update(data,demo=false){
   personal=data;if(!demo)void restoreAcceptedState(data);
   const oldVirtualIds=new Set(rows.filter(c=>c.virtual).map(c=>c.id));const next=String(data.character.id);isDemo=demo;if(next!==owner){runGeneration++;clearTimeout(autoTimer);stop();owner=next;selected.clear();excluded.clear();origins.clear();destinations.clear();rows=[];current=demo?null:loadSnapshot(localStorage,key());if(!planMatchesFleet(current))current=null;}
   all=[...planStatuses(data),...(demo?[]:cargoState?.items||[])];rows=[...acceptedContracts(operational(data),data.character.id),...(demo?[]:cargoState?.items||[])];if(!demo&&!worker&&cargoState?.owner===stateOwner&&planMatchesFleet(cargoState?.task?.plan))current=cargoState.task.plan;for(const c of rows)if(c.virtual&&!oldVirtualIds.has(c.id))selected.add(c.id);render();
 }};
}
import {collateralBudget} from './budget.mjs';
