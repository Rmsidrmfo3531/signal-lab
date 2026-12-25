import test from 'node:test';
import assert from 'node:assert/strict';
import {GateScalpAdapter,scalpGateExecConfig,gateClientText,toGateContract,fromGateContract} from '../gateio_scalp_adapter.mjs';
import {SCALP_LIVE_CONFIRM_TOKEN,scalpExecConfig,scalpUniverse} from '../scalp_executor.mjs';
import {copyHTML} from '../public/live_control.js';

function fakeMarket(withAt=false){
 const contracts=new Map([
  ...(withAt?[['ATUSDT',{symbol:'ATUSDT',venueSymbol:'AT_USDT',contractSizeBase:'0.1'}]]:[]),
  ['SOLUSDT',{venue:'GATEIO',symbol:'SOLUSDT',venueSymbol:'SOL_USDT',baseAsset:'SOL',quoteAsset:'USDT',tickSize:'0.01',quantityUnit:'CONTRACT',decimalSizes:false,contractStep:'1',quantityStep:'1',contractSizeBase:'1',minContracts:1,minQuantityBase:'1',tradable:true}],
  ['BTCUSDT',{venue:'GATEIO',symbol:'BTCUSDT',venueSymbol:'BTC_USDT',baseAsset:'BTC',quoteAsset:'USDT',tickSize:'0.1',quantityUnit:'CONTRACT',decimalSizes:false,contractStep:'1',quantityStep:'0.0001',contractSizeBase:'0.0001',minContracts:1,minQuantityBase:'0.0001',tradable:true}],
 ]);
 const rawContracts=new Map([
  ['SOLUSDT',{name:'SOL_USDT',leverage_max:'50',quanto_multiplier:'1'}],
  ['BTCUSDT',{name:'BTC_USDT',leverage_max:'100',quanto_multiplier:'0.0001'}],
 ]);
 return {
  rawContracts,
  loads:0,
  async loadContracts(o={}){this.loads++;if(o.force)this.forced=(this.forced||0)+1;return contracts},
  async tickers(){return [{contract:'SOL_USDT',volume_24h_settle:'120000000',last:'150.5',funding_rate:'0.0001'}]},
  async book(){return {ok:true,bid:150.4,ask:150.6,mid:150.5,spreadPct:0.133}},
 };
}

test('scalpGateExecConfig: OFF by default, requires double opt-in for LIVE, refuses the removed TESTNET, enforces spread/funding guards',()=>{
 assert.equal(scalpGateExecConfig({}).mode,'OFF');
 const ref=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE'});
 assert.equal(ref.mode,'OFF');assert.equal(ref.refused,'LIVE_CONFIRM_REQUIRED');
 const live=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN});
 assert.equal(live.mode,'LIVE');assert.equal(live.allowLive,true);assert.equal(live.venue,'GATEIO');
 assert.equal(live.balanceCapUSD,0);assert.equal(live.maxMarginPct,20);assert.equal(live.maxTotalMarginPct,60);
 assert.equal(live.maxSpreadPct,0.25);assert.equal(live.preFundingWindowMin,15);assert.equal(live.universeSize,200);
 // The Gate.io testnet was removed (user 2026-12-11): TESTNET left in .env keeps the Gate.io scalp off.
 const tn=scalpGateExecConfig({SCALP_GATE_MODE:'TESTNET',SCALP_GATE_UNIVERSE_SIZE:'200'});
 assert.equal(tn.mode,'OFF');assert.equal(tn.allowLive,false);assert.equal(tn.refused,'GATE_TESTNET_REMOVED');
});

