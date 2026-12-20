// Multi-year factor study of the Gate.io real-account scalp (user 2026-12-13 07:40 KST "매매 조건이나 진입 조건 등등 모든
// 요인들을 다 1년 이상의 백테스트로 검증을 해줘봐 새로운 조건이나 개선점, 삭제할 점이 있으면 알려주고", "1년보다 길면 길수록
// 좋다", "오래 걸려도 상관없으니까 신뢰성있게 진행하도록"). Replay only: public Binance USDT-M candles, no keys, no account
// reads, no orders; nothing here changes a live setting.
//
// Period (v3, user 2026-12-14 "기간을 줄여도 돼 1~2년 정도로?"): 2025-01-01 KST to the last KST midnight. v2 ran from 2020-01-01.
// Coins, point in time (less survivorship bias): every USDT perpetual coin contract Binance still lists, delisted ones in
// settlement included, ranked each month by the previous month's quote volume (1d candles); each month trades the top 120 (the live Gate scan's count)
// of that month plus BTC and ETH. A coin is only read and traded in the months it was in that month's list.
// The period runs in half-year chunks (5m bars of the chunk's coins and months only, so memory stays small), each saved
// to disk when done, so a restart goes on from the next chunk. Train = 2025, holdout = 2026 (v2: 2020-2024 / 2025 onward).
//
// Settings compared on the same bars and signals: the live package; every single change of the strategy study's
// dimensions (score floor, filters, score weights, short size, slots, same side, loss cooldown, ladder steps, TP, partial,
// trail, final line, size, max hold); its named candidates; detection changes (move floor, zone floor, ATR move, stop ATR,
// climax volume, RSI, wick, retracement, Fibonacci set; v3 runs them as part 2, after part 1's report: user 2026-12-14
// "전부 해야하지 않을까 그래야 최적의 조건을 찾을 수 있으니?", "두 번에 나눠서"); new entry filters (trend only, BTC aligned, sessions, coin rank,
// big moves, weekends); a seeded random sample of the whole space; day loss limits 5 / 10 / 20 % / none on the package.
// Combinations are built from the changes that helped on the train years only, then judged on the holdout years and
// replayed on the train years again (stage 2). Walk-forward by year (pick on the years before, judge on the next) and the
// train / holdout rank correlation show how far a pick can be trusted.
//
// It runs in its own low-priority child process (scripts/long-study.mjs) started by the server once per version
// (LongStudyJob below). LONG_STUDY=off turns it off.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {spawn as nodeSpawn} from 'node:child_process';
import {detectScalpReversal} from './scalp_reversal.mjs';
import {trendReader,detectSymbolSignals,btcDayConditions,CONDITIONS,kstDay,kstMidnight} from './long_backtest.mjs';
import {prepareReplaySignal,simulateLadderReplay,replayScore,atr1hFromBars,replayBarRange,applyPortfolioRules,portfolioSkipReason,runExposureReplay,replayCapitalUSD} from './daily_backtest.mjs';
import {STUDY_DIMS,STUDY_CANDIDATES,baselineParams,studyConfig,studySelect,scoreParts,poolConfig} from './strategy_study.mjs';
import {gridPick,slotGridSpecs,slotGridBudgetRuns,COMBO_GRID} from './slot_grid.mjs';
import {zoneBook} from './backtest.mjs';
import {strongZones} from './scalp_ladder.mjs';

export const LONG_STUDY_VERSION=3; // 3: two years in two parts (user 2026-12-14 "19~20은 너무 늦는데", "기간을 줄여도 돼 1~2년 정도로?", "전부 해야하지 않을까", "두 번에 나눠서")
export const LONG_STUDY_PART1_FILE='report-part1.json';
/** The concurrency / sizing grid's report (slot_grid.mjs), written after each quarter while it runs (before part 2). */
export const LONG_STUDY_GRID_FILE='report-grid.json';
/** Part 3 (user 2026-12-16 "돌려"): the live best combination with the detection rules part 2 found better in both years, its
 * report written after each quarter while it runs. A study already DONE at part 2 runs it once (LONG_STUDY_PART3 bumps it). */
export const LONG_STUDY_PART3=1;
export const LONG_STUDY_P3_FILE='report-best-plus.json';
/** Part 4 (user 2026-12-17 "유지 시간을 줄이면 어떻게 되는지 백테스트 진행해줘", "보유 시간을 늘리는 것도"): the live best
 * combination with shorter and longer hold caps, on the same quarters, after part 3 (latest.json longStudy.holdSweep while it runs, result.holdSweep once done). */
export const LONG_STUDY_PART4=1;
export const LONG_STUDY_P4_FILE='report-hold-sweep.json';
/** Part 5 (user 2026-12-18 "백테스트 더 진행해볼게 있는데 1. 오전 오후 시간 매매 횟수 관련 2. 종목 범위 늘리기"): the live best
 * combination by KST time of day (hours, 6-hour windows, entry caps per window or day), with a wider coin list (top 150 / 200 /
 * 300 / every coin), and the 7h/3h and 8h/1h hold caps, after part 4, month by month on every coin of the month (latest.json
 * longStudy.part5 while it runs, result.part5 once done). */
export const LONG_STUDY_PART5=1;
export const LONG_STUDY_P5_FILE='report-part5.json';
/** Part 6 (user 2026-12-19 "지금 최대 포지션 보유 한도가 3개인데 그걸 늘리면 어떻게 되는지", "너도 백테스트를 진행해봐 어떤 결과가
 * 나오고 문제가 뭐고 개선해야될 점 말해줘"): the live best combination with more positions at once (4 / 5 / 6 / 8), on today's top 120
 * and the top 200, month by month after part 5: the count rules alone, then the live entry rules with the 10% day stop with and
 * without the real account's margin limits (20% a coin, 60% in all, sized from the available balance, 20% free margin)
 * (latest.json longStudy.part6 while it runs, result.part6 once done). */
export const LONG_STUDY_PART6=1;
export const LONG_STUDY_P6_FILE='report-max-open.json';
/** Part 7 (user 2026-12-19 "어떤 결과가 나오고 문제가 뭐고 개선해야될 점 말해줘"; another session found the live rules losing on
 * 1m bars): the same signals of the best combination (today's top 120) replayed on 5m bars and on 1m bars (the 5m candle
 * formed so far for the 3rd / 4th add delay, as the live executor reads it), with the slippage measured on the real account,
 * and the paper's v2 rules beside them, month by month after part 6 (latest.json longStudy.part7, result.part7). */
export const LONG_STUDY_PART7=1;
export const LONG_STUDY_P7_FILE='report-bar-resolution.json';
/** Part 8 (user 2026-12-20 "지금대로 유지" after part 7, which found most of the live rules' profit only on 5m bars): the exits and
 * the entry fill tried again with 1m bars and the real account's slippage (7 bp) as the reference: runner trail width, the partial
 * share or no runner, the TP width and a limit (maker) entry, on today's top 120 and the top 200, month by month after part 7
 * (latest.json longStudy.part8, result.part8). */
export const LONG_STUDY_PART8=1;
export const LONG_STUDY_P8_FILE='report-exits-1m.json';
export const LONG_STUDY_FILE='long-study-state.json';
export const LONG_STUDY_DIR='long-study';
const MIN=60_000,HOUR=3_600_000,DAY=86_400_000,KST_MS=9*HOUR,BAR=5*MIN,H4=4*HOUR;
const kstHour=t=>new Date(t+KST_MS).getUTCHours();
const INTERVAL_MS={'1m':MIN,'5m':BAR,'1h':HOUR,'4h':H4,'1d':DAY};
export const PAUSE_EXIT_CODE=75;
export const LONG_STUDY_PAUSE_FILE='pause.flag';
export const LONG_STUDY_DEFAULTS=Object.freeze({
 startDay:'2025-01-01',    // two years (v3); v2 ran from 2020 and would have taken to late December
 holdoutFrom:'2026-01-01', // train 2025, holdout 2026
 detectVariants:false,     // the 21 detection-rule changes (DETECT_VARIANTS) were ~80% of a quarter's time: not in part 1
 detectPart:true,          // part 2: the 21 detection-rule changes over the same quarters, after part 1's report is out
 chunkMonths:3,             // quarters (6: half years)
 checkpointMs:60000,        // a chunk's finished settings are saved at most this often (restart goes on from there)
 universeSize:120,         // the live Gate scan's coin count (SCALP_GATE_UNIVERSE_SIZE, user 2026-12-13 "30위만 하면 의미가 없지 않나?")
 always:Object.freeze(['BTCUSDT','ETHUSDT']),
 minHistoryDays:10,        // days of 1d data in the month before, to be ranked
 limit:1000,               // candles per 5m / 1h / 4h read (Binance weight 5)
 dayLimit:1000,
 concurrency:4,            // reads at once
 gapMs:100,                // start slots; the real pace is set by weightSoftLimit (the IP's own used weight, live reads included)
 weightSoftLimit:1500,     // the IP's used weight (header) above this: wait for the next minute
 maxRequests:300000,
 poolMinScore:55,
 cooldownMs:60*MIN,
 randomSamples:150,
 seed:20261213,
 minTradesShare:0.5,
 dayStopPcts:Object.freeze([5,10,20,null]),
 currentDayStopPct:10,
 betterShare:0.7,
 riskSlack:1.1,
 maxComboParts:6,
 cacheMinFreeBytes:4e9,    // bars kept on disk for stage 2 only with this much free space
 trendDays:30,trendUpPct:10,trendDownPct:-10,crashPct:-5,pumpPct:5,
});
const STABLE=new Set(['USDC','FDUSD','TUSD','BUSD','USDP','DAI','USDE','EUR','PYUSD','USD1','RLUSD','XUSD','BFUSD','USDS','AEUR']);
const num=v=>{if(v===null||v===undefined||v==='')return null;const n=Number(v);return Number.isFinite(n)?n:null};
const r2=v=>Number.isFinite(v)?+v.toFixed(2):null,r4=v=>Number.isFinite(v)?+v.toFixed(4):0;
const dayStart=day=>Date.parse(`${day}T00:00:00Z`)-KST_MS;
const monthOf=t=>kstDay(t).slice(0,7);
const monthStart=m=>dayStart(`${m}-01`);
const nextMonth=m=>{const [y,mo]=m.split('-').map(Number);return mo===12?`${y+1}-01`:`${y}-${String(mo+1).padStart(2,'0')}`};
const prevMonth=m=>{const [y,mo]=m.split('-').map(Number);return mo===1?`${y-1}-12`:`${y}-${String(mo-1).padStart(2,'0')}`};
const sleepMs=ms=>new Promise(r=>setTimeout(r,ms));
const readJson=(file,fallback=null)=>{try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return fallback}};
const writeJson=(file,obj)=>{fs.writeFileSync(file+'.tmp',JSON.stringify(obj));fs.renameSync(file+'.tmp',file)};
/** Days since the study's origin (KST), the index of the daily series. */
const ORIGIN=dayStart('2019-01-01');
export const dayIndex=t=>Math.floor((t+KST_MS-(ORIGIN+KST_MS))/DAY);
export const dayOfIndex=i=>kstDay(ORIGIN+i*DAY);

// ---- Reads ---------------------------------------------------------------------------------------------------------------
/** A paced public GET on fapi.binance.com that several reads can share: start slots gapMs apart, the IP's used weight
 * (X-MBX-USED-WEIGHT-1M) above weightSoftLimit waits for the next minute, 429 waits (Retry-After, else 60 s; 5 times),
 * network errors and 5xx retried (4 tries), 400 refused at once (an unknown symbol), 418 / 403 / 451 stop the run. */
export function pacedGet({fetchFn=globalThis.fetch,base='https://fapi.binance.com',gapMs=LONG_STUDY_DEFAULTS.gapMs,timeoutMs=20000,sleep=sleepMs,now=Date.now,
 maxRequests=LONG_STUDY_DEFAULTS.maxRequests,weightSoftLimit=LONG_STUDY_DEFAULTS.weightSoftLimit,stats={requests:0,failed:0,waits429:0,weightPauses:0}}={}){
 let next=0,pauseUntil=0;
 const get=async p=>{
  for(let attempt=0,waits=0;;){
   const t=now(),slot=Math.max(next,t,pauseUntil);next=slot+gapMs;
   if(slot>t)await sleep(slot-t);
   if(stats.requests>=maxRequests){const e=Error('MAX_REQUESTS');e.code='MAX_REQUESTS';throw e}
   stats.requests++;
   let res;
   const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),timeoutMs);
   try{res=await fetchFn(base+p,{signal:ctrl.signal,headers:{'User-Agent':'SignalLab/1.0','Accept':'application/json'}})}
   catch{res=null;stats.failed++;if(++attempt>=4){const x=Error('READ_FAILED');x.code='READ_FAILED';throw x}await sleep(3000*attempt);continue}
   finally{clearTimeout(timer)}
   const used=num(res.headers?.get?.('x-mbx-used-weight-1m'));
   if(used!==null&&used>weightSoftLimit){stats.weightPauses++;pauseUntil=Math.max(pauseUntil,(Math.floor(now()/60000)+1)*60000+1000)}
   if(res.status===429){stats.waits429++;if(++waits>5){const e=Error('HTTP_429');e.code='HTTP_429';throw e}const ra=num(res.headers?.get?.('retry-after'));pauseUntil=Math.max(pauseUntil,now()+Math.min(300,ra&&ra>0?ra:60)*1000);continue}
   if(res.status===418||res.status===403||res.status===451){const e=Error('HTTP_'+res.status);e.code='HTTP_'+res.status;throw e}
   if(res.status===400){const e=Error('HTTP_400');e.code='HTTP_400';throw e}
   if(!res.ok){stats.failed++;if(++attempt>=4){const e=Error('HTTP_'+res.status);e.code='HTTP_'+res.status;throw e}await sleep(3000*attempt);continue}
   return res.json();
  }
 };
 get.stats=stats;
 return get;
}
/** fn over items with at most n running at once, results in the items' order. */
export async function mapLimit(items,n,fn){
 const out=new Array(items.length);let i=0;
 const worker=async()=>{while(i<items.length){const k=i++;out[k]=await fn(items[k],k)}};
 await Promise.all(Array.from({length:Math.max(1,Math.min(n,items.length))},worker));
 return out;
}
const FATAL=new Set(['HTTP_418','HTTP_403','HTTP_451','MAX_REQUESTS','HTTP_429']);
/** Candles of [startMs, endMs) read in fixed pages (page k starts at startMs + k x limit candles), up to `concurrency`
 * pages at once. rows: [t, o, h, l, c, v, closeTime, quoteVolume]. */
export async function readRows(get,symbol,interval,startMs,endMs,{limit=1000,concurrency=1}={}){
 const ms=INTERVAL_MS[interval],pages=[];
 for(let s=Math.floor(startMs/ms)*ms;s<endMs;s+=limit*ms)pages.push([s,Math.min(endMs,s+limit*ms)]);
 const parts=await mapLimit(pages,concurrency,async([a,b])=>{
  const q=new URLSearchParams({symbol,interval,startTime:String(a),endTime:String(b-1),limit:String(limit)});
  const page=await get('/fapi/v1/klines?'+q);
  const out=[];
  for(const k of Array.isArray(page)?page:[]){
   const t=Number(k?.[0]);if(!(t>=a&&t<b))continue;
   const row=[t,+k[1],+k[2],+k[3],+k[4],+k[5],Number(k[6]),+(k[7]??0)];
   if(row.slice(1,5).every(v=>Number.isFinite(v)&&v>0))out.push(row);
  }
  return out;
 });
 const rows=[];let last=-Infinity;
 for(const p of parts)for(const r of p)if(r[0]>last){rows.push(r);last=r[0]}
 return rows;
}
/** A coin's 5m bars of one segment: open times Float64, prices and volume Float32 (28 bytes a bar). Reads like
 * daily_backtest PackedBars (length, t, firstT, lastT, indexAtOrAfter, bars) and gives the column view the detection reads. */
