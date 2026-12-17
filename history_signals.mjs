// Pure research. Both venues arrive in [openMs,open,high,low,close,baseVolume,quoteVolume,takerBuyBase?].
// No journal is consulted. Index 6 is converted to close time only for the existing strategy functions.
import {BAR,DAY,KST} from './gate_history.mjs';
import {barColumns,detectSymbolSignals,trendReader} from './long_backtest.mjs';
import {scoreScalpSetup} from './scalp_reversal.mjs';
import {zoneBook,zoneTouches,zoneSpanMs,zoneTagFields} from './backtest.mjs';
import {strongZones,atrPct} from './scalp_ladder.mjs';
import {scalpAdaptiveLeverage} from './scalp_executor.mjs';
import {sessionOfTs} from './daily_backtest.mjs';

export const HOUR=3600000;
export function lowerBound(rows,time){
 let a=0,b=rows.length;
 while(a<b){const m=(a+b)>>>1;if(rows[m][0]<time)a=m+1;else b=m}
 return a;
}
export function usableBars(rows,step,asset,stats={}){
 const out=[];
 for(const r of rows){
  const [t,o,h,l,c,v,q]=r;
  if(!Number.isSafeInteger(t)||t%step||!(o>0&&c>0&&l>0&&h>=Math.max(o,c)&&l<=Math.min(o,c)&&v>=0&&q>=0)
    ||![o,h,l,c,v,q].every(Number.isFinite))throw Error('BAD_CANDLE_'+asset.symbol);
  if(t<(asset.onboardDate??0)-step+1||t>=(asset.deliveryDate??Infinity)){stats.outside=(stats.outside||0)+1;continue}
  if(!(v>0&&q>0)){stats.inactive=(stats.inactive||0)+1;continue}
  const prev=out.at(-1);
  if(prev&&prev[0]>t)throw Error('UNSORTED_CANDLE');
  if(prev?.[0]===t){if(r.some((a,i)=>a!==prev[i]))throw Error('CONFLICTING_CANDLE');continue}
  out.push(r);
 }
 return out;
}
export function closedSeries(rows,step){
 return rows.map(([t,o,h,l,c,v])=>[t,o,h,l,c,v,t+step-1]);
}
export function hoursFromBars(rows){
 const out=[];let a=null,n=0;
 for(const [t,o,h,l,c,v] of rows){
  if(t%HOUR===0){a=[t,o,h,l,c,v,t+HOUR-1];n=1;continue}
  if(!a||t!==a[0]+n*BAR){a=null;continue}
  a[2]=Math.max(a[2],h);a[3]=Math.min(a[3],l);a[4]=c;a[5]+=v;
  if(++n===12){out.push(a);a=null}
 }
 return out;
}
const side=dir=>dir==='LONG'?1:-1;
const change=(a,b)=>a>0&&b>0?100*(a/b-1):null;
const completed=(rows,t,step)=>lowerBound(rows,t-step+1);
function trailing(rows,t,step,n){
 const k=completed(rows,t,step);
 return k>n&&t-rows[k-1][0]<step*2&&rows[k-1][0]-rows[k-n-1][0]===n*step?change(rows[k-1][4],rows[k-n-1][4]):null;
}
function corr(rows,btc,t){
 const a=completed(rows,t,HOUR),b=completed(btc,t,HOUR);
 if(a<25||b<25||rows[a-1][0]!==btc[b-1][0]||rows[a-1][0]-rows[a-25][0]!==24*HOUR||btc[b-1][0]-btc[b-25][0]!==24*HOUR)return null;
 let x=0,y=0,xy=0,xx=0,yy=0;
 for(let i=1;i<=24;i++){
  const u=rows[a-i][4]/rows[a-i-1][4]-1,v=btc[b-i][4]/btc[b-i-1][4]-1;
  x+=u;y+=v;xx+=u*u;yy+=v*v;xy+=u*v;
 }
 const d=(xx-x*x/24)*(yy-y*y/24);
 return d>0?(xy-x*y/24)/Math.sqrt(d):null;
}
// Estimate trailing notional only from bars closed before the entry. A missing
// bar contributes no volume. Never extrapolate the candidate's next candle.
export function quoteDay(rows,at){
 let total=0;
 for(let j=lowerBound(rows,at-DAY);j<rows.length&&rows[j][0]<at;j++)total+=rows[j][6];
 return total;
}
export function quoteContext(rows,at){
 const end=lowerBound(rows,at);
 if(end<12||rows[end-12][0]!==at-HOUR||rows[end-1][0]!==at-BAR)return {flow:null,turnover:null};
 let q=0,buy=0,vol=0,flowOk=true;
 for(let i=end-12;i<end;i++){
  const r=rows[i];q+=r[6];
  if(i<end-3)continue;
  if(!Number.isFinite(r[7])||r[7]<0||r[7]>r[5]+1e-7)flowOk=false;
  else{buy+=r[7];vol+=r[5]}
 }
 return {flow:flowOk&&vol>0?2*buy/vol-1:null,turnover:q/12};
}
function context(rows,asset){
 const h4=closedSeries(usableBars(rows.h4,4*HOUR,asset),4*HOUR);
 const d1=closedSeries(usableBars(rows.day,DAY,asset),DAY);
 const trend=trendReader(h4);
 const book4=zoneBook(h4,{symbol:asset.symbol,interval:'4h',tickSize:asset.tick});
 const book1=zoneBook(d1,{symbol:asset.symbol,interval:'1d',tickSize:asset.tick});
 const zoneMemo=new Map();
 return {d1,h4,trend,book4,book1,zones(t,dir){
  const k=completed(h4,t,4*HOUR),j=completed(d1,t,DAY),key=dir+k+'_'+j;
  if(!zoneMemo.has(key)){
   // Keep the levels used by ladderNextAdd; omit costly profile diagnostics from the replay.
   const list=strongZones({zones4h:book4(t),zones1d:book1(t),rows4h:h4.slice(Math.max(0,k-180),k),direction:dir});
   zoneMemo.set(key,list.map(z=>({low:z.low,high:z.high,tf:z.tf,why:z.why})));
  }
  return zoneMemo.get(key);
 }};
}
export function makePrices(rows,start,end,step=BAR){
 const n=(end-start)/step;
 if(!Number.isSafeInteger(n)||n<1)throw Error('BAD_PRICE_RANGE');
 const o=new Float64Array(n),h=new Float64Array(n),l=new Float64Array(n),c=new Float64Array(n);
 const delta=new Int16Array(n).fill(-32768);
 for(const r of rows){
  const i=(r[0]-start)/step;if(i<0||i>=n)continue;
  o[i]=r[1];h[i]=r[2];l[i]=r[3];c[i]=r[4];
  if(Number.isFinite(r[7])&&r[5]>0&&r[7]>=0&&r[7]<=r[5])delta[i]=Math.round(10000*(2*r[7]/r[5]-1));
 }
 return {start,end,o,h,l,c,delta};
}
export function lastSettled(funding,t){
 // A settlement timestamp at the opening boundary cannot be an input to that same order.
 const i=lowerBound(funding,t)-1;
 return i>=0&&t-funding[i][0]<=12*HOUR?funding[i][1]:null;
}
const signOfTrend=t=>t==='up'?1:t==='down'?-1:0;
function markSignal(r,market,btc,rows,h1,ctx,detect,config,rank){
 const {direction,at,evidence}=r,d=side(direction);
 const score=scoreScalpSetup({direction,evidence,trend4h:r.trend4h,btcTrend4h:r.btcTrend4h,netRR:r.plan.netRR,config});
 // None of the rescores in this study can raise an original score. Keep lower scores for diagnostic buckets.
 if(score.score<60)return null;
 const i=(at-market.start)/BAR,entry=market.o[i];
 if(!(entry>0))return null;
 const lev=scalpAdaptiveLeverage({atr:r.atr,price:entry,baseLeverage:config.leverage,config:{adaptiveLeverage:config.adaptiveLeverage}});
 const idx=completed(h1,at,HOUR);
 const atr=idx>=15&&h1[idx-1][0]-h1[idx-15][0]===14*HOUR?atrPct(h1.slice(idx-15,idx),{now:at}):null;
 const touch=zoneTagFields(zoneTouches({zones4h:ctx.book4,zones1d:ctx.book1,det:r,now:at,moveSpanMs:zoneSpanMs(detect.settings,'5m')}));
 const {flow,turnover}=quoteContext(rows,at);
 const session=sessionOfTs(at),weekday=new Date(at+KST).getUTCDay();
 const hour=trailing(h1,at,HOUR,1),daily=trailing(ctx.d1,at,DAY,1),btcHour=trailing(btc.hour,at,HOUR,1);
 const btcDay=trailing(btc.day,at,DAY,1),btcMonth=trailing(btc.day,at,DAY,30);
 const prev=market.c[i-1],hi=market.h[i-1],lo=market.l[i-1];
 return {market,at,i,symbol:r.symbol,direction,d,score:score.score,points:score.breakdown,lev,atr,session,weekend:weekday===0||weekday===6,
  move:evidence.movePct,vol:evidence.climaxVolumeRatio,rr:r.plan.netRR,flow,turnover,
  trend:signOfTrend(r.trend4h),btcTrend:signOfTrend(r.btcTrend4h),knownTrend:r.trend4h!=null,knownBtc:r.btcTrend4h!=null,
  hourly:hour,daily,btcHour,btcDay,btcMonth,correlation:corr(h1,btc.hour,at),rank,
  body:prev>0&&hi>lo?d*(prev-market.o[i-1])/(hi-lo):0,
  zone:touch.atZone,zoneKnown:touch.atZone4h!=null&&touch.atZone1d!=null,rate:lastSettled(market.funding,at)};
}

