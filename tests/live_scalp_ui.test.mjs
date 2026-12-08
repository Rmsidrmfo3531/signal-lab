// 실계좌 단타 패널 (user 2026-12-01 16:53 "현재 들어가는 포지션에 대한 이유, 추매횟수 등도 같이 있으면 좋겠어"): the open live
// scalps with their ladder step / adds, margins, next add, take-profit, final line, hold, unrealized and the entry score /
// grade / reasons; the entry / skip reason list; adds and the close reason on the 최근 종료 단타 rows; and the report fields.
// Rendering and report only: no executor, no order, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {copyHTML,liveScalpOpenHTML,liveScalpPositionView,liveScalpFinalLinePrice,liveScalpCloseHTML,liveScalpReasonHTML} from '../public/live_control.js';
import {ledgerSummary,buildReport,scalpReasonCodes} from '../reports_push.mjs';

const NOW=Date.UTC(2026,11,1,8,0,0);
const BREAKDOWN={movePct:15,trend4h:20,btcTrend4h:10,moveAtr:12,retracedPct:5,climaxVolume:3,netRR:5,rsiExtreme:2};
const btw=(over={})=>({id:'scalp-btw-1',symbol:'BTWUSDT',direction:'SHORT',leverage:10,status:'OPEN',management:'TRADER_LADDER',kind:'MOVE',trigger:'SCAN',
 avg:0.05,size:200,openedAt:NOW-3*3600e3,initialMarginUSD:1,unrealized:-0.12,details:{margin:{usd:1}},
 tpOrderIds:['1999888777666'],stopIds:['1999888777000'],hardStopOrderId:'1999888777111',
 scalpScore:{score:72,grade:'B',minScore:70,breakdown:{...BREAKDOWN},effectiveMult:0.75},
 ladder:{units:[2,2,4,8],filled:1,unitMarginUSD:0.5,reserveMarginUSD:8,reserveRiskUSD:6.1},
 ladderView:{step:1,of:4,avg:0.05,nextAdd:{price:0.05125,zone:null},tpPrice:0.04967,tpNetPct:0.6,finalLineRoePct:75,maxHoldMin:1440,closeBy:NOW+21*3600e3,state:'WATCH',pending:false},...over});
const SETTINGS={minScore:70,management:'TRADER_LADDER',capitalBasis:'AVAILABLE',ladderFinalLineRoePct:75,ladderTpNetPct:0.6,ladderMaxHoldHours:24,ladderSteps:[2,2,4,8],hardStopRoePct:85,minFreeAccountMarginPct:40,maxSpreadPct:0.25};
const liveScalp=(over={})=>({mode:'LIVE',armed:true,positions:[btw()],settings:SETTINGS,stats:{trades:1,todayNetUSD:0.1},closed:[],events:[],skips:[],skipCounts:[],...over});

test('보유 중: BTW 숏 사다리 1/4 · 추매 0회, 평단, 첫/지금 증거금, 다음 추매, 익절(평단 +0.6% 수수료 뺀), 마지막 선, 보유·24h 정리, 미실현',()=>{
 const html=liveScalpOpenHTML(liveScalp(),{now:NOW});
 assert.match(html,/보유 중 <small>1개<\/small>/);
 assert.ok(html.includes('BTWUSDT'));assert.ok(html.includes('<span class="paper-short">숏</span>'));assert.ok(html.includes('10배'));
 assert.ok(html.includes('1/4 단계 · 추매 0회'),html);
 assert.ok(html.includes('평단 <b>0.05</b>'));
 assert.ok(html.includes('증거금 첫 $1.00 → 지금 $1.00'));
 assert.ok(html.includes('다음 추매 0.05125'));
 assert.ok(html.includes('익절 0.04967 <small>평단 +0.6% (수수료 뺀)</small>'));
 // Short: the final line is above the average: 0.05 × (1 + 75 % / 10).
 assert.ok(html.includes('마지막 선 0.05375 <small>−75% ROE</small>'),html);
 assert.ok(html.includes('보유 3시간째 · 12. 2. 14:00 정리'),html);
 assert.ok(html.includes('<b class="paper-loss">−$0.12</b> <small class="paper-loss">−12.0%</small>'));
 // Phone list and desktop table (the copy page's only-mob / only-desk pair).
 assert.ok(html.includes('class="copy-list only-mob ls-open"'));assert.ok(html.includes('class="copy-table only-desk ls-open-table"'));
 assert.ok(html.includes('aria-label="실계좌 단타 보유 포지션"'));
 // No order ids reach the page from this list.
 assert.ok(!html.includes('1999888777'));
});

