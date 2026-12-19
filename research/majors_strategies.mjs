// BTC/ETH strategy candidates (user 2026-12-19 "비트코인과 이더리움도 매매를 하고 싶은데 단타가 아니더라도"): one position per
// coin, decided on closed 1H / 4H candles, filled at the next 5m open and walked on 5m candles (stops, time exits, funding).
// Research only: no keys, no account, no orders.
//
// Fill rules (the same kind as backtest.mjs): entry and exit at the open of the first 5m candle after the decision candle
// closes; a 5m candle that reaches the stop exits at the stop, or at its open when it opened beyond it; taker fee + slippage +
// half the spread on every fill (scalp_executor SCALP_EXEC_COSTS); funding from Binance's own funding history on the position's
// notional at each funding time it is held over. Size: a fixed notional (notionalMult x capital, no compounding).
const HOUR=3_600_000,DAY=86_400_000,KST=9*HOUR,M5=300_000;
export const MAJORS_COSTS=Object.freeze({takerRate:.0006,slippageBps:2,spreadBps:1});
export const sideCost=(c=MAJORS_COSTS)=>c.takerRate+(c.slippageBps+c.spreadBps/2)/1e4;
export const kstDayIdx=t=>Math.floor((t+KST)/DAY);
export const kstDayOf=i=>new Date(i*DAY).toISOString().slice(0,10);

// ---- Indicators on closes --------------------------------------------------------------------------------------------------
export function emaArr(xs,n){const out=new Array(xs.length).fill(null),k=2/(n+1);let e=null,s=0;
 for(let i=0;i<xs.length;i++){if(i<n-1){s+=xs[i];continue}if(i===n-1){s+=xs[i];e=s/n}else e=xs[i]*k+e*(1-k);out[i]=e}return out}
export function smaArr(xs,n){const out=new Array(xs.length).fill(null);let s=0;for(let i=0;i<xs.length;i++){s+=xs[i];if(i>=n)s-=xs[i-n];if(i>=n-1)out[i]=s/n}return out}
export function atrArr(rows,n=14){const out=new Array(rows.length).fill(null);let a=null,s=0;
 for(let i=1;i<rows.length;i++){const [, ,h,l]=rows[i],pc=rows[i-1][4],tr=Math.max(h-l,Math.abs(h-pc),Math.abs(l-pc));
  if(i<=n){s+=tr;if(i===n){a=s/n;out[i]=a}}else{a=(a*(n-1)+tr)/n;out[i]=a}}return out}
export function rsiArr(xs,n=14){const out=new Array(xs.length).fill(null);if(xs.length<=n)return out;let g=0,l=0;
 for(let i=1;i<=n;i++){const d=xs[i]-xs[i-1];if(d>0)g+=d;else l-=d}g/=n;l/=n;out[n]=l===0?100:100-100/(1+g/l);
 for(let i=n+1;i<xs.length;i++){const d=xs[i]-xs[i-1];g=(g*(n-1)+Math.max(d,0))/n;l=(l*(n-1)+Math.max(-d,0))/n;out[i]=l===0?100:100-100/(1+g/l)}return out}
const rollMax=(xs,n,i)=>{let m=-Infinity;for(let j=Math.max(0,i-n+1);j<=i;j++)if(xs[j]>m)m=xs[j];return m};
const rollMin=(xs,n,i)=>{let m=Infinity;for(let j=Math.max(0,i-n+1);j<=i;j++)if(xs[j]<m)m=xs[j];return m};

