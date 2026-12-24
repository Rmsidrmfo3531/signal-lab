// 전량 지정가 익절 on the real account (Sung 2026-12-24 21:32, research/scalp_limit_exit.md): the whole position rests at the take-profit and is left there when the
// price comes; nothing is sold by market below it. A ladder planned before keeps its fifth and its runner.
import test from 'node:test';
import assert from 'node:assert/strict';
import {scalpGateExecConfig,gateLiveRunConfig,gateFullLimitTp} from '../gateio_scalp_adapter.mjs';
import {ScalpExecutor,scalpLiveExecConfig,scalpLiveConfigSummary,SCALP_LIVE_CONFIRM_TOKEN} from '../scalp_executor.mjs';
import {ladderTpPrice} from '../scalp_ladder.mjs';
import {scalpDetailsHTML} from '../public/live_control.js';
const ENV={SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN};
const long=ladderTpPrice({direction:'LONG',avg:.048,takerRate:.0006,tpNetPct:.8,reservePct:.0004,tickSize:'0.00001'}),short=ladderTpPrice({direction:'SHORT',avg:.048,takerRate:.0006,tpNetPct:.8,reservePct:.0004,tickSize:'0.00001'});

function live({full=true,direction='LONG',size=1000,hedge=true,config={}}={}){
 const T={t:1_700_000_000_000},venue={mark:.0478,last:.0478,amt:size,avg:.048},placed=[],cancelled=[],events=[],orders=new Map(),dir=direction==='LONG'?1:-1;
 const client={mode:'LIVE',
  async positions(){return venue.amt>0?[{symbol:'CLO-USDT',positionSide:hedge?direction:'BOTH',positionAmt:String(hedge?venue.amt:dir*venue.amt),avgPrice:String(venue.avg),markPrice:String(venue.mark)}]:[]},
  async openOrders(){return []},
  async placeOrder(o){placed.push(o);const id='o'+placed.length,m=o.type==='MARKET',r={orderId:id,clientOrderId:o.clientOrderId,symbol:o.symbol,status:m?'FILLED':'NEW',executedQty:m?String(o.quantity):'0',avgPrice:String(m?venue.last:o.price??0),sent:o};orders.set(id,r);if(o.clientOrderId)orders.set(o.clientOrderId,r);if(m)venue.amt-=Number(o.quantity);return {...r}},
  async getOrder(_,{orderId,clientOrderId}={}){const r=orders.get(orderId)??orders.get(clientOrderId);return r?{...r}:null},
  async cancelOrder(_,orderId,{clientOrderId}={}){cancelled.push(orderId??clientOrderId);const r=orders.get(orderId)??orders.get(clientOrderId);if(r?.status==='NEW')r.status='CANCELED';return {ok:true}},
 };
 const cfg={...scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_STOP_LOSS:'off'}),venue:'GATEIO',ownSizeStops:true,hardStopRoePct:0,ladderPartialTrail:true,ladderPartialPct:20,ladderTrailPct:.3,
  ladderRestingTp:true,ladderTpMarketFallback:true,ladderFullLimitTp:true,makerExit:true,makerExitWaitMs:10,...config};
 const ex=new ScalpExecutor({config:cfg,client,balance:async()=>({equity:5000,available:5000}),now:()=>T.t,log:()=>{},onEvent:e=>events.push(e)});
 ex.store.open.push({id:'p-clo',symbol:'CLOUSDT',venueSymbol:'CLO-USDT',direction,status:'OPEN',mode:'LIVE',management:'TRADER_LADDER',hedge,stopLossEnabled:false,leverage:10,entry:.048,avg:.048,filled:size,size,
  targets:[],parts:[size,0,0],tpHits:[],tpFills:[null,null,null],steps:[],tickSize:'0.00001',quantityStep:'1',minQty:1,minNotional:5,takerRate:.0006,openedAt:T.t-60_000,createdAt:T.t-60_000,stopIds:[],tpOrderIds:[],exitIds:[],
  ladder:{v:1,units:[4,2,4,6],plannedUnits:[4,2,4,6],filled:1,fills:[{step:1,qty:size,price:.048,at:T.t-60_000}],size,avg:.048,lastFill:.048,spacingPct:3.5,tpNetPct:.8,reservePct:.0004,maxHoldMin:360,fullStepMaxHoldMin:180,finalLineRoePct:75,state:'WATCH',next:{price:.048*(1-dir*.035)},...(full?{fullLimitTp:true}:{})}});
 const own=()=>ex.store.open[0]??ex.store.closed[0];
 const step=async(o={},ms=5000)=>{T.t+=ms;Object.assign(venue,o);if(o.last)ex.liveTicks.set('CLOUSDT',{mark:venue.mark,last:venue.last,at:T.t});await ex.reconcile()};
 const fill=(qty,all=false)=>{const r=orders.get(own().ladder.restingTp.orderId);r.executedQty=String(Number(r.executedQty)+qty);r.avgPrice=String(r.sent.price);if(all)r.status='FILLED';venue.amt-=qty};
 return {ex,get p(){return own()},T,venue,placed,cancelled,events,orders,step,fill};
}

