// 점수 단타 · 시세 (gate_score.mjs). What the score needs, from public addresses only: Gate.io's tickers, contracts, candles and funding, and of Binance the
// candles with the takers' side, open interest, the long/short ratios and the premium. No key, no account, no order client.
//
// The model was taught with Binance's figures left out for coins that are not listed there. So "not listed" and "could not be read" are not the same:
// a coin of which any of Binance's figures cannot be read is let go, it is never scored as if there were none.
import {scoreBtc,scoreMarket,SCORE_BAR,SCORE_DAY,SCORE_HOUR,SCORE_MIN,SCORE_RULES} from './gate_score.mjs';
import {NET_EXCLUDED} from './gate_net.mjs';
import {binanceReadWeight} from './public_read_budget.mjs';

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
/** Everything is read by then, counted from the close of the candle: the entries follow half a minute later. */
export const SCORE_READ_MS=4.5*SCORE_MIN;
/**
 * Binance reads that stand back for everything else on the server. get(path): one budgeted public GET; budget: the shared PublicReadBudget. A read goes out only
 * while less than `share` of the shared minute is used (the real scalp's whale zones stop at 60 %), and at most `stats` reads of /futures/data go out in five
 * minutes (the venue allows 1,000 an address). Otherwise it waits, but not past `until`: then it throws BINANCE_BUSY. sent: the times of those reads; readers that
 * are given the same list count each other's. counted: a budget of their own for the reads of /futures/data (countedReads), which then wait for their number alone;
 * get() is told which budget a read is under. The function returned keeps `waited`: how often a read had to wait a second, and the most it saw used then.
 */
export function patientBinance({get,budget,share=.4,stats=600,sent=[],counted=null,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms))}){
 const read=async (path,until=0)=>{
  const isStats=path.startsWith('/futures/data/'),own=isStats&&counted,from=own||budget,part=own?1:share;
  for(;;){
   const t=now(),b=from.snapshot();while(sent.length&&!(sent[0]>t-5*SCORE_MIN))sent.shift();
   if(!(t<b.cooldownUntil)&&b.usedWeight+binanceReadWeight(path)<=part*b.maxWeightPerMinute&&!(isStats&&sent.length>=stats)){if(isStats)sent.push(t);return get(path,from)}
   if(t>=until)throw Error('BINANCE_BUSY');
   read.waited.times++;if(!own)read.waited.used=Math.max(read.waited.used,b.usedWeight);
   await sleep(1000);
  }
 };
 read.waited={times:0,used:0};
 return read;
}
/** 5m rows of open interest and ratios asked for. The figures reach 24 hours back and bridge two more, 316 rows with the newest; 500 is the most in one read. */
const POSITIONS=500;
/** Coins whose hour is read, the largest by the ticker's turnover: more than are kept, as the ticker counts the unfinished hour as well. */
const CANDIDATES=SCORE_RULES.universe+60;

