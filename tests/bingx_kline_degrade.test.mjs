// BingX 5분봉 WS 캐시 열화 수정 (user approval 2026-12-09 08:50 KST). Report 2026-12-09: the cache was DEGRADED most of the
// time (misses DEGRADED 11000 vs hits 4283). The differing checks were (1) prices differing with the volume equal, on five
// coins only, again and again (ESPORTS, RIVER, CP, H, AGT), and (2) volume-only differences spread over many coins. The old
// rule (20 % of the last 20 checks, 1 h, re-armed by every check) was re-armed by the REST reads of the degraded scans.
// Offline: KlineCache + BingXKlineStream with fake sockets / REST; no exchange, Telegram or user file is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gzipSync} from 'node:zlib';
import {KlineCache,KLINE_STREAM_DEFAULTS,classifyKlineRows,relativeDiff} from '../kline_stream.mjs';
import {BingXKlineStream,BINGX_KLINE_STREAM_DEFAULTS,bingxCachePolicy} from '../bingx_kline_stream.mjs';
import {bingxKlineRows} from '../venue_charts.mjs';

const M5=300000,MIN=60000;
const T_BASE=Math.floor(Date.parse('2026-12-09T00:00:00Z')/M5)*M5;
const D=BINGX_KLINE_STREAM_DEFAULTS;
// Deterministic BingX REST rows (venue_charts.bingxKlineRows form) for coin index c and open time t.
const restObj=(c,t)=>{const k=Math.round(t/M5),p=1+c*.37+Math.sin(k/5+c)*.02,o=+p.toFixed(4),cl=+(p*(1+Math.cos(k+c)*.004)).toFixed(4);
 return {time:t,open:String(o),high:String(+(Math.max(o,cl)*1.003).toFixed(4)),low:String(+(Math.min(o,cl)*.997).toFixed(4)),close:String(cl),volume:String(1000+((k*31+c*17)%400))}};
const restRow=(c,t)=>bingxKlineRows([restObj(c,t)],'5m')[0];
// The same candle with its volume scaled (prices equal): quoteVolume = volume x close, as BingX rows.
const withVolume=(row,f)=>{const v=row[5]*f;return [row[0],row[1],row[2],row[3],row[4],v,row[6],v*row[4]]};
// The same candle with its open one tick off (volume equal), as the ESPORTS / RIVER / CP / H / AGT checks.
const withOpen=(row,tick=.0001)=>[row[0],+(row[1]+tick).toFixed(4),Math.max(row[2],+(row[1]+tick).toFixed(4)),row[3],row[4],row[5],row[6],row[7]];
// A 61-row REST read at time `now` (60 closed + the in-progress one).
const restRead=(c,lastClosedOpen)=>Array.from({length:61},(_,i)=>restRow(c,lastClosedOpen-(59-i)*M5));
const bingxCache=(clock,extra={})=>{const c=new KlineCache({now:()=>clock.t,requireRecentMatches:D.trustMatches});c.setPolicy({...bingxCachePolicy(),...extra});return c};
const trust=(cache,t)=>{for(let i=0;i<3;i++)cache.noteCheck({symbol:'TRUST'+i+'USDT',interval:'5m',openTime:t,equal:true})};

