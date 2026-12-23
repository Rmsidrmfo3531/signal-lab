// 펀딩 정산 순간 기록 (Sung 2026-12-23 21:24 "다른 대안을 꺼내봐야지"). Public data only: no key, no account, no orders, no setting; nothing
// trades on it.
//
// Where funding is far from zero the price moves by about that much at the settlement itself, most of it in the first minute, and part of it
// comes back. One-minute candles do not show the order inside that minute, nor what an order of ours would have been filled at. So at every
// full hour this looks which coins settle with 0.3 % or more, listens to their trades and best bid and ask from 45 seconds before to five
// minutes after (Gate.io's public socket), reads the depth a few times, and writes one line a coin into settle-watch/<KST day>/<hour>.jsonl.
// Half an hour later a second line follows with the rate that was applied and the minutes around it. Off: SETTLE_WATCH=off.
import fs from 'node:fs';
import path from 'node:path';

export const SETTLE_WATCH_URL='wss://fx-ws.gateio.ws/v4/ws/usdt',SETTLE_WATCH_DIR='settle-watch';
export const SETTLE_WATCH=Object.freeze({minRate:.003,maxCoins:12,minVolumeUSD:1e6,leadMs:45_000,lateMs:12_000,bookMs:60_000,tradeMs:300_000,afterMs:31*60_000,depthCoins:6,orderUSD:1500,maxTrades:20_000});
const HOUR=3_600_000,KST=9*HOUR,LEVELS=[.0025,.005,.01,.015,.02,.03,.04,.05,.07,.1],DEPTH_AT=[-8000,1000,4000,15_000,60_000];
const pos=v=>{const n=Number(v);return v!==''&&v!==null&&Number.isFinite(n)&&n>0?n:null},usd=v=>Math.round(v);

/** The coins that settle at `at` with a rate this far from zero, the farthest first. raws: Gate's contract rows. */
export function settlePicks({tickers,raws,at,minRate=SETTLE_WATCH.minRate,minVolumeUSD=SETTLE_WATCH.minVolumeUSD,maxCoins=SETTLE_WATCH.maxCoins}){
 const by=new Map();for(const r of raws)by.set(String(r?.name),r);
 const out=[];
 for(const t of tickers){
  const contract=String(t?.contract??''),raw=by.get(contract),rate=Number(t?.funding_rate),volumeUSD=pos(t?.volume_24h_quote),mult=pos(raw?.quanto_multiplier);
  if(!/^[A-Z0-9]{1,30}_USDT$/.test(contract)||contract==='BTC_USDT'||!mult||raw.in_delisting||!(Math.abs(rate)>=minRate)||!(volumeUSD>=minVolumeUSD))continue;
  if(!(Math.abs(Number(raw.funding_next_apply)*1000-at)<=60_000))continue;
  out.push({contract,rate,hours:Number(raw.funding_interval)/3600||null,volumeUSD:usd(volumeUSD),mult});
 }
 return out.sort((a,b)=>Math.abs(b.rate)-Math.abs(a.rate)||(a.contract<b.contract?-1:1)).slice(0,maxCoins);
}
/** What it costs to take `orderUSD` from a book of twenty levels, in bp of the middle; null where the book is too thin. */
export function takeCost(book,mult,orderUSD=SETTLE_WATCH.orderUSD){
 const mid=pos(book?.mid);if(!mid)return null;
 const side=rows=>{let left=orderUSD,qty=0;for(const [p,s] of rows??[]){const v=Math.min(left,p*s*mult);qty+=v/p;left-=v;if(left<=1e-6)return orderUSD/qty}return null};
 const bp=x=>x===null?null:Math.round(Math.abs(x/mid-1)*1e5)/10;
 return {spread:Math.round(book.spreadBps*10)/10,sell:bp(side(book.levels?.bids)),buy:bp(side(book.levels?.asks))};
}
/** One coin's line. trades: [ms, price, contracts (+ bought, − sold by the taker), received at], books: [ms, bid, bid contracts, ask, ask
 * contracts]. Prices are hundred-thousandths above or below `ref`, the last trade before the settlement (else the middle of the book).
 * sec: the ten seconds before and the sixty after, [low, high, last, USD bought, USD sold, bid, ask]; ten: ten seconds each up to five
 * minutes; down/up: [level, ms until a trade was that far away, USD traded there or beyond in the first minute]. */
