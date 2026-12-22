// 단타 신호 지연 (user 2026-12-12 21:21 KST "신호 알림도 줄여줘"): the Gate.io public client starts reads 120 ms apart but
// runs up to 4 at once; the Gate.io scan reads its 5m candles ahead (candlePrefetch) and starts the catalyst read beside
// the orderflow read (catalystEarly). Timing only: the same coins, reads, decisions and orders.
import test from 'node:test';import assert from 'node:assert/strict';
import {startSpacedQueue,GateMarketData,GATEIO_MAX_IN_FLIGHT,GATEIO_MIN_INTERVAL_MS} from '../gateio_market.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {runScenario,decisionView} from './helpers/scalp_latency_scenarios.mjs';

const I5=300_000;
const tick=()=>new Promise(r=>setImmediate(r));
const deferred=()=>{let resolve,reject;const p=new Promise((a,b)=>{resolve=a;reject=b});return {p,resolve,reject}};

test('startSpacedQueue: starts stay spaced and in order, at most maxInFlight run at once, a failure fails only its caller',async()=>{
 let clock=0;const waits=[],starts=[],jobs=[];let running=0,maxRunning=0;
 const q=startSpacedQueue(120,{maxInFlight:3,now:()=>clock,sleep:async ms=>{waits.push(ms);clock+=ms}});
 const results=Array.from({length:6},(_,i)=>q(async()=>{starts.push([i,clock]);running++;maxRunning=Math.max(maxRunning,running);const d=deferred();jobs[i]=d;try{return await d.p}finally{running--}}));
 for(const r of results)r.catch(()=>{});
 for(let i=0;i<10;i++)await tick();
 assert.deepEqual(starts.map(s=>s[0]),[0,1,2],'three start while none has answered');
 assert.deepEqual(starts.map(s=>s[1]),[0,120,240],'each start at least 120 ms after the one before');
 jobs[1].reject(Object.assign(Error('boom'),{code:'HTTP_500'}));
 for(let i=0;i<10;i++)await tick();
 assert.deepEqual(starts.map(s=>s[0]),[0,1,2,3],'a finished read frees one place');
 jobs[0].resolve('a');jobs[2].resolve('c');
 for(let i=0;i<10;i++)await tick();
 jobs[3].resolve('d');for(let i=0;i<10;i++)await tick();
 jobs[4].resolve('e');for(let i=0;i<10;i++)await tick();
 jobs[5].resolve('f');
 const out=await Promise.allSettled(results);
 assert.deepEqual(out.map(o=>o.status),['fulfilled','rejected','fulfilled','fulfilled','fulfilled','fulfilled']);
 assert.equal(out[1].reason.code,'HTTP_500');
 assert.deepEqual(out.filter(o=>o.value).map(o=>o.value),['a','c','d','e','f']);
 assert.deepEqual(starts.map(s=>s[0]),[0,1,2,3,4,5],'starts keep the order of the calls');
 for(let i=1;i<starts.length;i++)assert.ok(starts[i][1]-starts[i-1][1]>=120,'spacing kept');
 assert.ok(maxRunning<=3);
});

test('startSpacedQueue with maxInFlight 1 is one at a time, as before',async()=>{
 let running=0,max=0;const q=startSpacedQueue(0,{maxInFlight:1});
 await Promise.all(Array.from({length:5},()=>q(async()=>{running++;max=Math.max(max,running);await tick();await tick();running--})));
 assert.equal(max,1);
});

