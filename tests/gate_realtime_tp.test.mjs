import test from 'node:test';
import assert from 'node:assert/strict';
import {GateTickerStream} from '../gate_ticker_stream.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {ScalpExecutor,scalpLiveExecConfig,SCALP_LIVE_CONFIRM_TOKEN} from '../scalp_executor.mjs';

test('GateTickerStream invokes onTick with normalized symbol, mark, and last on WS ticker updates',()=>{
 const ticks=[];
 class FakeWS{
  constructor(){this.l=new Map()}
  addEventListener(e,f){if(!this.l.has(e))this.l.set(e,[]);this.l.get(e).push(f)}
  send(){}close(){}
 }
 let ws;
 const stream=new GateTickerStream({
  WebSocketImpl:class extends FakeWS{constructor(u){super(u);ws=this}},
  now:()=>1_700_000_000_000,
  onTick:t=>ticks.push(t),
  setTimer:()=>1,clearTimer:()=>{},
 });
 stream.setContracts(['CLO_USDT']);
 for(const fn of ws.l.get('open')||[])fn({});
 stream.handleMessage(JSON.stringify({channel:'futures.tickers',event:'update',result:[{contract:'CLO_USDT',mark_price:'0.04840',last:'0.04860',t:1700000000}]}));
 assert.equal(ticks.length,1);
 assert.deepEqual(ticks[0],{symbol:'CLOUSDT',contract:'CLO_USDT',mark:0.0484,last:0.0486,at:1_700_000_000_000});
 stream.stop();
});

test('scalpGateExecConfig LIVE defaults for fast TP/runner/resting TP and env overrides',()=>{
 const live=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN});
 assert.equal(live.makerExitWaitMs,800);
 assert.equal(live.ladderMakerWaitMs,1500);
 assert.equal(live.ladderRestingTp,true);
 assert.equal(live.ladderTpMarketFallback,true);
 const off=scalpGateExecConfig({
  SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,
  SCALP_GATE_MAKER_EXIT_WAIT_MS:'3000',SCALP_GATE_LADDER_MAKER_WAIT_MS:'5000',
  SCALP_GATE_RESTING_TP:'off',SCALP_GATE_TP_MARKET_FALLBACK:'off',
 });
 assert.equal(off.makerExitWaitMs,3000);
 assert.equal(off.ladderMakerWaitMs,5000);
 assert.equal(off.ladderRestingTp,false);
 assert.equal(off.ladderTpMarketFallback,false);
});

function makeLiveLadderExecutor({orders,positions,nowRef,configOver={}}){
 const placed=[];const cancelled=[];
 const client={
  mode:'LIVE',
  async positions(){return positions()},
  async openOrders(){return []},
  async placeOrder(o){
   placed.push(o);
   const id='ord-'+placed.length;
   const rec={orderId:id,clientOrderId:o.clientOrderId,symbol:o.symbol,status:o.type==='MARKET'?'FILLED':'NEW',executedQty:o.type==='MARKET'?String(o.quantity):'0',avgPrice:o.type==='MARKET'?String(orders.marketFillPx??o.price??100):String(o.price??0)};
   orders.byId.set(id,rec);
   if(o.clientOrderId)orders.byCid.set(o.clientOrderId,rec);
   return rec;
  },
  async getOrder(_vs,{orderId,clientOrderId}){
   return (orderId&&orders.byId.get(orderId))||(clientOrderId&&orders.byCid.get(clientOrderId))||null;
  },
  async cancelOrder(_vs,orderId,{clientOrderId}={}){
   cancelled.push({orderId,clientOrderId});
   const rec=(orderId&&orders.byId.get(orderId))||(clientOrderId&&orders.byCid.get(clientOrderId));
   if(rec&&rec.status==='NEW')rec.status='CANCELED';
   return rec||{ok:true};
  },
 };
 const cfg={
  ...scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_STOP_LOSS:'off'}),
  venue:'GATEIO',ownSizeStops:true,hardStopRoePct:0,
  ladderPartialTrail:true,ladderPartialPct:20,ladderTrailPct:0.3,
  ladderRestingTp:true,ladderTpMarketFallback:true,
  makerExit:true,makerExitWaitMs:10,
  ...configOver,
 };
 const ex=new ScalpExecutor({config:cfg,client,balance:async()=>({equity:5000,available:5000}),now:()=>nowRef.t,log:()=>{}});
 ex.store.open.push({
  id:'p-clo',symbol:'CLOUSDT',venueSymbol:'CLO-USDT',direction:'LONG',status:'OPEN',mode:'LIVE',
  management:'TRADER_LADDER',hedge:true,stopLossEnabled:false,leverage:10,entry:0.048,avg:0.048,filled:1000,size:1000,
  targets:[],parts:[1000,0,0],tpHits:[],tpFills:[null,null,null],steps:[],
  tickSize:'0.00001',quantityStep:'1',minQty:1,minNotional:5,takerRate:0.0006,
  openedAt:nowRef.t-60_000,createdAt:nowRef.t-60_000,stopIds:[],tpOrderIds:[],exitIds:[],
  ladder:{v:1,units:[4,2,4,6],plannedUnits:[4,2,4,6],filled:2,fills:[{step:1,qty:600,price:0.0485,at:nowRef.t-60_000},{step:2,qty:400,price:0.04725,at:nowRef.t-30_000}],
   size:1000,avg:0.048,lastFill:0.04725,spacingPct:3.5,tpNetPct:0.8,reservePct:0.0004,maxHoldMin:360,fullStepMaxHoldMin:180,finalLineRoePct:75,state:'WATCH',next:{price:0.045}},
 });
 return {ex,placed,cancelled};
}

