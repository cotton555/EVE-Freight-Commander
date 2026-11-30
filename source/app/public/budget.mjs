// Parse ISK / m / b as decimal strings. Never multiply financial inputs as floats.
export function collateralBudget(enabled,value){
 if(!enabled)return null;
 const match=String(value).trim().replaceAll(',','').match(/^(\d+)(?:\.(\d+))?\s*([mbt])?$/i);
 if(!match)throw Error('请输入有效押金预算，例如 500m、150b、1t 或 150000000000（不含 ISK 字样）');
 const places={m:6,b:9,t:12}[match[3]?.toLowerCase()]||0, digits=match[1]+(match[2]||''), decimal=match[1].length+places;
 return decimal>=digits.length?digits+'0'.repeat(decimal-digits.length):digits.slice(0,decimal)+'.'+digits.slice(decimal);
}

// 把整数/小数 ISK 字符串换成带单位的写法（精确，不丢位）：150000000000 → 150b，1500000000000 → 1.5t，123456 → 123,456
export function formatBudget(value){
 let raw;try{raw=collateralBudget(true,value);}catch{return null;}
 const [int,frac='']=raw.split('.'),digits=(int.replace(/^0+(?=\d)/,'')),dec=frac.replace(/0+$/,'');
 for(const [unit,places] of [['t',12],['b',9],['m',6]]){if(digits.length>places&&!dec){const head=digits.slice(0,-places),tail=digits.slice(-places).replace(/0+$/,'');return head+(tail?'.'+tail:'')+unit;}}
 return Number(digits).toLocaleString('en-US')+(dec?'.'+dec:'');
}
