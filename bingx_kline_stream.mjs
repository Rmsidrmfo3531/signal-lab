// BingX 확정 5분봉 WebSocket 캐시 (user 2026-12-07 08:34 KST "진행", 선택지 A: 단타 스캔의 BingX 5분봉을 실시간 수신).
// The testnet / real-account scalp decides on BingX 5m candles read one by one over REST (120 coins x 350 ms spacing:
// ~200 s per scan). This module keeps the same BingX candles from the public market WebSocket, so the scan finds them
// already here a few seconds after the close and reads REST only for what is missing.
//
// Official sources (BingX-API/api-ai-skills, skills/references/websocket.md and skills/swap-ws-market/api-reference.md,
// checked 2026-12-07; the bingx-api.github.io docs page could not be reached from the build machine):
//  - wss://open-api-swap.bingx.com/swap-market, no authentication for market data.
//  - Every pushed frame is GZIP-compressed; the server sends the text "Ping" and the client must answer "Pong".
//  - Subscribe {"id":"<unique>","reqType":"sub","dataType":"BTC-USDT@kline_5m"} (unsub: reqType "unsub"); the symbol
//    carries a hyphen. Intervals 1m 3m 5m 15m 30m 1h 2h 4h 6h 8h 12h 1d 3d 1w 1M. Pushed "on update".
//  - Push fields: the official reference lists data.s, data.K.{t,T,o,h,l,c,v}; the ccxt BingX client (and earlier BingX
//    docs) show {"dataType":"BTC-USDT@kline_1m","s":"BTC-USDT","data":[{"o","h","l","c","v","T"}]} with T the OPEN time.
//    Both shapes are read (see bingxStreamCandles); the open time is taken only when it sits exactly on the interval grid.
//  - There is no "closed" flag. Not documented (unconfirmed): a limit on subscriptions per connection or connections
//    per IP, the push cadence, and whether the last update of a candle always comes before the next candle's first one.
//    So: few topics per connection, paced subscriptions, and a candle is kept only under the rules below, verified
//    against REST, and the reader falls back to REST whenever anything is missing.
//
// A candle becomes closed here when (a) a push for a later candle of the same symbol came on the same connection session
// (the venue rolled over) and graceMs passed after the close, or (b) no later push came but the session that delivered
// its last update is still open quietCommitMs after the close (a quiet coin) AND that same session already delivered a
// push of a later candle of any coin at least quietEvidenceMs earlier (the venue's own clock passed the close and the line was
// still flowing after it: a stalled line, or a local clock running ahead of BingX, gives no such push, and then nothing
// is stored; review 2026-12-07). A candle whose session dropped before that is never stored (REST then fills the gap).
// The cache serves nothing until its most recent trustMatches stream-vs-REST comparisons all matched (REST seeds and the
// sampled re-reads; KlineCache.requireRecentMatches): the push form (no closed flag, volume field) is not documented well
// enough to use unchecked, so the first scans after a start, and the scan after any difference, read REST (review
// 2026-12-07). A sampled re-read that differs also drops that coin's cached series (REST refills it).
// Rows have exactly the BingX REST form (venue_charts.bingxKlineRows):
// [openTime, open, high, low, close, volume, openTime + interval - 1, volume x close], numbers.
// Data path only: no score, entry, exit, order, sizing or threshold is read or changed here.
// SCALP_BINGX_KLINE_STREAM=off: no socket, the scan reads REST exactly as before.
//
// Verification policy (user approval 2026-12-09 08:50 KST; report 2026-12-09: degraded most of the time, DEGRADED 11000
// misses vs 4283 hits). The differing checks were of two kinds: (1) prices differing with the volume equal, on five coins
// only, again and again (ESPORTS, RIVER, CP, H, AGT); (2) only the volume differing, spread over many coins (BTC, ETH, ...).
// Under the old rule (any 20 % of the last 20 checks, 1 h, re-armed by every check) the REST reads of a degraded scan kept
// re-arming it. Now (KlineCache.setPolicy): prices are compared exactly as before and a coin whose prices differ is
// quarantined (REST only for it, at least 30 min and until 3 checks in a row match, longer on a repeat); a volume-only
// difference of at most volumeTolerance (relative) counts as a match and the REST value replaces the cached one; the whole
// cache degrades (15 min) only when the differences come from at least 3 coins that were being served.
import {decodeStreamFrame} from './bingx_user_stream.mjs';
import {bingxKlineRows} from './venue_charts.mjs';
import {compareKlineRows} from './kline_stream.mjs';

