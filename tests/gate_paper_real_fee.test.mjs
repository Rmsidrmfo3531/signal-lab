// 가상 장부 수수료 (2026-12-24): the paper books pay what the real Gate account pays (0.047 % a fill, not the contract list's 0.075 %) and take
// profit where its executor does (planned with 0.06 %). Entries from before the switch keep their figures.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {GatePaperAccount,paperRun} from '../gate_paper.mjs';
import {REAL_FEE,GROW_COSTS} from '../gate_strategy_variants.mjs';
import {GateStrategyTrial} from '../gate_strategy_trial.mjs';
import {simulateLadderReplay,ladderReplayStepper,ladderReplayConfig,ladderWorstLossUSD} from '../daily_backtest.mjs';
import {ladderTpPrice} from '../scalp_ladder.mjs';
import {SCALP_EXEC_COSTS} from '../scalp_executor.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {strategyHTML} from '../public/gate_slot_pair_ui.js';
import {paperBodyHTML} from '../public/gate_virtual_ui.js';

const BAR=300000,H=3600000,config=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'}),cfg=ladderReplayConfig(config);
const near=(a,b,e=1e-6,m='')=>assert.ok(Math.abs(a-b)<=e,`${m} ${a} / ${b}`);
const T=Date.parse('2026-12-24T03:00:00Z');
const path5=f=>Array.from({length:80},(_,i)=>{const p=f(i),q=f(i+1);return {t:T+i*BAR,o:p,h:Math.max(p,q),l:Math.min(p,q),c:q}});

test('the replay: what a fill costs is apart from the rate the exits are planned with',()=>{
 assert.equal(REAL_FEE.plan,SCALP_EXEC_COSTS.takerRate);assert.equal(REAL_FEE.paid,GROW_COSTS.fee);assert.equal(cfg.takerRate,REAL_FEE.plan);
 const sig={symbol:'AAAUSDT',direction:'LONG',at:T,entry:100,score:82,atr1hPct:3};
 for(const f of [i=>i<4?100-i:97+(i-4)*.6,i=>100-i*.9,()=>100]){ // an add and a take profit, a stop, the time limit
  const bars=path5(f),a=simulateLadderReplay(sig,bars,cfg),b=simulateLadderReplay(sig,bars,{...cfg,paidFeeRate:REAL_FEE.paid});
  for(const k of ['reason','exitAt','filled','marginUSD','fundingUSD','runnerAt','holdMin'])assert.equal(b[k],a[k],k);
  near(b.feeUSD,a.feeUSD*REAL_FEE.paid/REAL_FEE.plan,2e-4);near(b.net-a.net,a.feeUSD-b.feeUSD,2e-4);assert.ok(b.net>a.net);
  assert.deepEqual(simulateLadderReplay(sig,bars,{...cfg,paidFeeRate:undefined}),a);
 }
 const st=ladderReplayStepper(sig,path5(()=>100),{...cfg,paidFeeRate:REAL_FEE.paid,openView:true});st.step();
 near(ladderWorstLossUSD(st),ladderWorstLossUSD(ladderReplayStepper(sig,path5(()=>100),cfg)),1e-9); // the reserve is planned, as the executor's
 near(st.finish().openView.tpPrice,ladderTpPrice({direction:'LONG',avg:100,takerRate:REAL_FEE.plan,tpNetPct:cfg.tpNetPct,reservePct:cfg.reservePct}),1e-9);
});

