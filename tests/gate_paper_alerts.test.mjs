import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {GatePaperAccount} from '../gate_paper.mjs';
import {paperAlertEvents,paperAlertText,paperAlertTexts,paperSummaryText,PAPER_ALERT_LABEL} from '../gate_paper_alerts.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';

const BAR=300000,H=3600000;
const pos=(o={})=>({key:'SOLUSDT|LONG|1000',symbol:'SOLUSDT',direction:'LONG',at:1000,filled:1,stepsPlanned:4,realizedOpenUSD:-0.1,firstEntryPrice:100,averageEntryPrice:100,
 openMarginUSD:50,leverage:10,score:80,grade:'A',tpPrice:101,nextAddPrice:98,linePrice:95,...o});
const closed=(o={})=>({symbol:'SOLUSDT',direction:'LONG',at:1000,exitAt:1000+2*H,reason:'TP',pnlUSD:3.21,pnlKRW:4500,steps:'2/4',holdMin:120,...o});

test('first run records and sends nothing; then a new position, an add, a partial take and a close each once', () => {
 let {events,seen}=paperAlertEvents(null,{positions:[pos()],recent:[closed({at:1})]});
 assert.deepEqual(events, [], 'no backlog on the first run');
 ({events,seen}=paperAlertEvents(seen,{positions:[pos()],recent:[closed({at:1})]}));
 assert.deepEqual(events, [], 'nothing changed');
 ({events,seen}=paperAlertEvents(seen,{positions:[pos({filled:2,averageEntryPrice:99}),pos({key:'ETHUSDT|SHORT|2000',symbol:'ETHUSDT',direction:'SHORT',at:2000})],recent:[closed({at:1})]}));
 assert.deepEqual(events.map(e=>[e.type,e.key]), [['ADD','SOLUSDT|LONG|1000'],['OPEN','ETHUSDT|SHORT|2000']]);
 ({events,seen}=paperAlertEvents(seen,{positions:[pos({filled:2,realizedOpenUSD:-0.3}),pos({key:'ETHUSDT|SHORT|2000',symbol:'ETHUSDT',direction:'SHORT',at:2000})],recent:[closed({at:1})]}));
 assert.deepEqual(events, [], 'fees or funding alone are no take');
 ({events,seen}=paperAlertEvents(seen,{positions:[pos({filled:2,realizedOpenUSD:2.4,runner:{bePrice:99.2}}),pos({key:'ETHUSDT|SHORT|2000',symbol:'ETHUSDT',direction:'SHORT',at:2000})],recent:[closed({at:1})]}));
 assert.deepEqual(events.map(e=>[e.type,e.amountUSD]), [['PARTIAL',2.4]]);
 ({events,seen}=paperAlertEvents(seen,{positions:[pos({key:'ETHUSDT|SHORT|2000',symbol:'ETHUSDT',direction:'SHORT',at:2000})],recent:[closed(),closed({at:1})]}));
 assert.deepEqual(events.map(e=>[e.type,e.key,e.alerted]), [['CLOSE','SOLUSDT|LONG|1000',true]]);
 ({events}=paperAlertEvents(seen,{positions:[pos({key:'ETHUSDT|SHORT|2000',symbol:'ETHUSDT',direction:'SHORT',at:2000})],recent:[closed(),closed({at:1})]}));
 assert.deepEqual(events, [], 'a close is sent once');
});

test('a trade opened and closed between two runs still gets its close; a position the replay dropped gets one correction (2026-12-15, was quiet)', () => {
 let {seen}=paperAlertEvents(null,{positions:[pos()],recent:[]});
 const p=pos(),k=`${p.symbol}|${p.direction}|${p.at}`;
 const r=paperAlertEvents(seen,{positions:[],recent:[closed({symbol:'XRPUSDT',at:5000})]});
 assert.deepEqual(r.events.map(e=>[e.type,e.key]), [['CLOSE','XRPUSDT|LONG|5000'],['VOID',k]]);
 assert.equal(paperAlertEvents(r.seen,{positions:[],recent:[closed({symbol:'XRPUSDT',at:5000})]}).events.length,0,'once');
});

