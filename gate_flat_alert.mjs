// Gate.io 포지션 모두 종료 알림 (user 2026-12-18 "포지션 모두 종료되면 텔레그램 알림에 누적 실현, 오늘 실현, 매매 횟수로
// 알림주고 원화도 표시해줘", 19:15 "환율은 안보여줘도 될 것 같아", 19:16 "진행"): when the Gate.io real account goes from one or
// more positions to none, one message with the realized result since the history reset (누적) and of today (KST, from the
// reset when it is today), each with its trade count and an approximate won figure.
//
// Display only: these helpers read the scalp and manual ledgers' closed trades as they are and never read or change a
// position, an order or anything the scalp decides with. The state machine that decides when to send lives in
// AccountAlerts.checkAllClosed (account_alerts.mjs).
import {SETTLED_SOURCES} from './pnl_attribution.mjs';

const KST_MS=9*3600000;
/** The longest the alert waits for the last closes to settle (scalp / manual ledger) before it goes with estimates.
 * 4 min (user 2026-12-18 20:07 KST "4분으로 하고"): the scalp's first account-book settle is 150 s after its close
 * (scalp_executor.mjs SETTLE_DELAY_MS) at its next check (every 60 s with nothing open), the manual ledger's every 15 s;
 * the wait is re-checked on each successful position read (~5 s, server.mjs readGatePositions), so a settled figure is
 * sent as soon as it is in, and only past 4 min does the alert go with estimates. Stays well under GATE_FLAT_STALE_MS. */
export const GATE_FLAT_SETTLE_WAIT_MS=4*60000;
/** A saved "positions were open" older than this is not turned into an alert (a server that was down for long). */
export const GATE_FLAT_STALE_MS=30*60000;
/** Closes this long before the last read that still saw a position count as "the last closes" waited for. */
export const GATE_FLAT_RECENT_MS=5*60000;
/** The scalp stops retrying its account-book settle after this many tries (scalp_executor.mjs SETTLE_TRIES). */
const SCALP_SETTLE_TRIES=4;

const num=v=>v===null||v===undefined||String(v).trim()===''||!Number.isFinite(Number(v))?null:Number(v);
const r2=v=>Math.round(v*100)/100;

/**
 * The closed trades of the Gate.io real account in one shape: {owner:'scalp'|'manual', closedAt, netUSD, final}.
 * netUSD: the ledger's net after fees (settled by Gate's account book, or the ledger's estimate); a manual close still
 * PENDING uses its estimate. final: no settle still to come (account book settled, or the ledger has stopped trying and
 * keeps its estimate). scalpJournal = the scalp's journal rows (final results); scalpClosed = its closed records, of which
 * those not yet journaled are taken (the same split as ScalpExecutor.stats(), so nothing is counted twice).
 */
export function gateFlatTrades({scalpJournal=[],scalpClosed=[],manualClosed=[]}={}){
 const out=[];
 for(const x of Array.isArray(scalpJournal)?scalpJournal:[]){
  const at=num(x?.closedAt);if(at==null)continue;
  out.push({owner:'scalp',closedAt:at,netUSD:num(x?.netUSD),final:true});
 }
 for(const x of Array.isArray(scalpClosed)?scalpClosed:[]){
  if(x?.journaled)continue;
  const at=num(x?.closedAt);if(at==null)continue;
  const final=Boolean(x?.realized)||SETTLED_SOURCES.has(x?.netSource)||Boolean(x?.otherSideSeen)||Boolean(x?.manualSeen)||(Number(x?.settleTries)||0)>=SCALP_SETTLE_TRIES;
  out.push({owner:'scalp',closedAt:at,netUSD:num(x?.netUSD),final});
 }
 for(const x of Array.isArray(manualClosed)?manualClosed:[]){
  const at=num(x?.closedAt);if(at==null)continue;
  const pending=x?.netSource==='PENDING'||x?.netSource==null;
  out.push({owner:'manual',closedAt:at,netUSD:pending?num(x?.estimateUSD):num(x?.netUSD),final:!pending});
 }
 return out;
}

export const kstDayStart=t=>Math.floor((Number(t)+KST_MS)/86400000)*86400000-KST_MS;

/**
 * 누적 = every close at or after resetAt (GATE_LIVE_HISTORY_RESET_AT, 2026-12-18 13:00 KST by default); 오늘 = closes from
 * today's 00:00 KST, and from resetAt when that is later. count = trades (scalp + manual); netUSD = their sum (a trade
 * without any figure counts as a trade and adds nothing: unknown). waitingFrom: a close at or after it that is not final
 * marks its line as still settling.
 */
export function summarizeGateRealized(trades,{now,resetAt=null,waitingFrom=null}={}){
 const cut=num(resetAt)??-Infinity,dayFrom=Math.max(kstDayStart(now),cut);
 const sum=from=>{
  const list=(Array.isArray(trades)?trades:[]).filter(t=>t.closedAt>=from&&t.closedAt<=now);
  const netUSD=r2(list.reduce((a,t)=>a+(t.netUSD??0),0));
  const settling=waitingFrom!=null&&list.some(t=>!t.final&&t.closedAt>=waitingFrom);
  return {netUSD:Object.is(netUSD,-0)?0:netUSD,count:list.length,unknown:list.filter(t=>t.netUSD==null).length,settling};
 };
 return {total:sum(cut),today:sum(dayFrom),dayFrom};
}

/** A USD/KRW rate that can be trusted (the same bounds as gate_paper.mjs fetchKrwPerUsd), else null. */
export const validKrwRate=rate=>{const n=num(rate);return n!=null&&n>500&&n<5000?n:null};

/**
 * The won figure, rounded to 1,000 won: the rate is the latest minute or daily rate (gate_paper.mjs), which can differ from
 * the rate of the moment each trade closed by several won per dollar, so the last three digits are not meaningful; the
 * line says 약 (about). null when there is no usable rate.
 */
export function krwApprox(usd,rate){
 const r=validKrwRate(rate),v=num(usd);
 if(r==null||v==null)return null;
 const k=Math.round(v*r/1000)*1000;
 return Object.is(k,-0)?0:k;
}

const fmtSigned=v=>`${v>=0?'+':'−'}$${Math.abs(v).toFixed(2)}`;
const fmtKrw=k=>`${k>0?'+':k<0?'−':''}₩${Math.abs(k).toLocaleString('en-US')}`;
export const GATE_FLAT_SETTLING_NOTE=' (정산 대기 포함)';

/** The message (HTML, like the 💼 summary). Without a rate the won brackets are left out; the rate itself is not shown. */
export function formatGateFlatAlert({total,today,krwPerUsd=null}){
 const line=(label,s)=>{
  const k=krwApprox(s.netUSD,krwPerUsd);
  return `${label} <b>${fmtSigned(s.netUSD)}</b>${k==null?'':` (약 ${fmtKrw(k)})`} · ${s.count}건${s.settling?GATE_FLAT_SETTLING_NOTE:''}`;
 };
 return ['✅ <b>포지션 모두 종료</b>',line('누적 실현',total),line('오늘 실현',today)].join('\n');
}
