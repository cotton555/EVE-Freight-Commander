import {randomUUID} from 'node:crypto';

export const fleetKey = 'accepted-fleet';
const conflict = () => Object.assign(Error('船队或装箱任务已更新，请刷新后重试'),{status:409});

export function createAcceptedFleet(store) {
 function validate(caps) {
  if(!Array.isArray(caps)||caps.length<1||caps.length>10||caps.some(v=>typeof v!=='number'||!Number.isSafeInteger(Math.round(v*100))||v<0)){
   throw Object.assign(Error('请设置 1–10 艘船的有效容量'),{status:400});
  }
  return caps.map(v=>Math.round(v*100)/100);
 }
 function read(owner) {
  const entry=store.workspace(owner,fleetKey);
  if(entry.state)return {revision:entry.revision,...entry.state};
  const legacy=store.workspace(owner,'accepted-workspace').state?.capacities;
  if(Array.isArray(legacy)&&legacy.every(v=>v!==''&&v!=null)){
   try{return {revision:0,capacities:validate(legacy.map(Number)),jobId:null};}catch{}
  }
  return {revision:0,capacities:null,jobId:null};
 }
 function write(owner,caps,revision,jobId) {
  const state={capacities:validate(caps),jobId};
  const saved=store.saveWorkspace(owner,fleetKey,state,revision);
  return {...saved,...state};
 }
 return {
  read,
  save(owner,caps,revision){return write(owner,caps,revision,null);},
  begin(owner,caps,revision){return write(owner,caps,revision,randomUUID());},
  requireCurrent(owner,job,signal){
   if(signal?.aborted||read(owner).jobId!==job.jobId)throw conflict();
  },
 };
}
