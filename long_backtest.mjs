// Long backtest of the Gate.io real-account scalp (user 2026-12-12 22:15 KST "다른 시장 상황도 넣어주고 또 기간도 매우 길게
// 해줘야 신뢰성이 높지 않을까 해"). Replay only: public Binance USDT-M candles (no keys, no account reads, no orders).
//
// About a year of 5m candles for a fixed list of liquid coins is read once, the 5m reversal signals are found again on
// them with the Gate.io real-account detection settings (scalp_reversal detectScalpReversal, the 2.5 % zone floor as the
// executor), scored with the same 100-point score (coin and BTC 4H trend from 301 4H candles, net RR from the plan
// arithmetic), filtered and sized by the real-account package (daily_backtest prepareReplaySignal / selectReplaySignals)
// and replayed side by side with its ladder, limits and loss cooldown (runExposureReplay). The day stop (scalp_executor
// #liveDayStop: today's closed trades down by X % -> no new entry for the day) is compared at several X and off, and every
// result is split by BTC market condition per KST day (up / down / sideways trend, crash and pump days), by quarter and
// by month.
//
// It runs in its own low-priority child process (scripts/long-backtest.mjs) started by the server once per version
// (LongBacktestJob below), so the live scans and orders never wait on it. LONG_BACKTEST=off turns it off.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawn as nodeSpawn} from 'node:child_process';
import {detectScalpReversal,fourHourTrend,trendAllows} from './scalp_reversal.mjs';
import {selectReplaySignals,runExposureReplay,replayBarRange,curveDays,exposureWindowMetrics,summarizeReplay,replayCapitalUSD} from './daily_backtest.mjs';
import {SCALP_EXEC_COSTS} from './scalp_executor.mjs';

export const LONG_BACKTEST_VERSION=1;
export const LONG_BACKTEST_FILE='long-backtest-state.json';
const MIN=60_000,HOUR=3_600_000,DAY=86_400_000,KST_MS=9*HOUR,BAR=5*MIN,H4=4*HOUR;
export const LONG_BACKTEST_DEFAULTS=Object.freeze({
 days:365,                 // the replayed period, ending at the last KST midnight
 coins:40,                 // the most traded Binance USDT perpetuals now (BTC always in)
 limit:1000,               // candles per read (Binance weight 5)
 gapMs:1000,               // one read a second: about 300 weight a minute of Binance's 2,400
 maxRequests:7000,
 dayStopPcts:Object.freeze([5,10,20,null]), // null = no day stop
 currentDayStopPct:10,     // the real account's SCALP_LIVE_DAILY_REALIZED_LOSS_PCT default
 trendDays:30,trendUpPct:10,trendDownPct:-10,crashPct:-5,pumpPct:5,
 cooldownMs:60*MIN,
});
// Bases that track a currency (no reversal to trade) and are left out of the coin list.
const STABLE=new Set(['USDC','FDUSD','TUSD','BUSD','USDP','DAI','USDE','EUR','PYUSD','USD1','RLUSD','XUSD','BFUSD']);
const num=v=>{const n=Number(v);return Number.isFinite(n)?n:null};
const r2=v=>Number.isFinite(v)?+v.toFixed(2):null,r4=v=>Number.isFinite(v)?+v.toFixed(4):null;
export const kstDay=t=>new Date(t+KST_MS).toISOString().slice(0,10);
const dayStart=day=>Date.parse(`${day}T00:00:00Z`)-KST_MS;
/** The last KST midnight at or before t. */
export const kstMidnight=t=>dayStart(kstDay(t));

// ---- Reads ---------------------------------------------------------------------------------------------------------------
/** A paced public GET on fapi.binance.com: one request every gapMs, network errors and 5xx retried (3 tries), 429 waited
 * (Retry-After, else 60 s; 5 times), 418 / 403 / 451 stop the run (the address is banned or refused there). */
