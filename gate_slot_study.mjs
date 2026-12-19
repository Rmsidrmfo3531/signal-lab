// Research only. Reuse the same ordered signals across all account policies.
import {historyStream} from './history_portfolio.mjs';
import {historyMetrics,monthlyReturns} from './history_study.mjs';
import {PAPER_KRW,KRW_PER_USDT} from './gate_paper_sweep.mjs';
import {BAR} from './gate_history.mjs';

export const SLOT_LIMITS={A:[3,2],B:[4,2],C:[4,3],D:[5,3],E:[5,4],F:[6,3],G:[6,4],H:[6,6],I:[8,5],J:[0,0],K:[3,3],L:[4,4],M:[2,2]};
export const CAPITAL=PAPER_KRW/KRW_PER_USDT;
const round=x=>+x.toFixed(5);
export function slotCases(group){
 const rows=[];
 for(const live of [true,false])for(const [id,[open,adding]] of Object.entries(SLOT_LIMITS)){
  const core={group,live,id,open,adding,side:open?3:0,margin:60};
  const add=(test,changes={})=>rows.push({...core,test,...changes});
  add('base');
  add('fixed',{fixed:true});
  if(group!=='120'){
   // A direction limit can bind before the extra total slots become usable.
   add('side2',{side:2});
   continue;
  }
  add('funding3',{fundingRate:.0003});
  add('slip15',{slip:15});
  add('slip22',{slip:22});
  for(const side of [2,3,4,5,6])if(side!==core.side&&(!open||side<=open))add('side'+side,{side});
  for(const margin of [70,80])add('margin'+margin,{margin});
  if(open>3)add('split',{perCoin:60/open});
  if(live)add('same3',{deep:3});
  add('all3',{freezeDepth:3});
 }
 return rows;
}
export function selectSlots(tape,group){
 if(group==='120')return {...tape,events:tape.events.filter(s=>s.rank<=120)};
 if(group==='C50'||group==='200')return {...tape,events:tape.events.filter(s=>s.rank<=120||
   (s.rank>120&&s.rank<=200&&(group==='200'||s.quoteDay>=500000)))};
 throw Error('SLOT_UNIVERSE');
}
export function slotPolicy(d){
 return {steps:[4,2,4,6],maxHoldMin:360,fullStepMaxHoldMin:180,fullStepFinalLineRoePct:60,
  spacingMinPct:d.live?3:4,shortMinMovePct:d.live?0:5,sideMult:{SHORT:d.live ? .5 : .75},
  deep:d.deep??(d.live?0:3),freezeDepth:d.freezeDepth||0,maxOpen:d.open,maxOpenWhenAdding:d.adding,
  maxSameSide:d.side,maxTotalMarginPct:d.margin,maxMarginPct:d.perCoin??20,scale:1,
  entrySlipBps:d.slip??6,paperDayStop:true,delayMinutes:d.group==='lag'?1:0,
  availableCap:d.live,closedSizing:!d.live,releaseRunnerSlots:true,...(d.fundingRate?{fundingRate:d.fundingRate}:{})};
}
export function compareTrades(reference,trades){
 let extra=0,lost=0,extraNet=0,lostNet=0,keptDelta=0;
 for(const [key,net] of trades){
  if(reference.has(key))keptDelta+=net-reference.get(key);
  else{extra++;extraNet+=net}
 }
 for(const [key,net] of reference)if(!trades.has(key)){lost++;lostNet+=net}
 return {extra,lost,extraNet:round(extraNet),lostNet:round(lostNet),keptDelta:round(keptDelta)};
}
function startCase(d,config,until){
 const trades=d.fixed?new Map():null,stops=new Map();
 let peakCount=0,above3=0;
 const g=historyStream(config,{...slotPolicy(d),onEntry(t,n){peakCount=Math.max(peakCount,n);if(n>3)above3++}},
  {capital:CAPITAL,compound:!d.fixed,summaryOnly:true,until,onExit(p,net,t,why){
   if(trades)trades.set(p.symbol+'@'+p.at+'@'+p.d,net);
   if(why.includes('STOP')){
    const bucket=Math.floor(t/BAR);
    stops.set(bucket,1+(stops.get(bucket)||0));
   }
  }});
 g.next();
 return {feed:tape=>g.next(tape),finish(){
  const r=g.next(null).value,days=r.days;
  const cut=days[Math.floor(days.length*.8)].start;
  const row={...d,...historyMetrics(r),peakCount,above3,slots:r.skips.SLOTS||0,sideSkips:r.skips.SAME_SIDE||0,
   deepSkips:r.skips.DEEP||0,dualStops:[...stops.values()].filter(n=>n>=2).length,
   days5:days.filter(x=>x.ret<=-.05).length,firstNet:round(cut-CAPITAL),lastNet:round(r.equity-cut),
   lastPct:cut>0?round((r.equity/cut-1)*100):null};
  if(d.group==='120'&&['base','fixed'].includes(d.test)){
   row.months=monthlyReturns(days);
   row.daily=days.map(day=>round(day.net));
  }
  return {row,trades};
 }};
}
export function slotBatch(group,config,window){
 const jobs=slotCases(group).map(d=>startCase(d,config,window.to));
 return {feed(tape){for(const job of jobs)job.feed(tape)},finish(){
  const results=jobs.map(j=>j.finish());
  for(const {row,trades} of results)if(trades){
   const control=results.find(x=>x.trades&&x.row.live===row.live&&x.row.id==='A');
   row.marginal=compareTrades(control.trades,trades);
   const {extraNet,lostNet,keptDelta}=row.marginal;
   if(Math.abs(row.net-control.row.net-extraNet+lostNet-keptDelta)>.01)throw Error('SLOT_ATTRIBUTION');
  }
  return results.map(r=>r.row);
 }};
}
