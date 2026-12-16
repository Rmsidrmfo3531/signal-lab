import test from 'node:test';
import assert from 'node:assert/strict';
import {applyPortfolioRules} from '../daily_backtest.mjs';
import {gridPick,slotGridSpecs,slotGridBudgetRuns,holdGridSpecs,HOLD_GRID,comboGridSpecs,COMBO_GRID} from '../slot_grid.mjs';

const MIN=60_000,T0=Date.UTC(2025,0,1);
function rnd(seed){let s=seed>>>0;return()=>{s=(s*1664525+1013904223)>>>0;return s/2**32}}
function rows(seed,n=600){
 const r=rnd(seed),syms=['A','B','C','D','E','F','G','H','I','J','K','L'];const out=[];
 for(let i=0;i<n;i++){
  const at=T0+Math.floor(r()*20000)*5*MIN,len=(5+Math.floor(r()*200))*5*MIN,fills=[at];
  for(let k=1;k<4;k++)if(r()<0.5)fills.push(fills.at(-1)+Math.floor(r()*30)*5*MIN);
  const runnerAt=r()<0.2?at+Math.floor(len/2):null;
  out.push({symbol:syms[Math.floor(r()*syms.length)],direction:r()<0.5?'LONG':'SHORT',at,exitAt:at+len,fillTimes:fills,runnerAt,
   net:r()<0.8?r()*2:-r()*10,open:r()<0.02,score:60+Math.floor(r()*40)});
 }
 return out;
}

test('gridPick with the package limits takes exactly what applyPortfolioRules takes', ()=>{
 for(const seed of [1,2,3,4,5]){
  const rs=rows(seed);
  for(const cfg of [
   {maxOpen:3,maxOpenWhenAdding:2,maxSameSide:3,symbolLossCooldownMin:120},
   {maxOpen:4,maxOpenWhenAdding:3,maxSameSide:3,symbolLossCooldownMin:120,symbolDailyMaxLosses:2},
   {maxOpen:2,maxOpenWhenAdding:1,maxSameSide:2,symbolLossCooldownMin:0},
   {maxOpen:6,maxOpenWhenAdding:0,maxSameSide:6,symbolLossCooldownMin:240},
  ]){
   const want=applyPortfolioRules(rs,cfg).rows;
   const got=gridPick(rs,{maxOpen:cfg.maxOpen,whenAdding:cfg.maxOpenWhenAdding,deepStep:2,maxSameSide:cfg.maxSameSide},cfg);
   assert.deepEqual(got,want,`seed ${seed} ${JSON.stringify(cfg)}`);
  }
 }
});

test('gridPick: a looser adding cap, a later adding step and counting runners move the count the expected way', ()=>{
 const rs=rows(9,1500),cfg={symbolLossCooldownMin:120};
 const n=r=>gridPick(rs,r,cfg).length;
 const base={maxOpen:3,whenAdding:2,deepStep:2,maxSameSide:3};
 assert.ok(n({...base,whenAdding:3})>=n(base));
 assert.ok(n({...base,deepStep:4})>=n(base));
 assert.ok(n({...base,runnersCount:true})<=n(base));
 assert.ok(n({...base,maxSameSide:0,maxLong:2,maxShort:1})<=n({...base,maxSameSide:0}));
});

test('gridPick: score priority picks the higher score of two signals on the same bar for the last slot', ()=>{
 const at=T0;
 const rs=[{symbol:'A',direction:'LONG',at,exitAt:at+60*MIN,fillTimes:[at],net:1,score:71},
  {symbol:'B',direction:'LONG',at,exitAt:at+60*MIN,fillTimes:[at],net:1,score:90}];
 const r={maxOpen:1,whenAdding:0,maxSameSide:0};
 assert.equal(gridPick(rs,r).map(x=>x.symbol).join(),'A');
 assert.equal(gridPick(rs,{...r,priority:'score'}).map(x=>x.symbol).join(),'B');
});

