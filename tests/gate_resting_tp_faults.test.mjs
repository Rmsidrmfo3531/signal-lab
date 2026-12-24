// The scalp's take-profit order that rests on the exchange, when the exchange does not answer as it should (review 2026-12-25): what it sold is counted once,
// it is never forgotten while it may still rest, never doubled, and a manual quantity on the same coin is never sold for it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ScalpExecutor,scalpLiveExecConfig,SCALP_LIVE_CONFIRM_TOKEN} from '../scalp_executor.mjs';
import {ladderTpPrice} from '../scalp_ladder.mjs';
const tpOf=(avg,direction='LONG')=>ladderTpPrice({direction,avg,takerRate:.0006,tpNetPct:.8,reservePct:.0004,tickSize:'0.00001'}),TP=tpOf(.048);
const lost=()=>Object.assign(Error('NETWORK_UNREACHABLE'),{code:'NETWORK_UNREACHABLE'}),absent=()=>Object.assign(Error('ORDER_NOT_FOUND'),{code:'HTTP_404'});

function live({direction='LONG',size=1000,hedge=true,minNotional=0}={}){
 const T={t:1_700_000_000_000},venue={mark:.0478,last:.0478,amt:size,avg:.048},placed=[],events=[],orders=[],dir=direction==='LONG'?1:-1;
 /** place: 'lost' (it rests, no answer), 'never' (no answer and it never arrived), 'refused'; cancel, get: how many calls in a row fail; stale: answers of
  * before; deaf: no answer to anything about the order with this client id. */
 const fault={place:null,cancel:0,get:0,stale:null,deaf:null};
 const find=({orderId,clientOrderId})=>orders.find(r=>orderId?r.orderId===String(orderId):r.clientOrderId===clientOrderId);
 const client={mode:'LIVE',
  async positions(){return venue.amt>0?[{symbol:'CLO-USDT',positionSide:hedge?direction:'BOTH',positionAmt:String(hedge?venue.amt:dir*venue.amt),avgPrice:String(venue.avg),markPrice:String(venue.mark)}]:[]},
  async openOrders(){return orders.filter(r=>r.status==='NEW').map(r=>({...r}))},
  async placeOrder(o){
   placed.push(o);const market=o.type==='MARKET',r={orderId:'o'+placed.length,clientOrderId:o.clientOrderId,symbol:o.symbol,type:o.type,status:market?'FILLED':'NEW',executedQty:market?String(o.quantity):'0',avgPrice:String(market?venue.last:o.price??0),price:o.price,quantity:o.quantity};
   const f=o.type==='LIMIT'?fault.place:null;if(f)fault.place=null;
   if(f==='refused')throw Object.assign(Error('refused'),{code:'HTTP_400'});if(f==='never')throw lost();
   orders.push(r);if(market)venue.amt-=Number(o.quantity);if(f==='lost')throw lost();return {...r};
  },
  async getOrder(_,q){if(fault.get>0){fault.get--;throw lost()}if(fault.deaf&&q.clientOrderId===fault.deaf)throw lost();const r=find(q);if(!r)throw absent();return fault.stale?.(r)??{...r}},
  async cancelOrder(_,orderId,o={}){if(fault.cancel>0){fault.cancel--;throw lost()}if(fault.deaf&&o.clientOrderId===fault.deaf)throw lost();const r=find({orderId,...o});if(!r)throw absent();if(r.status==='NEW')r.status='CANCELED';return {...r}},
 };
 const cfg={...scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_STOP_LOSS:'off'}),venue:'GATEIO',ownSizeStops:true,hardStopRoePct:0,ladderPartialTrail:true,ladderPartialPct:20,ladderTrailPct:.3,ladderRestingTp:true,ladderTpMarketFallback:true,makerExit:true,makerExitWaitMs:10};
 const ex=new ScalpExecutor({config:cfg,client,balance:async()=>({equity:5000,available:5000}),now:()=>T.t,log:()=>{},onEvent:e=>events.push(e)});
 ex.store.open.push({id:'p-clo',symbol:'CLOUSDT',venueSymbol:'CLO-USDT',direction,status:'OPEN',mode:'LIVE',management:'TRADER_LADDER',hedge,stopLossEnabled:false,leverage:10,entry:.048,avg:.048,filled:size,size,
  targets:[],parts:[size,0,0],tpHits:[],tpFills:[null,null,null],steps:[],tickSize:'0.00001',quantityStep:'1',minQty:1,minNotional,takerRate:.0006,openedAt:T.t-60_000,createdAt:T.t-60_000,stopIds:[],tpOrderIds:[],exitIds:[],
  ladder:{v:1,units:[4,2,4,6],plannedUnits:[4,2,4,6],filled:1,fills:[{step:1,qty:size,price:.048,at:T.t-60_000}],size,avg:.048,lastFill:.048,spacingPct:3.5,tpNetPct:.8,reservePct:.0004,maxHoldMin:360,fullStepMaxHoldMin:180,finalLineRoePct:75,state:'WATCH',next:{price:.048*(1-dir*.035)}}});
 const x={ex,T,venue,placed,events,orders,fault,get p(){return ex.store.open[0]??ex.store.closed[0]},get L(){return x.p.ladder},limits:()=>orders.filter(r=>r.type==='LIMIT'),resting:()=>orders.filter(r=>r.type==='LIMIT'&&r.status==='NEW'),
  async step(o={},ms=5000){T.t+=ms;Object.assign(venue,o);if(o.last)ex.liveTicks.set('CLOUSDT',{mark:venue.mark,last:venue.last,at:T.t});await ex.reconcile()},
  fill(qty,r=x.resting()[0]){r.executedQty=String(Number(r.executedQty)+qty);r.avgPrice=String(r.price);if(Number(r.executedQty)>=Number(r.quantity))r.status='FILLED';venue.amt-=qty}};
 return x;
}
const manualEvents=x=>x.events.filter(e=>e.type==='MANUAL_FIRST').length;

