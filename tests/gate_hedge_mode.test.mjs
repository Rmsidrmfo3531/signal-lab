// Gate.io hedge (dual) position mode (user 2026-12-11 "쓴 적이 꽤나 있기 때문에 유지하려고 하는데"): the Gate.io adapter
// speaks the BingX hedge form to the scalp, the trailing actions and the manual panel. A fake Gate.io account in dual
// mode refuses what Gate.io refuses (close:true, auto_size with a size, a reduce-only order that would open, the one-way
// leverage call); no network, no real orders.
import test from 'node:test';
import assert from 'node:assert/strict';
import {GateScalpAdapter,gatePositionModeOf,gateOrderLane} from '../gateio_scalp_adapter.mjs';
import {ScalpExecutor,scalpExecConfig} from '../scalp_executor.mjs';
import {createGatePositionAction,gatePositionRows,tagGateOrigins,listGateOpenOrders} from '../gate_position_actions.mjs';
import {executeGateManualOrder,GATE_MANUAL_CONFIRM} from '../gate_manual_trade.mjs';

const venueErr=(label)=>Object.assign(Error(label),{code:'HTTP_400'});

function fakeMarket(){
 const contracts=new Map([
  ['SOLUSDT',{venue:'GATEIO',symbol:'SOLUSDT',venueSymbol:'SOL_USDT',baseAsset:'SOL',quoteAsset:'USDT',tickSize:'0.01',quantityUnit:'CONTRACT',decimalSizes:false,contractStep:'1',quantityStep:'1',contractSizeBase:'1',minContracts:1,minQuantityBase:'1',tradable:true}],
 ]);
 return {rawContracts:new Map([['SOLUSDT',{name:'SOL_USDT',leverage_max:'50'}]]),
  async loadContracts(){return contracts},
  async tickers(){return [{contract:'SOL_USDT',volume_24h_settle:'120000000',last:String(this.last??100),funding_rate:'0.0001'}]}};
}

/** A Gate.io USDT futures account in a given position mode. Hedge rows: mode dual_long (+size) / dual_short (-size). */
function gateAccount({mode='dual',manual=null,crossLev=10,fill=()=>100}={}){
 const calls=[],orders=new Map(),triggers=new Map();let id=1;
 const lanes={LONG:{size:0,avg:0},SHORT:{size:0,avg:0}};
 if(manual)lanes[manual.side]={size:manual.size,avg:manual.avg??110};
 let lev=crossLev;
 const dual=mode!=='single';
 const row=k=>({contract:'SOL_USDT',mode:k==='LONG'?'dual_long':'dual_short',size:k==='LONG'?lanes.LONG.size:-lanes.SHORT.size,
  entry_price:String(lanes[k].avg),mark_price:String(fill()),unrealised_pnl:'0',margin:'10',leverage:'0',cross_leverage_limit:String(lev)});
 const apply=o=>{
  const s=Number(o.size);
  if(o.close===true&&dual)throw venueErr('INVALID_PARAM_VALUE close');
  if(o.auto_size){if(s!==0||o.reduce_only!==true)throw venueErr('INVALID_PARAM_VALUE auto_size');const k=o.auto_size==='close_long'?'LONG':'SHORT';const q=lanes[k].size;lanes[k].size=0;return q}
  if(o.reduce_only===true){const k=s<0?'LONG':'SHORT',q=Math.min(Math.abs(s),lanes[k].size);if(!(q>0))throw venueErr('REDUCE_ONLY_FAIL');lanes[k].size-=q;return q}
  const k=s>0?'LONG':'SHORT';lanes[k].avg=fill();lanes[k].size+=Math.abs(s);return Math.abs(s);
 };
 const client={mode:'TESTNET',calls,lanes,orders,triggers,
  async account(){return {total:'10000',available:'9000',in_dual_mode:dual,position_mode:mode}},
  async positions(){return dual?['LONG','SHORT'].map(row):[]},
  async position(){if(!dual)return {contract:'SOL_USDT',size:0};return ['LONG','SHORT'].map(row)},
  async dualPositions(c){calls.push({op:'dualPositions',c});if(!dual)throw venueErr('POSITION_NOT_DUAL');return ['LONG','SHORT'].map(row)},
  async setDualCrossLeverage(c,l){calls.push({op:'dualLev',c,l});if(!dual)throw venueErr('POSITION_NOT_DUAL');lev=Number(l);return ['LONG','SHORT'].map(row)},
  async setCrossLeverage(c,l){calls.push({op:'lev',c,l});if(dual)throw venueErr('POSITION_DUAL_MODE');lev=Number(l);return {contract:c,leverage:'0',cross_leverage_limit:String(l)}},
  async placeOrder(o,{beforeSend}={}){const r=beforeSend?.();if(r)throw Object.assign(Error(r),{code:'ENTRY_NOT_SENT'});
   calls.push({op:'order',o});
   if(o.tif==='ioc'&&o.price==='0'){const q=apply(o);const res={id:String(id++),contract:o.contract,size:o.size,left:0,fill_price:String(fill()),status:'finished',text:o.text,is_reduce_only:o.reduce_only===true};orders.set(res.id,res);return {...res,size:o.size===0?(o.auto_size==='close_long'?-q:q):o.size}}
   const res={id:String(id++),contract:o.contract,size:o.size,left:Math.abs(o.size),price:o.price,status:'open',text:o.text,is_reduce_only:o.reduce_only===true,...(o.auto_size?{auto_size:o.auto_size}:{})};orders.set(res.id,res);return res},
  // Gate.io finds an order by its id or by its text (the custom id).
  async getOrder(i){return orders.get(String(i))??[...orders.values()].find(o=>o.text===String(i))??null},
  async cancelOrder(i){calls.push({op:'cancelOrder',i});const o=orders.get(String(i));if(o)o.status='finished';return o},
  async openOrders(){return [...orders.values()].filter(o=>o.status==='open')},
  async placeTrigger(t){calls.push({op:'trigger',t});
   if(t.initial.close===true&&dual)throw venueErr('INVALID_PARAM_VALUE close');
   if(t.initial.reduce_only!==true)throw venueErr('trigger must reduce');
   if(t.initial.auto_size&&Number(t.initial.size)!==0)throw venueErr('auto_size with size');
   const res={id:String(id++),status:'open',initial:{...t.initial},trigger:{...t.trigger}};triggers.set(res.id,res);return {id:res.id}},
  async getTrigger(i){return triggers.get(String(i))??null},
  async cancelTrigger(i){calls.push({op:'cancelTrigger',i});const t=triggers.get(String(i));if(t)t.status='finished';return t},
  async openTriggers(){return [...triggers.values()].filter(t=>t.status==='open')},
  async accountBook(){return []}};
 return client;
}

