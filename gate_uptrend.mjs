// 상승장 단타 (Sung 2026-12-29 "가상 기록 시작"; research/uptrend_scalp.md): a paper ledger. While the 4H trend of BTC is up, the scan's reversal signal of a coin that
// is itself flat is bought at once with 1/16 of the coin's money, 2, 4 and 9 parts follow as it falls, and all of it is sold by a limit order at +0.8 % net.
// BTC flat is the other ledger's part (gate_deep.mjs), BTC down is nobody's.
//
// One trade is worked out by the very function of the four-year study (research/gate_scalp/replay.mjs trade()), from one-minute candles of traded prices, and
// the account's places as the study's book gave them, so what the ledger says can be held against what the study said.
//
// Public data only: the signals the server's own scan writes down, Gate.io's order book at the moment one is seen, its candles, its funding. No key, no account,
// no order client: there is no way from here to an order, and nothing of the real account or of the other ledgers reads this one. What is kept of a signal is what
// was known when it was seen and what the book gave for the first part. What became of it is worked out again from the candles once a minute until it is over,
// and which signals the account had a place for from all of them, so a restart in the middle of a trade changes nothing and no price is missed between two
// pushes of a stream. Off: GATE_UPTREND=off.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {normal,signalPass,allocation,trade,feeModel,kstDay,MIN} from './research/gate_scalp/replay.mjs';
import {finalists} from './research/gate_scalp/candidates.mjs';
import {ladderTpPrice} from './scalp_ladder.mjs';
import {atomicWriteStore,readStore} from './persistence.mjs';
import {signalKey,candidate} from './gate_reversal_signals.mjs';
import {deepBookPrice} from './gate_deep_paper.mjs';
import {deepTrend} from './gate_deep.mjs';

// The rules: no network, no order, no file down to the class.
export const UP_HOUR=60*MIN,UP_DAY=1440*MIN,UP_4H=240*MIN;
/** What the real account's own fills cost (basis points off the price seen, measured on its trades): market entry, market add, sale after the time
 * is up, sale at the final line. The study's result of this shape was worked out with these. */
export const UP_COSTS=Object.freeze({fee:.00047,entry:12.6,add:6,exit:10,stop:35});
const arm=(label,btc,patch={})=>Object.freeze({...normal,label,btc,...patch}),grow=Object.freeze([1,2,4,9]),shape={steps:grow,adds:'market',partial:100,flat:true};
/** btc: while BTC's 4H trend is up, or while it is not. The first is the one that is judged. rest and now stand beside it on the same signals: the entry 2 %
 * further down, and the real account's present rules. other: the first one's rules whenever BTC is not up, which the study says loses; never counted. */
export const UP_ARMS=Object.freeze({
 up:arm('상승장 방식','up',shape),
 rest:arm('2% 아래 지정가','up',{...finalists.stepFlat,steps:grow,adds:'market',targetRule:'0.8% x step, 3% at most'}),
 now:arm('지금 실계좌 규칙','up'),
 other:arm('상승장이 아닐 때','other',shape),
});
export const UP_MAIN='up';
/** krw: the account. tailRank/tailScale: half the size from the 121st coin on, as the real account. cooldownMin: one signal a coin an hour. lateMs: a signal seen
 * later than this is let go, as the study's result dwindles with a late entry. */
export const UP_RULES=Object.freeze({krw:9_000_000,tailRank:120,tailScale:.5,cooldownMin:60,lateMs:70_000,minScore:75});
/** Written down on 2026-12-28, before the first trade: passed at `trades` closed trades with a gain in sum and no more than maxFinals sales at the final line
 * (all four parts bought, then sold at the stop: about 960,000 won each); given up at once at stopFinals of them or when the sum has lost stopKRW. A stop
 * before the fourth part (STOP) costs far less and counts in the sum alone. */
export const UP_REVIEW=Object.freeze({trades:60,maxFinals:1,stopFinals:2,stopKRW:1_000_000});
/** Changes whenever a rule, a size or a cost does: a ledger that was begun under other rules is not gone on with. */
export const upSignature=createHash('sha256').update(JSON.stringify({arms:Object.fromEntries(Object.entries(UP_ARMS).map(([id,{label,...a}])=>[id,a])),UP_RULES,UP_COSTS,
 fees:['maker','tradeThrough','funding','extra'].map(k=>feeModel[k])})).digest('hex').slice(0,16);

