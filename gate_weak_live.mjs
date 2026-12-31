// 처진 알트 숏 · 실계좌 (Sung 2026-12-23 "아니 현재 실계좌에 넣어보고 또 해볼 만한 시도들이 있는지 검증해줘").
// Carries out the daily look of gate_weak.mjs on the Gate.io real account: ten weak coins short.
// Default OFF: only the button on the page (GATE_WEAK_ARM) turns it on; no code, deploy or restart does.
//
// The BTC side (`btc`, WEAK_BTC_SIDE): as much BTC long as the shorts are worth. Taken out by Sung on 2026-12-28, so that BTC is his to
// trade by hand: nothing of it is bought, what is left of one is sold at once (its own size only), and from then on this runner keeps BTC
// from nobody. What is written below about BTC is for a runner made with btc: true.
//
// Kept apart from everything else on the account:
//  - its own file, its own order text (t-cwk_…) and its own size: every order that closes something is reduce-only and sized to
//    what it opened itself;
//  - a coin with any other position, order or trigger is passed over for the next weakest one ("수동이 먼저"); while it holds a
//    coin, and BTC as long as it is on, the scalp and the other runner leave that coin alone (heldSymbols);
//  - every short has a stop on the venue (mark price, +20 %) from the moment it is filled; a short that cannot get one is closed
//    again at once. The BTC side has none: it is the other half of the shorts and is cut with them. A short whose BTC side
//    cannot be bought is not left standing alone either.
// The account must be in hedge mode with cross margin. Off means nothing new: what it holds is still looked after (stop, rank,
// BTC rise) until it is gone; 지금 전부 정리 closes everything at once.
import fs from 'node:fs';
import path from 'node:path';
import {atomicWriteStore,readStore} from './persistence.mjs';
import {roundDecimalToStep} from './decimal_grid.mjs';
import {gatePositionModeOf} from './gateio_scalp_adapter.mjs';
import {displaySymbol} from './public/symbol_display.js';
import {netContracts} from './gate_net.mjs';
import {WEAK_BAR,WEAK_BTC,WEAK_BTC_SIDE,WEAK_RULES,weakBarOf,weakCoin,weakDueBar,weakFeatures,weakPlan,weakRestUntil,weakShockPct} from './gate_weak.mjs';

export const WEAK_LIVE_FILE='gate-weak-live.json';
export const WEAK_TEXT='t-cwk_';
export const WEAK_ARM_CONFIRM='GATE_WEAK_ARM',WEAK_FLATTEN_CONFIRM='GATE_WEAK_FLATTEN';
/** 1 = the study's size: a tenth of the account a coin x 0.4 to 1.5, all shorts together about 60 % of the account while it holds them
 * (120 % at most in the study), and with a BTC side as much BTC again. Above 1 needs Sung's word. */
export const WEAK_SCALES=Object.freeze([.25,.5,1]);
/** Loss since it was turned on (closed and open, fees and funding in it), in % of the account x size, at which everything is closed
 * and it turns itself off. In the study 28 % of the 8-week stretches fell that far with shorts only, 15 % with the BTC side. */
export const WEAK_STOP_PCT=12;
const LEVERAGE=10,MIN_LEVERAGE=5,READ=300,LOOK_AT=220,PARALLEL=4,SETTLE=4000,GUARD=8000,SAID=40_000,STOP_CHECK=60_000,EXPIRES=15_000,UNKNOWN=30_000,UNTIMED=120_000,LATE=600_000,UNREAD=1_800_000,STUCK_AGAIN=1_800_000,GIVE_UP=2*3_600_000,NEAR_STOP=.95,MAX_CLOSED=2000,SLIP=.01,TAKER=.0005;
/** Share of the BTC side without a short from which on it is cut at once, not at the next 4H open. */
export const WEAK_LOOSE=.25;
/** The daily look starts this long after the 4H open: the server's other readers of the same public candles go first. */
export const WEAK_LOOK_AFTER=75_000;
const BTC_CONTRACT='BTC_USDT';
const num=v=>v===null||v===undefined||String(v).trim()===''||!Number.isFinite(Number(v))?null:Number(v);
const pos=v=>{const x=num(v);return x!==null&&x>0?x:null};
const r4=v=>Math.round(Number(v||0)*1e4)/1e4,p12=v=>+Number(v).toPrecision(12);
const coinKo=s=>displaySymbol(s).replace(/[-_]?USDT$/,''),gateOf=s=>String(s).replace(/USDT$/,'_USDT'),kstDay=t=>new Date(t+9*3_600_000).toISOString().slice(0,10);
const err=(code,message,httpStatus=409)=>Object.assign(Error(message),{code,httpStatus});
const labelOf=e=>/\b[A-Z]{3,}(?:_[A-Z]+)+\b/.exec(String(e?.message||''))?.[0]??String(e?.code||'ERROR').replace(/[^A-Z0-9_]/gi,'').slice(0,40);
/** The venue answered and refused: the order does not exist. Anything else (timeout, 5xx) is unknown. */
const refused=e=>/^HTTP_4\d\d$/.test(String(e?.code||''))&&e.code!=='HTTP_408';
const throttled=e=>e?.code==='HTTP_429'||/TOO_MANY_REQUEST/i.test(String(e?.message||''));
/** A refusal of the order itself, whatever its wording: not a missing right and not a full queue. */
const turnedDown=e=>refused(e)&&!throttled(e)&&!['HTTP_401','HTTP_403'].includes(e.code);
/** Refusals about the order or the position (labels of the Gate API documents): nothing to do with when it got there. */
const OF_THE_ORDER=/\b(?:POSITION|ORDER|CONTRACT|RISK|SIZE|PRICE|INCREASE|REDUCE|REMOVE|LEVERAGE|LIQUIDATE|INSUFFICIENT|USER|CROSS)_[A-Z]/;
const missing=e=>e?.code==='HTTP_404'||/NOT_FOUND/i.test(String(e?.message||''));
/** Whether a resting order or price order of somebody else would touch a long: opens more of it, or closes it (a stop or target left over
 * from a trade by hand closes the whole side, this runner's part with it). */
const touchesLong=o=>{
 const i=o?.initial??o,size=num(i?.size)??0,auto=String(i?.auto_size||''),type=String(o?.order_type||''),closes=[i?.reduce_only,i?.is_reduce_only,i?.close,i?.is_close].includes(true);
 if(auto)return auto==='close_long';
 if(/close-(long|short)/.test(type))return type.includes('long');
 return !size||(size>0)!==closes;
};
const usd=v=>(v>=0?'+':'−')+'$'+Math.abs(v).toFixed(2);
const idOf=x=>String(x?.id_string??x?.id??'').trim();
/** One closed trade into the running totals: the shorts are the trades, the BTC side counts with its money only. */
function addTo(t,x){
 const v=Number(x.netUSD)||0;
 if(x.direction==='SHORT'){t.trades++;t.shortNet+=v;if(v>0){t.wins++;t.gain+=v}else t.loss-=v}else t.btcNet+=v;
 t.fees+=Number(x.feesUSD)||0;t.funding+=Number(x.fundingUSD)||0;return t;
}
async function each(list,fn,parallel=PARALLEL){
 // Every item is tried, and nothing is still running when it returns: the first failure is thrown at the end.
 let i=0,bad=null;
 await Promise.all(Array.from({length:Math.min(parallel,list.length)},async()=>{while(i<list.length){const x=list[i++];try{await fn(x)}catch(e){bad??=e}}}));
 if(bad)throw bad;
}

