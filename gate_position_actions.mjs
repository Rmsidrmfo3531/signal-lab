// Gate.io real-account position reads and reduce-only actions for the Gate.io trailing manager (user 2026-12-11
// "Gate 트레일링 만들어줘" / "그냥 지금 전부 실계좌로 옮겨"). Everything here only closes or protects an open position:
// a market close (all or part, reduce-only) and an exchange stop that closes the whole position (Gate.io price order
// with close:true). Nothing here opens or adds to a position, so the $300 cap of the Gate.io scalp is not involved.
//
// Positions the Gate.io scalp holds are tagged origin 'scalp' and refused here: the scalp keeps its own TP / stop /
// max-hold management, and the trailing manager skips them too (real_trailing.mjs). Origins are told by coin, so on a
// hedge (dual) account a manual position on the other side of a coin the scalp holds is left alone too.
//
// Hedge (dual) mode (user 2026-12-11 "쓴 적이 꽤나 있기 때문에 유지하려고 하는데"): a position row states its side
// (positionSide LONG / SHORT) and every order for it carries that side, so the adapter closes that side only.
import {normalizeVenuePosition} from './venue_positions.mjs';
import {gatePositionModeOf,gateOrderLane} from './gateio_scalp_adapter.mjs';
import {roundDecimalToStep} from './decimal_grid.mjs';
import {feeNetBreakevenPrice,REAL_TRAILING_DEFAULTS} from './real_trailing.mjs';
import {displaySymbol} from './public/symbol_display.js';

const num=v=>{const n=Number(v);return Number.isFinite(n)?n:null};
const pos=v=>{const n=num(v);return n!==null&&n>0?n:null};
const ACTIONS=['CLOSE_ALL','CLOSE_HALF','BREAKEVEN_STOP','SET_STOP_LOSS','TRAIL_STOP','CANCEL_STOP'];
const fromGate=c=>String(c||'').replace('_','-');
const fail=(status,error,message)=>({ok:false,status,error,message});
/** {positionSide} of a hedge-mode position (LONG / SHORT), nothing for a one-way one. */
const laneOf=p=>p?.positionSide==='LONG'||p?.positionSide==='SHORT'?{positionSide:p.positionSide}:{};

/** The margin the Gate.io app divides the ROI of a cross USDT position by: that of its entry value, value / leverage + the exit fee it keeps
 * aside (gate.com help 22156 "Order Cost" and 22148: long value x fee, short value x (1 + 1 / leverage) x fee; 0.075 %). Checked on the
 * app's own screen (2026-12-28, twelve positions at two, seven and ten times): the ROI to 0.02 points. The initial_margin the API states is
 * the one at the mark price; moved to the entry price it stands in where the leverage is not known, or where the two are further apart than
 * a price between two reads explains (another fee or leverage than thought). */
const EXIT_FEE=.00075;
const appRoeMargin=(p,stated,mark)=>{
 const moved=stated&&mark&&p.avg?stated*p.avg/mark:stated;
 if(!p.avg||!p.size||!p.leverage)return moved;
 const at=p.avg*p.size*(1/p.leverage+EXIT_FEE*(p.direction==='SHORT'?1+1/p.leverage:1));
 return moved&&Math.abs(at/moved-1)>.02?moved:at;
};

/** Gate.io adapter rows (BingX form, venue_positions.mjs) -> normalized positions. A cross position whose leverage the
 * venue does not report falls back to the venue's margin, so its ROE can still be worked out. */
export function gatePositionRows(rows,{markOf=()=>null}={}){
 return (Array.isArray(rows)?rows:[]).map(r=>{
  const p=normalizeVenuePosition(r,{markOf});
  if(!p)return null;
  if(!(p.initialMargin>0)){
   const m=pos(r?.margin);
   if(m){p.initialMargin=m;p.margin=m;p.roePct=p.unrealized!==null?p.unrealized/m*100:null}
  }
  // venueMargin: the position margin as Gate.io states it (initial_margin, else margin). On cross margin (no margin of its own)
  // it follows the mark price. roeMargin: what its app divides the ROI by (appRoeMargin; isolated: the stated one).
  // Display only; nothing that trades reads them.
  const stated=pos(r?.gateInitialMargin),own=pos(r?.margin),readMark=pos(r?.markPrice);
  return {...p,venue:'GATEIO',venueMargin:stated??own,roeMargin:own?stated??own:appRoeMargin(p,stated,readMark)};
 }).filter(Boolean);
}

