// "오늘 실현" right after a real-account close (user 2026-12-08 22:09 INITUSDT close, 22:11-22:13 summaries still +$92.79):
// a close seen in the position snapshots re-reads the income at once and while it settles, merged and rate limited.
import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createDailyPnl,createPositionCloseWatcher,CLOSE_REREAD_OFFSETS_MS} from '../daily_pnl.mjs';
import {AccountAlerts,formatPositionsSummary,DAILY_SETTLING_NOTE} from '../account_alerts.mjs';

const K=s=>Date.parse(s+'+09:00'),DAY='2026-12-08';
const flush=()=>new Promise(r=>setImmediate(r));

/** Manual clock + timers: advance(ms) runs every due timer in time order and lets the reads settle. */
function fakeClock(start){
 let t=start,seq=0;const timers=new Map();
 return {
  now:()=>t,
  setTimer:(fn,ms)=>{const id=++seq;timers.set(id,{fn,at:t+Math.max(0,ms)});return id},
  clearTimer:id=>{timers.delete(id)},
  pending:()=>timers.size,
  async advance(ms){
   const end=t+ms;
   for(;;){
    await flush();
    const next=[...timers.entries()].filter(([,x])=>x.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
    if(!next)break;
    timers.delete(next[0]);t=Math.max(t,next[1].at);next[1].fn();
   }
   t=end;await flush();
  },
 };
}

test('close watcher: a lane gone or smaller calls onClose once per newer snapshot; first, stale and failed reads do not',()=>{
 const calls=[];const w=createPositionCloseWatcher({onClose:at=>calls.push(at)});
 const row=(venueSymbol,direction,size)=>({venueSymbol,direction,size,origin:'scalp'});
 assert.equal(w.observe({venuePositions:[row('INIT-USDT','LONG',100),row('BTC-USDT','SHORT',0.1)],venuePositionsAt:1000}),false); // first: remembered only
 assert.equal(w.observe({venuePositions:[row('INIT-USDT','LONG',100)],venuePositionsAt:1000}),false); // same read time: ignored
 assert.equal(w.observe({venuePositions:null,venuePositionsAt:2000,venuePositionsError:'READ_FAILED'}),false);
 assert.equal(w.observe({venuePositions:[row('INIT-USDT','LONG',100),row('BTC-USDT','SHORT',0.1),row('ETH-USDT','LONG',1)],venuePositionsAt:3000}),false); // a new lane
 assert.equal(w.observe({venuePositions:[row('INIT-USDT','LONG',150),row('BTC-USDT','SHORT',0.1),row('ETH-USDT','LONG',1)],venuePositionsAt:4000}),false); // an add
 assert.deepEqual(calls,[]);
 assert.equal(w.observe({venuePositions:[row('BTC-USDT','SHORT',0.1),row('ETH-USDT','LONG',1)],venuePositionsAt:5000}),true); // INIT closed (scalp)
 assert.equal(w.observe({venuePositions:[row('BTC-USDT','SHORT',0.04),{...row('ETH-USDT','LONG',1),origin:'copy'}],venuePositionsAt:6000}),true); // partial close
 assert.equal(w.observe({venuePositions:[row('BTC-USDT','SHORT',0.04)],venuePositionsAt:5500}),false); // older than the last read
 assert.deepEqual(calls,[5000,6000]);
 const throwing=createPositionCloseWatcher({onClose:()=>{throw Error('boom')}});
 throwing.observe({venuePositions:[row('A-USDT','LONG',1)],venuePositionsAt:1});
 assert.equal(throwing.observe({venuePositions:[],venuePositionsAt:2}),true); // never throws
});

test('a close re-reads the income at once and at +15 s / +45 s / +2 min; the next minute summary shows the settled value',async()=>{
 const clock=fakeClock(K('2026-12-08T22:09:20'));
 let income=92.79;const reads=[];
 const daily=createDailyPnl({now:clock.now,setTimer:clock.setTimer,clearTimer:clock.clearTimer,
  read:async(since,end)=>{reads.push(end);return {byDay:{[DAY]:income}}}});
 await daily.refresh(); // the background read before the close
 assert.equal(reads.length,1);
 assert.equal(daily.status().byDay[DAY],92.79);
 assert.equal('settling' in daily.status(),false);

 const watch=createPositionCloseWatcher({onClose:at=>daily.afterClose(at)});
 const lanes=[{venueSymbol:'INIT-USDT',direction:'LONG',size:500,origin:'scalp'},{venueSymbol:'BTC-USDT',direction:'SHORT',size:0.1,origin:'copy'}];
 watch.observe({venuePositions:lanes,venuePositionsAt:clock.now()-3000});
 await clock.advance(10000); // 22:09:30: the scalp position is gone (min. gap from the last read passed)
 watch.observe({venuePositions:[lanes[1]],venuePositionsAt:clock.now()});
 await clock.advance(0);
 assert.equal(reads.length,2,'one read at once');
 // The venue has not booked the close yet: the cached value stays, marked as waiting.
 assert.equal(daily.status().byDay[DAY],92.79);
 assert.equal(daily.status().settling,true);

 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'signal-lab-dpnl-'));
 try{
  const sent=[];
  const alerts=new AccountAlerts({directory:dir,now:clock.now,sendText:async t=>{sent.push(t);return {ok:true}}});
  const positions=[{symbol:'BTCUSDT',venueSymbol:'BTC-USDT',direction:'SHORT',mark:90000,avg:90100,unrealized:10,roePct:1}];
  const s1=await alerts.checkPositionSummary({positions,dailyByDay:daily.status().byDay,dailySettling:daily.status().settling===true,now:K('2026-12-08T22:09:31')});
  assert.equal(s1.sent,true);
  assert.match(s1.text,/📅 오늘 실현 <b>\+\$92\.79<\/b> \(방금 청산분 정산 대기\)/);

  income=92.79-149; // the close is in the income history now
  await clock.advance(15000); // +15 s re-read
  assert.equal(reads.length,3);
  assert.equal(daily.status().byDay[DAY],-56.21);
  assert.equal('settling' in daily.status(),false,'the value moved: no longer waiting');

  const s2=await alerts.checkPositionSummary({positions,dailyByDay:daily.status().byDay,dailySettling:daily.status().settling===true,now:K('2026-12-08T22:10:01')});
  assert.equal(s2.sent,true);
  assert.match(s2.text,/📅 오늘 실현 <b>−\$56\.21<\/b> · 미실현 포함/);
  assert.equal(s2.text.includes(DAILY_SETTLING_NOTE),false);

  await clock.advance(30000); // +45 s
  await clock.advance(75000); // +2 min
  assert.equal(reads.length,5);
  assert.equal(clock.pending(),0,'no more re-reads after the burst');
  daily.stop();
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('close re-reads are merged: closes close together and a close during a read never multiply the income reads',async()=>{
 const clock=fakeClock(K('2026-12-08T21:00:00'));
 let release=null;const starts=[];
 const daily=createDailyPnl({now:clock.now,setTimer:clock.setTimer,clearTimer:clock.clearTimer,
  read:async()=>{starts.push(clock.now());if(starts.length===1)await new Promise(r=>{release=r});return {byDay:{[DAY]:10}}}});
 const t0=clock.now();
 daily.afterClose(t0); // read #1 starts at once (held open below)
 assert.equal(starts.length,1);
 await clock.advance(2000);
 const due=daily.afterClose(clock.now()); // while #1 is in flight: one follow-up, and the later re-reads merge
 assert.deepEqual(due,CLOSE_REREAD_OFFSETS_MS.filter(x=>x>0).map(x=>t0+x));
 for(let i=0;i<10;i++)daily.afterClose(clock.now()); // a burst of closes in the same second
 assert.equal(starts.length,1,'no second read while one is in flight');
 release();await clock.advance(0);
 // The follow-up waits for the minimum gap (5 s after #1 started), then the +15 s / +45 s / +2 min re-reads.
 await clock.advance(200000);
 assert.deepEqual(starts.map(t=>t-t0),[0,5000,15000,45000,120000]);
 for(let i=1;i<starts.length;i++)assert.ok(starts[i]-starts[i-1]>=5000);
 // A read the 5-minute timer started a moment ago also counts for the gap.
 await daily.refresh();const before=starts.length,at=clock.now();
 daily.afterClose(at);
 assert.equal(starts.length,before,'not within 5 s of the last read');
 await clock.advance(5000);
 assert.equal(starts.length,before+1);
 assert.equal(starts.at(-1)-at,5000);
 daily.stop();
 assert.equal(clock.pending(),0);
});

test('settling mark: expires on its own when the value never moves, and is never shown without a day value',async()=>{
 const clock=fakeClock(K('2026-12-08T22:00:00'));
 const daily=createDailyPnl({now:clock.now,setTimer:clock.setTimer,clearTimer:clock.clearTimer,read:async()=>({byDay:{[DAY]:5}})});
 await daily.refresh();
 await clock.advance(6000);
 daily.afterClose(clock.now());
 await clock.advance(0);
 assert.equal(daily.status().settling,true);
 await clock.advance(149000);
 assert.equal(daily.status().settling,true);
 await clock.advance(2000);
 assert.equal('settling' in daily.status(),false,'a flat close (or a late income row) never leaves the mark on');
 daily.stop();
 const positions=[{symbol:'BTCUSDT',direction:'LONG',mark:2,avg:1,unrealized:1}];
 assert.equal(formatPositionsSummary(positions,{dailyPnlUSD:null,dailySettling:true}).includes(DAILY_SETTLING_NOTE),false);
 assert.equal(formatPositionsSummary([],{dailyPnlUSD:3,dailySettling:true}),`보유 중인 포지션이 없습니다.\n📅 오늘 실현 PnL: <b>+$3.00</b>${DAILY_SETTLING_NOTE}`);
 assert.equal(formatPositionsSummary(positions,{dailyPnlUSD:3}).includes('정산 대기'),false);
});
