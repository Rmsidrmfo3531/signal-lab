// 고착 해소 (user 2026-12-13 20:38 "진행해"; ATUSDT testnet 2026-12-11 17:33 → 12-13): an unresolved order state that no
// check could settle (a refused runner close, VENUE_ERROR_101290) stopped every new entry for two days while BingX held no
// position and no order. SCALP_STUCK_RULES: the whole account waits only for globalMs, then the coin alone (testnet; the
// real account only while its coin reads flat); told once at alertMs; a ghost is taken out of the ledger only after strict
// coin reads (position + open orders) in a row. Fake BingX clients only: no network, no real orders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {ScalpExecutor,scalpExecConfig,scalpLiveExecConfig,SCALP_LIVE_CONFIRM_TOKEN,SCALP_STUCK_RULES} from '../scalp_executor.mjs';
import {scalpEventText} from '../scalp_telegram.mjs';
import {reasonInfo} from '../public/scalp_reasons.js';

const I=300000,M=60000,H=3600000,BUCKET=Math.floor(Date.parse('2026-11-16T03:00:00Z')/I),T0=BUCKET*I+5000;
function crash(lastOpen){
 const rows=[];let p=100;const push=(o,h,l,c,v)=>rows.push([0,o,h,l,c,v]);
 for(let i=0;i<50;i++){const o=p,c=p+(i%2?.05:-.05);push(o,Math.max(o,c)+.1,Math.min(o,c)-.1,c,100);p=c}
 for(let i=0;i<4;i++){const o=p,c=p-6/4;push(o,o+.05,c-.1,c,100*10*(i===3?1:.5));p=c}
 push(p,p+.15,p-.8,p+.1,800);
 return rows.map((r,i)=>{const t=lastOpen-(rows.length-1-i)*I;return [t,...r.slice(1,6).map(String),t+I-1,String(r[5]*r[4])]});
}
const up4h=now=>Array.from({length:301},(_,i)=>{const t=now-(301-i)*4*H-1000,c=50+i*.1;return [t,String(c),String(c+.2),String(c-.2),String(c),'1000',t+4*H-1,'1']});
const hourly=now=>Array.from({length:40},(_,i)=>{const t=now-(40-i)*H-1000,c=94;return [t,String(c),String(c*1.002),String(c*.998),String(c),'1000',t+H-1,'1']});
const ENTRY=Number(crash((BUCKET-1)*I).at(-1)[4]),PX=+(ENTRY+.02).toFixed(2);
const contract=sym=>({symbol:sym,venueSymbol:sym.replace('USDT','-USDT'),tickSize:'0.01',quantityStep:'0.01',minQuantityBase:'0.01',minNotionalUSDT:2,tradable:true});
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'scalp-stuck-'));
const absent=()=>Object.assign(Error('order not exist'),{code:'VENUE_ERROR_80016'});

/** One-way BingX fake (TESTNET or LIVE), one position per venue symbol. Knobs: refuseClose (a reduce-only market close
 * refused with VENUE_ERROR_101290), lookupError (getOrder throws it for a client id it does not hold), positionsFail /
 * positionsBad / ordersFail (the coin reads), restingNew (an order id the venue answers NEW for, but never lists). */