test('policy: BingX tolerates volume-only differences up to 5 %, quarantines per coin, degrades only on 3+ coins for 15 min; Binance default unchanged', ()=>{
 assert.equal(D.volumeTolerance,.05);assert.equal(D.symbolQuarantineMs,30*MIN);assert.equal(D.symbolReleaseMatches,3);
 assert.equal(D.minMismatchSymbols,3);assert.equal(D.degradeMs,15*MIN);
 // The Binance cache (closed flag) keeps the exact comparison and the 1 h whole-cache rule.
 const b=new KlineCache();
 assert.deepEqual([b.volumeTolerance,b.symbolQuarantineMs,b.minMismatchSymbols,b.degradeMs],[0,0,1,KLINE_STREAM_DEFAULTS.degradeMs]);
 const row=restRow(1,T_BASE),c=classifyKlineRows(withVolume(row,1.001),row);
 assert.deepEqual([c.equal,c.priceEqual,c.volumeOk],[false,true,false],'exact by default');
 const clock={t:T_BASE+M5+3000};const bc=new KlineCache({now:()=>clock.t});
 for(let i=0;i<3;i++)bc.noteCheck({symbol:'BTCUSDT',interval:'5m',openTime:T_BASE,...c});
 assert.equal(bc.verify.mismatched,3);assert.equal(bc.verify.tolerated,0);assert.equal(bc.degradedUntil,clock.t+KLINE_STREAM_DEFAULTS.degradeMs,'one coin, 3 of 3: degraded 1 h as before');
 assert.equal('policy' in bc.status(),false,'Binance status shape unchanged');
 // The stream sets the BingX policy on its cache.
 const k=new KlineCache(),s=new BingXKlineStream({cache:k,WebSocketImpl:class{addEventListener(){}}});void s;
 assert.deepEqual([k.volumeTolerance,k.symbolQuarantineMs,k.minMismatchSymbols,k.degradeMs,k.requireRecentMatches],[.05,30*MIN,3,15*MIN,3]);
 // Off: no policy is set (the cache never answers anyway).
 const off=new KlineCache();new BingXKlineStream({cache:off,enabled:false});assert.equal(off.volumeTolerance,0);
 // Relative difference.
 assert.equal(relativeDiff(100,95),.05);assert.equal(relativeDiff(0,0),0);assert.equal(relativeDiff('x',1),Infinity);
});

test('volume-only differences within 5 %: counted tolerated, never degrade or quarantine, the REST row replaces the cached one, still served', ()=>{
 const clock={t:T_BASE},cache=bingxCache(clock),syms=['AAAUSDT','BBBUSDT','CCCUSDT'];
 const last0=T_BASE-M5;
 syms.forEach((s,c)=>cache.seed(s,'5m',[...restRead(c,last0),restRow(c,T_BASE)],T_BASE+1000));
 trust(cache,last0);
 // 30 closes; every stream candle is 0.5~4 % short on volume (the last trades missing), every check a REST read.
 for(let k=0;k<30;k++){
  const t=T_BASE+k*M5;clock.t=t+M5+2500;
  syms.forEach((s,c)=>cache.ingest(s,'5m',withVolume(restRow(c,t),1-(.005+((k+c)%8)*.005))));
  clock.t=t+M5+3100;
  syms.forEach((s,c)=>cache.seed(s,'5m',[...restRead(c,t),restRow(c,t+M5)],clock.t));
  for(const [c,s] of syms.entries())assert.deepEqual(cache.closed(s,'5m',60,clock.t),restRead(c,t).slice(0,60),'served, with the REST rows');
 }
 const v=cache.verify;
 assert.equal(v.tolerated,90);assert.equal(v.mismatched,0);assert.equal(cache.degraded(),false);assert.equal(cache.quarantineStatus().active,0);
 assert.equal(cache.misses.DEGRADED,undefined);assert.equal(cache.misses.QUARANTINED,undefined);
 const st=cache.status();
 assert.equal(st.verify.volumeWsLower,90,'the stream side had less volume');assert.ok(st.verify.volumeRel['<=5%']>0);
 assert.equal(st.verify.lastTolerated.fields.join(),'volume,quoteVolume');
 // A sampled re-read (BingXKlineStream.verifyNow) that differs by 2 % in volume: tolerated, the REST row put in place.
 const t=T_BASE+30*M5;clock.t=t+M5+2500;
 const s2=new BingXKlineStream({cache,WebSocketImpl:class{addEventListener(){}},now:()=>clock.t,setTimer:()=>0,clearTimer:()=>{},verify:async(sym,iv,ot)=>[restRow(syms.indexOf(sym),ot)],verifySamples:3});
 syms.forEach((s,c)=>cache.ingest(s,'5m',withVolume(restRow(c,t),.98)));
 clock.t=t+M5+45000;
 return s2.verifyNow('5m',t).then(n=>{
  assert.equal(n,3);assert.equal(s2.status().missedEstimate.sampleTolerated,3);assert.equal(s2.status().missedEstimate.sampleMismatched,0);
  syms.forEach((s,c)=>assert.deepEqual(cache.lastClosed(s,'5m'),restRow(c,t),'REST row in place'));
  assert.equal(cache.degraded(),false);assert.ok(cache.closed('AAAUSDT','5m',60,clock.t));
 });
});

