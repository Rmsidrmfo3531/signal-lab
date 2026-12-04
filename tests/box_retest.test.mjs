import test from 'node:test';
import assert from 'node:assert/strict';
import {BOX_HOUR,BOX_CANDLE_COUNT,boxRetestUniverse,boxRetestSignal,createBoxRetestScanner} from '../box_retest.mjs';

const start=Date.parse('2026-10-01T00:00:00Z');
const history=Array.from({length:221},(_,i)=>{
 const price=100+3*Math.sin(i*Math.PI/16);
 return [start+i*BOX_HOUR,price,price+.2,price-.2,price];
});
const breakAt=start+history.length*BOX_HOUR;
const breakBar=[breakAt,100,104.5,99.8,104.1];
const retest=[breakAt+BOX_HOUR,104,104.6,103.2,103.55];
const close=breakAt+2*BOX_HOUR;
const next=[close,103.55,104.75,103.19,103.9];
const rows=[...history,breakBar,retest];

test('finds symmetric retests only after the confirmation candle closes',()=>{
 assert.equal(boxRetestSignal(rows,close-1),null);
 const long=boxRetestSignal([...rows,next],close);
 assert.equal(long.direction,'LONG');
 assert.equal(long.level,103.2);
 assert.equal(long.breakoutAt,breakAt+BOX_HOUR);
 assert.equal(long.barAt,close);
 assert.ok(long.stop<103.2&&long.target>long.entry);
 const mirror=rows.map(r=>[r[0],200-r[1],200-r[3],200-r[2],200-r[4]]);
 const short=boxRetestSignal(mirror,close);
 assert.equal(short.direction,'SHORT');
 assert.equal(short.level,96.8);
 assert.ok(short.stop>96.8&&short.target<short.entry);
 assert.equal(boxRetestSignal([...rows,next],close+BOX_HOUR),null);
});

test('invalidates a close back in the box and rejects missing hourly history',()=>{
 const failed=[...history,breakBar,[retest[0],104,104.6,102.9,103.1],next];
 assert.equal(boxRetestSignal(failed,close+BOX_HOUR),null);
 assert.equal(boxRetestSignal(rows.filter((_,i)=>i!==180),close),null);
});


test('universe requires trading exact USDT perpetual contracts on both exchanges and has no size cap',()=>{
 const contract=(base,extra={})=>({symbol:base+'USDT',baseAsset:base,quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL',...extra});
 const bingx=(base,extra={})=>[base+'USDT',{venueSymbol:base+'-USDT',tradable:true,...extra}];
 const common=Array.from({length:150},(_,i)=>'ALT'+i);
 const binanceInfo={symbols:[...common.map(name=>contract(name)),
  contract('BINANCEONLY'),contract('BAD',{status:'PENDING_TRADING'}),contract('DELIVERY',{contractType:'CURRENT_QUARTER'}),
  contract('XYZ',{underlyingType:'STOCK'}),contract('1000MEME'),contract('NCSHA'),
 ]};
 const bingxMap=new Map([...common.map(name=>bingx(name)),bingx('BINGXONLY'),bingx('BAD'),bingx('DELIVERY'),
  bingx('NCSHA'),bingx('XYZ'),bingx('1000MEME',{venueSymbol:'MEME-USDT'})]);
 bingxMap.set('ALT0USDT',bingx('ALT0',{tradable:false})[1]);
 assert.deepEqual(boxRetestUniverse(binanceInfo,bingxMap),common.slice(1).map(name=>name+'USDT').sort());
});

test('warms every listing, uses small incremental reads and skips contracts removed at refresh',async()=>{
 let now=close-10*60_000,active=true,tries=0,latest=false;
 const symbols=Array.from({length:125},(_,i)=>'ALT'+i+'USDT'),reads=[];
 let universe=[...symbols];
 const scan=createBoxRetestScanner({
  now:()=>now,isActive:()=>active,universe:async()=>universe,
  candles:async(symbol,limit)=>{
   reads.push({symbol,limit});
   return latest?limit===BOX_CANDLE_COUNT?rows:rows.slice(-limit):rows.slice(0,-1);
  },
  submit:async()=>{tries++;return {reason:'ALREADY_SENT'}},
 });
 for(let i=0;i<8;i++){await scan.tick();now+=15_000}
 assert.equal(scan.status().warmSymbols,125);
 assert.ok(reads.every(r=>r.limit===BOX_CANDLE_COUNT));
 latest=true;now=close;
 universe=[...symbols.slice(1),'NEWUSDT'];
 await scan.tick();
 await scan.tick();
 assert.equal(scan.allowed(symbols[0]),false);
 assert.equal(scan.allowed('NEWUSDT'),true);
 assert.equal(scan.status().scannedSymbols,125);
 assert.equal(tries,125);
 assert.equal(reads.filter(r=>r.limit<100).length,124);
 active=false;now+=BOX_HOUR;
 await scan.tick();
 assert.equal(tries,125);
});

test('retries a busy order without refetching, stops checking after the signal expires',async()=>{
 let now=close,tries=0,reads=0;
 const scan=createBoxRetestScanner({
  now:()=>now,isActive:()=>true,universe:async()=>['BTCUSDT'],
  candles:async()=>{reads++;return rows},
  submit:async signal=>{assert.equal(signal.symbol,'BTCUSDT');return {reason:++tries===1?'SCAN_BUSY':'ALREADY_SENT'}},
 });
 await scan.tick();
 await scan.tick();
 await scan.tick();
 now+=10*60_000;
 await scan.tick();
 assert.equal(tries,2);
 assert.equal(reads,1);
});

test('an expired catalog stops orders until both exchanges can be checked',async()=>{
 let now=close,available=true,submissions=0;
 const scan=createBoxRetestScanner({now:()=>now,isActive:()=>true,
  universe:async()=>{if(!available)throw Error('HTTP_403');return ['BTCUSDT']},
  candles:async()=>rows,submit:async()=>{submissions++;return {reason:'SCAN_BUSY'}},
 });
 await scan.tick();
 assert.equal(scan.allowed('BTCUSDT'),true);
 available=false;now+=5*60_000;
 await scan.tick();
 assert.equal(scan.allowed('BTCUSDT'),false);
 assert.equal(scan.status().universeError,'HTTP_403');
 assert.equal(submissions,1);
});
