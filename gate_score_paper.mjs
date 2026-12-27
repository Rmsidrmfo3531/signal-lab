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
/** Two looks at the main book, written down on 2026-12-26 and 27 before its first trade. SCORE_CHECK: after `trades` closed trades, whether prices and data
 * are what the study took them to be: the entries against the middle of the book, the share left out as too thin, the spikes, coins and candles
 * that could not be read, Binance's newest quarter that was not out yet, and how many of the scored coins had Binance's figures at all (three in four in the
 * study), in per cent. It says nothing about profit: at 60 trades one that earns nothing passes nearly every other time. */
export const SCORE_CHECK=Object.freeze({trades:60,slipPct:.2,thinPct:15,unreadPct:10,coinPct:5,missedPct:10,latePct:10,binancePct:50});
/** SCORE_REVIEW: the profit, after each of these numbers of closed trades until it is clear: the whole range of scoreInterval above or below zero.
 * Not clear after the last: no real money. */
export const SCORE_REVIEW=Object.freeze({trades:Object.freeze([300,600,900])});
/** An entry this much worse than the middle of the book is left out: the book is too thin for the size. In per cent. */
export const SCORE_MAX_SLIP=.4;
// LAG: a candle is looked at this long after it closed, SCAN_LATE: and no later than this. EXIT_BOOK: how long after the four hours the book still tells what
// the exit was worth. FAULT: the wait after a failed read of a trade that is over.
const LAG=60_000,SCAN_LATE=4*SCORE_MIN,EXIT_BOOK=90_000,LOOK=55_000,FAULT=5*SCORE_MIN,PARALLEL=6,SCANS=288,MAX_CLOSED=4000,SEEN=400,SLIPS=1000;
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
 /** Binance's figures as they were read, the last SEEN of them, a coin once a quarter. */
 #seen(row){const l=this.state.seen??=[];if(!row)return;
  // A later read of the quarter that has what the first had not yet takes its place.
  const i=l.findIndex(x=>x[0]===row[0]&&x[1]===row[1]);if(i>=0){if(l[i].includes(null)&&!row.includes(null))l[i]=row;return}l.push(row);if(l.length>SEEN)l.splice(0,l.length-SEEN)}
 #busy(){try{return Boolean(this.busy())}catch{return false}}
 async #scan(at){
  const s=this.state,scan={at,looked:0,cached:0,events:0,scored:0,taken:0,failed:0,binance:0,late:0};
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
     scan.scored++;if(x.binance){scan.binance++;if(x.binance.late)scan.late++;this.#seen(x.binance.seen)}
     const cost=scoreCost(e.rank);signals.push({...e,score,cost,edge:Math.abs(score)-cost,sd1d:f.sd1d,binance:x.binance?.name??null,close:x.rows.at(-1)[4]});
    }catch(err){scan.unread=(scan.unread??0)+1;scan.why??=code(err);this.#leave('UNREADABLE');this.log('[GATE_SCORE]',e.symbol,code(err))}
   });
   s.pending=signals.length?{at,signals:signals.filter(x=>SCORE_BOOKS.some(b=>x.edge>b.edge))}:null;if(!s.pending?.signals.length)s.pending=null;s.error=null;
  }catch(e){s.error=scan.why=code(e);this.log('[GATE_SCORE] scan',s.error)}
  scan.ms=this.now()-at;const t=s.totals;t.candles++;t.events+=scan.events;t.scored+=scan.scored;for(const k of ['unread','binance','late','failed','looked'])t[k]=(t[k]??0)+(scan[k]??0);s.scans.push(scan);s.scans=s.scans.slice(-SCANS);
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
  const entry=scoreBookPrice(d>0?b.levels?.asks:b.levels?.bids,order.qty),slipPct=entry===null?null:100*d*(entry/b.mid-1),thin=slipPct===null||slipPct>SCORE_MAX_SLIP;
  // Every try on record, also what is left out: the mean slip of the trades alone would flatter the market.
  const f=(s.fills??={})[book.key]??={tries:0,thin:0,slips:[]};f.tries++;if(thin)f.thin++;f.slips.push(r6(slipPct));if(f.slips.length>SLIPS)f.slips.shift();if(thin)return 'BOOK_THIN';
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
 /** What the main book met at the entries. The middle one of all tries counts the ones left out as well; the mean of the trades cannot, they were cut off. */
 #fills(key){
  const f=this.state.fills?.[key];if(!f?.tries)return {tries:0,thin:0,thinPct:null,medianSlipPct:null};
  const l=f.slips.map(x=>x??Infinity).sort((a,b)=>a-b),m=l[(l.length-1)>>1];return {tries:f.tries,thin:f.thin,thinPct:100*f.thin/f.tries,medianSlipPct:Number.isFinite(m)?m:null};
 }
 #check(){
  const t=this.state.totals,x=this.#fills('main'),share=(a,b)=>b>0?100*a/b:null;
  return {slipPct:scoreStats(this.state.trades.filter(t=>t.book==='main'),1).slipPct,...x,unreadPct:share(t.unread??0,t.events),coinPct:share(t.failed??0,(t.failed??0)+(t.looked??0)),missedPct:share(t.missed,t.candles+t.missed),latePct:share(t.late??0,t.binance??0),binancePct:share(t.binance??0,t.scored)};
 }
 /** Both looks. Each is said until it has gone out (notify answers true), for three days at most. */
 #review(){
  const s=this.state,n=(v,d)=>(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(d),p=(v,d=1)=>Number.isFinite(v)?v.toFixed(d)+'%':'없음',list=s.trades.filter(t=>t.book==='main'),closed=list.filter(t=>t.trade.status==='CLOSED').length+(s.before?.main?.trades??0);
  if(!s.check&&closed>=SCORE_CHECK.trades){
   // What could not be measured is not within its limit either.
   const c=this.#check(),over=['slipPct','thinPct','unreadPct','coinPct','missedPct','latePct','binancePct'].filter(k=>!Number.isFinite(c[k])||(k==='binancePct'?c[k]<SCORE_CHECK[k]:c[k]>SCORE_CHECK[k]));s.check={at:this.now(),trades:closed,...c,over};
   const name={slipPct:'진입 미끄러짐',thinPct:'호가 부족 탈락',unreadPct:'급변 채점 실패',coinPct:'캔들 읽기 실패',missedPct:'놓친 봉',latePct:'Binance 자료 지연',binancePct:'Binance 자료 비율'};
   s.check.text=`📋 [점수 단타 · 가상] ${closed}건 1차 점검 (체결과 자료만, 실제 주문 아님)\n진입 미끄러짐 평균 ${p(c.slipPct,2)} · 탈락 포함 가운데 값 ${p(c.medianSlipPct,2)}\n호가 부족 탈락 ${p(c.thinPct)} · 급변 채점 실패 ${p(c.unreadPct)} · 캔들 읽기 실패 ${p(c.coinPct)} · 놓친 봉 ${p(c.missedPct)}\nBinance 자료가 있던 코인 ${p(c.binancePct,0)} · 그중 지연 ${p(c.latePct)}\n${over.length?'정한 한도를 벗어난 것: '+over.map(k=>name[k]).join(', '):'모두 정한 한도 안'}\n수익은 아직 판단하지 않습니다. ${SCORE_REVIEW.trades[0]}건부터 봅니다`;
  }
  const next=SCORE_REVIEW.trades.find(k=>k>(s.review?.step??0));
  if(next&&closed>=next&&(!s.review||s.review.verdict==='OPEN')){
   const x=scoreStats(list,s.capitalUSD),verdict=x.avgLowPct>0?'GOOD':x.avgHighPct<0?'BAD':'OPEN',last=next===SCORE_REVIEW.trades.at(-1);
   s.review={at:this.now(),step:next,trades:closed,verdict,last,winPct:x.winPct,avgPct:x.avgPct,lowPct:x.avgLowPct,highPct:x.avgHighPct,netPct:x.netPct,slipPct:x.slipPct};
   s.review.text=`📋 [점수 단타 · 가상] ${closed}건 수익 점검 (실제 주문 아님)\n승률 ${x.winPct.toFixed(0)}% · 한 건 평균 ${n(x.avgPct,2)}% (우연으로 움직일 수 있는 범위 ${x.avgLowPct===null?'아직 없음':n(x.avgLowPct,2)+'~'+n(x.avgHighPct,2)+'%'}) · 합 원금의 ${n(x.netPct,1)}%\n${verdict==='GOOD'?'이익 쪽으로 보입니다 (이익 없는 방식도 100번에 4~7번은 이렇게 나옵니다). 실계좌에 작은 크기로 넣을지 정할 때입니다':verdict==='BAD'?'손실로 보입니다. 실계좌에는 넣지 않는 것이 맞습니다':last?'끝까지 이익인지 우연인지 가려지지 않았습니다. 실계좌에는 넣지 않는 것이 맞습니다':'아직 이익인지 우연인지 알 수 없습니다. '+SCORE_REVIEW.trades.find(k=>k>next)+'건에서 다시 봅니다'}`;
  }
  for(const v of [s.check,s.review])this.#tell(v);
 }
 #tell(v){
  if(!v||v.toldAt||this.telling||this.now()-v.at>3*SCORE_DAY)return;this.telling=true;
  void Promise.resolve().then(()=>this.notify(v.text)).then(ok=>{if(ok===true){v.toldAt=this.now();this.#save()}}).catch(()=>{}).finally(()=>{this.telling=false});
 }
 status({recent=60}={}){
  const s=this.state,row=t=>({id:t.id,symbol:t.symbol,direction:t.direction,at:t.at,entryAt:t.entryAt,entry:t.entry,usd:t.usd,score:t.score,edge:t.edge,rank:t.rank,slipPct:t.slipPct,driftPct:t.driftPct,trade:t.trade,netUSD:t.trade.net*t.usd,...(t.exitBook?{exitBook:t.exitBook}:{}),...(t.fault?{fault:t.fault}:{})});
  const day=s.scans.filter(x=>x.at>=this.now()-SCORE_DAY),last=s.scans.at(-1)??null,sum=k=>day.reduce((a,x)=>a+(x[k]??0),0),times=day.map(x=>x.ms).sort((a,b)=>a-b);
  return {ok:true,startedAt:s.startedAt,capitalUSD:s.capitalUSD,model:s.model,rules:SCORE_RULES,review:{check:{...SCORE_CHECK,now:this.#check(),result:s.check??null},steps:SCORE_REVIEW.trades,result:s.review??null},...(recent>100?{seen:s.seen??[]}:{}),error:s.error??this.saveError??null,last,totals:s.totals,left:s.left,
   day:{candles:day.length,events:sum('events'),scored:sum('scored'),taken:sum('taken'),failed:sum('failed'),unread:sum('unread'),late:sum('late'),medianMs:times.length?times[times.length>>1]:null},
   books:SCORE_BOOKS.map(b=>{const list=s.trades.filter(t=>t.book===b.key),of=(st,by)=>list.filter(t=>t.trade.status===st).sort((x,y)=>by(y)-by(x)).slice(0,recent).map(row);
    return {...b,stats:scoreStats(list,s.capitalUSD),fills:this.#fills(b.key),before:s.before?.[b.key]??null,open:of('OPEN',t=>t.entryAt),closed:of('CLOSED',t=>t.trade.exitAt)}})};
 }
}
