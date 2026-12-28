// Gate.io USDT-settled perpetual futures adapter for ScalpExecutor.
// Translates ScalpExecutor's base-asset client contract to Gate.io's contract-based API (GateTradeClient + GateMarketData).
import {scalpExecConfig,scalpLiveExecConfig,SCALP_LIVE_CONFIRM_TOKEN} from './scalp_executor.mjs';
import {canonicalSymbol} from './venue_market_data.mjs';

import {createHash} from 'node:crypto';

// One-time manual pause for the owner's Gate scalp review, before startup re-arm.
// Match both local paper ledger starts so other installations keep their own settings.
// No network input, credentials, order handling, or changes to manual trading.
export function pauseGateForReview(exec,pairStart,trialStart,expected='37e02c4de12edcc062bd3179937ed5ecf6edf04c5dffdc75f982cbb5225de568'){
 if(exec?.config?.venue!=='GATEIO'||exec.config.mode!=='LIVE'||exec.store.migrations?.gateReviewPause20261220)return false;
 if(![pairStart,trialStart].every(t=>Number.isSafeInteger(t)&&t>0))return false;
 if(createHash('sha256').update(pairStart+'|'+trialStart).digest('hex')!==expected)return false;
 exec.store.migrations??={};
 exec.store.migrations.gateReviewPause20261220=true;
 exec.disarm('MANUAL');
 return true;
}

const TRIGGER_PREFIX='tr:';
// ScalpExecutor names a coin the BingX way ('BTC-USDT'): its universe filter, pump / sweep / box paths and held-symbol
// checks all expect that form. Gate.io names the same contract 'BTC_USDT'. The adapter shows the executor the BingX form
// and translates at the Gate.io boundary, both ways (a Gate.io name passes through unchanged).
export const toGateContract=vs=>String(vs??'').replace(/-USDT$/,'_USDT');
export const fromGateContract=vs=>String(vs??'').replace(/_USDT$/,'-USDT');
const num=v=>v==null||String(v).trim()===''||!Number.isFinite(Number(v))?null:Number(v);
const pos=v=>{const x=num(v);return x!==null&&x>0?x:null};
const decimal=v=>typeof v==='number'||typeof v==='string'&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(v)?num(v):null;

/** Gate.io requires custom order text to begin with "t-" and contain at most 28 [A-Za-z0-9_-] chars. */
export function gateClientText(clientOrderId){
 const clean=String(clientOrderId||'').replace(/[^A-Za-z0-9_-]/g,'');
 if(!clean)return undefined;
 return 't-'+clean.slice(-26);
}

/** The executor's own client order id on an order Gate.io returns: Gate.io keeps it as text 't-' + its last 26 chars, so
 * an id that the executor checks against its own (scalp market exits) would never match. The order answers the id it was
 * sent or looked up with, when its text is exactly that id's Gate.io form. */
function withClientId(order,clientOrderId){
 if(!order||!clientOrderId)return order;
 return order.clientOrderId===gateClientText(clientOrderId)?{...order,clientOrderId:String(clientOrderId)}:order;
}

/** The Gate.io real-account scalp's default capital cap in USDT: 0 = none, so sizing follows the live available balance and
 * grows (and shrinks) with it, compounding (user 2026-12-11 "실시간으로 잔고가 늘어나면 그 잔고대로 단타 금액도 늘어나게 해줘
 * 마치 복리로" → "계좌 전체 잔고"). Was $300 for the first real-money trial. SCALP_GATE_CAPITAL_CAP_USD no longer caps it (2026-12-11 "상한만 풀고"). */
export const GATE_LIVE_CAPITAL_CAP_DEFAULT=0;

/** The Gate.io real-account scalp's own store, journal and signal log. The removed Gate.io testnet (user 2026-12-11 "테스트넷
 * gate 도 지워줘") wrote scalp-store-gate.json / scalp-journal-gate.jsonl / scalp-signals-gate.jsonl: those stay on disk as they
 * are and are never read again. */
export function gateScalpFiles(){
 return {fileName:'scalp-store-gate-live.json',journalFileName:'scalp-journal-gate-live.jsonl',signalsFileName:'scalp-signals-gate-live.jsonl'};
}

export const GATE_LIVE_STABLE=Object.freeze({ladderMaxHoldMin:960,ladderTrailPct:0.3,ladderPartialPct:20});
/** 실계좌 920만원 입금 기준(2026-12-18 13:00 KST) 이전의 소액 테스트 기록·누적/일일 손익 초기화 기준 시각. */
export const GATE_LIVE_HISTORY_RESET_AT=Date.parse('2026-12-18T13:00:00+09:00');
const parseResetAt=(raw,fallback)=>{
 if(raw==null||String(raw).trim()==='')return fallback;
 const s=String(raw).trim();
 if(/^(?:off|none|0)$/i.test(s))return null;
 const n=Number(s);if(Number.isFinite(n)&&n>0)return n;
 const p=Date.parse(s);return Number.isFinite(p)&&p>0?p:fallback;
};
/** 최고 조합 on the real account (Sung 2026-12-16 12:33 KST "최고 조합만 넣어", after the 2-year long study: +1,342% / DD −45% /
 * worst day −16% vs +1,008% / −53% / −19%, better in both years; with the 10% day stop +1,185% vs +889%): first entry 2x
 * (steps 4·2·4·6), final line −60% once all 4 steps are filled, 3 h after the 4th step, at most 6 h. Short stays 0.5x and the
 * 20% / 60% / 3-at-once limits, the day stop and cross two-way mode are unchanged. New entries only: an open ladder keeps
 * the steps, hold caps and final line it was planned with (its ladder record). */
export const GATE_LIVE_BEST=Object.freeze({ladderSteps:Object.freeze([4,2,4,6]),ladderFullStepFinalLineRoePct:60,ladderFullStepMaxHoldMin:180,ladderMaxHoldMin:360});
/** How many coins the real account scans, by 24 h volume, and how the ones past `from` are traded (see tailFrom below). */
export const GATE_LIVE_UNIVERSE=200;
export const GATE_TAIL=Object.freeze({from:120,sizeMult:.5,entryBps:15,addBps:30,exitBps:100});
/** The config the real-account executor runs with: scalpGateExecConfig's plus GATE_LIVE_BEST on LIVE. Studies, the paper
 * account and the replays keep scalpGateExecConfig's (the stable package) as their baseline, so a running study is not
 * changed. SCALP_GATE_BEST_COMBO=off goes back to the stable combination. */
