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
 /** place: 'lost' (it rests, no answer), 'never' (no answer and it never arrived), 'refused', 'canceled' (would have crossed); cancel, get: how many calls in a row fail; stale: answers of
  * before; deaf: no answer to anything about the order with this client id. */
 const fault={place:null,cancel:0,get:0,stale:null,deaf:null};
 const find=({orderId,clientOrderId})=>orders.find(r=>orderId?r.orderId===String(orderId):r.clientOrderId===clientOrderId);
 const client={mode:'LIVE',
  async positions(){return venue.amt>0?[{symbol:'CLO-USDT',positionSide:hedge?direction:'BOTH',positionAmt:String(hedge?venue.amt:dir*venue.amt),avgPrice:String(venue.avg),markPrice:String(venue.mark)}]:[]},
  async openOrders(){return orders.filter(r=>r.status==='NEW').map(r=>({...r}))},
  async placeOrder(o){
   placed.push(o);const market=o.type==='MARKET',all=Number(o.quantity??venue.amt),r={orderId:'o'+placed.length,clientOrderId:o.clientOrderId,symbol:o.symbol,type:o.type,status:market?'FILLED':'NEW',executedQty:market?String(all):'0',avgPrice:String(market?venue.last:o.price??0),price:o.price,quantity:o.quantity};
   const f=o.type==='LIMIT'?fault.place:null;if(f)fault.place=null;
   if(f==='canceled')return {...r,status:'CANCELED'};if(f==='refused')throw Object.assign(Error('refused'),{code:'HTTP_400'});if(f==='never')throw lost();
   orders.push(r);if(market)venue.amt-=all;if(f==='lost')throw lost();return {...r};
  },
  async getOrder(_,q){if(fault.get>0){fault.get--;throw lost()}if([].concat(fault.deaf??[]).includes(q.clientOrderId))throw lost();const r=find(q);if(!r)throw absent();return fault.stale?.(r)??{...r}},
  async cancelOrder(_,orderId,o={}){if(fault.cancel>0){fault.cancel--;throw lost()}if([].concat(fault.deaf??[]).includes(o.clientOrderId))throw lost();const r=find({orderId,...o});if(!r)throw absent();if(r.status==='NEW')r.status=Number(r.executedQty)>0?'FILLED':'CANCELED';return {...r}}, // as gateio_scalp_adapter.mjs says it: over, with anything filled, is FILLED
 };
 const cfg={...scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_STOP_LOSS:'off'}),venue:'GATEIO',ownSizeStops:true,hardStopRoePct:0,ladderPartialTrail:true,ladderPartialPct:20,ladderTrailPct:.3,ladderRestingTp:true,ladderTpMarketFallback:true,makerExit:true,makerExitWaitMs:10};
 const ex=new ScalpExecutor({config:cfg,client,balance:async()=>({equity:5000,available:5000}),bookOf:async()=>({bid:venue.mark*.9999,ask:venue.mark*1.0001}),candles:async()=>[],now:()=>T.t,log:()=>{},onEvent:e=>events.push(e)});
 ex.armed=true;
 ex.store.open.push({id:'p-clo',symbol:'CLOUSDT',venueSymbol:'CLO-USDT',direction,status:'OPEN',mode:'LIVE',management:'TRADER_LADDER',hedge,stopLossEnabled:false,leverage:10,entry:.048,avg:.048,filled:size,size,
  targets:[],parts:[size,0,0],tpHits:[],tpFills:[null,null,null],steps:[],tickSize:'0.00001',quantityStep:'1',minQty:1,minNotional,takerRate:.0006,openedAt:T.t-60_000,createdAt:T.t-60_000,stopIds:[],tpOrderIds:[],exitIds:[],
  ladder:{v:1,units:[4,2,4,6],plannedUnits:[4,2,4,6],filled:1,fills:[{step:1,qty:size,price:.048,at:T.t-60_000}],size,avg:.048,lastFill:.048,spacingPct:3.5,unitMarginUSD:1.2,symbolCapUSD:19.2,capUSD:19.2,reserveMarginUSD:19.2,minQty:1,zones:{retryAt:Infinity,list:[]},whaleZones:{retryAt:Infinity,list:[]},tpNetPct:.8,reservePct:.0004,maxHoldMin:360,fullStepMaxHoldMin:180,finalLineRoePct:75,state:'WATCH',next:{price:.048*(1-dir*.035)}}});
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
 // What the order sells afterwards is counted in full.
 const r=x.resting()[0];x.fill(Number(r.quantity),r);await x.step({mark:TP,last:TP});assert.equal(x.L.size,x.venue.amt);assert.ok(x.L.runner);
 const y=live();await y.step();y.venue.amt=500;await y.step();assert.deepEqual([y.L.state,y.L.size],['STOPPED',500],'more than the order could sell: at once');
 const z=live();await z.step();z.venue.amt=900;z.fault.get=1;await z.step();assert.equal(z.L.state,'WATCH');z.orders.length=0;await z.step();assert.deepEqual([z.L.state,z.L.size],['STOPPED',900],'the order is not there at all');
});
test('small sales that leave the order as it is: its own go on, another\'s are never taken for its own later',async()=>{
 const x=live({size:1004});await x.step();x.fill(3);x.fault.get=1;await x.step();assert.equal(x.L.size,1001);for(let i=0;i<4;i++)await x.step();assert.deepEqual([x.L.state,x.L.size,x.limits().length],['WATCH',1001,1]);
 const y=live({size:1004});await y.step();y.venue.amt=1001;for(let i=0;i<4;i++)await y.step();assert.deepEqual([y.L.state,y.L.size,y.limits().map(r=>r.status)],['STOPPED',1001,['CANCELED','NEW']],'placed anew');
 y.venue.amt+=500;await y.step();y.fill(200);await y.step({mark:TP,last:TP});assert.equal(y.L.size,801);await y.step({mark:TP,last:TP});assert.deepEqual([y.L.size,y.venue.amt,y.p.manualQty],[801,1301,500]);
});
for(const hedge of [true,false])test(`answers of before the fill for longer than ten seconds (${hedge?'hedge':'one-way'}): still sold once`,async()=>{
 const x=live({hedge});await x.step();x.fill(100);x.fault.stale=r=>r.type==='LIMIT'?{...r,executedQty:'0',status:'NEW'}:null;for(let i=0;i<4;i++){await x.step({mark:TP*.999,last:TP*.999});assert.equal(x.L.size,900);assert.equal(x.limits().length,1)}
 x.fault.stale=null;for(let i=0;i<3;i++)await x.step({mark:TP*.999,last:TP*.999});assert.deepEqual([x.L.size,x.p.size,x.venue.amt,x.p.manualQty||0,manualEvents(x)],[900,900,900,0,0]);assert.ok(x.L.runner);assert.equal(x.resting().length,0);
});
/** An add of 500 at 0.0465 sent and filled, not yet booked. */
const adding=(x,o={})=>{x.L.pending={step:2,index:1,units:2,clientOrderId:'p-cloL2n1',maker:false,attemptedAt:x.T.t,preSize:x.L.size,preAvg:.048,requestedQty:500,reportedPrice:.0465,...o};x.venue.avg=(.048*1000+.0465*500)/1500;x.venue.amt+=500;
 x.orders.push({orderId:'a1',clientOrderId:'p-cloL2n1',symbol:'CLO-USDT',type:'ADD',status:'FILLED',executedQty:String(o.reportedQty??500),avgPrice:'0.0465',quantity:'500'})};
