// Predeclared tests. Selection uses only the first two chronological splits; all frozen policies are
// evaluated on the final split, including losing ones. No executor settings are read or written here.
import {DAY,KST} from './gate_history.mjs';
import {buildHistoryTape,makePrices} from './history_signals.mjs';
import {v8ComparisonConfig} from './daily_backtest.mjs';
import {historyStream} from './history_portfolio.mjs';
const round=n=>Number.isFinite(n)?+n.toFixed(5):null;
const avg=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:0;
const total=a=>a.reduce((s,x)=>s+x,0);
const label=t=>new Date(t+KST).toISOString().slice(0,10);
export const quantile=(sorted,p)=>sorted.length?sorted[Math.max(0,Math.floor((sorted.length-1)*p))]:null;
export function chronologicalSplits(window){
 const days=(window.to-window.from)/DAY;
 if(!Number.isInteger(days)||days<365||(window.from+KST)%DAY!==0)throw Error('FULL_KST_YEAR_REQUIRED');
 const b1=window.from+Math.floor(.6*days)*DAY,b2=window.from+Math.floor(.8*days)*DAY;
 return [{name:'train',from:window.from,to:b1},{name:'validation',from:b1,to:b2},{name:'holdout',from:b2,to:window.to}];
}
export function historyVariants(base){
 const items=[];
 const add=(id,group,change,control=false)=>items.push({id,group,change,control});
 add('reference','reference',{},true);
 for(const scale of [.1,.2,.3,.4,.5,.6,.7,.8,.9])add('size'+Math.round(100*scale),'size',{scale},true);
 const range=(key,values,group,def=base[key])=>{for(const v of values)if(v!==def)add(key+'_'+v,group,{[key]:v})};
 range('minScore',[70,75,80,85],'score');
 for(const k of ['movePct','trend4h','btcTrend4h','moveAtr','retracedPct','climaxVolume','netRR','rsiExtreme'])
  for(const w of [0,.5])add(k+'Weight'+w,'score',{weights:{[k]:w}});
 for(const side of ['short','long'])range(side+'MinMovePct',[3,3.5,4,5],'move');
 add('both35','move',{longMinMovePct:3.5,shortMinMovePct:3.5});
 add('weakAtZone','entry',{requireZone:true});add('zoneOnly','entry',{zoneOnly:true});
 range('align',['1h','4h','1d','multi','btc','noCounter'],'trend');
 range('minVol',[3,5,8],'volume');range('minRR',[.8,1.2],'reward');
 range('btcShock',[1,2,3],'trend');range('minBody',[.2,.5],'entry');
 range('minTurn',[250000,1000000],'volume');range('turnShare',[.001,.003],'volume');
 range('maxRank',[20,40,80],'volume');range('session',['ASIA','EUROPE','US'],'session');
 add('workdays','session',{noWeekend:true});add('range','trend',{regime:true});
 add('funding','funding',{fundingGuard:true});add('tradeFlow','flow',{flow:true});
 add('wait5','entry',{delayBars:1});add('confirm5','entry',{delayBars:1,confirm:true});
 add('momentum','alternative',{follow:'always'});add('pullback','alternative',{follow:'pullback'});
 add('breakout','alternative',{follow:'breakout',delayBars:1});add('conditional','alternative',{follow:'regime'});
 for(const steps of [[2,2,4,6],[1,2,4,7],[1,2,3,6],[1,1,1,1]])if(steps.join()!=base.steps.join())add('ladder'+steps.join(''),'ladder',{steps});
 range('maxStages',[1,2,3],'ladder');range('zoneBoost',[1,1.5],'ladder');
 add('spacingOnly','ladder',{zoneLevels:false});range('spacingMinPct',[3,4,5],'ladder');
 add('atrSpacing','ladder',{spacingMinPct:1.5,spacingAtrMult:1.5});
 range('delayMinStep',[2,3],'ladder');add('addFunding','funding',{addFunding:true});
 add('adverseFlow','flow',{addFlow:true,delayMinStep:2});add('addTrend','ladder',{addTrend:true});
 range('addShock',[3,5],'ladder');
 range('maxSameSide',[1,2,3],'exposure');range('deep',[3,4],'exposure');
 add('same2deep3','exposure',{maxSameSide:2,deep:3});add('correlated','exposure',{correlation:true});
 range('coinRiskPct',[1,2,3,5],'exposure');range('totalRiskPct',[3,5,8,10],'exposure');
 range('dayLimit',[1,3,5],'exposure');range('softPct',[5,7],'exposure');range('afterLoss',[30,60,120],'exposure');
 for(const pct of [3,5,8,10]){
  add('budgetEntry'+pct,'exposure',{budgetPct:pct});
  add('budgetBoth'+pct,'exposure',{budgetPct:pct,gateAdds:true});
 }
 for(const n of [1,2,3,5]){
  const risk={coinRiskPct:n,totalRiskPct:n===1?3:n===2?5:n===3?8:10,dayLimit:n===1?1:n===5?5:3};
  add('risk'+n,'combination',risk);
  add('risk'+n+'deep','combination',{...risk,maxSameSide:2,deep:3,gateAdds:true});
  add('risk'+n+'slow','combination',{...risk,weights:{rsiExtreme:0},shortMinMovePct:3.5,zoneBoost:1,delayMinStep:2});
 }
 range('tpNetPct',[.5,.8,1,1.2],'exit');range('partialPct',[20,30,50,100],'exit');
 range('trailPct',[.2,.3,.4,.5],'exit');range('trailAtr',[.25,.4],'exit');
 range('fullStepFinalLineRoePct',[40,50,60,75],'exit',base.fullStepFinalLineRoePct||base.finalLineRoePct);
 range('maxHoldMin',[240,480,720,960,1440],'exit');range('fullStepMaxHoldMin',[60,120,240,480],'exit');
 range('breakCut',[.25,.5,1],'exit');add('costBE','exit',{breakEvenCost:true});
 add('extendRunner','exit',{runnerMaxHoldMin:240,trailPct:.5});
 // Use exactly the daily comparison's management overrides, preserving the venue sizing limits.
 const {name:v8Name,...v8}=v8ComparisonConfig({});
 add(v8Name,'combination',v8);
 add('rsi70','combination',{weights:{rsiExtreme:0},scale:.7});
 // Execution hypotheses, not eligible for policy selection. No L2 tape is inferred from OHLC.
 add('makerTouch','execution',{makerAdd:true},true);
 add('halfFilledAdds','execution',{addFill:.5},true);
 add('delay10','execution',{delayBars:2},true);
 add('doubleCost','execution',{slipBps:6,feeBps:12},true);
 add('shockCost','execution',{slipBps:15,feeBps:9},true);
 return items;
}
export function historyMetrics(run){
 const d=run.days,x=run.sums,r=d.map(x=>x.ret);
 const pos=x.gain,neg=x.loss,mean=avg(r);
 const sd=Math.sqrt(avg(r.map(v=>(v-mean)**2))),down=Math.sqrt(avg(r.map(x=>Math.min(0,x)**2)));
 const sorted=[...r].sort((a,b)=>a-b);
 const worst=d.reduce((a,b)=>a.ret<b.ret?a:b);
 return {trades:x.n,wins:x.wins,losses:x.losses,winPct:x.n?round(100*x.wins/x.n):null,
  net:round(run.net),ret:round(100*run.net/run.capital),pf:neg>0?round(pos/neg):null,
  maxLossPct:round(x.lowPct),maxLoss:round(x.worst),lossSymbol:x.symbol,
  mddPct:round(run.mdd),mddUSD:round(run.ddUsd),maxRecoveryDays:round(run.maxRecoveryDays),
  worstDayPct:round(Math.min(0,worst.ret*100)),worstDay:worst.day,lowPct:round(100*Math.min(...d.map(x=>x.low))),
  worstIntradayPct:round(Math.min(...d.map(x=>x.dd))),worst3Pct:round(100*avg(sorted.slice(0,3))),
  es5Pct:round(100*avg(sorted.slice(0,Math.ceil(.05*d.length)))),maxConsecutive:x.maxStreak,
  sharpe:sd?round(mean/sd*Math.sqrt(365)):null,sortino:down?round(mean/down*Math.sqrt(365)):null,
  lossDays:r.filter(x=>x<0).length,activeDays:d.filter(x=>x.exits+x.entries>0).length,
  d1:d.filter(x=>x.low<=-.01).length,d3:d.filter(x=>x.low<=-.03).length,d5:d.filter(x=>x.low<=-.05).length,
  hardDays:d.filter(x=>x.hard).length,softDays:d.filter(x=>x.soft).length,blocked:total(d.map(x=>x.blocked)),
  step4:x.step4,stops:x.stops,zoneAdds:x.boosts,
  maxBudgetPct:round(100*run.exposure),fees:round(run.fees),funding:round(run.funding),
  badData:(run.diag.gapExit||0)+run.unresolved,forced:x.forced,estimatedFunding:run.diag.estimatedFunding||0,
  minSize:run.skips.MIN_ORDER||0,addsBlocked:total(Object.values(run.adds)),ambiguous:run.diag.ambiguousBar||0};
}
export function monthlyReturns(days){
 const a={};
 for(const d of days){
  const k=d.day.slice(0,7),m=a[k]??={month:k,days:0,start:d.start,entries:0,lossDays:0,low:0};
  m.days++;m.entries+=d.entries;m.close=d.close;m.lossDays+=Number(d.net<0);m.low=Math.min(m.low,d.low);
 }
 return Object.values(a).map(x=>({...x,low:round(x.low*100),net:round(x.close-x.start),ret:round(100*(x.close/x.start-1)),start:round(x.start),close:round(x.close)}));
}

