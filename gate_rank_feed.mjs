// 점수 롱·숏 · 시세 (gate_rank.mjs). What the score needs, from public addresses only: Gate.io's contracts, tickers, 5m candles, funding and order books, and of
// Binance the hourly candles with the takers' side, the premium, open interest and the long/short ratios. No key, no account, no order client.
//
// The figures look back thirty days, so the hours of some 200 coins are kept in a file of their own and only what is new is read. Every hour is made from the
// same twelve 5m candles as in the study. What could not be read is said (`unread`): such a coin is compared with the others but no trade is decided on it.
import fs from 'node:fs';
import path from 'node:path';
import {GATEIO_HOST,startSpacedQueue} from './gateio_market.mjs';
import {readLimitedJSON} from './bingx_market.mjs';
import {FLOW_COLUMNS,PRICE_FIGURES,RANK_BAR,RANK_EPOCH,RANK_HOUR,RANK_KEEP,RANK_UNIVERSE,flowFigures,priceFigures,rankBtc,rankCoin,rankNext,rankPush,rankTime,rankTurnover} from './gate_rank.mjs';

export const RANK_HOURS_FILE='gate-rank-hours.bin';
const FC=FLOW_COLUMNS.length,NC=24,fin=Number.isFinite,DAY=24,SEC=1000,BTC='BTC_USDT',LVOL=PRICE_FIGURES.indexOf('lvol'),GREW=PRICE_FIGURES.indexOf('vs168'),NAN=Number.NaN;
/** Money kept in place, not coins that go up and down. */
export const RANK_STABLE=Object.freeze(new Set(['BUSD','FDUSD','TRYB','USD1','UST','USDC','DAI','TUSD','USDE','PYUSD','USDD','EURT','EURC','FRAX','USTC'].map(x=>x+'_USDT')));
/** Coins that have another name on Binance. */
const ALIAS=Object.freeze({MEMECOIN:['MEMEUSDT'],BEAMX:['BEAMXUSDT'],NEIROCTO:['NEIROUSDT'],LUNA:['LUNA2USDT','LUNAUSDT'],TSTBSC:['TSTUSDT'],DODO:['DODOXUSDT','DODOUSDT']});
/** A coin is read when it traded this much in a day, or did so on average when it was last looked at: well below what a seat needs. */
export const RANK_READ=Object.freeze({dayUSD:6e5,keepUSD:6e5,dropUSD:3e5,maxUnreadPct:6,parallelGate:4,parallelBinance:8,twinHours:24,oldest:9900});
const code=e=>String(e?.code||e?.message||'FAILED').replace(/[^\w .:-]/g,'').slice(0,60);
/** Several calls at a time, every one tried. */
export async function eachOf(list,parallel,fn){let i=0;await Promise.all(Array.from({length:Math.min(parallel,list.length)},async()=>{while(i<list.length)await fn(list[i++])}))}
/** Gate.io coin -> what it may be called on Binance. info: /fapi/v1/exchangeInfo. */
export function rankNames(info){
 if(!Array.isArray(info?.symbols)||!info.symbols.length)throw Error('BINANCE_INFO_SCHEMA');
 const by=new Map(),live=new Set(),put=(k,s)=>{if(!k)return;const l=by.get(k)??by.set(k,[]).get(k);if(!l.includes(s))l.push(s)};
 for(const s of info.symbols){
  if(s?.status!=='TRADING'||s.contractType!=='PERPETUAL'||!/USDT$/.test(s.symbol??''))continue;
  live.add(s.symbol);const base=s.symbol.slice(0,-4).replace(/^(1000000|10000|1000|1M)(?=[A-Z])/,'');put(base,s.symbol);put(base.replace(/\d+$/,''),s.symbol);
 }
 return {live,of:gate=>{const b=gate.slice(0,-5);return [...new Set([...(by.get(b)??[]),...(ALIAS[b]??[]).filter(s=>live.has(s))])].sort()}};
}
const isCoin=c=>c?.contract_type===''&&c.status==='trading'&&!c.in_delisting&&(c.type===undefined||c.type==='direct')&&/_USDT$/.test(c.name??'')&&!RANK_STABLE.has(c.name)&&Number(c.quanto_multiplier)>0;
/** How far two price lists are apart but for a power of ten: the middle one of the hours both have, null with fewer than six. */
export function rankLevel(a,b){
 const l=[];for(let i=0;i<a.length;i++){const r=Math.log(a[i]/b[i]);if(fin(r))l.push(Math.abs(r-Math.round(r/Math.LN10)*Math.LN10))}
 if(l.length<6)return null;l.sort((x,y)=>x-y);const m=l.length>>1;return l.length%2?l[m]:(l[m-1]+l[m])/2;
}

