// Gate 수동 주문 (user 2026-12-11 "그냥 지금 전부 실계좌로 옮겨"): the real-account manual order panel on the Gate.io
// real account, next to the BingX one (real_manual_trade.mjs), with its own switch, default OFF.
//
// It reuses the BingX panel's pure planner (planRealManualOrder: amount modes, tick / step rounding, the venue minimum,
// available margin and TP / SL sides) and sends through the Gate.io adapter (gateio_scalp_adapter.mjs):
//  - cross margin only (the adapter's Gate.io account mode); one-way (single) or hedge (dual) position mode (user
//    2026-12-11 "쓴 적이 꽤나 있기 때문에 유지하려고 하는데"): in hedge mode the order and its TP / SL carry the side;
//    hedge split (dual_plus) is refused. In hedge mode the leverage is not changed while the coin holds a position;
//  - market or limit (Post-Only optional); no "maker first" (BingX only);
//  - TP / SL only with a market order: after the fill, Gate.io price orders that close the whole position;
//  - refused on a coin the Gate.io scalp holds (one-way: the order would merge into the scalp's position; hedge: the two
//    sides share one leverage and the scalp's manual-first checks read the whole coin);
//  - one order's margin is capped at $300 by default (GATE_MANUAL_MAX_MARGIN_USD; it no longer follows the scalp's cap);
//  - never sent without the confirmation token and the switch on. 전체 정지 turns the switch off.
import fs from 'node:fs';
import path from 'node:path';
import {atomicWriteStore,readStore} from './persistence.mjs';
import {planRealManualOrder,normalizeManualSymbol} from './real_manual_trade.mjs';
import {listGateOpenOrders} from './gate_position_actions.mjs';
import {displaySymbol} from './public/symbol_display.js';
import {NET_TEXT} from './gate_net_live.mjs';

export const GATE_MANUAL_CONFIRM='GATE_MANUAL_ORDER';
export const GATE_CANCEL_CONFIRM='GATE_MANUAL_CANCEL';
/** One manual order's margin cap in USDT: $300 as before (it used to follow the Gate scalp's $300 cap, which is gone since the
 * scalp now sizes from the whole balance, user 2026-12-11 "계좌 전체 잔고"). GATE_MANUAL_MAX_MARGIN_USD changes it, 0 = none. */
export const GATE_MANUAL_MAX_MARGIN_DEFAULT=300;
export function gateManualMaxMarginUSD(env=process.env){
 const raw=env.GATE_MANUAL_MAX_MARGIN_USD,v=Number(raw);
 const usd=raw!==undefined&&raw!==''&&Number.isFinite(v)&&v>=0&&v<=1e7?v:GATE_MANUAL_MAX_MARGIN_DEFAULT;
 return usd>0?usd:null;
}

const num=v=>{const n=Number(v);return Number.isFinite(n)?n:null};
const pos=v=>{const n=num(v);return n!==null&&n>0?n:null};
const err=(code,message,httpStatus=400)=>Object.assign(Error(message),{code,httpStatus});
const fromGate=c=>String(c||'').replace(/_USDT$/,'-USDT');

/** The Gate 수동 주문 switch (gate-manual.json), default OFF. */
export class GateManualSwitch{
 constructor({directory=null,fileName='gate-manual.json',now=()=>Date.now()}={}){
  this.now=now;
  this.file=directory?path.join(directory,fileName):null;
  const saved=this.file&&fs.existsSync(this.file)?readStore(this.file):null;
  this.store={enabled:saved?.enabled===true,changedAt:num(saved?.changedAt)};
 }
 get enabled(){return this.store.enabled===true}
 set(enabled){
  this.store={enabled:enabled===true,changedAt:this.now()};
  if(this.file){fs.mkdirSync(path.dirname(this.file),{recursive:true});atomicWriteStore(this.file,{version:1,...this.store})}
  return this.status();
 }
 status(){return {enabled:this.enabled,changedAt:this.store.changedAt}}
}

