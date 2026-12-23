import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {GateStrategyTrial,TRIAL_FILE} from '../gate_strategy_trial.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {strategyHTML} from '../public/gate_slot_pair_ui.js';

const T=Date.parse('2026-12-19T04:00:00Z'),BAR=300000;
const config=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
const names=Array.from({length:12},(_,i)=>'COIN'+i+'USDT');
const sig=(i,direction='SHORT',barAt=T,movePct=6)=>({kind:'MOVE_REVERSAL',at:barAt+5000,barAt,
 entered:true,symbol:names[i],score:{score:82},plan:{entry:100},direction,trend4h:direction==='LONG'?'up':'down',btcTrend4h:direction==='LONG'?'up':'down',
 evidence:{movePct,moveAtr:4,retracedPct:22,climaxVolumeRatio:6,rsiPeak:direction==='LONG'?20:80,rejection:'WICK',interval:'5m'}});
const pack=(time,signals=[],price=100,extra={})=>({now:time,config,signals,capitalKRW:10000000,fx:1250,
 rates:new Map(names.map(s=>[s,.0005])),marks:new Map(names.map((s,i)=>[s,{at:time,mark:typeof price==='function'?price(i):price}])),addLog:{},...extra});
function make(directory){
 const pair=new GateStrategyTrial({directory});pair.tick(pack(T));return pair;
}
function temp(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'abc-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;
}
const saved=(score,rsiExtreme)=>({symbol:names[0],at:T+5000,barAt:T,plan:{entry:100},direction:'LONG',score:{score,breakdown:{rsiExtreme}}});
test('independent books use the same 9M start, regrade each signal and cap leverage without modifying the feed',()=>{
 const a=make(),e=saved(81,5),old=structuredClone(e);
 a.tick(pack(T+5000,[e,e],100,{fx:1500}));
 assert.deepEqual(e,old);
 const s=a.status(),{live,paper,A,B,C}=s.books;
 assert.equal(s.capitalUSD,7200);assert.equal(s.fx,1250);assert.equal(s.signals,1);
 for(const b of Object.values(s.books)){
  assert.equal(b.entries,1);assert.ok(b.mddPct<0);assert.ok(b.netUSD<0);
  assert.ok(Math.abs(b.netUSD+b.feesUSD+b.slipUSD)<.001);
 }
 assert.equal(paper.positions[0].score,81);assert.equal(live.positions[0].score,81);
 assert.equal(A.positions[0].grade,'A');assert.equal(B.positions[0].grade,'B+');
 assert.equal(C.positions[0].score,76);assert.equal(B.positions[0].leverage,10);
 assert.equal(C.positions[0].leverage,5);assert.ok(A.marginUSD>B.marginUSD);
 assert.ok(Math.abs(C.slipUSD*2-B.slipUSD)<.01);
});
test('RSI removal changes entry eligibility, missing points do not silently become zero',()=>{
 for(const pts of [5,undefined]){
  const a=make();a.tick(pack(T+5000,[saved(74,pts)]));
  const {A,B,C}=a.status().books;
  assert.equal(A.entries,1);assert.equal(B.entries,0);assert.equal(C.entries,0);
  assert.equal(B.rejected[pts?'SCORE_BELOW_MINIMUM':'RSI_UNKNOWN'],1);
 }
});
test('5% short floor is inclusive and does not exclude the live control',()=>{
 for(const move of [4.99,5]){
  const a=make();a.tick(pack(T+5000,[sig(0,'SHORT',T,move)]));
  const {live,paper,A}=a.status().books;
  assert.equal(live.entries,1);assert.equal(A.entries,move===5?1:0);assert.equal(paper.entries,A.entries);
  if(A.entries)assert.ok(paper.slipUSD>A.slipUSD);
 }
});
test('no stale or retroactive fills and no partial writes or silent resets',t=>{
 const dir=temp(t),a=make(dir);
 a.tick(pack(T+5000,[sig(0),sig(1,'LONG',T-BAR)],100,{rates:new Map()}));
 assert.deepEqual(a.watched(),[names[0]]);
 a.tick(pack(T+10000,[sig(0)],100,{marks:new Map()}));assert.equal(a.status().waiting,1);
 const b=new GateStrategyTrial({directory:dir});assert.deepEqual(b.status(),a.status());
 b.tick(pack(T+BAR,[sig(0)]));assert.equal(b.status().expired,1);assert.deepEqual(b.positions(),[]);
 fs.mkdirSync(path.join(dir,TRIAL_FILE+'.tmp'));
 const before=b.status();
 assert.throws(()=>b.tick(pack(T+BAR+5000,[sig(1,'LONG',T+BAR)])));
 assert.deepEqual(b.status(),before);
 fs.writeFileSync(path.join(dir,TRIAL_FILE),JSON.stringify({...b.state,capital:1}));
 assert.throws(()=>new GateStrategyTrial({directory:dir}),/STRATEGY_STATE/);
});
test('common entry, time exit and next KST day settle without double counting costs',()=>{
 const a=make();a.tick(pack(T+5000,[saved(85,5)]));
 a.tick(pack(T+22000000,[],99.9));a.tick(pack(T+86400000));
 const s=a.status();
 for(const b of Object.values(s.books)){
  assert.equal(b.trades,1);assert.equal(b.lossDays,1);assert.equal(b.winPct,0);
  assert.equal(b.realizedUSD,b.netUSD);assert.equal(b.positions.length,0);
 }
 s.profiles={...s.profiles,A:{...s.profiles.A,label:'<img>'}};
 const html=strategyHTML(s,s.asOf);
 assert.ok(!html.includes('<img>'));assert.match(html,/&lt;img&gt;/);assert.match(html,/9,000,000원/);
});
test('a restart with active positions preserves the next step and the original data files',t=>{
 const directory=temp(t);
 const a=make(directory);
 const original=fs.readdirSync(directory);
 a.tick(pack(T+5000,[sig(0,'LONG')]));
 const b=new GateStrategyTrial({directory});
 for(const instance of [a,b])instance.tick(pack(T+10000,[sig(0,'LONG')],96.5));
 assert.deepEqual(a.status(),b.status());
 assert.equal(a.status().books.A.positions[0].filled,2);
 assert.equal(a.status().books.C.positions[0].filled,1);
 assert.deepEqual(fs.readdirSync(directory),original);
});

