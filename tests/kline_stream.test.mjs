// 확정 봉 WebSocket 캐시·정각 정렬·텔레그램 우선순위·지연 기록 (user 2026-12-06 16:43 "전부 알림이 늦게 와").
// Offline: a fake WebSocket and fake REST reads; no exchange, Telegram or user file is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {KlineCache,BinanceKlineStream,klineRowFromStream,compareKlineRows,closedCandlesFirst,klineStreamEnabled,BINANCE_KLINE_STREAM_URL,KLINE_STREAM_LIMITS} from '../kline_stream.mjs';
import {nextAlignedAt,scheduleAligned,TelegramPriorityQueue,TELEGRAM_PRIORITY,BarLatencyLog,alignedScheduleEnabled,telegramPriorityEnabled} from '../alert_timing.mjs';
import {analyze} from '../engine.mjs';
import {allowedFile} from '../updater.mjs';

const M5=300000,H1=3600000;
// REST-form rows ending with the candle that closed last before `now`, plus the in-progress one (as /fapi/v1/klines).
function restRows(intervalMs,now,count,{price=i=>100+Math.sin(i/3)*2+i*.01}={}){
 const last=Math.floor(now/intervalMs)*intervalMs,rows=[];
 for(let i=count-1;i>=0;i--){const t=last-i*intervalMs,k=count-1-i,o=price(k),c=price(k+1);
  rows.push([t,o.toFixed(4),(Math.max(o,c)+.3).toFixed(4),(Math.min(o,c)-.3).toFixed(4),c.toFixed(4),(1000+k).toFixed(3),t+intervalMs-1,(100000+k).toFixed(4),50+k,(500+k).toFixed(3),(50000+k).toFixed(4),'0'])}
 return rows; // the last row is the in-progress candle
}
const streamEvent=(symbol,interval,row,x=true)=>({e:'kline',E:Number(row[6])+5,s:symbol,k:{t:row[0],T:row[6],s:symbol,i:interval,o:row[1],c:row[4],h:row[2],l:row[3],v:row[5],n:row[8],x,q:row[7],V:row[9],Q:row[10],B:row[11]}});
const combined=(symbol,interval,row,x=true)=>JSON.stringify({stream:`${symbol.toLowerCase()}@kline_${interval}`,data:streamEvent(symbol,interval,row,x)});

class FakeWS{
 static all=[];
 constructor(url){this.url=url;this.listeners={};this.closed=false;FakeWS.all.push(this)}
 addEventListener(type,fn){(this.listeners[type]||=[]).push(fn)}
 emit(type,ev={}){for(const fn of this.listeners[type]||[])fn(ev)}
 open(){this.emit('open')}
 message(data){this.emit('message',{data})}
 fail(message='Received network error or non-101 status code.'){this.emit('error',{message});this.emit('close',{code:1006,reason:message})}
 close(){if(this.closed)return;this.closed=true;this.emit('close',{code:1000})}
}
function clockTimers(start){
 const c={t:start,timers:[],seq:0};
 c.now=()=>c.t;
 c.set=(fn,ms)=>{const id=++c.seq;c.timers.push({id,at:c.t+Math.max(0,ms),fn});return id};
 c.clear=id=>{c.timers=c.timers.filter(x=>x.id!==id)};
 const flush=()=>new Promise(r=>setImmediate(r));
 c.advance=async ms=>{const end=c.t+ms;for(;;){await flush();c.timers.sort((a,b)=>a.at-b.at||a.id-b.id);const n=c.timers[0];if(!n||n.at>end)break;c.timers.shift();c.t=n.at;await n.fn()}c.t=end;await flush()};
 return c;
}