// ---- Strategies: decide(i, pos) on the decision candle i (closed); pos = {side, entry, entryIdx} or null ---------------------
// last = how the previous position ended ({stopped, stoppedSide}) while flat. Returns {side: 1 | -1 | 0, stop?} for the position wanted from the next candle; omitted stop keeps the current one.
export const MAJORS_STRATEGIES=Object.freeze({
 ema:{label:'4시간 추세 추종 (EMA 교차)',interval:'4h',make(rows,{fast=20,slow=50,longOnly=false,atrStop=0,trail=false}={}){
  const c=rows.map(r=>r[4]),f=emaArr(c,fast),s=emaArr(c,slow),a=atrArr(rows,14);let stop=null;
  return (i,pos,last)=>{
   if(f[i]===null||s[i]===null)return {side:0};
   const want=f[i]>s[i]?1:longOnly?0:-1;
   if(!pos&&last?.stopped&&last.stoppedSide===want)return {side:0}; // stopped out: wait for the next cross
   if(pos?.side===want){
    // trailing: the stop only moves the trade's way, atrStop x ATR(14) behind the close
    if(trail&&atrStop&&a[i]){const n=c[i]-want*atrStop*a[i];stop=stop===null?n:want>0?Math.max(stop,n):Math.min(stop,n);return {side:want,stop}}
    return {side:want};
   }
   stop=atrStop&&want?c[i]-want*atrStop*a[i]:null;
   return {side:want,stop};
  }}},
 hold:{label:'보유만 (비교용)',interval:'4h',make(rows,{side=1}={}){return ()=>({side})}},
 donchian:{label:'4시간 채널 돌파 (터틀)',interval:'4h',make(rows,{entryN=20,exitN=10,atrStop=2,longOnly=false}={}){
  const h=rows.map(r=>r[2]),l=rows.map(r=>r[3]),c=rows.map(r=>r[4]),a=atrArr(rows,20);
  return (i,pos)=>{
   if(i<entryN+1||a[i]===null)return {side:0};
   const upPrev=rollMax(h,entryN,i-1),dnPrev=rollMin(l,entryN,i-1);
   if(pos?.side===1){if(c[i]<rollMin(l,exitN,i-1))return {side:0};return {side:1}}
   if(pos?.side===-1){if(c[i]>rollMax(h,exitN,i-1))return {side:0};return {side:-1}}
   if(c[i]>upPrev)return {side:1,stop:c[i]-atrStop*a[i]};
   if(!longOnly&&c[i]<dnPrev)return {side:-1,stop:c[i]+atrStop*a[i]};
   return {side:0};
  }}},
 dayBreak:{label:'전날 범위 돌파 (1시간, 그날 안에 정리)',interval:'1h',make(rows,{trendFilter=false,longOnly=false}={}){
  // KST day high / low / mid per day; the 4H-equivalent trend = EMA(200) of 1H closes.
  const byDay=new Map();for(const r of rows){const d=kstDayIdx(r[0]);const x=byDay.get(d);if(!x)byDay.set(d,{h:r[2],l:r[3]});else{x.h=Math.max(x.h,r[2]);x.l=Math.min(x.l,r[3])}}
  const c=rows.map(r=>r[4]),e=emaArr(c,200),traded=new Set();
  return (i,pos)=>{
   const t=rows[i][0],d=kstDayIdx(t),nextDay=kstDayIdx(t+HOUR)!==d,p=byDay.get(d-1);
   if(pos){if(nextDay)return {side:0};return {side:pos.side}}
   if(!p||nextDay||traded.has(d))return {side:0};
   const mid=(p.h+p.l)/2;
   if(c[i]>p.h&&(!trendFilter||(e[i]!==null&&c[i]>e[i]))){traded.add(d);return {side:1,stop:mid}}
   if(!longOnly&&c[i]<p.l&&(!trendFilter||(e[i]!==null&&c[i]<e[i]))){traded.add(d);return {side:-1,stop:mid}}
   return {side:0};
  }}},
 rsi2:{label:'1시간 되돌림 (RSI2, 추세 방향만)',interval:'1h',make(rows,{lo=10,hi=90,maxBars=48,atrStop=3,longOnly=false}={}){
  const c=rows.map(r=>r[4]),r2=rsiArr(c,2),e=emaArr(c,200),s5=smaArr(c,5),a=atrArr(rows,14);
  return (i,pos)=>{
   if(e[i]===null||a[i]===null||r2[i]===null)return {side:0};
   if(pos?.side===1){if(c[i]>s5[i]||i-pos.entryIdx>=maxBars)return {side:0};return {side:1}}
   if(pos?.side===-1){if(c[i]<s5[i]||i-pos.entryIdx>=maxBars)return {side:0};return {side:-1}}
   if(r2[i]<lo&&c[i]>e[i])return {side:1,stop:c[i]-atrStop*a[i]};
   if(!longOnly&&r2[i]>hi&&c[i]<e[i])return {side:-1,stop:c[i]+atrStop*a[i]};
   return {side:0};
  }}},
});

