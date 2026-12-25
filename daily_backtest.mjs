// Daily automated backtest & parameter drift check for the TRADER_LADDER reversal scalp (user 2026-12-02; v2 2026-12-08).
// Runs once per KST day at 03:30 KST (and once shortly after a start when the last report was empty or made by an older
// replay), replays the logged scan signals on real BingX 5m candles with the settings the executors run with now
// (scalp_executor.mjs scalpLiveExecConfig / scalpExecConfig: ladder steps, spacing, TP, partial + runner, hold caps, final
// line, grade / session sizing, EU short floor), persists the report for the dashboard and posts a Korean digest to the
// Crime Radar Telegram channel. Public candles only: no orders, no keys, no account reads.
//
// v2 (2026-12-08): the scan signals are written one file per KST day (scalp_journal.mjs signalsPath:
// scalp-signals-YYYY-MM-DD.jsonl, real account scalp-signals-live-YYYY-MM-DD.jsonl, rotated <name>.1.jsonl), so v1, which
// read only scalp-signals.jsonl / scalp-signals-live.jsonl, found no signal at all (lastReport signalsLoaded 0 every day).
// The replay values come from the executor configs (no copy of them here), and the report is split by side / session /
// grade / ladder step with the final-line count and loss, fees and funding, 7d / 14d / all, and the short-side variants.
// v3 (2026-12-08): the 8 h full-step cap counts from the last fill (scalp_ladder ladderHoldDeadline, as the executor), and
// the EU short floor follows the executor default (0 = off); the alternative compares the floor the other way round.
// v4 (2026-12-08): three short-risk alternatives (shortLastStep4 2·2·4·4, shortHighTier1x SHORT A+/S at 1.0x, and both);
// the package results do not change (the version makes the server run the replay once again after a start).
// v5 (2026-12-08, after the real-account INITUSDT short closed at the full-step final line −75 % ROE for −$149 on ~$642):
// four risk-reduction alternatives on the real-account package — finalLine60 / finalLine50 (the line after the last step
// at −60 / −50 % ROE on the average, both sides; the line before it, the spacing and the 8 h / 24 h caps unchanged),
// size07 (the ladder budget x 0.7 under the unchanged per-symbol cap) and size07FinalLine60 — and, for every summary of the
// package and the alternatives, the worst trade and the drawdown of the cumulative net as % of the replay capital
// (replayCapitalUSD). The package results and the existing alternatives do not change (pinned on the v4 output).
// v6 (2026-12-08 23:45, user "1번(실계좌만 숏 0.5배)으로 진행"): the real-account executor cuts a SHORT ladder's budget to
// SCALP_LIVE_SHORT_SIZE_MULT (default 0.5), so its package reads that cut (sideMult.SHORT, the v5 shortHalf definition: on the
// grade x session multiplier, before the 1 / capShare cap) and the package result is now v5's shortHalf. The alternative is
// the other way round so it never compounds (0.25x): "숏 1.0배 (이전)" while the package cuts, "숏 비중 0.5x" when it does
// not (SCALP_LIVE_SHORT_SIZE_MULT=1). The testnet package keeps 1 (its executor has no cut).
// v7 (2026-12-09, user approved 09:51 KST): the exposure comparison (report.exposure, a second Telegram message) on the
// real-account package — maxSide2, deep3BlockSide, deep4BlockSide, maxSide2Deep3 (new entries only), budgetEntryX /
// budgetEntryAddX (a pre-trade loss budget: today's closed loss + the open ladders' reserveRiskUSD + the new ladder's, X % of
// the replay capital; the second one also holds adds and replays the ladder stopped there), softPause5 / 7 and size07 as the
// fair reference — with the worst trade, the intraday drawdown on 5m closes (unrealized included), the worst KST day, net / PF,
// the blocked entries / adds and what they made alone, step 3 / 4 counts, for the whole period and its front / back halves,
// and a judge table. Every trade is replayed bar by bar side by side (ladderReplayStepper, the simulateLadderReplay arithmetic
// unchanged); the package results, the alternatives above, the warnings and the first message do not change (pinned on v6).
// v8 (2026-12-10, #512): the testnet package follows the testnet executor's v8 ladder ([1,2,3,6], 16 h / 4 h, 20 % / 0.4 %,
// full-step line −60 %, short move ≥ 3.5 %); the real-account package keeps its pinned values (scalpLiveExecConfig).
// v9 (2026-12-10, user approved 09:26 KST): the loss-day comparison A / B / C on the real-account package (report.abc, a third
// Telegram message) — A the package as it runs, B the final ladder budget (after the 1 / capShare cap) x 0.7 so every grade
// and side is exactly 0.7x (size07, x 0.7 before the cap, listed next to it), C = B with the RSI-extreme item at 0 points (the
// replay total − its RSI points; the entry gate, the grade and the grade size again on that score, A's signals only) — with
// the days whose intraday low (5m closes, unrealized included) / close reached −3 % / −5 % of the day's start value, the worst
// three days and the exposure metrics, for the whole period, its halves and the new period from a fixed KST day. Replay only;
// every earlier value, row and message stays as it was (pinned on the v6 / v7 goldens).
// v11 (2026-12-11, user approved): four replay-only alternatives on the real-account package, appended after the others —
// the runner trail at 0.25 / 0.4 x ATR(1H) % (0.3~1.5 %) and the first ladder entry 1.5 / 2 x its units. The package, every
// earlier alternative and row stay as they were; the version bump replaces today's report once after the deploy (catch-up).
import fs from 'node:fs';
import path from 'node:path';
import {buildStudyPool,runStrategyStudy,STUDY_DIMS} from './strategy_study.mjs';
import {scoreScalpSetup,scalpScoreGrade,SCALP_SCORE_DEFAULTS,SCALP_SCORE_TIERS,SCALP_SCORE_TIER_MULTS} from './scalp_reversal.mjs';
import {WHALE_ZONE_RULE} from './whale_zones.mjs';
import {TRADER_LADDER,SCALP_MANAGEMENTS,atrPct,ladderSpacing,ladderTpPrice,shouldDelayLadderAdd,ladderHoldDeadline,ladderReserve,ladderNextAdd,ladderZoneBoost} from './scalp_ladder.mjs';
import {SCALP_EXEC_COSTS,scalpExecConfig,scalpLiveExecConfig,scalpAdaptiveLeverage,scalpScoreTierMultiplier,scalpLadderSideMult} from './scalp_executor.mjs';
import {memoryPeakTracker} from './memory_monitor.mjs';

const KST_MS=9*3600_000,MIN=60_000,HOUR=3600_000,DAY=86400_000,BAR_MS=5*MIN,FUNDING_MS=8*HOUR;
const finiteMove=v=>v!==null&&v!==undefined&&!(typeof v==='string'&&v.trim()==='')&&Number.isFinite(Number(v))?Number(v):null;
/** True only when direction is SHORT and movePct is a confirmed finite number strictly below minPct (null/missing is false). */
export const isShortMoveConfirmedBelow=(s,minPct=3.5)=>{if(s?.direction!=='SHORT')return false;const m=finiteMove(s.movePct);return m!==null&&m<minPct};
/** True only when direction is SHORT and movePct is missing / non-finite. */
export const isShortMoveMissing=s=>s?.direction==='SHORT'&&finiteMove(s.movePct)===null;
export const DAILY_BACKTEST_FILE='daily-backtest-state.json';
/** Bumped when the loader or the replay changes: a report made by another version is replaced once after a start. */
export const DAILY_BACKTEST_VERSION=11;
/** Catch-up runs cut short by a restart are tried again on the next start, at most this many times a KST day. */
export const CATCH_UP_MAX_ATTEMPTS=3;
/** Normalized budget: the whole ladder of an A-grade entry outside the EU session = $100 margin. */
export const REPLAY_BASE_BUDGET_USD=100;
export const DAILY_BACKTEST_DEFAULTS=Object.freeze({
 lookbackDays:14,         // "current" window (the Telegram headline)
 maxLookbackDays:35,      // "all": as far back as the signal files go, capped
 maxSignals:1500,
 cooldownMs:60*MIN,       // v1 rule kept: one signal per symbol per hour after the filters
 minSignalAgeMs:30*MIN,   // v1 rule kept: the newest 30 minutes are left out
 preWindowMs:16*HOUR,     // 5m candles before a signal for ATR(14) of 1H candles (the ladder spacing)
 maxBarsPerRequest:1000,
 requestGapMs:1100,       // bingx_market.mjs BINGX_MIN_INTERVAL_MS: at most ~1 backtest read a second
 maxRequests:900,
 maxWaitBusyMs:180_000,   // waits while a scalp scan runs (the scan's paced queue goes first)
 catchUpDelayMs:180_000,  // the server starts the one catch-up run this long after it starts
});
// Skip reasons the latest code applies on market data the log has but the replay cannot recompute (orderflow, news, BTC
// shock, the venue price): a signal recorded with one of them stays skipped. Capacity / account reasons (same side, held
// symbol, margin, balance, order errors) are not kept: the replay applies its own one-position-per-coin, max-open,
// same-side and loss-cooldown rules. EU_SESSION_* and the score are recomputed from the recorded inputs.
export const REPLAY_KEPT_SKIPS=Object.freeze(['SHORT_SQUEEZE_GUARD','LONG_SQUEEZE_GUARD','BTC_PUMP_GUARD','BTC_DUMP_GUARD','CATALYST_BULLISH_NO_SHORT',
 'CATALYST_BEARISH','PRE_FUNDING_EXTREME','SPREAD_TOO_WIDE','PRICE_DRIFT','PRICE_UNAVAILABLE','CONTRACT_UNAVAILABLE','ZONE_NOT_TOUCHED','ZONE_DATA_UNAVAILABLE']);
/** Executor behaviour this replay does not reproduce (listed in every report). */
export const REPLAY_UNSIMULATED=Object.freeze([
 '메이커 우선 진입·추매·익절(PostOnly 대기 후 시장가/IOC) — 재생은 모든 체결을 테이커 0.06%로 계산(보수적, 실제 메이커 0.02%)',
 '실계좌 추매 IOC 1.1% 한도·여유 증거금 40%·종목 20%/전체 한도 대기(60초 뒤 재확인) — 재생은 레벨에 닿으면 바로 체결',
 '강한 4H·1D 매물대·고래 매물대 추매 위치와 2배 단계(ladderZoneBoost) — 재생은 간격 자리만',
 '3·4단계 추매 지연의 실시간 CVD 조건 — 재생은 5분봉 역방향 장대봉 조건만(그 봉 종가 사용, 봉 안 순서는 모름)',
 '마지막 선·트레일은 마크 가격·몇 초 주기 점검 후 시장가 — 재생은 5분봉 고저가에 닿으면 그 가격(갭이면 시가)',
 '실계좌 거래소 비상 손절 −85% ROE·스프레드·펀딩 직전 가드·하루 손실 정지·공동 한도 — 재생은 $100 정규화로 계좌 한도 없음',
 '펀딩은 8시간마다 0.01%를 방향과 무관하게 비용으로 가정(실제 부호·크기 미반영)',
 '스캔 전에 막힌 신호(동시 같은 방향·보유 종목)는 기록된 신호봉 종가로 진입, 그 뒤 가드(스퀴즈·호재·가격 이탈)는 모름',
 '1시간 ATR은 BingX 5분봉을 묶어 계산(실행기는 Binance 1시간봉)',
 '거래소 최소 주문 수량·명목가 — 재생은 $100 정규화라 최소 주문이 없음(실계좌 숏 축소 사다리가 최소 미만이면 실행기는 크기를 키우지 않고 건너뜀)',
]);

export function kstParts(ts=Date.now()){
 const d=new Date(Number(ts)+KST_MS);
 return {day:d.toISOString().slice(0,10),hour:d.getUTCHours(),minute:d.getUTCMinutes()};
}
const kstDay=ts=>kstParts(ts).day;
/** The executor's sessions (scalpSessionMultiplier, UTC 08-14 EU / 14-24 US / 00-08 Asia) in KST hours. */
export function sessionOfTs(ts){
 const {hour}=kstParts(ts);
 if(hour>=17&&hour<23)return 'EUROPE';
 if(hour>=9&&hour<17)return 'ASIA';
 return 'US';
}
const num=v=>{if(v===null||v===undefined||v==='')return null;const n=Number(v);return Number.isFinite(n)?n:null};
const pos=v=>{const n=num(v);return n!==null&&n>0?n:null};
const r2=v=>Number.isFinite(v)?Math.round(v*100)/100:0;
const dirOf=d=>d==='LONG'?1:d==='SHORT'?-1:0;

function toBingxSym(sym){
 const x=String(sym||'').replace(/[-_\s]/g,'').toUpperCase();
 return x.endsWith('USDT')?`${x.slice(0,-4)}-USDT`:sym;
}
/** One public BingX 5m kline read (fallback when the server does not pass its paced reader). */
export async function fetchBingx5mBars(symbol,startMs,endMs,{fetchFn=globalThis.fetch,timeoutMs=8000,limit=200}={}){
 if(typeof fetchFn!=='function')return null;
 const ctrl=new AbortController();
 const timer=setTimeout(()=>ctrl.abort(),timeoutMs);
 timer.unref?.();
 try{
  const url=`https://open-api.bingx.com/openApi/swap/v3/quote/klines?symbol=${encodeURIComponent(toBingxSym(symbol))}&interval=5m&startTime=${Math.floor(startMs)}&endTime=${Math.floor(endMs)}&limit=${Math.max(1,Math.min(1000,Math.floor(limit)||200))}`;
  const r=await fetchFn(url,{signal:ctrl.signal});
  if(!r?.ok)return null;
  const j=await r.json();
  if(!Array.isArray(j?.data))return null;
  return normalizeBars(j.data);
 }catch{
  return null;
 }finally{
  clearTimeout(timer);
 }
}
/** Bars as {t,o,h,l,c} sorted by open time, one per open time: BingX objects ({time,open,..}), rows [t,o,h,l,c,...] or bars. */
export function normalizeBars(list){
 const m=new Map();
 for(const b of Array.isArray(list)?list:[]){
  const x=Array.isArray(b)?{t:+b[0],o:+b[1],h:+b[2],l:+b[3],c:+b[4]}:{t:Number(b?.t??b?.time),o:Number(b?.o??b?.open),h:Number(b?.h??b?.high),l:Number(b?.l??b?.low),c:Number(b?.c??b?.close)};
  if([x.t,x.o,x.h,x.l,x.c].every(Number.isFinite)&&x.c>0&&x.h>=x.l)m.set(x.t,x);
 }
 return [...m.values()].sort((a,b)=>a.t-b.t);
}
/** The 5m bars of one symbol packed in one Float64Array (t, o, h, l, c per bar: 40 bytes a bar instead of about 150 for a
 * {t,o,h,l,c} object; memory, 2026-12-09). Made from normalizeBars output; bars(from, to) gives the same objects back (the
 * same numbers, the same key order) for the replay, one trade's range at a time. */
export class PackedBars{
 constructor(list=[]){
  const n=Array.isArray(list)?list.length:0;
  this.length=n;this.data=new Float64Array(n*5);
  for(let i=0;i<n;i++){const b=list[i],k=i*5;this.data[k]=b.t;this.data[k+1]=b.o;this.data[k+2]=b.h;this.data[k+3]=b.l;this.data[k+4]=b.c}
 }
 t(i){return this.data[i*5]}
 get firstT(){return this.length?this.data[0]:null}
 get lastT(){return this.length?this.data[(this.length-1)*5]:null}
 /** Index of the first bar with open time >= t (firstIndexAtOrAfter on the packed times). */
 indexAtOrAfter(t){let lo=0,hi=this.length;while(lo<hi){const mid=(lo+hi)>>1;if(this.data[mid*5]<t)lo=mid+1;else hi=mid}return lo}
 bars(from=0,to=this.length){
  const a=Math.max(0,from),z=Math.min(this.length,to),out=new Array(Math.max(0,z-a)),d=this.data;
  for(let i=a;i<z;i++){const k=i*5;out[i-a]={t:d[k],o:d[k+1],h:d[k+2],l:d[k+3],c:d[k+4]}}
  return out;
 }
}
/** The bars one signal's replay can read, from a symbol's PackedBars: from the start of the hour 20 h before the signal
 * (atr1hFromBars' first bar) to the first bar at or after the signal + the hold cap (cfg.maxHoldMin), that bar included.
 * The stepper closes a trade at the first bar at or after its hold deadline (ladderHoldDeadline: never later than entry +
 * maxHoldMin), so it never reads past that bar, and the entry index, the ATR and every step see the same bars as with the
 * whole list: the replay rows are the same (tests/daily_backtest_memory.test.mjs). No hold cap, or a signal time that is
 * not a positive number: the whole list. */
export function replayBarRange(packed,sig,cfg){
 if(!packed||!packed.length)return null;
 const at=Number(sig?.at),maxMin=pos(replayParams(cfg).maxHoldMin);
 if(!(Number.isFinite(at)&&at>0))return packed.bars();
 const from=packed.indexAtOrAfter(Math.floor((at-20*HOUR)/HOUR)*HOUR);
 const to=maxMin?Math.min(packed.length,packed.indexAtOrAfter(at+maxMin*MIN)+1):packed.length;
 return packed.bars(from,to);
}

// ---- Replay settings from the executor configs -----------------------------------------------------------------------
/** The values the ladder replay uses, read from an executor config (scalpExecConfig / scalpLiveExecConfig, .env applied). */
export function ladderReplayConfig(c={},{name=null}={}){
 const n=(v,d)=>num(v)??d;
 const steps=Array.isArray(c.ladderSteps)&&c.ladderSteps.length>=2?c.ladderSteps.map(Number):[...TRADER_LADDER.steps];
 const sessionOn=c.sessionWeighting!==false;
 const management=(c.management??SCALP_MANAGEMENTS.LADDER)===SCALP_MANAGEMENTS.LADDER&&c.stopLossEnabled!==true?SCALP_MANAGEMENTS.LADDER:SCALP_MANAGEMENTS.CURRENT;
 return {
  name,management,
  steps,capShare:n(c.ladderCapShare,TRADER_LADDER.capShare),
  // The per-symbol margin cap (% of the size basis): the ladder budget is maxMarginPct x capShare of it (replayCapitalUSD).
  maxMarginPct:n(c.maxMarginPct,null),
  spacingMinPct:n(c.ladderSpacingMinPct,TRADER_LADDER.spacingMinPct),spacingAtrMult:n(c.ladderSpacingAtrMult,TRADER_LADDER.spacingAtrMult),
  finalLineRoePct:n(c.emergencyStopRoePct,75),
  ...(pos(c.ladderFullStepFinalLineRoePct)&&Number(c.ladderFullStepFinalLineRoePct)<n(c.emergencyStopRoePct,75)?{fullStepFinalLineRoePct:Number(c.ladderFullStepFinalLineRoePct)}:{}),
  tpNetPct:n(c.ladderTpNetPct,TRADER_LADDER.tpNetPct),
  partialTrail:c.ladderPartialTrail===true,partialPct:n(c.ladderPartialPct,20),trailPct:n(c.ladderTrailPct,0.4),runnerMaxHoldMin:n(c.ladderRunnerMaxHoldMin,120),
  maxHoldMin:n(c.ladderMaxHoldMin,TRADER_LADDER.maxHoldMin),fullStepMaxHoldMin:n(c.ladderFullStepMaxHoldMin,TRADER_LADDER.fullStepMaxHoldMin),
  delayAdverse:c.ladderDelayAdverse!==false,delayMinStep:n(c.ladderDelayMinStep,2),
  leverage:n(c.leverage,10),adaptiveLeverage:c.adaptiveLeverage!==false,
  sessionWeighting:sessionOn,sessionEuMult:sessionOn?n(c.sessionEuMult,0.5):1,
  // The side budget multiplier the executor applies (scalp_executor scalpLadderSideMult; the real account's SHORT cut, the
  // testnet 1): simulateLadderReplay puts it on the grade x session multiplier before the 1 / capShare cap, as planLadder.
  sideMult:{SHORT:scalpLadderSideMult(c,'SHORT')},
  scoreTierSizing:c.scoreTierSizing!==false,scoreTierMults:{...(c.scoreTierMults??SCALP_SCORE_TIER_MULTS)},scoreTiers:{...(c.scoreTiers??SCALP_SCORE_TIERS)},
  minScore:n(c.minScore,SCALP_SCORE_DEFAULTS.minScore),
  euShortMinScore:n(c.euShortMinScore,0),euBlockCounterTrend:sessionOn&&c.euBlockCounterTrend!==false,
  blockBShort:c.blockBShort===true, // #487 (2026-12-08): B-grade SHORT blocked, B-grade LONG kept
  shortMinMovePct:n(c.shortMinMovePct,0),
  sides:Array.isArray(c.sides)?[...c.sides]:['LONG','SHORT'],
  maxOpen:n(c.maxOpen,0),maxSameSide:n(c.maxSameSide,0),maxOpenWhenAdding:n(c.maxOpenWhenAdding,0),
  symbolLossCooldownMin:n(c.symbolLossCooldownMin,120),symbolDailyMaxLosses:n(c.symbolDailyMaxLosses,2),
  takerRate:SCALP_EXEC_COSTS.takerRate,
  // scalp_executor #ladderPlan reservePct: spread + slippage + one funding (TP price and the runner's breakeven).
  reservePct:(SCALP_EXEC_COSTS.spreadBps+SCALP_EXEC_COSTS.slippageBps)/1e4+SCALP_EXEC_COSTS.fundingRate,
  fundingRate:SCALP_EXEC_COSTS.fundingRate,
 };
}
/** The two packages the executors run with by default (code defaults, no .env). */
export function defaultReplayPackages(){
 return {live:ladderReplayConfig(scalpLiveExecConfig({}),{name:'live'}),testnet:ladderReplayConfig(scalpExecConfig({}),{name:'testnet'})};
}
let DEFAULT_LIVE=null;
const defaultLive=()=>DEFAULT_LIVE??=defaultReplayPackages().live;
/** Replay options: a ladderReplayConfig, or v1 keys (tpNetPct, partialPct, trailPct, euMult, delay34, units, maxHoldMin,
 * runnerMaxMin, spacingMinPct) applied over the real-account defaults. */
export function replayParams(opts={}){
 const base=opts&&Array.isArray(opts.steps)&&opts.takerRate!=null?{...opts}:{...defaultLive(),...(opts||{})};
 if(opts?.units)base.steps=[...opts.units];
 if(opts?.euMult!=null)base.sessionEuMult=Number(opts.euMult);
 if(opts?.delay34!=null)base.delayAdverse=opts.delay34!==false;
 if(opts?.runnerMaxMin!=null)base.runnerMaxHoldMin=Number(opts.runnerMaxMin);
 if(opts?.partialPct!=null&&opts.partialTrail==null)base.partialTrail=Number(opts.partialPct)>0&&Number(opts.partialPct)<100;
 return base;
}
/** The size basis (the real account: the available margin read at the entry, SCALP_LIVE_CAPITAL_BASIS) in replay dollars:
 * the executor's ladder budget is basis x maxMarginPct % x capShare (scalp_executor #ladderPlan symbolCapUSD), and that
 * budget of an A-grade entry outside the EU session is REPLAY_BASE_BUDGET_USD, so basis = $100 / (maxMarginPct % x capShare)
 * (real account 40 % x 0.8: $312.50; testnet 20 % x 0.5: $1,000). null when the config has no per-symbol cap. */
export function replayCapitalUSD(cfg){
 const m=pos(cfg?.maxMarginPct),s=pos(cfg?.capShare);
 return m&&s?+(REPLAY_BASE_BUDGET_USD/(m/100*s)).toFixed(4):null;
}
/** The longest hold the study's settings use (its maxHoldMin values and the package's), for the bar windows. */
const STUDY_DIMS_MAXHOLD=base=>({a:Math.max(...STUDY_DIMS.maxHoldMin),b:Number(base?.maxHoldMin)||0});
/** v11: the ladder units with the first step x mult (the later steps unchanged). */
export const firstStepUnits=(steps,mult)=>steps.map((u,i)=>i===0?+(u*mult).toFixed(4):u);
/** The v5 risk-reduction alternatives (smaller size / earlier final line), listed again with their risk in the digest. */
export const RISK_ALT_KEYS=Object.freeze(['finalLine60','finalLine50','size07','size07FinalLine60']);
/** Alternative shortHighTier1x / shortRiskCombo (replay only): SHORT A+ and S at the A multiplier 1.0. */
export const SHORT_HIGH_TIER_1X=Object.freeze({SHORT:Object.freeze({'A+':1,S:1})});
/** The package's SHORT budget multiplier (sideMult.SHORT; 1 when none). */
export const packageShortMult=cfg=>{const m=num(cfg?.sideMult?.SHORT);return m!==null&&m>0?Math.min(1,m):1};
/** The SHORT-size alternative to a package (v6): the package cuts SHORT (the real account since 2026-12-08) -> "숏 1.0배 (이전)"
 * at 1.0; it does not -> v5's "숏 비중 0.5x" at 0.5. The side multiplier is replaced, never multiplied (no 0.25x). */
export function shortSideAlt(base){
 const cut=packageShortMult(base)<1;
 return cut?{key:'shortFull',label:'숏 1.0배 (이전)',cfg:{...base,sideMult:{...(base?.sideMult||{}),SHORT:1}}}
  :{key:'shortHalf',label:'숏 비중 0.5x',cfg:{...base,sideMult:{...(base?.sideMult||{}),SHORT:0.5}}};
}
/** The ladder steps with the last one at most `units` (alternative shortLastStep4: 2·2·4·6 -> 2·2·4·4). */
export function shortLastStepUnits(steps,units=4){
 const s=(Array.isArray(steps)?steps:[]).map(Number);
 return s.length?[...s.slice(0,-1),Math.min(s.at(-1),units)]:s;
}
/** Grade, tier multiplier and the ladder size multiplier (grade x EU session) of a signal, as scalp_executor #ladderPlan.
 * cfg.tierMultsBySide (replay alternatives only, no executor setting) replaces the grade multiplier of one side's grades,
 * e.g. {SHORT:{'A+':1,S:1}}; without it (every executor package) the result is the executor's. */