export class StudyBars{
 constructor(n=0){this.length=0;this.ts=new Float64Array(n);this.o=new Float32Array(n);this.h=new Float32Array(n);this.l=new Float32Array(n);this.c=new Float32Array(n);this.v=new Float32Array(n)}
 static fromRows(rows){
  const b=new StudyBars(rows.length);b.length=rows.length;
  rows.forEach((r,i)=>{b.ts[i]=r[0];b.o[i]=r[1];b.h[i]=r[2];b.l[i]=r[3];b.c[i]=r[4];b.v[i]=r[5]});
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
 columns(){return {t:this.ts,o:this.o,h:this.h,l:this.l,c:this.c,v:this.v,n:this.length}}
 /** The bytes on disk: n (8 bytes), then ts, o, h, l, c, v. */
 toBuffer(){
  const n=this.length,head=Buffer.alloc(8);head.writeDoubleLE(n,0);
  const parts=[head,Buffer.from(this.ts.buffer,0,n*8)];
  for(const k of ['o','h','l','c','v'])parts.push(Buffer.from(this[k].buffer,0,n*4));
  return Buffer.concat(parts);
 }
 static fromBuffer(buf){
  const n=buf.readDoubleLE(0),b=new StudyBars(n);b.length=n;
  let off=8;
  const copy=(Arr,size)=>{const a=new Arr(n);new Uint8Array(a.buffer).set(buf.subarray(off,off+n*size));off+=n*size;return a};
  b.ts=copy(Float64Array,8);for(const k of ['o','h','l','c','v'])b[k]=copy(Float32Array,4);
  return b;
 }
}

// ---- Coins, month by month ------------------------------------------------------------------------------------------------
/** Every USDT perpetual coin contract in exchangeInfo, any status (delisted ones in settlement stay listed there), with its
 * listing day: no quarterly contracts, stablecoins or non-coin underlyings. */
export function candidateSymbols(info){
 const out=[];
 for(const s of info?.symbols||[]){
  if(s.quoteAsset!=='USDT'||String(s.symbol).includes('_'))continue;
  if(s.contractType&&s.contractType!=='PERPETUAL')continue;
  if(s.underlyingType!=null&&s.underlyingType!=='COIN')continue;
  if(STABLE.has(s.baseAsset))continue;
  out.push({symbol:s.symbol,status:s.status??null,onboard:num(s.onboardDate)});
 }
 return out;
}
/** Each month's coins: the top `size` by the previous month's quote volume (at least minHistoryDays of candles then, and
 * candles in the month itself), plus `always`. monthly: Map symbol -> Map month -> {qv, days}. */
export function monthlyUniverse(monthly,months,{size=LONG_STUDY_DEFAULTS.universeSize,always=LONG_STUDY_DEFAULTS.always,minHistoryDays=LONG_STUDY_DEFAULTS.minHistoryDays}={}){
 const out={};
 for(const m of months){
  const pm=prevMonth(m),ranked=[];
  for(const [s,by] of monthly){const p=by.get(pm),c=by.get(m);if(p&&c&&c.days>0&&p.days>=minHistoryDays)ranked.push({s,qv:p.qv})}
  ranked.sort((a,b)=>b.qv-a.qv||(a.s<b.s?-1:1));
  const rank=new Map(ranked.map((x,i)=>[x.s,i+1]));
  const list=ranked.slice(0,size).map(x=>x.s);
  for(const s of always)if(!list.includes(s)&&monthly.get(s)?.get(m)?.days>0)list.push(s);
  out[m]=list.map(s=>({s,rank:rank.get(s)??null}));
 }
 return out;
}
/** Chunks of `months` calendar months (3: quarters 2020Q1.., 6: halves 2020H1..; KST) of [fromDay, toDay]. Quarters keep a
 * chunk of 120 coins in about the memory of a half year of 30 (user 2026-12-13 "30위만 하면 의미가 없지 않나?"). */
export function periodChunks(fromDay,toDay,holdoutFrom=LONG_STUDY_DEFAULTS.holdoutFrom,months=3){
 const out=[],end=dayStart(toDay)+DAY,hs=dayStart(holdoutFrom),part=x=>Math.floor((Number(x.slice(5,7))-1)/months)+1,tag=months===6?'H':months===1?'M':'Q';
 let m=fromDay.slice(0,7);
 while(monthStart(m)<end){
  const y=m.slice(0,4),h=part(m),list=[];
  let x=m;while(list.length<months&&monthStart(x)<end&&part(x)===h&&x.slice(0,4)===y){list.push(x);x=nextMonth(x)}
  const start=Math.max(monthStart(list[0]),dayStart(fromDay)),stop=Math.min(monthStart(nextMonth(list.at(-1))),end);
  out.push({id:`${y}${tag}${h}`,year:Number(y),start,end:stop,fromDay:kstDay(start),toDay:kstDay(stop-1),months:list,holdout:start>=hs});
  m=x;
 }
 return out;
}
/** Half-year chunks (January-June, July-December, KST) of [fromDay, toDay]. */
export const halfYearChunks=(fromDay,toDay,holdoutFrom=LONG_STUDY_DEFAULTS.holdoutFrom)=>periodChunks(fromDay,toDay,holdoutFrom,6);
/** A chunk's read segments: each coin's runs of consecutive months in the list, with the 20 h + 60 candles before (the
 * replay's 1H ATR and the first judgement) and 25 h after (the longest hold) to read. */
export function chunkSegments(chunk,universe,{readCap=Infinity,afterMs=25*HOUR}={}){
 const by=new Map();
 for(const m of chunk.months)for(const {s,rank} of universe[m]||[]){if(!by.has(s))by.set(s,[]);by.get(s).push({m,rank})}
 const out=[];
 for(const [symbol,list] of by){
  let run=null;
  for(const {m,rank} of list){
   const ms=Math.max(monthStart(m),chunk.start),me=Math.min(monthStart(nextMonth(m)),chunk.end);
   if(run&&run.to===ms){run.to=me;run.ranks[m]=rank;continue}
   run={symbol,from:ms,to:me,ranks:{[m]:rank}};out.push(run);
  }
 }
 for(const s of out){s.readFrom=Math.floor((s.from-20*HOUR)/BAR)*BAR-60*BAR;s.readTo=Math.min(readCap,s.to+afterMs);s.key=`${s.symbol}@${kstDay(s.from)}`}
 return out.sort((a,b)=>a.symbol<b.symbol?-1:a.symbol>b.symbol?1:a.from-b.from);
}

// ---- What is compared -----------------------------------------------------------------------------------------------------
/** Detection changes on the live settings (scalp_reversal detectScalpReversal / the zone floor). */
export const DETECT_VARIANTS=Object.freeze({
 move3:{label:'급변 기준 3%',set:{minMovePct:3}},
 move4:{label:'급변 기준 4%',set:{minMovePct:4}},
 move5:{label:'급변 기준 5%',set:{minMovePct:5}},
 zoneOff:{label:'2.5% 구간 신호 끄기',zone:{zoneSignals:false},type:'remove'},
 zone2:{label:'구간 신호 기준 2%',zone:{zoneMinMovePct:2}},
 zone3:{label:'구간 신호 기준 3%',zone:{zoneMinMovePct:3}},
 moveAtr2:{label:'ATR 대비 급변 2배',set:{minMoveAtr:2}},
 moveAtr4:{label:'ATR 대비 급변 4배',set:{minMoveAtr:4}},
 stopAtr015:{label:'손절선 ATR 0.15',set:{stopAtr:.15}},
 stopAtr04:{label:'손절선 ATR 0.4',set:{stopAtr:.4}},
 stopAtr06:{label:'손절선 ATR 0.6',set:{stopAtr:.6}},
 climax15:{label:'거래량 급증 1.5배',set:{climaxVolume:1.5}},
 climax3:{label:'거래량 급증 3배',set:{climaxVolume:3}},
 rsi25:{label:'RSI 기준 25 (더 엄격)',set:{rsiExtreme:25}},
 rsi35:{label:'RSI 기준 35 (더 느슨)',set:{rsiExtreme:35}},
 wick025:{label:'꼬리 비율 25%',set:{wickShare:.25}},
 wick05:{label:'꼬리 비율 50%',set:{wickShare:.5}},
 retraced025:{label:'이미 되돌린 비율 25%까지',set:{maxRetracedBeforeEntry:.25}},
 retraced05:{label:'이미 되돌린 비율 50%까지',set:{maxRetracedBeforeEntry:.5}},
 fibDeep:{label:'되돌림 목표 0.5·0.618·0.786',set:{retracements:[.5,.618,.786]}},
 fibShallow:{label:'되돌림 목표 0.236·0.382·0.5',set:{retracements:[.236,.382,.5]}},
});
export function detectOf(detect,name){
 if(!name||name==='base')return detect;
 // Several changes at once: 'rsi35+wick025' (part 3), applied left to right.
 let out=detect;
 for(const k of String(name).split('+')){const v=DETECT_VARIANTS[k];if(!v)throw Error('UNKNOWN_DETECT_'+k);
  out={...out,...(v.zone||{}),settings:{...(out.settings||{}),...(v.set||{})}}}
 return out;
}
/** Part 3: the live best combination (slot_grid COMBO_GRID c:all3+hold360) alone, with RSI 35, and with all four detection
 * changes part 2 found better in both years (user 2026-12-16 "돌려"). Each is judged against the best combination. */
export const BEST_PLUS_SPECS=Object.freeze([
 {key:'rsi35',label:'최고 조합 + RSI 35',detect:'rsi35'},
 {key:'all4',label:'최고 조합 + RSI 35 · 되돌림 50% · 꼬리 25% · ATR 급변 2배',detect:'rsi35+retraced05+wick025+moveAtr2'},
]);
export function bestPlusSpecs(base){
 const B=baselineParams(base),best=COMBO_GRID.find(c=>c.id==='c:all3+hold360');
 const P={...B,...best.change};
 return [{id:'base',kind:'base',label:'지금 설정 (예전)',type:'base',detect:'base',params:B,filters:[]},
  {id:'c:best',kind:'best',label:best.label,type:'best',detect:'base',params:P,filters:[]},
  ...BEST_PLUS_SPECS.map(x=>({id:`b:${x.key}`,kind:'bestPlus',label:x.label,type:'combo',detect:x.detect,params:P,filters:[]}))];
}
/** Part 4: the best combination (max hold 6h, 3h after the 4th fill) with a shorter or longer max hold, or a shorter hold after the 4th
 * fill, each judged against the best combination. A max hold at or under 3h leaves the 3h-after-step-4 cap with nothing to do. */
export const HOLD_SWEEP_SPECS=Object.freeze([
 {key:'hold60',label:'최고 조합 · 최대 보유 1시간',change:{maxHoldMin:60}},
 {key:'hold120',label:'최고 조합 · 최대 보유 2시간',change:{maxHoldMin:120}},
 {key:'hold180',label:'최고 조합 · 최대 보유 3시간',change:{maxHoldMin:180}},
 {key:'hold240',label:'최고 조합 · 최대 보유 4시간',change:{maxHoldMin:240}},
 {key:'hold300',label:'최고 조합 · 최대 보유 5시간',change:{maxHoldMin:300}},
 // Longer too (user 2026-12-17 "보유 시간을 늘리는 것도 어떻게 되는지 알려줘").
 {key:'hold480',label:'최고 조합 · 최대 보유 8시간',change:{maxHoldMin:480}},
 {key:'hold600',label:'최고 조합 · 최대 보유 10시간',change:{maxHoldMin:600}},
 {key:'hold720',label:'최고 조합 · 최대 보유 12시간',change:{maxHoldMin:720}},
 {key:'hold960',label:'최고 조합 · 최대 보유 16시간',change:{maxHoldMin:960}},
 {key:'hold1440',label:'최고 조합 · 최대 보유 24시간',change:{maxHoldMin:1440}},
 {key:'full60',label:'최고 조합 · 4단계 체결 후 보유 1시간',change:{fullHoldMin:60}},
 {key:'full120',label:'최고 조합 · 4단계 체결 후 보유 2시간',change:{fullHoldMin:120}},
]);
export function holdSweepSpecs(base){
 const [b,best]=bestPlusSpecs(base);
 return [b,best,...HOLD_SWEEP_SPECS.map(x=>({id:`h4:${x.key}`,kind:'bestPlus',label:x.label,type:'combo',detect:'base',params:{...best.params,...x.change},filters:[]}))];
}
/** Part 5: on the best combination, the coin list (the reference is today's top 120, c:best), KST time of day and entry caps,
 * and two hold caps others suggested (7h/3h, 8h/1h after the 4th fill), each judged against c:best. */
export const PART5_SPECS=Object.freeze([
 {key:'u:top150',group:'universe',label:'거래대금 상위 150위',filters:['rank150']},
 {key:'u:top200',group:'universe',label:'거래대금 상위 200위',filters:['rank200']},
 {key:'u:top300',group:'universe',label:'거래대금 상위 300위',filters:['rank300']},
 {key:'u:all',group:'universe',label:'모든 코인 (그 달 거래된 USDT 무기한 전부)',filters:[]},
 {key:'t:noDawn',group:'time',label:'새벽(0~6시) 진입 안 함',filters:['rank120','noDawn']},
 {key:'t:noMorning',group:'time',label:'오전(6~12시) 진입 안 함',filters:['rank120','noMorning']},
 {key:'t:noAfternoon',group:'time',label:'오후(12~18시) 진입 안 함',filters:['rank120','noAfternoon']},
 {key:'t:noEvening',group:'time',label:'저녁(18~24시) 진입 안 함',filters:['rank120','noEvening']},
 {key:'t:amOnly',group:'time',label:'0~12시에만 진입',filters:['rank120','amOnly']},
 {key:'t:pmOnly',group:'time',label:'12~24시에만 진입',filters:['rank120','pmOnly']},
 {key:'n:6h2',group:'count',label:'6시간 구간마다 새 진입 최대 2건',filters:['rank120'],cap:{per:'6h',max:2}},
 {key:'n:6h3',group:'count',label:'6시간 구간마다 새 진입 최대 3건',filters:['rank120'],cap:{per:'6h',max:3}},
 {key:'n:6h4',group:'count',label:'6시간 구간마다 새 진입 최대 4건',filters:['rank120'],cap:{per:'6h',max:4}},
 {key:'n:6h6',group:'count',label:'6시간 구간마다 새 진입 최대 6건',filters:['rank120'],cap:{per:'6h',max:6}},
 {key:'n:day8',group:'count',label:'하루 새 진입 최대 8건',filters:['rank120'],cap:{per:'day',max:8}},
 {key:'n:day12',group:'count',label:'하루 새 진입 최대 12건',filters:['rank120'],cap:{per:'day',max:12}},
 {key:'n:day16',group:'count',label:'하루 새 진입 최대 16건',filters:['rank120'],cap:{per:'day',max:16}},
 {key:'h:7h3h',group:'hold',label:'최대 보유 7시간 · 4단계 후 3시간',filters:['rank120'],change:{maxHoldMin:420}},
 {key:'h:8h1h',group:'hold',label:'최대 보유 8시간 · 4단계 후 1시간',filters:['rank120'],change:{maxHoldMin:480,fullHoldMin:60}},
 // Other sessions' 1-year Gate candidates (2026-12-18), checked on this 2-year basis.
 {key:'v:top120v2m',group:'universe',label:'상위 120위 + 24시간 거래대금 $2M 이상',filters:['rank120','vol2m']},
 {key:'v:top200v2m',group:'universe',label:'상위 200위 + 24시간 거래대금 $2M 이상',filters:['rank200','vol2m']},
 {key:'n:am1pm3',group:'count',label:'오전(0~12시) 새 진입 최대 1건 · 오후(12~24시) 최대 3건',filters:['rank120'],cap:{per:'half',max:{am:1,pm:3}}},
 {key:'t:noUS2',group:'time',label:'21~23시(미국장 앞) 진입 안 함',filters:['rank120','noUS2']},
 {key:'t:noUS3',group:'time',label:'21~24시 진입 안 함',filters:['rank120','noUS3']},
 {key:'z:us05',group:'time',label:'21~24시 진입은 크기 0.5배',filters:['rank120'],sizeBy:[[21,24,0.5]]},
 {key:'z:am08pm12',group:'time',label:'오전 진입 크기 0.8배 · 오후 1.2배',filters:['rank120'],sizeBy:[[0,12,0.8],[12,24,1.2]]},
 {key:'x:bundle',group:'bundle',label:'묶음: 상위 200위+$2M · 오전1/오후3 · 21~24시 0.5배 · 7시간/3시간',filters:['rank200','vol2m'],cap:{per:'half',max:{am:1,pm:3}},sizeBy:[[21,24,0.5]],change:{maxHoldMin:420}},
]);
export function part5Specs(base){
 const [,best]=bestPlusSpecs(base);
 return [{...best,label:'최고 조합 (지금 · 상위 120위)',filters:['rank120']},
  ...PART5_SPECS.map(x=>({id:x.key,kind:'part5',group:x.group,label:x.label,type:'combo',detect:'base',params:x.change?{...best.params,...x.change}:best.params,filters:x.filters,...(x.cap?{cap:x.cap}:{}),...(x.sizeBy?{sizeBy:x.sizeBy}:{})}))];
}
/** Part 6's count rules: 'A' raises only the total (SCALP_GATE_MAX_OPEN; 2 while a ladder adds and 3 on one side stay, as
 * live), 'B' raises the three together (while adding: total − 1; one side: the total). L3 = the live rule (3 · 2 · 3). */
export const PART6_RULES=Object.freeze([
 {key:'L3',label:'동시 3 · 추매 중 2 · 같은 방향 3 (지금)',over:{maxOpen:3,maxOpenWhenAdding:2,maxSameSide:3}},
 {key:'L3w3',label:'동시 3 · 추매 중 3 · 같은 방향 3',over:{maxOpen:3,maxOpenWhenAdding:3,maxSameSide:3}},
 ...[4,5,6,8].map(n=>({key:`A${n}`,label:`동시 ${n}만 올림 (추매 중 2 · 같은 방향 3 그대로)`,over:{maxOpen:n,maxOpenWhenAdding:2,maxSameSide:3}})),
 ...[4,5,6,8].map(n=>({key:`B${n}`,label:`동시 ${n} · 추매 중 ${n-1} · 같은 방향 ${n}`,over:{maxOpen:n,maxOpenWhenAdding:n-1,maxSameSide:n}})),
]);
const P6_RULE=Object.fromEntries(PART6_RULES.map(r=>[r.key,r]));
/** The live account's margin limits on the replay (daily_backtest runExposureReplay rule.margin). */
export const PART6_MARGIN_LIVE=Object.freeze({coinPct:20,totalPct:60,minFreePct:20,sizeFrom:'available'});
const P6_MARGINS={none:null,m60:PART6_MARGIN_LIVE,m80:{...PART6_MARGIN_LIVE,totalPct:80},m90:{...PART6_MARGIN_LIVE,totalPct:90}};
const P6_MLABEL={none:'증거금 한도 없이',m60:'증거금 20%/60%',m80:'증거금 20%/80%',m90:'증거금 20%/90%'};
/** The exposure runs: [universe, rule, margin]; each with the 10% day stop (the live entry rules side by side). */
export const PART6_RUNS=Object.freeze([
 ...['L3','B4','B5','B6','B8'].map(k=>['120',k,'none']),
 ...['L3','A5','A8','B4','B5','B6','B8'].map(k=>['120',k,'m60']),
 ...['B5','B8'].map(k=>['120',k,'m90']),
 ...['L3','B5','B8'].map(k=>['200',k,'m60']),
].map(([u,k,m])=>({key:`x6:${u}:${k}:${m}`,universe:u,rule:k,margin:m,spec:u==='200'?'p6:best200':'c:best',
 label:`상위 ${u}위 · ${P6_RULE[k].label} · ${P6_MLABEL[m]} · 하루 10% 정지`,over:{...P6_RULE[k].over},extra:P6_MARGINS[m]?{margin:{...P6_MARGINS[m]}}:{}})));
export function part6Specs(base){
 const [,best]=bestPlusSpecs(base);
 const grid=u=>PART6_RULES.map(r=>({id:`g6:${u}:${r.key}`,label:`상위 ${u}위 · ${r.label}`,group:'count',universe:u,rule:{maxOpen:r.over.maxOpen,whenAdding:r.over.maxOpenWhenAdding,deepStep:2,maxSameSide:r.over.maxSameSide},size:1}));
 return [{...best,label:'최고 조합 (지금 · 상위 120위)',filters:['rank120'],grid:grid('120')},
  {...best,id:'p6:best200',kind:'part6',label:'최고 조합 · 상위 200위',filters:['rank200'],grid:grid('200')}];
}
/** Part 7's settings: [id, label, bars, change on the replay config]. The live rules ('r7:*') and the paper's v2 ('r7v2:*': spacing
 * at least 4 %, shorts only on moves of 5 % or more, short 0.75x; its same-side block at step 3 is an entry rule left out here).
 * Slippage: the real account's last 24 closed trades, median 6.58 bp / mean 16.83 bp worse than the signal (2026-12-18~19). */
export const PART7_VARIANTS=Object.freeze([
 {id:'r7:5m',set:'live',label:'지금 규칙 · 5분봉 (기준)',bars:'5m',change:{}},
 {id:'r7:5m:s7',set:'live',label:'지금 규칙 · 5분봉 · 미끄러짐 7bp',bars:'5m',change:{slipBps:7}},
 {id:'r7:5m:noDelay',set:'live',label:'지금 규칙 · 5분봉 · 3·4단계 추매 대기 끔',bars:'5m',change:{delayAdverse:false}},
 {id:'r7:1m',set:'live',label:'지금 규칙 · 1분봉',bars:'1m',change:{}},
 {id:'r7:1m:noDelay',set:'live',label:'지금 규칙 · 1분봉 · 3·4단계 추매 대기 끔',bars:'1m',change:{delayAdverse:false}},
 {id:'r7:1m:s7',set:'live',label:'지금 규칙 · 1분봉 · 미끄러짐 7bp (중앙값)',bars:'1m',change:{slipBps:7}},
 {id:'r7:1m:s17',set:'live',label:'지금 규칙 · 1분봉 · 미끄러짐 17bp (평균)',bars:'1m',change:{slipBps:17}},
 {id:'r7v2:5m',set:'v2',label:'가상 v2 규칙 · 5분봉',bars:'5m',change:{}},
 {id:'r7v2:1m',set:'v2',label:'가상 v2 규칙 · 1분봉',bars:'1m',change:{}},
 {id:'r7v2:1m:s7',set:'v2',label:'가상 v2 규칙 · 1분봉 · 미끄러짐 7bp',bars:'1m',change:{slipBps:7}},
]);
const P7_SETS=Object.freeze({live:{ref:'r7:5m',cfg:{},params:{}},v2:{ref:'r7v2:5m',cfg:{spacingMinPct:4},params:{shortMult:0.75,shortMinMove:5}}});
/** Part 8's settings (the live best combination: TP 0.8 % net, 20 % partial, runner trail 0.4 %): every one on 1m bars with 7 bp
 * slippage on market fills (the reference r8:1m:s7, = part 7's r7:1m:s7) but the 5m line kept to tie it to parts 1~7. 'maker':
 * the entry at the signal price (a limit filled at it; fills that a limit would miss are not modelled), adds and exits as before. */
const S8={bars:'1m'},C8={slipBps:7};
export const PART8_VARIANTS=Object.freeze([
 {id:'r8:5m',set:'live',label:'지금 규칙 · 5분봉 · 미끄러짐 없음 (1~7부 기준)',bars:'5m',change:{}},
 {id:'r8:1m:s7',set:'live',label:'지금 규칙 · 1분봉 · 미끄러짐 7bp (8부 기준)',...S8,change:{...C8}},
 {id:'r8:tr0.6',set:'live',label:'추적 익절 0.6%',...S8,change:{...C8,trailPct:0.6}},
 {id:'r8:tr0.8',set:'live',label:'추적 익절 0.8%',...S8,change:{...C8,trailPct:0.8}},
 {id:'r8:tr1.2',set:'live',label:'추적 익절 1.2%',...S8,change:{...C8,trailPct:1.2}},
 {id:'r8:full',set:'live',label:'부분 익절 없이 전량 익절 (TP 0.8%)',...S8,change:{...C8,partialTrail:false}},
 {id:'r8:p50tr0.8',set:'live',label:'부분 익절 50% · 추적 0.8%',...S8,change:{...C8,partialPct:50,trailPct:0.8}},
 {id:'r8:tp0.5',set:'live',label:'익절 목표 0.5%',...S8,change:{...C8,tpNetPct:0.5}},
 {id:'r8:tp1.2',set:'live',label:'익절 목표 1.2%',...S8,change:{...C8,tpNetPct:1.2}},
 {id:'r8:maker',set:'live',label:'지정가 진입 (진입만 미끄러짐 없음)',...S8,change:{...C8,entrySlipBps:0}},
 {id:'r8w:5m',set:'w200',label:'상위 200위 · 지금 규칙 · 5분봉',bars:'5m',change:{}},
 {id:'r8w:1m:s7',set:'w200',label:'상위 200위 · 지금 규칙 · 1분봉 · 7bp (기준)',...S8,change:{...C8}},
 {id:'r8w:tr0.8',set:'w200',label:'상위 200위 · 추적 익절 0.8%',...S8,change:{...C8,trailPct:0.8}},
 {id:'r8w:full',set:'w200',label:'상위 200위 · 전량 익절',...S8,change:{...C8,partialTrail:false}},
]);
const P8_SETS=Object.freeze({live:{ref:'r8:1m:s7',spec:'c:best',cfg:{},params:{}},w200:{ref:'r8w:1m:s7',spec:'p8:best200',cfg:{},params:{}}});
export function part8Specs(base){
 const [,best]=bestPlusSpecs(base);
 return [{...best,label:'최고 조합 (지금 · 상위 120위)',filters:['rank120']},
  {...best,id:'p8:best200',kind:'part8',label:'최고 조합 · 상위 200위',filters:['rank200']}];
}
export function part7Specs(base){
 const [,best]=bestPlusSpecs(base);
 return [{...best,label:'최고 조합 (지금 · 상위 120위)',filters:['rank120']},
  {...best,id:'r7:v2spec',kind:'part7',label:'가상 v2 규칙 · 상위 120위',filters:['rank120'],params:{...best.params,...P7_SETS.v2.params}}];
}
/** 1m rows -> stepper bars on the 1m grid (sub: off the 5m grid), each with the 5m candle formed so far (f) for the add delay. */
export function minuteBars(rows){
 const out=[];let bucket=null,f=null;
 for(const r of rows){
  const t=r[0],b5=Math.floor(t/BAR)*BAR;
  if(b5!==bucket){bucket=b5;f={o:r[1],h:r[2],l:r[3],c:r[4]}}else{f={o:f.o,h:Math.max(f.h,r[2]),l:Math.min(f.l,r[3]),c:r[4]}}
  out.push({t,o:r[1],h:r[2],l:r[3],c:r[4],sub:true,f});
 }
 return out;
}
const SESSION_OF={noAsia:'ASIA',noEurope:'EUROPE',noUS:'US'};
/** New entry conditions, applied to the signals before the package's own filters. */
export const FILTERS=Object.freeze({
 trendOnly:{label:'4시간 추세 역방향 신호 모두 제외',test:s=>s.withTrend!==false},
 btcAligned:{label:'BTC 4시간 추세 반대 방향 제외',test:s=>!(s.direction==='LONG'&&s.btcTrend4h==='down')&&!(s.direction==='SHORT'&&s.btcTrend4h==='up')},
 noAsia:{label:'아시아 시간대(09~17시) 신호 제외',group:'session',test:s=>s.session!=='ASIA'},
 noEurope:{label:'유럽 시간대(17~23시) 신호 제외',group:'session',test:s=>s.session!=='EUROPE'},
 noUS:{label:'미국 시간대(23~09시) 신호 제외',group:'session',test:s=>s.session!=='US'},
 top10:{label:'거래대금 상위 10위 코인만',group:'rank',test:s=>s.rank!=null&&s.rank<=10},
 top20:{label:'거래대금 상위 20위 코인만',group:'rank',test:s=>s.rank!=null&&s.rank<=20},
 top30:{label:'거래대금 상위 30위 코인만',group:'rank',test:s=>s.rank!=null&&s.rank<=30},
 top60:{label:'거래대금 상위 60위 코인만',group:'rank',test:s=>s.rank!=null&&s.rank<=60},
 maxMove8:{label:'8% 넘는 급변 신호 제외',test:s=>!(Number(s.movePct)>8)},
 noWeekend:{label:'주말(토·일) 신호 제외',test:s=>{const w=new Date(s.at+KST_MS).getUTCDay();return w!==0&&w!==6}},
});
/** Part 5's entry filters, kept apart from FILTERS (part 1's stage-1 settings are built from FILTERS). */
export const PART5_FILTERS=Object.freeze({
 // Part 5: the month's rank by the previous month's volume (BTC / ETH always in, as in the live list), and KST time windows.
 rank120:{label:'거래대금 상위 120위 (지금)',group:'rankWide',test:s=>inTop(s,120)},
 rank150:{label:'거래대금 상위 150위',group:'rankWide',test:s=>inTop(s,150)},
 rank200:{label:'거래대금 상위 200위',group:'rankWide',test:s=>inTop(s,200)},
 rank300:{label:'거래대금 상위 300위',group:'rankWide',test:s=>inTop(s,300)},
 noDawn:{label:'새벽(0~6시) 진입 안 함',group:'kstWindow',test:s=>kstHour(s.at)>=6},
 noMorning:{label:'오전(6~12시) 진입 안 함',group:'kstWindow',test:s=>{const h=kstHour(s.at);return h<6||h>=12}},
 noAfternoon:{label:'오후(12~18시) 진입 안 함',group:'kstWindow',test:s=>{const h=kstHour(s.at);return h<12||h>=18}},
 noEvening:{label:'저녁(18~24시) 진입 안 함',group:'kstWindow',test:s=>kstHour(s.at)<18},
 amOnly:{label:'0~12시에만 진입',group:'kstWindow',test:s=>kstHour(s.at)<12},
 pmOnly:{label:'12~24시에만 진입',group:'kstWindow',test:s=>kstHour(s.at)>=12},
 noUS2:{label:'21~23시(미국장 앞) 진입 안 함',group:'kstWindow',test:s=>{const h=kstHour(s.at);return h<21||h>=23}},
 noUS3:{label:'21~24시(미국장 앞뒤) 진입 안 함',group:'kstWindow',test:s=>kstHour(s.at)<21},
 // 24h quote volume at the signal (Binance 5m bars: sum of volume x close over the 288 bars up to it); unknown passes.
 vol2m:{label:'24시간 거래대금 $2M 이상',test:s=>s.vol24USD==null||Number(s.vol24USD)>=2e6},
});
function inTop(s,n){return (s.rank!=null&&s.rank<=n)||LONG_STUDY_DEFAULTS.always.includes(s.symbol)}
const DIM_LABEL={minScore:'최소 점수',euBlock:'유럽 시간 역추세 차단',blockBShort:'B등급 숏 차단',shortMinMove:'숏 최소 급변',weights:'점수 가중치',shortMult:'숏 크기',
 longOnly:'롱만',slots:'동시 보유 수',maxSameSide:'같은 방향 최대',lossCooldownMin:'손실 후 같은 코인 쉬는 시간',steps:'사다리 단계',tpNetPct:'익절 목표',partialPct:'부분 익절',
 trail:'추적 익절',fullStepLine:'4단계 후 최종선',budgetMult:'1건 크기',maxHoldMin:'최대 보유'};
const WEIGHT_LABEL={base:'기본',noRsi:'RSI 점수 빼기',noVolume:'거래량 점수 빼기',noRR:'손익비 점수 빼기',trend15:'추세 점수 1.5배',move13:'급변 점수 1.3배',retrace15:'되돌림 점수 1.5배'};
export function paramLabel(d,v){
 const L=DIM_LABEL[d]??d;
 if(d==='weights')return `${L}: ${WEIGHT_LABEL[v]??v}`;
 if(typeof v==='boolean')return `${L} ${v?'켜기':'끄기'}`;
 if(d==='maxHoldMin')return `${L} ${v/60}시간`;
 if(d==='lossCooldownMin')return `${L} ${v}분`;
 if(d==='tpNetPct'||d==='shortMinMove')return `${L} ${v}%`;
 if(d==='partialPct')return `${L} ${v}%`;
 if(d==='trail')return `${L} ${String(v).startsWith('atr')?`ATR ${String(v).slice(3)}배`:`${v}%`}`;
 if(d==='fullStepLine')return `${L} ROE -${v}%`;
 if(d==='shortMult'||d==='budgetMult')return `${L} ${v}배`;
 if(d==='steps')return `${L} ${String(v).replaceAll('-','·')}`;
 if(d==='slots')return `${L} ${v}개 (총 증거금 같게)`;
 return `${L} ${v}`;
}
/** remove: turns a live condition off; add: a new condition; tune: another value. */
export function paramType(d,v,B){
 if((d==='euBlock'||d==='blockBShort')&&v===false&&B[d]===true)return 'remove';
 if((d==='euBlock'||d==='blockBShort')&&v===true&&B[d]===false)return 'add';
 if(d==='shortMinMove')return Number(v)===0&&Number(B[d])>0?'remove':Number(B[d])===0&&Number(v)>0?'add':'tune';
 if(d==='weights'&&String(v).startsWith('no'))return 'remove';
 if(d==='longOnly'&&v===true)return 'remove';
 return 'tune';
}
/** Seeded random numbers (mulberry32). */
function rng(seed){let a=seed>>>0;return ()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296}}
const sameParams=(a,b)=>Object.keys(STUDY_DIMS).every(k=>String(a[k])===String(b[k]));
/** Stage 1 settings, the same list in every chunk: id, kind, label, type, detect, params, filters. */
export function stageOneSpecs(base,{randomSamples=LONG_STUDY_DEFAULTS.randomSamples,seed=LONG_STUDY_DEFAULTS.seed,detectVariants=LONG_STUDY_DEFAULTS.detectVariants}={}){
 const B=baselineParams(base),out=[{id:'base',kind:'base',label:'지금 설정',type:'base',detect:'base',params:B,filters:[]}];
 for(const [d,vals] of Object.entries(STUDY_DIMS))for(const v of vals)if(String(v)!==String(B[d]))
  out.push({id:`p:${d}=${v}`,kind:'param',dim:d,value:v,label:paramLabel(d,v),type:paramType(d,v,B),detect:'base',params:{...B,[d]:v},filters:[]});
 for(const c of STUDY_CANDIDATES){const p={...B,...c.change};if(!sameParams(p,B))out.push({id:`c:${c.name}`,kind:'candidate',label:c.label,type:'tune',detect:'base',params:p,filters:[]})}
 if(detectVariants)for(const [k,v] of Object.entries(DETECT_VARIANTS))out.push({id:`d:${k}`,kind:'detect',dim:'detect',value:k,label:v.label,type:v.type??'tune',detect:k,params:B,filters:[]});
 for(const [k,v] of Object.entries(FILTERS))out.push({id:`f:${k}`,kind:'filter',dim:`filter:${k}`,value:k,label:v.label,type:'add',detect:'base',params:B,filters:[k]});
 const rand=rng(seed),pick=a=>a[Math.floor(rand()*a.length)];
 for(let i=0;i<randomSamples;i++){const p={};for(const [d,vals] of Object.entries(STUDY_DIMS))p[d]=pick(vals);if(!sameParams(p,B))out.push({id:`r:${i}`,kind:'random',label:`무작위 ${i+1}`,type:'tune',detect:'base',params:p,filters:[]})}
 return out;
}

