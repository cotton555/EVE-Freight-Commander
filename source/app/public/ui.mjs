function navigation(){const target=location.pathname==='/me'?'/me':location.hash==='#ship-planner'?'/#ship-planner':'/';for(const a of document.querySelectorAll('.top-tabs a')){const active=a.getAttribute('href')===target;a.classList.toggle('active',active);if(active)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');}}
addEventListener('hashchange',navigation);navigation();
document.addEventListener('click',async e=>{
 const button=e.target.closest('button[data-plan-copy-ids]');if(!button)return;
 const section=button.closest('.unassigned-section,.fship'),message=section?.querySelector('.plan-copy-message');
 try{const ids=JSON.parse(button.dataset.planCopyIds);if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'))throw Error('invalid');if(!ids.length){if(message)message.textContent='此清单没有合同编号。';return;}const text=ids.join('\n');
 try{await navigator.clipboard.writeText(text);if(message)message.textContent=`已复制 ${ids.length} 个合同编号（每行一个）`;}catch{
 let area=section.querySelector('.copy-fallback');if(!area){area=document.createElement('textarea');area.className='copy-fallback';area.readOnly=true;area.setAttribute('aria-label','待复制合同编号');section.append(area);}area.value=text;area.focus();area.select();if(message)message.textContent='浏览器未允许复制，请在下面已选中的清单按 Ctrl+C。';
 }
 }catch{if(message)message.textContent='清单格式异常，请重新生成方案。';}
});

// 导出本船分货 JSON：单个取货站直接下载；多个取货站先让用户选择，每次导出一个站。
// 分货清单走剪贴板：点一下复制，切到 EVE - Auto 会自动载入（也可以点「粘贴清单」）。
// 一艘船有多个取货站时一次复制全部，EVE - Auto 会把每个取货站列成一个船位选项。
document.addEventListener('click',async e=>{
 const button=e.target.closest('button[data-dispatch-export]');if(!button)return;
 const section=button.closest('.fship, .dispatch-all'),message=section?.querySelector('.plan-copy-message');
 let stations;try{stations=JSON.parse(button.dataset.dispatchExport);}catch{if(message)message.textContent='分货数据异常，请重新生成方案。';return;}
 const text=JSON.stringify(stations.length===1?stations[0]:stations);
 const count=stations.reduce((n,s)=>n+s.packages.length,0),total=stations.reduce((n,s)=>n+s.packages.reduce((m,p)=>m+p.volume,0),0);
 const ships=new Set(stations.map(s=>s.ship)).size;
 const summary=`${ships>1?ships+' 艘船 · ':''}${count} 件 · ${Number(total.toFixed(2)).toLocaleString('en-US')} m³${ships===1&&stations.length>1?' · '+stations.length+' 个取货站':''}`;
 try{await navigator.clipboard.writeText(text);if(message)message.textContent=`已复制分货清单：${summary}。切到 EVE - Auto 会自动载入。`;}
 catch{let area=section.querySelector('.copy-fallback');if(!area){area=document.createElement('textarea');area.className='copy-fallback';area.readOnly=true;area.setAttribute('aria-label','分货清单');section.append(area);}area.value=text;area.focus();area.select();if(message)message.textContent='浏览器未允许复制，请在下面已选中的内容上按 Ctrl+C。';}
});
