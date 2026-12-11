// Gate.io second audit (2026-12-11, after #544): shapes from Gate.io API v4 (futures contracts, positions, orders,
// price-triggered orders), served as raw JSON text through the real GateMarketData / GateTradeClient / GateScalpAdapter.
// 1) A contract list refresh that fails keeps the last good list; a position is never read without its contract size.
// 2) An order is never sized without its contract.
// 3) A stop (price-triggered order) that fired is read with the fill of the order it placed (trade_id).
import test from 'node:test';
import assert from 'node:assert/strict';
import {GateMarketData} from '../gateio_market.mjs';
import {GateTradeClient} from '../live_clients.mjs';
import {GateScalpAdapter} from '../gateio_scalp_adapter.mjs';

const json=(status,text)=>new Response(text,{status,headers:{'content-type':'application/json'}});
// GET /futures/usdt/contracts: BLESS-like contract of 10 coins per contract, integer sizes.
const CONTRACTS='[{"name":"BLESS_USDT","type":"direct","quanto_multiplier":"10","order_price_round":"0.00001","mark_price_round":"0.00001","order_size_min":1,"order_size_max":1000000,"leverage_max":"50","status":"trading","in_delisting":false,"enable_decimal":false,"mark_price":"0.03210"}]';
// GET /futures/usdt/positions: a dual-mode account, 96 contracts short.
const POSITIONS='[{"user":10406147,"contract":"BLESS_USDT","size":-96,"leverage":"0","cross_leverage_limit":"10","entry_price":"0.0321","mark_price":"0.0320","unrealised_pnl":"0.0096","margin":"3.08","mode":"dual_short"}]';

function market({fail}){
 const clock={t:1_765_000_000_000};
 const fetcher=async url=>{
  const path=new URL(url).pathname;
  if(path.endsWith('/spot/time'))return json(200,`{"server_time":${clock.t}}`);
  if(path.endsWith('/futures/usdt/contracts'))return fail.contracts?json(502,'{"label":"SERVER_ERROR"}'):json(200,CONTRACTS);
  return json(404,'{"label":"NOT_FOUND"}');
 };
 return {clock,m:new GateMarketData({fetcher,now:()=>clock.t,minIntervalMs:0,sleep:async()=>{}})};
}
function trade(){
 const fetcher=async url=>{
  const path=new URL(url).pathname.replace('/api/v4','');
  if(path==='/futures/usdt/accounts')return json(200,'{"total":"1700","available":"1600","in_dual_mode":true,"position_mode":"dual","currency":"USDT"}');
  if(path==='/futures/usdt/positions')return json(200,POSITIONS);
  return json(404,'{"label":"NOT_FOUND"}');
 };
 return new GateTradeClient({apiKey:'k',secret:'s',mode:'LIVE',fetcher,now:()=>1_765_000_000_000});
}

test('contract list: a refresh that fails keeps the last good list (sizes stay in coins); a forced read still throws',async()=>{
 const fail={contracts:false},{clock,m}=market({fail});
 const a=new GateScalpAdapter({tradeClient:trade(),market:m});
 const before=await a.positions();
 assert.deepEqual(before.map(p=>[p.symbol,p.positionSide,p.positionAmt]),[['BLESS-USDT','SHORT','960']],'96 contracts x 10 coins');
 fail.contracts=true;clock.t+=11*60000;
 const after=await a.positions();
 assert.equal(after[0].positionAmt,'960','the old list still gives the contract size (was 96: contracts read as coins)');
 await assert.rejects(m.loadContracts({force:true}),e=>e.code==='HTTP_502');
});

test('positions are never read without the contract list: no list at all -> an error, never a size counted 1 coin per contract',async()=>{
 const {m}=market({fail:{contracts:true}});
 const a=new GateScalpAdapter({tradeClient:trade(),market:m});
 await assert.rejects(a.positions(),e=>e.code==='HTTP_502');
 await assert.rejects(a.positions('BLESS-USDT'),e=>e.code==='HTTP_502');
});

