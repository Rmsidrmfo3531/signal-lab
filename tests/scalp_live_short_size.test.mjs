// 실계좌 단타 숏 0.5배 (user 2026-12-08 23:45 "1번(실계좌만 숏 0.5배)으로 진행"; daily backtest v5 shortHalf, 22 days of the
// real-account package: net 289.5 -> 220.2, PF 1.68 -> 1.88, worst trade −54.2 -> −32.6, MDD −62.2 -> −36.6). A real-account
// SHORT TRADER_LADDER entry gets its ladder budget (unit, every step, quantity, margin) x SCALP_LIVE_SHORT_SIZE_MULT (default
// 0.5, 0.1~1); LONG and the testnet are unchanged; an open ladder keeps the unit it was planned with (also after a restart);
// a cut SHORT under the venue minimum is skipped, never raised back. Fake BingX client only: no network, no orders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {ScalpExecutor,scalpExecConfig,scalpLiveExecConfig,scalpLiveConfigSummary,scalpLadderSideMult,scalpLadderSizeMult,SCALP_LIVE_CONFIRM_TOKEN,SCALP_LIVE_DEFAULTS,SCALP_LIVE_SIZING_ENV} from '../scalp_executor.mjs';
import {planLadder} from '../scalp_ladder.mjs';
import {scalpEventText} from '../scalp_telegram.mjs';
import {ledgerSummary} from '../reports_push.mjs';
import {reasonInfo,REASON_CODES} from '../public/scalp_reasons.js';
import {copyHTML,liveScalpReasonHTML} from '../public/live_control.js';

const I=300000,H=3600000,BUCKET=Math.floor(Date.parse('2026-11-16T03:00:00Z')/I),T0=BUCKET*I+5000;
function crash({lastOpen=(BUCKET-1)*I}={}){
 const rows=[];let p=100;const push=(o,h,l,c,v)=>rows.push([0,o,h,l,c,v]);
 for(let i=0;i<50;i++){const o=p,c=p+(i%2?.05:-.05);push(o,Math.max(o,c)+.1,Math.min(o,c)-.1,c,100);p=c}
 for(let i=0;i<4;i++){const o=p,c=p-6/4;push(o,o+.05,c-.1,c,100*10*(i===3?1:.5));p=c}
 push(p,p+.15,p-.8,p+.1,800);
 return rows.map((r,i)=>{const t=lastOpen-(rows.length-1-i)*I;return [t,...r.slice(1,6).map(String),t+I-1,String(r[5]*r[4])]});
}
// The same move upside down (a pump, then a rejection): the SHORT signal.
const rise=()=>crash().map(r=>[r[0],String(200-r[1]),String(200-r[3]),String(200-r[2]),String(200-r[4]),r[5],r[6],r[7]]);
const up4h=now=>Array.from({length:301},(_,i)=>{const t=now-(301-i)*4*H-1000,c=50+i*.1;return [t,String(c),String(c+.2),String(c-.2),String(c),'1000',t+4*H-1,'1']});
const down4h=now=>up4h(now).map(r=>{const c=200-(Number(r[4])-50);return [r[0],String(c),String(c+.2),String(c-.2),String(c),'1000',r[6],'1']});
const hourly=now=>Array.from({length:40},(_,i)=>{const t=now-(40-i)*H-1000,c=94;return [t,String(c),String(c*1.002),String(c*.998),String(c),'1000',t+H-1,'1']});
const PX_L=+(Number(crash().at(-1)[4])+.02).toFixed(2),PX_S=+(Number(rise().at(-1)[4])-.02).toFixed(2);
const SOL={symbol:'SOLUSDT',venueSymbol:'SOL-USDT',tickSize:'0.01',quantityStep:'0.01',minQuantityBase:'0.01',minNotionalUSDT:2,tradable:true};
const LIVE_ENV={SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_ZONE_SIGNALS:'off',SCALP_MIN_SCORE:'0',SCALP_BTC_GUARD:'off',SCALP_STOP_LOSS:'off'};
const TN_ENV={SCALP_ZONE_SIGNALS:'off',SCALP_MIN_SCORE:'0',SCALP_BTC_GUARD:'off',SCALP_STOP_LOSS:'off',SCALP_DAILY_LOSS_PCT:'10'};

