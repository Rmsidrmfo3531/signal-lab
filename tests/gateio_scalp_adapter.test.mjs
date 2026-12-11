import test from 'node:test';
import assert from 'node:assert/strict';
import {GateScalpAdapter,scalpGateExecConfig,gateClientText} from '../gateio_scalp_adapter.mjs';
import {SCALP_LIVE_CONFIRM_TOKEN} from '../scalp_executor.mjs';
import {copyHTML} from '../public/live_control.js';

function fakeMarket(){
 const contracts=new Map([
  ['SOLUSDT',{venue:'GATEIO',symbol:'SOLUSDT',venueSymbol:'SOL_USDT',baseAsset:'SOL',quoteAsset:'USDT',tickSize:'0.01',quantityUnit:'CONTRACT',decimalSizes:false,contractStep:'1',quantityStep:'1',contractSizeBase:'1',minContracts:1,minQuantityBase:'1',tradable:true}],
  ['BTCUSDT',{venue:'GATEIO',symbol:'BTCUSDT',venueSymbol:'BTC_USDT',baseAsset:'BTC',quoteAsset:'USDT',tickSize:'0.1',quantityUnit:'CONTRACT',decimalSizes:false,contractStep:'1',quantityStep:'0.0001',contractSizeBase:'0.0001',minContracts:1,minQuantityBase:'0.0001',tradable:true}],
 ]);
 const rawContracts=new Map([
  ['SOLUSDT',{name:'SOL_USDT',leverage_max:'50',quanto_multiplier:'1'}],
  ['BTCUSDT',{name:'BTC_USDT',leverage_max:'100',quanto_multiplier:'0.0001'}],
 ]);
 return {
  rawContracts,
  async loadContracts(){return contracts},
  async tickers(){return [{contract:'SOL_USDT',volume_24h_settle:'120000000',last:'150.5',funding_rate:'0.0001'}]},
  async book(){return {ok:true,bid:150.4,ask:150.6,mid:150.5,spreadPct:0.133}},
 };
}

test('scalpGateExecConfig: OFF by default, requires double opt-in for LIVE, allows TESTNET, enforces spread/funding guards',()=>{
 assert.equal(scalpGateExecConfig({}).mode,'OFF');
 const ref=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE'});
 assert.equal(ref.mode,'OFF');assert.equal(ref.refused,'LIVE_CONFIRM_REQUIRED');
 const live=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN});
 assert.equal(live.mode,'LIVE');assert.equal(live.allowLive,true);assert.equal(live.venue,'GATEIO');
 assert.equal(live.balanceCapUSD,0);assert.equal(live.maxMarginPct,20);assert.equal(live.maxTotalMarginPct,60);
 assert.equal(live.maxSpreadPct,0.25);assert.equal(live.preFundingWindowMin,15);assert.equal(live.universeSize,120);
 const tn=scalpGateExecConfig({SCALP_GATE_MODE:'TESTNET',SCALP_GATE_UNIVERSE_SIZE:'200'});
 assert.equal(tn.mode,'TESTNET');assert.equal(tn.allowLive,false);assert.equal(tn.universeSize,200);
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
 assert.equal(tk[0].symbol,'SOL_USDT');assert.equal(tk[0].quoteVolume,'120000000');
});

test('real-account top bar renders Gate 단타 switch when gateScalp is configured',()=>{
 const now=Date.now();
 const html=copyHTML({
  mode:'LIVE',enabled:true,armed:false,killed:false,funds:{equity:1000,available:800,at:now},positions:[],closed:[],events:[],
  venuePositions:[],venuePositionsAt:now,venuePositionsError:null,daily:{at:now,since:now-86400000,byDay:{}},
  liveScalp:{mode:'LIVE',armed:true,positions:[],closed:[],stats:{},settings:{}},
  gateScalp:{mode:'LIVE',armed:false,positions:[],closed:[],stats:{},settings:{}},
 });
 assert.match(html,/copy-sw-lbl">Gate 단타<\/span><b class="copy-state off">○ OFF<\/b><button[^>]*data-gate-scalp-arm/);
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

test('GateScalpAdapter: refuses new positions in dual (hedge) mode but still allows closes',async()=>{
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

test('GateScalpAdapter: split position mode (dual_plus) is refused like dual mode',async()=>{
 const tradeClient={mode:'LIVE',async account(){return {total:'1000',available:'1000',in_dual_mode:false,position_mode:'dual_plus'}},async placeOrder(){throw Error('should not send')}};
 const adapter=new GateScalpAdapter({tradeClient,market:fakeMarket()});
 await assert.rejects(adapter.placeOrder({symbol:'SOL_USDT',side:'BUY',type:'MARKET',quantity:'2'}),{code:'GATEIO_DUAL_MODE_UNSUPPORTED'});
 const ok={mode:'LIVE',async account(){return {total:'1000',available:'1000',in_dual_mode:false,position_mode:'single'}},async placeOrder(o){return {id:'1',contract:o.contract,size:o.size,left:0,fill_price:'150',status:'finished'}}};
 await new GateScalpAdapter({tradeClient:ok,market:fakeMarket()}).placeOrder({symbol:'SOL_USDT',side:'BUY',type:'MARKET',quantity:'2'});
});