export function binanceGet({fetchFn=globalThis.fetch,base='https://fapi.binance.com',gapMs=LONG_BACKTEST_DEFAULTS.gapMs,timeoutMs=15000,sleep=ms=>new Promise(r=>setTimeout(r,ms)),now=Date.now,maxRequests=LONG_BACKTEST_DEFAULTS.maxRequests,stats={requests:0,failed:0,waits429:0}}={}){
 let next=0;
 const get=async p=>{
  for(let attempt=0,waits=0;;){
   const wait=next-now();if(wait>0)await sleep(wait);
   next=now()+gapMs;
   if(stats.requests>=maxRequests){const e=Error('MAX_REQUESTS');e.code='MAX_REQUESTS';throw e}
   stats.requests++;
   let res;
   const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),timeoutMs);
   try{res=await fetchFn(base+p,{signal:ctrl.signal,headers:{'User-Agent':'SignalLab/1.0','Accept':'application/json'}})}
   catch(e){res=null;stats.failed++;if(++attempt>=3){const x=Error('READ_FAILED');x.code='READ_FAILED';throw x}await sleep(2000*attempt);continue}
   finally{clearTimeout(timer)}
   if(res.status===429){stats.waits429++;if(++waits>5){const e=Error('HTTP_429');e.code='HTTP_429';throw e}const ra=num(res.headers?.get?.('retry-after'));await sleep(Math.min(300,ra&&ra>0?ra:60)*1000);continue}
   if(res.status===418||res.status===403||res.status===451){const e=Error('HTTP_'+res.status);e.code='HTTP_'+res.status;throw e}
   if(!res.ok){stats.failed++;if(++attempt>=3){const e=Error('HTTP_'+res.status);e.code='HTTP_'+res.status;throw e}await sleep(2000*attempt);continue}
   return res.json();
  }
 };
 get.stats=stats;
 return get;
}
/** Candles [openTime, open, high, low, close, volume, closeTime] (numbers) of [startMs, endMs), read page by page. */
export async function readKlines(get,symbol,interval,startMs,endMs,{limit=LONG_BACKTEST_DEFAULTS.limit,onRow}={}){
 const ms={'5m':BAR,'1h':HOUR,'4h':H4}[interval];
 const out=onRow?null:[];
 let from=startMs,last=-Infinity;
 while(from<endMs){
  const q=new URLSearchParams({symbol,interval,startTime:String(from),endTime:String(endMs-1),limit:String(limit)});
  const page=await get('/fapi/v1/klines?'+q);
  if(!Array.isArray(page)||!page.length)break;
  for(const k of page){
   const t=Number(k?.[0]);
   if(!(t>last)||t>=endMs)continue;
   const row=[t,+k[1],+k[2],+k[3],+k[4],+k[5],Number(k[6])];
   if(!row.slice(1,5).every(v=>Number.isFinite(v)&&v>0))continue;
   last=t;if(onRow)onRow(row);else out.push(row);
  }
  const lastT=Number(page.at(-1)?.[0]);
  if(!(lastT>=from))break;
  from=lastT+ms;
  if(page.length<limit&&from>=endMs-ms)break;
 }
 return out;
}

// ---- Bars --------------------------------------------------------------------------------------------------------------
/** A symbol's 5m bars for the replay: open times as Float64, prices as Float32 (24 bytes a bar; a year of 40 coins is about
 * 100 MB). The same reads as daily_backtest PackedBars (length, t, firstT, lastT, indexAtOrAfter, bars), so replayBarRange
 * and the ladder stepper take it as it is. */
export class CompactBars{
 constructor(n=0){this.length=0;this.ts=new Float64Array(n);this.o=new Float32Array(n);this.h=new Float32Array(n);this.l=new Float32Array(n);this.c=new Float32Array(n)}
 static fromColumns(cols,n=cols.t.length){
  const b=new CompactBars(n);b.length=n;
  b.ts.set(cols.t.subarray(0,n));b.o.set(cols.o.subarray(0,n));b.h.set(cols.h.subarray(0,n));b.l.set(cols.l.subarray(0,n));b.c.set(cols.c.subarray(0,n));
  return b;
 }
 t(i){return this.ts[i]}
 get firstT(){return this.length?this.ts[0]:null}
 get lastT(){return this.length?this.ts[this.length-1]:null}
 indexAtOrAfter(t){let lo=0,hi=this.length;while(lo<hi){const m=(lo+hi)>>1;if(this.ts[m]<t)lo=m+1;else hi=m}return lo}
 bars(from=0,to=this.length){
  const a=Math.max(0,from),z=Math.min(this.length,to),out=new Array(Math.max(0,z-a));
  for(let i=a;i<z;i++)out[i-a]={t:this.ts[i],o:this.o[i],h:this.h[i],l:this.l[i],c:this.c[i]};
  return out;
 }
}
/** Growing Float64 columns t o h l c v for one symbol's 5m read (cap = the expected bar count, grown when needed). */
export function barColumns(cap){
 const k=['t','o','h','l','c','v'],cols={n:0};
 for(const x of k)cols[x]=new Float64Array(Math.max(16,cap));
 cols.push=row=>{
  if(cols.n>=cols.t.length)for(const x of k){const g=new Float64Array(cols[x].length*2);g.set(cols[x]);cols[x]=g}
  const i=cols.n++;cols.t[i]=row[0];cols.o[i]=row[1];cols.h[i]=row[2];cols.l[i]=row[3];cols.c[i]=row[4];cols.v[i]=row[5];
 };
 return cols;
}

// ---- Signals -----------------------------------------------------------------------------------------------------------
/** 4H trend at time t from the symbol's 4H rows, as the executor reads it (trendCandles: the last 301 candles, the open one
 * dropped by fourHourTrend): 'up' | 'down' | 'range' | null. Kept per 4H candle. */