export function settleRecord({pick,at,trades,books,depth=[],offsetMs=0}){
 const tr=trades.filter(x=>x[1]>0).sort((a,b)=>a[0]-b[0]),bk=books.filter(x=>x[1]>0&&x[3]>0).sort((a,b)=>a[0]-b[0]);
 const last=tr.filter(x=>x[0]<at).at(-1),quote=bk.filter(x=>x[0]<at).at(-1),ref=last?.[1]??(quote?(quote[1]+quote[3])/2:null);
 const head={v:1,at,contract:pick.contract,rate:pick.rate,hours:pick.hours,volumeUSD:pick.volumeUSD,trades:tr.length};
 if(!ref)return {...head,ref:null};
 const rel=x=>Math.round((x/ref-1)*1e5),value=x=>Math.abs(x[2])*pick.mult*x[1];
 const bucket=(a,b)=>{let lo=null,hi=null,end=null,buy=0,sell=0;for(const x of tr){if(x[0]<a)continue;if(x[0]>=b)break;if(lo===null||x[1]<lo)lo=x[1];if(hi===null||x[1]>hi)hi=x[1];end=x[1];if(x[2]>0)buy+=value(x);else sell+=value(x)}return end===null?[null,null,null,0,0]:[rel(lo),rel(hi),rel(end),usd(buy),usd(sell)]};
 let b=-1;const quoteAt=t=>{while(b+1<bk.length&&bk[b+1][0]<t)b++;return b<0?[null,null]:[rel(bk[b][1]),rel(bk[b][3])]};
 const sec=Array.from({length:70},(_,i)=>{const s=at+(i-10)*1000;return [...bucket(s,s+1000),...quoteAt(s+1000)]});
 const ten=Array.from({length:24},(_,i)=>bucket(at+60_000+i*10_000,at+70_000+i*10_000)),min=tr.filter(x=>x[0]>=at&&x[0]<at+60_000);
 const touch=dir=>LEVELS.map(l=>{const p=ref*(1+dir*l),far=min.filter(x=>dir*(x[1]-p)>=0);return far.length?[l,far[0][0]-at,usd(far.reduce((a,x)=>a+value(x),0))]:null}).filter(Boolean);
 const edge=pickOf=>min.length?(x=>[x[0]-at,rel(x[1])])(min.reduce((a,x)=>pickOf(x[1],a[1])?x:a)):null;
 const lags=tr.map(x=>x[3]+offsetMs-x[0]).filter(Number.isFinite).sort((x,y)=>x-y);
 return {...head,ref:+ref.toPrecision(8),refAgeMs:last?at-last[0]:null,spreadBp:quote?Math.round((quote[3]/quote[1]-1)*1e5)/10:null,
  top:quote?[usd(quote[2]*pick.mult*quote[1]),usd(quote[4]*pick.mult*quote[3])]:null,first:min.length?[min[0][0]-at,rel(min[0][1])]:null,low:edge((x,y)=>x<y),high:edge((x,y)=>x>y),down:touch(-1),up:touch(1),sec,ten,depth,lagMs:lags.length?Math.round(lags[lags.length>>1]):null};
}

