// 1분 포지션 요약이 정리된 포지션을 늦게까지 보여 주던 문제 (Sung 2026-12-23 12:15 KST "이거 진작에 매매 끝났는데 알림이 오고
// 확인이 너무 늦어 매매에 관한 알림은 빠르게 보내줘야지"): the 12:15:00 summary went out FRESH with a position list read at
// 12:14:07 (52 s old) while the ~5 s reader already saw fewer positions.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {scheduleOnTheMinute} from '../alert_timing.mjs';
import {AccountAlerts} from '../account_alerts.mjs';

const M=Date.UTC(2026,11,23,3,15,0); // 12:15:00 KST

test('a minute timer that fires late still serves its own minute, not the next one',async()=>{
 let t=M-60000+10000,armedFn=null;const sent=[];
 const h=scheduleOnTheMinute({periodMs:60000,leadMs:3000,now:()=>t,sleep:async()=>{},
  prepare:()=>({readAt:t}),send:(v,o)=>{sent.push({at:o.at,readAt:v.readAt,source:o.source})},
  setTimer:(f)=>{armedFn=f;return 1},clearTimer:()=>{}});
 assert.equal(h.nextAt(),M-3000);
 // The server is busy: the 12:14:57 timer only runs at 12:15:04.
 t=M+4000;armedFn();
 await new Promise(r=>setImmediate(r));
 assert.equal(sent.length,1);
 assert.equal(sent[0].at,M,'the 12:15:00 slot, sent now');
 assert.equal(h.nextAt(),M+57000,'the next read is armed for 12:15:57 as usual');
 h.stop();
});

test('an on-time minute timer is unchanged: read 3 s ahead, sent at :00',async()=>{
 let t=M-60000+10000,armedFn=null;const sent=[];
 const h=scheduleOnTheMinute({periodMs:60000,leadMs:3000,now:()=>t,sleep:ms=>new Promise(r=>setImmediate(()=>{t+=ms;r()})),
  prepare:()=>({readAt:t}),send:(v,o)=>{sent.push({at:o.at,t,source:o.source})},
  setTimer:(f)=>{armedFn=f;return 1},clearTimer:()=>{}});
 t=M-3000;armedFn();
 for(let i=0;i<5&&!sent.length;i++)await new Promise(r=>setImmediate(r));
 assert.deepEqual(sent,[{at:M,t:M,source:'FRESH'}]);
 h.stop();
});

test('the Gate summary sends the newest position read when the ~5 s reader saw a close after the slot read',async()=>{
 const {runInNewContext}=await import('node:vm');
 const {tagOrigins}=await import('../venue_positions.mjs');
 const {gateSummaryFigures}=await import('../gate_position_actions.mjs');
 const {summaryMarks}=await import('../gate_ticker_stream.mjs');
 const row=(coin,margin)=>({symbol:coin+'USDT',venueSymbol:coin+'-USDT',direction:'LONG',avg:1,mark:1,size:10,margin,unrealized:0,origin:'manual'});
 const old=[row('BTC',189),row('ETH',193),row('BSB',206)],newest=[row('BSB',206)];
 const sent=[],closedChecks=[];
 const accountAlerts=new AccountAlerts({sendSummaryText:async t=>sent.push(t)});
 accountAlerts.store.positionSummaryAlerts=true;accountAlerts.store.positionSummaryMinDeltaUSD=0;
 const src=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 const start=src.indexOf('let gateSummaryBusy='),end=src.indexOf('\n };',src.indexOf('const gateSummaryJob=',start));
 assert.ok(start>0&&end>start);
 const job=runInNewContext(src.slice(start,end+4)+'\ngateSummaryJob',{
  gateLive:{readPositions:async()=>old,lastPositions:()=>({rows:newest,at:M-2000})},gateSummaryFigures,tagOrigins,summaryMarks,
  scalpGateExec:null,gateDailyPnl:null,gateTickerStream:null,gateSummaryLast:null,accountAlerts,
  checkGateAllClosed:async(p,o)=>{closedChecks.push({n:p.length,readAt:o.readAt})},console});
 await job.send({rows:old,rest:new Map(),restAt:0,readAt:M-52000},{at:M,source:'FRESH'});
 assert.equal(sent.length,1);
 assert.match(sent[0],/포지션 1개/);
 assert.doesNotMatch(sent[0],/BTCUSDT|ETHUSDT/);
 assert.deepEqual(closedChecks,[{n:1,readAt:M-2000}]);
 // A slot read that is the newest is used as it is.
 const sent2=[];
 const a2=new AccountAlerts({sendSummaryText:async t=>sent2.push(t)});a2.store.positionSummaryAlerts=true;a2.store.positionSummaryMinDeltaUSD=0;
 const job2=runInNewContext(src.slice(start,end+4)+'\ngateSummaryJob',{
  gateLive:{readPositions:async()=>old,lastPositions:()=>({rows:newest,at:M-9000})},gateSummaryFigures,tagOrigins,summaryMarks,
  scalpGateExec:null,gateDailyPnl:null,gateTickerStream:null,gateSummaryLast:null,accountAlerts:a2,checkGateAllClosed:async()=>{},console});
 await job2.send({rows:old,rest:new Map(),restAt:0,readAt:M-2500},{at:M,source:'FRESH'});
 assert.match(sent2[0],/포지션 3개/);
});

test('Gate scalp trade events go to Telegram ahead of information messages; manual settling no longer blocks the position read',()=>{
 const src=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(src,/sendTradeTelegram\(`\[Gate\.io\] \$\{t\}`,TELEGRAM_PRIORITY\.TRADE\)/);
 assert.doesNotMatch(src,/await gateManualLedger\.settle\(\)/);
});
