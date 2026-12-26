// Gate.io 실시간 5분봉 확정 캔들 WebSocket 캐시 (Stage 2 스캔 속도 최적화).
// Official source (Gate.io Futures WebSocket v4, wss://fx-ws.gateio.ws/v4/ws/usdt):
//  - Subscribe: {"time":<s>,"channel":"futures.candlesticks","event":"subscribe","payload":["5m","BTC_USDT"]}
//  - Update:    {"channel":"futures.candlesticks","event":"update","result":[{"t":1797565800,"o":"...","h":"...","l":"...","c":"...","v":719054,"a":"3215821.18","n":"5m_BTC_USDT","w":true}]}
//  - `w: true` marks a closed candle window; rollover fallback also closes the previous forming bar when a newer `t` arrives.
//  - Closed bars are stored in KlineCache (kline_stream.mjs) in the exact Gate REST layout (gateKlineRows), tagged 'GATE_WS'.
//  - Candidates detected from 'GATE_WS' are ALWAYS re-read and re-judged over Gate REST in ScalpExecutor before any order,
//    preserving 100% identical trading decisions while cutting 5m scan turn latency from ~5-15s to ~0ms.
//  - Off switch: GATE_KLINE_STREAM=off.
import {KlineCache,KLINE_INTERVAL_MS,withCandleSource} from './kline_stream.mjs';
import {gateContractOf,GATE_TICKER_STREAM_URL} from './gate_ticker_stream.mjs';
import {watchGateSocket} from './gate_stream_watch.mjs';

export const GATE_KLINE_STREAM_URL=GATE_TICKER_STREAM_URL;
export const GATE_KLINE_STREAM_DEFAULTS=Object.freeze({
 interval:'5m',
 contractsPerConnection:60,
 connectMs:10000,
 pingMs:15000,
 idleMs:60000,
 dataIdleMs:360000, // allow a whole 5m candle plus a minute between updates on thin markets
 watchdogMs:10000,
 backoffMs:1000,
 maxBackoffMs:60000,
 subBatchDelayMs:15,
 volumeTolerance:0.02,
 symbolQuarantineMs:15*60000,
 symbolReleaseMatches:2,
 minMismatchSymbols:3,
 degradeMs:30*60000,
});

const off=v=>['off','false','0','no'].includes(String(v??'').trim().toLowerCase());
export const gateKlineStreamEnabled=(env=process.env)=>!off(env.GATE_KLINE_STREAM);
const num=v=>{const x=Number(v);return Number.isFinite(x)?x:NaN};

/** Parse one Gate.io futures.candlesticks update object into {symbol, contract, interval, closed, row} matching gateKlineRows. */
export function gateWsKlineRow(k,{multiplier=1}={}){
 if(!k||typeof k!=='object')return null;
 const name=String(k.n||'').trim();
 const sep=name.indexOf('_');
 if(sep<=0)return null;
 const interval=name.slice(0,sep),contract=name.slice(sep+1);
 const ms=KLINE_INTERVAL_MS[interval];
 if(!ms||!/^[A-Z0-9]{1,30}_USDT$/.test(contract))return null;
 const open=num(k.t)*1000,o=num(k.o),h=num(k.h),l=num(k.l),c=num(k.c),v=num(k.v),quote=num(k.a);
 const base=Number.isFinite(quote)&&c>0?quote/c:v*num(multiplier);
 const qv=Number.isFinite(quote)?quote:base*c;
 const row=[open,o,h,l,c,base,open+ms-1,qv];
 if(!row.every(Number.isFinite)||!(open>0)||!(c>0))return null;
 return {symbol:contract.replace('_USDT','USDT'),contract,interval,closed:k.w===true,row};
}

