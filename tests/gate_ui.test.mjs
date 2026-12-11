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
