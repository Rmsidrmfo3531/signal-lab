// 1분 포지션 현황 정각 발송 (user 2026-12-11 21:33 KST "bingX 때처럼 1분마다 현재 포지션 현황 보내주고 딱 1분 정각마다
// 보내줘야해 늦지 말고"): the read starts before :00 and the send happens at :00; Gate.io gets its own summary.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {runOnTheMinute,scheduleOnTheMinute} from '../alert_timing.mjs';
import {AccountAlerts,formatPositionsSummary} from '../account_alerts.mjs';
import {createVenuePositionsReader} from '../venue_positions.mjs';

// A fake clock: sleep(ms) moves the clock and resolves at once; pending reads finish when their time comes.
function clock(start){
 let t=start;const timers=[];
 const now=()=>t;
 const advance=async to=>{
  while(true){timers.sort((a,b)=>a.at-b.at);const n=timers[0];if(!n||n.at>to)break;timers.shift();t=n.at;n.fn();await new Promise(r=>setImmediate(r))}
  t=Math.max(t,to);await new Promise(r=>setImmediate(r));
 };
 const sleep=ms=>new Promise(r=>{timers.push({at:t+Math.max(0,ms),fn:r})});
 const later=(ms,v)=>new Promise(r=>{timers.push({at:t+ms,fn:()=>r(v)})});
 return {now,sleep,later,advance,get t(){return t}};
}
const M=Date.UTC(2026,11,11,12,34,0); // 21:34:00 KST

async function drive(c,promise,until){let done=false,out;promise.then(v=>{done=true;out=v});
 while(!done&&c.t<until){await c.advance(c.t+250)}return out}

test('a read that finishes before :00 is sent exactly at :00 (FRESH)',async()=>{
 const c=clock(M-3000),sent=[];
 const r=runOnTheMinute({at:M,now:c.now,sleep:c.sleep,prepare:()=>c.later(1200,['A']),
  send:(v,o)=>{sent.push({v,at:o.at,source:o.source,t:c.t});return {sent:true}}});
 await drive(c,r,M+20000);
 assert.deepEqual(sent,[{v:['A'],at:M,source:'FRESH',t:M}]);
});

test('a slow read is not waited for at :00 when a list from the last 30 s exists (CACHED)',async()=>{
 const c=clock(M-3000),sent=[];
 const r=runOnTheMinute({at:M,now:c.now,sleep:c.sleep,prepare:()=>c.later(9000,['NEW']),cached:()=>({value:['OLD'],at:M-12000}),
  send:(v,o)=>{sent.push({v,source:o.source,t:c.t})}});
 await drive(c,r,M+20000);
 assert.deepEqual(sent,[{v:['OLD'],source:'CACHED',t:M}]);
});

test('with no recent list the slow read gets 5 s more (LATE), and nothing usable skips the slot',async()=>{
 let c=clock(M-3000);const sent=[];
 let r=runOnTheMinute({at:M,now:c.now,sleep:c.sleep,prepare:()=>c.later(5000,['NEW']),cached:()=>({value:['OLD'],at:M-45000}),
  send:(v,o)=>{sent.push({v,source:o.source,t:c.t})}});
 await drive(c,r,M+20000);
 assert.equal(sent.length,1);assert.deepEqual(sent[0].v,['NEW']);assert.equal(sent[0].source,'LATE');
 assert.ok(sent[0].t>=M+2000&&sent[0].t<=M+2250,'sent when the read finished, 2 s after :00');
 c=clock(M-3000);
 r=runOnTheMinute({at:M,now:c.now,sleep:c.sleep,prepare:()=>Promise.reject(Error('HTTP_500')),cached:()=>null,send:()=>{throw Error('no send')}});
 assert.deepEqual(await drive(c,r,M+20000),{sent:false,reason:'NO_SNAPSHOT'});
});

test('scheduleOnTheMinute starts the read 3 s before each minute',()=>{
 const armed=[];
 const h=scheduleOnTheMinute({prepare:()=>null,send:()=>{},periodMs:60000,leadMs:3000,now:()=>M+10000,
  setTimer:(f,ms)=>{armed.push(ms);return 1},clearTimer:()=>{}});
 assert.equal(h.nextAt(),M+57000);
 assert.deepEqual(armed,[47000]);
 h.stop();
});

