const idOf = row => String(row.id ?? row.contract_id ?? '');
export function pickupTransportRows(entries, official) {
 const rows = new Map(official.map(row => [idOf(row), row]));
 for (const entry of entries) {
  if (!['pending','review','confirmed'].includes(entry.status)) continue;
  const existing = rows.get(entry.id);
  if (existing && !existing.missingFromLatest && existing.status === 'in_progress') {
   rows.set(entry.id, {...existing, pickupShip:entry.ship});
  } else if (!existing || existing.missingFromLatest) {
   rows.set(entry.id, {...entry.contract, id:entry.id, contract_id:entry.id, status:'in_progress',
    missingFromLatest:false, pickupStatus:entry.status, pickupShip:entry.ship});
  }
 }
 return [...rows.values()];
}

const channel = typeof window !== 'undefined' && typeof BroadcastChannel === 'function' ? new BroadcastChannel('courier-pickup-ledger') : null;
export function watchPickups(callback) {
 channel?.addEventListener('message', callback);
}
export async function pickupRequest(body) {
 const response = await fetch('/api/pickups', body ? {
  method:'POST', headers:{'Content-Type':'application/json','X-Courier-Request':'1'}, body:JSON.stringify(body),
 } : {cache:'no-store'});
 const result = await response.json();
 if (!response.ok) throw Error(result.error ?? '接单登记失败');
 if (body) channel?.postMessage({owner:result.owner});
 return result;
}
export const pickupLabels = {
 pending:'待 ESI 确认', review:'待手动核对', confirmed:'ESI 已确认', completed:'已完成',
 withdrawn:'已手动撤回', void:'已冲销',
};
