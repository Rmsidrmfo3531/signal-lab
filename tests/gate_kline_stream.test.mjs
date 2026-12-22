import test from 'node:test';
import assert from 'node:assert/strict';
import {GateKlineStream,gateWsKlineRow,gateKlineStreamEnabled} from '../gate_kline_stream.mjs';
import {gateKlineRows} from '../venue_charts.mjs';
import {runScenario} from './helpers/scalp_latency_scenarios.mjs';

const I5=300_000;

class FakeWS{
 static instances=[];
 constructor(url){
  this.url=url;this.sent=[];this.listeners=new Map();this.closed=false;
  FakeWS.instances.push(this);
 }
 addEventListener(ev,fn){if(!this.listeners.has(ev))this.listeners.set(ev,[]);this.listeners.get(ev).push(fn)}
 emit(ev,payload){for(const fn of this.listeners.get(ev)||[])fn(payload)}
 send(data){this.sent.push(JSON.parse(data))}
 close(){this.closed=true}
 open(){this.emit('open',{})}
 push(obj){this.emit('message',{data:JSON.stringify(obj)})}
}

test('gateWsKlineRow matches REST gateKlineRows bit-for-bit',()=>{
 const tSec=1797565800;
 const ws=gateWsKlineRow({t:tSec,o:'100.5',h:'102.0',l:'99.5',c:'101.0',v:5000,a:'505000',n:'5m_SOL_USDT',w:true});
 const rest=gateKlineRows([{t:tSec,o:'100.5',h:'102.0',l:'99.5',c:'101.0',v:5000,sum:'505000'}],'5m')[0];
 assert.equal(ws.symbol,'SOLUSDT');
 assert.equal(ws.contract,'SOL_USDT');
 assert.equal(ws.interval,'5m');
 assert.equal(ws.closed,true);
 assert.deepEqual(ws.row,rest);
 // Fallback to contract multiplier when `a` (quote volume) is absent
 const noQuote=gateWsKlineRow({t:tSec,o:'10',h:'11',l:'9',c:'10',v:200,n:'5m_DOGE_USDT',w:false},{multiplier:10});
 assert.equal(noQuote.closed,false);
 assert.equal(noQuote.row[5],2000);
 assert.equal(noQuote.row[7],20000);
});

test('gateKlineStreamEnabled defaults to on and honors GATE_KLINE_STREAM=off',()=>{
 assert.equal(gateKlineStreamEnabled({}),true);
 assert.equal(gateKlineStreamEnabled({GATE_KLINE_STREAM:'off'}),false);
 assert.equal(gateKlineStreamEnabled({GATE_KLINE_STREAM:'0'}),false);
 assert.equal(gateKlineStreamEnabled({GATE_KLINE_STREAM:'on'}),true);
});

