// No network, tokens or writes here. Shared preparation/verification for both pages.
export const shipStates={available:'空闲',planned:'已规划',loaded:'已装箱',in_transit:'运输中',completed:'已完成'};
export const id=c=>String(c.id??c.contract_id);
export function units(value){
 const m=String(value??0).trim().match(/^(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);if(!m)throw Error('体积、容量和金额必须是非负数');
 const digits=BigInt(m[1]+(m[2]||'')),shift=Number(m[3]||0)+2-(m[2]||'').length;if(Math.abs(shift)>100)throw Error('数值范围过大');
 if(shift>=0)return digits*10n**BigInt(shift);const divisor=10n**BigInt(-shift);return digits/divisor+(digits%divisor*2n>=divisor?1n:0n);
}
export const decimal=n=>`${n/100n}.${String(n%100n).padStart(2,'0')}`;
export const amount=n=>Number(n)/100;
const total=(rows,field)=>rows.reduce((sum,c)=>sum+units(c[field]),0n);
export function canonical(c){return {...c,id:id(c),esiVolume:c.esiVolume??c.volume,volume:amount(units(c.volume)),reward:amount(units(c.reward)),collateral:amount(units(c.collateral))};}
export function fingerprint(c){return JSON.stringify([id(c),c.status,String(c.acceptor_id??''),decimal(units(c.volume)),decimal(units(c.reward)),decimal(units(c.collateral)),String(c.start_location_id??c.system??''),String(c.end_location_id??c.destinationSystem??''),c.date_expired??c.deadline??'',!!c.missingFromLatest]);}
export const own=(c,owner)=>c.status==='in_progress'&&String(c.acceptor_id)===String(owner)&&!c.missingFromLatest;
export function unresolvedLocations(rows,accepted,source,owner){return [...new Set([...rows.filter(c=>c.status==='outstanding'&&(!c.validationSource||c.validationSource===source)),...accepted.filter(c=>own(c,owner))].filter(c=>!c.system||c.system.startsWith('未知')).flatMap(c=>[c.start_location_id,c.end_location_id]).filter(Boolean))];}
export const expired=(c,now=Date.now())=>!!(c.date_expired||c.deadline)&&Date.parse(c.date_expired||c.deadline)<=now;
export const frozen=s=>!s.active||s.manualLock||['loaded','in_transit','completed'].includes(s.status);
export function emptyFleet(){return Array.from({length:10},(_,i)=>({key:'ship-'+(i+1),name:'船 '+(i+1),active:i<3,status:'available',manualLock:false,capacity:350703,remaining:350703,contracts:[]}));}
export function initialState(){return {schema:1,revision:0,fleet:emptyFleet(),versions:[],currentApplyId:null};}
export function checkFleet(fleet){
 if(!Array.isArray(fleet)||!fleet.length||fleet.length>10)throw Error('船队须为 1–10 艘船');const ids=new Set(),keys=new Set();
 for(const s of fleet){if(!s.key||keys.has(s.key)||!shipStates[s.status])throw Error('船只编号或状态无效');keys.add(s.key);if(!Array.isArray(s.contracts))throw Error('船舶合同记录损坏');
  const capacity=units(s.capacity),remaining=units(s.remaining),used=total(s.contracts,'volume');if(remaining>capacity||used+remaining>capacity)throw Error(`${s.name} 的合同体积加剩余空间超过容量，请核对实际余量`);
  for(const c of s.contracts){if(!id(c)||ids.has(id(c)))throw Error('同一合同出现在多艘船上，请先解决冲突');ids.add(id(c));}
 }
 return true;
}
export function fleetFromPlan(saved,locked=false){
 if(!saved?.result?.ships?.length||saved.result.diagnostic||['UNKNOWN','INFEASIBLE'].includes(saved.result.status))throw Error('请先生成可执行的完整方案');
 if(saved.result.ships.length>10)throw Error('当前方案超过 10 艘船，不能建立本轮船队');
 const fleet=emptyFleet();saved.result.ships.forEach((s,i)=>{fleet[i]={...fleet[i],active:true,status:s.contracts.length?'planned':'available',manualLock:locked,capacity:s.capacity,remaining:amount(units(s.capacity)-total(s.contracts,'volume')),contracts:s.contracts.map(c=>({...canonical(c),cargoState:'planned'}))};});for(let i=saved.result.ships.length;i<fleet.length;i++)fleet[i].active=false;checkFleet(fleet);return fleet;
}
export function liveLookup(live){const map=new Map();for(const c of live.rows||[]){const prior=map.get(id(c));if(prior&&prior.status!=='outstanding'&&c.status==='outstanding')continue;map.set(id(c),canonical(c));}for(const c of live.accepted||[])if(!c.missingFromLatest)map.set(id(c),canonical(c));return map;}
export function personalKey(live,owner){return JSON.stringify((live.accepted||[]).filter(c=>own(c,owner)).map(fingerprint).sort());}
export function prepareRemaining(fleet,live,{owner,scope=()=>true,excludedIds=[],group=false,collateralBudget=null,timeLimit=30000}={}){
 checkFleet(fleet);const lookup=liveLookup(live),excluded=new Set(excludedIds.map(String)),fixedIds=new Set(),baselineIds=new Set(),fixed=fleet.map(()=>[]),required=new Map(),candidates=new Map(),rejected=[];
 const owned=new Map((live.accepted||[]).filter(c=>own(c,owner)).map(c=>[id(c),canonical(c)]));
 const before=structuredClone(fleet);
 for(let j=0;j<fleet.length;j++)for(const saved of fleet[j].contracts){
  baselineIds.add(id(saved));const fresh=lookup.get(id(saved));
  if(!fresh&&live.verified)throw Error(`合同 ${id(saved)} 不在当前可核对的数据中，停止重排；请刷新或检查来源`);
  const c=canonical({...saved,...fresh,cargoState:saved.cargoState});
  if(live.verified&&c.status==='in_progress'&&!own(c,owner))throw Error(`合同 ${id(c)} 已被其他角色接受，停止重排`);
  if(['failed','cancelled','deleted','reversed','rejected'].includes(c.status))throw Error(`合同 ${id(c)} 状态异常，停止重排，请先核对原记录`);
  if(c.status==='outstanding'&&expired(c))throw Error(`原计划合同 ${id(c)} 已过期，请先核对原记录`);
  if(frozen(fleet[j])||c.status==='finished') {fixed[j].push(c);fixedIds.add(id(c));}
  else if(own(c,owner))required.set(id(c),c);
 }
 for(const c of owned.values())if(!fixedIds.has(id(c))&&(baselineIds.has(id(c))||scope(c)))required.set(id(c),c);
 for(const raw of live.rows||[]){const c=canonical({...raw,...lookup.get(id(raw)),validationSource:raw.validationSource});if(fixedIds.has(id(c))||required.has(id(c))||!scope(c)||excluded.has(id(c))||live.verified&&live.source&&c.validationSource&&c.validationSource!==live.source)continue;
  if(c.status!=='outstanding'||expired(c)){rejected.push({...c,exclusionReason:expired(c)?'合同已到期':'当前已不是未接受合同'});continue;}candidates.set(id(c),c);
 }
 const capacities=[],preferredShips=[],shipSystems=[],blockedShips=[];
 for(let j=0;j<fleet.length;j++){
  const s=fleet[j],blocked=!s.active||['in_transit','completed'].includes(s.status),movable=s.contracts.filter(c=>!fixedIds.has(id(c))),pool=units(s.remaining)+total(movable,'volume');
  const origins=new Set(fixed[j].filter(c=>c.status!=='finished').map(c=>String(c.system||'')));
  blockedShips.push(blocked||group&&(origins.size>1||origins.has('')));capacities.push(decimal(blockedShips[j]?0n:pool));preferredShips.push(!blocked&&(s.contracts.length>0||units(s.remaining)<units(s.capacity)));shipSystems.push(group&&origins.size===1?[...origins][0]:'');
 }
 if(!capacities.some(c=>units(c)>0n))throw Error('没有可用的剩余舱位；请启用空闲船或核对已装箱船的剩余空间');
 const allOwned=new Map(owned);for(const c of fixed.flat())if(own(c,owner))allOwned.set(id(c),c);
 const occupied=total([...allOwned.values()],'collateral'),fixedForecast=fixed.flat().filter(c=>c.status==='outstanding');
 const committed=occupied+total(fixedForecast,'collateral');let remainingBudget=null;
 if(collateralBudget!==null){const cap=units(collateralBudget);if(cap<committed)throw Error('现有已接受及锁定待接合同已超过押金预算，不得通过丢弃原货物规避预算');remainingBudget=decimal(cap-committed);}
 const rows=[...required.values(),...candidates.values()].map(c=>({...c,volume:decimal(units(c.volume)),reward:decimal(units(c.reward)),collateral:decimal(units(c.collateral))}));
 return {before,fixed,blockedShips,baselineIds:[...baselineIds],requiredIds:[...required.keys()],lookupEntries:[...lookup],rejected,occupied:decimal(occupied),fixedForecast:fixedForecast.map(id),personalKey:personalKey(live,owner),owner,
  payload:{rows,capacities,options:{stage:'remaining',group,requiredIds:[...required.keys()],preferredShips,shipSystems,collateralBudget:remainingBudget,timeLimit}}};
}
export function materialize(prepared,result){
 if(!['OPTIMAL','FEASIBLE'].includes(result.status)||result.diagnostic)throw Error(result.status==='INFEASIBLE'?'剩余容量无法安排全部已接受合同，请增加船只、余量或放宽预算/分组；原计划未改动':'尚未获得可验证方案，原计划未改动，请增加求解时间');
 if(result.ships.length!==prepared.before.length)throw Error('求解结果船数不一致');const required=new Set(prepared.requiredIds),seen=new Set();
 const after=prepared.before.map((s,j)=>{
  const additions=result.ships[j].contracts.map(c=>({...canonical(c),cargoState:'planned'}));
  for(const c of additions){const input=prepared.payload.rows.find(row=>id(row)===id(c));if(!input||fingerprint(input)!==fingerprint(c))throw Error('求解结果包含未知或被改动的合同');if(seen.has(id(c)))throw Error('求解结果存在重复合同');seen.add(id(c));required.delete(id(c));}
  const used=total(additions,'volume'),cap=units(prepared.payload.capacities[j]);if(used>cap)throw Error('求解结果超出剩余容量');
  const contracts=[...prepared.fixed[j],...additions];return {...s,status:s.status==='available'&&contracts.length?'planned':s.status,remaining:prepared.blockedShips[j]?s.remaining:amount(cap-used),contracts};
 });
 if(required.size)throw Error('求解结果遗漏已接受合同，不允许应用');checkFleet(after);
 const beforeMap=new Map(prepared.before.flatMap(s=>s.contracts.map(c=>[id(c),s.key]))),afterMap=new Map(after.flatMap(s=>s.contracts.map(c=>[id(c),s.key]))),added=result.ships.flatMap(s=>s.contracts).filter(c=>!prepared.requiredIds.includes(id(c)));
 const changes=[...new Set([...beforeMap.keys(),...afterMap.keys()])].filter(k=>beforeMap.get(k)!==afterMap.get(k)).map(contractId=>({contractId,from:beforeMap.get(contractId)||null,to:afterMap.get(contractId)||null}));
 const fixedPending=prepared.fixed.flat().filter(c=>own(c,prepared.owner)),pending=[...fixedPending,...result.ships.flatMap(s=>s.contracts).filter(c=>prepared.requiredIds.includes(id(c)))];
 const acceptedUnique=[...new Map(pending.map(c=>[id(c),c])).values()],fixedUnaccepted=prepared.fixed.flat().filter(c=>c.status==='outstanding');
 const newReward=total(added,'reward'),newCollateral=total(added,'collateral'),fixedReward=total(fixedUnaccepted,'reward'),pendingReward=total(acceptedUnique,'reward');
 return {after,changes,added:added.map(canonical),acceptedToLoad:result.ships.flatMap(s=>s.contracts).filter(c=>prepared.requiredIds.includes(id(c))).map(canonical),checks:[...new Set([...prepared.fixed.flat(),...result.ships.flatMap(s=>s.contracts)].map(id))].map(k=>[k,fingerprint(new Map(prepared.lookupEntries).get(k)||prepared.before.flatMap(s=>s.contracts).find(c=>id(c)===k)||prepared.payload.rows.find(c=>id(c)===k))]),
  metrics:{originalReward:amount(total(prepared.before.flatMap(s=>s.contracts),'reward')),acceptedPendingReward:amount(pendingReward),retainedUnacceptedReward:amount(fixedReward),newReward:amount(newReward),roundExpectedReward:amount(pendingReward+fixedReward+newReward),newCount:added.length,newCollateral:amount(newCollateral),occupiedCollateral:amount(units(prepared.occupied)),expectedCollateral:amount(units(prepared.occupied)+total(fixedUnaccepted,'collateral')+newCollateral),roundCompletedReward:amount(total(prepared.fixed.flat().filter(c=>c.status==='finished'),'reward')),availableShips:prepared.before.filter(s=>s.active&&!['in_transit','completed'].includes(s.status)&&units(prepared.payload.capacities[prepared.before.indexOf(s)])>0n).length},result};
}
export function verifyProposal(proposal,live,owner,now=Date.now()){
 if(String(proposal.owner)!==String(owner))throw Error('登录角色发生变化，停止应用');if(personalKey(live,owner)!==proposal.personalKey)throw Error('已接受合同发生变化，请重新优化');const lookup=liveLookup(live);
 for(const [key,expected] of proposal.checks){const c=lookup.get(key);if(!c||fingerprint(c)!==expected)throw Error(`合同 ${key} 已变化或无法核对，停止应用，请重新计算`);if(c.status==='outstanding'&&expired(c,now))throw Error(`合同 ${key} 已到期，停止应用`);}
 return true;
}
export function verifyUndo(fleet,application,live,owner){
 if(JSON.stringify(fleet)!==JSON.stringify(application.after))throw Error('应用后船只状态、容量或货物已经改变，不能撤销已执行变更');const lookup=liveLookup(live),before=new Map(application.before.flatMap(s=>s.contracts.map(c=>[id(c),c])));
 for(const s of application.after)for(const c of s.contracts){const latest=lookup.get(id(c));if(!latest||fingerprint(latest)!==fingerprint(c)||own(latest,owner)&&!own(before.get(id(c))||{},owner))throw Error(`合同 ${id(c)} 已接受、完成或状态变化，不能撤销已执行变更`);}
 return true;
}
export function reuseCompletedShip(fleet,index,live){
 const original=fleet[index];if(!original||original.status!=='completed')throw Error('只有已完成的船可以归档复用');const lookup=liveLookup(live);
 for(const c of original.contracts)if(lookup.get(id(c))?.status!=='finished')throw Error(`合同 ${id(c)} 尚未确认完成，不能释放本船空间`);
 const after=structuredClone(fleet);after[index]={...original,status:'available',active:true,manualLock:false,remaining:original.capacity,contracts:[]};checkFleet(after);return after;
}
export function readState(storage,key){const raw=storage.getItem(key);if(!raw)return initialState();let value;try{value=JSON.parse(raw);}catch{throw Error('船队版本记录无法读取，原记录保留，请导出备份后检查');}if(value.schema!==1||!Array.isArray(value.versions)||!Number.isSafeInteger(value.revision))throw Error('船队版本记录格式不兼容，原记录未修改');checkFleet(value.fleet);return value;}
export function commitState(storage,key,expected,mutate){const current=readState(storage,key);if(current.revision!==expected)throw Error('另一页面已修改船队，请重新读取后计算');const next=structuredClone(current);mutate(next);next.revision=current.revision+1;checkFleet(next.fleet);storage.setItem(key,JSON.stringify(next));return next;}
