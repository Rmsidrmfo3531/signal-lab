// 고래-개미 포지션 괴리 숏 (S1 기록용 가상 장부): pure rules (gate_crowd.mjs),
// recording ledger & snapshot archiver (gate_crowd_paper.mjs), and UI (public/gate_crowd_ui.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
 CROWD_BAR as BAR,CROWD_DAY as DAY,CROWD_RULES,
 crowdDayStart,crowdDayIndex,crowdExpectedRowSec,crowdScore,crowdVerifySnapshot,
 crowdBookPrice,crowdPlan,crowdRandomPlan,crowdStats,
} from '../gate_crowd.mjs';
import {GateCrowdPaper,crowdStatsReader,CROWD_SNAPSHOT_DIR} from '../gate_crowd_paper.mjs';
import {crowdPaperHTML} from '../public/gate_crowd_ui.js';

const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'gate-crowd-'));
const DAY0=Date.UTC(2026,11,26); // 2026-12-26 00:00 UTC
const bar=(t,o,h,l,c,q=1e6)=>[t,o,h,l,c,1,t+BAR-1,q];
const flatBars=(from,to,price=100,range=2,q=1e6)=>{
 const out=[];for(let t=from;t<to;t+=BAR)out.push(bar(t,price,price+range/2,price-range/2,price,q));return out;
};
const statRow=(timeSec,{oi=5e5,lsrA=2.0,topS=1.0,users=100,mark=100}={})=>({
 time:timeSec,open_interest_usd:oi,long_liq_usd:1000,short_liq_usd:500,
 lsr_account:lsrA,lsr_taker:1.1,top_lsr_account:1.2,top_lsr_size:topS,
 long_users:Math.round(users*0.6),short_users:Math.round(users*0.4),
 mark_price:mark,last_funding_rate:0.0002,
});

