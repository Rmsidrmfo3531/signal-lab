// 알림 역매매·단기 (PUMP_FADE_QUICK, user-approved 2026-12-01): the @ggangalt2_bot alert faded at market for a few minutes on
// the TESTNET only — fixed small margin, no adds, a fixed stop and one take-profit on the venue, a market close at the hold
// limit; counted apart from the scalp / TRADER_LADDER figures and readiness; never on the real account.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {ScalpExecutor,scalpExecConfig,scalpLiveExecConfig,planPumpQuick,pumpQuickClientId,pumpQuickSides,PUMP_QUICK_DEFAULTS,SCALP_LIVE_CONFIRM_TOKEN,SCALP_EXEC_COSTS} from '../scalp_executor.mjs';
import {scalpEventText,scalpReasonKo} from '../scalp_telegram.mjs';
import {evaluateReadiness,scalpGroupReadiness,readinessMessage,readyReplyText,READY_GROUPS} from '../ready_check.mjs';
import {summarizePumpAlerts,PumpAlertBook} from '../pump_alert.mjs';
import {journalLine,summarizeJournal} from '../scalp_journal.mjs';
import {testnetStats} from '../live_overview.mjs';
import {scalpBadge,testnetSummaryHTML,pumpAlertsHTML} from '../public/live_control.js';
import {reasonInfo} from '../public/scalp_reasons.js';
import {ledgerSummary} from '../reports_push.mjs';

const I=300000,BUCKET=Math.floor(Date.parse('2026-12-01T03:00:00Z')/I),T0=BUCKET*I+125000;
const PX=96.5;
const SOL={symbol:'SOLUSDT',venueSymbol:'SOL-USDT',tickSize:'0.01',quantityStep:'0.01',minQuantityBase:'0.01',minNotionalUSDT:2,tradable:true};
const BTC={symbol:'BTCUSDT',venueSymbol:'BTC-USDT',tickSize:'0.1',quantityStep:'0.001',minQuantityBase:'0.001',minNotionalUSDT:2,tradable:true};
const ALERT={symbol:'SOLUSDT',dir:'DOWN',pct:11.6,low:96,high:108.4,price:96.5,ticks:492,key:'777:2'};

// One-way BingX fake (testnet or live client): amt is the signed position.
// realGetOrder: an unknown id is refused with 80016 as BingX does. exitFill: share of a reduce-only market close filled.
// lostEntry: the entry fills but its answer (and the id lookup right after) is lost. bulk: what the all-symbols position
// read returns instead of the live rows (a stale or partial venue list); hideBulk: that many all-symbols reads come back empty.
function venue({mode='TESTNET',fillAt=PX,failStop=false,realGetOrder=false,exitFill=1,lostEntry=false}={}){
 const calls=[],orders=new Map();let amt=0,avg=0,mark=0,id=1,lookupDown=false;
 const reduce=q=>{amt=amt>0?+Math.max(0,amt-q).toFixed(8):+Math.min(0,amt+q).toFixed(8)};
 const add=(p,extra={})=>{const o={orderId:String(id++),...p,status:'NEW',...extra};orders.set(o.orderId,o);return o};
 const rows=()=>amt!==0?[{symbol:'SOL-USDT',positionSide:'BOTH',positionAmt:String(amt),avgPrice:String(avg),markPrice:String(mark||avg),unrealizedProfit:String(((mark||avg)-avg)*amt)}]:[];
 const v={hideBulk:0,bulk:null,calls,orders,rows,lookupUp(){lookupDown=false},get size(){return Math.abs(amt)},get amt(){return amt},set mark(x){mark=x},get avg(){return avg},
  fill(o,price){o.status='FILLED';o.executedQty=o.quantity??String(Math.abs(amt));o.avgPrice=String(price??o.stopPrice);reduce(Math.abs(amt))}};
 const client={mode,
  positionMode:async()=>({dualSidePosition:false}),marginType:async()=>({marginType:'CROSSED'}),setMarginType:async()=>({}),
  leverage:async()=>({maxLongLeverage:20,maxShortLeverage:20}),setLeverage:async(s,side,l)=>{calls.push({op:'lev',l});return {leverage:l}},
  positions:async vs=>{if(!vs&&v.hideBulk>0){v.hideBulk--;return []}if(!vs&&v.bulk)return v.bulk;return rows()},
  openOrders:async()=>({orders:[...orders.values()].filter(o=>o.status==='NEW')}),
  getOrder:async(s,{orderId,clientOrderId})=>{
   if(lookupDown)throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'});
   const o=[...orders.values()].find(o=>orderId?o.orderId===orderId:o.clientOrderId===clientOrderId)??null;
   if(!o&&realGetOrder)throw Object.assign(Error('order not exist'),{code:'VENUE_ERROR_80016'});
   return {order:o}},
  cancelOrder:async(s,oid)=>{calls.push({op:'cancel',oid});const o=orders.get(oid);if(o&&o.status==='NEW')o.status='CANCELED';return {}},
  placeOrder:async(p,{beforeSend}={})=>{const reason=beforeSend?.();if(reason)throw Object.assign(Error(reason),{code:'ENTRY_NOT_SENT',reason});calls.push({op:'order',...p});
   if(failStop&&p.type==='STOP_MARKET')throw Object.assign(Error('no'),{code:'VENUE_ERROR_1'});
   if(p.type==='MARKET'){const q=Number(p.quantity);
    if(p.reduceOnly){const f=+(q*exitFill).toFixed(8);reduce(f);return {order:add(p,{status:'FILLED',executedQty:String(f),avgPrice:String(mark||avg)})}}
    avg=mark||fillAt;amt=+(amt+(p.side==='SELL'?-q:q)).toFixed(8);const o=add(p,{status:'FILLED',executedQty:String(q),avgPrice:String(avg)});
    if(p.stopLoss){const sl=JSON.parse(p.stopLoss);add({symbol:p.symbol,type:'STOP_MARKET',stopPrice:String(sl.stopPrice),side:p.side==='SELL'?'BUY':'SELL',clientOrderId:p.clientOrderId+'att'})}
    if(lostEntry){lostEntry=false;lookupDown=true;throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'})}
    return {order:o}}
   return {order:add(p)}}};
 v.client=client;return v;
}
const placed=(v,type)=>v.calls.filter(c=>c.op==='order'&&c.type===type);
const orders=v=>v.calls.filter(c=>c.op==='order');
// The testnet defaults (SCALP_STOP_LOSS off, TRADER_LADDER management, maker entry on): the quick fade must not use any of them.
function make({v=venue(),clock={t:T0},config={},funds={equity:3000,available:2700},price=PX,live=false}={}){
 const reads={trend:0};
 const base=live?scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_MIN_SCORE:'0'}):scalpExecConfig({SCALP_PUMP_QUICK:'on'});
 const ex=new ScalpExecutor({config:{...base,...config},client:v.client,
  contracts:async()=>new Map([['SOLUSDT',SOL],['BTCUSDT',BTC]]),
  tickers:async()=>[{symbol:'BTC-USDT',quoteVolume:'900000000',lastPrice:'60000'},{symbol:'SOL-USDT',quoteVolume:'90000000',lastPrice:String(price)}],
  candles:async(sym,iv)=>sym==='BTCUSDT'&&iv==='5m'?[[(BUCKET-1)*I,'60000','60010','59990','60000','100',BUCKET*I-1,'0']]:[],
  trendCandles:async()=>{reads.trend++;return []},
  priceOf:async()=>typeof price==='function'?price():price,markOf:async()=>price,
  balance:async()=>funds,now:()=>clock.t,log:()=>{}});
 return {v,ex,clock,reads};
}