test('new forward grid is isolated, uses actual signal close and never backfills drifted trades',t=>{
 const directory=temp(t),trial=make(directory),input=pack(T+5000,[{...saved(85,0),candle:{close:100}}],100.12);
 const a=new GateStrategyTrial({directory,preparation:true});a.tick(pack(T));
 trial.tick(input);
 const file=path.join(directory,TRIAL_FILE),initial=fs.readFileSync(file,'utf8');
 a.tick(input);a.tick(pack(T+6000,[],100));
 const s=a.status();
 assert.equal(Object.keys(s.books).length,17);
 assert.equal(s.books['C-3@5G'].entries,0);
 assert.equal(s.books['C-3@5G'].rejected.ENTRY_DRIFT,1);
 assert.equal(s.books['C-5@5G'].entries,1);
 assert.ok(s.books['C-5@5G'].marginUSD<=s.capitalUSD*.05);
 assert.ok(s.books['C-5@10G'].marginUSD>s.books['C-5@5G'].marginUSD);
 assert.deepEqual(new GateStrategyTrial({directory,preparation:true}).status(),s);
 assert.equal(fs.readFileSync(file,'utf8'),initial);
 assert.match(strategyHTML({...trial.status(),preparation:s},T+6000),/C-3@5G/);
});
test('protective forward books pause new entries, latch adds, reset next KST day',async()=>{
 const {paperLedger:g}=await import('../gate_slot_pair.mjs');
 const b=g.book(100);g.update(b,T);
 b.balance=99;assert.equal(g.protect(b,T).paused,true);assert.equal(g.protect(b,T).stopped,false);
 b.balance=100;assert.equal(g.protect(b,T).paused,false);
 b.balance=98;assert.equal(g.protect(b,T).stopped,true);
 b.balance=101;assert.equal(g.protect(b,T).stopped,true);
 assert.equal(g.protect(b,T+86400000).stopped,false);
});