test('gatePositionModeOf / gateOrderLane read the mode and the side, guess nothing',()=>{
 assert.equal(gatePositionModeOf({in_dual_mode:true}),'dual');
 assert.equal(gatePositionModeOf({in_dual_mode:false}),'single');
 assert.equal(gatePositionModeOf({in_dual_mode:true,position_mode:'dual'}),'dual');
 assert.equal(gatePositionModeOf({in_dual_mode:true,position_mode:'dual_plus'}),'dual_plus');
 assert.equal(gatePositionModeOf({in_dual_mode:true,position_mode:'single'}),'conflict');
 assert.equal(gatePositionModeOf({}),null);
 assert.equal(gateOrderLane({size:3}),'LONG');assert.equal(gateOrderLane({size:-3}),'SHORT');
 assert.equal(gateOrderLane({size:3,is_reduce_only:true}),'SHORT');assert.equal(gateOrderLane({size:-3,reduce_only:true}),'LONG');
 assert.equal(gateOrderLane({size:0,auto_size:'close_long'}),'LONG');assert.equal(gateOrderLane({size:0,order_type:'close-short-position'}),'SHORT');
 assert.equal(gateOrderLane({size:0}),null);
});

test('GateScalpAdapter hedge: positionMode, per-side rows, orders that open and close one side, triggers with auto_size',async()=>{
 const acct=gateAccount({manual:{side:'SHORT',size:3,avg:110}});
 const a=new GateScalpAdapter({tradeClient:acct,market:fakeMarket()});
 assert.deepEqual(await a.positionMode(),{dualSidePosition:true});
 const rows=await a.positions('SOL-USDT');
 assert.deepEqual(rows.map(r=>[r.positionSide,r.positionAmt]),[['SHORT','3']],'the single-contract read answers a list in dual mode');
 // Open LONG (BUY + LONG): no reduce_only.
 await a.placeOrder({symbol:'SOL-USDT',side:'BUY',positionSide:'LONG',type:'MARKET',quantity:'4',clientOrderId:'sc1'});
 let o=acct.calls.at(-1).o;assert.equal(o.size,4);assert.ok(!('reduce_only' in o));assert.ok(!('close' in o));
 // Partial close LONG (SELL + LONG, the executor sends no reduceOnly in hedge mode): reduce-only, negative size.
 await a.placeOrder({symbol:'SOL-USDT',side:'SELL',positionSide:'LONG',type:'MARKET',quantity:'1'});
 o=acct.calls.at(-1).o;assert.equal(o.size,-1);assert.equal(o.reduce_only,true);
 assert.equal(acct.lanes.LONG.size,3);assert.equal(acct.lanes.SHORT.size,3,'the other side is untouched');
 // Exchange stop for the whole LONG side: size 0, auto_size close_long, never close:true.
 const st=await a.placeOrder({symbol:'SOL-USDT',side:'SELL',positionSide:'LONG',type:'STOP_MARKET',stopPrice:'90',closePosition:'true'});
 const t=acct.calls.at(-1).t;assert.deepEqual([t.initial.size,t.initial.auto_size,t.initial.reduce_only,'close' in t.initial,t.trigger.rule],[0,'close_long',true,false,2]);
 assert.equal(st.positionSide,'LONG');
 // A partial take-profit on the SHORT side (BUY + SHORT): size > 0, reduce-only.
 await a.placeOrder({symbol:'SOL-USDT',side:'BUY',positionSide:'SHORT',type:'TAKE_PROFIT_MARKET',stopPrice:'100',quantity:'1'});
 assert.deepEqual([acct.calls.at(-1).t.initial.size,acct.calls.at(-1).t.initial.reduce_only,acct.calls.at(-1).t.trigger.rule],[1,true,2]);
 // Open orders state their side and that they close.
 const oo=await a.openOrders('SOL-USDT');
 const stop=oo.find(x=>x.orderId===st.orderId);assert.deepEqual([stop.positionSide,stop.closePosition],['LONG','true']);
 // Close the whole SHORT side at market: auto_size close_short, size 0.
 await a.placeOrder({symbol:'SOL-USDT',side:'BUY',positionSide:'SHORT',type:'MARKET',closePosition:'true'});
 o=acct.calls.at(-1).o;assert.deepEqual([o.size,o.auto_size,o.reduce_only,'close' in o],[0,'close_short',true,false]);
 assert.equal(acct.lanes.SHORT.size,0);assert.equal(acct.lanes.LONG.size,3);
});

