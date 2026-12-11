// 취소 대기 (review 2026-12-01): a closed scalp position's stop (closePosition) / take-profit (reduce-only) whose cancel
// failed used to be forgotten, and the order could later close the next position on the same coin. Now its ids are kept
// on file until an open-orders read of the coin no longer lists them (still listed -> cancelled again; read failed -> kept),
// and no new scalp position opens on that coin meanwhile. Only the recorded ids are ever cancelled.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ScalpExecutor,scalpExecConfig,scalpLiveExecConfig,SCALP_LIVE_CONFIRM_TOKEN} from '../scalp_executor.mjs';
import {scalpEventText,scalpReasonKo} from '../scalp_telegram.mjs';
import {reasonInfo} from '../public/scalp_reasons.js';

const I=300000,BUCKET=Math.floor(Date.parse('2026-12-01T03:00:00Z')/I),T0=BUCKET*I+125000;
const PX=96.5;
const SOL={symbol:'SOLUSDT',venueSymbol:'SOL-USDT',tickSize:'0.01',quantityStep:'0.01',minQuantityBase:'0.01',minNotionalUSDT:2,tradable:true};
const BTC={symbol:'BTCUSDT',venueSymbol:'BTC-USDT',tickSize:'0.1',quantityStep:'0.001',minQuantityBase:'0.001',minNotionalUSDT:2,tradable:true};
const ALERT={symbol:'SOLUSDT',dir:'DOWN',pct:11.6,low:96,high:108.4,price:96.5,ticks:492,key:'777:2'};
const net=()=>Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'});