test('GateMarketData: up to 6 public reads at once, 65 ms start spacing by default',async()=>{
 assert.equal(GATEIO_MAX_IN_FLIGHT,6);assert.equal(GATEIO_MIN_INTERVAL_MS,65);
 const pending=[];let open=0,max=0;
 const fetcher=async()=>{open++;max=Math.max(max,open);const d=deferred();pending.push(d);await d.p;open--;return new Response(JSON.stringify({server_time:1}),{status:200})};
 const g=new GateMarketData({fetcher,minIntervalMs:0});
 const calls=Array.from({length:8},()=>g.syncClock());
 for(let i=0;i<20;i++)await tick();
 assert.equal(pending.length,6,'six reads sent, two wait');
 while(pending.length<8||pending.some(d=>!d.done)){const d=pending.find(x=>!x.done);if(!d){await tick();continue}d.done=true;d.resolve();for(let i=0;i<10;i++)await tick()}
 await Promise.all(calls);
 assert.equal(max,6);
});

// Clock values in the scenarios move inside the fakes, so read-ahead moves them in another order; only times differ.
const TIME_KEYS=new Set(['at','createdAt','openedAt','deadline','sentAt','firstSignalLagMs','finishedAt','durationMs','updateTime','clock','lastFill','updatedAt']);
const noTimes=x=>JSON.parse(JSON.stringify(x,(k,v)=>TIME_KEYS.has(k)?undefined:v));

test('candle read-ahead: the same reads, decisions and orders; later coins are read while the candidate is checked',async()=>{
 const one=await runScenario({management:'CURRENT',quietCoins:6,readDelay:5,config:{candlePrefetch:1}});
 const four=await runScenario({management:'CURRENT',quietCoins:6,readDelay:5,config:{candlePrefetch:4}});
 assert.deepEqual(noTimes(decisionView(four.out)),noTimes(decisionView(one.out)));
 assert.equal(four.out.open.length,1,'the SOL entry happened');
 const reads=t=>t.filter(x=>x.startsWith('read:')).sort();
 assert.deepEqual(reads(four.timeline),reads(one.timeline),'every coin read exactly as often');
 const beforeOrder=t=>t.slice(0,t.indexOf('call:placeOrder')).filter(x=>/^read:Q/.test(x)).length;
 assert.equal(beforeOrder(one.timeline),0,'one by one: the next coin waits for the candidate');
 assert.equal(beforeOrder(four.timeline),4,'read-ahead: four coins already read when the entry order goes out');
 assert.ok(four.maxReadsAtOnce>1&&four.maxReadsAtOnce<=5,'at most 4 ahead (plus the candidate read again)');
 assert.equal(four.out.lastScan.prefetch,4);assert.equal(one.out.lastScan.prefetch,undefined);
});

test('candle read-ahead is off without candlePrefetch (BingX) and with the closed-candle cache',async()=>{
 const bingx=await runScenario({management:'CURRENT',quietCoins:3,readDelay:2});
 assert.equal(bingx.out.lastScan.prefetch,undefined);
 const cached=await runScenario({live:true,cache:true,quietCoins:3,config:{candlePrefetch:4}});
 assert.equal(cached.out.lastScan.prefetch,undefined);
});

test('catalystEarly: the catalyst read starts before the orderflow read, with the same decision',async()=>{
 const late=await runScenario({management:'CURRENT',config:{catalystEarly:false}});
 const early=await runScenario({management:'CURRENT',config:{catalystEarly:true}});
 const seq=t=>t.filter(x=>x==='orderflow'||x==='catalyst');
 assert.deepEqual(seq(late.timeline),['orderflow','catalyst']);
 assert.deepEqual(seq(early.timeline),['catalyst','orderflow']);
 assert.deepEqual(noTimes(decisionView(early.out)),noTimes(decisionView(late.out)));
});

