import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeIncome} from '../exchange_pnl.mjs';
import {createDailyPnl} from '../daily_pnl.mjs';
import {AccountAlerts,formatScalpStatusReply} from '../account_alerts.mjs';
import {CopyExecutor,copyConfig} from '../copy_executor.mjs';
import {analyticsHTML,copyHTML,scalpDetailsHTML,setAnalyticsOpen,setAnalyticsTab,setScalpSimOpen,resetScalpSimParams} from '../public/live_control.js';

const T0=Date.parse('2026-11-20T06:00:00Z'); // 15:00 KST

test('exchange_pnl bySymbol includes displaySymbol and daily_pnl caches costSummary without altering status()',async()=>{
 const rows=[
  {symbol:'NCSKANTHROPIC2USD-USDT',incomeType:'REALIZED_PNL',income:'14.1155',time:T0,tranId:'1'},
  {symbol:'NCSKANTHROPIC2USD-USDT',incomeType:'TRADING_FEE',income:'-0.6143',time:T0+1000,tranId:'2'},
  {symbol:'BTC-USDT',incomeType:'REALIZED_PNL',income:'12.4118',time:T0+2000,tranId:'3'},
  {symbol:'BTC-USDT',incomeType:'TRADING_FEE',income:'-43.1642',time:T0+3000,tranId:'4'},
  {symbol:'BTC-USDT',incomeType:'FUNDING_FEE',income:'-0.3903',time:T0+4000,tranId:'5'},
 ];
 const s=summarizeIncome(rows,null,{since:T0-1000,now:T0+10000});
 const anth=s.bySymbol.find(x=>x.symbol==='NCSKANTHROPIC2USD-USDT');
 assert.equal(anth.displaySymbol,'ANTHROPICUSDT');
 const btc=s.bySymbol.find(x=>x.symbol==='BTC-USDT');
 assert.equal(btc.displaySymbol,'BTC-USDT');

 const d=createDailyPnl({resetAt:T0-1000,now:()=>T0+10000,client:{income:async()=>rows}});
 await d.refresh();
 // status() keeps its exact original keys
 assert.deepEqual(Object.keys(d.status()).sort(),['at','availableSince','byDay','error','errorAt','resetAt','since']);
 const costs=d.costSummary();
 assert.equal(costs.realizedPnlUSD,26.5273);
 assert.equal(costs.feesUSD,-43.7785);
 assert.equal(costs.fundingUSD,-0.3903);
 assert.equal(costs.bySymbol.length,2);
});

test('scalp simulator defaults sync with live server settings (trendMode=record -> off, stopLossEnabled=false -> minNetRR=0)',()=>{
 resetScalpSimParams();
 setScalpSimOpen(true);
 const htmlRecord=scalpDetailsHTML({
  mode:'TESTNET',credentials:true,armed:true,
  settings:{minMovePct:5,trendMode:'record',zoneSignals:true,stopLossEnabled:false,minNetRR:1,sides:['LONG','SHORT']},
  stats:{},
 });
 assert.match(htmlRecord,/<option value="off" selected>OFF \(모두 허용\)<\/option>/);
 assert.match(htmlRecord,/name="minNetRR"[^>]*value="0"/);

 const htmlStrict=scalpDetailsHTML({
  mode:'TESTNET',credentials:true,armed:true,
  settings:{minMovePct:6,trendMode:'on',zoneSignals:false,stopLossEnabled:true,minNetRR:1.2,sides:['LONG']},
  stats:{},
 });
 assert.match(htmlStrict,/<option value="on" selected>ON \(역추세 제외\)<\/option>/);
 assert.match(htmlStrict,/name="minNetRR"[^>]*value="1\.2"/);
 assert.match(htmlStrict,/<option value="LONG" selected>롱만<\/option>/);
 setScalpSimOpen(false);
});

test('CopyExecutor retries transient openOrders read once and avoids duplicate LATE_ENTRY on repeated VENUE_POSITION_EXISTS',async()=>{
 let openCalls=0,placed=0;
 const client={
  positionMode:async()=>({dualSidePosition:false}),
  positions:async()=>[],
  openOrders:async sym=>{
   openCalls++;
   if(openCalls<=2)throw Object.assign(Error('network blip'),{code:'NETWORK_UNREACHABLE'});
   return [];
  },
  setMarginType:async()=>({}),
  setLeverage:async()=>({leverage:10}),
  placeOrder:async()=>{placed++;return {orderId:'1',avgPrice:'100',executedQty:'1'}},
  balance:async()=>({balance:{equity:'3000',availableMargin:'2500'}}),
 };
 const ex=new CopyExecutor({
  config:copyConfig({COPY_SIZING:'MIN_ORDER',COPY_STOPS:'off'},'TESTNET'),
  client,auditOrders:true,goneRecheckMs:10,sleep:async()=>{},
  contractOf:async()=>({symbol:'BTCUSDT',venueSymbol:'BTC-USDT',tradable:true,tickSize:'0.1',quantityStep:'0.001',minQuantityBase:'0.001',minNotionalUSDT:2}),
  markOf:async()=>100,balance:async()=>({equity:3000,available:2500}),now:()=>T0,
 });
 await ex.reconcile();
 const r=await ex.handle({id:1,date:T0,text:'📌 포지션 진입\n🪙 BTCUSDT  🟢 Long  ×10\n수량 1\n진입가 100 USDT'});
 assert.equal(r.ok,true);
 assert.equal(openCalls,3,'scoped fail -> account fail -> 1 transient retry succeeds');
 assert.equal(placed,1);

 // Repeated VENUE_POSITION_EXISTS on trader adds should not double-log LATE_ENTRY
 const client2={
  ...client,
  positions:async()=>[{symbol:'BTC-USDT',positionAmt:'5',avgPrice:'100',positionSide:'BOTH'}],
  openOrders:async()=>[],
 };
 const ex2=new CopyExecutor({
  config:copyConfig({COPY_SIZING:'MIN_ORDER',COPY_STOPS:'off'},'TESTNET'),
  client:client2,goneRecheckMs:10,sleep:async()=>{},
  contractOf:async()=>({symbol:'BTCUSDT',venueSymbol:'BTC-USDT',tradable:true,tickSize:'0.1',quantityStep:'0.001',minQuantityBase:'0.001',minNotionalUSDT:2}),
  markOf:async()=>100,balance:async()=>({equity:3000,available:2500}),now:()=>T0,
 });
 await ex2.handle({id:10,date:T0,text:'📌 포지션 진입\n🪙 BTCUSDT  🟢 Long  ×10\n수량 1\n진입가 100 USDT'});
 await ex2.handle({id:11,date:T0+60000,text:'📊 포지션 변경\n🪙 BTCUSDT  🟢 Long\n수량 1 → 2\n현재가 100 USDT'});
 assert.equal(ex2.status().events.filter(e=>e.type==='LATE_ENTRY').length,0,'no redundant LATE_ENTRY after VENUE_POSITION_EXISTS');
 assert.equal(ex2.status().events.filter(e=>e.reason==='VENUE_POSITION_EXISTS').length,2);
});
