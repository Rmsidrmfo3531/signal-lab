// 실계좌 단타 = 테스트넷 방식 (user 2026-12-01 09:31 / 09:35 "(나) 매매 방식까지 테스트넷과 똑같이: 카피식 추매와 한 코인 20%
// 한도까지 맞춥니다", "리스크 감수를 할거고 남은 증거금을 실시간으로 계산해서 매매를 하도록 해", "진행해 이제"): TRADER_LADDER by
// default, 20 % / 60 % on the available margin read at each entry and add, no $ cap; the live-only rails unchanged and also
// applied to the ladder adds. Fake BingX client only: no network, no orders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {ScalpExecutor,scalpExecConfig,scalpLiveExecConfig,scalpLiveConfigSummary,scalpLiveCapitalBasis,scalpLiveManagementOf,SCALP_LIVE_CONFIRM_TOKEN,SCALP_LIVE_DEFAULTS,SCALP_LIVE_SIZING_ENV} from '../scalp_executor.mjs';
import {TRADER_LADDER} from '../scalp_ladder.mjs';
import {placeMakerThenMarket} from '../maker_order.mjs';
import {VenueHttpError} from '../bingx_market.mjs';
import {ledgerSummary} from '../reports_push.mjs';
import {KlineCache,withCandleSource} from '../kline_stream.mjs';
import {bingxKlineRows} from '../venue_charts.mjs';

const I=300000,H=3600000,BUCKET=Math.floor(Date.parse('2026-11-16T03:00:00Z')/I),T0=BUCKET*I+5000;
function crash({lastOpen=(BUCKET-1)*I}={}){
 const rows=[];let p=100;const push=(o,h,l,c,v)=>rows.push([0,o,h,l,c,v]);
 for(let i=0;i<50;i++){const o=p,c=p+(i%2?.05:-.05);push(o,Math.max(o,c)+.1,Math.min(o,c)-.1,c,100);p=c}
 for(let i=0;i<4;i++){const o=p,c=p-6/4;push(o,o+.05,c-.1,c,100*10*(i===3?1:.5));p=c}
 push(p,p+.15,p-.8,p+.1,800);
 return rows.map((r,i)=>{const t=lastOpen-(rows.length-1-i)*I;return [t,...r.slice(1,6).map(String),t+I-1,String(r[5]*r[4])]});
}
const up4h=now=>Array.from({length:301},(_,i)=>{const t=now-(301-i)*4*H-1000,c=50+i*.1;return [t,String(c),String(c+.2),String(c-.2),String(c),'1000',t+4*H-1,'1']});
const hourly=now=>Array.from({length:40},(_,i)=>{const t=now-(40-i)*H-1000,c=94;return [t,String(c),String(c*1.002),String(c*.998),String(c),'1000',t+H-1,'1']});
const ENTRY=Number(crash().at(-1)[4]),PX=+(ENTRY+.02).toFixed(2);
const SOL={symbol:'SOLUSDT',venueSymbol:'SOL-USDT',tickSize:'0.01',quantityStep:'0.01',minQuantityBase:'0.01',minNotionalUSDT:2,tradable:true};
const LIVE_ENV={SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_ZONE_SIGNALS:'off',SCALP_MIN_SCORE:'0',SCALP_BTC_GUARD:'off',SCALP_STOP_LOSS:'off'};
// The add-rail test drops the available margin to a few hundred dollars, where the 3 % day-loss stop would also fire on the
// add level's unrealized loss; it raises that stop to keep the rails apart (the stop itself is tested on its own below).
const NO_DAY_STOP={SCALP_LIVE_DAILY_LOSS_PCT:'15'};

/** One-way BingX fake (LONG only): PostOnly never rests (CANCELED, 0), IOC fills at the mark when its price allows it. */
function fakeVenue({mode='LIVE'}={}){
 const st={amt:0,avg:0,mark:0},orders=new Map(),calls=[];let id=1;
 const add=(p,extra={})=>{const o={orderId:String(id++),...p,status:'NEW',...extra};orders.set(o.orderId,o);return o};
 const buy=(q,price)=>{st.avg=(st.avg*st.amt+price*q)/(st.amt+q);st.amt=+(st.amt+q).toFixed(8)};
 const v={calls,orders,st,iocFill:true,manual(q){if(!st.amt)st.avg=st.mark||PX;buy(q,st.mark||PX)},setMark(x){st.mark=x}};
 v.client={mode,
  positionMode:async()=>({dualSidePosition:false}),marginType:async()=>({marginType:'CROSSED'}),setMarginType:async()=>({}),
  leverage:async()=>({maxLongLeverage:20,maxShortLeverage:20}),setLeverage:async(s,side,l)=>({leverage:l}),
  positions:async()=>st.amt>0?[{symbol:'SOL-USDT',positionSide:'BOTH',positionAmt:String(st.amt),avgPrice:String(st.avg),markPrice:String(st.mark||st.avg),unrealizedProfit:String(((st.mark||st.avg)-st.avg)*st.amt)}]:[],
  openOrders:async()=>({orders:[...orders.values()].filter(o=>o.status==='NEW')}),
  getOrder:async(s,{orderId,clientOrderId})=>{
   const o=[...orders.values()].find(o=>orderId?o.orderId===String(orderId):o.clientOrderId===clientOrderId)??null;
   // Gate.io (API v4): a client id (text) finds an order only while it rests and for 60 s after; then, and for an id never
   // sent, HTTP 404 ORDER_NOT_FOUND (live_clients.mjs: VenueHttpError, message = the answer's label).
   if(v.gateLookup&&(!o||!orderId&&o.status!=='NEW'))throw new VenueHttpError('HTTP_404',v.gateLookup);
   return {order:o};
  },
  cancelOrder:async(s,oid,opt={})=>{const o=oid?orders.get(String(oid)):[...orders.values()].find(x=>x.clientOrderId===opt.clientOrderId);if(o&&o.status==='NEW')o.status='CANCELED';return {}},
  placeOrder:async(p,{beforeSend}={})=>{
   const reason=beforeSend?.();if(reason)throw Object.assign(Error(reason),{code:'ENTRY_NOT_SENT',reason});
   calls.push(p);const q=Number(p.quantity),mark=st.mark||PX,reduce=String(p.reduceOnly)==='true';
   if(/STOP|TAKE_PROFIT/.test(p.type))return {order:add(p)};
   if(p.timeInForce==='PostOnly')return {order:add(p,{status:'CANCELED',executedQty:'0'})};
   if(p.type==='LIMIT'&&p.timeInForce==='IOC'){
    const can=p.side==='BUY'?Number(p.price)>=mark-1e-9:Number(p.price)<=mark+1e-9;
    if(!can||(!reduce&&!v.iocFill))return {order:add(p,{status:'EXPIRED',executedQty:'0'})};
    if(reduce){if(q>st.amt+1e-9)throw Object.assign(Error('reduce only'),{code:'VENUE_ERROR_101205'});const f=v.reduceFill?v.reduceFill(q):q;st.amt=+(st.amt-f).toFixed(8);
     return {order:add(p,{status:f<q?'CANCELED':'FILLED',executedQty:String(f),avgPrice:String(mark)})}}
    buy(q,mark);
    return {order:add(p,{status:'FILLED',executedQty:String(q),avgPrice:String(mark)})};
   }
   if(p.type==='MARKET'){
    if(reduce){if(q>st.amt+1e-9)throw Object.assign(Error('reduce only'),{code:'VENUE_ERROR_101205'});st.amt=+(st.amt-q).toFixed(8)}else buy(q,mark);
    return {order:add(p,{status:'FILLED',executedQty:String(q),avgPrice:String(mark)})};
   }
   return {order:add(p,{status:'CANCELED',executedQty:'0'})};
  }};
 return v;
}
function makeExec({v,env={},live=true,v8Entries=false,balance={equity:2000,available:1600},clock={t:T0},book={bid:PX-.01,ask:PX+.01},events=[],dir=null,contract=SOL}){
 const config=live?scalpLiveExecConfig({...LIVE_ENV,...env},{v8Entries}):scalpExecConfig({SCALP_ZONE_SIGNALS:'off',SCALP_MIN_SCORE:'0',SCALP_BTC_GUARD:'off',SCALP_STOP_LOSS:'off',...env});
 const bal=typeof balance==='function'?balance:async()=>balance;
 const ex=new ScalpExecutor({config,client:v.client,contracts:async()=>new Map([['SOLUSDT',contract]]),
  tickers:async()=>[{symbol:'SOL-USDT',lastPrice:String(PX),quoteVolume:'50000000'}],
  candles:async(s,iv)=>iv==='5m'?crash():iv==='1h'?hourly(clock.t):up4h(clock.t),trendCandles:async()=>up4h(clock.t),zoneCandles:async()=>[],
  priceOf:async()=>v.st.mark||PX,markOf:async()=>v.st.mark||PX,bookOf:async()=>{const b=typeof book==='function'?book():book;return {ok:true,...b,mid:(b.bid+b.ask)/2}},
  balance:bal,now:()=>clock.t,directory:dir,log:()=>{},onEvent:e=>events.push(e)});
 ex.arm();return ex;
}
const addOrders=v=>v.calls.filter(c=>/L\d+n\d+/.test(c.clientOrderId||'')&&String(c.reduceOnly)!=='true');
const nextAddMark=p=>+(Math.floor(p.ladder.lastFill*(1-p.ladder.spacingPct/100)*100)/100-.02).toFixed(2);

test('defaults: TRADER_LADDER, AVAILABLE basis, $2,500 cap, 40 % / 90 % / max 3 open (2 when adding); the live-only rails unchanged; OFF without the double opt-in',()=>{
 // shortSizeMult: the real-account SHORT ladder x 0.5 (user 2026-12-08 23:45, tests/scalp_live_short_size.test.mjs).
 assert.deepEqual({...SCALP_LIVE_DEFAULTS},{management:'TRADER_LADDER',capitalBasis:'AVAILABLE',balanceCapUSD:2500,maxMarginPct:40,maxTotalMarginPct:90,shortSizeMult:0.5});
 const c=scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN});
 const t=scalpExecConfig({});
 assert.equal(c.management,'TRADER_LADDER');assert.equal(c.liveLadder,true);assert.equal(c.capitalBasis,'AVAILABLE');assert.equal(c.balanceCapUSD,2500);
 assert.equal(c.maxMarginPct,40);assert.equal(c.maxTotalMarginPct,90);assert.equal(c.ladderCapShare,0.80);
 for(const k of ['ladderMakerWaitMs','emergencyStopRoePct','scoreTierSizing','sessionWeighting','stopLossEnabled'])assert.deepEqual(c[k],t[k],k);
 assert.deepEqual(c.ladderSteps,[2,2,4,6]);assert.equal(c.ladderSpacingMinPct,3.0);assert.equal(c.ladderSpacingAtrMult,1.1);
 assert.equal(c.ladderTpNetPct,0.8);assert.equal(c.ladderPartialPct,30);assert.equal(c.ladderTrailPct,0.5);assert.equal(c.sessionEuMult,1.0);
 assert.deepEqual(c.scoreTierMults,{B:0.5,'B+':0.75,A:1.0,'A+':1.25,S:1.4});
 assert.equal(c.ladderMaxHoldMin,1440);assert.equal(c.ladderFullStepMaxHoldMin,480);assert.equal(c.emergencyStopRoePct,75);assert.equal(c.ladderFullStepFinalLineRoePct,75);
 assert.equal(c.ladderDelayMinStep,3);assert.equal(c.shortMinMovePct,0);assert.equal(c.crimeGuardMode,'observe');
 assert.equal(c.dailyLossPct,3,'CURRENT open-risk budget only');assert.equal(c.hardStopRoePct,85);assert.equal(c.minFreeAccountMarginPct,20);assert.equal(c.maxSpreadPct,.25);
 assert.equal(c.preFundingWindowMin,15);assert.equal(c.preFundingExtremePct,.3);assert.equal(c.scaleInMarketFallback,false);assert.equal(c.scaleInRetrySlippagePct,1.1);
 assert.equal(c.pumpAlerts,false);assert.equal(c.pumpQuick,false);assert.equal(c.sweepDivTrade,false);
 assert.equal(c.maxOpen,3);assert.equal(c.maxSameSide,3);assert.equal(c.maxOpenWhenAdding,2);
 assert.equal(c.dailyRealizedLossPct,10);
 // Still OFF without both switches (no live by default).
 for(const env of [{},{SCALP_LIVE_MODE:'LIVE'},{SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN},{SCALP_LIVE_MODE:'TESTNET',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN}]){
  const off=scalpLiveExecConfig(env);assert.equal(off.mode,'OFF');assert.equal(off.allowLive,false);
  assert.throws(()=>new ScalpExecutor({config:off,client:{mode:'LIVE'}}),/SCALP_TESTNET_ONLY/);
 }
 // Parsers: CURRENT is the only way back; EQUITY-like words pick the equity basis, anything else the (smaller) available one.
 assert.equal(scalpLiveManagementOf('current'),'CURRENT');assert.equal(scalpLiveManagementOf(''),'TRADER_LADDER');assert.equal(scalpLiveManagementOf('LADDER'),'TRADER_LADDER');
 assert.equal(scalpLiveCapitalBasis('equity'),'EQUITY');assert.equal(scalpLiveCapitalBasis(undefined),'AVAILABLE');assert.equal(scalpLiveCapitalBasis('free'),'AVAILABLE');
});

