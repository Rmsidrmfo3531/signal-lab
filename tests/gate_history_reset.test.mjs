import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {GATE_LIVE_HISTORY_RESET_AT,scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {ScalpExecutor,SCALP_LIVE_CONFIRM_TOKEN} from '../scalp_executor.mjs';
import {gateDayBreakdown} from '../gate_daily_pnl.mjs';
import {GateManualLedger} from '../gate_manual_ledger.mjs';

test('scalpGateExecConfig sets GATE_LIVE_HISTORY_RESET_AT (2026-12-18 13:00 KST) by default on LIVE and respects env overrides',()=>{
 const baseEnv={SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN,GATE_API_KEY:'k',GATE_API_SECRET:'s'};
 const def=scalpGateExecConfig(baseEnv);
 assert.equal(def.historyResetAt,GATE_LIVE_HISTORY_RESET_AT);
 assert.equal(def.historyResetAt,Date.parse('2026-12-18T13:00:00+09:00'));
 assert.equal(scalpGateExecConfig({...baseEnv,GATE_LIVE_RESET_AT:'off'}).historyResetAt,null);
 const custom=Date.parse('2026-12-19T00:00:00+09:00');
 assert.equal(scalpGateExecConfig({...baseEnv,GATE_LIVE_RESET_AT:'2026-12-19T00:00:00+09:00'}).historyResetAt,custom);
});

test('ScalpExecutor historyResetAt purges pre-13:00 KST closed trades (including opened before 13:00 & closed after), journal, skips, events, and stats',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gate-reset-'));
 try{
  const cut=GATE_LIVE_HISTORY_RESET_AT;
  const storeFile=path.join(dir,'scalp-store-gate-live.json');
  const journalFile=path.join(dir,'scalp-journal-gate-live.jsonl');
  const tOld=Date.parse('2026-12-17T22:00:00+09:00');
  const tBasedOpen=Date.parse('2026-12-18T10:50:00+09:00');
  const tBasedClose=Date.parse('2026-12-18T13:26:00+09:00');
  const tCloOpen=Date.parse('2026-12-18T13:00:05+09:00');
  const tCloClose=Date.parse('2026-12-18T15:16:00+09:00');
  const tHusdtOpen=Date.parse('2026-12-18T13:35:05+09:00');
  const tHusdtClose=Date.parse('2026-12-18T15:52:00+09:00');

  fs.writeFileSync(storeFile,JSON.stringify({
   open:[],
   closed:[
    {id:'old-1',symbol:'BLESSUSDT',direction:'SHORT',openedAt:tOld,closedAt:tOld+600000,netUSD:-1.85,journaled:true,closeReason:'LADDER_FINAL_LINE'},
    {id:'based-1',symbol:'BASEDUSDT',direction:'LONG',openedAt:tBasedOpen,closedAt:tBasedClose,netUSD:0.07,journaled:true,closeReason:'LADDER_RUNNER_TRAIL'},
    {id:'clo-1',symbol:'CLOUSDT',direction:'LONG',openedAt:tCloOpen,closedAt:tCloClose,netUSD:40.09,journaled:true,closeReason:'LADDER_RUNNER_TRAIL'},
    {id:'husdt-1',symbol:'HUSDT',direction:'SHORT',openedAt:tHusdtOpen,closedAt:tHusdtClose,netUSD:13.94,journaled:true,closeReason:'LADDER_RUNNER_TRAIL'},
   ],
   skips:[
    {at:tOld,symbol:'XUSDT',reason:'SCORE_BELOW_MINIMUM'},
    {at:tCloOpen+1000,symbol:'YUSDT',reason:'SPREAD_TOO_WIDE'},
   ],
   skipCounts:{SCORE_BELOW_MINIMUM:99,SPREAD_TOO_WIDE:10},
   events:[
    {at:tOld,type:'CLOSED',symbol:'BLESSUSDT'},
    {at:tCloClose,type:'CLOSED',symbol:'CLOUSDT'},
   ],
   dailyStop:{day:'2026-12-18',at:tBasedOpen,lossUSD:5,equity:10},
   dayStopPaused:true,
   dayEquity:{day:'2026-12-18',at:tBasedOpen,equity:10},
  }));
  const jLines=[
   {id:'old-1',symbol:'BLESSUSDT',direction:'SHORT',entry:{at:tOld},exit:{at:tOld+600000,reason:'LADDER_FINAL_LINE'},pnl:{netUSD:-1.85}},
   {id:'based-1',symbol:'BASEDUSDT',direction:'LONG',entry:{at:tBasedOpen},exit:{at:tBasedClose,reason:'LADDER_RUNNER_TRAIL'},pnl:{netUSD:0.07}},
   {id:'clo-1',symbol:'CLOUSDT',direction:'LONG',entry:{at:tCloOpen},exit:{at:tCloClose,reason:'LADDER_RUNNER_TRAIL'},pnl:{netUSD:40.09}},
   {id:'husdt-1',symbol:'HUSDT',direction:'SHORT',entry:{at:tHusdtOpen},exit:{at:tHusdtClose,reason:'LADDER_RUNNER_TRAIL'},pnl:{netUSD:13.94}},
  ];
  fs.writeFileSync(journalFile,jLines.map(x=>JSON.stringify(x)).join('\n')+'\n');

  const ex=new ScalpExecutor({
   config:{mode:'LIVE',allowLive:true,venue:'GATEIO',historyResetAt:cut},
   directory:dir,
   fileName:'scalp-store-gate-live.json',
   journalFileName:'scalp-journal-gate-live.jsonl',
   now:()=>tHusdtClose+60000,
   log:()=>{},
  });

  // Only post-13:00 KST trades remain
  assert.deepEqual(ex.store.closed.map(x=>x.symbol),['CLOUSDT','HUSDT']);
  assert.equal(ex.journalRows.length,2);
  const st=ex.stats();
  assert.equal(st.trades,2);
  assert.equal(st.wins,2);
  assert.equal(st.netUSD,54.03);
  assert.equal(st.todayTrades,2);
  assert.equal(st.todayNetUSD,54.03);
  // Skips, skipCounts, events, stale dailyStop/dayEquity cleaned
  assert.deepEqual(ex.store.skips.map(x=>x.symbol),['YUSDT']);
  assert.deepEqual(ex.store.skipCounts,{SPREAD_TOO_WIDE:1});
  assert.deepEqual(ex.store.events.map(x=>x.symbol),['CLOUSDT']);
  assert.equal(ex.store.dailyStop,null);
  assert.equal(ex.store.dayStopPaused,false);
  assert.equal(ex.store.dayEquity,null);
  // Persisted journal on disk also rewritten
  const diskJournal=fs.readFileSync(journalFile,'utf8').trim().split('\n').map(l=>JSON.parse(l));
  assert.deepEqual(diskJournal.map(x=>x.symbol),['CLOUSDT','HUSDT']);
 }finally{
  fs.rmSync(dir,{recursive:true,force:true});
 }
});