/** Precompute a chronological split. source.bars(segment,start,end) must return closed 5m data,
 * source.context(symbol) -> {h4,day,funding}. Funding rows use [settlementMs,decimalRate,markPrice?].
 * Ranking membership is external, frozen BEFORE reading the trading month. */
export async function buildHistoryTape({source,manifest,assets,from,to,detect,config,project,onProgress=()=>{},shouldPause=()=>false}){
 const index=new Map(assets.map(a=>[a.symbol,a])),events=[];
 const stats={symbols:0,segments:0,eligibleBars:0,observedBars:0,missingSegments:0,rawSignals:0,noFunding:0,rawInactive:0};
 const ranks=new Map(manifest.months.map(m=>[m.month,new Map(m.symbols.map((s,i)=>[s,i+1]))]));
 const set=manifest.segments.filter(x=>x.to>from&&x.from<to).sort((a,b)=>Number(b.symbol==='BTCUSDT')-Number(a.symbol==='BTCUSDT'));
 const btcHours=[];let btc=null;const seen=new Set();
 for(const segment of set){
  if(shouldPause())throw Object.assign(Error('PAUSED'),{code:'PAUSED'});
  const symbol=segment.symbol,asset=index.get(symbol);
  if(!asset)throw Error('MISSING_CONTRACT_'+symbol);
  const a=Math.max(segment.from,from),b=Math.min(segment.to,to),start=a-2*DAY,end=b+DAY;
  const issues={},rows=usableBars(await source.bars(segment,start,end),BAR,asset,issues);
  const obs=lowerBound(rows,b)-lowerBound(rows,a);
  stats.rawInactive+=issues.inactive||0;stats.eligibleBars+=(b-a)/BAR;stats.observedBars+=obs;stats.segments++;
  if(!obs){stats.missingSegments++;continue}
  seen.add(symbol);
  const extra=await source.context(symbol),ctx=context(extra,asset),hour=hoursFromBars(rows);
  const funding=extra.funding||[];
  if(!funding.length)stats.noFunding++;
  if(symbol==='BTCUSDT'){
   btcHours.push(...hour);
   btc={trend:ctx.trend,hour:btcHours,day:ctx.d1};
  }
  if(!btc)throw Error('BTC_REFERENCE_MISSING');
  const cols=barColumns(rows.length);for(const r of rows)cols.push(r);
  const raw=detectSymbolSignals({symbol,cols,from:a,to:b,detect,trendAt:ctx.trend,btcTrendAt:btc.trend});
  stats.rawSignals+=raw.length;
  if(raw.length){
   const market={...makePrices(rows,start,end),asset,funding,zones:ctx.zones,trend:ctx.trend};
   for(const r of raw){
    const rank=ranks.get(new Date(r.at).toISOString().slice(0,7))?.get(symbol);
    if(!rank)throw Error('OUTSIDE_UNIVERSE');
    const sig=markSignal(r,market,btc,rows,hour,ctx,detect,config,rank);
    if(sig){
     if(config.quoteDay)sig.quoteDay=quoteDay(rows,sig.at);
     const result=project?project(sig):sig;
     if(result)events.push(result);
    }
   }
  }
  if(stats.segments%10===0){onProgress({phase:'SIGNALS',done:stats.segments,total:set.length,events:events.length});await new Promise(r=>setImmediate(r))}
 }
 stats.symbols=seen.size;
 events.sort((a,b)=>a.at-b.at||a.rank-b.rank||a.symbol.localeCompare(b.symbol));
 return {from,to,stats,events};
}