test('live v8 rollout keeps exposure limits and the active position policy across a restart',async t=>{
 const current=scalpLiveExecConfig(LIVE_ENV,{v8Entries:true});
 const baseline=scalpLiveExecConfig(LIVE_ENV);
 for(const key of ['maxOpen','maxSameSide','maxOpenWhenAdding','balanceCapUSD','maxMarginPct','maxTotalMarginPct','ladderShortSizeMult','scoreTierMults','crimeGuardMode','hardStopRoePct','dailyRealizedLossPct']){
  assert.deepEqual(current[key],baseline[key],key);
 }
 assert.equal(current.shortMinMovePct,3.5);
 for(const v8Entries of [false,true]){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'scalp-v8-rollout-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const clock={t:T0},v=fakeVenue();
  const first=makeExec({v,clock,dir,v8Entries});
  await first.scan(T0);
  const expected=v8Entries?current:baseline;
  const restarted=makeExec({v,clock,dir,v8Entries:true});
  const p=restarted.store.open[0],L=p.ladder;
  assert.deepEqual(L.plannedUnits,expected.ladderSteps);
  assert.equal(L.maxHoldMin,v8Entries?960:1440);
  assert.equal(L.fullStepMaxHoldMin,v8Entries?240:480);
  assert.equal(L.finalLineRoePct,75);
  assert.equal(L.fullStepFinalLineRoePct,v8Entries?60:undefined);
  const rules=L.entryRules??restarted.config.legacyLadderRules;
  assert.equal(rules.ladderDelayMinStep,v8Entries?2:3);
  v.setMark(p.avg*1.02);
  clock.t+=10000;
  await restarted.reconcile();
  assert.equal(L.runner?.takePct,v8Entries?20:30);
  assert.equal(L.runner?.trailPct,v8Entries?0.4:0.5);
 }
});

test('env overrides: every SCALP_LIVE_* sizing name set on the server replaces the new default, and the summary lists the names only',()=>{
 const env={SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_LIVE_CAPITAL_CAP_USD:'50',SCALP_LIVE_MAX_MARGIN_PCT:'10',SCALP_LIVE_MAX_TOTAL_MARGIN_PCT:'30',
  SCALP_LIVE_CAPITAL_BASIS:'EQUITY',SCALP_LIVE_MANAGEMENT:'CURRENT',SCALP_LIVE_TARGET_MARGIN_PCT:'0.5',BINGX_API_SECRET:'never-reported'};
 const c=scalpLiveExecConfig(env);
 assert.equal(c.balanceCapUSD,50);assert.equal(c.maxMarginPct,10);assert.equal(c.maxTotalMarginPct,30);assert.equal(c.capitalBasis,'EQUITY');assert.equal(c.management,'CURRENT');assert.equal(c.profitOnlyTargetMarginPct,.5);
 const s=scalpLiveConfigSummary(c,env);
 assert.deepEqual(s.envOverrides,['SCALP_LIVE_MANAGEMENT','SCALP_LIVE_CAPITAL_BASIS','SCALP_LIVE_CAPITAL_CAP_USD','SCALP_LIVE_MAX_MARGIN_PCT','SCALP_LIVE_MAX_TOTAL_MARGIN_PCT','SCALP_LIVE_TARGET_MARGIN_PCT']);
 assert.equal(s.balanceCapUSD,50);assert.equal(s.management,'CURRENT');assert.deepEqual(s.defaults,{...SCALP_LIVE_DEFAULTS});
 const text=JSON.stringify(s);assert.ok(!text.includes('never-reported')&&!text.includes(SCALP_LIVE_CONFIRM_TOKEN));
 // Key names pass the results upload's secret-field check (reports_push.mjs SECRET).
 for(const k of text.matchAll(/"([^"]+)":/g))assert.ok(!/(api[_-]?key|secret|token|password|passphrase|signature)/i.test(k[1]),k[1]);
 assert.ok(SCALP_LIVE_SIZING_ENV.every(k=>/^SCALP_[A-Z0-9_]+$/.test(k)));
 const none=scalpLiveConfigSummary(scalpLiveExecConfig({}),{});assert.equal(none.mode,'OFF');assert.deepEqual(none.envOverrides,[]);assert.equal(none.management,'TRADER_LADDER');
});

test('user 2026-12-01 "추매만 테스트넷처럼": a default A ladder at $1,600 available enters although its worst case is over 3 % (no OPEN_RISK_LIMIT on a real-account ladder); the testnet and CURRENT keep the test',async()=>{
 const v=fakeVenue(),ex=makeExec({v});
 const st=await ex.scan(T0);
 assert.equal(st.entered,1,JSON.stringify(ex.store.skips));
 const p=ex.store.open[0];
 assert.equal(p.management,'TRADER_LADDER');assert.equal(ex.config.dailyLossPct,3);
 // $1,600 available: 40% cap x 0.80 capShare = $512 margin, worst case $512 x 75 % + fees = $392.192 > 3 % = $48.
 assert.equal(p.ladder.reserveRiskUSD,392.192);assert.ok(p.ladder.reserveRiskUSD>1600*.03);
 assert.ok(!ex.store.skips.some(s=>s.reason==='OPEN_RISK_LIMIT'));
 // The testnet scalp without the shared budget (its own 3 %) still refuses the same ladder.
 const tv=fakeVenue({mode:'TESTNET'}),tx=makeExec({v:tv,live:false,balance:{equity:1600,available:1600}});
 await tx.scan(T0);assert.equal(tx.store.open.length,0);
 assert.equal(tx.store.skips.at(-1).reason,'OPEN_RISK_LIMIT');assert.equal(tx.store.skips.at(-1).detail,'$122.56 > $48.00');
 // A real-account CURRENT entry still has the test: $47.9 lost today + its own risk > 3 % of $1,600 = $48.
 const cv=fakeVenue(),cx=makeExec({v:cv,env:{SCALP_LIVE_MANAGEMENT:'CURRENT'}});
 cx.store.closed.push({id:'old',symbol:'ETHUSDT',venueSymbol:'ETH-USDT',direction:'LONG',status:'CLOSED',closedAt:T0-1000,openedAt:T0-60000,netUSD:-47.9,closeReason:'MAX_HOLD_EXIT',journaled:true});
 await cx.scan(T0);assert.equal(cx.store.open.length,0,JSON.stringify(cx.store.open[0]?.riskUSD));
 assert.equal(cx.store.skips.at(-1).reason,'OPEN_RISK_LIMIT');
 // ...while the same loss today does not refuse the ladder (only the stop itself, once reached, ends new entries).
 const lv=fakeVenue(),lx=makeExec({v:lv});
 lx.store.closed.push({id:'old',symbol:'ETHUSDT',venueSymbol:'ETH-USDT',direction:'LONG',status:'CLOSED',closedAt:T0-1000,openedAt:T0-60000,netUSD:-47.9,closeReason:'MAX_HOLD_EXIT',journaled:true});
 await lx.scan(T0);assert.equal(lx.store.open.length,1,JSON.stringify(lx.store.skips));
});

test('real-account ladder entries are still refused at the 20 % free margin, the 90 % total and per-coin caps (of the available margin)',async()=>{
 // 20 %: $300 free of $2,000 (15% < 20%).
 {const v=fakeVenue(),ex=makeExec({v,balance:{equity:2000,available:300}});await ex.scan(T0);
  assert.equal(ex.store.open.length,0);assert.equal(ex.store.skips.at(-1).reason,'ACCOUNT_MARGIN_RESERVE');assert.equal(v.calls.length,0)}
 // 90 %: another open ladder already holds $1,440 = 90 % of $1,600.
 {const v=fakeVenue(),ex=makeExec({v});
  ex.store.open.push({id:'held',symbol:'ETHUSDT',venueSymbol:'ETH-USDT',direction:'SHORT',status:'OPEN',management:'TRADER_LADDER',size:1,avg:100,leverage:10,
   ladder:{units:[2,2,4,8],filled:1,size:1,reserveMarginUSD:1440,reserveRiskUSD:1100,state:'WATCH'}});
  await ex.scan(T0);
  assert.equal(ex.store.open.length,1);assert.equal(ex.store.skips.at(-1).reason,'MARGIN_CAP');assert.equal(v.calls.length,0)}
 // per-coin cap (e.g. 20 % of $100 = $20): the venue minimum (1 SOL = $9.4 margin, +10 %) leaves fewer than 2 steps.
 {const v=fakeVenue(),ex=makeExec({v,env:{SCALP_LIVE_MAX_MARGIN_PCT:'20',SCALP_LIVE_TARGET_MARGIN_PCT:'10'},balance:{equity:200,available:100}});
  ex.contracts=async()=>new Map([['SOLUSDT',{...SOL,minQuantityBase:'1'}]]);
  await ex.scan(T0);
  assert.equal(ex.store.open.length,0);const s=ex.store.skips.at(-1);
  assert.equal(s.reason,'LADDER_BELOW_MINIMUM');assert.match(s.detail,/한도 \$20/);assert.equal(v.calls.length,0)}
});

test('the day-loss stop (user 2026-12-01 10:19: closed trades only, 5 % of the account equity) ends new first entries only: an open ladder keeps adding, taking profit, its final line, 24 h and the venue stop; also after a restart that day',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'scalp-live-daystop-'));
 const clock={t:T0},v=fakeVenue(),events=[];
 const ex=makeExec({v,clock,events,dir});await ex.scan(T0);const p=ex.store.open[0];
 const hsId=p.hardStopOrderId;assert.ok(hsId);
 // Today's closed scalp trades -$200.5 <= -10 % of the $2,000 equity -> stopped and switched off.
 ex.store.closed.push({id:'old',symbol:'ETHUSDT',venueSymbol:'ETH-USDT',direction:'LONG',status:'CLOSED',closedAt:T0-1000,openedAt:T0-60000,netUSD:-200.5,closeReason:'LADDER_FINAL_LINE',journaled:true,realized:{source:'EXCHANGE',netUSD:-200.5}});
 v.setMark(+(p.avg-1).toFixed(2));clock.t+=10000;await ex.reconcile();
 assert.equal(ex.isDailyStopped(),true);assert.equal(ex.armed,false);assert.equal(ex.store.dayStopPaused,true);
 assert.ok(events.some(e=>e.type==='DAILY_LOSS_LIMIT'));
 assert.equal(ex.store.open.length,1,'nothing closed by the stop');assert.equal(v.orders.get(hsId).status,'NEW','venue stop kept');
 // New first entries: none (switched off; arm refused for the day).
 assert.throws(()=>ex.arm(),/DAILY_LOSS_LIMIT/);
 const before=v.calls.length;await ex.scan(clock.t);assert.equal(v.calls.length,before,'no new entry order');
 // The open ladder still adds at its next level (IOC within 1.1 %, never market).
 v.setMark(nextAddMark(p));clock.t+=10000;await ex.reconcile();
 assert.equal(p.ladder.filled,2,String(p.ladder.lastReason));
 assert.ok(addOrders(v).some(c=>c.timeInForce==='IOC'));assert.equal(addOrders(v).filter(c=>c.type==='MARKET').length,0);
 // A restart the same day (a new executor from the same files, not switched on: arm is refused today): still adding.
 const ex3=new ScalpExecutor({config:ex.config,client:v.client,contracts:async()=>new Map([['SOLUSDT',SOL]]),tickers:async()=>[],candles:async(s,iv)=>iv==='1h'?hourly(clock.t):up4h(clock.t),
  trendCandles:async()=>up4h(clock.t),zoneCandles:async()=>[],priceOf:async()=>v.st.mark,markOf:async()=>v.st.mark,bookOf:async()=>({ok:true,bid:v.st.mark-.01,ask:v.st.mark+.01,mid:v.st.mark}),
  balance:async()=>({equity:2000,available:1600}),now:()=>clock.t,directory:dir,log:()=>{}});
 assert.equal(ex3.armed,false);assert.equal(ex3.store.dayStopPaused,true);assert.equal(ex3.isDailyStopped(),true);
 const q=ex3.store.open[0];assert.equal(q.ladder.filled,2);
 v.setMark(nextAddMark(q));clock.t+=10000;await ex3.reconcile();
 assert.equal(q.ladder.filled,3,String(q.ladder.lastReason));
 // Take profit still runs after the stop: 50% partial TP1 activates runner, then trailing pullback closes the rest.
 assert.throws(()=>ex3.arm(),/DAILY_LOSS_LIMIT/);
 v.setMark(+(q.ladder.tpPrice+.05).toFixed(2));
 clock.t+=10000;await ex3.reconcile();
 assert.ok(q.ladder.runner,'50% partial TP1 activated runner');
 {const rv=(await ex3.liveStatus()).positions.find(x=>x.id===q.id)?.ladderView?.runner; // 남은 시간 badge (Sung 2026-12-15): the runner's own clock
  assert.equal(rv?.at,q.ladder.runner.at);assert.equal(rv?.maxHoldMin,q.ladder.runner.maxHoldMin??null);}
 v.setMark(+(q.ladder.runner.bePrice-.05).toFixed(2));
 clock.t+=10000;await ex3.reconcile();
 assert.equal(ex3.store.open.length,0);assert.equal(ex3.store.closed.at(-1).closeReason,'LADDER_RUNNER_TRAIL');
 assert.equal(v.st.amt,0);
});

