import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gateNavBadge,gateHeadHTML,gateTradfiHTML,gatePositionsHTML,gateTestnetLayout,gateSummaryHTML,gateClosedHTML,GATE_DELETE_ATTR} from '../public/gate_testnet_ui.js';
import {testnetClosedHTML,liveReadinessHTML} from '../public/live_control.js';
import {evaluateReadiness} from '../ready_check.mjs';

const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const nav=fs.readFileSync(new URL('../public/workspace_nav.js',import.meta.url),'utf8');
const live=fs.readFileSync(new URL('../public/live_control.js',import.meta.url),'utf8');

test('sidebar: the testnet page is split into 테스트넷 - BingX and 테스트넷 - Gate (user 2026-12-11)',()=>{
 assert.match(html,/<a href="#live" class="navlink">[^\n]*>테스트넷 - BingX<\/span>/);
 assert.match(html,/<a href="#livegate" class="navlink">[^\n]*>테스트넷 - Gate<\/span><span class="navright" id="navGateMode">/);
 assert.match(html,/<section id="livegate" [^>]*data-workspace-route="livegate"/);
 assert.match(html,/<script type="module" src="\/gate_testnet_ui\.js"><\/script>/);
 assert.match(html,/<a href="#livegate"><span>◉<\/span>테스트넷 Gate<\/a>/,'mobile bottom bar too');
 assert.match(nav,/livegate: '테스트넷 - Gate'/);assert.match(nav,/live: '테스트넷 - BingX'/);
 // The BingX page keeps its own label when the server reports its mode (no more plain '테스트넷 단타').
 assert.match(live,/\['navLiveLabel',o\.mode==='LIVE'\?'실매매 - BingX':'테스트넷 - BingX'\]/);
});

test('테스트넷 - Gate: badge, switch and not-configured note',()=>{
 assert.equal(gateNavBadge({configured:true,mode:'TESTNET'}),'TESTNET');
 assert.equal(gateNavBadge({configured:false,mode:'OFF'}),'OFF');
 assert.equal(gateNavBadge(null),'OFF');
 const on=gateHeadHTML({configured:true,mode:'TESTNET',armed:true});
 assert.match(on,/Gate\.io 테스트넷/);assert.match(on,/● ON/);assert.match(on,/data-gate-page-disarm/);
 const off=gateHeadHTML({configured:true,mode:'TESTNET',armed:false});
 assert.match(off,/○ OFF/);assert.match(off,/data-gate-page-arm/);
 const unset=gateHeadHTML({configured:false,mode:'OFF',refused:'LIVE_CONFIRM_REQUIRED'});
 assert.match(unset,/SCALP_GATE_MODE/);assert.doesNotMatch(unset,/data-gate-page-arm/);
 assert.match(gateHeadHTML({configured:true,mode:'TESTNET',armed:true,blocked:'X',blockedKo:'<b>'}),/&lt;b&gt;/,'escaped');
});

test('테스트넷 - Gate: the TradFi line and the position cards',()=>{
 assert.equal(gateTradfiHTML({}),'');
 const t=gateTradfiHTML({tradfi:{eligible:['XOMUSDT','GLDUSDT'],held:[{symbol:'ABCUSDT',reason:'NO_VOLUME'}],types:{stocks:2,metals:1}}});
 assert.match(t,/주식·지수 등 2종목 감시/);assert.match(t,/주식 2 · 금속 1/);assert.match(t,/1종목 제외/);
 assert.match(gatePositionsHTML({positions:[]}),/보유 중인 Gate\.io 단타 포지션이 없습니다/);
 const card=gatePositionsHTML({positions:[{id:'g1',status:'OPEN',symbol:'SOLUSDT',venueSymbol:'SOL-USDT',direction:'LONG',size:2,avg:150,targets:[151],parts:[2],tpDone:[false],stop:148}]});
 assert.match(card,/SOL/);assert.doesNotMatch(card,/data-testnet-close/,'LIVE / no testnet parts: read-only cards');
});

