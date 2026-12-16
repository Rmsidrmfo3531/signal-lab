import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHmac} from 'node:crypto';
import {bingxSign,gateSign,BingXTradeClient,GateTradeClient,LIVE_HOSTS} from '../live_clients.mjs';
import {liveConfig,liveQuantity,preflight,bingxOrders,gateOrders,liveClientId} from '../live_orders.mjs';

const NOW=Date.parse('2026-11-10T12:00:00Z');
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'live-exec-'));
const BINGX_SECRET='bingx-test-secret-value-0123456789',GATE_SECRET='gate-test-secret-value-0123456789';

test('signatures reproduce the official examples (BingX openssl example, Gate.io SDK formula)',()=>{
 // echo -n 'recvWindow=0&symbol=BTC-USDT&timestamp=1696751141337' | openssl dgst -sha256 -hmac 'SECRET_KEY'
 assert.equal(bingxSign({symbol:'BTC-USDT',recvWindow:0,timestamp:1696751141337},'SECRET_KEY'),'fe041f159118c90ac13eab4d32f9e2d75b80ca6fe17ca8acd290aba864753ce2');
 // gate_api.ApiClient.gen_sign with a fixed timestamp
 assert.equal(gateSign({method:'POST',path:'/api/v4/futures/usdt/orders',query:'',body:'{"contract":"BTC_USDT","size":10}',timestamp:'1700000000'},'gate-secret'),
  'a4e446d4f4649e11100dcb56f9bc4496440d6abcdc2d5f07d1fb2962208e27f7eb908628b3acfc9a04c90eba366ddc83aa45f329f311d55f957dcf8a20559fc8');
});

