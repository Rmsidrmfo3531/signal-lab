import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeGateContract,gateContractClass} from '../venue_market_data.mjs';
import {gateTradfiUniverse} from '../scalp_tradfi.mjs';
import {GateScalpAdapter,scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {scalpUniverse} from '../scalp_executor.mjs';

const raw=(name,extra={})=>({name,type:'direct',status:'trading',quanto_multiplier:'1',order_price_round:'0.01',order_size_min:'1',mark_price:'10',...extra});

test('Gate.io contract_type: stocks, indices, metals, forex and commodities are TradFi; an empty or crypto type is a coin',()=>{
 for(const t of ['stocks','Stock','indices','metals','forex','commodities','commodity','ETF'])assert.equal(gateContractClass({contract_type:t}).tradfi,true,t);
 for(const t of [undefined,'','crypto'])assert.equal(gateContractClass({contract_type:t}).tradfi,false,String(t));
 const xom=normalizeGateContract(raw('XOM_USDT',{contract_type:'stocks'}));
 assert.equal(xom.symbol,'XOMUSDT');assert.equal(xom.tradfi,true);assert.equal(xom.contractType,'stocks');assert.equal(xom.tradable,true);
 const sol=normalizeGateContract(raw('SOL_USDT'));
 assert.equal(sol.tradfi,false);assert.equal(sol.contractType,null);
});

test('scalpUniverse: Gate.io TradFi contracts stay out of the coin volume ranking',()=>{
 const contracts=new Map([['SOLUSDT',{tradable:true,venueSymbol:'SOL-USDT'}],['XOMUSDT',{tradable:true,tradfi:true,venueSymbol:'XOM-USDT'}]]);
 const u=scalpUniverse([{symbol:'XOM-USDT',quoteVolume:9e9},{symbol:'SOL-USDT',quoteVolume:1e6}],contracts,10);
 assert.deepEqual(u.map(x=>x.symbol),['SOLUSDT']);
});

test('gateTradfiUniverse: every tradable TradFi contract with volume, read from Gate.io candles only (venueOnly)',()=>{
 const contracts=new Map([
  ['SOLUSDT',{symbol:'SOLUSDT',venueSymbol:'SOL-USDT',tradable:true,tradfi:false}],
  ['XOMUSDT',{symbol:'XOMUSDT',venueSymbol:'XOM-USDT',tradable:true,tradfi:true,contractType:'stocks'}],
  ['GLDUSDT',{symbol:'GLDUSDT',venueSymbol:'GLD-USDT',tradable:true,tradfi:true,contractType:'metals'}],
  ['ABCUSDT',{symbol:'ABCUSDT',venueSymbol:'ABC-USDT',tradable:false,tradfi:true,contractType:'stocks',reasons:['VENUE_STATUS_INACTIVE']}],
  ['QQQUSDT',{symbol:'QQQUSDT',venueSymbol:'QQQ-USDT',tradable:true,tradfi:true,contractType:'indices'}],
 ]);
 const r=gateTradfiUniverse(contracts,[{symbol:'XOM-USDT',quoteVolume:200},{symbol:'GLD-USDT',quoteVolume:500},{symbol:'SOL-USDT',quoteVolume:1e9}]);
 assert.deepEqual(r.eligible.map(x=>x.symbol),['GLDUSDT','XOMUSDT']);
 assert.ok(r.eligible.every(x=>x.venueOnly===true));
 assert.deepEqual(r.held,[{symbol:'ABCUSDT',reason:'VENUE_STATUS_INACTIVE'},{symbol:'QQQUSDT',reason:'NO_VOLUME'}]);
 assert.equal(r.total,4);assert.deepEqual(r.types,{stocks:2,metals:1,indices:1});
});

test('Gate.io testnet scalp: TradFi contracts join the scan after the coins; candles come from Gate.io, never the Binance cache',async()=>{
 const {ScalpExecutor}=await import('../scalp_executor.mjs');
 const T0=Date.parse('2026-11-20T06:30:05Z'),I5=300000;
 const flat=(endAt,count=61)=>{const lastOpen=Math.floor(endAt/I5)*I5-I5;return Array.from({length:count},(_,i)=>{const o=lastOpen-(count-1-i)*I5;return [o,100,100.2,99.8,100.1,1000,o+I5-1]})};
 const contracts=new Map([
  ['BTCUSDT',normalizeGateContract(raw('BTC_USDT',{quanto_multiplier:'0.0001',order_price_round:'0.1'}))],
  ['SOLUSDT',normalizeGateContract(raw('SOL_USDT'))],
  ['XOMUSDT',normalizeGateContract(raw('XOM_USDT',{contract_type:'stocks'}))],
 ]);
 const market={async loadContracts(){return contracts},
  async tickers(){return [{contract:'BTC_USDT',volume_24h_settle:'900000000',last:'90000'},{contract:'SOL_USDT',volume_24h_settle:'120000000',last:'150'},{contract:'XOM_USDT',volume_24h_settle:'5000000',last:'110'}]}};
 const tradeClient={mode:'TESTNET',async account(){return {total:'1000',available:'1000',in_dual_mode:false}},async positions(){return []}};
 const adapter=new GateScalpAdapter({tradeClient,market,now:()=>T0});
 const read=[],cache=[];
 const ex=new ScalpExecutor({config:scalpGateExecConfig({SCALP_GATE_MODE:'TESTNET'}),client:adapter,
  tradfiUniverse:async(c,t)=>gateTradfiUniverse(c,t),
  contracts:s=>adapter.contracts(s),tickers:()=>adapter.tickerRows(60000),candles:async s=>{read.push(s);return flat(T0)},
  closedCandles:async s=>{cache.push(s);return null},
  balance:()=>adapter.balance(),now:()=>T0});
 ex.arm();
 await ex.scan(T0);
 assert.equal(ex.runtimeSummary().universeCount,3);
 assert.ok(read.includes('XOMUSDT'),'the stock contract is scanned on Gate.io candles');
 assert.ok(!cache.includes('XOMUSDT'),'the Binance closed-candle cache is never read for a Gate.io TradFi contract');
 assert.ok(cache.includes('SOLUSDT'));
});

test('Gate.io LIVE scalp: TradFi contracts are not scanned (testnet only, as BingX TradFi)',async()=>{
 const contracts=new Map([['SOLUSDT',{tradable:true,venueSymbol:'SOL-USDT'}],['XOMUSDT',{tradable:true,tradfi:true,venueSymbol:'XOM-USDT'}]]);
 assert.deepEqual(scalpUniverse([{symbol:'XOM-USDT',quoteVolume:1},{symbol:'SOL-USDT',quoteVolume:1}],contracts,100).map(x=>x.symbol),['SOLUSDT']);
});