// One-way BingX fake. A cancel of an order that is no longer open is refused, as BingX does; ctl makes the next cancels /
// open-order reads fail (network) or come back in a shape that is not a list.
function venue({mode='TESTNET'}={}){
 const calls=[],orders=new Map(),ctl={cancelDown:0,ordersDown:0,ordersBad:0};let amt=0,avg=0,mark=0,id=1866000000000000001n;
 const reduce=q=>{amt=amt>0?+Math.max(0,amt-q).toFixed(8):+Math.min(0,amt+q).toFixed(8)};
 const add=(p,extra={})=>{const o={orderId:String(id++),...p,status:'NEW',...extra};orders.set(o.orderId,o);return o};
 const rows=()=>amt!==0?[{symbol:'SOL-USDT',positionSide:'BOTH',positionAmt:String(amt),avgPrice:String(avg),markPrice:String(mark||avg),unrealizedProfit:String(((mark||avg)-avg)*amt)}]:[];
 const v={calls,orders,ctl,get size(){return Math.abs(amt)},set amt(x){amt=x},set avg(x){avg=x},set mark(x){mark=x},
  fill(o,price){o.status='FILLED';o.executedQty=o.quantity??String(Math.abs(amt));o.avgPrice=String(price??o.stopPrice);reduce(Math.abs(amt))},add};
 v.client={mode,
  positionMode:async()=>({dualSidePosition:false}),marginType:async()=>({marginType:'CROSSED'}),setMarginType:async()=>({}),
  leverage:async()=>({maxLongLeverage:20,maxShortLeverage:20}),setLeverage:async(s,side,l)=>({leverage:l}),
  positions:async()=>rows(),
  openOrders:async s=>{calls.push({op:'openOrders',s});if(ctl.ordersDown>0){ctl.ordersDown--;throw net()}if(ctl.ordersBad>0){ctl.ordersBad--;return {}}
   return {orders:[...orders.values()].filter(o=>o.status==='NEW'&&(!s||o.symbol===s))}},
  getOrder:async(s,{orderId,clientOrderId})=>({order:[...orders.values()].find(o=>orderId?o.orderId===orderId:o.clientOrderId===clientOrderId)??null}),
  cancelOrder:async(s,oid)=>{calls.push({op:'cancel',oid});if(ctl.cancelDown>0){ctl.cancelDown--;throw net()}
   const o=orders.get(oid);if(!o||o.status!=='NEW')throw Object.assign(Error('order not exist'),{code:'VENUE_ERROR_109414'});o.status='CANCELED';return {}},
  placeOrder:async p=>{calls.push({op:'order',...p});
   if(p.type==='MARKET'){const q=Number(p.quantity);
    if(p.reduceOnly){reduce(q);return {order:add(p,{status:'FILLED',executedQty:String(q),avgPrice:String(mark||avg)})}}
    avg=mark||PX;amt=+(amt+(p.side==='SELL'?-q:q)).toFixed(8);const o=add(p,{status:'FILLED',executedQty:String(q),avgPrice:String(avg)});
    if(p.stopLoss){const sl=JSON.parse(p.stopLoss);add({symbol:p.symbol,type:'STOP_MARKET',stopPrice:String(sl.stopPrice),side:p.side==='SELL'?'BUY':'SELL',closePosition:'true',clientOrderId:p.clientOrderId+'att'})}
    return {order:o}}
   return {order:add(p)}}};
 return v;
}
const entries=v=>v.calls.filter(c=>c.op==='order'&&c.type==='MARKET'&&!c.reduceOnly);
const cancelsOf=(v,oid)=>v.calls.filter(c=>c.op==='cancel'&&c.oid===oid).length;
// Testnet defaults; the per-coin loss rest is off here so only the new rule can hold an entry back.
function make({v=venue(),clock={t:T0},config={},directory=null,live=false}={}){
 const base=live?scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN}):scalpExecConfig({SCALP_PUMP_QUICK:'on'});
 const ex=new ScalpExecutor({config:{...base,symbolLossCooldownMin:0,symbolDailyMaxLosses:0,...config},client:v.client,directory,
  contracts:async()=>new Map([['SOLUSDT',SOL],['BTCUSDT',BTC]]),
  tickers:async()=>[{symbol:'BTC-USDT',quoteVolume:'900000000',lastPrice:'60000'},{symbol:'SOL-USDT',quoteVolume:'90000000',lastPrice:String(PX)}],
  candles:async(sym,iv)=>sym==='BTCUSDT'&&iv==='5m'?[[(BUCKET-1)*I,'60000','60010','59990','60000','100',BUCKET*I-1,'0']]:[],
  trendCandles:async()=>[],priceOf:async()=>PX,markOf:async()=>PX,
  balance:async()=>({equity:3000,available:2700}),now:()=>clock.t,log:()=>{}});
 return {v,ex,clock};
}
const tmpDir=()=>fs.mkdtempSync(path.join(os.tmpdir(),'scalp-pending-cancel-'));
// A quick-fade trade on SOL closed at its deadline (in profit, so nothing else holds the next entry back).
async function closedQuickFade({cancelDown=0,...o}={}){
 const s=make(o),{v,ex,clock}=s;ex.arm();
 const r=await ex.pumpAlert({...ALERT,at:clock.t});assert.equal(r.entered,true,JSON.stringify(r));
 const p=ex.store.open[0];assert.ok(p.stopOrderId&&p.tpOrderIds[0]);
 v.mark=+(p.avg*1.01).toFixed(2);v.ctl.cancelDown=cancelDown;
 clock.t=p.deadline;await ex.reconcile();
 assert.equal(v.size,0);assert.equal(ex.store.open.length,0);assert.equal(ex.store.closed.at(-1).closeReason,'PUMP_QUICK_TIME_EXIT');
 return {...s,p,stopId:p.stopOrderId,tpId:p.tpOrderIds[0]};
}
const alertNow=(ex,clock,dt)=>ex.pumpAlert({...ALERT,at:clock.t-dt,key:'777:'+dt});

