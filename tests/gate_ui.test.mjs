// The Gate.io page after the Gate.io testnet was removed (user 2026-12-11 "테스트넷 gate 도 지워줘"): one page for the
// real-account Gate.io scalp, no testnet layout, budget, reset or delete.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gateNavBadge,gateHeadHTML,gatePositionsHTML,gateBalanceHTML} from '../public/gate_ui.js';

const read=f=>fs.readFileSync(new URL('../'+f,import.meta.url),'utf8');

test('index.html: the Gate.io page is "Gate 단타", loads /gate_ui.js and has no testnet page left',()=>{
 const html=read('public/index.html');
 assert.match(html,/<script[^>]*src="\/gate_ui\.js"/);
 assert.doesNotMatch(html,/gate_testnet_ui\.js|테스트넷 - Gate/);
 assert.match(html,/Gate 단타/);
 const sec=html.slice(html.indexOf('<section id="livegate"'),html.indexOf('<section id="orderflow"'));
 assert.doesNotMatch(sec,/gateBudget|gateClosed|gateReady|gateTradfi|gateResetPnl|활성화/,'no testnet budget, closed list, readiness or reset left');
 const ids=[...html.matchAll(/ id="([^"]+)"/g)].map(m=>m[1]);
 assert.deepEqual(ids.filter((id,i)=>ids.indexOf(id)!==i),[],'every id once');
 assert.equal(fs.existsSync(new URL('../public/gate_testnet_ui.js',import.meta.url)),false);
 assert.match(read('public/workspace_nav.js'),/livegate: 'Gate 단타'/);
});

test('gate_ui: badge LIVE/OFF, the head explains a refused TESTNET, positions are read-only cards',()=>{
 assert.equal(gateNavBadge({mode:'LIVE',configured:true,armed:true}),'LIVE');
 assert.equal(gateNavBadge({mode:'OFF',configured:false,armed:false}),'OFF');
 const head=gateHeadHTML({mode:'OFF',refused:'GATE_TESTNET_REMOVED',armed:false});
 assert.match(head,/테스트넷/,'says the Gate.io testnet was removed');
 const cards=gatePositionsHTML({positions:[{symbol:'SOLUSDT',venueSymbol:'SOL-USDT',side:'LONG',entryPrice:150,quantity:3,size:3,stopLoss:140,takeProfit:160,openedAt:Date.now()}]});
 assert.match(cards,/SOL/);
 assert.doesNotMatch(cards,/data-[a-z-]*close/,'no close buttons on the cards');
});

test('head line: the Gate.io balance (user 2026-12-11 "gate 단타 쪽에 잔고도 표시해줘")',()=>{
 const s={configured:true,mode:'LIVE',armed:false,settings:{balanceCapUSD:300},
  funds:{equity:300,available:300,accountEquity:1612.345,accountAvailable:1500.5,at:1}};
 const head=gateHeadHTML(s);
 assert.match(head,/잔고 <b>\$1,612\.35<\/b>/);
 assert.match(head,/사용 가능 <b>\$1,500\.50<\/b>/);
 assert.match(head,/단타 기준 <b>\$300\.00<\/b> <small>\(상한 \$300\)/);
 assert.match(gateBalanceHTML({configured:true,mode:'LIVE'}),/잔고 확인 중/);
 assert.doesNotMatch(gateBalanceHTML({settings:{},funds:{equity:50,available:40,accountEquity:50,accountAvailable:40}}),/단타 기준/);
});

