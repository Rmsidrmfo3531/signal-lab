import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
 GateUniverseShadow,buildShadowUniverses,estimateOrderbookCost,SHADOW_LIVE_RULES
} from '../gate_universe_shadow.mjs';

test('Read-only isolation: gate_universe_shadow.mjs has zero order/trade API references and strips non-readonly methods',()=>{
 const src=fs.readFileSync(new URL('../gate_universe_shadow.mjs',import.meta.url),'utf8');
 for(const forbidden of ['placeOrder','cancelOrder','GateTradeClient','GATE_API_KEY','GATE_API_SECRET','setLeverage','closePosition']){
  assert.doesNotMatch(src,new RegExp(`\\b${forbidden}\\b`),`forbidden token found: ${forbidden}`);
 }
 let called=false;
 const shadow=new GateUniverseShadow({
  market:{contracts:async()=>[],tickers:async()=>[],klines:async()=>[],book:async()=>null,placeOrder:()=>{called=true}},
 });
 assert.equal(shadow.market.placeOrder,undefined);
 assert.equal(called,false);
});

test('buildShadowUniverses applies normalizeGateContract (excludes TradFi), pre-merge 24h rank, and A / C50 / D rules accurately',()=>{
 const contracts=[];
 const tickers=[];
 // 180 eligible crypto coins: ranks 1..120 >= $600k, ranks 121..140 = $550k (>=500k), ranks 141..180 = $250k (<500k)
 for(let i=1;i<=180;i++){
  const name=`C${i}_USDT`;
  contracts.push({name,in_delisting:false,quanto_multiplier:'1',order_price_round:'0.001',order_size_min:1,mark_price:'10'});
  const qv=i<=120?1_000_000+(120-i)*10_000:(i<=140?550_000:250_000);
  tickers.push({contract:name,volume_24h_settle:String(qv),last:'10',highest_bid:'9.998',lowest_ask:'10.002'});
 }
 // Add a huge-volume TradFi contract (should be excluded!)
 contracts.push({name:'XAU_USDT',contract_type:'tradfi',in_delisting:false,quanto_multiplier:'1',order_price_round:'0.01',order_size_min:1,mark_price:'2500'});
 tickers.push({contract:'XAU_USDT',volume_24h_settle:'500000000',last:'2500',highest_bid:'2499.5',lowest_ask:'2500.5'});
 // Add watchlist coin ranked 175 (<500k) -> still kept in A, C50, D as non-tail
 contracts.push({name:'AKE_USDT',in_delisting:false,quanto_multiplier:'1',order_price_round:'0.001',order_size_min:1,mark_price:'1'});
 tickers.push({contract:'AKE_USDT',volume_24h_settle:'100000',last:'1',highest_bid:'0.999',lowest_ask:'1.001'});

 const u=buildShadowUniverses(contracts,tickers,{watchlist:['AKEUSDT']});
 assert.equal(u.eligibleTotal,181,'XAU_USDT excluded as TradFi');
 assert.equal(u.byCond.A.eligibleCount,121,'A = 120 + AKEUSDT watchlist');
 assert.equal(u.byCond.A.addedCount,0);
 assert.equal(u.byCond.C50.eligibleCount,141,'C50 = 120 + 20 (>=500k) + AKEUSDT');
 assert.equal(u.byCond.C50.addedCount,20);
 assert.equal(u.byCond.C50.zeroAdded,false);
 assert.equal(u.byCond.D.eligibleCount,181,'D = all 180 + AKEUSDT');
 assert.equal(u.byCond.D.addedCount,60);
});

test('estimateOrderbookCost matches bot mid-price spread formula, walks book depth, and reports missing quotes',()=>{
 const missing=estimateOrderbookCost(null,'BUY',1000);
 assert.equal(missing.missing,true);
 assert.equal(missing.ok,false);

 const book={
  bid:100,ask:100.1,
  asks:[[100.1,5],[100.2,10],[100.5,20]], // $500.5 at 100.1, $1002 at 100.2 (within 25bp of 100.05 -> 100.30)
  bids:[[100,5],[99.9,10]],
 };
 const c=estimateOrderbookCost(book,'BUY',1000);
 assert.equal(c.ok,true);
 assert.equal(c.mid,100.05);
 // (100.1 - 100) / 100.05 * 10000 = 9.9950 bps
 assert.ok(Math.abs(c.spreadBps-9.995)<0.01);
 assert.ok(c.depth25bpUSD>1500);
 // 500.5 @ 100.1 + 499.5 @ 100.2 -> vwap ~ 100.15 -> ~10bp above mid 100.05
 assert.ok(c.estSlipBps>9&&c.estSlipBps<11);
 assert.ok(c.estSlipUSD>0.9&&c.estSlipUSD<1.1);
});

