// 점수 롱·숏 · 가상 장부 (rules and figures gate_rank.mjs, prices gate_rank_feed.mjs, research/scalp27b). Public data only: no key, no account, no order client,
// and nothing of the real account reads this ledger.
//
// Every fourth hour the 100 most traded coins are ranked by the score. The twelve best are held long and the twelve worst short; a coin is let go when it has
// fallen out of the first 45 of its side. Five minutes after the hour, as in the study, everything is filled at what the real order book gives. Two books go by the same scores: one sells
// at +10 %, the other has no such target. Both have a stop 30 % away. What the study had to assume is written down with every trade: the book at the fill for the size and for a
// quarter of it, the funding that was really settled, how long the coin has been listed and whether the same coin was stopped before. Off: GATE_RANK=off.
import fs from 'node:fs';
import path from 'node:path';
import {atomicWriteStore,readStore} from './persistence.mjs';
import {RANK_BAR,RANK_EPOCH,RANK_HOUR,RANK_UNIVERSE,rankModel,rankScores,rankTime} from './gate_rank.mjs';
import {eachOf} from './gate_rank_feed.mjs';

export const RANK_PAPER_FILE='gate-rank-paper.json';
/** About ₩9M, as the other ledgers of the Gate page: half of it long and half of it short. */
export const RANK_CAPITAL_USD=6751.34;
const MIN=60_000,DAY=86_400_000;
/** every, offset: rounds at 02, 06, 10 … UTC (11, 15, 19 … KST), away from the full 4h candles at which the other strategies read. slots: a side. reach: how deep into the ranking an
 * empty place is filled from. leave: out when it ranks this far down on its side. rest: hours without the coin after a stop. */
export const RANK_RULES=Object.freeze({every:4,offset:2,slots:12,reach:24,leave:45,stopPct:30,rest:6,least:25,enterMs:5*MIN,startMs:4*MIN,lookMs:9*MIN,lateMs:12*MIN});
export const RANK_BOOKS=Object.freeze([Object.freeze({key:'tp',label:'익절 10%',tp:10}),Object.freeze({key:'run',label:'익절 없음',tp:null})]);
/** Shares of the price. slip: what the study took for a market order by turnover rank. touch: how far past the target the price must trade. gap: how much of the way from the stop to the
 * worst price of its five minutes a stop is taken to have slipped when no order book was read. */
export const RANK_COSTS=Object.freeze({maker:.0002,taker:.0005,touch:.0001,gap:.3});
export const rankSlip=seat=>seat<20?.0005:seat<100?.001:.002;
/** The looks at what came out, written down before the first trade: Neon's four measures of 2026-12-28 after eight weeks, and the same again after sixteen and twenty-six, because eight weeks
 * are passed by luck alone in every fifth case or so (research/rank_long_short.md). Whether the mean is beyond chance is said as well: a strong sign when it is, no failure when it is not. grew: from here on a coin's trade counts as having suddenly grown. */
export const RANK_REVIEW=Object.freeze({days:Object.freeze([56,112,182]),trades:400,avgBp:30,slipTimes:1.5,oldDays:30,grew:3});
/** Closed trades of a book that are kept in full, and how many of both are kept at all: older ones only with what the figures and the looks at the end are made of. */
const KEEP_FULL=400,KEEP_CLOSED=12_000,SLIM=Object.freeze(['id','book','name','dir','status','reason','model','exitAt','usd','net','fees','funding','age','grew','assumed','slipBp','slipQuarterBp','outSlipBp']),ROUNDS=400,CURVE=24*200;
/** How long an order book is asked for again before a coin that Gate.io no longer lists is let go at its last price. */
const GONE_MS=60*MIN;
const code=e=>String(e?.code||e?.message||'FAILED').replace(/[^\w .:-]/g,'').slice(0,60),r7=v=>Number.isFinite(v)?+v.toPrecision(7):null,slot=t=>Math.floor((t-RANK_EPOCH)/RANK_BAR);

/** The latest round at or before `hour`. */
export const rankRound=(hour,R=RANK_RULES)=>Math.floor((hour-R.offset)/R.every)*R.every+R.offset;
/**
 * What a book does at a round. ranked: names from the best score to the worst. held: its open trades [{name, dir, hold}], hold: nothing is decided on it this time. rest: Map name -> hour until which it is left alone.
 * -> {out: [{name, why}], take: [{name, dir, rank}]}
 */
