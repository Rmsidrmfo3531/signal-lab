import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {GateSlotPair,PAIR_FILE} from '../gate_slot_pair.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {pairHTML} from '../public/gate_slot_pair_ui.js';

const T=Date.parse('2026-12-19T04:00:00Z'),BAR=300000;
const config=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
const names=Array.from({length:12},(_,i)=>'COIN'+i+'USDT');
const sig=(i,direction='SHORT',barAt=T,movePct=6)=>({kind:'MOVE_REVERSAL',at:barAt+5000,barAt,
 entered:true,symbol:names[i],score:{score:82},plan:{entry:100},direction,trend4h:direction==='LONG'?'up':'down',btcTrend4h:direction==='LONG'?'up':'down',
 evidence:{movePct,moveAtr:4,retracedPct:22,climaxVolumeRatio:6,rsiPeak:direction==='LONG'?20:80,rejection:'WICK',interval:'5m'}});
const pack=(time,signals=[],price=100,extra={})=>({now:time,config,signals,capitalKRW:10000000,fx:1250,
 rates:new Map(names.map(s=>[s,.0005])),marks:new Map(names.map((s,i)=>[s,{at:time,mark:typeof price==='function'?price(i):price}])),addLog:{},...extra});
function make(directory){
 const pair=new GateSlotPair({directory});pair.tick(pack(T));return pair;
}
function temp(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'slot-pair-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;
}
test('paired paper: a single forward feed, V2 filters and separate count limits',()=>{
 const p=make(),events=names.map((_,i)=>sig(i));
 const before=structuredClone(events);
 p.tick(pack(T+10000,events));
 const s=p.status();
 assert.equal(s.capitalUSD,8000);assert.equal(s.signals,12);
 assert.equal(s.base.entries,3);assert.ok(s.unlimited.entries>3);
 assert.equal(s.base.rejected.MAX_OPEN_POSITIONS,9);
 assert.ok(s.unlimited.rejected.MARGIN_CAP>0);
 assert.equal(s.unlimited.only.entries,s.unlimited.entries-3);
 assert.equal(s.base.common.entries,s.unlimited.common.entries);
 for(const b of [s.base,s.unlimited]){
  assert.ok(b.marginUSD<=b.equityUSD*.6+.01);
  assert.ok(b.positions.every(x=>x.marginUSD<=s.capitalUSD*.2));
  assert.equal(b.byCount[1].entries,1);
 }
 assert.deepEqual(events,before);
 p.tick(pack(T+20000,events,100,{fx:1450,capitalKRW:42}));
 assert.equal(p.status().signals,12);assert.equal(p.status().fx,1250);
 assert.equal(p.status().capitalUSD,8000);
 const q=make();q.tick(pack(T+6000,[sig(0,'SHORT',T,4.9),sig(1,'SHORT',T,5),sig(2,'LONG',T,3.5),sig(3,'LONG',T-BAR)]));
 assert.deepEqual(q.status().base.positions.map(x=>x.symbol),names.slice(1,3));
});
test('Gate last millisecond and exact close timestamps identify the same candle',()=>{
 const p=make(), event=sig(0);
 p.tick(pack(T+5000,[{...event,barAt:T-1}]));
 assert.equal(p.status().signals,1);
 p.tick(pack(T+10000,[event]));
 assert.equal(p.status().signals,1);
});
test('both sides wait for a fresh price and contract fee, then take the same mark only once',()=>{
 const p=make(),a=[sig(1)],b=[sig(0)];
 p.tick(pack(T+20000,a,100,{marks:new Map([[names[1],{at:T,mark:100}]])}));
 assert.equal(p.status().waiting,1);assert.equal(p.status().signals,0);
 p.tick(pack(T+25000,a,101,{rates:new Map()}));
 assert.equal(p.status().waiting,1);
 p.tick(pack(T+30000,a,102));const s=p.status();
 assert.equal(s.base.positions[0].averageEntryPrice,102);
 assert.deepEqual(s.base.positions,s.unlimited.positions);
 p.tick(pack(T+35000,b,100,{marks:new Map([[names[0],{at:T+35000,mark:100}]])}));
 assert.equal(p.status().base.rejected.STALE_POSITION,1);
 assert.equal(p.status().base.positions.length,1);
 const q=make();q.tick(pack(T+25000,a,100,{marks:new Map()}));q.tick(pack(T+BAR+1,a));
 assert.equal(q.status().expired,1);assert.equal(q.status().signals,0);
});
test('a stale price in an extra position cannot freeze the control book',()=>{
 const p=make(),first=names.slice(0,4).map((_,i)=>sig(i));
 p.tick(pack(T+5000,first));
 p.tick(pack(T+10000,[],i=>i===3?100:98));
 p.tick(pack(T+15000,[],i=>i===3?100:99));
 const frame=pack(T+30000,[sig(4)]);
 frame.marks.delete(names[3]);p.tick(frame);
 const s=p.status();
 assert.deepEqual(s.stale,[names[3]]);
 assert.equal(s.unlimited.rejected.STALE_POSITION,1);
 assert.equal(s.base.only.entries,1);
});
test('averaging reduces only base slots; stage three keeps the same-side guard on both',()=>{
 const p=make();
 p.tick(pack(T+5000,[sig(0),sig(1)]));
 p.tick(pack(T+10000,[],i=>i===0?104.5:100));
 assert.equal(p.status().base.positions[0].filled,2);
 p.tick(pack(T+15000,[sig(2)],i=>i===0?104.5:100));
 assert.equal(p.status().base.entries,2);assert.equal(p.status().unlimited.entries,3);
 const q=make();q.tick(pack(T+5000,[sig(0)]));
 for(const [i,px] of [104.5,109].entries())q.tick(pack(T+10000+i*5000,[],px));
 // A strong 5m adverse candle defers the third fill until the next interval.
 assert.equal(q.status().base.positions[0].filled,2);
 q.tick(pack(T+BAR,[],109));
 assert.equal(q.status().base.positions[0].filled,3);
 q.tick(pack(T+BAR+5000,[sig(2,'SHORT',T+BAR)],109));
 assert.equal(q.status().unlimited.rejected.DEEP_SAME_SIDE_BLOCKED,1);
 assert.equal(q.status().base.rejected.DEEP_SAME_SIDE_BLOCKED,1);
});
test('entry fees, add and exit slippage are charged once, open valuation is not a sale',()=>{
 const p=make();p.tick(pack(T+5000,[sig(0)]));
 const a=p.state.books.base.open[0],notional=a.snap.qty*100;
 assert.ok(Math.abs(a.slip-notional*.0006)<1e-6);
 assert.ok(Math.abs(a.snap.feeUSD-notional*.0005)<1e-6);
 const prior=p.status().base;p.tick(pack(T+10000));assert.equal(prior.netUSD,p.status().base.netUSD);
 p.tick(pack(T+15000,[],104.5));
 const b=p.state.books.base.open[0],tot=b.snap.qty*b.snap.avg;
 assert.ok(Math.abs(b.slip-(notional*.0006+(tot-notional)*.0003))<1e-7);
 p.tick(pack(T+20000,[],100));assert.ok(p.status().base.positions[0].runner);
 const held=p.state.books.base.open[0];
 p.tick(pack(T+25000,[],102));
 const close=p.status().base;
 assert.equal(close.trades,1);
 assert.ok(Math.abs(close.slipUSD-held.slip-held.snap.runner.qty*102*.0003)<.01);
 assert.ok(Math.abs(close.realizedUSD-close.recent[0].net)<.01);
 assert.equal(close.netUSD,close.realizedUSD);
});
test('ten percent day stop, simultaneous stops, KST reset and compounding after losses',()=>{
 const p=make();p.tick(pack(T+5000,[sig(0),sig(1)]));
 p.tick(pack(T+10000,[],132));const s=p.status();
 assert.equal(s.base.stops,2);assert.equal(s.base.clusters,1);
 assert.equal(s.base.today.stopped,true);
 p.tick(pack(T+15000,[sig(2)]));assert.equal(p.status().unlimited.rejected.DAILY_LOSS_LIMIT,1);
 const next=T+11*3600000;
 p.tick(pack(next+5000,[sig(3,'SHORT',next)]));
 const b=p.status().unlimited;assert.equal(b.today.stopped,false);
 assert.equal(b.entries,3);
 assert.ok(b.positions[0].marginUSD<.168*8000);
});
test('atomic pair file resumes both open ladders without mutating original account files',t=>{
 const dir=temp(t);
 const live=['gate-paper.json','gate-paper-ticks.json','scalp-gate.json'];
 for(const k of live)fs.writeFileSync(path.join(dir,k),'keep');
 const p=make(dir),events=names.slice(0,5).map((_,i)=>sig(i));
 p.tick(pack(T+5000,events));p.tick(pack(T+10000,events,104.5));
 const q=new GateSlotPair({directory:dir});
 for(const app of [p,q])app.tick(pack(T+20000,events,98));
 assert.deepEqual(p.status(),q.status());
 for(const k of live)assert.equal(fs.readFileSync(path.join(dir,k),'utf8'),'keep');
 const previous=p.status();fs.mkdirSync(path.join(dir,PAIR_FILE+'.tmp'));
 assert.throws(()=>p.tick(pack(T+30000)));assert.deepEqual(p.status(),previous);
 fs.writeFileSync(path.join(dir,PAIR_FILE),'bad');
 assert.throws(()=>new GateSlotPair({directory:dir}));
 assert.equal(fs.readFileSync(path.join(dir,PAIR_FILE),'utf8'),'bad');
});
test('a missed base trade and common size differences reconcile with the open and closed equity gap',()=>{
 const p=make(),first=names.slice(0,4).map((_,i)=>sig(i));
 p.tick(pack(T+5000,first));
 p.tick(pack(T+10000,[],i=>i===3?100:98));
 p.tick(pack(T+15000,[],i=>i===3?100:99));
 // The fourth, unlimited-only position reaches stage 3, blocking a subsequent short.
 p.tick(pack(T+20000,[],104.5));
 p.tick(pack(T+BAR,[],109));
 p.tick(pack(T+BAR+5000,[sig(4,'SHORT',T+BAR)],109));
 const s=p.status();
 assert.ok(s.unlimited.only.entries>0);
 assert.ok(s.base.only.entries>0);
 assert.ok(Math.abs(s.differenceUSD-(s.unlimited.only.netUSD-s.base.only.netUSD+s.commonDeltaUSD))<.03);
});
test('comparison screen stays read-only, escapes symbols and flags stale state',()=>{
 const p=make();p.tick(pack(T+5000,[sig(0)]));
 const s=p.status();s.base.positions[0].symbol='<test>';
 const html=pairHTML(s,T+90000);
 assert.match(html,/갱신이 지연/);assert.match(html,/&lt;test&gt;/);
 assert.match(html,/기준 3 \/ 2/);assert.match(html,/무제한/);
 assert.doesNotMatch(html,/<test>|전량 청산|<button/);
 const read=x=>fs.readFileSync(new URL('../'+x,import.meta.url),'utf8');
 assert.doesNotMatch(read('gate_slot_pair.mjs'),/placeOrder|cancelOrder|TradeClient|process\.env|\bfetch\b/);
 assert.doesNotMatch(read('public/gate_slot_pair_ui.js'),/POST|\/api\/real|\/api\/scalp|\/api\/gate\/paper/);
 assert.match(read('server.mjs'),/pathname==='\/api\/shadow\/gate\/slots'&&req.method==='GET'/);
});