export class SettleWatch{
 constructor({directory,market,WebSocketImpl=globalThis.WebSocket,url=SETTLE_WATCH_URL,enabled=true,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms).unref?.()),onRound=()=>{},log=()=>{},...o}){
  Object.assign(this,{market,WebSocketImpl,url,enabled:enabled&&typeof WebSocketImpl==='function',now,sleep,onRound,log,o:{...SETTLE_WATCH,...o}});
  this.dir=path.join(directory,SETTLE_WATCH_DIR);this.lastAt=0;this.running=null;this.ws=null;this.c={rounds:0,coins:0,lines:0,errors:0};this.lastRound=null;this.lastError=null;this.stopped=false;
 }
 start(){if(!this.enabled||this.timer)return;this.timer=setInterval(()=>{this.tick()},5000);this.timer.unref?.()}
 stop(){this.stopped=true;clearInterval(this.timer);this.timer=null;this.#close()}
 #close(){const ws=this.ws;this.ws=null;try{ws?.close()}catch{}}
 #fail(where,e){this.c.errors++;this.lastError={at:this.now(),where,message:String(e?.code||e?.message||e).slice(0,120)};this.log(where,this.lastError.message)}
 /** Called every five seconds; one round an hour, begun 45 to 12 seconds before it or not at all. */
 tick(){
  const t=this.now(),at=(Math.floor(t/HOUR)+1)*HOUR,left=at-t;
  if(!this.enabled||this.stopped||this.running||this.lastAt===at||left>this.o.leadMs||left<this.o.lateMs)return null;
  this.lastAt=at;this.running=this.#round(at).catch(e=>this.#fail('ROUND',e)).finally(()=>{this.running=null;this.#close()});return this.running;
 }
 async #until(t){for(let w=t-this.now();w>0&&!this.stopped;w=t-this.now())await this.sleep(Math.min(w,30_000))}
 #write(at,rows){
  if(!rows.length)return;
  const [day,hour]=new Date(at+KST).toISOString().split('T'),dir=path.join(this.dir,day);
  fs.mkdirSync(dir,{recursive:true});fs.appendFileSync(path.join(dir,hour.slice(0,2)+'.jsonl'),rows.map(r=>JSON.stringify(r)+'\n').join(''));this.c.lines+=rows.length;
 }
 async #round(at){
  const {o,market}=this;await market.loadContracts({force:true});
  const picks=settlePicks({tickers:await market.tickers(),raws:[...market.rawContracts.values()],at,...o});
  this.c.rounds++;this.c.coins+=picks.length;this.lastRound={at,coins:picks.length};if(!picks.length)return;
  const seen=new Map(picks.map(p=>[p.contract,{trades:[],books:[],depth:[]}])),names=picks.map(p=>p.contract);
  const say=(channel,event)=>{try{this.ws?.send(JSON.stringify({time:Math.floor(this.now()/1000),channel,event,payload:names}))}catch(e){this.#fail('SEND',e)}};
  const open=(tries=0)=>{
   const ws=this.ws=new this.WebSocketImpl(this.url);
   ws.addEventListener('open',()=>{if(this.ws!==ws)return;say('futures.trades','subscribe');if(this.now()<at+o.bookMs)say('futures.book_ticker','subscribe')});
   ws.addEventListener('message',e=>{if(this.ws===ws)this.#take(e.data,seen)});
   // A line that breaks is opened again while there is something to hear, a few times.
   ws.addEventListener('close',()=>{if(this.ws!==ws)return;this.ws=null;if(tries<4&&!this.stopped&&this.now()<at+o.tradeMs-5000)open(tries+1)});
   ws.addEventListener('error',()=>{});
  };
  open();
  const depth=Promise.all(DEPTH_AT.map(async ms=>{
   await this.#until(at+ms);
   for(const p of picks.slice(0,o.depthCoins))if(!this.stopped)try{const b=await market.depthBook(p.contract.replace('_',''));const c=b?.mid?takeCost(b,p.mult,o.orderUSD):null;if(c)seen.get(p.contract).depth.push([Math.round((b.sourceTime??this.now())+(Number(market.clockOffsetMs)||0)-at),c.spread,c.sell,c.buy])}catch(e){this.#fail('DEPTH',e)}
  }));
  await this.#until(at+o.bookMs);say('futures.book_ticker','unsubscribe');
  await this.#until(at+o.tradeMs);this.#close();await depth;
  const offsetMs=Number(market.clockOffsetMs)||0;
  this.#write(at,picks.map(pick=>settleRecord({pick,at,offsetMs,...seen.get(pick.contract)})));seen.clear();
  await this.#until(at+o.afterMs);if(this.stopped)return;
  const rows=[];
  for(const p of picks)try{
   const symbol=p.contract.replace('_',''),funding=await market.fundingHistory(symbol,{limit:4}),k=(await market.klines(symbol,'1m',95,{priority:false})).filter(r=>Number(r[0])>=at-HOUR&&Number(r[0])<at+HOUR/2);
   rows.push({v:1,kind:'after',at,contract:p.contract,applied:funding.find(f=>Math.abs(f.t-at)<HOUR/4)?.rate??null,m1:k.map(r=>[Math.round((Number(r[0])-at)/60_000),+r[1],+r[2],+r[3],+r[4]])});
  }catch(e){this.#fail('AFTER',e)}
  this.#write(at,rows);
  try{this.onRound()}catch{}
 }
 #take(data,seen){
  let m;try{m=JSON.parse(typeof data==='string'?data:Buffer.from(data).toString('utf8'))}catch{return}
  if(m?.event!=='update'||!m.result)return;const here=this.now();
  if(m.channel==='futures.trades')for(const x of Array.isArray(m.result)?m.result:[m.result]){
   // Trades of the insurance fund and of forced reductions have prices of their own and are in no candle.
   const s=seen.get(x?.contract),t=Number(x?.create_time_ms)||Number(x?.create_time)*1000,p=pos(x?.price),q=Number(x?.size);
   if(s&&!x.is_internal&&t>0&&p&&q&&s.trades.length<this.o.maxTrades)s.trades.push([t,p,q,here]);
  }
  else if(m.channel==='futures.book_ticker'){
   const x=m.result,s=seen.get(x?.s),b=pos(x?.b),a=pos(x?.a);
   if(s&&b&&a&&s.books.length<this.o.maxTrades)s.books.push([Number(x.t)||here,b,Number(x.B)||0,a,Number(x.A)||0]);
  }
 }
 status(){return {enabled:this.enabled,...this.c,running:Boolean(this.running),lastRound:this.lastRound,lastError:this.lastError}}
 /** For the report repository: the rounds of the last two days that are finished. */
 files(){
  const out={},from=this.now()-2*24*HOUR;
  try{
   for(const day of fs.readdirSync(this.dir))for(const f of fs.readdirSync(path.join(this.dir,day))){
    const at=Date.parse(`${day}T${f.slice(0,2)}:00:00Z`)-KST;
    if(/^\d\d\.jsonl$/.test(f)&&at>=from&&!(this.running&&at===this.lastAt))out[`scalp-gate/settle-watch/${day}/${f}`]=fs.readFileSync(path.join(this.dir,day,f),'utf8');
   }
  }catch{}
  return out;
 }
}
