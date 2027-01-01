// 급락 그물 · 실계좌 (Sung 2026-12-22 "그럼 이건 실계좌에 추가해보고 표시를 단타 급변이 아닌 다른 걸로 표시해줘").
// Lays the resting limit orders of a round (gate_net_paper.mjs) on the Gate.io real account and closes whatever filled at the
// next 4H open. Default OFF: only the button on the page (GATE_NET_ARM) turns it on; no code, deploy or restart does.
//
// Kept apart from everything else on the account:
//  - its own file, its own order text (t-cnet_…) and its own size: it cancels and closes only what it laid itself;
//  - a coin with any other position, resting order or trigger is left out, and when one shows up later the orders of that
//    coin are pulled at once ("수동이 먼저");
//  - entries are post-only, so a wrong or late price can never buy or sell at market;
//  - exits are reduce-only and sized to its own fills.
// The account must be in hedge mode with cross margin. There is no stop: a fill is held to the next 4H open, also while the
// server is down (its resting orders stay on the venue too, without an end time) — a restart settles whatever is overdue first.
import fs from 'node:fs';
import path from 'node:path';
import {atomicWriteStore,readStore} from './persistence.mjs';
import {roundDecimalToStep} from './decimal_grid.mjs';
import {gatePositionModeOf} from './gateio_scalp_adapter.mjs';
import {displaySymbol} from './public/symbol_display.js';
import {NET_BAR,NET_RULES,netBarOf,netContracts,netPicks,netSizeOf} from './gate_net.mjs';
import {netStats} from './gate_net_paper.mjs';

export const NET_LIVE_FILE='gate-net-live.json';
export const NET_TEXT='t-cnet_';
export const NET_ARM_CONFIRM='GATE_NET_ARM',NET_FLATTEN_CONFIRM='GATE_NET_FLATTEN';
/** Order size against the study's 1/300 of the account: 1 = 0.33 %, 3 = 1 %. Up to 3 since Sung 2026-12-22 20:07 "증거금을 적은
 * 종목만큼 크게 넣고 하라는 말이야"; above 3 needs Sung's word. The size is only ever picked on the page. */
export const NET_SCALES=Object.freeze([.25,.5,1,2,3]);
/** The worst unrealized loss of one 4H bar in the study (2021-04 to 2026-11, 2025-10-11) at size 1, in % of the account: with five
 * orders more than the limit filled, and (NET_WORST_ALL_PCT) with thirty more because the cancelling came late. */
export const NET_WORST_BAR_PCT=3.8,NET_WORST_ALL_PCT=8.8;
/** The way of picking the runner was turned on with is said again when it changes. */
export const NET_RULE='WIDE_1';
/** Realized loss since it was turned on, in % of the account x size, that turns it off; never more than NET_STOP_MAX_PCT of it. */
export const NET_STOP_PCT=8,NET_STOP_MAX_PCT=10;
const stopPct=scale=>Math.min(NET_STOP_PCT*scale,NET_STOP_MAX_PCT);
const PLACE_WINDOW=20*60_000,PARALLEL=4,LEVERAGE=10,MIN_LEVERAGE=5,MAX_CLOSED=2000,DEVIATE_MEMORY=7*86_400_000,BACK_LAST=5*60_000,PORTION=30;
const num=v=>v===null||v===undefined||String(v).trim()===''||!Number.isFinite(Number(v))?null:Number(v);
const pos=v=>{const x=num(v);return x!==null&&x>0?x:null};
const r4=v=>Math.round(Number(v||0)*1e4)/1e4;
const gateOf=s=>String(s).replace(/USDT$/,'_USDT');
const laneKey=(symbol,side)=>symbol+'|'+(side>0?'LONG':'SHORT');
const err=(code,message,httpStatus=409)=>Object.assign(Error(message),{code,httpStatus});
/** Gate.io's error label (an upper-case word), else the code: a fixed set, so the counters by label stay short. */
const labelOf=e=>/\b[A-Z]{3,}(?:_[A-Z]+)+\b/.exec(String(e?.message||''))?.[0]??String(e?.code||'ERROR').replace(/[^A-Z0-9_]/gi,'').slice(0,40);
/** The venue answered and refused: the order does not exist. Anything else (timeout, 5xx) is unknown. */
const refused=e=>/^HTTP_4\d\d$/.test(String(e?.code||''))&&e.code!=='HTTP_408';
const throttled=e=>e?.code==='HTTP_429'||/TOO_MANY_REQUEST/i.test(String(e?.message||''));
const missing=e=>e?.code==='HTTP_404'||/ORDER_NOT_FOUND/i.test(String(e?.message||''));
/** Too many resting orders on the account. */
const full=e=>refused(e)&&!throttled(e)&&/TOO_MANY_ORDER|ORDERS?_?(?:COUNT_?)?(?:LIMIT|EXCEED)/i.test(String(e?.message||''));
const tooFar=e=>/DEVIAT|PRICE_TOO|TOO_FAR/i.test(String(e?.message||''));
/** A refusal of the order itself, whatever its wording: not a missing right and not a full queue. */
const turnedDown=e=>refused(e)&&!throttled(e)&&!['HTTP_401','HTTP_403'].includes(e.code);
const usd=v=>(v>=0?'+':'−')+'$'+Math.abs(v).toFixed(2);

async function each(list,fn,parallel=PARALLEL){
 // Every item is tried, and nothing is still running when it returns: the first failure is thrown at the end.
 let i=0,bad=null;
 await Promise.all(Array.from({length:Math.min(parallel,list.length)},async()=>{while(i<list.length){const x=list[i++];try{await fn(x)}catch(e){bad??=e}}}));
 if(bad)throw bad;
}