/** Part 2's held-score settings (user 2026-12-15 "2부에 넣어줘"): while a trade is held, its score is worked out again at
 * each closed 5m bar on that coin's own last 60 bars (the same detection and score as an entry, its side only); the first
 * time it is below 70 the adds stop for good (stopAdds), or the trade closes at the next 5m open (close, for comparison).
 * Everything else is the live rules. Backtest only: nothing live reads these. */
export const HELD_SCORE_SPECS=Object.freeze([
 {key:'score70-adds',label:'보유 중 점수 70 아래면 추매 중단',hold:{min:70,mode:'stopAdds'}},
 {key:'score70-close',label:'보유 중 점수 70 아래면 청산',hold:{min:70,mode:'close'}},
]);
export function heldScoreSpecs(base){
 const B=baselineParams(base);
 return HELD_SCORE_SPECS.map(h=>({id:`h:${h.key}`,kind:'hold',dim:'heldScore',value:h.key,label:h.label,type:'add',detect:'base',params:B,filters:[],hold:{...h.hold}}));
}
/** Part 2's zone-add settings (user 2026-12-16 "진행해", after "그럼 추매하는 구간이 어떤 게 좋은 거지"): the next add goes to a
 * strong 4H / 1D volume zone between half the spacing and the spacing (the executor's ladderNextAdd), at double units
 * (ladderZoneBoost, the live way) or at the same units, against the fixed spacing every other setting uses. Zones from the
 * coin's 4H candles closed before that moment (1D = six 4H candles); the 고래 매물대 has no history, so it is not in it.
 * Everything else is the live rules. Backtest only: nothing live reads these. */
export const ZONE_ADD_SPECS=Object.freeze([
 {key:'zone-4h1d',label:'4시간·1일 매물대 추매 (실계좌 방식 · 2배)',boost:true},
 {key:'zone-4h1d-same',label:'4시간·1일 매물대 자리에서 추매 (크기 그대로)',boost:false},
]);
export function zoneAddSpecs(base){
 const B=baselineParams(base);
 return ZONE_ADD_SPECS.map(z=>({id:`z:${z.key}`,kind:'zone',dim:'zoneAdd',value:z.key,label:z.label,type:'add',detect:'base',params:B,filters:[],zoneAdd:{boost:z.boost}}));
}
/** 1D rows from 4H rows (UTC days of six 4H candles), in the [t, o, h, l, c, v, closeTime] row form. */
export function dailyFrom4h(rows){
 const D=86400000,out=[];let cur=null;
 for(const r of Array.isArray(rows)?rows:[]){
  const d=Math.floor(Number(r[0])/D)*D;
  if(!cur||cur.d!==d){if(cur&&cur.n===6)out.push([cur.d,cur.o,cur.h,cur.l,cur.c,cur.v,cur.d+D-1]);cur={d,o:+r[1],h:+r[2],l:+r[3],c:+r[4],v:+r[5],n:1};continue}
  cur.h=Math.max(cur.h,+r[2]);cur.l=Math.min(cur.l,+r[3]);cur.c=+r[4];cur.v+=+r[5];cur.n++;
 }
 if(cur&&cur.n===6)out.push([cur.d,cur.o,cur.h,cur.l,cur.c,cur.v,cur.d+D-1]);
 return out;
}
// A price grid for the volume profile (no exchange tick size here): a power of ten five places below the lowest price.
const studyTick=rows=>{let lo=Infinity;for(const r of rows)if(+r[3]>0&&+r[3]<lo)lo=+r[3];if(!Number.isFinite(lo))return null;
 const e=Math.floor(Math.log10(lo))-5;return e>=0?'1'+'0'.repeat(e):'0.'+'0'.repeat(-e-1)+'1'};
/** The strong zones of one coin at time t for one side, read again once per 4H candle (the executor's #ladderVolumeZones). */
export function studyZoneReader(rows4h,symbol='STUDYUSDT'){
 const h4=Array.isArray(rows4h)?rows4h:[];if(!h4.length)return ()=>[];
 const tick=studyTick(h4);if(!tick)return ()=>[];
 const d1=dailyFrom4h(h4),sym=/^[A-Z0-9]{2,24}USDT$/.test(String(symbol))?symbol:'STUDYUSDT',b4=zoneBook(h4,{symbol:sym,tickSize:tick,interval:'4h'}),b1=zoneBook(d1,{symbol:sym,tickSize:tick,interval:'1d'}),memo=new Map();
 return (t,direction)=>{
  const k=`${Math.floor(t/(4*3600000))}|${direction}`;if(memo.has(k))return memo.get(k);
  let end=0;{let lo=0,hi=h4.length;while(lo<hi){const m=(lo+hi)>>1;if(Number(h4[m][6])<t)lo=m+1;else hi=m}end=lo}
  let list=[];
  try{list=strongZones({zones4h:b4(t),zones1d:b1(t),rows4h:h4.slice(Math.max(0,end-180),end),direction})}catch{list=[]}
  if(memo.size>5000)memo.clear();
  memo.set(k,list);return list;
 };
}
// The hold-time grid's own caps (slot_grid.mjs holdGridSpecs): the cap after the 4th fill and the runner's cap, 0 = none.
const holdCaps=(c,p)=>{const o={...c};
 if(p?.fullHoldMin!=null&&Number.isFinite(Number(p.fullHoldMin)))o.fullStepMaxHoldMin=Number(p.fullHoldMin);
 if(p?.runnerHoldMin!=null&&Number.isFinite(Number(p.runnerHoldMin)))o.runnerMaxHoldMin=Number(p.runnerHoldMin);
 return o};
const specConfig=(base,spec)=>{const c=holdCaps(studyConfig(base,spec.params),spec.params);const h=spec.hold?{...c,heldScore:{min:spec.hold.min,mode:spec.hold.mode}}:c;return spec.zoneAdd?{...h,zoneAdds:{boost:spec.zoneAdd.boost!==false}}:h};

// ---- One chunk ---------------------------------------------------------------------------------------------------------------
const GROUP_KEYS=['band','side','session','trend','btc','rank','move'];
const bandOf=s=>{const v=Math.floor(s.score/5)*5;return v>=90?'90+':`${v}-${v+4}`};
const groupOf={
 band:bandOf,side:s=>s.direction,session:s=>s.session,
 trend:s=>s.withTrend===true?'WITH':s.withTrend===false?'AGAINST':'NONE',
 btc:s=>{const b=s.btcTrend4h;if(b!=='up'&&b!=='down')return 'NONE';return (b==='up')===(s.direction==='LONG')?'WITH':'AGAINST'},
 rank:s=>s.rank==null?'NONE':s.rank<=10?'1-10':s.rank<=30?'11-30':s.rank<=60?'31-60':'61+',
 move:s=>{const m=Number(s.movePct);return !Number.isFinite(m)?'NONE':m<3.5?'<3.5':m<5?'3.5-5':m<8?'5-8':'8+'},
 // Part 5: KST entry hour and 6-hour window, and the wider rank bands.
 hour:s=>String(kstHour(s.at)).padStart(2,'0'),
 window:s=>['dawn','morning','afternoon','evening'][Math.floor(kstHour(s.at)/6)],
 rankWide:s=>s.rank==null?'NONE':s.rank<=120?'1-120':s.rank<=150?'121-150':s.rank<=200?'151-200':s.rank<=300?'201-300':'301+',
};
export const PART5_GROUP_KEYS=Object.freeze(['hour','window','side','rankWide']);
/** At most cap.max new entries per KST 6-hour window ('6h'), KST day ('day') or KST half day ('half': cap.max {am, pm}, 0~12 / 12~24),
 * on top of the package's entry rules. */
