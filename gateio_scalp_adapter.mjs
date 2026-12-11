// Gate.io USDT-settled perpetual futures adapter for ScalpExecutor.
// Translates ScalpExecutor's base-asset client contract to Gate.io's contract-based API (GateTradeClient + GateMarketData).
import {scalpExecConfig,scalpLiveExecConfig,SCALP_LIVE_CONFIRM_TOKEN} from './scalp_executor.mjs';
import {canonicalSymbol} from './venue_market_data.mjs';

const TRIGGER_PREFIX='tr:';
// ScalpExecutor names a coin the BingX way ('BTC-USDT'): its universe filter, pump / sweep / box paths and held-symbol
// checks all expect that form. Gate.io names the same contract 'BTC_USDT'. The adapter shows the executor the BingX form
// and translates at the Gate.io boundary, both ways (a Gate.io name passes through unchanged).
export const toGateContract=vs=>String(vs??'').replace(/-USDT$/,'_USDT');
export const fromGateContract=vs=>String(vs??'').replace(/_USDT$/,'-USDT');
const num=v=>v==null||String(v).trim()===''||!Number.isFinite(Number(v))?null:Number(v);
const pos=v=>{const x=num(v);return x!==null&&x>0?x:null};

/** Gate.io requires custom order text to begin with "t-" and contain at most 28 [A-Za-z0-9_-] chars. */
export function gateClientText(clientOrderId){
 const clean=String(clientOrderId||'').replace(/[^A-Za-z0-9_-]/g,'');
 if(!clean)return undefined;
 return 't-'+clean.slice(-26);
}

/** The Gate.io real-account scalp's default capital cap in USDT (user 2026-12-11 "$300"). */
export const GATE_LIVE_CAPITAL_CAP_DEFAULT=300;

/** The Gate.io scalp's files. LIVE keeps its own store, journal and signal log, so the testnet's open positions, history and
 * daily stop never carry over to the real account when SCALP_GATE_MODE changes (and back). TESTNET keeps the names it had. */
export function gateScalpFiles(mode){
 const live=String(mode||'').toUpperCase()==='LIVE';
 return live
  ?{fileName:'scalp-store-gate-live.json',journalFileName:'scalp-journal-gate-live.jsonl',signalsFileName:'scalp-signals-gate-live.jsonl'}
  :{fileName:'scalp-store-gate.json',journalFileName:'scalp-journal-gate.jsonl',signalsFileName:'scalp-signals-gate.jsonl'};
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
  // LIVE: $300 by default (user 2026-12-11 "$300", the first real-money trial on Gate.io); SCALP_GATE_CAPITAL_CAP_USD=0 = no cap.
  balanceCapUSD:n('SCALP_GATE_CAPITAL_CAP_USD',mode==='LIVE'?GATE_LIVE_CAPITAL_CAP_DEFAULT:base.balanceCapUSD,0,1e7),
  maxMarginPct:n('SCALP_GATE_MAX_MARGIN_PCT',mode==='LIVE'?20:base.maxMarginPct,1,50),
  maxTotalMarginPct:n('SCALP_GATE_MAX_TOTAL_MARGIN_PCT',mode==='LIVE'?60:base.maxTotalMarginPct,1,95),
  maxOpen:n('SCALP_GATE_MAX_OPEN',mode==='LIVE'?3:base.maxOpen,0,200),
  minScore:n('SCALP_GATE_MIN_SCORE',base.minScore,0,100),
  // Same as the BingX scalp of the same mode (SCALP_* on TESTNET, SCALP_LIVE_* on LIVE) unless a SCALP_GATE_* value is set
  // (user 2026-12-11 "아예 전부 똑같게"): universe, spread and pre-funding guards, and the strategy switches (pump alerts,
  // pump quick entry, sweep divergence, crime radar) all follow the base config.
  universeSize:n('SCALP_GATE_UNIVERSE_SIZE',base.universeSize,10,400),
  maxSpreadPct:n('SCALP_GATE_MAX_SPREAD_PCT',base.maxSpreadPct,0,5),
  preFundingWindowMin:n('SCALP_GATE_PRE_FUNDING_WINDOW_MIN',base.preFundingWindowMin,0,60),
  preFundingExtremePct:n('SCALP_GATE_PRE_FUNDING_EXTREME_PCT',base.preFundingExtremePct,0,5),
 };
}

/** The capital cap of the Gate.io testnet scalp, worked out as the BingX testnet scalp's (server.mjs scalpExec balance):
 * the scalp's own cap (SCALP_GATE_CAPITAL_CAP_USD, else SCALP_BALANCE_CAP_USD) within the testnet page's cap, else the
 * LIVE_BALANCE_CAP_USD cap within it, else the page's cap alone (Infinity when none is set). */
export function gateTestnetCapUSD({gateCapUSD=0,liveCapUSD=0,budgetCapUSD=Infinity}={}){
 const budget=Number(budgetCapUSD)>0?Number(budgetCapUSD):Infinity;
 if(Number(gateCapUSD)>0)return Math.min(Number(gateCapUSD),budget);
 if(Number(liveCapUSD)>0)return Math.min(Number(liveCapUSD),budget);
 return budget;
}

// Gate.io reports in_dual_mode and, on newer accounts, position_mode (single | dual | dual_plus).
// Anything other than single position mode is treated as unsupported.
const gateNotSingleMode=a=>a?.in_dual_mode===true||(a?.position_mode!=null&&String(a.position_mode)!=='single');

