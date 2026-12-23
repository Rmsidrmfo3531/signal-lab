// Signed REST clients for live/testnet futures trading on BingX and Gate.io.
// Secrets live only inside these objects: they are never returned, logged or
// included in error messages. Hosts are fixed per mode; nothing else is reachable.
import {createHmac,createHash} from 'node:crypto';
import {readLimitedJSON,VenueHttpError} from './bingx_market.mjs';

export const LIVE_HOSTS=Object.freeze({
 BINGX:{LIVE:'https://open-api.bingx.com',TESTNET:'https://open-api-vst.bingx.com'},
 // Gate.io TestNet (official APIv4 docs): api-testnet.gateapi.io; the old fx-api-testnet host is retired.
 GATEIO:{LIVE:'https://api.gateio.ws',TESTNET:'https://api-testnet.gateapi.io'}
});
const clean=message=>String(message??'').replace(/[A-Za-z0-9]{24,}/g,'[redacted]').slice(0,200);

// ---- BingX ---------------------------------------------------------------------
/** Official procedure: all params sorted by key (ASCII), joined unencoded as
 * key=value&..., HMAC-SHA256 with the secret, lowercase hex. */
export function bingxSignatureString(params){
 return Object.keys(params).sort().map(key=>`${key}=${params[key]}`).join('&');
}
export function bingxSign(params,secret){return createHmac('sha256',secret).update(bingxSignatureString(params)).digest('hex')}
/** URL query: values with [ or { are percent-encoded; the signature uses raw values. */
function bingxQuery(params,signature){
 const raw=bingxSignatureString(params),needs=/[[{]/.test(raw);
 const parts=Object.keys(params).sort().map(key=>`${key}=${needs?encodeURIComponent(String(params[key])):params[key]}`);
 return parts.join('&')+'&signature='+signature;
}

// A local refusal is distinct from an unknown exchange response: the caller may release its reservation.
function checkOrderDispatch(beforeSend){
 const reason=beforeSend?.();
 if(reason)throw Object.assign(Error(reason),{code:'ENTRY_NOT_SENT',reason});
}

export class BingXTradeClient{
 constructor({apiKey,secret,mode='TESTNET',fetcher=globalThis.fetch,now=Date.now,timeoutMs=10000,recvWindow=5000}={}){
  if(!['LIVE','TESTNET'].includes(mode))throw Error('LIVE_MODE_INVALID');
  if(!apiKey||!secret)throw Error('LIVE_CREDENTIALS_MISSING');
  const host=LIVE_HOSTS.BINGX[mode];
  // Keep the secret in a closure, not on the instance.
  // BingX limits request rates per key: signed calls go out one at a time with a small gap, and an
  // HTTP 429 pauses every call for the time the venue asks (Retry-After, else 10 s). A read (GET)
  // is tried once more after the pause; an order refused with 429 (not taken) is sent again up to twice.
  let last=-Infinity,cooldownUntil=-Infinity;
  const mono=()=>performance.now();
  // Gap between signed calls: BINGX_MIN_INTERVAL_MS, else 80 ms (0 with an injected test transport).
  const envGap=process.env.BINGX_MIN_INTERVAL_MS,gapMs=envGap!==undefined&&envGap!==''&&Number(envGap)>=0?Number(envGap):fetcher===globalThis.fetch?80:0;
  const sleep=ms=>ms>0?new Promise(r=>setTimeout(r,ms)):Promise.resolve();
  // A read (GET) waits out a 429 pause before it joins the queue, so it never holds the queue;
  // an order (POST/DELETE) joins the priority lane ahead of pending GET reads and waits at most 3 s of a 429 pause,
  // so copy/manual orders never sit behind background dashboard or history polls.
  const highQ=[],lowQ=[];
  let pumping=false;
  const pump=async()=>{
   if(pumping)return;
   pumping=true;
   try{
    while(highQ.length||lowQ.length){
     const peek=highQ.length?highQ[0]:lowQ[0];
     const wait=Math.max(Math.min(cooldownUntil-mono(),peek.maxPause),last+gapMs-mono());
     if(wait>0)await sleep(wait);
     const job=highQ.length?highQ.shift():lowQ.shift();
     if(!job)break;
     last=mono();
     job.resolve();
    }
   }finally{pumping=false}
  };
  const slot=(maxPause,priority=false)=>new Promise(resolve=>{
   (priority?highQ:lowQ).push({maxPause,resolve});
   void pump();
  });
  // opts.raw: an answer that is not wrapped in {code:0,data} (listenKey endpoints answer {listenKey} or an empty body).
  this.request=async(method,path,params={},retried=false,beforeSend,opts={})=>{
   if(method==='GET')while(cooldownUntil>mono())await sleep(cooldownUntil-mono());
   await slot(method==='GET'?0:3000,method!=='GET');
   checkOrderDispatch(beforeSend);
   const signed={...params,recvWindow,timestamp:now()};
   const url=`${host}${path}?${bingxQuery(signed,bingxSign(signed,secret))}`;
   let response;
   try{response=await fetcher(url,{method,redirect:'error',signal:AbortSignal.timeout(timeoutMs),headers:{'X-BX-APIKEY':apiKey,Accept:'application/json'}})}
   catch(error){throw new VenueHttpError('NETWORK_UNREACHABLE',clean(error?.message))}
   if(response.status===429){ // checked before the body: a 429 page is often not JSON
    const after=Number(response.headers?.get?.('retry-after'));cooldownUntil=mono()+(after>0&&after<120?after*1000:10000);
    if(method==='GET'&&!retried)return this.request(method,path,params,true,beforeSend,opts);
    // A 429 means the venue did not take the order, so an order (often a stop or an emergency
    // close) is sent again up to twice, each time after the pause (at most 10 s of it).
    const tries=Number(retried)||0;
    if(method!=='GET'&&tries<2){await sleep(Math.min(cooldownUntil-mono(),10000));return this.request(method,path,params,tries+1,beforeSend,opts)}
    let msg='';try{msg=(await readLimitedJSON(response,200_000))?.msg}catch{}
    throw new VenueHttpError('HTTP_429',clean(msg));
   }
   if(opts.raw)return rawAnswer(response);
   const body=await readLimitedJSON(response,2_000_000,{bigIds:true});
   if(!response.ok)throw new VenueHttpError('HTTP_'+response.status,clean(body?.msg));
   if(body?.code!==0)throw new VenueHttpError('VENUE_ERROR_'+String(body?.code??'UNKNOWN').slice(0,12),clean(body?.msg));
   return body.data;
  };
  this.mode=mode;this.venue='BINGX';
 }
 positionMode(){return this.request('GET','/openApi/swap/v1/positionSide/dual')}
 balance(){return this.request('GET','/openApi/swap/v3/user/balance')}
 positions(symbol){return this.request('GET','/openApi/swap/v2/user/positions',symbol?{symbol}:{})}
 /** Fund flow (read only): realized PnL, trading fees and funding rows, for the closed-trade result. */
 async income({symbol,startTime,endTime,limit=1000}={}){
  const rows=await this.request('GET','/openApi/swap/v2/user/income',defined({symbol,startTime,endTime,limit}));
  return rows===null?[]:rows; // An explicit null on a successful empty window; a missing data field stays invalid.
 }
 marginType(symbol){return this.request('GET','/openApi/swap/v2/trade/marginType',{symbol})}
 setMarginType(symbol,marginType){return this.request('POST','/openApi/swap/v2/trade/marginType',{symbol,marginType})}
 leverage(symbol){return this.request('GET','/openApi/swap/v2/trade/leverage',{symbol})}
 setLeverage(symbol,side,leverage){return this.request('POST','/openApi/swap/v2/trade/leverage',{symbol,side,leverage})}
 placeOrder(params,{beforeSend}={}){return this.request('POST','/openApi/swap/v2/trade/order',params,false,beforeSend)}
 testOrder(params){return this.request('POST','/openApi/swap/v2/trade/order/test',params)}
 openOrders(symbol){return this.request('GET','/openApi/swap/v2/trade/openOrders',symbol?{symbol}:{})}
 getOrder(symbol,{orderId,clientOrderId}){return this.request('GET','/openApi/swap/v2/trade/order',{symbol,...(orderId?{orderId}:{clientOrderId})})}
 // By orderId, or by clientOrderId when the orderId is not known (maker_order.mjs cancel after a lost answer).
 cancelOrder(symbol,orderId,{clientOrderId}={}){return this.request('DELETE','/openApi/swap/v2/trade/order',{symbol,...(orderId!=null||!clientOrderId?{orderId}:{clientOrderId})})}
 // Read only (copy: why a position vanished, review 2026-11-17): liquidation / ADL orders, and the order history.
 forceOrders({symbol,autoCloseType,startTime,endTime,limit=50}={}){return this.request('GET','/openApi/swap/v2/trade/forceOrders',defined({symbol,autoCloseType,startTime,endTime,limit}))}
 allOrders({symbol,startTime,endTime,limit=500}={}){return this.request('GET','/openApi/swap/v2/trade/allOrders',defined({symbol,startTime,endTime,limit}))}
 /** USDT fills across symbols, or for one exact order (read only). */
 fillOrders({startTs,endTs,orderId}){
  return this.request('GET','/openApi/swap/v2/trade/allFillOrders',defined({tradingUnit:'COIN',currency:'USDT',startTs,endTs,orderId}));
 }
 // User data stream key (official: POST / PUT / DELETE /openApi/user/auth/userDataStream, valid 60 min, extend every
 // 30 min). The key opens the account's private stream: bingx_user_stream.mjs keeps it in memory only, never logs it.
 async createListenKey(){
  const data=await this.request('POST','/openApi/user/auth/userDataStream',{},false,undefined,{raw:true});
  const key=data?.listenKey;
  if(typeof key!=='string'||!/^[A-Za-z0-9_-]{16,200}$/.test(key))throw new VenueHttpError('LISTEN_KEY_INVALID');
  return key;
 }
 extendListenKey(listenKey){return this.request('PUT','/openApi/user/auth/userDataStream',{listenKey},false,undefined,{raw:true})}
 deleteListenKey(listenKey){return this.request('DELETE','/openApi/user/auth/userDataStream',{listenKey},false,undefined,{raw:true})}
 async fillHistory({symbol,startTs,endTs}){
  const rows=[],pageSize=100;
  for(let pageIndex=1;pageIndex<=4;pageIndex++){
   const data=await this.request('GET','/openApi/swap/v2/trade/fillHistory',{symbol,startTs,endTs,pageIndex,pageSize,currency:'USDT'});
   if(data===null||data?.fill_orders===null||data?.fillOrders===null)return rows;
   const page=data?.fill_orders??data?.fillOrders??(Array.isArray(data)?data:null);
   if(!Array.isArray(page))throw Error('UNEXPECTED_FILL_HISTORY');
   rows.push(...page);
   if(page.length<pageSize)return rows;
  }
  throw Error('INCOMPLETE_FILL_HISTORY');
 }
}
/** A body that may be {listenKey}, {code,msg,data} or empty (HTTP 200 with nothing: success). */
async function rawAnswer(response){
 const chunks=[];let size=0;
 for await(const chunk of response.body??[]){size+=chunk.byteLength;if(size>200_000)throw new VenueHttpError('RESPONSE_TOO_LARGE');chunks.push(Buffer.from(chunk))}
 const text=Buffer.concat(chunks).toString('utf8').trim();
 let body=null;
 if(text){try{body=JSON.parse(text)}catch{if(response.ok)throw new VenueHttpError('RESPONSE_NOT_JSON')}}
 if(!response.ok)throw new VenueHttpError('HTTP_'+response.status,clean(body?.msg));
 if(body&&typeof body==='object'&&body.code!==undefined&&body.code!==null&&Number(body.code)!==0)
  throw new VenueHttpError('VENUE_ERROR_'+String(body.code).slice(0,12),clean(body.msg));
 return body&&typeof body==='object'&&body.data&&typeof body.data==='object'?body.data:body;
}
const defined=o=>Object.fromEntries(Object.entries(o).filter(([,v])=>v!==undefined&&v!==null&&v!==''));

// ---- Gate.io -------------------------------------------------------------------
/** Official SDK (gen_sign): METHOD\nPATH\nQUERY\nhex(SHA512(body))\nTIMESTAMP,
 * HMAC-SHA512 with the secret, hex. Headers KEY, Timestamp, SIGN. */
export function gateSignatureString({method,path,query='',body='',timestamp}){
 return `${method}\n${path}\n${query}\n${createHash('sha512').update(body).digest('hex')}\n${timestamp}`;
}
export function gateSign(parts,secret){return createHmac('sha512',secret).update(gateSignatureString(parts)).digest('hex')}

export class GateTradeClient{
 constructor({apiKey,secret,mode='TESTNET',fetcher=globalThis.fetch,now=Date.now,timeoutMs=10000}={}){
  if(!['LIVE','TESTNET'].includes(mode))throw Error('LIVE_MODE_INVALID');
  if(!apiKey||!secret)throw Error('LIVE_CREDENTIALS_MISSING');
  const host=LIVE_HOSTS.GATEIO[mode];
  this.request=async(method,path,{query={},body,beforeSend,headers={}}={})=>{
   checkOrderDispatch(beforeSend);
   const fullPath='/api/v4'+path,search=new URLSearchParams(query).toString(),payload=body===undefined?'':JSON.stringify(body);
   const timestamp=String(Math.floor(now()/1000));
   const SIGN=gateSign({method,path:fullPath,query:decodeURIComponent(search.replace(/\+/g,' ')),body:payload,timestamp},secret);
   let response;
   try{response=await fetcher(host+fullPath+(search?'?'+search:''),{method,redirect:'error',signal:AbortSignal.timeout(timeoutMs),
    headers:{...headers,KEY:apiKey,Timestamp:timestamp,SIGN,Accept:'application/json',...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:payload}:{})})}
   catch(error){throw new VenueHttpError('NETWORK_UNREACHABLE',clean(error?.message))}
   // 205 is Gate.io's refusal for price orders; reading one that does not exist gets it (AUTO_ORDER_NOT_FOUND in the API documents).
   // fetch drops the body of a 205, so it counted as an answer that could not be read (2026-12-23).
   if(response.status===205&&path.startsWith('/futures/usdt/price_orders/'))
    throw Object.assign(method==='GET'?new VenueHttpError('HTTP_404','AUTO_ORDER_NOT_FOUND'):new VenueHttpError('HTTP_400','PRICE_ORDER_REFUSED'),{request:`${method} ${path}`});
   const data=response.status===204?null:await readLimitedJSON(response,2_000_000,{bigIds:'gate'});
   // The request (method and path, no query or body) goes with the error, so a refused call says which one it was.
   if(!response.ok)throw Object.assign(new VenueHttpError('HTTP_'+response.status,clean(data?.label??data?.message)),{request:`${method} ${path}`});
   return data;
  };
  this.mode=mode;this.venue='GATEIO';
 }
 account(){return this.request('GET','/futures/usdt/accounts')}
 positions(){return this.request('GET','/futures/usdt/positions')}
 position(contract){return this.request('GET','/futures/usdt/positions/'+encodeURIComponent(contract))}
 /** Cross margin: leverage=0 with cross_leverage_limit = the cross leverage. */
 setCrossLeverage(contract,leverage){return this.request('POST','/futures/usdt/positions/'+encodeURIComponent(contract)+'/leverage',{query:{leverage:'0',cross_leverage_limit:String(leverage)}})}
 /** Hedge (dual) mode: the two sides of one contract, and their cross leverage (one value for both sides). */
 dualPositions(contract){return this.request('GET','/futures/usdt/dual_comp/positions/'+encodeURIComponent(contract))}
 setDualCrossLeverage(contract,leverage){return this.request('POST','/futures/usdt/dual_comp/positions/'+encodeURIComponent(contract)+'/leverage',{query:{leverage:'0',cross_leverage_limit:String(leverage)}})}
 /** expireAt (ms): Gate.io turns the order away when it gets there later than that (header x-gate-exptime). */
 placeOrder(order,{beforeSend,expireAt}={}){return this.request('POST','/futures/usdt/orders',{body:order,beforeSend,...(expireAt?{headers:{'x-gate-exptime':String(Math.floor(expireAt))}}:{})})}
 getOrder(id){return this.request('GET','/futures/usdt/orders/'+encodeURIComponent(id))}
 cancelOrder(id){return this.request('DELETE','/futures/usdt/orders/'+encodeURIComponent(id))}
 /** Up to 20 orders by id in one request (official SDK cancel_batch_future_orders): [{id, succeeded, message}]. */
 cancelOrders(ids){return this.request('POST','/futures/usdt/batch_cancel_orders',{body:ids.map(String)})}
 /** Every resting order: Gate.io returns 100 a page at most, so a full page is followed by the next one. */
 async openOrders(contract){
  const query={...(contract?{contract}:{}),status:'open'},out=[],seen=new Set();
  for(let page=0;page<20;page++){
   const rows=await this.request('GET','/futures/usdt/orders',{query:page?{...query,limit:'100',offset:String(page*100)}:query});
   if(!Array.isArray(rows))return page?Promise.reject(new VenueHttpError('GATE_OPEN_ORDERS_UNREADABLE')):rows;
   for(const o of rows){const key=o?.id==null?null:String(o.id_string??o.id);if(key===null||!seen.has(key)){out.push(o);if(key!==null)seen.add(key)}}
   if(rows.length<100)return out;
  }
  throw new VenueHttpError('GATE_OPEN_ORDERS_PAGES');
 }
 myTrades(query={}){return this.request('GET','/futures/usdt/my_trades',{query})}
 placeTrigger(order){return this.request('POST','/futures/usdt/price_orders',{body:order})}
 getTrigger(id){return this.request('GET','/futures/usdt/price_orders/'+encodeURIComponent(id))}
 cancelTrigger(id){return this.request('DELETE','/futures/usdt/price_orders/'+encodeURIComponent(id))}
 /** Every open price order, 100 a page as well. */
 async openTriggers(contract){
  const query={...(contract?{contract}:{}),status:'open'},out=[],seen=new Set();
  for(let page=0;page<20;page++){
   const rows=await this.request('GET','/futures/usdt/price_orders',{query:page?{...query,limit:'100',offset:String(page*100)}:query});
   if(!Array.isArray(rows))return page?Promise.reject(new VenueHttpError('GATE_OPEN_TRIGGERS_UNREADABLE')):rows;
   for(const o of rows){const key=o?.id==null?null:String(o.id_string??o.id);if(key===null||!seen.has(key)){out.push(o);if(key!==null)seen.add(key)}}
   if(rows.length<100)return out;
  }
  throw new VenueHttpError('GATE_OPEN_TRIGGERS_PAGES');
 }
 /** Price orders of one coin that are over: gone off, cancelled, failed or expired. In which order they come is not documented, so they
  * are read to the end (a thousand at most). */
 async finishedTriggers(contract){
  const out=[];
  for(let page=0;page<10;page++){
   const rows=await this.request('GET','/futures/usdt/price_orders',{query:{contract,status:'finished',limit:'100',...(page?{offset:String(page*100)}:{})}});
   if(!Array.isArray(rows))return page?Promise.reject(new VenueHttpError('GATE_FINISHED_TRIGGERS_UNREADABLE')):rows;
   out.push(...rows);if(rows.length<100)break;
  }
  return out;
 }
 accountBook(query={}){return this.request('GET','/futures/usdt/account_book',{query})}
}

// BingX read-only execution receipts. Missing quantity or costs never become zero.
const number=v=>v==null||String(v).trim()===''||!Number.isFinite(Number(v))?null:Number(v);
const id=v=>v==null||String(v).trim()===''?null:String(v);
const fillTime=row=>{
 for(const value of [row?.time,row?.tradeTime,row?.filledTm,row?.filledTime]){
  const numeric=number(value);
  if(numeric>0)return numeric>=1e9&&numeric<1e11?numeric*1000:numeric;
  if(typeof value==='string'&&/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)){const at=Date.parse(value);if(at>0)return at}
 }
 return null;
};
const fillQty=row=>number(row?.qty??row?.filledQty??row?.volume);
const fillPnl=row=>number(row?.realizedPnl??row?.realizedPnL??row?.profit);
const fillFee=row=>number(row?.fee??row?.commission);
const qtyEqual=(a,b)=>Math.abs(a-b)<=Math.max(1e-12,Math.max(a,b)*1e-8);

