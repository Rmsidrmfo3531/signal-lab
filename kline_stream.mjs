// 확정 봉 WebSocket 캐시 (user 2026-12-06 16:43 KST "전부 알림이 늦게 와 … 4시 42분 00초에 갱신되어야하는데 거의 4시 42분 50초?").
// Binance USDⓈ-M public kline streams on the routed market endpoint (wss://fstream.binance.com/market/stream, combined
// stream mode: /stream?streams=<symbol>@kline_<interval>/…; official limits: 1024 streams per connection, 10 incoming
// messages per second, a connection lives at most 24 h, server ping every 3 min — Node's WebSocket answers pings).
// Only closed candles (k.x === true) are kept, in the exact REST /fapi/v1/klines row form
// [openTime, open, high, low, close, volume, closeTime, quoteVolume, trades, takerBuyBase, takerBuyQuote, ignore].
// Readers take closed candles from here first and fall back to their REST read when the cache is missing, stale,
// has a gap, or failed verification. Data path only: no score, entry, exit, order, sizing or threshold is read or
// changed here. KLINE_STREAM=off: no socket is opened and every reader stays on REST exactly as before.

export const BINANCE_KLINE_STREAM_URL='wss://fstream.binance.com/market/stream';
export const KLINE_STREAM_LIMITS=Object.freeze({maxStreamsPerConnection:1024,maxIncomingPerSec:10,connectionLifetimeMs:24*3600000});
export const KLINE_INTERVAL_MS=Object.freeze({'1m':60000,'3m':180000,'5m':300000,'15m':900000,'30m':1800000,'1h':3600000,'2h':7200000,'4h':14400000});
export const KLINE_STREAM_DEFAULTS=Object.freeze({
 // Well under the 1024 limit: a short URL, a small reconnect blast radius.
 streamsPerConnection:200,
 // Reconnect backoff (doubling) and the 24 h rotation a little before Binance cuts the connection.
 backoffMs:1000,maxBackoffMs:60000,stableMs:60000,rotateMs:23.5*3600000,
 // A connection with subscriptions but no message this long is treated as dead.
 idleMs:120000,watchdogMs:30000,
 // Fail to open this many times in a row (or 451/403): REST only, retry after blockedRetryMs.
 maxOpenFailures:5,blockedRetryMs:30*60000,
 // Make-before-break: the old connections close when the new ones opened or after this.
 handoverMs:15000,
 // Verification: one REST re-read per interval and candle close, this long after the close.
 verifyDelayMs:2500,
 // More than this share of the last verifyWindow checks differing (and at least minMismatches): REST only for degradeMs.
 verifyWindow:20,maxMismatchShare:.2,minMismatches:3,degradeMs:3600000,
 maxRows:320,
});

const pos=v=>{const n=Number(v);return Number.isFinite(n)&&n>0?n:null};
const intervalMs=interval=>KLINE_INTERVAL_MS[interval]??null;

/** KLINE_STREAM=off (or false/0/no) turns the stream and every cache read off. Default on. */
export function klineStreamEnabled(env=process.env){
 return !['off','false','0','no'].includes(String(env.KLINE_STREAM??'on').trim().toLowerCase());
}

/** A stream kline object (data.k) as a REST /fapi/v1/klines row. */
export function klineRowFromStream(k){
 return [Number(k.t),String(k.o),String(k.h),String(k.l),String(k.c),String(k.v),Number(k.T),String(k.q),Number(k.n),String(k.V),String(k.Q),String(k.B??'0')];
}

// Field index -> name for verification reports. Index 11 ('ignore') is not compared.
const FIELDS=['openTime','open','high','low','close','volume','closeTime','quoteVolume','trades','takerBuyBase','takerBuyQuote'];
/** Two REST-form rows hold the same candle (numeric equality per field: "0.0100" equals "0.01"). */
export function compareKlineRows(a,b){
 if(!Array.isArray(a)||!Array.isArray(b))return {equal:false,fields:['row']};
 const fields=[];
 for(let i=0;i<FIELDS.length;i++){const x=Number(a[i]),y=Number(b[i]);if(!(x===y||Number.isNaN(x)&&Number.isNaN(y)))fields.push(FIELDS[i])}
 return {equal:fields.length===0,fields};
}

