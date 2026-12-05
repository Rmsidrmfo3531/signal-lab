// Real-account user data stream -> Telegram trade alerts within 1-2 s (user 2026-12-05 17:22 / 17:53).
// No network: a fake WebSocket, a fake signed client and fake timers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {BingxUserStream,createOrderFillTracker,decodeStreamFrame,BINGX_USER_STREAM_URL} from '../bingx_user_stream.mjs';
import {ManualLedger} from '../manual_ledger.mjs';
import {manualTradeText} from '../live_telegram.mjs';
import {tagOrigins,createVenuePositionsReader} from '../venue_positions.mjs';
import {BingXTradeClient} from '../live_clients.mjs';
import {realTradeStreamHTML} from '../public/live_control.js';

const KEY='LkTestListenKey0123456789abcdefABCDEF0123456789';
const gz=obj=>{const b=gzipSync(Buffer.from(typeof obj==='string'?obj:JSON.stringify(obj)));return b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)};
function timers(){
 let t=1_800_000_000_000,seq=0;const list=new Map();
 return {now:()=>t,set:(fn,ms)=>{const id=++seq;list.set(id,{fn,at:t+ms});return id},clear:id=>list.delete(id),
  async advance(ms){const end=t+ms;for(;;){const due=[...list.entries()].filter(([,x])=>x.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
   if(!due)break;list.delete(due[0]);t=due[1].at;due[1].fn();await new Promise(r=>setImmediate(r))}t=end;await new Promise(r=>setImmediate(r))},
  pending:()=>list.size};
}
function fakeSockets(){
 const all=[];
 class FakeWS{constructor(url){this.url=url;this.sent=[];this.closed=false;all.push(this)}send(x){this.sent.push(x)}close(){this.closed=true}
  open(){this.onopen?.()}push(data){this.onmessage?.({data})}drop(){this.onclose?.({code:1006})}}
 return {FakeWS,all,last:()=>all.at(-1)};
}
function keyClient(){
 const c={issued:0,extended:[],deleted:[],failCreate:0,failExtend:false,
  async createListenKey(){if(c.failCreate>0){c.failCreate--;throw Object.assign(Error('down'),{code:'NETWORK_UNREACHABLE'})}c.issued++;return KEY+c.issued},
  async extendListenKey(k){if(c.failExtend)throw Object.assign(Error('gone'),{code:'VENUE_ERROR_80001'});c.extended.push(k)},
  async deleteListenKey(k){c.deleted.push(k)}};
 return c;
}
const flush=()=>new Promise(r=>setImmediate(r));
const order=(o={})=>({e:'ORDER_TRADE_UPDATE',E:1_800_000_000_500,o:{s:'BTC-USDT',c:'',i:'1711312357852147712',S:'BUY',o:'MARKET',q:'0.01',p:'0',ap:'50000',x:'TRADE',X:'FILLED',
 N:'USDT',n:'-0.25',T:1_800_000_000_400,wt:'MARK_PRICE',ps:'BOTH',rp:'0',z:'0.01',...o}});

test('stream frames: gzip is inflated, Ping is answered Pong, bad frames are counted and ignored, 19-digit ids stay exact',async()=>{
 assert.equal(decodeStreamFrame(gz('Ping')),'Ping');
 assert.equal(decodeStreamFrame('{"a":1}'),'{"a":1}');
 assert.equal(decodeStreamFrame(new Uint8Array([0x1f,0x8b,1,2,3]).buffer),null,'corrupt gzip');
 const tm=timers(),ws=fakeSockets(),c=keyClient(),fills=[],logs=[];
 const s=new BingxUserStream({client:c,WebSocketImpl:ws.FakeWS,now:tm.now,setTimer:tm.set,clearTimer:tm.clear,log:m=>logs.push(m),onFill:f=>fills.push(f)});
 s.start();await flush();
 assert.equal(ws.last().url,`${BINGX_USER_STREAM_URL}?listenKey=${KEY}1`);
 ws.last().open();assert.equal(s.status().state,'OPEN');assert.equal(s.status().connected,true);
 ws.last().push(gz('Ping'));await flush();assert.deepEqual(ws.last().sent,['Pong']);
 ws.last().push(gz('not json'));ws.last().push(gz([1,2]));ws.last().push(gz({e:'ORDER_TRADE_UPDATE',o:{s:'BTC-USDT',S:'SIDEWAYS',i:'1',X:'FILLED',z:'1'}}));
 ws.last().push(new Uint8Array([0x1f,0x8b,9,9]).buffer);await flush();
 assert.equal(s.status().ignored,4);assert.equal(fills.length,0);
 ws.last().push(gz(order()));await flush();
 assert.equal(fills.length,1);assert.equal(fills[0].orderId,'1711312357852147712','exact order id (above 2^53)');
 assert.deepEqual([fills[0].qty,fills[0].price,fills[0].fee,fills[0].pnl,fills[0].positionSide,fills[0].at],[0.01,50000,-0.25,0,'BOTH',1_800_000_000_400]);
 ws.last().push(gz(order()));await flush();assert.equal(fills.length,1,'the same finished order is reported once');
 const shown=JSON.stringify(s.status())+logs.join('\n');assert.ok(!shown.includes(KEY),'the listenKey is never in the status or the log');
 s.stop();assert.deepEqual(c.deleted,[KEY+'1']);assert.equal(s.status().state,'OFF');
});

test('partial fills of one order become one fill (total quantity, average price); P&L and fee only for a one-step fill',()=>{
 const t=createOrderFillTracker(),at={receivedAt:1};
 const ev=o=>t.ingest({s:'ETH-USDT',i:'77',S:'SELL',o:'LIMIT',ps:'SHORT',...o},at);
 assert.equal(ev({X:'NEW',z:'0'}).fill,null);
 assert.equal(ev({X:'PARTIALLY_FILLED',z:'1',ap:'3000',n:'-0.1',rp:'0',T:10}).fill,null);
 assert.equal(ev({X:'PARTIALLY_FILLED',z:'2.5',ap:'3002',n:'-0.15',rp:'0',T:20}).fill,null);
 const f=ev({X:'FILLED',z:'3',ap:'3004',n:'-0.05',rp:'0',T:30}).fill;
 assert.deepEqual([f.qty,f.price,f.at,f.positionSide,f.single,f.fee,f.pnl],[3,3004,30,'SHORT',false,null,null],'merged; the per-event fee is not trusted');
 // A one-step close: realized profit and commission used as they are.
 const t2=createOrderFillTracker();
 const g=t2.ingest({s:'ETH-USDT',i:'78',S:'BUY',o:'MARKET',ps:'SHORT',X:'FILLED',z:'3',ap:'2990',n:'-0.4',rp:'42',T:40},at).fill;
 assert.deepEqual([g.single,g.pnl,g.fee],[true,42,-0.4]);
 // A limit order first seen when already finished (its earlier events may have been missed): no P&L / fee.
 const h=t2.ingest({s:'ETH-USDT',i:'79',S:'BUY',o:'LIMIT',X:'FILLED',z:'1',ap:'2990',n:'-0.4',rp:'1',T:41},at).fill;
 assert.deepEqual([h.single,h.pnl,h.fee],[false,null,null]);
 // Canceled after a partial fill: reported with the filled part; canceled with nothing filled: no fill.
 assert.equal(t2.ingest({s:'ETH-USDT',i:'80',S:'BUY',o:'LIMIT',X:'CANCELED',z:'0'},at).fill,null);
 const k=t2.ingest({s:'ETH-USDT',i:'81',S:'BUY',o:'LIMIT',X:'NEW',z:'0'},at);assert.equal(k.fill,null);
 assert.equal(t2.ingest({s:'ETH-USDT',i:'81',S:'BUY',o:'LIMIT',X:'CANCELED',z:'0.4',ap:'2900',n:'-0.01',rp:'0',T:50},at).fill.qty,0.4);
 assert.ok(t2.ingest({s:'eth',i:'82',S:'BUY',X:'FILLED',z:'1'},at).ignored);
});

test('listenKey: renewed every 30 min; a failed renewal or listenKeyExpired issues a new key; drops reconnect with exponential back-off',async()=>{
 const tm=timers(),ws=fakeSockets(),c=keyClient(),logs=[];
 const s=new BingxUserStream({client:c,WebSocketImpl:ws.FakeWS,now:tm.now,setTimer:tm.set,clearTimer:tm.clear,idleMs:10*60000,log:m=>logs.push(m)});
 s.start();await flush();ws.last().open();
 const keepAlive=()=>{ws.last().push('Ping')};
 for(let i=0;i<6;i++){keepAlive();await tm.advance(5*60000)}
 await tm.advance(1);await flush();
 assert.deepEqual(c.extended,[KEY+'1'],'PUT after 30 min');assert.equal(s.status().listenKeyRenewals,1);assert.equal(ws.all.length,1);
 // Renewal refused: new key, new socket.
 c.failExtend=true;for(let i=0;i<6;i++){keepAlive();await tm.advance(5*60000)}await flush();
 assert.equal(s.status().listenKeyRenewFailures,1);assert.equal(s.status().state,'BACKOFF');assert.match(s.status().lastError,/^LISTEN_KEY_EXTEND_VENUE_ERROR_80001$/);
 await tm.advance(1000);await flush();assert.equal(ws.all.length,2);assert.equal(ws.last().url.endsWith(KEY+'2'),true);
 ws.last().open();c.failExtend=false;
 // listenKeyExpired event: a new key is read; that read fails once (network) and is retried with a longer wait.
 ws.last().push(gz({e:'listenKeyExpired',E:1}));await flush();assert.equal(s.status().lastError,'LISTEN_KEY_EXPIRED');
 const d0=s.status().nextRetryAt-tm.now(),r0=s.status().reconnects;
 c.failCreate=1;await tm.advance(d0);await flush();
 assert.equal(s.status().lastError,'LISTEN_KEY_NETWORK_UNREACHABLE');
 assert.equal(s.status().nextRetryAt-tm.now(),d0*2,'exponential back-off');assert.equal(s.status().reconnects,r0+1);
 await tm.advance(d0*2);await flush();assert.ok(ws.last().url.endsWith(KEY+'3'));
 // A plain drop keeps the still-valid key.
 const sockets=ws.all.length;ws.last().drop();await tm.advance(s.status().nextRetryAt-tm.now());await flush();
 assert.equal(ws.all.length,sockets+1);assert.ok(ws.last().url.endsWith(KEY+'3'));assert.equal(c.issued,3);
 ws.last().open();await tm.advance(60000);
 ws.last().drop();assert.equal(s.status().nextRetryAt-tm.now(),1000,'a connection that stayed up resets the back-off');
 // Silence: reconnect after idleMs.
 await tm.advance(1000);await flush();ws.last().open();const n=ws.all.length;
 await tm.advance(10*60000+5*60000);await flush();assert.ok(ws.all.length>n||s.status().lastError==='IDLE_TIMEOUT');
 assert.equal(s.status().lastError,'IDLE_TIMEOUT');
 assert.ok(logs.length>=5&&logs.every(l=>!l.includes(KEY)&&!l.includes('listenKey=')),'reconnect logs carry reason codes only');
 assert.ok(!JSON.stringify(s.status()).includes(KEY));
 s.stop();assert.equal(tm.pending(),0,'no timer left after stop');
});

test('no client or no WebSocket: disabled, nothing thrown',()=>{
 const s=new BingxUserStream({client:{},WebSocketImpl:class{}});s.start();assert.equal(s.status().state,'DISABLED');assert.equal(s.status().lastError,'NO_CLIENT');
 const t=new BingxUserStream({client:keyClient(),WebSocketImpl:null});t.start();assert.equal(t.status().lastError,'NO_WEBSOCKET');
 assert.equal(realTradeStreamHTML({enabled:false,state:'SWITCH_OFF'}).includes('꺼짐'),true);
 assert.match(realTradeStreamHTML({enabled:true,state:'OPEN',lastMessageAt:1,reconnects:2}),/실시간 체결 연결됨[\s\S]*재연결 2회/);
 assert.match(realTradeStreamHTML({enabled:true,state:'BACKOFF',reconnects:3,lastError:'SOCKET_CLOSED'}),/재연결 중/);
});

test('signed client: listenKey POST / PUT / DELETE accept the unwrapped answer and an empty body; errors never carry the key',async()=>{
 const calls=[];let answer=JSON.stringify({listenKey:KEY});let status=200;
 const fetcher=async(url,init)=>{calls.push({url,method:init.method,apiKey:init.headers['X-BX-APIKEY']});
  return new Response(answer,{status,headers:{'content-type':'application/json'}})};
 const c=new BingXTradeClient({apiKey:'test-api-key',secret:'test-secret',mode:'LIVE',fetcher,now:()=>1_800_000_000_000});
 assert.equal(await c.createListenKey(),KEY);
 assert.match(calls[0].url,/^https:\/\/open-api\.bingx\.com\/openApi\/user\/auth\/userDataStream\?recvWindow=5000&timestamp=1800000000000&signature=[0-9a-f]{64}$/);
 assert.equal(calls[0].method,'POST');assert.equal(calls[0].apiKey,'test-api-key');
 answer=JSON.stringify({code:0,data:{listenKey:KEY}});assert.equal(await c.createListenKey(),KEY,'wrapped answer too');
 answer='';assert.equal(await c.extendListenKey(KEY),null);assert.equal(calls.at(-1).method,'PUT');assert.match(calls.at(-1).url,new RegExp(`listenKey=${KEY}`));
 answer='{}';await c.deleteListenKey(KEY);assert.equal(calls.at(-1).method,'DELETE');
 answer=JSON.stringify({code:80001,msg:`listenKey ${KEY} not found`});
 await assert.rejects(c.extendListenKey(KEY),e=>e.code==='VENUE_ERROR_80001'&&!e.message.includes(KEY));
 answer=JSON.stringify({listenKey:'short'});await assert.rejects(c.createListenKey(),e=>e.code==='LISTEN_KEY_INVALID');
 status=500;answer='oops';await assert.rejects(c.createListenKey(),e=>e.code==='HTTP_500');
});

test('position reader: freshAfter forces a read started after the stream fill, past the 3 s cache',async()=>{
 let t=1000,reads=0;
 const r=createVenuePositionsReader({read:async()=>{reads++;return [{symbol:'BTC-USDT',positionSide:'BOTH',positionAmt:String(reads)}]},now:()=>t});
 await r.snapshot();assert.equal(reads,1);t+=500;await r.snapshot();assert.equal(reads,1,'cached');
 const s=await r.snapshot([],[],{freshAfter:t});assert.equal(reads,2);assert.equal(s.venuePositions[0].size,2);
 await r.snapshot([],[],{freshAfter:t});assert.equal(reads,2,'already read at or after that time');
});

// ---- manual ledger: stream fills confirm alerts at once ------------------------------------------------------------
const row=(o={})=>({symbol:'BTCUSDT',venueSymbol:'BTC-USDT',positionSide:'BOTH',direction:'LONG',size:0.01,avg:50000,mark:50000,unrealized:0,leverage:10,marginMode:'CROSSED',...o});
const snap=(at,rows,copy=[],scalp=[])=>({venuePositions:tagOrigins(rows,copy,scalp),venuePositionsAt:at,venuePositionsError:null});
function ledger({copy=[],fills=null,getOrder=null}={}){
 let t=1_800_000_000_000;const clock={now:()=>t,add:ms=>(t+=ms)};
 const events=[],sent=[],rest={fillOrders:0,fillHistory:0,getOrder:0};
 const client={income:async()=>[],
  fillOrders:async q=>{rest.fillOrders++;return (fills??[]).filter(f=>f.time>q.startTs&&f.time<=q.endTs)},
  fillHistory:async q=>{rest.fillHistory++;return (fills??[]).filter(f=>f.symbol===q.symbol&&f.time>q.startTs&&f.time<=q.endTs)},
  getOrder:async(...a)=>{rest.getOrder++;if(getOrder)return getOrder(...a);throw Error('no order read expected')}};
 const m=new ManualLedger({now:clock.now,client,copyRecords:()=>copy,onEvent:e=>events.push(e),copyOrderAlerts:true,
  sendTelegram:async e=>{sent.push({e,at:clock.now()});return {ok:true,chatType:'channel'}}});
 return {m,clock,events,sent,rest};
}
const sfill=(o={})=>({orderId:'501',symbol:'BTC-USDT',side:'BUY',positionSide:'BOTH',status:'FILLED',qty:0.01,price:50000,fee:-0.25,pnl:0,single:true,...o});

test('manual open, add and full close are confirmed from the stream within the second, with no fill-history read',async()=>{
 const {m,clock,events,sent,rest}=ledger();
 const t0=clock.now();m.observe(snap(t0,[]));
 // Fill at t0+3000, heard 150 ms later; two fresh reads 300 ms apart (stream-triggered).
 const fillAt=clock.add(3000);clock.add(150);
 assert.equal(m.ingestStreamFill(sfill({at:fillAt,receivedAt:clock.now()})),true);
 m.observe(snap(clock.add(200),[row()]));assert.equal(m.awaitingConfirmRead(),true,'a new lane needs its second read');
 m.observe(snap(clock.add(300),[row()]));assert.equal(m.awaitingConfirmRead(),false);
 await m.settleNotifications({fast:true});await m.deliverAlerts();
 assert.equal(events.length,1);assert.equal(events[0].type,'MANUAL_OPEN');assert.equal(events[0].via,'STREAM');
 assert.match(manualTradeText(events[0]),/수동 \| 신규 진입[\s\S]*수량 0\.01 · 진입 체결가 50,000 USDT[\s\S]*수수료 0\.25 USDT \(거래소 체결\)/);
 assert.equal(sent.length,1);assert.ok(sent[0].at-fillAt<=1000,`sent ${sent[0].at-fillAt} ms after the fill`);
 assert.deepEqual(rest,{fillOrders:0,fillHistory:0,getOrder:0});
 // Add: one read (existing lane).
 const addAt=clock.add(10000);m.ingestStreamFill(sfill({orderId:'502',qty:0.02,price:51000,fee:-0.5,at:addAt,receivedAt:clock.add(100)}));
 m.observe(snap(clock.add(200),[row({size:0.03,avg:50666.67})]));
 await m.settleNotifications({fast:true});await m.deliverAlerts();
 assert.equal(events.at(-1).type,'MANUAL_ADD');assert.equal(events.at(-1).size,0.02);
 // Full close: two empty reads, realized P&L and fee from the stream.
 const closeAt=clock.add(10000);m.ingestStreamFill(sfill({orderId:'503',side:'SELL',qty:0.03,price:52000,fee:-0.78,pnl:40,at:closeAt,receivedAt:clock.add(120)}));
 m.observe(snap(clock.add(200),[]));m.observe(snap(clock.add(300),[]));
 await m.settleNotifications({fast:true});await m.deliverAlerts();
 const close=events.at(-1);assert.equal(close.type,'MANUAL_SETTLED');assert.equal(close.netUSD,39.22);
 assert.match(manualTradeText(close),/전량 익절[\s\S]*순손익 \+\$39\.22 \(거래소 체결/);
 assert.equal(sent.length,3);assert.ok(sent[2].at-closeAt<=1000);
 // The polling path later finds nothing left to send: no duplicate.
 clock.add(60000);await m.settle();await m.recoverFastTrades();await m.deliverAlerts();
 assert.equal(sent.length,3);assert.equal(m.alertStatus().pending,0);
 // Latency report.
 const L=m.latencyStatus();assert.equal(L.count,3);assert.deepEqual(L.byVia,{STREAM:3});
 assert.ok(L.medianSec<=1&&L.maxSec<=1);assert.ok(L.stageMedianSec.detect<=0.2);
 assert.deepEqual(Object.keys(L.recent[0]).sort(),['at','confirmSec','detectSec','origin','sendSec','totalSec','type','via']);
});

test('the polling path and the stream never alert the same order twice, whichever comes first',async()=>{
 const t0=1_800_000_000_000,fills=[];
 const {m,clock,events,sent,rest}=ledger({fills});
 m.observe(snap(t0,[row({size:2})]));
 const at=clock.add(15000);m.observe(snap(at,[row({size:1})]));
 const raw={orderId:'601',symbol:'BTC-USDT',side:'SELL',positionSide:'BOTH',qty:1,price:51000,time:at-1000,realizedPnl:10,fee:-0.2};
 fills.push(raw);
 clock.add(2000);await m.settleNotifications();assert.equal(events.length,1,'polling confirmed it');assert.equal(events[0].via,'POLL');
 // The stream's copy of the same order arrives late: nothing new.
 m.ingestStreamFill(sfill({orderId:'601',side:'SELL',qty:1,price:51000,pnl:10,fee:-0.2,at:at-1000,receivedAt:at-900}));
 await m.settleNotifications({fast:true});await m.settle();await m.deliverAlerts();
 assert.equal(events.length,1);assert.equal(sent.length,1);
 assert.ok(rest.fillOrders>=1);
});

test('one-way stream fill missing P&L (several partial fills) reads the order once; a hedge account keeps LONG and SHORT apart',async()=>{
 const {m,clock,events,rest}=ledger({getOrder:async(symbol,{orderId})=>({order:{orderId,symbol,side:'SELL',positionSide:'LONG',status:'FILLED',executedQty:'1',profit:'5',commission:'-0.1'}})});
 const hedge=o=>row({positionSide:o.direction,...o});
 m.observe(snap(clock.now(),[hedge({direction:'LONG',size:2}),hedge({direction:'SHORT',size:3})]));
 const at=clock.add(5000);
 // Long lane: partial close in two partial fills (no P&L / fee from the stream). Short lane: an add in the same second.
 m.ingestStreamFill(sfill({orderId:'701',side:'SELL',positionSide:'LONG',qty:1,price:51000,pnl:null,fee:null,single:false,at,receivedAt:at+100}));
 m.ingestStreamFill(sfill({orderId:'702',side:'SELL',positionSide:'SHORT',qty:1,price:51000,fee:-0.1,pnl:0,at,receivedAt:at+100}));
 m.observe(snap(clock.add(300),[hedge({direction:'LONG',size:1}),hedge({direction:'SHORT',size:4})]));
 await m.settleNotifications({fast:true});
 const byDir=Object.fromEntries(events.map(e=>[e.direction,e]));
 assert.equal(byDir.LONG.type,'MANUAL_REDUCE');assert.equal(byDir.LONG.netUSD,4.9);assert.equal(byDir.LONG.to,1);
 assert.equal(byDir.SHORT.type,'MANUAL_ADD');assert.equal(byDir.SHORT.to,4);
 assert.equal(rest.getOrder,1,'only the order without P&L is read');assert.equal(rest.fillOrders+rest.fillHistory,0);
});

test('origin: a scalp lane alerts as 단타, a copy order is confirmed from the stream without an order read',async()=>{
 const t0=1_800_000_000_000;
 const scalp={id:'sc1',alertOrigin:'SCALP',alertOwnerId:'sc1',symbol:'ETHUSDT',venueSymbol:'ETH-USDT',direction:'SHORT',status:'SUBMITTING',createdAt:t0+1000};
 const copyRec={id:'cp1',alertOrigin:'COPY',alertOwnerId:'cp1',symbol:'BTCUSDT',venueSymbol:'BTC-USDT',direction:'LONG',status:'OPEN',leverage:10,openedAt:t0+1000,
  fillOrders:[{id:'801',side:'BUY',notice:{tag:'open.1',from:0,at:t0+2000}}]};
 const {m,clock,events,rest}=ledger({copy:[scalp,copyRec]});
 m.observe(snap(t0,[]));
 const at=clock.add(3000);
 m.ingestStreamFill(sfill({orderId:'900',symbol:'ETH-USDT',side:'SELL',positionSide:'BOTH',qty:2,price:3000,fee:-0.3,pnl:0,at,receivedAt:at+80}));
 m.ingestStreamFill(sfill({orderId:'801',qty:0.01,price:50000,fee:-0.25,pnl:0,at,receivedAt:at+80}));
 await m.confirmCopyOrder('801');
 m.observe(snap(clock.add(250),[row({symbol:'ETHUSDT',venueSymbol:'ETH-USDT',direction:'SHORT',size:2,avg:3000}),row()],[copyRec],[]));
 await m.settleNotifications({fast:true});
 const heads=events.map(e=>manualTradeText(e).split('\n')[0]).sort();
 assert.deepEqual(heads,['[카피] 📌 포지션 진입','단타 | 신규 진입']);
 assert.equal(events.find(e=>e.alertOrigin==='COPY').via,'STREAM');assert.equal(rest.getOrder,0);
 assert.equal(m.status().open.length,0,'neither becomes a manual record');
 await m.settleNotifications({fast:true});await m.settle();assert.equal(events.length,2,'never twice (copy receipt + position lane share one order key)');
});

test('stream down: the 3 s polling path still confirms and sends every alert; it is measured as POLL',async()=>{
 const fills=[];const {m,clock,events,sent}=ledger({fills});
 m.observe(snap(clock.now(),[]));
 const a=clock.add(3000);m.observe(snap(a,[row()]));const b=clock.add(3000);m.observe(snap(b,[row()]));
 fills.push({orderId:'1001',symbol:'BTC-USDT',side:'BUY',positionSide:'BOTH',qty:0.01,price:50000,time:a-500,realizedPnl:0,fee:-0.25});
 await m.settleNotifications({fast:true});assert.equal(events.length,0,'no stream fill: the fast path does nothing');
 clock.add(1600);await m.settleNotifications();await m.deliverAlerts();
 assert.equal(events.length,1);assert.equal(sent.length,1);
 const L=m.latencyStatus();assert.deepEqual(L.byVia,{POLL:1});assert.equal(L.recent[0].totalSec,(clock.now()-(a-500))/1000);
 assert.ok(L.recent[0].detectSec>0);
});

test('a malformed stream fill is refused and never reaches an alert',()=>{
 const {m}=ledger();
 for(const bad of [null,{},sfill({qty:0}),sfill({price:-1}),sfill({side:'HOLD'}),sfill({at:0}),sfill({orderId:''})])assert.equal(m.ingestStreamFill(bad),false);
 assert.equal(m.streamFills.size,0);
});

test('server: the stream is real-account only, switch REAL_TRADE_STREAM=off, alerts only, reported with latency',async()=>{
 const fs=await import('node:fs');const src=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(src,/REAL_TRADE_STREAM_SWITCH=String\(process\.env\.REAL_TRADE_STREAM\?\?'on'\)\.trim\(\)\.toLowerCase\(\)==='off'\?'off':'on'/);
 assert.match(src,/if\(manualLedger&&REAL_TRADE_STREAM_SWITCH==='on'&&realBingxClient\?\.mode==='LIVE'&&/);
 assert.match(src,/latency:manualLedger\.latencyStatus\(\),stream:realTradeStreamStatus\(\)/);
 const block=src.slice(src.indexOf('function fastRealTradeCycle'),src.indexOf('realTradeStream.start()'));
 assert.ok(block.length>200);
 assert.doesNotMatch(block,/placeOrder|cancelOrder|setLeverage|setMarginType|\.close\(|disarm|arm\(/,'no order or trading switch in the stream path');
 const upd=fs.readFileSync(new URL('../updater.mjs',import.meta.url),'utf8');assert.match(upd,/'bingx_user_stream\.mjs'/);
});

// ---- review 2026-12-05: per-event n / rp are not trusted across a reconnect gap; the key is renewed on its own age ----
test('reconnect gap: an order seen before a drop and finished after it carries no stream P&L / fee (the ledger reads the order)',async()=>{
 const tm=timers(),ws=fakeSockets(),c=keyClient(),fills=[];
 const s=new BingxUserStream({client:c,WebSocketImpl:ws.FakeWS,now:tm.now,setTimer:tm.set,clearTimer:tm.clear,onFill:f=>fills.push(f)});
 s.start();await flush();ws.last().open();
 const ev=o=>ws.last().push(gz({e:'ORDER_TRADE_UPDATE',E:tm.now(),o:{s:'ETH-USDT',S:'SELL',o:'LIMIT',ps:'LONG',...o}}));
 // Control, one connection: NEW then one trade that fills the whole order -> n / rp used.
 ev({i:'1711312357852147801',x:'NEW',X:'NEW',z:'0'});ev({i:'1711312357852147801',x:'TRADE',X:'FILLED',z:'1',ap:'3000',n:'-0.1',rp:'5',T:tm.now()});await flush();
 assert.deepEqual([fills[0].single,fills[0].pnl,fills[0].fee],[true,5,-0.1]);
 // NEW seen, then the socket drops; two partial fills happen while it is down; the last one arrives after the reconnect.
 ev({i:'1711312357852147802',x:'NEW',X:'NEW',z:'0'});await flush();
 ws.last().drop();await tm.advance(s.status().nextRetryAt-tm.now());await flush();ws.last().open();
 ev({i:'1711312357852147802',x:'TRADE',X:'FILLED',z:'3',ap:'3000',n:'-0.1',rp:'5',T:tm.now()});await flush();
 const f=fills[1];
 assert.deepEqual([f.qty,f.single,f.pnl,f.fee],[3,false,null,null],'the last execution\'s n / rp are not the whole order');
 // A quantity increase on a non-trade event (trade events missed) is not trusted either.
 ev({i:'1711312357852147803',x:'NEW',X:'NEW',z:'0'});ev({i:'1711312357852147803',x:'CANCELED',X:'CANCELED',z:'0.4',ap:'2990',n:'0',rp:'0',T:tm.now()});await flush();
 assert.deepEqual([fills[2].qty,fills[2].single,fills[2].pnl,fills[2].fee],[0.4,false,null,null]);
 s.stop();
 // In the ledger the close is then confirmed from the order (whole-order profit and commission), not from the stream.
 const {m,clock,events,rest}=ledger({getOrder:async(symbol,{orderId})=>({order:{orderId,symbol,side:'SELL',positionSide:'LONG',status:'FILLED',executedQty:'3',profit:'15',commission:'-0.3'}})});
 const hedge=o=>row({symbol:'ETHUSDT',venueSymbol:'ETH-USDT',positionSide:'LONG',direction:'LONG',...o});
 m.observe(snap(clock.now(),[hedge({size:3,avg:2995})]));
 const at=clock.add(5000);
 assert.equal(m.ingestStreamFill({...f,at,receivedAt:at+100}),true);
 m.observe(snap(clock.add(300),[]));m.observe(snap(clock.add(300),[]));
 await m.settleNotifications({fast:true});
 const close=events.find(e=>e.type==='MANUAL_SETTLED');
 assert.equal(close.netUSD,14.7,'whole-order profit + commission from the order read');assert.equal(close.via,'STREAM');assert.equal(rest.getOrder,1);
});

test('listenKey: a key kept across a reconnect is renewed 30 min after its issue, not 30 min after the new connection',async()=>{
 const tm=timers(),ws=fakeSockets(),c=keyClient();
 const s=new BingxUserStream({client:c,WebSocketImpl:ws.FakeWS,now:tm.now,setTimer:tm.set,clearTimer:tm.clear,idleMs:60*60000});
 s.start();await flush();ws.last().open();
 await tm.advance(25*60000);
 ws.last().drop();await tm.advance(s.status().nextRetryAt-tm.now());await flush();
 assert.equal(ws.all.length,2);assert.ok(ws.last().url.endsWith(KEY+'1'),'same key (25 min old)');ws.last().open();
 await tm.advance(5*60000);await flush();
 assert.deepEqual(c.extended,[KEY+'1'],'renewed at 30 min of key age');
 await tm.advance(30*60000);await flush();assert.equal(c.extended.length,2,'then every 30 min');
 s.stop();assert.equal(tm.pending(),0);
});