test('volume beyond 5 %: a difference -> that coin quarantined (REST), the others served; prices are never tolerated', ()=>{
 const clock={t:T_BASE},cache=bingxCache(clock),syms=['AAAUSDT','BBBUSDT','CCCUSDT','DDDUSDT'];
 const last0=T_BASE-M5;syms.forEach((s,c)=>cache.seed(s,'5m',[...restRead(c,last0),restRow(c,T_BASE)],T_BASE+1000));trust(cache,last0);
 const t=T_BASE;clock.t=t+M5+2500;
 syms.forEach((s,c)=>cache.ingest(s,'5m',c===0?withVolume(restRow(c,t),.9):restRow(c,t)));
 clock.t=t+M5+3100;
 // AAA read over REST (e.g. a stale scan read) first: 10 % short -> differs.
 cache.seed('AAAUSDT','5m',[...restRead(0,t),restRow(0,t+M5)],clock.t);
 assert.equal(cache.verify.volumeMismatched,1);assert.equal(cache.isQuarantined('AAAUSDT','5m'),true);
 assert.equal(cache.closed('AAAUSDT','5m',60,clock.t),null);assert.equal(cache.misses.UNVERIFIED,1,'right after a difference: no coin served');
 // Trust comes back with 3 matching checks of other coins; AAA stays out.
 ['BBBUSDT','CCCUSDT','DDDUSDT'].forEach((s,i)=>cache.seed(s,'5m',[...restRead(i+1,t),restRow(i+1,t+M5)],clock.t));
 assert.ok(cache.closed('BBBUSDT','5m',60,clock.t));assert.equal(cache.closed('AAAUSDT','5m',60,clock.t),null);assert.equal(cache.misses.QUARANTINED,1);
 assert.equal(cache.degraded(),false,'one coin does not degrade the whole cache');
 // A one-tick price difference is never tolerated, whatever the volume tolerance.
 const c=classifyKlineRows(withOpen(restRow(1,t)),restRow(1,t),{volumeTolerance:.2});
 assert.deepEqual([c.equal,c.priceEqual,c.volumeOk,c.priceFields.join()],[false,false,true,'open']);
 // The mismatch log names the fields, the values ([cache, REST]) and how long after the close (report only).
 const log=cache.status().verify.mismatchLog.at(-1);
 assert.equal(log.symbol,'AAAUSDT');assert.equal(log.source,'SEED');assert.equal(log.ageSec,3);assert.deepEqual(log.fields,['volume','quoteVolume']);
 assert.equal(log.detail.volume[1],restRow(0,t)[5]);assert.ok(Math.abs(log.volumeRel-.1)<1e-9);
});

