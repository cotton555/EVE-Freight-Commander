export const SCOPES=['esi-contracts.read_character_contracts.v1','esi-universe.read_structures.v1'];
export const CORP_SCOPE='esi-contracts.read_corporation_contracts.v1';
export const ONLINE_SCOPE='esi-location.read_online.v1';
export const WALLET_SCOPE='esi-wallet.read_character_wallet.v1';
export const CORP_WALLET_SCOPE='esi-wallet.read_corporation_wallets.v1';
export function classify(c, characterId, corporationId){
  if(c.type!=='courier') return null;
  if(c.status==='in_progress' && c.acceptor_id===characterId) return 'accepted';
  if(c.status!=='outstanding'||Date.parse(c.date_expired)<=Date.now()||c.issuer_id===characterId) return 'other';
  if(c.availability==='public'||c.assignee_id===characterId||c.assignee_id===corporationId) return 'candidate';
  return 'other';
}
export function deadline(c){return c.status==='in_progress'&&c.date_accepted&&Number.isFinite(c.days_to_complete)?new Date(Date.parse(c.date_accepted)+c.days_to_complete*86400000).toISOString():c.date_expired;}
export async function mapLimited(items,limit,fn){
  const results=new Array(items.length);let index=0,error;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(index<items.length&&!error){const i=index++;try{results[i]=await fn(items[i],i);}catch(e){error=e;}}}));
  if(error)throw error;
  return results;
}
