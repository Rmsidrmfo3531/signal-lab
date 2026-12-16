// UI text audit (Sung 2026-12-16 "현재 있는 기능들과 설명들이 맞지 않는 것들, 그것들을 전부 수정해줘"): the Gate live page,
// the reason glossary and the trade Telegram describe the rules the real-account run uses (gateLiveRunConfig).
import test from 'node:test';
import assert from 'node:assert/strict';
import {scalpGateExecConfig,gateLiveRunConfig} from '../gateio_scalp_adapter.mjs';
import {scalpDetailsHTML} from '../public/live_control.js';
import {reasonInfo} from '../public/scalp_reasons.js';
import {scalpEventText} from '../scalp_telegram.mjs';

const env={SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'};
const c=gateLiveRunConfig(scalpGateExecConfig(env),env);
const S={management:'TRADER_LADDER',sides:['LONG','SHORT'],ladderSteps:c.ladderSteps,ladderTotalUnits:16,maxMarginPct:c.maxMarginPct,ladderCapShare:c.ladderCapShare,
 ladderSpacingMinPct:c.ladderSpacingMinPct,ladderTpNetPct:c.ladderTpNetPct,ladderMaxHoldHours:c.ladderMaxHoldMin/60,ladderFullStepMaxHoldHours:c.ladderFullStepMaxHoldMin/60,
 ladderFinalLineRoePct:c.emergencyStopRoePct,ladderFullStepFinalLineRoePct:c.ladderFullStepFinalLineRoePct,ladderShortSizeMult:c.ladderShortSizeMult,
 ladderPartialTrail:c.ladderPartialTrail,ladderPartialPct:c.ladderPartialPct,ladderTrailPct:c.ladderTrailPct,ladderRunnerMaxHoldMin:c.ladderRunnerMaxHoldMin,
 dailyLossPct:c.dailyLossPct,dailyRealizedLossPct:c.dailyRealizedLossPct,sharedBudget:false,leverage:c.leverage,stopLossEnabled:false,minMovePct:3.5,climaxVolume:2};

test('Gate live rules line: best combo hold, both lines, partial + runner, short 0.5x, day stop 10% of the day high', ()=>{
 const html=scalpDetailsHTML({mode:'LIVE',armed:true,settings:S,stats:{}});
 assert.match(html,/최대 6시간\(마지막 단계까지 다 찬 뒤에는 마지막 추매부터 3시간\)/);
 assert.match(html,/마지막 단계 전에는 −75% ROE, 다 찬 뒤에는 −60% ROE에서 정리/);
 assert.match(html,/20% 부분 익절, 나머지 80%는 러너로 고점 대비 0\.3% 되돌림/);
 assert.match(html,/숏은 크기 0\.5배/);
 assert.match(html,/오늘 가장 높았던 잔고의 10%에 닿으면 새 진입 정지\(열린 포지션의 추매·청산은 계속\)/);
 assert.doesNotMatch(html,/SCALP_EXEC_MODE=OFF/);
 assert.doesNotMatch(html,/전량 익절/);
 assert.doesNotMatch(html,/공동 한도는/);
 assert.doesNotMatch(html,/하루 손실 3%/);
});

test('reason glossary: live day stop and venue errors', ()=>{
 assert.match(reasonInfo('DAILY_LOSS_LIMIT',S).desc,/가장 높았던 잔고의 10%.*추매·청산은 계속/);
 assert.match(reasonInfo('VENUE_ERROR_101',S).desc,/^거래소가/);
 assert.equal(reasonInfo('LADDER_FINAL_LINE',S).desc.includes('−60%'),true);
});

test('trade Telegram: entry shows the step-4 line and hold; live day stop says adds go on', ()=>{
 const L={units:[4,2,4,6],unitMarginUSD:1,spacingPct:2,reserveMarginUSD:4,tpPrice:1.1,tpNetPct:0.8,finalLineRoePct:75,fullStepFinalLineRoePct:60,maxHoldMin:360,fullStepMaxHoldMin:180,filled:1,fills:[]};
 const t=scalpEventText({type:'OPENED',mode:'LIVE',symbol:'AAAUSDT',direction:'LONG',leverage:10,management:'TRADER_LADDER',ladder:L,entry:1,movePct:4});
 assert.match(t,/마지막 선 −75% ROE\(다 찬 뒤 −60%\) · 최대 6시간\(다 찬 뒤 3시간\)/);
 const d=scalpEventText({type:'DAILY_LOSS_LIMIT',mode:'LIVE',lossUSD:-5});
 assert.match(d,/새 진입을 멈췄습니다\. 이미 열린 포지션의 추매·청산은 계속합니다/);
});