test('OHLC differs: that coin is never served once a check saw it; 3+ served coins differing degrade the whole cache for 15 min', async()=>{
 const clock={t:T_BASE},cache=bingxCache(clock),syms=Array.from({length:8},(_,i)=>`C${i}USDT`);
 const st=new BingXKlineStream({cache,WebSocketImpl:class{addEventListener(){}},now:()=>clock.t,setTimer:()=>0,clearTimer:()=>{},verify:async(s,iv,ot)=>[restRow(syms.indexOf(s),ot)]});
 const last0=T_BASE-M5;syms.forEach((s,c)=>cache.seed(s,'5m',[...restRead(c,last0),restRow(c,T_BASE)],T_BASE+1000));trust(cache,last0);
 // C0 (as ESPORTS): its stream open is one tick off at every close. Served coins are checked by the 3 sampled re-reads
 // 45 s after each close; a coin the cache does not serve is read over REST by the scan (and compared).
 let seenAt=null;const servedAfter=new Set(),served=new Set();
 for(let k=0;k<12;k++){
  const t=T_BASE+k*M5;clock.t=t+M5+2500;
  syms.forEach((s,c)=>cache.ingest(s,'5m',c===0?withOpen(restRow(c,t)):restRow(c,t)));
  clock.t=t+M5+3100;
  for(const [c,s] of syms.entries()){
   const hit=cache.closed(s,'5m',60,clock.t);
   if(hit){served.add(s);if(seenAt!=null)servedAfter.add(s)}else cache.seed(s,'5m',[...restRead(c,t),restRow(c,t+M5)],clock.t);
  }
  clock.t=t+M5+45000;await st.verifyNow('5m',t);
  if(seenAt==null&&cache.verify.priceMismatched>0)seenAt=k;
 }
 assert.ok(seenAt!=null&&seenAt<=3,'found by the sampled re-reads within a few closes');
 assert.equal(servedAfter.has('C0USDT'),false,'never served after that');
 assert.equal(servedAfter.size,7,'the other coins are served');assert.equal(cache.degraded(),false,'one bad coin: the others keep the cache');
 assert.ok(cache.verify.priceMismatched>=12-seenAt-1);assert.equal(cache.isQuarantined('C0USDT','5m'),true);
 const q=cache.quarantineStatus();assert.equal(q.active,1);assert.equal(q.list[0].symbol,'C0USDT');assert.equal(q.starts,1,'kept out, not restarted');
 // Five more coins (being served) show different prices at one close: a stream-wide fault is possible -> REST for all.
 const t=T_BASE+12*M5;clock.t=t+M5+2500;
 syms.forEach((s,c)=>cache.ingest(s,'5m',c<=5?withOpen(restRow(c,t)):restRow(c,t)));
 clock.t=t+M5+3100;
 for(const c of [1,2,3,4,5])cache.seed(syms[c],'5m',[...restRead(c,t),restRow(c,t+M5)],clock.t);
 assert.equal(cache.degraded(),true);assert.equal(cache.degradedUntil,clock.t+15*MIN);
 assert.equal(cache.closed('C6USDT','5m',60,clock.t),null);assert.equal(cache.misses.DEGRADED,1);
 // minMismatchSymbols: 3 differences from 2 coins do not degrade the whole cache, a third coin does (quarantine off here
 // so that every check of the same coin enters the window).
 const c2={t:T_BASE},k2=bingxCache(c2,{symbolQuarantineMs:0}),diff=s=>({symbol:s,interval:'5m',openTime:T_BASE,equal:false,fields:['open'],priceEqual:false,volumeOk:true});
 k2.noteCheck(diff('C0USDT'));k2.noteCheck(diff('C0USDT'));k2.noteCheck(diff('C1USDT'));
 assert.equal(k2.verify.mismatched,3);assert.equal(k2.degraded(),false);
 k2.noteCheck(diff('C2USDT'));assert.equal(k2.degraded(),true);
});