test('Gate.io summary: its own minute slot and a Gate.io title, the BingX one unchanged',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'possum-'));
 const sent=[];let now=M+500;
 const a=new AccountAlerts({directory:dir,now:()=>now,sendText:async t=>{sent.push(t);return {ok:true}}});
 const positions=[{symbol:'BTCUSDT',direction:'SHORT',unrealized:-3.2,margin:100,entryPrice:43913,markPrice:43967,origin:'manual'}];
 assert.equal((await a.checkPositionSummary({positions,now})).sent,true);
 assert.equal((await a.checkPositionSummary({positions,now,venue:'GATEIO',title:'Gate.io'})).sent,true);
 assert.equal((await a.checkPositionSummary({positions,now:M+30000,venue:'GATEIO',title:'Gate.io'})).reason,'COOLDOWN');
 assert.equal((await a.checkPositionSummary({positions,now:M+60000,venue:'GATEIO',title:'Gate.io'})).sent,true);
 assert.equal(sent.length,3);
 assert.match(sent[0],/^💼 <b>포지션 \(1개\)<\/b>/);
 assert.match(sent[1],/^💼 <b>Gate\.io 포지션 \(1개\)<\/b>/);
 assert.equal(a.store.lastPositionSummaryAt,M+500);
 assert.match(formatPositionsSummary([],{title:'Gate.io'}),/^Gate\.io 보유 중인 포지션이 없습니다/);
});

test('venue reader cacheOnly returns the last list without a read or a wait',async()=>{
 let reads=0,t=1000;
 const reader=createVenuePositionsReader({now:()=>t,read:async()=>{reads++;return [{symbol:'BTC-USDT',positionSide:'LONG',positionAmt:'0.01',avgPrice:'50000',markPrice:'50100',unrealizedProfit:'1',initialMargin:'50'}]}});
 const empty=await reader.snapshot([],[],{cacheOnly:true});
 assert.equal(reads,0);assert.equal(empty.venuePositions,null);
 await reader.snapshot();assert.equal(reads,1);
 t+=60000;
 const v=await reader.snapshot([],[],{cacheOnly:true});
 assert.equal(reads,1);assert.equal(v.venuePositions.length,1);assert.equal(v.venuePositionsAt,1000);
});

test('stacked layout: one fact per line, no exchange name, nothing split mid-value', async()=>{
 const {formatPositionsSummary:f}=await import('../account_alerts.mjs');
 const p={symbol:'WLFI-USDT',direction:'SHORT',unrealized:-4.9,roePct:-12.8,mark:0.00681,avg:0.0067238,origin:'scalp',
  scalpMeta:{score:80,grade:'A',reason:'5m 급등 +3.9% 되돌림 28%(꼬리) · 4H 하락'},scalpLadder:{step:2,of:4,plannedAdds:[{price:0.00702},{price:0.00724}]}};
 const t=f([p],{dailyPnlUSD:2.26,layout:'stacked'});
 const lines=t.split('\n');
 assert.equal(lines[0],'💼 <b>포지션 1개</b>');
 assert.ok(lines.includes('미실현 <b>−$4.90</b>'));
 assert.ok(lines.includes('오늘 실현 <b>+$2.26</b>'));
 assert.ok(lines.includes('오늘 합계 <b>−$2.64</b>'));
 assert.ok(lines.includes('현재가 $0.00681'));
 assert.ok(lines.includes('진입가 $0.0067238'));
 assert.ok(lines.includes('🎯 단타 <b>80점(A급)</b>'));
 assert.doesNotMatch(t,/5m 급등|4H 하락/);
 assert.ok(lines.includes('└ $0.00702 → $0.00724'));
 assert.ok(!/Gate|│|^ /m.test(t));
 assert.equal(f([],{dailyPnlUSD:2.26,layout:'stacked'}),'💼 <b>포지션 없음</b>\n오늘 실현 <b>+$2.26</b>');
});

test('Gate per-minute job sends the stacked layout without an exchange name', ()=>{
 const src=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(src,/venue:'GATEIO',layout:'stacked',weakDayUSD:figures\.day\}\)/);
});

test('Gate holdings use the earliest actual deadline for the live ladder and runner at send time',async()=>{
 const {ScalpExecutor,scalpExecConfig}=await import('../scalp_executor.mjs');
 const {tagOrigins}=await import('../venue_positions.mjs');
 const {gateSummaryFigures}=await import('../gate_position_actions.mjs');
 const ex=new ScalpExecutor({config:scalpExecConfig({})});
 const start=Date.UTC(2026,11,19),min=60000;
 const row={venueSymbol:'H-USDT',direction:'SHORT',symbol:'HUSDT',size:20,mark:1,avg:1};
 const ladder={units:[4,2,4,6],filled:3,maxHoldMin:360,entryRules:{ladderFullStepMaxHoldMin:180},tpPrice:0.98};
 const pos={...row,status:'OPEN',openedAt:start,ladder};
 const message=(minutes,positions=[pos])=>{
  const rows=tagOrigins([row],[],positions,p=>ex.positionHoldUntil(p));
  return formatPositionsSummary(gateSummaryFigures(rows),{layout:'stacked',now:start+minutes*min});
 };
 assert.match(message(85),/남은 유지 시간 <b>4시간 35분/);
 assert.match(message(85),/💰 익절가 \$0.98/);
 assert.doesNotMatch(message(85,[]),/남은 유지 시간/);
 ladder.filled=4;ladder.fills=[{at:start+90*min}];
 assert.match(message(100),/남은 유지 시간 <b>2시간 50분/);
 ladder.runner={at:start+100*min,maxHoldMin:120};
 assert.match(message(101),/남은 유지 시간 <b>1시간 59분/);
 ladder.runner.at=start+210*min;
 assert.match(message(240),/남은 유지 시간 <b>30분/);
 ladder.fills[0].at=start+250*min;ladder.runner.at=start+300*min;
 assert.match(message(359.5),/1분 미만/);
 assert.match(message(360),/기한 도달/);
});

