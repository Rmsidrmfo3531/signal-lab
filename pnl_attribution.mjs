// Fee-inclusive results and their owner on the BingX real account (user 2026-11-30 "진행": show the result after fees).
//
//  - tradeNet(x): one closed (or open) ledger trade as the user reads it: net = realized + fees + funding (fees and
//    funding negative). A trade settled by the exchange (EXCHANGE income, EXCHANGE_FILLS fills, EXCHANGE_RECONCILE
//    income) keeps the exchange's own numbers; an estimate subtracts an estimated fee (traded notional x the taker /
//    maker rate the ledger assumed) and says so (estimated:true).
//  - ownerOf(x): copy / manual. A copy-ledger record linked to a manual position (manualLinked, user 2026-11-26 ratio
//    follow) holds the user's own manual quantity (the copy never placed the entry), so it counts as manual.
//  - attributeIncome / periodSummary: every BingX income row (REALIZED_PNL, TRADING_FEE, FUNDING_FEE) of a period is
//    given to the ledger trade whose time window holds it (copy, manual, mixed when both own the lane) or left
//    unattributed. The sides add up to the exchange total exactly; the rest is shown, never hidden.
//  - reconcileMissing: income rows that no ledger trade covers (after the ledgers started) grouped into manual trades
//    marked source EXCHANGE_RECONCILE, so the history is complete (read-only: built from GET income rows only).
// Pure functions, no I/O.
import {createHash} from 'node:crypto';

export const FEE_RATES=Object.freeze({taker:0.0005,maker:0.0002}); // BingX USDT-M perpetual standard tier
export const PNL_TYPES=new Set(['REALIZED_PNL','TRADING_FEE','FUNDING_FEE']);
export const SETTLED_SOURCES=new Set(['EXCHANGE','EXCHANGE_FILLS','EXCHANGE_RECONCILE']);
const PRE_MS=60000,POST_MS=120000;
const fin=v=>v!==null&&v!==undefined&&String(v).trim()!==''&&Number.isFinite(Number(v));
const num=v=>fin(v)?Number(v):null;
const r4=x=>x==null?null:Math.round(x*1e4)/1e4;
const pos=v=>fin(v)&&Number(v)>0?Number(v):null;
/** BTW-USDT, BTWUSDT and btw-usdt are the same contract. */
export const symbolKey=s=>String(s||'').replace(/[-_/]/g,'').toUpperCase();
const venueKeyOf=x=>symbolKey(x?.venueSymbol||x?.symbol);

/** 'manual' for the manual ledger, its reconciled rows and a copy record linked to a manual position; else 'copy'. */
export function ownerOf(x,origin=null){
 if(x?.origin==='manual'||origin==='manual'||x?.manualLinked===true)return 'manual';
 if(x?.origin==='scalp'||origin==='scalp')return 'scalp';
 return 'copy';
}

/** Traded notional of a ledger record (entries + exit), for an estimated fee. null when it cannot be told. */
function tradedNotional(x){
 if(pos(x?.tradedNotionalUSD)){const exit=pos(x.exitMark)??pos(x.mark)??pos(x.avg),size=num(x.size)??0;return x.tradedNotionalUSD+(exit?size*exit:0)}
 const steps=Array.isArray(x?.steps)?x.steps:[];let qty=0,entry=0;
 for(const s of steps){
  const q=pos(s?.qty);if(!q)continue;
  if(['OPEN','ADD','ADOPTED','MANUAL_LINKED'].includes(s.kind)){qty+=q;entry+=q*(pos(s.avg)??pos(x.avg)??0)}
 }
 if(!(qty>0)){const q=pos(x?.maxSize)??pos(x?.qty)??pos(x?.size),a=pos(x?.avg);if(!q||!a)return null;qty=q;entry=q*a}
 const exit=pos(x?.exitMark)??pos(x?.mark)??pos(x?.avg);
 return entry+(exit?qty*exit:entry);
}