/** A signal as the study's functions read it. reference: the close of its candle. */
const windowOf=s=>({symbol:s.symbol,direction:s.direction,d:s.d,score:s.score,lev:s.lev,atr:s.atr1h,movePct:s.move,entry:s.reference,entryAt:s.close,x:{trend:s.trend},btc:{trend:s.btcTrend}});
/** Does this book take the signal? A coin or BTC without a known trend is taken by none. */
export const upAccepts=(s,a)=>signalPass(windowOf(s),a)&&(a.btc==='up'?s.btcTrend==='up':['range','down'].includes(s.btcTrend));
/** What a book would put into the signal, in % of the account, if all of the account were free. */
export const upShare=(s,a)=>allocation(windowOf(s),a)*(s.rank===null||s.rank>UP_RULES.tailRank?UP_RULES.tailScale:1);

/** One-minute candles [t,o,h,l,c] from `from` on, closed by `now`. A minute without a trade has no candle: the price stood still. One that is missing at the end
 * is waited for five minutes; a coin that has not traded for longer stands still too, so that its time runs out all the same. */
export function upRows(list,from,now,ms=MIN){
 const out=[];let last=null;
 const still=to=>{while(last&&last[0]+ms<to)out.push(last=[last[0]+ms,last[4],last[4],last[4],last[4]])};
 for(const r of list??[]){
  if(!(r?.[0]>=from)||r[0]+ms>now||last&&r[0]<=last[0]||![r[1],r[2],r[3],r[4]].every(x=>Number(x)>0))continue;
  if(!last&&r[0]>from)out.push(last=[from,r[1],r[1],r[1],r[1]]);
  still(r[0]);out.push(last=[r[0],Number(r[1]),Number(r[2]),Number(r[3]),Number(r[4])]);
 }
 if(last&&now-(last[0]+ms)>5*MIN)still(Math.floor(now/ms)*ms);
 return out;
}
/**
 * One trade as of its candles. t: the minute of the decision, a whole one. price: what the order book gave for the first part at that moment (the first minute
 * then counts what it reached in our favour only by its close, for part of it had passed before the entry); null: bought at the open of `t` at the usual cost.
 * funding: [{t,rate}] of the venue, null: 0.01 % every eight hours as in the study. All amounts are shares of the money set aside for the coin.
 * {status: WAIT | OPEN | CLOSED | EXPIRED, ...}; null when the signal cannot be worked out at all.
 */