function buildFixture({nCoins=40,clockStart=DAY0+10*60_000,stale=false,mismatch=false,btcShock=false,delistSym=null,stopSym=null}={}){
 const clock={now:clockStart};
 const syms=['BTCUSDT',...Array.from({length:nCoins},(_,i)=>`C${String(i).padStart(2,'0')}USDT`)];
 const contracts=new Map();
 for(const sym of syms){
  contracts.set(sym,{
   symbol:sym,tradable:sym!==delistSym,tradfi:false,contractSizeBase:'1',contractStep:'1',minContracts:1,
   raw:{name:sym.replace('USDT','_USDT'),in_delisting:sym===delistSym,status:'live',create_time:1700000000},
  });
 }
 // Add an extra small contract outside stage-1 to verify Stage-2 full-universe archival
 contracts.set('TINYUSDT',{
  symbol:'TINYUSDT',tradable:true,tradfi:false,contractSizeBase:'1',contractStep:'1',minContracts:1,
  raw:{name:'TINY_USDT',in_delisting:false,status:'live',create_time:1700000000},
 });

 const priceOf=new Map(syms.map((s,i)=>[s,s==='BTCUSDT'?100000:100+i*0.1]));
 const statsCalls=new Map();
 const market={
  order:()=>{throw Error('NEVER_CALL_ORDER')},
  contracts:async()=>contracts,
  tickers:async()=>[...contracts.keys()].map((sym,idx)=>{
   const px=priceOf.get(sym)??10;
   return {contract:sym.replace('USDT','_USDT'),mark_price:String(px),last:String(px),funding_rate:'0.0002',
    volume_24h_settle:sym==='TINYUSDT'?'50000':String(10_000_000-idx*10_000),highest_bid:String(px*0.9995),lowest_ask:String(px*1.0005)};
  }),
  klines:async(sym,interval,limit)=>{
   const curBar=Math.floor(clock.now/BAR)*BAR;
   const px=priceOf.get(sym)??100;
   const rows=[];
   const count=Math.max(limit,210);
   for(let k=count;k>=0;k--){
    const t=curBar-k*BAR;
    // Slight deterministic variation so BTC std > 0; inject +2σ BTC shock if requested
    let close=px*(1+((k%5)-2)*0.001);
    let open=close;
    let high=close*1.01,low=close*0.99;
    if(sym==='BTCUSDT'&&btcShock&&t===curBar-BAR){close=open*1.08;high=close*1.01}
    // Lower index coins have slightly stronger price trend so W1 picks high-index weak coins while S1 picks low-index crowded coins!
    if(sym!=='BTCUSDT'&&sym!=='TINYUSDT'){
     const idx=Number(sym.slice(1,3));
     if(idx>=30&&k<20){close=px*(1-0.015*(20-k)/20);open=close;high=close*1.01;low=close*0.99}
    }
    rows.push(bar(t,open,high,low,close,sym==='TINYUSDT'?10000:2e6));
   }
   return rows.slice(-limit);
  },
  markKlines:async(sym,interval,limit)=>{
   const curBar=Math.floor(clock.now/BAR)*BAR;
   const px=priceOf.get(sym)??100;
   const rows=flatBars(curBar-limit*BAR,curBar+BAR,px,px*0.01);
   if(sym===stopSym){rows[rows.length-1]=[curBar,px,px*1.25,px,px*1.22,1,curBar+BAR-1,1e6]}
   return rows;
  },
  funding:async(sym)=>[
   // Entry-bar funding (must be skipped!) + post-entry funding (must be applied!)
   {t:DAY0,rate:0.05},
   {t:DAY0+8*3_600_000,rate:0.001},
  ],
  book:async(sym)=>{
   const px=priceOf.get(sym)??100;
   // Realistic bid/ask around px (with slight spread & depth)
   return {
    ok:true,bid:px*0.999,ask:px*1.001,
    bids:[[px*0.999,500],[px*0.998,5000]],
    asks:[[px*1.001,500],[px*1.002,5000]],
   };
  },
  contractStats:async(contract)=>{
   const sym=contract.replace('_USDT','USDT');
   const n=(statsCalls.get(sym)??0)+1;
   statsCalls.set(sym,n);
   const dayStart=crowdDayStart(clock.now),expSec=crowdExpectedRowSec(dayStart);
   const px=priceOf.get(sym)??100;
   const idx=sym.startsWith('C')?Number(sym.slice(1,3)):20;
   // Lower idx => lower score (more retail long / whale short) -> picked first by S1!
   const topS=0.5+idx*0.05,lsrA=3.0;
   const markPx=stale?px*0.95:px*1.0005;
   const lsrVal=mismatch&&n===2&&idx===0?lsrA*1.5:lsrA;
   return [
    statRow(expSec-86400,{lsrA,topS,mark:px*0.96}),
    statRow(expSec,{lsrA:lsrVal,topS,mark:markPx}),
    statRow(dayStart/1000,{lsrA:9.9,topS:0.1,mark:px*1.02}), // in-progress row: MUST NEVER BE USED!
   ];
  },
 };
 return {clock,market,contracts,priceOf,statsCalls};
}