function fillRows(response){
 if(response===null||response?.fill_orders===null||response?.fillOrders===null)return [];
 const rows=Array.isArray(response)?response:response?.fill_orders??response?.fillOrders;
 if(!Array.isArray(rows))throw Error('UNEXPECTED_FILL_HISTORY');
 return rows;
}

export function executionFills(response){
 const rows=fillRows(response),seenRaw=new Map();
 const fills=new Map();
 for(const x of rows){
  const orderId=id(x?.orderId??x?.orderID);
  const symbol=x?.symbol,side=String(x?.side??'').toUpperCase(),positionSide=String(x?.positionSide??'').toUpperCase();
  const qty=fillQty(x),price=number(x?.price??x?.tradePrice),at=fillTime(x),fee=fillFee(x);
  if(!orderId||typeof symbol!=='string'||!symbol||!['BUY','SELL'].includes(side)||!(qty>0)||!(price>0)||!(at>0))throw Error('UNEXPECTED_FILL_ROW');
  let tradeId=id(x?.tradeId??x?.fillId);
  if(!tradeId){const fingerprint=[orderId,at,qty,price,fee].join(':');const ordinal=(seenRaw.get(fingerprint)??0)+1;seenRaw.set(fingerprint,ordinal);tradeId=`fill:${fingerprint}:${ordinal}`}
  fills.set(`${symbol}|${tradeId}`,{tradeId,orderId,symbol,side,positionSide,qty,price,at,
   pnl:fillPnl(x),fee,wholeOrderQty:x.wholeOrderQty??null});
 }
 return [...fills.values()].sort((a,b)=>a.at-b.at||a.tradeId.length-b.tradeId.length||a.tradeId.localeCompare(b.tradeId));
}

