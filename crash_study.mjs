// 시장 전체가 급락할 때만 사는 단타를 2021~2022년에서 확인하기 위한 자료 (Sung 2026-12-23 17:39 "현재 neon의 데이터를 다 써서
// 교차검증이 불가능해"). Research only: Gate.io's public monthly candle files, no keys, no account reads, no orders, no setting.
//
// The rule was found on 2023-2026 (research/scalp_zone_ladder.md): long only when twenty or more coins give a 5m reversal signal within
// fifteen minutes. This reads the two years before with the scalp's own detection and score, coins since delisted included, and writes
// down every signal and, for the longs that came with others, the candles after it. The rule itself is worked out from those files, not
// here. A month that is known already (2024-12, CRASH_CHECK) is read the same way, so that a difference in the reading shows.
//
// It ran once as a child process of the server at the lowest priority (once_study.mjs, scripts/crash-study.mjs); each finished coin was kept,
// so a restart went on from there. Done 2026-12-23: signal-lab-reports scalp-gate/crash-study/.
import fs from 'node:fs';
import path from 'node:path';
import {aggregateGateMinutes} from './gate_archives.mjs';
import {detectSymbolSignals,trendReader} from './long_backtest.mjs';
import {prepareReplaySignal,atr1hFromBars} from './daily_backtest.mjs';
import {studySelect,poolConfig} from './strategy_study.mjs';
import {CRASH_UNIVERSE,CRASH_CHECK} from './crash_study_universe.mjs';
import {save,read} from './once_study.mjs';

export const CRASH_STUDY_VERSION=1;
const BAR=300_000,HOUR=3_600_000,H4=4*HOUR,WINDOW=76,TOGETHER=15*60_000;
/** Longs that came with this many others (itself included, the last fifteen minutes) keep their candles. */
export const CRASH_KEEP=10;
/** The scalp as it was when the four-year data were made (2026-12-22), so that a later change of its settings changes nothing here. */
export const CRASH_CONFIG=Object.freeze({name:'gate-live',management:'TRADER_LADDER',steps:[4,2,4,6],capShare:.8,maxMarginPct:20,spacingMinPct:3,spacingAtrMult:1.1,finalLineRoePct:75,fullStepFinalLineRoePct:60,
 tpNetPct:.8,partialTrail:true,partialPct:20,trailPct:.3,runnerMaxHoldMin:120,maxHoldMin:360,fullStepMaxHoldMin:180,delayAdverse:true,delayMinStep:3,leverage:10,adaptiveLeverage:true,sessionWeighting:true,sessionEuMult:1,
 sideMult:{SHORT:.5},scoreTierSizing:true,scoreTierMults:{B:.5,'B+':.75,A:1,'A+':1.25,S:1.4},scoreTiers:{'B+':75,A:80,'A+':85,S:90},minScore:70,euShortMinScore:0,euBlockCounterTrend:true,blockBShort:true,shortMinMovePct:0,
 sides:['LONG','SHORT'],maxOpen:3,maxSameSide:3,maxOpenWhenAdding:2,symbolLossCooldownMin:120,symbolDailyMaxLosses:2,takerRate:.0006,reservePct:.0004,fundingRate:.0001});
const monthAt=(y,m)=>Date.UTC(y,m,1);
const tagOf=t=>new Date(t).toISOString().slice(0,7);
/** [{contract, wanted: Set of month starts it is judged in, read: month starts in order, the two months before each included: the 4H trend
 * looks back over 300 bars}] */