test('GateScalpAdapter: contract sizing, MARKET/PostOnly/IOC/STOP_MARKET orders, trigger routing, positions, balance, income',async()=>{
 const calls=[];
 const tradeClient={
  mode:'LIVE',
  async account(){return {total:'15000.5',available:'12000.25',in_dual_mode:false}},
  async positions(){return [{contract:'SOL_USDT',size:12,entry_price:'150',mark_price:'152',unrealised_pnl:'24',margin:'180',cross_leverage_limit:'10'},{contract:'BTC_USDT',size:-500,entry_price:'90000',mark_price:'89500',unrealised_pnl:'25',margin:'450',cross_leverage_limit:'10'}]},
  async position(c){return c==='SOL_USDT'?{contract:'SOL_USDT',size:12,entry_price:'150',mark_price:'152',unrealised_pnl:'24',margin:'180',cross_leverage_limit:'10'}:{contract:c,size:0}},
  async setCrossLeverage(c,l){calls.push({op:'lev',c,l});return {ok:true}},
  async placeOrder(o){calls.push({op:'order',o});return {id:'1001',contract:o.contract,size:o.size,left:0,fill_price:'150.5',status:'finished',text:o.text}},
  async getOrder(id){calls.push({op:'getOrder',id});return {id,contract:'SOL_USDT',size:5,left:0,fill_price:'150.5',status:'finished'}},
  async cancelOrder(id){calls.push({op:'cancelOrder',id});return {ok:true}},
  async openOrders(){return [{id:'1002',contract:'SOL_USDT',size:5,left:5,price:'148',status:'open'}]},
  async placeTrigger(o){calls.push({op:'trigger',o});return {id:'2001'}},
  async getTrigger(id){calls.push({op:'getTrigger',id});return {id,status:'open',initial:{contract:'SOL_USDT',close:true},trigger:{price:'138'}}},
  async cancelTrigger(id){calls.push({op:'cancelTrigger',id});return {ok:true}},
  async openTriggers(){return [{id:'2001',status:'open',initial:{contract:'SOL_USDT',close:true},trigger:{price:'138'}}]},
  async accountBook(q){calls.push({op:'book',q});return [{type:'pnl',contract:'SOL_USDT',change:'12.5',time:1700000100},{type:'fee',contract:'SOL_USDT',change:'-0.4',time:1700000101},{type:'fund',contract:'SOL_USDT',change:'-0.1',time:1700000102}]},
 };
 const adapter=new GateScalpAdapter({tradeClient,market:fakeMarket()});

 // Balance & leverage
 const bal=await adapter.balance();
 assert.equal(bal.equity,15000.5);assert.equal(bal.available,12000.25);assert.equal(bal.inDualMode,false);
 const lev=await adapter.leverage('SOL_USDT');assert.equal(lev.maxLongLeverage,50);
 await adapter.setLeverage('SOL_USDT','BOTH',10);
 assert.deepEqual(calls.at(-1),{op:'lev',c:'SOL_USDT',l:10});

 // Positions: SOL_USDT (1x) = +12, BTC_USDT (0.0001x) = -500 * 0.0001 = -0.05
 const pos=await adapter.positions();
 assert.equal(pos.length,2);
 assert.equal(pos[0].positionAmt,'12');
 assert.equal(pos[1].positionAmt,'-0.05');

 // MARKET BUY on BTC_USDT (0.005 BTC / 0.0001 = 50 contracts)
 const mOrd=await adapter.placeOrder({symbol:'BTC_USDT',side:'BUY',type:'MARKET',quantity:'0.005',clientOrderId:'sc-abc123'});
 assert.equal(calls.at(-1).o.size,50);
 assert.equal(calls.at(-1).o.tif,'ioc');
 assert.equal(calls.at(-1).o.price,'0');
 assert.equal(calls.at(-1).o.text,gateClientText('sc-abc123'));
 assert.equal(mOrd.status,'FILLED');
 assert.equal(mOrd.executedQty,'0.005');

 // PostOnly SELL LIMIT
 await adapter.placeOrder({symbol:'SOL_USDT',side:'SELL',type:'LIMIT',timeInForce:'PostOnly',price:'151',quantity:'4',reduceOnly:'true'});
 assert.equal(calls.at(-1).o.size,-4);
 assert.equal(calls.at(-1).o.tif,'poc');
 assert.equal(calls.at(-1).o.reduce_only,true);

 // STOP_MARKET closePosition for LONG (SELL stop -> rule 2 <=)
 const sl=await adapter.placeOrder({symbol:'SOL_USDT',side:'SELL',type:'STOP_MARKET',stopPrice:'138',closePosition:'true'});
 assert.equal(sl.orderId,'tr:2001');
 assert.equal(calls.at(-1).o.trigger.rule,2);
 assert.equal(calls.at(-1).o.initial.close,true);

 // Trigger routing in getOrder / cancelOrder / openOrders
 const gt=await adapter.getOrder('SOL_USDT',{orderId:'tr:2001'});
 assert.equal(gt.status,'NEW');assert.equal(calls.at(-1).op,'getTrigger');
 await adapter.cancelOrder('SOL_USDT','tr:2001');
 assert.equal(calls.at(-1).op,'cancelTrigger');
 const open=await adapter.openOrders('SOL_USDT');
 assert.equal(open.length,2);assert.ok(open.some(o=>o.orderId==='tr:2001'));

 // Income mapping
 const inc=await adapter.income({symbol:'SOL_USDT',startTime:1700000000000,endTime:1700000200000});
 assert.deepEqual(inc.map(x=>x.incomeType),['REALIZED_PNL','TRADING_FEE','FUNDING_FEE']);

 // Tickers
 const tk=await adapter.tickerRows();
 assert.equal(tk[0].symbol,'SOL-USDT');assert.equal(tk[0].quoteVolume,'120000000');
});