test('Gate page switch lines look the same (user 2026-12-11 "통일 좀 시켜줘"): chip, ON/OFF, 시작/중지, note',async()=>{
 const {gateTrailingHTML,gateManualHTML}=await import('../public/gate_ui.js');
 const rows=[
  gateHeadHTML({configured:true,mode:'LIVE',armed:true,funds:{equity:300,available:300,accountEquity:1600,accountAvailable:1500},settings:{balanceCapUSD:300}}),
  gateTrailingHTML({enabled:true,partialLockRoePct:15,partialClosePct:50,trailPullbackRatio:30}),
  gateManualHTML({enabled:false,maxMarginUSD:300})];
 const chips=rows.map(h=>h.match(/<span class="copy-chip">([^<]+)<\/span>/)?.[1]);
 assert.deepEqual(chips,['Gate 단타','Gate 트레일링','Gate 수동 주문']);
 for(const h of rows){
  assert.match(h,/<div class="copy-switches"><span class="copy-switch"><b class="copy-state (on|off)">[●○] (ON|OFF)<\/b><button/);
  assert.match(h,/>(시작|중지)<\/button><\/span><\/div><p class="muted">/);
  assert.doesNotMatch(h,/>(켜기|끄기)<\/button>|copy-sw-lbl/);
 }
 assert.match(rows[0],/잔고 <b>\$1,600\.00<\/b>/);
});

test('Gate page: 보유 중 sits right under the Gate 단타 switch line, and its cards say Gate.io, not BingX',()=>{
 const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const at=id=>html.indexOf(`id="${id}"`);
 assert.ok(at('gateHead')>0&&at('gatePositions')>at('gateHead'));
 for(const id of ['gateTrailing','gateManual','gateTradePanel','gateDaily','gateManualTrades','gateScanStatus'])assert.ok(at('gatePositions')<at(id),id);
 const card=gatePositionsHTML({positions:[{symbol:'SOLUSDT',venueSymbol:'SOL_USDT',side:'LONG',direction:'LONG',entryPrice:150,quantity:3,size:3,leverage:10,openedAt:Date.now()}]});
 assert.match(card,/10배 교차 · Gate\.io/);assert.doesNotMatch(card,/· BingX/);
});

