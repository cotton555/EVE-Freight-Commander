const $=id=>document.getElementById(id),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let busy=false,active=false;
async function refresh(){if(busy)return;busy=true;$('onlineRefresh').disabled=true;try{const response=await fetch('/api/corporation-online'),data=await response.json();if(!response.ok)throw Error(data.error);active=true;document.dispatchEvent(new CustomEvent('courier:online',{detail:data}));
 $('onlineCount').textContent=`在线 ${data.members.filter(c=>c.online===true).length} / 已授权 ${data.members.length} 人（非公司完整人数）`;
 $('onlineStatus').textContent=(data.scopeGranted?'已获得本角色在线状态授权。':'本角色尚未分享在线状态，勾选下方授权后点击重新授权。')+(data.errors?` ${data.errors} 个已授权会话读取失败，未推测其状态。`:'');
 $('onlineMembers').innerHTML=data.members.length?data.members.map(c=>`<div class="online-member"><span class="online-dot ${c.online===true?'is-online':''}"></span><div><b>${esc(c.name)}</b><small>${c.online===true?'游戏在线':c.online===false?'游戏离线':'状态未知'} · 核对 ${esc(new Date(c.checkedAt).toLocaleTimeString('zh-CN'))}</small></div></div>`).join(''):'<p class="muted">暂无已授权成员。此面板不会将网站登录状态当作游戏在线状态。</p>';
 }catch(e){$('onlineStatus').textContent=e.message;$('onlineCount').textContent='未取得在线人数';$('onlineMembers').replaceChildren();}finally{busy=false;$('onlineRefresh').disabled=false;}}
 $('onlineRefresh').onclick=refresh;
 setInterval(()=>{if(active&&!document.hidden)void refresh();},60000);void refresh();