/** Gate.io futures tickers in the BingX ticker shape the market list reads (symbol 'BTC-USDT'). */
export function gateTickerRows(raw){
 const out=[];
 for(const r of Array.isArray(raw)?raw:[]){
  if(!/^[A-Z0-9]{1,20}_USDT$/.test(String(r?.contract||'')))continue;
  out.push({symbol:fromGate(r.contract),lastPrice:num(r.last),priceChangePercent:num(r.change_percentage),
   quoteVolume:num(r.volume_24h_quote)??num(r.volume_24h_settle),highPrice:num(r.high_24h),lowPrice:num(r.low_24h)});
 }
 return out;
}

/** A contract of the adapter's contract list by canonical symbol ('BTCUSDT'), tradable only. */
export async function gateContractOf(adapter,rawSymbol){
 const symbol=normalizeManualSymbol(rawSymbol);
 if(!symbol)throw err('INVALID_SYMBOL','종목명을 입력하세요 (예: BTC, ETH, SOL)');
 const map=await adapter.contracts(symbol);
 const c=map?.get?.(symbol)||null;
 if(!c||c.tradable===false)throw err('NO_GATE_CONTRACT',`Gate.io 무기한 선물에서 ${displaySymbol(symbol)} 종목을 찾지 못했습니다`,404);
 return {symbol,contract:c};
}

/** Symbol info for the panel (same fields as the BingX /api/real/trade/info). */
export async function lookupGateTradeSymbol({rawSymbol,adapter,availableUSD=null,scalpHeld=new Set()}){
 const {symbol,contract:c}=await gateContractOf(adapter,rawSymbol);
 const [price,lev]=await Promise.all([
  adapter.lastPrice(c.venueSymbol,5000).catch(()=>null),
  adapter.leverage(c.venueSymbol).catch(()=>null),
 ]);
 const maxLev=pos(lev?.maxLongLeverage)??null;
 return {
  requestedSymbol:symbol,symbol:c.symbol,displaySymbol:displaySymbol(c.symbol),venueSymbol:c.venueSymbol,
  price:pos(price),tickSize:c.tickSize??null,quantityStep:c.quantityStep??null,
  minQuantityBase:pos(c.minQuantityBase)??0,minNotionalUSDT:0,unitMultiplier:1,
  maxLeverage:{long:maxLev,short:maxLev},currentLeverage:{long:null,short:null},
  availableUSD:num(availableUSD),copyHolding:[],
  scalpHolds:scalpHeld.has(c.symbol)||scalpHeld.has(c.venueSymbol),
 };
}

/** Open orders and price orders for the panel's list (BingX panel shape), sizes in coins. */
/** hidden: ids of price orders that belong to 처진 알트 숏 (its stops): it looks after them itself. */
export async function listGateOrdersForPanel({tradeClient,contracts,hidden=null}){
 // The 급락 그물 orders (up to 240 at a time) have their own page and are not the user's to cancel one by one.
 const rows=(await listGateOpenOrders(tradeClient)).filter(o=>!String(o.clientOrderId||'').startsWith(NET_TEXT)&&!hidden?.has(String(o.orderId).replace(/^tr:/,'')));
 const byVenue=new Map([...(contracts instanceof Map?contracts.values():[])].map(c=>[fromGate(c.venueSymbol),c]));
 return rows.map(o=>{
  const mult=pos(byVenue.get(o.venueSymbol)?.contractSizeBase)??1;
  return {...o,displaySymbol:displaySymbol(o.symbol),
   type:o.type==='LIMIT'?'LIMIT':(o.closePosition?'STOP_MARKET':o.type),
   origQty:o.sizeContracts?Number((o.sizeContracts*mult).toPrecision(12)):null,
   executedQty:0,time:o.time??null};
 }).sort((a,b)=>(b.time||0)-(a.time||0));
}