export function upTrade(a,{signal,t,price=null,rows,funding=null,ms=MIN,costs=UP_COSTS}){
 const w=windowOf(signal),d=w.d,limit=a.entry==='limit',until=limit?t+a.patience*MIN:null;
 let list=rows??[];
 if(!limit&&price>0){
  const q=price/(1+d*costs.entry/1e4),r=list[0]?.[0]===t?list[0]:[t,q,q,q,q],c=r[4];
  list=[[t,q,d>0?Math.max(q,c):Math.max(q,r[2],c),d>0?Math.min(q,r[3],c):Math.min(q,c),c],...list.slice(1)];
 }
 if(!list.length)return {status:'WAIT',t,until};
 if(list[0][0]!==t)return null;
 const r=trade({w,t,i:0,rows:list,ms},a,{costs,trace:true});if(!r)return null;
 const end=list.at(-1)[0]+ms;
 if(!r.filled)return end<until?{status:'WAIT',t,until}:{status:'EXPIRED',t,exitAt:r.exitAt};
 // Money in at each moment, the deepest point on the way, and the venue's own funding in place of the study's.
 const fills=[];let low=Math.min(0,r.net),lowAt=r.exitAt,n=0;
 if(!limit)fills.push([t,a.steps[0]/a.steps.reduce((x,y)=>x+y,0)]);
 for(const [at,net,margin,filled] of r.timeline){if(filled>n){n=filled;if(margin!==fills.at(-1)?.[1])fills.push([at,margin])}if(net<low){low=net;lowAt=at}}
 if(r.held!==fills.at(-1)?.[1])fills.push([r.exitAt,r.held]);
 const open=r.reason==='TRUNCATED',real=funding===null?r.funding:funding.filter(f=>f.t>r.entryAt&&f.t<=r.exitAt).reduce((x,f)=>x+d*f.rate*r.lev*(fills.findLast(m=>m[0]<=f.t)?.[1]??0),0),net=r.net+r.funding-real;
 const out={status:open?'OPEN':'CLOSED',t,entryAt:r.entryAt,entryPx:r.entryPx,lev:r.lev,filled:r.filled,addAt:r.addAt,fullAt:r.fullAt,exitAt:open?null:r.exitAt,reason:open?null:r.reason,held:r.held,net,fees:r.fees,funding:real,impact:r.impact,turnover:r.turnover,low,lowAt,fills};
 if(open){
  // The average price paid, from what was paid and what the coins would fetch at the last price.
  const mark=list.at(-1)[4],qty=(r.turnover-r.held*r.lev)/(mark*(1-d*costs.exit/1e4)),avg=r.held*r.lev/qty,take=a.target?a.target(w,r.filled):a.take;
  Object.assign(out,{asOf:end,mark,avg,target:ladderTpPrice({direction:w.direction,avg,tpNetPct:take}),endAt:Math.min(r.entryAt+a.hold*MIN,r.fullAt===null?Infinity:r.fullAt+a.full*MIN)});
 }
 return out;
}

/**
 * Which signals the account had a place and money for, and how much, in % of the account: the study's book (createBook in replay.mjs) again. Three coins at a time, two
 * once one of them has been added to, no more than 60 % set aside, one trade a coin, two hours off a coin after a loss, no third loss of a coin in a day, no new trade
 * once the day has lost 10 %. Always from all signals again: nothing to remember. orders: [{id, signal, r}], r of upTrade -> Map id -> {why, share}.
 */
export function upBook(orders,a){
 const out=new Map(),held=[],cooldown=new Map(),days=new Map();let sum=0;
 const dayOf=t=>{const k=kstDay(t);if(!days.has(k))days.set(k,{peak:100+sum,net:0,losses:new Map(),locked:false});return days.get(k)};
 const settle=t=>{
  for(;;){
   let k=-1;for(let i=0;i<held.length;i++){const e=held[i].r.exitAt;if(e!=null&&e<t&&(k<0||e<held[k].r.exitAt))k=i}
   if(k<0)return;
   const {signal:s,r,share}=held.splice(k,1)[0];if(r.status!=='CLOSED')continue;
   const p=share*r.net,y=dayOf(r.exitAt);y.net+=p;sum+=p;
   if(p<0){y.losses.set(s.symbol,(y.losses.get(s.symbol)??0)+1);cooldown.set(s.symbol,r.exitAt+120*MIN)}
   y.peak=Math.max(y.peak,100+sum);if(y.net<=-a.daily*y.peak/100)y.locked=true;
  }
 };
 const admit=({signal:s,r})=>{
  const t=r.t,y=dayOf(t);
  if(y.locked)return 'DAY_STOP';
  if(cooldown.get(s.symbol)>t)return 'LOSS_COOLDOWN';
  if(y.losses.get(s.symbol)>=2)return 'COIN_DAY_LOSSES';
  if(held.some(p=>p.signal.symbol===s.symbol))return 'SAME_COIN';
  if(held.length>=(held.some(p=>p.r.addAt!=null&&p.r.addAt<t)?Math.min(a.maxOpen,a.adding):a.maxOpen))return 'SLOTS_FULL';
  const free=Math.max(0,100-held.reduce((x,p)=>x+p.share*(p.r.fills?.findLast(m=>m[0]<t)?.[1]??(p.r.fills?.[0]?.[0]===t?p.r.fills[0][1]:0)),0)),set=held.reduce((x,p)=>x+p.share,0);
  const share=Math.min(upShare(s,a)*free/100,free*a.total/100-set);
  return share>1&&share<=100+sum-set+1e-9?share:'NO_MONEY';
 };
 for(const o of orders.filter(o=>o.r).sort((x,y)=>x.r.t-y.r.t||(y.signal.move??0)-(x.signal.move??0)||(x.signal.symbol<y.signal.symbol?-1:1))){
  settle(o.r.t);const v=admit(o);
  if(typeof v==='number'){held.push({...o,share:v});out.set(o.id,{why:null,share:v})}else out.set(o.id,{why:v,share:0});
 }
 return out;
}
/** Taken orders with their share -> the figures of the page and the report, in won. down: the deepest fall from the best point, open losses included (each trade at
 * its worst moment, and those held beside it at theirs, so rather too deep than too shallow). */