export const PROFILES=Object.freeze({defensive:.25,balanced:.50,return:.75});
const riskKeys=['maxLossPct','mddPct','worstDayPct'];
function riskOrder(pool,keyFn){
 // First keep candidates within 10% of the smallest loss, then repeat for MDD and worst day.
 // Only close risks compete by net. No single weighted sum can exchange an arbitrary loss for profit.
 let left=pool.slice();
 for(const key of riskKeys){
  const best=Math.min(...left.map(x=>Math.abs(keyFn(x)[key])));
  left=left.filter(x=>Math.abs(keyFn(x)[key])<=best*1.1+.00001);
 }
 return left.sort((a,b)=>keyFn(b).net-keyFn(a).net||a.id.localeCompare(b.id))[0]??null;
}
export function freezeProfiles(rows,stage,previous={}){
 if(!['train','validation'].includes(stage))throw Error('SELECTION_AFTER_LOCK');
 const ref=rows.find(r=>r.id==='reference')[stage],picks={};
 for(const [name,share] of Object.entries(PROFILES)){
  const list=rows.filter(r=>{
   const m=r[stage];
   if(!m||r.group==='execution'||r.group==='alternative'||!Number.isFinite(m.ret)||m.ret<=0)return false;
   if(m.trades<Math.max(30,.20*ref.trades)||m.activeDays<Math.min(30,.4*ref.activeDays)||m.ret<Math.max(0,ref.ret*share))return false;
   if(m.badData>Math.max(1,.005*m.trades))return false;
   if(stage==='validation'&&!previous[name]?.includes(r.id))return false;
   return true;
  });
  const key=r=>r[stage],top=[];
  while(list.length&&top.length<(stage==='train'?12:1)){
   const pick=riskOrder(list,key);
   top.push(pick.id);list.splice(list.indexOf(pick),1);
  }
  picks[name]=stage==='train'?top:top[0]??null;
 }
 return picks;
}
export function checkHeldOut(row,rows,{days=0,coverage=1}={}){
 const m=row?.holdout,base=rows.find(r=>r.id==='reference')?.holdout;
 if(!m||!base)return {pass:false,reasons:['NO_FROZEN_CANDIDATE']};
 const reasons=[];
 if(days<30||m.trades<30)reasons.push('SHORT_SAMPLE');
 if(m.step4<30)reasons.push('FEW_DEEP_EVENTS');
 if(coverage<.98||m.badData>0)reasons.push('PRICE_COVERAGE');
 if(m.net<=0)reasons.push('NONPOSITIVE_NET');
 if(riskKeys.some(k=>Math.abs(m[k])>Math.abs(base[k])+.0001))reasons.push('RISK_WORSE');
 const resized=rows.filter(x=>x.group==='size'&&x.holdout&&riskKeys.every(k=>Math.abs(x.holdout[k])<=Math.abs(m[k])*1.1+.00001))
  .sort((a,b)=>b.holdout.net-a.holdout.net)[0];
 if(resized&&m.net<=resized.holdout.net)reasons.push('RESIZE_AS_GOOD');
 return {pass:!reasons.length,reasons,resize:resized?.id??null};
}
function random(seed){
 let s=seed>>>0;
 return ()=>{s=(Math.imul(1664525,s)+1013904223)>>>0;return s/4294967296};
}
export function blockBootstrap(days,{seed=20261213,reps=10000,horizon=365,block=7,capital=1700,compound=false}={}){
 if(!days.length||block<1||!Number.isInteger(block)||reps<1||horizon<1)throw Error('BAD_SAMPLE');
 const rnd=random(seed),terminal=[],draw=[],negative=new Uint32Array(12);
 let losses=0,ten=0,ruin=0;
 for(let k=0;k<reps;k++){
  let value=capital,peak=capital,dd=0,idx=0,m=0,prior=value;
  for(let d=0;d<horizon;d++){
   if(!(d%block))idx=Math.floor(rnd()*days.length);
   const day=days[idx];idx=(idx+1)%days.length;
   value=Math.max(0,value>0?(compound?value*(1+day.ret):value+day.net):0);
   peak=Math.max(peak,value);dd=Math.min(dd,value/peak-1);
   if(d+1>=Math.round((m+1)*horizon/12)&&m<12){if(value<prior)negative[m]++;prior=value;m++}
  }
  terminal.push((value/capital-1)*100);draw.push(dd*100);
  if(value<capital)losses++;if(dd<=-.10)ten++;if(value<=0)ruin++;
 }
 const pct=n=>round(100*n/reps);
 const qs=a=>{a.sort((x,y)=>x-y);return [.05,.25,.5,.75,.95].map(p=>round(quantile(a,p)))};
 return {seed,reps,horizon,block,observations:days.length,returnPct:qs(terminal),closeMddPct:qs(draw),lossPct:pct(losses),dd10Pct:pct(ten),
  ruinPct:pct(ruin),lossMonthPct:[...negative].map(pct)};
}
const controls=['reference','size50','size70','rsi70','v8','doubleCost','shockCost'];
const keyOf=(id,capital,compound)=>id+'_'+capital+(compound?'_comp':'_fixed');
function splitReport(split,stats){
 return {name:split.name,from:label(split.from),to:label(split.to-1),days:(split.to-split.from)/DAY,...stats,
  coveragePct:round(100*stats.observedBars/Math.max(1,stats.eligibleBars))};
}
export async function evaluatePeriod({market,split,subjects,chunkDays=24,onProgress=()=>{},shouldPause=()=>false,onTape=null,
 onResult,runAfter=null}){
 const streams=subjects.map(x=>{
  const g=historyStream(market.config,x.change,{capital:x.capital??1700,compound:!!x.compound,fills:!!x.fills,summaryOnly:!x.fills&&!(split.name==='year'&&x.id==='reference'&&x.capital===1700&&!x.compound),until:split.to});
  g.next();return g;
 });
 const stats={eligibleBars:0,observedBars:0,rawSignals:0,missingSegments:0,unfundedSegments:0,events:0,segments:0};
 const guard=()=>{if(shouldPause())throw Object.assign(Error('PAUSED'),{code:'PAUSED'})};
 for(let t=split.from;t<split.to;t+=chunkDays*DAY){
  guard();
  const end=Math.min(split.to,t+chunkDays*DAY);
  const tape=await buildHistoryTape({...market,from:t,to:end,shouldPause});
  if(onTape)await onTape(tape,split);
  for(const key of ['eligibleBars','observedBars','rawSignals','missingSegments','segments'])stats[key]+=tape.stats[key];
  stats.unfundedSegments+=tape.stats.noFunding;stats.events+=tape.events.length;
  for(let i=0;i<streams.length;i++){
   streams[i].next(tape);
   if(i%10===0){guard();await new Promise(r=>setImmediate(r))}
  }
  if(runAfter)await runAfter(tape,split);
  onProgress({phase:'REPLAY',split:split.name,done:(end-split.from)/DAY,total:(split.to-split.from)/DAY,
   strategies:subjects.length,signals:stats.rawSignals,heapMiB:Math.ceil(process.memoryUsage().heapUsed/1048576)});
 }
 for(let j=0;j<streams.length;j++){
  const out=streams[j].next(null);
  if(!out.done)throw Error('INCOMPLETE_LEDGER');
  onResult(subjects[j],out.value);
 }
 return splitReport(split,stats);
}
export async function runVenueStudy({market,venue,chunkDays=24,variants=historyVariants(market.config),onProgress=()=>{},shouldPause=()=>false,
 onTape,onRun,keepTrades=false,bootstrapReps=10000,onLock=()=>{},smallReport=false}){
 const window=market.manifest.window,splits=chronologicalSplits(window);
 const hasFlow=venue==='BINANCE';
 const rows=variants.filter(x=>x.group!=='flow'||hasFlow).map(x=>({...x}));
 const periods=[],summary={},scores={};
 let shortlisted,locked;
 for(const split of splits){
  // The rankings are frozen. The other candidates are still scored for the audit table only.
  const subjects=rows;
  const report=await evaluatePeriod({market,split,subjects,chunkDays,onProgress,shouldPause,onTape,onResult:(row,run)=>{
   row[split.name]=historyMetrics(run);
   if(onRun)onRun(split.name,row,run);
  }});
  periods.push(report);
  if(split.name==='train')shortlisted=freezeProfiles(rows,'train');
  if(split.name==='validation'){
   locked=freezeProfiles(rows,'validation',shortlisted);
   await onLock({shortlisted,locked,validationThrough:report.to});
  }
 }
 const valid=periods[2];
 const checks=Object.fromEntries(Object.entries(locked).map(([k,id])=>[k,checkHeldOut(rows.find(x=>x.id===id),rows,{days:valid.days,coverage:valid.coveragePct/100})]));
 const selected=new Set([...controls,...Object.values(locked)].filter(Boolean));
 const subjects=[];
 for(const row of rows.filter(x=>selected.has(x.id))){
  for(const capital of [1700,18000])for(const compound of [false,true]){
   if(row.group==='execution'&&(compound||capital!==1700))continue;
   subjects.push({id:row.id,change:row.change,capital,compound,fills:keepTrades&&!compound&&capital===1700});
  }
 }
 // Stress each frozen candidate under increased execution costs, without reranking on the held-out dates.
 for(const id of new Set(Object.values(locked).filter(Boolean))){
  const x=rows.find(r=>r.id===id);
  for(const alt of rows.filter(r=>r.group==='execution'))subjects.push({id:id+'_'+alt.id,change:{...x.change,...alt.change},capital:1700,compound:false,stress:true});
 }
 const full=await evaluatePeriod({market,split:{name:'year',...window},subjects,chunkDays,onProgress,shouldPause,onTape,onResult:(x,run)=>{
  const k=keyOf(x.id,x.capital,x.compound);
  const core=historyMetrics(run);
  const item={id:x.id,capital:x.capital,compound:x.compound,stats:core};
  const include=!x.stress&&['reference','size50','size70',...Object.values(locked)].includes(x.id);
  if(include){
   item.months=monthlyReturns(run.days);
   if(!x.compound&&x.capital===1700){item.diag=run.diag;item.skips=run.skips;item.adds=run.adds}
   if(x.capital===1700)item.bootstrap=blockBootstrap(run.days,{capital:x.capital,compound:x.compound,reps:bootstrapReps});
  }
  if(x.id==='reference'&&!x.compound&&x.capital===1700){
   for(const tr of run.trades){
    const key=tr.direction+'_'+tr.grade,v=scores[key]??={n:0,net:0,losses:0,step4:0};
    v.n++;v.net=round(v.net+tr.net);if(tr.net<0)v.losses++;if(tr.step>=4)v.step4++;
   }
  }
  summary[k]=item;if(onRun)onRun('year',x,run);
 }});
 return {venue,periods,full,locked,shortlisted,checks,scores,summary,
  variants:smallReport?rows.filter(x=>selected.has(x.id)).map(({id,holdout})=>({id,holdout})):rows,
  tested:rows.length,scope:{selectionCapital:1700,compound:false,dayBasis:'KST_OPEN_EQUITY',priority:['worst_trade','drawdown','worst_day','net'],
   unsupported:['historical_L2','actual_queue_position','liquidations','pre_trade_news','OI','whale_zones',...(!hasFlow?['trade_flow']:[])]}};
}

