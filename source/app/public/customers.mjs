const button=document.getElementById('customerRefresh');
const status=document.getElementById('customerStatus');
const view=document.getElementById('customerView');
const panels=document.getElementById('customerPanels');
const number=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
function compact(value){
 for(const [scale,unit] of [[1e12,'t'],[1e9,'b'],[1e6,'m']])if(Math.abs(value)>=scale)return number.format(value/scale)+unit;
 return number.format(value);
}
async function openDirections(row){
 const dialog=document.createElement('dialog');
 const heading=document.createElement('h2');heading.textContent=(row.name||'角色 '+row.id)+' · 吉他往返';
 const body=document.createElement('div');body.textContent='正在读取本机统计…';
 const close=document.createElement('button');close.type='button';close.textContent='关闭';close.onclick=()=>dialog.close();
 dialog.append(heading,body,close);document.body.append(dialog);
 dialog.addEventListener('close',()=>dialog.remove(),{once:true});
 dialog.showModal();
 try{
  const response=await fetch('/api/customer-directions?id='+encodeURIComponent(row.id));
  const data=await response.json();if(!response.ok)throw Error(data.error);
  const byDirection=new Map(data.rows.map(r=>[r.direction,r]));
  body.replaceChildren();
  for(const [key,label] of [['inbound','送往吉他'],['outbound','从吉他发出'],['other','其他路线'],['unknown','地点未确认']]){
   const item=byDirection.get(key);
   const line=document.createElement('p');line.textContent=label+' · '+(item?.total||0)+' 件 · 押金 '+compact(item?.collateral||0)+' ISK · 奖励 '+compact(item?.reward||0)+' ISK';body.append(line);
  }
  const balance=(byDirection.get('inbound')?.collateral||0)-(byDirection.get('outbound')?.collateral||0);
  const net=document.createElement('p');net.textContent='押金估算差额 '+compact(balance)+' ISK（送往吉他减去从吉他发出，非钱包余额）';body.append(net);
 }catch(error){body.textContent=error.message;}
}
const sorts=new Map(), pageByCompany=new Map();
const pageSize=50;
function render(snapshot){
 panels.replaceChildren();
 panels.style.display='grid';
 panels.style.gridTemplateColumns='repeat(auto-fit,minmax(min(100%,520px),1fr))';
 panels.style.gap='14px';
 for(const company of ['运输包裹']){
  const total=snapshot.totals[company]||{total:0,delivered:0,reward:0,collateral:0,unknown:0};
  const card=document.createElement('section');card.className='card';card.style.minWidth='0';
  const title=document.createElement('h2');title.textContent=company;
  const summary=document.createElement('p');
  summary.textContent='累计 '+total.total+' 件 · 已送达 '+total.delivered+' 件 · 奖励 '+compact(total.reward)+' ISK · 押金 '+compact(total.collateral)+' ISK'+(total.unknown?' · '+total.unknown+' 件缺少发布角色':'');
  const wrap=document.createElement('div');wrap.className='table-wrap';
  wrap.innerHTML='<table><thead><tr><th>发布角色</th><th>接单</th><th>送达</th><th>奖励（ISK）</th><th>押金（ISK）</th><th>最近接单</th></tr></thead><tbody></tbody></table>';
  const body=wrap.querySelector('tbody');
  const [field,ascending]=sorts.get(company)||['total',false];
  const nameOf=row=>row.name||String(row.id);
  const sorted=snapshot.rows.filter(row=>row.company===company).sort((a,b)=>{
   const delta=field==='name'?nameOf(a).localeCompare(nameOf(b),'zh-CN'):(a[field]??0)-(b[field]??0);
   return (ascending?delta:-delta)||a.id-b.id;
  });
  for(const [i,heading] of [...wrap.querySelectorAll('th')].entries()){
   const key=['name','total','delivered','reward','collateral','latestAcceptedAt'][i],label=heading.textContent;
   const control=document.createElement('button');
   control.type='button';control.className='ghost sm';
   control.textContent=label+(field===key?(ascending?' ↑':' ↓'):'');
   heading.setAttribute('aria-sort',field===key?(ascending?'ascending':'descending'):'none');
   control.onclick=()=>{sorts.set(company,[key,field===key?!ascending:key==='name']);pageByCompany.set(company,0);render(snapshot);};
   heading.replaceChildren(control);
  }
  const pages=Math.max(1,Math.ceil(sorted.length/pageSize));
  const page=Math.min(pageByCompany.get(company)||0,pages-1);
  for(const row of sorted.slice(page*pageSize,(page+1)*pageSize)){
   const tr=body.insertRow();
   for(const value of [row.name||'角色 '+row.id,row.total,row.delivered,compact(row.reward),compact(row.collateral),Number.isFinite(row.latestAcceptedAt)?new Date(row.latestAcceptedAt).toLocaleString('zh-CN',{timeZone:'Asia/Taipei',hour12:false}):'—'])tr.insertCell().textContent=value;
   tr.cells[3].title=number.format(row.reward)+' ISK';
   tr.cells[4].title=number.format(row.collateral)+' ISK';
  }
  if(!body.rows.length){const cell=body.insertRow().insertCell();cell.colSpan=6;cell.textContent='暂无客户明细';}
  card.append(title,summary);
  const note=document.createElement('p');note.className='muted';
  note.textContent='统计您已授权角色接单的快递，按发布角色（客户）汇总';
  card.append(note);
  card.append(wrap);
  if(pages>1){
   const nav=document.createElement('div');nav.className='toolbar';
   for(const [label,delta] of [['上一页',-1],['下一页',1]]){
    const control=document.createElement('button');control.type='button';control.className='ghost sm';control.textContent=label;
    control.disabled=page+delta<0||page+delta>=pages;
    control.onclick=()=>{pageByCompany.set(company,page+delta);render(snapshot);};
    nav.append(control);
   }
   nav.append('第 '+(page+1)+' / '+pages+' 页 · '+sorted.length+' 位客户');card.append(nav);
  }
  panels.append(card);
 }
 status.textContent='';
}
async function load(force=false){
 if(button.disabled||location.hash!=='#customers')return;
 button.disabled=true;
 status.textContent='正在读取本机运输档案…';
 try{
  async function request(path){
   const response=await fetch(path),data=await response.json();
   if(!response.ok)throw Error(data.error);
   return data;
  }
  const saved=await request('/api/customer-totals');
  if(saved)render(saved);
  if(force||!saved||Date.now()-saved.syncedAt>=7*86400000){
   status.textContent='正在后台同步，已保存的统计仍可查看…';
   render(await request('/api/customer-totals?sync=1'));
  }
 }catch(error){status.textContent=error.message;}
 finally{button.disabled=false;}
}
function update(){view.style.display=location.hash==='#customers'?'block':'';void load();}
button.onclick=()=>void load(true);
setInterval(()=>void load(),3600000);
addEventListener('hashchange',update);
update();
