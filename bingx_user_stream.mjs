// BingX USDT-M perpetual user data stream for the REAL account's trade alerts (user 2026-12-05 17:22 "텔레그램에서 매매
// 실시간으로 알림오는 거 더 실시간으로 오면 좋겠어 너무 느려 1분 전 상황을 알려주면 안되지", 17:53 "진행").
//
// Read only, alert acceleration only: it never sends an order, and the ledgers and settlements keep their own sources
// (position snapshots, fill history, income). When the stream is down, the 3 s position polling still sends every alert.
//
// Official BingX API (swap V2 "Websocket Account Data"; see BingX API docs and the BingX-API/api-ai-skills
// bingx-swap-ws-account skill):
//  - listenKey: POST /openApi/user/auth/userDataStream (valid 60 min), PUT with listenKey extends it 60 min (every 30 min
//    recommended), DELETE closes it. Requests go through the signed real-account client (live_clients.mjs), whose keys
//    stay inside it; the listenKey itself is kept in memory only and never logged, reported or saved.
//  - wss://open-api-swap.bingx.com/swap-market?listenKey=... ; every event is pushed without a subscription.
//  - Messages are GZIP-compressed; the server sends "Ping" and expects "Pong".
//  - Events: listenKeyExpired, ACCOUNT_UPDATE (a.B balances, a.P positions), ORDER_TRADE_UPDATE (order in o: s symbol,
//    c clientOrderId, i orderId, S side, o type, q quantity, ap average price, x execution type, X status, n commission,
//    T time, ps position side, rp realized profit, z cumulative filled quantity), ACCOUNT_CONFIG_UPDATE.
// The exact meaning of n / rp (per execution or cumulative, rp with or without the fee) is not confirmed from the official
// documents (review 2026-12-05). So a close's realized P&L and commission never come from the stream: the ledger always
// reads the order (GET order, whole-order profit and commission) for them, as for REST fills. n is used only as the fee of
// an opening fill (entry / add alert), read as BingX's signed commission (negative = paid) and only when the order filled
// in one observed step on one connection; that meaning is unconfirmed too. Every field is checked; a malformed message
// is counted and ignored.
//
// Timing (review 2026-12-05, coordinator decision): the stream only decides WHEN the positions are read
// (createFastTradeCycle), never earlier than the 3 s polling's safety margins: the first read starts at fill time + 1.05 s,
// and a confirming second read at least 1 s after the previous read. Alerts go out about 1.5-2.5 s after the fill.
import {gunzipSync} from 'node:zlib';

export const BINGX_USER_STREAM_URL='wss://open-api-swap.bingx.com/swap-market';
const TERMINAL=new Set(['FILLED','CANCELED','CANCELLED','EXPIRED']);
const num=v=>v===null||v===undefined||String(v).trim()===''?null:Number.isFinite(Number(v))?Number(v):null;
// 19-digit order ids (> 2^53) stay exact strings before JSON.parse (as bingx_market.mjs keepBigIds).
const keepIds=text=>text.replace(/("(?:i|orderId|orderID|t|tradeId)"\s*:\s*)(-?\d{16,})(?=\s*[,}\]])/g,'$1"$2"');
const msTime=v=>{const n=num(v);return n>0?(n>=1e9&&n<1e11?n*1000:n):null};
const code=e=>{const c=String(e?.code??e?.message??'');return /^[A-Z][A-Z_0-9]{1,47}$/.test(c)?c:'FAILED'};

/** One raw frame -> text, or null. Binary frames are gunzipped when they carry the GZIP magic bytes. */
export function decodeStreamFrame(data){
 if(typeof data==='string')return data.length<=2_000_000?data:null;
 let buf=null;
 if(data instanceof ArrayBuffer)buf=Buffer.from(data);
 else if(ArrayBuffer.isView(data))buf=Buffer.from(data.buffer,data.byteOffset,data.byteLength);
 if(!buf||buf.length>1_000_000)return null;
 if(buf.length>=2&&buf[0]===0x1f&&buf[1]===0x8b){try{return gunzipSync(buf,{maxOutputLength:2_000_000}).toString('utf8')}catch{return null}}
 return buf.toString('utf8');
}

/** Order events -> one fill per finished order (FILLED, or CANCELED / EXPIRED after a partial fill). Partial fills of
 * one order are merged: quantity z (cumulative), price ap (average). P&L / fee only when the order filled in one step
 * and its first event was seen (a NEW event, or a MARKET order), else null.
 * session: the connection the event came on. Events of an order seen on two connections may have a gap (fills while
 * the socket was down), and a quantity increase on an event that is not a trade execution (x other than TRADE) means
 * trade events were missed: in both cases the one observed step is not the whole order, so its n / rp (which may be
 * the last execution only) are not used (review 2026-12-05). */