test('real-account top bar renders Gate 단타 switch when gateScalp is configured',()=>{
 const now=Date.now();
 const html=copyHTML({
  mode:'LIVE',enabled:true,armed:false,killed:false,funds:{equity:1000,available:800,at:now},positions:[],closed:[],events:[],
  venuePositions:[],venuePositionsAt:now,venuePositionsError:null,daily:{at:now,since:now-86400000,byDay:{}},
  liveScalp:{mode:'LIVE',armed:true,positions:[],closed:[],stats:{},settings:{}},
  gateScalp:{mode:'LIVE',armed:false,positions:[],closed:[],stats:{},settings:{}},
 });
 assert.match(html,/copy-sw-lbl">Gate 단타 <small class="muted">실계좌<\/small><\/span><b class="copy-state off">○ OFF<\/b><button[^>]*data-gate-scalp-arm/);
 assert.match(html,/copy-sw-lbl">BingX 단타<\/span>/);
});

test('real-account top bar: every switch names its exchange, an off Gate scalp does not light the 실계좌 line',()=>{
 const now=Date.now();
 const base={mode:'LIVE',enabled:true,armed:false,killed:false,funds:{equity:1000,available:800,at:now},positions:[],closed:[],events:[],
  venuePositions:[],venuePositionsAt:now,venuePositionsError:null,daily:{at:now,since:now-86400000,byDay:{}},
  liveScalp:{mode:'LIVE',armed:false,positions:[],closed:[],stats:{},settings:{}},trailing:{enabled:false}};
 const off=copyHTML({...base,gateScalp:{mode:'OFF',armed:false,positions:[],closed:[],stats:{},settings:{}}});
 for(const l of ['BingX 카피','BingX 단타','BingX 트레일링'])assert.ok(off.includes(`copy-sw-lbl">${l}</span>`),l);
 assert.doesNotMatch(off,/Gate 단타/,'an off Gate.io scalp has no switch');assert.doesNotMatch(off,/테스트넷/);
 assert.doesNotMatch(off,/class="copy-mode live on/,'nothing is on: the 실계좌 line stays off');
 const live=copyHTML({...base,gateScalp:{mode:'LIVE',armed:true,positions:[],closed:[],stats:{},settings:{}}});
 assert.match(live,/class="copy-mode live on/);
});

test('GateScalpAdapter: sizes round down to whole contracts and never raise a sub-minimum order',async()=>{
 const sent=[];
 const tradeClient={mode:'LIVE',
  async account(){return {total:'1000',available:'1000',in_dual_mode:false}},
  async placeOrder(o){sent.push(o);return {id:'1',contract:o.contract,size:o.size,left:0,fill_price:'90000',status:'finished'}}};
 const adapter=new GateScalpAdapter({tradeClient,market:fakeMarket()});
 // 0.00029 BTC = 2.9 contracts of 0.0001 -> 2, not 3.
 await adapter.placeOrder({symbol:'BTC_USDT',side:'BUY',type:'MARKET',quantity:'0.00029'});
 assert.equal(sent.at(-1).size,2);
 // One contract written with float noise (0.000099999…/0.0001000…) stays exactly 1 contract.
 await adapter.placeOrder({symbol:'BTC_USDT',side:'SELL',type:'MARKET',quantity:String(0.1+0.2-0.2999)});
 assert.equal(sent.at(-1).size,-1);
 // Below one contract is refused instead of being raised to 1.
 await assert.rejects(adapter.placeOrder({symbol:'BTC_USDT',side:'BUY',type:'MARKET',quantity:'0.00004'}),{code:'GATE_QTY_BELOW_MIN_CONTRACT'});
 assert.equal(sent.length,2);
});

test('GateScalpAdapter: a one-way order (no positionSide) opening on a dual (hedge) account is refused; closes still go',async()=>{
 const sent=[];
 const tradeClient={mode:'LIVE',
  async account(){return {total:'1000',available:'1000',in_dual_mode:true}},
  async placeOrder(o){sent.push(o);return {id:'1',contract:o.contract,size:o.size,left:0,fill_price:'150',status:'finished'}}};
 const adapter=new GateScalpAdapter({tradeClient,market:fakeMarket()});
 await assert.rejects(adapter.placeOrder({symbol:'SOL_USDT',side:'BUY',type:'MARKET',quantity:'2'}),{code:'GATEIO_DUAL_MODE_UNSUPPORTED'});
 assert.equal(sent.length,0);
 await adapter.placeOrder({symbol:'SOL_USDT',side:'SELL',type:'MARKET',closePosition:'true'});
 assert.equal(sent.length,1);assert.equal(sent[0].close,true);
});

test('GateScalpAdapter: a one-way order on a split position mode (dual_plus) account is refused',async()=>{
 const tradeClient={mode:'LIVE',async account(){return {total:'1000',available:'1000',in_dual_mode:false,position_mode:'dual_plus'}},async placeOrder(){throw Error('should not send')}};
 const adapter=new GateScalpAdapter({tradeClient,market:fakeMarket()});
 await assert.rejects(adapter.placeOrder({symbol:'SOL_USDT',side:'BUY',type:'MARKET',quantity:'2'}),{code:'GATEIO_DUAL_MODE_UNSUPPORTED'});
 const ok={mode:'LIVE',async account(){return {total:'1000',available:'1000',in_dual_mode:false,position_mode:'single'}},async placeOrder(o){return {id:'1',contract:o.contract,size:o.size,left:0,fill_price:'150',status:'finished'}}};
 await new GateScalpAdapter({tradeClient:ok,market:fakeMarket()}).placeOrder({symbol:'SOL_USDT',side:'BUY',type:'MARKET',quantity:'2'});
});

test('GateScalpAdapter: shows the executor BingX-form names (SOL-USDT) and sends Gate.io names (SOL_USDT)',async()=>{
 assert.equal(toGateContract('SOL-USDT'),'SOL_USDT');assert.equal(toGateContract('SOL_USDT'),'SOL_USDT');
 assert.equal(fromGateContract('SOL_USDT'),'SOL-USDT');assert.equal(fromGateContract('SOL-USDT'),'SOL-USDT');
 const calls=[];
 const tradeClient={mode:'LIVE',
  async account(){return {total:'1000',available:'900',in_dual_mode:false}},
  async position(c){calls.push({op:'position',c});return {contract:c,size:3,entry_price:'150',mark_price:'151',unrealised_pnl:'3',margin:'45',cross_leverage_limit:'10'}},
  async positions(){return [{contract:'SOL_USDT',size:3,entry_price:'150',mark_price:'151',unrealised_pnl:'3',margin:'45',cross_leverage_limit:'10'}]},
  async setCrossLeverage(c,l){calls.push({op:'lev',c,l});return {}},
  async placeOrder(o){calls.push({op:'order',o});return {id:'7',contract:o.contract,size:o.size,left:0,fill_price:'150',status:'finished'}},
  async placeTrigger(o){calls.push({op:'trigger',o});return {id:'8'}},
  async getOrder(id){return {id,contract:'SOL_USDT',size:3,left:0,fill_price:'150',status:'finished'}},
  async getTrigger(id){return {id,status:'open',initial:{contract:'SOL_USDT',close:true},trigger:{price:'140'}}},
  async openOrders(c){calls.push({op:'openOrders',c});return []},
  async openTriggers(c){calls.push({op:'openTriggers',c});return [{id:'8',status:'open',initial:{contract:c,close:true},trigger:{price:'140'}}]},
  async accountBook(){return [{type:'pnl',contract:'SOL_USDT',change:'1',time:1},{type:'pnl',contract:'BTC_USDT',change:'2',time:2}]}};
 const market=fakeMarket();
 const adapter=new GateScalpAdapter({tradeClient,market});
 // Contract list: executor form, Gate.io name kept, the market's own list unchanged.
 const view=await adapter.contracts();
 assert.equal(view.get('SOLUSDT').venueSymbol,'SOL-USDT');assert.equal(view.get('SOLUSDT').gateContract,'SOL_USDT');
 assert.equal(view.get('SOLUSDT').quantityStep,'1');assert.equal(view.get('BTCUSDT').quantityStep,'0.0001');
 assert.equal((await market.loadContracts()).get('SOLUSDT').venueSymbol,'SOL_USDT');
 assert.equal(await adapter.contracts(),view,'same view while the market list is unchanged');
 // Orders, leverage, positions and open orders go out under the Gate.io name ...
 await adapter.setLeverage('SOL-USDT','BOTH',7);assert.deepEqual(calls.at(-1),{op:'lev',c:'SOL_USDT',l:7});
 const o=await adapter.placeOrder({symbol:'SOL-USDT',side:'BUY',type:'MARKET',quantity:'3',clientOrderId:'sc-1'});
 assert.equal(calls.at(-1).o.contract,'SOL_USDT');assert.equal(calls.at(-1).o.size,3);
 assert.equal(o.symbol,'SOL-USDT');
 const sl=await adapter.placeOrder({symbol:'SOL-USDT',side:'SELL',type:'STOP_MARKET',stopPrice:'140',closePosition:'true'});
 assert.equal(calls.at(-1).o.initial.contract,'SOL_USDT');assert.equal(sl.symbol,'SOL-USDT');
 const one=await adapter.positions('SOL-USDT');
 assert.ok(calls.some(c=>c.op==='position'&&c.c==='SOL_USDT'));assert.equal(one[0].symbol,'SOL-USDT');assert.equal(one[0].positionAmt,'3');
 assert.equal((await adapter.positions())[0].symbol,'SOL-USDT');
 const open=await adapter.openOrders('SOL-USDT');
 assert.ok(calls.some(c=>c.op==='openOrders'&&c.c==='SOL_USDT'));assert.ok(calls.some(c=>c.op==='openTriggers'&&c.c==='SOL_USDT'));
 assert.equal(open[0].symbol,'SOL-USDT');
 assert.equal((await adapter.getOrder('SOL-USDT',{orderId:'tr:8'})).symbol,'SOL-USDT');
 assert.equal((await adapter.getOrder('SOL-USDT',{orderId:'7'})).symbol,'SOL-USDT');
 // ... and income for one coin is matched on the Gate.io name.
 const inc=await adapter.income({symbol:'SOL-USDT'});
 assert.equal(inc.length,1);assert.equal(inc[0].symbol,'SOL-USDT');
 // Last price by either name.
 assert.equal(await adapter.lastPrice('SOL-USDT'),150.5);assert.equal(await adapter.lastPrice('SOL_USDT'),150.5);
});

test('GateScalpAdapter: Gate.io tickers and contracts give the executor a non-empty scalp universe',async()=>{
 const market=fakeMarket();
 market.tickers=async()=>[
  {contract:'SOL_USDT',volume_24h_settle:'120000000',last:'150.5',funding_rate:'0.0001'},
  {contract:'BTC_USDT',volume_24h_settle:'900000000',last:'90000',funding_rate:'0.0001'},
  {contract:'BTC_USD',volume_24h_settle:'1',last:'1'},{contract:'',last:'1'}];
 const adapter=new GateScalpAdapter({tradeClient:{mode:'LIVE'},market});
 const rows=await adapter.tickerRows();
 assert.deepEqual(rows.map(r=>r.symbol),['SOL-USDT','BTC-USDT']);
 const universe=scalpUniverse(rows,await adapter.contracts(),120);
 assert.deepEqual(universe.map(u=>[u.symbol,u.venueSymbol]),[['BTCUSDT','BTC-USDT'],['SOLUSDT','SOL-USDT']]);
});

test('GateScalpAdapter: a missing or suspended coin re-reads the contract list at once, at most once a minute',async()=>{
 let t=1_000_000;
 const market=fakeMarket();
 const adapter=new GateScalpAdapter({tradeClient:{mode:'LIVE'},market,now:()=>t});
 await adapter.contracts('SOLUSDT');assert.equal(market.forced||0,0);
 await adapter.contracts('NEWUSDT');assert.equal(market.forced,1);
 await adapter.contracts('NEWUSDT');assert.equal(market.forced,1);
 t+=61000;await adapter.contracts('NEWUSDT');assert.equal(market.forced,2);
});

test('scalpGateExecConfig: LIVE keeps its own Gate.io sizing defaults and stays double opt-in',()=>{
 const live=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN});
 assert.equal(live.maxMarginPct,20);assert.equal(live.maxTotalMarginPct,60);assert.equal(live.pumpQuick,false);assert.equal(live.sweepDivTrade,false);
 const own=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_GATE_UNIVERSE_SIZE:'60',SCALP_GATE_MAX_SPREAD_PCT:'0.1'});
 assert.equal(own.universeSize,60);assert.equal(own.maxSpreadPct,0.1);
});

