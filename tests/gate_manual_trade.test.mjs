// Gate 수동 주문 (user 2026-12-11 "그냥 지금 전부 실계좌로 옮겨"): the manual order panel on the Gate.io real account.
// Switch default OFF, cross only, TP / SL only after a market fill, never on a coin the Gate.io scalp holds, one order's
// margin capped at the Gate.io scalp's cap.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {GateManualSwitch,GATE_MANUAL_CONFIRM,GATE_CANCEL_CONFIRM,gateTickerRows,lookupGateTradeSymbol,listGateOrdersForPanel,
 executeGateManualOrder,cancelGateOrder} from '../gate_manual_trade.mjs';
import {realTradeVenue,realTradePanelHTML} from '../public/real_trade.js';
import {gateSwitchesHTML} from '../public/gate_ui.js';

function fakeAdapter({fill=true,failTrigger=false,dual=false,modeWord=null}={}){
 const calls=[];
 return {calls,mode:'LIVE',
  async contracts(){return new Map([['SOLUSDT',{symbol:'SOLUSDT',venueSymbol:'SOL-USDT',tickSize:'0.01',quantityStep:'1',minQuantityBase:'1',contractSizeBase:'1',tradable:true}]])},
  async lastPrice(){return 100},
  async leverage(){return {maxLongLeverage:50,maxShortLeverage:50}},
  async balance(){return {equity:1600,available:1500,inDualMode:dual}},
  async positionMode(){if(modeWord)throw Object.assign(Error('GATEIO_POSITION_MODE_UNSUPPORTED: '+modeWord),{code:'GATEIO_POSITION_MODE_UNSUPPORTED'});return {dualSidePosition:dual}},
  async setLeverage(vs,side,lev){calls.push({op:'lev',vs,side,lev})},
  async placeOrder(o){
   calls.push({op:'order',o});
   if(o.type==='STOP_MARKET'||o.type==='TAKE_PROFIT_MARKET'){if(failTrigger)throw Object.assign(Error('x'),{code:'HTTP_400'});return {orderId:'tr:'+calls.length}}
   return {orderId:String(calls.length),executedQty:o.type==='MARKET'&&fill?o.quantity:'0',status:fill?'FILLED':'CANCELED'};
  },
  async cancelOrder(vs,id){calls.push({op:'cancel',vs,id});return {}}};
}
const base={confirm:GATE_MANUAL_CONFIRM,enabled:true,symbol:'SOL',side:'LONG',orderType:'MARKET',amountMode:'MARGIN_USDT',amount:100,leverage:10};

test('Gate 수동 주문 switch: OFF by default, saved in its own file',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gm-'));
 const s=new GateManualSwitch({directory:dir});
 assert.equal(s.enabled,false);
 assert.equal(s.set(true).enabled,true);
 assert.equal(new GateManualSwitch({directory:dir}).enabled,true);
 assert.equal(new GateManualSwitch({directory:dir}).set(false).enabled,false);
 assert.ok(fs.existsSync(path.join(dir,'gate-manual.json')));
});

test('Gate order refusals: token, switch, isolated, limit with TP / SL, scalp coin, cap, hedge split mode; nothing sent',async()=>{
 const cases=[
  [{confirm:'REAL_MANUAL_ORDER'},'CONFIRM_REQUIRED'],
  [{enabled:false},'GATE_MANUAL_OFF'],
  [{marginMode:'ISOLATED'},'GATE_CROSS_ONLY'],
  [{orderType:'LIMIT',price:99,slPrice:95},'GATE_TPSL_MARKET_ONLY'],
  [{scalpHeld:new Set(['SOLUSDT'])},'GATE_SCALP_HOLDS'],
  [{scalpHeld:new Set(['SOL-USDT'])},'GATE_SCALP_HOLDS'],
  [{amount:400,maxMarginUSD:300},'MANUAL_MARGIN_CAP'],
  [{symbol:'NOPE'},'NO_GATE_CONTRACT'],
 ];
 for(const [o,code] of cases){
  const a=fakeAdapter();
  await assert.rejects(executeGateManualOrder({...base,adapter:a,...o}),e=>e.code===code,code);
  assert.equal(a.calls.length,0,code);
 }
 // Hedge split (dual_plus) is not supported: refused before anything goes out. Hedge (dual) is (next test).
 const a=fakeAdapter({modeWord:'dual_plus'});
 await assert.rejects(executeGateManualOrder({...base,adapter:a}),e=>e.code==='GATEIO_POSITION_MODE_UNSUPPORTED');
 assert.equal(a.calls.length,0);
 await assert.rejects(executeGateManualOrder({...base,adapter:{...fakeAdapter(),mode:'TESTNET'}}),e=>e.code==='GATE_LIVE_UNAVAILABLE');
});

