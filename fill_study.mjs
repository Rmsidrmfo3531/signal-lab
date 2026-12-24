// 단타 주문 방법 비교 (Sung 2026-12-24 21:32 "실계좌도 그런 식을 진행을 해야지": the paper book loses nothing in a fill and is paid the mark price, the real account
// is not). The mark price is no price anybody pays, but the real account may order otherwise: a limit that rests at the price it wants instead of a
// market order once the price is there, for the entry, the adds and the 80 % that is left after the take-profit. A resting order can also be missed, and
// only prices seconds apart show which. Research only: Gate.io's public monthly files, no keys, no account reads, no orders, no setting.
//
// The signals and the files are those of scalp_study.mjs; the figures are judged from the files this writes, not here. A child process of the
// server (once_study.mjs, scripts/fill-study.mjs). Off: FILL_STUDY=off.
import {scalpItems,scalpMonth,runScalpStudy,SCALP_MONTHS} from './scalp_study.mjs';
import {ladderSpacing,ladderTpPrice,shouldDelayLadderAdd} from './scalp_ladder.mjs';

export const FILL_STUDY_VERSION=1;
/** The coin limit split as the real account does now, and with a small first entry and growing adds. */
export const FILL_STEPS=Object.freeze([[4,2,4,6],[1,2,4,9],[1,2,4,8,16]].map(Object.freeze));
/** An add: by market at the mark price's touch, the third and later ones held back in a falling candle (`wait`, the real account now); the same and
 * never held back (`market`); an order that rests at its level (`limit`), so a trade beyond the level fills it, whatever the mark price says. */
export const FILL_ADDS=Object.freeze(['wait','market','limit']);
/** The entry: by market ten seconds after the bar opened (now), or a limit at the bar's first price from then on, for five minutes, then none. */
export const FILL_ENTRIES=Object.freeze(['market','limit']);
export const FILL_LADDERS=Object.freeze(FILL_STEPS.flatMap(steps=>FILL_ADDS.flatMap(adds=>FILL_ENTRIES.map(entry=>Object.freeze({steps,adds,entry})))));
/** What is done with the rest once a fifth is sold at the take-profit. `both` 0.3: the real account's way (peak on the better of mark and last, back
 * on the worse), sold at that very price or at the first one two seconds later; `mark` 0.3: the paper book's way at a real price; `all`: nothing
 * is left, all of it rested at the take-profit; `up` y: an order y % above the take-profit, by market once the price is back at breakeven. */
export const FILL_EXITS=Object.freeze([['both',0],['both',2],['mark',2],['all'],['up',.3],['up',.6],['up',1]].map(Object.freeze));
/** late: seconds from a decision to a market fill; market, stop: what such a fill costs beyond the price; thr: how far beyond a resting order a
 * trade has to be; delay, patience: seconds after the bar's opening to the entry, and that a limit entry is left there. */
export const FILL_COST=Object.freeze({delay:10,patience:300,late:2,market:5e-4,stop:10e-4,thr:1e-4,taker:5e-4,maker:2e-4,funding:1e-4});
/** market: notional filled by market orders up to the take-profit, % of the ladder's money; exits: [net %, seconds after the take-profit, 1 by limit]. */
export const FILL_COLUMNS=Object.freeze(['signal','ladder','why','steps','used','market','takeAfter','endAfter','net','exits']);
/** Seconds after the bar's opening at which the last price is noted (`opens`: bp from its first price, in the direction of the trade; first: last over mark). */
export const FILL_OPENS=Object.freeze([2,5,10,20,60,300]);
const GAP=3,HOLD=21600,FULL=10800,REST=7200,BACK=.003,TK=.0006,RES=.0004,BAR=300,FUND=28800,r=(x,n)=>x===null?null:Math.round(x*n)/n;