test('after the day-loss stop the final line and the 24 h close still run; a switch-off by hand (or the kill switch) stops the adds as before; the testnet stop still stops adds',async()=>{
 const stopToday=ex=>ex.store.closed.push({id:'old',symbol:'ETHUSDT',venueSymbol:'ETH-USDT',direction:'LONG',status:'CLOSED',closedAt:T0-1000,openedAt:T0-60000,netUSD:-201,closeReason:'LADDER_FINAL_LINE',journaled:true,realized:{source:'EXCHANGE',netUSD:-201}});
 // Final line.
 {const clock={t:T0},v=fakeVenue(),ex=makeExec({v,clock});await ex.scan(T0);const p=ex.store.open[0];stopToday(ex);
  clock.t+=10000;await ex.reconcile();assert.equal(ex.armed,false);assert.equal(ex.store.dayStopPaused,true);
  v.setMark(+(p.avg*(1-.0755)).toFixed(2));clock.t+=10000;await ex.reconcile();
  assert.equal(ex.store.open.length,0);assert.equal(ex.store.closed.at(-1).closeReason,'EMERGENCY_ROE_STOP')}
 // 24 h close.
 {const clock={t:T0},v=fakeVenue(),ex=makeExec({v,clock});await ex.scan(T0);stopToday(ex);
  clock.t+=10000;await ex.reconcile();assert.equal(ex.armed,false);
  clock.t+=24*H;await ex.reconcile();
  assert.equal(ex.store.open.length,0);assert.equal(ex.store.closed.at(-1).closeReason,'LADDER_MAX_HOLD')}
 // Switched off by hand after the stop: no more adds.
 {const clock={t:T0},v=fakeVenue(),ex=makeExec({v,clock});await ex.scan(T0);const p=ex.store.open[0];stopToday(ex);
  clock.t+=10000;await ex.reconcile();ex.disarm('MANUAL');assert.equal(ex.store.dayStopPaused,false);
  v.setMark(nextAddMark(p));clock.t+=10000;await ex.reconcile();
  assert.equal(addOrders(v).length,0);assert.equal(p.ladder.filled,1)}
 // Kill switch (gate) after the stop: no adds either.
 {const clock={t:T0},v=fakeVenue(),ex=makeExec({v,clock});await ex.scan(T0);const p=ex.store.open[0];stopToday(ex);
  clock.t+=10000;await ex.reconcile();assert.equal(ex.store.dayStopPaused,true);
  ex.gate=()=>({ok:false,reason:'KILL_SWITCH'});
  v.setMark(nextAddMark(p));clock.t+=10000;await ex.reconcile();
  assert.equal(addOrders(v).length,0)}
 // Testnet (no shared budget, its own 3 %): the stop still pauses the adds (unchanged).
 {const clock={t:T0},v=fakeVenue({mode:'TESTNET'}),ex=makeExec({v,live:false,clock,env:{SCALP_DAILY_LOSS_PCT:'10'},balance:{equity:1600,available:1600}});
  await ex.scan(T0);const p=ex.store.open[0];assert.ok(p);
  ex.store.closed.push({id:'old',symbol:'ETHUSDT',venueSymbol:'ETH-USDT',direction:'LONG',status:'CLOSED',closedAt:T0-1000,openedAt:T0-60000,netUSD:-170,closeReason:'LADDER_FINAL_LINE',journaled:true});
  clock.t+=10000;await ex.reconcile();assert.equal(ex.isDailyStopped(),true);
  v.setMark(nextAddMark(p));clock.t+=10000;await ex.reconcile();
  assert.equal(addOrders(v).length,0);assert.equal(p.ladder.filled,1)}
});

test('an announced delisting: the real account does not enter, and nothing is sent to the venue; the same signal enters without it',async()=>{
 const v=fakeVenue(),asked=[];for(const k of ['setMarginType','setLeverage']){const f=v.client[k];if(f)v.client[k]=(...a)=>{asked.push(k);return f(...a)}}
 const ex=makeExec({v,contract:{...SOL,delistingAt:T0+8*3600_000}});
 const st=await ex.scan(T0);assert.equal(st.entered,0);assert.equal(ex.store.open.length,0);assert.equal(ex.store.skips.at(-1).reason,'DELISTING_SOON');assert.equal(v.calls.length,0);assert.deepEqual(asked,[],'the account settings of the coin are left alone');
 const w=fakeVenue();assert.equal((await makeExec({v:w}).scan(T0)).entered,1);
});

test('a delisting announced after the entry: the open ladder goes on adding as before',async()=>{
 const clock={t:T0},contract={...SOL},v=fakeVenue(),ex=makeExec({v,clock,contract});await ex.scan(T0);const p=ex.store.open[0];
 contract.delistingAt=T0+8*3600_000;v.setMark(nextAddMark(p));clock.t+=61000;await ex.reconcile();
 assert.ok(addOrders(v).length>0);assert.equal(p.ladder.filled,2);
});

test('entry: the testnet ladder through the same code (40 % ceiling, LIVE capShare 80 % = 32 % A-base, 2·2·4·6), and the venue stop at -85 % ROE',async()=>{
 const v=fakeVenue(),events=[],ex=makeExec({v,events});
 const st=await ex.scan(T0);assert.equal(st.entered,1,JSON.stringify(ex.store.skips));
 const p=ex.store.open[0];
 assert.equal(p.mode,'LIVE');assert.equal(p.management,'TRADER_LADDER');assert.equal(p.capitalBasisUSD,1600,'sized on the available margin, not the $2,000 equity');
 assert.deepEqual(p.ladder.units,[2,2,4,6]);
 assert.equal(p.ladder.symbolCapUSD,512);assert.ok(Math.abs(p.ladder.unitMarginUSD-512/14)<1e-4);assert.equal(p.ladder.reserveMarginUSD,512);
 assert.ok(Math.abs(p.initialMarginUSD-(512*2/14))<.3,`first entry 2/14 units = $73.14, got ${p.initialMarginUSD}`);
 assert.equal(p.ladder.finalLineRoePct,75);assert.equal(p.ladder.maxHoldMin,1440);assert.equal(p.ladder.tpNetPct,0.8);
 assert.ok(p.ladder.spacingPct>=3.0,`LIVE min spacing >= 3.0%, got ${p.ladder.spacingPct}`);
 // The testnet executor with the same basis, steps & capShare (0.5) & maxMarginPct (20%) plans the identical ladder as LIVE with matching cap overrides.
 const lv5=fakeVenue(),lx5=makeExec({v:lv5,env:{SCALP_LIVE_MAX_MARGIN_PCT:'20',SCALP_LIVE_LADDER_CAP_SHARE:'0.5'}});
 await lx5.scan(T0);const p5=lx5.store.open[0];assert.ok(p5);
 const tv=fakeVenue({mode:'TESTNET'}),tx=makeExec({v:tv,live:false,env:{SCALP_DAILY_LOSS_PCT:'10',SCALP_LADDER_STEPS:'2,2,4,6',SCALP_LADDER_MAX_HOLD_MIN:'1440'},balance:{equity:1600,available:1600}});
 await tx.scan(T0);const q=tx.store.open[0];assert.ok(q,JSON.stringify(tx.store.skips));
 for(const k of ['units','unitMarginUSD','symbolCapUSD','capUSD','reserveMarginUSD','reserveRiskUSD','spacingPct','tpNetPct','maxHoldMin','finalLineRoePct','sizeMult'])assert.deepEqual(p5.ladder[k],q.ladder[k],k);
 assert.equal(p5.qty,q.qty);assert.equal(p5.leverage,q.leverage);
 // Live only: the venue-side STOP_MARKET at -85 % ROE of the average, beyond the -75 % final line.
 const hs=v.calls.filter(c=>c.type==='STOP_MARKET');assert.equal(hs.length,1);assert.equal(hs[0].closePosition,'true');
 assert.ok(Math.abs(p.hardStopPrice-p.avg*(1-.085))<=.02,`hard stop ${p.hardStopPrice} vs avg ${p.avg}`);
 assert.ok(p.hardStopPrice<p.avg*(1-.075),'the venue stop lies past the final line');
 assert.equal(tv.calls.filter(c=>c.type==='STOP_MARKET').length,0,'no venue stop on the testnet (unchanged)');
 // Report: the first-entry margin and the ladder plan, numbers only.
 const sum=ledgerSummary({open:[p],closed:[],events:[]},{now:T0});
 assert.ok(Math.abs(sum.open[0].initialMarginUSD-(512*2/14))<.3);assert.equal(sum.open[0].capitalBasisUSD,1600);assert.equal(sum.open[0].management,'TRADER_LADDER');
 assert.deepEqual(sum.open[0].ladder.units,[2,2,4,6]);assert.ok(Math.abs(sum.open[0].ladder.unitMarginUSD-512/14)<1e-4);assert.equal(sum.open[0].ladder.reserveMarginUSD,512);assert.ok(sum.open[0].ladder.firstFillMarginUSD>72);
 const rt=ex.runtimeSummary();assert.equal(rt.sizing.capitalBasis,'AVAILABLE');assert.equal(rt.sizing.basisUSD,1600);assert.equal(rt.sizing.accountEquityUSD,2000);assert.equal(rt.sizing.maxMarginPct,40);assert.equal(rt.management,'TRADER_LADDER');
 assert.ok(Math.abs(rt.ladderPositions[0].initialMarginUSD-(512*2/14))<.3);
 // Record only (Sung 2026-12-16 "기록해줘"): the real fill prices and the next add price in the report.
 const lp=rt.ladderPositions[0];
 assert.equal(lp.firstEntryPrice,p.ladder.fills[0].price);assert.equal(lp.avgPrice,p.avg);assert.equal(lp.fills.length,1);assert.equal(lp.fills[0].price,p.ladder.fills[0].price);
 assert.ok(lp.nextAddPrice>0&&lp.nextAddPrice<p.avg,'LONG next add below the entry');assert.ok(lp.tpPrice>p.avg);
});

test('the basis is the available margin capped at $2,500 by default; SCALP_LIVE_CAPITAL_CAP_USD=0 uncapped and explicit values override it',async()=>{
 const v=fakeVenue(),ex=makeExec({v,env:{SCALP_LIVE_DAILY_LOSS_PCT:'15'},balance:{equity:5000,available:4000}});
 await ex.scan(T0);const p=ex.store.open[0];
 assert.equal(p.capitalBasisUSD,2500,'default $2,500 cap applies above $2,500 available');assert.ok(Math.abs(p.ladder.unitMarginUSD-(2500*.4*.8/14))<1e-4);
 const v0=fakeVenue(),ex0=makeExec({v:v0,env:{SCALP_LIVE_DAILY_LOSS_PCT:'15',SCALP_LIVE_CAPITAL_CAP_USD:'0'},balance:{equity:5000,available:4000}});
 await ex0.scan(T0);assert.equal(ex0.store.open[0].capitalBasisUSD,4000,'0 removes the cap');assert.ok(Math.abs(ex0.store.open[0].ladder.unitMarginUSD-(4000*.4*.8/14))<1e-4);
 const v2=fakeVenue(),ex2=makeExec({v:v2,env:{SCALP_LIVE_DAILY_LOSS_PCT:'15',SCALP_LIVE_CAPITAL_CAP_USD:'500'},balance:{equity:5000,available:4000}});
 await ex2.scan(T0);assert.equal(ex2.store.open[0].capitalBasisUSD,500,'an explicit cap still applies');
});