/** One trade's result after fees: {netUSD, grossUSD, feeUSD, fundingUSD, estimated, feeEstimated, feeRate, source}.
 * netUSD null while the result is unknown (PENDING / UNKNOWN). */
export function tradeNet(x,{rates=FEE_RATES}={}){
 const source=x?.netSource??null,net=num(x?.netUSD);
 const blank={netUSD:null,grossUSD:null,feeUSD:null,fundingUSD:null,estimated:false,feeEstimated:false,feeRate:null,source};
 if(!x||source==='PENDING'||source==='UNKNOWN'||net===null)return blank;
 if(SETTLED_SOURCES.has(source)){
  const fee=num(x.feeUSD)??num(x.realized?.feeUSD),funding=num(x.fundingUSD)??num(x.realized?.fundingUSD)??0,pnl=num(x.pnlUSD)??num(x.realized?.pnlUSD);
  const gross=pnl??(fee!==null?net-fee-funding:null);
  return {netUSD:r4(net),grossUSD:r4(gross),feeUSD:r4(fee),fundingUSD:r4(funding),estimated:false,feeEstimated:false,feeRate:null,source};
 }
 // Manual ESTIMATE / MIXED_*: the ledger's estimate already took a taker fee on every traded notional.
 const rate=num(x.feeRate)??rates.taker;
 const notional=tradedNotional(x);
 const feeEst=notional!=null?-notional*rate:null;
 // Copy ESTIMATE_BEFORE_FEES (venue unrealized just before the close): fees are subtracted here.
 if(source==='ESTIMATE_BEFORE_FEES')
  return {netUSD:r4(feeEst!=null?net+feeEst:net),grossUSD:r4(net),feeUSD:r4(feeEst),fundingUSD:null,estimated:true,feeEstimated:feeEst!=null,feeRate:rate,source};
 if(x.origin==='manual'||x.estimateUSD!=null&&['ESTIMATE','MIXED_WITH_COPY','MIXED_WITH_MANUAL'].includes(source))
  return {netUSD:r4(net),grossUSD:r4(feeEst!=null?net-feeEst:null),feeUSD:r4(feeEst),fundingUSD:null,estimated:true,feeEstimated:feeEst!=null,feeRate:rate,source};
 // Any other estimate (e.g. the scalp ledger's ESTIMATE): its own net, which already holds its fee figure.
 const fee=num(x.feeUSD)??num(x.realized?.feeUSD);
 return {netUSD:r4(net),grossUSD:r4(fee!=null?net-fee:null),feeUSD:r4(fee),fundingUSD:null,estimated:true,feeEstimated:false,feeRate:null,source};
}

/** A copy record whose lane also held manual quantity (merged one-way, or a manual part seen on the lane). */
const laneShared=x=>x?.manualLinked!==true&&(pos(x?.manualQtyMax)!=null||pos(x?.manualQty)!=null||Boolean(x?.mergedIntoCopy)||
 ['MIXED_WITH_COPY','MIXED_WITH_MANUAL'].includes(x?.netSource));

/** The time window (and owner) of one ledger trade; an open one runs to now. */
function windowOf(x,origin,now){
 const opened=Math.min(...[num(x?.openedAt),num(x?.createdAt),x?.manualLinked?num(x?.manualOpenedAt):null].filter(v=>v!=null&&v>0));
 if(!Number.isFinite(opened))return null;
 const closed=num(x?.closedAt)??now;
 return {key:venueKeyOf(x),owner:ownerOf(x,origin),opened,closed,start:opened-PRE_MS,end:closed+POST_MS,shared:laneShared(x),trade:x,open:num(x?.closedAt)==null};
}