export class GateNetLive{
 /**
  * trade: GateTradeClient. contracts(): Map symbol -> normalized contract with .raw. tickers(): Gate public tickers.
  * funding(symbol): applied funding history. held(): symbols the scalp holds or has reserved. available(): false while an
  * update installs (no new order; exits go on). drainOnly: the strategy is switched off in the settings, only what is left
  * over is cancelled and closed (GATE_NET=off after it had been on).
  */
 constructor({directory,trade,contracts,tickers,funding=async()=>[],held=()=>new Set(),available=()=>true,drainOnly=false,scales=NET_SCALES,pick=netPicks,defaultLongOnly=NET_RULES.live.longOnlyDefault,notify=null,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),log=()=>{},fileName=NET_LIVE_FILE}){
  if(!trade||typeof contracts!=='function'||typeof tickers!=='function')throw Error('NET_LIVE_DEPENDENCIES');
  Object.assign(this,{trade,contracts,tickers,funding,held,available,drainOnly,scales,pick,defaultLongOnly:Boolean(defaultLongOnly),notify,now,sleep,log});
  this.file=directory?path.join(directory,fileName):null;
  const saved=this.file&&fs.existsSync(this.file)?readStore(this.file):null;
  if(saved&&saved.v!==1)throw Error('NET_LIVE_VERSION');
  this.state=saved??{v:1,armed:false,scale:scales[0],longOnly:this.defaultLongOnly,armedAt:null,baseUSD:null,placedBar:null,round:null,orders:[],lanes:[],closed:[],realizedSinceArm:0,stop:null,
   rejects:{},deviate:{},cross:{},skipped:[],events:[],seq:0};
  // A legacy file armed before the long-only option existed stays L+S until disarmed; an idle one uses the recommended default.
  if(typeof this.state.longOnly!=='boolean')this.state.longOnly=this.state.armed?false:this.defaultLongOnly;
  // Turned on at a size that no longer exists: the largest that does, from the next bar on. The loss limit stays the one it
  // was turned on with (armedScale), and #changed tells it.
  if(!scales.includes(this.state.scale)){this.state.armedScale??=this.state.scale;this.state.scale=Math.max(...scales)}
  // Saved before they were sent: whether the venue has them is not known after a restart.
  for(const o of this.state.orders)if(o.st==='PLANNED')o.st='UNKNOWN';
  this.queue=Promise.resolve();this.busy=false;this.pending=this.again=null;this.foreign=new Set();this.marks=new Map();
  this.readAt=0;this.shortAt=0;this.ordersAt=0;this.tickersAt=0;this.near=false;this.saidAt=0;this.owed=false;this.fundingAt=0;this.halting=false;
  // Until then the open orders are checked for one of ours that nothing here knows (see #sweep).
  this.sweepUntil=this.state.armedAt?now()+120_000:0;this.lastError=null;this.funds=null;this.askedAt=-Infinity;this.accountError=null;
  this.stops=0;this.overdueSaidAt=0;this.saveSaidAt=0;this.saveError=null;
 }
 /** Whether the file of a runner still has something on the venue: true, false, or null when it cannot be read. */
 static leftover(directory,fileName=NET_LIVE_FILE){
  const file=path.join(directory,fileName);
  if(!fs.existsSync(file))return false;
  try{const s=readStore(file);return Boolean(s?.armed||s?.lanes?.length||s?.orders?.some(o=>['PLANNED','WAIT','OPEN','UNKNOWN'].includes(o.st)))}catch{return null}
 }
 #write(){
  if(!this.file)return;
  const s=this.state;s.closed=s.closed.slice(-MAX_CLOSED);s.events=s.events.slice(-200);
  fs.mkdirSync(path.dirname(this.file),{recursive:true});atomicWriteStore(this.file,s);
 }
 /** A full disk must never keep an order from being cancelled or a position from being closed: told, and carried on.
  * Only new orders need the record first (#place writes with #write). */
 #save(){
  try{this.#write();this.saveError=null}
  catch(e){
   this.saveError=String(e?.code||e?.message||'SAVE_FAILED').slice(0,60);this.log('[GATE_NET] save',this.saveError);
   if(this.now()-this.saveSaidAt>=1_800_000){this.saveSaidAt=this.now();this.#say(`⚠️ 기록 파일을 저장하지 못하고 있습니다 (${this.saveError}). 정리는 계속하고 새 주문은 넣지 않습니다. 서버 저장 공간을 확인해 주세요`)}
  }
 }
 /** The list or the size is not what it was turned on with (an update): said once, before the first order under it. */
 #changed(){
  const s=this.state,R=NET_RULES.live,scale=s.toldScale??s.armedScale??s.scale,rule=s.rule!==NET_RULE;
  if(!s.armed||scale===s.scale&&!rule)return;
  s.rule=NET_RULE;s.toldScale=s.scale;this.#event('CHANGED',{rule:s.rule,scale:s.scale,longOnly:s.longOnly===true});this.#save();
  const sideDesc=s.longOnly?`롱 전용(하루 ${100*R.maxUp}% 넘게 오른 코인 제외 · 숏 없음)`:`롱은 하루 ${100*R.maxUp}% 넘게 오른 코인 제외, 숏은 상위 ${R.shortN}개만 1/3 크기`;
  const what=[rule&&`후보를 ${R.longN}개로 넓히고 평소 4시간 변동폭 ${100*R.minAtr}% 이상만 고릅니다 (${sideDesc}) · 한 봉에 주문 ${R.fills}개 금액만큼 체결되면 나머지는 취소`,scale!==s.scale&&`주문 크기 ${scale}배 → ${s.scale}배`].filter(Boolean).join(' · ');
  this.#say(`${what} · 새 주문은 다음 4시간봉부터입니다. 과거 최악의 4시간이면 정리 전 평가손실이 계좌의 약 ${Math.round(NET_WORST_BAR_PCT*s.scale)}%, 취소가 늦으면 약 ${Math.round(NET_WORST_ALL_PCT*s.scale)}%까지입니다`);
 }
 #event(type,detail={}){this.state.events.push({at:this.now(),type,...detail});this.log('[GATE_NET]',type,detail.symbol??detail.reason??'')}
 #say(text){if(this.notify)try{void Promise.resolve(this.notify('🕸 [급락 그물 · 실계좌] '+text)).catch(()=>{})}catch{}}
 /** Every account action runs alone, in order. */
 #alone(fn){
  const run=this.queue.then(async()=>{this.busy=true;try{return await fn()}finally{this.busy=false}});
  this.queue=run.catch(()=>{});return run;
 }

 // ---- switch ---------------------------------------------------------------------
 async arm({scale,longOnly,confirm}={}){
  if(confirm!==NET_ARM_CONFIRM)throw err('CONFIRM_REQUIRED','확인 문구가 필요합니다',400);
  const size=Number(scale);
  if(!this.scales.includes(size))throw err('NET_SCALE_INVALID','주문 크기는 1/4·1/2·1·2·3배 중에서 고릅니다',400);
  if(longOnly!==undefined&&typeof longOnly!=='boolean')throw err('NET_LONG_ONLY_INVALID','방향 선택 값이 올바르지 않습니다',400);
  const onlyLong=longOnly===undefined?this.defaultLongOnly:longOnly;
  if(this.drainOnly)throw err('GATE_NET_OFF','서버 설정에서 꺼져 있습니다 (GATE_NET=off)');
  if(!this.available())throw err('UPDATE_IN_PROGRESS','업데이트 중입니다. 잠시 뒤 다시 켜 주세요');
  const stops=this.stops;
  return this.#alone(async()=>{
   const s=this.state;
   if(s.armed)throw err('ALREADY_ON','이미 켜져 있습니다. 크기를 바꾸려면 끈 뒤 다시 켜 주세요');
   const a=await this.#account();
   if(!(a.equity>0))throw err('NO_BALANCE','선물 계좌 잔고를 확인하지 못했습니다');
   // 중지 or 전체 정지 pressed while this was waiting wins.
   if(this.stops!==stops)throw err('ARM_CANCELLED','켜는 도중 정지를 눌러 켜지 않았습니다');
   Object.assign(s,{armed:true,flatten:false,armedAt:this.now(),scale:size,armedScale:size,toldScale:size,longOnly:onlyLong,rule:NET_RULE,baseUSD:a.equity,realizedSinceArm:0,stop:null,
    // Orders start with the next 4H bar, never in the middle of one.
    placedBar:netBarOf(this.now())});
   this.pending=this.again=null;this.halting=false;
   for(const o of s.orders)if(o.reason==='SCALP_HOLDS')o.reason='STOPPED';
   this.#event('ARMED',{scale:size,longOnly:onlyLong,baseUSD:r4(a.equity)});
   try{this.#write()}catch(e){s.armed=false;throw err('NET_SAVE_FAILED','기록 파일을 저장하지 못해 켜지 않았습니다')}
   this.#say(`켜짐 · ${onlyLong?'롱 전용':'롱+숏'} · 주문 크기 ${size}배 (주문 1개 약 $${(a.equity*size/NET_RULES.slots).toFixed(2)}) · 다음 4시간봉부터 주문을 겁니다`);
   return this.status();
  });
 }
 /** Off: no new order and every resting order is cancelled. What already filled still closes at the next 4H open. */
 disarm(reason='MANUAL'){
  this.halting=true;this.pending=this.again=null;this.stops++;
  const was=this.state.armed;
  if(was){this.state.armed=false;this.#event('DISARMED',{reason});this.#save()}
  return this.#alone(async()=>{
   this.state.armed=false;this.halting=true;
   this.sweepUntil=this.now()+600_000;
   // The coins it holds come first: when everything is to be closed now, that does not wait for the other coins' orders.
   const holds=new Set(this.state.lanes.map(l=>l.contract)),live=this.state.orders.filter(o=>this.#live(o));let bad=null;
   for(const list of [live.filter(o=>holds.has(o.contract)),live.filter(o=>!holds.has(o.contract))]){
    try{await this.#cancel(list)}catch(e){bad??=e}
    this.#save();
    if(this.state.flatten)try{await this.#closeDue()}catch(e){bad??=e}
   }
   if(bad)throw bad;
   if(was)this.#say(`꺼짐 · 걸어 둔 주문을 취소했습니다${this.state.lanes.length?` · 체결된 ${this.state.lanes.length}개는 다음 4시간봉에 정리합니다`:''}`);
   return this.status();
  });
 }
 /** Off, and everything it holds is closed now. */
 async flatten({confirm}={}){
  if(confirm!==NET_FLATTEN_CONFIRM)throw err('CONFIRM_REQUIRED','확인 문구가 필요합니다',400);
  // Kept in the file: whatever turns up later from a cancel that is still failing is closed at once too.
  this.state.flatten=true;for(const l of this.state.lanes)Object.assign(l,{closeNow:'FLATTEN',retryAt:0});
  for(const o of this.state.orders)o.retryAt=0;
  let failed=null;
  try{await this.disarm('FLATTEN')}catch(e){failed=e}
  return this.#alone(async()=>{
   try{await this.#closeDue()}catch(e){failed??=e}
   if(failed||this.state.lanes.length)throw err('NET_FLATTEN_PARTIAL',`아직 정리하지 못한 것이 있습니다${failed?` (${labelOf(failed)})`:''}. 몇 초마다 자동으로 다시 시도합니다`,502);
   return this.status();
  });
 }

 // ---- reads ----------------------------------------------------------------------
 async #account(){
  const a=await this.trade.account(),equity=num(a?.total),available=num(a?.available);
  if(equity===null||available===null)throw err('GATE_BALANCE_UNREADABLE','선물 계좌 잔고를 읽지 못했습니다');
  if(gatePositionModeOf(a)!=='dual')throw err('NET_HEDGE_REQUIRED','Gate 선물이 헤지(양방향) 모드일 때만 켤 수 있습니다');
  this.funds={equity,available,at:this.now()};
  return this.funds;
 }
 /** contract|LONG / contract|SHORT -> {size, row}. Throws when any row cannot be read: a hole is never "no position". */
 async #positions(){
  const rows=await this.trade.positions();
  if(!Array.isArray(rows))throw err('GATE_POSITIONS_UNREADABLE','포지션을 읽지 못했습니다');
  const out=new Map(),contracts=new Map();
  for(const r of rows){
   const size=num(r?.size);
   if(typeof r?.contract!=='string'||size===null)throw err('GATE_POSITIONS_UNREADABLE','포지션을 읽지 못했습니다');
   contracts.set(r.contract,r);
   if(size)out.set(r.contract+'|'+(/^dual_(long|short)$/.test(r.mode)?r.mode.slice(5).toUpperCase():size>0?'LONG':'SHORT'),{size:Math.abs(size),row:r});
   const mark=pos(r.mark_price);if(size&&mark)this.marks.set(r.contract,{mark,at:this.now()});
  }
  return {held:out,contracts};
 }
 /** The size of one side of one coin, asked for that coin alone: the whole list may lag behind a fill or miss a row. */
 async #laneSize(l){
  let rows;
  try{rows=[].concat(await this.trade.dualPositions(l.contract))}
  catch(e){if(/POSITION_NOT_FOUND/i.test(String(e?.message||''))||e?.code==='HTTP_404')return 0;throw e}
  const word=l.side>0?'dual_long':'dual_short',row=rows.find(r=>r?.mode===word)??rows.find(r=>!/^dual_/.test(r?.mode)&&num(r?.size)*l.side>0);
  if(row&&num(row.size)===null)throw err('GATE_POSITIONS_UNREADABLE','포지션을 읽지 못했습니다');
  return Math.abs(num(row?.size)??0);
 }
 async #openOrders(){
  const rows=await this.trade.openOrders();
  if(!Array.isArray(rows)||rows.some(o=>!o?.contract||String(o.id??'')===''))throw err('GATE_OPEN_ORDERS_UNREADABLE','미체결 주문을 읽지 못했습니다');
  return rows;
 }

 // ---- the clock ------------------------------------------------------------------
 /** A new round from the paper side (the same bar may come twice when a coin's first candle was late). */
 onRound(all){
  // The paper ledger's list is much longer: only what netPicks takes of it, the liveliest coins first, only the sides it takes.
  const longOnly=this.state.longOnly===true,coins=all?.coins??[],picks=this.pick(coins,{longOnly}),of=new Map(coins.map(c=>[c.symbol,c]));
  const round=all&&{...all,looked:coins.length,coins:[...picks].map(([symbol,sides])=>({...of.get(symbol),levels:(of.get(symbol).levels??[]).filter(x=>sides.includes(x.side)&&(!longOnly||x.side>0))}))};
  if(round?.t!==this.state.round?.t||round?.coins?.some(c=>c.levels?.length&&!this.state.round?.symbols?.includes(c.symbol)))this.pending=round}
 /** Called every few seconds and right after each 4H open. */
 tick(){
  if(this.busy)return Promise.resolve(false);
  return this.#alone(async()=>{
   const bar=netBarOf(this.now()),s=this.state;
   let bad=null;
   // Each step on its own: a failed one never keeps the next from protecting the account.
   const step=async fn=>{try{await fn()}catch(e){bad??=e}};
   if(s.orders.some(o=>o.bar<bar)||s.lanes.some(l=>l.bar<bar||l.closeNow))await step(()=>this.#settle(bar));
   const left=s.armed?[]:s.orders.filter(o=>o.bar>=bar&&this.#live(o)&&this.#due(o));
   if(left.length)await step(async()=>{try{await this.#cancel(left)}finally{this.#save()}});
   this.#changed();
   // A coin the scalp was looking at when the bar was laid: laid as soon as it is left (within PLACE_WINDOW).
   if(this.again&&!this.pending){
    const held=this.held();
    if(this.again.t!==bar||this.now()-bar>PLACE_WINDOW)this.again=null;
    else if(this.again.coins.some(c=>c.levels?.length&&!s.round?.symbols?.includes(c.symbol)&&!held.has(c.symbol)))this.pending=this.again;
   }
   if(this.pending&&!this.halting)await step(()=>this.#place(bar));
   await step(()=>this.#layAgain(bar));
   await step(()=>this.#watch(bar));
   if(this.now()<this.sweepUntil&&this.now()-this.ordersAt>=30_000)await step(async()=>{this.ordersAt=this.now();await this.#sweep(await this.#openOrders())});
   await step(()=>this.#lateFunding());
   if(this.now()-this.askedAt>=300_000){
    // The page shows the account figure (and whether the account can be used at all) before it is ever turned on.
    this.askedAt=this.now();
    try{await this.#account();this.accountError=null}catch(e){this.accountError=e?.httpStatus?e.message:null}
   }
   this.#overdue(bar,bad);
   if(!bad){this.lastError=null;return true}
   const code=String(bad?.code||bad?.message||'NET_FAILED').slice(0,60);
   if(code!==this.lastError)this.log('[GATE_NET]',code,labelOf(bad));
   this.lastError=code;return false;
  });
 }
 /** Something of the last bar still on the venue three minutes after it ended: told, and again every 30 minutes. */
 #overdue(bar,bad){
  const s=this.state,orders=s.orders.filter(o=>o.bar<bar&&this.#live(o)),lanes=s.lanes.filter(l=>l.bar<bar||l.closeNow);
  if(!orders.length&&!lanes.length){this.overdueSaidAt=0;return}
  if(this.now()-bar<180_000||this.now()-this.overdueSaidAt<1_800_000)return;
  this.overdueSaidAt=this.now();
  const names=[...new Set([...lanes,...orders].map(x=>displaySymbol(x.symbol)))];
  this.#say(`⚠️ 지난 4시간봉 정리가 끝나지 않았습니다 · 보유 ${lanes.length}개 · 남은 주문 ${orders.length}개 (${names.slice(0,8).join(', ')}${names.length>8?' …':''})${bad?` · ${labelOf(bad)}`:''}. 계속 다시 시도합니다. Gate에서 직접 확인해 주세요`);
 }
 /** Waits longer after every failure on the same order or position: 3 s, 6 s … a minute, and ten minutes after 20 of them. */
 #due(x){return !(this.now()<(x.retryAt??0))}
 #later(x){x.fails=(x.fails??0)+1;x.retryAt=this.now()+(x.fails>20?600_000:Math.min(60_000,3000*2**Math.min(5,x.fails-1)))}
 #live(o){return ['PLANNED','WAIT','OPEN','UNKNOWN'].includes(o.st)}
 #lane(o){
  const s=this.state;
  let l=s.lanes.find(x=>x.contract===o.contract&&x.side===o.side&&x.bar===o.bar);
  if(!l){l={symbol:o.symbol,contract:o.contract,side:o.side,bar:o.bar,mult:o.mult,scale:o.scale??s.scale,openedAt:this.now(),qty:0,cost:0,feeIn:0,out:0,proceeds:0,feeOut:0,keys:[],...(s.flatten?{closeNow:'FLATTEN'}:{})};s.lanes.push(l)}
  return l;
 }
 /** Takes an order's state from the venue. Only the growth since the last look is added to the position. */
 #absorb(o,row){
  const size=Math.abs(num(row?.size)??NaN),left=Math.abs(num(row?.left)??NaN);
  if(!Number.isFinite(size)||!Number.isFinite(left))throw err('GATE_ORDER_UNREADABLE','주문 상태를 읽지 못했습니다');
  const filled=+(size-left).toPrecision(12),more=filled-(o.filled||0),price=pos(row.fill_price)??o.price;
  if(more>1e-12){
   const l=this.#lane(o),before=(o.filled||0)*(o.avg||0),add=filled*price-before;
   l.qty=+(l.qty+more).toPrecision(12);l.cost+=add;
   l.feeIn+=add*o.mult*(num(row.mkfr)??.0002);
   if(!l.keys.includes(o.key))l.keys.push(o.key);
   o.filled=filled;o.avg=price;o.filledAt??=this.now();
   this.#event('FILLED',{symbol:o.symbol,side:o.side,key:o.key,price,contracts:more});
   this.fresh=true;
  }
  if(row.id!=null)o.id=String(row.id_string??row.id);
  o.st=row.status==='open'?'OPEN':'DONE';
  if(o.st==='DONE'&&!(o.filled>0)&&row.finish_as==='poc')this.#reject(o,'POST_ONLY');
 }
 #reject(o,label){o.st='REJECTED';o.reason=label;this.state.rejects[label]=(this.state.rejects[label]??0)+1}

 // ---- laying the orders -----------------------------------------------------------
 async #place(bar){
  const s=this.state,round=this.pending;
  if(!s.armed||s.stop||round.t!==bar||bar<=s.placedBar&&s.round?.t!==bar||this.now()-bar>PLACE_WINDOW){this.pending=null;return}
  // A bar that was passed over (too little margin, nothing could be saved) stays without orders: no coin is laid late in it.
  // So does one whose limit of fills was reached (#cap).
  if(s.round?.t===bar&&(s.round.blocked||s.round.capped)){this.pending=this.again=null;return}
  if(!this.available())return;
  if(this.#lossStop())return;
  const contracts=await this.contracts();
  const [account,{held,contracts:rows},open,triggers]=await Promise.all([this.#account(),this.#positions(),this.#openOrders(),this.trade.openTriggers()]);
  if(!Array.isArray(triggers))throw err('GATE_OPEN_ORDERS_UNREADABLE','예약 주문을 읽지 못했습니다');
  await this.#sweep(open);
  // Only now: a failed attempt must not push back the checks of #watch.
  this.readAt=this.ordersAt=this.now();
  const others=new Set([...held.keys()].map(k=>k.split('|')[0]));
  for(const o of open)if(!String(o.text||'').startsWith(NET_TEXT))others.add(o.contract);
  for(const t of triggers)if(t?.initial?.contract)others.add(t.initial.contract);
  // A coin whose last bar is not settled yet waits for the next one; the others go on.
  const unsettled=new Set([...s.lanes.filter(l=>l.bar<bar),...s.orders.filter(o=>o.bar<bar&&this.#live(o))].map(x=>x.contract));
  const scalp=this.held();
  const first=s.round?.t!==bar;
  if(first){s.round={t:bar,symbols:[],seats:0,looked:round.looked??round.coins.length,startedAt:this.now()};s.skipped=[];s.orders=s.orders.filter(o=>o.bar<bar&&this.#live(o));this.foreign.clear()}
  const slot=account.equity*s.scale/NET_RULES.slots,plans=[];
  const skip=(symbol,reason)=>{s.skipped.push({symbol,reason})};
  this.again=null;
  for(const c of round.coins){
   if(!c.levels?.length||s.round.symbols.includes(c.symbol))continue;
   s.skipped=s.skipped.filter(k=>k.symbol!==c.symbol);
   if(scalp.has(c.symbol)){skip(c.symbol,'SCALP_HOLDS');this.again=round;continue}
   s.round.symbols.push(c.symbol);
   const k=contracts.get(c.symbol),gate=gateOf(c.symbol);
   if(!k||k.tradable!==true||!pos(k.contractSizeBase)||!pos(k.tickSize)){skip(c.symbol,'NOT_TRADABLE');continue}
   if(k.delistingAt){skip(c.symbol,'DELISTING_SOON');continue}
   if(unsettled.has(gate)){skip(c.symbol,'UNSETTLED');continue}
   if(others.has(gate)){skip(c.symbol,'OTHER_POSITION');continue}
   const mult=Number(k.contractSizeBase),list=[];
   for(const x of c.levels){
    if(s.longOnly&&x.side<0)continue;
    // Away from the market side of the tick: a LONG never above, a SHORT never below its level.
    const price=Number(roundDecimalToStep(x.price,k.tickSize,x.side>0?'DOWN':'UP'));
    if(!(price>0))continue;
    const size=netContracts({notional:slot*netSizeOf(x.side),price,multiplier:mult,step:pos(k.contractStep)??1,min:pos(k.minContracts)??1});
    if(size)list.push({text:`${NET_TEXT}${(bar/NET_BAR).toString(36)}-${(s.seq++).toString(36)}`,symbol:c.symbol,contract:gate,side:x.side,key:x.key,price,
     priceText:String(roundDecimalToStep(x.price,k.tickSize,x.side>0?'DOWN':'UP')),size,mult,bar,scale:s.scale,open:c.open,atr:c.atr,st:'PLANNED',filled:0,deviate:pos(k.raw?.order_price_deviate)});
   }
   if(!list.length){skip(c.symbol,'MIN_ORDER');continue}
   // A coin that comes late does not add to a bar that is full already.
   const sides=new Set(list.map(o=>o.side)).size;
   if((s.round.seats??0)+sides>NET_RULES.live.seats){skip(c.symbol,'SEATS');continue}
   s.round.seats=(s.round.seats??0)+sides;
   plans.push({symbol:c.symbol,gate,k,list});
  }
  // Cross margin, and the leverage already set on a coin stays as it is (only an isolated or very low one is changed).
  await each(plans,async p=>{
   try{
    const row=rows.get(p.gate),limit=num(row?.cross_leverage_limit);
    if(row&&num(row.leverage)===0&&limit>=MIN_LEVERAGE){p.lev=limit;return}
    if(this.now()-(s.cross[p.gate]?.at??0)<86_400_000&&!row){p.lev=s.cross[p.gate].lev;return}
    const lev=Math.min(LEVERAGE,pos(p.k.raw?.leverage_max)??LEVERAGE);
    const res=[].concat(await this.trade.setDualCrossLeverage(p.gate,lev));
    if(!res.length||res.some(r=>num(r?.leverage)!==0))throw err('CROSS_NOT_CONFIRMED','교차 마진을 확인하지 못했습니다');
    s.cross[p.gate]={at:this.now(),lev};p.lev=lev;
   }catch(e){p.fail=labelOf(e)}
  });
  for(const p of plans)if(p.fail)skip(p.symbol,'MARGIN_SETUP');
  const ready=plans.filter(p=>!p.fail),orders=ready.flatMap(p=>p.list);
  const need=ready.reduce((a,p)=>a+p.list.reduce((x,o)=>x+o.size*o.mult*o.price,0)/Math.max(1,p.lev),0);
  if(need>account.available*.5&&!first){
   // Coins that came late (the scalp had them, their candle was late): only these are left out, the bar's other orders rest.
   for(const p of ready)skip(p.symbol,'MARGIN');
   this.pending=null;this.#event('SKIPPED_COINS',{reason:'MARGIN',symbol:ready.map(p=>p.symbol).join(','),needUSD:r4(need),availableUSD:r4(account.available)});this.#save();return;
  }
  if(need>account.available*.5){
   s.round.blocked='MARGIN';s.placedBar=bar;this.pending=null;
   this.#event('SKIPPED_BAR',{reason:'MARGIN',needUSD:r4(need),availableUSD:r4(account.available)});this.#save();
   this.#say(`이번 4시간봉은 주문하지 않았습니다 · 사용 가능 증거금 부족 (필요 $${need.toFixed(0)}, 가능 $${account.available.toFixed(0)})`);
   return;
  }
  // Saved before the first one is sent, so a crash in the middle leaves every order findable by its text.
  s.orders.push(...orders);s.placedBar=bar;s.round.slotUSD=r4(slot);this.pending=null;
  try{this.#write()}catch(e){for(const o of orders){o.st='DONE';o.reason='NOT_SAVED'}s.round.blocked='SAVE';this.#save();throw err('NET_SAVE_FAILED','기록 파일을 저장하지 못해 주문하지 않았습니다')}
  this.full=false;
  let bad=null;try{await this.#lay(bar,orders,first)}catch(e){bad=e}
  // The venue takes no more orders on this account: 60 of ours (the smallest coins) make room, or the scalp could not lay its own.
  if(this.full){
   const back=orders.filter(o=>o.st==='OPEN').slice(-60);await this.#cancel(back,'ACCOUNT_ORDERS_FULL');
   this.#say(`⚠️ 계좌에 걸 수 있는 주문 수가 가득 차 ${back.length}개를 거두고 나머지로 진행합니다`);
  }
  s.round.doneAt=this.now();
  this.#event('LAID',{bar,orders:s.orders.filter(o=>o.st==='OPEN').length,waiting:s.orders.filter(o=>o.st==='WAIT').length,rejected:s.orders.filter(o=>o.st==='REJECTED').length,skipped:s.skipped.length});
  this.#save();
  if(bad)throw bad;
 }
 /** Sends planned orders in portions. What has filled is counted before each of them (not before the first of a bar), so a crash
  * does not fill what is still being laid. A count that fails sends nothing: the rest waits, and #watch comes back to it. */
 async #lay(bar,list,first=false){
  // Every new order comes through here, also one laid again or one that waited for its price: the delisting may have been announced since the bar began.
  let contracts;try{contracts=await this.contracts()}catch(e){for(const o of list){o.st='WAIT';o.later=true}throw e}
  for(const o of list)if(contracts.get(o.symbol)?.delistingAt){o.st='DONE';o.reason='DELISTING_SOON'}
  list=list.filter(o=>o.st!=='DONE');
  for(let i=0;i<list.length;i+=PORTION){
   if(i||!first){
    let bad=null;try{await this.#cap(bar)}catch(e){bad=e}
    const rest=list.slice(i).filter(o=>o.st==='PLANNED');
    if(this.state.round.capped)for(const o of rest){o.st='DONE';o.reason='FILL_CAP'}
    else if(bad)for(const o of rest){o.st='WAIT';o.later=true}
    if(bad)throw bad;
    if(this.state.round.capped)return;
   }
   await each(list.slice(i,i+PORTION),o=>this.#send(o));
  }
 }
 /** Whether this price may be refused as too far from the market, going by a refusal the venue gave on this coin before. */
 #farNow(o,mark){
  const limit=o.deviate;
  if(!limit||!(this.now()-(this.state.deviate[o.contract]??0)<DEVIATE_MEMORY))return false;
  return !mark||Math.abs(mark-o.price)/mark>limit*.95;
 }
 async #send(o){
  // An update that starts in the middle: the rest is laid after the restart, still in this bar (#watch).
  const stopped=()=>{if(this.halting||!this.state.armed){o.st='DONE';o.reason='STOPPED'}else{o.st='WAIT';o.later=true}};
  if(this.halting||!this.state.armed||!this.available()){stopped();return}
  // Laying a bar takes a while: a coin the scalp took up meanwhile is left out (#layAgain).
  if(this.held().has(o.symbol)){o.st='DONE';o.reason='SCALP_HOLDS';return}
  if(this.state.round?.t===o.bar&&this.state.round.capped){o.st='DONE';o.reason='FILL_CAP';return}
  if(this.full){this.#reject(o,'ACCOUNT_ORDERS_FULL');return}
  if(this.#farNow(o,this.marks.get(o.contract)?.mark??o.open)){o.st='WAIT';return}
  for(let i=0;;i++){
   try{
    const row=await this.trade.placeOrder({contract:o.contract,size:o.side*o.size,price:o.priceText,tif:'poc',text:o.text},
     {beforeSend:()=>this.halting||!this.available()?'NET_STOPPED':null});
    o.sentAt=this.now();this.#absorb(o,row);return;
   }catch(e){
    if(e?.code==='ENTRY_NOT_SENT'){stopped();return}
    if(throttled(e)&&i<3){await this.sleep(1000*(i+1));continue}
    if(refused(e)){
     // Too far from the market for the venue: laid when the price has come close enough (#watch).
     if(tooFar(e)&&o.deviate&&(o.tries=(o.tries??0)+1)<=3){this.state.deviate[o.contract]=this.now();this.state.rejects.PRICE_DEVIATE=(this.state.rejects.PRICE_DEVIATE??0)+1;o.st='WAIT';return}
     // Room is given back for the scalp's own exits, which need a place on the same account (#place).
     if(full(e))this.full=true;
     this.#reject(o,labelOf(e));return;
    }
    // No answer: it may rest on the venue. Never sent again; #watch looks it up by its text.
    o.st='UNKNOWN';o.unknownAt=this.now();this.sweepUntil=Math.max(this.sweepUntil,this.now()+600_000);return;
   }
  }
 }
 /** Takes down any resting order with our text that is not one of the live orders here: an answer that came after the order
  * had been given up, or a crash between sending and saving. */
 async #sweep(open){
  for(const row of open){
   if(!String(row.text||'').startsWith(NET_TEXT))continue;
   const o=this.state.orders.find(x=>x.text===row.text);
   // The same order twice (sent again after a crash): only the one on record stays.
   const twin=o&&this.#live(o)&&o.id&&String(row.id_string??row.id)!==o.id;
   if(o&&this.#live(o)&&!twin)continue;
   this.#event('STRAY_ORDER',{symbol:String(row.contract).replace('_','')});
   let last=row;
   try{last=await this.trade.cancelOrder(String(row.id_string??row.id))}
   catch(e){if(!refused(e))throw e;try{last=await this.trade.getOrder(String(row.id_string??row.id))}catch(x){if(!missing(x))throw x}}
   if(o&&!twin)this.#absorb(o,{...last,status:'finished'});
   else if(Math.abs(num(last.size)??0)>Math.abs(num(last.left)??0))this.#say(`⚠️ ${displaySymbol(String(row.contract).replace('_',''))} 주문이 기록 없이 일부 체결되어 있습니다. Gate에서 포지션을 확인해 주세요`);
   this.#save();
  }
 }

 // ---- during the bar ---------------------------------------------------------------
 /** The scalp keeps a coin for the seconds it looks at it (score, spread, trend …) and mostly leaves it. What was taken down for
  * that is laid again, as new orders, once nothing but ours is on the coin (2026-12-22: AGT, H and ELSA were without their
  * orders for the rest of the bar, and none of them had been entered). */
 async #layAgain(bar){
  const s=this.state,t=this.now();
  if(!s.armed||this.halting||!this.available()||t-bar>NET_BAR-BACK_LAST||s.round?.t===bar&&s.round.capped)return;
  const scalp=this.held(),list=s.orders.filter(o=>o.bar===bar&&o.st==='DONE'&&o.reason==='SCALP_HOLDS'&&!(o.filled>0)&&!scalp.has(o.symbol)&&!(t<(o.backAt??0)));
  if(!list.length)return;
  // Something else is on the coin, or a read failed: looked at again in a minute.
  for(const o of list)o.backAt=t+60_000;
  const [{held},open,triggers]=await Promise.all([this.#positions(),this.#openOrders(),this.trade.openTriggers()]);
  if(!Array.isArray(triggers))throw err('GATE_OPEN_ORDERS_UNREADABLE','예약 주문을 읽지 못했습니다');
  const others=new Set([...open.filter(o=>!String(o.text||'').startsWith(NET_TEXT)).map(o=>o.contract),...triggers.map(x=>x?.initial?.contract)]);
  for(const [key,{size}] of held){
   const [contract,word]=key.split('|'),side=word==='LONG'?1:-1,own=s.lanes.filter(l=>l.contract===contract&&l.side===side).reduce((a,l)=>a+l.qty-l.out,0);
   if(size>own*(1+1e-9)+1e-9)others.add(contract);
  }
  const now=this.held(),back=list.filter(o=>!others.has(o.contract)&&!now.has(o.symbol));
  if(!back.length)return;
  for(const o of back){
   o.reason='SCALP_LEFT';
   const {symbol,contract,side,key,price,priceText,size,mult,scale,open:from,atr,deviate}=o;
   // Sent by #watch: not at all when the price has passed its level meanwhile.
   s.orders.push({text:`${NET_TEXT}${(bar/NET_BAR).toString(36)}-${(s.seq++).toString(36)}`,symbol,contract,side,key,price,priceText,size,mult,bar,scale,open:from,atr,deviate,st:'WAIT',later:true,filled:0});
  }
  this.#event('LAID_AGAIN',{symbol:[...new Set(back.map(o=>o.symbol))].join(','),orders:back.length});this.#save();
 }
 /** What has filled in this bar, in whole orders (a SHORT counts a third): from the positions when they were just read, since a
  * fill shows up there first, and from what is on record. */
 #units(bar,held=null){
  const s=this.state,slot=s.round?.t===bar?s.round.slotUSD:null;if(!(slot>0))return 0;
  let usd=0;const keys=new Map();
  for(const l of s.lanes)if(l.bar===bar)keys.set(l.contract+'|'+l.side,{qty:l.qty,cost:l.cost*l.mult,mult:l.mult,rest:[]});
  if(held)for(const o of s.orders)if(o.bar===bar&&['OPEN','UNKNOWN'].includes(o.st)){
   const k=o.contract+'|'+o.side,x=keys.get(k)??{qty:0,cost:0,mult:o.mult,rest:[]};x.rest.push([o.price,o.size-(o.filled||0)]);keys.set(k,x);
  }
  for(const [k,x] of keys){
   const [contract,side]=k.split('|'),size=held?.get(contract+'|'+(side>0?'LONG':'SHORT'))?.size??0;
   usd+=x.cost;
   // Not on record yet: the orders closest to the market have filled first.
   let more=Math.max(0,size-x.qty);
   for(const [price,left] of x.rest.sort((a,b)=>Number(side)*(b[0]-a[0]))){const n=Math.min(more,left);usd+=n*x.mult*price;more-=n}
  }
  return usd/slot;
 }
 /** The limit of one bar: once `fills` whole orders have filled, everything that still rests is taken down and nothing more is laid
  * until the next bar. True when the bar is closed that way. */
 async #cap(bar,held=null){
  const s=this.state;
  if(s.round?.t!==bar)return false;
  if(!s.round.capped){
   const units=this.#units(bar,held??(await this.#positions()).held);
   if(units<NET_RULES.live.fills-1e-6)return false;
   const rest=s.orders.filter(o=>o.bar===bar&&this.#live(o)).length;
   s.round.capped={at:this.now(),units:r4(units)};this.#event('FILL_CAP',{units:r4(units),orders:rest});this.#save();
   this.#say(`한 봉 체결 상한(주문 ${NET_RULES.live.fills}개 금액)에 닿아 남은 주문 ${rest}개를 취소합니다 · 체결된 것은 다음 4시간봉에 정리합니다`);
  }
  const left=s.orders.filter(o=>o.bar===bar&&this.#live(o)&&this.#due(o));
  if(left.length)try{await this.#cancelAll(left,'FILL_CAP')}finally{this.#save()}
  return true;
 }
 /** Many orders at once: 20 ids a request, all of them sent first; whatever still rests after that is cancelled on its own. Then the
  * last state of every other one is read, so what filled meanwhile is kept: a few a second, since nothing rests any more and the
  * scalp reads its orders with the same key (Gate.io: 200 reads in 10 s). Turned off meanwhile, or the next bar has begun: that
  * goes first, and the rest is read there. */
 async #cancelAll(list,reason){
  const began=netBarOf(this.now()),turned=()=>this.halting||netBarOf(this.now())!==began;
  const ids=list.filter(o=>o.st==='OPEN'&&o.id),lots=[],many=ids.length>40;let bad=null;
  for(let i=0;i<ids.length;i+=20)lots.push(ids.slice(i,i+20).map(o=>o.id));
  if(typeof this.trade.cancelOrders==='function')await each(lots,async lot=>{for(let i=0;;i++)try{await this.trade.cancelOrders(lot);return}catch(e){if(throttled(e)&&i<3){await this.sleep(500*(i+1));continue}return}});
  // An unreadable list: every order is looked at on its own below, without a pause.
  let resting=null;try{resting=new Set((await this.#openOrders()).map(o=>o.text))}catch{}
  const one=async o=>{
   try{
    if(o.st==='WAIT'||o.st==='PLANNED'){o.st='DONE';o.reason=reason;return}
    if(o.st==='OPEN'&&!resting?.has(o.text))await this.#lookup(o);
    if(this.#live(o))await this.#cancelOne(o,reason);
    // NOT_TAKEN stays: the order got no answer, may still arrive and fill, and #settle looks for it once more by that word.
    if(o.st==='DONE'&&!(o.filled>0)&&o.reason!=='NOT_TAKEN')o.reason=reason;
    o.fails=0;o.retryAt=0;
   }catch(e){this.#later(o);throw e}
  };
  const rest=o=>!resting||o.st!=='OPEN'||resting.has(o.text);
  try{await each(list.filter(rest),one)}catch(e){bad=e}
  try{await each(list.filter(o=>o.st==='OPEN'&&!rest(o)),async o=>{if(turned()){o.off=true;return}await one(o);if(many)await this.sleep(300)})}catch(e){bad??=e}
  if(bad)throw bad;
 }
 async #watch(bar){
  const s=this.state;
  if(s.round?.t===bar&&s.round.capped&&s.orders.some(o=>o.bar===bar&&this.#live(o)))await this.#cap(bar);
  const mine=s.orders.filter(o=>o.bar===bar&&this.#live(o)),lanes=s.lanes.filter(l=>l.bar===bar);
  if(!mine.length&&!lanes.length)return;
  this.fresh=false;let dirty=false,bad=null;
  // The public prices are only needed for waiting orders: a failed read must not stop the checks below.
  try{if(s.armed&&!this.halting&&!s.round?.capped&&mine.some(o=>o.st==='WAIT')&&this.available()&&(this.near||mine.some(o=>o.st==='WAIT'&&o.later)||this.now()-this.tickersAt>=15_000)){
   this.tickersAt=this.now();this.near=false;
   const marks=new Map((await this.tickers()).map(t=>[t.contract,pos(t.mark_price)??pos(t.last)])),go=[],taken=this.held();
   for(const o of mine.filter(o=>o.st==='WAIT'&&!taken.has(o.symbol))){
    const mark=marks.get(o.contract);if(!mark)continue;
    this.marks.set(o.contract,{mark,at:this.now()});
    // Already past the level: the chance is gone, and a post-only order there would be refused.
    if(o.side>0?mark<=o.price:mark>=o.price){this.#reject(o,'MISSED');dirty=true;continue}
    if(o.later){if(this.now()-bar<=NET_BAR-BACK_LAST)go.push(o);continue}
    const far=Math.abs(mark-o.price)/mark;
    // Close to the venue's limit: look at every tick from here on, else every 15 s.
    if(far<=o.deviate+.015)this.near=true;
    if(far<=o.deviate*.95&&!(this.now()-(o.triedAt??0)<10_000)){o.triedAt=this.now();go.push(o)}
   }
   if(go.length){
    // On record as sent before the first one goes out: after a crash they are looked up, never sent again.
    for(const o of go)o.st='PLANNED';
    try{this.#write()}catch(e){for(const o of go)o.st='WAIT';this.#save();throw err('NET_SAVE_FAILED','기록 파일을 저장하지 못해 주문하지 않았습니다')}
    for(const o of go)o.later=false;
    dirty=true;await this.#lay(bar,go);
   }
  }}catch(e){bad=e}
  // The scalp took a coin (or is about to): ours are pulled before they can fill into its position.
  const scalp=this.held(),clash=mine.filter(o=>scalp.has(o.symbol)&&this.#live(o));
  if(clash.length){await this.#cancel(clash,'SCALP_HOLDS');dirty=true}
  // Every look while orders rest: the limit of fills must not wait. (Closed by hand is still judged on reads 8 s apart.)
  if(this.now()-this.readAt>=(mine.length?2500:8000)){
   this.readAt=this.now();const slow=this.now()-this.shortAt>=8000;if(slow)this.shortAt=this.now();
   const {held}=await this.#positions();
   if(mine.length&&await this.#cap(bar,held))dirty=true;
   for(const key of new Set([...mine,...lanes].map(x=>x.contract+'|'+(x.side>0?'LONG':'SHORT')))){
    const [contract,word]=key.split('|'),side=word==='LONG'?1:-1,size=held.get(key)?.size??0;
    const l=lanes.find(x=>x.contract===contract&&x.side===side),before=l?l.qty-l.out:0;
    const own=()=>s.lanes.filter(l=>l.contract===contract&&l.side===side).reduce((a,l)=>a+l.qty-l.out,0);
    if(size>own()+1e-9)for(const o of mine.filter(o=>o.contract===contract&&o.side===side&&o.st==='OPEN')){this.#absorb(o,await this.trade.getOrder(o.id));dirty=true}
    const lane=laneKey(contract.replace('_',''),side);
    if(size>own()*(1+1e-9)+1e-9&&!mine.some(o=>o.contract===contract&&o.side===side&&o.st==='UNKNOWN')){
     if(!this.foreign.has(lane)){this.foreign.add(lane);this.#event('OTHER_POSITION',{symbol:contract.replace('_','')})}
     await this.#cancel(s.orders.filter(o=>o.contract===contract&&this.#live(o)),'OTHER_POSITION');dirty=true;
    }else this.foreign.delete(lane);
    // Someone closed part of it by hand: two reads in a row, against what was known before the read, and the coin's own
    // read says the same.
    if(l&&slow){
     l.short=size<before-1e-9?(l.short??0)+1:0;
     if(!l.short)l.seenAt=this.now();
     if(l.short>=2){l.short=0;const real=await this.#laneSize(l);if(real<before-1e-9){this.#handClosed(l,before-real);dirty=true}}
    }
   }
  }
  if(this.now()-this.ordersAt>=30_000){
   this.ordersAt=this.now();
   const [open,triggers]=await Promise.all([this.#openOrders(),this.trade.openTriggers()]),byText=new Map(open.map(o=>[o.text,o]));
   await this.#sweep(open);
   const others=new Set(open.filter(o=>!String(o.text||'').startsWith(NET_TEXT)).map(o=>o.contract));
   for(const t of Array.isArray(triggers)?triggers:[])if(t?.initial?.contract)others.add(t.initial.contract);
   for(const o of mine.filter(o=>['OPEN','UNKNOWN'].includes(o.st))){
    const row=byText.get(o.text);
    if(row){this.#absorb(o,row);continue}
    dirty=true;await this.#lookup(o);
   }
   const pull=s.orders.filter(o=>others.has(o.contract)&&this.#live(o));
   if(pull.length){await this.#cancel(pull,'OTHER_ORDER');dirty=true}
  }
  if(dirty||this.fresh)this.#save();
  if(s.lanes.some(l=>l.bar===bar&&l.done))await this.#finish(s.lanes.filter(l=>l.done));
  if(this.fresh)this.owed=true;
  // One message a minute at most: a crash fills dozens of orders one by one.
  if(this.owed&&this.now()-this.saidAt>=60_000){this.owed=false;this.saidAt=this.now();
   const l=s.lanes.filter(x=>x.bar===bar);
   this.#say(`체결 · 보유 ${l.length}개 (${l.slice(0,6).map(x=>`${displaySymbol(x.symbol)} ${x.side>0?'롱':'숏'} $${(x.cost*x.mult).toFixed(0)}`).join(', ')}${l.length>6?' …':''}) · 다음 4시간봉에 정리합니다`);
  }
  if(bad)throw bad;
 }
 /** An order that is not on the open list: finished, cancelled by hand, or never taken by the venue. */
 async #lookup(o){
  if(o.id){
   try{this.#absorb(o,await this.trade.getOrder(o.id))}
   // Not known to the venue: an order without a fill can no longer be looked up once it is cancelled.
   catch(e){if(!missing(e))throw e;o.st='DONE';o.reason='GONE'}
   return;
  }
  // Its id was never learnt: still resting under its text, or in the account's own trades, or never taken.
  const open=await this.trade.openOrders(o.contract);
  if(!Array.isArray(open))throw err('GATE_OPEN_ORDERS_UNREADABLE','미체결 주문을 읽지 못했습니다');
  const row=open.find(x=>x?.text===o.text);
  if(row){this.#absorb(o,row);return}
  const done=await this.#traded(o.contract,o.text);
  if(done)this.#absorb(o,{size:o.size,left:Math.max(0,o.size-done.size),status:'finished',fill_price:done.price});
  o.st='DONE';o.reason??=done?null:'NOT_TAKEN';
 }
 /** What an order did, from the account's own trades (they carry the order text): {size, price} or null. */
 async #traded(contract,text){return this.#sum(await this.#trades(contract),text)}
 async #trades(contract,page=0){
  const rows=await this.trade.myTrades({contract,limit:'100',...(page?{offset:String(page*100)}:{})});
  if(!Array.isArray(rows))throw err('GATE_TRADES_UNREADABLE','체결 내역을 읽지 못했습니다');
  return rows;
 }
 #sum(rows,text){
  const mine=rows.filter(r=>r?.text===text),size=mine.reduce((a,r)=>a+Math.abs(num(r.size)??0),0);
  return size>0?{size,price:mine.reduce((a,r)=>a+Math.abs(num(r.size)??0)*num(r.price),0)/size}:null;
 }
 async #cancel(list,reason=null){
  await each(list,async o=>{try{await this.#cancelOne(o,reason);o.fails=0;o.retryAt=0}catch(e){this.#later(o);throw e}});
 }
 async #cancelOne(o,reason){
   if(o.st==='WAIT'||o.st==='PLANNED'){o.st='DONE';o.reason=reason??'STOPPED';return}
   // off: taken down with others already (#cancelAll), only its last state is missing.
   if(!o.id||o.off){await this.#lookup(o);if(o.st!=='OPEN')return}
   for(let i=0;;i++)try{
    this.#absorb(o,await this.trade.cancelOrder(o.id));if(reason&&o.st==='DONE')o.reason=reason;return;
   }catch(e){
    if(throttled(e)&&i<3){await this.sleep(1000*(i+1));continue}
    // Already finished: its last state says how much filled.
    if(refused(e)){await this.#lookup(o);return}
    throw e;
   }
 }

 // ---- the next 4H open --------------------------------------------------------------
 async #settle(bar){
  const s=this.state,old=s.orders.filter(o=>o.bar<bar&&this.#live(o)&&this.#due(o));
  // Coins that hold something first, so nothing keeps filling while it is being closed.
  const holds=new Set(s.lanes.map(l=>l.contract));
  let failed=null;
  for(const list of [old.filter(o=>holds.has(o.contract)),old.filter(o=>!holds.has(o.contract))]){
   try{await this.#cancel(list)}catch(e){failed??=e}
   this.#save();
   try{await this.#closeDue(bar)}catch(e){failed??=e}
  }
  // Last, so it never holds up an exit: an entry that got no answer and was given up may still have arrived and filled later.
  // One read a coin; the first failure ends the round.
  const lost=s.orders.filter(o=>o.bar<bar&&o.reason==='NOT_TAKEN'&&!o.seen&&this.#due(o));
  for(const contract of new Set(lost.map(o=>o.contract))){
   const list=lost.filter(o=>o.contract===contract);
   try{
    const rows=await this.#trades(contract);
    for(const o of list){
     const did=this.#sum(rows,o.text);o.seen=true;
     if(did)this.#absorb(o,{size:o.size,left:Math.max(0,o.size-did.size),status:'finished',fill_price:did.price});
    }
   }catch(e){failed??=e;for(const o of lost)if(!o.seen)this.#later(o);break}
  }
  s.orders=s.orders.filter(o=>o.bar>=bar||this.#live(o)||o.reason==='NOT_TAKEN'&&!o.seen);
  this.#save();
  if(failed)throw failed;
 }
 async #closeDue(bar=netBarOf(this.now())){
  // One list for all of them; a coin that is missing or short in it is asked for alone (#close).
  const s=this.state,due=s.lanes.filter(l=>(l.closeNow||l.bar<bar)&&this.#due(l));
  if(!due.length)return;
  const {held}=await this.#positions().catch(()=>({held:new Map()}));
  let bad=null;
  await each(due,async l=>{try{await this.#close(l,held.get(l.contract+'|'+(l.side>0?'LONG':'SHORT'))?.size??0);l.fails=0}catch(e){bad??=e;this.#later(l)}});
  this.#save();
  await this.#finish(due.filter(l=>l.done));
  if(bad)throw bad;
 }
 async #finish(done){
  const s=this.state;
  if(done.length){
   for(const l of done)await this.#book(l);
   s.lanes=s.lanes.filter(l=>!l.done);
   const net=done.reduce((a,l)=>a+l.net,0);s.realizedSinceArm=r4(s.realizedSinceArm+net);
   this.#event('SETTLED',{trades:done.length,netUSD:r4(net)});
   this.#say(`정리 완료 · ${done.length}건 ${usd(net)}\n${done.slice(0,10).map(l=>`${displaySymbol(l.symbol)} ${l.side>0?'롱':'숏'} ${usd(l.net)}`).join('\n')}${done.length>10?`\n외 ${done.length-10}건`:''}`);
   this.#lossStop();
   this.#save();
  }
 }
 /** Turns itself off once the realized loss since it was turned on reaches the limit. Not a cap on the loss: what is held
  * until the next 4H open is not in it. */
 #lossStop(){
  const s=this.state,limit=-(s.baseUSD??0)*stopPct(s.armedScale??s.scale)/100;
  if(!s.armed||!(s.baseUSD>0)||s.realizedSinceArm>limit)return false;
  s.armed=false;s.stop={at:this.now(),reason:'LOSS_LIMIT',netUSD:s.realizedSinceArm,limitUSD:r4(limit)};this.halting=true;this.pending=null;
  this.#event('STOPPED',{reason:'LOSS_LIMIT'});this.#save();
  this.#say(`⛔ 손실 한도 도달로 껐습니다 · 켠 뒤 누적 ${usd(s.realizedSinceArm)} (한도 ${usd(limit)})`);
  return true;
 }
 #handClosed(l,qty){
  const mark=this.marks.get(l.contract)?.mark??l.cost/l.qty;
  l.out=+(l.out+qty).toPrecision(12);l.proceeds+=qty*mark;l.byHand=true;
  this.#event('CLOSED_BY_HAND',{symbol:l.symbol,contracts:qty});
  if(l.qty-l.out<=1e-9){l.done=true;l.closedAt=this.now()}
 }
 async #close(l,size){
  // The last exit order got no answer: find out what it did before sending another.
  if(l.exitText){
   const left=+(l.qty-l.out).toPrecision(12);
   let did=null;
   // By its text the venue still knows a finished order for a minute; after that the account's own trades do.
   try{const row=await this.trade.getOrder(l.exitText),done=Math.abs(num(row?.size)??NaN)-Math.abs(num(row?.left)??NaN);if(done>=0)did={size:done,price:pos(row.fill_price)}}
   catch(e){if(!refused(e))throw e}
   did??=await this.#traded(l.contract,l.exitText);
   if(!did){
    const now=await this.#laneSize(l),gone=(l.exitFrom??now)-now;
    // Neither says so, but the position shrank by exactly that much: it was done.
    if(gone>1e-9&&gone>=Math.min(left,l.exitSize??left)-1e-9)did={size:Math.min(left,gone),price:null};
    else if(this.now()-(l.exitAt??0)<20_000)throw err('NET_EXIT_UNCONFIRMED','정리 주문 결과를 확인하는 중입니다');
   }
   if(did?.size>0)this.#exitFilled(l,{size:left,left:Math.max(0,left-did.size),fill_price:did.price});
   l.exitText=null;
   if(l.done)return;
   size=await this.#laneSize(l);
  }
  for(let i=0;i<4&&!l.done;i++){
   let left=+(l.qty-l.out).toPrecision(12);
   if(size<left-1e-9)size=await this.#laneSize(l);
   // Not exactly its own size, or not watched for a while (the server was down): some of it may be someone else's.
   if(size>1e-9&&(Math.abs(size-left)>1e-9||i===0&&!(this.now()-(l.seenAt??0)<120_000))){
    let own;
    try{own=await this.#stillOwn(l,size,left)}
    // The trades cannot be read for minutes, and the size is exactly its own: closed rather than held on.
    catch(e){if(Math.abs(size-left)>1e-9||e?.code==='NET_SIZE_UNCLEAR'||!(l.fails>=5))throw e;own=left}
    if(own<left-1e-9){this.#handClosed(l,left-own);if(l.done)return;left=own}
   }
   // Even when the coin's own read says nothing is there, one reduce-only order asks the venue itself: it cannot open anything.
   const there=size>1e-9,qty=there?Math.min(left,size):left;
   l.exitText=`${NET_TEXT}x${(l.bar/NET_BAR).toString(36)}-${(this.state.seq++).toString(36)}`;l.exitAt=this.now();l.exitFrom=size;l.exitSize=qty;this.#save();
   let out=0;
   try{
    const row=await this.trade.placeOrder({contract:l.contract,size:-l.side*qty,price:'0',tif:'ioc',reduce_only:true,text:l.exitText});
    out=this.#exitFilled(l,row);l.exitText=null;
   }catch(e){
    if(refused(e))l.exitText=null;
    if(throttled(e)&&i<3){await this.sleep(1000);continue}
    if(there||!turnedDown(e))throw e;
   }
   if(l.done)return;
   // Nothing there before, nothing sold, nothing there after: it was closed by hand. Whatever words the venue used.
   if(!there&&!(out>0)&&!(await this.#laneSize(l)>1e-9)){this.#handClosed(l,left);return}
   size=+Math.max(0,size-out).toPrecision(12);
   await this.sleep(400);
  }
  if(!l.done)throw err('NET_EXIT_PARTIAL','정리 주문이 일부만 체결되었습니다');
 }
 /** How much of a position is still its own: this side's trades since the bar began, replayed oldest first. Its own fills,
  * its own exits and what was traded by hand are kept apart; a close by hand takes the hand's own part first. (From the
  * independent review of 2026-12-22, which ran 19 cases against it.) */
 async #stillOwn(l,size,left){
  const bar=(l.bar/NET_BAR).toString(36)+'-',entry=NET_TEXT+bar,exit=NET_TEXT+'x'+bar,since=l.bar-120_000,at=r=>(num(r.create_time)??0)*1000,all=[];
  for(let page=0;;page++){
   if(page>=5)throw err('GATE_TRADES_UNREADABLE','체결 내역이 너무 많아 자기 수량을 확인하지 못했습니다');
   const rows=await this.#trades(l.contract,page);all.push(...rows);
   if(rows.length<100||rows.some(r=>r.create_time!=null&&at(r)<since))break;
  }
  let own=0,other=0,entered=0,vague=false;
  // Gate.io lists the newest first: reversed, trades of the same instant stay in the order they happened.
  for(const r of all.reverse().toSorted((a,b)=>at(a)-at(b))){
   if(at(r)<since)continue;
   // close_size is the part of a trade that closed; a close is on the side opposite to its sign.
   const n=num(r.size)??0,same=n*l.side>0,closed=Math.min(Math.abs(n),Math.abs(num(r.close_size)??(same?0:n))),text=String(r.text||'');
   if(same){
    const add=Math.abs(n)-closed;
    if(text.startsWith(entry)){own+=add;entered+=add}else other+=add;
   }else if(text.startsWith(exit))own=Math.max(0,own-closed);
   else{const hand=Math.min(other,closed);if(num(r.close_size)===null)vague=true;other-=hand;own=Math.max(0,own-(closed-hand))}
  }
  // The trades and the position do not add up: one of the two answers is behind. Asked again, three times at most; then
  // everything that was not opened by hand counts as its own.
  if(Math.abs(own+other-size)>1e-9||entered<l.qty-1e-9){
   if((l.unclear=(l.unclear??0)+1)<=3)throw err('NET_SIZE_UNCLEAR','포지션과 체결 내역이 아직 맞지 않습니다');
   own=Math.max(0,size-other);
  }
  l.unclear=0;
  // A trade that does not say what it closed may have been the other side's: the exact size decides.
  if(vague&&Math.abs(size-left)<=1e-9)return left;
  return Math.min(left,+own.toPrecision(12));
 }
 #exitFilled(l,row){
  const size=Math.abs(num(row?.size)??NaN),left=Math.abs(num(row?.left)??NaN);
  if(!Number.isFinite(size)||!Number.isFinite(left))throw err('GATE_ORDER_UNREADABLE','주문 상태를 읽지 못했습니다');
  const out=+(size-left).toPrecision(12);
  if(out>0){
   const price=pos(row.fill_price)??this.marks.get(l.contract)?.mark??l.cost/l.qty;
   l.out=+(l.out+out).toPrecision(12);l.proceeds+=out*price;l.feeOut+=out*price*l.mult*(num(row.tkfr)??.0005);
  }
  if(l.qty-l.out<=1e-9){l.done=true;l.closedAt=this.now()}
  return out;
 }
 async #book(l){
  const entry=l.cost/l.qty,exit=l.proceeds/l.out;
  l.net=r4(l.side*(exit-entry)*l.qty*l.mult-l.feeIn-l.feeOut);
  // Funding is applied at the same moment as the exit and shows up in the history a little later: added by #lateFunding.
  this.state.closed.push({id:`${l.contract}|${l.side}|${l.bar}`,origin:'net',symbol:l.symbol,direction:l.side>0?'LONG':'SHORT',bar:l.bar,openedAt:l.openedAt,closedAt:l.closedAt,exitAt:l.closedAt,
   entry,exit,notionalUSD:r4(l.cost*l.mult),exitUSD:r4(l.proceeds*l.mult),keys:l.keys,feesUSD:r4(l.feeIn+l.feeOut),fundingUSD:null,net:l.net,netUSD:l.net,scale:l.scale??this.state.scale,
   reason:l.byHand?'BY_HAND':l.closeNow?'FLATTEN':'NEXT_OPEN',exitLagMs:l.closedAt-(l.bar+NET_BAR)});
 }
 async #lateFunding(){
  const now=this.now(),s=this.state;
  if(now-this.fundingAt<60_000)return;
  this.fundingAt=now;
  const due=s.closed.filter(x=>x.fundingUSD===null&&now-x.closedAt>=180_000).slice(0,10);
  if(!due.length)return;
  for(const x of due){
   let rows;
   try{rows=await this.funding(x.symbol)}catch{
    // A day of failures: leave it out, marked.
    if(now-x.closedAt>86_400_000){x.fundingUSD=0;x.fundingUnknown=true}
    continue;
   }
   const paid=rows.filter(r=>r.t>x.openedAt&&r.t<=x.closedAt).reduce((a,r)=>a+(x.direction==='LONG'?1:-1)*r.rate*x.exitUSD,0);
   x.fundingUSD=r4(paid);x.net=x.netUSD=r4(x.net-paid);
   if(s.armedAt&&x.closedAt>=s.armedAt)s.realizedSinceArm=r4(s.realizedSinceArm-paid);
  }
  this.#lossStop();
  this.#save();
 }

 // ---- what the rest of the server asks ------------------------------------------------
 /** Whose position a row is: true when it is (or is just becoming) this runner's own. */
 owns(symbol,direction,size=null){
  const side=direction==='LONG'?1:-1,key=laneKey(symbol,side),s=this.state;
  const lanes=s.lanes.filter(l=>l.symbol===symbol&&l.side===side),own=lanes.reduce((a,l)=>a+(l.qty-l.out)*l.mult,0);
  if(size!==null&&own>0&&size<=own*(1+1e-6))return true;
  if(this.foreign.has(key))return false;
  // A fill not read yet can only be as large as what still rests there: a larger row is someone else's.
  const rest=s.orders.filter(o=>o.symbol===symbol&&o.side===side&&['OPEN','UNKNOWN'].includes(o.st)).reduce((a,o)=>a+(o.size-(o.filled||0))*o.mult,0);
  return size===null?own+rest>0:own+rest>0&&size<=(own+rest)*(1+1e-6);
 }
 /** Coins it holds right now. */
 holds(symbol){return this.state.lanes.some(l=>l.symbol===symbol)}
 /** Its trades, for the manual ledger: the same coin's income rows cannot be told apart. */
 records(){const s=this.state;return [...s.closed.slice(-300),...s.lanes.map(l=>({id:`${l.contract}|${l.side}|${l.bar}`,symbol:l.symbol,openedAt:l.openedAt}))]}
 status({recent=100}={}){
  const s=this.state,now=this.now(),bar=netBarOf(now),count=st=>s.orders.filter(o=>o.st===st).length;
  const positions=s.lanes.map(l=>{
   const entry=l.cost/l.qty,mark=this.marks.get(l.contract)?.mark??null,qty=l.qty-l.out;
   return {origin:'net',symbol:l.symbol,direction:l.side>0?'LONG':'SHORT',openedAt:l.openedAt,avg:entry,mark,size:qty*l.mult,notionalUSD:r4(qty*l.mult*entry),keys:l.keys,
    unrealized:mark?r4(l.side*(mark-entry)*qty*l.mult):null,closeAt:l.bar+NET_BAR};
  });
  const base=s.baseUSD??this.funds?.equity??0;
  const late=s.lanes.filter(l=>l.bar<bar||l.closeNow).length+s.orders.filter(o=>o.bar<bar&&this.#live(o)).length;
  return {ok:true,armed:s.armed,late,scale:s.scale,scales:this.scales,longOnly:s.longOnly===true,coins:NET_RULES.live.longN,rules:NET_RULES.live,worstBarPct:NET_WORST_BAR_PCT,worstAllPct:NET_WORST_ALL_PCT,armedAt:s.armedAt,baseUSD:s.baseUSD,stop:s.stop,
   stopLimitUSD:base>0?r4(base*stopPct(s.armedScale??s.scale)/100):null,stopPct:NET_STOP_PCT,stopMaxPct:NET_STOP_MAX_PCT,realizedSinceArm:s.realizedSinceArm,
   slotUSD:s.round?.slotUSD??null,equityUSD:this.funds?.equity??null,nextAt:bar+NET_BAR,
   round:s.round?{t:s.round.t,looked:s.round.looked??null,picked:s.round.symbols?.length??0,filledUnits:r4(this.#units(bar)),capped:s.round.capped??null,blocked:s.round.blocked??null,laidMs:s.round.doneAt?s.round.doneAt-s.round.t:null}:null,
   orders:{open:count('OPEN'),waiting:count('WAIT'),unknown:count('UNKNOWN'),rejected:count('REJECTED'),
    list:s.orders.filter(o=>['OPEN','WAIT'].includes(o.st)).map(o=>({symbol:o.symbol,direction:o.side>0?'LONG':'SHORT',key:o.key,price:o.price,usd:r4(o.size*o.mult*o.price),st:o.st}))},
   skipped:s.skipped,rejects:s.rejects,positions,unrealizedUSD:r4(positions.reduce((a,p)=>a+(p.unrealized??0),0)),
   stats:netStats(s.closed,base||1),closed:s.closed.slice(-recent).reverse(),events:s.events.slice(-30).reverse(),error:this.lastError??(this.saveError?'SAVE_FAILED':null),accountError:this.accountError};
 }
}