test('Gate 실계좌 UI mirrors 가상 Gate: summary tiles, day-limit line, gp-split calendar + 10-per-page closed trades without 단타·급변 badge',async()=>{
 const {gateSummaryHTML,gateLimitLineHTML,gateClosedTradesHTML}=await import('../public/gate_ui.js');
 const html=read('public/index.html');
 const sec=html.slice(html.indexOf('<section id="livegate"'),html.indexOf('<section id="orderflow"'));
 assert.match(sec,/id="gateSummary"/);
 assert.match(sec,/id="gateLimitLine"/);
 assert.match(sec,/id="gateSplit"[^>]*gp-split|class="paper-section gp-split[^"]*" id="gateSplit"/);
 assert.ok(sec.indexOf('id="gateDaily"')>0&&sec.indexOf('id="gateLiveClosed"')>sec.indexOf('id="gateDaily"'),'calendar left, closed trades right');

 const now=Date.parse('2026-12-17T06:00:00+09:00');
 const st={
  configured:true,mode:'LIVE',armed:true,
  funds:{equity:42.5,available:38.2,accountEquity:50.1,accountAvailable:45.0},
  stats:{trades:12,wins:11,winRatePct:91.7,profitFactor:2.45,netUSD:18.0,grossProfitUSD:22.0,grossLossUSD:4.0,maxDrawdownUSD:-4.0,maxDrawdownPeakUSD:22.0,firstAt:Date.parse('2026-12-14T10:00:00+09:00'),firstCapitalUSD:30.65,todayTrades:3,todayWins:2,todayNetUSD:-1.25},
  fxLive:{rate:1400,source:'yahoo',at:Date.parse('2026-12-17T05:55:00+09:00')},
  closed:[{closedAt:Date.parse('2026-12-14T10:00:00+09:00')},{closedAt:now-3600000}],
  positions:[{symbol:'SOLUSDT',size:2,details:{unrealized:{usd:1.45}}}],
  settings:{dailyRealizedLossPct:10,ladderSteps:[4,2,4,6],ladderFullStepFinalLineRoePct:60,ladderFullStepMaxHoldHours:3,ladderMaxHoldHours:6,ladderShortSizeMult:0.5}
 };
 const sum=gateSummaryHTML(st,{now});
 const order=['누적 실현 손익','미실현 손익 합계','총 손익','오늘 매매','거래','승률','PF','건당 평균 손익','일 평균 손익','시작 잔고','현재 잔고','진입 크기 기준','원화 환율 (실시간)','최대 낙폭'].map(t=>sum.indexOf(t));
 assert.ok(order.every((x,i)=>x>=0&&(i===0||x>order[i-1])),'summary tile order matches virtual Gate (14 tiles): '+order.join());
 assert.match(sum,/\+\$18\.00<\/strong><small>\+₩25,200<\/small>/);
 assert.match(sum,/\+\$1\.45/);
 assert.match(sum,/\+\$19\.45<\/strong><small>\+₩27,230 · \+63\.46%<\/small>/);
 assert.match(sum,/2승 1패/);
 assert.match(sum,/91\.7%/);
 assert.match(sum,/2\.45/);
 assert.match(sum,/<span>건당 평균 손익<\/span><strong class="paper-profit">\+\$1\.50<\/strong><small>\+₩2,100 · 익절 \+\$2\.00 · 손절 −\$4\.00<\/small>/);
 assert.match(sum,/<span>일 평균 손익<\/span><strong class="paper-profit">\+\$4\.50<\/strong><small>\+₩6,300 · 4일 기준<\/small>/);
 assert.match(sum,/<span>시작 잔고<\/span><strong>\$30\.65<\/strong><small>₩42,910 · 현재 잔고 − 총 손익 기준<\/small>/);
 assert.match(sum,/<span>현재 잔고 \(실계좌\)<\/span><strong>\$50\.10<\/strong><small>₩70,140 · 사용 가능 \$45\.00<\/small>/);
 assert.match(sum,/<span>원화 환율 \(실시간\)<\/span><strong>1,400원<\/strong><small>1달러 1,400원 · yahoo · 12-17 05:55 기준<\/small>/);
 assert.match(sum,/<span>최대 낙폭<\/span><strong class="paper-loss">-7\.60%<\/strong><small>−\$4\.00<\/small>/);
 assert.match(gateSummaryHTML({configured:false,mode:'OFF'}),/꺼짐/);

 const lim=gateLimitLineHTML(st,{now});
 assert.match(lim,/하루 손실 한도 · 오늘 손실 \$1\.25 \/ 한도 \$5\.01 \(10%\)/);
 assert.match(lim,/4·2·4·6 · 최종 −60% · 보유 3h\/6h · 숏 0\.5배/);
 const limStopped=gateLimitLineHTML({...st,dayStopPaused:true,dailyStop:{day:new Date(now+9*3600000).toISOString().slice(0,10),lossUSD:-5.2,equity:50.1,pct:10}},{now});
 assert.match(limStopped,/오늘 한도 도달 · 새 진입 멈춤/);
 assert.equal(gateLimitLineHTML({configured:false,mode:'OFF'}),'');

 const closed=Array.from({length:12},(_,i)=>({
  symbol:`T${i}USDT`,direction:i%2?'LONG':'SHORT',
  openedAt:now-(i+2)*3600000,closedAt:now-(i+1)*3600000,
  leverage:10,adds:i?0:2,margin:{totalUSD:12.34},feeUSD:0.05,fundingUSD:0,
  ladder:{filled:i?1:3,units:[4,2,4,6]},
  scalpScore:{score:81,grade:'A'},
  closeReason:i?'LADDER_RUNNER_TRAIL':'LADDER_FINAL_LINE',
  closeReasonKo:i?'러너 트레일링':'최종 손절선',
  netUSD:i?1.25:-2.5,
  partialSplit:i?{partialUSD:0.35,runnerUSD:0.9,runnerKind:'trail'}:null
 }));
 const page1=gateClosedTradesHTML(closed,{page:0});
 assert.equal((page1.match(/<tr class="tn-scalp">/g)||[]).length,10,'10 rows per page');
 assert.match(page1,/총 12건 · 1 \/ 2쪽/);
 assert.match(page1,/<span class="vp-badge tn-scalp-score grade-a">81점 A급<\/span>/);
 assert.doesNotMatch(page1,/단타·급변/,'no redundant 단타·급변 badge');
 assert.match(page1,/부분 익절/);
 assert.match(page1,/러너 트레일링/);
 assert.match(page1,/3\/4단계/);
 assert.doesNotMatch(page1,/삭제|data-scalp-delete|data-live-delete/,'no delete button');
 const page2=gateClosedTradesHTML(closed,{page:1});
 assert.equal((page2.match(/<tr class="tn-scalp">/g)||[]).length,2);
 assert.match(gateClosedTradesHTML([]),/아직 종료된 실계좌 단타 거래가 없습니다/);
});