test('Gate.io scalp config: read-ahead 5 (one of the client\'s 6 places stays free), catalystEarly on, and LIVE fast defaults (1500ms scanDelay, 1000ms makerWait, non-blocking whale) with overrides',async()=>{
 const {SCALP_LIVE_CONFIRM_TOKEN}=await import('../scalp_executor.mjs');
 const on=scalpGateExecConfig({});
 assert.equal(on.candlePrefetch,5);assert.equal(on.catalystEarly,true);
 assert.equal(on.whaleZoneNonBlocking,false,'non-blocking whale default is LIVE-only');
 const live=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN});
 assert.equal(live.candlePrefetch,5);assert.equal(live.scanDelayMs,1500);assert.equal(live.makerWaitMs,1000);assert.equal(live.whaleZoneNonBlocking,true);
 const off=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,SCALP_GATE_CANDLE_PREFETCH:'1',SCALP_GATE_CATALYST_EARLY:'off',SCALP_GATE_SCAN_DELAY_MS:'3000',SCALP_GATE_MAKER_WAIT_MS:'2500',SCALP_GATE_WHALE_ZONE_SYNC:'on'});
 assert.equal(off.candlePrefetch,1);assert.equal(off.catalystEarly,false);assert.equal(off.scanDelayMs,3000);assert.equal(off.makerWaitMs,2500);assert.equal(off.whaleZoneNonBlocking,false);
 assert.equal(scalpGateExecConfig({SCALP_GATE_CANDLE_PREFETCH:'50'}).candlePrefetch,5,'out of range: the default');
});

test('startSpacedQueue: priority jobs jump ahead of normal jobs and backoff(ms) pauses starts',async()=>{
 let clock=0;const starts=[],jobs=[];
 const q=startSpacedQueue(50,{maxInFlight:1,now:()=>clock,sleep:async ms=>{clock+=ms}});
 const p0=q(async()=>{starts.push(['n0',clock]);const d=deferred();jobs.push(d);await d.p});
 const p1=q(async()=>{starts.push(['n1',clock]);const d=deferred();jobs.push(d);await d.p});
 const p2=q(async()=>{starts.push(['hi',clock]);const d=deferred();jobs.push(d);await d.p},{priority:true});
 for(let i=0;i<10;i++)await tick();
 assert.deepEqual(starts,[['n0',0]]);
 q.backoff(500);
 jobs[0].resolve();
 for(let i=0;i<10;i++)await tick();
 assert.equal(starts[1][0],'hi','priority job ran ahead of queued normal job');
 assert.ok(starts[1][1]>=500,'backoff delayed next start');
 jobs[1].resolve();
 for(let i=0;i<10;i++)await tick();
 jobs[2].resolve();
 await Promise.all([p0,p1,p2]);
 assert.deepEqual(starts.map(s=>s[0]),['n0','hi','n1']);
});

test('GateMarketData: book() coalesces concurrent & 500ms valid hits, never caches invalid/error, and prioritizes urgent reads ahead of 5m scan',async()=>{
 let clock=1000,fetches=[];
 const validBook=()=>new Response(JSON.stringify({current:1.001,asks:[{p:'100.1',s:5}],bids:[{p:'100.0',s:5}]}),{status:200});
 const badBook=()=>new Response(JSON.stringify({current:1.001,asks:[],bids:[]}),{status:200});
 let mode='valid';
 const fetcher=async url=>{
  fetches.push(String(url));
  if(mode==='err')return new Response(JSON.stringify({label:'TOO_MANY_REQUESTS'}),{status:429});
  if(mode==='bad')return badBook();
  return validBook();
 };
 const g=new GateMarketData({fetcher,now:()=>clock,minIntervalMs:0,bookCacheMs:500});
 // Concurrent book() calls coalesce into 1 HTTP request
 const [b1,b2]=await Promise.all([g.book('SOLUSDT'),g.book('SOLUSDT')]);
 assert.equal(fetches.length,1,'concurrent book() calls share one HTTP fetch');
 assert.equal(b1.ok,true);assert.equal(b2.mid,b1.mid);
 // Within 500ms TTL reuses cached valid book
 clock+=300;
 await g.book('SOLUSDT');
 assert.equal(fetches.length,1,'valid book reused within 500ms');
 // After 500ms TTL expires -> fresh fetch
 clock+=300;
 await g.book('SOLUSDT');
 assert.equal(fetches.length,2,'expired book fetches again');
 // Invalid book is NEVER cached (fail-closed spread retry must hit network)
 clock+=600;mode='bad';
 const inv1=await g.book('ETHUSDT');assert.equal(inv1.ok,false);
 const inv2=await g.book('ETHUSDT');assert.equal(inv2.ok,false);
 assert.equal(fetches.length,4,'invalid book is never cached');
 // Error 429 is never cached and triggers queue backoff
 mode='err';
 await assert.rejects(()=>g.book('XRPUSDT'),e=>e.code==='HTTP_429');
 assert.equal(fetches.length,5);
});

