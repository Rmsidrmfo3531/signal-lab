// Gate 수동 매매 기록 (user 2026-12-11 "매매에 대한 기록도 추가해줘야지 똑같이" / "넣어줘"): positions the user opens on
// the Gate.io real account by hand (on Gate.io, or with the Gate 수동 주문 panel), recorded like the BingX real-account
// manual ledger (manual_ledger.mjs) and shown on the Gate page with a 수동 tag.
//
// Read-only: it never sends an order. It reads the Gate.io position list (rows already tagged scalp / manual by
// tagGateOrigins) and the futures account book (gateIncomeRows) for the exact result. Its own file is
// gate-manual-trades-live.json in the data folder; nothing here feeds the Gate scalp, its loss stop or the trailing.
//
//  - A manual row (a coin the Gate scalp does not hold) seen on 2 distinct reads in a row -> an OPEN record (symbol,
//    direction, first seen, size, avg, leverage). On the first read after a start, rows already open are adopted at
//    once (openedAt = now, adoptedAtStart).
//  - Size changes -> adds / reductions (counts, max size, an estimate of the realized part).
//  - Gone on 2 distinct reads in a row -> closed (closedAt = the first read without it), then settled from the account
//    book for that coin in [openedAt - 60 s, closedAt + 120 s]: realized PnL + fees + funding -> netUSD, netSource
//    EXCHANGE. While the closing row has not shown up: PENDING (retried up to settleDeadlineMs), then ESTIMATE.
//  - The account book cannot be split by owner: when the Gate scalp traded the same coin in that window
//    (MIXED_WITH_SCALP), or another manual record of the coin overlapped it (MIXED_WITH_MANUAL, hedge mode), the record
//    keeps the estimate (exit mark - avg) x size - fees estimate. A record whose coin the scalp later takes is frozen at
//    its manual size and closes as MIXED_WITH_SCALP. Account-book rows used once are never counted twice.
import fs from 'node:fs';
import path from 'node:path';
import {atomicWriteStore,readStore} from './persistence.mjs';

export const GATE_MANUAL_LEDGER_FILE='gate-manual-trades-live.json';
const MAX_CLOSED=1000,MAX_EVENTS=200,MAX_CLAIMED=3000;
const INCOME_TYPES=new Set(['REALIZED_PNL','TRADING_FEE','FUNDING_FEE']);
const num=v=>v===null||v===undefined||v===''?null:Number.isFinite(Number(v))?Number(v):null;
const r6=x=>x==null?null:Math.round(x*1e6)/1e6;
const keyOf=(symbol,direction)=>`${symbol}|${direction}`;
const incomeKey=r=>[r?.incomeType,r?.symbol,r?.time,r?.income].join('|');
const qtyTolerance=qty=>Math.max(1e-12,Math.abs(qty)*1e-8);
const SETTLED=new Set(['EXCHANGE']);

