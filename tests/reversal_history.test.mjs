import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {serialize} from 'node:v8';
import {gzipSync} from 'node:zlib';
import {BAR, MIN, DAY, normal, createBook, replay, kstDay, entryEvent, allocation} from '../research/gate_scalp/replay.mjs';
import {H4,historicalContext,priorStats,momentum,moneyFlow} from '../research/gate_scalp/context.mjs';
import {finalists, retestDistance} from '../research/gate_scalp/candidates.mjs';
import {priorFeatures,cachedWindow} from '../research/gate_scalp/cached.mjs';
import {startBatch} from '../research/gate_scalp/batch.mjs';
import {runCached} from '../scripts/reversal-study.mjs';
import {HISTORY_VERSION} from '../gate_history.mjs';

const t=Date.UTC(2025,1,1,5);
const candle=(j,o=100,h=100,l=100,c=100)=>[t+j*BAR,o,h,l,c];
function base(bars=[candle(0)], change={}) {
  return {symbol:'ALPHAUSDT',direction:'LONG',d:1,entry:100,entryAt:t,movePct:6,
    x:{trend:'range'},btc:{trend:'range'},score:80,scoreNoRsi:75,lev:10,atr:1,bars,...change};
}
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-8, x+' vs '+y);

test('historical trend is unknown on a short listing and does not consume a forming candle',()=>{
  const a=Date.UTC(2025,0,1);
  const rows=Array.from({length:201},(_,i)=>[a+i*H4,100,101,99,100,1e4,a+(i+1)*H4-1,0]);
  const at=a+200*H4;
  assert.equal(historicalContext(rows,at-1).trend,null);
  const before=historicalContext(rows,at);
  assert.equal(before.trend,'range');
  rows[200][4]=1e9;
  assert.deepEqual(historicalContext(rows,at+120000),before);
  assert.equal(historicalContext(rows.slice(0,199),at).missing,'STALE_4H');
  const stats=[[at-3*H4,1],[at-2*H4,1.5],[at-H4,11]];
  near(priorStats(stats,at,H4).oiChange,50);
  near(priorStats(stats,at+MIN,H4).oiChange,(11/1.5-1)*100);
});

test('indicators use money flow, direction and completed extremes only',()=>{
  const rows=Array.from({length:80},(_,i)=>[t+(i-80)*BAR,40+i,41+i,39+i,40+i,10,100]);
  const {adx,di,rsi}=momentum(rows);
  near(adx,100); near(rsi,100); assert.ok(di>0);
  near(moneyFlow(rows).mfi,100);
  const sig={at:t,d:-1,i:1,move:+(800/112).toFixed(3),market:{c:[119]}};
  const before=priorFeatures(sig,rows);
  assert.ok(before.five.vwap>80 && before.five.vwap<119);
  near(before.retracedPct,12.5);
  assert.deepEqual(priorFeatures(sig,[...rows,candle(0,1,9999,0.1,37)]),before);
  assert.equal(priorFeatures(sig,rows.filter((_,j)=>j!==77)).five,undefined);
  assert.equal(priorFeatures({...sig,move:2},rows).retracedPct,undefined);
  const falls=rows.map(([at,o,h,l,c,v,q])=>[at,200-o,200-l,200-h,200-c,v,q]);
  near(priorFeatures({...sig,d:1,move:+(800/88).toFixed(3),market:{c:[81]}},falls).retracedPct,12.5);
});

test('known trend, side, grade, score and additional eligibility cannot silently turn missing data into buys',()=>{
  const unknown=base(undefined,{x:{trend:null}});
  for(const p of Object.values(finalists))assert.equal(replay([unknown],p).summary.signals,0);
  const widened=base(undefined,{x:{trend:'up'}});
  assert.equal(replay([widened],finalists.step).summary.signals,1);
  assert.equal(replay([widened],finalists.stepFlat).summary.signals,0);
  assert.equal(replay([base(undefined,{score:74})],finalists.step).summary.signals,0);
  assert.equal(replay([base()],finalists.retest).summary.signals,0);
  near(retestDistance({movePct:12,retracedPct:23}),2.76);
  near(allocation(base(),normal),16);
  near(allocation(base(undefined,{d:-1}),normal),8);
  near(allocation(base(undefined,{score:95}),normal),20);
});

