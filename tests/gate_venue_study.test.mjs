import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {BAR,DAY,historyWindow,collectGateHistory,readCache} from '../gate_history.mjs';
import {gateVenueStudy,fetchFunding,fundingRows,supplementalPages,prepareMinuteWindows} from '../gate_venue_study.mjs';
import {ladderReplayConfig} from '../daily_backtest.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {cachedPaperStudy,sweepCases} from '../gate_paper_sweep.mjs';
import {pushReport} from '../reports_push.mjs';
const window=historyWindow(Date.UTC(2026,11,13));
const c=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
const input={replay:ladderReplayConfig(c),detect:{settings:c.settings,zoneSignals:true,zoneMinMovePct:2.5}};
test('supplemental market coverage precedes the entries, funding is signed, duplicate and out-of-window rows are safe',async()=>{
 const pages=supplementalPages({...window,symbol:'BTCUSDT'});
 assert.ok(pages.h4[0].start<=window.from-90*DAY);
 assert.ok(pages.day[0].start<=window.from-180*DAY);
 assert.deepEqual(fundingRows([{t:6,r:'.005'},{t:5,r:'-.001'},{t:5,r:'-.001'},{t:7,r:'1e-4'}],5000,7000),[[5000,-.001],[6000,.005]]);
 assert.throws(()=>fundingRows([{t:5,r:'.002'},{t:5,r:'.003'}],0,6000),/CONFLICT/);
 assert.throws(()=>fundingRows([{t:5,r:null}],0,6000),/ROW/);
 const rows=await fetchFunding(async()=>[{t:window.readTo/1000+5,r:.003}],{contract:'BTC_USDT'},window);
 assert.deepEqual(rows,[]);
});
test('end-to-end isolated, resumable 365-day Gate report including selection lock, monthly totals and no account fields',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'venue-study-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let requests=0;
 const get=async(endpoint,q)=>{
  requests++;
  if(endpoint==='contracts')return [{name:'BTC_USDT',order_size_min:1,order_price_round:'.01',quanto_multiplier:'.001',taker_fee_rate:'0.00075'}];
  if(endpoint==='funding_rate')return [{t:q.from+600,r:'.0001'}];
  assert.equal(endpoint,'candlesticks');
  const step={'1d':DAY,'4h':14400000,'5m':BAR,'1m':60000}[q.interval];
  const list=[];
  for(let i=q.from*1000;i<=q.to*1000;i+=step)list.push({t:i/1000,o:10,h:10.01,l:9.99,c:10,v:1000,sum:10});
  return list;
 };
 const opts={dir,get,window,size:1,cacheOptions:{freeMiB:0}};
 const data=await collectGateHistory(opts);
 const run=()=>gateVenueStudy({...opts,data,input,options:{variants:[{id:'reference',group:'reference',change:{},control:true}],chunkDays:80,bootstrapReps:30}});
 const out=await run(),n=requests;
 const study=readCache(path.join(dir,'study.json'));
 assert.equal(out.period.days,365);assert.equal(out.period.coveragePct,100);
 assert.equal(out.reference.trades,0);
 assert.equal(study.ledgers.reference.length,365);
 assert.deepEqual(study.periods.map(x=>x.days),[219,73,73]);
 assert.equal(study.summary.reference_1700_comp.months.length,13);
 assert.equal(study.summary.reference_18000_fixed.stats.net,0);
 assert.equal(study.checks.balanced.pass,false);
 assert.equal(study.minute.stats.accepted,0);
 assert.equal(study.minute.holdout.stats.requested,0);
 assert.equal(study.minute.scope,'ALL_HOURLY_CANDIDATES');
 assert.equal(study.complete,true);
 assert.equal(study.context.fundingSymbols,1);
 assert.equal(study.config.contractTaker,true);
 assert.deepEqual(study.context.fees,{source:'GATE_CONTRACT_TAKER_SNAPSHOT',fallbackBps:6,contracts:1,priced:1,min:.00075,max:.00075});
 assert.deepEqual(readCache(path.join(dir,'lock.json')).locked,study.locked);
 fs.mkdirSync(path.join(dir,'.git'));
 await pushReport(dir,{gateHistory:out},{git:async()=>'',files:{[out.report]:JSON.stringify(study)}});
 assert.equal(readCache(path.join(dir,out.report)).tested,1);
 const paper=await cachedPaperStudy({dir,input,cases:sweepCases().slice(0,2)});
 assert.equal(paper.coverage.requested,0);assert.equal(paper.rows.length,2);
 assert.equal(paper.rows[0].minute,null);assert.equal(paper.rows[0].annual.ret,0);
 assert.deepEqual(readCache(path.join(dir,'study.json')),study);
 await run();assert.equal(n,requests);
});

test('minutes use bounded per-symbol sorted reads and distinguish missing prices from pauses and rate limits',async()=>{
 const plan=[['AAA',3],['BBB',2],['AAA',2],['CCC',1],['BBB',1]].map(([symbol,at])=>({symbol,at,end:at+1}));
 const groups={},progress=[];
 let busy=0,peak=0;
 const {errors,missing}=await prepareMinuteWindows(plan,async(s,t)=>{
  (groups[s]??=[]).push(t);peak=Math.max(peak,++busy);
  await new Promise(r=>setImmediate(r));busy--;
  if(s==='CCC')throw Object.assign(Error('missing'),{code:'HTTP_400'});
 },{onProgress:p=>progress.push(p)});
 assert.equal(peak,2);
 assert.deepEqual(groups,{AAA:[2,3],BBB:[1,2],CCC:[1]});
 assert.equal(errors.HTTP_400,1);assert.deepEqual([...missing],['CCC@1']);
 assert.equal(progress.at(-1).done,5);assert.equal(progress.at(-1).failed,1);
 await assert.rejects(prepareMinuteWindows(plan,async()=>{}, {shouldPause:()=>true}),/PAUSED/);
 for(const code of ['HTTP_429','ARCHIVE_HTTP_429','DISK_RESERVE']){
  await assert.rejects(prepareMinuteWindows(plan,async()=>{throw Object.assign(Error(code),{code})}),{code});
 }
});