// ---- Mock venues that verify every signature exactly as documented ---------------
function mockBingX({mode='TESTNET',available=()=>'1000',margin='ISOLATED',maxLev=50,marginFail=false,hedge=false,modeFail=false,entry='ok',stopAttached=true,positionAmt=()=>'0.20',stopPlacement='ok',rows=null}={}){
 const calls=[],orders=[];let id=1000;
 const fetcher=async(url,options)=>{
  const u=new URL(url),q=Object.fromEntries([...u.searchParams].filter(([k])=>k!=='signature'));
  assert.equal(u.origin,LIVE_HOSTS.BINGX[mode]);assert.equal(options.headers['X-BX-APIKEY'],'bingx-key');
  assert.equal(u.searchParams.get('signature'),createHmac('sha256',BINGX_SECRET).update(Object.keys(q).sort().map(k=>`${k}=${q[k]}`).join('&')).digest('hex'),'BingX signature');
  assert.ok(!url.includes(BINGX_SECRET));
  const call={method:options.method,path:u.pathname,params:q};calls.push(call);
  if(u.pathname==='/openApi/swap/v3/user/balance')return json({code:0,data:[{asset:'USDT',balance:'1000',equity:'1000',availableMargin:available()}]});
  if(u.pathname==='/openApi/swap/v2/trade/marginType'&&options.method==='GET')return json({code:0,data:{marginType:margin}});
  if(u.pathname==='/openApi/swap/v2/trade/marginType'&&options.method==='POST'){if(marginFail)return json({code:80001,msg:'position exists'});margin=q.marginType;return json({code:0,data:{}})}
  if(u.pathname==='/openApi/swap/v2/trade/leverage'&&options.method==='GET')return json({code:0,data:{longLeverage:5,shortLeverage:5,maxLongLeverage:maxLev,maxShortLeverage:maxLev}});
  if(u.pathname==='/openApi/swap/v2/trade/leverage'&&options.method==='POST')return json({code:0,data:{symbol:q.symbol,leverage:Number(q.leverage)}});
  if(u.pathname==='/openApi/swap/v1/positionSide/dual')return modeFail?json({code:100500,msg:'busy'}):json({code:0,data:{dualSidePosition:hedge}});
  if(u.pathname==='/openApi/swap/v2/trade/order'&&options.method==='POST'){
   if(q.type==='MARKET'&&!q.reduceOnly){
    if(entry==='timeout')throw TypeError('fetch failed');
    if(entry==='reject')return json({code:101204,msg:'Insufficient margin'});
    const o={orderID:String(++id),type:'MARKET',clientOrderId:q.clientOrderId,status:'FILLED'};orders.push(o);
    if(stopAttached&&q.stopLoss)orders.push({orderID:String(++id),type:'STOP_MARKET',...(q.positionSide!=='BOTH'?{positionSide:q.positionSide}:{})});
    return json({code:0,data:{order:o}});
   }
   if(q.type==='STOP_MARKET'&&stopPlacement==='fail')return json({code:109400,msg:'stop rejected'});
   const o={orderID:String(++id),type:q.type,clientOrderId:q.clientOrderId};orders.push(o);return json({code:0,data:{order:o}});
  }
  if(u.pathname==='/openApi/swap/v2/trade/order'&&options.method==='GET'){
   const o=orders.find(x=>x.clientOrderId===q.clientOrderId);return o?json({code:0,data:{order:o}}):json({code:80016,msg:'order not exist'});
  }
  if(u.pathname==='/openApi/swap/v2/trade/order'&&options.method==='DELETE'&&globalThis.__bingxAutoCancel){const i=orders.findIndex(o=>o.orderID===q.orderId);if(i<0)return json({code:109400,msg:'order not exist'});orders.splice(i,1);return json({code:0,data:{order:{orderID:q.orderId}}})}
  if(u.pathname==='/openApi/swap/v2/trade/order'&&options.method==='DELETE'){const i=orders.findIndex(o=>o.orderID===q.orderId);if(i>=0)orders.splice(i,1);return json({code:0,data:{order:{orderID:q.orderId}}})}
  if(u.pathname==='/openApi/swap/v2/trade/openOrders')return json({code:0,data:{orders:orders.filter(o=>o.type!=='MARKET')}});
  if(u.pathname==='/openApi/swap/v2/user/positions')return json({code:0,data:rows?rows():[{symbol:'ETH-USDT',positionAmt:positionAmt(),avgPrice:'100.02',positionSide:'LONG'}]});
  throw Error('unexpected '+u.pathname);
 };
 return {calls,orders,client:new BingXTradeClient({apiKey:'bingx-key',secret:BINGX_SECRET,mode,fetcher,now:()=>NOW})};
}
function mockGate({dual=false,fill=20,stop='ok',size=()=>20}={}){
 const calls=[];let id=50;
 const fetcher=async(url,options)=>{
  const u=new URL(url),body=options.body??'';
  assert.equal(u.origin,LIVE_HOSTS.GATEIO.TESTNET);assert.equal(options.headers.KEY,'gate-key');
  assert.equal(options.headers.SIGN,gateSign({method:options.method,path:u.pathname,query:decodeURIComponent(u.search.slice(1)),body,timestamp:options.headers.Timestamp},GATE_SECRET),'Gate.io signature');
  const call={method:options.method,path:u.pathname,body:body?JSON.parse(body):null};calls.push(call);
  if(u.pathname==='/api/v4/futures/usdt/accounts')return json({in_dual_mode:dual,available:'1000',total:'1000'});
  if(u.pathname.startsWith('/api/v4/futures/usdt/orders/')&&options.method==='DELETE')return json({id:u.pathname.split('/').pop(),status:'finished'});
  if(u.pathname==='/api/v4/futures/usdt/orders'&&options.method==='POST'){
   if(call.body.close)return json({id:++id,size:0,left:0,finish_as:'filled'});
   if(call.body.tif==='gtc')return json({id:++id,size:call.body.size,left:call.body.size,status:'open'});
   return json({id:++id,size:call.body.size,left:call.body.size-Math.sign(call.body.size)*fill,fill_price:'100.01',finish_as:fill?'filled':'ioc'});
  }
  if(u.pathname==='/api/v4/futures/usdt/price_orders'&&options.method==='POST'){
   if(stop==='fail'&&call.body.order_type.startsWith('close-'))return json({label:'INVALID_PARAM_VALUE'},400);
   return json({id:++id});
  }
  if(u.pathname.startsWith('/api/v4/futures/usdt/price_orders/')&&options.method==='DELETE')return json({id:1});
  if(u.pathname.endsWith('/leverage')&&options.method==='POST'){const lev=u.searchParams.get('leverage'),lim=Number(u.searchParams.get('cross_leverage_limit'));calls.at(-1).query={leverage:lev,cross_leverage_limit:lim};return json({contract:'ETH_USDT',leverage:lev,cross_leverage_limit:String(Math.min(lim,25))})}
  if(u.pathname.startsWith('/api/v4/futures/usdt/positions/'))return json({contract:'ETH_USDT',size:size(),entry_price:'100.01'});
  throw Error('unexpected '+u.pathname);
 };
 return {calls,client:new GateTradeClient({apiKey:'gate-key',secret:GATE_SECRET,mode:'TESTNET',fetcher,now:()=>NOW})};
}
const config=(extra={})=>({mode:'TESTNET',liveConfirmed:false,venues:['BINGX','GATEIO'],maxRiskUSD:2,dailyMaxRiskUSD:6,maxOpen:1,...extra});
function row(venue='BINGX',extra={}){
 const gate=venue==='GATEIO';
 return {symbol:'ETHUSDT',executionVenue:venue,venueSymbol:gate?'ETH_USDT':'ETH-USDT',direction:'LONG',stop:98,targets:[105,108,112],
  venueContract:gate?{quantityUnit:'CONTRACT',contractSizeBase:'0.01',quantityStep:'0.01',minQuantityBase:'0.01',tickSize:'0.01'}:{quantityUnit:'BASE_ASSET',contractSizeBase:'1',quantityStep:'0.01',minQuantityBase:'0.01',tickSize:'0.01'},
  targetPlan:{quantity:0.6},execution:{estimatedStopLossUSD:6},decision:{ready:true},...extra};
}