/** One-way BingX fake, both sides (signed positionAmt): PostOnly never rests (CANCELED, 0), IOC fills at the mark when its
 * price allows it, MARKET at the mark. */
function fakeVenue({mode='LIVE',px}){
 const st={amt:0,avg:0,mark:px},orders=new Map(),calls=[];let id=1;
 const add=(p,extra={})=>{const o={orderId:String(id++),...p,status:'NEW',...extra};orders.set(o.orderId,o);return o};
 const open=(sign,q,price)=>{const a=Math.abs(st.amt);st.avg=(st.avg*a+price*q)/(a+q);st.amt=+(st.amt+sign*q).toFixed(8)};
 const reduce=q=>{if(q>Math.abs(st.amt)+1e-9)throw Object.assign(Error('reduce only'),{code:'VENUE_ERROR_101205'});st.amt=st.amt>0?+(st.amt-q).toFixed(8):+(st.amt+q).toFixed(8)};
 const v={calls,orders,st,setMark(x){st.mark=x}};
 v.client={mode,
  positionMode:async()=>({dualSidePosition:false}),marginType:async()=>({marginType:'CROSSED'}),setMarginType:async()=>({}),
  leverage:async()=>({maxLongLeverage:20,maxShortLeverage:20}),setLeverage:async(s,side,l)=>({leverage:l}),
  positions:async()=>st.amt!==0?[{symbol:'SOL-USDT',positionSide:'BOTH',positionAmt:String(st.amt),avgPrice:String(st.avg),markPrice:String(st.mark),unrealizedProfit:String((st.mark-st.avg)*st.amt)}]:[],
  openOrders:async()=>({orders:[...orders.values()].filter(o=>o.status==='NEW')}),
  getOrder:async(s,{orderId,clientOrderId})=>({order:[...orders.values()].find(o=>orderId?o.orderId===String(orderId):o.clientOrderId===clientOrderId)??null}),
  cancelOrder:async(s,oid,opt={})=>{const o=oid?orders.get(String(oid)):[...orders.values()].find(x=>x.clientOrderId===opt.clientOrderId);if(o&&o.status==='NEW')o.status='CANCELED';return {}},
  placeOrder:async(p,{beforeSend}={})=>{
   const reason=beforeSend?.();if(reason)throw Object.assign(Error(reason),{code:'ENTRY_NOT_SENT',reason});
   calls.push(p);const q=Number(p.quantity),sign=p.side==='SELL'?-1:1,red=String(p.reduceOnly)==='true';
   if(/STOP|TAKE_PROFIT/.test(p.type))return {order:add(p)};
   if(p.timeInForce==='PostOnly')return {order:add(p,{status:'CANCELED',executedQty:'0'})};
   if(p.type==='LIMIT'&&p.timeInForce==='IOC'){
    const can=p.side==='BUY'?Number(p.price)>=st.mark-1e-9:Number(p.price)<=st.mark+1e-9;
    if(!can)return {order:add(p,{status:'EXPIRED',executedQty:'0'})};
    if(red)reduce(q);else open(sign,q,st.mark);
    return {order:add(p,{status:'FILLED',executedQty:String(q),avgPrice:String(st.mark)})};
   }
   if(p.type==='MARKET'){if(red)reduce(q);else open(sign,q,st.mark);return {order:add(p,{status:'FILLED',executedQty:String(q),avgPrice:String(st.mark)})}}
   return {order:add(p,{status:'CANCELED',executedQty:'0'})};
  }};
 return v;
}
/** A real-account (live) or testnet executor on one SOL candidate: side SHORT (pump, 4H down) or LONG (dump, 4H up). */
function makeExec({side='SHORT',live=true,env={},balance={equity:2000,available:1600},clock={t:T0},dir=null,events=[],contract=SOL,v=null}={}){
 const px=side==='SHORT'?PX_S:PX_L,rows=side==='SHORT'?rise:crash,trend=side==='SHORT'?down4h:up4h;
 v??=fakeVenue({mode:live?'LIVE':'TESTNET',px});
 const config=live?scalpLiveExecConfig({...LIVE_ENV,...env}):scalpExecConfig({...TN_ENV,...env});
 const ex=new ScalpExecutor({config,client:v.client,contracts:async()=>new Map([['SOLUSDT',contract]]),
  tickers:async()=>[{symbol:'SOL-USDT',lastPrice:String(px),quoteVolume:'50000000'}],
  candles:async(s,iv)=>iv==='5m'?rows():iv==='1h'?hourly(clock.t):trend(clock.t),trendCandles:async()=>trend(clock.t),zoneCandles:async()=>[],
  priceOf:async()=>v.st.mark,markOf:async()=>v.st.mark,bookOf:async()=>({ok:true,bid:v.st.mark-.01,ask:v.st.mark+.01,mid:v.st.mark}),
  balance:async()=>balance,now:()=>clock.t,directory:dir,log:()=>{},onEvent:e=>events.push(e)});
 ex.arm();
 return {ex,v,events,clock};
}
async function opened(opt={}){const r=makeExec(opt);await r.ex.scan(r.clock.t);return {...r,p:r.ex.store.open[0]}}
const near=(a,b,msg,eps=1e-4)=>assert.ok(Math.abs(a-b)<eps,`${msg}: ${a} vs ${b}`);
const addOrders=v=>v.calls.filter(c=>/L\d+n\d+/.test(c.clientOrderId||'')&&String(c.reduceOnly)!=='true');
const entryQty=v=>v.calls.filter(c=>!/L\d+n\d+/.test(c.clientOrderId||'')&&String(c.reduceOnly)!=='true'&&!/STOP|TAKE_PROFIT/.test(c.type)&&c.timeInForce!=='PostOnly').reduce((s,c)=>s+Number(c.quantity),0);
/** The mark at a SHORT ladder's next add level (above the last fill by the spacing). */
const shortAddMark=p=>+(Math.ceil(p.ladder.lastFill*(1+p.ladder.spacingPct/100)*100)/100+.02).toFixed(2);
// $1,600 available x 40 % per coin x 0.80 capShare = $512 for an A ladder (2·2·4·6 = 14 units).
const BUDGET=512,UNITS=14;

