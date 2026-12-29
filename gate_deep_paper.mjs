// 깊은 지정가 단타 · 가상 장부 (Sung 2026-12-26 "가상 기록 시작"; rules gate_deep.mjs, research/deep_limit_scalp.md). Public data only: the signals the
// server's own scan writes down, Gate.io's candles of traded prices, its funding and its contract list. No key, no account, no order client: there is no way
// from here to an order, and nothing of the real account reads this ledger.
//
// What is kept of an order is what was known when it was judged (its signal, its price, its size). What became of it is worked out again from the candles at
// every look, and which orders the account had a place for from all of them (deepBook), so a restart in the middle of a wait, a trade or a stopped day
// changes nothing. Two books: the counted one, only while BTC's 4H trend is flat, and one of all signals to compare it with. Off: GATE_DEEP=off.
//
// 나눠 걸기 (Sung 2026-12-28 "나란히 기록해줘"): every order judged from then on also carries a second shape for the same money (o.split, deepSplit…): two
// orders, each sold in thirds. It has books and a review of its own; what is written of the first shape does not change by it.
import fs from 'node:fs';
import path from 'node:path';
import {atomicWriteStore,readStore} from './persistence.mjs';
import {DEEP_BAR,DEEP_MIN,DEEP_HOUR,DEEP_DAY,DEEP_4H,DEEP_RULES,DEEP_REVIEW,DEEP_SPLIT,DEEP_SPLIT_REVIEW,deepBook,deepCandidate,deepDetect,deepId,deepOrder,deepScore,deepSplitOrder,deepSplitTrade,deepStats,deepTrade,deepTrend} from './gate_deep.mjs';

export const DEEP_PAPER_FILE='gate-deep-paper.json';
/** About ₩9M, as the other ledgers of the Gate page. */
export const DEEP_PAPER_CAPITAL_USD=6751.34;
// LAG: a candle is asked for this long after it closed. GIVE_UP: a signal without candles, or an order whose coin cannot be read, is let go after this.
const LAG=2500,GIVE_UP=30*DEEP_MIN,SEEN_FOR=3*DEEP_DAY,EXPIRED_FOR=30*DEEP_DAY,EXIT_BOOK_MS=90_000,PLACE_MS=2000;
const over=x=>x.status==='CLOSED'||x.status==='EXPIRED',pending=o=>!over(o)||Boolean(o.split)&&!over(o.split);
const code=e=>String(e?.code||e?.message||'FAILED').slice(0,60),barOf=t=>Math.floor(t/DEEP_BAR)*DEEP_BAR,pos=v=>Number(v)>0?Number(v):null;
/** What a market order of `qty` contracts would have got from the book: the average price, null when the book is too thin for it. */
export function deepBookPrice(levels,qty){
 let left=qty,paid=0;for(const [p,q] of levels??[]){const x=Math.min(left,q);paid+=x*p;left-=x;if(left<=1e-9)return paid/qty}
 return null;
}
/** What the ledger reads, from the public Gate.io client (GateMarketData): the contract list with the venue's own fields, candles, funding, the book. */
export const gateDeepMarket=market=>({
 contracts:async()=>new Map([...await market.loadContracts()].map(([k,c])=>[k,{...c,raw:market.rawContracts.get(k)??null}])),
 klines:async(symbol,interval,limit,{to}={})=>{await market.loadContracts();return market.klines(symbol,interval,limit,{priority:false,to})},
 funding:(symbol,o)=>market.fundingHistory(symbol,o),depth:symbol=>market.depthBook(symbol),
});