/** Some fill responses omit direction, fill IDs or P&L. Order-level P&L is usable only for the entire order. */
export async function confirmedBingxFills(client,response,{symbol=null,orders=null}={}){
 const groups=new Map();
 for(const row of fillRows(response)){
  const orderId=id(row?.orderId??row?.orderID);
  if(orders&&!orders.has(orderId))continue;
  if(!orderId)throw Error('UNEXPECTED_FILL_ROW');
  const group=groups.get(orderId)??[];group.push({...row,orderId,symbol:row.symbol??symbol});groups.set(orderId,group);
 }
 const complete=[];
 for(const [orderId,rows] of groups){
  const known=orders?.get(orderId),venueSymbol=rows[0].symbol;
  if(!venueSymbol||rows.some(r=>r.symbol!==venueSymbol))throw Error('UNEXPECTED_FILL_ROW');
  const missingSide=rows.some(r=>!r.side),missingPnl=rows.some(r=>fillPnl(r)===null),missingFee=rows.some(r=>fillFee(r)===null);
  let order=known?.order??null;
  if(!order&&(missingSide&&!known?.side||missingPnl||missingFee)&&typeof client?.getOrder==='function')try{
   const data=await client.getOrder(venueSymbol,{orderId});order=data?.order??data;
  }catch{}
  if(String(order?.orderId??order?.orderID)!==orderId||order?.symbol!==venueSymbol)order=null;
  const side=String(order?.side??known?.side??'').toUpperCase();
  if(side&&rows.some(r=>r.side&&String(r.side).toUpperCase()!==side))throw Error('FILL_ORDER_SIDE_MISMATCH');
  for(const row of rows){row.side=row.side||side;row.positionSide=row.positionSide||order?.positionSide}
  const executed=number(order?.executedQty),qty=rows.reduce((sum,r)=>sum+(fillQty(r)??0),0);
  if(executed>0&&qtyEqual(executed,qty)&&['FILLED','CANCELED','CANCELLED','EXPIRED'].includes(String(order?.status).toUpperCase())){
   const pnl=fillPnl(order),fee=fillFee(order),usePnl=missingPnl&&pnl!==null,useFee=missingFee&&fee!==null;
   if(usePnl||useFee){
    const last=rows.reduce((a,b)=>fillTime(a)>fillTime(b)?a:b);
    for(const row of rows){if(usePnl)row.realizedPnl=row===last?pnl:0;if(useFee)row.fee=row===last?fee:0;row.wholeOrderQty=executed}
   }
  }
  complete.push(...rows);
 }
 return executionFills(complete);
}