test('config: real account SHORT 0.5x by default (0.1~1, a bad value = 0.5, never above 1), testnet 1 whatever the env; listed with the live sizing names',()=>{
 assert.equal(SCALP_LIVE_DEFAULTS.shortSizeMult,0.5);
 const on={SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN};
 assert.equal(scalpLiveExecConfig(on).ladderShortSizeMult,0.5);
 assert.equal(scalpLiveExecConfig({}).ladderShortSizeMult,0.5,'the OFF config carries it too (the daily backtest reads it)');
 for(const [raw,want] of [['0.3',.3],['0.1',.1],['1',1],['0.75',.75],['0',.5],['0.05',.5],['1.5',.5],['2',.5],['abc',.5],['',.5],['-0.5',.5]])
  assert.equal(scalpLiveExecConfig({...on,SCALP_LIVE_SHORT_SIZE_MULT:raw}).ladderShortSizeMult,want,`SCALP_LIVE_SHORT_SIZE_MULT=${raw}`);
 // The testnet has no cut and reads no env for it (its shorts stay the comparison).
 assert.equal(scalpExecConfig({}).ladderShortSizeMult,1);
 assert.equal(scalpExecConfig({SCALP_LIVE_SHORT_SIZE_MULT:'0.3',SCALP_SHORT_SIZE_MULT:'0.3'}).ladderShortSizeMult,1);
 // The side multiplier: SHORT only, (0, 1], never above 1.
 assert.equal(scalpLadderSideMult({ladderShortSizeMult:.5},'SHORT'),.5);
 assert.equal(scalpLadderSideMult({ladderShortSizeMult:.5},'LONG'),1);
 for(const bad of [undefined,null,0,-1,NaN,'x'])assert.equal(scalpLadderSideMult({ladderShortSizeMult:bad},'SHORT'),1,String(bad));
 assert.equal(scalpLadderSideMult({ladderShortSizeMult:3},'SHORT'),1,'never larger');
 assert.equal(scalpLadderSideMult(null,'SHORT'),1);
 // The size multiplier: grade x session (4 decimals), x side on the real account only.
 assert.deepEqual(scalpLadderSizeMult({euMult:1,tierMult:1.4,direction:'SHORT',config:{ladderShortSizeMult:.5},live:true}),{sideMult:.5,baseMult:1.4,sizeMult:.7});
 assert.deepEqual(scalpLadderSizeMult({euMult:1,tierMult:1.4,direction:'SHORT',config:{ladderShortSizeMult:.5},live:false}),{sideMult:1,baseMult:1.4,sizeMult:1.4});
 assert.deepEqual(scalpLadderSizeMult({euMult:.5,tierMult:.75,direction:'LONG',config:{ladderShortSizeMult:.5},live:true}),{sideMult:1,baseMult:.375,sizeMult:.375});
 // Env list and summary: the name only.
 assert.ok(SCALP_LIVE_SIZING_ENV.includes('SCALP_LIVE_SHORT_SIZE_MULT'));
 const env={...on,SCALP_LIVE_SHORT_SIZE_MULT:'0.3'};
 const s=scalpLiveConfigSummary(scalpLiveExecConfig(env),env);
 assert.equal(s.ladderShortSizeMult,.3);assert.deepEqual(s.envOverrides,['SCALP_LIVE_SHORT_SIZE_MULT']);assert.equal(s.defaults.shortSizeMult,.5);
 assert.equal(scalpLiveConfigSummary(scalpLiveExecConfig(on),on).ladderShortSizeMult,.5);
 assert.deepEqual(scalpLiveConfigSummary(scalpLiveExecConfig(on),on).envOverrides,[]);
 // Still OFF without both switches: the setting never turns the real account on.
 assert.equal(scalpLiveExecConfig({SCALP_LIVE_SHORT_SIZE_MULT:'0.5'}).mode,'OFF');assert.equal(scalpLiveExecConfig({SCALP_LIVE_SHORT_SIZE_MULT:'0.5'}).allowLive,false);
});

