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
const minute=t=>Math.floor(t/MIN)*MIN;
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
/** How the candles are read and how the judgement is made, by number. Not part of the signature: a correction there does not end the record, but the ledger notes since when it holds.
 * candles 2, judgement 2 (2026-12-29, after CO's check): no price is put in place of a missing one, a trade that cannot be worked out counts nowhere, all that ends in one minute counts together.
 * candles 3, judgement 3 (2026-12-30, after CO's second one): a minute counts as looked at only once its candle is in, a shorter answer never takes the place of a longer one, a trade is over only with the
 * venue's own funding, all that ends in one minute is settled before the day's loss is looked at, and with a trade that nobody knows the end of there is neither a pass nor a fail at the last count. */
export const UP_METHOD=Object.freeze({candles:3,judgement:3});
/** The orders of a book again with other money in them. rest puts in 12, 16 or 20 % by the score, as it did in the study, the book that is judged always 16 (shorts 8 there and 6 to 11.2 here):
 * with the same money the two differ in how they trade alone. Worked out from rest's own orders, so nothing more is recorded. */
export const UP_VIEWS=Object.freeze({restFlat:Object.freeze({of:'rest',label:'2% 아래 지정가, 금액 고정',arm:Object.freeze({...UP_ARMS.rest,flat:true})})});
/** The longest a signal can take from its decision to its end, with ten minutes to spare. SEEK: a trade whose candles do not come in is looked for this long; Gate.io keeps 10,000 minutes. */
export const UP_SPAN=(Math.max(...Object.values(UP_ARMS).map(a=>(a.entry==='limit'?a.patience:0)+a.hold))+10)*MIN,UP_SEEK=6*UP_DAY;
/** Changes whenever a rule, a size or a cost does: a ledger that was begun under other rules is not gone on with. */
export const upSignature=createHash('sha256').update(JSON.stringify({arms:Object.fromEntries(Object.entries(UP_ARMS).map(([id,{label,...a}])=>[id,a])),UP_RULES,UP_COSTS,
 fees:['maker','tradeThrough','funding','extra'].map(k=>feeModel[k])})).digest('hex').slice(0,16);

/** A signal as the study's functions read it. reference: the close of its candle. */
const windowOf=s=>({symbol:s.symbol,direction:s.direction,d:s.d,score:s.score,lev:s.lev,atr:s.atr1h,movePct:s.move,entry:s.reference,entryAt:s.close,x:{trend:s.trend},btc:{trend:s.btcTrend}});
/** Does this book take the signal? A coin or BTC without a known trend is taken by none. */
export const upAccepts=(s,a)=>signalPass(windowOf(s),a)&&(a.btc==='up'?s.btcTrend==='up':['range','down'].includes(s.btcTrend));
/** What a book would put into the signal, in % of the account, if all of the account were free. */
export const upShare=(s,a)=>allocation(windowOf(s),a)*(s.rank===null||s.rank>UP_RULES.tailRank?UP_RULES.tailScale:1);

/** One-minute candles [t,o,h,l,c] from `from` on, closed by `now`, up to the first one that is missing. Gate.io sends one for every minute, also for one without a trade, at the last price (2026-12-29:
 * 400,000 minutes of 200 coins, none missing). So of a minute that is not there we know nothing, and what comes after it waits until it has come in: no price is put in its place. */
export function upRows(list,from,now,ms=MIN){
 const out=[];
 for(const r of list??[]){
  const at=from+out.length*ms;if(!(r?.[0]>=at)||r[0]+ms>now)continue;
  if(r[0]>at||![r[1],r[2],r[3],r[4]].every(x=>Number(x)>0))break;
  out.push([at,Number(r[1]),Number(r[2]),Number(r[3]),Number(r[4])]);
 }
 return out;
}
/**
 * One trade as of its candles. t: the minute of the decision, a whole one. price: what the order book gave for the first part at that moment (the first minute
 * then counts what it reached in our favour only by its close, for part of it had passed before the entry); null: bought at the open of `t` at the usual cost.
 * funding: [{t,rate}] of the venue, null: 0.01 % every eight hours as in the study. All amounts are shares of the money set aside for the coin.
 * {status: WAIT | OPEN | CLOSED | EXPIRED, ...}; null when the signal cannot be worked out at all. asOf: the end of the last candle that has come in for it, `t` while there is none: the price of the
 * book tells what was paid, and nothing of the minute after it. early: the first part was bought at the
 * book's price and the second one in the same minute, whose low may have been from before that. An order has expired once every minute of its wait has been looked at.
 */