test('cancel failed at the close: the stop and target ids are kept, the coin gets no new entry, the next checks cancel them and then let it trade',async()=>{
 // Both cancels at the close and both cancels again right after fail: the two orders are still live on the venue.
 const {v,ex,clock,p,stopId,tpId}=await closedQuickFade({cancelDown:4});
 assert.equal(v.orders.get(stopId).status,'NEW');assert.equal(v.orders.get(tpId).status,'NEW');
 // A new alert on the coin: skipped before any venue call (the leftover stop would close the new position).
 const before=v.calls.length,r=await alertNow(ex,clock,1000);
 assert.equal(entries(v).length,1,'no second entry while the old stop / target may still be live');
 assert.equal(r.reason,'PENDING_CANCEL_ORDERS');assert.equal(v.calls.slice(before).filter(c=>c.op==='order').length,0);
 assert.deepEqual(ex.store.pendingCancels.map(x=>[x.id,x.venueSymbol,x.positionId,x.kind]).sort(),[[stopId,'SOL-USDT',p.id,'SL'],[tpId,'SOL-USDT',p.id,'TP']].sort());
 const warn=ex.store.events.findLast(e=>e.type==='CANCEL_FAILED');
 assert.equal(warn.reason,'CLOSE_CLEANUP');assert.equal(warn.count,2);
 const text=scalpEventText(warn);assert.match(text,/취소 확인 안 됨/);assert.doesNotMatch(text,new RegExp(stopId));
 assert.equal(scalpReasonKo('PENDING_CANCEL_ORDERS'),'취소 대기 주문');assert.equal(reasonInfo('PENDING_CANCEL_ORDERS').cat,'limit');
 assert.equal(ex.status().skips[0].label,'취소 대기 주문');
 assert.deepEqual(ex.status().pendingCancels.map(g=>[g.symbol,g.count]),[['SOLUSDT',2]]);assert.equal(ex.runtimeSummary().pendingCancels,2);
 assert.doesNotMatch(JSON.stringify(ex.status().pendingCancels)+JSON.stringify(ex.runtimeSummary()),new RegExp(stopId),'no order ids on the screen / reports');
 // Next check: still listed -> cancelled again; kept until a read shows it gone.
 clock.t+=5000;await ex.reconcile();
 assert.equal(v.orders.get(stopId).status,'CANCELED');assert.equal(v.orders.get(tpId).status,'CANCELED');
 assert.equal(ex.store.pendingCancels.length,2,'not dropped on the cancel answer alone');
 assert.equal((await alertNow(ex,clock,2000)).reason,'PENDING_CANCEL_ORDERS');
 clock.t+=5000;await ex.reconcile();
 assert.equal(ex.store.pendingCancels.length,0,'gone from the venue -> gone from the list');
 const r2=await alertNow(ex,clock,3000);assert.equal(r2.entered,true,JSON.stringify(r2));assert.equal(entries(v).length,2);
});

test('the venue already removed them (filled stop, auto-cancelled target): nothing kept, no warning, the coin trades again',async()=>{
 const {v,ex,clock}=make();ex.arm();await ex.pumpAlert({...ALERT,at:T0});
 const p=ex.store.open[0];v.fill(v.orders.get(p.stopOrderId),p.stop);v.orders.get(p.tpOrderIds[0]).status='CANCELED';
 for(const dt of [5000,10000])(clock.t=T0+dt,await ex.reconcile());
 assert.equal(ex.store.closed.at(-1).closeReason,'STOP');
 assert.equal(ex.store.pendingCancels.length,0);assert.equal(ex.store.events.some(e=>e.type==='CANCEL_FAILED'),false);
 assert.equal((await alertNow(ex,clock,1000)).entered,true);
});

test('a cancel that failed once but the read shows the order still there: cancelled again at once, then confirmed gone on the next check',async()=>{
 const {v,ex,clock,stopId,tpId}=await closedQuickFade({cancelDown:2});
 assert.equal(v.orders.get(stopId).status,'CANCELED');assert.equal(v.orders.get(tpId).status,'CANCELED');
 assert.equal(ex.store.pendingCancels.length,2,'kept until a read confirms');
 assert.equal(ex.store.events.some(e=>e.type==='CANCEL_FAILED'),false,'no warning when the second cancel went through');
 clock.t+=5000;await ex.reconcile();assert.equal(ex.store.pendingCancels.length,0);
});

