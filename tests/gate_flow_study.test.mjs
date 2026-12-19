import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {GateFlowStudy,activeMovers} from '../gate_flow_study.mjs';
import {runScenario} from './helpers/scalp_latency_scenarios.mjs';

const t=1800000000000;
const signal={symbol:'SOLUSDT',direction:'SHORT',at:t+2000,barAt:t,step:1,rawScore:67,score:72,entry:90,
 volume:2,volumePoints:4,movePoints:10,oi:-2,cvd:.12,oiBonus:5,cvdBonus:0,threshold:75};
const snap=(symbol,endMs=t-30000)=>({ok:true,symbol,coveragePct:100,coveredFromMs:endMs-3600000,coveredToMs:endMs,
 startMs:endMs-3600000,endMs,whaleTrades:[],thresholds:{purple:2000},minutes:[]});
test('warmup uses only the current Gate candle, never blocks or queries a busy scanner',async()=>{
 let now=t-30000;
 const study=new GateFlowStudy({now:()=>now});
 const bar={openTime:t-300000,row:[t-300000,100,103,100,102]};
 const forming=new Map([['SOLUSDT|5m',bar],['XUSDT|5m',{...bar,openTime:t-600000}]]);
 const symbols=activeMovers(forming,new Map(),[{symbol:'SOLUSDT'},{symbol:'XUSDT'}],now);
 assert.deepEqual(symbols,['SOLUSDT']);
 let reads=0;
 const get=s=>{reads++;return snap(s)};
 await study.warm(symbols,get,()=>true);assert.equal(reads,0);
 await study.warm([...symbols,'XUSDT','YUSDT','ZUSDT'],get,()=>false);
 await study.warm(symbols,get,()=>false);assert.equal(reads,3);
 now=t-500;await study.warm(['ZUSDT'],get,()=>false);assert.equal(reads,3);
});
test('score variants keep missing, stale and future snapshots separate from a valid zero bonus',async()=>{
 for(const [end,expected] of [[t-30000,72],[t-62000,null],[t+5000,null]]){
  const study=new GateFlowStudy({now:()=>t-30000});
  await study.warm([signal.symbol],s=>snap(s,end),()=>false);
  study.record(signal);study.record(signal);
  const s=study.status();assert.equal(s.signals,1);
  const r=s.recent[0];assert.equal(r.scoreFlow,72);assert.equal(r.scoreVolume,74);
  assert.equal(r.scoreFull,expected);assert.equal(r.gateChanged,expected===null?null:false);
  assert.equal(r.whaleBonus,expected===null?null:0);
 }
 const study=new GateFlowStudy();
 study.record({...signal,oi:null,cvd:null,volume:null});const r=study.status().recent[0];
 assert.equal(r.scoreFlow,null);assert.equal(r.scoreVolume,null);assert.equal(r.scoreFull,null);
});
test('only observed step checks count, samples persist and invalid ledgers are not overwritten',tst=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'flow-'));
 tst.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const s=new GateFlowStudy({directory});
 const e={...signal,step:3,funding:-.15,oi:3};
 s.record(e);s.record({...e,at:e.at+10000});s.record({...e,step:4,oi:null});s.flush();
 const r=new GateFlowStudy({directory}).status();
 assert.equal(r.adds,2);assert.equal(r.squeezes,1);assert.equal(r.unknown,1);
 fs.writeFileSync(s.file,'invalid');
 assert.throws(()=>new GateFlowStudy({directory}));
 assert.equal(fs.readFileSync(s.file,'utf8'),'invalid');
});
test('Gate news overlaps market reads and a failing observation hook cannot change a submitted order',async()=>{
 const base={live:true,config:{venue:'GATEIO',minScore:70,catalystEarly:true}};
 const a=await runScenario(base),seen=[];
 const b=await runScenario({...base,execOpts:{onFlowObservation:e=>{seen.push(e);throw Error('offline')}}});
 await new Promise(r=>setImmediate(r));
 assert.equal(seen.length,1);assert.equal(seen[0].step,1);
 assert.equal(b.timeline.filter(x=>x==='catalyst').length,1);
 assert.ok(b.timeline.indexOf('catalyst')<b.timeline.indexOf('call:leverage'));
 assert.ok(b.timeline.includes('call:placeOrder'));assert.deepEqual(b.timeline,a.timeline);
 assert.deepEqual(b.out.calls,a.out.calls);
 const rejected=await runScenario({...base,config:{...base.config,minScore:99},execOpts:{onFlowObservation:e=>seen.push(e)}});
 await new Promise(r=>setImmediate(r));assert.equal(seen.length,2);
 assert.equal(rejected.timeline.includes('call:placeOrder'),false);
});
