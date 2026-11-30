import {vol,esiVol} from './volume.mjs';
// 运输总览：只使用 ESI / 导入 / 本地档案数据，不显示任何虚构数字。
import {aggregateRoutes} from './routes.mjs';
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>Number(n||0).toLocaleString('zh-CN',{maximumFractionDigits:0});
const short=n=>{n=Number(n)||0;const a=Math.abs(n);return a>=1e9?(n/1e9).toFixed(2).replace(/\.?0+$/,'')+'b':a>=1e6?(n/1e6).toFixed(0)+'m':a>=1e3?(n/1e3).toFixed(0)+'k':String(Math.round(n));};
const bj=v=>new Date(v).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).replaceAll('/','-');
const portrait=id=>`https://images.evetech.net/characters/${encodeURIComponent(id)}/portrait?size=64`;
const icons={
 doc:'<svg viewBox="0 0 24 24"><path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z"/><path d="M14 3.5v5h5M9 13h6M9 16.5h4"/></svg>',
 coins:'<svg viewBox="0 0 24 24"><ellipse cx="12" cy="6" rx="7" ry="2.8"/><path d="M5 6v6c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8V6M5 12v6c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8v-6"/></svg>',
 box:'<svg viewBox="0 0 24 24"><path d="M12 3.5 4 7.5v9l8 4 8-4v-9z"/><path d="m4 7.5 8 4 8-4M12 11.5v9"/></svg>',
 shield:'<svg viewBox="0 0 24 24"><path d="M12 3.5 5 6.5v5c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9v-5z"/><path d="M12 9v4M12 16h.01"/></svg>'};
let fuel=null,plex=null,last=null,personal=null,online=null,session=null,days=30,personalAt=0;
const availability={public:['green','公开'],corporation:['','军团'],personal:['','指定'],alliance:['','联盟']};

