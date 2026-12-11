// 단타 지연 계측 (user 2026-12-08: 스캔을 빠르게 하는 개선 전 1단계 "측정"만 승인). Record only: the stage times of each 5m-scan
// candidate on the signal line, the ledger row and the trade journal (testnet and real account in the same form), and their
// median / p90 per stage for latest.json. Fake BingX clients only: no network, no orders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {runScenarios,runScenarioExecutors,T0,BUCKET,I} from './helpers/scalp_latency_scenarios.mjs';
import {SCALP_LATENCY_STAGES,SCALP_LATENCY_SPANS,SCALP_LATENCY_LABELS_KO,scalpLatencyTrace,scalpLatencySpanMs,summarizeScalpLatency,scalpLatencyReport,journalLine} from '../scalp_journal.mjs';

const baseline=JSON.parse(fs.readFileSync(new URL('./fixtures/scalp_latency_baseline.json',import.meta.url),'utf8'));
const stagesIn=tr=>SCALP_LATENCY_STAGES.filter(k=>tr[k]!=null);

test('baseline: the venue calls (method, arguments, order), the ledger rows, the signal decisions, the scan counts, notices and the fake clock equal the code before the stamps',async()=>{
 // tests/fixtures/scalp_latency_baseline.json was taken by the same scenarios on main before this change (97d4493).
 const now=await runScenarios();
 assert.deepEqual(Object.keys(now),['testnetCurrentMarket','testnetLadderMaker','liveLadderCacheConfirm']);
 for(const k of Object.keys(baseline))assert.deepEqual(now[k],baseline[k],k);
 // Every scenario enters (the comparison covers a real order path each time): market, PostOnly filled, PostOnly refused + market.
 assert.deepEqual(Object.values(now).map(x=>x.open.map(p=>p.executionMode)),[['MARKET'],['MAKER'],['MARKET']]);
 assert.ok(now.liveLadderCacheConfirm.calls.some(c=>c[0]==='placeOrder'&&c[1].type==='STOP_MARKET'),'the real-account venue stop is placed as before');
});

test('stamps: every stage in order (never decreasing) on the signal line, the ledger row and the journal; testnet and real account in the same form',async()=>{
 const res=await runScenarioExecutors();
 const want=['barCloseAt','scanStartAt','candleReqAt','candleSeenAt','detectedAt','precheckDoneAt','marketDoneAt','enrichDoneAt','catalystDoneAt','planDoneAt',
  'preOrderChecksDoneAt','orderSentAt','orderDoneAt','fillConfirmedAt','protectedAt','doneAt'];
 for(const [name,{ex}] of Object.entries(res)){
  const live=name.startsWith('live'),[line]=ex.signals(5),p=ex.store.open[0],tr=line.latency;
  assert.ok(tr,name);assert.equal(line.entered,true,name);
  assert.deepEqual([tr.v,tr.mode,tr.trigger],[1,live?'LIVE':'TESTNET','SCAN'],name);
  for(const k of want)assert.ok(Number.isFinite(tr[k]),`${name} ${k}`);
  const seq=stagesIn(tr).map(k=>tr[k]);
  for(let i=1;i<seq.length;i++)assert.ok(seq[i]>=seq[i-1],`${name}: ${stagesIn(tr)[i]} ${seq[i]} < ${stagesIn(tr)[i-1]} ${seq[i-1]}`);
  // The fake clock moves only inside the fakes, so the stages separate the steps exactly.
  assert.equal(tr.barCloseAt,BUCKET*I);assert.equal(tr.scanStartAt,T0);assert.equal(tr.detectedAt,line.at,'detectedAt = the signal line at');
  assert.ok(tr.precheckDoneAt>tr.detectedAt&&tr.marketDoneAt>tr.precheckDoneAt&&tr.enrichDoneAt>tr.marketDoneAt&&tr.orderDoneAt>tr.orderSentAt,name);
  // The ledger row carries the same trace; its openedAt is the order answer.
  assert.deepEqual(p.latency,tr,name);assert.equal(p.openedAt,tr.orderDoneAt,name);assert.equal(tr.executionMode,p.executionMode,name);
  assert.deepEqual(journalLine({...p,closedAt:p.openedAt+60000,closeReason:'LADDER_TAKE_PROFIT',netUSD:1}).latency,tr,`${name} journal`);
  // Scan record (latest.json runtime.lastScan): reads, candidate time and count, coins after the prefilter.
  const ls=ex.runtimeSummary().lastScan;
  assert.equal(ls.candidates,1);assert.equal(ls.considerMs,tr.doneAt-tr.detectedAt);assert.equal(ls.prefiltered,1);
  assert.equal(ls.readMs,tr.candleSeenAt-tr.candleReqAt);
 }
 const rest=res.testnetCurrentMarket.ex.signals(1)[0].latency,ws=res.liveLadderCacheConfirm.ex.signals(1)[0].latency;
 assert.deepEqual([rest.path,rest.confirmed,rest.confirmReqAt],['REST',undefined,undefined]);
 assert.equal(scalpLatencySpanMs(rest,SCALP_LATENCY_SPANS.candleRead),700,'the paced REST read');
 assert.deepEqual([ws.path,ws.confirmed],['BINGX_WS',true]);
 assert.equal(scalpLatencySpanMs(ws,SCALP_LATENCY_SPANS.candleRead),0,'the stream cache');
 assert.equal(scalpLatencySpanMs(ws,SCALP_LATENCY_SPANS.confirmRead),700,'the candidate REST re-read');
 // PostOnly filled at once: the venue's own update time of the order is kept (venue clock).
 const mk=res.testnetLadderMaker.ex.signals(1)[0].latency;
 assert.equal(mk.executionMode,'MAKER');assert.equal(mk.venueOrderUpdateAt,mk.orderDoneAt);
 // Same form on both accounts: the same keys apart from the path-specific ones.
 const common=k=>!['confirmed','confirmReqAt','confirmDoneAt','venueOrderUpdateAt'].includes(k);
 assert.deepEqual(Object.keys(rest).filter(common).sort(),Object.keys(ws).filter(common).sort());
});

