// BingX 확정 5분봉 WebSocket 캐시 (user 2026-12-07 08:34 KST "진행", 선택지 A).
// Offline: a fake WebSocket (gzip frames like BingX) and fake REST reads; no exchange, Telegram or user file is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gzipSync} from 'node:zlib';
import {BingXKlineStream,bingxStreamCandles,bingxKlineStreamEnabled,scalpBingxKlineOn,scalpCandleRouting,BINGX_KLINE_STREAM_URL,BINGX_KLINE_STREAM_DEFAULTS,canonicalFromBingx,bingxTopicSymbol} from '../bingx_kline_stream.mjs';
import {KlineCache} from '../kline_stream.mjs';
import {bingxKlineRows} from '../venue_charts.mjs';
import {BarLatencyLog} from '../alert_timing.mjs';
import {allowedFile} from '../updater.mjs';

const M5=300000;
// Time after the next candle's first push by which the old candle is stored (graceMs, then the next commit check).
const STORED_BY=BINGX_KLINE_STREAM_DEFAULTS.graceMs+BINGX_KLINE_STREAM_DEFAULTS.tickMs+200;
const T_BASE=Math.floor(Date.parse('2026-12-07T00:00:00Z')/M5)*M5;
// BingX REST /openApi/swap/v3/quote/klines objects (strings), oldest first.
function restObjects(count,lastOpen,{price=i=>100+Math.sin(i/3)*2+i*.01}={}){
 const out=[];for(let k=0;k<count;k++){const t=lastOpen-(count-1-k)*M5,o=price(k),c=price(k+1);
  out.push({time:t,open:o.toFixed(4),high:(Math.max(o,c)+.3).toFixed(4),low:(Math.min(o,c)-.3).toFixed(4),close:c.toFixed(4),volume:(1000+k*1.5).toFixed(3)})}
 return out;
}
const restRowsOf=objs=>bingxKlineRows(objs,'5m');
// A BingX swap kline push as ccxt / earlier docs show it (T = open time), gzip-compressed.
const pushA=(sym,o)=>gzipSync(Buffer.from(JSON.stringify({code:0,dataType:`${sym}@kline_5m`,s:sym,data:[{o:o.open,h:o.high,l:o.low,c:o.close,v:o.volume,T:o.time}]})));
// The official reference shape (data.K with t / T).
const pushB=(sym,o)=>gzipSync(Buffer.from(JSON.stringify({code:0,dataType:`${sym}@kline_5m`,data:{s:sym,K:{t:o.time,T:o.time+M5-1,o:o.open,h:o.high,l:o.low,c:o.close,v:o.volume}}})));

class FakeWS{
 static all=[];
 constructor(url){this.url=url;this.listeners={};this.sent=[];this.closed=false;FakeWS.all.push(this)}
 addEventListener(type,fn){(this.listeners[type]||=[]).push(fn)}
 emit(type,ev={}){for(const fn of this.listeners[type]||[])fn(ev)}
 send(x){this.sent.push(x)}
 open(){this.emit('open')}
 frame(buf){const ab=buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength);this.emit('message',{data:ab})}
 fail(){this.emit('error',{message:'net'});this.emit('close',{code:1006,reason:'network'})}
 close(){if(this.closed)return;this.closed=true;this.emit('close',{code:1000})}
 subs(){return this.sent.filter(x=>x.startsWith('{')).map(x=>JSON.parse(x)).filter(x=>x.reqType==='sub').map(x=>x.dataType)}
 ack(code=0){for(const x of this.sent.filter(x=>x.startsWith('{')).map(x=>JSON.parse(x)).filter(x=>x.reqType==='sub'))this.frame(gzipSync(Buffer.from(JSON.stringify({id:x.id,code,msg:'',dataType:'',data:null}))))}
}
function clockTimers(start){
 const c={t:start,timers:[],seq:0};
 c.now=()=>c.t;
 c.set=(fn,ms)=>{const id=++c.seq;c.timers.push({id,at:c.t+Math.max(0,ms),fn});return id};
 c.clear=id=>{c.timers=c.timers.filter(x=>x.id!==id)};
 const flush=()=>new Promise(r=>setImmediate(r));
 c.advance=async ms=>{const end=c.t+ms;for(;;){await flush();c.timers.sort((a,b)=>a.at-b.at||a.id-b.id);const n=c.timers[0];if(!n||n.at>end)break;c.timers.shift();c.t=n.at;await n.fn()}c.t=end;await flush()};
 return c;
}
function makeStream({start=T_BASE+60000,opts={},verify=null,enabled=true}={}){
 FakeWS.all=[];const clock=clockTimers(start),cache=new KlineCache({now:clock.now});
 // Sparse test frames: no idle reopen unless a test asks for it (live pushes and Pings arrive every few seconds).
 const s=new BingXKlineStream({cache,WebSocketImpl:FakeWS,now:clock.now,setTimer:clock.set,clearTimer:clock.clear,enabled,verify,idleMs:24*3600000,...opts});
 return {s,cache,clock};
}
// Feed candle objects through ws: each candle pushed twice (in progress, then final values), the next one rolls it over.
async function feed(clock,ws,sym,objs){
 for(const o of objs){
  const at=o.time+1000;if(clock.t<at)await clock.advance(at-clock.t);
  ws.frame(pushA(sym,{...o,close:o.open,high:o.open,low:o.open,volume:'1'}));
  await clock.advance(o.time+M5-500-clock.t);
  ws.frame(pushA(sym,o));
 }
}