test('ladder adds on the real account: fresh balance each time; the 20 % free margin, the real-time 40 % / 80 % caps and the spread make it wait; the remainder is an IOC within 1.1 %, never market',async()=>{
 const clock={t:T0},v=fakeVenue();let bal={equity:2000,available:1600},book={bid:PX-.01,ask:PX+.01};let reads=0;
 const ex=makeExec({v,env:NO_DAY_STOP,clock,balance:async()=>{reads++;return bal},book:()=>book});
 await ex.scan(T0);const p=ex.store.open[0];assert.ok(p);
 const firstStop=p.hardStopPrice,mk=nextAddMark(p);
 v.setMark(mk);
 // 1) Free account margin 15 % < 20 %: no add, waits.
 bal={equity:2000,available:300};clock.t+=10000;const r0=reads;await ex.reconcile();
 assert.ok(reads>r0,'the balance is read again at the add');
 assert.equal(addOrders(v).length,0);assert.equal(p.ladder.lastReason,'ACCOUNT_MARGIN_RESERVE');assert.equal(p.ladder.filled,1);
 // 2) Copy / manual took the margin: $150 free of $300 (50 %, over 20 %) -> per-coin 40 % of ($150 + own $80) = $92 < $160 after the add.
 bal={equity:300,available:150};clock.t+=61000;await ex.reconcile();
 assert.equal(addOrders(v).length,0);assert.equal(p.ladder.lastReason,'RISK_OR_MARGIN_CAP');assert.match(p.ladder.lastDetail,/^종목 /);
 assert.equal(p.ladder.state,'WATCH','waits, never stops or shrinks the ladder');
 // 2b) $450 free of $700: per coin 40 % of $530 = $212 fits, but all scalps (this ladder holds its $640 budget) > 80 % of $530 = $424.
 bal={equity:700,available:450};clock.t+=61000;await ex.reconcile();
 assert.equal(addOrders(v).length,0);assert.equal(p.ladder.lastReason,'RISK_OR_MARGIN_CAP');assert.match(p.ladder.lastDetail,/^전체 /);
 // 3) Spread 0.6 % > 0.25 %: waits.
 bal={equity:2000,available:1600};book={bid:mk*.997,ask:mk*1.003};clock.t+=61000;await ex.reconcile();
 assert.equal(addOrders(v).length,0);assert.equal(p.ladder.lastReason,'SPREAD_TOO_WIDE');
 // 4) All clear: PostOnly first, then the rest as an IOC LIMIT at most 1.1 % above the mark; no market add.
 book={bid:mk-.01,ask:mk+.01};clock.t+=61000;await ex.reconcile();
 const sent=addOrders(v);
 assert.ok(sent.some(c=>c.timeInForce==='PostOnly'));
 const ioc=sent.filter(c=>c.type==='LIMIT'&&c.timeInForce==='IOC');assert.equal(ioc.length,1);
 assert.ok(Number(ioc[0].price)>=mk&&Number(ioc[0].price)<=mk*1.011+1e-9,`IOC ${ioc[0].price} vs mark ${mk}`);
 assert.equal(sent.filter(c=>c.type==='MARKET').length,0,'never a market add on the real account');
 assert.equal(p.ladder.filled,2);assert.ok(p.avg<p.ladder.fills[0].price);
 // The testnet fill-gap check (SCALP_TESTNET_FILL_GAP) never reaches the real account: no checked price kept on its fills.
 assert.ok(p.ladder.fills.every(f=>!('ref' in f)));assert.notEqual(p.ladder.lastReason,'TESTNET_FILL_GAP');
 // The venue stop follows the new average.
 await new Promise(r=>setImmediate(r));
 assert.ok(p.hardStopPrice<firstStop,'venue stop moved down with the average');
});

test('an IOC add that does not fill: no market fallback, the step comes back after the usual 2-minute settle',async()=>{
 const clock={t:T0},v=fakeVenue();v.iocFill=false;
 const ex=makeExec({v,clock});await ex.scan(T0);const p=ex.store.open[0];
 v.setMark(nextAddMark(p));clock.t+=10000;await ex.reconcile();
 assert.ok(p.ladder.pending,'kept pending, settled from the position');
 assert.equal(addOrders(v).filter(c=>c.type==='MARKET').length,0);
 clock.t+=30000;await ex.reconcile();assert.ok(p.ladder.pending);
 clock.t+=120000;await ex.reconcile();
 assert.equal(p.ladder.pending,undefined);assert.equal(p.ladder.lastReason,'NOT_FILLED');assert.equal(p.ladder.filled,1);assert.equal(p.ladder.state,'WATCH');
 assert.equal(addOrders(v).filter(c=>c.type==='MARKET').length,0);
 assert.equal(v.st.amt,p.size,'nothing added on the venue');
});

test('Gate.io: an unfilled add answered 404 ORDER_NOT_FOUND by client id comes back after the 2-minute settle, never stops the ladder',async()=>{
 // 2026-12-11 audit: Gate.io finds an order by its client id only while it rests and for 60 s after. The add's ids were read
 // as "unknown" for 10 minutes and the ladder was stopped (MAKER_STATE_UNCONFIRMED) after any add that did not fill.
 const clock={t:T0},v=fakeVenue();v.iocFill=false;v.gateLookup='ORDER_NOT_FOUND';
 const ex=makeExec({v,clock});await ex.scan(T0);const p=ex.store.open[0];
 v.setMark(nextAddMark(p));clock.t+=10000;await ex.reconcile();
 assert.ok(p.ladder.pending,'kept pending, settled from the position');
 clock.t+=130000;await ex.reconcile();
 assert.equal(p.ladder.pending,undefined);assert.equal(p.ladder.lastReason,'NOT_FILLED');assert.equal(p.ladder.state,'WATCH');
 assert.equal(addOrders(v).filter(c=>c.type==='MARKET').length,0);assert.equal(v.st.amt,p.size,'nothing added on the venue');
});

test('Gate.io: a 404 without ORDER_NOT_FOUND is not taken as "no such order": the add stays pending until its orders can be read, told once',async()=>{
 const clock={t:T0},v=fakeVenue(),events=[];v.iocFill=false;v.gateLookup='NOT_FOUND';
 const ex=makeExec({v,clock,events});await ex.scan(T0);const p=ex.store.open[0];
 v.setMark(nextAddMark(p));clock.t+=10000;await ex.reconcile();
 clock.t+=130000;await ex.reconcile();
 assert.ok(p.ladder.pending,'an unexplained 404 is not proof that the order is gone');const sent=v.calls.length;
 for(let i=0;i<4;i++){clock.t+=10*60000;await ex.reconcile()}
 assert.ok(p.ladder.pending);assert.equal(v.calls.length,sent,'nothing is sent on top of it');assert.equal(events.filter(e=>e.type==='SCALE_IN_PENDING'&&e.reason==='MAKER_STATE_UNCONFIRMED').length,1);
 v.gateLookup=null;clock.t+=10000;await ex.reconcile();assert.equal(p.ladder.pending,undefined);assert.equal(p.ladder.state,'WATCH');
});

test('final line (-75 % ROE) closes at market before the venue stop (-85 %); the venue stop is then cancelled',async()=>{
 const clock={t:T0},v=fakeVenue(),events=[];
 const ex=makeExec({v,clock,events});await ex.scan(T0);const p=ex.store.open[0];
 const hsId=p.hardStopOrderId;assert.ok(hsId);
 const line=+(p.avg*(1-.0755)).toFixed(2);assert.ok(line>p.hardStopPrice);
 v.setMark(line);clock.t+=10000;await ex.reconcile();
 const closes=v.calls.filter(c=>c.type==='MARKET'&&String(c.reduceOnly)==='true');
 assert.equal(closes.length,1);assert.equal(Number(closes[0].quantity),p.filled);
 assert.equal(ex.store.open.length,0);assert.equal(ex.store.closed.at(-1).closeReason,'EMERGENCY_ROE_STOP');
 assert.equal(v.orders.get(hsId).status,'CANCELED');
});

test('manual first with the ladder: a manual add on the lane is never adopted, blocks the adds, and a close sends only the scalp size',async()=>{
 const clock={t:T0},v=fakeVenue(),events=[];
 const ex=makeExec({v,clock,events});await ex.scan(T0);const p=ex.store.open[0],own=p.size;
 v.manual(1);clock.t+=10000;await ex.reconcile();
 assert.equal(p.size,own);assert.equal(p.manualQty,1);assert.equal(p.ladder.filled,1);assert.equal(p.ladder.size,own,'not booked as a ladder step');
 assert.ok(events.some(e=>e.type==='MANUAL_FIRST'));
 v.setMark(nextAddMark(p));clock.t+=10000;await ex.reconcile();
 assert.equal(addOrders(v).length,0);assert.equal(p.ladder.lastReason,'POSITION_CHANGED');
 const r=await ex.closePosition(p.id,{sleep:async()=>{}});assert.equal(r.ok,true,JSON.stringify(r));
 const closes=v.calls.filter(c=>String(c.reduceOnly)==='true'&&c.type==='MARKET');
 assert.deepEqual(closes.map(c=>Number(c.quantity)),[own]);
 assert.ok(Math.abs(v.st.amt-1)<1e-9,'the manual 1 SOL stays');
});

test('manual first with the ladder: its own take-profit (all or part) never re-reads the manual rest of the lane as its own, nor closes it',async()=>{
 const own=async({partial=false}={})=>{
  const clock={t:T0},v=fakeVenue(),events=[];
  const ex=makeExec({v,clock,events,env:{SCALP_LIVE_LADDER_PARTIAL_TRAIL:'off'}});await ex.scan(T0);const p=ex.store.open[0],mine=p.size;
  v.manual(1);clock.t+=10000;await ex.reconcile();assert.equal(p.manualQty,1);
  if(partial){let n=0;v.reduceFill=q=>++n===1?+(Math.floor(q/2*100)/100).toFixed(2):q}// the first IOC take-profit fills half
  v.setMark(+(p.ladder.tpPrice+.05).toFixed(2));
  for(let i=0;i<4;i++){clock.t+=10000;await ex.reconcile()}
  const reduces=v.calls.filter(c=>String(c.reduceOnly)==='true'&&c.timeInForce!=='PostOnly'&&!/STOP/.test(c.type));
  return {v,ex,p,mine,events,reduces};
 };
 {const {v,ex,mine,reduces}=await own();
  assert.equal(ex.store.open.length,0);assert.equal(ex.store.closed.at(-1).closeReason,'LADDER_TAKE_PROFIT');
  assert.deepEqual(reduces.map(c=>Number(c.quantity)),[mine],'only its own size, once');
  assert.ok(Math.abs(v.st.amt-1)<1e-9,'the manual 1 SOL stays');
  // Its venue stop (closePosition) is cancelled with the ledger, so it cannot close the manual rest later.
  assert.equal(v.calls.filter(c=>c.type==='STOP_MARKET').every(c=>[...v.orders.values()].find(o=>o.clientOrderId===c.clientOrderId)?.status==='CANCELED'),true);
 }
 {const {v,ex,mine,reduces}=await own({partial:true});
  assert.equal(ex.store.open.length,0,JSON.stringify(ex.store.open[0]?.ladder?.lastReason));
  const sum=+reduces.reduce((t,c,i)=>t+(i===0?Math.floor(Number(c.quantity)/2*100)/100:Number(c.quantity)),0).toFixed(2);
  assert.equal(sum,mine,'the two take-profit orders add up to its own size');
  assert.ok(reduces.every(c=>Number(c.quantity)<=mine+1e-9));
  assert.ok(Math.abs(v.st.amt-1)<1e-9,'the manual 1 SOL stays after a partial then the rest');
 }
});

test('day stop: closed trades only (unrealized left out), 10 % of the account equity read then (not the available margin); SCALP_LIVE_DAILY_LOSS_PCT no longer sets it',async()=>{
 const closedLoss=(ex,usd)=>ex.store.closed.push({id:'l'+usd,symbol:'ETHUSDT',venueSymbol:'ETH-USDT',direction:'LONG',status:'CLOSED',closedAt:T0-1000,openedAt:T0-60000,netUSD:usd,closeReason:'LADDER_FINAL_LINE',journaled:true});
 const run=async({loss,mark=null,balance={equity:2000,available:1600},env={}})=>{
  const clock={t:T0},v=fakeVenue(),ex=makeExec({v,clock,balance,env});await ex.scan(T0);const p=ex.store.open[0];assert.ok(p,JSON.stringify(ex.store.skips));
  closedLoss(ex,loss);if(mark)v.setMark(mark(p));clock.t+=10000;await ex.reconcile();return ex;
 };
 // -$195 closed + unrealized loss: no stop (under 10 % of $2,000 equity = $200; also > 10 % of $1,600 available, proving basis is equity).
 {const ex=await run({loss:-195,mark:p=>+(p.avg*.975).toFixed(2)});
  assert.ok(ex.store.open[0].unrealized<-4,String(ex.store.open[0].unrealized));
  assert.equal(ex.isDailyStopped(),false);assert.equal(ex.armed,true)}
 // -$200.5 closed: stopped (10 % of $2,000 = $200).
 {const ex=await run({loss:-200.5});
  assert.equal(ex.isDailyStopped(),true);assert.equal(ex.armed,false);
  assert.deepEqual({rule:ex.store.dailyStop.rule,pct:ex.store.dailyStop.pct,equity:ex.store.dailyStop.equity,lossUSD:ex.store.dailyStop.lossUSD},{rule:'REALIZED',pct:10,equity:2000,lossUSD:-200.5});
  assert.equal(ex.runtimeSummary().dailyStop.lossUSD,-200.5);assert.equal(ex.runtimeSummary().dayStopPaused,true)}
 // The equity read then: $1,800 -> $180; -$185 stops.
 {const ex=await run({loss:-185,balance:{equity:1800,available:1500}});assert.equal(ex.isDailyStopped(),true)}
 // SCALP_LIVE_DAILY_LOSS_PCT=1 (an old .env value) does not set the stop any more; SCALP_LIVE_DAILY_REALIZED_LOSS_PCT does.
 {const ex=await run({loss:-30,env:{SCALP_LIVE_DAILY_LOSS_PCT:'1'}});assert.equal(ex.isDailyStopped(),false)}
 {const ex=await run({loss:-41,env:{SCALP_LIVE_DAILY_REALIZED_LOSS_PCT:'2'}});assert.equal(ex.isDailyStopped(),true)}
 // The testnet scalp without the shared budget keeps its realized + unrealized 3 % of its basis.
 {const clock={t:T0},v=fakeVenue({mode:'TESTNET'}),ex=makeExec({v,live:false,clock,env:{SCALP_DAILY_LOSS_PCT:'10'},balance:{equity:1600,available:1600}});
  await ex.scan(T0);assert.ok(ex.store.open[0]);closedLoss(ex,-157);v.setMark(+(ex.store.open[0].avg*.975).toFixed(2));clock.t+=10000;await ex.reconcile();
  assert.equal(ex.isDailyStopped(),true,'-$157 closed + about -$5 open reaches 10 % of $1,600 on the testnet')}
});