test('config: off by default on the testnet (SCALP_PUMP_QUICK=on enables LONG side, 5 min, stop 6 %, target 8 %, $20 x 5); the older pump modes stay off',()=>{
 const c=scalpExecConfig({});
 assert.deepEqual([c.pumpQuick,c.pumpQuickSides,c.pumpQuickHoldMin,c.pumpQuickSlPct,c.pumpQuickTpPct,c.pumpQuickMarginUSD,c.pumpQuickLeverage,c.pumpQuickMaxDelaySec],[false,['LONG'],5,6,8,20,5,90]);
 assert.equal(c.pumpAlerts,false,'SCALP_PUMP_ALERTS (24 h ladder) stays off by default');
 assert.equal(scalpExecConfig({SCALP_PUMP_QUICK:'on'}).pumpQuick,true);
 assert.equal(scalpExecConfig({SCALP_PUMP_QUICK:'off'}).pumpQuick,false);
 assert.deepEqual(scalpExecConfig({SCALP_PUMP_QUICK_SIDES:'LONG,SHORT'}).pumpQuickSides,['LONG','SHORT']);
 assert.deepEqual(pumpQuickSides('short'),['SHORT']);assert.deepEqual(pumpQuickSides('bogus'),[]);
 // Out of range -> the default (hold 5..15 min, stop 1..15 %, leverage 1..10, margin $5..100).
 const o=scalpExecConfig({SCALP_PUMP_QUICK_HOLD_MIN:'60',SCALP_PUMP_QUICK_SL_PCT:'40',SCALP_PUMP_QUICK_LEVERAGE:'50',SCALP_PUMP_QUICK_MARGIN_USD:'5000'});
 assert.deepEqual([o.pumpQuickHoldMin,o.pumpQuickSlPct,o.pumpQuickLeverage,o.pumpQuickMarginUSD],[5,6,5,20]);
 assert.equal(scalpExecConfig({SCALP_PUMP_QUICK_HOLD_MIN:'15'}).pumpQuickHoldMin,15);
 assert.deepEqual(PUMP_QUICK_DEFAULTS.sides,['LONG']);
});

