import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ReversalPaper, REVERSAL_FILE, recentEvidence} from '../gate_reversal_paper.mjs';
import {ARMS, MODEL, marked, budget, advanceTrade, openTrade} from '../gate_reversal_engine.mjs';
import {candidate, signalKey, usableQuote} from '../gate_reversal_signals.mjs';
import {KlineCache} from '../kline_stream.mjs';
import {GateTickerStream} from '../gate_ticker_stream.mjs';

const T=Date.parse('2026-12-12T06:00:00Z'), S=1000, M=60*S, B=5*M, H=60*M;
function signal(symbol='ETHUSDT',stamp=T,patch={}) {
  return {at:stamp+2*S,barAt:stamp,symbol,direction:'LONG',kind:'MOVE_REVERSAL',reason:'PAPER_ONLY',
    trend4h:'range',score:{score:80},candle:{close:100},atr:.1,universe:{rank:20},...patch};
}
const quote=(at,last=100,mark=last)=>({at,lastAt:at,markAt:at,last,mark});
const tick=(p,now,signals=[])=>p.tick({now,fx:1500,signals});
function setup(records=[signal()],opts={}) {
  const p=new ReversalPaper(opts);
  tick(p,T-B);
  tick(p,T+4*S,records);
  return p;
}
function push(p,at,last,symbol='ETHUSDT',mark=last) {
  return p.onQuote(symbol,quote(at,last,mark),at);
}
const current = p=>p.status().books.current;
const close=(x,y,e=1e-7)=>assert.ok(Math.abs(x-y)<e,x+' vs '+y);
const record=(r=signal())=>candidate(r,signalKey(r,T+4*S,T-B),{now:T+4*S}).record;
const enter=(arm=ARMS.current,r=record(),px=100)=>openTrade(r,arm,1000,quote(T+10*S,px));
const move=(p,arm,dt,px,mark=px)=>advanceTrade(p,arm,quote(T+dt*S,px,mark));

test('five minute boundary, age, cooldown and score gate are prospective; no unknown trend enrichment',()=>{
  const valid=signal();
  const raw=[valid,valid,{...valid,barAt:T-1},signal('BADUSDT',T,{score:{score:74}}),
    signal('MISSUSDT',T,{trend4h:null}),signal('UPUSDT',T,{trend4h:'up'}),
    signal('NOCLOSEUSDT',T,{candle:{}}),signal('ATRUSDT',T,{atr:null}),
    signal('BAD XUSDT'),signal('PUSDT',T,{at:T-100}),signal('FUSDT',T,{at:T+10*S}),
    signal('ZUSDT',T,{kind:'ZONE_REVERSAL'}),signal('QUSDT',T,{trigger:'SWEEP_DIV'}),
    signal('BEFOREUSDT',T-2*B)];
  const copy=structuredClone(raw);
  const p=setup(raw);
  assert.deepEqual(raw,copy);
  tick(p,T+5*S,raw);
  assert.equal(p.status().observed,6);
  assert.equal(p.status().accepted,1);
  assert.equal(p.status().rejected.MISSING_TREND,1);
  assert.equal(p.status().rejected.MISSING_INPUT,2);
  assert.deepEqual(p.watched(),['ETHUSDT']);
  tick(p,T+70*S);
  assert.equal(p.status().expired,1);
  assert.equal(current(p).trades,0);
  tick(p,T+B+5*S,[signal('ETHUSDT',T+B)]);
  assert.equal(p.status().rejected.COOLDOWN,1);
  tick(p,T+H+5*S,[signal('ETHUSDT',T+H)]);
  assert.equal(p.status().accepted,2);
  tick(p,T+2*H+72*S,[signal('ETHUSDT',T+2*H)]);
  assert.equal(p.status().rejected.LATE,1);
});

test('a closed window is strictly backward, detached and has no cache side effects',()=>{
  const cache=new KlineCache({now:()=>T});
  const rows=Array.from({length:192},(_,i)=>{
    const t=T-(192-i)*B;
    return [t,99,102,98,100,800,t+B-1,80000];
  });
  cache.seed('ETHUSDT','5m',[...rows,[T,99,102,98,100,800,T+B-1,80000]],T);
  const take=(sym,n,at)=>cache.peekClosed(sym,'5m',n,at);
  const snap=take('ETHUSDT',192,T);
  assert.equal(snap.length,192);
  snap[0][1]=123456;
  assert.equal(take('ETHUSDT',192,T)[0][1],99);
  assert.equal(take('XYZUSDT',60,T),null);
  assert.equal(cache.hits,0);
  assert.deepEqual(cache.misses,{});
  const r=signal(), stamp=signalKey(r,T+4*S,T-B);
  const {record:a}=candidate(r,stamp,{now:T+4*S,closed:take});
  close(a.atr1h,4);
  close(a.five.vwap,100);
  assert.ok(Number.isFinite(a.five.adx));
  const {record:b}=candidate(r,stamp,{now:T+4*S,closed:()=>rows.slice(1).concat([[T,1,2,1,2,100,T+B-1,1000]])});
  assert.equal(b.atr1h,null);
  assert.equal(b.five,null);
  const {record:c}=candidate(r,stamp,{now:T+4*S,closed:()=>rows.filter((_,i)=>i!==155)});
  assert.equal(c.atr1h,null);
  assert.equal(c.five,null);
});

