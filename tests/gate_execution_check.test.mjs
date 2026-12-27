import test from 'node:test';
import assert from 'node:assert/strict';
import {normal,allocation} from '../research/gate_scalp/replay.mjs';
import {pairedResults,budgetCases,compareLastAdd,compareRunner} from '../research/gate_scalp/execution_check.mjs';
import {FILL_LADDERS} from '../fill_study.mjs';

const barMs=300_000;
const signalAt=Date.UTC(2026,2,1);
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,a+' '+b);

test('change the last order only, and compare with a proportional cut to the same total',()=>{
  for (const steps of [[1,3,5],[4,2,4,6],[1,2,4,9]]) {
    const original=Object.freeze({...normal,steps:Object.freeze(steps)});
    const {base,uniform,lastHalf}=budgetCases(original);
    assert.equal(base,original);
    assert.equal(uniform.steps,original.steps);
    assert.equal(uniform.coin,lastHalf.coin);
    for(const score of [75,80,85,90,100]) for(const d of [1,-1]) {
      const split=p=>p.steps.map(w=>w*allocation({score,d},p)/p.steps.reduce((a,b)=>a+b,0));
      const compare=split(lastHalf);
      split(original).forEach((size,i)=>near(compare[i],i===steps.length-1 ? size/2 : size));
    }
  }
  for(const steps of [[1],[1,0,3],[5,NaN],[-1,1]])assert.throws(()=>budgetCases({...normal,steps}),/INVALID_LADDER/);
});

test('pair by signal, symbol and direction, not entry time or exit order',()=>{
  const trade=(symbol,net,filled=1,direction='LONG')=>({signalAt,symbol,net,filled,direction});
  const a=[trade('X',5),trade('Z',-2),trade('Y',3)];
  const b=[trade('Z',4,2),trade('X',-1,1,'SHORT'),trade('X',7)];
  const r=pairedResults(a,b);
  assert.deepEqual([r.common,r.onlyX,r.onlyY,r.plus,r.overturn,r.stepsDifferent],[2,1,1,2,1,1]);
  assert.equal(r.delta,8);
  assert.equal(r.netDifference,4);
  assert.equal(pairedResults([],b).avgError,null);
  assert.throws(()=>pairedResults(a,[...b,b[0]]),/DUPLICATE_TRADE/);
  assert.throws(()=>pairedResults(a,[trade('X',NaN)]),/INVALID_OR_DUPLICATE_TRADE/);
});

function windowData(symbol) {
  const bars=Array.from({length:12},(_,i)=>[signalAt+i*barMs,100,102,99.5,101]);
  const minute=Array.from({length:60},(_,i)=>[signalAt+i*60_000,100,102,99.5,101]);
  const rows=FILL_LADDERS.map((_,k)=>[0,k,'TAKE',1,25,100,12,20,null,[[2,0,0],[2,2,0]]]);
  return {entryAt:signalAt,entry:100,d:1,direction:'LONG',symbol,lev:5,
    atr:1,score:75,year:'2026',strict:true,x:{trend:'range'},btc:{trend:'range'},
    bars,minute,sample:'shock',second:{rows},movePct:4};
}
test('the two resolutions and their no-gap subset use complete seconds paths for both arms',()=>{
  const a=windowData('ALFA'),b=windowData('BETA'),c=windowData('GAMMA'),d=windowData('DELTA');
  b.minuteGaps=1;
  c.second.rows[8][2]='NO_PRICE';
  delete d.minute;
  delete d.sample;
  const runs=compareRunner([a,b,c,d]);
  assert.equal(runs.length,52);
  const choose=sample=>runs.find(r=>r.sample===sample && r.slots===3 && r.name==='seconds');
  assert.equal(choose('tape').signals,4);
  assert.equal(choose('all3').signals,2);
  assert.equal(choose('even').signals,1);
  assert.equal(choose('all3').cross.common,2);
  assert.equal(choose('even').currentTape.avgError,0);
  assert.ok(runs.every(r=>r.sample!=='tape'||!r.name.startsWith('m1')));
  const budget=compareLastAdd([a,b,c,d]);
  assert.ok(budget.length>0);
  for(const row of budget) {
    near(row.delta,row.pair.netDifference);
    assert.equal(row.pair.common+row.pair.onlyY,row.n);
  }
});