export const BINGX_KLINE_STREAM_URL='wss://open-api-swap.bingx.com/swap-market';
export const BINGX_KLINE_INTERVAL_MS=Object.freeze({'1m':60000,'5m':300000,'15m':900000,'1h':3600000,'4h':14400000});
export const BINGX_KLINE_STREAM_DEFAULTS=Object.freeze({
 // No documented per-connection limit: 50 topics per connection (120 coins -> 3 connections), subscriptions sent
 // 100 ms apart (10 per second per connection).
 topicsPerConnection:50,subscribeGapMs:100,
 // Closed-candle rules (see above). The scan starts 3.0~3.15 s after the close; both rules finish by close + ~2.2 s
 // (commit checks every tickMs). graceMs 2000 (review 2026-12-07, was 600): a last update of the old candle that comes
 // up to 2 s after the close, even after the next candle's first push, is still taken in before the candle is stored.
 graceMs:2000,rollGraceMs:100,quietCommitMs:2000,quietEvidenceMs:500,
 // Served only after this many most recent stream-vs-REST comparisons all matched (see above).
 trustMatches:3,
 // An open candle not stored by this long after its close is dropped (REST fills it).
 abandonMs:60000,
 // Commit checks every tickMs from the close until windowMs after it.
 tickMs:200,windowMs:4000,
 backoffMs:1000,maxBackoffMs:60000,stableMs:60000,
 // A connection with topics but no frame (pushes or Ping) this long is treated as dead and reopened.
 idleMs:60000,watchdogMs:15000,
 // Fail to open this many times in a row: REST only, retry after blockedRetryMs.
 maxOpenFailures:5,blockedRetryMs:30*60000,
 // Verification: verifySamples REST re-reads per interval and close, verifyDelayMs after the close (after the scan).
 // One of them goes to a coin that was quarantined before and is served again (when there is one).
 verifyDelayMs:45000,verifySamples:3,
 // KlineCache.setPolicy (see above). volumeTolerance 5 %: the scan re-judges on REST every coin that misses only the
 // volume-climax rule by up to (1 - 5 %)^2 on the cache candles (scalp_executor.mjs cacheVolumeTolerance), so a volume
 // difference within it never hides a candidate.
 volumeTolerance:.05,symbolQuarantineMs:30*60000,symbolReleaseMatches:3,quarantineMaxMs:6*3600000,quarantineResetMs:24*3600000,
 minMismatchSymbols:3,degradeMs:15*60000,
});
/** The KlineCache policy the BingX stream sets (KlineCache.setPolicy). */
export function bingxCachePolicy(o=BINGX_KLINE_STREAM_DEFAULTS){
 return {volumeTolerance:o.volumeTolerance,symbolQuarantineMs:o.symbolQuarantineMs,symbolReleaseMatches:o.symbolReleaseMatches,
  quarantineMaxMs:o.quarantineMaxMs,quarantineResetMs:o.quarantineResetMs,minMismatchSymbols:o.minMismatchSymbols,degradeMs:o.degradeMs};
}

const intervalMs=interval=>BINGX_KLINE_INTERVAL_MS[interval]??null;
const SYMBOL=/^[A-Z0-9]{1,24}USDT$/;
/** BTCUSDT -> BTC-USDT (as venue_market_data.venueSymbol('BINGX')). */
export const bingxTopicSymbol=symbol=>symbol.slice(0,-4)+'-USDT';
/** BTC-USDT -> BTCUSDT, or null. */
export const canonicalFromBingx=name=>{const m=/^([A-Z0-9]{1,24})-USDT$/.exec(String(name||'').toUpperCase());return m?m[1]+'USDT':null};

/** SCALP_BINGX_KLINE_STREAM=off (or false/0/no) turns the stream and its cache reads off. Default on. */
export function bingxKlineStreamEnabled(env=process.env){
 return !['off','false','0','no'].includes(String(env.SCALP_BINGX_KLINE_STREAM??'on').trim().toLowerCase());
}
/** The BingX stream runs for the scalp scan only when its candles can be used: not when the scan decides on the Binance
 * cache (SCALP_KLINE_SOURCE=BINANCE_WS with the Binance stream on), where it would hold unused connections (review L2). */
export function scalpBingxKlineOn(env=process.env,{binanceDecisionCandles=false}={}){
 return bingxKlineStreamEnabled(env)&&!binanceDecisionCandles;
}
/** The decision candles of each scalp executor and whether the BingX stream runs (#482 integration, 2026-12-07).
 * An executor whose source is BINANCE_WS with the Binance stream on decides on the Binance cache ('BINANCE_WS', #482);
 * any other decides on BingX candles: the BingX stream cache with REST re-judgement of candidates
 * ('BINGX_WS_CANDIDATES_REST') when the stream runs, else the paced BingX REST read ('BINGX_REST'). The stream runs when
 * at least one executor decides on BingX candles and SCALP_BINGX_KLINE_STREAM is not off (L2). */