export function replaySizing(score,session,cfg,direction=null){
 const grade=Number.isFinite(Number(score))?scalpScoreGrade(score,{minScore:cfg.minScore,scoreTiers:cfg.scoreTiers}):null;
 const tier=scalpScoreTierMultiplier(score,{scoreTierSizing:cfg.scoreTierSizing,scoreTierMults:cfg.scoreTierMults,minScore:cfg.minScore,scoreTiers:cfg.scoreTiers});
 const sideOver=direction?cfg.tierMultsBySide?.[direction]:null;
 const over=tier.active&&sideOver?pos(sideOver[tier.tier]):null;
 const tierMult=tier.active?(over??tier.mult):1;
 const euMult=session==='EUROPE'&&cfg.sessionWeighting!==false?Number(cfg.sessionEuMult)||1:1;
 const sizeMult=+(tierMult*euMult).toFixed(4);
 return {grade,tierMult,euMult,sizeMult};
}

// ---- Signal files ----------------------------------------------------------------------------------------------------
const SIGNAL_FILE_RE=/^scalp-signals(-live)?(?:-(\d{4}-\d{2}-\d{2}))?(\.1)?\.jsonl$/;
/** The scan signal files in `directory` (testnet and real account, per KST day, rotated .1 included) of the last
 * `lookbackDays` KST days; the legacy undated files too (their lines are filtered by time). */
export function scalpSignalFiles(directory,{now=Date.now(),lookbackDays=DAILY_BACKTEST_DEFAULTS.maxLookbackDays}={}){
 if(!directory||!fs.existsSync(directory))return [];
 const fromDay=kstDay(now-lookbackDays*DAY);
 let names=[];try{names=fs.readdirSync(directory)}catch{return []}
 return names.map(name=>{const m=SIGNAL_FILE_RE.exec(name);return m?{file:path.join(directory,name),name,venue:m[1]?'LIVE':'TESTNET',day:m[2]??null,rotated:Boolean(m[3])}:null})
  .filter(x=>x&&(!x.day||x.day>=fromDay))
  .sort((a,b)=>String(a.day).localeCompare(String(b.day))||a.name.localeCompare(b.name));
}
const sigKey=s=>`${String(s.symbol).toUpperCase()}|${s.direction}|${Number(s.barAt)||Number(s.at)||0}`;
const richness=s=>(s.entered===true?8:0)+(pos(s.plan?.entry)?4:0)+(s.score?2:0)+(s.evidence?1:0);
/** Read, keep the scan reversal signals (MOVE_REVERSAL / ZONE_REVERSAL, trigger SCAN) between now - lookbackDays and
 * now - minSignalAgeMs, one per symbol + side + signal candle (testnet and real account logs both hold the same scan). */
export function collectScalpSignals(directory,{now=Date.now(),lookbackDays=DAILY_BACKTEST_DEFAULTS.maxLookbackDays,minSignalAgeMs=DAILY_BACKTEST_DEFAULTS.minSignalAgeMs}={}){
 const files=scalpSignalFiles(directory,{now,lookbackDays});
 const cutoff=now-lookbackDays*DAY,latest=now-minSignalAgeMs;
 const stats={files:files.length,firstFile:files[0]?.name??null,lastFile:files.at(-1)?.name??null,lines:0,badLines:0,scanSignals:0,byVenue:{TESTNET:0,LIVE:0},duplicates:0,fromDay:null,toDay:null};
 const map=new Map();
 for(const f of files){
  let text='';try{text=fs.readFileSync(f.file,'utf8')}catch{continue}
  for(const line of text.split('\n')){
   if(!line.trim())continue;stats.lines++;
   let j;try{j=JSON.parse(line)}catch{stats.badLines++;continue}
   const kind=j?.kind||(j?.evidence?'MOVE_REVERSAL':null);
   if(kind!=='MOVE_REVERSAL'&&kind!=='ZONE_REVERSAL')continue;
   if(j.trigger&&j.trigger!=='SCAN')continue;
   if(!j.symbol||!dirOf(j.direction))continue;
   const at=num(j.at);if(at===null||at<cutoff||at>latest)continue;
   stats.scanSignals++;stats.byVenue[f.venue]++;
   const rec={...j,kind,venue:f.venue},k=sigKey(rec),prev=map.get(k);
   if(prev){stats.duplicates++;if(richness(rec)>richness(prev)||(richness(rec)===richness(prev)&&rec.at<prev.at))map.set(k,rec)}
   else map.set(k,rec);
  }
 }
 const signals=[...map.values()].sort((a,b)=>a.at-b.at);
 if(signals.length){stats.fromDay=kstDay(signals[0].at);stats.toDay=kstDay(signals.at(-1).at)}
 stats.signals=signals.length;
 return {signals,stats};
}
/** The score under today's rules: the recorded inputs scored again (scalp_simulator.mjs signalScoreOf) plus the recorded
 * OI / CVD bonus and the 고래 매물대 ±5 of a zone-rule record; the saved total when the record has no inputs. */
export function replayScore(sig,cfg={}){
 const saved=sig?.score??null,dir=sig?.direction;
 if(!sig?.evidence)return num(saved?.score);
 const trend4h=sig.trend4h??(sig.withTrend===true?(dir==='LONG'?'up':'down'):sig.withTrend===false?(dir==='LONG'?'down':'up'):null);
 const bonus=Math.max(0,num(saved?.oiBonus)??0)+Math.max(0,num(saved?.cvdBonus)??0)+(saved?.whaleCvd?.rule===WHALE_ZONE_RULE?(num(saved?.whaleBonus)??0):0);
 const base=scoreScalpSetup({direction:dir,evidence:sig.evidence,trend4h,btcTrend4h:sig.btcTrend4h??null,netRR:num(sig.plan?.netRR),config:{minScore:cfg.minScore,scoreTiers:cfg.scoreTiers}}).score;
 return Math.max(0,Math.min(100,base+bonus));
}
/** C of the loss-day comparison (v9): the RSI-extreme points inside replayScore's total — the item of the same recomputed
 * score when the record has its inputs (evidence: method EVIDENCE), else the saved breakdown's item (the total replayScore
 * reads then: SAVED_BREAKDOWN); {pts: null, method: 'UNSCORABLE'} when the record has neither (its score is kept). */
export function replayRsiExtremePts(sig,cfg={}){
 const dir=sig?.direction;
 if(sig?.evidence){
  const trend4h=sig.trend4h??(sig.withTrend===true?(dir==='LONG'?'up':'down'):sig.withTrend===false?(dir==='LONG'?'down':'up'):null);
  const r=scoreScalpSetup({direction:dir,evidence:sig.evidence,trend4h,btcTrend4h:sig.btcTrend4h??null,netRR:num(sig.plan?.netRR),config:{minScore:cfg.minScore,scoreTiers:cfg.scoreTiers}});
  return {pts:num(r.breakdown?.rsiExtreme)??0,method:'EVIDENCE'};
 }
 const p=num(sig?.score?.breakdown?.rsiExtreme);
 return p===null?{pts:null,method:'UNSCORABLE'}:{pts:p,method:'SAVED_BREAKDOWN'};
}
/** The entry filters of the latest code that the log lets us recompute, for one package. {ok, reason, sig}.
 * cfg.rsiExtremeOff (loss-day comparison C only, no executor setting): the score is replayScore − its RSI-extreme points
 * (replayRsiExtremePts; never above replayScore, so no signal below the gate gets in) and every score rule after it (the
 * gate, the EU floors, the B-grade SHORT block, the grade and its size) reads that score; the sig keeps scoreFull / rsiPts /
 * rescore. Without it (every package and every other alternative) nothing changes. */
export function prepareReplaySignal(rec,cfg){
 const direction=rec.direction,at=Number(rec.at),session=sessionOfTs(at);
 if(!cfg.sides.includes(direction))return {ok:false,reason:'SIDE_OFF'};
 if(rec.reason&&REPLAY_KEPT_SKIPS.includes(rec.reason))return {ok:false,reason:rec.reason};
 const full=replayScore(rec,cfg);
 const rsi=cfg.rsiExtremeOff===true&&full!==null?replayRsiExtremePts(rec,cfg):null;
 const score=rsi&&rsi.pts!==null?Math.max(0,full-rsi.pts):full;
 if(score===null)return {ok:false,reason:'NO_SCORE'};
 if(cfg.minScore>0&&score<cfg.minScore)return {ok:false,reason:'SCORE_BELOW_MINIMUM'};
 // scalp_executor: EU 4H counter-trend block, then the EU short floor (both need the session weighting and the score gate).
 if(cfg.minScore>0&&cfg.euBlockCounterTrend&&session==='EUROPE'&&rec.withTrend===false)return {ok:false,reason:'EU_SESSION_AGAINST_TREND'};
 if(cfg.minScore>0&&cfg.sessionWeighting!==false&&direction==='SHORT'&&session==='EUROPE'&&cfg.euShortMinScore>cfg.minScore&&score<cfg.euShortMinScore)return {ok:false,reason:'EU_SESSION_SHORT_MIN_SCORE'};
 // scalp_executor #487: a B-grade SHORT (score below the B+ tier) is skipped while B-grade LONG stays.
 if(cfg.minScore>0&&cfg.blockBShort&&direction==='SHORT'&&score<(Number(cfg.scoreTiers?.['B+'])||75))return {ok:false,reason:'B_GRADE_SHORT_BLOCKED'};
 // scalp_executor: skip confirmed SHORT moves strictly below shortMinMovePct (missing movePct stays allowed).
 if(Number(cfg.shortMinMovePct)>0&&isShortMoveConfirmedBelow({direction,movePct:rec.evidence?.movePct},Number(cfg.shortMinMovePct)))return {ok:false,reason:'SHORT_MOVE_TOO_SMALL'};
 const planned=pos(rec.plan?.entry),entry=planned??pos(rec.candle?.close)??pos(rec.evidence?.close);
 if(!entry)return {ok:false,reason:'NO_ENTRY_PRICE'};
 // scalp_executor scalpAdaptiveLeverage on the recorded 5m ATR, never above the recorded leverage (the venue maximum).
 let leverage=scalpAdaptiveLeverage({atr:pos(rec.atr),price:entry,baseLeverage:cfg.leverage,config:{adaptiveLeverage:cfg.adaptiveLeverage}});
 if(pos(rec.plan?.leverage))leverage=Math.min(leverage,Math.floor(Number(rec.plan.leverage)));
 const sizing=replaySizing(score,session,cfg,direction);
 const trend4h=rec.trend4h??(rec.withTrend===true?(direction==='LONG'?'up':'down'):rec.withTrend===false?(direction==='LONG'?'down':'up'):null);
 return {ok:true,sig:{key:sigKey(rec),symbol:rec.symbol,direction,at,barAt:num(rec.barAt),entry,leverage:Math.max(1,leverage),score,grade:sizing.grade,
  tierMult:sizing.tierMult,euMult:sizing.euMult,sizeMult:sizing.sizeMult,session,trend4h,btcTrend4h:rec.btcTrend4h??null,movePct:num(rec.evidence?.movePct),withTrend:rec.withTrend??null,kind:rec.kind,venue:rec.venue,
  source:planned&&rec.score?'EVALUATED':'PRE_SCORE_SKIP',recordedSpacingPct:pos(rec.plan?.spacingPct),entered:rec.entered===true,
  ...(rsi?{scoreFull:full,rsiPts:rsi.pts,rescore:rsi.method}:{})}};
}
/** Signals of one package after its filters and the per-symbol cooldown (v1 rule), newest maxSignals. */
export function selectReplaySignals(records,cfg,{cooldownMs=DAILY_BACKTEST_DEFAULTS.cooldownMs,maxSignals=DAILY_BACKTEST_DEFAULTS.maxSignals,recordExcluded=false}={}){
 const excluded={},excludedList=[],out=[],lastAt=new Map();
 const pushEx=(rec,reason,sig=null)=>{
  if(!recordExcluded)return;
  const sc=sig?.score??num(rec?.score?.score)??num(rec?.score);
  const gr=sig?.grade??rec?.score?.grade??null;
  const mv=sig?.movePct??num(rec?.evidence?.movePct);
  excludedList.push({at:Number(rec?.at)||0,symbol:rec?.symbol??'',direction:rec?.direction??null,reason,kind:rec?.kind??null,
   ...(sc!==null?{score:sc}:{}),...(gr?{grade:gr}:{}),...(mv!==null?{movePct:mv}:{}),
   ...(rec?.score?.breakdown&&typeof rec.score.breakdown==='object'?{breakdown:rec.score.breakdown}:{}),
   ...(rec?.detail?{detail:String(rec.detail).slice(0,160)}:{})});
 };
 for(const rec of records){
  const p=prepareReplaySignal(rec,cfg);
  if(!p.ok){excluded[p.reason]=(excluded[p.reason]||0)+1;pushEx(rec,p.reason);continue}
  const prev=lastAt.get(p.sig.symbol);
  if(prev!=null&&p.sig.at-prev<cooldownMs){excluded.COOLDOWN=(excluded.COOLDOWN||0)+1;pushEx(rec,'COOLDOWN',p.sig);continue}
  lastAt.set(p.sig.symbol,p.sig.at);out.push(p.sig);
 }
 const signals=out.length>maxSignals?out.slice(-maxSignals):out;
 if(out.length>maxSignals)excluded.MAX_SIGNALS=out.length-maxSignals;
 return recordExcluded?{signals,excluded,excludedList:excludedList.slice(-60)}:{signals,excluded};
}
/** v1 entry point kept: the signals the real-account package replays (array). */
export function loadRecentScalpSignals(directory,{lookbackDays=14,minScore=null,now=Date.now(),cooldownMs=DAILY_BACKTEST_DEFAULTS.cooldownMs,maxSignals=DAILY_BACKTEST_DEFAULTS.maxSignals,config=null}={}){
 const cfg={...(config??defaultLive()),...(minScore!=null?{minScore}:{})};
 const {signals}=collectScalpSignals(directory,{now,lookbackDays});
 return selectReplaySignals(signals,cfg,{cooldownMs,maxSignals}).signals;
}

// ---- Ladder replay -----------------------------------------------------------------------------------------------------
/** Index of the first bar with open time >= t (bars sorted). */
function firstIndexAtOrAfter(bars,t){let lo=0,hi=bars.length;while(lo<hi){const mid=(lo+hi)>>1;if(bars[mid].t<t)lo=mid+1;else hi=mid}return lo}
/** ATR(14) of the 1H candles built from 5m bars that closed before `at` (% of the last close; scalp_ladder atrPct). */
export function atr1hFromBars(bars,at){
 const hours=new Map();
 for(let i=firstIndexAtOrAfter(bars,Math.floor((at-20*HOUR)/HOUR)*HOUR);i<bars.length;i++){const b=bars[i];
  if(b.t+BAR_MS>at)break;
  const h=Math.floor(b.t/HOUR)*HOUR;let x=hours.get(h);
  if(!x){x={t:h,o:b.o,h:b.h,l:b.l,c:b.c,n:0};hours.set(h,x)}
  x.h=Math.max(x.h,b.h);x.l=Math.min(x.l,b.l);x.c=b.c;x.n++;
 }
 const rows=[...hours.values()].filter(x=>x.n>=10&&x.t+HOUR<=at).sort((a,b)=>a.t-b.t).map(x=>[x.t,x.o,x.h,x.l,x.c,0,x.t+HOUR-1]);
 return atrPct(rows,{n:14,now:at});
}
/** Spacing %: the executor's ladderSpacing on ATR(1H) from the bars, else the recorded spacing kept within today's floor and
 * cap, else the floor. */
export function replaySpacing(sig,bars,cfg,lev){
 // sig.atr1hPct: the same ATR worked out once by a caller that replays one signal many times (long study); null = none.
 const atr=sig&&sig.atr1hPct!==undefined?sig.atr1hPct:Array.isArray(bars)&&bars.length?atr1hFromBars(bars,sig.at):null;
 if(Number.isFinite(atr)&&atr>0)return {pct:ladderSpacing({atrPct:atr,leverage:lev,finalLineRoePct:cfg.finalLineRoePct,minPct:cfg.spacingMinPct,atrMult:cfg.spacingAtrMult}).spacingPct,source:'ATR_BARS',atrPct:+atr.toFixed(4)};
 const capPct=cfg.finalLineRoePct>0?TRADER_LADDER.spacingCapShare*cfg.finalLineRoePct/lev:Infinity;
 const rec=pos(sig.recordedSpacingPct??sig.spacingPct??sig.plan?.spacingPct);
 if(rec)return {pct:+Math.min(capPct,Math.max(cfg.spacingMinPct,rec)).toFixed(4),source:'RECORDED',atrPct:null};
 return {pct:+Math.min(capPct,cfg.spacingMinPct).toFixed(4),source:'MIN',atrPct:null};
}
const fundingCrossed=t=>t%FUNDING_MS===0;
/** The entry lies within 3 % of the entry bar's range: else the candles are not this contract's (another venue's scale, a
 * 1000x contract, a relisting) and the trade is not replayed. */
export const entryMatchesBar=(entry,bar)=>Boolean(bar)&&entry>=bar.l*0.97&&entry<=bar.h*1.03;
/** One signal through the ladder on 5m bars, normalized to REPLAY_BASE_BUDGET_USD x the ladder size multiplier.
 * Per bar: hold caps at the open (24 h from the entry; once every step is filled also 8 h from the last fill, the bar it
 * filled in; scalp_ladder ladderHoldDeadline, as the executor), adds at the spacing levels
 * (3rd / 4th held back on a strong adverse candle), the final line (-finalLineRoePct % ROE; before every step it is the
 * executor's EMERGENCY_ROE_STOP), then TP at average + tpNetPct % net (with an add in the same bar only when the close
 * is beyond it), a partial TP (partialPct %) leaves a runner on a fee-net breakeven stop trailing trailPct % from the peak.
 * Fees: taker on every fill, funding every 8 h on the open notional. reason OPEN = still open when the bars end at now.
 * cfg.sideMult[side] scales that side's budget on the grade x session multiplier, before the 1 / capShare cap (since v6 the
 * real-account package's SHORT cut, ladderReplayConfig; the executor's planLadder sizeMult in the same order).
 * Alternatives only: cfg.stepsBySide[side] replaces that side's steps on the same unit (budget / all units of cfg.steps),
 * cfg.tierMultsBySide (replaySizing) its grade multipliers,
 * cfg.budgetMult (size07) scales the ladder budget of both sides before the per-symbol cap (the executor's capShare x it,
 * maxMarginPct unchanged: SCALP_LIVE_LADDER_CAP_SHARE 0.8 -> 0.56), cfg.fullStepFinalLineRoePct (finalLine60 / 50) is the
 * line once every step is filled (the line before it, the spacing cap and the hold caps keep cfg.finalLineRoePct),
 * cfg.postCapBudgetMult (loss-day B / C) scales the budget after the cap (every grade and side by the same factor). */
export function simulateLadderReplay(sig,bars,opts={}){
 const st=ladderReplayStepper(sig,bars,opts);
 if(!st)return null;
 while(st.hasNext()){const r=st.step();if(r)return r}
 return st.finish();
}
/** simulateLadderReplay one bar at a time (v7: the exposure alternatives replay every taken trade side by side so a rule can
 * read the other positions; simulateLadderReplay runs it to the end, the same arithmetic in the same order). null when
 * simulateLadderReplay returns null. step(addGate) replays the next bar and returns the closed row or null; finish() is the
 * row of a trade still open after the last bar. addGate (alternatives only, never the package): ({t, step, entryBar}) =>
 * false holds that add, and the ladder adds nothing more (the skipped step and every later one), as the executor's STOPPED
 * ladder: the average, the quantity, the TP and the final line follow the filled steps (the line before the last step,
 * EMERGENCY_ROE_STOP), the 24 h cap stays and the 8 h full-step cap never starts (not every step filled); the row gets
 * addsStopped {at, step, skippedSteps}. state(): the position after the last replayed bar (initial: right after the entry). */