function venue(mode='TESTNET'){
 const st=new Map(),orders=new Map(),calls=[],knob={refuseClose:false,lookupError:null,positionsFail:false,positionsBad:false,ordersFail:false,restingNew:new Set(),cancelFails:false};let id=1;
 const S=vs=>{if(!st.has(vs))st.set(vs,{amt:0,avg:0,mark:0});return st.get(vs)};
 const add=(p,extra={})=>{const o={orderId:String(id++),...p,status:'NEW',...extra};orders.set(o.orderId,o);return o};
 const reduce=(s,q)=>{s.amt=s.amt>0?+Math.max(0,s.amt-q).toFixed(8):+Math.min(0,s.amt+q).toFixed(8)};
 const client={mode,
  positionMode:async()=>({dualSidePosition:false}),marginType:async()=>({marginType:'CROSSED'}),setMarginType:async()=>({}),
  leverage:async()=>({maxLongLeverage:20,maxShortLeverage:20}),setLeverage:async(s,side,l)=>({leverage:l}),
  positions:async vs=>{
   if(vs&&knob.positionsFail)throw Object.assign(Error('positions down'),{code:'NETWORK_UNREACHABLE'});
   if(vs&&knob.positionsBad)return {invalid:true};
   return [...st.entries()].filter(([k,v])=>v.amt!==0&&(!vs||k===vs)).map(([k,v])=>({symbol:k,positionSide:'BOTH',positionAmt:String(v.amt),avgPrice:String(v.avg),markPrice:String(v.mark||v.avg),unrealizedProfit:String(((v.mark||v.avg)-v.avg)*v.amt)}));
  },
  openOrders:async vs=>{if(knob.ordersFail)throw Object.assign(Error('orders down'),{code:'VENUE_ERROR_109400'});return {orders:[...orders.values()].filter(o=>o.status==='NEW'&&(!vs||o.symbol===vs))}},
  getOrder:async(s,{orderId,clientOrderId})=>{
   if(clientOrderId&&knob.restingNew.has(clientOrderId))return {order:{orderId:'rest-'+clientOrderId,clientOrderId,symbol:s,status:'NEW',executedQty:'0'}};
   const o=[...orders.values()].find(x=>orderId?x.orderId===orderId:x.clientOrderId===clientOrderId);
   if(!o&&knob.lookupError)throw knob.lookupError();
   return {order:o??null};
  },
  cancelOrder:async(s,oid)=>{calls.push({op:'cancel',oid});if(knob.cancelFails)throw Object.assign(Error('cancel failed'),{code:'VENUE_ERROR_109400'});const o=orders.get(oid);if(o&&o.status==='NEW')o.status='CANCELED';return {}},
  placeOrder:async(p,{beforeSend}={})=>{
   const reason=beforeSend?.();if(reason)throw Object.assign(Error(reason),{code:'ENTRY_NOT_SENT',reason});
   calls.push({op:'order',...p});const s=S(p.symbol),q=Number(p.quantity),sign=p.side==='SELL'?-1:1;
   if(p.type==='MARKET'){
    if(p.reduceOnly&&knob.refuseClose)throw Object.assign(Error('refused'),{code:knob.refuseCode||'VENUE_ERROR_101290'});
    if(p.reduceOnly&&knob.closeRests)return {order:add(p,{executedQty:'0'})};
    if(p.reduceOnly&&knob.maxCloseQty&&q>knob.maxCloseQty)throw Object.assign(Error('too big'),{code:'VENUE_ERROR_101208'});
    if(p.reduceOnly&&knob.maxFillQty&&q>knob.maxFillQty)return {order:add(p,{status:'CANCELED',executedQty:'0'})};
    const px=s.mark||PX;
    if(p.reduceOnly)reduce(s,q);
    else{s.avg=(s.avg*Math.abs(s.amt)+px*q)/(Math.abs(s.amt)+q);s.amt=+(s.amt+sign*q).toFixed(8)}
    return {order:add(p,{status:'FILLED',executedQty:String(q),avgPrice:String(px)})};
   }
   return {order:add(p)};
  }};
 const flat=vs=>{S(vs).amt=0;for(const o of orders.values())if(o.symbol===vs&&o.status==='NEW')o.status='CANCELED'};
 return {client,calls,st:S,orders,knob,flat};
}
const closeOrders=v=>v.calls.filter(c=>c.op==='order'&&c.type==='MARKET'&&c.reduceOnly);
const entries=v=>v.calls.filter(c=>c.op==='order'&&c.type==='MARKET'&&!c.reduceOnly&&!/L\d+n/.test(c.clientOrderId||''));

/** Testnet executor; candles follow the clock, so a scan at any time finds the same fresh signal on every coin listed. */
function make(v,{clock,symbols=['SOLUSDT'],dir=null,events=null,config={},income=null}={}){
 if(income)v.client.income=income;
 const cmap=new Map(symbols.map(s=>[s,contract(s)]));
 const b=()=>Math.floor(clock.t/I);
 return new ScalpExecutor({config:{...scalpExecConfig({}),minScore:0,makerEntry:false,makerExit:false,ladderPartialTrail:false,dailyLossPct:50,btcGuard:false,...config},client:v.client,
  contracts:async()=>cmap,tickers:async()=>symbols.map(s=>({symbol:s.replace('USDT','-USDT'),quoteVolume:'90000000'})),
  candles:async(s,iv)=>iv==='5m'?[...crash((b()-1)*I),[b()*I,'100','100','100','100','1',b()*I+I-1,'1']]:iv==='1h'?hourly(clock.t):up4h(clock.t),
  zoneCandles:async()=>[],priceOf:async()=>PX,markOf:async()=>PX,balance:async()=>({equity:10000,available:9000}),gate:()=>({ok:true}),isBusy:()=>false,
  directory:dir,now:()=>clock.t,onEvent:e=>events?.push(e)});
}
/** Real-account executor (TRADER_LADDER, the live rails on: -85 % venue hard stop, 20 % free margin, spread guard). */
function makeLive(v,{clock,symbols=['SOLUSDT'],dir=null,events=null,income=null}={}){
 if(income)v.client.income=income;
 const config=scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_LIVE_MANAGEMENT:'TRADER_LADDER',
  SCALP_MAKER_ENTRY:'off',SCALP_TREND_MODE:'on',SCALP_ZONE_SIGNALS:'off',SCALP_MIN_SCORE:'0',SCALP_BTC_GUARD:'off',SCALP_STOP_LOSS:'off',SCALP_SCALE_IN:'on'});
 const cmap=new Map(symbols.map(s=>[s,contract(s)]));
 const b=()=>Math.floor(clock.t/I);
 return new ScalpExecutor({config:{...config,makerExit:false,ladderPartialTrail:false},client:v.client,fileName:'scalp-store-live.json',journalFileName:'scalp-journal-live.jsonl',signalsFileName:'scalp-signals-live.jsonl',
  contracts:async()=>cmap,tickers:async()=>symbols.map(s=>({symbol:s.replace('USDT','-USDT'),lastPrice:String(PX),quoteVolume:'50000000'})),
  candles:async(s,iv)=>iv==='5m'?[...crash((b()-1)*I),[b()*I,'100','100','100','100','1',b()*I+I-1,'1']]:iv==='1h'?hourly(clock.t):up4h(clock.t),
  trendCandles:async()=>up4h(clock.t),zoneCandles:async()=>[],priceOf:async()=>PX,markOf:async()=>PX,bookOf:async()=>({ok:true,bid:PX-.01,ask:PX+.01,mid:PX}),
  balance:async()=>({equity:2000,available:1600}),gate:()=>({ok:true}),isBusy:()=>false,directory:dir,now:()=>clock.t,onEvent:e=>events?.push(e)});
}
/** Opens SOL on a fresh executor, then sends it to the final line with the venue refusing the market close. */
async function stuckClose({live=false,dir=tmp(),events=[]}={}){
 const v=venue(live?'LIVE':'TESTNET'),clock={t:T0};
 const ex=(live?makeLive:make)(v,{clock,dir,events});ex.arm();
 const st=await ex.scan();
 assert.equal(st.entered,1,JSON.stringify(st));
 const p=ex.store.open[0];
 v.knob.refuseClose=true;
 v.st('SOL-USDT').mark=+(p.avg*.5).toFixed(2);
 clock.t+=15000;await ex.reconcile();
 assert.ok(p.marketExit,'final line set the market exit');
 assert.equal(p.marketExit.attempt.refused,'VENUE_ERROR_101290','the refusal is kept on the attempt');
 assert.equal(closeOrders(v).length,1);
 return {v,clock,ex,p,dir,events};
}
/** The ATUSDT record as it sits on the server since 2026-12-11: an attempt saved before this fix (no `at`, no `refused`),
 * whose lookup never answers (getOrder fails with another error every time), the venue flat with no order left. */
