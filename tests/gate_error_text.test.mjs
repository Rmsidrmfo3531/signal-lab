// Gate.io errors refused with HTTP 400 (2026-12-11, RIVERUSDT): the venue's reason on the page and in the log,
// and GateMarketData reading only the https host it is given.
import test from 'node:test';
import assert from 'node:assert/strict';
import {GateMarketData,GATEIO_HOST} from '../gateio_market.mjs';
import {GateTradeClient,LIVE_HOSTS} from '../live_clients.mjs';
import {venueErrorText} from '../scalp_executor.mjs';
import {reasonInfo} from '../public/scalp_reasons.js';

test('GateMarketData reads the host it is given (the testnet contract list) and refuses anything but an https host',async()=>{
 const urls=[];
 const fetcher=async url=>{urls.push(url);return new Response(JSON.stringify([{name:'SOL_USDT',quanto_multiplier:'1',order_price_round:'0.01',order_size_min:1,leverage_max:'20',in_delisting:false,status:'trading'}]),{status:200,headers:{'content-type':'application/json'}})};
 const g=new GateMarketData({fetcher,host:LIVE_HOSTS.GATEIO.TESTNET,minIntervalMs:0,sleep:async()=>{}});
 await g.loadContracts().catch(()=>{});
 assert.ok(urls[0].startsWith(LIVE_HOSTS.GATEIO.TESTNET+'/api/v4/futures/usdt/contracts'),urls[0]);
 const d=new GateMarketData({fetcher,minIntervalMs:0,sleep:async()=>{}});
 await d.loadContracts().catch(()=>{});
 assert.ok(urls.at(-1).startsWith(GATEIO_HOST+'/api/v4/'),'default host unchanged');
 assert.throws(()=>new GateMarketData({fetcher,host:'http://example.com'}),/GATEIO_HOST_INVALID/);
});

test('a refused Gate.io call names the request, and the skip shows the venue\'s reason',async()=>{
 const client=new GateTradeClient({apiKey:'k',secret:'s',mode:'TESTNET',now:()=>1_700_000_000_000,
  fetcher:async()=>new Response(JSON.stringify({label:'CONTRACT_NOT_FOUND',message:'contract not found'}),{status:400,headers:{'content-type':'application/json'}})});
 const e=await client.position('RIVER_USDT').then(()=>null,x=>x);
 assert.equal(e.code,'HTTP_400');assert.equal(e.request,'GET /futures/usdt/positions/RIVER_USDT');
 const text=venueErrorText(e);
 assert.equal(text,'HTTP_400: CONTRACT_NOT_FOUND (GET /futures/usdt/positions/RIVER_USDT)');
 const info=reasonInfo(text);
 assert.equal(info.cat,'venue');assert.match(info.label,/^거래소 응답 400 · CONTRACT_NOT_FOUND/);
 // Plain codes keep their old text; commas never reach the detail (the page splits it on them).
 assert.equal(venueErrorText(Object.assign(Error('CROSS_NOT_CONFIRMED'),{code:'CROSS_NOT_CONFIRMED'})),'CROSS_NOT_CONFIRMED');
 assert.equal(venueErrorText(Object.assign(Error('a, b'),{code:'VENUE_ERROR_1'})),'VENUE_ERROR_1: a b');
 assert.equal(reasonInfo('HTTP_400').label,'거래소 응답 400');
});
