import test from 'node:test';
import assert from 'node:assert/strict';
import {currentPreference,changePreference,entryDirectionSkip} from '../gate_direction.mjs';
import {GATE_PAPER_ACCOUNT_REASONS} from '../gate_paper.mjs';
import {eligibleGateSignals} from '../gate_risk_replay.mjs';
import {directionHTML} from '../public/gate_direction_ui.js';

test('only the preferred direction may open, AUTO restores both',()=>{
 for(const mode of ['AUTO','LONG','SHORT'])for(const side of ['LONG','SHORT']){
  assert.equal(entryDirectionSkip(mode,side),mode==='AUTO'||side===mode?null:'DIRECTION_PREFERENCE');
 }
});
test('bad requests, conflicting screens and disk failures do not silently change a mode',()=>{
 const s={},save=()=>{},request={mode:'SHORT',revision:0};
 assert.equal(changePreference(s,{mode:'BAD',revision:0},42,save).status,400);
 assert.equal(changePreference(s,request,42,()=>{throw Error()}).status,500);
 assert.equal(currentPreference(s).mode,'AUTO');
 assert.equal(changePreference(s,request,43,save).ok,true);
 assert.equal(changePreference(s,{...request,mode:'LONG'},44,save).status,409);
 assert.equal(currentPreference(s).mode,'SHORT');
});
test('live controls only, paper keeps signals skipped solely for the live preference',()=>{
 const html=directionHTML();
 assert.match(html,/실계좌/);assert.match(html,/롱 우선/);assert.match(html,/숏 우선/);assert.match(html,/자동/);
 assert.equal(html.match(/data-gd-mode/g).length,3);
 const signals=['SHORT','LONG'].map(direction=>({at:2000,kind:'MOVE_REVERSAL',symbol:'ETHUSDT',direction,reason:'DIRECTION_PREFERENCE'}));
 assert.deepEqual(eligibleGateSignals(signals,{alsoReasons:GATE_PAPER_ACCOUNT_REASONS}),signals);
 // The refusal of a coin about to be delisted is the real account's own as well: the paper books keep what they kept.
 const leaving=signals.map(r=>({...r,reason:'DELISTING_SOON'}));assert.deepEqual(eligibleGateSignals(leaving),leaving);assert.ok(GATE_PAPER_ACCOUNT_REASONS.includes('DELISTING_SOON'));
});
