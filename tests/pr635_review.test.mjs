// Regression checks for Signal Lab PR #635 (34ff321). Run in tests/ via node --test tests/pr635_review.test.mjs
// Uses synthetic candles and public quote fixtures. No network, no files, no trading client.
import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeBook} from '../venue_market_data.mjs';
import {GateUniverseShadow,estimateOrderbookCost} from '../gate_universe_shadow.mjs';
import {detectScalpReversal} from '../scalp_reversal.mjs';
import {ladderHoldDeadline} from '../scalp_ladder.mjs';
const I=300000, min=60000;
const candle=(i,t,price=100.3)=>[t+(i-60)*I,price,price+.1,price-.1,price,500,t+(i-59)*I-1];
function quote(t,bid=99.99,ask=100.01,qty=1000){
 return normalizeBook('GATEIO',{current:t/1000,bids:[{p:bid,s:qty}],asks:[{p:ask,s:qty}]},{now:t,receivedAt:t});
}
function setup({valid=true,n=1}={}){
 const bar=Math.floor(Date.now()/I)*I;
 const x={t:bar+45000,bid:99.99,ask:100.01,seen:new Set(),last:100,missing:false};
 x.bars=Array.from({length:60},(_,i)=>candle(i,bar));
 x.bars[56][2]=106;
 x.bars[58][3]=valid?100.2:99.1;
 x.bars[59][3]=valid?99.1:99.99;
 x.bars[59][4]=100;x.bars[59][5]=5000;
 x.det=detectScalpReversal(x.bars,{now:x.t});
 const contracts=Array.from({length:n},(_,i)=>({name:'T'+(i+1)+'_USDT',in_delisting:false,quanto_multiplier:'1',order_price_round:'0.01',order_size_min:1,mark_price:'100'}));
 const market={
  contracts:async()=>contracts,
  tickers:async()=>contracts.map(({name},i)=>({contract:name,volume_24h_settle:2000000-i*1000,last:i===120?x.last:100})),
  klines:async(sym,interval)=>{
   if(interval==='4h')return Array.from({length:60},(_,i)=>candle(i,bar,100+i));
   x.seen.add(sym);return n===1?x.bars:[];
  },
  book:async()=>x.missing?null:quote(x.t,x.bid,x.ask)
 };
 x.runner=new GateUniverseShadow({now:()=>x.t,capitalUSD:6800,market,watchlist:[]});
 x.a=x.runner.store.books.A;
 x.tick=async(minutes,px,half=.01)=>{x.t=bar+45000+minutes*min;x.bid=px-half;x.ask=px+half;await x.runner.reconcile()};
 return x;
}
async function entered(){
 const x=setup();
 assert.equal(x.det.ok,true);await x.runner.scan();assert.equal(x.a.open.length,1);return x;
}
test('control: valid closed candle can open a shadow position in A, C50 and D',async()=>{
 const x=await entered();
 for(const b of Object.values(x.runner.store.books))assert.equal(b.open.length,1);
});
test('invalid reversal must not open a position even when a direction and score exist',async()=>{
 const x=setup({valid:false});assert.equal(x.det.ok,false);assert.ok(x.det.reasons.includes('NO_REJECTION_CANDLE'));
 await x.runner.scan();console.log('invalid signal',x.det.reasons,'open',x.a.open.length,'score',x.a.open[0]?.score);
 assert.equal(x.a.open.length,0);
});
test('normalized book with unit multiplier 1 contains 1000 contracts within 25bp',()=>{
 const t=Date.now(),q=quote(t);assert.equal(q.ok,true);
 const c=estimateOrderbookCost(q,'BUY',3400);
 assert.equal(c.depth25bpUSD,100010);
});
test('stale book must not authorize an entry',()=>{
 const q=quote(Date.now());q.ok=false;q.reasons=['BOOK_STALE'];
 assert.equal(estimateOrderbookCost(q,'BUY',3400).ok,false);
});
test('five-minute prices refresh even inside the 30-minute universe window',async()=>{
 const x=setup({n:121});await x.runner.scan();assert.ok(!x.seen.has('T121USDT'));
 x.t+=I;x.seen.clear();x.last=112;await x.runner.scan();
 console.log('T121 +12% scan history',x.runner.pxHist.get('T121USDT'));
 assert.ok(x.seen.has('T121USDT'));
});
test('exit after six hours includes all paid fees exactly once',async()=>{
 const x=await entered(),p=x.a.open[0],qty=p.qty,entry=p.avg;
 await x.tick(360,100);
 const c=x.a.closed[0],expected=(c.exit-entry)*qty-x.a.feesUSD;
 console.log('round trip',{qty,entry,exit:c.exit,fees:x.a.feesUSD,expected,reported:x.a.realizedUSD});
 assert.ok(Math.abs(expected-x.a.realizedUSD)<.01);
});
test('adds reject a 100bp spread',async()=>{
 const x=await entered();await x.tick(1,96,.48);
 assert.equal(x.a.open[0].steps,1);
});
test('3h starts with step 4, bounded by 6h from entry',async()=>{
 const x=await entered(),o=x.a.open[0].openedAt;
 await x.tick(60,96.9);await x.tick(120,93.9);await x.tick(170,91);
 assert.equal(x.a.open[0].steps,4);
 const due=ladderHoldDeadline({openedAt:o,maxHoldMin:360,fullStepMaxHoldMin:180,full:true,lastFillAt:x.t});
 assert.equal(due.at,o+350*min);
 await x.tick(180,91);
 console.log('fourth fill at minute 170: live deadline', (due.at-o)/min, 'shadow exit',x.a.closed[0]?.reason,(x.a.closed[0]?.closedAt-o)/min);
 assert.equal(x.a.open.length,1);
});
test('missing quote at max hold must not simulate a fill on the previous mark',async()=>{
 const x=await entered();x.missing=true;await x.tick(360,100);
 assert.equal(x.a.closed.length,0);
});
test('after adding, reported unrealized profit agrees with current quantity and cost basis',async()=>{
 const x=await entered();
 await x.tick(5,96.9);
 const p=x.a.open[0];assert.equal(p.steps,2);
 const expected=(p.mark-p.avg)*p.qty;
 console.log('open gross after step 2',expected,p.unrealizedUSD);
 assert.ok(Math.abs(expected-p.unrealizedUSD)<.01);
});
test('cumulative vsA decomposition must reconcile after the 500-trade display limit',async()=>{
 const x=setup();
 const b=x.runner.store.books.C50;
 b.closed=Array.from({length:501},(_,i)=>({key:'T121USDT|LONG|'+i,symbol:'T121USDT',isTail:true,netUSD:1}));
 b.trades=501;b.realizedUSD=501;
 // Let normal persistence run in a temporary test directory only.
 const fs=await import('node:fs'),path=await import('node:path'),os=await import('node:os');
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'pr635-local-'));
 try{
  x.runner.file=path.join(temp,'test.json');
  await x.runner.refreshUniverse(true);
  const d=x.runner.status().books.C50.vsA;
  console.log('vsA',d.diffUSD,d.newTailNetUSD-d.lostBaseNetUSD+d.commonDiffUSD);
  assert.equal(d.diffUSD,d.newTailNetUSD-d.lostBaseNetUSD+d.commonDiffUSD);
 }finally{fs.rmSync(temp,{force:true,recursive:true})}
});