test('no effective quote before eligibility, no old or repeated ticker pretending to trade',()=>{
  const p=setup();
  assert.ok(!usableQuote(quote(T,0),null,T));
  assert.ok(!usableQuote(quote(T),null,T+5001));
  assert.ok(!usableQuote(quote(T),null,T-1));
  push(p,T+9*S,100);
  assert.equal(current(p).open.length,0);
  assert.equal(p.onQuote('ETHUSDT',{...quote(T+10*S),lastAt:T+9*S},T+10*S),false);
  assert.equal(p.onQuote('ETHUSDT',{...quote(T+10*S),markAt:T+8*S},T+10*S),false);
  assert.equal(p.onQuote('ETHUSDT',{...quote(T+10*S),lastAt:null},T+10*S),false);
  push(p,T+10*S,100);
  assert.equal(current(p).open.length,1);
  assert.equal(push(p,T+10*S,70),false);
  assert.equal(push(p,T+8*S,110),false);
  assert.equal(current(p).open[0].exitPending,null);
  close(current(p).open[0].avg,100.14);
  assert.equal(p.status().books.stepFlat.pending.length,1);
  assert.equal(p.status().quoteAt,T+10*S);
});

test('Gate ticker stream drives the observer without using the stale side of a partial push',()=>{
  const p=setup();
  let now=T+10*S;
  const socket=new GateTickerStream({enabled:false,now:()=>now,
    onTick:e=>p.onQuote(e.symbol,socket.marks.get(e.contract),now)});
  socket.setContracts(p.watched());
  const send=row=>socket.handleMessage(JSON.stringify({channel:'futures.tickers',event:'update',result:[{contract:'ETH_USDT',...row}]}));
  send({last:'100'});
  assert.equal(current(p).open.length,0);
  now+=100;
  send({last:'100',mark_price:'100'});
  assert.equal(current(p).open.length,1);
  now+=500;
  send({last:'70'});
  assert.equal(current(p).open[0].mark,100);
  assert.equal(current(p).open[0].at,T+10*S+100);
});

test('amounts use the first-stage share only, short and tail cuts multiply, all levels fit',()=>{
  const a=ARMS.current, r=record();
  close(budget(r,a,6000),960);
  close(budget({...r,score:99},a,6000),1200);
  close(budget({...r,rank:121,d:-1},a,6000),240);
  close(budget({...r,rank:120,d:-1},a,6000),480);
  const p=enter(),g=enter(ARMS.growFast);
  close(p.margin,250);
  close(g.margin,62.5);
  assert.equal(p.lev,10);
  assert.equal(p.fills[0].type,'ENTRY');
  assert.equal(p.deadline,p.entryAt+6*H);
  assert.equal(enter(ARMS.stepFlat).lev,5);
  assert.equal(enter(ARMS.current,{...r,atr1h:8}).spacing,3.375);
});

test('market adds take at least two seconds. A later adverse bar defers only the wait arm',()=>{
  for (const id of ['current','currentFast','grow','growFast']) {
    const arm=ARMS[id], p=enter(arm);
    move(p,arm,11,97);
    move(p,arm,12,96.9);
    assert.equal(p.n,1);
    move(p,arm,13,96.9);
    assert.equal(p.n,2);
    assert.equal(p.addAt,T+13*S);
    move(p,arm,14,93.9);
    move(p,arm,16,93.9);
    if (arm.adds==='wait') {
      assert.equal(p.n,2);
      assert.equal(p.delayed,1);
      move(p,arm,300,93.9);
      move(p,arm,302,93.9);
    }
    assert.equal(p.n,3);
    assert.equal(p.fills.length,3);
    assert.equal(p.fills[2].at,T+(arm.adds==='wait'?302:16)*S);
  }
});