test('open-order read fails or is not a list: nothing dropped, nothing cancelled blindly, tried again on the next check',async()=>{
 const {v,ex,clock,stopId,tpId}=await closedQuickFade({cancelDown:4});
 v.ctl.ordersDown=1;let n=v.calls.length;clock.t+=5000;await ex.reconcile();
 assert.equal(ex.store.pendingCancels.length,2);assert.equal(v.calls.slice(n).filter(c=>c.op==='cancel').length,0);
 v.ctl.ordersBad=1;n=v.calls.length;clock.t+=5000;await ex.reconcile();
 assert.equal(ex.store.pendingCancels.length,2,'an answer without an order list is not "no orders"');assert.equal(v.calls.slice(n).filter(c=>c.op==='cancel').length,0);
 assert.equal(v.orders.get(stopId).status,'NEW');
 clock.t+=5000;await ex.reconcile();assert.equal(v.orders.get(stopId).status,'CANCELED');assert.equal(v.orders.get(tpId).status,'CANCELED');
 clock.t+=5000;await ex.reconcile();assert.equal(ex.store.pendingCancels.length,0);
});

test('only the recorded ids: another strategy\'s stop on the same coin and the orders of an open position are never cancelled',async()=>{
 const {v,ex,clock,stopId}=await closedQuickFade({cancelDown:4});
 const other=v.add({symbol:'SOL-USDT',type:'STOP_MARKET',side:'SELL',closePosition:'true',stopPrice:'90',clientOrderId:'signal-stop'});
 const otherCoin=v.add({symbol:'ETH-USDT',type:'TAKE_PROFIT_MARKET',side:'SELL',reduceOnly:'true',stopPrice:'4000',clientOrderId:'copy-tp'});
 for(let i=0;i<3;i++){clock.t+=5000;await ex.reconcile()}
 assert.equal(ex.store.pendingCancels.length,0);
 assert.equal(other.status,'NEW');assert.equal(otherCoin.status,'NEW');
 assert.equal(cancelsOf(v,other.orderId)+cancelsOf(v,otherCoin.orderId),0);
 assert.ok(cancelsOf(v,stopId)>=3);
 // A pending id that belongs to a position the ledger holds open again (a false EXTERNAL close restored): left alone.
 const {v:v2,ex:ex2,clock:c2,p:p2,stopId:s2}=await closedQuickFade({cancelDown:4});
 const row=ex2.store.closed.pop();for(const k of ['closedAt','closeReason','exitReason','estimate','netUSD','netSource'])delete row[k];
 ex2.store.open.push({...row,status:'OPEN',zeroSeen:0,deadline:c2.t+3600000});v2.amt=1.03;v2.avg=PX;
 const n=v2.calls.length;c2.t+=5000;await ex2.reconcile();
 assert.equal(v2.calls.slice(n).filter(c=>c.op==='cancel'&&c.oid===s2).length,0);
 assert.equal(ex2.store.pendingCancels.filter(x=>x.positionId===p2.id).length,0,'dropped from the list, the position owns them again');
 assert.equal(v2.orders.get(s2).status,'NEW');
});