export function upStats(orders){
 const won=UP_RULES.krw/100,done=orders.filter(o=>o.r.status==='CLOSED').sort((x,y)=>x.r.exitAt-y.r.exitAt||(x.id<y.id?-1:1)),open=orders.filter(o=>o.r.status==='OPEN'),days=new Map(),all=[...done,...open];
 let sum=0,gain=0,loss=0,wins=0,worst=null,best=null,peak=0,down=0,k=0;
 const lows=all.map(o=>({o,at:o.r.lowAt})).sort((x,y)=>x.at-y.at),dip=at=>{const s=lowsAt(at);down=Math.max(down,peak-(sum+s))};
 const lowsAt=at=>all.reduce((x,o)=>o.r.entryAt<=at&&(o.r.exitAt===null||o.r.exitAt>=at)?x+o.share*Math.min(0,o.r.low):x,0);
 const until=at=>{while(k<lows.length&&lows[k].at<=at)dip(lows[k++].at)};
 for(const o of done){
  until(o.r.exitAt);const x=o.share*o.r.net;sum+=x;if(x>0){wins++;gain+=x}else loss-=x;
  worst=worst===null?x:Math.min(worst,x);best=best===null?x:Math.max(best,x);peak=Math.max(peak,sum);down=Math.max(down,peak-sum);const y=kstDay(o.r.exitAt);days.set(y,(days.get(y)??0)+x);
 }
 until(Infinity);
 const n=done.length,floating=open.reduce((x,o)=>x+o.share*o.r.net,0),W=v=>v===null?null:v*won,avg=f=>n?done.reduce((x,o)=>x+f(o),0)/n:null;
 return {trades:n,wins,winPct:n?100*wins/n:null,netKRW:W(sum),netPct:sum,avgKRW:n?W(sum/n):null,profitFactor:loss>0?gain/loss:null,downKRW:W(down),worstKRW:W(worst),bestKRW:W(best),worstDayKRW:days.size?W(Math.min(...days.values())):null,
  finals:done.filter(o=>o.r.reason==='FINAL').length,stops:done.filter(o=>o.r.reason==='FINAL'||o.r.reason==='STOP').length,full:done.filter(o=>o.r.fullAt!=null).length,targets:done.filter(o=>['TARGET','TAKE'].includes(o.r.reason)).length,
  avgLev:avg(o=>o.r.lev),feesKRW:W(done.reduce((x,o)=>x+o.share*o.r.fees,0)),fundingKRW:W(done.reduce((x,o)=>x+o.share*o.r.funding,0)),open:open.length,openKRW:W(floating)};
}
/** The judgement written down beforehand, from the closed trades in the order they closed: null while it is still open, else {pass, trades, ...} as of the trade that
 * settled it. What comes later does not change it. */
export function upVerdict(orders){
 const won=UP_RULES.krw/100,R=UP_REVIEW;let sum=0,finals=0,wins=0,n=0;
 for(const o of orders.filter(o=>o.r.status==='CLOSED').sort((x,y)=>x.r.exitAt-y.r.exitAt||(x.id<y.id?-1:1))){
  const x=o.share*o.r.net*won;n++;sum+=x;if(x>0)wins++;if(o.r.reason==='FINAL')finals++;
  const is=(pass,why)=>({pass,why,trades:n,netKRW:sum,finals,winPct:100*wins/n,closedAt:o.r.exitAt});
  if(finals>=R.stopFinals)return is(false,'FINALS');
  if(sum<=-R.stopKRW)return is(false,'LOSS');
  if(n>=R.trades)return sum>0&&finals<=R.maxFinals?is(true,'ENOUGH'):is(false,'NO_GAIN');
 }
 return null;
}