test('Gate market order: leverage, entry, then close-position SL and TP price orders on the closing side',async()=>{
 const a=fakeAdapter();
 const r=await executeGateManualOrder({...base,adapter:a,slPrice:95,tpPrice:110,maxMarginUSD:300});
 assert.equal(r.ok,true);
 assert.deepEqual(a.calls[0],{op:'lev',vs:'SOL-USDT',side:'BOTH',lev:10},'one-way: the one-way leverage');
 const [entry,sl,tp]=a.calls.slice(1).map(c=>c.o);
 assert.equal(entry.symbol,'SOL-USDT');assert.equal(entry.side,'BUY');assert.equal(entry.type,'MARKET');assert.equal(entry.quantity,'10','$100 x 10 / 100');
 assert.equal(entry.closePosition,undefined);assert.equal(entry.reduceOnly,undefined);
 assert.deepEqual([sl.type,sl.side,sl.stopPrice,sl.closePosition],['STOP_MARKET','SELL','95','true']);
 assert.deepEqual([tp.type,tp.side,tp.stopPrice,tp.closePosition],['TAKE_PROFIT_MARKET','SELL','110','true']);
 assert.match(r.summary,/^Gate SOLUSDT 롱 시장가 · 수량 10 .*교차.* · TP 110 · SL 95$/);
 const s=fakeAdapter();
 await executeGateManualOrder({...base,adapter:s,side:'SHORT',slPrice:105});
 assert.deepEqual([s.calls[1].o.side,s.calls[2].o.side,s.calls[2].o.type],['SELL','BUY','STOP_MARKET']);
});

test('Gate market order on a hedge (dual) account: leverage, entry and TP / SL carry the position side',async()=>{
 const a=fakeAdapter({dual:true});
 const r=await executeGateManualOrder({...base,adapter:a,side:'SHORT',slPrice:105,tpPrice:90,maxMarginUSD:300});
 assert.equal(r.ok,true);
 assert.deepEqual(a.calls[0],{op:'lev',vs:'SOL-USDT',side:'SHORT',lev:10});
 const [entry,sl,tp]=a.calls.slice(1).map(c=>c.o);
 assert.deepEqual([entry.side,entry.positionSide,entry.reduceOnly],['SELL','SHORT',undefined]);
 assert.deepEqual([sl.type,sl.side,sl.positionSide,sl.closePosition],['STOP_MARKET','BUY','SHORT','true']);
 assert.deepEqual([tp.type,tp.side,tp.positionSide,tp.closePosition],['TAKE_PROFIT_MARKET','BUY','SHORT','true']);
});

test('Gate market order: no fill means no position and no protective orders; a failed stop is reported, not hidden',async()=>{
 const a=fakeAdapter({fill:false});
 await assert.rejects(executeGateManualOrder({...base,adapter:a,slPrice:95}),e=>e.code==='GATE_NOT_FILLED');
 assert.equal(a.calls.filter(c=>c.op==='order').length,1);
 const b=fakeAdapter({failTrigger:true});
 const r=await executeGateManualOrder({...base,adapter:b,slPrice:95});
 assert.equal(r.ok,true);assert.deepEqual(r.protectErrors,['SL 95: HTTP_400']);
 assert.match(r.summary,/보호 주문 실패/);
});

test('Gate limit order: price on the tick, Post-Only, no TP / SL',async()=>{
 const a=fakeAdapter();
 const r=await executeGateManualOrder({...base,adapter:a,orderType:'LIMIT',price:99.123,postOnly:true});
 const o=a.calls[1].o;
 assert.deepEqual([o.type,o.price,o.timeInForce,o.quantity],['LIMIT','99.12','PostOnly','10']);
 assert.equal(a.calls.length,2);assert.equal(r.executionMode,'POST_ONLY');
});

