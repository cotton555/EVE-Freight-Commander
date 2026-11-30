import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const schemaVersion = 1;

export function createCustomerLedger(path) {
 let db;
 function open() {
  if (db) return db;
  mkdirSync(dirname(path), {recursive:true});
  const opened=new DatabaseSync(path);
  try {
   opened.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
   const version=opened.prepare('PRAGMA user_version').get().user_version;
   if(version>schemaVersion)throw new Error('客户台账数据库版本高于当前程序支持的版本');
   if(version===0){
    opened.exec(`
   CREATE TABLE IF NOT EXISTS contract(owner TEXT,id TEXT,company TEXT,issuer INTEGER,delivered INTEGER,reward REAL,collateral REAL,accepted INTEGER,PRIMARY KEY(owner,id));
   CREATE INDEX IF NOT EXISTS contract_customer ON contract(owner,company,issuer);
   CREATE TABLE IF NOT EXISTS customer(owner TEXT,company TEXT,issuer INTEGER,total INTEGER,delivered INTEGER,reward REAL,collateral REAL,latestAcceptedAt INTEGER,PRIMARY KEY(owner,company,issuer));
   CREATE TABLE IF NOT EXISTS sync(owner TEXT PRIMARY KEY, metadata TEXT NOT NULL);
  `);
    if(!opened.prepare('PRAGMA table_info(contract)').all().some(c=>c.name==='direction'))opened.exec("ALTER TABLE contract ADD COLUMN direction TEXT NOT NULL DEFAULT 'unknown'");
    opened.exec('PRAGMA user_version=1');
   }
   opened.exec('COMMIT');
   db=opened;
   return db;
  } catch(error){
   opened.close();
   throw error;
  }
 }
 function save(owner,records,metadata) {
  const d=open(),dirty=new Map();
  const read=d.prepare('SELECT company,issuer FROM contract WHERE owner=? AND id=?');
  const write=d.prepare(`INSERT INTO contract(owner,id,company,issuer,delivered,reward,collateral,accepted,direction) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(owner,id) DO UPDATE SET company=excluded.company,issuer=excluded.issuer,delivered=excluded.delivered,reward=excluded.reward,collateral=excluded.collateral,accepted=excluded.accepted,direction=CASE WHEN excluded.direction='unknown' THEN contract.direction ELSE excluded.direction END
   WHERE (excluded.company<>'未确认' OR contract.company='未确认') AND ((contract.company,contract.issuer,contract.delivered,contract.reward,contract.collateral,contract.accepted) IS NOT (excluded.company,excluded.issuer,excluded.delivered,excluded.reward,excluded.collateral,excluded.accepted) OR (excluded.direction<>'unknown' AND excluded.direction<>contract.direction))`);
  const mark=(company,issuer)=>dirty.set(JSON.stringify([company,issuer]),[company,issuer]);
  d.exec('BEGIN IMMEDIATE');
  try {
   for(const r of records){
    const old=read.get(owner,r.id);
    if(!write.run(owner,r.id,r.company,r.issuer,r.delivered,r.reward,r.collateral,r.accepted,r.direction??'unknown').changes)continue;
    if(old)mark(old.company,old.issuer);
    mark(r.company,r.issuer);
   }
   const remove=d.prepare('DELETE FROM customer WHERE owner=? AND company=? AND issuer=?');
   const summarize=d.prepare('INSERT INTO customer SELECT owner,company,issuer,COUNT(*),SUM(delivered),SUM(reward),SUM(collateral),MAX(accepted) FROM contract WHERE owner=? AND company=? AND issuer=? GROUP BY owner,company,issuer');
   for(const [company,issuer] of dirty.values()){
    remove.run(owner,company,issuer);
    summarize.run(owner,company,issuer);
   }
   d.prepare('INSERT INTO sync VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET metadata=excluded.metadata').run(owner,JSON.stringify(metadata));
   d.exec('COMMIT');
  }catch(error){d.exec('ROLLBACK');throw error;}
 }
 function load(owner) {
  const d=open();
  const state=d.prepare('SELECT metadata FROM sync WHERE owner=?').get(owner);
  if(!state)return null;
  const totals={},rows=[];
  let internal={total:0,reward:0,collateral:0};
  for(const r of d.prepare('SELECT company,issuer AS id,total,delivered,reward,collateral,latestAcceptedAt FROM customer WHERE owner=? ORDER BY total DESC,id').all(owner)){
   if(r.company==='内部'){internal=r;continue;}
   const total=totals[r.company]??={total:0,delivered:0,reward:0,collateral:0,unknown:0};
   for(const key of ['total','delivered','reward','collateral'])total[key]+=r[key];
   if(r.id===0)total.unknown+=r.total;
   else rows.push(r);
  }
  return {...JSON.parse(state.metadata),rows,totals,internal};
 }
 function directions(owner,issuer){
  return open().prepare("SELECT direction,COUNT(*) AS total,SUM(reward) AS reward,SUM(collateral) AS collateral FROM contract WHERE owner=? AND company='运输包裹' AND issuer=? GROUP BY direction").all(owner,issuer);
 }
 function close(){
  db?.close();
  db=undefined;
 }
 return {save,load,directions,close};
}