test('texts say 가상 first and 실제 주문 없음 last, never a summary; long bursts are capped', () => {
 const totals={pnlUSD:12.5,pnlKRW:17000,equityKRW:10017000};
 for(const ev of [{type:'OPEN',position:pos()},{type:'ADD',position:pos({filled:2})},{type:'PARTIAL',position:pos({runner:{bePrice:99.2}}),amountUSD:1.2},{type:'CLOSE',trade:closed()}]){
  const t=paperAlertText(ev,totals);
  assert.ok(t.split('\n')[0].includes(PAPER_ALERT_LABEL), t);
  assert.equal(t.split('\n').at(-1), '실제 주문 없음 (가상 매매)');
 }
 const c=paperAlertText({type:'CLOSE',trade:closed()},totals);
 assert.match(c, /✅ 🧪 \[가상 Gate\] SOLUSDT 롱 청산 \+\$3\.21 \(\+₩4,500\)/);
 assert.match(c, /익절 · 보유 2시간 0분 · 2\/4단계/);
 assert.match(c, /누적 가상 손익 \+\$12\.50 \(\+₩17,000\) · 잔고 ₩10,017,000/);
 assert.match(paperAlertText({type:'OPEN',position:pos({direction:'SHORT'})}), /🟢 🧪 \[가상 Gate\] SOLUSDT 숏 진입 10배/);
 assert.match(paperAlertText({type:'ADD',position:pos({filled:3,averageEntryPrice:97.5})}), /추매 3\/4단계\n평단 97\.5/);
 const many=paperAlertTexts(Array.from({length:15},()=>({type:'OPEN',position:pos()})),null,{max:12});
 assert.equal(many.length, 13); assert.match(many.at(-1), /3건 더 있음/);
});

test('the paper account sends its entry and close through notify, nothing on its first run or after a restart', async () => {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gpa-'));
 const config=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
 const start=Date.parse('2026-12-13T15:00:00Z'),sAt=start+H+30000,entryAt=Math.floor(sAt/BAR)*BAR;
 let now=start+60000;const priceAt=x=>x<=entryAt?100:99.5;
 const records=[{kind:'MOVE_REVERSAL',at:sAt,barAt:entryAt,entered:true,symbol:'SOLUSDT',score:{score:85},plan:{entry:100},direction:'LONG'}];
 const bars=(from,to)=>{const out=[];for(let x=from;x<to;x+=BAR){const p=priceAt(x),q=priceAt(x+BAR);out.push([x,p,Math.max(p,q)*1.001,Math.min(p,q)*0.999,q])}return out};
 const market={loadContracts:async()=>{},rawContracts:new Map([['SOLUSDT',{taker_fee_rate:'0.0005'}]]),klines:async(s,iv,n)=>{const end=Math.floor(now/BAR)*BAR;return bars(end-n*BAR,end+BAR)}};
 const sent=[];
 const mk=(o={summary:false})=>new GatePaperAccount({directory:dir,config:()=>config,records:()=>records,market,fetchFn:async()=>({ok:true,json:async()=>({rates:{KRW:1350}})}),
  now:()=>now,wait:async()=>{},notify:t=>{sent.push(t)},...o});
 const a=mk();await a.tick();
 assert.deepEqual(sent, []);
 now=entryAt+H;await a.tick();
 assert.equal(sent.length, 1); assert.match(sent[0], /🟢 🧪 \[가상 Gate\] SOLUSDT 롱 진입/);
 a.closePaper(`SOLUSDT|LONG|${entryAt}`,entryAt+H+60000);
 now=entryAt+H+2*BAR;await a.tick();
 assert.equal(sent.length, 2); assert.match(sent[1], /❌ 🧪 \[가상 Gate\] SOLUSDT 롱 청산 −\$[\d.]+ .*\n수동 전량 청산/);
 assert.match(sent[1], /누적 가상 손익/);
 await mk().tick();
 assert.equal(sent.length, 2, 'a restart sends nothing again');
});