test('pure rules: crowdScore, two-pass median-mark verification (0.3% median, 1% coin outlier), directional book pricing, and crowdPlan',()=>{
 assert.ok(crowdScore({topSize:0.5,lsrAccount:2.0})<0);
 assert.equal(crowdScore({topSize:0,lsrAccount:2.0}),null);

 const expSec=crowdExpectedRowSec(DAY0);
 const pass1=new Map(),pass2=new Map(),closes=new Map();
 for(let i=0;i<35;i++){
  const sym=`T${i}USDT`;closes.set(sym,100);
  // Coin 0 is a 2% mark outlier -> excluded individually while median stays < 0.3%!
  const mk=i===0?102:100.1;
  pass1.set(sym,[statRow(expSec,{mark:mk})]);
  pass2.set(sym,[statRow(expSec,{mark:mk})]);
 }
 const ok=crowdVerifySnapshot({pass1,pass2,expectedDaySec:expSec,closesBySymbol:closes});
 assert.equal(ok.ok,true);
 assert.equal(ok.excludedMarkCoins.length,1);
 assert.equal(ok.excludedMarkCoins[0].symbol,'T0USDT');
 assert.equal(ok.rows.has('T0USDT'),false);
 assert.equal(ok.rows.size,34);

 // Stale day-old mark where 5% of coins happen to be within 0.3% MUST STILL FAIL cross-sectional median check!
 const stale1=new Map(),stale2=new Map();
 for(let i=0;i<35;i++){
  const sym=`T${i}USDT`;
  const mk=i<2?100.1:95.0; // 2 coins fooled individually, 33 coins stale by 5%
  stale1.set(sym,[statRow(expSec,{mark:mk})]);
  stale2.set(sym,[statRow(expSec,{mark:mk})]);
 }
 const badStale=crowdVerifySnapshot({pass1:stale1,pass2:stale2,expectedDaySec:expSec,closesBySymbol:closes});
 assert.equal(badStale.ok,false);assert.equal(badStale.reason,'MARK_MEDIAN_STALE');

 // Pass1 !== Pass2 mismatch MUST FAIL
 pass2.set('T5USDT',[statRow(expSec,{mark:100.1,lsrA:3.5})]);
 const badFlip=crowdVerifySnapshot({pass1,pass2,expectedDaySec:expSec,closesBySymbol:closes});
 assert.equal(badFlip.ok,false);assert.equal(badFlip.reason,'PASS_MISMATCH');

 // Directional book pricing: SELL hits bids, BUY hits asks, VWAP consumes depth
 const book={bids:[[99,1],[98,10]],asks:[[101,1],[102,10]]};
 const sellQ=crowdBookPrice(book,'SELL',197);
 assert.equal(sellQ.best,99);assert.ok(sellQ.vwap<99&&sellQ.vwap>98);
 const buyQ=crowdBookPrice(book,'BUY',203);
 assert.equal(buyQ.best,101);assert.ok(buyQ.vwap>101&&buyQ.vwap<102);

 // crowdPlan: excludes BTC, enforces $2M/day, $200K OI, 50 users, excludes W1 symbols, fixed-seed random determinism
 const cands=Array.from({length:30},(_,i)=>({symbol:`A${i}USDT`,day:3e6-i*1000,atrPct:0.025,oiUSD:5e5,users:80,lsrAccount:2,topSize:0.5+i*0.05,score:Math.log((0.5+i*0.05)/2)}));
 const pl=crowdPlan(cands,new Set(['A25USDT']),{excludeSymbols:new Set(['A0USDT'])});
 assert.deepEqual(pl.exits,['A25USDT']);
 assert.equal(pl.wants[0],'A1USDT','A0USDT excluded by skipW1');
 const r1=crowdRandomPlan({eligible:pl.eligible,seed:42,targetCount:10});
 const r2=crowdRandomPlan({eligible:pl.eligible,seed:42,targetCount:10});
 assert.deepEqual(r1.wants,r2.wants,'deterministic PRNG with fixed seed');
});

test('GateCrowdPaper: public-only sandbox, 00:10/00:12 two-pass execution, 3-phase split, directional bid/ask fills, 100 randoms, and full-universe .json.gz snapshot',async()=>{
 const dir=tmp(),f=buildFixture({nCoins:40});
 const p=new GateCrowdPaper({directory:dir,market:f.market,confirmGapMs:0,retryStepMs:300_000,now:()=>f.clock.now,sleep:async ms=>{f.clock.now+=ms}});
 // Verify private/order methods were stripped
 assert.equal('order' in p.market,false);
 assert.equal(p.status().paperOnly,true);

 await p.tick();
 const st=p.status();
 assert.equal(st.dayCounts.ok,1);
 assert.equal(st.dayCounts.snapshots,1);
 assert.equal(st.main.open.length,10,'active phase opened 10 shorts');
 assert.equal(st.noW1.open.length,10,'noW1 opened 10 shorts excluding pure W1 holdings');
 assert.ok(st.w1RuleHeld.length>0,'pure gate_weak.mjs held set tracked independently');
 assert.ok(st.noW1.open.every(pos=>!st.w1RuleHeld.includes(pos.symbol)),'S1_NoW1 excludes pure W1 coins');
 assert.ok(st.main.btcUSD>0,'BTC long hedge matched');
 // Only 1 of 3 sleeves active on day 0 (+0/+1/+2 phase split)
 const activePhase=crowdDayIndex(DAY0)%3;
 assert.equal(st.main.sleeves[activePhase].open,10);
 assert.equal(st.main.sleeves[(activePhase+1)%3].open,0);
 assert.equal(st.main.sleeves[(activePhase+2)%3].open,0);
 // Directional bid fill + slipVsOpenBps recorded
 assert.ok(st.main.open.every(pos=>pos.entry<f.priceOf.get(pos.symbol)&&Number.isFinite(pos.slipVsOpenBps)));
 // 100 fixed-seed random controls recorded
 assert.equal(st.randomControl.trials,100);
 assert.ok(Number.isFinite(st.randomControl.medianUSD));

 // Daily raw snapshot archived in separate gzipped file (including Stage-2 TINY_USDT!)
 const snapPath=path.join(dir,CROWD_SNAPSHOT_DIR,'2026-12-26.json.gz');
 assert.equal(fs.existsSync(snapPath),true);
 const snap=JSON.parse(zlib.gunzipSync(fs.readFileSync(snapPath)).toString('utf8'));
 assert.equal(snap.status,'OK');
 assert.ok(Array.isArray(snap.contractStats.TINY_USDT),'Stage-2 archived small contracts outside canary');
 assert.ok(snap.contracts.some(c=>c.name==='TINY_USDT'&&c.in_delisting===false));
 assert.ok(snap.books.BTC_USDT?.bid>0);

 // UI renders cleanly without errors
 const html=crowdPaperHTML(st);
 assert.match(html,/고래-개미 괴리 숏/);
 assert.match(html,/무작위 숏 100벌/);
 assert.match(html,/1일 저장/);
});

