const root=document.getElementById('tradeView');
const form=document.getElementById('tradeForm');
const rows=document.getElementById('tradeRows');
const details=document.getElementById('tradeDetails');
const products=[
 {id:28668,name:'Nanite Repair Paste',volume:.01},
 {id:2048,name:'Damage Control II',volume:5},
 {id:3244,name:'Warp Disruptor II',volume:5},
 {id:24702,name:'Hurricane',volume:15000},
 {id:24698,name:'Drake',volume:15000},
 {id:638,name:'Raven',volume:50000},
 {id:645,name:'Dominix',volume:50000},
 {id:4312,name:'Oxygen Fuel Block',volume:5},
 {id:4246,name:'Hydrogen Fuel Block',volume:5},
 {id:17887,name:'Oxygen Isotopes',volume:.15},
 {id:17889,name:'Hydrogen Isotopes',volume:.15}
];
// Example inputs per route and sale mode: quantity, purchase, sales, fees (M ISK), hours.
const examples=[
 {listed:[[20000,80,110,5,6],[50,60,80,3,12],[40,48,64,3,20]],instant:[[8000,32,47,2,0],[20,24,34,1,0],[12,14.4,22,1,0]]},
 {listed:[[10000,42,60,3,10],[30,30,52,2,8],[20,25,37,2,16]],instant:[[4000,16.8,23,1,0],[15,15,27,1,0],[8,10,16,.6,0]]}
];
const bulkExamples=[[[8,440,540,14,16],[8,400,484,12,12],[3,780,942,24,20],[3,750,893,22,22],[24000,360,450,14,10],[20000,300,376,11,12],[160000,128,179,5,8],[160000,144,190,6,14]],[[3,165,193,4,0],[3,150,174,4,0],[1,260,300,7,0],[1,250,284,6,0],[10000,150,180,4,0],[9000,135,163,4,0],[80000,64,84,2,0],[70000,63,80,2,0]],[[4,204,252,7,16],[5,235,290,8,14],[2,480,576,14,20],[2,470,553,13,22],[14000,196,242,7,14],[14000,182,224,7,13],[100000,75,105,3,9],[100000,79,107,3,12]],[[2,102,120,3,0],[2,94,113,3,0],[1,240,275,6,0],[1,235,269,6,0],[8000,112,132,3,0],[8000,104,125,3,0],[50000,37.5,50,1.5,0],[50000,39.5,52,1.5,0]]];
for(const [i,direction] of examples.entries()){
 direction.listed.push(...bulkExamples[i*2]);
 direction.instant.push(...bulkExamples[i*2+1]);
}
const money=n=>n.toFixed(2)+' M ISK';
const number=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
const icon=p=>'<img class="trade-icon" src="https://images.evetech.net/types/'+p.id+'/icon?size=64" alt="">';
let direction=0,mode='listed',selected=null;
function render(){
 const [budget,volume,freight]=['tradeBudget','tradeVolume','tradeFreight'].map(id=>document.getElementById(id).valueAsNumber);
 const valid=form.checkValidity();
 document.getElementById('tradeCalcNote').textContent=valid?'已按当前条件计算 · 预算与运费单位为百万 ISK · 示例行情':'请填写有效的非负预算、货舱和运费。';
 const offers=examples[direction][mode].map(([limit,buy,sell,fee,hours],i)=>{
  const product=products[i];
  const limits=[[limit,mode==='instant'?'示例买单深度':'示例销量'],[Math.floor(budget/buy*limit),'采购预算'],[Math.floor(volume/product.volume),'可用货舱']];
  const quantity=Math.max(0,Math.min(...limits.map(([amount])=>amount)));
  const limiting=limits.filter(([amount])=>amount===quantity).map(([,label])=>label).join('、');
  const fraction=quantity/limit,cost=buy*fraction,revenue=sell*fraction,fees=fee*fraction;
  return {...product,quantity,limiting,cost,revenue,fees,freight,hours,profit:revenue-cost-fees-freight};
 }).filter(p=>valid&&p.quantity>0&&p.profit>=.005&&p.hours<=24).sort((a,b)=>b.profit-a.profit);
 const offer=offers.find(p=>p.id===selected)||offers[0];
 selected=offer?.id??null;
 rows.innerHTML=offers.map(p=>`<tr aria-selected="${p.id===selected}" data-trade-item="${p.id}"><td><button type="button" class="trade-item">${icon(p)}<b>${p.name}</b></button></td><td>${number.format(p.quantity)}<small class="trade-limit">受${p.limiting}限制</small></td><td>${money(p.cost)}</td><td>${p.hours?p.hours+' 小时':'到站可卖'}</td><td class="trade-profit">+${money(p.profit)}</td></tr>`).join('')||'<tr><td colspan="5">当前条件下没有符合要求的示例商品。</td></tr>';
 details.innerHTML=offer?'<div class="trade-detail-title">'+icon(offer)+'<b>'+offer.name+'</b></div>'+[
  ['带货数量',number.format(offer.quantity)],['占用货舱',number.format(offer.quantity*offer.volume)+' m³'],
  ['带货量受限于',offer.limiting],['采购成本',money(offer.cost)],['预计销售额',money(offer.revenue)],['单趟运费',money(offer.freight)],['交易费用',money(offer.fees)],['每趟净利','+'+money(offer.profit)]
 ].map(([label,value])=>`<div class="trade-fact ${label==='每趟净利'?'trade-profit':''}"><span>${label}</span><b>${value}</b></div>`).join(''):'<p class="muted">暂无单趟明细</p>';
}
root.addEventListener('click',e=>{
 const route=e.target.closest('[data-trade-route]'),tab=e.target.closest('[data-trade-mode]'),item=e.target.closest('[data-trade-item]');
 if(route){direction=Number(route.dataset.tradeRoute);selected=null;for(const b of root.querySelectorAll('[data-trade-route]'))b.setAttribute('aria-pressed',String(b===route));}
 else if(tab){mode=tab.dataset.tradeMode;selected=null;for(const b of root.querySelectorAll('[data-trade-mode]'))b.setAttribute('aria-pressed',String(b===tab));}
 else if(item)selected=Number(item.dataset.tradeItem);
 else return;
 render();
});
form.addEventListener('input',render);
form.addEventListener('submit',e=>{e.preventDefault();render();});
render();