test('an intervening mark stop preempts a scheduled add. Fees and funding are charged once',()=>{
  const arm=ARMS.growFast,p=enter(arm);
  move(p,arm,11,96);
  assert.ok(p.addDue);
  move(p,arm,12,92);
  assert.equal(p.addDue,null);
  assert.equal(p.out.reason,'STOP');
  move(p,arm,13,90);
  assert.equal(p.n,1);
  assert.equal(move(p,arm,14,88),'STOP');
  assert.equal(p.qty,0);
  const [open,exit]=p.fills;
  close(exit.px,88*.9975);
  close(p.fees,(open.px+exit.px)*open.qty*.00047);
  close(marked(p),(exit.px-open.px)*open.qty-p.fees);
  close(p.impact,(.14+88*.0025)*open.qty);
  assert.equal(p.funding,0);
});

test('resting levels need a trade through, can fill together and use the earlier full deadline',()=>{
  const arm=ARMS.growRest,p=enter(arm);
  move(p,arm,11,p.next);
  assert.equal(p.n,1);
  move(p,arm,12,90,91);
  assert.equal(p.n,4);
  close(p.margin,1000);
  assert.equal(p.fullAt,T+12*S);
  assert.ok(p.fills.slice(1).every(f=>f.maker));
  assert.equal(p.deadline,p.fullAt+3*H);
  close(p.stop,p.avg*.94);
  move(p,arm,15,85);
  assert.equal(move(p,arm,17,84),'FINAL');
  const late=enter(arm);
  move(late,arm,4*3600,90,91);
  assert.equal(late.deadline,late.entryAt+6*H);
  assert.equal(late.gaps,1);
  close(late.funding,late.fills[0].qty*90*.0001);
});

test('partial and runner resolve at actual market observations in both directions',()=>{
  for (const direction of ['LONG','SHORT']) {
    const d=direction==='LONG'?1:-1,arm=ARMS.growFast;
    const p=enter(arm,record(signal('ETHUSDT',T,{direction})));
    const quantity=p.qty;
    move(p,arm,11,p.tp);
    assert.equal(p.runnerAt,null);
    move(p,arm,12,100+2*d);
    close(p.qty,quantity*.8);
    assert.equal(p.next,null);
    move(p,arm,13,100+1.3*d);
    assert.equal(p.out.reason,'TRAIL');
    assert.equal(move(p,arm,15,100+1*d),'TRAIL');
    const [entry,partial,exit]=p.fills;
    close(p.fees,(entry.qty*entry.px+exit.qty*exit.px)*.00047+partial.qty*partial.px*.0002);
    close(marked(p),d*((partial.px-entry.px)*partial.qty+(exit.px-entry.px)*exit.qty)-p.fees);
    assert.equal(p.qty,0);
  }
});


test('a BTC range can only expand the registered recovery universe with a known symbol trend',()=>{
  const p=setup([signal('BTCUSDT',T,{trend4h:'down',btcTrend4h:'range'}),
    signal('UNKNOWNUSDT',T,{trend4h:null,btcTrend4h:'range'})],{allArms:true});
  assert.equal(p.status().core,0);
  assert.equal(p.status().accepted,1);
  assert.deepEqual(p.watched(),['BTCUSDT']);
  push(p,T+10*S,100,'BTCUSDT');
  const books=p.status().books;
  assert.deepEqual(Object.keys(books).filter(id=>books[id].admitted),['recover']);
  assert.equal(books.recover.pending[0].level,98);
  assert.equal(books.current.rejects.TREND,1);
  assert.equal(books.recoverFlat.rejects.TREND,1);
  push(p,T+15*S,97.9,'BTCUSDT');
  push(p,T+16*S,100,'BTCUSDT');
  const b=p.status().books.recover;
  assert.equal(b.trades,1);
  assert.equal(b.comparison.only,1);
  close(b.net,b.comparison.onlyNet);
  assert.deepEqual(p.watched(),[]);
});

test('a pullback limit is never assumed filled on a touch or after its own deadline',()=>{
  const p=setup();
  push(p,T+10*S,100);
  push(p,T+30*S,98);
  let b=p.status().books.recover;
  assert.equal(b.open.length,0);
  assert.equal(b.pending.length,1);
  push(p,T+30*M,97);
  b=p.status().books.recover;
  assert.equal(b.expired,1);
  assert.equal(b.trades,0);
  assert.equal(b.net,0);
  assert.equal(b.pending.length,0);
  const late=setup();
  push(late,T+10*S,97.98);
  const o=late.status().books.stepFlat.open[0];
  close(o.avg,98);
  close(o.fees,o.reserve/9*5*.00047);
});