export class GateManualLedger{
 /** incomeRows(since, now) -> account-book rows in the BingX income shape ({symbol, incomeType, income, time});
  * scalpRecords() -> the Gate scalp's open and closed trades ({symbol, openedAt, closedAt});
  * netRecords() -> the 급락 그물 and 처진 알트 숏 trades, open and closed: a manual trade that overlaps one is only an estimate.
  * scalpReserved() -> Map symbol -> direction of the entries the Gate scalp is checking right now (scalp_executor
  * reservedDirections). A row the position read tags 'scalp' only counts as the scalp's when the scalp holds that coin
  * and side, or, for a coin and side with no manual record yet, is entering it: a reservation alone (the scalp looking at a
  * coin for a few seconds, then MANUAL_FIRST) never freezes a manual record (ENAUSDT 2026-12-20, Sung "Ena는 수동으로만
  * 진행했는데 왜 단타까지 포함이 되는지 의문"). */
 constructor({directory=null,fileName=GATE_MANUAL_LEDGER_FILE,incomeRows=null,scalpRecords=()=>[],scalpReserved=()=>null,netRecords=()=>[],now=()=>Date.now(),log=()=>{},
  feeRate=0.0005,openReads=2,closeReads=2,settleDelayMs=20000,settleDeadlineMs=5*60000,preMs=60000,postMs=120000,resetAt=null}={}){
  Object.assign(this,{incomeRows,scalpRecords,scalpReserved,netRecords,now,log,feeRate,openReads,closeReads,settleDelayMs,settleDeadlineMs,preMs,postMs,resetAt});
  this.file=directory?path.join(directory,fileName):null;
  let saved=null;
  // An unreadable file stops the ledger from writing (the old records are left on disk as they are), never the server.
  try{saved=this.file&&fs.existsSync(this.file)?readStore(this.file):null}catch(e){log(`[GATE_MANUAL] file unreadable ${e?.code||e?.message}`);this.file=null;this.unreadable=true}
  this.store={origin:'manual',account:'GATEIO_LIVE',positions:saved?.positions||{},closed:Array.isArray(saved?.closed)?saved.closed:[],
   events:Array.isArray(saved?.events)?saved.events:[],claimed:Array.isArray(saved?.claimed)?saved.claimed:[],since:Number.isFinite(saved?.since)?saved.since:now(),
   resetAt:Number.isFinite(saved?.resetAt)?saved.resetAt:null};
  this.lastReadAt=0;this.started=false;this.candidates=new Map();this.settling=null;
  // Records closed as MIXED_WITH_SCALP only because a reservation froze them: checked again against the scalp's own
  // trades at the next settle and, when the scalp never traded the coin in that window, settled from the account book.
  for(const x of this.store.closed)if(x?.netSource==='MIXED_WITH_SCALP'&&x.mergedIntoScalp&&!x.mixRecheckedAt)x.mixRecheck=true;
  if(Number.isFinite(resetAt)&&resetAt>0&&this.store.resetAt!==resetAt){
   const keepClosed=x=>(Number(x?.openedAt??x?.closedAt)||0)>=resetAt;
   this.store.closed=this.store.closed.filter(keepClosed);
   this.store.events=this.store.events.filter(x=>(Number(x?.at)||0)>=resetAt);
   this.store.since=Math.max(Number(this.store.since)||0,resetAt);
   this.store.resetAt=resetAt;
   this.#save();
  }
 }
 #save(){
  if(!this.file)return;
  this.store.closed=this.store.closed.slice(-MAX_CLOSED);this.store.events=this.store.events.slice(-MAX_EVENTS);this.store.claimed=this.store.claimed.slice(-MAX_CLAIMED);
  try{fs.mkdirSync(path.dirname(this.file),{recursive:true});atomicWriteStore(this.file,{version:1,...this.store})}
  catch(e){this.log(`[GATE_MANUAL] save ${e?.code||e?.message}`)}
 }
 #event(type,detail={}){this.store.events.push({type,at:this.now(),...detail});this.log(`[GATE_MANUAL] ${type} ${detail.symbol||''}`.trim())}
 #scalpList(){try{const l=this.scalpRecords();return Array.isArray(l)?l.filter(Boolean):[]}catch{return []}}
 /** The trades of 급락 그물 and 처진 알트 숏 (records() of each): {id, symbol, openedAt, closedAt}. */
 #netList(){try{const l=this.netRecords();return Array.isArray(l)?l.filter(Boolean):[]}catch{return []}}
 /** Keys (symbol|direction) the scalp holds now: its open records. */
 #scalpOpenKeys(){const k=new Set();for(const c of this.#scalpList())if(c.closedAt==null&&c.symbol&&c.direction){k.add(keyOf(c.symbol,c.direction));if(c.venueSymbol)k.add(keyOf(c.venueSymbol,c.direction))}return k}
 #reserved(){try{const m=this.scalpReserved?.();return m instanceof Map?m:new Map()}catch{return new Map()}}

 /** One Gate.io position read: rows ({symbol, venueSymbol, direction, size, avg, mark, leverage, positionSide, origin})
  * and the time it was read. A read already seen (the same time or older) is ignored, so "2 reads" are 2 distinct reads. */
 observe(rows,at=this.now()){
  if(!Array.isArray(rows)||!(num(at)>this.lastReadAt))return false;
  this.lastReadAt=at;const first=!this.started;this.started=true;let changed=false;
  const manual=new Map(),scalp=new Set(),held=this.#scalpOpenKeys(),reserved=this.#reserved();
  for(const r of rows){
   if(!r?.symbol||!['LONG','SHORT'].includes(r.direction)||!(num(r.size)>0))continue;
   // 급락 그물 and 처진 알트 숏 keep their own records (gate_net_live.mjs, gate_weak_live.mjs).
   if(r.origin==='net'||r.origin==='weak')continue;
   const key=keyOf(r.symbol,r.direction);
   if(r.origin==='scalp'){
    const entering=!this.store.positions[key]&&[r.symbol,r.venueSymbol].some(sym=>sym&&reserved.get(sym)===r.direction);
    if(held.has(key)||entering){scalp.add(key);continue}
   }
   manual.set(key,r);
  }
  for(const [key,p] of Object.entries(this.store.positions)){
   const row=manual.get(key);
   if(!row&&!scalp.has(key)){
    p.missing=(p.missing||0)+1;if(p.missing===1)p.goneAt=at;changed=true;
    if(p.missing>=this.closeReads)this.#close(p,p.goneAt);
    continue;
   }
   if(p.missing){p.missing=0;delete p.goneAt;changed=true}
   p.lastSeenAt=at;
   // The Gate scalp took the same coin: the position is shared from here on, frozen at its manual size.
   if(!row){if(!p.mergedIntoScalp){p.mergedIntoScalp=at;this.#event('MANUAL_MERGED_INTO_SCALP',{symbol:p.symbol,direction:p.direction,size:p.size});changed=true}continue}
   if(p.mergedIntoScalp){
    // Frozen by mistake (the scalp never held this coin and side): back to a plain manual record.
    if(held.has(key))continue;
    this.#event('MANUAL_UNMERGED',{symbol:p.symbol,direction:p.direction,since:p.mergedIntoScalp});delete p.mergedIntoScalp;changed=true;
   }
   changed=this.#track(p,row,at)||changed;
  }
  for(const [key,row] of manual){
   if(this.store.positions[key]){this.candidates.delete(key);continue}
   if(first){this.#open(row,at,true);changed=true;continue}
   const c=this.candidates.get(key)||{seen:0,firstAt:at};c.seen++;this.candidates.set(key,c);
   if(c.seen>=this.openReads){this.candidates.delete(key);this.#open(row,c.firstAt,false);this.store.positions[key].lastSeenAt=at;changed=true}
  }
  for(const key of [...this.candidates.keys()])if(!manual.has(key))this.candidates.delete(key);
  if(changed)this.#save();
  return changed;
 }
 #open(row,at,adopted){
  const key=keyOf(row.symbol,row.direction),avg=num(row.avg),price=avg??num(row.mark)??0;
  const p={id:`${key}|${at}`,key,origin:'manual',symbol:row.symbol,venueSymbol:row.venueSymbol??row.symbol,direction:row.direction,
   hedge:row.positionSide==='LONG'||row.positionSide==='SHORT',status:'OPEN',openedAt:at,firstSeenAt:at,lastSeenAt:at,sizeSinceAt:at,
   size:row.size,qty:row.size,maxSize:row.size,firstSize:row.size,avg,firstAvg:avg,leverage:num(row.leverage),marginMode:row.marginMode??null,
   mark:num(row.mark),unrealized:num(row.unrealized),adds:0,reduces:0,realizedEstUSD:0,tradedNotionalUSD:row.size*price,
   ...(adopted?{adoptedAtStart:true}:{})};
  this.store.positions[key]=p;
  this.#event(adopted?'MANUAL_ADOPTED':'MANUAL_OPEN',{symbol:p.symbol,direction:p.direction,size:p.size,avg:p.avg,leverage:p.leverage,observedAt:at});
 }
 #track(p,row,at){
  const dir=p.direction==='LONG'?1:-1,mark=num(row.mark)??num(row.avg)??p.mark??p.avg??0,size=row.size,diff=size-p.size;
  let changed=false;
  if(Math.abs(diff)>qtyTolerance(p.size)){
   const detail={symbol:p.symbol,direction:p.direction,from:p.size,to:size,observedAt:at};
   if(diff>0){p.adds++;p.tradedNotionalUSD+=diff*mark;this.#event('MANUAL_ADD',detail)}
   else{p.reduces++;p.realizedEstUSD+=dir*(mark-(p.avg??mark))*(-diff);p.tradedNotionalUSD+=(-diff)*mark;this.#event('MANUAL_REDUCE',detail)}
   p.size=size;p.qty=size;p.maxSize=Math.max(p.maxSize,size);p.sizeSinceAt=at;changed=true;
  }
  const avg=num(row.avg);if(avg&&avg!==p.avg){p.avg=avg;changed=true}
  const lev=num(row.leverage);if(lev&&lev!==p.leverage){p.leverage=lev;changed=true}
  p.mark=num(row.mark)??p.mark;p.unrealized=num(row.unrealized);p.markAt=at;
  return changed;
 }
 /** (exit mark - avg) x size, plus the reductions' estimate, minus a taker fee on every traded notional. */
 #estimate(p){
  const dir=p.direction==='LONG'?1:-1,exit=p.mark??p.avg;
  if(!(exit>0)||!(p.avg>0))return null;
  return r6(p.realizedEstUSD+dir*(exit-p.avg)*p.size-this.feeRate*(p.tradedNotionalUSD+p.size*exit));
 }
 #close(p,closedAt){
  delete this.store.positions[p.key];
  const row={...p,status:'CLOSED',closedAt,exitMark:p.mark??null,closeReason:'MANUAL_OR_VENUE_CLOSE',estimateUSD:this.#estimate(p),netUSD:null,netSource:'PENDING'};
  delete row.missing;delete row.goneAt;
  this.store.closed.push(row);
  this.#event('MANUAL_CLOSE',{symbol:p.symbol,direction:p.direction,size:p.size,estimateUSD:row.estimateUSD});
 }
 #window(x,now){
  let start=x.openedAt-this.preMs,end=Math.min(x.closedAt+this.postMs,now);
  // A later trade on the same coin (scalp or manual) starts its own income: the window ends before it; an earlier
  // closed one has its own income before its close: the window starts after it.
  for(const m of [...this.#scalpList(),...this.#netList(),...this.store.closed,...Object.values(this.store.positions)]){
   if(m===x||m.id===x.id||m.symbol!==x.symbol)continue;
   if(num(m.openedAt)>x.closedAt)end=Math.min(end,Math.max(x.closedAt,m.openedAt-20000));
   if(num(m.closedAt)!=null&&m.closedAt<x.openedAt)start=Math.max(start,Math.min(x.openedAt,m.closedAt+1));
  }
  return {start,end};
 }
 #mixed(x,{start}){
  const live=(a0,a1,b0,b1)=>a0<=b1&&b0<=a1;
  if(x.mergedIntoScalp)return 'MIXED_WITH_SCALP';
  if(this.#scalpList().some(c=>c.symbol===x.symbol&&num(c.openedAt)!=null&&live(c.openedAt,num(c.closedAt)??Infinity,start,x.closedAt)))return 'MIXED_WITH_SCALP';
  const other=this.#netList().find(c=>c.symbol===x.symbol&&num(c.openedAt)!=null&&live(c.openedAt,num(c.closedAt)??Infinity,start,x.closedAt));
  if(other)return other.origin==='weak'?'MIXED_WITH_WEAK':'MIXED_WITH_NET';
  if([...this.store.closed,...Object.values(this.store.positions)].some(m=>m!==x&&m.id!==x.id&&m.symbol===x.symbol&&live(m.openedAt,m.closedAt??Infinity,x.openedAt,x.closedAt)))return 'MIXED_WITH_MANUAL';
  return null;
 }
 /** Settles closed records still PENDING (oldest first). One run at a time; never throws. */
 settle(){
  if(this.settling)return this.settling;
  this.settling=this.#settleAll().catch(e=>{this.log(`[GATE_MANUAL] settle ${e?.code||e?.message||e}`)}).finally(()=>{this.settling=null});
  return this.settling;
 }
 hasPending(){return this.store.closed.some(x=>x.netSource==='PENDING'||x.mixRecheck)}
 async #settleAll(){
  let rechecked=false;
  for(const x of this.store.closed){
   if(!x.mixRecheck)continue;
   delete x.mixRecheck;x.mixRecheckedAt=this.now();rechecked=true;
   const {start}=this.#window(x,this.now()),live=(a0,a1,b0,b1)=>a0<=b1&&b0<=a1;
   const scalpTraded=this.#scalpList().some(c=>c.symbol===x.symbol&&num(c.openedAt)!=null&&live(c.openedAt,num(c.closedAt)??Infinity,start,x.closedAt));
   if(scalpTraded)continue;
   this.#event('MANUAL_MIX_RECHECK',{symbol:x.symbol,direction:x.direction,from:x.netSource,estimateUSD:x.netUSD});
   x.frozenEstimateUSD=x.netUSD;delete x.mergedIntoScalp;x.netSource='PENDING';x.netUSD=null;
  }
  if(rechecked)this.#save();
  const now=this.now(),todo=this.store.closed.filter(x=>x.netSource==='PENDING'&&now>=x.closedAt+this.settleDelayMs).sort((a,b)=>a.closedAt-b.closedAt);
  let changed=false;
  for(const x of todo)if(await this.#settleOne(x,now))changed=true;
  if(changed)this.#save();
 }
 async #settleOne(x,now){
  const w=this.#window(x,now),mixed=this.#mixed(x,w);
  const done=(netSource,netUSD,extra={})=>{
   Object.assign(x,{netSource,netUSD:netUSD==null?null:r6(netUSD),settledAt:now,...extra});
   this.#event('MANUAL_SETTLED',{symbol:x.symbol,direction:x.direction,size:x.size,netSource,netUSD:x.netUSD,observedAt:x.closedAt});
   return true;
  };
  if(mixed)return done(mixed,x.estimateUSD);
  const expired=now>=x.closedAt+this.settleDeadlineMs;
  if(typeof this.incomeRows!=='function')return expired?done('ESTIMATE',x.estimateUSD,{incomeMissing:'NO_CLIENT'}):false;
  let rows;
  try{rows=await this.incomeRows(Math.max(1,w.start),Math.max(w.start+1,w.end))}
  catch(e){x.settleError=String(e?.code||e?.message||'INCOME_FAILED').slice(0,60);x.settleTries=(x.settleTries||0)+1;
   return expired?done('ESTIMATE',x.estimateUSD,{incomeMissing:x.settleError}):true}
  const claimed=new Set(this.store.claimed);
  const mine=(Array.isArray(rows)?rows:[]).filter(r=>r&&r.symbol===x.symbol&&INCOME_TYPES.has(String(r.incomeType))&&num(r.time)!=null&&r.time>=w.start&&r.time<=w.end&&!claimed.has(incomeKey(r)));
  // The close itself: a realized row after the size was last seen changing (earlier reductions are before it).
  const closing=mine.some(r=>r.incomeType==='REALIZED_PNL'&&r.time>(x.sizeSinceAt??x.openedAt)-1000);
  if(!closing){x.settleTries=(x.settleTries||0)+1;return expired?done('ESTIMATE',x.estimateUSD,{incomeMissing:'NO_CLOSE_INCOME'}):true}
  const sum=t=>mine.filter(r=>r.incomeType===t).reduce((a,r)=>a+(num(r.income)||0),0);
  const pnl=sum('REALIZED_PNL'),fee=sum('TRADING_FEE'),funding=sum('FUNDING_FEE');
  for(const r of mine)this.store.claimed.push(incomeKey(r));
  delete x.settleError;
  return done('EXCHANGE',pnl+fee+funding,{pnlUSD:r6(pnl),feeUSD:r6(fee),fundingUSD:r6(funding),incomeRows:mine.length});
 }
 /** For the Gate page: open records, the last 200 closes (newest first) and stats over the closes with a result. */
 status(){
  const pub=x=>{const {missing,goneAt,...rest}=x;return {...rest,origin:'manual'}};
  const closed=this.store.closed,withNet=closed.filter(x=>x.netUSD!=null&&Number.isFinite(Number(x.netUSD)));
  const confirmed=withNet.filter(x=>SETTLED.has(x.netSource));
  const wins=withNet.filter(x=>Number(x.netUSD)>0),losses=withNet.filter(x=>Number(x.netUSD)<0);
  const gain=wins.reduce((a,x)=>a+Number(x.netUSD),0),loss=-losses.reduce((a,x)=>a+Number(x.netUSD),0);
  return {open:Object.values(this.store.positions).map(pub),closed:closed.slice(-200).reverse().map(pub),closedTotal:closed.length,
   pending:closed.filter(x=>x.netSource==='PENDING').length,settled:withNet.length,confirmed:confirmed.length,estimated:withNet.length-confirmed.length,
   wins:wins.length,losses:losses.length,winRatePct:withNet.length?Math.round(wins.length/withNet.length*1000)/10:null,
   profitFactor:loss>0?Math.round(gain/loss*100)/100:null,netUSD:r6(withNet.reduce((a,x)=>a+Number(x.netUSD),0)),
   confirmedNetUSD:r6(confirmed.reduce((a,x)=>a+Number(x.netUSD),0)),since:this.store.since};
 }
}