test('plan: stop rounded away from the entry, target toward it, quantity rounded down from the fixed margin, minimum never raised, leverage capped by the stop',()=>{
 const c={tickSize:'0.001',quantityStep:'1',minQuantityBase:'1',minNotionalUSDT:5};
 const L=planPumpQuick({direction:'LONG',price:1.2344,contract:c,marginUSD:20,leverage:5,tpPct:8,slPct:6});
 assert.equal(L.ok,true);assert.deepEqual([L.entry,L.stop,L.targets[0],L.qty,L.leverage],[1.234,1.159,1.332,81,5]);
 assert.ok(L.marginUSD<=20,'never more than the fixed margin');assert.deepEqual(L.parts,[81,0,0]);
 const S=planPumpQuick({direction:'SHORT',price:1.2344,contract:c,marginUSD:20,leverage:5,tpPct:8,slPct:6});
 assert.deepEqual([S.entry,S.stop,S.targets[0],S.qty],[1.234,1.309,1.136,81]);
 // Risk = the stop distance + both taker fees + slippage + funding (SCALP_EXEC_COSTS), per unit.
 const unit=(1.234-1.159*(1-SCALP_EXEC_COSTS.slippageBps/1e4))+SCALP_EXEC_COSTS.takerRate*(1.234+1.159*(1-SCALP_EXEC_COSTS.slippageBps/1e4))+1.234*SCALP_EXEC_COSTS.fundingRate;
 assert.ok(Math.abs(L.riskUSD-unit*81)<1e-9);assert.ok(L.netRR>1&&L.netRR<1.4,String(L.netRR));
 assert.equal(planPumpQuick({direction:'LONG',price:1.2344,contract:{...c,minNotionalUSDT:200},marginUSD:20,leverage:5,tpPct:8,slPct:6}).reason,'PUMP_QUICK_BELOW_MINIMUM');
 assert.equal(planPumpQuick({direction:'LONG',price:1.2344,contract:c,marginUSD:20,leverage:10,tpPct:8,slPct:15}).leverage,5,'15 % stop at most 75 % ROE');
 assert.equal(planPumpQuick({direction:'LONG',price:null,contract:c,marginUSD:20,leverage:5,tpPct:8,slPct:6}).reason,'PRICE_UNAVAILABLE');
 assert.equal(planPumpQuick({direction:'LONG',price:1,contract:{},marginUSD:20,leverage:5,tpPct:8,slPct:6}).reason,'CONTRACT_GRID_INVALID');
 assert.equal(planPumpQuick({direction:'X',price:1,contract:c,marginUSD:20,leverage:5,tpPct:8,slPct:6}).reason,'SIDE_OFF');
});

test('DOWN alert: market LONG at once with the venue stop, one take-profit, the 5-minute deadline; no maker order, no ladder, no score, no 4H read',async()=>{
 const {v,ex,clock,reads}=make({config:{trendMode:'on'}});ex.arm();
 const r=await ex.pumpAlert({...ALERT,at:T0-4000});
 assert.equal(reads.trend,0,'no 4H read (and the 4H filter does not apply)');
 assert.equal(r.entered,true,JSON.stringify(r));assert.equal(r.trigger,'PUMP_FADE_QUICK');
 const [p]=ex.store.open;
 assert.deepEqual([p.direction,p.trigger,p.management,p.stopLossEnabled,p.interval],['LONG','PUMP_FADE_QUICK','PUMP_QUICK',true,'1m']);
 assert.equal(p.ladder,undefined);assert.equal(p.scaleIn,undefined);assert.equal(p.scalpScore,undefined);
 assert.equal(p.deadline,clock.t+5*60000);
 assert.deepEqual([p.stop,p.targets[0]],[90.71,104.22]);
 assert.equal(placed(v,'LIMIT').length,0,'no PostOnly / maker step');
 const [entry]=placed(v,'MARKET');assert.equal(entry.side,'BUY');assert.equal(entry.quantity,'1.03');
 assert.equal(JSON.parse(entry.stopLoss).stopPrice,90.71);
 const [tp]=placed(v,'TAKE_PROFIT_MARKET');assert.deepEqual([tp.side,tp.stopPrice,tp.quantity,tp.reduceOnly],['SELL','104.22','1.03','true']);
 assert.equal(v.calls.find(c=>c.op==='lev').l,5);
 assert.ok(p.marginUSD<=20.0001);assert.equal(p.pumpQuick.holdMin,5);assert.equal(p.pumpQuick.delayMs,4000);assert.equal(p.pumpAlert.pct,11.6);
 assert.equal(ex.store.sent.at(-1),pumpQuickClientId('SOLUSDT',T0-4000,'LONG'));
 const opened=ex.store.events.find(e=>e.type==='OPENED');
 const text=scalpEventText(opened);assert.match(text,/알림 역매매·5분/);assert.match(text,/손절 90\.71 \(−6%\)/);assert.match(text,/익절 104\.22 \(\+8%\)/);assert.match(text,/추매 없음/);
 const line=ex.signals().at(-1);assert.equal(line.trigger,'PUMP_FADE_QUICK');assert.equal(line.entered,true);
});

