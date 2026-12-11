import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gateNavBadge,gateHeadHTML,gateTradfiHTML,gatePositionsHTML} from '../public/gate_testnet_ui.js';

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
 assert.match(card,/SOL/);assert.doesNotMatch(card,/data-testnet-close/,'no BingX testnet close button on the Gate page');
});