async function atusdtGhost({live=false,lookupError=()=>Object.assign(Error('bad'),{code:'VENUE_ERROR_109400'})}={}){
 const s=await stuckClose({live});
 const {v,p}=s;
 delete p.marketExit.attempt.refused;delete p.marketExit.attempt.gone;delete p.marketExit.attempt.at;
 v.knob.lookupError=lookupError;
 v.flat('SOL-USDT');
 return s;
}

test('ATUSDT path reproduced: a close refused by the venue left a market exit no lookup could settle (blocked every entry)',async()=>{
 const {v,clock,ex,p}=await atusdtGhost();
 // Inside globalMs nothing changes: the whole account waits, no ghost read, no order.
 for(let i=0;i<20;i++){clock.t+=15000;await ex.reconcile()}
 assert.equal(ex.store.open[0],p);assert.ok(p.marketExit);
 assert.equal(ex.status().blocked,'UNRESOLVED_ORDER_STATE');
 assert.equal(closeOrders(v).length,1,'never a second close order');
 assert.equal(p.marketExit.lastReason,'VENUE_ERROR_109400');
});

test('testnet: after globalMs only the stuck coin waits (other coins enter); the held coin and its margin stay counted',async()=>{
 const dir=tmp();
 const {v,clock,ex}=await atusdtGhost();
 // Restart with a second coin listed (the same ledger file) once the state is older than globalMs.
 fs.writeFileSync(path.join(dir,'scalp-store.json'),JSON.stringify(ex.store));
 clock.t+=SCALP_STUCK_RULES.globalMs+M;
 const ex2=make(v,{clock,dir,symbols:['SOLUSDT','AVAXUSDT']});ex2.arm();
 assert.equal(ex2.status().blocked,null,'older than globalMs: the account is not stopped');
 const sc=await ex2.scan();
 assert.equal(sc.error,null);
 assert.equal(ex2.store.open.length,2,'AVAX entered');
 assert.ok(ex2.store.open.some(x=>x.symbol==='AVAXUSDT'&&x.status==='OPEN'));
 assert.ok(ex2.store.skips.some(x=>x.symbol==='SOLUSDT'&&x.reason==='SYMBOL_ALREADY_HELD'),'the stuck coin is skipped');
 assert.equal(closeOrders(v).length,1);
 const u=ex2.runtimeSummary().unresolved;
 assert.equal(u.length,1);assert.equal(u[0].symbol,'SOLUSDT');assert.equal(u[0].scope,'SYMBOL');assert.equal(u[0].kind,'CLOSE_UNCONFIRMED');
});