test('ScalpExecutor on the Gate.io adapter: the 5m scan reads Gate.io coins (the universe was empty before)',async()=>{
 const {ScalpExecutor}=await import('../scalp_executor.mjs');
 const T0=Date.parse('2026-11-20T06:30:05Z'),I5=300000;
 const flat=(endAt,count=61)=>{const lastOpen=Math.floor(endAt/I5)*I5-I5;return Array.from({length:count},(_,i)=>{const o=lastOpen-(count-1-i)*I5;return [o,100,100.2,99.8,100.1,1000,o+I5-1]})};
 const market=fakeMarket();
 market.tickers=async()=>[{contract:'SOL_USDT',volume_24h_settle:'120000000',last:'150.5',funding_rate:'0.0001'},{contract:'BTC_USDT',volume_24h_settle:'900000000',last:'90000',funding_rate:'0.0001'}];
 const tradeClient={mode:'LIVE',async account(){return {total:'1000',available:'1000',in_dual_mode:false}},async positions(){return []}};
 const adapter=new GateScalpAdapter({tradeClient,market,now:()=>T0});
 const read=[];
 const ex=new ScalpExecutor({config:scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN}),client:adapter,
  contracts:s=>adapter.contracts(s),tickers:()=>adapter.tickerRows(60000),candles:async s=>{read.push(s);return flat(T0)},
  balance:()=>adapter.balance(),now:()=>T0});
 ex.arm();
 await ex.scan(T0);
 const st=ex.runtimeSummary();
 assert.equal(st.universeCount,2);
 assert.deepEqual([...new Set(read)].sort(),['BTCUSDT','SOLUSDT']);
 assert.equal(st.lastScan.failed,0);
});