test('stream rows have the REST row form and are compared numerically',()=>{
 const now=Date.parse('2026-12-06T07:42:01Z'),[closedRow]=restRows(M5,now,2);
 const row=klineRowFromStream(streamEvent('BTCUSDT','5m',closedRow).k);
 assert.deepEqual(row,closedRow.map((v,i)=>i===0||i===6||i===8?Number(v):String(v)));
 assert.equal(compareKlineRows(row,closedRow).equal,true);
 assert.equal(compareKlineRows([...row.slice(0,4),'99.0000',...row.slice(5)],closedRow).fields[0],'close');
 // "0.0100" and "0.01" are the same value.
 assert.equal(compareKlineRows([1,'0.0100'],[1,'0.01']).fields.filter(f=>f==='open').length,0);
 assert.equal(BINANCE_KLINE_STREAM_URL,'wss://fstream.binance.com/market/stream');
 assert.equal(KLINE_STREAM_LIMITS.maxStreamsPerConnection,1024);
 assert.equal(klineStreamEnabled({}),true);assert.equal(klineStreamEnabled({KLINE_STREAM:'off'}),false);
 assert.equal(allowedFile('kline_stream.mjs'),true);assert.equal(allowedFile('alert_timing.mjs'),true);
});

test('only closed candles are stored; in-progress updates are skipped without parsing',()=>{
 const now=Date.parse('2026-12-06T07:45:00.800Z'),c=clockTimers(now);
 const cache=new KlineCache({now:c.now}),s=new BinanceKlineStream({cache,WebSocketImpl:FakeWS,now:c.now,setTimer:c.set,clearTimer:c.clear});
 const rows=restRows(M5,now,3),[,justClosed,open]=rows;
 assert.equal(s.handleMessage(combined('BTCUSDT','5m',open,false)),false);
 assert.equal(cache.lastClosed('BTCUSDT','5m'),null);
 assert.equal(s.handleMessage(combined('BTCUSDT','5m',justClosed)),true);
 assert.deepEqual(cache.lastClosed('BTCUSDT','5m'),klineRowFromStream(streamEvent('BTCUSDT','5m',justClosed).k));
 // A duplicate (two connections during a handover) is ignored; an event marked closed that has not ended is refused.
 assert.equal(s.handleMessage(combined('BTCUSDT','5m',justClosed)),false);
 assert.equal(s.ingestEvent(streamEvent('BTCUSDT','5m',[open[0]+M5,...open.slice(1,6),open[6]+M5,...open.slice(7)])),false);
 assert.equal(s.closedBars,1);
});

test('cache = REST: a hit returns exactly the closed candles a REST read holds; missing, stale or gapped falls back to REST',async()=>{
 const now=Date.parse('2026-12-06T07:00:01.500Z'),cache=new KlineCache({now:()=>now});
 const rest=restRows(H1,now,200);let restCalls=0;
 const read=()=>closedCandlesFirst({cache,symbol:'ETHUSDT',interval:'1h',limit:200,now,rest:async()=>{restCalls++;return rest}});
 // Empty: REST (unchanged rows, in-progress candle included), which seeds the cache.
 const first=await read();assert.equal(first.source,'REST');assert.deepEqual([...first],rest);assert.equal(restCalls,1);
 const second=await read();assert.equal(second.source,'WS');assert.equal(restCalls,1);
 assert.deepEqual([...second],rest.slice(0,-1),'the 199 closed candles of the 200-row REST read');
 // The scan-order probe reads the cache without counting as a served read.
 const hits=cache.status().hits;assert.ok(cache.recentRangePct('ETHUSDT','1h',10,now)>0);assert.equal(cache.status().hits,hits);
 assert.equal(cache.recentRangePct('XRPUSDT','1h',10,now),null);
 // The engine sees the same closed candles either way.
 const meta={now,btcH4Rows:null},h4=restRows(4*H1,now,301);
 assert.deepEqual(analyze('ETHUSDT',[...second],h4,[],null,meta),analyze('ETHUSDT',rest,h4,[],null,meta));
 // Next hour without the new closed candle: stale -> REST.
 const later=now+H1;
 assert.equal(cache.closed('ETHUSDT','1h',199,later),null);assert.equal(cache.status().misses.STALE,1);
 // A missing candle in the middle: gap -> REST.
 const gap=new KlineCache({now:()=>now});gap.seed('ETHUSDT','1h',[...rest.slice(0,100),...rest.slice(101)],now);
 assert.equal(gap.closed('ETHUSDT','1h',150,now),null);assert.equal(gap.status().misses.GAP,1);
 assert.equal(gap.closed('ETHUSDT','1h',90,now).length,90,'the contiguous tail is still served');
 // Not enough candles: short -> REST.
 assert.equal(cache.closed('ETHUSDT','1h',400,now),null);assert.equal(cache.status().misses.SHORT,1);
});