function deltas(d,totals){
 // 与上一次“合同内容发生变化”的 ESI 同步比较；示例 / 导入数据不记录
 if(!d.esiMode)return {note:d.contracts.length?'示例或导入数据':'尚无数据'};
 const key='eve-courier-dash:'+d.owner+':'+d.source;let rec=null;try{rec=JSON.parse(localStorage.getItem(key));}catch{}
 const sig=JSON.stringify(totals);
 if(!rec||rec.sig!==sig){rec={sig,at:Date.now(),cur:totals,prev:rec?.cur||null};try{localStorage.setItem(key,JSON.stringify(rec));}catch{}}
 return {prev:rec.prev,note:rec.prev?'相比上次同步':'首次同步，暂无对比'};
}
function deltaChip(cur,prev){if(!prev)return '';if(!Number(prev))return '';const p=(cur-prev)/prev*100;if(Math.abs(p)<.05)return '<span class="delta flat">0%</span>';return `<span class="delta ${p<0?'down':''}">${p>0?'+':''}${p.toFixed(Math.abs(p)<10?1:0)}%</span>`;}
function kpis(d){
 const pool=d.pool,t={count:pool.length,reward:pool.reduce((n,c)=>n+c.reward,0),volume:pool.reduce((n,c)=>n+c.volume,0),collateral:pool.reduce((n,c)=>n+c.collateral,0)};
 const {prev,note}=deltas(d,t);
 const card=(icon,label,value,unit,key,sub)=>`<div class="card kpi"><div class="kpi-icon">${icons[icon]}</div><div class="kpi-body"><div class="kpi-label">${label}</div><div class="kpi-value"><b>${value}</b>${unit?`<span class="unit">${unit}</span>`:''}${deltaChip(t[key],prev?.[key])}</div><div class="kpi-sub">${sub}</div></div></div>`;
 $('dashKpis').innerHTML=card('doc','可用合同数量',fmt(t.count),'','count',note)+card('coins','潜在总奖励',short(t.reward),'ISK','reward',t.volume?`可选合同总奖励 · 平均 ${fmt(t.reward/t.volume)} ISK / m³`:'可选合同总奖励')+card('box','总运输体积',vol(t.volume),'m³','volume',`可选合同总体积 · 约 ${(t.volume/350703).toFixed(1)} 航 Nomad`)+card('shield','总押金',short(t.collateral),'ISK','collateral',t.volume?`可选合同总押金 · 平均 ${fmt(t.collateral/t.volume)} ISK / m³`:'可选合同总押金');
}
function routes(d){
 const list=aggregateRoutes(d.pool,'system').routes.sort((a,b)=>b.reward-a.reward).slice(0,5);
 $('dashRoutes').innerHTML=list.length?list.map((r,i)=>`<tr class="row-link" data-route-ids="${esc(JSON.stringify(r.ids))}" title="按此路线装箱"><td class="rank">${i+1}</td><td><span class="route-dot c${i}"></span>${esc(r.pickup)}</td><td>${esc(r.dropoff)}</td><td class="r">${r.count}</td><td class="r">${short(r.reward)}</td><td class="r">${vol(r.volume)}</td><td class="r">${fmt(r.rate)}</td><td class="chev">›</td></tr>`).join(''):'<tr><td colspan="8" class="empty">暂无可用合同 · 点击右上角“立即同步 ESI”</td></tr>';
}
function latest(d){
 const list=[...d.pool].filter(c=>c.date_issued).sort((a,b)=>Date.parse(b.date_issued)-Date.parse(a.date_issued)).slice(0,3);
 $('dashLatest').innerHTML=list.length?list.map(c=>{const [k,t]=availability[c.availability]||['gray','导入'];return `<tr><td>${esc(c.id)}</td><td>${esc(c.system||c.origin)}</td><td class="arrow">→</td><td>${esc(c.destinationSystem||c.destination)}</td><td class="r">${vol(esiVol(c))}</td><td class="r">${d.money(c.reward)}</td><td><span class="badge ${k}">${t}</span></td><td>${esc(bj(c.date_issued))}</td></tr>`;}).join(''):'<tr><td colspan="8" class="empty">暂无带发布时间的可用合同</td></tr>';
}
function left(ms){const m=Math.max(0,Math.floor(ms/60000)),dd=Math.floor(m/1440),h=Math.floor(m%1440/60),mm=m%60;return dd?`${dd}天 ${h}小时`:`${h}小时 ${mm}分`;}
function expiring(d){
 const now=Date.now(),own=d.contracts.filter(c=>c.category==='accepted'&&c.status==='in_progress'),list=[...new Map([...own,...d.pool].map(c=>[c.id,c])).values()].filter(c=>c.deadline&&Date.parse(c.deadline)>now).sort((a,b)=>Date.parse(a.deadline)-Date.parse(b.deadline));
 const soon=list.filter(c=>Date.parse(c.deadline)-now<86400000).length;$('bellCount').hidden=!soon;$('bellCount').textContent=soon>99?'99+':soon;
 $('dashExpiring').innerHTML=list.length?list.slice(0,3).map(c=>{const ms=Date.parse(c.deadline)-now;return `<tr><td>${esc(c.id)}${c.status==='in_progress'?'<small>运输中 · 交付截止</small>':''}</td><td>${esc(c.destinationSystem||c.destination)}</td><td><span class="time-left ${ms<6*3600000?'hot':ms<86400000?'warm':'ok'}">${left(ms)}</span></td><td class="r">${d.money(c.reward)}</td></tr>`;}).join(''):'<tr><td colspan="4" class="empty">没有即将到期的合同</td></tr>';
}
function wallet(){
 const host=$('dashWallet');if(!host)return;const w=window.courierWallet;
 if(!w){host.innerHTML='<p class="empty-note">正在读取…</p>';return;}
 if(!w.session?.character){host.innerHTML='<p class="empty-note">登录 EVE 后显示本人 ISK 余额<br><a href="/#esi">前往登录 →</a></p>';return;}
 if(!w.wallet?.granted){host.innerHTML=`<p class="empty-note">${w.wallet?.error?esc(w.wallet.error):'尚未授权读取钱包余额'}<br><button type="button" class="ghost sm" data-wallet-login>授权钱包余额</button></p><p class="muted">需在 EVE 开发者应用中启用 esi-wallet.read_character_wallet.v1，授权后重新登录一次。</p>`;return;}
 const b=Number(w.wallet.balance);
 host.innerHTML=`<div class="wallet-big">${short(b)} <small>ISK</small></div><div class="wallet-full">${b.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})} ISK</div><div class="wallet-meta"><img class="avatar" src="${portrait(w.session.character.id)}" alt=""><div><b>${esc(w.session.character.name)}</b><small>ESI 数据 ${esc(bj(w.wallet.fetchedAt))} · 缓存到期后自动更新</small></div></div>`;
}
function esi(){
 const rows=(online?.members||[]).slice().sort((a,b)=>(b.online===true)-(a.online===true)).slice(0,3);
 const ago=t=>{const m=Math.max(0,Math.round((Date.now()-Date.parse(t))/60000));return m<60?`${m} 分钟前`:`${Math.floor(m/60)} 小时前`;};
 if(rows.length){$('dashEsi').innerHTML=rows.map(c=>`<div class="esi-row"><img class="avatar" src="${portrait(c.id)}" alt=""><div><b>${esc(c.name)}</b><small><span class="${c.online===true?'on':'off'}">● ${c.online===true?'在线':c.online===false?'离线':'未知'}</span> · 同步 ${ago(c.checkedAt)}</small><small>角色 ID: ${esc(c.id)}</small></div><a class="kebab" href="/#esi" aria-label="管理">⋮</a></div>`).join('');return;}
 if(session?.character){const c=session.character;$('dashEsi').innerHTML=`<div class="esi-row"><img class="avatar" src="${portrait(c.id)}" alt=""><div><b>${esc(c.name)}</b><small><span class="on">● ESI 已连接</span>${last?.fetchedAt?' · 同步 '+ago(last.fetchedAt):''}</small><small>角色 ID: ${esc(c.id)}</small></div><a class="kebab" href="/#esi" aria-label="管理">⋮</a></div><p class="muted">在线状态需角色授权 esi-location.read_online.v1 并同意分享。</p>`;return;}
 $('dashEsi').innerHTML=`<p class="empty-note">${session&&!session.configured?'SSO 尚未配置':'尚未登录 EVE Online'}<br><a href="/#esi">前往登录 →</a></p>`;
}
// 本月收入 / 本月运输：来自本人运输档案（已完成合同，按 ESI 完成日期、北京时间），不含虚拟包裹
function fuelCard(card,icon,m,ym,prev,reward){
 const label=`本月燃料 · 净收入 <small>${m} 月 · 氢同位素</small>`;
 if(!fuel)return card(icon,label,'<b>—</b>','','正在读取公司钱包…');
 if(fuel.loadError)return card(icon,label,'<b>—</b>','',esc(fuel.loadError));
 if(!fuel.granted)return card(icon,label,'<b>—</b>','','尚未授权公司钱包 · <button type="button" class="ghost sm" data-corp-wallet-login>前往授权管理</button>');
 const cur=fuel.months?.[ym]||{isk:0,quantity:0},last=fuel.months?.[prev]||{isk:0},net=reward-cur.isk;
 const sub=fuel.error?'':`${fmt(cur.quantity)} 单位 · ${esc(fuel.corporation||'')} · 上月 ${short(last.isk)} ISK`;
 return card(icon,label,`<b>${short(cur.isk)}</b><span class="unit">ISK</span><b class="sep ${net<0?'neg':'net'}">${short(net)}</b>`,'ISK 净收入',sub);
}
function plexCard(card,icon,m,ym,prev,reward){
 const label=`本月 PLEX（月卡） <small>${m} 月 · 个人 ISK · 全部已授权角色</small>`,add='<button type="button" class="ghost sm" data-plex-login>管理钱包授权</button>';
 if(!plex)return card(icon,label,'<b>—</b>','','正在读取个人钱包流水…');
 if(plex.loadError)return card(icon,label,'<b>—</b>','',esc(plex.loadError));
 if(!plex.granted)return card(icon,label,'<b>—</b>','',`还没有角色授权个人钱包 · ${add}`);
 const cur=plex.months?.[ym]||{isk:0,quantity:0,count:0},last=plex.months?.[prev]||{isk:0},fuelIsk=fuel?.months?.[ym]?.isk||0,left=reward-fuelIsk-cur.isk;
 const sub=(plex.error?`<span class="warn-text">${esc(plex.error)}</span><br>`:'')+`${fmt(cur.quantity)} PLEX · ${cur.count} 笔 · 上月 ${short(last.isk)} ISK · 扣燃料与 PLEX 后结余 <b class="${left<0?'neg':'net'}">${short(left)}</b>`;
 return card(icon,label,`<b>${short(cur.isk)}</b>`,'ISK',sub);
}
async function loadPlex(){if(!session?.userId&&!session?.character)return;try{const r=await fetch('/api/expenses'),b=await r.json();plex=r.ok?b:{loadError:r.status===404?'本机服务是旧版本，请重启服务后刷新':b.error||'个人钱包流水读取失败'};}catch(e){plex={loadError:e.message};}month();}
async function loadFuel(){if(!session?.userId&&!session?.character)return;try{const r=await fetch('/api/fuel'),b=await r.json();fuel=r.ok?b:{loadError:r.status===404?'本机服务是旧版本，请重启服务后刷新':b.error||'公司钱包读取失败'};}catch(e){fuel={loadError:e.message};}month();}
document.addEventListener('click',e=>{if(e.target.closest('[data-corp-wallet-login]'))location.href='/#esi';});
// 授权其他角色的个人钱包：保持当前角色登录，并沿用本账号已有的权限范围
document.addEventListener('click',e=>{if(e.target.closest('[data-plex-login]'))location.href='/#esi';});
function month(){
 const host=$('dashMonth');if(!host)return;
 const cal='<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',ship='<svg viewBox="0 0 24 24"><path d="M3 15h18l-2.5 4.5h-13z"/><path d="M6 15V8h8l3 3v4M10 8V5h3"/></svg>';
 const card=(icon,label,value,unit,sub)=>`<div class="card kpi"><div class="kpi-icon">${icon}</div><div class="kpi-body"><div class="kpi-label">${label}</div><div class="kpi-value">${value}${unit?`<span class="unit">${unit}</span>`:''}</div><div class="kpi-sub">${sub}</div></div></div>`;
 const gem='<svg viewBox="0 0 24 24"><path d="M6 4h12l3 5-9 11L3 9z"/><path d="M3 9h18M9 4l3 16 3-16"/></svg>',tank='<svg viewBox="0 0 24 24"><path d="M7 4h7l3 3v13H7z"/><path d="M10 9h4M10 13h4"/></svg>';
 if(!session?.character||!personal?.summary){const note=session?.character?'正在读取个人运输档案…':'登录后显示本人本月数据';host.innerHTML=card(cal,'本月收入','<b>—</b>','',note)+card(tank,'本月燃料 · 净收入','<b>—</b>','',note)+card(gem,'本月 PLEX（月卡）','<b>—</b>','',note)+card(ship,'本月运输体积 · 包裹','<b>—</b>','',note);return;}
 const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}),[y,m]=today.split('-').map(Number),ym=today.slice(0,7),prev=m===1?`${y-1}-12`:`${y}-${String(m-1).padStart(2,'0')}`;
 const sum=key=>personal.summary.daily.filter(d=>d.date.startsWith(key)).reduce((t,d)=>({reward:t.reward+(d.reward||0),volume:t.volume+(d.volume||0),completed:t.completed+(d.completed||0),accepted:t.accepted+(d.accepted||0)}),{reward:0,volume:0,completed:0,accepted:0});
 const cur=sum(ym),last=sum(prev);
 host.innerHTML=card(cal,`本月收入 <small>${m} 月</small>`,`<b>${short(cur.reward)}</b>`,'ISK',`已完成 ${cur.completed} 份快递 · 上月 ${short(last.reward)} ISK`)
  +fuelCard(card,tank,m,ym,prev,cur.reward)
  +plexCard(card,gem,m,ym,prev,cur.reward)
  +card(ship,`本月运输体积 · 包裹 <small>${m} 月</small>`,`<b>${vol(cur.volume)}</b><span class="unit">m³</span><b class="sep">${cur.completed}</b>`,'份',`本月接单 ${cur.accepted} 份 · 上月 ${vol(last.volume)} m³ / ${last.completed} 份`);
}
function trend(){
 const host=$('dashTrend');
 if(!personal?.summary){host.innerHTML=`<p class="empty-note">${session?.character?'正在读取个人运输档案…':'登录后显示本人每日完成奖励（北京时间）'}</p>`;return;}
 const map=new Map(personal.summary.daily.map(x=>[x.date,x])),out=[];
 for(let i=days-1;i>=0;i--){const date=new Date(Date.now()-i*86400000).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});const x=map.get(date);out.push({date,reward:x?.reward||0,count:x?.completed||0});}
 const W=520,H=190,L=34,B=22,T=8,iw=W-L-6,ih=H-B-T,maxR=Math.max(...out.map(o=>o.reward),1),maxC=Math.max(...out.map(o=>o.count),1);
 const nice=v=>{const p=10**Math.floor(Math.log10(v)),n=v/p;return (n<=1?1:n<=2?2:n<=5?5:10)*p;},top=nice(maxR),step=iw/out.length,bw=Math.max(2,step*.62);
 let g='';for(let k=0;k<=4;k++){const y=T+ih-ih*k/4;g+=`<line class="grid-line" x1="${L}" x2="${W-6}" y1="${y}" y2="${y}"/><text class="axis" x="${L-6}" y="${y+3}" text-anchor="end">${short(top*k/4)}</text>`;}
 const bars=out.map((o,i)=>{const h=ih*o.reward/top,x=L+i*step+(step-bw)/2;return `<rect class="bar" x="${x.toFixed(1)}" y="${(T+ih-h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5"><title>${o.date} · 奖励 ${fmt(o.reward)} ISK · 完成 ${o.count} 份</title></rect>`;}).join('');
 const pts=out.map((o,i)=>[L+i*step+step/2,T+ih-ih*.85*o.count/maxC]);
 const line=`<polyline class="line" points="${pts.map(p=>p.map(v=>v.toFixed(1)).join(',')).join(' ')}"/>`+(days<=30?pts.map(p=>`<circle class="pt" cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="2"/>`).join(''):'');
 const every=Math.ceil(out.length/6),labels=out.map((o,i)=>i%every===0||i===out.length-1?`<text class="axis" x="${(L+i*step+step/2).toFixed(1)}" y="${H-6}" text-anchor="middle">${o.date.slice(5)}</text>`:'').join('');
 const total=out.reduce((n,o)=>n+o.reward,0),count=out.reduce((n,o)=>n+o.count,0);
 host.innerHTML=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="近 ${days} 天完成奖励 ${fmt(total)} ISK，完成 ${count} 份">${g}${bars}${line}${labels}</svg>`;
}
async function loadPersonal(force=false){if(!session?.character||(!force&&Date.now()-personalAt<60000))return;personalAt=Date.now();try{const r=await fetch('/api/personal'),b=await r.json();if(r.ok)personal=b;}catch{}trend();month();void loadFuel();void loadPlex();}
function sync(d){const el=$('syncState');if(!el)return;el.classList.toggle('stale',!d.fetchedAt);$('syncText').textContent=d.fetchedAt?`${bj(d.fetchedAt)} · 数据已同步`:d.contracts.length?'示例 / 导入数据':'尚未同步';}
function paint(d){last=d;if(!$('dashKpis'))return;kpis(d);routes(d);latest(d);expiring(d);sync(d);esi();void loadPersonal();}
document.addEventListener('courier:render',e=>paint(e.detail));if(window.courierState)paint(window.courierState);
document.addEventListener('courier:online',e=>{online=e.detail;esi();});
$('dashRoutes').onclick=e=>{const row=e.target.closest('[data-route-ids]');if(row)document.dispatchEvent(new CustomEvent('courier:use-route',{detail:{ids:JSON.parse(row.dataset.routeIds)}}));};
$('trendTabs').onclick=e=>{const b=e.target.closest('button[data-days]');if(!b)return;days=Number(b.dataset.days);for(const x of $('trendTabs').children)x.classList.toggle('on',x===b);trend();};
setInterval(()=>{if(last&&!document.hidden){expiring(last);}},60000);
fetch('/api/session').then(r=>r.json()).then(s=>{session=s;esi();trend();month();void loadPersonal(true);}).catch(()=>{trend();});
document.addEventListener('courier:wallet',wallet);wallet();
document.addEventListener('click',e=>{if(e.target.closest('[data-wallet-login]'))window.courierWalletLogin?.();});