export function trendReader(rows4h){
 const rows=Array.isArray(rows4h)?rows4h:[],cache=new Map();
 return t=>{
  let lo=0,hi=rows.length;while(lo<hi){const m=(lo+hi)>>1;if(rows[m][6]<t)lo=m+1;else hi=m}
  if(cache.has(lo))return cache.get(lo);
  const v=lo?fourHourTrend(rows.slice(Math.max(0,lo-300),lo),t):null;
  cache.set(lo,v);return v;
 };
}
/** The executor's TP1 net RR on the entry price (planScalpOrder / buildScalpPlan arithmetic and its Fibonacci shift):
 * the first target set fully beyond the entry, else 0 (the ladder management enters anyway). null: entry at or beyond
 * the stop (the executor skips it, ENTRY_AT_OR_BEYOND_STOP). */
export function replayNetRR(det,entry,costs=SCALP_EXEC_COSTS){
 const dir=det.direction==='LONG'?1:-1,stop=Number(det.stop);
 if(!(dir*(entry-stop)>0))return null;
 const rt=entry*(2*costs.takerRate+(2*costs.slippageBps+Math.max(0,costs.spreadBps||0))/1e4+Math.abs(costs.fundingRate||0));
 const ext=Number(det.evidence?.extreme),org=Number(det.evidence?.origin),mv=dir*(org-ext);
 const sets=[Array.isArray(det.targets)?det.targets:[]];
 if(mv>0)for(const f of [[.5,.618,.786],[.618,.786,1]])sets.push(f.map(x=>ext+dir*x*mv));
 for(const tg of sets)if(tg.length&&tg.every(p=>dir*(p-entry)>0))return +((dir*(tg[0]-entry)-rt)/(Math.abs(entry-stop)+rt)).toFixed(4);
 return 0;
}
/** The 5m reversal signals of one symbol in [from, to), as scan records (the fields daily_backtest prepareReplaySignal reads).
 * Every closed candle is judged once, right after it closes (the executor scans only the candle that has just closed), on
 * the 60 closed candles before it; the zone floor (2.5 %) is tried when the 3.5 % move fails, as the executor does with
 * zoneSignals and the unified score (kind MOVE). The order is the next candle's open. A candle whose last 7 candles never
 * moved the floor cannot pass the move rule and is not judged (a pure speed-up). */
export function detectSymbolSignals({symbol,cols,from,to,detect,trendAt,btcTrendAt=trendAt,costs=SCALP_EXEC_COSTS}){
 const out=[],n=cols.n??cols.t.length,settings=detect.settings||{};
 const main=Number(settings.minMovePct)||3.5,zoneMin=Number(detect.zoneMinMovePct)||2.5;
 const zone=detect.zoneSignals!==false&&main>zoneMin,floor=zone?zoneMin:main,win=(Number(settings.moveWindow)||6)+1;
 const rows=new Array(60);
 for(let i=59;i<n-1;i++){
  const closeT=cols.t[i]+BAR;
  if(closeT<from||closeT>=to||cols.t[i+1]!==closeT||cols.t[i]-cols.t[i-59]!==59*BAR)continue;
  let hi=-Infinity,lo=Infinity;
  for(let k=i-win+1;k<=i;k++){if(cols.h[k]>hi)hi=cols.h[k];if(cols.l[k]<lo)lo=cols.l[k]}
  if(!(lo>0)||(hi-lo)/lo*100<floor)continue;
  for(let k=0;k<60;k++){const j=i-59+k;rows[k]=[cols.t[j],cols.o[j],cols.h[j],cols.l[j],cols.c[j],cols.v[j],cols.t[j]+BAR-1]}
  const at=closeT;
  let d=detectScalpReversal(rows,{symbol,now:at+1000,interval:'5m',settings});
  if(!d.ok&&zone)d=detectScalpReversal(rows,{symbol,now:at+1000,interval:'5m',settings:{...settings,minMovePct:zoneMin}});
  if(!d.ok)continue;
  const entry=cols.o[i+1],netRR=replayNetRR(d,entry,costs);
  if(netRR===null)continue;
  const trend=trendAt(at),btc=symbol==='BTCUSDT'?trend:btcTrendAt(at);
  out.push({symbol,direction:d.direction,at,barAt:d.barAt,kind:'MOVE_REVERSAL',venue:'BINANCE_REPLAY',evidence:d.evidence,atr:d.atr,
   trend4h:trend,btcTrend4h:btc,withTrend:trend===null||trend==='range'?null:trendAllows(d.direction,trend),plan:{entry,netRR}});
 }
 return out;
}

// ---- Market conditions ---------------------------------------------------------------------------------------------------
/** BTC per KST day from its 1H candles: the day's close (the last hour closed by the next KST midnight), its change from
 * the previous day, the change over trendDays, the trend (UP ≥ trendUpPct, DOWN ≤ trendDownPct, else RANGE) and the event
 * (CRASH: the day ≤ crashPct, PUMP: ≥ pumpPct). Days without a close are left out. */