test('a closed stream candle extends REST history; REST overlap verifies it; repeated differences turn the cache off',()=>{
 const t0=Date.parse('2026-12-06T07:40:02Z'),cache=new KlineCache({now:()=>t0+M5});
 const rest=restRows(M5,t0,62),next=restRows(M5,t0+M5,62);
 cache.seed('SOLUSDT','5m',rest,t0);
 const closedNext=next.at(-2);
 const s=new BinanceKlineStream({cache,WebSocketImpl:FakeWS,now:()=>t0+M5});
 assert.equal(s.ingestEvent(streamEvent('SOLUSDT','5m',closedNext)),true);
 const hit=cache.closed('SOLUSDT','5m',60,t0+M5);
 assert.deepEqual(hit.at(-1),klineRowFromStream(streamEvent('SOLUSDT','5m',closedNext).k));
 // The REST read of the same candle matches: counted as a verified match.
 cache.seed('SOLUSDT','5m',next,t0+M5);
 assert.deepEqual(cache.status().verify,{...cache.status().verify,checked:1,matched:1,mismatched:0});
 // Differences on 3 of the last checks (> 20 %): REST only.
 for(let i=0;i<3;i++)cache.noteCheck({symbol:'SOLUSDT',interval:'5m',openTime:i,equal:false,fields:['close']});
 assert.equal(cache.degraded(),true);assert.equal(cache.closed('SOLUSDT','5m',60,t0+M5),null);assert.equal(cache.status().misses.DEGRADED,1);
});

test('the sampled REST re-read after a close compares the cached candle with REST',async()=>{
 const t0=Date.parse('2026-12-06T07:45:00.300Z'),c=clockTimers(t0);
 const cache=new KlineCache({now:c.now}),reads=[];
 const rows=restRows(M5,t0,3),closed=rows.at(-2);
 let answer=[closed];
 const s=new BinanceKlineStream({cache,WebSocketImpl:FakeWS,now:c.now,setTimer:c.set,clearTimer:c.clear,
  verify:async(symbol,interval,openTime)=>{reads.push({symbol,interval,openTime});return answer}});
 s.ingestEvent(streamEvent('ADAUSDT','5m',closed));s.ingestEvent(streamEvent('BNBUSDT','5m',closed));
 await c.advance(3000);
 assert.equal(reads.length,1,'one re-read per interval and close');
 assert.equal(reads[0].openTime,closed[0]);
 assert.equal(cache.status().verify.matched,1);
 // Next close: REST disagrees -> a mismatch with the field names.
 const next=restRows(M5,t0+M5,3).at(-2);answer=[[...next.slice(0,4),'1.2345',...next.slice(5)]];c.t=t0+M5;
 s.ingestEvent(streamEvent('ADAUSDT','5m',next));s.ingestEvent(streamEvent('BNBUSDT','5m',next));
 await c.advance(3000);
 assert.equal(cache.status().verify.mismatched,1);assert.deepEqual(cache.status().verify.lastMismatch.fields,['close']);
});