export function ladderReplayStepper(sig,bars,opts={}){
 const cfg=replayParams(opts);
 const dir=dirOf(sig?.direction);
 const entry=pos(sig?.entry)??pos(sig?.plan?.entry);
 if(!dir||!entry||!Array.isArray(bars)||!bars.length)return null;
 const at=Number(sig.at)||0,session=sig.session??sessionOfTs(at);
 const lev=Math.max(1,Math.min(cfg.leverage,pos(sig.leverage)??pos(sig.plan?.leverage)??cfg.leverage));
 const sp=pos(sig.spacingPct)&&sig.spacingSource?{pct:Number(sig.spacingPct),source:sig.spacingSource}:replaySpacing(sig,bars,cfg,lev);
 const sizeMult=num(sig.sizeMult)??replaySizing(num(sig.score)??num(sig.score?.score),session,cfg,sig.direction).sizeMult;
 const sideMult=num(cfg.sideMult?.[sig.direction])??1;
 // budgetMult (size07): the budget share x it under the same cap, so a grade the cap clips today (S 1.4 > 1 / 0.8) shrinks less.
 const budgetMult=pos(cfg.budgetMult);
 const capped=Math.min(budgetMult?sizeMult*sideMult*budgetMult:sizeMult*sideMult,cfg.capShare>0?1/cfg.capShare:Infinity);
 // postCapBudgetMult (loss-day comparison B / C, v9): the final budget after that cap x it, so every grade and side shrinks by
 // exactly the same factor (S LONG 1.25 -> 0.875 at 0.7, where size07 gives 0.98 = 0.784x). Unset: the budget as before.
 const postCap=pos(cfg.postCapBudgetMult);
 const planned=REPLAY_BASE_BUDGET_USD*(postCap?capped*postCap:capped);
 // Optional research cap on the full ladder, before dividing the budget among all steps.
 const budget=Math.min(planned,pos(cfg.fullMarginCapUSD)??Infinity);
 const baseSteps=cfg.steps;
 let steps=Array.isArray(cfg.stepsBySide?.[sig.direction])?cfg.stepsBySide[sig.direction]:baseSteps;
 // 4H / 1D zone adds (long study part 2 only, opts.addZones(t) -> the coin's strong zones then, scalp_ladder.mjs strongZones):
 // the next add goes to a strong zone between half the spacing and the spacing (ladderNextAdd) at double units taken from the
 // last steps (ladderZoneBoost), as the executor's #ladderAdd. Unset everywhere else, so no other replay changes.
 const ZA=typeof opts.addZones==='function'?opts.addZones:null;
 // The CVD add delay (Gate 가상 only, opts.cvdAt(t) -> the live CVD's lastDeltaNorm recorded then, or null): the executor's
 // ADVERSE_CVD check beside the 5m candle check, on 5-second bars. Unset everywhere else.
 const CV=typeof opts.cvdAt==='function'?opts.cvdAt:null;
 const flowAt=t=>{if(!CV)return null;const v=Number(CV(t));return Number.isFinite(v)?{ok:true,cvd:{lastDeltaNorm:v}}:null};
 let zoneAdds=0;
 if(ZA)steps=[...steps];
 const unitM=budget/(baseSteps.reduce((a,b)=>a+b,0)||1);
 // cfg.paidFeeRate (Gate 가상 and its comparisons only, unset everywhere else): what the account really pays a fill, less than the rate
 // the take profit and the breakeven stop are planned with (cfg.takerRate, the executor's SCALP_EXEC_COSTS).
 const plan=cfg.takerRate,fee=pos(cfg.paidFeeRate)??plan,line=cfg.finalLineRoePct/100/lev;
 // The line once every step is filled: the executor's #ladderFinalLine (−line % ROE on the average and the position margin,
 // LADDER_FINAL_LINE); before that the same check is EMERGENCY_ROE_STOP at finalLineRoePct. Alternatives move only the former.
 const fullLinePct=pos(cfg.fullStepFinalLineRoePct),fullLine=fullLinePct?fullLinePct/100/lev:line;
 // v11 (alternatives only): the runner trail follows the coin's ATR(1H) %, trailAtrMult x ATR kept within
 // [trailAtrMinPct, trailAtrMaxPct] (defaults 0.3 / 1.5 %), set once at the entry; no ATR -> the fixed trailPct. Unset: as before.
 const trailAtrMult=pos(cfg.trailAtrMult);
 let trailPct=cfg.trailPct,trailSource=null;
 if(trailAtrMult){
  const a=pos(sp.atrPct)??atr1hFromBars(bars,at);
  if(Number.isFinite(a)&&a>0){trailPct=+Math.min(pos(cfg.trailAtrMaxPct)??1.5,Math.max(pos(cfg.trailAtrMinPct)??0.3,trailAtrMult*a)).toFixed(4);trailSource='ATR'}
  else trailSource='FIXED';
 }
 // Gate 가상 only (opts.resume, gate_paper.mjs): the trade goes on from a saved snapshot() at the first bar after it, with
 // the bars from there (the paper keeps no older 5-second prices). Unset everywhere else.
 const R=opts.resume&&typeof opts.resume==='object'?opts.resume:null;
 const startIdx=R?firstIndexAtOrAfter(bars,Number(R.lastT)+1):firstIndexAtOrAfter(bars,Math.floor(at/BAR_MS)*BAR_MS);
 if(!R&&(startIdx>=bars.length||!entryMatchesBar(entry,bars[startIdx])))return null;
 // slipBps (long study part 7 only, unset everywhere else): every market fill — the entry, each add and each exit but the TP
 // limit (TP and the partial TP) — that many basis points worse than the replayed price, as measured on the real account.
 const slip=pos(cfg.slipBps)?cfg.slipBps/1e4:0;
 // entrySlipBps (long study part 8 only): the entry's own slippage (0 = a limit filled at the signal price), the rest at slipBps.
 const slipE=Number.isFinite(Number(cfg.entrySlipBps))&&cfg.entrySlipBps!==null&&Number(cfg.entrySlipBps)>=0?Number(cfg.entrySlipBps)/1e4:slip;
 // Gate 가상 only (Sung 2026-12-24 21:32 "그럼 의미가 없잖아 실계좌도 그런 식을 진행을 해야지"; unset everywhere else): fills as the real account gets them.
 // tradeFills: at a 5-second check that knows the last traded price (b.x) an order is filled at that price, and the take profit is reached when it is
 // there; the mark, a price nobody pays, only decides the adds and the final line, as on the real account. addSlipBps, exitSlipBps, stopSlipBps:
 // what an add, an exit by market and a final line cost beyond that price.
 const real=cfg.tradeFills===true,bps=(v,d)=>v!=null&&Number.isFinite(Number(v))&&Number(v)>=0?Number(v)/1e4:d;
 const slipA=bps(cfg.addSlipBps,slip),slipX=bps(cfg.exitSlipBps,slip),slipS=bps(cfg.stopSlipBps,slipX);
 const e0=entry*(1+dir*slipE);
 let qty=steps[0]*unitM*lev/e0,avg=e0,lastFill=e0,filled=1,margin=steps[0]*unitM;
 let feeUSD=e0*qty*fee,fundingUSD=0,realized=0,runner=null,delays=0,stopped=null;
 let fills=[{t:at,px:entry}];
 // 5-second bars (b.sub, Gate 가상 only): an add held by the adverse 5m candle is tried again ladderDelayMs later, as the
 // executor's retryAfterAt; 5m bars keep the bar-by-bar check.
 let delayUntil=0;
 // Held score (long study part 2 only, opts.heldScore {min, mode, scoreAt(t)}): the score worked out again at each closed
 // 5m bar while the ladder is held; the first one below min stops the adds (mode 'stopAdds') or closes at the next open
 // ('close'). Unset everywhere else.
 const HS=opts.heldScore&&typeof opts.heldScore.scoreAt==='function'&&Number.isFinite(Number(opts.heldScore.min))?opts.heldScore:null;
 let heldLow=null;
 if(R){({qty,avg,lastFill,filled,margin,feeUSD,fundingUSD,realized,delays}=R);runner=R.runner?{...R.runner}:null;stopped=R.stopped?{...R.stopped}:null;
  fills=(R.fills||[]).map(f=>({...f}));delayUntil=Number(R.delayUntil)||0;heldLow=R.heldLow?{...R.heldLow}:null;
  if(ZA&&Array.isArray(R.units)){steps=[...R.units];zoneAdds=Number(R.zoneAdds)||0}
  if(R.trailPct!=null)trailPct=Number(R.trailPct)}
 const manualCloseAt=Number(opts.manualCloseAt)>0?Number(opts.manualCloseAt):null;
 const row=(reason,exitPx0,exitAt,q,extra={})=>{
  const worse=reason==='TP'||reason==='OPEN'?0:reason==='FINAL_LINE'||reason==='EMERGENCY_ROE_STOP'?slipS:slipX,exitPx=worse?exitPx0*(1-dir*worse):exitPx0;
  const exitFee=exitPx*q*fee;feeUSD+=exitFee;
  const gross=realized+dir*(exitPx-avg)*q;
  return {at,exitAt,symbol:sig.symbol,direction:sig.direction,session,grade:sig.grade??null,score:num(sig.score),source:sig.source??null,kind:sig.kind??null,
   reason,net:+(gross-feeUSD-fundingUSD).toFixed(4),feeUSD:+feeUSD.toFixed(4),fundingUSD:+fundingUSD.toFixed(4),filled,stepsPlanned:steps.length,
   budgetUSD:+budget.toFixed(4),marginUSD:+margin.toFixed(4),leverage:lev,spacingPct:sp.pct,spacingSource:sp.source,
   holdMin:Math.round((exitAt-at)/MIN),fillTimes:fills.map(f=>f.t),runnerAt:runner?.at??null,partial:Boolean(runner),...(opts.openView===true&&runner&&Number.isFinite(runner.partialNet)?{partialNetUSD:+runner.partialNet.toFixed(4)}:{}),delays,...(trailAtrMult?{trailPct,trailSource}:{}),...extra,...(stopped?{addsStopped:{...stopped}}:{}),...(ZA?{zoneAdds}:{})};
 };
 // 24 h from the entry, 8 h from the last fill once every step is filled: the earlier one (the executor's #ladderHold).
 const holdCap=()=>ladderHoldDeadline({openedAt:at,maxHoldMin:cfg.maxHoldMin,fullStepMaxHoldMin:cfg.fullStepMaxHoldMin,full:filled>=steps.length,lastFillAt:fills.at(-1).t});
 let last=R?{t:Number(R.lastT),o:Number(R.lastC),h:Number(R.lastC),l:Number(R.lastC),c:Number(R.lastC),sub:R.lastSub===true}:null,i=startIdx;
 const step=(addGate=null)=>{
  const prevT=last?last.t:null;
  const b=bars[i++];
  if(real&&b.ent&&b.t>at)return null; // the price another signal of this coin would have entered at: no check of this trade
  last=b;
  const q=runner?runner.qty:qty,X=real&&b.sub&&b.x>0?b.x:null;
  // A 5-second bar pays the funding when it is the first bar past a funding time (5m bars: the bar that opens on it).
  if((b.sub?prevT!==null&&Math.floor(b.t/FUNDING_MS)>Math.floor(prevT/FUNDING_MS)&&b.t%FUNDING_MS!==0||fundingCrossed(b.t):fundingCrossed(b.t))&&b.t>at)fundingUSD+=cfg.fundingRate*q*b.o;
  // Gate 가상 only (opts.manualCloseAt, gate_paper.mjs 전량 청산): the paper position closes at the open of the first bar that
  // starts at or after the press. Unset everywhere else, so no other replay changes.
  if(manualCloseAt&&b.t>=manualCloseAt)return row('MANUAL_CLOSE',X??b.o,b.t,q);
  if(HS&&!heldLow&&!runner&&b.t>at&&b.t%BAR_MS===0&&!(HS.mode!=='close'&&filled>=steps.length)){
   const raw=HS.scoreAt(b.t),sc=raw==null?NaN:Number(raw);
   if(Number.isFinite(sc)&&sc<Number(HS.min)){heldLow={at:b.t,score:sc};if(HS.mode==='close')return row('HELD_SCORE_CLOSE',b.o,b.t,q,{heldScore:{...heldLow}})}
  }
  const adv=dir>0?b.l:b.h,fav=dir>0?b.h:b.l;
  const lineAt=()=>avg*(1-dir*(filled>=steps.length?fullLine:line)),lineWhy=()=>filled>=steps.length?'FINAL_LINE':'EMERGENCY_ROE_STOP';
  // The executor's order (#manageLadder): the final line first, before the hold caps and before an add, so an add that had to wait does not save the
  // trade at its line.
  if(X!==null&&!runner&&dir*(adv-lineAt())<=0)return row(lineWhy(),X,b.t,qty);
  // Hold caps (scalp_executor #manageLadder runs them before the runner): at the first bar open past the cap.
  const cap=holdCap();
  if(b.t>=cap.at)return row(runner?'RUNNER_MAX_HOLD':'MAX_HOLD',X??b.o,b.t,q,{fullStepCapped:cap.fullStepCapped});
  if(runner){
   if(cfg.runnerMaxHoldMin>0&&b.t>=runner.at+cfg.runnerMaxHoldMin*MIN)return row('RUNNER_TIME',X??b.o,b.t,q);
   const stopOf=peak=>{const tr=dir>0?peak*(1-trailPct/100):peak*(1+trailPct/100);return dir>0?Math.max(runner.be,tr):Math.min(runner.be,tr)};
   const why=s=>(dir>0?s>runner.be:s<runner.be)?'RUNNER_TRAIL':'RUNNER_BREAKEVEN';
   // The executor's #ladderRunnerManage: the peak on the better of mark and last, the way back on the worse, sold by market.
   if(X!==null){
    const up=dir>0?Math.max(b.c,X):Math.min(b.c,X),down=dir>0?Math.min(b.c,X):Math.max(b.c,X);
    if(dir*(up-runner.peak)>0)runner.peak=up;
    const s=stopOf(runner.peak);
    return dir*(down-s)<=0?row(why(s),X,b.t,q):null;
   }
   const s0=stopOf(runner.peak);
   if(dir*(b.o-s0)<=0)return row(why(s0),b.o,b.t,q);
   if(dir*((dir>0?b.l:b.h)-s0)<=0)return row(why(s0),s0,b.t,q);
   if(dir*((dir>0?b.h:b.l)-runner.peak)>0)runner.peak=dir>0?b.h:b.l;
   const s1=stopOf(runner.peak);
   if(dir*(b.c-s1)<=0)return row(why(s1),s1,b.t,q);
   return null;
  }
  let addedThisBar=false;
  while(filled<steps.length&&!stopped){
   const nx=ZA?ladderNextAdd({direction:sig.direction,lastFill,spacingPct:sp.pct,zones:ZA(b.t)||[]}):null;
   const np=nx?nx.level:lastFill*(1-dir*sp.pct/100);
   if(dir*(adv-np)>0)break;
   if(b.sub&&b.t<delayUntil)break;
   // The 3rd / 4th add waits on a strong adverse 5m candle: on 5-second bars the 5m candle formed so far (b.f), as the
   // executor reads the latest Gate 5m candle at that moment.
   if(cfg.delayAdverse&&shouldDelayLadderAdd({direction:sig.direction,filled,bar:b.sub&&b.f?(real&&b.fx?b.fx:b.f):b,orderflow:b.sub?flowAt(b.t):null,minStep:cfg.delayMinStep}).delay){delays++;if(b.sub)delayUntil=b.t+(pos(cfg.ladderDelayMs)??5000);break}
   if(heldLow&&HS.mode!=='close'){stopped={at:b.t,step:filled+1,skippedSteps:steps.length-filled,heldScore:heldLow.score};break}
   // Alternatives only: an add held by the gate stops the ladder here (the default "skipped step and every later one").
   const decision=addGate?.({t:b.t,step:filled+1,entryBar:b.t<=at,marginUSD:(nx?.zone&&opts.zoneBoost!==false?ladderZoneBoost(steps,filled).units[filled]:steps[filled])*unitM});
   // A temporary day gate holds this tick only. Still check stops below.
   if(decision==='HOLD_TICK')break;
   if(decision===false){stopped={at:b.t,step:filled+1,skippedSteps:steps.length-filled};break}
   const px=X!==null?X*(1+dir*slipA):(dir*(b.o-np)<0?b.o:np)*(1+dir*slip);
   if(nx?.zone){if(opts.zoneBoost!==false){const z=ladderZoneBoost(steps,filled);if(z.boost>0)steps=z.units}zoneAdds++}
   const addM=steps[filled]*unitM,addQ=addM*lev/px;
   avg=(avg*qty+px*addQ)/(qty+addQ);qty+=addQ;margin+=addM;lastFill=px;filled++;feeUSD+=px*addQ*fee;
   fills.push({t:b.t,px});addedThisBar=true;
  }
  const fl=lineAt();
  if(dir*(adv-fl)<=0){
   const px=X??(dir*(b.o-fl)<=0?b.o:fl);
   return row(lineWhy(),px,b.t,qty);
  }
  const tp=ladderTpPrice({direction:sig.direction,avg,takerRate:plan,tpNetPct:cfg.tpNetPct,reservePct:cfg.reservePct});
  const hit=X!==null?dir*(X-tp)>=0:addedThisBar?dir*(b.c-tp)>=0:dir*(fav-tp)>=0;
  if(!hit)return null;
  const pp=Number(cfg.partialPct)||0;
  if(cfg.partialTrail&&pp>0&&pp<100){
   const q1=qty*pp/100;
   realized+=dir*(tp-avg)*q1;feeUSD+=tp*q1*fee;
   const be=avg*(1+dir*(2*plan+cfg.reservePct));
   // partialNet: what the partial take made after its own entry + exit fees (the executor's scalpPartialSplit); on the row
   // as partialNetUSD for Gate 가상 only (opts.openView), so every other replay row stays as it was.
   runner={qty:qty-q1,be,peak:X!==null?(dir>0?Math.max(b.c,X):Math.min(b.c,X)):addedThisBar?b.c:fav,at:b.t,partialNet:dir*(tp-avg)*q1-(avg+tp)*q1*fee};
   if(X!==null)return null;
   // The bar's extreme came after the TP touch; a close back beyond the trail from it means the trail was hit in this bar.
   const tr=dir>0?runner.peak*(1-trailPct/100):runner.peak*(1+trailPct/100),s=dir>0?Math.max(be,tr):Math.min(be,tr);
   if(!addedThisBar&&dir*(b.c-s)<=0)return row((dir>0?s>be:s<be)?'RUNNER_TRAIL':'RUNNER_BREAKEVEN',s,b.t,runner.qty);
   return null;
  }
  return row('TP',tp,b.t,qty);
 };
 const finish=()=>{
  const q=runner?runner.qty:qty;
  return row('OPEN',last.c,last.sub?last.t:last.t+BAR_MS,q,{open:true,...(opts.openView===true?{openView:openView(q)}:{})});
 };
 // Gate 가상 보유 중 card (opts.openView only): the open position after the last bar, as the testnet card shows it. Prices are
 // the replay's own; money is at the replay capital (the caller scales it).
 // The next add as the card shows it: the zone level (and its units) when zone adds are on (opts.addZones), else the spacing.
 const nextView=()=>{
  if(!ZA)return {price:lastFill*(1-dir*sp.pct/100),zone:null};
  const nx=ladderNextAdd({direction:sig.direction,lastFill,spacingPct:sp.pct,zones:ZA(last?last.t:at)||[]});
  if(!nx)return {price:lastFill*(1-dir*sp.pct/100),zone:null};
  const z=nx.zone?{tf:nx.zone.tf,kind:nx.zone.kind??'VOLUME',low:nx.zone.low,high:nx.zone.high,at:nx.zone.at,boost:opts.zoneBoost!==false?ladderZoneBoost(steps,filled).boost:0}:null;
  return {price:nx.level,zone:z};
 };
 const openView=q=>{
  const full=filled>=steps.length,lp=full?fullLine:line,mark=last?last.c:entry;
  return {firstEntry:e0,avg,lastFill,qty:q,mark,markAt:last?(last.sub?last.t:last.t+BAR_MS):null,filled,stepsPlanned:steps.length,
   marginUSD:runner?margin*q/qty:margin,unrealizedUSD:dir*(mark-avg)*q,realizedUSD:realized-feeUSD-fundingUSD,
   tpPrice:runner?null:ladderTpPrice({direction:sig.direction,avg,takerRate:plan,tpNetPct:cfg.tpNetPct,reservePct:cfg.reservePct}),tpNetPct:cfg.tpNetPct,
   nextAddPrice:!runner&&!stopped&&filled<steps.length?nextView().price:null,spacingPct:sp.pct,
   ...(ZA&&!runner&&!stopped&&filled<steps.length&&nextView().zone?{nextAddZone:nextView().zone}:{}),...(ZA?{zoneAdds}:{}),
   ...(real?{tradeFills:true}:{}),linePrice:runner?null:avg*(1-dir*lp),lineRoePct:full?(fullLinePct||cfg.finalLineRoePct):cfg.finalLineRoePct,
   runner:runner?{bePrice:runner.be,peakPrice:runner.peak,trailPct}:null,
   // Gate 가상 only (5-second bars): the next add held by a strong adverse 5m candle, tried again at addWaitUntil.
   addWaitUntil:!runner&&!stopped&&filled<steps.length&&delayUntil>0&&last&&delayUntil>last.t?delayUntil:null,addDelays:delays,...holdCapView()};
 };
 // When the open position is closed for time at the latest (user 2026-12-15 "보유 시간 / 최대 보유 시간"): the hold cap, or the
 // runner's own time limit when that comes first. kind MAX (from the entry), FULL_STEP (after the last add once every step is
 // filled) or RUNNER (after the partial take); ruleMin is that rule's length.
 const holdCapView=()=>{
  const cap=holdCap();let capAt=cap.at,kind=cap.fullStepCapped?'FULL_STEP':'MAX',ruleMin=cap.fullStepCapped?cap.fullStepMaxHoldMin:cap.maxHoldMin;
  if(runner&&cfg.runnerMaxHoldMin>0){const ra=runner.at+cfg.runnerMaxHoldMin*MIN;if(ra<capAt){capAt=ra;kind='RUNNER';ruleMin=cfg.runnerMaxHoldMin}}
  return Number.isFinite(capAt)?{holdCapAt:capAt,holdCapMin:Math.round((capAt-at)/MIN),holdCapKind:kind,holdCapRuleMin:ruleMin}:{holdCapAt:null,holdCapMin:null,holdCapKind:null,holdCapRuleMin:null};
 };
 const state=()=>({filled,qty:runner?runner.qty:qty,avg,margin,feeUSD,fundingUSD,realized,runner:Boolean(runner),stopped:Boolean(stopped),close:last?last.c:entry,t:last?last.t:null});
 // Everything a resume (opts.resume) needs to go on from the last replayed bar (Gate 가상's checkpoint).
 const snapshot=()=>({qty,avg,lastFill,filled,margin,feeUSD,fundingUSD,realized,delays,runner:runner?{...runner}:null,stopped:stopped?{...stopped}:null,
  fills:fills.map(f=>({...f})),delayUntil,heldLow:heldLow?{...heldLow}:null,trailPct,...(ZA?{units:[...steps],zoneAdds}:{}),lastT:last?last.t:at-1,lastC:last?last.c:entry,lastSub:Boolean(last?.sub)});
 return {sig,cfg,dir,at,lev,budget,unitM,steps,fee,plan,plannedMarginUSD:unitM*steps.reduce((a,b)=>a+b,0),
  linePct:cfg.finalLineRoePct,fullLinePct:fullLinePct||cfg.finalLineRoePct,
  hasNext:()=>bars!==null&&i<bars.length,nextT:()=>bars!==null&&i<bars.length?bars[i].t:null,step,finish,state,snapshot,initial:state(),
  fillTimes:()=>fills.map(f=>f.t),runnerAt:()=>runner?.at??null,
  // Memory only (2026-12-09): drops the bars of a closed trade; step() must not be called after it (hasNext() is false).
  release:()=>{bars=null}};
}

// ---- Portfolio rules (one position per coin, max open, same side, loss cooldown) ------------------------------------
/** The rows the package would have taken, in time order: scalp_executor #enter checks with the replayed positions. */
export function applyPortfolioRules(rows,cfg){
 const sorted=[...rows].sort((a,b)=>a.at-b.at),taken=[],skipped={};
 for(const r of sorted){
  const why=portfolioSkipReason(r,taken,cfg);
  if(why){skipped[why]=(skipped[why]||0)+1;continue}
  taken.push(r);
 }
 return {rows:taken,skipped};
}
/** The package's entry rules for a trade r ({symbol, direction, at}) against the trades taken before it (rows, or the
 * exposure replay's open trades with exitAt Infinity): the reason it is skipped, or null. */
export function portfolioSkipReason(r,taken,cfg){
 const t=r.at;
 const open=taken.filter(x=>x.at<=t&&t<x.exitAt);
 if(open.some(x=>x.symbol===r.symbol))return 'SYMBOL_ALREADY_HELD';
 const active=open.filter(x=>!(x.runnerAt!=null&&x.runnerAt<=t));
 const deep=active.some(x=>Array.isArray(x.fillTimes)&&x.fillTimes.length>=2&&x.fillTimes[1]<=t);
 const deepCap=Number(cfg.maxOpenWhenAdding)||0;
 const maxOpen=Number(cfg.maxOpen)>0?(deep&&deepCap>0?Math.min(cfg.maxOpen,deepCap):cfg.maxOpen):0;
 if(maxOpen>0&&active.length>=maxOpen)return 'MAX_OPEN_POSITIONS';
 const maxSide=Number(cfg.maxSameSide)||0;
 if(maxSide>0){const eff=deep&&deepCap>0?Math.min(maxSide,deepCap):maxSide;if(active.filter(x=>x.direction===r.direction).length>=eff)return 'MAX_SAME_SIDE'}
 const coolMin=Number(cfg.symbolLossCooldownMin)||0,maxDay=Number(cfg.symbolDailyMaxLosses)||0;
 if(coolMin>0||maxDay>0){
  const day=kstDay(t);let dayLosses=0,lastLossAt=0;
  for(const x of taken){if(x.symbol!==r.symbol||!(x.exitAt<=t)||x.open||!(x.net<0))continue;if(kstDay(x.exitAt)===day)dayLosses++;if(x.exitAt>lastLossAt)lastLossAt=x.exitAt}
  if(maxDay>0&&dayLosses>=maxDay)return 'SYMBOL_DAILY_LOSSES';
  if(coolMin>0&&lastLossAt>0&&t-lastLossAt<coolMin*MIN)return 'SYMBOL_LOSS_COOLDOWN';
 }
 return null;
}

/** The rows with one position per coin and the loss cooldown only (no open / same-side caps). */
export function independentRows(rows,cfg){return applyPortfolioRules(rows,{...cfg,maxOpen:0,maxSameSide:0,maxOpenWhenAdding:0}).rows}

// ---- Summaries -----------------------------------------------------------------------------------------------------
const isFinalLine=r=>r.reason==='FINAL_LINE'||r.reason==='EMERGENCY_ROE_STOP'||r.reason==='FINAL_LINE_GAP';
/** The EU short floor blocks only above the minimum score (scalp_executor #enter, prepareReplaySignal). */
export const euShortFloorOn=cfg=>Number(cfg?.minScore)>0&&Number(cfg?.euShortMinScore)>Number(cfg?.minScore);
/** "유럽숏 80점" while the floor is on, "유럽숏 하한 없음" when it is off (the default since 2026-12-08). */
export const euShortFloorText=cfg=>euShortFloorOn(cfg)?`유럽숏 ${Number(cfg.euShortMinScore)}점`:'유럽숏 하한 없음';
/** Largest fall of the cumulative net (closed trades in exit order, from 0) below its running peak, ≤ 0. */
export function maxDrawdownUSD(rows=[]){
 const closed=rows.filter(r=>!r.open&&r.reason!=='OPEN'&&Number.isFinite(Number(r.net)))
  .sort((a,b)=>(Number(a.exitAt)||0)-(Number(b.exitAt)||0)||(Number(a.at)||0)-(Number(b.at)||0));
 let cum=0,peak=0,mdd=0;
 for(const r of closed){cum+=Number(r.net);if(cum>peak)peak=cum;if(cum-peak<mdd)mdd=cum-peak}
 return r2(mdd);
}
const pctOf=(v,base)=>pos(base)&&Number.isFinite(Number(v))?+(Number(v)/base*100).toFixed(2):null;
/** Closed-trade summary. capitalUSD (replayCapitalUSD): adds the worst trade and the drawdown as % of it. */
export function summarizeReplay(rows=[],{capitalUSD=null}={}){
 const s=summarizeReplayBase(rows),mdd=maxDrawdownUSD(rows);
 return {...s,maxDrawdownUSD:mdd,...(pos(capitalUSD)?{capitalUSD:pos(capitalUSD),maxLossPctOfCapital:pctOf(s.maxLossUSD,capitalUSD),maxDrawdownPctOfCapital:pctOf(mdd,capitalUSD)}:{})};
}
function summarizeReplayBase(rows=[]){
 const closed=rows.filter(r=>!r.open&&r.reason!=='OPEN');
 const open=rows.length-closed.length;
 const trades=closed.length;
 const wins=closed.filter(r=>r.net>0);
 const losses=closed.filter(r=>r.net<=0);
 const fls=closed.filter(isFinalLine);
 const netUSD=r2(closed.reduce((s,r)=>s+r.net,0));
 const grossWin=wins.reduce((s,r)=>s+r.net,0);
 const grossLoss=Math.abs(losses.reduce((s,r)=>s+r.net,0));
 const maxLossUSD=r2(closed.reduce((m,r)=>Math.min(m,r.net),0));
 const winRatePct=trades?+(wins.length/trades*100).toFixed(1):0;
 const avgUSD=trades?r2(netUSD/trades):0;
 const profitFactor=grossLoss>0?+(grossWin/grossLoss).toFixed(2):(wins.length>0?99.9:0);
 const bySession={};
 for(const s of ['ASIA','EUROPE','US']){
  const sub=closed.filter(r=>r.session===s);
  const sw=sub.filter(r=>r.net>0).length;
  bySession[s]={trades:sub.length,winRatePct:sub.length?+(sw/sub.length*100).toFixed(1):0,netUSD:r2(sub.reduce((a,r)=>a+r.net,0))};
 }
 return {trades,wins:wins.length,losses:losses.length,winRatePct,finalLines:fls.filter(r=>r.reason==='FINAL_LINE').length,emergencyStops:fls.filter(r=>r.reason==='EMERGENCY_ROE_STOP').length,
  finalLineLossUSD:r2(fls.reduce((s,r)=>s+r.net,0)),netUSD,avgUSD,maxLossUSD,profitFactor,feeUSD:r2(closed.reduce((s,r)=>s+(r.feeUSD||0),0)),fundingUSD:r2(closed.reduce((s,r)=>s+(r.fundingUSD||0),0)),
  avgHoldMin:trades?Math.round(closed.reduce((s,r)=>s+(r.holdMin||0),0)/trades):0,open,openNetUSD:r2(rows.filter(r=>r.open||r.reason==='OPEN').reduce((s,r)=>s+r.net,0)),bySession};
}
const small=rows=>{const s=summarizeReplay(rows);return {trades:s.trades,winRatePct:s.winRatePct,profitFactor:s.profitFactor,netUSD:s.netUSD,avgUSD:s.avgUSD,
 finalLines:s.finalLines+s.emergencyStops,finalLineLossUSD:s.finalLineLossUSD,feeUSD:s.feeUSD,maxLossUSD:s.maxLossUSD}};
const groupBy=(rows,key,order=null)=>{const m={};for(const r of rows){const k=key(r);if(k==null)continue;(m[k]??=[]).push(r)}
 const keys=order?order.filter(k=>m[k]):Object.keys(m).sort();return Object.fromEntries(keys.map(k=>[k,small(m[k])]))};
/** Side / session / grade / ladder step / exit reason / side x session / signal source splits of replayed rows. */
export function breakdownReplay(rows=[]){
 const closed=rows.filter(r=>!r.open&&r.reason!=='OPEN');
 return {
  bySide:groupBy(closed,r=>r.direction,['LONG','SHORT']),
  bySession:groupBy(closed,r=>r.session,['ASIA','EUROPE','US']),
  byGrade:groupBy(closed,r=>r.grade,['S','A+','A','B+','B']),
  bySteps:groupBy(closed,r=>String(r.filled)),
  byReason:groupBy(closed,r=>r.reason),
  bySideSession:groupBy(closed,r=>`${r.direction}_${r.session}`,['LONG_ASIA','LONG_EUROPE','LONG_US','SHORT_ASIA','SHORT_EUROPE','SHORT_US']),
  bySource:groupBy(closed,r=>r.source,['EVALUATED','PRE_SCORE_SKIP']),
  spacingSource:Object.fromEntries(Object.entries(closed.reduce((m,r)=>{m[r.spacingSource]=(m[r.spacingSource]||0)+1;return m},{}))),
 };
}

