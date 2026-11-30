const $=id=>document.getElementById(id);
const view=$('skillRemapView'),role=$('skillRole'),status=$('skillStatus'),read=$('skillRead');
const fields=[['intelligence','智力',165],['perception','感知',167],['charisma','魅力',164],['willpower','意志',168],['memory','记忆',166]];
const index=new Map(fields.map(([, ,id],i)=>[id,i]));
const format=new Intl.NumberFormat('zh-CN');
let data=null,loadingRoles=false,refreshing=false;
const readAll=$('skillReadAll'),progress=$('skillRefreshStatus'),clone=$('skillClone');
const memory=new Map();
const cacheKey=id=>'eve-skill-snapshot-v1:'+id;
const prefsKey=id=>'eve-skill-prefs-v1:'+id;
function readSaved(key){
 try{return JSON.parse(localStorage.getItem(key));}catch{return null;}
}
function saveLocal(key,value){
 try{localStorage.setItem(key,JSON.stringify(value));return true;}catch{return false;}
}
function savePreferences(){
 if(!role.value)return;
 saveLocal(prefsKey(role.value),{clone:clone.value});
}
const portraits=$('skillPortraits');
const groupsKey='eve-skill-portrait-groups-v1';
const savedGroups=readSaved(groupsKey)??{};
let groups=savedGroups.groups??[];
let members=savedGroups.members??{};
let connectionsForGroups=[];
const groupBar=document.createElement('div');
groupBar.className='toolbar';
portraits.before(groupBar);
const groupPicker=document.createElement('select');
groupPicker.setAttribute('aria-label','角色分组');
groupBar.append(groupPicker);
function groupButton(label,action){
 const button=document.createElement('button');
 button.type='button';
 button.className='ghost';
 button.textContent=label;
 button.onclick=action;
 groupBar.append(button);
 return button;
}
function saveGroups(){
 if(!saveLocal(groupsKey,{groups,members})) groupStatus.textContent='分组暂时无法保存到本机。';
}
function showGroups(selected='all'){
 groupPicker.replaceChildren(new Option('全部角色','all'),new Option('未分组','none'),
  ...groups.map(group=>new Option(group.name,group.id)));
 groupPicker.value=selected;
 showPortraits(connectionsForGroups);
}
const groupName=document.createElement('input');
 groupName.placeholder='分组名称';
 groupName.setAttribute('aria-label','分组名称');
 groupBar.append(groupName);
function askGroupName(current=''){
 const name=groupName.value.trim();
 if(!name){groupName.focus();return '';}
 if(groups.some(group=>group.name===name&&group.name!==current)){
  groupStatus.textContent='已有同名分组。';
  return '';
 }
 groupName.value='';
 groupStatus.textContent='';
 return name;
}
groupButton('新建分组',()=>{
 const name=askGroupName();
 if(!name)return;
 const id=crypto.randomUUID();
 groups.push({id,name});
 saveGroups();
 showGroups(id);
});
const renameGroup=groupButton('重命名',()=>{
 const group=groups.find(item=>item.id===groupPicker.value);
 if(!group)return;
 const name=askGroupName(group.name);
 if(!name)return;
 group.name=name;
 saveGroups();
 showGroups(group.id);
});
const deleteGroup=groupButton('删除分组',()=>{
 const id=groupPicker.value;
 if(!window.confirm('删除分组后，组内角色会移到未分组。确定删除？'))return;
 groups=groups.filter(group=>group.id!==id);
 members=Object.fromEntries(Object.entries(members).filter(([,group])=>group!==id));
 saveGroups();
 showGroups();
});
const groupStatus=document.createElement('span');
groupStatus.className='muted';
groupStatus.setAttribute('role','status');
groupBar.append(groupStatus);
const movePicker=document.createElement('select');
movePicker.setAttribute('aria-label','移动当前角色到分组');
groupBar.append(movePicker);
movePicker.onchange=()=>{
 if(!role.value||!movePicker.value)return;
 if(movePicker.value==='none')delete members[role.value];
 else members[role.value]=movePicker.value;
 saveGroups();
 showPortraits(connectionsForGroups);
};
groupPicker.onchange=()=>showPortraits(connectionsForGroups);
groupPicker.replaceChildren(new Option('全部角色','all'),new Option('未分组','none'),
 ...groups.map(group=>new Option(group.name,group.id)));
