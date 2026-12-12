import test from 'node:test';
import assert from 'node:assert/strict';
import {gateRiskReplay} from '../gate_risk_replay.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
const BAR=300000,t=Date.parse('2026-12-11T18:00:00Z');
const config=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
const sig=(symbol,extra={})=>({kind:'MOVE_REVERSAL',at:t+30000,barAt:t,entered:true,symbol,score:{score:85},plan:{entry:100},direction:'LONG',...extra});
function fixture(){
 const calls=[],records=[sig('SOLUSDT')];
 const market={rawContracts:new Map(['SOLUSDT','BTCUSDT'].map(k=>[k,{taker_fee_rate:'0.0005'}])),
  async loadContracts(){},async klines(s,iv,n){
   calls.push(s);assert.equal(iv,'5m');assert.ok(n<=2000);
   return [[t,100,500,1,100],[t+BAR,100,100,80,80],[t+2*BAR,80,81,79,80],[t+3*BAR,80,80,1,2]];
  }};
 return {market,calls,records,config,now:t+3*BAR+60000,wait:async()=>{}};
}
test('Gate uses its own closed candles and taker rates, same exposure and smaller losses under coin caps',async()=>{
 const f=fixture(),before=JSON.stringify(config);
 const r=await gateRiskReplay(f);
 assert.deepEqual(f.calls,['SOLUSDT']);assert.equal(r.status,'READY');assert.equal(r.capitalUSD,625);
 assert.deepEqual(r.stable.config.steps,[2,2,4,6]);assert.deepEqual(r.v8.config.steps,[1,2,3,6]);
 assert.equal(r.shortMult,0.5);assert.equal(r.v8.config.shortMinMovePct,3.5);
 assert.equal(JSON.stringify(config),before);
 const {base,coin3,coin5,total10}=r.stable.results;
 assert.equal(base.trades,1);assert.ok(base.netUSD<0);
 assert.ok(coin3.netUSD>coin5.netUSD&&coin5.netUSD>base.netUSD);
 assert.equal(total10.blockedEntries,1);assert.equal(total10.trades,0);
 f.market.rawContracts.get('SOLUSDT').taker_fee_rate='0.001';
 const changed=await gateRiskReplay(f);
 assert.ok(changed.stable.results.base.feeUSD>base.feeUSD);
});
test('Gate does not use candles before the signal or unclosed candles, and distinguishes blocked orders',async()=>{
 const f=fixture();
 f.records.push(sig('BTCUSDT',{entered:false,reason:'MARGIN_SETUP_FAILED'}),sig('ETHUSDT',{entered:false,reason:'SPREAD_TOO_WIDE'}),sig('OTHERUSDT',{trigger:'PUMP_ALERT'}));
 f.market.klines=async()=>[[t,100,500,1,100],[t+BAR,100,100,100,100],[t+2*BAR,100,100,100,100],[t+3*BAR,100,500,1,100]];
 const r=await gateRiskReplay(f);
 assert.equal(r.recordedEntries,1);assert.equal(r.marginFailureCandidates,1);
 assert.equal(r.stable.results.base.open,2);assert.equal(r.stable.results.base.trades,0);
 assert.equal(r.enteredOnly.stable.open,1);assert.equal(r.stable.results.base.netUSD,0);
 assert.ok(r.stable.results.base.equityChangeUSD<0);
});
test('Gate missing prices or fee rate never falls back to BingX or silently fills data gaps',async()=>{
 const f=fixture();
 f.market.klines=async()=>[[t,100,100,100,100],[t+2*BAR,100,100,100,100]];
 const p=await gateRiskReplay(f);
 assert.equal(p.status,'PARTIAL');assert.equal(p.stable.missingBars,1);assert.equal(p.stable.usable,0);
 f.market.rawContracts.clear();
 const r=await gateRiskReplay(f);
 assert.equal(r.status,'NO_GATE_DATA');assert.equal(r.coverage.missingRates,1);
});

test('only a confirmed fill of that exact scan recovers UNKNOWN, without mutating the log',async()=>{
 const f=fixture(),unknown=sig('SOLUSDT',{entered:false,reason:'UNKNOWN'});
 f.records=[unknown];
 const x={symbol:'SOLUSDT',direction:'LONG',barAt:t,kind:'MOVE_REVERSAL',openedAt:t+60000,filled:10,status:'CLOSED'};
 for(const delta of [{direction:'SHORT'},{trigger:'CRIME_RADAR'},{barAt:t-BAR},{filled:0},{status:'UNKNOWN'},{openedAt:t+4*BAR}]){
  const r=await gateRiskReplay({...f,confirmed:[{...x,...delta}]});
  assert.equal(r.status,'NO_SIGNALS');
 }
 const r=await gateRiskReplay({...f,confirmed:[x]});
 assert.equal(r.recoveredEntries,1);assert.equal(r.enteredOnly.stable.usable,1);
 assert.equal(unknown.entered,false);assert.equal(unknown.reason,'UNKNOWN');
});
