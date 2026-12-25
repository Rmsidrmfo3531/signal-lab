// 상장 뒤 숏 · 새 시장 찾기와 가상 장부. Public data only (the exchanges' market lists and candles, Gate.io's candles and funding): no key, no
// account, no order client. Every hour it asks five exchanges which markets they have; one that was not there before is an event. A day later
// the ledger enters it by the rules of gate_listing.mjs, from candles alone, so a restart or a late look changes nothing in the result.
//
// It begins with the events since the study ended (2026-12-01), taken from the study's own files (listing_study.mjs): nothing of that time was
// seen when the rule was made. Off: GATE_LISTING=off.
import fs from 'node:fs';
import path from 'node:path';
import {atomicWriteStore,readStore} from './persistence.mjs';
import {NET_EXCLUDED,netSegmentStart} from './gate_net.mjs';
import {listingGetters,krwListing,binanceListing,coinbaseListing} from './listing_study.mjs';
import {LISTING_BAR,LISTING_HOUR,LISTING_DAY,LISTING_RULES,LISTING_REVIEW,LISTING_VENUE_KO,listingBarOf,listingEntryAt,listingAliases,listingFirstPrice,listingSamePrice,listingNote,listingTrade,listingStats} from './gate_listing.mjs';

export const LISTING_PAPER_FILE='gate-listing-paper.json';
/** About ₩9M, as the other ledgers of the Gate page. */
export const LISTING_PAPER_CAPITAL_USD=6751.34;
/** Trades are counted from the first 4H open after the last month of the study. */
export const LISTING_PAPER_FROM=Date.UTC(2026,11,1);
const POLL=LISTING_HOUR,LOOK=30*60_000,PENDING_DAYS=10,MAX_EVENTS=2000,VENUES=Object.keys(LISTING_VENUE_KO);
/** What each of the two ledgers holds of an event: the careful one (counted; what a real account would have) and the plain one of the study (every coin). */
const careful=e=>e.careful??null,plain=e=>e.only==='careful'?null:e.trade??null;
const QUOTES=['USDT','FDUSD','USDC','BUSD','BTC'],code=e=>String(e?.code||e?.message||'FAILED').slice(0,60);
const spotOf=s=>{const quote=QUOTES.find(q=>s.endsWith(q)&&s.length>q.length);return quote?{base:s.slice(0,-quote.length),quote}:null};
/** The markets of a venue now: Map key -> {market, base, quote}. Binance spot: one a coin, the dollar one where there is one, as in the study. */
const LISTS={
 async upbit(g){return new Map((await g.upbit('market/all')).filter(x=>/^(KRW|BTC|USDT)-[A-Z0-9]+$/.test(x?.market)).map(x=>[x.market,{market:x.market,quote:x.market.split('-')[0],base:x.market.split('-')[1]}]))},
 async bithumb(g){return new Map((await g.bithumb('market/all')).filter(x=>/^KRW-[A-Z0-9]+$/.test(x?.market)).map(x=>[x.market,{market:x.market,quote:'KRW',base:x.market.slice(4)}]))},
 async 'binance-spot'(g){const out=new Map();for(const {symbol} of await g.spot('ticker/price')){const s=/^[A-Z0-9]+$/.test(symbol)?spotOf(symbol):null,o=s&&out.get(s.base);if(s&&(!o||QUOTES.indexOf(s.quote)<QUOTES.indexOf(o.quote)))out.set(s.base,{market:symbol,...s})}return out},
 async 'binance-futures'(g){return new Map((await g.futures('ticker/price')).filter(x=>/^[A-Z0-9]+USDT$/.test(x?.symbol)).map(x=>[x.symbol,{market:x.symbol,quote:'USDT',base:x.symbol.slice(0,-4)}]))},
 async coinbase(g){return new Map((await g.coinbase('products')).filter(x=>x?.quote_currency==='USD'&&/^[A-Z0-9]+-USD$/.test(x.id)).map(x=>[x.id,{market:x.id,quote:'USD',base:x.base_currency}]))},
};
const READ={upbit:(g,m)=>krwListing(g.upbit,m),bithumb:(g,m)=>krwListing(g.bithumb,m,{kst:true}),'binance-spot':(g,m)=>binanceListing(g.spot,m),'binance-futures':(g,m)=>binanceListing(g.futures,m),coinbase:(g,m,now)=>coinbaseListing(g.coinbase,m,now/1000)};
/** What the study wrote for a venue: its markets, or null when it has not run on this server. */
function studyRows(dir,venue){
 try{return fs.readFileSync(path.join(dir,venue+'.jsonl'),'utf8').trim().split('\n').slice(1).map(l=>JSON.parse(l))}catch{return null}
}