/** Income rows (any shape BingX returns) -> {key, symbol, type, income, time, id}; trading types only. */
export function normalizeIncome(rows){
 const out=[];
 for(const r of Array.isArray(rows)?rows:[]){
  const type=String(r?.incomeType??r?.type??''),income=num(r?.income),time=num(r?.time);
  if(!PNL_TYPES.has(type)||income===null||time===null)continue;
  // The same key manual_ledger.mjs claims income rows by (tranId, else tradeId, else the row itself).
  const nonEmpty=v=>v!==null&&v!==undefined&&String(v).trim()!==''?String(v).trim():null;
  const id=nonEmpty(r.tranId)??nonEmpty(r.tradeId)??[r.incomeType,r.symbol,r.time,r.income].join('|');
  out.push({symbol:String(r.symbol||''),key:symbolKey(r.symbol),type,income,time,id});
 }
 return out.sort((a,b)=>a.time-b.time);
}

/** Every ledger window by contract. trades: [{list, origin}] (closed and open records alike). A copy close archived from
 * the history (copy_executor ARCHIVE_COPY_CLOSES, "kept in the ledger for trade attribution") still holds its income:
 * left out, its rows would read as no ledger's and could be rebuilt as manual trades (review 2026-11-30). */
export function ledgerWindows(groups,now=Date.now()){
 const by=new Map();
 for(const {list,origin} of groups||[])for(const x of Array.isArray(list)?list:[]){
  if(!x||x.test===true)continue;
  const w=windowOf(x,origin,now);if(!w||!w.key)continue;
  if(!by.has(w.key))by.set(w.key,[]);by.get(w.key).push(w);
 }
 return by;
}

/** Owner of one income row: 'copy' | 'manual' | 'scalp' | 'mixed' | null (no ledger trade holds it). */
export function ownerOfRow(row,windows){
 const list=(windows.get(row.key)||[]).filter(w=>row.time>=w.start&&row.time<=w.end);
 if(!list.length)return {owner:null};
 // The padding of one trade may reach into the next one: a window that holds the row strictly wins.
 const strict=list.filter(w=>row.time>=w.opened-5000&&row.time<=w.closed+5000);
 const pick=strict.length?strict:list;
 const owners=new Set(pick.map(w=>w.owner));
 if(owners.size>1||pick.some(w=>w.shared))return {owner:'mixed',windows:pick};
 return {owner:[...owners][0],windows:pick};
}

const emptySide=()=>({netUSD:0,pnlUSD:0,feeUSD:0,fundingUSD:0,rows:0});
function addRow(side,row){
 side.netUSD+=row.income;side.rows++;
 if(row.type==='REALIZED_PNL')side.pnlUSD+=row.income;else if(row.type==='TRADING_FEE')side.feeUSD+=row.income;else side.fundingUSD+=row.income;
}
const roundSide=s=>({netUSD:r4(s.netUSD),pnlUSD:r4(s.pnlUSD),feeUSD:r4(s.feeUSD),fundingUSD:r4(s.fundingUSD),rows:s.rows,
 ...(s.reasons?{reasons:Object.fromEntries(Object.entries(s.reasons).map(([k,v])=>[k,r4(v)]))}:{}),
 ...(s.openRealizedUSD!=null?{openRealizedUSD:r4(s.openRealizedUSD)}:{}),...(s.trades!=null?{trades:s.trades}:{})});

/** Income of [from, to] split by owner. coverageStart: rows before it are 'BEFORE_LEDGER' (the ledgers did not
 * exist yet), not 'NO_LEDGER'. The sides always add up to exchange (the total of every row). */
export function attributeIncome(rows,{groups=[],from=-Infinity,to=Infinity,now=Date.now(),coverageStart=null}={}){
 const windows=ledgerWindows(groups,now),list=normalizeIncome(rows).filter(r=>r.time>=from&&r.time<=to);
 const sides={exchange:emptySide(),copy:emptySide(),manual:emptySide(),scalp:emptySide(),mixed:emptySide(),unattributed:{...emptySide(),reasons:{}}};
 sides.manual.openRealizedUSD=0;
 for(const row of list){
  addRow(sides.exchange,row);
  const {owner,windows:hit}=ownerOfRow(row,windows);
  if(owner){addRow(sides[owner],row);if(owner==='manual'&&hit?.every(w=>w.open))sides.manual.openRealizedUSD+=row.income;continue}
  const reason=coverageStart!=null&&row.time<coverageStart?'BEFORE_LEDGER':'NO_LEDGER';
  addRow(sides.unattributed,row);sides.unattributed.reasons[reason]=(sides.unattributed.reasons[reason]||0)+row.income;
 }
 return Object.fromEntries(Object.entries(sides).map(([k,v])=>[k,roundSide(v)]));
}