for(const hedge of [true,false])test(`the take-profit sells while an add is under way (${hedge?'hedge':'one-way'}): both are booked in full, once`,async()=>{
 const x=live({hedge});await x.step();adding(x);x.fill(200);for(let i=0;i<4;i++)await x.step({mark:TP*.999,last:TP*.999});
 assert.deepEqual([x.L.fills[1].qty,x.L.size,x.p.size,x.venue.amt,x.p.manualQty||0,manualEvents(x)],[500,1300,1300,1300,0,0]);assert.ok(x.L.runner);
 // It sells while the add is being settled: neither is counted for the other.
 const y=live({hedge});await y.step();adding(y);const pos0=y.ex.client.positions;let n=0;y.ex.client.positions=async()=>{const r=await pos0();if(++n===2)y.fill(200);return r};await y.step({mark:TP*.999,last:TP*.999});
 for(let i=0;i<3;i++)await y.step({mark:TP*.999,last:TP*.999});assert.deepEqual([y.L.fills[1].qty,y.L.size,y.venue.amt,manualEvents(y)],[500,1300,1300,0]);
 // Three of its 200 were booked before.
 const z=live({hedge,size:1004});await z.step();z.fill(3);await z.step();assert.equal(z.L.restingTp.bookedQty,3);adding(z);z.fill(197);for(let i=0;i<3;i++)await z.step({mark:TP*.999,last:TP*.999});
 assert.deepEqual([z.L.fills[1].qty,z.L.size,z.venue.amt,manualEvents(z),z.p.manualSeen],[500,1304,1304,0,undefined]);
});
test('an add is booked by its own order\'s answer, whatever the take-profit says or does not say',async()=>{
 const x=live();await x.step();x.fault.deaf=x.resting()[0].clientOrderId;adding(x);await x.step({mark:.0466,last:.0466});assert.deepEqual([x.L.pending,x.L.size,x.L.fills[1].qty],[undefined,1500,500]);
 const y=live();await y.step();adding(y);y.orders.splice(0,1);await y.step({mark:.0466,last:.0466});assert.deepEqual([y.L.pending,y.L.size],[undefined,1500]);
});
test('a manual position opened in the very moment of an add stays manual',async()=>{
 for(const [reportedQty,own] of [[undefined,1500],[300,1300]]){
  const x=live();await x.step();adding(x,{reportedQty});if(reportedQty)x.venue.amt-=200;x.venue.amt+=2000;x.venue.avg=.0467;await x.step({mark:.0466,last:.0466});await x.step({mark:.0466,last:.0466});
  assert.deepEqual([x.L.size,x.p.size,x.p.manualQty,x.L.fills[1].qty,x.L.fills[1].price],[own,own,2000,own-1000,.0465]);assert.ok(Math.abs(x.L.avg-(.048*1000+.0465*(own-1000))/own)<1e-9);
 }
});
test('whose sale it was is not known: no add on that position until it is',async()=>{
 const low={mark:.0462,last:.0462},adds=y=>y.placed.filter(o=>o.side==='BUY').length;
 const x=live();await x.step();x.venue.amt=900;for(let i=0;i<5;i++)await x.step(low);assert.equal(x.L.state,'STOPPED');assert.equal(adds(x),0);
 const y=live();await y.step();for(let i=0;i<2;i++)await y.step(low);assert.equal(adds(y)>0,true,'the same fall with nothing sold: the add is sent');
});
for(const hedge of [true,false])test(`sent and never answered for (${hedge?'hedge':'one-way'}): asked for, not sent twice, and a manual position beside it stays`,async()=>{
 const x=live({hedge});x.fault.place='lost';await x.step();assert.equal(x.L.restingTp.orderId,null);await x.step();await x.step();
 assert.equal(x.limits().length,1);assert.equal(x.L.restingTp.orderId,x.limits()[0].orderId);x.venue.amt+=1000;await x.step();assert.equal(x.p.manualQty,1000);
 x.fill(200);await x.step({mark:TP,last:TP});assert.ok(x.L.runner);assert.equal(x.L.size,800);assert.equal(x.venue.amt,1800);
});
test('sent and never arrived: sent again after fifteen seconds, not before; refused: at the next check',async()=>{
 const x=live();x.fault.place='never';await x.step();await x.step();await x.step();assert.equal(x.placed.length,1);await x.step();await x.step();assert.equal(x.placed.length,2);assert.equal(x.resting().length,1);
 const y=live();y.fault.place='refused';await y.step();assert.equal(y.L.restingTp,undefined);await y.step();assert.equal(y.resting().length,1);
 const z=live();z.fault.place='canceled';await z.step();assert.equal(z.L.restingTp,undefined);await z.step();assert.equal(z.resting().length,1);
});
test('a new average and the old order not taken back: no second one beside it, the new one when it is gone',async()=>{
 const x=live();await x.step();const add=()=>{x.L.size=x.p.size=x.p.filled=x.venue.amt=1500;x.venue.avg=.0475;x.L.filled=2;x.L.lastFill=.0465;x.L.next={price:.0448};x.L.fills.push({step:2,qty:500,price:.0465,at:x.T.t})};
 add();x.fault.cancel=2;await x.step({mark:.0468,last:.0468});assert.equal(x.resting().length,1);await x.step();assert.equal(x.resting().length,1);await x.step();
 assert.deepEqual(x.resting().map(r=>[r.quantity,Number(r.price)]),[['300',tpOf(.0475)]]);assert.equal(x.limits().length,2);
});
test('sold a part on its way out: the new one is for what is left',async()=>{
 const x=live({minNotional:15});await x.step();const old=x.resting()[0];assert.equal(old.quantity,'1000','a fifth would be too small: all of it');x.L.size=x.p.size=x.p.filled=x.venue.amt=1500;x.venue.avg=.0475;x.L.filled=2;x.L.lastFill=.0465;x.L.next={price:.0448};x.L.fills.push({step:2,qty:500,price:.0465,at:x.T.t});
 const cancel=x.ex.client.cancelOrder;x.ex.client.cancelOrder=async(...a)=>{if(old.status==='NEW')x.fill(100,old);x.ex.client.cancelOrder=cancel;return cancel(...a)};await x.step({mark:.0468,last:.0468});
 await x.step();assert.equal(x.L.size,1400);assert.deepEqual(x.limits().map(r=>r.quantity),['1000','1400']);assert.equal(x.L.runner,undefined);
});
test('the time is up and the order cannot be taken back: the trade is closed and the order kept until it is gone',async()=>{
 const x=live();await x.step();x.venue.amt+=500;await x.step();assert.equal(x.p.manualQty,500);const tp=x.resting()[0];x.fault.cancel=2;
 await x.step({mark:.0476,last:.0476},361*60000);for(let i=0;i<3;i++)await x.step();
 assert.equal(x.ex.store.closed.length,1);assert.equal(x.ex.store.closed[0].closeReason,'LADDER_MAX_HOLD');assert.equal(x.venue.amt,500,'the manual part stays');assert.equal(tp.status,'CANCELED');assert.equal(x.ex.store.pendingCancels.length,0);
});
test('the time is up and the order does not answer: a minute, then closed all the same',async()=>{
 const x=live();await x.step();x.fault.cancel=99;await x.step({mark:.0476,last:.0476},21_535_000);assert.equal(x.placed.length,1);for(let i=0;i<20&&!x.placed.some(o=>o.type==='MARKET');i++)await x.step({mark:.0476,last:.0476});
 const due=x.p.openedAt+360*60000;assert.ok(x.T.t>=due+60000&&x.T.t<=due+70000,String(x.T.t-due));await x.step();assert.equal(x.ex.store.closed[0].closeReason,'LADDER_MAX_HOLD');assert.equal(x.venue.amt,0);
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
test('the last line as all of it is sold: closed as a take-profit',async()=>{
 const x=live({size:1});await x.step();const tp=x.resting()[0],cancel=x.ex.client.cancelOrder;x.ex.client.cancelOrder=async(...a)=>{if(tp.status==='NEW')x.fill(1,tp);x.ex.client.cancelOrder=cancel;return cancel(...a)};
 await x.step({mark:.0440,last:.0440});await x.step();assert.equal(x.ex.store.closed[0].closeReason,'LADDER_TAKE_PROFIT');assert.equal(x.events.filter(e=>e.type==='EMERGENCY_CLOSE_FAILED').length,0);assert.equal(x.placed.filter(o=>o.type==='MARKET').length,0);
});
test('the price is past it and the order cannot be taken back: nothing is sent on top of it',async()=>{
 const x=live();await x.step();x.fault.cancel=2;await x.step({mark:TP*1.002,last:TP*1.002});await x.step({mark:TP*1.002,last:TP*1.002});assert.equal(x.placed.length,1);
 x.fill(200);await x.step({mark:TP*1.002,last:TP*1.002});assert.ok(x.L.runner);assert.equal(x.L.size,800);
});
test('never answered for, known again as the trade ends: taken back at once',async()=>{
 const x=live();x.fault.place='lost';await x.step();const tp=x.limits()[0];x.fault.deaf=tp.clientOrderId;const place=x.ex.client.placeOrder;x.ex.client.placeOrder=o=>{if(o.type==='MARKET')x.fault.deaf=null;return place(o)};
 await x.step({mark:.0476,last:.0476},361*60000);await x.step({},1000);assert.equal(x.ex.store.closed.length,1);assert.equal(tp.status,'CANCELED');assert.equal(x.ex.store.pendingCancels.length,0);
});
test('취소 대기 never takes back the take-profit of an open position',async()=>{
 const x=live();await x.step();const tp=x.resting()[0];x.ex.store.pendingCancels.push({id:tp.orderId,venueSymbol:'CLO-USDT',kind:'TP',at:x.T.t});await x.step({},60000);assert.equal(tp.status,'NEW');assert.equal(x.ex.store.pendingCancels.length,0);
});
test('a manual position came and went: an add is averaged with the scalp\'s own price',async()=>{
 const x=live();await x.step();x.venue.amt+=1000;x.venue.avg=.0470;await x.step();x.venue.amt-=1000;await x.step();assert.equal(x.p.avg,.048);assert.equal(x.L.size,1000);
 // The add of the second step: 500 at 0.0463; the exchange's average is of what both had paid.
 const place=x.ex.client.placeOrder;x.ex.client.placeOrder=async o=>{if(o.side!=='BUY')return place(o);x.placed.push(o);const q=Number(o.quantity);x.venue.avg=(x.venue.avg*x.venue.amt+.0463*q)/(x.venue.amt+q);x.venue.amt+=q;const r={orderId:'a'+x.placed.length,clientOrderId:o.clientOrderId,symbol:o.symbol,type:'ADD',status:'FILLED',executedQty:String(q),avgPrice:'0.0463',price:o.price,quantity:o.quantity};x.orders.push(r);return {...r}};
 const low={mark:.0462,last:.0462};for(let i=0;i<3&&x.L.filled<2;i++)await x.step(low);assert.equal(x.L.filled,2);const q=x.L.size-1000,own=(.048*1000+.0463*q)/x.L.size;assert.ok(q>0);assert.ok(Math.abs(x.p.avg-own)<1e-9,`${x.p.avg} ${own}`);assert.ok(Math.abs(x.L.avg-own)<1e-9);
 await x.step(low);assert.ok(Math.abs(x.p.avg-own)<1e-9);
});
test('a manual part as big as the fill: the scalp goes on with its own average, not the one of both',async()=>{
 for(const hedge of [true,false]){
  const x=live({hedge});await x.step();x.venue.amt+=100;x.venue.avg=.0472;await x.step();assert.equal(x.p.manualQty,100);
  x.fill(100);await x.step({mark:TP*.999,last:TP*.999});await x.step();assert.equal(x.p.avg,.048);assert.equal(x.L.size,900);for(const r of x.resting())assert.equal(Number(r.price),TP);
 }
});

// ---- audit 2026-12-25 ----------------------------------------------------------------------------------------------
/** The market closes one after another: a number fills that many, 'lost' fills and is not answered for, 'never' does not arrive, a code is a refusal; after the last one all fills. then: called with each. */
const closing=(x,plan,then=()=>{})=>{
 const place=x.ex.client.placeOrder,sent=[];x.ex.client.placeOrder=async o=>{
  if(o.type!=='MARKET'||o.side==='BUY')return place(o);
  const what=plan[sent.length];sent.push({at:x.T.t,qty:o.quantity??'all',id:o.clientOrderId});then(sent.length);
  if(what==='never')throw lost();if(typeof what==='string'&&what!=='lost')throw Object.assign(Error('TOO_MANY_REQUESTS'),{code:what});
  const all=Number(o.quantity??x.venue.amt),n=Math.min(x.venue.amt,typeof what==='number'?what:all);x.placed.push(o);x.venue.amt-=n;
  const r={orderId:'m'+sent.length,clientOrderId:o.clientOrderId,symbol:o.symbol,type:'MARKET',status:n<all?'CANCELED':'FILLED',executedQty:String(n),avgPrice:String(x.venue.last),quantity:o.quantity};x.orders.push(r);if(what==='lost')throw lost();return {...r};
 };return sent;
};
const LOW={mark:.0476,last:.0476},DEEP={mark:.0440,last:.0440},UP=361*60000;
test('three of its two hundred sold, then an add: the trade goes on with the add; no runner that would sell everything below the entry',async()=>{
 const x=live({size:1004});await x.step();x.fill(3);await x.step();assert.equal(x.L.size,1001);
 const place=x.ex.client.placeOrder;x.ex.client.placeOrder=async o=>{if(o.side!=='BUY')return place(o);x.placed.push(o);const q=Number(o.quantity);x.venue.avg=(x.venue.avg*x.venue.amt+.0463*q)/(x.venue.amt+q);x.venue.amt+=q;const r={orderId:'a'+x.placed.length,clientOrderId:o.clientOrderId,symbol:o.symbol,type:'ADD',status:'FILLED',executedQty:String(q),avgPrice:'0.0463',price:o.price,quantity:o.quantity};x.orders.push(r);return {...r}};
 const low={mark:.0462,last:.0462};for(let i=0;i<8;i++)await x.step(low);
 assert.equal(x.L.filled,2);assert.equal(x.ex.store.closed.length,0);assert.equal(x.L.runner,undefined);assert.equal(x.L.state,'WATCH');assert.equal(x.placed.filter(o=>o.type==='MARKET'&&o.side==='SELL').length,0);
 // The new one: a fifth of what is there now, for the new average; it starts the runner when it sells.
 const size=x.L.size,r=x.resting();assert.equal(size,x.venue.amt);assert.deepEqual(r.map(o=>[Number(o.quantity),Number(o.price)]),[[Math.floor(size*.2),tpOf(x.p.avg)]]);
 const tp=Number(r[0].price);x.fill(Number(r[0].quantity));await x.step({mark:tp,last:tp});assert.ok(x.L.runner);assert.equal(x.L.size,x.venue.amt);
 // Sold in part with the price still there: the runner, as before.
 const y=live();await y.step();y.fill(100);await y.step({mark:TP*.999,last:TP*.999});await y.step();assert.ok(y.L.runner);
});
test('408 is no answer, never a refusal: nothing is sent a second time on top of it',async()=>{
 const slow=()=>Object.assign(Error('REQUEST_TIMEOUT'),{code:'HTTP_408'});
 // The order that rests: placed all the same.
 {const x=live(),place=x.ex.client.placeOrder;let n=0;x.ex.client.placeOrder=async o=>{const r=await place(o);if(!n++)throw slow();return r};for(let i=0;i<5;i++)await x.step();assert.equal(x.limits().length,1);assert.equal(x.L.restingTp.orderId,x.limits()[0].orderId)}
 // The take-profit at the price: the PostOnly one, and the market order after it.
 for(const type of ['LIMIT','MARKET']){
  const x=live();x.ex.config.ladderRestingTp=false;const place=x.ex.client.placeOrder;let n=0;x.ex.client.placeOrder=async o=>{const r=await place(o);if(o.type===type&&!n++)throw slow();return r};
  for(let i=0;i<6;i++)await x.step({mark:TP*1.002,last:TP*1.002});assert.equal(x.placed.filter(o=>o.type==='MARKET').length,1,type);assert.equal(x.venue.amt,800,type);assert.equal(x.L.size,800);assert.ok(x.L.runner);
 }
 // An add.
 {const x=live({minNotional:0});await x.step();const place=x.ex.client.placeOrder;let adds=0;x.ex.client.placeOrder=async o=>{if(o.side!=='BUY')return place(o);adds++;const q=Number(o.quantity);x.venue.avg=(x.venue.avg*x.venue.amt+.0463*q)/(x.venue.amt+q);x.venue.amt+=q;x.orders.push({orderId:'a'+adds,clientOrderId:o.clientOrderId,symbol:o.symbol,type:'ADD',status:'FILLED',executedQty:String(q),avgPrice:'0.0463',quantity:o.quantity});throw slow()};
  for(let i=0;i<30;i++)await x.step({mark:.0462,last:.0462});assert.equal(adds,1);assert.equal(x.L.filled,2);assert.equal(x.L.size,x.venue.amt)}
});
for(const hedge of [true,false])test(`the take-profit sells while an add is settled and does not answer for minutes (${hedge?'hedge':'one-way'}): what the add bought is known, nothing is left over as manual`,async()=>{
 for(const known of [true,false]){
  const x=live({hedge});await x.step();const tp=x.resting()[0];adding(x,known?{reportedQty:500}:{});x.fault.deaf=known?tp.clientOrderId:[tp.clientOrderId,'p-cloL2n1'];x.fill(200,tp);
  for(let i=0;i<16;i++)await x.step({mark:TP*.999,last:TP*.999});
  // Without the add's own answer either: not guessed from what is there, waited for (ten minutes at most).
  assert.equal(Boolean(x.L.pending),!known);if(known)assert.deepEqual([x.L.fills[1].qty,x.L.size],[500,1300]);
  x.fault.deaf=null;for(let i=0;i<4;i++)await x.step({mark:TP*.999,last:TP*.999});
  assert.deepEqual([x.L.pending,x.L.fills[1].qty,x.L.size,x.p.size,x.venue.amt,x.p.manualQty||0,manualEvents(x)],[undefined,500,1300,1300,1300,0,0]);assert.ok(x.L.runner);
 }
});
test('an add whose orders cannot be read is asked for as long as that takes: told once, no other add on top of it, then booked by its own answer',async()=>{
 const y=live();await y.step();adding(y,{maker:true});y.fault.deaf=['p-cloL2n1','p-cloL2n1p','p-cloL2n1m'];for(let i=0;i<300;i++)await y.step(LOW);assert.ok(y.L.pending);assert.deepEqual([y.L.size,y.p.manualQty||0,manualEvents(y),y.orders.filter(o=>o.type==='ADD').length],[1000,0,0,1]);
 assert.equal(y.events.filter(e=>e.type==='SCALE_IN_PENDING').length,1);y.fault.deaf=null;await y.step(LOW);await y.step(LOW);assert.deepEqual([y.L.pending,y.L.size,y.p.size,y.p.manualQty||0,manualEvents(y),y.L.filled],[undefined,1500,1500,0,0,2]);
});
for(const hedge of [true,false])for(const manual of [0,500])test(`the time is up, the order cannot be taken back and sells while the close goes through in parts (${hedge?'hedge':'one-way'}, ${manual} by hand): closed to the last one, no more`,async()=>{
 for(const silent of [true,false]){
  const x=live({hedge});await x.step();const tp=x.resting()[0];if(manual){x.venue.amt+=manual;await x.step();assert.equal(x.p.manualQty,manual)}
  x.fault.cancel=999;if(silent)x.fault.deaf=tp.clientOrderId;const sent=closing(x,[600,200],n=>{if(n<=2&&!manual)x.fill(n===1?50:20,tp)});
  await x.step(LOW,UP);for(let i=0;i<24;i++)await x.step(LOW);
  // Beside a part by hand nothing is sent while that order may still rest: the two together would sell that part.
  if(manual){assert.equal(sent.length,0);assert.equal(x.p.marketExit.lastReason,'OWN_ORDER_STANDS');x.fill(70,tp);for(let i=0;i<4;i++)await x.step(LOW);assert.deepEqual([sent.length,x.venue.amt],[0,1430]);x.fault.deaf=null;x.fault.cancel=0;for(let i=0;i<24;i++)await x.step(LOW);assert.equal(sent.length,3)}
  assert.equal(x.venue.amt,manual,`${silent}: only what is by hand is left`);assert.equal(x.ex.store.open.length,0);const c=x.ex.store.closed[0];assert.equal(c.closeReason,'LADDER_MAX_HOLD');
  x.fault.deaf=null;x.fault.cancel=0;for(let i=0;i<4;i++)await x.step(LOW,60000);assert.notEqual(tp.status,'NEW');assert.equal(x.venue.amt,manual);assert.equal(x.ex.store.pendingCancels.length,0);
 }
});
test('the last line and the close is turned away: sent again until it goes through, whole, and only its own part of the position',async()=>{
 for(const code of ['HTTP_429','HTTP_400','HTTP_403'])for(const manual of [0,700]){
  const x=live();await x.step();if(manual){x.venue.amt+=manual;await x.step()}
  const sent=closing(x,[code,code,code]);for(let i=0;i<30;i++)await x.step(DEEP,1000);
  assert.equal(x.venue.amt,manual,code);assert.equal(sent.length,4);assert.deepEqual(sent.slice(1).map((s,i)=>s.at-sent[i].at),[3000,6000,12000]);assert.equal(new Set(sent.map(s=>s.id)).size,4);if(manual)assert.ok(sent.every(s=>s.qty==='1000'));
  assert.equal(x.ex.store.closed[0].closeReason,'EMERGENCY_ROE_STOP');assert.equal(x.events.filter(e=>e.type==='EMERGENCY_CLOSE_FAILED').length,1,'told once');
 }
});
test('the close got no answer: looked up first; it never arrived: again after half a minute, two minutes beside a part by hand; it went through: never again',async()=>{
 for(const [manual,wait] of [[0,30_000],[700,120_000]]){
  const x=live();await x.step();if(manual){x.venue.amt+=manual;await x.step()}
  const sent=closing(x,['never','never']);for(let i=0;i<400;i++)await x.step(DEEP,1000);
  assert.equal(x.venue.amt,manual);assert.equal(sent.length,3);const gaps=sent.slice(1).map((s,i)=>s.at-sent[i].at);assert.ok(gaps.every(g=>g>=wait&&g<=wait+3000),String(gaps));
 }
 // Filled, the answer lost: found by its id, sent once.
 const y=live();await y.step();const once=closing(y,['lost']);for(let i=0;i<90;i++)await y.step(DEEP,1000);assert.equal(once.length,1);assert.equal(y.venue.amt,0);assert.equal(y.ex.store.closed[0].closeReason,'EMERGENCY_ROE_STOP');
});
test('a position opened by hand while the close is unanswered for is left alone, whatever its size',async()=>{
 for(const size of [1000,400,3000])for(const seen of [true,false]){
  // It went through, Gate knows nothing of it and says so for good; then somebody opens one there. seen: a read in between showed nothing.
  const x=live();await x.step();const sent=closing(x,['lost']);await x.step(DEEP,1000);assert.equal(sent.length,1);assert.equal(x.venue.amt,0);x.orders.length=0;
  if(seen)await x.step(DEEP,1000);x.venue.amt=size;x.venue.avg=.0441;for(let i=0;i<700;i++)await x.step({mark:.0445,last:.0445},1000);
  if(seen||size!==1000){assert.equal(sent.length,1,`${size} ${seen}`);assert.equal(x.venue.amt,size)}
 }
});
test('an order at the old average that could not be taken back and sells in full there: the runner, as for any other',async()=>{
 const x=live();await x.step();const old=x.resting()[0];x.L.size=x.p.size=x.p.filled=x.venue.amt=1500;x.venue.avg=.0475;x.L.filled=2;x.L.lastFill=.0465;x.L.next={price:.0448};x.L.fills.push({step:2,qty:500,price:.0465,at:x.T.t});
 x.fault.cancel=99;await x.step({mark:.0468,last:.0468});assert.equal(x.L.restingTp.moved,true);assert.equal(x.limits().length,1);x.fill(200,old);await x.step({mark:TP,last:TP});assert.ok(x.L.runner);assert.deepEqual([x.L.size,x.venue.amt],[1300,1300]);
});
