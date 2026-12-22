// 카피식 추매 TRADER_LADDER (scalp_ladder.mjs + scalp_executor.mjs, user 2026-11-24 21:33-21:35): ladder sizing, adds
// (spacing / strong zone), take profit on the average net of fees, max hold, final line, budget reservation, restart
// idempotency and LIVE refusal. Fake BingX TESTNET client only: no network, no orders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {ScalpExecutor,scalpExecConfig,scalpLiveExecConfig,SCALP_LIVE_CONFIRM_TOKEN,scalpPartialSplit} from '../scalp_executor.mjs';
import {TRADER_LADDER,SCALP_MANAGEMENTS,scalpManagementOf,planLadder,ladderZoneBoost,ladderNextAdd,ladderSpacing,ladderTpPrice,ladderNetPct,ladderReserve,strongZones,zoneRejections,atrPct,ladderHoldDeadline} from '../scalp_ladder.mjs';
import {TestnetBudget} from '../testnet_budget.mjs';
import {scalpEventText} from '../scalp_telegram.mjs';
import {journalLine,scalpMargin,summarizeJournal} from '../scalp_journal.mjs';
import {scalpPositionCardHTML,liveReadinessHTML,testnetClosedHTML,liveScalpCloseHTML,scalpPartialSplitHTML} from '../public/live_control.js';
import {ladderStepText,reasonInfo} from '../public/scalp_reasons.js';

const I=300000,H=3600000,BUCKET=Math.floor(Date.parse('2026-11-16T03:00:00Z')/I),T0=BUCKET*I+5000;
function crash({lastOpen=(BUCKET-1)*I}={}){
 const rows=[];let p=100;const push=(o,h,l,c,v)=>rows.push([0,o,h,l,c,v]);
 for(let i=0;i<50;i++){const o=p,c=p+(i%2?.05:-.05);push(o,Math.max(o,c)+.1,Math.min(o,c)-.1,c,100);p=c}
 for(let i=0;i<4;i++){const o=p,c=p-6/4;push(o,o+.05,c-.1,c,100*10*(i===3?1:.5));p=c}
 push(p,p+.15,p-.8,p+.1,800);
 return rows.map((r,i)=>{const t=lastOpen-(rows.length-1-i)*I;return [t,...r.slice(1,6).map(String),t+I-1,String(r[5]*r[4])]});
}
const up4h=now=>Array.from({length:301},(_,i)=>{const t=now-(301-i)*4*H-1000,c=50+i*.1;return [t,String(c),String(c+.2),String(c-.2),String(c),'1000',t+4*H-1,'1']});
// Quiet 1H candles around 94: ATR about 0.4 % (the spacing is then the 1.5 % floor).
const hourly=now=>Array.from({length:40},(_,i)=>{const t=now-(40-i)*H-1000,c=94;return [t,String(c),String(c*1.002),String(c*.998),String(c),'1000',t+H-1,'1']});
const ENTRY=Number(crash().at(-1)[4]),PX=+(ENTRY+.02).toFixed(2);
const contract=(sym,o={})=>({symbol:sym,venueSymbol:sym.replace('USDT','-USDT'),tickSize:'0.01',quantityStep:'0.01',minQuantityBase:'0.01',minNotionalUSDT:2,tradable:true,...o});

/** One-way BingX TESTNET fake, one position per venue symbol. */
function venue({loseAddReply=false,fillAt=null}={}){
 const st=new Map(),orders=new Map(),calls=[];let id=1;
 const S=vs=>{if(!st.has(vs))st.set(vs,{amt:0,avg:0,mark:0});return st.get(vs)};
 const add=(p,extra={})=>{const o={orderId:String(id++),...p,status:'NEW',...extra};orders.set(o.orderId,o);return o};
 const reduce=(s,q)=>{s.amt=s.amt>0?+Math.max(0,s.amt-q).toFixed(8):+Math.min(0,s.amt+q).toFixed(8)};
 const client={mode:'TESTNET',
  positionMode:async()=>({dualSidePosition:false}),marginType:async()=>({marginType:'CROSSED'}),setMarginType:async()=>({}),
  leverage:async()=>({maxLongLeverage:20,maxShortLeverage:20}),setLeverage:async(s,side,l)=>({leverage:l}),
  positions:async vs=>[...st.entries()].filter(([k,v])=>v.amt!==0&&(!vs||k===vs)).map(([k,v])=>({symbol:k,positionSide:'BOTH',positionAmt:String(v.amt),avgPrice:String(v.avg),markPrice:String(v.mark||v.avg),unrealizedProfit:String(((v.mark||v.avg)-v.avg)*v.amt)})),
  openOrders:async()=>({orders:[...orders.values()].filter(o=>o.status==='NEW')}),
  getOrder:async(s,{orderId,clientOrderId})=>({order:[...orders.values()].find(o=>orderId?o.orderId===orderId:o.clientOrderId===clientOrderId)??null}),
  cancelOrder:async(s,oid)=>{const o=orders.get(oid);if(o&&o.status==='NEW')o.status='CANCELED';return {}},
  placeOrder:async(p,{beforeSend}={})=>{
   const reason=beforeSend?.();if(reason)throw Object.assign(Error(reason),{code:'ENTRY_NOT_SENT',reason});
   calls.push(p);const s=S(p.symbol),q=Number(p.quantity),sign=p.side==='SELL'?-1:1;
   if(p.type==='MARKET'){
    const px=(!p.reduceOnly&&fillAt?.(s.mark||PX,p))||s.mark||PX;
    if(p.reduceOnly)reduce(s,q);
    else{s.avg=(s.avg*Math.abs(s.amt)+px*q)/(Math.abs(s.amt)+q);s.amt=+(s.amt+sign*q).toFixed(8)}
    const o=add(p,{status:'FILLED',executedQty:String(q),avgPrice:String(px)});
    if(!p.reduceOnly&&loseAddReply&&/L\d+n/.test(p.clientOrderId||''))throw Object.assign(Error('response lost'),{code:'NETWORK_UNREACHABLE'});
    return {order:o};
   }
   if(p.type==='LIMIT'&&p.timeInForce==='IOC'&&p.reduceOnly){
    const can=p.side==='SELL'?s.mark>=Number(p.price):s.mark<=Number(p.price);
    if(!can)return {order:add(p,{status:'EXPIRED',executedQty:'0'})};
    reduce(s,q);return {order:add(p,{status:'FILLED',executedQty:String(q),avgPrice:String(p.price)})};
   }
   return {order:add(p)};
  }};
 return {client,calls,st:S,orders};
}
const rise=o=>crash(o).map(r=>[r[0],String(200-r[1]),String(200-r[3]),String(200-r[2]),String(200-r[4]),r[5],r[6],r[7]]);
const down4h=now=>up4h(now).map(r=>{const c=200-(Number(r[4])-50);return [r[0],String(c),String(c+.2),String(c-.2),String(c),'1000',r[6],'1']});
const PX_S=+(Number(rise().at(-1)[4])-.02).toFixed(2);
function make(v,{clock={t:T0},symbols=['SOLUSDT'],funds={equity:10000,available:9000},budget=null,dir=null,config={},contracts=null,rows=crash,trend=up4h,px=PX}={}){
 const cmap=new Map(symbols.map(s=>[s,contracts?.[s]??contract(s)]));
 const b=Math.floor(clock.t/I);
 return new ScalpExecutor({config:{...scalpExecConfig({}),minScore:0,makerEntry:false,makerExit:false,ladderPartialTrail:false,dailyLossPct:20,...config},client:v.client,
  contracts:async()=>cmap,tickers:async()=>symbols.map(s=>({symbol:s.replace('USDT','-USDT'),quoteVolume:'90000000'})),
  candles:async(s,iv)=>iv==='5m'?[...rows(),[b*I,'100','100','100','100','1',b*I+I-1,'1']]:iv==='1h'?hourly(clock.t):trend(clock.t),
  zoneCandles:async()=>[],priceOf:async()=>px,markOf:async()=>px,balance:async()=>funds,gate:()=>({ok:true}),isBusy:()=>false,directory:dir,now:()=>clock.t,budget});
}
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'scalp-ladder-'));
const adds=v=>v.calls.filter(c=>c.type==='MARKET'&&!c.reduceOnly&&/L\d+n\d+$/.test(c.clientOrderId||''));
const setMark=(v,sym,price)=>{v.st(sym.replace('USDT','-USDT')).mark=price};
const below=x=>+(Math.floor(x*100)/100-.01).toFixed(2);
async function opened({config={},...opt}={}){
 const v=venue(opt.venue),clock=opt.clock||{t:T0},ex=make(v,{clock,...opt,config});ex.arm();await ex.scan();
 return {v,clock,ex,p:ex.store.open[0]};
}

test('ladder sizing: unit = cap / 12 (1·2·3·6), multipliers never break the cap, the min-order shrink from the end, and the refusal',()=>{
 const base={symbolCapUSD:1000,leverage:10,price:100,quantityStep:'0.01',minQty:0.01,minNotional:2};
 const a=planLadder(base);
 assert.equal(a.ok,true);assert.deepEqual(a.units,[1,2,3,6]);assert.ok(Math.abs(a.unitMarginUSD-1000/12)<1e-4);assert.ok(Math.abs(a.firstMarginUSD-1000/12)<1e-4);assert.equal(a.totalMarginUSD,1000);assert.equal(a.qty0,8.33);
 const big=planLadder({...base,sizeMult:1.4});assert.equal(big.capped,true);assert.ok(big.totalMarginUSD<=1000+1e-9);
 const half=planLadder({...base,sizeMult:.5});assert.ok(Math.abs(half.unitMarginUSD-500/12)<1e-4);assert.equal(half.totalMarginUSD,500);
 const room=planLadder({...base,roomUSD:320});assert.ok(room.totalMarginUSD<=320+1e-9);assert.deepEqual(room.units,[1,2,3,6]);
 // First step (1 unit) below the venue minimum (4 coins at 100 / 10 = $40 margin, +10 % headroom = $44 -> unit $44): raised & shortened.
 const short=planLadder({...base,symbolCapUSD:300,minQty:4});
 assert.equal(short.raised,true);assert.equal(short.unitMarginUSD,44);assert.equal(short.firstMarginUSD,44);assert.deepEqual(short.units,[1,2,3]);assert.ok(short.totalMarginUSD<=300);assert.equal(short.qty0,4.4);
 assert.deepEqual(planLadder({...base,symbolCapUSD:300,minQty:20}),{ok:false,reason:'LADDER_BELOW_MINIMUM',minUnitMarginUSD:220,capUSD:300});
 assert.equal(planLadder({...base,roomUSD:0}).reason,'MARGIN_CAP');
 // The cap is never exceeded, whatever the multiplier, minimum and room.
 for(const cap of [50,300,1000])for(const mult of [.3,.75,1,1.4,3])for(const minQty of [.01,.5,2,6])for(const roomUSD of [Infinity,cap/3]){
  const r=planLadder({...base,symbolCapUSD:cap,sizeMult:mult,minQty,roomUSD});
  if(!r.ok)continue;
  assert.ok(r.totalMarginUSD<=Math.min(cap,roomUSD)+1e-6,JSON.stringify({cap,mult,minQty,roomUSD}));
  assert.ok(r.qty0*100/10<=r.units[0]*r.unitMarginUSD+1e-9);assert.ok(r.units.length>=2);
 }
});

test('strong zone x2 takes the same units off the last steps (total kept); the last step cannot grow',()=>{
 const L=[2,2,4,8];
 assert.deepEqual(ladderZoneBoost(L,1),{units:[2,4,4,6],boost:2});
 assert.deepEqual(ladderZoneBoost(L,2),{units:[2,2,8,4],boost:4});
 assert.deepEqual(ladderZoneBoost(L,3),{units:L,boost:0});
 assert.deepEqual(ladderZoneBoost([2,2,4,2],2),{units:[2,2,6],boost:2});
 for(let i=0;i<4;i++)assert.equal(ladderZoneBoost(L,i).units.reduce((s,x)=>s+x,0),16);
});

