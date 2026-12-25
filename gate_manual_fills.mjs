// Gate 수동 체결 알림 (Sung 2026-12-25 17:57 "그리고 수동 매매를 진행하는데 체결 알림도 오게 해줘"): a Telegram message for every
// order the user fills by hand on the Gate.io real account: entry, add, part close, whole close, take profit and stop. On the
// Gate.io app and web as well as the order panel of this server.
//
// Read-only GETs: the account's own trades (/futures/usdt/my_trades, every coin in one call, about every 2 s), the order a
// fill belongs to, the price orders that went off (for 익절 / 손절) and the position list, for 10 s after a fill and every 10 s. Nothing
// here places, changes or cancels an order, and nothing that trades reads it.
//
//  - The trades of the automatic strategies (단타, 급락 그물, 처진 알트 숏) are left out: by their order text, and for their stops
//    on the venue, whose orders carry no text of theirs, by the number of the price order. When that cannot be told on a side
//    a strategy keeps a stop on, nothing is sent (counted in status().unsure): theirs must never read as 수동.
//  - One message per order, not per fill: an order matched in pieces waits until it is over; one that keeps resting is told
//    after 10 s with how much of it filled, then once a minute at most.
//  - Gate.io keeps one position per coin and side. What a strategy holds there (the BTC long of 처진 알트 숏) is taken off, as in the
//    minute summary (splitWeakShare).
//  - gate-manual-fills.json keeps which fills were read and which are still to be told: a restart neither repeats nor loses
//    one. The very first start only notes what is there.
import fs from 'node:fs';
import path from 'node:path';
import {atomicWriteStore,readStore} from './persistence.mjs';
import {displaySymbol} from './public/symbol_display.js';

export const GATE_MANUAL_FILLS_FILE='gate-manual-fills.json';
/** Header with which Gate.io states sizes in full. Without it 0.5 contracts read as 0. */
export const GATE_EXACT_SIZES=Object.freeze({'X-Gate-Size-Decimal':'1'});
export const gateManualFillsEnabled=(env=process.env)=>!['off','false','0','no'].includes(String(env.GATE_MANUAL_FILL_ALERTS??'').trim().toLowerCase());
const PAGE=100,PAGES=10,OVERLAP=120_000,MAX_AGE=6*3600_000,PART_WAIT=10_000,PART_EVERY=60_000,LATE=90_000,OWNER_WAIT=30_000,STUCK=120_000,LOOKUP=2500,GIVE_UP=30*60_000,REST=7*86_400_000,MAX_BLOCKS=12,MAX_CHARS=3500,BOOKS=20,LOOK_EVERY=10_000,JUST=120_000,WAIT=5000;
const num=v=>v===null||v===undefined||String(v).trim()===''||!Number.isFinite(Number(v))?null:Number(v);
const pos=v=>{const x=num(v);return x!==null&&x>0?x:null};
const ms=v=>{const x=pos(v);return x===null?null:Math.round(x>1e11?x:x*1000)};
const idOf=x=>String(x?.id_string??x?.id??'').trim();
const symbolOf=c=>String(c??'').replace(/_USDT$/,'USDT');
const codeOf=e=>String(e?.code||e?.message||'ERROR').replace(/[^A-Za-z0-9_]/g,'_').slice(0,40);
/** The venue answered that there is no such order (not a timeout, a missing right or a full queue). */
const gone=e=>e?.code==='HTTP_404'||/NOT_FOUND/i.test(String(e?.message||''));

/** Whose order a text names: 'auto' (one of this server's strategies), 'manual' (by hand), 'venue' (closed by Gate.io itself)
 * or 'unknown' (made over the API without a text, or by a price order that went off: its number has to tell). */
export function fillOwner(text){
 const t=String(text??'').trim();
 // The order panel of this server (gate_manual_trade.mjs: gm + time + random).
 if(/^t-gm[0-9a-z]{9,14}$/.test(t))return 'manual';
 // t-cwk_ 처진 알트 숏, t-cnet_ 급락 그물, and the scalp's ids: 'sc' + 22 hex digits with a tag, or a hash, cut to 26 characters.
 if(/^t-(?:cwk_|cnet_)/.test(t)||/^t-.*[0-9a-f]{12}/.test(t))return 'auto';
 if(/^t-/.test(t)||/^(?:web|app)\b/i.test(t))return 'manual';
 if(/liq|auto_delev|insurance/i.test(t))return 'venue';
 return 'unknown';
}

