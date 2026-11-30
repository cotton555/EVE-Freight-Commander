export function companyPool(c,corporationId){
  return c.availability!=='public'&&(
    c.assignee_id===corporationId||
    c.availability==='corporation'&&(!c.assignee_id||c.assignee_id===corporationId)
  );
}
export function matchesSystems(c,origins,destinations){
  return (!origins.size||origins.has(c.system))&&(!destinations.size||destinations.has(c.destinationSystem));
}
export function aggregateRoutes(input,group='station'){
  const rows=[...new Map(input.map(c=>[c.id??c.contract_id,c])).values()];
  const groups=new Map();
  const label=(c,end)=>group==='region'?(end?c.destinationRegion:c.originRegion)||'未知区域':group==='system'?(end?c.destinationSystem:c.system)||`未知星系 ${end?c.end_location_id:c.start_location_id}`:(end?c.destination:c.origin)||`地点 ${end?c.end_location_id:c.start_location_id}`;
  const total={pickup:'全部',dropoff:'全部',count:0,volume:0,collateral:0,reward:0,firstIssued:null,ids:[]};
  function add(to,c){to.count++;to.volume+=Number(c.volume)||0;to.collateral+=Number(c.collateral)||0;to.reward+=Number(c.reward)||0;const issued=Date.parse(c.date_issued);if(Number.isFinite(issued)&&(to.firstIssued===null||issued<to.firstIssued))to.firstIssued=issued;to.ids.push(String(c.id??c.contract_id));}
  for(const c of rows){const pickup=label(c,false),dropoff=label(c,true),key=JSON.stringify([pickup,dropoff]);if(!groups.has(key))groups.set(key,{pickup,dropoff,count:0,volume:0,collateral:0,reward:0,firstIssued:null,ids:[]});add(groups.get(key),c);add(total,c);}
  const finish=r=>({...r,rate:r.volume?r.reward/r.volume:0});
  return {total:finish(total),routes:[...groups.values()].map(finish).sort((a,b)=>a.pickup.localeCompare(b.pickup)||a.dropoff.localeCompare(b.dropoff))};
}

export function pickupArea(region){
 const name=String(region??'').trim(),key=name.toLowerCase();
 if(['tenerifis','catch','immensea'].includes(key))return 'UALX 附近';
 if(['insmother','scalding pass'].includes(key))return 'C-J6 附近';
 return name&&!/^(未知|unknown)/i.test(name)?name:null;
}
