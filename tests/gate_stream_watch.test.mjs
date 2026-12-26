import test from 'node:test';
import assert from 'node:assert/strict';
import {GateTickerStream,summaryMarks} from '../gate_ticker_stream.mjs';
import {GateKlineStream} from '../gate_kline_stream.mjs';
import {GateStreamAlerts} from '../gate_stream_watch.mjs';

function harness(){
 let time=1_800_000_000_000;
 const sockets=[],timers=new Set();
 const opts={
  now:()=>time,
  setTimer(fn,ms){const timer={at:time+ms,fn};timers.add(timer);return timer},
  clearTimer(timer){timers.delete(timer)},
  WebSocketImpl:class extends EventTarget{
   constructor(){super();sockets.push(this);this.sent=[]}
   emit(name,props={}){this.dispatchEvent(Object.assign(new Event(name),props))}
   push(channel,result){this.emit('message',{data:JSON.stringify({channel,event:'update',result})})}
   send(msg){this.sent.push(JSON.parse(msg))}
   close(){this.closed=true}
  },
 };
 function advance(ms){
  const end=time+ms;
  for(;;){
   const t=[...timers].sort((a,b)=>a.at-b.at)[0];
   if(!t||t.at>end)break;
   timers.delete(t);time=t.at;t.fn();
  }
  time=end;
 }
 return {opts,sockets,advance,timers};
}

for(const Type of [GateTickerStream,GateKlineStream]){
 test(Type.name+' reconnects when the only traffic is pongs',()=>{
  const {opts,sockets,advance}=harness(),feed=new Type({...opts,dataIdleMs:30000});
  feed.setContracts(['BTCUSDT']);sockets[0].emit('open');
  for(let i=0;i<4;i++){
   sockets[0].emit('message',{data:'{"channel":"futures.pong"}'});
   advance(10000);
  }
  assert.equal(sockets[0].closed,true);
  assert.match(feed.status().lastError,/^NO_.*_DATA$/);
  advance(1000);
  assert.equal(sockets.length,2);
  feed.stop();
 });
 test(Type.name+' retries a stuck handshake even on the first connection, ignores stale events and reopens the latest set',()=>{
  const {opts,sockets,advance,timers}=harness(),feed=new Type(opts);
  feed.setContracts(['BTCUSDT']);
  advance(9999);
  assert.equal(sockets[0].closed,undefined);
  feed.setContracts(['SOLUSDT']);
  advance(1);
  assert.equal(sockets[0].closed,true);
  assert.equal(feed.status().connectTimeouts,1);
  advance(1000);
  assert.equal(sockets.length,2);
  sockets[0].emit('open');sockets[0].emit('error');sockets[0].emit('close');
  assert.equal(sockets[0].sent.length,0);
  sockets[1].emit('open');
  assert.equal(sockets[1].sent[0].payload.at(-1),'SOL_USDT');
  advance(11000);
  assert.equal(sockets.length,2);
  assert.equal(feed.status().openFailures,1);
  assert.equal(feed.status().state,'OPEN');
  feed.stop();
  assert.equal(timers.size,0);
 });
 test(Type.name+' retries on error without close, backs off once on error+close and cancels pending work',()=>{
  const {opts,sockets,advance,timers}=harness(),feed=new Type(opts);
  feed.setContracts(['BTCUSDT']);
  sockets[0].emit('error',{error:new Error('handshake failed')});
  advance(1000);
  assert.equal(sockets.length,2);
  sockets[1].emit('error');sockets[1].emit('close');
  advance(1999);assert.equal(sockets.length,2);
  advance(1);assert.equal(sockets.length,3);
  sockets[2].emit('open');sockets[2].emit('error');
  assert.equal(feed.status().subscribed,0);
  assert.equal(feed.status().openFailures,2);
  feed.setContracts([]);
  advance(20000);assert.equal(sockets.length,3);
  feed.setContracts(['BTCUSDT']);feed.stop();advance(60000);
  assert.equal(sockets.length,4);assert.equal(timers.size,0);
 });
 test(Type.name+' failed subscription send never counts as subscribed',()=>{
  const {opts,sockets,advance}=harness(),feed=new Type(opts);
  feed.setContracts(['BTCUSDT']);
  sockets[0].send=()=>{throw Error('send failed')};
  sockets[0].emit('open');
  assert.equal(feed.status().subscribed,0);
  advance(1000);sockets[1].emit('open');
  assert.equal(feed.status().subscribed,1);
  feed.stop();
 });
}