// The ledger.
export const UP_PAPER_FILE='gate-uptrend-paper.json';
/** About ₩9M, as the other ledgers of the Gate page: only for the size of the first part in the order book. */
export const UP_CAPITAL_USD=6751.34;
// LAG: a candle is asked for this long after it closed. SCAN: signals are looked for this long after a five-minute candle closed. FUNDS: how old the funding read may be.
const LAG=2500,BAR=5*MIN,SCAN=UP_RULES.lateMs+10_000,FUNDS=5*MIN;
const ids=Object.keys(UP_ARMS),over=x=>x.r?.status==='CLOSED'||x.r?.status==='EXPIRED',pending=o=>Object.values(o.arms).some(x=>!over(x)),minute=t=>Math.floor(t/MIN)*MIN;
const code=e=>String(e?.code||e?.message||'FAILED').slice(0,60),n=(v,d=0)=>(v>0?'+':v<0?'−':'')+Math.abs(v).toLocaleString('ko-KR',{minimumFractionDigits:d,maximumFractionDigits:d}),man=v=>n(v/1e4,Math.abs(v)<1e5?1:0)+'만 원';

export class GateUptrendPaper{
 constructor({directory,market,signals,closed=null,now=Date.now,log=()=>{},onChange=()=>{},notify=()=>{}}){
  for(const f of ['contracts','klines','funding','depth'])if(typeof market?.[f]!=='function')throw Error('UP_MARKET_REQUIRED');
  if(typeof signals!=='function')throw Error('UP_SIGNALS_REQUIRED');
  // Public reads only: anything else handed in is dropped.
  this.market={contracts:()=>market.contracts(),klines:(s,i,l)=>market.klines(s,i,l),funding:(s,o)=>market.funding(s,o),depth:s=>market.depth(s)};
  Object.assign(this,{signals,closed,now,log,onChange,notify});
  this.file=directory?path.join(directory,UP_PAPER_FILE):null;
  const saved=this.file?readStore(this.file):null;
  if(saved&&(saved.v!==1||!Array.isArray(saved.orders)))throw Error('UP_PAPER_VERSION');
  // Trades of other rules, sizes or costs do not go into the same sums. The file is left as it is.
  if(saved&&saved.signature!==upSignature)throw Error('UP_RULES_CHANGED');
  this.state=saved??{v:1,signature:upSignature,startedAt:now(),orders:[],seen:{},cooldown:{},left:{},btc:null,lastSignalAt:null,lastLookAt:null,review:null};
  this.running={};this.errors={};this.funds=new Map();
  // From this moment on, also when the server is started again before the first signal.
  if(!saved)this.#save();
 }
 #save(){if(!this.file)return;try{fs.mkdirSync(path.dirname(this.file),{recursive:true});atomicWriteStore(this.file,this.state);this.saveError=null}catch(e){this.saveError=code(e);this.log('[GATE_UPTREND] save',this.saveError)}}
 #leave(why){const l=this.state.left;l[why]=(l[why]??0)+1}
 /** New lines of the scan's log -> the signals of the study among them, the larger move first. */
 #collect(){
  const s=this.state,now=this.now(),fresh=[];let found=false;
  for(const m of [s.seen,s.cooldown])for(const [k,t] of Object.entries(m))if(t<now-UP_DAY)delete m[k];
  for(const r of [...this.signals()??[]].filter(Boolean).sort((a,b)=>a.at-b.at||(b.evidence?.movePct||0)-(a.evidence?.movePct||0))){
   const stamp=signalKey(r,now,s.startedAt);if(!stamp||s.seen[stamp.key])continue;
   s.seen[stamp.key]=now;s.lastSignalAt=Math.max(s.lastSignalAt??0,r.at);found=true;
   if(now>=stamp.close+UP_RULES.lateMs){this.#leave('LATE');continue}
   const {record:x,reason}=candidate(r,stamp,{now,bars:null,closed:this.closed});
   if(!x){this.#leave(reason);continue}
   const takes=ids.filter(id=>upAccepts(x,UP_ARMS[id]));
   if(!takes.length){this.#leave(x.trend!=='range'?'COIN_TREND':'BTC_UNKNOWN');continue}
   // One signal a coin an hour, as in the study: the first one stands.
   if(r.at<s.cooldown[x.symbol]){this.#leave('COOLDOWN');continue}
   s.cooldown[x.symbol]=r.at+UP_RULES.cooldownMin*MIN;
   const {symbol,direction,d,score,grade,rank,lev,atr1h,move,reference,close,trend,btcTrend}=x;
   fresh.push({id:x.key,signalAt:r.at,seenAt:now,signal:{symbol,direction,d,score,grade,rank,lev,atr1h,move,reference,close,trend,btcTrend},arms:Object.fromEntries(takes.map(id=>[id,{}]))});
  }
  return {fresh,found};
 }
 /** The decision of each book, once: at what the order book gives for its first part right now, or, when that cannot be read, at the open of the next minute. An
  * order that waits counts from the next whole minute, so that no price of before it is taken for a fill. */
 async #decide(o){
  let b=null,mult=null;
  if(Object.keys(o.arms).some(id=>UP_ARMS[id].entry!=='limit'))try{
   mult=Number((await this.market.contracts()).get(o.signal.symbol)?.contractSizeBase)||null;b=await this.market.depth(o.signal.symbol);
  }catch(e){o.bookFault=code(e)}
  const at=this.now(),mid=Number(b?.mid)>0?Number(b.mid):null,levels=b?.ok?(o.signal.d>0?b.levels?.asks:b.levels?.bids):null;o.decidedAt=at;if(mid)o.mid=mid;
  for(const [id,x] of Object.entries(o.arms)){
   const a=UP_ARMS[id],usd=UP_CAPITAL_USD*upShare(o.signal,a)/100*Math.min(o.signal.lev,a.cap)*a.steps[0]/a.steps.reduce((p,q)=>p+q,0);
   const price=a.entry!=='limit'&&levels&&mult&&mid?deepBookPrice(levels,usd/(mid*mult)):null;
   Object.assign(x,price>0?{t:minute(at),price}:{t:minute(at)+MIN,price:null},{r:{status:'WAIT'}});
  }
 }
 async #funding(symbol,fresh){
  const have=this.funds.get(symbol);if(have&&!fresh&&this.now()-have.at<FUNDS)return have.list;
  try{const list=await this.market.funding(symbol,{limit:100});this.funds.set(symbol,{at:this.now(),list});return list}catch(e){this.log('[GATE_UPTREND] funding',symbol,code(e));return have?.list??null}
 }
 async #look(){
  const now=this.now()-LAG,memo=new Map(),live=this.state.orders.filter(pending);
  for(const o of live)try{
   const {symbol}=o.signal,from=Math.min(...Object.values(o.arms).map(x=>x.t)),want=Math.ceil((this.now()-from)/MIN)+2;
   if(!(memo.get(symbol)?.want>=want)){
    const rows=await this.market.klines(symbol,'1m',Math.min(2000,want));
    // The venue gives a good day of these candles at most: without the first ones nothing can be said about the trade.
    if(want>2000&&!(rows[0]?.[0]<=from))throw Error('CANDLES_GONE');
    memo.set(symbol,{want,rows});
   }
   const {rows}=memo.get(symbol);
   for(const [id,x] of Object.entries(o.arms)){
    if(over(x))continue;
    const ask=funding=>upTrade(UP_ARMS[id],{signal:o.signal,t:x.t,price:x.price,rows:upRows(rows,x.t,now),funding});let r=ask(null);
    if(!r)throw Error('NOT_WORKED_OUT');
    if(r.entryAt!=null&&Math.floor((r.exitAt??now)/UP_HOUR)>Math.floor(r.entryAt/UP_HOUR)){const list=await this.#funding(symbol,r.status==='CLOSED');if(list)r=ask(list);else r.fundingGuess=true}
    x.r=r;
   }
   delete o.fault;
  }catch(e){
   o.fault=code(e);this.log('[GATE_UPTREND]',o.signal.symbol,o.fault);
   // A coin that cannot be read at all must not be asked for for ever. A trade that was open is kept, at its last price, and marked.
   if(this.now()>o.signal.close+UP_DAY)for(const x of Object.values(o.arms))if(!over(x))x.r=x.r?.status==='OPEN'?{...x.r,status:'CLOSED',exitAt:x.r.asOf,reason:'LOST'}:{status:'EXPIRED',t:x.t,exitAt:x.t,unread:true};
   if(o.fault==='HTTP_429')break;
  }
 }
 #books(){
  const orders=this.state.orders;
  return Object.fromEntries(ids.map(id=>{
   const list=orders.filter(o=>o.arms[id]?.t).map(o=>({id:o.id,signal:o.signal,r:{...o.arms[id].r,t:o.arms[id].t}})),verdict=upBook(list,UP_ARMS[id]),taken=list.filter(o=>verdict.get(o.id)?.why===null).map(o=>({...o,share:verdict.get(o.id).share}));
   return [id,{verdict,taken,signals:list.length,expired:list.filter(o=>o.r.status==='EXPIRED').length,stats:upStats(taken)}];
  }));
 }
 /** Judged once, by what was written down before the first trade, and said once: until it has gone out (notify answers true), for three days at most. */
 #review(){
  const s=this.state;
  if(!s.review){
   const books=this.#books(),v=upVerdict(books[UP_MAIN].taken);if(!v)return;
   const pick=id=>{const x=books[id].stats;return {trades:x.trades,netKRW:x.netKRW,winPct:x.winPct,finals:x.finals}};
   s.review={at:this.now(),...v,beside:{rest:pick('rest'),now:pick('now')}};
  }
  const v=s.review;if(v.toldAt||this.telling||this.now()-v.at>3*UP_DAY)return;
  const beside=[['같은 신호, 2% 아래 지정가',v.beside?.rest],['같은 신호, 지금 실계좌 규칙',v.beside?.now]].filter(([,x])=>x?.trades).map(([name,x])=>`\n${name}: ${x.trades}건 · ${man(x.netKRW)}`).join('');
  const text=`📋 [상승장 단타 · 가상] 미리 정한 기준으로 판정했습니다 (실제 주문 아님)\n끝난 거래 ${v.trades}건 · 승률 ${v.winPct.toFixed(0)}% · 합계 ${man(v.netKRW)} · 네 번 다 산 뒤 손절 ${v.finals}번${beside}\n${v.pass?'합격: 실계좌에 작은 금액으로 넣을지 검토할 때입니다':`불합격: ${{FINALS:`큰 손절이 ${UP_REVIEW.stopFinals}번 나왔습니다`,LOSS:'누적 손실이 100만 원을 넘었습니다',NO_GAIN:'이익이 남지 않았거나 큰 손절이 많았습니다'}[v.why]??''}. 실계좌에는 넣지 않는 것이 맞습니다`}`;
  this.telling=true;void Promise.resolve().then(()=>this.notify(text)).then(ok=>{if(ok===true){v.toldAt=this.now();this.#save()}}).catch(()=>{}).finally(()=>{this.telling=false});
 }
 /** Every two seconds. Signals are taken as soon as the scan writes them down, whatever the candles of the open trades are doing: neither waits for the other.
  * One run of each at a time. Never throws. */
 async tick(){
  const once=(name,run)=>this.running[name]??=run().then(done=>{this.errors[name]=null;return done},e=>{this.errors[name]=code(e);this.log('[GATE_UPTREND]',name,this.errors[name]);return false}).finally(()=>{this.running[name]=null});
  return (await Promise.all([once('enter',()=>this.#enter()),once('follow',()=>this.#follow())])).some(Boolean);
 }
 async #enter(){
  const s=this.state;if(this.now()%BAR>=SCAN)return false;
  const {fresh,found}=this.#collect();
  for(const o of fresh){await this.#decide(o);s.orders.push(o)}
  if(found)this.#save();
  if(fresh.length)this.#changed();
  return found;
 }
 async #follow(){
  const s=this.state,now=this.now(),four=Math.floor((now-20_000)/UP_4H)*UP_4H,due=minute(now-LAG)>(this.looked??0);
  if(due&&s.orders.some(pending)){
   const sign=()=>s.orders.map(o=>ids.map(id=>o.arms[id]?.r.status[0]??'-').join('')).join(),was=sign();
   this.looked=minute(now-LAG);await this.#look();s.lastLookAt=now;this.#review();this.#save();if(sign()!==was)this.#changed();
  }else if(s.review&&!s.review.toldAt)this.#review();
  // The trend of BTC now, for the page. What a signal is counted by is the scan's own reading, written down with it.
  if(s.btc?.bar!==four&&!(now-(this.btcTriedAt??0)<2*MIN)){
   this.btcTriedAt=now;const rows=await this.market.klines('BTCUSDT','4h',302);if(!rows.some(r=>r[0]===four-UP_4H))throw Error('4H_NOT_READY');
   s.btc={bar:four,trend:deepTrend(rows,four),at:now};this.#save();return true;
  }
  return due;
 }
 #changed(){try{this.onChange()}catch{}}
 /** What the page and the report show. */
 status({recent=60}={}){
  const s=this.state,books=this.#books(),bp=o=>{const x=o.arms[UP_MAIN]??o.arms.other;return x?.price?o.signal.d*(x.price/o.signal.reference-1)*1e4:null},mean=l=>l.length?l.reduce((a,b)=>a+b,0)/l.length:null,priced=s.orders.map(bp).filter(v=>v!==null);
  const row=(id,o)=>{const x=o.arms[id],v=books[id].verdict.get(o.id),{fills,...r}=x.r,won=v?.share*UP_RULES.krw/100;
   return {id:o.id,symbol:o.signal.symbol,direction:o.signal.direction,at:o.signal.close,score:o.signal.score,rank:o.signal.rank,btc:o.signal.btcTrend,delayMs:o.decidedAt-o.signal.close,book:x.price!==null,why:v?.why??null,marginKRW:won||null,netKRW:won&&r.net!==undefined?won*r.net:null,...r,...(o.fault?{fault:o.fault}:{})}};
  const list=(id,st)=>s.orders.filter(o=>o.arms[id]?.r?.status===st).sort((a,b)=>(b.arms[id].r.exitAt??b.arms[id].t)-(a.arms[id].r.exitAt??a.arms[id].t)).slice(0,recent).map(o=>row(id,o));
  const arm=id=>{const {verdict,taken,...b}=books[id],a=UP_ARMS[id],why={};for(const v of verdict.values())if(v.why)why[v.why]=(why[v.why]??0)+1;
   return {label:a.label,btc:a.btc,...b,taken:taken.filter(o=>o.r.status!=='EXPIRED').length,why,waiting:list(id,'WAIT'),open:list(id,'OPEN'),closed:list(id,'CLOSED')}};
  return {ok:true,startedAt:s.startedAt,signature:s.signature,capitalKRW:UP_RULES.krw,coinKRW:UP_RULES.krw*upShare({d:1,score:UP_RULES.minScore,rank:1},UP_ARMS[UP_MAIN])/100,rules:{steps:UP_ARMS[UP_MAIN].steps,takePct:UP_ARMS[UP_MAIN].take,maxOpen:UP_ARMS[UP_MAIN].maxOpen,...UP_RULES},costs:UP_COSTS,review:{...UP_REVIEW,result:s.review??null},btc:s.btc,
   lastSignalAt:s.lastSignalAt,lastLookAt:s.lastLookAt,error:this.errors.enter??this.errors.follow??this.saveError??null,left:s.left,entry:{signals:s.orders.length,delayMs:mean(s.orders.map(o=>o.decidedAt-o.signal.close)),scanMs:mean(s.orders.map(o=>o.signalAt-o.signal.close)),priced:priced.length,driftBp:mean(priced)},
   main:UP_MAIN,arms:Object.fromEntries(ids.map(id=>[id,arm(id)]))};
 }
}