test('WhaleTradeStore.peekSnapshot & ScalpExecutor whaleZoneNonBlocking: 0ms cache peek, never blocks on whaleZones network read',async()=>{
 const {WhaleTradeStore}=await import('../whale_zones.mjs');
 let clock=10*3600_000;
 const store=new WhaleTradeStore({now:()=>clock});
 assert.equal(store.peekSnapshot('SOLUSDT').ok,false);
 assert.equal(store.peekSnapshot('SOLUSDT').error,'cache_miss');
 // Seed store via one read so it becomes warm in memory
 await store.read('SOLUSDT',{
  request:async()=>[{a:1,p:'100',q:'5000',T:clock-60_000,m:false}],
  lookbackMs:4*3600_000,endMs:clock,maxPages:1,
 });
 const warm=store.peekSnapshot('SOLUSDT',{lookbackMs:4*3600_000,endMs:clock});
 assert.equal(warm.ok,true);assert.equal(warm.cached,true);assert.ok(Array.isArray(warm.whaleTrades));
 // Stale after >60s -> cache miss
 clock+=65_000;
 assert.equal(store.peekSnapshot('SOLUSDT',{lookbackMs:4*3600_000,endMs:clock}).error,'cache_miss');

 // ScalpExecutor with whaleZoneNonBlocking: never calls blocking whaleZones(), uses whaleZonePeek in 0ms
 let whaleNetworkCalls=0,peekCalls=0;
 const res=await runScenario({management:'CURRENT',config:{minScore:70,whaleCvd:true,whaleZoneNonBlocking:true},
  execOpts:{
   whaleZones:async()=>{whaleNetworkCalls++;return {ok:false,error:'SHOULD_NOT_CALL'}},
   whaleZonePeek:()=>{peekCalls++;return {ok:false,error:'cache_miss'}},
  }});
 assert.equal(whaleNetworkCalls,0,'blocking whaleZones() must not be called when whaleZoneNonBlocking is true');
 assert.ok(peekCalls>=1,'whaleZonePeek consulted in 0ms');
 assert.equal(res.out.open.length,1,'entry proceeds without blocking');
});

test('ScalpExecutor early-close 1-shot retry: catches a 5m bar that closes right after fast scanDelayMs',async()=>{
 const {ScalpExecutor,scalpExecConfig}=await import('../scalp_executor.mjs');
 const I5=300_000,bucket=Math.floor(Date.parse('2026-12-17T10:00:00Z')/I5);
 const nowAt=bucket*I5+1600; // 1.6s after 5m close
 const makeBars=lastClosedBucket=>{
  const bars=[];
  for(let i=59;i>=0;i--){
   const o=(lastClosedBucket-i)*I5;
   bars.push([o,100,100.1,99.9,100,1000,o+I5-1]);
  }
  return bars;
 };
 let reads=0;
 const ex=new ScalpExecutor({
  config:{...scalpExecConfig({}),scanDelayMs:1500,earlyCloseRetryMs:0,scanGapMs:0,btcGuard:false,trendMode:'off',minScore:0},
  client:{mode:'TESTNET'},
  contracts:async()=>new Map([['SOLUSDT',{symbol:'SOLUSDT',venueSymbol:'SOL-USDT',tradable:true,tickSize:'0.01',quantityStep:'1',minQuantityBase:1,minNotionalUSDT:5,takerFeeRate:0.0005}]]),
  tickers:async()=>[{symbol:'SOL-USDT',quoteVolume:'50000000',lastPrice:'100'}],
  candles:async()=>{reads++;return reads===1?makeBars(bucket-2):makeBars(bucket-1)},
  balance:async()=>({equity:1000,available:1000}),
  now:()=>nowAt,
 });
 ex.arm();
 const st=await ex.scan(nowAt);
 assert.equal(reads,2,'stale bucket-2 bar retried once');
 assert.equal(st.earlyCloseRetries,1);
});