test('BingX kline stream: official endpoint, switch, symbol mapping, defaults', ()=>{
 assert.equal(BINGX_KLINE_STREAM_URL,'wss://open-api-swap.bingx.com/swap-market');
 assert.equal(bingxKlineStreamEnabled({}),true);
 for(const v of ['off','OFF',' false ','0','no'])assert.equal(bingxKlineStreamEnabled({SCALP_BINGX_KLINE_STREAM:v}),false);
 assert.equal(bingxTopicSymbol('1000PEPEUSDT'),'1000PEPE-USDT');assert.equal(canonicalFromBingx('btc-usdt'),'BTCUSDT');assert.equal(canonicalFromBingx('BTC-USD'),null);
 // graceMs 2000 (review 2026-12-07 L1): late last updates up to 2 s after the close are taken in; both rules still store
 // (with the commit check every tickMs) before the scan starts at close + 3.0~3.15 s.
 const D=BINGX_KLINE_STREAM_DEFAULTS;
 assert.equal(D.graceMs,2000);
 assert.ok(Math.max(D.graceMs,D.quietCommitMs)+D.tickMs<3000,'stored before the scan (close + 3 s)');assert.ok(D.windowMs>=3000);
 // L2: no BingX stream when the scan decides on the Binance cache.
 assert.equal(scalpBingxKlineOn({}),true);assert.equal(scalpBingxKlineOn({},{binanceDecisionCandles:true}),false);
 assert.equal(scalpBingxKlineOn({SCALP_BINGX_KLINE_STREAM:'off'}),false);
 assert.equal(allowedFile('bingx_kline_stream.mjs'),true,'updater allowlist');
});

test('push parsing: both documented shapes give exactly the BingX REST row; off-grid times are refused', ()=>{
 const o=restObjects(1,T_BASE)[0],rest=restRowsOf([o])[0];
 const a=bingxStreamCandles(JSON.parse(JSON.stringify({dataType:'SOL-USDT@kline_5m',s:'SOL-USDT',data:[{o:o.open,h:o.high,l:o.low,c:o.close,v:o.volume,T:o.time}]})));
 const b=bingxStreamCandles({dataType:'SOL-USDT@kline_5m',data:{s:'SOL-USDT',K:{t:o.time,T:o.time+M5-1,o:o.open,h:o.high,l:o.low,c:o.close,v:o.volume}}});
 const c=bingxStreamCandles({dataType:'SOL-USDT@kline_5m',data:[{o:o.open,h:o.high,l:o.low,c:o.close,v:o.volume,T:o.time+M5-1}]});
 for(const x of [a,b,c]){assert.equal(x.length,1);assert.equal(x[0].symbol,'SOLUSDT');assert.equal(x[0].interval,'5m');assert.equal(x[0].openTime,T_BASE);assert.deepEqual(x[0].row,rest)}
 assert.deepEqual(bingxStreamCandles({dataType:'SOL-USDT@kline_5m',data:[{o:'1',h:'1',l:'1',c:'1',v:'1',T:T_BASE+1234}]}),[],'not on the 5m grid');
 assert.deepEqual(bingxStreamCandles({dataType:'SOL-USDT@kline_5m',data:[{o:'x',h:'1',l:'1',c:'1',v:'1',T:T_BASE}]}),[],'non-numeric');
 assert.deepEqual(bingxStreamCandles({dataType:'SOL-USDT@trade',data:[]}),[]);
 assert.deepEqual(bingxStreamCandles({dataType:'SOL-USDT@kline_7m',data:[]}),[]);
});

test('subscribe: paced sub messages in the documented form, gzip Ping -> Pong, acknowledgements and errors counted', async()=>{
 const {s,clock}=makeStream();
 s.setSymbols(['SOLUSDT','BTCUSDT','ETHUSDT']);
 assert.equal(FakeWS.all.length,1);const ws=FakeWS.all[0];assert.equal(ws.url,BINGX_KLINE_STREAM_URL);
 ws.open();assert.equal(ws.subs().length,1,'first sub at once, the rest spaced');
 await clock.advance(250);
 assert.deepEqual(ws.subs().sort(),['BTC-USDT@kline_5m','ETH-USDT@kline_5m','SOL-USDT@kline_5m']);
 for(const m of ws.sent.filter(x=>x.startsWith('{')).map(x=>JSON.parse(x))){assert.equal(m.reqType,'sub');assert.equal(typeof m.id,'string')}
 ws.frame(gzipSync(Buffer.from('Ping')));assert.equal(ws.sent.at(-1),'Pong');
 ws.frame(gzipSync(Buffer.from(JSON.stringify({ping:'abc',time:'t'}))));assert.deepEqual(JSON.parse(ws.sent.at(-1)),{pong:'abc',time:'t'});
 ws.ack(0);let st=s.status();assert.equal(st.subscribed,3);assert.equal(st.subErrors,0);assert.equal(st.state,'OPEN');assert.equal(st.pings,2);
 // A refused topic is counted and named in lastError; its candles simply come from REST.
 const {s:s2,clock:c2}=makeStream();s2.setSymbols(['SOLUSDT']);const w2=FakeWS.all[0];w2.open();await c2.advance(10);w2.ack(80015);
 st=s2.status();assert.equal(st.subErrors,1);assert.match(st.lastError,/SUB_80015_SOL-USDT@kline_5m/);
});