test('live quantity scales the paper plan to the live risk cap on the 20-lot grid',()=>{
 const base=liveQuantity({quantity:0.6,estimatedStopLossUSD:6,maxRiskUSD:2,contract:row().venueContract});
 assert.deepEqual({total:base.total,parts:base.parts,unit:base.unit},{total:0.2,parts:[0.08,0.07,0.05],unit:'BASE_ASSET'});assert.ok(Math.abs(base.riskUSD-2)<1e-9);
 const gate=liveQuantity({quantity:0.6,estimatedStopLossUSD:6,maxRiskUSD:2,contract:row('GATEIO').venueContract});
 assert.deepEqual({total:gate.total,parts:gate.parts,unit:gate.unit},{total:20,parts:[8,7,5],unit:'CONTRACT'});
 assert.equal(liveQuantity({quantity:0.6,estimatedStopLossUSD:6,maxRiskUSD:0.1,contract:row().venueContract}),null,'below the 20-lot minimum');
 assert.equal(liveQuantity({quantity:0.6,estimatedStopLossUSD:1,maxRiskUSD:2,contract:row().venueContract}).total,0.6,'never scaled up');
});

test('configuration defaults are OFF and conservative; LIVE needs the confirmation phrase',()=>{
 // OFF / TESTNET: growth risk profile (3 % a trade, 9 % open risk / day, 8 positions).
 assert.deepEqual(liveConfig({}),{mode:'OFF',liveConfirmed:false,signalLiveLocked:true,venues:['BINGX'],maxRiskUSD:2,dailyMaxRiskUSD:6,maxOpen:8,maxPerDirection:4,sizing:'BALANCE',unitPct:.19,maxLossPct:3,maxAdds:7,dailyMaxLossPct:9,balanceCapUSD:0,minUnitMarginUSD:0,marginUsePct:25,strategyProfile:'HYBRID',hybridMaxAdds:3,riskProfile:'GROWTH'});
 {const c=liveConfig({LIVE_RISK_PROFILE:'conservative'});assert.deepEqual([c.maxLossPct,c.dailyMaxLossPct,c.maxOpen],[1,3,4])}
 {const t=liveConfig({LIVE_TRADING_MODE:'TESTNET',DCA_MAX_LOSS_PCT:'30',LIVE_DAILY_MAX_LOSS_PCT:'60'});assert.deepEqual([t.riskProfile,t.maxLossPct,t.dailyMaxLossPct,t.maxOpen],['GROWTH',3,15,8],'profile is a ceiling on testnet; daily = the shared testnet 15 % (user 2026-11-17)')}
 assert.equal(liveConfig({LIVE_TRADING_MODE:'TESTNET',TESTNET_DAILY_LOSS_PCT:'20'}).dailyMaxLossPct,20,'TESTNET_DAILY_LOSS_PCT sets the shared testnet %');
 assert.equal(liveConfig({LIVE_TRADING_MODE:'TESTNET',TESTNET_DAILY_LOSS_PCT:'101'}).dailyMaxLossPct,15,'out of range: default 15');
 assert.equal(liveConfig({LIVE_TRADING_MODE:'TESTNET',LIVE_DAILY_MAX_LOSS_PCT:'5'}).dailyMaxLossPct,5,'a stricter single value is still kept');
 assert.equal(liveConfig({LIVE_TRADING_MODE:'LIVE',TESTNET_DAILY_LOSS_PCT:'20',LIVE_RISK_PROFILE:'GROWTH'}).dailyMaxLossPct,9,'LIVE never takes the testnet %');
 // LIVE keeps the earlier values until the user approves the change.
 {const l=liveConfig({LIVE_TRADING_MODE:'LIVE'});assert.deepEqual([l.riskProfile,l.maxLossPct,l.dailyMaxLossPct,l.maxOpen],['CURRENT',30,60,0])}
 {const c=liveConfig({LIVE_TRADING_MODE:'TESTNET',LIVE_RISK_PROFILE:'current'});assert.deepEqual([c.riskProfile,c.maxLossPct,c.maxOpen],['CURRENT',30,0])}
 // No count limit by default (user, 2026-11-13); LIVE_MAX_OPEN_POSITIONS=N brings it back.
 assert.deepEqual([liveConfig({LIVE_MAX_OPEN_POSITIONS:'6'}).maxOpen,liveConfig({LIVE_MAX_OPEN_POSITIONS:'6'}).maxPerDirection],[6,3],'a lower explicit count is kept');
 assert.deepEqual([liveConfig({LIVE_MAX_OPEN_POSITIONS:'6',LIVE_TRADING_MODE:'LIVE'}).maxOpen],[6]);
 assert.equal(liveConfig({LIVE_DAILY_MAX_LOSS_PCT:'2'}).dailyMaxLossPct,2,'a stricter single value is kept');
 assert.equal(liveConfig({LIVE_MAX_OPEN_POSITIONS:'0'}).maxOpen,8,'0 = no explicit count: the profile count');
 assert.equal(liveConfig({LIVE_MAX_OPEN_POSITIONS:'0',LIVE_TRADING_MODE:'LIVE'}).maxOpen,0);
 assert.deepEqual([liveConfig({LIVE_SIZING:'risk_usd'}).maxOpen,liveConfig({LIVE_SIZING:'risk_usd'}).maxPerDirection],[4,2],'RISK_USD has no open-risk cap: keeps the count');
 assert.equal(preflight({config:config({maxOpen:0,maxPerDirection:0}),armed:true,killSwitch:false,credentials:{BINGX:true},row:row('BINGX',{symbol:'NEWUSDT'}),records:Array.from({length:12},(_,i)=>({status:'OPEN',symbol:'S'+i,direction:'LONG'})),now:NOW,qty:{total:1,riskUSD:1,parts:[1]}}).reasons.some(r=>r.startsWith('MAX_')),false);
 assert.equal(liveConfig({HOURLY_MAX_ADDS:'10'}).maxAdds,10);
 for(const bad of ['','abc'])assert.equal(liveConfig({HOURLY_MAX_ADDS:bad}).maxAdds,7,'garbage falls back to 7, not 10');
 assert.equal(liveConfig({LIVE_BALANCE_CAP_USD:'400'}).balanceCapUSD,400);
 assert.equal(liveConfig({LIVE_SIZING:'risk_usd'}).sizing,'RISK_USD');
 // The signal strategy is locked off the real account (user 2026-11-14): the old phrase alone no longer arms it.
 assert.equal(liveConfig({LIVE_TRADING_MODE:'live',LIVE_TRADING_CONFIRM:'REAL_MONEY'}).liveConfirmed,false);
 assert.equal(liveConfig({LIVE_TRADING_MODE:'live',LIVE_TRADING_CONFIRM:'REAL_MONEY'}).signalLiveLocked,true);
 assert.equal(liveConfig({LIVE_TRADING_MODE:'live',LIVE_TRADING_CONFIRM:'REAL_MONEY',SIGNAL_LIVE_UNLOCK:'REAL_MONEY_SIGNALS'}).liveConfirmed,true);
 assert.equal(liveConfig({LIVE_TRADING_MODE:'yolo'}).mode,'OFF');assert.equal(liveConfig({LIVE_MAX_RISK_USD:'1000'}).maxRiskUSD,2,'out-of-range values fall back');
});