/** The candidates compared (each run on BTC and on ETH). */
export const MAJORS_SPECS=Object.freeze([
 {id:'ema20_50',strategy:'ema',label:'4시간 EMA 20/50 교차 · 롱·숏',params:{fast:20,slow:50}},
 {id:'ema20_50L',strategy:'ema',label:'4시간 EMA 20/50 교차 · 롱만',params:{fast:20,slow:50,longOnly:true}},
 {id:'ema20_50S3',strategy:'ema',label:'4시간 EMA 20/50 · 롱·숏 · ATR 3배 손절',params:{fast:20,slow:50,atrStop:3}},
 {id:'ema50_200',strategy:'ema',label:'4시간 EMA 50/200 교차 · 롱·숏',params:{fast:50,slow:200}},
 {id:'ema50_200L',strategy:'ema',label:'4시간 EMA 50/200 교차 · 롱만',params:{fast:50,slow:200,longOnly:true}},
 {id:'ema50_200T',strategy:'ema',label:'4시간 EMA 50/200 · ATR 4배 추적 손절',params:{fast:50,slow:200,atrStop:4,trail:true}},
 {id:'ema20_50T',strategy:'ema',label:'4시간 EMA 20/50 · ATR 3배 추적 손절',params:{fast:20,slow:50,atrStop:3,trail:true}},
 {id:'ema30_120',strategy:'ema',label:'4시간 EMA 30/120 교차 · 롱·숏',params:{fast:30,slow:120}},
 {id:'ema80_300',strategy:'ema',label:'4시간 EMA 80/300 교차 · 롱·숏',params:{fast:80,slow:300}},
 {id:'don20_10',strategy:'donchian',label:'4시간 20봉 돌파 · 10봉 이탈 청산',params:{entryN:20,exitN:10}},
 {id:'don55_20',strategy:'donchian',label:'4시간 55봉 돌파 · 20봉 이탈 청산',params:{entryN:55,exitN:20}},
 {id:'don20_10L',strategy:'donchian',label:'4시간 20봉 돌파 · 롱만',params:{entryN:20,exitN:10,longOnly:true}},
 {id:'dayBreak',strategy:'dayBreak',label:'전날 고가·저가 돌파 · 그날 정리',params:{}},
 {id:'dayBreakT',strategy:'dayBreak',label:'전날 범위 돌파 · 1시간 EMA200 방향만',params:{trendFilter:true}},
 {id:'rsi2',strategy:'rsi2',label:'1시간 RSI2 되돌림 · 롱·숏',params:{}},
 {id:'rsi2L',strategy:'rsi2',label:'1시간 RSI2 되돌림 · 롱만',params:{longOnly:true}},
 {id:'holdLong',strategy:'hold',label:'(비교) 그냥 롱 보유',params:{side:1},benchmark:true},
 {id:'holdShort',strategy:'hold',label:'(비교) 그냥 숏 보유',params:{side:-1},benchmark:true},
]);

// ---- The walk -------------------------------------------------------------------------------------------------------------
const lowerBound=(rows,t)=>{let lo=0,hi=rows.length;while(lo<hi){const m=(lo+hi)>>1;if(rows[m][0]<t)lo=m+1;else hi=m}return lo};
const INTERVAL={'1h':HOUR,'4h':4*HOUR};

/**
 * One strategy on one coin. m5 / dec: kline rows [t,o,h,l,c,v,...]; funding [[t, rate]]. Trades are opened from fromMs on
 * (the candles before only warm the indicators) and anything open at toMs closes at that candle's open.
 * Returns {trades, days: [[kstDayIdx, change, low, high]] (USD, from the day's start, unrealized included), exposure: 5m bars held}.
 */