export function applyEntryCap(rows,cfg,cap){
 const winOf=t=>cap.per==='day'?kstDay(t):cap.per==='half'?`${kstDay(t)}|${kstHour(t)<12?'am':'pm'}`:`${kstDay(t)}|${Math.floor(kstHour(t)/6)}`;
 const maxOf=t=>typeof cap.max==='object'?Number(cap.max[kstHour(t)<12?'am':'pm'])||0:cap.max;
 const taken=[],count=new Map();
 for(const r of [...rows].sort((a,b)=>a.at-b.at)){
  if(portfolioSkipReason(r,taken,cfg))continue;
  const w=winOf(r.at),n=count.get(w)||0;if(n>=maxOf(r.at))continue;
  count.set(w,n+1);taken.push(r);
 }
 return taken;
}
const closedRow=r=>r&&!r.open&&r.reason!=='OPEN'&&r.reason!=='DATA_END';
/** Closed trades by KST exit day: [dayIndex, net, trades, wins, grossWin, grossLoss, worstTrade, finalLines]. */
export function dailySeries(rows){
 const by=new Map();
 for(const r of rows){
  if(!closedRow(r))continue;
  const d=dayIndex(r.exitAt);let x=by.get(d);if(!x){x=[d,0,0,0,0,0,0,0];by.set(d,x)}
  x[1]+=r.net;x[2]++;if(r.net>0){x[3]++;x[4]+=r.net}else x[5]-=r.net;if(r.net<x[6])x[6]=r.net;
  if(r.reason==='FINAL_LINE'||r.reason==='EMERGENCY_ROE_STOP')x[7]++;
 }
 return [...by.values()].sort((a,b)=>a[0]-b[0]).map(x=>x.map((v,i)=>i===0||i===2||i===3||i===7?v:r4(v)));
}
/** The exposure replay's account per KST day: [dayIndex, change, low, high, ownDrawdown] (USD from the day's start). */
export function curveDayStats(curve,C){
 const out=[];let cur=null,last=C;
 for(const p of curve||[]){
  const d=dayIndex(p.t-1);
  if(!cur||cur.d!==d){if(cur)out.push(cur);cur={d,start:last,low:last,high:last,peak:last,dd:0}}
  const e=p.eq;if(e<cur.low)cur.low=e;if(e>cur.high)cur.high=e;if(e>cur.peak)cur.peak=e;if(e-cur.peak<cur.dd)cur.dd=e-cur.peak;last=e;cur.end=e;
 }
 if(cur)out.push(cur);
 return out.map(x=>[x.d,r4(x.end-x.start),r4(x.low-x.start),r4(x.high-x.start),r4(x.dd)]);
}
const sumGroups=(acc,key,rows)=>{for(const [s,r] of rows){if(!closedRow(r))continue;const g=`${key}:${groupOf[key](s)}`;const a=acc[g]??=[0,0,0,0,0];a[0]++;if(r.net>0){a[1]++;a[3]+=r.net}else a[4]-=r.net;a[2]+=r.net}};
/** The cache key of a replay: every config value but the pure entry filters and portfolio rules. */
const FILTER_FIELDS=new Set(['minScore','euBlockCounterTrend','blockBShort','shortMinMovePct','sides','maxOpen','maxOpenWhenAdding','maxSameSide','symbolLossCooldownMin','scoreWeights','euShortMinScore']);
const replayKey=(cfg,detect)=>detect+'|'+JSON.stringify(Object.keys(cfg).sort().filter(k=>!FILTER_FIELDS.has(k)).map(k=>[k,cfg[k]]));

/**
 * One chunk: read (or load) its bars, find the signals of every detection setting used, replay every setting and the
 * day-stop / exposure runs, and return the daily series (no bars). specs: the settings; exposure: ids replayed with the live
 * entry rules and the current day stop (runExposureReplay); dayStops: true for the package's day-stop comparison.
 */
export async function processChunk({chunk,specs,universe,get,payload,O,btcTrendAt,btc4hRows=null,readCap,now,cacheDir=null,exposure=[],dayStops=true,groups=true,budgetRuns=[],groupsIds=null,groupKeys=PART5_GROUP_KEYS,withInfo=false,resolution=null,
 onProgress=()=>{},yieldFn=()=>new Promise(r=>setImmediate(r)),shouldPause=()=>false}){
 const t0=Date.now(),base=payload.replay,detect0=payload.detect||{},C=replayCapitalUSD(base)??100;
 const segs=chunkSegments(chunk,universe,{readCap});
 const bars=new Map(),trends=new Map(),rows4h=new Map(),missing=[];
 if(cacheDir)fs.mkdirSync(cacheDir,{recursive:true});
 // 4H trend rows per coin: 310 candles before its first segment to its last.
 const bySym=new Map();for(const s of segs){const x=bySym.get(s.symbol);if(!x)bySym.set(s.symbol,{from:s.from,to:s.to});else{x.from=Math.min(x.from,s.from);x.to=Math.max(x.to,s.to)}}
 let ix=0;
 for(const s of segs){
  if(shouldPause()){const e=Error('PAUSE');e.code='PAUSE';throw e}
  onProgress({phase:'READ',chunk:chunk.id,index:++ix,of:segs.length,coin:s.symbol,requests:get?.stats?.requests??null});
  const file=cacheDir?path.join(cacheDir,`${s.key.replace(/[^A-Z0-9@-]/gi,'_')}.bin`):null;
  try{
   if(!trends.has(s.symbol)){
    const tf=file?path.join(cacheDir,`${s.symbol}.4h.json`):null;
    let h4=tf?readJson(tf,null):null;
    if(!h4){const w=bySym.get(s.symbol);h4=s.symbol==='BTCUSDT'&&payload._btc4h?null:await readRows(get,s.symbol,'4h',w.from-310*H4,w.to,{limit:O.limit,concurrency:O.concurrency});if(tf&&h4)writeJson(tf,h4)}
    trends.set(s.symbol,h4?trendReader(h4):btcTrendAt);
    rows4h.set(s.symbol,h4??(s.symbol==='BTCUSDT'?btc4hRows:null));
   }
   let b=null;
   if(file&&fs.existsSync(file)){try{b=StudyBars.fromBuffer(fs.readFileSync(file))}catch{b=null}}
   if(!b){
    const rows=await readRows(get,s.symbol,'5m',s.readFrom,s.readTo,{limit:O.limit,concurrency:O.concurrency});
    b=StudyBars.fromRows(rows);
    if(file){try{fs.writeFileSync(file+'.tmp',b.toBuffer());fs.renameSync(file+'.tmp',file)}catch{}}
   }
   if(b.length<100){missing.push(s.key);continue}
   bars.set(s.key,b);
  }catch(e){if(FATAL.has(e?.code))throw e;missing.push(s.key)}
  await yieldFn();
 }
 const segOf=new Map();for(const s of segs)if(bars.has(s.key)){if(!segOf.has(s.symbol))segOf.set(s.symbol,[]);segOf.get(s.symbol).push(s)}
 const barsFor=(sig,cfg)=>{const list=segOf.get(sig.symbol);const s=list?.find(x=>sig.at>=x.from&&sig.at<x.to)??list?.find(x=>sig.at>=x.readFrom&&sig.at<x.readTo);return s?replayBarRange(bars.get(s.key),sig,cfg):null};
 // Signals of one detection setting, scored and opened to the pool floor (each setting applies its own filters).
 const pcfg=poolConfig(base,O.poolMinScore),pools=new Map(),counts={};
 const poolOf=name=>{
  if(pools.has(name))return pools.get(name);
  const det=detectOf(detect0,name),recs=[];
  for(const s of segs){
   const b=bars.get(s.key);if(!b)continue;
   const found=detectSymbolSignals({symbol:s.symbol,cols:b.columns(),from:s.from,to:s.to,detect:det,trendAt:trends.get(s.symbol)??btcTrendAt,btcTrendAt});
   const cols=b.columns(),T=cols.t,nb=cols.n??T.length;
   for(const r of found){
    r.rank=s.ranks[monthOf(r.at)]??null;
    // 24h quote volume up to the signal bar (the 288 5m bars closing at or before it); null without a full day of bars.
    let lo=0,hi=nb-1,i=-1;while(lo<=hi){const m=(lo+hi)>>1;if(T[m]===r.at-BAR){i=m;break}if(T[m]<r.at-BAR)lo=m+1;else hi=m-1}
    if(i>=287&&T[i]-T[i-287]===287*BAR){let q=0;for(let j=i-287;j<=i;j++)q+=cols.v[j]*cols.c[j];r.vol24USD=q}else r.vol24USD=null;
    recs.push(r);
   }
  }
  recs.sort((a,b)=>a.at-b.at||(a.symbol<b.symbol?-1:1));
  const pool=[];
  for(const rec of recs){const p=prepareReplaySignal(rec,pcfg);if(p.ok)pool.push({...p.sig,parts:scoreParts(rec),rank:rec.rank,netRR:rec.plan?.netRR??null,vol24USD:rec.vol24USD??null})}
  counts[name]={records:recs.length,pool:pool.length};
  pools.set(name,pool);return pool;
 };
 const selectFor=spec=>{
  const cfg=specConfig(base,spec);
  let pool=poolOf(spec.detect);
  for(const f of spec.filters||[]){const t=(FILTERS[f]??PART5_FILTERS[f])?.test;if(t)pool=pool.filter(t)}
  let signals=studySelect(pool,cfg,{cooldownMs:O.cooldownMs}).signals;
  // Part 5 sizing by KST hour: [fromHour, toHour, mult] rows scale the signal's own size (tier x session).
  if(spec.sizeBy)signals=signals.map(x=>{const h=kstHour(x.at),r=spec.sizeBy.find(([a,b])=>h>=a&&h<b);return r?{...x,sizeMult:+((Number(x.sizeMult)||1)*r[2]).toFixed(4)}:x});
  return {cfg,signals};
 };
 let cacheKey=null,cache=new Map(),replays=0;
 // ATR(1H) at a signal depends only on its coin's bars before it (atr1hFromBars), the same in every setting: worked out once.
 const atrMemo=new Map();
 // Held score (part 2's 'hold' settings): the score at the close of the 5m bar that ends at t, from the coin's 60 bars up to
 // it, the trade's side only (detectScalpReversal only), its 4H / BTC trend then and the entry's net RR; null without them.
 const heldMemo=new Map(),setDetect=(detect0.settings)||{};
 const heldScoreAt=(sig,t,cfg)=>{
  const mk=`${sig.symbol}|${sig.direction}|${t}|${sig.netRR}`;
  if(heldMemo.has(mk))return heldMemo.get(mk);
  let out=null;
  const seg=segOf.get(sig.symbol)?.find(x=>t>x.readFrom&&t<=x.readTo);
  const cols=seg?bars.get(seg.key)?.columns():null;
  if(cols){
   const T=cols.t,n=cols.n??T.length;let lo=0,hi=n-1,i=-1;
   while(lo<=hi){const m=(lo+hi)>>1;if(T[m]===t-BAR){i=m;break}if(T[m]<t-BAR)lo=m+1;else hi=m-1}
   if(i>=59&&T[i]-T[i-59]===59*BAR){
    const rows=new Array(60);
    for(let k=0;k<60;k++){const j=i-59+k;rows[k]=[T[j],cols.o[j],cols.h[j],cols.l[j],cols.c[j],cols.v[j],T[j]+BAR-1]}
    const d=detectScalpReversal(rows,{symbol:sig.symbol,now:t+1000,interval:'5m',settings:setDetect,only:sig.direction});
    if(d?.evidence){
     const trend=(trends.get(sig.symbol)??btcTrendAt)(t),btc=sig.symbol==='BTCUSDT'?trend:btcTrendAt(t);
     const v=replayScore({direction:sig.direction,evidence:d.evidence,trend4h:trend,btcTrend4h:btc,plan:{netRR:sig.netRR}},cfg);
     out=Number.isFinite(v)?v:null;
    }
   }
  }
  if(heldMemo.size>200000)heldMemo.clear();
  heldMemo.set(mk,out);return out;
 };
 // Zone adds (part 2's 'zone' settings): one strong-zone reader per coin from its 4H rows.
 const zoneReaders=new Map(),zoneReaderOf=sym=>{if(!zoneReaders.has(sym))zoneReaders.set(sym,studyZoneReader(rows4h.get(sym),sym));return zoneReaders.get(sym)};
 const replayOne=(s,cfg,k)=>{
  if(k!==cacheKey){cacheKey=k;cache=new Map()}
  const ck=`${s.key}|${s.sizeMult}`;
  if(cache.has(ck))return cache.get(ck);
  const b=barsFor(s,cfg);let r=null;
  if(b&&b.length){
   if(s.atr1hPct===undefined){const mk=`${s.symbol}|${s.at}`;let a=atrMemo.get(mk);if(a===undefined){a=atr1hFromBars(b,s.at);a=Number.isFinite(a)?a:null;atrMemo.set(mk,a)}s.atr1hPct=a}
   const zr=cfg.zoneAdds?zoneReaderOf(s.symbol):null;
   r=simulateLadderReplay(s,b,cfg.heldScore?{...cfg,heldScore:{...cfg.heldScore,scoreAt:t=>heldScoreAt(s,t,cfg)}}:zr?{...cfg,addZones:t=>zr(t,s.direction),zoneBoost:cfg.zoneAdds.boost}:cfg);replays++;
  }
  if(r&&r.open&&r.exitAt<readCap-30*MIN)r.reason='DATA_END';
  cache.set(ck,r);return r;
 };
 const series={},groupSums={},poolGroups={},picked={},groupsById={};
 // Settings by detection, then by replay key, so the cache serves a whole group.
 const order=specs.map(s=>({s,cfg:specConfig(base,s)})).map(x=>({...x,k:replayKey(x.cfg,x.s.detect)}))
  .sort((a,b)=>(a.s.detect===b.s.detect?0:a.s.detect==='base'?-1:b.s.detect==='base'?1:a.s.detect<b.s.detect?-1:1)||(a.k<b.k?-1:a.k>b.k?1:0));
 let done=0,lastDetect=null;
 // Checkpoint: the finished settings' series are saved along the way, so a restart (a deploy) goes on from there rather than
 // replaying the whole chunk again. Keyed by the chunk and the exact settings, so a different list starts afresh.
 const partFile=cacheDir?path.join(cacheDir,`partial-${crypto.createHash('sha1').update(JSON.stringify([chunk.id,specs.map(s=>[s.id,s.detect,s.params,s.filters||null,...(s.cap?[s.cap]:[]),...(s.sizeBy?[s.sizeBy]:[])]),groups,dayStops,exposure,...(groupsIds?[groupsIds]:[])])).digest('hex').slice(0,16)}.json`):null;
 const part=partFile?readJson(partFile,null):null;
 if(part&&part.chunk===chunk.id&&part.series){Object.assign(series,part.series);Object.assign(groupSums,part.groupSums||{});Object.assign(counts,part.counts||{});Object.assign(picked,part.picked||{});Object.assign(groupsById,part.groupsById||{});replays=part.replays||0}
 let savedAt=Date.now();
 const savePart=()=>{if(!partFile)return;try{writeJson(partFile,{chunk:chunk.id,series,groupSums,counts,picked,groupsById,replays})}catch{}savedAt=Date.now()};
 for(const {s:spec,k} of order){
  if(lastDetect!==null&&spec.detect!==lastDetect&&lastDetect!=='base')pools.delete(lastDetect); // a variant's signals go once its settings are done
  lastDetect=spec.detect;
  if(series[spec.id]){done++;continue}
  const {cfg,signals}=selectFor(spec);
  const rows=[];for(const s of signals){const r=replayOne(s,cfg,k);if(r)rows.push(r)}
  const taken=spec.cap?applyEntryCap(rows,cfg,spec.cap):applyPortfolioRules(rows,cfg).rows;
  // The grid's entry rules on the same replayed trades (slot_grid.mjs); picked = [replayed trades, taken].
  if(spec.grid){
   const sc=new Map(signals.map(s=>[`${s.symbol}|${s.direction}|${s.at}`,s.score]));
   for(const r of rows)if(r.score===undefined)r.score=sc.get(`${r.symbol}|${r.direction}|${r.at}`)??null;
   for(const g of spec.grid){const tk=gridPick(rows,g.rule,cfg);series[g.id]=dailySeries(tk);picked[g.id]=[rows.length,tk.length]}
  }
  picked[spec.id]=[rows.length,taken.length];
  series[spec.id]=dailySeries(taken);
  if(groups&&spec.id==='base'){
   const bySig=new Map(signals.map(s=>[`${s.symbol}|${s.direction}|${s.at}`,s]));
   const pairs=taken.map(r=>[bySig.get(`${r.symbol}|${r.direction}|${r.at}`),r]).filter(p=>p[0]);
   for(const g of GROUP_KEYS)sumGroups(groupSums,g,pairs);
  }
  // Part 5: the chosen settings' trades by group (KST hour and window, side, wider rank bands).
  if(groupsIds?.includes(spec.id)){
   const bySig=new Map(signals.map(s=>[`${s.symbol}|${s.direction}|${s.at}`,s]));
   const pairs=taken.map(r=>[bySig.get(`${r.symbol}|${r.direction}|${r.at}`),r]).filter(p=>p[0]);
   const acc=groupsById[spec.id]={};for(const g of groupKeys)sumGroups(acc,g,pairs);
  }
  if(Date.now()-savedAt>=O.checkpointMs)savePart();
  if(++done%10===0||spec.kind==='detect'||spec.kind==='hold'){onProgress({phase:'REPLAY',chunk:chunk.id,done,of:order.length});await yieldFn()}
 }
 savePart();
 cache=new Map();cacheKey=null;
 // Part 7: the same signals on 5m and 1m bars (paired: a signal without full 1m bars is left out of every setting).
 const resolutionOut=resolution?await resolutionRuns({specs,selectFor,barsFor,get,readCap,O,resolution,onProgress:p=>onProgress({...p,chunk:chunk.id}),yieldFn,shouldPause}):null;
 if(resolutionOut)Object.assign(series,resolutionOut.series);
 // Signal quality: every pool signal at the package's exits and one size, no portfolio limit.
 if(groups){
  const B=specs.find(s=>s.id==='base')?.params??baselineParams(base);
  const cfg={...studyConfig(base,{...B,minScore:0,euBlock:false,blockBShort:false,shortMinMove:0}),scoreTierSizing:false,sessionEuMult:1,sideMult:{SHORT:1}};
  const sel=studySelect(poolOf('base'),{...cfg,minScore:0},{cooldownMs:O.cooldownMs}).signals,k='signals|'+replayKey(cfg,'base');
  const pairs=[];for(const s of sel){const r=replayOne(s,cfg,k);if(r)pairs.push([s,r])}
  for(const g of GROUP_KEYS)sumGroups(poolGroups,g,pairs);
  cache=new Map();cacheKey=null;
 }
 // The live entry rules side by side (runExposureReplay): the package's day stops, and the exposure ids at the current one.
 const runs={},stops={},infos={};
 const runFor=async(spec,pct,key,over=null,extra={})=>{
  const sel=selectFor(spec),cfg=over?{...sel.cfg,...over}:sel.cfg,signals=sel.signals;
  const run=runExposureReplay(signals,null,cfg,{rule:{...(pct===null?{}:{dayStopPct:pct,dayStopBase:'CAPITAL'}),...extra},capitalUSD:C,now:readCap,barsFor:(s,c)=>barsFor(s,c)});
  runs[key]=curveDayStats(run.curve,C);
  // Part 6: what the run took and skipped, and the margin model's peaks (the replay's own figures, no curve).
  if(withInfo){const rows=run.rows.filter(Boolean);infos[key]={trades:rows.length,wins:rows.filter(r=>r.net>0).length,signals:signals.length,skipped:{...run.skipped},
   ...(run.marginStats?{margin:run.marginStats}:{}),addHolds:(run.addBlocks||[]).length,final:rows.filter(r=>r.reason==='LADDER_FINAL_LINE'||r.reason==='FINAL_LINE'||r.reason==='EMERGENCY_ROE_STOP').length}}
  stops[key]=(run.stopDays||[]).map(d=>[dayIndex(d.at),r4(d.lossUSD)]);
  run.curve.length=0;
  await yieldFn();
 };
 const baseSpec=specs.find(s=>s.id==='base');
 if(dayStops&&baseSpec)for(const p of O.dayStopPcts)await runFor(baseSpec,p,p===null?'off':`stop${p}`);
 for(const id of exposure){const sp=specs.find(s=>s.id===id);if(sp)await runFor(sp,O.currentDayStopPct,`x:${id}`)}
 // The grid's loss-budget runs (slot_grid.mjs slotGridBudgetRuns): the package's signals, the current day stop.
 for(const b of budgetRuns){if(shouldPause()){const e=Error('PAUSE');e.code='PAUSE';throw e}const sp=b.spec?specs.find(s=>s.id===b.spec):baseSpec;if(sp){onProgress({phase:'BUDGET',chunk:chunk.id,key:b.key});await runFor(sp,O.currentDayStopPct,b.key.startsWith('x6:')?b.key:`b:${b.key}`,b.over,b.rule)}}
 const coins=new Set(segs.map(s=>s.symbol));
 const res={id:chunk.id,from:chunk.fromDay,to:chunk.toDay,holdout:chunk.holdout,coins:coins.size,segments:segs.length,missing,signals:counts,replays,
  series,picked,exposure:runs,stopDays:stops,...(withInfo?{exposureInfo:infos}:{}),...(resolutionOut?{resolution:resolutionOut.stats}:{}),groups:groups?{trades:groupSums,signals:poolGroups}:null,...(groupsIds?{groupsById}:{}),ms:Date.now()-t0};
 bars.clear();pools.clear();
 return res;
}

/** Part 7 inside one chunk: for each setting set, its spec's signals, each read on 1m bars from its 5m bucket to the hold cap +1 h
 * (one read a signal, shared by the sets); a signal whose 1m bars do not cover its 5m replay is left out of every setting. Each
 * setting replays the kept signals on its bars, then the live entry rules pick from them (applyPortfolioRules) -> its daily series.
 * stats per setting: kept signals, wins, net, final-line exits, adds held, and against its set's 5m reference the signals that
 * turned from a win to a loss and back. */