test('kept on file: a restart reads the list back, a disarmed executor with nothing open still sweeps it on its checks',async()=>{
 const dir=tmpDir();
 try{
  const {v,clock,stopId,tpId}=await closedQuickFade({cancelDown:4,directory:dir});
  const saved=JSON.parse(fs.readFileSync(path.join(dir,'scalp-store.json'),'utf8'));
  assert.equal(saved.pendingCancels.length,2);
  const {ex:ex2}=make({v,clock,directory:dir});
  assert.equal(ex2.armed,false);assert.equal(ex2.store.open.length,0);
  assert.deepEqual(ex2.store.pendingCancels.map(x=>x.id).sort(),[stopId,tpId].sort());
  ex2.arm();assert.equal((await alertNow(ex2,clock,1000)).reason,'PENDING_CANCEL_ORDERS');ex2.disarm();
  clock.t+=61000;await ex2.tick(clock.t);
  assert.equal(v.orders.get(stopId).status,'CANCELED');assert.equal(v.orders.get(tpId).status,'CANCELED');
  clock.t+=61000;await ex2.tick(clock.t);
  assert.equal(ex2.store.pendingCancels.length,0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'scalp-store.json'),'utf8')).pendingCancels.length,0);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('bounded: entries older than 7 days and beyond 200 are dropped with one warning that asks for a manual check',async()=>{
 const {v,ex,clock}=await closedQuickFade({cancelDown:4});
 v.ctl.ordersDown=1e9;
 clock.t+=7*86400000+1000;await ex.reconcile();
 assert.equal(ex.store.pendingCancels.length,0);
 const drop=ex.store.events.findLast(e=>e.type==='CANCEL_PENDING_DROPPED');
 assert.deepEqual([drop.symbol,drop.count,drop.reason],['SOLUSDT',2,'AGE']);
 assert.match(scalpEventText(drop),/직접 확인/);
 // Size cap: the oldest go first.
 const {ex:ex3}=make();const at=ex3.now();
 ex3.store.pendingCancels=Array.from({length:205},(_,i)=>({id:String(1000+i),symbol:'SOLUSDT',venueSymbol:'SOL-USDT',direction:'LONG',positionId:'x',kind:'TP',at:at+i,tries:0}));
 ex3.store.open=[];v.ctl.ordersDown=1e9;ex3.client=v.client;await ex3.reconcile();
 assert.equal(ex3.store.pendingCancels.length,200);assert.equal(ex3.store.pendingCancels[0].id,'1005');
 assert.equal(ex3.store.events.findLast(e=>e.type==='CANCEL_PENDING_DROPPED').reason,'CAP');
});

test('every exit that uses this executor\'s stop / targets: a TWO_PCT and a SWEEP_DIV position closed by the venue, and a manual close',async()=>{
 for(const meta of [{twoPct:{netRR:2}},{sweepDiv:{netRR:2}}]){
  const {v,ex,clock}=make();
  const stop=v.add({symbol:'SOL-USDT',type:'STOP_MARKET',side:'SELL',closePosition:'true',stopPrice:'90'}),
   tp1=v.add({symbol:'SOL-USDT',type:'TAKE_PROFIT_MARKET',side:'SELL',reduceOnly:'true',stopPrice:'100',quantity:'0.5'}),
   tp2=v.add({symbol:'SOL-USDT',type:'TAKE_PROFIT_MARKET',side:'SELL',reduceOnly:'true',stopPrice:'104',quantity:'0.5'});
  ex.store.open.push({id:'sc'+Object.keys(meta)[0],strategy:'SCALP_REVERSAL',symbol:'SOLUSDT',venueSymbol:'SOL-USDT',direction:'LONG',hedge:false,status:'OPEN',mode:'TESTNET',...meta,
   avg:PX,entry:PX,size:1,filled:1,stop:90,initialStop:90,targets:[100,104],parts:[.5,.5,0],stopLossEnabled:true,stopOrderId:stop.orderId,stopIds:[stop.orderId],
   tpOrderIds:[tp1.orderId,tp2.orderId,null],tpTries:[1,1,0],exitIds:[],steps:[],tickSize:'0.01',quantityStep:'0.01',leverage:5,takerRate:.0006,
   createdAt:T0-60000,openedAt:T0-60000,deadline:T0+3600000});
  v.ctl.cancelDown=6;
  for(const dt of [5000,10000])(clock.t=T0+dt,await ex.reconcile());
  assert.equal(ex.store.open.length,0,JSON.stringify(meta));
  assert.deepEqual(ex.store.pendingCancels.map(x=>x.id).sort(),[stop.orderId,tp1.orderId,tp2.orderId].sort(),JSON.stringify(meta));
  ex.arm();assert.equal((await alertNow(ex,clock,1000)).reason,'PENDING_CANCEL_ORDERS');
  for(let i=0;i<2;i++){clock.t+=5000;await ex.reconcile()}
  assert.equal(ex.store.pendingCancels.length,0);assert.ok([stop,tp1,tp2].every(o=>o.status==='CANCELED'));
 }
 // The manual close (#live 청산 button): the answer says the cleanup is pending and the ids are kept the same way.
 const {v,ex,clock}=make();ex.arm();await ex.pumpAlert({...ALERT,at:T0});
 const p=ex.store.open[0];v.ctl.cancelDown=4;
 const res=await ex.closePosition(p.id,{sleep:async()=>{}});
 assert.deepEqual([res.ok,res.cleanupPending],[true,true]);
 assert.equal(ex.store.pendingCancels.length,2);assert.equal(ex.store.events.findLast(e=>e.type==='CANCEL_FAILED').reason,'MANUAL_CLOSE_CLEANUP');
 for(let i=0;i<2;i++){clock.t+=5000;await ex.reconcile()}
 assert.equal(ex.store.pendingCancels.length,0);
});