export function rankMoves({ranked,held,rest=new Map(),skip=new Set(),hour},R=RANK_RULES){
 const out=[],take=[],n=ranked.length;if(n<R.least)return {out,take};
 const at=new Map(ranked.map((x,i)=>[x,i])),count={1:0,[-1]:0},busy=new Set(held.map(h=>h.name));
 for(const h of held){
  const r=at.get(h.name);
  if(!h.hold){if(r===undefined){out.push({name:h.name,why:'GONE'});continue}if((h.dir>0?r:n-1-r)>=R.leave){out.push({name:h.name,why:'RANK'});continue}}
  count[h.dir]++;
 }
 for(const dir of [1,-1])for(let i=0;i<Math.min(R.reach,n)&&count[dir]<R.slots;i++){
  const name=ranked[dir>0?i:n-1-i];if(busy.has(name)||rest.get(name)>hour||skip.has(name))continue;
  take.push({name,dir,rank:i});busy.add(name);count[dir]++;
 }
 return {out,take};
}
/** The smallest order of a contract and the steps it grows by, in contracts. */
export function rankStep(c){const m=Number(c?.order_size_min)||0,decimal=c?.enable_decimal===true||c?.enable_decimal==='true',step=decimal&&m>0?m:1;return {step,least:Math.max(step,m)}}
/** What a market order of `qty` contracts gets: {price, thin}. thin: the book did not hold it all, the rest is taken at its last level. */
export function rankFill(levels,qty){
 let left=qty,paid=0,p=null;for(const [price,size] of levels){const x=Math.min(left,size);paid+=x*price;left-=x;p=price;if(left<=1e-9)break}
 return p===null?null:{price:(paid+Math.max(0,left)*p)/qty,thin:left>1e-9};
}
/**
 * One more 5m candle [open, high, low, close] of an open trade, in the order of the study: the stop, then the target. null while it stays open. A stop found here was not seen when it
 * happened: its price is the study's estimate (`model`).
 */
export function rankBar(t,b,C=RANK_COSTS){
 const d=t.dir,[o,h,l]=b,X=t.stop,bad=d>0?l:h;
 if(d>0?l<=X:h>=X){const p=d>0?Math.min(X,o):Math.max(X,o);return {reason:'STOP',price:(p+C.gap*(bad-p))*(1-d*2*t.assumed),fee:C.taker,model:true}}
 if(t.tp&&(d>0?h>t.tp*(1+C.touch):l<t.tp*(1-C.touch)))return {reason:'TP',price:t.tp,fee:C.maker};
 return null;
}
const mean=l=>l.length?l.reduce((a,x)=>a+x,0)/l.length:null,kst=t=>new Date(t+9*RANK_HOUR).toISOString().slice(0,10);
/** The money of a trade at `price`, with the fee of leaving there: {move, fees, funding, net} in USD. */
export const rankMoney=(t,price,fee=0)=>{const move=t.dir*(price/t.entry-1)*t.usd,fees=t.usd*(RANK_COSTS.taker+fee*price/t.entry);return {move,fees,funding:t.funding,net:move-fees-t.funding}};
/** Closed and open trades of a book -> the figures of the page, the report and the review. */
export function rankStats(trades,capital){
 const done=trades.filter(t=>t.status==='CLOSED').sort((a,b)=>a.exitAt-b.exitAt||(a.id<b.id?-1:1)),open=trades.filter(t=>t.status==='OPEN'),bp=t=>1e4*t.net/t.usd,sum=l=>l.reduce((a,t)=>a+t.net,0),side=d=>{const l=done.filter(t=>t.dir===d);return {trades:l.length,netUSD:sum(l),avgBp:mean(l.map(bp)),openUSD:sum(open.filter(t=>t.dir===d))}};
 let gain=0,loss=0;for(const t of done)if(t.net>0)gain+=t.net;else loss-=t.net;
 const days=new Map();for(const t of done){const d=kst(t.exitAt),e=days.get(d)??days.set(d,[0,0]).get(d);e[0]+=bp(t);e[1]++}
 const avg=mean(done.map(bp)),m=days.size;let v=0;for(const [s,k] of days.values())v+=(s-k*avg)**2;
 const slip=l=>({both:mean(l.map(t=>t.slipBp+(t.reason==='TP'?0:t.outSlipBp??0))),assumed:mean(l.map(t=>1e4*t.assumed*(t.reason==='TP'?1:2)))}),filled=done.filter(t=>!t.model),s=slip(filled),old=done.filter(t=>t.age>=RANK_REVIEW.oldDays*24),grew=done.filter(t=>t.grew>=RANK_REVIEW.grew);
 return {trades:done.length,wins:done.filter(t=>t.net>0).length,winPct:done.length?100*done.filter(t=>t.net>0).length/done.length:null,netUSD:sum(done),netPct:100*sum(done)/capital,avgBp:avg,seBp:m>=10?Math.sqrt(v*m/(m-1))/done.length:null,profitFactor:loss>0?gain/loss:null,
  long:side(1),short:side(-1),stops:done.filter(t=>t.reason==='STOP').length,targets:done.filter(t=>t.reason==='TP').length,open:open.length,openUSD:sum(open),fundingUSD:[...done,...open].reduce((a,t)=>a+t.funding,0),feesUSD:done.reduce((a,t)=>a+t.fees,0),
  slipBp:s.both,assumedBp:s.assumed,slipTimes:s.assumed>0?s.both/s.assumed:null,quarterBp:mean(done.map(t=>t.slipQuarterBp).filter(Number.isFinite)),old:{trades:old.length,netUSD:sum(old),avgBp:mean(old.map(bp))},young:{trades:done.length-old.length,netUSD:sum(done)-sum(old)},grew:{trades:grew.length,netUSD:sum(grew),avgBp:mean(grew.map(bp))}};
}