test('connections: combined stream URL, chunking, symbol changes rebuild make-before-break, reconnect with backoff',async()=>{
 FakeWS.all=[];const c=clockTimers(Date.parse('2026-12-06T07:00:00Z'));
 const s=new BinanceKlineStream({WebSocketImpl:FakeWS,intervals:['5m','1m'],streamsPerConnection:3,now:c.now,setTimer:c.set,clearTimer:c.clear});
 s.setSymbols(['BTCUSDT','ETHUSDT']);
 assert.equal(FakeWS.all.length,2,'4 streams at 3 per connection');
 assert.equal(FakeWS.all[0].url,'wss://fstream.binance.com/market/stream?streams=btcusdt@kline_5m/btcusdt@kline_1m/ethusdt@kline_5m');
 assert.equal(FakeWS.all[1].url,'wss://fstream.binance.com/market/stream?streams=ethusdt@kline_1m');
 for(const ws of FakeWS.all)ws.open();
 assert.equal(s.status().state,'OPEN');
 // Same set: nothing rebuilt.
 assert.equal(s.setSymbols(['ETHUSDT','BTCUSDT']),false);assert.equal(FakeWS.all.length,2);
 // Universe changed: new connections first, the old ones close once the new ones are open.
 s.setSymbols(['BTCUSDT','SOLUSDT']);
 const fresh=FakeWS.all.slice(2);assert.equal(fresh.length,2);assert.match(fresh.map(w=>w.url).join(' '),/solusdt@kline_5m/);
 assert.equal(FakeWS.all[0].closed,false,'old connection still serving');
 for(const ws of fresh)ws.open();
 assert.equal(FakeWS.all[0].closed,true);assert.equal(FakeWS.all[1].closed,true);
 // Drop: reconnect after 1 s, then 2 s.
 fresh[0].fail('reset');assert.equal(FakeWS.all.length,4);
 await c.advance(999);assert.equal(FakeWS.all.length,4);await c.advance(1);assert.equal(FakeWS.all.length,5);
 FakeWS.all[4].fail('reset');await c.advance(1999);assert.equal(FakeWS.all.length,5);await c.advance(1);assert.equal(FakeWS.all.length,6);
 FakeWS.all[5].open();assert.equal(s.status().reconnects,1);
 s.stop();
});

test('24 h: a replacement connection opens before the old one is closed; an idle connection is replaced',async()=>{
 FakeWS.all=[];const c=clockTimers(Date.parse('2026-12-06T07:00:00Z'));
 const s=new BinanceKlineStream({WebSocketImpl:FakeWS,intervals:['5m'],now:c.now,setTimer:c.set,clearTimer:c.clear});
 s.setSymbols(['BTCUSDT']);FakeWS.all[0].open();
 // Keep it talking so the idle watchdog stays quiet until the rotation.
 for(let h=0;h<23.5*60;h+=1){await c.advance(60000);FakeWS.all.at(-1).message('{"stream":"btcusdt@kline_5m","data":{"x":false}}')}
 assert.equal(FakeWS.all.length,2,'rotation at 23.5 h');assert.equal(s.status().rotations,1);
 assert.equal(FakeWS.all[0].closed,false);FakeWS.all[1].open();assert.equal(FakeWS.all[0].closed,true);
 // Silent for more than 2 minutes: replaced.
 await c.advance(150000);
 assert.equal(FakeWS.all.length,3);assert.match(s.status().lastError,/^IDLE_/);
 s.stop();
});

test('blocked (451/403) or unreachable: REST only, retried later',async()=>{
 FakeWS.all=[];const c=clockTimers(Date.parse('2026-12-06T07:00:00Z'));
 const s=new BinanceKlineStream({WebSocketImpl:FakeWS,intervals:['5m'],now:c.now,setTimer:c.set,clearTimer:c.clear,blockedRetryMs:600000});
 s.setSymbols(['BTCUSDT']);
 FakeWS.all[0].fail('Unexpected server response: 451');
 assert.equal(s.status().state,'BLOCKED');assert.equal(s.status().reason,'HTTP_451');
 await c.advance(599000);assert.equal(FakeWS.all.length,1,'no reconnect while blocked');
 await c.advance(1000);assert.equal(FakeWS.all.length,2,'retry after the block period');
 // From a REST read.
 FakeWS.all[1].open();assert.equal(s.noteHttpStatus(403),true);assert.equal(s.status().state,'BLOCKED');assert.equal(FakeWS.all[1].closed,true);
 // Five failed opens in a row: unreachable.
 FakeWS.all=[];const c2=clockTimers(0);
 const u=new BinanceKlineStream({WebSocketImpl:FakeWS,intervals:['5m'],now:c2.now,setTimer:c2.set,clearTimer:c2.clear});
 u.setSymbols(['BTCUSDT']);
 for(let i=0;i<5;i++){FakeWS.all.at(-1).fail();await c2.advance(70000)}
 assert.equal(u.status().state,'UNREACHABLE');
 s.stop();u.stop();
});

