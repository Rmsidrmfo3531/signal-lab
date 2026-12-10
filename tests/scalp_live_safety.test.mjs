import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ScalpExecutor,scalpExecConfig,scalpLiveExecConfig,SCALP_LIVE_CONFIRM_TOKEN} from '../scalp_executor.mjs';
import {scalpEventText,SCALP_LIVE_LABEL} from '../scalp_telegram.mjs';
import {tagOrigins,createVenuePositionsReader} from '../venue_positions.mjs';
import {venuePositionsHTML,copyHTML} from '../public/live_control.js';
import {RealTrailingManager} from '../real_trailing.mjs';

const I=300000,BUCKET=Math.floor(Date.parse('2026-11-16T03:00:00Z')/I),T0=BUCKET*I+5000;
function crash({move=6,volume=10,lastOpen=(BUCKET-1)*I,wick=.8}={}){
 const rows=[];let p=100;const push=(o,h,l,c,v)=>rows.push([0,o,h,l,c,v]);
 for(let i=0;i<50;i++){const o=p,c=p+(i%2?.05:-.05);push(o,Math.max(o,c)+.1,Math.min(o,c)-.1,c,100);p=c}
 for(let i=0;i<4;i++){const o=p,c=p-move/4;push(o,o+.05,c-.1,c,100*volume*(i===3?1:.5));p=c}
 push(p,p+.15,p-wick,p+.1,80*volume);
 return rows.map((r,i)=>{const t=lastOpen-(rows.length-1-i)*I;return [t,...r.slice(1,6).map(String),t+I-1,String(r[5]*r[4])]});
}
const up4h=now=>Array.from({length:301},(_,i)=>{const t=now-(301-i)*4*3600000-1000,c=50+i*.1;return [t,String(c),String(c+.2),String(c-.2),String(c),'1000',t+4*3600000-1,'1']});
const ENTRY=Number(crash().at(-1)[4]),PX=+(ENTRY+.02).toFixed(2);
const SOL={symbol:'SOLUSDT',venueSymbol:'SOL-USDT',tickSize:'0.01',quantityStep:'0.01',minQuantityBase:'0.01',minNotionalUSDT:2,tradable:true};

function liveVenue({failStop=false,fillAt=PX,fillAdd=true,maxLev=20}={}){
 const calls=[],orders=new Map();let amt=0,avg=0,mark=0,id=1;
 const add=(p,extra={})=>{const o={orderId:String(id++),...p,status:'NEW',...extra};orders.set(o.orderId,o);return o};
 const client={mode:'LIVE',
  positionMode:async()=>({dualSidePosition:false}),
  marginType:async()=>({marginType:'CROSSED'}),
  setMarginType:async()=>({}),
  leverage:async()=>({maxLongLeverage:maxLev,maxShortLeverage:maxLev}),
  setLeverage:async(s,side,l)=>({leverage:l}),
  positions:async()=>amt!==0?[{symbol:'SOL-USDT',positionSide:'BOTH',positionAmt:String(amt),avgPrice:String(avg),markPrice:String(mark||avg),unrealizedProfit:String(((mark||avg)-avg)*amt)}]:[],
  openOrders:async()=>({orders:[...orders.values()].filter(o=>o.status==='NEW')}),
  getOrder:async(s,{orderId,clientOrderId})=>({order:[...orders.values()].find(o=>orderId?o.orderId===orderId:o.clientOrderId===clientOrderId)??null}),
  cancelOrder:async(s,oid)=>{calls.push({op:'cancel',oid});const o=orders.get(oid);if(o&&o.status==='NEW')o.status='CANCELED';return {}},
  placeOrder:async(p,{beforeSend}={})=>{
   const reason=beforeSend?.();if(reason)throw Object.assign(Error(reason),{code:'ENTRY_NOT_SENT',reason});
   calls.push({op:'order',...p});
   if(failStop&&p.type==='STOP_MARKET')throw Object.assign(Error('stop rejected'),{code:'VENUE_ERROR_99'});
   if(p.type==='STOP_MARKET'||p.type==='TAKE_PROFIT'||p.type==='TAKE_PROFIT_MARKET'){
    return {order:add(p)};
   }
   if(p.type==='LIMIT'&&p.timeInForce==='IOC'){
    if(!fillAdd)return {order:add(p,{status:'EXPIRED',executedQty:'0'})};
    const q=Number(p.quantity),fillPx=mark||Number(p.price);
    const canFill=p.side==='BUY'?Number(p.price)>=fillPx-1e-9:Number(p.price)<=fillPx+1e-9;
    if(!canFill)return {order:add(p,{status:'EXPIRED',executedQty:'0'})};
    avg=(avg*Math.abs(amt)+fillPx*q)/(Math.abs(amt)+q);amt=+(amt+(p.side==='SELL'?-q:q)).toFixed(8);
    return {order:add(p,{status:'FILLED',executedQty:String(q),avgPrice:String(fillPx)})};
   }
   if(p.type==='MARKET'){
    const q=Number(p.quantity);
    if(p.reduceOnly==='true'){amt=0;return {order:add(p,{status:'FILLED',executedQty:String(q),avgPrice:String(mark||fillAt)})}}
    avg=fillAt;amt=+(amt+(p.side==='SELL'?-q:q)).toFixed(8);
    return {order:add(p,{status:'FILLED',executedQty:String(q),avgPrice:String(fillAt)})};
   }
   return {order:add(p,{status:'CANCELED',executedQty:'0'})};
  },
 };
 return {client,calls,orders,setMark:v=>{mark=v},setPos:(a,p2)=>{amt=a;avg=p2;mark=p2}};
}