export function gateLiveRunConfig(cfg,env=process.env){
 if(cfg?.mode!=='LIVE'||String(env?.SCALP_GATE_BEST_COMBO??'').trim().toLowerCase()==='off')return cfg;
 return {...cfg,ladderSteps:[...GATE_LIVE_BEST.ladderSteps],ladderFullStepFinalLineRoePct:GATE_LIVE_BEST.ladderFullStepFinalLineRoePct,
  ladderFullStepMaxHoldMin:GATE_LIVE_BEST.ladderFullStepMaxHoldMin,ladderMaxHoldMin:GATE_LIVE_BEST.ladderMaxHoldMin,bestCombo:true};
}

/** Dedicated opt-in Gate.io scalp config (default OFF).
 * LIVE requires BOTH SCALP_GATE_MODE=LIVE AND SCALP_GATE_CONFIRM=REAL_MONEY_SCALP. TESTNET was removed (2026-12-11): it now
 * stays OFF with refused GATE_TESTNET_REMOVED, so a leftover SCALP_GATE_MODE=TESTNET line never starts anything. */
export function scalpGateExecConfig(env=process.env){
 const raw=String(env.SCALP_GATE_MODE??'').trim().toUpperCase();
 const confirmed=String(env.SCALP_GATE_CONFIRM??'').trim()===SCALP_LIVE_CONFIRM_TOKEN;
 const wantLive=raw==='LIVE';
 const mode=wantLive&&confirmed?'LIVE':'OFF';
 const refused=wantLive&&!confirmed?'LIVE_CONFIRM_REQUIRED':raw==='TESTNET'?'GATE_TESTNET_REMOVED':(raw===''||raw==='OFF'||raw==='LIVE'?null:'MODE_INVALID');
 const n=(k,d,lo,hi)=>{const v=Number(env[k]);return env[k]!==undefined&&env[k]!==''&&Number.isFinite(v)&&v>=lo&&v<=hi?v:d};
 const base=mode==='LIVE'
  ?scalpLiveExecConfig({...env,SCALP_LIVE_MODE:'LIVE',SCALP_LIVE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN})
  :scalpExecConfig({...env,SCALP_EXEC_MODE:'TESTNET'});
 return {
  ...base,
  venue:'GATEIO',
  mode,
  refused,
  allowLive:mode==='LIVE',
  // LIVE: never a cap on the balance it sizes from: the whole available balance read at each entry, compounding
  // (user 2026-12-11 "계좌 전체 잔고", then "증거금 제한도 있으면 무조건 풀고 … 1800달러를 활용" / "상한만 풀고 한도 유지").
  // A SCALP_GATE_CAPITAL_CAP_USD line left in .env is ignored on the real account; the per-coin 20 %, total 60 % and
  // 3-at-once limits below stay.
  balanceCapUSD:mode==='LIVE'?GATE_LIVE_CAPITAL_CAP_DEFAULT:n('SCALP_GATE_CAPITAL_CAP_USD',base.balanceCapUSD,0,1e7),
  maxMarginPct:n('SCALP_GATE_MAX_MARGIN_PCT',mode==='LIVE'?20:base.maxMarginPct,1,50),
  maxTotalMarginPct:n('SCALP_GATE_MAX_TOTAL_MARGIN_PCT',mode==='LIVE'?60:base.maxTotalMarginPct,1,95),
  maxOpen:n('SCALP_GATE_MAX_OPEN',mode==='LIVE'?3:base.maxOpen,0,200),
  minScore:n('SCALP_GATE_MIN_SCORE',base.minScore,0,100),
  // Scalp and manual stay apart (user 2026-12-12 "수동은 내가 알아서 tp sl 추매 다 할테니까 수동은 절대 건들지마"): the
  // scalp's exchange stop covers its own size only (reduce-only, sized), never the whole side, so a manual position on
  // the same coin and side is never closed by it. Its market closes and take-profits were own-size already.
  ownSizeStops:true,
  // 안정 조합 (user 2026-12-12 07:17 KST "안정 조합 적용", nightly study v2 robust3): on the real account the ladder holds
  // at most 16 h (was 24 h), trails the runner by 0.3 % (was 0.5 %) and takes 20 % at the first target (was 30 %).
  // Entry size, steps, targets, final line and the 20 % / 60 % / 3-at-once limits are unchanged.
  ...(mode==='LIVE'?{
   ladderMaxHoldMin:n('SCALP_GATE_LADDER_MAX_HOLD_MIN',GATE_LIVE_STABLE.ladderMaxHoldMin,60,10080),
   ladderTrailPct:n('SCALP_GATE_LADDER_TRAIL_PCT',GATE_LIVE_STABLE.ladderTrailPct,0.2,5),
   ladderPartialPct:n('SCALP_GATE_LADDER_PARTIAL_PCT',GATE_LIVE_STABLE.ladderPartialPct,10,80),
  }:{}),
  // Same as the BingX real-account scalp (SCALP_LIVE_*) unless a SCALP_GATE_* value is set
  // (user 2026-12-11 "아예 전부 똑같게"): universe, spread and pre-funding guards, and the strategy switches (pump alerts,
  // pump quick entry, sweep divergence, crime radar) all follow the base config.
  universeSize:n('SCALP_GATE_UNIVERSE_SIZE',mode==='LIVE'?GATE_LIVE_UNIVERSE:base.universeSize,10,400),
  // 종목 늘리기 (Sung 2026-12-22 "왜 자꾸 종목을 줄이는지 모르겠어 그냥 늘려"): 120 -> 200 coins on the real account. The added ones
  // (rank 121 on) trade 0.14M-0.48M USD a day, and 0.2 % of extra cost there takes the whole edge away (research/more_coins.md):
  // half the ladder size, and only while the book fills the order within the cost the study assumed. The first 120 and the
  // watchlist are untouched. SCALP_GATE_UNIVERSE_SIZE=120 goes back.
  ...(mode==='LIVE'?{tailFrom:GATE_TAIL.from,tailSizeMult:GATE_TAIL.sizeMult,tailMaxImpactBps:GATE_TAIL.entryBps,tailAddMaxImpactBps:GATE_TAIL.addBps,tailExitMaxImpactBps:GATE_TAIL.exitBps}:{}),
  // 진입 조건 강화 (Sung 2026-12-22 "단타의 조건에서 개선하면 매매 확률이 올라가는 조건도 개선해주고"): 75 points for LONG too (SHORT
  // already needed it) and only while the 4H trend is flat. research/scalp_strict_entry.md has the figures: better in both halves
  // of the 4-year 1m and 5m replays and in the 112 real trades since. SCALP_GATE_STRICT_ENTRY=off goes back.
  strictEntry:mode==='LIVE'&&!['off','false','0','no'].includes(String(env.SCALP_GATE_STRICT_ENTRY??'on').trim().toLowerCase()),
  // 단타 신호 지연 개선: Gate.io 실계좌 스캔 가속 (candlePrefetch 5, scanDelayMs 1500, makerWaitMs 1000, 고래 매물대 비블로킹 캐시 전용).
  // 모든 항목은 환경변수로 개별 복원 가능.
  // One less than the public client's 6 at once: a candidate's price and book reads find a free place during a scan.
  candlePrefetch:n('SCALP_GATE_CANDLE_PREFETCH',5,1,8),
  catalystEarly:env.SCALP_GATE_CATALYST_EARLY!=='off',
  scanDelayMs:n('SCALP_GATE_SCAN_DELAY_MS',mode==='LIVE'?1500:base.scanDelayMs,500,10000),
  makerWaitMs:n('SCALP_GATE_MAKER_WAIT_MS',mode==='LIVE'?1000:base.makerWaitMs,200,10000),
  makerExitWaitMs:n('SCALP_GATE_MAKER_EXIT_WAIT_MS',mode==='LIVE'?800:base.makerExitWaitMs,100,8000),
  ladderMakerWaitMs:n('SCALP_GATE_LADDER_MAKER_WAIT_MS',mode==='LIVE'?1500:(base.ladderMakerWaitMs??base.makerWaitMs),200,10000),
  ladderRestingTp:env.SCALP_GATE_RESTING_TP==='off'?false:mode==='LIVE',
  ladderTpMarketFallback:env.SCALP_GATE_TP_MARKET_FALLBACK==='off'?false:mode==='LIVE',
  whaleZoneNonBlocking:env.SCALP_GATE_WHALE_ZONE_SYNC==='on'?false:mode==='LIVE',
  historyResetAt:mode==='LIVE'?parseResetAt(env.GATE_LIVE_RESET_AT,GATE_LIVE_HISTORY_RESET_AT):null,
  maxSpreadPct:n('SCALP_GATE_MAX_SPREAD_PCT',base.maxSpreadPct,0,5),
  preFundingWindowMin:n('SCALP_GATE_PRE_FUNDING_WINDOW_MIN',base.preFundingWindowMin,0,60),
  preFundingExtremePct:n('SCALP_GATE_PRE_FUNDING_EXTREME_PCT',base.preFundingExtremePct,0,5),
 };
}