test('testnet ghost: flat + no own order read twice (60 s apart) after 30 min -> STALE_GHOST_CLEARED, no order sent or cancelled',async()=>{
 const events=[];
 const {v,clock,ex,p}=await atusdtGhost();
 ex.onEvent=e=>events.push(e);
 const id=p.id,before=v.calls.length;
 // Followed and read from globalMs on; not cleared before clearMs.
 clock.t+=SCALP_STUCK_RULES.globalMs+M;await ex.reconcile();
 assert.equal(p.stuck.lastResult,'VENUE_FLAT');assert.equal(p.stuck.flatStreak,1);
 clock.t+=M;await ex.reconcile();
 assert.equal(p.stuck.flatStreak,2);assert.equal(ex.store.open.length,1,'under clearMs: kept');
 for(let t=0;t<25;t++){clock.t+=M;await ex.reconcile()}
 assert.equal(ex.store.open.length,0,'cleared once older than clearMs with two flat reads in a row');
 const row=ex.store.closed.at(-1);
 assert.equal(row.id,id);assert.equal(row.closeReason,'STALE_GHOST_CLEARED');
 assert.equal(row.ghost.kind,'CLOSE_UNCONFIRMED');assert.equal(row.ghost.intendedReason,'EMERGENCY_ROE_STOP');assert.ok(row.ghost.checks>=2);
 assert.equal(row.ghost.settle,'EXCHANGE_INCOME');assert.equal(row.netSource,'ESTIMATE');assert.equal(row.marketExit,undefined);assert.equal(row.stuck,undefined);
 // The ghost path only read: no order placed, none cancelled.
 assert.equal(v.calls.slice(before).filter(c=>c.op==='order'||c.op==='cancel').length,0);
 const ev=events.filter(e=>e.type==='STALE_GHOST_CLEARED');
 assert.equal(ev.length,1);assert.equal(ev[0].booked,true);assert.ok(Number.isFinite(ev[0].netUSD));
 const text=scalpEventText(ev[0]);
 assert.match(text,/유령 포지션 정리/);assert.ok(!/\d{6,}/.test(text.replace(/[\d,.]+분/g,'')),'no order id in the text');
 assert.equal(events.filter(e=>e.type==='CLOSED'&&e.reason==='STALE_GHOST_CLEARED').length,1);
 assert.equal(ex.status().blocked,null);
});

test('testnet ghost result: the coin fund flow (exchange income) replaces the estimate',async()=>{
 const {v,clock,ex}=await atusdtGhost();
 let asked=null;
 // The runner's real close (by the venue) a minute after the entry, long before the ghost is cleared.
 v.client.income=async q=>{asked=q;const t=String(ex.store.closed.at(-1).createdAt+M);return [{symbol:'SOL-USDT',incomeType:'REALIZED_PNL',income:'-12.5',time:t},{symbol:'SOL-USDT',incomeType:'TRADING_FEE',income:'-0.75',time:t}]};
 for(let t=0;t<32;t++){clock.t+=M;await ex.reconcile()}
 const row=ex.store.closed.at(-1);assert.equal(row.closeReason,'STALE_GHOST_CLEARED');
 // The settle step of the routine check, 150 s after the clear.
 clock.t+=3*M;await ex.reconcile();
 const settled=ex.store.closed.find(x=>x.id===row.id);
 assert.equal(settled.netSource,'EXCHANGE');assert.equal(settled.netUSD,-13.25);
 assert.ok(asked.startTime<=settled.createdAt,'the window covers the whole trade');
});

test('ATUSDT shape with a lookup that answers "no such order": testnet settles the exit itself (CLOSE_ORDER_NOT_FOUND, 2 min on)',async()=>{
 const {v,clock,ex,p}=await atusdtGhost({lookupError:absent});
 clock.t+=15000;await ex.reconcile();
 assert.equal(ex.store.open[0],p,'under 2 minutes the lookup is waited for');assert.equal(p.marketExit.lastReason,'CLOSE_UNCONFIRMED');
 clock.t+=2*M;await ex.reconcile();
 assert.equal(ex.store.open[0],p,'one flat read is not enough');
 assert.equal(p.marketExit.lastReason,'CLOSE_UNCONFIRMED');
 clock.t+=15000;await ex.reconcile();
 assert.equal(ex.store.open.length,0);
 assert.equal(ex.store.closed.at(-1).closeReason,'EMERGENCY_ROE_STOP','closed under its own exit reason');
 assert.equal(closeOrders(v).length,1);
});

test('a refused close (new attempts): flat twice -> finished under its own reason; position still there -> waits, no new order',async()=>{
 const a=await stuckClose();
 a.v.flat('SOL-USDT');
 a.clock.t+=15000;await a.ex.reconcile();
 assert.equal(a.ex.store.open.length,1);
 a.clock.t+=15000;await a.ex.reconcile();
 assert.equal(a.ex.store.open.length,0);assert.equal(a.ex.store.closed.at(-1).closeReason,'EMERGENCY_ROE_STOP');
 assert.equal(closeOrders(a.v).length,1);

 // Testnet (user 2026-12-15 "해결해"): a refusal that is not a rate limit is sent again at half its size, a minute apart,
 // at most 8 times and never below one quantity step, then waits.
 const b=await stuckClose();
 for(let i=0;i<80;i++){b.clock.t+=15000;await b.ex.reconcile()}
 assert.equal(b.ex.store.open[0],b.p);assert.equal(b.p.marketExit.lastReason,'CLOSE_REFUSED');
 const qs=closeOrders(b.v).map(c=>Number(c.quantity)),sent=qs.length;
 assert.ok(sent>=2&&sent<=9,'a few smaller tries, then no more: '+qs);
 for(let i=1;i<qs.length;i++)assert.ok(qs[i]<qs[i-1]&&qs[i]>=0.01,'each try is smaller and at least one step: '+qs);
 for(let i=0;i<40;i++){b.clock.t+=15000;await b.ex.reconcile()}
 assert.equal(closeOrders(b.v).length,sent);
});