test('preflight blocks every unsafe condition with a named reason',()=>{
 const qty=liveQuantity({quantity:0.6,estimatedStopLossUSD:6,maxRiskUSD:2,contract:row().venueContract});
 const base={config:config(),armed:true,killSwitch:false,credentials:{BINGX:true,GATEIO:true},row:row(),records:[],now:NOW,qty};
 assert.equal(preflight(base).ok,true);
 const cases=[[{config:config({mode:'OFF'})},'LIVE_MODE_OFF'],[{config:config({mode:'LIVE'})},'LIVE_CONFIRM_MISSING'],[{armed:false},'NOT_ARMED'],
  [{killSwitch:true},'KILL_SWITCH_ON'],[{credentials:{}},'CREDENTIALS_MISSING'],[{config:config({venues:['GATEIO']})},'VENUE_NOT_ENABLED_FOR_LIVE'],
  [{row:row('BINGX',{decision:{ready:false}})},'SIGNAL_NOT_READY'],[{qty:null},'QUANTITY_BELOW_MINIMUM_AT_LIVE_RISK'],
  [{records:[{status:'OPEN',symbol:'BTCUSDT'}]},'MAX_OPEN_POSITIONS'],[{config:config({maxOpen:3}),records:[{status:'OPEN',symbol:'ETHUSDT'}]},'SYMBOL_ALREADY_ACTIVE'],
  [{records:[{status:'UNKNOWN',symbol:'X'}],config:config({maxOpen:3})},'UNRESOLVED_ORDER_STATE'],
  [{config:config({maxOpen:4,maxPerDirection:2}),records:[{status:'OPEN',symbol:'A',direction:'LONG'},{status:'OPEN',symbol:'B',direction:'LONG'}]},'MAX_SAME_DIRECTION_POSITIONS'],
  [{records:[{status:'CLOSED',day:'2026-11-10',plannedRiskUSD:5}]},'DAILY_RISK_LIMIT'],
  [{row:row('GATEIO',{venueContract:{...row('GATEIO').venueContract,decimalSizes:true}})},'GATEIO_DECIMAL_SIZE_UNVERIFIED'],
  [{config:config({mode:'LIVE',liveConfirmed:true}),row:row('BINGX',{venueOnly:true})},'VENUE_ONLY_TESTNET_ONLY']];
 assert.equal(preflight({...base,row:row('BINGX',{venueOnly:true})}).reasons.includes('VENUE_ONLY_TESTNET_ONLY'),false,'testnet may trade coins not on Binance');
 for(const [patch,reason] of cases)assert.ok(preflight({...base,...patch}).reasons.includes(reason),reason);
 const whole=preflight({...base,config:config({venues:['BINGX','GATEIO']}),row:row('GATEIO',{venueContract:{...row('GATEIO').venueContract,decimalSizes:true,decimalStepFallback:true,contractStep:'1'}})});
 assert.ok(!whole.reasons.includes('GATEIO_DECIMAL_SIZE_UNVERIFIED'),'whole contracts on a decimal contract are allowed');
});

