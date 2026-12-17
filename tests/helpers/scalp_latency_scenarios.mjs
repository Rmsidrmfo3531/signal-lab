// 단타 지연 계측 회귀 시나리오 (tests/scalp_latency.test.mjs; user 2026-12-08 1단계 "측정"만 승인): three 5m-scan entries on
// fake BingX clients (no network, no orders), with a clock that moves only inside the fakes. runScenarios() returns every
// venue call (method + arguments, in order), the ledger, the signal lines, the scan record, the notices and the bar
// alerts, without the record-only latency fields. The same function run on the code before the latency stamps
// (tests/fixtures/scalp_latency_baseline.json) must give the same object: the stamps change no order, argument or decision.
import {ScalpExecutor,scalpExecConfig,scalpLiveExecConfig,SCALP_LIVE_CONFIRM_TOKEN} from '../../scalp_executor.mjs';
import {withCandleSource} from '../../kline_stream.mjs';
import {bingxKlineRows} from '../../venue_charts.mjs';
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';

export const I=300000,H=3600000,BUCKET=Math.floor(Date.parse('2026-11-16T03:00:00Z')/I),T0=BUCKET*I+3150;
// 50 quiet 5m candles near 100, a fast ~6 % drop on heavy volume, then a hammer (the candle that just closed).
export function crash({lastOpen=(BUCKET-1)*I}={}){
 const rows=[];let p=100;const push=(o,h,l,c,v)=>rows.push([0,o,h,l,c,v]);
 for(let i=0;i<50;i++){const o=p,c=p+(i%2?.05:-.05);push(o,Math.max(o,c)+.1,Math.min(o,c)-.1,c,100);p=c}
 for(let i=0;i<4;i++){const o=p,c=p-6/4;push(o,o+.05,c-.1,c,100*10*(i===3?1:.5));p=c}
 push(p,p+.15,p-.8,p+.1,800);
 return rows.map((r,i)=>{const t=lastOpen-(rows.length-1-i)*I;return [t,...r.slice(1,6).map(String),t+I-1,String(r[5]*r[4])]});
}
const up4h=now=>Array.from({length:301},(_,i)=>{const t=now-(301-i)*4*H-1000,c=50+i*.1;return [t,String(c),String(c+.2),String(c-.2),String(c),'1000',t+4*H-1,'1']});
const hourly=now=>Array.from({length:40},(_,i)=>{const t=now-(40-i)*H-1000,c=94;return [t,String(c),String(c*1.002),String(c*.998),String(c),'1000',t+H-1,'1']});
const inProgress=()=>[BUCKET*I,'100','100','100','100','1',BUCKET*I+I-1,'1'];
export const ENTRY=Number(crash().at(-1)[4]),PX=+(ENTRY+.02).toFixed(2);
const SOL={symbol:'SOLUSDT',venueSymbol:'SOL-USDT',tickSize:'0.01',quantityStep:'0.01',minQuantityBase:'0.01',minNotionalUSDT:2,tradable:true};