test('release: a quarantine ends after 30 min AND 3 matching checks in a row; a repeat doubles it; the whole-cache degrade ends after 15 min with trust', ()=>{
 const clock={t:T_BASE},cache=bingxCache(clock),key={symbol:'XUSDT',interval:'5m',openTime:T_BASE};
 trust(cache,T_BASE);
 const bad={...key,equal:false,fields:['open'],priceEqual:false,volumeOk:true},ok={...key,equal:true};
 cache.noteCheck(bad);const t0=clock.t;assert.equal(cache.isQuarantined('XUSDT','5m'),true);
 // Three clean checks early: the time is not up.
 for(let i=0;i<3;i++){clock.t+=5*MIN;cache.noteCheck(ok)}
 clock.t=t0+29*MIN;assert.equal(cache.isQuarantined('XUSDT','5m'),true,'29 min');
 // A difference resets the clean run and extends the time.
 cache.noteCheck(bad);clock.t=t0+29*MIN+30*MIN+1;assert.equal(cache.isQuarantined('XUSDT','5m'),true,'time up, but no clean run since');
 cache.noteCheck(ok);cache.noteCheck(ok);assert.equal(cache.isQuarantined('XUSDT','5m'),true,'2 of 3');
 cache.noteCheck(ok);assert.equal(cache.isQuarantined('XUSDT','5m'),false,'released');
 assert.equal(cache.quarantineStatus().releases,1);assert.equal(cache.wasQuarantined('XUSDT','5m'),true);
 // A repeat within 24 h: 60 min (strike 2); after 24 h clean: back to 30 min.
 cache.noteCheck(bad);const t1=clock.t;for(let i=0;i<3;i++)cache.noteCheck(ok);
 clock.t=t1+59*MIN;assert.equal(cache.isQuarantined('XUSDT','5m'),true);clock.t=t1+60*MIN;assert.equal(cache.isQuarantined('XUSDT','5m'),false);
 clock.t+=25*3600000;cache.noteCheck(bad);const t2=clock.t;for(let i=0;i<3;i++)cache.noteCheck(ok);
 clock.t=t2+30*MIN;assert.equal(cache.isQuarantined('XUSDT','5m'),false,'strikes reset after 24 h clean');
 // Whole cache: 15 min, then served again only once 3 comparisons in a row matched.
 const c2={t:T_BASE},k=bingxCache(c2);k.seed('AUSDT','5m',[...restRead(0,T_BASE-M5),restRow(0,T_BASE)],T_BASE+1000);
 for(const s of ['P1USDT','P2USDT','P3USDT'])k.noteCheck({symbol:s,interval:'5m',openTime:T_BASE,equal:false,fields:['close'],priceEqual:false,volumeOk:true});
 assert.equal(k.degraded(),true);const until=k.degradedUntil;assert.equal(until,c2.t+15*MIN);
 c2.t=until;
 // Rows current for the bucket of `until`.
 const lastOpen=Math.floor(c2.t/M5)*M5-M5;k.seed('AUSDT','5m',[...restRead(0,lastOpen),restRow(0,lastOpen+M5)],c2.t);
 assert.equal(k.closed('AUSDT','5m',60,c2.t),null);assert.equal(k.misses.UNVERIFIED,1,'not degraded any more, not yet trusted');
 trust(k,lastOpen);assert.ok(k.closed('AUSDT','5m',60,c2.t),'served again');
});

// The production lock, reproduced: a scan reads REST for every coin the cache does not serve and each REST read compares the
// stream candle (KlineCache.seed); 3 sampled re-reads follow each close. Five coins differ in price at every close (read
// first: they move most), and a few volume-only differences of 1 % and 10 % come from other coins. Old rule: degraded
// for the whole run, nothing served. New rule: the five coins are quarantined, the rest is served.
async function simulate(policy,closes=24){
 const syms=Array.from({length:40},(_,i)=>`C${String(i).padStart(2,'0')}USDT`),clock={t:T_BASE};
 const cache=new KlineCache({now:()=>clock.t});
 const st=new BingXKlineStream({cache,WebSocketImpl:class{addEventListener(){}},now:()=>clock.t,setTimer:()=>0,clearTimer:()=>{},
  verify:async(s,iv,ot)=>[restRow(syms.indexOf(s),ot)],...policy});
 syms.forEach((s,c)=>cache.seed(s,'5m',[...restRead(c,T_BASE-M5),restRow(c,T_BASE)],T_BASE+1000));
 const per=[];
 for(let k=0;k<closes;k++){
  const t=T_BASE+k*M5;clock.t=t+M5+2500;
  syms.forEach((s,c)=>{const r=restRow(c,t);cache.ingest(s,'5m',c<5?withOpen(r):(k*7+c)%10===0?withVolume(r,.99):(k*13+c)%50===0?withVolume(r,.9):r)});
  clock.t=t+M5+3100;let hits=0;const served=[];
  for(const [c,s] of syms.entries()){const rows=cache.closed(s,'5m',60,clock.t);if(rows){hits++;served.push(s)}else cache.seed(s,'5m',[...restRead(c,t),restRow(c,t+M5)],clock.t)}
  clock.t=t+M5+45000;await st.verifyNow('5m',t);
  per.push({hits,served,degraded:cache.degraded(clock.t)});
 }
 return {per,cache,st};
}
test('reproduction: the old rule stays degraded on five price-differing coins; the new rule serves the rest and never those five', async()=>{
 const old=await simulate({volumeTolerance:0,symbolQuarantineMs:0,minMismatchSymbols:1,degradeMs:KLINE_STREAM_DEFAULTS.degradeMs});
 assert.ok(old.per.slice(1).every(p=>p.degraded),'old: degraded at every close');
 assert.equal(old.per.reduce((s,p)=>s+p.hits,0),0,'old: nothing served in 2 h');
 const neu=await simulate({});
 // The first scan compares those five first and the whole cache rests 15 min (5 coins at once could be a stream fault);
 // after that it is served, never those five.
 const after=neu.per.slice(4);
 assert.ok(after.every(p=>!p.degraded),JSON.stringify(neu.per.map(p=>[p.hits,p.degraded])));
 // A coin whose volume was 10 % off in a sampled re-read rests 30 min too, so a few of the 35 others may be on REST.
 assert.ok(after.every(p=>p.hits>=30),'at least 30 of the 35 other coins served per scan');
 assert.ok(after.reduce((x,p)=>x+p.hits,0)/after.length>=33);
 assert.ok(neu.per.every(p=>p.served.every(s=>Number(s.slice(1,3))>=5)),'the five price-differing coins never served');
 assert.equal(neu.cache.verify.priceMismatched>=5,true);assert.ok(neu.cache.verify.tolerated>0);
 const st=neu.st.status();assert.equal(st.degraded,false);assert.ok(st.quarantine.active>=5);assert.equal(st.policy.volumeTolerance,.05);
});

