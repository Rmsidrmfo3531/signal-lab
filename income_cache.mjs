// The BingX real account's income rows (REALIZED_PNL, TRADING_FEE, FUNDING_FEE) since a fixed start, kept in memory for
// the fee-inclusive period card and the reconciliation of trades no ledger recorded (user 2026-11-30, pnl_attribution.mjs).
// Read-only GET income through exchange_pnl.mjs incomeRows. The first read and one every hour cover the whole range; the
// ones in between re-read only the last 2 hours and merge. A failed read keeps the last good rows with the error.
import {incomeRows} from './exchange_pnl.mjs';
import {PNL_TYPES} from './pnl_attribution.mjs';

const keyOf=x=>[x.tranId??x.tradeId??'',x.incomeType,x.symbol,x.time,x.income].join('|');
const safeError=e=>{const s=String(e||'ERROR');return /^[A-Z0-9_]{1,40}$/.test(s)?s:'READ_FAILED'};

export function createIncomeCache({client,since,now=()=>Date.now(),every=5*60000,fullEvery=60*60000,overlapMs=2*3600000,log=()=>{}}={}){
 let rows=new Map(),at=null,lastFull=0,error=null,busy=null,timer=null;
 const refresh=()=>{
  if(busy)return busy;
  busy=(async()=>{
   if(typeof client?.income!=='function'||!Number.isFinite(since)){error='NO_CLIENT';return}
   const t=now(),full=at===null||t-lastFull>=fullEvery,start=full?since:Math.max(since,at-overlapMs);
   let list;
   try{list=await incomeRows(client,{since:start,now:t})}catch(e){error=safeError(e?.code||e?.message);log('[INCOME_CACHE]',error);return}
   const fresh=new Map();
   for(const x of list)if(PNL_TYPES.has(String(x.incomeType)))fresh.set(keyOf(x),{symbol:x.symbol,incomeType:x.incomeType,income:x.income,time:Number(x.time),
    ...(x.tranId!=null?{tranId:x.tranId}:{}),...(x.tradeId!=null?{tradeId:x.tradeId}:{})});
   if(full){rows=fresh;lastFull=t}
   else{for(const [k,v] of rows)if(v.time>=start)rows.delete(k);for(const [k,v] of fresh)rows.set(k,v)}
   at=t;error=null;
  })().finally(()=>{busy=null});
  return busy;
 };
 return {
  refresh,
  rows:()=>[...rows.values()].sort((a,b)=>a.time-b.time),
  status:()=>({at,since,error,rows:rows.size}),
  start(){if(timer)return;const tick=()=>{refresh().catch(()=>{})};tick();timer=setInterval(tick,every);timer.unref?.()},
  stop(){clearInterval(timer);timer=null},
 };
}