/** One-way BingX fake (LONG): MARKET fills at the mark, PostOnly fills at once (postOnlyFill) or is refused (CANCELED, 0). */
function fakeVenue({mode='TESTNET',postOnlyFill=false,clock}){
 const st={amt:0,avg:0},orders=new Map();let id=1;
 const add=(p,extra={})=>{const o={orderId:String(id++),...p,status:'NEW',...extra};orders.set(o.orderId,o);return o};
 const buy=(q,price)=>{st.avg=(st.avg*st.amt+price*q)/(st.amt+q);st.amt=+(st.amt+q).toFixed(8)};
 return {st,client:{mode,
  positionMode:async()=>({dualSidePosition:false}),marginType:async()=>({marginType:'CROSSED'}),setMarginType:async()=>({}),
  leverage:async()=>({maxLongLeverage:20,maxShortLeverage:20}),setLeverage:async(s,side,l)=>({leverage:l}),
  balance:async()=>({}),
  positions:async()=>st.amt>0?[{symbol:'SOL-USDT',positionSide:'BOTH',positionAmt:String(st.amt),avgPrice:String(st.avg),markPrice:String(PX),unrealizedProfit:'0'}]:[],
  openOrders:async()=>({orders:[...orders.values()].filter(o=>o.status==='NEW')}),
  getOrder:async(s,{orderId,clientOrderId})=>({order:[...orders.values()].find(o=>orderId?o.orderId===String(orderId):o.clientOrderId===clientOrderId)??null}),
  cancelOrder:async(s,oid,opt={})=>{const o=oid?orders.get(String(oid)):[...orders.values()].find(x=>x.clientOrderId===opt?.clientOrderId);if(o&&o.status==='NEW')o.status='CANCELED';return {}},
  placeOrder:async(p,{beforeSend}={})=>{
   const reason=beforeSend?.();if(reason)throw Object.assign(Error(reason),{code:'ENTRY_NOT_SENT',reason});
   const q=Number(p.quantity),reduce=String(p.reduceOnly)==='true';
   if(/STOP|TAKE_PROFIT/.test(p.type))return {order:add(p)};
   if(p.timeInForce==='PostOnly'){
    if(!postOnlyFill||reduce)return {order:add(p,{status:'CANCELED',executedQty:'0'})};
    buy(q,Number(p.price));return {order:add(p,{status:'FILLED',executedQty:String(q),avgPrice:String(p.price),updateTime:clock.t})};
   }
   if(p.type==='MARKET'){
    if(reduce)st.amt=+Math.max(0,st.amt-q).toFixed(8);else buy(q,PX);
    const o=add(p,{status:'FILLED',executedQty:String(q),avgPrice:String(PX)});
    if(p.stopLoss){const sl=JSON.parse(p.stopLoss);add({symbol:p.symbol,type:'STOP_MARKET',stopPrice:String(sl.stopPrice),side:'SELL'})}
    return {order:o};
   }
   return {order:add(p)};
  }}};
}
/** Every client call (name + arguments, functions dropped) in order; each call moves the clock by stepMs. */
function recorded(client,clock,calls,stepMs=120,timeline=null){
 const out={};
 for(const [k,f] of Object.entries(client)){
  if(typeof f!=='function'){out[k]=f;continue}
  out[k]=async(...args)=>{calls.push([k,...args.map(a=>a&&typeof a==='object'?JSON.parse(JSON.stringify(a)):a)]);timeline?.push('call:'+k);clock.t+=stepMs;return f(...args)};
 }
 return out;
}
const tick=()=>new Promise(r=>setImmediate(r));
/** The record-only latency fields removed (the code before them has none). */
export function withoutLatency(x){
 return JSON.parse(JSON.stringify(x,(k,v)=>k==='latency'?undefined:v));
}
// quietCoins / config / readDelay (tests/scalp_scan_prefetch.test.mjs only; the baseline scenarios pass none): extra coins
// with flat candles (never a signal) after SOL, config fields laid over the built config (e.g. candlePrefetch), and a
// real wait inside each 5m candle read so reads can overlap; timeline records 'read:SYMBOL' / 'call:method' in order.
export async function runScenario({live=false,management,postOnlyFill=false,cache=false,env:extra={},balance={equity:2000,available:1600},quietCoins=0,config:over={},readDelay=0,execOpts={}}={}){
 const clock={t:T0},calls=[],events=[],alerts=[],judged=[],timeline=[];
 const reads={now:0,max:0};
 const v=fakeVenue({mode:live?'LIVE':'TESTNET',postOnlyFill,clock});
 const env={SCALP_ZONE_SIGNALS:'off',SCALP_MIN_SCORE:'0',SCALP_BTC_GUARD:'off',
  SCALP_LADDER_STEPS:'2,2,4,6',SCALP_LIVE_LADDER_STEPS:'2,2,4,6',
  SCALP_LADDER_MAX_HOLD_MIN:'1440',SCALP_LADDER_FULL_STEP_MAX_HOLD_MIN:'480',
  SCALP_LADDER_FULL_STEP_FINAL_LINE_ROE_PCT:'75',SCALP_LIVE_FULL_STEP_FINAL_LINE_ROE_PCT:'75',
  SCALP_LADDER_PARTIAL_PCT:'30',SCALP_LIVE_LADDER_PARTIAL_PCT:'30',
  SCALP_LADDER_TRAIL_PCT:'0.5',SCALP_LIVE_LADDER_TRAIL_PCT:'0.5',...extra};
 const config=live?scalpLiveExecConfig({...env,SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_STOP_LOSS:'off'})
  :management==='CURRENT'?{...scalpExecConfig(env),management:'CURRENT',stopLossEnabled:true,scaleIn:false,highScoreSizeMult:1,riskPct:.5,makerEntry:false,makerExit:false,scaleInMinStepPct:0,profitOnlyTargetMarginPct:0,minProfitRoePct:10,partialTakeFrac:.5,earlyFallbackMin:15}
  :scalpExecConfig({...env,SCALP_STOP_LOSS:'off'});
 Object.assign(config,over);
 const quiet=Array.from({length:quietCoins},(_,i)=>`Q${String.fromCharCode(65+i)}USDT`);
 const flat=()=>[...Array.from({length:60},(_,i)=>{const t=(BUCKET-60+i)*I;return [t,'50','50.05','49.95','50','100',t+I-1,'5000']}),inProgress()];
 // The BingX stream-cache path (live scenario): the 60 closed candles from the cache, the candidate read again over REST.
 const base=crash(),pad=Array.from({length:5},(_,i)=>{const t=base[0][0]-(5-i)*I;return [t,'100','100.1','99.9','100','100']});
 const bx=bingxKlineRows([...pad,...base].map(r=>({time:r[0],open:r[1],high:r[2],low:r[3],close:r[4],volume:r[5]})),'5m');
 const ex=new ScalpExecutor({config,client:recorded(v.client,clock,calls,120,timeline),
  contracts:async()=>{clock.t+=20;return new Map([['SOLUSDT',SOL],...quiet.map(s=>[s,{...SOL,symbol:s,venueSymbol:s.replace('USDT','-USDT')}])])},
  tickers:async()=>[{symbol:'SOL-USDT',lastPrice:String(PX),quoteVolume:'50000000',priceChangePercent:'6'},...quiet.map((s,i)=>({symbol:s.replace('USDT','-USDT'),lastPrice:'50',quoteVolume:String(40000000-i*1000000),priceChangePercent:'0.1'}))],
  candles:async(s,iv,limit)=>{clock.t+=iv==='5m'?700:300;
   if(iv==='5m'){timeline.push('read:'+s);reads.now++;reads.max=Math.max(reads.max,reads.now);
    try{if(readDelay)await new Promise(r=>setTimeout(r,readDelay));if(quiet.includes(s))return flat()}finally{reads.now--}}
   if(iv==='5m')return cache?[...bx,bingxKlineRows([{time:BUCKET*I,open:'100',high:'100',low:'100',close:'100',volume:'1'}],'5m')[0]]:[...crash(),inProgress()];
   return iv==='1h'?hourly(T0):up4h(T0)},
  trendCandles:async()=>{clock.t+=300;return up4h(T0)},zoneCandles:async()=>[],
  priceOf:async()=>{clock.t+=60;return PX},markOf:async()=>PX,
  bookOf:async()=>{clock.t+=60;return {ok:true,bid:PX-.01,ask:PX+.01,mid:PX}},
  balance:async()=>{clock.t+=150;return {...balance}},
  orderflow:async()=>{timeline.push('orderflow');clock.t+=400;return null},
  checkCatalyst:async()=>{timeline.push('catalyst');clock.t+=50;return {checked:true,kind:'NEUTRAL',headlines:[]}},
  now:()=>clock.t,log:()=>{},onEvent:e=>events.push(e),
  onBarAlert:r=>alerts.push(r),onCacheJudge:e=>judged.push(e),
  ...(cache?{closedCandles:async()=>withCandleSource(bx,'BINGX_WS')}:{}),
  ...execOpts});
 ex.arm();
 const st=await ex.scan();
 await tick();await tick();
 return {ex,out:{calls,open:ex.store.open,sent:ex.store.sent,skips:ex.store.skips,signals:ex.signals(50),
  lastScan:Object.fromEntries(Object.entries(st).filter(([k])=>!['readMs','considerMs','candidates'].includes(k))),
  events,alerts,judged,clock:clock.t},timeline,maxReadsAtOnce:reads.max};
}
const run=o=>runScenario(o);
export const SCENARIOS=Object.freeze({
 testnetCurrentMarket:{management:'CURRENT'},
 // The testnet ladder's worst case is checked against the day-loss % (OPEN_RISK_LIMIT): 10 % on a $1,600 account lets it in.
 testnetLadderMaker:{management:'TRADER_LADDER',postOnlyFill:true,env:{SCALP_DAILY_LOSS_PCT:'10'},balance:{equity:1600,available:1600}},
 liveLadderCacheConfirm:{live:true,cache:true},
});
/** {name: {ex, out}}: out is JSON-safe. */
export async function runScenarioExecutors(){
 const res={};for(const [name,o] of Object.entries(SCENARIOS))res[name]=await run(o);return res;
}
/** What the entry did, for the baseline comparison: every venue call with its arguments in order, the ledger row's order
 * and sizing fields, the signal decision, the scan counts, the notices and alerts, and the clock (moved only by the fakes). */