export function btcDayConditions(rows1h,{fromDay,toDay,trendDays=30,trendUpPct=10,trendDownPct=-10,crashPct=-5,pumpPct=5}={}){
 const close=new Map(),hi=new Map(),lo=new Map();
 for(const r of rows1h||[]){const d=kstDay(r[0]);close.set(d,r[4]);hi.set(d,Math.max(hi.get(d)??-Infinity,r[2]));lo.set(d,Math.min(lo.get(d)??Infinity,r[3]))}
 const out=[];
 for(let t=dayStart(fromDay);t<=dayStart(toDay);t+=DAY){
  const day=kstDay(t),c=close.get(day),p=close.get(kstDay(t-DAY)),b=close.get(kstDay(t-trendDays*DAY));
  if(!(c>0))continue;
  const d1=p>0?(c/p-1)*100:null,dN=b>0?(c/b-1)*100:null;
  const trend=dN===null?null:dN>=trendUpPct?'UP':dN<=trendDownPct?'DOWN':'RANGE';
  const event=d1===null?null:d1<=crashPct?'CRASH':d1>=pumpPct?'PUMP':null;
  out.push({day,closeUSD:c,dayPct:r2(d1),trendPct:r2(dN),rangePct:r2((hi.get(day)-lo.get(day))/lo.get(day)*100),trend,event});
 }
 return out;
}
export const CONDITIONS=Object.freeze([
 {key:'UP',label:'상승장',test:c=>c.trend==='UP'},
 {key:'DOWN',label:'하락장',test:c=>c.trend==='DOWN'},
 {key:'RANGE',label:'횡보장',test:c=>c.trend==='RANGE'},
 {key:'CRASH',label:'급락일',test:c=>c.event==='CRASH'},
 {key:'PUMP',label:'급등일',test:c=>c.event==='PUMP'},
]);

// ---- Metrics -------------------------------------------------------------------------------------------------------------
/** Trades entered on the given KST days and those days' account changes (% of the fixed capital: the replay's sizes do
 * not grow): trades, win rate, net, profit factor, worst / best day, loss days, and the drawdown of those days chained. */
export function daySetMetrics(rows,days,daySet,C){
 const list=days.filter(d=>daySet.has(d.day));
 const tr=rows.filter(r=>r&&daySet.has(kstDay(r.at))&&!r.open&&r.reason!=='OPEN');
 const wins=tr.filter(r=>r.net>0).length,net=tr.reduce((a,r)=>a+r.net,0);
 const gp=tr.filter(r=>r.net>0).reduce((a,r)=>a+r.net,0),gl=-tr.filter(r=>r.net<0).reduce((a,r)=>a+r.net,0);
 let cum=0,peak=0,dd=0,worst=null,best=null;
 for(const d of list){
  cum+=d.changeUSD;if(cum>peak)peak=cum;if(cum-peak<dd)dd=cum-peak;
  const pct=d.changeUSD/C*100;
  if(!worst||pct<worst.pct)worst={day:d.day,usd:r2(d.changeUSD),pct:r2(pct)};
  if(!best||pct>best.pct)best={day:d.day,usd:r2(d.changeUSD),pct:r2(pct)};
 }
 const lossDays=x=>list.filter(d=>d.changeUSD/C*100<=-x).length;
 return {days:list.length,trades:tr.length,wins,winRatePct:tr.length?r2(wins/tr.length*100):null,netUSD:r2(net),netPct:r2(net/C*100),
  profitFactor:gl>0?r2(gp/gl):null,avgDayPct:list.length?r2(list.reduce((a,d)=>a+d.changeUSD,0)/C*100/list.length):null,
  mddUSD:r2(dd),mddPct:r2(dd/C*100),worstDay:worst,bestDay:best,lossDays3:lossDays(3),lossDays5:lossDays(5),lossDays10:lossDays(10)};
}
/** The lowest point of each KST day's closed trades (cumulative net in exit order), as % of the capital: what a day stop
 * on closed trades reads. The worst few days and how many days went to −5 / −10 / −20 %. */
export function realizedDayLows(rows,C){
 const by=new Map();
 for(const r of rows)if(r&&!r.open&&r.reason!=='OPEN'){const d=kstDay(r.exitAt);if(!by.has(d))by.set(d,[]);by.get(d).push(r)}
 const lows=[];
 for(const [day,list] of by){list.sort((a,b)=>a.exitAt-b.exitAt);let cum=0,low=0;for(const r of list){cum+=r.net;if(cum<low)low=cum}lows.push({day,lowUSD:r2(low),lowPct:r2(low/C*100),closeUSD:r2(cum)})}
 lows.sort((a,b)=>a.lowUSD-b.lowUSD);
 const n=x=>lows.filter(d=>d.lowPct<=-x).length;
 return {worst:lows.filter(d=>d.lowUSD<0).slice(0,5),reached5:n(5),reached10:n(10),reached20:n(20)};
}
const monthOf=day=>day.slice(0,7);
/** One day-stop run's report: the whole period, each market condition, each quarter and month, the stop days and the
 * entries it held (with what they made without the stop). */