// Review 2026-12-01: the sweep runs ahead of every position's check, outside the per-position error handling. A malformed
// open record (tpOrderIds not a list) made it throw, which ended the whole check: another, healthy position that the venue
// had closed stayed open in the ledger, check after check (no close, no emergency line). Without kept ids the same record
// only failed its own check.
test('a failing sweep never stops the position checks: a malformed open record, or any exception in the sweep',async()=>{
 const {v,ex,clock}=await closedQuickFade({cancelDown:4});
 assert.equal(ex.store.pendingCancels.length,2);
 const stop=v.add({symbol:'BTC-USDT',type:'STOP_MARKET',side:'SELL',closePosition:'true',stopPrice:'50000'});
 const rec=(id,symbol,venueSymbol,extra)=>({id,strategy:'SCALP_REVERSAL',symbol,venueSymbol,direction:'LONG',hedge:false,status:'OPEN',mode:'TESTNET',twoPct:{netRR:2},
  stop:50000,initialStop:50000,targets:[61000],parts:[0.01,0,0],stopLossEnabled:true,tpTries:[0,0,0],exitIds:[],steps:[],tickSize:'0.1',quantityStep:'0.001',leverage:5,takerRate:.0006,
  createdAt:clock.t,openedAt:clock.t,deadline:clock.t+3600000,...extra});
 ex.store.open.push(rec('bad','ETHUSDT','ETH-USDT',{avg:3000,entry:3000,size:0.01,filled:0.01,stopOrderId:null,stopIds:[],tpOrderIds:{}}));
 // Flat on the venue (the fake holds SOL only): closed as EXTERNAL on its second check.
 ex.store.open.push(rec('good','BTCUSDT','BTC-USDT',{avg:60000,entry:60000,size:0.01,filled:0.01,stopOrderId:stop.orderId,stopIds:[stop.orderId],tpOrderIds:[null,null,null]}));
 for(let i=0;i<2;i++){clock.t+=5000;await ex.reconcile()}
 assert.equal(ex.store.open.some(p=>p.id==='good'),false,'the healthy position is still checked and closed');
 assert.equal(ex.store.closed.at(-1).id,'good');
 assert.ok(ex.store.events.some(e=>e.type==='RECONCILE_ERROR'&&e.symbol==='ETHUSDT'),'the malformed record fails on its own');
 assert.equal(ex.store.pendingCancels.filter(x=>x.symbol==='SOLUSDT').length,0,'the SOL ids were still swept');
 // Any exception inside the sweep: told once, the check goes on.
 ex.store.open=ex.store.open.filter(p=>p.id!=='bad');
 ex.store.pendingCancels.push({id:'1',symbol:'XUSDT',at:clock.t,get venueSymbol(){throw Error('boom')}});
 const good2=v.add({symbol:'BTC-USDT',type:'STOP_MARKET',side:'SELL',closePosition:'true',stopPrice:'50000'});
 ex.store.open.push(rec('good2','BTCUSDT','BTC-USDT',{avg:60000,entry:60000,size:0.01,filled:0.01,stopOrderId:good2.orderId,stopIds:[good2.orderId],tpOrderIds:[null,null,null]}));
 for(let i=0;i<3;i++){clock.t+=5000;await ex.reconcile()}
 assert.equal(ex.store.open.some(p=>p.id==='good2'),false);
 assert.equal(ex.store.events.filter(e=>e.type==='RECONCILE_ERROR'&&e.stage==='pendingCancels'&&e.reason==='boom').length,1,'one notice per reason');
});