export function scalpCandleRouting({env=process.env,klineStreamOn=false,liveSource='BINGX_REST',testnetSource='BINGX_REST'}={}){
 const binance=src=>Boolean(klineStreamOn)&&src==='BINANCE_WS';
 const stream=scalpBingxKlineOn(env,{binanceDecisionCandles:binance(liveSource)&&binance(testnetSource)});
 const of=src=>binance(src)?'BINANCE_WS':stream?'BINGX_WS_CANDIDATES_REST':'BINGX_REST';
 return {stream,live:of(liveSource),testnet:of(testnetSource)};
}

/** The candle's open time: K.t when given; else T when it is on the grid (open time), or T + 1 on the grid (close time
 * form start + I - 1); anything else is refused (null). */
function openTimeOf(k,I){
 const t=Number(k?.t);if(Number.isSafeInteger(t)&&t>0)return t%I===0?t:null;
 const T=Number(k?.T);if(!Number.isSafeInteger(T)||T<=0)return null;
 if(T%I===0)return T;
 if((T+1)%I===0)return T+1-I;
 return null;
}

/** One decoded push -> [{symbol, interval, openTime, row}] in BingX REST row form; [] for anything else.
 * Reads data:[{o,h,l,c,v,T}] (ccxt / earlier docs) and data:{K:{t,T,o,h,l,c,v}} / data:{t,o,...} (official reference). */
export function bingxStreamCandles(msg){
 const dt=String(msg?.dataType||'');const at=dt.indexOf('@kline_');if(at<0)return [];
 const interval=dt.slice(at+7),I=intervalMs(interval);if(!I)return [];
 const symbol=canonicalFromBingx(dt.slice(0,at)||msg?.s||msg?.data?.s);if(!symbol)return [];
 const d=msg.data;const list=Array.isArray(d)?d:d&&typeof d==='object'?[d.K&&typeof d.K==='object'?d.K:d]:[];
 const out=[];
 for(const k of list){
  const t=openTimeOf(k,I);if(t==null)continue;
  const rows=bingxKlineRows([{time:t,open:k.o,high:k.h,low:k.l,close:k.c,volume:k.v}],interval);
  if(!rows?.[0]||!(rows[0][1]>0&&rows[0][2]>0&&rows[0][3]>0&&rows[0][4]>0&&rows[0][5]>=0))continue;
  out.push({symbol,interval,openTime:t,row:rows[0]});
 }
 return out;
}

