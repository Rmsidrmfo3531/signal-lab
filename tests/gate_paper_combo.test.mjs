import test from 'node:test';
import assert from 'node:assert/strict';
import {paperSignalConfig,PAPER_COMBOS,GATE_PAPER_COMBO_DEFAULT,GatePaperAccount} from '../gate_paper.mjs';
import {paperBodyHTML} from '../public/gate_virtual_ui.js';

const base={steps:[2,2,4,6],maxHoldMin:960,fullStepMaxHoldMin:480,finalLineRoePct:75,sideMult:{SHORT:0.5},tpNetPct:0.8};

test('best combination applies only to entries at or after its switch time; the real config is untouched',()=>{
 assert.equal(GATE_PAPER_COMBO_DEFAULT,'best-s75');
 const combo={key:'best-s75',from:1000};
 assert.equal(paperSignalConfig(base,{at:999},combo),base,'older entry keeps the package rules');
 const c=paperSignalConfig(base,{at:1000},combo);
 assert.deepEqual(c.steps,[4,2,4,6]);assert.equal(c.fullStepFinalLineRoePct,60);assert.equal(c.fullStepMaxHoldMin,180);assert.equal(c.maxHoldMin,360);
 assert.equal(c.sideMult.SHORT,0.75);assert.equal(c.tpNetPct,0.8);
 assert.deepEqual(base.steps,[2,2,4,6]);assert.equal(base.sideMult.SHORT,0.5,'not mutated');
 assert.equal(paperSignalConfig(base,{at:5000},null),base,'off: package rules');
 assert.ok(PAPER_COMBOS['best-s75'].label.includes('최고 조합'));
});

test('switch time is saved once and kept; combo off gives null',()=>{
 const a=Object.create(GatePaperAccount.prototype);a.comboKey='best-s75';a.state={};a.now=()=>5;
 assert.deepEqual(a.comboState(100),{key:'best-s75',from:100});
 assert.deepEqual(a.comboState(200),{key:'best-s75',from:100},'kept after restart / later checks');
 a.comboKey=null;assert.equal(a.comboState(300),null);
});

test('page shows the combination chip with its start',()=>{
 const html=paperBodyHTML({enabled:true,startedAt:1,capitalUSD:7544,capitalKRW:1e7,lastRunAt:2,result:{positions:[],recent:[],days:[],combo:{key:'best-s75',label:'최고 조합 · 숏 0.75배',detail:'첫 진입 2배',from:Date.UTC(2026,11,16,4)}}});
 assert.match(html,/gp-combo[^>]*>최고 조합 · 숏 0\.75배 · .*부터 진입/);
});

test('paperRun: an entry after the switch uses the best combination (first step 4 of 16 units, max hold 6 h)', async () => {
 const {paperRun}=await import('../gate_paper.mjs');
 const {scalpGateExecConfig}=await import('../gateio_scalp_adapter.mjs');
 const config=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
 const BAR=300000,H=3600000,S=1000,end=Date.parse('2026-12-16T03:05:00Z');
 const sig={kind:'MOVE_REVERSAL',at:end-2*H+20*S,barAt:end-2*H,entered:true,symbol:'AAAUSDT',score:{score:85},plan:{entry:100},direction:'LONG'};
 const l=[];for(let t=end-6*H;t<end;t+=BAR)l.push({t,o:100,h:100.05,l:99.95,c:100});
 const run=combo=>paperRun({config,signals:[sig],bars:new Map([['AAAUSDT',l]]),samples:new Map(),entryOpens:{},rates:new Map([['AAAUSDT',0.0005]]),capitalUSD:7544,krwPerUsd:1330,startedAt:end-3*H,end,now:end+20*S,combo});
 const off=run(null),on=run({key:'best-s75',from:0}),later=run({key:'best-s75',from:end});
 assert.equal(off.positions.length,1);assert.equal(on.positions.length,1);
 const m=r=>r.positions[0].marginUSD??r.positions[0].filledMarginUSD;
 assert.ok(Number.isFinite(m(off))&&Number.isFinite(m(on)),'first-step margin shown');
 assert.ok(m(on)>m(off)*1.2,`combo first step larger: ${m(on)} vs ${m(off)}`);
 assert.equal(m(later),m(off),'entries before the switch keep the package rules');
 assert.equal(on.combo.key,'best-s75');assert.equal(off.combo,null);
});