export function runMetrics(run,{days,conditions,quarters,indepByKey=new Map(),C}){
 const all=exposureWindowMetrics(run,{days,indepByKey});
 const s=summarizeReplay(run.rows,{capitalUSD:C});
 const condDays=new Map(conditions.map(c=>[c.day,c]));
 const byCondition={};
 for(const k of CONDITIONS){const set=new Set(conditions.filter(k.test).map(c=>c.day));byCondition[k.key]={label:k.label,...daySetMetrics(run.rows,days,set,C)}}
 const q=quarters.map(w=>{const m=exposureWindowMetrics(run,{start:w.start,end:w.end,days,indepByKey});
  return {from:w.fromDay,to:w.toDay,trades:m.trades,winRatePct:m.winRatePct,netUSD:m.netUSD,netPct:r2(m.netUSD/C*100),intradayMddPct:m.intradayMddPct,worstDay:m.worstDay?{day:m.worstDay.day,pct:r2(m.worstDay.usd/C*100)}:null,
   btcPct:btcChange(conditions,w.fromDay,w.toDay)}});
 const months=[...new Set(days.map(d=>monthOf(d.day)))].map(mo=>{
  const set=new Set(days.filter(d=>monthOf(d.day)===mo).map(d=>d.day)),m=daySetMetrics(run.rows,days,set,C);
  return {month:mo,trades:m.trades,winRatePct:m.winRatePct,netUSD:m.netUSD,netPct:m.netPct,worstDayPct:m.worstDay?.pct??null,btcPct:btcChange(conditions,[...set][0],[...set].at(-1))};
 });
 const stopDays=(run.stopDays||[]).map(d=>({day:d.day,lossPct:r2(d.lossUSD/C*100),condition:condDays.get(d.day)?.trend??null,event:condDays.get(d.day)?.event??null}));
 return {overall:{trades:all.trades,wins:all.wins,winRatePct:all.winRatePct,netUSD:all.netUSD,netPct:r2(all.netUSD/C*100),profitFactor:all.profitFactor,
  closedMddUSD:s.maxDrawdownUSD,closedMddPct:s.maxDrawdownPctOfCapital??null,intradayMddUSD:all.intradayMddUSD,intradayMddPct:all.intradayMddPct,
  worstDay:all.worstDay?{day:all.worstDay.day,usd:all.worstDay.usd,pct:r2(all.worstDay.usd/C*100)}:null,maxLossUSD:all.maxLossUSD,maxLossPct:all.maxLossPct,
  finalLines:all.finalLines,finalLineLossUSD:all.finalLineLossUSD,feeUSD:all.feeUSD,fundingUSD:all.fundingUSD,open:all.open,step3:all.step3,step4:all.step4,
  lossDays:{d3:days.filter(d=>d.changeUSD/C*100<=-3).length,d5:days.filter(d=>d.changeUSD/C*100<=-5).length,d10:days.filter(d=>d.changeUSD/C*100<=-10).length}},
  byCondition,quarters:q,months,stopDays,heldEntries:all.blockedEntries,skipped:run.skipped,realizedDayLows:realizedDayLows(run.rows,C)};
}
function btcChange(conditions,fromDay,toDay){
 const a=conditions.find(c=>c.day>=fromDay),b=[...conditions].reverse().find(c=>c.day<=toDay);
 if(!a||!b)return null;
 const prev=conditions[conditions.indexOf(a)-1];
 const base=prev?.closeUSD??(a.dayPct!==null?a.closeUSD/(1+a.dayPct/100):null);
 return base>0?r2((b.closeUSD/base-1)*100):null;
}
/** Whole KST quarters (about 91 days each) of [fromDay, toDay]. */
export function periodQuarters(fromDay,toDay,parts=4){
 const a=dayStart(fromDay),b=dayStart(toDay)+DAY,n=Math.round((b-a)/DAY),out=[];
 for(let i=0;i<parts;i++){const s=a+Math.round(n*i/parts)*DAY,e=a+Math.round(n*(i+1)/parts)*DAY;if(e>s)out.push({start:s,end:e,fromDay:kstDay(s),toDay:kstDay(e-1)})}
 return out;
}
/** Which day stop reads best: each option's net and its drawdown (intraday, unrealized included) and worst day against the
 * current one. 'SAME' when no option changed a trade. Otherwise the one with the most net per unit of drawdown, and the
 * current one kept unless another is better on that and no worse on the worst day. */