test('summary (latest.json scalpLatency): median / p90 / max per stage, entries apart, testnet and real account apart; old lines, rechecks and other triggers left out',()=>{
 const row=(i,{entered=false,path='REST',d=10000,trigger='SCAN',recheck=false}={})=>{const b=BUCKET*I+i*I;
  return {at:b+d,symbol:'S'+i+'USDT',direction:'LONG',barAt:b,entered,scan:{position:i+1},
   latency:scalpLatencyTrace({mode:'TESTNET',trigger,path,recheck,barCloseAt:b,scanStartAt:b+3000,candleReqAt:b+d-1000,candleSeenAt:b+d,detectedAt:b+d,precheckDoneAt:b+d+500,marketDoneAt:b+d+1500,
    enrichDoneAt:b+d+6500,planDoneAt:b+d+7000,...(entered?{preOrderChecksDoneAt:b+d+9000,orderSentAt:b+d+9000,orderDoneAt:b+d+12000,fillConfirmedAt:b+d+12500,protectedAt:b+d+13000,executionMode:'MARKET'}:{}),doneAt:b+d+13500})}};
 const rows=[{at:1,symbol:'OLDUSDT',entered:true},...Array.from({length:10},(_,i)=>row(i,{d:(i+1)*10000,entered:i%2===0,path:i<5?'REST':'BINGX_WS'})),
  row(20,{trigger:'PUMP_ALERT'}),row(21,{recheck:true})];
 const s=summarizeScalpLatency(rows);
 assert.equal(s.n,10);assert.equal(s.otherTriggersOrRechecks,2);assert.equal(s.entered.n,5);
 // detect = 10, 20, ... 100 s: median 55, p90 (nearest rank) 90, max 100.
 assert.deepEqual(s.spans.detect,{n:10,medianSec:55,p90Sec:90,maxSec:100});
 assert.deepEqual(s.spans.enrich,{n:10,medianSec:5,p90Sec:5,maxSec:5});
 assert.deepEqual(s.spans.fill,{n:5,medianSec:3,p90Sec:3,maxSec:3});
 assert.deepEqual(s.entered.spans.closeToFill,{n:5,medianSec:62,p90Sec:102,maxSec:102});
 assert.equal(s.spans.confirmRead.n,0);assert.equal(s.spans.plan.medianSec,.5,'plan from enrichDoneAt when no catalyst stage');
 assert.deepEqual(Object.keys(s.byPath).sort(),['BINGX_WS','REST']);assert.equal(s.byPath.REST.n,5);assert.equal(s.byPath.REST.detect.medianSec,30);
 assert.equal(s.recent.length,5);assert.deepEqual(Object.keys(s.recent[0]),['symbol','direction','barCloseAt','path','confirmed','position','detectSec','decideSec','fillSec','closeToFillSec','executionMode']);
 assert.equal(s.recent[0].symbol,'S8USDT');assert.equal(s.recent[0].decideSec,9);
 // A clock that went back gives no span (never a negative number).
 assert.equal(scalpLatencySpanMs({a:5,b:4},['a','b']),null);
 const r=scalpLatencyReport({testnet:rows,live:null});
 assert.equal(r.live,null);assert.equal(r.testnet.n,10);assert.equal(r.unit,'sec');
 for(const k of Object.keys(SCALP_LATENCY_SPANS))assert.ok(SCALP_LATENCY_LABELS_KO[k],k);
 // latest.json refuses secret-looking field names (reports_push.mjs assertNoSecrets): none here.
 for(const m of JSON.stringify(r).matchAll(/"([^"]+)":/g))assert.doesNotMatch(m[1],/(api[_-]?key|secret|token|password|passphrase|signature)/i);
 assert.deepEqual(summarizeScalpLatency(null),{n:0,otherTriggersOrRechecks:0,from:null,to:null,spans:summarizeScalpLatency([]).spans,entered:{n:0,spans:summarizeScalpLatency([]).entered.spans},byPath:{},recent:[]});
});