function makeLiveExec({v,env={},balance=async()=>({equity:2000,available:1600}),bookOf=async()=>({ok:true,bid:PX-0.01,ask:PX+0.01,mid:PX}),orderflow=null,now=()=>T0,dir=null,onEvent=()=>{}}={}){
 const config=scalpLiveExecConfig({
  // These tests cover the live rails of the CURRENT management (repeat IOC scale-in, its hard stop moves). TRADER_LADDER is
  // the live default since 2026-12-01 (tests/scalp_live_ladder.test.mjs); CURRENT stays one env away.
  SCALP_LIVE_MANAGEMENT:'CURRENT',
  SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,
  SCALP_MAKER_ENTRY:'off',SCALP_TREND_MODE:'on',SCALP_ZONE_SIGNALS:'off',
  SCALP_MIN_SCORE:'0',SCALP_BTC_GUARD:'off',SCALP_STOP_LOSS:'off',SCALP_SCALE_IN:'on',
  ...env,
 });
 const candles=async(sym,int)=>int==='5m'?crash():up4h(now());
 const ex=new ScalpExecutor({
  config,client:v.client,
  fileName:'scalp-store-live.json',journalFileName:'scalp-journal-live.jsonl',signalsFileName:'scalp-signals-live.jsonl',
  contracts:async()=>new Map([['SOLUSDT',SOL]]),
  tickers:async()=>[{symbol:'SOL-USDT',lastPrice:String(PX),quoteVolume:'50000000'}],
  candles,trendCandles:async()=>up4h(now()),
  priceOf:async()=>PX,markOf:async()=>PX,bookOf,orderflow,balance,now,
  directory:dir,log:()=>{},onEvent,
 });
 ex.arm();
 return ex;
}

test('scalpLiveExecConfig requires double opt-in while testnet scalpExecConfig keeps refusing LIVE',()=>{
 const off=scalpLiveExecConfig({});
 assert.equal(off.mode,'OFF');assert.equal(off.allowLive,false);assert.equal(off.refused,null);

 const unconfirmed=scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE'});
 assert.equal(unconfirmed.mode,'OFF');assert.equal(unconfirmed.refused,'LIVE_CONFIRM_REQUIRED');assert.equal(unconfirmed.allowLive,false);

 const live=scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN});
 assert.equal(live.mode,'LIVE');assert.equal(live.allowLive,true);
 // Default $2,500 cap (user 2026-12-03): sized on available margin up to $2,500 unless overridden.
 assert.equal(live.balanceCapUSD,2500);assert.equal(live.capitalBasis,'AVAILABLE');
 // The live-only rails below are unchanged by that switch.
 assert.equal(live.dailyLossPct,3);assert.equal(live.pumpQuick,false);
 assert.equal(live.hardStopRoePct,85);
 assert.equal(live.minFreeAccountMarginPct,20);
 assert.equal(live.maxOpen,3);assert.equal(live.maxSameSide,3);assert.equal(live.maxOpenWhenAdding,2);
 assert.equal(live.maxSpreadPct,0.25);
 assert.equal(live.preFundingWindowMin,15);assert.equal(live.preFundingExtremePct,0.3);
 assert.equal(live.scaleInMarketFallback,false);assert.equal(live.scaleInRetrySlippagePct,1.1);
 assert.equal(live.pumpAlerts,false);

 // Testnet path contract stays 100% untouched.
 const refusedTestnet=scalpExecConfig({SCALP_EXEC_MODE:'LIVE'});
 assert.equal(refusedTestnet.mode,'OFF');assert.equal(refusedTestnet.refused,'LIVE_REFUSED');
 assert.throws(()=>new ScalpExecutor({config:{...scalpExecConfig({}),mode:'LIVE'}}),/SCALP_TESTNET_ONLY/);
});

test('LIVE exchange-side catastrophic hard STOP_MARKET (-85% ROE): placed on entry, kept in reconcile, updated on scale-in, fails safe if rejected',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'scalp-live-hs-'));
 let clock=T0;
 const events=[];
 const v=liveVenue();
 const ex=makeLiveExec({v,now:()=>clock,dir,onEvent:e=>events.push(e)});
 const st=await ex.scan(clock);
 assert.equal(st.entered,1);
 assert.equal(ex.store.open.length,1);
 const p=ex.store.open[0];
 assert.equal(p.mode,'LIVE');
 assert.ok(p.hardStopOrderId,'hard stop order id saved');
 assert.ok(p.hardStopPrice>0&&p.hardStopPrice<p.avg,'LONG hard stop sits below avg');
 const stopOrders=v.calls.filter(c=>c.op==='order'&&c.type==='STOP_MARKET');
 assert.equal(stopOrders.length,1);
 assert.equal(stopOrders[0].closePosition,'true');
 assert.equal(stopOrders[0].workingType,'MARK_PRICE');
 assert.ok(events.some(e=>e.type==='HARD_STOP_PLACED'&&e.mode==='LIVE'));
 // Separate live ledger files are written, never testnet scalp-store.json.
 assert.equal(fs.existsSync(path.join(dir,'scalp-store-live.json')),true);
 assert.equal(fs.existsSync(path.join(dir,'scalp-store.json')),false);

 // Telegram OPENED notice uses live label and includes exchange hard stop price.
 const openedEvt=events.find(e=>e.type==='OPENED');
 const tg=scalpEventText(openedEvt);
 assert.ok(tg.includes(SCALP_LIVE_LABEL));
 assert.ok(tg.includes('거래소 비상스탑'));

 // Reconcile NEVER retires the hard stop when hardStopRoePct > 0.
 const firstStopId=p.hardStopOrderId;
 clock+=10000;
 await ex.reconcile();
 assert.equal(v.orders.get(firstStopId)?.status,'NEW');

 // Scale-in fill updates avg entry and moves the exchange hard stop to the new avg, cancelling the old stop.
 clock+=I+5000;
 const lowerMark=+(p.avg*0.975).toFixed(2);
 v.setMark(lowerMark);
 await ex.reconcile();
 assert.equal(p.scaleIn.count,1);
 assert.notEqual(p.hardStopOrderId,firstStopId,'hard stop replaced after scale-in');
 assert.ok(p.hardStopPrice<Number(stopOrders[0].stopPrice),'LONG hard stop moved down with lower avg');
 assert.equal(v.orders.get(firstStopId)?.status,'CANCELED','old hard stop canceled after new stop confirmed');
 assert.ok(events.some(e=>e.type==='HARD_STOP_UPDATED'));

 // Fail-safe: if exchange rejects hard stop on entry, immediately emergency-close and disarm.
 const vFail=liveVenue({failStop:true});
 const exFail=makeLiveExec({v:vFail,now:()=>T0});
 const stFail=await exFail.scan(T0);
 assert.equal(stFail.entered,0);
 assert.equal(exFail.armed,false,'disarmed on NO_PROTECTIVE_STOP');
 assert.equal(exFail.store.open.length,0,'emergency closed');
});