test('closed candles only: in-progress pushes are not stored; next candle + grace stores the last values; cache = REST rows', async()=>{
 const {s,cache,clock}=makeStream({start:T_BASE+1000});
 s.setSymbols(['SOLUSDT']);const ws=FakeWS.all[0];ws.open();
 const objs=restObjects(3,T_BASE+2*M5);
 // Candle 0 in progress, twice.
 ws.frame(pushA('SOL-USDT',{...objs[0],close:objs[0].open,volume:'1'}));
 await clock.advance(M5-3000);ws.frame(pushA('SOL-USDT',objs[0]));
 assert.equal(cache.lastClosed('SOLUSDT','5m'),null,'not closed yet');
 // Close passes; the next candle's first push at close + 50 ms; still not stored before the grace.
 await clock.advance(2050);ws.frame(pushB('SOL-USDT',{...objs[1],close:objs[1].open,volume:'0.5'}));
 assert.equal(cache.lastClosed('SOLUSDT','5m'),null,'before graceMs');
 await clock.advance(BINGX_KLINE_STREAM_DEFAULTS.graceMs);
 assert.deepEqual(cache.lastClosed('SOLUSDT','5m'),restRowsOf([objs[0]])[0],'the final values in the REST row form');
 assert.equal(s.status().closedBars,1);
 // The in-progress candle 1 is not stored, whatever comes for it.
 ws.frame(pushA('SOL-USDT',objs[1]));
 assert.equal(cache.lastClosed('SOLUSDT','5m')[0],objs[0].time);
});

test('quiet coin: no next-candle push -> stored quietCommitMs after the close only if its connection stayed open and carried a later candle', async()=>{
 const {s,cache,clock}=makeStream({start:T_BASE+1000});
 s.setSymbols(['AAAUSDT','BBBUSDT','CCCUSDT']);const ws=FakeWS.all[0];ws.open();
 const [o]=restObjects(1,T_BASE),[n]=restObjects(1,T_BASE+M5);
 ws.frame(pushA('AAA-USDT',o));ws.frame(pushA('BBB-USDT',o));
 // Another coin's next candle on the same connection: BingX rolled over and the line still flows after the close.
 await clock.advance(T_BASE+M5+50-clock.t);ws.frame(pushA('CCC-USDT',n));
 await clock.advance(BINGX_KLINE_STREAM_DEFAULTS.quietCommitMs-250);
 assert.equal(cache.lastClosed('AAAUSDT','5m'),null);
 await clock.advance(400);
 assert.deepEqual(cache.lastClosed('AAAUSDT','5m'),restRowsOf([o])[0]);assert.equal(s.status().quietCommits,2);
 // Dropped connection between the last update and the close: never stored (REST fills it).
 const {s:s2,cache:c2,clock:k2}=makeStream({start:T_BASE+1000});
 s2.setSymbols(['AAAUSDT']);const w2=FakeWS.all[0];w2.open();w2.frame(pushA('AAA-USDT',o));
 await k2.advance(60000);w2.fail();
 await k2.advance(M5);
 assert.equal(c2.lastClosed('AAAUSDT','5m'),null);assert.equal(s2.status().discarded,1);
});

test('closed() serves 60 contiguous stream candles identical to the REST read; missing, gap, stale and short go to REST', async()=>{
 const N=62,objs=restObjects(N,T_BASE+(N-1)*M5),rest=restRowsOf(objs);
 // The sampled REST re-reads (45 s after each close) agree, so the cache is trusted (requireRecentMatches).
 const verify=async()=>rest;
 const {s,cache,clock}=makeStream({start:objs[0].time+500,verify});
 s.setSymbols(['SOLUSDT','XRPUSDT']);const ws=FakeWS.all[0];ws.open();
 await feed(clock,ws,'SOL-USDT',objs.slice(0,61));
 // Candle 61 starts: candle 60 closes.
 await clock.advance(objs[61].time+20-clock.t);ws.frame(pushA('SOL-USDT',{...objs[61],close:objs[61].open}));
 await clock.advance(STORED_BY);
 const now=clock.t;
 assert.deepEqual(cache.closed('SOLUSDT','5m',60,now),rest.slice(1,61),'cache = the 60 closed candles of a 61-row REST read');
 assert.equal(cache.closed('XRPUSDT','5m',60,now),null);assert.equal(cache.misses.EMPTY,1);
 assert.equal(cache.closed('SOLUSDT','5m',62,now),null);assert.equal(cache.misses.SHORT,1);
 assert.equal(cache.closed('SOLUSDT','5m',60,now+M5),null);assert.equal(cache.misses.STALE,1,'next bucket, candle missing');
 // A gap: candle 30 lost -> REST.
 const {s:s2,cache:c2,clock:k2}=makeStream({start:objs[0].time+500,verify});
 s2.setSymbols(['SOLUSDT','XRPUSDT']);const w2=FakeWS.all[0];w2.open();
 // Candle 30 of SOL never arrives; another coin on the line shows it still flows after candle 29's close (so 29 is kept).
 await feed(k2,w2,'SOL-USDT',objs.slice(0,30));await k2.advance(objs[30].time+50-k2.t);w2.frame(pushA('XRP-USDT',objs[30]));
 await feed(k2,w2,'SOL-USDT',objs.slice(31,61));
 await k2.advance(objs[61].time+20-k2.t);w2.frame(pushA('SOL-USDT',objs[61]));await k2.advance(STORED_BY);
 assert.equal(c2.closed('SOLUSDT','5m',60,k2.t),null);assert.equal(c2.misses.GAP,1);
 // REST fills the gap (seed), and the overlap with the stream candles is verified equal.
 c2.seed('SOLUSDT','5m',rest.slice(0,62),k2.t);
 assert.deepEqual(c2.closed('SOLUSDT','5m',60,k2.t),rest.slice(1,61));
 assert.ok(c2.verify.matched>=5,'the recent stream candles (the cache keeps the last 8 for this) equal REST');assert.equal(c2.verify.mismatched,0);
});