test('STRNUSDT 2026-12-15 (testnet): a close refused by a rate limit (109429) is sent again until it goes through',async()=>{
 const {v,clock,ex,p}=await stuckClose();
 p.marketExit.attempt.refused='VENUE_ERROR_109429';v.knob.refuseCode='VENUE_ERROR_109429';
 for(let i=0;i<30;i++){clock.t+=15000;await ex.reconcile()}
 assert.ok(closeOrders(v).length>4,'a rate limit is not counted against the 3 tries');
 assert.equal(ex.store.open[0],p,'still held while every close is refused');
 const sentBefore=closeOrders(v).length;
 // Never twice inside a minute, and never while the rate-limit pause runs.
 clock.t+=15000;await ex.reconcile();clock.t+=15000;await ex.reconcile();
 assert.ok(closeOrders(v).length<=sentBefore+1);
 v.knob.refuseClose=false;
 for(let i=0;i<12&&ex.store.open.length;i++){clock.t+=15000;await ex.reconcile()}
 assert.equal(ex.store.open.length,0,'closed once the venue takes the order');
 assert.equal(ex.store.closed.at(-1).closeReason,'EMERGENCY_ROE_STOP');
 assert.equal(v.st('SOL-USDT').amt,0);
});

test('STRNUSDT 2026-12-15 (testnet): a close refused as too big (101208) goes out in smaller pieces until flat',async()=>{
 const {v,clock,ex,p}=await stuckClose();
 const size=v.st('SOL-USDT').amt;
 v.knob.refuseClose=false;v.knob.maxCloseQty=Math.abs(size)/3;
 for(let i=0;i<120&&ex.store.open.length;i++){clock.t+=15000;await ex.reconcile()}
 assert.equal(ex.store.open.length,0,'closed in pieces');assert.equal(v.st('SOL-USDT').amt,0);
 assert.equal(ex.store.closed.at(-1).closeReason,'EMERGENCY_ROE_STOP');
 const qs=closeOrders(v).map(c=>Number(c.quantity));
 assert.ok(qs.filter(q=>q<=Math.abs(size)/3).length>=3,'several pieces: '+qs);
});

test('STRNUSDT shape after the first fix (testnet): full size refused before, then a rate limit -> the next close is half',async()=>{
 const {v,clock,ex,p}=await stuckClose();
 const size=Math.abs(v.st('SOL-USDT').amt);
 p.marketExit.refusedRetries=3;p.marketExit.attempt.refused='VENUE_ERROR_109429';
 v.knob.refuseClose=false;v.knob.maxCloseQty=size*0.6;
 for(let i=0;i<40&&ex.store.open.length;i++){clock.t+=15000;await ex.reconcile()}
 assert.equal(ex.store.open.length,0);assert.equal(v.st('SOL-USDT').amt,0);
 const qs=closeOrders(v).slice(1).map(c=>Number(c.quantity));
 assert.ok(qs.length>=2&&qs.every(q=>q<=size*0.6),'only pieces were sent: '+qs);
});

test('testnet: a close the venue ends with nothing filled goes out in pieces; each step is kept in the status (exitLog)',async()=>{
 const {v,clock,ex,p}=await stuckClose();
 const size=Math.abs(v.st('SOL-USDT').amt);
 v.knob.refuseClose=false;v.knob.maxFillQty=size/3;
 let seen=null;
 for(let i=0;i<120&&ex.store.open.length;i++){clock.t+=15000;await ex.reconcile();if(p.marketExit?.log?.length)seen=p.marketExit.log.map(e=>({...e}))}
 assert.equal(ex.store.open.length,0,'closed in pieces');assert.equal(v.st('SOL-USDT').amt,0);
 assert.ok(seen&&seen.some(e=>e.step==='send')&&seen.some(e=>e.step==='done_order'&&e.status==='CANCELED'),'the log shows the sends and the empty fills: '+JSON.stringify(seen));
 assert.ok(seen.every(e=>Number.isFinite(e.at)));
});

test('testnet exit log: a refusal keeps the venue message (no long tokens); the real account keeps no log',async()=>{
 const t=await stuckClose();
 for(let i=0;i<50;i++){t.clock.t+=15000;await t.ex.reconcile()}
 const u=t.ex.runtimeSummary().unresolved.find(x=>x.symbol==='SOLUSDT');
 assert.ok(u.exitLog.some(e=>e.step==='send_failed'&&e.code==='VENUE_ERROR_101290'&&e.msg==='refused'),JSON.stringify(u.exitLog));
 const l=await stuckClose({live:true});
 for(let i=0;i<8;i++){l.clock.t+=15000;await l.ex.reconcile()}
 assert.equal(l.p.marketExit.log,undefined);
});