// ---- Exposure alternatives (v7, user 2026-12-09 09:51 KST): replay comparison only, the executors never read them --------
/** Budgets X (% of the replay capital) and unrealized-loss pauses P compared, and the judge's "similar" share. Why these X:
 * one full ladder at the final line (the executor's reserveRiskUSD) is 24.5 % of the capital for an A LONG ($100) and
 * 30.6 % for an A+ / S LONG ($125 under the 1 / capShare cap), 12.3 % for an A SHORT at 0.5x (exposure.budget lists every
 * grade): 10 / 15 % (the user's examples) admit only the small ladders one at a time, 25 % one A LONG ladder, 40 % an A+ LONG
 * ladder with a small SHORT one. */
export const EXPOSURE_DEFAULTS=Object.freeze({budgetPcts:Object.freeze([10,15,25,40]),softPausePcts:Object.freeze([5,7]),similarDdShare:0.8});
/** Replay limits of the exposure comparison (appended to the report's unsimulated list). */
export const EXPOSURE_UNSIMULATED=Object.freeze([
 '비교안(같은 방향 2·3/4단계 차단·손실 예산·미실현 보류)은 실행기에 없는 재생 전용 규칙 — 실행기 설정·주문 무변경',
 '계좌 전체 증거금 한도(실계좌 90%)·여유 증거금 20%·진입마다 다시 읽는 가용 증거금 크기 — 재생은 $100 정규화 크기와 건수 규칙만(비교안의 손실 예산은 고정 정규화 자본 기준, 손익 누적·복리 없음)',
 '비교안 판단 시점은 5분봉 단위 — 손실 예산·미실현 보류는 판단이 속한 5분봉 시작까지 확정된 값(그 봉에서 청산된 거래는 아직 열린 것으로), 같은 방향 수·3/4단계 차단은 현행 규칙과 같이 체결 봉 시작 시각 기준(같은 봉 안 체결 순서는 모름)',
 '손실 예산의 열린 위험은 실행기 reserveRiskUSD 식(최종선 −75% + 수수료 2회 + 비용 0.04%) — 최종선 너머 갭 체결·두 번째 이후 펀딩은 넣지 않음(재생 손익에는 반영)',
 '추매 보류 시 실행기(RISK_OR_MARGIN_CAP)는 60초 뒤 다시 확인 — 재생 budgetEntryAdd는 그 단계와 이후 단계 추매를 하지 않음(정의)',
 '장중 낙폭·하루 손익은 5분봉 종가 평가(봉 안 최저·마크 가격 아님, 청산 수수료는 청산 때 반영)',
]);
const r4=v=>Number.isFinite(v)?+v.toFixed(4):0;
const rowKey=r=>`${r.symbol}|${r.direction}|${r.at}`;
/** Worst loss (USD, ≥ 0) one ladder adds to the loss budget, the executor's ladderHeldRisk / reserveRiskUSD on the replay
 * (scalp_ladder ladderReserve): M x FL % + M x lev x (2 x taker + reservePct), M = the whole planned ladder margin (every
 * step not filled yet included) at the full-step line; a ladder whose adds stopped: its filled margin at the line before the
 * last step; a runner (after the partial TP, on its break-even stop): 0. `s` = a stepper state() (null: before the entry, the
 * new order's W). Fixed while steps fill: the fees of the filled steps are inside it, never counted again. */
export function ladderWorstLossUSD(st,s=null){
 if(!st||s?.runner)return 0;
 const stopped=Boolean(s?.stopped);
 return ladderReserve({totalMarginUSD:stopped?s.margin:st.plannedMarginUSD,leverage:st.lev,finalLineRoePct:stopped?st.linePct:st.fullLinePct,takerRate:st.plan??st.fee,reservePct:Number(st.cfg?.reservePct)||0}).riskUSD;
}
const unrealOf=(st,s)=>st.dir*(s.close-s.avg)*s.qty;
const mtmOf=(st,s)=>s.realized-s.feeUSD-s.fundingUSD+st.dir*(s.close-s.avg)*s.qty;
/** The maintenance margin as a share of what is held, about what Gate asks for on small coins. */
const GONE_RATE=.02;
/** One chronological replay of the package's signals in which every taken trade is replayed bar by bar side by side (5m
 * steps), so an alternative's rule reads the other positions at that time. Each step T (a bar open): (1) every open trade's
 * state before bar T is kept (asOf: what was known at T); (2) every open trade replays bar T (rule.budgetAdds may hold an add);
 * (3) the signals of [T, T + 5m) are decided in time order — the package's rules first (portfolioSkipReason on the trades as
 * applyPortfolioRules sees them), then the alternative's rule — and a taken trade replays its entry bar at once; (4) the
 * account is valued at the bar close T + 5m (curve). Without a rule it takes exactly applyPortfolioRules' rows (the report's
 * consistency check). Rules, each checked only once the package's rules let the entry through:
 *  maxSameSide N: at most N same-side positions (not runners; min(N, maxOpenWhenAdding) while a ladder is at step 2+);
 *  blockSideDepth N: no new entry while a same-side position (not a runner) has filled step N (the entry is step 1; the fill
 *   time is its bar open, the package's deep-ladder convention);
 *  budgetPct X: hold the entry when D + ΣR + W_new > X % of capitalUSD (ladderWorstLossUSD); budgetAdds: also hold an add when
 *   D + ΣR > X % at the open of its bar (the add's own worst loss is inside its ladder's R already: nothing added for it);
 *   an add in the entry bar is the entry's (checked with the whole ladder);
 *  softPausePct P: hold the entry while the open positions' unrealized PnL (5m close, no fees, runners included) ≤ −P %.
 *  dayStopPct X (the real account's day stop, scalp_executor #liveDayStop): once today's (KST) closed trades are down by at
 *   least X % of the day's base — the account value at T (5m close, unrealized included) or the day's highest value so far,
 *   whichever is higher — no new entry for the rest of that day; open ladders keep adding and exiting. rule.dayStopBase
 *   'CAPITAL' (a long replay whose sizes do not grow with its gains): the base is capitalUSD plus the day's highest gain
 *   over its start value, so the limit keeps the same ratio to the trade sizes as on the real account.
 * Budget and pause read what was known at the open T of the decision's bar: a trade that closes in that bar is still open
 * there with its state before it; D = today's (KST) closed trades closed before T. */
export function runExposureReplay(signals,barsBySymbol,cfg,{rule={},capitalUSD=null,now=Date.now(),barsFor=null,configForSignal=null,seed=null,cutAt=null,heldOpenRows=false,compound=false,recordSkips=false}={}){
 const C=pos(capitalUSD)??replayCapitalUSD(cfg)??REPLAY_BASE_BUDGET_USD;
 // compound (Gate 가상 only, user 2026-12-16 "복리로 바꿔"): each new entry's budget x (capital + closed PnL so far) / capital,
 // as the real account sizes from its balance at the entry. The factor rides on the signal (compoundScale), so a trade resumed
 // from a saved cut keeps the size it was opened with. Unset everywhere else: sizes follow the fixed capital.
 const cfgFor=s=>{const c=configForSignal?configForSignal(s,cfg):cfg,m=num(s?.compoundScale);return m>0?{...c,postCapBudgetMult:(pos(c.postCapBudgetMult)??1)*m}:c};
 // The candidates in time order; each one's stepper (and its bars) is made only when it is the next one to decide (memory,
 // 2026-12-09: before, every signal's stepper was made up front). A signal without a stepper is skipped exactly as before
 // (it was left out of the list), so the decisions, the steps and the curve do not change. barsFor(sig, cfg): the bars of
 // one signal (the scheduler's per-trade range of its packed store), else barsBySymbol.get(symbol).
 const getBars=typeof barsFor==='function'?s=>barsFor(s,cfg):s=>barsBySymbol?.get?.(s.symbol);
 const sorted=[...(Array.isArray(signals)?signals:[])].sort((a,b)=>(Number(a.at)||0)-(Number(b.at)||0));
 let si=0,head=null;
 const peek=()=>{while(!head&&si<sorted.length){const s=sorted[si++],b=getBars(s);head=b?ladderReplayStepper(s,b,cfgFor(s)):null}return head};
 const limit=pos(rule.budgetPct)?rule.budgetPct/100*C:null,pause=pos(rule.softPausePct)?-rule.softPausePct/100*C:null;
 // rule.unlimited {from, until, minFreePct, log} (Gate 가상 only, Sung 2026-12-25 "최대 포지션을 무제한으로"; unset everywhere else): an entry in that time
 // has no limit on the number of positions. The account's own money is the limit, as on the real account: an entry or an add that would leave less than
 // minFreePct % of it free is not made; the add is looked at again at the next price. log: what was decided for each trade, {in, [step]: {a: added at,
 // h: held until}}, written here and read by the next replay: a signal is only known some seconds after its candle opened, and its entry there must not
 // take back an add that was made in between.
 const U=rule.unlimited&&num(rule.unlimited.from)!==null?{from:num(rule.unlimited.from),until:num(rule.unlimited.until)??Infinity,use:1-(num(rule.unlimited.minFreePct)??0)/100,log:rule.unlimited.log??{}}:null;
 const free=t=>U!==null&&t>=U.from&&t<U.until,freeCfg=U?{...cfg,maxOpen:0,maxSameSide:0,maxOpenWhenAdding:0}:cfg;
 const trades=[],skipped={},blocked=[],curve=[],addBlocks=[],skipLog=[];
 const logSkip=(sig,at,reason)=>{
  if(!recordSkips)return;
  skipLog.push({at,symbol:sig.symbol,direction:sig.direction,reason,kind:sig.kind??null,
   ...(num(sig.score)!==null?{score:num(sig.score)}:{}),...(sig.grade?{grade:sig.grade}:{}),
   ...(num(sig.movePct)!==null?{movePct:num(sig.movePct)}:{})});
  if(skipLog.length>120)skipLog.splice(0,skipLog.length-120);
 };
 let open=[],closedNet=0;
 // Day stop (rule.dayStopPct only): the day stopped and the day's highest account value (the curve's 5m closes).
 const keepMs=Math.max(DAY+HOUR,((Number(cfg?.symbolLossCooldownMin)||0)+60)*MIN);
 const dayStop=pos(rule.dayStopPct)?rule.dayStopPct/100:null,stopDays=[];
 let stopDay=null,peakDay=null,peakEq=C,lastEq=C,dayStartEq=C;
 // A trade's exit is known after its 5m exit bar; on a 5-second bar (Gate 가상, off the 5m grid) at that moment.
 const knownAt=r=>r.exitAt%BAR_MS===0?r.exitAt+BAR_MS:r.exitAt;
 // Gate 가상 only (seed, cutAt): the run goes on from a saved cut (the trades still open as resumable steppers, the recent
 // closed rows the rules read, the money and day-stop figures) and returns a new cut at cutAt. Unset everywhere else.
 if(seed&&typeof seed==='object'){
  closedNet=Number(seed.closedNet)||0;
  ({stopDay=null,peakDay=null,peakEq=C,lastEq=C,dayStartEq=C}=seed.day||{});
  for(const d of seed.stopDays||[])stopDays.push({...d});
  for(const r of seed.rows||[])trades.push({seed:true,row:r,st:null});
  for(const o of seed.open||[]){
   const s=o.sig,b=getBars(s);if(!b)continue;
   const st=ladderReplayStepper(s,b,{...cfgFor(s),resume:o.snap});
   if(!st)continue;
   const tr={st,row:null,asOf:st.state()};trades.push(tr);
   if(st.hasNext())open.push(tr);else{tr.row=st.finish();if(tr.row.open&&tr.row.exitAt<now-30*MIN)tr.row.reason='DATA_END'}
  }
 }
 let cut=null,gone=null;
 const takeCut=at=>({at,closedNet,day:{stopDay,peakDay,peakEq,lastEq,dayStartEq},stopDays:stopDays.map(d=>({...d})),skipped:{...skipped},
  ...(recordSkips?{skipLog:skipLog.slice(-60)}:{}),
  open:trades.filter(tr=>!tr.row&&tr.st).map(tr=>({sig:tr.st.sig,snap:tr.st.snapshot()})),
  rows:trades.filter(tr=>tr.row&&!tr.row.open&&knownAt(tr.row)>at-keepMs).map(tr=>tr.row),
  closed:trades.filter(tr=>tr.row&&!tr.seed).map(tr=>tr.row)});
 const dayStopCheck=T=>{
  const day=kstDay(T);
  if(stopDay===day)return {reason:'ALT_DAY_STOP',day};
  const peak=Math.max(lastEq,peakDay===day?peakEq:-Infinity),start=peakDay===day?dayStartEq:lastEq;
  const base=rule.dayStopBase==='CAPITAL'?C+Math.max(0,peak-start):peak,loss=dayLossAt(T);
  if(!(base>0)||loss<base*dayStop-1e-9)return null;
  stopDay=day;stopDays.push({day,at:T,lossUSD:r4(loss),baseUSD:r4(base)});
  return {reason:'ALT_DAY_STOP',day,first:true};
 };
 // A closed trade keeps its row and its stepper's scalars (the budget reads them while it is still open at T); its bars go.
 const close=(tr,r)=>{if(r.open&&r.exitAt<now-30*MIN)r.reason='DATA_END';tr.row=r;closedNet+=r.net;tr.st.release?.()};
 // heldOpenRows (Gate 가상 only, 2026-12-15 JOEUSDT/LABUSDT): a trade still held whose prices simply stop at the last check
 // (open, not DATA_END) stays held for the entry rules; else a new entry at a moment past its last price saw it as gone.
 const stillHeld=tr=>heldOpenRows&&tr.row?.open===true&&tr.row.reason!=='DATA_END';
 const view=tr=>tr.row?(stillHeld(tr)?{...tr.row,exitAt:Infinity}:tr.row)
  :{symbol:tr.st.sig.symbol,direction:tr.st.sig.direction,at:tr.st.at,exitAt:Infinity,fillTimes:tr.st.fillTimes(),runnerAt:tr.st.runnerAt(),net:NaN};
 // Known at T: closed (not an open-at-end row) with its exit bar over by T, today (KST).
 const dayLossAt=T=>{const day=kstDay(T);let net=0;for(const tr of trades){const r=tr.row;if(r&&!r.open&&knownAt(r)<=T&&kstDay(r.exitAt)===day)net+=r.net}return Math.max(0,-net)};
 const openAt=(T,t)=>trades.filter(tr=>(tr.st?tr.st.at:tr.row.at)<=t&&(!tr.row||knownAt(tr.row)>T));
 const step=(tr,gate)=>{const r=tr.st.step(gate);if(r){close(tr,r);return}if(!tr.st.hasNext())close(tr,tr.st.finish())};
 // Margin model (rule.margin {coinPct, totalPct, minFreePct, sizeFrom}; long study part 6 only, unset everywhere else, so no
 // other replay changes): the cross account at the open T of the decision's bar on the fixed capital — equity = capital +
 // closed PnL + the trades still open at T valued at their state before bar T, available = equity − their filled margin.
 // A new entry is sized from the available balance (sizeFrom 'available', the real account's capitalBasis AVAILABLE: the
 // ladder budget x available / capital) or from equity ('equity'); skipped as MARGIN_FREE when available is under minFreePct %
 // of equity (SCALP_LIVE_MIN_FREE_MARGIN_PCT 20) and as MARGIN_CAP when every open ladder's held margin (the whole planned
 // ladder until it is a runner or its adds stopped, then its filled margin) leaves no room under totalPct % of that sizing
 // base (the executor's MARGIN_CAP); with some room left the new ladder is cut to it (planLadder capped).
 // marginStats: entries, the most trades open at once, peak held / filled margin (% of equity), adds held, ladders cut and the
 // sum of their kept shares.
 const MM=rule.margin&&typeof rule.margin==='object'?{coinPct:pos(rule.margin.coinPct)??20,totalPct:pos(rule.margin.totalPct)??60,minFreePct:num(rule.margin.minFreePct)??20,sizeFrom:rule.margin.sizeFrom==='equity'?'equity':'available'}:null;
 const mstats={entries:0,maxOpen:0,peakHeldPct:0,peakFilledPct:0,addHolds:0,shrunk:0,shrinkSum:0};
 const heldOf=x=>{const s=x.asOf??x.st.initial;if(!s)return 0;return s.runner||s.stopped?Number(s.margin)||0:Math.max(Number(s.margin)||0,x.st.plannedMarginUSD)};
 const marginAccount=(T,except=null)=>{
  let eq=C+closedNet,filled=0,heldOthers=0,n=0;
  for(const x of trades){
   if(x.seed||!x.st)continue;
   if(x.row&&knownAt(x.row)<=T)continue;
   if(x.row)eq-=x.row.net; // closed inside bar T: still open at T, its PnL not known yet
   const s=x.asOf??x.st.initial;if(!s)continue;
   eq+=mtmOf(x.st,s);filled+=Number(s.margin)||0;n++;
   if(x!==except)heldOthers+=heldOf(x);
  }
  return {eq,filled,avail:eq-filled,heldOthers,n};
 };
 while(peek()||open.length){
  let T=Infinity;
  for(const tr of open){const nt=tr.st.nextT();if(nt!==null&&nt<T)T=nt}
  if(peek())T=Math.min(T,Math.floor(head.at/BAR_MS)*BAR_MS);
  if(!Number.isFinite(T))break;
  if(cutAt!==null&&!cut&&T>=cutAt)cut=takeCut(cutAt);
  for(const tr of open)tr.asOf=tr.st.state();
  const before=!gone&&free(T)?open.reduce((a,tr)=>a+tr.asOf.qty*tr.asOf.close,0):0;
  let used=null;
  const usedAt=()=>used??=dayLossAt(T)+openAt(T,T).reduce((a,x)=>a+ladderWorstLossUSD(x.st,x.asOf),0);
  const budgetGate=tr=>limit!==null&&rule.budgetAdds?ctx=>{
   if(ctx.entryBar)return true;
   const u=usedAt();if(u<=limit+1e-9)return true;
   addBlocks.push({key:rowKey({symbol:tr.st.sig.symbol,direction:tr.st.sig.direction,at:tr.st.at}),t:ctx.t,step:ctx.step,usedUSD:r4(u),limitUSD:r4(limit)});return false;
  }:null;
  // Margin model (rule.margin): an add waits as the executor's #ladderRealtimeCap does — the coin's margin with the add over
  // coinPct % of (available + its margin), or every ladder's held margin over totalPct % of (available + the open margin).
  // The replay cannot retry later: a refused add ends that ladder's adds (stopped), as budgetAdds does.
  // rule.unlimited: the account as it was right before T, without the trades closed since; a trade whose prices simply end at this check is still
  // held (stillHeld). grown: what the adds of this moment have taken already.
  let grown=0;
  const hasRoom=m=>{
   let eq=C+closedNet,used=grown+m;
   for(const x of trades){if(!x.st||x.row&&!stillHeld(x)&&knownAt(x.row)<=T)continue;if(x.row)eq-=x.row.net;const s=x.asOf??x.st.initial;eq+=mtmOf(x.st,s);used+=Number(s.margin)||0}
   return used<=eq*U.use+1e-9;
  };
  const decided=r=>U.log[rowKey(r)]??={},enters=(r,m)=>{const d=decided(r);d.in??=hasRoom(m);return d.in};
  const adds=(r,{t,step,marginUSD})=>{
   const d=decided(r)[step]??={},ok=d.a!==undefined?t>=d.a:t>(d.h??-Infinity)&&hasRoom(marginUSD);
   if(ok){d.a??=t;grown+=marginUSD}else if(!(d.h>=t))d.h=t;
   return ok?true:'HOLD_TICK';
  };
  const gateFor=tr=>{
   const bg=budgetGate(tr);
   if(free(tr.st.at))return ctx=>adds({symbol:tr.st.sig.symbol,direction:tr.st.sig.direction,at:tr.st.at},ctx);
   if(!MM)return bg;
   return ctx=>{
    if(!ctx.entryBar){
     const acc=marginAccount(T,tr),used=Number(tr.asOf?.margin)||0,addM=(Number(tr.st.steps?.[ctx.step-1])||0)*tr.st.unitM;
     if(used+addM>(acc.avail+used)*MM.coinPct/100+1e-9||acc.heldOthers+Math.max(tr.st.plannedMarginUSD,used+addM)>(acc.avail+acc.filled)*MM.totalPct/100+1e-9){
      mstats.addHolds++;addBlocks.push({key:rowKey({symbol:tr.st.sig.symbol,direction:tr.st.sig.direction,at:tr.st.at}),t:ctx.t,step:ctx.step,reason:'MARGIN_ADD'});return false;
     }
    }
    return bg?bg(ctx):true;
   };
  };
  for(const tr of open)if(tr.st.nextT()===T)step(tr,gateFor(tr));
  open=open.filter(tr=>!tr.row);
  while(peek()&&Math.floor(head.at/BAR_MS)*BAR_MS===T){
   let st=head;const t=st.at,r={symbol:st.sig.symbol,direction:st.sig.direction,at:t};
   head=null;
   // The compound factor at this entry (the stepper was made before the trades closed since): made again with it.
   if(compound){const sig={...st.sig,compoundScale:+Math.max(0.05,(C+closedNet-(free(t)?trades.reduce((a,x)=>a+(stillHeld(x)?x.row.net:0),0):0))/C).toFixed(6)},b=getBars(sig),s2=b?ladderReplayStepper(sig,b,cfgFor(sig)):null;if(!s2)continue;st=s2}
   // Only the trades that can bear on this entry (open, or closed within keepMs: today's losses and the loss cooldown);
   // the rules read nothing older, so the decisions are the same as on every trade (a year's replay stays fast).
   const views=[];for(const x of trades)if(!x.row||x.row.exitAt>t-keepMs)views.push(view(x));
   const why=portfolioSkipReason(r,views,free(t)?freeCfg:cfg)??(free(t)&&!enters(r,Number(st.steps[0])*st.unitM)?'PAPER_MONEY_FULL':null);
   if(why){skipped[why]=(skipped[why]||0)+1;logSkip(st.sig,t,why);continue}
   const alt=(dayStop!==null?dayStopCheck(T):null)??exposureRuleSkip({st,r,T,views,rule,cfg,limit,pause,known:()=>openAt(T,t),dayLoss:()=>dayLossAt(T)});
   if(alt){skipped[alt.reason]=(skipped[alt.reason]||0)+1;blocked.push({key:rowKey(r),...r,...alt});logSkip(st.sig,t,alt.reason);continue}
   if(MM){
    const acc=marginAccount(T),basis=MM.sizeFrom==='available'?acc.avail:acc.eq;
    let why2=null;
    if(!(acc.eq>0)||acc.avail/acc.eq*100<MM.minFreePct-1e-9)why2='MARGIN_FREE';
    else{
     // The executor's #ladderPlan: the ladder sized on the base, then cut to the room left under the total cap (and 90 % of
     // the available balance) — planLadder's capped ladder, not a skip; no room left at all is MARGIN_CAP.
     const room=Math.min(basis*MM.totalPct/100-acc.heldOthers,acc.avail*0.9);
     if(!(room>1e-9))why2='MARGIN_CAP';
     else{
      let scale=basis/C;
      const full=st.plannedMarginUSD*scale/(num(st.sig.compoundScale)??1);
      if(full>room+1e-9){scale*=room/full;mstats.shrunk++;mstats.shrinkSum+=room/full}
      if(Math.abs(scale-1)>1e-9){const sig={...st.sig,compoundScale:+Math.max(1e-4,scale*(num(st.sig.compoundScale)??1)).toFixed(6)},b=getBars(sig),s2=b?ladderReplayStepper(sig,b,cfgFor(sig)):null;if(s2)st=s2;else why2='MARGIN_SIZE'}
     }
    }
    if(why2){skipped[why2]=(skipped[why2]||0)+1;blocked.push({key:rowKey(r),...r,reason:why2});logSkip(st.sig,t,why2);continue}
   }
   const tr={st,row:null,asOf:st.initial};
   trades.push(tr);open.push(tr);
   if(MM){
    mstats.entries++;const acc=marginAccount(T);
    if(acc.n>mstats.maxOpen)mstats.maxOpen=acc.n;
    if(acc.eq>0){const h=acc.heldOthers/acc.eq*100,f=acc.filled/acc.eq*100;if(h>mstats.peakHeldPct)mstats.peakHeldPct=h;if(f>mstats.peakFilledPct)mstats.peakFilledPct=f}
   }
   while(!tr.row&&tr.st.hasNext()&&tr.st.nextT()<=T)step(tr,gateFor(tr));
   if(tr.row)open=open.filter(x=>x!==tr);
  }
  const eq=C+closedNet+open.reduce((a,tr)=>a+mtmOf(tr.st,tr.st.state()),0);
  curve.push({t:T%BAR_MS===0?T+BAR_MS:T,eq});
  // rule.unlimited: with that many at once the whole account can go in one fall. The first moment what is left no longer covers the maintenance margin of
  // what was held going into it is on record (gone): a cross account ends there, before anything could be closed. The replay goes on; what comes after
  // is worth nothing.
  if(before>0&&!gone&&eq<=before*GONE_RATE)gone={at:T,eqUSD:r4(eq),heldUSD:r4(before)};
  if(dayStop!==null){const d=kstDay(T);if(peakDay!==d){peakDay=d;dayStartEq=lastEq;peakEq=Math.max(lastEq,eq)}else if(eq>peakEq)peakEq=eq;lastEq=eq}
 }
 if(cutAt!==null&&!cut)cut=takeCut(cutAt);
 return {rows:trades.filter(tr=>!tr.seed).map(tr=>tr.row),skipped,blocked,addBlocks,curve,capitalUSD:C,...(MM?{marginStats:{...mstats,peakHeldPct:r4(mstats.peakHeldPct),peakFilledPct:r4(mstats.peakFilledPct),shrinkSum:r4(mstats.shrinkSum)}}:{}),...(recordSkips?{skipLog:skipLog.slice(-60)}:{}),...(dayStop!==null?{stopDays}:{}),...(cutAt!==null?{cut}:{}),...(gone?{gone}:{})};
}
/** The alternative's own entry rule (after the package's): {reason, ...detail} or null. */
function exposureRuleSkip({st,r,T,views,rule,cfg,limit,pause,known,dayLoss}){
 const t=r.at;
 const active=views.filter(x=>x.at<=t&&t<x.exitAt&&!(x.runnerAt!=null&&x.runnerAt<=t));
 const n=Number(rule.maxSameSide)||0;
 if(n>0){
  const deep=active.some(x=>Array.isArray(x.fillTimes)&&x.fillTimes.length>=2&&x.fillTimes[1]<=t);
  const deepCap=Number(cfg.maxOpenWhenAdding)||0,eff=deep&&deepCap>0?Math.min(n,deepCap):n;
  if(active.filter(x=>x.direction===r.direction).length>=eff)return {reason:'ALT_MAX_SAME_SIDE'};
 }
 const d=Number(rule.blockSideDepth)||0,dFrom=Number(rule.blockSideDepthFrom),dUntil=Number(rule.blockSideDepthUntil);
 if(d>0&&!(Number.isFinite(dFrom)&&t<dFrom)&&!(Number.isFinite(dUntil)&&t>=dUntil)&&active.some(x=>x.direction===r.direction&&Array.isArray(x.fillTimes)&&x.fillTimes.length>=d&&x.fillTimes[d-1]<=t))return {reason:'ALT_SIDE_DEPTH'};
 if(pause!==null||limit!==null){
  const list=known();
  if(pause!==null){const u=list.reduce((a,x)=>a+unrealOf(x.st,x.asOf),0);if(u<=pause+1e-9)return {reason:'ALT_SOFT_PAUSE',unrealizedUSD:r4(u)}}
  if(limit!==null){
   const day=dayLoss(),openW=list.reduce((a,x)=>a+ladderWorstLossUSD(x.st,x.asOf),0),newW=ladderWorstLossUSD(st,null);
   if(day+openW+newW>limit+1e-9)return {reason:'ALT_BUDGET',dayLossUSD:r4(day),openWorstUSD:r4(openW),newWorstUSD:r4(newW),limitUSD:r4(limit)};
  }
 }
 return null;
}
const dayStartOf=day=>Date.parse(`${day}T00:00:00Z`)-KST_MS;
/** Front and back halves: from `from` to `to`, cut at the KST midnight nearest the middle (no day split). */
export function exposurePeriod(from,to){
 const f=num(from),t=num(to);
 if(f===null||t===null||!(t>f))return null;
 const mid=Math.min(t,Math.max(f,Math.round(((f+t)/2+KST_MS)/DAY)*DAY-KST_MS));
 return {from:f,to:t,mid,fromDay:kstDay(f),midDay:kstDay(mid),toDay:kstDay(t),days:Math.round((dayStartOf(kstDay(t))-dayStartOf(kstDay(f)))/DAY)+1,
  frontDays:Math.round((mid-dayStartOf(kstDay(f)))/DAY),backDays:Math.round((dayStartOf(kstDay(t))-mid)/DAY)+1};
}
/** Account value curve [{t, eq}] -> the largest fall below the running peak from `start` (the peak starts at the value there)
 * to `end` (USD ≤ 0). */
