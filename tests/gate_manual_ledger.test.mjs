// Gate 수동 매매 기록 (user 2026-12-11 "매매에 대한 기록도 추가해줘야지 똑같이" / "넣어줘"): manual positions on the Gate.io
// real account recorded with a 수동 tag and settled from the account book. Read-only: the ledger has no order path.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {GateManualLedger,GATE_MANUAL_LEDGER_FILE} from '../gate_manual_ledger.mjs';
import {gateManualTradesHTML} from '../public/gate_ui.js';

const T0=Date.UTC(2026,11,11,7,0,0);
const row=(symbol,direction,size,extra={})=>({symbol,venueSymbol:symbol.replace(/USDT$/,'-USDT'),direction,size,avg:100,mark:101,leverage:10,positionSide:'BOTH',origin:'manual',...extra});
const dir=()=>fs.mkdtempSync(path.join(os.tmpdir(),'gate-manual-'));
function ledger({income=[],scalp=[],reserved=new Map(),clock={t:T0},directory=null}={}){
 const calls=[];
 const l=new GateManualLedger({directory,now:()=>clock.t,scalpRecords:()=>scalp,scalpReserved:()=>reserved,
  incomeRows:async(since,now)=>{calls.push({since,now});return income.filter(r=>r.time>=since&&r.time<=now)}});
 return {l,calls,clock};
}

test('a manual position seen on 2 reads opens; gone on 2 reads closes; the account book settles it (EXCHANGE)',async()=>{
 const income=[
  {symbol:'BTCUSDT',incomeType:'TRADING_FEE',income:'-0.05',time:T0+12000},
  {symbol:'BTCUSDT',incomeType:'REALIZED_PNL',income:'2.5',time:T0+65000},
  {symbol:'BTCUSDT',incomeType:'TRADING_FEE',income:'-0.06',time:T0+65000},
  {symbol:'ETHUSDT',incomeType:'REALIZED_PNL',income:'9',time:T0+65000}];
 const {l,clock}=ledger({income});
 l.observe([],T0);                                    // first read: nothing held
 l.observe([row('BTCUSDT','LONG',0.01)],T0+10000);
 assert.equal(Object.keys(l.store.positions).length,0,'one read is not enough');
 l.observe([row('BTCUSDT','LONG',0.01)],T0+15000);
 assert.equal(l.status().open.length,1);
 assert.equal(l.status().open[0].openedAt,T0+10000);
 l.observe([],T0+60000);l.observe([],T0+65000);
 assert.equal(l.status().closed.length,1);
 assert.equal(l.status().closed[0].netSource,'PENDING');
 assert.equal(l.status().closed[0].closedAt,T0+60000);
 clock.t=T0+90000;await l.settle();
 const x=l.status().closed[0];
 assert.equal(x.netSource,'EXCHANGE');
 assert.equal(x.netUSD,2.39);
 assert.equal(x.origin,'manual');
 const s=l.status();
 assert.equal(s.settled,1);assert.equal(s.wins,1);assert.equal(s.winRatePct,100);assert.equal(s.netUSD,2.39);
});

test('the same read time twice counts once; a blip of one missing read does not close',()=>{
 const {l}=ledger();
 l.observe([],T0);
 l.observe([row('SOLUSDT','SHORT',3)],T0+5000);l.observe([row('SOLUSDT','SHORT',3)],T0+5000);
 assert.equal(l.status().open.length,0);
 l.observe([row('SOLUSDT','SHORT',3)],T0+10000);
 assert.equal(l.status().open.length,1);
 l.observe([],T0+15000);l.observe([row('SOLUSDT','SHORT',3)],T0+20000);
 assert.equal(l.status().open.length,1);assert.equal(l.status().closed.length,0);
});

