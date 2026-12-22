// Gate.io order ids are int64 numbers in the JSON (2026: 18-19 digits, e.g. a futures order 299207900263708423 and a
// price-triggered order 2033851588807757824, shapes from Gate.io API v4 responses). Read as a JS number they lose their last
// digits, so a later get or cancel by id named no order (ORDER_NOT_FOUND): BLESS 86 stops, a resting EVAA entry and an
// old UAI stop left behind (2026-12-11). These tests serve raw Gate.io JSON text through the real GateTradeClient.
import test from 'node:test';
import assert from 'node:assert/strict';
import {keepGateBigIds} from '../bingx_market.mjs';
import {GateTradeClient} from '../live_clients.mjs';
import {GateScalpAdapter} from '../gateio_scalp_adapter.mjs';
import {sameOrderId,hasOrderId,sameClientId} from '../scalp_executor.mjs';

const ORDER_ID='299207900263708423',TRIGGER_ID='2033851588807757824';
const rounded=id=>String(JSON.parse(id));

test('keepGateBigIds keeps 16+ digit id, order_id and trade_id as strings; prices and small numbers stay as they are',()=>{
 const raw=`{"id":${TRIGGER_ID},"id_string":"${TRIGGER_ID}","trade_id":0,"user":10406147,"initial":{"contract":"LTC_USDT","size":-1,"price":"51"},"list":[{"id":${ORDER_ID},"order_id":${ORDER_ID}},{"id":12345}]}`;
 const v=JSON.parse(keepGateBigIds(raw));
 assert.equal(v.id,TRIGGER_ID);assert.equal(v.list[0].id,ORDER_ID);assert.equal(v.list[0].order_id,ORDER_ID);
 assert.equal(v.list[1].id,12345);assert.equal(v.user,10406147);assert.equal(v.trade_id,0);assert.equal(v.initial.size,-1);
 // What plain JSON.parse did before: the last digits gone.
 assert.notEqual(rounded(TRIGGER_ID),TRIGGER_ID);assert.notEqual(rounded(ORDER_ID),ORDER_ID);
});

test('sameOrderId: an id saved after a number read matches its real id; two real ids never match',()=>{
 assert.equal(sameOrderId(ORDER_ID,rounded(ORDER_ID)),true);
 assert.equal(sameOrderId('tr:'+TRIGGER_ID,'tr:'+rounded(TRIGGER_ID)),true);
 assert.equal(sameOrderId('tr:'+TRIGGER_ID,rounded(TRIGGER_ID)),false,'a trigger and a normal order never match');
 assert.equal(sameOrderId(TRIGGER_ID,'2033851588807757825'),false);
 assert.equal(sameOrderId('12','12'),true);assert.equal(sameOrderId(null,'1'),false);
 assert.equal(hasOrderId(new Set(['tr:'+rounded(TRIGGER_ID)]),'tr:'+TRIGGER_ID),true);
 assert.equal(sameClientId({clientOrderId:'t-sc12345'},'sc12345'),true);
 assert.equal(sameClientId({clientOrderId:'t-sc12345'},'sc99'),false);
});

/** A Gate.io USDT futures account behind HTTP: answers raw JSON text with int64 ids as numbers, finds orders only by
 * their exact id or text, and says 404 ORDER_NOT_FOUND otherwise. One-way (single) mode. */
function gateServer(){
 const orders=new Map(),triggers=new Map(),calls=[];let n=0n;
 const next=base=>String(BigInt(base)+(n++)*4096n);
 const json=(status,text)=>new Response(text,{status,headers:{'content-type':'application/json'}});
 const notFound=()=>json(404,'{"label":"ORDER_NOT_FOUND","message":"Order not found"}');
 const orderText=o=>`{"id":${o.id},"contract":"SOL_USDT","size":${o.size},"left":${o.left},"price":"${o.price}","fill_price":"0","status":"${o.status}","finish_as":"${o.finish_as||''}","text":"${o.text||''}","is_reduce_only":false,"tif":"poc"}`;
 const trigText=t=>`{"id":${t.id},"id_string":"${t.id}","user":10406147,"status":"${t.status}","trigger":{"strategy_type":0,"price_type":1,"price":"${t.price}","rule":${t.rule}},"initial":{"contract":"SOL_USDT","size":0,"price":"0","tif":"ioc","close":true,"reduce_only":true,"auto_size":""},"order_type":"close-long-position"}`;
 const fetcher=async(url,init={})=>{
  const u=new URL(url),path=u.pathname.replace('/api/v4',''),method=init.method||'GET';
  calls.push(`${method} ${path}`);
  if(path==='/futures/usdt/accounts')return json(200,'{"total":"1700","available":"1600","in_dual_mode":false,"position_mode":"single","currency":"USDT"}');
  if(path==='/futures/usdt/orders'&&method==='POST'){const b=JSON.parse(init.body);const o={id:next(ORDER_ID),size:b.size,left:Math.abs(b.size),price:b.price,status:'open',text:b.text};orders.set(o.id,o);return json(201,orderText(o))}
  if(path==='/futures/usdt/orders'&&method==='GET')return json(200,'['+[...orders.values()].filter(o=>o.status==='open').map(orderText).join(',')+']');
  if(path==='/futures/usdt/price_orders'&&method==='POST'){const b=JSON.parse(init.body);const t={id:next(TRIGGER_ID),status:'open',price:b.trigger.price,rule:b.trigger.rule};triggers.set(t.id,t);return json(201,`{"id":${t.id}}`)}
  if(path==='/futures/usdt/price_orders'&&method==='GET')return json(200,'['+[...triggers.values()].filter(t=>t.status==='open').map(trigText).join(',')+']');
  let m=/^\/futures\/usdt\/orders\/(.+)$/.exec(path);
  if(m){const k=decodeURIComponent(m[1]);const o=orders.get(k)??[...orders.values()].find(x=>x.text===k&&x.status==='open');if(!o)return notFound();
   if(method==='DELETE'){o.status='finished';o.finish_as='cancelled'}return json(200,orderText(o))}
  m=/^\/futures\/usdt\/price_orders\/(.+)$/.exec(path);
  if(m){const t=triggers.get(decodeURIComponent(m[1]));if(!t)return notFound();if(method==='DELETE')t.status='finished';return json(200,trigText(t))}
  return json(404,'{"label":"NOT_FOUND"}');
 };
 return {fetcher,orders,triggers,calls};
}