/** Mark where a row list came from without changing its contents (non-enumerable, so JSON and spreads ignore it). */
export function withCandleSource(rows,source){
 if(!Array.isArray(rows))return rows;
 const out=rows.slice();Object.defineProperty(out,'source',{value:source,enumerable:false});return out;
}

/** Closed candles per symbol and interval, in REST row form. */
export class KlineCache{
 constructor({maxRows=KLINE_STREAM_DEFAULTS.maxRows,now=()=>Date.now(),requireRecentMatches=0}={}){
  this.maxRows=maxRows;this.now=now;this.map=new Map();
  // > 0: nothing is served until the last N cache-vs-REST comparisons all matched (a stream without a closed flag; the
  // BingX stream sets 3). 0 (Binance, k.x closed flag): unchanged.
  this.requireRecentMatches=requireRecentMatches;
  this.hits=0;this.misses={};this.seeded=0;this.wsBars=0;
  // Cache vs REST checks (overlap on a REST seed, and the sampled re-read after a close).
  this.verify={checked:0,matched:0,mismatched:0,failed:0,lastMismatch:null,lastCheckedAt:null,recent:[]};
  this.degradedUntil=0;this.disabled=false;this.external=new Map();
 }
 #key(symbol,interval){return symbol+'|'+interval}
 #entry(symbol,interval,create=false){
  const key=this.#key(symbol,interval);let e=this.map.get(key);
  if(!e&&create){e={rows:[],ws:new Map(),contiguous:0};this.map.set(key,e)}
  return e;
 }
 #recount(e,interval){
  const I=intervalMs(interval);let n=e.rows.length?1:0;
  for(let i=e.rows.length-1;i>0;i--){if(Number(e.rows[i][0])-Number(e.rows[i-1][0])===I)n++;else break}
  e.contiguous=n;
 }
 #miss(reason){this.misses[reason]=(this.misses[reason]||0)+1;return null}
 /** Record one cache-vs-REST comparison; enough recent differences put the cache out of use for degradeMs. */
 noteCheck({symbol,interval,openTime,equal,fields=[]}){
  const v=this.verify,now=this.now();v.checked++;v.lastCheckedAt=now;
  if(equal)v.matched++;else{v.mismatched++;v.lastMismatch={at:now,symbol,interval,openTime,fields:fields.slice(0,6)}}
  v.recent.push(equal?0:1);if(v.recent.length>KLINE_STREAM_DEFAULTS.verifyWindow)v.recent.shift();
  const bad=v.recent.reduce((s,x)=>s+x,0);
  if(bad>=KLINE_STREAM_DEFAULTS.minMismatches&&bad/v.recent.length>KLINE_STREAM_DEFAULTS.maxMismatchShare)this.degradedUntil=now+KLINE_STREAM_DEFAULTS.degradeMs;
 }
 noteCheckFailed(){this.verify.failed++}
 degraded(now=this.now()){return now<this.degradedUntil}
 /** requireRecentMatches: the last N comparisons were all equal (always true when N is 0). */
 trusted(){const n=Math.round(Number(this.requireRecentMatches)||0);if(!(n>0))return true;const r=this.verify.recent;return r.length>=n&&r.slice(-n).every(x=>x===0)}
 /** A closed candle from the stream. Returns false for a duplicate or an older candle already held. */
 ingest(symbol,interval,row){
  const I=intervalMs(interval);if(!I||!Array.isArray(row)||!Number.isSafeInteger(Number(row[0])))return false;
  const e=this.#entry(symbol,interval,true),t=Number(row[0]),last=e.rows.at(-1);
  if(last&&Number(last[0])===t){
   // Same candle twice (two connections during a handover): keep the first; a different value is counted.
   const c=compareKlineRows(last,row);if(!c.equal&&e.ws.has(t))this.noteCheck({symbol,interval,openTime:t,equal:false,fields:c.fields});
   return false;
  }
  if(last&&Number(last[0])>t)return false;
  e.rows.push(row);if(e.rows.length>this.maxRows)e.rows.splice(0,e.rows.length-this.maxRows);
  e.ws.set(t,row);if(e.ws.size>8)e.ws.delete(e.ws.keys().next().value);
  this.wsBars++;this.#recount(e,interval);return true;
 }
 /** REST rows (as /fapi/v1/klines without endTime returns them, the in-progress candle included): the closed ones are
  * merged in. A candle the stream already gave is compared (verification) and the REST value is kept.
  * The last row is never stored: it is the candle that was in progress when the read was made, and `closeTime < now`
  * cannot tell, because the rows can be older than `now` (server.mjs binance() hands out a kline copy for 20-170 s and
  * a pending read to later callers; a read at the boundary may not have rolled over). Stored, such a partial candle
  * would be served as closed and would push the final stream candle aside (review 2026-12-06). */
 seed(symbol,interval,rows,now=this.now()){
  const I=intervalMs(interval);if(!I||!Array.isArray(rows)||this.disabled)return 0;
  const closed=rows.slice(0,-1).filter(r=>Array.isArray(r)&&Number.isSafeInteger(Number(r[0]))&&Number(r[6])<now);
  if(!closed.length)return 0;
  const e=this.#entry(symbol,interval,true),byTime=new Map(e.rows.map(r=>[Number(r[0]),r]));
  for(const r of closed){
   const t=Number(r[0]),w=e.ws.get(t);
   if(w){const c=compareKlineRows(w,r);this.noteCheck({symbol,interval,openTime:t,equal:c.equal,fields:c.fields});e.ws.delete(t)}
   byTime.set(t,r);
  }
  e.rows=[...byTime.values()].sort((a,b)=>Number(a[0])-Number(b[0])).slice(-this.maxRows);
  this.#recount(e,interval);this.seeded++;return closed.length;
 }
 /** The last `count` closed candles when they are all here, contiguous, and end with the candle that closed last
  * (now's bucket - 1); else null and the reason is counted (the caller then reads REST). */
 #lookup(symbol,interval,count,now){
  const I=intervalMs(interval);if(!I)return {reason:'INTERVAL'};
  if(this.disabled)return {reason:'OFF'};
  if(this.degraded(now))return {reason:'DEGRADED'};
  if(!this.trusted())return {reason:'UNVERIFIED'};
  const e=this.#entry(symbol,interval);if(!e?.rows.length)return {reason:'EMPTY'};
  const expected=Math.floor(now/I)*I-I,last=e.rows.at(-1);
  if(Number(last[0])!==expected)return {reason:Number(last[0])<expected?'STALE':'AHEAD'};
  if(!(count>0))return {reason:'COUNT'};
  if(e.contiguous<count)return {reason:e.rows.length<count?'SHORT':'GAP'};
  return {rows:e.rows.slice(-count)};
 }
 closed(symbol,interval,count,now=this.now()){
  const r=this.#lookup(symbol,interval,count,now);
  if(!r.rows)return this.#miss(r.reason);
  this.hits++;return r.rows;
 }
 /** Price range (%) of the last `bars` closed candles when the newest one is current; else null. Ordering hint only
  * (not counted as a read). */
 recentRangePct(symbol,interval,bars,now=this.now()){
  const rows=this.#lookup(symbol,interval,bars,now).rows;
  if(!rows)return null;
  let hi=-Infinity,lo=Infinity;for(const r of rows){hi=Math.max(hi,Number(r[2]));lo=Math.min(lo,Number(r[3]))}
  return lo>0&&Number.isFinite(hi)?(hi-lo)/lo*100:null;
 }
 lastClosed(symbol,interval){return this.#entry(symbol,interval)?.rows.at(-1)??null}
 /** Another venue's closed candle for the same symbol and open time (e.g. the scalp's BingX REST read): the difference
  * is recorded for information only (the cache is never used in its place unless that is switched on). */
 compareExternal(label,symbol,interval,rows,now=this.now()){
  if(!Array.isArray(rows))return null;
  const ext=rows.filter(r=>Array.isArray(r)&&Number(r[6])<now).at(-1);if(!ext)return null;
  const t=Number(ext[0]),own=this.#entry(symbol,interval)?.rows.findLast(r=>Number(r[0])===t);if(!own)return null;
  const c1=pos(own[4]),c2=pos(ext[4]),v1=pos(own[5]),v2=pos(ext[5]);if(!c1||!c2)return null;
  const bps=Math.abs(c2-c1)/c1*1e4;
  const s=this.external.get(label)||{n:0,sumCloseBps:0,maxCloseBps:0,sameDirection:0,lastAt:null};
  s.n++;s.sumCloseBps+=bps;s.maxCloseBps=Math.max(s.maxCloseBps,bps);s.lastAt=now;
  if(Math.sign(Number(own[4])-Number(own[1]))===Math.sign(Number(ext[4])-Number(ext[1])))s.sameDirection++;
  if(v1&&v2)s.lastVolumeRatio=+(v2/v1).toFixed(4);
  this.external.set(label,s);return bps;
 }
 drop(symbol){for(const k of [...this.map.keys()])if(k.startsWith(symbol+'|'))this.map.delete(k)}
 /** Forget one symbol x interval (a stored candle changed after the fact): the next read goes to REST and reseeds. */
 invalidate(symbol,interval){this.map.delete(symbol+'|'+interval)}
 keep(symbols){const live=new Set(symbols);for(const k of [...this.map.keys()]){const s=k.slice(0,k.indexOf('|'));if(!live.has(s))this.map.delete(k)}}
 status(){
  const v=this.verify;
  return {keys:this.map.size,hits:this.hits,misses:{...this.misses},seeded:this.seeded,wsBars:this.wsBars,degraded:this.degraded(),degradedUntil:this.degradedUntil||null,
   ...(this.requireRecentMatches>0?{trusted:this.trusted(),requireRecentMatches:this.requireRecentMatches}:{}),
   verify:{checked:v.checked,matched:v.matched,mismatched:v.mismatched,failed:v.failed,lastMismatch:v.lastMismatch,lastCheckedAt:v.lastCheckedAt},
   crossVenue:Object.fromEntries([...this.external].map(([k,s])=>[k,{n:s.n,meanCloseBps:s.n?+(s.sumCloseBps/s.n).toFixed(2):null,maxCloseBps:+s.maxCloseBps.toFixed(2),
    sameDirectionPct:s.n?+(s.sameDirection/s.n*100).toFixed(1):null,lastVolumeRatio:s.lastVolumeRatio??null,lastAt:s.lastAt}]))};
 }
}

