// Public-data research only. The baseline and the sensitivity cases share one
// chronological universe. Nothing in this module can place an order.
import path from 'node:path';
import {DAY,HISTORY_VERSION,readCache} from './gate_history.mjs';
import {gateSource} from './gate_venue_study.mjs';
import {buildHistoryTape} from './history_signals.mjs';
import {historyStream} from './history_portfolio.mjs';
import {historyMetrics,matchedMinuteTape,chronologicalSplits} from './history_study.mjs';

export const PAPER_KRW=9000000, KRW_PER_USDT=1350.08;
const capital=PAPER_KRW/KRW_PER_USDT;
const anchors=new Set(['360/180','480/60','540/60','540/180','900/60']);
export function sweepCases(){
 const cases=new Map();
 function add(h,b,spacing=4,move=5,short=0.75,scale=1,profile='v2'){
  const id=[profile,h,b,spacing,move,short,scale].join('/');
  const anchor=anchors.has(h+'/'+b)&&scale===1&&
   (profile!=='v2'||spacing===4&&move===5&&short===0.75);
  cases.set(id,{id,profile,anchor,params:{
   steps:[4,2,4,6],maxHoldMin:h,fullStepMaxHoldMin:b,fullStepFinalLineRoePct:60,
   spacingMinPct:spacing,shortMinMovePct:move,sideMult:{SHORT:short},
   deep:profile==='v2'?3:0,scale,paperDayStop:true,
  }});
 }
 // Original 60 settings, including the equivalent short caps for comparability.
 for(const h of [30,60,90,120,180,240,300,330,360,390,420,480,540,600,660,720,780,840,900,960])
  for(const b of [60,120,180])add(h,b);
 for(const h of [420,450,480,510,540,570,600])
  for(const b of [30,60,90,120,180])add(h,b);
 for(const h of [240,330,360,420,480,540,720,900])for(const b of [60,180]){
  for(const gap of [3,4,5])for(const move of [4,5,6])for(const short of [0.5,0.75])add(h,b,gap,move,short);
  add(h,b,4,5,0.75,0.7);
  add(h,b,3,0,0.75,1,'v1');
  add(h,b,3,0,0.5,1,'liveRules');
 }
 return [...cases.values()];
}
function pauseIfNeeded(check){
 if(check())throw Object.assign(Error('PAUSED'),{code:'PAUSED'});
}
const round=x=>Number.isFinite(x)?+x.toFixed(5):null;
export function sweepMetrics(run){
 const d=run.days, m=historyMetrics(run);
 if(d.length!==365||Math.abs(d.reduce((s,x)=>s+x.net,0)-run.net)>0.0001||
    d.reduce((s,x)=>s+x.exits,0)!==m.trades)throw Error('SWEEP_BALANCE');
 const pct=(a,b)=>d[a].start>0?round(100*(d[b-1].close/d[a].start-1)):null;
 return {trades:m.trades,ret:m.ret,net:m.net,pf:m.pf,mdd:m.mddPct,win:m.winPct,worst:m.worstDayPct,
  single:m.maxLossPct,lossDays:m.lossDays,daysDown5:d.filter(x=>x.ret<=-0.05).length,
  intraday5:m.d5,step4:m.step4,stops:m.stops,forced:m.forced,
  gapExits:run.diag.gapExit||0,badData:m.badData,estimatedFunding:m.estimatedFunding,
  fees:m.fees,funding:m.funding,slots:run.skips.SLOTS||0,
  firstHalf:round(d[181].close-capital),secondHalf:round(d[364].close-d[181].close),
  train:pct(0,219),validation:pct(219,292),first292:pct(0,292),last73:pct(292,365)};
}
// Only the first 292 days are used to nominate a candidate. The last 73 days
// retain the positions, capital and drawdown path of the preceding months.
export function nominate(rows,key){
 return rows.filter(r=>r.profile==='v2'&&r[key]?.train>0&&r[key].validation>0)
  .sort((a,b)=>b[key].first292-a[key].first292||a.id.localeCompare(b.id))[0]?.id??null;
}
// Each stream retains a ledger until its last day. Bound simultaneous ledgers
// rather than increasing the Windows background worker's heap or splitting time.
export async function runPaperSweep({market,shouldPause=()=>false,onProgress=()=>{},cases=sweepCases()}){
 const rows=[];
 let runs=0,coverage;
 const batchSize=135;
 for(let i=0;i<cases.length;i+=batchSize){
  const notify=p=>onProgress({...p,batch:i/batchSize+1,batches:Math.ceil(cases.length/batchSize)});
  const part=await runBatch(market,shouldPause,notify,cases.slice(i,i+batchSize));
  if(coverage&&JSON.stringify(coverage)!==JSON.stringify(part.coverage))throw Error('SWEEP_INPUT_CHANGED');
  coverage=part.coverage;runs+=part.runs;rows.push(...part.rows);
 }
 return {coverage,rows,runs,nominees:{annual:nominate(rows,'annual'),minute:nominate(rows,'minute')}};
}
async function runBatch(market,shouldPause,onProgress,cases){
 const {window}=market.manifest;
 chronologicalSplits(window);
 if(window.to-window.from!==365*DAY)throw Error('SWEEP_WINDOW');
 const config=market.config,jobs=[],rows=[];
 function start(row,key,compound,source,opt={}){
  const g=historyStream(config,{...row.params,...opt},{capital,compound,summaryOnly:true,until:window.to});
  g.next();jobs.push({row,key,g,source});
 }
 for(const def of cases){
  const row={...def};rows.push(row);
  start(row,'annual',true,'all');start(row,'fixed',false,'all');
  start(row,'minute',true,'m1');
  if(row.anchor){
   start(row,'matched',true,'m5');start(row,'minuteFixed',false,'m1');
   start(row,'lag',true,'m1',{delayMinutes:1});
   start(row,'slip',true,'all',{slipBps:5});
  }
 }
 const seen=new Map(),coverage={events:0,observed:0,eligible:0,requested:0,accepted:0,failed:0,incomplete:0,disagree:0,months:{}};
 // The original cache contains 966-minute windows at the first eligible
 // opportunity per symbol per hour. Don't synthesize or refetch missing data.
 for(let from=window.from;from<window.to;){
  pauseIfNeeded(shouldPause);
  const to=Math.min(from+14*DAY,window.to);
  const all=await buildHistoryTape({...market,from,to,shouldPause});
  coverage.events+=all.events.length;coverage.observed+=all.stats.observedBars;coverage.eligible+=all.stats.eligibleBars;
  const pair=await matchedMinuteTape(all,{...config,maxHoldMin:960},market.source.minutes,{all:true,seen,shouldPause});
  for(const key of ['requested','accepted','failed','incomplete','disagree'])coverage[key]+=pair.stats[key];
  for(const [month,n] of Object.entries(pair.stats.months))coverage.months[month]=(coverage.months[month]||0)+n;
  for(const job of jobs){
   pauseIfNeeded(shouldPause);
   job.g.next(job.source==='all'?all:pair[job.source]);
  }
  from=to;
  onProgress({phase:'PAPER_SWEEP',done:(to-window.from)/DAY,total:365,cases:rows.length,accepted:coverage.accepted});
 }
 for(const {row,key,g,source} of jobs){
  const run=g.next(null).value;
  row[key]=source!=='all'&&!coverage.accepted?null:sweepMetrics(run);
 }
 return {coverage,rows,runs:jobs.length};
}
export async function cachedPaperStudy({dir,input,shouldPause,onProgress,cases}){
 const read=name=>readCache(path.join(dir,name+'.json'));
 const original=read('study'), manifest=read('universe'),assets=read('contracts');
 if(!original?.complete||original.venue!=='GATEIO'||!manifest?.window||!assets?.length||!input?.replay)
  throw Error('GATE_CACHE_MISSING');
 const config={...input.replay,contractTaker:true,feeBps:6,slipBps:3,
  dailyRealizedLossPct:input.currentDayStopPct??10,maxTotalMarginPct:input.maxTotalMarginPct??60};
 const source=gateSource({dir,manifest,assets,shouldPause,get:async()=>{throw Error('CACHE_ONLY')}});
 const result=await runPaperSweep({market:{source,manifest,assets,detect:input.detect,config},shouldPause,onProgress,cases});
 return {schema:2,version:HISTORY_VERSION,complete:true,venue:'GATEIO',window:manifest.window,
  capital,krwPerUsdt:KRW_PER_USDT,config,detect:input.detect,context:original.context,
  symbols:original.coverage.symbols,months:manifest.months.map(m=>[m.month,m.ref,m.symbols.length]),...result};
}