// A deterministic sample of entry opportunities, independent of the outcome, the depth reached or later volume.
// Compare timing on identical symbol/time pairs. These observations never tune a policy.
export function minuteCandidates(tape,config,{mod=16,all=false,seen=new Map()}={}){
 const out=[];
 for(const s of tape.events){
  if(s.score<config.minScore||s.d<0&&config.blockBShort&&s.score<config.scoreTiers['B+']||
     config.euBlockCounterTrend&&s.session==='EUROPE'&&s.d*s.trend<0)continue;
  if(s.at-(seen.get(s.symbol)??-Infinity)<3600000)continue;
  seen.set(s.symbol,s.at);
  let h=2166136261;
  for(const ch of s.symbol+':'+s.at)h=Math.imul(h^ch.charCodeAt(0),16777619);
  if(all||(h>>>0)%mod===0)out.push(s);
 }
 return out;
}
export const minuteAlternatives=Object.freeze([
 {id:'5m',change:{}},{id:'1m',change:{}},{id:'delay1',change:{delayMinutes:1}},
 {id:'confirm1',change:{delayMinutes:1,confirm:true}},{id:'confirm5',change:{delayBars:1,confirm:true}},
 {id:'slip15',change:{slipBps:15}}
]);
export async function matchedMinuteTape(tape,base,get,{mod=16,all=false,seen,shouldPause=()=>false,onProgress=()=>{}}={}){
 const matches=minuteCandidates(tape,base,{mod,all,seen});
 const m1={from:tape.from,to:tape.to,ms:60000,events:[]},m5={from:tape.from,to:tape.to,events:[]};
 const stats={requested:matches.length,accepted:0,incomplete:0,disagree:0,failed:0,bars:0,months:{}};
 for(const s of matches){
  if(shouldPause())throw Object.assign(Error('PAUSED'),{code:'PAUSED'});
  const n=base.maxHoldMin+6,end=s.at+n*60000;
  if(end>tape.to+DAY){stats.incomplete++;continue}
  let rows;
  try{rows=await get(s.symbol,s.at,end)}catch(e){if(e?.code==='DISK_RESERVE'||e?.code==='PAUSED')throw e;stats.failed++;continue}
  if(rows.length!==n||rows.some((r,i)=>r[0]!==s.at+i*60000||!(r[1]>0&&r[2]>=Math.max(r[1],r[4])&&r[3]>0&&r[3]<=Math.min(r[1],r[4])&&r[4]>0))){
   stats.incomplete++;continue;
  }
  const m=s.market,top=rows.slice(0,5),eps=m.asset.tick*1.001;
  if(Math.abs(rows[0][1]-m.o[s.i])>eps||Math.abs(rows[4][4]-m.c[s.i])>eps||
   Math.abs(Math.max(...top.map(r=>r[2]))-m.h[s.i])>eps||Math.abs(Math.min(...top.map(r=>r[3]))-m.l[s.i])>eps){stats.disagree++;continue}
  const sub={...makePrices(rows.filter(r=>r[5]>0&&r[6]>0),s.at,end,60000),asset:m.asset,parent:m,funding:m.funding,zones:m.zones,trend:m.trend,
   noTrade:Uint8Array.from(rows,r=>r[5]===0&&r[6]===0?1:0)};
  m1.events.push({...s,i:0,market:sub});m5.events.push(s);
  stats.accepted++;stats.bars+=rows.length;
  const month=label(s.at).slice(0,7);
  stats.months[month]=(stats.months[month]||0)+1;
  if(stats.accepted%20===0)onProgress({phase:'MINUTES',done:stats.accepted,total:matches.length});
 }
 return {stats,m1,m5};
}
export function minuteStreams(base,until,{alternatives=minuteAlternatives,onRun,includeTrades=false}={}){
 const streams=alternatives.map(x=>{
  const keep=includeTrades&&!!x.detail;
  const g=historyStream(base,x.change,{until,capital:x.capital??1700,compound:!!x.compound,summaryOnly:!keep,fills:keep});g.next();return {x,g};
 });
 const stats={requested:0,accepted:0,incomplete:0,disagree:0,failed:0,bars:0,months:{}};
 return {
  add(data){
   for(const k of Object.keys(stats))if(k!=='months')stats[k]+=data.stats[k];
   for(const [m,n] of Object.entries(data.stats.months))stats.months[m]=(stats.months[m]||0)+n;
   for(const {x,g} of streams)g.next(x.id==='5m'?data.m5:data.m1);
  },
  finish(){
   const results={};
   for(const {x,g} of streams){
    const run=g.next(null).value;
    results[x.id]=historyMetrics(run);
    if(onRun)onRun(x,run);
   }
   return {stats,results};
  }
 };
}
export async function minuteComparison(tape,base,get,opts){
 const streams=minuteStreams(base,tape.to);
 streams.add(await matchedMinuteTape(tape,base,get,opts));
 return streams.finish();
}