test('initial ladder alert includes the full setup once and adds do not repeat it',async()=>{
 const {scalpEventText}=await import('../scalp_telegram.mjs');
 const ev={type:'OPENED',management:'TRADER_LADDER',symbol:'HUSDT',direction:'SHORT',score:83,grade:'A',leverage:10,ladder:{step:1,of:4,units:[4,2,4,6]},entryReason:'5m 급등 +3.7% 되돌림 31%(꼬리) · 4H 하락 · CVD 강한반전',orderflowSummary:'CVD 강한반전'};
 const msg=scalpEventText(ev);
 assert.ok(msg.includes(ev.entryReason));
 assert.equal(msg.split(ev.orderflowSummary).length,2);
 assert.doesNotMatch(scalpEventText({...ev,type:"LADDER_ADD",qty:1,step:2,of:4}),/되돌림 31%|CVD 강한반전/);
});

test('Gate scheduled summary attaches ledger data on both fresh and cached reads at send time',async()=>{
 const {runInNewContext}=await import('node:vm');
 const {tagOrigins}=await import('../venue_positions.mjs');
 const {tagGateOrigins,gateSummaryFigures}=await import('../gate_position_actions.mjs');
 const {summaryMarks}=await import('../gate_ticker_stream.mjs');
 const {ScalpExecutor,scalpExecConfig}=await import('../scalp_executor.mjs');
 const scalpGateExec=new ScalpExecutor({config:scalpExecConfig({})});
 const at=Date.UTC(2026,11,19,12),min=60000;
 const rows=['UNI','FRAX','BTC'].map((coin,i)=>({symbol:coin+'USDT',venueSymbol:coin+'-USDT',direction:i?'LONG':'SHORT',avg:1,mark:1,size:10,margin:1,unrealized:0}));
 scalpGateExec.store.open=rows.slice(0,2).map((row,i)=>({...row,status:'OPEN',openedAt:at-90*min,
  scalpScore:{score:i?73:83,grade:i?'B':'A'},evidence:{movePct:3.2,retracedPct:18},trend4h:'up',
  ladder:{units:[4,2,4,6],filled:1,state:'WATCH',spacingPct:3,lastFill:1,maxHoldMin:360,tpPrice:i?1.03:.97}}));
 const raw=tagGateOrigins(rows,scalpGateExec.heldSymbols()),sent=[];
 const accountAlerts=new AccountAlerts({sendSummaryText:async t=>sent.push(t)});
 accountAlerts.store.positionSummaryAlerts=true;
 accountAlerts.store.positionSummaryMinDeltaUSD=0;
 // Run the server's actual prepare/cache/send callbacks without starting any trading or network services.
 const src=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 const start=src.indexOf('let gateSummaryBusy='),end=src.indexOf('\n };',src.indexOf('const gateSummaryJob=',start));
 assert.ok(start>0&&end>start);
 const job=runInNewContext(src.slice(start,end+4)+'\ngateSummaryJob',{
  gateLive:{readPositions:async()=>raw,lastPositions:()=>({rows:raw,at})},gateSummaryFigures,tagOrigins,summaryMarks,scalpGateExec,
  gateDailyPnl:null,gateTickerStream:null,gateSummaryLast:null,accountAlerts,checkGateAllClosed:async()=>{},console});
 const fresh=await job.prepare(),cached=job.cached().value;
 await job.send(fresh,{at,source:'FRESH'});
 const ladder=scalpGateExec.store.open[1].ladder;
 ladder.filled=4;ladder.fills=[{at}];ladder.fullStepMaxHoldMin=180;
 await job.send(cached,{at:at+min,source:'CACHED'});
 assert.equal(sent.length,2);
 for(const text of sent){
  assert.match(text,/83점\(A급\)/);assert.match(text,/73점\(B급\)/);
  assert.match(text,/다음 추매/);assert.match(text,/익절가/);
  assert.equal(text.split('남은 유지 시간').length-1,2);
  assert.doesNotMatch(text,/되돌림 18%|4H 상승/);
 }
 assert.match(sent[0],/4시간 30분/);
 assert.match(sent[1],/4\/4단계 · 추매 완료[\s\S]*2시간 59분/);
 assert.ok(raw.every(p=>!p.scalpLadder));
});