/** Execute a confirmed Gate.io real-account manual order. */
export async function executeGateManualOrder({
 confirm,enabled,symbol,side,orderType='MARKET',amountMode='MARGIN_USDT',amount,price=null,
 leverage,marginMode='CROSSED',tpPrice=null,slPrice=null,postOnly=false,
 adapter,scalpHeld=new Set(),weakUses=()=>false,maxMarginUSD=null,clientId=null,
}){
 if(confirm!==GATE_MANUAL_CONFIRM)throw err('CONFIRM_REQUIRED','Gate 실계좌 수동 주문 확인 문구가 필요합니다');
 if(enabled!==true)throw err('GATE_MANUAL_OFF','Gate 수동 주문이 꺼져 있습니다. Gate 단타 화면에서 켠 뒤 주문하세요',409);
 if(!adapter||adapter.mode!=='LIVE')throw err('GATE_LIVE_UNAVAILABLE','Gate.io 실계좌가 연결되어 있지 않습니다',409);
 if(String(marginMode||'CROSSED').toUpperCase()!=='CROSSED')throw err('GATE_CROSS_ONLY','Gate 수동 주문은 교차 마진만 지원합니다',400);
 const type=String(orderType||'MARKET').toUpperCase();
 const hasTp=tpPrice!=null&&String(tpPrice).trim()!=='',hasSl=slPrice!=null&&String(slPrice).trim()!=='';
 if(type==='LIMIT'&&(hasTp||hasSl))throw err('GATE_TPSL_MARKET_ONLY','Gate 지정가 주문에는 TP/SL을 함께 걸 수 없습니다. 시장가로 주문하거나, 체결 후 손절을 따로 거세요',400);
 const {contract:c}=await gateContractOf(adapter,symbol);
 if(scalpHeld.has(c.symbol)||scalpHeld.has(c.venueSymbol))
  throw err('GATE_SCALP_HOLDS',`Gate 단타가 ${displaySymbol(c.symbol)} 포지션을 들고 있어 수동 주문을 넣지 않습니다`,409);
 const [bal,mark,lev]=await Promise.all([
  adapter.balance(),
  adapter.lastPrice(c.venueSymbol,3000).catch(()=>null),
  adapter.leverage(c.venueSymbol).catch(()=>null),
 ]);
 // One-way or hedge (dual): read fresh; hedge split (dual_plus) or an unreadable mode refuses the order.
 let hedge;
 try{hedge=(await adapter.positionMode())?.dualSidePosition===true}
 catch(e){throw err('GATEIO_POSITION_MODE_UNSUPPORTED',`Gate.io 계정의 포지션 모드를 지원하지 않거나 읽지 못했습니다 (${e?.code||e?.message||'오류'}). 단방향 또는 양방향(헤지) 모드에서 주문합니다`,409)}
 const plan=planRealManualOrder({
  side,orderType:type,amountMode,amount,price,leverage,marginMode:'CROSSED',
  tpPrice:hasTp?tpPrice:null,slPrice:hasSl?slPrice:null,makerFirst:false,postOnly,
  contract:{...c,minNotionalUSDT:0,makerFeeRate:0.0002,takerFeeRate:0.0005},
  markPrice:mark,availableUSD:bal?.available??null,maxLeverage:pos(lev?.maxLongLeverage)??20,maxMarginUSD,
 });
 // The same side of a coin that 처진 알트 숏 uses (BTC long only while one of its own is left): Gate.io would make one position of the two, and a TP / SL
 // of this panel closes the whole side.
 if(weakUses(c.symbol,plan.side))throw err('GATE_WEAK_HOLDS',`처진 알트 숏이 ${displaySymbol(c.symbol)} ${plan.side==='LONG'?'롱':'숏'}을 쓰고 있어 같은 방향으로는 주문하지 않습니다 (Gate가 두 포지션을 하나로 합칩니다)`,409);
 const lane=hedge?{positionSide:plan.side}:{};
 try{await adapter.setLeverage(c.venueSymbol,hedge?plan.side:'BOTH',plan.leverage)}
 catch(e){
  if(e?.code==='GATE_HEDGE_LEVERAGE_LOCKED')throw err('GATE_HEDGE_LEVERAGE_LOCKED',`${displaySymbol(c.symbol)}에 열린 포지션이 있어 레버리지를 ${plan.leverage}배로 바꾸지 않습니다. 양방향 모드에서는 두 방향이 레버리지 하나를 같이 씁니다. 지금 레버리지와 같은 배수로 주문하세요`,409);
  throw e;
 }
 const cid=String(clientId||('gm'+Date.now().toString(36)+Math.random().toString(36).slice(2,6)));
 const res=await adapter.placeOrder({
  symbol:c.venueSymbol,side:plan.orderSide,...lane,type:plan.orderType,quantity:String(plan.qty),
  ...(plan.orderType==='LIMIT'?{price:String(plan.limitPrice),timeInForce:plan.postOnly?'PostOnly':'GTC'}:{}),
  clientOrderId:cid,
 });
 const filled=num(res?.executedQty)??0;
 if(plan.orderType==='MARKET'&&!(filled>0))throw err('GATE_NOT_FILLED','시장가 주문이 체결되지 않았습니다 (호가 부족 등). 포지션은 열리지 않았습니다',502);
 // TP / SL after a market fill: price orders that close the whole position (size 0, close:true), as the trailing stops.
 const closeSide=plan.orderSide==='BUY'?'SELL':'BUY',protect=[],protectErrors=[];
 for(const [kind,px,orderTypeName] of [['SL',plan.slPrice,'STOP_MARKET'],['TP',plan.tpPrice,'TAKE_PROFIT_MARKET']]){
  if(px==null||plan.orderType!=='MARKET')continue;
  try{
   const t=await adapter.placeOrder({symbol:c.venueSymbol,side:closeSide,...lane,type:orderTypeName,stopPrice:String(px),closePosition:'true'});
   protect.push({kind,price:px,orderId:t?.orderId??null});
  }catch(e){protectErrors.push(`${kind} ${px}: ${e?.code||e?.message||'실패'}`)}
 }
 const sideKo=plan.side==='LONG'?'롱':'숏';
 const typeKo=plan.orderType==='LIMIT'?`${plan.postOnly?'지정가(Post-Only)':'지정가'} ${plan.limitPrice}`:'시장가';
 const qty=plan.orderType==='MARKET'?filled:plan.qty;
 const warn=protectErrors.length?` · ⚠️ 보호 주문 실패(${protectErrors.join(', ')}): 포지션은 열렸고 이 주문은 걸리지 않았습니다`:'';
 return {
  ok:true,orderId:res?.orderId??null,clientOrderId:cid,executionMode:plan.orderType==='LIMIT'?(plan.postOnly?'POST_ONLY':'LIMIT'):'MARKET',
  filledQty:qty,plan,protect,...(protectErrors.length?{protectErrors}:{}),
  summary:`Gate ${plan.displaySymbol} ${sideKo} ${typeKo} · 수량 ${qty} (약 $${plan.marginUSD} · ${plan.leverage}배 교차)${plan.tpPrice?` · TP ${plan.tpPrice}`:''}${plan.slPrice?` · SL ${plan.slPrice}`:''}${warn}`,
 };
}

/** Cancel one Gate.io open order or price order (id 'tr:…'). */
export async function cancelGateOrder({confirm,symbol,orderId,adapter}={}){
 if(confirm!==GATE_CANCEL_CONFIRM)throw err('CONFIRM_REQUIRED','주문 취소 확인 문구가 필요합니다');
 if(!adapter||adapter.mode!=='LIVE')throw err('GATE_LIVE_UNAVAILABLE','Gate.io 실계좌가 연결되어 있지 않습니다',409);
 const id=String(orderId||'').trim();
 if(!id)throw err('ORDER_ID_REQUIRED','취소할 주문 ID가 필요합니다');
 const vs=String(symbol||'').trim().toUpperCase();
 if(!/^[A-Z0-9]{1,20}-USDT$/.test(vs))throw err('SYMBOL_REQUIRED','종목명이 필요합니다');
 await adapter.cancelOrder(vs,id);
 return {ok:true,orderId:id,venueSymbol:vs,summary:`Gate ${displaySymbol(vs.replace('-',''))} 주문 취소 완료 (#${id.slice(-6)})`};
}
