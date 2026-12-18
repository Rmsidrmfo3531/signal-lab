// Daily results of the BingX real account for the 실계좌 page calendar (user 2026-11-18 "진입 실패 건 옆 부분 빈칸에
// 캘린더 느낌으로 내가 하루에 번 돈의 기록"): copy and manual trades together, the exchange's own income history
// (realized PnL + trading fees + funding, transfers excluded; exchange_pnl.mjs), per KST day. Read-only GETs.
//
// Read in the background at most every 5 minutes; the page only ever gets the cached value (status()), so a slow or
// failing read never holds up a request. A failed read keeps the last good days and reports the error with them.
// The first read (and one every hour) covers the calendar's accounting window; the ones in between re-read
// only from yesterday (KST) and replace those days.
//
// A close on the real account (user 2026-12-08: a scalp close at 22:09 still showed the old "오늘 실현" at 22:11-22:13)
// asks for extra recent re-reads (afterClose): one at once, then at +15 s, +45 s and +2 min, because the venue's
// income history can lag the fill by seconds to tens of seconds. Requests close together are merged (a read already
// due within mergeMs covers a new one, one read at a time, at least minGapMs apart), so a burst of closes never turns
// into a burst of income reads. Until today's value changes after a close (or settleMs passes) status() reports
// settling: true, so a summary can say the figure may not include it yet. The value itself is always the income's.
import {incomeRows,summarizeIncome} from './exchange_pnl.mjs';

const DAY=86400000,KST=9*3600000,EVERY=5*60000,FULL_EVERY=60*60000,RETAIN_DAYS=85;
const PNL_TYPES=new Set(['REALIZED_PNL','TRADING_FEE','FUNDING_FEE']);
export const PNL_CALENDAR_RESET_AT=Date.parse('2026-11-19T11:43:24+09:00');
const kstDay=t=>new Date(t+KST).toISOString().slice(0,10);
/** KST midnight (epoch ms) of the day containing t. */
export const kstMidnight=t=>Math.floor((t+KST)/DAY)*DAY-KST;
/** First retained date, with the exact reset time if the reset is still in range. */
export function dailySince(now,resetAt){
 const kst=new Date(now+KST),previousMonth=Date.UTC(kst.getUTCFullYear(),kst.getUTCMonth()-1,1)-KST;
 return Math.max(Number.isFinite(resetAt)?resetAt:previousMonth,kstMidnight(now)-(RETAIN_DAYS-1)*DAY);
}
// Only short codes leave this module (a venue message could carry anything).
const safeError=e=>{const s=String(e||'ERROR');return /^[A-Z0-9_]{1,40}$/.test(s)?s:'READ_FAILED'};