test('no adds, no early profit exit, the stop stays; at the deadline a reduce-only market close, PUMP_QUICK_TIME_EXIT, both venue orders cancelled',async()=>{
 const {v,ex,clock}=make({config:{scaleIn:true,defensiveAddRoePct:10,defensiveBouncePct:0}});ex.arm();
 await ex.pumpAlert({...ALERT,at:T0-1000});
 const p=ex.store.open[0],stopId=p.stopOrderId;assert.ok(stopId);
 // −5 % (−25 % ROE at 5x): the testnet's defensive add / repeat scale-in rules never act on it.
 v.mark=+(p.avg*.95).toFixed(2);
 for(const dt of [10000,20000,60000,240000]){clock.t=T0+dt;await ex.reconcile()}
 assert.equal(placed(v,'MARKET').length,1,'no add, no exit before the deadline');assert.equal(placed(v,'LIMIT').length,0);
 assert.equal(v.orders.get(stopId).status,'NEW','the stop is kept');assert.equal(ex.store.open.length,1);
 clock.t=p.deadline;await ex.reconcile();
 const exit=placed(v,'MARKET').at(-1);assert.deepEqual([exit.side,exit.reduceOnly,exit.quantity],['SELL','true','1.03']);
 assert.equal(ex.store.open.length,0);const x=ex.store.closed.at(-1);
 assert.equal(x.closeReason,'PUMP_QUICK_TIME_EXIT');assert.match(scalpReasonKo('PUMP_QUICK_TIME_EXIT'),/역매매 시간 정리/);
 assert.equal(v.orders.get(stopId).status,'CANCELED');assert.equal(v.orders.get(p.tpOrderIds[0]).status,'CANCELED');
 assert.ok(x.netUSD<0);
 const closed=ex.store.events.findLast(e=>e.type==='CLOSED');assert.equal(closed.trigger,'PUMP_FADE_QUICK');assert.match(scalpEventText(closed),/청산 · 알림 역매매·5분 · 역매매 시간 정리/);
});

test('stop and take-profit fills close the trade as STOP / ALL_TARGETS',async()=>{
 {const {v,ex,clock}=make();ex.arm();await ex.pumpAlert({...ALERT,at:T0});
  const p=ex.store.open[0];v.fill(v.orders.get(p.stopOrderId),p.stop);
  for(const dt of [5000,10000])(clock.t=T0+dt,await ex.reconcile());
  assert.equal(ex.store.closed.at(-1).closeReason,'STOP');
  const loss=-ex.store.closed.at(-1).netUSD;assert.ok(loss>5&&loss<7,`about $20 x 5 x 6 % + fees: ${loss}`)}
 {const {v,ex,clock}=make();ex.arm();await ex.pumpAlert({...ALERT,at:T0});
  const p=ex.store.open[0];v.fill(v.orders.get(p.tpOrderIds[0]),p.targets[0]);
  for(const dt of [5000,10000])(clock.t=T0+dt,await ex.reconcile());
  assert.equal(ex.store.closed.at(-1).closeReason,'ALL_TARGETS');assert.ok(ex.store.closed.at(-1).netUSD>7)}
});

test('UP alert: not traded by default (SHORT side off, older modes off); SCALP_PUMP_QUICK_SIDES=LONG,SHORT fades it SHORT',async()=>{
 {const {v,ex}=make();ex.arm();
  const r=await ex.pumpAlert({...ALERT,dir:'UP'});
  assert.equal(r.reason,'PUMP_QUICK_SIDE_OFF');assert.equal(orders(v).length,0);assert.ok(reasonInfo('PUMP_QUICK_SIDE_OFF'))}
 {const {v,ex}=make({config:{pumpQuickSides:['LONG','SHORT']}});ex.arm();
  const r=await ex.pumpAlert({...ALERT,dir:'UP'});assert.equal(r.entered,true);
  const p=ex.store.open[0];assert.equal(p.direction,'SHORT');assert.equal(placed(v,'MARKET')[0].side,'SELL');
  assert.deepEqual([p.stop,p.targets[0]],[102.29,88.78]);assert.ok(p.stop>p.avg&&p.targets[0]<p.avg)}
});

test('late, off, unarmed, busy: a stale alert is not traded, SCALP_PUMP_QUICK=off hands it to the older (off) modes, a scan queues it',async()=>{
 {const {v,ex}=make();ex.arm();
  assert.equal((await ex.pumpAlert({...ALERT,at:T0-91000})).reason,'PUMP_QUICK_STALE');assert.equal(orders(v).length,0)}
 {const {v,ex}=make({config:{pumpQuick:false}});ex.arm();
  assert.equal((await ex.pumpAlert(ALERT)).reason,'PUMP_ALERTS_OFF');assert.equal(orders(v).length,0)}
 {const {v,ex}=make();
  assert.equal((await ex.pumpAlert(ALERT)).reason,'NOT_ARMED');assert.equal(orders(v).length,0)}
 {const {v,ex,clock}=make();ex.arm();ex.lastScanBucket=Math.floor(clock.t/I);const results=[];ex.onPumpResult=(k,r)=>results.push([k,r.entered,r.trigger]);
  ex.scanning=true;
  const r=await ex.pumpAlert({...ALERT,at:T0});assert.deepEqual([r.queued,r.reason],[true,'QUEUED_AFTER_SCAN']);assert.equal(orders(v).length,0);
  assert.equal(ex.status().pumpQuickQueue.length,1);
  ex.scanning=false;clock.t=T0+30000;await ex.tick(clock.t);
  assert.deepEqual(results,[['777:2',true,'PUMP_FADE_QUICK']]);assert.equal(ex.store.open.length,1)}
 // Queued, then too late by the time the lock is free.
 {const {v,ex,clock}=make();ex.arm();ex.lastScanBucket=Math.floor(clock.t/I);const results=[];ex.onPumpResult=(k,r)=>results.push(r.reason);
  ex.scanning=true;await ex.pumpAlert({...ALERT,at:T0});ex.scanning=false;clock.t=T0+95000;await ex.tick(clock.t);
  assert.deepEqual(results,['PUMP_QUICK_STALE']);assert.equal(orders(v).length,0)}
 // A disarm while queued: told NOT_ARMED, nothing sent.
 {const {v,ex}=make();ex.arm();const results=[];ex.onPumpResult=(k,r)=>results.push(r.reason);
  ex.scanning=true;await ex.pumpAlert(ALERT);ex.disarm();ex.scanning=false;await ex.tick(T0+1000);
  assert.deepEqual(results,['NOT_ARMED']);assert.equal(orders(v).length,0)}
});