export function runStrategy({symbol,m5,dec,interval,decide,funding=[],fromMs,toMs,capitalUSD=625,notionalMult=1,costs=MAJORS_COSTS}){
 const iv=INTERVAL[interval],rate=sideCost(costs),notional=capitalUSD*notionalMult;
 const trades=[],days=new Map();let realized=0,pos=null,held=0;
 let di=0,fi=lowerBound(funding,fromMs);
 const open=(side,price,t,stop,decIdx,target,tag)=>{const qty=notional/price;pos={side,entry:price,qty,entryAt:t,stop:Number.isFinite(stop)?stop:null,target:Number.isFinite(target)?target:null,entryIdx:decIdx,fees:notional*rate,funding:0,tag}};
 const close=(price,t,reason)=>{
  const gross=pos.side*(price-pos.entry)*pos.qty,fees=pos.fees+price*pos.qty*rate,net=gross-fees-pos.funding;
  trades.push({symbol,side:pos.side,qty:pos.qty,entryAt:pos.entryAt,entry:pos.entry,exitAt:t,exit:price,gross,fees,funding:pos.funding,net,reason,holdH:(t-pos.entryAt)/HOUR,...(pos.tag?{tag:pos.tag}:{})});
  realized+=net;const last={stopped:reason==='STOP',stoppedSide:pos.side};pos=null;return last;
 };
 let lastExit=null;
 const mark=(t,lowP,highP,closeP)=>{
  const d=kstDayIdx(t);let x=days.get(d);
  const base=realized+(pos?pos.side*(closeP-pos.entry)*pos.qty-pos.fees-pos.funding:0);
  const worst=pos?realized+pos.side*((pos.side>0?lowP:highP)-pos.entry)*pos.qty-pos.fees-pos.funding:realized;
  const best=pos?realized+pos.side*((pos.side>0?highP:lowP)-pos.entry)*pos.qty-pos.fees-pos.funding:realized;
  x.end=base;x.low=Math.min(x.low,worst);x.high=Math.max(x.high,best);
 };
 // a close after the last marked bar: its day ends at the realized total
 const settle=t=>{const d=kstDayIdx(t);const x=days.get(d)||{end:realized,low:realized,high:realized};x.end=realized;x.low=Math.min(x.low,realized);x.high=Math.max(x.high,realized);days.set(d,x)};
 let start=lowerBound(m5,fromMs);
 // decision candles that closed before the first traded 5m bar are only warm-up.
 while(di<dec.length&&dec[di][0]+iv<=m5[start]?.[0]-iv)di++;
 for(let k=start;k<m5.length;k++){
  const [t,o,h,l,c]=m5[k];
  if(t>=toMs){if(pos){close(o,t,'END');settle(t-1)}break}
  const d=kstDayIdx(t);if(!days.has(d))days.set(d,{end:realized,low:Infinity,high:-Infinity});
  // decisions on every decision candle closed by now (the latest wins; usually one)
  let want=null;
  while(di<dec.length&&dec[di][0]+iv<=t){
   const ctx=pos?{side:pos.side,entry:pos.entry,entryIdx:pos.entryIdx}:null;want={...decide(di,ctx,pos?null:lastExit),idx:di};
   di++;
  }
  if(want){
   const side=want.side|0;
   if(pos&&pos.side!==side){lastExit=close(o,t,side===0?'EXIT':'FLIP')}
   if(!pos&&side!==0){open(side,o,t,want.stop,want.idx,want.target,want.tag);lastExit=null}
   else if(pos&&want.stop!==undefined&&want.stop!==null)pos.stop=want.stop;
  }
  // funding over the bar
  while(fi<funding.length&&funding[fi][0]<t+M5){if(pos&&funding[fi][0]>=pos.entryAt){pos.funding+=pos.side*funding[fi][1]*pos.qty*o}fi++}
  // stop inside the bar (from its open)
  if(pos&&pos.stop!==null){
   const hit=pos.side>0?l<=pos.stop:h>=pos.stop;
   if(hit){const px=pos.side>0?Math.min(o,pos.stop):Math.max(o,pos.stop);lastExit=close(px,t,'STOP')}
  }
  // take-profit (after the stop: a bar reaching both counts as the stop)
  if(pos&&pos.target!==null){
   const hit=pos.side>0?h>=pos.target:l<=pos.target;
   if(hit){const px=pos.side>0?Math.max(o,pos.target):Math.min(o,pos.target);lastExit=close(px,t,'TARGET')}
  }
  if(pos)held++;
  mark(t,l,h,c);
 }
 if(pos){const r=m5[m5.length-1];close(r[4],r[0],'DATA_END');settle(r[0])}
 // days: change from the day's start (end of the day before), low / high from the day's start
 const out=[];let prev=0;
 for(const [d,x] of [...days.entries()].sort((a,b)=>a[0]-b[0])){if(!Number.isFinite(x.low))continue;out.push([d,x.end-prev,Math.min(0,x.low-prev),Math.max(0,x.high-prev)]);prev=x.end}
 return {trades,days:out,exposureBars:held};
}