test('GateKlineStream: shards contracts, ingests w:true closes and rollover fallback, serves GATE_WS closed bars',()=>{
 FakeWS.instances=[];
 const bucket=Math.floor(Date.parse('2026-12-18T00:00:00Z')/I5);
 let clock=(bucket-1)*I5-1000; // subscribed before the candles used below began
 const stream=new GateKlineStream({
  WebSocketImpl:FakeWS,
  now:()=>clock,
  contractsPerConnection:2,
  subBatchDelayMs:0,
  setTimer:()=>1,
  clearTimer:()=>{},
 });
 // 3 contracts with per=2 -> 2 WebSocket shards
 stream.setContracts(['BTCUSDT','ETH-USDT','SOL_USDT']);
 assert.equal(FakeWS.instances.length,2);
 for(const ws of FakeWS.instances)ws.open();
 const subs=FakeWS.instances.flatMap(ws=>ws.sent.filter(m=>m.event==='subscribe').map(m=>m.payload));
 assert.deepEqual(subs,[['5m','BTC_USDT'],['5m','ETH_USDT'],['5m','SOL_USDT']]);
 clock=bucket*I5+1000;

 // Seed 60 historical closed bars + 1 forming bar for SOLUSDT (up to bucket-2)
 const hist=Array.from({length:61},(_,i)=>{
  const o=(bucket-61+i)*I5;
  return [o,100,101,99,100,1000,o+I5-1,100000];
 });
 stream.seed('SOLUSDT','5m',hist,clock);
 // Before bucket-1 arrives, closed() is STALE -> null
 assert.equal(stream.closed('SOLUSDT','5m',60,clock),null);

 // Push forming update for bucket-1 (w:false) -> still not closed
 const barOpenSec=(bucket-1)*I5/1000;
 FakeWS.instances[1].push({channel:'futures.candlesticks',event:'update',result:[{t:barOpenSec,o:'100',h:'102',l:'99',c:'101',v:100,a:'10100',n:'5m_SOL_USDT',w:false}]});
 assert.equal(stream.closed('SOLUSDT','5m',60,clock),null);

 // Push closed update for bucket-1 (w:true) -> now closed() returns 60 bars tagged 'GATE_WS'
 FakeWS.instances[1].push({channel:'futures.candlesticks',event:'update',result:[{t:barOpenSec,o:'100',h:'102.5',l:'99',c:'101.5',v:120,a:'12180',n:'5m_SOL_USDT',w:true}]});
 const hit=stream.closed('SOLUSDT','5m',60,clock);
 assert.ok(Array.isArray(hit)&&hit.length===60);
 assert.equal(hit.source,'GATE_WS');
 assert.equal(hit.at(-1)[0],(bucket-1)*I5);
 assert.equal(hit.at(-1)[4],101.5);

 // Rollover fallback: next bar (bucket) arrives forming, then (bucket+1) arrives forming without w:true on bucket
 clock=(bucket+1)*I5+1000;
 FakeWS.instances[1].push({channel:'futures.candlesticks',event:'update',result:[{t:bucket*I5/1000,o:'101.5',h:'103',l:'101',c:'102',v:90,a:'9180',n:'5m_SOL_USDT',w:false}]});
 FakeWS.instances[1].push({channel:'futures.candlesticks',event:'update',result:[{t:(bucket+1)*I5/1000,o:'102',h:'102.5',l:'101.5',c:'102.2',v:10,a:'1022',n:'5m_SOL_USDT',w:false}]});
 const rollHit=stream.closed('SOLUSDT','5m',60,clock);
 assert.ok(Array.isArray(rollHit)&&rollHit.length===60);
 assert.equal(rollHit.at(-1)[0],bucket*I5);
 assert.equal(stream.status().rolloverCloses,1);

 // Mismatch via onCacheJudge drops/quarantines the symbol so next lookup returns null (falls back to REST)
 stream.onCacheJudge({type:'CONFIRM',symbol:'SOLUSDT',interval:'5m',openTime:bucket*I5,equal:false,priceEqual:false,volumeOk:false,fields:['close']});
 assert.equal(stream.closed('SOLUSDT','5m',60,clock),null);
 stream.stop();
});

test('ScalpExecutor + GATE_WS: non-candidates skip REST (0ms), candidate triggers 1 REST confirmation and enters cleanly',async()=>{
 const {withCandleSource}=await import('../kline_stream.mjs');
 const restReads=[];const judged=[];
 const res=await runScenario({
  live:true,
  quietCoins:4,
  execOpts:{
   closedCandles:async(sym,iv,count)=>{
    // Serve quiet coins and SOLUSDT via GATE_WS; runScenario's candles() returns matching REST rows on confirm
    if(sym==='SOLUSDT'){
     const rows=await resRef?.();
     return rows?withCandleSource(rows.slice(0,60),'GATE_WS'):null;
    }
    return null;
   },
   onCacheJudge:ev=>judged.push(ev),
   onRestCandles:(sym)=>restReads.push(sym),
  },
 });
 let resRef=null;
 assert.equal(res.out.open.length,1,'entry opened cleanly');
 assert.ok(restReads.includes('SOLUSDT'),'REST read seeded via onRestCandles');
 // Now verify GATE_WS path explicitly with cached bars for both quiet coins and candidate
 const bucket=Math.floor(Date.parse('2026-11-20T06:30:05Z')/I5);
 const quietBars=Array.from({length:60},(_,i)=>{const t=(bucket-60+i)*I5;return [t,'50','50.05','49.95','50','100',t+I5-1,'5000']});
 const wsJudged=[];
 const wsRun=await runScenario({
  live:true,
  quietCoins:3,
  execOpts:{
   closedCandles:async(sym)=>sym.startsWith('Q')?withCandleSource(quietBars,'GATE_WS'):null,
   onCacheJudge:ev=>wsJudged.push(ev),
  },
 });
 assert.equal(wsRun.out.lastScan.wsBars,3,'3 quiet coins served from GATE_WS');
 assert.equal(wsRun.out.lastScan.wsSource,'GATE_WS');
 assert.equal(wsRun.out.lastScan.cacheNonCandidates,3,'non-candidates skipped REST');
 assert.equal(wsRun.out.lastScan.restBars,1,'only SOLUSDT read via REST');
 assert.equal(wsRun.out.open.length,1,'SOLUSDT entry still executed identically');
});

