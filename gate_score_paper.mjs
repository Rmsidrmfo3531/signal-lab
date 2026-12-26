// 점수 단타 · 가상 장부 (rules gate_score.mjs, prices gate_score_feed.mjs, research/score_scalp.md). Public data only: no key, no account, no order client,
// and nothing of the real account reads this ledger.
//
// A minute after each 5m candle, when the real scalp has done its own reading, the 200 largest coins are looked at and those whose spike has just turned are
// scored. Five minutes after the candle, as in the study, each book takes what it has a place for at the price the real order book would have given. That is what this ledger is for: in the study the profit depended on the entry price. What
// became of a trade is worked out from traded prices (1m candles) at every look, so a restart changes nothing of a trade that is on. Candles that closed
// while the server was down are not made up for. Off: GATE_SCORE=off.
import fs from 'node:fs';
import path from 'node:path';
import {atomicWriteStore,readStore} from './persistence.mjs';
import {SCORE_BAR,SCORE_BOOKS,SCORE_DAY,SCORE_MIN,SCORE_RULES,scoreBookPrice,scoreCost,scoreEvent,scoreFeatures,scoreModel,scoreOrder,scorePick,scoreSize,scoreStats,scoreTrade} from './gate_score.mjs';
import {eachOf,SCORE_READ_MS} from './gate_score_feed.mjs';

export const SCORE_PAPER_FILE='gate-score-paper.json';
/** About ₩9M, as the other ledgers of the Gate page. */
export const SCORE_PAPER_CAPITAL_USD=6751.34;
/** When the main book is judged, written down on 2026-12-26 before its first trade: at `trades` closed ones, whether the sum is a gain, one trade is worth
 * `avgPct` or more, and the entries were at most `slipPct` worse than the middle of the book (at 0.4 the study's profit of 2025 is half gone). */
export const SCORE_REVIEW=Object.freeze({trades:60,avgPct:.3,slipPct:.2});
/** An entry this much worse than the middle of the book is left out: the book is too thin for the size. In per cent. */
export const SCORE_MAX_SLIP=.4;
// LAG: a candle is looked at this long after it closed, SCAN_LATE: and no later than this. EXIT_BOOK: how long after the four hours the book still tells what
// the exit was worth. FAULT: the wait after a failed read of a trade that is over.
const LAG=60_000,SCAN_LATE=4*SCORE_MIN,EXIT_BOOK=90_000,LOOK=55_000,FAULT=5*SCORE_MIN,PARALLEL=6,SCANS=288,MAX_CLOSED=4000;
const code=e=>String(e?.code||e?.message||'FAILED').replace(/[^\w .:-]/g,'').slice(0,60),r6=v=>Number.isFinite(v)?+v.toPrecision(6):null;

