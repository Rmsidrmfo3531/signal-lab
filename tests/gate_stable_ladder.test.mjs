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