// ---- Right after the close: late pushes (graceMs) and revisions after the candle was stored ----
class FakeWS{
 static all=[];
 constructor(url){this.url=url;this.l={};this.sent=[];FakeWS.all.push(this)}
 addEventListener(k,f){(this.l[k]||=[]).push(f)}
 emit(k,e={}){for(const f of this.l[k]||[])f(e)}
 send(x){this.sent.push(x)}
 frame(buf){this.emit('message',{data:buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength)})}
 close(){}
}
const push=(sym,o)=>gzipSync(Buffer.from(JSON.stringify({code:0,dataType:`${sym}@kline_5m`,s:sym,data:[{o:o.open,h:o.high,l:o.low,c:o.close,v:o.volume,T:o.time}]})));
function clockTimers(start){
 const c={t:start,timers:[],seq:0};c.now=()=>c.t;
 c.set=(fn,ms)=>{const id=++c.seq;c.timers.push({id,at:c.t+Math.max(0,ms),fn});return id};c.clear=id=>{c.timers=c.timers.filter(x=>x.id!==id)};
 c.advance=async ms=>{const end=c.t+ms;for(;;){await new Promise(r=>setImmediate(r));c.timers.sort((a,b)=>a.at-b.at||a.id-b.id);const n=c.timers[0];if(!n||n.at>end)break;c.timers.shift();c.t=n.at;await n.fn()}c.t=end};
 return c;
}
test('right after the close: the last update within graceMs is in; a later volume-only revision replaces the row; a later price revision quarantines the coin', async()=>{
 FakeWS.all=[];const clock=clockTimers(T_BASE+1000),cache=new KlineCache({now:clock.now});
 const s=new BingXKlineStream({cache,WebSocketImpl:FakeWS,now:clock.now,setTimer:clock.set,clearTimer:clock.clear,idleMs:864e5});
 s.setSymbols(['AAAUSDT','BBBUSDT']);const ws=FakeWS.all[0];ws.emit('open');
 const o=restObj(0,T_BASE),partial={...o,close:o.open,volume:'1'},next=restObj(0,T_BASE+M5);
 ws.frame(push('AAA-USDT',partial));ws.frame(push('BBB-USDT',restObj(1,T_BASE)));
 // Rolled at close + 50 ms; the true last update of the old candle comes at close + 1.5 s (before the 2 s grace).
 await clock.advance(T_BASE+M5+50-clock.t);ws.frame(push('AAA-USDT',next));ws.frame(push('BBB-USDT',restObj(1,T_BASE+M5)));
 await clock.advance(1450);ws.frame(push('AAA-USDT',o));
 await clock.advance(D.graceMs+D.tickMs+200);
 assert.deepEqual(cache.lastClosed('AAAUSDT','5m'),restRow(0,T_BASE),'the last update is in');
 // After it was stored: the volume grows by 1 % (a late trade at the same price) -> the row is replaced, nothing degrades.
 const more={...o,volume:String(Number(o.volume)*1.01)};ws.frame(push('AAA-USDT',more));
 let st=s.status();
 assert.deepEqual([st.lateRevisions,st.lateVolumeRevisions,st.verify.mismatched],[1,1,0]);
 assert.equal(cache.lastClosed('AAAUSDT','5m')[5],Number(more.volume));assert.equal(cache.isQuarantined('AAAUSDT','5m'),false);
 // The revised stream row still waits for its REST comparison: the next REST read compares it (1 % -> tolerated).
 const checked=cache.verify.checked;cache.seed('AAAUSDT','5m',[...restRead(0,T_BASE),restRow(0,T_BASE+M5)],clock.t);
 assert.equal(cache.verify.checked,checked+1);assert.equal(cache.verify.tolerated,1);assert.deepEqual(cache.lastClosed('AAAUSDT','5m'),restRow(0,T_BASE));
 // A price revision: counted, the series dropped and the coin quarantined (REST only for it).
 ws.frame(push('AAA-USDT',{...more,close:String(Number(o.close)*1.002)}));
 st=s.status();
 assert.deepEqual([st.lateRevisions,st.lateVolumeRevisions,st.verify.mismatched,st.verify.priceMismatched],[2,1,1,1]);
 assert.equal(cache.lastClosed('AAAUSDT','5m'),null);assert.equal(cache.isQuarantined('AAAUSDT','5m'),true);
 assert.equal(st.verify.mismatchLog.at(-1).source,'LATE_PUSH');assert.equal(st.quarantine.list[0].symbol,'AAAUSDT');
 s.stop();
});