test('진입 점수·등급 색(B~S)과 진입 이유: scalp_reasons.js 라벨, 항목마다 한 번, 중요도 색 — 테스트넷과 같은 클래스',()=>{
 const html=liveScalpOpenHTML(liveScalp(),{now:NOW});
 assert.ok(html.includes('<span class="rz-total ls-grade rz-g-B">72점 B급</span>'),html);
 const why=liveScalpReasonHTML(btw(),SETTINGS);
 for(const label of ['급변 15','4H 추세 20','BTC 10','ATR 12','반등 5','거래량 3','손익비 5','RSI 2'])assert.equal(why.split(`>${label}</span>`).length-1,1,label);
 assert.ok(why.includes('class="rz-i rz-i-full rz-w-hi"'),'a full heavy item is the strong colour');
 assert.ok(why.includes('class="rz-i rz-i-part rz-w-hi"'));assert.ok(why.includes('class="rz-i rz-i-part rz-w-lo"'));
 assert.ok(why.includes('data-tip="'),'tap / hover explanation');
 assert.ok(!why.includes('합계'),'the total is the row badge only (not repeated)');
 assert.ok(why.includes('크기 ×0.75'));
 // Each grade has its colour: B, B+, A, A+, S (scoreTier on the current edges, as the testnet total).
 const cls=score=>liveScalpOpenHTML(liveScalp({positions:[btw({scalpScore:{score,grade:null,minScore:70,breakdown:{...BREAKDOWN}}})]}),{now:NOW}).match(/rz-total ls-grade (rz-g-\w+)/)[1];
 assert.deepEqual([70,76,81,86,93].map(cls),['rz-g-B','rz-g-Bp','rz-g-A','rz-g-Ap','rz-g-S']);
 // A 매물대 반전 entry carries its badge before the items.
 assert.ok(liveScalpReasonHTML(btw({kind:'ZONE_REVERSAL'}),SETTINGS).includes('단타·매물대'));
});

test('데이터 없음: 패널 없음·보유 없음·점수/사다리 기록 없는 포지션도 깨지지 않음',()=>{
 assert.equal(liveScalpOpenHTML(null),'');
 const empty=liveScalpOpenHTML({mode:'LIVE',armed:false,positions:[]});
 assert.ok(empty.includes('보유 중 <small>0개</small>'));assert.ok(empty.includes('보유 중인 실계좌 단타가 없습니다.'));
 assert.ok(liveScalpOpenHTML({mode:'LIVE',armed:true}).includes('5분봉 마감마다'));
 const bare={symbol:'XUSDT',direction:'LONG',status:'OPEN'};
 const html=liveScalpOpenHTML({mode:'LIVE',armed:true,positions:[bare]},{now:NOW});
 assert.ok(html.includes('추매 0회'));assert.ok(html.includes('점수 기록 없음'));assert.ok(html.includes('기록된 진입 이유 없음'));
 assert.ok(html.includes('배율 —'));assert.ok(!/NaN|undefined|null/.test(html),html);
 const v=liveScalpPositionView(bare,{},NOW);
 assert.equal(v.finalLinePrice,null);assert.equal(v.score,null);assert.equal(v.marginUSD,null);
 // A ladder whose adds are stopped, and one with all steps filled.
 assert.ok(liveScalpOpenHTML(liveScalp({positions:[btw({ladderView:{...btw().ladderView,state:'STOPPED',lastReason:'MIN_QUANTITY',nextAdd:null}})]}),{now:NOW}).includes('추매 중지'));
 assert.ok(liveScalpOpenHTML(liveScalp({positions:[btw({ladderView:{...btw().ladderView,step:4,nextAdd:null}})]}),{now:NOW}).includes('4/4 단계 · 추매 3회'));
 assert.ok(liveScalpOpenHTML(liveScalp({positions:[btw({ladderView:{...btw().ladderView,step:4,nextAdd:null}})]}),{now:NOW}).includes('추매 끝 · 마지막 선만 남음'));
});

