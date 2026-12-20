import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {GateStrategyTrial,TRIAL_FILE} from '../gate_strategy_trial.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {strategyHTML} from '../public/gate_slot_pair_ui.js';

const T=Date.parse('2026-12-19T04:00:00Z'),BAR=300000;
const config=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
const names=Array.from({length:12},(_,i)=>'COIN'+i+'USDT');
const sig=(i,direction='SHORT',barAt=T,movePct=6)=>({kind:'MOVE_REVERSAL',at:barAt+5000,barAt,
 entered:true,symbol:names[i],score:{score:82},plan:{entry:100},direction,trend4h:direction==='LONG'?'up':'down',btcTrend4h:direction==='LONG'?'up':'down',
 evidence:{movePct,moveAtr:4,retracedPct:22,climaxVolumeRatio:6,rsiPeak:direction==='LONG'?20:80,rejection:'WICK',interval:'5m'}});
const pack=(time,signals=[],price=100,extra={})=>({now:time,config,signals,capitalKRW:10000000,fx:1250,
 rates:new Map(names.map(s=>[s,.0005])),marks:new Map(names.map((s,i)=>[s,{at:time,mark:typeof price==='function'?price(i):price}])),addLog:{},...extra});
function make(directory){
 const pair=new GateStrategyTrial({directory});pair.tick(pack(T));return pair;
}
function temp(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'abc-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;
}
const saved=(score,rsiExtreme)=>({symbol:names[0],at:T+5000,barAt:T,plan:{entry:100},direction:'LONG',score:{score,breakdown:{rsiExtreme}}});
test('independent books use the same 9M start, regrade each signal and cap leverage without modifying the feed',()=>{
 const a=make(),e=saved(81,5),old=structuredClone(e);
 a.tick(pack(T+5000,[e,e],100,{fx:1500}));
 assert.deepEqual(e,old);
 const s=a.status(),{live,paper,A,B,C}=s.books;
 assert.equal(s.capitalUSD,7200);assert.equal(s.fx,1250);assert.equal(s.signals,1);
 for(const b of Object.values(s.books)){
  assert.equal(b.entries,1);assert.ok(b.mddPct<0);assert.ok(b.netUSD<0);
  assert.ok(Math.abs(b.netUSD+b.feesUSD+b.slipUSD)<.001);
 }
 assert.equal(paper.positions[0].score,81);assert.equal(live.positions[0].score,81);
 assert.equal(A.positions[0].grade,'A');assert.equal(B.positions[0].grade,'B+');
 assert.equal(C.positions[0].score,76);assert.equal(B.positions[0].leverage,10);
 assert.equal(C.positions[0].leverage,5);assert.ok(A.marginUSD>B.marginUSD);
 assert.ok(Math.abs(C.slipUSD*2-B.slipUSD)<.01);
});
test('RSI removal changes entry eligibility, missing points do not silently become zero',()=>{
 for(const pts of [5,undefined]){
  const a=make();a.tick(pack(T+5000,[saved(74,pts)]));
  const {A,B,C}=a.status().books;
  assert.equal(A.entries,1);assert.equal(B.entries,0);assert.equal(C.entries,0);
  assert.equal(B.rejected[pts?'SCORE_BELOW_MINIMUM':'RSI_UNKNOWN'],1);
 }
});
test('5% short floor is inclusive and does not exclude the live control',()=>{
 for(const move of [4.99,5]){
  const a=make();a.tick(pack(T+5000,[sig(0,'SHORT',T,move)]));
  const {live,paper,A}=a.status().books;
  assert.equal(live.entries,1);assert.equal(A.entries,move===5?1:0);assert.equal(paper.entries,A.entries);
  if(A.entries)assert.ok(paper.slipUSD>A.slipUSD);
 }
});
test('no stale or retroactive fills and no partial writes or silent resets',t=>{
 const dir=temp(t),a=make(dir);
 a.tick(pack(T+5000,[sig(0),sig(1,'LONG',T-BAR)],100,{rates:new Map()}));
 assert.deepEqual(a.watched(),[names[0]]);
 a.tick(pack(T+10000,[sig(0)],100,{marks:new Map()}));assert.equal(a.status().waiting,1);
 const b=new GateStrategyTrial({directory:dir});assert.deepEqual(b.status(),a.status());
 b.tick(pack(T+BAR,[sig(0)]));assert.equal(b.status().expired,1);assert.deepEqual(b.positions(),[]);
 fs.mkdirSync(path.join(dir,TRIAL_FILE+'.tmp'));
 const before=b.status();
 assert.throws(()=>b.tick(pack(T+BAR+5000,[sig(1,'LONG',T+BAR)])));
 assert.deepEqual(b.status(),before);
 fs.writeFileSync(path.join(dir,TRIAL_FILE),JSON.stringify({...b.state,capital:1}));
 assert.throws(()=>new GateStrategyTrial({directory:dir}),/STRATEGY_STATE/);
});
test('common entry, time exit and next KST day settle without double counting costs',()=>{
 const a=make();a.tick(pack(T+5000,[saved(85,5)]));
 a.tick(pack(T+22000000,[],99.9));a.tick(pack(T+86400000));
 const s=a.status();
 for(const b of Object.values(s.books)){
  assert.equal(b.trades,1);assert.equal(b.lossDays,1);assert.equal(b.winPct,0);
  assert.equal(b.realizedUSD,b.netUSD);assert.equal(b.positions.length,0);
 }
 s.profiles={...s.profiles,A:{...s.profiles.A,label:'<img>'}};
 const html=strategyHTML(s,s.asOf);
 assert.ok(!html.includes('<img>'));assert.match(html,/&lt;img&gt;/);assert.match(html,/9,000,000원/);
});
test('a restart with active positions preserves the next step and the original data files',t=>{
 const directory=temp(t);
 const a=make(directory);
 const original=fs.readdirSync(directory);
 a.tick(pack(T+5000,[sig(0,'LONG')]));
 const b=new GateStrategyTrial({directory});
 for(const instance of [a,b])instance.tick(pack(T+10000,[sig(0,'LONG')],96.5));
 assert.deepEqual(a.status(),b.status());
 assert.equal(a.status().books.A.positions[0].filled,2);
 assert.equal(a.status().books.C.positions[0].filled,1);
 assert.deepEqual(fs.readdirSync(directory),original);
});