export async function resolutionRuns({specs,selectFor,barsFor,get,readCap,O,resolution,onProgress=()=>{},yieldFn=()=>{},shouldPause=()=>false}){
 const variants=resolution.variants||PART7_VARIANTS,sets=resolution.sets||P7_SETS,memo=new Map();
 const series={},stats={};
 const read1m=async(sym,from,to)=>{const k=`${sym}|${from}|${to}`;if(memo.has(k))return memo.get(k);let rows=null;
  try{rows=await readRows(get,sym,'1m',from,to,{limit:500,concurrency:1})}catch(e){if(FATAL.has(e?.code))throw e;rows=null}
  memo.set(k,rows);return rows};
 for(const [name,set] of Object.entries(sets)){
  const spec=specs.find(s=>s.id===(set.spec??(name==='live'?'c:best':'r7:v2spec')));if(!spec)continue;
  const sel=selectFor(spec),cfg={...sel.cfg,...set.cfg};
  const vs=variants.filter(v=>v.set===name);if(!vs.length)continue;
  const rows=Object.fromEntries(vs.map(v=>[v.id,[]])),st={signals:sel.signals.length,kept:0,noBars5:0,no1m:0,short1m:0};
  const pair=Object.fromEntries(vs.map(v=>[v.id,{n:0,wins:0,net:0,finalLine:0,flipLoss:0,flipWin:0}]));
  let i=0;
  for(const s0 of sel.signals){
   if(shouldPause()){const e=Error('PAUSE');e.code='PAUSE';throw e}
   if(++i%100===0){onProgress({phase:'RESOLUTION',set:name,index:i,of:sel.signals.length});await yieldFn()}
   const b5=barsFor(s0,cfg);if(!b5||!b5.length){st.noBars5++;continue}
   if(s0.atr1hPct===undefined){const a=atr1hFromBars(b5,s0.at);s0.atr1hPct=Number.isFinite(a)?a:null}
   const ref=simulateLadderReplay(s0,b5,cfg);if(!ref){st.noBars5++;continue}
   const sig={...s0,spacingPct:ref.spacingPct,spacingSource:ref.spacingSource};
   const from=Math.floor(s0.at/BAR)*BAR,maxH=Math.max(...vs.map(v=>Number(v.change.maxHoldMin)||0),Number(cfg.maxHoldMin)||360);
   const to=Math.min(readCap,from+(maxH+60)*MIN);
   const r1=await read1m(s0.symbol,from,to);
   if(!r1||!r1.length||r1[0][0]!==from){st.no1m++;continue}
   // Coverage: 95 % of the minutes up to the 5m replay's exit (or the window end) must be there.
   const need=Math.min(to,(ref.exitAt||to)+BAR),have=r1.filter(r=>r[0]<need).length;
   if(have<0.95*(need-from)/MIN){st.short1m++;continue}
   const b1=minuteBars(r1);
   st.kept++;
   const out={};
   for(const v of vs){
    const c={...cfg,...v.change};
    const r=simulateLadderReplay(sig,v.bars==='1m'?b1:b5,c);if(!r)continue;
    if(r.open&&r.exitAt<readCap-30*MIN)r.reason='DATA_END';
    rows[v.id].push(r);out[v.id]=r;
   }
   const refRow=out[set.ref??vs[0].id];
   for(const v of vs){const r=out[v.id];if(!r)continue;const p=pair[v.id];p.n++;if(r.net>0)p.wins++;p.net+=r.net;
    if(r.reason==='FINAL_LINE'||r.reason==='EMERGENCY_ROE_STOP')p.finalLine++;
    if(refRow&&refRow.net>0&&r.net<=0)p.flipLoss++;if(refRow&&refRow.net<=0&&r.net>0)p.flipWin++}
  }
  for(const v of vs){const c={...cfg,...v.change};series[v.id]=dailySeries(applyPortfolioRules(rows[v.id],c).rows);const p=pair[v.id];p.net=r4(p.net)}
  stats[name]={...st,pairs:pair};
 }
 return {series,stats};
}

// ---- Across chunks -----------------------------------------------------------------------------------------------------------
/** Merges daily series (rows by day index, summed). */
export function mergeSeries(list){
 const by=new Map();
 for(const rows of list)for(const r of rows||[]){const x=by.get(r[0]);if(!x){by.set(r[0],[...r]);continue}for(let i=1;i<8;i++)x[i]=i===6?Math.min(x[i],r[i]):x[i]+r[i]}
 return [...by.values()].sort((a,b)=>a[0]-b[0]);
}
/** Money numbers of a merged series in [fromIdx, toIdx) of day indexes, % of the fixed capital C. */
export function seriesMetrics(rows,C,fromIdx=-Infinity,toIdx=Infinity){
 let net=0,tr=0,w=0,gw=0,gl=0,minT=0,fl=0,cum=0,peak=0,dd=0,worst=0,lossDays=0,days=0;
 for(const r of rows){
  if(r[0]<fromIdx||r[0]>=toIdx)continue;
  days++;net+=r[1];tr+=r[2];w+=r[3];gw+=r[4];gl+=r[5];if(r[6]<minT)minT=r[6];fl+=r[7];
  cum+=r[1];if(cum>peak)peak=cum;if(cum-peak<dd)dd=cum-peak;if(r[1]<worst)worst=r[1];if(r[1]<0)lossDays++;
 }
 const pct=v=>r2(v/C*100);
 return {trades:tr,winRatePct:tr?r2(w/tr*100):null,netUSD:r2(net),netPct:pct(net),profitFactor:gl>0?r2(gw/gl):(gw>0?99.9:null),
  mddUSD:r2(dd),mddPct:pct(dd),worstDayUSD:r2(worst),worstDayPct:pct(worst),maxLossUSD:r2(minT),maxLossPct:pct(minT),lossDays,finalLines:fl};
}
/** The risk a setting is judged by (USD, >= 0): the largest of the drawdown, the worst day and the worst trade. */
export const riskUSD=m=>Math.max(Math.abs(m.mddUSD||0),Math.abs(m.worstDayUSD||0),Math.abs(m.maxLossUSD||0));
/** Net over risk, the risk floored at 2 % of the capital. */
export const scoreOf=(m,C)=>m.netUSD/Math.max(riskUSD(m),0.02*C);
/** Intraday drawdown of the exposure days chained (each day's low against the peak before it, and its own drawdown). */
export function exposureMetrics(days,C,stopDays=[],fromIdx=-Infinity,toIdx=Infinity){
 let eq=0,peak=0,dd=0,net=0,worst=null,n=0;
 for(const d of days){
  if(d[0]<fromIdx||d[0]>=toIdx)continue;n++;
  const low=eq+d[2];if(low-peak<dd)dd=low-peak;if(d[4]<dd)dd=Math.min(dd,d[4]);
  if(eq+d[3]>peak)peak=eq+d[3];eq+=d[1];if(eq>peak)peak=eq;net+=d[1];
  if(!worst||d[1]<worst.usd)worst={day:dayOfIndex(d[0]),usd:r2(d[1])};
 }
 const st=stopDays.filter(x=>x[0]>=fromIdx&&x[0]<toIdx);
 return {netUSD:r2(net),netPct:r2(net/C*100),intradayMddUSD:r2(dd),intradayMddPct:r2(dd/C*100),worstDay:worst?{...worst,pct:r2(worst.usd/C*100)}:null,stopDays:st.length,days:n};
}
const yearRange=y=>[dayIndex(dayStart(`${y}-01-01`)),dayIndex(dayStart(`${y+1}-01-01`))];
/** Spearman rank correlation. */
export function rankCorr(xs,ys){
 const n=xs.length;if(n<3)return null;
 const rk=a=>{const o=a.map((v,i)=>[v,i]).sort((p,q)=>p[0]-q[0]),r=new Array(n);o.forEach(([,i],j)=>{r[i]=j});return r};
 const a=rk(xs),b=rk(ys);let d=0;for(let i=0;i<n;i++)d+=(a[i]-b[i])**2;
 return +(1-6*d/(n*(n*n-1))).toFixed(3);
}
/** A single change against the package on the train years (each year better or worse by more than 0.5 % of the capital,
 * the train risk) and on the holdout. TRAIN_BETTER: better in betterShare of the train years, more net and no more risk
 * (x riskSlack) on train. IMPROVE_CONFIRMED: that and more net, no more risk (x riskSlack) on the holdout too. SAFER:
 * 15 % less risk on both, 90 % of the net on both. WORSE: worse in betterShare of the train years and less net on the
 * holdout, or less net on both. SAME: no trade changed. */
export function judgeChange(x,b,{years,C,betterShare=LONG_STUDY_DEFAULTS.betterShare,riskSlack=LONG_STUDY_DEFAULTS.riskSlack}){
 const tie=0.005*C;
 let better=0,worse=0;
 for(const y of years){const d=x.years[y].netUSD-b.years[y].netUSD;if(d>tie)better++;else if(d<-tie)worse++}
 const n=years.length||1;
 const tr=x.train,bt=b.train,ho=x.holdout,bh=b.holdout;
 const same=x.all.trades===b.all.trades&&Math.abs(x.all.netUSD-b.all.netUSD)<0.01;
 const trainBetter=better/n>=betterShare&&tr.netUSD>bt.netUSD&&riskUSD(tr)<=riskUSD(bt)*riskSlack;
 const holdBetter=ho.netUSD>bh.netUSD&&riskUSD(ho)<=riskUSD(bh)*riskSlack;
 const safer=riskUSD(tr)<=0.85*riskUSD(bt)&&riskUSD(ho)<=0.85*riskUSD(bh)&&tr.netUSD>=0.9*bt.netUSD&&ho.netUSD>=0.9*bh.netUSD;
 const worseCode=(worse/n>=betterShare&&ho.netUSD<bh.netUSD)||(tr.netUSD<bt.netUSD-tie&&ho.netUSD<bh.netUSD-tie);
 const code=same?'SAME':trainBetter&&holdBetter?'IMPROVE_CONFIRMED':safer?'SAFER':trainBetter?'TRAIN_ONLY':worseCode?'WORSE':'NO_CLEAR_DIFFERENCE';
 return {code,trainBetter,yearsBetter:better,yearsWorse:worse,years:n};
}
/** Combinations from the train verdicts only: the best change of each dimension that was TRAIN_BETTER, ordered by the gain in
 * train score, at most one detection change and one filter of each group, at most maxParts parts; then each prefix of two or
 * more and, from three parts, the whole set minus each part. */
export function buildCombos(singles,{B,maxParts=LONG_STUDY_DEFAULTS.maxComboParts}){
 const good=singles.filter(s=>s.trainBetter&&['param','detect','filter'].includes(s.kind)).sort((a,b)=>b.trainGain-a.trainGain);
 const parts=[],dims=new Set(),groups=new Set();
 for(const s of good){
  const g=s.kind==='filter'?FILTERS[s.value]?.group:null;
  if(dims.has(s.dim)||(s.kind==='detect'&&dims.has('detect'))||(g&&groups.has(g)))continue;
  dims.add(s.dim);if(g)groups.add(g);parts.push(s);
  if(parts.length>=maxParts)break;
 }
 const make=(list,name)=>{
  const params={...B};let detect='base';const filters=[];
  for(const p of list){if(p.kind==='param')params[p.dim]=p.value;else if(p.kind==='detect')detect=p.value;else filters.push(p.value)}
  return {id:`x:${name}`,kind:'combo',label:list.map(p=>p.label).join(' + '),type:'combo',parts:list.map(p=>p.id),detect,params,filters};
 };
 const out=[];
 for(let k=2;k<=parts.length;k++)out.push(make(parts.slice(0,k),`top${k}`));
 if(parts.length>=3)for(const p of parts)out.push(make(parts.filter(x=>x!==p),`all-${p.id.replace(/[^a-z0-9]/gi,'')}`));
 return {parts:parts.map(p=>p.id),combos:out};
}
const brief=m=>({trades:m.trades,netUSD:m.netUSD,netPct:m.netPct,winRatePct:m.winRatePct,profitFactor:m.profitFactor,mddPct:m.mddPct,worstDayPct:m.worstDayPct,maxLossPct:m.maxLossPct});

/** The numbers of every setting from the chunk results: whole period, train, holdout, each year. */
export function settingTable(chunks,{C,holdoutIdx,years,extraChunks=[]}){
 const lists=new Map();
 for(const c of [...chunks,...extraChunks])for(const [id,rows] of Object.entries(c.series||{})){if(!lists.has(id))lists.set(id,[]);lists.get(id).push(rows)}
 const out=new Map();
 for(const [id,parts] of lists){
  const rows=mergeSeries(parts);
  const yrs={};for(const y of years){const [a,b]=yearRange(y);yrs[y]=seriesMetrics(rows,C,a,b)}
  out.set(id,{id,rows,all:seriesMetrics(rows,C),train:seriesMetrics(rows,C,-Infinity,holdoutIdx),holdout:seriesMetrics(rows,C,holdoutIdx),years:yrs});
 }
 return out;
}
/** Singles' verdicts on the train chunks (for the combos, before the holdout is read). */
export function trainVerdicts(trainChunks,specs,{C,holdoutIdx,years}){
 const T=settingTable(trainChunks,{C,holdoutIdx,years}),b=T.get('base');
 if(!b)return [];
 // On train only, holdout = train (judgeChange needs both; trainBetter reads train alone).
 const bb={...b,holdout:b.train};
 return specs.filter(s=>s.kind!=='base').map(s=>{const x=T.get(s.id);if(!x)return null;
  const v=judgeChange({...x,holdout:x.train},bb,{years,C});
  return {...s,trainBetter:v.trainBetter,trainGain:scoreOf(x.train,C)-scoreOf(b.train,C)}}).filter(Boolean);
}

/** The report from the chunk results (stage 1: every chunk; stage 2: the train chunks again with the combinations). */
export function aggregateStudy({chunks,stage2=[],specs,combos,conditions,O,C,payload,meta}){
 const holdoutIdx=dayIndex(dayStart(O.holdoutFrom));
 const allYears=[...new Set(chunks.map(c=>c.id.slice(0,4)).map(Number))].sort();
 const trainYears=allYears.filter(y=>dayIndex(dayStart(`${y}-01-01`))<holdoutIdx);
 const T=settingTable(chunks,{C,holdoutIdx,years:allYears,extraChunks:stage2});
 const b=T.get('base');
 if(!b)return {ok:false,error:'NO_BASE'};
 const view=x=>({all:brief(x.all),train:brief(x.train),holdout:brief(x.holdout),years:Object.fromEntries(allYears.map(y=>[y,{netPct:x.years[y].netPct,mddPct:x.years[y].mddPct,trades:x.years[y].trades}]))});
 // Market conditions per KST day (BTC): what each setting made on the days of each.
 const condDays={};for(const k of CONDITIONS){condDays[k.key]=new Set(conditions.filter(k.test).map(c=>dayIndex(dayStart(c.day))))}
 const byCondition=rows=>Object.fromEntries(CONDITIONS.map(k=>{const set=condDays[k.key];const sub=rows.filter(r=>set.has(r[0]));const m=seriesMetrics(sub,C);
  return [k.key,{label:k.label,days:set.size,trades:m.trades,netPct:m.netPct,winRatePct:m.winRatePct,worstDayPct:m.worstDayPct}]}));
 // Single changes.
 const singles=specs.filter(s=>['param','detect','filter','candidate'].includes(s.kind)).map(s=>{
  const x=T.get(s.id);if(!x)return null;
  const v=judgeChange(x,b,{years:trainYears,C});
  return {id:s.id,kind:s.kind,type:s.type,label:s.label,verdict:v.code,yearsBetter:v.yearsBetter,yearsWorse:v.yearsWorse,trainYears:v.years,
   trainScore:r2(scoreOf(x.train,C)),holdoutScore:r2(scoreOf(x.holdout,C)),...view(x)};
 }).filter(Boolean);
 // Overfitting checks over every stage-1 setting with enough trades.
 const minTr=b.train.trades*O.minTradesShare;
 const st1=specs.map(s=>T.get(s.id)).filter(x=>x&&x.train.trades>=minTr);
 const corr=rankCorr(st1.map(x=>scoreOf(x.train,C)),st1.map(x=>scoreOf(x.holdout,C)));
 const half=allYears[Math.floor(allYears.length/2)];
 const hi=dayIndex(dayStart(`${half}-01-01`));
 const corrHalves=rankCorr(st1.map(x=>scoreOf(seriesMetrics(x.rows,C,-Infinity,hi),C)),st1.map(x=>scoreOf(seriesMetrics(x.rows,C,hi),C)));
 // Walk-forward by year: the best stage-1 setting on every year before, judged on the year.
 const wf=[];
 for(const y of allYears.slice(1)){
  const [a,z]=yearRange(y);
  const past=st1.map(x=>({x,m:seriesMetrics(x.rows,C,-Infinity,a)})).filter(p=>p.m.trades>=seriesMetrics(b.rows,C,-Infinity,a).trades*O.minTradesShare);
  if(!past.length)continue;
  const top=past.reduce((p,q)=>scoreOf(q.m,C)>scoreOf(p.m,C)?q:p);
  const pick=seriesMetrics(top.x.rows,C,a,z),bm=seriesMetrics(b.rows,C,a,z);
  wf.push({year:y,pick:top.x.id,pickLabel:specs.find(s=>s.id===top.x.id)?.label??top.x.id,pickNetPct:pick.netPct,pickMddPct:pick.mddPct,baseNetPct:bm.netPct,baseMddPct:bm.mddPct});
 }
 const wfSum={pickNetPct:r2(wf.reduce((a,r)=>a+r.pickNetPct,0)),baseNetPct:r2(wf.reduce((a,r)=>a+r.baseNetPct,0)),pickBeatBase:wf.filter(r=>r.pickNetPct>r.baseNetPct).length,years:wf.length};
 // Random sample: the best on train, with its holdout.
 const randoms=specs.filter(s=>s.kind==='random').map(s=>({s,x:T.get(s.id)})).filter(p=>p.x&&p.x.train.trades>=minTr)
  .sort((p,q)=>scoreOf(q.x.train,C)-scoreOf(p.x.train,C)).slice(0,8)
  .map(({s,x})=>({id:s.id,change:Object.fromEntries(Object.entries(s.params).filter(([k,v])=>String(v)!==String(specs[0].params[k]))),trainScore:r2(scoreOf(x.train,C)),holdoutScore:r2(scoreOf(x.holdout,C)),...view(x)}));
 // Combinations: train (stage 2), holdout (stage 1 holdout chunks), the live rules at the current day stop.
 const expo=(key,list)=>{const days=[],stops=[];for(const c of list){if(c.exposure?.[key])days.push(...c.exposure[key]);if(c.stopDays?.[key])stops.push(...c.stopDays[key])}days.sort((p,q)=>p[0]-q[0]);return {days,stops}};
 const everyChunk=[...chunks.filter(c=>c.holdout),...stage2];
 const comboRows=(combos||[]).map(s=>{const x=T.get(s.id);if(!x)return null;const v=judgeChange(x,b,{years:trainYears,C});
  const e=expo(`x:${s.id}`,everyChunk),eb=expo('x:base',everyChunk);
  return {id:s.id,label:s.label,parts:s.parts,verdict:v.code,yearsBetter:v.yearsBetter,trainYears:v.years,trainScore:r2(scoreOf(x.train,C)),holdoutScore:r2(scoreOf(x.holdout,C)),...view(x),
   live:{combo:exposureMetrics(e.days,C,e.stops),base:exposureMetrics(eb.days,C,eb.stops),covered:e.days.length?{from:dayOfIndex(e.days[0][0]),to:dayOfIndex(e.days.at(-1)[0])}:null},byCondition:byCondition(x.rows)}}).filter(Boolean);
 // Day stops of the package, live entry rules.
 const stops=O.dayStopPcts.map(p=>{const key=p===null?'off':`stop${p}`;const e=expo(key,chunks);
  const yrs=Object.fromEntries(allYears.map(y=>{const [a,z]=yearRange(y);const m=exposureMetrics(e.days,C,e.stops,a,z);return [y,{netPct:m.netPct,intradayMddPct:m.intradayMddPct,stopDays:m.stopDays}]}));
  return {key,pct:p,label:p===null?'한도 없음':`하루 손실 ${p}%`,...exposureMetrics(e.days,C,e.stops),train:exposureMetrics(e.days,C,e.stops,-Infinity,holdoutIdx),holdout:exposureMetrics(e.days,C,e.stops,holdoutIdx),years:yrs}});
 // Groups of the package's trades and of every signal (one size, no portfolio limit).
 const sumG=k=>{const acc={};for(const c of chunks)for(const [g,a] of Object.entries(c.groups?.[k]||{})){const x=acc[g]??=[0,0,0,0,0];for(let i=0;i<5;i++)x[i]+=a[i]}
  return Object.fromEntries(Object.entries(acc).sort().map(([g,a])=>[g,{trades:a[0],winRatePct:a[0]?r2(a[1]/a[0]*100):null,netUSD:r2(a[2]),avgUSD:a[0]?r2(a[2]/a[0]):null,profitFactor:a[4]>0?r2(a[3]/a[4]):null}]))};
 const rec=(code,type)=>singles.filter(s=>s.verdict===code&&(!type||s.type===type)).map(s=>s.id);
 const bestCombo=comboRows.filter(c=>c.verdict==='IMPROVE_CONFIRMED').sort((p,q)=>q.holdoutScore-p.holdoutScore)[0]??null;
 return {
  ok:true,version:LONG_STUDY_VERSION,...meta,capitalUSD:C,
  split:{trainYears,holdoutFrom:O.holdoutFrom,rule:`학습(${trainYears[0]}~${trainYears.at(-1)})에서 ${Math.round(O.betterShare*100)}% 이상의 해에 더 좋고 낙폭이 ${Math.round((O.riskSlack-1)*100)}% 넘게 늘지 않으면 '학습에서 좋음', 검증(${O.holdoutFrom.slice(0,4)}~)에서도 같으면 '검증 통과'`},
  base:{label:'지금 설정',params:specs[0].params,...view(b),byCondition:byCondition(b.rows)},
  dayStops:stops,
  singles,
  combos:{parts:combos?.length?[...new Set(combos.flatMap(c=>c.parts))]:[],rows:comboRows,best:bestCombo?bestCombo.id:null},
  randomTop:randoms,
  overfitting:{settings:st1.length,trainHoldoutRankCorr:corr,firstSecondHalfRankCorr:corrHalves,halfSplitYear:half,walkForward:wf,walkForwardSum:wfSum},
  groups:{trades:sumG('trades'),signals:sumG('signals')},
  summary:{confirmed:rec('IMPROVE_CONFIRMED'),safer:rec('SAFER'),trainOnly:rec('TRAIN_ONLY'),worse:rec('WORSE'),removable:singles.filter(s=>s.type==='remove'&&['IMPROVE_CONFIRMED','SAFER','SAME'].includes(s.verdict)).map(s=>s.id),
   keepLive:singles.filter(s=>s.type==='remove'&&s.verdict==='WORSE').map(s=>s.id)},
  caveats:['신호는 Binance 5분봉으로 다시 찾은 것(실계좌는 Gate.io 봉)','상장 폐지 후 거래소 목록에서 지워진 코인은 빠짐(정산 중으로 남은 코인은 포함)',
   '주문흐름·고래·뉴스·호가·펀딩 직전·급변 가드는 재현 못 함','수수료·슬리피지·펀딩은 고정 가정, 체결은 다음 5분봉 시가','크기는 고정 자본 기준(복리 없음)',
   '조건 비교의 낙폭은 확정 손익 하루 단위, 하루 손실 한도·조합의 실계좌 규칙 재생은 평가손익 포함','반년 단위로 나눠 돌려 경계(1월 1일·7월 1일)에서 보유 중인 거래는 이어지지 않음'],
 };
}

