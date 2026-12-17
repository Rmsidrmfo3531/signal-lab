import test from 'node:test';
import assert from 'node:assert/strict';
import {DAY,BAR,historyWindow} from '../gate_history.mjs';
import {makePrices,lastSettled,quoteContext,hoursFromBars,usableBars} from '../history_signals.mjs';
import {historyStream,adjustUnits,entryBudget,historyConfig,historyScore,runHistoryPortfolio} from '../history_portfolio.mjs';
import {blockBootstrap,checkHeldOut,freezeProfiles,chronologicalSplits,historyMetrics,historyVariants,minuteComparison,minuteStreams,matchedMinuteTape,precisionPolicies} from '../history_study.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {ladderReplayConfig,v8ComparisonConfig} from '../daily_backtest.mjs';

const gate=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
const base={...ladderReplayConfig(gate),maxTotalMarginPct:60};
const start=Date.parse('2026-08-31T15:00:00Z');
const asset={symbol:'BTCUSDT',lot:.001,minQty:.001,tick:.001};
function signal({symbol='BTCUSDT',time=start+BAR,price=100,score=80,d=1,bars=[],funding=[],lot=.001}={}){
 const rows=[];
 for(let k=-2;k<400;k++){
  const [o,h,l,c]=bars[k]??[price,price,price,price];
  if(o)rows.push([time+BAR*k,o,h,l,c,10,1000,5]);
 }
 const prices=makePrices(rows,time-2*BAR,time+400*BAR);
 const market={...prices,asset:{...asset,symbol,lot,minQty:lot},funding,zones:()=>[],trend:()=>null};
 return {market,at:time,i:2,symbol,direction:d>0?'LONG':'SHORT',d,score,points:{rsiExtreme:5},lev:10,atr:1,
  session:'ASIA',move:5,vol:5,rr:1,flow:0,turnover:100000,trend:d,btcTrend:d,rank:1};
}
const tape=(events,from=start,to=start+DAY)=>({events,from,to});
const cfg={feeBps:0,slipBps:0,fundingRate:0,delayAdverse:false,partialTrail:false};
const run=(s,c={},opts={})=>runHistoryPortfolio(tape([s]),base,{...cfg,...c},{fills:true,...opts});
const near=(a,b,err=1e-7)=>assert.ok(Math.abs(a-b)<err,a+' != '+b);
test('rejects malformed or duplicated prices, excludes synthetic volume-free delisting bars and unclosed observations',()=>{
 const rows=Array.from({length:13},(_,i)=>[i*BAR,100,100,99,100,20,2000,i===12?20:10]);
 assert.equal(hoursFromBars(rows).length,1);
 assert.deepEqual(quoteContext(rows,12*BAR),{turnover:2000,flow:0});
 assert.equal(usableBars([...rows,[13*BAR,100,100,100,100,0,0]],BAR,asset).length,13);
 assert.equal(usableBars(rows,BAR,{...asset,deliveryDate:11*BAR}).length,11);
 assert.throws(()=>usableBars([rows[0],[0,100,111,99,100,10,2000]],BAR,asset),/CONFLICT/);
 assert.equal(lastSettled([[0,.001],[BAR,.01]],BAR),.001);
 assert.equal(lastSettled([[0,.001]],DAY),null);
});
test('score weights are applied before eligibility, side-specific grade and lot sizing',()=>{
 const s=signal({score:76,d:-1});
 assert.equal(historyScore(s,{weights:{rsiExtreme:.5}}),73.5);
 assert.equal(run(s,{weights:{rsiExtreme:0}}).skips.SHORT_GRADE,1);
 assert.equal(run(s,{weights:{rsiExtreme:1}}).trades.length,1);
 assert.equal(run(signal({lot:10000})).skips.MIN_ORDER,1);
 assert.equal(run(signal({score:72}),{weights:{rsiExtreme:0}}).skips.SCORE,1);
});
test('only completed 5m bars delay adds, not the eventual close of the same bar',()=>{
 const x=signal({bars:[[100,100,96,96]]});
 const a=run(x,{delayAdverse:true,delayMinStep:2});
 assert.equal(a.trades[0].step,2);
 const b=signal({bars:[[100,100,96,96]]});
 b.market.o[1]=105;b.market.h[1]=105;b.market.c[1]=100;
 const r=run(b,{delayAdverse:true,delayMinStep:2});
 assert.equal(r.adds.ADVERSE,1);assert.equal(r.trades[0].step,1);
});
test('a gap through the stop closes the current size first, and ambiguous bars with no adds are adverse first',()=>{
 const g=run(signal({bars:[[100,100,100,100],[89,115,80,101]]}));
 assert.equal(g.trades[0].why,'STOP_GAP');assert.equal(g.trades[0].step,1);assert.equal(g.trades[0].fills.at(-1)[1],89);
 const r=run(signal({bars:[[100,110,90,105]]}),{maxStages:1});
 assert.equal(r.diag.ambiguousBar,1);assert.ok(r.net<0);
 const short=run(signal({bars:[[100,110,90,95]],d:-1}),{maxStages:1});
 assert.ok(short.net<0);
});
test('a stop is repriced after adding; a missing quote is never treated as a normal fill',()=>{
 const g=run(signal({bars:[[100,100,96,96],[96,97,93,94],[94,94,91,92],[92,93,80,89]]}));
 assert.equal(g.trades[0].step,4);assert.equal(g.trades[0].why,'FULL_STOP');
 near(g.trades[0].net,-g.trades[0].fills.slice(0,-1).reduce((s,[,p,q])=>s+p*q,0)*.075,.05);
 const hole=run(signal({bars:[[100,100,100,100],[0,0,0,0],[95,100,95,97]]}));
 assert.equal(hole.trades[0].why,'FIRST_QUOTE_AFTER_GAP');assert.equal(hole.trades[0].fills.at(-1)[1],95);
});
test('a tighter final stop already crossed at the last add cannot fill retroactively',()=>{
 const config={steps:[10,1],fullStepFinalLineRoePct:20};
 for(const d of [1,-1]){
  const touch=d>0?[100,100,96,96]:[100,104,100,104];
  const r=run(signal({d,bars:[touch]}),config);
  const trade=r.trades[0];
  assert.equal(trade.step,2);assert.equal(trade.why,'FULL_STOP');
  near(trade.fills.at(-1)[1],100-d*3);
  assert.equal(r.diag.crossedOnAdd,1);
  // Opening gaps can skip the add level without reaching the previous, wider stop.
  const gap=d>0?[95,96,94,95]:[105,106,104,105];
  const q=run(signal({d,bars:[[100,100,100,100],gap]}),{...config,slipBps:10});
  const last=q.trades[0].fills.at(-1);
  near(last[1],gap[0]*(1-d*.001));
  assert.equal(q.diag.crossedOnAdd,1);
 }
});
test('zone allocation conserves the original total, including the observed 2/2/8/2 path',()=>{
 assert.deepEqual(adjustUnits([2,2,4,6],2,2),[2,2,8,2]);
 assert.deepEqual(adjustUnits([2,2,4,6],2,1.5),[2,2,6,4]);
 assert.deepEqual(adjustUnits([2,2,4,6],2,1),[2,2,4,6]);
 const s=signal();const params={s,base:1700,room:1700,score:80,d:1,c:historyConfig(base,{coinRiskPct:2})};
 near(entryBudget(params).risk,34);
 const a=entryBudget({...params,c:historyConfig(base,{maxStages:1})});
 const b=entryBudget({...params,c:historyConfig(base)});
 near(a.total/b.total,2/14);
});
test('funding signed at actual settlement, break-even runner, fees and ledger reconcile',()=>{
 const t=start+BAR*2,rate=.001;
 const p=run(signal({funding:[[t,rate,100]]}));
 const s=run(signal({funding:[[t,rate,100]],d:-1}));
 assert.ok(s.funding<0&&p.funding>0);
 near(p.net,-p.funding);near(s.net,-s.funding);
 const a=run(signal({bars:[[100,103,99,102],[102,103,100,101]]}),{partialTrail:true,feeBps:6,breakEvenCost:true});
 assert.equal(a.trades[0].fills.length,3);
 near(a.net,a.trades[0].gross-a.fees-a.funding);
 near(a.trades[0].fills.reduce((s,x)=>s+x[2],0),0);
});
test('day pause includes unrealised losses; preserves exits and can block adds independently',()=>{
 const first=signal({bars:[[100,100,96,96],[96,97,93,95],[95,100,95,100]]});
 const later=signal({time:start+2*BAR,symbol:'OTHERUSDT'});
 const a=runHistoryPortfolio(tape([first,later]),base,{...cfg,dayLimit:.1,gateAdds:true});
 assert.equal(a.skips.DAY_PAUSE,1);assert.ok(a.adds.DAY_PAUSE>0);assert.ok(a.days[0].hard);assert.equal(a.trades.length,1);
 const b=runHistoryPortfolio(tape([first,later]),base,{...cfg,dayLimit:.1,gateAdds:false});
 assert.ok(b.trades[0].step>a.trades[0].step);
 assert.ok(b.trades[0].net!==a.trades[0].net);
});
test('unchanged positions, cooldown, balances and next-open orders across a shard boundary and KST midnight',()=>{
 const boundary=start+DAY;
 const a=signal({time:boundary-2*BAR,bars:[[100,100,98,99],[99,100,96,97],[97,101,95,100]]});
 const b=signal({time:boundary-BAR,symbol:'AAAUSDT'});
 const z=signal({time:boundary+BAR,symbol:'AAAUSDT'}),events=[a,b,z],end=boundary+DAY;
 for(const delayBars of [0,1]){
  const c={...cfg,delayBars,feeBps:5};
  const expected=runHistoryPortfolio(tape(events,start,end),base,c,{compound:true});
  const g=historyStream(base,c,{compound:true,until:end});g.next();g.next(tape([a,b],start,boundary));g.next(tape([z],boundary,end));
  const actual=g.next(null).value;
  assert.deepEqual(actual,expected);assert.equal(actual.days.length,2);
  assert.equal(actual.days[1].start,actual.days[0].close);assert.equal(actual.skips.SIGNAL_COOLDOWN,1);
 }
});
test('drawdown, day returns and compact aggregation match raw trade ledger; fixed size and compounding differ',()=>{
 const events=Array.from({length:12},(_,i)=>signal({time:start+(1+i*14)*BAR,bars:[[100,103,100,101]]}));
 const full=runHistoryPortfolio(tape(events),base,cfg);
 const compact=runHistoryPortfolio(tape(events),base,cfg,{summaryOnly:true});
 assert.deepEqual(historyMetrics(full),historyMetrics(compact));assert.equal(compact.trades.length,0);
 assert.ok(runHistoryPortfolio(tape(events),base,cfg,{compound:true}).net>full.net);
});
test('holdout cannot influence selection or rescue an unprofitable policy; full year, seed, and reference controls',()=>{
 const w=historyWindow(Date.UTC(2026,11,13)),splits=chronologicalSplits(w);
 assert.deepEqual(splits.map(x=>(x.to-x.from)/DAY),[219,73,73]);
 assert.throws(()=>chronologicalSplits({...w,from:w.from+DAY}),/YEAR/);
 assert.throws(()=>freezeProfiles([],'holdout'),/SELECTION/);
 const variants=historyVariants(base);
 assert.equal(new Set(variants.map(x=>x.id)).size,variants.length);
 for(const id of ['size50','size70','reference','rsi70','risk2','confirm5','v8'])assert.ok(variants.some(x=>x.id===id));
 const m={net:10,ret:1,trades:45,badData:0,activeDays:35,maxLossPct:-2,mddPct:-3,worstDayPct:-2,step4:4};
 const rows=[{id:'reference',train:m,validation:m,holdout:m},{id:'bad',train:{...m,ret:-1},validation:m,holdout:{...m,net:900}}];
 const shortlist=freezeProfiles(rows,'train'),lock=freezeProfiles(rows,'validation',shortlist);
 assert.equal(lock.defensive,'reference');
 assert.ok(checkHeldOut(rows[0],rows,{days:73}).reasons.includes('FEW_DEEP_EVENTS'));
 const days=[{ret:.1,net:10},{ret:-.2,net:-20}];
 const a=blockBootstrap(days,{capital:100,reps:100,horizon:20,block:2});
 assert.deepEqual(a,blockBootstrap(days,{capital:100,reps:100,horizon:20,block:2}));
 assert.equal(a.ruinPct,100);
});
test('minute execution uses only the completed minute, and conflicting OHLC does not enter either comparison',async()=>{
 const s=signal(),rows=Array.from({length:966},(_,i)=>[s.at+i*60000,100,100,100,100,1,100]);
 const r=await minuteComparison(tape([s]),base,async()=>rows,{all:true});
 assert.equal(r.stats.accepted,1);assert.equal(r.results['1m'].trades,1);assert.equal(r.results.confirm1.trades,0);
 rows[0][2]=102;
 const mismatch=await minuteComparison(tape([s]),base,async()=>rows,{all:true});
 assert.equal(mismatch.stats.disagree,1);assert.equal(mismatch.results['5m'].trades,0);
});