test('GateUniverseShadow yields when isLiveBusy is true and tracks loadImpact + full lifecycle across A / C50 / D',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gate-shadow-'));
 try{
  let t=Date.parse('2026-12-18T14:00:45+09:00');
  let liveBusy=true;
  let markPx=100;
  let spreadHalf=0.04; // 8 bps

  const contracts=[],tickers=[];
  for(let i=1;i<=160;i++){
   const name=`T${i}_USDT`;
   contracts.push({name,in_delisting:false,quanto_multiplier:'1',order_price_round:'0.01',order_size_min:1,mark_price:'100'});
   const qv=i<=120?1_500_000-i*5000:(i<=135?600_000:250_000);
   tickers.push({contract:name,volume_24h_settle:String(qv),last:'100',highest_bid:'99.96',lowest_ask:'100.04'});
  }

  const shadow=new GateUniverseShadow({
   directory:dir,capitalUSD:6800,watchlist:[],
   isLiveBusy:()=>liveBusy,
   liveLastScan:()=>({bucket:Math.floor(t/300000),durationMs:2400}),
   now:()=>t,
   market:{
    contracts:async()=>contracts,
    tickers:async()=>tickers,
    klines:async()=>[],
    book:async()=>({bid:markPx-spreadHalf,ask:markPx+spreadHalf,asks:[[markPx+spreadHalf,100]],bids:[[markPx-spreadHalf,100]]}),
   },
   log:()=>{},
  });

  // 1. When live is busy, shadow defers cleanly without hitting market
  const skipped=await shadow.scan();
  assert.equal(skipped.skipped,'LIVE_BUSY');
  assert.equal(shadow.status().loadImpact.yieldedToLive,1);

  // 2. When live is idle, shadow refreshes universe & records slot observations
  liveBusy=false;
  const res=await shadow.scan();
  assert.equal(res.ok,true);
  const st1=shadow.status();
  assert.equal(st1.readOnly,true);
  assert.equal(st1.books.A.universeObs.avgEligible,120);
  assert.equal(st1.books.C50.universeObs.avgEligible,135);
  assert.equal(st1.books.D.universeObs.avgEligible,160);
  assert.equal(st1.rules.shortSizeMult,0.5);
  assert.equal(st1.rules.spacingMinPct,3);
  assert.deepEqual(st1.rules.steps,[4,2,4,6]);

  // 3. Inject an open position in C50 and test ladder add (-3%) -> partial TP (+0.8%) -> runner trail (-0.3%)
  const bC50=shadow.store.books.C50;
  bC50.open.push({
   key:'T130USDT|LONG|1',symbol:'T130USDT',direction:'LONG',isTail:true,rank:130,
   openedAt:t,barAt:t-45000,score:82,grade:'A',
   entry:100,avg:100,mark:100,qty:10,marginUSD:100,unitMarginUSD:25,
   steps:1,tpPrice:101.0,nextAddPx:97.0,runner:null,
   feeUSD:0.75,estSlipUSD:0.4,partialNetUSD:0,unrealizedUSD:0,worstUnrealUSD:0,
   entrySpreadBps:8,entryDepth25bpUSD:10000,latencyMs:45000,
  });
  // Drop to 96.5 -> triggers step 2 add + intraday unrealized MDD
  t+=15_000;markPx=96.5;
  await shadow.reconcile();
  assert.equal(bC50.open[0].steps,2,'step 2 ladder add executed');
  assert.ok(bC50.addCostUSD>0,'add cost recorded');
  assert.ok(bC50.intradayMddPct<0,'intraday unrealized MDD recorded');

  // Rally to 102.0 -> triggers 20% partial TP & activates runner
  t+=15_000;markPx=102.0;
  await shadow.reconcile();
  assert.ok(bC50.open[0].runner,'runner activated after partial TP');
  assert.ok(bC50.open[0].partialNetUSD>0);

  // Rally further to 105.0 (peak) then pull back 0.4% to 104.5 -> triggers RUNNER_TRAIL exit
  t+=15_000;markPx=105.0;
  await shadow.reconcile();
  t+=15_000;markPx=104.5;
  await shadow.reconcile();
  assert.equal(bC50.open.length,0,'position closed by RUNNER_TRAIL');
  assert.equal(bC50.trades,1);
  assert.equal(bC50.closed[0].reason,'RUNNER_TRAIL');
  assert.ok(bC50.realizedUSD>0);
  assert.ok(bC50.exitCostUSD>0);
  assert.ok(Object.keys(bC50.byDay).length===1);
 }finally{
  fs.rmSync(dir,{recursive:true,force:true});
 }
});

test('server.mjs wires GateUniverseShadow read-only off-phase (+45s) and exposes GET /api/shadow/gate/universe',()=>{
 const srv=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(srv,/import \{GateUniverseShadow\} from '\.\/gate_universe_shadow\.mjs'/);
 assert.match(srv,/pathname==='\/api\/shadow\/gate\/universe'&&req\.method==='GET'/);
 assert.match(srv,/gateUniverseShadow\.scan\(\)[\s\S]{0,120}offsetMs:45_000/);
 // Shadow never receives gateTrade or gateAdapter
 const block=srv.slice(srv.indexOf('new GateUniverseShadow('),srv.indexOf('new GateUniverseShadow(')+700);
 assert.doesNotMatch(block,/gateTrade|gateAdapter|placeOrder|cancelOrder/);
});
