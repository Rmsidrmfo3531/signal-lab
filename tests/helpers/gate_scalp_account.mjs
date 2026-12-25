// A Gate.io futures account in memory that keeps apart whose every contract is (the scalp's or somebody's by hand), behind the real adapter and the real scalp executor of the real account.
// hook(name,...args) of a call: 'before' (no answer, never arrived), 'after' (carried out, no answer), 'hang' (carried out, and the server is stopped before the answer: start() then), 'HTTP_429' and the like (turned away). fills(order): how much of a market order fills. sip: how much at most of a resting order fills at one time.
// stopSells: how much a stop that goes off finds to sell. nameless: which order a stop became is not told. deaf: stops do not go off.
import {ScalpExecutor} from '../../scalp_executor.mjs';
import {GateScalpAdapter,scalpGateExecConfig} from '../../gateio_scalp_adapter.mjs';
const T0=1_700_000_000_000,C='CLO_USDT',E=(code,m=code)=>Object.assign(Error(m),{code}),NONE='HTTP_404';
export const random=seed=>{let x=seed>>>0;return ()=>{x=(x+0x6D2B79F5)|0;let t=Math.imul(x^x>>>15,1|x);t=t+Math.imul(t^t>>>7,61|t)^t;return ((t^t>>>14)>>>0)/4294967296}};

