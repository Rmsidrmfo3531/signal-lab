import test from 'node:test';
import assert from 'node:assert/strict';
import {BOX_HOUR,BOX_SYMBOLS,boxRetestSignal,createBoxRetestScanner} from '../box_retest.mjs';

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

test('hourly scanner retries busy executor without refetching successful symbols',async()=>{
 let now=close,tries=0,reads=0;
 const scan=createBoxRetestScanner({
  now:()=>now,isActive:()=>true,
  candles:async symbol=>{reads++;return symbol==='BTCUSDT'?rows:[[close-BOX_HOUR,1,1,1,1]]},
  submit:async signal=>{assert.equal(signal.symbol,'BTCUSDT');return {reason:++tries===1?'SCAN_BUSY':'ALREADY_SENT'}},
 });
 await scan();
 await scan();
 await scan();
 now+=10*60_000;
 await scan();
 assert.equal(tries,2);
 assert.equal(reads,BOX_SYMBOLS.length);
});