/** Closed ledger trades in [from, to] by owner: count, fee-inclusive net, fees, estimated count (the ledgers' view). */
export function ledgerPeriod(groups,{from=-Infinity,to=Infinity}={}){
 const out={copy:{trades:0,netUSD:0,feeUSD:0,estimated:0},manual:{trades:0,netUSD:0,feeUSD:0,estimated:0,linked:0},scalp:{trades:0,netUSD:0,feeUSD:0,estimated:0}};
 for(const {list,origin} of groups||[])for(const x of Array.isArray(list)?list:[]){
  if(!x||x.archivedFromHistory||x.test===true||!(num(x.closedAt)>=from&&num(x.closedAt)<=to))continue;
  const v=tradeNet(x);if(v.netUSD==null)continue;
  const o=out[ownerOf(x,origin)];o.trades++;o.netUSD+=v.netUSD;o.feeUSD+=v.feeUSD??0;if(v.estimated)o.estimated++;
  if(x.manualLinked===true&&o.linked!=null)o.linked++;
 }
 for(const o of Object.values(out)){o.netUSD=r4(o.netUSD);o.feeUSD=r4(o.feeUSD)}
 return out;
}

/** From when the ledgers still hold every trade (review 2026-11-30): income before it cannot be told apart
 * (BEFORE_LEDGER) and is never rebuilt as a manual trade. ledgers: [{start, closed, cap}]; start: when that ledger began
 * (null: no bound from it). A ledger keeping only its last `cap` closes (copy 2000, manual 1000, scalp 300) has dropped
 * its oldest once full, and a dropped trade's income ends by the earliest close still kept (+2 min of closing rows):
 * without this its income would read as no ledger's and come back as a manual trade. null when nothing bounds it. */
export function coverageStart(ledgers){
 let t=-Infinity;
 for(const {start=null,closed=[],cap=null} of ledgers||[]){
  if(fin(start))t=Math.max(t,Number(start));
  const list=Array.isArray(closed)?closed:[];
  if(cap>0&&list.length>=cap){
   let first=Infinity;for(const x of list){const c=num(x?.closedAt);if(c!=null&&c>0&&c<first)first=c}
   if(Number.isFinite(first))t=Math.max(t,first+POST_MS);
  }
 }
 return Number.isFinite(t)?t:null;
}

const KST=9*3600000,DAY=86400000;
/** The period card: since `since` (e.g. 2026-11-14 KST) and the last 7 days (KST midnight 6 days ago -> now). */
export function periodSummary({rows,groups,now=Date.now(),since,coverageStart=null,incomeAt=null,incomeSince=null}){
 const kstMidnight=t=>Math.floor((t+KST)/DAY)*DAY-KST;
 const periods=[{key:'since',label:`${new Date(since+KST).toISOString().slice(5,10).replace('-','/')} 이후`,from:since},
  {key:'7d',label:'최근 7일',from:Math.max(since,kstMidnight(now)-6*DAY)}];
 const covered=incomeSince==null||incomeSince<=since;
 return {at:now,incomeAt,complete:covered,periods:periods.map(p=>{
  const income=attributeIncome(rows,{groups,from:p.from,to:now,now,coverageStart});
  const sum=['copy','manual','scalp','mixed','unattributed'].reduce((t,k)=>t+income[k].netUSD,0);
  return {...p,to:now,...income,ledger:ledgerPeriod(groups,{from:p.from,to:now}),reconciles:Math.abs(sum-income.exchange.netUSD)<0.01};
 })};
}