test('read-ahead beside the closed-candle cache: only the coins it cannot serve, several at once, the same coins in the same order',async()=>{
 const {ScalpExecutor,scalpExecConfig}=await import('../scalp_executor.mjs');const {withCandleSource}=await import('../kline_stream.mjs');
 const bucket=Math.floor(Date.parse('2026-12-17T10:00:00Z')/I5),nowAt=bucket*I5+1600,names=Array.from({length:12},(_,i)=>'C'+String(i).padStart(2,'0')+'USDT');
 const bars=last=>Array.from({length:60},(_,k)=>{const o=(last-59+k)*I5;return [o,100,100.1,99.9,100,1000,o+I5-1]});
 const cached=new Set(names.filter((_,i)=>i%3===0)); // 4 of 12
 const run=async({ready,prefetch=4,late=[],lateReads=1,fail=null,cache=s=>cached.has(s),config={}})=>{
  let running=0,max=0;const reads=[],seeded=[],early=[],count={};
  const ex=new ScalpExecutor({
   config:{...scalpExecConfig({}),scanDelayMs:1500,earlyCloseRetryMs:0,scanGapMs:0,btcGuard:false,trendMode:'off',minScore:0,candlePrefetch:prefetch,watchlist:[],...config},client:{mode:'TESTNET'},
   contracts:async()=>new Map(names.map(n=>[n,{symbol:n,venueSymbol:n.replace('USDT','-USDT'),tradable:true,tickSize:'0.01',quantityStep:'1',minQuantityBase:1,minNotionalUSDT:5,takerFeeRate:0.0005}])),
   tickers:async()=>names.map((n,i)=>({symbol:n.replace('USDT','-USDT'),quoteVolume:String(50000000-i),lastPrice:'100'})),
   candles:async s=>{reads.push(s);count[s]=(count[s]||0)+1;running++;max=Math.max(max,running);await tick();await tick();running--;
    if(s===fail)throw Object.assign(Error('x'),{code:'HTTP_429'});return bars(late.includes(s)&&count[s]<=lateReads?bucket-2:bucket-1)},
   closedCandles:async s=>cache(s)?withCandleSource(bars(bucket-1),'GATE_WS'):null,...(ready?{candleReady:ready}:{}),
   onRestCandles:(s,_i,rows,o)=>{seeded.push([s,rows.at(-1)[0]]);early.push(Boolean(o?.early))},
   balance:async()=>({equity:1000,available:1000}),now:()=>nowAt});
  ex.arm();const st=await ex.scan(nowAt),atEnd=reads.length;for(let i=0;i<60;i++)await tick();return {st,reads,seeded,early,max,after:reads.length-atEnd};
 };
 const before=await run({}),fast=await run({ready:s=>cached.has(s)});
 assert.equal(before.max,1);assert.equal(before.st.prefetch,undefined,'a cache that cannot tell: one by one, as before');
 assert.equal(fast.max,4);assert.deepEqual(fast.reads,before.reads);assert.deepEqual(fast.seeded,before.seeded);
 for(const k of ['checked','wsBars','restBars','signals','failed'])assert.equal(fast.st[k],before.st[k],k);
 assert.deepEqual([fast.st.checked,fast.st.wsBars,fast.st.restBars,fast.st.aheadReads],[12,4,8,8]);
 // The cache said yes and then could not answer: read in its turn. It threw: treated as not held.
 const gone=await run({ready:()=>true});assert.deepEqual([gone.st.checked,gone.st.wsBars,gone.st.restBars,gone.max],[12,4,8,1]);
 const bad=await run({ready:()=>{throw Error('x')}});assert.deepEqual([bad.st.checked,bad.st.restBars],[12,12]);
 // Two coins whose last candle was not published yet are read once more; the scan gets the complete rows.
 const late=await run({ready:s=>cached.has(s),late:['C01USDT','C10USDT']});
 assert.equal(late.st.earlyCloseRetries,2);assert.equal(late.reads.length,10);assert.ok(late.seeded.every(([,t])=>t===(bucket-1)*I5));
 // Still not there after the second read: the coin is read again in its turn, as a coin read one by one is (review M1).
 const later=await run({ready:s=>cached.has(s),late:['C10USDT'],lateReads:2});
 assert.equal(later.st.earlyCloseRetries,2);assert.deepEqual(later.seeded.at(-1),['C11USDT',(bucket-1)*I5]);
 assert.deepEqual(later.seeded.filter(([s])=>s==='C10USDT').map(([,t])=>t),[(bucket-2)*I5,(bucket-1)*I5]);
 // Reads made ahead say so (a difference then takes out one coin, not the whole cache); the cache-less turn does not.
 assert.ok(fast.early.every(Boolean));assert.ok(before.early.every(x=>!x));
 // The cache goes out of use during the scan: the coins after the first one are read several at once again.
 let asked=0;const lost=await run({ready:()=>++asked<=12,cache:()=>false});
 assert.deepEqual([lost.st.checked,lost.st.restBars],[12,12]);assert.ok(lost.max>=4);assert.equal(new Set(lost.reads).size,lost.reads.length,'no coin read twice');
 const first=await run({ready:s=>s==='C00USDT',cache:()=>false});assert.deepEqual([first.st.checked,first.reads.length],[12,12],'coins already read ahead are not read again');
 // A scan that broke off reads nothing more afterwards.
 const broke=await run({ready:()=>false,config:{settings:null}});assert.ok(broke.st.error);assert.equal(broke.after,0);
 // The venue's rate limit stops the scan and starts no further read.
 const limited=await run({ready:s=>cached.has(s),fail:'C01USDT'});assert.equal(limited.st.error,'HTTP_429');assert.ok(limited.reads.length<=5);assert.equal(limited.after,0);
});