test('verification: sampled REST re-reads after the close; repeated differences put the cache out of use (REST only)', async()=>{
 const N=8,objs=restObjects(N,T_BASE+(N-1)*M5),rest=restRowsOf(objs);
 let bad=false;const reads=[];
 const verify=async(symbol,interval)=>{reads.push(symbol);return bad?rest.map(r=>{const x=r.slice();x[4]=x[4]*1.01;return x}):rest};
 const {s,cache,clock}=makeStream({start:objs[0].time+500,verify,opts:{verifySamples:2}});
 s.setSymbols(['AAAUSDT','BBBUSDT','CCCUSDT']);const ws=FakeWS.all[0];ws.open();
 for(const o of objs.slice(0,3)){await clock.advance(o.time+1000-clock.t);for(const sym of ['AAA-USDT','BBB-USDT','CCC-USDT'])ws.frame(pushA(sym,o))}
 await clock.advance(objs[3].time+1000-clock.t);for(const sym of ['AAA-USDT','BBB-USDT','CCC-USDT'])ws.frame(pushA(sym,objs[3]));
 await clock.advance(BINGX_KLINE_STREAM_DEFAULTS.verifyDelayMs+1000);
 assert.equal(cache.verify.checked,reads.length);assert.ok(reads.length>=2);assert.equal(cache.verify.mismatched,0);
 assert.equal(s.status().verify.matched,reads.length);
 bad=true;
 for(const o of objs.slice(4,8)){await clock.advance(o.time+1000-clock.t);for(const sym of ['AAA-USDT','BBB-USDT','CCC-USDT'])ws.frame(pushA(sym,o))}
 await clock.advance(BINGX_KLINE_STREAM_DEFAULTS.verifyDelayMs+1000);
 const st=s.status();assert.ok(st.verify.mismatched>=3);assert.equal(st.degraded,true);assert.deepEqual(st.verify.lastMismatch.fields,['close']);
 assert.equal(cache.closed('AAAUSDT','5m',3,clock.t),null);assert.equal(cache.misses.DEGRADED,1);
});

test('a stored candle that changes afterwards is counted as a mismatch and that series is dropped (REST refills)', async()=>{
 const objs=restObjects(2,T_BASE+M5);
 const {s,cache,clock}=makeStream({start:objs[0].time+500});
 s.setSymbols(['SOLUSDT']);const ws=FakeWS.all[0];ws.open();
 await feed(clock,ws,'SOL-USDT',objs.slice(0,1));await clock.advance(objs[1].time+20-clock.t);ws.frame(pushA('SOL-USDT',objs[1]));await clock.advance(STORED_BY);
 assert.ok(cache.lastClosed('SOLUSDT','5m'));
 ws.frame(pushA('SOL-USDT',objs[0]));assert.equal(s.status().lateRevisions,0,'same values: nothing');
 ws.frame(pushA('SOL-USDT',{...objs[0],close:'1.2345'}));
 assert.equal(s.status().lateRevisions,1);assert.equal(cache.lastClosed('SOLUSDT','5m'),null);assert.equal(cache.verify.mismatched,1);
});

test('reconnect: exponential backoff, resubscribe on reopen; repeated open failures -> REST only for a while', async()=>{
 const {s,clock}=makeStream({opts:{maxOpenFailures:4}});
 s.setSymbols(['SOLUSDT']);let ws=FakeWS.all[0];ws.open();await clock.advance(10);
 ws.fail();assert.equal(s.status().state,'CONNECTING');
 await clock.advance(999);assert.equal(FakeWS.all.length,1);await clock.advance(1);assert.equal(FakeWS.all.length,2,'1 s');
 FakeWS.all[1].fail();await clock.advance(1999);assert.equal(FakeWS.all.length,2);await clock.advance(1);assert.equal(FakeWS.all.length,3,'2 s');
 ws=FakeWS.all[2];ws.open();await clock.advance(10);
 assert.deepEqual(ws.subs(),['SOL-USDT@kline_5m'],'resubscribed');assert.equal(s.status().reconnects,1);
 // Four failed opens in a row: UNREACHABLE (reads go to REST), retry later.
 ws.fail();for(let i=0;i<4;i++){await clock.advance(70000);FakeWS.all.at(-1).fail()}
 const st=s.status();assert.equal(st.state,'UNREACHABLE');assert.ok(st.blockedUntil>clock.t);
 const n=FakeWS.all.length;await clock.advance(BINGX_KLINE_STREAM_DEFAULTS.blockedRetryMs+10);assert.equal(FakeWS.all.length,n+1,'retried');
});

test('no frames for idleMs: the connection is reopened and resubscribed', async()=>{
 const {s,clock}=makeStream({opts:{idleMs:BINGX_KLINE_STREAM_DEFAULTS.idleMs}});
 s.setSymbols(['SOLUSDT']);FakeWS.all[0].open();
 await clock.advance(BINGX_KLINE_STREAM_DEFAULTS.idleMs+BINGX_KLINE_STREAM_DEFAULTS.watchdogMs+10);
 assert.equal(FakeWS.all.length,2);assert.match(s.status().lastError,/^IDLE_/);
 FakeWS.all[1].open();await clock.advance(10);assert.deepEqual(FakeWS.all[1].subs(),['SOL-USDT@kline_5m']);
});