test('warm: past candles are read between scans, once per coin and candle, and the next scan needs no REST read',async()=>{
 const T=1797565800000,clock={now:T+30_000},reads=[];
 const st=new GateKlineStream({enabled:true,now:()=>clock.now,WebSocketImpl:FakeWS});
 const rows=()=>{const cur=Math.floor(clock.now/I5)*I5;return Array.from({length:61},(_,i)=>{const t=cur-(60-i)*I5;return [t,'1','1','1','1','5',t+I5-1,'5']})};
 const read=async s=>{reads.push(s);if(s==='NEWUSDT')return rows().slice(-10);if(s==='BADUSDT')throw Error('down');return rows()};
 const opt={symbols:['AUSDT','BUSDT','NEWUSDT','BADUSDT','CUSDT'],read,sleep:async ms=>{clock.now+=ms}};
 assert.equal(await st.warm(opt),4);assert.equal(st.closed('AUSDT','5m',60).length,60);assert.equal(st.closed('NEWUSDT','5m',60),null);
 const before=st.cache.status();
 assert.equal(await st.warm(opt),0,'a coin without 60 candles, and one that failed, wait for the next candle');assert.equal(reads.length,5);
 assert.equal(st.cache.status().hits,before.hits,'looking is not a hit');
 // Not in the first seconds of a candle (the scan's), not at its end, not during a scan.
 for(const [at,busy] of [[I5+5000,false],[I5+280_000,false],[I5+60_000,true]]){clock.now=T+at;assert.equal(await st.warm({...opt,busy:()=>busy}),0)}
 clock.now=T+I5+60_000;let n=0;assert.equal(await st.warm({...opt,busy:()=>++n>2}),2,'stops when a scan starts');
 // The rate limit ends the round.
 clock.now=T+2*I5+60_000;let m=0;assert.equal(await st.warm({...opt,read:async()=>{m++;throw Object.assign(Error('x'),{code:'HTTP_429'})}}),0);assert.equal(m,1);
});

test('a candle in progress at subscription is left to REST, and reading ahead cannot take the whole cache out of use',async()=>{
 const T=1797565800000,clock={now:T+120_000};FakeWS.instances.length=0;
 const st=new GateKlineStream({enabled:true,now:()=>clock.now,WebSocketImpl:FakeWS,subBatchDelayMs:0});
 const coins=Array.from({length:12},(_,i)=>'C'+i+'USDT');st.setContracts(coins);const ws=FakeWS.instances[0];ws.open();
 const frame=(t,s,v)=>ws.push({channel:'futures.candlesticks',event:'update',result:[{t:t/1000,o:'1',h:'1',l:'1',c:'1',v,a:String(v),n:'5m_'+s.replace('USDT','_USDT'),w:true}]});
 // The first candle: subscribed two minutes in, so the frame may lack trades.
 clock.now=T+I5+1000;for(const s of coins)frame(T,s,0);
 assert.equal(st.cache.status().wsBars,0);assert.equal(st.status().partialBars,12);
 const rows=()=>{const cur=Math.floor(clock.now/I5)*I5;return Array.from({length:61},(_,i)=>{const t=cur-(60-i)*I5;return [t,1,1,1,1,5,t+I5-1,5]})};
 const opt={symbols:coins,read:async()=>rows(),sleep:async()=>{}};
 clock.now=T+I5+30_000;assert.equal(await st.warm(opt),12);assert.equal(st.cache.status().verify.checked,0);
 // The next candle is whole: served from the stream.
 clock.now=T+2*I5+1000;for(const s of coins)frame(T+I5,s,5);
 assert.ok(coins.every(s=>st.closed(s,'5m',60)?.source==='GATE_WS'));
 // Many thin coins differ while reading ahead: each of them goes to REST, the others stay served.
 for(const s of coins)st.cache.drop(s);
 clock.now=T+3*I5+1000;for(const s of coins.slice(0,6))frame(T+2*I5,s,0);
 clock.now=T+3*I5+30_000;await st.warm(opt);
 assert.equal(st.cache.degraded(),false);assert.equal(st.cache.isQuarantined('C0USDT','5m'),true);assert.equal(st.cache.isQuarantined('C9USDT','5m'),false);
 assert.equal(st.closed('C0USDT','5m',60),null);assert.equal(st.closed('C9USDT','5m',60).length,60);
 // The scan's own reads still judge the whole cache, and then reading ahead pauses.
 clock.now=T+4*I5+1000;for(const s of coins.slice(6))frame(T+3*I5,s,0);
 for(const s of coins.slice(6))st.seed(s,'5m',rows());
 assert.equal(st.cache.degraded(),true);clock.now+=60_000;assert.equal(await st.warm(opt),0);
});