// ---- The run -----------------------------------------------------------------------------------------------------------------
/** Coins and the BTC market conditions, read once and kept in workDir/universe.json. */
export async function buildUniverse({get,O,now,onProgress=()=>{}}){
 const info=await get('/fapi/v1/exchangeInfo');
 const cands=candidateSymbols(info);
 const end=kstMidnight(now),from=dayStart(O.startDay)-40*DAY;
 const monthly=new Map(),failed=[];
 let i=0;
 await mapLimit(cands,O.concurrency,async c=>{
  onProgress({phase:'UNIVERSE',index:++i,of:cands.length,requests:get.stats?.requests??null});
  const start=Math.max(from,c.onboard?Math.floor(c.onboard/DAY)*DAY:from);
  if(start>=end)return;
  try{
   const rows=await readRows(get,c.symbol,'1d',start,end,{limit:O.dayLimit});
   const by=new Map();
   for(const r of rows){const m=monthOf(r[0]);const x=by.get(m)??{qv:0,days:0};x.qv+=r[7]>0?r[7]:r[5]*r[4];x.days++;by.set(m,x)}
   if(by.size)monthly.set(c.symbol,by);
  }catch(e){if(FATAL.has(e?.code))throw e;failed.push(c.symbol)}
 });
 const months=[];for(let m=O.startDay.slice(0,7);monthStart(m)<end;m=nextMonth(m))months.push(m);
 const universe=monthlyUniverse(monthly,months,{size:O.universeSize,always:O.always,minHistoryDays:O.minHistoryDays});
 const btc1h=await readRows(get,'BTCUSDT','1h',dayStart(O.startDay)-(O.trendDays+2)*DAY,end,{limit:O.limit,concurrency:O.concurrency});
 const conditions=btcDayConditions(btc1h.map(r=>r.slice(0,7)),{fromDay:O.startDay,toDay:kstDay(end-1),trendDays:O.trendDays,trendUpPct:O.trendUpPct,trendDownPct:O.trendDownPct,crashPct:O.crashPct,pumpPct:O.pumpPct});
 const btc4h=(await readRows(get,'BTCUSDT','4h',dayStart(O.startDay)-310*H4,end,{limit:O.limit,concurrency:O.concurrency})).map(r=>r.slice(0,7));
 const ever=new Set();for(const m of months)for(const x of universe[m])ever.add(x.s);
 const status=new Map(cands.map(c=>[c.symbol,c.status]));
 return {builtAt:now,end,months,universe,conditions,btc4h,candidates:cands.length,withData:monthly.size,failed,
  everIncluded:ever.size,everNotTrading:[...ever].filter(s=>status.get(s)&&status.get(s)!=='TRADING')};
}
/** Free bytes on the disk of dir, or null. */
function freeBytes(dir){try{const s=fs.statfsSync(dir);return Number(s.bavail)*Number(s.bsize)}catch{return null}}
/** The whole study, resumable: universe, stage 1 over every chunk (combinations built after the train chunks), stage 2 on
 * the train chunks with the combinations, then the report. Every chunk result is a file in workDir. */
export async function runLongStudy({get,payload,workDir,now=Date.now(),onProgress=()=>{},yieldFn,shouldPause=()=>false,log=()=>{}}){
 const O={...LONG_STUDY_DEFAULTS,...(payload?.options||{})};
 const base=payload?.replay;
 if(!base||!Array.isArray(base.steps))throw Error('REPLAY_CONFIG_MISSING');
 const C=replayCapitalUSD(base)??100;
 fs.mkdirSync(workDir,{recursive:true});
 const startedAt=Date.now();
 const uFile=path.join(workDir,'universe.json');
 let U=readJson(uFile,null);
 if(!U){U=await buildUniverse({get,O,now,onProgress});writeJson(uFile,U)}
 const end=U.end,readCap=Math.min(Math.floor(now/BAR)*BAR,end+26*HOUR);
 const btcTrendAt=trendReader(U.btc4h);
 const chunks=periodChunks(O.startDay,kstDay(end-1),O.holdoutFrom,O.chunkMonths===6?6:3);
 const specs=stageOneSpecs(base,O);
 const cacheDir=id=>{const free=freeBytes(workDir);return free!==null&&free>=O.cacheMinFreeBytes?path.join(workDir,'cache',id):null};
 const P={...payload,_btc4h:true};
 const common={universe:U.universe,get,payload:P,O,btcTrendAt,btc4hRows:U.btc4h,readCap,now,onProgress,yieldFn,shouldPause};
 const cFile=path.join(workDir,'combos.json');
 const results=[];
 let combos=readJson(cFile,null);
 for(const ch of chunks){
  const f=path.join(workDir,`chunk-${ch.id}.json`);
  if(ch.holdout&&!combos){
   const tv=trainVerdicts(results,specs,{C,holdoutIdx:dayIndex(dayStart(O.holdoutFrom)),years:[...new Set(results.map(r=>Number(r.id.slice(0,4))))]});
   combos=buildCombos(tv,{B:specs[0].params,maxParts:O.maxComboParts});writeJson(cFile,combos);
   log('COMBOS',combos.combos.length);
  }
  let r=readJson(f,null);
  if(!r){
   const list=ch.holdout?[...specs,...combos.combos]:specs;
   r=await processChunk({...common,chunk:ch,specs:list,cacheDir:cacheDir(ch.id),exposure:ch.holdout?['base',...combos.combos.map(c=>c.id)]:[]});
   writeJson(f,r);log('CHUNK',ch.id,r.coins,r.signals?.base?.records);
  }
  results.push(r);
 }
 if(!combos){combos=buildCombos(trainVerdicts(results,specs,{C,holdoutIdx:dayIndex(dayStart(O.holdoutFrom)),years:[...new Set(results.map(r=>Number(r.id.slice(0,4))))]}),{B:specs[0].params});writeJson(cFile,combos)}
 const stage2=[];
 if(combos.combos.length){
  for(const ch of chunks.filter(c=>!c.holdout)){
   const f=path.join(workDir,`chunk-${ch.id}-s2.json`);
   let r=readJson(f,null);
   if(!r){
    r=await processChunk({...common,chunk:ch,specs:[specs[0],...combos.combos],cacheDir:cacheDir(ch.id),exposure:['base',...combos.combos.map(c=>c.id)],dayStops:false,groups:false});
    delete r.series.base;writeJson(f,r);log('STAGE2',ch.id);
   }
   stage2.push(r);
  }
 }
 const meta1={
  startedAt,finishedAt:Date.now(),
  period:{from:O.startDay,to:kstDay(end-1),days:Math.round((end-dayStart(O.startDay))/DAY),chunks:chunks.length},
  basis:`Binance USDT-M 5분봉 · 매달 직전 달 거래대금 상위 ${O.universeSize}개 + BTC·ETH (그 달에 있던 코인만) · Gate.io 실계좌 단타 설정 · 고정 자본(복리 없음)`,
  universe:{candidates:U.candidates,withData:U.withData,everIncluded:U.everIncluded,delistedIncluded:U.everNotTrading.length,delistedList:U.everNotTrading.slice(0,40),
   perMonth:O.universeSize,missingSegments:results.reduce((a,r)=>a+(r.missing?.length||0),0)},
  signals:{records:results.reduce((a,r)=>a+(r.signals?.base?.records||0),0),pool:results.reduce((a,r)=>a+(r.signals?.base?.pool||0),0)},
  fetch:get.stats?{requests:get.stats.requests,failed:get.stats.failed,waits429:get.stats.waits429,weightPauses:get.stats.weightPauses}:null,
  chunks:results.map(r=>({id:r.id,coins:r.coins,signals:r.signals?.base?.records??null,missing:r.missing?.length||0,minutes:Math.round((r.ms||0)/MIN)})),
  settings:{steps:base.steps,minScore:base.minScore,maxOpen:base.maxOpen,tpNetPct:base.tpNetPct,partialPct:base.partialPct,trailPct:base.trailPct,maxHoldMin:base.maxHoldMin,
   leverage:base.leverage,shortMult:base.sideMult?.SHORT??1,minMovePct:payload.detect?.settings?.minMovePct??null,zoneMinMovePct:payload.detect?.zoneMinMovePct??null,currentDayStopPct:payload.currentDayStopPct??O.currentDayStopPct},
  specs:{stage1:specs.length,combos:combos.combos.length},
  labels:Object.fromEntries([...specs,...combos.combos].filter(s=>s.kind!=='random').map(s=>[s.id,s.label])),
 };
 const report=aggregateStudy({chunks:results,stage2,specs,combos:combos.combos,conditions:U.conditions,O,C,payload,meta:meta1});
 if(!O.detectPart||O.detectVariants||!report.ok)return report;
 // Part 2 (user 2026-12-14 "두 번에 나눠서"): part 1's report is kept for the server to show now, then the 21 detection-rule
 // changes run over the same quarters (bars from the cache when there was room for it), each quarter saved as it is done.
 report.part=1;
 writeJson(path.join(workDir,LONG_STUDY_PART1_FILE),{...report,finishedAt:Date.now()});
 onProgress({phase:'PART1_DONE',part:1});log('PART1_DONE');
 // The concurrency / sizing grid first (user 2026-12-15 "먼저 돌리기", "최대한 경우의 수를 생각해서 알려줘"): every quarter
 // once, its report rewritten after each one (latest.json longStudy.slotGrid), then part 2 goes on from its saved quarters.
 if(O.slotGrid!==false){
  const gSpecs=slotGridSpecs(specs[0].params),gRuns=slotGridBudgetRuns(),gRes=[];
  for(const ch of chunks){
   const f=path.join(workDir,`chunk-${ch.id}-g.json`);
   let r=readJson(f,null);
   if(!r){
    r=await processChunk({...common,onProgress:p=>onProgress({...p,part:'grid'}),chunk:ch,specs:gSpecs,cacheDir:cacheDir(ch.id),exposure:[],budgetRuns:gRuns,dayStops:false,groups:false});
    writeJson(f,r);log('GRID',ch.id);
   }else{
    // A quarter saved before a setting joined the grid (the hold-time settings 2026-12-15, the combinations 2026-12-16): only the missing settings
    // are replayed on it, so every setting is measured on the same quarters.
    // A grid row added to a setting already measured (the best combination with 4 / 3 / long 2 / short 2, 2026-12-16) counts as
    // missing too, so it is filled the same way.
    const miss=gSpecs.filter(s=>s.id!=='base'&&(!r.series?.[s.id]||(s.grid||[]).some(g=>!r.series?.[g.id])));
    // Day-stop runs added later (the best combination with the 10% day stop, 2026-12-16) are filled the same way, with the
    // setting each one replays.
    const missB=gRuns.filter(b=>!r.exposure?.[`b:${b.key}`]);
    if(miss.length||missB.length){
     const need=[...miss];for(const b of missB){const sp=b.spec&&gSpecs.find(s=>s.id===b.spec);if(sp&&sp.id!=='base'&&!need.includes(sp))need.push(sp)}
     const add=await processChunk({...common,onProgress:p=>onProgress({...p,part:'grid'}),chunk:ch,specs:[gSpecs[0],...need],cacheDir:cacheDir(ch.id),exposure:[],budgetRuns:missB,dayStops:false,groups:false});
     const ids=new Set(miss.flatMap(s=>[s.id,...(s.grid||[]).map(g=>g.id)]));
     const bKeys=new Set(missB.map(b=>`b:${b.key}`));
     const pickB=o=>Object.fromEntries(Object.entries(o||{}).filter(([k])=>bKeys.has(k)));
     r={...r,series:{...r.series,...Object.fromEntries([...ids].map(id=>[id,add.series?.[id]]).filter(x=>x[1]))},
      picked:{...(r.picked||{}),...Object.fromEntries(Object.entries(add.picked||{}).filter(([id])=>ids.has(id)))},
      exposure:{...(r.exposure||{}),...pickB(add.exposure)},stopDays:{...(r.stopDays||{}),...pickB(add.stopDays)}};
     writeJson(f,r);log('GRID_FILL',ch.id,miss.length,missB.length);
    }
   }
   gRes.push(r);
   report.slotGrid=slotGridReport({chunks:gRes,specs:gSpecs,runs:gRuns,O,C,meta:{quarters:chunks.length,done:gRes.length,at:Date.now()}});
   writeJson(path.join(workDir,LONG_STUDY_GRID_FILE),report.slotGrid);
  }
  onProgress({phase:'GRID_DONE',part:'grid'});log('GRID_DONE');
 }
 // The held-score settings ride along in part 2 (user 2026-12-15 "2부에 넣어줘"), reported on their own.
 const dSpecs=[specs[0],...stageOneSpecs(base,{...O,detectVariants:true}).filter(s=>s.kind==='detect'),...heldScoreSpecs(base),...zoneAddSpecs(base)];
 // The zone-add settings (2026-12-16) are filled in after each quarter, so a quarter already under way keeps its saved
 // progress (its checkpoint is keyed by the settings it runs).
 const runSpecs=dSpecs.filter(s=>s.kind!=='zone');
 const dResults=[];
 for(const ch of chunks){
  const f=path.join(workDir,`chunk-${ch.id}-d.json`);
  let r=readJson(f,null);
  if(!r){
   r=await processChunk({...common,onProgress:p=>onProgress({...p,part:2}),chunk:ch,specs:runSpecs,cacheDir:cacheDir(ch.id),exposure:[],dayStops:false,groups:false});
   writeJson(f,r);log('DETECT',ch.id);
  }
  {
   // A quarter saved before a setting joined part 2 (the held-score settings, 2026-12-15): only the missing settings are
   // replayed on it (with the live rules beside them), so every setting is measured on the same quarters.
   const miss=dSpecs.filter(s=>s.id!=='base'&&!r.series?.[s.id]);
   if(miss.length){
    const add=await processChunk({...common,onProgress:p=>onProgress({...p,part:2}),chunk:ch,specs:[dSpecs[0],...miss],cacheDir:cacheDir(ch.id),exposure:[],dayStops:false,groups:false});
    r={...r,series:{...r.series,...Object.fromEntries(miss.map(s=>[s.id,add.series[s.id]]).filter(x=>x[1]))}};
    writeJson(f,r);log('DETECT_FILL',ch.id,miss.length);
   }
  }
  dResults.push(r);
 }
 const out=detectPartReport(report,{chunks:dResults,specs:dSpecs,O,C,meta:{finishedAt:Date.now(),
  chunks:dResults.map(r=>({id:r.id,signals:r.signals?.base?.records??null,minutes:Math.round((r.ms||0)/MIN)}))}});
 if(O.bestPlus===false||!out.detectPart?.ok)return out;
 // Part 3 (user 2026-12-16 "돌려"): the best combination with part 2's better detection rules, each quarter saved as it is
 // done and the report rewritten after it (latest.json longStudy.bestPlus while it runs, result.bestPlus once done).
 onProgress({phase:'PART2_DONE',part:2});log('PART2_DONE');
 const pSpecs=bestPlusSpecs(base),pRes=[];
 for(const ch of chunks){
  const f=path.join(workDir,`chunk-${ch.id}-p3.json`);
  let r=readJson(f,null);
  if(!r){
   r=await processChunk({...common,onProgress:p=>onProgress({...p,part:3}),chunk:ch,specs:pSpecs,cacheDir:cacheDir(ch.id),exposure:[],dayStops:false,groups:false});
   writeJson(f,r);log('BEST_PLUS',ch.id);
  }
  pRes.push(r);
  out.bestPlus=bestPlusReport({chunks:pRes,specs:pSpecs,O,C,meta:{quarters:chunks.length,done:pRes.length,at:Date.now(),
   chunks:pRes.map(x=>({id:x.id,signals:x.signals?.base?.records??null,minutes:Math.round((x.ms||0)/MIN)}))}});
  writeJson(path.join(workDir,LONG_STUDY_P3_FILE),out.bestPlus);
 }
 if(O.holdSweep===false)return {...out,finishedAt:Date.now()};
 // Part 4 (user 2026-12-17 "유지 시간을 줄이면 어떻게 되는지 백테스트 진행해줘"): shorter hold caps on the best combination.
 onProgress({phase:'PART3_DONE',part:3});log('PART3_DONE');
 const hSpecs=holdSweepSpecs(base),hRes=[];
 for(const ch of chunks){
  const f=path.join(workDir,`chunk-${ch.id}-p4.json`);
  let r=readJson(f,null);
  if(!r){
   r=await processChunk({...common,onProgress:p=>onProgress({...p,part:4}),chunk:ch,specs:hSpecs,cacheDir:cacheDir(ch.id),exposure:[],dayStops:false,groups:false});
   writeJson(f,r);log('HOLD_SWEEP',ch.id);
  }
  hRes.push(r);
  out.holdSweep=bestPlusReport({chunks:hRes,specs:hSpecs,O,C,v:LONG_STUDY_PART4,meta:{quarters:chunks.length,done:hRes.length,at:Date.now(),
   chunks:hRes.map(x=>({id:x.id,signals:x.signals?.base?.records??null,minutes:Math.round((x.ms||0)/MIN)}))}});
  writeJson(path.join(workDir,LONG_STUDY_P4_FILE),out.holdSweep);
 }
 if(O.part5===false)return {...out,finishedAt:Date.now()};
 // Part 5 (user 2026-12-18 "1. 오전 오후 시간 매매 횟수 관련 2. 종목 범위 늘리기"): every coin of each month (ranked as in part 1),
 // month by month so the wider list's bars stay small in memory; each month's bar cache goes once the month is saved.
 onProgress({phase:'PART4_DONE',part:4});log('PART4_DONE');
 const wFile=path.join(workDir,'universe-wide.json');
 let W=readJson(wFile,null);
 if(!W){W=await buildUniverse({get,O:{...O,universeSize:Infinity},now,onProgress:p=>onProgress({...p,part:5})});writeJson(wFile,W)}
 const mChunks=periodChunks(O.startDay,kstDay(end-1),O.holdoutFrom,1);
 const fSpecs=part5Specs(base),fRes=[];
 for(const ch of mChunks){
  const f=path.join(workDir,`chunk-${ch.id}-p5.json`);
  let r=readJson(f,null);
  if(!r){
   const cd=cacheDir(`p5-${ch.id}`);
   r=await processChunk({...common,universe:W.universe,onProgress:p=>onProgress({...p,part:5}),chunk:ch,specs:fSpecs,cacheDir:cd,exposure:[],dayStops:false,groups:false,groupsIds:['c:best','u:all']});
   writeJson(f,r);log('PART5',ch.id);
   if(cd){try{fs.rmSync(cd,{recursive:true,force:true})}catch{}}
  }
  fRes.push(r);
  out.part5=part5Report({chunks:fRes,specs:fSpecs,O,C,meta:{months:mChunks.length,done:fRes.length,at:Date.now(),
   coinsPerMonth:Object.fromEntries(W.months.filter(m=>mChunks.some(c=>c.months.includes(m))).map(m=>[m,W.universe[m]?.length??0])),
   chunks:fRes.map(x=>({id:x.id,coins:x.coins,signals:x.signals?.base?.records??null,minutes:Math.round((x.ms||0)/MIN)}))}});
  writeJson(path.join(workDir,LONG_STUDY_P5_FILE),out.part5);
 }
 if(O.part6===false)return {...out,finishedAt:Date.now()};
 // Part 6 (user 2026-12-19 "최대 포지션 보유 한도가 3개인데 그걸 늘리면 어떻게 되는지"): more positions at once on the best
 // combination, month by month on the top 200 of each month (today's top 120 inside it); each month's bars go once it is saved.
 onProgress({phase:'PART5_DONE',part:5});log('PART5_DONE');
 const top200=Object.fromEntries(Object.entries(W.universe).map(([m,list])=>[m,(list||[]).filter(x=>(x.rank!=null&&x.rank<=200)||LONG_STUDY_DEFAULTS.always.includes(x.s))]));
 const xSpecs=part6Specs(base),xRes=[];
 const xRuns=PART6_RUNS.map(r=>({key:r.key,spec:r.spec,over:r.over,rule:r.extra}));
 for(const ch of mChunks){
  const f=path.join(workDir,`chunk-${ch.id}-p6.json`);
  let r=readJson(f,null);
  if(!r){
   const cd=cacheDir(`p6-${ch.id}`);
   r=await processChunk({...common,universe:top200,onProgress:p=>onProgress({...p,part:6}),chunk:ch,specs:xSpecs,cacheDir:cd,exposure:[],dayStops:false,groups:false,budgetRuns:xRuns,withInfo:true});
   writeJson(f,r);log('PART6',ch.id);
   if(cd){try{fs.rmSync(cd,{recursive:true,force:true})}catch{}}
  }
  xRes.push(r);
  out.part6=part6Report({chunks:xRes,specs:xSpecs,O,C,meta:{months:mChunks.length,done:xRes.length,at:Date.now(),
   chunks:xRes.map(x=>({id:x.id,coins:x.coins,signals:x.signals?.base?.records??null,minutes:Math.round((x.ms||0)/MIN)}))}});
  writeJson(path.join(workDir,LONG_STUDY_P6_FILE),out.part6);
 }
 if(O.part7===false)return {...out,finishedAt:Date.now()};
 // Part 7: 5m against 1m bars on the same signals of today's top 120, month by month after part 6.
 onProgress({phase:'PART6_DONE',part:6});log('PART6_DONE');
 const top120=Object.fromEntries(Object.entries(W.universe).map(([m,list])=>[m,(list||[]).filter(x=>(x.rank!=null&&x.rank<=120)||LONG_STUDY_DEFAULTS.always.includes(x.s))]));
 const rSpecs=part7Specs(base),rRes=[];
 for(const ch of mChunks){
  const f=path.join(workDir,`chunk-${ch.id}-p7.json`);
  let r=readJson(f,null);
  if(!r){
   const cd=cacheDir(`p7-${ch.id}`);
   r=await processChunk({...common,universe:top120,onProgress:p=>onProgress({...p,part:7}),chunk:ch,specs:rSpecs,cacheDir:cd,exposure:[],dayStops:false,groups:false,resolution:{variants:PART7_VARIANTS,sets:P7_SETS}});
   writeJson(f,r);log('PART7',ch.id);
   if(cd){try{fs.rmSync(cd,{recursive:true,force:true})}catch{}}
  }
  rRes.push(r);
  out.part7=part7Report({chunks:rRes,O,C,meta:{months:mChunks.length,done:rRes.length,at:Date.now(),
   chunks:rRes.map(x=>({id:x.id,coins:x.coins,kept:x.resolution?.live?.kept??null,signals:x.resolution?.live?.signals??null,minutes:Math.round((x.ms||0)/MIN)}))}});
  writeJson(path.join(workDir,LONG_STUDY_P7_FILE),out.part7);
 }
 if(O.part8===false)return {...out,finishedAt:Date.now()};
 // Part 8: the exits and the entry fill on 1m bars + 7 bp slippage, today's top 120 and the top 200, month by month after part 7.
 onProgress({phase:'PART7_DONE',part:7});log('PART7_DONE');
 const eSpecs=part8Specs(base),eRes=[];
 for(const ch of mChunks){
  const f=path.join(workDir,`chunk-${ch.id}-p8.json`);
  let r=readJson(f,null);
  if(!r){
   const cd=cacheDir(`p8-${ch.id}`);
   r=await processChunk({...common,universe:top200,onProgress:p=>onProgress({...p,part:8}),chunk:ch,specs:eSpecs,cacheDir:cd,exposure:[],dayStops:false,groups:false,resolution:{variants:PART8_VARIANTS,sets:P8_SETS}});
   writeJson(f,r);log('PART8',ch.id);
   if(cd){try{fs.rmSync(cd,{recursive:true,force:true})}catch{}}
  }
  eRes.push(r);
  out.part8=part8Report({chunks:eRes,O,C,meta:{months:mChunks.length,done:eRes.length,at:Date.now(),
   chunks:eRes.map(x=>({id:x.id,coins:x.coins,kept:x.resolution?.live?.kept??null,kept200:x.resolution?.w200?.kept??null,signals:x.resolution?.live?.signals??null,minutes:Math.round((x.ms||0)/MIN)}))}});
  writeJson(path.join(workDir,LONG_STUDY_P8_FILE),out.part8);
 }
 return {...out,finishedAt:Date.now()};
}