test('add level: spacing from the last fill, a strong zone in between (not too close), or the spacing level inside a zone',()=>{
 const z=(low,high,why=['TOP_VOLUME_NODE'])=>({low,high,tf:'4h',why});
 assert.deepEqual(ladderNextAdd({direction:'LONG',lastFill:100,spacingPct:2,zones:[]}),{level:98,spacingLevel:98,zone:null});
 const between=ladderNextAdd({direction:'LONG',lastFill:100,spacingPct:2,zones:[z(98.2,98.6),z(97,97.5)]});
 assert.equal(between.level,98.6);assert.equal(between.zone.at,'BETWEEN');
 // Closer than half the spacing: not used.
 assert.equal(ladderNextAdd({direction:'LONG',lastFill:100,spacingPct:2,zones:[z(99.2,99.5)]}).zone,null);
 const at=ladderNextAdd({direction:'LONG',lastFill:100,spacingPct:2,zones:[z(97.5,98.1)]});
 assert.equal(at.level,98.1);assert.equal(at.zone.at,'BETWEEN');
 const inside=ladderNextAdd({direction:'LONG',lastFill:100,spacingPct:2,zones:[z(97,99.3)]});
 assert.equal(inside.level,98);assert.equal(inside.zone.at,'AT_SPACING');
 const s=ladderNextAdd({direction:'SHORT',lastFill:100,spacingPct:2,zones:[z(101.2,101.5)]});
 assert.equal(s.spacingLevel,102);assert.equal(s.level,101.2);
 // Spacing: max(3.0 %, 1.1x ATR), capped under the final line at the leverage.
 assert.equal(ladderSpacing({atrPct:.4,leverage:10}).spacingPct,3);
 assert.equal(ladderSpacing({atrPct:3.0,leverage:10}).spacingPct,3.3);
 assert.deepEqual([ladderSpacing({atrPct:8,leverage:10}).spacingPct,ladderSpacing({atrPct:8,leverage:10}).capped],[3.375,true]);
 assert.equal(atrPct(hourly(T0),{now:T0}).toFixed(2),'0.40');
});

test('strong zones: 4H/1D overlap, the top volume node, and 3 rejections (4H candles touching and closing back)',()=>{
 const z4=[{low:95,high:96,rank:2,sharePct:3},{low:90,high:91,rank:1,sharePct:6},{low:80,high:81,rank:3}],z1=[{low:96.2,high:97,rank:2}];
 const bar=(l,c)=>[0,String(c),String(c+1),String(l),String(c),'1',1,'1'];
 const rows=[bar(85,90),bar(80.5,82),bar(83,84),bar(80.9,82),bar(80.6,81.5),bar(84,85),bar(80.2,83)];
 assert.equal(zoneRejections(rows,z4[2],'LONG'),3);
 const out=strongZones({zones4h:z4,zones1d:z1,rows4h:rows,direction:'LONG'});
 const why=low=>out.find(x=>x.low===low&&x.tf==='4h')?.why;
 assert.deepEqual(why(95),['OVERLAP_4H_1D']);assert.deepEqual(why(90),['TOP_VOLUME_NODE']);assert.deepEqual(why(80),['REJECTIONS_3']);
 assert.deepEqual(out.find(x=>x.tf==='1d').why,['OVERLAP_4H_1D']);
 assert.equal(strongZones({zones4h:[{low:70,high:71,rank:4}],zones1d:[]}).length,0);
 for(const c of ['OVERLAP_4H_1D','TOP_VOLUME_NODE','REJECTIONS_3'])assert.ok(reasonInfo(c),c);
});

test('take profit on the average is net positive after fees, both sides',()=>{
 for(const direction of ['LONG','SHORT']){
  const tp=ladderTpPrice({direction,avg:100,takerRate:.0006,tpNetPct:.6,tickSize:'0.01'});
  assert.ok(direction==='LONG'?tp>100.7:tp<99.3,`${direction} ${tp}`);
  assert.ok(ladderNetPct({direction,avg:100,exit:tp,takerRate:.0006})>=.6);
 }
 const r=ladderReserve({totalMarginUSD:1000,leverage:10,finalLineRoePct:75,takerRate:.0006,reservePct:.0004});
 assert.equal(r.marginUSD,1000);assert.equal(r.riskUSD,766);
});

test('management: TRADER_LADDER by default on the testnet and (since 2026-12-01) on the real account; CURRENT on request or with the automatic stop',()=>{
 assert.equal(scalpManagementOf({}),'TRADER_LADDER');assert.equal(scalpManagementOf({SCALP_MANAGEMENT:'current'}),'CURRENT');
 assert.equal(scalpExecConfig({}).management,'TRADER_LADDER');
 const off=scalpExecConfig({SCALP_EXEC_MODE:'LIVE'});assert.equal(off.mode,'OFF');assert.equal(off.refused,'LIVE_REFUSED');
 assert.throws(()=>new ScalpExecutor({config:{...scalpExecConfig({}),mode:'LIVE'},client:{mode:'LIVE'}}),/SCALP_TESTNET_ONLY/);
 // Real account (user 2026-12-01 "(나) 매매 방식까지 테스트넷과 똑같이"; before it: always CURRENT): its own switch only,
 // the testnet SCALP_MANAGEMENT never steers it.
 const live=scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_MANAGEMENT:'CURRENT'});
 assert.equal(live.management,'TRADER_LADDER');
 const lx=new ScalpExecutor({config:live,client:{mode:'LIVE'}});
 assert.equal(lx.status().settings.management,'TRADER_LADDER');assert.equal(lx.managementScope().active,true);
 const back=scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_LIVE_MANAGEMENT:'CURRENT'});
 assert.equal(new ScalpExecutor({config:back,client:{mode:'LIVE'}}).status().settings.management,'CURRENT');
 // The automatic stop keeps CURRENT on the real account too.
 assert.equal(new ScalpExecutor({config:{...live,stopLossEnabled:true},client:{mode:'LIVE'}}).status().settings.management,'CURRENT');
 // A hand-built LIVE config (not from scalpLiveExecConfig: no liveLadder) never ladders.
 const ex=new ScalpExecutor({config:{...live,liveLadder:undefined,management:'TRADER_LADDER',stopLossEnabled:false},client:{mode:'LIVE'}});
 assert.equal(ex.status().settings.management,'CURRENT');assert.equal(ex.managementScope().active,false);
 // The real account's OFF mode (no double opt-in) cannot run at all.
 assert.throws(()=>new ScalpExecutor({config:scalpLiveExecConfig({}),client:{mode:'LIVE'}}),/SCALP_TESTNET_ONLY/);
 assert.equal(new ScalpExecutor({config:{...scalpExecConfig({}),stopLossEnabled:true},client:{mode:'TESTNET'}}).status().settings.management,'CURRENT');
 const tn=new ScalpExecutor({config:scalpExecConfig({}),client:{mode:'TESTNET'},now:()=>T0});
 assert.equal(tn.status().settings.management,'TRADER_LADDER');assert.equal(tn.managementScope().since,T0);
});