function fakeMarket(){
 const contracts=new Map([['SOLUSDT',{venue:'GATEIO',symbol:'SOLUSDT',venueSymbol:'SOL_USDT',baseAsset:'SOL',quoteAsset:'USDT',tickSize:'0.01',quantityUnit:'CONTRACT',decimalSizes:false,contractStep:'1',quantityStep:'1',contractSizeBase:'1',minContracts:1,minQuantityBase:'1',tradable:true}]]);
 return {rawContracts:new Map([['SOLUSDT',{name:'SOL_USDT',leverage_max:'50'}]]),async loadContracts(){return contracts},
  async tickers(){return [{contract:'SOL_USDT',volume_24h_settle:'120000000',last:'100',funding_rate:'0.0001'}]}};
}

function setup(){
 const srv=gateServer();
 const tradeClient=new GateTradeClient({apiKey:'k',secret:'s',mode:'LIVE',fetcher:srv.fetcher,now:()=>1_765_000_000_000});
 return {srv,a:new GateScalpAdapter({tradeClient,market:fakeMarket()})};
}

test('Gate hard stop: placed, listed and cancelled by its exact 19-digit id',async()=>{
 const {srv,a}=setup();
 const stop=await a.placeOrder({symbol:'SOL-USDT',side:'SELL',type:'STOP_MARKET',stopPrice:'90',closePosition:'true'});
 const exact=[...srv.triggers.keys()][0];
 assert.equal(stop.orderId,'tr:'+exact);
 const listed=(await a.openOrders('SOL-USDT')).filter(o=>o.type==='STOP_MARKET');
 assert.deepEqual(listed.map(o=>o.orderId),['tr:'+exact]);
 await a.cancelOrder('SOL-USDT',stop.orderId);
 assert.equal(srv.triggers.get(exact).status,'finished','the stop is really cancelled');
 assert.ok(srv.calls.includes('DELETE /futures/usdt/price_orders/'+exact));
});

test('Gate entry order: get and cancel by its exact id; an id saved rounded falls back to the order text',async()=>{
 const {srv,a}=setup();
 const cid='sc0123456789abcdef0123e';
 const placed=await a.placeOrder({symbol:'SOL-USDT',side:'SELL',type:'LIMIT',price:'100.5',quantity:'3',timeInForce:'PostOnly',clientOrderId:cid});
 const exact=[...srv.orders.keys()][0];
 assert.equal(placed.orderId,exact);assert.equal(placed.status,'NEW');
 // An id saved before the fix (last digits lost): Gate finds no order by it, then the text finds it.
 const old=await a.getOrder('SOL-USDT',{orderId:rounded(exact),clientOrderId:cid});
 assert.equal(old.orderId,exact);assert.equal(old.status,'NEW');
 const res=await a.cancelOrder('SOL-USDT',rounded(exact),{clientOrderId:cid});
 assert.equal(srv.orders.get(exact).status,'finished','the resting entry is really cancelled');
 assert.equal(res.status,'CANCELED');assert.equal(res.executedQty,'0');assert.equal(res.clientOrderId,cid);
 // Without a text to fall back on, the refusal still comes through (never a silent success).
 await assert.rejects(a.cancelOrder('SOL-USDT',rounded(exact)),e=>e.code==='HTTP_404');
});

test('Gate open orders: a list that cannot be read is an error, never an empty list',async()=>{
 const {srv,a}=setup();
 const fetcher=srv.fetcher;
 const broken=new GateTradeClient({apiKey:'k',secret:'s',mode:'LIVE',now:()=>1_765_000_000_000,
  fetcher:async(url,init)=>/price_orders/.test(url)&&(init?.method||'GET')==='GET'?new Response('{"label":"TOO_MANY_REQUESTS"}',{status:429}):fetcher(url,init)});
 const b=new GateScalpAdapter({tradeClient:broken,market:fakeMarket()});
 await assert.rejects(b.openOrders('SOL-USDT'),e=>e.code==='HTTP_429');
 assert.ok(Array.isArray(await a.openOrders('SOL-USDT')));
});

test('many orders are cancelled in one request: the official path, the ids as exact strings in the body, the answers per id',async()=>{
 const seen=[],B='299207900263708424';
 const c=new GateTradeClient({apiKey:'k'.repeat(32),secret:'s'.repeat(64),mode:'TESTNET',fetcher:async(url,init)=>{seen.push([new URL(url).pathname+new URL(url).search,init.method,init.body]);
  return new Response(`[{"id":"${ORDER_ID}","succeeded":true,"message":""},{"id":"${B}","succeeded":false,"message":"ORDER_NOT_FOUND"}]`,{status:200,headers:{'content-type':'application/json'}})}});
 const rows=await c.cancelOrders([ORDER_ID,B]);
 assert.deepEqual(seen,[['/api/v4/futures/usdt/batch_cancel_orders','POST',JSON.stringify([ORDER_ID,B])]]);
 assert.deepEqual(rows.map(r=>[r.id,r.succeeded]),[[ORDER_ID,true],[B,false]]);
});