test('empty exchange minutes do not fill orders or force liquidation at the next open',async()=>{
 const s=signal();
 const rows=Array.from({length:966},(_,i)=>[s.at+i*60000,100,100,100,100,1,100]);
 rows[7][5]=0;rows[7][6]=0;
 const pair=await matchedMinuteTape(tape([s]),base,async()=>rows,{all:true});
 const c=precisionPolicies(base,{defensive:'coinRiskPct_3'});
 assert.equal(new Set(c.map(v=>v.id)).size,c.length);
 assert.ok(c.some(v=>v.id==='confirm1_coinRiskPct_3'));
 const ms=minuteStreams(base,start+DAY,{alternatives:c});
 ms.add(pair);
 const out=ms.finish();
 assert.equal(out.results['1m'].badData,0);
 assert.equal(out.results.exitAfterEmpty.badData,1);
 assert.equal(out.results.confirm1.trades,0);
 assert.equal(out.results['1m_18000_fixed'].trades,1);
 rows.splice(7,1);
 const bad=await matchedMinuteTape(tape([s]),base,async()=>rows,{all:true});
 assert.equal(bad.stats.incomplete,1);
 assert.equal(bad.m1.events.length+bad.m5.events.length,0);
});
test('Gate research charges the contract rate on every leg while keeping the live TP trigger and non-Gate control',()=>{
 const s=signal({bars:[[100,100,96,96],[96,105,96,103]]});
 s.market.asset.taker=.00075;
 const runAt=opts=>run(s,{feeBps:6,...opts});
 const ref=runAt({}),g=runAt({contractTaker:true}),twice=runAt({contractTaker:true,feeBps:12});
 const t=g.trades[0],notional=t.fills.reduce((n,[,px,q])=>n+px*Math.abs(q),0);
 assert.equal(t.step,2);assert.equal(t.why,'TP');
 assert.deepEqual(t.fills,ref.trades[0].fills);
 near(g.fees,.00075*notional);near(twice.fees,2*g.fees);near(ref.fees,.0006*notional);
 near(t.net,t.gross-g.fees);assert.ok(t.risk>ref.trades[0].risk);
 assert.equal(g.diag.contractRateTrades,1);
 for(const taker of [null,0,-.001,NaN,.5]){
  s.market.asset.taker=taker;
  const missed=runAt({contractTaker:true});
  near(missed.fees,ref.fees);assert.equal(missed.diag.fallbackRateTrades,1);
 }
});
test('two simultaneous Gate positions retain their own snapshot costs through partial profit and exits',()=>{
 const bars=[[100,103,99,102],[102,103,100,101]];
 const a=signal({bars}),b=signal({symbol:'OTHERUSDT',bars});
 a.market.asset.taker=.00075;b.market.asset.taker=.0005;
 const g=runHistoryPortfolio(tape([a,b]),base,{...cfg,contractTaker:true,feeBps:6,partialTrail:true},{fills:true});
 assert.equal(g.trades.length,2);
 for(const t of g.trades){
  const rate=t.symbol==='BTCUSDT'?.00075:.0005;
  assert.equal(t.fills.length,3);
  near(t.fee,t.fills.reduce((n,[,px,q])=>n+px*Math.abs(q)*rate,0));
 }
 near(g.net,g.trades.reduce((n,t)=>n+t.net,0));
});

test('annual and minute v8 packages match the daily Gate comparison without overriding account limits',()=>{
 for(const p of [historyVariants(base),precisionPolicies(base)]){
  const change=p.find(q=>q.id==='v8').change;
  for(const config of [base,{...base,maxOpen:1,trailPct:.7,shortMinMovePct:0,steps:[5,5]}]){
   assert.deepEqual({...config,...change,name:'v8'},v8ComparisonConfig(config));
  }
  assert.equal(change.trailPct,.4);
 }
});

test('paper day stop books a closed loss and never blocks a protective exit',()=>{
 const bars=[[100,100,80,82]];
 const first=signal({bars}),next=signal({time:start+5*BAR,symbol:'ETHUSDT'});
 const r=runHistoryPortfolio(tape([first,next]),base,{...cfg,paperDayStop:true,dailyRealizedLossPct:0.01});
 assert.equal(r.days[0].hard,true);assert.equal(r.skips.DAY_PAUSE,1);
 assert.equal(r.trades.length,1);assert.ok(r.trades[0].net<0);
});
