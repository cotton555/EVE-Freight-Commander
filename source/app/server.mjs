import {createAcceptedFleet,fleetKey} from './accepted-fleet.mjs';
import {createPickupLedger,blocksPickup} from './pickup-ledger.mjs';
import {createCustomerLedger} from './customer-ledger.mjs';
import {spawn} from 'node:child_process';
import {access as fileAccess} from 'node:fs/promises';
import http from 'node:http';
import {solveFleet} from './solver.mjs';
import {cargoView,mutateCargo,prepareCargo,acceptCargoResult} from './cargo-core.mjs';
import {readFile} from 'node:fs/promises';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {randomBytes,createPublicKey,verify,createHash} from 'node:crypto';
import {SCOPES,CORP_SCOPE,ONLINE_SCOPE,WALLET_SCOPE,CORP_WALLET_SCOPE,classify,deadline,mapLimited} from './lib.mjs';
import {companyPool} from './public/routes.mjs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createCommanderStore} from './commander-store.mjs';
import {createIncursionService,nodeStatus} from './incursions.mjs';
import {createConnectionsStore} from './auth-store.mjs';
const storageRoot=process.env.COURIER_STORAGE_DIR||fileURLToPath(new URL('./.commander/',import.meta.url));
const store=createCommanderStore(join(storageRoot,'commander.sqlite'));
const customerLedger=createCustomerLedger(join(storageRoot,'customer-ledger.sqlite'));
const customerSyncs=new Map();
const pickups=createPickupLedger(store);
const acceptedFleet=createAcceptedFleet(store);
const connections=createConnectionsStore(storageRoot,join(storageRoot,'.private'));
const incursionService=createIncursionService({store,compatibility:process.env.ESI_COMPATIBILITY_DATE||'2026-10-13'});
const stateOwner=s=>s?.userId?`${s.userId}:${s.characterId||'account'}`:'offline';
const cargoKey=(owner,accepted)=>accepted?'accepted-plan:'+owner:owner;
function packingState(owner,accepted){
  const shared=store.cargo(owner);
  if(!accepted)return shared;
  return {...store.cargo(cargoKey(owner,true)),items:shared.items,inventoryRevision:shared.revision};
}
function savePacking(owner,accepted,value,revision){
  const saved=store.saveCargo(cargoKey(owner,accepted),accepted?{...value,items:[]}:value,revision);
  return accepted?{...saved,items:value.items,inventoryRevision:value.inventoryRevision}:saved;
}
const privatePrefix=s=>(s?.userId?s.userId+':':'')+(s?.characterId||'public')+':';
import {createHistoryStore,summarize} from './history.mjs';
const history=createHistoryStore(process.env.COURIER_DATA_DIR||fileURLToPath(new URL('./data/',import.meta.url)));
const port=Number(process.env.PORT||8787), origin=process.env.APP_ORIGIN||`http://127.0.0.1:${port}`;
let client=process.env.EVE_CLIENT_ID||'', secret=process.env.EVE_CLIENT_SECRET||'';
const sessions=new Map(), cache=new Map(), batches=new Map();
const batchLifetime=60*60000;
function batchFor(id){
  const batch=batches.get(id);
  if(!batch||batch.until<=Date.now())throw fail('批次已过期，请在运输系统重新开始',410);
  return batch;
}
async function openChrome(url){
  const paths=[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA].filter(Boolean);
  for(const dir of paths){
    const exe=join(dir,'Google','Chrome','Application','chrome.exe');
    try{await fileAccess(exe);}catch{continue;}
    await new Promise((resolve,reject)=>{
      const process=spawn(exe,[url],{detached:true,stdio:'ignore'});
      process.once('error',reject);
      process.once('spawn',()=>{process.unref();resolve();});
    });
    return;
  }
  throw fail('未找到 Google Chrome，请安装后重试',503);
}
function batchPage(res,body){
  res.setHeader('Referrer-Policy','same-origin');
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
  res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>星际货运 · 批量授权</title><link rel="stylesheet" href="/commander.css"><main class="main"><section class="card"><h1>星际货运 · 批量授权</h1>'+body+'</section></main></html>');
}
const escapeHtml=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
setInterval(()=>{for(const [id,b] of batches)if(b.until<=Date.now())batches.delete(id);},60000).unref();
const pendingEsi=new Map(),locationCache=new Map();
const blockedEsi=new Map();
const structureSearchScope='esi-search.search_structures.v1';
const waypointScope='esi-ui.write_waypoint.v1';
const waypointJobs=new Set(), waypointRetry=new Map();
const random=()=>randomBytes(32).toString('base64url');
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const esiQuota=new Map();
function observeEsiQuota(response,actor,authenticated){
  const h=response.headers;
  const now=Date.now();
  const retry=h.get('retry-after');
  const retryAt=retry===null?null:Number.isFinite(Number(retry))?now+Number(retry)*1000:Date.parse(retry);
  function record(key,details){
    esiQuota.delete(key);
    esiQuota.set(key,{...details,observedAt:now});
    if(esiQuota.size>2000)esiQuota.delete(esiQuota.keys().next().value);
  }
  const errors=h.get('x-esi-error-limit-remain');
  if(errors!==null)record('legacy',{kind:'legacy',remaining:Number(errors),
    retryAt:now+Number(h.get('x-esi-error-limit-reset')||0)*1000});
  if(authenticated&&!actor?.userId)return;
  const owner=authenticated?actor.userId:null;
  const character=authenticated?actor.name||String(actor.characterId):'公共请求';
  const scope=authenticated?JSON.stringify([owner,actor.characterId]):'public';
  const group=h.get('x-ratelimit-group');
  const remaining=h.get('x-ratelimit-remaining');
  const limit=h.get('x-ratelimit-limit');
  if(group&&remaining!==null)record(scope+':'+group,{kind:'tokens',owner,character,group,
    remaining:Number(remaining),limit,retryAt:response.status===429?retryAt:null});
  if(response.status===429||response.status===420)record(scope+':blocked',{kind:'blocked',owner,
    character,group,status:response.status,retryAt});
}
async function upstream(url,{quotaActor,...options}={}){
  const r=await fetch(url,{...options,signal:options.signal||AbortSignal.timeout(25000)});
  if(new URL(url).hostname==='esi.evetech.net')observeEsiQuota(r,quotaActor,Boolean(options.headers?.Authorization));
  if(!r.ok){const wait=r.headers.get('retry-after'),retryAt=wait?(Number.isFinite(Number(wait))?Date.now()+Number(wait)*1000:Date.parse(wait)):Date.now()+60000;throw Object.assign(fail(`EVE 服务 HTTP ${r.status}${wait?'，暂缓重试，遵守服务端等待时间':''}`,r.status===401?401:502),{upstreamStatus:r.status,retryAt:Number.isFinite(retryAt)?retryAt:Date.now()+60000});}
  return r;
}
async function allEsiScopes(){
  const cached=cache.get('all-esi-scopes');
  if(cached?.until>Date.now())return cached.value;
  const response=await upstream('https://esi.evetech.net/meta/openapi.json',{
    headers:{Accept:'application/openapi+json','User-Agent':'EVE-Freight-Commander/2.1'}
  });
  const spec=await response.json();
  const schemes=Object.values(spec.components?.securitySchemes||spec.securityDefinitions||{});
  const scopes=new Set();
  for(const scheme of schemes){
    if(scheme.type!=='oauth2')continue;
    for(const flow of Object.values(scheme.flows||{legacy:scheme})){
      for(const name of Object.keys(flow.scopes||{})){
        if(/^esi-[a-z0-9_-]+\.[a-z0-9_-]+\.v\d+$/.test(name))scopes.add(name);
      }
    }
  }
  for(const scope of [...SCOPES,structureSearchScope,waypointScope,CORP_SCOPE,ONLINE_SCOPE,WALLET_SCOPE,CORP_WALLET_SCOPE])scopes.add(scope);
  if(scopes.size<=8)throw fail('CCP 的 ESI 权限清单暂不可用，请稍后重试',503);
  const value=[...scopes].sort();
  cache.set('all-esi-scopes',{value,until:Date.now()+3600000});
  return value;
}
async function metadata(){
  if(cache.get('sso')?.until>Date.now())return cache.get('sso').value;
  const value=await (await upstream('https://login.eveonline.com/.well-known/oauth-authorization-server')).json();
  for(const key of ['authorization_endpoint','token_endpoint','jwks_uri'])if(new URL(value[key]).origin!=='https://login.eveonline.com')throw fail('SSO 配置来源异常',502);
  cache.set('sso',{value,until:Date.now()+300000});return value;
}
export async function validateJwt(token,keys,clientId){
  const parts=token.split('.');if(parts.length!==3)throw fail('授权令牌格式错误',401);
  const h=JSON.parse(Buffer.from(parts[0],'base64url')),p=JSON.parse(Buffer.from(parts[1],'base64url'));
  const jwk=keys.find(k=>k.kid===h.kid&&k.kty==='RSA'&&(!k.alg||k.alg==='RS256'));
  if(h.alg!=='RS256'||!jwk||!verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),createPublicKey({key:jwk,format:'jwk'}),Buffer.from(parts[2],'base64url')))throw fail('授权签名验证失败',401);
  if(!['login.eveonline.com','https://login.eveonline.com','https://login.eveonline.com/'].includes(p.iss)||!Array.isArray(p.aud)||!p.aud.includes(clientId)||!p.aud.includes('EVE Online')||!Number.isFinite(p.exp)||p.exp<=Date.now()/1000||(p.nbf&&p.nbf>Date.now()/1000)||!/^CHARACTER:EVE:\d+$/.test(p.sub))throw fail('授权声明验证失败',401);
  if(!p.scp?.includes(SCOPES[0]))throw fail('未获得角色合同权限',401);return p;
}
async function exchange(s,params){
  const m=await metadata();
  const headers={'Content-Type':'application/x-www-form-urlencoded'};
  if(secret)headers.Authorization='Basic '+Buffer.from(client+':'+secret).toString('base64');else params.client_id=client;
  const t=await (await upstream(m.token_endpoint,{method:'POST',headers,body:new URLSearchParams(params)})).json();
  const keys=await (await upstream(m.jwks_uri)).json();const p=await validateJwt(t.access_token,keys.keys,client);
  if(s.characterId&&s.characterId!==Number(p.sub.split(':')[2]))throw fail('角色身份发生变化',401);
  if(s.owner&&p.owner&&s.owner!==p.owner)throw fail('角色所有权发生变化，请重新授权',401);
  s.access=t.access_token;s.refresh=t.refresh_token||s.refresh;s.exp=p.exp;s.characterId=Number(p.sub.split(':')[2]);s.name=p.name;s.scopes=p.scp;s.owner=p.owner;
}
async function token(s){
  if(s?.userId&&s.connectionId){let c=await connections.get(s.userId,s.connectionId);if(c.status==='reauthorize')throw fail('此角色需要重新授权',401);if(c.exp<Date.now()/1000+60)c=await connections.refresh(s.userId,s.connectionId,async current=>{await exchange(current,{grant_type:'refresh_token',refresh_token:current.refresh});return current;});Object.assign(s,{access:c.access,refresh:c.refresh,exp:c.exp,characterId:c.characterId,name:c.name,scopes:c.scopes,shareOnline:c.shareOnline});return s.access;}

  if(!s?.access)throw fail('请先登录 EVE',401);
  if(s.exp<Date.now()/1000+60){s.refreshing??=exchange(s,{grant_type:'refresh_token',refresh_token:s.refresh}).finally(()=>{s.refreshing=null;});await s.refreshing;}
  return s.access;
}
async function esi(path,s,auth=false,signal){
  const headers={'X-Compatibility-Date':process.env.ESI_COMPATIBILITY_DATE||'2026-10-13','Accept-Language':'en','User-Agent':'EVE-Courier-Planner/1.0'};
  if(auth)headers.Authorization='Bearer '+await token(s);
  const key=(auth?privatePrefix(s):'public:')+path;
  if(cache.get(key)?.until>Date.now())return cache.get(key).value;
  const bucket=(auth?s.characterId:'public')+':'+(path.includes('/contracts')?'contracts':path.split('?')[0]);const blocked=blockedEsi.get(bucket);
  if(blocked?.retryAt>Date.now())throw blocked;
  if(!signal&&pendingEsi.has(key))return pendingEsi.get(key);
  const promise=(async()=>{
  const r=await upstream('https://esi.evetech.net'+path,{headers,signal,quotaActor:auth?s:null});
  const fetchedAt=Date.now(),expires=Date.parse(r.headers.get('expires'));
  const maxAge=Number(r.headers.get('cache-control')?.match(/max-age=(\d+)/)?.[1]);
  const until=Number.isFinite(expires)&&expires>fetchedAt?expires:fetchedAt+(Number.isFinite(maxAge)?maxAge*1000:path.endsWith('/online')?60000:300000);
  const value={data:await r.json(),pages:Number(r.headers.get('x-pages')||1),fetchedAt,nextRefreshAt:until};
  cache.set(key,{value,until});return value;
  })();if(!signal)pendingEsi.set(key,promise);try{return await promise;}catch(e){if([420,429].includes(e.upstreamStatus))blockedEsi.set(bucket,e);throw e;}finally{if(!signal)pendingEsi.delete(key);}
}
async function pages(path,s,auth){
  const first=await esi(path+'?page=1',s,auth);let all=first.data;
  for(let p=2;p<=first.pages;p++)all=all.concat((await esi(path+'?page='+p,s,auth)).data);
  return all;
}
// 地点名称基本不变：除内存 5 分钟缓存外，成功解析的结果存入 SQLite（7 天），服务重启或刷新页面后不必重新逐个解析
function cachedLocation(key){const m=locationCache.get(key);if(m?.until>Date.now())return m.value;try{const v=store.cache('loc:'+key);if(v?.value&&Date.parse(v.savedAt)>Date.now()-7*86400000){locationCache.set(key,{value:v.value,until:Date.now()+3600000});return v.value;}}catch{}return null;}
const savedContractSig=new Map();
function contractCacheKey(s,source,region){return 'contracts:'+privatePrefix(s)+source+':'+(source==='public'?region:'');}
async function location(id,s){
  if(!id)return {name:'未知地点',system:'未知星系'};
  const key=privatePrefix(s)+id;
  const hit=cachedLocation(key);if(hit)return hit;
  const signal=AbortSignal.timeout(12000);
  try{
    const d=(await esi(id>=1000000000000?`/universe/structures/${id}`:`/universe/stations/${id}`,s,id>=1000000000000,signal)).data;
    const sy=(await esi(`/universe/systems/${d.solar_system_id??d.system_id}`,s,false,signal)).data;
    const constellation=(await esi(`/universe/constellations/${sy.constellation_id}`,s,false,signal)).data;
    const region=(await esi(`/universe/regions/${constellation.region_id}`,s,false,signal)).data;
    const value={name:d.name,system:sy.name,region:region.name,regionId:constellation.region_id};locationCache.set(key,{value,until:Date.now()+300000});try{store.setCache('loc:'+key,{value,savedAt:new Date().toISOString()});}catch{}return value;
  }catch(e){if(e.message.includes('420')||e.message.includes('429'))throw e;const value={name:`地点 ${id}（暂未解析 / 无访问权）`,system:`未知 ${id}`};locationCache.set(key,{value,until:Date.now()+60000});return value;}
}
function reconcilePickups(session,rows,observedAt){
  if(session?.userId&&session.characterId)pickups.reconcile(stateOwner(session),rows,observedAt,session);
}
function oldestEsiPage(session,path){
  const entries=[...cache.entries()].filter(([key])=>key.startsWith((session?privatePrefix(session):'public:')+path+'?page='));
  return entries.length?Math.min(...entries.map(([,entry])=>entry.value.fetchedAt)):NaN;
}
async function corpCourierPool(session){
  return {rows:[],warnings:[]};
}
async function contracts(u,s){
  let list=[],warnings=[];const mode=u.searchParams.get('source')||'corporation';
  if(mode==='public'){
    const region=Number(u.searchParams.get('region'));if(!Number.isSafeInteger(region)||region<10000000||region>19999999)throw fail('请输入有效区域 ID');
    list=await pages(`/contracts/public/${region}`,s,false);
    list=list.map(c=>({...c,status:'outstanding',availability:'public',type:c.type,source:'公开区域'}));
    reconcilePickups(s,list,oldestEsiPage(null,`/contracts/public/${region}`));
  }else{
    await token(s);const character=(await esi(`/characters/${s.characterId}`,s)).data;s.corporationId=character.corporation_id;
    if(mode==='character')list=(await pages(`/characters/${s.characterId}/contracts`,s,true)).map(c=>({...c,source:'角色'}));
    if(mode==='corporation'){
      if(!s.scopes.includes(CORP_SCOPE))throw fail('请勾选军团授权后重新登录');
      list=(await pages(`/corporations/${s.corporationId}/contracts`,s,true)).map(c=>({...c,source:'军团'}));
    }
  }
  if(mode!=='public'){
    const path=mode==='character'?'/characters/'+s.characterId+'/contracts':'/corporations/'+s.corporationId+'/contracts';
    reconcilePickups(s,list,oldestEsiPage(s,path));
    const pool=await corpCourierPool(s);
    warnings.push(...pool.warnings);
    list=[...pool.rows,...list];
  }
  list=[...new Map(list.filter(c=>c.type==='courier').map(c=>[c.contract_id,c])).values()];
  const prefixes=mode==='public'?[`public:/contracts/public/${u.searchParams.get('region')}?page=`]:[mode==='corporation'?`${privatePrefix(s)}/corporations/${s.corporationId}/contracts?page=`:`${privatePrefix(s)}/characters/${s.characterId}/contracts?page=`];
  const contractCache=[...cache.entries()].filter(([k])=>prefixes.some(p=>k.startsWith(p))).map(([,v])=>v.value);
  // Return financial data immediately. Optional location enrichment is a separate request.
  const locations=new Map();for(const c of list)for(const id of [c.start_location_id,c.end_location_id])if(!locations.has(id))locations.set(id,cachedLocation(privatePrefix(s)+id)||{name:`地点 ${id}（解析中）`,system:`未知 ${id}`});
  return {corporationId:s?.corporationId,source:mode,endpoint:mode==='corporation'?`/corporations/${s.corporationId}/contracts`:mode==='character'?`/characters/${s.characterId}/contracts`:`/contracts/public/${u.searchParams.get('region')}`,warnings,updatedAt:new Date().toISOString(),dataFetchedAt:contractCache.length?new Date(Math.min(...contractCache.map(c=>c.fetchedAt))).toISOString():null,nextRefreshAt:contractCache.length?new Date(Math.max(...contractCache.map(c=>c.nextRefreshAt))).toISOString():null,contracts:list.map(c=>({...c,companyInternal:c.poolCompany==='pool'?companyPool(c,c.poolCorporationId):mode==='corporation'?companyPool(c,s.corporationId):false,id:String(c.contract_id),origin:locations.get(c.start_location_id).name,destination:locations.get(c.end_location_id).name,system:locations.get(c.start_location_id).system,destinationSystem:locations.get(c.end_location_id).system,originRegion:locations.get(c.start_location_id).region||'未知区域',destinationRegion:locations.get(c.end_location_id).region||'未知区域',originRegionId:locations.get(c.start_location_id).regionId,category:classify(c,s?.characterId,s?.corporationId),deadline:deadline(c)}))};
}