/** One cache per account. The calendar uses only fund flow; account balance is used by the return report. */
export const CLOSE_REREAD_OFFSETS_MS=Object.freeze([0,15000,45000,120000]);
export function createDailyPnl({client,resetAt=null,read=null,now=()=>Date.now(),every=EVERY,fullEvery=FULL_EVERY,log=()=>{},
 closeOffsets=CLOSE_REREAD_OFFSETS_MS,mergeMs=5000,minGapMs=5000,settleMs=150000,maxDue=12,
 setTimer=(fn,ms)=>{const t=setTimeout(fn,ms);t.unref?.();return t},clearTimer=t=>clearTimeout(t)}={}){
 const doRead=read||(async(since,now)=>{
  if(typeof client?.income!=='function')return {error:'NO_CLIENT'};
  const rows=await incomeRows(client,{since,now});
  const trading=rows.filter(x=>Number(x.time)>=since&&Number(x.time)<=now&&PNL_TYPES.has(x.incomeType));
  const summary=summarizeIncome(trading,null,{since,now});
  return {
   byDay:summary.byDay,
   costs:{
    realizedPnlUSD:summary.realizedPnlUSD,
    feesUSD:summary.feesUSD,
    fundingUSD:summary.fundingUSD,
    tradingNetUSD:summary.tradingNetUSD,
    closes:summary.closes,
    bySymbol:summary.bySymbol,
   },
  };
 });
 let resetCutoff=resetAt!=null&&Number.isFinite(Number(resetAt))?Number(resetAt):null;
 let byDay={},costs=null,costsAt=null,at=null,from=null,error=null,errorAt=null,lastFull=0,busy=null,timer=null;
 // Re-reads after a close: due times (epoch ms), one timer for the earliest, a follow-up flag for a read in flight.
 let due=[],dueTimer=null,again=false,lastStart=-Infinity,settling=null;
 async function readDays(start,end){
  let result;
  try{result=await doRead(start,end)}catch(e){return {error:safeError(e?.code||e?.message)}}
  if(!result?.byDay||typeof result.byDay!=='object'||Array.isArray(result.byDay)||result.error)return {error:safeError(result?.error)};
  const days={},first=kstDay(start),last=kstDay(end);
  for(const [d,v] of Object.entries(result.byDay))if(d>=first&&d<=last&&(typeof v==='number'||typeof v==='string'&&v.trim()!=='')&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Number(v)))days[d]=Math.round(Number(v)*1e4)/1e4;
  return {days,costs:result.costs&&typeof result.costs==='object'?result.costs:null};
 }
 function replaceRecent(start,days){
  const cut=kstDay(start),keep={};
  for(const [day,value] of Object.entries(byDay))if(day<cut)keep[day]=value;
  byDay={...keep,...days};
 }
 function refresh(){
  if(busy)return busy;
  busy=(async()=>{
   const t=now();lastStart=t;
   const full=at===null||t-lastFull>=fullEvery||from===null;
   const fullStart=dailySince(t,resetCutoff),recentStart=Math.max(fullStart,kstMidnight(t)-DAY);
   if(fullStart>t)return;
   const start=full?fullStart:Math.max(from,recentStart);
   const result=await readDays(start,t);
   if(result.error){
    if(full&&recentStart>start&&result.error!=='NO_CLIENT'){
     // Keep the last good history, and recover the current and previous KST day independently.
     const recent=await readDays(recentStart,t);
     if(recent.days){
      replaceRecent(recentStart,recent.days);
      from=from??recentStart;at=t;
     }
    }
    error=result.error;errorAt=t;log('[DAILY_PNL]',error);return;
   }
   if(full){
    byDay=result.days;from=start;lastFull=t;
    if(result.costs){costs=result.costs;costsAt=t}
   }else replaceRecent(start,result.days);
   at=t;error=null;errorAt=null;
   // Today's value moved since the close was seen (a read started after it): the close is in the income now.
   if(settling&&t>=settling.at&&byDay[settling.day]!==settling.base)settling=null;
  })().finally(()=>{busy=null;if(again){again=false;kick()}});
  return busy;
 }
 // One read now, or one follow-up after the read in flight (it may have started before the close); never closer
 // than minGapMs to the previous read's start.
 function kick(){
  if(busy){again=true;return}
  const wait=lastStart+minGapMs-now();
  if(wait>0){addDue(now()+wait);return}
  refresh().catch(()=>{});
 }
 function arm(){
  if(dueTimer!==null){clearTimer(dueTimer);dueTimer=null}
  if(!due.length)return;
  dueTimer=setTimer(()=>{
   dueTimer=null;const t=now();
   if(due.some(d=>d<=t)){due=due.filter(d=>d>t);kick()}
   arm();
  },Math.max(0,due[0]-now()));
 }
 function addDue(t){
  if(due.some(d=>Math.abs(d-t)<mergeMs))return false;
  if(due.length>=maxDue)return false;
  due=[...due,t].sort((a,b)=>a-b);arm();return true;
 }
 /** A position on the account was closed or reduced at about `when`: re-read the recent income at once and a few
  * more times while the venue settles it. Merged with re-reads already due; never throws. Returns the due times. */
 function afterClose(when=now()){
  const t=now(),seen=Number.isFinite(when)&&when>0?Math.min(when,t):t,day=kstDay(seen);
  if(!settling||settling.day!==day)settling={at:seen,day,base:byDay[day]};
  else settling.at=Math.max(settling.at,seen);
  for(const off of closeOffsets){
   if(off<=0){if(!due.some(d=>d<=t+mergeMs))kick();continue}
   addDue(t+off);
  }
  return [...due];
 }
 function setResetAt(ts){
  resetCutoff=Number.isFinite(Number(ts))&&Number(ts)>0?Number(ts):null;
  byDay={};costs=null;costsAt=null;at=null;from=null;error=null;errorAt=null;lastFull=0;settling=null;
  kick();
  return resetCutoff;
 }
 return {
  refresh,
  afterClose,
  setResetAt,
  /** {at, since, byDay, error, errorAt}: the last good days (at = when they were read) and the last error, if any.
   * settling (only while true): a close was seen and today's value has not changed since (at most settleMs). */
  status:()=>{
   const t=now(),start=dailySince(t,resetCutoff),first=kstDay(start),last=kstDay(t);
   if(settling&&(t-settling.at>settleMs||settling.day!==last))settling=null;
   return {at,since:from===null?null:Math.max(from,start),byDay:Object.fromEntries(Object.entries(byDay).filter(([day])=>day>=first&&day<=last)),
    error,errorAt,...(Number.isFinite(resetCutoff)?{resetAt:resetCutoff,availableSince:start}:{}),...(settling?{settling:true}:{})};
  },
  /** Exchange-level realized PnL, trading fees, funding, and per-symbol totals from the last full income read. */
  costSummary:()=>costs?{...costs,bySymbol:Array.isArray(costs.bySymbol)?costs.bySymbol.map(x=>({...x})):[],at:costsAt,since:from}:null,
  start(){if(timer)return;const tick=()=>{refresh().catch(()=>{})};tick();timer=setInterval(tick,every);timer.unref?.()},
  stop(){clearInterval(timer);timer=null;if(dueTimer!==null)clearTimer(dueTimer);dueTimer=null;due=[];again=false},
 };
}

/** Watches the real account's position snapshots ({venuePositions, venuePositionsAt}; copy, scalp and manual rows
 * alike) and calls onClose(at) once per newer snapshot in which a lane (symbol + direction) present in the previous one
 * is gone or smaller. Read only: it never touches a ledger or an order. The first snapshot, a snapshot not newer than
 * the last one (a cached list, a failed read) and a missing list are only remembered or ignored. Never throws. */
export function createPositionCloseWatcher({onClose=()=>{}}={}){
 let last=null,lastAt=0;
 const lanes=rows=>{
  const m=new Map();
  for(const r of rows){
   const size=Number(r?.size);
   if(!r?.venueSymbol||!r?.direction||!(size>0))continue;
   const k=`${r.venueSymbol}|${r.direction}`;m.set(k,(m.get(k)||0)+size);
  }
  return m;
 };
 return {
  observe(snap){
   try{
    const rows=Array.isArray(snap?.venuePositions)?snap.venuePositions:null,at=Number(snap?.venuePositionsAt);
    if(!rows||!(at>0)||at<=lastAt)return false;
    const now=lanes(rows),prior=last;last=now;lastAt=at;
    if(!prior)return false;
    let reduced=false;
    for(const [k,size] of prior){const s=now.get(k)||0;if(size-s>Math.max(1e-12,size*1e-9)){reduced=true;break}}
    if(reduced)try{onClose(at)}catch{}
    return reduced;
   }catch{return false}
  },
 };
}