test('new forward grid is isolated, uses actual signal close and never backfills drifted trades',t=>{
 const directory=temp(t),trial=make(directory),input=pack(T+5000,[{...saved(85,0),candle:{close:100}}],100.12);
 const a=new GateStrategyTrial({directory,preparation:true});a.tick(pack(T));
 trial.tick(input);
 const file=path.join(directory,TRIAL_FILE),initial=fs.readFileSync(file,'utf8');
 a.tick(input);a.tick(pack(T+6000,[],100));
 const s=a.status();
 assert.equal(Object.keys(s.books).length,17);
 assert.equal(s.books['C-3@5G'].entries,0);
 assert.equal(s.books['C-3@5G'].rejected.ENTRY_DRIFT,1);
 assert.equal(s.books['C-5@5G'].entries,1);
 assert.ok(s.books['C-5@5G'].marginUSD<=s.capitalUSD*.05);
 assert.ok(s.books['C-5@10G'].marginUSD>s.books['C-5@5G'].marginUSD);
 assert.deepEqual(new GateStrategyTrial({directory,preparation:true}).status(),s);
 assert.equal(fs.readFileSync(file,'utf8'),initial);
 assert.match(strategyHTML({...trial.status(),preparation:s},T+6000),/C-3@5G/);
});
test('protective forward books pause new entries, latch adds, reset next KST day',async()=>{
 const {paperLedger:g}=await import('../gate_slot_pair.mjs');
 const b=g.book(100);g.update(b,T);
 b.balance=99;assert.equal(g.protect(b,T).paused,true);assert.equal(g.protect(b,T).stopped,false);
 b.balance=100;assert.equal(g.protect(b,T).paused,false);
 b.balance=98;assert.equal(g.protect(b,T).stopped,true);
 b.balance=101;assert.equal(g.protect(b,T).stopped,true);
 assert.equal(g.protect(b,T+86400000).stopped,false);
});