// Gate.io reports in_dual_mode and, on newer accounts, position_mode (single | dual | dual_plus).
// Hedge (dual) mode is supported (user 2026-12-11 "쓴 적이 꽤나 있기 때문에 유지하려고 하는데"): orders that state a
// positionSide LONG / SHORT follow it, the BingX way (bingx_position_mode.mjs). Hedge split (dual_plus), an unknown word,
// or two fields that disagree stay unsupported: nothing is guessed.
/** 'single', 'dual', 'dual_plus', 'conflict' (the two fields disagree), another word as given, or null (not stated). */
export function gatePositionModeOf(a){
 const word=a?.position_mode==null?'':String(a.position_mode).trim().toLowerCase();
 const flag=a?.in_dual_mode===true?'dual':a?.in_dual_mode===false?'single':null;
 if(word){
  if(flag&&((word==='single')!==(flag==='single')))return 'conflict';
  return word;
 }
 return flag;
}
/** Not single mode (null, not stated, counts as single, as before). */
const gateNotSingleMode=a=>{const m=gatePositionModeOf(a);return m!==null&&m!=='single'};
const modeErr=(code,message)=>Object.assign(Error(message||code),{code});
// Validate the complete response before filtering zeroes. An unreadable size can never prove a lane is flat.
function checkedRows(rows,expected=null){
 const invalid=()=>{throw modeErr('GATE_POSITIONS_UNREADABLE')};
 if(!Array.isArray(rows))invalid();
 const seen=new Set();
 for(const r of rows){
  if(typeof r?.contract!=='string'||!r.contract||/\s/.test(r.contract)||(expected&&r.contract!==expected))invalid();
  if(decimal(r.size)===null)invalid();
  const mode=String(r.mode??'single').toLowerCase(),key=r.contract+'|'+mode;
  if(!['single','dual_long','dual_short'].includes(mode)||seen.has(key))invalid();
  seen.add(key);
 }
 return rows;
}

const gatePositionNotFound=e=>String(e?.code||'')==='HTTP_400'&&/(^|\W)POSITION_NOT_FOUND(\W|$)/.test(String(e?.message||'')+' '+String(e?.label||''));

/** The hedge side (LONG / SHORT) an order of a dual-mode account belongs to, read from its own fields: auto_size or a
 * close-long / close-short order_type, else the size sign (a reduce-only buy closes a SHORT, a reduce-only sell a LONG;
 * an opening buy is a LONG, an opening sell a SHORT). null when the order does not say. */
/** A Gate trigger order's BingX type from its closing side and trigger rule (1: price >= trigger, 2: price <= trigger).
 * A SELL stop fires on the way down (rule 2) and a BUY stop on the way up (rule 1); a take-profit is the other way round. */
export function gateTriggerType(side,rule){
 return (String(side).toUpperCase()==='SELL')===(Number(rule)===2)?'STOP_MARKET':'TAKE_PROFIT_MARKET';
}

export function gateOrderLane(o){
 const auto=String(o?.auto_size||'').toLowerCase();
 if(auto==='close_long')return 'LONG';
 if(auto==='close_short')return 'SHORT';
 const ot=String(o?.order_type||'').toLowerCase();
 if(ot.includes('close-long'))return 'LONG';
 if(ot.includes('close-short'))return 'SHORT';
 const size=Number(o?.size)||0,reduce=o?.is_reduce_only===true||o?.reduce_only===true;
 if(size>0)return reduce?'SHORT':'LONG';
 if(size<0)return reduce?'LONG':'SHORT';
 return null;
}

/** The leverage-setting answer of Gate.io (one position, or the two of a hedge pair) as the executor reads it:
 * {leverage: the cross leverage}. Isolated or missing leverage cannot confirm cross margin. */
