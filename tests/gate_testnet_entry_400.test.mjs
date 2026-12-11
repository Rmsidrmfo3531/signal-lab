// Gate.io testnet entries refused with HTTP 400 at "진입 준비" (2026-12-11, RIVERUSDT): the testnet's own contract list,
// one coin's position read from the whole list, the venue's reason on the page and in the log, and the capital cap.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {GateScalpAdapter,gateTestnetCapUSD} from '../gateio_scalp_adapter.mjs';
import {GateMarketData,GATEIO_HOST} from '../gateio_market.mjs';
import {GateTradeClient,LIVE_HOSTS} from '../live_clients.mjs';
import {venueErrorText} from '../scalp_executor.mjs';
import {reasonInfo} from '../public/scalp_reasons.js';

const contract=(symbol,venueSymbol,extra={})=>({venue:'GATEIO',symbol,venueSymbol,baseAsset:symbol.replace('USDT',''),quoteAsset:'USDT',tickSize:'0.001',quantityUnit:'CONTRACT',
 decimalSizes:false,contractStep:'1',quantityStep:'1',contractSizeBase:'1',minContracts:1,minQuantityBase:'1',tradable:true,...extra});
function market(map,raw=new Map()){return {rawContracts:raw,async loadContracts(){return map},async tickers(){return [
 {contract:'RIVER_USDT',volume_24h_settle:'9000000',last:'12.5'},{contract:'SOL_USDT',volume_24h_settle:'90000000',last:'150'}]}}}

test('testnet adapter: contracts, grids and leverage come from the testnet list; tickers stay on the main site',async()=>{
 const main=market(new Map([['RIVERUSDT',contract('RIVERUSDT','RIVER_USDT')],['SOLUSDT',contract('SOLUSDT','SOL_USDT',{contractSizeBase:'1'})]]),
  new Map([['SOLUSDT',{leverage_max:'100'}]]));
 const testnet=market(new Map([['SOLUSDT',contract('SOLUSDT','SOL_USDT',{contractSizeBase:'10',quantityStep:'10',minQuantityBase:'10'})]]),new Map([['SOLUSDT',{leverage_max:'20'}]]));
 const orders=[];
 const tradeClient={mode:'TESTNET',async account(){return {total:'11000',available:'11000',in_dual_mode:false}},
  async placeOrder(o){orders.push(o);return {id:'1',contract:o.contract,size:o.size,left:0,fill_price:'150',status:'finished'}}};
 const a=new GateScalpAdapter({tradeClient,market:main,contractsMarket:testnet});
 const map=await a.contracts();
 assert.equal(map.has('RIVERUSDT'),false,'a contract only the main site lists is not offered on the testnet');
 assert.equal(map.get('SOLUSDT').quantityStep,'10');
 assert.equal((await a.leverage('SOL-USDT')).maxLongLeverage,20);
 await a.placeOrder({symbol:'SOL-USDT',side:'SELL',type:'MARKET',quantity:'30'});
 assert.equal(orders[0].size,-3,'30 SOL is 3 testnet contracts of 10');
 assert.equal((await a.tickerRows()).length,2,'the volume ranking still reads the main site');
 // Without contractsMarket the main list is used (LIVE and older callers unchanged).
 const plain=new GateScalpAdapter({tradeClient:{...tradeClient,mode:'LIVE'},market:main});
 assert.equal((await plain.contracts()).has('RIVERUSDT'),true);
});

test('testnet adapter: one coin\'s position comes from the whole position list, never GET /positions/{contract}',async()=>{
 const calls=[];
 const rows=[{contract:'SOL_USDT',size:-4,entry_price:'150',mark_price:'149',unrealised_pnl:'4',margin:'30',cross_leverage_limit:'10'}];
 const tradeClient={mode:'TESTNET',async positions(){calls.push('list');return rows},
  async position(c){calls.push('one:'+c);const e=Error('HTTP_400');e.code='HTTP_400';throw e}};
 const m=market(new Map([['SOLUSDT',contract('SOLUSDT','SOL_USDT')],['RIVERUSDT',contract('RIVERUSDT','RIVER_USDT')]]));
 const a=new GateScalpAdapter({tradeClient,market:m,contractsMarket:m});
 assert.deepEqual(await a.positions('RIVER-USDT'),[],'no row for the coin is no position');
 const sol=await a.positions('SOL-USDT');
 assert.equal(sol.length,1);assert.equal(sol[0].symbol,'SOL-USDT');assert.equal(sol[0].positionAmt,'-4');
 assert.deepEqual(calls,['list','list']);
 // LIVE keeps the one-contract read.
 const live=new GateScalpAdapter({tradeClient:{...tradeClient,mode:'LIVE',async position(c){calls.push('one:'+c);return {contract:c,size:0}}},market:m});
 assert.deepEqual(await live.positions('RIVER-USDT'),[]);
 assert.equal(calls.at(-1),'one:RIVER_USDT');
});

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

test('Gate.io testnet capital cap is worked out as the BingX testnet scalp\'s',()=>{
 assert.equal(gateTestnetCapUSD({gateCapUSD:0,liveCapUSD:3000,budgetCapUSD:Infinity}),3000,'LIVE_BALANCE_CAP_USD applies as on BingX');
 assert.equal(gateTestnetCapUSD({gateCapUSD:0,liveCapUSD:3000,budgetCapUSD:2000}),2000);
 assert.equal(gateTestnetCapUSD({gateCapUSD:5000,liveCapUSD:3000,budgetCapUSD:Infinity}),5000,'its own cap first');
 assert.equal(gateTestnetCapUSD({gateCapUSD:5000,liveCapUSD:0,budgetCapUSD:4000}),4000);
 assert.equal(gateTestnetCapUSD({}),Infinity);
 const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(server,/contractsMarket:gateTestnet\?new GateMarketData\(\{host:LIVE_HOSTS\.GATEIO\.TESTNET\}\):null/);
 assert.match(server,/gateTestnetCapUSD\(\{gateCapUSD:SCALP_GATE_EXEC\.balanceCapUSD,liveCapUSD:LIVE\.balanceCapUSD,budgetCapUSD:budgetCap\}\)/);
 // BingX's own formula, for comparison (the step this mirrors).
 assert.match(server,/const cap=SCALP_EXEC\.balanceCapUSD>0\?Math\.min\(SCALP_EXEC\.balanceCapUSD,budgetCap\):LIVE\.balanceCapUSD>0\?Math\.min\(LIVE\.balanceCapUSD,budgetCap\):budgetCap;/);
});
