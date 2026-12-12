// 단타 신호 지연 (user 2026-12-12 21:21 KST "신호 알림도 줄여줘"): the Gate.io public client starts reads 120 ms apart but
// runs up to 4 at once; the Gate.io scan reads its 5m candles ahead (candlePrefetch) and starts the catalyst read beside
// the orderflow read (catalystEarly). Timing only: the same coins, reads, decisions and orders.
import test from 'node:test';import assert from 'node:assert/strict';
import {startSpacedQueue,GateMarketData,GATEIO_MAX_IN_FLIGHT,GATEIO_MIN_INTERVAL_MS} from '../gateio_market.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {runScenario,decisionView} from './helpers/scalp_latency_scenarios.mjs';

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

test('GateMarketData: up to 4 public reads at once, 120 ms start spacing by default',async()=>{
 assert.equal(GATEIO_MAX_IN_FLIGHT,4);assert.equal(GATEIO_MIN_INTERVAL_MS,120);
 const pending=[];let open=0,max=0;
 const fetcher=async()=>{open++;max=Math.max(max,open);const d=deferred();pending.push(d);await d.p;open--;return new Response(JSON.stringify({server_time:1}),{status:200})};
 const g=new GateMarketData({fetcher,minIntervalMs:0});
 const calls=Array.from({length:6},()=>g.syncClock());
 for(let i=0;i<20;i++)await tick();
 assert.equal(pending.length,4,'four reads sent, two wait');
 while(pending.length<6||pending.some(d=>!d.done)){const d=pending.find(x=>!x.done);if(!d){await tick();continue}d.done=true;d.resolve();for(let i=0;i<10;i++)await tick()}
 await Promise.all(calls);
 assert.equal(max,4);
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

test('Gate.io scalp config: read-ahead 4 and catalystEarly on by default, each with its own off switch',()=>{
 const on=scalpGateExecConfig({});
 assert.equal(on.candlePrefetch,4);assert.equal(on.catalystEarly,true);
 const off=scalpGateExecConfig({SCALP_GATE_CANDLE_PREFETCH:'1',SCALP_GATE_CATALYST_EARLY:'off'});
 assert.equal(off.candlePrefetch,1);assert.equal(off.catalystEarly,false);
 assert.equal(scalpGateExecConfig({SCALP_GATE_CANDLE_PREFETCH:'50'}).candlePrefetch,4,'out of range: the default');
});
