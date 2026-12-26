// 급락 그물 (Sung 2026-12-22 "그럼 이건 실계좌에 추가해보고 표시를 단타 급변이 아닌 다른 걸로 표시해줘"): the pure rules of the
// strategy the studies call S1L (signal-lab-reports slow-study/eval_gate_s1l_n2s_neon.mjs, evalS1L). It has nothing to do with
// the scalp: no score, no 5m signal, no averaging in, no stop.
//
// At every 4H open (UTC 0/4/8/12/16/20) each coin of the month's list gets six resting limit orders around that open:
// LONG at open - 4/5/6 x ATR, SHORT at open + 5/6/8 x ATR. Whatever filled is closed at the next 4H open, the rest is
// cancelled and laid again. One order = 1/300 of the account at size 1. No network, no order and no file in this module.
export const NET_BAR=14_400_000,DAY=86_400_000;
/** topN: the coins the month's list holds and the paper ledger follows (40 in the study, 100, and 300 since Sung 2026-12-22 20:07
 * "거래대금 상위는 40개보단 많이 늘리고 … 그 중에서 가능성이 높은 것들 위주로, 증거금을 적은 종목만큼 크게"); its first 40 (studyN) are
 * still counted on their own. live: what the real account takes of it (netPicks; research/net_wide.md). */
export const NET_RULES=Object.freeze({topN:300,studyN:40,rankDays:30,historyDays:90,atrBars:42,atrMinBars:34,
 live:Object.freeze({longN:300,shortN:40,minAtr:.04,maxUp:.10,seats:70,fills:15,shortSize:1/3,longOnlyDefault:true}),
 long:Object.freeze([4,5,6]),short:Object.freeze([5,6,8]),slots:300});
/** The two fill assumptions of the study: the order fills once price goes `through` past it. */
export const NET_COSTS=Object.freeze({BASE:Object.freeze({through:.001,entry:.0002,exit:.002}),HARSH:Object.freeze({through:.01,entry:.0002,exit:.01})});
/** Coins the study left out by name (stablecoins, stock and index tickers without a contract type). */
export const NET_EXCLUDED=Object.freeze(new Set(['BUSD','CVX','DIA','FDUSD','FRAX','GSTOCKBSC','ORCLX','SNAP','TRYB','USD1','USTC','UST','VIX','XAUG','USDC','DAI','TUSD','USDE','PYUSD'].map(x=>x+'USDT')));

export const netBarOf=t=>Math.floor(t/NET_BAR)*NET_BAR;
export const netMonthStart=t=>{const d=new Date(t);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1)};
export const netMonthKey=t=>new Date(t).toISOString().slice(0,7);

// Rows: [openTime,open,high,low,close,baseVolume,closeTime,quoteVolume], oldest first (GateMarketData.klines).
/** Index where the last unbroken history starts: a gap of a day or an open 3x away from the last close is a new coin. */
export function netSegmentStart(rows){
 let from=0;
 for(let i=1;i<rows.length;i++){
  const p=rows[i-1],r=rows[i];
  if(r[0]-p[0]>=DAY||r[1]>p[4]*3||r[1]<p[4]/3)from=i;
 }
 return from;
}
/** The rank value of one coin for the month that starts at `start`: mean daily USD turnover of the 30 days before, or
 * null when it has under 90 days of unbroken history or no turnover. Bars from `start` on are never read. */
export function netRankValue(rows,start){
 const past=rows.filter(r=>r[0]<start);
 const seg=past.slice(netSegmentStart(past));
 if(!seg.length||seg[0][0]>start-NET_RULES.historyDays*DAY)return null;
 const from=start-NET_RULES.rankDays*DAY;
 let sum=0;
 for(const r of seg)if(r[0]>=from&&Number.isFinite(r[7]))sum+=r[7];
 return sum>0?sum/NET_RULES.rankDays:null;
}
/** entries [{symbol,value}] -> the month's symbols, largest turnover first. */
export function netRank(entries,topN=NET_RULES.topN){
 return entries.filter(x=>x.value>0).sort((a,b)=>b.value-a.value||(a.symbol<b.symbol?-1:1)).slice(0,topN);
}
/** ATR at the open of bar `t`: mean true range of the 42 bars before it, at least 34 present. The gap to the previous
 * close counts only when that bar is the one right before. The bar `t` itself is never read. */