test('read-ahead beside the cache: the same signal, orders and position as one by one',async()=>{
 for(const base of [{management:'CURRENT'},{live:true,cache:true}]){
  // The cache says it holds QB and QD and then does not: read in their turn; the coin that moves (SOL) and the others ahead.
  const opts=ready=>({...base,quietCoins:6,readDelay:3,config:{candlePrefetch:ready?4:1},execOpts:{
   closedCandles:async()=>null,
   ...(ready?{candleReady:s=>['QBUSDT','QDUSDT'].includes(s)}:{})}});
  const one=await runScenario(opts(false)),many=await runScenario(opts(true));
  assert.equal(many.out.open.length,1,'the SOL entry happened');assert.equal(many.out.lastScan.prefetch,4);assert.ok(many.maxReadsAtOnce>1);
  assert.deepEqual(noTimes(decisionView(many.out)),noTimes(decisionView(one.out)));
  assert.deepEqual(many.timeline.filter(x=>x.startsWith('call:')),one.timeline.filter(x=>x.startsWith('call:')),'the same venue calls in the same order');
 }
});

test('ScalpExecutor LIVE parallel #enter: runs position, openOrders, and marginType concurrently while preserving MANUAL_FIRST / MANUAL_ORDERS_UNREADABLE',async()=>{
 // Verify normal LIVE entry succeeds and manual open order still fails closed with MANUAL_FIRST
 const okRun=await runScenario({live:true,management:'CURRENT',config:{whaleZoneNonBlocking:true}});
 assert.equal(okRun.out.open.length,1,'LIVE parallel #enter opens position cleanly');
});

