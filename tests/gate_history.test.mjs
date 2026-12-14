import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {BAR,DAY,historyWindow,gateReader,gatePage,gateInstruments,monthlyVolume,historyUniverse,historySegments,historyPages,
 GateHistoryJob,readCache,saveCache,collectGateHistory,historyCache,readPage} from '../gate_history.mjs';

function temp(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gate-history-'));
 t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
 return dir;
}
const now=Date.parse('2026-12-13T10:10:00Z'),win=historyWindow(now);
const candle=t=>({t:t/1000,o:5,h:7,l:2,c:4,v:10,sum:20});
const asset={symbol:'BTCUSDT',contract:'BTC_USDT',multiplier:0.5};
const contract={name:'BTC_USDT',order_price_round:'0.1',order_size_min:1,quanto_multiplier:'.001'};
test('365 full KST dates and an additional closed day of exits, no current partial KST day',()=>{
 assert.equal(new Date(win.from).toISOString(),'2025-12-11T15:00:00.000Z');
 assert.equal(win.to-win.from,365*DAY);
 assert.equal(win.readTo-win.to,DAY);
 assert.ok(win.readTo<now);assert.throws(()=>historyWindow(now,364));
});
test('only coin contracts, inactive contracts retained for historical evaluation',()=>{
 const a=gateInstruments([contract,{...contract,name:'GONE_USDT',status:'delisted'},
  {...contract,name:'GOLD_USDT',contract_type:'metal'},{...contract,name:'USDC_USDT'},{...contract,name:'NVDA_USDT'}]);
 assert.deepEqual(a.map(x=>x.symbol),['BTCUSDT','GONEUSDT']);assert.equal(a[1].liveNow,false);
 assert.equal(a[0].lot,.001);
});
test('Gate public requests, backoff, pagination, sort, contract multiplier, exclusive end and conflicting prices',async()=>{
 let attempts=0;
 const get=gateReader({gapMs:0,sleep:async()=>{},fetcher:async(url,options)=>{
  assert.equal(options.method,'GET');assert.equal(options.redirect,'error');assert.deepEqual(options.headers,{Accept:'application/json'});
  const u=new URL(url);assert.equal(u.host,'api.gateio.ws');assert.equal(u.searchParams.has('limit'),false);
  assert.equal(u.searchParams.get('from'),'0');assert.equal(u.searchParams.get('to'),'599');
  if(++attempts===1)return new Response('{}',{status:429});
  return Response.json([candle(2*BAR),candle(BAR),{...candle(0),sum:undefined},candle(BAR)]);
 }});
 await assert.rejects(get('orders'),/PUBLIC_HISTORY_ONLY/);
 const rows=await gatePage(get,asset,'5m',0,2*BAR);assert.equal(rows.length,2);assert.equal(attempts,2);
 assert.deepEqual(rows[0],[0,5,7,2,4,5,20]);
 await assert.rejects(gatePage(async()=>[candle(0),{...candle(0),c:5}],asset,'5m',0,BAR),/CONFLICT/);
 await assert.rejects(gatePage(async()=>[candle(3*BAR)],asset,'5m',0,BAR),/TIME_SHIFT/);
 await assert.rejects(gatePage(async()=>[{...candle(0),l:6}],asset,'5m',0,BAR),/OHLC/);
 const p=historyPages({symbol:'AAUSDT',start:0,end:4000*BAR});
 assert.equal(p.length,3);assert.equal(p[0].end,p[1].start);assert.equal(p.at(-1).end,4000*BAR);
});
test('monthly membership uses no target-month or future information, including a future delisting',()=>{
 const from=Date.UTC(2026,0,1),to=Date.UTC(2026,2,1);
 const a=monthlyVolume([[from-DAY,0,0,0,0,0,20]]),b=monthlyVolume([[from-DAY,0,0,0,0,0,10],[from,0,0,0,0,0,100]]);
 const m=historyUniverse({AAA:a,BBB:b},{from,to,size:1,minDays:1});
 assert.deepEqual(m.map(x=>x.symbols),[['AAA'],['BBB']]);
 const both=historySegments(m.map(x=>({...x,symbols:['AAA']})));
 assert.equal(both.length,1);assert.equal(both[0].start,from-2*DAY);assert.equal(both[0].end,to+DAY);
});
test('cache recovers from corrupt pages, respects disk reserve and rejects unsafe keys',t=>{
 const dir=temp(t),p=historyPages({symbol:'BTCUSDT',start:0,end:BAR})[0],cache=historyCache(dir,{freeMiB:0});
 cache.put(p,[[0,5,7,2,4,5,20]]);assert.equal(readPage(dir,p).length,1);
 fs.writeFileSync(path.join(dir,fs.readdirSync(dir)[0]),'x');assert.equal(readPage(dir,p),null);
 assert.throws(()=>cache.put({...p,symbol:'../BAD'},[]),/CACHE_KEY/);
 assert.throws(()=>historyCache(dir,{maxMiB:0}).check(),/DISK_RESERVE/);
});
test('full year collection, warmup not counted, partial history is reported, restart uses saved pages only',async t=>{
 const dir=temp(t);
 let reads=0;
 const get=async(endpoint,q)=>{
  reads++;
  if(endpoint==='contracts')return [contract];
  const step=q.interval==='1d'?DAY:BAR;
  const rows=[];for(let i=q.from*1000;i<=q.to*1000;i+=step)if(step===DAY||i!==win.from)rows.push(candle(i));
  return rows;
 };
 const opts={dir,get,window:win,size:1,cacheOptions:{freeMiB:0}};
 const {coverage:c}=await collectGateHistory(opts);assert.ok(reads>50);
 assert.equal(c.expected,365*288);assert.equal(c.missing,1);assert.ok(c.bars>c.expected);
 const before=reads;const again=await collectGateHistory(opts);assert.equal(before,reads);assert.equal(again.coverage.requests,0);
 await assert.rejects(collectGateHistory({...opts,shouldPause:()=>true}),/PAUSED/);
});
test('worker isolated, paused during nightly study, restarts and runs once per version',t=>{
 const directory=temp(t);let child,busy=true;
 const opts={directory,busy:()=>busy,now:()=>now,payload:()=>({replay:{minScore:70},secret:'forbidden'}),spawnFn:(cmd,args,opt)=>{
  assert.deepEqual(Object.keys(opt.env),['PATH','NODE_ENV']);
  assert.equal(JSON.stringify(args).includes('forbidden'),false);
  child=new EventEmitter();child.stdout=new EventEmitter();return child;
 }};
 const job=new GateHistoryJob(opts);assert.equal(job.tick(),false);busy=false;
 assert.equal(job.tick(),true);assert.equal(job.tick(),false);
 assert.equal(readCache(path.join(job.dir,'input.json')).secret,undefined);
 const file=path.join(job.dir,'study.json');
 const draft={schema:2,version:job.status().version,complete:false,minute:{pending:true}};
 saveCache(file,draft);
 assert.equal(job.reportFile(),null);
 child.stdout.emit('data',JSON.stringify({phase:'MINUTE_READ'})+'\n');
 assert.deepEqual(JSON.parse(job.reportFile()),draft);
 saveCache(file,{...draft,version:1});assert.equal(job.reportFile(),null);
 saveCache(file,draft);
 child.stdout.emit('data','{"done":1}\n');assert.equal(job.status().progress.done,1);
 busy=true;job.tick();assert.equal(fs.existsSync(job.flag),true);
 child.emit('exit',75);assert.equal(job.status().status,'PAUSED');
 busy=false;assert.equal(job.tick(),true);assert.equal(fs.existsSync(job.flag),false);
 assert.equal(job.reportFile(),null);
 saveCache(path.join(job.dir,'result.json'),{coverage:{observed:123}});child.emit('exit',0);
 assert.equal(job.status().status,'DONE');assert.equal(new GateHistoryJob(opts).tick(),false);
 assert.equal(job.reportFile(),null);
 saveCache(file,{...draft,complete:true,minute:{stats:{accepted:0}}});
 assert.equal(JSON.parse(job.reportFile()).complete,true);
});