test('caps: one per coin, the margin caps and a missing balance stop it before any order',async()=>{
 {const {v,ex}=make();ex.arm();await ex.pumpAlert({...ALERT,at:T0});
  const again=await ex.pumpAlert({...ALERT,at:T0-2000,key:'777:3'});
  assert.equal(again.reason,'SYMBOL_ALREADY_HELD');assert.equal(placed(v,'MARKET').length,1)}
 {const {v,ex}=make({funds:{equity:50,available:45}});ex.arm();
  assert.equal((await ex.pumpAlert(ALERT)).reason,'MARGIN_CAP');assert.equal(orders(v).length,0)}
 {const {v,ex}=make({funds:null});ex.arm();
  assert.equal((await ex.pumpAlert(ALERT)).reason,'NO_BALANCE');assert.equal(orders(v).length,0)}
 {const {v,ex}=make({config:{pumpQuickMarginUSD:5,pumpQuickLeverage:1}});ex.arm();ex.contracts=async()=>new Map([['SOLUSDT',{...SOL,minNotionalUSDT:10}],['BTCUSDT',BTC]]);
  assert.equal((await ex.pumpAlert(ALERT)).reason,'PUMP_QUICK_BELOW_MINIMUM');assert.equal(orders(v).length,0)}
});

test('real account: the live scalp config forces it off whatever the env says, a LIVE executor never places a quick-fade order, a swapped client is refused',async()=>{
 for(const env of [{},{SCALP_PUMP_QUICK:'on'},{SCALP_PUMP_QUICK:'on',SCALP_PUMP_QUICK_SIDES:'LONG,SHORT',SCALP_LIVE_PUMP_QUICK:'on'},{SCALP_LIVE_PUMP_ALERTS:'on',SCALP_PUMP_QUICK:'true'}]){
  const c=scalpLiveExecConfig({...env,SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN});
  assert.equal(c.pumpQuick,false,JSON.stringify(env));assert.deepEqual(c.pumpQuickSides,[]);
 }
 // Even a LIVE executor whose config was forced on: no quick-fade order, no quick-fade id, no quick status.
 for(const pumpAlerts of [false,true]){
  const v=venue({mode:'LIVE'}),{ex}=make({v,live:true,config:{pumpQuick:true,pumpQuickSides:['LONG','SHORT'],pumpAlerts}});ex.arm();
  const r=await ex.pumpAlert({...ALERT,at:T0});
  assert.notEqual(r.trigger,'PUMP_FADE_QUICK');assert.equal(ex.status().settings.pumpQuick,false);
  assert.ok(!ex.store.sent.includes(pumpQuickClientId('SOLUSDT',T0,'LONG')));
  assert.ok(ex.store.open.every(p=>p.trigger!=='PUMP_FADE_QUICK'&&!p.pumpQuick));
  if(!pumpAlerts){assert.equal(r.reason,'PUMP_ALERTS_OFF');assert.equal(orders(v).length,0)}
 }
 // A testnet executor whose client turned out to be a real-account one: refused before any venue call.
 {const v=venue();const {ex}=make({v});ex.arm();v.client.mode='LIVE';
  const r=await ex.pumpAlert(ALERT);assert.notEqual(r.entered,true);assert.equal(orders(v).length,0)}
 assert.throws(()=>new ScalpExecutor({config:{...scalpExecConfig({}),mode:'LIVE'}}),/SCALP_TESTNET_ONLY/);
 // Server: pump alerts reach the testnet scalp only (SCALP_EXEC TESTNET with a TESTNET client), never the live scalp.
 const server=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 // The BingX testnet scalp and the Gate.io scalp on its TESTNET only (user 2026-12-11 "아예 전부 똑같게").
 // Only the BingX testnet scalp takes pump alerts (the Gate.io testnet was removed; the real-account Gate.io scalp never does).
 assert.match(server,/const toBingx=SCALP_EXEC\.mode==='TESTNET'&&scalpClient\?\.mode==='TESTNET';\r?\n\s*if\(!toBingx\)return null;\r?\n\s*return alert=>scalpExec\.pumpAlert\(alert\);/);
 assert.doesNotMatch(server,/scalpGateExec\??\.pumpAlert/);
 assert.doesNotMatch(server,/scalpLiveExec\??\.pumpAlert/);
});

