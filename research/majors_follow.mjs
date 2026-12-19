// BTC-led alt follow backtest (btc_follow.mjs): each alt walked alone (research/majors_strategies runStrategy), then the trades
// taken in entry order under a positions-at-once cap, and the taken trades re-marked day by day on their 5m candles.
import {runStrategy,kstDayIdx,metrics} from './majors_strategies.mjs';
import {makeFollowDecide} from '../btc_follow.mjs';

const lowerBound=(rows,t)=>{let lo=0,hi=rows.length;while(lo<hi){const m=(lo+hi)>>1;if(rows[m][0]<t)lo=m+1;else hi=m}return lo};

/** Candidate trades of every alt (one position per alt), unsorted. */
export function followCandidates({store,alts,params,fromMs,toMs,C,notionalMult=1}){
 const out=[];
 for(const s of alts){
  const d=store[s];if(!d?.['1h']?.length||!d['5m']?.length)continue;
  const r=runStrategy({symbol:s,m5:d['5m'],dec:d['1h'],interval:'1h',decide:makeFollowDecide(d['1h'],store.BTCUSDT['1h'],params),funding:d.funding||[],fromMs,toMs,capitalUSD:C,notionalMult});
  out.push(...r.trades);
 }
 return out;
}
/** The trades taken in entry order with at most maxOpen open at once (and maxSide on one side). */
export function takeTrades(trades,{maxOpen=3,maxSide=maxOpen}={}){
 const sorted=[...trades].sort((a,b)=>a.entryAt-b.entryAt||(a.symbol<b.symbol?-1:1)),open=[],taken=[];let peak=0;
 for(const t of sorted){
  for(let i=open.length-1;i>=0;i--)if(open[i].exitAt<=t.entryAt)open.splice(i,1);
  if(open.some(x=>x.symbol===t.symbol))continue;
  if(open.length>=maxOpen||open.filter(x=>x.side===t.side).length>=maxSide)continue;
  open.push(t);taken.push(t);peak=Math.max(peak,open.length);
 }
 return {taken,peakOpen:peak};
}
/** Day rows [kstDay, change, low, high] of the taken trades (unrealized marked on 5m closes / extremes, summed over trades:
 * the lows of different trades are added as if they came at the same moment, so the intraday figures lean pessimistic). */
export function tradeDays(trades,store,{sideRate}){
 const by=new Map();
 for(const t of trades){
  const m5=store[t.symbol]['5m'],qty=t.qty??(t.notional/t.entry);
  let i=lowerBound(m5,t.entryAt),prevEnd=0,day=null,lo=0,hi=0,end=0;
  const fee0=t.fees/2; // the entry fill's cost (both fills cost the same notional within rounding)
  const push=()=>{if(day===null)return;const x=by.get(day)||[day,0,0,0];x[1]+=end-prevEnd;x[2]+=Math.min(0,lo-prevEnd);x[3]+=Math.max(0,hi-prevEnd);by.set(day,x);prevEnd=end};
  for(;i<m5.length&&m5[i][0]<t.exitAt;i++){
   const d=kstDayIdx(m5[i][0]);if(d!==day){push();day=d;lo=hi=prevEnd}
   const [, ,h,l,c]=m5[i],u=p=>t.side*(p-t.entry)*qty-fee0;
   end=u(c);lo=Math.min(lo,u(t.side>0?l:h));hi=Math.max(hi,u(t.side>0?h:l));
  }
  const d=kstDayIdx(t.exitAt);if(d!==day){push();day=d;lo=hi=prevEnd}
  end=t.net;lo=Math.min(lo,end);hi=Math.max(hi,end);push();
 }
 return [...by.values()].sort((a,b)=>a[0]-b[0]);
}
/** Pearson correlation of two day-row series' changes over the days either has (missing = 0). */
export function dayCorr(a,b,fromIdx,toIdx){
 const A=new Map(a.map(x=>[x[0],x[1]])),B=new Map(b.map(x=>[x[0],x[1]])),days=new Set([...A.keys(),...B.keys()]);
 const xs=[],ys=[];for(const d of days){if(d<fromIdx||d>=toIdx)continue;xs.push(A.get(d)||0);ys.push(B.get(d)||0)}
 const n=xs.length;if(n<10)return null;const mx=xs.reduce((s,x)=>s+x,0)/n,my=ys.reduce((s,y)=>s+y,0)/n;
 let sxy=0,sxx=0,syy=0;for(let i=0;i<n;i++){sxy+=(xs[i]-mx)*(ys[i]-my);sxx+=(xs[i]-mx)**2;syy+=(ys[i]-my)**2}
 return sxx>0&&syy>0?+(sxy/Math.sqrt(sxx*syy)).toFixed(3):null;
}
export const FOLLOW_GRID=Object.freeze((()=>{const out=[];
 for(const rallyPct of [1.5,2.5,4])for(const depth of [0.382,0.5])for(const exit of ['high','r2'])for(const minCorr of [0.6,0.8])
  out.push({id:`f:r${rallyPct}-d${depth}-${exit}-c${minCorr}`,params:{rallyPct,depth,exit,minCorr}});
 return out})());
export {metrics};