function gateLeverageResult(res,lane='BOTH'){
 const rows=(Array.isArray(res)?res:[res]).filter(r=>r&&typeof r==='object');
 const want=lane==='LONG'?'dual_long':lane==='SHORT'?'dual_short':null;
 const row=(want&&rows.find(r=>String(r.mode||'').toLowerCase()===want))||rows[0];
 if(!row)return {};
 const iso=decimal(row.leverage),cross=decimal(row.cross_leverage_limit);
 if(iso!==0)return {};
 return cross!==null&&cross>0?{leverage:cross}:{};
}

const orderNotFound=e=>e?.code==='HTTP_404'||/ORDER_NOT_FOUND/i.test(String(e?.message||''));
export class GateScalpAdapter{
 /** market: Gate.io's public market data (tickers for the universe, prices). contractsMarket: the contract list the orders
  * go to (defaults to market: the real account trades on Gate.io's main site). */
 constructor({tradeClient,market,contractsMarket=null,now=Date.now}){
  if(!tradeClient)throw Error('GATE_TRADE_CLIENT_REQUIRED');
  if(!market)throw Error('GATE_MARKET_REQUIRED');
  this.tradeClient=tradeClient;
  this.market=market;
  this.contractsMarket=contractsMarket||market;
  this.now=now;
  this.mode=tradeClient.mode;
  this.venue='GATEIO';
  this.tickersCache={at:0,rows:[],byContract:new Map()};
  this.viewCache={source:null,map:new Map()};
  // What this adapter knows of the trigger orders it placed (id -> {type, side}), for a one-way whole-position close
  // (size 0, close:true) whose Gate record carries no side. Lost on restart; a hedge close or a sized trigger is read whole.
  this.triggerMeta=new Map();
 }

 /** The Gate.io contract list keyed by canonical symbol ('BTCUSDT'), each venueSymbol in the executor's form ('BTC-USDT');
  * gateContract keeps the Gate.io name. With a symbol that is missing or not tradable in the cached copy (a listing or
  * a suspension since the last read), the list is read again at once, at most once a minute (as BingX contractsFor). */
 async contracts(symbol){
  let map=await this.contractsMarket.loadContracts();
  if(symbol&&map.get(symbol)?.tradable!==true&&!(this.now()-(this.forcedContractsAt||0)<60000)){
   this.forcedContractsAt=this.now();
   try{map=await this.contractsMarket.loadContracts({force:true})}catch{}
  }
  if(this.viewCache.source!==map){
   const view=new Map();
   for(const [k,c] of map)view.set(k,{...c,venueSymbol:fromGateContract(c.venueSymbol),gateContract:c.venueSymbol});
   this.viewCache={source:map,map:view};
  }
  return this.viewCache.map;
 }