test('real-account SHORT: unit, every step, first quantity, reserved margin and worst case 0.5x; the per-coin cap, steps, spacing, TP, final line and hold caps unchanged; shown on Telegram, the panel and the upload',async()=>{
 const {ex,v,events,p}=await opened({side:'SHORT'});
 assert.ok(p,JSON.stringify(ex.store.skips));assert.equal(p.direction,'SHORT');assert.equal(p.management,'TRADER_LADDER');
 const {p:p1,v:v1}=await opened({side:'SHORT',env:{SCALP_LIVE_SHORT_SIZE_MULT:'1'}});
 assert.ok(p1);
 // 1.0x: $512 / 14 per unit; 0.5x: $256 / 14.
 near(p1.ladder.unitMarginUSD,BUDGET/UNITS,'1.0x unit');near(p.ladder.unitMarginUSD,BUDGET*.5/UNITS,'0.5x unit');
 assert.deepEqual(p.ladder.units,[2,2,4,6]);assert.deepEqual(p.ladder.units,p1.ladder.units,'steps unchanged');
 near(p.ladder.reserveMarginUSD,BUDGET*.5,'whole ladder margin');near(p.ladder.reserveMarginUSD/p1.ladder.reserveMarginUSD,.5,'reserved margin 0.5x');
 near(p.ladder.reserveRiskUSD/p1.ladder.reserveRiskUSD,.5,'worst case (every step at the final line + fees) 0.5x',1e-3);
 assert.equal(p.ladder.symbolCapUSD,p1.ladder.symbolCapUSD,'the per-coin cap is not changed');assert.equal(p.ladder.capUSD,p1.ladder.capUSD);
 for(const k of ['spacingPct','tpNetPct','finalLineRoePct','maxHoldMin','fullStepMaxHoldMin','reservePct'])assert.deepEqual(p.ladder[k],p1.ladder[k],k);
 assert.equal(p.leverage,p1.leverage);
 assert.equal(p.ladder.sizeMult,.5);assert.equal(p.ladder.sideMult,.5);assert.equal(p1.ladder.sizeMult,1);assert.ok(!('sideMult' in p1.ladder),'no field without a cut');
 // The first order (step 1 = 2 units): half the quantity (grid 0.01, rounded down both times).
 const q=entryQty(v),q1=entryQty(v1);
 assert.ok(q>0&&q1>0);assert.ok(Math.abs(q-q1/2)<=.011,`first quantity ${q} vs ${q1}/2`);
 near(p.filled,q,'filled = the entry order',1e-9);
 assert.ok(q*p.avg/p.leverage<=2*BUDGET*.5/UNITS+1e-6,'first margin within 2 units of the cut budget');
 // The venue stop still sits at −85 % ROE of the average (only the size is cut).
 assert.equal(v.calls.filter(c=>c.type==='STOP_MARKET').length,1);
 // Telegram entry notice: "숏 0.5x" with the sizing; none without the cut.
 const opened0=events.find(e=>e.type==='OPENED');assert.ok(opened0);
 const tg=scalpEventText(opened0);assert.match(tg,/ · 숏 0\.5x/,tg);assert.match(tg,/1단위 \$18\.29/);
 const tg1=scalpEventText({...opened0,ladder:{...opened0.ladder,sideMult:undefined}});assert.doesNotMatch(tg1,/숏 0\.5x|숏 1x/);
 // The panel: the setting next to the per-coin / total caps, and the open row's size note.
 const st=await ex.liveStatus();
 assert.equal(st.settings.ladderShortSizeMult,.5);assert.equal(st.positions[0].ladderView.sideMult,.5);
 const html=copyHTML({mode:'LIVE',enabled:true,armed:true,positions:[],closed:[],events:[],funds:{equity:2000,available:1600},liveScalp:{...st,mode:'LIVE'}});
 assert.match(html,/전체 <b>90%<\/b> · <span title="[^"]*">숏 <b>0\.5x<\/b><\/span> · 거래소 비상스탑/);
 assert.match(liveScalpReasonHTML(st.positions[0],st.settings),/숏 0\.5x/);
 // The results upload: the plan with its cut.
 const sum=ledgerSummary({open:[p],closed:[],events:[]},{now:T0});
 assert.equal(sum.open[0].ladder.sideMult,.5);assert.equal(sum.open[0].ladder.sizeMult,.5);
 assert.ok(!('sideMult' in ledgerSummary({open:[p1],closed:[],events:[]},{now:T0}).open[0].ladder));
});

