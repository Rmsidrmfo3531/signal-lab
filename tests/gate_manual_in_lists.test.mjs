// Sung 2026-12-20 "내가 수동으로 매매한 것도 다 표시를 해줘야지 현재 가지고 있는 포지션이라던지 매매를 종료했을 때 기록이라던지":
// manual positions in 보유 중 and manual closes in 종료된 거래, with a 수동 tag, read-only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gateMergedClosed,gateClosedTradesHTML,gatePositionsHTML,gateManualPositionCardHTML,gateManualTradesHTML} from '../public/gate_ui.js';

const T=Date.UTC(2026,11,19,20,0);
const scalp=[{symbol:'MMTUSDT',direction:'LONG',openedAt:T-600000,closedAt:T-300000,netUSD:7.35,leverage:5,adds:0,closeReasonKo:'반익절 트레일링 청산',scalpScore:{score:73,grade:'B'}},
 {symbol:'INITUSDT',direction:'LONG',openedAt:T-9e6,closedAt:T-8e6,netUSD:6.62,leverage:5,adds:0}];
const manual={ok:true,open:[{symbol:'BTCUSDT',direction:'SHORT',openedAt:T-3600000,size:0.01,avg:90000,mark:89500,leverage:10,unrealized:5,adds:1,reduces:0}],
 closed:[{symbol:'ETHUSDT',direction:'LONG',openedAt:T-7e6,closedAt:T-6e6,netUSD:-12.5,netSource:'EXCHANGE',leverage:20,adds:2},
  {symbol:'SOLUSDT',direction:'SHORT',openedAt:T-200000,closedAt:T-100000,netUSD:null,estimateUSD:3.2,netSource:'ESTIMATE',leverage:5}],closedTotal:2,settled:2};

test('closed list merges scalp and manual newest first, manual rows tagged 수동', ()=>{
 const list=gateMergedClosed(scalp,manual);
 assert.deepEqual(list.map(t=>t.symbol),['SOLUSDT','MMTUSDT','ETHUSDT','INITUSDT']);
 assert.equal(list[0].origin,'manual');assert.equal(list[0].netUSD,3.2,'estimate used when not settled');
 const html=gateClosedTradesHTML(list);
 assert.equal((html.match(/vp-badge manual/g)||[]).length,4,'2 manual rows x (mobile + table)');
 assert.match(html,/수동 청산/);assert.match(html,/추정/);assert.match(html,/73점/);
 assert.match(html,/−\$12\.50/);
 // scalp list untouched without manual data
 assert.deepEqual(gateMergedClosed(scalp,null),scalp);
 assert.equal(gateMergedClosed(scalp,{ok:true,closed:[]}).length,2);
});

test('보유 중 shows manual positions read-only after the scalp cards', ()=>{
 const html=gatePositionsHTML({configured:true,open:[]},manual,{now:T});
 assert.match(html,/BTCUSDT/);assert.match(html,/vp-badge manual/);assert.match(html,/미실현/);
 assert.doesNotMatch(html,/<button/,'no buttons on a manual card');
 assert.match(gatePositionsHTML({configured:true,open:[]},null),/보유 중인 Gate\.io 포지션이 없습니다/);
 const card=gateManualPositionCardHTML(manual.open[0],{now:T});
 assert.match(card,/\+5\.6%/,'ROE = 5 / (0.01 x 90000 / 10)');
 assert.match(card,/1시간|60분/);
});

test('수동 매매 기록 section keeps the stats and points to the lists above', ()=>{
 const html=gateManualTradesHTML(manual,{lists:false});
 assert.match(html,/종료 <b>2건<\/b>/);assert.match(html,/보유 중'·'종료된 거래'/);
 assert.doesNotMatch(html,/ETHUSDT|ETH</);
});

test('page code feeds the manual ledger into 보유 중 and 종료된 거래 and never posts for manual positions', ()=>{
 const src=fs.readFileSync(new URL('../public/gate_ui.js',import.meta.url),'utf8');
 assert.match(src,/gatePositionsHTML\(s,lastManual\)/);
 assert.match(src,/gateClosedTradesHTML\(gateMergedClosed\(closed,lastManual\)/);
 assert.match(src,/const list=gateMergedClosed\(Array\.isArray\(last\.closed\)\?last\.closed:\[\],lastManual\)/);
 const card=src.slice(src.indexOf('export function gateManualPositionCardHTML'),src.indexOf('/** 실계좌 진입 실패'));
 assert.doesNotMatch(card,/fetch|data-close|button/);
});