 async #contractFor(venueSymbol){
  const map=await this.contractsMarket.loadContracts();
  const gate=toGateContract(venueSymbol);
  const canon=canonicalSymbol('GATEIO',gate)||venueSymbol;
  return map.get(canon)||[...map.values()].find(c=>c.venueSymbol===gate)||null;
 }

 #multiplierOf(c){
  return pos(c?.contractSizeBase)??1;
 }

 // Round DOWN to the contract grid so an order is never larger than the executor planned.
 // A size below one grid step is refused instead of being raised to the venue minimum.
 #toContracts(c,baseQty,{allowDecimalFallback=false}={}){
  // An order sized without its contract (not in Gate.io's list) would send coins as contracts: refused, never guessed.
  if(!pos(c?.contractSizeBase)){const e=Error('GATE_CONTRACT_UNKNOWN');e.code='GATE_CONTRACT_UNKNOWN';throw e}
  const mult=this.#multiplierOf(c);
  const raw=Number(baseQty)/mult*(1+1e-9);
  if(!(raw>0))return 0;
  if(allowDecimalFallback&&c?.decimalSizes&&c?.decimalStepFallback){
   const exact=Number((Number(baseQty)/mult).toPrecision(12));
   if(!(exact>0)){const e=Error('GATE_QTY_BELOW_MIN_CONTRACT');e.code='GATE_QTY_BELOW_MIN_CONTRACT';throw e}
   return exact;
  }
  const step=c?.decimalSizes&&pos(c?.contractStep)?Number(c.contractStep):1;
  const n=Number((Math.floor(raw/step)*step).toPrecision(12));
  if(!(n>0)){const e=Error('GATE_QTY_BELOW_MIN_CONTRACT');e.code='GATE_QTY_BELOW_MIN_CONTRACT';throw e}
  return n;
 }

 #rememberMode(a){
  const mode=gatePositionModeOf(a);
  this.dualCache={at:this.now(),mode,dual:mode!==null&&mode!=='single'};
  return mode;
 }
 /** The account's position mode, read again when the copy is older than maxAgeMs. */
 async #accountMode(maxAgeMs=60000){
  if(!this.dualCache||!(this.now()-this.dualCache.at<=maxAgeMs))return this.#rememberMode(await this.tradeClient.account());
  return this.dualCache.mode;
 }
 // An order that states no hedge side (positionSide BOTH) is a one-way order: new positions that way are refused while
 // the account is in any other mode (the one-way sizes and closes would not match the account).
 async #assertSingleMode(){
  const mode=await this.#accountMode();
  if(mode!==null&&mode!=='single')throw modeErr('GATEIO_DUAL_MODE_UNSUPPORTED');
 }
 // An order that states a hedge side needs the account in hedge (dual) mode; hedge split (dual_plus) is not supported.
 async #assertHedgeMode(){
  const mode=await this.#accountMode();
  if(mode==='dual')return;
  if(mode===null||mode==='single')throw modeErr('POSITION_MODE_CHANGED','POSITION_MODE_CHANGED: Gate.io 계정이 단방향 모드입니다');
  throw modeErr('GATEIO_POSITION_MODE_UNSUPPORTED',`GATEIO_POSITION_MODE_UNSUPPORTED: ${mode}`);
 }

 /** BingX-style position mode for readPositionMode (bingx_position_mode.mjs): {dualSidePosition} true in hedge (dual)
  * mode, false in one-way. Read fresh (at most 5 s old) before each entry. Hedge split (dual_plus), an unknown word or
  * fields that disagree throw GATEIO_POSITION_MODE_UNSUPPORTED, so the entry is skipped instead of guessed. */
 async positionMode(){
  const mode=await this.#accountMode(5000);
  if(mode==='dual')return {dualSidePosition:true};
  if(mode===null||mode==='single')return {dualSidePosition:false};
  throw modeErr('GATEIO_POSITION_MODE_UNSUPPORTED',`GATEIO_POSITION_MODE_UNSUPPORTED: ${mode}`);
 }

 #fromContracts(c,contracts){
  const mult=this.#multiplierOf(c);
  return Number((Math.abs(Number(contracts)||0)*mult).toPrecision(12));
 }

 #normPosition(row,c){
  const rawSize=Number(row.size);
  if(!pos(c?.contractSizeBase))throw modeErr('GATE_CONTRACT_UNKNOWN');
  const signedBase=rawSize===0?0:(rawSize>0?1:-1)*this.#fromContracts(c,rawSize);
  if(!Number.isFinite(signedBase)||!signedBase)throw modeErr('GATE_POSITIONS_UNREADABLE');
  // Hedge (dual) mode lists one row per side (mode dual_long / dual_short): BingX hedge form, side + unsigned amount.
  const m=String(row.mode||'').toLowerCase(),lane=m==='dual_long'?'LONG':m==='dual_short'?'SHORT':m==='single'||m===''?'BOTH':null;
  return {
   symbol:fromGateContract(row.contract),
   // A row whose mode is another word states no side the executor can use: no positionSide (its reads then fail closed).
   positionSide:lane??'',
   positionAmt:String(lane==='LONG'||lane==='SHORT'?Math.abs(signedBase):signedBase),
   avgPrice:String(num(row.entry_price)??0),
   markPrice:String(num(row.mark_price)??0),
   unrealizedProfit:String(num(row.unrealised_pnl)??0),
   margin:String(num(row.margin)??0),
   // The margin Gate.io's app shows for the position; display only (position summary, gate_position_actions.mjs).
   gateInitialMargin:String(num(row.initial_margin)??0),
   leverage:num(row.cross_leverage_limit)||num(row.leverage)||0,
  };
 }

 async #contractPositions(gate,dual=false){
  let answer;
  try{answer=dual?await this.tradeClient.dualPositions(gate):await this.tradeClient.position(gate)}
  catch(e){
   if(!gatePositionNotFound(e)&&e?.code!=='HTTP_404')throw e;
   answer=[];
  }
  const rows=checkedRows(Array.isArray(answer)?answer:[answer],gate);
  // POSITION_NOT_FOUND, HTTP 404 and an empty single-contract list need an independent account read.
  if(rows.length){
   // One missing hedge lane is not evidence of a flat opposite side.
   if(rows.length===1&&(dual||String(rows[0].mode).startsWith('dual_'))){
    const all=checkedRows(await this.tradeClient.positions()).filter(r=>r.contract===gate);
    if(!Number(rows[0].size))return all;
    return [...rows,...all.filter(r=>r.mode!==rows[0].mode)];
   }
   return rows;
  }
  return checkedRows(await this.tradeClient.positions()).filter(r=>r.contract===gate);
 }

 async positions(venueSymbol){
  const map=await this.contractsMarket.loadContracts();
  const byVenue=new Map([...map.values()].map(c=>[c.venueSymbol,c]));
  const rows=venueSymbol?await this.#contractPositions(toGateContract(venueSymbol)):checkedRows(await this.tradeClient.positions());
  return rows.filter(r=>Number(r.size)!==0).map(r=>this.#normPosition(r,byVenue.get(r.contract)));
 }

 async balance(){
  const a=await this.tradeClient.account();
  if(decimal(a?.total)===null||decimal(a?.available)===null)throw modeErr('GATE_BALANCE_UNREADABLE');
  const mode=this.#rememberMode(a);
  return {
   positionMode:mode,
   equity:Number(a.total),
   available:Math.max(0,Number(a.available)),
   inDualMode:gateNotSingleMode(a),
  };
 }

 async marginType(){return {marginType:'CROSSED'}}
 async setMarginType(){return {ok:true}}

 async leverage(venueSymbol){
  const c=await this.#contractFor(venueSymbol);
  const raw=c?this.contractsMarket.rawContracts?.get(c.symbol):null;
  const maxLev=pos(raw?.leverage_max)??20;
  return {maxLongLeverage:maxLev,maxShortLeverage:maxLev,longLeverage:maxLev,shortLeverage:maxLev};
 }

 /** Cross leverage of one contract. side LONG / SHORT (hedge mode): Gate.io keeps ONE cross leverage for both sides of a
  * contract, so while either side holds a position the leverage is never changed under it: the same leverage passes,
  * any other is refused (GATE_HEDGE_LEVERAGE_LOCKED). Returns {leverage} as the venue reports it ({} when unreadable). */
 async setLeverage(venueSymbol,side,lev){
  const gate=toGateContract(venueSymbol),want=Math.max(1,Math.floor(Number(lev)||1));
  const lane=String(side||'BOTH').toUpperCase();
  if(lane!=='LONG'&&lane!=='SHORT')return gateLeverageResult(await this.tradeClient.setCrossLeverage(gate,want),'BOTH');
  await this.#assertHedgeMode();
  // A contract this hedge account has never held has no position row: Gate.io answers the read with 400
  // POSITION_NOT_FOUND (2026-12-11/12: AT, POWER, LAB, BCH ... 18 entries over 80 points skipped as MARGIN_SETUP_FAILED).
  // "Not found" is never taken on its word: the whole position list is read and filtered to this contract, so a held
  // side still locks the leverage, and an error there still fails closed.
  const held=(await this.#contractPositions(gate,true)).filter(r=>Number(r.size)!==0);
  if(held.length){
   const same=held.every(r=>num(r.leverage)===0&&num(r.cross_leverage_limit)===want);
   if(same)return {leverage:want};
   const now=held.map(r=>(num(r.leverage)??0)!==0?`격리 ${num(r.leverage)}배`:`${num(r.cross_leverage_limit)??'?'}배`).join('/');
   throw modeErr('GATE_HEDGE_LEVERAGE_LOCKED',`GATE_HEDGE_LEVERAGE_LOCKED: 이 코인에 열린 포지션(${now})이 있어 레버리지를 ${want}배로 바꾸지 않습니다`);
  }
  return gateLeverageResult(await this.tradeClient.setDualCrossLeverage(gate,want),lane);
 }

 #normOrder(o,c){
  if(!o)return null;
  const total=Math.abs(Number(o.size)||0),left=Math.abs(Number(o.left)||0);
  const filledContracts=Math.max(0,total-left);
  const executedQty=this.#fromContracts(c,filledContracts);
  const avgPrice=pos(o.fill_price)??pos(o.price)??0;
  const st=String(o.status||'').toLowerCase();
  const status=st==='open'?'NEW':executedQty>0?'FILLED':'CANCELED';
  const lane=this.dualCache?.mode==='dual'?gateOrderLane(o):null;
  return {
   orderId:String(o.id_string??o.id),
   clientOrderId:o.text||undefined,
   symbol:fromGateContract(o.contract),
   status,
   executedQty:String(executedQty),
   avgPrice:String(avgPrice),
   ...(lane?{positionSide:lane}:{}),
   ...(o.is_reduce_only===true||o.reduce_only===true?{reduceOnly:'true'}:{}),
   ...(o.is_close===true||o.close===true||o.auto_size?{closePosition:'true'}:{}),
  };
 }

 #normTrigger(t,c=null){
  if(!t)return null;
  const st=String(t.status||'').toLowerCase();
  const fin=String(t.finish_as||'').toLowerCase();
  const status=st==='open'?'NEW':(st==='finished'&&fin==='succeeded')?'FILLED':'CANCELED';
  const i=t.initial||{};
  const lane=this.dualCache?.mode==='dual'?gateOrderLane({...i,order_type:t.order_type}):null;
  const orderId=TRIGGER_PREFIX+String(t.id_string??t.id);
  // The executor knows its own exchange stop by type, side and stopPrice (BingX shape). Without them a Gate trigger order
  // never matched, and the hard stop was placed again every minute (BLESS, 86 open orders, 2026-12-11).
  const auto=String(i.auto_size||'').toLowerCase(),size=Number(i.size)||0,meta=this.triggerMeta.get(orderId);
  const ot=String(t.order_type||'').toLowerCase();
  const side=auto==='close_long'||ot.includes('close-long')?'SELL':auto==='close_short'||ot.includes('close-short')?'BUY'
   :size>0?'BUY':size<0?'SELL':meta?.side||null;
  const rule=Number(t.trigger?.rule);
  const type=side&&(rule===1||rule===2)?gateTriggerType(side,rule):meta?.type||null;
  const stopPrice=pos(t.trigger?.price);
  return {
   orderId,
   symbol:i.contract==null?undefined:fromGateContract(i.contract),
   status,
   ...(type?{type}:{}),
   ...(side?{side}:{}),
   ...(stopPrice?{stopPrice:String(t.trigger.price)}:{}),
   ...(lane?{positionSide:lane}:{}),
   // Hedge mode closes a whole side with auto_size (close stays false there).
   closePosition:i.close===true||i.is_close===true||Boolean(i.auto_size)?'true':'false',
   ...(i.reduce_only===true||i.is_reduce_only===true?{reduceOnly:'true'}:{}),
   // What it is for, so that a stop whose answer never came can be told from somebody else's (scalp_executor.mjs #adoptLostStops).
   ...(c&&size?{quantity:String(this.#fromContracts(c,size))}:{}),
   executedQty:'0',
   avgPrice:String(pos(t.trigger?.price)??0),
  };
 }

 /** The order this adapter returns for a trigger order it just placed (and remembers its type and side for #normTrigger). */
 #placedTrigger(res,{vs,type,side,stopPrice,lane=null,isClose}){
  if(!String(res?.id_string??res?.id??'').trim())throw modeErr('GATE_TRIGGER_UNCONFIRMED');
  const orderId=TRIGGER_PREFIX+String(res?.id_string??res?.id);
  if(res?.id!=null){
   this.triggerMeta.set(orderId,{type,side});
   if(this.triggerMeta.size>500)this.triggerMeta.delete(this.triggerMeta.keys().next().value);
  }
  return {orderId,symbol:fromGateContract(vs),status:'NEW',type,side,stopPrice:String(stopPrice),...(lane?{positionSide:lane}:{}),closePosition:isClose?'true':'false'};
 }

 async placeOrder(params,{beforeSend}={}){
  const vs=toGateContract(params.symbol);
  const c=await this.#contractFor(vs);
  const type=String(params.type||'MARKET').toUpperCase();
  const side=String(params.side||'BUY').toUpperCase();
  const dir=side==='BUY'?1:-1;
  const isClose=String(params.closePosition).toLowerCase()==='true';
  const lane=String(params.positionSide||'BOTH').toUpperCase();
  if(lane==='LONG'||lane==='SHORT')return this.#placeHedgeOrder(params,{vs,c,type,side,dir,isClose,lane,beforeSend});
  const isReduce=isClose||String(params.reduceOnly).toLowerCase()==='true';
  if(!isReduce)await this.#assertSingleMode();

  if(type==='STOP_MARKET'||type==='TAKE_PROFIT_MARKET'){
   const stopPrice=String(params.stopPrice);
   // SELL stop closes a LONG when price <= stopPrice (rule 2); BUY stop closes a SHORT when price >= stopPrice (rule 1).
   // TAKE_PROFIT_MARKET reverses the rule.
   const isTp=type==='TAKE_PROFIT_MARKET';
   const rule=isTp?(side==='SELL'?1:2):(side==='SELL'?2:1);
   const size=isClose?0:dir*this.#toContracts(c,params.quantity,{allowDecimalFallback:true});
   const payload={
    initial:{contract:vs,size,price:'0',tif:'ioc',reduce_only:true,...(isClose?{close:true}:{})},
    trigger:{strategy_type:0,price_type:1,price:stopPrice,rule},
   };
   const res=await this.tradeClient.placeTrigger(payload);
   return this.#placedTrigger(res,{vs,type,side,stopPrice,isClose});
  }

  const tifRaw=String(params.timeInForce||'').toUpperCase();
  const isMarket=type==='MARKET';
  const tif=isMarket?'ioc':tifRaw==='POSTONLY'?'poc':tifRaw==='IOC'?'ioc':'gtc';
  const price=isMarket?'0':String(params.price);
  const size=isClose?0:dir*this.#toContracts(c,params.quantity,{allowDecimalFallback:isReduce});
  const text=gateClientText(params.clientOrderId);
  const order={
   contract:vs,size,price,tif,
   ...(isReduce?{reduce_only:true}:{}),
   ...(isClose?{close:true}:{}),
   ...(text?{text}:{}),
  };
  const res=await this.tradeClient.placeOrder(order,{beforeSend});
  return withClientId(this.#normOrder(res,c),params.clientOrderId);
 }

 // Hedge (dual) mode, BingX form: open long = BUY + LONG, close long = SELL + LONG, open short = SELL + SHORT, close short =
 // BUY + SHORT (reduceOnly is not sent by the executor in hedge mode). Every closing order goes out reduce-only, so it can
 // never open or grow a position; a whole-side close is size 0 with auto_size close_long / close_short (close:true is
 // one-way only). Opening orders carry no reduce_only. Gate.io: FuturesOrder.auto_size, FuturesInitialOrder.auto_size.
 async #placeHedgeOrder(params,{vs,c,type,side,dir,isClose,lane,beforeSend}){
  await this.#assertHedgeMode();
  const closing=(lane==='LONG')===(side==='SELL');
  if(!closing&&(isClose||String(params.reduceOnly).toLowerCase()==='true'))throw modeErr('GATE_HEDGE_SIDE_MISMATCH',`GATE_HEDGE_SIDE_MISMATCH: ${side} ${lane}`);
  const auto=lane==='LONG'?'close_long':'close_short';
  const size=isClose?0:dir*this.#toContracts(c,params.quantity,{allowDecimalFallback:closing});
  if(type==='STOP_MARKET'||type==='TAKE_PROFIT_MARKET'){
   if(!closing)throw modeErr('GATE_HEDGE_TRIGGER_MUST_CLOSE',`GATE_HEDGE_TRIGGER_MUST_CLOSE: ${side} ${lane}`);
   const isTp=type==='TAKE_PROFIT_MARKET';
   const rule=isTp?(side==='SELL'?1:2):(side==='SELL'?2:1);
   const payload={
    initial:{contract:vs,size,price:'0',tif:'ioc',reduce_only:true,...(isClose?{auto_size:auto}:{})},
    trigger:{strategy_type:0,price_type:1,price:String(params.stopPrice),rule},
   };
   const res=await this.tradeClient.placeTrigger(payload);
   return this.#placedTrigger(res,{vs,type,side,stopPrice:params.stopPrice,lane,isClose});
  }
  const tifRaw=String(params.timeInForce||'').toUpperCase();
  const isMarket=type==='MARKET';
  const tif=isMarket?'ioc':tifRaw==='POSTONLY'?'poc':tifRaw==='IOC'?'ioc':'gtc';
  const text=gateClientText(params.clientOrderId);
  const order={
   contract:vs,size,price:isMarket?'0':String(params.price),tif,
   ...(closing?{reduce_only:true}:{}),
   ...(isClose?{auto_size:auto}:{}),
   ...(text?{text}:{}),
  };
  const res=await this.tradeClient.placeOrder(order,{beforeSend});
  const out=withClientId(this.#normOrder(res,c),params.clientOrderId);
  return out?{...out,positionSide:lane}:out;
 }

 async getOrder(venueSymbol,{orderId,clientOrderId,since}={}){
  const id=orderId!=null?String(orderId):gateClientText(clientOrderId);
  if(!id)return null;
  if(id.startsWith(TRIGGER_PREFIX)){
   const res=await this.tradeClient.getTrigger(id.slice(TRIGGER_PREFIX.length)),c=await this.#contractFor(venueSymbol).catch(()=>null);
   const out=this.#normTrigger(res,c);
   // A trigger that fired placed an ordinary order (trade_id): its fill is the stop's fill. Read it so the trade is booked
   // at the price it closed at, not estimated from the price after (2026-12-11 audit). Unreadable: the trigger as it was.
   const fired=res?.trade_id==null?'':String(res.trade_id);
   if(out?.status==='FILLED'&&/^[1-9]\d*$/.test(fired)){
    // fillKnown: read, also where it sold nothing (nobody was there to buy). Without it executedQty 0 only means that it could not be read.
    try{
     const raw=c?await this.tradeClient.getOrder(fired):null,o=raw?this.#normOrder(raw,c):null;
     if(o&&(pos(o.executedQty)||String(raw.status).toLowerCase()==='finished'))return {...out,executedQty:o.executedQty,avgPrice:o.avgPrice,fillOrderId:o.orderId,fillKnown:true};
    }catch{}
    // Its order cannot be read: its trades tell the same.
    if(c&&typeof this.tradeClient.myTrades==='function')try{
     const rows=await this.tradeClient.myTrades({contract:toGateContract(venueSymbol),order:fired,limit:'100'}),sold=this.#sumTrades(rows,c,r=>String(r?.order_id)===fired);
     if(sold)return {...out,...sold,fillOrderId:fired,...(rows.length<100?{fillKnown:true}:{})};
    }catch{}
   }
   return out;
  }
  const c=await this.#contractFor(venueSymbol);
  let res;
  try{res=await this.#byIdOrText(id,clientOrderId,x=>this.tradeClient.getOrder(x))}
  catch(e){
   if(!orderNotFound(e))throw e;
   const {order,all}=await this.#fromTrades(venueSymbol,clientOrderId,c,since);
   if(order)return order;
   throw all?Object.assign(e,{neverTraded:true}):e;
  }
  return withClientId(this.#normOrder(res,c),clientOrderId);
 }

 /** An order that Gate.io does not find by its text any more (it forgets that a minute after the order is over), from the account's own trades, which keep it: how much it filled and at what
  * price. all: every trade of the coin since then was read (since, ms), so an order that is not among them has filled nothing. */
 async #fromTrades(venueSymbol,clientOrderId,c,since){
  const text=gateClientText(clientOrderId);
  if(!text||typeof this.tradeClient.myTrades!=='function')return {order:null,all:false};
  const {mine,all}=await this.#tradesOf(venueSymbol,[text],since),sold=this.#sumTrades(mine,c);
  return {all,order:sold?{orderId:String(mine[0].order_id),clientOrderId,symbol:fromGateContract(toGateContract(venueSymbol)),status:'FILLED',...sold}:null};
 }
 /** The account's trades of the orders with these texts. all: the coin's trades were read down to when the first of them was sent (since, ms). */
 async #tradesOf(venueSymbol,texts,since){
  const contract=toGateContract(venueSymbol),mine=[];let all=false;
  for(let page=0;page<5&&!all;page++){
   const rows=await this.tradeClient.myTrades({contract,limit:'100',...(page?{offset:String(page*100)}:{})});
   if(!Array.isArray(rows))throw modeErr('GATE_TRADES_UNREADABLE');
   mine.push(...rows.filter(r=>texts.includes(r?.text)));
   // Down to the end of the list, or newest first (as Gate.io gives them, though it does not say so) down to before it was sent.
   const newest=Number(rows[0]?.create_time),oldest=Number(rows.at(-1)?.create_time);all=rows.length<100||since>0&&newest>oldest&&oldest*1000<since-5000;
  }
  return {mine,all};
 }
 /** What orders of its own (their client ids, sent at sentAt) have filled in all (total), and from a moment on (at, ms: qty, avgPrice), by the time of each trade. null: not all of it could be read. */
 async filledSince(venueSymbol,clientOrderIds,{sentAt,at}){
  const c=await this.#contractFor(venueSymbol),{mine,all}=await this.#tradesOf(venueSymbol,clientOrderIds.map(gateClientText).filter(Boolean),sentAt);
  if(!all)return null;
  const total=this.#sumTrades(mine,c),later=this.#sumTrades(mine,c,r=>Number(r?.create_time)*1000>=at);
  return {total:Number(total?.executedQty)||0,qty:Number(later?.executedQty)||0,avgPrice:Number(later?.avgPrice)||null};
 }
 /** Quantity and average price of some of the account's trades; null: none. */
 #sumTrades(rows,c,mine=()=>true){
  let size=0,cost=0;
  for(const r of Array.isArray(rows)?rows.filter(mine):[]){const n=Math.abs(Number(r?.size)||0);size+=n;cost+=n*Number(r?.price)}
  return size>0?{executedQty:String(this.#fromContracts(c,size)),avgPrice:String(cost/size)}:null;
 }

 async cancelOrder(venueSymbol,orderId,{clientOrderId}={}){
  const id=orderId!=null?String(orderId):gateClientText(clientOrderId);
  if(!id)return {ok:true};
  if(id.startsWith(TRIGGER_PREFIX))return this.tradeClient.cancelTrigger(id.slice(TRIGGER_PREFIX.length));
  const res=await this.#byIdOrText(id,clientOrderId,x=>this.tradeClient.cancelOrder(x));
  // The answer is the cancelled order: read like any other (status CANCELED, executedQty), so the caller can see it is gone.
  if(!res||typeof res!=='object'||res.id==null)return res;
  const c=await this.#contractFor(venueSymbol).catch(()=>null);
  return c?withClientId(this.#normOrder(res,c),clientOrderId):res;
 }

 /** An order looked up or cancelled by its id; when Gate.io finds no order by that id and the call also has the client id
  * (text), the same call by text. An id saved before 2026-12-11 may have lost its last digits (int64 read as a number). */
 async #byIdOrText(id,clientOrderId,call){
  try{return await call(id)}
  catch(e){
   const text=gateClientText(clientOrderId);
   if(!orderNotFound(e)||!text||text===id)throw e;
   return call(text);
  }
 }

 async openOrders(venueSymbol){
  const c=await this.#contractFor(venueSymbol),gate=toGateContract(venueSymbol);
  // The mode decides whether each order states its hedge side (an unreadable mode leaves the sides unstated).
  await this.#accountMode().catch(()=>null);
  // A list that could not be read is an error, never an empty list (2026-12-11 audit): an empty answer read as "no stop on
  // the exchange" places another stop, and a pending cancel read as "already gone" is forgotten while the order still rests.
  const [orders,triggers]=await Promise.all([this.tradeClient.openOrders(gate),this.tradeClient.openTriggers(gate)]);
  if(!Array.isArray(orders)||!Array.isArray(triggers)||[...orders,...triggers].some(o=>!String(o?.id_string??o?.id??'').trim()))throw Object.assign(Error('GATE_OPEN_ORDERS_UNREADABLE'),{code:'GATE_OPEN_ORDERS_UNREADABLE'});
  return [
   ...orders.map(o=>this.#normOrder(o,c)).filter(Boolean),
   ...triggers.map(t=>this.#normTrigger(t,c)).filter(Boolean),
  ];
 }

 /** The price orders of a coin that are over, with when each was made (time, ms): where a stop whose answer never came is found once it has gone off. */
 async finishedStops(venueSymbol){
  const c=await this.#contractFor(venueSymbol);await this.#accountMode().catch(()=>null);
  const rows=await this.tradeClient.finishedTriggers(toGateContract(venueSymbol));
  if(!Array.isArray(rows))throw modeErr('GATE_FINISHED_TRIGGERS_UNREADABLE');
  return rows.map(t=>{const o=this.#normTrigger(t,c),at=Number(t?.create_time)||0;return o&&{...o,time:at>1e11?at:at*1000}}).filter(Boolean);
 }

 async income({symbol,startTime,endTime,limit=100}={}){
  const q={limit:String(Math.min(100,Math.max(1,Number(limit)||100)))};
  if(Number(startTime)>0)q.from=String(Math.floor(Number(startTime)/1000));
  if(Number(endTime)>0)q.to=String(Math.ceil(Number(endTime)/1000));
  const rows=await this.tradeClient.accountBook(q);
  const typeMap={pnl:'REALIZED_PNL',fee:'TRADING_FEE',fund:'FUNDING_FEE'};
  const gate=symbol?toGateContract(symbol):null;
  return (Array.isArray(rows)?rows:[])
   .filter(r=>typeMap[r?.type]&&(!gate||!r.contract||r.contract===gate||String(r.text||'').includes(gate)))
   .map(r=>({
    symbol:r.contract?fromGateContract(r.contract):symbol,
    incomeType:typeMap[r.type],
    income:String(num(r.change)??0),
    time:Math.round((num(r.time)||0)*1000),
   }));
 }

 /** Public Gate.io futures tickers normalized for ScalpExecutor universe selection. */
 async tickerRows(maxAgeMs=60000){
  if(this.tickersCache.rows.length&&this.now()-this.tickersCache.at<maxAgeMs)return this.tickersCache.rows;
  const raw=await this.market.tickers();
  const rows=[],byContract=new Map();
  for(const r of Array.isArray(raw)?raw:[]){
   if(!/^[A-Z0-9]{1,20}_USDT$/.test(String(r?.contract||'')))continue;
   const row={symbol:fromGateContract(r.contract),quoteVolume:String(num(r.volume_24h_settle)??num(r.volume_24h_quote)??0),lastPrice:String(num(r.last)??0),fundingRate:String(num(r.funding_rate)??0)};
   rows.push(row);byContract.set(row.symbol,row);
  }
  this.tickersCache={at:this.now(),rows,byContract};
  return rows;
 }

 async lastPrice(venueSymbol,maxAgeMs=15000){
  await this.tickerRows(maxAgeMs).catch(()=>{});
  return pos(this.tickersCache.byContract.get(fromGateContract(venueSymbol))?.lastPrice);
 }
}
