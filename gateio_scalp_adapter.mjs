// Gate.io USDT-settled perpetual futures adapter for ScalpExecutor.
// Translates ScalpExecutor's base-asset client contract to Gate.io's contract-based API (GateTradeClient + GateMarketData).
import {scalpExecConfig,scalpLiveExecConfig,SCALP_LIVE_CONFIRM_TOKEN} from './scalp_executor.mjs';
import {canonicalSymbol} from './venue_market_data.mjs';

const TRIGGER_PREFIX='tr:';
const num=v=>v==null||String(v).trim()===''||!Number.isFinite(Number(v))?null:Number(v);
const pos=v=>{const x=num(v);return x!==null&&x>0?x:null};

/** Gate.io requires custom order text to begin with "t-" and contain at most 28 [A-Za-z0-9_-] chars. */
export function gateClientText(clientOrderId){
 const clean=String(clientOrderId||'').replace(/[^A-Za-z0-9_-]/g,'');
 if(!clean)return undefined;
 return 't-'+clean.slice(-26);
}

/** Dedicated opt-in Gate.io scalp config (default OFF).
 * LIVE requires BOTH SCALP_GATE_MODE=LIVE AND SCALP_GATE_CONFIRM=REAL_MONEY_SCALP. */
export function scalpGateExecConfig(env=process.env){
 const raw=String(env.SCALP_GATE_MODE??'').trim().toUpperCase();
 const confirmed=String(env.SCALP_GATE_CONFIRM??'').trim()===SCALP_LIVE_CONFIRM_TOKEN;
 const wantLive=raw==='LIVE',wantTest=raw==='TESTNET';
 const mode=wantLive&&confirmed?'LIVE':wantTest?'TESTNET':'OFF';
 const refused=wantLive&&!confirmed?'LIVE_CONFIRM_REQUIRED':(raw===''||raw==='OFF'||raw==='LIVE'||raw==='TESTNET'?null:'MODE_INVALID');
 const n=(k,d,lo,hi)=>{const v=Number(env[k]);return env[k]!==undefined&&env[k]!==''&&Number.isFinite(v)&&v>=lo&&v<=hi?v:d};
 const base=mode==='LIVE'
  ?scalpLiveExecConfig({...env,SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN})
  :scalpExecConfig({...env,SCALP_EXEC_MODE:'TESTNET'});
 return {
  ...base,
  venue:'GATEIO',
  mode,
  refused,
  allowLive:mode==='LIVE',
  balanceCapUSD:n('SCALP_GATE_CAPITAL_CAP_USD',mode==='LIVE'?0:base.balanceCapUSD,0,1e7),
  maxMarginPct:n('SCALP_GATE_MAX_MARGIN_PCT',mode==='LIVE'?20:base.maxMarginPct,1,50),
  maxTotalMarginPct:n('SCALP_GATE_MAX_TOTAL_MARGIN_PCT',mode==='LIVE'?60:base.maxTotalMarginPct,1,95),
  maxOpen:n('SCALP_GATE_MAX_OPEN',mode==='LIVE'?3:base.maxOpen,0,200),
  minScore:n('SCALP_GATE_MIN_SCORE',base.minScore,0,100),
  universeSize:n('SCALP_GATE_UNIVERSE_SIZE',120,10,400),
  // Gate.io has many thin micro-caps: enforce spread and pre-funding guards on both TESTNET and LIVE.
  maxSpreadPct:n('SCALP_GATE_MAX_SPREAD_PCT',0.25,0,5),
  preFundingWindowMin:n('SCALP_GATE_PRE_FUNDING_WINDOW_MIN',15,0,60),
  preFundingExtremePct:n('SCALP_GATE_PRE_FUNDING_EXTREME_PCT',0.30,0,5),
  pumpAlerts:false,pumpQuick:false,pumpQuickSides:[],sweepDivTrade:false,
 };
}

// Gate.io reports in_dual_mode and, on newer accounts, position_mode (single | dual | dual_plus).
// Anything other than single position mode is treated as unsupported.
const gateNotSingleMode=a=>a?.in_dual_mode===true||(a?.position_mode!=null&&String(a.position_mode)!=='single');