test('emergency close resumes after restart and retries only the confirmed remainder',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'scalp-emergency-restart-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const v=liveVenue({failStop:true}),place=v.client.placeOrder,read=v.client.positions,lookup=v.client.getOrder;
 const emergencyOrders=[];let result=null,initialOrder=null,bulkDown=false,transientFlat=false,clock=T0;
 v.client.placeOrder=async(p,options)=>{
  if(!p.reduceOnly||p.type!=='MARKET')return place(p,options);
  emergencyOrders.push(p);
  if(emergencyOrders.length>1)return place(p,options);
  initialOrder={symbol:p.symbol,orderId:'first-exit',clientOrderId:p.clientOrderId,status:'NEW',executedQty:'0'};
  return {order:initialOrder};
 };
 v.client.getOrder=async(symbol,ids)=>ids.clientOrderId===initialOrder?.clientOrderId||ids.orderId==='first-exit'?{order:result}:lookup(symbol,ids);
 v.client.positions=async symbol=>{
  if(!symbol&&bulkDown)throw Error('bulk unavailable');
  if(symbol&&transientFlat){transientFlat=false;return []}
  return read(symbol);
 };
 const start=()=>makeLiveExec({v,dir,env:{SCALP_LIVE_MANAGEMENT:'TRADER_LADDER'},now:()=>clock});
 let ex=start();await ex.scan(clock);
 const qty=Number(emergencyOrders[0].quantity),filled=2,left=+(qty-filled).toFixed(10);
 assert.ok(left>0);
 assert.equal(ex.store.closed.length,0);
 assert.equal(ex.status().positions[0].marketExitPending,true);
 assert.equal(ex.armed,false);
 const id=ex.store.open[0].id;
 ex=start();bulkDown=true;clock+=15000;await ex.reconcile();
 assert.equal(ex.store.open[0].id,id);
 assert.equal((await ex.closePosition(id)).error,'SYMBOL_BUSY');
 assert.equal(emergencyOrders.length,1,'an unavailable receipt never triggers a second market order');

 result={...initialOrder,status:'CANCELED',executedQty:String(filled),avgPrice:String(PX)};
 transientFlat=true;
 clock+=15000;await ex.reconcile();
 assert.equal(ex.store.closed.length,0,'a single empty symbol snapshot conflicts with the terminal partial receipt');
 clock+=15000;await ex.reconcile();
 assert.equal(ex.store.open[0].size,qty,'the venue position has not reflected the partial fill yet');
 assert.equal(emergencyOrders.length,1);
 v.setPos(left,PX);clock+=15000;await ex.reconcile();
 assert.equal(ex.store.open[0].size,left);
 assert.equal(ex.store.closed.length,0);

 ex=start();clock+=15000;await ex.reconcile();
 assert.equal(emergencyOrders.length,2);
 assert.notEqual(emergencyOrders[0].clientOrderId,emergencyOrders[1].clientOrderId);
 assert.equal(Number(emergencyOrders[1].quantity),left);
 assert.equal((await read()).length,0);
 assert.equal(ex.store.open.length,0);
 assert.equal(ex.store.closed[0].closeReason,'NO_STOP');
 assert.equal(ex.store.closed[0].exitFills.length,2);
 assert.equal(ex.store.closed[0].marketExit,undefined);
});

test('emergency close keeps mixed manual quantity and needs a readable position after a terminal fill',async()=>{
 const v=liveVenue({failStop:true}),place=v.client.placeOrder,read=v.client.positions;
 const manual=3;let stopFailed=false,submitted=false,badRead=true,ownQty=0;
 v.client.positions=async symbol=>{
  if(symbol&&submitted&&badRead)return {invalid:true};
  const rows=await read(symbol);
  return symbol&&stopFailed&&!submitted?rows.map(row=>({...row,positionAmt:String(Number(row.positionAmt)+manual)})):rows;
 };
 v.client.placeOrder=async(p,options)=>{
  if(!p.reduceOnly||p.type!=='MARKET')return place(p,options);
  submitted=true;ownQty=Number(p.quantity);v.setPos(manual,PX);
  return {order:{orderId:'emergency',symbol:p.symbol,status:'FILLED',executedQty:p.quantity,avgPrice:String(PX)}};
 };
 const ex=makeLiveExec({v,env:{SCALP_LIVE_MANAGEMENT:'TRADER_LADDER'},onEvent:e=>{if(e.type==='STOP_FAILED')stopFailed=true}});
 await ex.scan(T0);
 assert.ok(ownQty>0);
 assert.equal(ex.store.open.length,1,'a FILLED acknowledgement alone does not close the ledger');
 assert.equal(ex.store.open[0].size,ownQty);
 assert.equal(ex.store.closed.length,0);
 badRead=false;await ex.reconcile();
 assert.equal(ex.store.open.length,0);
 assert.equal(ex.store.closed[0].manualSeen,true);
 assert.equal(ex.store.closed[0].closeReason,'NO_STOP');
 assert.equal(Number((await read())[0].positionAmt),manual);
});