/** Position summary figures as the Gate.io app shows them (user 2026-12-12 20:34 KST "서로 안맞는데 너무?"): the mark
 * price read right now from the public tickers (marks: contract -> mark price; a position row's mark_price can be older
 * than the app's), unrealized = (mark - entry) x size, ROI = unrealized / the position margin. A row without a fresh mark
 * keeps the venue's own figures. Display only: returns new rows, changes nothing that trades.
 * The margin of the ROI is the one at the entry price (appRoeMargin; Sung 2026-12-28 14:08 KST "gate앱이랑 똑같이 해야지 수익률"): the
 * margin Gate.io states for a cross position follows the mark, so it put a short that had fallen far above the app. */
export function gateSummaryFigures(rows,marks=new Map()){
 return (Array.isArray(rows)?rows:[]).map(p=>{
  if(!p||typeof p!=='object')return p;
  const mark=pos(marks.get?.(p.venueSymbol)??marks.get?.(p.symbol)),avg=pos(p.avg),size=pos(p.size),sign=p.direction==='LONG'?1:p.direction==='SHORT'?-1:0;
  const out={...p};
  if(mark&&avg&&size&&sign){out.mark=mark;out.unrealized=+(sign*(mark-avg)*size).toFixed(8)}
  const m=pos(p.roeMargin)??pos(p.venueMargin)??pos(p.initialMargin)??pos(p.margin);
  if(m&&out.unrealized!=null&&Number.isFinite(Number(out.unrealized)))out.roePct=Number(out.unrealized)/m*100;
  return out;
 });
}

/** contract mark prices from Gate.io's public futures tickers (venueSymbol form, e.g. BTC-USDT). */
export function gateTickerMarks(tickers){
 const m=new Map();
 for(const t of Array.isArray(tickers)?tickers:[]){const c=String(t?.contract||'');const v=pos(t?.mark_price);if(c&&v)m.set(c.replace(/_USDT$/,'-USDT'),v)}
 return m;
}

/** origin 'scalp' for a coin the Gate.io scalp holds (or has reserved), 'net' for a side the 급락 그물 runner holds
 * (gate_net_live.mjs owns), 'weak' for one the 처진 알트 숏 runner holds (gate_weak_live.mjs owns), 'manual' for anything else. */
export function tagGateOrigins(positions,scalpHeld=new Set(),netOwns=()=>false,weakOwns=()=>false){
 return positions.map(p=>({...p,origin:scalpHeld.has(p.symbol)||scalpHeld.has(p.venueSymbol)?'scalp':netOwns(p.symbol,p.direction,p.size)?'net':weakOwns(p.symbol,p.direction,p.size)?'weak':'manual'}));
}

/** For the position summary only. Gate.io keeps one position per coin and side, so what is added by hand to a position of 처진 알트 숏
 * (its BTC long above all) comes back as one row, tagged manual. Told apart there as two rows: what the runner holds (held: its own
 * {symbol, direction, size, avg}) and the rest, by hand. Margin by size; the two results add up to the row's. New rows, nothing
 * that trades reads them. */