test('a single-coin read refused with 400 POSITION_NOT_FOUND (2026-12-11 ATUSDT 진입 준비 오류) is checked against the whole position list',async()=>{
 const {VenueHttpError}=await import('../bingx_market.mjs');
 const notFound=()=>Object.assign(new VenueHttpError('HTTP_400','POSITION_NOT_FOUND'),{request:'GET /futures/usdt/positions/AT_USDT'});
 let list=[{contract:'SOL_USDT',size:12,mode:'dual_long',entry_price:'150',mark_price:'152',cross_leverage_limit:'10'}],listCalls=0,single='notfound';
 const tradeClient={
  async position(){if(single==='notfound')throw notFound();throw Object.assign(new VenueHttpError('HTTP_400','CONTRACT_NOT_FOUND'),{request:'x'})},
  async positions(){listCalls++;if(list instanceof Error)throw list;return list},
 };
 const adapter=new GateScalpAdapter({tradeClient,market:fakeMarket(true)});
 assert.deepEqual(await adapter.positions('AT-USDT'),[],'no AT position anywhere: an empty read, entry can go on');
 assert.equal(listCalls,1);
 list=[...list,{contract:'AT_USDT',size:-30,mode:'dual_short',entry_price:'0.5',mark_price:'0.49',cross_leverage_limit:'5'}];
 const held=await adapter.positions('AT-USDT');
 assert.equal(held.length,1,'a held AT position still shows when the single read says not found');
 assert.equal(held[0].positionSide,'SHORT');
 list=Object.assign(new VenueHttpError('HTTP_502','bad gateway'),{request:'GET /futures/usdt/positions'});
 await assert.rejects(()=>adapter.positions('AT-USDT'),{code:'HTTP_502'},'the list read failing still fails closed');
 single='other';list=[];
 await assert.rejects(()=>adapter.positions('AT-USDT'),{message:'CONTRACT_NOT_FOUND'},'any other 400 is still an error');
});