test('final-line close keeps the live hard stop while the market order is still pending',async()=>{
 const v=liveVenue(),place=v.client.placeOrder;let clock=T0,sends=0;
 v.client.placeOrder=async(p,options)=>{
  if(p.type!=='MARKET'||!p.reduceOnly)return place(p,options);
  sends++;
  return {order:{orderId:'pending-final-line',symbol:p.symbol,status:'NEW',executedQty:'0'}};
 };
 const ex=makeLiveExec({v,env:{SCALP_LIVE_MANAGEMENT:'TRADER_LADDER'},now:()=>clock});
 await ex.scan(clock);
 const [p]=ex.store.open,stop=p.hardStopOrderId;
 v.setMark(p.avg*.8);clock+=15000;await ex.reconcile();
 assert.equal(sends,1);
 assert.equal(ex.store.open[0],p);
 assert.equal(ex.store.closed.length,0);
 assert.equal(v.orders.get(stop)?.status,'NEW');
 assert.equal(ex.status().positions[0].marketExitPending,true);
 clock+=15000;await ex.reconcile();
 assert.equal(sends,1);
 assert.equal(v.orders.get(stop)?.status,'NEW');
});

test('LIVE execution guards: ACCOUNT_MARGIN_RESERVE, SPREAD_TOO_WIDE, PRE_FUNDING_EXTREME, and bounded IOC scale-in (no MARKET fallback)',async()=>{
 // 1) Real-account free margin < 20% -> ACCOUNT_MARGIN_RESERVE
 const v1=liveVenue();
 const ex1=makeLiveExec({v:v1,balance:async()=>({equity:2000,available:300})}); // 15% free < 20%
 await ex1.scan(T0);
 assert.equal(ex1.store.open.length,0);
 assert.equal(ex1.store.skips.at(-1)?.reason,'ACCOUNT_MARGIN_RESERVE');

 // 2) Wide bid-ask spread > 0.25% -> SPREAD_TOO_WIDE
 const v2=liveVenue();
 const ex2=makeLiveExec({v:v2,bookOf:async()=>({ok:true,bid:PX*0.997,ask:PX*1.003,mid:PX})}); // 0.60% spread
 await ex2.scan(T0);
 assert.equal(ex2.store.open.length,0);
 assert.equal(ex2.store.skips.at(-1)?.reason,'SPREAD_TOO_WIDE');

 // 3) Adverse extreme funding within 15m of settlement -> PRE_FUNDING_EXTREME
 const v3=liveVenue();
 const ex3=makeLiveExec({
  v:v3,
  orderflow:async()=>({ok:true,funding:{ratePct:0.35,nextFundingTime:T0+10*60000}}),
 });
 await ex3.scan(T0);
 assert.equal(ex3.store.open.length,0);
 assert.equal(ex3.store.skips.at(-1)?.reason,'PRE_FUNDING_EXTREME');

 // Favorable funding (negative for LONG) within 15m is ALLOWED.
 const v3b=liveVenue();
 const ex3b=makeLiveExec({
  v:v3b,
  orderflow:async()=>({ok:true,funding:{ratePct:-0.35,nextFundingTime:T0+10*60000}}),
 });
 await ex3b.scan(T0);
 assert.equal(ex3b.store.open.length,1);

 // 4) LIVE scale-in with NOT_FILLED retries IOC with bounded 1.1% slip and NEVER falls back to MARKET.
 let clock=T0;
 const v4=liveVenue({fillAdd:false});
 const ex4=makeLiveExec({v:v4,now:()=>clock});
 await ex4.scan(clock);
 assert.equal(ex4.store.open.length,1);
 const p=ex4.store.open[0];
 clock+=I+5000;
 v4.setMark(+(p.avg*0.975).toFixed(2));
 await ex4.reconcile(); // 1st IOC -> NOT_FILLED
 assert.equal(p.scaleIn.lastReason,'NOT_FILLED');
 clock+=20000;
 await ex4.reconcile(); // 2nd widened IOC -> still NOT_FILLED, NO MARKET fallback on LIVE
 const mktOrders=v4.calls.filter(c=>c.op==='order'&&c.type==='MARKET');
 assert.equal(mktOrders.length,1,'only initial entry was MARKET; scale-in never fell back to MARKET');
});