export class GateScalpAdapter{
 constructor({tradeClient,market,now=Date.now}){
  if(!tradeClient)throw Error('GATE_TRADE_CLIENT_REQUIRED');
  if(!market)throw Error('GATE_MARKET_REQUIRED');
  this.tradeClient=tradeClient;
  this.market=market;
  this.now=now;
  this.mode=tradeClient.mode;
  this.venue='GATEIO';
  this.tickersCache={at:0,rows:[],byContract:new Map()};
 }

 async contracts(){
  return this.market.loadContracts();
 }

 async #contractFor(venueSymbol){
  const map=await this.market.loadContracts();
  const canon=canonicalSymbol('GATEIO',venueSymbol)||venueSymbol;
  return map.get(canon)||[...map.values()].find(c=>c.venueSymbol===venueSymbol)||null;
 }

 #multiplierOf(c){
  return pos(c?.contractSizeBase)??1;
 }

 // Round DOWN to the contract grid so an order is never larger than the executor planned.
 // A size below one grid step is refused instead of being raised to the venue minimum.
 #toContracts(c,baseQty){
  const mult=this.#multiplierOf(c);
  const raw=Number(baseQty)/mult*(1+1e-9);
  if(!(raw>0))return 0;
  const step=c?.decimalSizes&&pos(c?.contractStep)?Number(c.contractStep):1;
  const n=Number((Math.floor(raw/step)*step).toPrecision(12));
  if(!(n>0)){const e=Error('GATE_QTY_BELOW_MIN_CONTRACT');e.code='GATE_QTY_BELOW_MIN_CONTRACT';throw e}
  return n;
 }

 // Dual (hedge) position mode changes how Gate.io sizes and closes positions; this adapter only
 // supports single mode, so new positions are refused while the account is in dual mode.
 async #assertSingleMode(){
  const now=this.now();
  if(!this.dualCache||now-this.dualCache.at>60000){
   const a=await this.tradeClient.account();
   this.dualCache={at:now,dual:gateNotSingleMode(a)};
  }
  if(this.dualCache.dual){const e=Error('GATEIO_DUAL_MODE_UNSUPPORTED');e.code='GATEIO_DUAL_MODE_UNSUPPORTED';throw e}
 }

 #fromContracts(c,contracts){
  const mult=this.#multiplierOf(c);
  return Number((Math.abs(Number(contracts)||0)*mult).toPrecision(12));
 }

 #normPosition(row,c){
  if(!row||!row.contract)return null;
  const rawSize=num(row.size)??0;
  const signedBase=rawSize===0?0:(rawSize>0?1:-1)*this.#fromContracts(c,rawSize);
  return {
   symbol:row.contract,
   positionSide:'BOTH',
   positionAmt:String(signedBase),
   avgPrice:String(num(row.entry_price)??0),
   markPrice:String(num(row.mark_price)??0),
   unrealizedProfit:String(num(row.unrealised_pnl)??0),
   margin:String(num(row.margin)??0),
   leverage:num(row.cross_leverage_limit)||num(row.leverage)||0,
  };
 }

 async positions(venueSymbol){
  const map=await this.market.loadContracts().catch(()=>new Map());
  const byVenue=new Map([...map.values()].map(c=>[c.venueSymbol,c]));
  if(venueSymbol){
   try{
    const row=await this.tradeClient.position(venueSymbol);
    const norm=this.#normPosition(row,byVenue.get(venueSymbol));
    return norm&&Math.abs(Number(norm.positionAmt))>0?[norm]:[];
   }catch(e){
    if(String(e?.code||'')==='HTTP_404')return [];
    throw e;
   }
  }
  const rows=await this.tradeClient.positions();
  return (Array.isArray(rows)?rows:[])
   .map(r=>this.#normPosition(r,byVenue.get(r?.contract)))
   .filter(r=>r&&Math.abs(Number(r.positionAmt))>0);
 }

 async balance(){
  const a=await this.tradeClient.account();
  this.dualCache={at:this.now(),dual:gateNotSingleMode(a)};
  return {
   equity:num(a?.total)??num(a?.available),
   available:num(a?.available)!=null?Math.max(0,num(a.available)):null,
   inDualMode:gateNotSingleMode(a),
  };
 }

 async marginType(){return {marginType:'CROSSED'}}
 async setMarginType(){return {ok:true}}

 async leverage(venueSymbol){
  const c=await this.#contractFor(venueSymbol);
  const raw=c?this.market.rawContracts?.get(c.symbol):null;
  const maxLev=pos(raw?.leverage_max)??20;
  return {maxLongLeverage:maxLev,maxShortLeverage:maxLev,longLeverage:maxLev,shortLeverage:maxLev};
 }

 async setLeverage(venueSymbol,_side,lev){
  return this.tradeClient.setCrossLeverage(venueSymbol,Math.max(1,Math.floor(Number(lev)||1)));
 }

 #normOrder(o,c){
  if(!o)return null;
  const total=Math.abs(Number(o.size)||0),left=Math.abs(Number(o.left)||0);
  const filledContracts=Math.max(0,total-left);
  const executedQty=this.#fromContracts(c,filledContracts);
  const avgPrice=pos(o.fill_price)??pos(o.price)??0;
  const st=String(o.status||'').toLowerCase();
  const status=st==='open'?'NEW':executedQty>0?'FILLED':'CANCELED';
  return {
   orderId:String(o.id),
   clientOrderId:o.text||undefined,
   symbol:o.contract,
   status,
   executedQty:String(executedQty),
   avgPrice:String(avgPrice),
  };
 }

 #normTrigger(t){
  if(!t)return null;
  const st=String(t.status||'').toLowerCase();
  const fin=String(t.finish_as||'').toLowerCase();
  const status=st==='open'?'NEW':(st==='finished'&&fin==='succeeded')?'FILLED':'CANCELED';
  return {
   orderId:TRIGGER_PREFIX+String(t.id),
   symbol:t.initial?.contract,
   status,
   closePosition:t.initial?.close===true?'true':'false',
   executedQty:'0',
   avgPrice:String(pos(t.trigger?.price)??0),
  };
 }

 async placeOrder(params,{beforeSend}={}){
  const vs=params.symbol;
  const c=await this.#contractFor(vs);
  const type=String(params.type||'MARKET').toUpperCase();
  const side=String(params.side||'BUY').toUpperCase();
  const dir=side==='BUY'?1:-1;
  const isClose=String(params.closePosition).toLowerCase()==='true';
  const isReduce=isClose||String(params.reduceOnly).toLowerCase()==='true';
  if(!isReduce)await this.#assertSingleMode();

  if(type==='STOP_MARKET'||type==='TAKE_PROFIT_MARKET'){
   const stopPrice=String(params.stopPrice);
   // SELL stop closes a LONG when price <= stopPrice (rule 2); BUY stop closes a SHORT when price >= stopPrice (rule 1).
   // TAKE_PROFIT_MARKET reverses the rule.
   const isTp=type==='TAKE_PROFIT_MARKET';
   const rule=isTp?(side==='SELL'?1:2):(side==='SELL'?2:1);
   const size=isClose?0:dir*this.#toContracts(c,params.quantity);
   const payload={
    initial:{contract:vs,size,price:'0',tif:'ioc',reduce_only:true,...(isClose?{close:true}:{})},
    trigger:{strategy_type:0,price_type:1,price:stopPrice,rule},
   };
   const res=await this.tradeClient.placeTrigger(payload);
   return {orderId:TRIGGER_PREFIX+String(res?.id),symbol:vs,status:'NEW',closePosition:isClose?'true':'false'};
  }

  const tifRaw=String(params.timeInForce||'').toUpperCase();
  const isMarket=type==='MARKET';
  const tif=isMarket?'ioc':tifRaw==='POSTONLY'?'poc':tifRaw==='IOC'?'ioc':'gtc';
  const price=isMarket?'0':String(params.price);
  const size=isClose?0:dir*this.#toContracts(c,params.quantity);
  const text=gateClientText(params.clientOrderId);
  const order={
   contract:vs,size,price,tif,
   ...(isReduce?{reduce_only:true}:{}),
   ...(isClose?{close:true}:{}),
   ...(text?{text}:{}),
  };
  const res=await this.tradeClient.placeOrder(order,{beforeSend});
  return this.#normOrder(res,c);
 }

 async getOrder(venueSymbol,{orderId,clientOrderId}={}){
  const id=orderId!=null?String(orderId):gateClientText(clientOrderId);
  if(!id)return null;
  if(id.startsWith(TRIGGER_PREFIX)){
   const res=await this.tradeClient.getTrigger(id.slice(TRIGGER_PREFIX.length));
   return this.#normTrigger(res);
  }
  const c=await this.#contractFor(venueSymbol);
  const res=await this.tradeClient.getOrder(id);
  return this.#normOrder(res,c);
 }

 async cancelOrder(_venueSymbol,orderId,{clientOrderId}={}){
  const id=orderId!=null?String(orderId):gateClientText(clientOrderId);
  if(!id)return {ok:true};
  if(id.startsWith(TRIGGER_PREFIX))return this.tradeClient.cancelTrigger(id.slice(TRIGGER_PREFIX.length));
  return this.tradeClient.cancelOrder(id);
 }

 async openOrders(venueSymbol){
  const c=await this.#contractFor(venueSymbol);
  const [orders,triggers]=await Promise.all([
   this.tradeClient.openOrders(venueSymbol).catch(()=>[]),
   this.tradeClient.openTriggers(venueSymbol).catch(()=>[]),
  ]);
  return [
   ...(Array.isArray(orders)?orders:[]).map(o=>this.#normOrder(o,c)).filter(Boolean),
   ...(Array.isArray(triggers)?triggers:[]).map(t=>this.#normTrigger(t)).filter(Boolean),
  ];
 }

 async income({symbol,startTime,endTime,limit=100}={}){
  const q={limit:String(Math.min(100,Math.max(1,Number(limit)||100)))};
  if(Number(startTime)>0)q.from=String(Math.floor(Number(startTime)/1000));
  if(Number(endTime)>0)q.to=String(Math.ceil(Number(endTime)/1000));
  const rows=await this.tradeClient.accountBook(q);
  const typeMap={pnl:'REALIZED_PNL',fee:'TRADING_FEE',fund:'FUNDING_FEE'};
  return (Array.isArray(rows)?rows:[])
   .filter(r=>typeMap[r?.type]&&(!symbol||!r.contract||r.contract===symbol||String(r.text||'').includes(symbol)))
   .map(r=>({
    symbol:r.contract||symbol,
    incomeType:typeMap[r.type],
    income:String(num(r.change)??0),
    time:Math.round((num(r.time)||0)*1000),
   }));
 }

 /** Public Gate.io futures tickers normalized for ScalpExecutor universe selection. */
 async tickerRows(maxAgeMs=60000){
  if(this.tickersCache.rows.length&&this.now()-this.tickersCache.at<maxAgeMs)return this.tickersCache.rows;
  const raw=await this.market.tickers();
  const rows=[],byContract=new Map();
  for(const r of raw){
   if(!r?.contract)continue;
   const row={symbol:r.contract,quoteVolume:String(num(r.volume_24h_settle)??num(r.volume_24h_quote)??0),lastPrice:String(num(r.last)??0),fundingRate:String(num(r.funding_rate)??0)};
   rows.push(row);byContract.set(r.contract,row);
  }
  this.tickersCache={at:this.now(),rows,byContract};
  return rows;
 }

 async lastPrice(venueSymbol,maxAgeMs=15000){
  await this.tickerRows(maxAgeMs).catch(()=>{});
  return pos(this.tickersCache.byContract.get(venueSymbol)?.lastPrice);
 }
}
