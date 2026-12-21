import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {serialize} from 'node:v8';
import {gzipSync} from 'node:zlib';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {BAR,DAY,GateHistoryJob,HISTORY_VERSION,saveCache} from '../gate_history.mjs';
import {makePrices} from '../history_signals.mjs';
import {packTape} from '../gate_kst_study.mjs';
import {entryBudget,historyConfig,runHistoryPortfolio} from '../history_portfolio.mjs';
import {longContext,rejectLong,reboundCases,policyCases,policyOptions,scenarios} from '../gate_policy_study.mjs';
import {slotPolicy} from '../gate_slot_study.mjs';
import {ladderReplayConfig} from '../daily_backtest.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';

const config={...ladderReplayConfig(scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'})),quoteDay:true};
const from=Date.parse('2025-12-11T15:00:00Z');
const cases=policyCases(),options=id=>policyOptions(cases.find(r=>r.id===id).change,scenarios[0]);
function signal(){
 const rows=Array.from({length:145},(_,j)=>[from+(j-1)*BAR,100,100,100,100,100,10000]);
 const market={...makePrices(rows,from-BAR,from+144*BAR),asset:{lot:.001,minQty:.001,tick:.01},funding:[],zones:()=>[]};
 return {symbol:'XUSDT',market,i:1,d:1,direction:'LONG',score:80,points:{},lev:10,atr:1,session:'ASIA',at:from,move:5,trend:1,quoteDay:500000,rank:1};
}
const run=(s,id)=>runHistoryPortfolio({from,to:from+DAY,events:[s]},config,{...options(id),delayAdverse:false},{capital:10000,fills:true});
test('first control replicates existing live replay and reserved dollars never shift to initial orders',()=>{
 assert.equal(new Set(cases.map(c=>c.id)).size,cases.length);
 assert.deepEqual(options('current'),slotPolicy({group:'120',live:true,open:3,adding:2,side:3,margin:60}));
 const budget=id=>entryBudget({base:10000,room:6000,score:80,s:signal(),d:1,c:historyConfig(config,options(id))});
 for(const k of ['last3','last4','balanced','three']){
  assert.equal(budget(k).unit,budget('current').unit);
  assert.ok(budget(k).total<budget('current').total);
 }
});
test('leverage cap and stage exit do not contaminate control paths',()=>{
 const s=signal();s.market.h[1]=101.1;s.market.c[1]=101;
 const ref=run(s,'current');
 assert.ok(run(s,'cap5').trades[0].fills[0][2]<ref.trades[0].fills[0][2]);
 assert.equal(run(s,'staged1.2').trades[0].why,'TIME');
 assert.notEqual(ref.trades[0].why,'TIME');
 assert.equal(s.lev,10);assert.deepEqual(run(s,'current'),ref);
});
test('a fourth order needs an already closed reversal after step three',()=>{
 const s=signal(),m=s.market;
 for(const [j,o,h,l,c] of [[1,100,100,96,96],[2,96,96,93,93],[3,93,93,91,91],[4,91,93,91,92],[5,92,92,90,90]]){
  m.o[j]=o;m.h[j]=h;m.l[j]=l;m.c[j]=c;
 }
 const a=run(s,'conditional4');
 assert.ok(a.adds.FOURTH>0);
 assert.equal(a.trades[0].fills.find(x=>x[3]===4)?.[0],from+4*BAR);
 assert.equal(run(s,'noZoneBoost').trades[0].fills.find(x=>x[3]===4)?.[0],from+2*BAR);
});
test('cache-only policy job is isolated, resumes, and skips unavailable minutes',t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'policy-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const source=path.join(directory,'gate-history','kst-study-v1');
 const job=new GateHistoryJob({directory,policyStudy:true});
 for(const dir of [source,job.dir])fs.mkdirSync(dir,{recursive:true});
 const window={from,to:from+365*DAY};
 saveCache(path.join(source,'study.json'),{version:HISTORY_VERSION,venue:'GATEIO',window,config,coverage:{HOURS:{signals:1}}});
 for(let t=from;t<window.to;t+=7*DAY){
  saveCache(path.join(source,'base-'+t+'.bin.gz'),gzipSync(serialize(packTape({from:t,to:Math.min(window.to,t+7*DAY),events:t===from?[signal()]:[]}))));
 }
 const execute=()=>spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/gate-policies.mjs',import.meta.url)),job.dir],{env:{PATH:process.env.PATH},encoding:'utf8'});
 fs.writeFileSync(job.flag,'1');assert.equal(execute().status,75);fs.unlinkSync(job.flag);
 assert.equal(execute().status,0);job.state.status='DONE';
 const result=JSON.parse(job.reportFile());
 assert.equal(result.coverage.minute.accepted,0);assert.equal(result.rows.length,4*cases.length);
 assert.equal(execute().status,0);assert.deepEqual(JSON.parse(job.reportFile()),result);
 const counter=new GateHistoryJob({directory,counterStudy:true});
 assert.ok(counter.policyStudy&&counter.dir.endsWith('counter-study-v1'));
 fs.mkdirSync(counter.dir,{recursive:true});
 const ctr=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/gate-policies.mjs',import.meta.url)),counter.dir,'--counter'],{env:{PATH:process.env.PATH},encoding:'utf8'});
 assert.equal(ctr.status,0,ctr.stderr);counter.state.status='DONE';
 const cr=JSON.parse(counter.reportFile());
 assert.equal(cr.rows.length,6*11);
 assert.equal(cr.rows.filter(r=>r.test==='cost30').length,11);
 assert.ok(cr.rows.every(r=>Object.values(r.groups).reduce((a,g)=>a+g.count,0)===r.trades));
 const rebound=new GateHistoryJob({directory,reboundStudy:true});
 assert.ok(rebound.policyStudy&&rebound.dir.endsWith('rebound-study-v1'));
 fs.mkdirSync(rebound.dir,{recursive:true});
 const segment={symbol:'XUSDT',from,to:from+DAY,start:from-2*DAY,end:from+DAY};
 saveCache(path.join(directory,'gate-history','universe.json'),{segments:[segment]});
 const cacheDir=path.join(directory,'gate-history','bars');
 fs.mkdirSync(cacheDir,{recursive:true});
 const raw=Array.from({length:576},(_,j)=>[segment.start+j*BAR,100,j===0?200:100,j===575?95:100,100,100,10000]);
 saveCache(path.join(cacheDir,'XUSDT-5m-'+segment.start+'-'+segment.end+'.json.gz'),gzipSync(JSON.stringify(raw)));
 const rb=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/gate-policies.mjs',import.meta.url)),rebound.dir,'--rebound'],{env:{PATH:process.env.PATH},encoding:'utf8'});
 assert.equal(rb.status,0,rb.stderr);rebound.state.status='DONE';
 const br=JSON.parse(rebound.reportFile());
 assert.equal(br.rows.length,4*12);assert.equal(br.coverage.base.retrace,1);
 assert.equal(br.rows.find(x=>x.id==='high48').filtered,1);
 assert.equal(br.rows.find(x=>x.id==='day24').filtered,0);
 const trial=new GateHistoryJob({directory,strategyStudy:true});
 fs.mkdirSync(trial.dir,{recursive:true});
 const r=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/gate-policies.mjs',import.meta.url)),trial.dir,'--strategies'],{env:{PATH:process.env.PATH},encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);trial.state.status='DONE';
 const model=JSON.parse(trial.reportFile());
 assert.equal(model.complete,true);assert.equal(model.rows.length,4*8);
 assert.deepEqual(model.cases.map(x=>x.id),['paper','live','A','B','C','A5','B7','B8']);
 const combo=new GateHistoryJob({directory,comboStudy:true});
 fs.mkdirSync(combo.dir,{recursive:true});
 const rr=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/gate-policies.mjs',import.meta.url)),combo.dir,'--combo'],{env:{PATH:process.env.PATH},encoding:'utf8'});
 assert.equal(rr.status,0,rr.stderr);combo.state.status='DONE';
 const report=JSON.parse(combo.reportFile());
 assert.equal(report.rows.length,4*18);
 for(const row of report.rows){
  assert.equal(row.legs[3].count,row.step4);
  assert.equal(row.blocks.length,5);
  assert.ok(Math.abs(row.legs.reduce((s,x)=>s+x.net,0)-row.net)<.0001);
  if(row.id==='C'){
   const control=model.rows.find(r=>r.id==='C'&&r.test===row.test);
   for(const [k,v] of Object.entries(control))assert.equal(row[k],v,k);
  }
 }
 const c4=new GateHistoryJob({directory,c4Study:true});
 assert.ok(c4.policyStudy&&c4.dir.endsWith('c4-study-v1'));
 fs.mkdirSync(c4.dir,{recursive:true});
 const replay=()=>spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/gate-policies.mjs',import.meta.url)),c4.dir,'--c4'],{env:{PATH:process.env.PATH},encoding:'utf8'});
 assert.equal(replay().status,0);c4.state.status='DONE';
 const risk=JSON.parse(c4.reportFile());
 assert.equal(risk.rows.length,23*4);
 assert.equal(risk.coverage.minute.accepted,0);
 for(const row of risk.rows){
  assert.equal(row.dailyPct.length,365);
  assert.ok(Math.abs((row.dailyPct.reduce((a,n)=>a*(1+n/100),1)-1)*100-row.ret)<.0001);
  if(row.id==='C-4'){
   const control=report.rows.find(r=>r.id===row.id&&r.test===row.test);
   for(const [k,v] of Object.entries(control))assert.deepEqual(row[k],v,k);
  }
 }
 assert.equal(replay().status,0);
 assert.deepEqual(JSON.parse(c4.reportFile()),risk);
 assert.deepEqual(JSON.parse(job.reportFile()),result);
});
test('strategy controls reproduce the previous Gate jobs for the same cost and timing',async()=>{
 const {trialCases}=await import('../gate_strategy_variants.mjs');
 const trial=trialCases(),change=id=>trial.find(r=>r.id===id).change;
 for(const [id,prior] of [['live','current'],['A','g4-s5-x0.5-h6']]){
  for(const t of scenarios)assert.deepEqual(policyOptions(change(id),t),policyOptions(cases.find(r=>r.id===prior).change,t));
 }
 assert.deepEqual(policyOptions(change('paper'),scenarios[0]),slotPolicy({group:'120',live:false,open:3,adding:2,side:3,margin:60}));
 assert.deepEqual(change('B'),{...change('A'),weights:{rsiExtreme:0}});
 assert.deepEqual(change('C'),{...change('B'),cap:5});
});

test('defense runs isolate capital, reject adverse drift only and never give a stop a pre-gap price',async()=>{
 const {defenseCases}=await import('../gate_strategy_variants.mjs');
 const cases=defenseCases();
 assert.equal(new Set(cases.map(x=>x.id)).size,cases.length);
 const variant=id=>({...policyOptions(cases.find(x=>x.id===id).change,scenarios[2]),delayAdverse:false});
 const simulate=(s,id)=>runHistoryPortfolio({from,to:from+DAY,events:[s]},config,variant(id),{capital:10000,fills:true});
 const budget=id=>entryBudget({base:10000,room:6000,score:80,s:signal(),d:1,c:historyConfig(config,variant(id))});
 assert.equal(budget('live').unit,budget('halfFirst').unit);
 assert.equal(budget('live').unit/2,budget('halfAll').unit);
 for(const d of [1,-1]){
  const s=signal();s.d=d;s.direction=d===1?'LONG':'SHORT';
  s.market.c[0]=100-d*.3;
  assert.equal(simulate(s,'drift15').skips.ENTRY_DRIFT,1);
  s.market.c[0]=100+d*.3;
  assert.equal(simulate(s,'drift15').trades.length,1);
  s.market.c[0]=100;
  s.market.o[2]=100-d*10;
  const gap=simulate(s,'stop25');
  assert.equal(gap.trades[0].why,'STOP_GAP');
  assert.ok(d*(gap.trades[0].fills.at(-1)[1]-s.market.o[2])<=0);
  const shock=signal();shock.d=d;shock.direction=s.direction;
  shock.market[d>0?'l':'h'][1]=100-d*6;
  const a=simulate(shock,'wait5stop35'),b=simulate(shock,'wait5stop35stress');
  assert.equal(a.trades[0].step,1);
  assert.equal(a.diag.firstStop,1);
  assert.ok(b.trades[0].net<a.trades[0].net);
  assert.equal(simulate(shock,'live').trades[0].step,2);
 }
});

test('C grid covers all factors and isolates the first leg, holding all seven baseline scenarios constant',async()=>{
 const {comboCases,trialCases}=await import('../gate_strategy_variants.mjs');
 const grid=comboCases(),c=trialCases().find(x=>x.id==='C');
 assert.equal(grid.length,18);
 assert.equal(new Set(grid.map(x=>x.id)).size,18);
 const seen=new Set();
 for(const scenario of scenarios){
  const original=policyOptions(c.change,scenario);
  for(const {id,change} of grid){
   const v=policyOptions(change,scenario);
   const half=id.endsWith('-H');
   const {leverageCap,steps,unitDivisor,maxMarginPct,entryDriftBps,...rest}=v;
   const {leverageCap:f,steps:baseSteps,maxMarginPct:baseMax,...base}=original;
   assert.equal(leverageCap(signal()),5);
   assert.deepEqual(rest,base);
   assert.ok([10,15,20].includes(maxMarginPct));
   assert.ok([0,10,15].includes(entryDriftBps??0));
   seen.add([maxMarginPct,entryDriftBps??0,half].join('|'));
   if(id==='C'){assert.equal(maxMarginPct,baseMax);assert.equal(entryDriftBps,undefined)}
   const budget=cfg=>entryBudget({base:10000,room:6000,score:80,s:signal(),d:1,c:historyConfig(config,cfg)});
   const b=budget(v),ref=budget(original);
   assert.ok(Math.abs(b.unit-ref.unit*maxMarginPct/20)<1e-8);
   assert.deepEqual(b.units,half?[2,2,4,6]:baseSteps);
   assert.ok(b.total<=10000*maxMarginPct/100);
  }
 }
 assert.equal(seen.size,18);
});

test('preparation has independent same-size guards and preserves the previous controls',async()=>{
 const {preparationCases,comboCases}=await import('../gate_strategy_variants.mjs');
 const grid=preparationCases();
 assert.equal(grid.length,15);
 for(const x of grid.slice(0,2))assert.deepEqual(x,comboCases().find(a=>a.id===x.id));
 for(const x of grid.filter(r=>r.id.endsWith('G'))){
  const y=grid.find(k=>k.id===x.id.slice(0,-1));
  assert.deepEqual(x.change,{...y.change,combinedPausePct:1,dayLimit:2,gateAddsHard:true,dailyRealizedLossPct:2});
  const c=policyOptions(x.change,scenarios[2]);
  assert.equal(c.maxTotalMarginPct,15);assert.ok([5,7.5,10].includes(c.maxMarginPct));
 }
 const a=new GateHistoryJob({directory:'isolated',preparationStudy:true});
 assert.ok(a.policyStudy&&a.preparationStudy&&a.dir.endsWith('preparation-study-v1'));
});

test('C4 risk study isolates cap, entry-only, hard add stop and participation cases',async()=>{
 const {c4Cases,comboCases,trialCases,preparationCases}=await import('../gate_strategy_variants.mjs');
 const {c4Scenarios}=await import('../gate_policy_study.mjs');
 const grid=c4Cases(),byId=id=>grid.find(r=>r.id===id).change;
 assert.equal(new Set(grid.map(r=>r.id)).size,23);
 assert.equal(grid.length,23);
 assert.equal(scenarios.length,7);
 assert.deepEqual(c4Scenarios,[...scenarios,['minute22',22,true,'m1'],['delay22',22,true,'m1',1]]);
 const controls=[...comboCases(),...trialCases(),...preparationCases()];
 for(const id of ['live','C-3@5G','C-3@10G','C-4'])assert.deepEqual(byId(id),controls.find(x=>x.id===id).change);
 for(const total of [30,37.5,45,60]){
  const id=total===60?'C-4':'C-4@'+total;
  const v=byId(id);
  assert.deepEqual({...v,maxTotalMarginPct:total},{...byId('C-4'),maxTotalMarginPct:total});
  assert.equal(policyOptions(v,scenarios[2]).maxTotalMarginPct,total);
  assert.deepEqual(byId(id+'E'),{...v,combinedPausePct:1,dayLimit:2,dailyRealizedLossPct:2});
  assert.deepEqual(byId(id+'G'),{...byId(id+'E'),gateAddsHard:true});
  assert.deepEqual(byId(id+'R'),{...byId(id+'G'),combinedPausePct:2,dayLimit:3,dailyRealizedLossPct:3});
  assert.deepEqual(byId(id+'V'),{...byId(id+'G'),turnShare:.01});
 }
 const participation=policyOptions(byId('C-4@30V'),scenarios[2]);
 const runOne=turnover=>runHistoryPortfolio({from,to:from+DAY,events:[{...signal(),turnover}]},config,participation,{capital:10000});
 assert.equal(runOne(null).skips.IMPACT,1);
 assert.equal(runOne(500).skips.IMPACT,1);
 assert.equal(runOne(1e7).trades.length,1);
 assert.equal(policyOptions(byId('C-4'),c4Scenarios.at(-1)).delayMinutes,1);
});
test('ATR study uses original control and 5m leverage with inclusive 6 and 8% hourly ceilings',async()=>{
 const {atrCases}=await import('../gate_strategy_variants.mjs');
 const [base,a,g]=atrCases().map(x=>policyOptions(x.change,scenarios[2]));
 assert.deepEqual(base,{...options('current'),entrySlipBps:14});
 for(const [atr,ac,gc] of [[null,10,10],[5.99,10,10],[6,7,7],[7.99,7,7],[8,7,5]]){
  assert.equal(Math.min(10,a.leverageCap({atr})),ac);
  assert.equal(Math.min(10,g.leverageCap({atr})),gc);
 }
 const s={...signal(),atr:8};
 const testOne=opt=>runHistoryPortfolio({from,to:from+DAY,events:[s]},config,opt,{capital:10000,fills:true}).trades[0];
 assert.ok(testOne(base).fills[0][2]>testOne(g).fills[0][2]);
 assert.equal(s.lev,10);
});

test('counter study scales only eligible long ladders using the effective grade and known BTC trend',async()=>{
 const {counterCases,counterScenarios}=await import('../gate_policy_study.mjs');
 const grid=counterCases();
 const cfg=id=>historyConfig(config,policyOptions(grid.find(r=>r.id===id).change,counterScenarios[2]));
 const budget=(id,score=75,btcTrend=-1,d=1,atr=6,knownBtc=true)=>entryBudget({
  base:10000,room:6000,score,d,c:cfg(id),s:{...signal(),score,d,btcTrend,knownBtc,atr}
 }).total;
 assert.equal(new Set(grid.map(x=>x.id)).size,11);
 assert.deepEqual(cfg('BASE'),historyConfig(config,{...options('current'),entrySlipBps:14}));
 for(const score of [70,74,75,79,80,85,90]){
  const base=budget('BASE',score);
  assert.ok(base>0);
  assert.equal(budget('half',score),base*(score<80 ? .5 : 1));
  assert.equal(budget('halfB',score),base*(score<75 ? .5 : 1));
  assert.equal(budget('halfPlus',score),base*(score>=75&&score<80 ? .5 : 1));
  for(const trend of [0,1,null])assert.equal(budget('half',score,trend),base);
  assert.equal(budget('half',score,-1,-1),budget('BASE',score,-1,-1));
  assert.equal(budget('half',score,-1,1,6,false),base);
 }
 assert.equal(budget('halfAllRegimes',75,1),budget('BASE')/2);
 for(const atr of [null,5.99,6,8])assert.equal(budget('halfHighAtr',75,-1,1,atr),budget('BASE')*(atr>=6 ? .5 : 1));
});

test('next open check has adverse direction, inclusive cutoff, and is independent of execution cost',async()=>{
 const {counterCases}=await import('../gate_policy_study.mjs');
 for(const bp of [25,30])for(const d of [1,-1])for(const drift of [-35,bp,bp+1]){
  const s={...signal(),d,direction:d>0?'LONG':'SHORT',trend:d};
  s.market.o[1]=100*(1+d*drift/10000);
  const c=counterCases().find(r=>r.id==='open'+bp).change;
  const result=runHistoryPortfolio({from,to:from+DAY,events:[s]},config,
   policyOptions(c,['stress',30,true,'all']),{capital:10000});
  assert.equal(result.skips.ENTRY_DRIFT??0,Number(drift>bp));
  assert.equal(result.trades.length,Number(drift<=bp));
 }
});
test('long screens reconstruct the original move only from complete, closed periods',()=>{
 const rows=Array.from({length:576},(_,i)=>[from+(i-576)*BAR,100,100,100,100,1,100]);
 rows[0][2]=162;rows[287][4]=108;rows[287][2]=108;
 rows[574][3]=80;rows[575]=[from-BAR,81,120,80,81,1,81];
 const s=signal();s.market.c[0]=81;s.move=20;
 const ctx=longContext(s,rows);
 assert.deepEqual(ctx,{retrace:5,drop48:50,drop24:25});
 assert.deepEqual(longContext(s,[...rows,[from,10,3000,1,5,1,1]]),ctx);
 assert.equal(longContext(s,rows.slice(1)).drop48,undefined);
 assert.equal(longContext(s,rows.slice(288)).drop24,undefined);
 assert.equal(longContext(s,rows.slice(-6)).retrace,undefined);
 assert.equal(longContext({...s,move:22},rows).retrace,undefined);
 assert.equal(longContext(s,rows.slice(0,-1)).retrace,undefined);
});
test('long gates respect thresholds and never discard shorts or unobserved history',()=>{
 const cases=reboundCases();
 assert.equal(new Set(cases.map(x=>x.id)).size,12);
 const rejects=(id,overrides={})=>rejectLong({d:1,score:74,btcTrend:-1,knownBtc:true,...overrides},cases.find(c=>c.id===id).change.guard);
 for(const [key,context] of [['bounce12',{retrace:11.9}],['high48',{drop48:50}],['day24',{drop24:25}],['crashEither',{drop24:26}]]){
  assert.ok(rejects(key,{context}));assert.ok(!rejects(key,{context,d:-1}));assert.ok(!rejects(key));
 }
 assert.ok(!rejects('bounce12',{context:{retrace:12}}));
 assert.ok(rejects('blockB'));assert.ok(!rejects('blockB',{score:75}));
 assert.ok(!rejects('blockPlus'));assert.ok(rejects('blockPlus',{score:75}));
 for(const other of [{knownBtc:false},{btcTrend:1},{btcTrend:0},{d:-1},{score:80}])assert.ok(!rejects('blockBoth',other));
});