test('Gate cancel, tickers, info and the order list for the panel',async()=>{
 const a=fakeAdapter();
 await assert.rejects(cancelGateOrder({confirm:'REAL_MANUAL_CANCEL',symbol:'SOL-USDT',orderId:'1',adapter:a}),e=>e.code==='CONFIRM_REQUIRED');
 await assert.rejects(cancelGateOrder({confirm:GATE_CANCEL_CONFIRM,symbol:'SOL',orderId:'1',adapter:a}),e=>e.code==='SYMBOL_REQUIRED');
 const r=await cancelGateOrder({confirm:GATE_CANCEL_CONFIRM,symbol:'SOL-USDT',orderId:'tr:9',adapter:a});
 assert.equal(r.ok,true);assert.deepEqual(a.calls.at(-1),{op:'cancel',vs:'SOL-USDT',id:'tr:9'});
 assert.deepEqual(gateTickerRows([{contract:'SOL_USDT',last:'100',change_percentage:'2.5',volume_24h_quote:'1000',high_24h:'101',low_24h:'90'},{contract:'bad'}]),
  [{symbol:'SOL-USDT',lastPrice:100,priceChangePercent:2.5,quoteVolume:1000,highPrice:101,lowPrice:90}]);
 const info=await lookupGateTradeSymbol({rawSymbol:'sol',adapter:a,availableUSD:1500,scalpHeld:new Set(['SOLUSDT'])});
 assert.deepEqual([info.symbol,info.venueSymbol,info.price,info.maxLeverage.long,info.scalpHolds],['SOLUSDT','SOL-USDT',100,50,true]);
 const tradeClient={async openOrders(){return [{id:5,contract:'SOL_USDT',size:-3,price:'110',create_time:1700000000}]},
  async openTriggers(){return [{id:9,initial:{contract:'SOL_USDT',size:0,close:true,reduce_only:true},trigger:{price:'95',rule:2},create_time:1700000100}]}};
 const orders=await listGateOrdersForPanel({tradeClient,contracts:new Map([['SOLUSDT',{venueSymbol:'SOL_USDT',contractSizeBase:'0.1'}]])});
 assert.deepEqual(orders.map(o=>[o.orderId,o.displaySymbol,o.side,o.type,o.origQty]),[['tr:9','SOLUSDT','SELL','STOP_MARKET',null],['5','SOLUSDT','SELL','LIMIT',0.3]]);
});

test('Gate panel: own API, token and favourites; cross only, no maker first; the switch line',()=>{
 const g=realTradeVenue('GATEIO'),b=realTradeVenue('BINGX');
 assert.deepEqual([g.api,g.confirm,g.cancelConfirm],['/api/real/gate/trade','GATE_MANUAL_ORDER','GATE_MANUAL_CANCEL']);
 assert.deepEqual([b.api,b.confirm],['/api/real/trade','REAL_MANUAL_ORDER']);
 assert.notEqual(g.favKey,b.favKey);
 const st={venue:'GATEIO',open:true,symbol:'SOLUSDT',orderType:'MARKET',marginMode:'CROSSED',leverage:10,amountMode:'MARGIN_USDT',amount:'',
  info:{symbol:'SOLUSDT',price:100,scalpHolds:true,maxLeverage:{long:50}},markets:[],favorites:new Set(),heldPositions:[],openOrders:[]};
 const html=realTradePanelHTML(st);
 assert.doesNotMatch(html,/data-rt-margin="ISOLATED"/);assert.doesNotMatch(html,/data-rt-maker/);
 assert.match(html,/Gate 차트/);assert.match(html,/Gate 단타가 이 종목/);
 assert.match(realTradePanelHTML({...st,orderType:'LIMIT'}),/Gate 지정가 주문에는 TP\/SL을 함께 걸 수 없습니다/);
 const bh=realTradePanelHTML({...st,venue:undefined,info:{symbol:'SOLUSDT',price:100,maxLeverage:{long:50}}});
 assert.match(bh,/data-rt-margin="ISOLATED"/);assert.match(bh,/data-rt-maker/);
 assert.doesNotMatch(gateSwitchesHTML({manual:null}),/수동 주문 패널/);
 assert.match(gateSwitchesHTML({manual:{enabled:false,maxMarginUSD:300}}),/1회 증거금 최대 \$300.*aria-checked="false"[^>]*data-gate-manual-page="on"/s);
 assert.match(gateSwitchesHTML({manual:{enabled:true}}),/aria-checked="true"[^>]*data-gate-manual-page="off"/s);
});

test('server: Gate manual routes need the Gate.io real account, orders the switch; 전체 정지 turns it off',()=>{
 const src=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(src,/if\(!gateLive\|\|!gateManual\)return response\(res,404,\{error:'GATE_MANUAL_UNAVAILABLE'/);
 assert.match(src,/executeGateManualOrder\(\{\s*confirm:body\?\.confirm,enabled:gateManual\.enabled,/);
 assert.match(src,/maxMarginUSD:GATE_MANUAL_MAX_MARGIN_USD/);assert.doesNotMatch(src,/maxMarginUSD:SCALP_GATE_EXEC\.balanceCapUSD/);
 assert.match(src,/if\(gateManual\?\.enabled\)\{gateManual\.set\(false\);stopped\.push\('Gate 수동 주문'\)\}/);
 assert.match(src,/if\(SCALP_GATE_EXEC\.mode==='LIVE'\)\{[\s\S]{0,1000}gateManual=new GateManualSwitch/);
});
