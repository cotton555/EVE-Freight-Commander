// 合同体积显示：与 EVE 客户端合同列表一致——最多 2 位小数，去掉末尾的 0，千分位逗号。
// 游戏实测：101,000 m³ · 93,168.03 m³ · 205.4 m³ · 1,649.01 m³ · 40 m³ · 0.01 m³
// 舍入按浮点数的精确二进制值（同 Python/toFixed）；恰好落在中点（如 x.125）时取偶数，同 Python。
export function vol(n){
 const x=Number(n)||0,a=Math.abs(x),q=a*200; // 乘 200 = 乘 8 再乘 25，中点判断足够精确
 let s;
 if(Number.isInteger(a*8)&&Number.isInteger(q)&&q%2===1){const t=Math.floor(a*100);s=((t%2===0?t:t+1)/100).toFixed(2);}
 else s=a.toFixed(2);
 let [int,dec]=s.split('.');
 dec=dec.replace(/0+$/,'');
 const sign=x<0&&/[1-9]/.test(s)?'-':'';
 return `${sign}${Number(int).toLocaleString('en-US')}${dec?'.'+dec:''}`;
}

// 装箱求解器会把体积四舍五入到 0.01 再返回；esiVolume 保存 ESI 原值，显示时优先用它，避免二次舍入。
export const esiVol=c=>c?.esiVolume??c?.volume;