export class GateScalpAdapter{
 /** market: Gate.io's public market data (tickers for the universe, prices). contractsMarket: the contract list the orders
  * go to, read from the same host as tradeClient. The testnet lists fewer contracts than Gate.io's main site, with their
  * own size and price grids: a contract that only the main site lists would be refused by the testnet (HTTP 400), so on
  * TESTNET the contracts, their grids and the leverage limits come from the testnet list (defaults to market). */
 constructor({tradeClient,market,contractsMarket=null,now=Date.now}){
  if(!tradeClient)throw Error('GATE_TRADE_CLIENT_REQUIRED');
  if(!market)throw Error('GATE_MARKET_REQUIRED');
  this.tradeClient=tradeClient;
  this.market=market;
  this.contractsMarket=contractsMarket||market;
  this.now=now;
  this.mode=tradeClient.mode;
  this.venue='GATEIO';
  this.tickersCache={at:0,rows:[],byContract:new Map()};
  this.viewCache={source:null,map:new Map()};
 }

 /** The Gate.io contract list keyed by canonical symbol ('BTCUSDT'), each venueSymbol in the executor's form ('BTC-USDT');
  * gateContract keeps the Gate.io name. With a symbol that is missing or not tradable in the cached copy (a listing or
  * a suspension since the last read), the list is read again at once, at most once a minute (as BingX contractsFor). */
 async contracts(symbol){
  let map=await this.contractsMarket.loadContracts();
  if(symbol&&map.get(symbol)?.tradable!==true&&!(this.now()-(this.forcedContractsAt||0)<60000)){
   this.forcedContractsAt=this.now();
   try{map=await this.contractsMarket.loadContracts({force:true})}catch{}
  }
  if(this.viewCache.source!==map){
   const view=new Map();
   for(const [k,c] of map)view.set(k,{...c,venueSymbol:fromGateContract(c.venueSymbol),gateContract:c.venueSymbol});
   this.viewCache={source:map,map:view};
  }
  return this.viewCache.map;
 }

 async #contractFor(venueSymbol){
  const map=await this.contractsMarket.loadContracts();
  const gate=toGateContract(venueSymbol);
  const canon=canonicalSymbol('GATEIO',gate)||venueSymbol;
  return map.get(canon)||[...map.values()].find(c=>c.venueSymbol===gate)||null;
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
   symbol:fromGateContract(row.contract),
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
  const map=await this.contractsMarket.loadContracts().catch(()=>new Map());
  const byVenue=new Map([...map.values()].map(c=>[c.venueSymbol,c]));
  // TESTNET: one coin's position is read from the whole list (GET /positions) rather than GET /positions/{contract}, which
  // the testnet answered with HTTP 400 before an entry (2026-12-11, RIVERUSDT): an empty list row is simply no position.
  if(venueSymbol&&this.mode==='TESTNET'){
   const gate=toGateContract(venueSymbol);
   const rows=await this.tradeClient.positions();
   return (Array.isArray(rows)?rows:[])
    .filter(r=>r?.contract===gate)
    .map(r=>this.#normPosition(r,byVenue.get(gate)))
    .filter(r=>r&&Math.abs(Number(r.positionAmt))>0);
  }
  if(venueSymbol){
   const gate=toGateContract(venueSymbol);
   try{
    const row=await this.tradeClient.position(gate);
    const norm=this.#normPosition(row,byVenue.get(gate));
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
  const raw=c?this.contractsMarket.rawContracts?.get(c.symbol):null;
  const maxLev=pos(raw?.leverage_max)??20;
  return {maxLongLeverage:maxLev,maxShortLeverage:maxLev,longLeverage:maxLev,shortLeverage:maxLev};
 }

 async setLeverage(venueSymbol,_side,lev){
  return this.tradeClient.setCrossLeverage(toGateContract(venueSymbol),Math.max(1,Math.floor(Number(lev)||1)));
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
   symbol:fromGateContract(o.contract),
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
   symbol:t.initial?.contract==null?undefined:fromGateContract(t.initial.contract),
   status,
   closePosition:t.initial?.close===true?'true':'false',
   executedQty:'0',
   avgPrice:String(pos(t.trigger?.price)??0),
  };
 }

 async placeOrder(params,{beforeSend}={}){
  const vs=toGateContract(params.symbol);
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
   return {orderId:TRIGGER_PREFIX+String(res?.id),symbol:fromGateContract(vs),status:'NEW',closePosition:isClose?'true':'false'};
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
  const c=await this.#contractFor(venueSymbol),gate=toGateContract(venueSymbol);
  const [orders,triggers]=await Promise.all([
   this.tradeClient.openOrders(gate).catch(()=>[]),
   this.tradeClient.openTriggers(gate).catch(()=>[]),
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
  const gate=symbol?toGateContract(symbol):null;
  return (Array.isArray(rows)?rows:[])
   .filter(r=>typeMap[r?.type]&&(!gate||!r.contract||r.contract===gate||String(r.text||'').includes(gate)))
   .map(r=>({
    symbol:r.contract?fromGateContract(r.contract):symbol,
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
  for(const r of Array.isArray(raw)?raw:[]){
   if(!/^[A-Z0-9]{1,20}_USDT$/.test(String(r?.contract||'')))continue;
   const row={symbol:fromGateContract(r.contract),quoteVolume:String(num(r.volume_24h_settle)??num(r.volume_24h_quote)??0),lastPrice:String(num(r.last)??0),fundingRate:String(num(r.funding_rate)??0)};
   rows.push(row);byContract.set(row.symbol,row);
  }
  this.tickersCache={at:this.now(),rows,byContract};
  return rows;
 }

 async lastPrice(venueSymbol,maxAgeMs=15000){
  await this.tickerRows(maxAgeMs).catch(()=>{});
  return pos(this.tickersCache.byContract.get(fromGateContract(venueSymbol))?.lastPrice);
 }
}