test('GateScalpAdapter hedge: refusals never send (wrong mode, opening trigger, reduce-only opening, one-way order on a dual account)',async()=>{
 const acct=gateAccount();
 const a=new GateScalpAdapter({tradeClient:acct,market:fakeMarket()});
 const sent=()=>acct.calls.filter(c=>c.op==='order'||c.op==='trigger').length;
 await assert.rejects(a.placeOrder({symbol:'SOL-USDT',side:'BUY',positionSide:'LONG',type:'STOP_MARKET',stopPrice:'120',quantity:'1'}),{code:'GATE_HEDGE_TRIGGER_MUST_CLOSE'});
 await assert.rejects(a.placeOrder({symbol:'SOL-USDT',side:'BUY',positionSide:'LONG',type:'MARKET',quantity:'1',reduceOnly:'true'}),{code:'GATE_HEDGE_SIDE_MISMATCH'});
 await assert.rejects(a.placeOrder({symbol:'SOL-USDT',side:'BUY',type:'MARKET',quantity:'1'}),{code:'GATEIO_DUAL_MODE_UNSUPPORTED'});
 assert.equal(sent(),0);
 // A hedge order on a one-way account, and hedge split (dual_plus): refused before anything goes out.
 const one=gateAccount({mode:'single'}),b=new GateScalpAdapter({tradeClient:one,market:fakeMarket()});
 await assert.rejects(b.placeOrder({symbol:'SOL-USDT',side:'BUY',positionSide:'LONG',type:'MARKET',quantity:'1'}),{code:'POSITION_MODE_CHANGED'});
 assert.deepEqual(await b.positionMode(),{dualSidePosition:false});
 const plus=gateAccount({mode:'dual_plus'}),c=new GateScalpAdapter({tradeClient:plus,market:fakeMarket()});
 await assert.rejects(c.positionMode(),{code:'GATEIO_POSITION_MODE_UNSUPPORTED'});
 await assert.rejects(c.placeOrder({symbol:'SOL-USDT',side:'BUY',positionSide:'LONG',type:'MARKET',quantity:'1'}),{code:'GATEIO_POSITION_MODE_UNSUPPORTED'});
 await assert.rejects(c.placeOrder({symbol:'SOL-USDT',side:'BUY',type:'MARKET',quantity:'1'}),{code:'GATEIO_DUAL_MODE_UNSUPPORTED'});
 assert.equal(one.calls.filter(x=>x.op==='order').length+plus.calls.filter(x=>x.op==='order').length,0);
});

test('GateScalpAdapter hedge leverage: one cross leverage for both sides, never changed under an open position',async()=>{
 const acct=gateAccount();const a=new GateScalpAdapter({tradeClient:acct,market:fakeMarket()});
 assert.deepEqual(await a.setLeverage('SOL-USDT','LONG',7),{leverage:7});
 assert.deepEqual(acct.calls.filter(c=>c.op==='dualLev'),[{op:'dualLev',c:'SOL_USDT',l:7}]);
 assert.equal(acct.calls.filter(c=>c.op==='lev').length,0,'the one-way leverage call is never used in dual mode');
 const held=gateAccount({manual:{side:'SHORT',size:2},crossLev:10});const b=new GateScalpAdapter({tradeClient:held,market:fakeMarket()});
 assert.deepEqual(await b.setLeverage('SOL-USDT','LONG',10),{leverage:10},'same leverage: nothing to change');
 await assert.rejects(b.setLeverage('SOL-USDT','LONG',5),{code:'GATE_HEDGE_LEVERAGE_LOCKED'});
 assert.equal(held.calls.filter(c=>c.op==='dualLev').length,0);
 // One-way: the venue's answer is read as {leverage: cross leverage} (leverage "0" means cross).
 const one=gateAccount({mode:'single'});
 assert.deepEqual(await new GateScalpAdapter({tradeClient:one,market:fakeMarket()}).setLeverage('SOL-USDT','BOTH',8),{leverage:8});
});

// ---- ScalpExecutor end to end on a dual-mode Gate.io account (fixtures as in scalp_executor.test.mjs) ----
const I=300000,BUCKET=Math.floor(Date.parse('2026-11-16T03:00:00Z')/I),T0=BUCKET*I+5000;
function crash({move=6,volume=10,lastOpen=(BUCKET-1)*I,wick=.8}={}){
 const rows=[];let p=100;const push=(o,h,l,c,v)=>rows.push([0,o,h,l,c,v]);
 for(let i=0;i<50;i++){const o=p,c=p+(i%2?.05:-.05);push(o,Math.max(o,c)+.1,Math.min(o,c)-.1,c,100);p=c}
 for(let i=0;i<4;i++){const o=p,c=p-move/4;push(o,o+.05,c-.1,c,100*volume*(i===3?1:.5));p=c}
 push(p,p+.15,p-wick,p+.1,80*volume);
 return rows.map((r,i)=>{const t=lastOpen-(rows.length-1-i)*I;return [t,...r.slice(1,6).map(String),t+I-1,String(r[5]*r[4])]});
}
const up4h=now=>Array.from({length:301},(_,i)=>{const t=now-(301-i)*4*3600000-1000,c=50+i*.1;return [t,String(c),String(c+.2),String(c-.2),String(c),'1000',t+4*3600000-1,'1']});
const ENTRY=Number(crash().at(-1)[4]),PX=+(ENTRY+.02).toFixed(2);

