// 알림 시각 (user 2026-12-06 16:43 KST "전부 알림이 늦게 와 … 4시 42분 00초에 갱신되어야하는데 거의 4시 42분 50초?"):
// - scheduleAligned: periodic jobs on the clock's minute / 5-minute grid plus a short offset after the candle closes,
//   instead of N ms after the server happened to start (on average 30 s off the minute).
// - TelegramPriorityQueue: one send lane per bot + chat, the existing ~1.05 s spacing kept, trade fills first.
// - BarLatencyLog: candle close -> alert sent, per path (WS cache / REST), for latest.json.
// Scheduling and delivery only: no trading decision is read or changed here.

const off=v=>['off','false','0','no'].includes(String(v??'').trim().toLowerCase());
/** ALIGNED_SCHEDULE=off: the periodic jobs go back to plain setInterval from start. */
export const alignedScheduleEnabled=(env=process.env)=>!off(env.ALIGNED_SCHEDULE);
/** TELEGRAM_PRIORITY=off: every message is sent as before (no lane, no priority). */
export const telegramPriorityEnabled=(env=process.env)=>!off(env.TELEGRAM_PRIORITY);

/** The first time strictly after `now` that is a multiple of periodMs plus offsetMs (epoch grid, so UTC minutes). */
export function nextAlignedAt(now,periodMs,offsetMs=0){
 const p=Math.max(1,Math.round(periodMs)),o=((Math.round(offsetMs)%p)+p)%p;
 return Math.floor((now-o)/p)*p+o+p;
}

/** Run fn at every periodMs grid point + offsetMs. Each run schedules the next from the clock (no drift).
 * enabled=false: a plain setInterval(fn, periodMs), as before. Returns {stop(), nextAt()}. */
export function scheduleAligned(fn,{periodMs,offsetMs=2000,enabled=true,now=()=>Date.now(),
 setTimer=(f,ms)=>{const t=setTimeout(f,ms);t.unref?.();return t},clearTimer=t=>clearTimeout(t),
 setRepeat=(f,ms)=>{const t=setInterval(f,ms);t.unref?.();return t},clearRepeat=t=>clearInterval(t)}={}){
 if(!enabled){const t=setRepeat(()=>{try{void fn()}catch{}},periodMs);return {stop:()=>clearRepeat(t),nextAt:()=>null,aligned:false}}
 const p=Math.max(1,Math.round(periodMs));
 let timer=null,stopped=false,at=nextAlignedAt(now(),periodMs,offsetMs),last=null;
 // A timer that fires before its wall-clock time (the system clock was set back after it was armed) would find the slot
 // it is running still ahead and run it again: the slot just run is never scheduled twice (review 2026-12-06).
 const arm=()=>{if(stopped)return;let next=nextAlignedAt(now(),periodMs,offsetMs);if(next===last)next+=p;at=next;timer=setTimer(run,Math.max(0,at-now()))};
 const run=()=>{if(stopped)return;last=at;const slot=at;arm();try{const r=fn(slot);if(r&&typeof r.catch==='function')r.catch(()=>{})}catch{}};
 timer=setTimer(run,Math.max(0,at-now()));
 return {stop:()=>{stopped=true;if(timer)clearTimer(timer)},nextAt:()=>at,aligned:true};
}

/** On the minute (user 2026-12-11 21:33 KST "1분마다 현재 포지션 현황 … 딱 1분 정각마다 보내줘야해 늦지 말고"): the read
 * (prepare) starts leadMs before each grid point and the send runs at the grid point itself, so a slow exchange read never
 * pushes the message past :00. A read still running at :00 is not waited for when cached() has one taken within staleMs;
 * otherwise it gets up to extraWaitMs more, and with nothing usable the slot is skipped (no message with old figures).
 * prepare() -> value | null; cached() -> {value, at} | null; send(value, {at, source}) with source FRESH / CACHED / LATE. */
export async function runOnTheMinute({prepare,cached=()=>null,send,at,now=()=>Date.now(),
 sleep=ms=>new Promise(r=>{const t=setTimeout(r,ms);t.unref?.()}),staleMs=30000,extraWaitMs=5000}){
 let done=false,value=null;
 const p=Promise.resolve().then(prepare).then(v=>{value=v??null},()=>{value=null}).finally(()=>{done=true});
 const wait=at-now();if(wait>0)await sleep(wait);
 if(done&&value!=null)return send(value,{at,source:'FRESH'});
 let c=null;try{c=cached()}catch{}
 if(c&&c.value!=null&&Number.isFinite(Number(c.at))&&at-Number(c.at)<=staleMs)return send(c.value,{at,source:'CACHED'});
 if(!done)await Promise.race([p,sleep(extraWaitMs)]);
 if(value!=null)return send(value,{at,source:'LATE'});
 return {sent:false,reason:'NO_SNAPSHOT'};
}

/** runOnTheMinute on every periodMs grid point: the read starts leadMs before it (scheduleAligned at periodMs - leadMs).
 * A late timer still serves its own minute (sent at once, from a fresh or ≤ staleMs read), never the next one. */