// "ui도 아예 같게 해줘" (user 2026-12-11): the testnet Gate page is laid out like 테스트넷 - BingX.
const POS={id:'g1',status:'OPEN',symbol:'SOLUSDT',venueSymbol:'SOL-USDT',direction:'LONG',size:2,avg:150,targets:[151],parts:[2],tpDone:[false],stop:148,unrealized:3.5};
const TN={signal:null,scalp:{armed:true},armed:true,partial:false,killSwitch:false,scalpOnly:true,
 budget:{dailyLossPct:15,marginCapPct:60,limitUSD:450,lossUSD:0,equityUSD:3000},
 stats:{all:{trades:2,wins:1,netUSD:4.2,winRatePct:50,profitFactor:1.8,todayTrades:1,todayWins:1,todayNetUSD:6},scalpScan:{trades:2,netUSD:4.2}}};
const CLOSED=[{id:'c1',symbol:'XRPUSDT',direction:'SHORT',openedAt:1,closedAt:2,closeReasonKo:'목표',netUSD:6,netSource:'EXCHANGE',leverage:5,margin:{initialUSD:20,totalUSD:20}},
 {id:'c2',symbol:'DOGEUSDT',direction:'LONG',openedAt:3,closedAt:4,closeReasonKo:'손절',netUSD:-1.8,netSource:'ESTIMATE',leverage:5,margin:{initialUSD:20,totalUSD:20}}];

test('테스트넷 - Gate page uses the 테스트넷 - BingX layout and its own routes',()=>{
 const sect=html.slice(html.indexOf('<section id="livegate"'),html.indexOf('<section id="orderflow"'));
 // Same blocks in the same order as the BingX testnet page.
 const order=['gateSummarySection','gateActions','gateBudget','gateBudgetEdit','gateScanStatus','gatePositions','gateClosed','gatePumpSection','gateDetailsSection','gateReadySection','gateReasonSection','설명 · 안전 장치'];
 let at=-1;for(const id of order){const i=sect.indexOf(id);assert.ok(i>at,`${id} in order`);at=i}
 assert.match(sect,/테스트넷 손익 요약/);assert.match(sect,/누적 손익 초기화/);assert.match(sect,/id="gateArm">활성화/);assert.match(sect,/id="gateDisarm">비활성화/);
 assert.match(sect,/종료된 거래/);assert.match(sect,/단타 신호·진입·건너뜀/);assert.match(sect,/사유 설명 보기/);
 const ui=fs.readFileSync(new URL('../public/gate_testnet_ui.js',import.meta.url),'utf8');
 // Every action goes to the Gate.io testnet routes, never the BingX testnet ones (the shared limits form aside).
 for(const r of ['/api/scalp/gate/testnet-close','/api/scalp/gate/testnet-reset-pnl','/api/scalp/gate/testnet-clear-stop','/api/scalp/gate/testnet-delete','/api/scalp/gate/arm','/api/scalp/gate/disarm'])assert.ok(ui.includes(r),r);
 for(const r of ['/api/live/testnet-close','/api/live/testnet-reset-pnl','/api/live/delete','/api/live/arm','/api/live/kill'])assert.ok(!ui.includes(r),r);
});

