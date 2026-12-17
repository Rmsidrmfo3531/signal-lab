// Research only. No scanner, order or account state.
import {DAY,KST} from './gate_history.mjs';
import {HOUR} from './history_signals.mjs';
import {historyStream} from './history_portfolio.mjs';
import {PAPER_KRW,KRW_PER_USDT,sweepMetrics} from './gate_paper_sweep.mjs';

export const SIZES=[80,120,150,200,250,300,0]; // 0 = all eligible at each rebalance
export const HOLDS=[[6,3],[7,3],[8,1],[11,3]];
const CAPS=[0,3,5,7,10,15];
const capital=PAPER_KRW/KRW_PER_USDT;
const hour=t=>Math.floor((t+KST)/HOUR)%24;
const isWeekend=t=>[0,6].includes(new Date(t+KST).getUTCDay());
const round=x=>+x.toFixed(5);
export function calendar({am=0,pm=0,exclude=[],daily=0,week='all'}={}){
 const closed=new Set(exclude);
 let bucket=-1,filled=0;
 const half=t=>Math.floor((t+KST)/(daily?DAY:12*HOUR));
 return {
  entryGate(t){
   const h=hour(t);
   if(closed.has(h))return 'HOUR';
   if(week!=='all'&&isWeekend(t)!==(week==='weekend'))return 'WEEK';
   const cap=daily||(h<12?am:pm);
   return cap&&bucket===half(t)&&filled>=cap?'CAP':null;
  },
  onEntry(t){
   if(bucket!==half(t)){bucket=half(t);filled=0}
   filled++;
  }
 };
}
export function cases(size){
 const rows=[];
 for(const [h,f] of HOLDS){
  const base={size,h,f,am:0,pm:0};
  for(const am of CAPS)for(const pm of CAPS)rows.push({...base,am,pm,tag:'cap'});
  for(const slots of [1,2,4])rows.push({...base,slots,tag:'slots'});
  for(const week of ['weekday','weekend'])rows.push({...base,week,tag:week});
  for(const [tag,slip] of [['previous',3],['stress',22]])rows.push({...base,tag,slip});
  rows.push({...base,tag:'turnover',turnShare:.01},{...base,tag:'live',live:true});
  if([120,200,300].includes(size)){
   for(const live of [false,true]){
    const b={...base,live};
    for(const floor of [0,2000000]){
     const z={...b,floor};
     if(floor)rows.push({...z,tag:'volume'});
     rows.push({...z,tag:'1+3',am:1,pm:3},{...z,tag:'day3',daily:3},
      {...z,tag:'omit21',exclude:[21,22,23]},{...z,tag:'half21',weight:'half21'},{...z,tag:'tilt',weight:'tilt'});
    }
    rows.push({...b,tag:'fixed',fixed:true},{...b,tag:'fixed',fixed:true,floor:2000000});
   }
  }
  if(size===120)for(let a=0;a<24;a+=6)
   rows.push({...base,tag:'omit'+a,exclude:Array.from({length:6},(_,i)=>a+i)});
 }
 return rows;
}
function tally(){
 const bins={};
 function record(k,p,pnl){
  const a=bins[k]??={n:0,wins:0,net:0,pctSum:0,worst:0,deep:0};
  a.n++;a.wins+=Number(pnl>0);a.net+=pnl;
  const pct=100*pnl/p.entryDay;
  a.pctSum+=pct;a.worst=Math.min(a.worst,pct);a.deep+=Number(p.step>=4);
 }
 return {bins,onExit(p,pnl){
  const h=hour(p.at),week=isWeekend(p.at)?'end':'work';
  const rank=SIZES.find(n=>!n||n>=p.s.rank);
  for(const k of ['h'+h,'q'+Math.floor(h/6),week,week+h,'r'+rank,h<12?'am':'pm'])record(k,p,pnl);
 }};
}
export function streamCase(def,config,window){
 const {size,h,f,slots,live,turnShare,slip,tag,am,pm}=def;
 const counts=(tag==='cap'&&!am&&!pm)||tag==='live'||tag==='selected'||tag==='volume'?tally():null;
 const policy={steps:[4,2,4,6],maxHoldMin:h*60,fullStepMaxHoldMin:f*60,fullStepFinalLineRoePct:60,
  spacingMinPct:live?3:4,shortMinMovePct:live?0:5,sideMult:{SHORT:live ? .5 : .75},deep:live?0:3,
  minQuoteDay:def.floor||0,
  entryScale:def.weight==='tilt'?t=>hour(t)<12 ? .8 : 1.2:def.weight==='half21'?t=>hour(t)>=21 ? .5 : 1:undefined,
  maxRank:size,entrySlipBps:slip??6,turnShare,paperDayStop:true,scale:1,delayMinutes:def.delay||0,
  ...(slots?{maxOpen:slots,maxSameSide:slots}:{}),...calendar(def)};
 const g=historyStream(config,policy,{capital,compound:!def.fixed,summaryOnly:true,until:window.to,onExit:counts?.onExit});
 g.next();
 return {feed:tape=>g.next(tape),finish(){
  const run=g.next(null).value,metrics=sweepMetrics(run);
  // sweepMetrics.slots counts rejected attempts. Keep the tested cap separately.
  const row={...def,...metrics,slotLimit:slots??config.maxOpen,capped:run.skips.CAP||0,filtered:(run.skips.HOUR||0)+(run.skips.WEEK||0),
   volumeSkips:run.skips.VOLUME_DAY||0,liquidity:run.skips.IMPACT||0,perDay:round(metrics.trades/365)};
  if(counts){
   row.bins=counts.bins;
   const values=Object.values(row.bins);
   if((row.bins.am?.n||0)+(row.bins.pm?.n||0)!==metrics.trades||
      Math.abs((row.bins.am?.net||0)+(row.bins.pm?.net||0)-metrics.net)>.01)throw Error('HOUR_TOTAL');
   for(const a of values){a.net=round(a.net);a.pctSum=round(a.pctSum);a.worst=round(a.worst)}
   row.months={};
   for(const d of run.days){
    const x=row.months[d.day.slice(0,7)]??={start:d.start,net:0,n:0};
    x.net+=d.net;x.n+=d.entries;
   }
   for(const x of Object.values(row.months)){x.pct=round(x.net/x.start*100);x.start=round(x.start);x.net=round(x.net)}
  }
  return row;
 }};
}

// Strip chart closures before caching. Retain the previous completed bar for
// adverse-add checks, and at least the longest hold plus one exit candle.
export function packSignal(s){
  if(s.score<70||s.d<0&&s.score<75)return null;
  const m=s.market,a=Math.max(0,s.i-1),b=s.i+135;
  const start=m.start+a*300000,levels=[];
  const first=Math.floor(s.at/(4*HOUR));
  for(let i=0;i<=3;i++)levels.push(m.zones((first+i)*4*HOUR,s.direction));
  const market={start,asset:m.asset,funding:m.funding,first,levels,
   o:m.o.slice(a,b),h:m.h.slice(a,b),l:m.l.slice(a,b),c:m.c.slice(a,b)};
  return {...s,i:s.i-a,market};
}
export function packTape(tape){
 return {...tape,events:tape.events.map(packSignal).filter(Boolean)};
}
export function restoreTape(tape){
 for(const {market:m} of tape.events)m.zones=t=>m.levels[Math.floor(t/(4*HOUR))-m.first]||[];
 return tape;
}