/** Gate.io's public futures addresses through a spaced queue of their own: read(path, query). GET only. */
export function gatePublicReader({minIntervalMs=200,maxInFlight=4,timeoutMs=10_000,fetcher=globalThis.fetch,now=Date.now}={}){
 const queue=startSpacedQueue(minIntervalMs,{maxInFlight,now});
 return (path,query={})=>queue(async()=>{
  const q=new URLSearchParams(query).toString(),r=await fetcher(`${GATEIO_HOST}/api/v4/futures/usdt${path}${q?'?'+q:''}`,{method:'GET',redirect:'error',signal:AbortSignal.timeout(timeoutMs),headers:{Accept:'application/json'}});
  if(!r.ok){if(r.status===429)queue.backoff(2000);throw Error('HTTP_'+r.status)}
  return readLimitedJSON(r);
 },{priority:path==='/order_book'});
}
export class GateRankFeed{
 /** read(path, query): one spaced public GET of Gate.io's futures. binance(path, until): one that waits for its turn. busy(): something else reads the candles of Gate.io right now. starts: that of models/gate_rank_4h.json, what each coin was when the study ended: {at: hour, coins: {name: [first hour, first price, highest price, four slow means]}}. */
 constructor({read,binance,starts,directory=null,busy=()=>false,now=Date.now,log=()=>{},sleep=ms=>new Promise(r=>setTimeout(r,ms))}){
  if(typeof read!=='function'||typeof binance!=='function')throw Error('RANK_FEED_REQUIRED');
  Object.assign(this,{read,binance,starts:starts??{at:0,coins:{}},busy,now,log,sleep});
  this.file=directory?path.join(directory,RANK_HOURS_FILE):null;this.coins=new Map();this.names=null;this.namesAt=0;this.checked=new Map();this.seen=[];this.saveError=null;this.#load();
 }