function syncPortraits(){
 const editable=groups.some(group=>group.id===groupPicker.value);
 renameGroup.hidden=deleteGroup.hidden=!editable;
 const currentGroup=members[role.value];
 movePicker.replaceChildren(new Option('移动当前角色…',''),new Option('未分组','none'),
  ...groups.map(group=>new Option(group.name,group.id)));
 movePicker.options[0].textContent=currentGroup ? '移动当前角色 · ' + (groups.find(group=>group.id===currentGroup)?.name ?? '未分组') : '移动当前角色…';
 movePicker.disabled=!role.value||role.disabled;
 for(const card of portraits.children){
  card.setAttribute('aria-pressed',String(card.dataset.role===role.value));
  card.disabled=role.disabled;
 }
}
const orderKey='eve-skill-portrait-order';
let dragged=null;
portraits.addEventListener('dragstart',event=>{
 dragged=event.target.closest('.skill-portrait');
 if(!dragged)return;
 event.dataTransfer.setData('text/plain',dragged.dataset.role);
 event.dataTransfer.effectAllowed='move';
});
portraits.addEventListener('dragend',()=>{dragged=null;});
portraits.addEventListener('dragover',event=>{
 if(dragged&&event.target.closest('.skill-portrait')){
  event.preventDefault();
  event.dataTransfer.dropEffect='move';
 }
});
portraits.addEventListener('drop',event=>{
 const target=event.target.closest('.skill-portrait');
 if(!dragged||!target)return;
 event.preventDefault();
 if(dragged!==target){
  const cards=[...portraits.children];
  if(cards.indexOf(dragged)<cards.indexOf(target))target.after(dragged);
  else target.before(dragged);
  const visible=[...portraits.children].map(card=>card.dataset.role);
  const visibleIds=new Set(visible);
  const order=[...allPortraitIds];
  saveLocal(orderKey,order.map(id=>visibleIds.has(id)?visible.shift():id));
 }
 dragged=null;
});
let allPortraitIds=[];
function showPortraits(connections){
 connectionsForGroups=connections;
 let saved=[];
 try{const value=JSON.parse(localStorage.getItem(orderKey));if(Array.isArray(value))saved=value;}catch{}
 const rank=new Map(saved.map((id,i)=>[id,i]));
 connections=[...connections].sort((a,b)=>(rank.get(a.id)??Infinity)-(rank.get(b.id)??Infinity));
 allPortraitIds=connections.map(connection=>connection.id);
 const filter=groupPicker.value;
 const visible=connections.filter(connection=>filter==='all' || (members[connection.id]??'none')===filter);
 portraits.replaceChildren(...visible.map(c=>{
  const card=document.createElement('button');card.type='button';card.className='ghost skill-portrait';card.dataset.role=c.id;card.draggable=true;card.title=c.name+" · 拖动调整顺序";
  const img=document.createElement('img');img.alt='';img.loading='lazy';img.draggable=false;
  img.src='https://images.evetech.net/characters/'+encodeURIComponent(c.characterId)+'/portrait?size=64';
  img.addEventListener('error',()=>{img.src='/assets/app-icon.png';},{once:true});
  const name=document.createElement('span');name.textContent=c.name;
  card.append(img,name);
  card.onclick=()=>{if(role.value===c.id)return;role.value=c.id;role.onchange();syncPortraits();};
  return card;
 }));
 if(!visible.length)portraits.textContent='此分组暂无角色。';
 syncPortraits();
}
function optimum(evaluate){
 let best=null,time=Infinity;
 function visit(values,left){
  if(values.length===5){
   if(left)return;
   const minutes=evaluate(values);
   if(minutes<time){best=values;time=minutes;}
   return;
  }
  for(let points=0;points<=Math.min(10,left);points++)visit([...values,17+points],left-points);
 }
 visit([],14);
 return {best,time};
}
function duration(minutes){
 const n=Math.ceil(minutes);
 return Math.floor(n/1440)+' 天 '+Math.floor(n%1440/60)+' 小时 '+n%60+' 分钟';
}
function calculate(){
 if(!data)return;
 const bonuses=fields.map(([key])=>data.implantBonuses?.[key]);
 const current=fields.map(([key])=>Number(data.attributes[key]));
 const result=$('skillResult');
 const wanted=data.rows.filter(r=>r.remaining!==0);
 const table=$('skillAttributes');
 for(const tr of table.rows){tr.cells[3].textContent=tr.cells[4].textContent='—';}
 if(!wanted.length){result.textContent='当前队列没有剩余训练项目。';return;}
 if(wanted.some(r=>r.remaining===null||!index.has(r.primary)||!index.has(r.secondary))||current.some(n=>!Number.isFinite(n)||n<=0)){
  result.textContent='队列缺少技能点或属性数据，暂时无法准确计算。';return;
 }
 if(bonuses.some(n=>!Number.isFinite(n))){
  result.textContent=data.implantError??'这份旧缓存缺少脑插数据，请重新读取技能队列。';return;
 }
 const rate=Number($('skillClone').value);
 const evaluate=attrs=>wanted.reduce((total,r)=>total+r.remaining/(rate*(attrs[index.get(r.primary)]+attrs[index.get(r.secondary)]/2)),0);
 const baseline=evaluate(current),solution=optimum(base=>evaluate(base.map((n,i)=>n+bonuses[i])));
 for(const [i,tr] of [...table.rows].entries()){
  tr.cells[3].textContent=solution.best[i];
  tr.cells[4].textContent=solution.best[i]+bonuses[i];
 }
 const saved=baseline-solution.time;
 result.textContent='当前属性预计 '+duration(baseline)+' · 最优重映射预计 '+duration(solution.time)+(saved>0?' · 预计节省 '+duration(saved):' · 保持现有属性更合适');
}
function show(){
 const table=$('skillAttributes');table.replaceChildren();
 for(const [key,name] of fields){
  const tr=table.insertRow();
  tr.insertCell().textContent=name;
  tr.insertCell().textContent=data.attributes[key]??'—';
  const boost=data.implantBonuses?.[key];
  tr.insertCell().textContent=Number.isFinite(boost)?(boost>0?'+':'')+boost:'—';
  tr.insertCell();tr.insertCell();
 }
 const body=$('skillQueueRows');body.replaceChildren();
 for(const row of data.rows){
  const tr=body.insertRow();
  for(const value of [row.name,row.level,row.remaining===null?'—':format.format(row.remaining)])tr.insertCell().textContent=value??'—';
 }
 calculate();
}
async function request(url){
 const response=await fetch(url),body=await response.json();
 if(!response.ok)throw Error(body.error||'读取失败');
 return body;
}
function reset(){data=null;$('skillAttributes').replaceChildren();$('skillQueueRows').replaceChildren();$('skillResult').textContent='';}
function showCached(){
 reset();
 clone.value=readSaved(prefsKey(role.value))?.clone==='0.5'?'0.5':'1';
 const saved=memory.get(role.value)||readSaved(cacheKey(role.value));
 if(!saved?.data||!Array.isArray(saved.data.rows)){
  status.textContent=role.value?'此角色还没有技能缓存。':'请先在 ESI 授权管理添加角色。';return;
 }
 data=saved.data;show();
 const bonus=data.attributes.bonus_remaps;
 const next=Date.parse(data.attributes.accrued_remap_cooldown_date);
 status.textContent='缓存读取时间 '+new Date(saved.at).toLocaleString('zh-CN',{timeZone:'Asia/Taipei',hour12:false})+' · '+data.rows.length+' 条队列记录'+(Number.isInteger(bonus)?' · 奖励重映射 '+bonus+' 次':'')+(Number.isFinite(next)?' · 定时重映射 '+(next>Date.now()?'可用时间 '+new Date(next).toLocaleString('zh-CN',{timeZone:'Asia/Taipei'}):'已可用'):'')+'。属性调整请在游戏中完成。';
}
async function refresh(options){
 if(refreshing||!options.length)return;
 refreshing=true;read.disabled=readAll.disabled=true;
 const errors=[];
 let done=0,storageFailed=false;
 try{
  for(const option of options){
   progress.textContent='正在读取 '+option.text+'（'+(done+errors.length+1)+' / '+options.length+'）';
   try{
    const data=await request('/api/skill-remap?id='+encodeURIComponent(option.value));
    const saved={data,at:Date.now()};
    memory.set(option.value,saved);
    if(!saveLocal(cacheKey(option.value),saved))storageFailed=true;
    done++;
    if(role.value===option.value)showCached();
   }catch(error){errors.push(option.text+'：'+error.message);}
  }
  progress.textContent='已读取 '+done+' / '+options.length+' 个角色'+(errors.length?' · '+errors.join('；'):'')+(storageFailed?' · 部分缓存无法写入，重启后需重新读取':'');
 }finally{refreshing=false;read.disabled=readAll.disabled=!role.value;}
}
read.onclick=()=>void refresh([...role.selectedOptions]);
readAll.onclick=()=>void refresh([...role.options]);
role.onchange=showCached;
clone.onchange=()=>{savePreferences();calculate();};
async function update(){
 const active=location.hash==='#characters';
 view.style.display=active?'block':'';
 if(!active||loadingRoles||role.options.length)return;
 loadingRoles=true;read.disabled=readAll.disabled=true;
 try{
  const list=await request('/api/connections');
  role.replaceChildren(...list.connections.map(c=>new Option(c.name,c.id)));
  if(list.active)role.value=list.active;
  showPortraits(list.connections);
  showCached();
 }catch(error){status.textContent=error.message;}
 finally{loadingRoles=false;read.disabled=readAll.disabled=!role.value;}
}
addEventListener('hashchange',update);
void update();