test('entry: same gates, first ladder step (1/12 units = ~$83.33), 50% capShare reserves $1,000; the card shows the next add',async()=>{
 const {v,ex,p}=await opened();
 assert.equal(p.management,'TRADER_LADDER');assert.equal(p.scaleIn,undefined);
 assert.deepEqual(p.ladder.units,[1,2,3,6]);assert.ok(Math.abs(p.ladder.unitMarginUSD-1000/12)<1e-4);assert.equal(p.ladder.filled,1);
 assert.equal(p.ladder.spacingPct,3);assert.equal(p.leverage,10);
 assert.ok(Math.abs(p.size*p.avg/10-1000/12)<.3);
 assert.equal(p.ladder.reserveMarginUSD,1000);assert.equal(p.ladder.reserveRiskUSD,766);assert.equal(p.riskUSD,766);
 // No take-profit / stop orders on the venue: the ladder exits itself.
 assert.equal(v.calls.filter(c=>c.reduceOnly||c.type==='STOP_MARKET').length,0);
 const src=ex.budgetSource();assert.equal(src.usedMargin(),1000);assert.equal(src.openRisk(),766);
 const s=ex.status(),pos=s.positions[0];
 assert.equal(pos.ladderView.step,1);assert.equal(pos.ladderView.of,4);
 assert.ok(Math.abs(pos.ladderView.nextAdd.price-p.avg*.97)<1e-6);
 const card=scalpPositionCardHTML({...pos,kind:'MOVE_REVERSAL',scalpScore:{score:87,grade:'A+'}});
 assert.match(card,/paper-long">롱/);assert.match(card,/tn-scalp-score grade-a-plus"[^>]*>87점 A\+급/);
 assert.match(scalpPositionCardHTML({...pos,direction:'SHORT'}),/paper-short">숏/);
 assert.match(card,/다음 추매<b>[\d.]+<\/b>/);assert.match(card,/익절/);
 assert.doesNotMatch(card,/자동 손절|마지막 선|예약 위험|보유\s*중|<span>보유<|급변|카피식 추매|1\/4 단계/);
 const opened_=ex.store.events.find(e=>e.type==='OPENED');
 const text=scalpEventText(opened_);
 assert.match(text,/카피식 추매/);assert.match(text,/1\/4 단계 · 평단/);assert.match(text,/마지막 선 −75% ROE/);assert.match(text,/최대 16시간/);
 assert.equal(s.settings.management,'TRADER_LADDER');assert.equal(s.settings.ladderTpNetPct,.8);assert.equal(s.settings.ladderMaxHoldMin,960);assert.equal(s.settings.ladderCapShare,.5);
});

test('adds: at 3.0% spacing from the LAST fill, one per step, unique client ids; no 240-min cut, no -40 % defensive add',async()=>{
 const {v,clock,ex,p}=await opened();
 const first=p.avg;
 // 2.5 % down: not yet (floor raised to 3.0 %). 300 minutes in a loss: no time cut (CURRENT would close at 240), no defensive add.
 setMark(v,'SOLUSDT',first*.975);clock.t+=300*60000;await ex.reconcile();
 assert.equal(adds(v).length,0);assert.equal(ex.store.open.length,1);
 setMark(v,'SOLUSDT',below(first*.97));clock.t+=10000;await ex.reconcile();
 assert.equal(adds(v).length,1);assert.equal(p.ladder.filled,2);assert.equal(p.ladder.fills[1].units,2);assert.equal(p.ladder.fills[1].zone,null);
 const view=ex.status().positions[0];
 assert.equal(view.details.averageEntryPrice,p.avg);
 assert.notEqual(view.details.averageEntryPrice,first);
 const card=scalpPositionCardHTML(view);
 assert.ok(card.includes(`평균 진입가<b>${p.avg.toFixed(2)}</b>`));
 assert.ok(card.includes(`첫 진입가<b>${first.toFixed(2)}</b>`));
 assert.ok(Math.abs(p.ladder.lastFill-first*.97)<.03);
 // Next level from the last fill (not the first entry): 3.0 % under the add.
 const lvl=p.ladder.lastFill*.97;
 setMark(v,'SOLUSDT',+(lvl+.05).toFixed(2));clock.t+=10000;await ex.reconcile();assert.equal(adds(v).length,1);
 setMark(v,'SOLUSDT',+(lvl-.01).toFixed(2));clock.t+=10000;await ex.reconcile();
 assert.equal(adds(v).length,2);assert.equal(p.ladder.fills[2].units,3);
 assert.ok(Math.abs(p.ladder.fills[2].qty*p.ladder.fills[2].price/10-3000/12)<2);
 const ids=adds(v).map(c=>c.clientOrderId);assert.equal(new Set(ids).size,ids.length);assert.match(ids[0],/L2n1$/);assert.match(ids[1],/L3n2$/);
 // Same price again: no second order for the same step.
 clock.t+=10000;await ex.reconcile();assert.equal(adds(v).length,2);
 const ev=ex.store.events.filter(e=>e.type==='LADDER_ADD');assert.equal(ev.length,2);
 assert.match(scalpEventText(ev[1]),/카피식 추매 3\/4단계/);assert.match(scalpEventText(ev[1]),/3\/4 단계 · 평단 [\d.]+ · 다음 추매/);
 assert.ok(!ex.store.events.some(e=>['MAX_HOLD_EXIT','SCALE_IN_FILLED'].includes(e.type)));
});

test('a strong zone between the last fill and the spacing level: the add comes there, doubled, the last step reduced',async()=>{
 const {v,clock,ex,p}=await opened();
 const f=p.avg,zone={low:+(f*.978).toFixed(2),high:+(f*.982).toFixed(2),tf:'4h',why:['OVERLAP_4H_1D','TOP_VOLUME_NODE'],rank:1};
 p.ladder.zones={bucket:Math.floor(clock.t/(4*H)),at:clock.t,list:[zone]};
 setMark(v,'SOLUSDT',zone.high);clock.t+=10000;await ex.reconcile();
 assert.equal(adds(v).length,1);
 assert.deepEqual(p.ladder.units,[1,4,3,4]);assert.equal(p.ladder.fills[1].units,4);assert.equal(p.ladder.fills[1].boost,2);
 assert.deepEqual(p.ladder.fills[1].zone.why,['OVERLAP_4H_1D','TOP_VOLUME_NODE']);
 assert.ok(Math.abs(p.ladder.fills[1].qty*p.ladder.fills[1].price/10-4000/12)<2);
 const e=ex.store.events.find(x=>x.type==='LADDER_ADD');assert.match(scalpEventText(e),/강한 매물대 2배 \(4H·1D 매물대 겹침·최대 거래량 매물대\)/);
});

test('take profit: the whole position at the average + 0.8 % net of fees, booked net positive',async()=>{
 const {v,clock,ex,p}=await opened();
 setMark(v,'SOLUSDT',below(p.avg*.97));clock.t+=10000;await ex.reconcile();assert.equal(p.ladder.filled,2);
 const tp=ladderTpPrice({direction:'LONG',avg:p.avg,takerRate:.0006,tpNetPct:.8,reservePct:p.ladder.reservePct,tickSize:'0.01'});
 setMark(v,'SOLUSDT',+(tp-.02).toFixed(2));clock.t+=10000;await ex.reconcile();assert.equal(ex.store.open.length,1);
 setMark(v,'SOLUSDT',tp);clock.t+=10000;await ex.reconcile();
 const exit=v.calls.find(c=>c.type==='LIMIT'&&c.timeInForce==='IOC');
 assert.equal(exit.price,String(tp));assert.equal(exit.reduceOnly,'true');assert.equal(Number(exit.quantity),p.size);
 assert.equal(ex.store.open.length,0);const x=ex.store.closed[0];
 assert.equal(x.closeReason,'LADDER_TAKE_PROFIT');assert.ok(x.netUSD>0);
 const notional=x.avg*x.filled;assert.ok(x.netUSD/notional*100>=.75,`${x.netUSD/notional*100}`);
 assert.match(scalpEventText(ex.store.events.find(e=>e.type==='CLOSED')),/평단 익절.*\n.*카피식 추매 2\/4단계/);
 const line=journalLine(x);assert.equal(line.management,'TRADER_LADDER');assert.equal(line.ladder.filled,2);
 const m=scalpMargin(x);assert.ok(Math.abs(m.initialUSD-1000/12)<.4);assert.ok(Math.abs(m.addedUSD-2000/12)<1.5);
 const st=ex.stats();assert.equal(st.byManagement.TRADER_LADDER.trades,1);assert.equal(st.byManagement.CURRENT.trades,0);
 assert.equal(summarizeJournal([line]).byManagement.TRADER_LADDER.trades,1);
});

test('max hold: closed after 16 hours whatever the result',async()=>{
 const {v,clock,ex,p}=await opened();
 setMark(v,'SOLUSDT',+(p.avg*1.001).toFixed(2));clock.t+=(16*60-1)*60000;await ex.reconcile();assert.equal(ex.store.open.length,1);
 clock.t+=2*60000;await ex.reconcile();
 assert.equal(ex.store.open.length,0);assert.equal(ex.store.closed[0].closeReason,'LADDER_MAX_HOLD');
 assert.ok(reasonInfo('LADDER_MAX_HOLD',ex.status().settings).desc.includes('16시간'));
});

test('final line: after the 4th step -60 % ROE closes as LADDER_FINAL_LINE; before it the -75 % emergency line still protects',async()=>{
 {const {v,clock,ex,p}=await opened();
  // Ladder not full: the existing -75% emergency line (no position ever runs unprotected).
  setMark(v,'SOLUSDT',+(p.avg*(1-.076)).toFixed(2));p.ladder.retryAfterAt=clock.t+H;clock.t+=10000;await ex.reconcile();
  assert.equal(ex.store.closed[0].closeReason,'EMERGENCY_ROE_STOP');}
 const {v,clock,ex,p}=await opened();
 for(let i=0;i<3;i++){setMark(v,'SOLUSDT',+(p.ladder.lastFill*.97-.01).toFixed(2));clock.t+=10000;await ex.reconcile()}
 assert.equal(p.ladder.filled,4);assert.equal(p.ladder.state,'COMPLETE');assert.equal(adds(v).length,3);
 const used=p.ladder.fills.reduce((t,f)=>t+f.qty*f.price/10,0);assert.ok(used<=p.ladder.capUSD+1e-6,`${used}`);
 assert.doesNotMatch(scalpPositionCardHTML(ex.status().positions[0]),/다음 추매|마지막 선|4\/4 단계/);
 setMark(v,'SOLUSDT',+(p.avg*(1-.055)).toFixed(2));clock.t+=10000;await ex.reconcile();assert.equal(ex.store.open.length,1);assert.equal(adds(v).length,3);
 setMark(v,'SOLUSDT',+(p.avg*(1-.0601)).toFixed(2));clock.t+=10000;await ex.reconcile();
 assert.equal(ex.store.open.length,0);const x=ex.store.closed[0];
 assert.equal(x.closeReason,'LADDER_FINAL_LINE');assert.ok(x.closeMeta.roePct<=-60);assert.equal(x.closeMeta.step,4);
});

test('final line definition shared with the daily replay (finalLine60 / 50): -line % ROE on the ledger average x leverage, i.e. -line % of the whole position margin',async()=>{
 // The executor has one value for the line (SCALP_EMERGENCY_STOP_ROE_PCT); here it is set to 60 / 50 only to check where
 // the full-step line fires: daily_backtest simulateLadderReplay closes a full ladder at average x (1 - line / 100 / leverage).
 for(const line of [60,50]){
  const {v,clock,ex,p}=await opened({config:{emergencyStopRoePct:line}});
  assert.equal(p.ladder.finalLineRoePct,line);
  for(let i=0;i<3;i++){setMark(v,'SOLUSDT',below(p.ladder.lastFill*(1-p.ladder.spacingPct/100)));clock.t+=10000;await ex.reconcile()}
  assert.equal(p.ladder.filled,4,`${line}: all four steps`);assert.equal(ex.store.open.length,1);
  const lev=Number(p.leverage),qty=p.ladder.fills.reduce((t,f)=>t+f.qty,0),notional=p.ladder.fills.reduce((t,f)=>t+f.qty*f.price,0);
  const avg=notional/qty,margin=notional/lev;
  assert.ok(Math.abs(p.avg-avg)/avg<1e-9,`ledger average ${p.avg} = fill-weighted ${avg}`);
  const linePx=avg*(1-line/100/lev); // the replay's full-step line for a LONG
  setMark(v,'SOLUSDT',+(Math.ceil(linePx*1.001*100)/100).toFixed(2));clock.t+=10000;await ex.reconcile();
  assert.equal(ex.store.open.length,1,`${line}: just above the line stays open`);
  const mark=+(Math.floor(linePx*100)/100).toFixed(2);
  setMark(v,'SOLUSDT',mark);clock.t+=10000;await ex.reconcile();
  assert.equal(ex.store.open.length,0,`${line}: at the line it closes`);
  const x=ex.store.closed[0];
  assert.equal(x.closeReason,'LADDER_FINAL_LINE');assert.equal(x.closeMeta.limitPct,line);assert.equal(x.closeMeta.step,4);
  // The executor's ROE at the mark = the loss at that mark over the whole margin (fees aside): the replay's definition.
  const roe=(mark-avg)/avg*lev*100,lossShare=(mark-avg)*qty/margin*100;
  assert.ok(Math.abs(roe-lossShare)<1e-9);
  assert.ok(Math.abs(x.closeMeta.roePct-+roe.toFixed(1))<1e-9&&roe<=-line&&roe>-line-0.2,`${x.closeMeta.roePct} vs ${roe}`);
 }
});

test('budget: every open ladder holds its whole margin and worst-case risk, so concurrent first entries cannot over-commit',async()=>{
 // Daily loss 15 % of 10,000 = 1,500; one 4-step ladder reserves 766 (1,000 margin at -75 % + fees): only one fits.
 {const v=venue(),clock={t:T0},budget=new TestnetBudget({dailyLossPct:15,marginCapPct:100,now:()=>clock.t});
  const ex=make(v,{clock,symbols:['SOLUSDT','XRPUSDT','ADAUSDT'],budget});budget.register('scalp',ex.budgetSource());
  ex.arm();await ex.scan();
  assert.equal(ex.store.open.length,1);assert.ok(ex.store.skips.some(s=>s.reason==='OPEN_RISK_LIMIT'));
  const snap=budget.snapshot(10000);assert.equal(snap.marginUSD,1000);assert.equal(snap.openRiskUSD,766);}
 // Margin cap 30 % = 3,000: three ladders (3 x 1,000 reserved) and no fourth, although their first steps use ~428.
 const v=venue(),clock={t:T0},budget=new TestnetBudget({dailyLossPct:100,marginCapPct:30,now:()=>clock.t});
 const ex=make(v,{clock,symbols:['SOLUSDT','XRPUSDT','ADAUSDT','DOTUSDT'],budget});budget.register('scalp',ex.budgetSource());
 ex.arm();await ex.scan();
 assert.equal(ex.store.open.length,3);
 assert.ok(ex.store.skips.some(s=>['MARGIN_CAP','TESTNET_MARGIN_CAP'].includes(s.reason)),JSON.stringify(ex.store.skips.map(s=>s.reason)));
 const firstUnits=ex.store.open.reduce((t,p)=>t+p.size*p.avg/p.leverage,0);assert.ok(firstUnits<450);
 assert.equal(budget.snapshot(10000).marginUSD,3000);
 // Worst case: every step filled to the final line still fits the shared margin.
 for(const p of ex.store.open)assert.ok(p.ladder.reserveMarginUSD<=1000+1e-9);
});

test('restart: an add whose answer was lost is settled from the position once, never sent twice',async()=>{
 const dir=tmp(),v=venue({loseAddReply:true}),clock={t:T0};
 const ex=make(v,{clock,dir});ex.arm();await ex.scan();
 const p=ex.store.open[0];
 setMark(v,'SOLUSDT',below(p.avg*.97));clock.t+=10000;await ex.reconcile();
 assert.equal(adds(v).length,1);assert.ok(ex.store.open[0].ladder.pending,'kept pending: the answer was lost');
 assert.equal(ex.status().blocked,'UNRESOLVED_ORDER_STATE');
 // Restart (same files), price still at the level: settled from the position, no second order.
 const again=make(v,{clock,dir});
 clock.t+=10000;await again.reconcile();clock.t+=10000;await again.reconcile();
 const q=again.store.open[0];
 assert.equal(adds(v).length,1);assert.equal(q.ladder.filled,2);assert.equal(q.ladder.pending,undefined);
 assert.ok(Math.abs(q.ladder.fills[1].price-p.avg*.97)<.03);assert.equal(again.managementScope().since,T0);
 fs.rmSync(dir,{recursive:true,force:true});
});

test('glossary and texts: the ladder line, the new exit reasons',()=>{
 assert.equal(ladderStepText({step:3,of:4,avg:98,nextAdd:{price:95.5,zone:null}}),'3/4 단계 · 평단 98 · 다음 추매 95.5');
 const S=new ScalpExecutor({config:scalpExecConfig({})}).status().settings;
 for(const c of ['LADDER_TAKE_PROFIT','LADDER_MAX_HOLD','LADDER_FINAL_LINE','LADDER_BELOW_MINIMUM','LADDER_FINAL_LINE_OFF','EU_SESSION_AGAINST_TREND','EU_SESSION_SHORT_MIN_SCORE'])assert.ok(reasonInfo(c,S)?.label,c);
 assert.match(reasonInfo('LADDER_TAKE_PROFIT',S).desc,/\+0\.8%/);assert.match(reasonInfo('LADDER_FINAL_LINE',S).desc,/4단계.*−60% ROE/);
 assert.deepEqual([...TRADER_LADDER.steps],[1,2,3,6]);assert.equal(SCALP_MANAGEMENTS.LADDER,'TRADER_LADDER');
});

test('SHORT: adds above the last fill, take profit below the average, all net of fees',async()=>{
 const v=venue(),clock={t:T0};setMark(v,'SOLUSDT',PX_S);
 const ex=make(v,{clock,rows:rise,trend:down4h,px:PX_S});ex.arm();await ex.scan();
 const p=ex.store.open[0];assert.equal(p.direction,'SHORT');assert.equal(p.management,'TRADER_LADDER');
 setMark(v,'SOLUSDT',+(Math.ceil(p.avg*1.03*100)/100+.01).toFixed(2));clock.t+=10000;await ex.reconcile();
 assert.equal(adds(v).length,1);assert.equal(adds(v)[0].side,'SELL');assert.ok(p.ladder.lastFill>p.ladder.fills[0].price);
 const tp=ladderTpPrice({direction:'SHORT',avg:p.avg,takerRate:.0006,tpNetPct:.8,reservePct:p.ladder.reservePct,tickSize:'0.01'});
 assert.ok(tp<p.avg*.991);
 setMark(v,'SOLUSDT',tp);clock.t+=10000;await ex.reconcile();
 const exit=v.calls.find(c=>c.type==='LIMIT'&&c.timeInForce==='IOC');assert.equal(exit.side,'BUY');assert.equal(exit.price,String(tp));
 assert.equal(ex.store.closed[0].closeReason,'LADDER_TAKE_PROFIT');assert.ok(ex.store.closed[0].netUSD>0);
});

test('restart before the add was sent: the step waits 2 minutes, then is tried again with a new client id (one fill)',async()=>{
 const dir=tmp(),v=venue(),clock={t:T0};
 const ex=make(v,{clock,dir});ex.arm();await ex.scan();
 const p=ex.store.open[0],lvl=below(p.avg*.97);
 // The process stopped after saving the pending add and before sending it.
 p.ladder.attempt=1;p.ladder.pending={step:2,index:1,units:1,plannedUnits:[...p.ladder.units],boost:0,zone:null,level:lvl,clientOrderId:p.id+'L2n1',attemptedAt:clock.t,preSize:p.size,preAvg:p.avg,requestedQty:p.size};
 ex.reconcile&&fs.writeFileSync(path.join(dir,'scalp-store.json'),JSON.stringify({version:1,strategy:'SCALP_REVERSAL',...ex.store}));
 const again=make(v,{clock,dir});again.arm();setMark(v,'SOLUSDT',lvl);
 clock.t+=30000;await again.reconcile();assert.ok(again.store.open[0].ladder.pending);assert.equal(adds(v).length,0);
 clock.t+=120000;await again.reconcile();assert.equal(again.store.open[0].ladder.pending,undefined);assert.equal(again.store.open[0].ladder.lastReason,'NOT_FILLED');
 clock.t+=20000;await again.reconcile();
 assert.equal(adds(v).length,1);assert.match(adds(v)[0].clientOrderId,/L2n2$/);assert.equal(again.store.open[0].ladder.filled,2);
 fs.rmSync(dir,{recursive:true,force:true});
});

test('position cards use the same responsive grid with only the metrics for their management',()=>{
 const css=fs.readFileSync(new URL('../public/styles.css',import.meta.url),'utf8');
 assert.match(css,/\.live-values\{display:grid;grid-template-columns:repeat\(6,minmax\(0,1fr\)\)/);
 assert.match(css,/@media\(max-width:1100px\)\{\.live-values\{grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/);
 assert.match(css,/@media\(max-width:690px\)\{\.live-values\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
 assert.doesNotMatch(css,/\.live-values\{display:flex;flex-wrap:wrap/);
 const cur=scalpPositionCardHTML({symbol:'BLURUSDT',direction:'SHORT',status:'OPEN',stopLossEnabled:false,avg:0.008336,mark:0.008672,size:87462,targets:[0.008288,0.008248,0.008209],parts:[.4,.35,.25],riskUSD:9.23,leverage:10,openedAt:T0});
 const lad=scalpPositionCardHTML({symbol:'PROMUSDT',direction:'SHORT',status:'OPEN',management:'TRADER_LADDER',avg:4.608,mark:4.66,size:40.636,riskUSD:229.8,leverage:10,openedAt:T0,ladderView:{step:2,of:4,tpPrice:4.573,tpNetPct:.6,finalLineRoePct:75,reserveMarginUSD:300,maxHoldMin:1440,avg:4.608,nextAdd:{price:4.75241}}});
 const cells=html=>(html.match(/<div class="paper-trade-values live-values">([\s\S]*?)<\/div>/)?.[1]||'').match(/<span(?:\s[^>]*)?>/g)||[];
 assert.equal(cells(cur).length,11);
 assert.equal(cells(lad).length,10);
 assert.ok(cur.indexOf('자동 손절')<cur.indexOf('목표'));
 assert.match(lad,/익절<b>4\.573<\/b>[\s\S]*다음 추매<b>4\.75241<\/b>/);
});

test('P1-1/P1-2: STOPPED ladder releases unspent tail budget, journalLine uses ladder reserveRiskUSD, and TP retry allows 1-tick profitable buffer',async()=>{
 const {v,clock,ex,p}=await opened();
 const fullMargin=ex.budgetSource().usedMargin(),fullRisk=ex.budgetSource().openRisk();
 assert.equal(fullMargin,1000);
 assert.equal(fullRisk,766);
 // Once ladder stops adding, only actual open margin + its final-line risk stay reserved.
 p.ladder.state='STOPPED';
 assert.ok(ex.budgetSource().usedMargin()<200,'stopped ladder releases unspent tail margin');
 assert.ok(ex.budgetSource().openRisk()<200,'stopped ladder releases unspent tail risk');

 // journalLine uses ladder reserveRiskUSD rather than phantom 0.25 ATR stop
 const line=journalLine({...p,initialStop:p.avg*0.999,closedAt:clock.t+60000,closeReason:'LADDER_TAKE_PROFIT',netUSD:7.66});
 assert.equal(line.pnl.riskUSDActual,766);
 assert.equal(line.pnl.r,0.01);

 // TP retry (n>=2) applies 1-tick profitable buffer when 1st IOC expires
 const {v:v2,clock:c2,ex:ex2,p:p2}=await opened();
 const origPlace=v2.client.placeOrder;
 let iocCalls=[];
 v2.client.placeOrder=async(ord,opt)=>{
  if(ord.type==='LIMIT'&&ord.timeInForce==='IOC'){
   iocCalls.push(Number(ord.price));
   if(iocCalls.length===1)return {order:{orderId:'ioc1',status:'EXPIRED',executedQty:'0'}};
  }
  return origPlace(ord,opt);
 };
 const tp=p2.ladder.tpPrice||+(p2.avg*1.011).toFixed(2);
 setMark(v2,'SOLUSDT',tp);
 c2.t+=5000;await ex2.reconcile();
 c2.t+=5000;await ex2.reconcile();
 assert.equal(iocCalls.length,2);
 assert.ok(iocCalls[1]<iocCalls[0],'LONG TP retry steps down 1 tick while staying profitable');
});

test('Priority 4 (EU session protection): EU 4H counter-trend blocked (EU_SESSION_AGAINST_TREND), EU with-trend halved to 0.5x; non-EU keeps full 1/12 (~$83.33)',async()=>{
 // LIVE real-money scalp: 40% per coin / 90% in all.
 const liveCfg=scalpLiveExecConfig({});
 assert.equal(liveCfg.maxMarginPct,40);
 assert.equal(liveCfg.maxTotalMarginPct,90);
 // 10:00 UTC (19:00 KST) = EU session (0.5x)
 const euBucket=Math.floor(Date.parse('2026-11-16T10:00:00Z')/I);
 const euNow=euBucket*I+5000;
 const euRows=()=>crash({lastOpen:(euBucket-1)*I});

 // 1) EU session + 4H downtrend while entering LONG -> blocked by EU_SESSION_AGAINST_TREND
 {
  const v=venue(),clock={t:euNow};
  const ex=make(v,{clock,rows:euRows,trend:down4h,config:{minScore:50,scoreTierSizing:true,sessionWeighting:true,sessionEuMult:0.5,bounceSizing:true,bounceLowMult:0.8,trendMode:'record'}});
  ex.arm();await ex.scan();
  assert.equal(ex.store.open.length,0,'EU counter-trend entry blocked');
  assert.ok(ex.store.skips.some(s=>s.reason==='EU_SESSION_AGAINST_TREND'),JSON.stringify(ex.store.skips));
 }

 // 2) EU session + 4H uptrend (WITH trend) -> enters at 0.5x sizing ($41.67 first step, $500 reserve)
 {
  const v=venue(),clock={t:euNow};
  const ex=make(v,{clock,rows:euRows,trend:up4h,config:{minScore:50,scoreTierSizing:true,sessionWeighting:true,sessionEuMult:0.5,bounceSizing:true,bounceLowMult:0.8,trendMode:'record'}});
  ex.arm();await ex.scan();
  const p=ex.store.open[0];
  assert.ok(p,'EU with-trend TRADER_LADDER entered');
  assert.equal(p.ladder.sizeMult,0.5);
  assert.ok(Math.abs(p.ladder.unitMarginUSD-500/12)<1e-4);
  assert.ok(Math.abs(p.size*p.avg/p.leverage-500/12)<.4,`expected EU 0.5x ($41.67) first step, got ${(p.size*p.avg/p.leverage).toFixed(2)}`);
  assert.equal(p.ladder.reserveMarginUSD,500);
 }

 // 3) Non-EU session (03:00 UTC) keeps full 1/12 (~$83.33 first step, $1,000 reserve) even with B-grade/low bounce
 {
  const v=venue(),clock={t:T0};
  const ex=make(v,{clock,trend:up4h,config:{minScore:50,scoreTierSizing:true,sessionWeighting:true,sessionEuMult:0.5,bounceSizing:true,bounceLowMult:0.8,trendMode:'record'}});
  ex.arm();await ex.scan();
  const p=ex.store.open[0];
  assert.ok(p,'non-EU TRADER_LADDER entered');
  assert.equal(p.ladder.sizeMult,1);
  assert.ok(Math.abs(p.ladder.unitMarginUSD-1000/12)<1e-4);
  assert.ok(Math.abs(p.size*p.avg/p.leverage-1000/12)<.4);
  assert.equal(p.ladder.reserveMarginUSD,1000);
 }
});

test('#consider parallelizes pre-entry reads and passes 3.5s inner deadlineMs under 5s SCALP_WHALE_ZONE_TIMEOUT_MS',async()=>{
 const cfg=scalpExecConfig({});
 assert.equal(cfg.whaleZoneTimeoutMs,5000);
 assert.equal(cfg.ladderMakerWaitMs,5000);
 const custom=scalpExecConfig({SCALP_WHALE_ZONE_TIMEOUT_MS:'6000',SCALP_LADDER_MAKER_WAIT_MS:'7500'});
 assert.equal(custom.whaleZoneTimeoutMs,6000);
 assert.equal(custom.ladderMakerWaitMs,7500);

 const v=venue(),clock={t:T0};
 let inflight=0,maxInflight=0;
 const delay=fn=>async(...a)=>{inflight++;maxInflight=Math.max(maxInflight,inflight);await new Promise(r=>setTimeout(r,25));try{return await fn(...a)}finally{inflight--}};
 const origLev=v.client.leverage;
 v.client.leverage=delay(origLev);
 let whaleOpts=null;
 const ex=new ScalpExecutor({
  config:{...cfg,minScore:50,makerEntry:false,makerExit:false,dailyLossPct:20,maxSpreadPct:1},
  client:v.client,
  contracts:delay(async()=>new Map([['SOLUSDT',contract('SOLUSDT')],['BTCUSDT',contract('BTCUSDT')]])),
  tickers:async()=>[{symbol:'SOL-USDT',quoteVolume:'90000000'},{symbol:'BTC-USDT',quoteVolume:'900000000'}],
  candles:async(s,iv)=>s==='BTCUSDT'&&iv==='4h'?await delay(async()=>up4h(clock.t))():s==='BTCUSDT'&&iv==='5m'?Array.from({length:60},(_,i)=>{const t=(BUCKET-60+i)*I;return [t,'100','100.1','99.9','100','100',t+I-1,'10000']}):iv==='5m'?[...crash(),[BUCKET*I,'100','100','100','100','1',BUCKET*I+I-1,'1']]:iv==='1h'?hourly(clock.t):up4h(clock.t),
  zoneCandles:async()=>[],
  priceOf:delay(async()=>PX),
  markOf:async()=>PX,
  bookOf:delay(async()=>({bid:PX-0.01,ask:PX+0.01})),
  balance:delay(async()=>({equity:10000,available:9000})),
  whaleZones:async(sym,o)=>{whaleOpts={sym,...o};return {ok:false,error:'NO_DATA'}},
  gate:()=>({ok:true}),isBusy:()=>false,now:()=>clock.t,
 });
 ex.arm();await ex.scan();
 assert.ok(maxInflight>=4,`expected >=4 concurrent pre-entry reads via Promise.all, got ${maxInflight}`);
 assert.equal(whaleOpts?.sym,'SOLUSDT');
 assert.equal(whaleOpts?.deadlineMs,3500);
});

test('#ladderTakeProfit tries PostOnly maker first when makerExit !== false and falls back to IOC only for unfilled remainder',async()=>{
 // 1) Full PostOnly fill -> no IOC fallback order sent
 {
  const {v,clock,ex,p}=await opened({config:{makerExit:true,makerExitWaitMs:40}});
  const origPlace=v.client.placeOrder;
  const tpOrders=[];
  v.client.placeOrder=async(o,opt)=>{
   if(o.reduceOnly){
    tpOrders.push({tif:o.timeInForce,qty:Number(o.quantity),price:Number(o.price)});
    if(o.timeInForce==='PostOnly'){
     const cur=v.st('SOL-USDT');cur.amt=0;
     return {order:{orderId:'mk1',status:'FILLED',executedQty:o.quantity,avgPrice:o.price,clientOrderId:o.clientOrderId}};
    }
   }
   return origPlace(o,opt);
  };
  const tp=ladderTpPrice({direction:'LONG',avg:p.avg,takerRate:.0006,tpNetPct:.8,reservePct:p.ladder.reservePct,tickSize:'0.01'});
  setMark(v,'SOLUSDT',tp);
  clock.t+=10000;await ex.reconcile();
  assert.equal(tpOrders.length,1);
  assert.equal(tpOrders[0].tif,'PostOnly');
  assert.ok(tpOrders[0].price>=tp);
  assert.equal(ex.store.open.length,0);
  assert.equal(ex.store.closed[0].closeReason,'LADDER_TAKE_PROFIT');
 }

 // 2) Partial PostOnly fill -> cancelled after wait and ONLY remainder sent via IOC
 {
  const {v,clock,ex,p}=await opened({config:{makerExit:true,makerExitWaitMs:30}});
  const totalQty=p.size,partQty=+(Math.floor(totalQty*40)/100).toFixed(2);
  const remExpected=+(totalQty-partQty).toFixed(2);
  const origPlace=v.client.placeOrder;
  const tpOrders=[];
  let resting=null;
  v.client.placeOrder=async(o,opt)=>{
   if(o.reduceOnly){
    tpOrders.push({tif:o.timeInForce,qty:Number(o.quantity),price:Number(o.price)});
    if(o.timeInForce==='PostOnly'){
     const cur=v.st('SOL-USDT');cur.amt=+(cur.amt-partQty).toFixed(8);
     resting={orderId:'mk2',status:'PARTIALLY_FILLED',executedQty:String(partQty),avgPrice:o.price,clientOrderId:o.clientOrderId};
     return {order:resting};
    }
   }
   return origPlace(o,opt);
  };
  v.client.getOrder=async()=>({order:resting});
  v.client.cancelOrder=async()=>{if(resting)resting={...resting,status:'CANCELED'};return {order:resting}};
  const tp=ladderTpPrice({direction:'LONG',avg:p.avg,takerRate:.0006,tpNetPct:.8,reservePct:p.ladder.reservePct,tickSize:'0.01'});
  setMark(v,'SOLUSDT',tp);
  clock.t+=10000;await ex.reconcile();
  assert.equal(tpOrders.length,2);
  assert.equal(tpOrders[0].tif,'PostOnly');assert.equal(tpOrders[0].qty,totalQty);
  assert.equal(tpOrders[1].tif,'IOC');assert.ok(Math.abs(tpOrders[1].qty-remExpected)<0.02,`expected IOC remainder ${remExpected}, got ${tpOrders[1].qty}`);
  assert.equal(ex.store.open.length,0);
  assert.equal(ex.store.closed[0].closeReason,'LADDER_TAKE_PROFIT');
 }

 // 3) PostOnly rejected by venue -> immediate IOC fallback for full quantity
 {
  const {v,clock,ex,p}=await opened({config:{makerExit:true,makerExitWaitMs:30}});
  const origPlace=v.client.placeOrder;
  const tpOrders=[];
  v.client.placeOrder=async(o,opt)=>{
   if(o.reduceOnly){
    tpOrders.push({tif:o.timeInForce,qty:Number(o.quantity)});
    if(o.timeInForce==='PostOnly')throw Object.assign(Error('PostOnly would cross book'),{code:'VENUE_ERROR_101415'});
   }
   return origPlace(o,opt);
  };
  const tp=ladderTpPrice({direction:'LONG',avg:p.avg,takerRate:.0006,tpNetPct:.8,reservePct:p.ladder.reservePct,tickSize:'0.01'});
  setMark(v,'SOLUSDT',tp);
  clock.t+=10000;await ex.reconcile();
  assert.equal(tpOrders.length,2);
  assert.equal(tpOrders[0].tif,'PostOnly');
  assert.equal(tpOrders[1].tif,'IOC');
  assert.equal(tpOrders[1].qty,tpOrders[0].qty);
  assert.equal(ex.store.open.length,0);
  assert.equal(ex.store.closed[0].closeReason,'LADDER_TAKE_PROFIT');
 }
});

test('exit fill kind (2026-12-08): a PostOnly take-profit fill is journaled MAKER, its IOC remainder IOC, a market close MARKET; the orders are the same',async()=>{
 const tpOf=p=>ladderTpPrice({direction:'LONG',avg:p.avg,takerRate:.0006,tpNetPct:.8,reservePct:p.ladder.reservePct,tickSize:'0.01'});
 // 1) The whole take-profit filled by the PostOnly order: one MAKER fill (it was written MARKET before).
 {
  const {v,clock,ex,p}=await opened({config:{makerExit:true,makerExitWaitMs:40}});
  const qty=p.size,origPlace=v.client.placeOrder,exits=[];
  v.client.placeOrder=async(o,opt)=>{
   if(o.reduceOnly){exits.push({type:o.type,tif:o.timeInForce??null,qty:o.quantity,cid:o.clientOrderId});
    if(o.timeInForce==='PostOnly'){const cur=v.st('SOL-USDT');cur.amt=0;const mk={orderId:'mk1',...o,status:'FILLED',executedQty:o.quantity,avgPrice:o.price};v.orders.set(mk.orderId,mk);return {order:mk}}}
   return origPlace(o,opt);
  };
  setMark(v,'SOLUSDT',tpOf(p));
  clock.t+=10000;await ex.reconcile();
  assert.deepEqual(exits.map(x=>[x.type,x.tif]),[['LIMIT','PostOnly']],'one PostOnly order, no IOC, no market order');
  const row=ex.store.closed[0];
  assert.equal(row.closeReason,'LADDER_TAKE_PROFIT');
  assert.deepEqual(row.exitFills.map(f=>[f.kind,f.qty]),[['MAKER',qty]]);
  assert.deepEqual(row.exitKinds,{mk1:'MAKER'});
  assert.deepEqual(journalLine(row).exit.fills.map(f=>f.kind),['MAKER'],'trades.jsonl exit.fills.kind');
 }
 // 2) PostOnly partly filled, cancelled after the wait, the rest by IOC: one MAKER fill and one IOC fill, each its own qty.
 {
  const {v,clock,ex,p}=await opened({config:{makerExit:true,makerExitWaitMs:30}});
  const total=p.size,part=+(Math.floor(total*40)/100).toFixed(2),rest=+(total-part).toFixed(2);
  const origPlace=v.client.placeOrder,exits=[];let resting=null;
  v.client.placeOrder=async(o,opt)=>{
   if(o.reduceOnly){exits.push({type:o.type,tif:o.timeInForce??null,qty:Number(o.quantity)});
    if(o.timeInForce==='PostOnly'){const cur=v.st('SOL-USDT');cur.amt=+(cur.amt-part).toFixed(8);resting={orderId:'mk2',...o,status:'PARTIALLY_FILLED',executedQty:String(part),avgPrice:o.price};v.orders.set('mk2',resting);return {order:resting}}}
   return origPlace(o,opt);
  };
  v.client.cancelOrder=async()=>{if(resting)resting.status='CANCELED';return {order:resting}};
  setMark(v,'SOLUSDT',tpOf(p));
  clock.t+=10000;await ex.reconcile();
  assert.deepEqual(exits.map(x=>[x.type,x.tif,x.qty]),[['LIMIT','PostOnly',total],['LIMIT','IOC',rest]],'PostOnly first, then the unfilled rest by IOC');
  const row=ex.store.closed[0];
  assert.equal(row.closeReason,'LADDER_TAKE_PROFIT');
  assert.deepEqual(row.exitFills.map(f=>[f.kind,f.qty]),[['MAKER',part],['IOC',rest]]);
  const iocId=[...v.orders.values()].find(o=>o.timeInForce==='IOC').orderId;
  assert.deepEqual(row.exitKinds,{mk2:'MAKER',[iocId]:'IOC'});
  assert.deepEqual(journalLine(row).exit.fills.map(f=>f.kind),['MAKER','IOC']);
 }
 // 3) PostOnly refused by the venue: the IOC order alone, recorded IOC.
 {
  const {v,clock,ex,p}=await opened({config:{makerExit:true,makerExitWaitMs:30}});
  const origPlace=v.client.placeOrder;
  v.client.placeOrder=async(o,opt)=>{if(o.reduceOnly&&o.timeInForce==='PostOnly')throw Object.assign(Error('PostOnly would cross book'),{code:'VENUE_ERROR_101415'});return origPlace(o,opt)};
  setMark(v,'SOLUSDT',tpOf(p));
  clock.t+=10000;await ex.reconcile();
  assert.deepEqual(ex.store.closed[0].exitFills.map(f=>[f.kind,f.qty]),[['IOC',p.filled]]);
 }
 // 4) A PostOnly order left without a final state (its cancel lost) fills later: still MAKER when the trade is finished.
 {
  const {v,clock,ex,p}=await opened({config:{makerExit:true,makerExitWaitMs:20}});
  const qty=p.size,origPlace=v.client.placeOrder;let resting=null;
  v.client.placeOrder=async(o,opt)=>{if(o.reduceOnly&&o.timeInForce==='PostOnly'){resting={orderId:'mk4',...o,status:'NEW',executedQty:'0'};v.orders.set('mk4',resting);return {order:resting}}return origPlace(o,opt)};
  v.client.getOrder=async(s,{orderId,clientOrderId})=>({order:[...v.orders.values()].find(o=>orderId?o.orderId===orderId:o.clientOrderId===clientOrderId)??null});
  v.client.cancelOrder=async()=>{throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'})}; // cancel lost: state stays NEW
  setMark(v,'SOLUSDT',tpOf(p));
  clock.t+=10000;await ex.reconcile();
  assert.ok(p.ladder.exit?.maker,'the PostOnly order is still tracked');
  assert.deepEqual(p.exitKinds,{mk4:'MAKER'},'noted when its first answer was read');
  // It filled meanwhile; the position is flat at the next two checks and the trade is finished.
  resting.status='FILLED';resting.executedQty=String(qty);resting.avgPrice=resting.price;v.st('SOL-USDT').amt=0;
  for(let i=0;i<3&&ex.store.open.length;i++){clock.t+=10000;await ex.reconcile()}
  assert.equal(ex.store.open.length,0);
  assert.deepEqual(ex.store.closed[0].exitFills.map(f=>[f.kind,f.qty]),[['MAKER',qty]]);
 }
 // 5) The final line closes by a market order: MARKET, as before.
 {
  const {v,clock,ex,p}=await opened({config:{makerExit:true,makerExitWaitMs:20}});
  const line=p.avg*(1-.75/p.leverage);
  setMark(v,'SOLUSDT',below(line));
  clock.t+=10000;await ex.reconcile();
  const row=ex.store.closed[0];
  assert.ok(['EMERGENCY_ROE_STOP','LADDER_FINAL_LINE'].includes(row.closeReason),row.closeReason);
  assert.deepEqual(row.exitFills.map(f=>f.kind),['MARKET']);
  assert.equal(row.exitKinds,undefined,'nothing noted for a market close');
 }
});

test('TRADER_LADDER grade-tier sizing (Option 1): B 0.75x / B+ 0.9x / A 1.0x / A+ 1.2x / S 1.4x scales initial margin under maxCapUSD',async()=>{
 const base={symbolCapUSD:1000,maxCapUSD:2000,leverage:10,price:100,quantityStep:'0.01',minQty:0.01,minNotional:2};
 const byMult=Object.fromEntries([0.75,0.9,1,1.2,1.4].map(m=>[m,planLadder({...base,sizeMult:m})]));
 assert.ok(Math.abs(byMult[0.75].firstMarginUSD-750/12)<1e-3);
 assert.ok(Math.abs(byMult[0.9].firstMarginUSD-900/12)<1e-3);
 assert.ok(Math.abs(byMult[1].firstMarginUSD-1000/12)<1e-3);
 assert.ok(Math.abs(byMult[1.2].firstMarginUSD-1200/12)<1e-3);
 assert.ok(Math.abs(byMult[1.4].firstMarginUSD-1400/12)<1e-3);
 assert.equal(byMult[1.4].capped,false);
 assert.equal(byMult[1.4].totalMarginUSD,1400);
 // Hard ceiling still enforces full per-symbol maxCapUSD (2000)
 const huge=planLadder({...base,sizeMult:2.5});
 assert.equal(huge.capped,true);
 assert.equal(huge.totalMarginUSD,2000);

 // End-to-end ScalpExecutor: shift scoreTiers edges so the same setup is graded B (0.75x), A (1.0x), and S (1.4x)
 const runWithTiers=async(scoreTiers,clockTime=T0)=>{
  const v=venue(),clock={t:clockTime};
  const ex=make(v,{clock,trend:up4h,config:{minScore:50,scoreTierSizing:true,scoreTiers,sessionWeighting:true,sessionEuMult:0.5,trendMode:'record'}});
  ex.arm();await ex.scan();
  return ex.store.open[0];
 };
 const pB=await runWithTiers({'B+':85,A:88,'A+':92,S:95});
 const pA=await runWithTiers({'B+':75,A:80,'A+':88,S:95});
 const pS=await runWithTiers({'B+':65,A:70,'A+':75,S:80});
 assert.equal(pB.ladder.sizeMult,0.75);assert.equal(pB.ladder.reserveMarginUSD,750);
 assert.equal(pA.ladder.sizeMult,1);assert.equal(pA.ladder.reserveMarginUSD,1000);
 assert.equal(pS.ladder.sizeMult,1.4);assert.equal(pS.ladder.reserveMarginUSD,1400);
 const mOf=p=>p.size*p.avg/p.leverage;
 assert.ok(mOf(pB)<mOf(pA)&&mOf(pA)<mOf(pS),`expected B < A < S margins, got B=${mOf(pB).toFixed(2)} A=${mOf(pA).toFixed(2)} S=${mOf(pS).toFixed(2)}`);
 assert.ok(Math.abs(mOf(pB)-750/12)<0.5);
 assert.ok(Math.abs(mOf(pA)-1000/12)<0.5);
 assert.ok(Math.abs(mOf(pS)-1400/12)<0.5);
});

test('shouldDelayLadderAdd delays 3rd/4th adds on adverse 5m marubozu or adverse CVD explosion, never delays 2nd add, and fails open',async()=>{
 const {shouldDelayLadderAdd}=await import('../scalp_ladder.mjs');
 // Strong bearish 5m marubozu (LONG adverse): open 100, high 100.1, low 98.0, close 98.2 -> range 2.1%, advBody = 1.8/2.1 = 85.7%
 const bearishBar=[T0,100,100.1,98.0,98.2,5000];
 // Strong bullish 5m marubozu (SHORT adverse): open 100, high 102.0, low 99.9, close 101.8 -> range 2.1%, advBody = 1.8/2.1 = 85.7%
 const bullishBar=[T0,100,102.0,99.9,101.8,5000];
 // Rejection wick bar (SHORT): open 100, high 102.0, low 99.9, close 100.5 -> advBody = 0.5/2.1 = 23.8% -> NOT delayed
 const wickBar=[T0,100,102.0,99.9,100.5,5000];
 // Tiny flat bar (<0.5% range): NOT delayed even if bodyRatio > 0.65
 const flatBar=[T0,100,100.2,100.0,100.18,100];

 // Step 2 (filled=1) is never delayed even on exploding adverse candle/CVD
 assert.equal(shouldDelayLadderAdd({direction:'LONG',filled:1,bar:bearishBar,orderflow:{ok:true,cvd:{lastDeltaNorm:-0.8}}}).delay,false);
 // Step 3 (filled=2) & Step 4 (filled=3) delayed on adverse marubozu
 const dLong=shouldDelayLadderAdd({direction:'LONG',filled:2,bar:bearishBar});
 assert.equal(dLong.delay,true);assert.equal(dLong.reason,'ADVERSE_CANDLE');
 const dShort=shouldDelayLadderAdd({direction:'SHORT',filled:3,bar:bullishBar});
 assert.equal(dShort.delay,true);assert.equal(dShort.reason,'ADVERSE_CANDLE');
 // Rejection wick or flat bar allows immediate fill
 assert.equal(shouldDelayLadderAdd({direction:'SHORT',filled:2,bar:wickBar}).delay,false);
 assert.equal(shouldDelayLadderAdd({direction:'SHORT',filled:2,bar:flatBar}).delay,false);
 // Real-time adverse CVD explosion triggers ADVERSE_CVD for step 3+
 const dCvdShort=shouldDelayLadderAdd({direction:'SHORT',filled:2,bar:wickBar,orderflow:{ok:true,cvd:{lastDeltaNorm:0.55}}});
 assert.equal(dCvdShort.delay,true);assert.equal(dCvdShort.reason,'ADVERSE_CVD');
 const dCvdLong=shouldDelayLadderAdd({direction:'LONG',filled:2,bar:wickBar,orderflow:{ok:true,cvd:{lastDeltaNorm:-0.45}}});
 assert.equal(dCvdLong.delay,true);assert.equal(dCvdLong.reason,'ADVERSE_CVD');
 // Favorable CVD does not delay
 assert.equal(shouldDelayLadderAdd({direction:'SHORT',filled:2,bar:wickBar,orderflow:{ok:true,cvd:{lastDeltaNorm:-0.6}}}).delay,false);
 // Fail-open when data missing
 assert.equal(shouldDelayLadderAdd({direction:'LONG',filled:3,bar:null,orderflow:null}).delay,false);
});

/** Steps 2 and 3 at once, then (at `at`) the 4th step; the mark parks between the next add level and the take profit. */
async function fullLadderAt(at,{dir=null}={}){
 const {v,clock,ex,p}=await opened({dir});
 for(let i=0;i<2;i++){setMark(v,'SOLUSDT',below(p.ladder.lastFill*.97));clock.t+=10000;await ex.reconcile()}
 assert.equal(p.ladder.filled,3);
 setMark(v,'SOLUSDT',+(p.ladder.lastFill*.99).toFixed(2));
 clock.t=p.openedAt+at-60000;await ex.reconcile();
 assert.equal(ex.store.open.length,1);assert.equal(p.ladder.filled,3);
 clock.t=p.openedAt+at;setMark(v,'SOLUSDT',below(p.ladder.lastFill*.97));await ex.reconcile();
 assert.equal(p.ladder.filled,4);assert.equal(p.ladder.fills.at(-1).at,p.openedAt+at);
 setMark(v,'SOLUSDT',+(p.avg*.99).toFixed(2));
 return {v,clock,ex,p,lastFillAt:p.openedAt+at};
}

test('full-step 4 h cap counts from the LAST fill (2026-12-09), 16 h from the entry stays',async()=>{
 const cfg=scalpExecConfig({});
 assert.equal(cfg.ladderPartialTrail,true);
 assert.equal(cfg.ladderPartialPct,20);
 assert.equal(cfg.ladderTrailPct,0.4);
 assert.equal(cfg.ladderFullStepMaxHoldMin,240);
 assert.equal(cfg.ladderMaxHoldMin,960);

 // (a) 4th step filled 7 h after the entry: still open 1 h after that fill, closed 4 h after it.
 {const {clock,ex,p,lastFillAt}=await fullLadderAt(7*H);
  assert.equal(ex.status().positions[0].ladderView.closeBy,lastFillAt+4*H,'screen: 4 h after the last fill');
  assert.equal(ex.status().positions[0].ladderView.closeByFullStep,true);
  for(const t of [lastFillAt+H,lastFillAt+4*H-60000]){clock.t=t;await ex.reconcile();assert.equal(ex.store.open.length,1,`open at ${(t-p.openedAt)/60000} min`)}
  clock.t=lastFillAt+4*H;await ex.reconcile();
  assert.equal(ex.store.open.length,0);
  const x=ex.store.closed[0];
  assert.equal(x.closeReason,'LADDER_MAX_HOLD');
  assert.equal(x.closeMeta.fullStepCapped,true);assert.equal(x.closeMeta.maxHoldMin,240);
  assert.equal(x.closeMeta.sinceLastFillMin,240);assert.equal(x.closeMeta.holdMin,11*60);assert.equal(x.closeMeta.step,4);
  const ev=ex.store.events.find(e=>e.type==='LADDER_MAX_HOLD');assert.equal(ev.fullStepCapped,true);assert.equal(ev.sinceLastFillMin,240);}

 // (b) 4th step filled 14 h after the entry: the 16 h cap from the entry comes first (not flagged as the 4 h cap).
 {const {clock,ex,p}=await fullLadderAt(14*H);
  assert.equal(ex.status().positions[0].ladderView.closeBy,p.openedAt+16*H);
  assert.equal(ex.status().positions[0].ladderView.closeByFullStep,undefined);
  clock.t=p.openedAt+16*H-60000;await ex.reconcile();assert.equal(ex.store.open.length,1);
  clock.t=p.openedAt+16*H;await ex.reconcile();
  assert.equal(ex.store.open.length,0);
  const x=ex.store.closed[0];
  assert.equal(x.closeReason,'LADDER_MAX_HOLD');assert.equal(x.closeMeta.maxHoldMin,960);
  assert.equal(x.closeMeta.fullStepCapped,undefined);assert.equal(x.closeMeta.sinceLastFillMin,undefined);
  assert.equal(ex.store.events.find(e=>e.type==='LADDER_MAX_HOLD').fullStepCapped,undefined);}

 // (c) Ladder not full (3 of 4 steps): 16 h, no 4 h cap.
 {const {v,clock,ex,p}=await opened();
  for(let i=0;i<2;i++){setMark(v,'SOLUSDT',below(p.ladder.lastFill*.97));clock.t+=10000;await ex.reconcile()}
  assert.equal(p.ladder.filled,3);
  setMark(v,'SOLUSDT',+(p.ladder.lastFill*.99).toFixed(2));
  assert.equal(ex.status().positions[0].ladderView.closeBy,p.openedAt+16*H);
  clock.t=p.openedAt+16*H-60000;await ex.reconcile();assert.equal(ex.store.open.length,1);
  clock.t=p.openedAt+16*H+60000;await ex.reconcile();
  assert.equal(ex.store.closed[0].closeReason,'LADDER_MAX_HOLD');assert.equal(ex.store.closed[0].closeMeta.maxHoldMin,960);
  assert.equal(ex.store.closed[0].closeMeta.fullStepCapped,undefined);}
});

test('full-step cap after a restart: a ladder restored from disk keeps its last fill time; a last fill without a time falls back to the entry',async()=>{
 // Restored: the 4th step filled 7 h after the entry, the server restarts 2 h later -> closed 4 h after that fill, not before.
 {const dir=tmp();
  try{
   const {v,clock,p,lastFillAt}=await fullLadderAt(7*H,{dir});
   clock.t=lastFillAt+2*H;
   const again=make(v,{clock,dir});
   const q=again.store.open[0];
   assert.equal(q.ladder.filled,4);assert.equal(q.ladder.fills.at(-1).at,lastFillAt);assert.equal(q.ladder.fullStepMaxHoldMin,240);
   await again.reconcile();assert.equal(again.store.open.length,1,'9 h after the entry, 2 h after the last fill: kept');
   clock.t=lastFillAt+4*H-60000;await again.reconcile();assert.equal(again.store.open.length,1);
   clock.t=lastFillAt+4*H;await again.reconcile();
   assert.equal(again.store.open.length,0);assert.equal(again.store.closed.at(-1).closeMeta.fullStepCapped,true);
   assert.equal(again.store.closed.at(-1).closeMeta.holdMin,Math.round((lastFillAt+4*H-p.openedAt)/60000));
  }finally{fs.rmSync(dir,{recursive:true,force:true})}}
 // No usable time on the last fill (hand-edited / partial data): the 4 h counts from the entry (never later).
 {const {clock,ex,p}=await fullLadderAt(2*H);
  delete p.ladder.fills.at(-1).at;
  assert.equal(ex.status().positions[0].ladderView.closeBy,p.openedAt+4*H);
  clock.t=p.openedAt+4*H-60000;await ex.reconcile();assert.equal(ex.store.open.length,1);
  clock.t=p.openedAt+4*H;await ex.reconcile();
  assert.equal(ex.store.open.length,0);assert.equal(ex.store.closed[0].closeMeta.fullStepCapped,true);assert.equal(ex.store.closed[0].closeMeta.sinceLastFillMin,240);}
});

test('ladderHoldDeadline: 24 h from the entry, 8 h from the last fill once full, the earlier one; ms in, minutes for the caps',()=>{
 const T=Date.parse('2026-12-08T00:00:00Z'),c={openedAt:T,maxHoldMin:1440,fullStepMaxHoldMin:480};
 const a=ladderHoldDeadline({...c,full:true,lastFillAt:T+7*H});assert.equal(a.at,T+15*H);assert.equal(a.fullStepCapped,true);assert.equal(a.fullStepFrom,T+7*H);
 const b=ladderHoldDeadline({...c,full:true,lastFillAt:T+20*H});assert.equal(b.at,T+24*H);assert.equal(b.fullStepCapped,false);
 const tie=ladderHoldDeadline({...c,full:true,lastFillAt:T+16*H});assert.equal(tie.at,T+24*H);assert.equal(tie.fullStepCapped,false,'a tie is the 24 h cap');
 const notFull=ladderHoldDeadline({...c,full:false,lastFillAt:T+20*H});assert.equal(notFull.at,T+24*H);assert.equal(notFull.fullStepCapped,false);assert.equal(notFull.fullStepMaxHoldMin,0);
 for(const bad of [null,undefined,0,NaN,'x',-5])assert.equal(ladderHoldDeadline({...c,full:true,lastFillAt:bad}).at,T+8*H,`fallback to the entry for ${bad}`);
 assert.equal(ladderHoldDeadline({openedAt:null,maxHoldMin:1440,fullStepMaxHoldMin:480,full:false}).at,Infinity);
 assert.equal(ladderHoldDeadline({openedAt:T,maxHoldMin:0,fullStepMaxHoldMin:0,full:true,lastFillAt:T}).at,Infinity);
 assert.equal(ladderHoldDeadline({openedAt:T,maxHoldMin:1440,fullStepMaxHoldMin:null,full:true,lastFillAt:T+H}).at,T+24*H);
});

test('EU session short floor: off by default (0, the rule before #479), SCALP_EU_SHORT_MIN_SCORE turns it back on',async()=>{
 assert.equal(scalpExecConfig({}).euShortMinScore,0,'default off (2026-12-08)');
 assert.equal(scalpLiveExecConfig({}).euShortMinScore,0,'the real-account scalp inherits it');
 assert.equal(scalpExecConfig({SCALP_EU_SHORT_MIN_SCORE:'80'}).euShortMinScore,80);
 assert.equal(scalpLiveExecConfig({SCALP_EU_SHORT_MIN_SCORE:'80'}).euShortMinScore,80);
 // The other EU / short rules are unchanged.
 const c=scalpExecConfig({});assert.equal(c.euBlockCounterTrend,true);assert.equal(c.blockBShort,true);assert.equal(c.minScore,70);assert.equal(c.sessionEuMult,0.5);
 const euBucket=Math.floor(Date.parse('2026-11-16T10:00:00Z')/I);
 const euNow=euBucket*I+5000;
 const euRise=()=>rise({lastOpen:(euBucket-1)*I});
 const run=async config=>{const v=venue(),clock={t:euNow};setMark(v,'SOLUSDT',PX_S);
  const ex=make(v,{clock,rows:euRise,trend:down4h,px:PX_S,config:{minScore:50,trendMode:'record',...config}});ex.arm();await ex.scan();return ex};

 // 0) Default (no floor): the EU SHORT enters whatever its score above the minimum.
 const d=await run({});
 assert.equal(d.store.open.length,1);assert.equal(d.store.open[0].direction,'SHORT');
 assert.ok(!d.store.skips.some(s=>s.reason==='EU_SESSION_SHORT_MIN_SCORE'));
 const score=d.store.open[0].scalpScore.score;assert.ok(score>=50&&score<100,String(score));
 // 1) A floor above the score, set explicitly: blocked (so SCALP_EU_SHORT_MIN_SCORE=80 still blocks EU shorts under 80).
 for(const floor of [score+1,95]){
  const ex=await run({euShortMinScore:floor});
  assert.equal(ex.store.open.length,0,`floor ${floor}`);
  assert.ok(ex.store.skips.some(s=>s.reason==='EU_SESSION_SHORT_MIN_SCORE'),JSON.stringify(ex.store.skips));
 }
 // An EU SHORT under 80 (4H up: counter-trend; that block and the B-short block set aside here to reach the floor): enters
 // with the default, SCALP_EU_SHORT_MIN_SCORE=80 blocks it.
 {const runLow=async config=>{const v=venue(),clock={t:euNow};setMark(v,'SOLUSDT',PX_S);
   const ex=make(v,{clock,rows:euRise,trend:up4h,px:PX_S,config:{minScore:50,trendMode:'record',euBlockCounterTrend:false,blockBShort:false,...config}});ex.arm();await ex.scan();return ex};
  const off=await runLow({});
  assert.equal(off.store.open.length,1);const s=off.store.open[0].scalpScore.score;assert.ok(s>=50&&s<80,String(s));
  const on=await runLow({euShortMinScore:scalpExecConfig({SCALP_EU_SHORT_MIN_SCORE:'80'}).euShortMinScore});
  assert.equal(on.store.open.length,0);
  assert.ok(on.store.skips.some(x=>x.reason==='EU_SESSION_SHORT_MIN_SCORE'&&/80점 미만/.test(x.detail)),JSON.stringify(on.store.skips));}
 // 2) A floor at or under the score: allowed.
 {const ex=await run({euShortMinScore:Math.min(score,60)});assert.equal(ex.store.open.length,1);assert.equal(ex.store.open[0].direction,'SHORT')}
 // The glossary text follows the setting: off by default, the floor when it is on.
 const S0=d.status().settings;assert.equal(S0.euShortMinScore,0);assert.match(reasonInfo('EU_SESSION_SHORT_MIN_SCORE',S0).desc,/기본은 꺼짐/);
 const S80=new ScalpExecutor({config:scalpExecConfig({SCALP_EU_SHORT_MIN_SCORE:'80'})}).status().settings;
 assert.match(reasonInfo('EU_SESSION_SHORT_MIN_SCORE',S80).desc,/80점/);
 assert.match(reasonInfo('LADDER_MAX_HOLD',S0).desc,/16시간.*마지막 추매 체결부터 4시간/);
});






test('backtest-validated testnet guards: maxSpreadPct=0.25, preFunding=15m/0.30%, maxOpenWhenAdding=2, and B_GRADE_SHORT_BLOCKED (keeps B LONG)',async()=>{
 const cfg=scalpExecConfig({});
 assert.equal(cfg.maxSpreadPct,0.25);
 assert.equal(cfg.preFundingWindowMin,15);
 assert.equal(cfg.preFundingExtremePct,0.30);
 assert.equal(cfg.maxOpenWhenAdding,2);
 assert.equal(cfg.blockBShort,true);

 // Force B-grade (score < B+ edge 95) for SHORT -> blocked by B_GRADE_SHORT_BLOCKED
 {
  const v=venue(),clock={t:T0};setMark(v,'SOLUSDT',PX_S);
  const ex=make(v,{clock,rows:rise,trend:down4h,px:PX_S,config:{minScore:50,scoreTiers:{'B+':95,A:96,'A+':98,S:99},trendMode:'record'}});
  ex.arm();await ex.scan();
  assert.equal(ex.store.open.length,0);
  assert.ok(ex.store.skips.some(s=>s.reason==='B_GRADE_SHORT_BLOCKED'),JSON.stringify(ex.store.skips));
 }
 // Same B-grade for LONG -> allowed!
 {
  const v=venue(),clock={t:T0};
  const ex=make(v,{clock,rows:crash,trend:up4h,px:PX,config:{minScore:50,scoreTiers:{'B+':95,A:96,'A+':98,S:99},trendMode:'record'}});
  ex.arm();await ex.scan();
  assert.equal(ex.store.open.length,1);
  assert.equal(ex.store.open[0].direction,'LONG');
 }
});

test('strictEntry (Gate.io real account): no B-grade LONG, and only while the 4H trend is flat',async()=>{
 // up for 280 candles, then back between its averages: neither up nor down
 const flat4h=now=>up4h(now).map((r,i)=>{if(i<280)return r;const c=66;return [r[0],String(c),String(c+.2),String(c-.2),String(c),'1000',r[6],'1']});
 const go=async(trend,tiers)=>{
  const v=venue(),ex=make(v,{clock:{t:T0},rows:crash,trend,px:PX,config:{strictEntry:true,minScore:40,scoreTiers:tiers,trendMode:'record'}});
  ex.arm();await ex.scan();return {open:ex.store.open.length,reasons:ex.store.skips.map(s=>s.reason)};
 };
 const low={'B+':41,A:42,'A+':43,S:44},high={'B+':95,A:96,'A+':98,S:99};
 assert.deepEqual(await go(up4h,low),{open:0,reasons:['TREND_4H_NOT_FLAT']});
 assert.deepEqual(await go(flat4h,high),{open:0,reasons:['B_GRADE_LONG_BLOCKED']});
 assert.equal((await go(flat4h,low)).open,1);
 assert.equal(scalpExecConfig({}).strictEntry,undefined,'the testnet scalp keeps its rules');
});

test('coins past rank 120 (Gate.io real account, Sung 2026-12-22 "그냥 늘려"): half size, and only while the book holds the order',async()=>{
 // SOLUSDT ranked 1st or 2nd; tailFrom 1 makes the 2nd a tail coin. The books are in contracts of 0.1.
 const go=async({volume,levels,config={}})=>{
  const v=venue(),clock={t:T0},cs=Object.fromEntries(['SOLUSDT','ETHUSDT'].map(s=>[s,{...contract(s),contractSizeBase:.1}]));
  const ex=make(v,{clock,symbols:['SOLUSDT','ETHUSDT'],contracts:cs,config:{tailFrom:1,tailSizeMult:.5,tailMaxImpactBps:15,tailAddMaxImpactBps:30,tailExitMaxImpactBps:100,trendMode:'record',...config}});
  ex.tickers=async()=>[{symbol:'SOL-USDT',quoteVolume:volume},{symbol:'ETH-USDT',quoteVolume:'5000000'}];
  const candles=ex.candles;ex.candles=async(s,iv)=>s==='SOLUSDT'?candles(s,iv):[];
  let reads=0;ex.bookOf=async()=>{reads++;const bid=PX-.01,ask=PX+.01;return {ok:true,bid,ask,mid:PX,receivedAt:clock.t,levels:{sizeUnit:'CONTRACT',bids:(levels??[[0,1e6]]).map(([d,n])=>[bid-d,n]),asks:(levels??[[0,1e6]]).map(([d,n])=>[ask+d,n])}}};
  ex.arm();await ex.scan();return {ex,v,clock,reads:()=>reads,p:ex.store.open[0],skip:ex.store.skips.find(s=>s.symbol==='SOLUSDT')};
 };
 const head=await go({volume:'9000000'}),tail=await go({volume:'1000000'});
 assert.ok(head.p&&tail.p);assert.equal(head.p.tail,undefined);assert.equal(tail.p.tail,true);
 assert.ok(Math.abs(tail.p.ladder.unitMarginUSD/head.p.ladder.unitMarginUSD-.5)<.02,`${tail.p.ladder.unitMarginUSD} / ${head.p.ladder.unitMarginUSD}`);
 assert.equal(tail.p.ladder.tailMult,.5);assert.equal(head.p.ladder.tailMult,undefined);assert.equal(tail.p.ladder.sideMult,undefined,'not shown as a SHORT cut');
 // One contract at the top, the rest 1 % away: too dear. Too few contracts in all: too thin. A coin of the first 120 is not asked.
 for(const [levels,word] of [[[[0,1],[PX*.01,1e6]],/체결 예상/],[[[0,1]],/잔량 부족/]]){
  const t=await go({volume:'1000000',levels});assert.equal(t.p,undefined);assert.equal(t.skip.reason,'TAIL_BOOK_THIN');assert.match(t.skip.detail,word);
  assert.ok((await go({volume:'9000000',levels})).p);
 }
 assert.ok(!(await go({volume:'1000000',levels:[[0,1]]})).v.calls.length,'nothing sent');
 // The next step waits while the book is thin and goes on once it is not.
 let thin=true;const {ex,v,clock,p}=tail;
 ex.bookOf=async()=>{const m=v.st('SOL-USDT').mark||PX;return {ok:true,bid:m-.01,ask:m+.01,mid:m,receivedAt:clock.t,levels:{sizeUnit:'CONTRACT',bids:[[m-.01,thin?1:1e6]],asks:[[m+.01,thin?1:1e6]]}}};
 v.st('SOL-USDT').mark=+(p.avg*(1-p.ladder.spacingPct/100)-.05).toFixed(2);
 clock.t+=20_000;await ex.reconcile();assert.equal(p.ladder.filled,1);assert.equal(p.ladder.lastReason,'TAIL_BOOK_THIN');
 thin=false;clock.t+=61_000;await ex.reconcile();clock.t+=5000;await ex.reconcile();assert.equal(p.ladder.filled,2);
});

test('partialSplit: computes partial TP vs runner vs total PnL from exitFills or runner metadata, renders in UI and Telegram',()=>{
 // 1) Already-closed SHORT trade with exitFills (no saved partialNetUSD): 30% partial TP1 + 70% trailing close
 const closedRow={
  id:'p1',symbol:'KAITOUSDT',direction:'SHORT',avg:1.0,filled:1000,takerRate:0.0005,
  closeReason:'LADDER_RUNNER_TRAIL',closeReasonKo:'반익절 트레일링 청산',
  netUSD:19.90,openedAt:T0,closedAt:T0+28*60000,leverage:10,
  ladder:{units:[2,2,4,6],filled:1,runner:{partialQty:300,takePct:30,peakPrice:0.97,bePrice:0.998}},
  exitFills:[{kind:'MARKET',price:0.99,qty:300},{kind:'MARKET',price:0.974,qty:700}],
 };
 const sp=scalpPartialSplit(closedRow);
 assert.ok(sp);
 // partial: 300 * (1.0 - 0.99) - 300 * (1.0 + 0.99) * 0.0005 = 3.00 - 0.2985 = 2.7015 -> +2.70
 assert.equal(sp.partialUSD,2.7);
 assert.equal(sp.totalUSD,19.9);
 assert.equal(sp.runnerUSD,17.2);
 assert.equal(+(sp.partialUSD+sp.runnerUSD).toFixed(2),sp.totalUSD);
 assert.equal(sp.runnerKind,'trail');

 // 2) Fallback to runner.partialNetUSD when exitFills is absent (e.g. breakeven exit)
 const beRow={...closedRow,closeReason:'LADDER_RUNNER_BREAKEVEN',exitFills:[],netUSD:3.15,ladder:{units:[2,2,4,6],filled:1,runner:{partialQty:300,takePct:30,partialNetUSD:3.05}}};
 const spBe=scalpPartialSplit(beRow);
 assert.equal(spBe.partialUSD,3.05);
 assert.equal(spBe.runnerUSD,0.1);
 assert.equal(spBe.totalUSD,3.15);
 assert.equal(spBe.runnerKind,'breakeven');

 // 3) Non-runner trade returns null
 assert.equal(scalpPartialSplit({symbol:'SOLUSDT',direction:'LONG',netUSD:10,closeReason:'LADDER_TAKE_PROFIT'}),null);

 // 4) UI rendering: testnetClosedHTML (desktop + mobile) and liveScalpCloseHTML
 const html=testnetClosedHTML({scalp:{closed:[{...closedRow,partialSplit:sp}]}});
 assert.match(html,/반익절 <b class="paper-profit">\+\$2\.70<\/b> · 트레일링 <b class="paper-profit">\+\$17\.20<\/b> · 총 <b class="paper-profit">\+\$19\.90<\/b>/);
 const liveHtml=liveScalpCloseHTML({...closedRow,partialSplit:sp});
 assert.match(liveHtml,/반익절 <b class="paper-profit">\+\$2\.70<\/b> · 트레일링 <b class="paper-profit">\+\$17\.20<\/b> · 총 <b class="paper-profit">\+\$19\.90<\/b>/);
 assert.match(scalpPartialSplitHTML({partialSplit:spBe}),/본전청산/);

 // 5) Telegram CLOSED message includes breakdown line
 const tg=scalpEventText({type:'CLOSED',symbol:'KAITOUSDT',direction:'SHORT',reason:'LADDER_RUNNER_TRAIL',netUSD:19.9,tp:0,adds:0,holdMs:28*60000,partialSplit:sp});
 assert.match(tg,/내역: 반익절 \+\$2\.70 · 트레일링 \+\$17\.20 · 총 \+\$19\.90/);
});


// STRNUSDT 2026-12-15 (−$691): the BingX testnet book filled 4.5 % over the checked price on entry and the adds far over the
// mark, so the "spacing below the last fill" level stayed above the mark and the ladder filled 4/4 in two minutes.
// SCALP_TESTNET_FILL_GAP: a fill more than 2 % worse than the price checked right before its order stops the adds.
test('testnet fill gap: an entry filled 4.5 % over the checked price adds nothing more (TESTNET_FILL_GAP); exits unchanged',async()=>{
 const {v,clock,ex,p}=await opened({venue:{fillAt:(m,o)=>/L\d+n/.test(o.clientOrderId||'')?null:+(PX*1.045).toFixed(2)}});
 assert.equal(p.ladder.fills[0].ref,p.checkedPrice);assert.ok(p.ladder.fills[0].price>p.checkedPrice*1.04);
 setMark(v,'SOLUSDT',below(p.avg*.95));clock.t+=10000;await ex.reconcile();
 assert.equal(adds(v).length,0);assert.equal(p.ladder.state,'STOPPED');assert.equal(p.ladder.lastReason,'TESTNET_FILL_GAP');
 assert.match(p.ladder.lastDetail,/1단계 체결가가 시세보다 4\.\d% 불리/);
 assert.match(reasonInfo('TESTNET_FILL_GAP').label,/테스트넷 체결가 차이/);
 clock.t+=10000;await ex.reconcile();assert.equal(adds(v).length,0);assert.equal(ex.store.open.length,1);
});
test('testnet fill gap: an add filled 3 % over the mark stops the next adds; within 2 % the ladder goes on',async()=>{
 {const {v,clock,ex,p}=await opened({venue:{fillAt:(m,o)=>/L2n/.test(o.clientOrderId||'')?+(m*1.03).toFixed(2):null}});
  assert.ok(Math.abs(p.ladder.fills[0].price-p.ladder.fills[0].ref)<1e-9);
  setMark(v,'SOLUSDT',below(p.avg*.97));clock.t+=10000;await ex.reconcile();
  assert.equal(adds(v).length,1);assert.equal(p.ladder.filled,2);assert.ok(p.ladder.fills[1].ref>0);assert.ok(p.ladder.fills[1].price>p.ladder.fills[1].ref*1.02);
  setMark(v,'SOLUSDT',below(p.ladder.lastFill*.96));clock.t+=10000;await ex.reconcile();
  assert.equal(adds(v).length,1);assert.equal(p.ladder.state,'STOPPED');assert.equal(p.ladder.lastReason,'TESTNET_FILL_GAP');assert.match(p.ladder.lastDetail,/^2단계/);}
 {const {v,clock,ex,p}=await opened({venue:{fillAt:(m,o)=>/L\d+n/.test(o.clientOrderId||'')?+(m*1.015).toFixed(2):null}});
  setMark(v,'SOLUSDT',below(p.avg*.97));clock.t+=10000;await ex.reconcile();assert.equal(adds(v).length,1);
  setMark(v,'SOLUSDT',below(p.ladder.lastFill*.96));clock.t+=10000;await ex.reconcile();
  assert.equal(adds(v).length,2);assert.equal(p.ladder.state,'WATCH');assert.notEqual(p.ladder.lastReason,'TESTNET_FILL_GAP');}
});