const price=v=>{
 const a=Math.abs(v);
 if(!(a>0))return '$0';
 if(a>=1000)return '$'+v.toLocaleString('en-US',{maximumFractionDigits:2});
 return '$'+(a>=1?String(+v.toFixed(4)):v.toFixed(Math.min(14,4-Math.floor(Math.log10(a)))).replace(/0+$/,''));
};
const amount=v=>v>=1000?v.toLocaleString('en-US',{maximumFractionDigits:2}):v>=1?String(+v.toFixed(4)):String(+v.toFixed(8));
const dollars=v=>'$'+v.toLocaleString('en-US',v>=100?{maximumFractionDigits:0}:{minimumFractionDigits:2,maximumFractionDigits:2});
const signed=v=>(v>=0?'+':'−')+'$'+Math.abs(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const clock=t=>new Date(t+9*3600_000).toISOString().slice(5,19).replace('T',' ');

/** One message block. x: {symbol, direction, open, qty, price, at, tag, note, orders, kind ('진입' / '추매' / null) or full (true / false
 * / null), before / after: the user's own size and average, pnl, pct, own (a strategy's size on that side), ownLabel, taken}. */
export function manualFillText(x,{now=Date.now()}={}){
 const coin=displaySymbol(x.symbol).replace(/USDT$/,''),side=x.direction==='LONG'?'롱':'숏',qty=v=>`${amount(v)} ${coin}`,worth=(v,p)=>`${qty(v)} (약 ${dollars(v*p)})`;
 const tag=[x.tag,x.orders>1?`주문 ${x.orders}건`:null].filter(Boolean).map(t=>' · '+t).join(''),lines=[];
 if(x.open){
  lines.push(`${x.kind==='추매'?'➕':'🟢'} [수동] ${displaySymbol(x.symbol)} ${side} ${x.kind??'진입·추매'} 체결${tag}`,`체결가 ${price(x.price)} · ${worth(x.qty,x.price)}`);
  if(x.kind==='추매'&&x.after?.avg)lines.push(`평단 ${x.before?.avg?price(x.before.avg)+' → ':''}${price(x.after.avg)} · 보유 ${worth(x.after.size,x.after.avg)}`);
 }else{
  const what=x.full===true?'전체 청산':x.full===false?`일부 청산${x.sharePct>0?` (${x.sharePct}%)`:''}`:'청산';
  lines.push(`${x.pnl>0?'✅':x.pnl<0?'🔻':'⚪'} [수동] ${displaySymbol(x.symbol)} ${side} ${what} 체결${tag}`);
  if(x.pnl!=null)lines.push(`손익 ${signed(x.pnl)}${x.pct!=null?` (${x.pct>=0?'+':'−'}${Math.abs(x.pct).toFixed(1)}%)`:''} · 청산 수수료 포함`);
  lines.push(`체결가 ${price(x.price)} · ${worth(x.qty,x.price)}`);
  if(x.full===false&&x.after?.size>0)lines.push(`남은 수량 ${x.after.avg?`${worth(x.after.size,x.after.avg)} · 평단 ${price(x.after.avg)}`:qty(x.after.size)}`);
 }
 if(x.note)lines.push(x.note);
 if(x.taken>0)lines.push(x.taken>=x.qty*(1-1e-6)?`⚠️ 자동 매매(${x.ownLabel}) 포지션을 직접 청산하신 체결입니다`:`⚠️ 자동 매매(${x.ownLabel}) 몫 ${qty(x.taken)}도 함께 청산되었습니다`);
 else if(x.own>0)lines.push(`자동 매매(${x.ownLabel}) 몫 ${qty(x.own)}는 뺀 수량입니다`);
 if(now-x.at>LATE)lines.push(`체결 시각 ${clock(x.at)} (늦게 확인한 체결)`);
 return lines.join('\n');
}

/** What is the user's own in a position a strategy holds a part of: {size, avg}. Its average is what is left of Gate.io's one after the
 * strategy's part; where that is no real price (a part was closed by hand) Gate.io's own stands. */
function ownShare(p){
 if(!p)return {size:0,avg:null};
 const size=Math.max(0,p.size-Math.min(p.size,p.own||0));
 if(!(size>p.size*1e-6))return {size:0,avg:null};
 if(!(p.own>0)||!p.avg||!p.ownAvg)return {size,avg:p.avg??null};
 const rest=(p.avg*p.size-p.ownAvg*p.own)/size;
 return {size,avg:rest>p.avg/2&&rest<p.avg*2?rest:p.avg};
}

export class GateManualFills{
 /**
  * trades(query): the account's trades, newest first. order(id): one order. triggers(contract): the price orders of a coin that are
  * over. positions(): Gate.io's own position rows, read now. multiplier(symbol): coins per contract. The app also takes parts of a
  * contract (enable_decimal): trades, order and positions have to be asked for with GATE_EXACT_SIZES, or Gate.io cuts those off.
  * auto(): what the strategies have ({held: [{symbol, direction, size, avg, label, stops}], triggers, orders}: the numbers
  * of their price orders and of the orders those became). send(text): true when Telegram took it, 'off' when messages are off.
  * now(): Gate.io's clock.
  */
 constructor({directory=null,fileName=GATE_MANUAL_FILLS_FILE,trades,order,triggers=async()=>[],positions,multiplier,auto=()=>({}),send,now=Date.now,log=()=>{},lookupMs=LOOKUP}){
  if([trades,order,positions,multiplier,send].some(f=>typeof f!=='function'))throw Error('MANUAL_FILLS_DEPENDENCIES');
  Object.assign(this,{trades,order,triggers,positions,multiplier,auto,send,now,log,lookupMs});
  this.file=directory?path.join(directory,fileName):null;
  let saved=null;
  // An unreadable file is left as it is; this run then starts from now and keeps its notes in memory only.
  try{saved=this.file&&fs.existsSync(this.file)?readStore(this.file):null}catch(e){log('[MANUAL_FILLS] file unreadable',codeOf(e));this.file=null;this.unreadable=true}
  const list=v=>Array.isArray(v)?v:[];
  this.state={readTo:num(saved?.readTo),seen:list(saved?.seen),orders:list(saved?.orders),outbox:list(saved?.outbox),books:list(saved?.books)};
  this.seen=new Map(this.state.seen);this.heldAt=0;this.movedAt=-Infinity;this.stops=new Map();this.theirs=new Set();this.crossed=new Map();this.busy=false;this.saveError=null;
  this.stats={startedAt:now(),reads:0,failures:0,readAt:null,readMs:null,error:null,errorAt:null,fills:0,skippedAuto:0,unsure:0,sent:0,off:0,sendFailures:0,dropped:0,recent:[]};
 }
 #save(){
  if(!this.file)return;
  this.state.seen=[...this.seen];
  try{fs.mkdirSync(path.dirname(this.file),{recursive:true});atomicWriteStore(this.file,{version:1,...this.state});this.saveError=null}
  catch(e){const c=codeOf(e);if(c!==this.saveError)this.log('[MANUAL_FILLS] save',c);this.saveError=c}
 }
 #strategies(){
  let a=null;try{a=this.auto()}catch(e){this.log('[MANUAL_FILLS] strategies',codeOf(e))}
  const t=this.now();
  // The number of a stop stays known for ten minutes after the strategy has let go of it.
  for(const id of a?.triggers??[])this.stops.set(String(id),t);
  for(const [id,at] of this.stops)if(t-at>600_000)this.stops.delete(id);
  return {held:a?.held??[],orders:new Set([...(a?.orders??[])].map(String))};
 }

 // ---- what is held ---------------------------------------------------------------------
 /** Reads the positions: {'BTCUSDT|LONG': {size, avg, margin (coins, prices, dollars), own, ownAvg, label, stops: what a strategy holds of
  * it}}. Every change is kept with the time it was seen: what was there just before a fill is where its result and its average come
  * from, over a restart too. */
 async #held(){
  const rows=await this.positions(),p={};
  if(!Array.isArray(rows))throw Object.assign(Error('POSITIONS_UNREADABLE'),{code:'POSITIONS_UNREADABLE'});
  this.heldAt=this.now();
  const {held}=this.#strategies(),books=this.state.books,shape=b=>Object.entries(b??{}).map(([k,x])=>[k,x.size,x.avg,x.own,x.stops].join()).sort().join(';');
  for(const r of rows){
   const n=num(r?.size),symbol=symbolOf(r?.contract);if(!n)continue;
   const mult=pos(await this.multiplier(symbol)),direction=r.mode==='dual_long'?'LONG':r.mode==='dual_short'?'SHORT':n>0?'LONG':'SHORT';
   if(!mult)continue;
   const h=held.find(h=>h?.size>0&&h.symbol===symbol&&h.direction===direction);
   p[symbol+'|'+direction]={size:Math.abs(n)*mult,avg:pos(r.entry_price),margin:pos(r.initial_margin)??pos(r.margin),own:h?.size??0,...(h?{ownAvg:pos(h.avg),label:h.label,stops:h.stops===true}:{})};
  }
  if(!books.length||shape(books.at(-1).p)!==shape(p)){books.push({at:this.heldAt,p});this.state.books=books.slice(-BOOKS);this.#save()}
  return p;
 }
 /** {known, p}: the position on that side at the last read before a moment (p null: none). */
 #before(key,t){const b=this.state.books.findLast(b=>b.at<t);return {known:Boolean(b),p:b?.p[key]??null}}
 /** Whether a strategy keeps a stop on that side now, did a moment ago, or has just traded the coin. */
 #stopSide(key,was){return was?.p?.stops===true||this.now()-(this.crossed.get(key.split('|')[0])??-Infinity)<JUST||this.state.books.some((b,i,all)=>b.p[key]?.stops&&!(all[i+1]?.at<this.now()-JUST))}

 // ---- one round ------------------------------------------------------------------------
 async tick(){
  if(this.busy)return;this.busy=true;
  try{
   const t=this.now();
   try{
    const fresh=await this.#read();
    this.stats.reads++;this.stats.readAt=t;this.stats.readMs=this.now()-t;this.stats.error=null;
    if(fresh)this.#save();
   }catch(e){
    const c=codeOf(e);this.stats.failures++;if(c!==this.stats.error)this.log('[MANUAL_FILLS]',c);
    this.stats.error=c;this.stats.errorAt=this.now();
   }
   // Positions change with a trade only, a strategy's own books a little after it.
   if(!await this.#tell()&&this.now()-this.heldAt>=(this.now()-this.movedAt<LOOK_EVERY?0:LOOK_EVERY))await this.#held().catch(e=>this.log('[MANUAL_FILLS] positions',codeOf(e)));
   await this.#flush();
  }catch(e){this.log('[MANUAL_FILLS] round',codeOf(e))}
  finally{this.busy=false}
 }
 /** The trades since the last read that went through, with two minutes of overlap. Returns how many were new. */
 async #read(){
  const s=this.state,t=this.now(),first=s.readTo===null,floor=first?-Infinity:Math.max(s.readTo-OVERLAP,t-MAX_AGE),fresh=new Map();
  for(let i=0;i<PAGES;i++){
   const rows=await this.trades({limit:String(PAGE),...(i?{offset:String(i*PAGE)}:{})});
   if(!Array.isArray(rows))throw Object.assign(Error('TRADES_UNREADABLE'),{code:'TRADES_UNREADABLE'});
   let older=false,news=0;
   for(const r of rows){
    const at=ms(r?.create_time),size=num(r?.size),key=`${r?.contract}|${idOf(r)}`;
    if(at===null||!size||!pos(r.price)||!/_USDT$/.test(String(r.contract))||!idOf(r)||r.order_id==null)continue;
    if(at<floor){older=true;continue}
    if(this.seen.has(key)||fresh.has(key))continue;
    news++;fresh.set(key,{r,at,size});
   }
   if(first||rows.length<PAGE||older||!news)break;
  }
  // Only now, with every page read: a page that failed must not hide the fills of the one before it.
  for(const [key,x] of fresh)this.seen.set(key,x.at);
  s.readTo=t;
  for(const [k,at] of this.seen)if(at<t-2*OVERLAP)this.seen.delete(k);
  if(first)return 1;
  for(const {r,at,size} of [...fresh.values()].sort((a,b)=>a.at-b.at)){
   const id=String(r.order_id),text=String(r.text??''),owner=this.theirs.has(id)?'auto':fillOwner(text);
   this.stats.fills++;
   if(owner==='auto'){this.stats.skippedAuto++;this.crossed.set(symbolOf(r.contract),t);continue}
   let o=s.orders.find(o=>o.id===id&&o.contract===r.contract);
   if(!o)s.orders.push(o={id,contract:r.contract,text,owner,fills:[],told:0});
   if(!o.fills.length){const c=symbolOf(o.contract);o.gotAt=t;o.was={LONG:this.#before(c+'|LONG',at),SHORT:this.#before(c+'|SHORT',at)}}
   // close_size: how much of it closed a position (0: all of it opened). Where it is not given the order tells (reduce-only).
   const all=Math.abs(size),c=num(r.close_size),fee=num(r.fee)??0;
   o.fills.push({buy:size>0,size:all,closed:c===null?null:Math.min(all,Math.abs(c)),price:Number(r.price),fee:r.role==='maker'?fee:Math.abs(fee),at});
   delete o.info;
  }
  if(fresh.size)this.movedAt=t;
  return fresh.size;
 }
 async #within(p){
  let timer;const late=new Promise((_,no)=>{timer=setTimeout(()=>no(Object.assign(Error('LOOKUP_SLOW'),{code:'LOOKUP_SLOW'})),this.lookupMs)});
  try{return await Promise.race([p,late])}finally{clearTimeout(timer)}
 }
 /** The order itself (over or still resting, limit or market) and the price order it came from, if any. */
 async #look(o){
  const ask=f=>this.#within(Promise.resolve().then(f)).then(r=>({r}),e=>({e})),closes=o.fills.some(f=>f.closed!==0);
  const [row,over]=await Promise.all([ask(()=>this.order(o.id)),closes&&!o.trigger?ask(()=>this.triggers(o.contract)):null]);
  // One that cannot be read just now is asked for again at the next round, and taken as over after a while.
  if(row.r)o.info={open:row.r.status==='open',size:Math.abs(num(row.r.size)??0),left:Math.abs(num(row.r.left)??0),limit:pos(row.r.price)!==null&&['gtc','poc'].includes(row.r.tif),reduce:[row.r.is_reduce_only,row.r.reduce_only,row.r.is_close].includes(true)};
  else if(gone(row.e)||this.now()-o.gotAt>=PART_WAIT)o.info={open:false,size:0,left:0,limit:false,reduce:false};
  const t=Array.isArray(over?.r)?over.r.find(t=>String(t?.trade_id??'')===o.id):null;
  if(t)o.trigger={id:idOf(t),rule:Number(t.trigger?.rule),from:String(t.initial?.text??'')};
 }
 /** 'auto', 'manual', or null while it cannot be told yet. */
 #ownerOf(o,strategies){
  if(o.owner==='manual')return 'manual';
  const f=o.fills[0],direction=f.buy?'SHORT':'LONG',key=symbolOf(o.contract)+'|'+direction,was=o.was?.[direction];
  // Gate.io closed it (liquidation, ADL): the strategy tells its own.
  if(o.owner==='venue')return was?.p?.own>0&&!(ownShare(was.p).size>0)?'auto':'manual';
  // The strategies open with a text of theirs only.
  if(!o.fills.some(f=>f.closed>0))return 'manual';
  const named=o.trigger?.id??/^ao-(\d+)/.exec(o.text)?.[1];
  if(strategies.orders.has(o.id)||named&&this.stops.has(named))return 'auto';
  if(/^(?:app|web)/i.test(o.trigger?.from??'')||!this.#stopSide(key,was))return 'manual';
  // A strategy has a stop on that side and this may be it: one whose answer got lost is known to it a moment later.
  if(this.now()-o.gotAt<OWNER_WAIT)return null;
  if(named&&o.trigger?.from!=='api')return 'manual';
  this.stats.unsure++;this.log('[MANUAL_FILLS] may be the stop of a strategy, not told',o.contract);
  return 'auto';
 }
 /** Writes the messages for what can be told now. True when it has read the positions. */
 async #tell(){
  const s=this.state,now=this.now(),early=o=>o.info?.open&&(now-o.gotAt<PART_WAIT||now-(o.toldAt??-Infinity)<PART_EVERY);
  const due=s.orders.filter(o=>o.fills.length&&!early(o));
  if(!due.length)return false;
  // The fills were read first, so a list read now has them in it.
  const look=due.filter(o=>!o.info||o.info.open);
  const [snap]=await Promise.all([this.#held().catch(e=>{this.log('[MANUAL_FILLS] positions',codeOf(e));return null}),
   ...Array.from({length:4},async()=>{while(look.length)await this.#look(look.shift())})]);
  const strategies=this.#strategies();let ready=[];
  for(const o of due){
   if(!o.info)continue;
   for(const f of o.fills)f.closed??=o.info.reduce?f.size:0;
   const owner=this.#ownerOf(o,strategies);
   if(owner===null){delete o.info;continue}
   if(owner==='auto'){
    this.stats.skippedAuto+=o.fills.length;s.orders=s.orders.filter(x=>x!==o);this.theirs.add(o.id);this.crossed.set(symbolOf(o.contract),now);
    if(this.theirs.size>500)this.theirs.delete(this.theirs.values().next().value);
    continue;
   }
   if(o.owner!=='manual'){o.venue=o.owner==='venue';o.owner='manual'}
   // Over, but not all of its trades have been read yet.
   if(!o.info.open&&o.info.size-o.info.left>(o.told+o.fills.reduce((a,f)=>a+f.size,0))*(1+1e-9)&&now-o.gotAt<PART_WAIT)continue;
   if(!early(o))ready.push(o);
  }
  // By coin and side. In one-way mode one order can close a side and open the other.
  const byKey=new Map(),blocks=[],waiting=new Set();
  for(const o of ready)for(const open of [false,true]){
   const fills=o.fills.map(f=>{const n=open?f.size-f.closed:f.closed;return {...f,size:n,fee:f.fee*n/f.size}}).filter(f=>f.size>1e-12);
   if(!fills.length)continue;
   const direction=fills[0].buy===open?'LONG':'SHORT',key=symbolOf(o.contract)+'|'+direction;
   if(!byKey.has(key))byKey.set(key,[]);
   byKey.get(key).push({o,open,fills,from:Math.min(...fills.map(f=>f.at)),at:Math.max(...fills.map(f=>f.at))});
  }
  for(const [key,parts] of byKey){
   let list=null;
   try{list=await this.#blocks(key,parts.sort((a,b)=>a.at-b.at||a.from-b.from),snap)}catch(e){this.log('[MANUAL_FILLS] message',key,codeOf(e))}
   if(list)blocks.push(...list);else for(const p of parts)waiting.add(p.o);
  }
  for(const o of waiting)if(now-o.gotAt>STUCK){this.stats.dropped++;this.log('[MANUAL_FILLS] given up',o.contract);s.orders=s.orders.filter(x=>x!==o)}
  // An order is told whole: what shares a block with one that waits, waits with it.
  let told=blocks;
  for(let n=-1;n!==told.length;){n=told.length;told=told.filter(b=>{if(!b.orders.some(o=>waiting.has(o)))return true;b.orders.forEach(o=>waiting.add(o));return false})}
  if(!told.length)return Boolean(snap);
  ready=ready.filter(o=>!waiting.has(o));told.sort((a,b)=>a.at-b.at);
  const shown=told.slice(0,MAX_BLOCKS);
  const letters=[],at=this.now();
  for(const b of shown){
   const text=manualFillText({...b,orders:b.orders.length},{now:at}),row={at:b.at,symbol:b.symbol,direction:b.direction,open:b.open,kind:b.open?b.kind:b.full===true?'전체 청산':b.full===false?'일부 청산':null,tag:b.tag,orders:b.orders.length},l=letters.at(-1);
   if(l&&l.text.length+text.length+2<=MAX_CHARS){l.text+='\n\n'+text;l.rows.push(row)}else letters.push({text,rows:[row],madeAt:at});
  }
  if(told.length>shown.length)letters.at(-1).text+=`\n\n[수동] 체결 ${told.length-shown.length}건이 더 있습니다. Gate 거래 내역에서 확인해 주세요`;
  s.outbox.push(...letters);
  for(const o of ready){
   o.told+=o.fills.reduce((a,f)=>a+f.size,0);o.toldAt=at;o.fills=[];o.rests=o.info.open;
   delete o.info;delete o.was;
  }
  // One that still rests is remembered: what fills of it later is the rest of the same entry.
  s.orders=s.orders.filter(o=>o.fills.length||o.rests&&at-o.toldAt<REST).slice(-300);
  // On record before it goes out: at worst it is said twice after a crash, never lost.
  this.#save();return Boolean(snap);
 }
 /** What is written goes out in order; one Telegram did not take is tried again, at longer and longer distances. */
 async #flush(){
  const s=this.state;
  while(s.outbox.length&&!(s.outbox[0].retryAt>this.now())){
   const l=s.outbox[0],at=Math.max(...l.rows.map(r=>r.at));let took=false;
   const late=this.now()-l.madeAt>LATE?`\n알림이 늦게 나갔습니다 (체결 시각 ${clock(at)})`:'';
   try{took=await this.send(l.text+late)}catch(e){this.log('[MANUAL_FILLS] send',codeOf(e))}
   const now=this.now();
   if(!took){
    this.stats.sendFailures++;l.tries=(l.tries??0)+1;l.retryAt=now+Math.min(60_000,5000*2**(l.tries-1));
    if(now-l.madeAt>GIVE_UP){this.stats.dropped++;s.outbox.shift()}
    this.#save();return;
   }
   s.outbox.shift();
   if(took==='off')this.stats.off+=l.rows.length;
   else{this.stats.sent+=l.rows.length;this.stats.recent=[...this.stats.recent,...l.rows.map(r=>({...r,sentAt:now,lagMs:now-r.at}))].slice(-20)}
   this.#save();
  }
 }

 // ---- the message ----------------------------------------------------------------------
 /** The blocks of one coin and side, in the order things happened. null: the position list does not show the fills yet. */
 async #blocks(key,parts,snap){
  const [symbol,direction]=key.split('|'),sign=direction==='LONG'?1:-1,mult=pos(await this.multiplier(symbol));
  if(!mult)throw Object.assign(Error('NO_CONTRACT'),{code:'NO_CONTRACT'});
  const sum=(a,f)=>a.reduce((t,x)=>t+f(x),0),groups=[],tol=mult*1e-3;
  for(const p of parts){
   const g={open:p.open,at:p.at,qty:sum(p.fills,f=>f.size)*mult,cost:sum(p.fills,f=>f.size*f.price)*mult,fee:sum(p.fills,f=>f.fee),tag:this.#tag(p,direction),orders:[p.o],alone:p.o.info.open||p.o.told>0},l=groups.at(-1);
   // Orders of the same kind that filled together make one block.
   if(l&&l.open===g.open&&l.tag===g.tag&&!l.alone&&!g.alone){l.qty+=g.qty;l.cost+=g.cost;l.fee+=g.fee;l.at=g.at;l.orders.push(p.o)}else groups.push(g);
  }
  const opened=sum(groups.filter(g=>g.open),g=>g.qty),closed=sum(groups.filter(g=>!g.open),g=>g.qty);
  const age=this.now()-Math.max(...parts.map(p=>p.o.gotAt));
  // The positions could not be read, or a strategy traded the same coin this very moment, which its own books show a few seconds later.
  if(!snap&&age<WAIT||this.now()-(this.crossed.get(symbol)??-Infinity)<WAIT&&age<2*WAIT)return null;
  const was=parts.reduce((a,p)=>p.from<a.from?p:a).o.was?.[direction]??{known:false,p:null},row=snap?.[key]??null,has=snap?row?.size??0:null;
  if(has!==null&&was.known&&Math.abs(opened-closed)>tol&&Math.abs(has-(was.p?.size??0))<=tol&&age<WAIT)return null;
  const mine=was.known?ownShare(was.p):null,left=snap?ownShare(row):null,own=Math.min(row?.own??0,has??0);
  // More closed than was the user's own: the rest was a strategy's. Its result is then worked out from Gate.io's average, for the whole.
  const over=mine&&was.p?.own>0?closed-mine.size-opened:0,taken=over>tol;
  let size=taken?mine.size:left?Math.max(0,left.size-opened+closed):mine?.size??null,avg=size>tol?mine?.avg??null:null,whole=was.p?.size??0;
  // Nothing was read before the fills: the average then follows from the one after them.
  if(size>tol&&!avg&&left?.avg)avg=closed?opened?null:left.avg:(left.avg*left.size-sum(groups,g=>g.cost))/size;
  if(!(avg>0))avg=null;
  const held=was.p?.margin&&was.p.size>0?was.p:row?.margin&&row.size>0?row:null,marginPer=held?held.margin/held.size:null;
  return groups.map((g,i)=>{
   const price=g.cost/g.qty,b={symbol,direction,open:g.open,qty:g.qty,price,at:g.at,tag:g.tag,orders:g.orders,own:own>tol?own:0,ownLabel:row?.label??was.p?.label??'전략'},o=g.orders[0];
   if(g.open){
    b.kind=o.kind??(size===null?null:size>tol?'추매':'진입');b.before={size,avg};
    for(const x of g.orders)x.kind=b.kind;
    if(size!==null){avg=size>tol?avg&&(avg*size+g.cost)/(size+g.qty):price;size+=g.qty;whole+=g.qty}
    // What Gate.io has now is exact, once nothing came after it.
    if(i===groups.length-1&&left?.size>0){size=left.size;avg=left.avg??avg}
    b.after={size,avg};
   }else{
    const entry=taken?was.p.avg:avg,total=taken?whole:size;
    if(total!==null){b.full=total-g.qty<=tol;if(!b.full)b.sharePct=Math.min(99,Math.max(1,Math.round(100*g.qty/total)))}
    b.pnl=entry?sign*(price-entry)*g.qty-g.fee:null;b.pct=b.pnl!==null&&marginPer?100*b.pnl/(marginPer*g.qty):null;
    if(taken&&g.qty-size>tol)b.taken=g.qty-size;
    if(size!==null){size=Math.max(0,size-g.qty);whole-=g.qty}
    b.after={size,avg};
   }
   if(o.info.open)b.note=o.info.size>0?`주문의 ${Math.floor(100*(o.info.size-o.info.left)/o.info.size)}%가 체결되었고 나머지는 대기 중입니다`:'나머지는 대기 중입니다';
   else if(o.told>0)b.note='먼저 알려 드린 주문의 나머지 체결입니다';
   return b;
  });
 }
 #tag({o,open},direction){
  if(o.venue)return /^auto_delev/i.test(o.text)?'Gate 자동 감축(ADL)':'강제 청산';
  // A price order: at or above its price (rule 1) takes the profit of a long and stops a short.
  if(!open&&[1,2].includes(o.trigger?.rule))return (o.trigger.rule===1)===(direction==='LONG')?'익절 주문':'손절 주문';
  return o.info.limit?'지정가':null;
 }
 /** For the server's report: whether it reads, how long a message took from the fill, and the last ones. */
 status(){
  const {recent,...s}=this.stats,lag=recent.map(r=>r.lagMs).sort((a,b)=>a-b),o=this.state.orders;
  return {enabled:true,...s,waiting:o.filter(o=>o.fills.length).length,resting:o.filter(o=>!o.fills.length).length,outbox:this.state.outbox.length,saveError:this.saveError,...(this.unreadable?{fileUnreadable:true}:{}),
   lagMs:lag.length?{median:lag[lag.length>>1],max:lag.at(-1)}:null,recent:[...recent].reverse()};
 }
}
