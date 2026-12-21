import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {GateEntryQuality,executionReport,replayEntry,ENTRY_FILE} from '../gate_entry_quality.mjs';
import {normalizeBook} from '../venue_market_data.mjs';
import {qualityHTML} from '../public/gate_slot_pair_ui.js';

const T=1797669000000;
const entry={symbol:'BTCUSDT',direction:'LONG',barAt:T-10000,at:T,checked:100,tick:.01,qty:10,step:.1,multiplier:.1};
const waits=[0,500,1000,2000];
const book=(ms,bid=99.98,ask=100.05,depth=40)=>normalizeBook('GATEIO',{
 current:(T+ms)/1000,bids:[{p:bid,s:depth},{p:bid-.2,s:200}],asks:[{p:ask,s:depth},{p:ask+.2,s:200}]
},{receivedAt:T+ms,now:T+ms});
const frames=()=>Object.fromEntries(waits.map(t=>[t,book(t)]));
const item=(e=entry,books=frames(),ticks=[])=>({...e,key:[e.symbol,e.direction,e.barAt].join('|'),...replayEntry(e,books,ticks)});
const row=(net=100,e=entry)=>({mode:'LIVE',trigger:'SCAN',management:'TRADER_LADDER',direction:e.direction,
 symbol:e.symbol,barAt:e.barAt,latency:{orderSentAt:e.at,executionMode:'MARKET'},plan:{checkedPrice:e.checked,signalClose:e.checked},
 entry:{price:100.2,qty:e.qty,at:e.at+1500},pnl:{realized:{source:'EXCHANGE',netUSD:net}}});