test('an order for a contract that is not in the list is refused before it is sent (no size guessed)',async()=>{
 const {m}=market({fail:{contracts:false}});
 const sent=[];
 const tc=trade();const place=tc.placeOrder.bind(tc);tc.placeOrder=(o,x)=>{sent.push(o);return place(o,x)};
 tc.placeTrigger=o=>{sent.push(o);return {id:1}};
 const a=new GateScalpAdapter({tradeClient:tc,market:m});
 await assert.rejects(a.placeOrder({symbol:'NOPE-USDT',side:'SELL',positionSide:'SHORT',type:'MARKET',quantity:'96'}),e=>e.code==='GATE_CONTRACT_UNKNOWN');
 await assert.rejects(a.placeOrder({symbol:'NOPE-USDT',side:'BUY',positionSide:'SHORT',type:'STOP_MARKET',stopPrice:'1',quantity:'96'}),e=>e.code==='GATE_CONTRACT_UNKNOWN');
 assert.equal(sent.length,0);
});

// GET /futures/usdt/price_orders/{id}: a stop that fired (finished / succeeded) and the order it placed (trade_id), both
// int64 ids; GET /futures/usdt/orders/{trade_id}: that order, 96 contracts bought back at 0.03312.
const TRIGGER_ID='2033851588807757824',FILL_ID='299207900263708423';
function firedStop({fillReadable=true}={}){
 const calls=[];
 const trig=`{"id":${TRIGGER_ID},"id_string":"${TRIGGER_ID}","user":10406147,"create_time":1765000000,"finish_time":1765000300,"trade_id":${FILL_ID},"status":"finished","finish_as":"succeeded","reason":"","order_type":"","initial":{"contract":"BLESS_USDT","size":0,"price":"0","tif":"ioc","text":"api","reduce_only":true,"auto_size":"close_short","is_reduce_only":true,"is_close":false},"trigger":{"strategy_type":0,"price_type":1,"price":"0.0331","rule":1,"expiration":0}}`;
 const fill=`{"id":${FILL_ID},"user":10406147,"contract":"BLESS_USDT","create_time":1765000300.1,"finish_time":1765000300.2,"finish_as":"filled","status":"finished","size":96,"left":0,"price":"0","fill_price":"0.03312","tif":"ioc","text":"api","is_reduce_only":true,"is_close":false,"is_liq":false,"tkfr":"0.0005","mkfr":"0.0002","refu":0,"auto_size":"close_short"}`;
 const fetcher=async(url,init={})=>{
  const path=decodeURIComponent(new URL(url).pathname.replace('/api/v4',''));calls.push(`${init.method||'GET'} ${path}`);
  if(path==='/futures/usdt/accounts')return json(200,'{"total":"1700","available":"1600","in_dual_mode":true,"position_mode":"dual","currency":"USDT"}');
  if(path===`/futures/usdt/price_orders/${TRIGGER_ID}`)return json(200,trig);
  if(path===`/futures/usdt/orders/${FILL_ID}`)return fillReadable?json(200,fill):json(503,'{"label":"SERVER_ERROR"}');
  return json(404,'{"label":"ORDER_NOT_FOUND"}');
 };
 return {calls,tc:new GateTradeClient({apiKey:'k',secret:'s',mode:'LIVE',fetcher,now:()=>1_765_000_000_000})};
}

test('a stop that fired is read with the fill of the order it placed: 960 coins at 0.03312 (was 0 coins, price estimated later)',async()=>{
 const {m}=market({fail:{contracts:false}});const {tc,calls}=firedStop();
 const a=new GateScalpAdapter({tradeClient:tc,market:m});
 const o=await a.getOrder('BLESS-USDT',{orderId:'tr:'+TRIGGER_ID});
 assert.equal(o.orderId,'tr:'+TRIGGER_ID);assert.equal(o.status,'FILLED');assert.equal(o.type,'STOP_MARKET');assert.equal(o.side,'BUY');
 assert.equal(o.executedQty,'960');assert.equal(o.avgPrice,'0.03312');assert.equal(o.fillOrderId,FILL_ID);
 assert.ok(calls.includes(`GET /futures/usdt/orders/${FILL_ID}`),'read by its exact 18-digit id');
});

test('a fired stop whose fill cannot be read is still FILLED (nothing invented, no error)',async()=>{
 const {m}=market({fail:{contracts:false}});const {tc}=firedStop({fillReadable:false});
 const a=new GateScalpAdapter({tradeClient:tc,market:m});
 const o=await a.getOrder('BLESS-USDT',{orderId:'tr:'+TRIGGER_ID});
 assert.equal(o.status,'FILLED');assert.equal(o.executedQty,'0');assert.equal(o.fillOrderId,undefined);
});
