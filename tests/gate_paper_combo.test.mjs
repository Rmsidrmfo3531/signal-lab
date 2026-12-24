import test from 'node:test';
import assert from 'node:assert/strict';
import {paperSignalConfig,PAPER_COMBOS,GATE_PAPER_COMBO_DEFAULT,GatePaperAccount} from '../gate_paper.mjs';
import {paperBodyHTML} from '../public/gate_virtual_ui.js';

const base={steps:[2,2,4,6],maxHoldMin:960,fullStepMaxHoldMin:480,finalLineRoePct:75,sideMult:{SHORT:0.5},tpNetPct:0.8};

test('best combination applies only to entries at or after its switch time; prev combo is preserved and real config is untouched',()=>{
 assert.equal(GATE_PAPER_COMBO_DEFAULT,'adds4-free'); // since 2026-12-25 (tests/gate_paper_unlimited.test.mjs)
 const combo={key:'best-s75',from:1000};
 assert.equal(paperSignalConfig(base,{at:999},combo),base,'older entry keeps the package rules');
 const c=paperSignalConfig(base,{at:1000},combo);
 assert.deepEqual(c.steps,[4,2,4,6]);assert.equal(c.fullStepFinalLineRoePct,60);assert.equal(c.fullStepMaxHoldMin,180);assert.equal(c.maxHoldMin,360);
 assert.equal(c.sideMult.SHORT,0.75);assert.equal(c.tpNetPct,0.8);
 assert.deepEqual(base.steps,[2,2,4,6]);assert.equal(base.sideMult.SHORT,0.5,'not mutated');
 assert.equal(paperSignalConfig(base,{at:5000},null),base,'off: package rules');
 assert.ok(PAPER_COMBOS['best-s75'].label.includes('최고 조합'));
 // v2 upgrades spacingMinPct -> 4, shortMinMovePct -> 5, blockSideDepth -> 3 while preserving prev combo for earlier trades.
 const v2={key:'best-s75-v2',from:2000,prev:combo};
 assert.equal(paperSignalConfig(base,{at:999},v2),base,'before prev keeps base');
 const mid=paperSignalConfig(base,{at:1500},v2);
 assert.equal(mid.sideMult.SHORT,0.75);assert.equal(mid.spacingMinPct,undefined,'between prev and v2 keeps best-s75');
 const after=paperSignalConfig(base,{at:2000},v2);
 assert.equal(after.spacingMinPct,4);assert.equal(after.shortMinMovePct,5);assert.equal(after.sideMult.SHORT,0.75);
 assert.equal(PAPER_COMBOS['best-s75-v2'].blockSideDepth,3);
});

test('switch time is saved once and switching combos chains prev; combo off gives null',()=>{
 const a=Object.create(GatePaperAccount.prototype);a.comboKey='best-s75';a.state={};a.now=()=>5;
 assert.deepEqual(a.comboState(100),{key:'best-s75',from:100});
 assert.deepEqual(a.comboState(200),{key:'best-s75',from:100},'kept after restart / later checks');
 a.comboKey='best-s75-v2';
 assert.deepEqual(a.comboState(300),{key:'best-s75-v2',from:300,prev:{key:'best-s75',from:100}},'chains previous combo');
 assert.deepEqual(a.comboState(400),{key:'best-s75-v2',from:300,prev:{key:'best-s75',from:100}},'kept after restart');
 a.comboKey=null;assert.equal(a.comboState(500),null);
});

test('page shows the combination chip with its start',()=>{
 const html=paperBodyHTML({enabled:true,startedAt:1,capitalUSD:7544,capitalKRW:1e7,lastRunAt:2,result:{positions:[],recent:[],days:[],combo:{key:'best-s75-v2',label:'최고 조합 v2 · 숏 0.75배',detail:'추매 최소 간격 4%',from:Date.UTC(2026,11,16,4),shortMinMovePct:5}}});
 assert.match(html,/gp-combo[^>]*>최고 조합 v2 · 숏 0\.75배 · .*부터 진입/);
});