export function judgeDayStops(rows,{current=LONG_BACKTEST_DEFAULTS.currentDayStopPct}={}){
 const cur=rows.find(r=>r.pct===current)??rows[0];
 if(!cur)return null;
 const same=rows.every(r=>r.overall.trades===cur.overall.trades&&Math.abs(r.overall.netUSD-cur.overall.netUSD)<0.01);
 const ratio=r=>r.overall.intradayMddUSD<0?r.overall.netUSD/-r.overall.intradayMddUSD:Infinity;
 const ranked=[...rows].sort((a,b)=>ratio(b)-ratio(a));
 const top=ranked[0];
 const better=top!==cur&&ratio(top)>ratio(cur)+1e-9&&(top.overall.worstDay?.pct??0)>=(cur.overall.worstDay?.pct??0)-1e-9;
 return {code:same?'SAME':better?'OTHER_BETTER':'KEEP_CURRENT',current,pick:same||!better?current:top.pct,
  ratios:rows.map(r=>({key:r.key,netPerDd:Number.isFinite(ratio(r))?r2(ratio(r)):null}))};
}

// ---- The run ------------------------------------------------------------------------------------------------------------
/** The most traded USDT perpetual coins on Binance now (24h quote volume), stablecoins and non-coin underlyings left out,
 * BTC always first. */
export function pickUniverse(info,tickers,count=LONG_BACKTEST_DEFAULTS.coins){
 const ok=new Set();
 for(const s of info?.symbols||[])if(s.contractType==='PERPETUAL'&&s.quoteAsset==='USDT'&&s.status==='TRADING'&&(s.underlyingType==null||s.underlyingType==='COIN')&&!STABLE.has(s.baseAsset))ok.add(s.symbol);
 const list=(Array.isArray(tickers)?tickers:[]).filter(t=>ok.has(t.symbol)).sort((a,b)=>Number(b.quoteVolume)-Number(a.quoteVolume)).map(t=>t.symbol);
 return ['BTCUSDT',...list.filter(s=>s!=='BTCUSDT')].slice(0,count);
}
/** The whole long backtest. payload: {replay (ladderReplayConfig of the Gate.io real account), detect ({settings,
 * zoneSignals, zoneMinMovePct}), currentDayStopPct, options}. get: binanceGet(). Returns the report (no bars). */
