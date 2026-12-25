// 추매 횟수 × 최대 포지션 (Sung 2026-12-24 14:05): 24 paper books on one feed. No order anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {GateStrategyTrial,gridVerdict,GRID_RULES} from '../gate_strategy_trial.mjs';
import {GRID_PROFILES,GRID_STEPS,GRID_OPEN,GROW_PROFILES,gridId} from '../gate_strategy_variants.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {strategyHTML} from '../public/gate_slot_pair_ui.js';

const T=Date.parse('2026-12-24T06:00:00Z'),BAR=300000,D=86400000,config=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
const names=Array.from({length:14},(_,i)=>'COIN'+i+'USDT');
const sig=(i,score=82,barAt=T,direction='LONG')=>({kind:'MOVE_REVERSAL',at:barAt+5000+i,barAt,entered:true,symbol:names[i],score:{score,breakdown:{rsiExtreme:0}},plan:{entry:100},direction,trend4h:'range',btcTrend4h:'range',withTrend:null});
const pack=(now,signals=[],px=()=>100)=>({now,config,signals,fx:1250,rates:new Map(names.map(s=>[s,.00075])),marks:new Map(names.map((s,i)=>[s,{at:now,mark:px(i),last:px(i)}])),addLog:{}});
const temp=t=>{const d=fs.mkdtempSync(path.join(os.tmpdir(),'grid-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d};
const open=(a,id)=>a.state.books[id].open.map(p=>p.symbol).length;

test('24 cells: none to five doubling adds, one to ten coins; three adds is the shape of 금액 늘리기',()=>{
 assert.equal(Object.keys(GRID_PROFILES).length,24);assert.deepEqual(GRID_STEPS.map(s=>s.length-1),[0,1,2,3,4,5]);
 for(const s of GRID_STEPS)for(let i=1;i<s.length;i++)assert.ok(s[i]/s[i-1]>=2&&s[i]/s[i-1]<=2.25,s.join());
 assert.deepEqual(GRID_PROFILES.a3m3.steps,GROW_PROFILES.grow4.steps);assert.deepEqual(GRID_OPEN,[1,3,5,10]);
 for(const p of Object.values(GRID_PROFILES)){assert.equal(p.coin,20);assert.equal(p.total,p.open>3?100:60);assert.ok(p.from75&&p.flat)}
});

test('one feed: each cell holds as many coins as it may, on one coin limit, and never more than its share of the account',()=>{
 const a=new GateStrategyTrial({grid:true});a.tick(pack(T));
 a.tick(pack(T+6000,names.slice(0,12).map((_,i)=>sig(i,76)).concat({...sig(12),trend4h:'up',withTrend:true},sig(13,72))));
 for(const [adds] of GRID_STEPS.entries()){
  // 76 points: 12 % of the account each, so ten would be 120 %. The account is the limit, on the money still free as the real one counts it.
  assert.deepEqual(GRID_OPEN.map(o=>open(a,gridId(adds,o))),[1,3,5,[6,7,8,8,9,9][adds]]);
  const b=a.state.books[gridId(adds,10)];assert.ok(b.open.reduce((s,p)=>s+p.planned,0)<=7200*1.0001);assert.ok(b.rejected.MARGIN_CAP>=1);
  assert.equal(a.state.books[gridId(adds,1)].rejected.BELOW_75,1);assert.equal(a.state.books[gridId(adds,1)].rejected.TREND_NOT_FLAT,1);
 }
 // The coin limit is one: 12 % of 9M KRW, and the first entry is its first unit.
 for(const [adds,steps] of GRID_STEPS.entries()){const p=a.state.books[gridId(adds,1)].open[0];assert.ok(Math.abs(p.planned/7200-.12)<.003,adds);assert.ok(Math.abs(p.snap.margin/p.planned-steps[0]/steps.reduce((x,y)=>x+y,0))<1e-9);assert.deepEqual([p.rate,p.paid],[.0006,.00047])}
 const s=a.status();assert.equal(Object.keys(s.cells).length,24);assert.equal(s.cells.a2m10.held,8);assert.equal(s.coinKRW,1_440_000);
});

test('no sliver of a position when the room is nearly gone',()=>{
 const a=new GateStrategyTrial({grid:true});a.tick(pack(T));a.tick(pack(T+6000,names.slice(0,8).map((_,i)=>sig(i,86))));
 for(const adds of [0,3,5]){const b=a.state.books[gridId(adds,10)];assert.equal(b.open.length,adds?5:4,'five of 20 % are the whole account');assert.equal(b.rejected.MARGIN_CAP,adds?3:4);assert.ok(b.open.every(p=>p.planned>7200*.01))}
});

test('three coins: only two while one of them adds; five coins do not wait. No add at all is a full ladder from the start',()=>{
 const a=new GateStrategyTrial({grid:true});a.tick(pack(T));a.tick(pack(T+6000,[sig(0,76),sig(1,76)]));
 a.tick(pack(T+10000,[],i=>i===0?96.6:100)); // COIN0 adds once where there is an add
 a.tick(pack(T+BAR+6000,[sig(2,76,T+BAR)],i=>i===0?96.6:100));
 assert.deepEqual([0,1,3,5].map(k=>open(a,gridId(k,3))),[3,2,2,2]);assert.deepEqual([0,1,3,5].map(k=>open(a,gridId(k,5))),[3,3,3,3]);
 assert.equal(a.state.books.a3m3.rejected.MAX_OPEN_POSITIONS,1);
 const full=a.state.books.a1m5.open.find(p=>p.symbol==='COIN0USDT'),one=a.state.books.a0m5.open.find(p=>p.symbol==='COIN0USDT');
 assert.equal(full.snap.filled,2);assert.equal(full.next,null);assert.equal(one.snap.filled,1);assert.equal(one.next,null);
 assert.equal(one.deadline,T+6000+180*60000,'no adds: three hours, the rule of a full ladder');assert.equal(a.state.books.a3m5.open.find(p=>p.symbol==='COIN1USDT').deadline,T+6000+360*60000);
 // −60 % on ten times is 6 %: the one without adds is stopped there, the ladders are not.
 a.tick(pack(T+BAR+10000,[],i=>i===1?93.9:100));assert.equal(a.state.books.a0m5.stops,1);assert.equal(a.state.books.a0m5.recent[0].reason,'FINAL_LINE');assert.equal(a.state.books.a5m5.stops,0);
});

test('a restart goes on from the file, other rules do not open it, and the file stays small',t=>{
 const directory=temp(t);let a=new GateStrategyTrial({directory,grid:true});a.tick(pack(T));let now=T;
 for(let k=0;k<40;k++){now=T+k*BAR*13;a.tick(pack(now+6000,[sig(k%12,82,now)]));a.tick(pack(now+12000,[],()=>101.2));a.tick(pack(now+18000,[],()=>100.7))}
 assert.ok(a.state.books.a3m10.trades>=39);assert.ok(Object.values(a.state.books).every(b=>b.recent.length<=11&&Object.keys(b.days).length<=8));
 const file=path.join(directory,'gate-grid-trial.json'),plain=x=>JSON.parse(JSON.stringify(x));assert.ok(fs.statSync(file).size<400_000,String(fs.statSync(file).size));
 const s=plain(a.status());a=new GateStrategyTrial({directory,grid:true});assert.deepEqual(plain(a.status()),s);
 for(const c of Object.values(s.cells)){assert.ok(c.winPct===100&&c.netUSD>0&&c.stops===0);assert.ok(c.avgMarginUSD>0)}
 assert.ok(s.cells.a0m3.avgMarginUSD>15*s.cells.a3m3.avgMarginUSD&&s.cells.a3m3.avgMarginUSD>3*s.cells.a5m3.avgMarginUSD);
 const bad=JSON.parse(fs.readFileSync(file,'utf8'));bad.configs.a3m5.openLimits.maxOpen=50;fs.writeFileSync(file,JSON.stringify(bad));assert.throws(()=>new GateStrategyTrial({directory,grid:true}),/GRID_LIMITS/);
 const off=new GateStrategyTrial({grid:true});off.tick({...pack(T),config:{...config,mode:'OFF'}});assert.equal(off.status().ready,false);
});

test('the file is written when something happened, else twice a minute',t=>{
 const directory=temp(t),file=path.join(directory,'gate-grid-trial.json'),a=new GateStrategyTrial({directory,grid:true}),at=()=>JSON.parse(fs.readFileSync(file,'utf8')).asOf;a.tick(pack(T));
 a.tick(pack(T+6000,[sig(0)]));assert.equal(at(),T+6000,'an entry');a.tick(pack(T+11000));assert.equal(at(),T+6000);assert.equal(a.status().asOf,T+11000);
 a.tick(pack(T+16000,[],()=>96.6));assert.equal(at(),T+16000,'an add');a.tick(pack(T+41000,[],()=>96.7));assert.equal(at(),T+16000);a.tick(pack(T+46000,[],()=>96.7));assert.equal(at(),T+46000,'half a minute');
 a.tick(pack(T+51000,[],()=>99.5));assert.equal(at(),T+51000,'a take profit');a.tick(pack(T+56000,[],()=>97));assert.equal(at(),T+56000,'a close');
 const b=new GateStrategyTrial({directory,grid:true});assert.deepEqual(JSON.parse(JSON.stringify(b.status())),JSON.parse(JSON.stringify(a.status())));
});

test('judged once by the rules fixed beforehand: a cell passes only with its neighbours',async t=>{
 const b=(profit,loss,best=20,trades=210,stops=3,fees=40)=>({profit,loss,best,trades,stops,fees,wins:200,mdd:-5});
 const make=(good,days=40,over={})=>({startedAt:T,asOf:T+days*D,books:{...Object.fromEntries(Object.keys(GRID_PROFILES).map(id=>[id,good.includes(id)?b(700,500):b(500,600)])),...over}});
 let v=gridVerdict(make(['a3m3']));assert.equal(v.state,'NONE','one good cell alone is luck');assert.deepEqual(v.passed,[]);
 const cross=['a3m3','a2m3','a4m3','a3m1','a3m5'];v=gridVerdict(make(cross));assert.equal(v.state,'PASS');assert.deepEqual(v.passed,['a3m3']);assert.equal(v.id,'a3m3');
 assert.equal(gridVerdict(make(cross,40,{a3m3:b(560,500)})).state,'NONE','profit factor');assert.equal(gridVerdict(make(cross,40,{a3m3:b(700,500,250)})).state,'NONE','without its best trade');
 // Fees of 40 are 85,106 traded; 0.1 % more on it is 85. Fees of 95 make it 202, more than the 200 made.
 assert.equal(gridVerdict(make(cross,40,{a3m3:b(700,500,20,210,3,93)})).state,'PASS');assert.equal(gridVerdict(make(cross,40,{a3m3:b(700,500,20,210,3,95)})).state,'NONE','a little more cost');
 v=gridVerdict(make([...cross,'a4m1','a5m3','a4m5'],40,{a4m3:b(900,500,20,210,2)}));assert.deepEqual(v.passed,['a3m3'],'two stops are too few to know');
 v=gridVerdict(make([...cross,'a4m1','a5m3','a4m5'],40,{a4m3:b(900,500)}));assert.deepEqual(v.passed,['a3m3','a4m3']);assert.equal(v.id,'a4m3');
 // A corner has two neighbours. The best of the passed is named.
 v=gridVerdict(make(['a5m10','a4m10','a5m5',...cross],40,{a5m10:b(900,500)}));assert.deepEqual(v.passed,['a3m3','a5m10']);assert.equal(v.id,'a5m10');
 assert.equal(gridVerdict(make(cross,29)).state,'WAIT');assert.equal(gridVerdict(make(cross,40,{a3m3:b(700,500,20,199)})).state,'WAIT');
 assert.equal(gridVerdict(make(cross,119,{a3m3:b(700,500,20,210,2)})).state,'WAIT');assert.equal(gridVerdict(make(cross,120,{a3m3:b(700,500,20,210,2)})).state,'TOO_FEW');assert.ok(Object.isFrozen(GRID_RULES));
 const directory=temp(t),file=path.join(directory,'gate-grid-trial.json'),told=[],make2=()=>new GateStrategyTrial({directory,grid:true,onVerdict:async x=>{told.push(x);return true}});
 let a=make2();a.tick(pack(T));const s=JSON.parse(fs.readFileSync(file,'utf8'));
 for(const [id,x] of Object.entries(s.books)){const [p,l]=cross.includes(id)?[700,500]:[500,600];Object.assign(x,{profit:p,loss:l,best:20,worst:-90,trades:210,entries:210,wins:200,stops:3,fees:40,balance:s.capital+p-l})}
 fs.writeFileSync(file,JSON.stringify(s));a=make2();a.tick(pack(T+31*D));await new Promise(r=>setTimeout(r,5));assert.equal(told.length,1);assert.equal(told[0].state,'PASS');assert.equal(Object.keys(told[0].books).length,24);
 a=make2();a.tick(pack(T+50*D));await new Promise(r=>setTimeout(r,5));assert.equal(told.length,1);assert.equal(a.status().verdict.id,'a3m3');
 assert.match(strategyHTML({enabled:true,ready:true,legacyRetired:true,stream:'LIVE',grid:a.status()},T+50*D),/판정: 추매 3번 · 최대 3개 칸이 기준을 채웠습니다\. 실계좌는 바뀌지 않으며/);
});

test('the page: one table of 24 cells in words, and the four-year figures folded',()=>{
 const a=new GateStrategyTrial({grid:true});a.tick(pack(T));a.tick(pack(T+6000,[sig(0)]));a.tick(pack(T+12000,[],()=>101.2));a.tick(pack(T+18000,[],()=>100.7));
 const html=strategyHTML({enabled:true,ready:true,legacyRetired:true,stream:'LIVE',grid:a.status()},T+19000),live=html.slice(html.indexOf('추매 횟수와 최대 포지션 비교 · 가상'),html.indexOf('과거 4년 계산'));
 assert.match(live,/실제 주문은 없습니다/);for(const h of ['최대 1개','3개','5개','10개'])assert.ok(live.includes(`<th scope="col">${h}</th>`),h);
 assert.deepEqual([...live.matchAll(/<b>(\d)번<\/b><br><small>첫 ([\d.]+)만/g)].map(m=>[+m[1],+m[2]]),[[0,144],[1,48],[2,21],[3,9],[4,4.6],[5,2.3]]);
 assert.equal((live.match(/<small>1건<\/small>/g)||[]).length,4);assert.equal((live.match(/<td><span class="paper-(?:profit|loss)">/g)||[]).length,24);assert.match(html,/class="gs-scroll gs-matrix"/);assert.match(html,/과거 4년 계산[\s\S]*−3,192만[\s\S]*\+144만[\s\S]*이익인 칸이 없었습니다/);assert.match(html,/거래 1\/200건 · 손절 0\/3번 · 0\/30일 \(늦어도 120일\)/);
 assert.match(strategyHTML({enabled:true,ready:false,legacyRetired:true,grid:{error:'INIT_FAILED'}},T),/추매 횟수와 최대 포지션 장부 확인 필요/);
});

test('no traded price of a held coin: that look is left out, never decided by the mark alone (audit 2026-12-25)',()=>{
 // The mark is far below the last line; whether the coin has traded there is not known.
 for(const missing of [null,undefined,0]){
  const a=new GateStrategyTrial({grid:true});a.tick(pack(T));a.tick(pack(T+6000,[sig(0,76)]));assert.equal(open(a,'a0m1'),1);
  const blind=pack(T+10000,[],()=>90);for(const m of blind.marks.values())m.last=missing;a.tick(blind);
  assert.equal(a.state.books.a0m1.trades,0);assert.equal(open(a,'a0m1'),1);assert.deepEqual(a.state.stale,['COIN0USDT']);
  a.tick(pack(T+15000,[],()=>90));assert.equal(a.state.books.a0m1.trades,1);assert.equal(a.state.books.a0m1.recent[0].reason,'FINAL_LINE');assert.deepEqual(a.state.stale,[]);
 }
});
