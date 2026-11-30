import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
const conflict=()=>Object.assign(Error('记录已被其他页面更新，请重新读取后操作'),{status:409});
const bad=message=>Object.assign(Error(message),{status:400});
export function validateRoute(value){
 if(!value||typeof value.name!=='string'||!value.name.trim()||value.name.length>100)throw bad('请填写航线名称（最多100字）');
 if(typeof value.direction!=='string'||!value.direction.trim()||value.direction.length>40||!Array.isArray(value.nodes)||value.nodes.length>100)throw bad('航线方向或节点数量无效');
 const ids=new Set(),nodes=value.nodes.map((n,i)=>{
  if(!Number.isSafeInteger(n.systemId)||n.systemId<30000000||n.systemId>32999999)throw bad(`节点 ${i+1} 的星系 ID 无效`);
  if(!['system','station','structure'].includes(n.type)||typeof n.name!=='string'||!n.name.trim()||n.name.length>300)throw bad(`节点 ${i+1} 的名称或类型无效`);
  if(n.type!=='system'&&(!Number.isSafeInteger(n.locationId)||n.locationId<=0))throw bad(`节点 ${i+1} 需要有效站点/建筑 ID`);
  const id=typeof n.id==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(n.id)?n.id:randomUUID();if(ids.has(id))throw bad('节点编号不能重复');ids.add(id);
  return {id,systemId:n.systemId,systemName:String(n.systemName||n.systemId).slice(0,100),locationId:n.type==='system'?null:n.locationId,name:n.name.trim(),type:n.type,...(Number.isSafeInteger(n.typeId)&&n.typeId>0?{typeId:n.typeId}:{})};
 });return {name:value.name.trim(),direction:value.direction.trim(),folder:String(value.folder??'').trim().slice(0,60),personalRole:typeof value.personalRole==='string'&&/^[-A-Za-z0-9_]{1,80}$/.test(value.personalRole)?value.personalRole:'',monitor:value.monitor!==false,nodes};
}
export function createCommanderStore(filename){
 let db;function open(){if(db)return db;if(filename!==':memory:')mkdirSync(dirname(filename),{recursive:true});db=new DatabaseSync(filename);db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS commander_routes(id TEXT PRIMARY KEY,owner TEXT NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,archived INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS commander_route_versions(id INTEGER PRIMARY KEY,route_id TEXT NOT NULL,owner TEXT NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,created TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS commander_workspaces(owner TEXT NOT NULL,group_key TEXT NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(owner,group_key));
 CREATE TABLE IF NOT EXISTS commander_cargo(owner TEXT PRIMARY KEY,revision INTEGER NOT NULL,payload TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS commander_cargo_versions(id INTEGER PRIMARY KEY,owner TEXT NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,created TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS commander_cache(key TEXT PRIMARY KEY,payload TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS commander_checks_v2(id INTEGER PRIMARY KEY,owner TEXT NOT NULL,route_id TEXT NOT NULL,revision INTEGER NOT NULL,fetched_at TEXT NOT NULL,payload TEXT NOT NULL,UNIQUE(owner,route_id,revision,fetched_at));
 CREATE TABLE IF NOT EXISTS commander_checks(id INTEGER PRIMARY KEY,owner TEXT NOT NULL,route_id TEXT NOT NULL,fetched_at TEXT NOT NULL,payload TEXT NOT NULL,UNIQUE(owner,route_id,fetched_at));`);return db;}
 const route=r=>r?{id:r.id,revision:r.revision,archived:!!r.archived,updatedAt:r.updated_at??null,...JSON.parse(r.payload)}:null;
 return {
  cargo(owner){const r=open().prepare('SELECT revision,payload FROM commander_cargo WHERE owner=?').get(owner);return r?{revision:r.revision,...JSON.parse(r.payload)}:{revision:0,items:[],task:null};},
  saveCargo(owner,value,revision){const d=open();d.exec('BEGIN IMMEDIATE');try{if(this.cargo(owner).revision!==revision)throw conflict();const next=revision+1,payload=JSON.stringify({items:value.items,task:value.task,...(value.completePlans?{completePlans:value.completePlans}:{})});d.prepare('INSERT INTO commander_cargo VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET revision=excluded.revision,payload=excluded.payload').run(owner,next,payload);d.prepare('INSERT INTO commander_cargo_versions(owner,revision,payload,created) VALUES(?,?,?,?)').run(owner,next,payload,new Date().toISOString());d.exec('COMMIT');return {revision:next,...JSON.parse(payload)};}catch(e){d.exec('ROLLBACK');throw e;}},
  listRoutes(owner){return open().prepare('SELECT r.*, (SELECT v.created FROM commander_route_versions v WHERE v.route_id=r.id AND v.owner=r.owner AND v.revision=r.revision ORDER BY v.id DESC LIMIT 1) AS updated_at FROM commander_routes r WHERE r.owner=? ORDER BY r.rowid').all(owner).map(route);},
  saveRoute(owner,id,value,revision=0,archived=false){const d=open(),clean=validateRoute(value);d.exec('BEGIN IMMEDIATE');try{const old=d.prepare('SELECT * FROM commander_routes WHERE id=?').get(id);if(old&&(old.owner!==owner||old.revision!==revision)||!old&&revision!==0)throw conflict();const next=revision+1,payload=JSON.stringify(clean);d.prepare('INSERT INTO commander_routes(id,owner,revision,payload,archived) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload,archived=excluded.archived').run(id,owner,next,payload,archived?1:0);d.prepare('INSERT INTO commander_route_versions(route_id,owner,revision,payload,created) VALUES(?,?,?,?,?)').run(id,owner,next,JSON.stringify({...clean,archived}),new Date().toISOString());d.exec('COMMIT');return {id,revision:next,archived,...clean};}catch(e){d.exec('ROLLBACK');throw e;}},
  workspace(owner,key){const r=open().prepare('SELECT revision,payload FROM commander_workspaces WHERE owner=? AND group_key=?').get(owner,key);return r?{revision:r.revision,state:JSON.parse(r.payload)}:{revision:0,state:null};},
  saveWorkspace(owner,key,state,revision){if(typeof key!=='string'||key.length>1000||!state||typeof state!=='object')throw bad('工作区状态无效');const d=open();d.exec('BEGIN IMMEDIATE');try{const old=this.workspace(owner,key);if(old.revision!==revision)throw conflict();d.prepare('INSERT INTO commander_workspaces VALUES(?,?,?,?) ON CONFLICT(owner,group_key) DO UPDATE SET revision=excluded.revision,payload=excluded.payload').run(owner,key,revision+1,JSON.stringify(state));d.exec('COMMIT');return {revision:revision+1};}catch(e){d.exec('ROLLBACK');throw e;}},
  cache(key){const r=open().prepare('SELECT payload FROM commander_cache WHERE key=?').get(key);return r?JSON.parse(r.payload):null;},
  setCache(key,value){open().prepare('INSERT INTO commander_cache VALUES(?,?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload').run(key,JSON.stringify(value));},
  recordCheck(owner,id,fetchedAt,rows,revision=0){if(fetchedAt&&rows.length)open().prepare('INSERT OR IGNORE INTO commander_checks_v2(owner,route_id,revision,fetched_at,payload) VALUES(?,?,?,?,?)').run(owner,id,revision,fetchedAt,JSON.stringify(rows));},
  checks(owner,id){return open().prepare('SELECT fetched_at,payload,id AS sequence,0 AS generation FROM commander_checks WHERE owner=? AND route_id=? UNION ALL SELECT fetched_at,payload,id AS sequence,1 AS generation FROM commander_checks_v2 WHERE owner=? AND route_id=? ORDER BY fetched_at DESC,generation DESC,sequence DESC LIMIT 30').all(owner,id,owner,id).map(r=>({fetchedAt:r.fetched_at,nodes:JSON.parse(r.payload)}));},
  monitoredRoutes(){return open().prepare('SELECT * FROM commander_routes WHERE archived=0').all().map(r=>({...route(r),owner:r.owner})).filter(r=>r.monitor);},
  close(){db?.close();db=null;}
 };
}
