// The Gate.io page after the Gate.io testnet was removed (user 2026-12-11 "테스트넷 gate 도 지워줘"): one page for the
// real-account Gate.io scalp, no testnet layout, budget, reset or delete.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gateNavBadge,gateHeadHTML,gatePositionsHTML} from '../public/gate_ui.js';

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