export class GateListingPaper{
 constructor({directory,market,get=listingGetters(),capitalUSD=LISTING_PAPER_CAPITAL_USD,now=Date.now,log=()=>{},onChange=()=>{},notify=()=>{}}){
  for(const f of ['contracts','klines','funding'])if(typeof market?.[f]!=='function')throw Error('LISTING_MARKET_REQUIRED');
  // Public reads only: anything else handed in is dropped.
  this.market={contracts:()=>market.contracts(),klines:(s,i,l)=>market.klines(s,i,l),funding:(s,o)=>market.funding(s,o),bid:s=>market.bid?.(s)??null};
  Object.assign(this,{get,now,log,onChange,notify,study:directory?path.join(directory,'listing-study'):null});
  this.file=directory?path.join(directory,LISTING_PAPER_FILE):null;
  const saved=this.file&&fs.existsSync(this.file)?readStore(this.file):null;
  if(saved&&saved.v!==1)throw Error('LISTING_PAPER_VERSION');
  this.state=saved??{v:1,startedAt:now(),capitalUSD,known:{},pending:[],events:[],polledAt:{},errors:{},lastLookAt:null,error:null};
  this.running=null;
 }
 #save(){if(!this.file)return;try{fs.mkdirSync(path.dirname(this.file),{recursive:true});atomicWriteStore(this.file,this.state)}catch(e){this.log('[GATE_LISTING] save',code(e))}}
 #event(venue,x,t0,extra={}){
  const s=this.state,id=`${venue}:${x.market}:${t0}`;
  if(s.events.some(e=>e.id===id))return null;
  const e={id,venue,market:x.market,base:x.base,quote:x.quote,t0,entryAt:listingEntryAt(t0),status:'WAIT',seenAt:this.now(),...extra};
  s.events.push(e);if(s.events.length>MAX_EVENTS)s.events=s.events.slice(-MAX_EVENTS);return e;
 }
 /** Which markets are new. A venue that cannot be read is asked again at the next look; the others go on. */
 async #poll(venue){
  const s=this.state,now=this.now(),list=await LISTS[venue](this.get);
  if(list.size<20)throw Error('MARKETS_FEW');
  if(!s.known[venue]){
   // The first time: what the study saw is known, its events since the study's last month are taken over. Without the study, all are known.
   const rows=this.study?studyRows(this.study,venue):null;
   s.known[venue]=rows?.length?rows.map(r=>venue==='binance-spot'?r.base:r.market):[...list.keys()];
   for(const r of rows??[])if(r.t0&&!r.old&&listingEntryAt(r.t0*1000)>=LISTING_PAPER_FROM)this.#event(venue,r,r.t0*1000,{seed:true});
  }
  const known=new Set(s.known[venue]);
  for(const [key,x] of list)if(!known.has(key)){known.add(key);s.pending.push({venue,...x,since:now})}
  s.known[venue]=[...known];s.polledAt[venue]=now;delete s.errors[venue];
 }
 /** A new market may be in the list before it trades: asked for its first hour until it has one. */
 async #begin(){
  const s=this.state,now=this.now();
  for(const p of [...s.pending]){
   let x=null;try{x=await READ[p.venue](this.get,p.market,now)}catch(e){this.log('[GATE_LISTING] first hour',p.market,code(e));if(now-p.since<PENDING_DAYS*LISTING_DAY)continue}
   if(x?.t0&&!x.old&&now-x.t0*1000<30*LISTING_DAY)this.#event(p.venue,p,x.t0*1000);
   else if(!x&&now-p.since<PENDING_DAYS*LISTING_DAY)continue;
   s.pending=s.pending.filter(q=>q!==p);
  }
 }
 /** Is it a coin of Gate.io, the same one, and had Gate.io had it for a week? -> {symbol} or {skip}. */
 async #coin(e,btc,contracts){
  // The study left out names that are also a stock, an index or a dollar coin: so does the ledger.
  const there=listingAliases(e.base).map(([n,k])=>[n+'USDT',k]).filter(([n])=>contracts.get(n)&&!contracts.get(n).tradfi&&n!=='BTCUSDT'),names=there.filter(([n])=>!NET_EXCLUDED.has(n));
  if(!names.length)return {skip:there.length?'EXCLUDED':'NOT_ON_GATE'};
  const x=await READ[e.venue](this.get,e.market,this.now()),p=listingFirstPrice(x?.hours);
  if(!p)return {skip:'NO_PRICE'};
  const t=e.t0+p.hour*LISTING_HOUR,b=btc.find(r=>r[0]===listingBarOf(t))?.[4];let usd=p.price;
  if(e.quote==='KRW'){const won=(await this.get.upbit(`candles/minutes/60?market=KRW-BTC&count=1&to=${encodeURIComponent(new Date(t+LISTING_HOUR).toISOString().slice(0,19)+'Z')}`))?.[0]?.trade_price;usd=won>0?p.price/won*b:null}
  else if(e.quote==='BTC')usd=p.price*b;
  if(!(usd>0))return {skip:'NO_PRICE'};
  let young=false;
  for(const [symbol,k] of names){
   const rows=await this.market.klines(symbol,'4h',this.#bars(e.t0-(LISTING_RULES.ageDays+1)*LISTING_DAY));
   if(!listingSamePrice(usd/k,rows.find(r=>r[0]===listingBarOf(t))?.[4]))continue;
   // Without a break: an earlier contract of the same name was another one.
   const past=rows.filter(r=>r[0]<=listingBarOf(e.t0));if(!(past[netSegmentStart(past)]?.[0]<=listingBarOf(e.t0)-LISTING_RULES.ageDays*LISTING_DAY)){young=true;continue}
   return {symbol};
  }
  return {skip:young?'TOO_YOUNG':'OTHER_COIN'};
 }
 #bars(from){return Math.min(2000,Math.ceil((this.now()-from)/LISTING_BAR)+2)}
 /** Why a ledger has no place for it: it holds the coin, or as many as it may. In order of time: who had a place when this one came up, also when the ledger is
  * worked out afterwards. Each ledger has seats of its own: a coin that is followed only (too little turnover) takes none from those that are counted. */
 #taken(e,view){
  const held=this.state.events.filter(o=>o!==e&&view(o)&&o.entryAt<=e.entryAt&&!(view(o).out!==null&&view(o).out<=e.entryAt));
  return held.some(o=>o.symbol===e.symbol)?'SAME_COIN':held.length>=LISTING_RULES.slots?'SLOTS_FULL':null;
 }
 async #look(){
  const s=this.state,now=this.now(),live=s.events.filter(e=>e.status==='OPEN'||e.status==='WAIT'&&e.entryAt+60_000<=now).sort((a,b)=>a.entryAt-b.entryAt||a.t0-b.t0||(a.id<b.id?-1:1));
  if(!live.length)return;
  const contracts=await this.market.contracts(),from=Math.min(...live.map(e=>e.t0))-LISTING_DAY,btc=await this.market.klines('BTCUSDT','4h',this.#bars(from)),btcFunding=await this.market.funding('BTCUSDT',{limit:200}),memo=new Map();
  const data=async(symbol,at)=>{if(!memo.has(symbol))memo.set(symbol,[await this.market.klines(symbol,'4h',this.#bars(at-2*LISTING_DAY)),await this.market.funding(symbol,{limit:1000})]);return memo.get(symbol)};
  for(const e of live)try{
   if(e.status==='WAIT'){
    const c=e.symbol?{symbol:e.symbol}:await this.#coin(e,btc,contracts);
    // No price of its first hours: an empty answer may be a passing one, so it is asked for again until its first bar is over.
    if(c.skip==='NO_PRICE'&&now<e.entryAt+LISTING_BAR)throw Error(c.skip);
    if(c.skip){Object.assign(e,{status:'SKIP',reason:c.skip});continue}
    e.symbol=c.symbol;const full=this.#taken(e,plain);
    if(full&&full===this.#taken(e,careful)){Object.assign(e,{status:'SKIP',reason:full});continue}
   }
   const [rows,funding]=await data(e.symbol,e.entryAt),args={rows,btc,funding,btcFunding,at:e.entryAt,now},trade=listingTrade(args);
   if(!trade){if(now>=e.entryAt+LISTING_BAR)Object.assign(e,{status:'SKIP',reason:'NO_CANDLE'});continue}
   const note=e.note??listingNote(rows,funding,e.entryAt),counts=note.dayUSD>=LISTING_RULES.careful.minDayUSD;
   if(e.status==='WAIT'){
    // One ledger may have a place for it when the other has not.
    const noPlain=this.#taken(e,plain),noCareful=counts&&this.#taken(e,careful);
    if(noPlain&&(noCareful||!counts)){Object.assign(e,{status:'SKIP',reason:noCareful||noPlain});continue}
    if(noPlain)e.only='careful';else if(noCareful)e.only='plain';
    // Seen too late to have been traded: counted on its own.
    if(!e.seed&&e.seenAt>e.entryAt+LISTING_BAR)e.late=true;
   }
   e.note??=note;
   // What a real order would have got a minute or a few after the open the study counts from.
   if(!e.trade&&now-e.entryAt<20*60_000){const bid=await Promise.resolve(this.market.bid(e.symbol)).catch(()=>null);if(bid>0)e.note.bid={price:bid,at:this.now()}}
   e.trade=trade;e.careful=counts&&e.only!=='plain'?listingTrade({...args,maxFundingPaid:LISTING_RULES.careful.maxFundingPaid}):null;
   e.status=trade.closed?'CLOSED':'OPEN';delete e.fault;
  }catch(err){e.fault=code(err);this.log('[GATE_LISTING]',e.market,e.fault)}
  s.lastLookAt=now;
 }
 /** Enough trades to judge: judged once, with what came out and whether it is what was asked for beforehand. Said until it has gone out (notify answers false
  * when it has not), for three days at most. */
 #review(){
  const s=this.state,now=this.now(),n=(v,d=1)=>(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(d);
  if(!s.reviewedAt){
   const x=this.status({recent:0}).stats;if(x.trades<LISTING_REVIEW.trades)return;
   s.reviewedAt=now;s.review={at:now,good:x.netUSD>0&&x.avgPct>=LISTING_REVIEW.avgPct,trades:x.trades,winPct:x.winPct,avgPct:x.avgPct,netPct:x.netPct};
  }
  const v=s.review;if(!v||v.toldAt||this.telling||now-v.at>3*LISTING_DAY)return;
  const text=`📋 [상장 뒤 숏 · 가상] 거래 ${v.trades}건이 쌓였습니다 (실제 주문 아님)\n승률 ${v.winPct.toFixed(0)}% · 한 건 평균 ${n(v.avgPct)}% · 합 원금의 ${n(v.netPct)}%\n미리 정한 기준(합계 이익, 한 건 평균 +${LISTING_REVIEW.avgPct}% 이상): ${v.good?'충족. 실계좌에 작은 크기로 넣을지 검토할 때입니다':'미달. 실계좌에는 넣지 않는 것이 맞습니다'}`;
  this.telling=true;
  void Promise.resolve().then(()=>this.notify(text)).then(ok=>{if(ok!==false){v.toldAt=this.now();this.#save()}}).catch(()=>{}).finally(()=>{this.telling=false});
 }
 /** Every few minutes: the exchanges' lists once an hour, the ledger every half hour and soon after a 4H open. One run at a time. Never throws. */
 tick(){
  return this.running??=this.#tick().catch(e=>{this.log('[GATE_LISTING] tick',code(e));return false}).finally(()=>{this.running=null});
 }
 async #tick(){
  const s=this.state,now=this.now(),polls=VENUES.filter(v=>now-(s.polledAt[v]??0)>=POLL&&now-(this.triedAt?.[v]??0)>=10*60_000);
  const look=now-(s.lastLookAt??0)>=LOOK||listingBarOf(now-60_000)>listingBarOf((s.lastLookAt??0)-60_000);
  if(!polls.length&&!look)return false;
  const sign=()=>s.events.map(e=>e.status[0]).join('')+s.pending.length,was=sign();
  // Each step on its own: what goes wrong in one does not keep the next from its turn.
  for(const v of polls){(this.triedAt??={})[v]=now;try{await this.#poll(v)}catch(e){s.errors[v]=code(e);this.log('[GATE_LISTING]',v,code(e))}}
  if(polls.length)try{await this.#begin()}catch(e){this.log('[GATE_LISTING] first hour',code(e))}
  try{await this.#look();s.error=null}catch(e){s.error=code(e);this.log('[GATE_LISTING] look',s.error)}
  try{this.#review()}catch(e){this.log('[GATE_LISTING] review',code(e))}
  this.#save();if(sign()!==was)try{this.onChange()}catch{}
  return true;
 }
 /** What the page and the report show. A trade is shown as the careful rule had it where that applies; `all` counts every one by the plain rule
  * of the study, also those with too little turnover. Trades found too late to have been made are listed and not counted. */
 status({recent=60}={}){
  const s=this.state,capital=s.capitalUSD,amount=capital*LISTING_RULES.share,now=this.now(),view=e=>careful(e)??e.trade,took=s.events.filter(e=>e.trade);
  const stats=(list,pick)=>listingStats(list.filter(e=>pick(e)?.closed&&!e.late).map(pick),{amount,capital}),usd=(list,pick)=>list.filter(e=>pick(e)&&!pick(e).closed&&!e.late).reduce((a,e)=>a+pick(e).net*amount,0);
  const row=e=>({id:e.id,venue:e.venue,market:e.market,base:e.base,symbol:e.symbol??null,t0:e.t0,entryAt:e.entryAt,seed:e.seed===true,late:e.late===true,...(e.trade?{counted:Boolean(e.careful),trade:view(e),netUSD:view(e).net*amount,plain:{net:e.trade.net,reason:e.trade.reason},note:e.note}:{}),...(e.reason?{reason:e.reason}:{}),...(e.fault?{fault:e.fault}:{})});
  const newest=l=>[...l].sort((a,b)=>b.entryAt-a.entryAt).slice(0,recent).map(row);
  return {ok:true,startedAt:s.startedAt,from:LISTING_PAPER_FROM,capitalUSD:capital,amountUSD:amount,rules:LISTING_RULES,review:{...LISTING_REVIEW,result:s.review??null},polledAt:s.polledAt,errors:s.errors,error:s.error,lastLookAt:s.lastLookAt,markets:Object.fromEntries(Object.entries(s.known).map(([k,v])=>[k,v.length])),
   stats:stats(took,careful),openUSD:usd(took,careful),sinceStart:stats(took.filter(e=>!e.seed),careful),all:stats(took,plain),allOpenUSD:usd(took,plain),
   waiting:s.events.filter(e=>e.status==='WAIT'&&(e.entryAt+60_000>now||e.fault)).sort((a,b)=>a.entryAt-b.entryAt).map(row),open:newest(took.filter(e=>!view(e).closed)),
   closed:took.filter(e=>view(e).closed).sort((a,b)=>view(b).out-view(a).out).slice(0,recent).map(row),skipped:newest(s.events.filter(e=>e.status==='SKIP'))};
 }
}