test('ScalpExecutor on a dual-mode Gate.io account: LONG entry, exchange stop and targets on the LONG side, a manual SHORT left alone',async()=>{
 let mark=PX;
 const acct=gateAccount({manual:{side:'SHORT',size:3,avg:110},fill:()=>mark});
 const market=fakeMarket();market.last=PX;
 const a=new GateScalpAdapter({tradeClient:acct,market,now:()=>clock.t});
 const clock={t:T0};
 const ex=new ScalpExecutor({config:{...scalpExecConfig({}),venue:'GATEIO',management:'CURRENT',stopLossEnabled:true,scaleIn:false,minScore:0,highScoreSizeMult:1,riskPct:.5,makerEntry:false,makerExit:false,scaleInMinStepPct:0,profitOnlyTargetMarginPct:0,minProfitRoePct:10,partialTakeFrac:.5,earlyFallbackMin:15},
  client:a,contracts:s=>a.contracts(s),tickers:async()=>[{symbol:'SOL-USDT',quoteVolume:'90000000'}],
  candles:async(s,iv)=>iv==='5m'?[...crash(),[BUCKET*I,'100','100','100','100','1',BUCKET*I+I-1,'1']]:up4h(clock.t),
  priceOf:async()=>mark,markOf:async()=>101,balance:async()=>({equity:10000,available:9000}),gate:()=>({ok:true}),isBusy:()=>false,
  boxRetestEligible:()=>true,now:()=>clock.t});
 ex.arm();
 const st=await ex.scan();assert.equal(st.entered,1,JSON.stringify(ex.store.skips));
 const p=ex.store.open[0];assert.equal(p.hedge,true);
 const orders=acct.calls.filter(c=>c.op==='order').map(c=>c.o),trig=acct.calls.filter(c=>c.op==='trigger').map(c=>c.t);
 const entry=orders[0];assert.ok(entry.size>0);assert.ok(!('reduce_only' in entry),'the entry opens');
 assert.equal(acct.lanes.LONG.size,entry.size);assert.equal(p.size,entry.size,'size from the LONG row only');
 assert.ok(trig.length>=1,'protective orders placed');
 assert.ok(trig.every(t=>t.initial.reduce_only===true&&!('close' in t.initial)),'every trigger only reduces, never close:true');
 assert.ok(trig.every(t=>t.initial.auto_size?t.initial.auto_size==='close_long'&&t.initial.size===0:t.initial.size<0),'all on the LONG side');
 // The manual SHORT already runs at 10x, the leverage the scalp wants: read through the dual-mode call, left as is.
 assert.ok(acct.calls.some(c=>c.op==='dualPositions'));assert.equal(acct.calls.filter(c=>c.op==='lev'||c.op==='dualLev').length,0);
 // Reconcile with both rows: our LONG stays as is, the SHORT is never ours.
 clock.t+=30000;await ex.reconcile();assert.equal(ex.store.open.length,1);assert.equal(ex.store.open[0].size,entry.size);
 // Time exit: the close goes out reduce-only on the LONG side; the manual SHORT stays.
 clock.t=BUCKET*I+2*3600000;mark=ENTRY+.3;market.last=mark;await ex.reconcile();
 const closes=acct.calls.filter(c=>c.op==='order').map(c=>c.o).slice(1);
 assert.ok(closes.length>=1&&closes.every(o=>o.reduce_only===true&&(o.size<0||o.auto_size==='close_long')),JSON.stringify(closes));
 assert.equal(acct.lanes.LONG.size,0);assert.equal(acct.lanes.SHORT.size,3,'the other side is never closed by us');
 assert.equal(ex.store.open.length,0);
});

test('Gate trailing actions and open orders on a dual-mode account: each close and stop names the position side',async()=>{
 const acct=gateAccount({manual:{side:'LONG',size:4,avg:90},fill:()=>100});
 acct.lanes.SHORT={size:2,avg:110};
 const a=new GateScalpAdapter({tradeClient:acct,market:fakeMarket()});
 const read=async()=>tagGateOrigins(gatePositionRows(await a.positions()),new Set());
 const rows=await read();assert.deepEqual(rows.map(r=>[r.direction,r.positionSide,r.size]).sort(),[['LONG','LONG',4],['SHORT','SHORT',2]]);
 const act=createGatePositionAction({adapter:a,readPositions:read});
 const stop=await act({symbol:'SOLUSDT',direction:'LONG',action:'SET_STOP_LOSS',stopPrice:95});
 assert.equal(stop.ok,true,JSON.stringify(stop));
 const t=acct.calls.filter(c=>c.op==='trigger').at(-1).t;assert.deepEqual([t.initial.auto_size,t.initial.size,t.trigger.rule],['close_long',0,2]);
 const half=await act({symbol:'SOLUSDT',direction:'SHORT',action:'CLOSE_HALF'});
 assert.equal(half.ok,true,JSON.stringify(half));assert.equal(acct.lanes.SHORT.size,1);assert.equal(acct.lanes.LONG.size,4);
 const all=await act({symbol:'SOLUSDT',direction:'SHORT',action:'CLOSE_ALL'});
 assert.equal(all.ok,true,JSON.stringify(all));assert.equal(acct.lanes.SHORT.size,0);assert.equal(acct.lanes.LONG.size,4);
 // The stop is listed on the LONG lane only (a user TP / SL on the SHORT lane would not protect the LONG).
 const list=await listGateOpenOrders(acct);
 const mine=list.find(o=>o.orderId===stop.orderId);assert.deepEqual([mine.positionSide,mine.side,mine.closePosition],['LONG','SELL',true]);
});

test('Gate manual order on a dual-mode account: the order, leverage and TP / SL carry the side; dual_plus is refused',async()=>{
 const acct=gateAccount({fill:()=>100});
 const a=new GateScalpAdapter({tradeClient:acct,market:fakeMarket()});
 const base={confirm:GATE_MANUAL_CONFIRM,enabled:true,symbol:'SOL',side:'SHORT',orderType:'MARKET',amountMode:'MARGIN_USDT',amount:'50',leverage:5,slPrice:'110',adapter:Object.assign(a,{mode:'LIVE'}),maxMarginUSD:300};
 const r=await executeGateManualOrder(base);
 assert.equal(r.ok,true);
 const open=acct.calls.find(c=>c.op==='order').o;assert.ok(open.size<0);assert.ok(!('reduce_only' in open));
 assert.equal(acct.lanes.SHORT.size,-open.size);
 const sl=acct.calls.find(c=>c.op==='trigger').t;assert.deepEqual([sl.initial.auto_size,sl.initial.size,sl.trigger.rule],['close_short',0,1]);
 assert.deepEqual(acct.calls.find(c=>c.op==='dualLev'),{op:'dualLev',c:'SOL_USDT',l:5});
 // Another leverage while the coin holds a position: refused before any order.
 const n=acct.calls.filter(c=>c.op==='order').length;
 await assert.rejects(executeGateManualOrder({...base,side:'LONG',leverage:10,slPrice:null}),e=>e.code==='GATE_HEDGE_LEVERAGE_LOCKED');
 assert.equal(acct.calls.filter(c=>c.op==='order').length,n);
 const plus=gateAccount({mode:'dual_plus'});
 await assert.rejects(executeGateManualOrder({...base,adapter:Object.assign(new GateScalpAdapter({tradeClient:plus,market:fakeMarket()}),{mode:'LIVE'})}),e=>e.code==='GATEIO_POSITION_MODE_UNSUPPORTED');
 assert.equal(plus.calls.filter(c=>c.op==='order').length,0);
});