export function curveDrawdownUSD(curve,capitalUSD,start=-Infinity,end=Infinity){
 let i=0,v=capitalUSD;
 while(i<curve.length&&curve[i].t<=start){v=curve[i].eq;i++}
 let peak=v,dd=0;
 for(;i<curve.length&&curve[i].t<=end;i++){const e=curve[i].eq;if(e>peak)peak=e;if(e-peak<dd)dd=e-peak}
 return dd;
}
/** KST days from fromDay to toDay: the value at the day's start and end (the last curve point at or before it; the capital
 * before the first) and the change, also as % of the day's start value. */
export function curveDays(curve,capitalUSD,fromDay,toDay){
 const out=[];let i=0,v=capitalUSD;
 const at=b=>{while(i<curve.length&&curve[i].t<=b){v=curve[i].eq;i++}return v};
 if(!fromDay||!toDay)return out;
 for(let d=dayStartOf(fromDay);d<=dayStartOf(toDay);d+=DAY){
  const s=at(d),e=at(d+DAY);
  out.push({day:kstDay(d),start:d,startUSD:r4(s),changeUSD:r4(e-s),pct:s>0?+((e-s)/s*100).toFixed(2):null});
 }
 return out;
}
/** Metrics of one exposure run in [start, end) (trades by entry, blocked signals by their time, the curve and the days by
 * time): 1 the worst trade, 2 the intraday drawdown (5m closes, unrealized included), 3 the worst KST day (% of the day's
 * start value), 4 net / PF / trades, 5 the blocked entries and adds with what they made in the independent replay (forgone
 * profit and avoided loss apart), 6 trades that reached step 3 / 4; vsPackage: trades only one of the two took. */
export function exposureWindowMetrics(run,{start=-Infinity,end=Infinity,curveStart=start,days=[],indepByKey=new Map(),packageRows=null}={}){
 const C=run.capitalUSD,inW=at=>at>=start&&at<end;
 const rows=run.rows.filter(r=>inW(r.at));
 const s=summarizeReplay(rows,{capitalUSD:C});
 const closed=rows.filter(r=>!r.open&&r.reason!=='OPEN');
 const isClosed=r=>r&&!r.open&&r.reason!=='OPEN';
 const pnl=list=>{let forgone=0,avoided=0,open=0;for(const v of list){if(v===null){open++;continue}if(v>0)forgone+=v;else avoided-=v}return {forgoneProfitUSD:r2(forgone),avoidedLossUSD:r2(avoided),open}};
 const be=run.blocked.filter(b=>inW(b.at));
 const addRows=rows.filter(r=>r.addsStopped);
 const dd=curveDrawdownUSD(run.curve,C,curveStart,end);
 const dayList=days.filter(d=>d.start>=(Number.isFinite(start)?dayStartOf(kstDay(start)):-Infinity)&&d.start<end);
 const worst=dayList.reduce((m,d)=>d.pct!==null&&(!m||d.pct<m.pct)?d:m,null);
 const out={trades:s.trades,wins:s.wins,winRatePct:s.winRatePct,netUSD:s.netUSD,profitFactor:s.profitFactor,feeUSD:s.feeUSD,fundingUSD:s.fundingUSD,open:s.open,
  finalLines:s.finalLines+s.emergencyStops,finalLineLossUSD:s.finalLineLossUSD,
  maxLossUSD:s.maxLossUSD,maxLossPct:s.maxLossPctOfCapital??null,
  intradayMddUSD:r2(dd),intradayMddPct:pctOf(dd,C),
  worstDay:worst?{day:worst.day,usd:r2(worst.changeUSD),pct:worst.pct}:null,days:dayList.length,
  closedMddUSD:s.maxDrawdownUSD,closedMddPct:s.maxDrawdownPctOfCapital??null,
  step3:closed.filter(r=>r.filled>=3).length,step4:closed.filter(r=>r.filled>=4).length,
  blockedEntries:{n:be.length,...pnl(be.map(b=>{const x=indepByKey.get(b.key);return isClosed(x)?x.net:null}))},
  blockedAdds:{trades:addRows.length,skippedSteps:addRows.reduce((a,r)=>a+(r.addsStopped.skippedSteps||0),0),
   ...pnl(addRows.map(r=>{const x=indepByKey.get(rowKey(r));return isClosed(x)&&isClosed(r)?x.net-r.net:null}))}};
 if(packageRows){
  const pk=packageRows.filter(r=>inW(r.at)&&isClosed(r)),mine=new Set(closed.map(rowKey)),theirs=new Set(pk.map(rowKey));
  const only=(list,other)=>{const l=list.filter(r=>!other.has(rowKey(r)));return {n:l.length,netUSD:r2(l.reduce((a,r)=>a+r.net,0))}};
  out.vsPackage={altOnly:only(closed,theirs),packageOnly:only(pk,mine)};
 }
 return out;
}
/** The alternatives of the exposure comparison on the real-account package (keys as the user named them). */
export function exposureAltSpecs(base,{budgetPcts=EXPOSURE_DEFAULTS.budgetPcts,softPausePcts=EXPOSURE_DEFAULTS.softPausePcts}={}){
 return [
  {key:'size07',label:'1건 크기 0.7배 (공정 기준)',cfg:{...base,budgetMult:0.7},rule:{},
   def:'모든 사다리 예산 ×0.7(종목당 상한 1/capShare 그대로, 단계·간격·선 비율 같음). 진입 규칙은 현행 그대로. 현행 숏 0.5배 위에 0.7배.'},
  {key:'maxSide2',label:'같은 방향 최대 2종목',cfg:base,rule:{maxSameSide:2},
   def:'같은 방향 활성 포지션(러너 제외)이 2개면 같은 방향 신규 진입 보류(2단계 이상 사다리가 있을 때는 현행과 같이 min(2, 추매 중 2)). 추매는 그대로.'},
  {key:'deep3BlockSide',label:'같은 방향 3단계 체결 중 신규 차단',cfg:base,rule:{blockSideDepth:3},
   def:'최초 진입=1단계. 같은 방향 포지션(러너 제외) 중 3단계가 체결된 것이 있으면(3단계 체결 봉 시작 시각부터 청산까지) 같은 방향 신규 진입 보류. 추매는 그대로.'},
  {key:'deep4BlockSide',label:'같은 방향 4단계 체결 중 신규 차단',cfg:base,rule:{blockSideDepth:4},
   def:'deep3BlockSide와 같고 기준이 4단계 체결(현행 마지막 단계) 직후부터.'},
  {key:'maxSide2Deep3',label:'같은 방향 2종목 + 3단계 차단',cfg:base,rule:{maxSameSide:2,blockSideDepth:3},
   def:'maxSide2와 deep3BlockSide를 함께 적용.'},
  ...budgetPcts.map(x=>({key:`budgetEntry${x}`,label:`손실 예산 ${x}% (신규만)`,cfg:base,rule:{budgetPct:x},
   def:`D + ΣR + W_new > 자본의 ${x}%이면 그 신규 진입 보류(식은 exposure.budget). 추매는 그대로.`})),
  ...budgetPcts.map(x=>({key:`budgetEntryAdd${x}`,label:`손실 예산 ${x}% (신규+추매)`,cfg:base,rule:{budgetPct:x,budgetAdds:true},
   def:`budgetEntry${x}에 더해 추매 봉 시작에 D + ΣR > 자본의 ${x}%이면 그 추매 보류, 그 사다리는 이후 단계 추매 중단(체결분으로 평단·수량·익절·최종선·24시간 재계산).`})),
  ...softPausePcts.map(x=>({key:`softPause${x}`,label:`미실현 −${x}% 이하 신규 보류`,cfg:base,rule:{softPausePct:x},
   def:`열린 포지션 미실현 손익 합계(직전 확정 5분봉 종가, 수수료 제외, 러너 포함)가 자본의 −${x}% 이하인 동안 신규 진입 보류(참고안).`})),
 ];
}
/** The judge table: 1~3 (worst trade, intraday drawdown, worst day) first against the package, then the ones whose intraday
 * drawdown cut is at least similarDdShare of size07's compare their net with size07's; the same again on the back half. */
export function judgeExposure(rows,{similarDdShare=EXPOSURE_DEFAULTS.similarDdShare}={}){
 const P=rows.find(r=>r.key==='package'),R=rows.find(r=>r.key==='size07');
 if(!P||!R)return {rows:[],winners:[]};
 const cmp=(a,b)=>!(Number.isFinite(a)&&Number.isFinite(b))?'na':a>b+1e-6?'better':a<b-1e-6?'worse':'same';
 const judge=(w,p,ref)=>{
  const risk={maxLoss:cmp(w.maxLossUSD,p.maxLossUSD),intradayMdd:cmp(w.intradayMddUSD,p.intradayMddUSD),worstDay:cmp(w.worstDay?.pct??0,p.worstDay?.pct??0)};
  const worse=Object.values(risk).includes('worse'),riskPass=!worse&&risk.intradayMdd==='better';
  const cut=x=>p.intradayMddUSD<0?1-x.intradayMddUSD/p.intradayMddUSD:null;
  const ddCut=cut(w),refCut=cut(ref);
  const similar=riskPass&&(refCut===null||refCut<=0||(ddCut!==null&&ddCut>=similarDdShare*refCut-1e-9));
  const netAbove=w.netUSD>ref.netUSD+1e-9;
  return {risk,riskPass,ddCutPct:ddCut===null?null:+(ddCut*100).toFixed(1),refDdCutPct:refCut===null?null:+(refCut*100).toFixed(1),similar,
   netUSD:w.netUSD,refNetUSD:ref.netUSD,netKeepPct:p.netUSD>0?+(w.netUSD/p.netUSD*100).toFixed(1):null,netAboveRef:netAbove,
   code:worse?'RISK_WORSE':!riskPass?'NO_RISK_GAIN':!similar?'RISK_GAIN_SMALL':!netAbove?'NET_NOT_ABOVE_REF':'BETTER_THAN_REF'};
 };
 const KO={RISK_WORSE:'위험 지표 악화',NO_RISK_GAIN:'장중 낙폭 개선 없음',RISK_GAIN_SMALL:'장중 낙폭 감소가 0.7배보다 작음',NET_NOT_ABOVE_REF:'0.7배 이하 순수익',BETTER_THAN_REF:'0.7배보다 우세'};
 const out=rows.map(r=>{
  if(r.key==='package')return {key:r.key,label:r.label,verdict:'BASE',verdictKo:'현행'};
  if(r.key==='size07')return {key:r.key,label:r.label,verdict:'REF',verdictKo:'기준(0.7배)'};
  const all=judge(r.all,P.all,R.all),back=judge(r.back,P.back,R.back);
  const verdict=all.code!=='BETTER_THAN_REF'?all.code:back.code==='BETTER_THAN_REF'?'BETTER_THAN_REF':'BACK_NOT_HELD';
  return {key:r.key,label:r.label,verdict,verdictKo:verdict==='BACK_NOT_HELD'?`뒤쪽 미유지(${KO[back.code]})`:verdict==='BETTER_THAN_REF'?'0.7배보다 우세(뒤쪽 유지)':KO[verdict],all,back};
 });
 return {rows:out,winners:out.filter(r=>r.verdict==='BETTER_THAN_REF').map(r=>r.key)};
}
/** The exposure comparison of one report: the package, size07 and every alternative over the same signals, bars and capital. */
export function buildExposureReport({signals,bars,barsFor=null,base,capitalUSD,now,packageRows,rawRows=[],size07Rows=null,options={},onRun=null}){
 const o={...EXPOSURE_DEFAULTS,...options};
 const C=pos(capitalUSD)??replayCapitalUSD(base);
 const first=(Array.isArray(signals)?signals:[]).reduce((m,s)=>Number(s.at)<m?Number(s.at):m,Infinity);
 const period=exposurePeriod(first,now);
 if(!period||!C)return {ok:false,reason:'NO_PERIOD'};
 const indepByKey=new Map(rawRows.map(r=>[rowKey(r),r]));
 const specs=[{key:'package',label:'현행',cfg:base,rule:{},def:'실계좌 패키지 그대로(같은 신호·같은 봉).'},...exposureAltSpecs(base,o)];
 const same=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&JSON.stringify(a)===JSON.stringify(b);
 // One run at a time, its metrics taken and the run let go (the package's rows are kept for vsPackage).
 let pkgRows=null;const consistency={packageRowsMatch:null,size07RowsMatch:null};
 const rows=specs.map(sp=>{
  const run=runExposureReplay(signals,bars,sp.cfg,{rule:sp.rule,capitalUSD:C,now,barsFor});
  if(sp.key==='package'){pkgRows=run.rows;consistency.packageRowsMatch=same(run.rows,packageRows)}
  if(sp.key==='size07'&&size07Rows)consistency.size07RowsMatch=same(run.rows,size07Rows);
  const days=curveDays(run.curve,C,period.fromDay,period.toDay);
  const m=(start,end,curveStart)=>exposureWindowMetrics(run,{start,end,curveStart,days,indepByKey,packageRows:sp.key==='package'?null:pkgRows});
  const out={key:sp.key,label:sp.label,group:sp.key==='package'?'BASE':sp.key==='size07'?'REF':sp.rule.budgetPct?'BUDGET':sp.rule.softPausePct?'PAUSE':'ENTRY',
   all:m(-Infinity,Infinity,-Infinity),front:m(-Infinity,period.mid,-Infinity),back:m(period.mid,Infinity,period.mid),
   skipped:run.skipped,addBlocks:run.addBlocks.length};
  // Memory marks only (the scheduler's peak tracker): the run is still reachable here, its rows / curve at their largest.
  if(typeof onRun==='function')try{onRun(sp.key)}catch{}
  return out;
 });
 const steps=base.steps,sumSteps=steps.reduce((a,b)=>a+b,0),cap=base.capShare>0?1/base.capShare:Infinity;
 const worstPct={};
 for(const side of ['LONG','SHORT']){
  worstPct[side]={};
  for(const g of ['B','B+','A','A+','S']){
   const mult=Math.min((Number(base.scoreTierMults?.[g])||1)*(side==='SHORT'?packageShortMult(base):1),cap),M=REPLAY_BASE_BUDGET_USD*mult;
   const w=ladderWorstLossUSD({lev:base.leverage,fee:base.takerRate,cfg:base,steps,unitM:M/sumSteps,plannedMarginUSD:M,linePct:base.finalLineRoePct,fullLinePct:base.finalLineRoePct});
   worstPct[side][g]=pctOf(w,C);
  }
 }
 const judge=judgeExposure(rows,{similarDdShare:o.similarDdShare});
 return {ok:true,capitalUSD:C,
  period:{...period,midKst:`${period.midDay} 00:00 KST`},
  baseline:{config:{steps:[...steps],capShare:base.capShare,maxMarginPct:base.maxMarginPct??null,shortSizeMult:packageShortMult(base),sessionEuMult:base.sessionEuMult,
   scoreTierMults:{...base.scoreTierMults},minScore:base.minScore,blockBShort:base.blockBShort,maxOpen:base.maxOpen,maxSameSide:base.maxSameSide,maxOpenWhenAdding:base.maxOpenWhenAdding,
   finalLineRoePct:base.finalLineRoePct,leverage:base.leverage,adaptiveLeverage:base.adaptiveLeverage,tpNetPct:base.tpNetPct,partialPct:base.partialTrail?base.partialPct:null,trailPct:base.partialTrail?base.trailPct:null,
   maxHoldMin:base.maxHoldMin,fullStepMaxHoldMin:base.fullStepMaxHoldMin,symbolLossCooldownMin:base.symbolLossCooldownMin,symbolDailyMaxLosses:base.symbolDailyMaxLosses},
   signals:Array.isArray(signals)?signals.length:0},
  budget:{pcts:[...o.budgetPcts],softPausePcts:[...o.softPausePcts],
   reserveRiskUSD:'실행기 reserveRiskUSD (scalp_executor #ladderPlan → scalp_ladder ladderReserve) = M×FL% + M×lev×(2×taker + reservePct): M = 계획한 모든 단계 증거금(남은 예약 추매 포함), FL = 최종선 75%, taker 0.06%(진입·청산 2회), reservePct = 스프레드 1bp + 슬리피지 2bp + 펀딩 1회 0.01% = 0.04%. 진입 때 한 번 계산하고 단계가 체결돼도 바뀌지 않음(체결분 수수료는 이 안에 있고 따로 더하지 않음). 러너(부분익절 뒤)는 0, 추매가 멈춘(STOPPED) 사다리는 열린 증거금으로 다시 계산(ladderHeldRisk). 당일 실현 손익은 청산된 거래만이라 겹치지 않음. 같은 구조의 실행기 OPEN_RISK_LIMIT(오늘 실현 손실 + 열린 reserve 합 + 새 reserve ≤ 순자산 × dailyLossPct)는 실계좌 사다리 진입에는 적용되지 않음(2026-12-01 승인).',
   formula:'예산 = D + ΣR + W_new ≤ X% × 정규화 자본. D = max(0, −(판단 5분봉 시작 T 전에 청산이 끝난 같은 KST 날짜 거래의 순손익 합, 수수료·펀딩 포함)). R = T에 열려 있던 포지션마다(그 봉에서 청산된 것 포함, T 직전 상태) 위 reserveRiskUSD 식 — 추매 남은 사다리는 계획 전체 M, 추매 멈춘 사다리는 체결 증거금, 러너 0. W_new = 새 사다리 계획 전체 M의 같은 식. 체결된 부분의 손실·수수료는 R 안에서만, 청산된 거래는 D에서만 셉니다(중복 없음). 펀딩은 reservePct의 1회분만.',
   addRule:'budgetEntryAdd: 추매가 체결될 봉의 시작 T에 D + ΣR > X%면 그 추매 보류. 남은 예약 추매는 이미 그 사다리의 R 안에 있어 추매 자체가 더하는 최악 손실은 0(이중 합산 없음). 그래서 진입 때 예산을 통과한 사다리의 추매는 그 뒤 손실이 예약분을 넘는 청산(갭) 외에는 보류되지 않음(D + ΣR은 진입 외에는 늘지 않음). 진입 봉 안의 추매는 진입 판정으로 갈음. 보류 시 그 단계와 이후 단계 추매 중단(실행기 STOPPED와 같이 평단·수량·익절가·최종선은 체결분 기준, 24시간 상한 유지, 모든 단계를 채우지 않아 8시간 상한 없음).',
   fullLadderWorstPct:worstPct,
   why:'X 근거: 사다리 1개를 최종선까지 다 채워 잃는 값(위 식)이 자본 대비 롱 A 24.5%·A+/S 30.6%·숏 A 12.3%(fullLadderWorstPct). 10·15%는 작은 사다리만 1개씩, 25%는 롱 A 사다리 1개, 40%는 롱 A+ 1개와 작은 숏 1개 정도가 들어가는 수준.'},
  definitions:Object.fromEntries(specs.map(sp=>[sp.key,sp.def])),
  metrics:{capital:`정규화 자본 $${C.toFixed(2)} (A급 사다리 $100 ÷ 종목당 ${base.maxMarginPct}%×${base.capShare})`,
   maxLoss:'1 최대 1건 손실: 청산 거래 순손익 최솟값(USD, 자본 대비 %)',
   intradayMdd:'2 장중 최대 낙폭: 5분봉 마감마다 자본 + 청산 거래 순손익 + 열린 포지션 평가(종가, 지불 수수료·펀딩·부분익절 반영)의 고점 대비 최대 하락(USD, 자본 대비 %). closedMdd는 기존 청산 기준 MDD',
   worstDay:'3 최악의 하루: KST 하루 끝 평가 − 시작 평가(같은 곡선), 당일 시작 평가 대비 %',
   net:'4 순손익·PF·거래 수: 청산 거래(수수료·펀딩 차감, 열린 거래 제외)',
   blocked:'5 막힌 진입: 현행 규칙은 통과했지만 비교안 규칙에 막힌 신호 수와 그 신호의 독립 재생(다른 포지션 무관, 현행 설정) 순손익 — 양수 합 = 포기한 수익, 음수 합 = 피한 손실. 막힌 추매: 추매가 멈춘 거래 수·건너뛴 단계 수와 (추매를 다 했을 독립 재생 − 실제) 순손익 차이',
   steps:'6 3·4단계: 청산 거래 중 3단계 이상·4단계 이상 체결',
   halves:`앞/뒤: 첫 신호 ~ ${period.midDay} 00:00 KST / 그 뒤 ~ 보고 시각 (거래·막힌 신호는 진입 시각, 낙폭·하루는 시각으로 나눔; 뒤쪽 낙폭 고점은 경계 시점 평가부터)`},
  consistency,
  rows,
  judge:{rule:`1~3(최대 1건·장중 낙폭·최악 하루)이 현행보다 나쁘지 않고 장중 낙폭이 줄어든 안 중, 장중 낙폭 감소율이 0.7배 감소율의 ${Math.round(o.similarDdShare*100)}% 이상인 안끼리 순손익을 0.7배와 비교; 뒤쪽 절반에서도 같은 조건을 다시 충족해야 '우세'`,
   similarDdShare:o.similarDdShare,...judge}};
}
const pctTxt=v=>v===null||v===undefined||!Number.isFinite(Number(v))?'—':`${Number(v)<0?'−':''}${Math.abs(Number(v)).toFixed(1)}%`;
const usdTxt=v=>`${Number(v)>=0?'+':'−'}$${Math.abs(Number(v)||0).toFixed(1)}`;
/** The second Telegram message (v7): the exposure comparison and its judge, Korean, one line per alternative. */
export function formatExposureTelegram(report){
 const x=report?.exposure;
 if(!x?.ok||!Array.isArray(x.rows)||!x.rows.length)return '';
 const c=x.baseline?.config||{},p=x.period||{},J=new Map((x.judge?.rows||[]).map(r=>[r.key,r]));
 const md=d=>String(d||'').slice(5).replace('-','/');
 const prev=d=>kstDay(dayStartOf(d)-1);
 const tiers=c.scoreTierMults?['B','B+','A','A+','S'].map(g=>`${g}${c.scoreTierMults[g]}`).join('/'):'—';
 const lines=[
  `🧪 [백테스트 비교안] ${report.dayKst||''} · 실계좌 패키지 · ${p.days??'—'}일 (앞 ${md(p.fromDay)}~${md(prev(p.midDay))} · 뒤 ${md(p.midDay)}~${md(p.toDay)})`,
  `• 기준선: ${Array.isArray(c.steps)?c.steps.join('·'):'—'} · 숏 ${c.shortSizeMult}x · 동시 ${c.maxOpen}(추매 중 ${c.maxOpenWhenAdding}) · 같은 방향 ${c.maxSameSide} · 등급 ${tiers} · capShare ${c.capShare} · 자본 $${Number(x.capitalUSD).toFixed(2)}${report.codeVersion?` · 코드 ${report.codeVersion}`:''}`,
  '• 순서: 거래·순손익·PF | ①최대1건 ②장중낙폭 ③최악하루 | 뒤쪽 ②·순손익·3/4단계 | 막힌 진입(포기/피함) → 판정',
  '━━━━━━━━━━━━━━━━━━',
 ];
 for(const r of x.rows){
  const a=r.all||{},b=r.back||{},j=J.get(r.key);
  const blk=a.blockedEntries?.n?` | 막힘 ${a.blockedEntries.n}(${usdTxt(a.blockedEntries.forgoneProfitUSD)}/${usdTxt(-a.blockedEntries.avoidedLossUSD)})`:'';
  const adds=a.blockedAdds?.trades?` · 추매중단 ${a.blockedAdds.trades}`:'';
  lines.push(`• ${r.label}: ${a.trades}건 ${usdTxt(a.netUSD)} PF ${Number(a.profitFactor)>=99?'∞':Number(a.profitFactor||0).toFixed(2)} | ①${pctTxt(a.maxLossPct)} ②${pctTxt(a.intradayMddPct)} ③${pctTxt(a.worstDay?.pct)} | 뒤 ${pctTxt(b.intradayMddPct)} ${usdTxt(b.netUSD)} ${b.step3??0}/${b.step4??0}${blk}${adds} → ${j?.verdictKo??'—'}`);
 }
 const w=x.judge?.winners||[];
 lines.push(`• 판정: ${x.judge?.rule||''}`);
 lines.push(`• 0.7배보다 우세(뒤쪽 유지): ${w.length?w.map(k=>x.rows.find(r=>r.key===k)?.label??k).join(' · '):'없음'}`);
 if(x.consistency&&x.consistency.packageRowsMatch===false)lines.push('⚠️ 비교 재생의 현행이 패키지 결과와 다름 — 비교 결과를 쓰지 마세요');
 return lines.join('\n');
}
/** Telegram's 4096-character limit: the text cut at line ends into parts of at most `max` (a longer line is cut). */
export function splitTelegramText(text,max=4096){
 const s=String(text||'');
 if(s.length<=max)return s?[s]:[];
 const out=[];let cur='';
 for(let line of s.split('\n')){
  while(line.length>max){if(cur){out.push(cur);cur=''}out.push(line.slice(0,max));line=line.slice(max)}
  if(cur&&cur.length+1+line.length>max){out.push(cur);cur=line}else cur=cur?`${cur}\n${line}`:line;
 }
 if(cur)out.push(cur);
 return out;
}