test('origin:scalp tagging, cachedRows(), #real 단타 badge & pilot panel, and RealTrailingManager skip',async()=>{
 const rows=[
  {symbol:'BTCUSDT',venueSymbol:'BTC-USDT',direction:'LONG',size:0.1,avg:90000,mark:91000,margin:900,leverage:10,marginMode:'CROSSED',unrealized:100,roePct:11.1},
  {symbol:'SOLUSDT',venueSymbol:'SOL-USDT',direction:'LONG',size:2,avg:100,mark:105,margin:20,leverage:10,marginMode:'CROSSED',unrealized:10,roePct:50},
  {symbol:'ETHUSDT',venueSymbol:'ETH-USDT',direction:'SHORT',size:1,avg:3000,mark:2950,margin:300,leverage:10,marginMode:'CROSSED',unrealized:50,roePct:16.7},
 ];
 const tagged=tagOrigins(rows,[{symbol:'BTCUSDT',venueSymbol:'BTC-USDT',direction:'LONG',status:'OPEN'}],[{symbol:'SOLUSDT',venueSymbol:'SOL-USDT',direction:'LONG',status:'OPEN'}]);
 assert.deepEqual(tagged.map(r=>[r.symbol,r.origin]),[['BTCUSDT','copy'],['SOLUSDT','scalp'],['ETHUSDT','manual']]);

 const reader=createVenuePositionsReader({
  read:async()=>[{symbol:'ETH-USDT',positionSide:'BOTH',positionAmt:'-1',avgPrice:'3000',markPrice:'2950',unrealizedProfit:'50',leverage:'10'}],
 });
 await reader.snapshot([],[]);
 assert.equal(reader.cachedRows().length,1);
 assert.equal(reader.cachedRows()[0].symbol,'ETHUSDT');

 // #real venuePositionsHTML renders 단타 badge and count without treating scalp as manual.
 const vpHtml=venuePositionsHTML({mode:'LIVE',venuePositions:tagged,stopChecked:true},[]);
 assert.ok(vpHtml.includes('<span class="vp-badge scalp">단타</span>'));
 assert.ok(vpHtml.includes('단타 1개'));

 // copyHTML shows pilot panel ONLY when liveScalp.mode==='LIVE'.
 const baseCopy={mode:'LIVE',enabled:true,armed:false,positions:[],closed:[],events:[],venuePositions:tagged};
 assert.equal(copyHTML(baseCopy).includes('되돌림 단타 · 실계좌 파일럿'),false);
 const withLiveScalp=copyHTML({...baseCopy,liveScalp:{mode:'LIVE',armed:false,positions:[],settings:{balanceCapUSD:500,hardStopRoePct:85,minFreeAccountMarginPct:40,maxOpen:3,maxSameSide:2,maxSpreadPct:0.25,dailyLossPct:3},stats:{trades:0,todayNetUSD:0}}});
 assert.ok(withLiveScalp.includes('되돌림 단타 · 실계좌 파일럿'));
 assert.ok(withLiveScalp.includes('data-live-scalp-arm'));

 // RealTrailingManager skips origin:'scalp' so it never conflicts with live scalp trailing.
 const actions=[];
 const tm=new RealTrailingManager({executeAction:async a=>{actions.push(a);return {ok:true}}});
 tm.configure({enabled:true,applyToManual:true,applyToCopy:true,partialLockRoePct:15});
 await tm.evaluate([tagged[1]]); // SOLUSDT origin:'scalp' at +50% ROE
 assert.equal(actions.length,0,'RealTrailingManager never acts on origin:scalp');
});

test('LIVE scalp auto-rearm persists ON across updates & restarts while respecting initial OFF, manual disarm, and safety stops',async()=>{
 const {scalpLiveRearmable,scalpLiveRearmOnBoot}=await import('../real_safety.mjs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'scalp-live-rearm-'));
 const v=liveVenue();
 const config=scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN});

 // 1) Fresh install before ever clicking arm: autoRearm is false -> stays OFF on boot.
 const fresh=new ScalpExecutor({config,client:v.client,fileName:'scalp-store-live.json',directory:dir,log:()=>{}});
 assert.equal(fresh.store.autoRearm,false);
 assert.equal(scalpLiveRearmOnBoot({liveEnabled:true,autoRearm:fresh.store.autoRearm,userPaused:fresh.store.userPaused}),false);

 // 2) After arm(), autoRearm persists to disk -> next instance re-arms automatically on both update and normal restart.
 fresh.arm();
 assert.equal(fresh.store.autoRearm,true);
 assert.equal(fresh.store.userPaused,false);
 const reloaded=new ScalpExecutor({config,client:v.client,fileName:'scalp-store-live.json',directory:dir,log:()=>{}});
 assert.equal(reloaded.store.autoRearm,true);
 assert.equal(reloaded.store.userPaused,false);
 assert.equal(scalpLiveRearmOnBoot({liveEnabled:true,autoRearm:reloaded.store.autoRearm,userPaused:reloaded.store.userPaused}),true,'normal restart restores ON');
 assert.equal(scalpLiveRearmOnBoot({marker:{scalpLiveArmed:true,at:1000},now:2000,liveEnabled:true,autoRearm:reloaded.store.autoRearm,userPaused:reloaded.store.userPaused}),true,'update restart restores ON');
 assert.equal(scalpLiveRearmOnBoot({marker:{scalpLiveArmed:true,at:1000},now:1000+16*60000,liveEnabled:true,autoRearm:reloaded.store.autoRearm,userPaused:reloaded.store.userPaused}),false,'stale update marker refused');
 assert.equal(scalpLiveRearmable({liveEnabled:true,autoRearm:true,breakerTripped:true}),false,'circuit breaker blocks rearm');
 assert.equal(scalpLiveRearmable({liveEnabled:true,autoRearm:true,dailyStopped:true}),false,'daily loss stop blocks rearm');
 assert.equal(scalpLiveRearmable({liveEnabled:true,autoRearm:true,killSwitch:true}),false,'kill switch blocks rearm');

 // 3) Manual disarm turns autoRearm off & sets userPaused -> stays OFF across updates and restarts.
 reloaded.arm();
 reloaded.disarm('MANUAL');
 assert.equal(reloaded.store.autoRearm,false);
 assert.equal(reloaded.store.userPaused,true);
 const afterPause=new ScalpExecutor({config,client:v.client,fileName:'scalp-store-live.json',directory:dir,log:()=>{}});
 assert.equal(scalpLiveRearmOnBoot({liveEnabled:true,autoRearm:afterPause.store.autoRearm,userPaused:afterPause.store.userPaused}),false,'manual pause stays OFF');

 // 4) NO_PROTECTIVE_STOP clears autoRearm so broken exchange stops never re-arm in a loop.
 afterPause.arm();
 afterPause.disarm('NO_PROTECTIVE_STOP');
 assert.equal(afterPause.store.autoRearm,false);
 assert.equal(scalpLiveRearmOnBoot({liveEnabled:true,autoRearm:afterPause.store.autoRearm,userPaused:afterPause.store.userPaused}),false);
});

