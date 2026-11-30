import {mkdir,readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {randomBytes,createDecipheriv,createHash} from 'node:crypto';

const id=()=>randomBytes(32).toString('base64url');
const denied=()=>Object.assign(new Error('授权连接不存在或不属于当前用户'),{status:403});
const digest=value=>createHash('sha256').update(value).digest('hex');
// Local-only plaintext storage, explicitly requested by the owner. Never expose
// this server-side file through an HTTP route or include credentials in logs.
// Legacy AES support is read-only so existing authorizations are not discarded.
export function createConnectionsStore(directory,keyDirectory){
  let pending=Promise.resolve(),migration;
  const refreshing=new Map(),file=join(directory,'connections.json'),legacyFile=join(directory,'connections.vault'),keyFile=join(keyDirectory,'connections.key');
  async function read(){
    let data,legacy=false;
    try{data=JSON.parse(await readFile(file,'utf8'));}catch(e){
      if(e.code!=='ENOENT')throw Error('授权存储无法读取，已停止操作');
      try{data=JSON.parse(await readFile(legacyFile,'utf8'));legacy=true;}catch(old){if(old.code==='ENOENT')return {version:1,users:{},sessions:{}};throw Error('旧授权存储无法读取，已停止操作');}
    }
    try{
      if(data.version===1&&typeof data.data==='string'){
        const k=await readFile(keyFile);
        if(k.length!==32)throw Error();
        const decipher=createDecipheriv('aes-256-gcm',k,Buffer.from(data.iv,'base64'));
        decipher.setAAD(Buffer.from('eve-courier-connections:v1'));
        decipher.setAuthTag(Buffer.from(data.tag,'base64'));
        data=JSON.parse(Buffer.concat([decipher.update(Buffer.from(data.data,'base64')),decipher.final()]).toString('utf8'));
        validate(data);

      }
      validate(data);if(legacy){migration??=write(data).finally(()=>{migration=null;});await migration;}return data;
    }catch{throw Error('授权存储验证或旧版转换失败，原凭证保留，请勿删除密钥');}
  }
  function validate(data){if(data?.version!==1||!data.users||typeof data.users!=='object'||Array.isArray(data.users)||!data.sessions||typeof data.sessions!=='object'||Array.isArray(data.sessions))throw Error('授权存储格式无效');}
  async function write(data){
    validate(data);await mkdir(directory,{recursive:true});
    const tmp=file+'.tmp';
    try{await writeFile(tmp,JSON.stringify(data));await rename(tmp,file);}
    finally{await unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
  }
  function transaction(operation){
    const work=pending.then(async()=>{const data=await read(),result=await operation(data);await write(data);return structuredClone(result);});
    pending=work.catch(()=>{});return work;
  }
  const owned=(data,userId,connectionId)=>{const c=data.users[userId]?.connections?.[connectionId];if(!c)throw denied();return c;};
  function bind(data,userId,credentials){
      const user=data.users[userId];if(!user)throw denied();
      if(!Number.isSafeInteger(credentials.characterId)||credentials.characterId<=0||!credentials.refresh)throw Error('角色授权信息不完整');
      user.primaryCharacterId??=Object.values(user.connections)[0]?.characterId||credentials.characterId;
      let c=Object.values(user.connections).find(c=>c.characterId===credentials.characterId);
      if(!c){c={id:id(),characterId:credentials.characterId,revision:0};user.connections[c.id]=c;}
      if(typeof credentials.owner==='string'&&credentials.owner&&credentials.characterId===user.primaryCharacterId&&!user.identities){user.identities={[credentials.characterId]:digest(credentials.owner)};}
      Object.assign(c,credentials,{id:c.id,revision:c.revision+1,status:'connected',reason:null});return c;
  }
  return {
    createUser:()=>transaction(data=>{const userId=id();data.users[userId]={connections:{},createdAt:Date.now()};return userId;}),
    recoverUser:async(characterId,owner)=>{if(typeof owner!=='string'||!owner)return null;await pending;const data=await read();return Object.entries(data.users).find(([,u])=>u.identities?.[characterId]===digest(owner))?.[0]||null;},
    bind:(userId,credentials)=>transaction(data=>bind(data,userId,credentials)),
    importBatch:(userId,rows)=>transaction(data=>{
      if(!rows.length)throw Error('没有可导入的角色');
      if(!userId){
        const primary=rows[0],ownerHash=primary.owner&&digest(primary.owner);
        userId=(ownerHash&&Object.entries(data.users).find(([,u])=>u.identities?.[primary.characterId]===ownerHash)?.[0])||id();
        data.users[userId]??={connections:{},createdAt:Date.now()};
      }
      const user=data.users[userId];
      user.companyWalletConnectionId??=Object.values(user.connections).find(c=>c.scopes?.includes('esi-wallet.read_corporation_wallets.v1'))?.id;
      const imported=rows.map(credentials=>{
        const existing=Object.values(data.users[userId].connections).find(c=>c.characterId===credentials.characterId);
        return bind(data,userId,{...credentials,shareOnline:existing?.shareOnline??false});
      });
      return {userId,connectionId:imported[0].id,count:imported.length};
    }),
    companyWalletConnection:async userId=>{await pending;return (await read()).users[userId]?.companyWalletConnectionId;},
    list:async userId=>{await pending;const data=await read();if(!data.users[userId])throw denied();return Object.values(data.users[userId].connections).map(c=>({id:c.id,characterId:c.characterId,name:c.name,corporation:c.corporation??null,scopes:c.scopes||[],lastSync:c.lastSync??null,nextRefreshAt:c.nextRefreshAt??null,lastAttempt:c.lastAttempt??null,syncError:c.syncError??null,status:c.status,reason:c.reason}));},
    get:async(userId,connectionId)=>{await pending;return structuredClone(owned(await read(),userId,connectionId));},
    updateMetadata:(userId,connectionId,metadata)=>transaction(data=>{const c=owned(data,userId,connectionId);for(const name of ['corporation','lastSync','lastAttempt','nextRefreshAt','syncError'])if(Object.hasOwn(metadata,name))c[name]=metadata[name];return true;}),
    monitoring:async userId=>{await pending;const user=(await read()).users[userId];if(!user)throw denied();return user.monitor??null;},
    setMonitoring:(userId,enabled)=>transaction(data=>{if(!data.users[userId])throw denied();data.users[userId].monitor=!!enabled;return !!enabled;}),
    monitoredUsers:async()=>{await pending;const data=await read(),owners=new Map();for(const session of Object.values(data.sessions))if(session.until>Date.now()&&data.users[session.userId]?.monitor){const prior=owners.get(session.userId);owners.set(session.userId,{userId:session.userId,monitor:true,until:Math.max(prior?.until||0,session.until)});}return [...owners.values()];},
    disconnect:(userId,connectionId)=>transaction(data=>{owned(data,userId,connectionId);const user=data.users[userId];delete user.connections[connectionId];for(const s of Object.values(data.sessions))if(s.userId===userId&&s.connectionId===connectionId)s.connectionId=Object.keys(user.connections)[0]||null;return true;}),
    createSession:(userId,connectionId,ttl=30*86400000)=>{const cookie=id();return transaction(data=>{owned(data,userId,connectionId);data.sessions[digest(cookie)]={userId,connectionId,until:Date.now()+ttl};return cookie;});},
    resolveSession:async cookie=>{if(typeof cookie!=='string'||cookie.length!==43)return null;await pending;const data=await read(),session=data.sessions[digest(cookie)];if(!session||session.until<=Date.now()||!data.users[session.userId])return null;const c=data.users[session.userId].connections[session.connectionId];return {...session,connection:c?structuredClone(c):null};},
    endSession:cookie=>transaction(data=>{delete data.sessions[digest(cookie)];return true;}),
    async refresh(userId,connectionId,exchange){
      const key=userId+':'+connectionId;
      if(refreshing.has(key))return refreshing.get(key);
      const work=(async()=>{
        const before=await this.get(userId,connectionId);
        if(before.exp>Date.now()/1000+60)return before;
        let next;try{next=await exchange(structuredClone(before));}catch(e){
          if([400,401].includes(e.upstreamStatus)||e.status===401)await transaction(data=>{const c=owned(data,userId,connectionId);if(c.revision===before.revision){c.status='reauthorize';c.reason='刷新授权被拒绝或权限校验失败，请重新授权';}return true;});
          throw e;
        }
        return transaction(data=>{
          const current=owned(data,userId,connectionId);
          if(current.revision!==before.revision)throw Object.assign(new Error('授权连接已改变，请重新读取'),{status:409});
          if(next.characterId!==current.characterId)throw Error('刷新后的角色身份不匹配');
          Object.assign(current,next,{id:current.id,refresh:next.refresh||current.refresh,revision:current.revision+1,status:'connected',reason:null});return current;
        });
      })();refreshing.set(key,work);
      try{return await work;}finally{refreshing.delete(key);}
    }
  };
}