 // ---- The file --------------------------------------------------------------------------------------------------------
 #load(){
  if(!this.file||!fs.existsSync(this.file))return;
  try{
   const b=fs.readFileSync(this.file),n=b.readUInt32LE(0),head=JSON.parse(b.toString('utf8',4,4+n));if(head.v!==1)throw Error('RANK_HOURS_VERSION');
   let at=4+n;const take=(T,count)=>{const bytes=count*T.BYTES_PER_ELEMENT;if(at+bytes>b.length)throw Error('RANK_HOURS_SHORT');const a=new Uint8Array(bytes);a.set(b.subarray(at,at+bytes));at+=bytes;return new T(a.buffer)};
   for(const c of head.coins){
    const coin=rankCoin(c);coin.count=c.count;coin.rows.set(take(Float64Array,c.count*NC));const flow=c.flow?{...c.flow,rows:new Float32Array(FC*RANK_KEEP)}:null;if(flow)flow.rows.set(take(Float32Array,flow.count*FC));
    this.coins.set(c.name,{name:c.name,coin,turnover:c.turnover??null,funding:new Map(c.funding),fundingTo:c.fundingTo??null,flow,twinAt:c.twinAt??null});
   }
  }catch(e){this.coins.clear();this.loadError=code(e);this.log('[GATE_RANK] hours',code(e))}
 }
 /** Some 40 MB, written beside the rest of the server. Nothing changes the hours between two looks. */
 async save(){
  if(!this.file)return;
  try{
   const parts=[],coins=[...this.coins.values()].map(e=>{const c=e.coin;parts.push(Buffer.from(c.rows.buffer,0,c.count*NC*8));if(e.flow)parts.push(Buffer.from(e.flow.rows.buffer,0,e.flow.count*FC*4));
    return {name:e.name,from:c.from,open:c.open,first:c.first,count:c.count,last:c.last,...(c.carry?{top:c.carry.top,means:c.carry.means}:{}),turnover:e.turnover,funding:[...e.funding],fundingTo:e.fundingTo,twinAt:e.twinAt,flow:e.flow?{name:e.flow.name,first:e.flow.first,count:e.flow.count}:null}});
   const head=Buffer.from(JSON.stringify({v:1,at:this.now(),coins})),size=Buffer.alloc(4);size.writeUInt32LE(head.length);
   await fs.promises.mkdir(path.dirname(this.file),{recursive:true});const tmp=this.file+'.tmp',f=await fs.promises.open(tmp,'w',0o600);
   try{let list=[size,head,...parts],total=0;for(const b of list)total+=b.length;for(let i=0;i<list.length;i+=64){const l=list.slice(i,i+64),want=l.reduce((n,b)=>n+b.length,0),{bytesWritten}=await f.writev(l);if(bytesWritten!==want)throw Error('RANK_HOURS_WRITE');total-=bytesWritten}if(total)throw Error('RANK_HOURS_WRITE');await f.sync()}finally{await f.close()}
   await fs.promises.rename(tmp,this.file);this.saveError=null;
  }catch(e){this.saveError=code(e);this.log('[GATE_RANK] save',this.saveError)}
 }

 // ---- Gate.io ---------------------------------------------------------------------------------------------------------
 /** Closed candles from `from` up to `to` (ms, not included): Map of 5m slot since 2021 -> [open, high, low, close, money]. */
 async bars(contract,from,to){
  const out=new Map(),mult=Number(contract.quanto_multiplier);
  for(let a=from;a<to;a+=1900*RANK_BAR){
   // The last candle of an answer is cut off at `to`: it belongs to the next stretch and is dropped here.
   const b=Math.min(a+1900*RANK_BAR,to),l=await this.read('/candlesticks',{contract:contract.name,interval:'5m',from:a/SEC,to:b/SEC});if(!Array.isArray(l))throw Error('RANK_CANDLES_SCHEMA');
   for(const k of l){const t=Number(k.t)*SEC,o=Number(k.o),h=Number(k.h),x=Number(k.l),c=Number(k.c),v=Number(k.v);if(t>=a&&t<b&&o>0&&h>0&&x>0&&c>0&&v>=0)out.set((t-RANK_EPOCH)/RANK_BAR,[o,h,x,c,v*c*mult])}
  }
  return out;
 }
 #push(e,bars,hour){
  const c=e.coin,st=this.starts.coins[e.name];
  while(rankNext(c)<hour){const h=rankNext(c);
   // From here on the highest price and the slow means are those of the study; before it they were not asked for.
   if(st&&h===this.starts.at&&c.first<h)c.carry={top:st[2],means:st.slice(3)};
   rankPush(c,Array.from({length:12},(_,i)=>bars.get(h*12+i)??null))}
 }
 /** The highest price and the slow means of a coin at the hour `to`, carried on from `from` over its hourly candles. */
 async #roll(contract,state,from,to){
  let {top,means}=state,last=null;
  for(let a=from;a<to;a+=1900){
   const b=Math.min(a+1900,to),l=await this.read('/candlesticks',{contract:contract.name,interval:'1h',from:rankTime(a)/SEC,to:rankTime(b)/SEC}),by=new Map((Array.isArray(l)?l:[]).map(k=>[Math.round((Number(k.t)*SEC-RANK_EPOCH)/RANK_HOUR),k]));
   for(let h=a;h<b;h++){const k=by.get(h),c=Number(k?.c);if(c>0){last=Math.log(Math.fround(c));top=Math.max(top,Math.fround(Number(k.h)))}if(last===null)continue;const x=last;means=means?means.map((m,i)=>{const w=2/([12,48,200,800][i]+1);return (1-w)*m+w*x}):[x,x,x,x]}
  }
  return {top,means};
 }
 async #create(contract,hour){
  const name=contract.name,st=this.starts.coins[name],at=this.starts.at;let from=st?.[0],open=st?.[1],state=st?{top:st[2],means:st.slice(3)}:null,since=at;
  if(!st){
   // Listed after the study ended, or not in it: its first traded candle. Gate.io gives the last 10,000 of a kind, 416 days of hours and 34 of five minutes: of a coin that is older, the oldest there is.
   const born=Math.max(0,hour-RANK_READ.oldest,Math.floor((Math.max(Number(contract.launch_time)||0,Number(contract.create_time)||0)*SEC-RANK_EPOCH)/RANK_HOUR));let k=null;
   for(let a=born;a<hour&&!k;a+=1900)k=(await this.read('/candlesticks',{contract:name,interval:'1h',from:rankTime(a)/SEC,to:rankTime(Math.min(a+1900,hour))/SEC})).find(x=>Number(x.v)>0);
   if(!k)throw Error('RANK_NEVER_TRADED');
   from=Math.round((Number(k.t)*SEC-RANK_EPOCH)/RANK_HOUR);const l=hour-from<RANK_KEEP?await this.bars(contract,rankTime(from),rankTime(from+1)):new Map();open=[...l].sort((a,b)=>a[0]-b[0]).find(([,x])=>x[4]>0)?.[1][0]??Number(k.o);since=from;
  }
  const first=Math.max(from,hour-RANK_KEEP);
  if(first>since)state=await this.#roll(contract,state??{top:-Infinity,means:null},since,first);
  const lead=first>from?2:0,bars=await this.bars(contract,rankTime(first)-lead*RANK_BAR,rankTime(hour)),p=bars.get(first*12-1)?.[3],q=bars.get(first*12-2)?.[3];
  const carry=first>from&&first>=since&&state?.means?state:{top:null,means:null},coin=rankCoin({from,open,first,...carry,last:lead&&p?{c:Math.fround(p),r:q?Math.log(Math.fround(p))-Math.log(Math.fround(q)):0}:null});
  return {name,coin,turnover:null,funding:new Map(),fundingTo:null,flow:null,twinAt:null,bars};
 }
 /** Brings the hours of a coin up to `hour`. Throws when its last candle is not out yet. */
 async #price(contract,hour){
  let e=this.coins.get(contract.name);if(e&&rankNext(e.coin)<hour-480)e=null;
  if(e&&rankNext(e.coin)>=hour)return e;
  const made=e?null:await this.#create(contract,hour),bars=made?made.bars:await this.bars(contract,rankTime(rankNext(e.coin)),rankTime(hour));
  if(!bars.has(hour*12-1))throw Error('CANDLES_NOT_READY');
  if(made){delete made.bars;e=made}this.#push(e,bars,hour);this.coins.set(contract.name,e);return e;
 }
 async #funding(e,contract,hour){
  if(e.fundingTo===hour)return;
  const n=e.fundingTo===null?1000:Math.min(1000,Math.max(5,hour-e.fundingTo+3)),step=Number(contract.funding_interval),next=Number(contract.funding_next_apply),due=step>0&&[next,next-step].includes(rankTime(hour)/SEC),m=new Map();
  for(let i=0;;i++){
   const l=await this.read('/funding_rate',{contract:contract.name,limit:n});if(!Array.isArray(l))throw Error('RANK_FUNDING_SCHEMA');
   m.clear();for(const x of l){const h=Math.round((Number(x.t)*SEC-RANK_EPOCH)/RANK_HOUR),r=Number(x.r);if(fin(h)&&fin(r)&&h<=hour)m.set(h,(m.get(h)??0)+r)}
   // One that is settled at this very hour is waited for, but not for long: it is one of some hundred that count.
   if(!due||m.has(hour)||i>=3||this.now()>rankTime(hour)+RANK_HOUR/2)break;await this.sleep(8000);
  }
  for(const [h,r] of m)e.funding.set(h,r);for(const h of e.funding.keys())if(h<=hour-RANK_KEEP)e.funding.delete(h);e.fundingTo=hour;
 }

 // ---- Binance ---------------------------------------------------------------------------------------------------------
 async #nameList(until){
  if(!this.names||this.now()-this.namesAt>DAY*RANK_HOUR){try{this.names=rankNames(await this.#try(()=>this.binance('/fapi/v1/exchangeInfo',until),until));this.namesAt=this.now()}catch(e){if(!this.names)throw e;this.namesAt=this.now()-(DAY-1)*RANK_HOUR}}
  return this.names;
 }
 /** One answer of Binance, asked for again while the newest figure is not out yet. ok: is it there? */
 async #ask(p,until,ok=()=>true){
  for(let i=0;;i++){
   const x=await this.#try(()=>this.binance(p,until),until);if(!Array.isArray(x))throw Error('BINANCE_SCHEMA');if(ok(x))return x;
   if(i>=6||this.now()+5000>until)throw Error('BINANCE_NOT_READY');await this.sleep(5000);
  }
 }
 /** Hours [from, hour) of one symbol: a Float32Array of FLOW_COLUMNS an hour. Hours further back than a day and a half have their positions of five minutes later, the only ones Binance still gives in one read. */
 async #flowRows(name,from,hour,until){
  const n=hour-from,over=Math.max(0,this.now()-rankTime(hour)),far=n+Math.ceil(over/RANK_HOUR)+1,rows=new Float32Array(n*FC).fill(NAN),q='symbol='+encodeURIComponent(name),put=(h,c,v)=>{const i=h-from;if(i>=0&&i<n)rows[i*FC+c]=v},hourOf=t=>Math.floor((Number(t)-RANK_EPOCH)/RANK_HOUR),has=l=>l.some(k=>hourOf(k[0])===hour-1);
  for(const k of await this.#ask(`/fapi/v1/klines?${q}&interval=1h&limit=${Math.min(1000,far)}`,until,has)){const h=hourOf(k[0]);if(h<hour){put(h,0,Number(k[4]));put(h,1,Number(k[7]));put(h,2,Number(k[8]));put(h,3,Number(k[10]))}}
  for(const k of await this.#ask(`/fapi/v1/premiumIndexKlines?${q}&interval=1h&limit=${Math.min(180,far)}`,until,l=>!l.length||has(l))){const h=hourOf(k[0]);if(h<hour)put(h,4,Number(k[4]))}
  const last=rankTime(hour)-RANK_BAR,want=n*12+Math.ceil(over/RANK_BAR)+2,fresh=Math.min(500,want),cover=want>500,out=l=>!l.length||l.some(x=>Number(x.timestamp)>=last);
  // Binance keeps thirty days of these. What it does not give of the past stays empty: the figures know how to do without.
  const older=async(p,end,step)=>{const since=Math.max(end-499*step,this.now()-29.5*DAY*RANK_HOUR);if(since>=end)return [];try{return await this.#ask(`${p}&startTime=${Math.ceil(since)}&endTime=${end}`,until)}catch(e){this.log('[GATE_RANK] older',name,code(e));return []}};
  const positions=async(p,cols,take)=>{
   // What is kept of an hour is what was out five minutes before it ended.
   const l=await this.#ask(`/futures/data/${p}?${q}&period=5m&limit=${fresh}`,until,out),best=new Map();for(const x of l){const t=Number(x.timestamp),h=hourOf(t);if(t<=last&&(!best.has(h)||best.get(h)[0]<t))best.set(h,[t,x])}
   for(const [h,[,x]] of best)take(x).forEach((v,i)=>put(h,cols[i],v));
   if(cover&&l.length){let end=Math.min(...l.map(x=>Number(x.timestamp)));for(let page=0;page<2;page++){const o=await older(`/futures/data/${p}?${q}&period=1h&limit=500`,end,RANK_HOUR);if(!o.length)break;for(const x of o){const h=hourOf(x.timestamp)-1;if(!best.has(h))take(x).forEach((v,i)=>put(h,cols[i],v))}const e=Math.min(...o.map(x=>Number(x.timestamp)))-1;if(!(e<end)||hourOf(e)<=from)break;end=e}}
  };
  await positions('openInterestHist',[5,6],x=>[Number(x.sumOpenInterest),Number(x.sumOpenInterestValue)]);
  for(const [p,c] of [['topLongShortAccountRatio',7],['topLongShortPositionRatio',8],['globalLongShortAccountRatio',9]])await positions(p,[c],x=>[Number(x.longShortRatio)]);
  // The takers' ratio: the mean of its logarithm over the hour. Three days are looked back at.
  const tk=await this.#ask(`/futures/data/takerlongshortRatio?${q}&period=5m&limit=${fresh}`,until,out),old=cover&&tk.length?await older(`/futures/data/takerlongshortRatio?${q}&period=5m&limit=500`,Math.min(...tk.map(x=>Number(x.timestamp)))-1,RANK_BAR):[],sum=new Map();
  for(const x of [...old,...tk]){const t=Number(x.timestamp);if(t>last)continue;const h=hourOf(t),v=Math.log(Math.min(1e3,Math.max(1e-3,Number(x.buySellRatio)))),s=sum.get(h)??sum.set(h,[0,0]).get(h);s[0]+=fin(v)?v:0;s[1]++}
  for(const [h,[s,k]] of sum)put(h,10,s/k);
  return rows;
 }
 /** Seven days of a coin's trade on Gate.io as a share of the same on Binance: tells a coin whose trade grew on Gate.io alone. */
 #share(e,F,hour){let g=0,b=0;for(let h=Math.max(hour-168,F.first,e.coin.first);h<hour;h++){const v=F.rows[(h-F.first)*FC+1];if(v>0){b+=v;g+=e.coin.rows[(h-e.coin.first)*NC+4]}}return b>0?g/b:null}
 #level(e,rows,first,hour){const n=24,a=[],b=[];for(let h=hour-n;h<hour;h++){const i=h-first,j=h-e.coin.first;a.push(i>=0?rows[i*FC]:NAN);b.push(j>=0?e.coin.rows[j*NC+3]:NAN)}return rankLevel(a,b)}
 /** Brings Binance's hours of a coin up to `hour`. Its twin is found by name and by price, with what is known at that hour. */
 async #flow(e,hour,until){
  const names=await this.#nameList(until),F=e.flow;
  if(F&&names.live.has(F.name)&&F.first+F.count>hour-480){
   const next=F.first+F.count;if(next<hour){const add=await this.#flowRows(F.name,next,hour,until),k=hour-next,over=F.count+k-RANK_KEEP;if(over>0){F.rows.copyWithin(0,over*FC,F.count*FC);F.first+=over;F.count-=over}F.rows.set(add,F.count*FC);F.count+=k;this.#note(e.name,F,hour)}
   if(this.#level(e,F.rows,F.first,hour)<=.05)return;
   // Not the same coin any more, or a price gone astray: another one is looked for, but not at every hour.
   if(e.twinAt!==null&&hour-e.twinAt<RANK_READ.twinHours)return;
  }else if(!F&&e.twinAt!==null&&hour-e.twinAt<RANK_READ.twinHours)return;
  let best=null;const from=hour-RANK_KEEP;
  for(const name of names.of(e.name)){
   const q='symbol='+encodeURIComponent(name),l=await this.#ask(`/fapi/v1/klines?${q}&interval=1h&limit=26`,until),x=new Float32Array(24*FC).fill(NAN);
   for(const k of l){const i=Math.floor((Number(k[0])-RANK_EPOCH)/RANK_HOUR)-(hour-24);if(i>=0&&i<24)x[i*FC]=Number(k[4])}
   const d=this.#level(e,x,hour-24,hour);if(d!==null&&d<=.05&&(!best||d<best.d))best={name,d};
  }
  e.twinAt=hour;
  if(!best){e.flow=null;return}
  if(best.name===F?.name&&F.first+F.count===hour)return;
  const rows=new Float32Array(FC*RANK_KEEP),got=await this.#flowRows(best.name,from,hour,until);rows.set(got);e.flow={name:best.name,first:from,count:hour-from,rows};this.#note(e.name,e.flow,hour);
 }
 /** Binance's figures as they were read, those of the newest round, to be held against its archive a day later. */
 #note(gate,F,hour){const i=(hour-1-F.first)*FC;this.seen.push([F.name,rankTime(hour-1),...Array.from(F.rows.subarray(i,i+FC),v=>fin(v)?+v.toPrecision(7):null)]);if(this.seen.length>RANK_UNIVERSE.seats)this.seen.splice(0,this.seen.length-RANK_UNIVERSE.seats)}

 // ---- One look --------------------------------------------------------------------------------------------------------
 /** The scalp's own scan of the same candles goes first: a minute at most each time, and not past `end`. */
 async #way(end){const stop=Math.min(end,this.now()+60_000);while(this.busy()&&this.now()<stop)await this.sleep(2000)}
 async #try(fn,until){for(let i=0;;i++){try{return await fn()}catch(e){if(i>=(until===Infinity?4:8)||this.now()+1500>until)throw e;await this.sleep(Math.min(15_000,1500*(i+1)))}}}
 /**
  * Everything about the full hour `hour`, read by `until` (ms): {hour, seats: [{name, symbol, seat, turnover, price, flow, none, ageHours, grew, share, twin, unread}], unread, ms, priced, waited}. priced: the part of ms until Gate.io's
  * prices were read; waited: how long Binance's reads stood in line (patientBinance). grew: its trade of seven
  * days against that of thirty. The first look at a coin reads
  * its thirty days, so an empty store takes a quarter of an hour. Throws when too much is missing.
  */
 async look(hour,until=Infinity){
  const t0=this.now(),way=until===Infinity?Infinity:t0+90_000,wait=this.binance.waited;if(wait)Object.assign(wait,{times:0,used:0});await this.#way(way);
  const raw=await this.#try(()=>this.read('/contracts',{}),until),tick=await this.#try(()=>this.read('/tickers',{}),until);if(!Array.isArray(raw)||!Array.isArray(tick))throw Error('RANK_CONTRACTS_SCHEMA');
  const list=raw.filter(isCoin),by=new Map(list.map(c=>[c.name,c])),day=new Map(tick.map(t=>[t.contract,Number(t.volume_24h_quote)]));if(list.length<100||!by.has(BTC))throw Error('RANK_CONTRACTS_SHORT');
  this.contracts=by;for(const n of [...this.coins.keys()])if(!by.has(n))this.coins.delete(n);
  const fail=new Map(),miss=(n,w)=>fail.set(n,[...(fail.get(n)??[]),w]);
  // A coin that is not kept yet and traded little today may still have had a large week: its daily candles tell, once a day.
  const fresh=list.filter(c=>!this.coins.has(c.name)&&!(day.get(c.name)>=RANK_READ.dayUSD)&&day.get(c.name)>=5e4&&!(hour-this.checked.get(c.name)<DAY));
  const week=new Set();if(until===Infinity)await eachOf(fresh,RANK_READ.parallelGate,async c=>{try{const l=await this.read('/candlesticks',{contract:c.name,interval:'1d',limit:8});this.checked.set(c.name,hour);if(l.slice(-8).reduce((a,k)=>a+Number(k.v)*Number(k.c)*Number(c.quanto_multiplier),0)/7>=RANK_READ.dayUSD)week.add(c.name)}catch{}});
  const ask=list.filter(c=>c.name===BTC||day.get(c.name)>=RANK_READ.dayUSD||this.coins.get(c.name)?.turnover>=RANK_READ.keepUSD||week.has(c.name));
  // The newest hour of coins that were kept comes first, a coin's thirty days after that.
  ask.sort((a,b)=>Number(this.coins.has(b.name))-Number(this.coins.has(a.name))||(day.get(b.name)||0)-(day.get(a.name)||0));
  await eachOf(ask,RANK_READ.parallelGate,async c=>{await this.#way(way);try{const e=await this.#try(()=>this.#price(c,hour),until);e.turnover=rankTurnover(e.coin,hour,{...RANK_UNIVERSE,minTurnover:0})}catch(err){miss(c.name,'price:'+code(err))}});
  for(const [n,e] of this.coins)if(n!==BTC&&(e.turnover??0)<RANK_READ.dropUSD&&!(day.get(n)>=RANK_READ.dayUSD))this.coins.delete(n);
  const seats=[];for(const c of ask){const e=this.coins.get(c.name);if(!e||rankNext(e.coin)!==hour)continue;const v=rankTurnover(e.coin,hour);if(v!==null)seats.push([v,e,c])}
  // Alike in turnover: by name, as in the study.
  seats.sort((a,b)=>b[0]-a[0]||(a[1].name<b[1].name?-1:1));seats.length=Math.min(seats.length,RANK_UNIVERSE.seats);
  // A coin that could not be read and had a seat before leaves its place to the next one: how many of those there are is part of what is missing.
  const lost=[...fail.keys()].filter(n=>(this.coins.get(n)?.turnover??day.get(n)??0)>=RANK_UNIVERSE.minTurnover).length;
  const priced=this.now()-t0;
  await Promise.all([eachOf(seats,2,async([,e,c])=>{await this.#way(way);try{await this.#try(()=>this.#funding(e,c,hour),until)}catch(err){miss(e.name,'funding:'+code(err))}}),
   eachOf(seats,RANK_READ.parallelBinance,async([,e])=>{try{await this.#flow(e,hour,until)}catch(err){miss(e.name,'binance:'+code(err))}})]);
  const btcAt=this.coins.get(BTC);if(!btcAt||rankNext(btcAt.coin)!==hour)throw Error('RANK_BTC_MISSING');
  const btc=rankBtc(btcAt.coin,hour),out=[];
  for(const [seat,[turnover,e,c]] of seats.entries()){
   if(seat%10===9)await new Promise(setImmediate);
   const price=priceFigures(e.coin,hour,btc,e.funding),F=e.flow,ok=F&&F.first+F.count===hour&&this.#level(e,F.rows,F.first,hour)<=.05,a=ok?Math.max(0,F.count-726):0;
   out.push({name:e.name,symbol:e.name.replace('_',''),seat,turnover,price,flow:ok&&price?flowFigures(F.rows.subarray(a*FC,F.count*FC),price[LVOL]):null,none:e.name===BTC,ageHours:hour-e.coin.from,grew:price?Math.exp(price[GREW]):null,share:ok?this.#share(e,F,hour):null,twin:ok?F.name:null,...(fail.has(e.name)?{unread:fail.get(e.name)}:{}),close:e.coin.rows[(e.coin.count-1)*NC+3],contract:c});
  }
  const unread=out.filter(s=>s.unread||!s.price).length+lost,result={hour,seats:out,asked:ask.length,unread,lost,failed:[...fail.keys()],why:[...new Set([...fail.values()].flat())].slice(0,6),ms:this.now()-t0,priced,...(wait?{waited:{...wait}}:{})};
  await this.save();if(out.length<25||unread>Math.max(3,out.length*RANK_READ.maxUnreadPct/100))throw Object.assign(Error('RANK_LOOK_INCOMPLETE'),{result});
  return result;
 }
 /** Is everything that a look needs kept up to a day ago or less? Else the next look has to read thirty days and is not on time. */
 ready(hour){let n=0,old=0;for(const e of this.coins.values())if(e.turnover>=RANK_UNIVERSE.minTurnover){n++;if(hour-rankNext(e.coin)>30)old++}return n>=50&&old<=n*.03}
 /** The order book: {bid, ask, mid, bids, asks} with [price, contracts], best first. */
 async book(name){
  const b=await this.read('/order_book',{contract:name,limit:50}),l=x=>(Array.isArray(x)?x:[]).map(r=>[Number(r.p),Number(r.s)]).filter(([p,s])=>p>0&&s>0),bids=l(b?.bids),asks=l(b?.asks);
  if(!bids.length||!asks.length||!(asks[0][0]>=bids[0][0]))throw Error('RANK_BOOK_EMPTY');
  return {at:this.now(),bid:bids[0][0],ask:asks[0][0],mid:(bids[0][0]+asks[0][0])/2,bids,asks};
 }
 async fundingSince(name,limit=60){return (await this.read('/funding_rate',{contract:name,limit})).map(x=>({t:Number(x.t)*SEC,rate:Number(x.r)})).filter(x=>fin(x.t)&&fin(x.rate)).sort((a,b)=>a.t-b.t)}
 contract(name){return this.contracts?.get(name)??null}
 /** Does Gate.io list the coin at this moment? Asked anew. Throws when that cannot be read. */
 async listed(name){const l=await this.read('/contracts',{});if(!Array.isArray(l)||l.length<100)throw Error('RANK_CONTRACTS_SCHEMA');return l.some(c=>c?.name===name&&c.status==='trading')}
}