const rec=(symbol,at)=>({kind:'MOVE_REVERSAL',at,barAt:Math.floor(at/BAR)*BAR,entered:true,symbol,score:{score:82},plan:{entry:100},direction:'LONG'});
test('가상 Gate: entries from the switch on pay and exit as the real account, the ones before as they did',()=>{
 const end=T+6*BAR,bars=path5(()=>100).slice(0,6).map(b=>({...b}));
 const run=realFee=>paperRun({config,signals:[rec('AAAUSDT',T+5000)],bars:new Map([['AAAUSDT',bars]]),rates:new Map([['AAAUSDT',.00075]]),capitalUSD:7500,krwPerUsd:1300,startedAt:T-H,end,now:end+20000,realFee});
 const old=run(null).positions[0],before=run({from:T+BAR}).positions[0],on=run({from:T-BAR}),p=on.positions[0];
 assert.deepEqual(before,old);assert.equal(run(null).realFee,null);assert.deepEqual(on.realFee,{from:T-BAR,paidPct:.047});
 const notional=x=>x.quantity*100,tp=r=>ladderTpPrice({direction:'LONG',avg:100,takerRate:r,tpNetPct:cfg.tpNetPct,reservePct:cfg.reservePct});
 near(old.feeUSD/notional(old),2*.00075,2e-6);near(old.tpPrice,tp(.00075),1e-9);near(p.feeUSD/notional(p),2*.00047,2e-6);near(p.tpPrice,tp(.0006),1e-9);near(p.quantity,old.quantity,1e-9);
 const page=r=>paperBodyHTML({enabled:true,startedAt:T-H,capitalKRW:10000000,capitalUSD:7500,fx:{rate:1300,source:'x',at:T},lastRunAt:end,result:r});
 assert.match(page(on),/실계좌와 같은 요율\(체결마다 약 0\.047%\)/);assert.match(page(run(null)),/Gate 종목별 테이커 수수료/);
});
test('가상 Gate: the switch time is set once and kept over a restart; off unless asked for',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gpf-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));let now=T;
 const market={loadContracts:async()=>{},rawContracts:new Map([['AAAUSDT',{taker_fee_rate:'0.00075'}]]),klines:async(s,iv,n)=>Array.from({length:n},(_,i)=>[Math.floor(now/BAR)*BAR-(n-i)*BAR,100,100.1,99.9,100])};
 const mk=o=>new GatePaperAccount({directory:dir,config:()=>config,records:()=>[],market,krwPerUsd:1300,now:()=>now,wait:async()=>{},...o});
 const a=mk();await a.tick();assert.equal(a.state.realFee,undefined);assert.equal(a.status().result.realFee,null);
 now+=H;const b=mk({realFee:true});await b.tick();const from=b.state.realFee.from;assert.ok(from>=T+H);
 now+=H;const c=mk({realFee:true});await c.tick();assert.equal(c.state.realFee.from,from);assert.equal(c.status().result.realFee.from,from);
});

test('추매 단계 비교: new entries pay the real fee and the page says from when; the open ones are left alone',t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'ltf-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const names=['AAAUSDT','BBBUSDT'],sig=(i,at)=>({...rec(names[i],at+5000),barAt:at,score:{score:82,breakdown:{rsiExtreme:0}},trend4h:'range',btcTrend4h:'range',withTrend:null,plan:{entry:100}});
 const pack=(now,signals=[])=>({now,config,signals,fx:1300,rates:new Map(names.map(s=>[s,.00075])),marks:new Map(names.map(s=>[s,{at:now,mark:100}])),addLog:{}});
 let a=new GateStrategyTrial({directory,ladder:true});a.tick(pack(T));assert.equal(a.status().feeFrom,undefined); // a fresh comparison pays it from the start
 a.tick(pack(T+5000,[sig(0,T)]));const file=path.join(directory,'gate-ladder-trial.json'),s=JSON.parse(fs.readFileSync(file,'utf8'));
 delete s.feeFrom;for(const b of Object.values(s.books))for(const p of b.open){p.snap.feeUSD*=.00075/p.paid;p.rate=.00075;delete p.paid} // as a file from before 2026-12-24
 fs.writeFileSync(file,JSON.stringify(s));a=new GateStrategyTrial({directory,ladder:true});a.tick(pack(T+BAR+5000,[sig(1,T+BAR)]));
 for(const b of Object.values(a.state.books)){
  const [x,y]=b.open;assert.deepEqual([x.symbol,x.rate,x.paid,y.symbol,y.rate,y.paid],['AAAUSDT',.00075,undefined,'BBBUSDT',REAL_FEE.plan,REAL_FEE.paid]);
  near(x.snap.feeUSD/(x.snap.margin*x.sig.leverage),.00075,1e-9);near(y.snap.feeUSD/(y.snap.margin*y.sig.leverage),.00047,1e-9);assert.ok(y.target<x.target);
 }
 assert.equal(a.status().feeFrom,T+BAR+5000);
 assert.match(strategyHTML({enabled:true,ready:true,legacyRetired:true,stream:'LIVE',ladder:a.status()},T+BAR+6000),/12-24 12:05 KST부터 들어간 거래는 실계좌와 같은 수수료\(체결마다 약 0\.047%\)/);
});