test('a delayed confirmation sees only data closed by its intended timestamp',()=>{
  const w=base([candle(0),candle(1,100,101),candle(2,100,500)]);
  let count;
  const e=entryEvent(w,{...normal,wait:5,confirm:(_,bars)=>{count=bars.length;return true}},{delay:5});
  assert.equal(e.t,t+10*MIN);
  assert.equal(count,1);
  assert.equal(entryEvent({...w,bars:[candle(1),candle(2)]},normal,{}),null);
  assert.equal(entryEvent(w,normal,{delay:1}),null);
});

test('a pending limit reserves a slot and never earns from the high before a fill',()=>{
  const cfg={...finalists.step,maxOpen:1,patience:10};
  const a=base([candle(0,100,110,98,99),candle(1)]);
  const b=base([candle(0,100,100,97,100)],{symbol:'ZUSDT'});
  const miss=replay([b,a],cfg);
  assert.deepEqual(miss.rejects,{CAPACITY:1,MISS:1});
  near(miss.summary.net,0);
  assert.equal(miss.summary.n,0);
  const position=replay([base([candle(0,100,103,97,98),candle(1,98,99,97,99)])],cfg);
  const fill=position.trades[0];
  assert.equal(fill.entryPx,98);
  assert.equal(fill.reason,'TARGET');
  assert.equal(fill.exitAt,t+2*BAR-1);
  assert.equal(fill.ambiguous,1);
  assert.equal(replay([b],cfg,{deferFirstFill:true}).trades.length,0);
});

test('cap marketable limits in both directions and charge the right costs once',()=>{
  for(const d of [1,-1]){
    const entry=100-d*2;
    const a=base([candle(0,entry,entry,entry,entry)],{d,direction:d===1?'LONG':'SHORT'});
    const r=replay([a],finalists.step).trades[0];
    near(r.entryPx,entry);
    near(r.fees,r.turnover*0.00047);
    near(r.net,-r.fees-r.impact);
    const more=replay([a],finalists.step,{costs:{extra:10}}).trades[0];
    near(more.net,r.net-0.001*r.turnover);
  }
});

test('stop crossed by a gap uses the opening price and adverse path takes priority',()=>{
  const jump=base([candle(0),candle(1,70,110,60,88)]);
  const a=replay([jump]).trades[0];
  assert.equal(a.reason,'STOP');
  assert.equal(a.filled,1);
  assert.ok(a.net < -11);
  const both=replay([base([candle(0,100,120,70,100)])]).trades[0];
  assert.equal(both.reason,'STOP');
  assert.ok(both.net<0);
  assert.equal(both.ambiguous,1);
});

test('overlaps use simultaneous marks, not the sum of individual lows, and persist across input slices',()=>{
  const ledger=createBook(normal,{curve:true,execution:({w,t})=>{
    const a=w.d>0;
    return {entryAt:t,reason:'TIME',exitAt:t+2*BAR,net:0,filled:1,held:.25,impact:0,fees:0,funding:0,turnover:1,
      timeline:[[t+5,a?-0.25:0,0.25,1],[t+6,a?0:-0.25,0.25,1]]};
  }});
  ledger.feed({t,w:base()});
  ledger.feed({t,w:base(undefined,{symbol:'BUSDT',direction:'SHORT',d:-1})});
  assert.throws(()=>ledger.feed({t:t-1,w:base()}),/UNSORTED_EVENTS/);
  const {summary,curve}=ledger.finish();
  near(summary.draw,-4);near(summary.mdd,-4);
  assert.equal(curve.length,3);
  assert.equal(summary.maxPositions,2);
  assert.throws(()=>ledger.finish(),/BOOK_FINISHED/);
  assert.throws(()=>ledger.feed({t,w:base()}),/BOOK_FINISHED/);
});