test('on for the real account run only, off with one line, and the studies and paper books keep their baseline',()=>{
 const base=scalpGateExecConfig(ENV),run=gateLiveRunConfig(base,ENV);
 assert.equal(run.ladderFullLimitTp,true);assert.equal(base.ladderFullLimitTp,undefined);assert.equal(run.ladderPartialTrail,base.ladderPartialTrail,'an open ladder of before still finds its rule');
 for(const v of ['off','false','0','no'])assert.equal(gateLiveRunConfig(base,{...ENV,SCALP_GATE_FULL_LIMIT_TP:v}).ladderFullLimitTp,undefined);
 assert.equal(gateFullLimitTp({}),true);assert.equal(gateLiveRunConfig(scalpGateExecConfig({...ENV,SCALP_GATE_RESTING_TP:'off'}),ENV).ladderFullLimitTp,undefined,'without the resting order there is nothing to leave there');
 assert.equal(gateLiveRunConfig(base,{...ENV,SCALP_GATE_BEST_COMBO:'off'}).ladderFullLimitTp,undefined);
 const s=scalpLiveConfigSummary(run,ENV);assert.deepEqual([s.ladderFullLimitTp,s.ladderPartialTrail],[true,false]);
 const html=scalpDetailsHTML({configured:true,mode:'LIVE',settings:{management:'TRADER_LADDER',ladderSteps:[4,2,4,6],ladderTpNetPct:.8,ladderPartialTrail:false,ladderFullLimitTp:true}});assert.match(html,/전량 익절\(그 가격에 미리 걸어 둔 지정가\)/);
});
for(const [direction,hedge] of [['LONG',true],['SHORT',true],['LONG',false],['SHORT',false]])test(`${direction}${hedge?'':' one-way'}: all of it rests at the take-profit, stays there when the price comes, and its fill ends the trade`,async()=>{
 const d=direction==='LONG'?1:-1,x=live({direction,hedge}),tp=d>0?long:short;await x.step();
 assert.deepEqual(x.placed.map(o=>[o.type,o.timeInForce,o.quantity,Number(o.price),o.reduceOnly,o.positionSide]),[['LIMIT','PostOnly','1000',tp,...(hedge?[undefined,direction]:['true','BOTH'])]]);
 // The mark price first, then a trade at it, then trades just past it: the order is not touched and nothing is sold by market.
 for(const [mark,last] of [[tp,tp*(1-d*.001)],[tp*(1+d*.001),tp],[tp*(1+d*.002),tp*(1+d*.002)]])await x.step({mark,last});
 assert.equal(x.placed.length,1);assert.deepEqual(x.cancelled,[]);assert.equal(x.p.status,'OPEN');
 x.fill(1000,true);await x.step({mark:tp,last:tp});await x.step();
 const c=x.ex.store.closed[0];assert.equal(c.closeReason,'LADDER_TAKE_PROFIT');assert.equal(x.placed.filter(o=>o.type==='MARKET').length,0);assert.ok(c.exitFills.every(f=>f.kind==='MAKER'&&f.price===tp));assert.equal(x.p.ladder.runner,undefined);
});
test('filled bit by bit: the same order goes on, told by nobody as a reduction, and what is left goes with the rest',async()=>{
 const x=live();await x.step();x.fill(300);await x.step({mark:long,last:long});
 assert.equal(x.p.ladder.size,700);assert.equal(x.p.size,700);await x.step({mark:.0482,last:.0482});await x.step({mark:.0479,last:.0479});
 assert.equal(x.placed.length,1,'not replaced');assert.deepEqual(x.cancelled,[]);assert.equal(x.events.filter(e=>e.type==='PARTIAL_EXIT').length,0);assert.equal(x.p.ladder.state,'WATCH');
 x.fill(700,true);await x.step({mark:long,last:long});await x.step();assert.equal(x.ex.store.closed[0].closeReason,'LADDER_TAKE_PROFIT');
});
test('another average: the order moves to the new take-profit; a time limit takes it away and sells',async()=>{
 const x=live();await x.step();x.p.ladder.size=x.p.size=x.p.filled=x.venue.amt=1500;x.venue.avg=.0475;x.p.ladder.filled=2;x.p.ladder.lastFill=.0465;x.p.ladder.next={price:.0448};x.p.ladder.fills.push({step:2,qty:500,price:.0465,at:x.T.t});await x.step({mark:.0468,last:.0468});
 const l=x.placed.filter(o=>o.type==='LIMIT');assert.equal(l.length,2);assert.equal(x.cancelled.length,1);assert.equal(l[1].quantity,'1500');assert.ok(Number(l[1].price)<long);
 await x.step({mark:.0468,last:.0468},361*60000);assert.equal(x.cancelled.length>=2,true);assert.equal(x.p.exitReason,'LADDER_MAX_HOLD');
});
test('trades far past it for ten seconds and the order still open: sold the old way, its own quantity only',async()=>{
 const x=live({hedge:false});await x.step();const far=long*1.004;await x.step({mark:far,last:far},1000);await x.step({mark:far,last:far},5000);assert.equal(x.placed.length,1);
 await x.step({mark:long,last:long},1000);await x.step({mark:far,last:far},1000);await x.step({mark:far,last:far},9000);assert.equal(x.placed.length,1,'the ten seconds start again');
 await x.step({mark:far,last:far},2000);assert.ok(x.cancelled.length>=1);const m=x.placed.find(o=>o.type==='MARKET');assert.equal(m.quantity,'1000');assert.equal(m.reduceOnly,'true');assert.equal(m.closePosition,undefined);
});
test('a ladder planned before it keeps the fifth and the runner; the fast check waits for a trade at the price, not the mark price',async()=>{
 const o=live({full:false});await o.step();assert.equal(o.placed[0].quantity,'200');o.fill(200,true);await o.step({mark:long,last:long});assert.ok(o.p.ladder.runner);
 const x=live();await x.step();let n=0;x.ex.reconcile=async()=>{n++};x.T.t+=5000;
 assert.equal(x.ex.onLivePriceTick({symbol:'CLOUSDT',mark:long*1.001,last:long*.999,at:x.T.t}),false);assert.equal(x.ex.onLivePriceTick({symbol:'CLOUSDT',mark:long*.998,last:long,at:x.T.t}),true);assert.equal(n,1);
});