/** Manual trades for income no ledger trade covers. Per contract, uncovered REALIZED_PNL rows closer than gapMs form one
 * trade; the uncovered fee / funding rows since the previous one (and up to 2 minutes after it) join it. Rows newer than
 * settleMs (a ledger may still settle them) and rows before coverageStart are left alone.
 * Review 2026-11-30: a rebuilt trade never spans another ledger trade of the contract (a stray fee row before it would
 * otherwise stretch it over that trade and turn its income 'mixed'), and a trade is rebuilt only once no later close
 * (gapMs) or closing fee (2 min) can still join it past the settleMs line (else it misses rows, or splits in two). */
export function reconcileMissing(rows,{groups=[],now=Date.now(),coverageStart=null,gapMs=30*60000,settleMs=10*60000}={}){
 const windows=ledgerWindows(groups,now);
 const free=normalizeIncome(rows).filter(r=>r.time<=now-settleMs&&(coverageStart==null||r.time>=coverageStart)&&!ownerOfRow(r,windows).owner);
 const bySym=new Map();for(const r of free){if(!bySym.has(r.key))bySym.set(r.key,[]);bySym.get(r.key).push(r)}
 const out=[];
 for(const [key,list] of bySym){
  const realized=list.filter(r=>r.type==='REALIZED_PNL');if(!realized.length)continue;
  const ws=windows.get(key)||[],between=(a,b)=>ws.some(w=>w.start>a&&w.start<b);
  const clusters=[];for(const r of realized){const last=clusters.at(-1);if(last&&r.time-last.at(-1).time<=gapMs&&!between(last.at(-1).time,r.time))last.push(r);else clusters.push([r])}
  let prevEnd=-Infinity;
  for(const c of clusters){
   const end=c.at(-1).time+POST_MS;
   if(c.at(-1).time+Math.max(gapMs,POST_MS)>now-settleMs)break;
   const from=Math.max(prevEnd,...ws.filter(w=>w.end<c[0].time).map(w=>w.end));
   const part=list.filter(r=>r.time>from&&r.time<=end&&(r.type!=='REALIZED_PNL'||c.includes(r)));
   prevEnd=end;
   const sum=t=>part.filter(r=>r.type===t).reduce((a,r)=>a+r.income,0);
   const pnl=sum('REALIZED_PNL'),fee=sum('TRADING_FEE'),funding=sum('FUNDING_FEE');
   const ids=part.map(r=>r.id);
   out.push({id:'reconcile:'+createHash('sha256').update(ids.join('|')).digest('hex').slice(0,24),origin:'manual',status:'CLOSED',
    source:'EXCHANGE_RECONCILE',netSource:'EXCHANGE_RECONCILE',closeReason:'EXCHANGE_RECONCILE',
    symbol:symbolKey(part[0].symbol),venueSymbol:part[0].symbol,direction:null,
    openedAt:part[0].time,closedAt:c.at(-1).time,closes:c.length,incomeRows:part.length,
    pnlUSD:r4(pnl),feeUSD:r4(fee),fundingUSD:r4(funding),netUSD:r4(pnl+fee+funding),incomeIds:ids});
  }
 }
 return out.sort((a,b)=>a.closedAt-b.closedAt);
}

/** Text for one result: "−$12.34" with the gross / fee detail ("총 +$3.00 · 수수료 −$1.20"), and 추정 when estimated. */
export function netDetailText(v,{money=x=>`${x>=0?'+':'−'}$${Math.abs(x).toFixed(2)}`}={}){
 if(!v||v.netUSD==null)return null;
 const parts=[];
 if(v.grossUSD!=null)parts.push(`총 ${money(v.grossUSD)}`);
 if(v.feeUSD!=null)parts.push(`수수료 ${v.feeEstimated?'추정 ':''}${money(v.feeUSD)}`);
 if(v.fundingUSD)parts.push(`펀딩 ${money(v.fundingUSD)}`);
 return {net:`${v.estimated?'추정 ':''}${money(v.netUSD)}`,detail:parts.join(' · ')};
}