export function createOrderFillTracker({max=2000}={}){
 const orders=new Map();
 return {
  size:()=>orders.size,
  ingest(o,{eventAt=null,receivedAt,session=0}){
   if(!o||typeof o!=='object')return {ignored:'BAD_ORDER'};
   const symbol=typeof o.s==='string'?o.s.trim().toUpperCase():'',orderId=o.i==null?'':String(o.i).trim();
   const side=String(o.S??'').toUpperCase(),status=String(o.X??'').toUpperCase(),z=num(o.z);
   if(!/^[A-Z0-9]{1,30}-[A-Z0-9]{1,12}$/.test(symbol)||!/^[0-9A-Za-z_-]{1,40}$/.test(orderId)||!['BUY','SELL'].includes(side)||!status||z===null||z<0)return {ignored:'BAD_ORDER'};
   let st=orders.get(orderId);
   if(!st){st={symbol,side,lastZ:0,steps:0,sawStart:false,emitted:false,rp:null,n:null,positionSide:null,clientOrderId:null,type:null,session,gap:false};orders.set(orderId,st);
    while(orders.size>max)orders.delete(orders.keys().next().value)}
   if(st.symbol!==symbol||st.side!==side)return {ignored:'ORDER_MISMATCH'};
   if(st.session!==session)st.gap=true;
   if(z===0&&!TERMINAL.has(status))st.sawStart=true;
   const tol=Math.max(1e-12,z*1e-9);
   if(z>st.lastZ+tol){st.steps++;st.lastZ=z;st.rp=num(o.rp);st.n=num(o.n);
    const x=typeof o.x==='string'?o.x.trim().toUpperCase():'';if(x&&x!=='TRADE')st.gap=true}
   const ps=String(o.ps??'').toUpperCase();if(['LONG','SHORT','BOTH'].includes(ps))st.positionSide=ps;
   if(typeof o.c==='string'&&o.c.trim())st.clientOrderId=o.c.trim().slice(0,64);
   if(typeof o.o==='string')st.type=o.o.toUpperCase();
   const ap=num(o.ap),T=msTime(o.T),E=msTime(eventAt);
   if(ap>0)st.ap=ap;
   if(T)st.at=T;else if(E&&!st.at)st.at=E;
   if(!TERMINAL.has(status)||st.emitted||!(st.lastZ>0))return {fill:null};
   if(!(st.ap>0))return {ignored:'NO_AVERAGE_PRICE'};
   st.emitted=true;
   const single=st.steps===1&&!st.gap&&(st.sawStart||st.type==='MARKET');
   // A positive commission would be a rebate or a different sign convention: not trusted, the ledger reads the order.
   const fee=single&&st.n!==null&&st.n<=0?st.n:null,pnl=single&&fee!==null?st.rp:null;
   return {fill:{orderId,clientOrderId:st.clientOrderId,symbol,side,positionSide:st.positionSide,status,qty:st.lastZ,price:st.ap,
    at:st.at??receivedAt,pnl,fee,single,receivedAt}};
  },
 };
}

/** The stream: listenKey -> WebSocket -> fills (onFill) and position changes (onPositionChange). Reconnects with an
 * exponential back-off, renews the key every keepaliveMs, issues a new key after listenKeyExpired or a failed renewal,
 * and reconnects when nothing arrives for idleMs. status() has no key and no URL. */