export class GateWeakLive{
 /**
  * trade: GateTradeClient. contracts(): Map symbol -> normalized contract with .raw. tickers(): Gate public tickers.
  * klines(symbol, limit): public 4H candles. income(since, now): the account book's rows (gateIncomeRows). funding(symbol):
  * applied funding rates [{t, rate}] (public). btc: with a BTC side (above). held(): symbols the scalp holds or has reserved. available(): false while an update installs (nothing new; stops stay on the venue). drainOnly:
  * switched off in the settings, only what is left over is closed (GATE_WEAK=off after it had been on). syncClock(): measures again how far
  * Gate's clock is from ours (now() has it in it).
  */
 constructor({directory,trade,contracts,tickers,klines,income=async()=>[],funding=async()=>[],syncClock=async()=>{},held=()=>new Set(),available=()=>true,btc=WEAK_BTC_SIDE,drainOnly=false,notify=null,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),log=()=>{},fileName=WEAK_LIVE_FILE}){
  if(!trade||[contracts,tickers,klines].some(f=>typeof f!=='function'))throw Error('WEAK_LIVE_DEPENDENCIES');
  Object.assign(this,{trade,contracts,tickers,klines,income,funding,syncClock,held,available,btc,drainOnly,notify,now,sleep,log});
  this.file=directory?path.join(directory,fileName):null;
  const saved=this.file&&fs.existsSync(this.file)?readStore(this.file):null;
  if(saved&&saved.v!==1)throw Error('WEAK_LIVE_VERSION');
  this.state=saved??{v:1,armed:false,scale:WEAK_SCALES[0],armedAt:null,baseUSD:null,lanes:[],hedge:null,closed:[],sent:[],lost:[],orphans:[],laying:[],counted:[],cooling:{},
   realizedSinceArm:0,openAtArm:0,lastBar:null,check:null,resting:false,restUntil:null,fundAt:null,flatten:false,wind:null,stop:null,look:null,days:{},btcFills:[],past:{trades:0,wins:0,shortNet:0,btcNet:0,fees:0,funding:0,gain:0,loss:0},events:[],seq:0};
  if(drainOnly){this.state.armed=false;if(this.#holding())this.state.flatten=true}
  this.queue=Promise.resolve();this.busy=false;this.reserved=new Set();this.sending=new Set();this.marks=new Map();this.stops=0;
  this.guardAt=0;this.stopsAt=0;this.fundsAt=0;this.askedAt=-Infinity;this.retryAt=0;this.lateSaidAt=-Infinity;this.saveSaidAt=-Infinity;
  this.lastError=null;this.saveError=null;this.accountError=null;this.funds=null;this.kept=[];this.halting=false;this.lossReads=0;this.rest=null;this.seen=null;this.since={};this.strayAt=0;this.fails={bar:null,n:0};this.shared=new Set();this.handed=[];this.reads=new Map();this.clockTold=false;this.stopLife=null;
 }
 /** Whether the file of a runner still has something on the venue: true, false, or null when it cannot be read. */
 static leftover(directory,fileName=WEAK_LIVE_FILE){
  const file=path.join(directory,fileName);
  if(!fs.existsSync(file))return false;
  try{const s=readStore(file);return Boolean(s?.armed||s?.lanes?.length||s?.hedge?.qty>0||s?.sent?.length||s?.orphans?.length||s?.laying?.length)}catch{return null}
 }
 #holding(){const s=this.state;return Boolean(s.lanes.length||s.hedge?.qty>0||s.sent.length||s.orphans.length||s.laying.length)}
 #write(){
  if(!this.file)return;
  const s=this.state;s.events=s.events.slice(-200);s.btcFills=s.btcFills.slice(-400);
  // What falls off the list stays in the totals.
  for(const x of s.closed.splice(0,Math.max(0,s.closed.length-MAX_CLOSED)))addTo(s.past,x);
  for(const d of Object.keys(s.days).sort().slice(0,-400))delete s.days[d];
  fs.mkdirSync(path.dirname(this.file),{recursive:true});atomicWriteStore(this.file,s);
 }
 /** A full disk must never keep a position from being closed: told, and carried on. Only what opens something needs the record
  * first (#send writes with #write). */
 #save(){
  try{this.#write();this.saveError=null}
  catch(e){
   this.saveError=String(e?.code||e?.message||'SAVE_FAILED').slice(0,60);this.log('[GATE_WEAK] save',this.saveError);
   if(this.now()-this.saveSaidAt>=1_800_000){this.saveSaidAt=this.now();this.#say(`⚠️ 기록 파일을 저장하지 못하고 있습니다 (${this.saveError}). 정리는 계속하고 새로 잡지 않습니다. 서버 저장 공간을 확인해 주세요`)}
  }
 }
 /** What it did to the account on a KST day (realized, fees, funding), so the daily report never calls it 수동. */
 #cash(v,at=this.now()){const d=kstDay(at);this.state.days[d]=r4((this.state.days[d]||0)+v)}
 #event(type,detail={}){this.state.events.push({at:this.now(),type,...detail});this.log('[GATE_WEAK]',type,detail.symbol??detail.reason??'')}
 #say(text){if(this.notify)try{void Promise.resolve(this.notify('📉 [처진 알트 숏 · 실계좌] '+text)).catch(()=>{})}catch{}}
 /** Every account action runs alone, in order. */
 #alone(fn){
  const run=this.queue.then(async()=>{this.busy=true;try{return await fn()}finally{this.busy=false}});
  this.queue=run.catch(()=>{});return run;
 }

 // ---- switch ---------------------------------------------------------------------
 async arm({scale,confirm}={}){
  if(confirm!==WEAK_ARM_CONFIRM)throw err('CONFIRM_REQUIRED','확인 문구가 필요합니다',400);
  const size=Number(scale);
  if(!WEAK_SCALES.includes(size))throw err('WEAK_SCALE_INVALID','크기는 1/4·1/2·1배 중에서 고릅니다',400);
  if(this.drainOnly)throw err('GATE_WEAK_OFF','서버 설정에서 꺼져 있습니다 (GATE_WEAK=off 또는 Gate 실계좌 꺼짐)');
  if(!this.available())throw err('UPDATE_IN_PROGRESS','업데이트 중입니다. 잠시 뒤 다시 켜 주세요');
  const stops=this.stops;
  return this.#alone(async()=>{
   const s=this.state;
   if(s.armed)throw err('ALREADY_ON','이미 켜져 있습니다. 크기를 바꾸려면 끈 뒤 다시 켜 주세요');
   if(s.flatten&&this.#holding())throw err('WEAK_STILL_CLOSING','아직 정리하는 중입니다. 끝난 뒤 다시 켜 주세요');
   const a=await this.#account();
   if(!(a.equity>0))throw err('NO_BALANCE','선물 계좌 잔고를 확인하지 못했습니다');
   if(this.btc)await this.#btcReady();
   // 중지 or 전체 정지 pressed while this was waiting wins.
   if(this.stops!==stops)throw err('ARM_CANCELLED','켜는 도중 정지를 눌러 켜지 않았습니다');
   Object.assign(s,{armed:true,flatten:false,armedAt:this.now(),scale:size,baseUSD:a.equity,realizedSinceArm:0,stop:null,check:null,
    // It starts with the next 4H bar, never in the middle of one.
    lastBar:weakBarOf(this.now())});
   if(!s.lanes.length&&!s.hedge)s.fundAt=null;
   s.openAtArm=r4(this.#openNet());this.halting=false;this.retryAt=0;this.lossReads=0;
   this.#event('ARMED',{scale:size,baseUSD:r4(a.equity)});
   try{this.#write()}catch{s.armed=false;throw err('WEAK_SAVE_FAILED','기록 파일을 저장하지 못해 켜지 않았습니다')}
   this.#say(`켜짐 · ${size}배 크기 (코인당 최대 $${(a.equity*size/WEAK_RULES.slots*WEAK_RULES.sizeMax).toFixed(0)}) · ${s.restUntil>this.now()?`지금은 비트코인이 크게 오른 뒤라 쉬는 중입니다. ${this.#clock(s.restUntil)}`:this.#clock(s.lastBar+WEAK_BAR)}에 첫 점검을 하고 약한 코인 ${WEAK_RULES.slots}개를 숏${this.btc?', 같은 금액의 BTC를 롱으로 잡습니다':'으로 잡습니다 (BTC는 잡지 않습니다)'} · 켠 뒤 손실이 $${this.#limit().toFixed(0)}에 닿으면 모두 정리하고 꺼집니다`);
   return this.status();
  });
 }
 /** A BTC long that is not its own would merge with the BTC side: neither could be told apart afterwards. */
 async #btcReady(){
  const s=this.state,held=await this.#positions(),btc=await this.#sides(BTC_CONTRACT);
  if(this.held().has(WEAK_BTC)||Math.max(btc.LONG,held.get(BTC_CONTRACT+'|LONG')?.size??0)>(s.hedge?.qty??0)*(1+1e-9)+1e-9)throw err('WEAK_BTC_TAKEN','계좌에 다른 BTC 롱이 있어 섞입니다. 그 포지션이 끝난 뒤 켜 주세요');
  const [resting,waiting]=await Promise.all([this.trade.openOrders(BTC_CONTRACT),this.trade.openTriggers(BTC_CONTRACT)]);
  if(!Array.isArray(resting)||!Array.isArray(waiting))throw err('GATE_OPEN_ORDERS_UNREADABLE','미체결 주문을 읽지 못했습니다');
  if([...resting,...waiting].some(o=>!String(o?.text||'').startsWith(WEAK_TEXT)&&touchesLong(o)))throw err('WEAK_BTC_ORDERS','BTC 롱에 걸린 미체결 주문이나 예약(익절·손절) 주문이 있어 섞입니다. 취소한 뒤 켜 주세요');
  if((btc.LONG||btc.SHORT)&&!this.#crossOf(btc.rows))throw err('WEAK_BTC_MODE','BTC에 다른 포지션이 있는데 격리 마진이거나 배율이 5배보다 낮습니다. 그 포지션이 끝난 뒤 켜 주세요');
 }
 /** Off: no new short. What it holds keeps its stop and is closed by the rules (rank, BTC rise). */
 disarm(reason='MANUAL'){
  this.halting=true;this.stops++;
  const was=this.state.armed;
  if(was){this.state.armed=false;this.#event('DISARMED',{reason});this.#save()}
  return this.#alone(async()=>{
   this.state.armed=false;this.#save();
   if(was)this.#say(`꺼짐 · 새로 잡지 않습니다${this.state.lanes.length?` · 들고 있는 숏 ${this.state.lanes.length}개${this.state.hedge?'와 BTC 롱은':'는'} 손절·매일 점검·손실 한도로 끝까지 관리합니다`:''}`);
   return this.status();
  });
 }
 /** Off, and everything it holds is closed now. */
 async flatten({confirm}={}){
  if(confirm!==WEAK_FLATTEN_CONFIRM)throw err('CONFIRM_REQUIRED','확인 문구가 필요합니다',400);
  // Kept in the file: what cannot be closed now is tried again every few seconds, also after a restart.
  this.state.flatten=true;for(const l of this.state.lanes)l.retryAt=0;
  let failed=null;
  try{await this.disarm('FLATTEN')}catch(e){failed=e}
  return this.#alone(async()=>{
   try{await this.#closeAll('FLATTEN')}catch(e){failed??=e}
   if(this.state.orphans.length)try{await this.#sweepStops()}catch{}
   if(failed||this.state.lanes.length||this.state.hedge?.qty>0)throw err('WEAK_FLATTEN_PARTIAL',`아직 정리하지 못한 것이 있습니다${failed?` (${labelOf(failed)})`:''}. 몇 초마다 자동으로 다시 시도합니다`,502);
   return this.status();
  });
 }

 // ---- reads ----------------------------------------------------------------------
 /** "4시간 만에 7.1% 올라" */
 #rise(){const p=this.state.restPct;return p>0?`4시간 만에 ${p.toFixed(1)}% 올라`:'4시간 만에 크게 올라'}
 #clock(t){const d=new Date(t+9*3_600_000);return `${d.getUTCMonth()+1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`}
 async #account(){
  const a=await this.trade.account(),equity=num(a?.total),available=num(a?.available);
  if(equity===null||available===null)throw err('GATE_BALANCE_UNREADABLE','선물 계좌 잔고를 읽지 못했습니다');
  if(gatePositionModeOf(a)!=='dual')throw err('WEAK_HEDGE_REQUIRED','Gate 선물이 헤지(양방향) 모드일 때만 쓸 수 있습니다');
  this.funds={equity,available,at:this.now()};
  return this.funds;
 }
 /** contract|LONG / contract|SHORT -> {size, row}. Throws when any row cannot be read: a hole is never "no position". */
 async #positions(){
  const rows=await this.trade.positions();
  if(!Array.isArray(rows))throw err('GATE_POSITIONS_UNREADABLE','포지션을 읽지 못했습니다');
  const out=new Map();
  for(const r of rows){
   const size=num(r?.size);
   if(typeof r?.contract!=='string'||size===null)throw err('GATE_POSITIONS_UNREADABLE','포지션을 읽지 못했습니다');
   if(!size)continue;
   out.set(r.contract+'|'+(/^dual_(long|short)$/.test(r.mode)?r.mode.slice(5).toUpperCase():size>0?'LONG':'SHORT'),{size:Math.abs(size),row:r});
   const mark=pos(r.mark_price);if(mark)this.marks.set(r.contract,{mark,at:this.now()});
  }
  return out;
 }
 /** Both sides of one coin, asked for that coin alone: {LONG, SHORT, row}. */
 async #sides(contract){
  let rows;
  try{rows=[].concat(await this.trade.dualPositions(contract))}
  catch(e){if(missing(e))return {LONG:0,SHORT:0,row:null,rows:[]};throw e}
  const out={LONG:0,SHORT:0,row:rows[0]??null,rows};
  for(const r of rows){
   const size=num(r?.size);if(size===null)throw err('GATE_POSITIONS_UNREADABLE','포지션을 읽지 못했습니다');
   if(size)out[/^dual_(long|short)$/.test(r.mode)?r.mode.slice(5).toUpperCase():size>0?'LONG':'SHORT']+=Math.abs(size);
  }
  // Also of a coin that is gone from the list of positions: what was closed there is booked at a price of now.
  const mark=pos(out.row?.mark_price);if(mark)this.marks.set(contract,{mark,at:this.now()});
  return out;
 }
 async #trades(contract,text){
  const rows=await this.trade.myTrades({contract,limit:'100'});
  if(!Array.isArray(rows))throw err('GATE_TRADES_UNREADABLE','체결 내역을 읽지 못했습니다');
  const mine=rows.filter(r=>r?.text===text),size=mine.reduce((a,r)=>a+Math.abs(num(r.size)??0),0);
  return size>0?{size,price:mine.reduce((a,r)=>a+Math.abs(num(r.size)??0)*num(r.price),0)/size}:null;
 }

 // ---- orders ----------------------------------------------------------------------
 #lane(id){return this.state.lanes.find(l=>l.id===id)??null}
 #left(l){return p12(l.qty-l.out)}
 /** Sends one immediate order. It is on record before it goes out, so an answer that never came is looked up (#resolve) and never
  * sent twice. rec: {kind: ENTRY | EXIT | ADD | CUT, contract, size (signed), lane?} */
 async #send(rec,{price='0'}={}){
  const s=this.state,opens=rec.kind==='ENTRY'||rec.kind==='ADD',key=rec.contract.replace('_','')+(rec.kind==='ENTRY'||rec.kind==='EXIT'?'|SHORT':'|LONG');
  Object.assign(rec,{text:`${WEAK_TEXT}${{ENTRY:'e',EXIT:'x',ADD:'a',CUT:'c'}[rec.kind]}${(s.seq++).toString(36)}-${(Math.floor(this.now()/1000)%2176782336).toString(36)}`,at:this.now()});
  s.sent.push(rec);
  try{if(opens)this.#write();else this.#save()}
  catch{s.sent=s.sent.filter(x=>x!==rec);throw err('WEAK_SAVE_FAILED','기록 파일을 저장하지 못해 주문하지 않았습니다')}
  this.sending.add(key);
  try{
   let row,timed=true,synced=false;
   for(let i=0;;i++)try{
    if(i){rec.at=this.now();this.#save()}
    // Gate turns it away once it is fifteen seconds old: one that is looked up in vain after thirty (#resolve) can no longer arrive, and
    // what closes something is never carried out twice, the second time on somebody else's part of the position.
    row=await this.trade.placeOrder({contract:rec.contract,size:rec.size,price,tif:'ioc',text:rec.text,...(opens?{}:{reduce_only:true})},
     {...(opens?{beforeSend:()=>this.halting||!this.state.armed||!this.available()?'WEAK_STOPPED':null}:{}),...(timed?{expireAt:this.now()+EXPIRES}:{})});
    break;
   }catch(e){
    if(throttled(e)&&i<3){await this.sleep(1000*(i+1));continue}
    // The two clocks are too far apart for the time limit: measured again, and once more with it. Turned away again: without it. A close also
    // when it is turned away by a name that is not one of the known ones: nothing must fail to be closed because of that limit. What opens
    // something is not sent a second time for that: it is not opened.
    const word=String(e?.message||''),apart=/EXPIR/i.test(word)&&refused(e);
    if(timed&&apart&&!synced){synced=true;try{await this.syncClock()}catch{}continue}
    if(timed&&(apart||!opens&&turnedDown(e)&&!OF_THE_ORDER.test(word))){
     timed=false;rec.untimed=true;rec.shared=this.shared.has(rec.contract)||Boolean(rec.lane&&this.#lane(rec.lane)?.mixed);
     if(apart){this.#event('CLOCK_APART',{symbol:rec.contract.replace('_','')});if(!this.clockTold){this.clockTold=true;this.#say('⚠️ 서버 시계와 Gate 시계가 크게 달라 주문이 거절되어 유효 시간 없이 다시 보냈습니다. 서버 시간을 확인해 주세요')}}
     continue;
    }
    // Refused: it does not exist. No answer: it stays on record and is looked up.
    if(refused(e)||e?.code==='ENTRY_NOT_SENT')s.sent=s.sent.filter(x=>x!==rec);
    throw e;
   }
   const done=this.#absorb(rec,row);
   s.sent=s.sent.filter(x=>x!==rec);this.#save();
   return done;
  }finally{this.sending.delete(key)}
 }
 /** What an order did, taken into the position it belongs to. Returns the contracts it filled. */
 #absorb(rec,row){
  const size=Math.abs(num(row?.size)??NaN),left=Math.abs(num(row?.left)??NaN);
  if(!Number.isFinite(size)||!Number.isFinite(left))throw err('GATE_ORDER_UNREADABLE','주문 상태를 읽지 못했습니다');
  const n=p12(size-left),l=rec.lane?this.#lane(rec.lane):null,h=this.state.hedge;
  if(!(n>0))return 0;
  const price=pos(row.fill_price)??this.marks.get(rec.contract)?.mark??(l&&l.qty>0?l.cost/l.qty:null)??h?.avg;
  if(!(price>0))throw err('GATE_ORDER_UNREADABLE','체결 가격을 읽지 못했습니다');
  const fee=mult=>n*price*mult*(num(row.tkfr)??TAKER);
  if(rec.kind==='ENTRY'){if(l){l.qty=p12(l.qty+n);l.cost+=n*price;l.feeIn+=fee(l.mult);this.#cash(-fee(l.mult))}}
  else if(rec.kind==='EXIT'){if(l)this.#sold(l,n,price,fee(l.mult))}
  else if(rec.kind==='ADD'){
   const x=this.state.hedge??={symbol:WEAK_BTC,contract:BTC_CONTRACT,mult:rec.mult,qty:0,avg:0,fees:0,funding:0,openedAt:this.now()};
   x.avg=(x.avg*x.qty+n*price)/(x.qty+n);x.qty=p12(x.qty+n);x.fees+=fee(x.mult);this.#cash(-fee(x.mult));this.state.btcFills.push(this.now());
  }else if(h)this.#cut(n,price,fee(h.mult),rec.why??'HEDGE');
  return n;
 }
 /** Part of a short is bought back. */
 #sold(l,n,price,fee){l.out=p12(l.out+n);l.proceeds+=n*price;l.feeOut+=fee;this.#cash((l.cost/l.qty-price)*n*l.mult-fee)}
 /** Part of the BTC side is gone: booked with its share of the fees and funding so far. */
 #cut(n,price,fee,reason){
  const s=this.state,h=s.hedge,k=Math.min(1,n/h.qty),net=r4((price-h.avg)*n*h.mult-fee-h.fees*k+h.funding*k);
  s.closed.push({id:`BTC|${this.now()}|${s.seq}`,origin:'weak',symbol:WEAK_BTC,direction:'LONG',openedAt:h.openedAt,closedAt:this.now(),entry:h.avg,exit:price,notionalUSD:r4(n*h.mult*h.avg),
   feesUSD:r4(fee+h.fees*k),fundingUSD:r4(h.funding*k),net,netUSD:net,scale:s.scale,reason});
  s.realizedSinceArm=r4(s.realizedSinceArm+net);this.#cash((price-h.avg)*n*h.mult-fee);s.btcFills.push(this.now());
  h.fees*=1-k;h.funding*=1-k;h.qty=p12(h.qty-n);
  if(!(h.qty>1e-9))s.hedge=null;
 }
 /** Orders that got no answer: found by their text while the venue still knows it, else in the account's own trades, else never
  * taken. One that opened something is looked for once more ten minutes later. */
 async #resolve(){
  const s=this.state;let bad=null;
  for(const rec of [...s.sent])try{
   let row=null;
   try{row=await this.trade.getOrder(rec.text)}catch(e){if(!turnedDown(e))throw e}
   if(row?.status==='open'){try{row=await this.trade.cancelOrder(idOf(row))}catch(e){if(!refused(e))throw e;continue}}
   if(!row){const did=await this.#trades(rec.contract,rec.text);if(did)row={size:rec.size,left:Math.max(0,Math.abs(rec.size)-did.size),fill_price:did.price}}
   // A close without a time limit may still come in long after that: with a part of somebody else in the position it is waited for longer.
   const long=rec.untimed&&(rec.kind==='EXIT'||rec.kind==='CUT')&&(rec.shared||this.shared.has(rec.contract)||this.#lane(rec.lane)?.mixed);
   if(!row&&this.now()-rec.at<(long?UNTIMED:UNKNOWN))continue;
   // A sale of BTC that Gate knows nothing of. The position is smaller by just that much: it was carried out all the same, and is not sold a
   // second time, out of a long by hand. As large as before: it never got there. Anything else: BTC is traded by hand right now, so it is
   // looked for longer before Gate is believed (review 2026-12-28).
   if(!row&&rec.kind==='CUT'&&rec.was>0){
    const a=(await this.#sides(rec.contract)).LONG,b=(await this.#positions()).get(rec.contract+'|LONG')?.size??0,is=n=>Math.abs(a-n)<=1e-9&&Math.abs(b-n)<=1e-9;
    if(is(p12(rec.was-Math.abs(rec.size)))){await this.#fresh(rec.contract);row={size:rec.size,left:0,bySize:true}}
    else if(!is(rec.was)&&this.now()-rec.at<LATE)continue;
   }
   if(row){this.#absorb(rec,row);this.guardAt=this.stopsAt=0}
   else if(rec.kind==='ENTRY'||rec.kind==='ADD')s.lost.push(rec);
   s.sent=s.sent.filter(x=>x!==rec);this.#event('ORDER_RESOLVED',{symbol:rec.contract.replace('_',''),reason:row?.bySize?'BY_SIZE':row?'FOUND':'NOT_TAKEN'});this.#save();
  }catch(e){bad??=e}
  // A coin whose entry turned out not to exist.
  if(!s.sent.length&&s.lanes.some(l=>!(l.qty>0))){s.lanes=s.lanes.filter(l=>l.qty>0);this.#save()}
  if(bad)throw bad;
 }
 async #late(){
  const s=this.state,due=s.lost.filter(r=>this.now()-r.at>=LATE);
  for(const rec of due){
   const did=await this.#trades(rec.contract,rec.text);
   s.lost=s.lost.filter(x=>x!==rec);
   if(did){
    // It had arrived after all: taken in, and a coin that is no longer wanted here is closed.
    if(rec.kind==='ENTRY'&&!this.#lane(rec.lane))s.lanes.push({...rec.make,closing:'LATE'});
    this.#absorb(rec,{size:rec.size,left:Math.max(0,Math.abs(rec.size)-did.size),fill_price:did.price});this.#event('LATE_ORDER',{symbol:rec.contract.replace('_','')});this.guardAt=this.stopsAt=0;
    this.#say(`${coinKo(rec.contract.replace('_',''))} 주문이 뒤늦게 체결된 것을 확인했습니다. 계획에 맞춰 정리합니다`);
   }
   this.#save();
  }
 }

 // ---- the stop on the venue ----------------------------------------------------------
 async #protect(l,open=null){
  const s=this.state,left=this.#left(l),stop=roundDecimalToStep(l.cost/l.qty*(1+WEAK_RULES.stopPct/100),l.tick,'UP');
  if(!stop||!(left>0))throw err('WEAK_STOP_PRICE','손절 가격을 계산하지 못했습니다');
  l.stopPrice=String(stop);
  // One whose answer never came may stand on the venue, or have gone off already: that is settled before another one goes out.
  if(s.laying.some(r=>r.lane===l.id)){await this.#strays(l.contract);if(l.stopId)return}
  if(open&&this.#adopt(l,open))return;
  for(let i=0;;i++){
   // On record before it goes out: a stop whose answer never comes must not stay on the venue with nobody knowing of it (#strays).
   const rec={contract:l.contract,size:left,price:l.stopPrice,lane:l.id,at:this.now()};
   s.laying.push(rec);this.#save();
   try{
    const res=await this.trade.placeTrigger({initial:{contract:l.contract,size:left,price:'0',tif:'ioc',reduce_only:true},trigger:{strategy_type:0,price_type:1,price:l.stopPrice,rule:1}});
    if(!idOf(res))throw err('WEAK_STOP_UNCONFIRMED','손절 주문 번호를 받지 못했습니다',502);
    l.stopId=idOf(res);l.stopQty=left;delete l.pastTo;s.laying=s.laying.filter(x=>x!==rec);this.#save();return;
   }catch(e){
    if(refused(e))s.laying=s.laying.filter(x=>x!==rec);
    // No answer: it may stand on the venue already, have gone off, or be about to arrive.
    else for(const ms of [500,2000]){await this.sleep(ms);await this.#strays(l.contract).catch(()=>{});if(l.stopId)return}
    if(i>=2){this.#save();throw e}
    await this.sleep(700*(i+1));
   }
  }
 }
 /** Whether an open trigger is exactly the stop on record `r` ({contract, size, price}) and none that is known already. */
 #like(t,r){
  const i=t?.initial;
  return i?.contract===r.contract&&Number(i.size)===Number(r.size)&&Number(t.trigger?.price)===Number(r.price)&&Number(t.trigger?.rule)===1&&(i.is_reduce_only??i.reduce_only)!==false&&idOf(t)!==''&&!this.stopIds().has(idOf(t))&&!this.state.counted?.includes(idOf(t));
 }
 #adopt(l,list){
  const s=this.state,t=list.find(t=>this.#like(t,{contract:l.contract,size:this.#left(l),price:l.stopPrice}));
  if(!t)return false;
  l.stopId=idOf(t);l.stopQty=this.#left(l);
  const rec=s.laying.find(r=>r.lane===l.id);s.laying=s.laying.filter(r=>r!==rec);
  this.#save();return true;
 }
 /** Stops whose answer never came: looked for on the venue for ten minutes, among those that stand and those that went off. A short that
  * lacks one takes it over (and counts what it bought back, #stopped), else it is taken down. */
 async #strays(only=null){
  const s=this.state;let bad=null;
  for(const contract of new Set(s.laying.map(r=>r.contract)))if(!only||contract===only)try{
   const list=await this.trade.openTriggers(contract);let over=null;
   if(!Array.isArray(list))throw err('GATE_TRIGGERS_UNREADABLE','조건 주문을 읽지 못했습니다');
   for(const r of s.laying.filter(r=>r.contract===contract)){
    let t=list.find(t=>this.#like(t,r));const l=this.#lane(r.lane);
    if(!t){
     over??=[].concat(await this.trade.finishedTriggers(contract));
     t=over.find(t=>t?.finish_as==='succeeded'&&this.#like(t,r)&&!((num(t.create_time)??Infinity)*1000<r.at-120_000));
    }
    if(t&&l&&!l.stopId&&this.#left(l)===Number(r.size)){l.stopId=idOf(t);l.stopQty=Number(r.size)}
    else if(t)s.orphans.push({id:idOf(t),contract,lane:r.lane,at:this.now()});
    if(t||this.now()-r.at>=LATE)s.laying=s.laying.filter(x=>x!==r);
   }
  }catch(e){bad??=e}
  this.#save();
  if(bad)throw bad;
 }
 /** Gate takes a price order down once it is past its time (trigger.expiration, seconds). Which time one gets that was sent without it is not
  * documented: what Gate has for it is read from the order itself, and it is laid anew at half of that. So also with the server gone a
  * short keeps its stop for that long at least. */
 #aged(t){
  const life=num(t.trigger?.expiration)??0,at=num(t.create_time)??0,born=at>1e11?at:at*1000;
  this.stopLife=life>0?life:0;
  return life>0&&born>0&&this.now()-born>=life*500;
 }
 /** Takes the stop of a short down where somebody else's short is in the same position: afterwards it is known to be gone. Gate may answer
  * for one that went off at that very moment, too: what that one bought back is counted first. Throws while it may still stand. */
 async #takeDown(l){
  const t=await this.trade.cancelTrigger(l.stopId);
  if(t?.finish_as==='cancelled'){l.stopId=null;l.stopQty=0;this.#save();return}
  if(await this.#stopped(l)==='OPEN')throw err('WEAK_STOP_PENDING','손절 주문이 취소되었는지 확인하는 중입니다');
 }
 /** The new stop first, then the old one is taken down (#sweepStops); where the new one is refused the old one stays. With somebody else's
  * short in the same position the two together would buy more than its own: there the old one goes first. */
 async #renew(l){
  const s=this.state,id=l.stopId,qty=l.stopQty;
  try{
   if(l.mixed){await this.#takeDown(l);if(!this.#lane(l.id)||l.closing)return}else this.#dropStop(l);
   await this.#protect(l);this.#event('STOP_RENEWED',{symbol:l.symbol});
  }catch(e){
   if(!l.mixed&&!l.stopId){s.orphans=s.orphans.filter(o=>o.id!==id);l.stopId=id;l.stopQty=qty}
   // Looked at again with the next read of the positions, not a minute later.
   this.stopsAt=0;this.#save();throw e;
  }
 }
 #dropStop(l){if(l.stopId){this.state.orphans.push({id:l.stopId,contract:l.contract,lane:l.id,at:this.now()});l.stopId=null;l.stopQty=0}}
 /** Stops that no longer belong to a position are taken off the venue. Until the venue says one is gone its coin stays taken
  * (heldSymbols): it would buy back anybody's short there. */
 async #sweepStops(lane=null){
  const s=this.state;let bad=null;
  const later=(o,e)=>{o.fails=(o.fails??0)+1;o.retryAt=this.now()+Math.min(600_000,3000*2**Math.min(8,o.fails));bad??=e};
  for(const o of [...s.orphans]){
   if(lane&&o.lane!==lane||this.now()<(o.retryAt??0)||!s.orphans.includes(o))continue;
   let t=null;
   try{t=await this.trade.cancelTrigger(o.id)}
   catch(e){
    // Only "there is no such order" counts as gone; a missing right or a full queue does not.
    let gone=false;
    if(missing(e)||turnedDown(e))try{t=await this.trade.getTrigger(o.id);gone=t?.status!=='open'}catch(x){gone=missing(x)}
    if(!gone){later(o,e);continue}
   }
   // It went off after all: for a short it still holds that is its stop; else it met somebody else's.
   if(t?.finish_as==='succeeded')try{
    const l=this.#lane(o.lane);
    if(l)await this.#stopped(l);
    else if(!((num(t.finish_time)??Infinity)*1000<=o.at)&&!s.counted?.includes(String(o.id))&&(await this.#fired(t).then(x=>x.n>0||x.unread)))this.#say(`⚠️ ${coinKo(o.contract.replace('_',''))} 정리 직후 남은 손절 주문이 체결되었습니다. 그 코인에 직접 잡은 숏이 있었다면 Gate에서 확인해 주세요`);
   }catch(x){later(o,x);continue}
   s.orphans=s.orphans.filter(x=>x!==o);this.#save();
  }
  if(bad)throw bad;
 }
 /** What the order of a stop that went off bought back: {n, price, tkfr, order}. Where Gate gives no number for that order it is looked for
  * among the orders that bought in the coin from then on: the one of just that size, sent just then. unread: not known (none like that,
  * or more than one), or not yet; failed: because something could not be read just now. */
 async #fired(t){
  const size=Math.abs(num(t.initial?.size)??0),id=String(t.trade_id??''),named=/^[1-9]\d*$/.test(id);
  const get=async q=>{try{return await this.trade.getOrder(q)}catch(e){if(!missing(e))throw e;return null}};
  const did=(row,order)=>{
   if(row.status==='open')throw err('WEAK_STOP_PENDING','손절 주문이 체결되는 중입니다');
   return {n:Math.abs(num(row.size)??0)-Math.abs(num(row.left)??0),price:pos(row.fill_price),tkfr:row.tkfr,order};
  };
  let failed=false;
  const own=named?await get(id).catch(()=>{failed=true;return null}):null;
  if(own)return did(own,id);
  // From the trades: those of the order with that number, else of the orders that are not known for somebody else's (a text of their own,
  // made on the web or in the app, by Gate itself, or counted for another stop).
  const at=v=>{const x=pos(v);return x===null?null:x>1e11?x:x*1000},from=(at(t.finish_time)??at(t.create_time)??Infinity)-5000,by=new Map();
  try{
   for(let i=0;i<10;i++){
    const page=await this.trade.myTrades({contract:t.initial.contract,limit:'100',...(i?{offset:String(i*100)}:{})});
    if(!Array.isArray(page))throw err('GATE_TRADES_UNREADABLE','체결 내역을 읽지 못했습니다');
    for(const r of page){
     const n=num(r.size),o=String(r.order_id??'');
     if(!(n>0)||(named?o!==id:!(at(r.create_time)>=from)||/^(t-|web|app|liq|auto_del|insur)/i.test(String(r.text??''))||this.state.counted?.includes('o'+o)))continue;
     const x=by.get(o)??{n:0,sum:0};x.n+=n;x.sum+=n*num(r.price);by.set(o,x);
    }
    if(page.length<100||!(at(page.at(-1).create_time)>=from))break;
   }
   if(named){const x=by.get(id);if(x)return {n:Math.min(size,x.n),size,price:x.sum/x.n,order:id,unread:x.n<size-1e-9,failed}}
   else{
    // The trades come newest first; it was among the first after the stop went off. An immediate order never rests in the book.
    const like=[],near=v=>at(v)===null||!pos(t.finish_time)||Math.abs(at(v)-at(t.finish_time))<=5000;
    for(const o of [...by.keys()].reverse().filter(o=>/^[1-9]\d*$/.test(o)&&by.get(o).n<=size+1e-9).slice(0,20)){
     const row=await get(o);
     if(row&&row.status!=='open'&&Math.abs(num(row.size)??0)===size&&(row.is_reduce_only??row.reduce_only)!==false&&(row.tif??'ioc')==='ioc'&&near(row.create_time))like.push([row,o]);
    }
    if(like.length===1)return did(...like[0]);
   }
  }catch{failed=true}
  return {n:0,size,price:null,unread:true,failed};
 }
 /** What was left of a short after its stop went off, where Gate does not say how much that bought back: the least that was there since.
  * null when somebody else's short was in the same position at that time already: then nobody can tell. */
 #leftover(l,id,since){
  const reads=this.reads.get(l.id)??[],left=this.#left(l),before=reads.findLast(x=>x[0]<since),after=reads.filter(x=>x[0]>=since).map(x=>x[1]);
  if(l.low?.id===id)after.push(l.low.n);
  else if(before?before[1]>left+1e-9:l.mixed)return null;
  return Math.min(left,...after);
 }
 /** What is on that side of the coin, once its own read says so twice and the list of all positions the same. */
 async #steady(contract,side){
  const a=(await this.#sides(contract))[side];await this.sleep(900);
  const b=(await this.#sides(contract))[side],c=(await this.#positions()).get(contract+'|'+side)?.size??0;
  if(a!==b||a!==c)throw err('WEAK_STOP_PENDING','손절 주문이 체결된 수량을 확인하는 중입니다');
  return a;
 }
 /** What the stops of this short bought back, taken from their own orders and never from the size of the position: a short by hand in
  * the same coin is part of that. 'HIT' when one went off, 'OPEN' while its stop stands, else 'NONE'. */
 async #stopped(l){
  const s=this.state;let hit=false,open=false;
  if(s.laying.some(r=>r.lane===l.id))await this.#strays(l.contract);
  for(const id of [l.stopId,...s.orphans.filter(o=>o.lane===l.id).map(o=>o.id)].filter(Boolean)){
   let t=null;
   try{t=await this.trade.getTrigger(id)}catch(e){if(!missing(e))throw e}
   if(t?.status==='open'){if(id===l.stopId)open=true;continue}
   const own=id===l.stopId;
   if(!(t?.status==='finished'&&t.finish_as==='succeeded')){if(own){if(t){l.stopId=null;l.stopQty=0}else this.#dropStop(l)}continue}
   const did=await this.#fired(t);let n=did.n;
   // The order it became has no number yet and is not found, or is gone from Gate. It may have filled in part only: what is still there
   // tells, and the rest is closed from here instead of being forgotten without a stop.
   if(did.unread){
    if(l.ask?.id!==String(id))l.ask={id:String(id),at:this.now(),n:0};
    const since=(num(t.finish_time)??0)*1000,low=this.#leftover(l,String(id),since-5000),asked=this.now()-Math.max(since,l.ask.at);
    if(low!==null&&!(l.low?.id===String(id)&&l.low.n<=low)){l.low={id:String(id),n:low};this.#save()}
    // Order and trades cannot be read just now: such an order fills whole as a rule, and what is there may be somebody's new short. Only
    // where theirs was in it before is it written off soon.
    if(asked<SAID||did.failed&&(low===null?++l.ask.n<4:asked<UNREAD))throw err('WEAK_STOP_PENDING','손절 주문이 체결된 수량을 확인하는 중입니다');
    if(low!==null){
     const there=await this.#steady(l.contract,'SHORT'),left=this.#left(l);
     n=Math.min(did.size,Math.max(n,p12(left-Math.min(low,there))));
     // More than is left of its own: somebody has gone short in the same coin meanwhile.
     if(there>left-n+1e-9)l.mixed=true;
    }else if(!(n>0)){
     n=did.size;this.#say(`⚠️ ${coinKo(l.symbol)} 손절이 나갔는데 체결된 수량을 읽지 못했습니다. 직접 잡은 숏과 섞여 있어 전부 체결된 것으로 적습니다. Gate에서 남은 숏을 확인해 주세요`);
    }
   }
   // It had gone off before a smaller size was seen and booked as closed by hand, and only now says so: not counted twice. What is
   // there now tells; only with somebody else's short in the position (or where it bought more than was booked) the time it went off has
   // to. One that went off after that booking is not in it, whatever a read that lags behind shows.
   const done=(num(t.finish_time)??0)*1000,hands=(l.hands??[]).filter(h=>!(done>(h.by??h.at)+30_000));
   if(n>0&&hands.length){
    const there=(await this.#sides(l.contract)).SHORT,left=this.#left(l);
    if(Math.abs(there-left)<=1e-9&&n<=hands.reduce((a,h)=>a+h.n,1e-9))n=0;
    else if(Math.abs(there-Math.max(0,left-n))>1e-9)for(const h of hands)if(!(done>h.at)){const k=Math.min(h.n,n);h.n=p12(h.n-k);n=p12(n-k)}
   }
   n=p12(Math.min(n,this.#left(l)));
   if(own){l.stopId=null;l.stopQty=0}
   s.orphans=s.orphans.filter(o=>o.id!==id);s.counted=[...(s.counted??[]),String(id),...(did.order?['o'+did.order]:[])].slice(-300);
   // Whatever is left of it is closed from here.
   hit=true;l.closing='STOP';if(!(n>1e-9))continue;
   this.#absorb({kind:'EXIT',contract:l.contract,lane:l.id},{size:n,left:0,fill_price:did.price??l.stopPrice,tkfr:did.tkfr});
   if(!(this.#left(l)>1e-9))break;
  }
  if(hit){if(!(this.#left(l)>1e-9))this.#book(l);else this.#dropStop(l)}
  this.#save();return hit?'HIT':open?'OPEN':'NONE';
 }
 /** What was closed elsewhere is booked at the price of now: read again unless it is seconds old. */
 async #fresh(contract){
  if(this.now()-(this.marks.get(contract)?.at??-Infinity)<3000)return;
  try{const mark=pos((await this.tickers()).find(t=>t.contract===contract)?.mark_price);if(mark)this.marks.set(contract,{mark,at:this.now()})}catch{}
 }
 /** Closed by hand, or by the venue itself. What is left of it, if anything, stays and gets a stop for its new size. */
 #byHand(l,n){
  const mark=this.marks.get(l.contract)?.mark??l.cost/l.qty;
  this.#sold(l,n,mark,n*mark*l.mult*TAKER);this.#event('CLOSED_BY_HAND',{symbol:l.symbol,contracts:n});
  // The size had stood still from when it was first seen until now: what went off before the middle of that is in it.
  (l.hands??=[]).push({n,at:((l.seenAt??this.now())+this.now())/2,by:this.now()});
  if(!(this.#left(l)>1e-9))this.#book(l);else{this.#dropStop(l);this.stopsAt=0}
  this.#save();
 }
 /** Nothing on that side of the coin, said by the coin itself twice and by the list of all positions. */
 async #nothing(contract,side){
  for(let i=0;i<2;i++){if((await this.#sides(contract))[side]>1e-9)return false;await this.sleep(900)}
  return !((await this.#positions()).get(contract+'|'+side)?.size>1e-9);
 }

 // ---- closing ------------------------------------------------------------------------
 /** Closes one short. The venue is asked with a reduce-only order even when a read says nothing is there: a read may lag behind, and
  * such an order cannot open anything. */
 async #exit(l,reason){
  if(!this.#lane(l.id))return;
  l.closing??=reason;
  if(this.state.sent.some(r=>r.lane===l.id))throw err('WEAK_ORDER_UNCONFIRMED','앞선 주문 결과를 확인하는 중입니다');
  // Its stop may have gone off a moment ago: what that one bought back is not bought back again. Where the stop cannot be read, closing
  // goes on without it after three tries, after eight where nothing is there; after half an hour where less is there than its own size,
  // and with somebody else's short in it not at all: what is there may all be theirs. A stop that has not gone off stands meanwhile.
  try{
   const stop=await this.#stopped(l);l.blind=0;delete l.blindAt;
   // The price has just been past its stop and Gate has that standing yet: it may have gone off a moment ago all the same, and what is
   // there now be somebody's new short.
   if(stop==='OPEN'&&this.now()-(l.pastAt??-Infinity)<SAID)throw err('WEAK_STOP_PENDING','손절 주문이 나갔는지 확인하는 중입니다');
  }catch(e){
   l.blind=(l.blind??0)+1;l.blindAt??=this.now();
   if(l.blind<3||e?.code==='WEAK_STOP_PENDING')throw e;
   const there=(await this.#sides(l.contract)).SHORT,left=this.#left(l);
   if(l.mixed||there>left+1e-9||there<left-1e-9&&(there>1e-9?this.now()-l.blindAt<UNREAD:l.blind<8))throw e;
  }
  if(!this.#lane(l.id))return;
  // Its stop stands while it is closed: both orders are reduce-only and cannot buy more than there is, and it is what is left should the
  // order below not get through. Only with somebody else's short in the same position, where both would buy, it is taken down first (and
  // laid again when the close fails, #checkStops): where the price is past it and Gate did not carry it out, or near enough to get there
  // before it can be taken down afterwards (2026-12-25: closed by the loss limit just under its stop, which went off seconds later and
  // bought back the short by hand). Where it can neither be taken down nor goes off nothing is sent on top of it, however long that takes:
  // it closes what is its own as soon as Gate carries it out, the two together would close the other as well.
  if(l.stopId&&!((this.marks.get(l.contract)?.mark??Infinity)<Number(l.stopPrice)*NEAR_STOP)&&(await this.#sides(l.contract)).SHORT>this.#left(l)+1e-9)try{await this.#takeDown(l);if(!this.#lane(l.id))return}
  catch(e){
   let stands=true;
   if(refused(e))try{stands=await this.#stopped(l)==='OPEN'}catch{}
   if(!this.#lane(l.id))return;
   if(stands){
    if((l.stuck=(l.stuck??0)+1)>=3&&this.now()-(l.stuckToldAt??-Infinity)>=STUCK_AGAIN){l.stuckToldAt=this.now();this.#say(`⚠️ ${coinKo(l.symbol)} ${(this.marks.get(l.contract)?.mark??0)<Number(l.stopPrice)?'정리하려는데 Gate가 손절 주문을 취소하지 않고 있습니다':'가격이 손절선을 넘었는데 Gate가 손절 주문을 실행하지도 취소하지도 않고 있습니다'}. 같은 코인에 직접 잡은 숏이 있어, 여기서 정리 주문을 또 내면 그 숏까지 줄어들 수 있어 보내지 않습니다. 몇 초에서 1분마다 다시 확인합니다. 급하면 Gate에서 직접 정리해 주세요`);}
    throw e;
   }
  }
  l.stuck=0;delete l.stuckToldAt;let beside=false;
  for(let i=0;i<6&&this.#left(l)>1e-9;i++){
   const left=this.#left(l),there=(await this.#sides(l.contract)).SHORT,size=there>1e-9?Math.min(left,there):left;beside||=there>left+1e-9;
   // Less there than its own, in a position that is not only its own: its stop has just gone off, or part was closed by hand. What is
   // there may be all somebody else's: the guard finds out first (seconds, a minute at most).
   if(!i&&l.mixed&&there>1e-9&&there<left-1e-9)throw err('WEAK_SIZE_UNSETTLED','기록보다 적은 수량을 확인하는 중입니다');
   let n=0;
   try{n=await this.#send({kind:'EXIT',contract:l.contract,size,lane:l.id})}
   catch(e){if(!turnedDown(e)||there>1e-9)throw e}
   if(!(this.#left(l)>1e-9))break;
   await this.sleep(n>0?400:900);
   // Nothing more was sold and nothing more is there: its stop went off just now, or it was closed by hand.
   if(there<left-1e-9&&await this.#nothing(l.contract,'SHORT')){
    try{await this.#stopped(l)}catch(e){if((l.blind=(l.blind??0)+1)<8)throw e}
    if(this.#lane(l.id)&&this.#left(l)>1e-9){await this.#fresh(l.contract);this.#byHand(l,this.#left(l))}
    return;
   }
  }
  if(this.#left(l)>1e-9)throw err('WEAK_EXIT_PARTIAL','정리 주문이 일부만 체결되었습니다');
  this.#book(l);this.#save();
  // From here on its stop could only buy back the other short: down at once, not with the next turn.
  if(beside)try{await this.#sweepStops(l.id)}catch{}
 }
 /** Finishes a close that was begun, again and again with growing pauses. False while it pauses. */
 async #finish(l,reason=l.closing){
  if(this.now()<(l.retryAt??0))return false;
  try{await this.#exit(l,reason);return true}
  catch(e){
   l.fails=(l.fails??0)+1;l.retryAt=this.now()+Math.min(60_000,3000*2**Math.min(4,l.fails-1));
   if(!l.stopId)this.stopsAt=0;
   this.#save();throw e;
  }
 }
 #book(l){
  const s=this.state,entry=l.cost/l.qty,exit=l.proceeds/l.out,reason=l.closing??'BY_HAND',net=r4((entry-exit)*l.qty*l.mult-l.feeIn-l.feeOut+(l.funding||0));
  s.closed.push({id:l.id,origin:'weak',symbol:l.symbol,direction:'SHORT',openedAt:l.openedAt,closedAt:this.now(),entry,exit,notionalUSD:r4(l.cost*l.mult),feesUSD:r4(l.feeIn+l.feeOut),fundingUSD:r4(l.funding||0),
   net,netUSD:net,scale:l.scale,reason,rank:l.rank??null});
  s.realizedSinceArm=r4(s.realizedSinceArm+net);
  // Not taken again for a day after its stop, nor when Sung closed it.
  if(reason==='STOP'||reason==='BY_HAND'||reason==='NO_STOP')s.cooling[l.symbol]=weakBarOf(this.now())+WEAK_RULES.coolBars*WEAK_BAR;
  this.#dropStop(l);s.lanes=s.lanes.filter(x=>x!==l);this.reads.delete(l.id);
  this.#event('CLOSED',{symbol:l.symbol,reason,netUSD:net});
  if(reason==='STOP')this.#say(`${coinKo(l.symbol)} 숏 손절 ${usd(net)} · 남은 숏 ${s.lanes.length}개`);
  if(reason==='BY_HAND')this.handed.push({symbol:l.symbol,net});
 }
 async #closeAll(reason){
  const s=this.state;let bad=null;
  if(s.sent.length)try{await this.#resolve()}catch(e){bad??=e}
  if(s.lanes.length||s.hedge)s.wind??={n:s.lanes.length,btc:Boolean(s.hedge),before:s.realizedSinceArm};
  try{await each([...s.lanes],l=>this.#finish(l,reason))}catch(e){bad??=e}
  // The BTC side goes with the shorts that are gone, not before them.
  try{await this.#hedge(reason)}catch(e){bad??=e}
  if(!s.lanes.length&&!(s.hedge?.qty>0)&&!s.sent.length){
   if(s.wind)this.#say(`모두 정리했습니다 · 숏 ${s.wind.n}개${s.wind.btc?'와 BTC 롱':''} ${usd(r4(s.realizedSinceArm-s.wind.before))}${s.restUntil?` · 비트코인이 ${this.#rise()} ${this.#clock(s.restUntil)}까지 쉽니다`:''}`);
   s.wind=s.dropping=null;s.flatten=false;this.#save();
  }else bad??=err('WEAK_STILL_CLOSING','아직 정리하는 중입니다');
  if(bad)throw bad;
 }
 /** What the shorts are worth, at their entry. */
 #shortValue(){return this.state.lanes.reduce((a,l)=>a+(l.qty>0?this.#left(l)*l.mult*l.cost/l.qty:0),0)}
 #band(){const s=this.state;return (s.baseUSD??this.funds?.equity??0)*s.scale*WEAK_RULES.hedgeBandPct/100}
 /** BTC long to the size of the shorts (their entry value): moved only when it is off by more than 5 % of the account x size, or when
  * nothing is left to balance. A short counts as covered once this has gone through. Without a BTC side: what is left of one is sold. */
 async #hedge(why='HEDGE'){
  const s=this.state,want=this.btc?this.#shortValue():0,h=s.hedge;
  if(!(want>0)&&!(h?.qty>0))return;
  if(s.sent.some(r=>r.contract===BTC_CONTRACT))throw err('WEAK_ORDER_UNCONFIRMED','앞선 BTC 주문 결과를 확인하는 중입니다');
  const k=(await this.contracts()).get(WEAK_BTC),mult=pos(k?.contractSizeBase),mark=pos((await this.tickers()).find(t=>t.contract===BTC_CONTRACT)?.mark_price);
  if(!mult||!mark)throw err('WEAK_BTC_PRICE','BTC 가격을 읽지 못했습니다');
  this.marks.set(BTC_CONTRACT,{mark,at:this.now()});
  const have=h?.qty??0,target=Math.round(want/(mark*mult)),off=Math.abs(target-have)*mark*mult;
  const band=this.#band();
  if(off>0&&!(target>0&&have>0&&off<=band)){
   if(target>have){
    // Off: nothing is bought any more. The shorts that have no BTC side yet are closed instead (tick).
    if(!s.armed)return;
    if(await this.#leverage(BTC_CONTRACT,k,await this.#btcFree()))await this.#btcFree();
    for(let i=0;i<3&&(s.hedge?.qty??0)<target;i++)await this.#send({kind:'ADD',contract:BTC_CONTRACT,size:p12(target-(s.hedge?.qty??0)),mult});
   }else for(let i=0;i<4&&(s.hedge?.qty??0)>target;i++){
    const own=s.hedge.qty,there=Math.max((await this.#sides(BTC_CONTRACT)).LONG,(await this.#positions()).get(BTC_CONTRACT+'|LONG')?.size??0);
    // Smaller than on record in both lists: cut by hand. The guard settles that from reads of its own; nothing is taken off here on a guess.
    if(there<own-1e-9){this.guardAt=0;throw err('WEAK_BTC_READ','BTC 롱이 기록보다 작아 다시 확인합니다')}
    await this.#send({kind:'CUT',contract:BTC_CONTRACT,size:-p12(own-target),was:there,why:target>0?'HEDGE':why});
   }
   if(Math.abs((s.hedge?.qty??0)-target)>=1)throw err('WEAK_HEDGE_PARTIAL','BTC 주문이 일부만 체결되었습니다');
  }
  for(const l of s.lanes)if(l.qty>0)l.covered=true;
  this.#save();
 }
 /** A quarter or more of the BTC side has no short (several were stopped out within one bar, or an order for it came late). Less than that
  * waits for the next 4H open, as in the study. */
 #loose(){
  const s=this.state,h=s.hedge;if(!this.btc||!(h?.qty>0))return false;
  // A little more than the band of #hedge, which counts in whole contracts at a price of its own.
  const one=h.mult*(this.marks.get(BTC_CONTRACT)?.mark??h.avg),has=h.qty*one,over=has-this.#shortValue();
  return over>=has*WEAK_LOOSE&&over>this.#band()*1.05+one;
 }
 /** The BTC side was taken out: what is left of it is sold now, not at the next 4H open. Its own size only: a BTC long by hand in the same
  * position stays as it is. Told once it is gone, also when that is known only later (dropping: what BTC had brought until then). */
 async #dropBtc(){
  const s=this.state,net=()=>s.past.btcNet+s.closed.reduce((a,x)=>x.direction==='SHORT'?a:a+x.netUSD,0);
  if(s.hedge?.qty>0){s.dropping??={net:net()};await this.#hedge('NO_BTC');if(s.hedge?.qty>0)return}
  const got=r4(net()-s.dropping.net);s.dropping=null;this.#event('BTC_SIDE_GONE',{coins:s.lanes.length,netUSD:got});this.#save();
  this.#say(`BTC 롱이 모두 정리되었습니다 ${usd(got)} · 이제 이 방식은 BTC를 잡지 않아 직접 잡은 BTC와 섞이지 않습니다${s.lanes.length?` · 숏 ${s.lanes.length}개는 그대로 관리합니다`:''}`);
 }
 #handCut(n,mark){this.#event('CLOSED_BY_HAND',{symbol:WEAK_BTC,contracts:n});this.#cut(n,mark,n*mark*this.state.hedge.mult*TAKER,'BY_HAND')}
 /** BTC as the venue has it now. Throws while there is a BTC long that is not its own: the two would become one position. */
 async #btcFree(){
  const sides=await this.#sides(BTC_CONTRACT);
  if(Math.max(sides.LONG,(await this.#positions()).get(BTC_CONTRACT+'|LONG')?.size??0)>(this.state.hedge?.qty??0)+1e-9){
   // One of its own that got no answer may have come late: that is settled first (#late).
   if(this.state.lost.some(r=>r.contract===BTC_CONTRACT))throw err('WEAK_ORDER_UNCONFIRMED','앞선 BTC 주문 결과를 확인하는 중입니다');
   throw err('WEAK_BTC_TAKEN','직접 잡은 BTC 롱이 있어 합쳐지지 않게 멈췄습니다');
  }
  return sides;
 }
 /** The cross leverage of a coin: only when both of its sides are on cross margin, at five times or more. */
 #crossOf(rows){
  const of=rows.map(r=>num(r?.leverage)===0?num(r.cross_leverage_limit)??0:0),limit=Math.min(...of);
  return of.length&&limit>=MIN_LEVERAGE?limit:null;
 }
 /** Cross margin. The coins it sells all stand at ten times (`same`), so that each locks the same margin; one that allows less has its own most.
  * BTC, which is also traded by hand, keeps what it has from five times on. Nothing is changed under anybody's position. True when Gate was
  * asked for a change: somebody may have gone into the coin meanwhile, so the caller reads it again. */
 async #leverage(contract,k,sides,same=false){
  const has=this.#crossOf(sides.rows),lev=Math.min(LEVERAGE,pos(k?.raw?.leverage_max)??LEVERAGE),taken=sides.LONG||sides.SHORT;
  if(has&&(!same||taken||sides.rows.every(r=>num(r.cross_leverage_limit)===lev)))return false;
  if(taken)throw err('WEAK_MARGIN_MODE',`${contract.replace('_USDT','')}에 다른 포지션이 있어 교차 마진으로 바꿀 수 없습니다`);
  // Gate says that it does not know the coin, and still has a position there in its list: it is asked again later.
  if(!sides.rows.length){const all=await this.#positions();if(all.has(contract+'|LONG')||all.has(contract+'|SHORT'))throw err('GATE_POSITIONS_UNREADABLE','포지션을 읽지 못했습니다')}
  let res,now=sides;
  for(let i=0;;i++)try{res=[].concat(await this.trade.setDualCrossLeverage(contract,lev));break}
  catch(e){
   if(throttled(e)&&i<3){
    await this.sleep(1000*(i+1));now=await this.#sides(contract);if(!(now.LONG||now.SHORT))continue;
    // Somebody went into it meanwhile. A coin to be sold is his; BTC is bought beside his short, but never on isolated margin.
    if(!same&&!this.#crossOf(now.rows))throw err('WEAK_MARGIN_MODE',`${contract.replace('_USDT','')}에 다른 포지션이 있어 교차 마진으로 바꿀 수 없습니다`);
    return true;
   }
   // The amount does not depend on it: a coin that is on cross margin of five times or more all the same is sold as it is. Without an answer
   // it is read again first, which also shows that calls get through.
   if(!refused(e))now=await this.#sides(contract);
   const kept=now.LONG||now.SHORT?null:this.#crossOf(now.rows);
   if(!kept)throw e;
   if(kept!==lev){this.kept.push({symbol:contract.replace('_',''),leverage:kept});this.#event('LEVERAGE_KEPT',{symbol:contract.replace('_',''),leverage:kept,reason:labelOf(e)})}
   return true;
  }
  if(!res.length||res.some(r=>num(r?.leverage)!==0))throw err('CROSS_NOT_CONFIRMED','교차 마진을 확인하지 못했습니다');
  return true;
 }

 // ---- the clock ------------------------------------------------------------------
 /** Called every few seconds and right after each 4H open. */
 tick(){
  if(this.busy)return Promise.resolve(false);
  return this.#alone(async()=>{
   const s=this.state,bar=weakBarOf(this.now());let bad=null;
   // Each step on its own: a failed one never keeps the next from protecting the account.
   const step=async fn=>{try{await fn()}catch(e){bad??=e}};
   if(s.armed||this.#holding()||s.lost.length||s.dropping){
    if(s.sent.length)await step(()=>this.#resolve());
    if(s.lost.length)await step(()=>this.#late());
    if(this.now()-this.guardAt>=GUARD)await step(()=>this.#guard());
    if(!this.btc&&(s.hedge?.qty>0||s.dropping)&&!s.flatten&&!s.sent.length)await step(()=>this.#dropBtc());
    if(s.flatten)await step(()=>this.#closeAll(s.stop?'LOSS_LIMIT':'FLATTEN'));
    else if(s.lastBar!==bar)await step(()=>this.#bar(bar));
    else if(!s.sent.length&&this.#loose())await step(async()=>{
     const had=s.hedge.qty;await this.#hedge();if(!((s.hedge?.qty??0)<had))return;
     this.#event('HEDGE_CUT_EARLY',{coins:s.lanes.length});
     this.#say(`BTC 롱이 숏보다 많아져 다음 4시간봉까지 기다리지 않고 ${Math.round(100*(1-(s.hedge?.qty??0)/had))}% 줄였습니다 · 남은 숏 ${s.lanes.length}개`);
    });
    // Turned off before their BTC side was bought: those shorts go again rather than stand alone.
    if(!s.armed&&!s.flatten&&!s.sent.length)this.#alones('끄는 순간 BTC 롱이 아직 없던');
    for(const l of s.lanes.filter(l=>l.closing))await step(()=>this.#finish(l));
    if(this.btc&&!s.armed&&!s.flatten&&!s.lanes.length&&s.hedge?.qty>0&&!s.sent.length)await step(()=>this.#hedge('ALONE'));
    if(s.laying.length&&this.now()-this.strayAt>=STOP_CHECK){this.strayAt=this.now();await step(()=>this.#strays())}
    if(s.orphans.length)await step(()=>this.#sweepStops());
   }
   if((s.armed||this.#holding()||s.closed.length&&s.closed.at(-1).closedAt>(s.fundAt??0))&&this.now()-this.fundsAt>=600_000){this.fundsAt=this.now();await step(()=>this.#funding())}
   if(this.now()-this.askedAt>=300_000){
    // The page shows the account figure (and whether the account can be used at all) before it is ever turned on.
    this.askedAt=this.now();
    try{await this.#account();this.accountError=null}catch(e){this.accountError=e?.httpStatus?e.message:null}
   }
   this.#overdue(bar,bad);
   if(!bad){this.lastError=null;return true}
   const code=String(bad?.code||bad?.message||'WEAK_FAILED').slice(0,60);
   if(code!==this.lastError)this.log('[GATE_WEAK]',code,labelOf(bad));
   this.lastError=code;return false;
  });
 }
 /** Shorts without a BTC side are marked to be closed. */
 #alones(why){
  const list=this.btc?this.state.lanes.filter(l=>l.qty>0&&!l.covered&&!l.closing):[];
  if(!list.length)return;
  for(const l of list)l.closing='NO_HEDGE';
  this.#event('NO_HEDGE',{coins:list.length});this.#save();this.#say(`${why} 숏 ${list.length}개를 정리합니다`);
 }
 /** Something that should have been done minutes ago: told, and again every 30 minutes. */
 #overdue(bar,bad){
  const s=this.state,now=this.now(),long=(key,on,ms)=>{if(!on){delete this.since[key];return false}return now-(this.since[key]??=now)>=ms};
  const closing=long('closing',s.flatten||s.lanes.some(l=>l.closing)||!this.btc&&s.hedge?.qty>0,180_000),alone=long('alone',this.btc&&s.lanes.some(l=>l.qty>0&&!l.covered),180_000),late=s.armed&&s.lastBar!==bar&&now-bar>=1_800_000;
  if(!(closing||alone||late)||now-this.lateSaidAt<1_800_000)return;
  this.lateSaidAt=now;bad??=this.fails.bar===bar?this.fails.error:null;
  this.#say(`⚠️ ${closing?'정리가 끝나지 않았습니다':alone?'숏만큼 BTC 롱을 맞추지 못했습니다':'이번 4시간봉 점검이 늦어지고 있습니다'}${bad?` (${bad.httpStatus?bad.message:labelOf(bad)})`:''} · 숏 ${s.lanes.length}개. 계속 다시 시도합니다. Gate에서 직접 확인해 주세요`);
 }
 async #bar(bar){
  const s=this.state,now=this.now();
  // The candle that just closed needs a moment; while an update installs the bar waits for the restart.
  if(now-bar<SETTLE||now<this.retryAt||!this.available())return;
  try{
   if(this.rest?.bar!==bar){const rows=await this.klines(WEAK_BTC,READ),end=weakRestUntil(rows,bar);this.rest={bar,until:end,pct:end?weakShockPct(rows,end):null}}
   const until=this.rest.until;
   s.restUntil=until!==null&&until>bar?until:null;s.restPct=s.restUntil?r4(this.rest.pct)||null:null;
   if(s.restUntil){
    if(!s.resting){s.resting=true;this.#event('REST',{reason:'BTC_RISE',until});this.#save();if(!s.lanes.length&&s.armed)this.#say(`😴 쉬는 중입니다. 비트코인이 ${this.#rise()} ${this.#clock(until)}까지 새로 잡지 않습니다. 이런 때는 알트가 한꺼번에 튀어 오를 수 있어 들어가지 않는 규칙입니다 · 이 방식의 포지션은 지금 없습니다 · 하실 일은 없습니다`)}
    if(s.lanes.length||s.hedge?.qty>0||s.sent.length)await this.#closeAll('REST');
   }else{
    const due=(s.resting||s.check===null||s.check<weakDueBar(bar))&&(s.armed||s.lanes.length>0);let bad=null;
    if(due&&now-bar<WEAK_LOOK_AFTER)return;
    if(due)try{await this.#look(bar)}catch(e){bad=e}
    else s.resting=false;
    // Also after a look that broke off half way: what is short is balanced.
    if(this.btc)try{await this.#hedge()}catch(e){bad??=e}
    if(bad)throw bad;
   }
   s.lastBar=bar;this.retryAt=0;this.#save();
  }catch(e){
   if(this.fails.bar!==bar)this.fails={bar,n:0};
   this.retryAt=this.now()+(++this.fails.n<10?30_000:120_000);this.fails.error=e;
   // Only Sung can clear these: told at once, once for each bar.
   if(['WEAK_BTC_TAKEN','WEAK_MARGIN_MODE','WEAK_HEDGE_REQUIRED'].includes(e?.code)&&!this.fails.told){this.fails.told=true;this.#say(`⚠️ ${e.message}. 풀리면 자동으로 이어서 합니다 · 숏 ${s.lanes.length}개`)}
   if(this.now()-bar>GIVE_UP&&!s.restUntil){
    s.lastBar=bar;this.#event('BAR_GIVEN_UP',{reason:labelOf(e)});this.#save();
    if(!s.sent.length)this.#alones('⚠️ 두 시간 동안 BTC 롱을 맞추지 못해');
   }
   throw e;
  }
 }
 /** The daily look: every large coin is ranked, what is no longer weak is closed, the free seats are filled with the weakest. */
 async #look(bar){
  const s=this.state,contracts=await this.contracts(),quotes=await this.tickers(),R=WEAK_RULES;
  const vol=new Map(quotes.map(t=>[t.contract,num(t.volume_24h_quote)??num(t.volume_24h_settle)??0]));
  const mine=new Set(s.lanes.map(l=>l.symbol));
  const list=[...contracts.values()].filter(c=>weakCoin(c)&&c.tradable===true&&pos(c.contractSizeBase)&&pos(c.tickSize)).map(c=>c.symbol),stops=this.stops,go=()=>{
   if(!this.available())throw err('UPDATE_IN_PROGRESS','업데이트가 끝난 뒤 이어서 합니다');
   // Pressed 중지 while the candles were being read: the press is answered at once, what it holds is looked at again without buying.
   if(this.stops!==stops)throw err('WEAK_STOPPED','중지를 눌러 점검을 멈췄습니다');
  };
  if(list.length<R.top)throw err('WEAK_CONTRACTS_SHORT','종목 목록이 너무 짧습니다');
  // The candles of a bar do not change: read once, also when the rest of the look has to be tried again.
  if(this.seen?.bar!==bar||[...mine].some(x=>list.includes(x)&&!this.seen.read.has(x))){
   const top=list.sort((a,b)=>(vol.get(gateOf(b))??0)-(vol.get(gateOf(a))??0)).slice(0,LOOK_AT),got=[],lost=[],read=new Set([...top,...[...mine].filter(x=>list.includes(x))]);
   await each([...read],async symbol=>{
    go();
    for(let i=0;i<2;i++)try{const f=weakFeatures(await this.klines(symbol,READ),bar);if(f)got.push({symbol,...f});return}catch{if(i===0)await this.sleep(500)}
    lost.push(symbol);
   },6);
   // Too many holes would silently change the ranking; a coin it holds must be known.
   if(lost.length>Math.max(3,top.length*.03)||lost.some(x=>mine.has(x)))throw err('WEAK_CANDLES_INCOMPLETE','4시간봉을 다 읽지 못했습니다');
   this.seen={bar,coins:got,failed:lost.length,read};
  }
  const {coins,failed}=this.seen;
  const plan=weakPlan(coins,mine);
  if(!plan)throw err('WEAK_TOO_FEW_COINS','순위를 매길 코인이 부족합니다');
  for(const l of s.lanes)l.rank=plan.rank.get(l.symbol)??null;
  const out=s.lanes.filter(l=>plan.exits.includes(l.symbol)),before=s.realizedSinceArm,skipped=[],taken=[];let bad=null;
  this.kept=[];
  // One the venue refuses to close now is finished later (tick); only an order without an answer holds the rest back.
  try{await each(out,l=>this.#finish(l,'RANK'))}catch(e){if(s.sent.length||!refused(e)&&!e?.httpStatus)bad=e}
  const gone=out.filter(l=>!s.lanes.includes(l)),sold=gone.length;
  // Their stops go first: filling the seats takes a minute or two, and a stop left standing would buy back anybody's short there.
  if(s.orphans.length)try{await this.#sweepStops()}catch{}
  if(s.armed&&!s.flatten&&!bad)try{await this.#fill(bar,plan,contracts,skipped,taken)}catch(e){bad=e}
  const kept=this.kept.filter(x=>taken.includes(x.symbol));
  s.look={at:this.now(),bar,read:coins.length,ranked:plan.coins,failed,size:r4(plan.size),out:sold,taken,skipped};
  if(!bad){s.check=bar;s.resting=false}
  if(!bad||taken.length||sold)this.#event('LOOKED',{bar,taken:taken.length,out:sold,held:s.lanes.length});
  this.#save();
  if(taken.length||sold||!bad&&s.armed)this.#say(`점검${bad?' (도중에 멈춤, 다시 시도합니다)':''} · 새 숏 ${taken.length}개${taken.length?` (${taken.map(coinKo).join(', ')})`:''} · 정리 ${sold}개${sold?` (${gone.map(l=>coinKo(l.symbol)).join(', ')}) ${usd(r4(s.realizedSinceArm-before))}`:''} · 보유 ${s.lanes.length}개 · 켠 뒤 ${usd(r4(s.realizedSinceArm+this.#openNet()-(s.openAtArm||0)))}${kept.length?` · Gate가 배율을 바꾸지 않아 있던 배율로 잡음: ${kept.map(x=>`${coinKo(x.symbol)} ${x.leverage}배`).join(', ')}`:''}`);
  if(bad)throw bad;
 }
 async #fill(bar,plan,contracts,skipped,taken){
  const s=this.state,R=WEAK_RULES;
  if(s.lanes.length>=R.slots)return;
  const account=await this.#account(),notional=account.equity*s.scale/R.slots*plan.size,free=R.slots-s.lanes.length,margin=(this.btc?2:1)*free*notional/LEVERAGE;
  // The shorts (and as much BTC, where it has that side), at ten times leverage: never more than half of what is free on the account.
  if(margin>account.available*.5){
   for(const x of plan.wants.slice(0,free))skipped.push({symbol:x,reason:'MARGIN'});
   this.#event('SKIPPED',{reason:'MARGIN'});this.#say(`증거금이 부족해 새로 잡지 않았습니다 (필요 $${margin.toFixed(0)}, 사용 가능 $${account.available.toFixed(0)})`);return;
  }
  // First of all that the other side can be bought at all.
  if(this.btc)await this.#leverage(BTC_CONTRACT,contracts.get(WEAK_BTC),await this.#btcFree());
  for(const [k,t] of Object.entries(s.cooling))if(t<=this.now())delete s.cooling[k];
  const marks=new Map((await this.tickers()).map(t=>[t.contract,pos(t.mark_price)??pos(t.last)])),wants=[];let row=0;
  for(const symbol of plan.wants)if(s.cooling[symbol])skipped.push({symbol,reason:'COOLING'});else wants.push(symbol);
  // Told to the other runner at once, so that its resting orders are gone from these coins when their turn comes.
  const ahead=wants.slice(0,free+5);for(const x of ahead)this.reserved.add(x);
  try{
   for(const symbol of wants){
    if(s.lanes.length>=R.slots||this.halting||!s.armed)break;
    if(!this.available())throw err('UPDATE_IN_PROGRESS','업데이트가 끝난 뒤 이어서 합니다');
    let why;
    try{why=await this.#enter(bar,symbol,contracts.get(symbol),notional,marks.get(gateOf(symbol)),plan);row=0}
    catch(e){
     // No answer: nothing more is opened until that order is accounted for.
     if(s.sent.length||!refused(e)&&!e?.httpStatus)throw e;
     why=labelOf(e);if(++row>=4)throw e;
    }
    if(why)skipped.push({symbol,reason:why});else taken.push(symbol);
   }
  }finally{for(const x of ahead)this.reserved.delete(x)}
 }
 /** One new short. Returns why it was passed over, or null when it stands with its stop. */
 async #enter(bar,symbol,k,notional,mark,plan){
  const s=this.state,contract=gateOf(symbol);
  if(!k||k.tradable!==true||!mark)return 'NOT_TRADABLE';
  // The seat goes to the next weakest coin; what is already held is not touched here.
  if(k.delistingAt)return 'DELISTING_SOON';
  if(this.held().has(symbol))return 'SCALP_HOLDS';
  // Whole contracts only: some coins also trade in fractions, which not every answer of the venue shows.
  const mult=Number(k.contractSizeBase),size=netContracts({notional,price:mark,multiplier:mult,step:1,min:Math.max(1,pos(k.minContracts)??1)});
  if(!size)return 'MIN_ORDER';
  this.reserved.add(symbol);
  try{
   let sides;
   for(let i=0;;i++){
    const [a,all,open,triggers]=await Promise.all([this.#sides(contract),this.#positions(),this.trade.openOrders(contract),this.trade.openTriggers(contract)]);
    if(!Array.isArray(open)||!Array.isArray(triggers))throw err('GATE_OPEN_ORDERS_UNREADABLE','미체결 주문을 읽지 못했습니다');
    // Nothing there only when the coin's own read and the list of all positions both say so.
    if(a.LONG||a.SHORT||all.has(contract+'|LONG')||all.has(contract+'|SHORT'))return 'OTHER_POSITION';
    sides=a;
    // The other runner takes its own resting orders off a reserved coin within seconds; anybody else's order comes first.
    const theirs=open.filter(o=>!String(o.text||'').startsWith(WEAK_TEXT));
    if(!theirs.length&&!triggers.length)break;
    if(triggers.length||i>=8||theirs.some(o=>!String(o.text||'').startsWith('t-cnet_')))return 'OTHER_ORDER';
    await this.sleep(2000);
   }
   if(this.held().has(symbol))return 'SCALP_HOLDS';
   if(await this.#leverage(contract,k,sides,true)){sides=await this.#sides(contract);if(sides.LONG||sides.SHORT)return 'OTHER_POSITION'}
   // The coin's own mark, seconds old; the list may be a minute old by now.
   const fresh=pos(sides.row?.mark_price),px=fresh&&Math.abs(fresh/mark-1)<.05?fresh:mark;
   const l={id:`${contract}|${bar}|${(s.seq++).toString(36)}`,symbol,contract,mult,tick:String(k.tickSize),scale:s.scale,openedAt:this.now(),rank:plan.rank.get(symbol)??null,covered:!this.btc,qty:0,cost:0,feeIn:0,out:0,proceeds:0,feeOut:0,funding:0};
   s.lanes.push(l);
   const price=String(roundDecimalToStep(px*(1-SLIP),k.tickSize,'DOWN'));
   try{for(let i=0;i<3&&l.qty<size-1e-9;i++){const n=await this.#send({kind:'ENTRY',contract,size:-p12(size-l.qty),lane:l.id,make:{...l,qty:0,cost:0,feeIn:0,out:0,proceeds:0,feeOut:0,funding:0}},{price});if(!(n>0))await this.sleep(700)}}
   catch(e){if(!(l.qty>0)&&!s.sent.some(r=>r.lane===l.id))s.lanes=s.lanes.filter(x=>x!==l);if(!(l.qty>0)||!refused(e)&&e?.code!=='ENTRY_NOT_SENT')throw e}
   if(!(l.qty>0)){s.lanes=s.lanes.filter(x=>x!==l);this.#save();return 'NOT_FILLED'}
   try{await this.#protect(l)}
   catch(e){this.#event('NO_STOP',{symbol,reason:labelOf(e)});this.#say(`⚠️ ${coinKo(symbol)} 손절 주문을 걸지 못해 바로 정리합니다 (${labelOf(e)})`);await this.#exit(l,'NO_STOP');return 'NO_STOP'}
   this.#event('SHORT',{symbol,price:l.cost/l.qty,contracts:l.qty});this.#save();
   return null;
  }finally{this.reserved.delete(symbol)}
 }

 // ---- while it holds something ----------------------------------------------------------
 async #guard(){
  this.guardAt=this.now();
  const s=this.state;
  // Also with nothing left: what was lost when everything was closed counts.
  if(!s.lanes.length&&!(s.hedge?.qty>0))return this.#lossLimit();
  const held=await this.#positions();let bad=null,dirty=false;
  // Less there than on record counts only when it stays the same for two reads in a row and the coin's own read shows just that: by
  // then its stop, had it been the cause, says so (#stopped), and what it bought back is not taken for a close by hand.
  const less=(x,own,there)=>{
   if(x.seen!==there||!(there<own-1e-9)){x.short=0;x.seenAt=this.now()}
   x.seen=there;x.short=there<own-1e-9?(x.short??0)+1:0;return x.short>=2;
  };
  const size=(c,side)=>held.get(c+'|'+side)?.size??0,shared=(c,own,side,other)=>{if(size(c,side)>own+1e-9||size(c,other)>0)this.shared.add(c)};
  for(const l of [...s.lanes]){
   if(s.sent.some(r=>r.lane===l.id)||!(l.qty>0))continue;
   const left=this.#left(l),there=size(l.contract,'SHORT'),mark=this.marks.get(l.contract)?.mark;
   shared(l.contract,left,'SHORT','LONG');
   this.reads.set(l.id,[...(this.reads.get(l.id)??[]).filter(x=>x[0]>=this.now()-180_000),[this.now(),there]]);
   // Somebody else's short was in the same position when it was last read.
   if(there>left+1e-9)l.mixed=true;else if(!(there<left-1e-9))l.mixed=false;
   // When the price first went past its stop: that is when it goes off, however often the price comes back within ten minutes.
   const past=mark&&l.stopPrice&&mark>=Number(l.stopPrice);
   if(past){if(!(this.now()-(l.pastTo??-Infinity)<LATE))l.pastAt=this.now();l.pastTo=this.now()}
   try{
    if(less(l,left,there)&&(await this.#sides(l.contract)).SHORT===there){
     const stop=await this.#stopped(l);dirty=true;
     // With somebody else's short in it, or the price just past its stop, and the stop said to stand: Gate gets some time to say otherwise
     // before that is taken for a close by hand, or the rest, which is not its own, would be.
     if(stop==='NONE'||stop==='OPEN'&&(!l.mixed&&!(this.now()-(l.pastTo??-Infinity)<SAID)||this.now()-l.seenAt>=SAID)){l.short=0;await this.#fresh(l.contract);this.#byHand(l,p12(left-there))}
     continue;
    }
    // The price is past its stop, which should have closed it by now.
    l.over=past&&there>0?(l.over??0)+1:0;
    if(l.over>=2){
     dirty=true;let stop='OPEN';
     try{stop=await this.#stopped(l)}catch(e){bad??=e}
     if(stop==='HIT'||stop==='OPEN'&&this.now()-l.pastAt<SAID)continue;
     l.over=0;l.closing??='STOP';await this.#finish(l);
    }
   }catch(e){bad??=e}
  }
  const h=s.hedge;
  if(h?.qty>0&&!s.sent.some(r=>r.contract===BTC_CONTRACT)){
   shared(BTC_CONTRACT,h.qty,'LONG','SHORT');
   const there=size(BTC_CONTRACT,'LONG');
   try{
    if(less(h,h.qty,there)&&(await this.#sides(BTC_CONTRACT)).LONG===there){await this.#fresh(BTC_CONTRACT);this.#handCut(p12(h.qty-there),this.marks.get(BTC_CONTRACT)?.mark??h.avg);dirty=true;this.#say(this.btc&&s.armed?'BTC 롱이 직접 줄어든 것을 확인했습니다. 다음 4시간봉에 숏 금액만큼 다시 맞춥니다. 그만하려면 스위치를 꺼 주세요':'BTC 롱이 직접 줄어든 것을 확인했습니다')}
   }catch(e){bad??=e}
  }
  if(this.now()-this.stopsAt>=STOP_CHECK){this.stopsAt=this.now();try{await this.#checkStops()}catch(e){bad??=e}}
  if(dirty)this.#save();
  if(this.handed.length){
   const list=this.handed.splice(0);
   this.#say(`${list.map(x=>coinKo(x.symbol)).join(', ')} 숏 직접 청산 확인 ${usd(list.reduce((a,x)=>a+x.net,0))} · 남은 숏 ${s.lanes.length}개${s.armed?' · 스위치가 켜져 있어 다음 점검에서 빈자리를 다시 채웁니다. 그만하려면 꺼 주세요':''}`);
  }
  this.#lossLimit();
  if(bad)throw bad;
 }
 /** Every short still has its stop on the venue, for exactly what is left of it. */
 async #checkStops(){
  const list=await this.trade.openTriggers();
  if(!Array.isArray(list))throw err('GATE_TRIGGERS_UNREADABLE','조건 주문을 읽지 못했습니다');
  const open=new Map(list.map(t=>[idOf(t),t]));let bad=null;
  for(const l of [...this.state.lanes])try{
   if(!(this.#left(l)>1e-9))continue;
   if(this.state.sent.some(r=>r.lane===l.id)){if(!l.stopId)this.stopsAt=0;continue}
   const reached=l.stopPrice&&(this.marks.get(l.contract)?.mark??0)>=Number(l.stopPrice);
   // Being closed, and that keeps failing: until it goes through it has a stop like any other.
   if(l.closing){if(l.fails>0&&!l.stopId&&!reached){await this.#protect(l,list);this.#event('STOP_LAID_AGAIN',{symbol:l.symbol})}continue}
   if(l.stopId&&l.stopQty===this.#left(l)){
    const t=open.get(l.stopId);
    if(t){if(this.#aged(t)&&!reached)await this.#renew(l);continue}
    // Not on the list: it went off, is there all the same, or has been taken down.
    if(await this.#stopped(l)!=='NONE')continue;
   }else this.#dropStop(l);
   // The price is there already: it is closed from here (#guard), Gate takes no stop below the price.
   if(reached)continue;
   try{await this.#protect(l,list);l.noStop=0;this.#event('STOP_LAID_AGAIN',{symbol:l.symbol})}
   catch(e){
    l.noStop=(l.noStop??0)+1;
    if(l.noStop>=3){this.#say(`⚠️ ${coinKo(l.symbol)} 손절 주문이 거래소에 없고 다시 걸리지 않아 정리합니다 (${labelOf(e)})`);await this.#finish(l,'NO_STOP')}
    else throw e;
   }
  }catch(e){bad??=e}
  // One that cannot be read or laid never keeps the others from getting theirs.
  if(bad)throw bad;
 }
 /** Open result of everything it holds, fees and funding so far in it. */
 #openNet(markOf=c=>this.marks.get(c)?.mark){
  const s=this.state;let v=0;
  for(const l of s.lanes)if(l.qty>0){const e=l.cost/l.qty,m=markOf(l.contract)??e,left=this.#left(l);v+=(e-m)*left*l.mult-l.feeIn-l.feeOut+(l.funding||0)+(l.out>0?(e-l.proceeds/l.out)*l.out*l.mult:0)}
  const h=s.hedge;if(h?.qty>0)v+=((markOf(h.contract)??h.avg)-h.avg)*h.qty*h.mult-h.fees+h.funding;
  return v;
 }
 /** What it made since it was turned on (closed trades, open result, fees, funding), as on its page, at the prices of a message: priceOf(symbol),
  * its own last one where that has none. null when it was never on. Reads only. */
 sinceArm(priceOf=()=>null){
  const s=this.state;
  return s.armedAt?r4(s.realizedSinceArm+this.#openNet(c=>pos(priceOf(c.replace('_','')))??this.marks.get(c)?.mark)-(s.openAtArm||0)):null;
 }
 /** What it did to the account on a KST day so far (realized, fees, funding). */
 dayUSD(at=this.now()){return this.state.days[kstDay(at)]??null}
 #limit(){return (this.state.baseUSD??0)*this.state.scale*WEAK_STOP_PCT/100}
 #lossLimit(){
  const s=this.state,limit=this.#limit(),net=s.realizedSinceArm+this.#openNet()-(s.openAtArm||0),was=s.armed;
  // Also once it is off, for as long as it holds something.
  if(!(was||s.lanes.length||s.hedge?.qty>0)||s.flatten||!(limit>0)||net>-limit){this.lossReads=0;return}
  // Two reads in a row: one odd mark price does not close everything.
  if(++this.lossReads<2)return;
  s.armed=false;this.halting=true;s.flatten=true;s.stop={at:this.now(),reason:'LOSS_LIMIT',netUSD:r4(net),limitUSD:r4(limit)};
  this.#event('STOPPED',{reason:'LOSS_LIMIT'});this.#save();
  this.#say(`⛔ 손실 한도 도달 · 켠 뒤 ${usd(net)} (한도 −$${limit.toFixed(2)}) · 모두 정리${was?'하고 끕':'합'}니다`);
 }
 /** Funding, from the account's own book. Where somebody else held the same coin meanwhile (either side) the book does not tell whose
  * a row is: there its own share is worked out from the applied rate. */
 async #funding(){
  const s=this.state,now=this.now()-60_000,since=s.fundAt??Math.min(now,...s.lanes.map(l=>l.openedAt),s.hedge?.openedAt??now);
  if(!(now>since))return;
  const rows=(await this.income(since+1,now)).filter(r=>r.incomeType==='FUNDING_FEE'),shared=[...this.shared],own=new Map();
  for(const c of shared){
   const symbol=c.replace('_',''),l=c===BTC_CONTRACT?s.hedge:s.lanes.find(l=>l.contract===c),mark=this.marks.get(c)?.mark;
   if(l&&mark)own.set(l,(await this.funding(symbol)).filter(f=>f.t>since&&f.t<=now&&f.t>l.openedAt).map(f=>({time:f.t,income:(l===s.hedge?-l.qty:this.#left(l))*l.mult*mark*f.rate})));
  }
  const add=(l,v,at)=>{l.funding=(l.funding||0)+v;this.#cash(v,at)};
  for(const [l,list] of own)for(const f of list)if(Number.isFinite(f.income))add(l,f.income,f.time);
  for(const r of rows){
   const symbol=String(r.symbol).replace(/[-_]/g,''),v=Number(r.income);
   if(!Number.isFinite(v)||shared.includes(gateOf(symbol)))continue;
   const l=symbol===WEAK_BTC?s.hedge:s.lanes.find(l=>l.symbol===symbol);
   if(l&&r.time>l.openedAt){add(l,v,r.time);continue}
   const x=s.closed.findLast(x=>x.symbol===symbol&&r.time>x.openedAt&&r.time<=x.closedAt+1000);
   if(x){this.#cash(v,r.time);x.fundingUSD=r4(x.fundingUSD+v);x.net=x.netUSD=r4(x.net+v);if(s.armedAt&&x.closedAt>=s.armedAt)s.realizedSinceArm=r4(s.realizedSinceArm+v)}
  }
  for(const c of shared)this.shared.delete(c);
  s.fundAt=now;this.#save();
 }

 // ---- what the rest of the server asks ------------------------------------------------
 /** Coins the scalp and the other runner leave alone: what is short or about to be, one where a stop of its own may still stand, and
  * BTC while it is on with a BTC side, or still held. */
 heldSymbols(){
  const s=this.state,out=new Set([...s.lanes.map(l=>l.symbol),...this.reserved,...[...s.orphans,...s.laying].map(o=>o.contract.replace('_',''))]);
  if(this.btc&&s.armed||s.hedge?.qty>0||s.sent.some(r=>r.contract===BTC_CONTRACT))out.add(WEAK_BTC);
  return out;
 }
 holds(symbol){return this.heldSymbols().has(symbol)}
 /** A side it holds, or will: an order by hand there would become one position with its own. */
 uses(symbol,direction){return direction==='LONG'?symbol===WEAK_BTC&&this.holds(symbol):symbol!==WEAK_BTC&&this.holds(symbol)}
 /** The stops it has on the venue, those being taken down included. */
 stopIds(){return new Set([...this.state.lanes.map(l=>l.stopId),...this.state.orphans.map(o=>o.id)].filter(Boolean))}
 /** Whose position a row is: true when it is (or is just becoming) this runner's own. */
 owns(symbol,direction,size=null){
  // Also while an order of its own is on its way, or has not been answered yet.
  if(this.sending.has(symbol+'|'+direction)||this.state.sent.some(r=>r.contract===gateOf(symbol)&&(direction==='SHORT')===['ENTRY','EXIT'].includes(r.kind)))return true;
  const h=this.state.hedge,l=direction==='SHORT'?this.state.lanes.find(l=>l.symbol===symbol):null;
  const own=l?this.#left(l)*l.mult:symbol===WEAK_BTC&&direction==='LONG'&&h?h.qty*h.mult:0;
  return own>0&&(size===null||size<=own*(1+1e-6));
 }
 /** Its trades, for the manual ledger: the same coin's income rows cannot be told apart. The BTC side is there for weeks, so only
  * the moments it traded count: a BTC trade by hand in between is still settled to the cent. */
 records(){
  const s=this.state,of=(id,symbol,openedAt,closedAt)=>({id,origin:'weak',symbol,openedAt,...(closedAt?{closedAt}:{})});
  return [...s.closed.filter(x=>x.symbol!==WEAK_BTC).slice(-300).map(x=>of(x.id,x.symbol,x.openedAt,x.closedAt)),...s.lanes.map(l=>of(l.id,l.symbol,l.openedAt)),...s.btcFills.map(t=>of('BTC|'+t,WEAK_BTC,t,t))];
 }
 status({recent=100}={}){
  const s=this.state,now=this.now(),bar=weakBarOf(now),mark=c=>this.marks.get(c)?.mark??null;
  const positions=s.lanes.filter(l=>l.qty>0).map(l=>{
   const entry=l.cost/l.qty,m=mark(l.contract),left=this.#left(l);
   return {origin:'weak',symbol:l.symbol,direction:'SHORT',openedAt:l.openedAt,avg:entry,mark:m,size:left*l.mult,notionalUSD:r4(left*l.mult*entry),stopPrice:pos(l.stopPrice),stopOnVenue:Boolean(l.stopId),rank:l.rank??null,fundingUSD:r4(l.funding||0),
    unrealized:m?r4((entry-m)*left*l.mult):null,closing:l.closing??null};
  }).sort((a,b)=>(a.rank??99)-(b.rank??99));
  const h=s.hedge,hm=h?mark(h.contract):null;
  const hedge=h?.qty>0?{origin:'weak',hedge:true,symbol:WEAK_BTC,direction:'LONG',openedAt:h.openedAt,avg:h.avg,mark:hm,size:h.qty*h.mult,notionalUSD:r4(h.qty*h.mult*h.avg),fundingUSD:r4(h.funding),unrealized:hm?r4((hm-h.avg)*h.qty*h.mult):null}:null;
  const sum=(a,f)=>r4(a.reduce((t,x)=>t+(f(x)||0),0)),t=s.closed.reduce(addTo,{...s.past});
  const open=s.lanes.length||h?r4(this.#openNet()):0;
  // The next daily look; while it rests, when that ends; right after it is turned on, the next 4H bar.
  const day=weakDueBar(bar),next=s.restUntil>now?s.restUntil:s.check===null&&s.armed||s.resting?(s.lastBar===bar?bar+WEAK_BAR:bar):day+86_400_000;
  return {ok:true,armed:s.armed,scale:s.scale,scales:WEAK_SCALES,rules:WEAK_RULES,btc:this.btc,stopLimitPct:WEAK_STOP_PCT,armedAt:s.armedAt,baseUSD:s.baseUSD,equityUSD:this.funds?.equity??null,availableUSD:this.funds?.available??null,
   stop:s.stop,flattening:s.flatten,limitUSD:r4(this.#limit()),sinceArmUSD:s.armedAt?r4(s.realizedSinceArm+open-(s.openAtArm||0)):null,realizedSinceArm:s.realizedSinceArm,
   resting:Boolean(s.restUntil>now),restUntil:s.restUntil,restPct:s.restPct??null,nextAt:next,look:s.look,positions,hedge,shortUSD:sum(positions,p=>p.notionalUSD),openNetUSD:open,unrealizedUSD:r4(sum(positions,p=>p.unrealized)+(hedge?.unrealized??0)),
   stats:{trades:t.trades,wins:t.wins,winPct:t.trades?100*t.wins/t.trades:null,shortNet:r4(t.shortNet),btcNet:r4(t.btcNet),net:r4(t.shortNet+t.btcNet),fees:r4(t.fees),funding:r4(t.funding),profitFactor:t.loss>0?t.gain/t.loss:null},
   stopLifeSec:this.stopLife,days:s.days,closed:s.closed.slice(-recent).reverse(),events:s.events.slice(-30).reverse(),unconfirmed:s.sent.length,error:this.lastError??(this.fails.bar===bar&&s.lastBar!==bar?this.fails.error?.code??null:null)??(this.saveError?'SAVE_FAILED':null),accountError:this.accountError};
 }
}