test('KLINE_STREAM=off: no socket, cache reads always go to REST (rows unchanged)',async()=>{
 FakeWS.all=[];const now=Date.parse('2026-12-06T07:00:01Z');
 const cache=new KlineCache({now:()=>now}),s=new BinanceKlineStream({cache,enabled:false,WebSocketImpl:FakeWS,now:()=>now});
 s.setSymbols(['BTCUSDT']);assert.equal(FakeWS.all.length,0);assert.equal(s.status().state,'OFF');
 const rest=restRows(H1,now,200);
 assert.equal(s.ingestEvent(streamEvent('BTCUSDT','1h',rest.at(-2))),false);
 for(let i=0;i<2;i++){const r=await closedCandlesFirst({cache,symbol:'BTCUSDT',interval:'1h',limit:200,now,rest:async()=>rest});assert.equal(r.source,'REST');assert.deepEqual([...r],rest)}
});

// ---- schedule, Telegram lanes, latency ----
test('aligned schedule: minute grid + offset, no drift; off = plain interval',async()=>{
 assert.equal(nextAlignedAt(Date.parse('2026-12-06T07:42:37Z'),60000,2000),Date.parse('2026-12-06T07:43:02Z'));
 assert.equal(nextAlignedAt(Date.parse('2026-12-06T07:43:01.999Z'),60000,2000),Date.parse('2026-12-06T07:43:02Z'));
 assert.equal(nextAlignedAt(Date.parse('2026-12-06T07:43:02Z'),60000,2000),Date.parse('2026-12-06T07:44:02Z'));
 assert.equal(nextAlignedAt(Date.parse('2026-12-06T07:41:00Z'),300000,3150),Date.parse('2026-12-06T07:45:03.150Z'));
 const c=clockTimers(Date.parse('2026-12-06T07:42:37.123Z')),runs=[];
 const job=scheduleAligned(()=>{runs.push(c.t);c.t+=700},{periodMs:60000,offsetMs:2000,now:c.now,setTimer:c.set,clearTimer:c.clear});
 await c.advance(3*60000);
 assert.deepEqual(runs.map(t=>new Date(t).toISOString()),['2026-12-06T07:43:02.000Z','2026-12-06T07:44:02.000Z','2026-12-06T07:45:02.000Z']);
 job.stop();await c.advance(120000);assert.equal(runs.length,3);
 let interval=null;const plain=scheduleAligned(()=>{},{periodMs:60000,enabled:false,setRepeat:(f,ms)=>{interval=ms;return 1},clearRepeat:()=>{}});
 assert.equal(interval,60000);assert.equal(plain.aligned,false);
 assert.equal(alignedScheduleEnabled({}),true);assert.equal(alignedScheduleEnabled({ALIGNED_SCHEDULE:'off'}),false);
 assert.equal(telegramPriorityEnabled({TELEGRAM_PRIORITY:'off'}),false);
});