test('same trade through yields distinct step and recovery targets and a maker-only payout',()=>{
  const p=setup();
  push(p,T+10*S,100);
  push(p,T+11*S,97.9);
  const {stepFlat:step,recover:rec}=p.status().books;
  const o=step.open[0], r=rec.open[0];
  close(o.avg,98);
  close(r.avg,98);
  assert.equal(o.lev,5);
  assert.ok(r.tp>o.tp);
  push(p,T+12*S,o.tp*1.00031);
  let b=p.status().books.stepFlat;
  assert.equal(b.trades,1);
  assert.equal(b.recent[0].n,1);
  assert.equal(p.status().books.recover.trades,0);
  const qty=o.reserve*5/9/98;
  close(b.net,qty*(o.tp-98)-qty*(o.tp+98)*.0002);
  close(b.netPlus10,b.net-qty*(98+o.tp)*.001);
  assert.equal(b.comparison.unmatched,1);
  push(p,T+13*S,102);
  push(p,T+14*S,101.3);
  push(p,T+16*S,101.2);
  b=p.status().books.stepFlat;
  assert.equal(b.comparison.common,1);
  close(b.comparison.sameDelta,b.net-current(p).net);
  assert.equal(p.status().unresolved,0);
  assert.equal(p.status().books.recover.trades,1);
  assert.equal(current(p).trades,1);
  assert.ok(current(p).drawdown<0);
});

test('gap past an add price cannot produce a favorable fictional fill or displace a stop',()=>{
  const a=ARMS.growFast,p=enter(a);
  move(p,a,11,97);
  move(p,a,13,94);
  assert.equal(p.n,1);
  assert.equal(p.skipped,1);
  move(p,a,16,96);
  move(p,a,18,91);
  assert.equal(p.n,1);
  assert.equal(p.out?.reason,'STOP');
  assert.equal(move(p,a,20,88),'STOP');
  const early=openTrade(record(),a,100,quote(T+10*S,100,90));
  assert.equal(early.out?.reason,'STOP');
});

test('three normal positions or two while adding, no retroactive freed slot',()=>{
  const p=setup(['AUSDT','BUSDT','CUSDT','DUSDT'].map(k=>signal(k)));
  for (const sym of p.watched()) push(p,T+10*S,100,sym);
  assert.equal(current(p).open.length,3);
  assert.equal(current(p).rejects.CAPACITY,1);
  assert.equal(p.status().books.recover.pending.length,3);
  const p2=setup(['AUSDT','BUSDT','CUSDT'].map(k=>signal(k)),{allArms:true});
  push(p2,T+10*S,100,'AUSDT');
  push(p2,T+10*S,100,'BUSDT');
  push(p2,T+12*S,97,'AUSDT');
  push(p2,T+14*S,96.9,'AUSDT');
  push(p2,T+14*S,100,'CUSDT');
  const {current:b,growRest,stepFlat}=p2.status().books;
  assert.equal(b.open.length,2);
  assert.equal(b.open[0].addAt,T+14*S);
  assert.equal(growRest.open.length,2);
  assert.equal(stepFlat.pending.length,2);
  assert.equal(b.rejects.CAPACITY,1);
  assert.ok([...b.open].reduce((sum,p)=>sum+p.reserve,0)<=6000*.6);
});

test('a hard daily loss guard survives profitable closes and resets at KST midnight; no unfilled profit',()=>{
  const p=setup([signal('CRASHUSDT')],{allArms:true});
  push(p,T+10*S,100,'CRASHUSDT');
  push(p,T+11*S,70,'CRASHUSDT');
  push(p,T+13*S,65,'CRASHUSDT');
  const b=p.status().books.growRest;
  assert.ok(b.worst < -600 && b.day.stopped);
  assert.equal(b.full,1);
  assert.equal(b.stops,1);
  assert.equal(b.finalStops,1);
  tick(p,T+B+4*S,[signal('ZUSDT',T+B)]);
  push(p,T+B+10*S,100,'ZUSDT');
  assert.equal(p.status().books.growRest.rejects.DAY_STOP,1);
  const next=T+9*H;
  tick(p,next+5*S,[signal('ZUSDT',next)]);
  push(p,next+10*S,100,'ZUSDT');
  assert.equal(p.status().books.growRest.open.length,1);
  assert.equal(p.status().books.growRest.day.stopped,false);
  assert.equal(p.status().books.growRest.stoppedDays,1);
});

