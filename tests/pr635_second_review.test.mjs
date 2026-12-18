// Regression checks for Signal Lab PR #635 (6106990). Run in tests/ via node --test tests/pr635_second_review.test.mjs
// Uses synthetic candles and public quote fixtures. No network, no files, no trading client.
import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeBook} from '../venue_market_data.mjs';
import {GateUniverseShadow,estimateOrderbookCost} from '../gate_universe_shadow.mjs';
import {detectScalpReversal} from '../scalp_reversal.mjs';
const I=300000, min=60000;
const candle=(i,t,price=100.3)=>[t+(i-60)*I,price,price+.1,price-.1,price,500,t+(i-59)*I-1];
function quote(t,bid=99.99,ask=100.01,qty=1000){
 return normalizeBook('GATEIO',{current:t/1000,bids:[{p:bid,s:qty}],asks:[{p:ask,s:qty}]},{now:t,receivedAt:t});
}
function setup({valid=true,n=1}={}){
 const bar=Date.UTC(2026,11,18,3,0);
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
const cents=v=>Math.round(v*100)/100;
const snapshot=x=>x.runner.status().books.A;
const expectedNet=x=>cents(x.a.realizedUSD+x.a.open.reduce((total,p)=>
 total+p.partialNetUSD-p.entryAndAddFeeUSD+(p.direction==='LONG'?1:-1)*(p.mark-p.avg)*p.qty,0));

test('control - normalized Gate book at multiplier 1',()=>{
 const q=quote(Date.now());
 assert.equal(q.ok,true);
 const c=estimateOrderbookCost(q,'BUY',3400,{contractSizeBase:1});
 assert.deepEqual([c.depth25bpUSD,c.depthShortfall],[100010,false]);
});
test('normalized Gate ask depth at multiplier 0.001 must flag an unfillable 3400 USD buy',()=>{
 const q=quote(Date.now());
 assert.equal(q.ok,true);
 assert.equal(q.levels.sizeUnit,'CONTRACT');
 const c=estimateOrderbookCost(q,'BUY',3400,{contractSizeBase:0.001});
 console.log('BUY',c);
 assert.deepEqual([c.depth25bpUSD,c.depthShortfall],[100.01,true]);
});
test('normalized Gate sell depth at multiplier 10',()=>{
 const c=estimateOrderbookCost(quote(Date.now()),'SELL',3400,{contractSizeBase:10});
 assert.equal(c.depth25bpUSD,999900);
});
test('contract metadata flows through a scan to the entry depth or explicitly prevents insufficient fill',async()=>{
 const x=setup(),get=x.runner.market.contracts;
 x.runner.market.contracts=async()=>(await get()).map(c=>({...c,quanto_multiplier:'0.001'}));
 const scan=await x.runner.scan();
 assert.equal(scan.signalsFound,1);
 for(const b of Object.values(x.runner.store.books)){
  if(!b.open.length){assert.ok(b.rej.depthShortfall>0||b.rej.insufficientDepth>0);continue}
  const p=b.open[0];
  console.log('depth on entry',{mult:p.contractSizeBase,depth:p.entryDepth25bpUSD,amount:p.avg*p.qty});
  assert.equal(Number(p.contractSizeBase),0.001);
  assert.equal(p.entryDepth25bpUSD,100.01);
 }
});
test('entry fees count in current net and intraday drawdown before closing',async()=>{
 const x=await entered();await x.tick(1,100);
 const s=snapshot(x);
 console.log('after entry',{net:s.netUSD,fees:s.costs.feesUSD,expected:expectedNet(x),dd:s.intradayMddPct});
 assert.deepEqual([s.netUSD,s.intradayMddPct],[expectedNet(x),cents(expectedNet(x)/6800*100)]);
});
test('after partial TP, include the closed slice net and entry fees in current equity',async()=>{
 const x=await entered();await x.tick(1,102);
 const p=x.a.open[0];assert.ok(p.runner);assert.ok(p.partialNetUSD>0);
 const s=snapshot(x);
 console.log('after partial TP',{partial:p.partialNetUSD,entryFee:p.entryAndAddFeeUSD,net:s.netUSD,expected:expectedNet(x)});
 assert.equal(s.netUSD,expectedNet(x));
});
test('control - after partial TP and final exit, fees are deducted once',async()=>{
 const x=await entered(),p=x.a.open[0],qty=p.qty,avg=p.avg,tp=p.tpPrice;
 await x.tick(1,102);assert.ok(p.runner);
 const remainder=p.qty;await x.tick(2,101.4);
 assert.equal(x.a.closed.length,1);
 const gross=(tp-avg)*(qty-remainder)+(x.a.closed[0].exit-avg)*remainder;
 assert.equal(snapshot(x).netUSD,cents(gross-x.a.feesUSD));
});
test('a late 5m signal cannot be opened one bucket later when the most recent bar is missing',async()=>{
 const x=setup();x.t+=I;assert.equal(x.det.ok,true);
 await x.runner.scan();
 const p=x.a.open[0];
 console.log('delayed candle',{trueAge:x.t-x.det.barAt,latency:p?.latencyMs,open:x.a.open.length});
 assert.equal(x.a.open.length,0);
});
test('when a fresh quote expires while waiting it cannot be used as a new entry',async()=>{
 const x=setup(),q=quote(x.t);assert.equal(q.ok,true);
 x.runner.market.book=async()=>{x.t+=30000;return q};
 await x.runner.scan();
 assert.equal(x.a.open.length,0);
});
test('if live scan starts during order book collection, yield before mutating any position',async()=>{
 const x=setup();let busy=false;
 x.runner.isLiveBusy=()=>busy;
 x.runner.market.book=async()=>{busy=true;return quote(x.t)};
 const res=await x.runner.scan();
 console.log('live busy at quote response',res);
 assert.ok(busy);
 assert.deepEqual(Object.values(x.runner.store.books).map(b=>b.open.length),[0,0,0]);
});
test('500 common trades plus one extension trade is still 500 common and zero lost',async()=>{
 const x=setup(),b=x.runner.store.books.C50;
 const common=Array.from({length:500},(_,i)=>({key:'T1USDT|LONG|'+i,symbol:'T1USDT',netUSD:1,isTail:false}));
 Object.assign(x.a,{closed:[...common],trades:500,realizedUSD:500});
 Object.assign(b,{closed:[...common,{key:'T121USDT|LONG|500',symbol:'T121USDT',netUSD:1,isTail:true}],trades:501,realizedUSD:501});
 await x.runner.refreshUniverse(true);
 const d=x.runner.status().books.C50.vsA;
 console.log('500 common and one extra',d);
 assert.equal(d.diffUSD,1);
 assert.deepEqual([d.commonTrades,d.lostBaseTrades,d.lostBaseNetUSD,d.commonDiffUSD,d.newTailTrades,d.newTailNetUSD],[500,0,0,0,1,1]);
});
test('live baseline - apply the default Gate 120-minute same-symbol loss cooldown',async()=>{
 const x=setup();
 for(const b of Object.values(x.runner.store.books)){
  const prev={key:'T1USDT|LONG|'+(x.det.barAt-30*min),symbol:'T1USDT',netUSD:-1,isTail:false,reason:'FINAL_LINE',closedAt:x.t-5*min};
  b.closed.push(prev);b.realizedUSD=-1;b.trades=1;
 }
 await x.runner.scan();
 assert.deepEqual(Object.values(x.runner.store.books).map(b=>b.open.length),[0,0,0]);
});
test('live baseline - a downtrending coin cannot be scored as range with no flow bonuses',async()=>{
 const {fourHourTrend,scoreScalpSetup}=await import('../scalp_reversal.mjs');
 const x=setup(),tf=4*60*min,end=Math.floor(x.t/tf)*tf;
 const series=up=>Array.from({length:301},(_,i)=>{
  const price=up?100+i:400-i;
  return [end-(301-i)*tf,price,price+1,price-1,price,500,end-(300-i)*tf-1];
 });
 const btc=series(true),coin=series(false),kl=x.runner.market.klines;
 x.runner.market.klines=async(sym,interval,n)=>interval==='4h'?(sym==='BTCUSDT'?btc:coin).slice(-n):kl(sym,interval,n);
 const trend4h=fourHourTrend(coin,x.t),btcTrend4h=fourHourTrend(btc,x.t);
 assert.deepEqual([trend4h,btcTrend4h],['down','up']);
 const score=netRR=>scoreScalpSetup({direction:x.det.direction,evidence:x.det.evidence,trend4h,btcTrend4h,netRR,config:{minScore:70}}).score;
 assert.ok(score(1.4)<70);
 await x.runner.scan();
 console.log('4h trend',{scoreAtSameRR:score(1.2),scoreAtMaxRR:score(1.4),observed:x.a.open[0]?.score});
 assert.equal(x.a.open.length,0);
});
