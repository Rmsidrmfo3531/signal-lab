// 안정 조합 (user 2026-12-12 "안정 조합 적용"): Gate real-account ladder holds 16 h, trails 0.3 %, takes 20 % at TP1.
import test from 'node:test';
import assert from 'node:assert/strict';
import {scalpGateExecConfig,GATE_LIVE_STABLE} from '../gateio_scalp_adapter.mjs';
import {scalpLiveExecConfig} from '../scalp_executor.mjs';

const LIVE={SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'};

test('Gate live uses the stable combination; size and limits unchanged', ()=>{
 const c=scalpGateExecConfig(LIVE);
 assert.equal(c.mode,'LIVE');
 assert.equal(c.ladderMaxHoldMin,960);
 assert.equal(c.ladderTrailPct,0.3);
 assert.equal(c.ladderPartialPct,20);
 assert.deepEqual(GATE_LIVE_STABLE,{ladderMaxHoldMin:960,ladderTrailPct:0.3,ladderPartialPct:20});
 const before=scalpLiveExecConfig({SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:'REAL_MONEY_SCALP'});
 for(const k of ['ladderSteps','ladderCapShare','ladderShortSizeMult','ladderTpNetPct','emergencyStopRoePct','scoreTierMults','minScore'])
  assert.deepEqual(c[k],before[k],k);
 assert.equal(c.maxMarginPct,20);assert.equal(c.maxTotalMarginPct,60);assert.equal(c.maxOpen,3);
});

test('a SCALP_GATE_* line replaces a stable value; OFF mode is untouched', ()=>{
 const c=scalpGateExecConfig({...LIVE,SCALP_GATE_LADDER_TRAIL_PCT:'0.5',SCALP_GATE_LADDER_MAX_HOLD_MIN:'1440'});
 assert.equal(c.ladderTrailPct,0.5);assert.equal(c.ladderMaxHoldMin,1440);assert.equal(c.ladderPartialPct,20);
 const off=scalpGateExecConfig({});
 assert.equal(off.mode,'OFF');
 assert.notEqual(off.ladderTrailPct,undefined);
});

test('최고 조합 (Sung 2026-12-16 "최고 조합만 넣어"): the real-account run config only; studies keep the stable package', async () => {
 const {scalpGateExecConfig,gateLiveRunConfig,GATE_LIVE_BEST}=await import('../gateio_scalp_adapter.mjs');
 const env={SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'};
 const base=scalpGateExecConfig(env),run=gateLiveRunConfig(base,env);
 assert.deepEqual(base.ladderSteps,[2,2,4,6]);assert.equal(base.ladderMaxHoldMin,960);assert.equal(base.ladderFullStepMaxHoldMin,480);
 assert.deepEqual(run.ladderSteps,[4,2,4,6]);assert.equal(run.ladderFullStepFinalLineRoePct,60);assert.equal(run.ladderFullStepMaxHoldMin,180);assert.equal(run.ladderMaxHoldMin,360);
 assert.equal(run.emergencyStopRoePct,base.emergencyStopRoePct,'−75% before step 4 unchanged');
 for(const k of ['ladderShortSizeMult','maxMarginPct','maxTotalMarginPct','maxOpen','maxOpenWhenAdding','ladderCapShare','ladderPartialPct','ladderTrailPct','ladderTpNetPct','ownSizeStops'])assert.deepEqual(run[k],base[k],k);
 assert.equal(run.ladderShortSizeMult,0.5);assert.equal(run.maxOpen,3);
 assert.equal(gateLiveRunConfig(base,{...env,SCALP_GATE_BEST_COMBO:'off'}),base,'off: stable');
 const off=scalpGateExecConfig({});assert.equal(gateLiveRunConfig(off,{}),off,'not live: unchanged');
 assert.deepEqual([...GATE_LIVE_BEST.ladderSteps],[4,2,4,6]);
});

test('최고 조합 ladder plan: first step 4 of 16 units, about 1.75x the stable first step', async () => {
 const {planLadder}=await import('../scalp_ladder.mjs');
 // About $30 available: per-coin cap 20% x 0.8 = $4.88, 10x.
 const a=planLadder({symbolCapUSD:4.88,maxCapUSD:6.1,leverage:10,price:1,quantityStep:1,minQty:1,steps:[4,2,4,6]});
 assert.ok(a.ok);assert.deepEqual(a.units,[4,2,4,6]);assert.ok(Math.abs(a.firstMarginUSD-1.22)<0.01,String(a.firstMarginUSD));
 const b=planLadder({symbolCapUSD:4.88,maxCapUSD:6.1,leverage:10,price:1,quantityStep:1,minQty:1,steps:[2,2,4,6]});
 assert.ok(a.firstMarginUSD>b.firstMarginUSD*1.7);
});
