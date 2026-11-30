import {readFile,mkdir,writeFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
const fields=['contract_id','acceptor_id','issuer_id','issuer_corporation_id','availability','status','date_accepted','date_completed','date_issued','date_expired','days_to_complete','start_location_id','end_location_id','volume','reward','collateral'];
export const completed=c=>c.status==='finished';
export function day(value){if(!value||!Number.isFinite(Date.parse(value)))return null;return new Date(Date.parse(value)+8*3600000).toISOString().slice(0,10);}
export function mergeHistory(previous,rows,characterId,fetchedAt){
  if(previous.fetchedAt&&Date.parse(previous.fetchedAt)>Date.parse(fetchedAt))return previous;
  const map=new Map((previous.contracts||[]).map(c=>[String(c.contract_id),c]));
  for(const c of rows){
    if(c.type!=='courier'||c.acceptor_id!==characterId||c.status==='outstanding')continue;
    const id=String(c.contract_id),old=map.get(id),record={...old};
    for(const field of fields)if(c[field]!==undefined)record[field]=c[field];
    record.firstSeenAt=old?.firstSeenAt||fetchedAt;record.lastSeenAt=fetchedAt;
    record.events=[...(old?.events||[])];if(old?.status!==c.status)record.events.push({status:c.status,observedAt:fetchedAt});
    map.set(id,record);
  }
  return {version:1,characterId,fetchedAt,contracts:[...map.values()]};
}
export function summarize(rows){
  const days=new Map();const entry=date=>{if(!days.has(date))days.set(date,{date,accepted:0,completed:0,reward:0,volume:0,failed:0,failedCollateral:0});return days.get(date);};
  let totalReward=0,pendingReward=0,pendingCount=0,failedCollateral=0,undatedReward=0;
  for(const c of rows){const accepted=day(c.date_accepted),finished=day(c.date_completed);if(accepted)entry(accepted).accepted++;
    if(completed(c)){totalReward+=Number(c.reward)||0;if(finished){const d=entry(finished);d.completed++;d.reward+=Number(c.reward)||0;d.volume+=Number(c.volume)||0;}else undatedReward+=Number(c.reward)||0;}
    if(c.status==='in_progress'){pendingCount++;pendingReward+=Number(c.reward)||0;}
    if(c.status==='failed'){failedCollateral+=Number(c.collateral)||0;if(finished){const d=entry(finished);d.failed++;d.failedCollateral+=Number(c.collateral)||0;}}
  }
  return {totalReward,pendingReward,pendingCount,failedCollateral,undatedReward,daily:[...days.values()].sort((a,b)=>b.date.localeCompare(a.date))};
}
export function createHistoryStore(directory){
  const queues=new Map();
  const file=id=>{if(!Number.isSafeInteger(id)||id<=0)throw Error('无效角色');return join(directory,id+'.json');};
  async function load(id){try{const data=JSON.parse(await readFile(file(id),'utf8'));if(data.characterId!==id||!Array.isArray(data.contracts))throw Error('历史记录格式异常');return data;}catch(e){if(e.code==='ENOENT')return {version:1,characterId:id,contracts:[]};throw e;}}
  async function read(id){await queues.get(id);return load(id);}
  async function save(id,rows,fetchedAt,locations=[]){
    const task=(queues.get(id)||Promise.resolve()).catch(()=>{}).then(async()=>{const old=await load(id),next=structuredClone(mergeHistory(old,rows,id,fetchedAt));const lookup=new Map(locations.map(l=>[l.id,l]));for(const c of next.contracts)for(const [field,key] of [['origin','start_location_id'],['destination','end_location_id']]){const l=lookup.get(c[key]);if(l&&!l.name.startsWith('地点 ')){c[field]=l.name;if(l.system)c[field==='origin'?'system':'destinationSystem']=l.system;}}if(JSON.stringify(next)!==JSON.stringify(old)){await mkdir(directory,{recursive:true});const target=file(id),temporary=target+'.tmp';await writeFile(temporary,JSON.stringify(next,null,2),{mode:0o600});await rename(temporary,target);}return next;});
    queues.set(id,task);try{return await task;}finally{if(queues.get(id)===task)queues.delete(id);}
  }
  return {read,save};
}
