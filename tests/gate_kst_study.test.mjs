import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {calendar,cases,packTape,restoreTape,streamCase} from '../gate_kst_study.mjs';
import {BAR,DAY,GateHistoryJob,saveCache,historyCache,historyUniverse,historySegments} from '../gate_history.mjs';
import {HOUR,quoteDay,makePrices} from '../history_signals.mjs';
import {expandedRanks,extendedMarket} from '../gate_kst_data.mjs';
import {ladderReplayConfig} from '../daily_backtest.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
const config=ladderReplayConfig(scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'}));
const start=Date.parse('2026-08-31T15:00:00Z');
const temp=t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gate-kst-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;
};
test('KST fill limits reset at noon and midnight only, independently of attempts',()=>{
 const g=calendar({am:1,pm:3});
 for(let i=0;i<4;i++)assert.equal(g.entryGate(start),null);
 g.onEntry(start+HOUR);
 assert.equal(g.entryGate(start+12*HOUR-1),'CAP');
 for(let i=0;i<3;i++){
  const t=start+12*HOUR;
  assert.equal(g.entryGate(t),null);g.onEntry(t);
 }
 assert.equal(g.entryGate(start+DAY-1),'CAP');
 assert.equal(g.entryGate(start+DAY),null);
 assert.equal(calendar({exclude:[21,22,23]}).entryGate(start+21*HOUR),'HOUR');
 assert.equal(calendar({week:'weekend'}).entryGate(start),'WEEK');
 assert.equal(calendar({week:'weekend'}).entryGate(start+4*DAY),null);
 const d=calendar({daily:1});d.onEntry(start);assert.equal(d.entryGate(start+13*HOUR),'CAP');
 assert.equal(cases(120).filter(x=>x.tag==='cap').length,144);
});
test('24h uses only previous bars including the left edge',()=>{
 const rows=[-DAY-BAR,-DAY,-BAR,0,BAR].map((x,i)=>[start+x,1,1,1,1,1,10**i]);
 assert.equal(quoteDay(rows,start),110);
});
test('entry caps, volume and ranks leave management intact, replay survives slicing',()=>{
 const window={from:start,to:start+365*DAY};
 function signal(i,rank=1,q=2000000){
  const at=start+i*HOUR;
  const rows=Array.from({length:145},(_,k)=>[at+(k-1)*BAR,100,102,99,102,100,10000]);
  const market={...makePrices(rows,at-BAR,at+144*BAR),asset:{lot:.001,minQty:.001,tick:.01},funding:[],zones:()=>[]};
  return {symbol:'X'+i+'USDT',market,i:1,d:1,direction:'LONG',score:80,lev:10,atr:1,session:'ASIA',at,move:5,trend:1,quoteDay:q,rank};
 }
 const events=[signal(0,201),signal(1,10,1999999),signal(2),signal(3),signal(12),signal(13),signal(24)];
 const d={size:200,h:7,f:3,am:1,pm:3,tag:'selected',floor:2000000};
 const run=streamCase(d,config,window),split=streamCase(d,config,window);
 run.feed({...window,events});const r=run.finish();
 assert.equal(r.trades,4);assert.equal(r.capped,1);assert.equal(r.volumeSkips,1);
 assert.equal(r.bins.am.n,2);assert.equal(r.bins.pm.n,2);
 const cut=start+3*HOUR;
 split.feed(restoreTape(packTape({from:start,to:cut,events:events.slice(0,3)})));
 split.feed(restoreTape(packTape({from:cut,to:window.to,events:events.slice(3)})));
 assert.deepEqual(split.finish(),r);
});
test('the requested slot limit survives even when the skipped entry count is zero',()=>{
 const window={from:start,to:start+365*DAY};
 const run=streamCase(cases(120).find(x=>x.slots===4),config,window);
 run.feed({...window,events:[]});
 const result=run.finish();
 assert.equal(result.slotLimit,4);
 assert.equal(result.slots,0);
});
test('partial exports are isolated and never publish empty studies',t=>{
 const directory=temp(t),job=new GateHistoryJob({directory,kstStudy:true});
 fs.mkdirSync(job.dir,{recursive:true});job.state.status='RUNNING';
 const file=path.join(job.dir,'study.json');
 const study={version:job.state.version,schema:2,complete:false,venue:'GATEIO',rows:[]};
 saveCache(file,study);assert.equal(job.reportFile(),null);
 study.rows.push({n:3});saveCache(file,study);assert.deepEqual(JSON.parse(job.reportFile()),study);
 job.state.status='DONE';assert.equal(job.reportFile(),null);
 assert.notEqual(job.dir,new GateHistoryJob({directory,paperSweep:true}).dir);
});
test('frozen previous-month ranks and cache-only expanded source',async t=>{
 const cache=temp(t),dir=path.join(cache,'kst-study-v1'),st=historyCache(path.join(cache,'bars'),{freeMiB:0});
 const assets=Array.from({length:121},(_,i)=>({symbol:i?'X'+i+'USDT':'BTCUSDT'}));
 const from=Date.UTC(2026,9,10),to=from+DAY,window={from,to};
 const vols={};
 for(const [i,{symbol}] of assets.entries()){
  const start=Date.UTC(2026,8,1),volume=200-i;
  st.put({symbol,interval:'1d',start,end:Date.UTC(2026,9,1)},Array.from({length:10},(_,j)=>[start+j*DAY,1,1,1,1,1,volume]));
  vols[symbol]={'2026-09':{days:10,volume:volume*10}};
 }
 const months=historyUniverse(vols,window),manifest={months,segments:historySegments(months),window};
 const {months:full}=expandedRanks(cache,assets,manifest);
 assert.equal(full[0].symbols[120],'X120USDT');
 const market=extendedMarket({dir,cache,assets,manifest,config,guard:()=>{},notify:()=>{}});
 assert.equal(market.months[0].ref,'2026-09');
 months[0].symbols.reverse();
 assert.throws(()=>expandedRanks(cache,assets,manifest),/RANK_MISMATCH/);
});