test('universe change: removed topics unsubscribed, added ones subscribed, topicsPerConnection respected', async()=>{
 const {s,cache,clock}=makeStream({opts:{topicsPerConnection:2}});
 s.setSymbols(['AAAUSDT','BBBUSDT','CCCUSDT']);
 assert.equal(FakeWS.all.length,2,'3 topics / 2 per connection');
 for(const w of FakeWS.all)w.open();await clock.advance(500);
 cache.seed('AAAUSDT','5m',restRowsOf(restObjects(3,T_BASE)),clock.t);
 assert.equal(s.setSymbols(['CCCUSDT','BBBUSDT','AAAUSDT']),false,'same set');
 s.setSymbols(['BBBUSDT','CCCUSDT','DDDUSDT']);await clock.advance(500);
 const all=FakeWS.all.flatMap(w=>w.sent.filter(x=>x.startsWith('{')).map(x=>JSON.parse(x)));
 assert.deepEqual(all.filter(x=>x.reqType==='unsub').map(x=>x.dataType),['AAA-USDT@kline_5m']);
 assert.ok(all.some(x=>x.reqType==='sub'&&x.dataType==='DDD-USDT@kline_5m'));
 assert.equal(FakeWS.all.length,2,'the freed slot is reused');assert.equal(s.status().topics,3);
 assert.equal(cache.lastClosed('AAAUSDT','5m'),null,'removed coin dropped from the cache');
 // Every coin removed: the connections close.
 s.setSymbols([]);assert.equal(s.status().connections,0);assert.ok(FakeWS.all.every(w=>w.closed));
});

test('SCALP_BINGX_KLINE_STREAM=off: no socket, the cache never answers (every read is REST)', async()=>{
 const {s,cache}=makeStream({enabled:false});
 s.setSymbols(['SOLUSDT']);
 assert.equal(FakeWS.all.length,0);assert.equal(s.status().state,'OFF');
 assert.equal(cache.seed('SOLUSDT','5m',restRowsOf(restObjects(5,T_BASE)),T_BASE+M5),0);
 assert.equal(cache.closed('SOLUSDT','5m',3,T_BASE+M5),null);
 // No WebSocket in this Node: off, REST only.
 const c2=new KlineCache(),s2=new BingXKlineStream({cache:c2,WebSocketImpl:null});assert.equal(s2.status().reason,'NO_WEBSOCKET');
});

// Review 2026-12-07 (independent): the quiet-coin rule stored the last push it had seen 2 s after the close whenever the
// connection had not reported a close, so a stalled line (no frame at all after the close, no close event) or a local
// clock running ahead of BingX stored a candle that was still missing its last trades, and the scan 3 s after the close
// read it. Now the same session must have carried a later candle (any coin) first.
test('review: a stalled line or a fast local clock does not store the partial candle of a quiet coin; a push on another connection is no evidence', async()=>{
 const partial={time:T_BASE,open:'100',high:'100.4',low:'99.9',close:'100.2',volume:'10'},final={...partial,high:'101',close:'100.9',volume:'55'};
 // Stalled: the last frame came 10 s into the candle; nothing after it, and the socket never reported a close.
 const {s,cache,clock}=makeStream({start:T_BASE+1000});
 s.setSymbols(['AAAUSDT']);const ws=FakeWS.all[0];ws.open();ws.frame(pushA('AAA-USDT',partial));
 await clock.advance(T_BASE+M5+BINGX_KLINE_STREAM_DEFAULTS.quietCommitMs+200-clock.t);
 assert.equal(cache.lastClosed('AAAUSDT','5m'),null,'not stored at close + 2.2 s');
 await clock.advance(10000);assert.equal(cache.lastClosed('AAAUSDT','5m'),null,'nor later while the line says nothing');
 assert.equal(s.status().quietCommits,0);
 // Given up at the next commit window (abandonMs passed): REST fills it.
 await clock.advance(T_BASE+2*M5+1000-clock.t);assert.equal(s.status().discarded,1);assert.equal(cache.lastClosed('AAAUSDT','5m'),null);
 // The local clock runs 2.5 s ahead of BingX: the venue's last trades of the candle arrive at local close + 2.4 s.
 const {s:s2,cache:c2,clock:k2}=makeStream({start:T_BASE+1000});
 s2.setSymbols(['AAAUSDT','BBBUSDT']);const w2=FakeWS.all[0];w2.open();w2.frame(pushA('AAA-USDT',partial));
 await k2.advance(T_BASE+M5+2200-k2.t);
 assert.equal(c2.lastClosed('AAAUSDT','5m'),null,'BingX has not closed the candle yet');
 await k2.advance(200);w2.frame(pushA('AAA-USDT',final));
 await k2.advance(150);w2.frame(pushA('BBB-USDT',{...restObjects(1,T_BASE+M5)[0]}));
 await k2.advance(BINGX_KLINE_STREAM_DEFAULTS.graceMs+250);
 assert.deepEqual(c2.lastClosed('AAAUSDT','5m'),restRowsOf([final])[0],'stored with the last trades, after the venue rolled over');
 // One coin per connection: the next candle on the other connection says nothing about this line.
 const {s:s3,cache:c3,clock:k3}=makeStream({start:T_BASE+1000,opts:{topicsPerConnection:1}});
 s3.setSymbols(['AAAUSDT','BBBUSDT']);const [wa,wb]=FakeWS.all;wa.open();wb.open();wa.frame(pushA('AAA-USDT',partial));
 await k3.advance(T_BASE+M5+50-k3.t);wb.frame(pushA('BBB-USDT',restObjects(1,T_BASE+M5)[0]));
 await k3.advance(5000);assert.equal(c3.lastClosed('AAAUSDT','5m'),null);
});