test('stats and readiness: quick-fade trades are counted apart and never reach the scalp / TRADER_LADDER figures or rows',async()=>{
 const {ex,clock}=make();ex.arm();await ex.pumpAlert({...ALERT,at:T0});
 clock.t=ex.store.open[0].deadline;await ex.reconcile();
 ex.store.closed.push({symbol:'ETHUSDT',direction:'SHORT',kind:'MOVE_REVERSAL',trigger:'SCAN',management:'TRADER_LADDER',openedAt:T0,closedAt:T0+60000,closeReason:'LADDER_TAKE_PROFIT',netUSD:3});
 const st=ex.stats();
 assert.equal(st.trades,1,'the scalp total leaves the quick fade out');assert.equal(st.byManagement.TRADER_LADDER.trades,1);assert.equal(st.byManagement.CURRENT.trades,0);
 assert.equal(st.bySide.LONG.trades,0);assert.equal(st.byKind.MOVE_REVERSAL.trades,1);
 assert.equal(st.pumpQuick.trades,1);assert.equal(st.pumpQuick.bySide.LONG.trades,1);assert.equal(st.byTrigger.PUMP_FADE_QUICK.trades,1);
 assert.equal(ex.readinessRows().length,1);assert.equal(ex.readinessRows()[0].management,'TRADER_LADDER');
 const quickRows=ex.pumpQuickReadinessRows();assert.equal(quickRows.length,1);assert.equal(quickRows[0].management,'PUMP_QUICK');
 const sum=evaluateReadiness({scalpRows:[...ex.readinessRows(),...quickRows],quickRows,scalpScope:null});
 assert.equal(sum.groups.find(g=>g.group==='SCALP_ALL').trades,1,'a quick row passed as a scalp row is dropped');
 assert.equal(sum.groups.find(g=>g.group==='PUMP_QUICK').trades,1);assert.ok(READY_GROUPS.includes('PUMP_QUICK'));
 const scoped=evaluateReadiness({scalpRows:ex.readinessRows(),quickRows,scalpScope:ex.managementScope()});
 assert.equal(scoped.groups.find(g=>g.group==='SCALP_ALL').trades,1);
 // Testnet total: signal + scalp + quick; the scalp figure without it.
 const tn=testnetStats({records:[],mode:'TESTNET',scalpStats:st});
 assert.equal(tn.scalp.trades,1);assert.equal(tn.pumpQuick.trades,1);assert.equal(tn.all.trades,2);
 assert.match(testnetSummaryHTML(tn,{scalpOnly:true}),/알림 역매매/);
 // Journal line and the reports summary.
 const q=ex.store.closed.find(x=>x.trigger==='PUMP_FADE_QUICK'),line=journalLine(q);
 assert.equal(line.trigger,'PUMP_FADE_QUICK');assert.equal(line.management,'PUMP_QUICK');assert.equal(line.pumpQuick.holdMin,5);
 const js=summarizeJournal([{...line,exit:{...line.exit,reason:'PUMP_QUICK_TIME_EXIT'}},{...journalLine(ex.store.closed[1]),exit:{reason:'LADDER_TAKE_PROFIT'}}]);
 assert.equal(js.all.trades,1);assert.equal(js.pumpQuick.all.trades,1);assert.equal(js.byTrigger.PUMP_FADE_QUICK.trades,1);assert.equal(js.byManagement.PUMP_QUICK,undefined);
});

test('readiness group PUMP_QUICK: the scalp criteria unchanged (100 trades, PF 1.3, both halves, big loss 5x), its own label, no TRADER_LADDER scope line',()=>{
 const T=Date.parse('2026-12-01T00:00:00Z');
 const rows=n=>Array.from({length:n},(_,i)=>({direction:'LONG',closedAt:T+i*60000,closeReason:(i+1)%4===0?'STOP':'ALL_TARGETS',netUSD:(i+1)%4===0?-1:2,management:'PUMP_QUICK'}));
 const g99=scalpGroupReadiness(rows(99),{group:'PUMP_QUICK'}),g100=scalpGroupReadiness(rows(100),{group:'PUMP_QUICK'});
 assert.equal(g99.ready,false);assert.equal(g99.checks.trades,false);assert.equal(g100.ready,true);
 assert.equal(g100.minTrades,100);assert.equal(g100.minProfitFactor,1.3);assert.equal(g100.bigLoss.max,5);
 const losing=scalpGroupReadiness(rows(100).map((x,i)=>i<50?{...x,netUSD:-Math.abs(x.netUSD)}:x),{group:'PUMP_QUICK'});
 assert.equal(losing.checks.halves,false);assert.equal(losing.ready,false);
 assert.match(g100.line,/^알림 역매매 100\/100건/);
 const m=readinessMessage(g100,{scope:{management:'TRADER_LADDER',since:T}});
 assert.match(m,/알림 역매매\(체결\)/);assert.doesNotMatch(m,/카피식 추매/);
 const s=evaluateReadiness({scalpRows:[],pumpRecords:[],quickRows:rows(10)});
 assert.match(readyReplyText(s),/알림 역매매 10\/100건/);assert.match(readyReplyText(s),/알림 역매매 기준: 단타 기준과 같음/);
});

test('screen badge and pump panel: "알림 역매매·N분" on the quick fade, its figures on the pump-alert panel',()=>{
 assert.match(scalpBadge('MOVE_REVERSAL','PUMP_FADE_QUICK',5),/알림 역매매·5분/);
 assert.match(scalpBadge('MOVE_REVERSAL','PUMP_FADE_QUICK',15),/알림 역매매·15분/);
 assert.match(scalpBadge('MOVE_REVERSAL','PUMP_ALERT'),/공습·2%/);
 const html=pumpAlertsHTML({count:3,last24h:3,byHorizon:{},quickTrades:{trades:2,winRatePct:50,netUSD:1.5},quick:{on:true,holdMin:5,slPct:6,tpPct:8}});
 assert.match(html,/알림 역매매<b>2건 · 50%/);assert.match(html,/5분 보유 · 손절 6% · 익절 8%/);
 assert.match(pumpAlertsHTML({count:0,byHorizon:{},quick:{on:false}}),/알림 역매매 \(꺼짐\)/);
});