test('Telegram lane: 1.05 s spacing kept, trade fills overtake queued information messages, results passed back',async()=>{
 const c=clockTimers(1_000_000),sent=[];
 const q=new TelegramPriorityQueue({gapMs:1050,now:c.now,sleep:ms=>new Promise(r=>c.set(r,ms))});
 const send=name=>()=>{sent.push([name,c.t]);return {ok:true,name}};
 const p=[q.enqueue(send('info1'),{key:'1|chat'}),q.enqueue(send('info2'),{key:'1|chat'}),q.enqueue(send('info3'),{key:'1|chat'}),
  q.enqueue(send('fill'),{key:'1|chat',priority:TELEGRAM_PRIORITY.TRADE}),q.enqueue(send('other-chat'),{key:'1|other'})];
 await Promise.resolve();await c.advance(10000);
 const results=await Promise.all(p);
 assert.deepEqual(results.map(r=>r.name),['info1','info2','info3','fill','other-chat']);
 const lane=sent.filter(([n])=>n!=='other-chat');
 assert.deepEqual(lane.map(([n])=>n),['info1','fill','info2','info3'],'the fill goes right after the message already being sent');
 for(let i=1;i<lane.length;i++)assert.ok(lane[i][1]-lane[i-1][1]>=1050);
 assert.equal(sent.find(([n])=>n==='other-chat')[1],1_000_000,'another chat is not held back');
 // A failed send rejects only its own promise.
 const e=q.enqueue(()=>{throw Error('HTTP_500')},{key:'x'});await assert.rejects(e,/HTTP_500/);
});

test('latency log: candle close -> alert, median and max by path; older rechecks are not counted',()=>{
 const log=new BarLatencyLog({keep:5});
 const close=Date.parse('2026-12-06T07:45:00Z');
 log.record({kind:'SCALP_ENTRY',symbol:'A',barCloseAt:close,sentAt:close+4200,path:'WS'});
 log.record({kind:'SCALP_SIGNAL',symbol:'B',barCloseAt:close,sentAt:close+6000,path:'WS'});
 log.record({kind:'SIGNAL',symbol:'C',barCloseAt:close,sentAt:close+31000,path:'REST'});
 assert.equal(log.record({kind:'SCALP_SIGNAL',barCloseAt:close-3600000,sentAt:close+1000}),null);
 const s=log.summary();
 assert.equal(s.count,3);assert.equal(s.medianSec,6);assert.equal(s.maxSec,31);
 assert.deepEqual(s.byPath.WS,{n:2,medianSec:5.1,maxSec:6});assert.deepEqual(s.byPath.REST,{n:1,medianSec:31,maxSec:31});
 assert.equal(s.recent[0].symbol,'C');
});

