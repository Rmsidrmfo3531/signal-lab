// Offline comparison only. Each treatment gets a fresh account and sees the same ordered opportunities.
import {BAR,DAY} from './gate_history.mjs';
import {hourlyCap} from './gate_strategy_variants.mjs';
import {historyStream} from './history_portfolio.mjs';
import {slotPolicy,CAPITAL} from './gate_slot_study.mjs';
import {sweepMetrics} from './gate_paper_sweep.mjs';

export const scenarios=[
 ['control6',6,true,'all'],['fixed',14,false,'all'],['compound',14,true,'all'],['stress',22,true,'all'],
 ['matched',14,true,'m5'],['minute',14,true,'m1'],['delay',14,true,'m1',1]
];
// Do not change the scenario signatures in earlier cached studies.
export const c4Scenarios=[...scenarios,['minute22',22,true,'m1'],['delay22',22,true,'m1',1]];
// Separate actual execution stress from a signal-close to next-open filter.
// There is no historical depth here. Never filter on the eventual fill.
export const counterScenarios=[...c4Scenarios,['minute6',6,true,'m1'],['cost25',25,true,'all'],['cost30',30,true,'all']];
export function counterCases(){
 const half={reduce:'both'};
 return [
  {id:'BASE',change:{}},{id:'half',change:half},
  {id:'halfB',change:{reduce:'B'}},{id:'halfPlus',change:{reduce:'B+'}},
  {id:'halfAllRegimes',change:{reduce:'all'}},{id:'halfHighAtr',change:{reduce:'high'}},
  {id:'scale70',change:{scale:.7}},
  ...[25,30].flatMap(entryDriftBps=>[
   {id:'open'+entryDriftBps,change:{entryDriftBps}},
   {id:'halfOpen'+entryDriftBps,change:{...half,entryDriftBps}}
  ])
 ];
}
function counterScale(s,grade,reduce){
 if(s.d!==1||(grade!=='B'&&grade!=='B+'))return 1;
 if(reduce==='all')return .5;
 if(s.btcTrend!==-1||!s.knownBtc)return 1;
 if(reduce==='high')return (Number.isFinite(s.atr)&&s.atr>=6) ? .5 : 1;
 return (reduce==='both'||reduce===grade) ? .5 : 1;
}
// Current signal ends at s.at. Rebuild historical features exclusively from completed 5m rows.
// Keep a signal unchanged if a required window is incomplete, and report missing coverage.
export function longContext(s,rows,moveWindow=6){
 const past=rows.filter(r=>r[0]>=s.at-2*DAY&&r[0]<s.at&&r[5]>0&&r[6]>0);
 const last=past.at(-1),close=last?.[4];
 if(!last||last[0]!==s.at-BAR||!(close>0)||close!==s.market.c[s.i-1])return {};
 const out={};
 if(past.length===2*DAY/BAR&&past.every((r,i)=>r[0]===s.at-2*DAY+i*BAR)){
  const high=Math.max(...past.map(r=>r[2]));
  out.drop48=(1-close/high)*100;
 }
 const before=past.find(r=>r[0]===s.at-DAY-BAR);
 if(before)out.drop24=(1-close/before[4])*100;
 const win=past.slice(-moveWindow-1);
 if(win.length!==moveWindow+1||win[0][0]!==s.at-win.length*BAR)return out;
 const low=Math.min(...win.map(r=>r[3])),ex=win.findIndex(r=>r[3]===low);
 const origin=Math.max(...win.slice(0,ex+1).map(r=>r[2]));
 if(origin>low&&+((origin-low)/origin*100).toFixed(3)===s.move){
  out.retrace=+((close-low)/(origin-low)*100).toFixed(1);
 }
 return out;
}
export function reboundCases(){
 return [
  {id:'BASE',change:{}},...[10,12,15].map(min=>({id:'bounce'+min,change:{guard:{min}}})),
  {id:'high48',change:{guard:{high:true}}},{id:'day24',change:{guard:{day:true}}},
  {id:'crashEither',change:{guard:{high:true,day:true}}},
  {id:'blockB',change:{guard:{block:'B'}}},{id:'blockPlus',change:{guard:{block:'B+'}}},
  {id:'blockBoth',change:{guard:{block:'both'}}},
  {id:'bounce12High48',change:{guard:{min:12,high:true}}},
  {id:'bounce12Half',change:{guard:{min:12},reduce:'both'}}
 ];
}
export function rejectLong(s,guard){
 if(!guard||s.d!==1)return false;
 const {retrace,drop48,drop24}=s.context??{};
 if(guard.min&&Number.isFinite(retrace)&&retrace<guard.min)return true;
 if(guard.high&&drop48>=50-1e-9||guard.day&&drop24>=25-1e-9)return true;
 if(!guard.block||!s.knownBtc||s.btcTrend!==-1||s.score<70||s.score>=80)return false;
 return guard.block==='both'||guard.block===(s.score<75?'B':'B+');
}
const stages=target=>[[target,20,.2],[.8,20,.3],[.6,30,.3],[.4,40,.2]]
 .map(([tpNetPct,partialPct,trailPct])=>({tpNetPct,partialPct,trailPct}));