test('loss cooldown, a stale holding and two losses prevent new risk only in the relevant book',()=>{
  const p=setup();
  const fill=t=>push(p,t+10*S,100);
  const stop=t=>{push(p,t+11*S,92);push(p,t+13*S,91)};
  fill(T);stop(T);
  assert.equal(current(p).losses,1);
  const scan=t=>{tick(p,t+4*S,[signal('ETHUSDT',t)]);fill(t)};
  scan(T+H);
  assert.equal(current(p).rejects.AFTER_LOSS,1);
  scan(T+3*H);stop(T+3*H);
  assert.equal(current(p).trades,2);
  scan(T+6*H);
  assert.equal(current(p).rejects.TWO_LOSSES,1);
  const other=setup();
  push(other,T+10*S,100);
  tick(other,T+B+4*S,[signal('XUSDT',T+B)]);
  push(other,T+B+10*S,100,'XUSDT');
  assert.equal(current(other).rejects.STALE_POSITION,1);
  assert.deepEqual(other.status().stale,['ETHUSDT']);
  assert.ok(other.status().gaps>0);
  push(other,T+B+11*S,90);
  push(other,T+B+13*S,88);
  assert.equal(current(other).gaps,1);
  assert.equal(current(other).stops,1);
});

test('all arms cancel unpriced requests; clock or missing FX cannot manufacture trades',()=>{
  const p=new ReversalPaper();
  p.tick({now:T,fx:0,signals:[signal()]});
  assert.equal(p.status().waiting,'FX');
  tick(p,T+B);
  assert.throws(()=>tick(p,T),/CLOCK/);
  const q=quote(T+S,100);
  assert.equal(usableQuote({...q,exchangeAt:T-60*S},null,T+S),false);
  assert.equal(usableQuote({...q,exchangeAt:T/1000},null,T+S),true);
  const r=setup();
  push(r,T+80*S,100);
  assert.equal(r.status().expired,1);
  assert.deepEqual(r.watched(),[]);
});

test('restarts preserve pending orders, cost, seen bars and completed matching, and never replace a damaged file',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'gate-reversal-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const file=path.join(directory,REVERSAL_FILE);
  const p=setup([signal()],{directory});
  push(p,T+10*S,100);
  push(p,T+11*S,97);
  tick(p,T+12*S,[signal()]);
  p.flush();
  assert.equal(await p.saved(),true);
  const p2=new ReversalPaper({directory});
  assert.deepEqual(p2.status(),p.status());
  tick(p2,T+13*S,[signal()]);
  push(p2,T+14*S,96.9);
  assert.equal(current(p2).open[0].n,2);
  assert.equal(p2.status().accepted,1);
  push(p2,T+18*S,102);
  push(p2,T+19*S,101);
  push(p2,T+21*S,101);
  assert.equal(current(p2).trades,1);
  p2.flush();
  await p2.saved();
  const p3=new ReversalPaper({directory});
  assert.deepEqual(p3.status(),p2.status());
  assert.equal(p3.status().unresolved,0);
  assert.deepEqual(fs.readdirSync(directory),[REVERSAL_FILE]);
  const corrupt=fs.readFileSync(file,'utf8').replace('"trades":1','"trades":9');
  fs.writeFileSync(file,corrupt);
  assert.throws(()=>new ReversalPaper({directory}),/INTEGRITY/);
  assert.equal(fs.readFileSync(file,'utf8'),corrupt);
});

test('storage errors are visible and can recover on a later checkpoint',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gate-reversal-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const directory=path.join(dir,'pending');
  const p=new ReversalPaper({directory});
  tick(p,T-B);
  assert.equal(await p.saved(),false);
  assert.equal(p.status().error,'SAVE_FAILED');
  fs.mkdirSync(directory);
  tick(p,T);
  assert.equal(await p.saved(),true);
  assert.equal(p.status().error,null);
});