test('GateCrowdPaper: stale API retries every 5m until 00:40 -> API_STALE_SKIP; boot after 00:40 -> SERVER_DOWN (both still archive raw snapshot)',async()=>{
 // Case 1: stale mark fails verification, retries at +5m, gives up at 00:40 -> API_STALE_SKIP
 const dir1=tmp(),f1=buildFixture({nCoins:35,stale:true});
 const p1=new GateCrowdPaper({directory:dir1,market:f1.market,confirmGapMs:0,retryStepMs:300_000,now:()=>f1.clock.now,sleep:async()=>{}});
 await p1.tick();
 assert.equal(p1.status().days.length,0,'retrying before 00:40');
 f1.clock.now=DAY0+16*60_000;await p1.tick();
 assert.equal(p1.state.today.attempts,2);
 f1.clock.now=DAY0+41*60_000;await p1.tick();
 assert.equal(p1.status().days[0].status,'API_STALE_SKIP');
 assert.equal(p1.status().dayCounts.apiStaleSkip,1);
 assert.equal(p1.status().dayCounts.snapshots,1,'still saves raw snapshot for forensics');

 // Case 2: server booted at 01:00 UTC (missed 00:10~00:40 window) -> SERVER_DOWN
 const dir2=tmp(),f2=buildFixture({nCoins:35,clockStart:DAY0+60*60_000});
 const p2=new GateCrowdPaper({directory:dir2,market:f2.market,confirmGapMs:0,now:()=>f2.clock.now,sleep:async()=>{}});
 await p2.tick();
 assert.equal(p2.status().days[0].status,'SERVER_DOWN');
 assert.equal(p2.status().dayCounts.serverDown,1);
 assert.equal(p2.status().dayCounts.snapshots,1,'still archives raw snapshot on late boot');
});

