// 점수 단타 · 시세 (gate_score.mjs). What the score needs, from public addresses only: Gate.io's tickers, contracts, candles and funding, and of Binance the
// candles with the takers' side, open interest, the long/short ratios and the premium. No key, no account, no order client.
//
// The model was taught with Binance's figures left out for coins that are not listed there. So "not listed" and "could not be read" are not the same:
// a coin whose Binance candles cannot be read is let go, it is never scored as if it were not listed.
import {scoreBtc,scoreMarket,SCORE_BAR,SCORE_DAY,SCORE_HOUR,SCORE_RULES} from './gate_score.mjs';
import {NET_EXCLUDED} from './gate_net.mjs';

const fin=Number.isFinite;
/** Several calls at a time, every one tried. */
export async function eachOf(list,parallel,fn){let i=0;await Promise.all(Array.from({length:Math.min(parallel,list.length)},async()=>{while(i<list.length)await fn(list[i++])}))}
/** Gate.io coin -> its names on Binance: BTC -> BTCUSDT, PEPE -> 1000PEPEUSDT. info: /fapi/v1/exchangeInfo. */
export function binanceNames(info){
 if(!Array.isArray(info?.symbols)||!info.symbols.length)throw Error('BINANCE_INFO_SCHEMA');
 const out=new Map();
 for(const s of info.symbols){
  if(s?.status!=='TRADING'||s.contractType!=='PERPETUAL'||!/^[A-Z0-9]+USDT$/.test(s.symbol??''))continue;
  const base=s.symbol.slice(0,-4);for(const b of new Set([base,base.replace(/^1000000|^1000|^1M/,'')]))if(b)(out.get(b+'USDT')??out.set(b+'USDT',[]).get(b+'USDT')).push(s.symbol);
 }
 for(const l of out.values())l.sort();return out;
}
/** Is it the same coin on both venues? Four candles in five within 2 % of each other, but for a power of ten. */
export function sameCoin(rows,klines){
 const gate=new Map(rows.map(r=>[r[0],r[4]])),x=(klines??[]).map(k=>gate.get(Number(k[0]))/Number(k[4])).filter(fin);if(x.length<30)return false;
 const mid=[...x].sort((a,b)=>a-b)[x.length>>1],off=x.map(v=>Math.abs(v/mid-1)).sort((a,b)=>a-b);return off[Math.floor(.8*(off.length-1))]<=.02;
}