export function upTrade(a,{signal,t,price=null,rows,funding=null,ms=MIN,costs=UP_COSTS}){
 const w=windowOf(signal),d=w.d,limit=a.entry==='limit',until=limit?t+a.patience*MIN:null,seen=rows?.length?rows.at(-1)[0]+ms:t;
 let list=rows??[];
 if(!limit&&price>0){
  const q=price/(1+d*costs.entry/1e4),r=list[0]?.[0]===t?list[0]:[t,q,q,q,q],c=r[4];
  list=[[t,q,d>0?Math.max(q,c):Math.max(q,r[2],c),d>0?Math.min(q,r[3],c):Math.min(q,c),c],...list.slice(1)];
 }
 if(!list.length)return {status:'WAIT',t,until};
 if(list[0][0]!==t)return null;
 const r=trade({w,t,i:0,rows:list,ms},a,{costs,trace:true});if(!r)return null;
 const end=list.at(-1)[0]+ms;
 if(!r.filled)return end<until?{status:'WAIT',t,until,asOf:end}:{status:'EXPIRED',t,exitAt:r.exitAt};
 // Money in at each moment, the deepest point on the way, and the venue's own funding in place of the study's.
 const fills=[];let low=Math.min(0,r.net),lowAt=r.exitAt,n=0;
 if(!limit)fills.push([t,a.steps[0]/a.steps.reduce((x,y)=>x+y,0)]);
 for(const [at,net,margin,filled] of r.timeline){if(filled>n){n=filled;if(margin!==fills.at(-1)?.[1])fills.push([at,margin])}if(net<low){low=net;lowAt=at}}
 if(r.held!==fills.at(-1)?.[1])fills.push([r.exitAt,r.held]);
 const open=r.reason==='TRUNCATED',real=funding===null?r.funding:funding.filter(f=>f.t>r.entryAt&&f.t<=r.exitAt).reduce((x,f)=>x+d*f.rate*r.lev*(fills.findLast(m=>m[0]<=f.t)?.[1]??0),0),net=r.net+r.funding-real;
 const out={status:open?'OPEN':'CLOSED',t,entryAt:r.entryAt,entryPx:r.entryPx,lev:r.lev,filled:r.filled,addAt:r.addAt,fullAt:r.fullAt,exitAt:open?null:r.exitAt,reason:open?null:r.reason,held:r.held,net,fees:r.fees,funding:real,impact:r.impact,turnover:r.turnover,low,lowAt,fills,...(!limit&&price>0&&r.addAt!==null&&r.addAt<t+ms?{early:true}:{})};
 if(open){
  // The average price paid, from what was paid and what the coins would fetch at the last price.
  const mark=list.at(-1)[4],qty=(r.turnover-r.held*r.lev)/(mark*(1-d*costs.exit/1e4)),avg=r.held*r.lev/qty,take=a.target?a.target(w,r.filled):a.take;
  Object.assign(out,{asOf:seen,mark,avg,target:ladderTpPrice({direction:w.direction,avg,tpNetPct:take}),endAt:Math.min(r.entryAt+a.hold*MIN,r.fullAt===null?Infinity:r.fullAt+a.full*MIN)});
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
  // One that has not been worked out to its end has ended by then all the same.
  const ends=x=>minute(x.r.status==='UNKNOWN'?x.r.t+UP_SPAN:x.r.exitAt??x.r.t+UP_SPAN);
  for(;;){
   const at=Math.min(...held.map(ends));if(!(at<t))return;
   // All that ends in one minute first, then the day's loss once, as in the study's book: nobody knows which of them was first.
   let y=null;
   for(let i=0;i<held.length;)if(ends(held[i])!==at)i++;else{
    const {signal:s,r,share}=held.splice(i,1)[0];if(r.status!=='CLOSED')continue;
    const p=share*r.net;y=dayOf(r.exitAt);y.net+=p;sum+=p;
    if(p<0){y.losses.set(s.symbol,(y.losses.get(s.symbol)??0)+1);cooldown.set(s.symbol,r.exitAt+120*MIN)}
   }
   if(y){y.peak=Math.max(y.peak,100+sum);if(y.net<=-a.daily*y.peak/100)y.locked=true}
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
  unknown:orders.filter(o=>o.r.status==='UNKNOWN').length,early:done.filter(o=>o.r.early).length,avgLev:avg(o=>o.r.lev),feesKRW:W(done.reduce((x,o)=>x+o.share*o.r.fees,0)),fundingKRW:W(done.reduce((x,o)=>x+o.share*o.r.funding,0)),open:open.length,openKRW:W(floating)};
}
/** The judgement written down beforehand, from the closed trades in the order they closed: null while it is still open, else {pass, trades, ...} as of the minute that
 * settled it. What comes later does not change it. What closed in one minute counts together, for nobody knows which was first. Nothing is said as long as a trade of before
 * that minute has not been worked out up to it. One that never could be counts in no sum. Had it lost, the trial might have ended there and then, or the day, the coin and the
 * places after it might have been others (CO, 2026-12-30), so at the last count there is neither a pass nor a fail with one: `pass` is null (UNSURE), said once like the
 * others. One that was seen open for longer than that minute changes nothing of what was before it. A trial that the known trades alone have ended has ended. */
export function upVerdict(orders){
 const won=UP_RULES.krw/100,R=UP_REVIEW,live=orders.filter(o=>o.r.status==='OPEN'||o.r.status==='WAIT'),blind=orders.filter(o=>o.r.status==='UNKNOWN'),dark=at=>o=>o.r.t<at&&!(o.r.asOf>=at),minutes=new Map();let sum=0,finals=0,wins=0,n=0;
 for(const o of orders)if(o.r.status==='CLOSED'){const at=minute(o.r.exitAt)+MIN;(minutes.get(at)??minutes.set(at,[]).get(at)).push(o)}
 for(const at of [...minutes.keys()].sort((a,b)=>a-b)){
  if(live.some(dark(at)))return null;
  for(const o of minutes.get(at)){const x=o.share*o.r.net*won;n++;sum+=x;if(x>0)wins++;if(o.r.reason==='FINAL')finals++}
  const unknown=blind.filter(dark(at)).length,is=(pass,why)=>({pass,why,trades:n,netKRW:sum,finals,unknown,winPct:100*wins/n,closedAt:at-1});
  if(finals>=R.stopFinals)return is(false,'FINALS');
  if(sum<=-R.stopKRW)return is(false,'LOSS');
  if(n>=R.trades)return unknown?is(null,'UNSURE'):sum>0&&finals<=R.maxFinals?is(true,'ENOUGH'):is(false,'NO_GAIN');
 }
 return null;
}

// The ledger.
export const UP_PAPER_FILE='gate-uptrend-paper.json';
/** About ₩9M, as the other ledgers of the Gate page: only for the size of the first part in the order book. */
export const UP_CAPITAL_USD=6751.34;
// LAG: a candle is asked for this long after it closed. SCAN: signals are looked for this long after a five-minute candle closed. FUNDS: how old the funding read may be.
const LAG=2500,BAR=5*MIN,SCAN=UP_RULES.lateMs+10_000,FUNDS=5*MIN;
const ids=Object.keys(UP_ARMS),over=x=>['CLOSED','EXPIRED','UNKNOWN'].includes(x.r?.status),pending=o=>Boolean(o.decidedAt)&&Object.values(o.arms).some(x=>!over(x));
const code=e=>String(e?.code||e?.message||'FAILED').slice(0,60),n=(v,d=0)=>(v>0?'+':v<0?'−':'')+Math.abs(v).toLocaleString('ko-KR',{minimumFractionDigits:d,maximumFractionDigits:d}),man=v=>n(v/1e4,Math.abs(v)<1e5?1:0)+'만 원';

const VERDICT_WHY={FINALS:`큰 손절이 ${UP_REVIEW.stopFinals}번 나왔습니다`,LOSS:'누적 손실이 100만 원을 넘었습니다',NO_GAIN:'이익이 남지 않았거나 큰 손절이 많았습니다'};
const verdictText=v=>`${v.pass===null?'판정 보류':v.pass?'충족':'불합격'} · ${v.trades}건 · 합계 ${man(v.netKRW)} · 큰 손절 ${v.finals}번`;

export class GateUptrendPaper{
 constructor({directory,market,signals,closed=null,now=Date.now,log=()=>{},onChange=()=>{},notify=()=>{}}){
  for(const f of ['contracts','klines','funding','depth'])if(typeof market?.[f]!=='function')throw Error('UP_MARKET_REQUIRED');
  if(typeof signals!=='function')throw Error('UP_SIGNALS_REQUIRED');
  // Public reads only: anything else handed in is dropped.
  this.market={contracts:()=>market.contracts(),klines:(s,i,l,o)=>market.klines(s,i,l,o),funding:(s,o)=>market.funding(s,o),depth:s=>market.depth(s)};
  Object.assign(this,{signals,closed,now,log,onChange,notify});
  this.file=directory?path.join(directory,UP_PAPER_FILE):null;
  const saved=this.file?readStore(this.file):null;
  if(saved&&(saved.v!==1||!Array.isArray(saved.orders)))throw Error('UP_PAPER_VERSION');
  // Trades of other rules, sizes or costs do not go into the same sums. The file is left as it is.
  if(saved&&saved.signature!==upSignature)throw Error('UP_RULES_CHANGED');
  this.state=saved??{v:1,signature:upSignature,startedAt:now(),orders:[],seen:{},cooldown:{},left:{},btc:null,lastSignalAt:null,lastLookAt:null,review:null,methods:[]};
  // A record of before the methods had a number was begun with the first ones.
  const known=this.state.methods??=[{candles:1,judgement:1,since:saved.startedAt}],last=known.at(-1);if(!last||last.candles!==UP_METHOD.candles||last.judgement!==UP_METHOD.judgement)known.push({...UP_METHOD,since:now()});
  for(const o of this.state.orders){
   // What the first methods closed at the last price seen, or took for an order that was not filled, is looked for again as long as it can be.
   for(const x of Object.values(o.arms))if(x.r?.reason==='LOST'||x.r?.unread)x.r={status:'WAIT'};
   // Written down, and the server stopped before the book had answered: that book is gone, so it counts from the open of the next minute, as when a book cannot be read.
   if(!o.decidedAt){o.bookFault='RESTART';this.#enterAt(o,o.seenAt)}
  }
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
 #enterAt(o,at,priceOf=()=>null){
  o.decidedAt=at;
  for(const [id,x] of Object.entries(o.arms)){const price=priceOf(UP_ARMS[id]);Object.assign(x,price>0?{t:minute(at),price}:{t:minute(at)+MIN,price:null},{r:{status:'WAIT'}})}
 }
 async #decide(o){
  let b=null,mult=null;
  if(Object.keys(o.arms).some(id=>UP_ARMS[id].entry!=='limit'))try{
   mult=Number((await this.market.contracts()).get(o.signal.symbol)?.contractSizeBase)||null;b=await this.market.depth(o.signal.symbol);
  }catch(e){o.bookFault=code(e)}
  const at=this.now(),mid=Number(b?.mid)>0?Number(b.mid):null,levels=b?.ok?(o.signal.d>0?b.levels?.asks:b.levels?.bids):null;if(mid)o.mid=mid;
  this.#enterAt(o,at,a=>a.entry!=='limit'&&levels&&mult&&mid?deepBookPrice(levels,UP_CAPITAL_USD*upShare(o.signal,a)/100*Math.min(o.signal.lev,a.cap)*a.steps[0]/a.steps.reduce((p,q)=>p+q,0)/(mid*mult)):null);
 }
 async #funding(symbol,fresh){
  const have=this.funds.get(symbol);if(have&&!fresh&&this.now()-have.at<FUNDS)return have.list;
  try{const list=await this.market.funding(symbol,{limit:100});this.funds.set(symbol,{at:this.now(),list});return list}
  catch(e){this.log('[GATE_UPTREND] funding',symbol,code(e));if(code(e)==='HTTP_429')throw e;return fresh?null:have?.list??null}
 }
 async #look(){
  const now=this.now()-LAG,memo=new Map(),live=this.state.orders.filter(o=>pending(o)&&!(this.now()<o.againAt));
  for(const o of live)try{
   // As many candles as the trade can take, those of its own time: a server that was off for days works it out all the same.
   const {symbol}=o.signal,from=Math.min(...Object.values(o.arms).map(x=>x.t)),end=Math.min(this.now(),from+UP_SPAN),old=end<this.now(),key=symbol+(old?' '+end:''),want=Math.ceil((end-from)/MIN)+2;
   if(!(memo.get(key)?.want>=want))memo.set(key,{want,rows:await this.market.klines(symbol,'1m',want,old?{to:end}:{})});
   const {rows}=memo.get(key);let lack=null;
   for(const [id,x] of Object.entries(o.arms)){
    if(over(x))continue;
    const own=upRows(rows,x.t,now),reach=own.length?own.at(-1)[0]+MIN:x.t,ask=funding=>upTrade(UP_ARMS[id],{signal:o.signal,t:x.t,price:x.price,rows:own,funding});
    // An answer that reaches less far than an earlier one says nothing new, not even that the trade is over.
    if(reach<(x.r?.asOf??0)){lack??='CANDLES_MISSING';continue}
    let r=ask(null);if(!r)throw Error('NOT_WORKED_OUT');
    if(!over({r})&&!(reach>=now-5*MIN))lack??='CANDLES_MISSING';
    if(r.entryAt!=null&&Math.floor((r.exitAt??now)/UP_HOUR)>Math.floor(r.entryAt/UP_HOUR)){
     const list=await this.#funding(symbol,r.status==='CLOSED');
     // What is over is not looked at again, so it is over only with the venue's own funding, or once that cannot be had any more.
     if(list)r=ask(list);else if(r.status==='CLOSED'&&!(this.now()>o.signal.close+UP_SEEK)){lack??='FUNDING_MISSING';continue}else r.fundingGuess=true;
    }
    // The candles say now that it had ended in a minute that they had said it was still open after: they have been corrected.
    if(over({r})&&r.exitAt<x.r?.asOf)r.revised=true;
    x.r=r;
   }
   if(lack)throw Error(lack);
   delete o.fault;delete o.tries;delete o.againAt;
  }catch(e){
   o.fault=code(e);o.tries=(o.tries??0)+1;if(o.tries>=10)o.againAt=this.now()+10*MIN;this.log('[GATE_UPTREND]',o.signal.symbol,o.fault);
   // It is asked for as long as the venue still has the candles. After that nobody knows what became of the trade, and it is kept as that: neither closed nor an order that was not filled.
   if(this.now()>o.signal.close+UP_SEEK)for(const x of Object.values(o.arms))if(!over(x))x.r={...x.r,status:'UNKNOWN',was:x.r?.status??'WAIT',exitAt:x.r?.asOf??x.t,reason:'UNKNOWN'};
   // Asked too often: the others wait for the next minute, and so does the trend of BTC.
   if(o.fault==='HTTP_429'){this.quietTill=this.now()+MIN;break}
  }
 }
 #books(){
  const orders=this.state.orders,book=(of,a)=>{
   const list=orders.filter(o=>o.arms[of]?.t).map(o=>({id:o.id,signal:o.signal,r:{...o.arms[of].r,t:o.arms[of].t}})),verdict=upBook(list,a),taken=list.filter(o=>verdict.get(o.id)?.why===null).map(o=>({...o,share:verdict.get(o.id).share}));
   return {verdict,taken,signals:list.length,expired:list.filter(o=>o.r.status==='EXPIRED').length,stats:upStats(taken)};
  };
  return Object.fromEntries([...ids.map(id=>[id,book(id,UP_ARMS[id])]),...Object.entries(UP_VIEWS).map(([id,v])=>[id,book(v.of,v.arm)])]);
 }
 /** Judged once, by what was written down before the first trade, and said once: until it has gone out (notify answers true), for three days at most. What has been said stands.
  * Should the same record come to something else later, because the venue has corrected its candles, that is noted beside it for good and said once too: never over it, and never in silence. */
 #review(){
  const s=this.state,books=this.#books(),v=upVerdict(books[UP_MAIN].taken),pick=id=>{const x=books[id].stats;return {trades:x.trades,netKRW:x.netKRW,winPct:x.winPct,finals:x.finals}};
  if(!s.review){if(!v)return;s.review={at:this.now(),...v,beside:{rest:pick('rest'),now:pick('now')}}}
  else if(v&&!s.review.differs&&(v.pass!==s.review.pass||v.why!==s.review.why))s.review.differs={at:this.now(),...v};
  // The way of counting that it was last held against. Too early to say by this one: asked again.
  if(v)s.review.by=UP_METHOD.judgement;
  const r=s.review,d=r.differs,say=(x,text)=>{
   if(this.telling||this.now()-x.at>3*UP_DAY)return;
   this.telling=true;void Promise.resolve().then(()=>this.notify(text)).then(ok=>{if(ok===true){x.toldAt=this.now();this.#save()}}).catch(()=>{}).finally(()=>{this.telling=false});
  };
  if(!r.toldAt){
   const beside=[['같은 신호, 2% 아래 지정가',r.beside?.rest],['같은 신호, 지금 실계좌 규칙',r.beside?.now]].filter(([,x])=>x?.trades).map(([name,x])=>`\n${name}: ${x.trades}건 · ${man(x.netKRW)}`).join('');
   say(r,`📋 [상승장 단타 · 가상] 미리 정한 기준에 따른 결과입니다 (실제 주문 아님)\n끝난 거래 ${r.trades}건 · 승률 ${r.winPct.toFixed(0)}% · 합계 ${man(r.netKRW)} · 네 번 다 산 뒤 손절 ${r.finals}번${r.unknown?`\n결과를 확인하지 못한 거래 ${r.unknown}건은 합계에서 뺐습니다`:''}${beside}\n${r.pass===null?'판정 보류: 결과를 확인하지 못한 거래가 손실이었다면 중간에 끝났거나 뒤의 거래가 달라졌을 수 있어, 합격도 불합격도 아닙니다':r.pass?'1차 관찰 기준을 충족했습니다. 자료 누락과 급락 손실을 더 확인한 뒤 다음 단계를 판단합니다. 이것만으로 실계좌에 넣을 근거는 되지 않습니다':`불합격: ${VERDICT_WHY[r.why]??''}. 실계좌에는 넣지 않는 것이 맞습니다`}`);
  }else if(d&&!d.toldAt)say(d,`⚠️ [상승장 단타 · 가상] 앞서 알려 드린 판정을 그대로 쓰지 마십시오 (실제 주문 아님)\n그 뒤 바뀐 가격 자료나 고친 계산 방법으로 다시 계산하면 결과가 다릅니다\n그때: ${verdictText(r)}\n지금: ${verdictText(d)}`);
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
  // Written down before the book is asked, so that a restart in between loses none of them.
  s.orders.push(...fresh);if(found)this.#save();
  // Each decision is written down before the next book is asked: the price a signal was given stands whatever happens to the one after it.
  for(const o of fresh){await this.#decide(o);this.#save()}
  if(fresh.length)this.#changed();
  return found;
 }
 async #follow(){
  const s=this.state,now=this.now(),four=Math.floor((now-20_000)/UP_4H)*UP_4H,due=minute(now-LAG)>(this.looked??0);
  if(due&&s.orders.some(pending)){
   const sign=()=>s.orders.map(o=>ids.map(id=>o.arms[id]?.r?.status[0]??'-').join('')).join(),was=sign();
   this.looked=minute(now-LAG);await this.#look();s.lastLookAt=now;this.#review();this.#save();if(sign()!==was)this.#changed();
  }else if(s.review&&(due&&s.review.by!==UP_METHOD.judgement||!(s.review.differs??s.review).toldAt)){
   // A judgement of an earlier way of counting is worked out by the present one too, also when no trade is left to be followed. What comes of it is saved before it is told.
   const by=s.review.by;this.looked=minute(now-LAG);this.#review();if(s.review.by!==by)this.#save();
  }
  // The trend of BTC now, for the page. What a signal is counted by is the scan's own reading, written down with it.
  if(s.btc?.bar!==four&&!(now-(this.btcTriedAt??0)<2*MIN)&&!(now<this.quietTill)){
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
   return {label:a.label,btc:a.btc,...b,taken:taken.filter(o=>o.r.status!=='EXPIRED').length,why,waiting:list(id,'WAIT'),open:list(id,'OPEN'),closed:list(id,'CLOSED'),unknown:list(id,'UNKNOWN')}};
  return {ok:true,startedAt:s.startedAt,rulesId:s.signature,capitalKRW:UP_RULES.krw,coinKRW:UP_RULES.krw*upShare({d:1,score:UP_RULES.minScore,rank:1},UP_ARMS[UP_MAIN])/100,rules:{steps:UP_ARMS[UP_MAIN].steps,takePct:UP_ARMS[UP_MAIN].take,maxOpen:UP_ARMS[UP_MAIN].maxOpen,...UP_RULES},costs:UP_COSTS,review:{...UP_REVIEW,result:s.review??null},btc:s.btc,
   lastSignalAt:s.lastSignalAt,lastLookAt:s.lastLookAt,error:this.errors.enter??this.errors.follow??this.saveError??null,left:s.left,entry:{signals:s.orders.length,delayMs:mean(s.orders.filter(o=>o.decidedAt).map(o=>o.decidedAt-o.signal.close)),scanMs:mean(s.orders.map(o=>o.signalAt-o.signal.close)),priced:priced.length,driftBp:mean(priced)},
   methods:s.methods,main:UP_MAIN,arms:Object.fromEntries(ids.map(id=>[id,arm(id)])),views:Object.fromEntries(Object.entries(UP_VIEWS).map(([id,v])=>{const {verdict,taken,...b}=books[id];return [id,{label:v.label,of:v.of,...b,taken:taken.filter(o=>o.r.status!=='EXPIRED').length}]}))};
 }
}