test('gateDayBreakdown with minSince hides pre-reset days and pre-cutoff rows on the reset day',async()=>{
 const cut=GATE_LIVE_HISTORY_RESET_AT;
 const now=Date.parse('2026-12-18T16:00:00+09:00');
 let apiCalls=0;
 const tradeClient={
  async accountBook(){
   apiCalls++;
   return [
    {id:1,type:'pnl',contract:'BLESS_USDT',change:'-0.53',time:Date.parse('2026-12-18T05:39:00+09:00')/1000},
    {id:2,type:'pnl',contract:'CLO_USDT',change:'40.09',time:Date.parse('2026-12-18T15:16:00+09:00')/1000},
   ];
  },
 };
 // Day before reset -> empty without calling API
 const dec17=await gateDayBreakdown(tradeClient,'2026-12-17',{now,minSince:cut});
 assert.equal(apiCalls,0);
 assert.deepEqual(dec17.symbols,[]);
 assert.equal(dec17.netUSD,0);
 // Reset day -> only post-13:00 KST rows included
 const dec18=await gateDayBreakdown(tradeClient,'2026-12-18',{now,minSince:cut});
 assert.equal(apiCalls,1);
 assert.deepEqual(dec18.symbols.map(s=>s.symbol),['CLOUSDT']);
 assert.equal(dec18.netUSD,40.09);
});

test('GateManualLedger with resetAt purges pre-reset closed trades and events',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gate-manual-reset-'));
 try{
  const cut=GATE_LIVE_HISTORY_RESET_AT;
  const f=path.join(dir,'gate-manual-trades-live.json');
  fs.writeFileSync(f,JSON.stringify({
   version:1,origin:'manual',account:'GATEIO_LIVE',positions:{},
   closed:[
    {symbol:'OLDUSDT',direction:'LONG',openedAt:cut-3600_000,closedAt:cut-1800_000,netUSD:-10,netSource:'EXCHANGE'},
    {symbol:'NEWUSDT',direction:'SHORT',openedAt:cut+60_000,closedAt:cut+600_000,netUSD:25,netSource:'EXCHANGE'},
   ],
   events:[{type:'OPEN',at:cut-3600_000},{type:'CLOSE',at:cut+600_000}],
   claimed:[],since:cut-86400_000,
  }));
  const ml=new GateManualLedger({directory:dir,resetAt:cut,now:()=>cut+700_000,log:()=>{}});
  assert.deepEqual(ml.store.closed.map(x=>x.symbol),['NEWUSDT']);
  assert.equal(ml.store.events.length,1);
  assert.equal(ml.status().netUSD,25);
 }finally{
  fs.rmSync(dir,{recursive:true,force:true});
 }
});