test('entry selection = the testnet: the live config differs only in the live-only rails, focused sizing/caps and its day stop, whatever the shared env says',()=>{
 const LIVE_ONLY=new Set(['mode','allowLive','liveLadder','capitalBasis','balanceCapUSD','dailyRealizedLossPct',
  'maxOpen','maxSameSide','maxOpenWhenAdding','maxMarginPct','maxTotalMarginPct',
  'hardStopRoePct','minFreeAccountMarginPct','maxSpreadPct','preFundingWindowMin','preFundingExtremePct','scaleInMarketFallback','scaleInRetrySlippagePct',
  'ladderSteps','ladderSpacingMinPct','ladderSpacingAtrMult','ladderCapShare','ladderShortSizeMult','ladderTpNetPct','ladderPartialTrail','ladderPartialPct','ladderTrailPct',
  'ladderMaxHoldMin','ladderFullStepMaxHoldMin','ladderDelayMinStep','ladderFullStepFinalLineRoePct','shortMinMovePct','crimeGuardMode',
  'sessionEuMult','scoreTierMults','pumpQuick','pumpQuickSides','pumpStrategy','sweepDivTrade']);
 for(const env of [{},{SCALP_MIN_SCORE:'75',SCALP_SCORE_TIERS:'78,83,88,93',SCALP_MAX_OPEN:'6',SCALP_MAX_SAME_SIDE:'3',SCALP_EXEC_TREND_FILTER:'on',SCALP_ZONE_SIGNALS:'off',SCALP_UNIVERSE_SIZE:'80',
  SCALP_SYMBOL_LOSS_COOLDOWN_MIN:'60',SCALP_SYMBOL_DAILY_MAX_LOSSES:'3',SCALP_SESSION_EU_MULT:'0.6',SCALP_WATCHLIST:'XRPUSDT',SCALP_WHALE_ZONE_HOURS:'6',SCALP_EXEC_SIDES:'LONG',SCALP_LEVERAGE:'8'}]){
  const t=scalpExecConfig(env),l=scalpLiveExecConfig({...env,SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN});
  const diff=[...new Set([...Object.keys(t),...Object.keys(l)])].filter(k=>JSON.stringify(t[k])!==JSON.stringify(l[k]));
  assert.deepEqual(diff.filter(k=>!LIVE_ONLY.has(k)),[],JSON.stringify(env));
  for(const k of ['minScore','scoreTiers','trendMode','zoneSignals','universeSize','watchlist','symbolLossCooldownMin','symbolDailyMaxLosses','whaleZoneHours','sides','leverage','settings','management'])
   assert.deepEqual(l[k],t[k],k);
 }
 // A live-only override still wins when the user sets one (listed in the report).
 assert.equal(scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_MIN_SCORE:'75',SCALP_LIVE_MIN_SCORE:'80'}).minScore,80);
});

test('compounding LIVE slots: up to 3 step-1 coins open, tightens to 2 when any coin is at step 2+, and excludes breakeven runners from slots & margin reserve',async()=>{
 // 1) 2 step-1 coins open -> 3rd coin enters cleanly (maxOpen=3).
 {const v=fakeVenue(),ex=makeExec({v});
  for(const [i,sym] of ['ETHUSDT','XRPUSDT'].entries())ex.store.open.push({id:'h'+i,symbol:sym,venueSymbol:sym.replace('USDT','-USDT'),direction:'LONG',status:'OPEN',management:'TRADER_LADDER',size:1,avg:10,leverage:10,
   ladder:{units:[2,2,4,8],filled:1,size:1,reserveMarginUSD:400,reserveRiskUSD:300,state:'WATCH'}});
  const st=await ex.scan(T0);
  assert.equal(st.entered,1,JSON.stringify(ex.store.skips));assert.equal(ex.store.open.length,3);
 }
 // 2) 2 coins open where 1 has already added (filled=2) -> conditional cap tightens to 2, 3rd coin waits with MAX_OPEN_POSITIONS.
 {const v=fakeVenue(),ex=makeExec({v});
  ex.store.open.push({id:'h0',symbol:'ETHUSDT',venueSymbol:'ETH-USDT',direction:'LONG',status:'OPEN',management:'TRADER_LADDER',size:2,avg:10,leverage:10,
   ladder:{units:[2,2,4,8],filled:2,size:2,reserveMarginUSD:400,reserveRiskUSD:300,state:'WATCH'}});
  ex.store.open.push({id:'h1',symbol:'XRPUSDT',venueSymbol:'XRP-USDT',direction:'SHORT',status:'OPEN',management:'TRADER_LADDER',size:1,avg:10,leverage:10,
   ladder:{units:[2,2,4,8],filled:1,size:1,reserveMarginUSD:400,reserveRiskUSD:300,state:'WATCH'}});
  await ex.scan(T0);
  assert.equal(ex.store.open.length,2);assert.equal(ex.store.skips.at(-1).reason,'MAX_OPEN_POSITIONS');
  assert.match(ex.store.skips.at(-1).detail,/추매 진행 종목 있어 동시 2종목 제한/);
 }
 // 3) 3 coins open, but 1 is a breakeven-protected runner (L.runner active, originally reserved $1200) -> does NOT consume a slot OR its old $1200 reserve, so new coin enters!
 {const v=fakeVenue(),ex=makeExec({v});
  ex.store.open.push({id:'run0',symbol:'BTCUSDT',venueSymbol:'BTC-USDT',direction:'LONG',status:'OPEN',management:'TRADER_LADDER',size:1,avg:100,leverage:10,
   ladder:{units:[2,2,4,8],filled:1,size:1,reserveMarginUSD:1200,reserveRiskUSD:900,state:'COMPLETE',runner:{at:T0-60000,bePrice:100.2,trailPct:0.5,peakPrice:101.5}}});
  for(const [i,sym] of ['ETHUSDT','XRPUSDT'].entries())ex.store.open.push({id:'h'+i,symbol:sym,venueSymbol:sym.replace('USDT','-USDT'),direction:'LONG',status:'OPEN',management:'TRADER_LADDER',size:1,avg:10,leverage:10,
   ladder:{units:[2,2,4,8],filled:1,size:1,reserveMarginUSD:400,reserveRiskUSD:300,state:'WATCH'}});
  const st=await ex.scan(T0);
  assert.equal(st.entered,1,JSON.stringify(ex.store.skips));
  assert.equal(ex.store.open.length,4,'1 runner + 3 active non-runner coins');
 }
 // 4) 3 active non-runner coins open -> 4th coin waits with MAX_OPEN_POSITIONS.
 {const v=fakeVenue(),ex=makeExec({v});
  for(const [i,sym] of ['BTCUSDT','ETHUSDT','XRPUSDT'].entries())ex.store.open.push({id:'h'+i,symbol:sym,venueSymbol:sym.replace('USDT','-USDT'),direction:'SHORT',status:'OPEN',management:'TRADER_LADDER',size:1,avg:10,leverage:10,
   ladder:{units:[2,2,4,8],filled:1,size:1,reserveMarginUSD:200,reserveRiskUSD:150,state:'WATCH'}});
  await ex.scan(T0);assert.equal(ex.store.open.length,3);assert.equal(ex.store.skips.at(-1).reason,'MAX_OPEN_POSITIONS');
 }
});

test('maker helper: an IOC bound replaces the market remainder only when asked; an unfilled IOC reports 0',async()=>{
 const calls=[];
 const client={placeOrder:async p=>{calls.push(p);if(p.timeInForce==='PostOnly')throw Object.assign(Error('post only would match'),{code:'VENUE_ERROR_101400'});
  return {order:{orderId:'9',status:p.timeInForce==='IOC'?'EXPIRED':'FILLED',executedQty:p.timeInForce==='IOC'?'0':p.quantity,avgPrice:p.timeInForce==='IOC'?undefined:'10'}}},
  getOrder:async()=>({order:null}),cancelOrder:async()=>({})};
 const base={client,symbol:'X-USDT',side:'BUY',positionSide:'BOTH',quantity:2,quantityStep:'0.01',tickSize:'0.01',markPrice:10,clientOrderId:'cid1',sleep:async()=>{}};
 const r=await placeMakerThenMarket({...base,fallbackLimitPrice:10.11});
 assert.equal(calls.at(-1).type,'LIMIT');assert.equal(calls.at(-1).timeInForce,'IOC');assert.equal(calls.at(-1).price,'10.11');assert.equal(r.filledQty,0);
 const m=await placeMakerThenMarket(base);
 assert.equal(calls.at(-1).type,'MARKET');assert.equal(m.filledQty,2,'unchanged without the bound');
});

test('the testnet ladder blocks 2% wide spread by default (0.25% rail) and keeps its market remainder when spread rail is off',async()=>{
 const clock={t:T0},v0=fakeVenue({mode:'TESTNET'});
 const ex0=makeExec({v:v0,live:false,env:{SCALP_DAILY_LOSS_PCT:'10'},clock,balance:{equity:1600,available:600},book:{bid:PX*.99,ask:PX*1.01}});
 await ex0.scan(T0);assert.equal(ex0.store.open.length,0);assert.equal(ex0.store.skips.at(-1)?.reason,'SPREAD_TOO_WIDE');
 const v=fakeVenue({mode:'TESTNET'});
 const ex=makeExec({v,live:false,env:{SCALP_DAILY_LOSS_PCT:'10',SCALP_MAX_SPREAD_PCT:'0'},clock,balance:{equity:1600,available:600},book:{bid:PX*.99,ask:PX*1.01}});
 await ex.scan(T0);const p=ex.store.open[0];assert.ok(p,JSON.stringify(ex.store.skips));
 v.setMark(nextAddMark(p));clock.t+=10000;await ex.reconcile();
 assert.equal(p.ladder.filled,2,JSON.stringify(p.ladder.lastReason));
 assert.ok(addOrders(v).some(c=>c.type==='MARKET'));assert.equal(addOrders(v).filter(c=>c.timeInForce==='IOC').length,0);
});

test('review 2026-12-01: the realized day stop is asked again right before a new entry (a loss booked outside a reconcile never lets a ladder in)',async()=>{
 const loss=(ex,usd)=>ex.store.closed.push({id:'l'+usd,symbol:'ETHUSDT',venueSymbol:'ETH-USDT',direction:'LONG',status:'CLOSED',closedAt:T0-1000,openedAt:T0-60000,netUSD:usd,closeReason:'MANUAL',journaled:true});
 // -$201 closed today (a close from the screen or a settle, no reconcile since): >= 10 % of the $2,000 equity just read.
 {const v=fakeVenue(),ex=makeExec({v});loss(ex,-201);
  const st=await ex.scan(T0);
  assert.equal(st.entered,0);assert.equal(ex.store.open.length,0);assert.equal(v.calls.length,0,'no order sent');
  assert.equal(ex.store.skips.at(-1).reason,'DAILY_LOSS_LIMIT');
  assert.equal(ex.isDailyStopped(),true);assert.equal(ex.armed,false);assert.equal(ex.store.dayStopPaused,true);
  assert.deepEqual({rule:ex.store.dailyStop.rule,lossUSD:ex.store.dailyStop.lossUSD,equity:ex.store.dailyStop.equity},{rule:'REALIZED',lossUSD:-201,equity:2000});
  assert.throws(()=>ex.arm(),/DAILY_LOSS_LIMIT/)}
 // Under the line (-$199): enters as before.
 {const v=fakeVenue(),ex=makeExec({v});loss(ex,-199);
  const st=await ex.scan(T0);assert.equal(st.entered,1,JSON.stringify(ex.store.skips));assert.equal(ex.isDailyStopped(),false)}
});