// Review 2026-12-07 (independent): the first stream candles after a start were served with no stream-vs-REST comparison
// at all (REST seeds the 59 older candles, the stream adds the newest, the next scan reads it), and a sampled re-read that
// differed only counted, leaving the wrong candle in that coin's series for the next 60 candles.
test('review: nothing is served before 3 matching stream-vs-REST comparisons; a difference stops serving until 3 more match and drops that series', async()=>{
 const objs=restObjects(62,T_BASE+61*M5),rest=restRowsOf(objs);
 // A volume 1.5 x the stream's: beyond the 5 % volume tolerance (2026-12-09), so it is a difference.
 let wrong=false;const verify=async(symbol)=>wrong&&symbol==='AAAUSDT'?rest.map(r=>{const x=r.slice();x[5]=x[5]*1.5;x[7]=x[5]*x[4];return x}):rest;
 const {s,cache,clock}=makeStream({start:objs[59].time+500,verify,opts:{verifySamples:3}});
 assert.equal(cache.requireRecentMatches,BINGX_KLINE_STREAM_DEFAULTS.trustMatches);
 s.setSymbols(['AAAUSDT','BBBUSDT','CCCUSDT']);const ws=FakeWS.all[0];ws.open();
 // A start: REST seeds the history (59 closed candles; the in-progress one is not stored), the stream adds candle 59.
 for(const sym of ['AAAUSDT','BBBUSDT','CCCUSDT'])cache.seed(sym,'5m',rest.slice(0,60),objs[59].time+400);
 for(const sym of ['AAA-USDT','BBB-USDT','CCC-USDT'])ws.frame(pushA(sym,objs[59]));
 await clock.advance(objs[60].time+20-clock.t);for(const sym of ['AAA-USDT','BBB-USDT','CCC-USDT'])ws.frame(pushA(sym,objs[60]));
 await clock.advance(STORED_BY);
 assert.equal(cache.verify.checked,0);
 assert.equal(cache.closed('AAAUSDT','5m',60,clock.t),null,'not served unchecked');assert.equal(cache.misses.UNVERIFIED,1);
 assert.equal(s.status().trusted,false);
 // The sampled re-reads 45 s after the close agree: served, and equal to the REST rows.
 await clock.advance(BINGX_KLINE_STREAM_DEFAULTS.verifyDelayMs);
 assert.equal(cache.verify.matched,3);assert.equal(s.status().trusted,true);
 assert.deepEqual(cache.closed('AAAUSDT','5m',60,clock.t),rest.slice(0,60));
 // Next close: AAA's stream candle differs from REST (volume). Detected 45 s later: AAA's series is dropped and nothing
 // is served until 3 more comparisons match (one difference is not enough to degrade for an hour).
 wrong=true;
 await clock.advance(objs[61].time+20-clock.t);for(const sym of ['AAA-USDT','BBB-USDT','CCC-USDT'])ws.frame(pushA(sym,objs[61]));
 await clock.advance(STORED_BY);
 assert.ok(cache.closed('BBBUSDT','5m',60,clock.t),'before the re-read: served');
 await clock.advance(BINGX_KLINE_STREAM_DEFAULTS.verifyDelayMs);
 assert.equal(cache.verify.mismatched,1);assert.equal(cache.degraded(),false);
 assert.equal(cache.lastClosed('AAAUSDT','5m'),null,'the differing series is dropped');
 assert.equal(cache.closed('BBBUSDT','5m',60,clock.t),null,'no coin is served right after a difference');
 // The next REST reads (the scan falls back to them) compare and agree: served again; AAA reseeds from REST.
 for(const sym of ['BBBUSDT','CCCUSDT'])cache.seed(sym,'5m',rest.slice(0,62),clock.t);
 assert.equal(s.status().trusted,true);
 assert.deepEqual(cache.closed('BBBUSDT','5m',60,clock.t),rest.slice(1,61));
 assert.equal(cache.closed('AAAUSDT','5m',60,clock.t),null,'AAA: REST first');
 // The Binance cache (closed flag) is unchanged: no comparisons needed.
 const b=new KlineCache({now:()=>clock.t});b.seed('BTCUSDT','5m',rest.slice(0,63).map(r=>r.slice()),clock.t+M5);
 assert.equal(b.requireRecentMatches,0);assert.equal(b.trusted(),true);
});

test('review: a frame handler error is counted, never thrown out of the socket listener (it would end the process)', async()=>{
 const {s}=makeStream({start:T_BASE+1000});
 s.setSymbols(['AAAUSDT']);const ws=FakeWS.all[0];ws.open();
 s.handleFrame=()=>{throw Error('boom')};
 assert.doesNotThrow(()=>ws.frame(pushA('AAA-USDT',restObjects(1,T_BASE)[0])));
 assert.match(s.status().lastError,/^FRAME_boom/);
});

