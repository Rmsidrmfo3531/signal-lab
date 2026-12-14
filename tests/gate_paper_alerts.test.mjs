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

test('a trade opened and closed between two runs still gets its close; a position the replay dropped goes quietly', () => {
 let {seen}=paperAlertEvents(null,{positions:[pos()],recent:[]});
 const {events}=paperAlertEvents(seen,{positions:[],recent:[closed({symbol:'XRPUSDT',at:5000})]});
 assert.deepEqual(events.map(e=>[e.type,e.key,e.alerted]), [['CLOSE','XRPUSDT|LONG|5000',false]]);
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

test('the hourly summary: held positions only, once per hour, none while flat', async () => {
 assert.equal(paperSummaryText({positions:[]}), null);
 const t=paperSummaryText({positions:[pos({currentPrice:99,unrealizedUSD:-0.5,unrealizedPct:-1}),pos({symbol:'ETHUSDT',direction:'SHORT',filled:2,runner:{bePrice:1}})],unrealizedUSD:-0.5,pnlUSD:3,pnlKRW:4000,equityKRW:10004000},{now:Date.parse('2026-12-14T10:00:00Z')});
 assert.match(t, /^📋 🧪 \[가상 Gate\] 보유 2개 · 19:00 기준/);
 assert.match(t, /• SOLUSDT 롱 1\/4단계 · 평단 100 → 99 · −\$0\.50 \(-1\.0%\)/);
 assert.match(t, /• ETHUSDT 숏 2\/4단계 · 트레일링/);
 assert.match(t, /누적 가상 손익 \+\$3\.00 \(\+₩4,000\) · 잔고 ₩10,004,000/);
 assert.equal(t.split('\n').at(-1), '실제 주문 없음 (가상 매매)');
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
  now:()=>now,wait:async()=>{},notify:t=>{sent.push(t)}});
 const a=mk();await a.tick();
 assert.deepEqual(sent, [], 'flat: no summary');
 now=entryAt+H;await a.tick();
 assert.equal(sent.filter(t=>t.startsWith('📋')).length, 1);
 now+=BAR;await a.tick();
 assert.equal(sent.filter(t=>t.startsWith('📋')).length, 1, 'once in the hour');
 await mk().tick();
 assert.equal(sent.filter(t=>t.startsWith('📋')).length, 1, 'a restart in the same hour sends none');
 now=Math.ceil(now/H)*H+60000;await a.tick();
 assert.equal(sent.filter(t=>t.startsWith('📋')).length, 2, 'the next hour');
});