import {SevenFeed,closedHourAtr,SEVEN_FILE} from '../gate_strategy_trial.mjs';
const sevenSignal=(s=0)=>({...saved(85,0),symbol:names[s],candle:{close:100}});
const quotes=(ask,atr,at=T+5000,bid=ask-.01)=>new Map([[names[0],{ok:true,bid,ask,atr,sourceTime:at,receivedAt:at}]]);
function seven(directory){
 const trial=new GateStrategyTrial({directory,seven:true});trial.tick(pack(T));return trial;
}
test('seven independent books persist, apply G ceilings to both dynamic arms without raising 5m leverage',t=>{
 for(const [hourly,lev,expected] of [[5.99,.5,10],[6,.5,7],[7.99,.5,7],[8,.5,5],[5.5,1.4,7],[6,2.1,5]]){
  const directory=temp(t),a=seven(directory);
  a.tick(pack(T+5000,[{...sevenSignal(),atr:lev}],100,{quotes:quotes(100,hourly)}));
  const s=a.status();
  assert.equal(Object.keys(s.books).length,7);
  for(const id of ['liveATR','rATR'])assert.equal(s.books[id].positions[0].leverage,expected);
  assert.equal(s.books['C-4@30R'].positions[0].leverage,5);
  assert.ok(s.books.rATR.marginUSD<=s.capitalUSD*.15);
  assert.deepEqual(fs.readdirSync(directory),[SEVEN_FILE]);
  assert.deepEqual(new GateStrategyTrial({directory,seven:true}).status(),s);
 }
});
test('actual offer or bid triggers drift screen, exact 10bp passes, noDrift measures only completed skipped trades',()=>{
 for(const side of ['LONG','SHORT']){
  const a=seven(),b=seven(),input=side==='LONG'?sevenSignal():{...sig(0),candle:{close:100}};
  const px=side==='LONG'?100.11:99.9;
  a.tick(pack(T+5000,[input],100,{quotes:quotes(px,6)}));
  const status=a.status().books;
  assert.equal(status['C-4@30R'].rejected.ENTRY_DRIFT,1);
  assert.equal(status.noDrift.positions[0].entryAudit.wouldSkip,true);
  assert.equal(status.noDrift.filtered.trades,0);
  a.tick(pack(T+22000000,[],100));
  const x=a.status().books.noDrift;
  assert.equal(x.filtered.trades,1);assert.equal(x.filtered.net,x.recent[0].net);
  b.tick(pack(T+5000,[input],100,{quotes:quotes(side==='LONG'?100.10:99.91,6)}));
  assert.equal(b.status().books['C-4@30R'].entries,1);
  const ui=strategyHTML({...make().status(),seven:a.status()},T+22000000);
  assert.match(ui,/7개 가상 전략/);assert.match(ui,/C-4@30R/);
 }
});
test('never synthesize entries on missing ATR, crossed, stale or wide-sided books',()=>{
 for(const q of [quotes(100,null),quotes(100,8,T+5000,101),quotes(100,6,T+3000),quotes(100,8,T+5000,99)]){
  const a=seven();a.tick(pack(T+5000,[sevenSignal()],100,{quotes:q}));
  assert.equal(a.positions().length,0);
  a.tick(pack(T+36000,[],100,{quotes:quotes(100,7,T+36000)}));
  assert.equal(a.positions().length,0);
 }
});
test('seven feed takes only closed hours, shares one snapshot, captures actual matched trade and settles persisted positions',async()=>{
 const H=3600000,rows=Array.from({length:16},(_,i)=>[T+(i-15)*H,100,i===15?500:104,96,100,1,T+(i-14)*H-1]);
 assert.equal(closedHourAtr(rows,T+5000),8);
 assert.equal(closedHourAtr(rows.filter((_,i)=>i!==6),T+5000),null);
 const a=seven();let calls=0;
 const feed=new SevenFeed({trial:a,now:()=>T+5300,readHours:async()=>rows,rate:()=>'.0005',
  readDepth:async()=>{calls++;return quotes(100,8,T+5200).get(names[0])}});
 await feed.tick(pack(T+5000,[sevenSignal(),sevenSignal()]));
 assert.equal(calls,1);assert.equal(a.positions().length,7);
 const x=a.status([{symbol:names[0],barAt:T,at:T+2000,direction:'LONG',entryPrice:100.05,signalBps:5}]);
 assert.equal(x.books.BASE.paired.length,1);assert.equal(x.books.BASE.paired[0].quote,100);
 assert.equal(x.books.liveATR.positions[0].leverage,5);
 assert.equal(x.books.BASE.positions[0].leverage,10);
});
test('G and R independently gate new entries, latch through day, allow later adds after midnight and preserve stop exits',async()=>{
 const {paperLedger:l}=await import('../gate_slot_pair.mjs');
 const a=seven();
 const b=a.state.books.rATR,c=a.state.configs.rATR,g=a.state.configs['C-4@30G'];
 const cap=b.balance;
 b.balance=.979*cap;
 assert.equal(l.protect(b,T,c.trialLimits).paused,true);assert.equal(l.protect(b,T,c.trialLimits).stopped,false);
 b.balance=cap;assert.equal(l.protect(b,T,c.trialLimits).paused,false);
 b.balance=.969*cap;assert.equal(l.protect(b,T,c.trialLimits).stopped,true);
 assert.equal(l.protect(b,T+86400000,c.trialLimits).stopped,false);
 const d=l.book(cap);l.update(d,T);d.balance=.979*cap;assert.equal(l.protect(d,T,g.trialLimits).stopped,true);
 const z=seven();z.tick(pack(T+5000,[sevenSignal()],100,{quotes:quotes(100,1)}));
 const id='C-4@30R',book=z.state.books[id];
 Object.values(book.days)[0].stopped=true;
 z.tick(pack(T+10000,[],95));assert.equal(z.status().books[id].dayAddBlocks,1);
 assert.equal(z.status().books[id].positions[0].filled,1);
 assert.equal(z.state.books[id].open[0].snap.stopped,null);
 z.tick(pack(T+15000,[],80));assert.equal(z.status().books[id].trades,1);
});