test('paper observer is scoped to existing public signals and isolated from execution and alerts',()=>{
  const read=name=>fs.readFileSync(fileURLToPath(new URL('../'+name,import.meta.url)),'utf8');
  for (const module of ['gate_reversal_engine.mjs','gate_reversal_signals.mjs','gate_reversal_paper.mjs']) {
    assert.doesNotMatch(read(module),/placeOrder|cancelOrder|GateTradeClient|API_KEY|process\.env|setLeverage|sendTradeTelegram|axios|fetch\(/);
  }
  const s=read('server.mjs');
  assert.match(s,/reversalTrial\.tick\(\{now,fx:input\.fx,signals,bars:input\.bars/);
  assert.match(s,/GATE_REVERSAL_TRIAL!==['"]off/);
  assert.match(s,/reversalTrial\.onQuote\(symbol,strategyStream\.marks\.get/);
  assert.ok(!s.includes('...reversalTrial.positions'));
});


test('BTC-only cooldown cannot remove a range entry in any of the nine controls',()=>{
  const p=setup([signal('ETHUSDT',T,{reason:'TREND_4H_NOT_FLAT',trend4h:'up',btcTrend4h:'range'})],{allArms:true});
  push(p,T+10*S,100);
  assert.equal(p.status().books.recover.admitted,1);
  const next=signal('ETHUSDT',T+B);
  tick(p,T+B+4*S,[next]);
  push(p,T+B+10*S,100);
  const {recover,...control}=p.status().books;
  assert.equal(p.status().accepted,2);
  assert.equal(p.status().core,1);
  for(const book of Object.values(control)) assert.equal(book.admitted,1);
  assert.equal(recover.admitted,1);
  assert.equal(recover.rejects.COOLDOWN,1);
  // Now only the extended book is past its cooldown.
  tick(p,T+H+4*S,[signal('ETHUSDT',T+H)]);
  push(p,T+H+10*S,100);
  assert.equal(p.status().books.recover.admitted,2);
  assert.equal(current(p).rejects.COOLDOWN,1);
});

test('a loss just before KST midnight cancels pending entries before the next trading day',()=>{
  const midnight=T+9*H, t=midnight-B;
  const p=new ReversalPaper();
  tick(p,t-B);
  tick(p,t+4*S,[signal('ETHUSDT',t),signal('SOLUSDT',t)]);
  push(p,t+10*S,100);
  push(p,t+11*S,100,'SOLUSDT');
  assert.equal(p.status().books.recover.pending.length,2);
  push(p,t+12*S,97);
  push(p,t+14*S,93);
  push(p,t+16*S,93);
  push(p,midnight-4*S,50);
  push(p,midnight-S,10);
  const b=p.status().books.recover;
  assert.ok(b.day.stopped);
  assert.equal(b.pending.length,0);
  assert.equal(b.expired,1);
  push(p,midnight+S,97,'SOLUSDT');
  assert.equal(p.status().books.recover.open.length,0);
});


test('closed indicator slices use pre-entry values, preserve missing fields, and count a close only once',()=>{
  const p=setup([signal('ETHUSDT',T,{direction:'SHORT',btcTrend4h:'down',
    score:{score:80,oiBonus:5,cvdBonus:5,orderflow:{
    dirDeltaNorm:.16,oiChange30mPct:-1,fundingRatePct:0}},evidence:{retracedPct:12,movePct:7,moveAtr:9,climaxVolumeRatio:30,rsiPeak:95}})]);
  push(p,T+10*S,100);
  push(p,T+11*S,98);
  assert.deepEqual(current(p).indicators,{});
  push(p,T+12*S,99);
  push(p,T+14*S,99);
  push(p,T+15*S,99);
  const b=current(p);
  assert.equal(b.trades,1);
  assert.ok(b.net>0);
  for (const k of ['cvd','oi','retrace']) {
    assert.equal(b.indicators[k].yes.n,1);
    assert.equal(b.indicators[k].yes.w,1);
    close(b.indicators[k].yes.net,b.net);
  }
  assert.equal(b.indicators.funding.no.n,1);
  assert.equal(b.indicators.funding.missing,0);
  assert.equal(b.indicators.vwap.missing,1);
  assert.equal(b.indicators.rsi.no.n,0);
  b.indicators.cvd.yes.n=99;
  assert.equal(current(p).indicators.cvd.yes.n,1);
  p.flush();
});

test('warm-up uses the scanner ATR available on that same signal, without inferring it from a later fill',()=>{
  const s=record(signal('ETHUSDT',T,{signalAtr1hPct:5.6,ladder:{atrPct:9}}));
  assert.equal(s.atr1h,5.6);
  const trade=enter(ARMS.recover,s);
  close(trade.spacing,6.16,1e-4);
  for(const v of [0,-1,null,NaN,'6.3']) {
    const missing=record(signal('ETHUSDT',T,{signalAtr1hPct:v,ladder:{atrPct:7},plan:{entry:100,spacingPct:6}}));
    assert.equal(missing.atr1h,null);
  }
});

const done = (close, symbol, net, gaps=0, other={}) => ({
  close,symbol,direction:'LONG',net,gaps,signalAt:close+1000,
  registered:close+3000,entryAt:close+10000,...other,
});

test('closed evidence measures net per symbol and uses a gap-free intersection, not a union',()=>{
  const rows=[
    done(T,'AAAUSDT',7),
    done(T+B,'AAAUSDT',-4),
    done(T+2*B,'BBBUSDT',6,3),
    done(T,'CCCUSDT',-1),
    done(T+3*B,'CCCUSDT',2),
  ];
  const base=[
    done(T,'AAAUSDT',-3),              // only clean match
    done(T+B,'AAAUSDT',-40,1),         // gap on the control
    done(T+2*B,'BBBUSDT',20),          // gap on the candidate
    done(T,'CCCUSDT',90,0,{direction:'SHORT'}),
    done(T+4*B,'CCCUSDT',-50),
  ];
  const before=structuredClone([rows,base]);
  assert.deepEqual(recentEvidence(rows,base),{
    n:5,symbols:3,net:10,top:{symbol:'BBBUSDT',net:6},withoutTop:4,
    clean:4,gaps:1,unknown:0,cleanNet:4,paired:1,pairedDelta:10,
    timed:5,signalMs:1000,registerMs:2000,fillMs:7000,
  });
  assert.deepEqual([rows,base],before);
});

test('empty, one-symbol, unavailable, zero P&L and inconsistent history remain distinct',()=>{
  const one=done(T,'AAAUSDT',2,1), unknown=done(T+B,'AAAUSDT',-1,null,{registered:null});
  assert.equal(recentEvidence([],[]),null);
  assert.equal(recentEvidence([one,one],[]),null);
  assert.equal(recentEvidence([{...one,net:NaN}],[]),null);
  const x=recentEvidence([one,unknown],[one,one]);
  assert.deepEqual([x.n,x.symbols,x.top.net,x.withoutTop],[2,1,1,null]);
  assert.deepEqual([x.gaps,x.clean,x.unknown,x.cleanNet,x.paired,x.pairedDelta],[1,0,1,null,null,null]);
  assert.equal(x.timed,1);
  const zero=done(T+B,'BBBUSDT',0,0,{entryAt:T+B-1});
  const y=recentEvidence([zero],[zero]);
  assert.deepEqual([y.timed,y.fillMs,y.top,y.cleanNet,y.paired,y.pairedDelta],[0,null,null,0,1,0]);
  const z=recentEvidence([done(T,'AAAUSDT',-4),done(T,'BBBUSDT',-2)],[]);
  assert.deepEqual([z.net,z.top,z.withoutTop,z.paired,z.pairedDelta],[-6,null,null,0,null]);
});

test('both evidence windows are independently bounded to the 48 most recent exits',()=>{
  const sequence=Array.from({length:50},(_,i)=>done(T+i*B,'XUSDT',i===0?700:1));
  const other=sequence.slice(1).map(x=>({...x,net:-1}));
  other.push(done(T+50*B,'XUSDT',100));
  const e=recentEvidence(sequence,other);
  assert.deepEqual([e.n,e.net,e.paired,e.pairedDelta],[48,48,47,94]);
});

test('status derives timing from real paper event order, excludes pending, and cannot change accounting',()=>{
  const p=setup();
  push(p,T+10*S,100);
  assert.equal(current(p).evidence,null);
  assert.equal(p.status().books.recover.evidence,null);
  // Limit waits 50 seconds; a gap before entry does not count as a holding gap.
  push(p,T+60*S,97.9);
  assert.equal(p.status().books.recover.evidence,null);
  push(p,T+65*S,101);
  const out=p.status(), b=out.books.recover;
  assert.equal(b.trades,1);
  assert.equal(b.evidence.n,1);
  assert.equal(b.evidence.clean,1);
  assert.equal(b.evidence.paired,0);
  assert.deepEqual([b.evidence.signalMs,b.evidence.registerMs,b.evidence.fillMs],[2000,2000,56000]);
  assert.equal(b.evidence.net,b.net);
  const snapshot=structuredClone(out);
  b.evidence.top.net=-100;
  assert.deepEqual(p.status(),snapshot);
  assert.equal(out.unresolved,1);
});

test('default 4-arm mode loads existing 10-arm checkpoints, drains open retired trades, preserves history, and freezes retired arms',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'gate-reversal-retire-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  // 1. Run legacy 10-arm mode: Trade 1 closes across arms; Trade 2 stays open in market arms and pending in limit arms.
  const legacy=setup([signal('AAAUSDT',T)],{directory,allArms:true});
  assert.equal(Object.keys(legacy.status().books).length,10);
  push(legacy,T+10*S,100,'AAAUSDT');
  push(legacy,T+11*S,97.9,'AAAUSDT');
  push(legacy,T+12*S,102,'AAAUSDT');
  push(legacy,T+13*S,101.2,'AAAUSDT');
  push(legacy,T+15*S,101.1,'AAAUSDT');
  assert.equal(legacy.status().books.growRest.trades,1);
  assert.equal(legacy.status().books.recoverFlat.trades,1);
  // Open Trade 2 (stays open/pending across restart).
  tick(legacy,T+B+4*S,[signal('BBBUSDT',T+B)]);
  push(legacy,T+B+10*S,100,'BBBUSDT');
  assert.equal(legacy.status().books.growRest.open.length,1);
  assert.equal(legacy.status().books.recoverFlat.pending.length,1);
  legacy.flush();
  await legacy.saved();

  // 2. Restart with default 4-arm mode on the exact same file.
  const upgraded=new ReversalPaper({directory});
  const mid=upgraded.status();
  assert.equal(mid.ready,true);
  assert.deepEqual(mid.activeIds,['current','growFast','stepFlat','recover']);
  assert.deepEqual(mid.retiredIds,['currentFast','grow','growRest','fiveFast','fiveRest','recoverFlat']);
  // Retired arms still holding open/pending Trade 2 stay visible & flagged until drained.
  assert.equal(mid.profiles.growRest.retired,true);
  assert.equal(mid.profiles.recoverFlat.retired,true);
  assert.equal(mid.books.growRest.open.length,1);
  assert.equal(mid.books.recoverFlat.pending.length,1);
  assert.equal(mid.profiles.current.retired,undefined);

  // 3. New signal (Trade 3) arrives while Trade 2 is open: must NOT enter retired arms.
  tick(upgraded,T+2*B+4*S,[signal('CCCUSDT',T+2*B)]);
  push(upgraded,T+2*B+9*S,100,'BBBUSDT');
  push(upgraded,T+2*B+10*S,100,'CCCUSDT');
  assert.equal(upgraded.status().books.current.open.length,2);
  assert.equal(upgraded.status().books.growRest.open.length,1);
  assert.equal(upgraded.status().books.growRest.admitted,2);
  assert.equal(upgraded.status().books.recoverFlat.pending.length,1);
  assert.equal(upgraded.status().books.recoverFlat.admitted,2);

  // 4. Close Trade 2 on BBBUSDT and expire recoverFlat pending -> all 6 retired arms drain and disappear from status().
  push(upgraded,T+2*B+12*S,102,'BBBUSDT');
  push(upgraded,T+2*B+13*S,101.2,'BBBUSDT');
  push(upgraded,T+2*B+15*S,101.1,'BBBUSDT');
  tick(upgraded,T+B+31*M);
  const drained=upgraded.status();
  assert.deepEqual(Object.keys(drained.books),['current','growFast','stepFlat','recover']);
  assert.deepEqual(Object.keys(drained.profiles),['current','growFast','stepFlat','recover']);

  // 5. Close Trade 3 on CCCUSDT -> must not mutate retired arms' comparison.missed.
  push(upgraded,T+B+31*M+2*S,102,'CCCUSDT');
  push(upgraded,T+B+31*M+3*S,101.2,'CCCUSDT');
  push(upgraded,T+B+31*M+5*S,101.1,'CCCUSDT');
  upgraded.flush();
  await upgraded.saved();

  // 6. Reopen with allArms:true to verify 100% of retired history is intact and frozen on disk.
  const inspect=new ReversalPaper({directory,allArms:true}).status();
  assert.equal(Object.keys(inspect.books).length,10);
  assert.equal(inspect.books.growRest.trades,2);
  assert.equal(inspect.books.growRest.open.length,0);
  assert.equal(inspect.books.growRest.comparison.common,2);
  assert.equal(inspect.books.growRest.comparison.missed,0);
  assert.equal(inspect.books.recoverFlat.trades,1);
  assert.equal(inspect.books.recoverFlat.expired,1);
  assert.equal(inspect.books.recoverFlat.comparison.common,1);
  assert.equal(inspect.books.recoverFlat.comparison.missed,0);
});

test('active 4 arms have bit-for-bit identical accounting in default 4-arm mode vs 10-arm mode',()=>{
  const a=new ReversalPaper(), b=new ReversalPaper({allArms:true});
  for (const p of [a,b]) {
    tick(p,T-B);
    tick(p,T+4*S,[signal('ETHUSDT',T),signal('BTCUSDT',T,{trend4h:'down',btcTrend4h:'range'})]);
    push(p,T+10*S,100,'ETHUSDT');
    push(p,T+10*S,100,'BTCUSDT');
    push(p,T+11*S,97.9,'ETHUSDT');
    push(p,T+12*S,97.9,'BTCUSDT');
    push(p,T+13*S,102,'ETHUSDT');
    push(p,T+14*S,101.2,'ETHUSDT');
    push(p,T+16*S,101.1,'ETHUSDT');
    push(p,T+17*S,101.5,'BTCUSDT');
  }
  const sa=a.status(), sb=b.status();
  for (const id of ['current','growFast','stepFlat','recover']) {
    assert.deepEqual(sa.books[id],sb.books[id],id);
  }
});
