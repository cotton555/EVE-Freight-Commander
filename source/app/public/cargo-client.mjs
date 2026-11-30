const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function createCargoClient({onChange=()=>{},onError=()=>{},plan}={}){
 let current=null,refreshing=null;const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('commander-virtual-cargo'):null;
 async function request(body){const r=await fetch('/api/virtual-cargo'+(plan?'?plan='+encodeURIComponent(plan):''),body?{method:'POST',headers:{'Content-Type':'application/json','X-Courier-Request':'1'},body:JSON.stringify({...body,owner:current?.owner,revision:current?.revision})}:{}),v=await r.json();if(!r.ok)throw Object.assign(Error(v.error||'包裹保存失败'),{status:r.status,requiresConfirmation:v.requiresConfirmation});return v;}
 function accept(value){
  if(!value)return;
  if(current?.owner===value.owner){
   if(current.revision>value.revision)return;
   if(plan&&(current.inventoryRevision??0)>(value.inventoryRevision??0)){
    if(current.revision===value.revision)return;
    const ships=new Map(value.task?.plan?.result?.ships?.flatMap((ship,index)=>ship.contracts.map(row=>[String(row.id??row.contract_id),index]))??[]);
    const items=current.items.map(item=>{
     const ship=ships.get(item.id)??null;
     return {...item,ship,locked:ship!==null&&value.task?.locks?.[item.id]!=null,frozen:ship!==null&&!!value.task?.frozen?.[ship]};
    });
    value={...value,inventoryRevision:current.inventoryRevision,items};
   }
   if(current.revision===value.revision&&(!plan||current.inventoryRevision===value.inventoryRevision))return;
  }
  current=value;onChange(structuredClone(value));
 }
 function refresh(){
  if(refreshing)return refreshing;
  refreshing=request().then(accept).finally(()=>{refreshing=null;});
  return refreshing;
 }
 async function action(body){try{if(!current)await ready;const value=await request(body);accept(value);channel?.postMessage({owner:value.owner,revision:value.revision});return value;}catch(e){if(e.status===409)await refresh().catch(()=>{});throw e;}}
 const ready=refresh().catch(e=>onError(e.message));
 channel?.addEventListener('message',e=>{if(e.data?.owner===current?.owner&&(plan||e.data.revision>current.revision))void refresh().catch(e=>onError(e.message));});
 const focus=()=>void refresh().catch(e=>onError(e.message));addEventListener('focus',focus);const timer=setInterval(()=>{if(!document.hidden)focus();},10000);
 return {ready,refresh,action,accept,get value(){return current;},close(){clearInterval(timer);channel?.close();removeEventListener('focus',focus);}};
}
export function cargoControls(host,value,client){
 const task=value?.task;if(!task||!host)return;host.classList.add('cargo-managed');
 for(const card of host.querySelectorAll('[data-cargo-ship]')){
  const ship=Number(card.dataset.cargoShip),s=task.plan.result.ships[ship];if(!s)continue;
  const frozen=!!task.frozen?.[ship],locked=s.contracts.some(c=>task.locks?.[String(c.id??c.contract_id)]!=null);
  const actions=document.createElement('div');actions.className='cargo-ship-actions';actions.innerHTML=`<button type="button" class="ghost sm" data-cargo-action="${locked?'unlock-ship':'lock-ship'}" data-ship="${ship}" ${frozen?'disabled':''}>${locked?'🔒 解锁':'🔓 锁定'}</button><button type="button" class="ghost sm" data-cargo-action="${frozen?'unfreeze':'freeze'}" data-ship="${ship}">${frozen?'❄ 已冻结 · 解除':'冻结整船'}</button>`;
  (card.querySelector('header')||card).append(actions);
  for(const row of card.querySelectorAll('tbody tr')){const first=row.querySelector('td'),key=first?.querySelector('b')?.textContent;if(!key?.startsWith('vc:'))continue;const fixed=task.locks?.[key]!=null;const controls=document.createElement('div');controls.className='cargo-item-actions';controls.innerHTML=`<button type="button" class="ghost sm" data-cargo-action="${fixed?'unlock':'lock'}" data-id="${esc(key)}" ${frozen?'disabled':''}>${fixed?'🔒 解锁包裹':'锁定包裹'}</button><select data-cargo-move="${esc(key)}" aria-label="分配包裹到船只" ${fixed||frozen?'disabled':''}>${task.plan.result.ships.map((_,i)=>`<option value="${i}" ${i===ship?'selected':''}>船 ${i+1}</option>`).join('')}</select>`;first.append(controls);}
 }
 if(!host.dataset.cargoBound){host.dataset.cargoBound='1';host.addEventListener('click',e=>{const b=e.target.closest('[data-cargo-action]');if(b)void client.action({action:b.dataset.cargoAction,ship:Number(b.dataset.ship),id:b.dataset.id}).catch(e=>alert(e.message));});host.addEventListener('change',e=>{const key=e.target.dataset.cargoMove;if(key)void client.action({action:'move',id:key,ship:Number(e.target.value)}).catch(e=>alert(e.message));});}
}