test('real-account LONG and testnet SHORT keep their size (no cut, no field, no "숏" text)',async()=>{
 // Real-account LONG: $512 / 14 as before.
 const L=await opened({side:'LONG'});
 assert.ok(L.p,JSON.stringify(L.ex.store.skips));assert.equal(L.p.direction,'LONG');
 near(L.p.ladder.unitMarginUSD,BUDGET/UNITS,'LONG unit');assert.equal(L.p.ladder.sizeMult,1);assert.ok(!('sideMult' in L.p.ladder));
 const tgL=scalpEventText(L.events.find(e=>e.type==='OPENED'));assert.doesNotMatch(tgL,/숏 \d/);
 assert.doesNotMatch(liveScalpReasonHTML((await L.ex.liveStatus()).positions[0],{}),/숏 \d/);
 // A LONG with SCALP_LIVE_SHORT_SIZE_MULT=0.3 is the same.
 const L3=await opened({side:'LONG',env:{SCALP_LIVE_SHORT_SIZE_MULT:'0.3'}});
 assert.equal(L3.p.ladder.unitMarginUSD,L.p.ladder.unitMarginUSD);assert.equal(entryQty(L3.v),entryQty(L.v));
 // Testnet SHORT (equity $1,600, 20 % x 0.5 = $160): cap / 12 (v8 testnet [1,2,3,6]), whatever the env says; status shows 1.
 for(const env of [{},{SCALP_LIVE_SHORT_SIZE_MULT:'0.3'}]){
  const T=await opened({side:'SHORT',live:false,env,balance:{equity:1600,available:1600}});
  assert.ok(T.p,JSON.stringify(T.ex.store.skips));assert.equal(T.p.direction,'SHORT');assert.equal(T.p.mode,'TESTNET');
  near(T.p.ladder.unitMarginUSD,T.p.ladder.symbolCapUSD/12,'testnet SHORT unit');assert.equal(T.p.ladder.sizeMult,1);assert.ok(!('sideMult' in T.p.ladder));
  assert.equal(T.ex.status().settings.ladderShortSizeMult,1);
  assert.doesNotMatch(scalpEventText(T.events.find(e=>e.type==='OPENED')),/숏 0\.\d+x/);
 }
 // A testnet executor handed a config that carries a cut still does not cut (real account only).
 const H=await opened({side:'SHORT',live:false,balance:{equity:1600,available:1600}});
 H.ex.config={...H.ex.config,ladderShortSizeMult:.5};
 assert.equal(H.ex.status().settings.ladderShortSizeMult,1);
});