const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-6,x+' vs '+y);
test('all 15 alternatives share a full-depth VWAP, count base units and charge costs once',()=>{
 const v=item(),a=v.results['1000-market'],b=v.results['1000-ioc15'];
 assert.equal(Object.keys(v.results).length,15);
 close(a.fraction,1);close(a.priceCost,1.7);close(a.fee,1001.7*.0005);
 close(b.fraction,.4);close(b.priceCost,.2);close(b.fee,400.2*.0005);
 assert.equal(v.results['1000-guard'].fraction,0);
 assert.equal(v.views[0].vwapBps,17);
});
test('short side uses bids, lot precision, downward price protection and adverse spread',()=>{
 const f=Object.fromEntries(waits.map(t=>[t,book(t,99.85,100.14,35)]));
 const a=item({...entry,direction:'SHORT',step:1},f);
 assert.equal(a.results['500-ioc10'].fraction,0);
 assert.equal(a.results['500-ioc15'].fraction,.3);
 close(a.results['500-ioc15'].priceCost,.45);assert.equal(a.results['500-guard'].fraction,0);
 const b=item({...entry,direction:'SHORT',step:1},f,[{size:100,at:T+800,price:100.04}]);
 assert.equal(b.results['500-ioc15'].fraction,.3);
 assert.equal(b.views[1].makerPct,100);close(b.results['1000-market'].priceCost,-.1);
});
test('no hindsight or touch fills, partial maker quantity is removed before fallback',()=>{
 const a=item(entry,frames(),[
  {at:T-1,price:98,size:-200},{at:T+200,price:99.99,size:-100},{at:T+300,price:99.98,size:20},
  {at:T+501,price:99.98,size:-20},{at:T+1200,price:99,size:-200},{at:T+2001,price:99,size:-100}]);
 assert.deepEqual(a.views.map(x=>x.makerPct),[0,20,100]);
 close(a.results['1000-ioc10'].fraction,.6);close(a.results['1000-ioc10'].priceCost,.18);
 close(a.results['2000-market'].fee,999.9*.0002);
});
test('market recheck compares each deadline separately, no late fallback after post-only rejection',()=>{
 const f=frames();f[500]=book(500,99.96,100.01,200);
 f[2000]=book(2000,99.7,100.01,200);
 const a=item(entry,f);
 assert.equal(a.results['500-guard'].fraction,1);
 assert.equal(a.results['2000-guard'].fraction,0);
 f[0]=book(0,99.95,99.96,200);const b=item(entry,f);
 assert.equal(b.crossed,true);
 for(const wait of waits.slice(1))close(b.results[wait+'-market'].priceCost,-.4);
});
test('stale, missing, shallow, late or invalid books exclude the entire pair',()=>{
 for(const [k,b] of [['BOOK',null],['BOOK',book(500,101,100)],['LATE',book(1000)],['LATE',book(0)],
  ['DEPTH',{...book(500),levels:{...book(500).levels,asks:[[100.05,1]]}}]]){
  const f=frames();f[500]=b;assert.throws(()=>item(entry,f),new RegExp(k));
 }
});
test('profit foregone and loss avoided are pro-rated on settled quantities only, 1s market is zero',()=>{
 const e={...entry,barAt:entry.barAt+300000,at:T+300000};
 const b={...item(),key:[e.symbol,e.direction,e.barAt].join('|'),at:e.at};
 const report=executionReport([row(),row(),row(-50,e)],[item(),b]);
 assert.equal(report.paired,2);assert.equal(report.actual.trades,2);
 close(report.actual.checkedUSD,4);close(report.actual.above15NetUSD,50);
 const a=report.variants.find(x=>x.id==='1000-ioc15');
 close(a.missedWinUSD,60);close(a.avoidedLossUSD,30);close(a.priceImprovementUSD,.96);
 close(a.deltaUSD,-29.03952);
 const base=report.variants.find(x=>x.id==='1000-market');
 assert.equal(base.deltaUSD,0);assert.equal(a.partial,2);
 const bad=executionReport([row()],[{...item(),qty:8},b,{error:'LATE'}]);
 assert.equal(bad.paired,0);assert.equal(bad.pending,1);
 assert.equal(bad.excluded.MISMATCH,1);assert.equal(bad.excluded.LATE,1);
 assert.ok(bad.variants.every(x=>x.deltaUSD===null));
 const unconfirmed=row();unconfirmed.pnl.realized.source='ESTIMATE';
 assert.equal(executionReport([unconfirmed],[item()]).paired,0);
});
const options=()=>{let i=0;return {now:()=>T,wait:async()=>{},readBook:async()=>book(waits[i++]),
 readPrints:async()=>[1,1].map(id=>({contract:'BTC_USDT',create_time_ms:T+800,price:'99.97',size:'-20',id}))}};
