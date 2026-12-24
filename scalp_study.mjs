// 단타를 초 단위 가격으로 다시 돌려 보는 자료 (Sung 2026-12-24 20:05 "지금 현재 실계좌의 단타와 가상매매의 단타를 백테스트(최근순으로) 했을 때 얼마나 차이가 나고
// 어떤 게 좋은지 검증해줘"). Research only: Gate.io's public monthly files, no keys, no account reads, no orders, no setting.
//
// On the same 53 trades the real account sold the 80 % that is left after the take-profit at +0.93 % on average, the paper book at +1.55 %. The real
// one takes the better of the mark and the last price as the peak and the worse of the two as the price that has come back, so a difference between
// them alone can end it; the paper one reads the mark price and is paid the mark price. Five-minute candles cannot say which is right. This replays
// past signals on the prices as they were, one every few seconds, index, mark and last apart: the same trade under several ways of selling
// the rest, always paid the last price. The figures are judged from the files this writes, not here.
//
// A child process of the server (once_study.mjs, scripts/scalp-study.mjs). Off: SCALP_STUDY=off.
import fs from 'node:fs';
import path from 'node:path';
import {archiveUrl} from './gate_archives.mjs';
import {archiveBytes,markRows} from './mark_study.mjs';
import {ladderSpacing,ladderTpPrice,shouldDelayLadderAdd} from './scalp_ladder.mjs';
import {SCALP_STUDY_UNIVERSE} from './scalp_study_universe.mjs';
import {save,read} from './once_study.mjs';

export const SCALP_STUDY_VERSION=1;
/** The ladders: units a step and the least spacing (%). `paper`: as the paper book counts it, every price the mark price and nothing lost in a fill. */
export const SCALP_LADDERS=Object.freeze([{steps:[4,2,4,6],gap:3},{steps:[4,2,4,6],gap:4},{steps:[2,3,5],gap:3},{steps:[1,3,5],gap:3},{steps:[4,2,4,6],gap:4,paper:true}]);
/** How the rest is sold after the take-profit: the price that is watched (`both`: peak on the better, trigger on the worse one, as the real account
 * since 2026-12-18) and how far it may come back (%). The floor is the breakeven price, the longest wait two hours. */
export const SCALP_RUNNERS=Object.freeze([['both',.3],['mark',.3],['last',.3],['mark',.6],['last',.6],['mark',1],['last',1],['mark',2],['last',2],['last',99]]);
/** Measured on the real account: seconds from the opening of the bar to the entry, what a fill costs beyond the price, fees, funding for eight hours. */
export const SCALP_COST=Object.freeze({delay:10,entry:12.6e-4,add:6e-4,exit:5e-4,stop:10e-4,taker:5e-4,maker:2e-4,funding:1e-4});
export const SCALP_COLUMNS=Object.freeze(['signal','ladder','why','steps','used','takeAfter','endAfter','net','basis','runners']);
const HOLD=21600,FULL=10800,REST=7200,TK=.0006,RES=.0004,BAR=300,FUND=28800,r=(x,n)=>x===null?null:Math.round(x*n)/n;

/** [{contract, month: its start, drawn, signals: [{at (s), d, lev, atr}]}], the newest month first. A line is "YYYYMM:COIN|signals;...": a signal is the
 * number of its five-minute bar in the month, L or S, the leverage, "a" and the ATR(1H) %; "*" before a coin: drawn at random from all of them. */
export function scalpItems(lines=SCALP_STUDY_UNIVERSE){
 return lines.flatMap(line=>{
  const [ym,list]=line.split(':'),month=Date.UTC(+ym.slice(0,4),+ym.slice(4)-1,1);
  return list.split(';').filter(Boolean).map(x=>{
   const [coin,signals]=x.split('|'),drawn=coin[0]==='*';
   return {contract:coin.replace('*','')+'_USDT',month,drawn,signals:signals.split(',').map(s=>{const m=s.match(/^(\d+)([LS])(\d+)a([\d.]*)$/);if(!m)throw Error('SCALP_SIGNAL '+s);return {at:month/1000+m[1]*BAR,d:m[2]==='L'?1:-1,lev:+m[3],atr:m[4]?+m[4]:null}})};
  });
 });
}
/** One coin's signals through its prices: feed(seconds, index, mark, last) in order; done() gives rows of SCALP_COLUMNS. net: % of the ladder's whole
 * money when nothing was left to sell; runners: for each of SCALP_RUNNERS [how far above the take-profit it was sold (bp), after how many
 * seconds, net %]. `basis`: last over mark at the take-profit, bp, in the direction of the trade. */