test('SCALP_LIVE_SHORT_SIZE_MULT set on the server reaches the entry: 0.3 -> 0.3x, 1 -> 1.0x (no cut), 2 -> the 0.5 default (never larger)',async()=>{
 for(const [raw,want] of [['0.3',.3],['1',1],['2',.5],['0.9',.9]]){
  const {p,ex}=await opened({side:'SHORT',env:{SCALP_LIVE_SHORT_SIZE_MULT:raw}});
  assert.ok(p,JSON.stringify(ex.store.skips));
  near(p.ladder.unitMarginUSD,BUDGET*want/UNITS,`SCALP_LIVE_SHORT_SIZE_MULT=${raw}`);
  assert.equal(p.ladder.sizeMult,want);
  if(want<1)assert.equal(p.ladder.sideMult,want);else assert.ok(!('sideMult' in p.ladder));
  assert.equal(ex.status().settings.ladderShortSizeMult,want);
 }
});

test('an open real-account SHORT keeps the plan it opened with: its remaining adds use its own unit, also after a restart with another SCALP_LIVE_SHORT_SIZE_MULT; new entries use the new one',async()=>{
 for(const [before,after] of [['1',undefined],[undefined,'1']]){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'scalp-live-short-'));
  try{
   const clock={t:T0};
   const a=makeExec({side:'SHORT',clock,dir,env:before?{SCALP_LIVE_SHORT_SIZE_MULT:before}:{}});
   await a.ex.scan(T0);const p=a.ex.store.open[0];assert.ok(p,JSON.stringify(a.ex.store.skips));
   const plannedUnit=p.ladder.unitMarginUSD,plannedCap=p.ladder.capUSD,plannedUnits=[...p.ladder.units],plannedSide=p.ladder.sideMult;
   near(plannedUnit,BUDGET*(before==='1'?1:.5)/UNITS,'planned unit');
   // A restart (a new executor on the same files) with the other setting.
   const b=makeExec({side:'SHORT',clock,dir,v:a.v,env:after?{SCALP_LIVE_SHORT_SIZE_MULT:after}:{}});
   assert.equal(b.ex.config.ladderShortSizeMult,after==='1'?1:.5,'the new setting is in force');
   assert.equal(scalpLadderSizeMult({direction:'SHORT',config:b.ex.config,live:true}).sideMult,after==='1'?1:.5,'a new entry would use it');
   const q=b.ex.store.open[0];assert.ok(q);
   assert.equal(q.ladder.unitMarginUSD,plannedUnit,'restored unit');assert.equal(q.ladder.capUSD,plannedCap);assert.deepEqual(q.ladder.units,plannedUnits);assert.equal(q.ladder.sideMult,plannedSide);
   // Step 2 (2 units) at the next level: 2 x the planned unit, not the new setting's.
   const mark=shortAddMark(q);a.v.setMark(mark);clock.t+=10000;await b.ex.reconcile();
   assert.equal(q.ladder.filled,2,String(q.ladder.lastReason));
   // The add: a PostOnly child (never rests in the fake), then the IOC remainder within 1.1 % (never market), same quantity.
   const add=addOrders(a.v);assert.deepEqual(add.map(c=>c.timeInForce),['PostOnly','IOC']);assert.ok(add.every(c=>c.side==='SELL'&&c.type!=='MARKET'));
   const want=Math.floor(2*plannedUnit*q.leverage/mark*(1+1e-9)*100)/100;
   for(const c of add)assert.ok(Math.abs(Number(c.quantity)-want)<1e-9,`add ${c.quantity} = 2 x planned unit ${want}`);
   const other=Math.floor(2*BUDGET*(after==='1'?1:.5)/UNITS*q.leverage/mark*(1+1e-9)*100)/100;
   assert.notEqual(Number(add[1].quantity),other,'not the new setting\'s quantity');
   near(q.ladder.fills[1].qty,want,'filled step 2',1e-9);
   assert.equal(q.ladder.unitMarginUSD,plannedUnit,'unit kept after the add');
   // The view keeps showing the cut the ladder was opened with (none for a ladder opened without one).
   const view=(await b.ex.liveStatus()).positions[0].ladderView;
   if(plannedSide)assert.equal(view.sideMult,plannedSide);else assert.ok(!('sideMult' in view));
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
 }
 // A ladder saved before this change (no sideMult, no allowRaise) loads and renders as before.
 const old=await opened({side:'SHORT',env:{SCALP_LIVE_SHORT_SIZE_MULT:'1'}});
 delete old.p.ladder.sideMult;
 const st=await old.ex.liveStatus();assert.ok(!('sideMult' in st.positions[0].ladderView));
 assert.doesNotMatch(liveScalpReasonHTML(st.positions[0],st.settings),/숏 \d/);
});