export function completeBingxOrders(fills){
 const whole=new Map();
 for(const f of fills)if(f.wholeOrderQty!=null)whole.set(f.orderId,f.wholeOrderQty);
 for(const [id,qty] of whole){
  const first=fills.findIndex(f=>f.orderId===id),last=fills.findLastIndex(f=>f.orderId===id),span=fills.slice(first,last+1);
  if(span.some(f=>f.orderId!==id)||!qtyEqual(span.reduce((sum,f)=>sum+f.qty,0),qty))return false;
 }
 return true;
}

export function summarizeBalancedFills(fills,direction){
 if(!completeBingxOrders(fills))return null;
 const side=direction==='SHORT'?'SELL':'BUY';
 let openQty=0,closeQty=0,entryValue=0,pnlUSD=0,feeUSD=0;
 for(const fill of fills){
  if(fill.fee===null||fill.side!==side&&fill.pnl===null)return null;
  if(fill.side===side){openQty+=fill.qty;entryValue+=fill.qty*fill.price}
  else{closeQty+=fill.qty}
  if(closeQty>openQty+Math.max(1e-9,openQty*1e-8))return null;
  pnlUSD+=fill.pnl??0;feeUSD+=fill.fee;
 }
 if(!(openQty>0&&closeQty>0)||Math.abs(openQty-closeQty)>Math.max(1e-9,openQty*1e-8))return null;
 const round=x=>+x.toFixed(8);
 return {qty:openQty,avg:entryValue/openQty,pnlUSD:round(pnlUSD),feeUSD:round(feeUSD),netUSD:round(pnlUSD+feeUSD)};
}