test('GateScalpAdapter (RIVERUSDT 2026-12-22): decimal-fallback contract preserves fractional size on reduce-only close while keeping integer floor on open',async()=>{
 const {normalizeGateContract}=await import('../venue_market_data.mjs');
 const river=normalizeGateContract({name:'RIVER_USDT',quanto_multiplier:'1',order_price_round:'0.001',order_size_min:0,enable_decimal:true,status:'trading',type:'direct'});
 assert.equal(river.decimalSizes,true);
 assert.equal(river.decimalStepFallback,true);
 assert.equal(river.quantityStep,'1');
 const calls=[];
 const tradeClient={
  mode:'LIVE',
  async account(){return {total:'5000',available:'5000',in_dual_mode:true,position_mode:'dual'}},
  async placeOrder(o){calls.push(o);return {id:'1',contract:o.contract,size:o.size,left:0,fill_price:'1.068',status:'finished',text:o.text,is_reduce_only:o.reduce_only===true}},
 };
 const market={async loadContracts(){return new Map([['RIVERUSDT',river]])}};
 const adapter=new GateScalpAdapter({tradeClient,market});
 // Opening still floors to whole contract step (1982.5 -> 1982)
 await adapter.placeOrder({symbol:'RIVER-USDT',side:'BUY',positionSide:'LONG',type:'MARKET',quantity:'1982.5',clientOrderId:'open-1'});
 assert.equal(calls.at(-1).size,1982);
 // Sized reduce-only close preserves fractional remainder (1978.5 -> -1978.5, never floored to -1978)
 await adapter.placeOrder({symbol:'RIVER-USDT',side:'SELL',positionSide:'LONG',type:'MARKET',quantity:'1978.5',reduceOnly:'true',clientOrderId:'close-1'});
 assert.equal(calls.at(-1).size,-1978.5);
 assert.equal(calls.at(-1).reduce_only,true);
});

test('ScalpExecutor on Gate.io (RIVERUSDT 2026-12-22): runner market exit uses closePosition:true when no manual qty and never finishes while 0.5 dust remains',async()=>{
 const {ScalpExecutor}=await import('../scalp_executor.mjs');
 let nowMs=Date.parse('2026-12-22T06:40:00+09:00');
 let posSize=1978.5;
 const placed=[];
 let oid=100;
 const client={
  mode:'LIVE',
  async balance(){return {equity:5000,available:4500,inDualMode:true,positionMode:'dual'}},
  async positionMode(){return {dualSidePosition:true}},
  async openOrders(){return []},
  async positions(sym){
   if(sym&&sym!=='RIVER-USDT')return [];
   if(!(posSize>0))return [];
   return [{symbol:'RIVER-USDT',positionSide:'LONG',positionAmt:String(posSize),avgPrice:'1.067',markPrice:'1.068',unrealizedProfit:'1.98',margin:'211',leverage:10}];
  },
  async placeOrder(o){
   placed.push(o);
   const id=String(oid++);
   if(o.closePosition==='true'){
    const filled=posSize;
    posSize=0;
    return {orderId:id,clientOrderId:o.clientOrderId,symbol:o.symbol,status:'FILLED',executedQty:String(filled),avgPrice:'1.068',positionSide:o.positionSide,closePosition:'true'};
   }
   const q=Math.floor(Number(o.quantity));
   posSize=+(Math.max(0,posSize-q)).toFixed(12);
   return {orderId:id,clientOrderId:o.clientOrderId,symbol:o.symbol,status:'FILLED',executedQty:String(q),avgPrice:'1.068',positionSide:o.positionSide,reduceOnly:'true'};
  },
  async getOrder(){return null},
  async cancelOrder(){return {ok:true}},
  async income(){return []},
 };
 const cfg=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN});
 const ex=new ScalpExecutor({config:cfg,client,contracts:async()=>new Map(),tickers:async()=>[],candles:async()=>[],balance:()=>client.balance(),now:()=>nowMs});
 ex.store.open.push({
  id:'river-1',mode:'LIVE',status:'OPEN',symbol:'RIVERUSDT',venueSymbol:'RIVER-USDT',direction:'LONG',hedge:true,
  entry:1.067,avg:1.067,qty:1982,filled:1982,size:1978.5,leverage:10,tickSize:'0.001',quantityStep:'1',
  openedAt:nowMs-360000,deadline:nowMs+3600000,parts:[1982,0,0],stopIds:[],tpOrderIds:[],exitIds:[],steps:[],
  ladder:{filled:1,units:[4,2,4,6],size:1978.5,avg:1.067,state:'COMPLETE',fills:[{step:1,qty:1982,price:1.067,at:nowMs-360000}],
   runner:{at:nowMs-60000,peakPrice:1.078,bePrice:1.069,trailPct:0.3,maxHoldMin:120,partialQty:3.5,takePct:20,partialPrice:1.078}},
  marketExit:{reason:'LADDER_RUNNER_TRAIL',at:nowMs},
 });
 await ex.tick();
 assert.equal(posSize,0,'full 1978.5 closed with zero 0.5 dust left');
 assert.equal(placed.length,1);
 assert.equal(placed[0].closePosition,'true','used closePosition:true because manualFloor is 0');
 assert.equal(ex.store.open.length,0);
 assert.equal(ex.store.closed.length,1);

 // Second scenario: a prior sized attempt left 0.5 dust (<= quantityStep/2): not finished with that still there, it is swept at once.
 posSize=0.5;
 placed.length=0;
 ex.store.open.push({
  id:'river-2',mode:'LIVE',status:'OPEN',symbol:'RIVERUSDT',venueSymbol:'RIVER-USDT',direction:'LONG',hedge:true,
  entry:1.067,avg:1.067,qty:1982,filled:1982,size:1978.5,leverage:10,tickSize:'0.001',quantityStep:'1',
  openedAt:nowMs-360000,deadline:nowMs+3600000,parts:[1982,0,0],stopIds:[],tpOrderIds:[],exitIds:[],steps:[],
  ladder:{filled:1,units:[4,2,4,6],size:1978.5,avg:1.067,state:'COMPLETE',fills:[{step:1,qty:1982,price:1.067,at:nowMs-360000}]},
  marketExit:{reason:'LADDER_RUNNER_TRAIL',at:nowMs,remaining:1978.5,manualFloor:0,
   attempt:{clientOrderId:'river-2e1',qty:1978.5,at:nowMs,status:'FILLED',filled:1978,orderId:'99'}},
 });
 nowMs+=6000;
 await ex.tick();
 assert.equal(posSize,0,'dust sweep closed the remaining 0.5 to exact 0');
 assert.equal(placed.length,1);assert.equal(placed[0].closePosition,'true');
 assert.equal(ex.store.open.length,0);
});

