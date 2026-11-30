import {pickupArea} from './public/routes.mjs';
import {randomUUID} from 'node:crypto';
const fail=(message,status=400,extra={})=>Object.assign(Error(message),{status,...extra});
export const virtual=c=>c?.virtual===true&&/^vc:[0-9a-f-]{36}$/i.test(String(c.id));
const id=c=>String(c.id??c.contract_id);
const cents=n=>{const v=Math.round(Number(n)*100);if(!Number.isSafeInteger(v)||v<0)throw fail('数值过大或无效');return v;};
const moneyFields=['volume','reward','collateral'];
const text=(v,name,max=100)=>{if(typeof v!=='string'||!v.trim()||v.length>max)throw fail('请填写有效的'+name);return v.trim();};
export function newCargo(value){
 const quantity=Number(value.quantity??1);if(!Number.isInteger(quantity)||quantity<1||quantity>100)throw fail('数量须为 1–100；每件独立装船');
 const clean={name:text(value.name,'包裹名称'),system:text(value.system,'出发星系'),destinationSystem:text(value.destinationSystem,'目的星系'),notes:String(value.notes||'').slice(0,1000)};
 for(const field of moneyFields){const raw=String(value[field]??0);if(!/^\d+(\.\d{1,2})?$/.test(raw))throw fail('体积、奖励和押金须为非负数，最多两位小数');clean[field]=cents(raw)/100;}
 if(clean.volume<=0)throw fail('单件体积必须大于 0');
 return Array.from({length:quantity},()=>{const uuid=randomUUID();return {...clean,uuid,id:'vc:'+uuid,virtual:true,type:'courier',source:'虚拟包裹',availability:'virtual',category:'candidate',status:'outstanding',origin:clean.system,destination:clean.destinationSystem,createdAt:new Date().toISOString(),deleted:false};});
}
export const blankCargo=()=>({items:[],task:null});
const assignments=task=>task?.plan?.result?.ships?.flatMap((s,i)=>s.contracts.map(c=>({c,ship:i})))||[];
export function cargoView(value){const usage=new Map(assignments(value.task).map(x=>[id(x.c),x]));return {...value,items:value.items.filter(c=>!c.deleted).map(c=>{const u=usage.get(c.id);return {...c,ship:u?.ship??null,locked:u?value.task.locks?.[c.id]!=null:false,frozen:u?!!value.task.frozen?.[u.ship]:false};})};}
function totals(r){for(const s of r.ships)s.used=s.contracts.reduce((n,c)=>n+cents(c.volume),0)/100;for(const f of moneyFields)r[f]=r.ships.flatMap(s=>s.contracts).reduce((n,c)=>n+cents(c[f]),0)/100;r.virtualTotals=Object.fromEntries(moneyFields.map(f=>[f,r.ships.flatMap(s=>s.contracts).filter(virtual).reduce((n,c)=>n+cents(c[f]),0)/100]));}
function changed(r){totals(r);r.complete=false;r.rewardProven=false;r.volumeProven=false;r.orderProven=false;r.status='FEASIBLE';r.reason='edited';r.phases=[];delete r.integerTotals;}
export function verifyPlan(plan){
 const r=plan?.result;if(!r||!Array.isArray(r.ships)||r.ships.length<1||r.ships.length>10||!Array.isArray(r.unassigned))throw fail('装箱方案格式无效');
 const seen=new Set();for(const s of r.ships){if(!Array.isArray(s.contracts))throw fail('船只合同格式无效');let used=0;for(const c of s.contracts){if(seen.has(id(c)))throw fail('包裹或合同被重复分配');seen.add(id(c));used+=cents(c.volume);for(const f of moneyFields)cents(c[f]??0);}if(used>cents(s.capacity)||used!==cents(s.used))throw fail('船只容量校验失败');}
 for(const f of moneyFields){if(r.ships.flatMap(s=>s.contracts).reduce((n,c)=>n+cents(c[f]),0)!==cents(r[f]))throw fail('方案汇总校验失败');}
 return plan;
}
function completePacking(result){
 const ships=result.ships.filter(ship=>cents(ship.capacity)>0);
 return result.ships.some(ship=>ship.contracts.length)&&
  (result.unassigned.length===0||ships.length>0&&ships.every(ship=>cents(ship.used)===cents(ship.capacity)));
}
function assignmentKey(plan){
 return JSON.stringify(plan.result.ships.map(ship=>[ship.capacity,ship.contracts.map(id).sort()]));
}
export function mutateCargo(value,input){
 const next=structuredClone(value),task=next.task,usage=assignments(task),locked=key=>task?.locks?.[key]!=null||usage.some(x=>id(x.c)===key&&task.frozen?.[x.ship]);
 if(input.action==='reset-plan'){next.task=null;return next;}
 if(input.action==='create'){if(next.items.filter(c=>!c.deleted).length+Number(input.item?.quantity||1)>2000)throw fail('最多保存 2000 件有效包裹');next.items.push(...newCargo(input.item));}
 else if(['edit','delete'].includes(input.action)){
  const ids=input.action==='edit'?[input.id]:input.ids;if(!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length)throw fail('请选择包裹');
  for(const key of ids){if(!next.items.some(c=>c.id===key&&!c.deleted))throw fail('包裹不存在或已删除',409);if(locked(key))throw fail('包裹已锁定或所在船只已冻结；请先在装箱页面明确解锁',409);}
  if(usage.some(x=>ids.includes(id(x.c)))&&!input.confirm)throw fail('此操作会更新当前未锁定方案，请确认',409,{requiresConfirmation:true});
  for(const key of ids){const index=next.items.findIndex(c=>c.id===key);if(input.action==='edit'){const old=next.items[index],clean=newCargo({...input.item,quantity:1})[0];next.items[index]={...clean,id:old.id,uuid:old.uuid,createdAt:old.createdAt};}else next.items[index].deleted=true;}
  if(task){for(const s of task.plan.result.ships)s.contracts=s.contracts.filter(c=>!ids.includes(id(c)));task.plan.result.unassigned=task.plan.result.unassigned.filter(c=>!ids.includes(id(c)));changed(task.plan.result);}
 }
 else if(input.action==='restore-complete'){
  const saved=next.completePlans?.find(plan=>plan.historyId===input.historyId);
  if(!saved)throw fail('完整方案已不存在，请刷新',409);
  const prepared=prepareCargo(next,{...input,options:{...input.options,stage:'accepted'}},[],input.resolved);
  const current=new Map(prepared.rows.map(row=>[id(row),row]));
  const previous=[...saved.result.ships.flatMap(ship=>ship.contracts),...saved.result.unassigned];
  if(previous.length!==current.size||previous.some(row=>!current.has(id(row))||
    moneyFields.some(field=>cents(row[field])!==cents(current.get(id(row))[field]))||
    row.system!==current.get(id(row)).system||row.destinationSystem!==current.get(id(row)).destinationSystem)||
    Boolean(input.options.group)!==saved.options.group||
    (input.options.collateralBudget==null?null:cents(input.options.collateralBudget))!==
    (saved.result.collateralBudget==null?null:cents(saved.result.collateralBudget)))throw fail('合同、分组或押金预算已变化，不能应用旧方案',409);
  return acceptCargoResult(next,saved.result,{...input,options:{...input.options,stage:'accepted'}},prepared,{record:false});
 }
 else if(input.action==='adopt'){
  if(task)return next;verifyPlan(input.plan);const locks={};for(const {c,ship} of assignments({plan:input.plan}))if(input.locked)locks[id(c)]=ship;
  next.task={plan:input.plan,locks,frozen:input.plan.result.ships.map(()=>false)};
 }
 else {
  if(!task)throw fail('请先生成装箱方案');task.locks??={};task.frozen??=task.plan.result.ships.map(()=>false);
  const ship=Number(input.ship),shipExists=Number.isInteger(ship)&&ship>=0&&ship<task.plan.result.ships.length;
  if(['lock-ship','unlock-ship','freeze','unfreeze','move'].includes(input.action)&&!shipExists)throw fail('船只编号无效');
  if(input.action==='lock-all'){for(const {c,ship} of usage)task.locks[id(c)]=ship;}
  else if(input.action==='unlock-all'){for(const {c,ship} of usage)if(!task.frozen[ship])delete task.locks[id(c)];}
  else if(input.action==='freeze'){task.frozen[ship]=true;for(const {c,ship:s} of usage)if(s===ship)task.locks[id(c)]=s;}
  else if(input.action==='unfreeze')task.frozen[ship]=false;
  else if(input.action==='lock-ship'||input.action==='unlock-ship'){if(task.frozen[ship])throw fail('整船已冻结，普通解锁不可修改',409);for(const {c,ship:s} of usage)if(s===ship){if(input.action==='lock-ship')task.locks[id(c)]=s;else delete task.locks[id(c)];}}
  else if(['lock','unlock'].includes(input.action)){const u=usage.find(x=>id(x.c)===input.id);if(!u)throw fail('请先将此包裹或合同装船');if(task.frozen[u.ship])throw fail('整船已冻结',409);if(input.action==='lock')task.locks[input.id]=u.ship;else delete task.locks[input.id];}
  else if(input.action==='move'){
   const u=usage.find(x=>id(x.c)===input.id);if(!u||!virtual(u.c))throw fail('仅可手动分配已装船的虚拟包裹');if(locked(input.id)||task.frozen[ship])throw fail('原包裹或目标船只已锁定/冻结',409);
   const target=task.plan.result.ships[ship];if(cents(target.used)+(u.ship===ship?0:cents(u.c.volume))>cents(target.capacity))throw fail('目标船只容量不足');if(task.plan.options?.groupRegion&&target.contracts.some(c=>id(c)!==input.id&&(!pickupArea(u.c.originRegion)||pickupArea(c.originRegion)?.toLowerCase()!==pickupArea(u.c.originRegion).toLowerCase())))throw fail('目标船只出发片区不一致或未知');if(task.plan.options?.group&&target.contracts.some(c=>c.system!==u.c.system))throw fail('目标船只出发星系不一致');
   task.plan.result.ships[u.ship].contracts=task.plan.result.ships[u.ship].contracts.filter(c=>id(c)!==input.id);target.contracts.push(u.c);changed(task.plan.result);
  }else throw fail('未知操作');
 }
 return next;
}
export function prepareCargo(value,input,pending=[],resolved=[]){
 // 多船装箱（stage=recommendation）只规划未接受合同与虚拟包裹：不注入本人已接合同，旧方案/锁定中不在本次所选路线的条目也不带入
 if(input.options?.stage==='recommendation')return prepareUnaccepted(value,input);
 const task=input.options?.stage==='accepted'?value.task:null,items=new Map(value.items.filter(c=>!c.deleted).map(c=>[c.id,c])),rows=new Map();
 if(!Array.isArray(input.rows))throw fail('合同列表无效');for(const c of input.rows){const key=id(c);if(key.startsWith('vc:')){const v=items.get(key);if(!v)throw fail('虚拟包裹已删除，请刷新后重试',409);rows.set(key,v);}else if(c.virtual)throw fail('虚拟包裹编号无效');else rows.set(key,c);}
 // 我的运输（stage=accepted）只组合页面勾选的合同：未勾选的已接合同不再被自动加入
 const accepted=input.options?.stage==='accepted',inputIds=new Set(input.rows.map(id));if(accepted)pending=pending.filter(c=>inputIds.has(id(c)));
 const required=new Set(accepted?[]:pending.map(id));for(const c of pending)rows.set(id(c),c);
 const locks={...task?.locks},frozen=task?.frozen||[],prior=assignments(task);
 for(const {c,ship} of prior){const key=id(c);if(frozen[ship])locks[key]=ship;if(!accepted&&!virtual(c)&&c.status==='in_progress'&&!resolved.includes(key)){required.add(key);if(!rows.has(key))rows.set(key,c);}}
 // 普通锁定的合同若已送达或不再是运输中（不在本次列表里），自动释放锁定；冻结整船仍须先解除冻结
 if(accepted)for(const [key,ship] of Object.entries(locks)){if(frozen[ship]){if(!inputIds.has(key)&&!resolved.includes(key))throw fail(`合同 ${key} 在已冻结的船 ${ship+1} 上，请先解除冻结再取消勾选`,409);}else if(resolved.includes(key))delete locks[key];}
 for(const [key,ship] of Object.entries(locks)){const old=prior.find(x=>id(x.c)===key)?.c;if(!old)throw fail('锁定记录缺少原合同',409);if(ship>=input.capacities.length)throw fail('不能移除已锁定或冻结的船只',409);if(virtual(old)&&!items.has(key))throw fail('锁定包裹已失效',409);rows.set(key,virtual(old)?items.get(key):rows.get(key)??old);required.add(key);}
 for(let ship=0;ship<frozen.length;ship++)if(frozen[ship]&&(ship>=input.capacities.length||cents(input.capacities[ship])!==cents(task.plan.result.ships[ship].capacity)))throw fail('冻结船只的数量和容量不能修改',409);
 // The same CP-SAT model handles mandatory ESI obligations and optional virtual cargo.
 const options={...input.options,stage:'recommendation',...(input.options?.stage==='accepted'?{priority:'virtual'}:{}),requiredIds:[...required],fixedAssignments:locks,frozenShips:frozen};
 return {rows:[...rows.values()],capacities:input.capacities,options};
}
function prepareUnaccepted(value,input){
 const task=null,items=new Map(value.items.filter(c=>!c.deleted).map(c=>[c.id,c])),rows=new Map();
 if(!Array.isArray(input.rows))throw fail('合同列表无效');
 for(const c of input.rows){const key=id(c);if(key.startsWith('vc:')){const v=items.get(key);if(!v)throw fail('虚拟包裹已删除，请刷新后重试',409);rows.set(key,v);}else if(c.virtual)throw fail('虚拟包裹编号无效');else if(c.status!=='in_progress')rows.set(key,c);}
 const frozen=task?.frozen||[],locks={};
 for(const {c,ship} of assignments(task)){const key=id(c);if(!rows.has(key))continue;if(frozen[ship]||task.locks?.[key]!=null)locks[key]=task.locks?.[key]??ship;}
 for(const [key,ship] of Object.entries(locks))if(ship>=input.capacities.length)throw fail('不能移除已锁定或冻结的船只',409);
 for(let ship=0;ship<frozen.length;ship++)if(frozen[ship]&&(ship>=input.capacities.length||cents(input.capacities[ship])!==cents(task.plan.result.ships[ship].capacity)))throw fail('冻结船只的数量和容量不能修改',409);
 return {rows:[...rows.values()],capacities:input.capacities,options:{...input.options,stage:'recommendation',requiredIds:Object.keys(locks),fixedAssignments:locks,frozenShips:frozen},onlyIds:[...rows.keys()]};
}
export function acceptCargoResult(value,result,input,prepared,{record=true}={}){
 if(!['OPTIMAL','FEASIBLE'].includes(result.status)||result.diagnostic)return input.options?.stage==='accepted'?value:{...value,task:null};
 if(input.options?.stage==='accepted'&&(result.ships?.length!==input.capacities.length||result.ships.some((ship,i)=>cents(ship.capacity)!==cents(input.capacities[i]))))throw fail('求解器返回的船队与本次设置不一致',409);
 const plan={version:1,createdAt:new Date().toISOString(),options:{group:!!input.options?.group,groupRegion:!!input.options?.groupRegion},result:structuredClone(result)};
 // Windows Python may decode incoming display text with a legacy code page.
 // Restore metadata by immutable ID; keep all solver-normalized numeric results.
 const source=new Map(prepared.rows.map(c=>[id(c),c])),restore=c=>({...c,...source.get(id(c)),volume:c.volume,reward:c.reward,collateral:c.collateral});
 for(const s of plan.result.ships)s.contracts=s.contracts.map(restore);plan.result.unassigned=plan.result.unassigned.map(restore);
 totals(plan.result);verifyPlan(plan);
 const byId=new Map(assignments({plan}).map(x=>[id(x.c),x]));for(const key of prepared.options.requiredIds)if(!byId.has(key))throw fail('求解结果遗漏必须履约或锁定的合同',409);
 for(const [key,ship] of Object.entries(prepared.options.fixedAssignments))if(byId.get(key)?.ship!==ship)throw fail('求解结果移动了锁定合同',409);
 const scope=prepared.onlyIds?new Set(prepared.onlyIds):null;
 for(let ship=0;ship<(prepared.options.frozenShips?.length||0);ship++)if(prepared.options.frozenShips[ship]){const before=value.task.plan.result.ships[ship].contracts.map(id).filter(k=>!scope||scope.has(k)).sort(),after=plan.result.ships[ship].contracts.map(id).sort();if(JSON.stringify(before)!==JSON.stringify(after))throw fail('求解结果改变了冻结船只',409);}
 const task={plan,locks:prepared.options.fixedAssignments,frozen:input.capacities.map((_,i)=>!!prepared.options.frozenShips?.[i])};
 if(input.options?.stage==='accepted'){
  const history=value.completePlans??[];
  if(record&&completePacking(plan.result)){
   const saved={...plan,historyId:randomUUID()};
   const signature=assignmentKey(saved);
   return {...value,task,completePlans:[saved,...history.filter(entry=>assignmentKey(entry)!==signature)].slice(0,5)};
  }
 }
 return {...value,task};
}