test('testnet: a close order still open 5 minutes after it was sent is cancelled and sent again for what is left',async()=>{
 const v=venue('TESTNET'),clock={t:T0},events=[];
 const ex=make(v,{clock,dir:tmp(),events});ex.arm();
 assert.equal((await ex.scan()).entered,1);
 const p=ex.store.open[0];
 v.knob.closeRests=true;
 v.st('SOL-USDT').mark=+(p.avg*.5).toFixed(2);
 clock.t+=15000;await ex.reconcile();
 assert.ok(p.marketExit?.attempt?.orderId,'the close order rests on the venue');
 for(let i=0;i<16;i++){clock.t+=15000;await ex.reconcile()}
 assert.equal(v.calls.filter(c=>c.op==='cancel'&&c.oid===p.marketExit?.attempt?.orderId).length,0,'under 5 minutes it is waited for');
 v.knob.closeRests=false;
 for(let i=0;i<12&&ex.store.open.length;i++){clock.t+=15000;await ex.reconcile()}
 assert.ok(v.calls.some(c=>c.op==='cancel'),'the resting close was cancelled');
 const qs=closeOrders(v).map(c=>Number(c.quantity));
 assert.ok(qs.length>=2&&qs.slice(1).every(q=>q<=qs[0]/2+0.01),'the rest goes out again, in pieces once nothing filled: '+qs);
 assert.equal(ex.store.open.length,0);assert.equal(v.st('SOL-USDT').amt,0);
});

test('real account: a refused close is sent again, whole, with growing pauses of a minute at most, until it goes through',async()=>{
 // 2026-12-25: it was sent once and never again; the position stayed until somebody looked (or its stop on the venue went off)
 for(const code of ['VENUE_ERROR_109429','VENUE_ERROR_101290','HTTP_429','HTTP_400']){
  const {v,clock,ex,p}=await stuckClose({live:true});v.knob.refuseCode=code;const size=p.size,at=[clock.t];let n=closeOrders(v).length;
  for(let i=0;i<120;i++){clock.t+=1000;await ex.reconcile();if(closeOrders(v).length>n){n=closeOrders(v).length;at.push(clock.t)}}
  assert.deepEqual(at.slice(1).map((t,i)=>t-at[i]),[3000,6000,12000,24000,48000],'3, 6, 12, 24, 48 seconds');
  for(let i=0;i<400;i++){clock.t+=1000;await ex.reconcile();if(closeOrders(v).length>n){n=closeOrders(v).length;at.push(clock.t)}}
  assert.ok(at.slice(6).every((t,i)=>t-at[i+5]===60000));assert.equal(ex.store.open[0],p);assert.ok(closeOrders(v).every(o=>Number(o.quantity)===size),'never in pieces');
  assert.equal(new Set(closeOrders(v).map(o=>o.clientOrderId)).size,closeOrders(v).length,'a new id each');
  v.knob.refuseClose=false;for(let i=0;i<70;i++){clock.t+=1000;await ex.reconcile()}
  assert.equal(ex.store.open.length,0);assert.equal(ex.store.closed.at(-1).closeReason,'EMERGENCY_ROE_STOP');assert.equal(v.st('SOL-USDT').amt,0);
 }
});

test('a position still on the venue is never taken out of the ledger (hours of checks), and is told once',async()=>{
 const events=[];
 const {v,clock,ex,p}=await stuckClose();
 ex.onEvent=e=>events.push(e);
 v.knob.lookupError=()=>Object.assign(Error('bad'),{code:'VENUE_ERROR_109400'});
 delete p.marketExit.attempt.refused; // the lookup path, as the ATUSDT record
 for(let t=0;t<6*60;t++){clock.t+=M;await ex.reconcile()}
 assert.equal(ex.store.open[0],p);assert.ok(p.marketExit);
 assert.equal(p.stuck.lastResult,'POSITION_PRESENT');assert.equal(p.stuck.flatStreak,0);
 assert.equal(events.filter(e=>e.type==='STALE_GHOST_CLEARED').length,0);
 const told=events.filter(e=>e.type==='UNRESOLVED_STUCK');
 assert.equal(told.length,1,'told once');
 assert.equal(told[0].kind,'CLOSE_UNCONFIRMED');assert.equal(told[0].reason,'POSITION_PRESENT');assert.equal(told[0].scope,'SYMBOL');
 assert.match(scalpEventText(told[0]),/풀리지 않음/);
 assert.equal(closeOrders(v).length,1);
});

test('own order still on the venue, or any failed / odd read, never clears; a failure restarts the count',async()=>{
 const {v,clock,ex,p}=await atusdtGhost();
 // Our hard-stop-like order still listed for the coin (a client id made from the position id).
 v.orders.set('900',{orderId:'900',symbol:'SOL-USDT',clientOrderId:p.id+'hs9',type:'STOP_MARKET',status:'NEW'});
 for(let t=0;t<40;t++){clock.t+=M;await ex.reconcile()}
 assert.equal(ex.store.open[0],p);assert.equal(p.stuck.lastResult,'OWN_ORDER_OPEN');
 v.orders.get('900').status='CANCELED';
 // FLAT, then a failed read, then FLAT: the streak restarts, so no clear on the second flat.
 clock.t+=M;await ex.reconcile();assert.equal(p.stuck.flatStreak,1);
 v.knob.positionsFail=true;clock.t+=M;await ex.reconcile();
 assert.equal(p.stuck.lastResult,'POSITION_READ_FAILED');assert.equal(p.stuck.flatStreak,0);assert.equal(ex.store.open.length,1);
 v.knob.positionsFail=false;v.knob.positionsBad=true;clock.t+=M;await ex.reconcile();
 assert.equal(p.stuck.lastResult,'POSITION_READ_FAILED');assert.equal(ex.store.open.length,1);
 v.knob.positionsBad=false;v.knob.ordersFail=true;clock.t+=M;await ex.reconcile();
 assert.equal(p.stuck.lastResult,'ORDERS_READ_FAILED');assert.equal(ex.store.open.length,1);
 v.knob.ordersFail=false;clock.t+=M;await ex.reconcile();
 assert.equal(p.stuck.flatStreak,1);assert.equal(ex.store.open.length,1,'one flat read after a failure is not enough');
 clock.t+=M;await ex.reconcile();
 assert.equal(ex.store.open.length,0);assert.equal(ex.store.closed.at(-1).closeReason,'STALE_GHOST_CLEARED');
});