test('paperRun: best-s75-v2 enforces 4% spacing, 5% short move floor, and step-3 same-side block after switch without touching real config', async () => {
 const {paperRun}=await import('../gate_paper.mjs');
 const {scalpGateExecConfig,gateLiveRunConfig}=await import('../gateio_scalp_adapter.mjs');
 const config=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
 const liveRun=gateLiveRunConfig(config);
 assert.equal(liveRun.ladderSpacingMinPct??3,3,'real Gate spacing stays 3%');
 assert.equal(liveRun.shortMinMovePct??0,0,'real Gate shortMinMovePct stays 0');
 const BAR=300000,H=3600000,S=1000,end=Date.parse('2026-12-16T03:05:00Z');
 const evL=m=>({movePct:m,moveAtr:4,retracedPct:22,climaxVolumeRatio:6,rsiPeak:20,rejection:'WICK',interval:'5m'});
 const evS=m=>({movePct:m,moveAtr:4,retracedPct:22,climaxVolumeRatio:6,rsiPeak:80,rejection:'WICK',interval:'5m'});
 const sig={kind:'MOVE_REVERSAL',at:end-2*H+20*S,barAt:end-2*H,entered:true,symbol:'AAAUSDT',score:{score:85},plan:{entry:100},direction:'LONG',trend4h:'up',btcTrend4h:'up',evidence:evL(3.2)};
 const shortSmall={kind:'MOVE_REVERSAL',at:end-2*H+25*S,barAt:end-2*H,entered:true,symbol:'BBBUSDT',score:{score:85},plan:{entry:100},direction:'SHORT',trend4h:'down',btcTrend4h:'down',evidence:evS(3.8)};
 const shortBig={kind:'MOVE_REVERSAL',at:end-2*H+30*S,barAt:end-2*H,entered:true,symbol:'CCCUSDT',score:{score:85},plan:{entry:100},direction:'SHORT',trend4h:'down',btcTrend4h:'down',evidence:evS(6.2)};
 const flat=[];for(let t=end-6*H;t<end;t+=BAR)flat.push({t,o:100,h:100.05,l:99.95,c:100});
 const bars=new Map([['AAAUSDT',flat],['BBBUSDT',flat],['CCCUSDT',flat]]);
 const rates=new Map([['AAAUSDT',0.0005],['BBBUSDT',0.0005],['CCCUSDT',0.0005]]);
 const run=combo=>paperRun({config,signals:[sig,shortSmall,shortBig],bars,samples:new Map(),entryOpens:{},rates,capitalUSD:7544,krwPerUsd:1330,startedAt:end-3*H,end,now:end+20*S,combo});
 const off=run(null),v2=run({key:'best-s75-v2',from:0}),later=run({key:'best-s75-v2',from:end});
 assert.equal(off.positions.length,3,'without v2 all three enter');
 assert.equal(v2.positions.length,2,'v2 skips SHORT < 5% while keeping LONG 3.2% and SHORT 6.2%');
 assert.ok(!v2.positions.some(p=>p.symbol==='BBBUSDT'),'small short skipped');
 assert.ok(v2.positions.some(p=>p.symbol==='AAAUSDT'),'long 3.2% still enters');
 assert.ok(v2.positions.some(p=>p.symbol==='CCCUSDT'),'short 6.2% still enters');
 assert.ok(v2.skips.some(x=>x.symbol==='BBBUSDT'&&x.reason==='SHORT_MOVE_TOO_SMALL'),'skip logged for UI');
 assert.ok(v2.skipCounts.some(c=>c.reason==='SHORT_MOVE_TOO_SMALL'&&c.count===1));
 assert.equal(off.positions.find(p=>p.symbol==='AAAUSDT').spacingPct,3,'baseline minimum spacing is 3%');
 assert.equal(v2.positions.find(p=>p.symbol==='AAAUSDT').spacingPct,3.375,'minimum spacing raised to 4% (capped at 0.45*75/10=3.375% at 10x)');
 assert.equal(v2.combo.key,'best-s75-v2');assert.equal(v2.combo.shortMinMovePct,5);
 assert.equal(later.positions.length,3,'entries before v2 switch keep earlier rules');

 // Step-3 same-side block: AAAUSDT drops -9% (fills step 2 at -3.375% and step 3 at -6.75%) -> new LONG DDDUSDT is blocked, SHORT EEEUSDT still allowed.
 const t0=end-2*H;
 const dropBars=[];for(let t=end-6*H;t<end;t+=BAR){const p=t<t0?100:t===t0?100:t===t0+BAR?95.5:91.0;dropBars.push({t,o:p,h:p+0.05,l:p-0.05,c:p})}
 const dddSig={kind:'MOVE_REVERSAL',at:t0+4*BAR+10*S,barAt:t0+4*BAR,entered:true,symbol:'DDDUSDT',score:{score:85},plan:{entry:100},direction:'LONG',trend4h:'up',btcTrend4h:'up',evidence:evL(4.5)};
 const eeeSig={kind:'MOVE_REVERSAL',at:t0+4*BAR+15*S,barAt:t0+4*BAR,entered:true,symbol:'EEEUSDT',score:{score:85},plan:{entry:100},direction:'SHORT',trend4h:'down',btcTrend4h:'down',evidence:evS(6.0)};
 const rDeep=paperRun({config,signals:[sig,dddSig,eeeSig],
  bars:new Map([['AAAUSDT',dropBars],['DDDUSDT',flat],['EEEUSDT',flat]]),samples:new Map(),entryOpens:{},
  rates:new Map([['AAAUSDT',0.0005],['DDDUSDT',0.0005],['EEEUSDT',0.0005]]),
  capitalUSD:7544,krwPerUsd:1330,startedAt:end-3*H,end,now:end+20*S,combo:{key:'best-s75-v2',from:0}});
 assert.ok(rDeep.positions.find(p=>p.symbol==='AAAUSDT').filled>=3,'AAA reached step 3');
 assert.ok(!rDeep.positions.some(p=>p.symbol==='DDDUSDT'),'same-side LONG blocked while AAA is at step 3');
 assert.ok(rDeep.positions.some(p=>p.symbol==='EEEUSDT'),'opposite-side SHORT still allowed');
 assert.ok(rDeep.skips.some(x=>x.symbol==='DDDUSDT'&&x.reason==='DEEP_SAME_SIDE_BLOCKED'),'deep3 block logged with Korean-mapped code');
});

