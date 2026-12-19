import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {serialize} from 'node:v8';
import {gzipSync} from 'node:zlib';
import {BAR,DAY,GateHistoryJob,slotWatchExpired,HISTORY_VERSION,readCache,saveCache} from '../gate_history.mjs';
import {makePrices} from '../history_signals.mjs';
import {runHistoryPortfolio} from '../history_portfolio.mjs';
import {packTape} from '../gate_kst_study.mjs';
import {compareTrades,slotPolicy,slotCases,selectSlots} from '../gate_slot_study.mjs';
import {ladderReplayConfig} from '../daily_backtest.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
const config={...ladderReplayConfig(scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'})),quoteDay:true};
const start=Date.parse('2025-12-11T15:00:00Z');
function signal(symbol,at=start,rank=1){
 const rows=Array.from({length:145},(_,k)=>[at+(k-1)*BAR,100,102,99,102,100,10000]);
 const market={...makePrices(rows,at-BAR,at+144*BAR),asset:{lot:.001,minQty:.001,tick:.01},funding:[],zones:()=>[]};
 return {symbol,market,i:1,d:1,direction:'LONG',score:80,lev:10,atr:1,session:'ASIA',at,move:5,trend:1,quoteDay:500000,rank};
}
test('slot-only changes preserve direction and other controls, runner releases count but not symbol',()=>{
 const core=slotCases('120').filter(d=>d.live&&d.test==='base');
 const a=slotPolicy(core[0]),b=slotPolicy(core[1]);
 assert.deepEqual({...a,maxOpen:4},b);
 assert.deepEqual([a.maxOpen,a.maxOpenWhenAdding,a.maxSameSide,a.maxTotalMarginPct],[3,2,3,60]);
 const tape={from:start,to:start+DAY,events:[signal('X'),signal('Y',start+BAR),signal('X',start+BAR)]};
 const run=releaseRunnerSlots=>runHistoryPortfolio(tape,config,{...a,maxOpen:1,maxSameSide:1,cooldownHours:0,releaseRunnerSlots});
 assert.equal(run(false).skips.SLOTS,1);
 const r=run(true);assert.equal(r.skips.HELD,1);assert.equal(r.sums.n,2);
});
test('same direction and available room constrain entries even with the count limit lifted',()=>{
 const events=[signal('X'),signal('Y'),signal('Z')];
 const run=extra=>runHistoryPortfolio({from:start,to:start+DAY,events},config,
  {maxOpen:0,maxSameSide:0,maxOpenWhenAdding:0,maxMarginPct:20,maxTotalMarginPct:16.3,...extra},{compound:true});
 assert.equal(run({maxSameSide:1}).skips.SAME_SIDE,2);
 assert.equal(run({availableCap:true}).sums.n,1);
 assert.equal(run({availableCap:false}).sums.n,2);
});
test('C50 never filters the first 120 and uses a strict rank ceiling and inclusive dollar floor',()=>{
 const tape={events:[{rank:120},{rank:121},{rank:150,quoteDay:499999},{rank:200,quoteDay:500000},{rank:201,quoteDay:8e6}]};
 assert.deepEqual(selectSlots(tape,'C50').events.map(s=>s.rank),[120,200]);
 assert.equal(selectSlots(tape,'200').events.length,4);
 assert.equal(tape.events.length,5);
 assert.deepEqual(compareTrades(new Map([['a',2],['b',-1]]),new Map([['b',1],['c',-2]])),
  {extra:1,lost:1,extraNet:-2,lostNet:2,keptDelta:2});
});
test('cache-only worker runs on isolated shards and never substitutes missing minutes',t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'gate-slots-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const source=path.join(directory,'gate-history','kst-study-v1');
 const worker=new GateHistoryJob({directory,slotStudy:true});
 for(const dir of [source,worker.dir])fs.mkdirSync(dir,{recursive:true});
 const window={from:start,to:start+365*DAY};
 saveCache(path.join(source,'study.json'),{version:HISTORY_VERSION,venue:'GATEIO',window,config,coverage:{HOURS:{signals:1}}});
 for(let from=start;from<window.to;from+=7*DAY){
  const to=Math.min(window.to,from+7*DAY);
  for(const prefix of ['base','wide']){
   const events=from!==start?[]:prefix==='base'?[signal('XUSDT')]:[signal('XUSDT'),signal('YUSDT',start,121)];
   saveCache(path.join(source,prefix+'-'+from+'.bin.gz'),gzipSync(serialize(packTape({from,to,events}))));
  }
 }
 const script=fileURLToPath(new URL('../scripts/gate-slots.mjs',import.meta.url));
 const result=spawnSync(process.execPath,[script,worker.dir],{env:{PATH:process.env.PATH},encoding:'utf8'});
 assert.equal(result.status,0,result.stderr+JSON.stringify(readCache(path.join(worker.dir,'result.json'))));
 assert.equal(worker.reportFile(),null);
 worker.state.status='DONE';
 const report=JSON.parse(worker.reportFile());
 assert.equal(report.coverage.minute.accepted,0);
 assert.equal(report.coverage.minute.failed,1);
 assert.deepEqual(report.coverage.wide.selected,[2,2]);
 assert.equal(report.rows[0].daily.length,365);
 assert.equal(report.rows[0].trades,1);
 assert.ok(!report.rows.some(r=>r.group==='minute'));
});
test('the add limit tightens only future entries, leaving existing positions intact',()=>{
 const first=signal('X');
 first.market.l[1]=96;first.market.c[1]=96;first.market.h[1]=100;
 const second=signal('Y');
 second.market.h[1]=100;second.market.c[1]=100;
 const third=signal('Z',start+BAR);
 const tape={from:start,to:start+DAY,events:[first,second,third]};
 const run=maxOpenWhenAdding=>runHistoryPortfolio(tape,config,{maxOpen:4,maxSameSide:3,maxOpenWhenAdding,releaseRunnerSlots:true});
 const restricted=run(2);
 assert.equal(restricted.skips.SLOTS,1);
 assert.deepEqual(restricted.trades.map(x=>x.symbol).sort(),['X','Y']);
 assert.equal(run(3).sums.n,3);
});
test('a missing tail can use the prior month ranks without changing original data or requesting prices',async t=>{
 const {rankedSegments,extendedMarket}=await import('../gate_kst_data.mjs');
 const {historyCache,historySegments,historyUniverse}=await import('../gate_history.mjs');
 const cache=fs.mkdtempSync(path.join(os.tmpdir(),'slot-ranks-'));
 t.after(()=>fs.rmSync(cache,{recursive:true,force:true}));
 const st=historyCache(path.join(cache,'bars'),{freeMiB:0});
 const assets=Array.from({length:201},(_,i)=>({symbol:i?'X'+i+'USDT':'BTCUSDT'}));
 const from=Date.UTC(2026,9,10),to=from+DAY,window={from,to};
 const vols={};
 for(const [i,{symbol}] of assets.entries()){
  const start=Date.UTC(2026,8,1),volume=300-i;
  st.put({symbol,interval:'1d',start,end:Date.UTC(2026,9,1)},Array.from({length:10},(_,j)=>[start+j*DAY,1,1,1,1,1,volume]));
  vols[symbol]={'2026-09':{days:10,volume:volume*10}};
 }
 const months=historyUniverse(vols,window),manifest={months,segments:historySegments(months),window};
 const dir=path.join(cache,'kst-study-v1');
 const m=extendedMarket({dir,cache,assets,manifest,config,cacheOnly:true,guard:()=>{}});
 await assert.rejects(m.prepare(),/CACHE_ONLY/);
 const segments=historySegments(m.months);
 const subset=rankedSegments({months:m.months,segments},from,to,200);
 assert.equal(subset.length,81);assert.equal(subset[0].symbol,'BTCUSDT');
 assert.equal(subset.at(-1).symbol,'X199USDT');assert.equal(segments.length,201);
 assert.equal(fs.existsSync(dir),false);
});
test('slot replay survives five minutes of progress, stops on silence or the absolute ceiling',()=>{
 const s=1234,m=60000;
 assert.equal(slotWatchExpired(s,null,s+5*m),true);
 assert.equal(slotWatchExpired(s,{at:s+9*m},s+10*m),false);
 assert.equal(slotWatchExpired(s,{at:s+10*m},s+15*m),true);
 assert.equal(slotWatchExpired(s,{at:s+44*m},s+45*m),true);
});
test('only an advancing first slot worker killed near the old timeout can retry on startup',t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'gate-slot-retry-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 for(const slotStudy of [true,false]){
  const job=new GateHistoryJob({directory,slotStudy});
  fs.mkdirSync(job.dir,{recursive:true});
  const m=60_000;
  Object.assign(job.state,{status:'FAILED',startedAt:1000,error:'CHILD_EXIT',failures:1,nextTry:15*m,progress:{done:175,at:1000+4.8*m}});
  const read=()=>{job.save();return new GateHistoryJob({directory,slotStudy}).state};
  assert.equal(read().nextTry,slotStudy?undefined:15*m);
  assert.equal(read().failures,1);
  job.state.error='SLOT_CACHE_INCOMPLETE';assert.equal(read().nextTry,15*m);
  job.state.error='CHILD_EXIT';job.state.failures=2;assert.equal(read().nextTry,15*m);
  job.state.failures=1;job.state.progress=null;assert.equal(read().nextTry,15*m);
 }
});