test('GateScalpAdapter: an order answers the client id it was sent or looked up with (Gate.io keeps only t- + 26 chars)',async()=>{
 const acct=gateAccount({mode:'single'});const a=new GateScalpAdapter({tradeClient:acct,market:fakeMarket()});
 const cid='scb8b30e88d1586cc4a99f63e1e12';
 const sent=await a.placeOrder({symbol:'SOL-USDT',side:'BUY',type:'MARKET',quantity:'2',clientOrderId:cid});
 assert.equal(sent.clientOrderId,cid,'the market-exit check compares this id with its own');
 assert.equal((await a.getOrder('SOL-USDT',{clientOrderId:cid})).clientOrderId,cid);
 assert.equal((await a.getOrder('SOL-USDT',{clientOrderId:'someone-else'})),null);
});

// ---- The exchange hard stop on Gate.io (BLESS, 86 open orders, 2026-12-11): the scalp must know its own trigger order ----
async function hardStopRun({mutate,config={}}={}){
 let mark=PX;
 const acct=gateAccount({fill:()=>mark});
 const market=fakeMarket();market.last=PX;
 const clock={t:T0};
 const a=new GateScalpAdapter({tradeClient:acct,market,now:()=>clock.t});
 const events=[];
 const ex=new ScalpExecutor({config:{...scalpExecConfig({}),venue:'GATEIO',management:'CURRENT',stopLossEnabled:false,scaleIn:false,minScore:0,highScoreSizeMult:1,riskPct:.5,makerEntry:false,makerExit:false,scaleInMinStepPct:0,profitOnlyTargetMarginPct:0,minProfitRoePct:10,partialTakeFrac:.5,earlyFallbackMin:15,hardStopRoePct:85,...config},
  client:a,contracts:s=>a.contracts(s),tickers:async()=>[{symbol:'SOL-USDT',quoteVolume:'90000000'}],
  candles:async(s,iv)=>iv==='5m'?[...crash(),[BUCKET*I,'100','100','100','100','1',BUCKET*I+I-1,'1']]:up4h(clock.t),
  priceOf:async()=>mark,markOf:async()=>101,balance:async()=>({equity:10000,available:9000}),gate:()=>({ok:true}),isBusy:()=>false,
  boxRetestEligible:()=>true,now:()=>clock.t,onEvent:e=>events.push(e)});
 ex.arm();
 const st=await ex.scan();assert.equal(st.entered,1,JSON.stringify(ex.store.skips));
 clock.t+=61000;await ex.reconcile();
 const p=ex.store.open[0];
 assert.ok(p.hardStopOrderId,'the hard stop went out: '+JSON.stringify(events.map(e=>e.type)));
 const hard=()=>[...acct.triggers.values()].filter(t=>t.status==='open'&&Math.abs(Number(t.trigger.price)-p.hardStopPrice)<=p.hardStopPrice*0.002);
 if(mutate)await mutate({acct,p,hard});
 for(let i=0;i<5;i++){clock.t+=61000;await ex.reconcile()}
 return {acct,p,ex,events,hard};
}

test('Gate hard stop: reconciling every minute keeps one exchange hard stop, never a new copy each time',async()=>{
 const {p,ex,events,hard}=await hardStopRun();
 assert.equal(ex.store.open.length,1);
 assert.equal(hard().length,1,'one hard stop on the exchange after five reconciles');
 assert.equal(hard()[0].id,p.hardStopOrderId.slice(3));
 assert.equal(events.filter(e=>e.type==='HARD_STOP_UPDATED').length,0,'no replacement while the price is the same');
});

test('Gate hard stop: extra copies of its own hard stop are cancelled, the user stop is left alone',async()=>{
 const {acct,p,events,hard}=await hardStopRun({mutate:({acct,p})=>{
  const src=acct.triggers.get(p.hardStopOrderId.slice(3));
  for(const n of ['901','902','903']){acct.triggers.set(n,{...src,id:n,initial:{...src.initial},trigger:{...src.trigger}});p.stopIds.push('tr:'+n)}
  // The user's own stop on the same side, far away: not in stopIds, never touched.
  acct.triggers.set('950',{...src,id:'950',initial:{...src.initial},trigger:{...src.trigger,price:'1'}});
 }});
 assert.equal(hard().length,1,'the three copies are gone');
 assert.equal(acct.triggers.get('950').status,'open','the user stop stays');
 assert.ok(events.some(e=>e.type==='HARD_STOP_DUPLICATES_CLEARED'&&e.count===3));
 assert.ok(!p.stopIds.some(x=>['tr:901','tr:902','tr:903'].includes(x)));
});

test('Gate hard stop: a cancel that fails is reported, not passed in silence',async()=>{
 const {events}=await hardStopRun({mutate:({acct,p})=>{
  // The recorded stop now sits elsewhere (as after the average moved): the scalp replaces it and cancels the old one.
  acct.triggers.get(p.hardStopOrderId.slice(3)).trigger.price=String(p.hardStopPrice*0.5);
  acct.cancelTrigger=async()=>{throw Object.assign(Error('ORDER_NOT_FOUND'),{code:'HTTP_400'})};
 }});
 assert.ok(events.some(e=>e.type==='HARD_STOP_CANCEL_FAILED'&&/HTTP_400/.test(e.reason)),JSON.stringify(events.map(e=>e.type)));
});