test('review 2026-12-01: a trade whose lane held a manual quantity keeps its own fill estimate (the user\'s closes on the coin never settle into the scalp result or its day stop)',async()=>{
 const clock={t:T0},v=fakeVenue(),events=[];
 const ex=makeExec({v,clock,events});await ex.scan(T0);const p=ex.store.open[0];
 // Earlier today: -$100 closed.
 ex.store.closed.push({id:'early',symbol:'ETHUSDT',venueSymbol:'ETH-USDT',direction:'LONG',status:'CLOSED',closedAt:T0-1000,openedAt:T0-60000,netUSD:-100,closeReason:'LADDER_FINAL_LINE',journaled:true});
 v.manual(1);clock.t+=10000;await ex.reconcile();assert.equal(p.manualQty,1);assert.equal(p.manualSeen,true);
 // The scalp's own size closes at the final line (a loss); the user's 1 SOL stays.
 v.setMark(+(p.avg*(1-.0755)).toFixed(2));clock.t+=10000;await ex.reconcile();
 const x=ex.store.closed.at(-1);assert.equal(x.id,p.id);assert.equal(x.manualSeen,true);assert.ok(x.netUSD<-10,String(x.netUSD));
 assert.ok(Math.abs(v.st.amt-1)<1e-9,'the manual 1 SOL stays');assert.equal(ex.isDailyStopped(),false);
 const estimate=x.netUSD;
 // The coin's fund flow in the trade's window also holds the user's own close of the manual lot (+$60).
 const tc=clock.t;v.client.income=async()=>[{symbol:'SOL-USDT',incomeType:'REALIZED_PNL',income:'-15',time:String(tc)},{symbol:'SOL-USDT',incomeType:'REALIZED_PNL',income:'60',time:String(tc+30000)}];
 clock.t+=160000;await ex.reconcile();
 assert.equal(x.realized,undefined);assert.equal(x.netUSD,estimate,'the estimate of its own size stays');assert.equal(x.netSource,'ESTIMATE');
 assert.equal(x.journaled,true,'journaled without waiting for a settle');
 // A later -$70 close: -$100 + its own loss - $70 reaches 10 % of $2,000 (the manual +$60 would have hidden it).
 ex.store.closed.push({id:'late',symbol:'XRPUSDT',venueSymbol:'XRP-USDT',direction:'LONG',status:'CLOSED',closedAt:clock.t-1000,openedAt:clock.t-60000,netUSD:-70,closeReason:'LADDER_FINAL_LINE',journaled:true});
 clock.t+=10000;await ex.reconcile();
 assert.ok(-100+estimate-70<=-200);assert.equal(ex.isDailyStopped(),true);
 // A trade without a manual quantity still settles from the venue (unchanged).
 const c2={t:T0},v2=fakeVenue(),ex2=makeExec({v:v2,clock:c2});await ex2.scan(T0);const q=ex2.store.open[0];
 v2.setMark(+(q.avg*(1-.0755)).toFixed(2));c2.t+=10000;await ex2.reconcile();const y=ex2.store.closed.at(-1);assert.equal(y.manualSeen,undefined);
 const t2=c2.t;v2.client.income=async()=>[{symbol:'SOL-USDT',incomeType:'REALIZED_PNL',income:'-15',time:String(t2)},{symbol:'SOL-USDT',incomeType:'TRADING_FEE',income:'-0.02',time:String(t2)}];
 c2.t+=160000;await ex2.reconcile();assert.equal(y.netSource,'EXCHANGE');assert.equal(y.netUSD,-15.02);
});

test('review 2026-12-01: closing from the screen with a manual quantity on the lane marks the trade as mixed (estimate kept)',async()=>{
 const clock={t:T0},v=fakeVenue(),ex=makeExec({v,clock});await ex.scan(T0);const p=ex.store.open[0],own=p.size;
 // The manual lot is added right before the close, before any reconcile saw it.
 v.manual(1);
 const r=await ex.closePosition(p.id,{sleep:async()=>{}});assert.equal(r.ok,true,JSON.stringify(r));
 assert.deepEqual(v.calls.filter(c=>String(c.reduceOnly)==='true'&&c.type==='MARKET').map(c=>Number(c.quantity)),[own]);
 const x=ex.store.closed.at(-1);assert.equal(x.manualSeen,true);
 v.client.income=async()=>[{symbol:'SOL-USDT',incomeType:'REALIZED_PNL',income:'99',time:String(clock.t)}];
 clock.t+=160000;await ex.reconcile();assert.equal(x.realized,undefined);assert.equal(x.netSource,'ESTIMATE');
});

test('실계좌 단타 패널 (user 2026-12-01 16:53): liveStatus() already gives each open ladder its step, margins, next add, take-profit, final line, 24 h close and the entry score; the panel renders them and the report keeps grade / step / reason codes',async()=>{
 const {liveScalpOpenHTML,liveScalpPositionView}=await import('../public/live_control.js');
 const v=fakeVenue(),ex=makeExec({v});
 await ex.scan(T0);const p=ex.store.open[0];assert.ok(p,JSON.stringify(ex.store.skips));
 const st=await ex.liveStatus(),sp=st.positions[0];
 assert.equal(sp.ladderView.step,1);assert.equal(sp.ladderView.of,TRADER_LADDER.steps.length);
 assert.equal(sp.ladderView.finalLineRoePct,75);assert.ok(sp.ladderView.closeBy>T0,'24 h close time');assert.ok(sp.ladderView.tpPrice>0);
 assert.ok(sp.ladderView.nextAdd?.price>0&&sp.ladderView.nextAdd.price<p.avg,'a LONG adds below');
 assert.ok(sp.initialMarginUSD>0);assert.ok(sp.scalpScore&&sp.scalpScore.breakdown,'entry score with its items');
 const view=liveScalpPositionView(sp,st.settings,T0);
 assert.equal(view.adds,0);assert.ok(Math.abs(view.finalLinePrice-p.avg*(1-.75/p.leverage))<1e-9,'final line on the average');
 const html=liveScalpOpenHTML(st,{now:T0});
 assert.ok(html.includes(`1/${TRADER_LADDER.steps.length} 단계 · 추매 0회`),html);assert.ok(html.includes('−75% ROE'));assert.ok(html.includes('급변 '));
 const sum=ledgerSummary({open:[p],closed:[],events:[]},{now:T0});
 assert.equal(sum.open[0].ladderStep,`1/${TRADER_LADDER.steps.length}`);assert.equal(sum.open[0].adds,0);assert.equal(sum.open[0].score,p.scalpScore.score);
 assert.ok(Array.isArray(sum.open[0].reasonCodes));
 assert.equal(v.calls.filter(c=>/L\d+n\d+/.test(c.clientOrderId||'')).length,0,'rendering and the report send nothing');
});

test('Strategy E (LIVE default): 30% partial TP1 at +0.8% activates runner with fee-net breakeven venue stop, trails 0.5% from peak, and falls back to 100% full TP if unsplittable',async()=>{
 // 1) Splittable position: 30% partial TP1 -> breakeven STOP_MARKET -> trails peak -> 0.6% pullback (> 0.5% trailPct) closes remainder as LADDER_RUNNER_TRAIL.
 {const clock={t:T0},v=fakeVenue(),events=[];
  const ex=makeExec({v,clock,events});await ex.scan(T0);const p=ex.store.open[0];assert.ok(p);
  const initSize=p.size;
  v.setMark(+(p.avg*1.011).toFixed(2));clock.t+=10000;await ex.reconcile();
  assert.equal(ex.store.open.length,1,'runner stays open after 30% partial TP1');
  assert.ok(p.ladder.runner,'runner activated');
  assert.equal(p.ladder.state,'COMPLETE','no more ladder adds after partial TP1');
  assert.ok(Math.abs(p.size-initSize*0.7)<=0.05,`remaining ~70%, got ${p.size} of ${initSize}`);
  assert.ok(events.some(e=>e.type==='PARTIAL_TAKE_PROFIT'),'PARTIAL_TAKE_PROFIT emitted');
  assert.ok(p.hardStopPrice>=p.avg,'exchange STOP_MARKET moved up to fee-net breakeven');
  // Price runs +2.5% above entry -> peak updates, stays open.
  const peak=+(p.avg*1.025).toFixed(2);
  v.setMark(peak);clock.t+=10000;await ex.reconcile();
  assert.equal(ex.store.open.length,1);assert.equal(p.ladder.runner.peakPrice,peak);
  // 0.6% pullback from peak (> 0.5% trailPct) -> market close as LADDER_RUNNER_TRAIL.
  v.setMark(+(peak*(1-0.006)).toFixed(2));clock.t+=10000;await ex.reconcile();
  assert.equal(ex.store.open.length,0);
  assert.equal(ex.store.closed.at(-1).closeReason,'LADDER_RUNNER_TRAIL');
  assert.equal(v.st.amt,0);
 }
 // 2) Unsplittable small position (30% < minQty): cleanly falls back to 100% full LADDER_TAKE_PROFIT.
 {const clock={t:T0},v=fakeVenue(),events=[];
  const ex=makeExec({v,clock,events});await ex.scan(T0);const p=ex.store.open[0];assert.ok(p);
  p.minQty=+(p.size*0.6).toFixed(2);
  v.setMark(+(p.avg*1.011).toFixed(2));clock.t+=10000;await ex.reconcile();
  assert.equal(ex.store.open.length,0,'fell back to 100% full TP');
  assert.equal(ex.store.closed.at(-1).closeReason,'LADDER_TAKE_PROFIT');
  assert.equal(v.st.amt,0);
 }
});

test('scalp positions retain reasons in the UI and only score and grade in Telegram holdings',async()=>{
 const {tagOrigins,scalpEntryMeta}=await import('../venue_positions.mjs');
 const {formatPositionCell}=await import('../account_alerts.mjs');
 const {venuePositionsHTML,copyHTML,scalpPositionCardHTML,testnetClosedHTML,setTestnetPage}=await import('../public/live_control.js');
 const scalpPos={
  id:'sp-1',symbol:'FIGHTIDUSDT',venueSymbol:'FIGHTID-USDT',direction:'LONG',status:'OPEN',openedAt:T0-600000,
  kind:'MOVE_REVERSAL',management:'TRADER_LADDER',interval:'5m',avg:0.0235,mark:0.0238,size:1000,leverage:5,unrealized:1.5,
  trend4h:'up',evidence:{movePct:13.6,retracedPct:29.3,rejection:'WICK',interval:'5m'},
  scalpScore:{score:84,grade:'A',summary:'84점(A급) · 급변25·4H20',shortBreakdown:'급변25·4H20',breakdown:{movePct:25,trend4h:20},orderflow:{summaryKo:'CVD 강한반전 +36%'},effectiveMult:1.25,session:{labelKo:'미국·야간장'}},
  ladder:{units:[2,2,4,6],filled:1,state:'WATCH',spacingPct:3.0,lastFill:0.0235,size:1000},
  ladderView:{step:1,of:4,tpPrice:0.02375,tpNetPct:0.8,nextAdd:{price:0.02279}},
 };
 // 1) scalpEntryMeta & tagOrigins
 const meta=scalpEntryMeta(scalpPos);
 assert.equal(meta.score,84);assert.equal(meta.grade,'A');
 assert.match(meta.reason,/5m 급락 −13\.6% 되돌림 29%\(꼬리\)/);
 assert.match(meta.reason,/4H 상승/);assert.match(meta.reason,/CVD 강한반전 \+36%/);
 const tagged=tagOrigins([{symbol:'FIGHTIDUSDT',venueSymbol:'FIGHTID-USDT',direction:'LONG',size:1000,avg:0.0235,mark:0.0238,margin:4.7,unrealized:1.5,roePct:31.9,leverage:5,marginMode:'CROSSED'}],[],[scalpPos]);
 assert.equal(tagged[0].origin,'scalp');assert.equal(tagged[0].scalpMeta.score,84);assert.equal(tagged[0].scalpMeta.grade,'A');
 // 2) Telegram /pos formatPositionCell
 const tg=formatPositionCell(tagged[0]);
 assert.ok(tg.includes('🎯 단타 <b>84점(A급)</b>'));
 assert.doesNotMatch(tg,/5m 급락|CVD 강한반전/);
 assert.match(tg,/📍 단타 1\/4단계 · 추매 예정/);
 // 3) #real Open (venuePositionsHTML)
 const vpHtml=venuePositionsHTML({mode:'LIVE',venuePositions:tagged,liveScalp:{mode:'LIVE',positions:[scalpPos],settings:{}}},[]);
 assert.match(vpHtml,/84점 A급/);assert.match(vpHtml,/진입 이유/);assert.match(vpHtml,/5m 급락 −13\.6% 되돌림 29%\(꼬리\)/);
 // 4) #real Closed (copyHTML)
 const closedRec={...scalpPos,status:'CLOSED',closedAt:T0,netUSD:12.34,netSource:'EXCHANGE',adds:0,closeReason:'LADDER_TAKE_PROFIT',closeReasonKo:'익절'};
 const realHtml=copyHTML({mode:'LIVE',enabled:true,armed:true,sizing:'FIRST_1USD',marginUSD:1,maxAdds:4,maxTotalMarginPct:90,ledgerLossPct:50,positions:[],closed:[],events:[],liveScalp:{mode:'LIVE',armed:true,positions:[],closed:[closedRec],settings:{}}});
 assert.match(realHtml,/84점 A급/);assert.match(realHtml,/진입 · 5m 급락 −13\.6% 되돌림 29%\(꼬리\)/);
 // 5) #live Testnet Open (scalpPositionCardHTML) & Closed (testnetClosedHTML)
 const tnCard=scalpPositionCardHTML(scalpPos);
 assert.match(tnCard,/84점 A급/);assert.match(tnCard,/진입 이유/);assert.match(tnCard,/5m 급락 −13\.6% 되돌림 29%\(꼬리\)/);
 setTestnetPage(0);
 const tnClosed=testnetClosedHTML({closed:[],scalp:{closed:[closedRec]}});
 assert.match(tnClosed,/84점 A급/);assert.match(tnClosed,/진입 · 5m 급락 −13\.6% 되돌림 29%\(꼬리\)/);
});