/** Part 7 into the report: each setting against its set's 5m reference on the same kept signals (verdicts as part 1's singles),
 * with the paired counts (signals kept, wins, final-line exits, win -> loss flips) per year. */
export function part7Report({chunks,O,C,meta={}}){
 return resolutionReport({chunks,O,C,meta,variants:PART7_VARIANTS,sets:P7_SETS,v:LONG_STUDY_PART7,base:'r7:5m',
  basis:'Binance USDT-M · 같은 신호(상위 120위, 최고 조합 신호 선택)를 5분봉과 1분봉으로 재생 · 1분봉은 신호 5분봉 시가부터 최대 보유+1시간, 3·4단계 추매 대기는 그때까지 만들어진 5분봉으로 판단 · 1분봉이 덜 있는 신호는 모든 설정에서 뺌 · 미끄러짐은 시장가 체결(진입·추매·익절 외 청산)에만 · 지금 진입 규칙(동시 3 · 추매 중 2)으로 고름 · 하루 정지 없음 · 고정 자본 · 월 경계에서 보유 중 거래는 이어지지 않음 · v2의 3단계 같은 방향 차단은 넣지 않음'});
}
/** Part 8 into the report: as part 7, each setting judged against the 1m + 7 bp reference of its coin list. */
export function part8Report({chunks,O,C,meta={}}){
 return resolutionReport({chunks,O,C,meta,variants:PART8_VARIANTS,sets:P8_SETS,v:LONG_STUDY_PART8,base:'r8:1m:s7',
  basis:'Binance USDT-M · 최고 조합 신호(상위 120위 / 상위 200위)를 1분봉으로 재생 · 기준은 지금 규칙(TP 0.8% · 부분 20% · 추적 0.4%)에 시장가 체결 미끄러짐 7bp(실계좌 중앙값) · 익절 지정가(TP·부분 익절)는 미끄러짐 없음 · 지정가 진입은 신호 가격에 체결된다고 보고 못 채워지는 경우는 넣지 않음 · 1분봉이 덜 있는 신호는 모든 설정에서 뺌 · 지금 진입 규칙(동시 3 · 추매 중 2)으로 고름 · 하루 정지 없음 · 고정 자본 · 월 경계에서 보유 중 거래는 이어지지 않음'});
}
/** A bar-resolution part (7, 8) into the report: each setting against its set's reference on the same kept signals (verdicts as
 * part 1's singles), with the paired counts (signals kept, wins, final-line exits, win -> loss flips) per year. */
export function resolutionReport({chunks,O,C,meta={},variants,sets,v:version,base,basis}){
 const holdoutIdx=dayIndex(dayStart(O.holdoutFrom));
 const allYears=[...new Set(chunks.map(c=>c.id.slice(0,4)).map(Number))].sort();
 const trainYears=allYears.filter(y=>dayIndex(dayStart(`${y}-01-01`))<holdoutIdx);
 const T=settingTable(chunks,{C,holdoutIdx,years:allYears});
 if(!T.get(base))return {ok:false,v:version,error:'NO_BASE',...meta};
 const view=x=>({all:brief(x.all),train:brief(x.train),holdout:brief(x.holdout),years:Object.fromEntries(allYears.map(y=>[y,{netPct:x.years[y].netPct,mddPct:x.years[y].mddPct,worstDayPct:x.years[y].worstDayPct,trades:x.years[y].trades}]))});
 const pairs=(id,set,year=null)=>{const a={n:0,wins:0,net:0,finalLine:0,flipLoss:0,flipWin:0};
  for(const c of chunks){if(year!=null&&c.id.slice(0,4)!==String(year))continue;const p=c.resolution?.[set]?.pairs?.[id];if(!p)continue;for(const k of Object.keys(a))a[k]+=p[k]||0}
  return {signals:a.n,winRatePct:a.n?r2(a.wins/a.n*100):null,netPct:r2(a.net/C*100),avgNetUSD:a.n?r4(a.net/a.n):null,finalLine:a.finalLine,winToLoss:a.flipLoss,lossToWin:a.flipWin}};
 const coverage=set=>{const a={signals:0,kept:0,noBars5:0,no1m:0,short1m:0};for(const c of chunks){const x=c.resolution?.[set];if(!x)continue;for(const k of Object.keys(a))a[k]+=x[k]||0}return a};
 const rows=variants.map(v=>{const x=T.get(v.id);if(!x)return null;const ref=T.get(sets[v.set].ref);
  const j=trainYears.length&&ref&&v.id!==sets[v.set].ref?judgeChange(x,ref,{years:trainYears,C}):null;
  return {id:v.id,set:v.set,label:v.label,bars:v.bars,verdict:j?.code??null,...view(x),independent:pairs(v.id,v.set),
   years:{...view(x).years,...Object.fromEntries(allYears.map(y=>[y,{...view(x).years[y],independent:pairs(v.id,v.set,y)}]))}}}).filter(Boolean);
 return {ok:true,v:version,monthsDone:chunks.map(c=>c.id),capitalUSD:C,coverage:Object.fromEntries(Object.keys(sets).map(k=>[k,coverage(k)])),
  basis,
  settings:rows,...meta};
}

/** Part 6 into the report: the count rules on the replayed trades (no day stop, no margin) judged against the best combination on
 * the same coin list, and the live entry rules with the 10% day stop (intraday drawdown from the 5m account curve) with and without
 * the margin model, each year apart, with what each took and skipped. */
export function part6Report({chunks,specs,O,C,meta={}}){
 const holdoutIdx=dayIndex(dayStart(O.holdoutFrom));
 const allYears=[...new Set(chunks.map(c=>c.id.slice(0,4)).map(Number))].sort();
 const trainYears=allYears.filter(y=>dayIndex(dayStart(`${y}-01-01`))<holdoutIdx);
 const T=settingTable(chunks,{C,holdoutIdx,years:allYears}),ref={'120':T.get('c:best'),'200':T.get('p6:best200')};
 if(!ref['120'])return {ok:false,v:LONG_STUDY_PART6,error:'NO_BASE',...meta};
 const view=x=>({all:brief(x.all),train:brief(x.train),holdout:brief(x.holdout),years:Object.fromEntries(allYears.map(y=>[y,{netPct:x.years[y].netPct,mddPct:x.years[y].mddPct,worstDayPct:x.years[y].worstDayPct,trades:x.years[y].trades}]))});
 const picked={};for(const c of chunks)for(const [id,v] of Object.entries(c.picked||{})){const p=picked[id]??=[0,0];p[0]+=v[0];p[1]+=v[1]}
 const grid=[];
 for(const s of specs)for(const g of s.grid||[]){const x=T.get(g.id);if(!x)continue;const b=ref[g.universe]??ref['120'];
  const v=trainYears.length&&b?judgeChange(x,b,{years:trainYears,C}):null,p=picked[g.id]??[0,0];
  grid.push({id:g.id,universe:g.universe,label:g.label,rule:g.rule,verdict:v?.code??null,yearsBetter:v?.yearsBetter??null,yearsWorse:v?.yearsWorse??null,
   replayed:p[0],taken:p[1],skipped:p[0]-p[1],...view(x)})}
 const expo=key=>{const days=[],stops=[];for(const c of chunks){if(c.exposure?.[key])days.push(...c.exposure[key]);if(c.stopDays?.[key])stops.push(...c.stopDays[key])}days.sort((p,q)=>p[0]-q[0]);return {days,stops}};
 const sumInfo=(key,year=null)=>{const a={trades:0,wins:0,signals:0,skipped:{},addHolds:0,final:0,margin:null};
  for(const c of chunks){if(year!=null&&c.id.slice(0,4)!==String(year))continue;const x=c.exposureInfo?.[key];if(!x)continue;
   a.trades+=x.trades;a.wins+=x.wins;a.signals+=x.signals;a.addHolds+=x.addHolds||0;a.final+=x.final||0;
   for(const [k,v] of Object.entries(x.skipped||{}))a.skipped[k]=(a.skipped[k]||0)+v;
   if(x.margin){const m=a.margin??={entries:0,maxOpen:0,peakHeldPct:0,peakFilledPct:0,shrunk:0,shrinkSum:0};m.entries+=x.margin.entries;m.maxOpen=Math.max(m.maxOpen,x.margin.maxOpen);
    m.peakHeldPct=Math.max(m.peakHeldPct,x.margin.peakHeldPct);m.peakFilledPct=Math.max(m.peakFilledPct,x.margin.peakFilledPct);m.shrunk+=x.margin.shrunk||0;m.shrinkSum+=x.margin.shrinkSum||0}}
  const m=a.margin?{entries:a.margin.entries,maxOpen:a.margin.maxOpen,peakHeldPct:r2(a.margin.peakHeldPct),peakFilledPct:r2(a.margin.peakFilledPct),
   shrunk:a.margin.shrunk,avgKeptPct:a.margin.shrunk?r2(a.margin.shrinkSum/a.margin.shrunk*100):null}:null;
  return {trades:a.trades,winRatePct:a.trades?r2(a.wins/a.trades*100):null,signals:a.signals,skipped:a.skipped,addHolds:a.addHolds,finalLine:a.final,...(m?{margin:m}:{})}};
 const runs=PART6_RUNS.map(r=>{const e=expo(r.key);if(!e.days.length)return null;const m=exposureMetrics(e.days,C,e.stops);
  return {key:r.key,universe:r.universe,rule:r.rule,margin:r.margin,label:r.label,netPct:m.netPct,intradayMddPct:m.intradayMddPct,worstDayPct:m.worstDay?.pct??null,worstDay:m.worstDay?.day??null,stopDays:m.stopDays,...sumInfo(r.key),
   years:Object.fromEntries(allYears.map(y=>{const [a,z]=yearRange(y);const k=exposureMetrics(e.days,C,e.stops,a,z),i=sumInfo(r.key,y);
    return [y,{netPct:k.netPct,intradayMddPct:k.intradayMddPct,worstDayPct:k.worstDay?.pct??null,stopDays:k.stopDays,trades:i.trades,winRatePct:i.winRatePct,skipped:i.skipped,...(i.margin?{margin:i.margin}:{})}]}))}}).filter(Boolean);
 return {ok:true,v:LONG_STUDY_PART6,monthsDone:chunks.map(c=>c.id),capitalUSD:C,
  basis:'Binance USDT-M 5분봉 · 매달 직전 달 거래대금 순위 · 한 달씩 나눠 재생 (월 경계에서 보유 중 거래는 이어지지 않음) · 신호 봉 마감 직후 다음 5분봉 시가에 진입 (체결 지연·미끄러짐 없음) · 고정 자본(복리 없음) · grid = 보유 수 규칙만(하루 정지·증거금 없음) · runs = 실계좌 진입 규칙 순서대로 재생 + 하루 10% 정지(장중 낙폭), margin = 종목 20%·전체 60%(또는 80/90%)·여유 20%·가용 잔고 기준 크기·남은 한도만큼 사다리 축소',
  best:{'120':view(ref['120']),...(ref['200']?{'200':view(ref['200'])}:{})},grid,runs,...meta};
}

/** Part 5 into the report: each setting against the best combination on today's top 120 (same verdicts as part 1's singles,
 * 2025 train / 2026 check), and the best combination's trades by KST hour and 6-hour window, each year apart. */