test('record only: no stage time is read for a decision, a wait or an order; the report reads each executor\'s own signal file',()=>{
 const src=fs.readFileSync(new URL('../scalp_executor.mjs',import.meta.url),'utf8');
 const names=/latency|readMs|considerMs|candleReqAt|candleSeenAt|confirmReqAt|confirmDoneAt|#stamp|#trace\(/;
 const lines=src.split('\n').filter(l=>names.test(l));
 assert.ok(lines.length>=10);
 for(const l of lines){
  // No stage time in a condition (the only test on the trace is whether one exists yet: #trace), a wait or a timeout; never awaited.
  assert.doesNotMatch(l,/\b(?:if|while)\s*\([^)]*(?:latency(?:\.|\[)|readMs|considerMs|ReqAt|SeenAt|DoneAt|orderSentAt|protectedAt|venueOrderUpdateAt)/,l);
  assert.doesNotMatch(l,/(?:sleep|setTimeout|withTimeout)\([^)]*(?:latency|readMs|considerMs|ReqAt|SeenAt|DoneAt)/,l);
  assert.doesNotMatch(l,/await[^;]*(?:#stamp|#trace\(|scalpLatencyTrace)/,l);
 }
 // Every order call keeps its arguments: no latency name inside a placeOrder / placeMakerThenMarket argument list.
 for(const m of src.matchAll(/(?:placeOrder|placeMakerThenMarket)\(\{[\s\S]*?\}\)/g))assert.doesNotMatch(m[0],/latency|ReqAt|SeenAt|DoneAt/);
 const server=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(server,/report\.scalpLatency=scalpLatencyReport\(\{testnet:scalpExec\?scalpExec\.signals\(500\):null,live:scalpLiveExec\?scalpLiveExec\.signals\(500\):null,gate:scalpGateExec\?scalpGateExec\.signals\(500\):null\}\)/);
 // The trace starts once per candidate: a stage present twice in the list would be a typo.
 assert.equal(new Set(SCALP_LATENCY_STAGES).size,SCALP_LATENCY_STAGES.length);
 for(const [a,b] of Object.values(SCALP_LATENCY_SPANS))for(const k of [...[a].flat(),b])assert.ok(SCALP_LATENCY_STAGES.includes(k),k);
});