/** Closed candles: the cache first, else the REST read (which also seeds the cache). The REST result is returned
 * unchanged (in-progress candle included, as before); a cache hit returns the `limit - 1` closed candles a REST read
 * of `limit` taken after the close holds. Either way the list carries a non-enumerable .source ('WS' | 'REST'). */
export async function closedCandlesFirst({cache,symbol,interval,limit,rest,now=Date.now()}){
 const hit=cache?cache.closed(symbol,interval,Math.max(1,limit-1),now):null;
 if(hit)return withCandleSource(hit,'WS');
 const rows=await rest(symbol,interval,limit);
 try{cache?.seed(symbol,interval,rows,now)}catch{}
 return withCandleSource(rows,'REST');
}

/** The combined-stream connections for a set of symbols x intervals. */
export class BinanceKlineStream{
 constructor({cache=new KlineCache(),WebSocketImpl=globalThis.WebSocket,url=BINANCE_KLINE_STREAM_URL,intervals=['5m'],enabled=true,
  now=()=>Date.now(),setTimer=(fn,ms)=>{const t=setTimeout(fn,ms);t.unref?.();return t},clearTimer=t=>clearTimeout(t),log=()=>{},
  verify=null,onClosed=null,...opts}={}){
  const o={...KLINE_STREAM_DEFAULTS,...opts};
  o.streamsPerConnection=Math.max(1,Math.min(KLINE_STREAM_LIMITS.maxStreamsPerConnection,Math.round(o.streamsPerConnection)));
  Object.assign(this,{cache,WebSocketImpl,url,intervals:[...new Set(intervals)].filter(i=>intervalMs(i)),enabled,now,setTimer,clearTimer,log,verify,onClosed,o});
  this.symbols=[];this.streamKey='';this.conns=[];this.retiring=[];this.seq=0;
  this.state=enabled?'IDLE':'OFF';this.reason=enabled?null:'KLINE_STREAM_OFF';
  this.openFailures=0;this.reconnects=0;this.rotations=0;this.lastError=null;this.lastClosedAt=null;this.closedBars=0;
  this.blockedUntil=0;this.retryTimer=null;this.watchdog=null;this.verifyPlan=new Map();this.verifyRound=0;
  if(!enabled)cache.disabled=true;
  if(enabled&&typeof WebSocketImpl!=='function'){this.state='OFF';this.reason='NO_WEBSOCKET'}
 }
 #streams(){const out=[];for(const s of this.symbols)for(const i of this.intervals)out.push(`${s.toLowerCase()}@kline_${i}`);return out}
 /** Subscribe exactly these symbols (all configured intervals). Rebuilds the connections only when the set changed. */
 setSymbols(symbols){
  const list=[...new Set((symbols||[]).map(s=>String(s||'').toUpperCase()).filter(s=>/^[A-Z0-9]{2,30}$/.test(s)))].sort();
  this.symbols=list;this.cache.keep([...list,...(this.extraSymbols||[])]);
  const key=this.#streams().join('/');
  if(key===this.streamKey)return false;
  this.streamKey=key;
  if(this.state==='OFF'||this.#blocked())return true;
  this.#rebuild('SYMBOLS');return true;
 }
 /** Symbols whose candles other sockets feed in (ingestEvent) and must not be dropped by keep(). */
 keepAlso(symbols){this.extraSymbols=[...new Set(symbols||[])]}
 #blocked(){return (this.state==='BLOCKED'||this.state==='UNREACHABLE')&&this.now()<this.blockedUntil}
 #rebuild(reason){
  const streams=this.#streams();
  // Make-before-break: the current connections serve until the new ones are open.
  this.retiring.push(...this.conns);this.conns=[];
  if(!streams.length){this.#closeRetiring();this.state='IDLE';return}
  this.state='CONNECTING';this.reason=reason;
  for(let i=0;i<streams.length;i+=this.o.streamsPerConnection)this.conns.push(this.#connect({id:++this.seq,streams:streams.slice(i,i+this.o.streamsPerConnection),attempt:0}));
  const handover=this.setTimer(()=>this.#closeRetiring(),this.o.handoverMs);void handover;
  this.#startWatchdog();
 }
 #closeRetiring(){const old=this.retiring;this.retiring=[];for(const c of old)this.#closeConn(c)}
 #closeConn(c){c.closing=true;if(c.rotateTimer)this.clearTimer(c.rotateTimer);if(c.retryTimer)this.clearTimer(c.retryTimer);try{c.ws?.close()}catch{}}
 #connect(conn){
  conn.closing=false;conn.openedAt=0;conn.lastMessageAt=0;conn.startedAt=this.now();
  let ws;
  try{ws=new this.WebSocketImpl(`${this.url}?streams=${conn.streams.join('/')}`)}
  catch(e){this.lastError=String(e?.message||e).slice(0,160);this.#failed(conn,e);return conn}
  conn.ws=ws;
  ws.addEventListener('open',()=>{
   if(conn.closing)return;
   conn.openedAt=this.now();conn.lastMessageAt=conn.openedAt;this.openFailures=0;
   if(this.state!=='OPEN'){this.state='OPEN';this.reason=null}
   if(conn.attempt)this.reconnects++;
   conn.stableTimer=this.setTimer(()=>{conn.attempt=0},this.o.stableMs);
   conn.rotateTimer=this.setTimer(()=>this.#rotate(conn),this.o.rotateMs);
   if(this.conns.every(c=>c.openedAt))this.#closeRetiring();
  });
  ws.addEventListener('message',e=>{if(!conn.closing){conn.lastMessageAt=this.now();this.handleMessage(e.data)}});
  ws.addEventListener('error',e=>{this.lastError=String(e?.message||e?.error?.message||'WEBSOCKET_ERROR').slice(0,160)});
  ws.addEventListener('close',e=>{
   if(conn.closing)return;
   if(conn.stableTimer)this.clearTimer(conn.stableTimer);if(conn.rotateTimer)this.clearTimer(conn.rotateTimer);
   this.#failed(conn,e);
  });
  return conn;
 }
 #failed(conn,e){
  if(conn.closing)return;
  const text=String(e?.reason||e?.message||this.lastError||'');
  if(!conn.openedAt){
   this.openFailures++;
   // A refused handshake: Node's WebSocket does not expose the HTTP status, so a 451/403 shows only in the text, or
   // through noteHttpStatus() from the REST reads; else several failed opens in a row.
   if(/\b(451|403)\b/.test(text))return this.noteHttpStatus(Number(text.match(/\b(451|403)\b/)[1]));
   if(this.openFailures>=this.o.maxOpenFailures)return this.#suspend('UNREACHABLE','WS_OPEN_FAILED_'+this.openFailures);
  }
  if(this.conns.includes(conn)&&this.state==='OPEN'&&!this.conns.some(c=>c!==conn&&c.openedAt))this.state='CONNECTING';
  const delay=Math.min(this.o.maxBackoffMs,this.o.backoffMs*2**Math.min(conn.attempt,16));
  conn.attempt++;
  conn.retryTimer=this.setTimer(()=>{if(this.conns.includes(conn)&&!this.#blocked())this.#connect(conn)},delay);
 }
 #rotate(conn){
  if(!this.conns.includes(conn)||conn.closing)return;
  // Before Binance's 24 h cut: open a replacement with the same streams, close the old one once it is open.
  this.rotations++;
  const fresh=this.#connect({id:++this.seq,streams:conn.streams,attempt:0});
  this.conns[this.conns.indexOf(conn)]=fresh;this.retiring.push(conn);
  this.setTimer(()=>this.#closeRetiring(),this.o.handoverMs);
 }
 #suspend(state,reason){
  this.state=state;this.reason=reason;this.blockedUntil=this.now()+this.o.blockedRetryMs;
  for(const c of [...this.conns,...this.retiring])this.#closeConn(c);this.retiring=[];
  this.log(`[KLINE_STREAM] ${state} ${reason}: REST only until ${new Date(this.blockedUntil).toISOString()}`);
  if(this.retryTimer)this.clearTimer(this.retryTimer);
  this.retryTimer=this.setTimer(()=>{this.retryTimer=null;this.openFailures=0;if(this.state===state){this.state='IDLE';this.#rebuild('RETRY_AFTER_'+state)}},this.o.blockedRetryMs);
 }
 /** The exchange refused a read (REST or WebSocket) with 451/403: REST only for blockedRetryMs. */
 noteHttpStatus(status){
  if(status!==451&&status!==403)return false;
  if(this.state==='OFF'||this.#blocked())return false;
  this.#suspend('BLOCKED','HTTP_'+status);return true;
 }
 #startWatchdog(){
  if(this.watchdog)return;
  const tick=()=>{
   this.watchdog=this.setTimer(tick,this.o.watchdogMs);
   const now=this.now();
   for(const c of this.conns)if(c.openedAt&&!c.closing&&now-c.lastMessageAt>this.o.idleMs){
    this.lastError='IDLE_'+Math.round((now-c.lastMessageAt)/1000)+'S';
    // Close and reconnect this connection (its candles come from REST until the cache is current again).
    c.closing=true;try{c.ws?.close()}catch{}
    const fresh=this.#connect({id:++this.seq,streams:c.streams,attempt:1});this.conns[this.conns.indexOf(c)]=fresh;
   }
  };
  this.watchdog=this.setTimer(tick,this.o.watchdogMs);
 }
 /** Raw socket text (combined {stream,data} or a bare event). In-progress updates are skipped without parsing. */
 handleMessage(raw){
  const text=typeof raw==='string'?raw:Buffer.isBuffer(raw)?raw.toString('utf8'):raw instanceof ArrayBuffer?Buffer.from(raw).toString('utf8'):String(raw??'');
  if(!text.includes('"x":true'))return false;
  let msg;try{msg=JSON.parse(text)}catch{return false}
  return this.ingestEvent(msg.data||msg);
 }
 /** A parsed kline event (from these sockets or from another socket the server already runs). Closed candles only. */
 ingestEvent(msg){
  const k=msg?.k;
  if(msg?.e!=='kline'||!k||k.x!==true||!msg.s)return false;
  const symbol=String(msg.s).toUpperCase(),interval=String(k.i);
  if(!intervalMs(interval)||this.state==='OFF'&&this.reason==='KLINE_STREAM_OFF')return false;
  const row=klineRowFromStream(k);
  // A candle that has not ended yet is never stored (a clock-skewed or malformed event).
  if(!(Number(row[6])<this.now()+2000))return false;
  if(!this.cache.ingest(symbol,interval,row))return false;
  this.closedBars++;this.lastClosedAt=this.now();
  try{this.onClosed?.({symbol,interval,row,receivedAt:this.lastClosedAt,eventTime:Number(msg.E)||null})}catch{}
  this.#planVerify(interval,row);
  return true;
 }
 #planVerify(interval,row){
  if(typeof this.verify!=='function')return;
  const t=Number(row[0]);if(this.verifyPlan.get(interval)===t)return;
  this.verifyPlan.set(interval,t);
  this.setTimer(()=>void this.#verifyNow(interval,t),this.o.verifyDelayMs);
 }
 async #verifyNow(interval,openTime){
  // One symbol per interval and close, rotating over those that have this candle.
  const have=[];for(const [k,e] of this.cache.map){const [s,i]=k.split('|');if(i===interval&&Number(e.rows.at(-1)?.[0])===openTime&&e.ws.has(openTime))have.push(s)}
  if(!have.length)return;have.sort();
  const symbol=have[this.verifyRound++%have.length];
  const own=this.cache.map.get(symbol+'|'+interval)?.ws.get(openTime);if(!own)return;
  try{
   const rows=await this.verify(symbol,interval,openTime);
   const ref=(Array.isArray(rows)?rows:[]).find(r=>Number(r?.[0])===openTime);
   if(!ref){this.cache.noteCheckFailed();return}
   const c=compareKlineRows(own,ref);this.cache.noteCheck({symbol,interval,openTime,equal:c.equal,fields:c.fields});
   if(!c.equal)this.log(`[KLINE_STREAM] verify mismatch ${symbol} ${interval} ${openTime}: ${c.fields.join(',')}`);
  }catch{this.cache.noteCheckFailed()}
 }
 stop(){
  for(const c of [...this.conns,...this.retiring])this.#closeConn(c);this.conns=[];this.retiring=[];
  if(this.watchdog)this.clearTimer(this.watchdog);this.watchdog=null;if(this.retryTimer)this.clearTimer(this.retryTimer);this.retryTimer=null;
  if(this.state!=='OFF')this.state='IDLE';
 }
 status(){
  return {enabled:this.enabled,state:this.state,reason:this.reason,url:this.url,intervals:this.intervals,symbols:this.symbols.length,
   streams:this.symbols.length*this.intervals.length,connections:this.conns.length,openConnections:this.conns.filter(c=>c.openedAt&&!c.closing).length,
   streamsPerConnection:this.o.streamsPerConnection,closedBars:this.closedBars,lastClosedAt:this.lastClosedAt,reconnects:this.reconnects,rotations:this.rotations,
   openFailures:this.openFailures,blockedUntil:this.blockedUntil||null,lastError:this.lastError,cache:this.cache.status()};
 }
}
