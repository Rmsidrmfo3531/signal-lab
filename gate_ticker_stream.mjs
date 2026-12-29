// Gate.io 실시간 표시가격 (user 2026-12-12 20:57 KST "실시간으로 빠르고 정확하게 판단해서 텔레그램에 보낼 수 있도록 개선해",
// after "서로 안맞는데 너무?" on the 1-min position summary vs the Gate.io app). The summary read the positions and the
// public tickers about 3 s before :00 over REST, so its profit and ROI were a few seconds old when sent, and a fast coin
// (RITUAL) could be far from what the app showed at the same moment. This module keeps the mark price of every contract
// the account holds from Gate.io's public futures WebSocket, so the figures are worked out at the instant of the send.
//
// Official source (Gate.io Futures WebSocket v4, gate.com/docs/developers/futures/ws/en/, read 2026-12-12):
//  - wss://fx-ws.gateio.ws/v4/ws/usdt (USDT-settled; no authentication for futures.tickers).
//  - Request {"time":<s>,"channel":"futures.tickers","event":"subscribe"|"unsubscribe","payload":["BTC_USDT",...]}.
//  - Push {"channel":"futures.tickers","event":"update","result":[{"contract","last","mark_price","index_price",...}]}
//    (result may also be a single object in older pushes; both are read).
//  - Application ping {"time":<s>,"channel":"futures.ping"} -> futures.pong; the server's protocol pings are answered by
//    Node's WebSocket itself. Push cadence and connection limits are not documented: one connection, a few contracts,
//    and a watchdog that reconnects a quiet line.
// Display only: no order, size, stop, score or limit is read or changed here. GATE_TICKER_STREAM=off: no socket, the
// summary uses the REST tickers exactly as before.

import {watchGateSocket} from './gate_stream_watch.mjs';
export const GATE_TICKER_STREAM_URL='wss://fx-ws.gateio.ws/v4/ws/usdt';
export const GATE_TICKER_STREAM_DEFAULTS=Object.freeze({connectMs:10000,pingMs:15000,idleMs:45000,dataIdleMs:120000,watchdogMs:5000,backoffMs:1000,maxBackoffMs:60000,freshMs:15000});
const off=v=>['off','false','0','no'].includes(String(v??'').trim().toLowerCase());
export const gateTickerStreamEnabled=(env=process.env)=>!off(env.GATE_TICKER_STREAM);

const pos=v=>{const n=Number(v);return Number.isFinite(n)&&n>0?n:null};
/** BTC-USDT / BTCUSDT / BTC_USDT -> BTC_USDT (Gate's contract name), or null. */
export function gateContractOf(sym){
 const s=String(sym||'').toUpperCase().trim();
 if(/^[A-Z0-9]{1,30}_USDT$/.test(s))return s;
 if(/^[A-Z0-9]{1,30}-USDT$/.test(s))return s.replace('-','_');
 if(/^[A-Z0-9]{1,30}USDT$/.test(s))return s.slice(0,-4)+'_USDT';
 return null;
}