test('candidate re-check events: tolerated volume-only -> counted, series kept; prices differing -> mismatch, series dropped, coin quarantined; near-miss counted', ()=>{
 const clock={t:T_BASE+M5+3100},cache=new KlineCache({now:()=>clock.t});
 const s=new BingXKlineStream({cache,WebSocketImpl:class{addEventListener(){}},now:()=>clock.t});
 cache.seed('AAAUSDT','5m',[...restRead(0,T_BASE),restRow(0,T_BASE+M5)],clock.t);trust(cache,T_BASE);
 s.noteJudge({type:'CONFIRM',symbol:'AAAUSDT',interval:'5m',equal:false,fields:['volume','quoteVolume'],openTime:T_BASE,decisionChanged:false,priceEqual:true,volumeOk:true,volumeRel:.01});
 assert.ok(cache.lastClosed('AAAUSDT','5m'),'kept');assert.equal(cache.verify.mismatched,0);assert.equal(s.status().candidateConfirm.tolerated,1);
 s.noteJudge({type:'CONFIRM',symbol:'AAAUSDT',interval:'5m',equal:true,decisionChanged:true,nearMiss:true});
 assert.deepEqual([s.status().candidateConfirm.nearMiss,s.status().candidateConfirm.nearMissCandidates],[1,1]);
 s.noteJudge({type:'CONFIRM',symbol:'AAAUSDT',interval:'5m',equal:false,fields:['close','quoteVolume'],openTime:T_BASE,decisionChanged:false,priceEqual:false,volumeOk:true});
 assert.equal(cache.lastClosed('AAAUSDT','5m'),null);assert.equal(cache.verify.mismatched,1);assert.equal(cache.isQuarantined('AAAUSDT','5m'),true);
 assert.equal(cache.verify.mismatchLog.at(-1).source,'CONFIRM');
 // An old event without the split (priceEqual missing) is a difference, as before.
 s.noteJudge({type:'CONFIRM',symbol:'BBBUSDT',interval:'5m',equal:false,fields:['volume']});assert.equal(cache.verify.mismatched,2);
});

test('server wiring: the BingX volume tolerance reaches the scalp executors of the BingX cache route only', ()=>{
 const src=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(src,/cacheVolumeTolerance:route==='BINGX_WS_CANDIDATES_REST'\?bingxKlineCache\.volumeTolerance:0,/);
 // Testnet and real account both build their hooks from the same routing (#486: the testnet judges on BingX candles).
 assert.match(src,/\.\.\.scalpKlineHooks\(\{testnet:true\}\)/);assert.match(src,/\.\.\.scalpKlineHooks\(\)\}\);/);
});