test('마지막 선 가격 = 평단에서 ROE −75%가 되는 가격 (롱 아래·숏 위, 실행기와 같은 식)',()=>{
 const roe=(dir,avg,mark,lev)=>(dir==='SHORT'?-1:1)*(mark-avg)/avg*lev*100;
 for(const [dir,lev] of [['LONG',10],['SHORT',10],['LONG',20],['SHORT',5]]){
  const px=liveScalpFinalLinePrice(100,dir,lev,75);assert.ok(Math.abs(roe(dir,100,px,lev)+75)<1e-9,`${dir} ${lev}`);
 }
 assert.ok(liveScalpFinalLinePrice(100,'LONG',10,75)<100);assert.ok(liveScalpFinalLinePrice(100,'SHORT',10,75)>100);
 assert.equal(liveScalpFinalLinePrice(null,'LONG',10,75),null);assert.equal(liveScalpFinalLinePrice(100,'LONG',10,0),null);
});

test('#real 패널: 보유 중 목록·진입·건너뜀 이유가 패널 안에, 접힌 제목에 "BTWUSDT 숏 1/4"',()=>{
 const ls=liveScalp({events:[{type:'OPENED',at:NOW-3*3600e3,symbol:'BTWUSDT',direction:'SHORT',entry:0.05,score:72,grade:'B',minScore:70,breakdown:{...BREAKDOWN},management:'TRADER_LADDER',ladder:btw().ladderView}],
  skips:[{at:NOW-600e3,symbol:'ABCUSDT',direction:'LONG',reason:'SPREAD_TOO_WIDE'}],skipCounts:[{reason:'SPREAD_TOO_WIDE',count:4}]});
 const html=copyHTML({mode:'LIVE',enabled:true,armed:true,positions:[],closed:[],events:[],liveScalp:ls});
 const panel=html.slice(html.indexOf('data-live-scalp-toggle'),html.indexOf('</details>',html.indexOf('data-live-scalp-toggle')));
 assert.ok(panel.includes('ON · 보유 1개 · BTWUSDT 숏 1/4'),panel.slice(0,300));
 assert.ok(panel.includes('<div class="ls-detail"><h5 class="copy-sub">보유 중 <small>1개</small></h5>'));
 assert.ok(panel.includes('진입·건너뜀 이유'));assert.ok(panel.includes('<span class="rz-in">진입</span>'));
 assert.ok(panel.includes('카피식 추매 1/4 단계'));assert.ok(panel.includes('4회'));
 // The settings line and the switch stay as they were.
 assert.ok(panel.includes('실계좌 단타 끄기'));assert.ok(panel.includes('최소 <b>70점</b>'));
 // OFF with no position: no position text in the title, the empty line inside.
 const off=copyHTML({mode:'LIVE',enabled:true,armed:false,positions:[],closed:[],events:[],liveScalp:liveScalp({armed:false,positions:[]})});
 assert.ok(off.includes('OFF (안전 대기)</small>'));assert.ok(off.includes('보유 중인 실계좌 단타가 없습니다.'));
 // Not on the testnet copy screen.
 assert.ok(!copyHTML({mode:'TESTNET',enabled:true,positions:[],closed:[],events:[],liveScalp:ls}).includes('ls-detail'));
});