test('LIVE scalp defaults (2026-12-03): AVAILABLE basis, $2,500 default cap, TRADER_LADDER; EQUITY / cap=0 / CURRENT on request',async()=>{
 const {copyHTML}=await import('../public/live_control.js');
 // 1) Default (user 2026-12-03): AVAILABLE + $2,500 cap + TRADER_LADDER, whatever the testnet SCALP_MANAGEMENT says.
 const def=scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_MANAGEMENT:'CURRENT'});
 assert.equal(def.capitalBasis,'AVAILABLE');
 assert.equal(def.balanceCapUSD,2500);
 assert.equal(def.liveLadder,true);
 assert.equal(def.management,'TRADER_LADDER');
 // Back to the old ways one env at a time.
 const old=scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_LIVE_CAPITAL_BASIS:'EQUITY',SCALP_LIVE_CAPITAL_CAP_USD:'500',SCALP_LIVE_MANAGEMENT:'current'});
 assert.equal(old.capitalBasis,'EQUITY');assert.equal(old.balanceCapUSD,500);assert.equal(old.management,'CURRENT');assert.equal(old.liveLadder,false);

 // 2) Explicit AVAILABLE 100% (cap=0) + TRADER_LADDER removes the $2,500 cap
 const cfg=scalpLiveExecConfig({
  SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,
  SCALP_LIVE_CAPITAL_BASIS:'AVAILABLE',SCALP_LIVE_CAPITAL_CAP_USD:'0',SCALP_LIVE_MANAGEMENT:'TRADER_LADDER',
 });
 assert.equal(cfg.capitalBasis,'AVAILABLE');
 assert.equal(cfg.balanceCapUSD,0);
 assert.equal(cfg.liveLadder,true);
 assert.equal(cfg.management,'TRADER_LADDER');

 let curBal={equity:2650,available:1633};
 const v=liveVenue();
 const clock={t:1_700_000_000_000};
 const ex=new ScalpExecutor({config:cfg,client:v.client,balance:async()=>curBal,now:()=>clock.t,log:()=>{}});
 assert.equal(ex.status().settings.management,'TRADER_LADDER');
 assert.equal(ex.status().settings.capitalBasis,'AVAILABLE');
 assert.equal(ex.status().settings.balanceCapUSD,null);

 // Live status fetches funds using 100% of real-time available margin ($1,633, not $2,650 or $500)
 await ex.liveStatus();
 assert.equal(ex.funds.equity,1633);
 assert.equal(ex.funds.available,1633);
 assert.equal(ex.funds.accountEquity,2650);
 assert.equal(ex.funds.accountAvailable,1633);

 // As available margin changes in real time, funds.equity tracks 100% of it
 clock.t+=20_000;
 curBal={equity:2700,available:2100};
 await ex.liveStatus();
 assert.equal(ex.funds.equity,2100);
 assert.equal(ex.funds.available,2100);

 // UI copyHTML reflects real-time available margin 100% + 사다리 분할
 const html=copyHTML({mode:'LIVE',enabled:true,armed:false,positions:[],closed:[],events:[],liveScalp:{mode:'LIVE',armed:false,positions:[],settings:{balanceCapUSD:null,capitalBasis:'AVAILABLE',management:'TRADER_LADDER',hardStopRoePct:85,minFreeAccountMarginPct:40,maxOpen:3,maxSameSide:2,maxSpreadPct:0.25,dailyLossPct:3},stats:{trades:0,todayNetUSD:0}}});
 assert.ok(html.includes('실시간 가용 증거금 100%'),html);
 assert.ok(html.includes('사다리 분할'),html);
});

test('LIVE scalp Telegram alerts are labeled simply as 단타 ([단타] and 단타 | ...), include merged runner/score metadata, and suppress duplicate fill notices when manualLedger is active',async()=>{
 const {realTradeMessage}=await import('../live_telegram.mjs');
 const fs=await import('node:fs');
 const vm=await import('node:vm');
 assert.equal(SCALP_LIVE_LABEL,'[단타]');
 const open=realTradeMessage(
  {type:'MANUAL_OPEN',fromFills:true,alertOrigin:'SCALP',symbol:'SOLUSDT',direction:'SHORT',leverage:10,size:1,fillPrice:150,at:Date.UTC(2026,10,30,4,0,0)},
  {availableMargin:1500,scalpMeta:{score:84,grade:'A',reason:'5m 급등 +10.2% 되돌림 28%(꼬리) · 4H 하락'}},
 );
 assert.ok(open.text.startsWith('단타 | 신규 진입'),open.text);
 assert.ok(open.text.includes('🎯 84점(A급) · 5m 급등 +10.2% 되돌림 28%(꼬리) · 4H 하락'),open.text);
 const reduce=realTradeMessage(
  {type:'MANUAL_REDUCE',fromFills:true,alertOrigin:'SCALP',symbol:'USELESSUSDT',direction:'SHORT',leverage:10,size:1417.09,to:3306.56,netUSD:1.41,netSource:'EXCHANGE_FILLS',at:Date.UTC(2026,10,30,4,5,0)},
  {availableMargin:997.398,scalpRunner:{bePrice:0.0312,trailPct:0.5}},
 );
 assert.ok(reduce.text.startsWith('단타 | 부분 익절'),reduce.text);
 assert.ok(reduce.text.includes('러너 트레일링 중 · 본전스탑 0.0312'),reduce.text);
 const close=realTradeMessage({type:'MANUAL_SETTLED',fromFills:true,alertOrigin:'SCALP',symbol:'SOLUSDT',direction:'SHORT',leverage:10,size:1,netUSD:5.2,netSource:'EXCHANGE_FILLS',at:Date.UTC(2026,10,30,4,10,0)},{availableMargin:1505.2});
 assert.ok(close.text.startsWith('단타 | 전량 익절'),close.text);
 // Verify server.mjs scalpLiveNotice suppresses duplicate fill events when manualLedger is active, while keeping safety/problem notices.
 const src=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 const start=src.indexOf('const SCALP_LIVE_TG_EVENTS='),end=src.indexOf('const realTradeMessages=');
 assert.ok(start>0&&end>start);
 const sse=[],tg=[];let settles=0;
 const ctx={tradeAlertPriority:()=>0,reportsDirty:false,manualLedger:{settle:()=>{settles++;return Promise.resolve()}},scalpEventText:e=>`TXT:${e.type}`,send:(ch,p)=>sse.push({ch,p}),sendTradeTelegram:t=>tg.push(t)};
 vm.runInNewContext(src.slice(start,end)+'\nthis.scalpLiveNotice=scalpLiveNotice;',ctx);
 for(const type of ['OPENED','SCALE_IN_FILLED','PARTIAL_TAKE_PROFIT','CLOSED'])ctx.scalpLiveNotice({mode:'LIVE',type,symbol:'USELESSUSDT'});
 assert.equal(sse.length,0,'fill events must not fire duplicate browser live-notice');
 assert.equal(tg.length,0,'fill events must not fire duplicate Telegram notice');
 assert.equal(settles,4,'each fill event nudges manualLedger.settle()');
 ctx.scalpLiveNotice({mode:'LIVE',type:'STOP_FAILED',symbol:'USELESSUSDT'});
 assert.equal(sse.length,1,'safety/problem alerts still broadcast');
 assert.equal(tg.length,1,'safety/problem alerts still send Telegram');
});