export function splitWeakShare(rows,held=[]){
 return (Array.isArray(rows)?rows:[]).flatMap(p=>{
  const h=p?.origin==='manual'?held.find(h=>h?.symbol===p.symbol&&h.direction===p.direction):null,size=pos(p?.size),own=pos(h?.size),avg=pos(p?.avg),ownAvg=pos(h?.avg);
  if(!size||!own||!avg||!ownAvg||size<=own*(1+1e-6))return [p];
  const rest=size-own,restAvg=pos((avg*size-ownAvg*own)/rest);
  // A part of it closed by hand moves the rest's average away from any real price: both then show the average Gate.io states.
  const known=restAvg&&restAvg>avg/2&&restAvg<avg*2,sign=p.direction==='LONG'?1:-1,total=p.unrealized==null?null:num(p.unrealized),mark=pos(p.mark);
  const ownPnl=total===null?null:known&&mark?sign*(mark-ownAvg)*own:total*own/size;
  const part=(origin,qty,entry,unrealized)=>{
   const out={...p,origin,size:qty,avg:entry,unrealized};
   for(const k of ['margin','initialMargin','venueMargin'])if(pos(p[k]))out[k]=p[k]*qty/size;
   if(pos(p.roeMargin))out.roeMargin=p.roeMargin*qty*entry/(size*avg);
   const m=pos(out.roeMargin)??pos(out.venueMargin)??pos(out.initialMargin)??pos(out.margin);
   out.roePct=m&&unrealized!==null?unrealized/m*100:null;
   return out;
  };
  return [part('weak',own,known?ownAvg:avg,ownPnl),part('manual',rest,known?restAvg:avg,total===null?null:total-ownPnl)];
 });
}

/** Open orders and price (trigger) orders of the Gate.io account, in the shape real_trailing.mjs reads (side, type,
 * reduceOnly, closePosition), so a user TP / SL on a position keeps the trailing off it. Throws when unreadable.
 * Hedge (dual) mode: each order states the side it belongs to (gateOrderLane); one it does not tell, or any order while
 * the mode cannot be read, stays BOTH, which counts on either side (fail safe: the position stays protected). */
export async function listGateOpenOrders(tradeClient){
 const [orders,triggers,account]=await Promise.all([tradeClient.openOrders(),tradeClient.openTriggers(),
  typeof tradeClient.account==='function'?tradeClient.account().catch(()=>null):null]);
 const hedge=gatePositionModeOf(account)==='dual',laneFor=o=>hedge?gateOrderLane(o)??'BOTH':'BOTH';
 const out=[];
 for(const o of Array.isArray(orders)?orders:[]){
  const size=num(o?.size);if(!o?.contract||!size)continue;
  out.push({orderId:String(o.id),venueSymbol:fromGate(o.contract),symbol:fromGate(o.contract).replace('-',''),
   side:size>0?'BUY':'SELL',positionSide:laneFor(o),type:'LIMIT',price:pos(o.price),stopPrice:null,
   reduceOnly:o.is_reduce_only===true||o.reduce_only===true,closePosition:o.is_close===true||o.close===true,
   clientOrderId:o.text?String(o.text).slice(0,64):null,sizeContracts:Math.abs(size),time:num(o.create_time)?Math.round(num(o.create_time)*1000):null});
 }
 for(const t of Array.isArray(triggers)?triggers:[]){
  const i=t?.initial||{};if(!i.contract)continue;
  const size=num(i.size)??0,rule=Number(t?.trigger?.rule);
  // A close-all trigger has size 0: its side is the closing side of the position, which the rule tells
  // (rule 2 = price <= trigger: closes a LONG, rule 1 = price >= trigger: closes a SHORT, for a stop).
  // Hedge mode: a whole-side close (auto_size) closes the side it names, whatever the rule.
  const lane=laneFor({...i,order_type:t?.order_type});
  const side=size>0?'BUY':size<0?'SELL':lane==='LONG'?'SELL':lane==='SHORT'?'BUY':rule===2?'SELL':rule===1?'BUY':'';
  out.push({orderId:'tr:'+String(t.id),venueSymbol:fromGate(i.contract),symbol:fromGate(i.contract).replace('-',''),
   side,positionSide:lane,type:'STOP_MARKET',price:null,stopPrice:pos(t?.trigger?.price),
   reduceOnly:i.reduce_only===true||i.is_reduce_only===true,closePosition:i.close===true||i.is_close===true||Boolean(i.auto_size),
   clientOrderId:i.text?String(i.text).slice(0,64):null,sizeContracts:Math.abs(size)||null,time:num(t?.create_time)?Math.round(num(t.create_time)*1000):null});
 }
 return out;
}

/**
 * executeAction for a RealTrailingManager on the Gate.io real account. Same arguments and results as the BingX
 * executeRealPositionAction (server.mjs). readPositions() gives the current normalized, origin-tagged positions.
 */