export async function runLongBacktest({get,payload,now=Date.now(),symbols=null,onProgress=()=>{},yieldFn=()=>new Promise(r=>setImmediate(r))}){
 const O={...LONG_BACKTEST_DEFAULTS,...(payload?.options||{})};
 const cfg=payload?.replay;
 if(!cfg||!Array.isArray(cfg.steps))throw Error('REPLAY_CONFIG_MISSING');
 const detect=payload.detect||{};
 const C=replayCapitalUSD(cfg)??100;
 const startedAt=now;
 const end=kstMidnight(now),start=end-O.days*DAY;
 const fromDay=kstDay(start),toDay=kstDay(end-1);
 const universe=symbols??pickUniverse(await get('/fapi/v1/exchangeInfo'),await get('/fapi/v1/ticker/24hr'),O.coins);
 onProgress({phase:'UNIVERSE',coins:universe.length});
 // BTC 1H for the market conditions (trendDays + 2 days before the start).
 const btc1h=await readKlines(get,'BTCUSDT','1h',start-(O.trendDays+2)*DAY,end,{limit:O.limit});
 const conditions=btcDayConditions(btc1h,{fromDay,toDay,trendDays:O.trendDays,trendUpPct:O.trendUpPct,trendDownPct:O.trendDownPct,crashPct:O.crashPct,pumpPct:O.pumpPct});
 const btc4h=await readKlines(get,'BTCUSDT','4h',start-310*H4,end,{limit:O.limit});
 const btcTrendAt=trendReader(btc4h);
 const bars=new Map(),records=[],coverage=[],missing=[];
 // 5m reads start 20 h before the period (the replay's 1H ATR) plus the 60 candles the first judgement needs.
 const readFrom=start-20*HOUR-60*BAR,readTo=Math.floor(now/BAR)*BAR;
 for(const [ix,symbol] of universe.entries()){
  onProgress({phase:'READ',coin:symbol,index:ix+1,of:universe.length,requests:get.stats?.requests??null});
  try{
   const h4=symbol==='BTCUSDT'?btc4h:await readKlines(get,symbol,'4h',start-310*H4,end,{limit:O.limit});
   const cols=barColumns(Math.ceil((readTo-readFrom)/BAR)+8);
   await readKlines(get,symbol,'5m',readFrom,readTo,{limit:O.limit,onRow:cols.push});
   if(cols.n<100){missing.push(symbol);continue}
   const sig=detectSymbolSignals({symbol,cols,from:start,to:end,detect,trendAt:trendReader(h4),btcTrendAt});
   for(const r of sig)records.push(r);
   bars.set(symbol,CompactBars.fromColumns(cols,cols.n));
   coverage.push({symbol,from:kstDay(cols.t[0]),bars:cols.n,signals:sig.length});
  }catch(e){
   if(['HTTP_418','HTTP_403','HTTP_451','MAX_REQUESTS','HTTP_429'].includes(e?.code))throw e;
   missing.push(symbol);
  }
  await yieldFn();
 }
 records.sort((a,b)=>a.at-b.at);
 const sel=selectReplaySignals(records,cfg,{cooldownMs:O.cooldownMs,maxSignals:Infinity});
 onProgress({phase:'REPLAY',records:records.length,signals:sel.signals.length});
 const barsFor=(s,c)=>replayBarRange(bars.get(s.symbol),s,c);
 const days=curveDays([],C,fromDay,toDay);
 const quarters=periodQuarters(fromDay,toDay);
 const options=O.dayStopPcts.map(p=>({key:p===null?'off':`stop${p}`,pct:p,label:p===null?'한도 없음':`하루 손실 ${p}%`}));
 // The run without a stop first: the held entries of the others are valued on its trades.
 const order=[...options].sort((a,b)=>(a.pct===null?-1:0)-(b.pct===null?-1:0));
 const runs=new Map();let indep=new Map();
 for(const o of order){
  const run=runExposureReplay(sel.signals,null,cfg,{rule:o.pct===null?{}:{dayStopPct:o.pct,dayStopBase:'CAPITAL'},capitalUSD:C,now:readTo,barsFor});
  const d=curveDays(run.curve,C,fromDay,toDay);
  if(o.pct===null)indep=new Map(run.rows.filter(Boolean).map(r=>[`${r.symbol}|${r.direction}|${r.at}`,r]));
  runs.set(o.key,{...o,...runMetrics(run,{days:d,conditions,quarters,indepByKey:indep,C})});
  run.curve.length=0;
  onProgress({phase:'REPLAY',done:o.key});
  await yieldFn();
 }
 const rows=options.map(o=>runs.get(o.key));
 const condCount={};for(const k of CONDITIONS)condCount[k.key]=conditions.filter(k.test).length;
 return {version:LONG_BACKTEST_VERSION,ok:true,startedAt,finishedAt:Date.now(),
  period:{from:fromDay,to:toDay,days:days.length},capitalUSD:C,
  basis:'Binance USDT-M 5분봉 · Gate.io 실계좌 단타 설정 · 고정 자본(복리 없음) · 하루 손실 한도는 확정 손익 기준(실계좌와 같음)',
  universe:{coins:universe.length,covered:coverage.length,missing,list:coverage},
  fetch:get.stats?{requests:get.stats.requests,failed:get.stats.failed,waits429:get.stats.waits429}:null,
  signals:{records:records.length,selected:sel.signals.length,excluded:sel.excluded},
  settings:{steps:cfg.steps,maxMarginPct:cfg.maxMarginPct,capShare:cfg.capShare,minScore:cfg.minScore,maxOpen:cfg.maxOpen,maxSameSide:cfg.maxSameSide,maxOpenWhenAdding:cfg.maxOpenWhenAdding,
   tpNetPct:cfg.tpNetPct,partialPct:cfg.partialPct,trailPct:cfg.trailPct,maxHoldMin:cfg.maxHoldMin,finalLineRoePct:cfg.finalLineRoePct,leverage:cfg.leverage,shortMult:cfg.sideMult?.SHORT??1,
   minMovePct:detect.settings?.minMovePct??null,zoneMinMovePct:detect.zoneMinMovePct??null,currentDayStopPct:payload.currentDayStopPct??O.currentDayStopPct},
  conditions:{definition:`BTC ${O.trendDays}일 변화 ≥ +${O.trendUpPct}% 상승장 · ≤ ${O.trendDownPct}% 하락장 · 그 사이 횡보장 · 하루 ≤ ${O.crashPct}% 급락일 · ≥ +${O.pumpPct}% 급등일 (KST 하루)`,days:condCount,
   btcPeriodPct:btcChange(conditions,fromDay,toDay),
   extremes:{worst:[...conditions].filter(c=>c.dayPct!==null).sort((a,b)=>a.dayPct-b.dayPct).slice(0,5).map(c=>({day:c.day,pct:c.dayPct})),
    best:[...conditions].filter(c=>c.dayPct!==null).sort((a,b)=>b.dayPct-a.dayPct).slice(0,5).map(c=>({day:c.day,pct:c.dayPct}))}},
  dayStops:rows,judge:judgeDayStops(rows,{current:payload.currentDayStopPct??O.currentDayStopPct}),
  caveats:['신호는 Binance 봉으로 다시 찾은 것(실계좌는 Gate.io 봉): 가격 차이로 신호 일부가 다를 수 있음',
   '지금 거래량 상위 코인만 사용(1년 전 상위였다가 빠진 코인은 없음)',
   '주문흐름·고래·뉴스(카탈리스트)·호가 스프레드·펀딩 직전·급변 가드는 재현 못 함',
   '수수료·슬리피지·펀딩은 고정 가정, 체결은 다음 5분봉 시가',
   '크기는 고정 자본 기준(실계좌는 잔고 전체로 복리)']};
}

// ---- The server's job ----------------------------------------------------------------------------------------------------
const readJson=(file,fallback)=>{try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return fallback}};
/** Starts the long backtest once per LONG_BACKTEST_VERSION in a child process at the lowest CPU priority (3 tries a
 * version), never between 02:30 and 05:00 KST (the nightly backtest). The result is kept on disk and in status() for
 * latest.json. */