// ---- Loss-day comparison A / B / C / V8 (v10): replay comparison only, executors never read it ------------------------------
/** newPeriodFromKst: nominal KST date boundary after the 11-16~12-09 study; conditionLockedAtKst: exact KST timestamp when the
 * comparison rules were locked (only KST days observed from 00:00 to 24:00 strictly after this timestamp count as complete days
 * for new-period judgment); lossPcts: day-loss thresholds (% of day-start equity); worstDays: worst N complete days averaged;
 * unitMult: B/C factor applied once after the per-symbol cap. */
export const ABC_DEFAULTS=Object.freeze({
 newPeriodFromKst:'2026-12-10',
 conditionLockedAtKst:'2026-12-10T10:00:00+09:00',
 lossPcts:Object.freeze([3,5]),
 worstDays:3,
 unitMult:0.7,
});
/** Explicit disclosure of which testnet v8 rules are simulated vs unsimulated due to missing historical Crime/News/CVD logs. */
export const V8_COVERAGE=Object.freeze({
 simulated:Object.freeze([
  '사다리 단계 [1, 2, 3, 6] 단위 (현행 [2, 2, 4, 6] 대비 후반 집중)',
  '보유 상한 16시간 / 4단계 완주 후 4시간 (현행 24시간 / 8시간)',
  '반익절 20% · 트레일링 0.4% · 러너 2시간 (현행 30% · 0.5%)',
  '2단계부터 역방향 5분봉 추매 지연 (delayMinStep=2, 현행 3단계부터)',
  '숏 급변 폭 3.5% 미만 제외 (shortMinMovePct=3.5, 급변 폭 누락 숏은 유지)',
  '4단계 완주 후 최종선 −60% ROE (fullStepFinalLineRoePct=60, 현행 −75%)',
  '동일 시작 자본·실계좌 포트폴리오 한도(동시 3·같은 방향 3·추매 중 2)·숏 0.5배 기준선 위 비교',
 ]),
 unsimulated:Object.freeze([
  '크라임 레이더(crimeGuardMode=block) 신규·3/4단계 추매 차단 — 과거 크라임 레이더 스냅샷 미기록으로 재생 누락',
  '뉴스·상장 카탈리스트 가드(catalystGuard) — 과거 추매 시점 뉴스 스냅샷 부족으로 재생 누락',
  '2~4단계 추매 지연의 실시간 5분봉 CVD 조건 — 과거 5분봉 OHLCV만 기록되어 역방향 5분봉 조건만 재현',
 ]),
});
const DAY_RE=/^\d{4}-\d{2}-\d{2}$/;
/** Build the testnet v8 comparison config normalized onto the same starting capital and live portfolio rules as `base`. */
export function v8ComparisonConfig(base,testnetCfg=null){
 const tn=testnetCfg||defaultReplayPackages().testnet;
 return {
  ...base,
  name:'v8',
  steps:[...(Array.isArray(tn?.steps)&&tn.steps.length>=2?tn.steps:[1,2,3,6])],
  partialTrail:tn?.partialTrail!==false,
  partialPct:num(tn?.partialPct)??20,
  trailPct:num(tn?.trailPct)??0.4,
  runnerMaxHoldMin:num(tn?.runnerMaxHoldMin)??120,
  maxHoldMin:num(tn?.maxHoldMin)??960,
  fullStepMaxHoldMin:num(tn?.fullStepMaxHoldMin)??240,
  delayAdverse:tn?.delayAdverse!==false,
  delayMinStep:num(tn?.delayMinStep)??2,
  shortMinMovePct:num(tn?.shortMinMovePct)??3.5,
  fullStepFinalLineRoePct:pos(tn?.fullStepFinalLineRoePct)??60,
 };
}
/** C's signals (v10): re-run full signal selection with rsiExtremeOff=true so total score, eligibility, grade, sizing AND
 * subsequent entries freed by per-symbol cooldown release are all recomputed. Diagnostics also compare against A's list. */
export function selectRsiOffSignals(records,cfg,aSignals,{cooldownMs=DAILY_BACKTEST_DEFAULTS.cooldownMs,maxSignals=DAILY_BACKTEST_DEFAULTS.maxSignals}={}){
 const cfgC={...cfg,rsiExtremeOff:true},aKeys=new Map((Array.isArray(aSignals)?aSignals:[]).map(s=>[s.key,s]));
 const dropped={},methods={EVIDENCE:0,SAVED_BREAKDOWN:0,UNSCORABLE:0},transitions={};
 let gradeChanged=0,rsiPositive=0,rsiPtsSum=0,unscorableNearGate=0,savedBreakdown=0,savedBreakdownMatch=0,notHigher=true,keptFromA=0;
 for(const rec of Array.isArray(records)?records:[]){
  const k=sigKey(rec),a=aKeys.get(k);
  if(!a)continue;
  const p=prepareReplaySignal(rec,cfgC);
  const rsi=p.ok?{pts:p.sig.rsiPts,method:p.sig.rescore}:replayRsiExtremePts(rec,cfgC);
  methods[rsi.method]=(methods[rsi.method]||0)+1;
  if(rsi.pts>0){rsiPositive++;rsiPtsSum+=rsi.pts}
  const saved=num(rec?.score?.breakdown?.rsiExtreme);
  if(saved!==null&&rec.evidence){savedBreakdown++;if(saved===rsi.pts)savedBreakdownMatch++}
  if(rsi.method==='UNSCORABLE'&&Number(a.score)<Number(cfg.minScore)+5)unscorableNearGate++;
  if(!p.ok){dropped[p.reason]=(dropped[p.reason]||0)+1;continue}
  if(!(p.sig.score<=a.score))notHigher=false;
  if(p.sig.grade!==a.grade){gradeChanged++;const t=`${a.grade}→${p.sig.grade}`;transitions[t]=(transitions[t]||0)+1}
  keptFromA++;
 }
 const re=selectReplaySignals(records,cfgC,{cooldownMs,maxSignals});
 const out=re.signals;
 const released=out.filter(s=>!aKeys.has(s.key));
 for(const s of released)if(s.scoreFull!=null&&!(s.score<=s.scoreFull))notHigher=false;
 const cooldownReleased=released.length;
 return {signals:out,stats:{aSignals:aKeys.size,kept:out.length,keptFromA,dropped,droppedTotal:Object.values(dropped).reduce((x,y)=>x+y,0),gradeChanged,transitions,
  rsiPositive,avgRsiPts:rsiPositive?+(rsiPtsSum/rsiPositive).toFixed(2):0,methods,unscorable:methods.UNSCORABLE,unscorableNearGate,
  savedBreakdown,savedBreakdownMatch,cooldownReleased,includesCooldownReleased:true,noNewSignal:cooldownReleased===0,scoreNeverHigher:notHigher}};
}
/** KST days fromDay..toDay on an account value curve [{t, eq}] (5m closes): start = the value at the day's 00:00 KST (the last
 * point at or before it; the capital before the first point) = the capital + everything before the day (closed net + the open
 * positions' value, fees and funding paid): curveDays' startUSD. end = the value at 24:00, low = the lowest of the start and
 * every 5m close inside the day. Exact numbers (no rounding); partialStart: observation began after 00:00 KST; partialEnd: day
 * is not over at `now`; complete = !partialStart && !partialEnd. */
export function curveDayStats(curve,capitalUSD,fromDay,toDay,{now=Infinity,observedFrom=-Infinity}={}){
 const out=[];
 if(!fromDay||!toDay||!Array.isArray(curve))return out;
 let i=0,v=capitalUSD;
 for(let d=dayStartOf(fromDay);d<=dayStartOf(toDay);d+=DAY){
  while(i<curve.length&&curve[i].t<=d){v=curve[i].eq;i++}
  const s=v;let low=s;
  while(i<curve.length&&curve[i].t<=d+DAY){v=curve[i].eq;if(v<low)low=v;i++}
  const partialStart=Number.isFinite(observedFrom)&&d<observedFrom;
  const partialEnd=d+DAY>now;
  const partial=partialStart||partialEnd;
  out.push({day:kstDay(d),start:d,startUSD:s,endUSD:v,lowUSD:low,changeUSD:v-s,pct:s>0?(v-s)/s*100:null,lowPct:s>0?(low-s)/s*100:null,partial,partialStart,partialEnd,complete:!partial});
 }
 return out;
}
/** Loss days of curveDayStats rows (a segment's days): evaluated strictly on COMPLETE observation days (!d.partial) so ratios
 * are `도달 일수 / 데이터가 완전한 관측 일수`. Separate intraday low (lowPct) and day-close (pct) counts + worstDays averages. */
export function lossDayMetrics(days,{lossPcts=ABC_DEFAULTS.lossPcts,worstDays=ABC_DEFAULTS.worstDays,withDays=false}={}){
 const list=Array.isArray(days)?days:[],complete=list.filter(d=>!d.partial),n=list.length,cn=complete.length,eps=1e-9;
 const share=k=>cn?+(k/cn*100).toFixed(1):0;
 const intraday={},close={};
 for(const x of lossPcts){
  const i=complete.filter(d=>d.lowPct!==null&&d.lowPct<=-x+eps),c=complete.filter(d=>d.pct!==null&&d.pct<=-x+eps);
  intraday[x]={days:i.length,completeDays:cn,sharePct:share(i.length),ratioText:`${i.length}/${cn}`,list:i.map(d=>d.day)};
  close[x]={days:c.length,completeDays:cn,sharePct:share(c.length),ratioText:`${c.length}/${cn}`,list:c.map(d=>d.day)};
 }
 const worst=(key)=>{const w=complete.filter(d=>d[key]!==null).sort((a,b)=>a[key]-b[key]).slice(0,worstDays);
  return {n:w.length,avgPct:w.length?+(w.reduce((a,d)=>a+d[key],0)/w.length).toFixed(2):null,days:w.map(d=>({day:d.day,pct:+d[key].toFixed(2)}))}};
 const out={days:n,completeDays:cn,partialDays:n-cn,intraday,close,worstClose:worst('pct'),worstIntraday:worst('lowPct')};
 if(withDays)out.list=list.map(d=>({day:d.day,startUSD:r2(d.startUSD),endUSD:r2(d.endUSD),lowUSD:r2(d.lowUSD),pct:d.pct===null?null:+d.pct.toFixed(2),lowPct:d.lowPct===null?null:+d.lowPct.toFixed(2),...(d.partial?{partial:true,partialStart:d.partialStart===true,partialEnd:d.partialEnd===true}:{complete:true})}));
 return out;
}
/** The rows of the comparison: A (real-account package), size07 (legacy pre-cap x0.7, reference), B (post-cap x0.7), C (B + RSI=0
 * with full cooldown re-selection), and V8 (testnet v8 strategy rules on the same starting capital & live portfolio rules). */
export function abcSpecs(base,{unitMult=ABC_DEFAULTS.unitMult,v8Cfg=null}={}){
 const capX=base.capShare>0?+(1/base.capShare).toFixed(4):null;
 const v8=v8Cfg||v8ComparisonConfig(base);
 return [
  {key:'A',label:'A 기준선 (v8 전)',cfg:base,signals:'A',
   def:`실계좌 패키지 그대로: 사다리 ${base.steps.join('·')}, 등급 배수 ${['B','B+','A','A+','S'].map(g=>`${g} ${base.scoreTierMults?.[g]}`).join(' / ')}, 숏 ${packageShortMult(base)}배(등급 배수에 곱함), 사다리 예산 = $100 × 등급 × 숏 배수, 종목당 상한 1/capShare = ${capX}배(capShare ${base.capShare}).`},
  {key:'size07',label:'size07 (상한 전 ×0.7, 참고)',cfg:{...base,budgetMult:0.7},signals:'A',
   def:'기존 size07: 상한 적용 전 예산에 ×0.7(capShare 0.8→0.56과 같음). 상한에 걸리던 등급은 덜 줄어듦 — S 롱 1.4×0.7 = 0.98 ≤ 1.25 → 현행 1.25 대비 0.784배. 나머지 등급·숏은 0.7배.'},
  {key:'B',label:`B 크기 ×${unitMult} (상한 후)`,cfg:{...base,postCapBudgetMult:unitMult},signals:'A',
   def:`최종 사다리 예산(등급·숏 배수와 1/capShare 상한을 적용한 뒤)에 ×${unitMult}를 한 번만 곱함 → 첫 진입·각 추매 수량·증거금이 모든 등급(S 포함)·롱/숏에서 정확히 ${unitMult}배. 숏 0.5배·레버리지·단계·간격·최종선·진입 규칙은 A와 같음.`},
  {key:'C',label:'C = B + RSI 극단 0점',cfg:{...base,postCapBudgetMult:unitMult},signals:'C',
   def:`B에 더해 점수의 RSI 극단 항목(최대 5점)만 0점: 재생 총점 − 그 신호의 RSI 점수로 다시 채점해 최소 ${base.minScore}점·B급 숏 차단·등급·등급 크기·종목별 1시간 쿨다운 해제 후속 진입까지 다시 계산. 고래·CVD 등 다른 가감점은 그대로.`},
  {key:'V8',label:'V8 (테스트넷 v8 규칙)',cfg:v8,signals:'V8',
   def:`테스트넷 v8 규칙(사다리 ${v8.steps.join('·')}, 보유 ${Math.round(v8.maxHoldMin/60)}h/${Math.round(v8.fullStepMaxHoldMin/60)}h, 반익절 ${v8.partialPct}%·트레일 ${v8.trailPct}%, ${v8.delayMinStep}단계+ 역방향 5m 추매 지연, 숏 급변 <${v8.shortMinMovePct}% 제외, 4단계 후 최종선 −${v8.fullStepFinalLineRoePct}%)을 현행과 동일한 시작 자본·포트폴리오 한도·숏 ${packageShortMult(v8)}배 위에서 비교. 과거 크라임 레이더·뉴스·CVD 추매 지연은 미기록으로 누락.`},
 ];
}
function firstCompleteDayAfter(ts){
 if(!Number.isFinite(ts))return null;
 const d=kstDay(ts),start=dayStartOf(d);
 return ts<=start?d:kstDay(start+DAY);
}
/** The loss-day comparison of one report: A, size07, B, C and V8 side by side over the same bars, capital and period; per row
 * the whole period, front / back halves (exposurePeriod), prior, and newPeriod (judging strictly complete KST days after
 * conditionLockedAtKst). */
export function buildAbcReport({aSignals,cSignals,cStats=null,v8Signals=null,v8Cfg=null,bars,barsFor=null,base,capitalUSD,now,packageRows=null,size07Rows=null,options={},onRun=null}){
 const o={...ABC_DEFAULTS,...options};
 const C=pos(capitalUSD)??replayCapitalUSD(base);
 const first=(Array.isArray(aSignals)?aSignals:[]).reduce((m,s)=>Number(s.at)<m?Number(s.at):m,Infinity);
 const period=exposurePeriod(first,now);
 if(!period||!C)return {ok:false,reason:'NO_PERIOD'};
 const newDay=DAY_RE.test(String(o.newPeriodFromKst||''))?String(o.newPeriodFromKst):null;
 const newFrom=newDay?dayStartOf(newDay):null;
 const lockStr=typeof o.conditionLockedAtKst==='string'&&o.conditionLockedAtKst.trim()?o.conditionLockedAtKst.trim():null;
 const parsedLock=lockStr?Date.parse(lockStr):NaN;
 const lockAt=Number.isFinite(parsedLock)?parsedLock:newFrom;
 const firstCompleteNewDay=firstCompleteDayAfter(lockAt);
 const newJudgeFrom=firstCompleteNewDay?dayStartOf(firstCompleteNewDay):newFrom;
 const lossOpts={lossPcts:[...o.lossPcts],worstDays:o.worstDays};
 const v8Config=v8Cfg||v8ComparisonConfig(base);
 const v8List=Array.isArray(v8Signals)?v8Signals:(Array.isArray(aSignals)?aSignals.filter(s=>!(Number(v8Config.shortMinMovePct)>0&&isShortMoveConfirmedBelow(s,Number(v8Config.shortMinMovePct)))):[]);
 const specs=abcSpecs(base,{...o,v8Cfg:v8Config});
 const consistency={aRowsMatch:null,size07RowsMatch:null,bSameTrades:null,bBudgetExact:null,cIncludesCooldownReleased:cStats?.includesCooldownReleased??null,cScoreNeverHigher:cStats?.scoreNeverHigher??null,v8SameCapital:true};
 const same=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&JSON.stringify(a)===JSON.stringify(b);
 let aRows=null;
 const rows=specs.map(sp=>{
  const sigs=sp.signals==='C'?cSignals:sp.signals==='V8'?v8List:aSignals;
  const run=runExposureReplay(sigs,bars,sp.cfg,{rule:{},capitalUSD:C,now,barsFor});
  if(sp.key==='A'){aRows=run.rows;if(packageRows)consistency.aRowsMatch=same(run.rows,packageRows)}
  if(sp.key==='size07'&&size07Rows)consistency.size07RowsMatch=same(run.rows,size07Rows);
  if(sp.key==='B'&&aRows){
   consistency.bSameTrades=same(run.rows.map(rowKey),aRows.map(rowKey));
   consistency.bBudgetExact=consistency.bSameTrades&&run.rows.every((r,i)=>Math.abs(r.budgetUSD-o.unitMult*aRows[i].budgetUSD)<=1e-3&&Math.abs(r.marginUSD-o.unitMult*aRows[i].marginUSD)<=1e-3);
  }
  const dayStats=curveDayStats(run.curve,C,period.fromDay,period.toDay,{now,observedFrom:first});
  const newDayStats=newFrom!==null?curveDayStats(run.curve,C,period.fromDay,period.toDay,{now,observedFrom:lockAt??newFrom}):dayStats;
  const days=dayStats.map(d=>({day:d.day,start:d.start,startUSD:r4(d.startUSD),changeUSD:r4(d.changeUSD),pct:d.pct===null?null:+d.pct.toFixed(2)}));
  const seg=(start,end,curveStart,withDays=false,srcDays=dayStats)=>{
   const m=exposureWindowMetrics(run,{start,end,curveStart,days,packageRows:sp.key==='A'?null:aRows});
   const {blockedEntries,blockedAdds,...rest}=m;
   const dayFrom=Number.isFinite(start)?dayStartOf(kstDay(start)):-Infinity;
   return {...rest,lossDays:lossDayMetrics(srcDays.filter(d=>d.start>=dayFrom&&d.start<end),{...lossOpts,withDays})};
  };
  const out={key:sp.key,label:sp.label,
   all:seg(-Infinity,Infinity,-Infinity,true),front:seg(-Infinity,period.mid,-Infinity),back:seg(period.mid,Infinity,period.mid),
   ...(newFrom!==null?{prior:seg(-Infinity,newFrom,-Infinity),newPeriod:seg(newFrom,Infinity,newFrom,false,newDayStats)}:{}),
   skipped:run.skipped};
  if(typeof onRun==='function')try{onRun(sp.key)}catch{}
  return out;
 });
 const tierMults=['B','B+','A','A+','S'],cap=base.capShare>0?1/base.capShare:Infinity;
 const budgets={};
 for(const sp of specs){budgets[sp.key]={};for(const side of ['LONG','SHORT']){budgets[sp.key][side]={};for(const g of tierMults){
  const m=(Number(sp.cfg.scoreTierMults?.[g])||1)*(side==='SHORT'?packageShortMult(sp.cfg):1);
  const capped=Math.min(pos(sp.cfg.budgetMult)?m*sp.cfg.budgetMult:m,cap),x=pos(sp.cfg.postCapBudgetMult)?capped*sp.cfg.postCapBudgetMult:capped;
  budgets[sp.key][side][g]=r4(REPLAY_BASE_BUDGET_USD*x);
 }}}
 const ratioTo=k=>Object.fromEntries(['LONG','SHORT'].map(side=>[side,Object.fromEntries(tierMults.map(g=>[g,budgets.A[side][g]>0?r4(budgets[k][side][g]/budgets.A[side][g]):null]))]));
 const fmtDay=d=>`${d} 00:00 KST`;
 const frontEndDay=kstDay(period.mid-1);
 const newPeriodCompleteDays=rows[0]?.newPeriod?.lossDays?.completeDays??0;
 return {ok:true,capitalUSD:C,unitMult:o.unitMult,lossPcts:[...o.lossPcts],worstDays:o.worstDays,
  period:{...period,frontEndDay,midKst:fmtDay(period.midDay),newPeriodFromKst:newDay,newPeriodFrom:newFrom,
   conditionLockedAtKst:lockStr,conditionLockedAt:Number.isFinite(lockAt)?lockAt:null,
   firstCompleteNewDayKst:firstCompleteNewDay,newPeriodJudgeFrom:newJudgeFrom,
   newPeriodStarted:newFrom!==null&&newFrom<=now,
   newPeriodDays:newFrom!==null&&newFrom<=now?Math.round((dayStartOf(period.toDay)-newFrom)/DAY)+1:0,
   newPeriodCompleteDays},
  baseline:{config:{steps:[...base.steps],capShare:base.capShare,capMult:Number.isFinite(cap)?r4(cap):null,maxMarginPct:base.maxMarginPct??null,shortSizeMult:packageShortMult(base),
   sessionEuMult:base.sessionEuMult,scoreTierMults:{...base.scoreTierMults},scoreTiers:{...base.scoreTiers},minScore:base.minScore,blockBShort:base.blockBShort,
   maxOpen:base.maxOpen,maxSameSide:base.maxSameSide,maxOpenWhenAdding:base.maxOpenWhenAdding,finalLineRoePct:base.finalLineRoePct,leverage:base.leverage,adaptiveLeverage:base.adaptiveLeverage,
   tpNetPct:base.tpNetPct,partialPct:base.partialTrail?base.partialPct:null,trailPct:base.partialTrail?base.trailPct:null,maxHoldMin:base.maxHoldMin,fullStepMaxHoldMin:base.fullStepMaxHoldMin},
   signals:Array.isArray(aSignals)?aSignals.length:0},
  v8Config:publicConfig(v8Config),
  v8Coverage:V8_COVERAGE,
  definitions:Object.fromEntries(specs.map(sp=>[sp.key,sp.def])),
  budgets,ratios:{size07:ratioTo('size07'),B:ratioTo('B'),C:ratioTo('C'),V8:ratioTo('V8')},
  rescore:cStats?{...cStats,cSignals:Array.isArray(cSignals)?cSignals.length:0}:null,
  metrics:{
   dayStart:`당일 시작 순자산 = 정규화 자본 $${C.toFixed(2)} + 전날 24:00 KST까지 누적 손익(청산 거래 순손익 + 그 시각 열린 포지션 평가손익, 지불한 수수료·펀딩 포함) — exposure curveDays의 startUSD와 같은 곡선·같은 값. 크기는 복리 없이 정규화 그대로.`,
   intraday:`장중 −X% 도달일: 그 KST 날의 5분봉 마감마다 계좌 평가(자본 + 청산 순손익 + 열린 포지션 종가 평가)의 최저값이 당일 시작 순자산 대비 −X% 이하(미실현 포함). 표기 = 도달 일수 / 데이터가 완전한 관측 일수(00:00~24:00 KST 전체 관측일만, 시작 불완전일·진행 중 마지막 날 제외).`,
   close:'마감 기준 −X% 손실일: (그 날 24:00 평가 − 시작) ÷ 시작 ≤ −X% (완전 관측일 분모 기준).',
   worst:`최악 ${o.worstDays}일 평균: 완전 관측일 중 당일 시작 대비 장중 최저 수익률 하위 ${o.worstDays}일 평균(worstIntraday)과 일 마감 수익률 하위 ${o.worstDays}일 평균(worstClose)을 구분해 표시.`,
   others:'최대 1건 손실·장중 최대 낙폭(5분봉 종가 평가, 미실현 포함)·최악 하루·순손익(수수료·펀딩 차감)·PF·거래 수·3/4단계 거래 수: exposure와 같은 정의, 거래는 진입 시각으로 구간을 나눔.',
   segments:`전체(${period.fromDay}~${period.toDay}, 총 ${period.days}일) / 앞(${period.fromDay}~${frontEndDay}, ${period.frontDays}일) / 뒤(${period.midDay}~${period.toDay}, ${period.backDays}일) / 이전(~${newDay??'—'} 전) / 새 기간(조건 고정 ${lockStr??newDay??'—'}, 완전 관측 판정 ${firstCompleteNewDay??'—'}~)`},
  consistency,
  notes:[
   'B·C의 크기 축소는 재생의 $100 정규화 크기에서만 계산 — 실제 거래소 최소 주문 수량·명목가 미만이 되는 작은 사다리(예: 숏 B급)는 실행기에서 건너뛰거나 단계가 줄 수 있음(재생 미반영).',
   'C 재채점은 재생 총점에서 RSI 극단 점수를 뺀 값으로 최소 점수·B급 숏 차단·등급·주문 크기뿐 아니라 종목별 1시간 쿨다운이 풀려 들어오는 후속 진입(rescore.cooldownReleased)까지 다시 계산.',
   'V8은 테스트넷 v8 규칙([1,2,3,6]·16h/4h·20%/0.4%·2단계+ 지연·숏 3.5%·4단계 후 −60%)을 현행과 같은 시작 자본·포트폴리오 한도·숏 0.5배에 적용해 공정 비교. 과거 크라임 레이더·뉴스·실시간 CVD 추매 지연은 미기록으로 누락(v8Coverage.unsimulated).',
  ],
  rows};
}
const pctTxt1=v=>v===null||v===undefined||!Number.isFinite(Number(v))?'—':`${Number(v)<0?'−':Number(v)>0?'+':''}${Math.abs(Number(v)).toFixed(1)}%`;
/** The third Telegram message (v10): the loss-day comparison A / size07 / B / C / V8, Korean, per segment one line a row. */
export function formatAbcTelegram(report){
 const x=report?.abc;
 if(!x?.ok||!Array.isArray(x.rows)||!x.rows.length)return '';
 const c=x.baseline?.config||{},p=x.period||{},rs=x.rescore||{};
 const md=d=>String(d||'').slice(5).replace('-','/');
 const prev=d=>kstDay(dayStartOf(d)-1);
 const Ls=x.rows[0]?.all?.lossDays?Object.keys(x.rows[0].all.lossDays.intraday):[],LsTxt=Ls.map(l=>`−${l}%`).join('·')||'—';
 const tiers=c.scoreTierMults?['B','B+','A','A+','S'].map(g=>`${g}${c.scoreTierMults[g]}`).join('/'):'—';
 const drop=rs.dropped||{};
 const lockDisp=p.conditionLockedAtKst?p.conditionLockedAtKst.replace('T',' ').replace('+09:00',' KST'):(p.newPeriodFromKst?`${p.newPeriodFromKst} 00:00 KST`:'—');
 const lines=[
  `📉 [손실일 비교 A·B·C·V8] ${report.dayKst||''} · 동일 자본 $${Number(x.capitalUSD).toFixed(2)} · 총 ${p.days??'—'}일 (앞 ${md(p.fromDay)}~${md(prev(p.midDay))} ${p.frontDays??'—'}일 · 뒤 ${md(p.midDay)}~${md(p.toDay)} ${p.backDays??'—'}일)`,
  `• A 기준선: ${Array.isArray(c.steps)?c.steps.join('·'):'—'} · 숏 ${c.shortSizeMult}x · 등급 ${tiers} · capShare ${c.capShare}(상한 ${c.capMult??'—'}배) · 동시 ${c.maxOpen}·같은 방향 ${c.maxSameSide}${report.codeVersion?` · 코드 ${report.codeVersion}`:''}`,
  `• B: 상한 적용 후 최종 예산 ×${x.unitMult} → 모든 등급·롱숏 정확히 ${x.unitMult}배 · size07(참고): 상한 전 ×0.7 → S 롱 ${x.ratios?.size07?.LONG?.S ?? '—'}배`,
  `• C: B + RSI 극단 0점 재채점(후속 진입 포함) — A ${rs.aSignals??'—'} → C ${rs.cSignals??'—'} (유지 ${rs.keptFromA??'—'} · 쿨다운 해제 후속 +${rs.cooldownReleased??0} · 탈락 ${rs.droppedTotal??0}: ${c.minScore}미만 ${drop.SCORE_BELOW_MINIMUM??0}/B숏 ${drop.B_GRADE_SHORT_BLOCKED??0} · 등급변경 ${rs.gradeChanged??0})`,
  `• V8: 테스트넷 v8 재현([1·2·3·6]·16h/4h·20%/0.4%·2단계+5m지연·숏≥3.5%·4단계 후 −60%) | 누락: 크라임 레이더·뉴스 가드·CVD 추매지연(과거 미기록)`,
  `• 조건 고정: ${lockDisp} · 새 기간 판정 = 완전 관측일만(${p.firstCompleteNewDayKst?`${md(p.firstCompleteNewDayKst)}~`:'—'}) · %는 KST 당일 시작 순자산 대비 5m 종가(미실현 포함)`,
  `• 순서: 장중 ${LsTxt} (도달/완전) | 마감 ${LsTxt} | 최악 ${x.worstDays??ABC_DEFAULTS.worstDays}일 (장중/마감) | 최대1건·장중MDD | 순손익 PF 거래 4단계`,
 ];
 const seg=(title,key)=>{
  const head=x.rows[0]?.[key];if(!head)return;
  const hd=head.lossDays||{};
  const tot=hd.days??0,comp=hd.completeDays??0,part=hd.partialDays??0;
  lines.push('━━━━━━━━━━━━━━━━━━');
  lines.push(`[${title} · 총 ${tot}일 · 완전 관측 ${comp}일${part?` (불완전 ${part}일 제외)`:''}]`);
  for(const r of x.rows){
   const w=r[key];if(!w)continue;
   const d=w.lossDays||{},I=d.intraday||{},Cl=d.close||{};
   const cntI=v=>`${v?.days??0}/${v?.completeDays??comp}(${Math.round(v?.sharePct??0)}%)`;
   const cntC=v=>`${v?.days??0}/${v?.completeDays??comp}`;
   lines.push(`• ${r.key}: ${Ls.map(l=>cntI(I[l])).join('·')} | ${Ls.map(l=>cntC(Cl[l])).join('·')} | ${pctTxt1(d.worstIntraday?.avgPct)}/${pctTxt1(d.worstClose?.avgPct)} | ${pctTxt1(w.maxLossPct)}·${pctTxt1(w.intradayMddPct)} | ${usdTxt(w.netUSD)} PF ${Number(w.profitFactor)>=99?'∞':Number(w.profitFactor||0).toFixed(2)} ${w.trades}건 4단:${w.step4??0}`);
  }
 };
 seg('전체','all');
 seg(`앞 ${md(p.fromDay)}~${md(prev(p.midDay))}`,'front');
 seg(`뒤 ${md(p.midDay)}~${md(p.toDay)}`,'back');
 if(p.newPeriodFromKst){
  if(!p.newPeriodStarted){
   lines.push('━━━━━━━━━━━━━━━━━━');
   lines.push(`[새 기간 ${md(p.newPeriodFromKst)}~ · 아직 시작 전 (조건 고정 ${lockDisp})]`);
  }else if(!(p.newPeriodCompleteDays>0)){
   lines.push('━━━━━━━━━━━━━━━━━━');
   lines.push(`[새 기간 ${md(p.newPeriodFromKst)}~ · 완전 관측 0일 (조건 고정 ${lockDisp} · 첫 완전일 ${p.firstCompleteNewDayKst?md(p.firstCompleteNewDayKst):'—'} 00:00~24:00 KST 완료 후 판정)]`);
  }else{
   seg(`새 기간 ${md(p.firstCompleteNewDayKst||p.newPeriodFromKst)}~ (조건 고정 후 완전일)`,'newPeriod');
  }
 }
 const cs=x.consistency||{};
 if(cs.aRowsMatch===false)lines.push('⚠️ 비교 재생의 A가 패키지 결과와 다름 — 비교 결과를 쓰지 마세요');
 if(cs.bSameTrades===false||cs.bBudgetExact===false)lines.push('⚠️ B가 A와 같은 거래·정확한 배수가 아님 — 비교 결과를 쓰지 마세요');
 return lines.join('\n');
}

