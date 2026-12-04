// Price-structure breakout and retest. Both execution and replay use only completed hourly candles.
export const BOX_RETEST='BOX_RETEST';
export const BOX_RETEST_LABEL='박스 리테스트';
export const BOX_HOUR=3_600_000;
export const BOX_LOOKBACK=640;
export const BOX_SIGNAL_MAX_AGE=5*60_000;
export const BOX_HOLD_HOURS=48;
export const BOX_RISK_PCT=0.25;
export const BOX_LEVERAGE=2;
export const BOX_MAX_OPEN=3;
export const BOX_MIN_NET_RR=1.5;
export const BOX_SYMBOLS=Object.freeze('BTC ETH SOL BNB XRP DOGE ADA AVAX LINK SUI PONS USELESS DEXE MARSCOIN FIGHT EVAA CLO SIREN'.split(' ').map(s=>s+'USDT'));
const RETEST_HOURS=8;

function candle(r){
 const [at,open,high,low,close]=r.map(Number);
 return {at,open,high,low,close,end:at+BOX_HOUR};
}

function aggregate(rows,hours){
 const width=hours*BOX_HOUR, bars=[];
 for(let i=0;i<=rows.length-hours;i++){
  const first=rows[i];
  if(first.at%width!==0||rows[i+hours-1].at!==first.at+width-BOX_HOUR)continue;
  const group=rows.slice(i,i+hours);
  bars.push({...first,high:Math.max(...group.map(b=>b.high)),low:Math.min(...group.map(b=>b.low)),close:group.at(-1).close,end:first.at+width});
  i+=hours-1;
 }
 return bars;
}

function pivots(bars){
 const points=[];
 for(let i=2;i<bars.length-2;i++){
  const b=bars[i],neighbors=bars.slice(i-2,i+3).filter(x=>x!==b);
  if(neighbors.every(x=>x.high<=b.high)&&neighbors.some(x=>x.high<b.high))points.push({price:b.high,at:b.at,type:'high'});
  if(neighbors.every(x=>x.low>=b.low)&&neighbors.some(x=>x.low>b.low))points.push({price:b.low,at:b.at,type:'low'});
 }
 return points;
}

function atr(bars){
 if(bars.length<15)return 0;
 return bars.slice(-14).reduce((sum,b,i)=>sum+Math.max(b.high-b.low,Math.abs(b.high-bars.at(i-15).close),Math.abs(b.low-bars.at(i-15).close)),0)/14;
}

function edge(points,type,tolerance,price){
 const levels=points.filter(p=>p.type===type&&(type==='high'?p.price>=price:p.price<=price));
 const groups=levels.map(p=>levels.filter(q=>Math.abs(q.price-p.price)<=tolerance/2))
  .filter(g=>g.length>=2&&g.at(-1).at-g[0].at>=8*BOX_HOUR)
  .map(g=>({price:type==='high'?Math.max(...g.map(x=>x.price)):Math.min(...g.map(x=>x.price)),anchors:g}));
 return groups.sort((a,b)=>Math.abs(a.price-price)-Math.abs(b.price-price)||b.anchors.length-a.anchors.length)[0];
}

function breakout(history,bar){
 // The 4h and daily bars used here closed before the breakout candle opened.
 const four=aggregate(history,4), daily=aggregate(history,24);
 const a=atr(four), shortAtr=atr(history);
 if(!(a>0&&shortAtr>0)||four.length<40)return null;
 const price=history.at(-1).close, recent=pivots(four.slice(-42));
 const upper=edge(recent,'high',a*.75,price), lower=edge(recent,'low',a*.75,price);
 if(!upper||!lower)return null;
 const width=upper.price-lower.price;
 if(width<a*1.8||width>a*9)return null;
 const direction=bar.close>upper.price+a*.08?'LONG':bar.close<lower.price-a*.08?'SHORT':null;
 if(!direction)return null;
 const long=direction==='LONG',level=long?upper.price:lower.price;
 const levels=[...pivots(four),...pivots(daily)];
 const candidates=levels.filter(p=>long?p.type==='high'&&p.price>level+a*.35:p.type==='low'&&p.price<level-a*.35)
  .sort((x,y)=>Math.abs(x.price-level)-Math.abs(y.price-level));
 const target=candidates[0]?.price??level+(long?width:-width);
 return {direction,level,target,targetSource:candidates[0]??null,atr:shortAtr,upper,lower,breakoutAt:bar.end};
}

function retest(setup,bar){
 const long=setup.direction==='LONG',dir=long?1:-1,extreme=long?bar.low:bar.high;
 const depth=dir*(extreme-setup.level);
 if(depth<-.55*setup.atr||dir*(bar.close-setup.level)<0)return {invalid:true};
 if(depth>.18*setup.atr||dir*(bar.close-setup.level)<.04*setup.atr)return null;
 const stop=(long?Math.min(extreme,setup.level):Math.max(extreme,setup.level))-dir*.18*setup.atr;
 if(!(stop>0&&setup.target>0&&dir*(setup.target-bar.close)>0))return {invalid:true};
 return {...setup,entry:bar.close,stop,barAt:bar.end,extreme};
}

export function boxRetestSignal(rows,now){
 const bars=rows.slice(-(BOX_LOOKBACK+RETEST_HOURS+1)).map(candle).filter(b=>b.end<=now);
 if(bars.length<180)return null;
 if(bars.some((b,i)=>![b.at,b.open,b.high,b.low,b.close].every(Number.isFinite)||b.low<=0||
   b.low>Math.min(b.open,b.close)||b.high<Math.max(b.open,b.close)||(i>0&&b.at!==bars[i-1].end)))return null;
 const current=bars.at(-1);
 for(let i=bars.length-2;i>=bars.length-1-RETEST_HOURS;i--){
  const setup=breakout(bars.slice(Math.max(0,i-BOX_LOOKBACK),i),bars[i]);
  if(!setup)continue;
  // The first accepted retest consumes the breakout. A failed retest invalidates it.
  for(let j=i+1;j<bars.length;j++){
   const outcome=retest(setup,bars[j]);
   if(!outcome)continue;
   if(!outcome.invalid&&bars[j]===current)return outcome;
   break;
  }
 }
 return null;
}

// One scanner per testnet executor. An overlapping ordinary scan can retry until this hour's signal expires.
export function createBoxRetestScanner({candles,submit,isActive,now=Date.now,onError=()=>{}}){
 let hour=null,pending=[],seen=new Set(),running=false;
 return async function scan(){
  const time=now(),close=Math.floor(time/BOX_HOUR)*BOX_HOUR;
  if(running||!isActive()||time-close>BOX_SIGNAL_MAX_AGE)return;
  running=true;
  try{
   if(hour!==close){hour=close;pending=[];seen=new Set()}
   const symbols=BOX_SYMBOLS.filter(s=>!seen.has(s));
   for(const symbol of symbols){
    if(!isActive()||now()-close>BOX_SIGNAL_MAX_AGE)break;
    try{
     const rows=await candles(symbol);
     if(!rows.some(r=>Number(r[0])===close-BOX_HOUR))continue;
     const signal=boxRetestSignal(rows,now());
     if(signal?.barAt===close)pending.push({...signal,symbol});
     seen.add(symbol);
    }catch(e){onError(symbol,e)}
   }
   while(pending.length&&isActive()&&now()-close<=BOX_SIGNAL_MAX_AGE){
    const result=await submit(pending[0]);
    if(result?.reason==='SCAN_BUSY')break;
    pending.shift();
   }
  }finally{running=false}
 };
}