export class GateDeepPaper{
 constructor({directory,market,records,capitalUSD=DEEP_PAPER_CAPITAL_USD,now=Date.now,log=()=>{},onChange=()=>{},notify=()=>{}}){
  for(const f of ['contracts','klines','funding'])if(typeof market?.[f]!=='function')throw Error('DEEP_MARKET_REQUIRED');
  if(typeof records!=='function')throw Error('DEEP_RECORDS_REQUIRED');
  // Public reads only: anything else handed in is dropped.
  this.market={contracts:()=>market.contracts(),klines:(s,i,l)=>market.klines(s,i,l),funding:(s,o)=>market.funding(s,o),depth:async s=>market.depth?.(s)??null};
  Object.assign(this,{records,now,log,onChange,notify});
  this.file=directory?path.join(directory,DEEP_PAPER_FILE):null;
  const saved=this.file?readStore(this.file):null;
  if(saved&&(saved.v!==1||!Array.isArray(saved.orders)))throw Error('DEEP_PAPER_VERSION');
  // From the next candle on: a signal of the time before the ledger existed is not taken over.
  this.state=saved??{v:1,startedAt:now(),capitalUSD,orders:[],seen:{},left:{},btc:null,lastSignalAt:null,lastLookAt:null,error:null};
  // The second shape starts with the first order judged from now on; those of before have none.
  this.state.split??={startedAt:now()};
  this.running=null;this.trends=new Map();
 }
 #save(){if(!this.file)return;try{fs.mkdirSync(path.dirname(this.file),{recursive:true});atomicWriteStore(this.file,this.state);this.saveError=null}catch(e){this.saveError=code(e);this.log('[GATE_DEEP] save',this.saveError)}}
 #leave(why){const l=this.state.left;l[why]=(l[why]??0)+1}
 /** The 4H trend of a coin at `at`; read once per 4H candle. */
 async #trend(symbol,at){
  const bar=Math.floor(at/DEEP_4H)*DEEP_4H,key=symbol+'|'+bar;
  if(!this.trends.has(key)){
   const rows=await this.market.klines(symbol,'4h',Math.min(2000,302+Math.ceil((this.now()-bar)/DEEP_4H)));
   for(const k of this.trends.keys())if(Number(k.split('|')[1])<this.now()-2*DEEP_DAY)this.trends.delete(k);
   // The candle that closed at `bar` has to be there: right after it closed it may not be yet, and a coin without it has no trend to go by.
   if(!rows.some(r=>r[0]===bar-DEEP_4H)&&this.now()-bar<10*DEEP_MIN)throw Error('4H_NOT_READY');
   this.trends.set(key,deepTrend(rows,at));
  }
  return this.trends.get(key);
 }
 #bars(from){return Math.min(2000,Math.ceil((this.now()-from)/DEEP_BAR)+2)}
 /** New lines of the scan's log -> signals to judge, in order of time. */
 #collect(){
  const s=this.state,now=this.now(),out=[];
  for(const [id,at] of Object.entries(s.seen))if(at<now-SEEN_FOR)delete s.seen[id];
  // All that the log still holds once after a start, then its newest lines.
  const list=this.records(!this.readAll)??[];this.readAll=true;
  for(const r of list){
   const at=Number(r?.barAt);if(!(at>=s.startedAt)||at<now-SEEN_FOR/2||at>now)continue;
   const id=deepId(r);if(s.seen[id])continue;
   const why=deepCandidate(r);if(why==='UNDECIDED')continue;
   s.seen[id]=at;s.lastSignalAt=Math.max(s.lastSignalAt??0,at);
   if(why)this.#leave(why);else out.push({id,symbol:r.symbol,direction:r.direction,at,seenAt:Math.max(at,Number(r.at)||at),rank:pos(r.universe?.rank),scan:r.reason??null,status:'NEW'});
  }
  s.orders.push(...out.sort((a,b)=>a.at-b.at||(a.id<b.id?-1:1)));return out.length;
 }
 /** Is it a signal of the study, and where would its order wait? Those that are not leave only a count behind. */
 async #judge(o,contracts){
  const s=this.state,now=this.now(),drop=why=>{this.#leave(why);s.orders=s.orders.filter(x=>x!==o);return false},rows=await this.market.klines(o.symbol,'5m',this.#bars(o.at-61*DEEP_BAR)),x=deepDetect({rows,symbol:o.symbol,direction:o.direction,at:o.at});
  if(!x)return now>=o.at+GIVE_UP?drop('NO_CANDLES'):false;
  if(!x.ok)return drop(x.skip);
  const btcTrend4h=await this.#trend('BTCUSDT',o.at),trend4h=o.symbol==='BTCUSDT'?btcTrend4h:await this.#trend(o.symbol,o.at),v=deepScore({det:x.det,open:x.open,at:o.at,trend4h,btcTrend4h});
  if(!v.ok)return drop(v.skip);
  // One signal a coin an hour, as in the study: the first one stands.
  if(s.orders.some(p=>p!==o&&p.symbol===o.symbol&&p.status!=='NEW'&&p.at<=o.at&&o.at-p.at<DEEP_RULES.cooldownMin*DEEP_MIN))return drop('COOLDOWN');
  const c=contracts.get(o.symbol);if(!c||c.tradable===false)return drop('NO_CONTRACT');
  const ask={open:x.open,direction:o.direction,usd:s.capitalUSD*DEEP_RULES.share,contract:{...c,deviate:c.raw?.order_price_deviate??null}},order=deepOrder(ask);
  if(order.skip)return drop(order.skip);
  Object.assign(o,{status:'WAIT',judgedAt:now,open:x.open,limit:order.limit,usd:order.usd,qty:order.qty,tick:pos(c.tickSize),score:v.score,trend4h,btc:btcTrend4h,move:x.det.evidence.movePct,placedAt:o.seenAt+PLACE_MS});
  const two=deepSplitOrder(ask);o.split=two.skip?{status:'EXPIRED',skip:two.skip}:{status:'WAIT',...two};
  return true;
 }
 async #look(){
  const s=this.state,now=this.now(),live=s.orders.filter(pending);if(!live.length)return;
  const contracts=live.some(o=>o.status==='NEW')?await this.market.contracts():null,memo=new Map(),funds=new Map();
  const candles=async(symbol,from)=>{const m=memo.get(symbol);if(!m||m.from>from)memo.set(symbol,{from,rows:await this.market.klines(symbol,'5m',this.#bars(from))});return memo.get(symbol).rows};
  for(const o of live.sort((a,b)=>a.at-b.at||(a.id<b.id?-1:1)))try{
   if(o.status==='NEW'&&!await this.#judge(o,contracts))continue;
   const args={at:o.at,placedAt:o.placedAt,direction:o.direction,tick:o.tick,now,rows:await candles(o.symbol,Math.min(...live.filter(x=>x.symbol===o.symbol).map(x=>x.at)))};
   // The venue gives a week of candles at most: without the first ones nothing can be said about the order.
   if(!(args.rows[0]?.[0]<=o.at))throw Error('CANDLES_GONE');
   // Each shape for itself, and only while it is not over: what is written of one that is over stays as it was.
   // The second one never holds up the first: what goes wrong in it stays with it.
   const one=over(o)?null:o,two=o.split&&!over(o.split)?o.split:null,second=more=>{try{const u=deepSplitTrade({...args,...more,legs:two.legs});delete two.fault;return u}catch(e){two.fault=code(e);return null}};
   const ask=more=>[one?deepTrade({...args,...more,limit:o.limit}):null,two?second(more):null];
   let made=ask({rows1m:o.minutes??null});
   // Reached in the five minutes after the signal: before or after a real order could have been there? Read once, minute by minute, and kept.
   if(made.some(t=>t?.needs1m)){
    const first=(await this.market.klines(o.symbol,'1m',Math.min(2000,Math.ceil((now-o.at)/DEEP_MIN)+2))).filter(r=>r[0]>=o.at&&r[0]<o.at+DEEP_BAR);
    if(first.length<5&&now<o.at+GIVE_UP)throw Error('MINUTES_MISSING');
    o.minutes=first.map(r=>r.slice(0,5));made=ask({rows1m:o.minutes});
   }
   if(made.some(t=>t?.fillAt)){
    if(!funds.has(o.symbol))funds.set(o.symbol,await this.market.funding(o.symbol,{limit:100}));
    made=ask({rows1m:o.minutes??null,funding:funds.get(o.symbol)});
   }
   const [t,u]=made;
   // The time to sell is there just now: what would a market order really get? Written beside the price of the ledger, which does not use it.
   let depth;const real=async qty=>{
    depth??=this.market.depth(o.symbol).catch(()=>null);const b=await depth,price=b?.ok?deepBookPrice(o.direction==='LONG'?b.levels?.bids:b.levels?.asks,qty):null;
    return b?.ok?{at:this.now(),price,mid:pos(b.mid)}:null;
   },fresh=x=>x?.reason==='TIME'&&now-x.exitAt<EXIT_BOOK_MS;
   if(fresh(t)&&!o.exitBook&&o.qty){const b=await real(o.qty);if(b)o.exitBook=b}
   for(const [i,leg] of (u?.legs??[]).entries())for(const part of leg.parts??[]){
    const plan=two.legs[i].parts.find(p=>p.holdBars===part.holdBars);if(!fresh(part)||plan.exitBook||!plan.qty)continue;
    const b=await real(plan.qty);if(b)plan.exitBook=b;
   }
   if(t){o.status=t.status;if(t.fillAt)o.trade=t;else o.reachedPct=t.reachedPct}
   if(u){two.status=u.status;if(u.fillAt)two.trade=u;else two.reachedPct=u.reachedPct}
   delete o.fault;
  }catch(e){
   o.fault=code(e);this.log('[GATE_DEEP]',o.symbol,o.fault);
   // A coin that cannot be read at all must not be asked for for ever. A trade that was filled is kept, marked.
   if(o.status==='NEW'&&now>o.at+6*DEEP_HOUR){this.#leave('UNREADABLE');s.orders=s.orders.filter(x=>x!==o)}
   else{
    if(o.status==='WAIT'&&now>o.at+DEEP_DAY){o.status='EXPIRED';o.unread=true}
    else if(o.status==='OPEN'&&now>o.trade.endAt+DEEP_DAY){o.status='CLOSED';o.trade={...o.trade,status:'CLOSED',exit:o.trade.mark,exitAt:o.trade.endAt,out:o.trade.endAt+DEEP_BAR,reason:'LOST'}}
    const x=o.split,end=o.at+(DEEP_RULES.waitBars+Math.max(...DEEP_SPLIT.holdBars))*DEEP_BAR;
    if(x?.status==='WAIT'&&now>o.at+DEEP_DAY){x.status='EXPIRED';x.unread=true}
    else if(x?.status==='OPEN'&&now>end+DEEP_DAY){x.status='CLOSED';x.trade={...x.trade,status:'CLOSED',endAt:null,exitAt:end,out:end+DEEP_BAR,reason:'LOST'}}
   }
   if(o.fault==='HTTP_429')break;
  }
 }
 /** Closed trades are kept for good; orders that were never reached for a month, their number for good. */
 #prune(){
  const s=this.state,old=this.now()-EXPIRED_FOR,gone=s.orders.filter(o=>o.status==='EXPIRED'&&!pending(o)&&o.at<old);
  if(gone.length){
   const add=(x,o)=>{x.expiredBefore??={counted:0,all:0};x.expiredBefore.all++;if(o.btc===DEEP_RULES.btcTrend)x.expiredBefore.counted++};
   for(const o of gone){add(s,o);if(o.split)add(s.split,o)}
   const drop=new Set(gone);s.orders=s.orders.filter(o=>!drop.has(o));
  }
  for(const o of s.orders)if(o.minutes&&!pending(o))delete o.minutes;
 }
 /** Enough trades to look at: each shape judged once, with what came out and whether it is what was asked for beforehand. The second one says beside it what
  * the first one made of the same signals. Said until it has gone out (notify answers true), for three days at most. */
 #review(){
  const s=this.state,books=this.#books(),n=(v,d=1)=>(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(d),pick=x=>({trades:x.trades,winPct:x.winPct,avgPct:x.avgPct,netPct:x.netPct});
  const judge=(at,x,rule)=>{if(!at.review&&x.trades>=rule.trades)at.review={at:this.now(),good:x.netUSD>0&&x.avgPct>=rule.avgPct,...pick(x)}};
  const line=v=>`승률 ${v.winPct.toFixed(0)}% · 한 건 평균 ${n(v.avgPct,2)}% · 합 원금의 ${n(v.netPct)}%`,verdict=(v,rule)=>`미리 정한 기준(합계 이익, 한 건 평균 +${rule.avgPct}% 이상): ${v.good?'충족. 실계좌에 작은 크기로 넣을지 검토할 때입니다':'미달. 실계좌에는 넣지 않는 것이 맞습니다'}`;
  judge(s,books.counted.stats,DEEP_REVIEW);
  this.#say(s.review,v=>`📋 [깊은 지정가 단타 · 가상] 거래 ${v.trades}건이 쌓였습니다 (실제 주문 아님)\n${line(v)}\n${verdict(v,DEEP_REVIEW)}`);
  const had=s.split.review;judge(s.split,books.split.counted.stats,DEEP_SPLIT_REVIEW);
  if(!had&&s.split.review)s.split.review.same=pick(books.same.counted.stats);
  this.#say(s.split.review,v=>`📋 [깊은 지정가 단타 · 나눠 걸기 · 가상] 거래 ${v.trades}건이 쌓였습니다 (실제 주문 아님)\n${line(v)}${v.same?.trades?`\n같은 신호에 한 번만 걸었다면: ${v.same.trades}건 · ${line(v.same)}`:''}\n${verdict(v,DEEP_SPLIT_REVIEW)}`);
 }
 #say(v,text){
  if(!v||v.toldAt||this.telling?.has(v)||this.now()-v.at>3*DEEP_DAY)return;
  (this.telling??=new Set()).add(v);
  void Promise.resolve().then(()=>this.notify(text(v))).then(ok=>{if(ok===true){v.toldAt=this.now();this.#save()}}).catch(()=>{}).finally(()=>{this.telling.delete(v)});
 }
 /** Twice a minute: new signals at once, the candles once each has closed. One run at a time. Never throws. */
 tick(){
  return this.running??=this.#tick().catch(e=>{this.log('[GATE_DEEP] tick',code(e));return false}).finally(()=>{this.running=null});
 }
 async #tick(){
  const s=this.state,now=this.now(),bar=barOf(now-LAG);let found=0;
  try{found=this.#collect()}catch(e){s.error=code(e);this.log('[GATE_DEEP] records',s.error)}
  // The trend of BTC now, for the page: whether a signal would count.
  const four=Math.floor((now-20_000)/DEEP_4H)*DEEP_4H;
  if(s.btc?.bar!==four&&!(now-(this.btcTriedAt??0)<2*DEEP_MIN)){this.btcTriedAt=now;try{s.btc={bar:four,trend:await this.#trend('BTCUSDT',four),at:now};found||=1}catch(e){this.log('[GATE_DEEP] BTC 4H',code(e))}}
  const due=bar>barOf((s.lastLookAt??0)-LAG)||s.orders.some(o=>o.status==='NEW'||o.fault&&pending(o)||o.status==='OPEN'&&o.trade.endAt<=now-LAG||o.split?.status==='OPEN'&&o.split.trade.endAt!==null&&o.split.trade.endAt<=now-LAG);
  if(!found&&!due)return false;
  const sign=()=>s.orders.map(o=>o.id+o.status+(o.split?.status??'')).join(),was=sign();
  try{await this.#look();s.lastLookAt=now;s.error=null;this.#prune();this.#review()}
  catch(e){s.error=code(e);this.log('[GATE_DEEP] look',s.error)}
  this.#save();if(sign()!==was)try{this.onChange()}catch{}
  return true;
 }
 #books(){
  const s=this.state,made=(list,of)=>{
   const filled=list.filter(o=>of(o).trade).map(o=>({id:o.id,symbol:o.symbol,move:o.move,usd:of(o).usd,trade:of(o).trade})),verdict=deepBook(filled,{capital:s.capitalUSD}),taken=filled.filter(o=>verdict.get(o.id)===null);
   return {verdict,stats:deepStats(taken,{capital:s.capitalUSD}),orders:list.length,filled:filled.length,expired:list.filter(o=>of(o).status==='EXPIRED').length};
  },both=(list,of)=>({counted:made(list.filter(o=>o.btc===DEEP_RULES.btcTrend),of),all:made(list,of)}),judged=s.orders.filter(o=>o.status!=='NEW'),twice=judged.filter(o=>o.split?.legs);
  // same: the first shape on the signals that the second one has too.
  return {...both(judged,o=>o),split:both(twice,o=>o.split),same:both(twice,o=>o)};
 }
 /** What the page and the report show. counted: whether a trade is in the sums; if not, why (BTC was not flat, or the account had no place for it).
  * split: the second shape, with `same`, the first one on the same signals. */
 status({recent=60}={}){
  const s=this.state,{counted,all,split,same}=this.#books(),none={counted:0,all:0},before=s.expiredBefore??none,plain=({verdict,...b},more)=>({...b,expired:b.expired+more,orders:b.orders+more});
  const why=(o,x,book)=>o.btc!==DEEP_RULES.btcTrend?'BTC_TREND':x.trade?book.verdict.get(o.id)??null:null,head=(o,w)=>({id:o.id,symbol:o.symbol,direction:o.direction,at:o.at,score:o.score,rank:o.rank,btc:o.btc,trend4h:o.trend4h,open:o.open,counted:w===null,...(w?{why:w}:{})});
  const row=o=>({...head(o,why(o,o,counted)),limit:o.limit,usd:o.usd,until:o.at+DEEP_RULES.waitBars*DEEP_BAR,...(o.split?.legs?{limits:o.split.legs.map(l=>l.limit)}:{}),
   ...(o.trade?{trade:o.trade,netUSD:o.trade.net*o.usd,...(o.exitBook?{exitBook:o.exitBook}:{})}:{reachedPct:o.reachedPct??null}),...(o.fault?{fault:o.fault}:{})});
  // What the real book would have given is kept with the plan of a part; the page finds it beside what became of the part.
  const second=o=>{const x=o.split,legs=x.trade.legs.map((l,i)=>({...l,...(l.parts?{parts:l.parts.map(p=>{const b=x.legs[i].parts.find(q=>q.holdBars===p.holdBars)?.exitBook;return b?{...p,exitBook:b}:p})}:{})}));
   return {...head(o,why(o,x,split.counted)),usd:x.usd,trade:{...x.trade,legs},netUSD:x.trade.net*x.usd,...(o.fault?{fault:o.fault}:{})}};
  const of=(st,by)=>s.orders.filter(o=>o.status===st).sort((a,b)=>by(b)-by(a)).slice(0,recent).map(row),of2=(st,by)=>s.orders.filter(o=>o.split?.status===st&&o.split.trade).sort((a,b)=>by(b.split.trade)-by(a.split.trade)).slice(0,recent).map(second);
  const was=s.split.expiredBefore??none;
  return {ok:true,startedAt:s.startedAt,capitalUSD:s.capitalUSD,amountUSD:s.capitalUSD*DEEP_RULES.share,rules:DEEP_RULES,review:{...DEEP_REVIEW,result:s.review??null},btc:s.btc,lastSignalAt:s.lastSignalAt,lastLookAt:s.lastLookAt,error:s.error??this.saveError??null,
   stats:counted.stats,counts:plain(counted,before.counted),all:plain(all,before.all),left:s.left,
   waiting:of('WAIT',o=>o.at),open:of('OPEN',o=>o.trade.fillAt),closed:of('CLOSED',o=>o.trade.out),missed:of('EXPIRED',o=>o.at),
   split:{startedAt:s.split.startedAt,rules:DEEP_SPLIT,review:{...DEEP_SPLIT_REVIEW,result:s.split.review??null},stats:split.counted.stats,counts:plain(split.counted,was.counted),all:plain(split.all,was.all),
    same:{stats:same.counted.stats,all:same.all.stats},open:of2('OPEN',t=>t.fillAt),closed:of2('CLOSED',t=>t.out)}};
 }
}