test('order builders: SHORT sides and trigger rules are mirrored',()=>{
 const qty={total:20,parts:[8,7,5]};
 const g=gateOrders({contract:'ETH_USDT',direction:'SHORT',stop:102,targets:[95,92,88],qty,clientOrderId:'x'});
 assert.equal(g.entry.size,-20);assert.equal(g.stop().trigger.rule,1);assert.equal(g.stop().order_type,'close-short-position');
 assert.deepEqual(g.targets.map(t=>[t.initial.size,t.trigger.rule]),[[8,2],[7,2],[5,2]]);
 const b=bingxOrders({symbol:'ETH-USDT',direction:'SHORT',stop:102,targets:[95,92,88],qty:{total:0.2,parts:[0.08,0.07,0.05]},clientOrderId:'x'});
 assert.equal(b.entry.side,'SELL');assert.ok(b.targets.every(t=>t.side==='BUY'));
});

test('BingX 19-digit order ids stay exact (JSON numbers above 2^53 would be rounded)',async()=>{
 const {keepBigIds}=await import('../bingx_market.mjs');
 const o=JSON.parse(keepBigIds('{"code":0,"data":{"order":{"orderId":1736012449498123737,"price":0.2,"time":1736012449498}},"list":[{"orderId":1736012449498123701}]}'));
 assert.equal(o.data.order.orderId,'1736012449498123737');assert.equal(o.list[0].orderId,'1736012449498123701');
 assert.equal(o.data.order.time,1736012449498,'other numbers untouched');assert.equal(o.data.order.price,0.2);
 assert.equal(JSON.parse(keepBigIds('{"orderId":"1736012449498123737"}')).orderId,'1736012449498123737','already a string');
});