export class GateScoreFeed{
 /** gate: a GateMarketData of its own. cached(symbol, count): closed 5m candles the server already has, or null. binance(path, until): one public GET that may wait till then. */
 constructor({gate,binance,cached=()=>null,now=Date.now}){
  if(typeof gate?.klines!=='function'||typeof binance!=='function')throw Error('SCORE_FEED_REQUIRED');
  Object.assign(this,{gate,binance,cached,now});this.names=null;this.namesAt=0;this.hour=null;this.btc=null;this.positions=new Map();
 }
 /**
 * The 200 largest coins of the full hour at or before `at` and their mean move, read once an hour. As in the study the turnover is that of the 24 closed hours:
 * the ticker's holds the spike itself, which would lift the very coin that is looked at. A failed read is not tried again before the next candle.
 */
 #hour(at){
  const hour=Math.floor(at/SCORE_HOUR)*SCORE_HOUR,h=this.hour;if(h?.hour===hour&&(!h.failed||h.at===at))return h.value;
  const x={hour,at,failed:false};x.value=(async()=>{
   const contracts=await this.gate.loadContracts(),list=[],got=[];
   for(const t of await this.gate.tickers()){
    const c=contracts.get(String(t.contract).replace('_',''));if(!c||c.tradfi||c.tradable===false||NET_EXCLUDED.has(c.symbol))continue;
    const v=Number(t.volume_24h_quote);if(v>0)list.push({symbol:c.symbol,v});
   }
   if(list.length<50)throw Error('SCORE_UNIVERSE_SHORT');
   const ask=list.sort((a,b)=>b.v-a.v).slice(0,CANDIDATES);
   const read=async({symbol})=>{try{
    const rows=(await this.gate.klines(symbol,'1h',28,{priority:false})).filter(r=>r[0]<hour);
    got.push({symbol,rows,launched:this.launched(symbol),turnover:rows.reduce((a,r)=>a+(r[0]>=hour-SCORE_DAY?r[7]:0),0)});
   }catch{}};
   await eachOf(ask,6,read);
   // Once more for those that failed: a coin that is left out moves the rank of all below it.
   const have=new Set(got.map(x=>x.symbol));await eachOf(ask.filter(x=>!have.has(x.symbol)),6,read);
   if(got.length<ask.length*.95)throw Error('SCORE_HOUR_INCOMPLETE');
   const top=got.sort((a,b)=>b.turnover-a.turnover||(a.symbol<b.symbol?-1:1)).slice(0,SCORE_RULES.universe),market=scoreMarket(top,hour);
   if(!Object.values(market).every(fin))throw Error('SCORE_HOUR_INCOMPLETE');
   return {market,coins:top.map(({symbol,turnover},rank)=>({symbol,turnover,rank}))};
  })();
  x.value.catch(()=>{x.failed=true});this.hour=x;return x.value;
 }
 /** [{symbol, turnover, rank}], rank from 0. */
 async universe(at){return (await this.#hour(at)).coins}
 async marketAt(at){return (await this.#hour(at)).market}
 /** Before the entries: right after a restart no contract is known yet. */
 async ready(){if(!this.gate.contracts?.size)await this.gate.loadContracts()}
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
 /** One read a candle, whoever asks, tried twice; a failed one stands until the next candle. */
 btcAt(at){if(this.btc?.at!==at){const read=()=>this.history('BTCUSDT',at,2020),value=read().catch(read).then(rows=>scoreBtc(rows,at));value.catch(()=>{});this.btc={at,value}}return this.btc.value}
 async #names(at){
  if(!this.names||this.now()-this.namesAt>SCORE_DAY){
   try{this.names=binanceNames(await this.binance('/fapi/v1/exchangeInfo',at+SCORE_READ_MS));this.namesAt=this.now()}
   // An old list is better than none, for an hour more; without any nothing can be said about a coin.
   catch(e){if(!this.names)throw e;this.namesAt=this.now()-SCORE_DAY+SCORE_HOUR}
  }
  return this.names;
 }
 /** Open interest and the long/short ratios of a coin. Only full quarters of an hour count, so one read does for the three candles that share a quarter. late:
  * the newest quarter was not out yet, and the one before is used. */
 async #positions(name,at,list){
  const slot=Math.floor((at-SCORE_BAR)/(3*SCORE_BAR))*3*SCORE_BAR,hit=this.positions.get(name);if(hit?.slot===slot)return hit.value;
  const q='symbol='+encodeURIComponent(name),ratio=path=>list(`/futures/data/${path}?${q}&period=5m&limit=${POSITIONS}`,x=>({t:Number(x.timestamp),v:Number(x.longShortRatio)}));
  const [oi,topAccounts,topPositions,accounts]=await Promise.all([list(`/futures/data/openInterestHist?${q}&period=5m&limit=${POSITIONS}`,x=>({t:Number(x.timestamp),oi:Number(x.sumOpenInterest),usd:Number(x.sumOpenInterestValue)})),
   ratio('topLongShortAccountRatio'),ratio('topLongShortPositionRatio'),ratio('globalLongShortAccountRatio')]);
  // What was used of the newest quarter, to be held against the archive the model was taught with (research/score_live_check.mjs).
  const of=l=>l.find(x=>x.t===slot),seen=[name,slot,this.now(),of(oi)?.oi??null,of(oi)?.usd??null,of(topAccounts)?.v??null,of(topPositions)?.v??null,of(accounts)?.v??null];
  const value={seen,oi,topAccounts,topPositions,accounts,late:[oi,topAccounts,topPositions,accounts].some(l=>l.length&&!l.some(x=>x.t===slot))};
  if(!value.late){for(const [k,v] of this.positions)if(v.slot!==slot)this.positions.delete(k);this.positions.set(name,{slot,value})}
  return value;
 }
 /** Binance's part for one coin, null when it is not listed there. An empty answer is a figure that is not there; an error is not, it goes up. */
 async #flow(symbol,rows,at){
  const names=(await this.#names(at)).get(symbol)??[],read=path=>this.binance(path,at+SCORE_READ_MS);
  for(const name of names){
   const q='symbol='+encodeURIComponent(name),klines=(await read(`/fapi/v1/klines?${q}&interval=5m&limit=499`)).filter(k=>Number(k[0])<at);
   if(!sameCoin(rows,klines))continue;
   if(Number(klines.at(-1)?.[0])<at-SCORE_BAR)throw Error('BINANCE_NOT_READY');
   const list=async(path,map)=>{const x=await read(path);if(!Array.isArray(x))throw Error('BINANCE_SCHEMA');return x.map(map)};
   const [positions,premium]=await Promise.all([this.#positions(name,at,list),list(`/fapi/v1/premiumIndexKlines?${q}&interval=5m&limit=290`,x=>x)]);
   return {name,klines,...positions,premium};
  }
  return null;
 }
 /** Everything scoreFeatures() asks for, for one coin at `at`. Throws when a part that must be there is not. */
 async inputs({symbol,rank},at){
  const launched=this.launched(symbol);if(!launched)throw Error('LAUNCH_UNKNOWN');
  const [rows,btc,market,funding]=await Promise.all([this.history(symbol,at),this.btcAt(at),this.marketAt(at),this.gate.fundingHistory(symbol,{limit:60})]);
  return {rows,at,btc,market,funding,launched,rank,binance:await this.#flow(symbol,rows,at)};
 }
 /** The traded minutes from `from` to `to`: of that stretch and not the newest ones, so that a trade is still worked out after days without the server. */
 async minutes(symbol,from,to){
  // Gate.io refuses a stretch that begins more than 10,000 minutes ago; what is older is not known any more.
  from=Math.max(from,this.now()-9900*SCORE_MIN);if(from>=to)return [];
  return this.gate.klines(symbol,'1m',Math.min(2000,Math.ceil((to-from)/SCORE_MIN)+3),{priority:false,to});
 }
 funding(symbol){return this.gate.fundingHistory(symbol,{limit:100})}
 book(symbol){return this.gate.depthBook(symbol)}
}