test('pre-entry catalyst guard blocks counter-trend SHORT on bullish/listing news and LONG on bearish news, caches 15m, fails open, and respects SCALP_CATALYST_GUARD=off',async()=>{
 function pump({lastOpen=(BUCKET-1)*I}={}){
  const rows=[];let p=100;const push=(o,h,l,c,v)=>rows.push([0,o,h,l,c,v]);
  for(let i=0;i<50;i++){const o=p,c=p+(i%2?.05:-.05);push(o,Math.max(o,c)+.1,Math.min(o,c)-.1,c,100);p=c}
  for(let i=0;i<4;i++){const o=p,c=p+6/4;push(o,c+.1,o-.05,c,100*10*(i===3?1:.5));p=c}
  push(p,p+.8,p-.15,p-.1,800);
  return rows.map((r,i)=>{const t=lastOpen-(rows.length-1-i)*I;return [t,...r.slice(1,6).map(String),t+I-1,String(r[5]*r[4])]});
 }
 const PUMP_ENTRY=Number(pump().at(-1)[4]),PUMP_PX=+(PUMP_ENTRY-.02).toFixed(2);
 const makeShortExec=({v,checkCatalyst,clock={t:T0},env={}})=>{
  const config=scalpLiveExecConfig({...LIVE_ENV,SCALP_TREND_MODE:'off',...env});
  const ex=new ScalpExecutor({config,client:v.client,contracts:async()=>new Map([['SOLUSDT',SOL]]),
   tickers:async()=>[{symbol:'SOL-USDT',lastPrice:String(PUMP_PX),quoteVolume:'50000000'}],
   candles:async(s,iv)=>iv==='5m'?pump({lastOpen:(Math.floor(clock.t/I)-1)*I}):iv==='1h'?hourly(clock.t):up4h(clock.t),
   trendCandles:async()=>up4h(clock.t),zoneCandles:async()=>[],checkCatalyst,
   priceOf:async()=>PUMP_PX,markOf:async()=>PUMP_PX,bookOf:async()=>({ok:true,bid:PUMP_PX-.01,ask:PUMP_PX+.01,mid:PUMP_PX}),
   balance:async()=>({equity:2000,available:1600}),now:()=>clock.t,log:()=>{}});
  ex.arm();return ex;
 };
 // 1) SHORT blocked on BULLISH (e.g. quantum news) + 15m cache verified
 {const clock={t:T0},v=fakeVenue();let calls=0;
  const ex=makeShortExec({v,clock,checkCatalyst:async()=>{calls++;return {checked:true,kind:'BULLISH',labelKo:'호재 확인',headlines:[{title:'SOL unveils post-quantum security upgrade'}]}}});
  await ex.scan(clock.t);
  assert.equal(ex.store.open.length,0);
  assert.equal(ex.store.skips.at(-1).reason,'CATALYST_BULLISH_NO_SHORT');
  assert.match(ex.store.skips.at(-1).detail,/post-quantum/);
  assert.equal(calls,1);
  // 5m later -> cached (no second lookup)
  clock.t+=I;await ex.scan(clock.t);
  assert.equal(calls,1,'cached within 15m');
  assert.equal(ex.store.skips.at(-1).reason,'CATALYST_BULLISH_NO_SHORT');
  // 16m after first lookup -> cache expires and re-fetches
  clock.t+=3*I;await ex.scan(clock.t);
  assert.equal(calls,2,'refreshed after 15m');
 }
 // 2) SHORT blocked on LISTING spike
 {const v=fakeVenue();
  const ex=makeShortExec({v,checkCatalyst:async()=>({checked:true,kind:'LISTING',labelKo:'거래소 상장 이슈 확인',headlines:[{title:'Upbit lists SOL KRW market'}]})});
  await ex.scan(T0);
  assert.equal(ex.store.open.length,0);
  assert.equal(ex.store.skips.at(-1).reason,'CATALYST_BULLISH_NO_SHORT');
 }
 // 3) LONG blocked on BEARISH news, but allowed on BULLISH news
 {const v=fakeVenue(),ex=makeExec({v});
  ex.checkCatalyst=async()=>({checked:true,kind:'BEARISH',labelKo:'악재 확인',headlines:[{title:'SOL hack exploit alert'}]});
  await ex.scan(T0);
  assert.equal(ex.store.open.length,0);
  assert.equal(ex.store.skips.at(-1).reason,'CATALYST_BEARISH');
 }
 {const v=fakeVenue(),ex=makeExec({v});
  ex.checkCatalyst=async()=>({checked:true,kind:'BULLISH',labelKo:'호재 확인',headlines:[{title:'SOL partnership announced'}]});
  await ex.scan(T0);
  assert.equal(ex.store.open.length,1,'LONG allowed on bullish catalyst');
 }
 // 4) Fail-open when checkCatalyst throws
 {const v=fakeVenue(),ex=makeExec({v});
  ex.checkCatalyst=async()=>{throw Error('network down')};
  await ex.scan(T0);
  assert.equal(ex.store.open.length,1,'fail-open allows entry on catalyst error');
 }
 // 5) SCALP_CATALYST_GUARD=off bypasses checkCatalyst
 {const v=fakeVenue(),ex=makeExec({v,env:{SCALP_CATALYST_GUARD:'off'}});
  let called=false;
  ex.checkCatalyst=async()=>{called=true;return {checked:true,kind:'BEARISH',labelKo:'악재 확인',headlines:[]}};
  await ex.scan(T0);
  assert.equal(called,false);
  assert.equal(ex.store.open.length,1,'entry proceeds when catalyst guard is off');
  assert.equal(ex.status().settings.catalystGuard,false);
 }
});

// BingX 확정 5분봉 WebSocket (user 2026-12-07 08:34 "진행", 선택지 A; independent review 2026-12-07): the real-account
// executor reads the same BingX stream cache as the testnet one (server.mjs scalpKlineHooks). The same BingX candles from
// that cache and from the paced BingX REST read give the same entry, ladder plan and venue calls; an unverified or degraded
// cache answers null and the real-account scan reads REST exactly as before. A cache candidate is read again over REST and
// only the REST judgement is used, so wrong cache candles never decide a real-money entry.
test('real-account scalp: BingX stream-cache candles = BingX REST candles -> same entry, ladder and venue calls; unverified / degraded cache -> REST',async()=>{
 const base=crash(),pad=Array.from({length:5},(_,i)=>{const t=base[0][0]-(5-i)*I;return [t,'100','100.1','99.9','100','100']});
 const objs=[...pad,...base].map(r=>({time:r[0],open:r[1],high:r[2],low:r[3],close:r[4],volume:r[5]}));
 const bx=bingxKlineRows(objs,'5m'),inProgress=bingxKlineRows([{time:BUCKET*I,open:'100',high:'100',low:'100',close:'100',volume:'1'}],'5m')[0];
 assert.equal(bx.length,60);assert.equal(bx.at(-1)[0],(BUCKET-1)*I);
 // The stream cache as the BingX stream leaves it (requireRecentMatches 3; rows committed from pushes).
 const cache=new KlineCache({now:()=>T0,requireRecentMatches:3});for(const r of bx)cache.ingest('SOLUSDT','5m',r.slice());
 const hook=(symbol,interval,count)=>{const rows=cache.closed(symbol,interval,count,T0);return rows?withCandleSource(rows,'BINGX_WS'):null};
 const run=async(closedCandles,restRows=bx)=>{
  const v=fakeVenue(),ex=makeExec({v}),judged=[];let rest=0;
  ex.candles=async(s,iv,limit)=>{if(iv==='5m'){if(limit===61)rest++;return [...restRows,inProgress]}return iv==='1h'?hourly(T0):up4h(T0)};
  ex.closedCandles=closedCandles;ex.onCacheJudge=ev=>judged.push(ev);
  const st=await ex.scan(T0);
  return {st,ex,v,rest,judged};
 };
 const view=({ex,v})=>({open:ex.store.open.map(p=>({symbol:p.symbol,direction:p.direction,score:p.scalpScore?.score??null,grade:p.scalpScore?.grade??null,avg:p.avg,size:p.size,
  management:p.management,ladder:p.ladder?{steps:p.ladder.steps,spacingPct:p.ladder.spacingPct,unitQty:p.ladder.unitQty,reserveRiskUSD:p.ladder.reserveRiskUSD,lastFill:p.ladder.lastFill}:null})),
  calls:v.calls.map(({clientOrderId,...c})=>c)});
 const viaRest=await run(null);
 assert.equal(viaRest.st.entered,1,JSON.stringify(viaRest.ex.store.skips));assert.equal(viaRest.rest,1);
 // Not yet compared with REST: no cache answer, the scan reads REST.
 const unverified=await run(hook);
 assert.equal(unverified.rest,1);assert.equal(cache.misses.UNVERIFIED,1);assert.deepEqual([unverified.st.wsBars,unverified.st.restBars],[0,1]);
 assert.deepEqual(view(unverified),view(viaRest));
 // Three matching comparisons: the cache answers; the candidate is read once more over REST; the same decision and orders.
 for(const r of bx.slice(-3))cache.noteCheck({symbol:'SOLUSDT',interval:'5m',openTime:r[0],equal:true});
 const viaWs=await run(hook);
 assert.equal(viaWs.rest,1,'the candidate re-read');assert.deepEqual([viaWs.st.wsBars,viaWs.st.restBars,viaWs.st.wsSource,viaWs.st.confirmReads],[1,0,'BINGX_WS',1]);
 assert.deepEqual(viaWs.judged.map(e=>[e.type,e.equal]),[['CONFIRM',true]]);
 assert.equal(viaWs.st.entered,viaRest.st.entered);assert.equal(viaWs.st.signals,viaRest.st.signals);
 assert.deepEqual(view(viaWs),view(viaRest));
 assert.ok(view(viaRest).calls.length>0);
 // Wrong cache candles (the reversal candle's close missing its last trades): the REST judgement decides; the entry, score
 // and orders are the REST ones, although the cache candles alone would have scored the entry differently.
 const partial=bx.map((r,i)=>i===59?[r[0],r[1],r[2],r[3],+(r[1]+.01).toFixed(4),r[5],r[6],r[5]*+(r[1]+.01).toFixed(4)]:r);
 const wrongHook=()=>withCandleSource(partial,'BINGX_WS');
 const restPartial=await run(null,partial);assert.notDeepEqual(view(restPartial),view(viaRest),'decided on the wrong candles, the entry would differ');
 const wrong=await run(wrongHook);
 assert.equal(wrong.rest,1);assert.deepEqual(view(wrong),view(viaRest));
 assert.deepEqual(wrong.judged.map(e=>[e.type,e.equal,e.fields]),[['CONFIRM',false,['close','quoteVolume']]]);
 // Cache shows the setup, REST does not: no real-money order.
 const flat=bingxKlineRows(objs.map(o=>({...o,open:'100',high:'100.1',low:'99.9',close:'100',volume:'100'})),'5m');
 const noSetup=await run(()=>withCandleSource(bx,'BINGX_WS'),flat);
 assert.equal(noSetup.st.entered,0);assert.equal(noSetup.v.calls.length,0);assert.equal(noSetup.judged[0].decisionChanged,true);
 // Degraded (repeated differences): REST again.
 cache.degradedUntil=T0+1;
 const degraded=await run(hook);
 assert.equal(degraded.rest,1);assert.equal(cache.misses.DEGRADED,1);assert.deepEqual(view(degraded),view(viaRest));
});