export function part5Report({chunks,specs,O,C,meta={}}){
 const holdoutIdx=dayIndex(dayStart(O.holdoutFrom));
 const allYears=[...new Set(chunks.map(c=>c.id.slice(0,4)).map(Number))].sort();
 const trainYears=allYears.filter(y=>dayIndex(dayStart(`${y}-01-01`))<holdoutIdx);
 const T=settingTable(chunks,{C,holdoutIdx,years:allYears}),best=T.get('c:best');
 if(!best)return {ok:false,v:LONG_STUDY_PART5,error:'NO_BASE',...meta};
 const view=x=>({all:brief(x.all),train:brief(x.train),holdout:brief(x.holdout),years:Object.fromEntries(allYears.map(y=>[y,{netPct:x.years[y].netPct,mddPct:x.years[y].mddPct,worstDayPct:x.years[y].worstDayPct,trades:x.years[y].trades}]))});
 const rows=specs.filter(s=>s.kind==='part5').map(s=>{const x=T.get(s.id);if(!x)return null;const v=trainYears.length?judgeChange(x,best,{years:trainYears,C}):null;
  return {id:s.id,group:s.group,label:s.label,verdict:v?.code??null,yearsBetter:v?.yearsBetter??null,yearsWorse:v?.yearsWorse??null,
   trainScore:r2(scoreOf(x.train,C)),holdoutScore:r2(scoreOf(x.holdout,C)),...view(x)}}).filter(Boolean);
 // Groups per year: [trades, wins, net, gross win, gross loss] summed over the months of each year.
 const groupsOf=id=>{const by={all:{}};for(const c of chunks){const g=c.groupsById?.[id];if(!g)continue;const y=c.id.slice(0,4);
   for(const [k,a] of Object.entries(g))for(const key of ['all',y]){const acc=(by[key]??={});const x=acc[k]??=[0,0,0,0,0];for(let i=0;i<5;i++)x[i]+=a[i]}}
  return Object.fromEntries(Object.entries(by).map(([y,acc])=>[y,Object.fromEntries(Object.entries(acc).sort().map(([k,a])=>[k,{trades:a[0],winRatePct:a[0]?r2(a[1]/a[0]*100):null,
   netUSD:r2(a[2]),netPct:r2(a[2]/C*100),avgUSD:a[0]?r2(a[2]/a[0]):null,profitFactor:a[4]>0?r2(a[3]/a[4]):null}]))]))};
 return {ok:true,v:LONG_STUDY_PART5,monthsDone:chunks.map(c=>c.id),capitalUSD:C,
  basis:'Binance USDT-M 5분봉 · 매달 직전 달 거래대금 순위 · 한 달씩 나눠 재생 (월 경계에서 보유 중 거래는 이어지지 않음) · 신호 봉 마감 직후 다음 5분봉 시가에 진입 (실계좌 체결 지연은 넣지 않음) · 고정 자본(복리 없음) · 하루 손실 정지 없음',
  best:{id:'c:best',label:specs.find(s=>s.id==='c:best')?.label??null,...view(best)},settings:rows,
  groups:{best:groupsOf('c:best'),all:groupsOf('u:all')},...meta};
}

/** Part 3 into the report: the best combination against the old live rules, and each addition against the best combination
 * (same verdicts as part 1's singles, with the best combination as the reference). */
export function bestPlusReport({chunks,specs,O,C,v=LONG_STUDY_PART3,meta={}}){
 const holdoutIdx=dayIndex(dayStart(O.holdoutFrom));
 const allYears=[...new Set(chunks.map(c=>c.id.slice(0,4)).map(Number))].sort();
 const trainYears=allYears.filter(y=>dayIndex(dayStart(`${y}-01-01`))<holdoutIdx);
 const T=settingTable(chunks,{C,holdoutIdx,years:allYears}),b=T.get('base'),best=T.get('c:best');
 if(!b||!best)return {ok:false,v,error:'NO_BASE',...meta};
 const view=x=>({all:brief(x.all),train:brief(x.train),holdout:brief(x.holdout),years:Object.fromEntries(allYears.map(y=>[y,{netPct:x.years[y].netPct,mddPct:x.years[y].mddPct,worstDayPct:x.years[y].worstDayPct,trades:x.years[y].trades}]))});
 const judge=(x,ref)=>trainYears.length?judgeChange(x,ref,{years:trainYears,C}):null;
 const rows=specs.filter(s=>s.kind==='bestPlus').map(s=>{const x=T.get(s.id);if(!x)return null;const v=judge(x,best),w=judge(x,b);
  return {id:s.id,label:s.label,detect:s.detect,verdict:v?.code??null,yearsBetter:v?.yearsBetter??null,yearsWorse:v?.yearsWorse??null,
   verdictVsOld:w?.code??null,trainScore:r2(scoreOf(x.train,C)),holdoutScore:r2(scoreOf(x.holdout,C)),...view(x)}}).filter(Boolean);
 const vb=judge(best,b);
 return {ok:true,v,quartersDone:chunks.map(c=>c.id),old:view(b),
  best:{id:'c:best',label:specs.find(s=>s.id==='c:best')?.label??null,verdictVsOld:vb?.code??null,...view(best)},settings:rows,...meta};
}

/** Part 2 into the report: every detection-rule change against the live rules on its own quarters (same verdicts as part 1's
 * singles), added to singles and the summary, the part's own numbers under detectPart. */
export function detectPartReport(report,{chunks,specs,O,C,meta={}}){
 const holdoutIdx=dayIndex(dayStart(O.holdoutFrom));
 const allYears=[...new Set(chunks.map(c=>c.id.slice(0,4)).map(Number))].sort();
 const trainYears=allYears.filter(y=>dayIndex(dayStart(`${y}-01-01`))<holdoutIdx);
 const T=settingTable(chunks,{C,holdoutIdx,years:allYears}),b=T.get('base');
 if(!b)return {...report,part:2,detectPart:{ok:false,error:'NO_BASE',...meta}};
 const view=x=>({all:brief(x.all),train:brief(x.train),holdout:brief(x.holdout),years:Object.fromEntries(allYears.map(y=>[y,{netPct:x.years[y].netPct,mddPct:x.years[y].mddPct,trades:x.years[y].trades}]))});
 const rows=specs.filter(s=>s.kind==='detect'||s.kind==='hold'||s.kind==='zone').map(s=>{const x=T.get(s.id);if(!x)return null;const v=judgeChange(x,b,{years:trainYears,C});
  return {id:s.id,kind:s.kind,type:s.type,label:s.label,verdict:v.code,yearsBetter:v.yearsBetter,yearsWorse:v.yearsWorse,trainYears:v.years,
   trainScore:r2(scoreOf(x.train,C)),holdoutScore:r2(scoreOf(x.holdout,C)),...view(x)}}).filter(Boolean);
 const singles=[...(report.singles||[]).filter(s=>s.kind!=='detect'&&s.kind!=='hold'&&s.kind!=='zone'),...rows];
 // The held-score settings on their own (user 2026-12-15: report this condition's result separately), against 지금 설정.
 const held=rows.filter(r=>r.kind==='hold'),zone=rows.filter(r=>r.kind==='zone');
 const rec=code=>singles.filter(s=>s.verdict===code).map(s=>s.id);
 return {...report,part:2,finishedAt:meta.finishedAt??report.finishedAt,singles,
  summary:{...report.summary,confirmed:rec('IMPROVE_CONFIRMED'),safer:rec('SAFER'),trainOnly:rec('TRAIN_ONLY'),worse:rec('WORSE')},
  labels:{...report.labels,...Object.fromEntries(rows.map(r=>[r.id,r.label]))},
  detectPart:{ok:true,settings:rows.length,base:view(b),...meta},
  ...(held.length?{heldScore:{base:view(b),settings:held}}:{}),
  // The 4H / 1D zone-add settings on their own (user 2026-12-16 "진행해"), against the fixed spacing of 지금 설정.
  ...(zone.length?{zoneAdd:{base:view(b),settings:zone}}:{})};
}

/** The concurrency / sizing grid (slot_grid.mjs): every setting and entry rule against 지금 설정 on the quarters done so far,
 * with its replayed and taken trades, and the loss-budget runs (intraday drawdown, the current day stop). */
export function slotGridReport({chunks,specs,runs,O,C,meta={}}){
 const holdoutIdx=dayIndex(dayStart(O.holdoutFrom));
 const allYears=[...new Set(chunks.map(c=>c.id.slice(0,4)).map(Number))].sort();
 const trainYears=allYears.filter(y=>dayIndex(dayStart(`${y}-01-01`))<holdoutIdx);
 const T=settingTable(chunks,{C,holdoutIdx,years:allYears}),b=T.get('base');
 if(!b)return {ok:false,error:'NO_BASE',...meta};
 const picked={};for(const c of chunks)for(const [id,v] of Object.entries(c.picked||{})){const p=picked[id]??=[0,0];p[0]+=v[0];p[1]+=v[1]}
 const view=x=>({all:brief(x.all),train:brief(x.train),holdout:brief(x.holdout),years:Object.fromEntries(allYears.map(y=>[y,{netPct:x.years[y].netPct,mddPct:x.years[y].mddPct,worstDayPct:x.years[y].worstDayPct,trades:x.years[y].trades}]))});
 const row=(id,label,group,size,rule)=>{const x=T.get(id);if(!x)return null;const p=picked[id]??[0,0];
  const v=trainYears.length?judgeChange(x,b,{years:trainYears,C}).code:null;
  return {id,label,group,size,rule,verdict:v,trainScore:r2(scoreOf(x.train,C)),holdoutScore:r2(scoreOf(x.holdout,C)),allScore:r2(scoreOf(x.all,C)),
   replayed:p[0],taken:p[1],skipped:p[0]-p[1],...view(x)}};
 const rows=[];
 for(const s of specs){
  rows.push(row(s.id,s.label,s.group??'ladder',Number(s.params?.budgetMult)||1,null));
  for(const g of s.grid||[])rows.push(row(g.id,g.label,g.group,g.size,g.rule));
 }
 const expo=key=>{const days=[],stops=[];for(const c of chunks){if(c.exposure?.[key])days.push(...c.exposure[key]);if(c.stopDays?.[key])stops.push(...c.stopDays[key])}days.sort((p,q)=>p[0]-q[0]);return {days,stops}};
 const budget=(runs||[]).map(r=>{const e=expo(`b:${r.key}`);if(!e.days.length)return null;
  return {key:r.key,label:r.label,...exposureMetrics(e.days,C,e.stops),
   years:Object.fromEntries(allYears.map(y=>{const [a,z]=yearRange(y);const m=exposureMetrics(e.days,C,e.stops,a,z);return [y,{netPct:m.netPct,intradayMddPct:m.intradayMddPct,worstDayPct:m.worstDay?.pct??null,stopDays:m.stopDays}]}))}}).filter(Boolean);
 return {ok:true,...meta,quartersDone:chunks.map(c=>c.id),capitalUSD:C,
  basis:'1부와 같은 신호·같은 봉 · 사다리 재생 1번을 진입 규칙마다 다시 고름 · 하루 손실 정지 없음 (budget만 지금 10% 정지 포함, 장중 낙폭)',
  base:view(b),rows:rows.filter(Boolean),budget};
}

// ---- The server's job ------------------------------------------------------------------------------------------------------
/** Starts the study once per LONG_STUDY_VERSION in a child process at the lowest CPU priority, never 02:30-05:00 KST. The
 * child stops itself at a safe point when that window comes (exit 75: PAUSED, started again after it) and goes on from its
 * saved chunks; a server restart that kills it is INTERRUPTED. Only a real failure counts toward maxAttempts. The bar
 * cache goes when it is done. */
/**
 * True while the multi-year study still has work to do: it is on, not DONE, and has not given up
 * (FAILED after its last try). Other heavy jobs (the Gate one-year check) wait on this.
 * @param {{enabled?:boolean,status?:string,attempts?:number}|null|undefined} s LongStudyJob.status()
 * @param {number} [maxAttempts]
 */
export function studyStillPending(s,maxAttempts=3){
 if(!s||s.enabled===false)return false;
 if(s.status==='DONE')return false;
 if(s.status==='FAILED'&&(Number(s.attempts)||0)>=maxAttempts)return false;
 return true;
}

export class LongStudyJob{
 constructor({directory,payload,script=path.join(path.dirname(new URL(import.meta.url).pathname),'scripts','long-study.mjs'),
  spawn=nodeSpawn,now=()=>Date.now(),log=()=>{},onDone=()=>{},enabled=true,maxAttempts=3,maxOldSpaceMb=768,setPriority=(pid,p)=>os.setPriority(pid,p),busy=()=>false}={}){
  this.dir=directory;this.file=directory?path.join(directory,LONG_STUDY_FILE):null;this.work=directory?path.join(directory,LONG_STUDY_DIR):null;
  this.payload=payload;this.script=script;this.spawn=spawn;this.now=now;this.log=log;this.onDone=onDone;
  this.enabled=enabled;this.maxAttempts=maxAttempts;this.maxOldSpaceMb=maxOldSpaceMb;this.setPriority=setPriority;this.busy=busy;
  this.child=null;this.progress=null;
  const s=this.file?readJson(this.file,null):null;
  this.state=s&&typeof s==='object'?s:{version:null,status:'NONE',attempts:0,runs:0,result:null};
  if(this.state.status==='RUNNING')this.state.status='INTERRUPTED';
 }
 #save(){if(!this.file)return;try{writeJson(this.file,this.state)}catch(e){this.log('SAVE_FAILED',e?.message)}}
 blockReason(){
  if(!this.enabled)return 'OFF';
  if(this.child)return 'RUNNING';
  if(this.state.version===LONG_STUDY_VERSION&&this.state.status==='DONE'&&!this.wantsPart3())return 'DONE';
  if(this.state.version===LONG_STUDY_VERSION&&(this.state.attempts||0)>=this.maxAttempts)return 'MAX_ATTEMPTS';
  try{if(this.busy())return 'OTHER_JOB'}catch{}
  return null;
 }
 /** A study DONE at part 2 without part 3 (added 2026-12-16): run once more; its saved quarters are read back, only part 3 is new. */
 wantsPart3(){const r=this.state?.result;return this.state.status==='DONE'&&r?.ok===true&&r.part===2&&(r.bestPlus?.v!==LONG_STUDY_PART3||r.holdSweep?.v!==LONG_STUDY_PART4||r.part5?.v!==LONG_STUDY_PART5||r.part6?.v!==LONG_STUDY_PART6||r.part7?.v!==LONG_STUDY_PART7||r.part8?.v!==LONG_STUDY_PART8)}
 /** The flag file that asks a running child to stop at a safe point (exit 75): set while another heavy job runs. */
 get pauseFile(){return this.work?path.join(this.work,LONG_STUDY_PAUSE_FILE):null}
 tick(){
  // No fixed night window any more (user 2026-12-13 "최대한 빠르게 진행해줘"): the child stops only while the nightly
  // backtest or the one-year replay actually runs, and starts again once it has finished.
  if(this.child){let b=false;try{b=Boolean(this.busy())}catch{}if(b){try{fs.writeFileSync(this.pauseFile,'1')}catch{}return {started:false,reason:'PAUSING'}}
   // The other job ended before the child reached a safe point: no stop left pending (it would only restart the child).
   try{fs.rmSync(this.pauseFile,{force:true})}catch{}}
  const why=this.blockReason();if(why)return {started:false,reason:why};
  if(this.state.version!==LONG_STUDY_VERSION){
   this.state={version:LONG_STUDY_VERSION,status:'NONE',attempts:0,runs:0,result:null};
   try{fs.rmSync(this.work,{recursive:true,force:true})}catch{}
  }
  let payload;try{payload=typeof this.payload==='function'?this.payload():this.payload}catch{payload=null}
  if(!payload?.replay)return {started:false,reason:'NO_CONFIG'};
  if(this.wantsPart3()){const r=this.state.result,p4=r?.bestPlus?.v===LONG_STUDY_PART3,p5=p4&&r?.holdSweep?.v===LONG_STUDY_PART4,p6=p5&&r?.part5?.v===LONG_STUDY_PART5,p7=p6&&r?.part6?.v===LONG_STUDY_PART6,p8=p7&&r?.part7?.v===LONG_STUDY_PART7;this.state.attempts=0;
   if(p8){this.state.part8StartedAt=this.now();this.log('PART8')}else if(p7){this.state.part7StartedAt=this.now();this.log('PART7')}else if(p6){this.state.part6StartedAt=this.now();this.log('PART6')}else if(p5){this.state.part5StartedAt=this.now();this.log('PART5')}else if(p4){this.state.part4StartedAt=this.now();this.log('PART4')}else{this.state.part3StartedAt=this.now();this.log('PART3')}}
  const input=path.join(this.dir,'long-study-input.json'),output=path.join(this.dir,'long-study-output.json');
  try{fs.mkdirSync(this.work,{recursive:true});fs.rmSync(output,{force:true});fs.rmSync(this.pauseFile,{force:true});writeJson(input,payload)}catch{return {started:false,reason:'WRITE_FAILED'}}
  this.state.runs=(this.state.runs||0)+1;this.state.status='RUNNING';this.state.startedAt=this.state.startedAt??this.now();this.state.runStartedAt=this.now();this.state.error=null;this.#save();
  const child=this.spawn(process.execPath,[`--max-old-space-size=${this.maxOldSpaceMb}`,this.script,input,output,this.work],{stdio:['ignore','pipe','pipe'],env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:'production'}});
  this.child=child;
  try{if(child.pid)this.setPriority(child.pid,19)}catch{}
  let buf='',err='';
  child.stdout?.on('data',d=>{buf+=d;let i;while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);try{this.progress={...JSON.parse(line),at:this.now()}}catch{}}});
  child.stderr?.on('data',d=>{err=(err+d).slice(-2000)});
  const done=(code,signal)=>{
   if(this.child!==child)return;
   this.child=null;
   const out=readJson(output,null);
   if(code===0&&out?.ok){
    this.state={...this.state,status:'DONE',finishedAt:this.now(),result:out,error:null};this.log('DONE',out.period?.from,out.period?.to);
    try{fs.rmSync(path.join(this.work,'cache'),{recursive:true,force:true})}catch{}
   }else if(code===PAUSE_EXIT_CODE){this.state={...this.state,status:'PAUSED',error:null};this.log('PAUSED')}
   else if(signal==='SIGTERM'){this.state={...this.state,status:'INTERRUPTED',error:null}}
   else{this.state={...this.state,attempts:(this.state.attempts||0)+1,status:'FAILED',finishedAt:this.now(),error:String(out?.error||err.split('\n').filter(Boolean).at(-1)||`EXIT_${code??signal}`).slice(0,300)};this.log('FAILED',this.state.error)}
   this.progress=null;this.#save();
   try{this.onDone(this.state)}catch{}
  };
  child.on('exit',done);child.on('error',e=>{err+=String(e?.message||e);done(-1,null)});
  this.log('STARTED',this.state.runs);
  return {started:true};
 }
 stop(){try{this.child?.kill('SIGTERM')}catch{}}
 status(){
  const s=this.state,mine=s.version===LONG_STUDY_VERSION;
  return {version:LONG_STUDY_VERSION,enabled:this.enabled,status:this.child?'RUNNING':mine?s.status:'NONE',attempts:mine?s.attempts||0:0,runs:mine?s.runs||0:0,
   startedAt:s.startedAt??null,finishedAt:s.finishedAt??null,error:s.error??null,progress:this.child?this.progress:null,
   result:mine?s.result??null:null,part1:mine&&s.status!=='DONE'?this.#part1():null,slotGrid:mine&&s.status!=='DONE'?this.#grid():null,
   part3StartedAt:mine?s.part3StartedAt??null:null,bestPlus:mine&&s.status!=='DONE'?this.#file('_p3',LONG_STUDY_P3_FILE):null,
   part4StartedAt:mine?s.part4StartedAt??null:null,holdSweep:mine&&s.status!=='DONE'?this.#file('_p4',LONG_STUDY_P4_FILE):null,
   part5StartedAt:mine?s.part5StartedAt??null:null,part5:mine&&s.status!=='DONE'?this.#file('_p5',LONG_STUDY_P5_FILE):null,
   part6StartedAt:mine?s.part6StartedAt??null:null,part6:mine&&s.status!=='DONE'?this.#file('_p6',LONG_STUDY_P6_FILE):null,
   part7StartedAt:mine?s.part7StartedAt??null:null,part7:mine&&s.status!=='DONE'?this.#file('_p7',LONG_STUDY_P7_FILE):null,
   part8StartedAt:mine?s.part8StartedAt??null:null,part8:mine&&s.status!=='DONE'?this.#file('_p8',LONG_STUDY_P8_FILE):null};
 }
 /** A report file the child rewrites while it runs, read again only when it changes. */
 #file(memo,name){
  if(!this.work)return null;
  const f=path.join(this.work,name);
  let m;try{m=fs.statSync(f).mtimeMs}catch{return null}
  if(this[memo]?.m!==m)this[memo]={m,r:readJson(f,null)};
  return this[memo].r;
 }
 /** The grid's report while the study runs (null before its first quarter), read again only when the file changes. */
 #grid(){
  if(!this.work)return null;
  const f=path.join(this.work,LONG_STUDY_GRID_FILE);
  let m;try{m=fs.statSync(f).mtimeMs}catch{return null}
  if(this._g?.m!==m)this._g={m,r:readJson(f,null)};
  return this._g.r;
 }
 /** Part 1's report while part 2 runs (null before it is out), read again only when the file changes. */
 #part1(){
  if(!this.work)return null;
  const f=path.join(this.work,LONG_STUDY_PART1_FILE);
  let m;try{m=fs.statSync(f).mtimeMs}catch{return null}
  if(this._p1?.m!==m)this._p1={m,r:readJson(f,null)};
  return this._p1.r;
 }
}