export class GateRankPaper{
 /** feed: GateRankFeed. stream: a GateTickerStream of its own or null; its traded prices trigger the stops between two candles. */
 constructor({directory,feed,model,stream=null,capitalUSD=RANK_CAPITAL_USD,now=Date.now,log=()=>{},onChange=()=>{},notify=()=>{}}){
  for(const f of ['look','ready','book','bars','fundingSince','contract','listed'])if(typeof feed?.[f]!=='function')throw Error('RANK_FEED_REQUIRED');
  Object.assign(this,{feed,stream,now,log,onChange,notify});this.model=rankModel(model);this.file=directory?path.join(directory,RANK_PAPER_FILE):null;
  const saved=this.file?readStore(this.file):null;if(saved&&(saved.v!==1||!Array.isArray(saved.trades)))throw Error('RANK_PAPER_VERSION');
  this.state=saved??{v:1,createdAt:now(),startedAt:null,capitalUSD,model:`${this.model.name} ${this.model.trainedTo}`,trades:[],rounds:[],totals:{rounds:0,missed:0,failed:0,late:0,thin:0,noBook:0,tooSmall:0},lastRound:null,pending:null,curve:[],fundedHour:null,error:null};
  this.asks=new Map();this.running=null;this.priming=null;this.primedAt=0;this.watched=0;this.saveError=null;
  // Stopped in the middle of a look: that round is not looked at again.
  if(saved?.looking){saved.looking=false;saved.totals.missed++}
  // Another model from here on: said, so that the trades of the two can be told apart.
  const name=`${this.model.name} ${this.model.trainedTo}`;if(this.state.model!==name){(this.state.models??=[]).push({name:this.state.model,until:now()});this.state.model=name}
  this.#follow();
 }
 #save(){if(!this.file)return;try{fs.mkdirSync(path.dirname(this.file),{recursive:true});atomicWriteStore(this.file,this.state);this.saveError=null}catch(e){this.saveError=code(e);this.log('[GATE_RANK] save',this.saveError)}}
 #open(book=null){return this.state.trades.filter(t=>t.status==='OPEN'&&(!book||t.book===book))}
 /** The coins whose traded prices are followed: those that are held. */
 #follow(){this.held=new Map();for(const t of this.#open())(this.held.get(t.name)??this.held.set(t.name,[]).get(t.name)).push(t);try{this.stream?.setContracts([...this.held.keys()])}catch(e){this.log('[GATE_RANK] stream',code(e))}}
 /** Every few seconds. One run at a time. Never throws. */
 tick(){return this.running??=this.#tick().catch(e=>{this.log('[GATE_RANK] tick',code(e));this.state.error=code(e);return false}).finally(()=>{this.running=null})}
 async #tick(){
  const s=this.state,R=RANK_RULES,t=this.now(),hour=Math.floor((t-RANK_EPOCH)/RANK_HOUR);let did=false;
  if(this.#open().length&&slot(t-8000)>this.watched){this.watched=slot(t-8000);await this.#watch(this.watched);did=true}
  if(t-rankTime(hour)>2*MIN&&s.fundedHour!==hour){s.fundedHour=hour;await this.#settle();this.#point(hour);did=true}
  if(s.pending&&this.now()>=s.pending.at){await this.#fill();did=true}
  else if(!s.pending&&this.#open().some(t=>t.leave&&!(this.now()<this.asks.get(t.name)?.next)))did=await this.#again()||did;
  const round=rankRound(hour),at=rankTime(round);
  if(s.lastRound!==round&&t-at>=8000){
   // Off the list before it is looked at: a crash in the middle does not lead to the same round twice.
   if(s.startedAt)s.totals.missed+=(round-s.lastRound)/R.every-1;s.lastRound=round;did=true;
   // A server that comes up within these minutes still has the time for a look.
   if(t-at>R.startMs){if(s.startedAt)s.totals.missed++}
   else if(this.priming||!this.feed.ready(round)){if(s.startedAt)s.totals.missed++;s.rounds.push({hour:round,error:'WARMING'})}
   else{s.looking=true;this.#save();try{await this.#decide(round)}finally{s.looking=false}}
   s.rounds=s.rounds.slice(-ROUNDS);
  }else if(!this.priming&&!this.feed.ready(hour)&&this.now()-this.primedAt>10*MIN){
   // Thirty days of two hundred coins, a quarter of an hour. It goes on beside the rest.
   this.primedAt=this.now();this.priming=this.feed.look(hour).then(x=>{s.primed={at:this.now(),ms:x.ms,seats:x.seats.length,unread:x.unread};s.error=null},e=>{s.error='WARM_'+code(e);this.log('[GATE_RANK] warm',code(e))}).finally(()=>{this.priming=null;this.primedAt=this.now();this.#save()});
  }
  if(did){this.#prune();this.#review();this.#save()}
  return did;
 }
 async #decide(round){
  const s=this.state,R=RANK_RULES,row={hour:round};let look;for(const t of this.#open())delete t.leave;
  try{look=await this.feed.look(round,rankTime(round)+R.lookMs)}
  catch(e){s.totals.failed++;s.error=row.error=code(e);if(e?.result)Object.assign(row,{ms:e.result.ms,priced:e.result.priced,waited:e.result.waited,seats:e.result.seats.length,unread:e.result.unread,why:e.result.why});s.rounds.push(row);this.log('[GATE_RANK] look',code(e),row.why??'');return}
  const {score}=rankScores(this.model,look.seats.map(x=>({price:x.price,flow:x.flow,none:x.none||!x.price}))),list=look.seats.map((x,i)=>({...x,score:score[i]})).filter(x=>x.seat<RANK_UNIVERSE.trade&&Number.isFinite(x.score)).sort((a,b)=>b.score-a.score||(a.name<b.name?1:-1)),ranked=list.map(x=>x.name),blind=new Set([...look.seats.filter(x=>x.unread).map(x=>x.name),...(look.failed??[])]),coins={},moves={};
  Object.assign(row,{ms:look.ms,priced:look.priced,waited:look.waited,seats:look.seats.length,ranked:ranked.length,unread:look.unread,twins:look.seats.filter(x=>x.flow).length,why:look.why,long:ranked.slice(0,R.slots),short:ranked.slice(-R.slots).reverse()});
  // A coin whose smallest order is more than a place is worth leaves it to the next one.
  const want=s.capitalUSD/2/R.slots,large=list.filter(x=>rankStep(x.contract).least*Number(x.contract?.quanto_multiplier)*x.close>want).map(x=>x.name),skip=new Set([...blind,...large]);if(large.length)row.large=large;
  for(const b of RANK_BOOKS){
   const m=moves[b.key]=rankMoves({ranked,hour:round,held:this.#open(b.key).map(t=>({name:t.name,dir:t.dir,hold:blind.has(t.name)})),skip,rest:this.#rest(b.key)});
   for(const x of m.out){const t=this.#open(b.key).find(t=>t.name===x.name);if(t)t.leave=x.why}
   row[b.key]=[m.out.length,m.take.length];
  }
  for(const m of Object.values(moves))for(const x of m.take){const c=list.find(y=>y.name===x.name);coins[x.name]={seat:c.seat,score:r7(c.score),turnover:Math.round(c.turnover),age:c.ageHours,grew:r7(c.grew),share:r7(c.share),twin:Boolean(c.flow),close:c.close,contract:{name:c.name,quanto_multiplier:c.contract?.quanto_multiplier,order_size_min:c.contract?.order_size_min,enable_decimal:c.contract?.enable_decimal}}}
  s.totals.rounds++;s.startedAt??=rankTime(round);s.error=null;s.rounds.push(row);
  s.pending={round,at:rankTime(round)+R.enterMs,take:Object.fromEntries(Object.entries(moves).map(([k,m])=>[k,m.take])),coins};
 }
 #rest(book){const m=new Map();for(const t of this.state.trades)if(t.book===book&&t.reason==='STOP'){const h=Math.floor((t.exitAt-1-RANK_EPOCH)/RANK_HOUR)+RANK_RULES.rest;m.set(t.name,Math.max(h,m.get(t.name)??0))}return m}
 /** Everything of a round at what the order books give now. Those let go first. */
 async #fill(){
  const s=this.state,p=s.pending;s.pending=null;this.#save();
  if(this.now()-rankTime(p.round)>RANK_RULES.lateMs){s.totals.late++;const row=s.rounds.findLast(x=>x.hour===p.round);if(row)row.late=true;for(const t of this.#open())delete t.leave;return}
  const names=[...new Set([...this.#open().filter(t=>t.leave).map(t=>t.name),...Object.values(p.take).flat().map(x=>x.name)])],books=new Map();
  await eachOf(names,4,async n=>{for(let i=0;i<3&&!books.has(n);i++)try{books.set(n,await this.feed.book(n))}catch(e){if(i===2)this.log('[GATE_RANK] book',n,code(e))}});
  for(const t of this.#open().filter(t=>t.leave))this.#sell(t,books.get(t.name),t.leave);
  for(const b of RANK_BOOKS)for(const x of p.take[b.key]??[]){if(this.#open(b.key).some(t=>t.name===x.name))continue;const why=this.#take(b,x,p.coins[x.name],books.get(x.name),p.round);if(why)s.totals[why]=(s.totals[why]??0)+1}
  this.#follow();try{this.onChange()}catch{}
 }
 /** Those that had no order book when they were to go: asked for again after one, two, four … minutes, ten at most. A coin that Gate.io no longer lists never has one again: after an hour it is
  * let go at its last price. true when something was closed. */
 async #again(){
  let n=0;for(const name of new Set(this.#open().filter(t=>t.leave).map(t=>t.name))){
   const a=this.asks.get(name)??this.asks.set(name,{since:this.now(),next:0,n:0}).get(name),list=()=>this.#open().filter(t=>t.leave&&t.name===name);if(this.now()<a.next)continue;
   try{const b=await this.feed.book(name);for(const t of list())if(this.#sell(t,b,t.leave))n++}
   catch(e){
    if(!a.n++)this.log('[GATE_RANK] book',name,code(e));a.next=this.now()+Math.min(10,2**(a.n-1))*MIN;
    // Asked anew: after a restart the list of the last look is not there, and a coin whose book cannot be read for an hour is not gone for that.
    if(this.now()-a.since>=GONE_MS&&!await this.feed.listed(name).catch(()=>true)){for(const t of list()){this.#close(t,{reason:'DELISTED',price:t.mark*(1-t.dir*t.assumed),fee:RANK_COSTS.taker,model:true},this.now());t.fundedTo=t.exitAt;n++}this.asks.delete(name)}
   }
  }
  if(n){this.#follow();try{this.onChange()}catch{}}
  return n>0;
 }
 #take(b,x,c,book,round){
  if(!book||!c)return 'noBook';
  const d=x.dir,mult=Number(c.contract.quanto_multiplier),{step,least}=rankStep(c.contract),want=this.state.capitalUSD/2/RANK_RULES.slots;
  const qty=+(Math.floor(want/(book.mid*mult)/step+1e-9)*step).toPrecision(12);if(!(qty>=least))return 'tooSmall';
  const side=d>0?book.asks:book.bids,f=rankFill(side,qty),q=rankFill(side,qty/4),before=this.state.trades.filter(t=>t.book===b.key&&t.name===x.name&&t.reason==='STOP'&&t.exitAt>book.at-30*DAY),slip=p=>1e4*d*(p/book.mid-1),entry=f.price,tp=b.tp?entry*(1+d*b.tp/100):null;
  const t={id:`${x.name}|${round}|${b.key}`,book:b.key,name:x.name,symbol:x.name.replace('_',''),dir:d,round,rank:x.rank,seat:c.seat,score:c.score,turnover:c.turnover,age:c.age,grew:c.grew,share:c.share,twin:c.twin,status:'OPEN',entryAt:book.at,lagMs:book.at-rankTime(round),entry:r7(entry),mid:r7(book.mid),spreadBp:r7(1e4*(book.ask/book.bid-1)),slipBp:r7(slip(entry)),slipQuarterBp:r7(slip(q.price)),assumed:rankSlip(c.seat),driftBp:r7(1e4*d*(book.mid/c.close-1)),
   qty,usd:r7(qty*mult*entry),tp:tp?r7(tp):null,stop:r7(entry*(1-d*RANK_RULES.stopPct/100)),stopsBefore:before.length,sinceStopH:before.length?Math.round((book.at-Math.max(...before.map(t=>t.exitAt)))/RANK_HOUR):null,barTo:slot(book.at)+((book.at-RANK_EPOCH)%RANK_BAR>MIN?1:0),mark:r7(entry),hourPx:{},funding:0,fundings:0,fundingTop:0,fundedTo:book.at,net:0,low:0};
  if(f.thin){t.thin=true;this.state.totals.thin++}t.net=r7(rankMoney(t,t.mark,RANK_COSTS.taker).net);this.state.trades.push(t);return null;
 }
 /** Closes a trade against the order book. false when there is none: it is tried again. */
 #sell(t,book,why){
  if(!book)return false;this.asks.delete(t.name);const d=t.dir,f=rankFill(d>0?book.bids:book.asks,t.qty),q=rankFill(d>0?book.bids:book.asks,t.qty/4);if(f.thin)t.outThin=true;
  t.outMid=r7(book.mid);t.outSpreadBp=r7(1e4*(book.ask/book.bid-1));t.outSlipBp=r7(1e4*d*(1-f.price/book.mid));t.outQuarterBp=r7(1e4*d*(1-q.price/book.mid));this.#close(t,{reason:why,price:f.price,fee:RANK_COSTS.taker},book.at);return true;
 }
 #close(t,{reason,price,fee,model},at){
  const m=rankMoney(t,price,fee);Object.assign(t,{status:'CLOSED',reason,exit:r7(price),exitAt:at,outFee:fee,fees:r7(m.fees),net:r7(m.net),mark:r7(price),...(model?{model:true}:{})});delete t.leave;delete t.busy;
 }
 /** The 5m candles of every open trade up to the slot `to`: stop, target, and the price now. */
 async #watch(to){
  const by=new Map();for(const t of this.#open())(by.get(t.name)??by.set(t.name,[]).get(t.name)).push(t);let shut=0;
  await eachOf([...by],3,async([name,list])=>{
   const from=Math.min(...list.map(t=>t.barTo));if(from>=to)return;const c=this.feed.contract(name)??list[0].contract??{name,quanto_multiplier:1};
   try{
    const bars=await this.feed.bars({name,quanto_multiplier:c.quanto_multiplier??1},RANK_EPOCH+from*RANK_BAR,RANK_EPOCH+to*RANK_BAR);
    for(const t of list)for(;t.status==='OPEN'&&!t.busy&&t.barTo<to;t.barTo++){
     const b=bars.get(t.barTo);
     // The newest candle may not be out yet; an older one that is not there had no trade.
     if(!b){if(t.barTo>=to-1)break;continue}
     if(t.openPx===undefined)t.openPx=b[0];if(t.barTo%12===0){t.hourPx[t.barTo/12]=b[0];for(const h of Object.keys(t.hourPx))if(h<t.barTo/12-30)delete t.hourPx[h]}
     const x=rankBar(t,b);if(x){this.#close(t,x,RANK_EPOCH+(t.barTo+1)*RANK_BAR);shut++;break}
     t.mark=b[3];t.low=r7(Math.min(t.low,t.dir*((t.dir>0?b[2]:b[1])/t.entry-1)));t.net=r7(rankMoney(t,t.mark,RANK_COSTS.taker).net);
    }
    for(const t of list)delete t.fault;
   }catch(e){if(!list.every(t=>t.fault))this.log('[GATE_RANK] watch',name,code(e));for(const t of list)t.fault=code(e)}
  });
  if(shut){this.#follow();try{this.onChange()}catch{}}
 }
 /** A traded price between two candles. Past the stop, the trade is closed at once at what the order book gives. */
 onTick({contract,last}={}){
  if(!(last>0))return;
  for(const t of this.held.get(contract)??[])if(t.status==='OPEN'&&!t.busy&&(t.dir>0?last<=t.stop:last>=t.stop)){
   t.busy=true;void this.feed.book(t.name).then(b=>{if(t.status==='OPEN'){this.#sell(t,b,'STOP');this.#follow();this.#save();try{this.onChange()}catch{}}}).catch(e=>this.log('[GATE_RANK] stop',t.name,code(e))).finally(()=>{delete t.busy});
  }
 }
 /** The funding that was settled while a trade was on, as Gate.io lists it. */
 async #settle(){
  const now=this.now(),need=this.state.trades.filter(t=>t.status==='OPEN'||t.fundedTo<t.exitAt),by=new Map();for(const t of need)(by.get(t.name)??by.set(t.name,[]).get(t.name)).push(t);
  await eachOf([...by],2,async([name,list])=>{
   try{
    const from=Math.min(...list.map(t=>t.fundedTo)),l=await this.feed.fundingSince(name,Math.min(1000,Math.ceil((now-from)/RANK_HOUR)+4));
    for(const t of list){
     // One that is settled at the very end of the candle a trade was closed in finds it closed.
     const end=t.status==='OPEN'?now+1:t.exitAt;
     for(const f of l){if(!(f.t>t.fundedTo&&f.t<end))continue;const px=t.hourPx[Math.round((f.t-RANK_EPOCH)/RANK_HOUR)]??t.mark,x=t.dir*t.usd*px/t.entry*f.rate;t.funding=r7(t.funding+x);t.fundings++;t.fundingTop=r7(Math.max(t.fundingTop,x));t.fundedTo=f.t}
     // Closed, and the list was read well after its end: nothing more can come.
     if(t.status==='CLOSED'&&now>t.exitAt+30*MIN){t.fundedTo=t.exitAt;delete t.hourPx}
     t.net=r7(rankMoney(t,t.mark,t.status==='CLOSED'?t.outFee:RANK_COSTS.taker).net);
    }
   }catch(e){
    // A coin that is no longer there has no list either: a day after a trade was closed its funding is left as it stands.
    this.log('[GATE_RANK] funding',name,code(e));for(const t of list)if(t.status==='CLOSED'&&now>t.exitAt+DAY)t.fundedTo=t.exitAt;
   }
  });
 }
 /** What each book stands at, once an hour. */
 #point(hour){const s=this.state;if(!s.startedAt)return;s.curve.push([hour,...RANK_BOOKS.map(b=>r7((s.before?.[b.key]?.netUSD??0)+s.trades.reduce((a,t)=>a+(t.book===b.key?t.net:0),0)))]);if(s.curve.length>CURVE)s.curve=s.curve.slice(-CURVE)}
 /** Old trades keep what the figures are made of; the oldest of all leave their sum. */
 #prune(){
  const s=this.state,done=s.trades.filter(t=>t.status==='CLOSED'&&!(t.fundedTo<t.exitAt)).sort((a,b)=>b.exitAt-a.exitAt);if(done.length<=KEEP_FULL)return;const drop=new Set(done.slice(KEEP_CLOSED)),old=new Set(RANK_BOOKS.flatMap(b=>done.filter(t=>t.book===b.key).slice(KEEP_FULL)).filter(t=>t.fundedTo!==undefined));if(!drop.size&&!old.size)return;s.before??={};
  for(const t of drop){const b=s.before[t.book]??={trades:0,netUSD:0};b.trades++;b.netUSD+=t.net}
  s.trades=s.trades.filter(t=>!drop.has(t)).map(t=>old.has(t)?Object.fromEntries(SLIM.filter(k=>t[k]!==undefined).map(k=>[k,t[k]])):t);
 }
 #drawdown(i){let peak=0,m=0;for(const p of this.state.curve){peak=Math.max(peak,p[i+1]);m=Math.max(m,peak-p[i+1])}return m}
 /** Neon's four measures and how sure the mean is, for one book. */
 measures(key){
  const s=this.state,x=rankStats(s.trades.filter(t=>t.book===key),s.capitalUSD),V=RANK_REVIEW,days=s.startedAt?(this.now()-s.startedAt)/DAY:0,total=x.netUSD+x.openUSD;
  return {days,trades:x.trades,sum:{value:total,ok:total>0},avg:{value:x.avgBp,ok:x.avgBp>=V.avgBp},slip:{value:x.slipTimes,ok:x.slipTimes!==null&&x.slipTimes<=V.slipTimes},old:{value:x.old.netUSD,ok:x.old.netUSD>0},sure:{value:x.seBp>0?x.avgBp/x.seBp:null,ok:x.seBp>0&&x.avgBp>1.645*x.seBp}};
 }
 #review(){
  const s=this.state,V=RANK_REVIEW;s.reviews??={};for(const b of RANK_BOOKS){
   const past=s.reviews[b.key]??=[],day=V.days[past.length];if(!(this.now()-s.startedAt>=day*DAY)||!s.startedAt)continue;const m=this.measures(b.key);if(m.trades<V.trades)continue;const w=(ok,t)=>(ok?'✅ ':'❌ ')+t,n=(v,d=0)=>Number.isFinite(v)?(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(d):'없음';
   past.push({at:this.now(),day,...m,text:`📋 [점수 롱·숏 · 가상] ${b.label} ${Math.floor(m.days)}일 ${m.trades}건 점검 ${past.length+1}/${V.days.length} (실제 주문 아님)\n${w(m.sum.ok,`합계 ${n(m.sum.value)}달러`)}\n${w(m.avg.ok,`한 건 평균 ${n(m.avg.value/100,2)}% (기준 +0.30%)`)}\n${w(m.slip.ok,`체결 미끄러짐이 과거 계산 가정의 ${Number.isFinite(m.slip.value)?m.slip.value.toFixed(2):'없음'}배 (기준 1.5배)`)}\n${w(m.old.ok,`상장 30일 넘은 코인만 ${n(m.old.value)}달러`)}\n${m.sure.ok?'✅':'➖'} 참고: 평균이 우연의 폭의 ${Number.isFinite(m.sure.value)?m.sure.value.toFixed(1)+'배':'없음'} (1.645배를 넘으면 강한 증거, 못 넘어도 탈락은 아님)`});
  }
  for(const v of Object.values(s.reviews).flat()){if(v.toldAt||this.telling||this.now()-v.at>3*DAY)continue;this.telling=true;void Promise.resolve().then(()=>this.notify(v.text)).then(ok=>{if(ok===true){v.toldAt=this.now();this.#save()}}).catch(()=>{}).finally(()=>{this.telling=false})}
 }
 /** recent: closed trades of each book. From 100 on it is the report: the values of Binance as they were read and the course of the two books go with it. */
 status({recent=40}={}){
  const s=this.state,row=({hourPx,busy,symbol,qty,mid,openPx,...t})=>({...t,symbol}),last=s.rounds.at(-1)??null,hour=Math.floor((this.now()-RANK_EPOCH)/RANK_HOUR);
  return {ok:true,createdAt:s.createdAt,startedAt:s.startedAt,capitalUSD:s.capitalUSD,model:s.model,rules:RANK_RULES,review:RANK_REVIEW,totals:s.totals,error:s.error??this.saveError??this.feed.saveError??null,warming:Boolean(this.priming),primed:s.primed??null,ready:this.feed.ready(hour),kept:this.feed.coins?.size??null,last,rounds:s.rounds.slice(-Math.min(recent,42)),next:rankTime(rankRound(hour)+RANK_RULES.every),pending:s.pending?{round:s.pending.round,at:s.pending.at}:null,
   ...(recent>=100?{seen:this.feed.seen??[],curve:s.curve.filter(p=>p[0]%4===3)}:{}),
   books:RANK_BOOKS.map((b,i)=>{const l=s.trades.filter(t=>t.book===b.key);return {...b,stats:rankStats(l,s.capitalUSD),drawdownUSD:this.#drawdown(i),before:s.before?.[b.key]??null,measures:this.measures(b.key),reviewed:s.reviews?.[b.key]??[],open:l.filter(t=>t.status==='OPEN').sort((a,b)=>b.dir-a.dir||a.rank-b.rank).map(row),closed:l.filter(t=>t.status==='CLOSED').sort((a,b)=>b.exitAt-a.exitAt).slice(0,recent).map(row)}})};
 }
}