test('HTTP 429 in the sweep: a 60 s rest, the other coins wait, nothing dropped, then both coins are read',async()=>{
 const {v,ex,clock}=await closedQuickFade({cancelDown:4});
 const btc=v.add({symbol:'BTC-USDT',type:'STOP_MARKET',side:'SELL',closePosition:'true',stopPrice:'50000'});
 ex.store.pendingCancels.push({id:btc.orderId,symbol:'BTCUSDT',venueSymbol:'BTC-USDT',direction:'LONG',positionId:'old',kind:'SL',at:clock.t,tries:1,lastAt:clock.t+1,lastError:null});
 const read=v.client.openOrders;let n=0;v.client.openOrders=async s=>{n++;if(n===1)throw Object.assign(Error('too many'),{code:'HTTP_429'});return read(s)};
 const before=v.calls.length;clock.t+=5000;await ex.reconcile();
 assert.equal(n,1,'stopped at the 429');assert.equal(ex.cooldownUntil,clock.t+60000);
 assert.equal(v.calls.slice(before).filter(c=>c.op==='cancel').length,0);assert.equal(ex.store.pendingCancels.length,3);
 clock.t+=30000;await ex.reconcile();assert.equal(n,1,'no read during the rest');
 clock.t+=31000;await ex.reconcile();assert.equal(n,3,'both coins read after the rest');
 assert.equal(btc.status,'CANCELED');
});

test('the real-account scalp (same class, off by default) gets the same protection on its own ledger',async()=>{
 const v=venue({mode:'LIVE'}),{ex,clock}=make({v,live:true});
 assert.equal(ex.execMode,'LIVE');
 const stop=v.add({symbol:'SOL-USDT',type:'STOP_MARKET',side:'SELL',closePosition:'true',stopPrice:'90'});
 ex.store.open.push({id:'sclive',strategy:'SCALP_REVERSAL',symbol:'SOLUSDT',venueSymbol:'SOL-USDT',direction:'LONG',hedge:false,status:'OPEN',mode:'LIVE',
  avg:PX,entry:PX,size:1,filled:1,stop:90,initialStop:90,targets:[100],parts:[1,0,0],stopLossEnabled:true,stopOrderId:stop.orderId,stopIds:[stop.orderId],
  tpOrderIds:[null,null,null],tpTries:[0,0,0],exitIds:[],steps:[],tickSize:'0.01',quantityStep:'0.01',leverage:5,takerRate:.0006,
  createdAt:T0-60000,openedAt:T0-60000,deadline:T0+3600000});
 v.ctl.cancelDown=2;
 for(const dt of [15000,30000])(clock.t=T0+dt,await ex.reconcile());
 assert.equal(ex.store.open.length,0);assert.deepEqual(ex.store.pendingCancels.map(x=>x.id),[stop.orderId]);
 assert.equal(stop.status,'NEW');
 clock.t+=61000;await ex.tick(clock.t);assert.equal(stop.status,'CANCELED');
 clock.t+=61000;await ex.tick(clock.t);assert.equal(ex.store.pendingCancels.length,0);
});

test('hard stop adopts only its own STOP, never a manual stop on the same coin and side (review 2026-12-01)',async()=>{
 const src=(await import('node:fs')).readFileSync(new URL('../scalp_executor.mjs',import.meta.url),'utf8');
 const i=src.indexOf('async #ensureHardStop('),body=src.slice(i,i+2000);
 assert.match(body,/\(p\.stopIds\|\|\[\]\)\.some\(x=>sameOrderId\(x,orderId\(o\)\)\)\|\|String\(o\.clientOrderId\?\?o\.clientOrderID\?\?''\)\.startsWith\(String\(p\.id\)\.slice\(0,40\)\)/);
});