export class GateScoreFeed{
 /** gate: a GateMarketData of its own. cached(symbol, count): closed 5m candles the server already has, or null. binance(path): one budgeted public GET. */
 constructor({gate,binance,cached=()=>null,now=Date.now}){
  if(typeof gate?.klines!=='function'||typeof binance!=='function')throw Error('SCORE_FEED_REQUIRED');
  Object.assign(this,{gate,binance,cached,now});this.names=null;this.namesAt=0;this.market=null;this.btc=null;this.coins=[];
 }
 /** The largest coins by 24h turnover, rank from 0. */
 async universe(){
  const contracts=await this.gate.loadContracts(),list=[];
  for(const t of await this.gate.tickers()){
   const c=contracts.get(String(t.contract).replace('_',''));if(!c||c.tradfi||c.tradable===false||NET_EXCLUDED.has(c.symbol))continue;
   const v=Number(t.volume_24h_quote);if(v>0)list.push({symbol:c.symbol,turnover:v});
  }
  if(list.length<50)throw Error('SCORE_UNIVERSE_SHORT');
  return this.coins=list.sort((a,b)=>b.turnover-a.turnover).slice(0,SCORE_RULES.universe).map((x,rank)=>({...x,rank}));
 }
 contract(symbol){return this.gate.contracts?.get(symbol)??null}
 launched(symbol){const r=this.gate.rawContracts?.get(symbol),t=Number(r?.launch_time||r?.create_time);return t>0?t*1000:null}
 /** The 60 closed candles before `at` (and more when they were read afresh). {rows, cached}. */
 async recent(symbol,at){
  let hit=null;try{hit=this.cached(symbol,60)}catch{}
  if(hit?.length>=60&&Number(hit.at(-1)[0])===at-SCORE_BAR)return {rows:hit.map(r=>r.slice(0,8).map(Number)),cached:true};
  return {rows:await this.gate.klines(symbol,'5m',62,{priority:false}),cached:false};
 }
 /** `n` closed 5m candles before `at`: Gate.io gives 2,000 in one read. */
 async history(symbol,at,n=SCORE_RULES.history){
  const first=await this.gate.klines(symbol,'5m',2000,{priority:false}),have=new Map(first.map(r=>[r[0],r])),from=at-n*SCORE_BAR;
  // A coin younger than the first read has nothing before it.
  if(first.length&&first[0][0]>from&&first.length>=1990)for(const r of await this.gate.klines(symbol,'5m',Math.ceil((first[0][0]-from)/SCORE_BAR)+2,{priority:false,to:first[0][0]-1}))if(!have.has(r[0]))have.set(r[0],r);
  const rows=[...have.values()].filter(r=>r[0]<at&&r[0]>=from).sort((a,b)=>a[0]-b[0]);
  // The candle that has just closed: without it every figure would be of five minutes ago.
  if(rows.at(-1)?.[0]!==at-SCORE_BAR)throw Error('CANDLES_NOT_READY');
  return rows;
 }
 async btcAt(at){if(this.btc?.at!==at)this.btc={at,value:scoreBtc(await this.history('BTCUSDT',at,2020),at)};return this.btc.value}
 /** The mean move of the largest coins at the last full hour; read once an hour. */
 marketAt(at){
  const hour=Math.floor(at/SCORE_HOUR)*SCORE_HOUR;if(this.market?.hour===hour)return this.market.value;
  const coins=this.coins,value=(async()=>{
   const list=[];await eachOf(coins,6,async({symbol})=>{try{list.push({rows:await this.gate.klines(symbol,'1h',28,{priority:false}),launched:this.launched(symbol)})}catch{}});
   if(list.length<coins.length*.9)throw Error('SCORE_MARKET_INCOMPLETE');
   const m=scoreMarket(list,hour);if(!Object.values(m).every(fin))throw Error('SCORE_MARKET_INCOMPLETE');return m;
  })();
  // A failed read is tried again by whoever asks next.
  this.market={hour,value};value.catch(()=>{if(this.market?.value===value)this.market=null});return value;
 }
 async #names(){
  if(!this.names||this.now()-this.namesAt>SCORE_DAY){
   try{this.names=binanceNames(await this.binance('/fapi/v1/exchangeInfo'));this.namesAt=this.now()}
   // An old list is better than none, for an hour more; without any nothing can be said about a coin.
   catch(e){if(!this.names)throw e;this.namesAt=this.now()-SCORE_DAY+SCORE_HOUR}
  }
  return this.names;
 }
 /** Binance's part for one coin, null when it is not listed there; missing: how many of the lesser figures could not be read. */
 async #flow(symbol,rows,at){
  const names=(await this.#names()).get(symbol)??[],read=path=>this.binance(path);
  for(const name of names){
   const q='symbol='+encodeURIComponent(name),klines=(await read(`/fapi/v1/klines?${q}&interval=5m&limit=499`)).filter(k=>Number(k[0])<at);
   if(!sameCoin(rows,klines))continue;
   if(Number(klines.at(-1)?.[0])<at-SCORE_BAR)throw Error('BINANCE_NOT_READY');
   let missing=0;const soft=async(path,map)=>{try{const x=await read(path);if(!Array.isArray(x))throw Error('SCHEMA');return x.map(map)}catch{missing++;return []}};
   const ratio=path=>soft(`/futures/data/${path}?${q}&period=5m&limit=310`,x=>({t:Number(x.timestamp),v:Number(x.longShortRatio)}));
   const [oi,topAccounts,topPositions,accounts,premium]=await Promise.all([
    soft(`/futures/data/openInterestHist?${q}&period=5m&limit=310`,x=>({t:Number(x.timestamp),oi:Number(x.sumOpenInterest),usd:Number(x.sumOpenInterestValue)})),
    ratio('topLongShortAccountRatio'),ratio('topLongShortPositionRatio'),ratio('globalLongShortAccountRatio'),
    soft(`/fapi/v1/premiumIndexKlines?${q}&interval=5m&limit=290`,x=>x)]);
   return {name,klines,oi,topAccounts,topPositions,accounts,premium,missing};
  }
  return null;
 }
 /** Everything scoreFeatures() asks for, for one coin at `at`. Throws when a part that must be there is not. */
 async inputs({symbol,rank},at){
  const launched=this.launched(symbol);if(!launched)throw Error('LAUNCH_UNKNOWN');
  const [rows,btc,market,funding]=await Promise.all([this.history(symbol,at),this.btcAt(at),this.marketAt(at),this.gate.fundingHistory(symbol,{limit:60})]);
  return {rows,at,btc,market,funding,launched,rank,binance:await this.#flow(symbol,rows,at)};
 }
 minutes(symbol,from){return this.gate.klines(symbol,'1m',Math.min(2000,Math.ceil((this.now()-from)/60_000)+3),{priority:false})}
 funding(symbol){return this.gate.fundingHistory(symbol,{limit:100})}
 book(symbol){return this.gate.depthBook(symbol)}
}
