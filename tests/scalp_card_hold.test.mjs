// 남은 시간 배지·아래 줄·러너 표시를 테스트넷 BingX / 실계좌 Gate 단타 카드에도 (Sung 2026-12-15 "테스트넷이든 실계좌든 이건 매매에
// 영향이 있는 것이 아니니까 모두 적용해줘야지 똑같이"). Rendering only: no executor, no order, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {scalpPositionCardHTML,scalpHoldCap,scalpHoldBadgeHTML} from '../public/live_control.js';

const NOW=Date.now();
const card=(over={},lv={})=>({id:'scalp-1',symbol:'IOTXUSDT',direction:'LONG',leverage:10,status:'OPEN',management:'TRADER_LADDER',avg:0.01,mark:0.0101,size:100,
 openedAt:NOW-3*3600e3,unrealized:0.1,details:{margin:{usd:1}},ladder:{units:[2,2,4,8],filled:2},
 ladderView:{step:2,of:4,avg:0.01,nextAdd:{price:0.0098},tpPrice:0.0101,tpNetPct:0.6,finalLineRoePct:75,maxHoldMin:960,closeBy:NOW+(7*60+27)*60000+30000,state:'WATCH',...lv},...over});

test('live Gate and testnet BingX ladder cards show the colored 남은 시간 badge right after the venue, as the paper card',()=>{
 for(const venueLabel of ['Gate.io','BingX']){
  const h=scalpPositionCardHTML(card(),{venueLabel,allowClose:venueLabel==='BingX'});
  assert.match(h,new RegExp(`10배 교차 · ${venueLabel.replace('.','\\.')}</span><span class="vp-badge gp-hold gp-hold-ok"[^>]*>⏱ 남은 시간 07:27</span>`));
 }
 assert.match(scalpHoldBadgeHTML(card({},{closeBy:NOW+90*60000})),/gp-hold-warn/);
 assert.match(scalpHoldBadgeHTML(card({},{closeBy:NOW+10*60000})),/gp-hold-hot/);
 assert.match(scalpHoldBadgeHTML(card({},{closeBy:NOW-60000})),/남은 시간 00:00/);
 assert.match(scalpHoldBadgeHTML(card({},{closeBy:NOW+60*60000,closeByFullStep:true})),/· 4단계 기준/);assert.match(scalpHoldBadgeHTML(card({},{closeBy:NOW+60*60000,closeByFullStep:true,of:5})),/· 5단계 기준/);
});

test('a runner (추매 끝) uses its own time limit when earlier and shows 🏃 러너 (추매 끝) in the 추매 cell',()=>{
 const runner={bePrice:0.01,trailPct:1,peakPrice:0.0102,at:NOW-30*60000+30000,maxHoldMin:120};
 const p=card({},{runner});
 const cap=scalpHoldCap(p);assert.equal(cap.kind,'RUNNER');assert.equal(cap.ruleMin,120);assert.equal(cap.at,runner.at+120*60000);
 const h=scalpPositionCardHTML(p,{venueLabel:'Gate.io'});
 assert.match(h,/⏱ 남은 시간 01:30 · 러너 기준/);
 assert.match(h,/<small class="gp-runner">🏃 러너 \(추매 끝\)<\/small>/);
 // The 16 h cap stays when it comes first.
 assert.equal(scalpHoldCap(card({},{runner:{...runner,maxHoldMin:24*60}})).kind,'MAX');
});

test('the bottom row: 진입 time and hold on the left, the testnet close button on the right, on one line; a non-ladder card has no badge',()=>{
 const tn=scalpPositionCardHTML(card(),{allowClose:true});
 assert.match(tn,/<div class="tn-close-actions gp-foot"><small class="muted">진입 [^<]+ · [^<]+째<\/small>/);
 assert.equal((tn.match(/tn-close-actions/g)||[]).length,1,'one row, no nested wrapper');
 const live=scalpPositionCardHTML(card(),{venueLabel:'Gate.io'});
 assert.match(live,/<div class="tn-close-actions gp-foot"><small class="muted">진입 /);
 const plain=scalpPositionCardHTML({id:'s2',symbol:'SOLUSDT',direction:'SHORT',status:'OPEN',avg:100,mark:99,size:2,stop:101,targets:[99],parts:[1],riskUSD:2,unrealized:2,leverage:10,openedAt:NOW});
 assert.ok(!plain.includes('gp-hold'));
 assert.ok(!scalpPositionCardHTML(card(),{footer:false}).includes('gp-foot'));
});