test('public probe never feeds BTC quotes to pending entries, small skew must actually elapse',async()=>{
 const H=3600000,rows=Array.from({length:15},(_,i)=>[T+(i-15)*H,100,104,96,100,1,T+(i-14)*H-1]);
 const a=seven(),at=T+5250;
 let now=at;
 const feed=new SevenFeed({trial:a,readHours:async()=>rows,rate:()=>'.0005',now:()=>now,wait:async ms=>{now+=ms},
  readDepth:async()=>({ok:true,receivedAt:now,sourceTime:now+30,bid:99.99,ask:100})});
 const before=structuredClone(a.state);
 await feed.probe();
 assert.deepEqual(a.state,before);
 assert.equal(feed.stats.probe.reason,'OK');assert.equal(feed.stats.probe.waitMs,30);
 assert.equal(feed.stats.requests,0);assert.equal(feed.stats.valid,0);
 await feed.tick(pack(T+5000,[sevenSignal()]));
 assert.equal(feed.stats.valid,1);assert.equal(a.positions().length,7);
 assert.equal(a.positions()[0].at,at+60);
 const ui=strategyHTML({...make().status(),seven:{...a.status(),sampling:feed.stats}},now);
 assert.match(ui,/BTC 공개 시세 점검 정상/);
});
test('quote diagnostics separate skew, signal age, stale depth and provider failures without relaxing limits',async()=>{
 const H=3600000,rows=Array.from({length:15},(_,i)=>[T+(i-15)*H,100,104,96,100,1,T+(i-14)*H-1]);
 for(const [reason,age] of [['BEFORE_SIGNAL',5001],['CLOCK_AHEAD',-200],['STALE',1001],['DEPTH_ERROR',null],['BOOK_CROSSED',0]]){
  const a=seven(),now=T+10000;
  const feed=new SevenFeed({trial:a,readHours:async()=>rows,rate:()=>'.0005',now:()=>now,
   readDepth:async()=>{
    if(age===null)throw Error('private-error');
    return {ok:age!==0,reasons:['BOOK_CROSSED'],receivedAt:now,sourceTime:now-age,bid:99.99,ask:100};
   }});
  await feed.tick(pack(now,[sevenSignal()]));
  assert.equal(feed.stats.reasons[reason],1);
  assert.doesNotMatch(JSON.stringify(feed.stats),/private-error/);
  assert.equal(a.positions().length,0);assert.equal(a.status().waiting,1);
 }
});