export function formatDailyBacktestTelegram(report){
 if(!report)return '';
 const cur=report.current||{},w7=report.window7d||{},all=report.windowAll||{};
 const warns=Array.isArray(report.warnings)?report.warnings:[];
 const headIcon=warns.length?'⚠️':'📊';
 const pfTxt=v=>v>=99?'∞':Number(v||0).toFixed(2);
 const sgn=v=>`${Number(v)>=0?'+':'−'}$${Math.abs(Number(v)||0).toFixed(2)}`;
 const cfg=report.liveConfig||{};
 const line=(label,s)=>`• ${label} (${s.trades??0}건): 승률 ${s.winRatePct??0}% · PF ${pfTxt(s.profitFactor)} · 마지막선 ${(s.finalLines??0)+(s.emergencyStops??0)}건(${sgn(s.finalLineLossUSD)}) · 수수료 ${sgn(-(Math.abs(Number(s.feeUSD)||0)))} · 순손익 ${sgn(s.netUSD)}`;
 const lines=[
  `${headIcon} [일일 자동 백테스트] ${report.dayKst||''}${report.trigger==='STARTUP_CATCHUP'?' (시작 후 재실행)':''}`,
  '━━━━━━━━━━━━━━━━━━',
  `• 실계좌 설정 재생: ${Array.isArray(cfg.steps)?cfg.steps.join('·'):'—'} · 간격 ≥${cfg.spacingMinPct ?? '—'}% · TP ${cfg.tpNetPct ?? '—'}% · ${cfg.partialTrail?`${cfg.partialPct}% 반익절 · ${cfg.trailPct}% 트레일`:'전량 익절'} · 보유 ${Math.round((cfg.maxHoldMin||0)/60)}h(4단계 체결 후 ${Math.round((cfg.fullStepMaxHoldMin||0)/60)}h) · 유럽 ${cfg.sessionEuMult ?? '—'}x${packageShortMult(cfg)<1?` · 숏 ${packageShortMult(cfg)}x`:''} · ${euShortFloorText(cfg)}`,
  `• 신호 ${report.signalsLoaded ?? 0}건 → 재생 ${report.replayed ?? 0}건 ($100/건 정규화)`,
  line('최근 14일',cur),
  line('최근 7일',w7),
  line(`전체 ${report.allDays ?? ''}일`,all),
 ];
 const ind=report.independent?.current;
 if(ind)lines.push(`• 동시 보유 제한 없이(신호 품질, 14일 ${ind.trades??0}건): 승률 ${ind.winRatePct??0}% · PF ${pfTxt(ind.profitFactor)} · 순손익 ${sgn(ind.netUSD)}`);
 const b=report.breakdown14d;
 if(b?.bySide){
  const L=b.bySide.LONG||{},S=b.bySide.SHORT||{};
  lines.push(`• 방향(14일): 롱 ${L.trades??0}건 PF ${pfTxt(L.profitFactor)} ${sgn(L.netUSD)} · 숏 ${S.trades??0}건 PF ${pfTxt(S.profitFactor)} ${sgn(S.netUSD)}`);
 }
 if(cur.bySession){
  const s=cur.bySession;
  lines.push(`• 세션별(14일): 아시아 ${s.ASIA?.winRatePct??0}%(${sgn(s.ASIA?.netUSD)}) · 유럽 ${s.EUROPE?.winRatePct??0}%(${sgn(s.EUROPE?.netUSD)}) · 미국 ${s.US?.winRatePct??0}%(${sgn(s.US?.netUSD)})`);
 }
 const tn=report.packages?.testnet?.current;
 if(tn)lines.push(`• 테스트넷 설정(14일, 유럽 ${report.packages.testnet.config?.sessionEuMult ?? '—'}x): ${tn.trades??0}건 · 승률 ${tn.winRatePct??0}% · PF ${pfTxt(tn.profitFactor)} · ${sgn(tn.netUSD)}`);
 if(Array.isArray(report.alternatives)&&report.alternatives.length){
  lines.push('• 대안 비교 (14일 · $100/건 정규화):');
  for(const alt of report.alternatives){
   lines.push(`  - ${alt.label}: ${alt.trades}건 · 승률 ${alt.winRatePct}% · PF ${pfTxt(alt.profitFactor)} · ${sgn(alt.netUSD)}${alt.independent14d?` (제한 없이 ${sgn(alt.independent14d.netUSD)})`:''}`);
  }
  // v5: the worst trade and the drawdown of the risk-reduction alternatives next to the package, as % of the capital.
  const risk=report.alternatives.filter(a=>RISK_ALT_KEYS.includes(a.key));
  const cap=Number(report.riskCapital?.usd);
  if(risk.length&&cap>0){
   const pct=v=>v!==null&&v!==undefined&&Number.isFinite(Number(v))?`${Number(v)<0?'−':''}${Math.abs(Number(v)).toFixed(1)}%`:'—';
   // allLines: the final-line count of the whole period (a package summary splits it, an alternative's `all` has the sum).
   const rl=(label,a,all,allLines)=>`  - ${label}: 최대 1건 ${pct(a?.maxLossPctOfCapital)} · MDD ${pct(a?.maxDrawdownPctOfCapital)} (14일) / ${pct(all?.maxLossPctOfCapital)} · ${pct(all?.maxDrawdownPctOfCapital)} (전체) · 전체 마지막선 ${allLines??0}건(${sgn(all?.finalLineLossUSD)})`;
   lines.push(`• 위험 비교 (자본 대비, 자본 $${cap.toFixed(2)} = A급 사다리 $100 ÷ 종목당 ${report.riskCapital.maxMarginPct ?? '—'}%×${report.riskCapital.capShare ?? '—'} · 최종선 대안은 4단계 체결 후 선만 변경):`);
   lines.push(rl('현행',cur,all,(all.finalLines??0)+(all.emergencyStops??0)));
   for(const a of risk)lines.push(rl(a.label,a,a.all,a.all?.finalLines));
  }
 }
 lines.push(warns.length
  ?`• 점검 경보: ${warns.join(' / ')}`
  :'• 상태: 정상 (현재 설정 유지 · 자동 변경 없음)');
 return lines.join('\n');
}

function readJsonSafe(file,fallback){
 try{if(file&&fs.existsSync(file))return JSON.parse(fs.readFileSync(file,'utf8'))}catch{}
 return fallback;
}
const sleepMs=ms=>new Promise(r=>{const t=setTimeout(r,ms);t.unref?.()});

/** Per-symbol windows [first - preWindowMs, last + postMs] merged where they overlap, newest first. */
export function barWindows(signals,{now=Date.now(),preWindowMs=DAILY_BACKTEST_DEFAULTS.preWindowMs,postMs}={}){
 const by=new Map();
 for(const s of signals){(by.get(s.symbol)||by.set(s.symbol,[]).get(s.symbol)).push(s.at)}
 const out=[];
 for(const [symbol,ats] of by){
  ats.sort((a,b)=>a-b);let cur=null;
  for(const a of ats){
   const w={symbol,start:Math.floor((a-preWindowMs)/BAR_MS)*BAR_MS,end:Math.min(now,a+postMs)};
   if(cur&&w.start<=cur.end)cur.end=Math.max(cur.end,w.end);else{cur=w;out.push(cur)}
  }
 }
 return out.sort((a,b)=>b.end-a.end);
}

export class DailyBacktestScheduler{
 constructor({
  directory=null,
  getConfigs=()=>({live:scalpLiveExecConfig({}),testnet:scalpExecConfig({})}),
  fetchBars=(symbol,startMs,endMs,o)=>fetchBingx5mBars(symbol,startMs,endMs,o),
  sendText=async()=>{},
  runHourKst=3,
  runMinuteKst=30,
  now=()=>Date.now(),
  sleep=sleepMs,
  isBusy=()=>false,
  onReport=()=>{},
  options={},
  log=()=>{},
  codeVersion=null,
  // Memory record of each run (status().lastRunMemory, latest.json memory.dailyBacktest): the process memory at every phase
  // and every memorySampleMs while it waits on reads; 0 = the phase marks only, null = off. Never in the report.
  memorySampleMs=5000,
  // Strategy study (strategy_study.mjs, replay only): {enabled, options}. Off unless set (the server turns it on). It runs after
  // the report and its messages, on its own extra reads, and is kept in status().lastStudy (latest.json), never in the report.
  study=null,
 }={}){
  this.directory=directory;
  // The running code (server: the commit's display version), kept in the report as its baseline.
  this.codeVersion=typeof codeVersion==='function'?codeVersion:()=>codeVersion??null;
  this.file=directory?path.join(directory,DAILY_BACKTEST_FILE):null;
  this.getConfigs=getConfigs;
  this.fetchBars=fetchBars;
  this.sendText=sendText;
  this.runHourKst=runHourKst;
  this.runMinuteKst=runMinuteKst;
  this.now=now;
  this.sleep=sleep;
  this.isBusy=isBusy;
  this.onReport=onReport;
  this.opts={...DAILY_BACKTEST_DEFAULTS,...options};
  this.log=log;
  this.memorySampleMs=memorySampleMs;
  this.study=study&&study.enabled!==false?{maxRequests:500,...study}:null;
  this.running=false;
  this.progress=null;
  this.state=readJsonSafe(this.file,{lastRunDayKst:null,lastReport:null});
 }