test('최근 종료 단타 행: 추매 횟수(최종 단계)와 종료 사유 한국어 라벨; 카피 행은 그대로',()=>{
 const sc={symbol:'ARIAUSDT',direction:'LONG',openedAt:NOW-7200e3,closedAt:NOW-1000,adds:2,ladder:{filled:3,units:[2,2,4,8]},closeReason:'LADDER_TAKE_PROFIT',closeReasonKo:'사다리 익절',netUSD:0.5,netSource:'EXCHANGE'};
 assert.ok(liveScalpCloseHTML(sc,SETTINGS).includes('<span class="ls-close-step">추매 2회 · 최종 3/4 단계</span><span class="ls-close-why">'));
 assert.ok(liveScalpCloseHTML(sc,SETTINGS).includes('>사다리 익절</span>'));
 // Without closeReasonKo the glossary label is used; without adds the ladder's filled − 1.
 const fl=liveScalpCloseHTML({closeReason:'LADDER_FINAL_LINE',ladder:{filled:4,units:[2,2,4,8]}},SETTINGS);
 assert.ok(fl.includes('추매 3회 · 최종 4/4 단계'));assert.ok(fl.includes('마지막 선 정리'));
 assert.ok(liveScalpCloseHTML({},{}).includes('추매 0회'));
 const html=copyHTML({mode:'LIVE',enabled:true,armed:true,positions:[],events:[],
  closed:[{symbol:'EVAAUSDT',direction:'LONG',openedAt:1000,closedAt:2000,adds:1,netUSD:1.5,netSource:'EXCHANGE'}],
  liveScalp:liveScalp({positions:[],closed:[sc]})});
 assert.ok(html.includes('<span class="vp-badge scalp">단타</span>'));
 assert.equal(html.split('추매 2회 · 최종 3/4 단계').length-1,2,'phone list and desktop table');
 assert.ok(html.includes('<span>추매 1회</span>'),'copy row unchanged');assert.ok(html.includes('<td class="num">1회</td>'));
});

test('리포트 ledgers.scalpLive: 등급·점수·추매 단계·주요 이유 코드 (주문 id 없음)',()=>{
 const open=btw(),closed={...btw({symbol:'ARIAUSDT',direction:'LONG',kind:'ZONE_REVERSAL',ladder:{units:[2,2,4,8],filled:3},scalpScore:{score:91,grade:'S',minScore:70,breakdown:{...BREAKDOWN,movePct:25,rsiExtreme:5},oiBonus:5,whaleBonus:-5,whaleCvd:{rule:'ZONES'}}}),
  status:'CLOSED',closedAt:NOW-1000,closeReason:'LADDER_TAKE_PROFIT',netUSD:0.5,netSource:'EXCHANGE',orderId:'1999888777222'};
 const sum=ledgerSummary({open:[open],closed:[closed],events:[]},{now:NOW});
 const o=sum.open[0],t=sum.trades[0];
 assert.equal(o.grade,'B');assert.equal(o.score,72);assert.equal(o.ladderStep,'1/4');assert.equal(o.adds,0);assert.equal(o.sizeMult,0.75);
 assert.deepEqual(o.reasonCodes,['MOVE','TREND_4H','BTC_4H','MOVE_ATR','VOLUME','NET_RR'],'items at 60 % of their max or more (RETRACE 5/10 and RSI 2/5 left out)');
 assert.deepEqual(o.scoreBreakdown,BREAKDOWN);
 assert.equal(t.grade,'S');assert.equal(t.score,91);assert.equal(t.ladderStep,'3/4');assert.equal(t.adds,2);
 assert.deepEqual(t.reasonCodes,['ZONE_REVERSAL','MOVE','TREND_4H','BTC_4H','MOVE_ATR','VOLUME','NET_RR','RSI','OI_BONUS','WHALE_ZONE_MINUS']);
 const text=JSON.stringify(buildReport({readiness:null,insights:null,ledgers:{scalpLive:{store:{open:[open],closed:[closed],events:[]}}},now:NOW}));
 assert.ok(!text.includes('1999888777'),'no order ids');assert.ok(!text.includes('scalp-btw-1'),'no position id');
 // A copy record (no score, no ladder) gets none of these fields.
 const copy=ledgerSummary({positions:{a:{symbol:'X',direction:'LONG',status:'OPEN',adds:2}},closed:[]},{now:NOW}).open[0];
 for(const k of ['grade','score','ladderStep','reasonCodes','scoreBreakdown'])assert.ok(!(k in copy),k);
 assert.equal(copy.adds,2);
 assert.deepEqual(scalpReasonCodes(null),[]);
});