export class BingxUserStream{
 constructor({client,WebSocketImpl=globalThis.WebSocket,url=BINGX_USER_STREAM_URL,now=()=>Date.now(),log=()=>{},onFill=()=>{},onPositionChange=()=>{},
  setTimer=(fn,ms)=>{const t=setTimeout(fn,ms);t.unref?.();return t},clearTimer=t=>clearTimeout(t),
  keepaliveMs=30*60000,keyMaxAgeMs=50*60000,idleMs=60000,backoffMs=1000,maxBackoffMs=60000,stableMs=60000}={}){
  Object.assign(this,{client,WebSocketImpl,url,now,log,onFill,onPositionChange,setTimer,clearTimer,keepaliveMs,keyMaxAgeMs,idleMs,backoffMs,maxBackoffMs,stableMs});
  this.tracker=createOrderFillTracker();
  this.ws=null;this.key=null;this.keyAt=0;this.timers={};this.attempts=0;this.running=false;this.generation=0;
  this.st={state:'OFF',connectedAt:null,lastMessageAt:null,lastFillAt:null,reconnects:0,listenKeyIssued:0,listenKeyRenewals:0,
   listenKeyRenewFailures:0,fills:0,positionUpdates:0,ignored:0,lastError:null,lastErrorAt:null,nextRetryAt:null};
 }
 start(){
  if(this.running)return;
  if(typeof this.client?.createListenKey!=='function'||typeof this.WebSocketImpl!=='function'){
   this.st.state='DISABLED';this.st.lastError=typeof this.WebSocketImpl!=='function'?'NO_WEBSOCKET':'NO_CLIENT';return;
  }
  this.running=true;void this.#connect();
 }
 stop(){
  this.running=false;this.generation++;
  for(const k of Object.keys(this.timers))this.#clear(k);
  this.#closeSocket();this.st.state='OFF';
  const key=this.key;this.key=null;
  if(key&&typeof this.client?.deleteListenKey==='function')void this.client.deleteListenKey(key).catch(()=>{});
 }
 status(){return {enabled:true,...this.st,connected:this.st.state==='OPEN'}}
 #clear(name){if(this.timers[name]){this.clearTimer(this.timers[name]);delete this.timers[name]}}
 #timer(name,fn,ms){this.#clear(name);this.timers[name]=this.setTimer(()=>{delete this.timers[name];fn()},ms)}
 #closeSocket(){
  const ws=this.ws;this.ws=null;
  if(ws){ws.onopen=ws.onmessage=ws.onclose=ws.onerror=null;try{ws.close()}catch{}}
 }
 #error(c){this.st.lastError=c;this.st.lastErrorAt=this.now()}
 async #connect(){
  if(!this.running)return;
  const gen=++this.generation;
  this.st.state='CONNECTING';this.st.nextRetryAt=null;
  if(!this.key||this.now()-this.keyAt>=this.keyMaxAgeMs){
   try{this.key=await this.client.createListenKey();this.keyAt=this.now();this.st.listenKeyIssued++}
   catch(e){if(gen!==this.generation)return;this.key=null;return this.#fail('LISTEN_KEY_'+code(e))}
   if(gen!==this.generation||!this.running)return;
  }
  let ws;
  try{ws=new this.WebSocketImpl(`${this.url}?listenKey=${encodeURIComponent(this.key)}`)}
  catch{return this.#fail('SOCKET_CREATE_FAILED')}
  this.ws=ws;
  try{ws.binaryType='arraybuffer'}catch{}
  ws.onopen=()=>{
   if(gen!==this.generation)return;
   this.st.state='OPEN';this.st.connectedAt=this.now();
   this.#timer('stable',()=>{this.attempts=0},this.stableMs);
   this.#watch(gen);
   // Counted from the key's issue / last renewal, not from this connection: a key kept across a reconnect (up to
   // keyMaxAgeMs old) is renewed before its 60 min validity ends (review 2026-12-05).
   this.#timer('keepalive',()=>void this.#keepalive(gen),Math.max(1000,this.keepaliveMs-Math.max(0,this.now()-this.keyAt)));
  };
  ws.onmessage=ev=>{if(gen===this.generation)void this.#message(ev?.data,gen)};
  ws.onerror=()=>{if(gen===this.generation)this.#fail('SOCKET_ERROR')};
  ws.onclose=()=>{if(gen===this.generation)this.#fail('SOCKET_CLOSED')};
 }
 #watch(gen){
  this.#timer('idle',()=>{
   if(gen!==this.generation)return;
   const last=this.st.lastMessageAt>this.st.connectedAt?this.st.lastMessageAt:this.st.connectedAt;
   if(this.now()-last>=this.idleMs)return this.#fail('IDLE_TIMEOUT');
   this.#watch(gen);
  },Math.max(1000,Math.floor(this.idleMs/2)));
 }
 async #keepalive(gen){
  if(gen!==this.generation||!this.running||!this.key)return;
  try{await this.client.extendListenKey(this.key);if(gen!==this.generation)return;this.keyAt=this.now();this.st.listenKeyRenewals++;
   this.#timer('keepalive',()=>void this.#keepalive(gen),this.keepaliveMs)}
  catch(e){if(gen!==this.generation)return;this.st.listenKeyRenewFailures++;this.key=null;this.#fail('LISTEN_KEY_EXTEND_'+code(e))}
 }
 #fail(reason){
  this.generation++;
  for(const k of ['idle','keepalive','stable','retry'])this.#clear(k);
  this.#closeSocket();this.#error(reason);
  if(reason==='LISTEN_KEY_EXPIRED')this.key=null;
  if(!this.running){this.st.state='OFF';return}
  this.attempts++;this.st.reconnects++;
  const delay=Math.min(this.maxBackoffMs,this.backoffMs*2**Math.min(16,this.attempts-1));
  this.st.state='BACKOFF';this.st.nextRetryAt=this.now()+delay;
  this.log(`[REAL STREAM] ${reason} · retry in ${Math.round(delay/1000)}s`);
  this.#timer('retry',()=>void this.#connect(),delay);
 }
 async #message(data,gen){
  let raw=data;
  if(raw&&typeof raw==='object'&&typeof raw.arrayBuffer==='function'&&!(raw instanceof ArrayBuffer)&&!ArrayBuffer.isView(raw)){try{raw=await raw.arrayBuffer()}catch{raw=null}}
  if(gen!==this.generation)return;
  const receivedAt=this.now();
  const text=decodeStreamFrame(raw);
  if(text===null){this.st.ignored++;return}
  this.st.lastMessageAt=receivedAt;
  const trimmed=text.trim();
  if(/^ping$/i.test(trimmed)){try{this.ws?.send('Pong')}catch{}return}
  let msg;try{msg=JSON.parse(keepIds(trimmed))}catch{this.st.ignored++;return}
  if(!msg||typeof msg!=='object'||Array.isArray(msg)){this.st.ignored++;return}
  if(msg.ping!==undefined){try{this.ws?.send(JSON.stringify({pong:msg.ping}))}catch{}return}
  const type=String(msg.e??'');
  if(type==='listenKeyExpired')return this.#fail('LISTEN_KEY_EXPIRED');
  if(type==='ORDER_TRADE_UPDATE'||type==='TRADE_UPDATE'){
   const r=this.tracker.ingest(msg.o,{eventAt:msg.E,receivedAt,session:gen});
   if(r.ignored){this.st.ignored++;return}
   if(r.fill){this.st.fills++;this.st.lastFillAt=receivedAt;try{this.onFill(r.fill)}catch{this.log('[REAL STREAM] fill handler failed')}}
   return;
  }
  if(type==='ACCOUNT_UPDATE'){
   const P=msg.a?.P;
   if(Array.isArray(P)&&P.length){this.st.positionUpdates++;try{this.onPositionChange({at:receivedAt,eventAt:msTime(msg.E)})}catch{}}
   return;
  }
  // ACCOUNT_CONFIG_UPDATE and anything else: only the heartbeat counts.
 }
}