export function decisionView(out){
 const o=withoutLatency(out);
 const pick=(x,keys)=>Object.fromEntries(keys.filter(k=>x?.[k]!==undefined).map(k=>[k,x[k]]));
 return {calls:o.calls,sent:o.sent,
  open:o.open.map(p=>({...pick(p,['id','symbol','venueSymbol','direction','status','mode','management','trigger','hedge','leverage','entry','checkedPrice','plannedEntry','stop','initialStop','targets','parts','qty','initialQty','filled','size','avg','riskUSD','marginUSD','capitalBasisUSD','executionMode','entryOrderId','createdAt','openedAt','deadline','hardStopPrice','stopOrderId','tpOrderIds','stopLossEnabled']),
   ladder:p.ladder?pick(p.ladder,['units','plannedUnits','unitMarginUSD','symbolCapUSD','capUSD','spacingPct','tpNetPct','reserveMarginUSD','reserveRiskUSD','filled','fills','lastFill','state']):null})),
  skips:o.skips.map(x=>[x.symbol,x.reason,x.detail??null]),
  signals:o.signals.map(x=>({...pick(x,['at','symbol','kind','direction','barAt','entered','reason','detail','plan']),score:x.score?.score??null})),
  lastScan:pick(o.lastScan,['at','bucket','checked','failed','signals','entered','error','barCloseAt','startedAt','finishedAt','durationMs','firstSignalLagMs','wsBars','restBars','confirmReads','confirmMismatched','confirmChanged','cacheNonCandidates','prefiltered']),
  events:o.events.map(e=>pick(e,['type','symbol','direction','entry','qty','leverage','executionMode','stop','targets'])),
  alerts:o.alerts,judged:o.judged,clock:o.clock};
}
/** {name: decisionView} — the object compared with tests/fixtures/scalp_latency_baseline.json (taken on the code before
 * the latency stamps). A deliberate change of the entry calls rewrites it: node tests/helpers/scalp_latency_scenarios.mjs --write */
export async function runScenarios(){
 const res=await runScenarioExecutors();
 return Object.fromEntries(Object.entries(res).map(([k,{out}])=>[k,decisionView(out)]));
}
if(process.argv.includes('--write')&&process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const file=fileURLToPath(new URL('../fixtures/scalp_latency_baseline.json',import.meta.url));
 fs.writeFileSync(file,JSON.stringify(await runScenarios(),null,1)+'\n');console.log('written',file);
}