export function crashCoins(text=CRASH_UNIVERSE,check=CRASH_CHECK){
 const out=new Map(),add=(contract,months)=>{const x=out.get(contract)??{contract,wanted:new Set()};for(const m of months)x.wanted.add(m);out.set(contract,x)};
 for(const part of text.split(',')){const [coin,hex]=part.split(':'),bits=parseInt(hex,16),months=[];for(let i=0;i<24;i++)if(bits>>i&1)months.push(monthAt(2021,i));add(coin+'_USDT',months)}
 for(const c of check)add(c,[monthAt(2024,11)]);
 // BTC is the other half of every score: all of it.
 add('BTC_USDT',[...Array.from({length:24},(_,i)=>monthAt(2021,i)),monthAt(2024,11)]);
 for(const x of out.values()){const all=new Set();for(const m of x.wanted){const d=new Date(m);for(const back of [2,1,0])all.add(monthAt(d.getUTCFullYear(),d.getUTCMonth()-back))}x.read=[...all].sort((a,b)=>a-b)}
 return [...out.values()].sort((a,b)=>a.contract==='BTC_USDT'?-1:b.contract==='BTC_USDT'?1:a.contract<b.contract?-1:1);
}
/** The file is not there, or cannot be used: that month is left out. Anything else (network, 429, 5xx) is tried again later. */
const GONE=/^ARCHIVE_(HTTP_40[034]|EMPTY|PRICE|SIZE|SCHEMA|DUPLICATE)$/;
export async function readMonths(archive,contract,months){
 const rows=[],missing=[];
 for(const at of months){
  let raw=null;
  try{raw=await archive.file(contract,'candlesticks_5m',at)}
  catch(e){
   if(!GONE.test(e?.code))throw e;
   try{raw=aggregateGateMinutes(await archive.file(contract,'candlesticks_1m',at),BAR)}catch(x){if(!GONE.test(x?.code))throw x}
  }
  if(!raw?.length){missing.push(tagOf(at));continue}
  for(const r of raw)rows.push({t:r.t*1000,o:r.o,h:r.h,l:r.l,c:r.c,v:r.v});
 }
 rows.sort((a,b)=>a.t-b.t);
 return {rows:rows.filter((r,i)=>!i||r.t>rows[i-1].t),missing};
}
const fourHour=rows=>{
 const out=[];let cur=null;
 for(const r of rows){const t=Math.floor(r.t/H4)*H4;if(!cur||cur[0]!==t){if(cur)out.push(cur);cur=[t,r.o,r.h,r.l,r.c,r.v,t+H4-1]}else{if(r.h>cur[2])cur[2]=r.h;if(r.l<cur[3])cur[3]=r.l;cur[4]=r.c;cur[5]+=r.v}}
 if(cur)out.push(cur);return out;
};
const from=(rows,t)=>{let lo=0,hi=rows.length;while(lo<hi){const m=(lo+hi)>>1;if(rows[m].t<t)lo=m+1;else hi=m}return lo};
const round=(v,n=6)=>Number.isFinite(v)?+v.toPrecision(n):null,TREND={range:0,up:1,down:-1};
/** Every signal the scalp would have taken up (its own filters and pause per coin), as [direction, at, score, leverage, ATR 1H %, move %, 4H
 * trend, BTC trend, price, candles]: only longs have the last two, the first open and then [open, high, low, close] every five minutes from the
 * entry on, in hundred-thousandths above or below that price, null where a candle is missing. */
