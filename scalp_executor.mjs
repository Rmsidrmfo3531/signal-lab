import {pilotRisk,pilotQuote,bookImpact} from './gate_pilot.mjs';
import {currentPreference,changePreference,entryDirectionSkip} from './gate_direction.mjs';
import {BOX_RETEST,BOX_SIGNAL_MAX_AGE,BOX_HOLD_HOURS,BOX_HOUR,BOX_RISK_PCT,BOX_LEVERAGE,BOX_MAX_OPEN,BOX_MIN_NET_RR} from './box_retest.mjs';
// 되돌림 단타 (5m "급락 후 반등" LONG and, user 2026-11-16 16:58, "급등 후 되돌림" SHORT) on the BingX TESTNET only
// (user 2026-11-14 22:29, start 2026-11-16).
// Its own ledger (scalp-store.json), strategy tag SCALP_REVERSAL, never mixed into the signal strategy.
//
//  - Detection = scalp_reversal.mjs on the 60 last CLOSED 5m candles (BingX public klines), settings
//    SCALP_EXEC_SETTINGS (move 5 %, 38.2/50/61.8 % targets, stop 0.25 ATR, climax 3x), both sides with the same
//    settings (SCALP_EXEC_SIDES=LONG,SHORT turns one off), 4H trend filter (no rebound LONG in a 4H downtrend,
//    no fade SHORT in a 4H uptrend) and TP1 net-of-costs >= 1R, as backtestScalp. Every price, side and PnL
//    below goes through dir (+1 LONG / -1 SHORT); stops are rounded away from the entry, targets toward it.
//  - Entry right after the close (= the backtest's next-candle open): market, with the stop attached,
//    only when the BingX price is still within maxDriftPct / maxDriftAtr of the planned entry.
//  - Exits as simulateTrade: reduce-only take-profits 40/35/25 % at the targets (parts below the venue
//    minimum merged into the earlier target), stop to the entry price after TP1, market close at
//    entry + maxHoldMs (2 h).
//  - Size: equity x riskPct (0.5 %) at the stop, margin capped; no position-count cap by default on testnet (user 2026-11-16; SCALP_MAX_OPEN>0 sets one), one per symbol,
//    none on a symbol the signal strategy or copy holds on the same account.
//  - LIVE is refused: the mode is OFF or TESTNET, and the client must be a TESTNET client. Starts disarmed.
//  - 매물대 반전 (user 2026-11-17 23:12 "1번 진행", backtest candidate B): when the 5 % rule finds nothing on a closed
//    candle, the same detection at 2.5 % whose extreme lies in or within 0.3 % of a 4H / 1D volume zone (backtest.mjs
//    zoneBook / zoneTouches / zoneTagFields, zones from candles closed before the move window) is traded with every other
//    rule unchanged (kind ZONE_REVERSAL; the 5 % ones are MOVE_REVERSAL). SCALP_ZONE_SIGNALS=off turns it off.
//  - Shared kill switch: no new entries. Daily loss limit (3 % of equity, realized today + open) disarms; with the shared
//    TESTNET budget (testnet_budget.mjs) the limit is TESTNET_DAILY_LOSS_PCT over both strategies and only blocks entries.
//  - 급변 알림 (user 2026-11-24 08:47 "@ggangalt2_bot ... 바로 매매 진행이 가능할까", pumpAlert): a crimepump 공습경보
//    (pump_alert.mjs) makes that coin a candidate at once and at each 5m close for PUMP_WATCH_MIN: DOWN -> LONG bounce,
//    UP -> SHORT fade. Only the move-size rule (minMovePct) counts as met by the alert; every other rule above (listing,
//    detection, score, BTC guard, budget, sizing, maker entry, exits) is unchanged. Trades carry trigger 'PUMP_ALERT'.
//    SCALP_PUMP_ALERTS=off turns it off; TESTNET only like everything here.
//  - 알림 역매매·단기 (PUMP_FADE_QUICK, user-approved 2026-12-01; trigger 'PUMP_FADE_QUICK', management 'PUMP_QUICK'): the
//    same alert, a short fade measured on pump-alerts.json (fade net after costs +0.84 % at 5 min, −0.48 % at 60 min):
//    market entry against the alert right away, fixed small margin, no adds, a fixed stop and one take-profit order on
//    the venue, a market close after PUMP_QUICK_DEFAULTS.holdMin. TESTNET only and on by default there
//    (SCALP_PUMP_QUICK=off turns it off); the real-account scalp config forces it off and the executor refuses it on any
//    other mode or client. Its trades are counted apart (stats().pumpQuick, pumpQuickReadinessRows()), never in the
//    scalp / TRADER_LADDER figures or readiness rows.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {atomicWriteStore,readStore} from './persistence.mjs';
import {roundDecimalToStep} from './decimal_grid.mjs';
import {scalpReasonKo} from './scalp_telegram.mjs';
import {livePositionView} from './live_overview.mjs';
import {evaluateScalpOrderflowBoost,evaluateScalpSqueezeGuard} from './orderflow.mjs';
import {evaluateWhaleCvdBonus,whaleCvdRecord,whaleCvdSummaryKo,whaleScaleMode,WHALE_CVD_DEFAULTS} from './whale_cvd.mjs';
import {buildWhaleZones,evaluateWhaleZoneBonus,whaleZoneRecord,whaleZoneSummaryKo,whaleWindowSnapshot,whaleLadderZones,whaleSplitOf,whaleSnapshotUsable,whaleZoneLookbackMs,whaleZoneBinPct,whaleZoneNearPct,WHALE_SPLIT_KEYS,WHALE_ZONE_DEFAULTS,WHALE_ZONE_RULE} from './whale_zones.mjs';
import {waitForFlat} from './live_orders.mjs';
import {classifyKlineRows} from './kline_stream.mjs';
import {venueRows,normalizeVenuePosition,scalpEntryMeta} from './venue_positions.mjs';
import {appendJsonl,readJsonl,tailJsonl,candleShape,trackExcursion,journalLine,scalpMargin,signalsPath,SCALP_JOURNAL_FILE,SCALP_SIGNALS_FILE,SIGNALS_MAX_BYTES,scalpLatencyTrace} from './scalp_journal.mjs';
import {readPositionMode,leverageSideFor,positionSideFor,forMode,positionRow,orderOnSide,otherSideAmount} from './bingx_position_mode.mjs';
import {detectScalpReversal,buildScalpPlan,SCALP_DEFAULTS,SCALP_TIMEFRAMES,fourHourTrend,trendAllows,scoreScalpSetup,scalpScoreGrade,parseScalpScoreTiers,SCALP_SCORE_DEFAULTS,SCALP_SCORE_TIERS,SCALP_SCORE_TIER_MULTS,SCALP_GRADES} from './scalp_reversal.mjs';
export {SCALP_SCORE_TIERS,SCALP_SCORE_TIER_MULTS,parseScalpScoreTiers} from './scalp_reversal.mjs';
import {closedScalpBars,observeScalpStructure,WYCKOFF_CANDLES,WYCKOFF_INTERVAL_MS} from './scalp_wyckoff.mjs';
import {vsaStatus} from './scalp_vsa.mjs';
import {aiLensHigherTimeframe,aiLensRiskMap,aiLensStatus,LENS_HIGHER_INTERVAL_MS} from './scalp_ai_lens.mjs';
import {zoneBook,zoneTouches,zoneTagFields,zoneSpanMs,ZONE_PROFILES,ZONE_TOUCH_PCT} from './backtest.mjs';
import {placeMakerThenMarket,makerLimitPrice,makerChildIds} from './maker_order.mjs';
import {SCALP_MANAGEMENTS,TRADER_LADDER,scalpManagementOf,atrPct,ladderSpacing,planLadder,ladderZoneBoost,ladderReserve,strongZones,ladderNextAdd,ladderTpPrice,ladderPlannedAdds,shouldDelayLadderAdd,ladderHoldDeadline} from './scalp_ladder.mjs';
import {TWO_PCT_DEFAULTS,TWO_PCT_INTERVAL,TWO_PCT_INTERVAL_MS,detectTwoPctSetup} from './two_pct_strategy.mjs';

export const SCALP_EXEC_STRATEGY='SCALP_REVERSAL';
export const SCALP_EXEC_MODES=Object.freeze(['OFF','TESTNET']);
// 40-coin BingX 5m Train/OOS backtest (B7): relax hard pre-filters (vol 2x, RSI 30/70, wick 35%, retrace 35%, ATR 3x)
// so high-scoring (>=65) reversals are filtered by the 100-point score gate instead of being hard-dropped (2.2x trades, +73% net, Ret/MDD 9.44).
export const SCALP_EXEC_SETTINGS=Object.freeze({minMovePct:3.5,minMoveAtr:3,retracements:Object.freeze([.382,.5,.618]),stopAtr:.25,climaxVolume:2,rsiExtreme:30,wickShare:.35,maxRetracedBeforeEntry:.35});
// The backtest's cost assumptions (backtest.mjs BACKTEST_COSTS), the venue's taker fee when higher.
// Signal kinds (journal, screen badge, report): the 3.5 % move rule, and candidate B at a 4H / 1D volume zone.
export const SCALP_KINDS=Object.freeze({MOVE:'MOVE_REVERSAL',ZONE:'ZONE_REVERSAL',SWEEP:'SWEEP_DIV'});
// Candidate B as in backtestScalp: zoneMinMovePct = the 5m default (2.5 %), touch within ZONE_TOUCH_PCT (0.3 %).
export const SCALP_ZONE_MIN_MOVE_PCT=SCALP_TIMEFRAMES['5m'].minMovePct;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export const SCALP_EXEC_COSTS=Object.freeze({takerRate:.0006,makerRate:.0002,slippageBps:2,spreadBps:1,fundingRate:.0001,assumption:'EXPLICIT_PAPER_ASSUMPTIONS'});
export const SCALP_SCALE_IN=Object.freeze({version:1,windowBars:6,near:.5,far:.75});
export const SCALP_REPEAT_SCALE_IN=Object.freeze({
 version:2,
 stepR:1.0,
 stepRs:Object.freeze([1.0,1.5,3.0,4.5]),
 qtyMultipliers:Object.freeze([0.75,0.75,1.0,1.25]),
 maxAdds:4,
 slippagePct:0.35,
 retrySlippagePct:0.80,
 minStepPct:1.2,
 maxStepPct:3.0,
 retryDelayMs:15000,
 minPartialRemainRatio:0.25,
 dustRatio:0.05,
});
const SCREEN_CLOSED=100,I5=SCALP_TIMEFRAMES['5m'].intervalMs,FRACTIONS=[.4,.35,.25],MAX_CLOSED=300,MAX_EVENTS=200,MAX_SKIPS=60,MAX_KEYS=500,SETTLE_DELAY_MS=150000,SETTLE_TRIES=4;
export const SCALP_MAX_CLOSED=MAX_CLOSED; // closes kept on file (pnl_attribution coverageStart)
// 취소 대기 (review 2026-12-01): a closed position's stop / take-profit ids whose cancel was not confirmed are kept on file
// (store.pendingCancels) at most this many (oldest dropped first) and this long; each check reads at most this many coins.
export const SCALP_PENDING_CANCEL_LIMITS=Object.freeze({max:200,maxAgeMs:7*86400000,symbolsPerCheck:10});
const EARLY_TAKE_PROFIT_MS=45*60000,EARLY_EXIT_RETRY_MS=60000;
const PROFIT_ONLY_EARLY_EXIT_MIN=0,PROFIT_ONLY_RETRY_MS=5000;
export const SCALP_BASE_RISK_PCT=0.75;
export const SCALP_PROFIT_ONLY_TARGET_MARGIN_PCT=3.0;
export const SCALP_PROFIT_HOLD_TARGET_MIN=60;
export const SCALP_MIN_PROFIT_ROE_PCT=16;
export const SCALP_PARTIAL_TAKE_FRAC=0.25;
export const SCALP_PROFIT_PROTECT_ARM_ROE_PCT=10;
export const SCALP_PROFIT_PROTECT_FLOOR_ROE_PCT=2.5;
export const SCALP_AGAINST_TREND_RISK_SCALE=0.5;
export const SCALP_SCALE_IN_MIN_ROE_PCT=4;
export const SCALP_SCALE_IN_PARTIAL_ROE_PCT=8;
export const SCALP_SCALE_IN_PARTIAL_FRAC=0.40;
export const SCALP_TRAIL_PULLBACK_RATIO=0.25;
export const SCALP_TRAIL_RUNNER_PULLBACK_RATIO=0.28;
export const SCALP_TRAIL_MIN_PULLBACK_ROE=1.5;
export const SCALP_TRAIL_RUNNER_MIN_PULLBACK_ROE=2.0;
export const SCALP_HIGH_PROFIT_TRAIL_ROE_PCT=35;
export const SCALP_HIGH_PROFIT_PULLBACK_RATIO=0.18;
export const SCALP_STALE_ROTATE_HOURS=24;
export const SCALP_STALE_ROTATE_MIN_ADDS=3;
export const SCALP_STALE_ROTATE_ROE_PCT=2.5;
export const SCALP_BTC_GUARD_5M_PCT=1.5;
export const SCALP_BTC_GUARD_15M_PCT=2.5;
export const SCALP_BTC_GUARD_LIVE_5M_PCT=1.2;
export const SCALP_BTC_GUARD_RELEASE_5M_PCT=0.15;
export const SCALP_BTC_WHIPSAW_MIN_BODY=0.40;
export const SCALP_BTC_WHIPSAW_MAX_WICK=0.50;
export const SCALP_BTC_WHIPSAW_15M_EFF=0.40;
/** Classify whether a single BTC OHLCV bar is a whipsaw (thin body or long rejection wick against the move). */
function isBarWhipsaw(bar){
 const o=Number(bar?.[1]),h=Number(bar?.[2]),l=Number(bar?.[3]),c=Number(bar?.[4]);
 const range=h-l;
 if(!(o>0&&c>0&&range>0))return false;
 const bodyRatio=Math.abs(c-o)/range;
 const rejWick=(c>=o?(h-c):(c-l))/range;
 return bodyRatio<SCALP_BTC_WHIPSAW_MIN_BODY||rejWick>=SCALP_BTC_WHIPSAW_MAX_WICK;
}
/** Analyze BTC 5m/15m closed candles + optional in-progress 5m bar for directional shock vs whipsaw. */
export function analyzeBtcShockBars(rows,now=Date.now()){
 const list=Array.isArray(rows)?rows:[];
 const closed=list.filter(r=>Number(r?.[6])<now);
 const live=list.findLast(r=>Number(r?.[6])>=now&&Number(r?.[1])>0&&Number(r?.[4])>0)||null;
 const last=closed.at(-1)||null;
 if(!last&&!live)return null;
 const o1=Number(last?.[1]),c1=Number(last?.[4]);
 const pct5m=o1>0&&c1>0?(c1/o1-1)*100:0;
 const whipsaw5m=last?isBarWhipsaw(last):false;
 const last3=closed.length>=3?closed.slice(-3):[];
 const o3=Number(last3[0]?.[1]);
 const pct15m=o3>0&&c1>0?(c1/o3-1)*100:0;
 let whipsaw15m=false;
 if(last3.length===3&&o3>0&&c1>0){
  const hi15=Math.max(...last3.map(r=>Number(r?.[2])||0));
  const lo15=Math.min(...last3.map(r=>Number(r?.[3])||Infinity));
  const span15=hi15-lo15;
  if(span15>0&&Math.abs(c1-o3)/span15<SCALP_BTC_WHIPSAW_15M_EFF)whipsaw15m=true;
 }
 const lo=Number(live?.[1]),lc=Number(live?.[4]);
 const livePct5m=lo>0&&lc>0?(lc/lo-1)*100:0;
 const liveWhipsaw=live?isBarWhipsaw(live):false;
 return {
  pct5m:+pct5m.toFixed(2),pct15m:+pct15m.toFixed(2),livePct5m:+livePct5m.toFixed(2),
  whipsaw5m,whipsaw15m,liveWhipsaw,
 };
}
/** Evaluate whether an altcoin entry should be blocked by a real (non-whipsaw) BTC dump/pump. */
export function evaluateBtcShockGuard(shock,direction,{
 pct5mLim=SCALP_BTC_GUARD_5M_PCT,pct15mLim=SCALP_BTC_GUARD_15M_PCT,
 live5mLim=SCALP_BTC_GUARD_LIVE_5M_PCT,release=SCALP_BTC_GUARD_RELEASE_5M_PCT,
}={}){
 if(!shock)return {blocked:false};
 if(direction==='LONG'){
  const dump5m=shock.pct5m<=-pct5mLim&&!shock.whipsaw5m;
  const dump15m=shock.pct15m<=-pct15mLim&&!shock.whipsaw15m&&!(release>0&&shock.pct5m>=release);
  const dumpLive=live5mLim>0&&shock.livePct5m<=-live5mLim&&!shock.liveWhipsaw;
  if(dump5m||dump15m||dumpLive){
   const liveTag=dumpLive?` · 실시간 5m ${shock.livePct5m}%`:'';
   return {blocked:true,reason:'BTC_DUMP_GUARD',detail:`BTC 5m ${shock.pct5m}% · 15m ${shock.pct15m}%${liveTag}`};
  }
  const whipsawBypassed=(shock.pct5m<=-pct5mLim&&shock.whipsaw5m)||(shock.pct15m<=-pct15mLim&&shock.whipsaw15m)||(live5mLim>0&&shock.livePct5m<=-live5mLim&&shock.liveWhipsaw);
  return {blocked:false,whipsawBypassed};
 }
 if(direction==='SHORT'){
  const pump5m=shock.pct5m>=pct5mLim&&!shock.whipsaw5m;
  const pump15m=shock.pct15m>=pct15mLim&&!shock.whipsaw15m&&!(release>0&&shock.pct5m<=-release);
  const pumpLive=live5mLim>0&&shock.livePct5m>=live5mLim&&!shock.liveWhipsaw;
  if(pump5m||pump15m||pumpLive){
   const liveTag=pumpLive?` · 실시간 5m +${shock.livePct5m}%`:'';
   return {blocked:true,reason:'BTC_PUMP_GUARD',detail:`BTC 5m +${shock.pct5m}% · 15m +${shock.pct15m}%${liveTag}`};
  }
  const whipsawBypassed=(shock.pct5m>=pct5mLim&&shock.whipsaw5m)||(shock.pct15m>=pct15mLim&&shock.whipsaw15m)||(live5mLim>0&&shock.livePct5m>=live5mLim&&shock.liveWhipsaw);
  return {blocked:false,whipsawBypassed};
 }
 return {blocked:false};
}
const REVERSAL_RECHECK_MS=30*60000;
export const SCALP_TRIGGERS=Object.freeze({SCAN:'SCAN',PUMP:'PUMP_ALERT',SWEEP:'SWEEP_DIV',PUMP_QUICK:'PUMP_FADE_QUICK'});
// 알림 역매매·단기 (2026-12-01): 209 recorded alerts (200 tracked, 165 on BingX), per-alert fade net at 1 / 5 / 15 / 60 min
// rebuilt from the hourly report history. The 5-min close was the steadiest horizon (BingX-listed: +0.57 %, both halves
// +0.57 %; DOWN alerts +1.46 %, halves +0.28 / +2.64 %); 15 min failed the halves check (older half < 0) and UP alerts
// (fade = SHORT) had no edge at any horizon (5 min −0.08 %, 15 min −0.29 %), so only the LONG side trades by default.
// No per-alert MFE / MAE reached the reports, so the stop / target sit in the tails of the 5-min close distribution
// (DOWN p5 −6.3 %, p90 +10.2 %) as catastrophe / spike exits; the 5-min market close is the main exit.
export const PUMP_QUICK_MANAGEMENT='PUMP_QUICK';
export const PUMP_QUICK_DEFAULTS=Object.freeze({holdMin:5,tpPct:8,slPct:6,marginUSD:20,leverage:5,maxDelaySec:90,sides:Object.freeze(['LONG']),maxStopRoePct:75});
/** SCALP_PUMP_QUICK_SIDES: LONG (default; DOWN alert -> LONG bounce) and / or SHORT (UP alert -> SHORT fade). */
export function pumpQuickSides(value){
 if(value===undefined||value===null||String(value).trim()==='')return [...PUMP_QUICK_DEFAULTS.sides];
 return SCALP_SIDES.filter(x=>String(value).toUpperCase().split(/[\s,]+/).includes(x));
}
const isPumpQuick=x=>x?.trigger===SCALP_TRIGGERS.PUMP_QUICK||x?.management===PUMP_QUICK_MANAGEMENT||Boolean(x?.pumpQuick);
// Stop + take-profit on the venue, no adds, no ladder (TWO_PCT, SWEEP_DIV and the quick fade).
const fixedExit=p=>Boolean(p?.twoPct||p?.sweepDiv||p?.pumpQuick||p?.crime||p?.boxRetest||p?.trigger===BOX_RETEST);
export const SCALP_PUMP_STRATEGIES=Object.freeze({TWO_PCT:'TWO_PCT',IMMEDIATE:'IMMEDIATE',REVERSAL:'REVERSAL'});
// A 급변 알림 is evaluated at once and at the next 5m closes within this window (the detection needs the extreme in the
// last 3 closed candles and a closed rejection candle, which an alert sent mid-candle does not have yet).
export const PUMP_WATCH_MIN=15;
const PUMP_STOP_REASONS=new Set(['NOT_ARMED','SCALP_MODE_OFF','CREDENTIALS_MISSING','SCALP_TESTNET_ONLY','KILL_SWITCH','LIVE_REFUSED','MODE_INVALID','SIDE_OFF','PUMP_NOT_ON_BINGX','SYMBOL_ALREADY_HELD','SYMBOL_HELD_BY_OTHER_STRATEGY','SYMBOL_LOSS_COOLDOWN','ALREADY_SENT','UNKNOWN','DAILY_LOSS_LIMIT','TWO_PCT_UP_ONLY']);
const WYCKOFF_SCAN_BUDGET_MS=12_000;
const RECHECK_REASONS=new Set(['PRICE_DRIFT','TP1_NET_RR_BELOW_MINIMUM']);
const num=v=>{const n=Number(v);return Number.isFinite(n)?n:null};
const pos=v=>{const n=Number(v);return Number.isFinite(n)&&n>0?n:null};
const spreadFromBook=bk=>{const bid=pos(bk?.bid),ask=pos(bk?.ask),mid=bid&&ask?(bid+ask)/2:0;return mid>0&&ask>=bid?(ask-bid)/mid*100:null};
const posNoStop=(p,cfg)=>fixedExit(p)?false:cfg?.stopLossEnabled===false;
const orderOf=d=>d?.order??d;
const r4=x=>Number.isFinite(x)?Math.round(x*1e4)/1e4:null;
/** The touched zone of a ZONE_REVERSAL signal (the nearer one when both touch, 4H on a tie) and both lookups, for the records. */
export function zoneRecord(touches){
 const one=(tf,z)=>z?{tf,atZone:z.atZone,low:z.low??null,high:z.high??null,price:z.price??null,sharePct:r4(z.sharePct),rank:z.rank??null,distPct:r4(z.distPct)}:null;
 const a=one('4h',touches?.['4h']),b=one('1d',touches?.['1d']);
 // The touched one first, then the nearer one (4H on a tie); with none touched, the nearest zone seen.
 const best=[a,b].filter(z=>z&&Number.isFinite(z.distPct)).sort((x,y)=>(y.atZone-x.atZone)||(x.distPct-y.distPct))[0]||null;
 return {...(best||{tf:null,low:null,high:null,price:null,sharePct:null,rank:null,distPct:null}),atZone:zoneTagFields(touches||{}).atZone===true,zone4h:a,zone1d:b};
}
const orderId=d=>{const o=orderOf(d),id=o?.orderId??o?.orderID;return id===undefined||id===null?null:String(id)};
/** The kind of a profit-exit order for the journal (trades.jsonl exit.fills.kind, 2026-12-08: every exit fill was written
 * MARKET, maker fills included): 'MAKER' (reduce-only PostOnly) or 'IOC', kept by order id when the order's answer is read;
 * #finish writes STOP / TP<n> first and MARKET for any other id. Record only: no order depends on it. */
const noteExitKind=(p,id,kind)=>{if(p&&id&&(kind==='MAKER'||kind==='IOC'))(p.exitKinds??={})[String(id)]=kind};
const exitKindOf=(p,id)=>{const k=p?.exitKinds?.[String(id)];return k==='MAKER'||k==='IOC'?k:'MARKET'};
// "No such order": BingX 80016 / "order not exist", and Gate.io HTTP 404 ORDER_NOT_FOUND. Gate.io finds an order by its client
// text only while it rests and for 60 s after it finishes (API v4 docs, get / cancel futures order), so an add or exit looked up
// by client id 2 minutes later is answered 404, never "still resting" (2026-12-11 audit: an unfilled ladder add was read as
// unknown and stopped the ladder after 10 minutes). Any other 404 (no ORDER_NOT_FOUND label) stays an error.
const orderAbsent=e=>/80016/.test(String(e?.code||''))||/not exist/i.test(String(e?.message||''))
 ||String(e?.code||'')==='HTTP_404'&&/(^|[^A-Z_])(?:AUTO_)?ORDER_NOT_FOUND\b/.test(String(e?.message||'')+' '+String(e?.label||''));
// An open-orders answer read strictly (취소 대기): an array or {orders: array | null}, every row with an id. Any other
// shape -> null, and no order is taken as gone from it (copy_executor rowsOf, review 2026-11-17).
const openOrderRows=d=>{
 const rows=Array.isArray(d)?d:d&&typeof d==='object'&&Object.hasOwn(d,'orders')&&(Array.isArray(d.orders)||d.orders===null)?d.orders||[]:null;
 return rows&&rows.every(o=>orderId(o)!==null)?rows:null;
};
// A resting take-profit sent without an answer: looked for by its client id for this long before it counts as never arrived (the client's own
// time-out is shorter). PENDING_BY_TEXT: a 취소 대기 kept by the client id because the order's own id was never learnt.
const RESTING_TP_ARRIVE_MS=15000,PENDING_BY_TEXT='text:';
// A stop on the exchange that was sent without an answer: looked for this long. stopLike: an open order that is a stop at that price for that size (Gate.io keeps no client id on them).
const LOST_STOP_MS=120000;
// The average price of a position is another one than before: somebody has added to it since, or it is a new one. A part closed leaves it as it is.
const otherAverage=(a,b)=>Boolean(pos(a)&&pos(b)&&Math.abs(a-b)>b*1e-5);
const stopLike=(o,r,tick)=>/^STOP(?:_|$)/i.test(String(o?.type))&&Math.abs(Number(o.stopPrice)-r.price)<=(Number(tick)||0)/2+1e-12&&Math.abs(Number(o.quantity)-r.qty)<=1e-9;
const pendingCancelRow=x=>x&&typeof x==='object'&&typeof x.id==='string'&&x.id!==''&&typeof x.venueSymbol==='string'&&x.venueSymbol!=='';
const kstDay=t=>new Date(t+9*3600000).toISOString().slice(0,10);
const grid=(v,step,mode)=>{try{return roundDecimalToStep(v,step,mode)}catch{return null}};
const withTimeout=(p,ms,fallback=null)=>Promise.race([Promise.resolve(p).catch(()=>fallback),new Promise(r=>setTimeout(()=>r(fallback),ms).unref?.())]);
const err=(code,status=409)=>Object.assign(Error(code),{code,httpStatus:status});
/** A venue error for a skip's detail: its code with the venue's own reason when the venue gave one ("HTTP_400: CONTRACT_NOT_FOUND"),
 * so a refused entry says why on the page and in the server log (2026-12-11: Gate.io's 400s showed only "거래소 응답 400").
 * Commas are left out, since the page splits a detail on them. */
export function venueErrorText(e){
 const code=e?.code==null?'':String(e.code),msg=e?.message==null?'':String(e.message).replace(/\s*,\s*/g,' ').replace(/\s+/g,' ').trim();
 const req=typeof e?.request==='string'&&/^[A-Z]+ \/[\w/{}.-]*$/.test(e.request)?` (${e.request.slice(0,60)})`:'';
 if(!code)return msg?msg+req:null;
 return (msg&&msg!==code?`${code}: ${msg.slice(0,100)}`:code)+req;
}
// 고래 CVD stats: the recorded bonus of a trade (null = read before / without it) and its split key.
// 고래 매물대 (2026-11-25 09:51): plus / zero / minus / unavailable (no data or under 80 % read) and unmeasured (no zone
// record: trades before the zone rule, the old window rule's included, kept apart).
const whaleKey=s=>s&&typeof s==='object'&&s.whaleCvd?Number(s.whaleBonus)||0:null;
export const WHALE_STATS_KEYS=WHALE_SPLIT_KEYS;
export const whaleStatsKey=whaleSplitOf;
const dirOf=d=>d==='SHORT'?-1:1;
/** Two closed-candle lists (REST row form) hold the same candles, field by field: {equal, fields, openTime of the first
 * difference}, and over all candles priceEqual (every price / time field equal) and volumeOk (every volume within
 * volumeTolerance, relative). Used for the BingX stream-cache candidate re-check (report only). */
function sameClosedCandles(a,b,volumeTolerance=0){
 const x=Array.isArray(a)?a:[],y=Array.isArray(b)?b:[];
 if(x.length!==y.length)return {equal:false,fields:['count'],openTime:Number((x.at(-1)||y.at(-1))?.[0])||null,priceEqual:false,volumeOk:false,volumeRel:null,detail:null};
 let first=null,priceEqual=true,volumeOk=true,volumeRel=0;
 for(let i=0;i<x.length;i++){
  const c=classifyKlineRows(x[i],y[i],{volumeTolerance});if(c.equal)continue;
  if(!first)first={fields:c.fields,openTime:Number(x[i]?.[0])||null,detail:c.detail};
  if(!c.priceEqual)priceEqual=false;if(!c.volumeOk)volumeOk=false;volumeRel=c.volumeRel==null?Infinity:Math.max(volumeRel,c.volumeRel);
 }
 if(!first)return {equal:true,fields:[],openTime:null,priceEqual:true,volumeOk:true,volumeRel:0,detail:null};
 return {equal:false,fields:first.fields,openTime:first.openTime,priceEqual,volumeOk,volumeRel:Number.isFinite(volumeRel)?volumeRel:null,detail:first.detail};
}
/** The detection outcome that matters for a decision (candidate, kind, side, candle, recheck). */
const judgeKey=j=>j?.det?.ok?[j.kind,j.det.direction,j.det.barAt,j.watched?'R':'',j.zone?'Z':''].join('|'):'NONE';
const POSITION_LIMIT_ERROR='VENUE_ERROR_101429';
// TRADER_LADDER positions hold their whole ladder budget from the entry on (user 2026-11-24, budget): margin = the larger of
// the margin in use and the reserved ladder margin, risk = the reserved worst case (every step filled, closed at the final
// line). Many small first entries laddering down together can then never commit more than the shared limits allow.
const isLadder=p=>p?.management===SCALP_MANAGEMENTS.LADDER&&Boolean(p.ladder);
const isLadderRunner=p=>isLadder(p)&&Boolean(p.ladder?.runner);
const ladderOpenMargin=p=>(p.size||p.qty||0)*(p.avg||p.entry||0)/(p.leverage||1);
const ladderHeldMargin=p=>{const open=ladderOpenMargin(p);if(p.ladder?.state==='STOPPED'||p.ladder?.runner)return open;return Math.max(open,Number(p.ladder?.reserveMarginUSD)||0)};
const ladderHeldRisk=p=>{if(p.ladder?.runner)return 0;if(p.ladder?.state==='STOPPED')return ladderReserve({totalMarginUSD:ladderOpenMargin(p),leverage:p.leverage,finalLineRoePct:p.ladder?.finalLineRoePct??75,takerRate:p.takerRate||SCALP_EXEC_COSTS.takerRate,reservePct:p.ladder?.reservePct??.0004}).riskUSD;return Number(p.ladder?.reserveRiskUSD)||0};
// An order read back by client id: {order:null} (or an empty answer) is no order at all.
const ladderOrderOf=d=>d&&typeof d==='object'&&'order' in d?d.order:d;
const LADDER_TERMINAL=new Set(['FILLED','CANCELED','CANCELLED','EXPIRED','REJECTED','FAILED']);
// The answer to a cancel on Gate.io is the order as it ended: over, and how much of it had filled. It need not be asked for again.
const orderEnded=o=>Boolean(orderId(o)&&o.executedQty!=null&&LADDER_TERMINAL.has(String(o.status||'').toUpperCase()));
// An add whose orders cannot be confirmed finished is waited for this long, then the ladder stops adding (no retry).
const LADDER_PENDING_MAX_MS=10*60000;
/** 고착 해소 (user 2026-12-13 20:38 "진행해"; ATUSDT testnet 2026-12-11 17:33: a refused runner close left a market exit no
 * check could resolve, and UNRESOLVED_ORDER_STATE stopped every new entry for two days while BingX showed no position and
 * no order). An entry whose outcome is unknown, a close not yet confirmed or an add still pending:
 * - globalMs: until then every new entry waits, as before (the account's state is unsure right after such an order).
 * - After that the testnet waits on that coin only (it stays held, and its margin stays counted). The real account goes on
 *   with other coins only while its last check of the coin found no position and no order of the scalp (checked every
 *   checkEveryMs from globalMs on): a close that cannot be confirmed with the position still there keeps everything stopped.
 * - alertMs: told once (UNRESOLVED_STUCK).
 * - clearMs + confirmations reads in a row (first to last at least spanMs apart) of the coin's own position (none on its side)
 *   and open orders (none of the scalp's): taken out of the ledger (STALE_GHOST_CLEARED). Any failed or odd read starts the
 *   count again; a position on the venue is never taken out. The real account: twice as long, 3 reads over 10 minutes. */
export const SCALP_STUCK_RULES=Object.freeze({globalMs:10*60000,alertMs:30*60000,
 TESTNET:Object.freeze({clearMs:30*60000,checkEveryMs:60000,confirmations:2,spanMs:60000}),
 LIVE:Object.freeze({clearMs:60*60000,checkEveryMs:5*60000,confirmations:3,spanMs:10*60000})});
// Testnet market close retries (#testnetExitRetry): a gone attempt is sent again after retryMs; an order still open after
// staleMs is asked to cancel; a refusal that is not a rate limit is retried maxRefused times.
export const SCALP_TESTNET_EXIT_RETRY=Object.freeze({retryMs:60000,staleMs:5*60000,maxRefused:8});
// The real account's (#advanceLiveExit): the first pause and the longest one, how long one without an answer is waited for, and with a manual part beside it.
export const SCALP_LIVE_EXIT_RETRY=Object.freeze({firstMs:3000,maxMs:60000,lostMs:30000,sharedMs:120000});
// Testnet ladder fill gap (user 2026-12-15 STRNUSDT −$691, "bingx만 넣는 거야"): the BingX testnet book can fill far off the
// real price (entry 0.06573 vs 0.06291 checked, adds 0.0660–0.0667 while the mark was ~0.0622). Each fill keeps the price
// checked right before its order (ref); once any fill of a ladder is more than maxPct worse than that, the ladder adds no
// more (STOPPED, TESTNET_FILL_GAP). The exits are unchanged. BingX testnet only: the real accounts never read this.
export const SCALP_TESTNET_FILL_GAP=Object.freeze({maxPct:2});
const fillGapPct=(direction,fill,ref)=>fill>0&&ref>0?dirOf(direction)*(fill-ref)/ref*100:null;
const rateLimited=e=>e?.code==='HTTP_429'||e?.code==='VENUE_ERROR_109429';
// A venue refusal of an order (nothing was placed): an error code from the venue or an HTTP 4xx answer (408 = no answer).
const venueRefused=e=>/^(?:VENUE_ERROR_\d+|HTTP_4\d\d)$/.test(String(e?.code||''))&&String(e?.code)!=='HTTP_408';
// Tick rounding by side: a stop away from the entry (LONG down / SHORT up), a target or a break-even stop
// on the safe side (target toward the entry, break-even at or beyond the entry in the profit direction).
const awayMode=d=>d==='SHORT'?'UP':'DOWN',towardMode=d=>d==='SHORT'?'UP':'DOWN',beMode=d=>d==='SHORT'?'DOWN':'UP';
const openSide=d=>d==='SHORT'?'SELL':'BUY',closeSide=d=>d==='SHORT'?'BUY':'SELL';
function profitLimit(p,lossPerUnit=0,{minNetRoePct=0}={}){
 const dir=dirOf(p.direction),fee=Math.max(p.takerRate||0,SCALP_EXEC_COSTS.takerRate);
 const reserve=(SCALP_EXEC_COSTS.spreadBps+SCALP_EXEC_COSTS.slippageBps)/10000+SCALP_EXEC_COSTS.fundingRate;
 const lev=Math.max(1,Number(p.leverage)||10);
 const netTarget=minNetRoePct>0?(minNetRoePct/100)/lev:0;
 const price=(p.avg*(1+dir*(fee+reserve+netTarget))+dir*lossPerUnit)/(1-dir*fee);
 return price>0?grid(price,p.tickSize,beMode(p.direction)):null;
}
/** One-way position amount, signed (+ long / - short): BingX reports a short as a negative positionAmt;
 * a positionSide LONG / SHORT, when given, decides the sign. */
export function signedAmount(row){
 const amt=Number(row?.positionAmt)||0,side=String(row?.positionSide||'').toUpperCase();
 return side==='LONG'?Math.abs(amt):side==='SHORT'?-Math.abs(amt):amt;
}
export const SCALP_SIDES=Object.freeze(['LONG','SHORT']);
/** SCALP_EXEC_SIDES: LONG,SHORT (default both). Unknown words are ignored; nothing valid = no side. */
export function scalpSides(value){
 if(value===undefined||value===null||String(value).trim()==='')return [...SCALP_SIDES];
 return SCALP_SIDES.filter(x=>String(value).toUpperCase().split(/[\s,]+/).includes(x));
}

export function scalpExecConfig(env=process.env){
 const n=(k,d,lo,hi)=>{const v=Number(env[k]);return env[k]!==undefined&&env[k]!==''&&Number.isFinite(v)&&v>=lo&&v<=hi?v:d};
 // SCALP_EXEC_MODE: OFF | TESTNET (default; still disarmed until the dashboard button). Anything else,
 // LIVE included, is refused and leaves the scalps OFF.
 const raw=String(env.SCALP_EXEC_MODE??'').trim().toUpperCase(),known=raw===''||SCALP_EXEC_MODES.includes(raw);
 const minMovePct=n('SCALP_MIN_MOVE_PCT',SCALP_EXEC_SETTINGS.minMovePct,2.5,15),scoreTiers=parseScalpScoreTiers(env.SCALP_SCORE_TIERS);
 return {mode:known?(raw||'TESTNET'):'OFF',refused:known?null:raw==='LIVE'?'LIVE_REFUSED':'MODE_INVALID',interval:'5m',sides:scalpSides(env.SCALP_EXEC_SIDES),
  settings:{...SCALP_EXEC_SETTINGS,minMovePct,retracements:[...SCALP_EXEC_SETTINGS.retracements]},
  minProfitRoePct:n('SCALP_MIN_PROFIT_ROE_PCT',SCALP_MIN_PROFIT_ROE_PCT,0,100),
  partialTakeFrac:n('SCALP_PARTIAL_TAKE_FRAC',SCALP_PARTIAL_TAKE_FRAC,.1,.9),
  profitProtectArmRoePct:n('SCALP_PROFIT_PROTECT_ARM_ROE_PCT',SCALP_PROFIT_PROTECT_ARM_ROE_PCT,0,50),
  profitProtectFloorRoePct:n('SCALP_PROFIT_PROTECT_FLOOR_ROE_PCT',SCALP_PROFIT_PROTECT_FLOOR_ROE_PCT,0,20),
  earlyFallbackMin:n('SCALP_EARLY_FALLBACK_MIN',PROFIT_ONLY_EARLY_EXIT_MIN,0,240),
  // TP1 net RR floor (was 0.7 on the testnet, user 2026-11-17 "해결 방법 찾아봐 테스트넷인데": ICP/ARIA skipped at RR 0.78-0.83);
  // the backtest default is SCALP_DEFAULTS.minNetRR (1). Each trade keeps plan.netRR, so the 0.7-1 band is judged apart.
  minNetRR:n('SCALP_MIN_NET_RR',1,.3,3), /* back to 1 (2026-11-17 12:18 backtest: RR<1 band 29 trades PF 0.84 -$16.7, RR>=1 54 trades PF 1.17 +$39.3) */maxHoldMs:SCALP_TIMEFRAMES['5m'].maxHoldMs,
  // The testnet comparison defaults to 'record': measure 4H trend and let the other entry checks run.
  // 'on' blocks against-trend signals (30-day BingX backtest: 23 such trades, -$76, PF 0.32).
  // 'off' skips the measurement. An unrecognized explicit value keeps the blocking filter.
  trendMode:(m=>['off','false','0','no'].includes(m)?'off':['record','log'].includes(m)?'record':'on')(String(env.SCALP_EXEC_TREND_FILTER??'').trim().toLowerCase()||'record'),
  wyckoffRecord:!['off','false','0','no'].includes(String(env.SCALP_WYCKOFF_RECORD??'').trim().toLowerCase()),
  riskPct:n('SCALP_RISK_PCT',SCALP_BASE_RISK_PCT,.05,2),maxOpen:n('SCALP_MAX_OPEN',0,0,200),maxSameSide:n('SCALP_MAX_SAME_SIDE',4,0,50),leverage:n('SCALP_LEVERAGE',10,1,20),
  // Pillar 1: ATR-adaptive leverage (5m ATR <1.2% -> 10x, 1.2~2.0% -> 7x, >=2.0% -> 5x) to equalize survival room on volatile coins.
  adaptiveLeverage:!['off','false','0','no'].includes(String(env.SCALP_ADAPTIVE_LEVERAGE??'').trim().toLowerCase()),
  // A-2: Auto-shift targets up Fibonacci ladder ([50/61.8/78.6] -> [61.8/78.6/100]) when favorable live drift crosses 38.2% TP1.
  autoShiftTargets:!['off','false','0','no'].includes(String(env.SCALP_AUTO_SHIFT_TARGETS??'').trim().toLowerCase()),
  // A-1: Release stale 15m BTC shock guard once the latest closed 5m BTC candle reverses >= this % in the trade's direction.
  btcGuardRelease5mPct:n('SCALP_BTC_GUARD_RELEASE_5M_PCT',SCALP_BTC_GUARD_RELEASE_5M_PCT,0,5),
  // Pillar 3: Direct target-margin sizing in profit-only mode (default 3.0% equity = $90 on $3k, scaled by score/bounce/CVD/session, capped at $150).
  profitOnlyTargetMarginPct:n('SCALP_TARGET_MARGIN_PCT',SCALP_PROFIT_ONLY_TARGET_MARGIN_PCT,0,20),
  scaleIn:!['off','false','0','no'].includes(String(env.SCALP_SCALE_IN??'').trim().toLowerCase()),
  scaleInMinStepPct:n('SCALP_SCALE_IN_MIN_STEP_PCT',SCALP_REPEAT_SCALE_IN.minStepPct,0,10),
  scaleInMaxStepPct:n('SCALP_SCALE_IN_MAX_STEP_PCT',SCALP_REPEAT_SCALE_IN.maxStepPct,0.5,20),
  scaleInMarketFallback:!['off','false','0','no'].includes(String(env.SCALP_SCALE_IN_MARKET_FALLBACK??'').trim().toLowerCase()),
  stopLossEnabled:['on','true','1','yes'].includes(String(env.SCALP_STOP_LOSS??'').trim().toLowerCase()),
  makerEntry:!['off','false','0','no'].includes(String(env.SCALP_MAKER_ENTRY??'').trim().toLowerCase()),
  makerWaitMs:n('SCALP_MAKER_WAIT_MS',2500,200,10000),
  // Pillar 4: PostOnly-first profit exits (1.2s wait -> IOC fallback for remainder; emergency/max-hold exits remain instant MARKET).
  makerExit:!['off','false','0','no'].includes(String(env.SCALP_MAKER_EXIT??'').trim().toLowerCase()),
  makerExitWaitMs:n('SCALP_MAKER_EXIT_WAIT_MS',3000,100,8000),
  // Margin per position and for all scalps together, as a share of the equity; quantity is cut to fit (user 2026-11-25: 20% per symbol on testnet).
  maxMarginPct:n('SCALP_MAX_MARGIN_PCT',20,1,50),maxTotalMarginPct:n('SCALP_MAX_TOTAL_MARGIN_PCT',60,1,80),
  dailyLossPct:n('SCALP_DAILY_LOSS_PCT',3,.5,10),
  // Entry price check against the planned entry (the signal candle's close): within 0.4 % and 1 ATR (the
  // pre-move ATR the stop buffer uses), either way; the TP1 net RR is checked again at the price found.
  maxDriftPct:n('SCALP_MAX_DRIFT_PCT',.4,.05,2),
  // Drift away from the stop (price already moving toward the target): allowed up to driftMovePct % of the move;
  // the TP1 net RR check then decides (user 2026-11-17: 5 % of the move, then 50 % "테스트넷인데" after
  // LIGHTER 1.6 % / HUMA 0.96 % skips). Toward the stop: maxDriftPct / 1 ATR as before.
  driftMovePct:n('SCALP_DRIFT_MOVE_PCT',50,0,100),
  // Better price (toward the stop): enter while >= this % of the planned stop distance is left (0 = old 0.4 %).
  stopKeepPct:n('SCALP_STOP_KEEP_PCT',50,0,100),maxDriftAtr:n('SCALP_MAX_DRIFT_ATR',1,.1,3),
  universeSize:n('SCALP_UNIVERSE_SIZE',120,10,250),
  scanMaxSymbols:n('SCALP_SCAN_MAX_SYMBOLS',45,10,250),
  // Coins always scanned whatever their volume rank (user 2026-11-16: "단타를 먹기 쉬운 것들 AKEUSDT, EVAAUSDT 등").
  watchlist:[...new Set(['AKEUSDT','EVAAUSDT',...String(env.SCALP_WATCHLIST||'').toUpperCase().split(/[\s,]+/)].filter(x=>/^[A-Z0-9]{2,20}USDT$/.test(x)))],universeRefreshMs:30*60000,klineGapMs:n('SCALP_KLINE_GAP_MS',350,100,2000),scanGapMs:n('SCALP_SCAN_GAP_MS',120,0,1000),scanDelayMs:3000,
  balanceCapUSD:n('SCALP_BALANCE_CAP_USD',0,0,1e7),
  // Profit-max safety rails (40-coin 120d Train/OOS backtest 1B): 4h underwater cut, -40% 1st defensive add, -75% catastrophe ROE cut (liq=0), max 2 adds, per-symbol loss cooldown.
  profitOnlyMaxHoldMin:n('SCALP_MAX_HOLD_MIN',240,0,4320),
  emergencyStopRoePct:n('SCALP_EMERGENCY_STOP_ROE_PCT',75,0,95),
  defensiveAddRoePct:n('SCALP_DEFENSIVE_ADD_ROE_PCT',40,0,90),
  defensiveBouncePct:n('SCALP_DEFENSIVE_BOUNCE_PCT',0.4,0,5),
  defensiveForceRoePct:n('SCALP_DEFENSIVE_FORCE_ROE_PCT',55,40,85),
  maxScaleInAdds:n('SCALP_MAX_SCALE_IN_ADDS',2,0,10),
  symbolLossCooldownMin:n('SCALP_SYMBOL_LOSS_COOLDOWN_MIN',120,0,1440),
  symbolDailyMaxLosses:n('SCALP_SYMBOL_DAILY_MAX_LOSSES',2,0,10),
  // 100-point setup score: entry from 70 (B), grades B / B+ 75 / A 80 / A+ 85 / S 90 sized 0.75 / 0.9 / 1.0 / 1.2 / 1.4x
  // (user 2026-11-25 08:28; initial margin cap fixed). SCALP_SCORE_TIERS="B+,A,A+,S" moves the edges above the gate.
  minScore:n('SCALP_MIN_SCORE',SCALP_SCORE_DEFAULTS.minScore,0,100),
  scoreTiers,
  highScore:n('SCALP_HIGH_SCORE',scoreTiers.A,0,100),
  highScoreSizeMult:n('SCALP_HIGH_SCORE_SIZE_MULT',SCALP_SCORE_DEFAULTS.highSizeMult,1,2),
  scoreTierSizing:!['off','false','0','no'].includes(String(env.SCALP_SCORE_TIER_SIZING??'').trim().toLowerCase()),
  // Backtest-validated orderflow boost (40 coins, Train/OOS): +5pt on 30m OI flush <=-1% + 1.5x sizing on strong CVD reversal flip (>15%).
  orderflowBoost:!['off','false','0','no'].includes(String(env.SCALP_ORDERFLOW_BOOST??'').trim().toLowerCase()),
  orderflowOiBonus:n('SCALP_ORDERFLOW_OI_BONUS',5,0,15),
  orderflowCvdBonus:n('SCALP_ORDERFLOW_CVD_BONUS',5,0,15),
  orderflowCvdSizeMult:n('SCALP_ORDERFLOW_CVD_SIZE_MULT',1.5,1,2),
  // 고래 CVD (user 2026-11-25 09:05, 09:12 "(나) 진행", 09:20 legend; whale_cvd.mjs, Material Indicators FireCharts 분류): Binance
  // aggTrades from the move start (max 30 min) in orange 새우 $100~$1k / green ~$10k / red ~$100k / purple ~$1M / brown 고래 $1M~$10M /
  // blue all; ±5 on the total before the gate when purple + brown CVD is >= max(purple edge, 10 % of the window's notional).
  whaleCvd:!['off','false','0','no'].includes(String(env.SCALP_WHALE_CVD??'').trim().toLowerCase()),
  whaleCvdBonus:n('SCALP_WHALE_CVD_BONUS',WHALE_CVD_DEFAULTS.bonus,0,5),
  whaleCvdMinSharePct:n('SCALP_WHALE_CVD_MIN_SHARE_PCT',WHALE_CVD_DEFAULTS.minSharePct,10,100),
  whaleCvdScale:whaleScaleMode(env.SCALP_WHALE_CVD_SCALE),
  whaleCvdMaxPages:n('SCALP_WHALE_CVD_MAX_PAGES',WHALE_CVD_DEFAULTS.maxPages,1,10),
  // 고래 매물대 (user 2026-11-25 09:51 "단타에선 CVD 활용 방법이 매물대를 보는 거라고 생각하면 편할 것 같고", "진행해"; whale_zones.mjs):
  // the ±whaleCvdBonus now comes from whale buy / sell zones by price over the last SCALP_WHALE_ZONE_HOURS (1..24, default 4),
  // read with at most SCALP_WHALE_ZONE_MAX_PAGES aggTrades pages a call (1..30, default 10 = weight 200), 0 under 80 % read.
  whaleZoneHours:n('SCALP_WHALE_ZONE_HOURS',WHALE_ZONE_DEFAULTS.lookbackHours,1,24),
  whaleZoneMaxPages:n('SCALP_WHALE_ZONE_MAX_PAGES',WHALE_ZONE_DEFAULTS.maxPages,1,30),
  whaleZoneTimeoutMs:n('SCALP_WHALE_ZONE_TIMEOUT_MS',5000,1000,15000),
  // Extreme funding + surging 30m OI squeeze guard: block SHORT on <=-0.10% funding + >=+2% OI, LONG on >=+0.10% + >=+2% OI.
  squeezeGuard:!['off','false','0','no'].includes(String(env.SCALP_SQUEEZE_GUARD??'').trim().toLowerCase()),
  squeezeFundingPct:n('SCALP_SQUEEZE_FUNDING_PCT',0.10,0.01,2),
  squeezeOiChange30mPct:n('SCALP_SQUEEZE_OI_30M_PCT',2.0,0,50),
  // Backtest-validated session asymmetry (40 coins, Train/OOS): EU(08-14 UTC / 17-23 KST) PF 0.36 -> 0.5x & block 4H counter-trend; US+Late(14-24 UTC / 23-09 KST) -> 1.15x.
  sessionWeighting:!['off','false','0','no'].includes(String(env.SCALP_SESSION_WEIGHTING??'').trim().toLowerCase()),
  sessionEuMult:n('SCALP_SESSION_EU_MULT',0.5,0.25,1.5),
  sessionUsMult:n('SCALP_SESSION_US_MULT',1.15,0.5,1.5),
  euBlockCounterTrend:!['off','false','0','no'].includes(String(env.SCALP_EU_BLOCK_COUNTER_TREND??'').trim().toLowerCase()),
  // Backtest-validated confirmed-bounce sizing (C7, 40 coins Train/OOS): retracedPct >=20% (WR 78.9%, PF 3.55) -> 1.35x; <20% (WR 63.9%, PF 1.64) -> 0.8x.
  bounceSizing:!['off','false','0','no'].includes(String(env.SCALP_BOUNCE_SIZING??'').trim().toLowerCase()),
  bounceThresholdPct:n('SCALP_BOUNCE_THRESHOLD_PCT',20,5,35),
  bounceHighMult:n('SCALP_BOUNCE_HIGH_MULT',1.35,1,2),
  bounceLowMult:n('SCALP_BOUNCE_LOW_MULT',0.8,0.3,1.2),
  // Unified 2.5%+ score gate (backtest: 2.5~3.5% setups scoring >=65 achieved 100% WR without requiring a 4H/1D zone touch).
  scoreUnifiedMove:!['off','false','0','no'].includes(String(env.SCALP_SCORE_UNIFIED_MOVE??'').trim().toLowerCase()),
  // 매물대 반전 (user 2026-11-17 23:12): on by default, SCALP_ZONE_SIGNALS=off turns it off.
  zoneSignals:!['off','false','0','no'].includes(String(env.SCALP_ZONE_SIGNALS??'').trim().toLowerCase()),zoneMinMovePct:SCALP_ZONE_MIN_MOVE_PCT,zoneTouchPct:ZONE_TOUCH_PCT,
  // 급변 알림 trigger (user 2026-11-24): on by default; only ever acts in TESTNET mode (LIVE is refused above).
  pumpAlerts:!['off','false','0','no'].includes(String(env.SCALP_PUMP_ALERTS??'off').trim().toLowerCase()),
  // 알림 역매매·단기 (PUMP_FADE_QUICK, 2026-12-01): off by default after live testnet backtest (25% WR, -$14.62); SCALP_PUMP_QUICK=on re-enables on TESTNET.
  pumpQuick:!['off','false','0','no'].includes(String(env.SCALP_PUMP_QUICK??'off').trim().toLowerCase()),
  pumpQuickSides:pumpQuickSides(env.SCALP_PUMP_QUICK_SIDES),
  pumpQuickHoldMin:n('SCALP_PUMP_QUICK_HOLD_MIN',PUMP_QUICK_DEFAULTS.holdMin,5,15),
  pumpQuickTpPct:n('SCALP_PUMP_QUICK_TP_PCT',PUMP_QUICK_DEFAULTS.tpPct,1,20),
  pumpQuickSlPct:n('SCALP_PUMP_QUICK_SL_PCT',PUMP_QUICK_DEFAULTS.slPct,1,15),
  pumpQuickMarginUSD:n('SCALP_PUMP_QUICK_MARGIN_USD',PUMP_QUICK_DEFAULTS.marginUSD,5,100),
  pumpQuickLeverage:n('SCALP_PUMP_QUICK_LEVERAGE',PUMP_QUICK_DEFAULTS.leverage,1,10),
  pumpQuickMaxDelaySec:n('SCALP_PUMP_QUICK_MAX_DELAY_SEC',PUMP_QUICK_DEFAULTS.maxDelaySec,15,180),
  // @ggangalt2_bot strategy (user 2026-11-26, TESTNET only): TWO_PCT (default: 15m >=2% trend candle -> wick flip LONG/SHORT,
  // wick SL <=2.2%, 50% TP1 at 1:2 RR + auto breakeven stop + 50% TP2 at capped 1D level, 20x leverage).
  ...(()=>{
   const rawS=String(env.SCALP_PUMP_STRATEGY??'').trim().toUpperCase();
   const hasImm=env.SCALP_PUMP_IMMEDIATE!==undefined&&String(env.SCALP_PUMP_IMMEDIATE).trim()!=='';
   const immOn=hasImm&&!['off','false','0','no'].includes(String(env.SCALP_PUMP_IMMEDIATE).trim().toLowerCase());
   const pumpStrategy=Object.values(SCALP_PUMP_STRATEGIES).includes(rawS)?rawS:(hasImm?(immOn?SCALP_PUMP_STRATEGIES.IMMEDIATE:SCALP_PUMP_STRATEGIES.REVERSAL):SCALP_PUMP_STRATEGIES.TWO_PCT);
   return {pumpStrategy,pumpImmediate:pumpStrategy===SCALP_PUMP_STRATEGIES.IMMEDIATE};
  })(),
  twoPctLeverage:n('SCALP_TWO_PCT_LEVERAGE',TWO_PCT_DEFAULTS.leverage,1,50),
  twoPctMinBodyPct:n('SCALP_TWO_PCT_MIN_BODY_PCT',TWO_PCT_DEFAULTS.minBodyPct,0.5,10),
  twoPctMinNetRR:n('SCALP_TWO_PCT_MIN_RR',TWO_PCT_DEFAULTS.minNetRR,1.0,10),
  twoPctPartialTpRR:n('SCALP_TWO_PCT_PARTIAL_RR',TWO_PCT_DEFAULTS.partialTpRR,1.2,5),
  twoPctMaxTpRR:n('SCALP_TWO_PCT_MAX_TP_RR',TWO_PCT_DEFAULTS.maxTpRR,2.5,20),
  twoPctMaxTpDistPct:n('SCALP_TWO_PCT_MAX_TP_PCT',TWO_PCT_DEFAULTS.maxTpDistPct,2,30),
  twoPctMinStopPct:n('SCALP_TWO_PCT_MIN_STOP_PCT',TWO_PCT_DEFAULTS.minStopPct,0.1,3),
  twoPctMaxStopPct:n('SCALP_TWO_PCT_MAX_STOP_PCT',TWO_PCT_DEFAULTS.maxStopPct,0.5,10),
  twoPctMaxStopRoePct:n('SCALP_TWO_PCT_MAX_STOP_ROE_PCT',TWO_PCT_DEFAULTS.maxStopRoePct,20,90),
  twoPctLossCooldownMin:n('SCALP_TWO_PCT_LOSS_COOLDOWN_MIN',TWO_PCT_DEFAULTS.lossCooldownMin,0,1440),
  twoPctWinCooldownMin:n('SCALP_TWO_PCT_WIN_COOLDOWN_MIN',TWO_PCT_DEFAULTS.winCooldownMin,0,1440),
  twoPctWatchMin:n('SCALP_TWO_PCT_WATCH_MIN',TWO_PCT_DEFAULTS.watchMin,15,180),
  twoPctPollMs:n('SCALP_TWO_PCT_POLL_MS',TWO_PCT_DEFAULTS.pollMs,5000,60000),
  twoPctMaxHoldMs:n('SCALP_TWO_PCT_MAX_HOLD_MIN',TWO_PCT_DEFAULTS.maxHoldMs/60000,60,4320)*60000,
  // Position management (synced 2026-12-07 with validated LIVE package): TRADER_LADDER (default; 4-step 2·2·4·6 ladder,
  // 50% capShare, 3.0% / 1.1x ATR spacing, 0.8% TP1 + 30% partial / 0.5% trailing runner, 24 h hold, 8 h full-step cap).
  management:scalpManagementOf(env),
  ladderSteps:parseLadderSteps(env.SCALP_LADDER_STEPS,TRADER_LADDER.steps),
  ladderSpacingMinPct:n('SCALP_LADDER_SPACING_MIN_PCT',TRADER_LADDER.spacingMinPct,.3,10),
  ladderSpacingAtrMult:n('SCALP_LADDER_SPACING_ATR_MULT',TRADER_LADDER.spacingAtrMult,0.5,3),
  ladderTpNetPct:n('SCALP_LADDER_TP_PCT',TRADER_LADDER.tpNetPct,.1,5),
  // Pump-alert specific ladder take-profit target (legacy IMMEDIATE mode): 2% price move net of fees, keeping normal scan at 0.8%.
  pumpLadderTpNetPct:n('SCALP_PUMP_TP_PCT',2,.1,10),
  ladderMaxHoldMin:n('SCALP_LADDER_MAX_HOLD_MIN',TRADER_LADDER.maxHoldMin,60,4320),
  ladderFullStepMaxHoldMin:n('SCALP_LADDER_FULL_STEP_MAX_HOLD_MIN',TRADER_LADDER.fullStepMaxHoldMin,60,4320),
  ladderFullStepFinalLineRoePct:n('SCALP_LADDER_FULL_STEP_FINAL_LINE_ROE_PCT',TRADER_LADDER.fullStepFinalLineRoePct,20,95),
  ladderMakerWaitMs:n('SCALP_LADDER_MAKER_WAIT_MS',5000,200,15000),
  ladderCapShare:n('SCALP_LADDER_CAP_SHARE',TRADER_LADDER.capShare,0.2,1.0),
  // SHORT ladder budget multiplier: the real account only (scalpLiveExecConfig SCALP_LIVE_SHORT_SIZE_MULT, user 2026-12-08
  // 23:45); the testnet keeps 1 (no env reads it here) so its shorts stay the comparison.
  ladderShortSizeMult:1,
  // Validated profit-maximization package (20% partial TP1 + fee-net breakeven + 0.4% trailing runner, max 2h hold): default ON on both TESTNET & LIVE.
  ladderPartialTrail:!['off','false','0','no'].includes(String(env.SCALP_LADDER_PARTIAL_TRAIL??'on').trim().toLowerCase()),
  ladderPartialPct:n('SCALP_LADDER_PARTIAL_PCT',20,10,80),
  ladderTrailPct:n('SCALP_LADDER_TRAIL_PCT',0.4,0.2,5),
  ladderRunnerMaxHoldMin:n('SCALP_LADDER_RUNNER_MAX_HOLD_MIN',120,15,720),
  // EU session (KST 17-23) short entry floor (#479, 80). Default 0 = off since 2026-12-08 (user-approved, after the 14-day
  // server replay of the daily backtest; the behaviour before #479). SCALP_EU_SHORT_MIN_SCORE=80 turns it back on (a floor
  // at or below minScore does nothing). The real-account scalp inherits this value.
  euShortMinScore:n('SCALP_EU_SHORT_MIN_SCORE',0,0,100),
  // Backtest-validated (446 trades: B_LONG +$315 PF 4.55 vs B_SHORT -$83 PF 0.76): block B-grade SHORT while keeping B-grade LONG.
  blockBShort:!['off','false','0','no'].includes(String(env.SCALP_BLOCK_B_SHORT??'on').trim().toLowerCase()),
  // Backtest-validated (2026-12-09 3,615-run walk-forward): skip confirmed <3.5% SHORT pumps (e.g. ALLO +3.48%).
  shortMinMovePct:n('SCALP_SHORT_MIN_MOVE_PCT',3.5,0,20),
  // CRIME_RADAR testnet auto-trading: default OFF (alert/observe only after 0W/6L -$43.59); set SCALP_CRIME_RADAR_TRADE=on to re-enable.
  crimeRadarTrade:['on','true','1','yes'].includes(String(env.SCALP_CRIME_RADAR_TRADE??'').trim().toLowerCase()),
  // Crime Radar defensive entry & deep-add guard: 'block' (TESTNET default), 'observe' (LIVE default), or 'off'.
  crimeGuardMode:crimeGuardModeOf(env.SCALP_CRIME_GUARD,'block'),
  crimeGuardMinScore:n('SCALP_CRIME_GUARD_MIN_SCORE',75,50,95),
  // Delay 2nd/3rd/4th ladder adds by 30s when 5m candle is an adverse marubozu (>65% body) or real-time CVD explodes against us.
  ladderDelayAdverse:!['off','false','0','no'].includes(String(env.SCALP_LADDER_DELAY_ADVERSE??'on').trim().toLowerCase()),
  ladderDelayMinStep:n('SCALP_LADDER_DELAY_MIN_STEP',2,2,4),
  // 5 s since 2026-12-16 (Sung "둘 다 5초로": the Gate real account and 가상 Gate; was 30 s, never tested as a length).
  ladderDelayMs:n('SCALP_LADDER_DELAY_MS',5000,5000,180000),
  // 4H/1H high sweep + RSI(14) bearish divergence (TESTNET separate category SWEEP_DIV; never on LIVE).
  sweepDivTrade:!['off','false','0','no'].includes(String(env.SCALP_SWEEP_DIV??'on').trim().toLowerCase()),
  sweepDivTiers:(String(env.SCALP_SWEEP_DIV_TIERS||'TOP,STRONG,VALID').split(',').map(s=>s.trim().toUpperCase()).filter(Boolean)),
  sweepDivLeverage:n('SCALP_SWEEP_DIV_LEVERAGE',5,1,20),
  sweepDivRiskPct:n('SCALP_SWEEP_DIV_RISK_PCT',1.0,0.2,5),
  sweepDivMaxHoldMs:n('SCALP_SWEEP_DIV_MAX_HOLD_HOURS',72,6,168)*3600_000,
  // Backtest-validated execution & concurrency rails (synced 2026-12-08: 446-trade replay PF 1.16 -> 11.08, H2 -$467 -> +$306).
  hardStopRoePct:n('SCALP_HARD_STOP_ROE_PCT',0,0,95),
  minFreeAccountMarginPct:n('SCALP_MIN_FREE_MARGIN_PCT',0,0,90),
  maxOpenWhenAdding:n('SCALP_MAX_OPEN_WHEN_ADDING',2,0,50),
  maxSpreadPct:n('SCALP_MAX_SPREAD_PCT',0.25,0,5),
  preFundingWindowMin:n('SCALP_PRE_FUNDING_WINDOW_MIN',15,0,60),
  preFundingExtremePct:n('SCALP_PRE_FUNDING_EXTREME_PCT',0.30,0,5),
  catalystGuard:!['off','false','0','no'].includes(String(env.SCALP_CATALYST_GUARD??'on').trim().toLowerCase()),
  scaleInRetrySlippagePct:n('SCALP_SCALE_IN_RETRY_SLIP_PCT',SCALP_REPEAT_SCALE_IN.retrySlippagePct,0.1,3)};
}
function crimeGuardModeOf(raw,fallback='observe'){
 const v=String(raw??'').trim().toLowerCase();
 if(['off','false','0','no'].includes(v))return 'off';
 if(['observe','log','audit','warn'].includes(v))return 'observe';
 if(['block','on','true','1','yes'].includes(v))return 'block';
 return fallback;
}

export const SCALP_LIVE_CONFIRM_TOKEN='REAL_MONEY_SCALP';
// Real-account scalp sizing and management = the testnet's (user 2026-12-01 09:31 / 09:35 "(나) 매매 방식까지 테스트넷과 똑같이:
// 카피식 추매와 한 코인 20% 한도까지 맞춥니다", "리스크 감수를 할거고 남은 증거금을 실시간으로 계산해서 매매를 하도록 해", "진행해 이제"):
// TRADER_LADDER by default (SCALP_LIVE_MANAGEMENT=CURRENT goes back), 20 % per coin / 60 % in all (testnet SCALP_MAX_MARGIN_PCT /
// SCALP_MAX_TOTAL_MARGIN_PCT defaults), sized on the account's available margin read at every entry and add, capped at $2,500 by default (user 2026-12-03).
// The live-only rails (double opt-in, 20 % free margin, 10 % day loss, 85 % ROE venue stop, spread / funding guards,
// no pump trades) are unchanged.
// shortSizeMult (user 2026-12-08 23:45 "1번(실계좌만 숏 0.5배)으로 진행", daily backtest v5 shortHalf: net 289.5 -> 220.2,
// PF 1.68 -> 1.88, worst trade −54.2 -> −32.6, MDD −62.2 -> −36.6): a real-account SHORT ladder's budget x 0.5 (every step).
export const SCALP_LIVE_DEFAULTS=Object.freeze({management:SCALP_MANAGEMENTS.LADDER,capitalBasis:'AVAILABLE',balanceCapUSD:2500,maxMarginPct:40,maxTotalMarginPct:90,shortSizeMult:0.5});
export const SCALP_LIVE_SCORE_TIER_MULTS=Object.freeze({B:0.5,'B+':0.75,A:1.0,'A+':1.25,S:1.4});
export const SCALP_LIVE_LADDER_STEPS=Object.freeze([2,2,4,6]);
/** SCALP_LIVE_CAPITAL_BASIS: AVAILABLE (default; the free margin now) or EQUITY (the account equity). Anything else = AVAILABLE,
 * never more than the equity basis. */
export function scalpLiveCapitalBasis(value){
 return /^(?:EQUITY|BALANCE|TOTAL)$/i.test(String(value??'').trim())?'EQUITY':'AVAILABLE';
}
/** SCALP_LIVE_MANAGEMENT: TRADER_LADDER (default) | CURRENT (the live management before 2026-12-01). */
export function scalpLiveManagementOf(value){
 return String(value??'').trim().toUpperCase()===SCALP_MANAGEMENTS.CURRENT?SCALP_MANAGEMENTS.CURRENT:SCALP_MANAGEMENTS.LADDER;
}
/** The ladder budget multiplier of one side: SHORT x config.ladderShortSizeMult (0 < x <= 1; the real account's
 * SCALP_LIVE_SHORT_SIZE_MULT, default 0.5), LONG and a config without it 1. Never above 1. It goes on the grade x session
 * multiplier BEFORE the per-symbol cap (planLadder; the replay's sideMult in daily_backtest simulateLadderReplay). */
export function scalpLadderSideMult(config,direction){
 if(direction!=='SHORT')return 1;
 const m=Number(config?.ladderShortSizeMult);
 return Number.isFinite(m)&&m>0?Math.min(1,m):1;
}
/** The TRADER_LADDER size multiplier of a new entry (#ladderPlan sizeMult): grade x EU session (4 decimals, as before), then
 * on the real account (live) x the side multiplier (scalpLadderSideMult); planLadder caps the result at 1 / capShare
 * (maxCapUSD), so the order is daily_backtest simulateLadderReplay's: min(grade x session x side, 1 / capShare). */
export function scalpLadderSizeMult({euMult=1,tierMult=1,direction=null,config=null,live=false,tail=false}={}){
 const sideMult=live===true?scalpLadderSideMult(config,direction):1;
 const baseMult=+(Number(euMult)*Number(tierMult)).toFixed(4),t=Number(config?.tailSizeMult),tailMult=tail===true&&t>0&&t<1?t:1,cut=sideMult*tailMult;
 return {sideMult,...(tailMult<1?{tailMult}:{}),baseMult,sizeMult:cut<1?+(baseMult*cut).toFixed(6):baseMult};
}
function parseLadderSteps(raw,fallback){
 if(raw==null||String(raw).trim()==='')return [...fallback];
 const arr=String(raw).split(',').map(v=>Number(v.trim())).filter(v=>Number.isFinite(v)&&v>0);
 return arr.length>=2&&arr.length<=8?arr:[...fallback];
}
// The env names read by the real-account scalp for its size, management and rails: a set one replaces the default above
// (report: names only, never values of anything else).
// The live-only names first, then the ones shared with the testnet that the live config inherits (the ladder, its final line,
// the stop switch, leverage, score sizing, maker orders). One string: env names are not reason codes (tests/scalp_reasons).
export const SCALP_LIVE_SIZING_ENV=Object.freeze(`SCALP_LIVE_MANAGEMENT SCALP_LIVE_CAPITAL_BASIS SCALP_LIVE_CAPITAL_CAP_USD SCALP_LIVE_MAX_MARGIN_PCT SCALP_LIVE_MAX_TOTAL_MARGIN_PCT SCALP_LIVE_SHORT_SIZE_MULT
 SCALP_LIVE_TARGET_MARGIN_PCT SCALP_LIVE_MIN_SCORE SCALP_LIVE_MAX_OPEN SCALP_LIVE_MAX_SAME_SIDE SCALP_LIVE_MAX_OPEN_WHEN_ADDING SCALP_LIVE_DAILY_REALIZED_LOSS_PCT SCALP_LIVE_DAILY_LOSS_PCT SCALP_LIVE_HARD_STOP_ROE_PCT SCALP_LIVE_MIN_FREE_MARGIN_PCT
 SCALP_LIVE_MAX_SPREAD_PCT SCALP_LIVE_PRE_FUNDING_WINDOW_MIN SCALP_LIVE_PRE_FUNDING_EXTREME_PCT SCALP_LIVE_SCALE_IN_MARKET_FALLBACK SCALP_LIVE_SCALE_IN_RETRY_SLIP_PCT SCALP_LIVE_PUMP_ALERTS
 SCALP_LIVE_LADDER_STEPS SCALP_LIVE_LADDER_SPACING_MIN_PCT SCALP_LIVE_LADDER_SPACING_ATR_MULT SCALP_LIVE_LADDER_CAP_SHARE SCALP_LIVE_LADDER_TP_PCT SCALP_LIVE_LADDER_PARTIAL_TRAIL SCALP_LIVE_LADDER_PARTIAL_PCT SCALP_LIVE_LADDER_TRAIL_PCT SCALP_LIVE_LADDER_MAX_HOLD_MIN SCALP_LIVE_LADDER_FULL_STEP_MAX_HOLD_MIN SCALP_LIVE_LADDER_DELAY_MIN_STEP SCALP_LIVE_FULL_STEP_FINAL_LINE_ROE_PCT SCALP_LIVE_SHORT_MIN_MOVE_PCT SCALP_LIVE_CRIME_GUARD SCALP_LIVE_SESSION_EU_MULT SCALP_LADDER_PARTIAL_PCT SCALP_LADDER_TRAIL_PCT SCALP_LADDER_RUNNER_MAX_HOLD_MIN
 SCALP_STOP_LOSS SCALP_EMERGENCY_STOP_ROE_PCT SCALP_LADDER_FULL_STEP_FINAL_LINE_ROE_PCT SCALP_LADDER_SPACING_MIN_PCT SCALP_LADDER_TP_PCT SCALP_LADDER_MAX_HOLD_MIN SCALP_LADDER_FULL_STEP_MAX_HOLD_MIN SCALP_LADDER_DELAY_MIN_STEP SCALP_LADDER_MAKER_WAIT_MS SCALP_LEVERAGE SCALP_ADAPTIVE_LEVERAGE
 SCALP_MIN_SCORE SCALP_EU_SHORT_MIN_SCORE SCALP_SHORT_MIN_MOVE_PCT SCALP_CRIME_GUARD SCALP_SCORE_TIERS SCALP_SCORE_TIER_SIZING SCALP_SESSION_WEIGHTING SCALP_SESSION_EU_MULT SCALP_SESSION_US_MULT SCALP_MAKER_ENTRY SCALP_MAKER_EXIT SCALP_RISK_PCT SCALP_CATALYST_GUARD`.split(/\s+/).filter(Boolean));

/** Dedicated real-money scalp config (default OFF): requires BOTH SCALP_LIVE_MODE=LIVE AND SCALP_LIVE_CONFIRM=REAL_MONEY_SCALP.
 * Completely independent from testnet SCALP_EXEC_MODE so testnet verification runs undisturbed alongside live pilot rails. */
export function scalpLiveExecConfig(env=process.env,{v8Entries=false}={}){
 const base=scalpExecConfig({...env,SCALP_EXEC_MODE:'TESTNET'});
 const n=(k,d,lo,hi)=>{const v=Number(env[k]);return env[k]!==undefined&&env[k]!==''&&Number.isFinite(v)&&v>=lo&&v<=hi?v:d};
 const hasEnv=k=>env[k]!==undefined&&String(env[k]).trim()!=='';
 const raw=String(env.SCALP_LIVE_MODE??'').trim().toUpperCase();
 const confirmed=String(env.SCALP_LIVE_CONFIRM??'').trim()===SCALP_LIVE_CONFIRM_TOKEN;
 const wantLive=raw==='LIVE';
 const mode=wantLive&&confirmed?'LIVE':'OFF';
 const refused=wantLive&&!confirmed?'LIVE_CONFIRM_REQUIRED':(raw===''||raw==='OFF'||raw==='LIVE'?null:'MODE_INVALID');
 const management=scalpLiveManagementOf(env.SCALP_LIVE_MANAGEMENT);
 const hasBaseSpacing=hasEnv('SCALP_LADDER_SPACING_MIN_PCT');
 const legacy={
  ...base,
  mode,
  refused,
  allowLive:mode==='LIVE',
  // Default $2,500 cap (user 2026-12-03); set SCALP_LIVE_CAPITAL_CAP_USD=0 for uncapped available margin.
  balanceCapUSD:n('SCALP_LIVE_CAPITAL_CAP_USD',SCALP_LIVE_DEFAULTS.balanceCapUSD,0,1e7),
  capitalBasis:scalpLiveCapitalBasis(env.SCALP_LIVE_CAPITAL_BASIS),
  minScore:n('SCALP_LIVE_MIN_SCORE',base.minScore,0,100),
  // Compounding LIVE slot policy (user 2026-12-02): up to 3 active non-runner coins when all are at step 1,
  // tightening automatically to 2 whenever any open ladder has entered step 2+ (maxOpenWhenAdding=2).
  maxOpen:n('SCALP_LIVE_MAX_OPEN',3,0,200),
  maxSameSide:n('SCALP_LIVE_MAX_SAME_SIDE',3,0,50),
  maxOpenWhenAdding:n('SCALP_LIVE_MAX_OPEN_WHEN_ADDING',2,0,50),
  maxMarginPct:n('SCALP_LIVE_MAX_MARGIN_PCT',SCALP_LIVE_DEFAULTS.maxMarginPct,1,50),
  maxTotalMarginPct:n('SCALP_LIVE_MAX_TOTAL_MARGIN_PCT',SCALP_LIVE_DEFAULTS.maxTotalMarginPct,1,95),
  // The CURRENT management's open-risk budget only (entry OPEN_RISK_LIMIT and repeat scale-in room, % of the basis). Since
  // 2026-12-01 it no longer sets the day stop: that is dailyRealizedLossPct below.
  dailyLossPct:n('SCALP_LIVE_DAILY_LOSS_PCT',3,0.5,15),
  // Day stop: today's (KST) closed scalp trades net of fees, open positions left out, reaching this % of equity -> pause new entries.
  dailyRealizedLossPct:n('SCALP_LIVE_DAILY_REALIZED_LOSS_PCT',10,1,20),
  profitOnlyTargetMarginPct:n('SCALP_LIVE_TARGET_MARGIN_PCT',3.0,0.5,10),
  // Exchange-side catastrophic STOP_MARKET safety net on BingX servers when local reconcile/network stalls.
  hardStopRoePct:n('SCALP_LIVE_HARD_STOP_ROE_PCT',85,50,95),
  // Reserve >= 20% free real-account margin as live exchange safety floor across all concurrent positions.
  minFreeAccountMarginPct:n('SCALP_LIVE_MIN_FREE_MARGIN_PCT',20,0,90),
  // Live execution quality guards: filter thin alt spreads and pre-settlement extreme funding bleed.
  maxSpreadPct:n('SCALP_LIVE_MAX_SPREAD_PCT',0.25,0,5),
  preFundingWindowMin:n('SCALP_LIVE_PRE_FUNDING_WINDOW_MIN',15,0,60),
  preFundingExtremePct:n('SCALP_LIVE_PRE_FUNDING_EXTREME_PCT',0.30,0,5),
  // Bounded IOC slippage on live scale-in instead of blind MARKET fallback on thin books.
  scaleInMarketFallback:['on','true','1','yes'].includes(String(env.SCALP_LIVE_SCALE_IN_MARKET_FALLBACK??'').trim().toLowerCase()),
  scaleInRetrySlippagePct:n('SCALP_LIVE_SCALE_IN_RETRY_SLIP_PCT',1.1,0.2,3),
  pumpAlerts:!['off','false','0','no'].includes(String(env.SCALP_LIVE_PUMP_ALERTS??'off').trim().toLowerCase()),
  // 알림 역매매·단기 is TESTNET only: never on the real account, whatever the env says (no switch reads it here).
  pumpQuick:false,pumpQuickSides:[],
  pumpStrategy:SCALP_PUMP_STRATEGIES.REVERSAL,
  pumpImmediate:false,
  sweepDivTrade:false,
  // 0.80 capShare on 40% ceiling (base A=32%): lets B(28.8%)/B+(32%)/A(32%)/A+(40%)/S(40%) differentiate without clamping A+/S,
  // and lets 3 step-1 coins fit cleanly under the 90% total margin cap.
  ladderCapShare:n('SCALP_LIVE_LADDER_CAP_SHARE',0.80,0.2,1.0),
  // SHORT ladder budget x 0.5 by default (SCALP_LIVE_DEFAULTS.shortSizeMult); 0.1~1, out of range or not a number = 0.5,
  // so a typo never makes it larger. On new entries only: an open ladder keeps the unit it was planned with.
  ladderShortSizeMult:n('SCALP_LIVE_SHORT_SIZE_MULT',SCALP_LIVE_DEFAULTS.shortSizeMult,0.1,1),
  scoreTierMults:{...SCALP_LIVE_SCORE_TIER_MULTS},
  // Baseline for ladders opened before the v8 rollout and for the locked A/B/C study.
  ladderSteps:parseLadderSteps(env.SCALP_LIVE_LADDER_STEPS,SCALP_LIVE_LADDER_STEPS),
  ladderSpacingMinPct:n('SCALP_LIVE_LADDER_SPACING_MIN_PCT',hasBaseSpacing?base.ladderSpacingMinPct:3.0,.3,10),
  ladderSpacingAtrMult:n('SCALP_LIVE_LADDER_SPACING_ATR_MULT',1.1,0.5,3),
  ladderTpNetPct:n('SCALP_LIVE_LADDER_TP_PCT',0.8,0.1,5),
  ladderPartialTrail:!['off','false','0','no'].includes(String(env.SCALP_LIVE_LADDER_PARTIAL_TRAIL??'on').trim().toLowerCase()),
  ladderPartialPct:n('SCALP_LIVE_LADDER_PARTIAL_PCT',30,10,80),
  ladderTrailPct:n('SCALP_LIVE_LADDER_TRAIL_PCT',0.5,0.2,5),
  ladderMaxHoldMin:n('SCALP_LIVE_LADDER_MAX_HOLD_MIN',hasEnv('SCALP_LADDER_MAX_HOLD_MIN')?base.ladderMaxHoldMin:1440,60,10080),
  ladderFullStepMaxHoldMin:n('SCALP_LIVE_LADDER_FULL_STEP_MAX_HOLD_MIN',hasEnv('SCALP_LADDER_FULL_STEP_MAX_HOLD_MIN')?base.ladderFullStepMaxHoldMin:480,0,10080),
  ladderDelayMinStep:n('SCALP_LIVE_LADDER_DELAY_MIN_STEP',3,2,4),
  ladderFullStepFinalLineRoePct:n('SCALP_LIVE_FULL_STEP_FINAL_LINE_ROE_PCT',base.emergencyStopRoePct,20,95),
  shortMinMovePct:n('SCALP_LIVE_SHORT_MIN_MOVE_PCT',0,0,20),
  crimeGuardMode:crimeGuardModeOf(env.SCALP_LIVE_CRIME_GUARD,'observe'),
  sessionEuMult:n('SCALP_LIVE_SESSION_EU_MULT',1.0,0.25,1.5),
  // TRADER_LADDER by default since 2026-12-01; SCALP_LIVE_MANAGEMENT=CURRENT goes back. liveLadder is set here only.
  liveLadder:management===SCALP_MANAGEMENTS.LADDER,
  management,
 };
 if(!v8Entries||!legacy.liveLadder)return legacy;
 // Pin the approved live package independently of later testnet experiments.
 return {...legacy,
  legacyLadderRules:ladderPositionRules(legacy),
  ladderSteps:parseLadderSteps(env.SCALP_LIVE_LADDER_STEPS,[1,2,3,6]),
  ladderPartialPct:n('SCALP_LIVE_LADDER_PARTIAL_PCT',20,10,80),
  ladderTrailPct:n('SCALP_LIVE_LADDER_TRAIL_PCT',0.4,0.2,5),
  ladderMaxHoldMin:n('SCALP_LIVE_LADDER_MAX_HOLD_MIN',hasEnv('SCALP_LADDER_MAX_HOLD_MIN')?base.ladderMaxHoldMin:960,60,10080),
  ladderFullStepMaxHoldMin:n('SCALP_LIVE_LADDER_FULL_STEP_MAX_HOLD_MIN',hasEnv('SCALP_LADDER_FULL_STEP_MAX_HOLD_MIN')?base.ladderFullStepMaxHoldMin:240,0,10080),
  ladderDelayMinStep:n('SCALP_LIVE_LADDER_DELAY_MIN_STEP',2,2,4),
  ladderFullStepFinalLineRoePct:n('SCALP_LIVE_FULL_STEP_FINAL_LINE_ROE_PCT',60,20,95),
  shortMinMovePct:n('SCALP_LIVE_SHORT_MIN_MOVE_PCT',3.5,0,20),
 };
}
function ladderPositionRules({ladderPartialPct,ladderTrailPct,ladderDelayMinStep,ladderFullStepMaxHoldMin}){
 return {ladderPartialPct,ladderTrailPct,ladderDelayMinStep,ladderFullStepMaxHoldMin};
}

/** What the real-account scalp applies (report / screen): the values in force and which env names replaced a default. */
export function scalpLiveConfigSummary(c,env=process.env){
 const set=k=>env?.[k]!==undefined&&String(env[k]).trim()!=='';
 return {mode:c?.mode??'OFF',refused:c?.refused??null,management:c?.management??null,capitalBasis:c?.capitalBasis??null,balanceCapUSD:Number(c?.balanceCapUSD)>0?Number(c.balanceCapUSD):null,
  maxMarginPct:c?.maxMarginPct??null,maxTotalMarginPct:c?.maxTotalMarginPct??null,minScore:c?.minScore??null,dailyRealizedLossPct:c?.dailyRealizedLossPct??null,dailyLossPct:c?.dailyLossPct??null,maxOpen:c?.maxOpen??null,maxSameSide:c?.maxSameSide??null,maxOpenWhenAdding:c?.maxOpenWhenAdding??null,
  hardStopRoePct:c?.hardStopRoePct??null,minFreeAccountMarginPct:c?.minFreeAccountMarginPct??null,maxSpreadPct:c?.maxSpreadPct??null,stopLossEnabled:c?.stopLossEnabled!==false,
  finalLineRoePct:c?.emergencyStopRoePct??null,fullStepFinalLineRoePct:c?.ladderFullStepFinalLineRoePct??null,shortMinMovePct:c?.shortMinMovePct??null,crimeGuardMode:c?.crimeGuardMode??null,
  ladderSteps:[...(c?.ladderSteps??TRADER_LADDER.steps)],ladderCapShare:c?.ladderCapShare??TRADER_LADDER.capShare??1,ladderShortSizeMult:scalpLadderSideMult(c,'SHORT'),ladderSpacingMinPct:c?.ladderSpacingMinPct??null,ladderSpacingAtrMult:c?.ladderSpacingAtrMult??TRADER_LADDER.spacingAtrMult,ladderTpNetPct:c?.ladderTpNetPct??null,ladderMaxHoldMin:c?.ladderMaxHoldMin??null,ladderFullStepMaxHoldMin:c?.ladderFullStepMaxHoldMin??null,ladderDelayMinStep:c?.ladderDelayMinStep??null,
  ladderPartialTrail:c?.ladderPartialTrail===true,ladderPartialPct:c?.ladderPartialPct??null,ladderTrailPct:c?.ladderTrailPct??null,ladderRunnerMaxHoldMin:c?.ladderRunnerMaxHoldMin??null,
  scoreTierMults:c?.scoreTierMults?{...c.scoreTierMults}:null,
  pumpAlerts:c?.pumpAlerts===true,pumpQuick:c?.pumpQuick===true,scaleInMarketFallback:c?.scaleInMarketFallback!==false,scaleInRetrySlippagePct:c?.scaleInRetrySlippagePct??null,
  defaults:{...SCALP_LIVE_DEFAULTS},envOverrides:SCALP_LIVE_SIZING_ENV.filter(set)};
}

/** Backtest-validated session size multiplier (40 coins, Train/OOS): EU(08-14 UTC / 17-23 KST) 0.5x, US/Late(14-24 UTC / 23-09 KST) 1.15x, Asia 1.0x. */
export function scalpSessionMultiplier(now=Date.now(),config={}){
 if(config?.sessionWeighting===false)return {session:'OFF',labelKo:'',mult:1};
 const utcH=new Date(now).getUTCHours();
 if(utcH>=8&&utcH<14){
  const mult=Number.isFinite(Number(config?.sessionEuMult))?Number(config.sessionEuMult):0.5;
  return {session:'EUROPE',labelKo:'유럽장',mult};
 }
 if(utcH>=14){
  const mult=Number.isFinite(Number(config?.sessionUsMult))?Number(config.sessionUsMult):1.15;
  return {session:'US',labelKo:'미국·야간장',mult};
 }
 return {session:'ASIA',labelKo:'아시아장',mult:1};
}

/** Backtest-validated confirmed-bounce sizing (C7): >=20% bounce -> 1.35x, <20% -> 0.8x (Train PF 2.29, OOS PF 3.36, MDD -10.3%). */
export function scalpBounceMultiplier(retracedPct,config={}){
 if(config?.bounceSizing===false||!Number.isFinite(Number(retracedPct)))return {active:false,confirmed:false,mult:1,retracedPct:null};
 const thresh=Number.isFinite(Number(config?.bounceThresholdPct))?Number(config.bounceThresholdPct):20;
 const hi=Number.isFinite(Number(config?.bounceHighMult))?Number(config.bounceHighMult):1.35;
 const lo=Number.isFinite(Number(config?.bounceLowMult))?Number(config.bounceLowMult):0.8;
 const r=Number(retracedPct),confirmed=r>=thresh;
 return {active:true,confirmed,mult:confirmed?hi:lo,retracedPct:+r.toFixed(1)};
}

/** Score-tier sizing by grade (user 2026-11-25 08:28): B 0.75x, B+ 0.9x, A 1.0x, A+ 1.2x, S 1.4x (initial margin cap fixed).
 * Below the gate it never sizes a trade (the gate skips first); it reads as B. */
export function scalpScoreTierMultiplier(score,config={}){
 if(config?.scoreTierSizing===false||!Number.isFinite(Number(score)))return {active:false,tier:null,mult:1};
 const mults=config?.scoreTierMults&&typeof config.scoreTierMults==='object'?config.scoreTierMults:SCALP_SCORE_TIER_MULTS;
 const g=scalpScoreGrade(score,{minScore:config?.minScore??SCALP_SCORE_DEFAULTS.minScore,scoreTiers:config?.scoreTiers}),tier=mults[g]!=null?g:'B';
 return {active:true,tier,mult:Number(mults[tier])||1};
}

/** Pillar 1 — Volatility-targeted leverage (5m ATR%): <1.2% -> base (10x), 1.2~2.0% -> min(base, 7x), >=2.0% -> min(base, 5x). */
export function scalpAdaptiveLeverage({atr,price,baseLeverage=10,maxLeverage=null,config={}}={}){
 const base=Math.max(1,Math.floor(pos(baseLeverage)??10));
 const clampMax=l=>pos(maxLeverage)?Math.max(1,Math.min(l,Math.floor(Number(maxLeverage)))):l;
 if(config?.adaptiveLeverage===false||!(pos(atr)&&pos(price)))return clampMax(base);
 const atrPct=Number(atr)/Number(price)*100;
 const target=atrPct>=2.0?Math.min(base,5):atrPct>=1.2?Math.min(base,7):base;
 return clampMax(target);
}

/** BingX (or Gate.io) USDT perpetuals by 24h quote volume (stock / fx 'NC*' and Gate.io TradFi contracts excluded), tradable via API. */
export function scalpUniverse(tickers,contracts,size=80){
 const out=[];
 for(const t of Array.isArray(tickers)?tickers:[]){
  const venueSymbol=String(t?.symbol||'');if(!/^[A-Z0-9]{1,20}-USDT$/.test(venueSymbol)||venueSymbol.startsWith('NC'))continue;
  const symbol=venueSymbol.replace('-USDT','USDT'),c=contracts?.get?.(symbol),quoteVolume=pos(t.quoteVolume);
  // Gate.io TradFi contracts (contract_type) join only through the testnet TradFi list, never the coin ranking.
  if(c?.tradable&&!c.tradfi&&quoteVolume)out.push({symbol,venueSymbol:c.venueSymbol||venueSymbol,quoteVolume});
 }
 return out.sort((a,b)=>b.quoteVolume-a.quoteVolume).slice(0,size);
}

/** 40/35/25 % of `total` on the lot grid. When a part is below the venue minimum the later targets
 * are merged into the earlier ones (3 -> 2 targets: 40/60 %, -> 1 target: all at TP1); null when
 * even the whole quantity is below the minimum. */
export function scalpSplits(total,step,minPart=0){
 const s=pos(step),n=s?Math.round(total/s+1e-9):0;if(!(n>0))return null;
 const str=String(step),dec=str.includes('e-')?Number(str.split('e-')[1]):(str.split('.')[1]||'').length,q=u=>Number(grid(u*s,step,'DOWN')??(u*s).toFixed(dec)),min=minPart-s*1e-6;
 for(const k of [3,2,1]){
  const a=k===1?n:Math.floor(n*.4),b=k===3?Math.floor(n*.35):k===2?n-a:0,c=k===3?n-a-b:0,parts=[a,b,c].map(q);
  if(parts.slice(0,k).every(p=>p>0&&p>=min))return {parts,targets:k,merged:k<3};
 }
 return null;
}

/** The order plan for a detected LONG or SHORT: price check, stop/targets on the tick grid, risk sizing,
 * splits, TP1 net RR (buildScalpPlan, as backtestScalp). Pure. */
function riskAtStop(direction,entry,stop,takerRate,costs=SCALP_EXEC_COSTS){
 const dir=dirOf(direction),slippage=costs.slippageBps/10000;
 const exit=stop*(1-dir*slippage);
 return Math.max(0,dir*(entry-exit)+takerRate*(entry+exit)+entry*(costs.fundingRate||0));
}

export function planScalpOrder({det,price,contract:c,equity,available=null,usedMargin=0,totalMarginCapUSD=null,leverage,config,costs=SCALP_EXEC_COSTS}){
 const fail=(reason,extra={})=>({ok:false,reasons:[reason],...extra});
 if(!pos(price))return fail('PRICE_UNAVAILABLE');
 const drift=Math.abs(price-det.entry),driftPct=drift/det.entry*100;
 // Only a drift away from the stop gets the move-scaled allowance; toward the stop the base 0.4 % / 1 ATR stays
 // (review 2026-11-17: a drift toward the stop shrinks the stop distance, which the RR check cannot see).
 const away=dirOf(det.direction)*(price-det.entry)>0;
 // Toward the stop = a better price (user 2026-11-17 "오히려 좋은 평단에선 매매를 해야"): allowed while the stop
 // distance left is at least stopKeepPct % of the planned one and 3 round-trip costs (risk sizing then buys more
 // with the same $ risk; the review's 0.04 % stop case stays out). stopKeepPct 0 = the old 0.4 % / 1 ATR.
 const planned=dirOf(det.direction)*(det.entry-det.stop),left=dirOf(det.direction)*(price-det.stop);
 if(!(planned>0))return fail('ENTRY_AT_OR_BEYOND_STOP'); // a stop on the wrong side (or missing) never plans
 const rt=price*(2*Math.max(costs.takerRate,pos(c?.takerFeeRate)??0)+2*costs.slippageBps/1e4+(costs.fundingRate||0));
 if(!away&&config.stopKeepPct>0&&driftPct>0){
  // The signal extreme (low / high) must still hold.
  const ext=Number(det.evidence?.extreme);
  if(Number.isFinite(ext)&&ext>0&&!(dirOf(det.direction)*(price-ext)>0))return fail('PRICE_DRIFT',{driftPct:+driftPct.toFixed(3),toward:'STOP',beyondExtreme:true});
  // stopKeepPct only applies when a protective stop is active (user 2026-11-20).
  if(config.stopLossEnabled!==false){
   // Never more than the planned distance; a planned stop already under 3 costs takes no move toward it.
   const need=Math.min(planned,Math.max(planned*config.stopKeepPct/100,3*rt));
   if(!(left>=need))return fail('PRICE_DRIFT',{driftPct:+driftPct.toFixed(3),toward:'STOP',stopLeftPct:planned>0?+(left/planned*100).toFixed(1):null,allowedPct:planned>0?+((planned-need)/det.entry*100).toFixed(3):null});
  }
 }else{
  const allowed=away?Math.max(config.maxDriftPct,(Number(det.evidence?.movePct)||0)*(config.driftMovePct||0)/100):config.maxDriftPct;
  // The ATR cap stays for ordinary moves; a drift within the move-scaled allowance is not held to it.
  if(driftPct>allowed||(allowed===config.maxDriftPct&&drift>det.atr*config.maxDriftAtr))return fail('PRICE_DRIFT',{driftPct:+driftPct.toFixed(3),allowedPct:+allowed.toFixed(3)});
 }
 const tick=c?.tickSize,step=c?.quantityStep;if(!pos(Number(tick))||!pos(Number(step)))return fail('CONTRACT_GRID_INVALID');
 const dir=dirOf(det.direction);
 // As backtestScalp: entry on the nearest tick, the stop rounded away from it (LONG down, SHORT up).
 const down=Number(grid(price,tick,'DOWN')),up=Number(grid(price,tick,'UP')),entry=price-down<=up-price?down:up,stop=Number(grid(det.stop,tick,awayMode(det.direction)));
 if(!(dir*(entry-stop)>0))return fail('ENTRY_AT_OR_BEYOND_STOP');
 const cost={...costs,takerRate:Math.max(costs.takerRate,pos(c.takerFeeRate)??0)};
 // When stop-loss is disabled, skip the virtual-stop RR floor and only require TP1 to cover round-trip costs (user 2026-11-20).
 const minNetRR=config.stopLossEnabled===false?0:config.minNetRR;
 const lev=pos(leverage)??1;
 if(det.twoPct){
  const stopDistPct=dir*(entry-stop)/entry*100;
  const minStopPct=Number(config.twoPctMinStopPct??TWO_PCT_DEFAULTS.minStopPct);
  const maxStopPct=Number(config.twoPctMaxStopPct??TWO_PCT_DEFAULTS.maxStopPct);
  const maxStopRoePct=Number(config.twoPctMaxStopRoePct??TWO_PCT_DEFAULTS.maxStopRoePct);
  if(stopDistPct<minStopPct)return fail('TWO_PCT_STOP_TOO_TIGHT');
  if(stopDistPct>Math.min(maxStopPct,maxStopRoePct/lev))return fail('TWO_PCT_STOP_TOO_WIDE');
 }
 let q;
 if(det.singleTarget===true||det.twoPct===true){
  const rawTp1=pos(det.targets?.[0]);
  const tp1=rawTp1?Number(grid(rawTp1,tick,towardMode(det.direction))):0;
  if(!(tp1>0&&dir*(tp1-entry)>0))return fail('TARGETS_NOT_BEYOND_EXECUTABLE_ENTRY');
  const roundTrip=entry*(2*cost.takerRate+(2*cost.slippageBps+Math.max(0,cost.spreadBps||0))/10000+Math.abs(cost.fundingRate||0));
  const rawTp2=det.targets?.length>=2?pos(det.targets[1]):null;
  const tp2=rawTp2?Number(grid(rawTp2,tick,towardMode(det.direction))):0;
  const hasTwo=tp2>0&&dir*(tp2-tp1)>0&&dir*(tp1-entry)>roundTrip;
  const tp1RR=(dir*(tp1-entry)-roundTrip)/(Math.abs(entry-stop)+roundTrip);
  const estRR=hasTwo?(dir*(tp2-entry)-roundTrip)/(Math.abs(entry-stop)+roundTrip):tp1RR;
  if(!(estRR>=minNetRR))return fail('TP1_NET_RR_BELOW_MINIMUM',{netRR:Number.isFinite(estRR)?estRR:null});
  q={ok:true,targets:hasTwo?[tp1,tp2]:[tp2>0&&dir*(tp2-entry)>0?tp2:tp1],estimatedNetRR:estRR};
 }else{
  // Targets and the TP1 net RR do not depend on the quantity: checked on a 20-lot sample.
  q=buildScalpPlan({signal:{...det,stop},estimate:{eligible:true,tickSize:tick,quantityStep:step,entryBasis:entry,quantity:Number(step)*20,minNotional:0,minQuantity:0},costs:cost,minNetRR});
  // A-2: When favorable drift pushed live entry near/past 38.2% TP1, auto-shift targets up the Fibonacci ladder ([50/61.8/78.6] -> [61.8/78.6/100]).
  if(!q.ok&&config.autoShiftTargets!==false&&(q.reasons[0]==='TARGETS_NOT_BEYOND_EXECUTABLE_ENTRY'||(away&&q.reasons[0]==='TP1_NET_RR_BELOW_MINIMUM'))){
   const ext=Number(det.evidence?.extreme),org=Number(det.evidence?.origin),mv=Number.isFinite(ext)&&Number.isFinite(org)?dir*(org-ext):0;
   if(mv>0){
    for(const ladder of [[.5,.618,.786],[.618,.786,1]]){
     const shifted=ladder.map(f=>ext+dir*f*mv);
     if(shifted.some(t=>dir*(t-entry)<=0))continue;
     const retry=buildScalpPlan({signal:{...det,stop,targets:shifted},estimate:{eligible:true,tickSize:tick,quantityStep:step,entryBasis:entry,quantity:Number(step)*20,minNotional:0,minQuantity:0},costs:cost,minNetRR});
     if(retry.ok){q=retry;break}
    }
   }
  }
  if(!q.ok)return fail(q.reasons[0],{netRR:q.estimatedNetRR??null});
 }
 if(!pos(equity))return fail('NO_BALANCE');
 const riskUSD=equity*config.riskPct/100,scaleIn=(det.singleTarget===true||det.twoPct===true)?false:config.scaleIn===true;
 const assumedEntry=entry*(1+dir*cost.slippageBps/10000);
 const riskUnit=scaleIn||det.twoPct||det.sweepDiv||det.boxRetest?riskAtStop(det.direction,assumedEntry,stop,cost.takerRate,cost):dir*(entry-stop);
 // Each unit of the initial entry reserves the same notional at the worst permitted add price.
 const worstAdd=stop+(assumedEntry-stop)*SCALP_SCALE_IN.far;
 const addRiskUnit=scaleIn?assumedEntry/worstAdd*riskAtStop(det.direction,worstAdd,stop,cost.takerRate,cost):0;
 let qty,capped=false;
 const cap=Math.min(equity*config.maxMarginPct/100,(totalMarginCapUSD??equity*config.maxTotalMarginPct/100)-usedMargin,available!=null?available*.9:Infinity)/(scaleIn?2:1);
 if(!(cap>0))return fail('MARGIN_CAP');
 // Pillar 3: In profit-only (no-stop) mode, size by target initial margin (% of equity, scaled by effective riskPct ratio)
 // rather than a phantom virtual-stop distance that starved high-score wide-move setups ($17-$40) while maxing out tiny-1R B-grades.
 const rawTargetMarginPct=config.stopLossEnabled===false?Number(config.profitOnlyTargetMarginPct):0;
 if(Number.isFinite(rawTargetMarginPct)&&rawTargetMarginPct>0){
  const riskRatio=Number(config.riskPct)>0?Number(config.riskPct)/SCALP_BASE_RISK_PCT:1;
  const targetMargin=equity*(rawTargetMarginPct*riskRatio)/100;
  qty=targetMargin*lev/entry;
 }else{
  qty=riskUSD/(riskUnit+addRiskUnit);
 }
 if(qty*entry/lev>cap){qty=cap*lev/entry;capped=true}
 qty=Number(grid(qty*(1+1e-9),step,'DOWN'))||0;
 const minPart=Number(grid(Math.max(Number(c.minQuantityBase)||0,(Number(c.minNotionalUSDT)||0)/entry*1.02,Number(step)),step,'UP'))||Number(step);
 const splitTwoPct=()=>{
  if(!(qty>=minPart-Number(step)*1e-6&&qty>0))return null;
  if(q.targets.length>=2){
   const q1=Number(grid(qty*0.5,step,'DOWN'))||0;
   const q2=Number(grid(qty-q1,step,'DOWN'))||0;
   if(q1>=minPart-Number(step)*1e-6&&q2>=minPart-Number(step)*1e-6&&q1>0&&q2>0)return {parts:[q1,q2,0],targets:2,merged:false};
   q.targets=[q.targets[q.targets.length-1]];
   return {parts:[qty,0,0],targets:1,merged:true};
  }
  return {parts:[qty,0,0],targets:1,merged:false};
 };
 const split=(det.singleTarget===true||det.twoPct===true)?splitTwoPct():scalpSplits(qty,step,minPart);
 if(!split)return fail(capped?'MARGIN_CAP':'QUANTITY_BELOW_MINIMUM');
 return {ok:true,entry,stop,targets:q.targets,qty,parts:split.parts,targetCount:split.targets,merged:split.merged,minPart,leverage:lev,
  riskUSD:qty*riskUnit,marginUSD:qty*entry/lev,capped,netRR:q.estimatedNetRR,driftPct:+driftPct.toFixed(3),takerRate:cost.takerRate,
  scaleIn:scaleIn?{version:SCALP_SCALE_IN.version,state:'WATCH',riskPct:config.riskPct,budgetUSD:riskUSD,minPart,
   minNotional:pos(c.minNotionalUSDT)||0}:null};
}
function twoPctResizeParts(qty,step,targetCount){
 if(targetCount>=2){
  const q1=Number(grid(qty*0.5,step,'DOWN'))||0,q2=Number(grid(qty-q1,step,'DOWN'))||0;
  if(q1>0&&q2>0)return [q1,q2,0];
 }
 return [qty,0,0];
}
/** 알림 역매매·단기 order plan (pure): entry at the nearest tick of the live price, the stop slPct % away (rounded away from
 * the entry: LONG down, SHORT up), one take-profit tpPct % away (rounded toward the entry), quantity = marginUSD x
 * leverage / entry rounded DOWN to the lot step (never more than the fixed margin). The leverage is capped so the stop
 * stays within maxStopRoePct of ROE. Below the venue minimum (quantity or notional): PUMP_QUICK_BELOW_MINIMUM, never
 * raised. Fees, slippage and spread of SCALP_EXEC_COSTS are in riskUSD and netRR. */
export function planPumpQuick({direction,price,contract:c,marginUSD,leverage,tpPct,slPct,maxStopRoePct=PUMP_QUICK_DEFAULTS.maxStopRoePct,costs=SCALP_EXEC_COSTS}){
 const fail=(reason,detail=null)=>({ok:false,reason,detail});
 if(direction!=='LONG'&&direction!=='SHORT')return fail('SIDE_OFF');
 if(!pos(price))return fail('PRICE_UNAVAILABLE');
 const tick=c?.tickSize,step=c?.quantityStep;if(!pos(Number(tick))||!pos(Number(step)))return fail('CONTRACT_GRID_INVALID');
 const sl=pos(slPct),tpP=pos(tpPct),margin=pos(marginUSD);if(!sl||!tpP||!margin)return fail('ENTRY_SETUP_FAILED','설정값 없음');
 const dir=dirOf(direction),lev=Math.max(1,Math.min(Math.floor(pos(leverage)??1),Math.floor((pos(maxStopRoePct)??75)/sl)||1));
 const down=Number(grid(price,tick,'DOWN')),up=Number(grid(price,tick,'UP')),entry=price-down<=up-price?down:up;
 if(!(entry>0))return fail('PRICE_UNAVAILABLE');
 // Binary noise off first (96.5 x 0.94 must stay 90.71, not 90.70999… -> one tick lower), then the side's rounding.
 const fix=v=>Number(Number(v).toPrecision(12));
 const stop=Number(grid(fix(entry*(1-dir*sl/100)),tick,awayMode(direction))),tp=Number(grid(fix(entry*(1+dir*tpP/100)),tick,towardMode(direction)));
 if(!(stop>0)||!(dir*(entry-stop)>0))return fail('ENTRY_AT_OR_BEYOND_STOP');
 if(!(tp>0)||!(dir*(tp-entry)>0))return fail('TARGETS_NOT_BEYOND_EXECUTABLE_ENTRY');
 const qty=Number(grid(fix(margin*lev/entry),step,'DOWN'))||0;
 const minQty=pos(Number(c.minQuantityBase))??0,minNotional=pos(Number(c.minNotionalUSDT))??0;
 const minPart=Math.max(minQty,minNotional>0?Number(grid(fix(minNotional/entry),step,'UP'))||0:0);
 if(!(qty>0)||qty<minQty-Number(step)*1e-6||qty*entry<minNotional-1e-9)
  return fail('PUMP_QUICK_BELOW_MINIMUM',`${qty}개 · 최소 ${minQty||'—'}개 · $${minNotional||'—'}`);
 const takerRate=Math.max(costs.takerRate,pos(c.takerFeeRate)??0);
 const riskUnit=riskAtStop(direction,entry,stop,takerRate,costs);
 const rewardUnit=dir*(tp-entry)-takerRate*(entry+tp)-entry*((2*costs.slippageBps+costs.spreadBps)/1e4);
 return {ok:true,entry,stop,targets:[tp],parts:[qty,0,0],targetCount:1,merged:false,qty,minPart:minPart||qty,leverage:lev,
  marginUSD:qty*entry/lev,riskUSD:riskUnit*qty,takerRate,netRR:riskUnit>0?+(rewardUnit/riskUnit).toFixed(4):null,driftPct:0};
}
/** One client id per alert (symbol, alert time, side) for the quick fade: never sent twice, never equal to a scan id. */
export const pumpQuickClientId=(symbol,alertAt,direction='LONG')=>'sc'+createHash('sha256').update(`${SCALP_EXEC_STRATEGY}|${SCALP_TRIGGERS.PUMP_QUICK}|${symbol}|${alertAt}|${direction}`).digest('hex').slice(0,22);
/** Deterministic client order ids: one signal candle of one symbol and side can be sent once (LONG keeps
 * the id it had before shorts were added, so a ledger written then still blocks a resend). */
export const scalpClientId=(symbol,barAt,direction='LONG')=>'sc'+createHash('sha256').update(`${SCALP_EXEC_STRATEGY}|${symbol}|${barAt}${direction==='SHORT'?'|SHORT':''}`).digest('hex').slice(0,22);

function positionOf(list,vs,direction,hedge=false){
 // Hedge mode (user 2026-11-17): the row of our own side only, its amount unsigned; an opposite-side row is
 // another position (size 0 and any 0 for us: it neither blocks an entry nor is closed by us).
 if(hedge){const row=positionRow(list,vs,{hedge:true,direction}),size=row?Math.abs(Number(row.positionAmt)||0):0;
  return {size,any:size,signed:dirOf(direction)*size,avg:pos(row?.avgPrice),mark:pos(row?.markPrice),unrealized:row?num(row.unrealizedProfit):null,row,other:otherSideAmount(list,vs,direction)}}
 const row=(Array.isArray(list)?list:[]).find(x=>x?.symbol===vs),signed=row?signedAmount(row):0;
 // A one-way row with positionSide BOTH and a positive amount does not say its side: it is taken as ours
 // (one position per coin, and an entry is refused when one already exists). Reading a short as 0 would
 // close the ledger and cancel its stop while the venue still holds it (review note 2026-11-16).
 const side=String(row?.positionSide||'').toUpperCase(),unsignedBoth=signed>0&&(side===''||side==='BOTH');
 const mine=unsignedBoth?signed:dirOf(direction)*signed;
 return {size:mine>0?mine:0,any:Math.abs(signed),signed,avg:pos(row?.avgPrice),mark:pos(row?.markPrice),unrealized:row?num(row.unrealizedProfit):null,row};
}

function scalpPositionDetails(p,now,venue='BINGX'){
 const first=p.firstEntryPrice??p.scaleIn?.initialEntry??p.steps?.find(s=>s.kind==='OPEN')?.avg;
 const ticker=now-(p.markAt??0)<90000?pos(p.tickerPrice):null;
 const snapshot=p.exchangePosition;
 const position={size:p.size,entryPrice:p.avg,...(snapshot&&snapshot.size===p.size&&snapshot.entryPrice===p.avg?snapshot:{})};
 const view=livePositionView({...p,venue:p.venue||venue,firstEntryPrice:first,position,
  quantity:{total:p.size,unit:'BASE_ASSET'}},{price:ticker,now});
const a=p.scaleIn,repeat=a?.version===SCALP_REPEAT_SCALE_IN.version;
 const adds=isLadder(p)
  ?{filled:Math.max(0,(Number(p.ladder.filled)||1)-1),max:Math.max(0,(Array.isArray(p.ladder.units)?p.ladder.units.length:1)-1),repeat:false}
  :{filled:repeat?a.count??0:a?.fillQty>0?1:0,max:a?1:0,repeat};
 return {...view,tickSize:p.tickSize,currentPriceSource:view.currentPriceSource==='VENUE_BOOK'?'VENUE_TICKER':view.currentPriceSource,adds};
}

export function scalpAddCount(x){
 if(x?.management===SCALP_MANAGEMENTS.LADDER&&x.ladder)return Math.max(0,(Number(x.ladder.filled)||1)-1);
 const a=x?.scaleIn;
 if(a?.version===SCALP_REPEAT_SCALE_IN.version)return Math.max(0,Number(a.count)||0);
 if(a?.fillQty>0)return 1;
 if(Array.isArray(x?.addTargets)&&x.addTargets.length)return x.addTargets.length;
 if(Array.isArray(x?.steps))return x.steps.filter(s=>s?.kind==='SCALE_IN').length;
 return 0;
}

function scalpCloseReasonLabel(x){
 const base=scalpReasonKo(x?.closeReason);
 const m=x?.closeMeta;
 if(!m)return base;
 if(x.closeReason==='EMERGENCY_ROE_STOP'&&Number.isFinite(Number(m.roePct))&&Number.isFinite(Number(m.limitPct))){
  return `비상 손절 (${Number(m.roePct).toFixed(1)}% / 한도 -${Number(m.limitPct)}%)`;
 }
 if(x.closeReason==='MAX_HOLD_EXIT'&&Number.isFinite(Number(m.roePct))&&Number.isFinite(Number(m.holdMin))){
  return `보유시간 컷 (${Number(m.roePct).toFixed(1)}% · ${Math.round(Number(m.holdMin))}분)`;
 }
 return base;
}

/** Breakdown of partial TP1 vs runner exit vs total realized net PnL for ladder runner trades. */
export function scalpPartialSplit(x){
 const r=x?.ladder?.runner;
 if(!r)return null;
 const totalNet=num(x?.netUSD);
 if(totalNet===null)return null;
 let partialEst=null;
 const partialQty=pos(r.partialQty),avg=pos(x?.avg);
 if(Array.isArray(x?.exitFills)&&x.exitFills.length&&partialQty&&avg){
  let rem=partialQty,q1=0,not1=0;
  for(const f of x.exitFills){
   const fq=pos(f?.qty),fp=pos(f?.price);
   if(!(fq>0&&fp>0)||!(rem>1e-12))continue;
   const take=Math.min(fq,rem);
   q1+=take;not1+=take*fp;rem-=take;
  }
  if(q1>0&&(x.exitFills.length>=2||(q1>=partialQty*0.9&&pos(x.filled)>q1))){
   const dir=dirOf(x.direction),feeRate=Number(x.takerRate)||SCALP_EXEC_COSTS.takerRate,avg1=not1/q1;
   partialEst=dir*(avg1-avg)*q1-(avg+avg1)*q1*feeRate;
  }
 }
 if(partialEst===null&&num(r.partialNetUSD)!==null)partialEst=Number(r.partialNetUSD);
 if(partialEst===null&&partialQty&&avg&&pos(r.partialPrice)){
  const dir=dirOf(x.direction),feeRate=Number(x.takerRate)||SCALP_EXEC_COSTS.takerRate,px1=pos(r.partialPrice);
  partialEst=dir*(px1-avg)*partialQty-(avg+px1)*partialQty*feeRate;
 }
 if(partialEst===null||!Number.isFinite(partialEst))return null;
 const totalUSD=+totalNet.toFixed(2);
 const partialUSD=+partialEst.toFixed(2);
 const runnerUSD=+(totalUSD-partialUSD).toFixed(2);
 const takePct=pos(r.takePct)?Math.round(Number(r.takePct)):null;
 const cr=String(x?.closeReason||'');
 const runnerKind=cr==='LADDER_RUNNER_TRAIL'?'trail':cr==='LADDER_RUNNER_BREAKEVEN'?'breakeven':cr==='LADDER_RUNNER_TIME'?'time':'remainder';
 return {partialUSD,runnerUSD,totalUSD,takePct,runnerKind};
}

/** The ladder's prices for the server report (record only): first entry, average, each fill (price, qty, time, the zone that
 * pulled it in) and the next add (price, zone, units), the TP and the add wait. Empty without a ladder view. */
export function ladderReportPrices(v){
 if(!v)return {};
 const fills=Array.isArray(v.fills)?v.fills:[];
 return {firstEntryPrice:pos(fills[0]?.price)??null,avgPrice:pos(v.avg)??null,lastFillPrice:pos(v.lastFill)??null,spacingPct:num(v.spacingPct),
  fills:fills.map(f=>({step:f.step??null,qty:num(f.qty),price:pos(f.price)??null,at:pos(f.at)??null,zone:f.zone?{tf:f.zone.tf??null,kind:f.zone.kind??'VOLUME'}:null,boost:Number(f.boost)||0})),
  nextAddPrice:pos(v.nextAdd?.price)??null,nextAddUnits:num(v.nextAdd?.units),nextAddZone:v.nextAdd?.zone?{tf:v.nextAdd.zone.tf??null,kind:v.nextAdd.zone.kind??'VOLUME',at:v.nextAdd.zone.at??null}:null,
  tpPrice:pos(v.tpPrice)??null,finalLineRoePct:num(v.finalLineRoePct),...(pos(v.addWaitUntil)?{addWaitUntil:Number(v.addWaitUntil)}:{})};
}

/** Two order ids name the same order: equal, or the same long number where one was saved after being read as a number and
 * lost its last digits (Gate.io int64 ids before 2026-12-11; 'tr:' trigger prefix kept). */
export function sameOrderId(a,b){
 if(a==null||b==null)return false;
 const x=String(a),y=String(b);if(x===y)return true;
 const m=/^(tr:)?(\d{16,})$/.exec(x),n=/^(tr:)?(\d{16,})$/.exec(y);
 if(!m||!n||(m[1]||'')!==(n[1]||''))return false;
 // Only when one of the two is the other as a rounded number reads it (String(Number(id))): two real ids never match.
 return m[2]===String(Number(n[2]))||n[2]===String(Number(m[2]));
}

/** An order carries this client id: the same, or Gate.io's form of it ('t-' + its last 26 [A-Za-z0-9_-] chars). */
export function sameClientId(o,cid){
 const t=String(o?.clientOrderId??o?.clientOrderID??''),c=String(cid??'');
 if(!t||!c)return false;if(t===c)return true;
 return t.startsWith('t-')&&t.length>2&&'t-'+c.replace(/[^A-Za-z0-9_-]/g,'').slice(-26)===t;
}

/** True when a set or list of recorded ids holds this id (sameOrderId: an id saved before 2026-12-11 may have lost its last digits). */
export function hasOrderId(ids,id){if(id==null)return false;for(const x of ids)if(sameOrderId(x,id))return true;return false}
export class ScalpExecutor{
 #liveFundsPending=null;
 #paperOnly=false;
 // This scanner has no trade client or ledger. It can evaluate the public part
 // of a 5m signal, but cannot be armed, reconcile, reserve margin or submit.
 #scanBlocked(){
  if(!this.#paperOnly)return this.#blocked();
  const g=this.#gate();
  if(!g.ok)return g.reason||'GATE_CLOSED';
  return this.cooldownUntil>this.now()?'RATE_LIMIT_COOLDOWN':null;
 }
 constructor({config,client=null,tradfiUniverse=null,contracts=async()=>new Map(),tickers=async()=>[],tickersFresh=null,candles=async()=>[],trendCandles=null,zoneCandles=null,orderflow=null,whaleZones=null,whaleZonePeek=null,checkCatalyst=null,crimeRadarOf=null,priceOf=async()=>null,markOf=async()=>null,bookOf=null,
  balance=async()=>null,isBusy=()=>false,gate=()=>({ok:true}),boxRetestEligible=()=>false,directory=null,fileName='scalp-store.json',journalFileName=SCALP_JOURNAL_FILE,signalsFileName=SCALP_SIGNALS_FILE,now=()=>Date.now(),log=()=>{},onEvent=()=>{},budget=null,
  closedCandles=null,candleReady=null,scanPriority=null,onBarAlert=null,onCacheJudge=null,onRestCandles=null,cacheVolumeTolerance=0,onEntryObservation=null,onFlowObservation=null,paperScanDirectory=undefined}){
  if(paperScanDirectory!==undefined){
   if(client||directory||config?.venue!=='GATEIO'||config.mode!=='LIVE')throw Error('INVALID_PAPER_SCANNER');
   this.#paperOnly=true;
   // Only a notional for public lot sizing. Paper books own their actual budgets.
   balance=async()=>({equity:6800,available:6800});
  }
  this.onFlowObservation=typeof onFlowObservation==='function'?onFlowObservation:null;
  this.onEntryObservation=typeof onEntryObservation==='function'?onEntryObservation:null;
  const isLiveAllowed=config?.mode==='LIVE'&&config?.allowLive===true;
  if(!SCALP_EXEC_MODES.includes(config?.mode)&&!isLiveAllowed)throw err('SCALP_TESTNET_ONLY',500);
  const expectedClientMode=isLiveAllowed?'LIVE':'TESTNET';
  if(client&&client.mode!==expectedClientMode)throw err('SCALP_TESTNET_ONLY',500);
  this.execMode=isLiveAllowed?'LIVE':'TESTNET';
  Object.assign(this,{config,client,tradfiUniverse,contracts,tickers,tickersFresh,candles,orderflow,whaleZones,whaleZonePeek:typeof whaleZonePeek==='function'?whaleZonePeek:null,checkCatalyst,crimeRadarOf,priceOf,markOf,bookOf,balance,isBusy,gate,boxRetestEligible,now,log,onEvent});
  // 알림 지연 개선 (user 2026-12-06 16:43): data path and order only, no decision rule.
  // closedCandles(symbol, interval, count): the `count` closed candles (REST row form) from a closed-candle cache, or
  // null -> the paced REST read as before. scanPriority(symbol): a recent range % used only to read likely movers
  // first. onBarAlert(row): candle close -> signal / entry time. All three absent: the scan is exactly as before.
  // candleReady(symbol, interval, count): whether closedCandles would answer right now (not counted as a read). With it the
  // read-ahead covers the coins the cache cannot serve.
  this.candleReady=typeof candleReady==='function'?candleReady:null;
  this.closedCandles=typeof closedCandles==='function'?closedCandles:null;this.scanPriority=typeof scanPriority==='function'?scanPriority:null;this.onBarAlert=typeof onBarAlert==='function'?onBarAlert:null;
  // onCacheJudge(event): report hook for the stream-cache candidate re-check (counts, cache invalidation); no decision.
  this.onCacheJudge=typeof onCacheJudge==='function'?onCacheJudge:null;
  this.onRestCandles=typeof onRestCandles==='function'?onRestCandles:null;
  // cacheVolumeTolerance (BingX stream cache, 2026-12-09): the cache's volumes may differ from REST by up to this share. A
  // coin whose cache candles fail only the volume-climax rule, and pass it with the rule lowered by (1 - tolerance)^2, is
  // re-judged on REST like a candidate (the rule itself is unchanged: only the REST judgement decides). 0: as before.
  {const t=Number(cacheVolumeTolerance);this.cacheVolumeTolerance=Number.isFinite(t)&&t>0?Math.min(.2,t):0}
  this.trendCandles=trendCandles??(symbol=>this.candles(symbol,'4h',301));
  // 4H / 1D candles for the volume zones (BingX public market data, the scan's paced queue); cached per symbol and
  // timeframe until the next candle of that timeframe closes.
  this.zoneCandles=zoneCandles??((symbol,interval,limit)=>this.candles(symbol,interval,limit));this.zoneCache=new Map();this.dailyCache=new Map();
  this.liveTicks=new Map();this.lastFastReconcileAt=0;
  this.file=directory?path.join(directory,fileName):null;
  const saved=this.file&&fs.existsSync(this.file)?readStore(this.file):null;
  this.store={directionPreference:currentPreference(saved),open:Array.isArray(saved?.open)?saved.open:[],closed:Array.isArray(saved?.closed)?saved.closed:[],events:Array.isArray(saved?.events)?saved.events:[],
   skipCounts:saved?.skipCounts||{},skips:Array.isArray(saved?.skips)?saved.skips:[],sent:Array.isArray(saved?.sent)?saved.sent:[],dailyStop:saved?.dailyStop||null,
   autoRearm:saved?.autoRearm===true,userPaused:saved?.userPaused===true,dayStopPaused:saved?.dayStopPaused===true,
   ...(config.pilot?{pilotDay:saved?.pilotDay??null}:{}),
   dayEquity:saved?.dayEquity&&typeof saved.dayEquity==='object'?{...saved.dayEquity}:null,
   managementSince:saved?.managementSince&&typeof saved.managementSince==='object'?{...saved.managementSince}:{},
   migrations:saved?.migrations&&typeof saved.migrations==='object'?{...saved.migrations}:{},
   // 취소 대기: kept across restarts until a read of the coin's open orders no longer lists them (#sweepPendingCancels).
   pendingCancels:Array.isArray(saved?.pendingCancels)?saved.pendingCancels.filter(pendingCancelRow):[]};
  // An entry cut off by a restart: its outcome is read from the venue by the next check.
  for(const p of this.store.open)if(p.status==='SUBMITTING')p.status='UNKNOWN';
  // budget (testnet_budget.mjs, user 2026-11-17 "한도까지 하나로"): the daily loss, open risk and margin shared with the
  // signal strategy on the testnet (TESTNET_DAILY_LOSS_PCT, default 15 %). Without it the scalp's own 3 % rules apply.
  this.budget=this.execMode==='LIVE'?null:budget;this.reservedRisk=new Map();
  // When TRADER_LADDER first ran here (ready_check.mjs counts only its trades from then on): written once, kept.
  if(this.#management()===SCALP_MANAGEMENTS.LADDER&&!(Number(this.store.managementSince[SCALP_MANAGEMENTS.LADDER])>0))this.store.managementSince[SCALP_MANAGEMENTS.LADDER]=this.now();
  this.armed=false;this.entryRevision=0;this.reserved=new Set();this.reservedDirections=new Map();this.universe=[];this.universeAt=0;this.trendCache=new Map();this.lastScanBucket=null;this.lastScan=null;
  // 오늘 검사한 종목 (user 2026-12-11 "추가"): the coins read in a 5m scan since 00:00 KST (or since the server started), display only.
  this.coverage={day:null,since:null,symbols:new Set()};
  this.reversalWatch=new Map();this.pumpWatch=new Map();this.quickQueue=new Map();this.crimeQueue=[];
  this.wyckoffCache=new Map();this.catalystCache=new Map();
  this.scanning=false;this.reconciling=false;this.stopsUnderWay=new Set();this.lastReconcileAt=0;this.cooldownUntil=0;this.funds=null;
  // Trade journal (scalp_journal.mjs, user 2026-11-16 22:18): every finished trade, never truncated; the stats
  // header is computed over it (the in-store closed list stays capped). Detected signals go to their own file.
  this.journalFile=directory?path.join(directory,journalFileName):null;this.signalsFile=directory?path.join(directory,signalsFileName):null;
  if(this.#paperOnly&&paperScanDirectory)this.signalsFile=path.join(paperScanDirectory,'gate-paper-signals.jsonl');
  const written=this.journalFile?readJsonl(this.journalFile):[];
  this.journalRows=written.map(x=>this.#journalRowOf(x));
  // Ids already written: a restart between writing a line and saving the ledger must not write it twice.
  this.journalIds=new Set(written.map(x=>x?.id).filter(Boolean));
  this.journalMem=[];this.cur=null;this.btcCache=null;
  try{this.#flushJournal();this.#purgeCorruptedEvaaBugRecord();this.#repairCorruptedAlloVstRecord();this.#applyHistoryReset();this.#save()}catch(e){this.log?.('[SCALP] journal start',e.message)}
 }
 #applyHistoryReset(){
  const cut=Number(this.config.historyResetAt);
  if(!(cut>0))return 0;
  const key=`historyReset_${cut}`;
  if(this.store.migrations?.[key])return 0;
  const keepClosed=x=>(Number(x?.openedAt??x?.createdAt??x?.closedAt)||0)>=cut;
  const keepJournal=x=>(Number(x?.entry?.at??x?.openedAt??x?.exit?.at??x?.closedAt)||0)>=cut;
  const beforeClosed=this.store.closed.length;
  this.store.closed=this.store.closed.filter(keepClosed);
  const removedClosed=beforeClosed-this.store.closed.length;
  const removedJournal=this.#rewriteJournal(keepJournal);
  this.store.skips=this.store.skips.filter(x=>(Number(x?.at)||0)>=cut);
  const counts={};
  for(const s of this.store.skips){if(s?.reason)counts[s.reason]=(counts[s.reason]||0)+1}
  this.store.skipCounts=counts;
  this.store.events=this.store.events.filter(x=>(Number(x?.at)||0)>=cut);
  if(this.store.dailyStop&&(Number(this.store.dailyStop.at)||0)<cut){this.store.dailyStop=null;this.store.dayStopPaused=false}
  if(this.store.dayEquity&&((Number(this.store.dayEquity.at)||0)<cut||(this.store.dayEquity.day&&this.store.dayEquity.day<kstDay(cut)))){this.store.dayEquity=null}
  this.store.migrations??={};
  this.store.migrations[key]={at:this.now(),cut,removedClosed,removedJournal};
  if(removedClosed>0||removedJournal>0)this.log?.(`[SCALP] history reset (<${new Date(cut).toISOString()}): removed closed=${removedClosed}, journal=${removedJournal}`);
  return removedClosed+removedJournal;
 }
 #journalRowOf(x){
  return {kind:x.kind||SCALP_KINDS.MOVE,trigger:x.trigger||SCALP_TRIGGERS.SCAN,management:x.management||SCALP_MANAGEMENTS.CURRENT,openedAt:x.entry?.at??null,direction:x.direction,netUSD:x.pnl?.netUSD??null,closedAt:x.exit?.at??null,closeReason:x.exit?.reason??null,scaleIn:x.scaleIn,scoreGrade:x.score?.grade??x.scalpScore?.grade??null,scoreTotal:x.score?.score??x.scalpScore?.score??null,whaleBonus:whaleKey(x.score??x.scalpScore),whaleSplit:whaleSplitOf(x.score??x.scalpScore),capitalBasisUSD:pos(x.capitalBasisUSD)??null,initialRiskUSD:pos(x.plan?.riskUSD)??null,initialMarginUSD:pos(x.plan?.marginUSD??x.margin?.initialUSD)??null};
 }
 #rewriteJournal(keepFn,source=this.journalFile?readJsonl(this.journalFile):this.journalMem){
  const kept=source.filter(keepFn);
  const removed=source.length-kept.length;
  if(removed>0){
   if(this.journalFile){
    fs.mkdirSync(path.dirname(this.journalFile),{recursive:true});
    const tmp=`${this.journalFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp,kept.map(x=>JSON.stringify(x)).join('\n')+(kept.length?'\n':''),'utf8');
    fs.renameSync(tmp,this.journalFile);
   }else{
    this.journalMem=kept;
   }
   this.journalRows=kept.map(x=>this.#journalRowOf(x));
   this.journalIds=new Set(kept.map(x=>x?.id).filter(Boolean));
  }
  return removed;
 }
 /** One-time TESTNET cleanup (user 2026-11-26): purge the corrupted EVAAUSDT SHORT trade (opened 1795599322366, -$31.95) caused by the false-EXTERNAL bug from store & journal. */
 #purgeCorruptedEvaaBugRecord(){
  if(this.execMode!=='TESTNET'||this.store.migrations?.purgeEvaaBug1795599322===true)return 0;
  const TARGET_OPEN_AT=1795599322366,WINDOW_MS=120000;
  const isTargetClosed=x=>x?.symbol==='EVAAUSDT'&&x?.direction==='SHORT'&&Math.abs((Number(x.openedAt)||Number(x.createdAt)||0)-TARGET_OPEN_AT)<=WINDOW_MS;
  const isTargetJournal=x=>x?.symbol==='EVAAUSDT'&&x?.direction==='SHORT'&&Math.abs((Number(x.entry?.at)||0)-TARGET_OPEN_AT)<=WINDOW_MS;
  const beforeClosed=this.store.closed.length;
  this.store.closed=this.store.closed.filter(x=>!isTargetClosed(x));
  const removedClosed=beforeClosed-this.store.closed.length;
  const removedJournal=this.#rewriteJournal(x=>!isTargetJournal(x));
  this.store.migrations={...(this.store.migrations||{}),purgeEvaaBug1795599322:true};
  return Math.max(removedClosed,removedJournal);
 }
 /** One-time TESTNET repair (user 2026-12-10): ALLOUSDT SHORT (opened 1796818539931) closed on frozen BingX VST with $0 realized
  * PnL (-$3.5505 fee + $0.1089 funding = -$3.4416 actual VST net), but empty getOrder fills fell back to live mainnet priceOf,
  * recording a bogus -$2,284.24 ESTIMATE. Replace with the verified BingX VST settlement in store & journal. */
 #repairCorruptedAlloVstRecord(){
  if(this.execMode!=='TESTNET'||this.store.migrations?.repairAlloVst1796818539===true)return 0;
  const TARGET_OPEN_AT=1796818539931,WINDOW_MS=120000;
  const REALIZED={source:'EXCHANGE',pnlUSD:0,feeUSD:-3.5505,fundingUSD:0.1089,netUSD:-3.4416};
  const isTargetClosed=x=>x?.symbol==='ALLOUSDT'&&x?.direction==='SHORT'&&Math.abs((Number(x.openedAt)||Number(x.createdAt)||0)-TARGET_OPEN_AT)<=WINDOW_MS&&x.netSource!=='EXCHANGE'&&Number(x.netUSD)<-1000;
  const isTargetJournal=x=>x?.symbol==='ALLOUSDT'&&x?.direction==='SHORT'&&Math.abs((Number(x.entry?.at)||0)-TARGET_OPEN_AT)<=WINDOW_MS&&x.pnl?.netSource!=='EXCHANGE'&&Number(x.pnl?.netUSD)<-1000;
  let repaired=0;
  for(const x of this.store.closed){
   if(!isTargetClosed(x))continue;
   x.realized={...REALIZED};x.netUSD=REALIZED.netUSD;x.netSource='EXCHANGE';
   const risk=pos(x.initialRiskUSD)??pos(x.riskUSD);
   if(risk)x.rMultiple=Math.round((REALIZED.netUSD/risk)*1e4)/1e4;
   repaired++;
  }
  const src=this.journalFile?readJsonl(this.journalFile):this.journalMem;
  let jFixed=0;
  const updated=src.map(x=>{
   if(!isTargetJournal(x))return x;
   jFixed++;
   const risk=pos(x.pnl?.riskUSDActual)??pos(x.plan?.riskUSD);
   return {...x,pnl:{...(x.pnl||{}),realized:{...REALIZED},netUSD:REALIZED.netUSD,netSource:'EXCHANGE',feeUSD:REALIZED.feeUSD,fundingUSD:REALIZED.fundingUSD,...(risk?{r:Math.round((REALIZED.netUSD/risk)*1e4)/1e4}:{})}};
  });
  if(jFixed>0){
   if(this.journalFile){
    fs.mkdirSync(path.dirname(this.journalFile),{recursive:true});
    const tmp=`${this.journalFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp,updated.map(x=>JSON.stringify(x)).join('\n')+(updated.length?'\n':''),'utf8');
    fs.renameSync(tmp,this.journalFile);
   }else{
    this.journalMem=updated;
   }
   this.journalRows=updated.map(x=>this.#journalRowOf(x));
   this.journalIds=new Set(updated.map(x=>x?.id).filter(Boolean));
  }
  this.store.migrations={...(this.store.migrations||{}),repairAlloVst1796818539:true};
  return Math.max(repaired,jFixed);
 }
 /** The management a new entry gets: TRADER_LADDER on TESTNET (default) and on LIVE (default since 2026-12-01, from
  * scalpLiveExecConfig only: SCALP_LIVE_MANAGEMENT=CURRENT goes back), without automatic stop; else CURRENT. */
 #management(){
  const allow=this.execMode==='TESTNET'&&this.config?.mode==='TESTNET'||this.execMode==='LIVE'&&this.config?.mode==='LIVE'&&this.config?.allowLive===true&&this.config?.liveLadder===true;
  return allow&&this.config.management===SCALP_MANAGEMENTS.LADDER&&this.config.stopLossEnabled===false?SCALP_MANAGEMENTS.LADDER:SCALP_MANAGEMENTS.CURRENT;
 }
 /** For 실계좌 준비 점검: which trades count (TRADER_LADDER from its switch time). */
 managementScope(){return {management:SCALP_MANAGEMENTS.LADDER,since:Number(this.store.managementSince?.[SCALP_MANAGEMENTS.LADDER])||null,active:this.#management()===SCALP_MANAGEMENTS.LADDER}}
 setDirectionPreference(body){
  if(this.execMode!=='LIVE'||this.config.venue!=='GATEIO')return {status:409,error:'SCALP_MODE_OFF'};
  return changePreference(this.store,body,this.now(),()=>this.#save());
 }
 #directionSkip(direction){
  if(this.execMode!=='LIVE'||this.config.venue!=='GATEIO')return null;
  return entryDirectionSkip(this.store.directionPreference?.mode,direction);
 }
 #save(){
  if(this.#paperOnly){
   this.store.skips=this.store.skips.slice(-MAX_SKIPS);
   this.store.events=this.store.events.slice(-MAX_EVENTS);
   return;
  }
  if(!this.file)return;const s=this.store;s.closed=s.closed.slice(-MAX_CLOSED);s.events=s.events.slice(-MAX_EVENTS);s.skips=s.skips.slice(-MAX_SKIPS);s.sent=s.sent.slice(-MAX_KEYS);
  fs.mkdirSync(path.dirname(this.file),{recursive:true});atomicWriteStore(this.file,{version:1,strategy:SCALP_EXEC_STRATEGY,...s})}
 #event(type,detail={}){const e={type,at:this.now(),mode:this.execMode,strategy:SCALP_EXEC_STRATEGY,...detail};this.store.events.push(e);this.log(`[SCALP${this.execMode==='LIVE'?':LIVE':''}] ${type} ${detail.symbol||''} ${detail.reason||''}`.trim());try{this.onEvent(e)}catch{}return e}
 #skip(symbol,reason,detail=null){if(reason==='ENTRY_SETUP_FAILED'||reason==='MARGIN_SETUP_FAILED'||reason==='ENTRY_REJECTED')try{this.log('[SCALP] entry',symbol,reason,detail??'')}catch{}if(this.cur?.symbol===symbol){this.cur.reason=reason;this.cur.detail=detail==null?null:String(detail).slice(0,160)}this.store.skipCounts[reason]=(this.store.skipCounts[reason]||0)+1;this.store.skips.push({at:this.now(),symbol,reason,...(this.cur?.symbol===symbol&&this.cur.direction?{direction:this.cur.direction,movePct:this.cur.evidence?.movePct??null,kind:this.cur.kind||SCALP_KINDS.MOVE}:{}),...(this.cur?.symbol===symbol&&this.cur.score?{score:this.cur.score.score,grade:this.cur.score.grade,minScore:this.cur.score.minScore,...(this.cur.score.breakdown?{breakdown:{...this.cur.score.breakdown}}:{}),...(this.cur.score.oiBonus>0?{oiBonus:this.cur.score.oiBonus}:{}),...(this.cur.score.cvdBonus>0?{cvdBonus:this.cur.score.cvdBonus}:{}),...(this.cur.score.whaleCvd?{whaleBonus:this.cur.score.whaleBonus||0,whaleCvd:this.cur.score.whaleCvd}:{})}:{}),...(this.cur?.symbol===symbol&&this.cur.trigger?{trigger:this.cur.trigger}:{}),...(detail?{detail:String(detail).slice(0,160)}:{})})}
 #gate(){try{return this.gate()||{ok:true}}catch{return {ok:false,reason:'GATE_ERROR'}}}
 // With the shared budget only a stop written under it counts (review L2: a scalp-only 3 % stop saved before is ignored).
 #dayStopToRecheck(){const d=this.store.dailyStop;return this.execMode==='LIVE'&&d?.day===kstDay(this.now())&&d?.rule==='REALIZED'&&this.store.dayStopPaused===true}
 #todayStopped(day=kstDay(this.now())){
  const d=this.store.dailyStop;
  if(!(d?.day===day&&(!this.budget||d.shared===true)))return false;
  const cap=this.budget?.capitalCapUSD;
  // Self-heal an impossible unscaled legacy-VST dailyStop (loss > 100% of current capitalCapUSD).
  if(this.budget&&cap>0&&Number.isFinite(Number(d.lossUSD))&&Math.abs(Number(d.lossUSD))>cap){
   this.store.dailyStop=null;this.#save();return false;
  }
  return true;
 }
 clearDailyStop(){
  if(this.store.dailyStop){this.store.dailyStop=null;this.#save()}
  return this.status();
 }
 resetHistory(){
  const removed=Math.max(this.store.closed.length,this.journalRows.length);
  this.store.closed=[];
  this.store.events=[];
  this.store.skips=[];
  this.store.skipCounts={};
  this.store.dailyStop=null;
  this.journalRows=[];
  this.journalIds=new Set();
  this.journalMem=[];
  if(this.journalFile){try{fs.rmSync(this.journalFile,{force:true})}catch{}}
  this.#save();
  return {removed,status:this.status()};
 }
 /** Delete one closed TESTNET scalp trade from both store.closed and scalp-journal.jsonl so it is excluded from cumulative PnL. */
 deleteClosedTrade(id){
  if(this.execMode!=='TESTNET')return {ok:false,reason:'SCALP_TESTNET_ONLY'};
  const key=String(id||'').trim();
  if(!key)return {ok:false,reason:'POSITION_NOT_FOUND'};
  const target=this.store.closed.find(x=>x?.id===key)||null;
  let journal;
  try{journal=this.journalFile?readJsonl(this.journalFile,{strict:true}):this.journalMem}
  catch{return {ok:false,reason:'JOURNAL_READ_FAILED'}}
  const tradeKey=target?.barAt?`${target.symbol}|${target.direction}|${target.barAt}`:key;
  let matches=journal.filter(row=>row&&(row.id?row.id===key:row.tradeKey===tradeKey));
  if(!matches.length&&target){
   // Old journal rows can lack an ID. Only use exact recorded timestamps on such rows.
   matches=journal.filter(row=>row&&!row.id&&!row.tradeKey&&row.symbol===target.symbol&&row.direction===target.direction&&
    target.openedAt>0&&Number(row.entry?.at)===Number(target.openedAt)&&
    target.closedAt>0&&Number(row.exit?.at)===Number(target.closedAt));
  }
  if(matches.length>1)return {ok:false,reason:'AMBIGUOUS_JOURNAL_MATCH'};
  if(!target&&!matches.length)return {ok:false,reason:'POSITION_NOT_FOUND'};
  if(matches.length)this.#rewriteJournal(row=>row!==matches[0],journal);
  if(target)this.store.closed=this.store.closed.filter(row=>row!==target);
  this.#save();
  return {ok:true,removed:1,status:this.status()};
 }
 /** Why no new entry may be sent now (null = may). ladderAdd: the question is asked for an add of an open real-account
  * ladder (user 2026-12-01 "추매만 테스트넷처럼 (권장)"): the 3 % day-loss stop — and the switch-off it caused, kept on file
  * as dayStopPaused — stops new first entries only, so it does not stop that add. A switch-off by hand, the kill switch, the
  * account breaker, an update, an unresolved order or a rate-limit cooldown still stop it, as before. */
 #blocked(ignoreAddId=null,{ladderAdd=false}={}){
  const activeMode=this.config.mode==='LIVE'&&this.config.allowLive===true?'LIVE':this.config.mode==='TESTNET'?'TESTNET':null;
  if(!activeMode)return this.config.refused||'SCALP_MODE_OFF';
  if(!this.client)return 'CREDENTIALS_MISSING';
  if(this.client.mode!==activeMode)return 'SCALP_TESTNET_ONLY';
  if(this.gateSyncFault)return 'GATE_SYNC_PAUSED';
  const dayStopOnly=ladderAdd&&!this.config.pilot&&this.execMode==='LIVE'&&activeMode==='LIVE';
  if(!this.armed&&!(dayStopOnly&&this.store.dayStopPaused===true&&this.store.userPaused!==true))return 'NOT_ARMED';
  const g=this.#gate();if(!g.ok)return g.reason||'GATE_CLOSED';
  if(this.#todayStopped()&&!dayStopOnly)return 'DAILY_LOSS_LIMIT';
  // Shared budget: the signal strategy's and the scalp's realized loss today reached the shared limit.
  if(this.budget?.stopped(this.funds?.equity))return 'DAILY_LOSS_LIMIT';
  if(this.store.open.some(p=>this.#unresolvedBlocksAll(p,ignoreAddId)))return 'UNRESOLVED_ORDER_STATE';
  if(this.cooldownUntil>this.now())return 'RATE_LIMIT_COOLDOWN';
  return null;
 }
 /** Does this position's unresolved order state stop every new entry (UNRESOLVED_ORDER_STATE)? An add pending under 5
  * minutes, and an unknown entry or an unconfirmed close for SCALP_STUCK_RULES.globalMs: yes, as before. Older: only its
  * own coin waits (held in the ledger) on the testnet; the real account goes on only while its last check of the coin
  * (#stuckPass) found it flat with no order of the scalp, so its margin and limits are not in doubt. */
 #unresolvedBlocksAll(p,ignoreAddId=null){
  if(p.id!==ignoreAddId&&(p.scaleIn?.state==='PENDING'&&this.now()-(p.scaleIn.attemptedAt||0)<5*60000||p.ladder?.pending&&this.now()-(p.ladder.pending.attemptedAt||0)<5*60000))return true;
  if(!p.marketExit&&p.status!=='UNKNOWN')return false;
  const kind=p.marketExit?'CLOSE_UNCONFIRMED':'ENTRY_OUTCOME_UNKNOWN',s=p.stuck?.kind===kind?p.stuck:null;
  const since=Number(s?.since)>0?Number(s.since):this.#stuckSince(p,kind);
  if(!(this.now()-since>=SCALP_STUCK_RULES.globalMs))return true;
  if(this.execMode!=='LIVE')return false;
  return !(s&&s.lastResult==='VENUE_FLAT'&&Number(s.flatStreak)>=1&&this.now()-(Number(s.lastFlatAt)||0)<=2*SCALP_STUCK_RULES.LIVE.checkEveryMs);
 }
 #stuckRules(){return this.execMode==='LIVE'?SCALP_STUCK_RULES.LIVE:SCALP_STUCK_RULES.TESTNET}
 /** The kind of unresolved state a position is in (a glossary code), or null. */
 #stuckKind(p){
  if(!p||p.status==='CLOSED'||p.status==='SUBMITTING')return null;
  if(p.marketExit)return 'CLOSE_UNCONFIRMED';
  if(p.status==='UNKNOWN')return 'ENTRY_OUTCOME_UNKNOWN';
  if(p.ladder?.pending||p.scaleIn?.state==='PENDING'||p.scaleIn?.state==='RESIZE')return 'ORDER_OUTCOME_UNKNOWN';
  return null;
 }
 /** When that state began: the close decision, the entry, the add attempt (kept on file, so a restart keeps the age). */
 #stuckSince(p,kind){
  const t=Number(kind==='CLOSE_UNCONFIRMED'?p.marketExit?.at:kind==='ENTRY_OUTCOME_UNKNOWN'?p.createdAt:p.ladder?.pending?.attemptedAt??p.scaleIn?.attemptedAt);
  return t>0?Math.min(t,this.now()):this.now();
 }
 isDailyStopped(){return this.#todayStopped()}
 arm(){
  if(this.#paperOnly)throw err('PAPER_ONLY');
  if(this.config.pilot?.invalid)throw err('PILOT_UNVERIFIED');
  if(this.config.pilot&&this.store.pilotDay?.day===kstDay(this.now())&&this.store.pilotDay.stopped)throw err('PILOT_STOP');
  const activeMode=this.config.mode==='LIVE'&&this.config.allowLive===true?'LIVE':this.config.mode==='TESTNET'?'TESTNET':null;
  if(!activeMode)throw err(this.config.refused||'SCALP_MODE_OFF');
  if(!this.client)throw err('CREDENTIALS_MISSING');
  if(this.client.mode!==activeMode)throw err('SCALP_TESTNET_ONLY');
  const g=this.#gate();if(!g.ok)throw err(g.reason==='KILL_SWITCH'?'KILL_SWITCH_ON':g.reason||'GATE_CLOSED');
  // Shared budget (one testnet switch): the switch may stay on through a day stop; entries wait for the next KST day.
  if(this.#todayStopped()&&!this.budget)throw err('DAILY_LOSS_LIMIT');
  this.armed=true;this.store.autoRearm=!this.config.pilot;this.store.userPaused=false;this.store.dayStopPaused=false;this.#event('ARMED');this.#save();return this.status();
 }
 disarm(reason='MANUAL'){
  const was=this.armed;this.entryRevision++;this.armed=false;this.reversalWatch.clear();this.pumpWatch.clear();
  for(const q of this.quickQueue.values())try{this.onPumpResult?.(q.alert.key,{entered:false,reason:'NOT_ARMED',trigger:SCALP_TRIGGERS.PUMP_QUICK})}catch{}
  this.quickQueue.clear();this.crimeQueue=[];
  // Switched off by the day-loss stop (and nothing else since): open real-account ladders keep adding (#blocked ladderAdd).
  // Any other switch-off clears it; a day stop reached while already off leaves it as it was.
  if(reason==='DAILY_LOSS_LIMIT'){if(was)this.store.dayStopPaused=true}else this.store.dayStopPaused=false;
  if(reason==='MANUAL'){this.store.userPaused=true;this.store.autoRearm=false}
  else if(reason==='NO_PROTECTIVE_STOP'){this.store.autoRearm=false}
  if(was)this.#event('DISARMED',{reason});this.#save();return this.status();
 }
 /** Symbols (and venue symbols) this ledger holds or is entering: other strategies on the account skip them. */
 heldSymbols(){const s=new Set();for(const sym of this.reserved){s.add(sym);if(sym.endsWith('USDT')&&!sym.includes('-'))s.add(sym.replace(/USDT$/,'-USDT'))}for(const p of this.store.open){s.add(p.symbol);s.add(p.venueSymbol)}return s}
 // Reading candles (the scan) does not block a restart: only orders being placed (reserved) or a position
 // check (2026-11-16: a 30-60 s scan every 5 minutes made updates fail with 'ORDER_IN_PROGRESS').
 idle(){return !this.reconciling&&!this.reserved.size}

 /** Called every few seconds: the scan right after each 5m close, and the routine check. */
 async tick(now=this.now()){
  const bucket=Math.floor(now/I5);
  // The bulk ticker read for the scan order starts right at the close, during the scan delay, not awaited here.
  if(this.armed&&this.lastScanBucket!==bucket&&this.prefetch?.bucket!==bucket&&(this.tickersFresh||this.tickers))
   this.prefetch={bucket,rows:withTimeout((this.tickersFresh||this.tickers)(),8000)};
  await this.scanDue(now);
  // 알림 역매매·단기 alerts that came during a scan (or an alert evaluation): evaluated as soon as the lock is free.
  if(this.crimeQueue.length&&!this.scanning)await this.processCrimeScan();
  if(this.quickQueue.size&&!this.scanning)await this.#pumpQuickTick();
  // 급변 알림 candidates: TWO_PCT polls on 15s cadence for live 15m red->green flips; REVERSAL waits for 5m scan bucket inside #pumpEvaluate.
  if(this.pumpWatch.size&&!this.scanning)await this.#pumpTick();
  const every=this.store.open.length?(this.config.stopLossEnabled===false?5000:15000):60000;
  const hasRecoverableExternal=this.config.mode==='TESTNET'&&this.store.closed.some(x=>x.closeReason==='EXTERNAL'&&!x.realized&&now-(x.closedAt||0)<7*86400000);
  // 취소 대기 keeps the check running while disarmed with nothing open, until every kept id is confirmed gone.
  // A day stop of today that switched the scalp off keeps the check running too, so it is measured again against the balance
  // (Gate 2026-12-12: switched off with nothing open, the check never ran and a stop written against $0 stayed).
  if(!this.reconciling&&this.client&&now-this.lastReconcileAt>=every&&(this.store.open.length||this.armed||hasRecoverableExternal||this.store.closed.some(x=>!x.journaled)||this.store.pendingCancels.length||this.#dayStopToRecheck()))await this.reconcile();
 }
 /** Only the 5m scan part of tick(): run it when the candle closed scanDelayMs ago and this bucket was not scanned.
  * The server also calls this on the 5-minute grid + scanDelayMs, so the scan does not wait for the next 5 s tick. */
 async scanDue(now=this.now()){
  const bucket=Math.floor(now/I5);
  if((this.armed||this.#paperOnly)&&!this.scanning&&this.lastScanBucket!==bucket&&now-bucket*I5>=this.config.scanDelayMs)return this.scan(now);
  return null;
 }
 /** Fresh live WS ticker prices for a symbol (within 5 s), or null. */
 #freshLiveTick(symbol){
  const t=this.liveTicks?.get(String(symbol||'').toUpperCase());
  if(!t||this.now()-t.at>5000)return null;
  return t;
 }
 /** Event-driven ~100ms WebSocket ticker handler for open ladder positions: bypasses the 5 s reconcile timer
  * whenever live mark/last hits TP, runner trail/breakeven, final-line stop, or next add level (600ms throttle). */
 onLivePriceTick({symbol,mark=null,last=null,at=this.now()}={}){
  const sym=String(symbol||'').toUpperCase();
  const mk=pos(mark),ls=pos(last);
  if(!sym||(!mk&&!ls))return false;
  this.liveTicks.set(sym,{mark:mk,last:ls,at});
  const p=this.store.open.find(x=>x.symbol===sym&&x.status==='OPEN'&&isLadder(x));
  if(!p)return false;
  const L=p.ladder,dir=dirOf(p.direction);
  const favPx=dir>0?Math.max(mk||0,ls||0):Math.min(mk||Infinity,ls||Infinity);
  const advPx=dir>0?Math.min(mk||Infinity,ls||Infinity):Math.max(mk||0,ls||0);
  if(!(favPx>0&&Number.isFinite(favPx))||!(advPx>0&&Number.isFinite(advPx)))return false;
  let urgent=false;
  // 1) Final line / emergency ROE stop (mark-based, matching venue liquidation/stop basis)
  const checkMark=mk??ls;
  if(checkMark>0&&p.avg>0){
   const lev=Math.max(1,Number(p.leverage)||10);
   const roePct=dir*(checkMark-p.avg)/p.avg*lev*100;
   const baseLine=Number(L.finalLineRoePct)||Number(this.config.emergencyStopRoePct)||0;
   const fullLine=L.filled>=L.units.length&&pos(L.fullStepFinalLineRoePct)?Number(L.fullStepFinalLineRoePct):0;
   const line=fullLine&&baseLine?Math.min(fullLine,baseLine):fullLine||baseLine;
   if(line>0&&roePct<=-line)urgent=true;
  }
  // 2) Runner peak update + trail / breakeven touch
  if(!urgent&&L.runner){
   const r=L.runner;
   if(dir>0?favPx>r.peakPrice:favPx<r.peakPrice)r.peakPrice=favPx;
   const trailRaw=dir>0?r.peakPrice*(1-r.trailPct/100):r.peakPrice*(1+r.trailPct/100);
   const trailStop=dir>0?Math.max(r.bePrice,trailRaw):Math.min(r.bePrice,trailRaw);
   if(dir*(advPx-trailStop)<=0)urgent=true;
  }
  // 3) TP touch (either triggers server #ladderTakeProfit or detects instant fill of L.restingTp -> runner!)
  if(!urgent&&!L.runner){
   const tp=pos(L.tpPrice)??this.#ladderTp(p);
   if(tp>0&&dir*(favPx-tp)>=0)urgent=true;
  }
  // 4) Next ladder add level touched
  if(!urgent&&L.state==='WATCH'&&!L.pending&&L.filled<L.units.length){
   const nextPx=pos(L.next?.price);
   if(nextPx>0&&dir*(advPx-nextPx)<=0)urgent=true;
  }
  if(!urgent)return false;
  const nowTs=this.now();
  if(this.reconciling||!this.client||nowTs-this.lastFastReconcileAt<600)return false;
  this.lastFastReconcileAt=nowTs;
  void this.reconcile().catch(e=>this.log?.('[SCALP] fast reconcile',sym,e?.message));
  return true;
 }
 /** Held / watchlist / recheck coins first, then (with scanPriority) coins whose last closed 5m candles already moved,
  * then the rest in the order given. The set of coins is not changed, only the order. */
 #prioritized(order){
  if(!this.scanPriority||order.length<2)return order;
  const held=new Set(this.store.open.map(p=>p.symbol));
  const floor=Math.min(Number(this.config.settings?.minMovePct)||3.5,this.config.zoneSignals?(Number(this.config.zoneMinMovePct)||2.5):3.5);
  const rank=new Map();
  for(const [i,u] of order.entries()){
   let tier=2,move=null;
   if(held.has(u.symbol)||u.watch===true||this.reversalWatch.has(u.symbol))tier=0;
   else{try{move=Number(this.scanPriority(u.symbol))}catch{move=null}if(Number.isFinite(move)&&move>=floor*.5)tier=1}
   rank.set(u,{tier,move:Number.isFinite(move)?move:-1,i});
  }
  return [...order].sort((a,b)=>{const x=rank.get(a),y=rank.get(b);return x.tier-y.tier||(x.tier===1?y.move-x.move:0)||x.i-y.i});
 }
 /** Display only: remembers that a coin was read in a 5m scan today (KST); nothing reads it for a decision. */
 #markChecked(symbol){
  const now=this.now(),day=kstDay(now);
  if(this.coverage.day!==day)this.coverage={day,since:now,symbols:new Set()};
  this.coverage.symbols.add(symbol);
 }
 /** 오늘 검사한 종목: coins of the current universe read in a 5m scan today, out of the universe. */
 coverageStatus(){
  const c=this.coverage,today=kstDay(this.now()),total=this.universe.length;
  if(c.day!==today)return {day:today,since:null,checked:0,total};
  let checked=0;for(const u of this.universe)if(c.symbols.has(u.symbol))checked++;
  return {day:today,since:c.since,checked,total};
 }
 #barAlert(row){try{this.onBarAlert?.(row)}catch{}}
 async #refreshUniverse(now){
  if(this.universe.length&&now-this.universeAt<this.config.universeRefreshMs)return;
  const [tickers,contracts]=await Promise.all([this.tickers(),this.contracts()]);
  // tail: a coin past tailFrom in the volume ranking (Gate.io real account, 2026-12-22) — half size, and a book check.
  const from=Number(this.config.tailFrom)||0;
  const list=scalpUniverse(tickers,contracts,this.config.universeSize).map((u,i)=>from>0&&i>=from?{...u,tail:true}:u);
  // The watchlist first (tradable ones only), then the volume ranking without duplicates.
  const all=scalpUniverse(tickers,contracts,100000),watch=(this.config.watchlist||[]).map(sym=>all.find(u=>u.symbol===sym)).filter(Boolean).map(u=>({...u,watch:true}));
  const merged=[...watch,...list.filter(u=>!watch.some(w=>w.symbol===u.symbol))];
  if(this.config.mode==='TESTNET'&&this.tradfiUniverse){
   const catalog=await this.tradfiUniverse(contracts,tickers);
   merged.push(...catalog.eligible);
   this.tradfiStatus={at:now,total:catalog.total,eligible:catalog.eligible.map(t=>t.symbol),held:catalog.held,...(catalog.types?{types:catalog.types}:{})};
   this.universe=merged;this.universeAt=now;
  }else if(merged.length){this.universe=merged;this.universeAt=now}
 }
 /** The universe ordered by the price range of the last 8 scans' ticker snapshots (largest first), with
  * conservative flat-symbol prefiltering when the universe exceeds scanMaxSymbols so 5m scans finish fast. */
 async #byRecentMove(bucket){
  try{
  const pre=this.prefetch?.bucket===bucket?this.prefetch.rows:null;
  let rows=null;try{rows=await withTimeout(pre||(this.tickersFresh||this.tickers)(),pre?3000:5000)}catch{}
  if(!Array.isArray(rows))return [...this.universe];
  const px=new Map(),chg24=new Map();
  for(const r of rows){
   if(!r?.symbol)continue;
   const sym=String(r.symbol);
   const p=Number(r.lastPrice);if(p>0)px.set(sym,p);
   const c=Math.abs(Number(r.priceChangePercent));if(Number.isFinite(c))chg24.set(sym,c);
  }
  this.pxHist||=new Map();
  const live=new Set(this.universe.map(u=>u.symbol));for(const k of this.pxHist.keys())if(!live.has(k))this.pxHist.delete(k);
  const score=new Map();
  let warmed=0;
  for(const u of this.universe){const p=px.get(u.venueSymbol);if(!(p>0))continue;
   const h=(this.pxHist.get(u.symbol)||[]).filter(x=>x.bucket>bucket-8&&x.bucket!==bucket);h.push({bucket,p});this.pxHist.set(u.symbol,h);
   if(h.length>=2)warmed++;
   const ps=h.map(x=>x.p),lo=Math.min(...ps);score.set(u.symbol,(Math.max(...ps)-lo)/lo)}
  const sorted=[...this.universe].sort((a,b)=>{
   const sa=score.get(a.symbol)??-1,sb=score.get(b.symbol)??-1;
   if(sb!==sa)return sb-sa;
   return (chg24.get(b.venueSymbol)??-1)-(chg24.get(a.venueSymbol)??-1);
  });
  const maxSym=Number(this.config.scanMaxSymbols)||0;
  if(!(maxSym>0)||sorted.length<=maxSym)return sorted;
  const minMoveFloor=Math.min(Number(this.config.settings?.minMovePct)||3.5,this.config.zoneSignals?(Number(this.config.zoneMinMovePct)||2.5):3.5);
  const activeRange=(minMoveFloor/100)*0.35;
  const hasHist=warmed>=Math.ceil(sorted.length*0.5);
  const kept=[];
  for(const [i,u] of sorted.entries()){
   const mustScan=u.watch===true||this.reversalWatch.has(u.symbol)||i<maxSym||(hasHist&&(score.get(u.symbol)??0)>=activeRange);
   if(mustScan)kept.push(u);
  }
  return kept;
  }catch{return [...this.universe]} // any bad ticker data: the volume order
 }
 async scan(now=this.now()){
  if(this.scanning)return this.lastScan;this.scanning=true;
  const revision=this.entryRevision,bucket=Math.floor(now/I5),st={at:now,bucket,checked:0,signals:0,entered:0,error:null};this.lastScanBucket=bucket;
  // Timing (report only): candle close, scan start / end, candles from the closed-candle cache vs REST.
  st.barCloseAt=bucket*I5;st.startedAt=this.now();st.startLagMs=st.startedAt-st.barCloseAt;st.wsBars=0;st.restBars=0;
  const observations=[];let ahead=null;
  try{
   let why=this.#scanBlocked();
   // An UNKNOWN entry or PENDING FOK scale-in may already have settled on the venue; reconcile once before aborting the 5m scan.
   if(why==='UNRESOLVED_ORDER_STATE'&&!this.reconciling&&this.client){await this.reconcile();why=this.#scanBlocked()}
   if(why){st.error=why;return st}
   for(const [symbol,w] of this.reversalWatch)if(now-w.det.barAt>REVERSAL_RECHECK_MS)this.reversalWatch.delete(symbol);
   await this.#refreshUniverse(now);
   // Coins that moved most over the last ~35 minutes are read first (user 2026-11-17: by the 60th coin the
   // signal was ~50 s old and big movers drifted past the price check). One bulk ticker read per scan.
   const order=this.#prioritized(await this.#byRecentMove(bucket));st.firstSymbols=order.slice(0,5).map(u=>u.symbol);st.prefiltered=order.length;st.universeTotal=this.universe.length;
   // 단타 신호 지연 (user 2026-12-12 21:21 KST "신호 알림도 줄여줘"): with candlePrefetch > 1 (Gate.io real account) the
   // 5m candles of the coins in this order are read ahead, candlePrefetch at a time, while earlier coins are judged and
   // considered, so a candidate's checks no longer hold back every later coin's read. The same 61-candle read, the same
   // coins in the same order, the same judge: only when each read starts changes. 1 (default): one by one, as before.
   // With a closed-candle cache that can say what it holds (Gate.io, 2026-12-22 "개선해줘"): only the coins it cannot serve.
   // Until then the cache switched the read-ahead off and those coins were read one by one (45 coins after a restart: 23 s).
   ahead=this.#candleReadAhead(order,st,bucket);
   for(const [seq,u] of order.entries()){const ix=this.universe.indexOf(u);
    if(revision!==this.entryRevision)break;
    let loopWhy=this.#scanBlocked();
    if(loopWhy==='UNRESOLVED_ORDER_STATE'&&!this.reconciling&&this.client){await this.reconcile();loopWhy=this.#scanBlocked()}
    if(loopWhy)break;
    // BingX answers 100410 when the shared public request rate is exceeded (2026-11-16: 10 of 80 coins per
    // scan): wait a little and read that coin once more instead of skipping it.
    // The 60 closed candles a 61-candle REST read gives after the close: from the closed-candle cache when it has them
    // all (no paced REST read), else REST as before.
    let rows=null,src='REST';
    // 단타 지연 계측 (user 2026-12-08, 측정만): this coin's turn, record only (never read for a decision or a wait).
    const candleReqAt=this.now();
    const early=Boolean(ahead?.has(seq));
    if(this.closedCandles&&!early&&!u.signalSymbol&&!u.venueOnly){try{const hit=await this.closedCandles(u.symbol,'5m',60);if(Array.isArray(hit)&&hit.length===60){rows=hit;src=hit.source==='BINGX_WS'||hit.source==='GATE_WS'?hit.source:'WS'}}catch{}}
    // The cache's venue (BINGX_WS / GATE_WS: same-venue candles from market WebSocket) is a report label only.
    if(src!=='REST'){st.wsBars++;st.wsSource=src}
    else{
    try{rows=ahead?await ahead.take(seq):await this.#paced(()=>this.candles(u.symbol,'5m',61),st)}
    // Other read failures are counted and shown (2026-11-16: a missing 5m interval failed every read silently).
    catch(e){if(e?.code==='HTTP_429'){st.error='HTTP_429';this.cooldownUntil=this.now()+60000;break}st.failed=(st.failed||0)+1;st.lastFailure=e?.code||e?.message||'READ_FAILED';continue}
    st.restBars++;
    if(this.onRestCandles&&Array.isArray(rows))try{this.onRestCandles(u.symbol,'5m',rows,{early})}catch{}
    }
    const candleSeenAt=this.now();st.readMs=(st.readMs||0)+(candleSeenAt-candleReqAt);let confirmReqAt=null,confirmDoneAt=null;
    st.checked++;this.#markChecked(u.symbol);
    // Unified 2.5%+ score gate (40-coin backtest: 2.5~3.5% setups scoring >=65 achieved 100% WR without 4H/1D zone gating).
    // Respects explicit SCALP_ZONE_SIGNALS=off; falls back to legacy ZONE_REVERSAL + 4H/1D zone check when minScore===0 or scoreUnifiedMove===false.
    const unifiedScoreMove=Number(this.config.minScore)>0&&this.config.scoreUnifiedMove!==false;
    // The detection on one set of 5m rows, unchanged (counters are added below from the result that is used).
    const judge=list=>{
     const t=this.now(),closed=(Array.isArray(list)?list:[]).filter(r=>Number(r?.[6])<t).slice(-60);
     // Only the candle that has just closed (a late or missing candle is not traded later).
     if(!closed.length||Number(closed.at(-1)[0])!==(bucket-1)*I5)return {t,closed,det:null,kind:null,watched:null,zone:false};
     let det=detectScalpReversal(closed,{symbol:u.symbol,now:t,interval:'5m',settings:this.config.settings}),kind=SCALP_KINDS.MOVE,zone=false;
     if(!det.ok&&this.config.zoneSignals&&(this.config.settings.minMovePct??SCALP_TIMEFRAMES['5m'].minMovePct)>this.config.zoneMinMovePct){
      const alt=detectScalpReversal(closed,{symbol:u.symbol,now:t,interval:'5m',settings:{...this.config.settings,minMovePct:this.config.zoneMinMovePct}});
      if(alt.ok){det=alt;if(!unifiedScoreMove){kind=SCALP_KINDS.ZONE;zone=true}}
     }
     const watched=!det.ok?this.#recheckReversal(u.symbol,closed,t):null;
     if(watched){det=watched.det;kind=watched.kind}
     return {t,closed,det,kind,watched,zone};
    };
    let jd=judge(rows);
    // Early-close safety retry when scanDelayMs < 3000 (e.g. Gate LIVE 1500ms): if the venue has not published
    // the just-closed (bucket-1)*I5 candle yet (latest closed bar is bucket-2), wait briefly and re-read once.
    // A coin read ahead (`early`) was read before its turn: when that read still ended one candle short, it is read in its turn
    // as well, however late that is (review 2026-12-22: a candle published 3.5 s late was lost).
    if(src==='REST'&&!jd.det&&(early||Number(this.config.scanDelayMs)<3000&&this.now()-bucket*I5<3500)&&jd.closed.length&&Number(jd.closed.at(-1)[0])===(bucket-2)*I5){
     const retryWait=Math.max(0,Math.min(1500,Number(this.config.earlyCloseRetryMs??400)));
     if(retryWait>0)await sleep(retryWait);
     try{
      const retryRows=await this.candles(u.symbol,'5m',61);
      st.earlyCloseRetries=(st.earlyCloseRetries||0)+1;
      if(this.onRestCandles&&Array.isArray(retryRows))try{this.onRestCandles(u.symbol,'5m',retryRows)}catch{}
      jd=judge(retryRows);
     }catch(e){if(e?.code==='HTTP_429'){st.error='HTTP_429';this.cooldownUntil=this.now()+60000;break}}
    }
    // Same-venue WS stream-cache candles (BINGX_WS / GATE_WS): a coin that is a signal / entry candidate on the cache
    // candles is read again over REST and judged again with the same functions BEFORE any record, notice or order; only
    // that REST result is used, so every signal and entry equals the REST path. Non-candidates skip REST (0ms), except
    // volume near-misses within cacheVolumeTolerance which are re-judged over REST too.
    if(src==='BINGX_WS'||src==='GATE_WS'){
     const nearMiss=!jd.det?.ok&&this.#volumeNearMiss(u.symbol,jd);
     if(!jd.det?.ok&&!nearMiss){st.cacheNonCandidates=(st.cacheNonCandidates||0)+1;this.#cacheJudge({type:'NON_CANDIDATE',symbol:u.symbol,interval:'5m'})}
     else{
      if(nearMiss)st.cacheNearMiss=(st.cacheNearMiss||0)+1;
      let rest;confirmReqAt=this.now();
      try{rest=await this.#paced(()=>this.candles(u.symbol,'5m',61),st)}
      catch(e){st.confirmFailed=(st.confirmFailed||0)+1;if(e?.code==='HTTP_429'){st.error='HTTP_429';this.cooldownUntil=this.now()+60000;break}st.failed=(st.failed||0)+1;st.lastFailure=e?.code||e?.message||'READ_FAILED';continue}
      confirmDoneAt=this.now();
      if(this.onRestCandles&&Array.isArray(rest))try{this.onRestCandles(u.symbol,'5m',rest)}catch{}
      st.confirmReads=(st.confirmReads||0)+1;
      const jr=judge(rest),cmp=sameClosedCandles(jd.closed,jr.closed,this.cacheVolumeTolerance),changed=judgeKey(jd)!==judgeKey(jr);
      if(!cmp.equal)st.confirmMismatched=(st.confirmMismatched||0)+1;
      if(changed)st.confirmChanged=(st.confirmChanged||0)+1;
      this.#cacheJudge({type:'CONFIRM',symbol:u.symbol,interval:'5m',equal:cmp.equal,fields:cmp.fields,openTime:cmp.openTime,decisionChanged:changed,
       priceEqual:cmp.priceEqual,volumeOk:cmp.volumeOk,volumeRel:cmp.volumeRel,detail:cmp.detail,...(nearMiss?{nearMiss:true}:{})});
      jd=jr;
     }
    }
    const {t,closed,watched}=jd;let {det,kind}=jd;
    if(!det)continue;
    if(jd.zone)st.zoneSignals=(st.zoneSignals||0)+1;
    if(watched)st.rechecked=(st.rechecked||0)+1;
    if(!det.ok)continue;if(!watched&&kind===SCALP_KINDS.MOVE)st.signals++;
    // A candle already sent (any kind: same client id) is not looked at again.
    if(kind===SCALP_KINDS.ZONE&&this.store.sent.includes(scalpClientId(u.symbol,det.barAt,det.direction)))continue;
    // Journal context of this detection (no effect on the decision).
    const ctx={at:t,symbol:u.symbol,venueSymbol:u.venueSymbol,kind,direction:det.direction,barAt:det.barAt,evidence:det.evidence,atr:det.atr,lensEntry:det.entry,
     candle:watched?.candle??candleShape(closed.at(-1),det.direction),...(watched?{recheckedAt:Number(closed.at(-1)[6])}:{}),
     universe:{rank:ix+1,size:this.universe.length,quoteVolume:u.quoteVolume},scan:{startedAt:st.at,bucket,position:seq+1,of:this.universe.length,elapsedMs:t-st.at},reason:null,detail:null};
    // 지연 계측 (record only): candle close -> scan -> this coin's candles -> (REST re-judge) -> detection; the stages after
    // it are stamped by #consider / #enter on this same object (also kept on the position as p.latency).
    ctx.latency=scalpLatencyTrace({mode:this.execMode,trigger:SCALP_TRIGGERS.SCAN,path:src,confirmed:confirmDoneAt!=null,recheck:Boolean(watched),
     barCloseAt:det.barAt,scanStartAt:st.startedAt,candleReqAt,candleSeenAt,confirmReqAt,confirmDoneAt,detectedAt:t});
    this.cur=ctx;let r;
    try{
     if(!this.config.sides.includes(det.direction)){this.#skip(u.symbol,'SIDE_OFF',det.direction);r={entered:false,reason:'SIDE_OFF'}}
     else{
      // 매물대 반전: the zone touch first; then every rule of the 5 % scalp (#consider) unchanged.
      const z=kind===SCALP_KINDS.ZONE?await this.#zoneCheck(u,det,st):{ok:true};
      r=z.ok?await this.#consider(u,det,revision):z;
     }
    }finally{this.cur=null}
    {const done=this.now();ctx.latency.doneAt=done;st.considerMs=(st.considerMs||0)+(done-t);st.candidates=(st.candidates||0)+1}
    if(revision===this.entryRevision&&!r?.entered&&RECHECK_REASONS.has(r?.reason))this.reversalWatch.set(u.symbol,{det,kind,candle:ctx.candle});
    else this.reversalWatch.delete(u.symbol);
    if(r?.entered){st.entered++;if(kind===SCALP_KINDS.ZONE)st.zoneEntered=(st.zoneEntered||0)+1}
    // Candle close -> this signal / entry (a recheck of an older candle is not a delivery delay).
    if(!watched){const at=this.now();st.firstSignalLagMs??=at-st.barCloseAt;this.#barAlert({kind:r?.entered?'SCALP_ENTRY':'SCALP_SIGNAL',symbol:u.symbol,interval:'5m',barCloseAt:det.barAt,sentAt:at,path:src})}
    if(r?.reason!=='ALREADY_SENT'){
     if(this.config.wyckoffRecord&&this.signalsFile)observations.push({ctx,result:r});
     else this.#logSignal(ctx,r);
    }
   }
   // Scan duration on the positions this scan opened (journal only).
   for(const p of this.store.open)if(p.scan?.bucket===bucket)p.scan.durationMs=this.now()-st.at;
   if(!st.error&&st.failed&&!st.checked)st.error=`CANDLES_FAILED_${st.failed}:${st.lastFailure}`;
  }catch(e){st.error=e?.code||e?.message||'SCAN_FAILED'}
  finally{
   ahead?.stop();
   try{await this.#recordWyckoff(observations,st)}finally{st.finishedAt=this.now();st.durationMs=st.finishedAt-(st.startedAt??st.at);this.scanning=false;this.lastScan=st;this.#save()}
  }
  if(this.quickQueue.size&&!this.scanning)await this.#pumpQuickTick();
  if(this.pumpWatch.size&&this.armed&&!this.scanning)await this.#pumpTick();
  return st;
 }
 /** Add context to the existing signal journal after all entry decisions. No context result gates an order. */
 async #recordWyckoff(observations,st){
  if(!observations.length)return;
  const asOf=st.bucket*I5;
  const bucket=Math.floor(asOf/WYCKOFF_INTERVAL_MS);
  const higherCloseAt=Math.floor(asOf/LENS_HIGHER_INTERVAL_MS)*LENS_HIGHER_INTERVAL_MS;
  for(const [symbol,entry] of this.wyckoffCache)if(entry.bucket!==bucket)this.wyckoffCache.delete(symbol);
  const deadline=performance.now()+WYCKOFF_SCAN_BUDGET_MS;
  let canRead=!st.error&&!st.rateLimited;
  for(const {ctx,result} of observations){
   const timeLeft=Math.min(deadline-performance.now(),(st.bucket+1)*I5-this.now()-25_000);
   const status=state=>({version:1,timeframe:'15m',model:'WYCKOFF_STRUCTURE_OBSERVATION',status:state});
   let cached=this.wyckoffCache.get(ctx.symbol);
   if(!cached&&canRead&&timeLeft>0){
    const rows=await withTimeout(Promise.resolve().then(()=>this.candles(ctx.symbol,'15m',WYCKOFF_CANDLES)),Math.min(timeLeft,5000));
    if(Array.isArray(rows)){
     // Use the actual observation candle, including for a recheck of an older 5m candidate.
     cached={bucket,...observeScalpStructure(rows,{asOf})};
     if(cached.vsa.status!=='INSUFFICIENT_CANDLES')this.wyckoffCache.set(ctx.symbol,cached);
    }else{
     ctx.wyckoff=status('READ_FAILED');
     canRead=false;
    }
   }
   if(cached){
    const o=cached.map;
    const alignment=o.status==='CONFIRMED_RANGE'&&o.verdict?(o.verdict===ctx.direction?'ALIGNED':'OPPOSED'):null;
    ctx.wyckoff={...o,alignment};
    ctx.vsa=cached.vsa;
    const higher=this.trendCache.get(ctx.symbol)?.higher;
    ctx.aiLens={...cached.aiLens,
     higher4h:higher?.closedCandleAt===higherCloseAt?higher:null,
     riskMap:aiLensRiskMap(ctx.lensEntry,ctx.direction,cached.aiLens.atr14)};
   }else ctx.wyckoff??=status('READ_DEFERRED');
   ctx.vsa??=vsaStatus(ctx.wyckoff.status);
   ctx.aiLens??=aiLensStatus(ctx.wyckoff.status);
   this.#logSignal(ctx,result);
  }
 }
 #pumpStrategy(){
  if(this.config.mode!=='TESTNET')return SCALP_PUMP_STRATEGIES.REVERSAL;
  const s=String(this.config.pumpStrategy||'').toUpperCase();
  if(Object.values(SCALP_PUMP_STRATEGIES).includes(s))return s;
  return this.config.pumpImmediate===false?SCALP_PUMP_STRATEGIES.REVERSAL:SCALP_PUMP_STRATEGIES.TWO_PCT;
 }
 /** Cached 1D candles per symbol (until next 1D close, max 6h TTL) for TWO_PCT resistance calculation. */
 async #dailyRows(symbol,st={}){
  const now=this.now(),hit=this.dailyCache.get(symbol);
  if(hit&&now<hit.nextCloseAt&&now-hit.fetchedAt<6*3600000){hit.usedAt=now;return hit.rows}
  for(const [k,v] of this.dailyCache)if(now-v.usedAt>6*3600000)this.dailyCache.delete(k);
  let rows;
  try{rows=await this.#paced(()=>this.zoneCandles(symbol,'1d',182),st)}
  catch(e){if(e?.code==='HTTP_429'){this.cooldownUntil=this.now()+60000;st.error='HTTP_429'}return null}
  if(!Array.isArray(rows)||!rows.length)return null;
  const valid=rows.filter(r=>Array.isArray(r)&&Number.isFinite(Number(r[0]))&&Number.isFinite(Number(r[6]))).sort((a,b)=>Number(a[0])-Number(b[0]));
  const open=valid.find(r=>Number(r[6])>=now);
  const nextCloseAt=open?Number(open[6])+1:(valid.length?Number(valid.at(-1)[6])+1+86400000:now+86400000);
  this.dailyCache.set(symbol,{rows:valid,nextCloseAt,fetchedAt:now,usedAt:now});
  return valid;
 }
 /** 급변 알림 (crimepump 공습경보, user 2026-11-24 / 2026-11-26):
  *  - TWO_PCT (default on TESTNET): @ggangalt2_bot selects coins & direction (UP -> LONG, DOWN -> SHORT);
  *    watch 15m candles for >=2% strong trend candle -> pullback wick flip -> wick SL, 1D resistance/support TP (>=1:2 RR), 20x.
  *  - IMMEDIATE / REVERSAL: legacy reverse-entry modes on DOWN->LONG / UP->SHORT.
  * TESTNET only: refused in any other mode or with any other client. */
 async pumpAlert(alert){
  // 알림 역매매·단기 first (TESTNET only): an alert on one of its sides is its alone; the other side falls through to the
  // older pump-alert modes below (off unless SCALP_PUMP_ALERTS=on).
  const quick=await this.#pumpQuickRoute(alert);
  if(quick)return quick;
  if(this.config.pumpAlerts===false)return {entered:false,reason:'PUMP_ALERTS_OFF'};
  const activeMode=this.config.mode==='LIVE'&&this.config.allowLive===true?'LIVE':this.config.mode==='TESTNET'?'TESTNET':null;
  if(!activeMode||!this.client||this.client.mode!==activeMode)return {entered:false,reason:this.config.refused||'SCALP_TESTNET_ONLY'};
  const strat=this.#pumpStrategy();
  const symbol=String(alert?.symbol||'').toUpperCase(),dirRaw=alert?.dir==='UP'||alert?.dir==='DOWN'?alert.dir:null;
  if(!/^[A-Z0-9]{1,30}USDT$/.test(symbol)||!dirRaw)return {entered:false,reason:'PUMP_ALERT_INVALID'};
  if(!this.armed)return {entered:false,reason:'NOT_ARMED'};
  const now=this.now();
  const watchMin=strat===SCALP_PUMP_STRATEGIES.TWO_PCT?(Number(this.config.twoPctWatchMin)||TWO_PCT_DEFAULTS.watchMin):PUMP_WATCH_MIN;
  // The window runs from the alert's own time, not from its delivery (review 2026-11-24): an alert relayed late (listener
  // retries while the server restarts, a Telegram reconnect catch-up) keeps only what is left of it, and one older than
  // the window is not traded.
  const at=Number(alert.at),until=(Number.isFinite(at)&&at>0?Math.min(at,now):now)+watchMin*60000;
  if(now>=until)return {entered:false,reason:'PUMP_ALERT_STALE'};
  const normAlert={key:typeof alert.key==='string'?alert.key.slice(0,100):null,at:Number(alert.at)||now,dir:dirRaw,pct:Number(alert.pct)||null,low:Number(alert.low)||null,high:Number(alert.high)||null,price:Number(alert.price)||null,ticks:Number.isFinite(Number(alert.ticks))?Number(alert.ticks):null};
  const direction=strat===SCALP_PUMP_STRATEGIES.TWO_PCT?(dirRaw==='UP'?'LONG':'SHORT'):(dirRaw==='DOWN'?'LONG':'SHORT');
  this.pumpWatch.set(symbol,{symbol,direction,mode:strat,since:now,until,lastBucket:null,lastCheckAt:0,lastSkipKey:null,tries:0,lastReason:null,alert:normAlert});
  if(this.scanning)return {entered:false,queued:true,reason:'QUEUED_AFTER_SCAN'};
  return await this.#pumpEvaluate(symbol)??{entered:false,queued:true,reason:'QUEUED_AFTER_SCAN'};
 }
 /** 알림 역매매·단기 may act: TESTNET executor, config and client, and SCALP_PUMP_QUICK not off. Never on LIVE. */
 #pumpQuickOn(){
  return this.config?.pumpQuick===true&&this.config.allowLive!==true&&this.execMode==='TESTNET'&&this.config.mode==='TESTNET'&&this.client?.mode==='TESTNET';
 }
 /** null = not the quick fade's alert (off, LIVE, invalid, a side it does not trade); else its result (entered, queued or why not). */
 async #pumpQuickRoute(alert){
  if(!this.#pumpQuickOn())return null;
  // SCALP_PUMP_ALERTS=on (the older modes, opt-in) keeps every alert as before: the quick fade yields rather than
  // turning a TWO_PCT DOWN->SHORT into a LONG (review 2026-12-01).
  if(this.config.pumpAlerts!==false)return null;
  const T=SCALP_TRIGGERS.PUMP_QUICK,symbol=String(alert?.symbol||'').toUpperCase(),dirRaw=alert?.dir==='UP'||alert?.dir==='DOWN'?alert.dir:null;
  if(!/^[A-Z0-9]{1,30}USDT$/.test(symbol)||!dirRaw)return {entered:false,reason:'PUMP_ALERT_INVALID',trigger:T};
  const direction=dirRaw==='DOWN'?'LONG':'SHORT';
  // A side it does not trade (default: UP alerts -> no SHORT): the older modes' when SCALP_PUMP_ALERTS=on, else not traded.
  if(!(this.config.pumpQuickSides||[]).includes(direction))return this.config.pumpAlerts===false?{entered:false,reason:'PUMP_QUICK_SIDE_OFF',trigger:T}:null;
  const now=this.now();
  if(!this.armed)return {entered:false,reason:'NOT_ARMED',trigger:T};
  // As the older modes: the alert's own time (a late relay keeps only what is left of the window), never after delivery.
  const at=Number(alert.at),alertAt=Number.isFinite(at)&&at>0?Math.min(at,now):now;
  if(now-alertAt>(Number(this.config.pumpQuickMaxDelaySec)||PUMP_QUICK_DEFAULTS.maxDelaySec)*1000)return {entered:false,reason:'PUMP_QUICK_STALE',trigger:T};
  const item={symbol,direction,alertAt,alert:{key:typeof alert.key==='string'?alert.key.slice(0,100):null,at:alertAt,dir:dirRaw,pct:Number(alert.pct)||null,low:Number(alert.low)||null,high:Number(alert.high)||null,price:Number(alert.price)||null,ticks:Number.isFinite(Number(alert.ticks))?Number(alert.ticks):null}};
  if(this.scanning){this.quickQueue.set(`${symbol}|${direction}|${alertAt}`,item);return {entered:false,queued:true,reason:'QUEUED_AFTER_SCAN',trigger:T}}
  return await this.#pumpQuickEvaluate(item);
 }
 /** Queued quick-fade alerts, oldest first, once the lock is free; each result goes to the alert's record. */
 async #pumpQuickTick(){
  for(const [k,item] of [...this.quickQueue]){
   if(this.scanning)return;
   this.quickQueue.delete(k);
   try{const r=await this.#pumpQuickEvaluate(item);try{this.onPumpResult?.(item.alert.key,r)}catch{}}
   catch(e){this.log('[SCALP] quick',item.symbol,e?.message)}
  }
 }
 /** One 알림 역매매·단기 evaluation under the scan's lock (this.cur and the order path are shared with the scan). */
 async #pumpQuickEvaluate(item){
  const T=SCALP_TRIGGERS.PUMP_QUICK,{symbol,direction,alert,alertAt}=item;
  if(this.scanning){this.quickQueue.set(`${symbol}|${direction}|${alertAt}`,item);return {entered:false,queued:true,reason:'QUEUED_AFTER_SCAN',trigger:T}}
  const now=this.now(),bucket=Math.floor(now/I5),revision=this.entryRevision;
  this.scanning=true;
  const ctx={at:now,symbol,venueSymbol:null,kind:SCALP_KINDS.MOVE,trigger:T,pumpAlert:alert,direction,barAt:alertAt,reason:null,detail:null,
   evidence:{symbol,movePct:pos(alert.pct),alertDir:alert.dir,alertPrice:pos(alert.price),low:pos(alert.low),high:pos(alert.high),interval:'1m',pumpQuick:true,candleCloseAt:null},
   scan:{startedAt:now,bucket,position:null,of:null,elapsedMs:0,trigger:T,delayMs:now-alertAt}};
  this.cur=ctx;
  const skip=(reason,detail=null)=>{this.#skip(symbol,reason,detail);return {entered:false,reason}};
  let r=null;
  try{
   if(!this.#pumpQuickOn())return r=skip('PUMP_QUICK_TESTNET_ONLY');
   {const why=this.#blocked();if(why)return r=skip(why)}
   const late=this.now()-alertAt;
   if(late>(Number(this.config.pumpQuickMaxDelaySec)||PUMP_QUICK_DEFAULTS.maxDelaySec)*1000)return r=skip('PUMP_QUICK_STALE',`${Math.round(late/1000)}초`);
   // The universe carries BTCUSDT for the BTC shock guard (#precheck).
   try{await this.#refreshUniverse(now)}catch{}
   if(!this.universe.some(x=>x.symbol==='BTCUSDT'))return r=skip('PUMP_UNIVERSE_UNAVAILABLE');
   const c=(await this.contracts(symbol).catch(()=>null))?.get?.(symbol),vs=String(c?.venueSymbol||'');
   if(!c?.tradable||c.tradfi||!/^[A-Z0-9]{1,20}-USDT$/.test(vs)||vs.startsWith('NC'))return r=skip('PUMP_NOT_ON_BINGX',c?(c.tradable?vs:'거래 중지'):'목록에 없음');
   ctx.venueSymbol=vs;
   const ix=this.universe.findIndex(x=>x.symbol===symbol),u={symbol,venueSymbol:vs,quoteVolume:ix>=0?this.universe[ix].quoteVolume:null};
   ctx.universe={rank:ix>=0?ix+1:null,size:this.universe.length,quoteVolume:u.quoteVolume};
   const det={ok:true,pumpQuick:true,singleTarget:true,symbol,direction,kind:SCALP_KINDS.MOVE,interval:'1m',pattern:T,barAt:alertAt,entry:pos(alert.price),atr:null,evidence:ctx.evidence};
   r=await this.#considerQuick(u,det,revision);
   return r;
  }catch(e){return r=skip('ENTRY_SETUP_FAILED',venueErrorText(e))}
  finally{
   this.cur=null;this.scanning=false;
   if(r&&r.reason!=='ALREADY_SENT')try{this.#logSignal(ctx,r)}catch{}
   if(r)r.trigger=T;
   this.#save();
  }
 }
 /** The quick fade's order: #precheck (BTC guard, caps, one per symbol, another strategy's coin, loss cooldown), a fixed-margin
  * plan (planPumpQuick), the margin caps and the shared budget, then the common entry path (#enter: stop attached, one
  * take-profit, the hold deadline). No score, no ladder, no adds. */
 async #considerQuick(u,det,revision){
  const D=PUMP_QUICK_DEFAULTS,cfg=this.config,key=pumpQuickClientId(det.crime?`crime/${u.symbol}`:u.symbol,det.barAt,det.direction),skip=(reason,detail)=>{this.#skip(u.symbol,reason,detail);return {entered:false,reason}};
  if(this.store.sent.includes(key))return {entered:false,reason:'ALREADY_SENT'};
  {const why=this.#blocked()||(revision!==this.entryRevision?'NOT_ARMED':null);if(why)return skip(why)}
  if(!det.crime&&!this.#pumpQuickOn())return skip('PUMP_QUICK_TESTNET_ONLY');
  const pre=await this.#precheck(u,det);if(pre)return pre;
  this.reserved.add(u.symbol);this.reservedDirections.set(u.symbol,det.direction);
  try{
   const [contractsMap,rawPrice,funds,levInfo]=await Promise.all([
    this.contracts(u.symbol).catch(()=>null),
    withTimeout(Promise.resolve().then(()=>this.priceOf(u.symbol,u.venueSymbol)),3000),
    this.#funds(),
    typeof this.client.leverage==='function'?Promise.resolve().then(()=>this.client.leverage(u.venueSymbol)).catch(()=>null):null]);
   const c=contractsMap?.get?.(u.symbol);if(!c?.tradable)return skip('CONTRACT_UNAVAILABLE');
   if(!funds)return skip('NO_BALANCE');
   const want=det.crime?.leverage||Number(cfg.pumpQuickLeverage)||D.leverage,maxVenue=Number((det.direction==='SHORT'?levInfo?.maxShortLeverage:levInfo?.maxLongLeverage)??levInfo?.maxLeverage);
   if(det.crime&&maxVenue>0&&maxVenue<(det.direction==='SHORT'?2:5))return skip('LEVERAGE_UNAVAILABLE');
   const plan=planPumpQuick({direction:det.direction,price:pos(rawPrice),contract:c,marginUSD:det.crime?.marginUSD||Number(cfg.pumpQuickMarginUSD)||D.marginUSD,
    leverage:maxVenue>0?Math.min(want,Math.floor(maxVenue)):want,tpPct:det.crime?D.tpPct:Number(cfg.pumpQuickTpPct)||D.tpPct,slPct:det.crime?D.slPct:Number(cfg.pumpQuickSlPct)||D.slPct});
   if(this.cur)this.cur.plan={price:pos(rawPrice),ok:plan.ok,entry:plan.entry??null,stop:plan.stop??null,targets:plan.targets??null,netRR:plan.netRR??null,qty:plan.qty??null,
    riskUSD:plan.riskUSD??null,marginUSD:plan.marginUSD??null,leverage:plan.leverage??null,alertPrice:det.entry??null};
   if(!plan.ok)return skip(plan.reason,plan.detail);
   const shared=this.budget?.snapshot(funds.equity,{who:'scalp'});
   if(shared&&!shared.ok)return skip('TESTNET_BUDGET_UNAVAILABLE');
   // Per position (maxMarginPct), all scalps / the shared cap (maxTotalMarginPct), 90 % of the free margin.
   const room=Math.min(funds.equity*cfg.maxMarginPct/100,(shared?.marginCapUSD??funds.equity*cfg.maxTotalMarginPct/100)-(shared?.marginUSD??this.#usedMargin()),funds.available!=null?funds.available*.9:Infinity);
   if(plan.marginUSD>room+1e-9)return skip('MARGIN_CAP',`$${plan.marginUSD.toFixed(2)} > $${Math.max(0,room).toFixed(2)}`);
   if(this.budget?.check({equity:funds.equity,newRiskUSD:plan.riskUSD,newMarginUSD:plan.marginUSD,who:'scalp'}).ok)
    this.reservedRisk.set(u.symbol,{riskUSD:plan.riskUSD,marginUSD:plan.marginUSD});
   return await this.#enter(u,det,c,plan,key,{revision,equity:funds.equity});
  }catch(e){return skip(e?.code==='HTTP_429'?'HTTP_429':'ENTRY_SETUP_FAILED',venueErrorText(e))}
  finally{this.reserved.delete(u.symbol);this.reservedDirections.delete(u.symbol);this.reservedRisk.delete(u.symbol)}
 }
 async #pumpTick(){
  for(const symbol of [...this.pumpWatch.keys()]){
   if(this.scanning)return;
   await this.#pumpEvaluate(symbol).catch(e=>this.log('[SCALP] pump',symbol,e?.message));
  }
 }
 /** One evaluation of a 급변 알림 candidate (TWO_PCT 15m poll, IMMEDIATE entry, or 5m REVERSAL close). */
 async #pumpEvaluate(symbol){
  const w=this.pumpWatch.get(symbol);if(!w)return null;
  const now=this.now(),bucket=Math.floor(now/I5);
  if(now>w.until){this.pumpWatch.delete(symbol);return {entered:false,reason:'PUMP_WATCH_EXPIRED'}}
  const mode=w.mode||this.#pumpStrategy();
  const isTwoPct=mode===SCALP_PUMP_STRATEGIES.TWO_PCT&&this.config.mode==='TESTNET';
  const immediate=mode===SCALP_PUMP_STRATEGIES.IMMEDIATE&&this.config.mode==='TESTNET';
  if(isTwoPct){
   const pollMs=Number(this.config.twoPctPollMs)||TWO_PCT_DEFAULTS.pollMs;
   if(this.scanning||(w.lastCheckAt>0&&now-w.lastCheckAt<pollMs))return null;
   w.lastCheckAt=now;
  }else{
   // Non-immediate mode waits for this candle's 5m scan to settle first; immediate mode enters right away (unless a scan holds the lock).
   if(w.lastBucket===bucket||this.scanning||(!immediate&&this.lastScanBucket!==bucket))return null;
   w.lastBucket=bucket;
  }
  // The scan's lock: #consider and the journal context (this.cur) are shared with the 5m scan.
  this.scanning=true;w.tries++;
  const revision=this.entryRevision,st={at:now,bucket,checked:0};
  // Only this watch: a newer alert for the coin that came during the evaluation keeps its own (and gets its own result).
  const done=(r,{stop=false}={})=>{w.lastReason=r?.entered?'ENTERED':r?.reason??null;if((stop||r?.entered||PUMP_STOP_REASONS.has(r?.reason))&&this.pumpWatch.get(symbol)===w)this.pumpWatch.delete(symbol);
   // The alert's record (pump-alerts.json) keeps the latest decision for it (server: PumpAlertBook.attachScalp).
   try{this.onPumpResult?.(w.alert.key,{...r,tries:w.tries})}catch{}
   return r};
  const ctx={at:now,symbol,venueSymbol:null,kind:SCALP_KINDS.MOVE,trigger:SCALP_TRIGGERS.PUMP,pumpAlert:w.alert,direction:w.direction,barAt:null,reason:null,detail:null,
   scan:{startedAt:now,bucket,position:null,of:null,elapsedMs:0,trigger:SCALP_TRIGGERS.PUMP,try:w.tries}};
  this.cur=ctx;
  const skip=(reason,detail=null,opt)=>{
   const dedupKey=opt?.dedup?`${reason}|${Math.floor(this.now()/TWO_PCT_INTERVAL_MS)}`:null;
   if(!dedupKey||w.lastSkipKey!==dedupKey){this.#skip(symbol,reason,detail);if(dedupKey)w.lastSkipKey=dedupKey}
   return done({entered:false,reason},opt);
  };
  let r;
  try{
   {const why=this.#blocked();if(why)return r=skip(why,null,{stop:immediate})}
   if(!this.config.sides.includes(w.direction))return r=skip('SIDE_OFF',w.direction,{stop:true});
   // The universe carries BTCUSDT for the BTC shock guard and the BTC 4H trend of the score: never evaluated without it.
   try{await this.#refreshUniverse(now)}catch{}
   if(!this.universe.some(x=>x.symbol==='BTCUSDT'))return r=skip('PUMP_UNIVERSE_UNAVAILABLE',null,{stop:immediate});
   // BingX must list it as an ordinary USDT perpetual (stock / fx 'NC*' contracts are not scalped, as scalpUniverse).
   const c=(await this.contracts(symbol).catch(()=>null))?.get?.(symbol),vs=String(c?.venueSymbol||'');
   if(!c?.tradable||c.tradfi||!/^[A-Z0-9]{1,20}-USDT$/.test(vs)||vs.startsWith('NC'))return r=skip('PUMP_NOT_ON_BINGX',c?(c.tradable?vs:'거래 중지'):'목록에 없음',{stop:true});
   ctx.venueSymbol=vs;
   const ix=this.universe.findIndex(x=>x.symbol===symbol),u={symbol,venueSymbol:vs,quoteVolume:ix>=0?this.universe[ix].quoteVolume:null};
   ctx.universe={rank:ix>=0?ix+1:null,size:this.universe.length,quoteVolume:u.quoteVolume};
   if(isTwoPct){
    let rows15m=null;
    try{rows15m=await this.#paced(()=>this.candles(symbol,TWO_PCT_INTERVAL,20),st)}
    catch(e){if(e?.code==='HTTP_429'){this.cooldownUntil=this.now()+60000;return r=skip('HTTP_429',e?.code||e?.message)}return r=skip('PUMP_CANDLES_FAILED',e?.code||e?.message,{dedup:true})}
    const [rows1d,livePx,levInfo]=await Promise.all([
     this.#dailyRows(symbol,st),
     withTimeout(Promise.resolve().then(()=>this.priceOf(symbol,vs)),3000).catch(()=>null),
     typeof this.client?.leverage==='function'?Promise.resolve().then(()=>this.client.leverage(vs)).catch(()=>null):null,
    ]);
    if(st.error==='HTTP_429')return r=skip('HTTP_429');
    const maxVenue=Number((w.direction==='SHORT'?levInfo?.maxShortLeverage:levInfo?.maxLongLeverage)??levInfo?.maxLeverage);
    const cfgLev=Number(this.config.twoPctLeverage??TWO_PCT_DEFAULTS.leverage);
    const targetLev=Math.max(1,Math.floor(maxVenue>0?Math.min(cfgLev,maxVenue):cfgLev));
    const t=this.now();
    const setup=detectTwoPctSetup({
     rows15m,
     rows1d,
     direction:w.direction,
     livePrice:pos(livePx),
     now:t,
     leverage:targetLev,
     costs:{...SCALP_EXEC_COSTS,takerRate:Math.max(SCALP_EXEC_COSTS.takerRate,pos(c.takerFeeRate)??0)},
     config:{
      minBodyPct:this.config.twoPctMinBodyPct??TWO_PCT_DEFAULTS.minBodyPct,
      minNetRR:this.config.twoPctMinNetRR??TWO_PCT_DEFAULTS.minNetRR,
      partialTpRR:this.config.twoPctPartialTpRR??TWO_PCT_DEFAULTS.partialTpRR,
      maxTpRR:this.config.twoPctMaxTpRR??TWO_PCT_DEFAULTS.maxTpRR,
      maxTpDistPct:this.config.twoPctMaxTpDistPct??TWO_PCT_DEFAULTS.maxTpDistPct,
      minStopPct:this.config.twoPctMinStopPct??TWO_PCT_DEFAULTS.minStopPct,
      maxStopPct:this.config.twoPctMaxStopPct??TWO_PCT_DEFAULTS.maxStopPct,
      maxStopRoePct:this.config.twoPctMaxStopRoePct??TWO_PCT_DEFAULTS.maxStopRoePct,
      leverage:targetLev,
     },
    });
    ctx.at=t;
    if(!setup.ok)return r=skip(setup.reason,setup.detail,{dedup:true,stop:setup.reason==='SCALP_INTERVAL_UNSUPPORTED'});
    const setupTargets=Array.isArray(setup.targets)&&setup.targets.length?setup.targets:[setup.tp];
    const det={
     ok:true,twoPct:true,singleTarget:setupTargets.length===1,symbol,direction:w.direction,kind:SCALP_KINDS.MOVE,interval:TWO_PCT_INTERVAL,
     barAt:setup.entryCandle.openTime,entry:setup.entry,stop:setup.stop,targets:setupTargets,leverage:targetLev,atr:setup.atr,
     twoPctMeta:{
      direction:w.direction,baseCandle:setup.baseCandle,entryCandle:setup.entryCandle,resistance:setup.resistance,targetLevel:setup.targetLevel,tpSource:setup.tpSource,
      allTimeHigh:setup.allTimeHigh,allTimeLow:setup.allTimeLow,netRR:setup.netRR,tp1NetRR:setup.tp1NetRR??setup.netRR,tp1:setup.tp1??setup.tp,tp2:setup.tp2??setup.tp,
      splitPartial:setup.splitPartial===true,tpCapped:setup.tpCapped===true,rawDailyTp:setup.rawDailyTp??setup.tp,
      stopDistPct:setup.stopDistPct,lowerWickPct:setup.lowerWickPct,wickPct:setup.wickPct,leverage:targetLev,
     },
     evidence:{
      symbol,origin:setup.baseCandle.open,extreme:setup.stop,movePct:setup.baseCandle.bodyPct,
      interval:TWO_PCT_INTERVAL,twoPct:true,candleCloseAt:setup.baseCandle.closeTime,
     },
    };
    ctx.barAt=det.barAt;ctx.evidence=det.evidence;ctx.atr=det.atr;ctx.lensEntry=det.entry;
    r=await this.#consider(u,det,revision);
    return done(r);
   }
   if(immediate){
    let rows=null;
    try{rows=await this.#paced(()=>this.candles(symbol,'5m',20),st)}
    catch(e){if(e?.code==='HTTP_429'){this.cooldownUntil=this.now()+60000;return r=skip('HTTP_429',e?.code||e?.message,{stop:true})}}
    const t=this.now(),closed=(Array.isArray(rows)?rows:[]).filter(x=>Number(x?.[6])<t);
    const lastClose=pos(closed.at(-1)?.[4]);
    const refPrice=pos(w.alert.price)??lastClose;
    const ap=atrPct(closed,{now:t});
    const estAtr=Number.isFinite(ap)&&ap>0&&refPrice?refPrice*ap/100:(refPrice?refPrice*0.015:null);
    const d=dirOf(w.direction);
    const span=refPrice?Math.max(pos(w.alert.high)&&pos(w.alert.low)?Math.abs(w.alert.high-w.alert.low):0,refPrice*Math.max(0.02,(Number(w.alert.pct)||10)/100)):0;
    const barAt=bucket*I5;
    const det={ok:true,immediatePump:true,symbol,direction:w.direction,kind:SCALP_KINDS.MOVE,barAt,entry:refPrice,atr:estAtr,immediateSpan:span,
     stop:refPrice?(d>0?Math.max(refPrice*0.5,refPrice-Math.max((estAtr||refPrice*0.015)*1.5,refPrice*0.02)):refPrice+Math.max((estAtr||refPrice*0.015)*1.5,refPrice*0.02)):null,
     targets:refPrice?[refPrice+d*span*0.382,refPrice+d*span*0.618,refPrice+d*span*0.786]:[],
     evidence:{symbol,origin:d>0?(pos(w.alert.high)??refPrice):(pos(w.alert.low)??refPrice),extreme:d>0?(pos(w.alert.low)??refPrice):(pos(w.alert.high)??refPrice),
      movePct:Number(w.alert.pct)||0,immediate:true,interval:'5m',candleCloseAt:barAt}};
    ctx.at=t;ctx.barAt=barAt;ctx.evidence=det.evidence;ctx.atr=estAtr;ctx.lensEntry=refPrice;
    r=await this.#consider(u,det,revision);
    return done(r,{stop:true});
   }
   let rows;
   try{rows=await this.#paced(()=>this.candles(symbol,'5m',61),st)}
   catch(e){if(e?.code==='HTTP_429')this.cooldownUntil=this.now()+60000;return r=skip(e?.code==='HTTP_429'?'HTTP_429':'PUMP_CANDLES_FAILED',e?.code||e?.message)}
   const t=this.now(),closed=(Array.isArray(rows)?rows:[]).filter(x=>Number(x?.[6])<t).slice(-60);
   if(!closed.length||Number(closed.at(-1)[0])!==(bucket-1)*I5)return r=skip('PUMP_CANDLES_STALE');
   // The alert stands in for the move size only (minMovePct); ATR multiple, volume climax, RSI, rejection candle,
   // retrace and targets are checked as in the scan, on the alert's side only.
   const det=detectScalpReversal(closed,{symbol,now:t,interval:'5m',settings:{...this.config.settings,minMovePct:0},only:w.direction});
   ctx.at=t;ctx.evidence=det.evidence??null;
   if(!det.ok){ctx.reason='PUMP_NO_REVERSAL';ctx.detail=(det.reasons||[]).join(',');return r=skip('PUMP_NO_REVERSAL',(det.reasons||[]).join(','))}
   Object.assign(ctx,{barAt:det.barAt,evidence:det.evidence,atr:det.atr,lensEntry:det.entry,candle:candleShape(closed.at(-1),det.direction)});
   r=await this.#consider(u,det,revision);
   return done(r);
  }catch(e){r=skip('ENTRY_SETUP_FAILED',venueErrorText(e),{stop:immediate});return r}
  finally{
   this.cur=null;this.scanning=false;
   // A detected reversal goes to the signal journal (scalp-signals-*.jsonl) with trigger PUMP_ALERT, as the scan's do;
   // earlier stops (not listed, no reversal, blocked) are in the skip list and in the alert's record (pump-alerts.json).
   if(r&&ctx.barAt!=null&&r.reason!=='ALREADY_SENT')try{this.#logSignal(ctx,r)}catch{}
   this.#save();
  }
 }
 queueCrimeScan({at,entries,tops},maxAgeMs){
  this.crimeQueue=[];this.crimeScanAt=at;
  if(!this.config.crimeRadarTrade||this.config.mode!=='TESTNET'||this.client?.mode!=='TESTNET'||!this.armed)return;
  const expiresAt=at+maxAgeMs;
  const topSymbols=new Set(tops.map(row=>row.symbol));
  this.crimeQueue=[
   ...tops.map(row=>({row,direction:'SHORT',at,expiresAt})),
   ...entries.filter(row=>!topSymbols.has(row.symbol)).map(row=>({row,direction:'LONG',at,expiresAt})),
  ];
 }
 async processCrimeScan(){
  if(this.scanning||!this.crimeQueue.length)return;
  const {row,direction,at,expiresAt}=this.crimeQueue.shift();
  if(!this.config.crimeRadarTrade||this.config.mode!=='TESTNET'||this.client?.mode!=='TESTNET'||this.now()>=expiresAt||this.#blocked())return;
  const revision=this.entryRevision,symbol=row.symbol;
  const venueSymbol=symbol.replace(/USDT$/,'-USDT');
  const trigger='CRIME_RADAR';
  this.scanning=true;
  const evidence={symbol,score:row.score};
  this.cur={at,symbol,venueSymbol,kind:trigger,trigger,direction,barAt:at,evidence};
  try{
   let marginUSD=PUMP_QUICK_DEFAULTS.marginUSD;
   if(direction==='SHORT'){
    const long=this.store.open.find(p=>p.crime&&p.mode==='TESTNET'&&p.symbol===symbol&&p.direction==='LONG'&&p.status==='OPEN');
    if(!long||!(long.openedAt<at)||long.crime.flipAttempted||!(long.initialMarginUSD>0))return;
    marginUSD=long.initialMarginUSD;
    const close=await this.closePosition(long.id,{crimeFlip:{revision,at,expiresAt}});
    if(!close.ok||close.alreadyFlat||close.cleanupPending||!close.fullFlipFill)return;
   }
   const leverage=direction==='SHORT'?2:Math.max(5,Math.min(10,5+Math.floor((row.score-75)/5)));
   const det={crime:{score:row.score,leverage,marginUSD,expiresAt},direction,singleTarget:true,
    pattern:trigger,barAt:at,entry:row.lastPrice,evidence};
   return await this.#considerQuick({symbol,venueSymbol},det,revision);
  }catch(e){this.#skip(symbol,'ENTRY_SETUP_FAILED',venueErrorText(e))}
  finally{this.cur=null;this.scanning=false;this.#save()}
 }
 /** Evaluate a backtest-validated 4H/1H high-sweep + RSI(14) bearish-divergence signal on TESTNET under its own
  * separate category (kind/trigger = SWEEP_DIV, fixed SL + 2R TP, never mixed with 단타·급변 or TRADER_LADDER). */
 async considerSweepSignal(sig){
  if(!sig||typeof sig!=='object')return {entered:false,reason:'SWEEP_DIV_INVALID'};
  if(this.config.mode!=='TESTNET')return {entered:false,reason:'SCALP_TESTNET_ONLY'};
  if(this.config.sweepDivTrade===false)return {entered:false,reason:'SWEEP_DIV_OFF'};
  const sym=String(sig.symbol||'').replace(/[-_]/g,'').toUpperCase();
  if(!/^[A-Z0-9]{4,25}$/.test(sym))return {entered:false,reason:'SWEEP_DIV_INVALID'};
  const tiers=Array.isArray(this.config.sweepDivTiers)&&this.config.sweepDivTiers.length?this.config.sweepDivTiers:['TOP','STRONG','VALID'];
  if(!tiers.includes(String(sig.tier||'').toUpperCase()))return {entered:false,reason:'SWEEP_DIV_TIER_FILTERED'};
  const entry=pos(sig.entryRef??sig.close),stop=pos(sig.stopRef),tp=pos(sig.tp2rRef),atr=pos(sig.atr);
  if(!(entry&&stop&&tp&&stop>entry&&tp<entry))return {entered:false,reason:'SWEEP_DIV_INVALID_LEVELS'};
  const blocked=this.#blocked();
  if(blocked)return {entered:false,reason:blocked};
  if(this.scanning)return {entered:false,reason:'SCAN_BUSY'};
  this.scanning=true;
  const revision=this.entryRevision,now=this.now();
  const tf=String(sig.timeframe||'4h').toLowerCase();
  const sweepMeta={
   timeframe:tf,tfLabel:sig.tfLabel||tf.toUpperCase(),tier:sig.tier||'VALID',
   sweepLevel:sig.sweepLevel??null,sweepHigh:sig.sweepHigh??null,
   rsiNow:sig.rsiNow??null,rsiPrev:sig.rsiPrev??null,rsiDrop:sig.rsiDrop??null,
   ema200:sig.ema200??null,belowEma200:sig.belowEma200??null,riskPct:sig.riskPct??null,
  };
  const ctx={at:now,symbol:sym,venueSymbol:null,kind:SCALP_KINDS.SWEEP,trigger:SCALP_TRIGGERS.SWEEP,sweepDiv:sweepMeta,
   direction:'SHORT',barAt:Number(sig.barTime)||now,reason:null,detail:null,
   scan:{startedAt:now,bucket:Math.floor(now/I5),position:null,of:null,elapsedMs:0,trigger:SCALP_TRIGGERS.SWEEP}};
  this.cur=ctx;
  let r=null;
  try{
   // A Binance sweep never trades a Gate.io TradFi contract that only shares its ticker (venueOnly / tradfi).
   let u=this.universe.find(x=>x.symbol===sym&&!x.venueOnly)||null;
   if(!u&&typeof this.contracts==='function'){
    const map=await this.contracts(sym).catch(()=>null);
    const c=map?.get?.(sym);
    if(c?.tradable&&!c.tradfi&&c.venueSymbol)u={symbol:sym,venueSymbol:c.venueSymbol};
   }
   if(!u&&typeof this.client?.contracts==='function'){
    const list=await this.client.contracts().catch(()=>[]);
    const c=(Array.isArray(list)?list:[]).find(x=>String(x?.symbol||'').replace(/[-_]/g,'').toUpperCase()===sym);
    if(c)u={symbol:sym,venueSymbol:c.symbol,contract:c};
   }
   if(!u){this.#skip(sym,'SWEEP_NOT_ON_BINGX');return r={entered:false,reason:'SWEEP_NOT_ON_BINGX'}}
   ctx.venueSymbol=u.venueSymbol??null;
   const det={
    ok:true,sweepDiv:true,singleTarget:true,symbol:sym,direction:'SHORT',kind:SCALP_KINDS.SWEEP,
    interval:tf,pattern:`SWEEP_DIV_${tf.toUpperCase()}`,barAt:ctx.barAt,
    entry,stop,targets:[tp],atr:atr??(stop-entry)/1.5,
    leverage:this.config.sweepDivLeverage??5,
    sweepDivMeta:sweepMeta,
    evidence:{symbol:sym,movePct:sig.riskPct??null,rsiPeak:sig.rsiNow??null,interval:tf,sweepDiv:true,candleCloseAt:ctx.barAt},
   };
   ctx.evidence=det.evidence;ctx.atr=det.atr;ctx.lensEntry=entry;
   r=await this.#consider(u,det,revision);
   return r;
  }catch(e){
   this.#skip(sym,'ENTRY_SETUP_FAILED',venueErrorText(e));
   return r={entered:false,reason:'ENTRY_SETUP_FAILED'};
  }finally{
   this.cur=null;this.scanning=false;
   if(r&&ctx.barAt!=null&&r.reason!=='ALREADY_SENT')try{this.#logSignal(ctx,r)}catch{}
   this.#save();
  }
 }
 async considerBoxRetestSignal(sig){
  if(this.execMode!=='TESTNET'||this.config.mode!=='TESTNET'||this.client?.mode!=='TESTNET')
   return {entered:false,reason:'SCALP_TESTNET_ONLY'};
  const now=this.now(),symbol=sig?.symbol,barAt=Number(sig?.barAt);
  if(!/^[A-Z0-9]{1,20}USDT$/.test(symbol??'')||!this.boxRetestEligible(symbol))
   return {entered:false,reason:'BOX_RETEST_NOT_COMMON'};
  if(!Number.isSafeInteger(barAt)||barAt%BOX_HOUR!==0||
     now<barAt||now-barAt>BOX_SIGNAL_MAX_AGE)return {entered:false,reason:'BOX_RETEST_STALE'};
  const dir=sig.direction==='LONG'?1:sig.direction==='SHORT'?-1:0;
  const {entry,stop,target,atr}=sig;
  if(!dir||![entry,stop,target,atr].every(x=>Number.isFinite(x)&&x>0)||
     dir*(entry-stop)<=0||dir*(target-entry)<=0)return {entered:false,reason:'BOX_RETEST_INVALID'};
  const blocked=this.#blocked();
  if(blocked)return {entered:false,reason:blocked};
  if(this.scanning)return {entered:false,reason:'SCAN_BUSY'};
  if(this.store.open.filter(p=>p.trigger===BOX_RETEST).length>=BOX_MAX_OPEN)return {entered:false,reason:'BOX_RETEST_MAX_OPEN'};
  this.scanning=true;
  const revision=this.entryRevision,venueSymbol=symbol.replace(/USDT$/,'-USDT');
  const evidence={level:sig.level,upper:sig.upper,lower:sig.lower,targetSource:sig.targetSource,
   breakoutAt:sig.breakoutAt,extreme:sig.extreme,candleCloseAt:barAt,interval:'1h'};
  const ctx={at:now,symbol,venueSymbol,kind:BOX_RETEST,trigger:BOX_RETEST,direction:sig.direction,barAt,evidence};
  this.cur=ctx;
  let result;
  try{
   const det={...sig,ok:true,boxRetest:true,singleTarget:true,targets:[target],pattern:BOX_RETEST,evidence};
   result=await this.#consider({symbol,venueSymbol},det,revision);
   return result;
  }finally{
   this.cur=null;
   this.scanning=false;
   if(result&&result.reason!=='ALREADY_SENT')try{this.#logSignal(ctx,result)}catch{}
   this.#save();
  }
 }
 #recheckReversal(symbol,closed,now){
  const candidate=this.reversalWatch.get(symbol);
  if(!candidate)return null;
  const {det}=candidate,dir=dirOf(det.direction);
  const first=Math.ceil(det.barAt/I5)*I5,bars=closed.filter(r=>Number(r[0])>=first);
  if(!bars.length)return null;
  const invalid=now-det.barAt>REVERSAL_RECHECK_MS||bars.some((r,i)=>{
   const low=pos(r[3]),high=pos(r[2]);
   return Number(r[0])!==first+i*I5||!low||!high||
    (dir>0?low<=det.evidence.extreme||high>=det.targets[0]:high>=det.evidence.extreme||low<=det.targets[0]);
  });
  if(invalid){this.reversalWatch.delete(symbol);return null}
  const bar=bars.at(-1),open=pos(bar[1]),close=pos(bar[4]);
  return open&&close&&dir*(close-open)>0?candidate:null;
 }
 #cacheJudge(event){try{this.onCacheJudge?.(event)}catch{}}
 /** BingX cache volume near-miss (2026-12-09): the cache judgement failed on the volume-climax rule (the rule reads the same
  * candles for both sides) and the same detection passes with only climaxVolume lowered by (1 - cacheVolumeTolerance)^2
  * (each cached volume may be up to the tolerance short or long, so the climax / median ratio up to that much low). Only
  * decides whether the coin is read again over REST; the REST judgement with the unchanged rules decides the rest. */
 #volumeNearMiss(symbol,jd){
  const tol=this.cacheVolumeTolerance;
  if(!(tol>0)||!jd?.det||jd.det.ok||!Array.isArray(jd.closed)||!jd.closed.length||!(jd.det.reasons||[]).includes('NO_VOLUME_CLIMAX'))return false;
  try{
   const s=this.config.settings||{},k=Number(s.climaxVolume??SCALP_DEFAULTS.climaxVolume);if(!(k>0))return false;
   const relaxed={...s,climaxVolume:k*(1-tol)**2};
   let d=detectScalpReversal(jd.closed,{symbol,now:jd.t,interval:'5m',settings:relaxed});
   if(!d.ok&&this.config.zoneSignals&&(s.minMovePct??SCALP_TIMEFRAMES['5m'].minMovePct)>this.config.zoneMinMovePct)
    d=detectScalpReversal(jd.closed,{symbol,now:jd.t,interval:'5m',settings:{...relaxed,minMovePct:this.config.zoneMinMovePct}});
   return d.ok===true;
  }catch{return false}
 }
 /** 지연 계측 (user 2026-12-08, 측정만): the stage times of the candidate in hand (this.cur.latency; the 5m scan starts it,
  * here it is started for a trigger whose context has none: alerts, box retest, crime scan). Record only: never throws,
  * and nothing reads it back for a decision, a wait, an order or the scan order. */
 #trace(){
  try{
   const c=this.cur;if(!c||typeof c!=='object')return null;
   if(!c.latency||typeof c.latency!=='object')c.latency=scalpLatencyTrace({mode:this.execMode,trigger:c.trigger??null,path:null,barCloseAt:c.barAt,detectedAt:c.at});
   return c.latency;
  }catch{return null}
 }
 #stamp(trace,stage){try{if(trace&&typeof trace==='object')trace[stage]=this.now()}catch{}}
 /** The fill on the trace: orderDoneAt = the ledger openedAt, the execution mode, and the venue's own order update time when
  * the answer has one (venue clock; record only). */
 #stampFill(trace,p,fill){
  try{
   if(!trace||typeof trace!=='object')return;
   trace.orderDoneAt=p.openedAt;trace.executionMode=p.executionMode??null;
   const o=orderOf(fill),v=Number(o?.updateTime??o?.time);
   if(Number.isFinite(v)&&v>0&&Math.abs(v-p.openedAt)<86400000)trace.venueOrderUpdateAt=v;
  }catch{}
 }
 /** The read-ahead of one scan's 5m candles (candlePrefetch > 1; with a closed-candle cache only when candleReady tells what
  * it holds, and then only the coins it cannot serve): reads start in the scan's order, at most candlePrefetch at a time;
  * has(i): coin i was read ahead; take(i) gives its rows (or its read error). A rate limit (HTTP_429) or a scan that stopped
  * (entry revision, block) starts no further read. A read so early that the venue had not published the candle that just
  * closed is made once more here, as the scan does for a coin read in its turn. null: one by one, as before. */
 #candleReadAhead(order,st,bucket){
  const k=Math.max(1,Math.min(8,Math.round(Number(this.config.candlePrefetch)||1)));
  if(k<=1||this.closedCandles&&!this.candleReady||!Array.isArray(order)||order.length<2)return null;
  const held=u=>{if(!this.closedCandles||u.signalSymbol||u.venueOnly)return false;try{return Boolean(this.candleReady(u.symbol,'5m',60))}catch{return false}};
  const read=async u=>{
   const at=this.now(),rows=await this.candles(u.symbol,'5m',61);
   if(!(Number(this.config.scanDelayMs)<3000&&at-bucket*I5<3500)||!Array.isArray(rows))return rows;
   const t=this.now(),last=rows.findLast(r=>Number(r?.[6])<t);
   if(!last||Number(last[0])!==(bucket-2)*I5)return rows;
   const wait=Math.max(0,Math.min(1500,Number(this.config.earlyCloseRetryMs??400)));if(wait>0)await sleep(wait);
   st.earlyCloseRetries=(st.earlyCloseRetries||0)+1;
   try{return await this.candles(u.symbol,'5m',61)}catch(e){if(e?.code==='HTTP_429')throw e;return rows}
  };
  const reads=new Map(),started=new Set(),revision=this.entryRevision;let next=0,running=0,stopped=false;
  const launch=()=>{
   while(!stopped&&running<k&&next<order.length){
    if(revision!==this.entryRevision||this.#scanBlocked()){stopped=true;break}
    const i=next++,u=order[i];if(started.has(i)||held(u))continue;
    started.add(i);
    running++;
    const p=Promise.resolve().then(()=>read(u));st.aheadReads=(st.aheadReads||0)+1;
    p.catch(e=>{if(e?.code==='HTTP_429')stopped=true}).finally(()=>{running--;launch()});
    p.catch(()=>{});
    reads.set(i,p);
   }
  };
  st.prefetch=k;launch();
  return {has:i=>reads.has(i),stop:()=>{stopped=true},take:async i=>{
   const p=reads.get(i);reads.delete(i);
   // Not read ahead (the cache said it had this coin and then did not): read now, and the coins after it are looked at again.
   if(!p){started.add(i);next=i+1;launch()}
   if(!p)return this.#paced(()=>this.candles(order[i].symbol,'5m',61),st);
   // A read-ahead that hit BingX's shared-rate answer is read once more the paced way (the old retry), never skipped.
   try{return await p}catch(e){if(e?.code==='VENUE_ERROR_100410')return this.#paced(()=>this.candles(order[i].symbol,'5m',61),st);throw e}
  }};
 }
 /** A public read with adaptive rate-limit pacing: gentle base gap across large universes (>10 coins) so
  * 80-coin 5m scans avoid BingX 100410, plus two retries (1.5 s, 3.5 s) and escalating pacing if hit. */
 async #paced(read,st){
  if(st.rateLimited)await sleep(Math.min(800,300+st.rateLimited*150));
  else if(this.universe.length>10&&this.config.scanGapMs>0&&st.checked>0)await sleep(this.config.scanGapMs);
  try{return await read()}
  catch(e){for(const w of [1500,3500]){if(e?.code!=='VENUE_ERROR_100410')throw e;st.rateLimited=(st.rateLimited||0)+1;await sleep(w);try{return await read()}catch(next){e=next}}throw e}
 }
 /** The 4H / 1D zone book of a symbol (backtest.mjs zoneBook on BingX candles, ZONE_PROFILES counts), cached until the
  * next candle of that timeframe closes. null when the candles could not be read (not cached: read again next time). */
 async zoneBookOf(symbol,interval,tickSize,st={}){
  const key=symbol+'|'+interval,now=this.now(),hit=this.zoneCache.get(key);
  if(hit&&now<hit.nextCloseAt&&hit.tickSize===String(tickSize)){hit.usedAt=now;return hit.book}
  const cfg=ZONE_PROFILES[interval];let rows;
  try{rows=await this.#paced(()=>this.zoneCandles(symbol,interval,cfg.candles+2),st)}
  catch(e){if(e?.code==='HTTP_429'){this.cooldownUntil=this.now()+60000;st.error='HTTP_429'}st.zoneReadFailed=(st.zoneReadFailed||0)+1;return null}
  if(!Array.isArray(rows))return null;st.zoneReads=(st.zoneReads||0)+1;
  const at=this.now(),valid=rows.filter(r=>Array.isArray(r)&&Number.isFinite(Number(r[0]))&&Number.isFinite(Number(r[6]))).sort((a,b)=>Number(a[0])-Number(b[0]));
  // The candle still open closes next; with none open, the one after the last closed candle.
  const open=valid.find(r=>Number(r[6])>=at),nextCloseAt=open?Number(open[6])+1:valid.length?Number(valid.at(-1)[6])+1+cfg.intervalMs:at+cfg.intervalMs;
  const book=zoneBook(valid,{symbol,tickSize,interval});
  this.zoneCache.set(key,{book,rows:valid,nextCloseAt,tickSize:String(tickSize),usedAt:now});return book;
 }
 /** 매물대 반전 gate: the extreme in or within 0.3 % of a 4H / 1D zone from candles closed before the move window
  * (backtestScalp's zoneTag). Missing candles are never a touch: ZONE_DATA_UNAVAILABLE. */
 async #zoneCheck(u,det,st){
  const skip=(reason,detail)=>{this.#skip(u.symbol,reason,detail);return {ok:false,entered:false,reason}};
  // The cheap checks of #consider first (same checks, same order, same results): no zone read for a candidate the
  // 4H trend, the position cap, a held coin or another strategy would stop anyway (review L3).
  const pre=await this.#precheck(u,det);if(pre)return {ok:false,...pre};
  const c=(await this.contracts(u.symbol).catch(()=>null))?.get?.(u.symbol);if(!c?.tradable||!pos(Number(c.tickSize)))return skip('CONTRACT_UNAVAILABLE');
  for(const [k,v] of this.zoneCache)if(this.now()-v.usedAt>6*3600000)this.zoneCache.delete(k);
  // HTTP 429 on the 4H read: no 1D read, the scan stops (st.error, as a 5m read; review L2).
  const b4=await this.zoneBookOf(u.symbol,'4h',c.tickSize,st);if(st.error==='HTTP_429')return skip('HTTP_429');
  const b1=await this.zoneBookOf(u.symbol,'1d',c.tickSize,st);if(st.error==='HTTP_429')return skip('HTTP_429');
  // A kill switch, disarm or cooldown that came during the reads stops here (review L2).
  {const why=this.#scanBlocked();if(why)return skip(why)}
  // As the backtest: `now` = the signal candle's close + 1 s (det.barAt is its close time + 1 ms).
  const touches=zoneTouches({zones4h:b4||(()=>null),zones1d:b1||(()=>null),det,now:det.barAt-1+1000,moveSpanMs:zoneSpanMs(this.config.settings,'5m'),touchPct:this.config.zoneTouchPct});
  const zone=zoneRecord(touches);if(this.cur)this.cur.zone=zone;
  if(zone.atZone){st.zoneAtZone=(st.zoneAtZone||0)+1;return {ok:true}}
  // No touch on what could be read; a profile missing on either timeframe = not checked, never 'no zone'.
  if(!touches['4h']||!touches['1d'])return skip('ZONE_DATA_UNAVAILABLE',[!touches['4h']?'4H':null,!touches['1d']?'1D':null].filter(Boolean).join('·'));
  return skip('ZONE_NOT_TOUCHED',zone.distPct!=null?`${Number(zone.distPct).toFixed(2)}%`:null);
 }
 async #trend(symbol){
  const b=Math.floor(this.now()/LENS_HIGHER_INTERVAL_MS),hit=this.trendCache.get(symbol);
  if(hit?.b===b&&hit.trend!==null)return hit.trend;
  let trend=null,higher=null;
  try{
   const rows=await this.trendCandles(symbol);
   trend=fourHourTrend(rows,this.now());
   if(this.config.wyckoffRecord&&this.signalsFile)higher=aiLensHigherTimeframe(closedScalpBars(rows,b*LENS_HIGHER_INTERVAL_MS,LENS_HIGHER_INTERVAL_MS));
  }catch{}
  if(trend!==null||higher)this.trendCache.set(symbol,{b,trend,higher});
  return trend;
 }
 /** Fail-closed book/spread guard for position-increasing orders (new entries & ladder adds; never stops/closes).
  * Retries once on failure or invalid bid/ask; blocks LIVE if bookOf itself is missing. */
 async #checkSpread(symbol,venueSymbol,{preBook=null,hasPreBook=false}={}){
  const maxSpread=Number(this.config.maxSpreadPct)||0;
  if(!(maxSpread>0))return {ok:true};
  if(typeof this.bookOf!=='function'){
   return this.execMode==='LIVE'?{ok:false,reason:'BOOK_UNAVAILABLE',detail:'호가 조회기 미연결'}:{ok:true};
  }
  const read=()=>withTimeout(Promise.resolve().then(()=>this.bookOf(symbol,venueSymbol)),2500).catch(()=>null);
  let book=hasPreBook?preBook:await read(),spPct=spreadFromBook(book);
  if(spPct===null){book=await read();spPct=spreadFromBook(book)}
  if(spPct===null)return {ok:false,reason:'BOOK_UNAVAILABLE',detail:'유효 호가 미확인'};
  if(spPct>maxSpread)return {ok:false,reason:'SPREAD_TOO_WIDE',detail:`${spPct.toFixed(2)}% > ${maxSpread}%`};
  // The mid of the book just checked: the entry price when the price read timed out (2026-12-22 PRICE_UNAVAILABLE).
  return {ok:true,spPct,mid:(Number(book.bid)+Number(book.ask))/2};
 }
 /** Loss to the stops of the open positions (0 once a stop sits at breakeven or better). */
 #openRisk(){return this.store.open.reduce((t,p)=>{
  if(isLadder(p))return t+ladderHeldRisk(p);
  const d=dirOf(p.direction),e=pos(p.avg||p.entry),st=pos(p.stop),q=pos(p.size||p.qty),pending=p.scaleIn?.state==='PENDING'?(p.scaleIn.reservedRiskUSD||0):0;
  if(!e||!st||!q)return t+pending;
  if(posNoStop(p,this.config))return t+this.#repeatRisk(p,e,p.mark)*q+pending;
  const unit=p.scaleIn||fixedExit(p)?riskAtStop(p.direction,e,st,p.takerRate):Math.max(0,d*(e-st));
  if(p.scaleIn&&p.status==='SUBMITTING')return t+Math.max(unit*q,p.riskUSD)+pending;
  return t+unit*q+pending;
 },0)}
 #usedMargin(){return this.store.open.reduce((t,p)=>isLadder(p)?t+ladderHeldMargin(p):t+(p.size||p.qty||0)*(p.avg||p.entry||0)/(p.leverage||1)
  +(p.scaleIn?.state==='PENDING'?(p.scaleIn.reservedMarginUSD||0):0),0)}
 async #funds({requireAvailable=false}={}){
  const b=await this.balance().catch(()=>null),eq=pos(b?.equity);
  if(this.config.venue==='GATEIO'&&[b?.equity,b?.available].some(v=>
   !['number','string'].includes(typeof v)||String(v).trim()===''||num(v)===null)){
   this.#gateReadFailed('balance');return null;
  }
  if(!eq)return null;
  const raw=b.available,available=num(raw);
  if(requireAvailable&&(!['number','string'].includes(typeof raw)||String(raw).trim()===''||available===null))return null;
  const useAvail=this.config.capitalBasis==='AVAILABLE';
  const availClamped=available!==null?Math.max(0,available):null;
  if(useAvail&&!(availClamped>0))return null;
  const baseEq=useAvail?availClamped:eq;
  const cap=this.config.balanceCapUSD>0?this.config.balanceCapUSD:Infinity,equity=Math.min(baseEq,cap),used=Math.max(0,eq-(available??eq));
  const scaledAvail=useAvail?Math.min(availClamped,equity):(cap<Infinity&&eq>cap&&available!==null?equity*(available/eq):Math.min(available??equity,equity-used));
  this.funds={equity,available:Math.max(0,scaledAvail),accountEquity:eq,accountAvailable:availClamped,capitalBasis:useAvail?'AVAILABLE':'EQUITY',at:this.now()};
  // The day's highest account equity (KST): the real-account day stop is measured against it, so money moved out of the
  // futures account (Gate.io 2026-12-12: read $0 after a transfer, a $41 loss then stopped the day) never trips the stop.
  const day=kstDay(this.now());
  if(Number.isFinite(eq)&&eq>0){
   if(!(this.store.dayEquity?.day===day))this.store.dayEquity={day,max:eq};
   else if(eq>(Number(this.store.dayEquity.max)||0))this.store.dayEquity.max=eq;
  }
  return this.funds;
 }
 /** Real-account free-margin buffer guard: ensures live scalp never starves copy/manual trading margin. */
 #accountMarginLow(funds){
  const minPct=Number(this.config.minFreeAccountMarginPct)||0;
  if(!(minPct>0)||!funds)return null;
  const accEq=pos(funds.accountEquity),accAv=funds.accountAvailable;
  if(!(accEq>0)||accAv==null||!Number.isFinite(accAv))return null;
  const freePct=accAv/accEq*100;
  return freePct<minPct?`여유 마진 ${freePct.toFixed(1)}% < ${minPct}%`:null;
 }
 /** ATR(1H) % of a symbol from the scan's 1H candles (40), kept on the candidate so the ladder plan reuses it; null on failure. */
 async #atr1h(symbol){
  if(this.cur?.symbol===symbol&&this.cur.atr1hRead)return this.cur.atr1h??null;
  const rows=await withTimeout(Promise.resolve().then(()=>this.candles(symbol,'1h',40)),3000);
  const a=atrPct(rows,{now:this.now()});
  if(this.cur?.symbol===symbol&&Number.isFinite(a)){this.cur.atr1hRead=true;this.cur.atr1h=a}
  return a;
 }
 /** Outer timeout (default 5 s via SCALP_WHALE_ZONE_TIMEOUT_MS) and inner paging deadline (3.5 s at default) so
  * WhaleTradeStore stops starting new pages cleanly before the outer timeout discards already-fetched pages. */
 #whaleZoneTimeouts(){
  const outerMs=Math.max(1000,Number(this.config.whaleZoneTimeoutMs)||5000);
  const deadlineMs=Math.max(500,Math.min(outerMs-500,Math.round(outerMs*0.7)));
  return {outerMs,deadlineMs};
 }
 /** 고래 매물대 of a candidate (whale_zones.mjs, user 2026-11-25 09:51): whale (purple + brown) buy / sell zones by price over
  * the last whaleZoneHours, scored at the plan's entry price. The old window rule (move start .. now, at most 30 min) is
  * computed from the same read and kept under `window` for comparison only (never scored).
  * Never throws and never waits more than whaleZoneTimeoutMs (default 5 s; inner paging deadline 3.5 s). */
 async #whaleZoneFor(u,det,entry){
  const end=this.now(),lookbackMs=whaleZoneLookbackMs(this.config.whaleZoneHours);
  let snap,atr;
  if(this.config.whaleZoneNonBlocking===true){
   let peeked=null;
   try{peeked=typeof this.whaleZonePeek==='function'?this.whaleZonePeek(u.symbol,{lookbackMs,endMs:end}):null}catch{}
   snap=peeked&&typeof peeked==='object'?peeked:{ok:false,error:'non_blocking_fast'};
   atr=await this.#atr1h(u.symbol).catch(()=>null);
  }else{
   const {outerMs,deadlineMs}=this.#whaleZoneTimeouts();
   const read=Promise.resolve().then(()=>this.whaleZones(u.symbol,{lookbackMs,endMs:end,direction:det.direction,scale:this.config.whaleCvdScale??'auto',maxPages:this.config.whaleZoneMaxPages??WHALE_ZONE_DEFAULTS.maxPages,deadlineMs}))
    .catch(e=>({ok:false,error:String(e?.code||e?.message||e).slice(0,80)}));
   [snap,atr]=await Promise.all([withTimeout(read,outerMs,{ok:false,error:`timeout ${outerMs/1000}s`}),this.#atr1h(u.symbol).catch(()=>null)]);
  }
  const zr=buildWhaleZones(snap,{price:entry,atrPct:atr});
  const ev=evaluateWhaleZoneBonus(snap,zr,{direction:det.direction,entry,atrPct:atr,bonus:this.config.whaleCvdBonus??WHALE_ZONE_DEFAULTS.bonus});
  // Comparison only: the PR #316 window rule on the same trades (review M3: it includes the spike itself).
  const origin=Number(det.evidence?.originAt),wStart=Math.max(end-WHALE_ZONE_DEFAULTS.windowMaxMs,origin>0&&origin<end?origin:end-WHALE_ZONE_DEFAULTS.windowMaxMs);
  const wSnap=whaleWindowSnapshot(snap,{startMs:wStart,endMs:end}),wEv=evaluateWhaleCvdBonus(wSnap,det.direction,{bonus:this.config.whaleCvdBonus??WHALE_CVD_DEFAULTS.bonus,minSharePct:this.config.whaleCvdMinSharePct??WHALE_CVD_DEFAULTS.minSharePct});
  const w=whaleCvdRecord(wSnap,wEv);
  const window={bonus:w.bonus,code:w.code,scored:false,whaleCvdUSD:w.whaleCvdUSD??null,thresholdUSD:w.thresholdUSD??null,sharePct:w.sharePct??null,startMs:wSnap.startMs??wStart,endMs:end,minutes:wSnap.windowMin??null,coveragePct:wSnap.coveragePct??null};
  const rec=whaleZoneRecord(snap,zr,{...ev,direction:det.direction},{window});
  this.whaleZoneLast={at:end,symbol:u.symbol,direction:det.direction,code:rec.code,bonus:rec.bonus,coveragePct:rec.coveragePct??null,purpleMinUSD:rec.thresholds?.purpleMinUSD??null,
   floorUSD:rec.floorUSD??null,binPct:rec.binPct??null,binSource:rec.binSource??null,nearPct:rec.nearPct??null,nearSource:rec.nearSource??null,scaleSource:rec.thresholds?.source??null,atrPct:Number.isFinite(atr)?+atr.toFixed(4):null};
  return rec;
 }
 async #btcTrend4h(symbol){
  if(symbol==='BTCUSDT')return this.cur?.trend4h??await this.#trend('BTCUSDT');
  if(!this.universe.some(x=>x.symbol==='BTCUSDT'))return null;
  return await this.#trend('BTCUSDT');
 }
 // Copy scalar values at decision time. Logging is isolated from order handling and never awaited.
 #observeFlow(symbol,signal,step,snap,extra={}){
  if(!this.onFlowObservation||this.config.venue!=='GATEIO'||this.execMode!=='LIVE')return;
  const event={symbol,direction:signal.direction,barAt:signal.barAt,at:this.now(),step,
   oi:snap?.ok?snap.oi?.change30mPct:null,cvd:snap?.ok?snap.cvd?.lastDeltaNorm:null,
   funding:snap?.ok?snap.funding?.ratePct:null,source:snap?.ok?snap.source:null,
   oiLimit:this.config.squeezeOiChange30mPct,fundingLimit:this.config.squeezeFundingPct,...extra};
  setImmediate(async()=>{try{await this.onFlowObservation(event)}catch{}});
 }
 async #consider(u,det,revision){
  const key=scalpClientId(det.boxRetest?BOX_RETEST+'|'+u.symbol:u.symbol,det.barAt,det.direction),skip=(reason,detail)=>{this.#skip(u.symbol,reason,detail);return {entered:false,reason}};
  const tr=this.#trace(); // 지연 계측: record only
  if(this.store.sent.includes(key))return {entered:false,reason:'ALREADY_SENT'};
  // Blocked since the scan loop looked (kill switch, disarm, cooldown during the candle / zone reads): no order (review L2).
  {const why=this.#scanBlocked()||(revision!==this.entryRevision?'NOT_ARMED':null);if(why)return skip(why)}
  const pre=await this.#precheck(u,det);this.#stamp(tr,'precheckDoneAt');if(pre)return pre;
  // Reserved right after the check, before any await: the signal strategy sees it through heldSymbols and
  // cannot enter the same coin in between (review 2026-11-16).
  this.reserved.add(u.symbol);this.reservedDirections.set(u.symbol,det.direction);
  try{
   const maxSpread=Number(this.config.maxSpreadPct)||0;
   // Overlap the existing Gate news lookup with the market reads. Keep its decision gate below.
   const catalystOn=this.config.catalystGuard!==false&&typeof this.checkCatalyst==='function';
   const gateNews=this.config.venue==='GATEIO'&&catalystOn&&this.config.catalystEarly===true?this.#catalystCheck(u.symbol):null;
   const [contractsMap,rawPrice,funds,bk,levInfo,btcTrend4h]=await Promise.all([
    this.contracts(u.symbol).catch(()=>null),
    withTimeout(Promise.resolve().then(()=>this.priceOf(u.symbol,u.venueSymbol)),3000),
    this.#funds(),
    maxSpread>0&&typeof this.bookOf==='function'
     ?withTimeout(Promise.resolve().then(()=>this.bookOf(u.symbol,u.venueSymbol)),2500).catch(()=>null):null,
    typeof this.client?.leverage==='function'
     ?Promise.resolve().then(()=>this.client.leverage(u.venueSymbol)).catch(()=>null):null,
    this.config.trendMode==='off'?null:this.#btcTrend4h(u.symbol).catch(()=>null),
   ]);
   this.#stamp(tr,'marketDoneAt');
   const c=contractsMap?.get?.(u.symbol);if(!c?.tradable)return skip('CONTRACT_UNAVAILABLE');
   let price=pos(rawPrice),priceSource=price?null:'BOOK_MID';
   if(det.boxRetest&&(!levInfo||typeof levInfo!=='object'||!Object.keys(levInfo).length))return skip('CONTRACT_UNAVAILABLE');
   if(!funds)return skip('NO_BALANCE');
   // Real account: the realized day stop on the equity just read, before any venue call of a new entry.
   if(this.config.pilot){const reason=this.#pilotCheck();if(reason)return skip(reason)}
   if(this.execMode==='LIVE'&&this.#liveDayStop(funds))return skip('DAILY_LOSS_LIMIT');
   const lowMargin=this.#accountMarginLow(funds);
   if(lowMargin)return skip('ACCOUNT_MARGIN_RESERVE',lowMargin);
   const sp=await this.#checkSpread(u.symbol,u.venueSymbol,{preBook:bk,hasPreBook:true});
   if(!sp.ok)return skip(sp.reason,sp.detail);
   // Price read past its 3 s wait (user 2026-12-22 "수정 만들기"): the fresh book mid the spread check just read
   // stands in; with no fresh book (spread check off) the signal is still skipped as PRICE_UNAVAILABLE.
   if(!price){price=pos(sp.mid);if(!price)priceSource=null}
   let maxVenueLev=null;
   {const max=Number((det.direction==='SHORT'?levInfo?.maxShortLeverage:levInfo?.maxLongLeverage)??levInfo?.maxLeverage);if(max>0)maxVenueLev=Math.floor(max)}
   if(det.immediatePump&&price>0){
    const d=dirOf(det.direction),a=pos(det.atr)??price*0.015;
    const span=Math.max(pos(det.immediateSpan)??0,price*Math.max(0.02,(Number(det.evidence?.movePct)||10)/100),a*2);
    det={...det,entry:price,atr:a,
     stop:d>0?Math.max(price*0.5,price-Math.max(a*1.5,price*0.02)):price+Math.max(a*1.5,price*0.02),
     targets:[price+d*span*0.382,price+d*span*0.618,price+d*span*0.786]};
    if(this.cur){this.cur.atr=a;this.cur.lensEntry=price}
   }
   const fixedStrat=det.twoPct===true||det.sweepDiv===true||det.boxRetest===true;
   const lev=det.boxRetest?Math.min(maxVenueLev??BOX_LEVERAGE,BOX_LEVERAGE):det.sweepDiv
    ?Math.max(1,Math.floor(maxVenueLev>0?Math.min(Number(det.leverage)||Number(this.config.sweepDivLeverage)||5,maxVenueLev):(Number(det.leverage)||Number(this.config.sweepDivLeverage)||5)))
    :det.twoPct
     ?Math.max(1,Math.floor(maxVenueLev>0?Math.min(Number(det.leverage)||Number(this.config.twoPctLeverage)||TWO_PCT_DEFAULTS.leverage,maxVenueLev):(Number(det.leverage)||Number(this.config.twoPctLeverage)||TWO_PCT_DEFAULTS.leverage)))
     :scalpAdaptiveLeverage({atr:det.atr,price:price??det.entry,baseLeverage:this.config.leverage,maxLeverage:maxVenueLev,config:this.config});
   const shared=this.budget?.snapshot(funds.equity,{who:'scalp'});
   if(shared&&!shared.ok)return skip('TESTNET_BUDGET_UNAVAILABLE');
   // Legacy 4H against-trend 50% reduction applies only when 100-point scoring is disabled (scoring already weights 4H trend 0/20).
   const againstTrend=!fixedStrat&&!(Number(this.config.minScore)>0)&&this.config.trendMode==='record'&&this.cur?.withTrend===false;
   const rawSess=scalpSessionMultiplier(this.now(),this.config);
   const euMult=rawSess.session==='EUROPE'?rawSess.mult:1;
   const basePlanConfig=det.boxRetest
    ?{...this.config,riskPct:BOX_RISK_PCT,stopLossEnabled:true,scaleIn:false,minNetRR:BOX_MIN_NET_RR,maxDriftPct:.35,maxDriftAtr:1,driftMovePct:0,stopKeepPct:65}
    :det.sweepDiv
    ?{...this.config,riskPct:Number(this.config.sweepDivRiskPct)||1.0,stopLossEnabled:true,scaleIn:false,minNetRR:1.5,maxDriftPct:1.2,driftMovePct:10,stopKeepPct:50}
    :det.twoPct
     ?{...this.config,riskPct:this.config.riskPct*euMult,stopLossEnabled:true,scaleIn:false,minNetRR:Number(this.config.twoPctMinNetRR??TWO_PCT_DEFAULTS.minNetRR),maxDriftPct:Math.max(Number(this.config.maxDriftPct)||0.4,0.8),driftMovePct:10,stopKeepPct:50}
     :(againstTrend?{...this.config,riskPct:this.config.riskPct*SCALP_AGAINST_TREND_RISK_SCALE}:this.config);
   let plan=planScalpOrder({det,price,contract:c,equity:funds.equity,available:funds.available,
    usedMargin:shared?.marginUSD??this.#usedMargin(),totalMarginCapUSD:shared?.marginCapUSD,leverage:lev,config:basePlanConfig});
   if(!plan.ok&&!fixedStrat&&this.#management()===SCALP_MANAGEMENTS.LADDER&&price>0&&Array.isArray(plan.reasons)&&plan.reasons.length
    &&plan.reasons.every(r=>r==='TARGETS_NOT_BEYOND_EXECUTABLE_ENTRY'||r==='TP1_NET_RR_BELOW_MINIMUM')){
    const takerRate=Math.max(Number(c?.takerFeeRate)||0,SCALP_EXEC_COSTS.takerRate);
    plan={ok:true,entry:price,stop:det.stop,targets:det.targets||[],parts:[1,0,0],takerRate,netRR:plan.netRR??0,driftPct:plan.driftPct??0,qty:0,riskUSD:0,marginUSD:0,ladderBypassedFib:true};
   }
   if(this.cur)this.cur.plan={price,...(priceSource?{priceSource}:{}),ok:plan.ok,entry:plan.entry??null,stop:plan.stop??null,targets:plan.targets??null,netRR:plan.netRR??null,driftPct:plan.driftPct??null,qty:plan.qty??null,riskUSD:plan.riskUSD??null,leverage:lev};
   if(!plan.ok)return skip(plan.reasons[0],plan.driftPct!=null?`${plan.driftPct}%${plan.allowedPct!=null?` > ${plan.allowedPct}%`:''}`:plan.netRR!=null?`RR ${Number(plan.netRR).toFixed(2)}`:null);
   const skipScore=det.immediatePump===true||fixedStrat;
   // Data-calibrated 100-point setup score (40-coin BingX 5m Train/OOS): filter negative-EV (<minScore) & scale up A/S setups.
   let scalpScore=scoreScalpSetup({direction:det.direction,evidence:det.evidence,trend4h:this.cur?.trend4h??null,btcTrend4h,netRR:plan.netRR,config:this.config});
   const rawScore=scalpScore.score;
   // Backtest-validated confirmed-bounce sizing (C7, 40 coins Train/OOS): >=20% bounce (PF 3.55) -> 1.35x, <20% (PF 1.64) -> 0.8x.
   const minSc=Number(this.config.minScore)||0,oiBonusCfg=Number(this.config.orderflowOiBonus??5),cvdBonusCfg=Number(this.config.orderflowCvdBonus??5);
   // 고래 매물대 ±whaleBonusCfg (user 2026-11-25 "(나) 진행", 09:51 매물대): only with the score gate on (skipped on immediate/twoPct pump entry).
   const whaleOn=!skipScore&&minSc>0&&this.config.whaleCvd!==false&&typeof this.whaleZones==='function',whaleBonusCfg=whaleOn?Math.max(0,Math.min(5,Number(this.config.whaleCvdBonus??WHALE_CVD_DEFAULTS.bonus))):0;
   // Every candidate a bonus could lift to the gate (OI + CVD + whale) has its orderflow read; at or above the gate too, so a −whale can drop it.
   const maxOfBonus=Math.max(0,oiBonusCfg)+Math.max(0,cvdBonusCfg)+whaleBonusCfg;
   const bounce=minSc>0?scalpBounceMultiplier(det.evidence?.retracedPct,this.config):{active:false,confirmed:false,mult:1,retracedPct:null};
   const tierEnabled=minSc>0&&this.config.scoreTierSizing!==false;
   if(bounce.active&&scalpScore.pass)scalpScore={...scalpScore,sizeMult:bounce.mult,bounce};
   else if(tierEnabled&&scalpScore.pass)scalpScore={...scalpScore,sizeMult:1};
   // Backtest-validated orderflow boost (FJ + A-3): +5pt on 30m OI flush <=-1%, +5pt & 1.5x sizing on strong CVD reversal flip (>15%).
   const wantOrderflowBoost=!skipScore&&this.config.orderflowBoost!==false&&scalpScore.score>=Math.max(0,minSc-maxOfBonus);
   const wantSqueezeGuard=this.config.squeezeGuard!==false&&(skipScore||minSc<=0||scalpScore.score>=Math.max(0,minSc-maxOfBonus));
   const wantPreFunding=Number(this.config.preFundingWindowMin)>0&&Number(this.config.preFundingExtremePct)>0&&(skipScore||minSc<=0||scalpScore.score>=Math.max(0,minSc-maxOfBonus));
   const wantWhale=whaleOn&&scalpScore.score>=Math.max(0,minSc-maxOfBonus);
   const catalystEarly=catalystOn&&this.config.catalystEarly===true?(gateNews??this.#catalystCheck(u.symbol)):null;
   // The orderflow and the whale trades are read side by side; a failure or a timeout of either never blocks (0 points).
   const [ofSnap,whale]=await Promise.all([
    (wantOrderflowBoost||wantSqueezeGuard||wantPreFunding)&&typeof this.orderflow==='function'
     ?withTimeout(Promise.resolve().then(()=>this.orderflow(u.symbol)),3500).catch(()=>null):null,
    wantWhale?this.#whaleZoneFor(u,det,plan.entry??price??det.entry):null]);
   this.#stamp(tr,'enrichDoneAt');
   let ofBoost=null;
   if(wantOrderflowBoost&&ofSnap){
    const boost=evaluateScalpOrderflowBoost(ofSnap,det.direction,{oiBonus:oiBonusCfg,cvdBonus:cvdBonusCfg,cvdSizeMult:Number(this.config.orderflowCvdSizeMult??1.5)});
    if(boost.available)ofBoost=boost;
   }
   const whaleBonus=whale?.bonus||0;
   if(ofBoost||whaleBonus!==0){
    // OI / CVD (+) and the whale (±) go on the total before the gate and the tier, clamped 0..100.
    const nextScore=Math.max(0,Math.min(100,scalpScore.score+(ofBoost?.oiBonus||0)+(ofBoost?.cvdBonus||0)+whaleBonus));
    const nextGrade=scalpScoreGrade(nextScore,scalpScore); // the gate / A / S edges scoreScalpSetup used
    const nextPass=minSc>0?nextScore>=minSc:true;
    const highScore=Number(this.config.highScore??SCALP_SCORE_DEFAULTS.highScore);
    const baseMult=bounce.active?bounce.mult:(tierEnabled?1:(nextScore>=highScore?Number(this.config.highScoreSizeMult??SCALP_SCORE_DEFAULTS.highSizeMult):1));
    const nextMult=ofBoost?.cvdBoost?Math.max(baseMult,ofBoost.sizeMult):baseMult;
    scalpScore={...scalpScore,score:nextScore,grade:nextGrade,pass:nextPass,sizeMult:nextMult,
     ...(ofBoost?{oiBonus:ofBoost.oiBonus,cvdBonus:ofBoost.cvdBonus||0,orderflow:ofBoost}:{}),...(bounce.active?{bounce}:{})};
   }
   if(whale)scalpScore={...scalpScore,whaleBonus,whaleCvd:whale};
   // Score-tier sizing by grade (user 2026-11-25 08:28): B 70~74 0.75x, B+ 75~79 0.9x, A 80~84 1.0x, A+ 85~89 1.2x, S 90+ 1.4x (initial margin cap fixed).
   const scoreTier=minSc>0?scalpScoreTierMultiplier(scalpScore.score,this.config):{active:false,tier:null,mult:1};
   // Backtest-validated session asymmetry (EU 08-14 UTC -> 0.5x, US/Late 14-24 UTC -> 1.15x; only active when scoring is enabled).
   const sess=minSc>0?rawSess:{session:'OFF',labelKo:'',mult:1};
   const effectiveMult=+(Math.max(0.1,Math.min(3,(scalpScore.sizeMult||1)*scoreTier.mult*sess.mult))).toFixed(4);
   if(scoreTier.active||sess.session!=='OFF')scalpScore={...scalpScore,...(scoreTier.active?{scoreTier}:{}),...(sess.session!=='OFF'?{session:sess}:{}),effectiveMult};
   if(this.cur){this.cur.btcTrend4h=btcTrend4h;this.cur.score=skipScore?null:scalpScore}
   if(this.onFlowObservation&&!skipScore&&minSc>0&&!fixedExit(det)){
    const threshold=det.direction==='SHORT'?Math.max(minSc,this.config.blockBShort!==false?(scalpScore.scoreTiers?.['B+']??75):0,
     rawSess.session==='EUROPE'?Number(this.config.euShortMinScore)||0:0):minSc;
    this.#observeFlow(u.symbol,det,1,ofSnap,{entry:plan.entry,atr:this.cur?.atr1h,threshold,rawScore,score:scalpScore.score,
     oiBonus:ofBoost?.oiBonus??0,cvdBonus:ofBoost?.cvdBonus??0,liveWhaleBonus:whale?whaleBonus:null,whalePoints:this.config.whaleCvdBonus,
     movePoints:scalpScore.breakdown?.movePct,volumePoints:scalpScore.breakdown?.climaxVolume,
     movePct:det.evidence?.movePct,moveAtr:det.evidence?.moveAtr,volume:det.evidence?.climaxVolumeRatio});
   }
   if(!skipScore&&minSc>0&&!scalpScore.pass){
    return skip('SCORE_BELOW_MINIMUM',`${scalpScore.score}점/${this.config.minScore}점 (${scalpScore.grade}급 · ${scalpScore.shortBreakdown}${whaleBonus?` · 고래매물대${whaleBonus>0?'+':''}${whaleBonus}`:''})`);
   }
   const euShortMin=Number(this.config.euShortMinScore)||0;
   if(!skipScore&&!fixedExit(det)&&minSc>0&&det.direction==='SHORT'&&rawSess.session==='EUROPE'&&euShortMin>minSc&&scalpScore.score<euShortMin){
    return skip('EU_SESSION_SHORT_MIN_SCORE',`유럽장 숏 ${scalpScore.score}점/${euShortMin}점 미만 (${scalpScore.grade}급)`);
   }
   if(!skipScore&&!fixedExit(det)&&minSc>0&&this.config.blockBShort!==false&&det.direction==='SHORT'&&scalpScore.grade==='B'){
    return skip('B_GRADE_SHORT_BLOCKED',`B급 숏 차단 (${scalpScore.score}점 B급 · B급 롱만 허용)`);
   }
   const shortMinMove=Number(this.config.shortMinMovePct)||0;
   if(!skipScore&&!fixedExit(det)&&shortMinMove>0&&det.direction==='SHORT'){
    const rawMove=det.evidence?.movePct;
    const mv=rawMove!==null&&rawMove!==undefined&&!(typeof rawMove==='string'&&rawMove.trim()==='')?num(rawMove):null;
    if(mv!==null&&mv<shortMinMove){
     return skip('SHORT_MOVE_TOO_SMALL',`숏 급등 ${mv.toFixed(2)}% < ${shortMinMove}%`);
    }
   }
   if(wantSqueezeGuard&&ofSnap){
    const sq=evaluateScalpSqueezeGuard(ofSnap,det.direction,{fundingPct:this.config.squeezeFundingPct,oiChange30mPct:this.config.squeezeOiChange30mPct});
    if(sq.blocked)return skip(sq.reason,sq.detail);
   }
   if(wantPreFunding&&ofSnap?.funding){
    const ratePct=num(ofSnap.funding.ratePct),nextAt=num(ofSnap.funding.nextFundingTime);
    const leftMs=nextAt!=null?nextAt-this.now():null;
    const winMs=Number(this.config.preFundingWindowMin)*60000,lim=Number(this.config.preFundingExtremePct);
    const adverse=ratePct!==null&&(det.direction==='LONG'?ratePct>=lim:ratePct<=-lim);
    if(adverse&&leftMs!==null&&leftMs>=0&&leftMs<=winMs){
     const leftMin=Math.max(0,Math.ceil(leftMs/60000));
     return skip('PRE_FUNDING_EXTREME',`펀딩 ${ratePct>=0?'+':''}${ratePct.toFixed(3)}% · 정산 ${leftMin}분 전`);
    }
   }
   if(catalystOn){
    const cat=await (catalystEarly??this.#catalystCheck(u.symbol));this.#stamp(tr,'catalystDoneAt');
    if(cat&&this.cur)this.cur.catalyst={kind:cat.kind,labelKo:cat.labelKo??null,headline:cat.headlines?.[0]?.title??null};
    const head=cat?.headlines?.[0]?.title?` — ${String(cat.headlines[0].title).slice(0,90)}`:'';
    if(det.direction==='SHORT'&&(cat?.kind==='BULLISH'||cat?.kind==='LISTING')){
     return skip('CATALYST_BULLISH_NO_SHORT',`${cat.labelKo||'호재/상장'}${head}`);
    }
    if(det.direction==='LONG'&&cat?.kind==='BEARISH'){
     return skip('CATALYST_BEARISH',`${cat.labelKo||'악재'}${head}`);
    }
   }
   const cgMode=this.config.crimeGuardMode??'off';
   if(!fixedExit(det)&&cgMode!=='off'&&typeof this.crimeRadarOf==='function'){
    const cg=await this.#crimeGuardCheck(u.symbol,det.direction);
    if(cg?.hit){
     if(this.cur)this.cur.crimeGuard={mode:cgMode,reason:cg.reason,score:cg.score??null,topWarning:cg.topWarning===true};
     if(cgMode==='block')return skip(cg.reason,cg.detail);
     this.#event('CRIME_GUARD_OBSERVE',{symbol:u.symbol,direction:det.direction,reason:cg.reason,detail:cg.detail,score:cg.score??null,topWarning:cg.topWarning===true,stage:'entry'});
    }
   }
   if(!skipScore&&!againstTrend&&Math.abs(effectiveMult-1)>1e-6){
    const scaled=planScalpOrder({det,price,contract:c,equity:funds.equity,available:funds.available,
     usedMargin:shared?.marginUSD??this.#usedMargin(),totalMarginCapUSD:shared?.marginCapUSD,leverage:lev,
     config:{...basePlanConfig,riskPct:basePlanConfig.riskPct*effectiveMult}});
    if(scaled.ok){
     plan=scaled;
     if(this.cur?.plan)Object.assign(this.cur.plan,{qty:plan.qty??null,riskUSD:plan.riskUSD??null,sizeMult:effectiveMult});
    }
   }
   // TRADER_LADDER (tuned 2026-11-27, grade-tier wired 2026-11-29): 4-step 2·2·4·8 ladder (base 50% capShare = A 1.0x),
   // scaled by grade tier (B 0.75x, B+ 0.9x, A 1.0x, A+ 1.2x, S 1.4x) x EU session 0.5x, capped under per-symbol maxMarginPct.
   // TWO_PCT and SWEEP_DIV use fixed SL + TP (never TRADER_LADDER).
   if(!fixedStrat&&this.#management()===SCALP_MANAGEMENTS.LADDER){
    const tierMult=!skipScore&&scoreTier.active?scoreTier.mult:1;
    // Real-account SHORT x SCALP_LIVE_SHORT_SIZE_MULT (default 0.5, user 2026-12-08 23:45 "1번(실계좌만 숏 0.5배)으로 진행"):
    // scalpLadderSizeMult. A new entry only: an open ladder keeps the unit it was planned with (p.ladder.unitMarginUSD).
    const {sideMult,tailMult=1,sizeMult:ladderSizeMult}=scalpLadderSizeMult({euMult,tierMult,direction:det.direction,config:this.config,live:this.execMode==='LIVE',tail:u.tail===true});
    const lad=await this.#ladderPlan({u,c,plan,funds,shared,lev,sizeMult:ladderSizeMult,sideMult,tailMult,trigger:this.cur?.trigger??null});
    if(!lad.ok)return skip(lad.reason,lad.detail);
    plan=lad.plan;
    if(this.cur?.plan)Object.assign(this.cur.plan,{qty:plan.qty,riskUSD:plan.riskUSD,management:SCALP_MANAGEMENTS.LADDER,ladderUnits:plan.ladder.units,unitMarginUSD:plan.ladder.unitMarginUSD,reserveMarginUSD:plan.ladder.reserveMarginUSD,spacingPct:plan.ladder.spacingPct});
   }
   // Reserve a plan that fits the shared budget while the venue setup runs. A larger plan may still fit after the cap.
   if(this.#paperOnly){
    if(this.#scanBlocked())return skip('PAPER_INTERRUPTED');
    if(this.onEntryObservation&&plan.ladder){
     const event={symbol:u.symbol,direction:det.direction,barAt:Number(det.barAt),at:this.now(),checked:Number(plan.entry),
      qty:Number(plan.qty),step:Number(c.quantityStep),tick:Number(c.tickSize),multiplier:Number(c.contractSizeBase)};
     setImmediate(async()=>{try{await this.onEntryObservation(event)}catch{}});
    }
    return skip('PAPER_ONLY');
   }
   // Gate.io real account only (gateio_scalp_adapter.mjs strictEntry), last so that every other check has been made: the paper
   // ledgers read these two skips as signals and go on comparing with their own rules.
   if(this.config.strictEntry===true&&!skipScore&&!fixedExit(det)&&minSc>0){
    if(scalpScore.grade==='B')return skip('B_GRADE_LONG_BLOCKED',`${scalpScore.score}점 · 75점부터 진입`);
    const trend=this.cur?.trend4h;
    if(trend!=='range')return skip('TREND_4H_NOT_FLAT',`4시간 추세 ${trend==='up'?'상승':trend==='down'?'하락':'확인 안 됨'} · 횡보일 때만 진입`);
   }
   const holdRisk=plan.ladder?.reserveRiskUSD??plan.riskUSD,holdMargin=plan.ladder?.reserveMarginUSD??plan.marginUSD;
   if(this.budget?.check({equity:funds.equity,newRiskUSD:holdRisk,newMarginUSD:holdMargin,who:'scalp'}).ok)
    this.reservedRisk.set(u.symbol,{riskUSD:holdRisk,marginUSD:holdMargin});
   this.#stamp(tr,'planDoneAt');
   return await this.#enter(u,det,c,plan,key,{revision,equity:funds.equity});
  }catch(e){return skip(e?.code==='HTTP_429'?'HTTP_429':'ENTRY_SETUP_FAILED',venueErrorText(e))}
  finally{this.reserved.delete(u.symbol);this.reservedDirections.delete(u.symbol);this.reservedRisk.delete(u.symbol)}
 }
 async #catalystCheck(symbol){
  if(typeof this.checkCatalyst!=='function')return null;
  const now=this.now(),cached=this.catalystCache?.get(symbol);
  if(cached&&now-cached.at<15*60000)return cached.res;
  try{
   const res=await withTimeout(Promise.resolve().then(()=>this.checkCatalyst(symbol)),3000,null);
   if(res&&res.checked!==false){
    if(this.catalystCache.size>300)this.catalystCache.clear();
    this.catalystCache.set(symbol,{at:now,res});
   }
   return res;
  }catch{return null}
 }
 /** Check cached Crime Radar candidate for opposing pump/squeeze (SHORT) or CEX-inflow/whale-dump topWarning (LONG). */
 async #crimeGuardCheck(symbol,direction){
  if(typeof this.crimeRadarOf!=='function')return {hit:false};
  try{
   const cand=await withTimeout(Promise.resolve().then(()=>this.crimeRadarOf(symbol)),1500,null);
   if(!cand||typeof cand!=='object')return {hit:false};
   const minScore=Number(this.config.crimeGuardMinScore)||75;
   const score=num(cand.score),top=cand.topWarning===true;
   const why=Array.isArray(cand.reasons)&&cand.reasons.length?` · ${cand.reasons.slice(0,2).join(', ')}`:'';
   if(direction==='SHORT'&&score!==null&&score>=minScore&&!top){
    return {hit:true,reason:'CRIME_PUMP_NO_SHORT',detail:`크라임 ${score}점${why}`,score,topWarning:false};
   }
   if(direction==='LONG'&&top){
    return {hit:true,reason:'CRIME_TOP_NO_LONG',detail:`크라임 고점경고${score!==null?` (${score}점)`:''}${why}`,score,topWarning:true};
   }
   return {hit:false,score,topWarning:top};
  }catch{return {hit:false}}
 }
 /** The TRADER_LADDER plan of an entry (scalp_ladder.mjs): 4-step 1·2·3·6 (12 units) on capShare of per-symbol cap,
  * scaled by grade tier and session, hard-capped under full per-symbol cap, shared room, and 90% free margin. */
 async #ladderPlan({u,c,plan,funds,shared,lev,sizeMult,sideMult=1,tailMult=1,trigger=null}){
  const finalLine=Number(this.config.emergencyStopRoePct)||0;
  // Without the final line a full ladder would have no loss exit: no entry.
  if(!(finalLine>0))return {ok:false,reason:'LADDER_FINAL_LINE_OFF'};
  const fullStepFinalLine=pos(this.config.ladderFullStepFinalLineRoePct);
  const fullSymbolCapUSD=funds.equity*this.config.maxMarginPct/100;
  const capShare=Number(this.config.ladderCapShare)>0?Number(this.config.ladderCapShare):(TRADER_LADDER.capShare??1);
  const symbolCapUSD=fullSymbolCapUSD*capShare;
  const roomUSD=Math.min((shared?.marginCapUSD??funds.equity*this.config.maxTotalMarginPct/100)-(shared?.marginUSD??this.#usedMargin()),funds.available!=null?funds.available*.9:Infinity);
  const steps=Array.isArray(this.config.ladderSteps)&&this.config.ladderSteps.length>=2?this.config.ladderSteps:TRADER_LADDER.steps;
  // A cut SHORT is never raised back to the venue minimum (that would undo the cut without a trace): skipped with a reason.
  const cut=sideMult<1;
  const lad=planLadder({symbolCapUSD,maxCapUSD:fullSymbolCapUSD,roomUSD,leverage:lev,price:plan.entry,quantityStep:c.quantityStep,minQty:c.minQuantityBase,minNotional:c.minNotionalUSDT,sizeMult,steps,allowRaise:!cut&&!(tailMult<1)});
  if(!lad.ok&&lad.noRaise&&!cut)return {ok:false,reason:'TAIL_BELOW_MINIMUM',detail:`${tailMult}배 · 가장 작은 단계 $${lad.stepMarginUSD} < 거래소 최소 $${lad.minUnitMarginUSD} (크기를 키우지 않음)`};
  if(!lad.ok&&lad.noRaise)return {ok:false,reason:'LADDER_SHORT_BELOW_MINIMUM',detail:`숏 ${sideMult}x · 가장 작은 단계 $${lad.stepMarginUSD} < 거래소 최소 $${lad.minUnitMarginUSD} (크기를 키우지 않음)`};
  if(!lad.ok)return {ok:false,reason:lad.reason,detail:lad.reason==='LADDER_BELOW_MINIMUM'?`첫 진입 최소 $${lad.minUnitMarginUSD} · 한도 $${lad.capUSD}`:null};
  const sp=ladderSpacing({atrPct:await this.#atr1h(u.symbol),leverage:lev,finalLineRoePct:finalLine,minPct:this.config.ladderSpacingMinPct,atrMult:this.config.ladderSpacingAtrMult??TRADER_LADDER.spacingAtrMult});
  const reservePct=(SCALP_EXEC_COSTS.spreadBps+SCALP_EXEC_COSTS.slippageBps)/1e4+SCALP_EXEC_COSTS.fundingRate;
  const reserve=ladderReserve({totalMarginUSD:lad.totalMarginUSD,leverage:lev,finalLineRoePct:finalLine,takerRate:plan.takerRate,reservePct});
  const tpNetPct=trigger===SCALP_TRIGGERS.PUMP?(this.config.pumpLadderTpNetPct??2):this.config.ladderTpNetPct;
  const ladder={v:TRADER_LADDER.version,units:[...lad.units],plannedUnits:[...lad.units],unitMarginUSD:lad.unitMarginUSD,symbolCapUSD:+symbolCapUSD.toFixed(4),capUSD:lad.capUSD,
   sizeMult:lad.sizeMult,...(cut?{sideMult}:{}),...(tailMult<1?{tailMult}:{}),capped:lad.capped,raised:lad.raised,shortened:lad.shortened,minQty:lad.minQty,
   spacingPct:sp.spacingPct,spacingBasePct:sp.basePct,spacingCapPct:sp.capPct,spacingCapped:sp.capped,atrPct:sp.atrPct,
   ...(this.config.legacyLadderRules?{entryRules:ladderPositionRules(this.config)}:{}),
   tpNetPct,maxHoldMin:this.config.ladderMaxHoldMin,fullStepMaxHoldMin:this.config.ladderFullStepMaxHoldMin,finalLineRoePct:finalLine,
   ...(fullStepFinalLine&&fullStepFinalLine<finalLine?{fullStepFinalLineRoePct:fullStepFinalLine}:{}),reservePct,
   reserveMarginUSD:reserve.marginUSD,reserveRiskUSD:reserve.riskUSD,filled:0,fills:[],attempt:0,lastFill:null,size:0,state:'WATCH',source:{...TRADER_LADDER.source}};
  const qty=lad.qty0;
  return {ok:true,plan:{...plan,qty,parts:[qty,0,0],targetCount:1,merged:false,marginUSD:qty*plan.entry/lev,riskUSD:reserve.riskUSD,scaleIn:null,ladder}};
 }
 /** BTC 5m/15m shock + whipsaw check (15s cache per 5m bucket) to avoid catching simultaneous altcoin knives during real BTC dumps/pumps while bypassing whipsaws. */
 async #btcShock(bucket){
  const now=this.now();
  if(this.btcShockCache?.b===bucket&&now-(this.btcShockCache.at||0)<15_000)return this.btcShockCache.v;
  if(!this.universe.some(x=>x.symbol==='BTCUSDT')||typeof this.candles!=='function')return null;
  const rows=await withTimeout(this.candles('BTCUSDT','5m',5),2500);
  const v=analyzeBtcShockBars(rows,now);
  if(!v)return null;
  this.btcShockCache={b:bucket,at:now,v};
  return v;
 }
 /** Per-symbol loss cooldown: rest after a recent losing close or after N same-KST-day losses on the same coin. */
 #symbolLossCooldown(symbol,now=this.now()){
  const coolMin=Number(this.config.symbolLossCooldownMin)||0;
  const maxDay=Number(this.config.symbolDailyMaxLosses)||0;
  if(!(coolMin>0)&&!(maxDay>0))return null;
  const today=kstDay(now);
  let dayLosses=0,lastLossAt=0;
  for(const x of this.store.closed){
   if(x?.symbol!==symbol||x.closeReason==='MANUAL')continue;
   const net=Number(x.netUSD),at=Number(x.closedAt)||0;
   if(!(net<0)||!(at>0))continue;
   if(kstDay(at)===today)dayLosses++;
   if(at>lastLossAt)lastLossAt=at;
  }
  if(maxDay>0&&dayLosses>=maxDay)return `당일 ${dayLosses}회 손실 · 내일(KST)까지 휴식`;
  if(coolMin>0&&lastLossAt>0&&now-lastLossAt<coolMin*60000){
   const leftMin=Math.max(1,Math.ceil((coolMin*60000-(now-lastLossAt))/60000));
   return `최근 손실 후 ${leftMin}분 남음`;
  }
  return null;
 }
 /** Per-symbol TWO_PCT re-entry cooldown (2026-11-27): 4h after a loss, 1h after a win to block same-coin overtrading. */
 #twoPctCooldown(symbol,now=this.now()){
  const lossMin=Number(this.config.twoPctLossCooldownMin??TWO_PCT_DEFAULTS.lossCooldownMin)||0;
  const winMin=Number(this.config.twoPctWinCooldownMin??TWO_PCT_DEFAULTS.winCooldownMin)||0;
  if(!(lossMin>0)&&!(winMin>0))return null;
  let lastLossAt=0,lastWinAt=0;
  for(const x of this.store.closed){
   if(x?.symbol!==symbol||!x?.twoPct||x.closeReason==='MANUAL')continue;
   const net=Number(x.netUSD),at=Number(x.closedAt)||0;
   if(!(at>0)||!Number.isFinite(net))continue;
   if(net<0&&at>lastLossAt)lastLossAt=at;
   if(net>=0&&at>lastWinAt)lastWinAt=at;
  }
  if(lossMin>0&&lastLossAt>0&&now-lastLossAt<lossMin*60000){
   const leftMin=Math.max(1,Math.ceil((lossMin*60000-(now-lastLossAt))/60000));
   return {reason:'TWO_PCT_LOSS_COOLDOWN',detail:`2% 손절 후 ${leftMin}분 남음 (${lossMin}분 휴식)`};
  }
  if(winMin>0&&lastWinAt>0&&now-lastWinAt<winMin*60000){
   const leftMin=Math.max(1,Math.ceil((winMin*60000-(now-lastWinAt))/60000));
   return {reason:'TWO_PCT_WIN_COOLDOWN',detail:`2% 익절 후 ${leftMin}분 남음 (${winMin}분 휴식)`};
  }
  return null;
 }
 /** The cheap entry checks: 4H trend (cached per 4H candle), EU counter-trend block, BTC shock guard, position cap, same-side cap, one per symbol, another strategy's coin, per-symbol cooldowns.
  * A skip result, or null. Used by #consider and, before any zone read, by #zoneCheck. */
 async #precheck(u,det){
  const skip=reason=>detail=>{this.#skip(u.symbol,reason,detail);return {entered:false,reason}};
  // The quick fade skips the 4H read (its edge was measured without it, and the read would delay a 5-minute trade).
  const wantTrend=this.config.trendMode!=='off'&&!det.pumpQuick;
  const wantBtc=(this.config.pilot||u.symbol!=='BTCUSDT')&&this.config.btcGuard!==false;
  const parallelBtc=wantTrend&&wantBtc&&this.config.trendMode!=='on';
  let trend=null,btcPromise=null;
  if(parallelBtc){
   btcPromise=this.#btcShock(Math.floor(this.now()/I5));
   trend=await this.#trend(u.symbol);
  }else if(wantTrend){
   trend=await this.#trend(u.symbol);
  }
  if(wantTrend){
   if(this.cur){this.cur.trend4h=trend;this.cur.withTrend=trend==null||trend==='range'?null:trendAllows(det.direction,trend)}
   if(!fixedExit(det)&&this.config.trendMode==='on'&&!trendAllows(det.direction,trend))return skip(trend===null?'TREND_4H_UNAVAILABLE':'AGAINST_4H_TREND')(trend);
  }
  if(!fixedExit(det)&&this.config.euBlockCounterTrend!==false&&this.cur?.withTrend===false&&scalpSessionMultiplier(this.now(),this.config).session==='EUROPE'){
   btcPromise?.catch?.(()=>{});
   return skip('EU_SESSION_AGAINST_TREND')('유럽장(17~23 KST) 4H 역추세 진입 차단');
  }
  if(wantBtc){
   const shock=await (btcPromise??this.#btcShock(Math.floor(this.now()/I5)));
   if(this.config.pilot){
    if(!shock)return skip('PILOT_UNVERIFIED')();
    const dump=evaluateBtcShockGuard(shock,'LONG');
    if(dump.blocked)return skip(dump.reason)(dump.detail);
   }
   if(shock){
    const release=Number(this.config.btcGuardRelease5mPct??SCALP_BTC_GUARD_RELEASE_5M_PCT);
    const guard=evaluateBtcShockGuard(shock,det.direction,{release});
    if(guard.blocked)return skip(guard.reason)(guard.detail);
   }
  }
  const activeOpen=this.store.open.filter(p=>!isLadderRunner(p));
  const hasDeepLadder=activeOpen.some(p=>isLadder(p)&&Number(p.ladder?.filled)>=2);
  const deepCap=Number(this.config.maxOpenWhenAdding)||0;
  const effectiveMaxOpen=this.config.maxOpen>0?(hasDeepLadder&&deepCap>0?Math.min(this.config.maxOpen,deepCap):this.config.maxOpen):0;
  if(effectiveMaxOpen>0&&activeOpen.length+this.reserved.size>=effectiveMaxOpen){
   return skip('MAX_OPEN_POSITIONS')(hasDeepLadder&&deepCap>0&&effectiveMaxOpen<this.config.maxOpen?`추매 진행 종목 있어 동시 ${effectiveMaxOpen}종목 제한`:undefined);
  }
  const maxSide=Number(this.config.maxSameSide)||0;
  if(maxSide>0){
   const effectiveMaxSide=hasDeepLadder&&deepCap>0?Math.min(maxSide,deepCap):maxSide;
   const openSame=activeOpen.filter(p=>p.direction===det.direction).length;
   let resSame=0;for(const [sym,dir] of this.reservedDirections)if(dir===det.direction&&!this.store.open.some(p=>p.symbol===sym))resSame++;
   if(openSame+resSame>=effectiveMaxSide)return skip('MAX_SAME_SIDE')(`${det.direction==='SHORT'?'숏':'롱'} ${openSame+resSame}/${effectiveMaxSide}종목`);
  }
  if(this.store.open.some(p=>p.symbol===u.symbol)||this.reserved.has(u.symbol))return skip('SYMBOL_ALREADY_HELD')();
  // 취소 대기: a stop / take-profit of a closed position on this coin not yet confirmed gone could close the new position.
  {const n=this.#pendingCancelCount(u.symbol,u.venueSymbol);if(n)return skip('PENDING_CANCEL_ORDERS')(`${n}건`)}
  let busy=false;try{busy=this.isBusy(u.symbol,u.venueSymbol)}catch{busy=true}
  if(busy)return skip('SYMBOL_HELD_BY_OTHER_STRATEGY')();
  if(det.twoPct){
   const tpCool=this.#twoPctCooldown(u.symbol,this.now());
   if(tpCool)return skip(tpCool.reason)(tpCool.detail);
  }
  const cool=this.#symbolLossCooldown(u.symbol,this.now());
  if(cool)return skip('SYMBOL_LOSS_COOLDOWN')(cool);
  return null;
 }
 /** Scale factor for legacy uncapped VST positions/closes when testnet capitalCapUSD is active (1 for $3k-capped trades). */
 #displayScaleFor(p){
  const cap=this.budget?.capitalCapUSD;
  if(!(cap>0))return 1;
  if(pos(p?.capitalBasisUSD)&&Number(p.capitalBasisUSD)<=cap*1.5)return 1;
  const ds=this.budget?.displayScale?.();
  const base=Number.isFinite(ds)&&ds>0&&ds<1?ds:1;
  // Even when BingX VST balance is near cap (e.g. $3,002 vs $3,000 -> ds=0.9993), legacy oversized VST trades must still scale down.
  const r=Number(p?.initialRiskUSD??p?.riskUSD??p?.plan?.riskUSD)||0;
  const m=Number(p?.initialMarginUSD??p?.margin?.initialUSD??p?.marginUSD??p?.plan?.marginUSD)||0;
  if(m*base>cap*0.18||r*base>cap*0.05){
   const rp=Number(this.config?.riskPct)>0?Number(this.config.riskPct):0.5;
   const implied=Math.max(r>0?r/(rp/100):0,m>0?m/0.05:0,100000);
   return +(Math.min(base,cap/implied)).toFixed(6);
  }
  return base;
 }
 /** Getters for the shared TESTNET budget (testnet_budget.mjs). Read only. */
 budgetSource(){
  const reserved=k=>[...this.reservedRisk.values()].reduce((t,x)=>t+(x[k]||0),0);
  const scaleOf=p=>this.#displayScaleFor(p);
  return {
   realizedToday:day=>this.store.closed.filter(x=>kstDay(x.closedAt)===day).reduce((t,x)=>t+(Number(x.netUSD)||0)*scaleOf(x),0),
   openRisk:()=>this.store.open.reduce((t,p)=>{
    if(isLadder(p))return t+ladderHeldRisk(p)*scaleOf(p);
    const sc=scaleOf(p),d=dirOf(p.direction),e=pos(p.avg||p.entry),st=pos(p.stop),q=pos(p.size||p.qty),pending=(p.scaleIn?.state==='PENDING'?(p.scaleIn.reservedRiskUSD||0):0)*sc;
    if(!e||!st||!q)return t+pending;
    if(posNoStop(p,this.config))return t+this.#repeatRisk(p,e,p.mark)*q*sc+pending;
    const unit=p.scaleIn||fixedExit(p)?riskAtStop(p.direction,e,st,p.takerRate):Math.max(0,d*(e-st));
    if(p.scaleIn&&p.status==='SUBMITTING')return t+Math.max(unit*q,p.riskUSD)*sc+pending;
    return t+unit*q*sc+pending;
   },0)+reserved('riskUSD'),
   usedMargin:()=>this.store.open.reduce((t,p)=>{
    const sc=scaleOf(p);
    if(isLadder(p))return t+ladderHeldMargin(p)*sc;
    return t+((p.size||p.qty||0)*(p.avg||p.entry||0)/(p.leverage||1)+(p.scaleIn?.state==='PENDING'?(p.scaleIn.reservedMarginUSD||0):0))*sc;
   },0)+reserved('marginUSD'),
   unrealized:()=>this.store.open.reduce((t,p)=>t+(Number(p.unrealized)||0)*scaleOf(p),0),
   stoppedToday:day=>this.#todayStopped(day),
  };
 }
 #pilotCheck(add=false,ignoreId=null){
  if(!this.config.pilot)return null;
  if(this.config.pilot.invalid)return 'PILOT_UNVERIFIED';
  const prev=this.store.pilotDay;
  const {state,reason}=pilotRisk({previous:prev,now:this.now(),closed:this.store.closed,open:this.store.open,
   funds:this.funds,cap:this.config.balanceCapUSD,ignoreId});
  if(state){
   this.store.pilotDay=state;
   if(state.stopped&&!this.#todayStopped()){
    this.store.dailyStop={day:state.day,at:state.at,lossUSD:state.net,equity:state.basis,rule:'REALIZED_AND_OPEN',pct:2};
    this.#event('DAILY_LOSS_LIMIT',{reason:'보호 모드 당일 손실 정지 · 신규 진입 및 추매 차단',lossUSD:state.net});
    this.disarm('DAILY_LOSS_LIMIT');
   }else if(prev?.day!==state.day)this.#save();
  }
  return add&&reason==='PILOT_PAUSE'?null:reason;
 }
 /** A coin past tailFrom: why its book is too thin right now (words for the record), or null. orders: [side, quantity, most
  * bps from the middle on average]. An unreadable book is thin. */
 async #tailThin(symbol,vs,multiplier,orders){
  let book=null;try{book=await withTimeout(this.bookOf(symbol,vs,true),1500)}catch{}
  for(const [side,qty,maxBps] of orders){
   const word=side==='BUY'?'매수':'매도',cap=Number(maxBps);if(!(cap>0))return '호가 기준 없음';
   const r=bookImpact({book,now:this.now(),side,qty:Number(qty),multiplier:Number(multiplier)});
   if(r.why)return r.why==='SHORT'?`${word} 호가 잔량 부족`:'호가를 읽지 못함';
   if(r.bps>cap)return `${word} 체결 예상 ${(r.bps/100).toFixed(2)}% > ${(cap/100).toFixed(2)}%`;
  }
  return null;
 }
 async #pilotDepth(symbol,vs,direction,qty,multiplier,tick,reference,checked,bps){
  try{
   const book=await withTimeout(this.bookOf(symbol,vs,true),1500);
   return pilotQuote({book,now:this.now(),side:direction,qty:Number(qty),multiplier:Number(multiplier),
    tick,reference,checked,bps});
  }catch{return {reason:'PILOT_DEPTH'}}
 }
 async #enter(u,det,c,initialPlan,id,{revision,equity}){
  if(this.#paperOnly)throw err('PAPER_ONLY');
  const cl=this.client,vs=u.venueSymbol,d=det.direction,skip=(reason,detail)=>{this.#skip(u.symbol,reason,detail);return {entered:false,reason}};
  const tr=this.#trace(); // 지연 계측: record only (kept on the position as p.latency)
  // Let the paper replay see the scored signal. Gate live entries are checked here and again at dispatch.
  const pilot=this.config.pilot;
  if(pilot){
   const why=this.#pilotCheck();if(why)return skip(why);
   if(!initialPlan.ladder||initialPlan.leverage>5||!this.config.makerEntry||!cl.getOrder||!cl.cancelOrder||
      !this.cur?.candle?.close||det.pumpQuick||det.immediatePump||det.direction==='SHORT'&&!(det.evidence?.movePct>=5))
    return skip('PILOT_UNVERIFIED');
  }
  const directionBlock=this.#directionSkip(d);
  if(directionBlock)return skip(directionBlock);
  // A Gate.io coin with its delisting announced: no new position on the real account (adds and exits do not pass here).
  if(this.execMode==='LIVE'&&c?.delistingAt)return skip('DELISTING_SOON');
  // 알림 역매매·단기: TESTNET only, checked again right before any venue call (never a real-account order).
  if(vs.startsWith('NC')&&(!u.signalSymbol||this.execMode!=='TESTNET'||cl?.mode!=='TESTNET'))return skip('CONTRACT_UNAVAILABLE');
  if(det.boxRetest&&(this.execMode!=='TESTNET'||cl?.mode!=='TESTNET'))return skip('SCALP_TESTNET_ONLY');
  if(det.pumpQuick&&!this.#pumpQuickOn())return skip('PUMP_QUICK_TESTNET_ONLY');
  // 취소 대기, checked again right before the first venue call of the entry.
  if(this.#pendingCancelCount(u.symbol,vs))return skip('PENDING_CANCEL_ORDERS');
  // Before anything on the account is touched (margin mode, leverage). What is bought has to be sold again: both sides.
  if(u.tail){
   const side=d==='SHORT'?['SELL','BUY']:['BUY','SELL'],thin=await this.#tailThin(u.symbol,vs,c.contractSizeBase,side.map(x=>[x,initialPlan.qty,this.config.tailMaxImpactBps]));
   if(thin)return skip('TAIL_BOOK_THIN',thin);
  }
  let plan=initialPlan;
  // The account's position mode (one-way or hedge, user 2026-11-17), read before every entry and kept on the
  // position: its stop, targets, breakeven and closes use the mode it was opened under. Never guessed.
  const mode=await readPositionMode(cl);if(!mode.ok)return skip(mode.reason,mode.detail);
  const hedge=mode.hedge;
  // otherSide: a position on the other side of this coin (hedge mode) shares the symbol's fund-flow rows.
  // Manual first on the real account (user 2026-11-25 "수동이 먼저야"): any position of the coin that is not ours is the
  // user's -> MANUAL_FIRST (testnet keeps VENUE_POSITION_EXISTS); so is a user TP / SL / reduce-only order on the coin.
  const live=this.config.mode==='LIVE';
  const exclusive=Boolean(det.crime||det.boxRetest);
  let otherSide=false,prefetchedMargin=null,hasPrefetchedMargin=false;
  if(live&&!exclusive){
   const [now,openRes,m]=await Promise.all([
    this.#position(vs,d,hedge,{strict:false}),
    typeof cl.openOrders==='function'?this.#openOrders(vs).then(orders=>({ok:true,orders}),()=>({ok:false})):Promise.resolve(null),
    cl.marginType(vs).catch(()=>null),
   ]);
   if(now.any>0)return skip('MANUAL_FIRST',`${now.signed}`);
   otherSide=now.other>0;
   if(openRes){
    if(!openRes.ok)return skip('MANUAL_ORDERS_UNREADABLE');
    const userOrder=(Array.isArray(openRes.orders)?openRes.orders:[]).find(o=>o?.symbol===vs&&(String(o.reduceOnly).toLowerCase()==='true'||String(o.closePosition).toLowerCase()==='true'||/STOP|TAKE_PROFIT|TRAILING/i.test(String(o.type||''))));
    if(userOrder)return skip('MANUAL_FIRST',`사용자 ${String(userOrder.type||'').toUpperCase()} 주문`);
   }
   prefetchedMargin=m;hasPrefetchedMargin=true;
  }else{
   {const now=await this.#position(vs,d,hedge,{strict:exclusive});if(now.any>0||(exclusive&&now.other>0))return skip(live?'MANUAL_FIRST':'VENUE_POSITION_EXISTS',`${now.signed}`);otherSide=now.other>0}
   if(exclusive){
    const orders=await cl.openOrders(vs);
    const list=orders?.orders??orders;
    if(!Array.isArray(list)||list.length)return skip('VENUE_ORDERS_EXIST');
   }
   if(live&&typeof cl.openOrders==='function'){
    let orders;try{orders=await this.#openOrders(vs)}catch{return skip('MANUAL_ORDERS_UNREADABLE')}
    const userOrder=(Array.isArray(orders)?orders:[]).find(o=>o?.symbol===vs&&(String(o.reduceOnly).toLowerCase()==='true'||String(o.closePosition).toLowerCase()==='true'||/STOP|TAKE_PROFIT|TRAILING/i.test(String(o.type||''))));
    if(userOrder)return skip('MANUAL_FIRST',`사용자 ${String(userOrder.type||'').toUpperCase()} 주문`);
   }
  }
  try{
   const m=hasPrefetchedMargin?prefetchedMargin:await cl.marginType(vs).catch(()=>null);
   // Hedge: a position on the other side shares the symbol's margin mode; it is never switched under it.
   if(live&&otherSide&&m?.marginType!=='CROSSED')return skip('MANUAL_FIRST','반대쪽 포지션의 마진 모드를 바꾸지 않음');
   if(m?.marginType!=='CROSSED'){await cl.setMarginType(vs,'CROSSED');const again=await cl.marginType(vs);if(again?.marginType!=='CROSSED')throw err('CROSS_NOT_CONFIRMED')}
   const set=await cl.setLeverage(vs,leverageSideFor({hedge,direction:d}),plan.leverage);
   if((this.config.venue==='GATEIO'||set?.leverage!==undefined)&&Number(set?.leverage)!==plan.leverage)throw err('LEVERAGE_NOT_CONFIRMED');
  }catch(e){return skip('MARGIN_SETUP_FAILED',venueErrorText(e))}
  // BingX reports the remaining opening quantity per side. Read it after setting cross margin and leverage.
  const leverage=await withTimeout(cl.leverage(vs),3000);
  const rawRoom=d==='SHORT'?leverage?.availableShortVol:leverage?.availableLongVol;
  const room=typeof rawRoom==='number'||(typeof rawRoom==='string'&&rawRoom.trim()!=='')?num(rawRoom):null;
  const venueAvailableQty=room!==null&&room>=0?room:null;
  const requestedQty=plan.qty;
  if(this.cur?.plan)Object.assign(this.cur.plan,{requestedQty,venueAvailableQty});
  if(venueAvailableQty!==null&&venueAvailableQty<requestedQty&&plan.ladder)return skip('VENUE_POSITION_LIMIT',`가용 ${venueAvailableQty}개 · 첫 단위 ${requestedQty}개`);
  if(venueAvailableQty!==null&&venueAvailableQty<requestedQty){
   const qty=Number(grid(venueAvailableQty,c.quantityStep,'DOWN'))||0;
   const split=det.singleTarget===true?(qty>=plan.minPart-Number(c.quantityStep)*1e-6&&qty>0?{parts:[qty,0,0],targets:1,merged:false}:null):scalpSplits(qty,c.quantityStep,plan.minPart);
   if(!split)return skip('VENUE_POSITION_LIMIT',`가용 ${venueAvailableQty}개 · 최소 ${plan.minPart}개`);
   const ratio=qty/requestedQty;
   plan={...plan,qty,parts:split.parts,targetCount:split.targets,merged:split.merged,
    riskUSD:plan.riskUSD*ratio,marginUSD:plan.marginUSD*ratio};
   if(this.cur?.plan)Object.assign(this.cur.plan,{qty,riskUSD:plan.riskUSD});
  }
  // Check the final size and save it in the ledger before yielding to order dispatch.
  this.reservedRisk.delete(u.symbol);
  // A ladder is checked with its whole reserved budget (every step at the final line), not its first unit.
  const holdRisk=plan.ladder?.reserveRiskUSD??plan.riskUSD,holdMargin=plan.ladder?.reserveMarginUSD??plan.marginUSD;
  if(this.budget){
   const b=this.budget.check({equity,newRiskUSD:holdRisk,newMarginUSD:holdMargin,who:'scalp'});
   if(this.cur?.plan&&b.snap?.ok)this.cur.plan.openRiskUSD=+(b.snap.usedUSD+holdRisk).toFixed(2);
   if(!b.ok)return skip(b.reason,b.detail);
  }else{
   const day=kstDay(this.now()),realized=this.store.closed.filter(x=>kstDay(x.closedAt)===day).reduce((t,x)=>t+(Number(x.netUSD)||0),0);
   const risk=Math.max(0,-realized)+this.#openRisk()+holdRisk,limit=equity*this.config.dailyLossPct/100;
   if(plan.ladder&&this.#usedMargin()+holdMargin>equity*this.config.maxTotalMarginPct/100+1e-9)return skip('MARGIN_CAP',`$${(this.#usedMargin()+holdMargin).toFixed(2)} > $${(equity*this.config.maxTotalMarginPct/100).toFixed(2)}`);
   if(this.cur?.plan)this.cur.plan.openRiskUSD=+risk.toFixed(2);
   // Real-account ladder (user 2026-12-01 "추매만 테스트넷처럼 (권장)", approved as a relaxation): no worst-case open-risk test
   // against the day-loss % at entry; it is bounded by 20 % per coin / 60 % in all of the available margin, the 40 % free
   // account margin, the spread / funding guards and the final line, and the day-loss stop still ends new entries for the
   // day. CURRENT on the real account and every testnet entry keep the test.
   const liveLadder=this.execMode==='LIVE'&&Boolean(plan.ladder);
   if(risk>limit&&!liveLadder)return skip('OPEN_RISK_LIMIT',`$${risk.toFixed(2)} > $${limit.toFixed(2)}`);
  }
  const quote=pilot?await this.#pilotDepth(u.symbol,vs,d,plan.qty,c.contractSizeBase,c.tickSize,
   this.cur.candle.close,plan.entry,pilot.drift):null;
  if(quote?.reason)return skip(quote.reason);
  const beforeSend=()=>{
   if(pilot){
    const why=this.#pilotCheck(false,id);if(why)return why;
    if(this.now()-quote.at>3000)return 'PILOT_DEPTH';
   }
   if(det.boxRetest){
    if(!this.boxRetestEligible(u.symbol))return 'BOX_RETEST_NOT_COMMON';
    if(this.now()-det.barAt>BOX_SIGNAL_MAX_AGE)return 'BOX_RETEST_STALE';
   }
   if(det.crime&&(this.now()>=det.crime.expiresAt||this.crimeScanAt!==det.barAt))return 'CRIME_SCAN_STALE';
   const blocked=this.#blocked()||(revision!==this.entryRevision?'NOT_ARMED':null);
   if(blocked)return blocked;
   const preference=this.#directionSkip(d);
   if(preference)return preference;
   // The pending entry is included in the ledger by the time the order reaches dispatch.
   const shared=this.budget?.check({equity,who:'scalp'});
   return shared&&!shared.ok?shared.reason:null;
  };
  const blocked=beforeSend();if(blocked)return skip(blocked);
  this.#stamp(tr,'preOrderChecksDoneAt');
  const tick=c.tickSize,px=v=>grid(v,tick,awayMode(d))??String(v);
  const kind=this.cur?.kind||SCALP_KINDS.MOVE;
  const trigger=det.boxRetest?BOX_RETEST:det.crime?'CRIME_RADAR':det.pumpQuick?SCALP_TRIGGERS.PUMP_QUICK:this.cur?.trigger===SCALP_TRIGGERS.PUMP?SCALP_TRIGGERS.PUMP:this.cur?.trigger===SCALP_TRIGGERS.SWEEP?SCALP_TRIGGERS.SWEEP:SCALP_TRIGGERS.SCAN;
  // 알림 역매매·단기: its settings on the trade (screen / Telegram label, journal) and the alert-to-entry delay.
  const quickMeta=det.pumpQuick?{holdMin:Number(this.config.pumpQuickHoldMin)||PUMP_QUICK_DEFAULTS.holdMin,tpPct:Number(this.config.pumpQuickTpPct)||PUMP_QUICK_DEFAULTS.tpPct,slPct:Number(this.config.pumpQuickSlPct)||PUMP_QUICK_DEFAULTS.slPct,
   marginUSD:+Number(plan.marginUSD).toFixed(4),leverage:plan.leverage,alertAt:det.barAt,alertPrice:pos(det.entry),alertPct:pos(det.evidence?.movePct),alertDir:det.evidence?.alertDir??null,delayMs:Number.isFinite(det.barAt)?this.now()-det.barAt:null}:null;
  const slEnabled=fixedExit(det)?true:this.config.stopLossEnabled!==false;
  const twoPctMeta=det.twoPct?{...(det.twoPctMeta||{}),netRR:Number.isFinite(Number(plan.netRR))?+Number(plan.netRR).toFixed(2):det.twoPctMeta?.netRR??null,stopPrice:plan.stop,tp1Price:plan.targets?.length>=2?plan.targets[0]:null,tp2Price:plan.targets?.length>=2?plan.targets[1]:(plan.targets?.[0]??null),tpPrice:plan.targets?.at(-1)??null,splitPartial:plan.targets?.length>=2&&plan.parts?.[1]>0}:null;
  const sweepDivMeta=det.sweepDiv?{...(det.sweepDivMeta||{}),netRR:Number.isFinite(Number(plan.netRR))?+Number(plan.netRR).toFixed(2):2.0,stopPrice:plan.stop,tpPrice:plan.targets?.[0]??null}:null;
  const p={id,strategy:SCALP_EXEC_STRATEGY,strategyProfile:SCALP_EXEC_STRATEGY,kind,trigger,...(u.tail?{tail:true}:{}),...(det.boxRetest?{boxRetest:true}:{}),...(det.crime?{crime:{score:det.crime.score}}:{}),...((trigger===SCALP_TRIGGERS.PUMP||trigger===SCALP_TRIGGERS.PUMP_QUICK)&&this.cur?.pumpAlert?{pumpAlert:this.cur.pumpAlert}:{}),...(quickMeta?{pumpQuick:quickMeta}:{}),...(twoPctMeta?{twoPct:twoPctMeta}:{}),...(sweepDivMeta?{sweepDiv:sweepDivMeta}:{}),...(kind===SCALP_KINDS.ZONE&&this.cur?.zone?{zone:this.cur.zone}:{}),mode:this.execMode,venue:this.config.venue||'BINGX',symbol:u.symbol,venueSymbol:vs,direction:d,hedge,...(otherSide?{otherSideSeen:true}:{}),interval:det.boxRetest?'1h':det.pumpQuick?'1m':det.sweepDiv?(det.interval||'4h'):det.twoPct?TWO_PCT_INTERVAL:'5m',
   pattern:det.pattern,barAt:det.barAt,plannedEntry:det.entry,checkedPrice:plan.entry,driftPct:plan.driftPct,entry:plan.entry,stop:plan.stop,initialStop:plan.stop,targets:plan.targets,
   qty:plan.qty,initialQty:plan.qty,parts:plan.parts,targetCount:plan.targetCount,merged:plan.merged,leverage:plan.leverage,riskUSD:plan.riskUSD,initialRiskUSD:plan.riskUSD,marginUSD:plan.marginUSD,initialMarginUSD:plan.marginUSD,capitalBasisUSD:pos(equity)??null,netRR:plan.netRR,
   tickSize:tick,quantityStep:c.quantityStep,takerRate:plan.takerRate,evidence:det.evidence,status:'SUBMITTING',createdAt:this.now(),deadline:det.boxRetest?det.barAt+BOX_HOLD_HOURS*BOX_HOUR:quickMeta?this.now()+quickMeta.holdMin*60000:det.sweepDiv?this.now()+(this.config.sweepDivMaxHoldMs??72*3600_000):det.twoPct?this.now()+(this.config.twoPctMaxHoldMs??TWO_PCT_DEFAULTS.maxHoldMs):det.barAt+this.config.maxHoldMs,
   avg:null,size:0,filled:0,stopOrderId:null,stopIds:[],tpOrderIds:[null,null,null],tpTries:[0,0,0],breakevenMoved:false,exitIds:[],steps:[],
   stopLossEnabled:slEnabled,
   ...(!slEnabled?{profitTargetsReady:true}:{}),
   management:quickMeta?PUMP_QUICK_MANAGEMENT:plan.ladder?SCALP_MANAGEMENTS.LADDER:SCALP_MANAGEMENTS.CURRENT,...(plan.ladder?{ladder:plan.ladder}:{}),
   ...(plan.scaleIn?{scaleIn:plan.scaleIn}:{}),
   // Journal context (analysis only).
   atr:det.atr,detectedAt:this.cur?.at??null,candle:this.cur?.candle??null,trend4h:this.cur?.trend4h??null,btcTrend4h:this.cur?.btcTrend4h??null,withTrend:this.cur?.withTrend??null,
   ...(this.cur?.score?{scalpScore:{score:this.cur.score.score,grade:this.cur.score.grade,minScore:this.cur.score.minScore,sizeMult:this.cur.score.sizeMult,breakdown:this.cur.score.breakdown,summary:this.cur.score.summary,...(this.cur.score.oiBonus?{oiBonus:this.cur.score.oiBonus}:{}),...(this.cur.score.cvdBonus?{cvdBonus:this.cur.score.cvdBonus}:{}),...(this.cur.score.orderflow?{orderflow:this.cur.score.orderflow}:{}),...(this.cur.score.whaleCvd?{whaleBonus:this.cur.score.whaleBonus||0,whaleCvd:this.cur.score.whaleCvd}:{}),...(this.cur.score.scoreTier?{scoreTier:this.cur.score.scoreTier}:{}),...(this.cur.score.session?{session:this.cur.score.session}:{}),...(Number.isFinite(Number(this.cur.score.effectiveMult))?{effectiveMult:this.cur.score.effectiveMult}:{})}}:{}),
   universe:this.cur?.universe??null,scan:this.cur?.scan?{...this.cur.scan}:null,tpFills:[null,null,null],journalV:1};
  if(tr)p.latency=tr;
  this.store.open.push(p);this.store.sent.push(id);this.#save();
  let fill,executionMode='MARKET',makerSent=false;
  this.#stamp(tr,'orderSentAt');
  try{
   // The quick fade enters at market at once (its edge was measured from the next minute's open at taker cost).
   if(this.config.makerEntry!==false&&!det.crime&&!det.pumpQuick&&!det.boxRetest&&typeof cl.getOrder==='function'&&typeof cl.cancelOrder==='function'){
    makerSent=true;
    // Pass only primitive observation data. Public sampling runs off the order path.
    if(this.onEntryObservation&&p.venue==='GATEIO'&&this.execMode==='LIVE'&&trigger===SCALP_TRIGGERS.SCAN&&isLadder(p)){
     const event={symbol:u.symbol,direction:d,barAt:Number(det.barAt),at:tr?.orderSentAt??this.now(),
      checked:Number(plan.entry),qty:Number(plan.qty),step:Number(c.quantityStep),tick:Number(tick),multiplier:Number(c.contractSizeBase)};
     setImmediate(async()=>{try{await this.onEntryObservation(event)}catch{}});
    }
    const exec=await placeMakerThenMarket({
     client:cl,symbol:vs,side:openSide(d),positionSide:positionSideFor({hedge,direction:d}),
     quantity:plan.qty,quantityStep:c.quantityStep,minQuantity:plan.minPart,tickSize:tick,markPrice:plan.entry,
     hedge,clientOrderId:id,
     extraParams:p.stopLossEnabled?{stopLoss:JSON.stringify({type:'STOP_MARKET',stopPrice:Number(px(plan.stop)),workingType:'MARK_PRICE'})}:{},
     ...(pilot?{fallbackLimitPrice:quote.limit}:{}),
     waitMs:this.config.makerWaitMs??2500,pollMs:this.config.makerPollMs??400,beforeSend,
    });
    fill=exec.receipt||{orderId:exec.orderId,executedQty:String(exec.filledQty),avgPrice:exec.avg!=null?String(exec.avg):undefined};
    executionMode=exec.executionMode||'MARKET';
   }else{
    fill=await cl.placeOrder({symbol:vs,side:openSide(d),positionSide:positionSideFor({hedge,direction:d}),type:'MARKET',quantity:String(plan.qty),clientOrderId:id,
     ...(p.stopLossEnabled?{stopLoss:JSON.stringify({type:'STOP_MARKET',stopPrice:Number(px(plan.stop)),workingType:'MARK_PRICE'})}:{})},{beforeSend});
   }
  }
  catch(e){
   if(e?.code==='ENTRY_NOT_SENT'){
    this.store.open=this.store.open.filter(x=>x!==p);this.store.sent=this.store.sent.filter(x=>x!==id);
    this.#save();return skip(e.reason);
   }
   // Never sent blindly again: the client id is looked up first; an unknown outcome blocks new entries.
   let found=null;try{found=await cl.getOrder(vs,{clientOrderId:id})}catch{}
   if(!orderId(found)){
    // MAKER_STATE_UNCONFIRMED (maker_order.mjs): the PostOnly child may still rest; never dropped as rejected.
    // HTTP 5xx: an answer that does not say the order was refused (maker_order.mjs rethrows it, review 2026-11-23).
    if(e?.code==='NETWORK_UNREACHABLE'||e?.code==='HTTP_429'||e?.code==='MAKER_STATE_UNCONFIRMED'||/^HTTP_5\d\d$/.test(String(e?.code||''))){
     p.status='UNKNOWN';
     // Only an entry that went the PostOnly way has a maker child to look up: a market-only entry (the quick fade) never
     // sent one, and BingX answering "no such order" for it must not drop a market fill (review 2026-12-01).
     const makerCid=e?.makerClientOrderId||(makerSent?makerChildIds(id).limit:null);
     if(makerCid||e?.makerOrderId)p.unknownOrder={makerClientOrderId:makerCid||null,makerOrderId:e?.makerOrderId??null,reason:e?.code||null};
     this.#event('ENTRY_OUTCOME_UNKNOWN',{symbol:p.symbol,reason:e.code});this.#save();return {entered:false,reason:'UNKNOWN'};
    }
    this.store.open=this.store.open.filter(x=>x!==p);this.#save();
    if(e?.code===POSITION_LIMIT_ERROR)return skip('VENUE_POSITION_LIMIT',`${e.code} · 주문 ${plan.qty}개 · 가용 ${venueAvailableQty??'미확인'}`);
    return skip('ENTRY_REJECTED',venueErrorText(e))}
   fill=found;
  }
  p.entryOrderId=orderId(fill);p.executionMode=executionMode;p.status='OPEN';p.openedAt=this.now();
  this.#stampFill(tr,p,fill);
  const now=await this.#position(vs,d,hedge).catch(()=>({size:0}));
  this.#stamp(tr,'fillConfirmedAt');
  const confirmedQty=pos(now.size)??pos(orderOf(fill)?.executedQty),confirmedPrice=pos(now.avg)??pos(orderOf(fill)?.avgPrice);
  if((pilot||!p.stopLossEnabled)&&(!confirmedQty||!confirmedPrice)){
   p.status='UNKNOWN';this.#event('ENTRY_OUTCOME_UNKNOWN',{symbol:p.symbol,reason:'ENTRY_FILL_UNCONFIRMED'});this.#save();return {entered:false,reason:'UNKNOWN'};
  }
  p.filled=p.size=confirmedQty??plan.qty;p.avg=confirmedPrice??plan.entry;p.firstEntryPrice=confirmedPrice??null;p.initialQty=p.filled;
  if(p.scaleIn){
   p.riskUSD=riskAtStop(d,p.avg,p.initialStop,p.takerRate)*p.filled;p.marginUSD=p.avg*p.filled/p.leverage;
   Object.assign(p.scaleIn,{initialEntry:p.avg,initialQty:p.filled,initialMarginUSD:p.marginUSD,initialRiskUSD:p.riskUSD});
  }else if(fixedExit(p)){
   p.riskUSD=riskAtStop(d,p.avg,p.initialStop,p.takerRate)*p.filled;p.marginUSD=p.avg*p.filled/p.leverage;
  }
  p.initialRiskUSD=p.riskUSD;p.initialMarginUSD=p.marginUSD;
  if(isLadder(p)){this.#ladderOpened(p);p.riskUSD=p.initialRiskUSD=ladderHeldRisk(p)}
  else if(!p.stopLossEnabled){
   this.#enableRepeat(p);
   p.riskUSD=this.#repeatRisk(p,p.avg,p.mark)*p.filled;
   if(p.scaleIn)p.scaleIn.initialRiskUSD=p.riskUSD;
   p.initialRiskUSD=p.riskUSD;
  }
  if(Math.abs(p.filled-plan.qty)>Number(c.quantityStep)/2){
   if(fixedExit(p))p.parts=twoPctResizeParts(p.filled,c.quantityStep,p.targets?.length||1);
   else{const s=scalpSplits(p.filled,c.quantityStep,0);if(s)p.parts=s.parts}
  }
  p.steps.push({kind:'OPEN',at:this.now(),qty:p.filled,avg:p.avg});this.#save();
  if(!await this.#protect(p))return {entered:false,reason:p.closeReason||'NO_STOP'};
  await this.#placeTargets(p);
  this.#stamp(tr,'protectedAt');
  trackExcursion(p,p.avg,this.now());
  // BTC 5m / 1h change around the entry: read after the orders are in, never awaited (journal only).
  void withTimeout(this.#btc(),5000).then(b=>{if(b)p.btc=b});
  this.#event('OPENED',{symbol:p.symbol,direction:d,id:p.id,kind:p.kind,trigger:p.trigger,executionMode,...(p.pumpQuick?{pumpQuick:p.pumpQuick,management:p.management}:{}),...(p.twoPct?{twoPct:p.twoPct}:{}),...(p.sweepDiv?{sweepDiv:p.sweepDiv}:{}),...(p.zone?{zone:{tf:p.zone.tf,low:p.zone.low,high:p.zone.high,distPct:p.zone.distPct}}:{}),entry:p.avg,stop:p.stop,stopLossEnabled:p.stopLossEnabled,...(pos(p.hardStopPrice)?{hardStopPrice:p.hardStopPrice}:{}),targets:p.targets,parts:p.parts,qty:p.filled,leverage:p.leverage,riskUSD:+p.riskUSD.toFixed(2),movePct:det.evidence?.movePct,volumeX:det.evidence?.climaxVolumeRatio,merged:p.merged,...(p.scalpScore?{score:p.scalpScore.score,grade:p.scalpScore.grade,minScore:p.scalpScore.minScore,...(p.scalpScore.breakdown?{breakdown:{...p.scalpScore.breakdown}}:{}),...(p.scalpScore.oiBonus>0?{oiBonus:p.scalpScore.oiBonus}:{}),...(p.scalpScore.cvdBonus>0?{cvdBonus:p.scalpScore.cvdBonus}:{}),...(p.scalpScore.whaleCvd?{whaleBonus:p.scalpScore.whaleBonus||0,whaleCvd:p.scalpScore.whaleCvd,whaleSummary:p.scalpScore.whaleCvd.rule===WHALE_ZONE_RULE?whaleZoneSummaryKo(p.scalpScore.whaleCvd):whaleCvdSummaryKo(p.scalpScore.whaleCvd)}:{}),sizeMult:p.scalpScore.sizeMult,...(p.scalpScore.scoreTier?.active?{scoreTierMult:p.scalpScore.scoreTier.mult}:{}),...(Number.isFinite(Number(p.scalpScore.effectiveMult))?{effectiveMult:p.scalpScore.effectiveMult}:{}),...(p.scalpScore.orderflow?.summaryKo?{orderflowSummary:p.scalpScore.orderflow.summaryKo}:{}),...(p.scalpScore.session?.labelKo?{sessionLabel:p.scalpScore.session.labelKo,sessionMult:p.scalpScore.session.mult}:{})}:{}),...(isLadder(p)?{management:p.management,ladder:this.#ladderView(p),entryReason:scalpEntryMeta(p)?.reason}:{})});
  this.#save();return {entered:true};
 }
 /** BTC change over the last closed 5m candle and the last hour (12 candles), cached per 5m candle. */
 async #btc(){
  const b=Math.floor(this.now()/I5);if(this.btcCache?.b===b)return this.btcCache.v;
  const rows=(await this.candles('BTCUSDT','5m',14).catch(()=>[])||[]).filter(r=>Number(r?.[6])<this.now()),c=rows.map(r=>Number(r[4]));
  const pct=(a,b2)=>a>0&&b2>0?Math.round((a/b2-1)*1e6)/1e4:null;
  const v=c.length>=2?{change5mPct:pct(c.at(-1),c.at(-2)),change1hPct:c.length>=13?pct(c.at(-1),c.at(-13)):null,at:Number(rows.at(-1)[6])}:null;
  this.btcCache={b,v};return v;
 }
 /** One line per detected signal: entered, or why not (scalp-signals.jsonl, rotated at 20 MB). */
 #logSignal(ctx,r){
  const line={v:1,...(this.#paperOnly?{source:'PAPER_SCAN'}:{}),at:ctx.at,symbol:ctx.symbol,venueSymbol:ctx.venueSymbol,kind:ctx.kind||SCALP_KINDS.MOVE,...(ctx.trigger?{trigger:ctx.trigger,pumpAlert:ctx.pumpAlert??null}:{}),...(ctx.zone?{zone:ctx.zone}:{}),direction:ctx.direction,barAt:ctx.barAt,entered:r?.entered===true,reason:r?.entered?null:ctx.reason||r?.reason||null,
   detail:ctx.detail,evidence:ctx.evidence,candle:ctx.candle,atr:ctx.atr,trend4h:ctx.trend4h??null,btcTrend4h:ctx.btcTrend4h??null,withTrend:ctx.withTrend??null,...(ctx.score?{score:ctx.score}:{}),plan:ctx.plan??null,universe:ctx.universe,scan:ctx.scan,
   // Record only the already-completed hourly ATR read for this signal.
   // Public observations must not need a second request after a restart.
   ...(ctx.atr1hRead&&Number.isFinite(ctx.atr1h)&&ctx.atr1h>0?{signalAtr1hPct:ctx.atr1h}:{}),
   ...(ctx.recheckedAt?{recheckedAt:ctx.recheckedAt}:{}),...(ctx.wyckoff?{wyckoff:ctx.wyckoff,vsa:ctx.vsa,aiLens:ctx.aiLens}:{}),
   // 지연 계측 (user 2026-12-08, record only): stage times of this candidate (scalp_journal.mjs SCALP_LATENCY_STAGES).
   ...(ctx.latency&&typeof ctx.latency==='object'?{latency:ctx.latency}:{})};
  if(this.signalsFile){
   const saved=appendJsonl(signalsPath(this.signalsFile,ctx.at||this.now()),line,{maxBytes:SIGNALS_MAX_BYTES});
   if(!saved&&this.#paperOnly)throw Error('SIGNAL_WRITE_FAILED');
  }else this.signalsMem=[...(this.signalsMem||[]),line].slice(-500);
 }
 /** Closed trades whose result is final (settled by the venue, or no more settle tries) go to the journal. */
 #flushJournal(){
  const now=this.now(),income=typeof this.client?.income==='function';
  for(const x of this.store.closed){
   if(x.journaled)continue;
   if(!(x.realized||!income||x.otherSideSeen||x.manualSeen||(x.settleTries||0)>=SETTLE_TRIES||now-(x.closedAt||0)>=2*3600000))continue;
   // Already in the file (written before a restart that came before the ledger was saved): not again.
   if(x.id&&this.journalIds?.has(x.id)){x.journaled=true;continue}
   x.journalAt=now;if(!x.journalV)x.journalBackfill=true;
   let line;try{line=journalLine(x)}catch(e){this.log?.('[SCALP] journal line',x.symbol,e.message);continue}
   if(this.journalFile&&!appendJsonl(this.journalFile,line))continue; // not written: tried again next check
   if(!this.journalFile)this.journalMem.push(line);
   x.journaled=true;x.rMultiple=line.pnl?.r??null;if(x.id)this.journalIds?.add(x.id);
   this.journalRows.push({kind:x.kind||SCALP_KINDS.MOVE,trigger:x.trigger||SCALP_TRIGGERS.SCAN,management:x.management||SCALP_MANAGEMENTS.CURRENT,openedAt:x.openedAt??null,direction:x.direction,netUSD:line.pnl.netUSD,closedAt:x.closedAt,closeReason:x.closeReason,scaleIn:line.scaleIn,scoreGrade:line.score?.grade??x.scalpScore?.grade??null,scoreTotal:line.score?.score??x.scalpScore?.score??null,whaleBonus:whaleKey(line.score??x.scalpScore),whaleSplit:whaleSplitOf(line.score??x.scalpScore),capitalBasisUSD:pos(x.capitalBasisUSD)??null,initialRiskUSD:pos(line.plan?.riskUSD)??null,initialMarginUSD:pos(line.plan?.marginUSD??line.margin?.initialUSD)??null});
  }
 }
 /** The newest `limit` journal lines (oldest first). */
 journal(limit=200){
  const n=Math.max(1,Math.min(2000,Math.floor(Number(limit))||200));
  const rows=this.journalFile?tailJsonl(this.journalFile,n):this.journalMem.slice(-n);
  return rows.map(x=>x.margin?x:{...x,margin:scalpMargin(x)});
 }
 signals(limit=200){if(!this.signalsFile)return (this.signalsMem||[]).slice(-limit);const now=this.now(),today=tailJsonl(signalsPath(this.signalsFile,now),limit);
  return today.length>=limit?today:[...tailJsonl(signalsPath(this.signalsFile,now-86400000),limit-today.length),...today]}
 /** Logged scalp signals over the last N KST days (oldest first, capped at 5000). */
 recentSignals(days=7){
  const n=Math.max(1,Math.min(30,Math.floor(Number(days))||7)),now=this.now(),since=now-n*86400000;
  if(!this.signalsFile)return (this.signalsMem||[]).filter(x=>(Number(x?.at)||Number(x?.barAt)||0)>=since).slice(-5000);
  const out=[];
  for(let d=n-1;d>=0;d--){
   const f=signalsPath(this.signalsFile,now-d*86400000);
   const rotated=f.replace(/\.jsonl$/,'')+'.1.jsonl';
   for(const row of [...readJsonl(rotated),...readJsonl(f)]){
    if((Number(row?.at)||Number(row?.barAt)||0)>=since)out.push(row);
   }
  }
  return out.slice(-5000);
 }
 /** Journaled plus unjournaled closed scalp trades over the last N days. */
 recentTrades(days=7){
  const n=Math.max(1,Math.min(30,Math.floor(Number(days))||7)),since=this.now()-n*86400000;
  const rows=this.journal(2000).filter(x=>(Number(x?.exit?.at)||Number(x?.barAt)||0)>=since);
  const seen=new Set(rows.map(x=>x?.id).filter(Boolean));
  for(const x of this.store.closed){
   if(x.journaled||x.id&&seen.has(x.id)||(Number(x.closedAt)||0)<since)continue;
   try{rows.push(journalLine(x))}catch{}
  }
  return rows;
 }
 /** The venue position of this symbol: `size` is the quantity on our side (a position on the other side
  * counts as 0 for us and is never closed by us), `any` any position at all. */
 async #position(vs,direction,hedge=false,{strict=false}={}){
  const rows=await this.#readPositions(vs);
  if(strict&&(!Array.isArray(rows)||rows.some(r=>!r?.symbol||r.symbol===vs&&(r.positionAmt==null||String(r.positionAmt).trim()===''||!Number.isFinite(Number(r.positionAmt))))))throw err('POSITION_CHECK_FAILED',502);
  const p=positionOf(rows,vs,direction,hedge);
  if(strict&&p.any>0&&p.size===0)throw err('POSITION_SIDE_MISMATCH');
  return p;
 }
 // Gate: stop only risk-increasing orders on an unreadable private feed. Never use a failed
 // read as a zero position or as proof that an order has been cancelled. Probe failures even when flat.
 #gateReadFailed(kind,vs,e){
  if(this.config.venue!=='GATEIO')return;
  const f=this.gateSyncFault??={since:this.now(),pending:new Map(),failures:0};
  f.pending.set(kind+':'+(vs||''),{kind,vs});
  f.lastCode=String(e?.code||'GATE_SYNC_PAUSED').slice(0,60);
  if(++f.failures===2)this.#event('GATE_SYNC_PAUSED',{stage:kind,reason:f.lastCode});
 }
 async #readPositions(vs){
  try{
   const rows=await this.client.positions(vs);
   if(this.config.venue==='GATEIO'&&!Array.isArray(rows))throw err('GATE_POSITIONS_UNREADABLE',502);
   return rows;
  }catch(e){this.#gateReadFailed('positions',vs,e);throw e}
 }
 async #openOrders(vs){
  try{const o=await this.client.openOrders(vs);return o?.orders??(Array.isArray(o)?o:[])}
  catch(e){this.#gateReadFailed('orders',vs,e);throw e}
 }
 async #recoverGateReads(f,failures){
  if(!f||f!==this.gateSyncFault||f.failures!==failures)return;
  // The account list already succeeded this round. A healthy unrelated symbol cannot clear a fault.
  try{
   for(const {kind,vs} of f.pending.values()){
    if(kind==='orders')await this.#openOrders(vs);
    else if(vs)await this.#readPositions(vs);
   }
  }catch{return}
  if(f.failures!==failures)return;
  this.gateSyncFault=null;
  if(f.failures>=2)this.#event('GATE_SYNC_RECOVERED');
 }
 /** The attached stop is confirmed; else a whole-position stop is placed; else the position is closed. */
 async #protect(p){
  if(posNoStop(p,this.config)){
   if(Number(this.config.hardStopRoePct)>0)return this.#ensureHardStop(p,{critical:true});
   return this.#retireStop(p);
  }
  let list=null;try{list=await this.#openOrders(p.venueSymbol)}catch{try{list=await this.#openOrders(p.venueSymbol)}catch{}}
  // The stop attached to the entry (same price within a tick when the venue reports it).
  const found=(list||[]).find(o=>String(o.type).startsWith('STOP')&&orderOnSide(o,{hedge:p.hedge===true,direction:p.direction})&&(!pos(o.stopPrice)||Math.abs(Number(o.stopPrice)-p.stop)<=Number(p.tickSize)*1.01));
  if(found){p.stopOrderId=orderId(found);p.stopIds.push(p.stopOrderId);return true}
  try{const s=await this.client.placeOrder(this.#stopParams(p,p.stop,'s'));p.stopOrderId=orderId(s);p.stopIds.push(p.stopOrderId);this.#event('STOP_PLACED',{symbol:p.symbol});return true}
  catch(e){this.#event('STOP_FAILED',{symbol:p.symbol,reason:e?.code||e?.message});await this.#emergency(p,'NO_STOP');return false}
 }
 /** Exchange-side catastrophic hard stop price at -hardStopRoePct% ROE from current avg entry (or runner breakeven when active). */
 #hardStopPrice(p){
  const runnerBe=isLadder(p)?pos(p.ladder?.runner?.bePrice):null;
  if(runnerBe){
   const snapped=Number(grid(runnerBe,p.tickSize,beMode(p.direction)));
   return snapped>0?snapped:null;
  }
  const pct=Number(this.config.hardStopRoePct)||0;
  if(!(pct>0))return null;
  const avg=pos(p.avg)??pos(p.entry),lev=Math.max(1,Number(p.leverage)||10),dir=dirOf(p.direction);
  if(!(avg>0))return null;
  const raw=avg*(1-dir*(pct/100)/lev);
  if(!(raw>0))return null;
  const snapped=Number(grid(raw,p.tickSize,awayMode(p.direction)));
  return snapped>0?snapped:null;
 }
 /** Ensure an exchange-side STOP_MARKET closePosition order protects the position at -hardStopRoePct% ROE. One look at a time: after an add it runs beside the routine check, and two
  * would lay two. */
 async #ensureHardStop(p,o={}){
  if(this.stopsUnderWay.has(p.id)&&!o.critical)return true;
  this.stopsUnderWay.add(p.id);
  try{return await this.#layHardStop(p,o)}finally{this.stopsUnderWay.delete(p.id)}
 }
 async #layHardStop(p,{forceReplace=false,critical=false}={}){
  const target=this.#hardStopPrice(p);
  if(!(target>0))return true;
  const vs=p.venueSymbol,side={hedge:p.hedge===true,direction:p.direction},tick=Number(p.tickSize)||0;
  const tol=Math.max(tick*2,target*0.002);
  const now=this.now();
  // ownSizeStops: a hard stop for another size (an add filled, a partial take-profit, or an old whole-side stop from before
  // 2026-12-12) is replaced by one for the scalp's own size now.
  if(!this.#hardStopQtyOk(p))forceReplace=true;
  if(!forceReplace&&!critical&&!p.lostStops?.length&&p.hardStopOrderId&&pos(p.hardStopPrice)&&Math.abs(p.hardStopPrice-target)<=tol&&now-(p.hardStopVerifiedAt||0)<60000){
   return true;
  }
  const isLaneStop=o=>/^STOP(?:_|$)/i.test(String(o?.type))&&orderOnSide(o,side)&&(!o.side||String(o.side).toUpperCase()===closeSide(p.direction));
  const isOwnStop=o=>((p.stopIds||[]).some(x=>sameOrderId(x,orderId(o)))||String(o.clientOrderId??o.clientOrderID??'').startsWith(String(p.id).slice(0,40)));
  let open=[],openOk=false;
  try{open=await this.#openOrders(vs);openOk=true}catch{open=[]}
  // Transient openOrders failure while our recorded hard stop is already on the exchange: skip placing a duplicate that would trip 110406.
  if(!openOk&&!forceReplace&&!critical&&p.hardStopOrderId&&pos(p.hardStopPrice)&&Math.abs(p.hardStopPrice-target)<=tol){
   return false;
  }
  // One was sent and never answered for, and what is open cannot be read: with the one before it still standing another is not laid on top of a guess.
  if(!openOk&&!critical&&p.lostStops?.length&&p.hardStopOrderId)return false;
  const laneStops=open.filter(isLaneStop);
  // One whose answer never came stands there all the same: its own from now on, and as good as a new one when it is what is asked for.
  if(openOk&&p.lostStops?.length&&this.#adoptLostStops(p,laneStops)&&Math.abs(p.hardStopPrice-target)<=tol&&this.#hardStopQtyOk(p))forceReplace=false;
  const ownStops=laneStops.filter(isOwnStop);
  // Only adopt its own STOP (a recorded id, or a clientOrderId from #stopParams = p.id+tag): never adopt the user's manual stop
  // on the same coin and side, which #finish would then cancel and 취소 대기 retry for days (manual first, review 2026-12-01).
  // Of several the one for just its own size: with one at the same price for a size of before kept instead, that one would close a part by hand as well (2026-12-25).
  const want=Number(grid(p.size,p.quantityStep,'DOWN')??p.size),fits=o=>pos(o.stopPrice)&&Math.abs(Number(o.stopPrice)-target)<=tol&&(this.config.ownSizeStops!==true||!pos(o.quantity)||Math.abs(Number(o.quantity)-want)<=(Number(p.quantityStep)||0)/2);
  const match=ownStops.find(o=>sameOrderId(orderId(o),p.hardStopOrderId)&&fits(o))??ownStops.find(fits);
  if(match&&!forceReplace){
   const id=orderId(match);
   p.hardStopOrderId=p.stopOrderId=id;
   p.hardStopPrice=Number(match.stopPrice)||target;if(this.config.ownSizeStops===true&&pos(match.quantity))p.hardStopQty=Number(match.quantity);
   p.hardStopSeenAt=p.hardStopVerifiedAt=now;
   if(id&&!p.stopIds.includes(id))p.stopIds.push(id);
   // Extra copies of its own hard stop on the same lane (left by a loop that could not see them, BLESS 2026-12-11) go;
   // the matched one stays. Only its own orders: a recorded id or its client id, never the user's manual stop.
   const extra=ownStops.filter(o=>orderId(o)&&orderId(o)!==id).slice(0,20);
   p.stopIds=p.stopIds.filter(x=>x===id||!sameOrderId(x,id));
   for(const o of extra){
    const xid=orderId(o);
    try{await this.client.cancelOrder(vs,xid);p.stopIds=p.stopIds.filter(x=>!sameOrderId(x,xid))}
    catch(e){this.#event('HARD_STOP_CANCEL_FAILED',{symbol:p.symbol,orderId:xid,reason:e?.code||e?.message});break}
   }
   if(extra.length)this.#event('HARD_STOP_DUPLICATES_CLEARED',{symbol:p.symbol,count:extra.length});
   this.#save();return true;
  }
  if(openOk&&!match)delete p.hardStopSeenAt;
  // Its stop is not on the exchange any more: whether it has gone off is asked before another one is laid for a size that is gone.
  if(openOk&&p.hardStopOrderId&&this.#manualApart()&&isLadder(p)&&!laneStops.some(o=>sameOrderId(orderId(o),p.hardStopOrderId))){
   const sold=await this.#bookOwnStops(p,p.size+(Number(p.manualQty)||0));
   if(sold>0){p.stopSoldAt=now;this.#save();return true}
   // Not known just now, and a part by hand is there, or may be (no average known since an add): none is laid on a guess.
   if(sold===null&&(p.manualSeen===true||p.manualQty>0||!pos(p.laneAvg)))return true;
  }
  // If the user already has a manual closePosition stop on this lane and we have no own stop, BingX rejects a second stop with 110406.
  // Respect manual first (never cancel or adopt it into stopIds) and avoid spamming STOP_FAILED.
  if(!this.config.pilot&&openOk&&!ownStops.length&&laneStops.length&&!forceReplace){
   p.hardStopVerifiedAt=now;
   this.#save();return true;
  }
  // Beside a part by hand two of its stops would sell more than its own (2026-12-25: with their cancels failing they piled up): there the old one goes first, and is known to be gone, before
  // another one is laid. Else the new one is laid first.
  if(this.#manualApart()&&isLadder(p)&&(p.manualSeen===true||p.manualQty>0)&&this.#liveStopIds(p).length){
   await this.#dropOwnStops(p);const sold=await this.#bookOwnStops(p,p.size+(Number(p.manualQty)||0));
   if(sold>0){p.stopSoldAt=now;this.#save();return true}
   if(sold===null||this.#liveStopIds(p).length){
    if(now-(Number(p.stopStandsToldAt)||0)>=600000){p.stopStandsToldAt=now;this.#event('HARD_STOP_CANCEL_FAILED',{symbol:p.symbol,orderId:this.#liveStopIds(p)[0]??null,reason:'OWN_ORDER_STANDS'})}
    this.#save();return false;
   }
  }
  const old=p.hardStopOrderId||p.stopOrderId||null;
  p.hardStopTries=(p.hardStopTries||0)+1;
  const tag='hs'+p.hardStopTries,params=this.#stopParams(p,target,tag);
  // On file before it is sent: without an answer, or with the server stopped in the middle of it, it may stand there all the same. Then it is told from somebody else's by its price and
  // its size (#adoptLostStops).
  const sent=this.config.ownSizeStops===true?{price:Number(params.stopPrice),qty:Number(params.quantity),at:now}:null,known=()=>{if(sent&&p.lostStops&&!(p.lostStops=p.lostStops.filter(x=>x!==sent)).length)delete p.lostStops};
  if(sent){(p.lostStops??=[]).push(sent);this.#save()}
  let placed=null;
  try{
   placed=await this.client.placeOrder(params);
  }catch(e){
   if(venueRefused(e)){known();this.#save()}
   if(/110406/.test(String(e?.code||e?.message))){
    // BingX 110406: a STOP_MARKET closePosition order already exists on this lane. Re-read openOrders to reconcile accurately.
    let fresh=open,freshOk=openOk;
    if(!freshOk){try{fresh=await this.#openOrders(vs);freshOk=true}catch{fresh=[]}}
    const fLane=fresh.filter(isLaneStop),fOwn=fLane.filter(isOwnStop);
    const fMatch=!forceReplace?fOwn.find(o=>pos(o.stopPrice)&&Math.abs(Number(o.stopPrice)-target)<=tol):null;
    if(fMatch){
     const id=orderId(fMatch);
     p.hardStopOrderId=p.stopOrderId=id;
     p.hardStopPrice=Number(fMatch.stopPrice)||target;
     p.hardStopSeenAt=p.hardStopVerifiedAt=now;
     if(id&&!p.stopIds.includes(id))p.stopIds.push(id);
     this.#save();return true;
    }
    if(freshOk&&!fOwn.length&&fLane.length){
     // Protected by an external/manual stop on the lane: keep manual-first intact, do not emit false STOP_FAILED.
     p.hardStopVerifiedAt=now;
     this.#save();return true;
    }
    const toCancel=[...new Set([...fOwn.map(orderId),old].filter(Boolean))];
    if(toCancel.length){
     let canceledAny=false;
     for(const cid of toCancel){try{await this.client.cancelOrder(vs,cid);canceledAny=true}catch{}}
     if(canceledAny){p.hardStopOrderId=p.stopOrderId=null}
     try{placed=await this.client.placeOrder(this.#stopParams(p,target,tag+'b'))}
     catch(e2){
      this.#event('STOP_FAILED',{symbol:p.symbol,reason:e2?.code||e2?.message});
      if(critical)await this.#emergency(p,'NO_STOP');
      return false;
     }
    }else{
     this.#event('STOP_FAILED',{symbol:p.symbol,reason:e?.code||e?.message});
     if(critical)await this.#emergency(p,'NO_STOP');
     return false;
    }
   }else{
    this.#event('STOP_FAILED',{symbol:p.symbol,reason:e?.code||e?.message});
    if(critical)await this.#emergency(p,'NO_STOP');
    return false;
   }
  }
  const id=orderId(placed);
  if(!id){
   this.#event('STOP_FAILED',{symbol:p.symbol,reason:'NO_STOP'});
   if(critical)await this.#emergency(p,'NO_STOP');
   return false;
  }
  known();
  p.hardStopOrderId=p.stopOrderId=id;
  p.hardStopPrice=target;
  delete p.hardStopSeenAt;
  p.hardStopVerifiedAt=now;
  if(sent)p.hardStopQty=sent.qty;
  if(!p.stopIds.includes(id))p.stopIds.push(id);
  if(old&&old!==id){
   // A failed cancel used to pass in silence and leave the old stop open next to the new one; say so on the page and log.
   try{await this.#cancelStop(p,String(old))}
   catch(e){this.#event('HARD_STOP_CANCEL_FAILED',{symbol:p.symbol,orderId:old,reason:e?.code||e?.message})}
  }
  this.#event(old?'HARD_STOP_UPDATED':'HARD_STOP_PLACED',{symbol:p.symbol,direction:p.direction,price:target,roePct:this.config.hardStopRoePct});
  this.#save();return true;
 }
 /** Stops whose answer never came: one on the exchange at just that price for just that size, known to nobody, is its own. Unknown it stayed there after the trade and would have closed
  * whatever was opened in the coin later (2026-12-25). Two minutes without a sign of it: it never arrived. true when one was found. */
 #adoptLostStops(p,stops){
  let found=false;
  for(const r of [...p.lostStops]){
   const o=stops.find(o=>stopLike(o,r,p.tickSize)&&!hasOrderId([...(p.stopIds||[]),...(p.stopsOver||[])],orderId(o)));
   if(o){
    found=true;const id=orderId(o);(p.stopIds??=[]).push(id);
    if(!p.hardStopOrderId||Math.abs(Number(p.hardStopQty)-p.size)>Math.abs(r.qty-p.size)||p.hardStopPrice!==r.price){p.hardStopOrderId=p.stopOrderId=id;p.hardStopPrice=r.price;p.hardStopQty=r.qty}
   }
   if(o||this.now()-r.at>=LOST_STOP_MS)p.lostStops=p.lostStops.filter(x=>x!==r);
  }
  if(!p.lostStops.length)delete p.lostStops;
  this.#save();return found;
 }
 /** Its stops that never got an answer: open (#adoptLostStops), or gone off already: its own from now on, #bookOwnStops asks what they sold. In neither list a while after it was sent
  * (absent): it never arrived. Until then what its own stops have sold is not known. */
 async #findLostStops(p){
  if(!p.lostStops?.length||this.now()-(Number(p.lostAskedAt)||0)<1000)return;
  const side={hedge:p.hedge===true,direction:p.direction},mine=o=>orderOnSide(o,side);p.lostAskedAt=this.now();
  try{
   this.#adoptLostStops(p,(await this.#openOrders(p.venueSymbol)).filter(mine));
   if(!p.lostStops?.length)return;
   const over=typeof this.client.finishedStops==='function'?(await this.client.finishedStops(p.venueSymbol)).filter(mine):[];
   for(const r of [...p.lostStops||[]]){
    const o=over.find(o=>o.status==='FILLED'&&stopLike(o,r,p.tickSize)&&!(Number(o.time)<r.at-LOST_STOP_MS)&&!hasOrderId([...(p.stopIds||[]),...(p.stopsOver||[])],orderId(o)));
    if(o){(p.stopIds??=[]).push(orderId(o));p.lostStops=p.lostStops.filter(x=>x!==r)}else if(this.now()-r.at>=RESTING_TP_ARRIVE_MS)r.absent=true;
   }
   if(!p.lostStops.length)delete p.lostStops;
   this.#save();
  }catch{}
 }
 /** The exchange stop of one scalp position. ownSizeStops (Gate.io real account, user 2026-12-12 "수동은 절대 건들지마"):
  * a reduce-only stop for the scalp's own size only, never a whole-position / whole-side close, so a manual position the
  * user holds on the same coin and side is never closed by the scalp's stop. Otherwise the BingX closePosition stop. */
 #stopParams(p,price,tag,mode=awayMode(p.direction)){
  const base={symbol:p.venueSymbol,side:closeSide(p.direction),positionSide:positionSideFor({hedge:p.hedge===true,direction:p.direction}),type:'STOP_MARKET',stopPrice:grid(price,p.tickSize,mode)??String(price),workingType:'MARK_PRICE',clientOrderId:(p.id+tag).slice(0,40)};
  if(this.config.ownSizeStops===true)return {...base,quantity:grid(p.size,p.quantityStep,'DOWN')??String(p.size),reduceOnly:'true',closePosition:'false'};
  return {...base,quantity:String(p.size),closePosition:'true'};
 }
 /** ownSizeStops: the size the recorded hard stop covers still is the scalp's own size (within half a step). */
 #hardStopQtyOk(p){
  if(this.config.ownSizeStops!==true)return true;
  const step=Number(p.quantityStep)||0,want=Number(grid(p.size,p.quantityStep,'DOWN')??p.size);
  return Number.isFinite(Number(p.hardStopQty))&&Math.abs(Number(p.hardStopQty)-want)<=Math.max(step/2,1e-12);
 }
 async #retireStop(p){
  if(p.stopRetired)return true;
  if(p.stopLossEnabled===false&&!p.stopOrderId&&!p.stopIds.length){p.stopRetired=true;return true}
  const vs=p.venueSymbol,ids=new Set([p.stopOrderId,...p.stopIds].filter(Boolean)),side={hedge:p.hedge===true,direction:p.direction};
  const owned=o=>{
   if(!/^STOP(?:_|$)/i.test(String(o?.type))||!orderOnSide(o,side)||o.side&&String(o.side).toUpperCase()!==closeSide(p.direction))return false;
   const cid=String(o.clientOrderId??o.clientOrderID??''),tag=cid.slice(p.id.length);
   const parent=o.parentOrderId??o.parentOrderID;
   return hasOrderId(ids,orderId(o))||cid.startsWith(p.id)&&/^(s|ws|b\d+|r\d+)$/.test(tag)||parent!=null&&String(parent)===p.entryOrderId;
  };
  try{
   const open=await this.#openOrders(vs),stops=open.filter(owned);
   for(const order of stops){const id=orderId(order);if(!id)return false;if(!ids.has(id)){ids.add(id);p.stopIds.push(id);this.#save()}
    try{await this.client.cancelOrder(vs,id)}catch(e){if(e?.code==='HTTP_429')throw e}}
   if(stops.length&&(await this.#openOrders(vs)).some(owned))throw err('SCALP_STOP_CANCEL_PENDING');
   p.stopOrderId=null;p.stopRetired=true;p.stopLossEnabled=false;p.stopRetirementError=null;
   if(stops.length)this.#event('SCALP_STOP_REMOVED',{symbol:p.symbol,direction:p.direction});
   this.#save();return true;
  }catch(e){const reason=e?.code||e?.message;if(p.stopRetirementError!==reason)this.#event('SCALP_STOP_CANCEL_PENDING',{symbol:p.symbol,reason});p.stopRetirementError=reason;return false}
 }
 #partialTooSmall(p,size=p.size){
  const base=pos(p.scaleIn?.initialQty)??pos(p.initialQty)??pos(p.filled);
  if(!(base>0))return p.everReduced===true;
  return p.everReduced===true&&!(size>=base*SCALP_REPEAT_SCALE_IN.minPartialRemainRatio-1e-12);
 }
 #repeatStepR(count=0){
  const arr=SCALP_REPEAT_SCALE_IN.stepRs;
  return arr[Math.min(Math.max(0,Number(count)||0),arr.length-1)]??SCALP_REPEAT_SCALE_IN.stepR;
 }
 #repeatMultiplier(count=0){
  const arr=SCALP_REPEAT_SCALE_IN.qtyMultipliers;
  return arr[Math.min(Math.max(0,Number(count)||0),arr.length-1)]??1;
 }
 async #isFallingKnife(symbol,direction,now){
  if(typeof this.candles!=='function')return false;
  const rows=await withTimeout(this.candles(symbol,'5m',3),2500);
  if(!Array.isArray(rows)||!rows.length)return false;
  const closed=rows.filter(r=>{const ct=Number(r?.[6]);return ct>0&&ct<now&&now-ct<=2*I5});
  const bar=closed.at(-1);
  if(!bar)return false;
  const o=Number(bar[1]),h=Number(bar[2]),l=Number(bar[3]),c=Number(bar[4]),range=h-l;
  if(!(range>0&&o>0&&c>0))return false;
  const body=Math.abs(c-o);
  if(direction==='SHORT')return c>o&&body/range>=0.65&&(h-c)/range<0.20;
  return c<o&&body/range>=0.65&&(c-l)/range<0.20;
 }
 #maxAdds(){const m=Number(this.config?.maxScaleInAdds);return Number.isFinite(m)&&m>0?m:SCALP_REPEAT_SCALE_IN.maxAdds}
 #enableRepeat(p){
  if(isLadder(p)||!this.config.scaleIn)return;
  if(p.scaleIn?.version===SCALP_REPEAT_SCALE_IN.version){
   // Re-open positions that were previously skipped solely due to partial exit when >=25% remains and under maxAdds.
   if(p.scaleIn.state==='SKIPPED'&&p.scaleIn.reason==='POSITION_CHANGED'&&!this.#partialTooSmall(p)&&(p.scaleIn.count||0)<this.#maxAdds()){
    p.scaleIn.state='WATCH';p.scaleIn.reason=null;this.#save();
   }
   return;
  }
  const a=p.scaleIn,opening=p.steps?.find(s=>s.kind==='OPEN'),initialEntry=pos(a?.initialEntry)??pos(opening?.avg)??pos(p.avg);
  const initialQty=pos(a?.initialQty)??pos(opening?.qty)??pos(p.filled);
  if(!initialEntry||!initialQty||!pos(p.leverage))return;
  const legacyCount=pos(a?.fillQty)?1:0;
  if(a)p.legacyScaleIn=a;
  p.scaleIn={version:SCALP_REPEAT_SCALE_IN.version,state:'WATCH',initialEntry,initialQty,initialMarginUSD:pos(a?.initialMarginUSD)??initialEntry*initialQty/p.leverage,
   minPart:pos(a?.minPart)??Number(p.quantityStep),minNotional:pos(a?.minNotional)??0,
   count:0,orders:[],attempt:0,anchor:legacyCount?pos(a?.fillPrice)??initialEntry:initialEntry};
 }
 #repeatDistance(p){
  const entry=pos(p.scaleIn?.initialEntry)??pos(p.avg)??p.entry;
  const rawR=Math.abs(entry-p.initialStop);
  const minPct=Number.isFinite(Number(this.config?.scaleInMinStepPct))?Number(this.config.scaleInMinStepPct):SCALP_REPEAT_SCALE_IN.minStepPct;
  const maxPct=Number.isFinite(Number(this.config?.scaleInMaxStepPct))?Number(this.config.scaleInMaxStepPct):SCALP_REPEAT_SCALE_IN.maxStepPct;
  const minDist=minPct>0?entry*minPct/100:0;
  const maxDist=maxPct>0?entry*maxPct/100:Infinity;
  const baseDist=Math.max(minDist,Math.min(maxDist,rawR));
  return Math.max(Number(p.tickSize),baseDist*this.#repeatStepR(p.scaleIn?.count||0));
 }
 #repeatTrigger(p){return p.scaleIn.anchor-dirOf(p.direction)*this.#repeatDistance(p)}
 #repeatRisk(p,entry,mark){
  const dir=dirOf(p.direction),worst=(pos(mark)??entry)-dir*this.#repeatDistance(p);
  const reference=dir>0?Math.max(Number(p.tickSize),Math.min(p.initialStop,worst)):Math.max(p.initialStop,worst);
  return riskAtStop(p.direction,entry,reference,p.takerRate||SCALP_EXEC_COSTS.takerRate);
 }
 async #considerRepeat(p,mark,{defensive=false,roePct=null}={}){
  const a=p.scaleIn,dir=dirOf(p.direction),nowTs=this.now(),bucket=Math.floor(nowTs/I5),step=Number(p.quantityStep);
  if(!this.config.scaleIn||a?.state!=='WATCH'||this.#blocked()||!mark)return;
  if(a.retryAfterAt&&nowTs<a.retryAfterAt)return;
  if(defensive){
   if((a.count||0)>0||p.everReduced||a.defensiveCheckedBucket===bucket)return;
  }else{
   if(bucket<=Math.floor(p.openedAt/I5)||a.checkedBucket===bucket)return;
  }
  if((a.count||0)>=this.#maxAdds()){a.lastReason='MAX_ADDS_REACHED';return}
  if(this.#partialTooSmall(p)||(!p.everReduced&&Math.abs(p.size-p.filled)>step/2)){this.#addDecision(p,'SKIPPED','POSITION_CHANGED');return}
  const trigger=defensive?mark:this.#repeatTrigger(p);
  if(!defensive&&(!(trigger>0)||dir*(mark-trigger)>1e-12))return;
  if(defensive)a.defensiveCheckedBucket=bucket;else a.checkedBucket=bucket;
  if(await this.#isFallingKnife(p.symbol,p.direction,nowTs)){a.lastReason='FALLING_KNIFE';return}
  const revision=this.entryRevision,vs=p.venueSymbol,hedge=p.hedge===true;
  const [price,funds,fresh,levInfo]=await Promise.all([
   withTimeout(this.priceOf(p.symbol,vs),3000),
   this.#funds({requireAvailable:true}),
   this.#position(vs,p.direction,hedge),
   typeof this.client.leverage==='function'?withTimeout(this.client.leverage(vs),2500):null,
  ]);
  if(!funds){a.lastReason='NO_BALANCE';return}
  if(this.#accountMarginLow(funds)){a.lastReason='ACCOUNT_MARGIN_RESERVE';return}
  if(!fresh.avg||Math.abs(fresh.size-p.size)>step/2||Math.abs(fresh.avg-p.avg)>Number(p.tickSize)/2||this.#partialTooSmall(p,fresh.size)){a.lastReason='POSITION_CHANGED';return}
  if(!fresh.mark&&!pos(price)){a.lastReason='PRICE_OUTSIDE_BAND';return}
  const venueMark=pos(fresh.mark)??pos(price);
  // Pillar 2: Anchor marketable IOC price to venueMark (not live-only priceOf which can diverge 0.5~2% from VST).
  const retryWide=a.lastReason==='NOT_FILLED';
  const retrySlip=Number(this.config.scaleInRetrySlippagePct)||SCALP_REPEAT_SCALE_IN.retrySlippagePct;
  const slip=(retryWide?retrySlip:SCALP_REPEAT_SCALE_IN.slippagePct)/100;
  const refPrice=pos(price)?(dir>0?Math.max(price,venueMark):Math.min(price,venueMark)):venueMark;
  const bound=Number(grid(refPrice*(1+dir*slip),p.tickSize,awayMode(p.direction)))||Number(grid(refPrice+dir*Number(p.tickSize),p.tickSize,awayMode(p.direction)));
  let orderPrice=bound;
  if(defensive){
   const lev=Math.max(1,Number(p.leverage)||10),defLim=Number(this.config.defensiveAddRoePct)||0;
   const defBounce=Number(this.config.defensiveBouncePct??0.4);
   const minConfirmRoe=defBounce>0&&p.defensiveArmed?Math.max(20,defLim-10):defLim;
   const freshRoe=dir*(venueMark-fresh.avg)/fresh.avg*lev*100;
   if(minConfirmRoe>0&&freshRoe>-minConfirmRoe){a.lastReason='PRICE_OUTSIDE_BAND';return}
  }else{
   if(dir*(venueMark-trigger)>1e-12){a.lastReason='PRICE_OUTSIDE_BAND';return}
  }
  const baseQty=p.everReduced?fresh.size:(pos(a.initialQty)??fresh.size);
  const desiredQty=baseQty*this.#repeatMultiplier(a.count||0);
  if(!(desiredQty>=a.minPart&&desiredQty*orderPrice>=a.minNotional)){a.lastReason='MIN_QUANTITY';return}
  const room=this.#scaleBudgetRoom(funds.equity);
  if(!room){a.lastReason='TESTNET_BUDGET';return}
  const rawVenueRoom=p.direction==='SHORT'?levInfo?.availableShortVol:levInfo?.availableLongVol;
  const parsedVenueRoom=typeof rawVenueRoom==='number'||(typeof rawVenueRoom==='string'&&rawVenueRoom.trim()!=='')?num(rawVenueRoom):null;
  const venueRoom=parsedVenueRoom!==null&&parsedVenueRoom>=0?parsedVenueRoom:null;
  if(venueRoom!==null&&!(venueRoom>=a.minPart&&venueRoom*orderPrice>=a.minNotional)){a.lastReason='VENUE_POSITION_LIMIT';return}
  const marginUnit=orderPrice/p.leverage,riskUnit=this.#repeatRisk(p,orderPrice,venueMark);
  const extraExistingRisk=Math.max(0,this.#repeatRisk(p,fresh.avg,venueMark)*fresh.size-this.#repeatRisk(p,p.avg,p.mark)*p.size);
  const availRisk=Math.max(0,room.risk-extraExistingRisk);
  const cap=Math.min(funds.available*.9,funds.equity*this.config.maxMarginPct/100-fresh.size*fresh.avg/p.leverage,room.margin);
  // Controlled progressive multiplier capped by confirmed funds, shared budget, and BingX remaining side volume.
  const maxQty=Math.min(desiredQty,cap/marginUnit,riskUnit>0?availRisk/riskUnit:Infinity,venueRoom??Infinity);
  const quantity=Number(grid(Math.max(0,maxQty),p.quantityStep,'DOWN'));
  if(!(quantity>0&&quantity>=a.minPart&&quantity*orderPrice>=a.minNotional)){a.lastReason=venueRoom!==null&&venueRoom<desiredQty?'VENUE_POSITION_LIMIT':'RISK_OR_MARGIN_CAP';return}
  const guard=()=>this.#blocked(p.id)||(revision!==this.entryRevision?'NOT_ARMED':null)
   ||(Math.floor(this.now()/I5)!==bucket?'WINDOW_EXPIRED':null)||(!this.#scaleBudget(funds.equity)?'TESTNET_BUDGET':null);
  if(guard())return;
  // Send IOC limit; on BingX 101429 (symbol position limit) automatically downsize 50% -> 25% before giving up.
  const scales=[1,0.5,0.25];
  let order,lastTryQty=Infinity,sentQty=0;
  for(const factor of scales){
   const tryQty=factor===1?quantity:Number(grid(quantity*factor,p.quantityStep,'DOWN'));
   if(!(tryQty>0&&tryQty>=a.minPart&&tryQty*orderPrice>=a.minNotional&&tryQty<lastTryQty)){
    if(factor<1){this.#retryRepeat(p,'VENUE_POSITION_LIMIT');return}
    break;
   }
   lastTryQty=tryQty;
   const margin=tryQty*marginUnit,risk=tryQty*riskUnit;
   a.attempt++;
   const id=p.id+'a'+(a.attempt+1); // a1 was used by the single-add strategy.
   Object.assign(a,{state:'PENDING',clientOrderId:id,attemptedAt:this.now(),limit:orderPrice,requestedQty:tryQty,preAddSize:fresh.size,
    reservedRiskUSD:risk,reservedMarginUSD:margin,plannedMarginUSD:margin,unknownLogged:false,lastReason:null,retryAfterAt:null,
    pendingDefensive:defensive===true,pendingDefensiveRoePct:defensive&&Number.isFinite(Number(roePct))?+Number(roePct).toFixed(1):null});
   this.#save();
   try{
    order=orderOf(await this.client.placeOrder({symbol:vs,side:openSide(p.direction),positionSide:positionSideFor({hedge,direction:p.direction}),
     type:'LIMIT',timeInForce:'IOC',price:String(orderPrice),quantity:String(tryQty),clientOrderId:id},{beforeSend:guard}));
    sentQty=tryQty;
    break;
   }catch(e){
    if(e?.code===POSITION_LIMIT_ERROR){
     if(factor===scales.at(-1)){this.#retryRepeat(p,'VENUE_POSITION_LIMIT');return}
     continue;
    }
    if(e?.code==='ENTRY_NOT_SENT'||/^VENUE_ERROR_\d+$/.test(e?.code||'')&&!/duplicate|exist/i.test(e?.message||'')){
     this.#retryRepeat(p,e.reason||e.code);return;
    }
    break;
   }
  }
  // Pillar 2: If a widened retry IOC still expires completely unfilled on thin VST books, immediately fall back to MARKET.
  const iocStatus=String(order?.status||'').toUpperCase();
  if(retryWide&&this.config.scaleInMarketFallback!==false&&sentQty>0&&!pos(order?.executedQty)&&['CANCELED','CANCELLED','EXPIRED'].includes(iocStatus)&&!guard()){
   a.attempt++;
   const mktId=p.id+'a'+(a.attempt+1);
   Object.assign(a,{state:'PENDING',clientOrderId:mktId,attemptedAt:this.now(),requestedQty:sentQty,unknownLogged:false});
   this.#save();
   try{
    order=orderOf(await this.client.placeOrder({symbol:vs,side:openSide(p.direction),positionSide:positionSideFor({hedge,direction:p.direction}),
     type:'MARKET',quantity:String(sentQty),clientOrderId:mktId},{beforeSend:guard}));
   }catch(e){
    if(e?.code==='ENTRY_NOT_SENT'||/^VENUE_ERROR_\d+$/.test(e?.code||'')&&!/duplicate|exist/i.test(e?.message||'')){
     this.#retryRepeat(p,e.reason||e.code);return;
    }
    order=null;
   }
  }
  await this.#recoverRepeat(p,order);
 }
 #retryRepeat(p,reason){
  delete p.scaleIn.pendingDefensive;delete p.scaleIn.pendingDefensiveRoePct;
  p.scaleIn.lastReason=reason;
  if(reason==='NOT_FILLED'){
   p.scaleIn.checkedBucket=null;p.scaleIn.defensiveCheckedBucket=null;
   p.scaleIn.retryAfterAt=this.now()+SCALP_REPEAT_SCALE_IN.retryDelayMs;
  }
  this.#addDecision(p,'WATCH',reason);
 }
 async #recoverRepeat(p,order=null){
  const a=p.scaleIn,vs=p.venueSymbol;
  // A restarted legacy add may already have been applied to the position before resizing targets.
  const applied=a.state==='RESIZE';
  if(!applied){
   let absent=false;
   if(!order){
    try{order=orderOf(await this.client.getOrder(vs,{clientOrderId:a.clientOrderId}))}
    catch(e){if(orderAbsent(e))absent=true}
   }
   if(absent){
    const fresh=await this.#position(vs,p.direction,p.hedge===true).catch(()=>null);
    const baseSize=pos(a.preAddSize)??pos(p.size)??p.filled;
    if(fresh&&Number.isFinite(fresh.size)&&fresh.size<=baseSize+(Number(p.quantityStep)||0)/2){
     if(a.version===SCALP_REPEAT_SCALE_IN.version)this.#retryRepeat(p,'ORDER_NOT_FOUND');else this.#addDecision(p,'SKIPPED','ORDER_NOT_FOUND');
     return;
    }
   }
   const status=String(order?.status).toUpperCase();
   if(!['FILLED','CANCELED','CANCELLED','EXPIRED','REJECTED','FAILED'].includes(status)){
    if(this.now()-(a.attemptedAt||0)>=5*60000){
     try{if(order?.orderId)await this.client.cancelOrder(vs,orderId(order))}catch{}
     if(a.version===SCALP_REPEAT_SCALE_IN.version)this.#retryRepeat(p,'ORDER_TIMEOUT');else this.#addDecision(p,'SKIPPED','ORDER_TIMEOUT');
     return;
    }
    if(!a.unknownLogged){a.unknownLogged=true;this.#event('SCALE_IN_PENDING',{symbol:p.symbol,reason:'ORDER_OUTCOME_UNKNOWN'});this.#save()}
    return;
   }
   const added=pos(order.executedQty),fill=pos(order.avgPrice);
   if((!added&&status==='FILLED')||(added&&!fill))return;
   if(!added){if(a.version===SCALP_REPEAT_SCALE_IN.version)this.#retryRepeat(p,'NOT_FILLED');else this.#addDecision(p,'SKIPPED','NOT_FILLED');return}
   const prevSize=pos(a.preAddSize)??pos(p.size)??p.filled;
   const prevAvg=pos(p.avg);
   const newSize=prevSize+added;
   const total=p.filled+added;
   const nextAvg=(p.avg*prevSize+fill*added)/newSize;
   const avgImprovePct=prevAvg>0?+(Math.abs(nextAvg-prevAvg)/prevAvg*100).toFixed(2):0;
   Object.assign(a,{fillQty:added,fillPrice:fill,fillMarginUSD:fill*added/p.leverage,filledAt:this.now(),prevAvg,avgImprovePct,retryAfterAt:null});
   p.avg=nextAvg;p.filled=total;p.size=newSize;p.marginUSD=p.avg*newSize/p.leverage;
   p.trailPeakRoePct=null;p.profitProtectPeakRoePct=null;p.scaleInPartialTaken=false;
   p.defensiveArmed=false;p.defensiveExtremeMark=null;
   p.steps.push({kind:'ADD',at:a.filledAt,qty:added,avg:p.avg});
   a.state='RESIZE';this.#save();
  }
  const fresh=await this.#position(vs,p.direction,p.hedge===true);
  // Persist the fill and take-profit allocation together. Restarting can only resubmit a target by its same client ID.
  const alreadyAllocated=a.version!==SCALP_REPEAT_SCALE_IN.version&&applied;
  const extra=alreadyAllocated?Math.max(0,p.filled-p.parts.reduce((n,q)=>n+q,0)):a.fillQty;
  let committed=p.parts.reduce((n,q)=>n+q,0)+(p.addTargets||[]).reduce((n,g)=>n+g.parts.reduce((sum,q)=>sum+q,0),0);
  const expectedSize=pos(a.preAddSize)?a.preAddSize+a.fillQty:p.filled;
  if(fresh.size+Number(p.quantityStep)/2<expectedSize){
   const ids=[...p.tpOrderIds,...(p.addTargets||[]).flatMap(g=>g.ids)].filter(Boolean);
   let reduced=0;
   for(const id of ids){const current=orderOf(await this.client.getOrder(vs,{orderId:id}));reduced+=pos(current?.executedQty)??0}
   if(reduced+Number(p.quantityStep)/2<expectedSize-fresh.size&&this.now()-a.filledAt<45000)return;
   committed-=reduced;
   p.everReduced=true;
  }else if(p.everReduced&&pos(a.preAddSize)){
   committed=Math.min(committed,a.preAddSize);
  }
  const room=Math.min(extra,Math.max(0,fresh.size-committed));
  const split=scalpSplits(room,p.quantityStep,a.minPart);
  if(split)(p.addTargets??=[]).push({key:String(a.attempt??0),parts:split.parts,ids:[null,null,null],tries:[0,0,0]});
  const wasDefensive=a.pendingDefensive===true,defRoe=a.pendingDefensiveRoePct??null;
  if(a.version===SCALP_REPEAT_SCALE_IN.version){
   a.count++;a.anchor=a.fillPrice;
   a.orders.push({at:a.filledAt,qty:a.fillQty,price:a.fillPrice,marginUSD:a.fillMarginUSD,...(wasDefensive?{defensive:true,defensiveRoePct:defRoe}:{})});
  }
  delete a.preAddSize;delete a.pendingDefensive;delete a.pendingDefensiveRoePct;
  p.size=fresh.size;p.mark=fresh.mark??p.mark;p.riskUSD=a.riskAfterUSD=this.#repeatRisk(p,p.avg,p.mark)*fresh.size;
  const nextState=a.version!==SCALP_REPEAT_SCALE_IN.version||!(fresh.size>0)?'FILLED'
   :this.#partialTooSmall(p,fresh.size)?'SKIPPED'
   :(a.count>=this.#maxAdds()?'FILLED':'WATCH');
  Object.assign(a,{state:nextState,reason:fresh.size>0?(nextState==='SKIPPED'?'POSITION_CHANGED':null):'FLAT_DURING_RESIZE'});
  this.#save();this.#event('SCALE_IN_FILLED',{symbol:p.symbol,direction:p.direction,count:a.count,fillMarginUSD:a.fillMarginUSD,qty:a.fillQty,price:a.fillPrice,prevAvg:a.prevAvg??null,avg:p.avg,avgImprovePct:a.avgImprovePct??null,left:p.size,...(wasDefensive?{defensive:true,defensiveRoePct:defRoe}:{})});
  if(!fresh.size){await this.#finish(p);return}
  if(posNoStop(p,this.config)&&Number(this.config.hardStopRoePct)>0)await this.#ensureHardStop(p,{forceReplace:true});
  await this.#placeTargets(p);
 }
 #addDecision(p,state,reason=null){
  Object.assign(p.scaleIn,{state,reason});
  this.#event('SCALE_IN_'+state,{symbol:p.symbol,direction:p.direction,reason});
  this.#save();
 }
 async #wholeStopForAdd(p,quantity){
  const old=p.stopOrderId,vs=p.venueSymbol;
  const matches=o=>o&&String(o.type).toUpperCase()==='STOP_MARKET'&&(!o.workingType||o.workingType==='MARK_PRICE')
   &&orderOnSide(o,{hedge:p.hedge===true,direction:p.direction})&&Math.abs(Number(o.stopPrice)-p.initialStop)<Number(p.tickSize)*.51;
  // With own-size stops (Gate) the stop before an add is a sized reduce-only stop for the scalp size after the add, never
  // a whole-side close, so a manual position on the same side stays out of it.
  const own=this.config.ownSizeStops===true;
  const kindOk=o=>own?String(o.reduceOnly).toLowerCase()==='true'&&String(o.closePosition).toLowerCase()!=='true'
   :(o.closePosition==null||String(o.closePosition).toLowerCase()==='true');
  const orders=await this.#openOrders(vs);
  if(!own&&orders.some(o=>orderId(o)===old&&matches(o)&&String(o.closePosition).toLowerCase()==='true'))return true;
  const params=this.#stopParams(p,p.initialStop,'ws');
  let placed=null;
  try{placed=await this.client.placeOrder({...params,quantity:String(Number(quantity.toFixed(12)))})}
  catch(e){
   if(!/110406/.test(String(e?.code||e?.message))||!old)throw e;
   await this.client.cancelOrder(vs,old);p.stopOrderId=null;
   try{placed=await this.client.placeOrder({...params,clientOrderId:(p.id+'ws2').slice(0,40),quantity:String(Number(quantity.toFixed(12)))})}
   catch(e2){try{const r=await this.client.placeOrder(this.#stopParams(p,p.stop,'wsr'));p.stopOrderId=orderId(r);if(p.stopOrderId)p.stopIds.push(p.stopOrderId);this.#save()}catch{}throw e2}
  }
  const id=orderId(placed);
  if(!id)return false;
  p.stopIds.push(id);this.#save();
  const active=await this.#openOrders(vs);
  if(!active.some(o=>orderId(o)===id&&matches(o)&&kindOk(o))){await this.client.cancelOrder(vs,id);return false}
  if(old&&old!==id&&orders.some(o=>orderId(o)===old))await this.client.cancelOrder(vs,old);
  p.stopOrderId=id;if(own)p.hardStopQty=Number(quantity.toFixed(12));this.#save();return true;
 }
 /** One attempt: closed midpoint retest after entry, then a price in the band in the immediately following candle. */
 async #considerAdd(p,mark){
  if(isLadder(p)||fixedExit(p))return;
  if(posNoStop(p,this.config))return this.#considerRepeat(p,mark);
  const a=p.scaleIn,now=this.now(),bucket=Math.floor(now/I5)*I5,dir=dirOf(p.direction);
  if(!a||a.state!=='WATCH')return;
  if(now>=Math.min(p.deadline,p.openedAt+SCALP_SCALE_IN.windowBars*I5))return this.#addDecision(p,'SKIPPED',a.lastReason||'WINDOW_EXPIRED');
  if(p.breakevenMoved||p.size<p.filled-Number(p.quantityStep)/2)return this.#addDecision(p,'SKIPPED','FIRST_REDUCTION');
  if(!this.config.scaleIn||this.#blocked()||!mark||bucket<=p.openedAt||a.checkedBucket===bucket)return;
  const revision=this.entryRevision,vs=p.venueSymbol,entry=p.avg,stop=p.initialStop,distance=dir*(entry-stop);
  if(!(distance>0))return this.#addDecision(p,'SKIPPED','ENTRY_AT_OR_BEYOND_STOP');
  const level=price=>dir*(price-stop)/distance;
  const bars=await withTimeout(this.candles(p.symbol,'5m',3),3000);
  const row=(bars||[]).find(r=>Number(r[0])===bucket-I5&&Number(r[6])<now);
  if(!row||Number(row[0])<p.openedAt)return;
  a.checkedBucket=bucket;
  const [open,high,low,close]=row.slice(1,5).map(Number),adverse=dir>0?low:high,favorable=dir>0?high:low;
  if(![open,high,low,close].every(pos))return;
  if(level(adverse)<=SCALP_SCALE_IN.near)a.touchedAt=Number(row[6]);
  if(level(adverse)<=0||dir*(p.targets[0]-favorable)<=0||level(adverse)>SCALP_SCALE_IN.near
    ||level(close)<SCALP_SCALE_IN.near||dir*(close-open)<=0)return;
  a.recoveredAt=Number(row[6]);
  const [price,funds]=await Promise.all([withTimeout(this.priceOf(p.symbol,vs),3000),this.#funds()]);
  if(!funds){a.lastReason='NO_BALANCE';return}
  if(!pos(price)||level(price)<SCALP_SCALE_IN.near||level(price)>SCALP_SCALE_IN.far||level(mark)<=0){a.lastReason='PRICE_OUTSIDE_BAND';return}
  const bandEdge=stop+dir*distance*SCALP_SCALE_IN.far,tick=Number(p.tickSize);
  const limit=Number(grid(dir>0?Math.min(price+tick,bandEdge):Math.max(price-tick,bandEdge),p.tickSize,awayMode(p.direction)));
  if(!(level(limit)>=SCALP_SCALE_IN.near&&level(limit)<=SCALP_SCALE_IN.far+1e-9))return;
  const budget=Math.min(a.budgetUSD,funds.equity*a.riskPct/100),fee=p.takerRate;
  const unit=riskAtStop(p.direction,limit,stop,fee),heldRisk=riskAtStop(p.direction,entry,stop,fee)*p.size;
  const shared=this.budget?.snapshot(funds.equity,{who:'scalp'});
  if(shared&&!shared.ok){a.lastReason='TESTNET_BUDGET_UNAVAILABLE';return}
  const cap=Math.min(funds.available*.9,funds.equity*this.config.maxMarginPct/100-p.size*entry/p.leverage,
   (shared?.marginCapUSD??funds.equity*this.config.maxTotalMarginPct/100)-(shared?.marginUSD??this.#usedMargin()));
  const initialNotional=p.filled*entry,quantity=Number(grid(initialNotional/limit,p.quantityStep,'DOWN'));
  const risk=quantity*unit,margin=quantity*limit/p.leverage;
  if(!(quantity>0&&quantity>=a.minPart&&quantity*limit>=a.minNotional)){a.lastReason='MIN_QUANTITY';return}
  if(heldRisk+risk>budget+1e-9||margin>cap+1e-9){a.lastReason='RISK_OR_MARGIN_CAP';return}
  if(!this.#scaleBudget(funds.equity,risk,margin)){a.lastReason='TESTNET_BUDGET';return}
  const guard=()=>this.#blocked(p.id)||(revision!==this.entryRevision?'NOT_ARMED':null)
   ||(this.now()>=Math.min(bucket+I5,p.deadline,p.openedAt+SCALP_SCALE_IN.windowBars*I5)?'WINDOW_EXPIRED':null)
   ||(!this.#scaleBudget(funds.equity)?'TESTNET_BUDGET':null);
  if(guard())return;
  try{if(!await this.#wholeStopForAdd(p,p.size+quantity))return this.#addDecision(p,'SKIPPED','NO_WHOLE_POSITION_STOP')}
  catch{return this.#addDecision(p,'SKIPPED','NO_WHOLE_POSITION_STOP')}
  const fresh=await this.#position(vs,p.direction,p.hedge===true);
  if(Math.abs(fresh.size-p.size)>Number(p.quantityStep)/2||!fresh.mark||level(fresh.mark)<=0||dir*(p.targets[0]-fresh.mark)<=0
     ||!fresh.avg||Math.abs(fresh.avg-entry)>Number(p.tickSize)/2)
   return this.#addDecision(p,'SKIPPED','POSITION_CHANGED');
  const blocked=guard()||(!this.#scaleBudget(funds.equity,risk,margin)?'TESTNET_BUDGET':null);
  if(blocked)return this.#addDecision(p,'SKIPPED',blocked);
  const id=p.id+'a1';
  Object.assign(a,{state:'PENDING',clientOrderId:id,attemptedAt:this.now(),limit,requestedQty:quantity,reservedRiskUSD:risk,reservedMarginUSD:margin,
   initialEntry:entry,initialQty:p.filled,initialMarginUSD:initialNotional/p.leverage,plannedMarginUSD:margin,budgetAtAddUSD:budget});
  this.#save();
  let order;
  try{order=orderOf(await this.client.placeOrder({symbol:vs,side:openSide(p.direction),positionSide:positionSideFor({hedge:p.hedge===true,direction:p.direction}),
   type:'LIMIT',timeInForce:'FOK',price:String(limit),quantity:String(quantity),clientOrderId:id},{beforeSend:guard}))}
  catch(e){
   if(e?.code==='ENTRY_NOT_SENT'||e?.code==='HTTP_429')return this.#addDecision(p,'SKIPPED',e.reason||e.code);
   const found=orderOf(await this.client.getOrder(vs,{clientOrderId:id}).catch(()=>null));
   if(!orderId(found)&&/^VENUE_ERROR_\d+$/.test(e?.code||'')&&!/duplicate|exist/i.test(e?.message||''))
    return this.#addDecision(p,'SKIPPED',e.code);
   order=found;
  }
  await this.#recoverAdd(p,order);
 }
 #scaleBudget(equity,risk=0,margin=0){
  if(this.budget)return this.budget.check({equity,newRiskUSD:risk,newMarginUSD:margin,who:'scalp'}).ok;
  const room=this.#scaleBudgetRoom(equity);
  return risk<=room.risk+1e-9&&margin<=room.margin+1e-9;
 }
 #scaleBudgetRoom(equity){
  if(this.budget){
   const {ok,snap}=this.budget.check({equity,who:'scalp'});
   return ok?{risk:snap.limitUSD-snap.usedUSD,margin:snap.marginCapUSD-snap.marginUSD}:null;
  }
  const source=this.budgetSource(),realized=source.realizedToday(kstDay(this.now()));
  return {risk:equity*this.config.dailyLossPct/100-Math.max(0,-realized)-source.openRisk(),
   margin:equity*this.config.maxTotalMarginPct/100-source.usedMargin()};
 }
 async #recoverAdd(p,order=null){
  if(posNoStop(p,this.config))return this.#recoverRepeat(p,order);
  const a=p.scaleIn,vs=p.venueSymbol;
  if(a.state==='PENDING'){
   let absent=false;
   if(!order){
    try{order=orderOf(await this.client.getOrder(vs,{clientOrderId:a.clientOrderId}))}
    catch(e){if(orderAbsent(e))absent=true}
   }
   if(absent){
    const fresh=await this.#position(vs,p.direction,p.hedge===true).catch(()=>null);
    if(fresh&&Number.isFinite(fresh.size)&&fresh.size<=p.filled+(Number(p.quantityStep)||0)/2)
     return this.#addDecision(p,'SKIPPED','ORDER_NOT_FOUND');
   }
   const terminal=['FILLED','CANCELED','CANCELLED','EXPIRED','REJECTED','FAILED'].includes(String(order?.status).toUpperCase());
   if(!terminal){
    if(!a.unknownLogged){a.unknownLogged=true;this.#event('SCALE_IN_PENDING',{symbol:p.symbol,reason:'ORDER_OUTCOME_UNKNOWN'});this.#save()}
    if(this.now()>=p.deadline){
     const current=await this.#position(vs,p.direction,p.hedge===true);if(current.size>0)await this.#market(p,'ax'+(p.exitTries=(p.exitTries||0)+1));
    }
    return;
   }
   const added=pos(order.executedQty),fill=pos(order.avgPrice);
   if(!added){
    if(String(order.status).toUpperCase()==='FILLED')return;
    return this.#addDecision(p,'SKIPPED','NOT_FILLED');
   }
   if(!fill)return;
   const total=p.filled+added;
   a.fillQty=added;a.fillPrice=fill;a.filledAt=this.now();a.fillMarginUSD=fill*added/p.leverage;a.state='RESIZE';
   p.avg=(p.avg*p.filled+fill*added)/total;p.filled=total;p.size=total;
   p.riskUSD=a.riskAfterUSD=riskAtStop(p.direction,p.avg,p.initialStop,p.takerRate)*total;p.marginUSD=p.avg*total/p.leverage;
   p.steps.push({kind:'ADD',at:a.filledAt,qty:added,avg:p.avg});this.#save();
  }
  const fresh=await this.#position(vs,p.direction,p.hedge===true);
  if(fresh.size<=0){this.#addDecision(p,'FILLED','FLAT_DURING_RESIZE');return this.#finish(p)}
  if(Math.abs(fresh.size-p.filled)>Number(p.quantityStep)/2||this.now()>=p.deadline||a.riskAfterUSD>a.budgetAtAddUSD+1e-8){
   this.#addDecision(p,'FILLED','EXIT_DURING_RESIZE');
   return this.#emergency(p,'SCALE_IN_RESIZE_EXIT');
  }
  if(!(await this.#openOrders(vs)).some(o=>orderId(o)===p.stopOrderId)){
   this.#addDecision(p,'FILLED','NO_WHOLE_POSITION_STOP');
   await this.#emergency(p,'NO_STOP');return;
  }
  for(const [i,id] of p.tpOrderIds.entries()){
   if(!id)continue;
   let old=orderOf(await this.client.getOrder(vs,{orderId:id}));
   if(!['CANCELED','CANCELLED','EXPIRED'].includes(String(old?.status).toUpperCase())){
    if(!pos(old?.executedQty))await this.client.cancelOrder(vs,id);
    old=orderOf(await this.client.getOrder(vs,{orderId:id}));
   }
   if(pos(old?.executedQty)){
    this.#addDecision(p,'FILLED','TARGET_FILLED_DURING_RESIZE');
    return this.#emergency(p,'SCALE_IN_RESIZE_EXIT');
   }
   if(!['CANCELED','CANCELLED','EXPIRED'].includes(String(old?.status).toUpperCase()))return;
   p.tpOrderIds[i]=null;this.#save();
  }
  const after=await this.#position(vs,p.direction,p.hedge===true);
  if(Math.abs(after.size-p.filled)>Number(p.quantityStep)/2){
   this.#addDecision(p,'FILLED','POSITION_CHANGED_DURING_RESIZE');
   return this.#emergency(p,'SCALE_IN_RESIZE_EXIT');
  }
  const s=scalpSplits(p.filled,p.quantityStep,a.minPart);
  p.parts=s.parts;p.targetCount=s.targets;p.merged=s.merged;p.tpTries=[0,0,0];
  this.#addDecision(p,'FILLED');await this.#placeTargets(p);
 }
 async #retireLegacyProfitTargets(p){
  if(p.profitTargetsReady)return true;
  const ids=new Set([...(p.tpOrderIds||[]),...(p.addTargets||[]).flatMap(g=>g.ids)].filter(Boolean).map(String));
  const owned=o=>{
   if(String(o?.type).toUpperCase()!=='TAKE_PROFIT_MARKET'||!orderOnSide(o,{hedge:p.hedge===true,direction:p.direction})||
     o.side&&String(o.side).toUpperCase()!==closeSide(p.direction))return false;
   const cid=String(o.clientOrderId??o.clientOrderID??'');
   return hasOrderId(ids,orderId(o))||cid.startsWith(p.id)&&/^(?:[tu][1-3]\d*|a\d+t[1-3])$/.test(cid.slice(p.id.length));
  };
  const legacy=(await this.#openOrders(p.venueSymbol)).filter(owned);
  for(const order of legacy){
   const id=orderId(order);if(!id)throw err('SCALP_TARGET_CANCEL_PENDING');
   if(!ids.has(id)&&!p.exitIds.includes(id)){p.exitIds.push(id);this.#save()}
   await this.client.cancelOrder(p.venueSymbol,id);
  }
  if(legacy.length&&(await this.#openOrders(p.venueSymbol)).some(owned))throw err('SCALP_TARGET_CANCEL_PENDING');
  p.profitTargetsReady=true;this.#save();return true;
 }
 async #placeTargets(p){
  if(isLadder(p))return; // TRADER_LADDER takes profit on the average itself (#ladderTakeProfit)
  const profitOnly=posNoStop(p,this.config);
  if(profitOnly)await this.#retireLegacyProfitTargets(p);
  const dir=dirOf(p.direction);
  let price=profitOnly?profitLimit(p):null;
  if(profitOnly&&!price)return;
  const minRoe=profitOnly?(p.scaleIn?.count>0?SCALP_SCALE_IN_MIN_ROE_PCT:(this.config.minProfitRoePct??SCALP_MIN_PROFIT_ROE_PCT)):0;
  let triggerFloor=profitOnly?(profitLimit(p,0,{minNetRoePct:minRoe})??price):null;
  const groups=[{parts:p.parts,ids:p.tpOrderIds,tries:p.tpTries,done:p.tpDone},...(p.addTargets||[])];
  for(const g of groups){
   for(const [i,q] of g.parts.entries()){
    if(!(q>0)||g.ids[i]||g.done?.[i]||g.tries[i]>=3)continue;
    const qtyStr=grid(q,p.quantityStep,'DOWN')??String(q);
    if(!(Number(qtyStr)>0))continue;
    const stable=g.key!=null||p.stopLossEnabled===false;
    const tries=++g.tries[i],tag=g.key!=null?`a${g.key}t${i+1}`:(p.scaleIn?.version===1&&p.scaleIn?.fillQty?'u':'t')+(i+1)+(!stable&&tries>1?tries:'');
    const clientOrderId=(p.id+(profitOnly?'p':'')+tag).slice(0,40);
    const buildParams=({stopPrice,limitPrice,type,cid,qty})=>forMode({
     symbol:p.venueSymbol,side:closeSide(p.direction),positionSide:positionSideFor({hedge:p.hedge===true,direction:p.direction}),
     type,quantity:qty,
     ...(stopPrice!=null?{stopPrice,workingType:'MARK_PRICE'}:{}),
     ...(limitPrice!=null?{price:limitPrice}:{}),
     reduceOnly:'true',clientOrderId:cid,
    },p.hedge===true);
    try{
     if(stable){
      const known=await this.client.getOrder(p.venueSymbol,{clientOrderId}).catch(()=>null),st=String(orderOf(known)?.status||'').toUpperCase();
      if(orderId(known)&&!['CANCELED','CANCELLED','EXPIRED','REJECTED','FAILED'].includes(st)){g.ids[i]=orderId(known);this.#save();continue}
     }
     const target=grid(p.targets[i],p.tickSize,towardMode(p.direction))??String(p.targets[i]);
     let stopPrice=profitOnly&&dir*(Number(target)-Number(triggerFloor))<0?triggerFloor:target;
     const tick=pos(p.tickSize)||0,mark=pos(p.mark),orderType=profitOnly?'TAKE_PROFIT':'TAKE_PROFIT_MARKET';
     if(mark&&tick>0&&dir*(Number(stopPrice)-mark)<=0){
      const bumped=grid(mark+dir*tick,p.tickSize,beMode(p.direction));
      if(bumped&&dir*(Number(bumped)-mark)>0)stopPrice=bumped;
     }
     const tpLimitFor=(sp,floor)=>{
      if(!profitOnly)return null;
      const spNum=Number(sp),flNum=Number(floor);
      if(!(spNum>0))return floor??price;
      const buffered=spNum*(1-dir*0.0015);
      const clamped=flNum>0?(dir>0?Math.max(buffered,flNum):Math.min(buffered,flNum)):buffered;
      return grid(clamped,p.tickSize,beMode(p.direction))??floor??price;
     };
     let o;
     try{
      o=await this.client.placeOrder(buildParams({stopPrice,limitPrice:tpLimitFor(stopPrice,triggerFloor),type:orderType,cid:clientOrderId,qty:qtyStr}));
     }catch(e){
      const is110401=e?.code==='VENUE_ERROR_110401'||/\b110401\b/.test(String(e?.message||''));
      if(!is110401)throw e;
      let c=null;
      try{const cmap=await withTimeout(this.contracts(p.symbol),3000);c=cmap?.get?.(p.symbol)||null}catch{}
      if(c?.tickSize&&pos(c.tickSize))p.tickSize=c.tickSize;
      if(c?.quantityStep&&pos(c.quantityStep))p.quantityStep=c.quantityStep;
      const freshMark=pos(await withTimeout(this.priceOf(p.symbol,p.venueSymbol),3000))??pos(await withTimeout(this.markOf(p.venueSymbol),3000))??pos(p.mark);
      if(freshMark)p.mark=freshMark;
      const freshQty=grid(q,p.quantityStep,'DOWN')??qtyStr;
      if(!(Number(freshQty)>0))throw e;
      const freshTick=pos(p.tickSize)||0;
      const freshLimit=profitOnly?profitLimit(p):null;
      if(profitOnly&&freshLimit){price=freshLimit;triggerFloor=profitLimit(p,0,{minNetRoePct:minRoe})??freshLimit}
      const freshTarget=grid(p.targets[i],p.tickSize,towardMode(p.direction))??String(p.targets[i]);
      let retryStop=profitOnly&&triggerFloor&&dir*(Number(freshTarget)-Number(triggerFloor))<0?triggerFloor:freshTarget;
      const retryCid=(p.id+(profitOnly?'p':'')+tag+'r'+tries).slice(0,39);
      let recovered=null,how='';
      const profitFloor=Number(triggerFloor??freshLimit)??p.avg;
      if(profitOnly&&freshLimit&&freshMark&&dir*(freshMark-Number(freshLimit))>=0){
       const limPx=grid(dir>0?Math.max(Number(retryStop),Number(freshLimit)):Math.min(Number(retryStop),Number(freshLimit)),p.tickSize,beMode(p.direction))??retryStop;
       try{recovered=await this.client.placeOrder(buildParams({stopPrice:null,limitPrice:limPx,type:'LIMIT',cid:retryCid,qty:freshQty}));how=`LIMIT@${limPx}`}catch{}
      }
      if(!recovered){
       if(freshMark&&freshTick>0&&dir*(Number(retryStop)-freshMark)<=0){
        const bumped=grid(freshMark+dir*freshTick*2,p.tickSize,beMode(p.direction));
        if(bumped&&dir*(Number(bumped)-freshMark)>0)retryStop=bumped;
       }
       try{
        recovered=await this.client.placeOrder(buildParams({stopPrice:retryStop,limitPrice:tpLimitFor(retryStop,triggerFloor??freshLimit),type:orderType,cid:(retryCid+'a').slice(0,40),qty:freshQty}));
        how=`${orderType}@${retryStop}`;
       }catch(e2){
        if(profitOnly&&dir*(Number(retryStop)-profitFloor)>=0){
         recovered=await this.client.placeOrder(buildParams({stopPrice:null,limitPrice:retryStop,type:'LIMIT',cid:(retryCid+'b').slice(0,40),qty:freshQty}));
         how=`LIMIT@${retryStop}`;
        }else throw e2;
       }
      }
      o=recovered;
      this.#event('TARGET_RECOVERED',{symbol:p.symbol,direction:p.direction,target:i+1,detail:`110401 자동 복구 (${how} · 수량 ${freshQty})`});
     }
     g.ids[i]=orderId(o);
     if(stable&&g.ids[i])this.#save();
    }catch(e){if(e?.code==='HTTP_429')g.tries[i]=Math.max(0,g.tries[i]-1);this.#event('TARGET_FAILED',{symbol:p.symbol,reason:`${i+1}: ${e?.code||e?.message}`})}
   }
  }
 }
 async #market(p,tag,now=null){
  now??=await this.#position(p.venueSymbol,p.direction,p.hedge===true);if(!(now.size>0))return now;
  // Manual first (real account): at most our own size, never the whole lane; our own size unknown -> nothing is sent.
  let qty=now.size;
  if(this.#manualApart()||p.crime){const own=pos(p.size);
   if(!own){this.#event('MANUAL_PROTECT_HOLD',{symbol:p.symbol,direction:p.direction,reason:'OWN_QTY_UNKNOWN'});throw err('OWN_QTY_UNKNOWN')}
   qty=Math.min(now.size,own)}
  const o=await this.#placeMarketClose(p,(p.id+tag).slice(0,40),qty);
  const id=orderId(o);if(id)p.exitIds.push(id);return {...now,size:0,exitAvg:pos(orderOf(o)?.avgPrice)};
 }
 #placeMarketClose(p,clientOrderId,qty,{closeAll=false}={}){
  return this.client.placeOrder(forMode({symbol:p.venueSymbol,side:closeSide(p.direction),positionSide:positionSideFor({hedge:p.hedge===true,direction:p.direction}),
   type:'MARKET',...(closeAll?{closePosition:'true'}:{quantity:String(qty),reduceOnly:'true'}),clientOrderId},p.hedge===true));
 }
 /** User-initiated exit for one tracked scalp position (testnet or opt-in live). */
 async closePosition(id,{sleep,crimeFlip}={}){
  const refuse=(error,status=409)=>({ok:false,error,status});
  const activeMode=this.config.mode==='LIVE'&&this.config.allowLive===true?'LIVE':this.config.mode==='TESTNET'?'TESTNET':null;
  if(!activeMode||this.client?.mode!==activeMode)return refuse(activeMode==='LIVE'?'SCALP_MODE_OFF':'TESTNET_CLOSE_ONLY');
  const p=this.store.open.find(p=>p.id===id&&p.mode===activeMode&&p.status==='OPEN');
  if(!p)return refuse('POSITION_NOT_FOUND',404);
  if(this.reserved.has(p.symbol)||this.reconcilingSymbol===p.symbol||p.marketExit||['PENDING','RESIZE'].includes(p.scaleIn?.state)||p.ladder?.pending||p.ladder?.exit)return refuse('SYMBOL_BUSY');
  this.reserved.add(p.symbol);
  try{
   const mode=await readPositionMode(this.client);
   if(!mode.ok)return refuse(mode.reason,502);
   if(mode.hedge!==(p.hedge===true))return refuse('POSITION_MODE_CHANGED');
   const raw=()=>this.#position(p.venueSymbol,p.direction,p.hedge===true,{strict:true});
   const first=await raw();
   // Manual first (real account): a manual part of the lane stays; only our own part has to go.
   const manualPart=this.#manualApart()&&pos(p.size)?Math.max(0,first.size-p.size):0;
   if(manualPart>(Number(p.quantityStep)||0)/2)p.manualSeen=true;
   const read=async()=>{const r=await raw();return manualPart>0?{...r,size:Math.max(0,+(r.size-manualPart).toFixed(12))}:r};
   const held=manualPart>0?{...first,size:Math.max(0,+(first.size-manualPart).toFixed(12))}:first;
   let fullFlipFill=false;
   if(crimeFlip){
    const order=orderOf(await this.client.getOrder(p.venueSymbol,{clientOrderId:p.id}));
    const current=await raw();
    if(!p.crime||activeMode!=='TESTNET'||p.direction!=='LONG'||first.other>0||
       current.size!==first.size||current.other>0||crimeFlip.at!==this.crimeScanAt||
       order?.status!=='FILLED'||!(p.qty>0)||Number(order.executedQty)!==p.qty||first.size!==p.qty||
       this.#blocked()||crimeFlip.revision!==this.entryRevision||this.now()>=crimeFlip.expiresAt)return refuse('CRIME_FLIP_UNCONFIRMED');
    p.crime.flipAttempted=true;
   }
   let forced=null;
   if(held.other>0)p.otherSideSeen=true;
   if(held.size>0){
    p.manualCloseAttempts=(p.manualCloseAttempts||0)+1;
    const tag='m'+p.manualCloseAttempts;
    this.#save();
    try{await this.#market(p,tag,held);forced='MANUAL'}
    catch{
     const order=await this.client.getOrder(p.venueSymbol,{clientOrderId:(p.id+tag).slice(0,40)}).catch(()=>null);
     const id=orderId(order);
     if(id&&!p.exitIds.includes(id))p.exitIds.push(id);
     if(pos(orderOf(order)?.executedQty))forced='MANUAL';
    }
    if(crimeFlip){
     const order=orderOf(await this.client.getOrder(p.venueSymbol,{clientOrderId:(p.id+tag).slice(0,40)}).catch(()=>null));
     fullFlipFill=order?.status==='FILLED'&&Number(order.executedQty)===p.qty;
     if(fullFlipFill)forced='CRIME_TOP';
    }
    if(!await waitForFlat(read,sleep))return refuse('CLOSE_UNCONFIRMED',502);
   }
   const cleanupPending=await this.#finish(p,forced,{verifyCleanup:true});
   return {ok:true,alreadyFlat:held.size===0,cleanupPending,...(crimeFlip?{fullFlipFill}:{})};
  }catch(error){return refuse(error.code||'CLOSE_FAILED',error.httpStatus||502)}
  finally{this.reserved.delete(p.symbol);this.#save()}
 }
 /** User-initiated exit for one tracked testnet scalp. */
 async closeTestnetPosition(id,opts={}){
  if(this.config.mode!=='TESTNET'||this.client?.mode!=='TESTNET')return {ok:false,error:'TESTNET_CLOSE_ONLY',status:409};
  return this.closePosition(id,opts);
 }
 #recordEarlyTakeProfit(p,response,{alreadyFilled=0,suppressPartialEvent=false}={}){
  const o=orderOf(response),id=orderId(o),filled=Number(o?.executedQty)||0,totalFilled=filled+alreadyFilled;
  if(id&&!p.exitIds.includes(id))p.exitIds.push(id);
  noteExitKind(p,id,p.earlyTakeProfit?.exitKind);
  if(totalFilled>0){
   p.everReduced=true;
   if(p.earlyTakeProfit?.partial){
    p.scaleInPartialTaken=true;
    if(!suppressPartialEvent)this.#event('PARTIAL_TAKE_PROFIT',{symbol:p.symbol,direction:p.direction,qty:totalFilled,left:Math.max(0,p.size-totalFilled),takePct:p.earlyTakeProfit.takePct??50,netRoePct:p.earlyTakeProfit.netRoePct??null,estProfitUSD:p.earlyTakeProfit.estProfitUSD??null});
   }else if(totalFilled>=(p.earlyTakeProfit?.targetQty??p.earlyTakeProfit?.qty??0)-Number(p.quantityStep)/2){
    p.exitReason='EARLY_TAKE_PROFIT';
   }
  }
  if(['FILLED','CANCELED','CANCELLED','EXPIRED','REJECTED','FAILED'].includes(String(o?.status).toUpperCase()))
   delete p.earlyTakeProfit;
  this.#save();
 }
 async #tryEarlyTakeProfit(p,mark){
  if(isLadder(p)||fixedExit(p))return false;
  const now=this.now(),opened=p.openedAt??p.createdAt,profitOnly=posNoStop(p,this.config);
  const delay=profitOnly?0:EARLY_TAKE_PROFIT_MS,retry=profitOnly?PROFIT_ONLY_RETRY_MS:EARLY_EXIT_RETRY_MS;
  const activeMode=this.config.mode==='LIVE'&&this.config.allowLive===true?'LIVE':this.config.mode==='TESTNET'?'TESTNET':null;
  if(!activeMode||!(opened>0)||now-opened<delay||now-(p.earlyTakeProfitAt??0)<retry||!(mark>0&&p.avg>0&&p.size>0))return false;
  const direction=dirOf(p.direction);
  const qty=Number(grid(p.size,p.quantityStep,'DOWN'));
  if(!(qty>0))return false;
  const rawRealizedLoss=profitOnly?Math.max(0,-(num(p.exchangePosition?.realizedPnLUSD)??0)):0;
  // BingX books the entry fee as negative realisedProfit immediately upon opening (already covered by 2*fee in
  // profitLimit/netRoePct). Only treat negative realisedProfit exceeding ~2.5x taker entry fee as a real booked
  // trading loss; otherwise every new position would falsely enter recoveryMode (minNetRoePct=0) and dump at +3% ROE.
  const entryFeeAllowance=(pos(p.filled)??qty)*p.avg*Math.max(p.takerRate||0,SCALP_EXEC_COSTS.takerRate)*2.5;
  const bookedLoss=rawRealizedLoss>entryFeeAllowance?rawRealizedLoss:0;
  const scaledIn=(p.scaleIn?.count||0)>0;
  const initQty=pos(p.scaleIn?.initialQty)??pos(p.initialQty)??pos(p.filled);
  const isDust=profitOnly&&p.everReduced===true&&initQty>0&&p.size<initQty*SCALP_REPEAT_SCALE_IN.dustRatio;
  let limit,orderQty=qty,partial=false,partialTakePct=null,partialRoePct=null,partialProfitUSD=null;
  if(isDust){
   // Auto-clean dust remainder (<5% of initialQty) as soon as breakeven+fees clears so slots stay clean.
   limit=profitLimit(p,bookedLoss/qty,{minNetRoePct:0});
   if(!(Number(limit)>0&&direction*(mark-Number(limit))>=0))return false;
  }else if(profitOnly&&scaledIn){
   const fee=Math.max(p.takerRate||0,SCALP_EXEC_COSTS.takerRate);
   const reserve=(SCALP_EXEC_COSTS.spreadBps+SCALP_EXEC_COSTS.slippageBps)/10000+SCALP_EXEC_COSTS.fundingRate;
   const lev=Math.max(1,Number(p.leverage)||10);
   const grossMove=direction*(mark-p.avg)/p.avg;
   const lossMove=bookedLoss>0?bookedLoss/(qty*p.avg):0;
   const netRoePct=(grossMove-2*fee-reserve-lossMove)*lev*100;
   const staleRotate=(p.scaleIn?.count||0)>=SCALP_STALE_ROTATE_MIN_ADDS&&(now-opened)>=SCALP_STALE_ROTATE_HOURS*3600000;
   if(staleRotate&&netRoePct>=SCALP_STALE_ROTATE_ROE_PCT){
    // Long-held (>=24h) deeply scaled-in (>=3 adds) position: rotate capital out at >= +2.5% Net ROE.
    limit=profitLimit(p,bookedLoss/qty,{minNetRoePct:0});
    if(!(Number(limit)>0&&direction*(mark-Number(limit))>=0))return false;
   }else{
    if(netRoePct>=SCALP_SCALE_IN_MIN_ROE_PCT){
     const prevPeak=Number(p.trailPeakRoePct);
     if(!Number.isFinite(prevPeak)||netRoePct>prevPeak){p.trailPeakRoePct=+netRoePct.toFixed(2);this.#save()}
    }
    // Pillar 4: 40% partial profit lock-in at +8% Net ROE after scale-in, leaving 60% runner for full V-bounce.
    if(!p.scaleInPartialTaken&&netRoePct>=SCALP_SCALE_IN_PARTIAL_ROE_PCT){
     const minPart=pos(p.scaleIn?.minPart)??Number(p.quantityStep);
     const minNotional=Number(p.scaleIn?.minNotional)||0;
     const partQty=Number(grid(qty*SCALP_SCALE_IN_PARTIAL_FRAC,p.quantityStep,'DOWN'));
     const remQty=Number(grid(qty-partQty,p.quantityStep,'DOWN'));
     if(partQty>=minPart&&remQty>=minPart&&partQty*mark>=minNotional&&remQty*mark>=minNotional){
      limit=profitLimit(p,bookedLoss/qty,{minNetRoePct:0});
      if(Number(limit)>0&&direction*(mark-Number(limit))>=0){orderQty=partQty;partial=true;partialTakePct=Math.round(SCALP_SCALE_IN_PARTIAL_FRAC*100);partialRoePct=+netRoePct.toFixed(1);partialProfitUSD=+(direction*(mark-p.avg)*partQty).toFixed(2)}
     }
    }
    if(!partial){
     const peak=Number(p.trailPeakRoePct);
     if(!(Number.isFinite(peak)&&peak>=SCALP_SCALE_IN_MIN_ROE_PCT))return false;
     const baseRatio=SCALP_TRAIL_PULLBACK_RATIO;
     const ratio=peak>=SCALP_HIGH_PROFIT_TRAIL_ROE_PCT?SCALP_HIGH_PROFIT_PULLBACK_RATIO:baseRatio;
     const minBuf=p.scaleInPartialTaken?SCALP_TRAIL_RUNNER_MIN_PULLBACK_ROE:SCALP_TRAIL_MIN_PULLBACK_ROE;
     const pullback=Math.max(minBuf,peak*ratio);
     const trailStopRoe=Math.max(SCALP_SCALE_IN_MIN_ROE_PCT,peak-pullback);
     if(netRoePct>trailStopRoe)return false;
     limit=profitLimit(p,bookedLoss/qty,{minNetRoePct:0});
     if(!(Number(limit)>0&&direction*(mark-Number(limit))>=0))return false;
    }
   }
  }else{
   const fbMin=Number(this.config.earlyFallbackMin??PROFIT_ONLY_EARLY_EXIT_MIN);
   const fallbackElapsed=fbMin>0&&now-opened>=fbMin*60000;
   const minRoe=this.config.minProfitRoePct??SCALP_MIN_PROFIT_ROE_PCT;
   const takeFrac=Number(this.config.partialTakeFrac??SCALP_PARTIAL_TAKE_FRAC);
   if(profitOnly&&minRoe>0&&(p.scaleInPartialTaken||(!fallbackElapsed&&!(bookedLoss>0)))){
    const fee=Math.max(p.takerRate||0,SCALP_EXEC_COSTS.takerRate);
    const reserve=(SCALP_EXEC_COSTS.spreadBps+SCALP_EXEC_COSTS.slippageBps)/10000+SCALP_EXEC_COSTS.fundingRate;
    const lev=Math.max(1,Number(p.leverage)||10);
    const grossMove=direction*(mark-p.avg)/p.avg;
    const lossMove=bookedLoss>0?bookedLoss/(qty*p.avg):0;
    const netRoePct=(grossMove-2*fee-reserve-lossMove)*lev*100;
    const armRoe=Number(this.config.profitProtectArmRoePct??SCALP_PROFIT_PROTECT_ARM_ROE_PCT);
    const floorRoe=Number(this.config.profitProtectFloorRoePct??SCALP_PROFIT_PROTECT_FLOOR_ROE_PCT);
    if(armRoe>0&&armRoe<minRoe&&netRoePct>=armRoe){
     const prevArm=Number(p.profitProtectPeakRoePct);
     if(!Number.isFinite(prevArm)||netRoePct>prevArm){p.profitProtectPeakRoePct=+netRoePct.toFixed(2);this.#save()}
    }
    if(netRoePct>=minRoe){
     const prevPeak=Number(p.trailPeakRoePct);
     if(!Number.isFinite(prevPeak)||netRoePct>prevPeak){p.trailPeakRoePct=+netRoePct.toFixed(2);this.#save()}
    }
    if(!p.scaleInPartialTaken&&netRoePct>=minRoe){
     const minPart=pos(p.scaleIn?.minPart)??Number(p.quantityStep);
     const minNotional=Number(p.scaleIn?.minNotional)||0;
     const takeQty=Number(grid(qty*takeFrac,p.quantityStep,'DOWN'));
     const remQty=Number(grid(qty-takeQty,p.quantityStep,'DOWN'));
     if(takeQty>=minPart&&remQty>=minPart&&takeQty*mark>=minNotional&&remQty*mark>=minNotional){
      limit=profitLimit(p,bookedLoss/qty,{minNetRoePct:0});
      if(Number(limit)>0&&direction*(mark-Number(limit))>=0){orderQty=takeQty;partial=true;partialTakePct=Math.round(takeFrac*100);partialRoePct=+netRoePct.toFixed(1);partialProfitUSD=+(direction*(mark-p.avg)*takeQty).toFixed(2)}
     }
    }
    if(!partial){
     if(p.scaleInPartialTaken){
      const peak=Number(p.trailPeakRoePct);
      // Pillar 4: Tighten runner pullback from 25% -> 18% once peak reaches >= +35% Net ROE.
      const ratio=peak>=SCALP_HIGH_PROFIT_TRAIL_ROE_PCT?SCALP_HIGH_PROFIT_PULLBACK_RATIO:SCALP_TRAIL_PULLBACK_RATIO;
      const pullback=Math.max(SCALP_TRAIL_RUNNER_MIN_PULLBACK_ROE,peak*ratio);
      const trailStopRoe=Math.max(minRoe,peak-pullback);
      if(netRoePct>trailStopRoe)return false;
      limit=profitLimit(p,bookedLoss/qty,{minNetRoePct:0});
      if(!(Number(limit)>0&&direction*(mark-Number(limit))>=0))return false;
     }else if(armRoe>0&&armRoe<minRoe&&Number(p.profitProtectPeakRoePct)>=armRoe&&netRoePct<=floorRoe){
      // Free-roll profit protection: peaked >= +10% Net ROE without reaching +16%, pulled back to <= +2.5% -> lock in net profit.
      limit=profitLimit(p,bookedLoss/qty,{minNetRoePct:0});
      if(!(Number(limit)>0&&direction*(mark-Number(limit))>=0))return false;
     }else{
      limit=profitLimit(p,bookedLoss/qty,{minNetRoePct:minRoe});
      if(!(Number(limit)>0&&direction*(mark-Number(limit))>=0))return false;
     }
    }
   }else{
    const recoveryMode=bookedLoss>0||fallbackElapsed;
    const minNetRoePct=profitOnly&&!recoveryMode?minRoe:0;
    limit=profitLimit(p,bookedLoss/qty,{minNetRoePct});
    if(!(Number(limit)>0&&direction*(mark-Number(limit))>=0))return false;
   }
  }
  const clientOrderId=createHash('sha256').update(`${p.id}|early|${partial?'p':'f'}|${now}`).digest('hex').slice(0,32);
  const meta={qty:orderQty,targetQty:orderQty,partial,...(partial?{takePct:partialTakePct,netRoePct:partialRoePct,estProfitUSD:partialProfitUSD}:{})};
  const side=closeSide(p.direction),posSide=positionSideFor({hedge:p.hedge===true,direction:p.direction});
  let remQty=orderQty,makerFilledTotal=0;
  // Pillar 4: Profit exits try PostOnly maker (0.02%) for ~1.2s first, then cancel & IOC only the unfilled remainder.
  if(profitOnly&&this.config.makerExit!==false&&typeof this.client.getOrder==='function'&&typeof this.client.cancelOrder==='function'){
   const rawMakerPx=makerLimitPrice({side,markPrice:mark,tickSize:p.tickSize});
   const limitNum=Number(limit);
   const safeMakerPx=rawMakerPx>0&&limitNum>0?(direction>0?Math.max(rawMakerPx,limitNum):Math.min(rawMakerPx,limitNum)):rawMakerPx;
   const makerPxStr=safeMakerPx>0?(grid(safeMakerPx,p.tickSize,beMode(p.direction))??String(safeMakerPx)):null;
   if(makerPxStr){
    const makerCid=(clientOrderId.slice(0,31)+'p');
    p.earlyTakeProfit={clientOrderId:makerCid,...meta,exitKind:'MAKER'};p.earlyTakeProfitAt=now;this.#save();
    let makerRes=null,makerRejected=false;
    try{
     makerRes=orderOf(await this.client.placeOrder(forMode({symbol:p.venueSymbol,side,positionSide:posSide,
      type:'LIMIT',timeInForce:'PostOnly',price:makerPxStr,quantity:String(orderQty),reduceOnly:'true',clientOrderId:makerCid},p.hedge===true)));
    }catch(e){
     if(/^(?:VENUE_ERROR_|HTTP_4(?!08)\d\d$)/.test(String(e?.code||''))||/post.?only|gtx|immediately|would match|cross|101415|101400|80014/i.test(String(e?.code||'')+' '+String(e?.message||''))){
      makerRejected=true;delete p.earlyTakeProfit;this.#save();
     }else{
      throw e;
     }
    }
    if(!makerRejected){
     const TERMINAL=new Set(['FILLED','CANCELED','CANCELLED','EXPIRED','REJECTED','FAILED']);
     let latest=makerRes,status=String(latest?.status||'NEW').toUpperCase(),oid=orderId(latest);
     const waitMs=Math.max(0,Number(this.config.makerExitWaitMs??1200));
     const pollMs=Math.max(20,Math.min(300,waitMs||20));
     const deadline=Date.now()+waitMs;
     const readOrder=async()=>{
      const fresh=orderOf(await this.client.getOrder(p.venueSymbol,{clientOrderId:makerCid,...(oid?{orderId:oid}:{})}));
      if(fresh){latest=fresh;status=String(fresh.status||'').toUpperCase()||status;if(!oid&&orderId(fresh))oid=orderId(fresh)}
     };
     while(!TERMINAL.has(status)&&Date.now()<deadline){
      await sleep(Math.min(pollMs,Math.max(0,deadline-Date.now())));
      try{await readOrder()}catch{break}
     }
     if(!TERMINAL.has(status)){
      for(let attempt=0;attempt<3&&!TERMINAL.has(status);attempt++){
       if(attempt===0||attempt===2){try{await this.client.cancelOrder(p.venueSymbol,oid??undefined,{clientOrderId:makerCid})}catch{}}
       if(attempt>0)await sleep(Math.min(200,pollMs));
       try{await readOrder()}catch{}
      }
     }
     if(!TERMINAL.has(status)){
      // State still unconfirmed: leave p.earlyTakeProfit tracking makerCid so next reconcile resolves without double-closing.
      this.#recordEarlyTakeProfit(p,latest);
      return true;
     }
     makerFilledTotal=Math.max(0,num(latest?.executedQty)??0);
     remQty=Number(grid(Math.max(0,Number((orderQty-makerFilledTotal).toPrecision(12))),p.quantityStep,'DOWN'))||0;
     this.#recordEarlyTakeProfit(p,latest,{suppressPartialEvent:remQty>0});
     if(!(remQty>0))return true;
    }
   }
  }
  p.earlyTakeProfit={clientOrderId,...meta,qty:remQty,exitKind:'IOC'};p.earlyTakeProfitAt=now;this.#save();
  const response=await this.client.placeOrder(forMode({symbol:p.venueSymbol,side,
   positionSide:posSide,type:'LIMIT',
   timeInForce:'IOC',price:limit,quantity:String(remQty),reduceOnly:'true',clientOrderId},p.hedge===true));
  this.#recordEarlyTakeProfit(p,response,{alreadyFilled:makerFilledTotal});
  return true;
 }
 // ---- TRADER_LADDER (scalp_ladder.mjs, user 2026-11-24) ----------------------------------------------------------
 /** The first fill is step 1 of the ladder. */
 #ladderOpened(p){
  const L=p.ladder;if(!L||L.filled>0)return;
  L.filled=1;L.lastFill=p.avg;L.avg=p.avg;L.size=p.filled;L.fills=[{step:1,units:L.units[0],qty:p.filled,price:p.avg,at:this.now(),zone:null,boost:0,executionMode:p.executionMode||null,...(this.#testnetFillGapOn()&&pos(p.checkedPrice)?{ref:pos(p.checkedPrice)}:{})}];
  L.state=L.units.length>1?'WATCH':'COMPLETE';
 }
 /** The BingX testnet fill-gap check is on (SCALP_TESTNET_FILL_GAP). */
 #testnetFillGapOn(){
  return this.execMode==='TESTNET'&&this.config.mode==='TESTNET'&&(this.config.venue||'BINGX')==='BINGX';
 }
 /** The worst fill of a testnet ladder past SCALP_TESTNET_FILL_GAP.maxPct from its checked price: {step, pct}, or null. */
 #testnetFillGap(p){
  if(!this.#testnetFillGapOn())return null;
  let worst=null;
  for(const f of p.ladder?.fills||[]){const g=fillGapPct(p.direction,pos(f?.price),pos(f?.ref));if(g!==null&&g>SCALP_TESTNET_FILL_GAP.maxPct&&(!worst||g>worst.pct))worst={step:f.step,pct:g}}
  return worst;
 }
 #ladderTp(p){
  const L=p.ladder;
  return ladderTpPrice({direction:p.direction,avg:p.avg,takerRate:Math.max(Number(p.takerRate)||0,SCALP_EXEC_COSTS.takerRate),tpNetPct:L.tpNetPct,reservePct:L.reservePct??.0004,tickSize:p.tickSize});
 }
 #ladderRules(L){
  return L?.entryRules??this.config.legacyLadderRules??this.config;
 }
 /** The ladder's hold caps (scalp_ladder ladderHoldDeadline): 24 h from the entry, and once every step is filled 8 h from
  * the last fill (L.fills[-1].at; none usable: from the entry), whichever comes first. */
 #ladderHold(p){
  const L=p.ladder,last=Array.isArray(L?.fills)?L.fills.at(-1):null;
  return ladderHoldDeadline({openedAt:p.openedAt??p.createdAt,maxHoldMin:L?.maxHoldMin,fullStepMaxHoldMin:L?.fullStepMaxHoldMin??this.#ladderRules(L).ladderFullStepMaxHoldMin,
   full:Boolean(L)&&L.filled>=L.units.length,lastFillAt:last?.at});
 }
 // The ordinary cap is still enforced before runner management. Return only a known time limit.
 positionHoldUntil(p){
  const L=p?.ladder;
  if(!Array.isArray(L?.units)||!L.units.length)return null;
  const runner=L.runner;
  const runnerAt=runner?.at>0&&runner.maxHoldMin>0?Number(runner.at)+runner.maxHoldMin*60000:Infinity;
  const at=Math.min(this.#ladderHold(p).at,runnerAt);
  return Number.isFinite(at)?at:null;
 }
 /** What the screen and the Telegram notices show: "3/6 단계 · 평단 … · 다음 추매 …". */
 #ladderView(p){
  const L=p.ladder;if(!L)return null;
  const next=L.state==='WATCH'&&L.filled<L.units.length?(L.next??ladderNextAdd({direction:p.direction,lastFill:L.lastFill,spacingPct:L.spacingPct,zones:[...(L.zones?.list||[]),...(L.whaleZones?.list||[])]})):null;
  const hold=this.#ladderHold(p);
  const activeFinalLine=L.filled>=L.units.length&&pos(L.fullStepFinalLineRoePct)?Math.min(Number(L.finalLineRoePct)||Infinity,Number(L.fullStepFinalLineRoePct)):L.finalLineRoePct;
  return {step:L.filled,of:L.units.length,units:[...L.units],avg:pos(p.avg),lastFill:pos(L.lastFill),spacingPct:L.spacingPct,atrPct:L.atrPct??null,
   nextAdd:next?{price:pos(next.level),zone:next.zone&&ladderZoneBoost(L.units,L.filled).boost>0?{tf:next.zone.tf,kind:next.zone.kind??'VOLUME',low:next.zone.low,high:next.zone.high,why:[...(next.zone.why||[])],at:next.zone.at}:null,units:next.zone?ladderZoneBoost(L.units,L.filled).units[L.filled]:L.units[L.filled]}:null,
   plannedAdds:ladderPlannedAdds(p),
   runner:L.runner?{bePrice:pos(L.runner.bePrice),trailPct:L.runner.trailPct??null,peakPrice:pos(L.runner.peakPrice),at:pos(L.runner.at),maxHoldMin:pos(L.runner.maxHoldMin)}:null,
   tpPrice:pos(L.tpPrice)??this.#ladderTp(p),tpNetPct:L.tpNetPct,finalLineRoePct:activeFinalLine,...(pos(L.fullStepFinalLineRoePct)?{fullStepFinalLineRoePct:Number(L.fullStepFinalLineRoePct)}:{}),maxHoldMin:L.maxHoldMin,closeBy:Number.isFinite(hold.at)?hold.at:null,...(hold.fullStepCapped?{closeByFullStep:true}:{}),
   state:L.state,lastReason:L.lastReason??null,...(L.lastReason==='LADDER_ADD_DELAYED'&&pos(L.retryAfterAt)?{addWaitUntil:Number(L.retryAfterAt)}:{}),pending:Boolean(L.pending),unitMarginUSD:L.unitMarginUSD,reserveMarginUSD:L.reserveMarginUSD,reserveRiskUSD:L.reserveRiskUSD,
   // The real-account SHORT cut this ladder was planned with (absent on ladders planned without one, e.g. before 2026-12-08).
   ...(pos(L.sideMult)&&L.sideMult<1?{sideMult:L.sideMult}:{}),
   fills:(L.fills||[]).map(f=>({step:f.step,units:f.units,qty:f.qty,price:f.price,at:f.at,zone:f.zone?{tf:f.zone.tf,kind:f.zone.kind??'VOLUME',why:[...(f.zone.why||[])]}:null,boost:f.boost||0}))};
 }
 /** Strong zones of the ladder's ×2 step: the 4H / 1D volume zones (kind VOLUME, below) and, since 2026-11-25 09:51, the
  * 고래 매물대 on our side (kind WHALE: LONG whale BUY zones, SHORT whale SELL zones; whale_zones.mjs). */
 async #ladderZones(p){
  const [vol,whale]=await Promise.all([this.#ladderVolumeZones(p),this.#ladderWhaleZones(p).catch(()=>[])]);
  return [...vol,...whale];
 }
 /** 고래 매물대 for a ladder (whale_zones.mjs), read again every 15 min (the store's own 30 s / incremental reads below that).
  * Only with at least 80 % of the lookback read (else none: never extrapolated); a failure is none, tried again in 5 min. */
 async #ladderWhaleZones(p){
  const L=p.ladder,now=this.now();
  if(this.config.whaleCvd===false||typeof this.whaleZones!=='function')return [];
  // A full read is kept 15 min; a partial / failed one (retryAt) only until its 5 min retry.
  if(L.whaleZones&&(L.whaleZones.retryAt!=null?L.whaleZones.retryAt>now:now-L.whaleZones.at<WHALE_ZONE_DEFAULTS.storeTtlMs))return L.whaleZones.list||[];
  const lookbackMs=whaleZoneLookbackMs(this.config.whaleZoneHours);
  const {outerMs,deadlineMs}=this.#whaleZoneTimeouts();
  const snap=await withTimeout(Promise.resolve().then(()=>this.whaleZones(p.symbol,{lookbackMs,endMs:now,direction:p.direction,scale:this.config.whaleCvdScale??'auto',maxPages:this.config.whaleZoneMaxPages??WHALE_ZONE_DEFAULTS.maxPages,deadlineMs})),
   outerMs,{ok:false,error:`timeout ${outerMs/1000}s`}).catch(e=>({ok:false,error:String(e?.message||e).slice(0,80)}));
  // The score's own test (whaleSnapshotUsable): >= 80 % of the lookback read and reaching within 60 s of now; a read whose
  // newer pages failed is never used with its old zones (review 2026-11-25).
  const use=whaleSnapshotUsable(snap),enough=use.usable;
  const zr=enough?buildWhaleZones(snap,{price:L.lastFill??p.avg,atrPct:L.atrPct}):null;
  const list=zr?whaleLadderZones(zr,p.direction):[];
  L.whaleZones={at:now,list,coveragePct:snap?.ok?snap.coveragePct:null,code:enough?null:use.code,...(enough?{}:{detail:use.detail,retryAt:now+5*60000})};
  return list;
 }
 /** Strong 4H / 1D zones of this coin (scalp_ladder.mjs strongZones), read again once per 4H candle. */
 async #ladderVolumeZones(p){
  const L=p.ladder,b=Math.floor(this.now()/(4*3600000));
  if(L.zones?.bucket===b||L.zones?.retryAt>this.now())return L.zones.list||[];
  const st={},b4=await this.zoneBookOf(p.symbol,'4h',p.tickSize,st),b1=st.error?null:await this.zoneBookOf(p.symbol,'1d',p.tickSize,st);
  const now=this.now(),rows4h=this.zoneCache.get(p.symbol+'|4h')?.rows||null;
  // Rejections from closed 4H candles only (the cached rows end with the candle still open; review 2026-11-24).
  const list=strongZones({zones4h:b4?b4(now):null,zones1d:b1?b1(now):null,rows4h:Array.isArray(rows4h)?rows4h.filter(r=>Number(r?.[6])<now).slice(-180):null,direction:p.direction});
  // Nothing read: no zones now, read again in 5 minutes (not cached for the candle).
  L.zones={bucket:b4||b1?b:null,at:now,list,...(b4||b1?{}:{retryAt:now+5*60000})};
  return list;
 }
 /** Reconcile step for a TRADER_LADDER position: final line, max hold, take profit on the average, the next add. */
 async #manageLadder(p,{size,mark,row}){
  const L=p.ladder,dir=dirOf(p.direction),step=Number(p.quantityStep)||0;
  let protectedOk=true;
  if(Number(this.config.hardStopRoePct)>0||pos(L.runner?.bePrice))protectedOk=await this.#ensureHardStop(p);
  else if(!await this.#retireStop(p))return;
  if(p.stopSoldAt){delete p.stopSoldAt;return} // it has just gone off (#ensureHardStop): everything is looked at anew at the next check
  if(this.config.pilot)p.pilotStopFault=!protectedOk;
  // A take-profit order whose answer was lost: its outcome first, so its fill is booked before the size is compared
  // (a partial fill was taken as a reduction here and then subtracted again: a phantom late add, review 2026-11-24).
  if(L.exit){await this.#ladderExitCheck(p);if(p.status!=='OPEN')return}
  // Check pre-placed resting exchange TP order before comparing size so a filled partial TP immediately activates the runner.
  if(L.restingTp){const done=await this.#checkLadderRestingTp(p,mark);if(done||p.status!=='OPEN')return;size=Math.min(size,L.size)}
  // Real account, manual first: more on the lane than the ladder booked is the user's, never adopted as a step (the
  // reconcile clamps it to p.size already; this also covers a p.size that followed a lane read after an own exit).
  if(this.#manualApart()&&!L.exit&&size>L.size+step/2){
   const manualQty=+(size-L.size).toFixed(12);
   if(!(p.manualQty>0))this.#event('MANUAL_FIRST',{symbol:p.symbol,direction:p.direction,reason:'MANUAL_ON_LANE',qty:manualQty,detail:`같은 자리에 수동 ${manualQty} — 단타는 자기 수량만 관리`});
   p.manualQty=manualQty;p.manualSeen=true;size=L.size;p.size=L.size;
  }
  // A fill the ledger has not booked (an add answered after we gave up on it, a PostOnly child that rested): booked
  // as the next step, never added again. Less than booked: something else closed part of it, so no more adds.
  // Not while the take-profit outcome is unknown, and not after it filled (a position read that lags is not an add).
  if(!L.exit){
   if(size>L.size+step/2){if(p.exitReason!=='LADDER_TAKE_PROFIT')this.#ladderBook(p,{qty:+(size-L.size).toFixed(12),size,avg:pos(row?.avgPrice),prevAvg:pos(L.avg)??pos(L.lastFill),prevSize:L.size,adopted:true})}
   else if(size<L.size-step/2){
    // Its resting take-profit, whose own answer has not come yet, may have sold it: counted as that order's fill, so the answer does not take it
    // off a second time (guessedAt: until that answer tells the same, no new order). More than that order could sell: something else closed it.
    const rt=L.restingTp,less=+(L.size-size).toFixed(12),byTp=!!rt&&less<=rt.qty-(Number(rt.bookedQty)||0)+step/2;
    L.size=size;p.everReduced=true;
    if(byTp){rt.bookedQty=+((Number(rt.bookedQty)||0)+less).toFixed(12);rt.guessedAt=this.now()}
    else if(L.state==='WATCH'){L.state='STOPPED';L.lastReason='POSITION_CHANGED'}
    this.#save();
   }
  }
  p.riskUSD=ladderHeldRisk(p);
  // The final line runs whatever else is unresolved (review 2026-11-24: it used to wait for the take-profit lookup).
  if(await this.#ladderFinalLine(p,{size,mark,avg:p.avg}))return;
  const lev=Math.max(1,Number(p.leverage)||10),roePct=mark>0&&p.avg>0?dir*(mark-p.avg)/p.avg*lev*100:null;
  // Hold caps: 24 h from the entry; once every step is filled, 8 h from the last fill (#479 counted the 8 h from the entry,
  // so a last step filled after 8 h was closed at once). fullStepCapped only when the 8 h cap is the one that closes it.
  const opened=p.openedAt??p.createdAt,hold=this.#ladderHold(p);
  if(this.now()>=hold.at){
   // Its last fill may have ended the trade: nothing is left to close then.
   if(await this.#cancelLadderRestingTp(p)&&!(L.size>step/2)||p.status!=='OPEN')return;
   // Not known to be gone: tried again for a minute, or it could sell a manual part of the lane once the scalp's own is closed.
   if(L.restingTp&&this.now()<hold.at+60000)return;
   const holdMin=Math.round((this.now()-(Number(opened)||hold.fullStepFrom))/60000);
   const fullStepCapped=hold.fullStepCapped,maxHoldMin=fullStepCapped?hold.fullStepMaxHoldMin:hold.maxHoldMin;
   const full=fullStepCapped?{fullStepCapped:true,sinceLastFillMin:Math.round((this.now()-hold.fullStepFrom)/60000)}:{};
   p.exitReason='LADDER_MAX_HOLD';p.closeMeta={holdMin,maxHoldMin,roePct:roePct===null?null:+roePct.toFixed(1),step:L.filled,of:L.units.length,...full};
   this.#event('LADDER_MAX_HOLD',{symbol:p.symbol,direction:p.direction,holdMin,maxHoldMin,roePct:p.closeMeta.roePct,step:L.filled,of:L.units.length,...full});
   await this.#emergency(p,'LADDER_MAX_HOLD');
   return;
  }
  // The take-profit order's outcome still unknown, or whose sale it was: no new order on this position until it is known.
  if(L.exit||L.restingTp?.guessedAt)return;
  if(L.runner){await this.#ladderRunnerManage(p,mark,size);return}
  if(await this.#ladderTakeProfit(p,mark,size))return;
  if(this.config.venue==='GATEIO'&&!protectedOk)return;
  await this.#ladderAdd(p,mark);
  if(p.status==='OPEN'&&!L.runner&&!L.exit&&!L.pending)await this.#ensureLadderRestingTp(p,mark,L.size);
 }
 /** The final line: -finalLineRoePct % ROE on the position margin (venue average and mark), closed at market. After the
  * last step it is the user's "(나) 마지막 선에서 정리"; before it, the existing emergency line. true when it fired.
  * Also run while an add is pending (review 2026-11-24): that add's PostOnly child is cancelled first so it cannot reopen
  * the position, and the ledger is closed only once the attempt is resolved (#ladderSettle), never before. */
 async #ladderFinalLine(p,{size,mark,avg}){
  const L=p.ladder,lev=Math.max(1,Number(p.leverage)||10),a=pos(avg)??pos(p.avg);
  const roePct=size>0&&mark>0&&a>0?dirOf(p.direction)*(mark-a)/a*lev*100:null;
  const baseLine=Number(L.finalLineRoePct)||Number(this.config.emergencyStopRoePct)||0;
  const fullLine=L.filled>=L.units.length&&pos(L.fullStepFinalLineRoePct)?Number(L.fullStepFinalLineRoePct):0;
  const line=fullLine&&baseLine?Math.min(fullLine,baseLine):fullLine||baseLine;
  if(!(line>0&&roePct!==null&&roePct<=-line))return false;
  if(await this.#cancelLadderRestingTp(p)&&!(L.size>(Number(p.quantityStep)||0)/2)||p.status!=='OPEN')return true;
  const pending=L.pending||null;
  if(pending)await this.#ladderCancelAttempt(p,pending);
  const reason=L.filled>=L.units.length?'LADDER_FINAL_LINE':'EMERGENCY_ROE_STOP';
  p.exitReason=reason;p.closeMeta={roePct:+roePct.toFixed(1),limitPct:line,step:L.filled,of:L.units.length,...(pending?{pendingStep:pending.step}:{})};
  this.#event(reason,{symbol:p.symbol,direction:p.direction,roePct:+roePct.toFixed(1),limitPct:line,step:L.filled,of:L.units.length});
  await this.#emergency(p,reason);
  return true;
 }
 /** Compute partial (20%) vs full TP quantity for a ladder position. */
 #ladderTpSplit(p,size,refPrice){
  const L=p.ladder,fullQty=Number(grid(size,p.quantityStep,'DOWN'));
  if(!(fullQty>0))return {qty:0,isPartial:false,takePct:100};
  if(this.config.ladderPartialTrail===true&&!L.runner){
   const wantPct=Number(this.#ladderRules(L).ladderPartialPct)||50;
   const partQty=Number(grid(fullQty*(wantPct/100),p.quantityStep,'DOWN'));
   const leftQty=Number(grid(Math.max(0,Number((fullQty-partQty).toPrecision(12))),p.quantityStep,'DOWN'));
   const minQ=Number(p.minQty)||0,minNot=Number(p.minNotional)||0;
   if(partQty>0&&leftQty>0&&partQty>=minQ&&leftQty>=minQ&&(partQty*refPrice)>=minNot&&(leftQty*refPrice)>=minNot){
    return {qty:partQty,isPartial:true,takePct:wantPct};
   }
  }
  return {qty:fullQty,isPartial:false,takePct:100};
 }
 /** Check if a pre-placed resting exchange TP order filled (or partially filled) and immediately activate runner / finish. An order that was
  * sent and never answered for (no orderId yet) is asked for by its client id; not there after 15 seconds, it never arrived. */
 async #checkLadderRestingTp(p,mark,answer=null){
  const L=p.ladder,rt=L.restingTp;
  if(!rt||typeof this.client?.getOrder!=='function')return false;
  let o=answer;
  // What was taken for its fill (#manageLadder) and is not told by its answers: something else closed that part, so no more adds. The order is
  // placed anew (renew), so that what the new one sells is counted from nothing; the old count stays, an answer may only have been late.
  const notIts=()=>{delete rt.guessedAt;rt.renew=true;if(L.state==='WATCH'){L.state='STOPPED';L.lastReason='POSITION_CHANGED'}this.#save()};
  const gone=()=>{if(rt.orderId||this.now()-(Number(rt.at)||0)>=RESTING_TP_ARRIVE_MS){if(rt.guessedAt)notIts();delete L.restingTp;this.#save()}};
  if(!o)try{o=orderOf(await this.client.getOrder(p.venueSymbol,{...(rt.orderId?{orderId:rt.orderId}:{}),clientOrderId:rt.clientOrderId}))}
  catch(e){if(orderAbsent(e))gone();return false}
  if(!o){if(!rt.orderId)gone();return false}
  if(!rt.orderId&&orderId(o))rt.orderId=orderId(o);
  const st=String(o.status||'').toUpperCase(),step=Number(p.quantityStep)||0;
  const filled=pos(o.executedQty)??0,booked=Number(rt.bookedQty)||0,delta=Math.max(0,+(filled-booked).toFixed(12));
  const terminal=['FILLED','CANCELED','CANCELLED','EXPIRED','REJECTED','FAILED'].includes(st);
  if(rt.guessedAt&&booked<=filled+step/2)delete rt.guessedAt;
  else if(rt.guessedAt&&(terminal||this.now()-rt.guessedAt>=10000))notIts();
  if(delta>step/2){
   const oid=orderId(o)??rt.orderId;
   if(oid&&!p.exitIds.includes(oid))p.exitIds.push(oid);
   noteExitKind(p,oid,'MAKER');
   L.size=Math.max(0,+(L.size-delta).toFixed(12));
   rt.bookedQty=filled;
   this.#ladderOwnSize(p);
   p.everReduced=true;
   this.#save();
  }
  if(terminal){
   delete L.restingTp;
   this.#save();
   if(filled>step/2){
    const fillPx=pos(o.avgPrice)??rt.price??mark;
    // Taken back for a new average (moved) with only a part of it sold: the trade went on with an add after that, and the price is far below. A runner
    // begun here would be under its own breakeven and sell everything at once. By its quantity: Gate.io's 'finished' with anything sold reads as FILLED.
    if(rt.partial&&L.size>step/2&&!(rt.moved&&filled<Number(rt.qty)-step/2)){
     await this.#activateLadderRunner(p,pos(mark)??fillPx,filled,Number(rt.partialPct)||20,fillPx);
     return true;
    }
    if(L.size<=step/2){
     p.exitReason='LADDER_TAKE_PROFIT';this.#save();
     const nowPos=await this.#position(p.venueSymbol,p.direction,p.hedge===true).catch(()=>null);
     if(!nowPos||!(nowPos.size>0)||this.#ladderOwnGone(p))await this.#finish(p,'LADDER_TAKE_PROFIT');
     return true;
    }
   }
  }
  return false;
 }
 /** Cancel any active resting exchange TP order before modifying TP, taking profit on server, or closing. L.restingTp still there afterwards:
  * not known to be gone (no answer). It is never forgotten then: nothing is sent on top of it, and #finish takes it back again (취소 대기). */
 async #cancelLadderRestingTp(p){
  const L=p.ladder,rt=L.restingTp;let o=null;
  if(!rt)return false;
  if(typeof this.client?.cancelOrder==='function'){
   try{o=orderOf(await this.client.cancelOrder(p.venueSymbol,rt.orderId??undefined,{clientOrderId:rt.clientOrderId}))}catch{}
  }
  return this.#checkLadderRestingTp(p,pos(p.mark)??rt.price,this.#manualApart()&&orderEnded(o)?o:null);
 }
 /** Keep a resting reduceOnly PostOnly TP limit order on the exchange so even a 1ms chart touch fills at maker fee (0.02%). */
 async #ensureLadderRestingTp(p,mark,size){
  if(this.config.ladderRestingTp!==true)return;
  if(typeof this.client?.placeOrder!=='function'||typeof this.client?.getOrder!=='function'||typeof this.client?.cancelOrder!=='function')return;
  const L=p.ladder,dir=dirOf(p.direction),tp=this.#ladderTp(p);
  if(!(tp>0&&size>0))return;
  L.tpPrice=tp;
  const tick=pos(p.tickSize)||0,step=Number(p.quantityStep)||0;
  const live=this.#freshLiveTick(p.symbol);
  const favPx=live?(dir>0?Math.max(mark||0,live.mark||0,live.last||0):Math.min(mark||Infinity,live.mark||Infinity,live.last||Infinity)):mark;
  // Already at or past TP: let #ladderTakeProfit execute immediately rather than resting.
  if(favPx>0&&dir*(favPx-tp)>=0)return;
  let {qty,isPartial,takePct}=this.#ladderTpSplit(p,size,tp);
  if(!(qty>0))return;
  const rt=L.restingTp;
  if(rt&&!rt.renew&&Math.abs(rt.price-tp)<=tick/2&&Math.abs(rt.qty-qty)<=step/2&&rt.partial===isPartial)return;
  if(rt){
   if(Math.abs(rt.price-tp)>tick/2)rt.moved=true;
   const filled=await this.#cancelLadderRestingTp(p);
   if(filled||p.status!=='OPEN'||L.runner||L.restingTp)return;
   // What it still filled on its way out is sold: the new one is for what is left.
   ({qty,isPartial,takePct}=this.#ladderTpSplit(p,Math.min(size,L.size),tp));
   if(!(qty>0))return;
  }
  const n=L.restingTpSeq=(L.restingTpSeq||0)+1,cid=(p.id+'lt'+n).slice(0,40);
  const side=closeSide(p.direction),posSide=positionSideFor({hedge:p.hedge===true,direction:p.direction});
  const tpStr=grid(tp,p.tickSize,beMode(p.direction))??String(tp);
  // On file before it is sent: an answer that never comes leaves an order to ask for, not a second one beside it.
  L.restingTp={orderId:null,clientOrderId:cid,price:Number(tpStr),qty,partial:isPartial,partialPct:takePct,bookedQty:0,at:this.now()};this.#save();
  try{
   const res=orderOf(await this.client.placeOrder(forMode({symbol:p.venueSymbol,side,positionSide:posSide,
    type:'LIMIT',timeInForce:'PostOnly',price:tpStr,quantity:String(qty),reduceOnly:'true',clientOrderId:cid},p.hedge===true)));
   const st=String(res?.status||'NEW').toUpperCase(),oid=orderId(res);
   if(st==='FILLED'){
    delete L.restingTp;
    const fQty=pos(res?.executedQty)??qty,fPx=pos(res?.avgPrice)??tp;
    if(oid&&!p.exitIds.includes(oid))p.exitIds.push(oid);
    noteExitKind(p,oid,'MAKER');
    L.size=Math.max(0,+(L.size-fQty).toFixed(12));this.#ladderOwnSize(p);p.everReduced=true;
    if(isPartial&&L.size>step/2)await this.#activateLadderRunner(p,pos(mark)??fPx,fQty,takePct,fPx);
    else if(L.size<=step/2){p.exitReason='LADDER_TAKE_PROFIT';this.#save();await this.#finish(p,'LADDER_TAKE_PROFIT')}
    return;
   }
   if(['CANCELED','CANCELLED','EXPIRED','REJECTED','FAILED'].includes(st))delete L.restingTp;
   else if(oid)L.restingTp.orderId=oid;
   this.#save();
  }catch(e){
   // Refused: nothing was placed. Anything else (no answer, HTTP 5xx) stays on file and is asked for at the next check.
   if(venueRefused(e)&&L.restingTp?.clientOrderId===cid){delete L.restingTp;this.#save()}
  }
 }
 /** Whole position (or 20%/50% partial TP1 when ladderPartialTrail is enabled and splittable) at the average + tpNetPct % net of fees:
  * when makerExit !== false, tries a reduce-only PostOnly limit at/above tp first and falls back to MARKET (when above fee-net
  * breakeven and ladderTpMarketFallback is on) or IOC for the unfilled remainder. */
 async #ladderTakeProfit(p,mark,size){
  const L=p.ladder,dir=dirOf(p.direction),tp=this.#ladderTp(p);
  L.tpPrice=tp;
  const live=this.#freshLiveTick(p.symbol);
  const triggerPx=live?(dir>0?Math.max(mark||0,live.mark||0,live.last||0):Math.min(mark||Infinity,live.mark||Infinity,live.last||Infinity)):mark;
  if(!(tp>0&&triggerPx>0&&dir*(triggerPx-tp)>=0))return false;
  if(L.restingTp){
   const alreadyDone=await this.#cancelLadderRestingTp(p);
   if(alreadyDone||p.status!=='OPEN'||L.runner)return true;
   if(L.restingTp)return true; // not known to be gone: it rests at this very price, so nothing goes on top of it
   size=Math.min(size,L.size);
  }
  const {qty,isPartial,takePct}=this.#ladderTpSplit(p,size,triggerPx);
  if(!(qty>0))return false;
  const n=L.exitTries=(L.exitTries||0)+1,cid=(p.id+'lx'+n).slice(0,40);
  const side=closeSide(p.direction),posSide=positionSideFor({hedge:p.hedge===true,direction:p.direction});
  // First attempt uses exact tp; on unfilled retries (thin alt spread), allow a 1-tick marketable buffer if strictly above fee-net breakeven.
  let limitPrice=tp;
  const tick=pos(p.tickSize);
  const fee=Math.max(p.takerRate||0,SCALP_EXEC_COSTS.takerRate);
  const reserve=Number(L.reservePct)||0;
  const be=p.avg>0?p.avg*(1+dir*(2*fee+reserve)):0;
  if(n>=2&&tick&&be>0){
   const buf=Number(grid(tp-dir*tick,p.tickSize,dir>0?'DOWN':'UP'));
   if(buf>0&&dir*(buf-be)>0)limitPrice=buf;
  }
  let remQty=qty,makerFilledTotal=0;
  // Maker-first profit exit: try PostOnly (0.02% fee) for makerExitWaitMs, then cancel & fallback only for the unfilled remainder.
  if(this.config.makerExit!==false&&typeof this.client.getOrder==='function'&&typeof this.client.cancelOrder==='function'){
   const rawMakerPx=makerLimitPrice({side,markPrice:triggerPx,tickSize:p.tickSize});
   const safeMakerPx=rawMakerPx>0?(dir>0?Math.max(rawMakerPx,tp):Math.min(rawMakerPx,tp)):tp;
   const makerPxStr=safeMakerPx>0?(grid(safeMakerPx,p.tickSize,beMode(p.direction))??String(safeMakerPx)):null;
   if(makerPxStr){
    const makerCid=(cid.slice(0,39)+'p');
    L.exit={clientOrderId:makerCid,qty,price:Number(makerPxStr),at:this.now(),maker:true,partial:isPartial,partialPct:takePct,mark:triggerPx};this.#save();
    let makerRes=null,makerRejected=false;
    try{
     makerRes=orderOf(await this.client.placeOrder(forMode({symbol:p.venueSymbol,side,positionSide:posSide,
      type:'LIMIT',timeInForce:'PostOnly',price:makerPxStr,quantity:String(qty),reduceOnly:'true',clientOrderId:makerCid},p.hedge===true)));
    }catch(e){
     if(e?.code==='HTTP_429'||e?.code==='VENUE_ERROR_109429')this.cooldownUntil=this.now()+60000;
     if(venueRefused(e)||/post.?only|gtx|immediately|would match|cross|101415|101400|80014/i.test(String(e?.code||'')+' '+String(e?.message||''))){
      makerRejected=true;delete L.exit;this.#save();
     }else{
      this.#event('RECONCILE_ERROR',{symbol:p.symbol,reason:e?.code||e?.message});
      return true;
     }
    }
    if(!makerRejected){
     const TERMINAL=new Set(['FILLED','CANCELED','CANCELLED','EXPIRED','REJECTED','FAILED']);
     let latest=makerRes,status=String(latest?.status||'NEW').toUpperCase(),oid=orderId(latest);
     const waitMs=Math.max(0,Number(this.config.makerExitWaitMs??1200));
     const pollMs=Math.max(20,Math.min(250,waitMs||20));
     const deadline=Date.now()+waitMs;
     const readOrder=async()=>{
      const fresh=orderOf(await this.client.getOrder(p.venueSymbol,{clientOrderId:makerCid,...(oid?{orderId:oid}:{})}));
      if(fresh){latest=fresh;status=String(fresh.status||'').toUpperCase()||status;if(!oid&&orderId(fresh))oid=orderId(fresh)}
     };
     while(!TERMINAL.has(status)&&Date.now()<deadline){
      await sleep(Math.min(pollMs,Math.max(0,deadline-Date.now())));
      try{await readOrder()}catch{break}
     }
     if(!TERMINAL.has(status)){
      for(let attempt=0;attempt<3&&!TERMINAL.has(status);attempt++){
       if(attempt===0||attempt===2){try{await this.client.cancelOrder(p.venueSymbol,oid??undefined,{clientOrderId:makerCid})}catch{}}
       if(attempt>0)await sleep(Math.min(200,pollMs));
       try{await readOrder()}catch{}
      }
     }
     if(!TERMINAL.has(status)){
      // State still unconfirmed: leave L.exit tracking makerCid so next reconcile resolves without double-closing.
      return this.#ladderExitResult(p,latest);
     }
     const mid=orderId(latest);
     if(mid&&!p.exitIds.includes(mid))p.exitIds.push(mid);
     noteExitKind(p,mid,'MAKER');
     const makerFilled=pos(latest?.executedQty)??0;
     makerFilledTotal=makerFilled;
     if(makerFilled>0){L.size=Math.max(0,+(L.size-makerFilled).toFixed(12));this.#ladderOwnSize(p)}
     const rawRem=Math.max(0,Number((qty-makerFilled).toPrecision(12)));
     remQty=Number(grid(rawRem,p.quantityStep,'DOWN'))||0;
     if(!(remQty>0)&&!isPartial&&this.config.venue==='GATEIO'&&!(p.manualQty>0)&&rawRem>1e-9&&L.size>1e-9)remQty=L.size;
     delete L.exit;
     if(!(remQty>0)){
      if(isPartial){
       await this.#activateLadderRunner(p,triggerPx,makerFilled,takePct,pos(latest?.avgPrice));
       return true;
      }
      p.exitReason='LADDER_TAKE_PROFIT';
      this.#save();
      const nowPos=await this.#position(p.venueSymbol,p.direction,p.hedge===true).catch(()=>null);
      if(nowPos&&(!(nowPos.size>0)||this.#ladderOwnGone(p)))await this.#finish(p,'LADDER_TAKE_PROFIT');
      return true;
     }
     if(makerFilled>0)p.everReduced=true;
     this.#save();
    }
   }
  }
  const latestTick=this.#freshLiveTick(p.symbol);
  const nowPx=latestTick?(dir>0?Math.max(latestTick.last||0,latestTick.mark||0):Math.min(latestTick.last||Infinity,latestTick.mark||Infinity)):triggerPx;
  const useMarket=this.config.ladderTpMarketFallback===true&&be>0&&nowPx>0&&dir*(nowPx-be)>0;
  L.exit={clientOrderId:cid,qty:remQty,price:useMarket?nowPx:limitPrice,at:this.now(),partial:isPartial,partialPct:takePct,priorFilled:makerFilledTotal,mark:nowPx};this.#save();
  let o;
  try{
   const closeAll=useMarket&&!isPartial&&this.config.venue==='GATEIO'&&!(p.manualQty>0);
   const orderParams=useMarket
    ?{symbol:p.venueSymbol,side,positionSide:posSide,type:'MARKET',...(closeAll?{closePosition:'true'}:{quantity:String(remQty),reduceOnly:'true'}),clientOrderId:cid}
    :{symbol:p.venueSymbol,side,positionSide:posSide,type:'LIMIT',timeInForce:'IOC',price:String(limitPrice),quantity:String(remQty),reduceOnly:'true',clientOrderId:cid};
   o=orderOf(await this.client.placeOrder(forMode(orderParams,p.hedge===true)));
  }catch(e){
   if(e?.code==='HTTP_429'||e?.code==='VENUE_ERROR_109429')this.cooldownUntil=this.now()+60000;
   // A refusal from the venue: nothing was placed. Anything else (no answer): looked up by its id at the next check.
   if(venueRefused(e)){delete L.exit;L.lastReason=e.code;this.#save()}
   else this.#event('RECONCILE_ERROR',{symbol:p.symbol,reason:e?.code||e?.message});
   return true;
  }
  return this.#ladderExitResult(p,o);
 }
 async #ladderExitResult(p,o){
  const L=p.ladder,x=L.exit,step=Number(p.quantityStep)||0,id=orderId(o),filled=pos(o?.executedQty)??0,status=String(o?.status||'').toUpperCase();
  const isPartial=x?.partial===true,totalFilled=(Number(x?.priorFilled)||0)+filled;
  if(id&&!p.exitIds.includes(id))p.exitIds.push(id);
  if(x)noteExitKind(p,id,x.maker?'MAKER':'IOC'); // L.exit is the PostOnly order (maker) or the IOC one, nothing else
  const more=x?.booked&&x.bookedQty==null?0:+(filled-(Number(x?.bookedQty)||0)).toFixed(12);
  if(more>0){L.size=Math.max(0,+(L.size-more).toFixed(12));if(x){x.booked=true;x.bookedQty=filled}if(!isPartial&&filled>=(x?.qty??0)-step/2)p.exitReason='LADDER_TAKE_PROFIT';else p.everReduced=true;this.#ladderOwnSize(p)}
  if(['FILLED','CANCELED','CANCELLED','EXPIRED','REJECTED','FAILED'].includes(status)||filled>=(x?.qty??Infinity)-step/2)delete L.exit;
  this.#save();
  if(isPartial&&!L.exit&&totalFilled>0){
   if(L.size>step/2){
    await this.#activateLadderRunner(p,pos(x?.mark)??pos(o?.avgPrice)??pos(p.avg),totalFilled,Number(x?.partialPct)||50,pos(o?.avgPrice)??pos(x?.mark));
    return true;
   }
   p.exitReason='LADDER_TAKE_PROFIT';
   this.#save();
  }
  if(p.exitReason==='LADDER_TAKE_PROFIT'){
   const now=await this.#position(p.venueSymbol,p.direction,p.hedge===true).catch(()=>null);
   if(now&&(!(now.size>0)||this.#ladderOwnGone(p)))await this.#finish(p,'LADDER_TAKE_PROFIT');
  }
  return true;
 }
 /** Activate the post-TP1 runner on the remaining 50%: lock exchange stop at fee-net breakeven and trail by ladderTrailPct. */
 async #activateLadderRunner(p,mark,filledQty,takePct,fillPrice=null){
  const L=p.ladder,dir=dirOf(p.direction),avg=pos(p.avg)??pos(p.entry);
  const fee=Math.max(Number(p.takerRate)||0,SCALP_EXEC_COSTS.takerRate);
  const reserve=Number(L.reservePct)||0;
  const beRaw=avg>0?avg*(1+dir*(2*fee+reserve)):mark;
  const bePrice=Number(grid(beRaw,p.tickSize,beMode(p.direction)))||beRaw;
  const trailPct=Number(this.#ladderRules(L).ladderTrailPct)||0.8;
  const maxHoldMin=Number(this.config.ladderRunnerMaxHoldMin)||120;
  const peakPrice=mark>0?mark:avg;
  const partialPrice=pos(fillPrice)??(peakPrice>0?peakPrice:null);
  const partialNetUSD=avg>0&&partialPrice>0&&filledQty>0?+(filledQty*(dir*(partialPrice-avg)-(avg+partialPrice)*fee)).toFixed(4):null;
  L.runner={at:this.now(),peakPrice,bePrice,trailPct,maxHoldMin,partialQty:filledQty,takePct,partialPrice,partialNetUSD};
  L.state='COMPLETE';
  p.everReduced=true;
  p.size=L.size;
  p.riskUSD=0;
  const lev=Math.max(1,Number(p.leverage)||10);
  const netRoePct=avg>0&&peakPrice>0?+(((dir*(peakPrice-avg)/avg)-(2*fee+reserve))*lev*100).toFixed(1):null;
  const estProfitUSD=avg>0&&peakPrice>0&&filledQty>0?+(filledQty*(dir*(peakPrice-avg)-avg*(2*fee+reserve))).toFixed(2):null;
  this.#event('PARTIAL_TAKE_PROFIT',{symbol:p.symbol,direction:p.direction,takePct,qty:filledQty,left:L.size,bePrice,trailPct,netRoePct,estProfitUSD});
  this.#save();
  if(peakPrice>0&&dir*(peakPrice-bePrice)>0){
   await this.#ensureHardStop(p,{forceReplace:true});
  }
 }
 /** Trail the remaining 50% after partial TP1: update peak, exit at market on trail/breakeven touch or runner max hold. */
 async #ladderRunnerManage(p,mark,size){
  const L=p.ladder,r=L.runner,dir=dirOf(p.direction);
  if(!(r&&mark>0))return;
  const live=this.#freshLiveTick(p.symbol);
  const favPx=live?(dir>0?Math.max(mark,live.mark||0,live.last||0):Math.min(mark,live.mark||Infinity,live.last||Infinity)):mark;
  const advPx=live?(dir>0?Math.min(mark,live.mark||Infinity,live.last||Infinity):Math.max(mark,live.mark||0,live.last||0)):mark;
  if(dir>0?favPx>r.peakPrice:favPx<r.peakPrice){r.peakPrice=favPx;this.#save()}
  const trailRaw=dir>0?r.peakPrice*(1-r.trailPct/100):r.peakPrice*(1+r.trailPct/100);
  const trailStop=dir>0?Math.max(r.bePrice,trailRaw):Math.min(r.bePrice,trailRaw);
  const isTrailHigher=dir>0?trailRaw>r.bePrice:trailRaw<r.bePrice;
  let reason=null;
  if(dir*(advPx-trailStop)<=0)reason=isTrailHigher?'LADDER_RUNNER_TRAIL':'LADDER_RUNNER_BREAKEVEN';
  else if(r.maxHoldMin>0&&this.now()-r.at>=r.maxHoldMin*60000)reason='LADDER_RUNNER_TIME';
  if(!reason)return;
  const lev=Math.max(1,Number(p.leverage)||10);
  const peakRoePct=p.avg>0?+(dir*(r.peakPrice-p.avg)/p.avg*lev*100).toFixed(1):null;
  p.exitReason=reason;
  p.closeMeta={trailStop,peakPrice:r.peakPrice,bePrice:r.bePrice,peakRoePct,step:L.filled,of:L.units.length};
  if(peakRoePct>0)p.peakRoePct=peakRoePct;
  await this.#emergency(p,reason);
 }
 // Manual first with a ladder on the real account (2026-12-01, found when the ladder became the live default): the ladder's
 // own size is what its own fills and exits booked (L.size). After its own take-profit (part or all) with a manual quantity
 // on the same one-way lane, the rest of the lane is the user's: never re-read as the scalp's size, never closed by it.
 /** Manual and scalp kept apart (real account, or ownSizeStops on Gate.io): the scalp manages its own size only. */
 #manualApart(){return this.config.mode==='LIVE'||this.config.ownSizeStops===true}
 #ladderOwnSize(p){if(this.#manualApart()&&isLadder(p)&&p.manualQty>0)p.size=Math.max(0,Number(p.ladder.size)||0)}
 /** LIVE: the ladder's own take-profit has closed its whole own size (whatever is left on the lane is not the scalp's). */
 #ladderOwnGone(p){return this.#manualApart()&&isLadder(p)&&(p.exitReason==='LADDER_TAKE_PROFIT'||p.stopGone===true)&&!p.ladder.exit&&!(Number(p.ladder.size)>(Number(p.quantityStep)||0)/2)}
 /** A take-profit order sent without an answer: its outcome by client id. true = the check may go on. */
 async #ladderExitCheck(p){
  const L=p.ladder,old=this.now()-(L.exit.at||0)>120000;let o=null;
  // Not readable for 2 minutes: forgotten; the position size then tells what is left (a fill shows as a reduction).
  try{o=ladderOrderOf(await this.client.getOrder(p.venueSymbol,{clientOrderId:L.exit.clientOrderId}))}
  catch(e){if(orderAbsent(e)||old){delete L.exit;this.#save();return true}return false}
  if(!o){if(old){delete L.exit;this.#save();return true}return false}
  const st=String(o?.status||'').toUpperCase();
  if(L.exit?.maker&&!['FILLED','CANCELED','CANCELLED','EXPIRED','REJECTED','FAILED'].includes(st)&&typeof this.client.cancelOrder==='function'){
   try{await this.client.cancelOrder(p.venueSymbol,orderId(o)??undefined,{clientOrderId:L.exit.clientOrderId})}catch{}
   try{const fresh=ladderOrderOf(await this.client.getOrder(p.venueSymbol,{clientOrderId:L.exit.clientOrderId}));if(fresh)o=fresh}catch{}
  }
  await this.#ladderExitResult(p,o);
  return p.status==='OPEN'&&!L.exit;
 }
 /** capitalBasis AVAILABLE (the real account, 2026-12-01 "남은 증거금을 실시간으로 계산해서"): the per-coin (maxMarginPct) and
  * total (maxTotalMarginPct) caps checked again at an add, on the available margin read now plus the scalp's own open margin
  * (which that figure already leaves out, so a ladder is never squeezed by its own fills). A shortfall (copy / manual
  * positions or losses took the margin) -> the reason text: the add waits, as an add over 90 % of the free margin does
  * on the testnet. null = fits, and always on the equity basis (the testnet), whose caps stay the ones fixed at entry. */
 #ladderRealtimeCap(p,{funds,used,addMargin}){
  if(this.config.capitalBasis!=='AVAILABLE')return null;
  const read=v=>v==null||v===''?null:num(v),avail=read(funds?.accountAvailable)??read(funds?.available);
  if(!(avail>=0))return 'NO_BALANCE';
  const cap=Number(this.config.balanceCapUSD)>0?Number(this.config.balanceCapUSD):Infinity;
  const openMargin=x=>x.status==='OPEN'&&pos(x.size)&&pos(x.avg)?x.size*x.avg/(x.leverage||1):0;
  const coinCap=Math.min(avail+used,cap)*this.config.maxMarginPct/100;
  if(used+addMargin>coinCap+1e-9)return `종목 $${(used+addMargin).toFixed(2)} > $${coinCap.toFixed(2)} (${this.config.maxMarginPct}%)`;
  const totalCap=Math.min(avail+this.store.open.reduce((t,x)=>t+openMargin(x),0),cap)*this.config.maxTotalMarginPct/100;
  // Every scalp's held margin (a ladder: its reserved budget), this one with the add.
  const held=this.#usedMargin()-ladderHeldMargin(p)+Math.max(Number(p.ladder?.reserveMarginUSD)||0,used+addMargin);
  if(held>totalCap+1e-9)return `전체 $${held.toFixed(2)} > $${totalCap.toFixed(2)} (${this.config.maxTotalMarginPct}%)`;
  return null;
 }
 /** The next ladder add when the price reaches it (from the last fill, or a strong zone before that). One order at a time,
  * saved as pending before it is sent (a restart settles it from the position, never sends it again). */
 async #ladderAdd(p,mark){
  const L=p.ladder,dir=dirOf(p.direction),nowTs=this.now();
  if(L.state!=='WATCH'||L.pending)return;
  if(L.filled>=L.units.length){L.state='COMPLETE';this.#save();return}
  if(L.retryAfterAt&&nowTs<L.retryAfterAt)return;
  {const gap=this.#testnetFillGap(p);if(gap){L.state='STOPPED';L.lastReason='TESTNET_FILL_GAP';L.lastDetail=`${gap.step}단계 체결가가 시세보다 ${gap.pct.toFixed(1)}% 불리`;this.#save();return}}
  // Adds pause while new entries are blocked (switch off, day loss stop, kill switch), as the earlier adds did. Real account
  // (user 2026-12-01 "추매만 테스트넷처럼"): the day-loss stop stops new first entries only, an open ladder keeps adding.
  if(this.#blocked(p.id,{ladderAdd:true}))return;
  // No add before the price is zoneMinFrac of the spacing from the last fill (a nearer zone is never used), so nothing is
  // read before that. The 4H / 1D read shares the scan's paced candle queue: the routine check waits at most 5 s for it
  // and tries again next time (review 2026-11-24: it held the final-line checks of the other positions behind the scan).
  const minLevel=Number(L.lastFill)*(1-dir*Number(L.spacingPct)*TRADER_LADDER.zoneMinFrac/100);
  if(!(mark>0)||!(minLevel>0)||dir*(mark-minLevel)>0)return;
  const zones=await withTimeout(this.#ladderZones(p),5000,null);
  if(!Array.isArray(zones))return;
  const next=ladderNextAdd({direction:p.direction,lastFill:L.lastFill,spacingPct:L.spacingPct,zones});
  L.next=next;
  if(!next||!(mark>0)||dir*(mark-next.level)>0)return;
  const revision=this.entryRevision,vs=p.venueSymbol,hedge=p.hedge===true,cl=this.client,stepQ=Number(p.quantityStep)||0;
  const [funds,fresh,levInfo]=await Promise.all([this.#funds({requireAvailable:true}),this.#position(vs,p.direction,hedge),typeof cl.leverage==='function'?withTimeout(cl.leverage(vs),2500):null]);
  if(!funds){L.lastReason='NO_BALANCE';return}
  if(!fresh.avg||Math.abs(fresh.size-L.size)>stepQ/2){L.lastReason='POSITION_CHANGED';return}
  const price=pos(fresh.mark)??mark;
  if(dir*(price-next.level)>0){L.lastReason='PRICE_OUTSIDE_BAND';return}
  const delayMinStep=Number(this.#ladderRules(L).ladderDelayMinStep??(this.execMode==='LIVE'?3:2));
  if(this.config.ladderDelayAdverse!==false&&L.filled+1>=delayMinStep){
   const [bars5m,ofSnap]=await Promise.all([
    typeof this.candles==='function'?withTimeout(Promise.resolve().then(()=>this.candles(p.symbol,'5m',2)),2000).catch(()=>null):null,
    typeof this.orderflow==='function'?withTimeout(Promise.resolve().then(()=>this.orderflow(p.symbol)),2000).catch(()=>null):null,
   ]);
   const latestBar=Array.isArray(bars5m)&&bars5m.length?bars5m[bars5m.length-1]:null;
   if(L.filled+1>=3)this.#observeFlow(p.symbol,p,L.filled+1,ofSnap);
   const chk=shouldDelayLadderAdd({direction:p.direction,filled:L.filled,bar:latestBar,orderflow:ofSnap,minStep:delayMinStep});
   if(chk.delay){
    L.lastReason='LADDER_ADD_DELAYED';L.lastDetail=chk.detail;L.retryAfterAt=nowTs+(Number(this.config.ladderDelayMs)||5000);
    return;
   }
  }
  // Crime Radar & Catalyst deep-add guard (step 3 & 4 only): TESTNET 'block' defers 60s; LIVE 'observe' records once per step without blocking.
  const cgMode=this.config.crimeGuardMode??'off';
  if(L.filled>=2&&cgMode!=='off'){
   let hit=null;
   if(typeof this.crimeRadarOf==='function'){
    const cg=await this.#crimeGuardCheck(p.symbol,p.direction);
    if(cg?.hit)hit=cg;
   }
   if(!hit&&this.config.catalystGuard!==false&&typeof this.checkCatalyst==='function'){
    const cat=await this.#catalystCheck(p.symbol);
    const head=cat?.headlines?.[0]?.title?` — ${String(cat.headlines[0].title).slice(0,90)}`:'';
    if(p.direction==='SHORT'&&(cat?.kind==='BULLISH'||cat?.kind==='LISTING')){
     hit={reason:'CATALYST_BULLISH_NO_SHORT',detail:`${cat.labelKo||'호재/상장'}${head}`};
    }else if(p.direction==='LONG'&&cat?.kind==='BEARISH'){
     hit={reason:'CATALYST_BEARISH',detail:`${cat.labelKo||'악재'}${head}`};
    }
   }
   if(hit){
    if(cgMode==='block'){L.lastReason=hit.reason;L.lastDetail=hit.detail;L.retryAfterAt=nowTs+60000;return}
    if(L.crimeObservedStep!==L.filled+1){
     L.crimeObservedStep=L.filled+1;
     this.#event('CRIME_ADD_OBSERVE',{symbol:p.symbol,direction:p.direction,step:L.filled+1,reason:hit.reason,detail:hit.detail,score:hit.score??null,topWarning:hit.topWarning===true});
    }
   }
  }
  const index=L.filled,boosted=next.zone?ladderZoneBoost(L.units,index):{units:[...L.units],boost:0},units=boosted.units[index];
  // The per-symbol cap: the margin of the fills so far + this step never goes past it.
  const used=L.fills.reduce((t,f)=>t+f.qty*f.price/p.leverage,0),left=L.capUSD-used;
  let qty=Number(grid(Math.min(units*L.unitMarginUSD,left)*p.leverage/price*(1+1e-9),p.quantityStep,'DOWN'))||0;
  if(qty<L.minQty&&L.minQty*price/p.leverage<=left+1e-9)qty=L.minQty;
  if(!(qty>=L.minQty)){L.state='STOPPED';L.lastReason='MIN_QUANTITY';this.#save();return}
  if(qty*price/p.leverage>funds.available*.9){L.lastReason='RISK_OR_MARGIN_CAP';L.retryAfterAt=nowTs+60000;return}
  // Real-account rails on every add too (2026-12-01, ladder on the real account; all 0 / off on the testnet): the 40 % free
  // account margin, the per-coin and total caps on the available margin read now, the spread. Never shrunk or forced:
  // the add waits 60 s and is checked again (the final line and the venue stop keep running meanwhile).
  {const low=this.#accountMarginLow(funds);if(low){L.lastReason='ACCOUNT_MARGIN_RESERVE';L.lastDetail=low;L.retryAfterAt=nowTs+60000;return}}
  {const why=this.#ladderRealtimeCap(p,{funds,used,addMargin:qty*price/p.leverage});if(why){L.lastReason='RISK_OR_MARGIN_CAP';L.lastDetail=why;L.retryAfterAt=nowTs+60000;return}}
  {const sp=await this.#checkSpread(p.symbol,vs);if(!sp.ok){L.lastReason=sp.reason;L.lastDetail=sp.detail;L.retryAfterAt=nowTs+60000;return}}
  const rawRoom=p.direction==='SHORT'?levInfo?.availableShortVol:levInfo?.availableLongVol;
  const room=typeof rawRoom==='number'||(typeof rawRoom==='string'&&rawRoom.trim()!=='')?num(rawRoom):null;
  if(room!==null&&room>=0&&room<qty){L.lastReason='VENUE_POSITION_LIMIT';L.retryAfterAt=nowTs+60000;return}
  // Rank 121 on: the add waits, like the other rails above, while the book is too thin for it.
  if(p.tail){
   const c=(await this.contracts(p.symbol).catch(()=>null))?.get(p.symbol),side=p.direction==='SHORT'?['SELL','BUY']:['BUY','SELL'];
   // The way out is checked for the whole position after this add.
   const thin=await this.#tailThin(p.symbol,vs,c?.contractSizeBase,[[side[0],qty,this.config.tailAddMaxImpactBps],[side[1],qty+fresh.size,this.config.tailExitMaxImpactBps]]);
   if(thin){L.lastReason='TAIL_BOOK_THIN';L.lastDetail=thin;L.retryAfterAt=nowTs+60000;return}
  }
  let addQuote=null;
  if(this.config.pilot){
   const c=(await this.contracts(p.symbol).catch(()=>null))?.get(p.symbol);
   addQuote=await this.#pilotDepth(p.symbol,vs,p.direction,qty,c?.contractSizeBase,p.tickSize,price,price,this.config.pilot.drift);
   if(addQuote.reason){L.lastReason=addQuote.reason;L.retryAfterAt=this.now()+10000;return}
  }
  const guard=()=>this.#pilotCheck(true)||(addQuote&&this.now()-addQuote.at>3000?'PILOT_DEPTH':null)||this.#blocked(p.id,{ladderAdd:true})||(revision!==this.entryRevision?'NOT_ARMED':null);
  if(guard())return;
  L.attempt=(L.attempt||0)+1;delete L.lastDetail;
  const id=(p.id+'L'+(index+1)+'n'+L.attempt).slice(0,31);
  // maker: a PostOnly child (id 'p') may rest on the book; it is cancelled and confirmed finished before a retry.
  const maker=this.config.makerEntry!==false&&typeof cl.getOrder==='function'&&typeof cl.cancelOrder==='function';
  // Real account (scaleInMarketFallback off, as its CURRENT adds): what the PostOnly leaves is sent as an IOC limit at most
  // scaleInRetrySlippagePct % past the price (rounded toward it), never at market; an unfilled IOC gives the step back
  // through the usual settle (2 min, then tried again). The testnet keeps the market remainder.
  const slipPct=Number(this.config.scaleInRetrySlippagePct)||SCALP_REPEAT_SCALE_IN.retrySlippagePct;
  const iocPrice=addQuote?addQuote.limit:this.execMode==='LIVE'&&this.config.scaleInMarketFallback===false?Number(grid(price*(1+dir*slipPct/100),p.tickSize,awayMode(p.direction)))||null:null;
  L.pending={step:index+1,index,units,plannedUnits:boosted.units,boost:boosted.boost,zone:next.zone,level:next.level,clientOrderId:id,maker,attemptedAt:nowTs,preSize:fresh.size,preAvg:fresh.avg,requestedQty:qty,prevLastFill:L.lastFill,...(this.#testnetFillGapOn()?{refPrice:price}:{}),...(iocPrice?{iocPrice}:{})};
  this.#save();
  try{
   if(maker){
    const exec=await placeMakerThenMarket({client:cl,symbol:vs,side:openSide(p.direction),positionSide:positionSideFor({hedge,direction:p.direction}),
     quantity:qty,quantityStep:p.quantityStep,minQuantity:L.minQty,tickSize:p.tickSize,markPrice:price,hedge,clientOrderId:id,
     waitMs:this.config.ladderMakerWaitMs??this.config.makerWaitMs??5000,pollMs:this.config.makerPollMs??400,beforeSend:guard,
     ...(iocPrice?{fallbackLimitPrice:iocPrice}:{})});
    Object.assign(L.pending,{executionMode:exec.executionMode||'MARKET',reportedQty:pos(exec.filledQty),reportedPrice:pos(exec.avg)});
   }else{
    const o=orderOf(await cl.placeOrder({symbol:vs,side:openSide(p.direction),positionSide:positionSideFor({hedge,direction:p.direction}),
     ...(iocPrice?{type:'LIMIT',timeInForce:'IOC',price:String(iocPrice)}:{type:'MARKET'}),quantity:String(qty),clientOrderId:id},{beforeSend:guard}));
    Object.assign(L.pending,{executionMode:iocPrice?'IOC':'MARKET',reportedQty:pos(o?.executedQty),reportedPrice:pos(o?.avgPrice)});
   }
  }catch(e){
   if(e?.code==='ENTRY_NOT_SENT'){delete L.pending;L.lastReason=e.reason||'ENTRY_NOT_SENT';this.#save();return}
   // Refused by the venue: nothing was placed (a PostOnly part that filled is returned, not thrown, by the helper).
   if(venueRefused(e)){delete L.pending;L.lastReason=e.code;L.retryAfterAt=nowTs+60000;this.#save();return}
   // No answer, HTTP 5xx, PostOnly state unknown: kept pending and settled from the position.
   Object.assign(L.pending,{unknown:e?.code||e?.message||'UNKNOWN',...(e?.makerClientOrderId?{makerClientOrderId:e.makerClientOrderId}:{})});
   this.#event('SCALE_IN_PENDING',{symbol:p.symbol,reason:'ORDER_OUTCOME_UNKNOWN'});this.#save();return;
  }
  this.#save();
  await this.#ladderSettle(p);
 }
 /** A pending add settled from the venue position: added = size now - size before. Nothing added: waits up to 2 minutes,
  * cancelling a PostOnly child that may rest, then gives the step back (tried again 15 s later at the same level). */
 async #ladderSettle(p){
  const L=p.ladder,a=L.pending;if(!a)return;
  if(this.#manualApart()&&typeof this.client?.getOrder==='function')return this.#ladderSettleOwn(p);
  // The resting take-profit may sell while an add is under way: asked before and after the position, so that the add is not counted short by that
  // sale (and the sale not taken off twice). Not known for a minute: what the add bought by its own answer tells what was sold meanwhile. Where that
  // is not known either and only a part of what was ordered is there, ten minutes; then as if nothing had been sold.
  const rt=typeof this.client?.getOrder==='function'?L.restingTp:null,sold=rt?await this.#restingTpSold(p,rt):0;
  const fresh=await this.#position(p.venueSymbol,p.direction,p.hedge===true).catch(()=>null);
  if(!fresh)return;
  const unsure=!!rt&&(sold===null||await this.#restingTpSold(p,rt)!==sold),age=this.now()-(a.attemptedAt||0),stepQ=Number(p.quantityStep)||0;
  if(unsure&&age<60000)return;
  let off=rt?Math.max(0,+((sold??0)-(Number(rt.bookedQty)||0)).toFixed(12)):0;
  if(unsure){
   const bought=pos(a.reportedQty),short=+(a.preSize+(bought??pos(a.requestedQty)??0)-fresh.size).toFixed(12);
   if(bought===null&&short>stepQ/2&&fresh.size>a.preSize+stepQ/2&&age<LADDER_PENDING_MAX_MS)return;
   off=bought===null?0:Math.min(Math.max(0,short),Math.max(0,+(rt.qty-(Number(rt.bookedQty)||0)).toFixed(12)));
  }
  const added=+(fresh.size+off-a.preSize).toFixed(12);
  if(added>stepQ/2){
   // An outcome never read: a PostOnly child may still rest; cancelled so no more of it fills (what still does is a
   // late fill, booked from the position and bounded by this attempt's quantity).
   if(a.unknown)await this.#ladderCancelAttempt(p,a);
   // Real account: more than was ordered came in, so the user opened a position of his own in the same moment. Only the order's part is the ladder's.
   const asked=pos(a.requestedQty),other=this.#manualApart()&&asked&&added>asked+stepQ/2?+(added-(pos(a.reportedQty)??asked)).toFixed(12):0;
   if(other)p.manualSeen=true;
   return this.#ladderBook(p,{qty:+(added-other).toFixed(12),size:+(fresh.size+off-other).toFixed(12),avg:other?null:pos(fresh.avg),prevAvg:pos(a.preAvg),prevSize:a.preSize,pending:a});
  }
  // Any add not yet seen in the position (an answer lost, a restart between sending and booking, a slow position read)
  // is waited for; only after that is the step given back.
  if(age<120000){await this.#ladderCancelAttempt(p,a);return}
  // Given back (and tried again under a new id) only when every order of this attempt is known to be finished
  // (review 2026-11-24): after an outage the old code gave the step back without a cancel, and a PostOnly child still
  // resting filled on top of the retry — two fills for one step, past the per-symbol cap and the reserved budget.
  const done=await this.#ladderAttemptDone(p,a);
  if(!done.ok&&age<LADDER_PENDING_MAX_MS)return;
  delete L.pending;
  if(!done.ok||done.filledQty>stepQ/2){
   // Still not known after 10 minutes, or filled per the venue but not in the position: this ladder adds no more,
   // so no retry can double the step (a late fill is booked from the position).
   L.state='STOPPED';L.lastReason=done.ok?'ORDER_OUTCOME_UNKNOWN':'MAKER_STATE_UNCONFIRMED';
   this.#event('SCALE_IN_PENDING',{symbol:p.symbol,reason:L.lastReason});this.#save();return;
  }
  L.lastReason='NOT_FILLED';L.retryAfterAt=this.now()+15000;
  this.#save();
 }
 /** The real account: a pending add settled by the answers of its own orders alone. What its take-profit or its stop sells meanwhile, or somebody by hand in the same position, does not
  * change what it bought; and it is over only when all of its orders are: one still resting would buy more after that, which was taken for a part by hand and never closed (2026-12-25). */
 async #ladderSettleOwn(p){
  const L=p.ladder,a=L.pending,tol=(Number(p.quantityStep)||0)/2,told=!a.unknown&&pos(a.reportedQty);
  if(!told)await this.#ladderCancelAttempt(p,a);
  const done=await this.#boughtSince(p,a,told?{ok:true,filledQty:told,avgPrice:pos(a.reportedPrice)}:await this.#ladderAttemptDone(p,a),p.goneAt),age=this.now()-(a.attemptedAt||0);
  if(done.ok&&done.filledQty>tol){
   const qty=done.filledQty,had=Number(L.size)||0,fill=pos(done.avgPrice)??pos(a.reportedPrice)??pos(a.level)??p.avg;
   delete p.goneAt;delete p.stopGone;
   return this.#ladderBook(p,{qty,size:+(had+qty).toFixed(12),avg:(p.avg*had+fill*qty)/(had+qty),prevAvg:p.avg,prevSize:had,pending:a,paid:fill});
  }
  // One of its orders cannot be read, or still rests: asked again at every check for as long as that takes. Only their own answers tell what the add bought from what somebody buys by hand
  // meanwhile. Until then the final line is watched and its stop stands; #stuckPass tells after half an hour.
  if(!done.ok){if(age>=LADDER_PENDING_MAX_MS&&!a.told){a.told=true;this.#event('SCALE_IN_PENDING',{symbol:p.symbol,reason:'MAKER_STATE_UNCONFIRMED'});this.#save()}return}
  // Nothing bought: an answer may be late, so the step is given back after two minutes.
  if(age<120000)return;
  delete L.pending;L.lastReason='NOT_FILLED';L.retryAfterAt=this.now()+15000;this.#save();
 }
 /** Real account, an add is under way, and nothing at all is there: twice in a row, and by a read of the coin itself (p.goneAt). All that was its own has been closed by hand or by its stop.
  * That stop is taken down, it would close what is opened by hand next, and only what the add buys after that moment can be its own from then on (#boughtSince). true: gone. */
 async #ladderGoneMeanwhile(p,size){
  if(!this.#manualApart())return false;
  if(!p.goneAt){
   if(size>0){p.zeroSeen=0;return false}
   if((p.zeroSeen=(p.zeroSeen||0)+1)<2)return false;
   const now=await this.#position(p.venueSymbol,p.direction,p.hedge===true,{strict:true}).catch(()=>null);
   if(!now||now.size>0){p.zeroSeen=now?0:1;return false}
   p.goneAt=this.now();this.#stopsSpent(p);p.stopGone=true;p.ladder.size=0;p.ladder.state='STOPPED';p.ladder.lastReason='POSITION_CHANGED';this.#save(); // no more adds after that
  }
  if(this.#liveStopIds(p).length||p.lostStops?.length){await this.#dropOwnStops(p);await this.#bookOwnStops(p,0)}
  return true;
 }
 /** What an add has bought (done), when all that the position held was seen to be gone at a moment (at) after it was sent: only what it bought after that is still there, by the times of the
  * account's own trades (two seconds for the clocks). ok false: they do not tell yet. */
 async #boughtSince(p,a,done,at){
  if(!at||!done.ok||!(done.filledQty>0)||typeof this.client.filledSince!=='function')return done;
  const kids=makerChildIds(a.clientOrderId),r=await this.client.filledSince(p.venueSymbol,[a.clientOrderId,a.makerClientOrderId||kids.limit,kids.market],{sentAt:a.attemptedAt,at:at-2000}).catch(()=>null);
  return !r||r.total<done.filledQty-(Number(p.quantityStep)||0)/2?{ok:false}:{ok:true,filledQty:r.qty,avgPrice:r.avgPrice};
 }
 /** What the resting take-profit has sold by its own answer; null: no answer. */
 async #restingTpSold(p,rt){
  try{const o=orderOf(await this.client.getOrder(p.venueSymbol,{...(rt.orderId?{orderId:rt.orderId}:{}),clientOrderId:rt.clientOrderId}));return o?pos(o.executedQty)??0:null}
  catch(e){return orderAbsent(e)?Number(rt.bookedQty)||0:null}
 }
 /** Best effort: the PostOnly child of an add attempt cancelled (a market order cannot rest). */
 async #ladderCancelAttempt(p,a){
  if(a?.maker===false||typeof this.client.cancelOrder!=='function')return;
  const cid=a.makerClientOrderId||makerChildIds(a.clientOrderId).limit;
  try{await this.client.cancelOrder(p.venueSymbol,undefined,{clientOrderId:cid})}catch{}
 }
 /** Is every order of one add attempt finished? {ok, filledQty}. ok false while one still rests (it is cancelled) or
  * cannot be read. Client ids: the attempt's own (a plain market order) and, with the maker entry, its children. */
 async #ladderAttemptDone(p,a){
  const cl=this.client;
  if(typeof cl.getOrder!=='function')return {ok:true,filledQty:0};
  const kids=a.maker===false?[]:[a.makerClientOrderId||makerChildIds(a.clientOrderId).limit,makerChildIds(a.clientOrderId).market];
  let filledQty=0,pricedQty=0,notional=0;
  for(const cid of new Set([a.clientOrderId,...kids])){
   let o;
   try{o=ladderOrderOf(await cl.getOrder(p.venueSymbol,{clientOrderId:cid}))}
   catch(e){if(orderAbsent(e))continue;return {ok:false}}
   if(!o)continue;
   if(!LADDER_TERMINAL.has(String(o.status||'').toUpperCase())){
    if(typeof cl.cancelOrder==='function')try{await cl.cancelOrder(p.venueSymbol,undefined,{clientOrderId:cid})}catch{}
    return {ok:false};
   }
   const qty=pos(o.executedQty)??0,price=pos(o.avgPrice);
   filledQty+=qty;
   if(price){pricedQty+=qty;notional+=qty*price}
  }
  return {ok:true,filledQty,avgPrice:filledQty>0&&filledQty===pricedQty?notional/filledQty:null};
 }
 /** Books one ladder fill (from a pending add, or adopted from the position). */
 #ladderBook(p,{qty,size,avg,prevAvg=null,prevSize=0,pending=null,adopted=false,refreshStop=true,paid=null}){
  const L=p.ladder;
  // The fill price by its own answer (paid), else from the venue average before and after (the order answer's price when that cannot be worked out).
  const price=paid??(avg&&prevAvg&&prevSize>0?(avg*size-prevAvg*prevSize)/qty:avg);
  const fill=pos(price)??pos(pending?.reportedPrice)??avg??p.avg;
  if(pending?.plannedUnits)L.units=[...pending.plannedUnits];
  if(p.manualSeen&&pos(p.avg)&&prevSize>0&&size>0)avg=(p.avg*prevSize+fill*qty)/size; // its own average (see the reconcile)
  L.filled++;L.lastFill=fill;L.size=size;if(avg)L.avg=avg;
  L.fills.push({step:L.filled,units:pending?.units??L.units[L.filled-1]??null,qty,price:fill,at:this.now(),zone:pending?.zone?{tf:pending.zone.tf,kind:pending.zone.kind??'VOLUME',low:pending.zone.low,high:pending.zone.high,why:[...(pending.zone.why||[])],at:pending.zone.at,...(pending.zone.kind==='WHALE'?{netUSD:pending.zone.netUSD??null}:{})}:null,
   boost:pending?.boost||0,executionMode:pending?.executionMode||null,...(adopted?{adopted:true}:{}),...(pos(pending?.refPrice)?{ref:pos(pending.refPrice)}:{})});
  p.filled=+(Number(p.filled||0)+qty).toFixed(12);p.size=size;if(avg)p.avg=avg;p.marginUSD=p.avg*size/p.leverage;
  p.steps.push({kind:'ADD',at:this.now(),qty,avg:p.avg});
  delete L.pending;delete p.laneAvg;if(paid)p.grownAt=this.now();L.lastReason=null;L.retryAfterAt=null;L.next=null;
  L.state=L.state==='WATCH'||L.state==='COMPLETE'?(L.filled>=L.units.length?'COMPLETE':'WATCH'):L.state;
  this.#save();
  const view=this.#ladderView(p);
  this.#event('LADDER_ADD',{symbol:p.symbol,direction:p.direction,step:L.filled,of:L.units.length,units:L.fills.at(-1).units,qty,price:fill,prevAvg,avg:p.avg,left:size,
   zone:L.fills.at(-1).zone,boost:L.fills.at(-1).boost,adopted,nextAdd:view?.nextAdd?.price??null,tpPrice:view?.tpPrice??null,finalLineRoePct:L.finalLineRoePct});
  if(refreshStop&&Number(this.config.hardStopRoePct)>0)void this.#ensureHardStop(p,{forceReplace:true}).catch(()=>{});
 }
 async #emergency(p,reason){
  if(!p.marketExit){
   p.marketExit={reason,at:this.now()};
   if(reason==='NO_STOP')this.disarm('NO_PROTECTIVE_STOP');else this.#save();
  }
  await this.#advanceMarketExit(p);
 }
 #marketExitPending(p,reason){
  const x=p.marketExit;
  x.lastReason=reason;
  if(!x.warned){x.warned=true;this.#event('EMERGENCY_CLOSE_FAILED',{symbol:p.symbol,direction:p.direction,reason})}
  this.#save();
 }
 #recordMarketExitOrder(p,order){
  if(!order)return;
  const a=p.marketExit.attempt,id=orderId(order),cid=order.clientOrderId??order.clientOrderID;
  if((a.orderId&&id&&a.orderId!==id)||(cid&&String(cid).toLowerCase()!==a.clientOrderId.toLowerCase())||(order.symbol&&order.symbol!==p.venueSymbol))return;
  if(id){a.orderId=id;if(!p.exitIds.includes(id))p.exitIds.push(id)}
  const status=String(order.status||'').toUpperCase();
  if(status)a.status=status;
  const qty=order.executedQty,filled=qty==null||String(qty).trim()===''?null:num(qty);
  if(filled!==null&&filled>=0)a.filled=Math.max(a.filled??0,filled);
  this.#save();
 }
 /** The add must be terminal before the close is booked or retried. Credit a late fill only from its own order ids. */
 async #resolveMarketExitAdd(p){
  const pending=p.ladder?.pending;if(!pending)return true;
  await this.#ladderCancelAttempt(p,pending);
  if(this.now()-(pending.attemptedAt||0)<(this.execMode==='LIVE'?SCALP_LIVE_EXIT_RETRY.lostMs:120000))return false;
  const x=p.marketExit,done=await this.#boughtSince(p,pending,await this.#ladderAttemptDone(p,pending),this.execMode==='LIVE'?x.flatAt??p.goneAt:null);
  if(!done.ok)return false;
  // Nothing was there once since: what was its own before that is gone.
  if(this.execMode==='LIVE'&&x.flatAt){this.#stopsSpent(p);x.remaining=0}
  if(done.filledQty>0){
   const qty=done.filledQty,oldSize=x.remaining??0;
   const fill=done.avgPrice??pos(pending.reportedPrice)??p.avg;
   x.remaining=+(oldSize+qty).toFixed(12);
   const avg=(p.avg*oldSize+fill*qty)/x.remaining;
   this.#ladderBook(p,{qty,size:x.remaining,avg,prevAvg:p.avg,prevSize:oldSize,pending,refreshStop:false});
  }else{delete p.ladder.pending;this.#save()}
  return true;
 }
 async #advanceMarketExit(p){
  if(this.execMode==='LIVE')return this.#advanceLiveExit(p);
  const x=p.marketExit;
  const read=()=>this.#position(p.venueSymbol,p.direction,p.hedge===true,{strict:true});
  const tolerance=Math.max(Number(p.quantityStep)||0,1e-10)/2;
  try{
   if(!x.attempt){
    const current=await read();
    if(x.remaining==null){
     const ownedOnly=this.#manualApart()||p.crime;
     const booked=pos(p.size);
     if(current.size>0&&(ownedOnly||p.ladder?.pending)&&!booked)return this.#marketExitPending(p,'OWN_QTY_UNKNOWN');
     x.manualFloor=ownedOnly?Math.max(pos(p.manualQty)??0,current.size-(booked??0)):0;
     if(x.manualFloor>tolerance){p.manualSeen=true;p.manualQty=x.manualFloor}
     x.remaining=+(Math.max(0,Math.min(ownedOnly||p.ladder?.pending?(booked??0):current.size,current.size-x.manualFloor))).toFixed(12);
    }
    if(current.size===0){
     if(!p.ladder?.pending)return this.#confirmFlatMarketExit(p);
     if(!await this.#resolveMarketExitAdd(p))return;
     // Resolving an add may reveal a late fill. The strict read must follow the add lookup.
     if((await read()).size===0)return this.#confirmFlatMarketExit(p);
     return this.#marketExitPending(p,'CLOSE_POSITION_MISMATCH');
    }
    delete x.flatSeen;
    const pendingTestnetAdd=p.ladder?.pending&&!x.manualFloor&&this.config.mode==='TESTNET'&&current.size>x.remaining;
    const gateDustSweep=this.config.venue==='GATEIO'&&!(x.manualFloor>0)&&current.size>0&&x.remaining>0&&Math.abs(current.size-x.remaining)<=1e-9;
    if((!(x.remaining>tolerance)&&!gateDustSweep)||(Math.abs(current.size-x.manualFloor-x.remaining)>tolerance&&!pendingTestnetAdd))
     return this.#marketExitPending(p,'CLOSE_POSITION_MISMATCH');
    const seq=p.exitTries=(p.exitTries||0)+1;
    // Testnet: after the venue refused a close of the whole size (STRNUSDT 2026-12-15: VENUE_ERROR_101208 on 151,731
    // contracts), the rest goes out in smaller pieces (x.chunkQty, halved on each refusal by #testnetExitRetry).
    const chunk=this.execMode==='TESTNET'&&Number(x.chunkQty)>0&&Number(x.chunkQty)<x.remaining?Number(x.chunkQty):x.remaining;
    const closeAll=this.config.venue==='GATEIO'&&!(x.manualFloor>0)&&chunk>=x.remaining-1e-12&&current.size<=x.remaining+tolerance;
    x.attempt={clientOrderId:p.id.slice(0,40-('e'+seq).length)+'e'+seq,qty:chunk,at:this.now(),...(closeAll?{closeAll:true}:{})};
    try{this.#save()}catch(e){delete x.attempt;throw e}
    let placed;
    // A refusal by the venue is kept on the attempt (ATUSDT 2026-12-11: VENUE_ERROR_101290): its order never existed, so the
    // lookup below can never find it and the close waited on it for ever.
    this.#exitLog(p,'send',{qty:x.attempt.qty,size:current.size});
    try{placed=await this.#placeMarketClose(p,x.attempt.clientOrderId,x.attempt.qty,{closeAll})}
    catch(e){this.#exitLog(p,'send_failed',{qty:x.attempt.qty,code:e?.code,msg:e?.message});if(venueRefused(e)){x.attempt.refused=String(e.code);this.#save()}throw e}
    this.#recordMarketExitOrder(p,orderOf(placed));
    this.#exitLog(p,'sent',{qty:x.attempt.qty,status:x.attempt.status??null,filled:x.attempt.filled??null,id:Boolean(x.attempt.orderId)});
   }else if(!LADDER_TERMINAL.has(x.attempt.status)||x.attempt.filled==null){
    const a=x.attempt;
    const gone=await this.#marketExitOrderGone(p,a);
    if(gone){
     // Nothing of this attempt can fill any more: two strict flat reads of the coin end the exit, as after a terminal order.
     // With a position still there the close is sent again (#testnetExitRetry).
     if(!await this.#resolveMarketExitAdd(p))return this.#marketExitPending(p,'CLOSE_UNCONFIRMED');
     const current=await read();
     this.#exitLog(p,'gone',{why:gone,qty:a.qty,size:current.size});
     if(current.size===0)return this.#confirmFlatMarketExit(p);
     delete x.flatSeen;
     this.#testnetExitRetry(p,a,current,tolerance);
     return this.#marketExitPending(p,gone);
    }
    // A testnet close order still open long after it was sent (STRNUSDT 2026-12-15: a market close that never finished):
    // asked to cancel once every few minutes; once the venue shows it finished, the remainder goes out with a fresh id below.
    if(this.execMode==='TESTNET'&&a.orderId&&!LADDER_TERMINAL.has(a.status)&&this.now()-(Number(a.at)||0)>=SCALP_TESTNET_EXIT_RETRY.staleMs
     &&this.now()-(Number(a.cancelTriedAt)||0)>=SCALP_TESTNET_EXIT_RETRY.staleMs){
     a.cancelTriedAt=this.now();this.#save();
     this.#exitLog(p,'cancel_stale',{qty:a.qty,status:a.status??null});
     try{await this.client.cancelOrder(p.venueSymbol,a.orderId)}catch(e){this.#exitLog(p,'cancel_failed',{code:e?.code,msg:e?.message});if(rateLimited(e))this.cooldownUntil=this.now()+60000}
    }
   }

   const a=x.attempt;
   if(!LADDER_TERMINAL.has(a.status)){this.#exitLog(p,'wait_order',{qty:a.qty,status:a.status??null,filled:a.filled??null,id:Boolean(a.orderId)});return this.#marketExitPending(p,'CLOSE_UNCONFIRMED')}
   if(!await this.#resolveMarketExitAdd(p)){this.#exitLog(p,'wait_add',{});return this.#marketExitPending(p,'CLOSE_UNCONFIRMED')}
   const current=await read();
   this.#exitLog(p,'done_order',{qty:a.qty,status:a.status,filled:a.filled??null,size:current.size});
   if(current.size===0){
    // A complete reported fill and a flat position corroborate each other. For an inconsistent or incomplete receipt,
    // require a second symbol-specific flat snapshot on the next check before changing the ledger.
    const filledAll=a.filled!=null&&Math.abs(a.filled-x.remaining)<=tolerance&&a.filled<=a.qty+tolerance;
    return filledAll?this.#finishMarketExit(p):this.#confirmFlatMarketExit(p);
   }
   delete x.flatSeen;
   if(a.filled==null||a.filled>a.qty+tolerance||a.status==='FILLED'&&a.filled<a.qty-tolerance)return this.#marketExitPending(p,'CLOSE_UNCONFIRMED');
   const remaining=+(Math.max(0,x.remaining-a.filled)).toFixed(12);
   if(Math.abs(current.size-x.manualFloor-remaining)>tolerance)return this.#marketExitPending(p,'CLOSE_POSITION_MISMATCH');
   if(remaining<=tolerance){
    if(!(x.manualFloor>0)&&current.size>0&&this.config.venue==='GATEIO'){
     // Fractional dust left on Gate.io (e.g. RIVERUSDT 0.5 after partial maker fill + floored close):
     // never mark finished while the lane is non-zero; sweep the remainder with closePosition:'true'.
     x.remaining=p.size=current.size;
     if(p.ladder)p.ladder.size=current.size;
     if(a.filled>0)p.everReduced=true;
     delete x.attempt;
     return this.#marketExitPending(p,'CLOSE_DUST_SWEEP');
    }
    return this.#finishMarketExit(p);
   }

   // Only a terminal order plus the matching position snapshot permits a fresh id for the remainder.
   x.remaining=p.size=remaining;
   if(p.ladder)p.ladder.size=remaining;
   if(a.filled>0)p.everReduced=true;
   // Testnet: a close that ended with less than it asked for (STRNUSDT 2026-12-15: a market close finished with nothing
   // filled, again and again) — the rest goes out in pieces: what did fill, or half of what was asked when nothing did.
   if(this.execMode==='TESTNET'&&a.filled<Number(a.qty)-tolerance){
    const piece=Number(grid(a.filled>tolerance?a.filled:Number(a.qty)/2,p.quantityStep||'0.000001','DOWN'));
    if(piece>0&&piece>=(Number(p.quantityStep)||0)&&!(Number(x.chunkQty)>0&&Number(x.chunkQty)<=piece))x.chunkQty=piece;
   }
   delete x.attempt;
   this.#marketExitPending(p,'CLOSE_UNCONFIRMED');
  }catch(e){
   // A rate limit (109429 / 429) on the testnet: every check of this close waits a minute instead of asking again at once.
   if(this.execMode==='TESTNET'&&rateLimited(e))this.cooldownUntil=this.now()+60000;
   this.#exitLog(p,'error',{code:e?.code,msg:e?.message});
   this.#marketExitPending(p,e?.code||e?.message||'CLOSE_UNCONFIRMED');
  }
 }
 /**
  * The real account's market close, one step at every check. What is left to close is worked out from its own orders alone: what the close itself, its take-profit and its stop on the
  * exchange have sold, by their own answers. The size of the position tells only that nothing is there any more, or less than that: a part by hand in it may change while this goes on, so
  * it does not tell whose is left. One close at a time: one that got no answer is looked up first; one that was turned away, never arrived or filled in part only is followed by the next
  * (SCALP_LIVE_EXIT_RETRY), until all that is its own is closed. (2026-12-25: a close that Gate.io filled in part, or beside which anything in the position changed, was never followed by
  * another, the rest stayed open; and a part by hand was sold for the scalp's own after its stop had gone off.)
  */
 async #advanceLiveExit(p){
  const x=p.marketExit,L=p.ladder,tol=Math.max(Number(p.quantityStep)||0,1e-10)/2,R=SCALP_LIVE_EXIT_RETRY;
  const own=v=>{x.remaining=p.size=Math.max(0,+v.toFixed(12));if(L)L.size=x.remaining;if(x.remaining>tol)x.held=x.remaining},wait=why=>this.#marketExitPending(p,why);
  const over=a=>Boolean(a.gone)||LADDER_TERMINAL.has(a.status)&&a.filled!=null,mixed=()=>p.manualSeen===true||Number(p.manualQty)>tol;
  // The average of the position (laneAvg: the last one at which it was known whose is what) changes only when somebody adds to it. Nothing there once, then something with the same average:
  // that read was wrong. With another one: somebody's new position.
  if(x.laneAvg===undefined)x.laneAvg=pos(p.laneAvg)??(mixed()?null:pos(p.avg));
  const read=async()=>{
   const r=await this.#position(p.venueSymbol,p.direction,p.hedge===true,{strict:true}),same=x.laneAvg!=null&&!otherAverage(r.avg,x.laneAvg);
   if(!(r.size>0))x.flatAt??=this.now();else if(same)delete x.flatAt;
   return {...r,same};
  };
  // An add that was under way is closed as well, once it is known what it bought. What it bought is there from then on, whatever was there before.
  const added=async()=>{if(!await this.#resolveMarketExitAdd(p))return false;delete x.flatAt;x.laneAvg=null;return true};
  // A close that got no answer and is not known: it may have been carried out all the same.
  const unsure=a=>a.gone==='CLOSE_ORDER_NOT_FOUND'&&!a.never;
  // Until the next close goes out its stop is on the exchange, for just what is left: laid again where it was taken down for a close that did not get through, or a part by hand has come to it
  // since. Not if the price has passed it (it would be turned away as well), and not more than once a minute where it is not accepted. Those of before are asked first: one that could not be
  // taken down stands, and is as good as a new one, or has to go before that (#layHardStop).
  const guard=async(a,mark)=>{
   if(!(x.bare||mixed()&&!this.#hardStopQtyOk(p))||unsure(a)||this.now()-(Number(x.stopFailedAt)||0)<60000||!(dirOf(p.direction)*((pos(mark)??pos(p.mark))-this.#hardStopPrice(p))>0))return;
   if(await this.#bookOwnStops(p)===null||!(x.remaining>tol))return;
   const one=()=>this.#liveStopIds(p).length===1&&this.#hardStopQtyOk(p);
   if(!one()&&!await this.#ensureHardStop(p,{forceReplace:true}).catch(()=>false)&&!this.#liveStopIds(p).length)x.stopFailedAt=this.now();
   if(one())delete x.bare;
  };
  try{
   for(let round=0;round<3;round++){
    const a=x.attempt;
    if(a&&!over(a)){
     let gone=null,failed=null;try{gone=await this.#marketExitOrderGone(p,a)}catch(e){failed=e}
     if(gone)a.gone=gone;
     else if(failed||!over(a)){
      // Its answer is awaited. The position is looked at all the same: nothing there once is what tells his next one from its own (flatAt). And a part by hand is there, or has just come: its
      // stop, should it go off now, would close that for a size that may be closed already.
      const now=await read();if(!L?.pending&&(mixed()||now.size>(x.remaining??p.size)+tol))await this.#dropOwnStops(p);
      return wait(failed?.code||failed?.message||'CLOSE_UNCONFIRMED');
     }
    }else if(a&&L?.pending)await read();
    if(x.remaining==null&&!pos(p.size)&&!p.stopGone){if((await read()).size>0)return wait('OWN_QTY_UNKNOWN');return this.#confirmFlatMarketExit(p)}
    if(x.remaining==null)own(Math.min(Number(p.size)||0,isLadder(p)&&Number.isFinite(L.size)?L.size:Infinity));
    if(a&&!a.taken){a.taken=true;if(a.filled>0){own(x.remaining-a.filled);p.everReduced=true}}
    // The last one of its own is sold: its stop is taken down at once, not only when the position is seen to be gone. Left there it would close whatever is opened by hand next.
    if(a&&!(x.remaining>tol)&&!L?.pending)await this.#dropOwnStops(p);
    if(L?.pending&&a&&!await added())return wait('CLOSE_UNCONFIRMED');
    let now=await read();
    if(L?.pending&&!(now.size>0)){if(!await added())return wait('CLOSE_UNCONFIRMED');now=await read()}
    const there=now.size,adding=Boolean(L?.pending);
    if(!(there>0)){
     if(x.remaining>tol){await this.#exitOwnOrders(p);await this.#bookOwnStops(p,0)}
     // All of it told by its own orders, or nothing there twice in a row. A close that never got an answer: #stuckPass settles that (SCALP_STUCK_RULES).
     if(!(x.remaining>tol))return this.#finishMarketExit(p);
     return a&&unsure(a)?wait('CLOSE_UNCONFIRMED'):this.#confirmFlatMarketExit(p);
    }
    delete x.flatSeen;
    // The next one: at once after a part was filled, else with growing pauses; one that got no answer has had half a minute (two where a part by hand is or was: should it arrive after all,
    // the two would close that as well).
    const pausing=()=>Boolean(a)&&(round>1||this.now()-(Number(a.at)||0)<(a.filled>0?0:Math.max(a.gone==='CLOSE_ORDER_NOT_FOUND'?mixed()&&!a.never?R.sharedMs:R.lostMs:0,Math.min(R.maxMs,R.firstMs*2**Math.min(8,Number(x.retries)||0))))),later=pausing();
    if(x.flatAt&&!adding){if(x.laneAvg==null)return wait('CLOSE_POSITION_MISMATCH');own(0);this.#stopsSpent(p)}
    // More than a moment ago, nobody added to it: that read was behind, not more than that.
    if(now.same&&p.ahead>0&&there>x.remaining+tol&&!mixed()){const back=Math.min(p.ahead,there-x.remaining);p.ahead=+(p.ahead-back).toFixed(12);own(x.remaining+back)}
    if(x.remaining>tol){
     // There is a part by hand in it (or just came to it), or the position is not what it was: its own orders are asked first. What they have sold is not known: nothing is closed on a guess
     // then, its stop on the exchange stands meanwhile or has done its work. And beside a part by hand none of them may be left when the close goes out, the stop last: the two together would
     // sell that part. Where one cannot be taken down the close waits; that stop is for just its own then. (Another average than the one known, or none known just after an add: somebody may have added to it.)
     const odd=Math.abs(there-x.remaining-(Number(p.manualQty)||0))>tol;
     if(mixed()||odd){
      const beside=mixed()||odd&&(there>x.remaining+tol||!now.same),guess=odd&&!adding&&beside,before=x.remaining,orders=await this.#exitOwnOrders(p);
      if(guess&&(orders===null||!isLadder(p)))return wait('CLOSE_POSITION_MISMATCH');
      if(beside&&orders!=='over')return wait('OWN_ORDER_STANDS');
      // Unless no close goes out just now, everything is as expected, and it is one for just what is left.
      const stands=later&&!odd&&!unsure(a)&&!p.lostStops?.length&&this.#liveStopIds(p).length===1&&this.#hardStopQtyOk(p);
      if(beside&&!stands)await this.#dropOwnStops(p);
      const stops=await this.#bookOwnStops(p,there,now.same);
      if(beside&&!stands&&(stops===null||this.#liveStopIds(p).length))return wait('OWN_ORDER_STANDS');
      if(guess&&stops===null)return wait('CLOSE_POSITION_MISMATCH');
      if(x.remaining<before-tol)continue; // one of them has sold meanwhile: what is there is read again
      // The last close got no answer and is not known, and what is there is not what was there with it: whose that is nobody can tell from here. (never: not among the account's trades either.)
      if(a&&unsure(a)&&Math.abs(there-x.remaining-(a.others||0))>tol)return wait('CLOSE_POSITION_MISMATCH');
      // Less than its own is there: closed by somebody else. With an add under way what that bought is asked first.
      if(adding&&there<x.remaining-tol){if(!await added())return wait('CLOSE_UNCONFIRMED');continue}
      if(there<x.remaining-tol&&!this.#grownNow(p)){p.ahead=+((Number(p.ahead)||0)+x.remaining-there).toFixed(12);own(there);p.everReduced=true}
     }
    }
    x.laneAvg=now.avg;
    // All of its own is gone, but for what the add under way buys.
    if(adding&&!(x.remaining>tol)){if(!await added())return wait('CLOSE_UNCONFIRMED');continue}
    const others=adding?0:Math.max(0,+(there-x.remaining).toFixed(12));
    if(others>tol){
     // Just after a close the position may still be read as it was before. Seconds later it tells: then it is somebody else's.
     const late=!mixed()&&a?.filled>0&&this.now()-(a.extraAt??=this.now())<R.firstMs;
     if(late&&!(x.remaining>tol))return wait('CLOSE_UNCONFIRMED');
     if(!late){
      if(!(p.manualQty>0))this.#event('MANUAL_FIRST',{symbol:p.symbol,direction:p.direction,reason:'MANUAL_ON_LANE',qty:others,detail:`같은 자리에 수동 ${others} — 단타는 자기 수량만 관리`});
      p.manualQty=others;p.manualSeen=true;
     }
     if(!(x.remaining>tol))return this.#finishMarketExit(p);
    }else if(!adding){
     p.manualQty=0;
     // A fraction of a contract of its own is left over (Gate.io): swept with the whole side.
     if(!(x.remaining>tol)){if(mixed()||x.flatAt)return this.#finishMarketExit(p);own(there)}
    }
    if(a){
     if(later||pausing()){await guard(a,now.mark);return wait(a.gone||'CLOSE_UNCONFIRMED')}
     x.retries=a.filled>0?0:(Number(x.retries)||0)+1;
    }
    const seq=p.exitTries=(p.exitTries||0)+1,closeAll=this.config.venue==='GATEIO'&&!mixed()&&!adding&&Math.abs(there-x.remaining)<=tol;
    x.attempt={clientOrderId:p.id.slice(0,40-('e'+seq).length)+'e'+seq,qty:x.remaining,at:this.now(),...(closeAll?{closeAll:true}:{}),...(others>tol?{others}:{})};
    try{this.#save()}catch(e){if(a)x.attempt=a;else delete x.attempt;throw e}
    let placed;
    try{placed=await this.#placeMarketClose(p,x.attempt.clientOrderId,x.attempt.qty,{closeAll})}
    catch(e){
     if(venueRefused(e)){x.attempt.refused=String(e.code);x.attempt.gone='CLOSE_REFUSED';this.#save();await guard(x.attempt,now.mark)}
     throw e;
    }
    this.#recordMarketExitOrder(p,orderOf(placed));
   }
  }catch(e){wait(e?.code||e?.message||'CLOSE_UNCONFIRMED')}
 }
 /** An add was booked a moment ago by its own answer: the position may still be read as it was before it. */
 #grownNow(p){return this.now()-(Number(p.grownAt)||0)<10000}
 /** q more of its own size sold by one of its own orders, by that order's answer. What the size of the position had told before (p.ahead) is not taken off twice. */
 #ownSold(p,q){
  const x=p.marketExit,L=p.ladder,paid=Math.min(q,Number(p.ahead)||0),left=Math.max(0,+((x?.remaining??L?.size??p.size)-(q-paid)).toFixed(12));
  if(paid)p.ahead=+(p.ahead-paid).toFixed(12);
  p.size=left;if(L)L.size=left;if(x?.remaining!=null)x.remaining=left;p.everReduced=true;
  return left;
 }
 /** Its own take-profit orders that could not be taken back before a market close: taken back again, and what they sold comes off what is left to close, by their own answers.
  * 'over': none left; 'stands': one still rests; null: one cannot be read just now. */
 async #exitOwnOrders(p){
  const L=p.ladder;if(typeof this.client?.getOrder!=='function')return 'over';
  let all='over';
  for(const key of ['restingTp','exit']){
   const r=L?.[key];if(!r)continue;
   let o=null,none=false;
   if(typeof this.client.cancelOrder==='function')try{o=orderOf(await this.client.cancelOrder(p.venueSymbol,r.orderId??undefined,{clientOrderId:r.clientOrderId}))}catch{}
   if(!orderEnded(o))try{o=orderOf(await this.client.getOrder(p.venueSymbol,{...(r.orderId?{orderId:r.orderId}:{}),clientOrderId:r.clientOrderId}));none=!o&&!r.orderId}
   catch(e){if(!orderAbsent(e)){all=null;continue}o=null;none=true}
   if(!o){if(!none||!r.orderId&&this.now()-(Number(r.at)||0)<RESTING_TP_ARRIVE_MS)all=null;else delete L[key];continue}
   const id=orderId(o),filled=pos(o.executedQty)??0,sold=+(filled-(Number(r.bookedQty)||0)).toFixed(12);
   if(id)r.orderId??=id;
   if(id&&filled>0&&!p.exitIds.includes(id)){p.exitIds.push(id);noteExitKind(p,id,key==='exit'&&!r.maker?'IOC':'MAKER')}
   if(sold>0){r.bookedQty=filled;this.#ownSold(p,sold)}
   if(LADDER_TERMINAL.has(String(o.status||'').toUpperCase()))delete L[key];else all&&='stands';
  }
  this.#save();return all;
 }
 /** Its own stops on the exchange that are not known to be over yet. */
 #liveStopIds(p){const over=new Set(p.stopsOver||[]);return [...new Set([p.hardStopOrderId,p.stopOrderId,...(p.stopIds||[])].filter(Boolean).map(String))].filter(id=>!over.has(id))}
 /**
  * Real account: what its own stops on the exchange have sold, by their own answers, taken off its own size (p.size, the ladder's, what a close still has to close). With a part by hand
  * in the same position the size of that says nothing: its stop went off, the position was still there, and what was there was taken for its own and closed (2026-12-25).
  * there: the size of the position just now; same: with the average known, so nobody has added to it. Returns how much that was; null: one cannot be read just now.
  */
 async #bookOwnStops(p,there=null,same=true){
  if(typeof this.client?.getOrder!=='function')return 0;
  await this.#findLostStops(p);
  const x=p.marketExit;let sold=0,known=!p.lostStops?.some(r=>!r.absent);
  for(const id of this.#liveStopIds(p)){
   let o=null;
   try{o=orderOf(await this.client.getOrder(p.venueSymbol,{orderId:id}))}catch(e){if(!orderAbsent(e)){known=false;continue}}
   if(p.stopsOver?.includes(id))continue; // told and taken off meanwhile (a stop is looked at beside the routine check after an add)
   const st=String(o?.status||'').toUpperCase();
   if(o&&!LADDER_TERMINAL.has(st))continue;
   let qty=st==='CANCELED'||st==='CANCELLED'||!o?0:pos(o.executedQty)??0;
   if(st==='FILLED'&&!qty&&!o.fillKnown){
    // It went off, and what its order sold cannot be read. After a minute it is what was missing in the position at the check after the one that found it gone off (the size that one had read
    // may be of just before); nothing missing: it sold nothing, and is laid again. Where somebody may have added to the position that does not tell: all of it then, as it does as a rule.
    const own=Math.max(0,(Number(x?.remaining??p.ladder?.size??p.size)||0)-sold),r=(p.stopUnread??={})[id]??={at:this.now()},age=this.now()-r.at;
    if(r.less==null&&there!==null&&age>=2000)r.less=same?Math.max(0,+(own+(Number(p.manualQty)||0)-there).toFixed(12)):own;
    if(age<60000||r.less==null){known=false;continue}
    qty=Math.min(pos(o.quantity)??pos(p.hardStopQty)??Infinity,own,r.less);
   }
   if(!p.stopsSpent?.includes(id))sold=+(sold+qty).toFixed(12);
   this.#stopIsOver(p,id);
  }
  if(sold>0){
   const left=this.#ownSold(p,sold);if(!(left>(Number(p.quantityStep)||0)/2))p.stopGone=true;
   if(p.ladder?.state==='WATCH'){p.ladder.state='STOPPED';p.ladder.lastReason='POSITION_CHANGED'} // no more adds, as after any part that was closed outside of the ladder
   this.#event('OWN_STOP_FILLED',{symbol:p.symbol,direction:p.direction,qty:sold,left});
  }
  this.#save();
  return known?sold:null;
 }
 /** Nothing was there: what its stops have sold until then is gone with the rest, and is not taken off what an add under way may still buy. */
 #stopsSpent(p){p.stopsSpent=[...new Set([...(p.stopsSpent||[]),...this.#liveStopIds(p)])];delete p.ahead}
 #stopIsOver(p,id){
  (p.stopsOver??=[]).push(id);
  if(p.hardStopOrderId===id){p.hardStopOrderId=null;delete p.hardStopQty}
  if(p.stopOrderId===id)p.stopOrderId=null;
 }
 /** One of its stops cancelled. Gate.io answers with the stop as it ended: cancelled, it is over and has sold nothing. */
 async #cancelStop(p,id){const r=await this.client.cancelOrder(p.venueSymbol,id);if(/^cancell?ed$/i.test(String(r?.finish_as??'')))this.#stopIsOver(p,id)}
 /** Its own stops taken down (best effort). Those not known to be over by the answer are asked (#bookOwnStops), #finish and 취소 대기 take down the rest. */
 async #dropOwnStops(p){
  await this.#findLostStops(p);
  for(const id of this.#liveStopIds(p)){if(p.marketExit)p.marketExit.bare=true;try{await this.#cancelStop(p,id)}catch{}}
 }
 /** Testnet only (user 2026-12-15 "해결해", STRNUSDT: a close refused by a rate limit left the position open for good): an
  * attempt that can no longer fill while the position is still there, as much as the close was for, is dropped so the next
  * check sends the close again with a fresh id. At least retryMs after the attempt, never while rate limited; a refusal
  * other than a rate limit is retried maxRefused times, then the close waits as before. The real account: #advanceLiveExit. */
 #testnetExitRetry(p,a,current,tolerance){
  const x=p.marketExit;
  if(this.execMode!=='TESTNET')return false;
  if(this.cooldownUntil>this.now()){this.#exitLog(p,'retry_wait',{why:'cooldown'});return false}
  if(this.now()-(Number(a.at)||0)<SCALP_TESTNET_EXIT_RETRY.retryMs){this.#exitLog(p,'retry_wait',{why:'minute'});return false}
  if(!(x.remaining>tolerance)||Math.abs(current.size-(x.manualFloor||0)-x.remaining)>tolerance){this.#exitLog(p,'retry_stop',{why:'size_mismatch',size:current.size,remaining:x.remaining});return false}
  const limited=/^(?:HTTP_429|VENUE_ERROR_109429)$/.test(String(a.refused||''));
  if(a.refused&&!limited&&(Number(x.refusedRetries)||0)>=SCALP_TESTNET_EXIT_RETRY.maxRefused){this.#exitLog(p,'retry_stop',{why:'max_refused'});return false}
  if(a.refused&&!limited){
   x.refusedRetries=(Number(x.refusedRetries)||0)+1;
   // A refused close goes out again at half its size; nothing smaller than one quantity step is sent.
   const half=Number(grid((Number(a.qty)||x.remaining)/2,p.quantityStep||'0.000001','DOWN'));
   if(!(half>0)||half<(Number(p.quantityStep)||0))return false;
   x.chunkQty=half;
  }else if(limited&&(Number(x.refusedRetries)||0)>0&&!(Number(x.chunkQty)>0)){
   // The full size was refused before and a rate limit hit after (STRNUSDT: 101208, then 109429): send half next time.
   const half=Number(grid(x.remaining/2,p.quantityStep||'0.000001','DOWN'));
   if(half>0&&half>=(Number(p.quantityStep)||0))x.chunkQty=half;
  }
  x.retries=(Number(x.retries)||0)+1;
  this.#exitLog(p,'retry',{chunk:Number(x.chunkQty)||null,refused:a.refused??null});
  delete x.attempt;this.#save();
  return true;
 }
 /** Testnet only (user 2026-12-15 "기록 남기게 고쳐"): the last steps of a market close, kept on the close itself and shown in
  * the status (unresolved[].exitLog), so a close the venue never takes shows why. */
 #exitLog(p,step,info={}){
  if(this.execMode!=='TESTNET'||!p.marketExit)return;
  const x=p.marketExit,log=x.log||(x.log=[]);
  const e={step,at:this.now()};
  for(const [k,v] of Object.entries(info))if(v!=null&&v!=='')e[k]=k==='msg'?String(v).replace(/[A-Za-z0-9]{24,}/g,'#').slice(0,120):typeof v==='number'||typeof v==='boolean'?v:String(v).slice(0,40);
  // A step seen before with the same details moves to the end and counts up, so a loop stays a few lines.
  const key=v=>JSON.stringify({...v,at:0,n:0}),i=log.findIndex(v=>key(v)===key(e));
  if(i>=0){const [old]=log.splice(i,1);e.n=(Number(old.n)||1)+1}
  log.push(e);if(log.length>16)log.splice(0,log.length-16);
 }
 /** The exit attempt's order read back by its ids (recorded when found). Returns why it can no longer fill, or null:
  * CLOSE_REFUSED — the venue refused it when it was sent and has no such order; CLOSE_ORDER_NOT_FOUND — the venue never
  * acknowledged it and has no such order 2 minutes (real account: half a minute) after it was sent. A failed lookup throws as before. */
 async #marketExitOrderGone(p,a){
  let o=null;
  try{o=ladderOrderOf(await this.client.getOrder(p.venueSymbol,{clientOrderId:a.clientOrderId,...(a.orderId?{orderId:a.orderId}:{}),...(this.execMode==='LIVE'?{since:a.at}:{})}))}
  catch(e){if(!orderAbsent(e)){this.#exitLog(p,'lookup_failed',{code:e?.code,msg:e?.message});throw e}if(e?.neverTraded)a.never=true}
  if(o&&typeof o==='object'&&(orderId(o)||o.status)){this.#recordMarketExitOrder(p,o);this.#exitLog(p,'lookup',{status:a.status??null,filled:a.filled??null,id:Boolean(a.orderId)});return null}
  this.#exitLog(p,'lookup_none',{refused:a.refused??null});
  if(a.refused)return 'CLOSE_REFUSED';
  if(!a.orderId&&this.now()-(Number(a.at??p.marketExit?.at)||0)>=(this.execMode==='LIVE'?SCALP_LIVE_EXIT_RETRY.lostMs:120000))return 'CLOSE_ORDER_NOT_FOUND';
  return null;
 }
 #confirmFlatMarketExit(p){
  if(p.marketExit.flatSeen)return this.#finishMarketExit(p);
  p.marketExit.flatSeen=true;
  this.#marketExitPending(p,'CLOSE_UNCONFIRMED');
 }
 async #finishMarketExit(p){
  p.exitReason=p.marketExit.reason;
  if(p.marketExit.held>0)p.size=p.marketExit.held; // the record keeps the size that was closed last
  if(p.ladder){p.ladder.size=0;this.#ladderOwnSize(p)}
  await this.#finish(p,p.exitReason);
  delete p.marketExit;
  this.#save();
 }
 /** Stop to the entry price after TP1 (backtest: from the next candle on). The new stop goes in
  * first; BingX refusing a second stop (110406) -> swap; nothing placed -> closed at market. */
 async #breakeven(p,mark){
  // Each attempt has its own order ids (a retry 15 s later must not reuse a refused/duplicate id).
  const n=p.beTries=(p.beTries||0)+1;
  const dir=dirOf(p.direction),be=Number(grid(p.avg,p.tickSize,beMode(p.direction)))||p.avg;
  if(!(dir*(be-p.stop)>0)){p.breakevenMoved=true;return}
  // Price already back at the entry (the backtest's next candle would stop out at its open): close now.
  if(mark&&dir*(mark-be)<=0){p.breakevenMoved=true;p.breakevenAt=this.now();return this.#emergency(p,'BREAKEVEN_STOP')}
  const params=this.#stopParams(p,be,'b'+n,beMode(p.direction)),old=p.stopOrderId;
  let placed=null;
  try{placed=orderId(await this.client.placeOrder(params))}
  catch(e){
   if(!/110406/.test(String(e?.code||e?.message))||!old)throw e;
   await this.client.cancelOrder(p.venueSymbol,old);p.stopOrderId=null;
   try{placed=orderId(await this.client.placeOrder({...params,clientOrderId:(p.id+'b2'+n).slice(0,40)}))}
   catch(e2){try{p.stopOrderId=orderId(await this.client.placeOrder(this.#stopParams(p,p.stop,'r'+n)));p.stopIds.push(p.stopOrderId)}catch{await this.#emergency(p,'NO_STOP');return}throw e2}
  }
  p.stopOrderId=placed;p.stopIds.push(placed);p.stop=be;p.breakevenMoved=true;p.breakevenAt=this.now();
  if(old&&old!==placed){try{await this.client.cancelOrder(p.venueSymbol,old)}catch{}}
  this.#event('STOP_TO_BREAKEVEN',{symbol:p.symbol,direction:p.direction,price:be});
 }
 /** 고착 해소 (SCALP_STUCK_RULES): each position in an unresolved state is followed (p.stuck, kept on file so a restart
  * keeps its age, reads and notice); from globalMs on its coin is read every checkEveryMs (#ghostProbe), told once at
  * alertMs, and taken out of the ledger (#clearGhost) right after a flat read that completes the clear rule. */
 async #stuckPass(){
  const rules=this.#stuckRules();
  for(const p of [...this.store.open]){
   if(!this.store.open.includes(p))continue;
   const kind=this.#stuckKind(p);
   if(!kind){if(p.stuck){delete p.stuck;this.#save()}continue}
   if(p.stuck?.kind!==kind){p.stuck={kind,since:this.#stuckSince(p,kind),seenAt:this.now(),checks:0,flatStreak:0};this.#save()}
   const s=p.stuck;
   let probe=null;
   if(this.now()-s.since>=SCALP_STUCK_RULES.globalMs&&this.now()-(Number(s.lastCheckAt)||0)>=rules.checkEveryMs&&!this.reserved.has(p.symbol)&&!(this.cooldownUntil>this.now())){
    this.reconcilingSymbol=p.symbol;
    try{probe=await this.#ghostProbe(p)}finally{this.reconcilingSymbol=null}
    s.lastCheckAt=this.now();s.checks=(Number(s.checks)||0)+1;s.lastResult=probe.result;s.lastDetail=probe.detail??null;
    if(probe.result==='VENUE_FLAT'){s.flatStreak=(Number(s.flatStreak)||0)+1;if(s.flatStreak===1)s.firstFlatAt=s.lastCheckAt;s.lastFlatAt=s.lastCheckAt}
    else{s.flatStreak=0;delete s.firstFlatAt;delete s.lastFlatAt}
    this.#save();
   }
   const age=this.now()-s.since;
   // Told once, after this process has followed it for two checks (a state settled by the next checks is not told). A close of the real account that does not get through: every ten minutes.
   if(age>=SCALP_STUCK_RULES.alertMs&&(!s.alertedAt||this.execMode==='LIVE'&&p.marketExit&&s.lastResult!=='VENUE_FLAT'&&this.now()-s.alertedAt>=600000)&&this.now()-(Number(s.seenAt)||0)>=2*rules.checkEveryMs){
    s.alertedAt=this.now();this.#save();
    this.#event('UNRESOLVED_STUCK',{symbol:p.symbol,direction:p.direction,kind,minutes:Math.round(age/60000),reason:s.lastResult??null,
     detail:p.marketExit?.lastReason??(s.lastDetail==null?null:String(s.lastDetail).slice(0,60)),scope:this.#unresolvedBlocksAll(p)?'ALL':'SYMBOL',
     clearMin:rules.clearMs/60000,confirmations:rules.confirmations,flatStreak:s.flatStreak||0});
   }
   if(probe?.result==='VENUE_FLAT'&&age>=rules.clearMs&&s.flatStreak>=rules.confirmations&&s.lastFlatAt-s.firstFlatAt>=rules.spanMs)await this.#clearGhost(p,kind);
  }
 }
 /** One read of the coin for #stuckPass: its own positions (symbol given) and open orders, both read strictly.
  * VENUE_FLAT — no position on the scalp's side (in hedge mode a row stating the other side is another lane; in one-way mode any
  * amount counts) and no order of the scalp; POSITION_PRESENT / OWN_ORDER_OPEN; POSITION_READ_FAILED / ORDERS_READ_FAILED
  * for a throw, no answer or an answer of another shape. */
 async #ghostProbe(p){
  const vs=p.venueSymbol,code=e=>String(e?.code||e?.message||e).slice(0,60);
  const limited=e=>{if(e?.code==='HTTP_429'||e?.code==='VENUE_ERROR_109429')this.cooldownUntil=this.now()+60000};
  let rows;
  try{rows=venueRows(await this.#readPositions(vs))}catch(e){limited(e);return {result:'POSITION_READ_FAILED',detail:code(e)}}
  if(!rows)return {result:'POSITION_READ_FAILED',detail:'BAD_POSITIONS_RESPONSE'};
  for(const r of rows){
   if(!r||typeof r!=='object'||!r.symbol)return {result:'POSITION_READ_FAILED',detail:'BAD_POSITIONS_RESPONSE'};
   if(r.symbol!==vs)continue;
   const amt=Number(r.positionAmt);
   if(r.positionAmt==null||String(r.positionAmt).trim()===''||!Number.isFinite(amt))return {result:'POSITION_READ_FAILED',detail:'BAD_POSITIONS_RESPONSE'};
   if(amt===0)continue;
   const side=String(r.positionSide||'').toUpperCase();
   if(!(p.hedge===true&&(side==='LONG'||side==='SHORT')&&side!==p.direction))return {result:'POSITION_PRESENT',detail:String(amt)};
  }
  let orders;
  try{orders=openOrderRows(await this.client.openOrders(vs))}catch(e){limited(e);this.#gateReadFailed('orders',vs,e);return {result:'ORDERS_READ_FAILED',detail:code(e)}}
  if(!orders)return {result:'ORDERS_READ_FAILED',detail:'UNEXPECTED_OPEN_ORDERS'};
  const mine=orders.filter(o=>this.#isOwnOrder(p,o)).length;
  return mine?{result:'OWN_ORDER_OPEN',detail:String(mine)}:{result:'VENUE_FLAT'};
 }
 /** An order of this position: one of its recorded ids, or a client id made from its id (BingX keeps it whole; Gate.io
  * keeps 't-' + its last 26 characters, which hold the id's last 12 for every tag the scalp uses). */
 #isOwnOrder(p,o){
  const list=v=>Array.isArray(v)?v:[];
  const ids=[p.entryOrderId,p.stopOrderId,p.hardStopOrderId,...list(p.stopIds),...list(p.exitIds),...list(p.tpOrderIds),...list(p.addTargets).flatMap(g=>list(g?.ids)),
   p.marketExit?.attempt?.orderId,p.unknownOrder?.makerOrderId,p.earlyTakeProfit?.orderId].filter(Boolean);
  if(hasOrderId(ids,orderId(o)))return true;
  const cids=[p.marketExit?.attempt?.clientOrderId,p.unknownOrder?.makerClientOrderId,p.ladder?.pending?.clientOrderId,p.ladder?.pending?.makerClientOrderId,p.ladder?.exit?.clientOrderId,p.earlyTakeProfit?.clientOrderId,p.scaleIn?.clientOrderId].filter(Boolean);
  if(cids.some(c=>sameClientId(o,c)))return true;
  const cid=String(o?.clientOrderId??o?.clientOrderID??''),key=String(p.id||'');
  if(!cid||!key)return false;
  return cid.includes(key)||key.length>=12&&cid.includes(key.slice(-12));
 }
 /** Takes a position the venue no longer holds out of the ledger (STALE_GHOST_CLEARED). Never sends or cancels an order
  * (the reads found none of the scalp's). An entry never booked as filled leaves no trade (as ENTRY_NOT_FILLED); a booked one
  * is closed by #finish: the fills its known orders report, the rest valued at the last venue mark seen (else the average:
  * nothing). The testnet then takes the coin's fund flow (#settle) as its result; the real account keeps the estimate,
  * since a manual trade of that coin in an unknown close window would be mixed in. */
 async #clearGhost(p,kind){
  const s=p.stuck,now=this.now();
  const ghost={kind,since:s.since,clearedAt:now,minutes:Math.round((now-s.since)/60000),checks:s.flatStreak,firstFlatAt:s.firstFlatAt??null,lastFlatAt:s.lastFlatAt??null,
   intendedReason:p.marketExit?.reason??p.exitReason??null,lastReason:p.marketExit?.lastReason??null,lastSeenAt:pos(p.exchangePosition?.at)??null,
   restPrice:pos(p.exchangePosition?.markPrice)??pos(p.mark)??pos(p.avg)??null,settle:this.execMode==='LIVE'?'ESTIMATE_ONLY':'EXCHANGE_INCOME'};
  const booked=pos(p.filled)>0&&pos(p.avg)>0;
  const tell=extra=>this.#event('STALE_GHOST_CLEARED',{symbol:p.symbol,direction:p.direction,kind,minutes:ghost.minutes,checks:ghost.checks,reason:ghost.intendedReason,booked,...extra});
  if(!booked){
   this.store.open=this.store.open.filter(x=>x!==p);this.#save();
   tell({netUSD:null});return;
  }
  // Verified by the reads: no order of a pending add or a market exit is left to wait on.
  if(p.ladder?.pending)delete p.ladder.pending;
  await this.#finish(p,'STALE_GHOST_CLEARED',{ghost});
  this.#save();
  const row=this.store.closed.findLast(x=>x.id===p.id&&x.closeReason==='STALE_GHOST_CLEARED');
  tell({netUSD:row?.netUSD??null,estimate:true});
 }
 /** Routine check: fills, TP1 -> breakeven, time exit, closes, results, the daily loss limit. */
 async reconcile(){
  if(this.reconciling||!this.client)return;this.reconciling=true;this.lastReconcileAt=this.now();
  try{
   // 취소 대기 first: it needs no position read and still runs when that read fails below. Its failure never ends the
   // check (review 2026-12-01: an exception here stopped every position's check below, emergency closes included);
   // told once per distinct reason.
   try{await this.#sweepPendingCancels();this.pendingSweepError=null}
   catch(e){const why=String(e?.code||e?.message||e).slice(0,120);if(this.pendingSweepError!==why){this.pendingSweepError=why;this.#event('RECONCILE_ERROR',{reason:why,stage:'pendingCancels'})}}
   // A pending market close is checked by symbol even when the bulk positions endpoint is unavailable.
   for(const p of [...this.store.open])if(p.marketExit&&!this.reserved.has(p.symbol)&&this.execMode==='TESTNET'&&this.cooldownUntil>this.now())this.#exitLog(p,'skip_cooldown',{});
   for(const p of [...this.store.open])if(p.marketExit&&!this.reserved.has(p.symbol)&&!(this.execMode==='TESTNET'&&this.cooldownUntil>this.now())){
    this.reconcilingSymbol=p.symbol;
    try{await this.#advanceMarketExit(p)}finally{this.reconcilingSymbol=null}
   }
   // 고착 해소: before the account-wide position read, which may fail, so a coin read of its own still runs.
   try{await this.#stuckPass()}
   catch(e){this.#event('RECONCILE_ERROR',{reason:String(e?.code||e?.message||e).slice(0,120),stage:'stuck'})}
   let list=null;
   const hasRecoverableExternal=this.config.mode==='TESTNET'&&this.store.closed.some(x=>x.closeReason==='EXTERNAL'&&!x.realized&&this.now()-(x.closedAt||0)<7*86400000);
   const previousFault=this.gateSyncFault,failures=previousFault?.failures;
   if(this.store.open.length||hasRecoverableExternal||previousFault){
    try{
     const rawList=await this.#readPositions();
     list=venueRows(rawList);
     if(!list){this.#event('RECONCILE_ERROR',{reason:'BAD_POSITIONS_RESPONSE'});return}
    }catch(e){
     const limited=e?.code==='HTTP_429'||e?.code==='VENUE_ERROR_109429';
     if(limited)this.cooldownUntil=this.now()+60000;
     this.#event('RECONCILE_ERROR',{reason:e?.code||e?.message});
     if(this.config.venue!=='GATEIO'||limited)return;
     // A confirmed nonzero single read can still trigger protective exits below.
    }
   }
   let unrealized=0;
   for(const p of [...this.store.open]){
    // An entry still being placed (its stop / targets not yet sent) is left to the entry path.
     if(p.marketExit||p.status==='SUBMITTING'||p.status==='CLOSED'||this.reserved.has(p.symbol))continue;
     this.reconcilingSymbol=p.symbol;
    try{
     const currentList=list??venueRows(await this.#readPositions(p.venueSymbol));
     if(!list&&!positionOf(currentList,p.venueSymbol,p.direction,p.hedge===true).size)continue;
     // A ladder add sent but not booked (also after a restart): settled from the venue position first, never sent again.
     // Still pending afterwards: the final line keeps protecting the position meanwhile (review 2026-11-24: it was
     // skipped for up to 2 minutes, longer while the position read failed).
     if(isLadder(p)&&p.ladder.pending){
      await this.#ladderSettle(p);
      if(p.ladder.pending&&p.status==='OPEN'){
       const {size,row}=positionOf(currentList,p.venueSymbol,p.direction,p.hedge===true);
       if(!await this.#ladderGoneMeanwhile(p,size))await this.#ladderFinalLine(p,{size,mark:pos(row?.markPrice),avg:pos(row?.avgPrice)});
      }
      continue;
     }
     if(p.scaleIn?.state==='PENDING'||p.scaleIn?.state==='RESIZE'){
      if(posNoStop(p,this.config)&&!(Number(this.config.hardStopRoePct)>0))await this.#retireStop(p);
      await this.#recoverAdd(p);continue;
     }
     let {size,row,other}=positionOf(currentList,p.venueSymbol,p.direction,p.hedge===true);let mark=pos(row?.markPrice);
     if(p.earlyTakeProfit){
      try{this.#recordEarlyTakeProfit(p,await this.client.getOrder(p.venueSymbol,{clientOrderId:p.earlyTakeProfit.clientOrderId}))}
      catch(e){
       const oldEt=this.now()-(Number(p.earlyTakeProfit?.at)||0)>=10*60000;
       if(!orderAbsent(e)&&e?.code!=='VENUE_ERROR_109421'&&!(oldEt&&/^VENUE_ERROR_\d+$/.test(String(e?.code||''))))throw e;
       delete p.earlyTakeProfit;this.#save();
      }
     }
     if(size>0&&p.reconcileRetryAfter&&this.now()<p.reconcileRetryAfter){continue}
     const noStop=posNoStop(p,this.config);
     // Hedge mode: a position on the other side of this coin at any check -> this trade is not settled from the
     // symbol's fund flow (its PnL and funding would be mixed in, review 2026-11-17); the fill estimate stays.
     if(other>0&&!p.otherSideSeen){p.otherSideSeen=true;this.#event('OTHER_SIDE_SEEN',{symbol:p.symbol,direction:p.direction,reason:`${other}`})}
     if(p.status==='UNKNOWN'){
      if(!(size>0)){
       const uo=p.unknownOrder;
       let cleared=false,stillResting=false;
       if(uo&&(uo.makerClientOrderId||uo.makerOrderId)&&typeof this.client.getOrder==='function'){
        const q={...(uo.makerClientOrderId?{clientOrderId:uo.makerClientOrderId}:{}),...(uo.makerOrderId?{orderId:uo.makerOrderId}:{})};
        let ord=null,absent=false;
        try{ord=orderOf(await this.client.getOrder(p.venueSymbol,q))}catch(e){if(orderAbsent(e))absent=true}
        const TERM=new Set(['FILLED','CANCELED','CANCELLED','EXPIRED','REJECTED','FAILED']);
        let st=String(ord?.status||'').toUpperCase();
        if(!absent&&ord&&!TERM.has(st)&&typeof this.client.cancelOrder==='function'){
         const oid=orderId(ord)??uo.makerOrderId??undefined;
         try{
          const cRes=orderOf(await this.client.cancelOrder(p.venueSymbol,oid,{...(uo.makerClientOrderId?{clientOrderId:uo.makerClientOrderId}:{})}));
          const cSt=String(cRes?.status||'').toUpperCase();
          if(TERM.has(cSt)){ord=cRes;st=cSt}
         }catch{}
         if(!TERM.has(st)){
          try{ord=orderOf(await this.client.getOrder(p.venueSymbol,q));st=String(ord?.status||'').toUpperCase()}catch(e){if(orderAbsent(e))absent=true}
         }
        }
        const exQty=num(ord?.executedQty);
        if(absent||(TERM.has(st)&&st!=='FILLED'&&!(exQty>0))){
         cleared=true;
        }else if(ord&&!TERM.has(st)){
         stillResting=true;
        }
       }
       if(!cleared&&!stillResting&&(p.zeroSeen=(p.zeroSeen||0)+1)>=2){
        // The entry order may still rest though the lookup failed (Gate.io EVAA 2026-12-11: a resting PostOnly entry left
        // behind when this check dropped the position). Its coin's open orders first: still listed -> cancel it by the listed
        // id and check again next time; list unreadable -> keep waiting. Only a list without it lets the position go.
        if(uo&&(uo.makerClientOrderId||uo.makerOrderId)&&typeof this.client.openOrders==='function'){
         let rows=null;try{rows=await this.#openOrders(p.venueSymbol)}catch{}
         if(!Array.isArray(rows))continue;
         const rest=rows.find(o=>!/STOP|TAKE_PROFIT|TRAILING/i.test(String(o?.type||''))&&
          (uo.makerOrderId&&sameOrderId(orderId(o),uo.makerOrderId)||sameClientId(o,uo.makerClientOrderId)));
         if(rest){
          const rid=orderId(rest);
          try{await this.client.cancelOrder(p.venueSymbol,rid,{...(uo.makerClientOrderId?{clientOrderId:uo.makerClientOrderId}:{})})}
          catch(e){this.#event('ENTRY_CANCEL_FAILED',{symbol:p.symbol,orderId:rid,reason:e?.code||e?.message})}
          p.zeroSeen=0;continue;
         }
        }
        // Confirm symbol-specifically before dropping UNKNOWN as ENTRY_NOT_FILLED in case bulk positions() missed it.
        const symRows=venueRows(await this.#readPositions(p.venueSymbol));
        if(!symRows)throw err('POSITION_CHECK_FAILED',502);
        const verified=positionOf(symRows,p.venueSymbol,p.direction,p.hedge===true);
        if(verified.size>0){size=verified.size;row=verified.row;other=verified.other||0;mark=pos(row?.markPrice);p.zeroSeen=0}
        else{this.store.open=this.store.open.filter(x=>x!==p);this.#event('ENTRY_NOT_FILLED',{symbol:p.symbol});continue}
       }else if(cleared){
        this.store.open=this.store.open.filter(x=>x!==p);this.#event('ENTRY_NOT_FILLED',{symbol:p.symbol});continue;
       }else continue;
      }
      if(size>0){
       const uo=p.unknownOrder;
       if(uo&&(uo.makerOrderId||uo.makerClientOrderId)&&typeof this.client.cancelOrder==='function'){
        try{await this.client.cancelOrder(p.venueSymbol,uo.makerOrderId??undefined,{...(uo.makerClientOrderId?{clientOrderId:uo.makerClientOrderId}:{})})}catch{}
       }
       delete p.unknownOrder;
       // Manual and scalp apart (user 2026-12-12 "수동 매매와 단타 매매는 서로 절대로 관여하면 안된다"): an entry whose answer was
       // lost is recovered at most at the size it was sent for; more on the lane is a manual position, never taken as ours.
       let recoverAvg=pos(row.avgPrice);
       if(this.#manualApart()){
        const want=pos(p.initialQty)??pos(p.qty),step=Number(p.quantityStep)||0;
        if(want&&size>want+step/2){
         const manualQty=+(size-want).toFixed(12);
         this.#event('MANUAL_FIRST',{symbol:p.symbol,direction:p.direction,reason:'MANUAL_ON_LANE',qty:manualQty,detail:`같은 자리에 수동 ${manualQty} — 단타는 자기 수량만 관리`});
         p.manualQty=manualQty;p.manualSeen=true;size=want;recoverAvg=pos(p.entry)??recoverAvg;
        }
       }
       p.status='OPEN';p.filled=p.size=size;p.avg=recoverAvg??p.entry;p.firstEntryPrice??=p.avg;p.openedAt??=this.now();this.#event('ENTRY_RECOVERED',{symbol:p.symbol,qty:size});
       if(noStop){p.steps.push({kind:'OPEN',at:this.now(),qty:size,avg:p.avg});if(isLadder(p)){this.#ladderOpened(p);p.riskUSD=p.initialRiskUSD=ladderHeldRisk(p)}else this.#enableRepeat(p)}
       if(fixedExit(p))p.parts=twoPctResizeParts(size,p.quantityStep,p.targets?.length||1);
       else{const s=scalpSplits(size,p.quantityStep,0);if(s)p.parts=s.parts}
       if(await this.#protect(p))await this.#placeTargets(p);
      }
      continue;
     }
     if(!(size>0)){
      if((p.zeroSeen=(p.zeroSeen||0)+1)<2)continue;
      if(!p.exitReason||this.config.venue==='GATEIO'){
       // Confirm symbol-specifically before closing as EXTERNAL (guards against BingX bulk positions() omitting a live coin).
       const symRows=venueRows(await this.#readPositions(p.venueSymbol));
       if(!symRows)throw err('POSITION_CHECK_FAILED',502);
       const verified=positionOf(symRows,p.venueSymbol,p.direction,p.hedge===true);
       if(verified.size>0){
        size=verified.size;row=verified.row;other=verified.other||0;mark=pos(row?.markPrice);p.zeroSeen=0;
        this.#event('POSITION_BULK_MISS',{symbol:p.symbol,direction:p.direction,qty:size});
       }else{
        if(!p.exitReason&&isLadder(p)&&p.ladder?.restingTp&&await this.#checkLadderRestingTp(p,p.mark))continue;
        await this.#finish(p,!p.exitReason&&isLadder(p)&&p.ladder?.runner?'LADDER_RUNNER_BREAKEVEN':undefined);continue;
       }
      }else{
       if(!p.exitReason&&isLadder(p)&&p.ladder?.restingTp&&await this.#checkLadderRestingTp(p,p.mark))continue;
       await this.#finish(p);continue;
      }
     }
     // Nothing there at the check before, and now something with another average: closed by hand and opened anew by hand. None of that is the scalp's.
     if(p.zeroSeen&&this.#manualApart()&&isLadder(p)&&otherAverage(row?.avgPrice,p.laneAvg)){
      if(p.ladder.restingTp&&!p.exitReason&&await this.#checkLadderRestingTp(p,p.mark))continue;
      p.manualSeen=true;p.manualQty=size;p.ladder.size=0;await this.#finish(p,!p.exitReason&&p.ladder.runner?'LADDER_RUNNER_BREAKEVEN':undefined);continue;
     }
     p.zeroSeen=0;
     // Manual first with a ladder (real account): its own take-profit closed all of its own size and the lane still holds the
     // user's manual quantity (or the position read after the close failed): finished here, never re-read as ours.
     const gone=async()=>{if(!this.#ladderOwnGone(p))return false;if(size>0&&p.stopGone){p.manualSeen=true;p.manualQty=size}await this.#finish(p,p.stopGone?!p.exitReason&&p.ladder.runner?'LADDER_RUNNER_BREAKEVEN':undefined:'LADDER_TAKE_PROFIT');return true};
     if(await gone())continue;
     // Less there than before, or somebody has added to it: whether its stop on the exchange has gone off is asked of the stop itself. With a part by hand in it the size does not tell: it was
     // taken for its own then, and sold (2026-12-25). Not known just now: nothing is decided on a guess, what stands on the exchange stands meanwhile.
     const grew=this.#manualApart()&&isLadder(p)&&otherAverage(row?.avgPrice,p.laneAvg),less=this.#manualApart()&&isLadder(p)&&size<p.size+(Number(p.manualQty)||0)-(Number(p.quantityStep)||0)/2;
     if(less||grew){
      if(less&&this.#grownNow(p))continue;
      const same=!grew&&pos(p.laneAvg)!==null,known=await this.#bookOwnStops(p,size,same)!==null;
      if(!known&&(p.manualQty>0||p.manualSeen||!same))continue;
      if(await gone())continue;
      if(known)delete p.ahead;else if(size<p.size)p.ahead=+((Number(p.ahead)||0)+p.size-size).toFixed(12);
     }
     // Manual first (real account): a lane that grew beyond our own size holds a manual position: never adopted as ours
     // (closes stay at our own size, adds see POSITION_CHANGED), told once.
     if((this.#manualApart()||p.crime)&&pos(p.size)&&size>p.size+(Number(p.quantityStep)||0)/2){
      const manualQty=+(size-p.size).toFixed(12);
      if(!(p.manualQty>0))this.#event('MANUAL_FIRST',{symbol:p.symbol,direction:p.direction,reason:'MANUAL_ON_LANE',qty:manualQty,detail:`같은 자리에 수동 ${manualQty} — 단타는 자기 수량만 관리`});
      p.manualQty=manualQty;p.manualSeen=true;size=p.size;
     }else if(p.manualQty>0)p.manualQty=0;
     if(size<p.size-1e-12){
      const qty=+(p.size-size).toFixed(12);p.everReduced=true;p.steps.push({kind:'REDUCE',at:this.now(),qty,mark});
      this.#event('PARTIAL_EXIT',{symbol:p.symbol,direction:p.direction,qty,left:size});
     }
     // Once a manual position shared the lane, the venue's average is of both, also after one of them is gone: the scalp keeps its own.
     p.size=size;if(!(p.manualQty>0)&&!p.manualSeen)p.avg=pos(row.avgPrice)??p.avg;p.mark=mark??p.mark;
     if(this.#manualApart()&&isLadder(p))p.laneAvg=pos(row.avgPrice);
     p.unrealized=p.manualQty>0?(mark&&p.avg?dirOf(p.direction)*(mark-p.avg)*size:null):num(row.unrealizedProfit)??(mark&&p.avg?dirOf(p.direction)*(mark-p.avg)*size:null);unrealized+=p.unrealized||0;
     p.exchangePosition={size,entryPrice:p.avg,markPrice:mark,unrealizedPnLUSD:row.unrealizedProfit??null,
      marginUSD:pos(row.initialMargin)??pos(row.margin),realizedPnLUSD:row.realisedProfit??row.realizedProfit??null,at:this.now()};
     const parts=p.parts.map((q,i)=>q+(p.addTargets||[]).reduce((n,g)=>n+g.parts[i],0));
     const done=p.filled-size,need=[parts[0],parts[0]+parts[1],parts[0]+parts[1]+parts[2]];
     p.tpDone=need.map((n,i)=>parts[i]>0&&done>=n-1e-9);
     // Journal: MFE / MAE from every mark seen, and when each target was first seen filled.
     trackExcursion(p,mark,this.now());p.tpFills??=[null,null,null];
     p.tpDone.forEach((ok,i)=>{if(ok&&!p.tpFills[i])p.tpFills[i]={at:this.now(),price:mark??null,qty:parts[i],seen:'RECONCILE'}});
     if(p.earlyTakeProfit||p.exitReason==='EARLY_TAKE_PROFIT')continue;
     if(isLadder(p)){await this.#manageLadder(p,{size,mark,row});if(p.reconcileErrCount){p.reconcileErrCount=0;p.reconcileRetryAfter=0}continue}
     if(noStop){
      if(Number(this.config.hardStopRoePct)>0){await this.#ensureHardStop(p)}
      else if(!await this.#retireStop(p))continue;
      await this.#retireLegacyProfitTargets(p);
      this.#enableRepeat(p);p.riskUSD=this.#repeatRisk(p,p.avg,mark)*size;
      const lev=Math.max(1,Number(p.leverage)||10);
      let roePct=mark>0&&p.avg>0?dirOf(p.direction)*(mark-p.avg)/p.avg*lev*100:null;
      const emLimit=Number(this.config.emergencyStopRoePct)||0;
      if(emLimit>0&&roePct!==null&&roePct<=-emLimit){
       p.exitReason='EMERGENCY_ROE_STOP';
       p.closeMeta={roePct:+roePct.toFixed(1),limitPct:emLimit};
       this.#event('EMERGENCY_ROE_STOP',{symbol:p.symbol,direction:p.direction,roePct:+roePct.toFixed(1),limitPct:emLimit});
       await this.#emergency(p,'EMERGENCY_ROE_STOP');
       continue;
      }
      const defAddLimit=Number(this.config.defensiveAddRoePct)||0;
      const canDefensive=defAddLimit>0&&roePct!==null&&this.config.scaleIn&&p.scaleIn?.version===SCALP_REPEAT_SCALE_IN.version&&p.scaleIn.state==='WATCH'&&(p.scaleIn.count||0)===0&&!p.everReduced;
      if(canDefensive){
       const defBounce=Number(this.config.defensiveBouncePct??0.4);
       const defForce=Number(this.config.defensiveForceRoePct??55);
       const disarmRoe=-Math.max(20,defAddLimit-10);
       const dSign=dirOf(p.direction);
       if(roePct<=-defAddLimit){
        p.defensiveArmed=true;
        if(!pos(p.defensiveExtremeMark)||dSign*(mark-p.defensiveExtremeMark)<0){p.defensiveExtremeMark=mark;this.#save()}
       }else if(p.defensiveArmed&&roePct>disarmRoe){
        p.defensiveArmed=false;p.defensiveExtremeMark=null;this.#save();
       }
       if(p.defensiveArmed){
        if(pos(p.defensiveExtremeMark)&&dSign*(mark-p.defensiveExtremeMark)<0){p.defensiveExtremeMark=mark;this.#save()}
        const ext=pos(p.defensiveExtremeMark)??mark;
        const bouncePct=dSign*(mark-ext)/ext*100;
        const ready=!(defBounce>0)||bouncePct>=defBounce||(defForce>0&&roePct<=-defForce);
        if(ready){
         await this.#considerRepeat(p,mark,{defensive:true,roePct});
         if(p.status!=='OPEN')continue;
         roePct=p.mark>0&&p.avg>0?dirOf(p.direction)*(p.mark-p.avg)/p.avg*lev*100:roePct;
        }
       }
      }
      const maxHoldMin=Number(this.config.profitOnlyMaxHoldMin)||0;
      const opened=p.openedAt??p.createdAt;
      if(maxHoldMin>0&&opened>0&&this.now()-opened>=maxHoldMin*60000&&roePct!==null&&roePct<0){
       const holdMin=Math.round((this.now()-opened)/60000);
       p.exitReason='MAX_HOLD_EXIT';
       p.closeMeta={holdMin,maxHoldMin,roePct:+roePct.toFixed(1)};
       this.#event('MAX_HOLD_EXIT',{symbol:p.symbol,direction:p.direction,holdMin,maxHoldMin,roePct:+roePct.toFixed(1)});
       await this.#emergency(p,'MAX_HOLD_EXIT');
       continue;
      }
     }else{
      if(this.now()>=p.deadline&&(p.pumpQuick||p.crime)){
       // 알림 역매매·단기: the time exit is its main exit, so its stop and take-profit stay on the venue until the position
       // reads flat (a partly filled or lost close keeps them; the next check sends the rest). A position the stop or the
       // target already closed keeps the reason its fills give (review 2026-12-01).
       p.exitTries=(p.exitTries||0)+1;const r=await this.#market(p,'x'+p.exitTries);
       if('exitAvg' in r)p.exitReason=p.crime?'TIME_STOP':'PUMP_QUICK_TIME_EXIT';
       const left=await this.#position(p.venueSymbol,p.direction,p.hedge===true).catch(()=>null);
       if(left&&!(left.size>0))await this.#finish(p);else this.#save();
       continue;
      }
      if(this.now()>=p.deadline){await this.#emergency(p,'TIME_STOP');continue}
      if(p.tpDone[0]&&!p.breakevenMoved)await this.#breakeven(p,mark);
     }
     if(p.status==='OPEN'&&await this.#tryEarlyTakeProfit(p,mark))continue;
     if(p.status==='OPEN')await this.#placeTargets(p);
     if(p.status==='OPEN')await this.#considerAdd(p,mark);
     if(p.reconcileErrCount){p.reconcileErrCount=0;p.reconcileRetryAfter=0}
     }catch(e){
      if(e?.code==='HTTP_429'||e?.code==='VENUE_ERROR_109429'){this.cooldownUntil=this.now()+60000;this.#event('RECONCILE_ERROR',{symbol:p.symbol,reason:e.code});break}
      p.reconcileErrCount=(p.reconcileErrCount||0)+1;
      // The real account looks again after 15 seconds at most: its trailing exit and its last line are in this very check (2026-12-25: they stood still for up to 4 minutes, and the pauses never
      // got shorter again in the life of a ladder).
      const delay=this.execMode==='LIVE'?Math.min(15000,5000*2**Math.min(2,p.reconcileErrCount-1)):Math.min(300000,15000*(2**Math.min(4,p.reconcileErrCount-1)));
      p.reconcileRetryAfter=this.now()+delay;
      this.#event('RECONCILE_ERROR',{symbol:p.symbol,reason:e?.code||e?.message});
     }
     finally{this.reconcilingSymbol=null}
   }
   if(this.config.mode==='TESTNET'&&Array.isArray(list)&&list.length){
    this.#recoverFalseExternalPositions(list);
   }
   for(const x of this.store.closed.filter(x=>!x.realized&&!x.otherSideSeen&&!x.manualSeen&&(x.settleTries||0)<SETTLE_TRIES&&this.now()-x.closedAt>=SETTLE_DELAY_MS&&this.now()-x.closedAt<2*3600000))await this.#settle(x).catch(()=>{});
   this.#flushJournal();
   // A check that runs only to finish the journal (disarmed, nothing open) changes nothing else.
   // A day stop of today that switched the scalp off is checked again against the balance (#liveDayStop), so funds are read.
   const recheckStop=this.#dayStopToRecheck();
   const journalOnly=!this.store.open.length&&!this.armed&&!recheckStop;
   const funds=journalOnly?null:await this.#funds();
   if(list&&previousFault&&!journalOnly)await this.#recoverGateReads(previousFault,failures);
   if(funds){
    const today=kstDay(this.now());
    if(this.budget){
     // Shared budget: each strategy's realized today + unrealized, as a loss on its own (no offset between strategies,
     // review M2), against the shared %; written once to the budget's file. A figure holding a placeholder (a signal
     // close not yet settled) is never written: the next check looks again (review M5). The switch stays on.
     const snap=this.budget.snapshot(funds.equity,{who:'scalp'});
     if(snap.ok&&snap.limitUSD!==null&&!snap.provisional&&!snap.storedStop&&snap.lossWithOpenUSD>=snap.limitUSD)
      this.budget.markStopped({lossUSD:+snap.lossWithOpenUSD.toFixed(2),limitUSD:+snap.limitUSD.toFixed(2),reason:'REALIZED_AND_OPEN'});
     const st=this.budget.storedStop();
     if(st&&!this.#todayStopped()){
      const loss=-Math.abs(Number(st.lossUSD)||0);
      this.store.dailyStop={day:today,at:this.now(),lossUSD:+loss.toFixed(2),equity:snap.equityUSD,shared:true};
      this.#event('DAILY_LOSS_LIMIT',{reason:`${loss.toFixed(2)} ≤ -${this.budget.dailyLossPct}% of ${(snap.equityUSD||0).toFixed(2)} (신호+단타)`,lossUSD:+loss.toFixed(2),shared:true});
     }
    }else if(this.execMode==='LIVE'){
     // Real account: the realized-only day stop (#liveDayStop), also asked right before every new entry.
     this.#pilotCheck();
     this.#liveDayStop(funds);
    }else{
     // Alone (testnet without the shared budget): the scalp's own numbers and 3 %, disarmed as before.
     const realized=this.store.closed.filter(x=>kstDay(x.closedAt)===today).reduce((t,x)=>t+(Number(x.netUSD)||0),0),total=realized+unrealized,pct=this.config.dailyLossPct;
     if(!this.#todayStopped()&&total<=-funds.equity*pct/100){
      this.store.dailyStop={day:today,at:this.now(),lossUSD:+total.toFixed(2),equity:funds.equity};
      this.#event('DAILY_LOSS_LIMIT',{reason:`${total.toFixed(2)} ≤ -${pct}% of ${funds.equity.toFixed(2)}`,lossUSD:+total.toFixed(2)});
      this.disarm('DAILY_LOSS_LIMIT');
     }
    }
   }
  }finally{this.reconciling=false;this.#save()}
 }
 /** Real account (user 2026-12-01 10:19 "그럼 그렇게 진행해줘", both managements): today's (KST) closed scalp trades net of
  * fees, open positions' unrealized left out, against dailyRealizedLossPct (default 5) of the account equity read now.
  * Reached: written once for the day and switched off (re-arm refused); open ladders keep adding / exiting (#blocked
  * ladderAdd). true = today is stopped (now or before). Asked by every reconcile and again by every new entry (review
  * 2026-12-01: a loss booked outside a reconcile — a close from the screen, a settle — let a ladder enter before the next
  * check wrote the stop; the ladder entry has no OPEN_RISK_LIMIT test, whose realized part used to refuse it). */
 #liveDayStop(funds){
  const today=kstDay(this.now()),pct=Number(this.config.dailyRealizedLossPct)||5;
  const dayMax=this.store.dayEquity?.day===today?pos(this.store.dayEquity.max):null;
  const base=Math.max(pos(funds?.accountEquity)??0,pos(funds?.equity)??0,dayMax??0)||null;
  // A stop written today against a balance that was not the account's (a transfer out read as about $0): the loss is
  // under the limit of the day's real balance, so the stop is taken back and a scalp it switched off is switched on again.
  const d=this.store.dailyStop;
  if(base&&d?.day===today&&d.rule==='REALIZED'&&Math.abs(Number(d.lossUSD)||0)<base*(Number(d.pct)||pct)/100-1e-9){
   this.store.dailyStop=null;
   this.#event('DAILY_LOSS_LIMIT_CLEARED',{reason:`확정 ${(Number(d.lossUSD)||0).toFixed(2)} < -${Number(d.pct)||pct}% of 오늘 순자산 ${base.toFixed(2)} (정지 기준 ${(Number(d.equity)||0).toFixed(2)})`,lossUSD:Number(d.lossUSD)||0});
   const rearm=!this.config.pilot&&this.store.dayStopPaused===true&&this.store.userPaused!==true&&!this.armed;
   this.#save();
   if(rearm){try{this.arm()}catch(e){this.#event('REARM_FAILED',{reason:e?.code||e?.message})}}
  }
  if(this.#todayStopped())return true;
  if(!base)return false;
  const realized=this.store.closed.filter(x=>kstDay(x.closedAt)===today).reduce((t,x)=>t+(Number(x.netUSD)||0),0);
  if(!(realized<=-base*pct/100))return false;
  this.store.dailyStop={day:today,at:this.now(),lossUSD:+realized.toFixed(2),equity:+base.toFixed(2),rule:'REALIZED',pct};
  this.#event('DAILY_LOSS_LIMIT',{reason:`확정 ${realized.toFixed(2)} ≤ -${pct}% of 순자산 ${base.toFixed(2)}`,lossUSD:+realized.toFixed(2)});
  this.disarm('DAILY_LOSS_LIMIT');
  return true;
 }
 /** TESTNET only: if a recently EXTERNAL-closed (unsettled) scalp position is still live on BingX with matching entry/size, restore it to open. */
 #recoverFalseExternalPositions(list){
  const now=this.now();
  for(const raw of list){
   const v=normalizeVenuePosition(raw);
   if(!v||!(v.size>0)||!v.direction)continue;
   if(this.reserved.has(v.symbol)||this.store.open.some(o=>o.venueSymbol===v.venueSymbol&&o.direction===v.direction))continue;
   let matchIdx=-1;
   for(let i=this.store.closed.length-1;i>=0;i--){
    const c=this.store.closed[i];
    if(!c||c.venueSymbol!==v.venueSymbol||c.direction!==v.direction)continue;
    if(c.closeReason!=='EXTERNAL'||c.realized)continue;
    if(c.closedAt&&now-c.closedAt>7*86400000)continue;
    const avgMatch=pos(c.avg)&&pos(v.avg)&&Math.abs(v.avg-c.avg)/c.avg<=0.02;
    const sizeMatch=pos(c.filled)&&Math.abs(v.size-c.filled)/c.filled<=0.05;
    if(avgMatch||sizeMatch){matchIdx=i;break}
   }
   if(matchIdx<0)continue;
   const [c]=this.store.closed.splice(matchIdx,1);
   delete c.closedAt;delete c.closeReason;delete c.estimate;delete c.netUSD;delete c.netSource;
   delete c.holdMs;delete c.rMultiple;delete c.exitFills;delete c.exitReason;delete c.closeMeta;delete c.settleTries;
   c.status='OPEN';c.zeroSeen=0;c.journaled=false;c.reconcileErrCount=0;c.reconcileRetryAfter=0;
   c.size=v.size;
   if(pos(v.avg))c.avg=v.avg;
   if(pos(v.mark))c.mark=v.mark;
   if(v.unrealized!==null)c.unrealized=v.unrealized;
   if(pos(v.leverage))c.leverage=v.leverage;
   c.exchangePosition={size:v.size,entryPrice:c.avg,markPrice:v.mark??c.mark,unrealizedPnLUSD:v.unrealized,marginUSD:v.margin,at:now};
   this.store.open.push(c);
   // Its stop / target ids kept for cancelling at the false close belong to an open position again: never cancelled for it.
   this.store.pendingCancels=this.store.pendingCancels.filter(x=>x.positionId!==c.id);
   this.#event('POSITION_RECOVERED',{symbol:c.symbol,direction:c.direction,qty:c.size,entry:c.avg,reason:'FALSE_EXTERNAL_RECOVERED'});
  }
 }
 /** 취소 대기 kept for this coin (by symbol or venue symbol); 0 = none. */
 #pendingCancelCount(symbol,venueSymbol){return this.store.pendingCancels.filter(x=>symbol&&x.symbol===symbol||venueSymbol&&x.venueSymbol===venueSymbol).length}
 /** Stop / target ids an open position of this ledger still uses: never cancelled as 취소 대기. */
 #openPositionOrderIds(){
  // Read leniently (review 2026-12-01): one malformed open record must not fail the sweep for every position.
  const s=new Set(),list=v=>Array.isArray(v)?v:[];
  for(const p of this.store.open)for(const id of [p?.stopOrderId,p?.hardStopOrderId,p?.ladder?.restingTp?.orderId,...list(p?.stopIds),...list(p?.tpOrderIds),...list(p?.addTargets).flatMap(g=>list(g?.ids))])if(id)s.add(String(id));
  return s;
 }
 /** A closed position's stop / target ids whose cancel failed, kept on file (each id once). */
 #queuePendingCancels(p,failed){
  const now=this.now(),have=new Set(this.store.pendingCancels.map(x=>x.id));
  for(const f of failed){
   if(have.has(f.id))continue;have.add(f.id);
   this.store.pendingCancels.push({id:f.id,symbol:p.symbol,venueSymbol:p.venueSymbol,direction:p.direction,positionId:p.id,kind:f.kind,at:now,tries:1,lastAt:now,lastError:f.error??null,...(f.like?{like:f.like}:{})});
  }
  this.#prunePendingCancels();this.#save();
 }
 /** Bounds (SCALP_PENDING_CANCEL_LIMITS): ids kept longer than maxAgeMs, then the oldest beyond max, are dropped with one
  * notice per coin asking for a look on the venue (the order may still be live there). */
 #prunePendingCancels(){
  const {max,maxAgeMs}=SCALP_PENDING_CANCEL_LIMITS,now=this.now();
  for(const x of this.store.pendingCancels)if(!Number.isFinite(Number(x.at)))x.at=now;
  const keep=this.store.pendingCancels.filter(x=>now-Number(x.at)<=maxAgeMs).sort((a,b)=>Number(a.at)-Number(b.at));
  const aged=this.store.pendingCancels.filter(x=>!keep.includes(x)),over=keep.length>max?keep.splice(0,keep.length-max):[];
  this.store.pendingCancels=keep;
  for(const [reason,rows] of [['AGE',aged],['CAP',over]]){
   const byCoin=new Map();for(const x of rows){const k=x.symbol||x.venueSymbol;byCoin.set(k,[...(byCoin.get(k)||[]),x])}
   for(const [symbol,xs] of byCoin)this.#event('CANCEL_PENDING_DROPPED',{symbol,direction:xs[0].direction,reason,count:xs.length});
  }
 }
 /** 취소 대기, on every check and right after a close: one open-orders read per coin (at most symbolsPerCheck coins, the
  * least recently tried first). A kept id still listed is cancelled again and kept until a later read no longer lists it;
  * one no longer listed is dropped; a failed or unreadable read keeps every id of the coin for the next check. Only the
  * kept ids are cancelled (never by coin, type or side, so another strategy's orders are never touched), and never one an
  * open position of this ledger uses. */
 async #sweepPendingCancels({venueSymbol=null}={}){
  if(!this.store.pendingCancels.length)return;
  this.#prunePendingCancels();
  const cl=this.client,rateLimited=c=>c==='HTTP_429'||c==='VENUE_ERROR_109429';
  if(!this.store.pendingCancels.length||!cl||typeof cl.openOrders!=='function'||typeof cl.cancelOrder!=='function'||this.cooldownUntil-this.now()>(this.execMode==='LIVE'?50000:0)){this.#save();return} // Gate.io counts requests by ten seconds: no longer than that is a stop left behind there
  const inUse=this.#openPositionOrderIds();
  this.store.pendingCancels=this.store.pendingCancels.filter(x=>!inUse.has(x.id));
  const lastTry=new Map();
  for(const x of this.store.pendingCancels)if(!venueSymbol||x.venueSymbol===venueSymbol)lastTry.set(x.venueSymbol,Math.min(lastTry.get(x.venueSymbol)??Infinity,Number(x.lastAt)||0));
  const coins=[...lastTry].sort((a,b)=>a[1]-b[1]).slice(0,SCALP_PENDING_CANCEL_LIMITS.symbolsPerCheck).map(([vs])=>vs);
  try{
   for(const vs of coins){
    const now=this.now(),mine=this.store.pendingCancels.filter(x=>x.venueSymbol===vs);
    let rows=null,error=null;
    try{rows=openOrderRows(await cl.openOrders(vs));if(!rows)error='UNEXPECTED_OPEN_ORDERS'}catch(e){error=String(e?.code||e?.message||e)}
    if(!rows){
     for(const x of mine){x.lastAt=now;x.lastError=error}
     if(rateLimited(error)){this.cooldownUntil=now+60000;return}
     continue;
    }
    // The listed id is the one cancelled: a pending id saved before 2026-12-11 may have lost its last digits (sameOrderId).
    const listed=rows.map(o=>orderId(o)).filter(x=>x!=null).map(String);
    for(const x of mine){
     let hit=listed.find(id=>sameOrderId(id,x.id));
     // Kept by what it is (a stop that was never answered for): there or not; it may still arrive for a while.
     if(x.like){
      hit=orderId(rows.find(o=>stopLike(o,x.like,x.like.tick)&&orderOnSide(o,{hedge:x.like.hedge,direction:x.direction})&&!inUse.has(String(orderId(o)))));
      if(!hit&&now-Number(x.at)<LOST_STOP_MS){x.lastAt=now;x.lastError=null;continue}
     }
     // Kept by its client id (never answered for): asked for by it. Gate.io finds such an order for as long as it rests.
     if(x.id.startsWith(PENDING_BY_TEXT))try{const o=orderOf(await cl.getOrder(vs,{clientOrderId:x.id.slice(PENDING_BY_TEXT.length)})),st=String(o?.status||'').toUpperCase();hit=o&&!['FILLED','CANCELED','CANCELLED','EXPIRED','REJECTED','FAILED'].includes(st)?orderId(o):null}
     catch(e){if(!orderAbsent(e)){x.lastAt=now;x.lastError=String(e?.code||e?.message||e);continue}hit=null}
     if(!hit){this.store.pendingCancels=this.store.pendingCancels.filter(y=>y!==x);continue}
     x.tries=(Number(x.tries)||0)+1;x.lastAt=now;
     try{await cl.cancelOrder(vs,hit);x.lastError=null}
     catch(e){x.lastError=String(e?.code||e?.message||e);if(rateLimited(e?.code)){this.cooldownUntil=now+60000;return}}
    }
   }
  }finally{this.#save()}
 }
 /** Flat on the venue: leftover orders cancelled, the fills read, close reason and estimated result booked. */
 async #finish(p,forced=null,{verifyCleanup=false,ghost=null}={}){
  const cl=this.client,vs=p.venueSymbol,targets=new Map(),fills=[];
  for(const group of [{ids:p.tpOrderIds},...(p.addTargets||[])])group.ids.forEach((id,i)=>{if(id)targets.set(id,i)});
  // A resting take-profit that was never answered for: its id first, by the client id, so that it is taken back with the others.
  const rt=p.ladder?.restingTp;let lostTp=null;
  if(rt&&!rt.orderId&&!ghost)try{const o=typeof cl.getOrder==='function'?orderOf(await cl.getOrder(vs,{clientOrderId:rt.clientOrderId})):null;if(orderId(o))rt.orderId=orderId(o)}
  catch(e){if(!orderAbsent(e))lostTp={id:PENDING_BY_TEXT+rt.clientOrderId,kind:'TP',error:String(e?.code||e?.message||e)}}
  const restingTpId=rt?.orderId??null;
  const exits=[...new Set([...p.stopIds,...targets.keys(),...(restingTpId?[restingTpId]:[])].filter(Boolean))],ids=[...new Set([...exits,...p.exitIds].filter(Boolean))];
  // 취소 대기 (review 2026-12-01): a stop / take-profit whose cancel fails is no longer forgotten (it could close the next
  // position on this coin). Kept below, once the position has left the open list (#sweepPendingCancels).
  // A ghost (#clearGhost): its coin's open orders were just read without any of the scalp's, so nothing is cancelled.
  const failedExits=lostTp?[lostTp]:[];
  for(const id of ghost?[]:exits.filter(id=>!p.stopsOver?.includes(String(id)))){try{await cl.cancelOrder(vs,id)}catch(e){failedExits.push({id:String(id),kind:p.stopIds.includes(id)?'SL':'TP',error:String(e?.code||e?.message||e)})}}
  if(!ghost)for(const r of p.lostStops||[])failedExits.push({id:`stop:${p.id}:${r.price}:${r.qty}`,kind:'SL',like:{price:r.price,qty:r.qty,tick:p.tickSize,hedge:p.hedge===true}});
  let stopOrderFilled=false;const tpOrderFilledIds=new Set();
  for(const id of ids){try{const o=orderOf(await cl.getOrder(vs,{orderId:id})),st=String(o?.status||'').toUpperCase(),q=pos(o?.executedQty),price=pos(o?.avgPrice);if(st==='FILLED'){if(p.stopIds.includes(id))stopOrderFilled=true;if(targets.has(id))tpOrderFilledIds.add(targets.get(id))}if(q&&price)fills.push({id,qty:q,price,status:o?.status})}catch{}}
  // Journal: fill prices count as excursions; target fills replace the price seen on the reconcile.
  p.tpFills??=[null,null,null];
  const byTarget=new Map();
  for(const f of fills){trackExcursion(p,f.price,this.now());if(targets.has(f.id)){
   const i=targets.get(f.id),g=byTarget.get(i)??{qty:0,notional:0};g.qty+=f.qty;g.notional+=f.price*f.qty;byTarget.set(i,g);
  }}
  for(const [i,g] of byTarget)p.tpFills[i]={...(p.tpFills[i]||{}),at:p.tpFills[i]?.at??this.now(),price:Number((g.notional/g.qty).toPrecision(12)),qty:g.qty,seen:'ORDER'};
  p.exitFills=fills.map(f=>({kind:p.stopIds.includes(f.id)?'STOP':targets.has(f.id)?'TP'+(targets.get(f.id)+1):exitKindOf(p,f.id),price:f.price,qty:f.qty}));
  const dir=dirOf(p.direction);
  let out=fills.reduce((t,f)=>t+f.qty,0),gross=fills.reduce((t,f)=>t+dir*(f.price-p.avg)*f.qty,0),exitNotional=fills.reduce((t,f)=>t+f.price*f.qty,0);
  const rest=Math.max(0,p.filled-out);
  // On TESTNET (BingX VST), priceOf() reads live mainnet quotes which can diverge sharply from frozen VST prices
  // (e.g. ALLO VST 0.1207 vs mainnet 0.155 -> bogus -$2,284 estimate). Prefer the VST position's own venue mark first.
  const venueMark=pos(p.exchangePosition?.markPrice);
  // A ghost closed at an unknown time: the rest at the last venue mark seen (else its average), never today's price.
  const fallbackPx=rest>1e-12?(ghost?(pos(ghost.restPrice)??pos(p.avg))
   :this.config.mode==='TESTNET'
   ?(venueMark??pos(p.mark)??pos(await withTimeout(this.priceOf(p.symbol,vs),3000))??p.stop)
   :(pos(await withTimeout(this.priceOf(p.symbol,vs),3000))??venueMark??p.mark??p.stop)):null;
  if(rest>1e-12){const px=fallbackPx;gross+=dir*(px-p.avg)*rest;exitNotional+=px*rest;out+=rest}
  const stopFilled=fills.some(f=>p.stopIds.includes(f.id))||stopOrderFilled,tpFilled=byTarget.size,placed=p.parts.filter(q=>q>0).length;
  const allTargets=p.addTargets?.length?[...byTarget.values()].reduce((n,g)=>n+g.qty,0)>=p.filled-Number(p.quantityStep)/2:(placed>0&&(tpFilled>=placed||tpOrderFilledIds.size>=placed));
  // BingX testnet often returns empty executedQty/avgPrice on triggered STOP_MARKET / TP orders; infer STOP or ALL_TARGETS
  // when fills are empty and an active exchange stop/TP order was reached so it is not mislabeled as EXTERNAL (manual close).
  let stopInferred=false,tpInferred=false;
  if(!forced&&!p.exitReason&&!stopFilled&&!allTargets&&!fills.length&&pos(p.avg)){
   const px=fallbackPx??p.mark;
   if(p.stopIds.length>0&&pos(p.stop)){
    const stopDist=Math.abs(p.avg-p.stop),tol=Math.max(stopDist*0.25,p.stop*0.005);
    const worstPx=dir>0?pos(p.excursion?.minPrice):pos(p.excursion?.maxPrice);
    const onStopSide=!px||p.breakevenMoved||dir*(px-p.avg)<=0;
    if(onStopSide&&((px&&dir*(px-p.stop)<=tol)||(worstPx&&dir*(worstPx-p.stop)<=tol)))stopInferred=true;
   }
   if(!stopInferred&&placed===1&&targets.size>0&&pos(p.targets?.[0])){
    const tp0=pos(p.targets[0]),tpDist=Math.abs(tp0-p.avg),tol=Math.max(tpDist*0.15,tp0*0.005);
    const bestPx=dir>0?pos(p.excursion?.maxPrice):pos(p.excursion?.minPrice);
    const onTpSide=!px||dir*(px-p.avg)>0;
    if(onTpSide&&((px&&dir*(px-tp0)>=-tol)||(bestPx&&dir*(bestPx-tp0)>=-tol)))tpInferred=true;
   }
  }
  const reason=forced||p.exitReason||((stopFilled||stopInferred)?(p.breakevenMoved?'BREAKEVEN_STOP':'STOP'):(allTargets||tpInferred)?'ALL_TARGETS':'EXTERNAL');
  // Estimate: the fills read back, any rest at the last price seen (or the stop); taker fee both ways.
  const fee=(p.avg*p.filled+exitNotional)*(p.takerRate||SCALP_EXEC_COSTS.takerRate),r=x=>Math.round(x*1e4)/1e4;
  p.status='CLOSED';p.closedAt=this.now();p.closeReason=reason;p.tpHits=tpFilled;
  if(p.scaleIn?.state==='WATCH')Object.assign(p.scaleIn,{state:'SKIPPED',reason:p.scaleIn.lastReason||reason});
  const row={...p,estimate:{source:'ESTIMATE',pnlUSD:r(gross),feeUSD:r(-fee),netUSD:r(gross-fee)},netUSD:r(gross-fee),netSource:p.otherSideSeen?'ESTIMATE_OTHER_SIDE':'ESTIMATE',holdMs:p.closedAt-(p.openedAt||p.createdAt),...(ghost?{ghost:{...ghost}}:{})};
  delete row.marketExit;delete row.stuck;
  // R multiple on the actual entry and the initial stop (replaced by the settled result when the journal line is written).
  {const risk=p.scaleIn?.version===SCALP_REPEAT_SCALE_IN.version?dir*(p.scaleIn.initialEntry-p.initialStop)*p.scaleIn.initialQty:dir*(p.avg-p.initialStop)*p.filled;row.rMultiple=risk>0?r((gross-fee)/risk):null}
  const partialSplit=scalpPartialSplit(row);
  if(partialSplit)row.partialSplit=partialSplit;
  this.store.closed.push(row);this.store.open=this.store.open.filter(x=>x!==p);
  const marginBase=p.avg>0&&p.filled>0?(p.avg*p.filled/(p.leverage||1)):0;
  // Gate.io real account, the alert only (user 2026-12-19 "왜 결과값이 다를까?"): a size no fill of the scalp's own orders
  // shows (closed outside them) was estimated above at the quote read after (PONSUSDT: told -$58.14, Gate -$37.99). The
  // CLOSED alert then gives Gate's own result of the trade when the account book already shows the close. The ledger row,
  // the day stop and the journal are not changed here (the usual settle books the venue result 150 s later).
  const guessed=rest>1e-12&&!ghost,noOwnFill=guessed&&!fills.length&&this.execMode==='LIVE'&&this.config.venue==='GATEIO';
  const venue=guessed&&this.execMode==='LIVE'&&this.config.venue==='GATEIO'&&!p.manualSeen&&!p.otherSideSeen&&typeof cl.income==='function'
   ?await withTimeout(this.#venueCloseResult(p),4000):null;
  const alertNet=venue?venue.netUSD:row.netUSD;
  const roePct=marginBase>0?+(alertNet/marginBase*100).toFixed(2):null;
  const adds=scalpAddCount(p);
  this.#event('CLOSED',{symbol:p.symbol,direction:p.direction,reason,netUSD:alertNet,...(venue?{netSource:'EXCHANGE'}:guessed&&this.execMode==='LIVE'&&this.config.venue==='GATEIO'?{netSource:'ESTIMATE_PRICE_AFTER'}:{}),...(noOwnFill?{noOwnFill:true}:{}),tp:tpFilled,adds,...(partialSplit?{partialSplit}:{}),...(p.pumpQuick?{trigger:p.trigger,pumpQuick:{holdMin:p.pumpQuick.holdMin}}:{}),...(isLadder(p)?{management:p.management,step:p.ladder.filled,of:p.ladder.units.length}:{}),holdMs:row.holdMs,entry:p.avg,roePct,peakRoePct:pos(p.trailPeakRoePct)??null,...(p.scalpScore?{score:p.scalpScore.score,grade:p.scalpScore.grade}:{})});
  // 취소 대기: the ids whose cancel failed are kept and their coin read at once (the venue may already have removed them:
  // a filled stop, or BingX cancelling a closed position's TP / SL itself). Told when one may still be live (read failed
  // or the cancel refused again); a cancel sent again is confirmed by the next check before the id is dropped.
  let cleanupPending=false;
  if(failedExits.length){
   this.#queuePendingCancels(p,failedExits);
   await this.#sweepPendingCancels({venueSymbol:vs}).catch(()=>{});
   const left=this.store.pendingCancels.filter(x=>x.positionId===p.id);
   cleanupPending=left.length>0;
   if(left.some(x=>x.lastError))this.#event('CANCEL_FAILED',{symbol:p.symbol,direction:p.direction,reason:verifyCleanup?'MANUAL_CLOSE_CLEANUP':'CLOSE_CLEANUP',count:left.length});
  }
  return cleanupPending;
 }
 /** Gate.io real account, for the CLOSED alert only: the account book of this coin from the trade's entry to now, when it
  * already holds a realized row from the last time the position was seen open on (the close itself). Else null. */
 async #venueCloseResult(p){
  const seen=pos(p.exchangePosition?.at);if(!seen)return null;
  const from=(Number(p.createdAt)||Number(p.openedAt)||seen)-2000,to=this.now();
  const data=await this.client.income({symbol:p.venueSymbol,startTime:from,endTime:to,limit:1000});
  const list=Array.isArray(data)?data:Array.isArray(data?.list)?data.list:Array.isArray(data?.data)?data.data:[];
  const rows=list.filter(y=>y?.symbol===p.venueSymbol&&Number(y.time)>=from&&Number(y.time)<=to);
  if(!rows.some(y=>y.incomeType==='REALIZED_PNL'&&Number(y.time)>=seen-1500))return null;
  const sum=t=>rows.filter(y=>y.incomeType===t).reduce((s,y)=>s+(Number(y.income)||0),0),r=v=>Math.round(v*1e4)/1e4;
  const pnlUSD=r(sum('REALIZED_PNL')),feeUSD=r(sum('TRADING_FEE')),fundingUSD=r(sum('FUNDING_FEE'));
  return {source:'EXCHANGE',pnlUSD,feeUSD,fundingUSD,netUSD:r(pnlUSD+feeUSD+fundingUSD)};
 }
 /** BingX fund flow (realized PnL + fees + funding) of this trade's symbol and lifetime, read after the close.
  * Not for a trade whose lane ever held a manual quantity (manual first, real account; review 2026-12-01): the symbol's
  * rows then carry the user's own closes (and BingX realizes on the blended average), so the fill estimate of the scalp's
  * own size and fees stays — as with a hedge position on the other side. Else a manual gain hid a scalp loss from the
  * realized day stop (and a manual loss stopped the scalp). */
 async #settle(x){
  // A ghost (#clearGhost) on the real account keeps its estimate: it closed at an unknown time, and the coin's fund flow
  // over its whole life could hold a manual trade.
  if(typeof this.client.income!=='function'||x.otherSideSeen||x.manualSeen||x.ghost&&this.execMode==='LIVE')return;
  // Manual and scalp apart: the Gate.io account book is per coin, not per owner, so the window is kept tight around the
  // scalp's own entry and close (a manual trade on the same coin just before or after is not booked to the scalp).
  // A ghost's window is kept within the last 6.5 days (the venue reads fund flow a week at a time).
  const apart=this.#manualApart(),from=Math.max((x.createdAt||x.closedAt)-(apart?2000:30000),x.ghost?x.closedAt-6.5*86400000:-Infinity),to=Math.min(this.now(),x.closedAt+(apart?10000:120000));
  const data=await this.client.income({symbol:x.venueSymbol,startTime:from,endTime:to,limit:1000});
  const list=Array.isArray(data)?data:Array.isArray(data?.list)?data.list:Array.isArray(data?.data)?data.data:[];
  x.settleTries=(x.settleTries||0)+1;
  const rows=list.filter(y=>y?.symbol===x.venueSymbol&&Number(y.time)>=from&&Number(y.time)<=to);
  const hasRealized=rows.some(y=>y.incomeType==='REALIZED_PNL');
  // BingX VST omits REALIZED_PNL rows when a position closes at $0 realized PnL (frozen VST mark), emitting only TRADING_FEE / FUNDING_FEE.
  const hasTestnetCloseFeeOnly=!hasRealized&&this.config.mode==='TESTNET'&&x.settleTries>=SETTLE_TRIES&&rows.some(y=>y.incomeType==='TRADING_FEE'&&Number(y.time)>=(Number(x.closedAt)||0)-30000);
  if(!hasRealized&&!hasTestnetCloseFeeOnly)return;
  const sum=t=>rows.filter(y=>y.incomeType===t).reduce((s,y)=>s+(Number(y.income)||0),0),r=v=>Math.round(v*1e4)/1e4;
  x.realized={source:'EXCHANGE',pnlUSD:r(sum('REALIZED_PNL')),feeUSD:r(sum('TRADING_FEE')),fundingUSD:r(sum('FUNDING_FEE'))};x.realized.netUSD=r(x.realized.pnlUSD+x.realized.feeUSD+x.realized.fundingUSD);
  x.netUSD=x.realized.netUSD;x.netSource='EXCHANGE';
  const ps=scalpPartialSplit(x);if(ps)x.partialSplit=ps;
 }
 /** Win rate / PF / net over all closed scalps, and per side (bySide.LONG / bySide.SHORT). */
 // Over every trade: the journal plus the closed trades not yet written to it (the store keeps only the last 300).
 stats(){const every=[...this.journalRows,...this.store.closed.filter(x=>!x.journaled)];
  // 알림 역매매·단기 trades are kept out of every scalp figure below (byTrigger aside) and counted on their own (pumpQuick).
  const list=every.filter(x=>!isPumpQuick(x)),quick=every.filter(isPumpQuick);const all=this.#stats(list);all.bySide=Object.fromEntries(SCALP_SIDES.map(d=>[d,this.#stats(list.filter(x=>(x.direction||'LONG')===d))]));
  all.byKind=Object.fromEntries(Object.values(SCALP_KINDS).map(k=>[k,this.#stats(list.filter(x=>(x.kind||SCALP_KINDS.MOVE)===k))]));
  all.byTrigger=Object.fromEntries(Object.values(SCALP_TRIGGERS).map(k=>[k,this.#stats(every.filter(x=>(x.trigger||SCALP_TRIGGERS.SCAN)===k))]));
  // By grade of the entry total on today's edges (B 70 / B+ 75 / A 80 / A+ 85 / S 90, 2026-11-25); the saved letter when no total.
  const gradeOf=x=>{const t=num(x.scoreTotal??x.scalpScore?.score??x.score?.score);return t!==null?scalpScoreGrade(t,this.config):(x.scoreGrade??x.scalpScore?.grade??x.score?.grade)};
  all.byGrade=Object.fromEntries(SCALP_GRADES.map(g=>[g,this.#stats(list.filter(x=>gradeOf(x)===g))]));
  // TRADER_LADDER (from 2026-11-24) and the management before it, apart.
  all.byManagement=Object.fromEntries(Object.values(SCALP_MANAGEMENTS).map(k=>[k,this.#stats(list.filter(x=>(x.management||SCALP_MANAGEMENTS.CURRENT)===k))]));
  // 고래 매물대 (user 2026-11-25 09:51): +5 / 0 / −5 / 확인 불가(자료 없음·80 % 미만) apart, and the trades without a zone record
  // (before it, the old window rule's included) apart as unmeasured, to check it later.
  const whaleOf=x=>x.whaleSplit??whaleSplitOf(x.scalpScore??x.score);
  all.byWhaleCvd=Object.fromEntries(WHALE_STATS_KEYS.map(k=>[k,this.#stats(list.filter(x=>whaleOf(x)===k))]));
  const experiment=list.filter(x=>x.scaleIn?.version===SCALP_SCALE_IN.version);
  const repeated=list.filter(x=>x.scaleIn?.version===SCALP_REPEAT_SCALE_IN.version);
  all.scaleIn={closed:experiment.length,filled:experiment.filter(x=>x.scaleIn.fillQty>0).length};
  all.repeatedScaleIn={closed:repeated.length,filled:repeated.filter(x=>x.scaleIn.count>0).length,adds:repeated.reduce((n,x)=>n+(x.scaleIn.count||0),0)};
  all.pumpQuick={...this.#stats(quick),bySide:Object.fromEntries(SCALP_SIDES.map(d=>[d,this.#stats(quick.filter(x=>(x.direction||'LONG')===d))]))};return all}
 /** Read only, for 실계좌 준비 점검 (ready_check.mjs): the same trades and scaled net as stats(), one row each. */
 readinessRows(){return [...this.journalRows,...this.store.closed.filter(x=>!x.journaled)].filter(x=>!isPumpQuick(x)).map(x=>this.#readinessRow(x))}
 /** 알림 역매매·단기 trades only, the same row shape (ready_check.mjs PUMP_QUICK group). */
 pumpQuickReadinessRows(){return [...this.journalRows,...this.store.closed.filter(x=>!x.journaled)].filter(isPumpQuick).map(x=>this.#readinessRow(x))}
 #readinessRow(x){return {direction:x.direction||'LONG',netUSD:(Number(x.netUSD)||0)*this.#displayScaleFor(x),closedAt:x.closedAt??null,openedAt:x.openedAt??null,closeReason:x.closeReason??null,management:x.management||SCALP_MANAGEMENTS.CURRENT}}
 #stats(list){
  const n=list.length,scaled=list.map(x=>({x,net:(Number(x.netUSD)||0)*this.#displayScaleFor(x)}));
  const wins=scaled.filter(r=>r.net>0),gross=wins.reduce((t,r)=>t+r.net,0),loss=-scaled.filter(r=>r.net<0).reduce((t,r)=>t+r.net,0);
  const today=kstDay(this.now()),reasons={};for(const x of list)reasons[x.closeReason]=(reasons[x.closeReason]||0)+1;
  const todayRows=scaled.filter(r=>kstDay(r.x.closedAt)===today);
  const ordered=[...scaled].sort((a,b)=>(Number(a.x.closedAt??a.x.openedAt)||0)-(Number(b.x.closedAt??b.x.openedAt)||0));
  let cum=0,peak=0,maxDd=0,peakAtDd=0,firstAt=null,firstCapitalUSD=null;
  for(const r of ordered){
   const ts=Number(r.x.closedAt??r.x.openedAt);
   if(Number.isFinite(ts)&&ts>0&&(firstAt===null||ts<firstAt))firstAt=ts;
   if(firstCapitalUSD===null){const cap=pos(r.x.capitalBasisUSD);if(cap)firstCapitalUSD=+cap.toFixed(2)}
   cum+=r.net;if(cum>peak)peak=cum;
   const dd=cum-peak;if(dd<maxDd){maxDd=dd;peakAtDd=peak}
  }
  return {trades:n,wins:wins.length,grossProfitUSD:+gross.toFixed(2),grossLossUSD:+loss.toFixed(2),winRatePct:n?+(wins.length/n*100).toFixed(1):null,profitFactor:loss>0?+(gross/loss).toFixed(2):null,netUSD:+scaled.reduce((t,r)=>t+r.net,0).toFixed(2),
   maxDrawdownUSD:n?+maxDd.toFixed(2):null,maxDrawdownPeakUSD:n?+peakAtDd.toFixed(2):null,firstAt,firstCapitalUSD,
   todayTrades:todayRows.length,todayWins:todayRows.filter(r=>r.net>0).length,
   todayNetUSD:+todayRows.reduce((t,r)=>t+r.net,0).toFixed(2),closeReasons:reasons};
 }
 #scoreSummary(){
  const minScore=Number(this.config.minScore??SCALP_SCORE_DEFAULTS.minScore)||SCALP_SCORE_DEFAULTS.minScore;
  const nearFloor=Math.max(0,minScore-5);
  let nearMiss=0,low=0;
  for(const x of this.store.skips){
   if(x?.reason!=='SCORE_BELOW_MINIMUM')continue;
   const sc=num(x.score);
   if(sc!==null&&sc>=nearFloor)nearMiss++;else low++;
  }
  const st=this.stats();
  const passed=SCALP_GRADES.reduce((t,g)=>t+(st.byGrade?.[g]?.trades||0),0)+this.store.open.filter(p=>p?.scalpScore).length;
  return {minScore,nearFloor,passed,nearMiss,low};
 }
 status(){
  const c=this.config,g=this.#gate();
  return {strategy:SCALP_EXEC_STRATEGY,...(c.pilot?{pilot:c.pilot,pilotDay:this.store.pilotDay}:{}),...(c.venue==='GATEIO'?{directionPreference:currentPreference(this.store)}:{}),mode:c.mode,refused:c.refused,armed:this.armed,scanning:this.scanning===true,blocked:this.#blocked(),killSwitch:g.reason==='KILL_SWITCH',credentials:Boolean(this.client),
   // moveWindow / extremeWithin (detector defaults) and the guard thresholds: shown in the reason glossary (text only).
   settings:{interval:c.interval,sides:c.sides,moveWindow:SCALP_DEFAULTS.moveWindow,extremeWithin:SCALP_DEFAULTS.extremeWithin,...c.settings,squeezeFundingPct:c.squeezeFundingPct,squeezeOiChange30mPct:c.squeezeOiChange30mPct,btcGuard5mPct:SCALP_BTC_GUARD_5M_PCT,btcGuard15mPct:SCALP_BTC_GUARD_15M_PCT,btcGuardRelease5mPct:c.btcGuardRelease5mPct??SCALP_BTC_GUARD_RELEASE_5M_PCT,autoShiftTargets:c.autoShiftTargets!==false,maxSameSide:c.maxSameSide??4,trendFilter:c.trendMode==='on',trendMode:c.trendMode,minNetRR:c.minNetRR,maxHoldMin:c.stopLossEnabled===false?null:c.maxHoldMs/60000,
    earlyTakeProfitMin:c.stopLossEnabled===false?(c.earlyFallbackMin??PROFIT_ONLY_EARLY_EXIT_MIN):EARLY_TAKE_PROFIT_MS/60000,profitHoldTargetMin:c.stopLossEnabled===false?SCALP_PROFIT_HOLD_TARGET_MIN:null,minProfitRoePct:c.stopLossEnabled===false?(c.minProfitRoePct??SCALP_MIN_PROFIT_ROE_PCT):null,partialTakeFrac:c.partialTakeFrac??SCALP_PARTIAL_TAKE_FRAC,profitOnlyMaxHoldMin:c.profitOnlyMaxHoldMin??240,makerEntry:c.makerEntry!==false,makerExit:c.makerExit!==false,adaptiveLeverage:c.adaptiveLeverage!==false,profitOnlyTargetMarginPct:c.profitOnlyTargetMarginPct??SCALP_PROFIT_ONLY_TARGET_MARGIN_PCT,
    reversalRecheckMin:REVERSAL_RECHECK_MS/60000,riskPct:c.riskPct,maxOpen:c.maxOpen,leverage:c.leverage,
    maxMarginPct:c.maxMarginPct,maxTotalMarginPct:this.budget?this.budget.marginCapPct:c.maxTotalMarginPct,dailyLossPct:this.budget?this.budget.dailyLossPct:c.dailyLossPct,dailyRealizedLossPct:this.budget?null:c.dailyRealizedLossPct??null,sharedBudget:Boolean(this.budget),maxDriftPct:c.maxDriftPct,driftMovePct:c.driftMovePct,stopKeepPct:c.stopKeepPct,maxDriftAtr:c.maxDriftAtr,universeSize:c.universeSize,balanceCapUSD:c.balanceCapUSD||null,capitalBasis:c.capitalBasis||'EQUITY',
    zoneSignals:c.zoneSignals===true,zoneMinMovePct:c.zoneMinMovePct,zoneTouchPct:c.zoneTouchPct,pumpAlerts:c.pumpAlerts!==false&&(c.mode==='TESTNET'||(c.mode==='LIVE'&&c.allowLive===true)),pumpStrategy:this.#pumpStrategy(),pumpImmediate:this.#pumpStrategy()===SCALP_PUMP_STRATEGIES.IMMEDIATE,pumpWatchMin:this.#pumpStrategy()===SCALP_PUMP_STRATEGIES.TWO_PCT?(c.twoPctWatchMin??TWO_PCT_DEFAULTS.watchMin):PUMP_WATCH_MIN,
    // 알림 역매매·단기 (TESTNET only): on / off as it acts now, and its fixed settings.
    pumpQuick:this.#pumpQuickOn(),pumpQuickSides:[...(c.pumpQuickSides||[])],pumpQuickHoldMin:c.pumpQuickHoldMin??PUMP_QUICK_DEFAULTS.holdMin,pumpQuickTpPct:c.pumpQuickTpPct??PUMP_QUICK_DEFAULTS.tpPct,pumpQuickSlPct:c.pumpQuickSlPct??PUMP_QUICK_DEFAULTS.slPct,
    pumpQuickMarginUSD:c.pumpQuickMarginUSD??PUMP_QUICK_DEFAULTS.marginUSD,pumpQuickLeverage:c.pumpQuickLeverage??PUMP_QUICK_DEFAULTS.leverage,pumpQuickMaxDelaySec:c.pumpQuickMaxDelaySec??PUMP_QUICK_DEFAULTS.maxDelaySec,
    twoPctLeverage:c.twoPctLeverage??TWO_PCT_DEFAULTS.leverage,twoPctMinBodyPct:c.twoPctMinBodyPct??TWO_PCT_DEFAULTS.minBodyPct,twoPctMinNetRR:c.twoPctMinNetRR??TWO_PCT_DEFAULTS.minNetRR,twoPctPartialTpRR:c.twoPctPartialTpRR??TWO_PCT_DEFAULTS.partialTpRR,twoPctMaxTpRR:c.twoPctMaxTpRR??TWO_PCT_DEFAULTS.maxTpRR,twoPctMaxTpDistPct:c.twoPctMaxTpDistPct??TWO_PCT_DEFAULTS.maxTpDistPct,twoPctMinStopPct:c.twoPctMinStopPct??TWO_PCT_DEFAULTS.minStopPct,twoPctMaxStopPct:c.twoPctMaxStopPct??TWO_PCT_DEFAULTS.maxStopPct,twoPctMaxStopRoePct:c.twoPctMaxStopRoePct??TWO_PCT_DEFAULTS.maxStopRoePct,twoPctWatchMin:c.twoPctWatchMin??TWO_PCT_DEFAULTS.watchMin,twoPctLossCooldownMin:c.twoPctLossCooldownMin??TWO_PCT_DEFAULTS.lossCooldownMin,twoPctWinCooldownMin:c.twoPctWinCooldownMin??TWO_PCT_DEFAULTS.winCooldownMin,
    minScore:c.minScore??SCALP_SCORE_DEFAULTS.minScore,highScore:c.highScore??SCALP_SCORE_DEFAULTS.highScore,highScoreSizeMult:c.highScoreSizeMult??SCALP_SCORE_DEFAULTS.highSizeMult,scoreTierSizing:c.scoreTierSizing!==false,scoreTiers:{...(c.scoreTiers??SCALP_SCORE_TIERS)},scoreTierMults:{...(c.scoreTierMults??SCALP_SCORE_TIER_MULTS)},scoreUnifiedMove:c.scoreUnifiedMove!==false,maxScaleInAdds:c.maxScaleInAdds??2,
    emergencyStopRoePct:c.emergencyStopRoePct??75,hardStopRoePct:c.hardStopRoePct??0,minFreeAccountMarginPct:c.minFreeAccountMarginPct??0,maxSpreadPct:c.maxSpreadPct??0,preFundingWindowMin:c.preFundingWindowMin??0,preFundingExtremePct:c.preFundingExtremePct??0,catalystGuard:c.catalystGuard!==false,scaleInRetrySlippagePct:c.scaleInRetrySlippagePct??SCALP_REPEAT_SCALE_IN.retrySlippagePct,scaleInMarketFallback:c.scaleInMarketFallback!==false,
    defensiveAddRoePct:c.defensiveAddRoePct??40,defensiveBouncePct:c.defensiveBouncePct??0.4,defensiveForceRoePct:c.defensiveForceRoePct??55,scaleInMinStepPct:c.scaleInMinStepPct??SCALP_REPEAT_SCALE_IN.minStepPct,scaleInMaxStepPct:c.scaleInMaxStepPct??SCALP_REPEAT_SCALE_IN.maxStepPct,scaleInSteps:SCALP_REPEAT_SCALE_IN.stepRs.slice(0,2),scaleInMults:SCALP_REPEAT_SCALE_IN.qtyMultipliers.slice(0,2),
    orderflowBoost:c.orderflowBoost!==false,orderflowOiBonus:c.orderflowOiBonus??5,orderflowCvdBonus:c.orderflowCvdBonus??5,orderflowCvdSizeMult:c.orderflowCvdSizeMult??1.5,
    whaleCvd:c.whaleCvd!==false,whaleCvdBonus:c.whaleCvdBonus??WHALE_CVD_DEFAULTS.bonus,whaleCvdMinSharePct:c.whaleCvdMinSharePct??WHALE_CVD_DEFAULTS.minSharePct,whaleCvdScale:c.whaleCvdScale??'auto',whaleCvdMaxPages:c.whaleCvdMaxPages??WHALE_CVD_DEFAULTS.maxPages,whaleCvdWindowMin:WHALE_CVD_DEFAULTS.maxWindowMs/60000,whaleCvdMinPurpleUSD:WHALE_CVD_DEFAULTS.minPurpleUSD,whaleCvdFixedPurpleUSD:100_000,whaleCvdFixedBrownUSD:1_000_000,
    whaleZoneHours:c.whaleZoneHours??WHALE_ZONE_DEFAULTS.lookbackHours,whaleZoneMaxPages:c.whaleZoneMaxPages??WHALE_ZONE_DEFAULTS.maxPages,whaleZoneBinAtrMult:WHALE_ZONE_DEFAULTS.binAtrMult,whaleZoneBinPct:WHALE_ZONE_DEFAULTS.binPctFallback,
    whaleZoneNearAtrMult:WHALE_ZONE_DEFAULTS.nearAtrMult,whaleZoneNearPct:WHALE_ZONE_DEFAULTS.nearPctFallback,whaleZoneTopN:WHALE_ZONE_DEFAULTS.topN,whaleZoneFloorPurpleMult:WHALE_ZONE_DEFAULTS.floorPurpleMult,
    whaleZoneFloorSharePct:WHALE_ZONE_DEFAULTS.floorSharePct,whaleZoneMinCoveragePct:WHALE_ZONE_DEFAULTS.minCoveragePct,whaleZoneMaxStaleSec:WHALE_ZONE_DEFAULTS.maxStaleMs/1000,whaleZoneRefreshMin:WHALE_ZONE_DEFAULTS.storeTtlMs/60000,
    sessionWeighting:c.sessionWeighting!==false,sessionEuMult:c.sessionEuMult??0.5,sessionUsMult:c.sessionUsMult??1.15,euBlockCounterTrend:c.euBlockCounterTrend!==false,
    bounceSizing:c.bounceSizing!==false,bounceThresholdPct:c.bounceThresholdPct??20,bounceHighMult:c.bounceHighMult??1.35,bounceLowMult:c.bounceLowMult??0.8,
    symbolLossCooldownMin:c.symbolLossCooldownMin??120,symbolDailyMaxLosses:c.symbolDailyMaxLosses??2,...(c.strictEntry===true?{strictEntry:true}:{}),
    // 고착 해소 (SCALP_STUCK_RULES): the thresholds of this executor's mode, for the reason glossary.
    ...(r=>({stuckGlobalMin:SCALP_STUCK_RULES.globalMs/60000,stuckAlertMin:SCALP_STUCK_RULES.alertMs/60000,stuckClearMin:r.clearMs/60000,stuckCheckEveryMin:r.checkEveryMs/60000,stuckConfirmations:r.confirmations,stuckSpanMin:r.spanMs/60000,stuckLiveScope:this.execMode==='LIVE'}))(this.#stuckRules()),
    scaleIn:c.scaleIn===true,scaleInMarginRatio:c.stopLossEnabled===false?null:1,stopLossEnabled:c.stopLossEnabled!==false,repeatedScaleIn:c.scaleIn===true&&c.stopLossEnabled===false&&this.#management()!==SCALP_MANAGEMENTS.LADDER,
    // TRADER_LADDER (scalp_ladder.mjs): the settings the screen and the reason glossary show.
    management:this.#management(),managementConfigured:c.management??SCALP_MANAGEMENTS.LADDER,managementSince:this.managementScope().since,
    ladderSteps:[...(c.ladderSteps??TRADER_LADDER.steps)],ladderTotalUnits:(c.ladderSteps??TRADER_LADDER.steps).reduce((s,v)=>s+Number(v||0),0),ladderCapShare:c.ladderCapShare??TRADER_LADDER.capShare??1,
    ladderShortSizeMult:this.execMode==='LIVE'?scalpLadderSideMult(c,'SHORT'):1,ladderSpacingMinPct:c.ladderSpacingMinPct??TRADER_LADDER.spacingMinPct,ladderSpacingAtrMult:c.ladderSpacingAtrMult??TRADER_LADDER.spacingAtrMult,
    ladderTpNetPct:c.ladderTpNetPct??TRADER_LADDER.tpNetPct,pumpLadderTpNetPct:c.pumpLadderTpNetPct??2,ladderMaxHoldMin:c.ladderMaxHoldMin??TRADER_LADDER.maxHoldMin,ladderMaxHoldHours:+((c.ladderMaxHoldMin??TRADER_LADDER.maxHoldMin)/60).toFixed(1),
    ladderFullStepMaxHoldHours:+((c.ladderFullStepMaxHoldMin??TRADER_LADDER.fullStepMaxHoldMin)/60).toFixed(1),
    // Screen text only (2026-12-16 UI audit): the partial take and the runner the ladder really uses.
    ladderPartialTrail:c.ladderPartialTrail===true,ladderPartialPct:c.ladderPartialPct??null,ladderTrailPct:c.ladderTrailPct??null,ladderRunnerMaxHoldMin:c.ladderRunnerMaxHoldMin??null,euShortMinScore:Number(c.euShortMinScore)||0,
    shortMinMovePct:Number(c.shortMinMovePct)||0,crimeGuardMode:c.crimeGuardMode??'off',crimeGuardMinScore:Number(c.crimeGuardMinScore)||75,ladderDelayMinStep:Number(c.ladderDelayMinStep??(this.execMode==='LIVE'?3:2)),ladderDelayMs:Number(c.ladderDelayMs)||5000,
    ladderFinalLineRoePct:c.emergencyStopRoePct??75,ladderFullStepFinalLineRoePct:c.ladderFullStepFinalLineRoePct??(this.execMode==='LIVE'?(c.emergencyStopRoePct??75):TRADER_LADDER.fullStepFinalLineRoePct),ladderZoneTouchPct:TRADER_LADDER.zoneTouchPct,ladderZoneMinRejections:TRADER_LADDER.zoneMinRejections,ladderZoneBoost:TRADER_LADDER.zoneBoost,ladderSource:{...TRADER_LADDER.source}},
   pumpWatch:[...this.pumpWatch.values()].map(w=>({symbol:w.symbol,direction:w.direction,until:w.until,tries:w.tries,lastReason:w.lastReason??null})),
   pumpQuickQueue:[...this.quickQueue.values()].map(q=>({symbol:q.symbol,direction:q.direction,alertAt:q.alertAt})),
   // 취소 대기 per coin (no order ids): new entries on these coins wait until the venue no longer lists the orders.
   pendingCancels:[...this.store.pendingCancels.reduce((m,x)=>{const k=x.symbol||x.venueSymbol,g=m.get(k)||{symbol:k,count:0,since:x.at};g.count++;g.since=Math.min(g.since,x.at);m.set(k,g);return m},new Map()).values()],
   universe:{count:this.universe.length,watchlist:this.config.watchlist,refreshedAt:this.universeAt||null,top:this.universe.slice(0,12).map(u=>u.symbol)},lastScan:this.lastScan,coverage:this.coverageStatus(),funds:this.funds,dailyStop:this.store.dailyStop,dayStopPaused:this.store.dayStopPaused===true,
   blockedKo:scalpReasonKo(this.#blocked()),positions:this.store.open.map(({steps,exchangePosition,marketExit,...p})=>({...p,...(marketExit?{marketExitPending:true}:{}),details:scalpPositionDetails({...p,steps,exchangePosition},this.now(),this.config.venue||'BINGX'),...(isLadder(p)?{ladderView:this.#ladderView(p)}:{})})),
   closed:this.store.closed.slice(-SCREEN_CLOSED).reverse().map(({steps,exchangePosition,...x})=>{const partialSplit=x.partialSplit??scalpPartialSplit(x);return {...x,adds:scalpAddCount({steps,...x}),margin:scalpMargin(x),closeReasonKo:scalpCloseReasonLabel(x),...(partialSplit?{partialSplit}:{})}}),stats:this.stats(),
   scoreSummary:this.#scoreSummary(),
   // The thresholds the last 고래 매물대 read used (alt-scaled purple edge, floor, bin, K, coverage), for the rule line.
   whaleZoneLast:this.whaleZoneLast??null,
   skipCounts:Object.entries(this.store.skipCounts).map(([reason,count])=>({reason,label:scalpReasonKo(reason),count})).sort((a,b)=>b.count-a.count),
   skips:this.store.skips.slice(-20).reverse().map(x=>({...x,label:scalpReasonKo(x.reason)})),events:this.store.events.slice(-30).reverse()};
 }
 /** Compact whitelisted runtime and 5m scan heartbeat for reports (no secrets or order ids). */
 runtimeSummary(){
  const c=this.config,ls=this.lastScan;
  const short=v=>v==null?null:String(v).replace(/\d{9,}/g,'#').slice(0,80);
  const num=v=>v==null||v===''||!Number.isFinite(Number(v))?null:+Number(v).toFixed(4);
  const skipCounts=Object.fromEntries(Object.entries(this.store.skipCounts||{}).filter(([,v])=>Number.isFinite(Number(v))&&Number(v)>0).slice(0,30));
  return {
   mode:c.mode,armed:this.armed,...(c.venue==='GATEIO'?{userPaused:this.store.userPaused===true,directionPreference:currentPreference(this.store)}:{}),blocked:this.#blocked(),scanning:this.scanning===true,
   // Today's day-loss stop and whether it is what switched entries off (open real-account ladders then keep adding).
   dailyStop:this.store.dailyStop?{day:this.store.dailyStop.day??null,lossUSD:num(this.store.dailyStop.lossUSD),basisUSD:num(this.store.dailyStop.equity)}:null,dayStopPaused:this.store.dayStopPaused===true,
   trendMode:c.trendMode,minScore:c.minScore??SCALP_SCORE_DEFAULTS.minScore,highScore:c.highScore??SCALP_SCORE_DEFAULTS.highScore,scoreTiers:{...(c.scoreTiers??SCALP_SCORE_TIERS)},highScoreSizeMult:c.highScoreSizeMult??SCALP_SCORE_DEFAULTS.highSizeMult,scoreUnifiedMove:c.scoreUnifiedMove!==false,
   symbolLossCooldownMin:c.symbolLossCooldownMin??120,symbolDailyMaxLosses:c.symbolDailyMaxLosses??2,makerEntry:c.makerEntry!==false,scoreSummary:this.#scoreSummary(),
   aiLensRecord:c.mode==='TESTNET'&&c.wyckoffRecord===true&&Boolean(this.signalsFile),scaleInEnabled:c.scaleIn,stopLossEnabled:c.stopLossEnabled,
   repeatedScaleIn:c.scaleIn&&!c.stopLossEnabled&&this.#management()!==SCALP_MANAGEMENTS.LADDER,management:this.#management(),open:this.store.open.length,
   pumpQuick:{on:this.#pumpQuickOn(),sides:[...(c.pumpQuickSides||[])],holdMin:c.pumpQuickHoldMin??PUMP_QUICK_DEFAULTS.holdMin,tpPct:c.pumpQuickTpPct??PUMP_QUICK_DEFAULTS.tpPct,slPct:c.pumpQuickSlPct??PUMP_QUICK_DEFAULTS.slPct,marginUSD:c.pumpQuickMarginUSD??PUMP_QUICK_DEFAULTS.marginUSD,leverage:c.pumpQuickLeverage??PUMP_QUICK_DEFAULTS.leverage,open:this.store.open.filter(isPumpQuick).length},
   ...(this.gateSyncFault?{gateSync:{since:this.gateSyncFault.since,failures:this.gateSyncFault.failures,lastCode:this.gateSyncFault.lastCode}}:{}),
   ladderPositions:this.store.open.filter(isLadder).map(p=>({symbol:p.symbol,direction:p.direction,step:p.ladder.filled,of:p.ladder.units.length,state:p.ladder.state,lastReason:short(p.ladder.lastReason),lastDetail:short(p.ladder.lastDetail),pending:Boolean(p.ladder.pending),
    ...(c.venue==='GATEIO'?{hardStopPrice:pos(p.hardStopPrice),hardStopSeenAt:pos(p.hardStopSeenAt),positionSeenAt:pos(p.exchangePosition?.at)}:{}),
    initialMarginUSD:num(p.initialMarginUSD),unitMarginUSD:num(p.ladder.unitMarginUSD),reserveMarginUSD:num(p.ladder.reserveMarginUSD),reserveRiskUSD:num(p.ladder.reserveRiskUSD),capitalBasisUSD:num(p.capitalBasisUSD),
    // Record only (Sung 2026-12-16 "기록해줘"): the real fills and the next add price, so the report can be compared with Gate 가상.
    ...ladderReportPrices(this.#ladderView(p))})),
   // The size basis in force and the last balance read (2026-12-01: remote check of the real-account scalp's sizing).
   ...(c.pilot?{pilot:c.pilot,pilotDay:this.store.pilotDay}:{}),
   sizing:{capitalBasis:c.capitalBasis||'EQUITY',balanceCapUSD:Number(c.balanceCapUSD)>0?Number(c.balanceCapUSD):null,maxMarginPct:c.maxMarginPct,maxTotalMarginPct:this.budget?this.budget.marginCapPct:c.maxTotalMarginPct,
    dailyLossPct:this.budget?this.budget.dailyLossPct:c.dailyLossPct,dailyRealizedLossPct:this.budget?null:c.dailyRealizedLossPct??null,basisUSD:num(this.funds?.equity),accountAvailableUSD:num(this.funds?.accountAvailable),accountEquityUSD:num(this.funds?.accountEquity),fundsAt:this.funds?.at??null},
   ...(c.mode==='TESTNET'&&!c.stopLossEnabled?{profitHoldTargetMin:SCALP_PROFIT_HOLD_TARGET_MIN,profitCheckStartsMin:0,earlyFallbackMin:c.earlyFallbackMin??PROFIT_ONLY_EARLY_EXIT_MIN,minProfitRoePct:c.minProfitRoePct??SCALP_MIN_PROFIT_ROE_PCT,partialTakeFrac:c.partialTakeFrac??SCALP_PARTIAL_TAKE_FRAC,profitOnlyMaxHoldMin:c.profitOnlyMaxHoldMin??240,minMovePct:c.settings?.minMovePct??null}:{}),
   stopRetirementPending:this.store.open.filter(p=>p.stopRetirementError).length,
   // 고착 해소 (SCALP_STUCK_RULES): each unresolved position, whether it stops every entry (ALL) or its coin only (SYMBOL),
   // and the last read of its coin (no order ids).
   unresolved:this.store.open.filter(p=>this.#stuckKind(p)).map(p=>{const kind=this.#stuckKind(p),s=p.stuck?.kind===kind?p.stuck:null,since=Number(s?.since)>0?Number(s.since):this.#stuckSince(p,kind);
    return {symbol:p.symbol,direction:p.direction,kind,sinceMin:Math.round((this.now()-since)/60000),scope:this.#unresolvedBlocksAll(p)?'ALL':'SYMBOL',
     lastReason:short(p.marketExit?.lastReason),checks:Number(s?.checks)||0,flatStreak:Number(s?.flatStreak)||0,lastResult:s?.lastResult??null,lastCheckAt:s?.lastCheckAt??null,alerted:Boolean(s?.alertedAt),
     ...(p.marketExit?{exitRetries:Number(p.marketExit.retries)||0,exitChunkQty:Number(p.marketExit.chunkQty)||null,exitAttemptQty:Number(p.marketExit.attempt?.qty)||null,exitRefused:short(p.marketExit.attempt?.refused)??null,
      exitLog:(p.marketExit.log||[]).slice(-12).map(e=>({...e,...(e.msg?{msg:short(e.msg)}:{})}))}:{})}}),
   pendingCancels:this.store.pendingCancels.length, // 취소 대기 (count only, no order ids)
   openAdds:this.store.open.reduce((n,p)=>n+scalpAddCount(p),0),
    ...(c.scaleIn&&!c.stopLossEnabled?{
     availableMarginUSD:this.funds?.available??null,
     maxPositionMarginPct:c.maxMarginPct,
     scaleInPositions:this.store.open.map(p=>{
      const a=p.scaleIn,position=p.exchangePosition;
      return {symbol:p.symbol,direction:p.direction,status:p.status,
       state:a?.state??null,adds:a?.count??0,reason:short(a?.reason),lastReason:short(a?.lastReason),checkedBucket:a?.checkedBucket??null,
       mark:pos(position?.markPrice),positionCheckedAt:position?.at??null,trigger:a?.version===SCALP_REPEAT_SCALE_IN.version?pos(this.#repeatTrigger(p)):null,
       size:pos(p.size),filled:pos(p.filled),partialExit:p.everReduced===true,partialProfitTaken:p.scaleInPartialTaken===true,trailPeakRoePct:p.trailPeakRoePct==null?null:num(p.trailPeakRoePct),exitPending:Boolean(p.earlyTakeProfit||p.exitReason==='EARLY_TAKE_PROFIT'),
       stopRetirementPending:Boolean(p.stopRetirementError)};
     }),
    }:{}),
   ...(this.tradfiStatus?{tradfi:this.tradfiStatus}:{}),universeCount:this.universe.length,universeRefreshedAt:this.universeAt||null,
   lastScan:ls?{at:ls.at??null,bucket:ls.bucket??null,checked:ls.checked??0,failed:ls.failed??0,
    lastFailure:short(ls.lastFailure),rateLimited:ls.rateLimited??0,signals:ls.signals??0,
    zoneSignals:ls.zoneSignals??0,rechecked:ls.rechecked??0,entered:ls.entered??0,error:short(ls.error),
    barCloseAt:ls.barCloseAt??null,startedAt:ls.startedAt??null,finishedAt:ls.finishedAt??null,startLagMs:ls.startLagMs??null,durationMs:ls.durationMs??null,
    firstSignalLagMs:ls.firstSignalLagMs??null,wsBars:ls.wsBars??0,restBars:ls.restBars??0,aheadReads:ls.aheadReads??0,wsSource:ls.wsSource??null,
    confirmReads:ls.confirmReads??0,confirmMismatched:ls.confirmMismatched??0,confirmChanged:ls.confirmChanged??0,confirmFailed:ls.confirmFailed??0,cacheNonCandidates:ls.cacheNonCandidates??0,cacheNearMiss:ls.cacheNearMiss??0,
    // 지연 계측 (record only): coins kept after the prefilter, time in candle reads (paced gaps included) and in candidates
    // (detection -> the scan moves on: checks, reads, entry), the number of candidates.
    prefiltered:ls.prefiltered??null,readMs:ls.readMs??0,considerMs:ls.considerMs??0,candidates:ls.candidates??0}:null,
   skipCounts,
  };
 }
 /** status() with fresh marks for open positions (public BingX price, cached) and a recent balance (bounded wait so slow/429 venue reads never stall /api/live/overview). */
 async liveStatus({fundsTimeoutMs=2000}={}){
  const marks=Promise.all(this.store.open.filter(p=>p.size>0&&p.avg>0).map(async p=>{
   // On TESTNET (BingX VST), markOf() returns live mainnet price which can diverge sharply from VST venue marks; keep the venue mark.
   if(this.config.mode==='TESTNET'&&pos(p.exchangePosition?.markPrice))return;
   const m=pos(await withTimeout(this.markOf(p.venueSymbol),3000));
   if(m){p.mark=p.tickerPrice=m;p.unrealized=dirOf(p.direction)*(m-p.avg)*p.size;p.markAt=this.now();trackExcursion(p,m,this.now())}
  }));
  let fundsWait=null;
  if(this.client&&!(this.now()-(this.funds?.at||0)<15000)){
   if(!this.#liveFundsPending)this.#liveFundsPending=this.#funds().catch(()=>null).finally(()=>{this.#liveFundsPending=null});
   fundsWait=withTimeout(this.#liveFundsPending,fundsTimeoutMs);
  }
  await Promise.all([marks,fundsWait]);
  return this.status();
 }
}
