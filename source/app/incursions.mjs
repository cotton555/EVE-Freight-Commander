export function nodeStatus(node,snapshot,now=Date.now()){
 if(!snapshot?.fetchedAt||!Number.isFinite(snapshot.expiresAt)||snapshot.expiresAt<=now)return 'unknown';
 return snapshot.systems.includes(node.systemId)?'danger':'clear';
}
export function createIncursionService({store,request=fetch,now=Date.now,compatibility='2026-10-13'}){
 let pending;
 async function load(){
  const previous=store.cache('sansha-incursions');
  if(previous?.expiresAt>now()||previous?.retryAt>now())return {...previous,cached:true};
  try{
   const response=await request('https://esi.evetech.net/incursions/',{headers:{'X-Compatibility-Date':compatibility,'Accept-Language':'en','User-Agent':'EVE-Freight-Commander/2.1'},signal:AbortSignal.timeout(20000)});
   if(!response.ok){const e=Error(`ESI HTTP ${response.status}`),retry=response.headers.get('retry-after');e.retryAt=retry?(Number.isFinite(Number(retry))?now()+Number(retry)*1000:Date.parse(retry)):now()+60000;throw e;}
   const rows=await response.json();if(!Array.isArray(rows))throw Error('入侵响应格式异常');
   const systems=new Set();for(const row of rows){const faction=row.faction_id??row.aggressor_faction_id;if(!Number.isSafeInteger(faction)||!Array.isArray(row.infested_solar_systems)||row.infested_solar_systems.some(id=>!Number.isSafeInteger(id)||id<30000000))throw Error('入侵字段不完整，无法确认状态');if(faction===500019)for(const id of row.infested_solar_systems)systems.add(id);}
   const age=response.headers.get('cache-control')?.match(/max-age=(\d+)/)?.[1],expires=Date.parse(response.headers.get('expires'));
   const value={fetchedAt:new Date(now()).toISOString(),expiresAt:Number.isFinite(expires)&&expires>now()?expires:now()+(age==null?300:Number(age))*1000,systems:[...systems],error:null,retryAt:null};
   store.setCache('sansha-incursions',value);return {...value,cached:false};
  }catch(e){const value={...(previous||{fetchedAt:null,expiresAt:0,systems:[]}),error:e.message,retryAt:Number.isFinite(e.retryAt)?e.retryAt:now()+60000};store.setCache('sansha-incursions',value);return {...value,cached:true};}
 }
 return {check(){if(!pending)pending=load().finally(()=>{pending=null;});return pending;}};
}
