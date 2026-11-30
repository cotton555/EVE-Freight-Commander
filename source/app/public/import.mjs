export function number(value){
  if(typeof value==='number')return value;
  const text=String(value??'').trim().replaceAll(',','').replace(/\s*(ISK|m³|m3)$/i,'');
  const m=text.match(/^([0-9]+(?:\.[0-9]+)?)\s*([mb])?$/i);
  if(!m)throw Error('无法识别数字：'+value);return Number(collateralBudget(true,text));
}
function csv(text){
  const separator=text.split('\n')[0].includes('\t')?'\t':',';let rows=[],row=[],field='',quote=false;
  for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quote&&text[i+1]==='"'){field+='"';i++;}else quote=!quote;}else if(c===separator&&!quote){row.push(field);field='';}else if((c==='\n'||c==='\r')&&!quote){if(c==='\r'&&text[i+1]==='\n')i++;row.push(field);if(row.some(x=>x.trim()))rows.push(row);row=[];field='';}else field+=c;}
  if(quote)throw Error('CSV 引号未闭合');row.push(field);if(row.some(x=>x.trim()))rows.push(row);
  const headers=rows.shift()?.map(h=>h.trim());if(!headers)throw Error('没有数据');return rows.map(r=>Object.fromEntries(headers.map((h,i)=>[h,r[i]])));
}
export function parseImport(text){
  text=text.replace(/^\uFEFF/,'').trim();const raw=text.startsWith('[')||text.startsWith('{')?JSON.parse(text):csv(text);
  const data=Array.isArray(raw)?raw:raw.contracts;if(!Array.isArray(data)||!data.length)throw Error('需要非空合同数组或带表头 CSV/TSV');if(data.length>5000)throw Error('单次最多导入 5000 份合同');
  const seen=new Set();return data.map((r,i)=>{
    const pick=(...keys)=>keys.map(k=>r[k]).find(v=>v!==undefined&&v!==null&&v!=='');
    const id=String(pick('id','contract_id','合同ID')??'import-'+(i+1));if(seen.has(id))throw Error(`第 ${i+1} 行：合同 ID 重复`);seen.add(id);
    const origin=String(pick('origin','发货地','出发地')??r.start_location_id??'');const destination=String(pick('destination','目的地')??r.end_location_id??'');
    const volume=number(pick('volume','体积')),reward=number(pick('reward','奖励')),collateral=number(pick('collateral','押金'));
    if(!origin||!destination||!Number.isFinite(volume)||volume<=0||!Number.isFinite(reward)||reward<0||!Number.isFinite(collateral)||collateral<0)throw Error(`第 ${i+1} 行：地点、正体积、非负奖励和押金为必填`);
    const status=String(pick('status','状态')??'outstanding'),expires=pick('deadline','date_expired','到期时间');
    if(!['outstanding','in_progress','finished','failed','cancelled','rejected','deleted','reversed'].includes(status))throw Error(`第 ${i+1} 行：状态须使用 ESI 状态英文值`);
    if(expires&&!Number.isFinite(Date.parse(expires)))throw Error(`第 ${i+1} 行：到期时间格式错误`);
    return {...r,id,origin,destination,system:String(pick('system','出发星系','星系')??origin),destinationSystem:String(pick('destinationSystem','目的星系')??''),originRegion:String(pick('originRegion','出发区域','区域')??'未知区域'),destinationRegion:String(pick('destinationRegion','目的区域')??'未知区域'),volume,reward,collateral,status,deadline:expires||null,category:status==='in_progress'?'accepted':status==='outstanding'?'candidate':'other',source:'手动导入（可接受性未验证）'};
  });
}
import {collateralBudget} from './budget.mjs';