test('GateScalpAdapter trigger orders read back with type, side and trigger price (one-way and hedge)',async()=>{
 const {gateTriggerType}=await import('../gateio_scalp_adapter.mjs');
 assert.equal(gateTriggerType('SELL',2),'STOP_MARKET');assert.equal(gateTriggerType('BUY',1),'STOP_MARKET');
 assert.equal(gateTriggerType('SELL',1),'TAKE_PROFIT_MARKET');assert.equal(gateTriggerType('BUY',2),'TAKE_PROFIT_MARKET');
 // Hedge: the side comes from auto_size.
 const dual=gateAccount();const ad=new GateScalpAdapter({tradeClient:dual,market:fakeMarket()});
 await ad.positionMode();
 const placed=await ad.placeOrder({symbol:'SOL-USDT',side:'SELL',positionSide:'LONG',type:'STOP_MARKET',stopPrice:'90',closePosition:'true'});
 assert.equal(placed.type,'STOP_MARKET');assert.equal(placed.side,'SELL');assert.equal(placed.stopPrice,'90');
 const fresh=new GateScalpAdapter({tradeClient:dual,market:fakeMarket()});await fresh.positionMode();
 const [o]=(await fresh.openOrders('SOL-USDT')).filter(x=>x.orderId===placed.orderId);
 assert.equal(o.type,'STOP_MARKET');assert.equal(o.side,'SELL');assert.equal(o.stopPrice,'90');assert.equal(o.positionSide,'LONG');
 // One-way whole close (size 0, close:true): Gate keeps no side, the adapter remembers the one it placed.
 const one=gateAccount({mode:'single'});const a1=new GateScalpAdapter({tradeClient:one,market:fakeMarket()});
 const tp=await a1.placeOrder({symbol:'SOL-USDT',side:'BUY',type:'TAKE_PROFIT_MARKET',stopPrice:'80',closePosition:'true'});
 const [r]=(await a1.openOrders('SOL-USDT')).filter(x=>x.orderId===tp.orderId);
 assert.equal(r.type,'TAKE_PROFIT_MARKET');assert.equal(r.side,'BUY');assert.equal(r.stopPrice,'80');
});

// ---- Order ids saved before 2026-12-11 lost their last digits (int64 read as a number) ----
const BIG='2033851588807757824',BIG_ROUNDED=String(JSON.parse(BIG));

test('Gate hard stop: a copy recorded under a rounded id is still known as its own and cancelled',async()=>{
 const {acct,events,hard}=await hardStopRun({mutate:({acct,p})=>{
  const src=acct.triggers.get(p.hardStopOrderId.slice(3));
  acct.triggers.set(BIG,{...src,id:BIG,initial:{...src.initial},trigger:{...src.trigger}});
  p.stopIds.push('tr:'+BIG_ROUNDED);
 }});
 assert.equal(acct.triggers.get(BIG).status,'finished','the copy with the long id is cancelled by its real id');
 assert.equal(hard().length,1);
 assert.ok(events.some(e=>e.type==='HARD_STOP_DUPLICATES_CLEARED'));
});

test('Gate entry left in doubt: a resting entry order found in the open orders is cancelled before the position is dropped',async()=>{
 const ORDER='299207900263708423',cid='scENTRYCHECK0001';
 const {acct,ex,events}=await hardStopRun({mutate:({acct,p})=>{
  acct.lanes.LONG.size=0;acct.lanes.SHORT.size=0;
  for(const t of acct.triggers.values())t.status='finished';
  acct.orders.set(ORDER,{id:ORDER,contract:'SOL_USDT',size:-3,left:3,price:'100.5',status:'open',text:'t-'+cid,is_reduce_only:false});
  p.status='UNKNOWN';p.unknownOrder={makerClientOrderId:cid,makerOrderId:String(JSON.parse(ORDER))};
  // The old lookup by the rounded id finds nothing (Gate.io: ORDER_NOT_FOUND).
  const get=acct.getOrder.bind(acct);acct.getOrder=async i=>String(i)===String(JSON.parse(ORDER))?null:get(i);
 }});
 assert.equal(acct.orders.get(ORDER).status,'finished','the resting entry order is cancelled, not left on the book');
 assert.ok(acct.calls.some(c=>c.op==='cancelOrder'&&String(c.i)===ORDER),'cancelled by its listed (exact) id');
 assert.equal(ex.store.open.length,0,'then the position goes');
 assert.ok(events.some(e=>e.type==='ENTRY_NOT_FILLED'));
});

test('Gate hard stop: an order list that cannot be read never adds another copy of a stop seen minutes ago',async()=>{
 const {acct,hard}=await hardStopRun({mutate:({acct})=>{acct.openTriggers=async()=>{throw Object.assign(Error('TOO_MANY_REQUESTS'),{code:'HTTP_429'})}}});
 assert.equal(hard().length,1,'still one hard stop after five checks with the list unreadable');
 assert.equal(acct.calls.filter(c=>c.op==='trigger').length,1);
});

test('GateScalpAdapter hedge leverage: a never-held contract (read answers POSITION_NOT_FOUND) still gets its leverage set',async()=>{
 const notFound=()=>Object.assign(Error('HTTP_400: POSITION_NOT_FOUND (GET /futures/usdt/dual_comp/positions/AT_USDT)'),{code:'HTTP_400'});
 const acct=gateAccount();
 acct.dualPositions=async c=>{acct.calls.push({op:'dualPositions',c});throw notFound()};
 acct.positions=async()=>[];
 const a=new GateScalpAdapter({tradeClient:acct,market:fakeMarket()});
 assert.deepEqual(await a.setLeverage('SOL-USDT','SHORT',10),{leverage:10});
 assert.deepEqual(acct.calls.filter(c=>c.op==='dualLev'),[{op:'dualLev',c:'SOL_USDT',l:10}]);
 // The full list still shows a held side: the leverage is never changed under it.
 const held=gateAccount({manual:{side:'LONG',size:3},crossLev:5});
 const listRows=await held.positions();
 held.dualPositions=async()=>{throw notFound()};
 held.positions=async()=>listRows;
 await assert.rejects(new GateScalpAdapter({tradeClient:held,market:fakeMarket()}).setLeverage('SOL-USDT','SHORT',10),{code:'GATE_HEDGE_LEVERAGE_LOCKED'});
 assert.equal(held.calls.filter(c=>c.op==='dualLev').length,0);
 // Any other error, or an unreadable list, still fails closed.
 const other=gateAccount();other.dualPositions=async()=>{throw Object.assign(Error('HTTP_500: SERVER_ERROR'),{code:'HTTP_500'})};
 await assert.rejects(new GateScalpAdapter({tradeClient:other,market:fakeMarket()}).setLeverage('SOL-USDT','LONG',10),{code:'HTTP_500'});
 const bad=gateAccount();bad.dualPositions=async()=>{throw notFound()};bad.positions=async()=>{throw Object.assign(Error('HTTP_502'),{code:'HTTP_502'})};
 await assert.rejects(new GateScalpAdapter({tradeClient:bad,market:fakeMarket()}).setLeverage('SOL-USDT','LONG',10),{code:'HTTP_502'});
 assert.equal(other.calls.filter(c=>c.op==='dualLev').length+bad.calls.filter(c=>c.op==='dualLev').length,0);
});