 #save(){
  if(!this.file)return;
  try{
   fs.mkdirSync(path.dirname(this.file),{recursive:true});
   const tmp=`${this.file}.tmp`;
   fs.writeFileSync(tmp,JSON.stringify(this.state,null,2));
   fs.renameSync(tmp,this.file);
  }catch{}
 }

 status(){
  return {
   running:this.running,
   version:DAILY_BACKTEST_VERSION,
   scheduleKst:`${String(this.runHourKst).padStart(2,'0')}:${String(this.runMinuteKst).padStart(2,'0')} KST`,
   lastRunDayKst:this.state.lastRunDayKst||null,
   catchUp:this.state.catchUp||null,
   progress:this.running?this.progress:null,
   lastReport:this.state.lastReport||null,
   lastRunMemory:this.state.lastRunMemory||null,
   lastStudy:this.state.lastStudy||null,
  };
 }
 /** The memory of the last run (and of the one running), for latest.json memory.dailyBacktest. */
 memoryStatus(){
  return {running:this.running,phase:this.running?this.progress?.phase??null:null,lastRun:this.state.lastRunMemory||null};
 }

 shouldRunNow(ts=this.now()){
  const p=kstParts(ts);
  if(this.state.lastRunDayKst===p.day)return false;
  const curMin=p.hour*60+p.minute;
  const targetMin=this.runHourKst*60+this.runMinuteKst;
  return curMin>=targetMin;
 }

 async tick(){
  if(this.running||!this.shouldRunNow())return null;
  return this.runNow({notify:true,trigger:'SCHEDULE'});
 }

 /** The last report is missing, found no signal, or was made by another replay version: replace it once (per version
  * and KST day, kept on disk so restarts do not repeat it). */
 needsCatchUp(ts=this.now()){
  const rep=this.state.lastReport;
  const stale=!rep||!(Number(rep.signalsLoaded)>0)||Number(rep.version||1)!==DAILY_BACKTEST_VERSION;
  if(!stale)return false;
  const c=this.state.catchUp;
  if(c?.key!==`${DAILY_BACKTEST_VERSION}|${kstDay(ts)}`)return true;
  // A run that finished (even with no signal) is not repeated that day. One cut short by a restart (an auto-update
  // restart killed the 2026-12-09 10:45 v7 run) never marked done: it is tried again, at most CATCH_UP_MAX_ATTEMPTS
  // times a day so a run that itself takes the process down does not loop.
  return !c.done&&(Number(c.attempts)||1)<CATCH_UP_MAX_ATTEMPTS;
 }
 async catchUp(){
  if(this.running||!this.needsCatchUp())return null;
  const t=this.now(),key=`${DAILY_BACKTEST_VERSION}|${kstDay(t)}`;
  const attempts=this.state.catchUp?.key===key?(Number(this.state.catchUp.attempts)||1)+1:1;
  this.state.catchUp={key,at:t,attempts,done:false,reason:!this.state.lastReport?'NO_REPORT':!(Number(this.state.lastReport.signalsLoaded)>0)?'NO_SIGNALS':'VERSION'};
  this.#save();
  const p=kstParts(t),due=p.hour*60+p.minute>=this.runHourKst*60+this.runMinuteKst;
  // Before today's scheduled time the scheduled run still comes; after it, this run is today's.
  const r=await this.runNow({notify:true,trigger:'STARTUP_CATCHUP',markDay:due});
  if(r&&r.ok!==false&&this.state.catchUp?.key===key){this.state.catchUp={...this.state.catchUp,done:true};this.#save()}
  return r;
 }

 async #waitIdle(){
  const until=this.now()+this.opts.maxWaitBusyMs;
  while(this.isBusy()&&this.now()<until)await this.sleep(2000);
 }
 /** 5m bars for every window, at most maxRequests reads, requestGapMs apart, never while a scan runs. */
 async #loadBars(windows,fetchState){
  // symbol -> PackedBars (memory, 2026-12-09: was symbol -> [{t,o,h,l,c}], about 150 bytes a bar on the heap).
  const bars=new Map(),O=this.opts;
  let lastReq=-Infinity,failStreak=0;
  for(const w of windows){
   const chunks=[];
   for(let s=w.start;s<w.end;s+=O.maxBarsPerRequest*BAR_MS)chunks.push([s,Math.min(w.end,s+O.maxBarsPerRequest*BAR_MS-1)]);
   if(fetchState.requests+chunks.length>O.maxRequests){fetchState.truncated++;continue}
   const got=[];
   for(const [s,e] of chunks){
    let rows=null;
    for(let attempt=0;attempt<2&&rows===null;attempt++){
     await this.#waitIdle();
     const wait=lastReq+O.requestGapMs*(attempt?4:1)-this.now();
     if(wait>0)await this.sleep(wait);
     lastReq=this.now();fetchState.requests++;
     try{rows=await this.fetchBars(w.symbol,s,e,{limit:O.maxBarsPerRequest})}catch{rows=null}
     if(rows===null)fetchState.failed++;
    }
    if(rows===null){failStreak++;if(failStreak>=5){fetchState.aborted=true;return bars}continue}
    failStreak=0;got.push(...rows);
    this.progress={...(this.progress||{}),requests:fetchState.requests};
   }
   const list=normalizeBars(got).filter(b=>b.t+BAR_MS<=this.now());
   got.length=0;
   // Packed per symbol (PackedBars); a second window of the symbol is merged as before (normalizeBars: the newer read wins).
   if(list.length){const old=bars.get(w.symbol);bars.set(w.symbol,new PackedBars(old?.length?normalizeBars([...old.bars(),...list]):list))}
   fetchState.windowsDone++;
   this.progress={...(this.progress||{}),windowsDone:fetchState.windowsDone};
  }
  return bars;
 }

 /** The strategy study after the report: reads the pool's windows the bars do not already cover, then replays every setting
  * (strategy_study.mjs), waiting for a scan and letting the event loop run between settings. */
 async #runStudy({pool,base,bars,tNow,trigger}){
  const O=this.opts;
  this.progress={...this.progress,phase:'STUDY_FETCH'};
  const postMs=Math.max(...Object.values(STUDY_DIMS_MAXHOLD(base)))*MIN+15*MIN;
  const need=barWindows(pool.pool,{now:tNow,preWindowMs:O.preWindowMs,postMs}).filter(w=>{
   const b=bars.get(w.symbol);if(!b?.length)return true;
   const n=b.indexAtOrAfter(w.end)-b.indexAtOrAfter(w.start),expected=Math.max(1,(Math.min(w.end,b.lastT+BAR_MS)-w.start)/BAR_MS);
   return b.firstT>w.start||b.lastT+BAR_MS<Math.min(w.end,tNow-10*MIN)||n<0.9*expected;
  });
  const fetchState={requests:0,failed:0,truncated:0,windows:need.length,windowsDone:0,symbols:new Set(need.map(w=>w.symbol)).size,aborted:false,gapMs:O.requestGapMs,maxRequests:this.study.maxRequests};
  const saved=this.opts.maxRequests;this.opts.maxRequests=this.study.maxRequests;
  let extra;try{extra=await this.#loadBars(need,fetchState)}finally{this.opts.maxRequests=saved}
  for(const [sym,b] of extra){const old=bars.get(sym);bars.set(sym,old?.length?new PackedBars(normalizeBars([...old.bars(),...b.bars()])):b)}
  extra.clear();
  this.progress={...this.progress,phase:'STUDY'};
  const idle=async()=>{await this.#waitIdle();await new Promise(r=>setImmediate(r))};
  const study=await runStrategyStudy({pool:pool.pool,barsOf:sym=>bars.get(sym)||null,base,now:tNow,yieldFn:idle,options:this.study.options||{},label:base.name});
  this.state.lastStudy={...study,trigger,poolExcluded:pool.excluded,fetch:fetchState};
  this.#save();
  this.log(`STRATEGY_STUDY ${study.ok?'OK':study.reason} settings=${study.run?.settings??0} reads=${fetchState.requests} ms=${study.run?.ms??0}`);
  try{this.onReport(this.state.lastReport)}catch{}
 }

 async runNow({notify=true,signals=null,trigger='MANUAL',markDay=true}={}){
  if(this.running)return {ok:false,reason:'ALREADY_RUNNING'};
  this.running=true;
  const tNow=this.now();
  const {day}=kstParts(tNow);
  const O=this.opts;
  this.progress={phase:'LOAD',startedAt:tNow,trigger};
  const mem=this.memorySampleMs==null?null:memoryPeakTracker({intervalMs:Number(this.memorySampleMs)||0});
  let ok=false;
  try{
   const raw=this.getConfigs?.()||{};
   const pk={live:ladderReplayConfig(raw.live??scalpLiveExecConfig({}),{name:'live'}),testnet:ladderReplayConfig(raw.testnet??scalpExecConfig({}),{name:'testnet'})};
   const loaded=Array.isArray(signals)?{signals:signals.map(s=>({kind:'MOVE_REVERSAL',venue:'TESTNET',...s})),stats:{files:0,provided:signals.length}}:collectScalpSignals(this.directory,{now:tNow,lookbackDays:O.maxLookbackDays,minSignalAgeMs:O.minSignalAgeMs});
   // The EU short floor the other way round from the real-account package: #479's 80 when it is off (the default since
   // 2026-12-08), off when SCALP_EU_SHORT_MIN_SCORE turned it on. Its own signal selection (the per-symbol cooldown can let
   // other signals through), whose candles are read too.
   const euFloorAlt=euShortFloorOn(pk.live)?{key:'euShortFloorOff',label:`유럽 숏 ${pk.live.euShortMinScore}점 하한 해제`,euShortMinScore:0}
    :{key:'euShortFloor80',label:'유럽 숏 80점 하한 (#479, SCALP_EU_SHORT_MIN_SCORE=80)',euShortMinScore:80};
   const sel={live:selectReplaySignals(loaded.signals,pk.live,O),testnet:selectReplaySignals(loaded.signals,pk.testnet,O),
    liveEuFloorAlt:selectReplaySignals(loaded.signals,{...pk.live,euShortMinScore:euFloorAlt.euShortMinScore},O)};
   // v10 loss-day comparison C (RSI=0 with full cooldown re-selection) & V8 (testnet v8 rules on live capital/limits).
   // Made from the raw records before they are let go; a failure there costs only the comparison.
   let abcSel=null,v8Sel=null;
   const abcBase=raw.abcBaseline?ladderReplayConfig(raw.abcBaseline,{name:'live'}):pk.live;
   const aSignals=raw.abcBaseline?selectReplaySignals(loaded.signals,abcBase,O).signals:sel.live.signals;
   const v8Cfg=v8ComparisonConfig(abcBase,pk.testnet);
   try{abcSel=selectRsiOffSignals(loaded.signals,abcBase,aSignals,O)}catch(e){abcSel={error:String(e?.message||e).slice(0,200)};this.log(`ABC_SELECT_FAILED ${abcSel.error}`)}
   try{v8Sel=selectReplaySignals(loaded.signals,v8Cfg,O)}catch(e){v8Sel={error:String(e?.message||e).slice(0,200)};this.log(`V8_SELECT_FAILED ${v8Sel.error}`)}
   // Strategy study pool (replay only): made from the raw records here, run after the report. Its base is the Gate.io real
   // account's config when the server gives one, else the real-account package.
   let studyPool=null,studyBase=null;
   if(this.study){
    try{studyBase=raw.gate?ladderReplayConfig(raw.gate,{name:'gate'}):pk.live;studyPool=buildStudyPool(loaded.signals,studyBase,this.study.options||{})}
    catch(e){studyPool=null;this.log(`STUDY_POOL_FAILED ${String(e?.message||e).slice(0,200)}`)}
   }
   // The raw log records are not read after the selection (only their count): let go before the bars are read.
   const signalsLoaded=loaded.signals.length;
   mem?.mark('SIGNALS');
   loaded.signals=null;
   const union=new Map();
   for(const s of [...aSignals,...sel.live.signals,...sel.testnet.signals,...sel.liveEuFloorAlt.signals,...(abcSel?.signals||[]),...(v8Sel?.signals||[])])if(!union.has(s.key))union.set(s.key,s);
   const postMs=Math.max(abcBase.maxHoldMin,pk.live.maxHoldMin,pk.testnet.maxHoldMin)*MIN+15*MIN;
   const windows=barWindows([...union.values()],{now:tNow,preWindowMs:O.preWindowMs,postMs});
   const fetchState={requests:0,failed:0,truncated:0,windows:windows.length,windowsDone:0,symbols:new Set(windows.map(w=>w.symbol)).size,aborted:false,gapMs:O.requestGapMs,maxRequests:O.maxRequests};
   this.progress={...this.progress,phase:'FETCH',windows:windows.length,signals:union.size};
   const bars=await this.#loadBars(windows,fetchState);
   mem?.mark('FETCHED');
   this.progress={...this.progress,phase:'REPLAY'};

   const cut={d7:tNow-7*DAY,d14:tNow-O.lookbackDays*DAY};
   // Each signal replays on its own range of its symbol's packed bars (replayBarRange: the same rows as on the whole list),
   // made for that replay and let go after it.
   const barsFor=(s,cfg)=>replayBarRange(bars.get(s.symbol),s,cfg);
   const replay=(list,cfg)=>{const rows=[];let noBars=0,priceMismatch=0;
    for(const s of list){const b=bars.get(s.symbol);const r=b?simulateLadderReplay(s,barsFor(s,cfg),cfg):null;
     if(!r){if(b?.length&&b.lastT>=s.at&&b.firstT<=s.at)priceMismatch++;else noBars++;continue}
     // Still open when the bars end: open at now, or a data gap (a failed read) when the bars stop well before now.
     if(r.open&&r.exitAt<tNow-30*MIN)r.reason='DATA_END';
     rows.push(r)}
    return {rows,noBars,priceMismatch}};
   const packageReport=(name,cfg,full=true)=>{
    const {rows,noBars,priceMismatch}=replay(sel[name].signals,cfg);
    const pf=applyPortfolioRules(rows,cfg);
    const all=pf.rows,w14=all.filter(r=>r.at>=cut.d14),w7=all.filter(r=>r.at>=cut.d7);
    // Signal quality without the open / same-side caps (one position per coin and the loss cooldown kept): the caps make
    // the package result depend on which signal came first, this view does not.
    const ind=independentRows(rows,cfg),ind14=ind.filter(r=>r.at>=cut.d14);
    const sum=x=>summarizeReplay(x,{capitalUSD:replayCapitalUSD(cfg)});
    return {rows:all,raw:rows,report:{config:publicConfig(cfg),signals:sel[name].signals.length,excluded:sel[name].excluded,noBars,priceMismatch,replayed:rows.length,portfolioSkipped:pf.skipped,
     current:sum(w14),window7d:sum(w7),windowAll:sum(all),
     independent:{current:sum(ind14),windowAll:sum(ind),bySide14d:breakdownReplay(ind14).bySide,bySideAll:breakdownReplay(ind).bySide},
     ...(full?{breakdown14d:breakdownReplay(w14),breakdownAll:breakdownReplay(all)}:{breakdown14d:{bySide:breakdownReplay(w14).bySide}})}};
   };
   const live=packageReport('live',pk.live),testnet=packageReport('testnet',pk.testnet);
   // The testnet package's rows are not read again (its report is made): let go.
   testnet.rows=null;testnet.raw=null;
   mem?.mark('PACKAGES');
   const firstAt=live.rows.length?live.rows[0].at:null;
   const allDays=firstAt?Math.max(1,Math.ceil((tNow-firstAt)/DAY)):0;

   // Alternatives on the real-account package (same signals, same portfolio rules): v1's three and the short limits.
   const base=pk.live;
   const shortLast4=shortLastStepUnits(base.steps,4);
   const altSpecs=[
    {key:'conservative',label:'보수형 (TP 0.6% · 50% · 0.8%)',cfg:{...base,tpNetPct:0.6,partialPct:50,trailPct:0.8,partialTrail:true}},
    {key:'extended',label:'확장형 (TP 1.0% · 30% · 0.5%)',cfg:{...base,tpNetPct:1.0,partialPct:30,trailPct:0.5,partialTrail:true}},
    {key:'euHalf',label:'유럽축소 (유럽 0.5x)',cfg:{...base,sessionEuMult:0.5},resize:true},
    {key:'shortSteps3',label:`숏 ${base.steps.slice(0,3).join('·')}까지만 (4단계 없음)`,cfg:{...base,stepsBySide:{SHORT:base.steps.slice(0,3)}}},
    {key:'shortNo4hUp',label:'4H 상승 중 숏 금지',cfg:base,filter:s=>!(s.direction==='SHORT'&&s.trend4h==='up')},
    // v6: the package already holds the executor's SHORT cut (SCALP_LIVE_SHORT_SIZE_MULT, default 0.5), so the alternative is
    // the other way round and replaces the side multiplier (never x it: no 0.25x): 1.0 while the package cuts, 0.5 when not.
    shortSideAlt(base),
    {key:'longOnly',label:'롱만 (참고)',cfg:base,filter:s=>s.direction!=='SHORT'},
    // From the testnet trades 11-25~12-08 (2026-12-08 review): EU shorts >= 80 lost while < 80 gained; shorts with the coin and
    // BTC 4H both down held 7 of 8 final lines; shorts on 2.5~3.5 % moves lost. Compared here on the replay, never applied
    // (the EU short floor itself was lifted by default on 2026-12-08 with the user's approval; the row shows the other way).
    {key:euFloorAlt.key,label:euFloorAlt.label,cfg:{...base,euShortMinScore:euFloorAlt.euShortMinScore},list:sel.liveEuFloorAlt.signals},
    {key:'shortNoDoubleDown',label:'숏: 코인·BTC 4H 모두 하락이면 금지',cfg:base,filter:s=>!(s.direction==='SHORT'&&s.trend4h==='down'&&s.btcTrend4h==='down')},
    {key:'shortMinMove35',label:'숏 급변 3.5% 미만 금지',cfg:base,filter:s=>!(isShortMoveConfirmedBelow(s,3.5)||isShortMoveMissing(s))},
    // Short risk (2026-12-08, testnet trades since 11-28: 4-step shorts 7 wins +$144 / 7 losses −$1,175; shorts with the
    // largest trend bonus 157 trades PF 0.96; 35 of the 36 S-grade trades were shorts). Replay comparison only, never applied.
    // The short ladder keeps the package's unit (budget / all units of base.steps), as shortSteps3: only the last step's
    // units change; the spacing and the final line (finalLineRoePct on the average) do not depend on the steps.
    {key:'shortLastStep4',label:`숏 ${shortLast4.length}단계 4단위 (${shortLast4.join('·')})`,cfg:{...base,stepsBySide:{SHORT:shortLast4}}},
    {key:'shortHighTier1x',label:'숏 S·A+ 1.0배',cfg:{...base,tierMultsBySide:SHORT_HIGH_TIER_1X},resize:true},
    {key:'shortRiskCombo',label:`숏 ${shortLast4.length}단계 4단위 + S·A+ 1.0배 (함께)`,cfg:{...base,stepsBySide:{SHORT:shortLast4},tierMultsBySide:SHORT_HIGH_TIER_1X},resize:true},
    // Real-account risk reduction (2026-12-08, INITUSDT SHORT B+ 76 filled all four steps and closed at the final line −75 %
    // ROE, −$149 on ~$642). Replay comparison only, never applied. finalLine60 / finalLine50: the line once every step is
    // filled at −60 / −50 % ROE on the average (both sides); the line before it (EMERGENCY_ROE_STOP), the spacing cap
    // (0.45 x finalLineRoePct / leverage) and the 8 h / 24 h caps stay the package's. The executor has one setting for all of
    // those (SCALP_EMERGENCY_STOP_ROE_PCT), so applying exactly this needs a setting of its own. size07: the ladder budget x 0.7
    // (unit, every step, quantity and margin) under the unchanged per-symbol cap 1 / capShare, the steps, spacing and line
    // ratios unchanged; the same signals and the same count-based portfolio rules (the replay has no account margin limits).
    {key:'finalLine60',label:'최종선 −60% ROE',cfg:{...base,fullStepFinalLineRoePct:60}},
    {key:'finalLine50',label:'최종선 −50% ROE',cfg:{...base,fullStepFinalLineRoePct:50}},
    {key:'size07',label:'1건 크기 0.7배',cfg:{...base,budgetMult:0.7}},
    {key:'size07FinalLine60',label:'0.7배 + 최종선 −60%',cfg:{...base,budgetMult:0.7,fullStepFinalLineRoePct:60}},
    // Separated short 3.5% move audit: isolate confirmed <3.5% shorts vs missing-movePct shorts (legacy shortMinMove35 excludes both).
    {key:'shortMinMove35Confirmed',label:'숏 급변 확인 3.5% 미만 금지',cfg:base,filter:s=>!isShortMoveConfirmedBelow(s,3.5)},
    {key:'shortMissingMoveOnly',label:'숏 급변 폭 누락만 금지',cfg:base,filter:s=>!isShortMoveMissing(s)},
    // v11 (2026-12-11, user approved "새벽 백테스트에 넣어"): replay comparison only, never applied. trailAtr025 / trailAtr04:
    // the runner trail = 0.25 / 0.4 x the coin's ATR(1H) % within 0.3~1.5 % instead of the fixed trailPct. firstStep15 /
    // firstStep2: the first ladder entry 1.5 / 2 x its units on the package's unit (budget / all units of base.steps, as
    // shortSteps3), the later steps, spacing and final line unchanged (so the full ladder uses a little more margin).
    {key:'trailAtr025',label:'추적 익절 변동성 맞춤 (ATR×0.25 · 0.3~1.5%)',cfg:{...base,trailAtrMult:0.25,trailAtrMinPct:0.3,trailAtrMaxPct:1.5}},
    {key:'trailAtr04',label:'추적 익절 변동성 맞춤 (ATR×0.4 · 0.3~1.5%)',cfg:{...base,trailAtrMult:0.4,trailAtrMinPct:0.3,trailAtrMaxPct:1.5}},
    ...[[1.5,'firstStep15'],[2,'firstStep2']].map(([x,key])=>{const st=firstStepUnits(base.steps,x);return {key,label:`첫 진입 ${x}배 (${st.join('·')})`,cfg:{...base,stepsBySide:{LONG:st,SHORT:st}}}}),
   ];
   // Every alternative is measured against the package's capital (the budget of $100 is the package's A-grade ladder).
   const capitalUSD=replayCapitalUSD(base);
   const altRows=[];
   const alternatives=altSpecs.map(spec=>{
    // resize: the size multiplier is worked out again with the alternative's settings (else the package's is kept).
    const list=(spec.list||sel.live.signals).filter(spec.filter||(()=>true)).map(s=>spec.resize?{...s,sizeMult:undefined}:s);
    const {rows}=replay(list,spec.cfg);
    const taken=applyPortfolioRules(rows,spec.cfg).rows;
    const sum=x=>summarizeReplay(x,{capitalUSD});
    const s14=sum(taken.filter(r=>r.at>=cut.d14)),sAll=sum(taken);
    const ind=independentRows(rows,spec.cfg),i14=sum(ind.filter(r=>r.at>=cut.d14)),iAll=sum(ind);
    const brief=x=>({trades:x.trades,winRatePct:x.winRatePct,profitFactor:x.profitFactor,netUSD:x.netUSD,finalLines:x.finalLines+x.emergencyStops,finalLineLossUSD:x.finalLineLossUSD,
     maxLossUSD:x.maxLossUSD,maxDrawdownUSD:x.maxDrawdownUSD,maxLossPctOfCapital:x.maxLossPctOfCapital??null,maxDrawdownPctOfCapital:x.maxDrawdownPctOfCapital??null});
    // Only size07's rows are read again (the exposure consistency check): the others are not kept (memory, 2026-12-09).
    if(spec.key==='size07')altRows.push({key:spec.key,rows:taken});
    const side=breakdownReplay(taken.filter(r=>r.at>=cut.d14)).bySide;
    return {key:spec.key,label:spec.label,...s14,short14d:side.SHORT||null,all:brief(sAll),independent14d:brief(i14),independentAll:brief(iAll)};
   });

   mem?.mark('ALTERNATIVES');
   const current=live.report.current,window7d=live.report.window7d,windowAll=live.report.windowAll;
   const warnings=[];
   if(!signalsLoaded)warnings.push('신호 파일에서 읽은 신호 없음');
   if(fetchState.aborted)warnings.push('BingX 봉 조회 연속 실패로 중단');
   if(fetchState.truncated)warnings.push(`조회 한도로 ${fetchState.truncated}개 구간 생략`);
   if(window7d.trades>=10&&window7d.winRatePct<90)warnings.push(`최근 7일 승률 하락 (${window7d.winRatePct}%)`);
   if(window7d.trades>=10&&window7d.profitFactor<2.0)warnings.push(`최근 7일 PF 저하 (${window7d.profitFactor})`);
   const sh=live.report.breakdown14d?.bySide?.SHORT;
   const money=v=>`${Number(v)>=0?'+':'−'}$${Math.abs(Number(v)||0).toFixed(2)}`;
   if(sh&&sh.trades>=10&&sh.profitFactor<1)warnings.push(`14일 숏 PF ${sh.profitFactor} (${money(sh.netUSD)})`);
   if(live.report.priceMismatch>0)warnings.push(`진입가와 BingX 봉 가격대가 다른 신호 ${live.report.priceMismatch}건 제외`);
   const grossWin14=live.rows.filter(r=>r.at>=cut.d14&&!r.open&&r.net>0).reduce((s,r)=>s+r.net,0);
   if(current.trades>=10&&grossWin14>0&&Math.abs(current.finalLineLossUSD)>=grossWin14*0.5)warnings.push(`14일 마지막 선 손실이 이익의 ${Math.round(Math.abs(current.finalLineLossUSD)/grossWin14*100)}%`);
   // An alternative is reported only when it is ahead both with the package's open / same-side caps (path dependent: one
   // trade more or less changes which later signals fit) and without them.
   const indNet=live.report.independent.current.netUSD;
   for(const alt of alternatives){
    if(alt.key==='longOnly')continue;
    const indAhead=Number(alt.independent14d?.netUSD)>indNet;
    if(!indAhead)continue;
    if(current.trades>=20&&current.netUSD>0&&alt.netUSD>=current.netUSD*1.25&&alt.finalLines+alt.emergencyStops<=current.finalLines+current.emergencyStops){
     warnings.push(`${alt.label}이 현행 대비 +${Math.round((alt.netUSD/current.netUSD-1)*100)}% 우세`);
    }else if(current.trades>=20&&current.netUSD<=0&&alt.netUSD>0&&alt.netUSD-current.netUSD>=20)warnings.push(`${alt.label}: 현행 ${money(current.netUSD)} → ${money(alt.netUSD)}`);
   }
   // v7: the exposure comparison (its own block and Telegram message; the package, the alternatives above and the warnings
   // are not touched). A failure there never costs the report.
   this.progress={...this.progress,phase:'EXPOSURE'};
   let exposure;
   try{
    exposure=buildExposureReport({signals:sel.live.signals,bars,barsFor,base,capitalUSD,now:tNow,packageRows:live.rows,rawRows:live.raw,
     size07Rows:altRows.find(a=>a.key==='size07')?.rows??null,options:O.exposure||{},onRun:key=>mem?.mark(`EXPOSURE_${key}`)});
   }catch(e){exposure={ok:false,reason:'ERROR',error:String(e?.message||e).slice(0,200)};this.log(`EXPOSURE_FAILED ${exposure.error}`)}
   // v10: the loss-day comparison A / size07 / B / C / V8 (its own block and Telegram message; nothing above changes).
   this.progress={...this.progress,phase:'ABC'};
   let abc;
   try{
    abc=abcSel?.signals?buildAbcReport({aSignals,cSignals:abcSel.signals,cStats:abcSel.stats,v8Signals:v8Sel?.signals??null,v8Cfg,bars,barsFor,base:abcBase,capitalUSD:replayCapitalUSD(abcBase),now:tNow,packageRows:raw.abcBaseline?null:live.rows,
     size07Rows:raw.abcBaseline?null:altRows.find(a=>a.key==='size07')?.rows??null,options:O.abc||{},onRun:key=>mem?.mark(`ABC_${key}`)})
     :{ok:false,reason:'SELECT_FAILED',error:abcSel?.error??null};
   }catch(e){abc={ok:false,reason:'ERROR',error:String(e?.message||e).slice(0,200)};this.log(`ABC_FAILED ${abc.error}`)}
   let codeVersion=null;try{codeVersion=this.codeVersion?.()??null}catch{}

   const liveSigs14=sel.live.signals.filter(s=>s.at>=cut.d14);
   const countShortMoves=sigs=>({
    totalShorts:sigs.filter(s=>s.direction==='SHORT').length,
    below35Shorts:sigs.filter(s=>isShortMoveConfirmedBelow(s,3.5)).length,
    missingMoveShorts:sigs.filter(s=>isShortMoveMissing(s)).length,
   });
   const shortMoveStats={d14:countShortMoves(liveSigs14),all:countShortMoves(sel.live.signals)};
   const report={
    ok:true,
    version:DAILY_BACKTEST_VERSION,
    trigger,
    at:tNow,
    dayKst:day,
    finishedAt:this.now(),
    windows:{d7:7,d14:O.lookbackDays,allDays,maxLookbackDays:O.maxLookbackDays},
    allDays,
    loader:loaded.stats,
    signalsLoaded,
    replayed:live.report.replayed,
    fetch:{...fetchState},
    liveConfig:{...publicConfig(pk.live),euMult:pk.live.sessionEuMult,delay34:pk.live.delayAdverse},
    // The base of maxLossPctOfCapital / maxDrawdownPctOfCapital of the package and every alternative (replayCapitalUSD).
    riskCapital:{usd:capitalUSD,maxMarginPct:pk.live.maxMarginPct??null,capShare:pk.live.capShare},
    shortMoveStats,
    current,window7d,windowAll,
    independent:live.report.independent,
    breakdown14d:live.report.breakdown14d,
    breakdownAll:live.report.breakdownAll,
    packages:{live:stripRows(live.report,['breakdown14d','breakdownAll']),testnet:stripRows(testnet.report)},
    alternatives,
    warnings,
    unsimulated:[...REPLAY_UNSIMULATED,...EXPOSURE_UNSIMULATED],
    codeVersion,
    exposure,
    abc,
   };
   mem?.mark('REPORT');
   this.state.lastReport=report;
   if(markDay)this.state.lastRunDayKst=day;
   if(mem)this.state.lastRunMemory={trigger,dayKst:day,ok:true,...mem.stop('SAVE')};
   ok=true;
   this.#save();
   this.log(`DAILY_BACKTEST v${DAILY_BACKTEST_VERSION} ${day} ${trigger} signals=${report.signalsLoaded} replayed=${report.replayed} reads=${fetchState.requests} n14=${current.trades} WR=${current.winRatePct}% PF=${current.profitFactor} net=$${current.netUSD}`);
   try{this.onReport(report)}catch{}
   if(notify&&(current.trades>0||windowAll.trades>0)){
    // v7: the digest, then the exposure comparison as its own message; v9: then the loss-day comparison A / B / C. Each is
    // cut at line ends under Telegram's 4096.
    for(const part of [...splitTelegramText(formatDailyBacktestTelegram(report)),...splitTelegramText(formatExposureTelegram(report)),...splitTelegramText(formatAbcTelegram(report))]){
     try{await this.sendText(part)}catch(e){this.log(`SEND_FAILED ${e?.message||e}`)}
    }
   }
   if(studyPool?.pool?.length){
    try{await this.#runStudy({pool:studyPool,base:studyBase,bars,tNow,trigger})}
    catch(e){this.state.lastStudy={ok:false,at:tNow,trigger,error:String(e?.message||e).slice(0,200)};this.#save();this.log(`STUDY_FAILED ${this.state.lastStudy.error}`)}
   }
   return report;
  }finally{
   // A run that failed keeps its memory record too (saved with the state).
   if(mem&&!ok){this.state.lastRunMemory={trigger,dayKst:day,ok:false,...mem.stop('FAILED')};this.#save()}
   this.running=false;
   this.progress=null;
  }
 }
}
/** What the #live screen needs of status() (polled every 10 s): no all-period breakdowns, no testnet breakdowns, no
 * per-reason exclusion counts. latest.json keeps the whole report. */
export function dailyBacktestView(status){
 if(!status)return null;
 const r=status.lastReport;
 const sum=x=>{if(!x)return x;const {bySession,...rest}=x;return rest};
 const pkg=p=>p?{signals:p.signals,replayed:p.replayed,noBars:p.noBars,priceMismatch:p.priceMismatch,current:sum(p.current),window7d:sum(p.window7d),windowAll:sum(p.windowAll),
  independent:p.independent?{current:sum(p.independent.current),windowAll:sum(p.independent.windowAll)}:null}:null;
 return {running:status.running,version:status.version,scheduleKst:status.scheduleKst,lastRunDayKst:status.lastRunDayKst,catchUp:status.catchUp,progress:status.progress,
  lastReport:r?{ok:r.ok,version:r.version,trigger:r.trigger,at:r.at,dayKst:r.dayKst,allDays:r.allDays,windows:r.windows,loader:r.loader?{files:r.loader.files,signals:r.loader.signals}:null,
   signalsLoaded:r.signalsLoaded,replayed:r.replayed,fetch:r.fetch,liveConfig:r.liveConfig,riskCapital:r.riskCapital??null,shortMoveStats:r.shortMoveStats??null,current:r.current,window7d:r.window7d,windowAll:r.windowAll,independent:r.independent?{current:r.independent.current,windowAll:r.independent.windowAll}:null,
   breakdown14d:r.breakdown14d,packages:{live:pkg(r.packages?.live),testnet:pkg(r.packages?.testnet)},
   alternatives:Array.isArray(r.alternatives)?r.alternatives.map(a=>({key:a.key,label:a.label,trades:a.trades,winRatePct:a.winRatePct,profitFactor:a.profitFactor,netUSD:a.netUSD,
    finalLines:a.finalLines,emergencyStops:a.emergencyStops,finalLineLossUSD:a.finalLineLossUSD,
    maxLossUSD:a.maxLossUSD,maxLossPctOfCapital:a.maxLossPctOfCapital,maxDrawdownUSD:a.maxDrawdownUSD,maxDrawdownPctOfCapital:a.maxDrawdownPctOfCapital,
    all:a.all?{trades:a.all.trades,netUSD:a.all.netUSD,maxLossUSD:a.all.maxLossUSD,maxLossPctOfCapital:a.all.maxLossPctOfCapital,maxDrawdownUSD:a.all.maxDrawdownUSD,maxDrawdownPctOfCapital:a.all.maxDrawdownPctOfCapital}:null,
    independent14d:a.independent14d?{trades:a.independent14d.trades,profitFactor:a.independent14d.profitFactor,netUSD:a.independent14d.netUSD}:null})):[],
   warnings:r.warnings,unsimulated:r.unsimulated}:null};
}
const stripRows=(r,drop=[])=>{const out={...r};delete out.rows;for(const k of drop)delete out[k];return out};
/** The replay settings shown in the report (what the executors run with). */
function publicConfig(c){
 const keys=['name','management','steps','capShare','maxMarginPct','spacingMinPct','spacingAtrMult','finalLineRoePct','tpNetPct','partialTrail','partialPct','trailPct','runnerMaxHoldMin',
  'maxHoldMin','fullStepMaxHoldMin','delayAdverse','delayMinStep','leverage','adaptiveLeverage','sessionEuMult','sideMult','scoreTierSizing','scoreTierMults','scoreTiers','minScore',
  'euShortMinScore','euBlockCounterTrend','blockBShort','sides','maxOpen','maxSameSide','maxOpenWhenAdding','symbolLossCooldownMin','symbolDailyMaxLosses','takerRate','reservePct','fundingRate'];
 return {
  ...Object.fromEntries(keys.map(k=>[k,c[k]])),
  ...(c.fullStepFinalLineRoePct?{fullStepFinalLineRoePct:c.fullStepFinalLineRoePct}:{}),
  ...(c.shortMinMovePct>0?{shortMinMovePct:c.shortMinMovePct}:{}),
 };
}
