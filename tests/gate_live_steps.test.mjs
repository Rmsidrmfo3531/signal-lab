// 추매 단계 1·2·4·8·16 on the real account (research/scalp_fill_orders.md): only the executor that places the orders, and a whole ladder from the first entry to its ends.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {ScalpExecutor,SCALP_LIVE_CONFIRM_TOKEN} from '../scalp_executor.mjs';
import {scalpGateExecConfig,gateLiveRunConfig,gateLiveSteps,GATE_LIVE_STEPS} from '../gateio_scalp_adapter.mjs';
import {planLadder,ladderSpacing} from '../scalp_ladder.mjs';
const ENV={SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN},RUN=gateLiveRunConfig(scalpGateExecConfig(ENV),{}),STEPS=[1,2,4,8,16];

test('only the steps change, and only for the real executor; one line in .env goes back',()=>{
 const run=gateLiveSteps(RUN,{});assert.deepEqual([...GATE_LIVE_STEPS],STEPS);assert.deepEqual(run.ladderSteps,STEPS);assert.deepEqual({...run,ladderSteps:RUN.ladderSteps},RUN);assert.deepEqual(RUN.ladderSteps,[4,2,4,6],'the comparisons keep theirs');
 assert.deepEqual(gateLiveSteps(RUN,{SCALP_GATE_LADDER_STEPS:'4,2,4,6'}).ladderSteps,[4,2,4,6]);assert.deepEqual(gateLiveSteps(RUN,{SCALP_GATE_LADDER_STEPS:'nothing'}).ladderSteps,STEPS);
 const off=scalpGateExecConfig({}),stable=gateLiveRunConfig(scalpGateExecConfig(ENV),{SCALP_GATE_BEST_COMBO:'off'});assert.equal(gateLiveSteps(off,{}),off);assert.equal(gateLiveSteps(stable,{}),stable);
 const s=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');assert.equal(s.split('gateLiveSteps(').length-1,1);assert.match(s,/scalpGateExec=new ScalpExecutor\(\{config:pilotConfig\(gateLiveSteps\(gateLiveRunConfig\(SCALP_GATE_EXEC\)\),process\.env\)/);
});
test('the same money in all, a thirty-first of it first, and the last add comes before the stop',()=>{
 const o={symbolCapUSD:1170,maxCapUSD:1462,leverage:10,price:.05,quantityStep:10,minQty:10},a=planLadder({...o,steps:STEPS}),b=planLadder({...o,steps:[4,2,4,6]});
 assert.ok(Math.abs(a.totalMarginUSD-b.totalMarginUSD)<1e-3);assert.ok(Math.abs(a.firstMarginUSD-1170/31)<1e-3);assert.deepEqual(a.units,STEPS);assert.equal(a.raised,false);
 // At the widest spacing the average is this far from each next add; −75 % of the margin before the last one, −60 % after it.
 for(const leverage of [5,7,10,20]){
  const sp=ladderSpacing({atrPct:99,leverage,finalLineRoePct:75,minPct:3,atrMult:1.1}).spacingPct;let q=0,cost=0,last=1;
  STEPS.forEach((u,i)=>{const px=i?last*(1-sp/100):1;if(i)assert.ok((1-px/(cost/q))*leverage*100<75,`${leverage}x step ${i+1}`);q+=u/px;cost+=u;last=px});
  assert.ok((1-last/(cost/q))*leverage*100<60,'the full ladder begins above its stop');
 }
});

/** A long of one thirty-first at 0.05 on a two-way account; market and IOC orders are filled at the last price, PostOnly ones for an add never. */
function live(){
 const T={t:1_700_000_000_000},v={mark:.05,last:.05,amt:100,avg:.05},events=[],orders=[],adds=[];let candle=null;
 const find=(id,c)=>orders.find(r=>id?r.orderId===String(id):r.clientOrderId===c),gone=()=>Object.assign(Error('ORDER_NOT_FOUND'),{code:'HTTP_404'});
 const client={mode:'LIVE',positionMode:async()=>({dualSidePosition:true}),leverage:async()=>({}),
  positions:async()=>v.amt>0?[{symbol:'CLO-USDT',positionSide:'LONG',positionAmt:String(v.amt),avgPrice:String(v.avg),markPrice:String(v.mark)}]:[],
  openOrders:async()=>orders.filter(r=>r.status==='NEW').map(r=>({...r})),
  placeOrder:async(o,{beforeSend}={})=>{
   const why=beforeSend?.();if(why)throw Object.assign(Error(why),{code:'ENTRY_NOT_SENT',reason:why});
   const buy=o.side==='BUY',rest=o.timeInForce==='PostOnly',q=Number(o.quantity??v.amt),r={orderId:'o'+(orders.length+1),clientOrderId:o.clientOrderId,symbol:o.symbol,type:o.type,side:o.side,price:o.price,quantity:String(q),status:rest?buy?'CANCELED':'NEW':/STOP/.test(o.type)?'NEW':'FILLED',executedQty:'0',avgPrice:'0'};
   orders.push(r);if(r.status==='FILLED'){r.executedQty=String(q);r.avgPrice=String(v.last);if(buy){v.avg=(v.avg*v.amt+v.last*q)/(v.amt+q);v.amt+=q;adds.push(q)}else v.amt=Math.max(0,v.amt-q)}return {...r};
  },
  getOrder:async(_,q)=>{const r=find(q.orderId,q.clientOrderId);if(!r)throw gone();return {...r}},cancelOrder:async(_,id,q={})=>{const r=find(id,q.clientOrderId);if(!r)throw gone();if(r.status==='NEW')r.status='CANCELED';return {...r}},
 };
 const cfg={...gateLiveSteps(RUN,{}),hardStopRoePct:0,whaleCvd:false,catalystGuard:false,makerWaitMs:1,ladderMakerWaitMs:1,makerExitWaitMs:1,makerPollMs:1};
 const ex=new ScalpExecutor({config:cfg,client,balance:async()=>({equity:5000,available:5000}),bookOf:async()=>({bid:v.last*.9999,ask:v.last*1.0001}),candles:async()=>candle?[candle]:[],now:()=>T.t,log:()=>{},onEvent:e=>events.push(e)});ex.armed=true;
 const unit=.5;ex.store.open.push({id:'p-clo',symbol:'CLOUSDT',venueSymbol:'CLO-USDT',direction:'LONG',status:'OPEN',mode:'LIVE',management:'TRADER_LADDER',hedge:true,stopLossEnabled:false,leverage:10,entry:.05,avg:.05,filled:100,size:100,targets:[],parts:[100,0,0],
  tpHits:[],tpFills:[null,null,null],steps:[],tickSize:'0.00001',quantityStep:'1',minQty:1,minNotional:0,takerRate:.0006,openedAt:T.t,createdAt:T.t,stopIds:[],tpOrderIds:[],exitIds:[],
  ladder:{v:1,units:[...cfg.ladderSteps],plannedUnits:[...cfg.ladderSteps],filled:1,fills:[{step:1,qty:100,price:.05,at:T.t}],size:100,avg:.05,lastFill:.05,spacingPct:3,unitMarginUSD:unit,symbolCapUSD:unit*31,capUSD:unit*31,reserveMarginUSD:unit*31,minQty:1,
   zones:{retryAt:Infinity,list:[]},tpNetPct:.8,reservePct:.0004,maxHoldMin:360,fullStepMaxHoldMin:180,finalLineRoePct:75,fullStepFinalLineRoePct:60,state:'WATCH'}});
 const x={ex,v,T,adds,events,orders,get p(){return ex.store.open[0]??ex.store.closed[0]},get L(){return x.p.ladder},set candle(c){candle=c},
  async step(px=v.last,ms=5000){T.t+=ms;v.mark=v.last=px;ex.liveTicks.set('CLOUSDT',{mark:px,last:px,at:T.t});await ex.reconcile()},async down(){await x.step(+(x.L.lastFill*.9695).toFixed(6))}};
 return x;
}
test('four adds, each twice the money of the one before, the third step on waiting out a falling candle',async()=>{
 const x=live();await x.step();await x.down();assert.equal(x.L.filled,2);
 x.candle=[0,.05,.05,.0467,.0468];await x.down();assert.equal(x.L.filled,2,'held back');assert.equal(x.L.lastReason,'LADDER_ADD_DELAYED');x.candle=null;await x.step(x.v.last,10_000);
 await x.down();await x.down();assert.equal(x.L.filled,5);assert.equal(x.L.state,'COMPLETE');const money=x.L.fills.map(f=>f.qty*f.price/10/.5);STEPS.forEach((u,i)=>assert.ok(Math.abs(money[i]-u)<.02*u,`${i+1}: ${money[i]}`));
 await x.down();assert.equal(x.adds.length,4,'no sixth');
});
test('all five steps in: a fifth rests at the average, and it ends at −60 % or after three hours',async()=>{
 const full=async()=>{const x=live();await x.step();for(let i=0;i<4;i++)await x.down();assert.equal(x.L.filled,5);await x.step();return x};
 const a=await full(),tp=a.orders.filter(o=>o.status==='NEW'&&o.side==='SELL');assert.equal(tp.length,1);assert.equal(Number(tp[0].quantity),Math.floor(a.v.amt*.2));assert.ok(Number(tp[0].price)>a.v.avg*1.008);
 await a.step(a.v.avg*.9405);assert.equal(a.p.status,'OPEN');await a.step(a.v.avg*.9395);await a.step();assert.equal(a.ex.store.closed[0]?.closeReason,'LADDER_FINAL_LINE');assert.equal(a.v.amt,0);
 const b=await full();await b.step(b.v.last,179*60000);assert.equal(b.p.status,'OPEN');await b.step(b.v.last,60_000);await b.step();assert.equal(b.ex.store.closed[0]?.closeReason,'LADDER_MAX_HOLD');assert.equal(b.v.amt,0);
});
