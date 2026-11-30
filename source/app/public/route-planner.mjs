const $=id=>document.getElementById(id),root=$('routePlanner');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const stamp=v=>v?new Date(v).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'尚无成功数据';
const types={system:'星系',station:'NPC 空间站',structure:'玩家建筑'},directions={up:'上行',down:'下行',backup:'备用'};
const relativeTime=new Intl.RelativeTimeFormat('zh-CN',{numeric:'auto'});
function routeUpdatedTime(value){
 const date=new Date(value);
 if(!value||!Number.isFinite(date.getTime()))return '—';
 const seconds=Math.max(0,(Date.now()-date.getTime())/1000);
 const [unit,divisor]=seconds>=86400?['day',86400]:seconds>=3600?['hour',3600]:['minute',60];
 const label=seconds<60?'刚刚':relativeTime.format(-Math.floor(seconds/divisor),unit);
 return '<time datetime="'+esc(date.toISOString())+'" title="'+esc(stamp(value))+'" style="white-space:nowrap">'+esc(label)+'</time>';
}
if(root){
 let routes=[],selected='',snapshot=null,history=[],editNode=null,editing=null,hints=[],active=-1,timer,owner='offline',busy=false;const lookups=new Map();
 async function api(path,body){const r=await fetch(path,body?{method:'POST',headers:{'Content-Type':'application/json','X-Courier-Request':'1'},body:JSON.stringify(body)}:{}),data=await r.json();if(!r.ok)throw Error(data.error||'请求失败');return data;}
 let characters=[], roster=[], records={}, dragged='', selectedRole='', pendingPush=null, pushing=false;
 let locationResults=[], locationRequest=0;
 const locationIcon=id=>Number.isSafeInteger(id)&&id>0?'<img alt="" width="24" height="24" loading="lazy" src="https://images.evetech.net/types/'+id+'/icon?size=32">':'';
 let roleShips=new Map();
 let groups=[], groupId='', roleLocations=[], locationVersion=0, routeUsage={};
 const pickedRoles=new Set();
 const waypointScope='esi-ui.write_waypoint.v1';
 const rosterKey=()=> 'eve-route-roles:'+owner.split(':')[0];
 const rosterEntry=id=>roster.find(row=>row.id===id);
 function visibleRoute(route){
  const group=groups.find(g=>g.id===groupId);
  const cyno=selectedRole&&groups.some(g=>/cyno/i.test(g.name)&&g.members.includes(selectedRole));
  if(cyno)return route.personalRole===selectedRole;
  if((!selectedRole&&group&&/^jf$/i.test(group.name.trim()))||(selectedRole&&groups.some(g=>/^jf$/i.test(g.name.trim())&&g.members.includes(selectedRole))))return !route.personalRole;
  return true;
 }
 let pushRouteId='';
 const pushRoute=()=>routes.find(r=>r.id===pushRouteId&&!r.archived&&visibleRoute(r));
 const activeRoutes=()=>routes.filter(r=>!r.archived);
 
 const navigationStatus=message=>{$('rpNavigationStatus').textContent=message;};
 function assignGroup(group){
  for(const other of groups)if(other!==group)other.members=other.members.filter(id=>!pickedRoles.has(id));
  group.members=[...pickedRoles];
 }
 function saveRoster(){
  try{localStorage.setItem(rosterKey(),JSON.stringify({roster,records,groups,routeUsage}));}
  catch{navigationStatus('浏览器无法保存角色分配');}
  renderNavigation();
 }
 async function refreshRoleLocations(){
  const request=++locationVersion;
  renderNavigation();
  if(!characters.length)return;
  try{
   const result=await api('/api/route-role-locations',{ids:characters.map(c=>c.id)});
   if(request!==locationVersion)return;
   roleLocations=result.rows;roleShips=new Map((result.ships||[]).map(row=>[row.id,row]));render();
  }catch{}
 }
 function pushTargets(){
  return characters.filter(c=>pickedRoles.has(c.id)).map(c=>{
   const route=pushRoute();
   const reason=route?.personalRole&&route.personalRole!==c.id?'单人航线属于其他角色':!route?.nodes.length?'请先分配有航点的航线':!c.scopes.includes(waypointScope)||c.status==='reauthorize'?'需要导航授权':'';
   return {id:c.id,name:c.name,route,reason};
  });
 }
 function renderNavigation(){
  if(dragged)return;
  renderLibrary();
  for(const id of ['rpEdit','rpClone','rpArchive'])$(id).disabled=!current()||busy;
  $('rpArchived').innerHTML=routes.filter(r=>r.archived&&visibleRoute(r)).map(r=>'<p>'+esc(r.name)+' <button class="ghost sm" data-restore-route="'+esc(r.id)+'">恢复航线</button></p>').join('')||'<p class="muted">暂无归档航线</p>';
  const options=activeRoutes().filter(visibleRoute),group=groups.find(g=>g.id===groupId);
  $('rpRoleGroups').innerHTML=characters.length?
   '<button type="button" class="ghost" data-group-action="new">＋ 新建组</button>'+
   (pickedRoles.size?'<button type="button" class="ghost" data-group-action="clear">清除选择 ('+pickedRoles.size+')</button>':'')+
   (group?'<button type="button" class="ghost" data-group-action="save">保存当前成员</button><button type="button" class="ghost" data-group-action="rename">重命名</button><button type="button" class="ghost" data-group-action="delete">删除组</button>':''):'';

  const usage=routeUsage[groupId]||{};
  const recommendationLocations=roleLocations.filter(row=>group?group.members.includes(row.id):row.id===selectedRole);
  const matches=r=>recommendationLocations.filter(row=>row.systemId===r.nodes[0]?.systemId).length;
  const roleUsage=routeUsage['role:'+selectedRole]||{};
  const ordered=options.filter(r=>!r.personalRole||r.personalRole===selectedRole).sort((a,b)=>Number(!!b.personalRole)-Number(!!a.personalRole)||matches(b)-matches(a)||(roleUsage[b.id]||usage[b.id]||0)-(roleUsage[a.id]||usage[a.id]||0));
  const loc=[...new Set(recommendationLocations.map(row=>row.name))].join('、');
  $('rpRouteTargets').innerHTML=characters.length&&ordered.length
   ? '<p class="muted">'+(group?esc(group.name)+' · 推荐航线 · '+(loc?'ESI 位置：'+esc(loc):'暂无 ESI 位置，按历史分配排序'):selectedRole?'推荐航线 · 单人航线优先':'拖到航线分配')+' · 绿色匹配出发地 / 蓝色上行 / 橙色下行 / 灰色备用</p><div class="toolbar">'+ordered.map(r=>'<button type="button" class="ghost rp-recommend '+(matches(r)?'match':Object.hasOwn(directions,r.direction)?r.direction:'backup')+'" data-route-drop="'+esc(r.id)+'" aria-pressed="'+(r.id===pushRouteId)+'">'+directionName(r)+' · '+esc(r.name)+(group&&matches(r)?' · '+matches(r)+' 人在出发地':'')+'</button>').join('')+'</div>':'';

  const avatar=({id})=>{
   const c=characters.find(c=>c.id===id);
   const ship=roleShips.get(id);
   const groupName=groups.find(g=>g.members.includes(id))?.name;
   const shipLabel=[groupName,ship?.shipType|| (c.scopes.includes('esi-location.read_ship_type.v1')?'船型待读取':'未授权船型')].filter(Boolean).join(' · ');
   return `<button type="button" class="rp-avatar ghost" draggable="true" data-role="${esc(id)}" data-drag-role="${esc(id)}" aria-pressed="${pickedRoles.has(id)}" title="${esc(c.name)} · 拖动调整顺序"><span class="rp-role-grip" aria-hidden="true">⠿</span><img draggable="false" src="https://images.evetech.net/characters/${encodeURIComponent(c.characterId)}/portrait?size=64" alt=""><span class="rp-avatar-copy"><b>${esc(c.name)}</b><small>${esc(shipLabel)}</small></span>${ship?.online!=null?'<small class="rp-ship-online '+(ship.online?'on':'')+'">'+(ship.online?'在线':'离线')+'</small>':''}</button>`;
  };
  const grouped=new Set(groups.flatMap(g=>g.members));
  const ungrouped=roster.filter(row=>!grouped.has(row.id));
  $('rpCharacterList').innerHTML=roster.length
   ? (ungrouped.length?'<section class="rp-folder rp-ungrouped"><b>未分组</b><div class="rp-folder-avatars">'+ungrouped.map(avatar).join('')+'</div></section>':'')+
     '<div class="rp-folder-grid">'+groups.map(g=>{
       const members=roster.filter(row=>g.members.includes(row.id));
       return '<section class="rp-folder ' +(g.id===groupId?'rp-folder-selected':'')+'"><button type="button" class="ghost" data-role-group="'+esc(g.id)+'" aria-pressed="'+(g.id===groupId)+'">'+(g.id===groupId?'✓ ':'')+esc(g.name)+' ('+members.length+')</button> <button type="button" class="ghost sm" data-select-group="'+esc(g.id)+'">全选</button><div class="rp-folder-avatars">'+(members.map(avatar).join('')||'<small>暂无成员</small>')+'</div></section>';
     }).join('')+'</div>'
   : '<p class="muted">登录 EVE 后可添加导航角色。</p>';
  for(const img of $('rpCharacterList').querySelectorAll('img'))img.addEventListener('error',()=>{img.src='/assets/app-icon.png';},{once:true});
  const c=characters.find(c=>c.id===selectedRole),r=pushRoute(),last=r?.nodes.at(-1),record=records[selectedRole];
  const selectedGroups=groups.map(g=>g.name+'：'+g.members.filter(id=>pickedRoles.has(id)).length+' 人');
  $('rpPushSelection').textContent=['已选航线：'+(r?.name||'请选择航线'),...selectedGroups,'已选角色：'+pickedRoles.size+' 人'].join('　│　');
  const canPush=pushTargets().some(t=>!t.reason)&&!pushing;
  $('rpPushSettings').disabled=$('rpMainPush').disabled=!canPush;
  const details=$('rpRoleDetails');
  if(pickedRoles.size>1){
   const targets=pushTargets(),ready=targets.filter(t=>!t.reason).length;
   details.hidden=false;
   details.innerHTML='<span>'+ (pushRoute()?esc(pushRoute().name)+' · ':'请在右侧选择推送航线 · ')+'已选 '+targets.length+' 个角色 · '+ready+' 个可推送</span> <button type="button" data-role-push '+(!ready||pushing?'disabled':'')+'>批量推送导航</button>';
   return;
  }
  details.hidden=!c;if(!c){details.replaceChildren();return;}
  const authorized=c.scopes.includes(waypointScope)&&c.status!=='reauthorize';
  details.innerHTML=`<span>${r?esc(r.name)+' · ':'请在右侧选择推送航线 · ' }${last?'终点：'+esc(last.name):'尚无航线终点'}</span>${authorized?'<button type="button" data-role-push '+(!last||pushing?'disabled':'')+'>推送导航</button>':'<a href="/#esi">管理授权</a>'}${record?'<small>上次提交：'+esc(record.name)+' · '+esc(stamp(record.at))+'</small>':''}`;
 }
 async function loadNavigation(){
  const data=await api('/api/connections');
  characters=data.connections;
  let saved={};
  try{saved=JSON.parse(localStorage.getItem(rosterKey())||'{}')||{};}catch{}
  roster=(Array.isArray(saved.roster)?saved.roster:[]).filter(row=>characters.some(c=>c.id===row?.id));
  for(const c of characters)if(!rosterEntry(c.id))roster.push({id:c.id,routeId:''});
  records=saved.records||{};
  routeUsage=saved.routeUsage||{};
  groups=Array.isArray(saved.groups)?saved.groups:[];
  renderLibrary();
  renderNavigation();
 }
 function moveRole(id,to){
  const from=roster.findIndex(row=>row.id===id);
  if(from<0||to<0||to>=roster.length||from===to)return;
  const [row]=roster.splice(from,1);
  roster.splice(to,0,row);
  saveRoster();
 }
 const navigation=$('rpNavigation');
 navigation.ondragstart=e=>{
  dragged=e.target.closest('[data-drag-role]')?.dataset.dragRole||'';
  if(dragged){e.dataTransfer.setData('text/plain',dragged);e.dataTransfer.effectAllowed='move';}
 };
 navigation.ondragend=()=>{if(dragged){dragged='';renderNavigation();}};
 navigation.ondragover=e=>{if(dragged&&e.target.closest('[data-role],[data-route-drop],[data-library-route]')){e.preventDefault();e.dataTransfer.dropEffect='move';}};
 navigation.ondrop=e=>{
  const entry=rosterEntry(dragged),route=e.target.closest('[data-route-drop],[data-library-route]'),row=e.target.closest('[data-role]');
  if(!entry)return;
  e.preventDefault();dragged='';
  if(route){
   const ids=pickedRoles.has(entry.id)?[...pickedRoles]:[entry.id];
   const destination=activeRoutes().find(r=>r.id===(route.dataset.routeDrop||route.dataset.libraryRoute));
   if(!destination)return;
   if(destination.personalRole&&(ids.length!==1||ids[0]!==destination.personalRole)){navigationStatus('这条单人航线仅可分配给所属角色');return;}
   pushRouteId=destination.id;
   for(const id of ids){const member=rosterEntry(id);if(member)member.routeId=(route.dataset.routeDrop||route.dataset.libraryRoute);}
   if(ids.length===1){pickedRoles.clear();pickedRoles.add(entry.id);selectedRole=entry.id;}else selectedRole='';
   if(groupId&&pickedRoles.has(entry.id)){const counts=routeUsage[groupId]??={};const id=(route.dataset.routeDrop||route.dataset.libraryRoute);counts[id]=(counts[id]||0)+1;}
   navigationStatus('已分配 '+ids.length+' 个角色');saveRoster();
  }
  else if(row){
   moveRole(entry.id,roster.findIndex(r=>r.id===row.dataset.role));
  }
 };
 
 function paintPush(){
  $('rpPushNodes').innerHTML=pendingPush.targets.map(({name,route})=>{
   const nodes=$('rpSkipFirst').checked?route.nodes.slice(1):route.nodes;
   return '<li><b>'+esc(name)+'</b> · '+esc(route.name)+' · '+nodes.map(n=>esc(n.name)+'（'+esc(n.systemName)+'）').join(' → ')+'</li>';
  }).join('');
  $('rpPushWarning').textContent=$('rpAppend').checked?'将追加到现有航点。':'将替换游戏内现有航点。';
 }
 navigation.onclick=e=>{
  const route=e.target.closest('[data-route-drop]'),avatar=e.target.closest('[data-role]');
  const groupButton=e.target.closest('[data-role-group],[data-select-group]'),action=e.target.closest('[data-group-action]')?.dataset.groupAction;
  if(groupButton){
   const group=groups.find(g=>g.id===(groupButton.dataset.roleGroup||groupButton.dataset.selectGroup));
   groupId=group.id;pickedRoles.clear();
   if(groupButton.dataset.selectGroup)for(const id of group.members)if(rosterEntry(id))pickedRoles.add(id);
   selectedRole=pickedRoles.size===1?[...pickedRoles][0]:'';
   void refreshRoleLocations();return;
  }
  if(action){
   const group=groups.find(g=>g.id===groupId);
   if(action==='clear'){pickedRoles.clear();selectedRole='';groupId='';void refreshRoleLocations();return;}
   if(action==='new'||action==='rename'){
    const name=$('rpGroupName').value.trim().slice(0,60);
    if(!name){$('rpGroupName').focus();return;}
    if(action==='new'){groupId=crypto.randomUUID();groups.push({id:groupId,name,members:[]});assignGroup(groups.at(-1));}
    else group.name=name;
   }
   if(action==='save')assignGroup(group);
   if(action==='delete'){

    groups=groups.filter(g=>g.id!==groupId);groupId='';
   }
   $('rpGroupName').value='';saveRoster();void refreshRoleLocations();return;
  }
  if(avatar){
   const role=avatar.dataset.role;
   if(!e.ctrlKey){pickedRoles.clear();pickedRoles.add(role);}else if(pickedRoles.has(role))pickedRoles.delete(role);else pickedRoles.add(role);
   selectedRole=pickedRoles.size===1?[...pickedRoles][0]:'';
   renderNavigation();
   $('rpCharacterList').querySelector('[data-role="'+CSS.escape(role)+'"]')?.focus();
   return;
  }
  if(route){choosePushRoute((route.dataset.routeDrop||route.dataset.libraryRoute));return;}
  if(!e.target.closest('[data-role-push]')||pushing)return;
  const all=pushTargets(),targets=all.filter(t=>!t.reason);
  if(!targets.length)return;
  pendingPush={targets,owner};
  $('rpPushSummary').textContent='将推送 '+targets.length+' 个角色'+(targets.length<all.length?'，跳过 '+(all.length-targets.length)+' 个缺少航线或授权的角色':'');
  $('rpSkipFirst').disabled=targets.some(t=>t.route.nodes.length<2);
  $('rpSkipFirst').checked=false;
  $('rpAppend').checked=false;
  paintPush();$('rpPushDialog').showModal();
  if(e.target.closest('#rpPushSettings'))($('rpSkipFirst').disabled?$('rpAppend'):$('rpSkipFirst')).focus();
 };
 $('rpSkipFirst').onchange=$('rpAppend').onchange=paintPush;
 $('rpPushForm').onsubmit=async e=>{
  e.preventDefault();
  if(pushing||!pendingPush)return;
  const {targets,owner:confirmedOwner}=pendingPush;
  const skipFirst=$('rpSkipFirst').checked,append=$('rpAppend').checked;
  pendingPush=null;pushing=true;$('rpPushDialog').close();renderNavigation();
  const messages=[];
  try{
   for(const {id,name,route} of targets){
    navigationStatus('正在设置 '+name+' 的导航…');
    try{
     const result=await api('/api/route-navigation',{owner:confirmedOwner,routeId:route.id,revision:route.revision,connectionId:id,skipFirst,append});
     if(result.last){records[id]=result.last;const usage=routeUsage['role:'+id]??={};usage[route.id]=(usage[route.id]||0)+1;saveRoster();}
     if(result.error)messages.push(name+'：ESI 已接受 '+result.sent+'/'+result.total+' 个航点'+(result.error?' · '+result.error:' · 终点 '+result.last.name));
    }catch(error){messages.push(name+'：'+error.message);}
   }
   navigationStatus(messages.join('　｜　'));
  }finally{pushing=false;renderNavigation();}

 };
 const directionName=r=>esc(Object.hasOwn(directions,r.direction)?directions[r.direction]:r.direction);
 const current=()=>routes.find(r=>r.id===selected&&!r.archived&&visibleRoute(r));
 const status=node=>!snapshot?.fetchedAt||snapshot.expiresAt<=Date.now()?'unknown':snapshot.systems.includes(node.systemId)?'danger':'clear';
 const label=s=>s==='danger'?'萨沙入侵':s==='clear'?'未检测到入侵':'未知 / 已过期';
 function routeRisk(route){
  const states=route.nodes.map(status);
  return states.includes('danger')?'danger':!states.length||states.includes('unknown')?'unknown':'clear';
 }
 function renderLibrary(){
  const filter=$('rpDirectionFilter'),direction=filter.value,risk=$('rpRiskFilter').value;
  filter.innerHTML='<option value="">全部方向</option>'+[...new Set(activeRoutes().filter(visibleRoute).map(r=>r.direction))].map(v=>'<option value="'+esc(v)+'">'+directionName({direction:v})+'</option>').join('');
  filter.value=[...filter.options].some(o=>o.value===direction)?direction:'';

  const q=$('rpLibrarySearch').value.trim().toLowerCase();
  const visible=activeRoutes().filter(visibleRoute).filter(r=>(!filter.value||r.direction===filter.value)&&(!risk||routeRisk(r)===risk)).filter(r=>[r.name,...r.nodes.map(n=>n.systemName)].some(v=>v.toLowerCase().includes(q)));
  const folders=new Map();
  for(const r of visible){
   const name=r.personalRole?'单人航线 · '+(characters.find(c=>c.id===r.personalRole)?.name||'已解绑角色'):r.folder||'未分组';
   if(!folders.has(name))folders.set(name,[]);
   folders.get(name).push(r);
  }
  $('rpLibrary').innerHTML='<table class="rp-three-table"><thead><tr><th aria-label="选择"></th><th>航线（起点 → 终点）</th><th>方向</th><th>节点</th><th>风险/入侵</th><th>更新于</th></tr></thead><tbody>'+[...folders].map(([name,items])=>'<tr class="rp-table-group"><th colspan="6">'+esc(name)+'</th></tr>'+items.map(r=>{
   const chosen=r.id===selected;
   const state=routeRisk(r);
   return '<tr class="'+(chosen?'rp-current':'')+'" data-library-route="'+esc(r.id)+'"><td><button class="ghost sm" type="button" aria-pressed="'+chosen+'" aria-label="选择 '+esc(r.name)+'">'+(chosen?'✓':'□')+'</button></td><td><b>'+esc(r.name)+'</b></td><td><span class="rp-direction '+(Object.hasOwn(directions,r.direction)?r.direction:'custom')+'">'+directionName(r)+'</span></td><td>'+r.nodes.length+'</td><td><span class="rp-status '+state+'">'+(state==='danger'?'入侵':state==='clear'?'未检测到':'未知')+'</span></td><td>'+routeUpdatedTime(r.updatedAt)+'</td></tr>';
  }).join('')).join('')+(visible.length?'':'<tr><td colspan="6">没有匹配航线</td></tr>')+'</tbody></table>';


 }
 function choosePushRoute(id){
  pushRouteId=id;
  $('rpRoutes').value=id;
  void $('rpRoutes').onchange();
  renderNavigation();
 }
 $('rpLibrarySearch').oninput=renderLibrary;
 $('rpDirectionFilter').onchange=$('rpRiskFilter').onchange=renderLibrary;
 $('rpLibrary').onclick=e=>{
  const button=e.target.closest('[data-library-route]');
  if(button)choosePushRoute(button.dataset.libraryRoute);
 };
 function render(){
  renderLibrary();
  if(!dragged)renderNavigation();
  const route=current(),nodes=route?.nodes||[],danger=nodes.filter(n=>status(n)==='danger'),clear=nodes.filter(n=>status(n)==='clear').length,unknown=nodes.length-clear-danger.length;
  $('rpRoutes').innerHTML=routes.filter(r=>!r.archived).map(r=>`<option value="${esc(r.id)}" ${r.id===selected?'selected':''}>${directionName(r)} · ${esc(r.name)}</option>`).join('')||'<option value="">尚无保存航线</option>';
  for(const id of ['rpEdit','rpClone','rpArchive','rpAddNode'])$(id).disabled=!route||busy;
  const state=danger.length?'danger':unknown||!nodes.length?'unknown':'clear';
  $('rpSummary').textContent=snapshot?.error||(!route?.monitor&&route?'监控暂停':'');
  $('rpNodes').innerHTML=nodes.map((n,i)=>{const s=status(n);
   const here=roleLocations.filter(r=>Date.now()-r.fetchedAt<5*60000&&r.systemId===n.systemId);
   const names=rows=>rows.map(r=>characters.find(c=>c.id===r.id)?.name).filter(Boolean);
   const present=names(here.filter(r=>n.type==='system'?r.stationId!=null||r.structureId!=null:n.locationId!=null&&(n.type==='station'?r.stationId:r.structureId)===n.locationId));
   const inSpace=names(here.filter(r=>r.stationId==null&&r.structureId==null));
   return `<article class="rp-node ${s}"><header class="rp-node-heading"><div class="rp-node-copy"><b>${locationIcon(n.typeId)} ${esc(n.name)}</b><small>${esc(n.systemName)} · ${types[n.type]}</small></div><span class="rp-status ${s}">${label(s)}</span></header><dl class="rp-node-facts"><div><dt>入侵状态</dt><dd><span class="rp-status ${s}">${label(s)}</span></dd></div><div><dt>${n.type==='system'?'在线角色':'停靠角色'}</dt><dd>${present.length?present.map(esc).join('、'):'—'}</dd></div>${inSpace.length?'<div><dt>在太空中</dt><dd>'+inSpace.map(esc).join('、')+'</dd></div>':''}<div><dt>数据更新时间</dt><dd>${esc(snapshot?.fetchedAt?stamp(snapshot.fetchedAt):'—')}</dd></div></dl><div class="rp-node-tools"><button class="ghost sm" data-node="${i}" data-action="up" ${!i?'disabled':''} aria-label="上移节点 ${i+1}">↑</button><button class="ghost sm" data-node="${i}" data-action="down" ${i===nodes.length-1?'disabled':''} aria-label="下移节点 ${i+1}">↓</button><button class="ghost sm" data-node="${i}" data-action="edit">编辑</button><button class="ghost sm" data-node="${i}" data-action="remove">移除</button></div></article>`;}).join('')||'<p class="empty">添加真实航点，按实际跳跃顺序保存。</p>';
  $('rpIncursionTime').textContent=snapshot?.fetchedAt?'入侵数据更新 · '+stamp(snapshot.fetchedAt):'尚无入侵数据';
 }
 async function load(){if(busy)return;busy=true;$('rpCheck').disabled=true;try{const data=await api('/api/route-planner'+(selected?'?id='+encodeURIComponent(selected):''));routes=data.routes;snapshot=data.snapshot;owner=data.owner;try{selected=selected||localStorage.getItem('eve-rp-selected:'+owner)||'';}catch{}if(!current())selected=routes.find(r=>!r.archived&&visibleRoute(r))?.id||'';history=data.routeId===selected?data.history:[];if(selected&&data.routeId!==selected){const detail=await api('/api/route-planner?id='+encodeURIComponent(selected));history=detail.history;}render();$('rpNotice').textContent='';}catch(e){$('rpNotice').textContent=e.message;}finally{busy=false;render();$('rpCheck').disabled=false;}}
 async function save(value,id=selected,archived=false){const original=routes.find(r=>r.id===id);const result=await api('/api/route-planner',{owner,id:id||crypto.randomUUID(),revision:original?.revision||0,route:value,archived});selected=result.route.id;$('rpSaveStatus').textContent='已保存 · '+result.route.name+' · '+result.route.nodes.length+' 个节点 · '+stamp(Date.now());await load();}
 root.addEventListener('click',async e=>{const b=e.target.closest('[data-restore-route]');if(!b)return;try{const r=routes.find(r=>r.id===b.dataset.restoreRoute);await save(r,r.id,false);}catch(error){$('rpNotice').textContent=error.message;}});
 $('rpRoutes').onchange=async()=>{selected=$('rpRoutes').value;try{localStorage.setItem('eve-rp-selected:'+owner,selected);}catch{}await load();};
 $('rpCheck').onclick=load;$('rpNodeCheck').onclick=load;
 function editRoute(value){$('rpRouteName').value=value?.name||'';$('rpDirectionOptions').innerHTML=[...new Set([...Object.values(directions),...routes.map(r=>Object.hasOwn(directions,r.direction)?directions[r.direction]:r.direction)])].map(v=>'<option value="'+esc(v)+'"></option>').join('');
  $('rpDirection').value=value?.direction?(Object.hasOwn(directions,value.direction)?directions[value.direction]:value.direction):'上行';
  $('rpRouteFolders').innerHTML=[...new Set(routes.map(r=>r.folder).filter(Boolean))].map(v=>'<option value="'+esc(v)+'"></option>').join('');
  $('rpRouteFolder').value=value?.folder||'';
  const role=value?(value.personalRole||''):(groups.some(g=>/cyno/i.test(g.name)&&g.members.includes(selectedRole))?selectedRole:'');
  $('rpPersonalRole').innerHTML='<option value="">通用航线</option>'+characters.map(c=>'<option value="'+esc(c.id)+'">'+esc(c.name)+'</option>').join('')+(role&&!characters.some(c=>c.id===role)?'<option value="'+esc(role)+'">已解绑角色</option>':'');
  $('rpPersonalRole').value=role;$('rpMonitor').checked=value?.monitor!==false;$('rpRouteDialog').dataset.edit=value?.id||'';$('rpRouteDialog').showModal();}
 $('rpNew').onclick=()=>editRoute();$('rpEdit').onclick=()=>editRoute(current());
 $('rpClone').onclick=async()=>{try{const r=current();await save({...r,name:r.name+'（副本）'},crypto.randomUUID());}catch(e){$('rpNotice').textContent=e.message;}};
 $('rpArchive').onclick=async()=>{try{await save(current(),selected,true);selected='';await load();$('rpNotice').textContent='航线已归档，数据库与版本历史保留。';}catch(e){$('rpNotice').textContent=e.message;}};
 $('rpRouteForm').onsubmit=async e=>{e.preventDefault();try{const id=$('rpRouteDialog').dataset.edit,r=routes.find(r=>r.id===id);await save({name:$('rpRouteName').value,direction:Object.keys(directions).find(k=>directions[k]===$('rpDirection').value.trim())||$('rpDirection').value.trim(),folder:$('rpRouteFolder').value,personalRole:$('rpPersonalRole').value,monitor:$('rpMonitor').checked,nodes:r?.nodes||[]},id||crypto.randomUUID());$('rpRouteDialog').close();}catch(error){$('rpRouteError').textContent=error.message;}};
 function picked(sys){if(Number($('rpSystemId').value)!==Number(sys?.id||0))$('rpLocationId').value='';resetLocationSearch();$('rpSystemId').value=sys?.id||'';$('rpPicked').textContent=sys?`已选择 ${sys.name} · 星系 ID ${sys.id}`:'';}
 function hideHints(){$('rpHints').hidden=true;$('rpSystemName').setAttribute('aria-expanded','false');active=-1;}
 function showHints(){const box=$('rpHints');box.innerHTML=hints.length?hints.map((h,i)=>`<li role="option" data-hint="${i}" class="${i===active?'on':''}" aria-selected="${i===active}"><b>${esc(h.name)}</b><small>${h.alias?esc(h.alias)+' · ':''}${h.id}</small></li>`).join(''):'<li class="none">没有匹配的星系</li>';box.hidden=false;$('rpSystemName').setAttribute('aria-expanded','true');}
 function choose(h){if(!h)return;$('rpSystemName').value=h.name;picked(h);hideHints();$('rpNodeError').textContent='';}
 async function lookup(q){const k=q.toLowerCase();if(!lookups.has(k))lookups.set(k,api('/api/systems?q='+encodeURIComponent(q)).then(d=>d.systems).catch(e=>{lookups.delete(k);throw e;}));return lookups.get(k);}
 function resetLocationSearch(){
  locationRequest++;locationResults=[];
  $('rpLocationResults').replaceChildren();
  $('rpLocationStatus').textContent='';
 }
 $('rpLocationType').onchange=()=>{
  const type=$('rpLocationType').value;
  $('rpLocationField').hidden=type==='system';
  $('rpBuildingRoleField').hidden=$('rpBuildingQueryField').hidden=type!=='structure';
  $('rpLocationId').value='';
  resetLocationSearch();
 };
 $('rpBuildingRole').onchange=$('rpBuildingQuery').oninput=resetLocationSearch;
 $('rpFindLocations').onclick=async()=>{
  const systemId=Number($('rpSystemId').value),type=$('rpLocationType').value;
  resetLocationSearch();
  if(!systemId){$('rpLocationStatus').textContent='请先从联想列表选择星系';return;}
  const request=locationRequest;
  $('rpLocationStatus').textContent='正在向 ESI 查询…';
  try{
   const result=await api('/api/route-locations',{systemId,type,query:$('rpBuildingQuery').value,connectionId:$('rpBuildingRole').value});
   if(request!==locationRequest)return;
   locationResults=result.rows;
   $('rpLocationResults').innerHTML=locationResults.map((r,i)=>'<button type="button" class="ghost" data-location-index="'+i+'">'+locationIcon(r.typeId)+esc(r.name)+'</button>').join('');
   $('rpLocationStatus').textContent=(result.character?result.character+' · ':'')+(locationResults.length?'找到 '+locationResults.length+' 个地点':'未找到匹配地点')+(type==='structure'?' · 停靠权限请在游戏内确认':'')+(result.truncated?' · 请输入更完整的建筑名缩小范围':'');
  }catch(error){if(request===locationRequest)$('rpLocationStatus').textContent=error.message;}
 };
 $('rpLocationResults').onclick=e=>{
  const b=e.target.closest('[data-location-index]');if(!b)return;
  const row=locationResults[Number(b.dataset.locationIndex)];
  $('rpLocationId').value=row.locationId;
  $('rpLocationStatus').textContent='已选择 '+row.name;
 };
 function edit(value,index){$('rpLocationType').value=value?.type||'system';$('rpLocationType').onchange();$('rpBuildingQuery').value='';$('rpBuildingRole').innerHTML='<option value="">当前登录角色</option>'+characters.map(c=>'<option value="'+esc(c.id)+'">'+esc(c.name)+'</option>').join('');$('rpBuildingRole').value=selectedRole;editNode=index??null;editing=value||null;$('rpSystemName').value=value?.systemName||'';picked(value?{id:value.systemId,name:value.systemName}:null);$('rpLocationId').value=value?.locationId||'';if(value?.locationId)$('rpLocationStatus').textContent=value.name;hideHints();$('rpNodeError').textContent='';$('rpNodeDialog').showModal();$('rpSystemName').focus();}
 $('rpAddNode').onclick=()=>edit();
 $('rpNodes').onclick=async e=>{const b=e.target.closest('[data-action]');if(!b)return;const index=Number(b.dataset.node),route=structuredClone(current());try{if(b.dataset.action==='edit'){edit(route.nodes[index],index);return;}if(b.dataset.action==='remove')route.nodes.splice(index,1);else{const to=index+(b.dataset.action==='up'?-1:1);[route.nodes[index],route.nodes[to]]=[route.nodes[to],route.nodes[index]];}await save(route);}catch(error){$('rpNotice').textContent=error.message;}};
 $('rpSystemName').oninput=()=>{clearTimeout(timer);const q=$('rpSystemName').value.trim();if(Number($('rpSystemId').value)&&!$('rpPicked').textContent.includes(`已选择 ${q} ·`))picked(null);if(q.length<2){hints=[];hideHints();return;}timer=setTimeout(async()=>{try{const list=await lookup(q);if($('rpSystemName').value.trim()!==q)return;hints=list;active=list.length?0:-1;showHints();}catch(e){$('rpNodeError').textContent=e.message;}},250);};
 $('rpSystemName').onkeydown=e=>{if($('rpHints').hidden)return;if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();if(hints.length){active=(active+(e.key==='ArrowDown'?1:-1)+hints.length)%hints.length;showHints();}}else if(e.key==='Enter'&&active>=0){e.preventDefault();choose(hints[active]);}else if(e.key==='Escape'){e.preventDefault();hideHints();}};
 $('rpSystemName').onblur=()=>setTimeout(hideHints,150);
 $('rpHints').onmousedown=e=>{const li=e.target.closest('[data-hint]');if(!li)return;e.preventDefault();choose(hints[Number(li.dataset.hint)]);};
 $('rpNodeForm').onsubmit=async e=>{e.preventDefault();try{const type=$('rpLocationType').value, locationId=Number($('rpLocationId').value);
   const location=type==='system'?null:await api('/api/route-location',{type,id:locationId,connectionId:$('rpBuildingRole').value});
   const q=$('rpSystemName').value.trim();if(!Number($('rpSystemId').value)){const exact=(await lookup(q)).find(h=>h.name.toLowerCase()===q.toLowerCase()||h.alias===q);if(!exact)throw Error('请从联想列表中选择星系');choose(exact);}
   const systemId=Number($('rpSystemId').value),systemName=$('rpSystemName').value.trim(),r=structuredClone(current()),id=editNode==null?crypto.randomUUID():r.nodes[editNode].id;
   if(location&&location.systemId!==systemId)throw Error('该地点不在所选星系，请检查地点 ID 与星系');
   const node={id,systemName,systemId,locationId:location?.locationId??null,name:location?.name??systemName,type,typeId:location?.typeId};
   if(editNode==null)r.nodes.push(node);else r.nodes[editNode]=node;await save(r);$('rpNodeDialog').close();}catch(error){$('rpNodeError').textContent=error.message;}};
 for(const b of root.querySelectorAll('[data-close-dialog]'))b.onclick=()=>$(b.dataset.closeDialog).close();
 addEventListener('hashchange',()=>{if(location.hash==='#planner')void load();});setInterval(()=>{if(location.hash==='#planner'&&!document.hidden){void load();void refreshRoleLocations();}else if(snapshot&&snapshot.expiresAt<=Date.now())render();},30000);
 void load().then(loadNavigation).then(refreshRoleLocations).catch(error=>navigationStatus(error.message));
}
