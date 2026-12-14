// 가상 - Gate page (user 2026-12-14 "칸도 따로 만들어줘 테스트넷-bingx 밑에", "안의 UI는 테스트넷 bingx와 똑같이", "실계좌와 섞이지 마라").
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const ui=readFileSync(new URL('../public/gate_virtual_ui.js',import.meta.url),'utf8');

test('the paper page sits right under 테스트넷 - BingX, in the menu, the mobile bar and the page order',()=>{
 const nav=[...html.matchAll(/<a href="#([a-z]+)" class="navlink"/g)].map(m=>m[1]);
 assert.equal(nav[nav.indexOf('live')+1],'gatepaper');
 const pages=[...html.matchAll(/data-workspace-route="([a-z]+)"/g)].map(m=>m[1]);
 assert.equal(pages[pages.indexOf('live')+1],'gatepaper');
 assert.match(html,/<script type="module" src="\/gate_virtual_ui\.js"><\/script>/);
 assert.match(html,/id="gatePaperSummary"[^>]*>/);
});

test('the paper page only reads /api/gate/paper and has no order, key or switch call',()=>{
 const urls=[...ui.matchAll(/fetch\('([^']+)'/g)].map(m=>m[1]);
 assert.deepEqual(urls,['/api/gate/paper']);
 assert.doesNotMatch(ui,/method\s*:|\/api\/(?:real|scalp|gate\/(?!paper))|apiKey|secret/i);
 const section=html.slice(html.indexOf('<section id="gatepaper"'),html.indexOf('<section id="livegate"'));
 assert.ok(section.length>100);
 assert.doesNotMatch(section,/<button|<input|<form/);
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
 const order=['누적 실현 손익','미실현 손익 합계','총 손익','오늘 매매','거래','승률','PF'].map(t=>sum.indexOf(t));
 assert.ok(order.every((x,i)=>x>=0&&(i===0||x>order[i-1])), 'the testnet tile order: '+order.join());
 assert.match(sum,/<span>PF<\/span><strong>0\.56<\/strong>/);
 const body=m.paperBodyHTML(s);
 assert.match(body,/하루 손실 한도 · 오늘 손실 \$0\.00 \/ 한도 \$754\.40 \(10%\)/);
 assert.match(body,/● 5분봉 신호 반영 중/);
 assert.ok(body.indexOf('gp-limit')<body.indexOf('gp-scanline')&&body.indexOf('gp-scanline')<body.indexOf('보유 중')&&body.indexOf('보유 중')<body.indexOf('종료된 거래'));
 assert.match(body,/총 12건 · 1 \/ 2쪽/);
 assert.equal((body.match(/<tr class="tn-scalp">/g)||[]).length, 10, '10 rows per page');
 assert.match(body,/단타·급변<\/span> <span class="vp-badge tn-scalp-score grade-b-plus">78점 B\+급<\/span>/);
 assert.match(body,/비상 손절/);assert.match(body,/<b>1회<\/b>/);
 assert.doesNotMatch(body,/삭제|data-scalp-delete|data-live-delete/, 'no delete on the paper list');
 const page2=m.paperClosedHTML(recent,{page:1});
 assert.equal((page2.match(/<tr class="tn-scalp">/g)||[]).length, 2);
 assert.match(m.paperClosedHTML([]),/아직 종료된 가상 거래가 없습니다/);
});