test('daily loss stop spans new entries only, with an independent 120 minute loss cooldown over midnight',()=>{
  const start=Date.UTC(2025,1,1,14,45);
  const ledger=createBook(normal,{execution:({t})=>({entryAt:t,exitAt:t+1,filled:1,reason:'STOP',held:1,
      net:-0.75,fees:0,impact:0,turnover:1,funding:0,timeline:[]})});
  const add=(at,symbol)=>ledger.feed({t:at,w:base(undefined,{symbol})});
  add(start,'A');add(start+BAR,'B');add(start+3*BAR,'A');add(start+4*BAR,'B');
  const r=ledger.finish();
  assert.equal(kstDay(start)+1,kstDay(start+3*BAR));
  assert.equal(r.summary.n,2);
  assert.deepEqual(r.rejects,{DAILY:1,COOLDOWN:1});
});


function signal(at=t){
  const m={start:at-BAR,first:0,levels:[],o:[100,100],h:[100,102],l:[100,97],c:[100,100],
    asset:{tick:0.01},funding:[]};
  return {symbol:'ALPHAUSDT',at,i:1,market:m,direction:'LONG',d:1,score:80,move:5,
    lev:10,rank:12,atr:1,vol:5,knownTrend:true,trend:0,knownBtc:true,btcTrend:-1};
}

test('the cached research uses the previous close as its anchor, ignores untraded bars, and halves only the tail',()=>{
  const s=signal();
  s.market.o[1]=98;
  const w=cachedWindow(s);
  assert.equal(w.entry,100);
  assert.equal(w.bars[0][1],98);
  assert.equal(cachedWindow({...s,knownTrend:false}).x.trend,null);
  assert.equal(cachedWindow({...s,i:0}),null);
  assert.equal(cachedWindow({...s,market:{...s.market,noTrade:[0,1]}}),null);
  const run=rank=>{
    const batch=startBatch('wide');
    batch.feed([{...w,rank}]);
    return batch.finish().find(r=>r.id==='current' && r.scenario==='standard');
  };
  const primary=run(120),tail=run(121);
  near(primary.net,tail.net*2);
  assert.equal(tail.n,1);
});

test('cache-only child accounts for missing minutes, checks weekly boundaries, resumes, and exports no raw inputs',async tcase=>{
  const root=mkdtempSync(path.join(tmpdir(),'gate-study-'));
  tcase.after(()=>rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'gate-history','kst-study-v1'), dir=path.join(root,'reversal-study');
  mkdirSync(source,{recursive:true});mkdirSync(dir);
  const from=t, to=from+365*DAY;
  const prior={version:HISTORY_VERSION,venue:'GATEIO',fixtureOnly:true,
    config:{minScore:70,scoreTiers:{'B+':75},quoteDay:true,blockBShort:true},
    window:{from,to},coverage:{HOURS:{signals:1}}};
  writeFileSync(path.join(source,'study.json'),JSON.stringify(prior));
  for(let a=from;a<to;a+=7*DAY){
    const data=gzipSync(serialize({from:a,to:Math.min(a+7*DAY,to),events:a===from?[signal(a)]:[]}));
    for(const slot of ['base','wide'])writeFileSync(path.join(source,slot+'-'+a+'.bin.gz'),data);
  }
  const files=readdirSync(source);
  const progress=[];
  const result=await runCached({dir,onProgress:x=>progress.push(x)});
  assert.equal(result.venue,'FIXTURE');
  assert.equal(result.partial,true);
  assert.equal(result.coverage.minute.failed,1);
  assert.equal(result.coverage.minute.accepted,0);
  assert.equal(progress.length,53*4);
  const text=readFileSync(path.join(dir,'summary-v1.json'),'utf8');
  assert.ok(!text.includes('ALPHAUSDT'));
  assert.deepEqual(readdirSync(source),files);
  assert.deepEqual(await runCached({dir,onProgress:()=>assert.fail('unexpected restart')}),result);
  const row=JSON.parse(text).rows.find(r=>r.phase==='base' && r.scenario==='standard' && r.id==='current');
  assert.equal(row.n,1);
  rmSync(path.join(dir,'phase-1-base.json'));
  writeFileSync(path.join(source,'base-'+from+'.bin.gz'),gzipSync(serialize({from:from+BAR,to,events:[]})));
  await assert.rejects(runCached({dir}),/REVERSAL_SHARD/);
});