test('server wiring: cache-first readers, live 1H/4H closes into the cache, aligned jobs, trade-first lanes, report fields',()=>{
 const server=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(server,/const bars=venueOnly\?\(interval,limit\)=>venueKlines\(symbol,interval,limit\):\(interval,limit\)=>closedKlines\(symbol,interval,limit\)/);
 assert.match(server,/if\(!k\.x\)return;[\s\S]{0,200}if\(KLINE_STREAM_ON\)klineStream\.ingestEvent\(msg\)/);
 assert.match(server,/rows=await closedCandlesFirst\(\{cache:KLINE_STREAM_ON\?klineCache:null,symbol,interval,limit:60/);
 assert.match(server,/closedCandles:KLINE_STREAM_ON&&src==='BINANCE_WS'/);
 assert.match(server,/scheduleAligned\(\(\)=>runScan\(\),\{periodMs:CONFIG\.scanMs,offsetMs:2000/);
 assert.match(server,/scheduleAligned\(\(\)=>checkDaily\(\),\{periodMs:60000/);
 assert.match(server,/scheduleAligned\(\(\)=>domTick\(\),\{periodMs:60000/);
 assert.match(server,/scheduleAligned\(\(\)=>scalpExec\.scanDue\(\)/);
 assert.match(server,/sendRealTradeRequest\(\{chat_id,\.\.\.message,_priority:TELEGRAM_PRIORITY\.TRADE\}\)/);
 assert.match(server,/report\.alertLatency=\{bar:barLatency\.summary\(\)/);
 assert.match(server,/if\(r\.status===451\|\|r\.status===403\)klineStream\.noteHttpStatus\(r\.status\)/);
 // LIVE scalp decision source stays BingX REST unless switched; TESTNET defaults to BINANCE_WS to eliminate REST scan lag.
 assert.match(server,/SCALP_KLINE_SOURCE=String\(process\.env\.SCALP_KLINE_SOURCE\|\|'BINGX_REST'\)/);
 assert.match(server,/SCALP_TESTNET_KLINE_SOURCE=String\(process\.env\.SCALP_TESTNET_KLINE_SOURCE\?\?process\.env\.SCALP_KLINE_SOURCE\?\?'BINANCE_WS'\)/);
 assert.match(server,/\.\.\.scalpKlineHooks\(\{testnet:true\}\)/);
});

// ---- 검수 반영 (review 2026-12-06) ----
test('review: a REST copy read before the close is not stored as a closed candle and the final stream candle is served',async()=>{
 // server.mjs binance() hands out a kline copy for 54 s (1h) / 170 s (4h) / 20 s (5m) and a pending read to later callers:
 // read at 07:59:30, used at 08:00:02, its last row (the 07:00 candle as of 07:59:30) looks closed by the clock.
 const close=Date.parse('2026-12-06T08:00:00Z'),now=close+2000;
 const stale=restRows(H1,close-30000,200);
 const final07=[...stale.at(-1)];final07[2]=(Number(final07[2])+5).toFixed(4);final07[4]=(Number(final07[4])+4).toFixed(4);final07[5]='9999.000';
 const cache=new KlineCache({now:()=>now});
 const first=await closedCandlesFirst({cache,symbol:'ETHUSDT',interval:'1h',limit:200,now,rest:async()=>stale});
 assert.equal(first.source,'REST');assert.deepEqual([...first],stale,'the REST rows themselves are returned unchanged');
 assert.equal(cache.closed('ETHUSDT','1h',199,now),null,'the partial 07:00 candle is not served from the cache');
 assert.equal(cache.lastClosed('ETHUSDT','1h')[0],stale.at(-2)[0]);
 const s=new BinanceKlineStream({cache,WebSocketImpl:FakeWS,now:()=>now});
 assert.equal(s.ingestEvent(streamEvent('ETHUSDT','1h',final07)),true,'the final stream candle is taken');
 const hit=cache.closed('ETHUSDT','1h',199,now);
 assert.equal(hit.length,199);assert.deepEqual(hit.at(-1),klineRowFromStream(streamEvent('ETHUSDT','1h',final07).k));
 // A fresh read after the close (in-progress 08:00 candle last) still seeds every closed candle.
 const fresh=new KlineCache({now:()=>now});fresh.seed('ETHUSDT','1h',restRows(H1,now,200),now);
 assert.equal(fresh.closed('ETHUSDT','1h',199,now).length,199);
});

test('review: a timer that fires before its wall-clock time (clock set back) does not run the same slot twice',async()=>{
 const c=clockTimers(Date.parse('2026-12-06T07:42:30Z')),runs=[];let setBack=true;
 const job=scheduleAligned(()=>{runs.push(c.t)},{periodMs:60000,offsetMs:2000,now:c.now,
  // The system clock goes back 1.5 s once while the first timer is armed: it fires when Date.now() reads 07:43:00.500.
  setTimer:(fn,ms)=>{const back=setBack?1500:0;setBack=false;return c.set(fn,Math.max(0,ms-back))},clearTimer:c.clear});
 await c.advance(60000);
 job.stop();
 // Before: 07:43:00.500 (early) and again 07:43:02 for the same slot. Now: the next run is the next minute's slot.
 assert.ok(runs.length>=1);
 for(let i=1;i<runs.length;i++)assert.ok(runs[i]-runs[i-1]>=50000,`the same slot ran twice: ${runs.map(t=>new Date(t).toISOString()).join(', ')}`);
 // A large step back (more than one period) keeps following the wall-clock grid instead of pausing.
 const d=clockTimers(Date.parse('2026-12-06T07:42:30Z')),runs2=[];let stepped=false;
 const job2=scheduleAligned(()=>{runs2.push(d.t);if(!stepped){stepped=true;d.t-=10*60000}},{periodMs:60000,offsetMs:2000,now:d.now,setTimer:d.set,clearTimer:d.clear});
 await d.advance(3*60000);job2.stop();
 assert.ok(runs2.length>=3,'still runs every minute after the clock went back 10 minutes');
});

test('review: checkDaily runs one at a time (the daily report waits in the Telegram lane longer than its 60 s period)',async()=>{
 const server=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 const start=server.indexOf(' let dailyBusy=false;'),end=server.indexOf(' cvdSrMonitor=new CvdSrAlertMonitor(');
 assert.ok(start>0&&end>start);
 let calls=0,release;
 const ctx={console,venuePositionsReader:null,realCopyPositions:()=>[],realScalpPositions:()=>[],copyTrader:{store:{closed:[]},funds:null},manualLedger:null,dailyPnl:null,
  accountAlerts:{checkDailyReport:()=>{calls++;return new Promise(r=>{release=r})}}};
 const vm=await import('node:vm');vm.runInNewContext(server.slice(start,end)+'\nthis.checkDaily=checkDaily;',ctx);
 const first=ctx.checkDaily();await new Promise(r=>setImmediate(r));
 await ctx.checkDaily();assert.equal(calls,1,'the next minute does not start a second report while the first is being sent');
 release({sent:true});await first;
 const again=ctx.checkDaily();await new Promise(r=>setImmediate(r));assert.equal(calls,2,'runs again once the first finished');release({sent:false});await again;
});

test('review: every trade-ledger notice uses the trade lane, so an entry notice is not overtaken by its own exit',async()=>{
 const server=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 const line=server.match(/const tradeAlertPriority=[^\n]*/)?.[0];assert.ok(line);
 const tradeAlertPriority=new Function('TELEGRAM_PRIORITY',line+';return tradeAlertPriority')(TELEGRAM_PRIORITY);
 // Signal strategy (live_telegram.mjs), copy and real-account scalp event types, including the safety notices.
 for(const type of ['PROTECTED','PROTECTION_RECOVERED','STOP_TO_BREAKEVEN','PARTIAL_EXIT','SETTLED','KILL_SWITCH','CUT_PENDING','CLOSED','OPENED','DAILY_LOSS_LIMIT','CANCEL_FAILED','ARMED'])
  assert.equal(tradeAlertPriority(type),TELEGRAM_PRIORITY.TRADE,type);
 const c=clockTimers(1_000_000),sent=[];
 const q=new TelegramPriorityQueue({gapMs:1050,now:c.now,sleep:ms=>new Promise(r=>c.set(r,ms))});
 const send=name=>()=>{sent.push(name);return {ok:true}};
 const p=[q.enqueue(send('info1'),{key:'1|chat'}),q.enqueue(send('info2'),{key:'1|chat'}),
  q.enqueue(send('PROTECTED'),{key:'1|chat',priority:tradeAlertPriority('PROTECTED')}),q.enqueue(send('SETTLED'),{key:'1|chat',priority:tradeAlertPriority('SETTLED')})];
 await Promise.resolve();await c.advance(10000);await Promise.all(p);
 assert.ok(sent.indexOf('PROTECTED')<sent.indexOf('SETTLED'),sent.join(','));
});

test('scalp scan priority is opt-in (SCALP_SCAN_PRIORITY=on), so the default scan order and entries are unchanged (review 2026-12-06 H1)',async()=>{
 const src=(await import('node:fs')).readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(src,/scanPriority:KLINE_STREAM_ON&&String\(process\.env\.SCALP_SCAN_PRIORITY\|\|'off'\)\.trim\(\)\.toLowerCase\(\)==='on'\?/);
});