test('positions open at the first read are adopted at once; scalp-tagged rows are never recorded',()=>{
 const {l}=ledger({scalp:[{symbol:'XRPUSDT',direction:'LONG',openedAt:T0-60000}]});
 l.observe([row('BTCUSDT','LONG',1),row('XRPUSDT','LONG',50,{origin:'scalp'})],T0);
 const open=l.status().open;
 assert.equal(open.length,1);assert.equal(open[0].symbol,'BTCUSDT');assert.equal(open[0].adoptedAtStart,true);
});

test('adds and reductions are counted; the size and average follow the venue',()=>{
 const {l}=ledger();
 l.observe([],T0);
 l.observe([row('BTCUSDT','LONG',1)],T0+5000);l.observe([row('BTCUSDT','LONG',1)],T0+10000);
 l.observe([row('BTCUSDT','LONG',2,{avg:102})],T0+15000);
 l.observe([row('BTCUSDT','LONG',0.5,{mark:110})],T0+20000);
 const p=l.status().open[0];
 assert.equal(p.adds,1);assert.equal(p.reduces,1);assert.equal(p.size,0.5);assert.equal(p.maxSize,2);
});

test('the Gate scalp traded the coin in the window: MIXED_WITH_SCALP with the estimate, the account book is not read',async()=>{
 const scalp=[{symbol:'BTCUSDT',openedAt:T0+20000,closedAt:T0+40000}];
 const {l,calls,clock}=ledger({scalp,income:[{symbol:'BTCUSDT',incomeType:'REALIZED_PNL',income:'5',time:T0+61000}]});
 l.observe([],T0);
 l.observe([row('BTCUSDT','LONG',1)],T0+5000);l.observe([row('BTCUSDT','LONG',1)],T0+10000);
 l.observe([],T0+60000);l.observe([],T0+65000);
 clock.t=T0+100000;await l.settle();
 const x=l.status().closed[0];
 assert.equal(x.netSource,'MIXED_WITH_SCALP');
 assert.equal(calls.length,0);
 assert.ok(Number.isFinite(x.netUSD));
 assert.equal(l.status().confirmed,0);assert.equal(l.status().estimated,1);
});

test('a record whose coin the scalp takes is frozen and closes as MIXED_WITH_SCALP',async()=>{
 const scalp=[];
 const {l,clock}=ledger({scalp});
 l.observe([],T0);
 l.observe([row('ETHUSDT','SHORT',1)],T0+5000);l.observe([row('ETHUSDT','SHORT',1)],T0+10000);
 scalp.push({symbol:'ETHUSDT',direction:'SHORT',openedAt:T0+14000});
 l.observe([row('ETHUSDT','SHORT',3,{origin:'scalp'})],T0+15000);
 l.observe([row('ETHUSDT','SHORT',3,{origin:'scalp'})],T0+20000);
 assert.equal(l.status().open[0].size,1,'frozen at the manual size');
 assert.ok(l.status().open[0].mergedIntoScalp);
 l.observe([],T0+25000);l.observe([],T0+30000);
 clock.t=T0+60000;await l.settle();
 assert.equal(l.status().closed[0].netSource,'MIXED_WITH_SCALP');
});

test('no closing row in the account book: PENDING until the deadline, then ESTIMATE; read errors also wait',async()=>{
 const {l,clock}=ledger({income:[]});
 l.observe([],T0);
 l.observe([row('BTCUSDT','LONG',1)],T0+5000);l.observe([row('BTCUSDT','LONG',1)],T0+10000);
 l.observe([],T0+20000);l.observe([],T0+25000);
 clock.t=T0+60000;await l.settle();
 assert.equal(l.status().closed[0].netSource,'PENDING');
 clock.t=T0+20000+5*60000+1;await l.settle();
 const x=l.status().closed[0];
 assert.equal(x.netSource,'ESTIMATE');assert.equal(x.incomeMissing,'NO_CLOSE_INCOME');
 const bad=new GateManualLedger({now:()=>T0+60000,incomeRows:async()=>{throw Object.assign(Error('HTTP_500'),{code:'HTTP_500'})}});
 bad.observe([],T0);bad.observe([row('BTCUSDT','LONG',1)],T0+5000);bad.observe([row('BTCUSDT','LONG',1)],T0+10000);
 bad.observe([],T0+20000);bad.observe([],T0+25000);
 await bad.settle();
 assert.equal(bad.status().closed[0].netSource,'PENDING');assert.equal(bad.status().closed[0].settleError,'HTTP_500');
});