// Only the first eligible setup per symbol/hour is read here. These supplementary
// execution diagnostics never replace or re-rank the frozen 5m selection.
export function precisionPolicies(base,locked={}){
 const rows=minuteAlternatives.map(x=>({...x,detail:true}));
 const include=new Set(['size20','size50','size70','v8','rsi70','coinRiskPct_1','coinRiskPct_2','coinRiskPct_3',
  'coinRiskPct_5','shortMinMovePct_3.5','fullStepFinalLineRoePct_40','doubleCost','shockCost','risk1','risk2',
  'same2deep3','zoneBoost_1','maxStages_2','maxStages_3',...Object.values(locked)]);
 for(const r of historyVariants(base)){
  if(!include.has(r.id)||r.id==='reference'||rows.some(x=>x.id===r.id))continue;
  // Do not simulate a longer hold on a window fetched for the baseline deadline.
  if((r.change.maxHoldMin??base.maxHoldMin)>base.maxHoldMin)continue;
  rows.push({id:r.id,change:r.change,detail:Object.values(locked).includes(r.id)});
 }
 const confirmation={delayMinutes:1,confirm:true};
 for(const id of ['size50','coinRiskPct_1','coinRiskPct_3','risk1','v8','doubleCost','shockCost']){
  rows.push({id:'confirm1_'+id,change:{...rows.find(x=>x.id===id).change,...confirmation},detail:id==='coinRiskPct_3'});
 }
 rows.push({id:'exitAfterEmpty',change:{exitAfterEmpty:true}});
 for(const x of rows.filter(x=>['1m','confirm1','coinRiskPct_3','confirm1_coinRiskPct_3','v8'].includes(x.id))){
  for(const [capital,compound] of [[1700,true],[18000,false],[18000,true]]){
   rows.push({id:keyOf(x.id,capital,compound),change:x.change,capital,compound});
  }
 }
 return rows;
}