test('테스트넷 - Gate: summary, close buttons and closed trades on the testnet',()=>{
 const s={configured:true,mode:'TESTNET',armed:true,positions:[POS],closed:CLOSED,testnet:TN};
 assert.equal(gateTestnetLayout(s),true);assert.equal(gateTestnetLayout({...s,mode:'LIVE'}),false);assert.equal(gateTestnetLayout({...s,testnet:undefined}),false);
 const sum=gateSummaryHTML(s);
 assert.match(sum,/누적 실현 손익/);assert.match(sum,/\+\$4\.20/);assert.match(sum,/미실현 손익 합계/);assert.match(sum,/\+\$3\.50/);assert.match(sum,/오늘 매매/);
 assert.match(gatePositionsHTML(s),/data-testnet-close="g1"/,'전량 청산 on the testnet');
 assert.match(gatePositionsHTML({...s,positions:[]}),/단타 진입을 기다리는 중/);
 assert.match(gatePositionsHTML({...s,armed:false,positions:[]}),/“활성화”를 눌러야/);
 const list=gateClosedHTML(s);
 assert.match(list,/XRPUSDT/);assert.match(list,/DOGEUSDT/);
 assert.ok(list.includes(`${GATE_DELETE_ATTR}="c1"`),'Gate delete route');
 assert.doesNotMatch(list,/data-scalp-delete=/,'the BingX page\'s delete handler never sees a Gate row');
 // The BingX page's own list keeps its delete button.
 assert.match(testnetClosedHTML({scalp:{closed:CLOSED},testnet:TN}),/data-scalp-delete="c1"/);
});

test('server: Gate.io testnet routes are testnet-only and the status carries the testnet parts',()=>{
 const srv=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(srv,/return response\(res,200,\{\.\.\.st,configured:true,\.\.\.gateTestnetView\(st\)\}\)/);
 assert.match(srv,/function gateTestnetView\(st\)\{\r?\n if\(!scalpGateExec\|\|SCALP_GATE_EXEC\.mode!=='TESTNET'\)return \{\};/);
 assert.match(srv,/pathname\.startsWith\('\/api\/scalp\/gate\/testnet-'\)&&req\.method==='POST'\)\{\r?\n[^\n]*\n   if\(!scalpGateExec\|\|SCALP_GATE_EXEC\.mode!=='TESTNET'\)return response\(res,409/);
 assert.match(srv,/scalpGateExec\.closeTestnetPosition\(body\.key\)/);
});

test('실계좌 준비 점검 on the Gate page: counted on the Gate.io testnet scalp\'s own trades, read only',()=>{
 const srv=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 const view=srv.slice(srv.indexOf('function gateTestnetView(st)'),srv.indexOf('function syncGateTestnetBudget()'));
 assert.match(view,/evaluateReadiness\(\{scalpRows:scalpGateExec\.readinessRows\(\)/);
 assert.match(view,/quickRows:scalpGateExec\.pumpQuickReadinessRows\(\)/);
 assert.doesNotMatch(view,/readyNotifier|scalpExec\./,'no BingX rows and no Telegram message from the Gate page');
 assert.match(view,/return \{testnet,pumpAlerts,liveReadiness\}/);
 assert.match(html,/id="gateReadySection" hidden><h4>실계좌 준비 점검 <small>Gate 테스트넷 결과로 점검 · 조회 전용/);
 const sum=evaluateReadiness({scalpRows:[],pumpRecords:[],quickRows:[]});
 const out=liveReadinessHTML({at:sum.at,criteria:sum.criteria,scope:null,groups:sum.groups});
 assert.match(out,/class="ready-groups"/);
 assert.equal((out.match(/<li /g)||[]).length,sum.groups.length);
});

test('Gate.io testnet notices follow the BingX testnet scalp: page notice with TESTNET_ALERTS, no Telegram (user 2026-12-11 "둘 다 맞추기")',()=>{
 const srv=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 const ctor=srv.slice(srv.indexOf('scalpGateExec=new ScalpExecutor('),srv.indexOf("if(gateTestnet)gateTestnetBudget.register('scalp'"));
 assert.match(ctor,/onEvent:gateTestnet\?ev=>scalpNotice\(ev,\{prefix:'\[Gate\.io\] '\}\):ev=>\{const t=scalpEventText\(ev\);if\(t\)void sendTradeTelegram\(`\[Gate\.io\] \$\{t\}`\)\}/);
 const notice=srv.slice(srv.indexOf('function scalpNotice('),srv.indexOf('function scalpNotice(')+400);
 assert.match(notice,/if\(!CONFIG\.testnetAlerts\)return;/);
 assert.doesNotMatch(notice,/sendTradeTelegram|telegram/i,'the testnet notice never goes to Telegram');
});
