// 가상 - Gate page (user 2026-12-14 "칸도 따로 만들어줘 테스트넷-bingx 밑에", "안의 UI는 테스트넷 bingx와 똑같이", "실계좌와 섞이지 마라").
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const ui=readFileSync(new URL('../public/gate_virtual_ui.js',import.meta.url),'utf8');

test('Gate 단타 sits 1st and 가상 비교 sits right under it after retiring 가상 - Gate from navigation',()=>{
 const nav=[...html.matchAll(/<a href="#([a-z]+)" class="navlink\b/g)].map(m=>m[1]);
 assert.equal(nav[0],'livegate');
 assert.equal(nav[nav.indexOf('livegate')+1],'gatecompare');
 assert.ok(!nav.includes('gatepaper'));
 const pages=[...html.matchAll(/data-workspace-route="([a-z]+)"/g)].map(m=>m[1]);
 assert.equal(pages[0],'livegate');
 assert.equal(pages[pages.indexOf('livegate')+1],'gatecompare');
 assert.ok(!pages.includes('gatepaper'));
 assert.match(html,/<script type="module" src="\/gate_virtual_ui\.js"><\/script>/);
 assert.doesNotMatch(html,/id="gatepaper"|id="gatePaperSummary"/);
});

test('the paper UI helper reads /api/gate/paper and its only write is the paper 전량 청산; no order, key or switch call',()=>{
 const urls=[...ui.matchAll(/fetch\('([^']+)'/g)].map(m=>m[1]);
 assert.deepEqual(urls.sort(),['/api/gate/paper','/api/gate/paper/close','/api/gate/paper/live','/api/shadow/gate/universe?book=']);
 assert.equal([...ui.matchAll(/method\s*:/g)].length,1);
 assert.match(ui,/fetch\('\/api\/gate\/paper\/close',\{method:'POST'[^]*?confirm:'CLOSE_GATE_PAPER'/);
 assert.doesNotMatch(ui,/\/api\/(?:real|scalp|live|gate\/(?!paper))|data-testnet-close|apiKey|secret/i);
});

test('summary and cards render with the testnet classes, dollars and won',async()=>{
 globalThis.document=undefined;
 const m=await import('../public/gate_virtual_ui.js');
 const now=Date.now();
 const s={enabled:true,startedAt:now-86400000,capitalKRW:10000000,capitalUSD:7407.41,fx:{rate:1350,source:'open.er-api.com',at:now-86400000},lastRunAt:now,
  result:{asOf:now,equityUSD:7457.41,equityKRW:10067500,pnlUSD:50,pnlKRW:67500,pnlPct:0.68,realizedUSD:40,unrealizedUSD:10,trades:3,wins:2,winRate:66.7,maxDrawdownUSD:-12,maxDrawdownPct:-0.16,stopDays:[],
   signals:{logged:9,selected:4,waiting:1,missingBars:0},
   positions:[{symbol:'BTC_USDT',direction:'LONG',at:now-600000,reason:'OPEN',steps:'1/3',marginUSD:120,pnlUSD:10,pnlKRW:13500,feeUSD:0.5,leverage:10}],
   recent:[{symbol:'ETH_USDT',direction:'SHORT',at:now-7200000,exitAt:now-3600000,reason:'TP',grade:'A',score:82,steps:'2/3',marginUSD:200,pnlUSD:45,pnlKRW:60750,feeUSD:1.2,fundingUSD:-0.1,leverage:10}],
   days:[{day:new Date(now+9*3600000).toISOString().slice(0,10),pnlUSD:40,pnlKRW:54000,pct:0.54}]}};
 const sum=m.paperSummaryHTML(s);
 assert.match(sum,/₩10,000,000/);assert.match(sum,/\$7,407\.41/);assert.match(sum,/1달러 1,350원/);assert.match(sum,/paper-profit/);
 const body=m.paperBodyHTML(s);
 assert.match(body,/실제 주문 없음/);
 assert.match(body,/class="paper-trade live-position tn-scalp-card"/);
 assert.match(body,/<table class="copy-table only-desk"><thead><tr><th>시작<\/th><th>종료<\/th><th>구분<\/th><th>종목<\/th><th>방향<\/th><th>보유<\/th><th>배율<\/th><th class="num">증거금<\/th><th class="num">추매<\/th><th>사유<\/th><th class="num">손익<\/th>/);
 assert.match(body,/익절/);assert.match(body,/<span class="paper-long">롱<\/span>/);assert.match(body,/<span class="paper-short">숏<\/span>/);
 assert.match(body,/cal-head/);
 assert.equal(m.paperNavBadge(s),'가상');assert.equal(m.paperNavBadge({enabled:false}),'OFF');
 assert.match(m.paperSummaryHTML({enabled:true,error:'FX_UNAVAILABLE',capitalKRW:10000000}),/환율을 읽지 못해/);
});

test('the daily P&L calendar sits small on the left with the closed trades beside it (user 2026-12-14 "왼쪽에 조그맣게…종료된 거래를 바로 오른쪽에")',async()=>{
 globalThis.document=undefined;
 const m=await import('../public/gate_virtual_ui.js');
 const now=Date.now();
 const s={enabled:true,startedAt:now-86400000,lastRunAt:now,result:{asOf:now,positions:[],recent:[{symbol:'ETH_USDT',direction:'SHORT',at:now-7200000,exitAt:now-3600000,reason:'TP',steps:'1/3',marginUSD:200,pnlUSD:5,pnlKRW:6750,feeUSD:1,leverage:10}],
  days:[{day:new Date(now+9*3600000).toISOString().slice(0,10),pnlUSD:5}]}};
 const body=m.paperBodyHTML(s);
 const split=body.match(/<div class="paper-section gp-split">([\s\S]*)<\/div><\/div><\/div>/);
 assert.ok(split,'calendar and closed trades share one row');
 const cal=split[1].indexOf('class="gp-cal"'),closed=split[1].indexOf('class="gp-closed"');
 assert.ok(cal>=0&&closed>cal,'calendar first (left), closed trades after it (right)');
 assert.match(split[1],/pnl-cal/);assert.match(split[1],/종료된 거래/);
 const css=readFileSync(new URL('../public/styles.css',import.meta.url),'utf8');
 assert.match(css,/\.gp-split\{display:grid;grid-template-columns:minmax\(280px,360px\) minmax\(0,1fr\)/);
 assert.match(css,/\.gp-split \.pnl-cal\{margin:0;max-width:360px\}/);
 // Without a calendar yet, the closed trades take the whole row.
 assert.match(m.paperBodyHTML({enabled:true,result:null}),/gp-split gp-split-solo/);
});

test('laid out as the 테스트넷 - BingX screen (Sung 2026-12-14 "이런식으로 ui 해줘야지"): tiles, limit and scan lines, a 10-per-page table', async () => {
 globalThis.document=undefined;
 const m=await import('../public/gate_virtual_ui.js');
 const now=Date.now();
 const recent=Array.from({length:12},(_,i)=>({symbol:'T'+i+'USDT',direction:i%2?'LONG':'SHORT',at:now-(i+2)*3600000,exitAt:now-(i+1)*3600000,reason:i?'RUNNER_TRAIL':'EMERGENCY_ROE_STOP',grade:'B+',score:78,steps:i?'1/4':'2/4',adds:i?0:1,marginUSD:129.33,pnlUSD:i?5:-99.01,pnlKRW:i?6600:-131240,feeUSD:1,leverage:10,kind:'MOVE_REVERSAL'}));
 const s={enabled:true,startedAt:now-2*86400000,capitalKRW:10000000,capitalUSD:7544.04,fx:{rate:1325.55,source:'open.er-api.com',at:now},lastRunAt:now,
  result:{asOf:now,equityUSD:7500,equityKRW:9940000,pnlUSD:-44,pnlKRW:-58000,pnlPct:-0.58,realizedUSD:-44,realizedKRW:-58000,unrealizedUSD:0,trades:12,wins:11,winRate:91.7,profitFactor:0.56,dayStopPct:10,
   maxDrawdownUSD:-99,maxDrawdownPct:-1.3,stopDays:[],signals:{logged:50,selected:12,waiting:0,missingBars:0},positions:[],recent,days:[]}};
 const sum=m.paperSummaryHTML(s);
 const order=['누적 실현 손익','미실현 손익 합계','총 손익','오늘 매매','거래','승률','PF','건당 평균 손익','일 평균 손익'].map(t=>sum.indexOf(t));
 assert.ok(order.every((x,i)=>x>=0&&(i===0||x>order[i-1])), 'the testnet tile order: '+order.join());
 assert.match(sum,/<span>PF<\/span><strong>0\.56<\/strong>/);
 assert.match(sum,/<span>건당 평균 손익<\/span><strong class="paper-loss">−\$3\.67<\/strong><small>−₩4,833 · 익절 \+\$5\.00 · 손절 −\$99\.01<\/small>/);
 assert.match(sum,/<span>일 평균 손익<\/span><strong class="paper-loss">−\$14\.67<\/strong><small>−₩19,333 · 3일 기준<\/small>/);
 const body=m.paperBodyHTML(s);
 assert.match(body,/하루 손실 한도 · 오늘 손실 \$0\.00 \/ 한도 \$754\.40 \(10%\)/);
 // The real account's way (Sung 2026-12-16 "실계좌처럼 맞춰"): the replay's limit on the day's highest paper balance.
 const today=new Date(now+9*3600000).toISOString().slice(0,10);
 const peakBody=m.paperBodyHTML({...s,result:{...s.result,compound:true,dayLimit:{day:today,baseUSD:8533.82,limitUSD:853.38,lossUSD:107.86,stopped:false}}});
 assert.match(peakBody,/하루 손실 한도 · 오늘 손실 \$107\.86 \/ 한도 \$853\.38 \(10%\)/);
 assert.match(peakBody,/오늘 가장 높았던 가상 잔고 \$8,533\.82 · 실계좌와 같은 방식/);
 assert.doesNotMatch(peakBody,/복리 없음/);
 assert.match(peakBody,/실현 손익을 더한 잔고 기준\(복리\)/);
 const stoppedBody=m.paperBodyHTML({...s,result:{...s.result,dayLimit:{day:today,baseUSD:8000,limitUSD:800,lossUSD:812,stopped:true}}});
 assert.match(stoppedBody,/오늘 한도 도달 · 새 진입 멈춤/);
 assert.match(body,/● 5초마다 판단 중/);
 assert.ok(body.indexOf('gp-limit')<body.indexOf('gp-scanline')&&body.indexOf('gp-scanline')<body.indexOf('보유 중')&&body.indexOf('보유 중')<body.indexOf('종료된 거래'));
 assert.match(body,/총 12건 · 1 \/ 2쪽/);
 assert.equal((body.match(/<tr class="tn-scalp">/g)||[]).length, 10, '10 rows per page');
 assert.match(body,/<span class="vp-badge tn-scalp-score grade-b-plus">78점 B\+급<\/span>/);
 assert.doesNotMatch(body,/단타·급변/,'redundant 단타·급변 badge omitted on virtual Gate closed trades');
 assert.match(body,/비상 손절/);assert.match(body,/<b>1회<\/b>/);
 assert.doesNotMatch(body,/삭제|data-scalp-delete|data-live-delete/, 'no delete on the paper list');
 const page2=m.paperClosedHTML(recent,{page:1});
 assert.equal((page2.match(/<tr class="tn-scalp">/g)||[]).length, 2);
 assert.match(m.paperClosedHTML([]),/아직 종료된 가상 거래가 없습니다/);
});

test('보유 중 is the testnet card with the paper figures, the last line and a paper-only 전량 청산 (Sung 2026-12-14 "이런식으로 보유중인 것도 자세하게 알려줘야지")', async () => {
 globalThis.document=undefined;
 const m=await import('../public/gate_virtual_ui.js');
 const now=Date.now();
 const pos={symbol:'SOLUSDT',direction:'LONG',at:now-3600000,exitAt:null,reason:'OPEN',grade:'B',score:73,steps:'1/4',marginUSD:84.66,pnlUSD:-5.08,pnlKRW:-6854,feeUSD:0.85,fundingUSD:0,leverage:10,holdMin:60,kind:'MOVE_REVERSAL',adds:0,
  key:'SOLUSDT|LONG|1797177600000',closeRequestedAt:null,firstEntryPrice:100,averageEntryPrice:100,currentPrice:99.5,quantity:8.4656,unrealizedUSD:-4.23,unrealizedPct:-5,openMarginUSD:84.66,realizedOpenUSD:-0.42,
  filled:1,stepsPlanned:4,tpPrice:100.94047,tpNetPct:0.8,nextAddPrice:97,spacingPct:3,linePrice:92.5,lineRoePct:75,runner:null,
  scalpScore:{score:73,grade:'B',breakdown:{movePct:20,trend4h:20,btcTrend4h:10,moveAtr:8,retracedPct:7,climaxVolume:5,netRR:0,rsiExtreme:3},summary:'73점(B급)'},
  evidence:{movePct:4.3,moveAtr:7.5,retracedPct:35,climaxVolumeRatio:9.7,rsiPeak:22,rejection:'WICK',interval:'5m'},trend4h:'up'};
 const h=m.paperOpenCardHTML(pos);
 for(const label of ['첫 진입가','평균 진입가','현재가','수량','미실현 손익','증거금','실현 손익','추매','익절','다음 추매','마지막 선','진입 이유'])assert.match(h,new RegExp(label),label);
 assert.match(h,/<b>100<\/b>/);assert.match(h,/99\.5/);assert.match(h,/마지막 5분봉 종가/);assert.match(h,/8\.4656 SOL/);
 assert.match(h,/-\$4\.23 \(-5\.00%\)|−\$4\.23 \(-5\.00%\)/);assert.match(h,/\$84\.66/);assert.match(h,/0차 \/ 최대 3차/);
 assert.match(h,/100\.94/);assert.match(h,/>97</);assert.match(h,/92\.5/);assert.match(h,/−75% ROE/);
 assert.match(h,/73점 B급/);assert.match(h,/10배 교차 · Gate 가상/);assert.match(h,/5m 급락 −4\.3%/);
 assert.match(h,/data-gate-paper-close="SOLUSDT\|LONG\|1797177600000"/);assert.match(h,/>전량 청산</);
 assert.doesNotMatch(h,/data-testnet-close/,'never the testnet close button');
 assert.match(h,/<\/article>$/);
 const pending=m.paperOpenCardHTML({...pos,closeRequestedAt:now});
 assert.match(pending,/disabled>청산 예약됨 · 다음 5초 확인</);
 // 남은 시간 badge right after "10배 교차 · Gate 가상", colored by how near the limit is (Sung 2026-12-15); not in the bottom row.
 const capped={...pos,holdCapAt:now+(7*60+42)*60000+30000,holdCapMin:960,holdCapKind:'MAX',holdCapRuleMin:960};
 const hb=m.paperOpenCardHTML(capped);
 assert.match(hb,/10배 교차 · Gate 가상<\/span><span class="vp-badge gp-hold gp-hold-ok"[^>]*>⏱ 남은 시간 07:42<\/span>/);
 assert.doesNotMatch(hb.slice(hb.indexOf('gp-foot')),/남은 시간/,'the bottom row has no 남은 시간');
 assert.match(hb,/class="tn-close-actions gp-foot"><small class="muted">진입 [^<]*째 · 수수료 \$0\.85<\/small><button/);
 assert.match(m.paperOpenCardHTML({...capped,holdCapAt:now+90*60000+30000}),/gp-hold-warn[^>]*>⏱ 남은 시간 01:30/);
 assert.match(m.paperOpenCardHTML({...capped,holdCapAt:now+10*60000+5000,holdCapKind:'FULL_STEP',holdCapRuleMin:240}),/gp-hold-hot[^>]*>⏱ 남은 시간 00:10 · 4단계 기준/);
 assert.doesNotMatch(h,/gp-hold/,'no badge without a limit');
 // Runner (no more adds): 🏃 러너 (추매 끝) in the 추매 cell, as the Telegram summary.
 const run=m.paperOpenCardHTML({...capped,filled:2,runner:{bePrice:100.2,peakPrice:101.5,trailPct:0.3}});
 assert.match(run,/<span>추매<b>1차 \/ 최대 3차<\/b><small class="gp-runner">🏃 러너 \(추매 끝\)<\/small>/);
 assert.doesNotMatch(hb,/gp-runner/);
 // An older result without the card fields still renders the simple card.
 assert.match(m.paperOpenCardHTML({symbol:'X',direction:'LONG',at:now,reason:'OPEN',steps:'1/4',marginUSD:1,pnlUSD:0,pnlKRW:0}),/Gate 가상/);
});

test('live marks move 보유 중 and the tiles; fills and levels stay the 5m replay (Sung 2026-12-14 "최대한 실시간으로")', async () => {
 globalThis.document=undefined;
 const m=await import('../public/gate_virtual_ui.js');
 const now=Date.now();
 const pos={symbol:'SOLUSDT',direction:'LONG',averageEntryPrice:100,quantity:10,openMarginUSD:100,unrealizedUSD:-5,unrealizedPct:-5,pnlUSD:-5.5,currentPrice:99.5,
  tpPrice:101,nextAddPrice:97,linePrice:92.5,key:'k',at:now-60000,steps:'1/4',leverage:10};
 const res={capitalUSD:7000,positions:[pos,{...pos,symbol:'ETHUSDT',direction:'SHORT'}],unrealizedUSD:-10,pnlUSD:20,pnlPct:0.29,equityUSD:7020,pnlKRW:27000,equityKRW:10027000};
 const r=m.applyLiveMarks(res,{at:now,marks:{SOLUSDT:{mark:101.2,at:now-1000}}},{krwPerUsd:1350,now});
 const sol=r.positions[0];
 assert.equal(sol.currentPrice,101.2);assert.equal(sol.unrealizedUSD,12);assert.equal(sol.unrealizedPct,12);assert.equal(sol.pnlUSD,11.5);assert.equal(sol.liveCross,'TP');
 assert.equal(r.positions[1],res.positions[1],'no mark: the replay figure stays');
 assert.equal(r.unrealizedUSD,7);assert.equal(r.pnlUSD,37);assert.equal(r.equityUSD,7037);assert.equal(r.pnlKRW,27000+17*1350);
 assert.equal(sol.tpPrice,101);assert.equal(sol.nextAddPrice,97);assert.equal(sol.linePrice,92.5);
 const stale=m.applyLiveMarks(res,{at:now,marks:{SOLUSDT:{mark:101.2,at:now-20000}}},{now});
 assert.equal(stale,res,'a mark older than 15 s is not used');
 assert.equal(m.applyLiveMarks(res,{at:now,marks:{SOLUSDT:{mark:96.9,at:now}}},{now}).positions[0].liveCross,'ADD');
 assert.equal(m.applyLiveMarks(res,{at:now,marks:{SOLUSDT:{mark:92,at:now}}},{now}).positions[0].liveCross,'LINE');
 const h=m.paperOpenHTML(r);
 assert.match(h,/Gate 실시간 시세/);assert.match(h,/실시간 시세 · 2초마다/);assert.match(h,/익절가에 닿음 · 5초 안에 반영/);
 assert.match(m.paperOpenHTML(res),/실시간 시세 대기/);
});

test('the paper marks come from their own Gate socket, never the live account stream', () => {
 const server=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(server,/gatePaperTickers=new GateTickerStream\(/);
 assert.match(server,/gatePaper\.state\?\.result\?\.positions\|\|\[\]\)\.map\(p=>p\.symbol\)[\s\S]{0,200}gatePaperTickers\?\.setContracts\(list\)/);
 assert.doesNotMatch(server,/gateTickerStream\?\.setContracts\([^)]*gatePaper/);
 const live=server.slice(server.indexOf("pathname==='/api/gate/paper/live'"),server.indexOf("pathname==='/api/gate/paper/close'"));
 assert.match(live,/gatePaperTickers/);assert.doesNotMatch(live,/gateTickerStream\b|scalpGateExec|gateAdapter|gateTrade/);
});

test('가상 Gate 진입 실패·건너뜀: renders skip counts, symbols, Korean reason tooltips and fallback',async()=>{
 globalThis.document=undefined;
 const m=await import('../public/gate_virtual_ui.js');
 const now=Date.parse('2026-12-17T06:00:00+09:00');
 const res={
  asOf:now,dayStopPct:10,positions:[],recent:[],days:[],
  skipCounts:[{reason:'MAX_OPEN_POSITIONS',count:5},{reason:'SIGNAL_COOLDOWN',count:2}],
  skips:[
   {at:now-60000,symbol:'XRPUSDT',direction:'LONG',reason:'MAX_OPEN_POSITIONS',movePct:4.1},
   {at:now-180000,symbol:'DOGEUSDT',direction:'SHORT',reason:'B_GRADE_SHORT_BLOCKED',movePct:3.7},
  ]
 };
 const h=m.paperSkipsHTML(res);
 assert.match(h,/진입 실패·건너뜀/);
 assert.match(h,/최근 2건/);
 assert.match(h,/동시 보유 한도<\/span> 5회/);
 assert.match(h,/종목 신호 휴식<\/span> 2회/);
 assert.match(h,/<b>XRPUSDT<\/b>/);
 assert.match(h,/<b>DOGEUSDT<\/b>/);
 assert.match(h,/B급 숏 차단/);
 assert.match(h,/data-tip="/);
 // Older saved state without skipCounts falls back to skipped counts map and empty row message.
 const fallback=m.paperSkipsHTML({skipped:{DAILY_LOSS_LIMIT:3},dayStopPct:10});
 assert.match(fallback,/하루 손실 한도<\/span> 3회/);
 assert.match(fallback,/10%/);
 assert.match(fallback,/최근 진입 실패·건너뛴 종목이 없습니다/);
 // Placed inside paperBodyHTML right after 종료된 거래.
 const body=m.paperBodyHTML({enabled:true,startedAt:now-86400000,capitalKRW:10000000,capitalUSD:7400,fx:{rate:1350,source:'open.er-api.com',at:now-86400000},lastRunAt:now,result:res});
 assert.ok(body.indexOf('id="gatePaperSkips"')>body.indexOf('종료된 거래'),'#gatePaperSkips sits after 종료된 거래');
 assert.match(body,/<b>XRPUSDT<\/b>/);
});


test('가상 비교 sits immediately after Gate 단타 with active 단타 검증 (default) and 체결 품질 tabs, and retired ledgers default to opt-in OFF',()=>{
 assert.match(html,/href="#livegate" class="navlink\b[^]*?<\/a>\s*<a href="#gatecompare" class="navlink"/);
 assert.match(html,/mobile-bottom-nav[^]*?href="#livegate"[^]*?<\/a>\s*<a href="#gatecompare"/);
 assert.match(html,/id="navCompareMode">검증</);
 const live=html.indexOf('<section id="livegate"'),comparison=html.indexOf('<section id="gatecompare"');
 assert.ok(comparison>live);
 const compare=html.slice(comparison,html.indexOf('<section id="gatenet"'));
 assert.doesNotMatch(compare,/id="gateUniverseComparison"|id="gateSlotPair"|id="gateStrategies"|id="gateStrategiesTab"/);
 assert.match(compare,/id="gateReversal">/);
 assert.match(compare,/id="gateEntryQuality" hidden/);
 assert.doesNotMatch(compare,/<input|<form|onclick=|type="submit"/);
 assert.deepEqual(Array.from(compare.matchAll(/<button[^>]*>/g),m=>m[0].match(/type="button".*?aria-controls="(\w+)"/)?.[1]),['gateReversal','gateEntryQuality']);
 // Retired paper ledgers and 33-book ladder/grow/grid trials default to opt-in OFF in server.mjs,
 // while paperScanner and 4-arm reversalTrial stay ON by default.
 const srv=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(srv,/process\.env\.GATE_PAPER_SCANNER!=='off'/);
 assert.match(srv,/const gatePaperOn=envOptIn\(process\.env\.GATE_PAPER\)/);
 assert.match(srv,/const pairEnabled=!!gatePaper&&envOptIn\(process\.env\.GATE_SLOT_PAIR\)/);
 assert.match(srv,/const shadowEnabled=!!gatePaper&&envOptIn\(process\.env\.GATE_UNIVERSE_SHADOW\)/);
 assert.match(srv,/const legacyStrategyOn=envOptIn\(process\.env\.GATE_LEGACY_STRATEGY_TRIAL\)/);
 assert.match(srv,/const sevenTrialOn=envOptIn\(process\.env\.GATE_SEVEN_TRIAL\)/);
 assert.match(srv,/const ladderTrialOn=envOptIn\(process\.env\.GATE_LADDER_TRIAL\)/);
 assert.match(srv,/const growTrialOn=envOptIn\(process\.env\.GATE_GROW_TRIAL\)/);
 assert.match(srv,/const gridTrialOn=envOptIn\(process\.env\.GATE_GRID_TRIAL\)/);
 assert.match(srv,/const reversalOn=process\.env\.GATE_REVERSAL_TRIAL!=='off'/);
 assert.match(srv,/const reversalAllArmsOn=envOptIn\(process\.env\.GATE_REVERSAL_ALL_ARMS\)/);
});