test('onLivePriceTick triggers instant reconcile when WS last touches TP (even if mark lags) and throttles bursts',async()=>{
 const nowRef={t:1_700_000_000_000};
 const orders={byId:new Map(),byCid:new Map()};
 let mark=0.0480;
 const {ex}=makeLiveLadderExecutor({
  orders,nowRef,
  positions:()=>[{symbol:'CLO-USDT',positionSide:'LONG',positionAmt:'1000',avgPrice:'0.048',markPrice:String(mark)}],
 });
 let reconcileCalls=0;
 ex.reconcile=async()=>{reconcileCalls++};
 // Below TP -> no trigger
 assert.equal(ex.onLivePriceTick({symbol:'CLOUSDT',mark:0.0481,last:0.0482,at:nowRef.t}),false);
 assert.equal(reconcileCalls,0);
 // last touches TP ($0.04847+) while mark still lags ($0.04835) -> instant trigger!
 assert.equal(ex.onLivePriceTick({symbol:'CLOUSDT',mark:0.04835,last:0.04855,at:nowRef.t}),true);
 assert.equal(reconcileCalls,1);
 // Burst within 600ms is throttled
 nowRef.t+=200;
 assert.equal(ex.onLivePriceTick({symbol:'CLOUSDT',mark:0.04840,last:0.04860,at:nowRef.t}),false);
 assert.equal(reconcileCalls,1);
 // After 600ms throttle passes -> triggers again
 nowRef.t+=500;
 assert.equal(ex.onLivePriceTick({symbol:'CLOUSDT',mark:0.04840,last:0.04860,at:nowRef.t}),true);
 assert.equal(reconcileCalls,2);
});

test('Resting exchange TP: places 20% PostOnly LIMIT at TP, and when filled activates runner immediately without POSITION_CHANGED',async()=>{
 const nowRef={t:1_700_000_000_000};
 const orders={byId:new Map(),byCid:new Map()};
 let posAmt=1000,mark=0.0475;
 const {ex,placed}=makeLiveLadderExecutor({
  orders,nowRef,
  positions:()=>[{symbol:'CLO-USDT',positionSide:'LONG',positionAmt:String(posAmt),avgPrice:'0.048',markPrice:String(mark)}],
 });
 // 1st reconcile while price is below TP -> places resting 20% (200 qty) PostOnly TP order on exchange
 await ex.reconcile();
 assert.equal(placed.length,1);
 assert.equal(placed[0].type,'LIMIT');
 assert.equal(placed[0].timeInForce,'PostOnly');
 assert.equal(placed[0].quantity,'200');
 assert.equal(placed[0].positionSide,'LONG');
 const p=ex.store.open[0];
 assert.ok(p.ladder.restingTp,'restingTp tracked on ladder');

 // Exchange fills the resting TP order on a 1ms touch!
 const rtOrder=orders.byId.get(p.ladder.restingTp.orderId);
 rtOrder.status='FILLED';rtOrder.executedQty='200';rtOrder.avgPrice=String(p.ladder.restingTp.price);
 posAmt=800;mark=0.0485;

 // Next reconcile immediately detects the fill, books L.size=800, and activates runner!
 await ex.reconcile();
 assert.equal(p.ladder.restingTp,undefined,'restingTp cleared after fill');
 assert.equal(p.ladder.size,800);
 assert.ok(p.ladder.runner,'runner activated immediately');
 assert.equal(p.ladder.runner.partialQty,200);
 assert.notEqual(p.ladder.lastReason,'POSITION_CHANGED');
});

test('Server TP fallback uses MARKET (when strictly above fee-net breakeven) after fast PostOnly wait expires',async()=>{
 const nowRef={t:1_700_000_000_000};
 const orders={byId:new Map(),byCid:new Map(),marketFillPx:0.04852};
 let posAmt=1000,mark=0.04855;
 const {ex,placed}=makeLiveLadderExecutor({
  orders,nowRef,
  positions:()=>[{symbol:'CLO-USDT',positionSide:'LONG',positionAmt:String(posAmt),avgPrice:'0.048',markPrice:String(mark)}],
  configOver:{ladderRestingTp:false,ladderTpMarketFallback:true,makerExitWaitMs:10},
 });
 await ex.reconcile();
 // 1st: PostOnly LIMIT (unfilled -> cancelled), 2nd: MARKET fallback for 200 qty, 3rd: breakeven STOP_MARKET for runner
 assert.equal(placed.length,3);
 assert.equal(placed[0].type,'LIMIT');
 assert.equal(placed[0].timeInForce,'PostOnly');
 assert.equal(placed[1].type,'MARKET');
 assert.equal(placed[1].quantity,'200');
 assert.equal(placed[2].type,'STOP_MARKET');
 const p=ex.store.open[0];
 assert.ok(p.ladder.runner,'runner activated after MARKET fallback fill');
 assert.equal(p.ladder.size,800);
});