test('pump-alert book: the alert keeps the trigger of its decision; the summary splits by arrow and gives the fade excursion quantiles and per-alert 5 / 15-min fade',()=>{
 const book=new PumpAlertBook({now:()=>T0});
 const r=book.record({id:1,chat:'bot',date:T0,text:'🚨 공습경보 SOLUSDT\n변동성 11.6% ↓\nlow 96 ↔ high 108.4\n현재 96.5 (틱 492)'});
 assert.equal(r.recorded,true);
 book.attachScalp(r.key,{entered:true,trigger:'PUMP_FADE_QUICK'});assert.equal(book.find(r.key).scalp.trigger,'PUMP_FADE_QUICK');
 const h=(net,mfe,mae)=>({fade:{netPct:net,mfePct:mfe,maePct:mae},follow:{netPct:-net-.34,mfePct:mae,maePct:mfe}});
 const recs=[{at:1,symbol:'A',dir:'DOWN',track:{horizons:{5:h(2,3,1),15:h(1,4,2)}},scalp:{entered:true,trigger:'PUMP_FADE_QUICK'}},
  {at:2,symbol:'B',dir:'UP',track:{horizons:{5:h(-1,1,3),15:h(-2,1,5)}}},{at:3,symbol:'C',dir:'DOWN',track:{horizons:{5:h(0,2,2)}}}];
 const s=summarizePumpAlerts(recs,{now:10});
 assert.deepEqual([s.byDir.DOWN[5].n,s.byDir.DOWN[5].fadeNetPct,s.byDir.UP[5].fadeNetPct],[2,1,-1]);
 assert.deepEqual([s.fadeExcursion[5].n,s.fadeExcursion[5].mfeP50,s.fadeExcursion[5].maeP50],[3,2,2]);
 assert.equal(s.fadeExcursion[15].n,2);
 const a=s.recent.find(x=>x.symbol==='A');assert.deepEqual(a.fade[5],{net:2,mfe:3,mae:1});assert.equal(a.scalpTrigger,'PUMP_FADE_QUICK');
 assert.deepEqual(s.recent.find(x=>x.symbol==='C').fade,{5:{net:0,mfe:2,mae:2}});
});