/** One open scalp of `size` contracts at 0.048 on a fake account. trouble: about that share of all calls goes wrong. */
export function account({seed=1,hedge=true,direction='LONG',size=1000,trouble=0,directory=null,px=.048}={}){
 const rnd=random(seed),pick=a=>a[Math.floor(rnd()*a.length)],dir=direction==='LONG'?1:-1;
 const W={t:T0,mark:px,own:size,hand:0,avg:px,problems:[],orders:[],triggers:[],trades:[],events:[],calm:!trouble,thin:trouble>0,down:null,hook:null,fills:null,sip:null,deaf:false,stopSells:null,nameless:false};
 const past=[],total=()=>W.own+W.hand,closes=o=>o.reduce_only||o.close||Boolean(o.auto_size);let id=100;
 const note=()=>{past.push([W.t,total(),W.avg]);if(past.length>400)past.splice(0,200)};note();
 const seen=ms=>{for(let i=past.length-1;i>=0;i--)if(past[i][0]<=W.t-ms)return past[i];return past[0]};
 // An order of the scalp closes its own. Any more than that is somebody else's.
 const reduce=(n,what)=>{if(n>W.own+1e-9)W.problems.push(`${(W.t-T0)/1000}s closed ${n} with ${W.own} of its own and ${W.hand} by hand there: ${what}`);const a=Math.min(n,W.own);W.own-=a;W.hand-=n-a;note()};
 /** By hand: opens (+) or closes (-) contracts of his own; Infinity: closes whatever is there. */
 W.byHand=n=>{if(n===-Infinity){W.own=0;W.hand=0}else{if(n>0)W.avg=(W.avg*total()+W.mark*n)/(total()+n);W.hand=Math.max(0,W.hand+n)}note()};
 const view=o=>({id:Number(o.id),id_string:o.id,contract:C,size:o.size,left:o.left,price:o.price,fill_price:String(o.fill??0),text:o.text??'',status:o.status,finish_as:o.finish_as,tif:o.tif,is_reduce_only:closes(o),create_time:o.made/1000,finish_time:o.over?o.over/1000:undefined});
 const end=(o,as)=>{o.status='finished';o.finish_as=as;o.over=W.t};
 const fill=(o,want,p)=>{const n=closes(o)?Math.min(want,total()):want;if(!(n>0))return;o.left-=Math.sign(o.size)*n;o.fill=p;W.trades.unshift({contract:C,size:Math.sign(o.size)*n,price:String(p),text:o.text??'',order_id:o.id,create_time:W.t/1000});
  if(closes(o))reduce(n,`${o.tif} ${o.text}`);else{W.avg=(W.avg*total()+p*n)/(total()+n);W.own+=n;note()}};
 const find=q=>W.orders.find(o=>o.id===String(q)||o.text&&o.text===String(q)&&(o.status==='open'||W.t-o.over<60_000)),trigger=q=>W.triggers.find(t=>String(t.id)===String(q));
 /** What the exchange does by itself at the present price. */
 const match=()=>{
  for(const t of W.triggers){if(t.status!=='open'||W.deaf||(t.trigger.rule===1?W.mark<Number(t.trigger.price):W.mark>Number(t.trigger.price)))continue;
   const all=t.initial.close===true||Boolean(t.initial.auto_size),o={id:String(id++),size:all?-dir*total():t.initial.size,price:'0',tif:'ioc',reduce_only:true,made:W.t,text:'ao-'+t.id};o.left=o.size;W.orders.push(o);
   fill(o,W.stopSells!=null?Math.min(W.stopSells,Math.abs(o.size)):W.thin&&rnd()<.1?Math.floor(Math.abs(o.size)*rnd()):Math.abs(o.size),W.mark);end(o,'ioc');Object.assign(t,{status:'finished',finish_as:'succeeded',trade_id:W.nameless?0:Number(o.id),finish_time:W.t/1000})}
  for(const o of W.orders){if(o.status!=='open'||(o.size>0?W.mark>Number(o.price):W.mark<Number(o.price)))continue;if(closes(o)&&!total()){end(o,'reduce_only');continue}
   fill(o,W.sip!=null?Math.min(W.sip,Math.abs(o.left)):W.thin&&rnd()<.5?Math.max(1,Math.floor(Math.abs(o.left)*rnd()*.5)):Math.abs(o.left),Number(o.price));if(!o.left)end(o,'filled')}
 };
 /** The price passes by, between two checks. */
 W.pass=price=>{W.mark=price;W.t+=1;match()};
 const api=(name,fn,mutates=false)=>async(...a)=>{
  if(W.down&&W.t<W.down.until&&(W.down.name===name||W.down.name==='all'))throw E('NETWORK_UNREACHABLE');
  const h=W.hook?.(name,...a);if(h==='before')throw E('NETWORK_UNREACHABLE');if(/^HTTP_4(?!08)/.test(h??''))throw E(h,'TOO_MANY_REQUESTS');
  const r=W.calm?1:rnd()/trouble;if(r<.3)throw E(pick(['NETWORK_UNREACHABLE','HTTP_502','HTTP_408']));if(r<.45)throw E('HTTP_429','TOO_MANY_REQUESTS');if(mutates&&/^place/.test(name)&&r<.6)throw E('HTTP_400','INVALID_PARAM_VALUE');
  const out=await fn(...a);if(h==='hang')return new Promise(()=>{});if(h==='after')throw E('NETWORK_UNREACHABLE');if(mutates&&r<1)throw E(pick(['NETWORK_UNREACHABLE','HTTP_504','HTTP_408']));return out;
 };
 const row=(n,own=true)=>({contract:C,size:own?dir*n:0,mode:hedge?((dir>0)===own?'dual_long':'dual_short'):'single',leverage:'0',cross_leverage_limit:'10',entry_price:own&&n?String(seen(0)[2]):'0',mark_price:String(W.mark),unrealised_pnl:'0',margin:'1',initial_margin:'1'});
 const there=()=>seen(!W.calm&&rnd()<.15?3000:0)[1];
 W.trade={mode:'LIVE',account:async()=>({total:'5000',available:'5000',position_mode:hedge?'dual':'single',in_dual_mode:hedge}),
  positions:api('positions',async()=>{const n=there();return n>0?[row(n)]:[]}),position:api('positions',async()=>{const n=there();if(!n)throw E('HTTP_400','POSITION_NOT_FOUND');return row(n)}),dualPositions:api('positions',async()=>[row(there()),row(0,false)]),
  openOrders:api('list',async()=>W.orders.filter(o=>o.status==='open').map(view)),openTriggers:api('list',async()=>W.triggers.filter(t=>t.status==='open').map(t=>structuredClone(t))),
  finishedTriggers:api('finished',async()=>W.triggers.filter(t=>t.status==='finished').map(t=>structuredClone(t))),
  myTrades:api('trades',async q=>{const at=Number(q.offset)||0;return W.trades.filter(t=>q.order==null||t.order_id===String(q.order)).slice(at,at+(Number(q.limit)||100))}),
  getOrder:api('order',async q=>{const o=find(q);if(!o)throw E(NONE,'ORDER_NOT_FOUND');return view(o)}),getTrigger:api('trigger',async q=>{const t=trigger(q);if(!t)throw E(NONE,'AUTO_ORDER_NOT_FOUND');return structuredClone(t)}),
  cancelOrder:api('cancel',async q=>{const o=find(q);if(!o||o.status!=='open')throw E(NONE,'ORDER_NOT_FOUND');end(o,'cancelled');return view(o)},true),
  cancelTrigger:api('cancelTrigger',async q=>{const t=trigger(q);if(t?.status!=='open')throw E(NONE,'AUTO_ORDER_NOT_FOUND');Object.assign(t,{status:'finished',finish_as:'cancelled'});return structuredClone(t)},true),
  placeOrder:api('place',async(b,{beforeSend}={})=>{const stop=beforeSend?.();if(stop)throw Object.assign(E('ENTRY_NOT_SENT'),{reason:stop});if(closes(b)&&!total())throw E('HTTP_400',hedge?'POSITION_EMPTY':'POSITION_NOT_FOUND');
   const o={id:String(id++),...b,size:b.close===true||b.auto_size?-dir*total():b.size,status:'open',made:W.t};o.left=o.size;W.orders.push(o);if(!Number.isInteger(o.size))W.problems.push('a fraction of a contract '+o.size);
   const crosses=Number(b.price)===0||(o.size>0?W.mark<=Number(b.price):W.mark>=Number(b.price));if(b.tif==='poc'){if(crosses)end(o,'poc');return view(o)}
   const h=W.fills?.(o);fill(o,!crosses?0:h!=null?h:W.thin&&rnd()<.2?Math.floor(Math.abs(o.size)*rnd()):Math.abs(o.size),W.mark);end(o,o.left?'ioc':'filled');return view(o)},true),
  placeTrigger:api('placeTrigger',async b=>{const v=Number(b.trigger.price);if(b.trigger.rule===1?W.mark>=v:W.mark<=v)throw E('HTTP_400','AUTO_TRIGGER_PRICE_'+(b.trigger.rule===1?'LESS':'GREATE')+'_LAST');const t={id:id++,status:'open',create_time:W.t/1000,...structuredClone(b)};W.triggers.push(t);return {id:t.id}},true),
  accountBook:api('book',async()=>[]),
 };
 const contract={symbol:'CLOUSDT',venueSymbol:C,tradable:true,tradfi:false,tickSize:'0.00001',contractSizeBase:'1',quantityStep:'1',minQuantityBase:'1',minNotionalUSDT:0,contractStep:'1'},listed=new Map([['CLOUSDT',contract]]);
 const market={loadContracts:async()=>listed,rawContracts:new Map([['CLOUSDT',{leverage_max:'20'}]]),tickers:async()=>[{contract:C,mark_price:String(W.mark),last:String(W.mark),volume_24h_quote:'9e7'}]};
 const config={...scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'}),makerExitWaitMs:0,ladderMakerWaitMs:0,makerWaitMs:0,makerPollMs:1};
 /** The server starts (anew: from its file). */
 W.start=()=>{const client=new GateScalpAdapter({tradeClient:W.trade,market,now:()=>W.t});W.ex=new ScalpExecutor({config,client,...(directory?{directory}:{}),contracts:async()=>new Map([['CLOUSDT',{...contract,venueSymbol:'CLO-USDT'}]]),balance:async()=>({equity:5000,available:5000}),
   bookOf:async()=>({ok:true,bid:W.mark*.9999,ask:W.mark*1.0001,mid:W.mark}),priceOf:async()=>W.mark,candles:async()=>[],now:()=>W.t,log:()=>{},onEvent:e=>W.events.push(e)});W.ex.armed=true};
 W.start();const unit=size*px/10/4,cap=unit*16;
 W.ex.store.open.push({id:'p-clo-0123456789',symbol:'CLOUSDT',venueSymbol:'CLO-USDT',direction,status:'OPEN',mode:'LIVE',management:'TRADER_LADDER',hedge,stopLossEnabled:false,leverage:10,entry:px,avg:px,filled:size,size,
  targets:[],parts:[size,0,0],tpHits:[],tpFills:[null,null,null],steps:[],tickSize:'0.00001',quantityStep:'1',minQty:1,minNotional:0,takerRate:.0006,openedAt:T0-60_000,createdAt:T0-60_000,stopIds:[],tpOrderIds:[],exitIds:[],
  ladder:{v:1,units:[4,2,4,6],plannedUnits:[4,2,4,6],filled:1,fills:[{step:1,qty:size,price:px,at:T0-60_000}],size,avg:px,lastFill:px,spacingPct:3.5,unitMarginUSD:unit,symbolCapUSD:cap,capUSD:cap,reserveMarginUSD:cap,minQty:1,zones:{retryAt:Infinity,list:[]},whaleZones:{retryAt:Infinity,list:[]},
   tpNetPct:.8,reservePct:.0004,maxHoldMin:360,fullStepMaxHoldMin:180,finalLineRoePct:75,state:'WATCH',next:{price:px*(1-dir*.035)}}});
 /** Time passes, the price is there, the routine check runs. */
 W.step=async(price=null,ms=5000)=>{W.t+=ms;if(price!=null)W.mark=price;match();W.ex.liveTicks.set('CLOUSDT',{mark:W.mark,last:W.mark,at:W.t});await W.ex.reconcile()};
 W.go=async(n,price=null,ms=5000)=>{for(let i=0;i<n;i++)await W.step(price,ms)};
 Object.defineProperties(W,{p:{get:()=>W.ex.store.open[0]??W.ex.store.closed[0]},L:{get:()=>W.p.ladder},resting:{get:()=>W.orders.filter(o=>o.status==='open')},stops:{get:()=>W.triggers.filter(t=>t.status==='open')},closed:{get:()=>W.ex.store.closed}});
 return W;
}