test('UNKNOWN entry whose maker order the venue calls NEW but never lists: cleared with no trade record; other coins enter',async()=>{
 const dir=tmp(),events=[];
 const v=venue(),clock={t:T0};
 const ex=make(v,{clock,dir,events});ex.arm();await ex.scan();
 const p=ex.store.open[0];
 // The shape an entry with a lost answer leaves (status UNKNOWN, nothing booked, a maker child to look up).
 Object.assign(p,{status:'UNKNOWN',filled:0,size:0,avg:null,unknownOrder:{makerClientOrderId:p.id+'p',makerOrderId:null,reason:'MAKER_STATE_UNCONFIRMED'}});
 v.flat('SOL-USDT');v.knob.restingNew.add(p.id+'p');v.knob.cancelFails=true;
 for(let i=0;i<8;i++){clock.t+=15000;await ex.reconcile()}
 assert.equal(ex.store.open[0],p,'the existing check keeps waiting on a lookup that says NEW');
 assert.equal(ex.status().blocked,'UNRESOLVED_ORDER_STATE','a recent unknown entry still stops every entry');
 fs.writeFileSync(path.join(dir,'scalp-store.json'),JSON.stringify(ex.store));
 clock.t=T0+SCALP_STUCK_RULES.globalMs+M;
 const ex2=make(v,{clock,dir,events,symbols:['SOLUSDT','AVAXUSDT']});ex2.arm();
 assert.equal(ex2.status().blocked,null);
 await ex2.scan();
 assert.ok(ex2.store.open.some(x=>x.symbol==='AVAXUSDT'),'another coin entered');
 for(let t=0;t<25;t++){clock.t+=M;await ex2.reconcile()}
 assert.ok(!ex2.store.open.some(x=>x.id===p.id),'cleared');
 assert.ok(!ex2.store.closed.some(x=>x.id===p.id),'no trade record for an entry never booked as filled');
 const ev=events.filter(e=>e.type==='STALE_GHOST_CLEARED');
 assert.equal(ev.length,1);assert.equal(ev[0].booked,false);assert.equal(ev[0].kind,'ENTRY_OUTCOME_UNKNOWN');
 assert.match(scalpEventText(ev[0]),/거래 기록 없이/);
});

test('a recent unknown entry or a pending add still stops every new entry, on both accounts',async()=>{
 for(const live of [false,true]){
  const v=venue(live?'LIVE':'TESTNET'),clock={t:T0};
  const ex=(live?makeLive:make)(v,{clock});ex.arm();await ex.scan();
  const p=ex.store.open[0];
  p.status='UNKNOWN';p.createdAt=clock.t;
  clock.t+=SCALP_STUCK_RULES.globalMs-M;
  assert.equal(ex.status().blocked,'UNRESOLVED_ORDER_STATE',`${live}: unknown entry under globalMs`);
  p.status='OPEN';p.ladder.pending={step:2,attemptedAt:clock.t-M,clientOrderId:p.id+'L2n1'};
  assert.equal(ex.status().blocked,'UNRESOLVED_ORDER_STATE',`${live}: add pending under 5 minutes`);
  clock.t+=5*M;
  assert.equal(ex.status().blocked,null,`${live}: an add pending over 5 minutes stops only itself, as before`);
 }
});