test('SCALP_LIVE_MIN_SCORE overrides live minScore independently of testnet SCALP_MIN_SCORE',async()=>{
 const {copyHTML}=await import('../public/live_control.js');
 const env={SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_MIN_SCORE:'70',SCALP_LIVE_MIN_SCORE:'80'};
 assert.equal(scalpExecConfig(env).minScore,70);
 assert.equal(scalpLiveExecConfig(env).minScore,80);
 assert.equal(scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_MIN_SCORE:'72'}).minScore,72);
 const html=copyHTML({mode:'LIVE',enabled:true,armed:false,positions:[],closed:[],events:[],liveScalp:{mode:'LIVE',armed:false,positions:[],settings:{minScore:80,balanceCapUSD:null,capitalBasis:'AVAILABLE',management:'TRADER_LADDER',hardStopRoePct:85,minFreeAccountMarginPct:40,maxOpen:3,maxSameSide:2,maxSpreadPct:0.25,dailyLossPct:3},stats:{trades:0,todayNetUSD:0}}});
 assert.ok(html.includes('최소 <b>80점</b>'),html);
});

test('#real 최근 종료 merges liveScalp.closed with 단타 badge and counts them in copyStats',async()=>{
 const {copyHTML,mergedCloses,copyStats}=await import('../public/live_control.js');
 const payload={
  mode:'LIVE',enabled:true,armed:true,positions:[],events:[],
  closed:[{symbol:'EVAAUSDT',direction:'LONG',openedAt:1000,closedAt:2000,adds:0,netUSD:1.5,netSource:'EXCHANGE'}],
  manual:{closed:[{id:'m1',symbol:'BTCUSDT',direction:'LONG',openedAt:1000,closedAt:3000,adds:0,netUSD:10.0,netSource:'EXCHANGE'}]},
  liveScalp:{mode:'LIVE',armed:true,positions:[],settings:{minScore:70,balanceCapUSD:null,capitalBasis:'AVAILABLE',management:'TRADER_LADDER',hardStopRoePct:85,minFreeAccountMarginPct:40,maxOpen:5,maxSameSide:2,maxSpreadPct:0.25,dailyLossPct:3},
   closed:[{symbol:'ARIAUSDT',direction:'LONG',openedAt:3500,closedAt:4000,adds:0,netUSD:0.11,netSource:'EXCHANGE',closeReasonKo:'사다리 익절'}],
   stats:{trades:1,todayNetUSD:0.11}},
 };
 const rows=mergedCloses(payload);
 assert.equal(rows.length,3);
 assert.equal(rows[0].symbol,'ARIAUSDT');
 assert.equal(rows[0].origin,'scalp');
 const st=copyStats(payload,{confirmedOnly:true});
 assert.equal(st.scalp.n,1);
 assert.equal(st.all.n,3);
 const html=copyHTML(payload);
 assert.ok(html.includes('ARIAUSDT'),html);
 assert.ok(html.includes('<span class="vp-badge scalp">단타</span>'),html);
 assert.ok(html.includes('전체 3건'),html);
});

test('scalp planned add levels and partial-TP runner status render in tagOrigins, #real venuePositionsHTML, and Telegram /pos',async()=>{
 const {formatPositionCell}=await import('../account_alerts.mjs');
 const {venuePositionsHTML}=await import('../public/live_control.js');
 const scalpOpen=[
  {status:'OPEN',symbol:'SOLUSDT',venueSymbol:'SOL-USDT',direction:'SHORT',avg:100,tickSize:'0.01',openedAt:Date.now()-600000,
   ladder:{units:[2,2,4,8],filled:1,state:'WATCH',lastFill:100,spacingPct:2.5}},
  {status:'OPEN',symbol:'PIEVERSEUSDT',venueSymbol:'PIEVERSE-USDT',direction:'SHORT',avg:3.1911,tickSize:'0.0001',openedAt:Date.now()-1200000,
   ladder:{units:[2,2,4,8],filled:1,state:'COMPLETE',lastFill:3.1911,spacingPct:2.5,runner:{bePrice:3.1859,trailPct:0.8,peakPrice:3.17}}},
 ];
 const venueRows=[
  {symbol:'SOLUSDT',venueSymbol:'SOL-USDT',direction:'SHORT',size:5,avg:100,mark:100.5,margin:50,leverage:10,marginMode:'CROSSED',unrealized:-2.5,roePct:-5},
  {symbol:'PIEVERSEUSDT',venueSymbol:'PIEVERSE-USDT',direction:'SHORT',size:37.08,avg:3.1911,mark:3.1734,margin:16.9,leverage:7,marginMode:'CROSSED',unrealized:0.65,roePct:3.9},
 ];
 const tagged=tagOrigins(venueRows,[],scalpOpen);
 assert.equal(tagged[0].origin,'scalp');
 assert.equal(tagged[0].scalpLadder.plannedAdds.length,3);
 assert.equal(tagged[0].scalpLadder.plannedAdds[0].price,102.5);
 assert.equal(tagged[1].scalpLadder.plannedAdds.length,0);
 assert.equal(tagged[1].scalpLadder.runner.bePrice,3.1859);

 const html=venuePositionsHTML({mode:'LIVE',venuePositions:tagged},[]);
 assert.ok(html.includes('vp-ladder-row'),html);
 assert.ok(html.includes('1/4단계'),html);
 assert.ok(html.includes('<i>2차</i><b>102.5</b>'),html);
 assert.ok(html.includes('반익절 러너'),html);
 assert.ok(html.includes('<i>본전스탑</i><b>3.1859</b>'),html);

 const tg0=formatPositionCell(tagged[0]);
 assert.ok(tg0.includes('단타 1/4단계 · 추매 예정 $102.5'),tg0);
 const tg1=formatPositionCell(tagged[1]);
 assert.ok(tg1.includes('단타 반익절 러너'),tg1);
 assert.ok(tg1.includes('3.1859'),tg1);
});