/** The BingX public kline connections for a set of symbols x intervals, feeding closed candles into a KlineCache. */
export class BingXKlineStream{
 constructor({cache,WebSocketImpl=globalThis.WebSocket,url=BINGX_KLINE_STREAM_URL,intervals=['5m'],enabled=true,
  now=()=>Date.now(),setTimer=(fn,ms)=>{const t=setTimeout(fn,ms);t.unref?.();return t},clearTimer=t=>clearTimeout(t),log=()=>{},
  verify=null,onClosed=null,...opts}={}){
  if(!cache)throw Error('CACHE_REQUIRED');
  const o={...BINGX_KLINE_STREAM_DEFAULTS,...opts};
  o.topicsPerConnection=Math.max(1,Math.min(200,Math.round(o.topicsPerConnection)));
  Object.assign(this,{cache,WebSocketImpl,url,intervals:[...new Set(intervals)].filter(i=>intervalMs(i)),enabled,now,setTimer,clearTimer,log,verify,onClosed,o});
  this.symbols=[];this.conns=[];this.seq=0;this.sessionSeq=0;this.sessions=new Map();this.reqSeq=0;
  // Per symbol|interval: open (not yet stored) candles by open time, and the last stored one (late-update check).
  this.live=new Map();this.stored=new Map();
  this.state=enabled?'IDLE':'OFF';this.reason=enabled?null:'SCALP_BINGX_KLINE_STREAM_OFF';
  this.c={frames:0,pushes:0,pings:0,subAcked:0,subErrors:0,closedBars:0,quietCommits:0,discarded:0,lateRevisions:0,lateVolumeRevisions:0,badFrames:0,reconnects:0,openFailures:0,
   sampleChecked:0,sampleMismatched:0,sampleTolerated:0};
  // The scan's candidate re-check (scalp_executor onCacheJudge): cache candidates read again over REST, and cache reads
  // that were not candidates (never re-read: a possible miss when their candles differ). nearMiss: re-read because only the
  // volume-climax rule failed, within the volume tolerance.
  this.judge={checked:0,matched:0,mismatched:0,tolerated:0,decisionChanged:0,nonCandidates:0,nearMiss:0,nearMissCandidates:0,lastMismatch:null};
  this.lastError=null;this.lastErrorAt=null;this.lastClosedAt=null;this.blockedUntil=0;this.retryTimer=null;this.watchdog=null;this.tickTimer=null;
  this.verifyPlan=new Map();this.verifyRound=0;this.verifyWatchRound=0;
  if(!enabled)cache.disabled=true;
  else{
   cache.requireRecentMatches=Math.max(Number(cache.requireRecentMatches)||0,Math.max(0,Math.round(Number(o.trustMatches)||0)));
   cache.setPolicy?.(bingxCachePolicy(o));
  }
  if(enabled&&typeof WebSocketImpl!=='function'){this.state='OFF';this.reason='NO_WEBSOCKET';cache.disabled=true}
 }
 #err(text){this.lastError=String(text||'ERROR').slice(0,160);this.lastErrorAt=this.now()}
 #topicsOf(symbol){return this.intervals.map(i=>`${bingxTopicSymbol(symbol)}@kline_${i}`)}
 get topics(){return this.conns.reduce((s,c)=>s+c.topics.size,0)}
 #active(){return this.state!=='OFF'&&!this.#blocked()}
 #blocked(){return this.state==='UNREACHABLE'&&this.now()<this.blockedUntil}
 /** Subscribe exactly these symbols (all configured intervals): removed ones are unsubscribed on their connection,
  * added ones go to a connection with room (or a new one). Returns true when the set changed. */
 setSymbols(symbols){
  const list=[...new Set((symbols||[]).map(s=>String(s||'').toUpperCase()).filter(s=>SYMBOL.test(s)))].sort();
  const same=list.length===this.symbols.length&&list.every((s,i)=>s===this.symbols[i]);
  this.symbols=list;this.cache.keep(list);
  for(const k of [...this.live.keys()])if(!list.includes(k.slice(0,k.indexOf('|'))))this.live.delete(k);
  for(const k of [...this.stored.keys()])if(!list.includes(k.slice(0,k.indexOf('|'))))this.stored.delete(k);
  if(same)return false;
  if(!this.#active())return true;
  const want=new Set(list.flatMap(s=>this.#topicsOf(s)));
  for(const c of this.conns)for(const t of [...c.topics])if(!want.has(t)){c.topics.delete(t);this.#send(c,'unsub',t)}
  const have=new Set(this.conns.flatMap(c=>[...c.topics]));
  for(const t of want){
   if(have.has(t))continue;
   let c=this.conns.find(x=>!x.closing&&x.topics.size<this.o.topicsPerConnection);
   if(!c){c={id:++this.seq,topics:new Set(),attempt:0,closing:false};this.conns.push(c);this.#connect(c)}
   c.topics.add(t);if(c.openedAt)this.#queueSub(c,t);
  }
  // A connection left without topics is closed.
  for(const c of [...this.conns])if(!c.topics.size){this.#closeConn(c);this.conns.splice(this.conns.indexOf(c),1)}
  if(!this.conns.length)this.state='IDLE';
  this.#startTimers();return true;
 }
 #send(c,reqType,dataType){
  if(!c.openedAt||c.closing||!c.ws)return false;
  const id=`sl-${++this.reqSeq}`;if(reqType==='sub')c.pending.set(id,dataType);
  try{c.ws.send(JSON.stringify({id,reqType,dataType}));return true}catch(e){this.#err(e?.message||'SEND_FAILED');return false}
 }
 /** Subscriptions go out subscribeGapMs apart per connection. */
 #queueSub(c,topic){
  c.queue.push(topic);if(c.sending)return;c.sending=true;
  const next=()=>{
   if(c.closing||!c.openedAt){c.sending=false;return}
   const t=c.queue.shift();if(t===undefined){c.sending=false;return}
   if(c.topics.has(t))this.#send(c,'sub',t);
   this.setTimer(next,this.o.subscribeGapMs);
  };
  next();
 }
 #connect(c){
  c.closing=false;c.openedAt=0;c.lastFrameAt=0;c.queue=[];c.sending=false;c.pending=new Map();c.session=null;
  let ws;
  try{ws=new this.WebSocketImpl(this.url)}catch(e){this.#err(e?.message||e);this.#failed(c);return c}
  c.ws=ws;try{ws.binaryType='arraybuffer'}catch{}
  if(this.state!=='OPEN')this.state='CONNECTING';
  ws.addEventListener('open',()=>{
   if(c.closing||c.ws!==ws)return;
   c.openedAt=this.now();c.lastFrameAt=c.openedAt;this.c.openFailures=0;
   c.session=++this.sessionSeq;this.sessions.set(c.session,{conn:c.id,openedAt:c.openedAt,droppedAt:null});
   if(this.sessions.size>64)this.sessions.delete(this.sessions.keys().next().value);
   this.state='OPEN';this.reason=null;if(c.attempt)this.c.reconnects++;
   c.stableTimer=this.setTimer(()=>{c.attempt=0},this.o.stableMs);
   for(const t of c.topics)this.#queueSub(c,t);
  });
  // A listener that throws would end the whole server process (EventTarget reports it as an uncaught exception).
  ws.addEventListener('message',e=>{if(!c.closing&&c.ws===ws){c.lastFrameAt=this.now();try{this.handleFrame(c,e.data)}catch(err){this.c.badFrames++;this.#err('FRAME_'+(err?.message||err))}}});
  ws.addEventListener('error',e=>this.#err(e?.message||e?.error?.message||'WEBSOCKET_ERROR'));
  ws.addEventListener('close',e=>{
   if(c.ws!==ws)return;
   const s=this.sessions.get(c.session);if(s&&s.droppedAt==null)s.droppedAt=this.now();
   if(c.closing)return;
   if(c.stableTimer)this.clearTimer(c.stableTimer);
   if(e?.reason)this.#err(e.reason);
   this.#failed(c);
  });
  return c;
 }
 #failed(c){
  if(c.closing)return;
  if(!c.openedAt){this.c.openFailures++;if(this.c.openFailures>=this.o.maxOpenFailures)return this.#suspend('WS_OPEN_FAILED_'+this.c.openFailures)}
  c.openedAt=0;
  if(this.state==='OPEN'&&!this.conns.some(x=>x!==c&&x.openedAt&&!x.closing))this.state='CONNECTING';
  const delay=Math.min(this.o.maxBackoffMs,this.o.backoffMs*2**Math.min(c.attempt,16));c.attempt++;
  c.retryTimer=this.setTimer(()=>{c.retryTimer=null;if(this.conns.includes(c)&&!c.closing&&!this.#blocked())this.#connect(c)},delay);
 }
 #suspend(reason){
  this.state='UNREACHABLE';this.reason=reason;this.blockedUntil=this.now()+this.o.blockedRetryMs;
  for(const c of this.conns)this.#closeConn(c);this.conns=[];
  this.log(`[BINGX_KLINE] UNREACHABLE ${reason}: REST only until ${new Date(this.blockedUntil).toISOString()}`);
  if(this.retryTimer)this.clearTimer(this.retryTimer);
  this.retryTimer=this.setTimer(()=>{this.retryTimer=null;this.c.openFailures=0;if(this.state==='UNREACHABLE'){this.state='IDLE';const s=this.symbols;this.symbols=[];this.setSymbols(s)}},this.o.blockedRetryMs);
 }
 #closeConn(c){
  c.closing=true;if(c.retryTimer)this.clearTimer(c.retryTimer);if(c.stableTimer)this.clearTimer(c.stableTimer);
  const s=this.sessions.get(c.session);if(s&&s.droppedAt==null)s.droppedAt=this.now();
  try{c.ws?.close()}catch{}
 }
 #startTimers(){
  if(!this.watchdog){
   const tick=()=>{
    this.watchdog=this.setTimer(tick,this.o.watchdogMs);
    const now=this.now();
    for(const c of this.conns)if(c.openedAt&&!c.closing&&c.topics.size&&now-c.lastFrameAt>this.o.idleMs){
     this.#err('IDLE_'+Math.round((now-c.lastFrameAt)/1000)+'S');
     // Reopen this connection; its candles come from REST until the cache is current again.
     const s=this.sessions.get(c.session);if(s&&s.droppedAt==null)s.droppedAt=now;
     const old=c.ws;c.ws=null;try{old?.close()}catch{}
     c.attempt=Math.max(1,c.attempt);this.#connect(c);
    }
   };
   this.watchdog=this.setTimer(tick,this.o.watchdogMs);
  }
  if(!this.tickTimer)this.#armTick();
 }
 /** Commit checks every tickMs from each close until windowMs after it, else sleep until the next close. */
 #armTick(){
  const now=this.now();let at=Infinity;
  for(const i of this.intervals){const I=intervalMs(i),b=Math.floor(now/I)*I;at=Math.min(at,now<b+this.o.windowMs?now+this.o.tickMs:b+I)}
  if(!Number.isFinite(at))return;
  this.tickTimer=this.setTimer(()=>{this.tickTimer=null;try{this.commitDue()}catch(err){this.#err('COMMIT_'+(err?.message||err))}finally{if(this.conns.length||this.live.size)this.#armTick()}},Math.max(1,at-now));
 }
 /** One raw frame from connection c: Ping -> Pong, subscription acknowledgements, kline pushes. */
 handleFrame(c,data){
  this.c.frames++;
  const text=decodeStreamFrame(data);if(text==null){this.c.badFrames++;return false}
  const trimmed=text.trim();
  if(/^ping$/i.test(trimmed)){this.c.pings++;try{c?.ws?.send('Pong')}catch{}return true}
  let msg;try{msg=JSON.parse(trimmed)}catch{this.c.badFrames++;return false}
  if(msg&&typeof msg==='object'&&'ping' in msg){this.c.pings++;try{c?.ws?.send(JSON.stringify({pong:msg.ping,time:msg.time}))}catch{}return true}
  if(msg?.id!=null&&c?.pending?.has(String(msg.id))){
   const topic=c.pending.get(String(msg.id));c.pending.delete(String(msg.id));
   if(Number(msg.code)===0||msg.code==null&&msg.success!==false)this.c.subAcked++;
   else{this.c.subErrors++;this.#err(`SUB_${String(msg.code).slice(0,12)}_${topic}`)}
   return true;
  }
  if(msg?.code!=null&&Number(msg.code)!==0&&!msg.dataType){this.#err('CODE_'+String(msg.code).slice(0,12)+(msg.msg?' '+String(msg.msg).slice(0,80):''));return false}
  const candles=bingxStreamCandles(msg);if(!candles.length)return false;
  this.c.pushes++;
  for(const k of candles)this.#update(c,k);
  return true;
 }
 #update(c,{symbol,interval,openTime,row}){
  if(!this.symbols.includes(symbol))return;
  const key=symbol+'|'+interval,now=this.now(),I=intervalMs(interval);
  // A candle already stored that changes afterwards: a price change is counted as a mismatch (that coin quarantined) and
  // the cached series is dropped (REST refills); a volume-only change within the tolerance replaces the stored row.
  const st=this.stored.get(key);
  if(st&&openTime<=st.t){
   if(openTime===st.t){
    const cmp=this.cache.classify?this.cache.classify(st.row,row):compareKlineRows(st.row,row);
    if(!cmp.equal){
     this.c.lateRevisions++;
     if(cmp.priceEqual===true&&cmp.volumeOk===true&&this.cache.replaceRow?.(symbol,interval,row,{fromStream:true})){this.c.lateVolumeRevisions++;st.row=row}
     else{this.cache.noteCheck({symbol,interval,openTime,...cmp,source:'LATE_PUSH'});this.cache.invalidate?.(symbol,interval);this.stored.delete(key)}
    }
   }
   return;
  }
  // A push of a candle that has not started yet (clock skew or a malformed time) is ignored.
  if(openTime>now+I)return;
  // The newest candle this session has carried (any coin): the evidence a quiet coin's commit needs.
  const sess=this.sessions.get(c?.session);
  if(sess){const L=sess.latest||(sess.latest={}),p=L[interval];if(!p||openTime>p.t)L[interval]={t:openTime,at:now}}
  let m=this.live.get(key);if(!m){m=new Map();this.live.set(key,m)}
  m.set(openTime,{row,lastAt:now,session:c?.session??null,rolledAt:m.get(openTime)?.rolledAt??null,rolledSession:m.get(openTime)?.rolledSession??null});
  for(const [t,e] of m)if(t<openTime&&e.rolledAt==null){e.rolledAt=now;e.rolledSession=c?.session??null}
  if(m.size>4)m.delete(Math.min(...m.keys()));
  this.#commitKey(key,now);
 }
 #sessionOpen(session){const s=this.sessions.get(session);return Boolean(s&&s.droppedAt==null)}
 /** The session is open and carried a push of a candle that opened at or after `close` (any coin) quietEvidenceMs ago or more. */
 #sessionPast(session,interval,close,now){
  const s=this.sessions.get(session),p=s?.latest?.[interval];
  return Boolean(s&&s.droppedAt==null&&p&&p.t>=close&&now>=p.at+this.o.quietEvidenceMs);
 }
 /** Store the open candles whose close passed under the closed-candle rules; drop the ones that cannot qualify. */
 commitDue(now=this.now()){let n=0;for(const key of [...this.live.keys()])n+=this.#commitKey(key,now);return n}
 #commitKey(key,now){
  const m=this.live.get(key);if(!m)return 0;
  const [symbol,interval]=key.split('|'),I=intervalMs(interval);let n=0;
  for(const t of [...m.keys()].sort((a,b)=>a-b)){
   const e=m.get(t),close=t+I;if(now<close+this.o.graceMs)break;
   const rolled=e.rolledAt!=null&&e.rolledSession!=null&&e.rolledSession===e.session&&now>=e.rolledAt+this.o.rollGraceMs;
   const quiet=e.rolledAt==null&&now>=close+this.o.quietCommitMs&&this.#sessionPast(e.session,interval,close,now);
   if(rolled||quiet){
    m.delete(t);
    if(this.cache.ingest(symbol,interval,e.row)){
     n++;this.c.closedBars++;if(quiet)this.c.quietCommits++;this.lastClosedAt=now;
     this.stored.set(key,{t,row:e.row});
     try{this.onClosed?.({symbol,interval,row:e.row,receivedAt:now})}catch{}
     this.#planVerify(interval,t);
    }
    continue;
   }
   // The session that carried it dropped before it could be stored, or it waited too long: not stored.
   const lost=e.rolledAt==null?!this.#sessionOpen(e.session):e.rolledSession!==e.session;
   if(lost||now>=close+this.o.abandonMs){m.delete(t);this.c.discarded++;continue}
   break;
  }
  if(!m.size)this.live.delete(key);
  return n;
 }
 #planVerify(interval,openTime){
  if(typeof this.verify!=='function')return;
  if(this.verifyPlan.get(interval)===openTime)return;
  this.verifyPlan.set(interval,openTime);
  const due=openTime+intervalMs(interval)+this.o.verifyDelayMs-this.now();
  this.setTimer(()=>void this.verifyNow(interval,openTime).catch(()=>{}),Math.max(0,due));
 }
 /** Re-read verifySamples symbols that have this candle from the stream over REST and compare every field (prices exactly,
  * volume within the tolerance). Quarantined coins are not sampled (every scan reads and compares them over REST); one
  * sample goes to a coin that was quarantined before and is served again, when there is one. */
 async verifyNow(interval,openTime){
  const now=this.now(),have=[];
  for(const [k,e] of this.cache.map){const [s,i]=k.split('|');if(i===interval&&e.ws.has(openTime)&&!this.cache.isQuarantined?.(s,i,now))have.push(s)}
  if(!have.length)return 0;have.sort();
  const picks=[],n=Math.min(this.o.verifySamples,have.length),watch=have.filter(s=>this.cache.wasQuarantined?.(s,interval));
  if(watch.length&&n>1)picks.push(watch[this.verifyWatchRound++%watch.length]);
  for(let j=0;picks.length<n&&j<have.length;j++){const s=have[(this.verifyRound+j)%have.length];if(!picks.includes(s))picks.push(s)}
  this.verifyRound+=n;
  let done=0;
  for(const symbol of picks){
   const own=this.cache.map.get(symbol+'|'+interval)?.ws.get(openTime);if(!own)continue;
   try{
    const rows=await this.verify(symbol,interval,openTime);
    const ref=(Array.isArray(rows)?rows:[]).find(r=>Number(r?.[0])===openTime);
    if(!ref){this.cache.noteCheckFailed();continue}
    const cmp=this.cache.classify?this.cache.classify(own,ref):compareKlineRows(own,ref);
    this.cache.noteCheck({symbol,interval,openTime,...cmp,source:'SAMPLE'});done++;
    this.c.sampleChecked++;
    if(cmp.equal)continue;
    // Volume only, within the tolerance: the REST row takes the place of the stream row.
    if(cmp.priceEqual===true&&cmp.volumeOk===true){this.c.sampleTolerated++;this.cache.replaceRow?.(symbol,interval,ref);continue}
    // A differing candle is not left in the series the next scans read (60 candles = 5 h): that coin goes back to REST.
    this.c.sampleMismatched++;
    this.cache.invalidate?.(symbol,interval);this.log(`[BINGX_KLINE] verify mismatch ${symbol} ${interval} ${openTime}: ${cmp.fields.join(',')}`);
   }catch{this.cache.noteCheckFailed()}
  }
  return done;
 }
 /** A scan's use of the cache (scalp_executor onCacheJudge). CONFIRM: a cache candidate (or a volume near-miss, ev.nearMiss)
  * read again over REST; equal = the same 60 candles. Prices differing, or a volume beyond the tolerance, is counted as a
  * mismatch on the cache (that coin quarantined; a match is not counted again, the REST read's seed already compared the
  * stream candles) and drops that coin's series. A volume-only difference within the tolerance is counted as tolerated (the
  * REST read's seed already put the REST rows in the cache). NON_CANDIDATE: a cache read that led to no candidate (not
  * re-read). */
 noteJudge(ev){
  if(ev?.type==='NON_CANDIDATE'){this.judge.nonCandidates++;return}
  if(ev?.type!=='CONFIRM')return;
  const j=this.judge;j.checked++;if(ev.decisionChanged)j.decisionChanged++;
  if(ev.nearMiss){j.nearMiss++;if(ev.decisionChanged)j.nearMissCandidates++}
  if(ev.equal){j.matched++;return}
  if(ev.priceEqual===true&&ev.volumeOk===true){j.tolerated++;return}
  j.mismatched++;j.lastMismatch={at:this.now(),symbol:ev.symbol,interval:ev.interval,openTime:ev.openTime??null,fields:(ev.fields||[]).slice(0,6),decisionChanged:Boolean(ev.decisionChanged)};
  this.cache.noteCheck({symbol:ev.symbol,interval:ev.interval,openTime:ev.openTime??null,equal:false,fields:ev.fields||[],priceEqual:ev.priceEqual,volumeOk:ev.volumeOk,
   volumeRel:ev.volumeRel,detail:ev.detail??null,source:'CONFIRM'});
  this.cache.invalidate?.(ev.symbol,ev.interval);
  this.log(`[BINGX_KLINE] candidate re-check differs ${ev.symbol} ${ev.interval} ${ev.openTime}: ${(ev.fields||[]).join(',')}${ev.decisionChanged?' (decision changed; REST used)':''}`);
 }
 /** Possible misses: cache reads that were no candidate x the share of sampled re-reads that differed (an upper bound:
  * a differing candle need not change the decision). */
 missedEstimate(){
  const {sampleChecked:n,sampleMismatched:m,sampleTolerated:tol}=this.c,share=n?m/n:null;
  return {nonCandidateReads:this.judge.nonCandidates,sampleChecked:n,sampleMismatched:m,sampleTolerated:tol,sampleMismatchPct:share==null?null:+(share*100).toFixed(2),
   upperBound:share==null?null:+(this.judge.nonCandidates*share).toFixed(1)};
 }
 stop(){
  for(const c of this.conns)this.#closeConn(c);this.conns=[];
  for(const t of [this.watchdog,this.retryTimer,this.tickTimer])if(t)this.clearTimer(t);
  this.watchdog=this.retryTimer=this.tickTimer=null;
  if(this.state!=='OFF')this.state='IDLE';
 }
 status(){
  const cache=this.cache.status();
  return {enabled:this.enabled,state:this.state,reason:this.reason,url:this.url,intervals:this.intervals,symbols:this.symbols.length,
   topics:this.topics,connections:this.conns.length,openConnections:this.conns.filter(c=>c.openedAt&&!c.closing).length,topicsPerConnection:this.o.topicsPerConnection,
   subscribed:this.c.subAcked,subErrors:this.c.subErrors,frames:this.c.frames,pushes:this.c.pushes,pings:this.c.pings,badFrames:this.c.badFrames,
   closedBars:this.c.closedBars,quietCommits:this.c.quietCommits,discarded:this.c.discarded,lateRevisions:this.c.lateRevisions,lateVolumeRevisions:this.c.lateVolumeRevisions,lastClosedAt:this.lastClosedAt,
   reconnects:this.c.reconnects,openFailures:this.c.openFailures,blockedUntil:this.blockedUntil||null,lastError:this.lastError,lastErrorAt:this.lastErrorAt,
   // verify: mismatched = differences that count (prices, or volume beyond the tolerance); tolerated = volume-only within it.
   verify:{...cache.verify},
   degraded:cache.degraded,degradedUntil:cache.degradedUntil,trusted:cache.trusted??true,
   ...(cache.policy?{policy:cache.policy,quarantine:cache.quarantine}:{}),
   candidateConfirm:{checked:this.judge.checked,matched:this.judge.matched,mismatched:this.judge.mismatched,tolerated:this.judge.tolerated,decisionChanged:this.judge.decisionChanged,
    nearMiss:this.judge.nearMiss,nearMissCandidates:this.judge.nearMissCandidates,lastMismatch:this.judge.lastMismatch},
   missedEstimate:this.missedEstimate(),
   cache:{keys:cache.keys,hits:cache.hits,misses:cache.misses,seeded:cache.seeded,wsBars:cache.wsBars}};
 }
}