test('real account: other coins only while its coin reads flat; cleared only after 60 min and 3 flat reads over 10 min',async()=>{
 const events=[];
 const {v,clock,ex,p}=await atusdtGhost({live:true});
 ex.onEvent=e=>events.push(e);
 const start=p.marketExit.at,before=v.calls.length;
 // No live shortcut on "no such order": the testnet-only CLOSE_ORDER_NOT_FOUND is not used.
 v.knob.lookupError=absent;
 clock.t+=15000;await ex.reconcile();clock.t+=15000;await ex.reconcile();
 assert.equal(ex.store.open[0],p);
 // Past globalMs but not read yet: every entry still waits on the real account.
 clock.t=start+SCALP_STUCK_RULES.globalMs-1000;await ex.reconcile();
 assert.equal(ex.status().blocked,'UNRESOLVED_ORDER_STATE');
 clock.t=start+SCALP_STUCK_RULES.globalMs+1000;await ex.reconcile();
 assert.equal(p.stuck.lastResult,'VENUE_FLAT');
 assert.equal(ex.status().blocked,null,'its coin read flat: other coins may enter');
 // Reads every 5 minutes only.
 clock.t+=M;await ex.reconcile();assert.equal(p.stuck.checks,1);
 // A position back on the venue: everything stops again.
 v.st('SOL-USDT').amt=1;clock.t=start+SCALP_STUCK_RULES.globalMs+5*M+2000;await ex.reconcile();
 assert.equal(p.stuck.lastResult,'POSITION_PRESENT');assert.equal(ex.status().blocked,'UNRESOLVED_ORDER_STATE');
 v.flat('SOL-USDT');
 // At 31 minutes with two or more flat reads the testnet would clear; the real account does not.
 for(let t=start+16*M;t<=start+31*M;t+=M){clock.t=t;await ex.reconcile()}
 assert.ok(p.stuck.flatStreak>=3);assert.equal(ex.store.open.length,1,'31 min: kept on the real account');
 for(let t=start+32*M;t<start+SCALP_STUCK_RULES.LIVE.clearMs;t+=M){clock.t=t;await ex.reconcile()}
 assert.equal(ex.store.open.length,1,'under 60 min: kept');
 for(let t=start+SCALP_STUCK_RULES.LIVE.clearMs;t<start+SCALP_STUCK_RULES.LIVE.clearMs+6*M;t+=M){clock.t=t;await ex.reconcile()}
 assert.equal(ex.store.open.length,0,'cleared at the first flat read after 60 min');
 const row=ex.store.closed.at(-1);
 assert.equal(row.closeReason,'STALE_GHOST_CLEARED');assert.equal(row.ghost.settle,'ESTIMATE_ONLY');assert.ok(row.ghost.checks>=3);
 assert.equal(v.calls.slice(before).filter(c=>c.op==='order'||c.op==='cancel').length,0,'no order sent or cancelled');
 // The real account keeps the estimate: no fund-flow settle for a ghost.
 let asked=false;v.client.income=async()=>{asked=true;return []};
 clock.t+=3*M;await ex.reconcile();assert.equal(asked,false);
 assert.equal(events.filter(e=>e.type==='STALE_GHOST_CLEARED').length,1);
 assert.equal(ex.status().settings.stuckClearMin,60);assert.equal(ex.status().settings.stuckConfirmations,3);
});

test('real account: a close stuck with the position on the venue keeps every entry stopped (margin / limits unsure)',async()=>{
 const {clock,ex,p}=await stuckClose({live:true});
 for(let t=0;t<90;t++){clock.t+=M;await ex.reconcile()}
 assert.equal(ex.store.open[0],p);assert.equal(p.stuck.lastResult,'POSITION_PRESENT');
 assert.equal(ex.status().blocked,'UNRESOLVED_ORDER_STATE');
 assert.equal(ex.runtimeSummary().unresolved[0].scope,'ALL');
});

test('restart keeps the age, the reads and the notice: the clear goes on, the notice is not sent again',async()=>{
 const dir=tmp(),events=[];
 const {v,clock,ex,p}=await atusdtGhost();
 ex.onEvent=e=>events.push(e);
 // Followed long enough to be told (alertMs and two checks), still kept: an own order is listed.
 v.orders.set('901',{orderId:'901',symbol:'SOL-USDT',clientOrderId:p.id+'lx1',type:'LIMIT',status:'NEW'});
 for(let t=0;t<35;t++){clock.t+=M;await ex.reconcile()}
 assert.equal(events.filter(e=>e.type==='UNRESOLVED_STUCK').length,1);
 v.orders.get('901').status='CANCELED';
 clock.t+=M;await ex.reconcile();assert.equal(p.stuck.flatStreak,1);
 fs.writeFileSync(path.join(dir,'scalp-store.json'),JSON.stringify(ex.store));
 const ex2=make(v,{clock,dir,events});
 const q=ex2.store.open[0];
 assert.equal(q.stuck.flatStreak,1);assert.ok(q.stuck.alertedAt>0);assert.equal(q.stuck.since,p.stuck.since);
 clock.t+=M;await ex2.reconcile();
 assert.equal(ex2.store.open.length,0,'the second flat read after the restart completes the clear');
 assert.equal(events.filter(e=>e.type==='UNRESOLVED_STUCK').length,1,'not told again after the restart');
 assert.equal(events.filter(e=>e.type==='STALE_GHOST_CLEARED').length,1);
});

test('glossary and notices for the new codes',()=>{
 for(const c of ['STALE_GHOST_CLEARED','UNRESOLVED_STUCK','VENUE_FLAT','POSITION_PRESENT','OWN_ORDER_OPEN','ORDERS_READ_FAILED','POSITION_READ_FAILED','CLOSE_REFUSED','CLOSE_ORDER_NOT_FOUND'])assert.ok(reasonInfo(c),c);
 const S=new ScalpExecutor({config:scalpExecConfig({})}).status().settings;
 assert.match(reasonInfo('STALE_GHOST_CLEARED',S).desc,/30분/);assert.match(reasonInfo('UNRESOLVED_ORDER_STATE',S).desc,/10분/);
 const live=scalpEventText({type:'UNRESOLVED_STUCK',mode:'LIVE',symbol:'ATUSDT',direction:'SHORT',kind:'CLOSE_UNCONFIRMED',minutes:45,reason:'VENUE_FLAT',detail:'VENUE_ERROR_101290',scope:'ALL',clearMin:60,confirmations:3});
 assert.match(live,/새 진입 전체를 멈춘/);assert.match(live,/3번 연속/);assert.match(live,/60분/);
});