test('the hourly summary looks like the real account\'s 💼 summary, marked 가상', async () => {
 assert.equal(paperSummaryText({positions:[]}), null);
 const now=Date.parse('2026-12-14T10:00:00Z');
 const t=paperSummaryText({positions:[pos({currentPrice:99,unrealizedUSD:-0.5,unrealizedPct:-1}),
  pos({key:'ETHUSDT|SHORT|1',symbol:'ETHUSDT',direction:'SHORT',filled:2,currentPrice:90,unrealizedUSD:1.25,unrealizedPct:2.5,realizedOpenUSD:0.75,runner:{bePrice:95}})],
  recent:[closed({exitAt:now-H,pnlUSD:2}),closed({exitAt:Date.parse('2026-12-13T10:00:00Z'),pnlUSD:9})],unrealizedUSD:0.75,pnlUSD:3,pnlKRW:4000,equityKRW:10004000},{now});
 const lines=t.split('\n');
 assert.equal(lines[0], '💼 <b>🧪 가상 Gate 포지션 2개</b>');
 assert.match(t, /미실현 <b>\+\$0\.75<\/b>/);
 assert.match(t, /오늘 실현 <b>\+\$2\.00<\/b>/, 'only today (KST) closes');
 assert.match(t, /🟢 <b>ETHUSDT 숏<\/b>  <b>\+\$1\.25<\/b> \(\+2\.5%\)/);
 assert.match(t, /부분 실현 \+\$0\.75/);
 assert.match(t, /🏃 러너 \(추매 끝\) · 본전스탑 \$95/);
 assert.match(t, /🔴 <b>SOLUSDT 롱<\/b>  <b>−\$0\.50<\/b> \(−1\.0%\)/);
 assert.match(t, /현재가 \$?99/);
 assert.match(t, /📍 1\/4단계 · 다음 추매\n└ \$98/);
 assert.match(t, /🎯 단타 <b>80점\(A급\)<\/b>/);
 assert.match(t, /잔고 ₩10,004,000 \(누적 \+\$3\.00\)/);
 assert.equal(lines.at(-1), '🧪 가상 매매 · 실제 주문 없음');
});

test('the paper account sends one summary an hour while it holds a position', async () => {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gps-'));
 const config=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
 const start=Date.parse('2026-12-13T15:00:00Z'),sAt=start+H+30000,entryAt=Math.floor(sAt/BAR)*BAR;
 let now=start+60000;const priceAt=x=>x<=entryAt?100:99.9;
 const records=[{kind:'MOVE_REVERSAL',at:sAt,barAt:entryAt,entered:true,symbol:'SOLUSDT',score:{score:85},plan:{entry:100},direction:'LONG'}];
 const bars=(from,to)=>{const out=[];for(let x=from;x<to;x+=BAR){const p=priceAt(x),q=priceAt(x+BAR);out.push([x,p,Math.max(p,q)*1.001,Math.min(p,q)*0.999,q])}return out};
 const market={loadContracts:async()=>{},rawContracts:new Map([['SOLUSDT',{taker_fee_rate:'0.0005'}]]),klines:async(s,iv,n)=>{const end=Math.floor(now/BAR)*BAR;return bars(end-n*BAR,end+BAR)}};
 const sent=[];
 const mk=()=>new GatePaperAccount({directory:dir,config:()=>config,records:()=>records,market,fetchFn:async()=>({ok:true,json:async()=>({rates:{KRW:1350}})}),
  now:()=>now,wait:async()=>{},notify:t=>{sent.push(t)},notifySummary:t=>{sent.push(t);viaSummary.push(t)}});
 const viaSummary=[];
 const a=mk();await a.tick();
 assert.deepEqual(sent, [], 'flat: no summary');
 now=entryAt+H;await a.tick();
 assert.equal(sent.filter(t=>t.startsWith('💼')).length, 1);
 now+=BAR;await a.tick();
 assert.equal(sent.filter(t=>t.startsWith('💼')).length, 1, 'once in the hour');
 await mk().tick();
 assert.equal(sent.filter(t=>t.startsWith('💼')).length, 1, 'a restart in the same hour sends none');
 now=Math.ceil(now/H)*H+60000;await a.tick();
 assert.equal(sent.filter(t=>t.startsWith('💼')).length, 2, 'the next hour');
 assert.deepEqual(viaSummary, sent.filter(t=>t.startsWith('💼')), 'summaries go where the real summary goes, entries do not');
});