export function policyCases(){
 const rows=[];
 const add=(id,change)=>rows.push({id,change});
 add('current',{});
 for(const tp of [.8,1,1.2])for(const trail of [.2,.3]){
  if(tp!==.8||trail!==.3)add('tp'+tp+'-trail'+trail,{tpNetPct:tp,trailPct:trail});
 }
 for(const tp of [1,1.2])add('staged'+tp,{stageExits:stages(tp)});
 add('noZoneBoost',{zoneBoost:1});
 add('conditional4',{confirmFourth:true,zoneBoost:1});
 add('three',{maxStages:3,zoneBoost:1});
 for(const n of [3,4])add('last'+n,{steps:[4,2,4,n],unitDivisor:16,zoneBoost:1});
 add('balanced',{steps:[4,3,3,3],unitDivisor:16,zoneBoost:1});
 add('equal',{steps:[4,4,4,4],zoneBoost:1});
 for(const cap of [5,7,8])add('cap'+cap,{cap});
 add('atrCap',{adaptiveCap:true});
 add('atrSize',{atrSize:true});
 add('atrBoth',{adaptiveCap:true,atrSize:true});
 for(const n of [75,80])add('score'+n,{minScore:n});
 add('noRSI',{weights:{rsiExtreme:0}});
 add('halfRSI',{weights:{rsiExtreme:.5}});
 add('noCounter',{align:'noCounter'});
 add('avoidCluster',{correlation:true});
 add('pauseDeep',{freezeDepth:3});
 add('adverse2',{delayMinStep:2});
 for(const v of [3,5])add('vol'+v,{minVol:v});
 for(const gap of [3,4,5])for(const move of [0,4,5])for(const short of [.5,.6,.75])for(const hours of [6,7]){
  if(gap===3&&move===0&&short===.5&&hours===6)continue;
  add('g'+gap+'-s'+move+'-x'+short+'-h'+hours,
   {spacingMinPct:gap,shortMinMovePct:move,sideMult:{SHORT:short},maxHoldMin:60*hours});
 }
 for(const minutes of [60,120])add('full'+minutes,{fullStepMaxHoldMin:minutes});
 for(const exit of ['flat','staged'])for(const risk of ['last3','confirm4','three'])
  for(const cap of [false,true])for(const hours of [6,7]){
   add([exit,risk,cap?'atr':'normal',hours].join('-'),{
    ...(exit==='staged'?{stageExits:stages(1.2)}:{tpNetPct:1.2,trailPct:.2}),
    ...(risk==='last3'?{steps:[4,2,4,3],unitDivisor:16}:risk==='three'?{maxStages:3}:{confirmFourth:true}),
    zoneBoost:1,adaptiveCap:cap,atrSize:cap,spacingMinPct:4,shortMinMovePct:5,maxHoldMin:60*hours});
  }
 return rows;
}
// The archive retains the original adaptive 5m leverage and the last completed hourly ATR.
// Test additional ceilings only. Never substitute hourly ATR for raw 5m ATR.
export function policyOptions(change,scenario){
 const [,slip,,group,delayMinutes=0]=scenario;
 const {cap,adaptiveCap,atrSize,hourly,reduce,guard,...options}=change;
 return {...slotPolicy({group,live:true,open:3,adding:2,side:3,margin:60,slip}),delayMinutes,...options,
  ...(reduce?{signalScale:(s,grade)=>counterScale(s,grade,reduce)}:{}),
  ...(hourly?{leverageCap:s=>hourlyCap(hourly,s.atr)}:{}),
  ...(cap||adaptiveCap?{leverageCap:s=>cap??(!(s.atr>0)?s.lev:s.atr>=6?3:s.atr>=4?5:s.atr>=3?7:8)}:{}),
  ...(atrSize?{signalScale:s=>s.atr>=6?.5:s.atr>=4?.75:1}:{})};
}
// The C study separates closed PnL by deepest filled step. Equity changes
// over five equal chronological blocks include positions held across breaks.
function comboDetails(run,legs){
 if(legs.reduce((n,x)=>n+x.count,0)!==run.sums.n||Math.abs(legs.reduce((v,x)=>v+x.net,0)-run.net)>.0001)
  throw Error('COMBO_RECONCILE');
 const blocks=Array.from({length:5},(_,i)=>{
  const first=run.days[i*73],last=run.days[(i+1)*73-1];
  return first.start>0?100*(last.close/first.start-1):null;
 });
 return {legs,blocks,pausedDays:run.days.filter(d=>d.soft).length,
  stoppedDays:run.days.filter(d=>d.hard).length,blockedAdds:run.adds.DAY_PAUSE||0,
  blockedEntries:run.skips.DAY_PAUSE||0,activeDays:run.days.filter(d=>d.exits>0).length};
}
export function policyBatch(config,window,cases,which,{details=false,daily=false,counter=false}={}){
 const jobs=[];
 for(const scenario of which)for(const {id,change} of cases){
  const [test,,compound,source]=scenario;
  const legs=details?Array.from({length:4},()=>({count:0,net:0,loss:0})):null;
  const groups=counter?{}:null;
  const onExit=legs?(p,net)=>{
   if(groups){
    const regime=!p.s.knownBtc?'unknown':p.s.btcTrend===-1?'down':p.s.btcTrend===1?'up':'range';
    const key=[regime,p.d===1?'long':'short',p.grade].join('/');
    const g=groups[key]??={count:0,wins:0,net:0,loss:0,step4:0};
    g.count++;g.wins+=Number(net>0);g.net+=net;g.loss+=Math.max(0,-net);g.step4+=Number(p.step===4);
   }
   const bucket=legs[p.step-1];
   bucket.count++;bucket.net+=net;bucket.loss+=Math.max(0,-net);
  }:undefined;
  const g=historyStream(config,policyOptions(change,scenario),{capital:CAPITAL,compound,summaryOnly:true,until:window.to,onExit});
  g.next();jobs.push({g,source,id,test,legs,groups,guard:change.guard,filtered:0});
 }
 return {feed(tapes){
   for(const job of jobs){
    const tape=tapes[job.source];
    if(!job.guard){job.g.next(tape);continue}
    // Filter before symbol cooldown, slot selection and risk checks.
    const events=tape.events.filter(s=>!rejectLong(s,job.guard));
    job.filtered+=tape.events.length-events.length;
    job.g.next({...tape,events});
   }
  },
  finish(){return jobs.map(({g,id,test,legs,groups,guard,filtered})=>{
   const run=g.next(null).value;
   return {id,test,...sweepMetrics(run),...(guard?{filtered}:{}),...(groups?{groups}:{}),...(legs?comboDetails(run,legs):{}),
    ...(daily?{dailyPct:run.days.map(d=>Number((100*d.ret).toFixed(8))),impactSkips:run.skips.IMPACT||0}:{}),
    firstStops:run.diag.firstStop||0,firstWaits:run.adds.FIRST_WAIT||0,
    driftSkips:run.skips.ENTRY_DRIFT||0,noReference:run.skips.NO_REFERENCE||0,fourthWaits:run.adds.FOURTH||0,spacingCapped:run.diag.spacingCapped||0};
  })}};
}