// ---- Metrics --------------------------------------------------------------------------------------------------------------
const r2=v=>Number.isFinite(v)?+v.toFixed(2):null;
export function mergeDays(list){const by=new Map();for(const days of list)for(const [d,ch,lo,hi] of days){const x=by.get(d)||[d,0,0,0];x[1]+=ch;x[2]+=lo;x[3]+=hi;by.set(d,x)}
 return [...by.values()].sort((a,b)=>a[0]-b[0])}
/** Trades and day rows between fromIdx and toIdx (KST day indexes): net, drawdown on the intraday lows, worst day, fees, funding. */
export function metrics({trades,days,C,fromIdx=-Infinity,toIdx=Infinity,bars=null}){
 const tr=trades.filter(x=>{const d=kstDayIdx(x.exitAt);return d>=fromIdx&&d<toIdx});
 let eq=0,peak=0,dd=0,worst=0,worstDay=null,lossDays=0,n=0;
 for(const [d,ch,lo,hi] of days){if(d<fromIdx||d>=toIdx)continue;n++;
  if(eq+lo-peak<dd)dd=eq+lo-peak;if(eq+hi>peak)peak=eq+hi;eq+=ch;if(eq>peak)peak=eq;
  if(ch<worst){worst=ch;worstDay=kstDayOf(d)}if(ch<0)lossDays++}
 const sum=(f)=>tr.reduce((a,x)=>a+f(x),0),wins=tr.filter(x=>x.net>0),gw=sum(x=>x.net>0?x.net:0),gl=-sum(x=>x.net<0?x.net:0);
 const net=sum(x=>x.net),gross=sum(x=>x.gross),fees=sum(x=>x.fees),funding=sum(x=>x.funding);
 return {trades:tr.length,winRatePct:tr.length?r2(wins.length/tr.length*100):null,netUSD:r2(net),netPct:r2(net/C*100),
  grossPct:r2(gross/C*100),feesPct:r2(fees/C*100),fundingPct:r2(-funding/C*100),profitFactor:gl>0?r2(gw/gl):(gw>0?99.9:null),
  mddPct:r2(dd/C*100),worstDayPct:r2(worst/C*100),worstDay,lossDays,days:n,avgHoldH:tr.length?r2(sum(x=>x.holdH)/tr.length):null,
  maxLossPct:r2(Math.min(0,...tr.map(x=>x.net))/C*100)};
}
/** Day buckets by BTC's KST day conditions (long_backtest btcDayConditions): the strategy's change on those days. */
export function byCondition(days,conds,C,tests){
 const byDay=new Map(days.map(d=>[kstDayOf(d[0]),d]));const out={};
 for(const {key,label,test} of tests){let n=0,net=0,worst=0;for(const c of conds){if(!test(c))continue;const d=byDay.get(c.day);n++;if(d){net+=d[1];if(d[1]<worst)worst=d[1]}}
  out[key]={label,days:n,netPct:r2(net/C*100),worstDayPct:r2(worst/C*100)}}
 return out;
}