test('Gate 실계좌 진입 실패·건너뜀: shows skip counts, symbols and Korean reason tooltips',async()=>{
 const {gateSkipsHTML}=await import('../public/gate_ui.js');
 const html=read('public/index.html');
 const sec=html.slice(html.indexOf('<section id="livegate"'),html.indexOf('<section id="orderflow"'));
 assert.ok(sec.indexOf('id="gateSkipsBox"')>sec.indexOf('id="gateSplit"'),'#gateSkipsBox sits below #gateSplit');
 assert.equal(gateSkipsHTML({configured:false,mode:'OFF'}),'');
 const now=Date.parse('2026-12-17T06:00:00+09:00');
 const st={
  configured:true,mode:'LIVE',armed:true,
  settings:{minScore:70,maxSpreadPct:0.25,maxOpen:3},
  skipCounts:[{reason:'SCORE_BELOW_MINIMUM',count:4},{reason:'SPREAD_TOO_WIDE',count:2}],
  skips:[
   {at:now-60000,symbol:'SOLUSDT',direction:'SHORT',reason:'B_GRADE_SHORT_BLOCKED',movePct:4.2},
   {at:now-120000,symbol:'ETHUSDT',direction:'LONG',reason:'SPREAD_TOO_WIDE',movePct:3.8,detail:'0.31% > 0.25%'},
  ]
 };
 const out=gateSkipsHTML(st);
 assert.match(out,/진입 실패·건너뜀/);
 assert.match(out,/최근 2건/);
 assert.match(out,/점수 미달<\/span> 4회/);
 assert.match(out,/호가 스프레드 큼<\/span> 2회/);
 assert.match(out,/<b>SOLUSDT<\/b>/);
 assert.match(out,/B급 숏 차단/);
 assert.match(out,/<b>ETHUSDT<\/b>/);
 assert.match(out,/data-tip="/);
 assert.match(gateSkipsHTML({configured:true,mode:'LIVE',skipCounts:[],skips:[]}),/최근 진입 실패·건너뛴 종목이 없습니다/);
});

test('Gate 실계좌 기록 초기화: UI button, daily_pnl setResetAt, and gateDayBreakdown resetAt cutoff',async()=>{
 const html=read('public/index.html');
 assert.match(html,/id="gateLiveResetHistory"[^>]*data-gate-live-reset/);
 const {createDailyPnl}=await import('../daily_pnl.mjs');
 const now=Date.parse('2026-12-18T13:00:00+09:00');
 const resetAt=Date.parse('2026-12-18T12:50:00+09:00');
 const seen=[];
 const dp=createDailyPnl({
  now:()=>now,
  read:async(since)=>{seen.push(since);return {byDay:{'2026-12-17':5,'2026-12-18':10}}},
  minGapMs:0,
 });
 await dp.refresh();
 assert.equal(dp.status().byDay['2026-12-17'],5);
 dp.setResetAt(resetAt);
 await dp.refresh();
 assert.equal(dp.status().resetAt,resetAt);
 assert.equal(dp.status().byDay['2026-12-17'],undefined);
 assert.ok(seen.at(-1)>=resetAt);
 const {gateDayBreakdown}=await import('../gate_daily_pnl.mjs');
 let capturedFrom=null;
 const client={accountBook:async({from})=>{capturedFrom=Number(from)*1000;return []}};
 await gateDayBreakdown(client,'2026-12-18',{now,resetAt});
 assert.equal(capturedFrom,resetAt);
 const preDay=await gateDayBreakdown(client,'2026-12-17',{now,resetAt});
 assert.deepEqual(preDay,{date:'2026-12-17',symbols:[],netUSD:0,rows:0});
});