export function fillReplay(signals,{cost=FILL_COST,maxGap=600}={}){
 const out=[],live=[],opens=signals.map(()=>null);let next=0,pt=null;
 const wait=signals.map((s,i)=>({s,i})).sort((a,b)=>a.s.at-b.s.at||a.i-b.i),notes=[];
 const row=(p,why,t,net,exits=null)=>out.push([p.i,p.k,why,p.n,r(p.used,100),r(p.market,10),p.take?r(p.take.t-p.t0,1):null,r(t-p.t0,1),r(net,100),exits]);
 const levels=p=>{const d=p.s.d,full=p.n>=p.l.steps.length;p.tp=ladderTpPrice({direction:d>0?'LONG':'SHORT',avg:p.avg,takerRate:TK,tpNetPct:.8,reservePct:RES});p.line=(full?.6:.75)/p.s.lev;p.level=full?null:p.lf*(1-d*p.sp/100);p.dead=Math.min(p.t0+HOLD,full?p.la+FULL:Infinity)};
 const buy=(p,t,px,limit)=>{const m=p.l.steps[p.n]*p.u,q=m*p.s.lev/px;p.avg=(p.avg*p.q+px*q)/(p.q+q);p.q+=q;p.n++;p.used+=m;p.fee+=px*q*(limit?cost.maker:cost.taker);if(!limit)p.market+=px*q;p.lf=px;p.la=t;p.add=null;levels(p)};
 const enter=(p,t,last,px,limit)=>{Object.assign(p,{t0:t,la:t,last:t,q:0,avg:0,n:0,used:0,fee:0,market:0,real:0,take:null,out:null,add:null,bar:Math.floor(t/BAR),o:last,h:last,w:last,on:true});buy(p,t,px,limit)};
 const sold=(p,q,px,fee)=>p.real+p.s.d*(px-p.avg)*q-p.fee-px*q*fee;
 const closed=(p,t,last)=>{row(p,p.out.why,t,sold(p,p.q,last*(1-p.s.d*(p.out.why==='STOP'?cost.stop:cost.market)),cost.taker));return true};
 // The rest of it, one way of selling: true when that one is over.
 const exit=(p,e,k,t,mark,last)=>{
  const [kind,x]=FILL_EXITS[k],d=p.s.d,z=p.take,end=(px,fee,limit)=>{e.end=[r(sold(p,p.q,px,fee),100),r(t-z.t,1),limit?1:0];return true};
  if(e.out!=null)return t>=e.out&&end(last*(1-d*cost.market),cost.taker);
  const over=t>=z.t+REST||t>=p.dead,go=late=>{if(late<=0)return end(last*(1-d*cost.market),cost.taker);e.out=t+late;return false};
  if(kind==='up'){
   const goal=p.tp*(1+d*x/100);if(d*(last-goal*(1+d*cost.thr))>=0)return end(goal,cost.maker,true);
   return (over||d*(last-z.be)<=0)&&go(cost.late);
  }
  const both=kind==='both',up=both?(d>0?Math.max(mark,last):Math.min(mark,last)):mark,down=both?(d>0?Math.min(mark,last):Math.max(mark,last)):mark;
  if(e.peak==null||d*(up-e.peak)>0)e.peak=up;
  const back=e.peak*(1-d*BACK),floor=d>0?Math.max(z.be,back):Math.min(z.be,back);
  return (over||d*(down-floor)<=0)&&go(x);
 };
 const exits=(p,t,mark,last)=>{let left=0;for(const [k,e] of p.take.ways.entries())if(!e.end&&!exit(p,e,k,t,mark,last))left++;if(left)return false;row(p,'TAKE',t,null,p.take.ways.map(e=>e.end));return true};
 const step=(p,t,mark,last)=>{
  const {s,l}=p,d=s.d;
  if(!p.on){
   if(t<s.at+cost.delay)return false;
   if(l.entry==='market'){if(t-s.at-cost.delay>60){row(Object.assign(p,{n:0,used:0,market:0,take:null,t0:t}),'NO_PRICE',t,null);return true}enter(p,t,last,last*(1+d*cost.market),false);return false}
   // Behind the first price already: that limit is filled at once, by market, at the better one.
   if(!p.asked){p.asked=true;if(d*(last-p.first)<0){enter(p,t,last,last*(1+d*cost.market),false);return false}}
   if(d*(last-p.first*(1-d*cost.thr))<=0){enter(p,t,last,p.first,true);return false}
   if(t<s.at+cost.delay+cost.patience)return false;
   row(Object.assign(p,{n:0,used:0,market:0,take:null,t0:s.at}),'NONE',t,0);return true;
  }
  const B=Math.floor(t/BAR);if(B!==p.bar){p.bar=B;p.o=p.h=p.w=last}else{if(last>p.h)p.h=last;if(last<p.w)p.w=last}
  if(Math.floor(t/FUND)!==Math.floor(p.last/FUND))p.fee+=cost.funding*p.q*last;
  if(p.out)return t>=p.out.t&&closed(p,t,last);
  if(p.take)return exits(p,t,mark,last);
  // Orders that rest are filled on the way, before anything is decided at the end of it.
  if(l.adds==='limit')while(p.level!==null&&d*(last-p.level*(1-d*cost.thr))<=0)buy(p,t,p.level,true);
  if(d*(mark/p.avg-1)<=-p.line||t>=p.dead){p.out={t:t+cost.late,why:t>=p.dead?'TIME':'STOP'};return cost.late<=0&&closed(p,t,last)}
  if(d*(last-p.tp*(1+d*cost.thr))>=0){
   const all=sold(p,p.q,p.tp,cost.maker),q=p.q*.2;p.real+=d*(p.tp-p.avg)*q;p.fee+=p.tp*q*cost.maker;p.q-=q;
   p.take={t,be:p.avg*(1+d*(2*TK+RES)),ways:FILL_EXITS.map(([kind])=>kind==='all'?{end:[r(all,100),0,1]}:{})};
   return exits(p,t,mark,last);
  }
  if(l.adds==='limit')return false;
  if(p.add!==null){if(t<p.add)return false;buy(p,t,last*(1+d*cost.market),false)}
  while(p.level!==null&&d*(mark-p.level)<=0){
   if(l.adds==='wait'&&p.n+1>=3&&shouldDelayLadderAdd({direction:d>0?'LONG':'SHORT',filled:p.n,bar:{o:p.o,h:p.h,l:p.w,c:last},minStep:3}).delay)break;
   if(cost.late>0){p.add=t+cost.late;break}
   buy(p,t,last*(1+d*cost.market),false);
  }
  return false;
 };
 const cut=(why,t)=>{while(live.length){const p=live.pop();if(!p.on)Object.assign(p,{n:0,used:0,market:0,take:null,t0:t});row(p,why,t,null)}notes.length=0};
 return {done(){cut('CUT',pt??0);while(next<wait.length){const {i}=wait[next++];FILL_LADDERS.forEach((_,k)=>out.push([i,k,'NO_PRICE',0,0,0,null,0,null,null]))}return {trades:out.sort((a,b)=>a[0]-b[0]||a[1]-b[1]),opens}},feed(t,index,mark,last){
  if(!(mark>0)||!(last>0)||!(t>0)||pt!==null&&t<=pt)return;
  if(pt!==null&&t-pt>maxGap)cut('GAP',pt);
  while(next<wait.length&&wait[next].s.at<=t){
   const {s,i}=wait[next++];if(t-s.at>60){FILL_LADDERS.forEach((_,k)=>out.push([i,k,'NO_PRICE',0,0,0,null,0,null,null]));continue}
   opens[i]=[r(1e4*s.d*(last/mark-1),10),...FILL_OPENS.map(()=>null)];notes.push({s,i,first:last,j:0});
   const sp=ladderSpacing({atrPct:s.atr,leverage:s.lev,finalLineRoePct:75,minPct:GAP,atrMult:1.1}).spacingPct;
   FILL_LADDERS.forEach((l,k)=>live.push({s,i,k,l,sp,u:100/l.steps.reduce((a,b)=>a+b,0),first:last,on:false,asked:false}));
  }
  for(let a=notes.length-1;a>=0;a--){const x=notes[a];while(x.j<FILL_OPENS.length&&t>=x.s.at+FILL_OPENS[x.j]){opens[x.i][1+x.j]=r(1e4*x.s.d*(last/x.first-1),10);x.j++}if(x.j>=FILL_OPENS.length)notes.splice(a,1)}
  for(let i=live.length-1;i>=0;i--){const p=live[i],end=step(p,t,mark,last);p.last=t;if(end)live.splice(i,1)}
  pt=t;
 }};
}
export const fillMonth=(item,o={})=>scalpMonth(item,{...o,replay:fillReplay});
export const FILL_OUTPUTS=Object.freeze(Object.fromEntries([['scalp-gate/fill-study/info.json','info.json'],...SCALP_MONTHS.map(m=>[`scalp-gate/fill-study/trades-${m}.jsonl`,`trades-${m}.jsonl`])]));
export const runFillStudy=o=>runScalpStudy({items:scalpItems(),version:FILL_STUDY_VERSION,month:fillMonth,facts:{ladders:FILL_LADDERS,exits:FILL_EXITS,cost:FILL_COST,opens:FILL_OPENS,columns:FILL_COLUMNS},...o});