/** Stream-triggered position reads for the real-account trade alerts (server.mjs), at the same safety margins as the
 * 3 s polling (review 2026-12-05, coordinator decision; the settlement rules in manual_ledger.mjs stay as they are):
 *  - the first fresh read starts no earlier than fill time + firstReadDelayMs (1.05 s), the fill time being the venue's T
 *    never later than the local receipt. A partial close read sooner puts the manual record's sizeSinceAt within the
 *    settlement's 1 s margin (manual_ledger #settleOne `closing`), and that reduction's REALIZED_PNL would then pass for
 *    the final close's income; a read right after a fill may also still show the position before it;
 *  - a confirming read (a new manual lane seen once, a position missing once) starts at least confirmGapMs (1 s) after
 *    the previous read completed, so a brief venue glitch is not taken for a new or a closed position.
 * trigger({fillAt, receivedAt}): fillAt the fill (or ACCOUNT_UPDATE event) time, receivedAt when it was heard of. One
 * cycle at a time; a trigger during a cycle is covered by a read that starts at or after its own earliest read time,
 * else it adds a round (at most maxRounds per cycle). snapshot(freshAfter) must give a read started at or after
 * freshAfter (venue_positions.mjs). Never throws. */
export function createFastTradeCycle({snapshot,ledger,now=()=>Date.now(),sleep=ms=>new Promise(r=>setTimeout(r,ms)),
 firstReadDelayMs=1050,confirmGapMs=1000,maxRounds=4,log=()=>{}}){
 let running=null,again=null;
 const until=async t=>{const ms=t-now();if(ms>0)await sleep(ms)};
 const earliest=({fillAt,receivedAt})=>{
  const heard=Number.isFinite(receivedAt)&&receivedAt>0?receivedAt:now(),fill=Number.isFinite(fillAt)&&fillAt>0?Math.min(fillAt,heard):heard;
  return Math.max(fill+firstReadDelayMs,heard);
 };
 const read=async()=>{
  const start=now();if(again!=null&&again<=start)again=null; // a trigger whose earliest read time has come: covered
  const s=await snapshot(start);ledger.observe(s);return s;
 };
 const run=()=>{
  running=(async()=>{
   for(let round=0;round<maxRounds&&again!=null;round++){
    await until(again);
    const s=await read();
    if(ledger.awaitingConfirmRead()){
     // The read that left the lane unconfirmed is the ledger's last distinct read (or this one).
     const last=Math.max(Number(s?.venuePositionsAt)||0,Number(ledger.lastReadAt)||0);
     await until((last>0?last:now())+confirmGapMs);
     await read();
    }
    await ledger.settleNotifications({fast:true});
   }
  })().catch(e=>log('[REAL STREAM] cycle',e?.code||e?.message)).finally(()=>{running=null;if(again!=null)run()});
  return running;
 };
 return {
  busy:()=>running!==null,
  trigger(t={}){
   const at=earliest(t);
   again=again==null?at:Math.max(again,at);
   return running??run();
  },
 };
}