export class LongBacktestJob{
 constructor({directory,payload,script=path.join(path.dirname(new URL(import.meta.url).pathname),'scripts','long-backtest.mjs'),
  spawn=nodeSpawn,now=()=>Date.now(),log=()=>{},onDone=()=>{},enabled=true,maxAttempts=3,maxOldSpaceMb=768,setPriority=(pid,p)=>os.setPriority(pid,p)}={}){
  this.dir=directory;this.file=directory?path.join(directory,LONG_BACKTEST_FILE):null;
  this.payload=payload;this.script=script;this.spawn=spawn;this.now=now;this.log=log;this.onDone=onDone;
  this.enabled=enabled;this.maxAttempts=maxAttempts;this.maxOldSpaceMb=maxOldSpaceMb;this.setPriority=setPriority;
  this.child=null;this.progress=null;
  const s=this.file?readJson(this.file,null):null;
  this.state=s&&typeof s==='object'?s:{version:null,status:'NONE',attempts:0,result:null};
  if(this.state.status==='RUNNING')this.state.status='INTERRUPTED';
 }
 #save(){if(!this.file)return;try{fs.writeFileSync(this.file+'.tmp',JSON.stringify(this.state));fs.renameSync(this.file+'.tmp',this.file)}catch(e){this.log('SAVE_FAILED',e?.message)}}
 /** Why it does not start now, or null. */
 blockReason(){
  if(!this.enabled)return 'OFF';
  if(this.child)return 'RUNNING';
  if(this.state.version===LONG_BACKTEST_VERSION&&this.state.status==='DONE')return 'DONE';
  if(this.state.version===LONG_BACKTEST_VERSION&&(this.state.attempts||0)>=this.maxAttempts)return 'MAX_ATTEMPTS';
  const m=new Date(this.now()+KST_MS),hm=m.getUTCHours()*60+m.getUTCMinutes();
  if(hm>=150&&hm<300)return 'NIGHTLY_WINDOW';
  return null;
 }
 tick(){
  const why=this.blockReason();if(why)return {started:false,reason:why};
  if(this.state.version!==LONG_BACKTEST_VERSION)this.state={version:LONG_BACKTEST_VERSION,status:'NONE',attempts:0,result:null};
  let payload;try{payload=typeof this.payload==='function'?this.payload():this.payload}catch(e){payload=null}
  if(!payload?.replay)return {started:false,reason:'NO_CONFIG'};
  const input=path.join(this.dir,'long-backtest-input.json'),output=path.join(this.dir,'long-backtest-output.json');
  try{fs.rmSync(output,{force:true});fs.writeFileSync(input,JSON.stringify(payload))}catch(e){return {started:false,reason:'WRITE_FAILED'}}
  this.state.attempts=(this.state.attempts||0)+1;this.state.status='RUNNING';this.state.startedAt=this.now();this.state.error=null;this.#save();
  const child=this.spawn(process.execPath,[`--max-old-space-size=${this.maxOldSpaceMb}`,this.script,input,output],{stdio:['ignore','pipe','pipe'],env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:'production'}});
  this.child=child;
  try{if(child.pid)this.setPriority(child.pid,19)}catch{}
  let buf='',err='';
  child.stdout?.on('data',d=>{buf+=d;let i;while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);try{this.progress={...JSON.parse(line),at:this.now()}}catch{}}});
  child.stderr?.on('data',d=>{err=(err+d).slice(-2000)});
  const done=code=>{
   if(this.child!==child)return;
   this.child=null;
   const out=readJson(output,null);
   if(code===0&&out?.ok){this.state={...this.state,status:'DONE',finishedAt:this.now(),result:out,error:null};this.log('DONE',out.signals?.selected,out.period?.from,out.period?.to)}
   else{this.state={...this.state,status:'FAILED',finishedAt:this.now(),error:String(out?.error||err.split('\n').filter(Boolean).at(-1)||`EXIT_${code}`).slice(0,300)};this.log('FAILED',this.state.error)}
   this.progress=null;this.#save();
   try{this.onDone(this.state)}catch{}
  };
  child.on('exit',done);child.on('error',e=>{err+=String(e?.message||e);done(-1)});
  this.log('STARTED',this.state.attempts);
  return {started:true};
 }
 stop(){try{this.child?.kill('SIGTERM')}catch{}}
 status(){
  const s=this.state;
  return {version:LONG_BACKTEST_VERSION,enabled:this.enabled,status:this.child?'RUNNING':s.version===LONG_BACKTEST_VERSION?s.status:'NONE',attempts:s.version===LONG_BACKTEST_VERSION?s.attempts||0:0,
   startedAt:s.startedAt??null,finishedAt:s.finishedAt??null,error:s.error??null,progress:this.child?this.progress:null,
   result:s.version===LONG_BACKTEST_VERSION?s.result??null:null};
 }
}