test('200 klines: a single stalled shard is replaced, 140 healthy contracts stay on their sockets',()=>{
 const {opts,sockets,advance}=harness(),s=new GateKlineStream(opts);
 s.setContracts(Array.from({length:200},(_,i)=>'X'+i+'USDT'));
 for(const i of [0,2,3])sockets[i].emit('open');
 advance(1000);assert.equal(s.status().subscribed,140);
 advance(10000);assert.equal(sockets.length,5);
 assert.equal(s.status().state,'DEGRADED');
 sockets[4].emit('open');
 advance(1000);
 assert.equal(s.status().subscribed,200);
 assert.equal(s.status().openConnections,4);
 assert.equal(s.status().receivingConnections,0);
 for(const i of [0,2,3,4]){
  const ws=sockets[i];
  assert.equal(ws.closed,undefined);
  ws.push('futures.candlesticks',[{t:1797565800,o:2,h:3,l:1,c:2,v:5,n:'5m_'+ws.sent[0].payload[1]}]);
 }
 assert.equal(s.status().receivingConnections,4);
 assert.equal(new Set(sockets.flatMap(ws=>ws.sent.map(x=>x.payload[1]))).size,200);
 sockets[4].emit('error');assert.equal(s.status().receivingConnections,3);
 s.stop();
});

test('summary uses newer REST mark even when a last-only WS push just arrived',()=>{
 const {opts,sockets,advance}=harness(),s=new GateTickerStream(opts);
 s.setContracts(['BTCUSDT']);sockets[0].emit('open');
 sockets[0].push('futures.tickers',{contract:'BTC_USDT',mark_price:'100'});
 advance(10000);
 sockets[0].push('futures.tickers',{contract:'BTC_USDT',last:'110'});
 assert.equal(summaryMarks(new Map([['BTC-USDT',105]]),opts.now()-5000,s).live,0);
 advance(5001);assert.equal(s.status().live,0);
 s.stop();
});

test('one warning after a minute and one recovery after stable market data, independent of another feed',async()=>{
 const {opts,advance}=harness(),sent=[];
 const alerts=new GateStreamAlerts({notify:async t=>{sent.push(t);return true},now:opts.now});
 const ticker={enabled:true,contracts:12,state:'CONNECTING',subscribed:0,live:0};
 const candle={enabled:true,contracts:200,state:'DEGRADED',subscribed:140,connections:4,receivingConnections:3};
 const check=()=>Promise.all([alerts.check('ticker',ticker),alerts.check('kline',candle)]);
 await check();advance(59000);await check();assert.equal(sent.length,0);
 advance(1000);await check();await check();assert.equal(sent.length,2);
 assert.match(sent[0],/가격 수신 장애/);assert.match(sent[1],/140\/200/);
 Object.assign(candle,{state:'OPEN',subscribed:200});
 Object.assign(ticker,{state:'OPEN',subscribed:12});
 advance(60000);await check();assert.equal(sent.length,2);
 candle.receivingConnections=4;ticker.live=12;await check();
 advance(10000);ticker.live=0;await check();
 advance(10000);await check();assert.equal(sent.length,3);assert.match(sent[2],/5분봉 수신 복구/);
 ticker.live=12;await check();advance(20000);await check();await check();
 assert.equal(sent.length,4);assert.match(sent[3],/가격 수신 복구/);
 ticker.state='IDLE';await check();advance(100000);await check();assert.equal(sent.length,4);
});

test('notification backpressure and failed sends do not create duplicate warnings',async()=>{
 const {opts,advance}=harness();let calls=0,finish;
 const alerts=new GateStreamAlerts({now:opts.now,notify:()=>{calls++;return new Promise(resolve=>{finish=resolve})}});
 const status={enabled:true,contracts:2,subscribed:0,state:'CONNECTING',live:0};
 const check=()=>alerts.check('ticker',status);
 await check();advance(60000);
 const first=check();advance(10000);await check();assert.equal(calls,1);
 finish(false);await first;await check();assert.equal(calls,1);
 advance(60000);const retry=check();assert.equal(calls,2);finish(true);await retry;
 await check();assert.equal(calls,2);
});