test('optional first-entry margin floor (off by default): at least N USD of margin per unit, worst-loss cap still applies',async()=>{
 const {liveSplitPlan}=await import('../live_orders.mjs');
 const c={tickSize:'0.0001',quantityStep:'1',quantityUnit:'BASE_ASSET',contractSizeBase:'1',minQuantityBase:'1'};
 const r={direction:'LONG',entry:0.5,stop:0.45,venueContract:c,paperAddInputs:null};
 const cfg=x=>({unitPct:.19,maxLossPct:30,maxAdds:7,minUnitMarginUSD:1,...x});
 // 400 × 0.19 % = 0.76 USD margin → raised to 1 USD: 1 × 10 / 0.5 = 20 units.
 assert.equal(liveSplitPlan({row:r,balanceUSD:400,leverage:10,config:cfg()}).qty.base,20);
 assert.equal(liveSplitPlan({row:r,balanceUSD:400,leverage:10,config:cfg({minUnitMarginUSD:0})}).qty.base,15,'floor off: 0.76 USD');
 // 2300 × 0.19 % = 4.37 USD margin is above the floor: unchanged.
 assert.equal(liveSplitPlan({row:r,balanceUSD:2300,leverage:10,config:cfg()}).qty.base,87);
 // A scaled-down position is raised to the floor too (the open-risk cap bounds the total).
 assert.equal(liveSplitPlan({row:r,balanceUSD:400,leverage:10,sizeScale:.5,config:cfg()}).qty.base,20);
 assert.equal(liveSplitPlan({row:r,balanceUSD:2300,leverage:10,sizeScale:.5,config:cfg()}).qty.base,43,'2300: half of 4.37 = 2.19 USD, above the floor');
 assert.equal(liveConfig({LIVE_MIN_UNIT_MARGIN_USD:'2'}).minUnitMarginUSD,2);
 assert.equal(liveConfig({LIVE_MIN_UNIT_MARGIN_USD:'0'}).minUnitMarginUSD,0);
});

test('BingX 429: a read waits and is tried once more, a refused order is sent again after the pause; positions read all symbols in one call',async()=>{
 const {BingXTradeClient}=await import('../live_clients.mjs');
 const calls=[];let first=true;
 const fetcher=async(url,o)=>{calls.push(o.method+' '+new URL(url).pathname);
  if(first){first=false;return new Response(JSON.stringify({code:100410,msg:'rate limit'}),{status:429,headers:{'retry-after':'1'}})}
  return new Response(JSON.stringify({code:0,data:[]}),{status:200})};
 const c=new BingXTradeClient({apiKey:'k',secret:'s',mode:'TESTNET',fetcher});
 const t0=Date.now();assert.deepEqual(await c.positions(),[]);assert.ok(Date.now()-t0>=900,'waited for Retry-After');
 assert.deepEqual(calls,['GET /openApi/swap/v2/user/positions','GET /openApi/swap/v2/user/positions']);
 first=true;calls.length=0;
 await c.placeOrder({symbol:'ETH-USDT',side:'BUY',type:'MARKET',quantity:1});
 assert.equal(calls.length,2,'429 = not taken: sent once more after the pause');
 // A venue that keeps refusing: three sends in all, then the caller gets HTTP_429.
 const always=new BingXTradeClient({apiKey:'k',secret:'s',mode:'TESTNET',fetcher:async()=>{calls.push('x');return new Response('{}',{status:429,headers:{'retry-after':'1'}})}});
 calls.length=0;await assert.rejects(always.placeOrder({symbol:'ETH-USDT',side:'SELL',type:'MARKET',quantity:1}),{code:'HTTP_429'});
 assert.equal(calls.length,3);
});

test('BingX 429: a non-JSON 429 page still pauses calls; an order waits at most 3 s of a long pause',async()=>{
 const {BingXTradeClient}=await import('../live_clients.mjs');
 let n=0;const fetcher=async()=>{n++;if(n<=2)return new Response('<html>Too Many Requests</html>',{status:429,headers:{'retry-after':'5'}});return new Response(JSON.stringify({code:0,data:{orderId:'1'}}),{status:200})};
 const c=new BingXTradeClient({apiKey:'k',secret:'s',mode:'TESTNET',fetcher});
 await assert.rejects(c.positions(),{code:'HTTP_429'});
 const t0=Date.now();await c.placeOrder({symbol:'ETH-USDT',side:'BUY',type:'MARKET',quantity:1});const waited=Date.now()-t0;
 assert.ok(waited>=2800&&waited<4500,'order waited about 3 s, not the 5 s pause: '+waited);
});