test('venue minimum: a cut SHORT whose smallest step is under it is skipped (LADDER_SHORT_BELOW_MINIMUM, no order), never raised back; 1.0x, LONG and the testnet as before; planLadder raises only when allowed',async()=>{
 // minimum 1.2 SOL at ~$106 / 10x = ~$12.7 margin (+10 % headroom ~$14.0) per smallest step (2 units).
 // 1.0x: 2 x $36.57 = $73.1 >= $14.0 -> no raise. Cut to 0.15x: 2 x $5.49 = $11.0 < $14.0 -> under the minimum.
 const BIG={...SOL,minQuantityBase:'1.2'};
 const cut=makeExec({side:'SHORT',contract:BIG,env:{SCALP_LIVE_SHORT_SIZE_MULT:'0.15'}});await cut.ex.scan(T0);
 assert.equal(cut.ex.store.open.length,0);
 const s=cut.ex.store.skips.at(-1);assert.equal(s.reason,'LADDER_SHORT_BELOW_MINIMUM',JSON.stringify(cut.ex.store.skips));
 assert.match(s.detail,/^숏 0\.15x · 가장 작은 단계 \$\d+\.\d+ < 거래소 최소 \$\d+\.\d+ \(크기를 키우지 않음\)$/);
 assert.equal(cut.v.calls.length,0,'no order at all');assert.equal(cut.v.st.amt,0);
 // The same entry at 1.0x enters, unraised.
 const full=makeExec({side:'SHORT',contract:BIG,env:{SCALP_LIVE_SHORT_SIZE_MULT:'1'}});await full.ex.scan(T0);
 assert.equal(full.ex.store.open.length,1,JSON.stringify(full.ex.store.skips));assert.equal(full.ex.store.open[0].ladder.raised,false);
 // A cut that still fits (0.5x: 2 x $18.29 = $36.6) enters unraised.
 const half=makeExec({side:'SHORT',contract:BIG});await half.ex.scan(T0);
 assert.equal(half.ex.store.open.length,1);assert.equal(half.ex.store.open[0].ladder.raised,false);near(half.ex.store.open[0].ladder.unitMarginUSD,BUDGET*.5/UNITS,'0.5x');
 // A minimum the 0.5x default is under (3.5 SOL: ~$40.8 with headroom > 2 x $18.29) while 1.0x (2 x $36.57) is not: the
 // default real-account SHORT is skipped, the same entry at 1.0x and the LONG enter unraised (as before).
 const MID={...SOL,minQuantityBase:'3.5'};
 const cutMid=makeExec({side:'SHORT',contract:MID});await cutMid.ex.scan(T0);
 assert.equal(cutMid.ex.store.open.length,0);assert.equal(cutMid.ex.store.skips.at(-1).reason,'LADDER_SHORT_BELOW_MINIMUM',JSON.stringify(cutMid.ex.store.skips));
 assert.match(cutMid.ex.store.skips.at(-1).detail,/^숏 0\.5x · /);assert.equal(cutMid.v.calls.length,0);
 const fullMid=makeExec({side:'SHORT',contract:MID,env:{SCALP_LIVE_SHORT_SIZE_MULT:'1'}});await fullMid.ex.scan(T0);
 assert.equal(fullMid.ex.store.open.length,1,JSON.stringify(fullMid.ex.store.skips));assert.equal(fullMid.ex.store.open[0].ladder.raised,false);
 const longMid=makeExec({side:'LONG',contract:MID});await longMid.ex.scan(T0);
 assert.equal(longMid.ex.store.open.length,1,JSON.stringify(longMid.ex.store.skips));assert.equal(longMid.ex.store.open[0].ladder.raised,false);
 // The testnet SHORT on that contract: no cut (its own $160 budget, the existing raise path).
 const tn=makeExec({side:'SHORT',live:false,contract:MID,balance:{equity:1600,available:1600}});await tn.ex.scan(T0);
 assert.ok(!tn.ex.store.skips.some(x=>x.reason==='LADDER_SHORT_BELOW_MINIMUM'),'never on the testnet');
 // planLadder: allowRaise:false never raises; with the default it raises as before.
 const base={symbolCapUSD:100,maxCapUSD:125,leverage:10,price:100,quantityStep:'0.01',minQty:1,minNotional:2,steps:[2,2,4,6]};
 const r0=planLadder({...base,sizeMult:.5});assert.equal(r0.ok,true);assert.equal(r0.raised,true);
 const r1=planLadder({...base,sizeMult:.5,allowRaise:false});
 assert.deepEqual(r1,{ok:false,reason:'LADDER_BELOW_MINIMUM',minUnitMarginUSD:11,capUSD:125,stepMarginUSD:+(2*50/14).toFixed(4),noRaise:true});
 const r2=planLadder({...base,sizeMult:2,allowRaise:false});assert.equal(r2.ok,true);assert.equal(r2.raised,false);
 assert.deepEqual(planLadder({...base,sizeMult:2,allowRaise:false}),planLadder({...base,sizeMult:2}),'above the minimum: identical plans');
 // The glossary has the reason (screen and Telegram name it).
 assert.ok(REASON_CODES.includes('LADDER_SHORT_BELOW_MINIMUM'));
 const info=reasonInfo('LADDER_SHORT_BELOW_MINIMUM',{ladderShortSizeMult:.5});
 assert.equal(info.label,'숏 축소 후 최소 미달');assert.match(info.desc,/크기를 0\.5배로 줄이는데/);assert.match(info.desc,/키우지 않고 건너뜁니다/);
 // The testnet glossary (settings 1) never reads "1배로 줄이는데".
 for(const S of [{ladderShortSizeMult:1},{}]){const d=reasonInfo('LADDER_SHORT_BELOW_MINIMUM',S).desc;assert.match(d,/크기를 줄이는데\(기본 0\.5배\), /);assert.doesNotMatch(d,/1배로|설정값/)}
});