test('minute mode (Sung 2026-12-16 "가상매매도 그냥 포지션 실계좌처럼 실시간으로"): no hourly summary; summaryText on the live mark', async () => {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gpm-'));
 const config=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
 const start=Date.parse('2026-12-13T15:00:00Z'),sAt=start+H+30000,entryAt=Math.floor(sAt/BAR)*BAR;
 let now=start+60000;const priceAt=x=>x<=entryAt?100:99.9;
 const records=[{kind:'MOVE_REVERSAL',at:sAt,barAt:entryAt,entered:true,symbol:'SOLUSDT',score:{score:85},plan:{entry:100},direction:'LONG'}];
 const bars=(from,to)=>{const out=[];for(let x=from;x<to;x+=BAR){const p=priceAt(x),q=priceAt(x+BAR);out.push([x,p,Math.max(p,q)*1.001,Math.min(p,q)*0.999,q])}return out};
 const market={loadContracts:async()=>{},rawContracts:new Map([['SOLUSDT',{taker_fee_rate:'0.0005'}]]),klines:async(s,iv,n)=>{const end=Math.floor(now/BAR)*BAR;return bars(end-n*BAR,end+BAR)}};
 const sent=[];let live=null;
 const a=new GatePaperAccount({directory:dir,config:()=>config,records:()=>records,market,fetchFn:async()=>({ok:true,json:async()=>({rates:{KRW:1350}})}),
  now:()=>now,wait:async()=>{},notify:t=>{sent.push(t)},summaryOnMinute:true,marks:()=>live?new Map([['SOLUSDT',live]]):new Map()});
 await a.tick();
 assert.equal(a.summaryText({now}), null, 'flat: none');
 now=entryAt+H;await a.tick();
 assert.equal(sent.filter(t=>t.startsWith('💼')).length, 0, 'no hourly summary in minute mode');
 const t1=a.summaryText({now});
 assert.match(t1, /^💼 <b>🧪 가상 Gate 포지션 1개<\/b>/);
 assert.match(t1, /🧪 가상 매매 · 실제 주문 없음$/);
 const p=a.state.result.positions[0];
 live={mark:Number(p.currentPrice)*1.01,at:now+1000};
 const moved=Number(p.unrealizedUSD)+(live.mark-Number(p.currentPrice))*Number(p.quantity);
 const t2=a.summaryText({now:now+2000});
 const sign=moved>=0?'\\+':'−';
 assert.match(t2, new RegExp(`미실현 <b>${sign}\\$${Math.abs(moved).toFixed(2).replace('.','\\.')}</b>`), 'unrealized moved to the live mark');
 live={mark:Number(p.currentPrice)*1.01,at:now-120000};
 assert.equal(a.summaryText({now}), t1, 'a stale mark is not used');
});

test('stacked summary always shows runner status: 러너 전, 러너 전환 대기 (TP crossed), and 러너 + trail stop', () => {
 const now=Date.parse('2026-12-18T00:00:00Z');
 const t=paperSummaryText({positions:[
  pos({symbol:'AAAUSDT',direction:'LONG',currentPrice:100.3,tpPrice:101,unrealizedUSD:1.5,unrealizedPct:3}),
  pos({key:'BBBUSDT|LONG|2',symbol:'BBBUSDT',direction:'LONG',currentPrice:101.2,tpPrice:101,unrealizedUSD:6,unrealizedPct:12}),
  pos({key:'CCCUSDT|SHORT|3',symbol:'CCCUSDT',direction:'SHORT',filled:2,currentPrice:90,unrealizedUSD:10,unrealizedPct:20,realizedOpenUSD:2.5,runner:{bePrice:95,peakPrice:90,trailPct:0.3}}),
  pos({key:'DDDUSDT|LONG|4',symbol:'DDDUSDT',direction:'LONG',filled:1,currentPrice:105,unrealizedUSD:12,unrealizedPct:24,realizedOpenUSD:3,runner:{bePrice:100.2,peakPrice:105,trailPct:0.3}}),
 ],recent:[],unrealizedUSD:29.5,pnlUSD:30,equityKRW:10040000},{now});
 assert.match(t,/⏳ 러너 전 \(일반 보유\) · 익절가 \$101/);
 assert.match(t,/🏃 러너 전환 대기 · 익절가 \$101 도달/);
 assert.match(t,/🏃 러너 \(추매 끝\) · 본전스탑 \$95\n└ 트레일 스탑 \$90\.27 \(저점 \$90 · 0\.3%\)/);
 assert.match(t,/🏃 러너 \(추매 끝\) · 본전스탑 \$100\.2\n└ 트레일 스탑 \$104\.69 \(고점 \$105 · 0\.3%\)/);
});