// Review 2026-12-07 L1: graceMs 2000. A last update of the old candle that comes after the next candle's first push (up to
// 2 s after the close) is taken in, and every rule has stored the candle before the scan starts (close + 3.0~3.15 s).
test('review L1: candles are stored before the scan starts (close + 3 s), late last updates within 2 s included', async()=>{
 const {s,cache,clock}=makeStream({start:T_BASE+1000});
 // Trusted (3 matching comparisons), so the scan-time read below is a cache hit.
 for(let i=0;i<3;i++)cache.noteCheck({symbol:'X',interval:'5m',openTime:T_BASE,equal:true});
 s.setSymbols(['AAAUSDT','BBBUSDT','CCCUSDT']);const ws=FakeWS.all[0];ws.open();
 const hist=restObjects(61,T_BASE);
 for(const sym of ['AAAUSDT','BBBUSDT','CCCUSDT'])cache.seed(sym,'5m',[...restRowsOf(hist)],T_BASE+500);
 const last=hist.at(-1),partial={...last,close:last.open,volume:'1'},next=restObjects(1,T_BASE+M5)[0];
 for(const sym of ['AAA-USDT','BBB-USDT','CCC-USDT'])ws.frame(pushA(sym,partial));
 // AAA: rolled at close + 50 ms, then its true last update arrives out of order at close + 1.5 s.
 await clock.advance(T_BASE+M5+50-clock.t);ws.frame(pushA('AAA-USDT',next));ws.frame(pushA('BBB-USDT',{...last}));ws.frame(pushA('BBB-USDT',next));
 await clock.advance(1450);ws.frame(pushA('AAA-USDT',last));
 // CCC: quiet (its last update came before the close), the line carried later candles.
 await clock.advance(T_BASE+M5+3000-clock.t);
 for(const sym of ['AAAUSDT','BBBUSDT','CCCUSDT'])assert.ok(cache.lastClosed(sym,'5m'),sym+' stored before close + 3 s');
 assert.deepEqual(cache.lastClosed('AAAUSDT','5m'),restRowsOf([last])[0],'the late last update is in');
 assert.deepEqual(cache.lastClosed('CCCUSDT','5m'),restRowsOf([partial])[0]);
 assert.equal(s.status().lateRevisions,0);
 assert.equal(cache.closed('AAAUSDT','5m',60,T_BASE+M5+3150)?.at(-1)?.[4],restRowsOf([last])[0][4],'scan at close + 3.15 s: cache hit with the final value');
});

// Review 2026-12-07 (R1-a): the scan's candidate re-check is counted in the stream status; a re-check that differs drops
// that coin's series and stops serving until 3 comparisons match again; possible misses are estimated from the sampled
// re-reads.
test('review R1-a: candidate re-check counts, invalidation and the missed-candidate estimate in status()', async()=>{
 const objs=restObjects(3,T_BASE+2*M5),rest=restRowsOf(objs);
 let wrong=false;const verify=async()=>wrong?rest.map(r=>{const x=r.slice();x[4]=x[4]+1;return x}):rest;
 const {s,cache,clock}=makeStream({start:T_BASE+1000,verify,opts:{verifySamples:2}});
 s.setSymbols(['AAAUSDT','BBBUSDT']);const ws=FakeWS.all[0];ws.open();
 for(const o of objs.slice(0,2)){await clock.advance(o.time+1000-clock.t);for(const sym of ['AAA-USDT','BBB-USDT'])ws.frame(pushA(sym,o))}
 await clock.advance(objs[2].time+1000-clock.t);for(const sym of ['AAA-USDT','BBB-USDT'])ws.frame(pushA(sym,objs[2]));
 await clock.advance(BINGX_KLINE_STREAM_DEFAULTS.verifyDelayMs);
 assert.equal(s.status().missedEstimate.sampleChecked,4);assert.equal(s.status().missedEstimate.sampleMismatched,0);
 s.noteJudge({type:'NON_CANDIDATE',symbol:'BBBUSDT',interval:'5m'});s.noteJudge({type:'NON_CANDIDATE',symbol:'BBBUSDT',interval:'5m'});
 s.noteJudge({type:'CONFIRM',symbol:'BBBUSDT',interval:'5m',equal:true,fields:[],decisionChanged:false});
 let st=s.status();
 assert.deepEqual([st.candidateConfirm.checked,st.candidateConfirm.matched,st.candidateConfirm.mismatched],[1,1,0]);
 assert.deepEqual(st.missedEstimate,{nonCandidateReads:2,sampleChecked:4,sampleMismatched:0,sampleTolerated:0,sampleMismatchPct:0,upperBound:0});
 assert.ok(cache.lastClosed('AAAUSDT','5m'));assert.equal(st.trusted,true);
 s.noteJudge({type:'CONFIRM',symbol:'AAAUSDT',interval:'5m',equal:false,fields:['close'],openTime:objs[1].time,decisionChanged:true});
 st=s.status();
 assert.deepEqual([st.candidateConfirm.checked,st.candidateConfirm.mismatched,st.candidateConfirm.decisionChanged],[2,1,0+1]);
 assert.equal(st.candidateConfirm.lastMismatch.symbol,'AAAUSDT');assert.equal(cache.lastClosed('AAAUSDT','5m'),null,'AAA dropped: REST next');
 assert.equal(st.trusted,false,'not served until 3 comparisons match again');
 // Sampled re-reads that differ raise the estimate (nonCandidateReads x mismatch share, an upper bound).
 wrong=true;await clock.advance(objs[2].time+M5+1000-clock.t);for(const sym of ['AAA-USDT','BBB-USDT'])ws.frame(pushA(sym,{...objs[2],time:objs[2].time+M5}));
 await clock.advance(BINGX_KLINE_STREAM_DEFAULTS.verifyDelayMs);
 const m=s.status().missedEstimate;assert.ok(m.sampleMismatched>=1);assert.equal(m.upperBound,+(2*m.sampleMismatched/m.sampleChecked).toFixed(1));
});

