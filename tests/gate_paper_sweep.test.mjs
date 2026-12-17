import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {BAR,DAY,GateHistoryJob,saveCache} from '../gate_history.mjs';
import {nominate,sweepCases} from '../gate_paper_sweep.mjs';
import {aggregate4h,snapshot,snapshotReader,cohortReplay,fixedFrom,fixedTo} from '../gate_cohorts.mjs';
import {PackedBars,ladderReplayConfig} from '../daily_backtest.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {PAPER_COMBOS} from '../gate_paper.mjs';
function temp(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sweep-test-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 return dir;
}
const cfg=ladderReplayConfig(scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'}));
test('paper baseline, fixed snapshot and 5 anchors per profile',()=>{
 const a=sweepCases();
 assert.equal(a.length,403);
 assert.equal(new Set(a.map(x=>x.id)).size,403);
 const b=a.find(x=>x.id==='v2/360/180/4/5/0.75/1').params;
 const orig=PAPER_COMBOS['best-s75-v2'];
 const resolved=orig.apply(cfg);
 for(const k of ['steps','spacingMinPct','sideMult','shortMinMovePct','maxHoldMin','fullStepMaxHoldMin','fullStepFinalLineRoePct'])
  assert.deepEqual(b[k],resolved[k]);
 assert.equal(b.deep,orig.blockSideDepth);
 for(const p of ['liveRules','v1','v2'])assert.equal(a.filter(x=>x.anchor&&x.profile===p).length,5);
 assert.equal(new Set(snapshot).size,119);
 assert.equal(fixedTo-fixedFrom,365*DAY);
 assert.equal(nominate([{id:'a',profile:'v2',a:{train:1,validation:2,first292:3,last73:-90}},
  {id:'b',profile:'v2',a:{train:1,validation:1,first292:2,last73:100}}],'a'),'a');
});
test('four-hour trend excludes gaps and unfinished bars',()=>{
 const data=Array.from({length:98},(_,i)=>[i*BAR,100,101,99,100,1]);
 assert.deepEqual(aggregate4h(data.filter((_,i)=>i!==15)),[[48*BAR,100,101,99,100,48,96*BAR-1]]);
});
test('fixed sample pages are reusable, a 403 is not treated as an empty month',async t=>{
 const dir=temp(t);let n=0;
 const load=snapshotReader(dir,{file:async(s,f,start)=>{
  assert.equal(s,'BTC_USDT');assert.equal(f,'candlesticks_5m');n++;
  return [{t:start/1000,o:1,h:1,l:1,c:1,v:10}];
 }});
 const a=await load('BTCUSDT');assert.equal(a.rows.length,13);
 assert.deepEqual(await load('BTCUSDT'),a);assert.equal(n,13);
 await assert.rejects(snapshotReader(dir,{file:async()=>{throw Object.assign(Error('denied'),{code:'ARCHIVE_HTTP_403'})}})('ETHUSDT'),/denied/);
 await assert.rejects(snapshotReader(dir,null,()=>true)('BTCUSDT'),/PAUSED/);
});
test('cohort applies the move filter before cooldown and keeps portfolio controls',()=>{
 const slice=new PackedBars(Array.from({length:200},(_,i)=>({t:fixedFrom+BAR*i,o:100,c:99,h:100,l:97})));
 const pool=[4,6].map((movePct,i)=>({symbol:'BTCUSDT',direction:'SHORT',at:fixedFrom+i*BAR,score:88,movePct,entry:100,session:'ASIA',slice}));
 const r=cohortReplay(pool,{replay:cfg},fixedFrom,fixedTo);
 assert.equal(r.rows.length,15);
 for(const x of r.rows){
  assert.equal(x.signals,1);
  assert.equal(x.fixed.trades,1);
  assert.ok(x.fixed.ret>0);
  assert.equal(x.compound.trades,1);assert.equal(x.withoutSlots.trades,1);
 }
});
test('separate state and priority gate for sweep worker',t=>{
 const directory=temp(t),main=new GateHistoryJob({directory});
 fs.mkdirSync(main.dir);
 const window={from:fixedFrom,to:fixedTo,days:365};
 saveCache(path.join(main.dir,'universe.json'),{window});
 let busy=true;
 const child=new EventEmitter();child.stdout=new EventEmitter();
 const sweep=new GateHistoryJob({directory,paperSweep:true,busy:()=>busy,spawnFn:()=>child});
 assert.notEqual(sweep.file,main.file);assert.equal(sweep.tick(),false);
 busy=false;assert.equal(sweep.tick(),true);assert.deepEqual(sweep.state.window,window);
 busy=true;sweep.tick();assert.ok(fs.existsSync(sweep.flag));assert.ok(!fs.existsSync(main.flag));
 child.emit('exit',75);assert.equal(sweep.status().status,'PAUSED');
});

test('export completed paper sweeps from both cache formats without another run',t=>{
 const directory=temp(t),job=new GateHistoryJob({directory,paperSweep:true});
 fs.mkdirSync(job.dir,{recursive:true});
 job.state.status='DONE';
 const file=path.join(job.dir,'study.json');
 const valid={schema:2,version:job.state.version,venue:'GATEIO',complete:true,rows:[{id:'v2'}]};
 for(const value of [Buffer.from(JSON.stringify(valid)),JSON.stringify(valid)]){
  saveCache(file,value);
  assert.deepEqual(JSON.parse(job.reportFile()),valid);
 }
 for(const value of ['junk',JSON.stringify({...valid,version:-1}),JSON.stringify({...valid,complete:false}),
  JSON.stringify({...valid,rows:null}),JSON.stringify({...valid,venue:'OTHER'}),JSON.stringify(JSON.stringify(valid))]){
  saveCache(file,value);
  assert.equal(job.reportFile(),null);
 }
 assert.equal(job.tick(),false);
});
