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
import fs from 'node:fs';
import path from 'node:path';
import {scoreScalpSetup,scalpScoreGrade,SCALP_SCORE_DEFAULTS,SCALP_SCORE_TIERS,SCALP_SCORE_TIER_MULTS} from './scalp_reversal.mjs';
import {WHALE_ZONE_RULE} from './whale_zones.mjs';
import {TRADER_LADDER,SCALP_MANAGEMENTS,atrPct,ladderSpacing,ladderTpPrice,shouldDelayLadderAdd,ladderHoldDeadline} from './scalp_ladder.mjs';
import {SCALP_EXEC_COSTS,scalpExecConfig,scalpLiveExecConfig,scalpAdaptiveLeverage,scalpScoreTierMultiplier,scalpLadderSideMult} from './scalp_executor.mjs';

const KST_MS=9*3600_000,MIN=60_000,HOUR=3600_000,DAY=86400_000,BAR_MS=5*MIN,FUNDING_MS=8*HOUR;
const finiteMove=v=>v!==null&&v!==undefined&&!(typeof v==='string'&&v.trim()==='')&&Number.isFinite(Number(v))?Number(v):null;
/** True only when direction is SHORT and movePct is a confirmed finite number strictly below minPct (null/missing is false). */
export const isShortMoveConfirmedBelow=(s,minPct=3.5)=>{if(s?.direction!=='SHORT')return false;const m=finiteMove(s.movePct);return m!==null&&m<minPct};
/** True only when direction is SHORT and movePct is missing / non-finite. */
export const isShortMoveMissing=s=>s?.direction==='SHORT'&&finiteMove(s.movePct)===null;
export const DAILY_BACKTEST_FILE='daily-backtest-state.json';
/** Bumped when the loader or the replay changes: a report made by another version is replaced once after a start. */
export const DAILY_BACKTEST_VERSION=6;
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
  tpNetPct:n(c.ladderTpNetPct,TRADER_LADDER.tpNetPct),
  partialTrail:c.ladderPartialTrail===true,partialPct:n(c.ladderPartialPct,30),trailPct:n(c.ladderTrailPct,0.5),runnerMaxHoldMin:n(c.ladderRunnerMaxHoldMin,120),
  maxHoldMin:n(c.ladderMaxHoldMin,TRADER_LADDER.maxHoldMin),fullStepMaxHoldMin:n(c.ladderFullStepMaxHoldMin,TRADER_LADDER.fullStepMaxHoldMin),
  delayAdverse:c.ladderDelayAdverse!==false,delayMinStep:n(c.ladderDelayMinStep,3),
  leverage:n(c.leverage,10),adaptiveLeverage:c.adaptiveLeverage!==false,
  sessionWeighting:sessionOn,sessionEuMult:sessionOn?n(c.sessionEuMult,0.5):1,
  // The side budget multiplier the executor applies (scalp_executor scalpLadderSideMult; the real account's SHORT cut, the
  // testnet 1): simulateLadderReplay puts it on the grade x session multiplier before the 1 / capShare cap, as planLadder.
  sideMult:{SHORT:scalpLadderSideMult(c,'SHORT')},
  scoreTierSizing:c.scoreTierSizing!==false,scoreTierMults:{...(c.scoreTierMults??SCALP_SCORE_TIER_MULTS)},scoreTiers:{...(c.scoreTiers??SCALP_SCORE_TIERS)},
  minScore:n(c.minScore,SCALP_SCORE_DEFAULTS.minScore),
  euShortMinScore:n(c.euShortMinScore,0),euBlockCounterTrend:sessionOn&&c.euBlockCounterTrend!==false,
  blockBShort:c.blockBShort===true, // #487 (2026-12-08): B-grade SHORT blocked, B-grade LONG kept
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
/** The entry filters of the latest code that the log lets us recompute, for one package. {ok, reason, sig}. */
export function prepareReplaySignal(rec,cfg){
 const direction=rec.direction,at=Number(rec.at),session=sessionOfTs(at);
 if(!cfg.sides.includes(direction))return {ok:false,reason:'SIDE_OFF'};
 if(rec.reason&&REPLAY_KEPT_SKIPS.includes(rec.reason))return {ok:false,reason:rec.reason};
 const score=replayScore(rec,cfg);
 if(score===null)return {ok:false,reason:'NO_SCORE'};
 if(cfg.minScore>0&&score<cfg.minScore)return {ok:false,reason:'SCORE_BELOW_MINIMUM'};
 // scalp_executor: EU 4H counter-trend block, then the EU short floor (both need the session weighting and the score gate).
 if(cfg.minScore>0&&cfg.euBlockCounterTrend&&session==='EUROPE'&&rec.withTrend===false)return {ok:false,reason:'EU_SESSION_AGAINST_TREND'};
 if(cfg.minScore>0&&cfg.sessionWeighting!==false&&direction==='SHORT'&&session==='EUROPE'&&cfg.euShortMinScore>cfg.minScore&&score<cfg.euShortMinScore)return {ok:false,reason:'EU_SESSION_SHORT_MIN_SCORE'};
 // scalp_executor #487: a B-grade SHORT (score below the B+ tier) is skipped while B-grade LONG stays.
 if(cfg.minScore>0&&cfg.blockBShort&&direction==='SHORT'&&score<(Number(cfg.scoreTiers?.['B+'])||75))return {ok:false,reason:'B_GRADE_SHORT_BLOCKED'};
 const planned=pos(rec.plan?.entry),entry=planned??pos(rec.candle?.close)??pos(rec.evidence?.close);
 if(!entry)return {ok:false,reason:'NO_ENTRY_PRICE'};
 // scalp_executor scalpAdaptiveLeverage on the recorded 5m ATR, never above the recorded leverage (the venue maximum).
 let leverage=scalpAdaptiveLeverage({atr:pos(rec.atr),price:entry,baseLeverage:cfg.leverage,config:{adaptiveLeverage:cfg.adaptiveLeverage}});
 if(pos(rec.plan?.leverage))leverage=Math.min(leverage,Math.floor(Number(rec.plan.leverage)));
 const sizing=replaySizing(score,session,cfg,direction);
 const trend4h=rec.trend4h??(rec.withTrend===true?(direction==='LONG'?'up':'down'):rec.withTrend===false?(direction==='LONG'?'down':'up'):null);
 return {ok:true,sig:{key:sigKey(rec),symbol:rec.symbol,direction,at,barAt:num(rec.barAt),entry,leverage:Math.max(1,leverage),score,grade:sizing.grade,
  tierMult:sizing.tierMult,euMult:sizing.euMult,sizeMult:sizing.sizeMult,session,trend4h,btcTrend4h:rec.btcTrend4h??null,movePct:num(rec.evidence?.movePct),withTrend:rec.withTrend??null,kind:rec.kind,venue:rec.venue,
  source:planned&&rec.score?'EVALUATED':'PRE_SCORE_SKIP',recordedSpacingPct:pos(rec.plan?.spacingPct),entered:rec.entered===true}};
}
/** Signals of one package after its filters and the per-symbol cooldown (v1 rule), newest maxSignals. */
export function selectReplaySignals(records,cfg,{cooldownMs=DAILY_BACKTEST_DEFAULTS.cooldownMs,maxSignals=DAILY_BACKTEST_DEFAULTS.maxSignals}={}){
 const excluded={},out=[],lastAt=new Map();
 for(const rec of records){
  const p=prepareReplaySignal(rec,cfg);
  if(!p.ok){excluded[p.reason]=(excluded[p.reason]||0)+1;continue}
  const prev=lastAt.get(p.sig.symbol);
  if(prev!=null&&p.sig.at-prev<cooldownMs){excluded.COOLDOWN=(excluded.COOLDOWN||0)+1;continue}
  lastAt.set(p.sig.symbol,p.sig.at);out.push(p.sig);
 }
 const signals=out.length>maxSignals?out.slice(-maxSignals):out;
 if(out.length>maxSignals)excluded.MAX_SIGNALS=out.length-maxSignals;
 return {signals,excluded};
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
 const atr=Array.isArray(bars)&&bars.length?atr1hFromBars(bars,sig.at):null;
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
 * line once every step is filled (the line before it, the spacing cap and the hold caps keep cfg.finalLineRoePct). */
export function simulateLadderReplay(sig,bars,opts={}){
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
 const budget=REPLAY_BASE_BUDGET_USD*Math.min(budgetMult?sizeMult*sideMult*budgetMult:sizeMult*sideMult,cfg.capShare>0?1/cfg.capShare:Infinity);
 const baseSteps=cfg.steps,steps=Array.isArray(cfg.stepsBySide?.[sig.direction])?cfg.stepsBySide[sig.direction]:baseSteps;
 const unitM=budget/(baseSteps.reduce((a,b)=>a+b,0)||1);
 const fee=cfg.takerRate,line=cfg.finalLineRoePct/100/lev;
 // The line once every step is filled: the executor's #ladderFinalLine (−line % ROE on the average and the position margin,
 // LADDER_FINAL_LINE); before that the same check is EMERGENCY_ROE_STOP at finalLineRoePct. Alternatives move only the former.
 const fullLinePct=pos(cfg.fullStepFinalLineRoePct),fullLine=fullLinePct?fullLinePct/100/lev:line;
 const startIdx=firstIndexAtOrAfter(bars,Math.floor(at/BAR_MS)*BAR_MS);
 if(startIdx>=bars.length||!entryMatchesBar(entry,bars[startIdx]))return null;
 let qty=steps[0]*unitM*lev/entry,avg=entry,lastFill=entry,filled=1,margin=steps[0]*unitM;
 let feeUSD=entry*qty*fee,fundingUSD=0,realized=0,runner=null,delays=0;
 const fills=[{t:at,px:entry}];
 const row=(reason,exitPx,exitAt,q,extra={})=>{
  const exitFee=exitPx*q*fee;feeUSD+=exitFee;
  const gross=realized+dir*(exitPx-avg)*q;
  return {at,exitAt,symbol:sig.symbol,direction:sig.direction,session,grade:sig.grade??null,score:num(sig.score),source:sig.source??null,kind:sig.kind??null,
   reason,net:+(gross-feeUSD-fundingUSD).toFixed(4),feeUSD:+feeUSD.toFixed(4),fundingUSD:+fundingUSD.toFixed(4),filled,stepsPlanned:steps.length,
   budgetUSD:+budget.toFixed(4),marginUSD:+margin.toFixed(4),leverage:lev,spacingPct:sp.pct,spacingSource:sp.source,
   holdMin:Math.round((exitAt-at)/MIN),fillTimes:fills.map(f=>f.t),runnerAt:runner?.at??null,partial:Boolean(runner),delays,...extra};
 };
 // 24 h from the entry, 8 h from the last fill once every step is filled: the earlier one (the executor's #ladderHold).
 const holdCap=()=>ladderHoldDeadline({openedAt:at,maxHoldMin:cfg.maxHoldMin,fullStepMaxHoldMin:cfg.fullStepMaxHoldMin,full:filled>=steps.length,lastFillAt:fills.at(-1).t});
 let last=null;
 for(let i=startIdx;i<bars.length;i++){
  const b=bars[i];last=b;
  const q=runner?runner.qty:qty;
  if(fundingCrossed(b.t)&&b.t>at)fundingUSD+=cfg.fundingRate*q*b.o;
  // Hold caps (scalp_executor #manageLadder runs them before the runner): at the first bar open past the cap.
  const cap=holdCap();
  if(b.t>=cap.at)return row(runner?'RUNNER_MAX_HOLD':'MAX_HOLD',b.o,b.t,q,{fullStepCapped:cap.fullStepCapped});
  if(runner){
   if(cfg.runnerMaxHoldMin>0&&b.t>=runner.at+cfg.runnerMaxHoldMin*MIN)return row('RUNNER_TIME',b.o,b.t,q);
   const stopOf=peak=>{const tr=dir>0?peak*(1-cfg.trailPct/100):peak*(1+cfg.trailPct/100);return dir>0?Math.max(runner.be,tr):Math.min(runner.be,tr)};
   const why=s=>(dir>0?s>runner.be:s<runner.be)?'RUNNER_TRAIL':'RUNNER_BREAKEVEN';
   const s0=stopOf(runner.peak);
   if(dir*(b.o-s0)<=0)return row(why(s0),b.o,b.t,q);
   if(dir*((dir>0?b.l:b.h)-s0)<=0)return row(why(s0),s0,b.t,q);
   if(dir*((dir>0?b.h:b.l)-runner.peak)>0)runner.peak=dir>0?b.h:b.l;
   const s1=stopOf(runner.peak);
   if(dir*(b.c-s1)<=0)return row(why(s1),s1,b.t,q);
   continue;
  }
  const adv=dir>0?b.l:b.h,fav=dir>0?b.h:b.l;
  let addedThisBar=false;
  while(filled<steps.length){
   const np=lastFill*(1-dir*sp.pct/100);
   if(dir*(adv-np)>0)break;
   if(cfg.delayAdverse&&shouldDelayLadderAdd({direction:sig.direction,filled,bar:b,minStep:cfg.delayMinStep}).delay){delays++;break}
   const px=dir*(b.o-np)<0?b.o:np;
   const addM=steps[filled]*unitM,addQ=addM*lev/px;
   avg=(avg*qty+px*addQ)/(qty+addQ);qty+=addQ;margin+=addM;lastFill=px;filled++;feeUSD+=px*addQ*fee;
   fills.push({t:b.t,px});addedThisBar=true;
  }
  const fl=avg*(1-dir*(filled>=steps.length?fullLine:line));
  if(dir*(adv-fl)<=0){
   const px=dir*(b.o-fl)<=0?b.o:fl;
   return row(filled>=steps.length?'FINAL_LINE':'EMERGENCY_ROE_STOP',px,b.t,qty);
  }
  const tp=ladderTpPrice({direction:sig.direction,avg,takerRate:fee,tpNetPct:cfg.tpNetPct,reservePct:cfg.reservePct});
  const hit=addedThisBar?dir*(b.c-tp)>=0:dir*(fav-tp)>=0;
  if(!hit)continue;
  const pp=Number(cfg.partialPct)||0;
  if(cfg.partialTrail&&pp>0&&pp<100){
   const q1=qty*pp/100;
   realized+=dir*(tp-avg)*q1;feeUSD+=tp*q1*fee;
   const be=avg*(1+dir*(2*fee+cfg.reservePct));
   runner={qty:qty-q1,be,peak:addedThisBar?b.c:fav,at:b.t};
   // The bar's extreme came after the TP touch; a close back beyond the trail from it means the trail was hit in this bar.
   const tr=dir>0?runner.peak*(1-cfg.trailPct/100):runner.peak*(1+cfg.trailPct/100),s=dir>0?Math.max(be,tr):Math.min(be,tr);
   if(!addedThisBar&&dir*(b.c-s)<=0)return row((dir>0?s>be:s<be)?'RUNNER_TRAIL':'RUNNER_BREAKEVEN',s,b.t,runner.qty);
   continue;
  }
  return row('TP',tp,b.t,qty);
 }
 const q=runner?runner.qty:qty;
 return row('OPEN',last.c,last.t+BAR_MS,q,{open:true});
}

// ---- Portfolio rules (one position per coin, max open, same side, loss cooldown) ------------------------------------
/** The rows the package would have taken, in time order: scalp_executor #enter checks with the replayed positions. */
export function applyPortfolioRules(rows,cfg){
 const sorted=[...rows].sort((a,b)=>a.at-b.at),taken=[],skipped={};
 const skip=r=>{skipped[r]=(skipped[r]||0)+1};
 for(const r of sorted){
  const t=r.at;
  const open=taken.filter(x=>x.at<=t&&t<x.exitAt);
  if(open.some(x=>x.symbol===r.symbol)){skip('SYMBOL_ALREADY_HELD');continue}
  const active=open.filter(x=>!(x.runnerAt!=null&&x.runnerAt<=t));
  const deep=active.some(x=>Array.isArray(x.fillTimes)&&x.fillTimes.length>=2&&x.fillTimes[1]<=t);
  const deepCap=Number(cfg.maxOpenWhenAdding)||0;
  const maxOpen=Number(cfg.maxOpen)>0?(deep&&deepCap>0?Math.min(cfg.maxOpen,deepCap):cfg.maxOpen):0;
  if(maxOpen>0&&active.length>=maxOpen){skip('MAX_OPEN_POSITIONS');continue}
  const maxSide=Number(cfg.maxSameSide)||0;
  if(maxSide>0){const eff=deep&&deepCap>0?Math.min(maxSide,deepCap):maxSide;if(active.filter(x=>x.direction===r.direction).length>=eff){skip('MAX_SAME_SIDE');continue}}
  const coolMin=Number(cfg.symbolLossCooldownMin)||0,maxDay=Number(cfg.symbolDailyMaxLosses)||0;
  if(coolMin>0||maxDay>0){
   const day=kstDay(t);let dayLosses=0,lastLossAt=0;
   for(const x of taken){if(x.symbol!==r.symbol||!(x.exitAt<=t)||x.open||!(x.net<0))continue;if(kstDay(x.exitAt)===day)dayLosses++;if(x.exitAt>lastLossAt)lastLossAt=x.exitAt}
   if(maxDay>0&&dayLosses>=maxDay){skip('SYMBOL_DAILY_LOSSES');continue}
   if(coolMin>0&&lastLossAt>0&&t-lastLossAt<coolMin*MIN){skip('SYMBOL_LOSS_COOLDOWN');continue}
  }
  taken.push(r);
 }
 return {rows:taken,skipped};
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
 }={}){
  this.directory=directory;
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
  };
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
  return stale&&this.state.catchUp?.key!==`${DAILY_BACKTEST_VERSION}|${kstDay(ts)}`;
 }
 async catchUp(){
  if(this.running||!this.needsCatchUp())return null;
  const t=this.now();
  this.state.catchUp={key:`${DAILY_BACKTEST_VERSION}|${kstDay(t)}`,at:t,reason:!this.state.lastReport?'NO_REPORT':!(Number(this.state.lastReport.signalsLoaded)>0)?'NO_SIGNALS':'VERSION'};
  this.#save();
  const p=kstParts(t),due=p.hour*60+p.minute>=this.runHourKst*60+this.runMinuteKst;
  // Before today's scheduled time the scheduled run still comes; after it, this run is today's.
  return this.runNow({notify:true,trigger:'STARTUP_CATCHUP',markDay:due});
 }

 async #waitIdle(){
  const until=this.now()+this.opts.maxWaitBusyMs;
  while(this.isBusy()&&this.now()<until)await this.sleep(2000);
 }
 /** 5m bars for every window, at most maxRequests reads, requestGapMs apart, never while a scan runs. */
 async #loadBars(windows,fetchState){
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
   if(list.length){const old=bars.get(w.symbol)||[];bars.set(w.symbol,old.length?normalizeBars([...old,...list]):list)}
   fetchState.windowsDone++;
   this.progress={...(this.progress||{}),windowsDone:fetchState.windowsDone};
  }
  return bars;
 }

 async runNow({notify=true,signals=null,trigger='MANUAL',markDay=true}={}){
  if(this.running)return {ok:false,reason:'ALREADY_RUNNING'};
  this.running=true;
  const tNow=this.now();
  const {day}=kstParts(tNow);
  const O=this.opts;
  this.progress={phase:'LOAD',startedAt:tNow,trigger};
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
   const union=new Map();for(const s of [...sel.live.signals,...sel.testnet.signals,...sel.liveEuFloorAlt.signals])if(!union.has(s.key))union.set(s.key,s);
   const postMs=Math.max(pk.live.maxHoldMin,pk.testnet.maxHoldMin)*MIN+15*MIN;
   const windows=barWindows([...union.values()],{now:tNow,preWindowMs:O.preWindowMs,postMs});
   const fetchState={requests:0,failed:0,truncated:0,windows:windows.length,windowsDone:0,symbols:new Set(windows.map(w=>w.symbol)).size,aborted:false,gapMs:O.requestGapMs,maxRequests:O.maxRequests};
   this.progress={...this.progress,phase:'FETCH',windows:windows.length,signals:union.size};
   const bars=await this.#loadBars(windows,fetchState);
   this.progress={...this.progress,phase:'REPLAY'};

   const cut={d7:tNow-7*DAY,d14:tNow-O.lookbackDays*DAY};
   const replay=(list,cfg)=>{const rows=[];let noBars=0,priceMismatch=0;
    for(const s of list){const b=bars.get(s.symbol);const r=b?simulateLadderReplay(s,b,cfg):null;
     if(!r){if(b?.length&&b.at(-1).t>=s.at&&b[0].t<=s.at)priceMismatch++;else noBars++;continue}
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
    return {rows:all,report:{config:publicConfig(cfg),signals:sel[name].signals.length,excluded:sel[name].excluded,noBars,priceMismatch,replayed:rows.length,portfolioSkipped:pf.skipped,
     current:sum(w14),window7d:sum(w7),windowAll:sum(all),
     independent:{current:sum(ind14),windowAll:sum(ind),bySide14d:breakdownReplay(ind14).bySide,bySideAll:breakdownReplay(ind).bySide},
     ...(full?{breakdown14d:breakdownReplay(w14),breakdownAll:breakdownReplay(all)}:{breakdown14d:{bySide:breakdownReplay(w14).bySide}})}};
   };
   const live=packageReport('live',pk.live),testnet=packageReport('testnet',pk.testnet);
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
    altRows.push({key:spec.key,rows:taken});
    const side=breakdownReplay(taken.filter(r=>r.at>=cut.d14)).bySide;
    return {key:spec.key,label:spec.label,...s14,short14d:side.SHORT||null,all:brief(sAll),independent14d:brief(i14),independentAll:brief(iAll)};
   });

   const current=live.report.current,window7d=live.report.window7d,windowAll=live.report.windowAll;
   const warnings=[];
   if(!loaded.signals.length)warnings.push('신호 파일에서 읽은 신호 없음');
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
    signalsLoaded:loaded.signals.length,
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
    unsimulated:[...REPLAY_UNSIMULATED],
   };
   this.state.lastReport=report;
   if(markDay)this.state.lastRunDayKst=day;
   this.#save();
   this.log(`DAILY_BACKTEST v${DAILY_BACKTEST_VERSION} ${day} ${trigger} signals=${report.signalsLoaded} replayed=${report.replayed} reads=${fetchState.requests} n14=${current.trades} WR=${current.winRatePct}% PF=${current.profitFactor} net=$${current.netUSD}`);
   try{this.onReport(report)}catch{}
   if(notify&&(current.trades>0||windowAll.trades>0)){
    try{await this.sendText(formatDailyBacktestTelegram(report))}catch(e){this.log(`SEND_FAILED ${e?.message||e}`)}
   }
   return report;
  }finally{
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
 return Object.fromEntries(keys.map(k=>[k,c[k]]));
}