export function netAtr(rows,t){
 const past=rows.filter(r=>r[0]<t);
 const seg=past.slice(netSegmentStart(past)),from=t-NET_RULES.atrBars*NET_BAR;
 let sum=0,n=0;
 for(let i=0;i<seg.length;i++){
  const [at,,h,l]=seg[i];
  if(at<from)continue;
  const p=i>0&&seg[i-1][0]===at-NET_BAR?seg[i-1][4]:null;
  sum+=p===null?h-l:Math.max(h-l,Math.abs(h-p),Math.abs(l-p));n++;
 }
 const atr=n>=NET_RULES.atrMinBars?sum/n:0;
 return atr>0&&Number.isFinite(atr)?atr:null;
}
/** The six order prices of one coin. A LONG price at or below zero does not exist. */
export function netLevels(open,atr){
 if(!(open>0&&atr>0))return [];
 return [...NET_RULES.long.map(m=>({key:'L'+m,side:1,mult:m,price:open-m*atr})),
  ...NET_RULES.short.map(m=>({key:'S'+m,side:-1,mult:m,price:open+m*atr}))].filter(x=>x.price>0);
}
/** The orders of one coin at the open of bar t: {open,atr,levels} or {skip}. since: the month start — a break in the
 * history after it takes the coin off the list for the rest of the month, as in the study. */
export function netCoinPlan(rows,t,{since=null}={}){
 const cur=rows.find(r=>r[0]===t);
 if(!cur)return {skip:'NO_BAR'};
 const seen=rows.filter(r=>r[0]<=t);
 if(since!==null&&seen.length&&seen[netSegmentStart(seen)][0]>since&&netSegmentStart(seen)>0)return {skip:'HISTORY_BREAK'};
 const atr=netAtr(rows,t);
 if(!atr)return {skip:'NO_ATR'};
 // How far the coin has come in the 24 hours before this open (six bars, no gap); null when that is not known.
 const day=rows.find(r=>r[0]===t-6*NET_BAR);
 return {open:cur[1],atr,up:day&&day[1]>0?cur[1]/day[1]-1:null,levels:netLevels(cur[1],atr)};
}
/** Result of one order under one cost assumption, or null when it did not fill. adverse: the bar's low (LONG) or high
 * (SHORT). exit: the next open. funding: the rate applied at the exit time (a LONG pays a positive rate). */
export function netFill({side,price,adverse,exit,notional,funding=0},cost){
 const hit=side>0?adverse<=price*(1-cost.through):adverse>=price*(1+cost.through);
 if(!hit)return null;
 const qty=notional/price;
 return side*(exit-price)*qty-notional*cost.entry-qty*exit*cost.exit-side*qty*exit*funding;
}
/** Contracts of one order: the nearest whole step, never more than 25 % above the wanted notional; 0 when the venue's
 * minimum does not fit. */
export function netContracts({notional,price,multiplier,step=1,min=1}){
 const one=price*multiplier*step;
 if(!(one>0&&notional>0))return 0;
 let k=Math.round(notional/one);
 if(k*one>notional*1.25)k=Math.floor(notional/one);
 const size=+(k*step).toPrecision(12);
 return size>=min&&size>0?size:0;
}
/** What the real account takes of a round: symbol -> the sides it lays (1 LONG, -1 SHORT), the liveliest coins first, `seats` sides
 * at most. LONG: a coin that usually moves enough and has not just run up (a crash after a run does not come back). SHORT: only
 * the largest coins (small ones have gone up three to eight times within one bar). Anything unknown is left out. */
export function netPicks(coins,{longOnly=false}={}){
 const R=NET_RULES.live,seats=[],known=v=>typeof v==='number'&&Number.isFinite(v);
 coins.forEach((c,i)=>{
  if(!c.levels?.length||!(c.open>0&&c.atr>0))return;
  const rank=c.rank??i+1,move=c.atr/c.open;
  if(!(move>=R.minAtr))return;
  if(rank<=R.longN&&known(c.up)&&c.up<=R.maxUp)seats.push({symbol:c.symbol,side:1,move});
  if(!longOnly&&rank<=R.shortN)seats.push({symbol:c.symbol,side:-1,move});
 });
 const out=new Map();
 for(const x of seats.sort((a,b)=>b.move-a.move).slice(0,R.seats))out.set(x.symbol,[...(out.get(x.symbol)??[]),x.side]);
 return out;
}
/** The size of one order against a LONG's. */
export const netSizeOf=side=>side<0?NET_RULES.live.shortSize:1;
/** What the picked orders of the paper ledger would have made on the real account, at size 1: of each bar only the first
 * `fills` whole orders, the nearest to the open first (they fill first in a crash; the rest is cancelled then). */
export function netCapped(trades,{longOnly=false}={}){
 const bars=new Map(),out=[];
 for(const x of trades)if(!longOnly||x.side>0)bars.set(x.bar,[...(bars.get(x.bar)??[]),x]);
 for(const list of bars.values()){
  let used=0;
  for(const x of list.sort((a,b)=>Math.abs(a.price/a.open-1)-Math.abs(b.price/b.open-1))){
   if(used>=NET_RULES.live.fills-1e-9)break;
   const k=netSizeOf(x.side);used+=k;out.push({...x,net:x.net*k,harsh:x.harsh===null||x.harsh===undefined?null:x.harsh*k});
  }
 }
 return out;
}