export function scheduleOnTheMinute({prepare,cached,send,periodMs=60000,leadMs=3000,enabled=true,now=()=>Date.now(),sleep,
 staleMs,extraWaitMs,...timers}){
 const p=Math.max(1,Math.round(periodMs)),lead=Math.min(Math.max(0,Math.round(leadMs)),p-1);
 return scheduleAligned(slot=>{
  // The minute this run is for comes from the slot it was armed for, not from the clock when the timer fires (Sung 2026-12-23
  // 12:15 KST "진작에 매매 끝났는데 알림이 오고"): a timer held up by a busy server more than leadMs used to take the NEXT
  // minute, read the positions then and send that ~55 s old list at the next :00, while the minute it was for got nothing.
  const at=Number.isFinite(slot)?slot+lead:nextAlignedAt(now(),p,0);
  return runOnTheMinute({prepare,cached,send,at,now,...(sleep?{sleep}:{}),...(staleMs!=null?{staleMs}:{}),...(extraWaitMs!=null?{extraWaitMs}:{})});
 },{periodMs:p,offsetMs:p-lead,enabled,now,...timers});
}

export const TELEGRAM_PRIORITY=Object.freeze({TRADE:0,NORMAL:1});

/** One lane per key (bot token + chat): at most one send per gapMs (the existing 1.05 s), the lowest priority number
 * first, first in first out within a priority. The send function's result (or error) is passed back unchanged. */
export class TelegramPriorityQueue{
 constructor({gapMs=1050,now=()=>Date.now(),sleep=ms=>new Promise(r=>{const t=setTimeout(r,ms);t.unref?.()}),maxQueue=500}={}){
  Object.assign(this,{gapMs,now,sleep,maxQueue});this.lanes=new Map();this.seq=0;
  this.stats={sent:0,dropped:0,byPriority:{},maxWaitMs:0,lastWaitMs:null};
 }
 enqueue(send,{key='default',priority=TELEGRAM_PRIORITY.NORMAL}={}){
  const lane=this.lanes.get(key)||{items:[],busy:false,lastAt:0};this.lanes.set(key,lane);
  return new Promise((resolve,reject)=>{
   const item={send,priority:Number.isFinite(priority)?priority:TELEGRAM_PRIORITY.NORMAL,seq:++this.seq,at:this.now(),resolve,reject};
   lane.items.push(item);
   if(lane.items.length>this.maxQueue){
    // Never a trade message: the newest lowest-priority item goes.
    let worst=-1;for(let i=0;i<lane.items.length;i++)if(lane.items[i].priority>TELEGRAM_PRIORITY.TRADE&&(worst<0||lane.items[i].priority>=lane.items[worst].priority))worst=i;
    if(worst>=0){const [d]=lane.items.splice(worst,1);this.stats.dropped++;d.reject(Object.assign(Error('TELEGRAM_QUEUE_FULL'),{code:'TELEGRAM_QUEUE_FULL'}))}
   }
   void this.#drain(lane);
  });
 }
 async #drain(lane){
  if(lane.busy)return;lane.busy=true;
  try{
   while(lane.items.length){
    const wait=lane.lastAt+this.gapMs-this.now();
    if(wait>0)await this.sleep(wait);
    // Picked after the wait: a trade message that came in meanwhile goes first.
    let best=0;for(let i=1;i<lane.items.length;i++){const a=lane.items[i],b=lane.items[best];if(a.priority<b.priority||a.priority===b.priority&&a.seq<b.seq)best=i}
    const [item]=lane.items.splice(best,1);
    lane.lastAt=this.now();
    const waited=lane.lastAt-item.at;this.stats.lastWaitMs=waited;this.stats.maxWaitMs=Math.max(this.stats.maxWaitMs,waited);
    this.stats.sent++;this.stats.byPriority[item.priority]=(this.stats.byPriority[item.priority]||0)+1;
    try{item.resolve(await item.send())}catch(e){item.reject(e)}
   }
  }finally{lane.busy=false}
 }
 status(){return {gapMs:this.gapMs,lanes:this.lanes.size,queued:[...this.lanes.values()].reduce((n,l)=>n+l.items.length,0),...this.stats,byPriority:{...this.stats.byPriority}}}
}

const median=xs=>{if(!xs.length)return null;const s=[...xs].sort((a,b)=>a-b),m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2};
const sec=ms=>ms==null?null:+(ms/1000).toFixed(2);

/** Candle close -> alert time, last `keep` alerts. path: 'WS' (closed candle from the stream cache) or 'REST'. */
export class BarLatencyLog{
 constructor({keep=50,now=()=>Date.now()}={}){this.keep=keep;this.now=now;this.rows=[];this.count=0}
 record({kind,symbol=null,barCloseAt,sentAt=this.now(),path='REST',interval=null}={}){
  const close=Number(barCloseAt),sent=Number(sentAt);
  if(!Number.isFinite(close)||close<=0||!Number.isFinite(sent))return null;
  const lagMs=sent-close;
  // A recheck of an older candle or a clock error says nothing about delivery delay.
  if(lagMs<0||lagMs>15*60000)return null;
  const row={kind:String(kind||'ALERT'),symbol,interval,barCloseAt:close,sentAt:sent,lagSec:sec(lagMs),path:path==='WS'||path==='BINGX_WS'?path:'REST'};
  this.rows.push(row);if(this.rows.length>this.keep)this.rows.shift();this.count++;return row;
 }
 summary(){
  const pick=rows=>{const lag=rows.map(r=>r.lagSec);return {n:rows.length,medianSec:median(lag),maxSec:lag.length?Math.max(...lag):null}};
  const by=key=>Object.fromEntries([...new Set(this.rows.map(r=>r[key]))].map(k=>[k,pick(this.rows.filter(r=>r[key]===k))]));
  return {count:this.count,...pick(this.rows),byPath:by('path'),byKind:by('kind'),recent:this.rows.slice(-20).reverse()};
 }
}