for(const hedge of [true,false])for(const fails of [1,2,3,4])test(`a part fill and ${fails} unanswered questions about it (${hedge?'hedge':'one-way'}): sold once, nothing left over as manual`,async()=>{
 const x=live({hedge});await x.step();assert.equal(x.resting()[0].quantity,'200');x.fill(100);x.fault.get=fails;
 for(let i=0;i<4;i++){await x.step({mark:TP*.999,last:TP*.999});assert.equal(x.venue.amt,900);assert.deepEqual([x.L.size,x.p.size,x.p.manualQty||0],[900,900,0])}
 // Its size no longer the fifth of what is left: taken back, and the runner goes on with the 900 that are there.
 x.fault.get=0;await x.step();await x.step();assert.ok(x.L.runner);assert.deepEqual([x.L.size,x.venue.amt,x.resting().length],[900,900,0]);assert.equal(manualEvents(x),0);
});
test('answers of before the fill: the position tells it, the answer does not take it off again',async()=>{
 const x=live();await x.step();x.fill(100);x.fault.stale=r=>r.type==='LIMIT'?{...r,executedQty:'0',status:'NEW'}:null;await x.step({mark:TP*.999,last:TP*.999});await x.step();assert.equal(x.L.size,900);assert.equal(x.L.state,'WATCH');
 x.fault.stale=null;await x.step();await x.step();assert.equal(x.L.size,900);assert.equal(x.p.size,900);assert.equal(manualEvents(x),0);
});
test('somebody else closed a part: no more adds once the order says that it was not its own',async()=>{
 const x=live();await x.step();x.venue.amt=900;await x.step();assert.equal(x.L.size,900);await x.step();await x.step();assert.deepEqual([x.L.state,x.L.lastReason,x.L.size],['STOPPED','POSITION_CHANGED',900]);
 const y=live();await y.step();y.venue.amt=500;await y.step();assert.deepEqual([y.L.state,y.L.size],['STOPPED',500],'more than the order could sell: at once');
});
for(const hedge of [true,false])test(`sent and never answered for (${hedge?'hedge':'one-way'}): asked for, not sent twice, and a manual position beside it stays`,async()=>{
 const x=live({hedge});x.fault.place='lost';await x.step();assert.equal(x.L.restingTp.orderId,null);await x.step();await x.step();
 assert.equal(x.limits().length,1);assert.equal(x.L.restingTp.orderId,x.limits()[0].orderId);x.venue.amt+=1000;await x.step();assert.equal(x.p.manualQty,1000);
 x.fill(200);await x.step({mark:TP,last:TP});assert.ok(x.L.runner);assert.equal(x.L.size,800);assert.equal(x.venue.amt,1800);
});
test('sent and never arrived: sent again after fifteen seconds, not before; refused: at the next check',async()=>{
 const x=live();x.fault.place='never';await x.step();await x.step();await x.step();assert.equal(x.placed.length,1);await x.step();await x.step();assert.equal(x.placed.length,2);assert.equal(x.resting().length,1);
 const y=live();y.fault.place='refused';await y.step();assert.equal(y.L.restingTp,undefined);await y.step();assert.equal(y.resting().length,1);
});
test('a new average and the old order not taken back: no second one beside it, the new one when it is gone',async()=>{
 const x=live();await x.step();const add=()=>{x.L.size=x.p.size=x.p.filled=x.venue.amt=1500;x.venue.avg=.0475;x.L.filled=2;x.L.lastFill=.0465;x.L.next={price:.0448};x.L.fills.push({step:2,qty:500,price:.0465,at:x.T.t})};
 add();x.fault.cancel=2;await x.step({mark:.0468,last:.0468});assert.equal(x.resting().length,1);await x.step();assert.equal(x.resting().length,1);await x.step();
 assert.deepEqual(x.resting().map(r=>[r.quantity,Number(r.price)]),[['300',tpOf(.0475)]]);assert.equal(x.limits().length,2);
});
test('sold a part on its way out: the new one is for what is left',async()=>{
 const x=live({minNotional:15});await x.step();const old=x.resting()[0];assert.equal(old.quantity,'1000','a fifth would be too small: all of it');x.L.size=x.p.size=x.p.filled=x.venue.amt=1500;x.venue.avg=.0475;x.L.filled=2;x.L.lastFill=.0465;x.L.next={price:.0448};x.L.fills.push({step:2,qty:500,price:.0465,at:x.T.t});
 const cancel=x.ex.client.cancelOrder;x.ex.client.cancelOrder=async(...a)=>{if(old.status==='NEW')x.fill(100,old);x.ex.client.cancelOrder=cancel;return cancel(...a)};await x.step({mark:.0468,last:.0468});
 await x.step();const r=x.resting()[0];assert.equal(x.L.size,1400);assert.equal(r.quantity,'1400');assert.equal(x.L.runner,undefined);
});
test('the time is up and the order cannot be taken back: the trade is closed and the order kept until it is gone',async()=>{
 const x=live();await x.step();x.venue.amt+=500;await x.step();assert.equal(x.p.manualQty,500);const tp=x.resting()[0];x.fault.cancel=2;
 await x.step({mark:.0476,last:.0476},361*60000);for(let i=0;i<3;i++)await x.step();
 assert.equal(x.ex.store.closed.length,1);assert.equal(x.ex.store.closed[0].closeReason,'LADDER_MAX_HOLD');assert.equal(x.venue.amt,500,'the manual part stays');assert.equal(tp.status,'CANCELED');assert.equal(x.ex.store.pendingCancels.length,0);
});
test('never answered for and still not known at the end: kept by its client id, found and taken back later',async()=>{
 const x=live();x.fault.place='lost';await x.step();const tp=x.limits()[0];x.fault.deaf=tp.clientOrderId;await x.step({mark:.0476,last:.0476},361*60000);await x.step();await x.step();
 assert.equal(x.ex.store.closed.length,1);assert.deepEqual(x.ex.store.pendingCancels.map(c=>c.id),['text:'+tp.clientOrderId]);assert.equal(tp.status,'NEW');
 await x.step();assert.equal(x.ex.store.pendingCancels.length,1,'not known: kept');x.fault.deaf=null;for(let i=0;i<3;i++)await x.step({},60000);assert.equal(tp.status,'CANCELED');assert.equal(x.ex.store.pendingCancels.length,0);
});
test('the time is up as all of it is sold: closed as a take-profit, no emergency for nothing',async()=>{
 const x=live({size:1});await x.step();const tp=x.resting()[0];assert.equal(tp.quantity,'1');const cancel=x.ex.client.cancelOrder;x.ex.client.cancelOrder=async(...a)=>{if(tp.status==='NEW')x.fill(1,tp);x.ex.client.cancelOrder=cancel;return cancel(...a)};
 await x.step({mark:TP*.999,last:TP*.999},361*60000);await x.step();assert.equal(x.ex.store.closed[0].closeReason,'LADDER_TAKE_PROFIT');assert.equal(x.events.filter(e=>e.type==='EMERGENCY_CLOSE_FAILED').length,0);assert.equal(x.placed.filter(o=>o.type==='MARKET').length,0);
});
test('a manual part as big as the fill: the scalp goes on with its own average, not the one of both',async()=>{
 for(const hedge of [true,false]){
  const x=live({hedge});await x.step();x.venue.amt+=100;x.venue.avg=.0472;await x.step();assert.equal(x.p.manualQty,100);
  x.fill(100);await x.step({mark:TP*.999,last:TP*.999});await x.step();assert.equal(x.p.avg,.048);assert.equal(x.L.size,900);for(const r of x.resting())assert.equal(Number(r.price),TP);
 }
});
