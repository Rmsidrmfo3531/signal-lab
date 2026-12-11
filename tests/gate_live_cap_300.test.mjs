import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {scalpGateExecConfig,gateScalpFiles,GATE_LIVE_CAPITAL_CAP_DEFAULT} from '../gateio_scalp_adapter.mjs';
import {SCALP_LIVE_CONFIRM_TOKEN} from '../scalp_executor.mjs';
import {planLadder} from '../scalp_ladder.mjs';

const LIVE={SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN};

test('Gate.io real-account scalp: $300 cap by default, SCALP_GATE_CAPITAL_CAP_USD changes it, 0 = no cap; testnet unchanged',()=>{
 assert.equal(GATE_LIVE_CAPITAL_CAP_DEFAULT,300);
 assert.equal(scalpGateExecConfig(LIVE).balanceCapUSD,300);
 assert.equal(scalpGateExecConfig({...LIVE,SCALP_GATE_CAPITAL_CAP_USD:'150'}).balanceCapUSD,150);
 assert.equal(scalpGateExecConfig({...LIVE,SCALP_GATE_CAPITAL_CAP_USD:'0'}).balanceCapUSD,0);
 // Per-coin 20 % / total 60 % stay as they were.
 const c=scalpGateExecConfig(LIVE);assert.equal(c.maxMarginPct,20);assert.equal(c.maxTotalMarginPct,60);
 // Testnet keeps its own cap (SCALP_BALANCE_CAP_USD, 0 when unset) and is not given the $300.
 assert.equal(scalpGateExecConfig({SCALP_GATE_MODE:'TESTNET'}).balanceCapUSD,0);
 assert.equal(scalpGateExecConfig({}).mode,'OFF');
});

test('Gate.io scalp files: LIVE has its own store, journal and signals; TESTNET keeps its names',()=>{
 assert.deepEqual(gateScalpFiles('TESTNET'),{fileName:'scalp-store-gate.json',journalFileName:'scalp-journal-gate.jsonl',signalsFileName:'scalp-signals-gate.jsonl'});
 const live=gateScalpFiles('LIVE');
 assert.deepEqual(live,{fileName:'scalp-store-gate-live.json',journalFileName:'scalp-journal-gate-live.jsonl',signalsFileName:'scalp-signals-gate-live.jsonl'});
 for(const k of Object.keys(live))assert.notEqual(live[k],gateScalpFiles('TESTNET')[k]);
 assert.equal(gateScalpFiles('OFF').fileName,'scalp-store-gate.json');
});

test('server: Gate.io files by mode, 긴급 정지 and the daily-loss breaker also stop the real-account Gate.io scalp',()=>{
 const srv=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(srv,/\.\.\.gateScalpFiles\(SCALP_GATE_EXEC\.mode\)/);
 assert.doesNotMatch(srv,/fileName:'scalp-store-gate\.json'/);
 // 긴급 정지: no longer testnet only.
 assert.match(srv,/scalpGateExec\?\.disarm\('KILL_SWITCH'\);return response\(res,200,st\)/);
 assert.doesNotMatch(srv,/SCALP_GATE_EXEC\.mode==='TESTNET'\)scalpGateExec\.disarm\('KILL_SWITCH'\)/);
 // The real-account daily-loss breaker: in a try (scalpGateExec is declared later in the file).
 assert.match(srv,/onTrip:[^\n]*try\{if\(scalpGateExec\?\.armed&&SCALP_GATE_EXEC\.mode==='LIVE'\)scalpGateExec\.disarm\('DAILY_LOSS_CIRCUIT_BREAKER'\)\}catch\{\}/);
});

test('ladder sizing on a small real account (per coin 20 %, cap share 0.8, steps 2/2/4/6, 10x): what $13 can and cannot enter',()=>{
 // One contract worth N USDT (price 1, step N); LONG may raise the first step to the venue minimum, the halved SHORT may not.
 const plan=(eq,N,{short=false}={})=>planLadder({symbolCapUSD:eq*.2*.8,maxCapUSD:eq*.2,roomUSD:eq*.6,leverage:10,price:1,quantityStep:N,minQty:N,
  sizeMult:short?.5:1,steps:[2,2,4,6],allowRaise:!short});
 assert.equal(plan(13,1).ok,true);assert.deepEqual(plan(13,1).units,[2,2,4,6]);
 assert.equal(plan(13,1,{short:true}).ok,true);
 assert.deepEqual(plan(13,10).units,[2,2]);                         // a $10 contract: entry + one add only
 assert.equal(plan(13,3,{short:true}).reason,'LADDER_BELOW_MINIMUM'); // skipped, not an order error
 assert.equal(plan(13,35).reason,'LADDER_BELOW_MINIMUM');
 assert.deepEqual(plan(50,10).units,[2,2,4,6]);
 assert.deepEqual(plan(100,10,{short:true}).units,[2,2,4,6]);
});