test('collector deduplicates symbols and print IDs, persists samples and never overwrites corrupted data',async t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'gate-obs-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const p=new GateEntryQuality({...options(),directory});
 await Promise.all([p.observe(entry),p.observe(entry)]);
 const s=p.status([row()]);assert.equal(s.paired,1);assert.equal(s.recent[0].views[1].makerPct,20);
 assert.deepEqual(fs.readdirSync(directory),[ENTRY_FILE]);
 const q=new GateEntryQuality({...options(),directory});await q.observe(entry);
 assert.deepEqual(q.status([row()]),s);
 fs.writeFileSync(path.join(directory,ENTRY_FILE),'bad');
 assert.throws(()=>new GateEntryQuality({directory}));assert.equal(fs.readFileSync(path.join(directory,ENTRY_FILE),'utf8'),'bad');
});
test('tape failure and saturation are counted separately and never valued as savings',async()=>{
 for(const [k,readPrints] of [['TAPE',async()=>{throw Error('timeout')}],['TAPE_TRUNCATED',async()=>Array.from({length:1000},(_,id)=>({id,contract:'BTC_USDT',price:98,size:10,create_time_ms:T+100}))]]){
  const q=new GateEntryQuality({...options(),readPrints});await q.observe(entry);
  const s=q.status([row()]);assert.equal(s.excluded[k],1);assert.equal(s.paired,0);
 }
});
test('read-only rendering keeps missing samples distinct from zero and escapes symbols',()=>{
 const q=new GateEntryQuality(options());
 const empty=qualityHTML(q.status([row()]));assert.match(empty,/표본 대기/);assert.match(empty,/15가지/);
 const report=executionReport([row()],[item()]);report.actual.recent[0].symbol='<b>x</b>';
 const html=qualityHTML({...q.status([]),...report});
 assert.match(html,/&lt;b&gt;x/);assert.match(html,/IOC 0.15%/);assert.doesNotMatch(html,/<button|<form|<input/);
 const code=fs.readFileSync(new URL('../gate_entry_quality.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(code,/placeOrder|cancelOrder|TradeClient|\.env\b|apiKey|POST/);
});
test('one transient read can recover at its original deadline, rate limits and raw error messages do not retry',async()=>{
 for(const code of ['HTTP_503','HTTP_429','BAD_ERROR_RAW']){
  let calls=0;
  const q=new GateEntryQuality({...options(),readBook:async()=>{
   const i=calls++;
   if(!i)throw Object.assign(Error('bad data'),{code});
   return book([0,500,1000,2000,0][i]);
  }});
  await q.observe(entry);
  const s=q.status([row()]);
  assert.equal(calls,code==='HTTP_503'?5:4);
  assert.equal(s.paired,code==='HTTP_503'?1:0);
  assert.equal(s.recent[0].diagnostics[0].reason,code==='BAD_ERROR_RAW'?'UNAVAILABLE':code);
  assert.doesNotMatch(JSON.stringify(s),/bad data|BAD_ERROR_RAW/);
 }
});
test('stage timings, leverage and reserved percentages are independent of missing data',()=>{
 const a=row();a.entry.leverage=7;a.ladder={reserveMarginUSD:90};a.capitalBasisUSD=600;
 a.latency.marketDoneAt=a.latency.orderSentAt-500;
 a.latency.fillConfirmedAt=a.entry.at+150;
 a.latency.catalystDoneAt=a.latency.orderSentAt-100;a.latency.enrichDoneAt=a.latency.orderSentAt-250;
 const report=executionReport([a],[]).actual;
 assert.deepEqual(report.latency.readToOrder,{n:1,median:500,p90:500});
 assert.equal(report.latency.toConfirmation.median,11650);assert.equal(report.latency.newsWait.median,150);
 assert.equal(report.latency.toEntry.median,11500);assert.equal(report.latency.order.median,1500);
 assert.equal(report.recent[0].marginPct,15);assert.equal(report.recent[0].leverage,7);
 assert.equal(executionReport([row()],[]).actual.latency.readToOrder.median,null);
 const html=qualityHTML({...new GateEntryQuality(options()).status([a]),flow:{recent:[{symbol:'<img src=x>'}]}});
 assert.match(html,/0.50초/);assert.match(html,/15.00%/);assert.doesNotMatch(html,/<img/);
});

test('independent pre-scan clock requires two bounded overlapping samples, never fits a late frame',async()=>{
 const {depthClock}=await import('../gate_entry_quality.mjs');
 const good={start:T,end:T+100,server:T+850};
 assert.equal(depthClock([good,{...good,server:T-100}]),null);
 assert.equal(depthClock([good,{...good,end:T+400}]),null);
 assert.deepEqual(depthClock([good,good]),{offset:800,uncertainty:50});
 const q=new GateEntryQuality({...options(),readPrints:async()=>[
  {contract:'BTC_USDT',create_time:Math.floor(T/1000)-30,price:'99.97',size:'2',id:'2'},
  {contract:'BTC_USDT',create_time_ms:T+100,price:'99.97',size:'2',id:'1'}]});
 await q.observe(entry);
 assert.equal(q.paperStatus().valid,1);
 assert.equal(q.paperStatus().variants.length,15);
 assert.equal(q.status([]).paired,0);
 const bad=new GateEntryQuality({...options(),readPrints:async()=>[
  {contract:'BTC_USDT',create_time:Math.ceil(T/1000),price:'99.97',size:'2',id:'2'}]});
 await bad.observe(entry);
 assert.equal(bad.paperStatus().recent[0].diagnostics[0].reason,'TAPE_TIME');
});

test('mark and trade windows stay separate and missing mark bars are not filled',async()=>{
 const {lossWindows}=await import('../gate_entry_quality.mjs');
 const r={...row(),ladder:{filled:1},exit:{at:T+95000},pnl:{realized:{source:'EXCHANGE',netUSD:-10}}};
 const names=[];
 const data=await lossWindows([r,{...r,ladder:{filled:2}}],async(endpoint,{contract,interval,from,to})=>{
  names.push(contract);assert.equal(endpoint,'candlesticks');assert.equal(interval,'1m');
  const bars=[];for(let t=from;t<=to;t+=60)bars.push({t,o:10,h:11,l:8,c:9});
  return contract.startsWith('mark_')?bars.slice(1):bars;
 },T+180000);
 assert.deepEqual(names,['BTC_USDT','mark_BTC_USDT']);
 assert.ok(data[0].last.length>1);assert.equal(data[0].mark,null);
});

test('a late frame retains other valid horizons without contaminating matched fills',async()=>{
 const opts=options();let i=0;
 const q=new GateEntryQuality({...opts,readBook:async()=>book([0,500,1000,2500][i++])});
 await q.observe(entry);
 const s=q.paperStatus();
 assert.equal(s.valid,0);assert.equal(s.excluded.LATE,1);
 assert.deepEqual(s.windows.map(w=>w.valid),[1,1,0]);
 assert.equal(q.status([row()]).paired,0);
 assert.match(qualityHTML({...q.status([]),paper:s}),/500ms 유효 1건/);
});
test('isolated public worker preserves expired deadlines and deduplicates in-flight observations',async t=>{
 const q=new GateEntryQuality();
 q.isolate();
 const worker=q.worker;worker.ref();t.after(()=>worker.terminate());
 const at=Date.now()-15000;
 const result=new Promise((resolve,reject)=>{
  worker.once('error',reject);
  worker.on('message',m=>{if(m.type==='result')resolve(m.item)});
 });
 await Promise.all([1,2].map(()=>q.observe({...entry,at})));
 const rec=await result;
 assert.equal(rec.error,'LATE');assert.equal(rec.frames.length,4);
 const s=q.status([]);
 assert.equal(s.observations,1);assert.equal(s.valid,0);assert.equal(s.sampler.late,1);
 assert.equal(s.sampler.windows[0].missedStart,1);
 assert.equal(s.sampler.mode,'worker');assert.equal(s.collecting,0);
 assert.match(qualityHTML(s),/별도 수집/);
});

test('cold depth connections can recover before the scan without accepting slow samples or a stale clock',async()=>{
 let now=T-8000,starts=0;
 const q=new GateEntryQuality({...options(),offset:()=>450,now:()=>now,readBook:async symbol=>{
  assert.equal(symbol,'BTCUSDT');
  const start=now,rtt=[582,387,86,88][starts++];now+=rtt;
  return {ok:true,sourceTime:start+rtt/2+2};
 }});
 await q.warmClock();
 assert.equal(starts,4);assert.equal(q.clockAt(T).offset,2);
 assert.equal(q.clockAt(T).uncertainty,43);
 assert.equal(q.status([]).sampler.clock.at,now);
 assert.equal(q.clockAt(now-1),null);assert.equal(q.clockAt(now+400000),null);
 const o=options(),used=[];
 now=T;q.readBook=async(s,offset)=>{used.push(offset);return o.readBook()};
 await q.observe(entry);
 assert.deepEqual(used,[2,2,2,2]);assert.equal(q.status([row()]).valid,1);
});
