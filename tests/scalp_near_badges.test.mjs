import test from 'node:test';
import assert from 'node:assert/strict';
import {scalpNearBadgesHTML,scalpPositionCardHTML,SCALP_NEAR} from '../public/live_control.js';
import {paperOpenCardHTML} from '../public/gate_virtual_ui.js';

// Sung 2026-12-16 "남은 시간 옆에 추매 직전 표시나 청산 직전 표시도 나오면 좋겠어", "이런 UI는 실계좌도 포함이야".
const now=1_800_000_000_000;
const live=(mark,lv={},extra={})=>({symbol:'AIAUSDT',direction:'SHORT',management:'TRADER_LADDER',leverage:10,status:'OPEN',details:{currentPrice:mark},
 ladderView:{tpPrice:0.0388,tpNetPct:0.8,nextAdd:{price:0.0417},finalLinePrice:0.0422,finalLineRoePct:75,closeBy:now+5*3600000,maxHoldMin:960,...lv},...extra});

test('near badges: thresholds', () => {
 assert.deepEqual(SCALP_NEAR,{addPct:0.5,tpPct:0.3,trailPct:0.3,linePct:1,holdMin:30});
 assert.equal(scalpNearBadgesHTML(live(0.0400),now),'','far from everything: none');
 assert.match(scalpNearBadgesHTML(live(0.0415),now),/➕ 추매 직전 0\.48%/);
 assert.match(scalpNearBadgesHTML(live(0.0418),now),/➕ 추매 가격 도달/);
 assert.match(scalpNearBadgesHTML(live(0.0418,{addWaitUntil:now+3000}),now),/⏸ 추매 대기 \(5분봉 급변\)/);
 assert.match(scalpNearBadgesHTML(live(0.0389),now),/🚪 청산 직전 · 익절까지 0\.26%/);
 // The final line comes first when two exits are near.
 const both=scalpNearBadgesHTML(live(0.0419,{nextAdd:null,closeBy:now+10*60000}),now);
 assert.match(both,/청산 직전 · 마지막 선까지 0\.72%/);assert.match(both,/보유 시간 제한까지 10분/);
 assert.match(scalpNearBadgesHTML(live(0.0400,{closeBy:now+12*60000}),now),/청산 직전 · 시간 00:12/);
 // Runner: the trailing / breakeven stop, no add badge.
 const run=scalpNearBadgesHTML(live(0.0380,{runner:{bePrice:0.0392,peakPrice:0.0379,trailPct:0.4}}),now);
 assert.match(run,/러너 정리까지 0\.14%/);assert.doesNotMatch(run,/추매/);
 // LONG direction mirrors.
 const L={...live(100.4,{tpPrice:101,nextAdd:{price:100},finalLinePrice:90}),direction:'LONG'};
 assert.match(scalpNearBadgesHTML(L,now),/추매 직전 0\.40%/);
});

test('near badges sit next to 남은 시간 on the real-account and 가상 Gate cards', () => {
 const h=scalpPositionCardHTML(live(0.0415),{venueLabel:'Gate.io'});
 assert.match(h,/⏱ 남은 시간[^<]*<\/span><span class="vp-badge gp-near gp-near-add"[^>]*>➕ 추매 직전/);
 const t={symbol:'AIAUSDT',direction:'SHORT',leverage:10,at:Date.now()-3600000,averageEntryPrice:0.0392,firstEntryPrice:0.0376,quantity:1000,currentPrice:0.0418,
  tpPrice:0.0388,tpNetPct:0.8,nextAddPrice:0.0417,linePrice:0.0422,lineRoePct:75,holdCapAt:Date.now()+3600000,holdCapKind:'MAX',holdCapRuleMin:960,addWaitUntil:Date.now()+3000,
  filled:2,stepsPlanned:4,key:'k',steps:'2/4'};
 assert.match(paperOpenCardHTML(t),/⏸ 추매 대기 \(5분봉 급변\)/);
});