export class GateTickerStream{
 constructor({WebSocketImpl=globalThis.WebSocket,url=GATE_TICKER_STREAM_URL,enabled=true,now=()=>Date.now(),onTick=null,
  setTimer=(fn,ms)=>{const t=setTimeout(fn,ms);t.unref?.();return t},clearTimer=t=>clearTimeout(t),log=()=>{},...opts}={}){
  Object.assign(this,{WebSocketImpl,url,enabled,now,onTick:typeof onTick==='function'?onTick:null,setTimer,clearTimer,log,o:{...GATE_TICKER_STREAM_DEFAULTS,...opts}});
  this.contracts=new Set();this.subscribed=new Set();this.marks=new Map();
  this.ws=null;this.openedAt=0;this.lastMessageAt=0;this.attempt=0;this.retryTimer=null;this.pingTimer=null;this.watchdog=null;
  this.c={opens:0,reconnects:0,openFailures:0,connectTimeouts:0,pushes:0,updates:0,badFrames:0,subErrors:0};
  this.lastError=null;this.lastErrorAt=null;
  this.state=enabled?'IDLE':'OFF';this.reason=enabled?null:'GATE_TICKER_STREAM_OFF';
  if(enabled&&typeof WebSocketImpl!=='function'){this.state='OFF';this.reason='NO_WEBSOCKET'}
 }
 /** Watch exactly these contracts (any symbol form). Opens the socket on the first one, closes it when none is left. */
 setContracts(symbols){
  const next=new Set();for(const s of symbols||[]){const c=gateContractOf(s);if(c)next.add(c)}
  const same=next.size===this.contracts.size&&[...next].every(c=>this.contracts.has(c));
  this.contracts=next;
  for(const c of [...this.marks.keys()])if(!next.has(c))this.marks.delete(c);
  if(this.state==='OFF')return false;
  if(!next.size){this.#close('NO_CONTRACTS');return !same}
  if(!this.ws&&!this.retryTimer){this.#connect();return !same}
  if(this.openedAt)this.#resubscribe();
  return !same;
 }
 #send(msg){
  const ws=this.ws;
  if(!ws||this.state!=='OPEN')return false;
  try{ws.send(JSON.stringify({time:Math.floor(this.now()/1000),...msg}));return this.ws===ws}
  catch(e){if(this.ws===ws)this.#retry(ws,e);return false}
 }
 #resubscribe(){
  const add=[...this.contracts].filter(c=>!this.subscribed.has(c)),drop=[...this.subscribed].filter(c=>!this.contracts.has(c));
  if(drop.length&&this.#send({channel:'futures.tickers',event:'unsubscribe',payload:drop}))for(const c of drop)this.subscribed.delete(c);
  if(add.length&&this.#send({channel:'futures.tickers',event:'subscribe',payload:add}))for(const c of add)this.subscribed.add(c);
 }
 #error(e){this.lastError=String(e?.message||e?.reason||e?.type||e||'WEBSOCKET_ERROR').slice(0,160);this.lastErrorAt=this.now()}
 #connect(){
  this.retryTimer=null;
  if(this.state==='OFF'||!this.contracts.size)return;
  this.openedAt=0;this.subscribed=new Set();this.state='CONNECTING';
  let ws;
  try{ws=new this.WebSocketImpl(this.url)}catch(e){this.#retry(ws,e);return}
  this.ws=ws;
  this.cancelOpening=watchGateSocket(ws,this,this,e=>this.#retry(ws,e));
  ws.addEventListener('open',()=>{
   if(this.ws!==ws)return;
   this.openedAt=this.now();this.lastMessageAt=this.openedAt;this.c.opens++;if(this.attempt)this.c.reconnects++;this.attempt=0;
   this.state='OPEN';this.reason=null;this.lastDataAt=null;
   this.#resubscribe();
   this.#startTimers();
  });
  ws.addEventListener('message',e=>{if(this.ws===ws){this.lastMessageAt=this.now();this.handleMessage(e.data)}});
 }
 #retry(ws,e){
  this.cancelOpening?.();
  if(this.state==='CONNECTING')this.c.openFailures++;
  if(e==='CONNECT_TIMEOUT')this.c.connectTimeouts++;
  if(e)this.#error(e);
  if(this.ws===ws||ws===undefined){this.ws=null;this.openedAt=0;this.subscribed=new Set()}
  try{ws?.close()}catch{}
  // Marks from a line that is gone are not live any more: the summary falls back to REST for them.
  this.marks.clear();
  if(this.state==='OFF'||!this.contracts.size){this.state=this.state==='OFF'?'OFF':'IDLE';return}
  this.state='RECONNECTING';
  const delay=Math.min(this.o.maxBackoffMs,this.o.backoffMs*2**Math.min(this.attempt,16));this.attempt++;
  if(this.retryTimer)this.clearTimer(this.retryTimer);
  this.retryTimer=this.setTimer(()=>this.#connect(),delay);
 }
 #close(reason){
  this.cancelOpening?.();
  const ws=this.ws;this.ws=null;this.openedAt=0;this.subscribed=new Set();this.marks.clear();
  if(this.retryTimer){this.clearTimer(this.retryTimer);this.retryTimer=null}
  try{ws?.close()}catch{}
  if(this.state!=='OFF'){this.state='IDLE';this.reason=reason}
 }
 #startTimers(){
  if(!this.pingTimer){const ping=()=>{this.pingTimer=this.setTimer(ping,this.o.pingMs);if(this.openedAt)this.#send({channel:'futures.ping'})};this.pingTimer=this.setTimer(ping,this.o.pingMs)}
  if(!this.watchdog){
   const tick=()=>{
    this.watchdog=this.setTimer(tick,this.o.watchdogMs);
    const ws=this.ws;
    if(ws&&this.openedAt&&this.now()-this.lastMessageAt>this.o.idleMs){this.#error('IDLE_'+Math.round((this.now()-this.lastMessageAt)/1000)+'S');this.#retry(ws)}
    // A responsive ping channel alone does not mean we are receiving prices.
    else if(ws&&this.openedAt&&this.now()-(this.lastDataAt??this.openedAt)>this.o.dataIdleMs)this.#retry(ws,'NO_TICKER_DATA');
   };
   this.watchdog=this.setTimer(tick,this.o.watchdogMs);
  }
 }
 /** Raw socket text. Ticker updates fill the marks; anything else (pong, subscribe acks, errors) is counted. */
 handleMessage(raw){
  const text=typeof raw==='string'?raw:Buffer.isBuffer(raw)?raw.toString('utf8'):raw instanceof ArrayBuffer?Buffer.from(raw).toString('utf8'):String(raw??'');
  let m;try{m=JSON.parse(text)}catch{this.c.badFrames++;return 0}
  if(m?.error){this.c.subErrors++;this.#error(m.error?.message||JSON.stringify(m.error));return 0}
  if(m?.channel!=='futures.tickers'||m?.event!=='update')return 0;
  this.c.pushes++;
  const rows=Array.isArray(m.result)?m.result:m.result&&typeof m.result==='object'?[m.result]:[];
  let n=0;const at=this.now();
  for(const r of rows){
   const c=gateContractOf(r?.contract);if(!c||!this.contracts.has(c))continue;
   const mark=pos(r.mark_price),last=pos(r.last);if(!mark&&!last)continue;
   // A push that has only one of the two keeps the other only for as long as that one is fresh itself: an old traded price never goes on under a new time.
   const prev=this.marks.get(c),keep=(v,t)=>v&&at-t<=this.o.freshMs?v:null;
   const nextMark=mark??keep(prev?.mark,prev?.markAt),nextLast=last??keep(prev?.last,prev?.lastAt);
   this.marks.set(c,{mark:nextMark,last:nextLast,at,markAt:mark?at:prev?.markAt??null,lastAt:last?at:prev?.lastAt??null,exchangeAt:Number(r.t)||null});n++;
   if(this.onTick){try{this.onTick({symbol:c.replace(/_USDT$/,'USDT'),contract:c,mark:nextMark,last:nextLast,at})}catch{}}
  }
  if(n)this.lastDataAt=at;
  this.c.updates+=n;
  return n;
 }
 /** Mark prices received within maxAgeMs on the open line, keyed like gateTickerMarks (BTC-USDT): {mark, at}. */
 freshMarks(maxAgeMs=this.o.freshMs){
  const out=new Map(),t=this.now();
  if(!this.openedAt)return out;
  for(const [c,v] of this.marks)if(v.mark&&t-v.markAt<=maxAgeMs)out.set(c.replace(/_USDT$/,'-USDT'),{mark:v.mark,at:v.markAt});
  return out;
 }
 stop(){
  this.#close('STOPPED');
  if(this.pingTimer){this.clearTimer(this.pingTimer);this.pingTimer=null}
  if(this.watchdog){this.clearTimer(this.watchdog);this.watchdog=null}
 }
 status(){
  const t=this.now(),ages=[...this.marks.values()].map(v=>t-v.at);
  return {enabled:this.enabled,state:this.state,reason:this.reason,url:this.url,contracts:this.contracts.size,subscribed:this.subscribed.size,
   live:this.freshMarks().size,oldestMarkAgeMs:ages.length?Math.max(...ages):null,openedAt:this.openedAt||null,lastMessageAt:this.lastMessageAt||null,
   ...this.c,lastError:this.lastError,lastErrorAt:this.lastErrorAt};
 }
}

/** The marks for the summary at the moment of the send: the REST marks read just before (at restAt), each replaced by
 * the stream's mark when that one came in later (a coin with no push since the REST read keeps the REST figure). */
export function summaryMarks(restMarks,restAt,stream){
 const out=new Map(restMarks instanceof Map?restMarks:[]);
 let live=0;
 try{for(const [k,v] of stream?.freshMarks?.()??[]){if(!out.has(k)||!(Number(restAt)>0)||v.at>=Number(restAt)){out.set(k,v.mark);live++}}}catch{}
 return {marks:out,live};
}
