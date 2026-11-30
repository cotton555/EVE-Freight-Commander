const idOf = row => String(row.id ?? row.contract_id ?? '');
const terminal = new Set(['cancelled', 'expired', 'deleted', 'reversed', 'rejected', 'failed', 'finished', 'finished_issuer', 'finished_contractor']);
const accepted = row => row.status === 'in_progress' || terminal.has(row.status) && Boolean(row.acceptor_id);
const fail = message => Object.assign(new Error(message), {status: 409});

export function createPickupLedger(store) {
 const key = 'pickup-ledger';
 function update(owner, change) {
  const workspace = store.workspace(owner, key);
  const before = workspace.state?.entries ?? [];
  const next = change(before);
  if (next !== before) store.saveWorkspace(owner, key, {entries: next}, workspace.revision);
  return next;
 }
 return {
  list(owner) { return store.workspace(owner, key).state?.entries ?? []; },
  register(owner, plan, ids, now) {
   if (!Array.isArray(ids) || !ids.length || ids.length > 2000 || ids.some(id => typeof id !== 'string' || !/^\d+$/.test(id))) {
    throw fail('请选择方案中已接到的真实合同');
   }
   const assigned = new Map(plan.result.ships.flatMap((ship, index) =>
    ship.contracts.filter(row => !row.virtual && /^\d+$/.test(idOf(row)) && row.status === 'outstanding' && ['角色','军团','公开区域'].includes(row.source))
     .map(row => [idOf(row), {contract: row, ship: index + 1}])));
   if (ids.some(id => !assigned.has(id))) throw fail('合同不在当前可登记的船位中，请重新读取方案');
   return update(owner, entries => {
    const existing = new Map(entries.map(entry => [entry.id, entry]));
    for (const id of new Set(ids)) {
     const previous = existing.get(id);
     if (previous && previous.status !== 'withdrawn') continue;
     existing.set(id, {id, ...assigned.get(id), plan: plan.createdAt, status:'pending', registeredAt:now, updatedAt:now});
    }
    return [...existing.values()];
   });
  },
  resolve(owner, id, action, now) {
   return update(owner, entries => {
    const entry = entries.find(item => item.id === id);
    if (!entry || !['pending','review'].includes(entry.status) || !['keep','withdraw'].includes(action)) {
     throw fail('该登记已更新，请重新读取');
    }
    return entries.map(item => item === entry ? {...item, status:action === 'keep' ? 'pending' : 'withdrawn', updatedAt:now,
     reason:action === 'keep' ? null : '手动撤回'} : item);
   });
  },
  reconcile(owner, rows, observedAt, identity) {
   if (!Number.isFinite(observedAt)) return;
   const byId = new Map(rows.map(row => [idOf(row), row]));
   update(owner, entries => {
    let changed = false;
    const next = entries.map(entry => {
     const row = byId.get(entry.id);
     if (!row || !['pending','review','confirmed','withdrawn'].includes(entry.status) || observedAt <= entry.updatedAt) return entry;
     const related = row.acceptor_id && (String(row.acceptor_id) === String(identity.characterId) ||
      row.poolCompany === 'pool' && String(row.acceptor_id) === String(row.poolCorporationId));
     let status, reason;
     const explicitlyExpired = ['pending','review'].includes(entry.status) && row.status === 'outstanding' && Date.parse(row.date_expired) <= observedAt;
     if (terminal.has(row.status) || explicitlyExpired) {
      if (entry.status === 'withdrawn' && !related) return entry;
      status = related && row.status.startsWith('finished') ? 'completed' : 'void';
      reason = explicitlyExpired ? 'ESI 显示合同已超过接单期限' : 'ESI 合同状态：' + row.status;
     } else if (accepted(row) && related) {
      status = 'confirmed';
     } else if (entry.status === 'confirmed' || entry.status === 'withdrawn') {
      return entry;
     } else if (accepted(row) && row.acceptor_id) {
      status = 'void';
      reason = 'ESI 确认由其他承运方接单';
     } else if (row.status === 'outstanding') {
      status = 'review';
      reason = '新快照仍显示可接，请核对游戏内接单结果';
     } else {
      return entry;
     }
     changed = true;
     return {...entry, status, reason, updatedAt:observedAt,
      ...(status === 'confirmed' ? {contract:{...entry.contract, ...row, id:entry.id}} : {})};
    });
    return changed ? next : entries;
   });
  },
 };
}

export const blocksPickup = entry => !['withdrawn'].includes(entry.status);
