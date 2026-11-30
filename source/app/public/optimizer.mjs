// Reward mode: priority reward, reward, volume. Volume mode: volume, reward.
export function optimize(input,capacities,{group=false,priority='',objective='reward',timeLimit=4000,nodeLimit=1500000}={}){
  if(!['reward','volume'].includes(objective))throw Error('不支持的装箱目标');
  const volumeFirst=objective==='volume';if(volumeFirst)priority='';
  const objectiveScore=(p,r,v)=>volumeFirst?[0,v,r]:[p,r,v];
  if(!capacities.length||capacities.length>16||capacities.some(x=>!Number.isFinite(x)||x<=0))throw Error('船数须为 1–16，容量须为正数');
  const rows=input.map((c,i)=>({...c,index:i}));
  if(rows.some(c=>!Number.isFinite(c.volume)||c.volume<=0||!Number.isFinite(c.reward)||c.reward<0))throw Error('体积须为正数，奖励须为非负数');
  const items=rows.filter(c=>c.volume<=Math.max(...capacities)).sort((a,b)=>volumeFirst?b.volume-a.volume||b.reward-a.reward:(Number(b.system===priority)-Number(a.system===priority))||b.reward/b.volume-a.reward/a.volume||b.volume-a.volume);
  const ships=capacities.map(capacity=>({capacity,used:0,system:null,contracts:[]}));
  let best={score:[0,0,0],ships:ships.map(s=>({...s,contracts:[]}))},nodes=0,complete=true;
  const start=performance.now(),memo=new Map();
  const score=()=>{let p=0,r=0,v=0;for(const s of ships)for(const c of s.contracts){r+=c.reward;v+=c.volume;if(priority&&c.system===priority)p+=c.reward;}return objectiveScore(p,r,v);};
  const greater=(a,b)=>{for(let i=0;i<3;i++){if(a[i]>b[i])return true;if(a[i]<b[i])return false;}return false;};
  const save=()=>{const sc=score();if(greater(sc,best.score))best={score:sc,ships:ships.map(s=>({...s,contracts:[...s.contracts]}))};};
  // A feasible incumbent remains available even when exact search reaches its limit.
  for(const c of items){const choices=ships.filter(s=>s.used+c.volume<=s.capacity&&(!group||!s.system||s.system===c.system)).sort((a,b)=>(a.capacity-a.used)-(b.capacity-b.used));if(choices[0]){const s=choices[0];s.used+=c.volume;s.system=c.system;s.contracts.push(c);}}
  save();for(const s of ships){s.used=0;s.system=null;s.contracts=[];}
  const suffix=Array(items.length+1).fill(0);for(let i=items.length-1;i>=0;i--)suffix[i]=suffix[i+1]+items[i].reward;
  const suffixVolume=Array(items.length+1).fill(0);for(let i=items.length-1;i>=0;i--)suffixVolume[i]=suffixVolume[i+1]+items[i].volume;
  let boundRoom=capacities.reduce((a,b)=>a+b,0),rewardUpperBound=0;
  for(const c of [...items].sort((a,b)=>b.reward/b.volume-a.reward/a.volume)){const amount=Math.min(boundRoom,c.volume);rewardUpperBound+=amount*c.reward/c.volume;boundRoom-=amount;if(boundRoom<=0)break;}
  function search(i,p,r,v){
    if(++nodes%256===0&&(performance.now()-start>timeLimit||nodes>nodeLimit)){complete=false;return;}
    if(!complete)return;
    if(i===items.length){save();return;}
    const free=ships.reduce((n,s)=>n+s.capacity-s.used,0);
    // Fractional knapsack gives an optimistic reward upper bound ignoring bins/groups.
    let room=free,extra=0;const tail=items.slice(i).sort((a,b)=>b.reward/b.volume-a.reward/a.volume);
    for(const c of tail){const amount=Math.min(room,c.volume);extra+=amount*c.reward/c.volume;room-=amount;if(room<=0)break;}
    let priorityExtra=0;if(priority)for(const c of tail)if(c.system===priority)priorityExtra+=c.reward;
    const rewardBound=r+Math.min(suffix[i],extra)+Math.max(0.000001,Math.abs(r+extra)*Number.EPSILON*items.length*8);
    const volumeBound=v+Math.min(free,suffixVolume[i])+Math.max(0.00000001,Math.abs(v+free)*Number.EPSILON*items.length*8);
    const upper=volumeFirst?[0,volumeBound,rewardBound]:[p+priorityExtra,rewardBound,v+free];
    if(greater(best.score,upper))return;
    const key=i+'|'+ships.map(s=>(s.capacity-s.used)+':'+(group?s.system:'')).sort().join('|');
    const previous=memo.get(key),current=objectiveScore(p,r,v);if(previous&&!greater(current,previous))return;
    if(memo.size<150000)memo.set(key,current);
    const c=items[i],seen=new Set();
    for(const s of ships){
      const signature=(s.capacity-s.used)+':'+(group?s.system:'');if(seen.has(signature))continue;seen.add(signature);
      if(s.used+c.volume>s.capacity||(group&&s.system&&s.system!==c.system))continue;
      const old=s.system;s.used+=c.volume;s.system=c.system;s.contracts.push(c);
      search(i+1,p+(priority&&c.system===priority?c.reward:0),r+c.reward,v+c.volume);
      s.contracts.pop();s.used-=c.volume;s.system=old;
    }
    search(i+1,p,r,v);
  }
  // Deep recursive inputs are handled by the feasible heuristic, with explicit disclosure.
  if(items.length<=150)search(0,0,0,0);else complete=false;
  const assigned=new Set(best.ships.flatMap(s=>s.contracts.map(c=>c.index)));
  const reward=volumeFirst?best.score[2]:best.score[1],volume=volumeFirst?best.score[1]:best.score[2];
  return {ships:best.ships,unassigned:rows.filter(c=>!assigned.has(c.index)),reward,volume,complete,nodes,elapsed:performance.now()-start,rewardUpperBound:Math.max(reward,rewardUpperBound),priority,objective,reason:complete?'proved':items.length>150?'large-input':'search-limit'};
}