test('latency log keeps the BINGX_WS path apart', ()=>{
 const log=new BarLatencyLog({now:()=>T_BASE+4000});
 log.record({kind:'SCALP_SIGNAL',barCloseAt:T_BASE,path:'BINGX_WS'});log.record({kind:'SCALP_SIGNAL',barCloseAt:T_BASE,path:'REST'});log.record({kind:'X',barCloseAt:T_BASE,path:'??'});
 assert.deepEqual(Object.keys(log.summary().byPath).sort(),['BINGX_WS','REST']);
});

// #482 integration (2026-12-07): each executor keeps its own decision source (testnet SCALP_TESTNET_KLINE_SOURCE, default
// BINANCE_WS; real account SCALP_KLINE_SOURCE, default BINGX_REST). BingX-deciding executors use the BingX stream cache
// with REST re-judgement of candidates; the stream runs when at least one executor decides on BingX candles.
test('candle routing per executor: Binance cache for BINANCE_WS (#482), BingX stream cache + REST re-judgement otherwise; stream only if one decides on BingX', ()=>{
 const r=(o)=>scalpCandleRouting({env:{},klineStreamOn:true,liveSource:'BINGX_REST',testnetSource:'BINANCE_WS',...o});
 assert.deepEqual(r({}),{stream:true,live:'BINGX_WS_CANDIDATES_REST',testnet:'BINANCE_WS'},'defaults: real account on BingX, testnet on Binance (#482)');
 assert.deepEqual(r({testnetSource:'BINGX_REST'}),{stream:true,live:'BINGX_WS_CANDIDATES_REST',testnet:'BINGX_WS_CANDIDATES_REST'},'testnet set back to BingX: same path');
 assert.deepEqual(r({liveSource:'BINANCE_WS'}),{stream:false,live:'BINANCE_WS',testnet:'BINANCE_WS'},'both on the Binance cache: no BingX stream');
 assert.deepEqual(r({liveSource:'BINANCE_WS',testnetSource:'BINGX_REST'}),{stream:true,live:'BINANCE_WS',testnet:'BINGX_WS_CANDIDATES_REST'});
 assert.deepEqual(r({klineStreamOn:false,liveSource:'BINANCE_WS'}),{stream:true,live:'BINGX_WS_CANDIDATES_REST',testnet:'BINGX_WS_CANDIDATES_REST'},'Binance stream off: nobody uses the Binance cache');
 assert.deepEqual(r({env:{SCALP_BINGX_KLINE_STREAM:'off'}}),{stream:false,live:'BINGX_REST',testnet:'BINANCE_WS'},'switch off: BingX REST as before');
});

test('server wiring: per-executor routing, REST reads seed the BingX cache, #482 Binance path kept, report fields', ()=>{
 const src=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(src,/const SCALP_CANDLES=scalpCandleRouting\(\{env:process\.env,klineStreamOn:KLINE_STREAM_ON,liveSource:SCALP_KLINE_SOURCE,testnetSource:SCALP_TESTNET_KLINE_SOURCE\}\);\s*const SCALP_BINGX_KLINE_ON=SCALP_CANDLES\.stream;/);
 assert.match(src,/const src=testnet\?SCALP_TESTNET_KLINE_SOURCE:SCALP_KLINE_SOURCE,route=testnet\?SCALP_CANDLES\.testnet:SCALP_CANDLES\.live;/);
 // BINANCE_WS (#482) first, else the BingX stream cache (labelled BINGX_WS, so the executor re-judges candidates on REST).
 assert.match(src,/closedCandles:KLINE_STREAM_ON&&src==='BINANCE_WS'\?\(symbol,interval,count\)=>scalpWsClosedCandles\(symbol,interval,count\)\s*:SCALP_BINGX_KLINE_ON\?\(symbol,interval,count\)=>\{const rows=bingxKlineCache\.closed\(symbol,interval,count,Date\.now\(\)\);return rows\?withCandleSource\(rows,'BINGX_WS'\):null\}:null,/);
 assert.match(src,/onCacheJudge:route==='BINGX_WS_CANDIDATES_REST'\?ev=>bingxKlineStream\.noteJudge\(ev\):null,/);
 assert.match(src,/if\(SCALP_BINGX_KLINE_ON&&interval==='5m'\)try\{bingxKlineCache\.seed\(symbol,interval,rows,readAt\)\}catch\{\}/);
 // The hooks go to both executors (the testnet with its own source).
 assert.equal((src.match(/\.\.\.scalpKlineHooks\(\{testnet:true\}\)/g)||[]).length,1);assert.equal((src.match(/\.\.\.scalpKlineHooks\(\)/g)||[]).length,1);
 // Only BingX-deciding executors' coins are subscribed.
 assert.match(src,/\.filter\(\(\[ex,route\]\)=>ex&&route!=='BINANCE_WS'\)/);
 assert.match(src,/report\.bingxKlineStream=\{\.\.\.bingxKlineStream\.status\(\),scalpDecisionSource:SCALP_CANDLES\.live,scalpTestnetDecisionSource:SCALP_CANDLES\.testnet\}/);
 assert.match(src,/setInterval\(refreshBingxKlineSymbols,20000\)/);
});