test('Gate 2026-12-12: a futures balance read as about $0 (money moved out) never trips the day-loss stop; a stop written that way is taken back and the scalp switched on again once the real balance reads back',async()=>{
 const loss=ex=>ex.store.closed.push({id:'xpl',symbol:'XPLUSDT',venueSymbol:'XPL-USDT',direction:'SHORT',status:'CLOSED',closedAt:T0-1000,openedAt:T0-60000,netUSD:-41.01,closeReason:'STOP',journaled:true,realized:{source:'EXCHANGE',netUSD:-41.01}});
 // (a) The day's highest balance ($2,000) is the measure: a $41 loss with the balance read at $0.004 is 2 %, not a stop.
 {const clock={t:T0},v=fakeVenue();let bal={equity:2000,available:1600};const ex=makeExec({v,clock,balance:async()=>bal});
  await ex.reconcile();assert.equal(ex.store.dayEquity.max,2000);
  bal={equity:0.004,available:0.004};loss(ex);clock.t+=10000;await ex.reconcile();
  assert.equal(ex.isDailyStopped(),false);assert.equal(ex.armed,true);assert.equal(ex.store.dailyStop,null)}
 // (b) A stop already written against $0 (switched off, nothing open): read again while off, taken back, switched on.
 {const clock={t:T0},v=fakeVenue(),events=[];const ex=makeExec({v,clock,events,balance:{equity:1700,available:1700}});
  loss(ex);ex.disarm('DAILY_LOSS_LIMIT');
  ex.store.dailyStop={day:new Date(T0+9*3600000).toISOString().slice(0,10),at:T0,lossUSD:-41.01,equity:0,rule:'REALIZED',pct:10};
  assert.equal(ex.armed,false);assert.equal(ex.store.dayStopPaused,true);assert.equal(ex.isDailyStopped(),true);
  // The server's 5 s tick (not a direct reconcile): switched off with nothing open, it still checks the stop again.
  clock.t+=61000;ex.scanDue=async()=>{};await ex.tick(clock.t);
  assert.equal(ex.isDailyStopped(),false);assert.equal(ex.armed,true);assert.ok(events.some(e=>e.type==='DAILY_LOSS_LIMIT_CLEARED'))}
 // (c) Switched off by hand after such a stop: the stop is taken back but the switch stays off.
 {const clock={t:T0},v=fakeVenue();const ex=makeExec({v,clock,balance:{equity:1700,available:1700}});
  loss(ex);ex.disarm('MANUAL');
  ex.store.dailyStop={day:new Date(T0+9*3600000).toISOString().slice(0,10),at:T0,lossUSD:-41.01,equity:0,rule:'REALIZED',pct:10};
  clock.t+=10000;await ex.reconcile();assert.equal(ex.armed,false)}
 // (d) A real stop (-$200.5 of $2,000 = 10 %) stays.
 {const clock={t:T0},v=fakeVenue();const ex=makeExec({v,clock});
  ex.store.closed.push({id:'old',symbol:'ETHUSDT',venueSymbol:'ETH-USDT',direction:'LONG',status:'CLOSED',closedAt:T0-1000,openedAt:T0-60000,netUSD:-200.5,closeReason:'LADDER_FINAL_LINE',journaled:true,realized:{source:'EXCHANGE',netUSD:-200.5}});
  await ex.reconcile();assert.equal(ex.isDailyStopped(),true);assert.equal(ex.armed,false);
  clock.t+=10000;await ex.reconcile();assert.equal(ex.isDailyStopped(),true);assert.equal(ex.armed,false);assert.throws(()=>ex.arm(),/DAILY_LOSS_LIMIT/)}
});

test('Gate preference persists, blocks even the first opposite entry, and never toggles the arm switch',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gate-priority-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const v=fakeVenue(),ex=makeExec({v,dir});
 ex.config={...ex.config,venue:'GATEIO'};
 ex.disarm();
 assert.equal(ex.setDirectionPreference({mode:'SHORT',revision:0}).ok,true);
 assert.equal(ex.armed,false);
 assert.equal(v.calls.length,0);
 const after=makeExec({v,dir});
 after.config={...after.config,venue:'GATEIO'};
 assert.equal(after.status().directionPreference.mode,'SHORT');
 assert.equal(after.setDirectionPreference({mode:'AUTO',revision:0}).status,409);
 await after.scan(T0);
 assert.ok(after.store.skips.some(x=>x.reason==='DIRECTION_PREFERENCE'),JSON.stringify(after.store.skips));
 assert.equal(v.calls.length,0);
 assert.equal(after.setDirectionPreference({mode:'AUTO',revision:1}).ok,true);
 assert.equal(after.armed,true);
});
test('switching the Gate entry preference leaves an existing ladder and its adds alone',async()=>{
 const v=fakeVenue(),clock={t:T0},ex=makeExec({v,clock});
 await ex.scan(T0);
 const p=ex.store.open[0];
 const prior=JSON.stringify(p),revision=ex.entryRevision;
 ex.config={...ex.config,venue:'GATEIO'};
 ex.setDirectionPreference({mode:'SHORT',revision:0});
 assert.equal(JSON.stringify(p),prior);
 assert.equal(ex.entryRevision,revision);
 v.setMark(nextAddMark(p));clock.t+=10000;await ex.reconcile();
 assert.equal(p.ladder.filled,2,JSON.stringify(ex.store.events.slice(-3)));
});
test('Gate checks again at order dispatch when the direction changes mid-entry',async()=>{
 const v=fakeVenue(),ex=makeExec({v});
 ex.config={...ex.config,venue:'GATEIO'};
 const send=v.client.placeOrder;
 let attempted=false;
 v.client.placeOrder=(p,options)=>{
  attempted=true;
  ex.setDirectionPreference({mode:'SHORT',revision:0});
  return send(p,options);
 };
 await ex.scan(T0);
 assert.equal(attempted,true);
 assert.equal(v.calls.length,0);
 assert.equal(ex.store.open.length,0);
 assert.ok(ex.store.skips.some(x=>x.reason==='DIRECTION_PREFERENCE'));
});

test('Gate 2026-12-19 (PONSUSDT, told -$58.14, Gate -$37.99): a close outside the scalp\'s own orders tells Gate\'s own result and is not called a stop; the ledger row keeps its estimate until the settle',async()=>{
 const {scalpEventText}=await import('../scalp_telegram.mjs');
 const run=async({income})=>{
  const clock={t:T0},v=fakeVenue(),events=[];
  const ex=makeExec({v,clock,events});await ex.scan(T0);const p=ex.store.open[0];assert.ok(p,JSON.stringify(ex.store.skips));
  ex.config={...ex.config,venue:'GATEIO'};
  clock.t+=10000;await ex.reconcile();const seen=p.exchangePosition.at;assert.ok(seen>0);
  // Closed in the app at the entry -1 % (no order of the scalp fills); the quote then runs 2 % lower.
  const closeAt=clock.t+3000,qty=v.st.amt,avg=p.avg;v.st.amt=0;v.setMark(+(avg*.98).toFixed(2));
  v.client.income=async()=>income({closeAt,qty,avg});
  for(let i=0;i<3&&ex.store.open.length;i++){clock.t+=5000;await ex.reconcile()}
  const x=ex.store.closed.at(-1),e=events.findLast(e=>e.type==='CLOSED');
  return {x,e,qty,avg,ex};
 };
 {const {x,e,qty,avg}=await run({income:({closeAt,qty,avg})=>[
   {symbol:'SOL-USDT',incomeType:'TRADING_FEE',income:'-0.10',time:String(T0)},
   {symbol:'SOL-USDT',incomeType:'REALIZED_PNL',income:String(-(avg*.01)*qty),time:String(closeAt)},
   {symbol:'SOL-USDT',incomeType:'TRADING_FEE',income:'-0.09',time:String(closeAt)}]});
  const want=Math.round((-(avg*.01)*qty-0.19)*1e4)/1e4;
  assert.equal(e.netUSD,want,'the alert gives the account book of the trade');assert.equal(e.netSource,'EXCHANGE');assert.equal(e.noOwnFill,true);
  assert.ok(x.netUSD<want-1,`the ledger row keeps its estimate (${x.netUSD}) until the settle`);assert.equal(x.netSource,'ESTIMATE');
  const text=scalpEventText(e);
  assert.match(String(text),/Gate 실현 손익/);assert.match(String(text),/거래소에서 청산됨/);assert.doesNotMatch(String(text),/· 손절/);}
 // Gate has not booked the close yet: the estimate stays and the alert says the fill price is not known.
 {const {x,e}=await run({income:()=>[{symbol:'SOL-USDT',incomeType:'TRADING_FEE',income:'-0.10',time:String(T0)}]});
  assert.equal(e.netUSD,x.netUSD);assert.equal(e.netSource,'ESTIMATE_PRICE_AFTER');assert.equal(e.noOwnFill,true);
  assert.match(String(scalpEventText(e)),/체결가 미확인/);}
});

test('Gate entry observation is detached, copies scalars and cannot modify or delay the real order path',async()=>{
 const calls=[],seen=[];
 for(const observe of [false,true]){
  const v=fakeVenue(),ex=makeExec({v});
  ex.config={...ex.config,venue:'GATEIO',makerEntry:true};
  ex.contracts=async()=>new Map([['SOLUSDT',{...SOL,contractSizeBase:'0.01'}]]);
  if(observe)ex.onEntryObservation=async e=>{seen.push({...e});e.qty=0;throw Error('public book unavailable')};
  await ex.scan(T0);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ex.store.open.length,1);
  calls.push(v.calls.map(({type,side,price,quantity,timeInForce})=>({type,side,price,quantity,timeInForce})));
 }
 assert.deepEqual(calls[0],calls[1]);assert.ok(calls[0].some(x=>x.type==='MARKET'));
 assert.equal(seen.length,1);
 assert.deepEqual(Object.keys(seen[0]).sort(),['at','barAt','checked','direction','multiplier','qty','step','symbol','tick']);
 assert.equal(seen[0].multiplier,.01);assert.ok(seen[0].qty>0);
});

test('opt-in Gate pilot requires depth, caps first IOC and preserves protection on a daily stop',async()=>{
 const {pilotConfig}=await import('../gate_pilot.mjs');
 const {scalpGateExecConfig,gateLiveRunConfig}=await import('../gateio_scalp_adapter.mjs');
 // The fixture coin is in a 4H uptrend, which the stricter entry (2026-12-22, tests/scalp_ladder.test.mjs) would skip.
 const env={SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_ZONE_SIGNALS:'off',SCALP_GATE_STRICT_ENTRY:'off'};
 const base=gateLiveRunConfig(scalpGateExecConfig(env));
 for(const liquid of [true,false]){
  const v=fakeVenue(),ex=makeExec({v});
  ex.config=pilotConfig(base,{SCALP_GATE_PILOT:'C-3',SCALP_GATE_PILOT_CAP_USD:'1000'});
  ex.config.btcGuard=false; // synthetic universe has SOL only
  ex.contracts=async()=>new Map([['SOLUSDT',{...SOL,contractSizeBase:.01}]]);
  ex.bookOf=async()=>({ok:true,mid:PX,bid:PX-.01,ask:PX+.01,sourceTime:T0,receivedAt:T0,
   levels:{sizeUnit:'CONTRACT',asks:[[PX+.01,liquid?5000:1]],bids:[[PX-.01,5000]]}});
  const st=await ex.scan(T0);
  if(!liquid){
   assert.equal(st.entered,0);assert.equal(v.calls.length,0);
   assert.ok(ex.store.skips.some(x=>x.reason==='PILOT_DEPTH'));continue;
  }
  assert.equal(st.entered,1,JSON.stringify(ex.store.skips));
  const p=ex.store.open[0];
  assert.ok(p.leverage<=5&&p.ladder.reserveMarginUSD<=50);
  assert.ok(v.calls.some(o=>o.timeInForce==='IOC'&&Number(o.price)<=ENTRY*1.001));
  assert.ok(!v.calls.some(o=>o.type==='MARKET'));
  assert.ok(p.hardStopOrderId);
  ex.store.closed.push({symbol:'OTHERUSDT',closedAt:T0,netUSD:-19.8});
  v.setMark(nextAddMark(p));
  await ex.reconcile();
  assert.ok(ex.store.pilotDay.stopped,JSON.stringify(ex.store.pilotDay));
  assert.equal(addOrders(v).length,0);
  assert.equal(ex.armed,false);
  assert.throws(()=>ex.arm(),/PILOT_STOP/);
  assert.ok(p.hardStopOrderId);
 }
});

test('pilot with unavailable BTC input cannot send a fresh order',async()=>{
 const {pilotConfig}=await import('../gate_pilot.mjs');
 const {scalpGateExecConfig,gateLiveRunConfig}=await import('../gateio_scalp_adapter.mjs');
 const base=gateLiveRunConfig(scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_ZONE_SIGNALS:'off'}));
 const v=fakeVenue(),ex=makeExec({v});
 ex.config=pilotConfig(base,{SCALP_GATE_PILOT:'C-3',SCALP_GATE_PILOT_CAP_USD:'1000'});
 const s=await ex.scan(T0);
 assert.equal(s.entered,0);assert.equal(v.calls.length,0);
 assert.ok(ex.store.skips.some(x=>x.reason==='PILOT_UNVERIFIED'));
});