test('coin list of the real account: 200 coins, the ones past 120 at half size; 120 goes back',()=>{
 const live={SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'},c=scalpGateExecConfig(live);
 assert.deepEqual([c.universeSize,c.tailFrom,c.tailSizeMult,c.tailMaxImpactBps,c.tailAddMaxImpactBps,c.tailExitMaxImpactBps],[200,120,.5,15,30,100]);
 assert.equal(scalpGateExecConfig({...live,SCALP_GATE_UNIVERSE_SIZE:'120'}).universeSize,120);
 assert.equal(scalpGateExecConfig({}).tailFrom,undefined);
});

test('an order that Gate.io does not find by its text any more is told by the account\'s own trades; one that is not among them never filled',async()=>{
 const gone=()=>Object.assign(Error('ORDER_NOT_FOUND'),{code:'HTTP_404'}),T=1_800_000_000,asked=[];
 const row=(text,size,price,ago=0,order='55')=>({contract:'BTC_USDT',order_id:order,size,price:String(price),text,create_time:T-ago});
 let trades=[row('web',9,90000,1),row('t-mine1',-300,91000,2),row('t-mine1',-100,90000,2),row('t-other',5,90000,3)];
 const tradeClient={mode:'LIVE',async getOrder(){throw gone()},async myTrades(q){asked.push(q);const at=Number(q.offset)||0;return trades.slice(at,at+Number(q.limit))}},adapter=new GateScalpAdapter({tradeClient,market:fakeMarket()});
 const o=await adapter.getOrder('BTC-USDT',{clientOrderId:'mine1',since:(T-60)*1000});
 assert.deepEqual([o.status,Number(o.executedQty),Number(o.avgPrice),o.orderId,o.clientOrderId,o.symbol],['FILLED',.04,90750,'55','mine1','BTC-USDT']);
 // Not there: a page that is not full holds every trade, a full one down to its oldest.
 const never=async q=>{try{await adapter.getOrder('BTC-USDT',q)}catch(e){assert.equal(e.code,'HTTP_404');return e.neverTraded===true}};
 assert.equal(await never({clientOrderId:'mine2',since:(T-60)*1000}),true);assert.equal(asked.at(-1).contract,'BTC_USDT');
 trades=Array.from({length:700},(_,i)=>row('web',1,90000,i));assert.equal(await never({clientOrderId:'mine2',since:(T-250)*1000}),true);assert.equal(await never({clientOrderId:'mine2',since:(T-5000)*1000}),false,'older ones were not read');assert.equal(await never({clientOrderId:'mine2'}),false);
 trades=trades.slice(0,600).reverse();assert.equal(await never({clientOrderId:'mine2',since:(T-250)*1000}),false,'oldest first: the newest were not read');
 // The trades cannot be read: not known, and not "no such order".
 tradeClient.myTrades=async()=>{throw Object.assign(Error('busy'),{code:'HTTP_502'})};await assert.rejects(adapter.getOrder('BTC-USDT',{clientOrderId:'mine1'}),{code:'HTTP_502'});
});
test('what its orders have filled from a moment on, by the time of each trade; not all trades read: not known',async()=>{
 const T=1_700_000_000,row=(text,size,price,ago)=>({contract:'BTC_USDT',text,size,price:String(price),order_id:text,create_time:T-ago});let trades=[row('t-mine1p',100,90000,5),row('web',900,1,6),row('t-mine1m',300,89000,20),row('t-mine1p',200,88000,30),row('t-other',7,1,40)];
 const tradeClient={mode:'LIVE',async myTrades(q){return trades.slice(Number(q.offset)||0,(Number(q.offset)||0)+100)}},adapter=new GateScalpAdapter({tradeClient,market:fakeMarket()}),ask=ago=>adapter.filledSince('BTC-USDT',['mine1','mine1p','mine1m'],{sentAt:(T-60)*1000,at:(T-ago)*1000});
 assert.deepEqual(await ask(25),{total:.06,qty:.04,avgPrice:89250});assert.deepEqual(await ask(1),{total:.06,qty:0,avgPrice:null});assert.equal((await ask(60)).qty,.06);
 trades=Array.from({length:700},(_,i)=>row('web',1,90000,i/20));assert.equal(await ask(25),null,'more trades since than are read');
 tradeClient.myTrades=async()=>({});await assert.rejects(ask(25),{code:'GATE_TRADES_UNREADABLE'});
});
test('the stops that are over: what each was for and when it was made; not a list: an error, never "none"',async()=>{
 const made=(id,finish_as,at)=>({id,status:'finished',finish_as,trade_id:finish_as==='succeeded'?9:0,create_time:at,initial:{contract:'BTC_USDT',size:-500,reduce_only:true},trigger:{price:'89000',rule:2}});let rows=[made(7,'succeeded',1_700_000_000),made(8,'cancelled',1_700_000_001_000)];
 const tradeClient={mode:'LIVE',async finishedTriggers(c){assert.equal(c,'BTC_USDT');return rows}},adapter=new GateScalpAdapter({tradeClient,market:fakeMarket()});
 assert.deepEqual((await adapter.finishedStops('BTC-USDT')).map(o=>[o.orderId,o.type,o.status,Number(o.stopPrice),Number(o.quantity),o.time]),[['tr:7','STOP_MARKET','FILLED',89000,.05,1_700_000_000_000],['tr:8','STOP_MARKET','CANCELED',89000,.05,1_700_000_001_000]]);
 rows=null;await assert.rejects(adapter.finishedStops('BTC-USDT'),{code:'GATE_FINISHED_TRIGGERS_UNREADABLE'});
});
test('a stop that has gone off: how much it sold is told by its trades where its order cannot be read; an open one says for how much it is',async()=>{
 const fired={id:7,status:'finished',finish_as:'succeeded',trade_id:88,initial:{contract:'BTC_USDT',size:-500,reduce_only:true},trigger:{price:'89000',rule:2}};
 const tradeClient={mode:'LIVE',async getTrigger(){return fired},async getOrder(){throw Object.assign(Error('ORDER_NOT_FOUND'),{code:'HTTP_404'})},async myTrades(q){assert.equal(q.order,'88');return [{order_id:'88',size:-200,price:'89000'},{order_id:'88',size:-200,price:'88900'}]},
  async openOrders(){return []},async openTriggers(){return [{...fired,status:'open',finish_as:'',trade_id:0}]}},adapter=new GateScalpAdapter({tradeClient,market:fakeMarket()});
 const o=await adapter.getOrder('BTC-USDT',{orderId:'tr:7'});assert.deepEqual([o.status,Number(o.executedQty),Number(o.avgPrice),o.fillOrderId],['FILLED',.04,88950,'88']);assert.equal(Number(o.quantity),.05,'what it was for');
 // Read, and it found nobody to sell to: nothing sold, and that is known. Not readable at all: 0 as well, and not known.
 tradeClient.getOrder=async()=>({id:88,contract:'BTC_USDT',size:-500,left:-500,status:'finished',finish_as:'ioc'});const none=await adapter.getOrder('BTC-USDT',{orderId:'tr:7'});assert.deepEqual([none.status,Number(none.executedQty),none.fillKnown],['FILLED',0,true]);assert.equal(o.fillKnown,true);
 tradeClient.getOrder=tradeClient.myTrades=async()=>{throw Object.assign(Error('busy'),{code:'HTTP_502'})};const dark=await adapter.getOrder('BTC-USDT',{orderId:'tr:7'});assert.deepEqual([dark.status,Number(dark.executedQty),dark.fillKnown],['FILLED',0,undefined]);
 const [open]=await adapter.openOrders('BTC-USDT');assert.deepEqual([open.orderId,open.type,Number(open.stopPrice),Number(open.quantity),open.status],['tr:7','STOP_MARKET',89000,.05,'NEW']);
});