test('LIVE #ensureHardStop: transient openOrders failure does not place duplicate stop or emit STOP_FAILED; 110406 recovers own stop and respects manual stop',async()=>{
 // 1. Transient openOrders failure while recorded hard stop is intact -> no duplicate placeOrder, no STOP_FAILED.
 {
  let clock=T0;
  const v=liveVenue();
  const stopFailed=[];
  const ex=makeLiveExec({v,env:{SCALP_LIVE_MANAGEMENT:'TRADER_LADDER'},now:()=>clock,onEvent:e=>{if(e.type==='STOP_FAILED')stopFailed.push(e)}});
  await ex.scan(clock);
  assert.equal(ex.store.open.length,1);
  const p=ex.store.open[0];
  const origStopId=p.hardStopOrderId;
  assert.ok(origStopId,'initial hard stop placed');
  const origPlace=v.client.placeOrder,origOpenOrders=v.client.openOrders;
  let extraStopCalls=0;
  v.client.openOrders=async()=>{throw Object.assign(Error('timeout'),{code:'TIMEOUT'})};
  v.client.placeOrder=async params=>{if(params.type==='STOP_MARKET')extraStopCalls++;return origPlace(params)};
  clock+=65000;
  await ex.reconcile();
  assert.equal(extraStopCalls,0,'must not send duplicate STOP_MARKET when openOrders transiently fails');
  assert.equal(stopFailed.length,0,'must not emit false STOP_FAILED on transient openOrders failure');
  assert.equal(p.hardStopOrderId,origStopId,'recorded hardStopOrderId preserved');
  v.client.openOrders=origOpenOrders;v.client.placeOrder=origPlace;
 }

 // 2. 110406 when own stop exists on exchange even if hardStopOrderId was cleared -> re-attaches without STOP_FAILED.
 {
  let clock=T0;
  const v=liveVenue();
  const stopFailed=[];
  const ex=makeLiveExec({v,env:{SCALP_LIVE_MANAGEMENT:'TRADER_LADDER'},now:()=>clock,onEvent:e=>{if(e.type==='STOP_FAILED')stopFailed.push(e)}});
  await ex.scan(clock);
  const p=ex.store.open[0];
  const origStopId=p.hardStopOrderId;
  p.hardStopOrderId=p.stopOrderId=null;
  p.hardStopVerifiedAt=0;
  const origOpenOrders=v.client.openOrders,origPlace=v.client.placeOrder;
  let openCalls=0;
  v.client.openOrders=async sym=>{openCalls++;if(openCalls===1)throw Object.assign(Error('timeout'),{code:'TIMEOUT'});return origOpenOrders(sym)};
  v.client.placeOrder=async params=>{if(params.type==='STOP_MARKET')throw Object.assign(Error('A Stop Loss order already exists'),{code:'VENUE_ERROR_110406'});return origPlace(params)};
  clock+=65000;
  await ex.reconcile();
  assert.equal(stopFailed.length,0,'re-attaching own stop on 110406 must not emit STOP_FAILED');
  assert.equal(p.hardStopOrderId,origStopId,'own stop re-attached from fresh openOrders');
 }

 // 3. User manual STOP_MARKET on the same lane -> respected (never canceled or adopted into stopIds, no STOP_FAILED spam).
 {
  let clock=T0;
  const v=liveVenue();
  const stopFailed=[];
  const ex=makeLiveExec({v,env:{SCALP_LIVE_MANAGEMENT:'TRADER_LADDER'},now:()=>clock,onEvent:e=>{if(e.type==='STOP_FAILED')stopFailed.push(e)}});
  await ex.scan(clock);
  const p=ex.store.open[0];
  v.orders.clear();
  p.hardStopOrderId=p.stopOrderId=null;
  p.stopIds=[];
  p.hardStopVerifiedAt=0;
  v.orders.set('manual-sl-1',{orderId:'manual-sl-1',symbol:p.venueSymbol,type:'STOP_MARKET',side:'SELL',positionSide:'LONG',stopPrice:'88',closePosition:'true',status:'NEW',clientOrderId:'user-manual-sl'});
  let canceledManual=false;
  const origCancel=v.client.cancelOrder;
  v.client.cancelOrder=async(sym,oid)=>{if(oid==='manual-sl-1')canceledManual=true;return origCancel(sym,oid)};
  clock+=65000;
  await ex.reconcile();
  assert.equal(canceledManual,false,'must never cancel user manual stop');
  assert.equal(p.stopIds.includes('manual-sl-1'),false,'must never adopt user manual stop into stopIds');
  assert.equal(stopFailed.length,0,'must not emit false STOP_FAILED when lane already has manual stop');
 }
});