test('GateCrowdPaper: intraday +20% mark stop-loss, entry-bar funding skip, in_delisting close, and BTC rest rule (가) waits for next scheduled phase',async()=>{
 const dir=tmp(),f=buildFixture({nCoins:40});
 const p=new GateCrowdPaper({directory:dir,market:f.market,confirmGapMs:0,now:()=>f.clock.now,sleep:async()=>{}});
 await p.tick();
 const openSym0=p.status().main.open[0].symbol;
 const openSym1=p.status().main.open[1].symbol;

 // Advance 8 hours: entry-bar funding (t === DAY0) skipped, post-entry funding (t === DAY0+8h) credited (+positive!)
 f.clock.now=DAY0+9*3_600_000;
 // Trigger +20% mark stop on openSym0 and in_delisting on openSym1
 const origMark=f.market.markKlines;
 f.market.markKlines=async(sym,iv,lim)=>{
  if(sym===openSym0){const b=Math.floor(f.clock.now/BAR)*BAR;return [bar(b,100,130,100,125)]}
  return origMark(sym,iv,lim);
 };
 f.contracts.get(openSym1).raw.in_delisting=true;
 await p.tick();
 const closed=p.status().main.closed;
 const stopTrade=closed.find(t=>t.symbol===openSym0&&t.reason==='STOP');
 const delistTrade=closed.find(t=>t.symbol===openSym1&&t.reason==='DELISTING');
 assert.ok(stopTrade,'+20% mark stop triggered');
 assert.ok(delistTrade,'in_delisting forced close triggered');
 assert.ok(stopTrade.fundingUSD>0&&stopTrade.fundingUSD<1,'applied +8h funding only, skipped huge 5% entry-bar funding');

 // Trigger BTC +2σ shock rest -> flattens all sleeves; after 48h rest ends, rule (가) waits for each sleeve's scheduled phase
 const fRest=buildFixture({nCoins:40,btcShock:true,clockStart:DAY0+12*3_600_000});
 p.market.klines=fRest.market.klines;
 f.clock.now=DAY0+12*3_600_000+120_000;
 await p.tick();
 assert.equal(p.status().resting,true);
 assert.equal(p.status().main.open.length,0,'all shorts flattened on BTC shock');
 assert.equal(p.status().main.btcUSD,0,'BTC hedge flattened on BTC shock');

 // Jump past 48h rest (to DAY0+2d+12h, NOT 00:10 check): resting clears, rule (가) MUST NOT re-enter immediately!
 const fCalm=buildFixture({nCoins:40,btcShock:false,clockStart:DAY0+3*DAY+12*3_600_000});
 p.market.klines=fCalm.market.klines;
 f.clock.now=DAY0+3*DAY+12*3_600_000;
 await p.tick();
 assert.equal(p.status().resting,false);
 assert.equal(p.status().main.open.length,0,'rule (가): waits for next scheduled 3-day check, never re-enters mid-day');
});

test('Gate normalizeBook CONTRACT levels, crowdStatsReader public-GET-only, and read-only crowdPaperHTML UI',async()=>{
 // Gate normalizeBook shape: {bid, ask, levels: {bids: [[px, contracts]], asks: [[px, contracts]], sizeUnit: 'CONTRACT'}}
 // With quanto_multiplier = 0.0001 BTC/contract at $100,000, 1 contract = $10 notional.
 const normBook={
  bid:100_000,ask:100_010,
  levels:{
   bids:[[100_000,10],[99_900,10]], // $100 + $99.90 = $199.90 depth
   asks:[[100_010,10],[100_110,10]],
   sizeUnit:'CONTRACT',
  },
 };
 const q=crowdBookPrice(normBook,'SELL',150,{sizeMultiplier:0.0001});
 assert.equal(q.best,100_000);
 assert.ok(q.vwap<100_000&&q.vwap>99_900,'walks into 2nd bid level using contract multiplier');
 assert.ok(Math.abs(q.depthUSD-199.9)<0.2,'depthUSD applies quanto_multiplier');

 // crowdStatsReader: strictly public GET to /api/v4/futures/usdt/contract_stats with zero auth headers
 const seen=[];
 const reader=crowdStatsReader({gapMs:0,fetcher:async(url,opts)=>{
  seen.push({url,opts});
  return {ok:true,status:200,json:async()=>[statRow(DAY0/1000)]};
 }});
 const rows=await reader('BTC_USDT',{interval:'1d',limit:3});
 assert.equal(rows.length,1);
 assert.equal(seen.length,1);
 assert.ok(seen[0].url.startsWith('https://api.gateio.ws/api/v4/futures/usdt/contract_stats?'));
 assert.equal(seen[0].opts.method,'GET');
 assert.equal(seen[0].opts.headers?.KEY,undefined);
 assert.equal(seen[0].opts.headers?.SIGN,undefined);

 // Read-only UI renders all sections without any live arm/order buttons
 const dir=tmp(),f=buildFixture({nCoins:40});
 const p=new GateCrowdPaper({directory:dir,market:f.market,confirmGapMs:0,now:()=>f.clock.now,sleep:async()=>{}});
 await p.tick();
 const html=crowdPaperHTML(p.status());
 assert.ok(html.includes('실제 주문은 절대 나가지 않습니다'));
 assert.ok(html.includes('S1_Main'));
 assert.ok(html.includes('S1_NoW1'));
 assert.ok(html.includes('무작위 숏 100벌'));
 assert.ok(!html.includes('/arm')&&!html.includes('<button'),'strictly read-only UI with zero order/arm buttons');
});