export function scalpReplay(signals,{cost=SCALP_COST,maxGap=600}={}){
 const out=[],wait=signals.flatMap((s,i)=>SCALP_LADDERS.map((l,k)=>({s,i,l,k}))).sort((a,b)=>a.s.at-b.s.at||a.i-b.i||a.k-b.k),live=[];let next=0,pt=null;
 const levels=p=>{const full=p.n>=p.l.steps.length;p.tp=ladderTpPrice({direction:p.s.d>0?'LONG':'SHORT',avg:p.avg,takerRate:TK,tpNetPct:.8,reservePct:RES});p.line=(full?.6:.75)/p.s.lev;p.level=full?null:p.lf*(1-p.s.d*p.sp/100);p.dead=Math.min(p.t0+HOLD,full?p.la+FULL:Infinity)};
 const row=(p,why,t,net)=>out.push([p.i,p.k,why,p.n,r(p.used,100),p.take?r(p.take.t-p.t0,1):null,r(t-p.t0,1),r(net,1000),p.take?r(p.take.basis,10):null,p.take?p.take.runners.map(q=>q.end??[null,null,null]):null]);
 const open=(x,t,mark,last)=>{
  const {s,l}=x,c=l.paper?0:cost.entry,px=last*(1+s.d*c),u=100/l.steps.reduce((a,b)=>a+b,0),q=l.steps[0]*u*s.lev/px,B=Math.floor(t/BAR);
  const p={...x,u,q,avg:px,lf:px,la:t,t0:t,n:1,used:l.steps[0]*u,fee:px*q*cost.taker,real:0,take:null,bar:B,o:last,h:last,w:last,
   sp:ladderSpacing({atrPct:s.atr,leverage:s.lev,finalLineRoePct:75,minPct:l.gap,atrMult:1.1}).spacingPct};
  levels(p);live.push(p);
 };
 /** The rest of it (or all) sold: net in % of the ladder's money. */
 const sold=(p,q,px,fee)=>p.real+p.s.d*(px-p.avg)*q-p.fee-px*q*fee;
 const runner=(p,q,k,t,mark,last)=>{
  const [kind,back]=SCALP_RUNNERS[k],d=p.s.d,both=kind==='both',up=both?(d>0?Math.max(mark,last):Math.min(mark,last)):kind==='mark'?mark:last,down=both?(d>0?Math.min(mark,last):Math.max(mark,last)):up;
  if(q.peak===null||d*(up-q.peak)>0)q.peak=up;
  const trail=q.peak*(1-d*back/100),stop=d>0?Math.max(p.take.be,trail):Math.min(p.take.be,trail);
  if(d*(down-stop)>0&&t<p.take.t+REST&&t<p.dead)return;
  const px=p.l.paper?mark:last*(1-d*cost.exit);q.end=[r(1e4*d*(px/p.tp-1),10),r(t-p.take.t,1),r(sold(p,p.q,px,cost.taker),1000)];p.take.left--;
 };
 const sell=(p,t,mark,last)=>{for(const [k,q] of p.take.runners.entries())if(!q.end&&(!p.l.paper||k===1))runner(p,q,k,t,mark,last);if(p.take.left)return false;row(p,'TAKE',t,null);return true};
 const step=(p,t,mark,last)=>{
  const {s,l}=p,d=s.d,B=Math.floor(t/BAR);
  if(B!==p.bar){p.bar=B;p.o=p.h=p.w=last}else{if(last>p.h)p.h=last;if(last<p.w)p.w=last}
  if(Math.floor(t/FUND)!==Math.floor(p.last/FUND))p.fee+=cost.funding*p.q*last;
  if(p.take)return sell(p,t,mark,last);
  if(d*(mark/p.avg-1)<=-p.line){row(p,'STOP',t,sold(p,p.q,l.paper?mark:last*(1-d*cost.stop),cost.taker));return true}
  if(t>=p.dead){row(p,'TIME',t,sold(p,p.q,l.paper?mark:last*(1-d*cost.exit),cost.taker));return true}
  if(d*((l.paper?mark:last)-p.tp)>=0){
   const q=p.q*.2;p.real+=d*(p.tp-p.avg)*q;p.fee+=p.tp*q*(l.paper?cost.taker:cost.maker);p.q-=q;
   p.take={t,basis:1e4*d*(last/mark-1),be:p.avg*(1+d*(2*TK+RES)),left:l.paper?1:SCALP_RUNNERS.length,runners:SCALP_RUNNERS.map(()=>({peak:null,end:null}))};
   return sell(p,t,mark,last);
  }
  while(p.level!==null&&d*(mark-p.level)<=0){
   if(p.n+1>=3&&shouldDelayLadderAdd({direction:d>0?'LONG':'SHORT',filled:p.n,bar:{o:p.o,h:p.h,l:p.w,c:last},minStep:3}).delay)break;
   const px=l.paper?mark:last*(1+d*cost.add),m=l.steps[p.n]*p.u,q=m*s.lev/px;p.avg=(p.avg*p.q+px*q)/(p.q+q);p.q+=q;p.used+=m;p.fee+=px*q*cost.taker;p.lf=px;p.la=t;p.n++;levels(p);
  }
  return false;
 };
 const cut=(why,t)=>{while(live.length)row(live.pop(),why,t,null)};
 return {done(){cut('CUT',pt??0);while(next<wait.length){const x=wait[next++];out.push([x.i,x.k,'NO_PRICE',0,0,null,0,null,null,null])}return out.sort((a,b)=>a[0]-b[0]||a[1]-b[1])},feed(t,index,mark,last){
  if(!(mark>0)||!(last>0)||!(t>0)||pt!==null&&t<=pt)return;
  if(pt!==null&&t-pt>maxGap)cut('GAP',pt);
  for(let i=live.length-1;i>=0;i--){const p=live[i],end=step(p,t,mark,last);p.last=t;if(end)live.splice(i,1)}
  // An entry needs a price within a minute of its time. The paper book is there at the opening of the bar.
  for(let j=next;j<wait.length&&wait[j].s.at<=t;j++){const x=wait[j];if(x.in)continue;const late=t-x.s.at-(x.l.paper?0:cost.delay);if(late<0)continue;x.in=true;if(late>60)out.push([x.i,x.k,'NO_PRICE',0,0,null,0,null,null,null]);else{open(x,t,mark,last);live.at(-1).last=t}}
  while(next<wait.length&&wait[next].in)next++;
  pt=t;
 }};
}
const failure=code=>Object.assign(Error(code),{code}),GONE=/^ARCHIVE_(HTTP_40[034]|EMPTY)$/;
/** One coin and month: {contract, month, drawn, rows, passed, signals: how many, trades}. */
export async function scalpMonth(item,{bytes=archiveBytes,replay=scalpReplay,...o}={}){
 const book=replay(item.signals),rows=markRows(book.feed);
 for await(const b of bytes(archiveUrl(item.contract,'mark_prices',item.month),o))rows.push(b);
 rows.end();if(!rows.stats.rows)throw failure('ARCHIVE_EMPTY');
 const got=book.done();return {contract:item.contract,month:item.month,drawn:item.drawn,...rows.stats,signals:item.signals.length,...(Array.isArray(got)?{trades:got}:got)};
}
const tag=t=>new Date(t).toISOString().slice(0,7);
export const SCALP_MONTHS=Object.freeze([...new Set(scalpItems().map(x=>tag(x.month)))]);
export const SCALP_OUTPUTS=Object.freeze(Object.fromEntries([['scalp-gate/scalp-study/info.json','info.json'],...SCALP_MONTHS.map(m=>[`scalp-gate/scalp-study/trades-${m}.jsonl`,`trades-${m}.jsonl`])]));
/** version, month, facts: the study that these files are read for, this one or fill_study.mjs. */
export async function runScalpStudy({dir,items=scalpItems(),version=SCALP_STUDY_VERSION,month=scalpMonth,facts={ladders:SCALP_LADDERS,runners:SCALP_RUNNERS,cost:SCALP_COST,columns:SCALP_COLUMNS},workers=2,gapMs=700,onProgress=()=>{},sleep=ms=>new Promise(f=>setTimeout(f,ms)),now=Date.now,...o}){
 const store=path.join(dir,'items-v'+version);fs.mkdirSync(store,{recursive:true});let done=0,next=0;
 const name=x=>path.join(store,x.contract+'-'+tag(x.month)+'.json'),left=new Map(),months=[...new Set(items.map(x=>tag(x.month)))];for(const x of items)left.set(tag(x.month),(left.get(tag(x.month))??0)+1);
 // A month is written as soon as all of it is known, the newest first.
 const write=m=>save(path.join(dir,`trades-${m}.jsonl`),items.filter(x=>tag(x.month)===m).map(x=>read(name(x))).filter(g=>g&&!g.missing).map(g=>JSON.stringify(g)).join('\n')+'\n');
 const one=async x=>{
  if(!fs.existsSync(name(x))){
   const wait=next-now();next=Math.max(next,now())+gapMs;if(wait>0)await sleep(wait);
   let got;try{got=await month(x,o)}catch(e){if(!GONE.test(e?.code))throw e;got={contract:x.contract,month:x.month,missing:e.code}}
   save(name(x),JSON.stringify(got));
  }
  const m=tag(x.month);onProgress({done:++done,total:items.length,contract:x.contract,month:m});left.set(m,left.get(m)-1);if(!left.get(m))write(m);
 };
 const pass=async(list,fail)=>{let i=0;await Promise.all(Array.from({length:workers},async()=>{while(i<list.length){const x=list[i++];try{await one(x)}catch(e){fail(x,e)}}}))};
 const again=[],failed=[];await pass(items,x=>again.push(x));
 if(again.length){await sleep(60_000);await pass(again,(x,e)=>failed.push([x.contract,x.month,String(e?.code||e?.message).slice(0,60)]))}
 if(failed.length>items.length*.03)throw Error(`MONTHS_NOT_READ ${failed.length} ${failed[0][2]}`);
 const missing=[];let trades=0;for(const x of items){const g=read(name(x));if(!g)continue;if(g.missing)missing.push([g.contract,g.month,g.missing]);else trades+=g.trades.length}
 if(missing.length>items.length*.5)throw Error(`MONTHS_MISSING ${missing.length} ${missing[0][2]}`);
 for(const m of months)write(m);
 save(path.join(dir,'info.json'),JSON.stringify({version,generatedAt:now(),...facts,items:items.length,trades,missing,failed}));
 return {ok:true,items:items.length,trades,missing:missing.length,failed:failed.length,finishedAt:now()};
}