test('Gate rejects ambiguous positions before filtering or changing leverage, including HTTP 404 fallback',async()=>{
 const acct=gateAccount(),a=new GateScalpAdapter({tradeClient:acct,market:fakeMarket()});
 const held={contract:'SOL_USDT',mode:'dual_long',size:'3'};
 for(const rows of [null,{},[null],[{size:0}],...[undefined,null,'','  ','?',false,[],NaN,Infinity,'0x0'].map(size=>[{...held,size}]),[held,held]]){
  acct.dualPositions=acct.position=acct.positions=async()=>rows;
  for(const read of [()=>a.positions(),()=>a.positions('SOL-USDT'),()=>a.setLeverage('SOL-USDT','SHORT',10)])await assert.rejects(read,{code:'GATE_POSITIONS_UNREADABLE'});
 }
 acct.position=async()=>({contract:'BTC_USDT',size:0});
 await assert.rejects(a.positions('SOL-USDT'),{code:'GATE_POSITIONS_UNREADABLE'});
 acct.dualPositions=acct.position=async()=>{throw venueErr404()};
 function venueErr404(){return Object.assign(Error('not found'),{code:'HTTP_404'})}
 acct.positions=async()=>[held];
 assert.equal((await a.positions('SOL-USDT'))[0].positionAmt,'3');
 await assert.rejects(a.setLeverage('SOL-USDT','SHORT',10),{code:'GATE_HEDGE_LEVERAGE_LOCKED'});
 acct.dualPositions=async()=>[{contract:'SOL_USDT',mode:'dual_short',size:0}];
 await assert.rejects(a.setLeverage('SOL-USDT','SHORT',10),{code:'GATE_HEDGE_LEVERAGE_LOCKED'});
 assert.equal(acct.calls.filter(c=>c.op==='dualLev').length,0);
 acct.positions=async()=>[{...held,contract:'UNKNOWN_USDT'}];
 await assert.rejects(a.positions(),{code:'GATE_CONTRACT_UNKNOWN'});
});

test('Gate unreadable size never cancels protection or books a phantom close. Recovery needs both endpoints.',async()=>{
 let bulk,single;
 const {acct,p,ex,events,hard}=await hardStopRun({mutate:({acct})=>{
  bulk=acct.positions;single=acct.position;
  acct.positions=acct.position=async()=>[{contract:'SOL_USDT',mode:'dual_long'}];
 }});
 assert.ok(acct.lanes.LONG.size>0);
 assert.equal(ex.store.open[0],p);assert.equal(hard().length,1);
 assert.equal(ex.runtimeSummary().blocked,'GATE_SYNC_PAUSED');
 assert.equal(events.filter(e=>e.type==='GATE_SYNC_PAUSED').length,1);
 acct.positions=bulk;await ex.reconcile();
 assert.equal(ex.runtimeSummary().blocked,'GATE_SYNC_PAUSED');
 acct.position=single;await ex.reconcile();
 assert.equal(ex.runtimeSummary().blocked,null);
 assert.equal(events.filter(e=>e.type==='GATE_SYNC_RECOVERED').length,1);
 assert.ok(p.hardStopSeenAt>0);assert.equal(hard().length,1);
});

test('Gate confirms a pending exit by symbol even after repeated bulk omissions',async()=>{
 const {ex,hard,p}=await hardStopRun({mutate:({acct,p})=>{acct.positions=async()=>[];p.exitReason='MAX_HOLD'}});
 assert.equal(ex.store.open[0],p);assert.equal(hard().length,1);
});

test('Gate order read faults pause new exposure until the order list recovers',async()=>{
 let list;
 const {acct,ex,hard,events}=await hardStopRun({mutate:({acct})=>{list=acct.openTriggers;acct.openTriggers=async()=>[null]}});
 assert.equal(ex.runtimeSummary().blocked,'GATE_SYNC_PAUSED');assert.equal(hard().length,1);
 acct.openTriggers=list;await ex.reconcile();
 assert.equal(ex.runtimeSummary().blocked,null);
 const {scalpEventText}=await import('../scalp_telegram.mjs');
 assert.match(scalpEventText(events.find(e=>e.type==='GATE_SYNC_PAUSED')),/주문 조회 반복 실패/);
 assert.match(scalpEventText(events.find(e=>e.type==='GATE_SYNC_RECOVERED')),/조회 복구/);
});

test('Gate balance outages pause exposure without removing hard stops, and do not re-arm user pauses',async()=>{
 const {ex,hard,events}=await hardStopRun();
 const read=ex.balance;
 ex.balance=async()=>{throw Error('disconnected')};
 await ex.reconcile();assert.equal(ex.runtimeSummary().blocked,'GATE_SYNC_PAUSED');
 await ex.reconcile();assert.equal(events.filter(e=>e.type==='GATE_SYNC_PAUSED'&&e.stage==='balance').length,1);
 ex.balance=async()=>({equity:100,available:null});await ex.reconcile();
 assert.equal(ex.runtimeSummary().blocked,'GATE_SYNC_PAUSED');
 ex.disarm('MANUAL');ex.balance=read;await ex.reconcile();
 assert.equal(ex.runtimeSummary().blocked,'NOT_ARMED');assert.equal(ex.armed,false);assert.equal(hard().length,1);
});

test('an isolated or missing leverage response never confirms a Gate cross setting',async()=>{
 const acct=gateAccount(),adapter=new GateScalpAdapter({tradeClient:acct,market:fakeMarket()});
 for(const row of [null,{leverage:'10',cross_leverage_limit:'10'},{cross_leverage_limit:'10'}]){
  acct.setDualCrossLeverage=async()=>row;
  assert.equal((await adapter.setLeverage('SOL-USDT','SHORT',10)).leverage,undefined);
 }
});

