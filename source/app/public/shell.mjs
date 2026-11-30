// 页面外壳：左侧导航视图切换、侧栏角色卡与钱包余额、顶部搜索与快捷按钮。不包含业务逻辑。
const $=id=>document.getElementById(id);
const cargoNav=document.createElement('a');cargoNav.href='/virtual-cargo';cargoNav.dataset.nav='cargo';cargoNav.innerHTML='<svg viewBox="0 0 24 24"><path d="m12 3-8 4v10l8 4 8-4V7zM4 7l8 4 8-4M12 11v10"/></svg><span>虚拟包裹<small>Virtual Cargo</small></span>';document.querySelector('.side-nav [data-nav="me"]')?.after(cargoNav);
const views=['dashboard','routes','planner','characters','local-check','customers','contracts','fleet','esi','settings'];
const legacy={'#ship-planner':'fleet','#remaining-fleet':'fleet','#remaining':'fleet'};
const portrait=id=>`https://images.evetech.net/characters/${encodeURIComponent(id)}/portrait?size=64`;
export const shortIsk=n=>{n=Number(n)||0;const a=Math.abs(n);return a>=1e12?(n/1e12).toFixed(2)+'t':a>=1e9?(n/1e9).toFixed(2)+'b':a>=1e6?(n/1e6).toFixed(2)+'m':Math.round(n).toLocaleString('zh-CN');};
function currentView(){if(location.pathname==='/virtual-cargo')return 'cargo';if(location.pathname==='/me')return 'me';const h=location.hash;if(legacy[h])return legacy[h];const v=h.replace('#','');return views.includes(v)?v:'dashboard';}
function placeNotice(view){const n=$('notice');if(!n)return;const host=document.querySelector(`.view[data-view="${view}"]`);const head=host?.querySelector('.page-head');if(head)head.after(n);else if(host)host.prepend(n);}
function apply(){const view=currentView();document.body.dataset.view=view;for(const a of document.querySelectorAll('.side-nav a')){const on=a.dataset.nav===view;a.classList.toggle('active',on);on?a.setAttribute('aria-current','page'):a.removeAttribute('aria-current');}placeNotice(view);if(location.pathname!=='/me')window.scrollTo({top:0});}
const back=document.createElement('button');
back.type='button';
back.className='ghost';
back.textContent='← 返回';
back.style.cssText='position:sticky;top:8px;z-index:15;margin-bottom:12px';
document.querySelector('main').prepend(back);
const historyKey='eve-page-back-v1';
const page=()=>location.pathname+(location.hash||'');
let stack=[];
try{const saved=JSON.parse(sessionStorage.getItem(historyKey)||'[]');if(Array.isArray(saved))stack=saved.filter(url=>typeof url==='string'&&/^\/(?:#[a-z-]+|me|virtual-cargo)?$/.test(url));}catch{}
function trackPage(){
 const current=page();
 if(stack.at(-2)===current)stack.pop();
 else if(stack.at(-1)!==current)stack.push(current);
 stack=stack.slice(-40);
 try{sessionStorage.setItem(historyKey,JSON.stringify(stack));}catch{}
 back.disabled=stack.length<2&&(current==='/'||current==='/#dashboard');
}
back.onclick=()=>{
 const previous=stack.at(-2)||'/';
 stack.pop();
 try{sessionStorage.setItem(historyKey,JSON.stringify(stack));}catch{}
 location.replace(previous);
};
addEventListener('hashchange',()=>{apply();trackPage();});
addEventListener('pageshow',trackPage);
apply();trackPage();
const n=$('notice');if(n){const sync=()=>{n.hidden=!n.textContent.trim();};new MutationObserver(sync).observe(n,{childList:true,characterData:true,subtree:true});sync();}
const top=$('topSearch');if(top)top.addEventListener('keydown',e=>{if(e.key!=='Enter')return;const s=$('search');if(!s)return;s.value=top.value;s.dispatchEvent(new Event('input',{bubbles:true}));location.hash='#contracts';});
for(const [from,to] of [['topSync','sync'],['routeRefresh','sync'],['topDemo','demo']]){const b=$(from);if(b)b.onclick=()=>{$(to)?.click();};}
const bell=$('bell');if(bell)bell.onclick=()=>$('expiringCard')?.scrollIntoView({behavior:'smooth',block:'center'});

// 角色卡与钱包：/api/wallet 只读本人钱包余额（需 esi-wallet.read_character_wallet.v1）
let online=null,session=null,wallet=null;
window.courierWalletLogin=()=>{location.href='/#esi';};
function paintUser(){
 const name=$('sideName'),meta=$('sideMeta'),img=$('sideAvatar');if(!name)return;
 const character=session?.character;
 if(!character){name.textContent='未登录';meta.textContent='离线规划可用 · 点击登录';img.src='/assets/app-icon.png';return;}
 name.textContent=character.name;img.src=portrait(character.id);
 const me=online?.members?.find(m=>String(m.id)===String(character.id));
 const state=me?.online===true?'<span class="on">在线</span>':me?.online===false?'游戏离线':'ESI 已连接';
 meta.innerHTML=wallet?.granted?`${state} · <b class="isk">${shortIsk(wallet.balance)} ISK</b>`:state;
 const a=$('esiAvatar');if(a)a.src=portrait(character.id);
 const m=$('esiMeta');if(m)m.textContent=`角色 ID ${character.id} · 授权加密保存在本机，访问令牌自动刷新`+(wallet?.granted?` · 钱包 ${Number(wallet.balance).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})} ISK`:'');
}
async function loadWallet(){
 if(!session?.character){wallet=null;}else{try{const r=await fetch('/api/wallet'),b=await r.json();wallet=r.ok?b:{granted:false,error:b.error};}catch(e){wallet={granted:false,error:e.message};}}
 window.courierWallet={session,wallet};document.dispatchEvent(new CustomEvent('courier:wallet',{detail:window.courierWallet}));paintUser();
}
document.addEventListener('courier:online',e=>{online=e.detail;paintUser();});
document.addEventListener('courier:wallet-refresh',()=>void loadWallet());
fetch('/api/session').then(r=>r.json()).then(s=>{session=s;paintUser();void loadWallet();}).catch(()=>paintUser());
setInterval(()=>{if(session?.character&&wallet?.granted&&!document.hidden)void loadWallet();},300000);

if(new URLSearchParams(location.search).get('popout')==='planner')document.documentElement.classList.add('rp-popout-window');
else for(const link of document.querySelectorAll('.rp-popout'))link.addEventListener('click',()=>{
 // 弹出独立航线窗口后，主窗口离开航线管理：回到上一个非航线页面，否则回总览。
 setTimeout(()=>{
  // 先把航线管理从返回栈移除，避免“返回”又回到已弹出的航线页。
  while(stack.at(-1)==='/#planner')stack.pop();
  const target=stack.at(-1)||'/#dashboard';
  try{sessionStorage.setItem(historyKey,JSON.stringify(stack));}catch{}
  location.replace(target);
 },0);
});
