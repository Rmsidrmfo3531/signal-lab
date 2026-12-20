import test from 'node:test';
import assert from 'node:assert/strict';
import {scalpGateExecConfig,gateLiveRunConfig} from '../gateio_scalp_adapter.mjs';
import {ScalpExecutor} from '../scalp_executor.mjs';
import {scoreScalpSetup} from '../scalp_reversal.mjs';
import {pilotRisk,pilotConfig,pilotQuote} from '../gate_pilot.mjs';

const base=gateLiveRunConfig(scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'}));
const now=Date.parse('2026-12-20T13:00Z');
const position={status:'OPEN',direction:'LONG',openedAt:now-1,avg:100,size:1,exchangePosition:{markPrice:95,at:now},
 hardStopOrderId:'stop',hardStopPrice:85,hardStopQty:1,hardStopVerifiedAt:now};
const risk=(extra={})=>pilotRisk({now,funds:{accountEquity:7000,at:now},cap:1000,closed:[],open:[position],...extra});
test('pilot restrictions require explicit budget, keep ordinary accounts and manual pause intact',()=>{
 assert.equal(pilotConfig(base,{}),base);
 for(const value of [undefined,'',0,-10,'oops',Infinity]){
  const config=pilotConfig(base,{SCALP_GATE_PILOT:'C-3',SCALP_GATE_PILOT_CAP_USD:value});
  const ex=new ScalpExecutor({config,client:{mode:'LIVE'}});
  assert.throws(()=>ex.arm(),/PILOT_UNVERIFIED/);assert.equal(ex.armed,false);
 }
 const c=pilotConfig(base,{SCALP_GATE_PILOT:'C-5',SCALP_GATE_PILOT_CAP_USD:'750'});
 assert.deepEqual([c.balanceCapUSD,c.leverage,c.maxMarginPct,c.maxTotalMarginPct,c.pilot.drift,c.dailyRealizedLossPct],[750,5,5,15,15,2]);
 const ex=new ScalpExecutor({config:c,client:{mode:'LIVE'},log:()=>{}});
 assert.equal(ex.armed,false);ex.arm();assert.equal(ex.store.autoRearm,false);
 ex.disarm();assert.equal(ex.store.userPaused,true);
 const args={direction:'LONG',evidence:{rsiPeak:10}};
 assert.equal(scoreScalpSetup(args).score-scoreScalpSetup({...args,config:c}).score,5);
});
test('combined day loss uses owned marks and net closed records, latches through recovery and restart',()=>{
 assert.equal(risk().reason,null);
 const loss=n=>[{closedAt:now-100,netUSD:-n}];
 assert.equal(risk({closed:loss(5)}).reason,'PILOT_PAUSE');
 const r=risk({closed:loss(15)});assert.equal(r.reason,'PILOT_STOP');
 assert.equal(risk({previous:JSON.parse(JSON.stringify(r.state)),open:[]}).reason,'PILOT_STOP');
 const t=now+86400000;
 assert.equal(risk({previous:r.state,now:t,funds:{accountEquity:9999,at:t},open:[],closed:loss(100)}).reason,null);
 assert.equal(risk({open:[{...position,hardStopOrderId:null}]}).reason,'PILOT_PROTECTION');
 assert.equal(risk({open:[{...position,manualQty:2}]}).reason,'PILOT_UNVERIFIED');
 assert.equal(risk({open:[{...position,exchangePosition:null}]}).reason,'PILOT_UNVERIFIED');
 assert.equal(risk({funds:{accountEquity:7000,at:now-31000}}).reason,'PILOT_UNVERIFIED');
});
test('book cap is directional, tick-rounded inward, excludes stale data and thin depth',()=>{
 const book={ok:true,bid:99.95,ask:100.05,sourceTime:now,receivedAt:now,levels:{sizeUnit:'CONTRACT',
  bids:[[99.95,2],[99.9,2]],asks:[[100.05,2],[100.1,2]]}};
 const quote=(extra={})=>pilotQuote({book,now,side:'LONG',reference:100,checked:100,qty:.4,multiplier:.1,bps:12,tick:.05,...extra});
 assert.equal(quote().limit,100.1);
 assert.equal(quote({side:'SHORT'}).limit,99.9);
 assert.equal(quote({qty:.41}).reason,'PILOT_DEPTH');
 assert.equal(quote({now:now+1500}).reason,'PILOT_DEPTH');
 assert.equal(quote({side:'SHORT',checked:99.85}).reason,'PILOT_DRIFT');
 assert.equal(quote({bps:4}).reason,'PILOT_DEPTH');
});