class GateKlineShard{
 constructor(parent,id){
  this.parent=parent;this.id=id;
  this.contracts=new Set();this.subscribed=new Set();this.sentContracts=new Set();
  this.ws=null;this.openedAt=0;this.lastMessageAt=0;this.attempt=0;
  this.retryTimer=null;this.subTimer=null;this.subQueue=[];
  this.state='IDLE';
 }
 setContracts(list){
  const next=new Set(list);
  const same=next.size===this.contracts.size&&[...next].every(c=>this.contracts.has(c));
  this.contracts=next;
  if(!next.size){this.close('NO_CONTRACTS');return !same}
  if(!this.ws&&!this.retryTimer){this.connect();return !same}
  if(this.openedAt)this.syncSubs();
  return !same;
 }
 send(msg){
  const ws=this.ws;
  if(!ws||this.state!=='OPEN')return false;
  try{ws.send(JSON.stringify({time:Math.floor(this.parent.now()/1000),...msg}));return this.ws===ws}
  catch(e){if(this.ws===ws)this.retry(ws,e);return false}
 }
 syncSubs(){
  const iv=this.parent.o.interval;
  const drop=[...this.subscribed].filter(c=>!this.contracts.has(c));
  const add=[...this.contracts].filter(c=>!this.subscribed.has(c));
  for(const c of drop){
   this.subscribed.delete(c);
   this.subQueue.push({channel:'futures.candlesticks',event:'unsubscribe',payload:[iv,c]});
  }
  for(const c of add){
   this.subscribed.add(c);
   this.subQueue.push({channel:'futures.candlesticks',event:'subscribe',payload:[iv,c]});
  }
  this.#drainSubs();
 }
 #drainSubs(){
  if(this.subTimer||!this.openedAt||!this.subQueue.length)return;
  const step=()=>{
   this.subTimer=null;
   if(!this.openedAt||!this.subQueue.length)return;
   const msg=this.subQueue.shift();
   if(!this.send(msg))return;
   const contract=msg.payload[1];
   if(msg.event==='subscribe'){
    this.parent.since.set(contract,this.parent.now());
    this.sentContracts.add(contract);
   }else this.sentContracts.delete(contract);
   if(this.subQueue.length){
    const d=Math.max(0,Number(this.parent.o.subBatchDelayMs)||0);
    if(d>0)this.subTimer=this.parent.setTimer(step,d);
    else step();
   }
  };
  step();
 }
 connect(){
  this.retryTimer=null;
  if(this.parent.stopped||!this.contracts.size)return;
  this.openedAt=0;this.subscribed=new Set();this.subQueue=[];this.state='CONNECTING';
  let ws;
  try{ws=new this.parent.WebSocketImpl(this.parent.url)}catch(e){this.retry(ws,e);return}
  this.ws=ws;
  this.cancelOpening=watchGateSocket(ws,this,this.parent,e=>this.retry(ws,e));
  ws.addEventListener('open',()=>{
   if(this.ws!==ws)return;
   this.openedAt=this.parent.now();this.lastMessageAt=this.openedAt;
   this.parent.c.opens++;if(this.attempt)this.parent.c.reconnects++;this.attempt=0;
   this.state='OPEN';
   this.syncSubs();
  });
  ws.addEventListener('message',e=>{
   if(this.ws!==ws)return;
   this.lastMessageAt=this.parent.now();
   this.parent.handleMessage(e.data,this);
  });
 }
 retry(ws,e){
  this.cancelOpening?.();
  this.sentContracts.clear();
  this.lastDataAt=null;
  if(this.state==='CONNECTING')this.parent.c.openFailures++;
  if(e==='CONNECT_TIMEOUT')this.parent.c.connectTimeouts++;
  if(e)this.parent._error(e);
  if(this.ws===ws||ws===undefined){this.ws=null;this.openedAt=0;this.subscribed=new Set();this.subQueue=[]}
  if(this.subTimer){this.parent.clearTimer(this.subTimer);this.subTimer=null}
  try{ws?.close()}catch{}
  if(this.parent.stopped||!this.contracts.size){this.state='IDLE';return}
  this.state='RECONNECTING';
  const delay=Math.min(this.parent.o.maxBackoffMs,this.parent.o.backoffMs*2**Math.min(this.attempt,16));
  this.attempt++;
  if(this.retryTimer)this.parent.clearTimer(this.retryTimer);
  this.retryTimer=this.parent.setTimer(()=>this.connect(),delay);
 }
 close(reason){
  this.cancelOpening?.();
  this.sentContracts.clear();
  this.lastDataAt=null;
  const ws=this.ws;this.ws=null;this.openedAt=0;this.subscribed=new Set();this.subQueue=[];
  if(this.retryTimer){this.parent.clearTimer(this.retryTimer);this.retryTimer=null}
  if(this.subTimer){this.parent.clearTimer(this.subTimer);this.subTimer=null}
  try{ws?.close()}catch{}
  this.state='IDLE';this.reason=reason;
 }
}