test('BingX 429: an order is not held behind a read that waits out a long pause',async()=>{
 const {BingXTradeClient}=await import('../live_clients.mjs');
 let n=0;const fetcher=async(url,o)=>{n++;if(n===1)return new Response('busy',{status:429,headers:{'retry-after':'6'}});return new Response(JSON.stringify({code:0,data:o.method==='GET'?[]:{orderId:'1'}}),{status:200})};
 const c=new BingXTradeClient({apiKey:'k',secret:'s',mode:'TESTNET',fetcher});
 const read=c.positions();await new Promise(r=>setTimeout(r,50));
 const t0=Date.now();await c.placeOrder({symbol:'ETH-USDT',side:'BUY',type:'MARKET',quantity:1});const waited=Date.now()-t0;
 assert.ok(waited<4000,'order waited '+waited+' ms, not the 6 s pause');
 assert.deepEqual(await read,[]);
});

test('HYBRID: a plan whose take-profit parts round below the minimum order is not used',async()=>{
 const {liveSplitPlan}=await import('../live_orders.mjs');
 const zones=[97,94,91].map(p=>({priceLow:p-.3,priceHigh:p+.3}));
 const sig=row('BINGX',{entry:100,score:95,marketCap:3e8,paperAddInputs:{atr:1,takerRate:.0005,zoneSets:[{label:'15분봉 3일',zones}]}});
 const cfg=config({sizing:'BALANCE',maxLossPct:1,strategyProfile:'HYBRID',hybridMaxAdds:3});
 const small=liveSplitPlan({row:sig,balanceUSD:40,leverage:18,config:cfg});
 assert.ok(small===null||small.qty.parts.every(p=>p>0),'never a zero part: '+JSON.stringify(small?.qty));
 const big=liveSplitPlan({row:sig,balanceUSD:1000,leverage:18,config:cfg});assert.ok(big&&big.qty.parts.every(p=>p>0));
});

// ---- Hedge (dual-side) mode (user 2026-11-17 "hedge mode로 해보고 싶은데") ----
test('bingxOrders: one-way output unchanged; hedge = positionSide LONG / SHORT on every order and no reduceOnly',()=>{
 const args={symbol:'ETH-USDT',direction:'LONG',stop:98,targets:[105,108,112],qty:{total:0.2,parts:[0.08,0.07,0.05]},clientOrderId:'cid'};
 const one=bingxOrders(args),pinned={entry:{symbol:'ETH-USDT',side:'BUY',positionSide:'BOTH',type:'MARKET',quantity:'0.2',clientOrderId:'cid',stopLoss:'{"type":"STOP_MARKET","stopPrice":98,"workingType":"MARK_PRICE"}'},
  stop:{symbol:'ETH-USDT',side:'SELL',positionSide:'BOTH',type:'STOP_MARKET',quantity:'0.2',stopPrice:'98',reduceOnly:'true',workingType:'MARK_PRICE'},
  target0:{symbol:'ETH-USDT',side:'SELL',positionSide:'BOTH',type:'TAKE_PROFIT_MARKET',quantity:'0.08',stopPrice:'105',reduceOnly:'true',workingType:'MARK_PRICE'},
  emergencyClose:{symbol:'ETH-USDT',side:'SELL',positionSide:'BOTH',type:'MARKET',quantity:'0.2',reduceOnly:'true'},
  breakeven:{symbol:'ETH-USDT',side:'SELL',positionSide:'BOTH',type:'STOP_MARKET',quantity:'0.1',stopPrice:'100',reduceOnly:'true',workingType:'MARK_PRICE'},
  add:{symbol:'ETH-USDT',side:'BUY',positionSide:'BOTH',type:'LIMIT',price:'95',quantity:'0.2',timeInForce:'GTC',clientOrderId:'a'},
  wholeStop:{symbol:'ETH-USDT',side:'SELL',positionSide:'BOTH',type:'STOP_MARKET',quantity:'0.6',stopPrice:'90',closePosition:'true',workingType:'MARK_PRICE'}};
 const got=o=>({entry:o.entry,stop:o.stop(0.2),target0:o.targets[0],emergencyClose:o.emergencyClose(0.2),breakeven:o.breakeven(100,0.1),add:o.add(95,0.2,'a'),wholeStop:o.wholeStop(90,0.6)});
 assert.equal(JSON.stringify(got(one)),JSON.stringify(pinned),'one-way params byte-identical (keys in the same order)');
 assert.equal(JSON.stringify(got(bingxOrders({...args,hedge:false}))),JSON.stringify(pinned));
 for(const [direction,open,close] of [['LONG','BUY','SELL'],['SHORT','SELL','BUY']]){
  const h=got(bingxOrders({...args,direction,hedge:true})),all=Object.values(h);
  assert.ok(all.every(p=>p.positionSide===direction),direction);assert.ok(all.every(p=>!('reduceOnly' in p)),'no reduceOnly in hedge mode');
  assert.equal(h.entry.side,open);assert.equal(h.add.side,open);assert.ok([h.stop,h.target0,h.emergencyClose,h.breakeven,h.wholeStop].every(p=>p.side===close));
  assert.equal(h.wholeStop.closePosition,'true');
 }
});