// Price every candidate on the same minute observations. Re-open the last split
// with a fresh ledger. The 5m reference for each uses only the same accepted dates.
export async function replayPrecision({market,get,locked,chunkDays=14,shouldPause=()=>false,onProgress=()=>{},onRun,includeTrades=false}){
 const w=market.manifest.window,challenge=chronologicalSplits(w)[2],seen=new Map();
 const alternatives=precisionPolicies(market.config,locked);
 const create=label=>minuteStreams(market.config,w.to,{alternatives,includeTrades,onRun:(p,r)=>onRun?.(label,p,r)});
 const year=create('year'),last=create('holdout');
 let accepted=0,requested=0;
 for(let from=w.from;from<w.to;){
  if(shouldPause())throw Object.assign(Error('PAUSED'),{code:'PAUSED'});
  const to=Math.min(from+chunkDays*DAY,from<challenge.from?challenge.from:w.to);
  if(!(to>from))throw Error('PRECISION_INTERVAL');
  const tape=await buildHistoryTape({...market,from,to,shouldPause});
  const pair=await matchedMinuteTape(tape,market.config,get,{all:true,seen,shouldPause});
  year.add(pair);if(from>=challenge.from)last.add(pair);
  requested+=pair.stats.requested;accepted+=pair.stats.accepted;
  onProgress({phase:'MINUTE_REPLAY',done:(to-w.from)/DAY,total:w.days,requested,accepted});
  from=to;await new Promise(r=>setImmediate(r));
 }
 const out=year.finish();
 return {...out,scope:'ALL_HOURLY_CANDIDATES',holdout:last.finish(),policies:alternatives};
}