export function createGatePositionAction({adapter,readPositions,feePct=()=>REAL_TRAILING_DEFAULTS.roundTripFeePct,available=()=>true,log=()=>{}}){
 return async function executeGatePositionAction({symbol,direction=null,action,stopPrice=null,lossRoePct=null,closePct=null,replaceOrderId=null,replaceOrderIds=null,venueSymbol=null,orderId=null}={}){
  if(!available()||!adapter)return fail(409,'GATE_LIVE_UNAVAILABLE','Gate.io 실계좌가 연결되어 있지 않습니다');
  if(!ACTIONS.includes(action))return fail(400,'INVALID_ACTION','지원하지 않는 포지션 작업입니다');
  if(action==='CANCEL_STOP'){
   if(!venueSymbol||orderId==null)return fail(400,'ORDER_REQUIRED','취소할 스탑 주문이 없습니다');
   try{await adapter.cancelOrder(venueSymbol,String(orderId))}catch(e){return fail(502,e?.code||'CANCEL_FAILED',e?.message||'스탑 주문 취소 실패')}
   return {ok:true,action,orderId:String(orderId)};
  }
  let open;
  try{open=await readPositions()}catch(e){return fail(502,'POSITIONS_UNREADABLE','Gate.io 포지션을 조회하지 못했습니다')}
  const norm=String(symbol||'').trim().toUpperCase().replace(/[-_]/g,'');
  const targets=(Array.isArray(open)?open:[]).filter(p=>p.symbol===norm&&(!direction||p.direction===direction));
  if(!targets.length)return fail(404,'POSITION_NOT_FOUND','해당 조건의 보유 포지션이 없습니다');
  if(targets.length!==1)return fail(400,'SINGLE_POSITION_REQUIRED','방향을 지정한 단일 포지션에만 적용됩니다');
  const p=targets[0];
  // The Gate.io scalp manages its own positions (TP, final stop, max hold): never touched from here.
  if(p.origin==='scalp')return fail(409,'GATE_SCALP_POSITION','Gate 단타가 관리하는 포지션입니다');
  if(p.origin==='net')return fail(409,'GATE_NET_POSITION','급락 그물이 관리하는 포지션입니다');
  if(p.origin==='weak')return fail(409,'GATE_WEAK_POSITION','처진 알트 숏이 관리하는 포지션입니다');
  const dir=p.direction==='LONG'?1:-1,closeSide=p.direction==='LONG'?'SELL':'BUY';
  const c=(await adapter.contracts(p.symbol).catch(()=>new Map()))?.get?.(p.symbol)||null;
  const disp=displaySymbol(p.symbol),sideKo=p.direction==='LONG'?'롱':'숏';
  if(action==='CLOSE_ALL'||action==='CLOSE_HALF'){
   const part=Number.isFinite(Number(closePct))&&Number(closePct)>0&&Number(closePct)<100?Math.round(Number(closePct)):50;
   try{
    if(action==='CLOSE_ALL'){
     const o=await adapter.placeOrder({symbol:p.venueSymbol,side:closeSide,...laneOf(p),type:'MARKET',closePosition:'true'});
     return {ok:true,action,symbol:disp,direction:p.direction,orderId:o?.orderId??null,summary:`Gate ${disp} ${sideKo} 전량 청산`};
    }
    const step=c?.quantityStep||null,raw=p.size*part/100;
    const qty=step?roundDecimalToStep(raw,step,'DOWN'):String(raw);
    if(!(Number(qty)>0)||(pos(c?.minQuantityBase)&&Number(qty)<Number(c.minQuantityBase)))
     return fail(409,'HALF_QTY_TOO_SMALL','부분 청산 수량이 최소 주문 수량보다 작습니다');
    const o=await adapter.placeOrder({symbol:p.venueSymbol,side:closeSide,...laneOf(p),type:'MARKET',quantity:qty,reduceOnly:'true'});
    return {ok:true,action,symbol:disp,direction:p.direction,closePct:part,quantity:Number(qty),orderId:o?.orderId??null,summary:`Gate ${disp} ${sideKo} ${part}% 청산`};
   }catch(e){return fail(502,e?.code||'CLOSE_ORDER_FAILED',e?.message||'청산 주문 실패')}
  }
  const mark=p.mark;
  if(!(p.avg>0)||!(mark>0))return fail(502,'PRICE_UNAVAILABLE','현재가 또는 평단가를 확인하지 못했습니다');
  const tick=c?.tickSize||null;
  let target;
  if(action==='BREAKEVEN_STOP'){
   const be=feeNetBreakevenPrice({avg:p.avg,direction:p.direction,feePct:feePct()});
   target=tick?roundDecimalToStep(be,tick,p.direction==='LONG'?'UP':'DOWN'):String(+be.toPrecision(8));
   if(!(dir*(mark-Number(target))>0))return fail(409,'NOT_IN_PROFIT','현재가가 평균 진입가+수수료보다 수익 구간에 있을 때만 본전 스탑을 걸 수 있습니다');
  }else if(action==='TRAIL_STOP'){
   const raw=Number(stopPrice);
   if(!(raw>0))return fail(400,'INVALID_STOP_PRICE','잠금 스탑 가격이 없습니다');
   target=tick?roundDecimalToStep(raw,tick,p.direction==='LONG'?'DOWN':'UP'):String(+raw.toPrecision(8));
   if(!(dir*(mark-Number(target))>0))return fail(409,'STOP_PASSED','현재가가 이미 잠금 스탑 가격을 지났습니다');
  }else{
   const roe=Number(lossRoePct),explicit=Number(stopPrice);
   let raw=Number.isFinite(explicit)&&explicit>0?explicit:null;
   if(!raw&&Number.isFinite(roe)&&roe>=2&&roe<=90){
    const lev=Math.max(1,Number(p.leverage)||1),ref=dir*(mark-p.avg)<0?mark:p.avg;
    raw=ref*(1-dir*(roe/100)/lev);
   }
   if(!(raw>0)||!(dir*(mark-raw)>0))return fail(400,'INVALID_STOP_PRICE','손절가는 현재가보다 손실 방향에 위치해야 합니다');
   target=tick?roundDecimalToStep(raw,tick,p.direction==='LONG'?'DOWN':'UP'):String(+raw.toPrecision(6));
  }
  // The new stop goes in first, then the old ones are cancelled: the position is never left without a stop.
  let placed;
  try{placed=await adapter.placeOrder({symbol:p.venueSymbol,side:closeSide,...laneOf(p),type:'STOP_MARKET',stopPrice:String(target),closePosition:'true'})}
  catch(e){return fail(502,e?.code||'STOP_ORDER_FAILED',e?.message||'스탑 주문 실패')}
  const newId=placed?.orderId!=null?String(placed.orderId):null;
  const old=[...new Set([...(Array.isArray(replaceOrderIds)?replaceOrderIds:[]),...(replaceOrderId!=null?[replaceOrderId]:[])].filter(Boolean).map(String))];
  const canceledOrderIds=[],staleOrderIds=[];
  if(action==='TRAIL_STOP'){
   for(const id of old){
    if(id===newId)continue;
    try{await adapter.cancelOrder(p.venueSymbol,id);canceledOrderIds.push(id)}catch(e){staleOrderIds.push(id);log('old stop cancel',e?.code||e?.message)}
   }
  }
  const label=action==='BREAKEVEN_STOP'?'본전 스탑(수수료 포함)':action==='TRAIL_STOP'?'트레일링 잠금 스탑':`손절 스탑${Number(lossRoePct)>0?` (-${Number(lossRoePct)}% ROE)`:''}`;
  return {ok:true,action,symbol:disp,direction:p.direction,stopPrice:Number(target),orderId:newId,venueSymbol:p.venueSymbol,
   ...(canceledOrderIds.length?{canceledOrderIds}:{}),...(staleOrderIds.length?{staleOrderId:staleOrderIds[0],staleOrderIds}:{}),
   summary:`Gate ${disp} ${sideKo} ${label} 설정 (${target} USDT)`};
 };
}
