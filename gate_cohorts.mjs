// A fixed, retrospectively selected watchlist is a diagnostic, never used to
// select next month's symbols. The independent control uses the archived ranks.
import path from 'node:path';
import {archiveReader} from './gate_archives.mjs';
import {BAR,DAY,KST,historyCache,readCache,readPage} from './gate_history.mjs';
import {gateSource} from './gate_venue_study.mjs';
import {isCoinSymbol} from './venue_charts.mjs';
import {barColumns,detectSymbolSignals,trendReader} from './long_backtest.mjs';
import {PackedBars,prepareReplaySignal,replayBarRange,replayCapitalUSD,runExposureReplay,summarizeReplay} from './daily_backtest.mjs';
import {studySelect} from './strategy_study.mjs';
import {sweepCases} from './gate_paper_sweep.mjs';

export const snapshot=Object.freeze(`BTC ETH ZEC SOL XRP SOXL SKHYNIX MU DOGE HYPE NEAR SNDK NVDA LTC SUI QQQ SKHY BNB SNXX PEPE LINK BZ SOXS UNI EDEN SPCX AVAX AAVE WLD OPENAI POWER SPY SAMSUNG PUMP ORCL CRCL TRX DRAM BCH TRUMP FRAX NBIS XLM ONDO BTW AVGO PIEVERSE MSTR VVV ADA O INTC EWY TAO INJ MRVL CL OP APT TSLA COIN AMD STRK FARTCOIN BASED TIA ETC CRWV GOOGL ENA ARK BLESS MINIMAX PENGU ARM RKLB ICP AMZN META AAOI KORU LITE EVAA WLFI WDC TSM MUU PLTR ETHFI FET FIGHT MSFT JELLYJELLY KAITO FIL UNITREE ARB IREN CBRS WIF AXTI VIRTUAL NAS100 DELL NG GT CLO BE BARD CXMT ORDI BR SHIB LSK AAPL LIT PONS CFX RIVER`.split(' ').map(x=>x+'USDT'));
export const fixedFrom=Date.parse('2025-12-01T00:00:00+09:00'),fixedTo=fixedFrom+365*DAY;
const fourHours=48*BAR;
export function aggregate4h(rows){
 const bars=[];let b;
 for(const [t,o,h,l,c,v] of rows){
  if(t%fourHours===0)b=[t,o,h,l,c,v,t+fourHours-1,1];
  else if(b&&t===b[0]+b[7]*BAR){b[2]=Math.max(b[2],h);b[3]=Math.min(b[3],l);b[4]=c;b[5]+=v;b[7]++}
  else b=null;
  if(b?.[7]===48){bars.push(b.slice(0,7));b=null}
 }
 return bars;
}
function paused(check){
 if(check())throw Object.assign(Error('PAUSED'),{code:'PAUSED'});
}
// Cache public monthly pages independently of the point-in-time sample. A missing
// file stays missing. Never substitute other venues or forward fill the prices.
export function snapshotReader(dir,reader=archiveReader(),shouldPause=()=>false){
 const cache=historyCache(dir,{maxMiB:550});
 return async symbol=>{
  if(!snapshot.includes(symbol))throw Error('BAD_COHORT');
  const rows=[],missing=[];
  for(let i=0;i<13;i++){
   paused(shouldPause);
   const start=Date.UTC(2025,10+i,1),end=Date.UTC(2025,11+i,1);
   const pages=[];
   for(let t=start;t<end;t+=1998*BAR)pages.push({symbol,interval:'5m',start:t,end:Math.min(t+1998*BAR,end)});
   const hit=pages.map(p=>readPage(dir,p));
   if(hit.every(Boolean)){for(const page of hit)rows.push(...page);continue}
   let file;
   try{file=await reader.file(symbol.slice(0,-4)+'_USDT','candlesticks_5m',start)}
   catch(e){
    if(!['ARCHIVE_HTTP_404','ARCHIVE_EMPTY'].includes(e.code))throw e;
    missing.push(new Date(start).toISOString().slice(0,7));continue;
   }
   for(const p of pages){
    const r=file.filter(x=>x.t*1000>=p.start&&x.t*1000<p.end).map(x=>[x.t*1000,x.o,x.h,x.l,x.c,x.v,0]);
    cache.put(p,r);rows.push(...r);
   }
  }
  return {rows,missing};
 };
}
const day=t=>Math.floor((t+KST)/DAY);
const round=x=>Number.isFinite(x)?+x.toFixed(5):null;
function score(run,C,from,to){
 const closed=run.rows.filter(x=>!x.open&&x.reason!=='OPEN');
 const s=summarizeReplay(closed,{capitalUSD:C});
 const net=new Map();
 for(const x of closed)net.set(day(x.exitAt),(net.get(day(x.exitAt))||0)+x.net);
 const exits=[...net.entries()].sort((a,b)=>a[0]-b[0]);
 let start=C,loss5=0,worst=0;
 for(const [,x] of exits){
  if(start>0){const r=x/start*100;if(r<=-5)loss5++;worst=Math.min(worst,r)}
  start+=x;
 }
 let peak=C,mdd=0;
 for(const x of run.curve){peak=Math.max(peak,x.eq);mdd=Math.min(mdd,100*(x.eq/peak-1))}
 const first=closed.filter(x=>x.at<from+(to-from)/2).reduce((a,r)=>a+r.net,0);
 return {trades:closed.length,open:run.rows.length-closed.length,ret:round(100*(start/C-1)),pf:s.profitFactor,
  first:round(first*100/C),second:round((start-C-first)*100/C),closedDD:s.maxDrawdownPctOfCapital,
  mtmDD:round(mdd),worst:round(worst),loss5,endStops:closed.filter(x=>x.reason.includes('FINAL_LINE')).length,
  skipped:run.skipped,stopped:run.stopDays?.length??0};
}
// Both samples use the same signal selection and stepper, as well as the same
// capital normalization. Do not estimate mark-to-market drawdown from exits.
export function cohortReplay(pool,input,from,to,shouldPause=()=>false,defs=sweepCases().filter(x=>x.anchor)){
 const rows=[];
 const ordered=pool.filter(x=>x.at>=from&&x.at<to).sort((a,b)=>a.at-b.at||a.symbol.localeCompare(b.symbol));
 for(const {id,params,profile} of defs){
  paused(shouldPause);
  const cfg={...input.replay,...params,minScore:70,blockBShort:true};
  const C=replayCapitalUSD(cfg);
  if(!C)throw Error('COHORT_BUDGET');
  const {signals}=studySelect(ordered,cfg,{cooldownMs:3600000});
  const run=(compound,free=false)=>{
   const config=free?{...cfg,maxOpen:0,maxSameSide:0,maxOpenWhenAdding:0}:cfg;
   const rule={blockSideDepth:params.deep,...(compound?{dayStopPct:10}:{})};
   return score(runExposureReplay(signals,null,config,{capitalUSD:C,now:to,compound,rule,barsFor:s=>s.slice.bars()}),C,from,to);
  };
  rows.push({id,profile,signals:signals.length,fixed:run(false),compound:run(true),withoutSlots:run(false,true)});
 }
 return {from,to,rows};
}
export function gatherSegment(set,{symbol,rows,from,to,trendBars},input){
 const cols=barColumns(rows.length);
 for(const r of rows)cols.push(r);
 const trendAt=trendReader(trendBars??aggregate4h(rows));
 if(symbol==='BTCUSDT')set.btc=trendAt;
 if(!set.btc)throw Error('NO_BTC_REFERENCE');
 const recs=detectSymbolSignals({symbol,cols,from,to,detect:input.detect,trendAt,btcTrendAt:set.btc});
 if(!recs.length)return;
 const cfg={...input.replay,minScore:70,blockBShort:true,shortMinMovePct:0,maxHoldMin:960};
 const packed=new PackedBars(rows.map(([t,o,h,l,c])=>({t,o,h,l,c})));
 for(const r of recs){
  const p=prepareReplaySignal(r,cfg);
  if(p.ok)set.pool.push({...p.sig,slice:new PackedBars(replayBarRange(packed,p.sig,cfg))});
 }
}
export async function monthlyCohort(dir,input,shouldPause,onProgress){
 const manifest=readCache(path.join(dir,'universe.json')),assets=readCache(path.join(dir,'contracts.json'));
 const source=gateSource({dir,manifest,assets,get:async()=>{throw Error('CACHE_ONLY')}});
 const set={pool:[]},from=manifest.window.from,to=Math.min(manifest.window.to,fixedTo);
 const parts=manifest.segments.filter(s=>s.to>from&&s.from<to);
 let done=0;
 for(const s of parts){
  paused(shouldPause);
  if(!isCoinSymbol(s.symbol))throw Error('NON_COIN');
  const rows=source.bars(s,s.start,Math.min(s.end,to));
  const trendBars=source.context(s.symbol).h4.map(r=>[...r.slice(0,6),r[0]+fourHours-1]);
  gatherSegment(set,{symbol:s.symbol,from:Math.max(from,s.from),to:Math.min(s.to,to),rows,trendBars},input);
  if(++done%25===0)onProgress({phase:'MONTHLY_CONTROL',done,total:parts.length});
 }
 return cohortReplay(set.pool,input,from,to,shouldPause);
}
export async function fixedCohort({dir,input,from,shouldPause,onProgress,read}){
 const load=read??snapshotReader(path.join(dir,'snapshot'),archiveReader(),shouldPause);
 const set={pool:[]},symbols=[];
 for(const symbol of snapshot){
  paused(shouldPause);
  const {rows,missing}=await load(symbol);
  const usable=rows.filter(r=>r[0]<fixedTo);
  symbols.push({symbol,count:usable.length,missing,listed:usable.length>=5000});
  if(usable.length>=5000)gatherSegment(set,{symbol,rows:usable,from:fixedFrom,to:fixedTo},input);
  if(symbol==='BTCUSDT'&&usable.length<5000)throw Error('NO_BTC_ARCHIVE');
  onProgress({phase:'FIXED_119',done:symbols.length,total:snapshot.length});
 }
 return {symbols,full:cohortReplay(set.pool,input,fixedFrom,fixedTo,shouldPause),
  overlap:cohortReplay(set.pool,input,from,fixedTo,shouldPause)};
}