test('direction other than LONG / SHORT: preflight refuses, the order builder throws',()=>{
 const qty=liveQuantity({quantity:0.6,estimatedStopLossUSD:6,maxRiskUSD:2,contract:row().venueContract});
 const base={config:config(),armed:true,killSwitch:false,credentials:{BINGX:true},records:[],now:NOW,qty};
 assert.ok(preflight({...base,row:row('BINGX',{direction:'long'})}).reasons.includes('DIRECTION_INVALID'));
 assert.ok(!preflight({...base,row:row('BINGX',{direction:'SHORT'})}).reasons.includes('DIRECTION_INVALID'));
 for(const hedge of [true,false])assert.throws(()=>bingxOrders({symbol:'ETH-USDT',direction:'BOTH',stop:98,targets:[1,2,3],qty:{total:1,parts:[1,0,0]},clientOrderId:'x',hedge}),/DIRECTION_INVALID/);
});

// ---- Shared TESTNET budget with the reversal scalp (user 2026-11-17 "한도까지 하나로", "하루 손실을 늘리면 되지") ----
test('BingX checks the entry guard after its queue and again before an HTTP 429 resend',async()=>{
 let calls=0,armed=true;
 const client=new BingXTradeClient({apiKey:'mock',secret:'mock',fetcher:async()=>{
  calls++;armed=false;
  return new Response('',{status:429,headers:{'Retry-After':'0.001'}});
 }});
 const params={symbol:'BTC-USDT',type:'MARKET',quantity:'1'};
 const guarded={beforeSend:()=>armed?null:'NOT_ARMED'};
 const queued=client.placeOrder(params,guarded);
 armed=false;
 await assert.rejects(queued,{code:'ENTRY_NOT_SENT',reason:'NOT_ARMED'});
 assert.equal(calls,0);
 armed=true;
 await assert.rejects(client.placeOrder(params,guarded),{code:'ENTRY_NOT_SENT',reason:'NOT_ARMED'});
 assert.equal(calls,1,'the known refusal is never resent after disarm');
});

test('BingX pacing uses monotonic time so a backward wall-clock jump cannot stall requests',async()=>{
 const realDateNow=Date.now,prevGap=process.env.BINGX_MIN_INTERVAL_MS;
 let offset=0,calls=0;
 Date.now=()=>realDateNow()+offset;
 process.env.BINGX_MIN_INTERVAL_MS='5';
 try{
  const client=new BingXTradeClient({apiKey:'mock',secret:'mock',fetcher:async()=>{
   calls++;
   return new Response(JSON.stringify({code:0,data:[]}),{status:200});
  }});
  await client.positions();
  offset=-3_600_000; // simulate 1-hour backward NTP/clock jump
  const start=performance.now();
  await client.positions();
  assert.equal(calls,2);
  assert.ok(performance.now()-start<1000,'backward wall clock must not stall the rate-limit queue');
 }finally{
  Date.now=realDateNow;
  if(prevGap===undefined)delete process.env.BINGX_MIN_INTERVAL_MS;
  else process.env.BINGX_MIN_INTERVAL_MS=prevGap;
 }
});