test('account-book rows used once are not counted again for the next trade of the coin',async()=>{
 const income=[{symbol:'BTCUSDT',incomeType:'REALIZED_PNL',income:'1',time:T0+21000}];
 const {l,clock}=ledger({income});
 l.observe([],T0);
 l.observe([row('BTCUSDT','LONG',1)],T0+5000);l.observe([row('BTCUSDT','LONG',1)],T0+10000);
 l.observe([],T0+20000);l.observe([],T0+25000);
 clock.t=T0+50000;await l.settle();
 assert.equal(l.status().closed[0].netUSD,1);
 l.observe([row('BTCUSDT','SHORT',1)],T0+30000);l.observe([row('BTCUSDT','SHORT',1)],T0+35000);
 l.observe([],T0+40000);l.observe([],T0+45000);
 clock.t=T0+70000;await l.settle();
 const short=l.status().closed.find(x=>x.direction==='SHORT');
 assert.equal(short.netSource,'PENDING','the old row is claimed, no new close row yet');
});

test('the records survive a restart (own file); an unreadable file is left alone and nothing is written',()=>{
 const d=dir();
 const a=new GateManualLedger({directory:d,now:()=>T0});
 a.observe([row('BTCUSDT','LONG',1)],T0);
 const file=path.join(d,GATE_MANUAL_LEDGER_FILE);
 assert.ok(fs.existsSync(file));
 const b=new GateManualLedger({directory:d,now:()=>T0});
 assert.equal(b.status().open.length,1);
 fs.writeFileSync(file,'{broken');
 const c=new GateManualLedger({directory:d,now:()=>T0});
 assert.equal(c.unreadable,true);
 c.observe([row('ETHUSDT','LONG',1)],T0+1000);
 assert.equal(fs.readFileSync(file,'utf8'),'{broken');
});