export class GateKlineStream{
 constructor({WebSocketImpl=globalThis.WebSocket,url=GATE_KLINE_STREAM_URL,enabled=true,now=()=>Date.now(),
  multiplierOf=()=>1,setTimer=(fn,ms)=>{const t=setTimeout(fn,ms);t.unref?.();return t},clearTimer=t=>clearTimeout(t),log=()=>{},...opts}={}){
  const o={...GATE_KLINE_STREAM_DEFAULTS,...opts};
  Object.assign(this,{WebSocketImpl,url,enabled,now,multiplierOf,setTimer,clearTimer,log,o});
  this.cache=new KlineCache({
   now,
   volumeTolerance:o.volumeTolerance,
   symbolQuarantineMs:o.symbolQuarantineMs,
   symbolReleaseMatches:o.symbolReleaseMatches,
   minMismatchSymbols:o.minMismatchSymbols,
   degradeMs:o.degradeMs,
  });
  this.contracts=new Set();
  this.shards=[];
  this.forming=new Map(); // symbol|interval -> {openTime, row}
  this.since=new Map(); // contract -> when it was subscribed (last)
  this.pingTimer=null;this.watchdog=null;this.stopped=false;
  this.c={opens:0,reconnects:0,openFailures:0,connectTimeouts:0,pushes:0,closedBars:0,rolloverCloses:0,partialBars:0,badFrames:0,subErrors:0};
  this.lastClosedAt=null;this.lastError=null;this.lastErrorAt=null;
  this.reason=enabled?null:'GATE_KLINE_STREAM_OFF';
  if(enabled&&typeof WebSocketImpl!=='function'){this.enabled=false;this.reason='NO_WEBSOCKET'}
 }
 _error(e){this.lastError=String(e?.message||e?.reason||e?.type||e||'WEBSOCKET_ERROR').slice(0,160);this.lastErrorAt=this.now()}
 #startTimers(){
  if(!this.pingTimer){
   const ping=()=>{
    this.pingTimer=this.setTimer(ping,this.o.pingMs);
    for(const s of this.shards)if(s.openedAt)s.send({channel:'futures.ping'});
   };
   this.pingTimer=this.setTimer(ping,this.o.pingMs);
  }
  if(!this.watchdog){
   const tick=()=>{
    this.watchdog=this.setTimer(tick,this.o.watchdogMs);
    const t=this.now();
    for(const s of this.shards){
     if(s.ws&&s.openedAt&&t-s.lastMessageAt>this.o.idleMs){
      this._error('IDLE_'+Math.round((t-s.lastMessageAt)/1000)+'S');
      s.retry(s.ws);
     }else if(s.ws&&s.openedAt&&t-(s.lastDataAt??s.openedAt)>this.o.dataIdleMs)s.retry(s.ws,'NO_KLINE_DATA');
    }
   };
   this.watchdog=this.setTimer(tick,this.o.watchdogMs);
  }
 }
 /** Subscribe to 5m candlesticks for the given universe symbols (BTCUSDT / BTC-USDT / BTC_USDT). */
 setContracts(symbols){
  if(!this.enabled||this.stopped)return false;
  const list=[];const seen=new Set();
  for(const s of symbols||[]){const c=gateContractOf(s);if(c&&!seen.has(c)){seen.add(c);list.push(c)}}
  const same=list.length===this.contracts.size&&list.every(c=>this.contracts.has(c));
  if(same&&this.shards.length)return false;
  this.contracts=seen;
  if(!list.length){
   for(const s of this.shards)s.close('NO_CONTRACTS');
   this.shards=[];this.forming.clear();return !same;
  }
  this.#startTimers();
  const per=Math.max(1,Number(this.o.contractsPerConnection)||60);
  const need=Math.ceil(list.length/per);
  while(this.shards.length<need)this.shards.push(new GateKlineShard(this,this.shards.length));
  while(this.shards.length>need){this.shards.pop().close('SHRUNK')}
  for(let i=0;i<need;i++)this.shards[i].setContracts(list.slice(i*per,(i+1)*per));
  return true;
 }
 /** Handle a raw Gate.io WebSocket message. */
 handleMessage(raw,shard=null){
  const text=typeof raw==='string'?raw:Buffer.isBuffer(raw)?raw.toString('utf8'):raw instanceof ArrayBuffer?Buffer.from(raw).toString('utf8'):String(raw??'');
  let m;try{m=JSON.parse(text)}catch{this.c.badFrames++;return 0}
  if(m?.error){this.c.subErrors++;this._error(m.error?.message||JSON.stringify(m.error));return 0}
  if(m?.channel!=='futures.candlesticks'||m?.event!=='update')return 0;
  this.c.pushes++;
  const rows=Array.isArray(m.result)?m.result:m.result&&typeof m.result==='object'?[m.result]:[];
  let closedCount=0;
  for(const r of rows){
   const mult=Number(this.multiplierOf?.(String(r?.n||'').split('_').slice(1).join('_').replace('_USDT','USDT')))||1;
   const parsed=gateWsKlineRow(r,{multiplier:mult});
   if(!parsed||parsed.interval!==this.o.interval)continue;
   if(shard?.contracts.has(parsed.contract))shard.lastDataAt=this.now();
   const key=parsed.symbol+'|'+parsed.interval;
   const openTime=parsed.row[0];
   const prev=this.forming.get(key);
   // A candle that was already in progress when the coin was subscribed can lack its first trades (2026-12-22 17:20 candle
   // after a restart: 0 against 42,867 traded): it is left to the REST read.
   const partial=t=>t<(this.since.get(parsed.contract)??0)&&++this.c.partialBars;
   // Rollover fallback: if a newer candle openTime arrived before w:true on the previous bar, close the previous bar.
   if(prev&&prev.openTime<openTime){
    if(!partial(prev.openTime)&&this.cache.ingest(parsed.symbol,parsed.interval,prev.row)){
     this.c.closedBars++;this.c.rolloverCloses++;this.lastClosedAt=this.now();closedCount++;
    }
    this.forming.delete(key);
   }
   if(parsed.closed){
    if(!partial(openTime)&&this.cache.ingest(parsed.symbol,parsed.interval,parsed.row)){
     this.c.closedBars++;this.lastClosedAt=this.now();closedCount++;
    }
    if(this.forming.get(key)?.openTime<=openTime)this.forming.delete(key);
   }else{
    this.forming.set(key,{openTime,row:parsed.row});
   }
  }
  return closedCount;
 }
 /** Feed REST-fetched kline rows (including forming candle) into KlineCache so subsequent scans hit WS in 0ms. */
 seed(symbol,interval,rows,now=this.now(),options){
  if(!this.enabled||interval!==this.o.interval)return 0;
  return this.cache.seed(symbol,interval,rows,now,options);
 }
 /** Reads ahead, between two scans, the candles the next scans would have to read over REST: after a restart the stream only
  * brings new candles, so each coin costs one read the first time it moves, and with 200 coins (2026-12-22) those reads came
  * together exactly when many coins move (28 of 85 reads, 17 s of a scan). Same read and same seed as in the scan; one coin at
  * a time, each at most once per candle, only from `fromMs` to `toMs` of a candle and never while `busy()`. These reads go
  * through many thin coins in a row, so a difference quarantines that coin but does not count toward taking the whole cache out
  * of use (2026-12-22 17:30: it did, and every scan read REST for 30 minutes). */
 async warm({symbols,read,busy=()=>false,sleep=ms=>new Promise(r=>setTimeout(r,ms)),count=60,gapMs=250,fromMs=25_000,toMs=230_000}){
  if(!this.enabled||this.warming)return 0;
  const I=300_000,free=()=>{const r=this.now()%I;return r>=fromMs&&r<=toMs&&!this.stopped&&!this.cache.degraded(this.now())&&!busy()};
  let done=0;this.warming=true;this.tried??=new Map();
  try{
   for(const s of symbols){
    if(!free())break;
    const bar=Math.floor(this.now()/I);
    if(this.tried.get(s)===bar||this.cache.isQuarantined(s,this.o.interval,this.now())||this.cache.ready(s,this.o.interval,count,this.now()))continue;
    this.tried.set(s,bar);
    try{this.seed(s,this.o.interval,await read(s),undefined,{window:false});done++}catch(e){if(e?.code==='HTTP_429')break}
    await sleep(gapMs);
   }
  }finally{this.warming=false;this.warmed=(this.warmed||0)+done}
  return done;
 }
 /** Return `count` contiguous closed candles from WS cache tagged 'GATE_WS', or null on miss/stale/quarantine. */
 closed(symbol,interval,count,now=this.now()){
  if(!this.enabled||interval!==this.o.interval)return null;
  const rows=this.cache.closed(symbol,interval,count,now);
  return rows?withCandleSource(rows,'GATE_WS'):null;
 }
 /** Handle candidate REST confirmation feedback from ScalpExecutor.onCacheJudge. */
 onCacheJudge(ev){
  if(!ev||ev.type!=='CONFIRM'||!ev.symbol)return;
  this.cache.noteCheck({
   symbol:ev.symbol,interval:ev.interval||this.o.interval,openTime:ev.openTime,
   equal:Boolean(ev.equal),fields:ev.fields||[],priceEqual:ev.priceEqual,volumeOk:ev.volumeOk,volumeRel:ev.volumeRel,
   detail:ev.detail,source:'CONFIRM',
  });
  if(!ev.equal&&!(ev.priceEqual===true&&ev.volumeOk===true))this.cache.drop(ev.symbol);
 }
 stop(){
  this.stopped=true;
  for(const s of this.shards)s.close('STOPPED');
  this.shards=[];this.forming.clear();
  if(this.pingTimer){this.clearTimer(this.pingTimer);this.pingTimer=null}
  if(this.watchdog){this.clearTimer(this.watchdog);this.watchdog=null}
 }
 status(){
  const open=this.shards.filter(s=>s.state==='OPEN').length;
  let subscribed=0;
  for(const s of this.shards)for(const c of s.sentContracts)if(s.contracts.has(c))subscribed++;
  const now=this.now();
  const receivingConnections=this.shards.filter(s=>s.state==='OPEN'&&s.lastDataAt!=null&&now-s.lastDataAt<=this.o.idleMs).length;
  const state=!this.enabled?'OFF':!this.shards.length?'IDLE':open===this.shards.length?'OPEN':open>0?'DEGRADED':'CONNECTING';
  return {
   enabled:this.enabled,state,reason:this.reason,url:this.url,interval:this.o.interval,
   contracts:this.contracts.size,subscribed,connections:this.shards.length,openConnections:open,receivingConnections,
   ...this.c,warmed:this.warmed||0,lastClosedAt:this.lastClosedAt,lastError:this.lastError,lastErrorAt:this.lastErrorAt,
   cache:this.cache.status(),
  };
 }
}