test('probe and forward signals discard pre-signal prices and retry only with new in-time depth',async()=>{
 const H=3600000,rows=Array.from({length:15},(_,i)=>[T+(i-15)*H,100,104,96,100,1,T+(i-14)*H-1]);
 for(const expire of [true,false]){
  let now=T+5000,calls=0;
  const a=seven(),feed=new SevenFeed({trial:a,now:()=>now,readHours:async()=>rows,rate:()=>'.0005',
   wait:async ms=>{now+=expire?30000:ms},
   readDepth:async()=>{
    const first=++calls===1;now+=296;
    return {ok:true,bid:99.99,ask:first?102:100,sourceTime:now-522,receivedAt:now};
   }});
  await feed.tick(pack(now,[sevenSignal()]));
  assert.equal(calls,expire?1:2);
  assert.equal(a.positions().length,expire?0:7);
  assert.equal(feed.stats.last.reason,expire?'EXPIRED':'OK');
  assert.equal(feed.stats.last.retryMs,326);
  if(!expire)assert.equal(a.positions()[0].entryAudit.quote,100);
 }
});

test('entry comparison: one feed, three filters; a B-grade LONG and a trending coin drop out one book at a time',t=>{
 const directory=temp(t),a=new GateStrategyTrial({directory,entry:true});a.tick(pack(T));
 const long=(i,score,trend4h)=>({...sig(i,'LONG'),evidence:undefined,score:{score,breakdown:{rsiExtreme:0}},trend4h,withTrend:trend4h==='range'?null:true});
 a.tick(pack(T+5000,[long(0,72,'range'),long(1,82,'up'),long(2,82,'range')]));
 const s=a.status();
 assert.deepEqual(Object.fromEntries(Object.entries(s.books).map(([k,b])=>[k,b.positions.map(p=>p.symbol).sort()])),
  {live:['COIN0USDT','COIN1USDT','COIN2USDT'],from75:['COIN1USDT','COIN2USDT'],strict:['COIN2USDT']});
 assert.equal(s.books.strict.rejected.BELOW_75,1);assert.equal(s.books.strict.rejected.TREND_NOT_FLAT,1);
 assert.ok(fs.existsSync(path.join(directory,'gate-entry-trial.json')));
 assert.deepEqual(new GateStrategyTrial({directory,entry:true}).status(),s);
 const main=make(directory);main.tick(pack(T+5000));
 assert.match(strategyHTML({...main.status(),entry:s},T+6000),/75점부터 \+ 4시간 횡보 <small>실계좌 적용/);
});

test('ladder comparison: the same signal and the same coin limit, only the steps differ',t=>{
 const directory=temp(t),a=new GateStrategyTrial({directory,ladder:true});a.tick(pack(T));
 const long=(i,trend4h)=>({...sig(i,'LONG'),evidence:undefined,score:{score:82,breakdown:{rsiExtreme:0}},trend4h,withTrend:trend4h==='range'?null:true});
 a.tick(pack(T+5000,[long(1,'up'),long(2,'range')]));
 const s=a.status(),ids=Object.keys(s.books);
 assert.deepEqual(ids,['strict-4246','strict-235','strict-135','wide-4246','wide-235','wide-135']);
 for(const id of ids)assert.deepEqual(s.books[id].positions.map(p=>p.symbol).sort(),id.startsWith('strict')?['COIN2USDT']:['COIN1USDT','COIN2USDT'],id);
 const p=id=>a.state.books[id].open.find(x=>x.symbol==='COIN2USDT');
 assert.deepEqual(ids.slice(0,3).map(id=>p(id).steps),[4,3,3]);
 // The same coin limit; the first entry is 4/16, 2/10 and 1/9 of it (its opening cost is in proportion).
 const c=id=>s.books[id].positions.find(x=>x.symbol==='COIN2USDT'),near=(x,y)=>assert.ok(Math.abs(x-y)<1e-6,`${x} / ${y}`);
 for(const id of ids.slice(1,3)){near(c(id).marginUSD,c('strict-4246').marginUSD);near(c(id).nextAddPrice,c('strict-4246').nextAddPrice)}
 near(c('strict-235').pnlUSD/c('strict-4246').pnlUSD,.8);near(c('strict-135').pnlUSD/c('strict-4246').pnlUSD,4/9);
 assert.ok(fs.existsSync(path.join(directory,'gate-ladder-trial.json')));
 assert.deepEqual(new GateStrategyTrial({directory,ladder:true}).status(),s);
 const main=make(directory);main.tick(pack(T+5000));
 const html=strategyHTML({...main.status(),ladder:s},T+6000);
 assert.match(html,/단타 추매 단계 비교[\s\S]*4·2·4·6 <small>실계좌 방식[\s\S]*2·3·5[\s\S]*1·3·5/);
});

