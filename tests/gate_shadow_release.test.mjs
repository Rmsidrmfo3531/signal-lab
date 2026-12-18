import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {GateUniverseShadow,shadowRules,GATE_UNIVERSE_SHADOW_FILE} from '../gate_universe_shadow.mjs';
import {gateLiveRunConfig,scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {GateMarketData} from '../gateio_market.mjs';
import {normalizeBook} from '../venue_market_data.mjs';
import {shadowComparisonHTML} from '../public/gate_virtual_ui.js';

const I=300000,fx={rate:1345.97,source:'test'},capitalUSD=9200000/fx.rate;
function fixture(directory){
 const cfg=gateLiveRunConfig(scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'}),{});
 const state={at:Date.UTC(2026,11,18,3,0,45),price:100,qty:1000000,busy:false};
 const contracts=Array.from({length:200},(_,i)=>({name:'T'+(i+1)+'_USDT',in_delisting:false,quanto_multiplier:'0.01',order_price_round:'0.01',order_size_min:1}));
 const market={
  contracts:async()=>contracts,
  tickers:async()=>contracts.map((c,i)=>({contract:c.name,last:state.move&&(state.allTail?i>=120:i===120||i===150)?108:100,
   volume_24h_settle:i<120?2e6-i:i<150?6e5-i:3e5-i})),
  klines:async(sym,tf,n)=>{
   if(tf==='5m'&&(!state.move||!['T1USDT','T121USDT','T151USDT'].includes(sym)))return [];
   const step=tf==='5m'?I:tf==='1h'?3600000:14400000;
   const end=Math.floor(state.at/step)*step;
   const rows=Array.from({length:n},(_,i)=>{
    const px=tf==='4h'?10+i*.3:100.3;
    return [end+(i-n)*step,px,px+.1,px-.1,px,500,end+(i+1-n)*step-1];
   });
   if(tf==='5m'){
    rows.at(-4)[2]=106;rows.at(-1)[3]=99.1;rows.at(-1)[4]=100;rows.at(-1)[5]=5000;
   }
   return rows;
  },
  book:async()=>{
   if(state.flip)state.busy=true;
   const t=state.at;
   return normalizeBook('GATEIO',{current:t/1000,bids:[{p:state.price-.01,s:state.qty}],asks:[{p:state.price+.01,s:state.qty}]},{now:t,receivedAt:t});
  }
 };
 const rules=shadowRules(cfg);
 const run=(more={})=>new GateUniverseShadow({directory,capitalUSD,startFx:fx,market,rules,now:()=>state.at,watchlist:[],isLiveBusy:()=>state.busy,...more});
 return {run,state};
}
async function seeded(dir){
 const {run,state}=fixture(dir),runner=run();
 await runner.scan();
 state.at+=I;state.move=true;
 const res=await runner.scan();
 assert.equal(res.signalsFound,3);
 return {run,state,runner};
}
test('Gate paper comparison — identical inputs yield A, C50, D with distinct eligible ranks and persistent cash flows',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gate-u-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const {state,runner,run}=await seeded(dir);
 const s=runner.status();
 assert.deepEqual(s.eligible,{A:120,C50:150,D:200});
 const books=Object.values(s.books);
 assert.deepEqual(books.map(b=>b.openCount),[1,2,3]);
 assert.deepEqual(books.map(b=>b.hoursKst[12].entries),[1,2,3]);
 assert.deepEqual(books.map(b=>b.capitalUSD),[capitalUSD,capitalUSD,capitalUSD]);
 assert.equal(s.books.C50.open.find(p=>p.symbol==='T121USDT').isTail,true);
 const html=shadowComparisonHTML(s,state.at);
 assert.match(html,/9,200,000/);assert.match(html,/우선 검증/);assert.doesNotMatch(html,/T151USDT/);assert.match(shadowComparisonHTML(s,state.at,{id:'D'}),/T151USDT/);
 assert.equal(shadowComparisonHTML({enabled:false}),'');
 assert.deepEqual(fs.readdirSync(dir),[GATE_UNIVERSE_SHADOW_FILE]);
 const next=run({capitalUSD:100,startFx:null});
 assert.equal(next.status().startFx.rate,fx.rate);
 assert.equal(next.status().capitalUSD,capitalUSD);
 assert.equal((await next.scan()).skipped,'ALREADY_SCANNED');
 state.at+=60000;state.price=102;
 await next.reconcile();assert.equal(next.status().books.A.open[0].runner,true);
 state.at+=60000;state.price=101;
 await next.reconcile();
 const result=next.status();
 for(const b of Object.values(result.books)){
  assert.equal(b.openCount,0);
  const day=Object.values(b.byDay)[0];
  assert.ok(Math.abs(day.netUSD-b.realizedUSD)<.01);
  assert.ok(Math.abs(day.feesUSD-b.costs.feesUSD)<.01);
 }
 assert.equal(result.books.C50.vsA.commonTrades,1);
 assert.equal(result.books.D.vsA.newTailTrades,2);
 assert.equal(result.books.D.vsA.pendingDiffUSD,0);
 assert.deepEqual(run().status().books.C50.vsA,result.books.C50.vsA);
});
test('Gate paper comparison — a busy scan defers all accounts, insufficient depth never fabricates an exit',async()=>{
 const {runner,state}=await seeded(null);
 state.at+=7*3600000;state.price=97;state.flip=true;
 await runner.reconcile();
 assert.ok(runner.status().books.A.open[0].mark===100);
 state.flip=state.busy=false;state.qty=1;
 await runner.reconcile();
 assert.equal(runner.status().books.A.open[0].quotePending,true);
 assert.equal(runner.status().books.A.trades,0);
 state.qty=1000000;state.at+=15000;
 await runner.reconcile();
 assert.equal(runner.status().books.A.trades,1);
 assert.equal(runner.status().books.A.recentClosed[0].reason,'MAX_HOLD');
});
test('isolated public depth requests ask for 20 levels without populating any five-level cache',async()=>{
 const now=Date.now();
 const m=new GateMarketData({now:()=>now,fetcher:async(url,opt)=>{
  const u=new URL(url);
  assert.equal(opt.method,'GET');assert.equal(u.searchParams.get('limit'),'20');
  assert.equal(u.searchParams.get('contract'),'BTC_USDT');
  return Response.json({current:now/1000,bids:[{p:'99',s:10}],asks:[{p:'101',s:20}]});
 }});
 const b=await m.depthBook('BTCUSDT');
 assert.equal(b.levels.sizeUnit,'CONTRACT');assert.equal(m.bookCache.size,0);
});
test('a burst in the expansion group can displace an A signal and is attributed to scan coverage',async()=>{
 const {run,state}=fixture(null),runner=run();
 await runner.scan();state.move=state.allTail=true;state.at+=I;await runner.scan();
 const {A,C50,D}=runner.status().books;
 assert.equal(A.openCount,1);assert.equal(C50.openCount,2);
 assert.equal(D.openCount,2);assert.equal(D.missedBase.byScan,1);
 assert.equal(D.missedBase.bySlot,0);
});

test('Gate comparison uses paper components with no close actions, distinct tabs and its own monthly view',async()=>{
 const {runner,state}=await seeded(null);
 const before=JSON.stringify(runner.store);
 const s=runner.status({historyBook:'C50'});
 assert.equal(JSON.stringify(runner.store),before);
 assert.ok(s.books.C50.open[0].qty>0);
 assert.equal(s.books.C50.open[0].holdCapAt,s.books.C50.open[0].openedAt+360*60000);
 s.startedAt=Date.UTC(2026,10,4);
 const html=shadowComparisonHTML(s,state.at,{month:'2026-11'});
 assert.equal(html.match(/data-gu-book=/g).length,3);
 assert.match(html,/data-gu-book="C50" aria-pressed="true"/);
 for(const part of ['tn-metrics','tn-scalp-card','거래소 호가 중간값','A 대비 총손익 차이','gateCompareClosed','data-cal-ym="2026-11"','T121USDT'])assert.ok(html.includes(part),part);
 assert.doesNotMatch(html,/data-gate-paper-close|data-testnet-close|T151USDT|NaN|undefined/);
 const base=shadowComparisonHTML(s,state.at,{id:'A'});
 assert.match(base,/data-cal-ym="2026-12"/);
 assert.doesNotMatch(base,/T121USDT|T151USDT/);
});

test('only the selected book expands to 500 closed trades, counts use the daily ledger across pages',async()=>{
 const {runner,state}=await seeded(null);
 for(const b of Object.values(runner.store.books)){
  b.closed=Array.from({length:501},(_,i)=>({symbol:'COIN'+i+'USDT',netUSD:1,openedAt:state.at-60000,closedAt:state.at,steps:1,direction:'SHORT',reason:'TP'}));
  b.trades=b.wins=501;
  b.byDay['2026-12-18']={wins:501,trades:501,netUSD:501};
 }
 const lengths=s=>Object.values(s.books).map(b=>b.recentClosed.length);
 assert.deepEqual(lengths(runner.status()),[20,20,20]);
 assert.deepEqual(lengths(runner.status({historyBook:'unknown'})),[20,20,20]);
 const s=runner.status({historyBook:'C50'});
 assert.deepEqual(lengths(s),[20,500,20]);
 const html=shadowComparisonHTML(s,state.at,{page:1});
 assert.match(html,/501승 0패/);
 assert.match(html,/COIN490USDT/);
 assert.doesNotMatch(html,/COIN500USDT|NaN|undefined/);
 assert.match(html,/2 \/ 50쪽/);
});