export class GateScorePaper{
 constructor({directory,feed,model,capitalUSD=SCORE_PAPER_CAPITAL_USD,busy=()=>false,now=Date.now,log=()=>{},onChange=()=>{},notify=()=>{}}){
  for(const f of ['universe','recent','inputs','minutes','funding','book','ready','contract'])if(typeof feed?.[f]!=='function')throw Error('SCORE_FEED_REQUIRED');
  Object.assign(this,{feed,busy,now,log,onChange,notify});this.model=scoreModel(model);
  this.file=directory?path.join(directory,SCORE_PAPER_FILE):null;
  const saved=this.file?readStore(this.file):null;
  if(saved&&(saved.v!==1||!Array.isArray(saved.trades)))throw Error('SCORE_PAPER_VERSION');
  this.state=saved??{v:1,startedAt:now(),capitalUSD,model:this.model.name+' '+this.model.trainedTo,trades:[],left:{},totals:{candles:0,events:0,scored:0,missed:0},lastBar:null,scans:[],error:null};
  this.running=null;this.lookAt=0;
  // Stopped while it looked at a candle: that one is not looked at again, so it counts as missed.
  if(saved?.scanning){saved.scanning=false;saved.totals.missed++}
 }
 #save(){if(!this.file)return;try{fs.mkdirSync(path.dirname(this.file),{recursive:true});atomicWriteStore(this.file,this.state);this.saveError=null}catch(e){this.saveError=code(e);this.log('[GATE_SCORE] save',this.saveError)}}
 #leave(why,n=1){const l=this.state.left;l[why]=(l[why]??0)+n}
 #open(book=null){return this.state.trades.filter(t=>t.trade.status==='OPEN'&&(!book||t.book===book))}
 /** Every few seconds: the open trades once a minute, the entries that are due, and the candle that has closed, once. One run at a time. Never throws. */
 tick(){return this.running??=this.#tick().catch(e=>{this.log('[GATE_SCORE] tick',code(e));return false}).finally(()=>{this.running=null})}
 async #tick(){
  const s=this.state,now=this.now(),at=Math.floor((now-LAG)/SCORE_BAR)*SCORE_BAR;let did=false;
  // The open trades first: a place that has become free counts for the entries.
  const ready=this.#open().filter(t=>!t.fault||now-t.lookedAt>=(now>t.trade.endAt+EXIT_BOOK?FAULT:LOOK)),enter=s.pending&&now>=s.pending.at+SCORE_RULES.enterMs;
  if(ready.length&&(now-this.lookAt>=(enter?LOOK/2:LOOK)||ready.some(t=>now>=t.trade.endAt&&now-(t.lookedAt??0)>5000))){await this.#look(ready);this.lookAt=now;did=true}
  if(enter){
   // Off the record before the entries, for the same reason as below.
   const p=s.pending;s.pending=null;this.#save();const taken=await this.#enter(p.at,p.signals),scan=s.scans.findLast(x=>x.at===p.at);if(scan)scan.taken=taken;did=true;
  }
  const late=now-at>SCAN_LATE;
  if(s.lastBar!==at&&(late||!this.#busy())){
   if(s.lastBar!==null&&at-s.lastBar>SCORE_BAR)s.totals.missed+=(at-s.lastBar)/SCORE_BAR-1;
   // On record before it is looked at: a crash in the middle does not lead to the same candle twice.
   s.lastBar=at;did=true;
   if(late)s.totals.missed++;else{s.scanning=true;this.#save();await this.#scan(at);s.scanning=false}
  }
  if(did){this.#prune();this.#review();this.#save()}
  return did;
 }
 #busy(){try{return Boolean(this.busy())}catch{return false}}
 async #scan(at){
  const s=this.state,scan={at,looked:0,cached:0,events:0,scored:0,taken:0,failed:0,late:0};
  try{
   const coins=await this.feed.universe(at),events=[],signals=[];
   await eachOf(coins,PARALLEL,async c=>{
    try{const {rows,cached}=await this.feed.recent(c.symbol,at);scan.looked++;if(cached)scan.cached++;const e=scoreEvent({rows,symbol:c.symbol,at});if(e)events.push({...c,...e,close:rows.filter(r=>r[0]<at).at(-1)[4]})}
    catch(e){scan.failed++;scan.why??=code(e)}
   });
   scan.events=events.length;
   await eachOf(events,PARALLEL,async e=>{
    try{
     if(this.now()-at>SCORE_READ_MS)throw Error('NO_TIME');
     const x=await this.feed.inputs(e,at),f=scoreFeatures(x),score=f?this.model.score(f):null;if(score===null){this.#leave('TOO_YOUNG');return}
     scan.scored++;if(x.binance?.late)scan.late++;
     const cost=scoreCost(e.rank);signals.push({...e,score,cost,edge:Math.abs(score)-cost,sd1d:f.sd1d,binance:x.binance?.name??null,close:x.rows.at(-1)[4]});
    }catch(err){scan.unread=(scan.unread??0)+1;scan.why??=code(err);this.#leave('UNREADABLE');this.log('[GATE_SCORE]',e.symbol,code(err))}
   });
   s.pending=signals.length?{at,signals:signals.filter(x=>SCORE_BOOKS.some(b=>x.edge>b.edge))}:null;if(!s.pending?.signals.length)s.pending=null;s.error=null;
  }catch(e){s.error=scan.why=code(e);this.log('[GATE_SCORE] scan',s.error)}
  scan.ms=this.now()-at;const t=s.totals;t.candles++;t.events+=scan.events;t.scored+=scan.scored;s.scans.push(scan);s.scans=s.scans.slice(-SCANS);
 }
 async #enter(at,signals){
  const s=this.state,books=new Map();let taken=0;
  await this.feed.ready().catch(e=>this.log('[GATE_SCORE] contracts',code(e)));
  for(const book of SCORE_BOOKS){
   // A place that turns out not to be had (thin book) goes to the next signal: picked again without it.
   let rest=signals;
   for(;;){
    const picks=scorePick(rest,this.#open(book.key),book),next=picks.find(p=>!p.why);
    if(!next){for(const p of picks)this.#leave(book.key+':'+p.why);break}
    const x=next.signal,why=await this.#take(at,x,book,books);rest=rest.filter(y=>y!==x);
    if(why)this.#leave(book.key+':'+why);else taken++;
   }
  }
  if(taken)try{this.onChange()}catch{}
  return taken;
 }
 /** Enters one trade at what the order book gives now. null, or why not. */
 async #take(at,x,book,books){
  const s=this.state,direction=x.score>0?'LONG':'SHORT',d=x.score>0?1:-1;
  if(this.now()-at>SCORE_RULES.lateMs)return 'LATE';
  if(!books.has(x.symbol))books.set(x.symbol,await this.feed.book(x.symbol).catch(()=>null));
  const b=books.get(x.symbol),entryAt=this.now();if(!b?.ok||!(b.mid>0))return 'NO_BOOK';
  if(Math.abs(b.mid/x.close-1)*100>SCORE_RULES.gapPct)return 'GAP';
  const size=scoreSize(x.sd1d),order=scoreOrder({price:b.mid,usd:s.capitalUSD*SCORE_RULES.share*size,contract:this.feed.contract(x.symbol)});if(!order)return 'TOO_SMALL';
  const entry=scoreBookPrice(d>0?b.levels?.asks:b.levels?.bids,order.qty);if(entry===null)return 'BOOK_THIN';
  const slipPct=100*d*(entry/b.mid-1);if(slipPct>SCORE_MAX_SLIP)return 'BOOK_THIN';
  const t={id:`${x.symbol}|${at}|${book.key}`,book:book.key,symbol:x.symbol,direction,at,entryAt,entry,qty:order.qty,usd:order.qty*Number(this.feed.contract(x.symbol).contractSizeBase)*entry,score:r6(x.score),edge:r6(x.edge),rank:x.rank,spike:x.spike,movePct:x.movePct,
   sd1d:r6(x.sd1d),size:r6(size),close:x.close,slipPct:r6(slipPct),driftPct:r6(100*d*(b.mid/x.close-1)),tp:book.tp,stop:book.stop};
  t.trade=scoreTrade({rows:[],...t,now:entryAt});s.trades.push(t);return null;
 }
 async #look(trades){
  const now=this.now(),by=new Map();for(const t of trades)(by.get(t.symbol)??by.set(t.symbol,[]).get(t.symbol)).push(t);
  await eachOf([...by],3,async([symbol,list])=>{
   try{
    // The four hours are over just now: what does the book give?
    for(const t of list){
     if(now<t.trade.endAt||t.exitBook||now-t.trade.endAt>EXIT_BOOK)continue;
     const b=await this.feed.book(symbol).catch(()=>null),price=b?.ok?scoreBookPrice(t.direction==='LONG'?b.levels?.bids:b.levels?.asks,t.qty):null;if(price>0)t.exitBook={at:this.now(),price,mid:b.mid};
    }
    const from=Math.min(...list.map(t=>t.entryAt)),read=this.now(),
     rows=await this.feed.minutes(symbol,from,Math.min(read,Math.max(...list.map(t=>t.trade.endAt))+35*SCORE_MIN)),funding=await this.feed.funding(symbol);
    // Minutes at the start that the venue has no more: what happened then is not known.
    const gone=t=>!(rows[0]?.[0]<=t.entryAt+10*SCORE_MIN);
    for(const t of list){
     t.lookedAt=now;delete t.fault;
     const x=scoreTrade({rows,funding,...t,now:read});t.trade=x.status==='CLOSED'&&gone(t)?{...x,partial:true}:x;
    }
   }catch(e){
    for(const t of list){t.lookedAt=now;t.fault=code(e);
     // A coin that cannot be read at all for a day after its end: closed at the last price known, marked.
     if(now>t.trade.endAt+SCORE_DAY)t.trade={...t.trade,status:'CLOSED',reason:'LOST',exit:t.trade.mark,exitAt:t.trade.endAt}}
    this.log('[GATE_SCORE]',symbol,code(e));
   }
  });
  if(this.state.trades.some(t=>t.trade.status==='CLOSED'&&!t.told)){for(const t of this.state.trades)if(t.trade.status==='CLOSED')t.told=true;try{this.onChange()}catch{}}
 }
 /** Closed trades past the most that are kept go into sums, a book each. */
 #prune(){
  const s=this.state,done=s.trades.filter(t=>t.trade.status==='CLOSED');if(done.length<=MAX_CLOSED)return;
  const drop=new Set(done.sort((a,b)=>a.trade.exitAt-b.trade.exitAt).slice(0,done.length-MAX_CLOSED));s.before??={};
  for(const t of drop){const b=s.before[t.book]??={trades:0,netUSD:0};b.trades++;b.netUSD+=t.trade.net*t.usd}
  s.trades=s.trades.filter(t=>!drop.has(t));
 }
 /** Judged once, by what was written down beforehand; said until it has gone out (notify answers true), for three days at most. */
 #review(){
  const s=this.state,now=this.now(),n=(v,d)=>(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(d);
  if(!s.review){
   const x=scoreStats(s.trades.filter(t=>t.book==='main'),s.capitalUSD);if(x.trades<SCORE_REVIEW.trades)return;
   s.review={at:now,good:x.netUSD>0&&x.avgPct>=SCORE_REVIEW.avgPct&&x.slipPct<=SCORE_REVIEW.slipPct,trades:x.trades,winPct:x.winPct,avgPct:x.avgPct,netPct:x.netPct,slipPct:x.slipPct};
  }
  const v=s.review;if(v.toldAt||this.telling||now-v.at>3*SCORE_DAY)return;
  const text=`📋 [점수 단타 · 가상] 거래 ${v.trades}건이 쌓였습니다 (실제 주문 아님)\n승률 ${v.winPct.toFixed(0)}% · 한 건 평균 ${n(v.avgPct,2)}% · 합 원금의 ${n(v.netPct,1)}% · 진입 미끄러짐 ${v.slipPct.toFixed(2)}%\n미리 정한 기준(합계 이익, 한 건 평균 +${SCORE_REVIEW.avgPct}% 이상, 미끄러짐 ${SCORE_REVIEW.slipPct}% 이하): ${v.good?'충족. 실계좌에 작은 크기로 넣을지 정할 때입니다':'미달. 실계좌에는 넣지 않는 것이 맞습니다'}`;
  this.telling=true;
  void Promise.resolve().then(()=>this.notify(text)).then(ok=>{if(ok===true){v.toldAt=this.now();this.#save()}}).catch(()=>{}).finally(()=>{this.telling=false});
 }
 status({recent=60}={}){
  const s=this.state,row=t=>({id:t.id,symbol:t.symbol,direction:t.direction,at:t.at,entryAt:t.entryAt,entry:t.entry,usd:t.usd,score:t.score,edge:t.edge,rank:t.rank,slipPct:t.slipPct,driftPct:t.driftPct,trade:t.trade,netUSD:t.trade.net*t.usd,...(t.exitBook?{exitBook:t.exitBook}:{}),...(t.fault?{fault:t.fault}:{})});
  const day=s.scans.filter(x=>x.at>=this.now()-SCORE_DAY),last=s.scans.at(-1)??null,sum=k=>day.reduce((a,x)=>a+(x[k]??0),0),times=day.map(x=>x.ms).sort((a,b)=>a-b);
  return {ok:true,startedAt:s.startedAt,capitalUSD:s.capitalUSD,model:s.model,rules:SCORE_RULES,review:{...SCORE_REVIEW,result:s.review??null},error:s.error??this.saveError??null,last,totals:s.totals,left:s.left,
   day:{candles:day.length,events:sum('events'),scored:sum('scored'),taken:sum('taken'),failed:sum('failed'),unread:sum('unread'),late:sum('late'),medianMs:times.length?times[times.length>>1]:null},
   books:SCORE_BOOKS.map(b=>{const list=s.trades.filter(t=>t.book===b.key),of=(st,by)=>list.filter(t=>t.trade.status===st).sort((x,y)=>by(y)-by(x)).slice(0,recent).map(row);
    return {...b,stats:scoreStats(list,s.capitalUSD),before:s.before?.[b.key]??null,open:of('OPEN',t=>t.entryAt),closed:of('CLOSED',t=>t.trade.exitAt)}})};
 }
}