async function syncPersonal(s){
  if(s.personalLoading)return s.personalLoading;
  s.personalLoading=(async()=>{
    await token(s);const path=`/characters/${s.characterId}/contracts`;
    const rows=await pages(path,s,true);
    const entries=[...cache.entries()].filter(([k])=>k.startsWith(`${privatePrefix(s)}${path}?page=`)).map(([,v])=>v.value);
    const fetchedAt=new Date(Math.min(...entries.map(v=>v.fetchedAt))).toISOString();
    await history.save(s.characterId,rows,fetchedAt);
    reconcilePickups(s,rows,Date.parse(fetchedAt));
    s.personalNext=Math.max(...entries.map(v=>v.nextRefreshAt));s.personalError=null;
  })().catch(e=>{s.personalError=e.message;s.personalNext=Math.max(Date.now()+60000,e.retryAt||0);throw e;}).finally(()=>{s.personalLoading=null;});
  return s.personalLoading;
}
async function personalData(s){
  const saved=await history.read(s.characterId);
  const pool=await corpCourierPool(s);
  const latestPool=new Map(pool.rows.filter(c=>String(c.acceptor_id)===String(s.characterId)||(c.status==='in_progress'&&String(c.acceptor_id)===String(c.poolCorporationId))).map(c=>[String(c.contract_id),{...c,companyAccepted:String(c.acceptor_id)===String(c.poolCorporationId)}]));
  const combined=new Map(saved.contracts.map(c=>[String(c.contract_id),c]));
  for(const [id,c] of latestPool)combined.set(id,{...combined.get(id),...c});
  const rows=[...combined.values()].map(c=>{const a=cachedLocation(privatePrefix(s)+c.start_location_id),b=cachedLocation(privatePrefix(s)+c.end_location_id);return {...c,origin:a?.name||c.origin||`地点 ${c.start_location_id}`,destination:b?.name||c.destination||`地点 ${c.end_location_id}`,system:a?.system||c.system||`未知星系 ${c.start_location_id}`,destinationSystem:b?.system||c.destinationSystem||`未知星系 ${c.end_location_id}`,deadline:deadline(c),missingFromLatest:!latestPool.has(String(c.contract_id))&&!!saved.fetchedAt&&c.lastSeenAt!==saved.fetchedAt};});
  s.locationIds=new Set([...(s.locationIds||[]),...rows.flatMap(c=>[c.start_location_id,c.end_location_id]).filter(Boolean)]);
  return {userId:s.userId??null,character:{id:s.characterId,name:s.name},fetchedAt:saved.fetchedAt||null,nextRefreshAt:s.personalNext?new Date(s.personalNext).toISOString():null,auto:!!s.monitor,error:[s.personalError,...pool.warnings].filter(Boolean).join('；')||null,contracts:rows,pickups:pickups.list(stateOwner(s)),summary:summarize(rows)};
}
const files={'/pickup-ui.mjs':'pickup-ui.mjs','/skills-remap.mjs':'skills-remap.mjs','/customers.mjs':'customers.mjs','/local-check.mjs':'local-check.mjs','/trade.mjs':'trade.mjs','/route-planner.mjs':'route-planner.mjs','/workspace-state.mjs':'workspace-state.mjs','/connections-ui.mjs':'connections-ui.mjs','/':'index.html','/me':'me.html','/me.mjs':'me.mjs','/app.mjs':'app.mjs','/style.css':'style.css','/optimizer.mjs':'optimizer.mjs','/import.mjs':'import.mjs','/worker.mjs':'worker.mjs','/routes.mjs':'routes.mjs'};
Object.assign(files,{'/virtual-cargo':'virtual-cargo.html','/virtual-cargo.mjs':'virtual-cargo.mjs','/cargo-client.mjs':'cargo-client.mjs'});
files['/online.mjs']='online.mjs';files['/esi-quota.mjs']='esi-quota.mjs';
files['/budget.mjs']='budget.mjs';files['/plan-view.mjs']='plan-view.mjs';files['/accepted-pack.mjs']='accepted-pack.mjs';
files['/remaining-core.mjs']='remaining-core.mjs';files['/remaining-ui.mjs']='remaining-ui.mjs'; files['/volume.mjs']='volume.mjs';
Object.assign(files,{'/commander.css':'commander.css','/shell.mjs':'shell.mjs','/dashboard.mjs':'dashboard.mjs','/glass.css':'glass.css','/ui.mjs':'ui.mjs','/assets/app-icon.png':'assets/app-icon.png','/assets/app-icon.ico':'assets/app-icon.ico'});
let systemCatalog,systemLoading;
async function catalog(){
  if(!systemCatalog)systemCatalog=store.cache('esi-system-catalog');
  if(systemCatalog?.until>Date.now())return systemCatalog.rows;
  if(!systemLoading)systemLoading=(async()=>{
    const ids=(await esi('/universe/systems')).data,rows=[];
    for(let i=0;i<ids.length;i+=1000){
      const r=await upstream('https://esi.evetech.net/universe/names',{method:'POST',headers:{'Content-Type':'application/json','X-Compatibility-Date':process.env.ESI_COMPATIBILITY_DATE||'2026-10-13','User-Agent':'EVE-Courier-Planner/1.1'},body:JSON.stringify(ids.slice(i,i+1000))});
      rows.push(...(await r.json()).filter(x=>x.category==='solar_system').map(x=>({id:x.id,name:x.name})));
    }
    systemCatalog={rows,until:Date.now()+30*86400000};store.setCache('esi-system-catalog',systemCatalog);return rows;
  })().finally(()=>{systemLoading=null;});
  return systemLoading;
}
async function readBody(req){const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>8*1024*1024)throw fail('数据超过 8 MB',413);chunks.push(Buffer.from(chunk));}try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw fail('JSON 格式无效');}}
export const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https://web.ccpgamescdn.com https://images.evetech.net; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const json=(v,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(v));};
  try{
    if(req.headers.host!==new URL(origin).host)throw fail('不允许的 Host',403);
    const u=new URL(req.url,origin),sid=req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith('eve_session='))?.slice(12);let s=sessions.get(sid);
    if(s?.until<Date.now()){sessions.delete(sid);s=null;}
    if(!s&&sid){const restored=await connections.resolveSession(sid);if(restored){s={...restored.connection,userId:restored.userId,connectionId:restored.connectionId,until:restored.until};sessions.set(sid,s);}}
    // 首次设置：没有 Client ID 时先进入设置页；Client ID 由用户自己注册，保存在本机 EVE-Freight-Data\.env
    if(req.method==='GET'&&(u.pathname==='/setup'||u.pathname==='/setup.mjs')){
      if(u.pathname==='/setup'&&client){res.writeHead(302,{Location:'/'});return res.end();}
      const body=await readFile(new URL('./public/'+(u.pathname==='/setup'?'setup.html':'setup.mjs'),import.meta.url));
      res.writeHead(200,{'Content-Type':u.pathname==='/setup'?'text/html; charset=utf-8':'text/javascript; charset=utf-8'});return res.end(body);
    }
    if(!client&&req.method==='GET'&&(u.pathname==='/'||u.pathname==='/me'||u.pathname==='/virtual-cargo')){res.writeHead(302,{Location:'/setup'});return res.end();}
    if(u.pathname==='/api/setup'&&req.method==='POST'){
      if(req.headers.origin!==origin||req.headers['x-courier-request']!=='1')throw fail('请求来源验证失败',403);
      if(client)throw fail('已经设置过 Client ID；如需更换，请删除 EVE-Freight-Data\\.env 后重新打开程序',409);
      const input=await readBody(req),id=String(input.clientId||'').trim(),key=String(input.clientSecret||'').trim();
      if(!/^[0-9a-f]{32}$/i.test(id))throw fail('Client ID 应为 32 位十六进制字符，请从开发者应用页面复制');
      if(key&&!/^[A-Za-z0-9_-]{16,128}$/.test(key))throw fail('Secret Key 格式不正确，可以留空');
      const envFile=process.env.COURIER_ENV_FILE;
      if(envFile){
        const lines=(existsSync(envFile)?readFileSync(envFile,'utf8'):'').split(/\r?\n/).filter(line=>line&&!/^\s*EVE_CLIENT_(ID|SECRET)\s*=/.test(line));
        lines.push('EVE_CLIENT_ID='+id,'EVE_CLIENT_SECRET='+key);
        writeFileSync(envFile,lines.join('\r\n')+'\r\n');
      }
      client=id;secret=key;
      return json({ok:true,saved:!!envFile});
    }
    if(req.method==='GET'&&u.pathname==='/api/esi-quota'){
      const rows=[...esiQuota.values()].filter(row=>(row.owner==null||row.owner===s?.userId)
        &&(row.kind!=='blocked'||(row.retryAt??row.observedAt+60000)>Date.now()));
      return json({rows:rows.map(({owner,...row})=>row)});
    }
    if(u.pathname==='/api/pickups'){
      if(!s?.userId||!s.characterId)throw fail('请先登录 EVE',401);
      if(req.method==='GET')return json({owner:stateOwner(s),entries:pickups.list(stateOwner(s))});
    }
    if(u.pathname==='/api/accepted-fleet'&&req.method==='GET'){
      const owner=stateOwner(s);
      return json({owner,...acceptedFleet.read(owner)});
    }
    if(req.method==='POST'){
      if(!/^\/auth\/batch\/[A-Za-z0-9_-]{43}$/.test(u.pathname)&&(req.headers.origin!==origin||req.headers['x-courier-request']!=='1'))throw fail('请求来源验证失败',403);
      
      if(u.pathname==='/api/accepted-fleet'){
        const input=await readBody(req),owner=stateOwner(s);
        if(input.owner!==owner)throw fail('角色已改变，请重新读取页面',409);
        return json({owner,...acceptedFleet.save(owner,input.capacities,input.revision)});
      }
      if(u.pathname==='/api/pickups'){
        const input=await readBody(req),owner=stateOwner(s);
        if(input.owner!==owner)throw fail('角色已改变，请重新读取页面',409);
        if(input.action==='register'){
          const state=packingState(owner,false);
          if(!state.task||state.revision!==input.revision)throw fail('方案已更新，请重新打开登记窗口',409);
          return json({owner,entries:pickups.register(owner,state.task.plan,input.ids,Date.now())});
        }
        return json({owner,entries:pickups.resolve(owner,input.id,input.action,Date.now())});
      }
      if(u.pathname==='/api/auth-batch'){
        if(!client)throw fail('尚未配置 EVE SSO',503);
        const input=await readBody(req);
        if(input.action==='start'){
          const key=random(),claim=random();
          batches.set(key,{claim,userId:s?.userId??null,until:Date.now()+batchLifetime,rows:new Map()});
          try{await openChrome(origin+'/auth/batch/'+key);}catch(error){batches.delete(key);throw error;}
          return json({key,claim});
        }
        const batch=batchFor(input.key);
        if(batch.claim!==input.claim||batch.userId!==(s?.userId??null))throw fail('授权批次不属于当前会话',403);
        if(input.action==='reopen'){await openChrome(origin+'/auth/batch/'+input.key);return json({ok:true});}
        if(input.action==='cancel'&&!batch.finished){batches.delete(input.key);return json({ok:true});}
        if(!batch.finished)return json({finished:false,count:batch.rows.size});
        batch.imported??=connections.importBatch(batch.userId,[...batch.rows.values()]).catch(error=>{batch.imported=null;throw error;});
        const imported=await batch.imported;
        if(!s?.userId){
          const cookie=await connections.createSession(imported.userId,imported.connectionId);
          res.setHeader('Set-Cookie','eve_session='+cookie+'; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000'+(origin.startsWith('https:')?'; Secure':''));
        }
        batch.rows.clear();batches.delete(input.key);
        return json({finished:true,count:imported.count});
      }
      if(u.pathname==='/api/local-contacts'){
        if(!s?.userId)throw fail('请先登录 EVE',401);
        const {connectionId,names}=await readBody(req);
        if(!Array.isArray(names)||!names.length||names.length>5000||names.some(name=>typeof name!=='string'||!name.trim()||name.length>64||/[\r\n]/.test(name)))throw fail('请粘贴有效的角色名单，每行一个名字，最多 5000 人');
        const target={...await connections.get(s.userId,connectionId),userId:s.userId,connectionId};
        const sources=[['个人','characters',target.characterId,'esi-characters.read_contacts.v1']];
        const warnings=[];
        try{
          const {data}=await esi('/characters/'+target.characterId+'/',null);
          sources.push(['军团','corporations',data.corporation_id,'esi-corporations.read_contacts.v1']);
          if(data.alliance_id)sources.push(['联盟','alliances',data.alliance_id,'esi-alliances.read_contacts.v1']);
        }catch{warnings.push('无法确认军团和联盟归属');}
        const standings=new Map();
        for(const [source,kind,id,scope] of sources){
          if(!target.scopes.includes(scope)){warnings.push(source+'联系人未授权');continue;}
          try{
            const contacts=await pages('/'+kind+'/'+id+'/contacts/',target,true);
            for(const row of contacts){
              if(!['character','corporation','alliance'].includes(row.contact_type)||!Number.isFinite(row.standing))continue;
              const key=row.contact_type+":"+row.contact_id;
              const entries=standings.get(key)||[];
              entries.push({source,value:row.standing});standings.set(key,entries);
            }
          }catch{warnings.push(source+'联系人读取失败，请检查权限');}
        }
        const post=async(path,body)=>(await upstream('https://esi.evetech.net'+path,{
          method:'POST',redirect:'error',headers:{'Content-Type':'application/json','X-Compatibility-Date':process.env.ESI_COMPATIBILITY_DATE||'2026-10-13','User-Agent':'EVE-Courier-Planner/1.0'},body:JSON.stringify(body)
        })).json();
        const rows=[];
        let resolved=0,affiliationMissing=0;
        for(let i=0;i<names.length;i+=500){
          const batch=names.slice(i,i+500),found=[],missing=[];
          for(const name of batch){
            const prior=cache.get('local-affiliation:'+name.toLowerCase());
            if(prior?.until>Date.now())found.push(prior.value);
            else missing.push(name);
          }
          if(missing.length){
            const fresh=(await post('/universe/ids/',missing)).characters||[];
            const memberships=new Map((fresh.length?await post('/characters/affiliation/',fresh.map(c=>c.id)):[]).map(r=>[r.character_id,r]));
            for(const {id,name} of fresh){
              const value={id,name,membership:memberships.get(id)};
              found.push(value);
              if(value.membership)cache.set('local-affiliation:'+name.toLowerCase(),{value,until:Date.now()+600000});
            }
          }
          resolved+=found.length;
          for(const {id,name,membership} of found){
            if(!membership)affiliationMissing++;
            const entries=[
              ...(standings.get('character:'+id)||[]),
              ...(standings.get('corporation:'+membership?.corporation_id)||[]).map(e=>({...e,source:e.source+' → 所属军团'})),
              ...(standings.get('alliance:'+membership?.alliance_id)||[]).map(e=>({...e,source:e.source+' → 所属联盟'}))
            ];
            if(entries.length)rows.push({name,entries});
          }
        }
        if(resolved<names.length)warnings.push((names.length-resolved)+' 个名字未识别');
        if(affiliationMissing)warnings.push(affiliationMissing+' 个角色归属未查到');
        return json({rows,warnings});
      }
      if(u.pathname==='/api/route-role-locations'){
        if(!s?.userId)throw fail('请先登录 EVE',401);
        const {ids}=await readBody(req);
        if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'))throw fail('角色列表无效');
        const owned=await connections.list(s.userId);
        const roles=owned.filter(c=>ids.includes(c.id));
        const ships=await mapLimited(roles,3,async c=>{
          const target={...c,userId:s.userId,connectionId:c.id};
          const path='/characters/'+c.characterId;
          const online=c.scopes.includes(ONLINE_SCOPE)?await esi(path+'/online/',target,true).catch(()=>null):null;
          let shipType=null;
          if(c.scopes.includes('esi-location.read_ship_type.v1')){
            try{
              const {data}=await esi(path+'/ship/',target,true);
              if(Number.isSafeInteger(data.ship_type_id)&&data.ship_type_id>0){
                const type=await esi('/universe/types/'+data.ship_type_id+'/',null);
                shipType=type.data.name;
              }
            }catch{}
          }
          return {id:c.id,shipType,online:online?.data.online??null};
        });
        const rows=await mapLimited(roles.filter(c=>c.scopes.includes('esi-location.read_location.v1')&&ships.some(row=>row.id===c.id&&row.online===true)),3,async c=>{
          try{
            const target={...c,userId:s.userId,connectionId:c.id};
            const result=await esi('/characters/'+c.characterId+'/location/',target,true);
            const systemId=result.data.solar_system_id;
            const system=await esi('/universe/systems/'+systemId+'/');
            return {id:c.id,systemId,name:system.data.name,stationId:result.data.station_id??null,structureId:result.data.structure_id??null,fetchedAt:result.fetchedAt};
          }catch{return null;}
        });
        return json({rows:rows.filter(Boolean),ships});
      }
      if(u.pathname==='/api/route-locations'){
        const {type,systemId,query,connectionId}=await readBody(req);
        if(!Number.isSafeInteger(systemId)||systemId<30000000||systemId>32999999)throw fail('请先选择星系');
        const system=(await esi('/universe/systems/'+systemId+'/')).data;
        if(type==='station'){
          const rows=await mapLimited(system.stations||[],4,async id=>{
            const {data}=await esi('/universe/stations/'+id+'/');
            return {locationId:id,name:data.name,systemId,typeId:data.type_id};
          });
          return json({rows});
        }
        if(type!=='structure')throw fail('地点类型无效');
        if(!s?.userId)throw fail('请先授权 EVE 角色',401);
        const target=connectionId?{...await connections.get(s.userId,connectionId),userId:s.userId,connectionId}:s;
        await token(target);
        if(!target.scopes.includes(structureSearchScope))throw fail('请在 ESI 授权管理为 '+target.name+' 开通建筑搜索',403);
        const term=typeof query==='string'&&query.trim()?query.trim().slice(0,100):system.name;
        if(term.length<3)throw fail('请输入至少 3 个字符的建筑名称');
        const params=new URLSearchParams({categories:'structure',search:term,strict:'false'});
        const {data}=await esi('/characters/'+target.characterId+'/search/?'+params,target,true);
        const candidates=[...new Set(data.structure||[])];
        const matches=await mapLimited(candidates.slice(0,40),4,async id=>{
          try{
            const {data}=await esi('/universe/structures/'+id+'/',target,true);
            return data.solar_system_id===systemId?{locationId:id,name:data.name,systemId,typeId:data.type_id}:null;
          }catch(error){if([403,404].includes(error.upstreamStatus))return null;throw error;}
        });
        return json({rows:matches.filter(Boolean),character:target.name,truncated:candidates.length>40});
      }
      if(u.pathname==='/api/route-location'){
        if(!s?.userId)throw fail('请先登录 EVE',401);
        const {type,id,connectionId}=await readBody(req);
        if(!Number.isSafeInteger(id)||id<=0||!['station','structure'].includes(type))throw fail('地点类型或 ID 无效');
        const path=type==='station'?'/universe/stations/':'/universe/structures/';
        const target=type==='structure'&&connectionId?{...await connections.get(s.userId,connectionId),userId:s.userId,connectionId}:s;
        const {data}=await esi(path+id+'/',target,type==='structure');
        return json({type,locationId:id,name:data.name,typeId:data.type_id,systemId:data.system_id??data.solar_system_id});
      }
      if(u.pathname==='/api/route-navigation'){
        if(!s?.userId)throw fail('请先登录 EVE',401);
        const input=await readBody(req),owner=stateOwner(s);
        if(input.owner!==owner)throw fail('当前角色已切换，请刷新页面',409);
        const route=store.listRoutes(owner).find(r=>r.id===input.routeId&&!r.archived);
        if(!route||route.revision!==input.revision||!route.nodes.length)throw fail('航线已更改或没有航点，请重新确认',409);
        const connection=await connections.get(s.userId,input.connectionId);
        const key=connection.characterId;
        if(waypointJobs.has(key))throw fail('此角色正在推送航点',409);
        if(waypointRetry.get(key)>Date.now())throw fail('ESI 暂时限制请求，请稍后重试',429);
        waypointJobs.add(key);
        let sent=0;
        const nodes=input.skipFirst===true&&route.nodes.length>1?route.nodes.slice(1):route.nodes;
        try{
          const target={...connection,userId:s.userId,connectionId:input.connectionId};
          const access=await token(target);
          if(!target.scopes.includes(waypointScope))throw fail('此角色需要重新授权导航权限',403);
          for(const [index,node] of nodes.entries()){
            if(node.type==='system')continue;
            const structure=node.type==='structure';
            const {data}=await esi((structure?'/universe/structures/':'/universe/stations/')+node.locationId+'/',target,structure);
            if((data.system_id??data.solar_system_id)!==node.systemId)throw fail('第 '+(index+1)+' 个航点的站点与星系不一致',409);
          }
          const headers={Authorization:'Bearer '+access,'X-Compatibility-Date':process.env.ESI_COMPATIBILITY_DATE||'2026-10-13','User-Agent':'EVE-Courier-Planner/1.0'};
          for(const node of nodes){
            const query=new URLSearchParams({destination_id:String(node.locationId??node.systemId),add_to_beginning:'false',clear_other_waypoints:String(sent===0&&input.append!==true)});
            try{
              await upstream('https://esi.evetech.net/ui/autopilot/waypoint/?'+query,{method:'POST',headers,redirect:'error',quotaActor:target});
            }catch(error){
              if([420,429].includes(error.upstreamStatus))waypointRetry.set(key,error.retryAt);
              return json({sent,total:nodes.length,error:error.upstreamStatus?error.message:'ESI 未确认当前航点，请先检查游戏内导航再重试'});
            }
            sent++;
          }
          const last={name:route.nodes.at(-1).name,systemName:route.nodes.at(-1).systemName,at:new Date().toISOString()};
          return json({sent,total:nodes.length,last});
        }finally{waypointJobs.delete(key);}
      }
      if(u.pathname==='/api/route-planner'){
        const input=await readBody(req);if(input.owner!==stateOwner(s))throw fail('角色已改变，请重新读取页面',409);const id=input.id||randomUUID();if(typeof id!=='string'||!/^[-a-zA-Z0-9_]{1,80}$/.test(id))throw fail('航线编号无效');
        return json({route:store.saveRoute(stateOwner(s),id,input.route,input.revision||0,!!input.archived)});
      }
      if(u.pathname==='/api/virtual-cargo'){
        const input=await readBody(req),owner=stateOwner(s);if(input.owner!==owner)throw fail('角色已改变，请刷新页面',409);
        const accepted=u.searchParams.get('plan')==='accepted';
        if(accepted&&['create','edit','delete'].includes(input.action))throw fail('请在虚拟包裹页面修改包裹');
        const current=packingState(owner,accepted);if(input.revision!==current.revision)throw fail('包裹或方案已更新，请刷新后重试',409);
        if(input.action==='restore-complete'){
          if(!accepted)throw fail('请在我的运输应用完整方案',409);
          const fleet=acceptedFleet.read(owner);
          if(fleet.capacities&&JSON.stringify(fleet.capacities)!==JSON.stringify(input.capacities))throw fail('请先保存当前船队设置',409);
          const archive=s?.characterId?await history.read(s.characterId):{contracts:[]};
          if(acceptedFleet.read(owner).revision!==fleet.revision)throw fail('船队已变化，请刷新后重试',409);
          const unavailable=pickups.list(owner).filter(entry=>['void','withdrawn','completed'].includes(entry.status)).map(entry=>entry.id);
          unavailable.push(...archive.contracts.filter(row=>['finished','failed','cancelled','reversed','deleted'].includes(row.status)).map(row=>String(row.contract_id)));
          if(!Array.isArray(input.rows)||input.rows.some(row=>unavailable.includes(String(row.id??row.contract_id))))throw fail('有合同已完成或撤回，不能应用旧方案',409);
          if(store.cargo(owner).revision!==current.inventoryRevision)throw fail('虚拟包裹已变化，请刷新后重试',409);
          input.resolved=unavailable;
        }
        const value=mutateCargo(current,input);return json({owner,...cargoView(savePacking(owner,accepted,value,current.revision))});
      }
      if(u.pathname==='/api/workspace'){
        const input=await readBody(req);if(input.owner!==stateOwner(s))throw fail('角色已改变，停止保存旧工作区',409);if(['pickup-ledger',fleetKey].includes(input.key))throw fail('接单登记须通过专用接口',403);return json(store.saveWorkspace(stateOwner(s),input.key,input.state,input.revision));
      }
      if(u.pathname==='/api/connections'){
        if(!s?.userId)throw fail('请先登录 EVE',401);const id=u.searchParams.get('id'),c=await connections.get(s.userId,id),action=u.searchParams.get('action');
        if(action==='activate'){const cookie=await connections.createSession(s.userId,id);await connections.endSession(sid);sessions.delete(sid);res.setHeader('Set-Cookie',`eve_session=${cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${origin.startsWith('https:')?'; Secure':''}`);return json({ok:true});}
        if(action==='disconnect'){await connections.disconnect(s.userId,id);for(const [key,value] of sessions)if(value.userId===s.userId&&value.connectionId===id)sessions.delete(key);return json({ok:true});}
        if(action==='status'){const ctx={...c,userId:s.userId,connectionId:id};await token(ctx);return json({ok:true});}throw fail('操作无效');
      }
      if(u.pathname==='/api/optimize'){
        const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>2000000)throw fail('合同数据超过 2 MB',413);chunks.push(Buffer.from(chunk));}
        let input;try{input=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw fail('合同数据格式无效');}
        const controller=new AbortController(),cancel=()=>{if(!res.writableEnded)controller.abort();};res.on('close',cancel);
        try{
          if(input.preview===true)return json({result:await solveFleet(input,{signal:controller.signal})});
          const owner=stateOwner(s),accepted=input.options?.stage==='accepted',current=packingState(owner,accepted);
          if(input.cargoRevision==null){if(Object.keys(current.task?.locks||{}).length||current.task?.frozen?.some(Boolean))throw fail('当前方案存在锁定，请刷新页面后重新计算',409);return json({result:await solveFleet(input,{signal:controller.signal})});}
          if(input.cargoOwner!==owner||input.cargoRevision!==current.revision)throw fail('包裹或方案已变化，请刷新后重新计算',409);
          const fleet=accepted?acceptedFleet.begin(owner,input.capacities,input.fleetRevision??0):null;
          if(fleet)input.capacities=fleet.capacities;
          const saved=s?.characterId?await history.read(s.characterId):{contracts:[]};
          const pending=saved.contracts.filter(c=>c.status==='in_progress'&&String(c.acceptor_id)===String(s.characterId)).map(c=>({...c,id:String(c.contract_id),category:'accepted',source:'角色',system:c.system||`未知星系 ${c.start_location_id}`,destinationSystem:c.destinationSystem||`未知星系 ${c.end_location_id}`}));
          const resolved=saved.contracts.filter(c=>c.status==='finished').map(c=>String(c.contract_id));
          const checkPickups=()=>{
            if(!Array.isArray(input.rows))return;
            const entries=new Map(pickups.list(owner).map(entry=>[entry.id,entry]));
            for(const row of input.rows){
              const entry=entries.get(String(row.id??row.contract_id));
              if(!accepted&&entry&&blocksPickup(entry))throw fail('本轮已有合同登记接单，请刷新候选后重新计算',409);
              if(accepted&&row.pickupStatus&&!['pending','review','confirmed'].includes(entry?.status))throw fail('接单对账结果已变化，请刷新后重新计算',409);
            }
          };
          if(fleet)acceptedFleet.requireCurrent(owner,fleet,controller.signal);
          checkPickups();
          const prepared=prepareCargo(current,input,pending,resolved),result=await solveFleet(prepared,{signal:controller.signal}),next=acceptCargoResult(current,result,input,prepared);
          if(fleet)acceptedFleet.requireCurrent(owner,fleet,controller.signal);
          checkPickups();
          if(accepted&&store.cargo(owner).revision!==current.inventoryRevision){
            const latest=store.cargo(owner);
            if(JSON.stringify(latest.items)!==JSON.stringify(current.items))throw fail('虚拟包裹已变化，请刷新后重新计算',409);
            if(next!==current)next.inventoryRevision=latest.revision;
          }
          const value=next===current?current:savePacking(owner,accepted,next,current.revision);
          return json({result:next.task?.plan?.result&&next!==current?next.task.plan.result:result,cargo:{owner,...cargoView(value)},...(fleet?{fleet:{owner,...fleet}}:{})});
        }finally{res.removeListener('close',cancel);}
      }
      if(u.pathname==='/api/logout'){
        if(s?.userId)await connections.endSession(sid);
        sessions.delete(sid);for(const key of cache.keys())if(key.startsWith(s?.characterId+':'))cache.delete(key);
        res.setHeader('Set-Cookie','eve_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');return json({ok:true});
      }
      if(u.pathname==='/api/monitor'){
        await token(s);s.monitor=u.searchParams.get('enabled')==='1';
        if(s.monitor&&!s.personalNext)void syncPersonal(s).catch(()=>{});
        return json({auto:s.monitor});
      }if(!u.pathname.startsWith('/auth/batch/'))throw fail('接口不存在',404);
    }
    const batchPath=u.pathname.match(/^\/auth\/batch\/([A-Za-z0-9_-]{43})$/);
    if(batchPath){
      const key=batchPath[1],batch=batchFor(key),path='/auth/batch/'+key;
      if(req.method==='POST'){
        if(req.headers.origin!==origin)throw fail('请求来源验证失败',403);
        if(batch.busy)throw fail('当前角色正在授权，请稍后完成',409);
        if(!batch.rows.size)throw fail('请先授权至少一个角色',409);
        batch.finished=true;
        return batchPage(res,'<p>已完成授权。请回到星际货运查看导入结果。</p>');
      }
      if(req.method!=='GET')throw fail('方法不支持',405);
      if(batch.finished)return batchPage(res,'<p>已完成授权。请回到星际货运查看导入结果。</p>');
      const rows=[...batch.rows.values()].map(row=>'<li>'+escapeHtml(row.name)+'</li>').join('');
      return batchPage(res,'<p>每次选择一个角色，申请 CCP 公布的全部 ESI 权限。请先在 EVE 开发者应用中启用这些权限。要换账号，请在 CCP 登录页使用切换用户。</p><ul>'+rows+'</ul><p><a href="/auth/login?batch='+key+'">授权下一个角色</a></p>'+(rows?'<form method="post" action="'+path+'"><button>完成并导入</button></form>':''));
    }
    if(req.method!=='GET')throw fail('方法不支持',405);
    if(u.pathname==='/auth/login'){
      if(!client)throw fail('尚未配置 EVE_CLIENT_ID，请参阅 README 完成 SSO 注册。',503);
      const m=await metadata(),id=random(),state=random(),verifier=random();
      const batchKey=u.searchParams.get('batch');
      if(batchKey&&!/^[A-Za-z0-9_-]{43}$/.test(batchKey))throw fail('授权批次无效',400);
      if(batchKey&&batchFor(batchKey).finished)throw fail('此批次已完成',409);
      let batchScopes=[];
      if(batchKey){
        try{batchScopes=await allEsiScopes();}
        catch{return batchPage(res,'<p>暂时无法读取 CCP 的完整 ESI 权限清单。</p><a href="/auth/batch/'+batchKey+'">返回批量授权</a>');}
      }
      const target=u.searchParams.get('connection');if(target){if(!s?.userId)throw fail('请先登录',401);await connections.get(s.userId,target);}
      const corpWallet=u.searchParams.get('corpwallet')==='1',keep=u.searchParams.get('keep')==='1';if((corpWallet||keep)&&!s?.userId)throw fail('请先用主角色登录，再授权其他角色',401);
      sessions.set(id,{state,verifier,batchKey,userId:s?.userId,targetConnection:target,returnConnection:corpWallet||keep?s.connectionId:null,shareOnline:u.searchParams.get('online')==='1',until:Date.now()+600000});
      res.setHeader('Set-Cookie',`eve_session=${id}; Path=/; HttpOnly; SameSite=Lax${origin.startsWith('https:')?'; Secure':''}`);
      const q=new URLSearchParams({response_type:'code',client_id:client,redirect_uri:origin+'/auth/callback',scope:[...new Set([...SCOPES,...batchScopes,...(u.searchParams.get('structures')==='1'?[structureSearchScope]:[]),...(u.searchParams.get('waypoints')==='1'?[waypointScope]:[]),...(u.searchParams.has('corp')?[CORP_SCOPE]:[]),...(u.searchParams.get('online')==='1'?[ONLINE_SCOPE]:[]),...(u.searchParams.get('wallet')==='1'?[WALLET_SCOPE]:[]),...(u.searchParams.get('corpwallet')==='1'?[CORP_WALLET_SCOPE]:[])])].join(' '),state});
      if(!secret){q.set('code_challenge_method','S256');q.set('code_challenge',createHash('sha256').update(verifier).digest('base64url'));}
      res.writeHead(302,{Location:m.authorization_endpoint+'?'+q});return res.end();
    }
    if(u.pathname==='/auth/callback'){
      if(!s?.state||u.searchParams.get('state')!==s.state)throw fail('登录 state 不匹配或已过期',401);
      delete s.state;
      if(!u.searchParams.get('code')&&s.batchKey){sessions.delete(sid);return batchPage(res,'<p>本次授权取消或失败。已授权角色仍在批次里。</p><a href="/auth/batch/'+s.batchKey+'">回到授权批次</a>');}
      if(!u.searchParams.get('code'))throw fail('登录已取消或授权失败',401);
      if(s.batchKey){
        const batch=batchFor(s.batchKey),path='/auth/batch/'+s.batchKey;
        if(batch.finished||batch.busy)throw fail('该批次正在处理或已经结束',409);
        batch.busy=true;
        try{
      await exchange(s,{grant_type:'authorization_code',code:u.searchParams.get('code'),redirect_uri:origin+'/auth/callback',...(!secret?{code_verifier:s.verifier}:{})});
          const {characterId,name,owner,access,refresh,exp,scopes}=s;
          if(!refresh)throw fail('CCP 未返回可续期的角色授权',401);
          if(batches.get(s.batchKey)!==batch)throw fail('该批次已取消或过期',410);
          batch.rows.set(characterId,{characterId,name,owner,access,refresh,exp,scopes,shareOnline:false});
          batch.until=Date.now()+batchLifetime;
        }catch(error){
          return batchPage(res,'<p>'+escapeHtml(error.status?error.message:'角色授权失败，请重试')+'</p><a href="'+path+'">回到授权批次</a>');
        }finally{batch.busy=false;sessions.delete(sid);}
        res.writeHead(303,{Location:path,'Set-Cookie':'eve_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'});
        return res.end();
      }
      await exchange(s,{grant_type:'authorization_code',code:u.searchParams.get('code'),redirect_uri:origin+'/auth/callback',...(!secret?{code_verifier:s.verifier}:{})});
      if(s.targetConnection){const c=await connections.get(s.userId,s.targetConnection);if(c.characterId!==s.characterId)throw fail('重新授权请选择原角色',409);}
      s.userId??=await connections.recoverUser(s.characterId,s.owner)||await connections.createUser();
      const bound=await connections.bind(s.userId,{characterId:s.characterId,name:s.name,owner:s.owner,access:s.access,refresh:s.refresh,exp:s.exp,scopes:s.scopes,shareOnline:s.shareOnline});s.connectionId=bound.id;
      if(s.returnConnection&&s.returnConnection!==bound.id){const back=await connections.get(s.userId,s.returnConnection);Object.assign(s,{connectionId:s.returnConnection,access:back.access,refresh:back.refresh,exp:back.exp,characterId:back.characterId,name:back.name,scopes:back.scopes,shareOnline:back.shareOnline,corporationId:undefined});}
      delete s.verifier;delete s.targetConnection;delete s.returnConnection;const id=await connections.createSession(s.userId,s.connectionId);sessions.delete(sid);s.until=Date.now()+30*86400000;sessions.set(id,s);
      res.setHeader('Set-Cookie',`eve_session=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${origin.startsWith('https:')?'; Secure':''}`);res.writeHead(302,{Location:'/#esi'});return res.end();
    }
    
    if(u.pathname==='/api/route-planner'){
      const owner=stateOwner(s),routes=store.listRoutes(owner),snapshot=await incursionService.check(),id=u.searchParams.get('id'),route=routes.find(r=>r.id===id&&!r.archived)||routes.find(r=>!r.archived);
      for(const r of routes.filter(r=>r.monitor&&!r.archived))store.recordCheck(owner,r.id,snapshot.fetchedAt,r.nodes.map(n=>({systemName:n.systemName,systemId:n.systemId,status:nodeStatus(n,snapshot)})),r.revision);
      return json({owner,routes,snapshot,routeId:route?.id||null,history:route?store.checks(owner,route.id):[]});
    }
    if(u.pathname==='/api/virtual-cargo'){const owner=stateOwner(s);return json({owner,...cargoView(packingState(owner,u.searchParams.get('plan')==='accepted'))});}
    if(u.pathname==='/api/workspace'){const key=u.searchParams.get('key');if(!key||key.length>1000||['pickup-ledger',fleetKey].includes(key))throw fail('分组编号无效');if(u.searchParams.get('owner')!==stateOwner(s))throw fail('角色已改变，请重新读取工作区',409);return json(store.workspace(stateOwner(s),key));}
    if(u.pathname==='/api/expenses'){
      // 个人 ISK 买 PLEX（月卡）：账号级汇总，与当前切换到哪个角色无关。统计本账号所有已授权
      // esi-wallet.read_character_wallet.v1 的角色：市场买入 PLEX + 流水 contract_price（合同付款）且合同物品含 PLEX。按 ID 累计存 commander_cache
      if(!s?.userId)throw fail('请先登录 EVE',401);
      const key='expenses:'+s.userId,saved=store.cache(key)||{entries:{},contracts:{}};
      const all=await connections.list(s.userId),chars=all.filter(c=>c.scopes.includes(WALLET_SCOPE));
      const others=all.filter(c=>!c.scopes.includes(WALLET_SCOPE)).map(c=>c.name);
      let plex=store.cache('type:PLEX');
      if(chars.length&&!plex){const r=await upstream('https://esi.evetech.net/universe/ids',{method:'POST',headers:{'Content-Type':'application/json','X-Compatibility-Date':process.env.ESI_COMPATIBILITY_DATE||'2026-10-13','User-Agent':'EVE-Courier-Planner/1.1'},body:JSON.stringify(['PLEX'])});plex=(await r.json()).inventory_types?.find(t=>t.name==='PLEX')?.id;if(!plex)throw fail('无法解析 PLEX 物品 ID',502);store.setCache('type:PLEX',plex);}
      const errors=[];let fetchedAt=0;
      for(const c of chars){
        if(c.status==='reauthorize'){errors.push(c.name+' 需要重新授权');continue;}
        try{
          const ctx={userId:s.userId,connectionId:c.id};await token(ctx);const who=ctx.characterId;
          const trades=await esi(`/characters/${who}/wallet/transactions`,ctx,true);fetchedAt=Math.max(fetchedAt,trades.fetchedAt);
          for(const t of trades.data)if(t.is_buy&&t.type_id===plex)saved.entries[`${who}:t${t.transaction_id}`]={date:t.date,isk:t.quantity*t.unit_price,quantity:t.quantity,via:'market',character:c.name};
          for(const j of await pages(`/characters/${who}/wallet/journal`,ctx,true)){
            if(j.ref_type!=='contract_price'||!(j.amount<0)||j.context_id_type!=='contract_id'||!j.context_id)continue;
            const id=String(j.context_id);
            if(saved.contracts[id]==null){try{const items=(await esi(`/characters/${who}/contracts/${id}/items`,ctx,true)).data;saved.contracts[id]=items.filter(x=>x.type_id===plex&&x.is_included!==false).reduce((n,x)=>n+x.quantity,0);}catch(e){if([420,429].includes(e.upstreamStatus))throw e;continue;}}
            if(saved.contracts[id]>0)saved.entries[`${who}:j${j.id}`]={date:j.date,isk:-j.amount,quantity:saved.contracts[id],via:'contract',contractId:id,character:c.name};
          }
        }catch(e){errors.push(`${c.name}：${e.message}`);if([420,429].includes(e.upstreamStatus))break;}
      }
      store.setCache(key,saved);
      const months={};for(const e of Object.values(saved.entries)){const m=new Date(e.date).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}).slice(0,7),v=months[m]??={isk:0,quantity:0,count:0,byCharacter:{}};v.isk+=e.isk;v.quantity+=e.quantity;v.count++;v.byCharacter[e.character||'未知角色']=(v.byCharacter[e.character||'未知角色']||0)+e.isk;}
      const recent=Object.values(saved.entries).sort((a,b)=>b.date.localeCompare(a.date)).slice(0,10);
      return json({granted:chars.length>0,characters:chars.map(c=>c.name),withoutWallet:others,months,recent,fetchedAt:fetchedAt?new Date(fetchedAt).toISOString():null,error:errors.length?'部分角色读取失败：'+errors.join('；'):''});
    }
    if(u.pathname==='/api/fuel'){
      // 燃料花费：用已授权 esi-wallet.read_corporation_wallets.v1 的角色（通常是快递公司小号）读取公司 7 个钱包分部的市场交易，
      // 只统计买入的 Hydrogen Isotopes（Nomad 燃料）；累计保存在 SQLite commander_cache，避免 ESI 只返回近期流水
      if(!s?.userId)throw fail('请先登录 EVE',401);
      const key='fuel:'+s.userId,saved=store.cache(key)||{transactions:{}};
      const months=()=>{const out={};for(const t of Object.values(saved.transactions)){const m=new Date(t.date).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}).slice(0,7),v=out[m]??={quantity:0,isk:0,count:0};v.quantity+=t.quantity;v.isk+=t.quantity*t.unit_price;v.count++;}return out;};
      const preferred=await connections.companyWalletConnection(s.userId);
      const eligible=(await connections.list(s.userId)).filter(x=>x.scopes.includes(CORP_WALLET_SCOPE));
      const c=eligible.find(x=>x.id===preferred)||eligible.find(x=>x.id===s.connectionId)||eligible[0];
      if(!c)return json({granted:false,months:months()});
      if(c.status==='reauthorize')return json({granted:true,error:`${c.name} 需要重新授权`,character:c.name,months:months()});
      const ctx={userId:s.userId,connectionId:c.id};await token(ctx);
      const corporationId=(await esi(`/characters/${ctx.characterId}`,ctx)).data.corporation_id,corporation=(await esi(`/corporations/${corporationId}`,ctx)).data.name;
      let typeId=store.cache('type:Hydrogen Isotopes');
      if(!typeId){const r=await upstream('https://esi.evetech.net/universe/ids',{method:'POST',headers:{'Content-Type':'application/json','X-Compatibility-Date':process.env.ESI_COMPATIBILITY_DATE||'2026-10-13','User-Agent':'EVE-Courier-Planner/1.1'},body:JSON.stringify(['Hydrogen Isotopes'])});typeId=(await r.json()).inventory_types?.[0]?.id;if(!typeId)throw fail('无法解析 Hydrogen Isotopes 物品 ID',502);store.setCache('type:Hydrogen Isotopes',typeId);}
      const denied=[],failed=[];let fetchedAt=0,nextRefreshAt=0;
      for(let division=1;division<=7;division++){
        try{const r=await esi(`/corporations/${corporationId}/wallets/${division}/transactions`,ctx,true);fetchedAt=Math.max(fetchedAt,r.fetchedAt);nextRefreshAt=Math.max(nextRefreshAt,r.nextRefreshAt);
          for(const t of r.data)if(t.is_buy&&t.type_id===typeId)saved.transactions[t.transaction_id]={date:t.date,quantity:t.quantity,unit_price:t.unit_price,division,corporationId};}
        catch(e){if(e.upstreamStatus===403)denied.push(division);else failed.push(division);if([420,429].includes(e.upstreamStatus))break;}
      }
      Object.assign(saved,{corporationId,corporation,character:c.name,typeId});store.setCache(key,saved);
      const error=denied.length===7?`${c.name} 没有公司会计 / 董事职位，无法读取 ${corporation} 的钱包`:failed.length?`钱包分部 ${failed.join('、')} 读取失败，稍后自动重试`:'';
      return json({granted:true,character:c.name,corporation,typeId,months:months(),fetchedAt:fetchedAt?new Date(fetchedAt).toISOString():null,nextRefreshAt:nextRefreshAt?new Date(nextRefreshAt).toISOString():null,deniedDivisions:denied,error});
    }
    if(u.pathname==='/api/connections')return json({connections:s?.userId?await connections.list(s.userId):[],active:s?.connectionId||null,configured:!!client});
    if(u.pathname==='/api/session'&&s?.userId&&s.connectionId&&sid&&s.until-Date.now()<20*86400000){try{const cookie=await connections.createSession(s.userId,s.connectionId);sessions.set(cookie,{...s,until:Date.now()+30*86400000});res.setHeader('Set-Cookie',`eve_session=${cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${origin.startsWith('https:')?'; Secure':''}`);}catch{}}
    if(u.pathname==='/api/session'){const sc=[].concat(s?.scopes||[]);return json({configured:!!client,userId:s?.userId??null,connectionId:s?.connectionId??null,character:s?.access?{id:s.characterId,name:s.name}:null,monitor:s?.monitor??null,grants:s?.access?{corp:sc.includes(CORP_SCOPE),online:!!s.shareOnline&&sc.includes(ONLINE_SCOPE),wallet:sc.includes(WALLET_SCOPE)}:null});}
    if(u.pathname==='/api/main-wallet'){
      // 押金预算参考当前登录角色的个人钱包余额
      if(!s?.userId||!s.connectionId)throw fail('请先登录 EVE',401);
      const c=(await connections.list(s.userId)).find(x=>x.id===s.connectionId);
      if(!c)return json({granted:false,reason:'当前角色未授权'});
      if(!c.scopes.includes(WALLET_SCOPE))return json({granted:false,name:c.name,reason:c.name+' 尚未授权钱包权限'});
      if(c.status==='reauthorize')return json({granted:false,name:c.name,reason:c.name+' 需要重新授权'});
      const ctx={userId:s.userId,connectionId:c.id};await token(ctx);
      const r=await esi(`/characters/${ctx.characterId}/wallet`,ctx,true);
      return json({granted:true,name:c.name,balance:Number(r.data),fetchedAt:new Date(r.fetchedAt).toISOString()});
    }
    if(u.pathname==='/api/wallet'){
      if(!s?.access)throw fail('请先登录 EVE',401);await token(s);
      if(![].concat(s.scopes||[]).includes(WALLET_SCOPE))return json({granted:false});
      const r=await esi(`/characters/${s.characterId}/wallet`,s,true);
      return json({granted:true,balance:Number(r.data),fetchedAt:new Date(r.fetchedAt).toISOString(),nextRefreshAt:new Date(r.nextRefreshAt).toISOString()});
    }
    if(u.pathname==='/api/corporation-online'){
      await token(s);if(s.onlineLoading)throw fail('在线状态读取正在进行',409);s.onlineLoading=true;
      try{
        const corp=(await esi(`/characters/${s.characterId}`,s)).data.corporation_id;
        const seen=new Set(),members=[];
        const candidates=[s,...sessions.values()].filter(v=>v.access&&v.until>Date.now()&&v.shareOnline&&v.scopes?.includes(ONLINE_SCOPE)&&!seen.has(v.characterId)&&seen.add(v.characterId));
        const rows=await mapLimited(candidates,3,async v=>{
          try{const own=(await esi(`/characters/${v.characterId}`,v)).data.corporation_id;if(own!==corp)return null;
            const response=await esi(`/characters/${v.characterId}/online`,v,true);
            return {id:v.characterId,name:v.name,online:typeof response.data.online==='boolean'?response.data.online:null,checkedAt:new Date(response.fetchedAt).toISOString(),nextRefreshAt:new Date(response.nextRefreshAt).toISOString()};
          }catch{return {id:v.characterId,error:true};}
        });
        for(const row of rows)if(row&&!row.error)members.push(row);
        return json({corporationId:corp,scopeGranted:!!s.shareOnline&&s.scopes?.includes(ONLINE_SCOPE),members,errors:rows.filter(r=>r?.error).length,coverage:'authorized-sessions-only'});
      }finally{s.onlineLoading=false;}
    }
    if(u.pathname==='/api/customer-directions'){
      if(!s?.userId)throw fail('请先登录 EVE',401);
      const issuer=Number(u.searchParams.get('id'));
      if(!Number.isSafeInteger(issuer)||issuer<=0)throw fail('角色编号无效');
      return json({rows:customerLedger.directions(s.userId,issuer)});
    }
    if(u.pathname==='/api/customer-totals'){
      if(!s?.userId)throw fail('请先登录 EVE',401);
      const owner=s.userId;
      const local=()=>{
        const data=customerLedger.load(owner);
        if(data)for(const row of data.rows)row.name=store.cache('customer-display-name:'+row.id);
        return data;
      };
      if(u.searchParams.get('sync')!=='1')return json(local());
      let job=customerSyncs.get(owner);
      if(!job){
        job=(async()=>{
      const roles=await connections.list(s.userId);
      const unique=new Map();
      for(const role of roles){
        const saved=await history.read(role.characterId);
        for(const c of saved.contracts){
          if(!c.date_accepted)continue;
          const key=String(c.contract_id),prior=unique.get(key);
          if(!prior||(!prior.issuer_id&&c.issuer_id)||Date.parse(c.lastSeenAt)>Date.parse(prior.lastSeenAt)&&c.issuer_id)unique.set(key,c);
        }
      }
      const own=new Set(roles.map(role=>Number(role.characterId)));
      const records=[];
      for(const [id,c] of unique){
        if(c.type&&c.type!=='courier')continue;
        if(!own.has(Number(c.acceptor_id)))continue;
        const accepted=Date.parse(c.date_accepted);
        records.push({id,company:'运输包裹',direction:'unknown',issuer:Number(c.issuer_id)||0,delivered:Number(c.status==='finished'),reward:Number(c.reward)||0,collateral:Number(c.collateral)||0,accepted:Number.isFinite(accepted)?accepted:null});
      }
      customerLedger.save(owner,records,{syncedAt:Date.now()});
        })().finally(()=>customerSyncs.delete(owner));
        customerSyncs.set(owner,job);
      }
      await job;
      const snapshot=local(),rows=snapshot.rows;
      const headers={'Content-Type':'application/json','X-Compatibility-Date':process.env.ESI_COMPATIBILITY_DATE||'2026-10-13','User-Agent':'EVE-Freight-Commander/2.1'};
      for(let i=0;i<rows.length;i+=500){
        const batch=rows.slice(i,i+500),missing=batch.filter(row=>!row.name&&!cache.has('customer-name:'+row.id));
        if(missing.length)try{
          const response=await upstream('https://esi.evetech.net/universe/names/',{method:'POST',headers,body:JSON.stringify([...new Set(missing.map(row=>row.id))])});
          for(const entry of await response.json())cache.set('customer-name:'+entry.id,entry.name);
        }catch{}
        for(const row of batch)row.name=cache.get('customer-name:'+row.id)||row.name||null;
      }
      for(const row of rows)if(row.name&&store.cache("customer-display-name:"+row.id)!==row.name)store.setCache("customer-display-name:"+row.id,row.name);
      return json(snapshot);
    }
    if(u.pathname==='/api/skill-remap'){
      if(!s?.userId)throw fail('请先登录 EVE',401);
      const connectionId=u.searchParams.get('id');
      const target={...await connections.get(s.userId,connectionId),userId:s.userId,connectionId};
      const required=['esi-skills.read_skills.v1','esi-skills.read_skillqueue.v1'];
      if(required.some(scope=>!target.scopes.includes(scope)))throw fail('请在 ESI 授权管理重新授权技能与队列读取权限',403);
      const path='/characters/'+target.characterId;
      const attributes=(await esi(path+'/attributes/',target,true)).data;
      const skills=(await esi(path+'/skills/',target,true)).data;
      const queue=(await esi(path+'/skillqueue/',target,true)).data;
      const ids=[...new Set(queue.map(row=>row.skill_id))];
      const types=new Map(await mapLimited(ids,4,async id=>{
        const {data}=await esi('/universe/types/'+id+'/',null);
        const attributes=new Map((data.dogma_attributes||[]).map(a=>[a.attribute_id,a.value]));
        return [id,{name:data.name,primary:attributes.get(180),secondary:attributes.get(181)}];
      }));
      const points=new Map(skills.skills.map(row=>[row.skill_id,row.skillpoints_in_skill]));
      const rows=queue.map(row=>{
        const finish=Number(row.level_end_sp);
        const start=Math.max(row.training_start_sp??row.level_start_sp??0,row.level_start_sp??0,points.get(row.skill_id)||0);
        return {...types.get(row.skill_id),level:row.finished_level,remaining:Number.isFinite(finish)?Math.max(0,finish-start):null};
      });
      let implantBonuses=null,implantError=null;
      if(!target.scopes.includes('esi-clones.read_implants.v1')){
        implantError='请在 ESI 授权管理补授脑插读取权限，然后重新读取。';
      }else{
        try{
          const active=(await esi(path+'/implants/',target,true)).data;
          if(!Array.isArray(active))throw Error('Invalid active implant list');
          const implants=await mapLimited([...new Set(active)],4,async id=>{
            const {data}=await esi('/universe/types/'+id+'/',null);
            return new Map((data.dogma_attributes||[]).map(a=>[a.attribute_id,a.value]));
          });
          const attributeIds={charisma:175,intelligence:176,memory:177,perception:178,willpower:179};
          implantBonuses=Object.fromEntries(Object.entries(attributeIds).map(([key,id])=>
            [key,implants.reduce((total,attrs)=>total+(attrs.get(id)??0),0)]));
        }catch{
          implantError='脑插读取失败，请稍后重新读取。';
        }
      }
      return json({attributes,rows,implantBonuses,implantError});
    }
    if(u.pathname==='/api/personal'){
      await token(s);if(u.searchParams.get('sync')==='1'){
        try{await syncPersonal(s);}catch(e){s.personalError=e.message;}
      }
      return json(await personalData(s));
    }
    if(u.pathname==='/api/corporation'){
      await token(s);const character=(await esi(`/characters/${s.characterId}`,s)).data;
      s.corporationId=character.corporation_id;const corporation=(await esi(`/corporations/${s.corporationId}`,s)).data;
      return json({id:s.corporationId,name:corporation.name});
    }
    if(u.pathname==='/api/locations'){
      const ids=[...new Set((u.searchParams.get('ids')||'').split(',').filter(Boolean).map(Number))];
      if(ids.length>20||ids.some(id=>!Number.isSafeInteger(id)||id<=0))throw fail('地点批次无效');
      // Only resolve locations already present in contracts fetched by this session.
      const allowed=s?.locationIds;
      if(!allowed||ids.some(id=>!allowed.has(id)))throw fail('地点不在已读取合同中',403);
      if(s.locationsLoading)throw fail('地点解析正在进行',409);
      s.locationsLoading=true;try{const locations=await mapLimited(ids,4,async id=>({id,...await location(id,s)}));if(s.access){const saved=await history.read(s.characterId);if(saved.fetchedAt)await history.save(s.characterId,[],saved.fetchedAt,locations);}return json({locations});}finally{s.locationsLoading=false;}
    }
    if(u.pathname==='/api/systems'){
      const q=(u.searchParams.get('q')||'').trim().toUpperCase();if(q.length<2)return json({systems:[]});if(q.length>64)throw fail('星系名称过长');
      const normalized=q.replaceAll('-','');const rows=await catalog();return json({systems:rows.filter(x=>x.name.toUpperCase().includes(q)||x.name.toUpperCase().replaceAll('-','').includes(normalized)).sort((a,b)=>Number(b.name.toUpperCase().startsWith(q))-Number(a.name.toUpperCase().startsWith(q))||a.name.localeCompare(b.name)).slice(0,30)});
    }
    if(u.pathname==='/api/contracts'){
      if(!s&&u.searchParams.get('source')!=='public')throw fail('请先登录 EVE',401);
      if(!s){s={until:Date.now()+12*3600000};const id=random();sessions.set(id,s);res.setHeader('Set-Cookie',`eve_session=${id}; Path=/; HttpOnly; SameSite=Lax${origin.startsWith('https:')?'; Secure':''}`);}
      const source=u.searchParams.get('source')||'corporation',region=u.searchParams.get('region')||'';
      if(u.searchParams.get('cached')==='1'){
        // 页面返回/重新打开时先显示上次读取的合同（含已解析地点），再按需向 ESI 更新
        const v=store.cache(contractCacheKey(s,source,region));if(!v?.data)return json({cached:false,contracts:[]});
        const fill=(id,fallback)=>cachedLocation(privatePrefix(s)+id)||fallback;
        return json({...v.data,cached:true,savedAt:v.savedAt,contracts:v.data.contracts.map(c=>{if(!String(c.system).startsWith('未知')&&!String(c.destinationSystem).startsWith('未知'))return c;const a=fill(c.start_location_id,null),b=fill(c.end_location_id,null);return {...c,...(a?{origin:a.name,system:a.system,originRegion:a.region||c.originRegion,originRegionId:a.regionId}:{}),...(b?{destination:b.name,destinationSystem:b.system,destinationRegion:b.region||c.destinationRegion}:{})};})});
      }
      if(s?.loading)throw fail('合同同步正在进行',409);
      if(s)s.loading=true;try{const data=await contracts(u,s);
        try{const key=contractCacheKey(s,data.source,region),sig=createHash('sha256').update(JSON.stringify([data.dataFetchedAt,data.nextRefreshAt,data.warnings,data.contracts])).digest('base64');if(savedContractSig.get(key)!==sig){store.setCache(key,{savedAt:new Date().toISOString(),data});savedContractSig.set(key,sig);}}catch{}if(s)s.locationIds=new Set([...(s.locationIds||[]),...data.contracts.flatMap(c=>[c.start_location_id,c.end_location_id]).filter(Boolean)]);if(s.access&&data.source==='character')await history.save(s.characterId,data.contracts.map(c=>({...c,type:'courier'})),data.dataFetchedAt);return json(data);}finally{if(s)s.loading=false;}
    }
    if(files[u.pathname]){const body=await readFile(new URL('./public/'+files[u.pathname],import.meta.url));res.writeHead(200,{'Content-Type':u.pathname.endsWith('.png')?'image/png':u.pathname.endsWith('.ico')?'image/x-icon':u.pathname.endsWith('.mjs')?'text/javascript; charset=utf-8':u.pathname.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8'});return res.end(body);}
    throw fail('页面不存在',404);
  }catch(e){json({error:e.status?e.message:'请求失败，请稍后重试（网络或响应异常）'},e.status||502);}
});
server.on('close',()=>{store.close();customerLedger.close();});
if(process.argv[1]&&new URL(import.meta.url).pathname.endsWith('/'+process.argv[1].replaceAll('\\','/').split('/').pop())){
  setInterval(()=>{const routes=store.monitoredRoutes();if(routes.length)void incursionService.check().then(snapshot=>{for(const r of routes)store.recordCheck(r.owner,r.id,snapshot.fetchedAt,r.nodes.map(n=>({systemName:n.systemName,systemId:n.systemId,status:nodeStatus(n,snapshot)})),r.revision);}).catch(()=>{});},60000).unref();
  server.listen(port,process.env.BIND_HOST||'127.0.0.1',()=>console.log(`EVE 快递调度台：${origin}`));
  setInterval(()=>{for(const [k,v] of sessions)if(v.until<Date.now())sessions.delete(k);for(const [k,v] of cache)if(v.until<Date.now())cache.delete(k);for(const [k,v] of locationCache)if(v.until<Date.now())locationCache.delete(k);},60000).unref();
  setInterval(()=>{const seen=new Set();for(const s of sessions.values())if(s.monitor&&s.access&&s.until>Date.now()&&!seen.has(s.characterId)){seen.add(s.characterId);if(!s.personalLoading&&(!s.personalNext||s.personalNext<=Date.now()))void syncPersonal(s).catch(()=>{});}},30000).unref();
}