test('Gate incomplete balances cannot stand in for a fresh wallet read. A real zero is valid.',async()=>{
 const acct=gateAccount(),a=new GateScalpAdapter({tradeClient:acct,market:fakeMarket()});
 for(const b of [{total:'100'},{available:'50'},{total:'100',available:false},{total:null,available:'0'}]){
  acct.account=async()=>b;
  await assert.rejects(a.balance(),{code:'GATE_BALANCE_UNREADABLE'});
 }
 acct.account=async()=>({total:'100',available:'0'});
 assert.equal((await a.balance()).available,0);
});

// ---- Scalp and manual apart (user 2026-12-12 "수동은 내가 알아서 tp sl 추매 다 할테니까 수동은 절대 건들지마") ----
test('Gate hard stop (ownSizeStops): a sized reduce-only stop for the scalp size only, so a manual position on the same side survives it',async()=>{
 const {acct,p,ex,hard}=await hardStopRun({config:{ownSizeStops:true}});
 const own=p.size;assert.ok(own>0);
 const open=hard();assert.equal(open.length,1,'one hard stop');
 const t=open[0];
 assert.equal(t.initial.auto_size,undefined,'never a whole-side close (auto_size)');
 assert.notEqual(t.initial.close,true,'never a whole-position close');
 assert.equal(t.initial.reduce_only,true);
 assert.equal(Number(t.initial.size),-own,'the scalp size only');
 // The user opens 7 more by hand on the same LONG side; the scalp clamps to its own size, the stop stays the scalp size.
 acct.lanes.LONG.size+=7;
 for(let i=0;i<3;i++){ex.now=ex.now;await ex.reconcile()}
 const after=hard();assert.equal(after.length,1);assert.equal(Number(after[0].initial.size),-own);
 // The stop fires: only the scalp part closes, the manual 7 stay.
 const before=acct.lanes.LONG.size;
 const s=Number(after[0].initial.size),q=Math.min(Math.abs(s),acct.lanes.LONG.size);acct.lanes.LONG.size-=q;
 assert.equal(acct.lanes.LONG.size,before-own);assert.ok(acct.lanes.LONG.size>=7,'the manual position is left');
});

test('Gate hard stop (ownSizeStops): an old whole-side stop or a stop for another size is replaced by one for the scalp size',async()=>{
 const {acct,p,hard}=await hardStopRun({config:{ownSizeStops:true},mutate:({acct,p})=>{
  // An old whole-side stop (placed before 2026-12-12) recorded as its own, at the same price.
  const src=acct.triggers.get(p.hardStopOrderId.slice(3));
  src.initial={...src.initial,size:0,auto_size:'close_long'};
  delete p.hardStopQty;
 }});
 const open=hard();assert.equal(open.length,1,'one hard stop: '+JSON.stringify(open));
 assert.equal(open[0].initial.auto_size,undefined);
 assert.equal(Number(open[0].initial.size),-p.size);
});

test('Gate.io scalp config sets ownSizeStops; the server runs no Gate trailing on manual positions',async()=>{
 const {scalpGateExecConfig}=await import('../gateio_scalp_adapter.mjs');
 const live=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
 assert.equal(live.ownSizeStops,true);
 const fs=await import('node:fs');
 const src=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(src,/gateTrailing\s*=\s*new RealTrailingManager/,'no Gate trailing manager');
 assert.doesNotMatch(src,/createGatePositionAction\(/,'no Gate position actions on manual positions');
 assert.doesNotMatch(src,/gateTrailing\.evaluate\(/,'nothing evaluates manual Gate positions');
});

// ---- Manual never feeds the scalp (user 2026-12-12 "수동 매매와 단타 매매는 서로 절대로 관여하면 안된다") ----
test('Gate (ownSizeStops): an entry whose answer was lost is recovered at its own size; a manual position on the lane stays manual',async()=>{
 const {acct,p,ex,events}=await hardStopRun({config:{ownSizeStops:true},mutate:({acct,p})=>{
  p.status='UNKNOWN';delete p.unknownOrder;acct.lanes.LONG.size+=7;
 }});
 const own=Number(p.initialQty??p.qty);
 assert.equal(p.status,'OPEN');
 assert.equal(p.size,own,'only the size the scalp sent');
 assert.equal(p.manualQty,7);assert.equal(p.manualSeen,true,'not settled from the coin account book');
 assert.ok(events.some(e=>e.type==='MANUAL_FIRST'&&e.reason==='MANUAL_ON_LANE'));
 assert.ok(acct.lanes.LONG.size>=7,'the manual 7 is still there');
 assert.equal(ex.store.open.length,1);
});

test('Gate (ownSizeStops): a closed scalp trade is settled from its own window only, so a manual trade on the coin right after it is not booked to the scalp',async()=>{
 const book=[];
 const {acct,p,ex}=await hardStopRun({config:{ownSizeStops:true},mutate:({acct})=>{
  acct.accountBook=async q=>book.filter(r=>r.time>=Number(q.from)&&r.time<=Number(q.to));
 }});
 // The scalp's position is gone (its stop fired), then a manual trade on SOL closes 60 s later.
 acct.lanes.LONG.size=0;
 let t=ex.now();ex.now=()=>t;
 for(let i=0;i<5&&!ex.store.closed.some(c=>c.id===p.id);i++){t+=61000;await ex.reconcile()}
 const x=ex.store.closed.find(c=>c.id===p.id);assert.ok(x,'closed');const t0=t;
 book.push({type:'pnl',contract:'SOL_USDT',change:'-5',time:Math.floor(x.closedAt/1000)-1},{type:'fee',contract:'SOL_USDT',change:'-0.5',time:Math.floor(x.closedAt/1000)-1},
  {type:'pnl',contract:'SOL_USDT',change:'+400',time:Math.floor(x.closedAt/1000)+60});
 // Past the settle delay (the fake clock moves with each reconcile in the helper only).
 t=t0+200000;await ex.reconcile();
 assert.equal(x.netSource,'EXCHANGE');
 assert.equal(x.netUSD,-5.5,'the manual +400 a minute later is not the scalp\'s');
});