test('ladder verdict: the rules fixed beforehand',async()=>{
 const {ladderVerdict,LADDER_RULES}=await import('../gate_strategy_trial.mjs'),D=86400000;
 const b=(profit,loss,mdd,worst,best,trades=300,deep=20)=>({profit,loss,mdd,worst,best,trades,deep});
 const make=(over={},days=30)=>({startedAt:T,asOf:T+days*D,books:{'strict-4246':b(1000,700,-8,-200,60),'strict-235':b(1100,600,-9,-210,60),'strict-135':b(900,650,-7,-190,60),
  'wide-4246':b(5000,4000,-15,-250,80),'wide-235':b(5200,4000,-16,-250,80),'wide-135':b(5000,3900,-15,-250,80),...over}});
 let v=ladderVerdict(make());assert.equal(v.state,'CHANGE');assert.equal(v.steps,'235');assert.equal(v.checks['135'].more,false);
 // Every rule on its own keeps the present shape.
 for(const [name,over] of Object.entries({profit:{'strict-4246':b(500,700,-8,-200,60),'strict-235':b(500,600,-8,-200,60)},pf:{'strict-235':b(1310,900,-9,-210,60)},
  mdd:{'strict-235':b(1100,600,-9.7,-210,60)},worst:{'strict-235':b(1100,600,-9,-221,60)},withoutWorst:{'strict-4246':b(1000,700,-8,-500,60)},
  withoutBest:{'strict-235':b(1100,600,-9,-210,400)},widePf:{'wide-235':b(5000,4100,-16,-250,80)},wideMdd:{'wide-235':b(5200,4000,-18.1,-250,80)}})){
  v=ladderVerdict(make(over));assert.equal(v.checks['235'][name],false,name);assert.notEqual(v.steps,'235',name);
 }
 // Too early, too few, and out of time.
 assert.equal(ladderVerdict(make({},20)).state,'WAIT');const few={'strict-4246':b(1000,700,-8,-200,60,59)};
 assert.equal(ladderVerdict(make(few,59)).state,'WAIT');assert.equal(ladderVerdict(make(few,60)).state,'KEEP');
 assert.equal(ladderVerdict(make({'wide-4246':b(5000,4000,-15,-250,80,300,14)},59)).state,'WAIT');
 const lose=b(500,700,-8,-200,60);assert.equal(ladderVerdict(make({'strict-4246':lose,'strict-235':lose,'strict-135':lose})).state,'ALL_LOSING');
 assert.equal(LADDER_RULES.strict.trades,60);assert.ok(Object.isFrozen(LADDER_RULES)&&Object.isFrozen(LADDER_RULES.strict));
});
test('ladder comparison: a file from before the run-long counts gets them from its trades',t=>{
 const directory=temp(t),a=new GateStrategyTrial({directory,ladder:true});a.tick(pack(T));a.tick(pack(T+5000,[{...sig(2,'LONG'),evidence:undefined,score:{score:82,breakdown:{rsiExtreme:0}},trend4h:'range',withTrend:null}]));
 const file=path.join(directory,'gate-ladder-trial.json'),saved=JSON.parse(fs.readFileSync(file,'utf8'));
 for(const x of Object.values(saved.books)){assert.deepEqual([x.deep,x.worst,x.best],[0,0,0]);delete x.deep;delete x.worst;delete x.best}
 fs.writeFileSync(file,JSON.stringify(saved));
 const s=new GateStrategyTrial({directory,ladder:true}).status();assert.equal(s.books['strict-4246'].deep,0);assert.equal(s.verdict.state,'WAIT');
 saved.books['wide-235'].trades=saved.books['wide-235'].entries=1;fs.writeFileSync(file,JSON.stringify(saved));assert.throws(()=>new GateStrategyTrial({directory,ladder:true}),/LADDER_COUNTS/);
 const main=make(directory);main.tick(pack(T+5000));
 assert.match(strategyHTML({...main.status(),ladder:s},T+6000),/판정까지 \(모두 채우거나 60일\): 실계좌 조건 0\/60건/);
 const cleanOnly=strategyHTML({enabled:true,ready:true,legacyRetired:true,stream:'LIVE',ladder:s,entry:null,seven:null,preparation:null},T+6000);
 assert.match(cleanOnly,/단타 추매 단계 비교/);
 assert.doesNotMatch(cleanOnly,/A · 간격과 숏 조건|7개 가상 전략/);
});