// Review 2026-12-01 (signal-reviewer): failures around the venue must never leave a quick-fade position unmanaged.
test('lost entry answer: the market-only entry is never dropped on a PostOnly child it did not send; the fill is recovered with its stop, target and deadline',async()=>{
 const v=venue({realGetOrder:true,lostEntry:true}),{ex,clock}=make({v});ex.arm();
 const r=await ex.pumpAlert({...ALERT,at:T0});
 assert.equal(r.reason,'UNKNOWN');const p=ex.store.open[0];
 assert.equal(p.status,'UNKNOWN');assert.equal(p.unknownOrder,undefined,'no maker child id for a market-only entry');
 assert.equal((await ex.pumpAlert({...ALERT,symbol:'ETHUSDT',key:'777:9',at:T0})).reason,'UNRESOLVED_ORDER_STATE','new entries wait while the outcome is unknown');
 // The venue answers again, but its all-symbols list does not show the new position on the first check.
 v.lookupUp();v.hideBulk=1;
 clock.t=T0+6000;await ex.reconcile();
 assert.equal(ex.store.open.length,1,'not dropped on one empty read');assert.equal(ex.store.open[0].status,'UNKNOWN');
 clock.t=T0+12000;await ex.reconcile();
 const q=ex.store.open[0];assert.equal(q.status,'OPEN');assert.equal(q.filled,1.03);
 assert.ok(q.stopOrderId,'the attached stop is adopted');assert.ok(q.tpOrderIds[0],'the take-profit is placed');
 assert.equal(q.deadline,T0+5*60000,'the deadline from the entry is kept');
 clock.t=q.deadline;await ex.reconcile();
 assert.equal(v.size,0);assert.equal(ex.store.closed.at(-1).closeReason,'PUMP_QUICK_TIME_EXIT');
 assert.ok(v.orders.get(q.stopOrderId).status==='CANCELED'&&v.orders.get(q.tpOrderIds[0]).status==='CANCELED');
 // An entry that really did not fill is still dropped, after the two reads and the symbol check.
 {const v2=venue({realGetOrder:true}),{ex:ex2,clock:c2}=make({v:v2});ex2.arm();
  v2.client.placeOrder=async()=>{throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'})};
  assert.equal((await ex2.pumpAlert({...ALERT,at:T0})).reason,'UNKNOWN');
  for(const dt of [6000,12000])(c2.t=T0+dt,await ex2.reconcile());
  assert.equal(ex2.store.open.length,0);assert.ok(ex2.store.events.some(e=>e.type==='ENTRY_NOT_FILLED'))}
});

test('time exit partly filled: the stop and target stay while a position is left, the rest is closed on the next check, then both are cancelled',async()=>{
 const v=venue({exitFill:.5}),{ex,clock}=make({v});ex.arm();
 await ex.pumpAlert({...ALERT,at:T0});const p=ex.store.open[0],stopId=p.stopOrderId,tpId=p.tpOrderIds[0];
 clock.t=p.deadline;await ex.reconcile();
 assert.ok(v.size>0,'half left on the venue');
 assert.equal(ex.store.open.length,1,'kept in the ledger');assert.equal(ex.store.open[0].exitReason,'PUMP_QUICK_TIME_EXIT');
 assert.equal(v.orders.get(stopId).status,'NEW','the stop stays');assert.equal(v.orders.get(tpId).status,'NEW','the target stays');
 v.client.placeOrder=(orig=>async(o,x)=>{if(o.type==='MARKET'&&o.reduceOnly){v.calls.push({op:'order',...o});const q=Number(o.quantity);const before=v.size;v.fill({quantity:String(q)},v.avg);return {order:{orderId:'rest',status:'FILLED',executedQty:String(before),avgPrice:String(v.avg)}}}return orig(o,x)})(v.client.placeOrder);
 clock.t=p.deadline+5000;await ex.reconcile();
 const exits=placed(v,'MARKET').filter(o=>o.reduceOnly==='true');
 assert.equal(exits.length,2);assert.equal(exits[1].quantity,String(+(1.03-1.03*.5).toFixed(8)),'only what is left');
 assert.equal(v.size,0);assert.equal(ex.store.open.length,0);
 assert.equal(ex.store.closed.at(-1).closeReason,'PUMP_QUICK_TIME_EXIT');
 assert.equal(v.orders.get(stopId).status,'CANCELED');assert.equal(v.orders.get(tpId).status,'CANCELED');
});

test('time exit when the close answer is lost or the position cannot be read: nothing is cancelled until the venue reads flat',async()=>{
 const v=venue(),{ex,clock}=make({v});ex.arm();
 await ex.pumpAlert({...ALERT,at:T0});const p=ex.store.open[0],stopId=p.stopOrderId;
 const orig=v.client.positions;let symbolReads=0;
 v.client.positions=async vs=>{if(vs&&clock.t>=p.deadline&&symbolReads++===1)throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'});return orig(vs)};
 clock.t=p.deadline;await ex.reconcile();
 assert.equal(v.size,0,'the close went through');assert.equal(ex.store.open.length,1,'but the flat read failed: kept');
 assert.equal(v.orders.get(stopId).status,'NEW');
 clock.t=p.deadline+5000;await ex.reconcile();clock.t=p.deadline+10000;await ex.reconcile();
 assert.equal(ex.store.open.length,0);assert.equal(ex.store.closed.at(-1).closeReason,'PUMP_QUICK_TIME_EXIT');assert.equal(v.orders.get(stopId).status,'CANCELED');
 assert.equal(placed(v,'MARKET').filter(o=>o.reduceOnly==='true').length,1,'no second close sent for a flat position');
});

test('deadline reached after the stop already closed it (the all-symbols list still shows it): booked as STOP, no time-exit order',async()=>{
 const v=venue(),{ex,clock}=make({v});ex.arm();
 await ex.pumpAlert({...ALERT,at:T0});const p=ex.store.open[0];
 v.bulk=v.rows();v.fill(v.orders.get(p.stopOrderId),p.stop);
 clock.t=p.deadline;await ex.reconcile();
 assert.equal(placed(v,'MARKET').filter(o=>o.reduceOnly==='true').length,0);
 assert.equal(ex.store.open.length,0);assert.equal(ex.store.closed.at(-1).closeReason,'STOP');
 assert.equal(v.orders.get(p.tpOrderIds[0]).status,'CANCELED');
});

test('reports: scalp ledger rows carry their trigger and management, so the quick fade is told apart there too',()=>{
 const s=ledgerSummary({closed:[{symbol:'SOLUSDT',direction:'LONG',closedAt:T0,netUSD:-1,trigger:'PUMP_FADE_QUICK',management:'PUMP_QUICK'},
  {symbol:'ETHUSDT',direction:'SHORT',closedAt:T0+1,netUSD:2,trigger:'SCAN',management:'TRADER_LADDER'},{symbol:'XUSDT',closedAt:T0+2,netUSD:1,trigger:'bad value <x>'}],
  open:[{symbol:'BNBUSDT',direction:'LONG',status:'OPEN',trigger:'PUMP_FADE_QUICK',management:'PUMP_QUICK',avg:1,stop:.94}],events:[]},{now:T0+10});
 assert.deepEqual(s.trades.map(x=>[x.trigger,x.management]),[['PUMP_FADE_QUICK','PUMP_QUICK'],['SCAN','TRADER_LADDER'],[undefined,undefined]]);
 assert.deepEqual([s.open[0].trigger,s.open[0].management],['PUMP_FADE_QUICK','PUMP_QUICK']);
});

test('SCALP_PUMP_ALERTS=on keeps the older modes: the quick fade yields every alert (review 2026-12-01)',async()=>{
 const src=(await import('node:fs')).readFileSync(new URL('../scalp_executor.mjs',import.meta.url),'utf8');
 const route=src.slice(src.indexOf('async #pumpQuickRoute('),src.indexOf('async #pumpQuickRoute(')+600);
 assert.match(route,/if\(this\.config\.pumpAlerts!==false\)return null;/);
});