export function coinSignals(rows,{contract,wanted,trendAt,btcTrendAt,config=CRASH_CONFIG}){
 const n=rows.length,symbol=contract.replace('_','');
 if(n<400)return [];
 const col=k=>Float64Array.from(rows,r=>r[k]),cols={t:col('t'),o:col('o'),h:col('h'),l:col('l'),c:col('c'),v:col('v'),n};
 const recs=detectSymbolSignals({symbol,cols,from:rows[0].t,to:rows[n-1].t+BAR,detect:{settings:{}},trendAt,btcTrendAt}),pool=[];
 for(const rec of recs){
  const p=prepareReplaySignal(rec,poolConfig(config,70));if(!p.ok)continue;
  pool.push({...p.sig,atr1hPct:atr1hFromBars(rows.slice(from(rows,p.sig.at-21*HOUR),from(rows,p.sig.at+BAR)),p.sig.at)});
 }
 const out=[];
 for(const s of studySelect(pool,config,{cooldownMs:HOUR}).signals){
  const d=new Date(s.at);if(!wanted.has(monthAt(d.getUTCFullYear(),d.getUTCMonth())))continue;
  let bars=null,price=null;
  if(s.direction==='LONG'){
   bars=Array(WINDOW).fill(null);
   for(let i=from(rows,s.at);i<n&&rows[i].t<s.at+WINDOW*BAR;i++){const r=rows[i];price??=r.o;bars[(r.t-s.at)/BAR]=[r.o,r.h,r.l,r.c].map(x=>Math.round((x/price-1)*1e5))}
  }
  out.push([s.direction==='LONG'?1:-1,s.at,s.score,s.leverage,round(s.atr1hPct),round(s.movePct),TREND[s.trend4h]??9,TREND[s.btcTrend4h]??9,price,bars]);
 }
 return out;
}
/** Reads what is missing, then writes signals.json and windows.jsonl into `dir` and returns the counts. */
export async function runCrashStudy({archive,dir,coins=crashCoins(),onProgress=()=>{},sleep=ms=>new Promise(r=>setTimeout(r,ms))}){
 const store=path.join(dir,'coins-v'+CRASH_STUDY_VERSION);fs.mkdirSync(store,{recursive:true});
 const btc=coins.find(c=>c.contract==='BTC_USDT'),btcFile=path.join(store,'btc-4h.json'),again=[];
 let four=read(btcFile),done=0;
 if(!four){four=fourHour((await readMonths(archive,btc.contract,btc.read)).rows);if(four.length<200)throw Error('BTC_CANDLES_MISSING');save(btcFile,JSON.stringify(four))}
 const btcTrendAt=trendReader(four);
 const one=async c=>{
  const file=path.join(store,c.contract+'.json');
  if(!fs.existsSync(file)){
   const {rows,missing}=await readMonths(archive,c.contract,c.read);
   save(file,JSON.stringify({missing,bars:rows.length,signals:coinSignals(rows,{contract:c.contract,wanted:c.wanted,btcTrendAt,trendAt:c===btc?btcTrendAt:trendReader(fourHour(rows))})}));
  }
  onProgress({done:++done,total:coins.length,contract:c.contract,...(archive.stats?{files:archive.stats.files,failures:archive.stats.failures}:{})});
 };
 for(const c of coins)try{await one(c)}catch(e){again.push([c,e])}
 // Whatever the network kept from being read gets one more try, later.
 if(again.length)await sleep(60_000);
 const failed=[];for(const [c] of again)try{await one(c)}catch(e){failed.push([c.contract,String(e?.code||e?.message).slice(0,60)])}
 if(failed.length>coins.length*.02)throw Error(`COINS_NOT_READ ${failed.length} ${failed[0][1]}`);
 const all=[],info=[];
 for(const c of coins){const x=read(path.join(store,c.contract+'.json'));if(!x)continue;info.push([c.contract,x.bars,x.signals.length,x.missing]);for(const s of x.signals)all.push([c.contract,...s])}
 all.sort((a,b)=>a[2]-b[2]||(a[0]<b[0]?-1:1));
 const longs=all.filter(s=>s[1]===1).map(s=>s[2]);let lo=0,hi=0;const same=new Map();
 for(const t of longs){while(longs[lo]<t-TOGETHER)lo++;while(hi<longs.length&&longs[hi]<=t)hi++;same.set(t,hi-lo)}
 const windows=all.filter(s=>s[1]===1&&same.get(s[2])>=CRASH_KEEP).map(([contract,,at,score,lev,atr,,,,price,bars])=>JSON.stringify({contract,at,score,lev,atr,same:same.get(at),price,bars}));
 save(path.join(dir,'signals.json'),JSON.stringify({version:CRASH_STUDY_VERSION,generatedAt:Date.now(),columns:['contract','direction','at','score','leverage','atr1hPct','movePct','trend4h','btcTrend4h'],coins:info,failed,signals:all.map(s=>s.slice(0,9))}));
 save(path.join(dir,'windows.jsonl'),windows.join('\n')+'\n');
 return {ok:true,coins:info.length,signals:all.length,longs:longs.length,windows:windows.length,months:info.reduce((a,x)=>a+x[3].length,0),failed,finishedAt:Date.now()};
}
