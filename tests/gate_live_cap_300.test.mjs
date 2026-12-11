import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {scalpGateExecConfig,gateScalpFiles,GATE_LIVE_CAPITAL_CAP_DEFAULT} from '../gateio_scalp_adapter.mjs';
import {ScalpExecutor,SCALP_LIVE_CONFIRM_TOKEN} from '../scalp_executor.mjs';
import {gateManualMaxMarginUSD,GATE_MANUAL_MAX_MARGIN_DEFAULT} from '../gate_manual_trade.mjs';
import {planLadder} from '../scalp_ladder.mjs';

const LIVE={SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN};

test('Gate.io real-account scalp: never a cap on the balance (whole available balance, compounding), even with SCALP_GATE_CAPITAL_CAP_USD in .env; testnet removed',()=>{
 assert.equal(GATE_LIVE_CAPITAL_CAP_DEFAULT,0);
 assert.equal(scalpGateExecConfig(LIVE).balanceCapUSD,0);
 // "상한만 풀고 한도 유지" (2026-12-11): a leftover cap line no longer caps the real account.
 assert.equal(scalpGateExecConfig({...LIVE,SCALP_GATE_CAPITAL_CAP_USD:'300'}).balanceCapUSD,0);
 assert.equal(scalpGateExecConfig({...LIVE,SCALP_GATE_CAPITAL_CAP_USD:'150'}).balanceCapUSD,0);
 const kept=scalpGateExecConfig({...LIVE,SCALP_GATE_CAPITAL_CAP_USD:'300'});assert.equal(kept.maxOpen,3);
 assert.equal(scalpGateExecConfig({...LIVE,SCALP_GATE_CAPITAL_CAP_USD:'0'}).balanceCapUSD,0);
 // Per-coin 20 % / total 60 % stay as they were.
 const c=scalpGateExecConfig(LIVE);assert.equal(c.maxMarginPct,20);assert.equal(c.maxTotalMarginPct,60);
 // The Gate testnet is gone: TESTNET in .env now leaves the Gate scalp off.
 assert.equal(scalpGateExecConfig({SCALP_GATE_MODE:'TESTNET'}).mode,'OFF');
 assert.equal(scalpGateExecConfig({}).mode,'OFF');
});

test('Gate.io scalp files: always the real-account store, journal and signals',()=>{
 const live=gateScalpFiles('LIVE');
 assert.deepEqual(live,{fileName:'scalp-store-gate-live.json',journalFileName:'scalp-journal-gate-live.jsonl',signalsFileName:'scalp-signals-gate-live.jsonl'});
 assert.deepEqual(gateScalpFiles('OFF'),live);
 assert.deepEqual(gateScalpFiles('TESTNET'),live);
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

test('Gate.io real-account scalp compounds: sizing follows the whole live available balance as it grows and shrinks',async()=>{
 const cfg=scalpGateExecConfig(LIVE);
 assert.equal(cfg.capitalBasis,'AVAILABLE');assert.equal(cfg.balanceCapUSD,0);
 let bal={equity:1650,available:1600},t=1_700_000_000_000;
 const ex=new ScalpExecutor({config:cfg,client:{mode:'LIVE'},balance:async()=>bal,now:()=>t,log:()=>{}});
 assert.equal(ex.status().settings.balanceCapUSD,null);
 await ex.liveStatus();
 assert.equal(ex.funds.equity,1600);assert.equal(ex.funds.accountEquity,1650);
 // Per coin: 1600 x 20 % x 0.8 = $256 (a short x0.5 = $128); first ladder step 2/14 of it.
 const coin=eq=>eq*cfg.maxMarginPct/100*cfg.ladderCapShare;
 assert.equal(+coin(ex.funds.equity).toFixed(2),256);
 assert.equal(+(coin(ex.funds.equity)*2/14).toFixed(2),36.57);
 // Profit raises the basis, a loss lowers it.
 t+=20_000;bal={equity:2100,available:2000};await ex.liveStatus();assert.equal(ex.funds.equity,2000);
 t+=20_000;bal={equity:1300,available:1200};await ex.liveStatus();assert.equal(ex.funds.equity,1200);
 // A cap line left in .env no longer holds: the whole balance, re-read each time.
 const uncapped=new ScalpExecutor({config:scalpGateExecConfig({...LIVE,SCALP_GATE_CAPITAL_CAP_USD:'300'}),client:{mode:'LIVE'},balance:async()=>({equity:1850,available:1800}),now:()=>t,log:()=>{}});
 await uncapped.liveStatus();assert.equal(uncapped.funds.equity,1800);
});

test('Gate manual order panel keeps its own $300 per-order margin cap, apart from the scalp',()=>{
 assert.equal(GATE_MANUAL_MAX_MARGIN_DEFAULT,300);
 assert.equal(gateManualMaxMarginUSD({}),300);
 assert.equal(gateManualMaxMarginUSD({SCALP_GATE_CAPITAL_CAP_USD:'0'}),300);
 assert.equal(gateManualMaxMarginUSD({GATE_MANUAL_MAX_MARGIN_USD:'500'}),500);
 assert.equal(gateManualMaxMarginUSD({GATE_MANUAL_MAX_MARGIN_USD:'0'}),null);
 assert.equal(gateManualMaxMarginUSD({GATE_MANUAL_MAX_MARGIN_USD:'abc'}),300);
});