test('slotGridSpecs: the package first with every rule id unique, the base spec unchanged', ()=>{
 const B={slots:'3',budgetMult:1,steps:'2-2-4-6',fullStepLine:75};
 const s=slotGridSpecs(B);
 assert.equal(s[0].id,'base');assert.deepEqual(s[0].params,B);
 const ids=[...s.map(x=>x.id),...s.flatMap(x=>x.grid.map(g=>g.id))];
 assert.equal(new Set(ids).size,ids.length);
 assert.ok(ids.length>200);
 assert.ok(s[0].grid.some(g=>g.id==='g:3/2s3x100'));
 assert.ok(slotGridBudgetRuns().some(r=>r.key==='budget25'));
});

test('holdGridSpecs: one hold cap changed at a time, the package value left out, no cap past 24 hours', ()=>{
 const B={slots:'3',budgetMult:1,steps:'2-2-4-6',fullStepLine:75,maxHoldMin:960};
 const h=holdGridSpecs(B);
 assert.equal(h.length,HOLD_GRID.maxHoldMin.length+HOLD_GRID.fullHoldMin.length+HOLD_GRID.runnerHoldMin.length);
 assert.ok(!h.some(x=>x.params.maxHoldMin===960&&x.id.startsWith('g:hold')));
 assert.ok(h.every(x=>x.group==='hold'&&x.grid.length===0&&(x.params.maxHoldMin??0)<=1440));
 assert.equal(h.find(x=>x.id==='g:full0').params.fullHoldMin,0);
 assert.equal(h.find(x=>x.id==='g:runner90').label,'러너 보유 1시간 30분');
 assert.ok(slotGridSpecs(B).some(x=>x.id==='g:hold360'));
});

test('comboGridSpecs: part 1 pick, line −60% and 3 hours after step 4, together and in pairs', ()=>{
 const B={slots:'3',budgetMult:1,steps:'2-2-4-6',fullStepLine:75,maxHoldMin:960};
 const c=comboGridSpecs(B);
 assert.equal(c.length,COMBO_GRID.length);
 assert.ok(c.every(x=>x.group==='combo'));
 const all3=c.find(x=>x.id==='c:all3');
 assert.deepEqual([all3.params.steps,all3.params.fullStepLine,all3.params.fullHoldMin,all3.params.maxHoldMin],['4-2-4-6',60,180,960]);
 assert.equal(c.find(x=>x.id==='c:all3+hold360').params.maxHoldMin,360);
 assert.equal(c.find(x=>x.id==='c:line60+full180').params.steps,'2-2-4-6');
 assert.deepEqual(all3.grid.map(g=>g.id),['c:all3|4/2s3']);
 assert.ok(slotGridSpecs(B).some(x=>x.id==='c:all3'));
 const ids=slotGridSpecs(B).flatMap(x=>[x.id,...x.grid.map(g=>g.id)]);
 assert.equal(new Set(ids).size,ids.length);
});

test('long-size check (user 2026-12-16 "그럼 롱은?"): long x with short 0.5, one ratio, each side alone; the replay config carries it',async()=>{
 const {sideSizeGridSpecs,SIDE_SIZE_GRID,slotGridSpecs}=await import('../slot_grid.mjs');
 const {studyConfig,baselineParams}=await import('../strategy_study.mjs');
 const base={steps:[2,2,4,6],maxOpen:3,maxOpenWhenAdding:2,maxSameSide:3,sideMult:{SHORT:0.5},minScore:70,tpNetPct:0.8,partialPct:20,trailPct:0.3,maxHoldMin:960};
 const B=baselineParams(base);
 const specs=sideSizeGridSpecs(B);
 assert.equal(specs.length,SIDE_SIZE_GRID.length);
 assert.ok(slotGridSpecs(B).some(s=>s.id==='s:L150'),'the grid carries the long-size settings');
 const cfg=id=>studyConfig(base,specs.find(s=>s.id===id).params);
 assert.deepEqual(cfg('s:L150').sideMult,{SHORT:0.5,LONG:1.5});
 assert.deepEqual(cfg('s:L100S100').sideMult,{SHORT:1,LONG:1});
 assert.deepEqual(cfg('s:S75').sideMult,{SHORT:0.75});
 assert.deepEqual(cfg('s:longOnly').sides,['LONG']);assert.deepEqual(cfg('s:shortOnly').sides,['SHORT']);
 // The package itself is unchanged: no LONG multiplier, both sides.
 const b=studyConfig(base,B);assert.deepEqual(b.sideMult,{SHORT:0.5});assert.deepEqual(b.sides,['LONG','SHORT']);
});