test('the ledger has no order path',()=>{
 const src=fs.readFileSync(new URL('../gate_manual_ledger.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(src,/placeOrder|cancelOrder|setLeverage|placeTrigger|setMarginType/);
});

test('page: 수동 tag, stats, source labels; nothing when the ledger is not set up',()=>{
 assert.equal(gateManualTradesHTML(null),'');
 const html=gateManualTradesHTML({ok:true,open:[{symbol:'SOLUSDT',direction:'SHORT',openedAt:T0,leverage:5,unrealized:-1.2}],
  closed:[{symbol:'BTCUSDT',direction:'LONG',openedAt:T0-600000,closedAt:T0,netUSD:2.39,netSource:'EXCHANGE'},
   {symbol:'ETHUSDT',direction:'SHORT',openedAt:T0-600000,closedAt:T0,netUSD:-1,netSource:'MIXED_WITH_SCALP'}],
  closedTotal:2,settled:2,estimated:1,pending:0,winRatePct:50,profitFactor:2.39,netUSD:1.39});
 assert.match(html,/수동 매매 기록/);
 assert.match(html,/vp-badge manual">수동/);
 assert.match(html,/승률 <b>50%/);
 assert.match(html,/거래소 확정/);assert.match(html,/단타와 섞여 추정/);
 assert.match(html,/\+\$1\.39/);
 assert.match(html,/기록 중 <b>1개/);
 assert.match(gateManualTradesHTML({ok:true,open:[],closed:[],settled:0}),/아직 종료된 수동 매매가 없습니다/);
 const page=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 assert.match(page,/id="gateManualTrades"/);
});

// ENAUSDT 2026-12-20 (Sung "Ena는 수동으로만 진행했는데 왜 단타까지 포함이 되는지 의문"): the scalp checked an ENA short for a few
// seconds (reserved, then MANUAL_FIRST); the position read tagged the manual long 'scalp' and the record froze.
test('a scalp reservation alone never freezes a manual record; a wrongly frozen one is unfrozen and re-settled',async()=>{
 const reserved=new Map(),income=[{symbol:'ENAUSDT',incomeType:'REALIZED_PNL',income:'40',time:T0+200000},{symbol:'ENAUSDT',incomeType:'TRADING_FEE',income:'-1',time:T0+200000}];
 const {l,clock}=ledger({reserved,income});
 l.observe([],T0);
 l.observe([row('ENAUSDT','LONG',100)],T0+5000);l.observe([row('ENAUSDT','LONG',100)],T0+10000);
 reserved.set('ENAUSDT','SHORT');
 l.observe([row('ENAUSDT','LONG',100,{origin:'scalp',mark:120})],T0+15000);
 reserved.delete('ENAUSDT');
 const p=l.status().open[0];
 assert.equal(p.mergedIntoScalp,undefined,'not frozen');assert.equal(p.mark,120,'still tracked');
 // a new coin and side the scalp is entering right now is the scalp's, not a new manual record
 reserved.set('SOLUSDT','LONG');
 l.observe([row('ENAUSDT','LONG',100),row('SOLUSDT','LONG',5,{origin:'scalp'})],T0+20000);
 l.observe([row('ENAUSDT','LONG',100),row('SOLUSDT','LONG',5,{origin:'scalp'})],T0+25000);
 assert.equal(l.status().open.length,1);
 l.observe([],T0+190000);l.observe([],T0+195000);
 clock.t=T0+260000;await l.settle();
 const x=l.status().closed[0];assert.equal(x.netSource,'EXCHANGE');assert.equal(x.netUSD,39);
});

test('records frozen by a reservation before the fix are checked again and settled from the account book',async()=>{
 const d=dir(),file=path.join(d,GATE_MANUAL_LEDGER_FILE);
 const frozen={id:'ENAUSDT|LONG|1',key:'ENAUSDT|LONG',origin:'manual',symbol:'ENAUSDT',direction:'LONG',status:'CLOSED',openedAt:T0,sizeSinceAt:T0,closedAt:T0+100000,
  size:100,avg:0.13,mergedIntoScalp:T0+50000,estimateUSD:244.77,netUSD:244.77,netSource:'MIXED_WITH_SCALP',settledAt:T0+130000};
 const other={...frozen,id:'XRPUSDT|LONG|1',key:'XRPUSDT|LONG',symbol:'XRPUSDT',netUSD:5,estimateUSD:5};
 fs.writeFileSync(file,JSON.stringify({version:1,positions:{},closed:[frozen,other],events:[],claimed:[],since:T0}));
 const income=[{symbol:'ENAUSDT',incomeType:'REALIZED_PNL',income:'30',time:T0+90000},{symbol:'ENAUSDT',incomeType:'TRADING_FEE',income:'-0.5',time:T0+90000}];
 const scalp=[{symbol:'XRPUSDT',direction:'SHORT',openedAt:T0+20000,closedAt:T0+40000}];
 const clock={t:T0+86400000};
 const {l}=ledger({directory:d,income,scalp,clock});
 assert.equal(l.hasPending(),true);
 await l.settle();
 const byS=Object.fromEntries(l.status().closed.map(x=>[x.symbol,x]));
 assert.equal(byS.ENAUSDT.netSource,'EXCHANGE');assert.equal(byS.ENAUSDT.netUSD,29.5);assert.equal(byS.ENAUSDT.frozenEstimateUSD,244.77);
 assert.equal(byS.XRPUSDT.netSource,'MIXED_WITH_SCALP','the scalp really traded XRP: stays mixed');
 assert.equal(l.hasPending(),false);
 const again=ledger({directory:d,income,scalp,clock}).l;
 assert.equal(again.hasPending(),false,'checked once only');
});
