// Tests for v8 TESTNET optimal TRADER_LADDER defaults ([1,2,3,6], 16h/4h, 20%/0.4%, D2, SM3.5, FL60),
// LIVE default preservation ([2,2,4,6], 24h/8h, 30%/0.5%, D3, SM0, FL75, S=1.4x, crime=observe),
// and Crime Radar / Catalyst guard with real CrimePumpRadar.status() lastScanAt staleness checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
 ScalpExecutor,
 scalpExecConfig,
 scalpLiveExecConfig,
 scalpLiveConfigSummary,
 SCALP_LIVE_CONFIRM_TOKEN,
 SCALP_LIVE_LADDER_STEPS,
 SCALP_LIVE_SCORE_TIER_MULTS,
} from '../scalp_executor.mjs';
import {TRADER_LADDER} from '../scalp_ladder.mjs';
import {CrimePumpRadar, lookupCrimeRadarCandidate} from '../crime_radar.mjs';
import {reasonInfo} from '../public/scalp_reasons.js';

const I = 300_000, H = 3_600_000;
const BUCKET = Math.floor(Date.parse('2026-12-08T03:00:00Z') / I);
const T0 = BUCKET * I + 5000;

function moveBars({move = 6, side = 'LONG', lastOpen = (BUCKET - 1) * I} = {}) {
 const rows = [];
 let p = 100;
 const push = (o, h, l, c, v) => rows.push([0, o, h, l, c, v]);
 for (let i = 0; i < 50; i++) {
  const o = p, c = p + (i % 2 ? 0.05 : -0.05);
  push(o, Math.max(o, c) + 0.1, Math.min(o, c) - 0.1, c, 100);
  p = c;
 }
 const sign = side === 'SHORT' ? 1 : -1;
 for (let i = 0; i < 4; i++) {
  const o = p, c = p + sign * (move / 4);
  const hi = Math.max(o, c) + (sign > 0 ? 0.1 : 0.05);
  const lo = Math.min(o, c) - (sign > 0 ? 0.05 : 0.1);
  push(o, hi, lo, c, 100 * 10 * (i === 3 ? 1 : 0.5));
  p = c;
 }
 const wick = move < 4 ? 0.65 : 0.8;
 if (side === 'SHORT') {
  push(p, p + wick, p - 0.15, p - 0.1, 800);
 } else {
  push(p, p + 0.15, p - wick, p + 0.1, 800);
 }
 return rows.map((r, i) => {
  const t = lastOpen - (rows.length - 1 - i) * I;
  return [t, ...r.slice(1, 6).map(String), t + I - 1, String(r[5] * r[4])];
 });
}

const up4h = now => Array.from({length: 301}, (_, i) => {
 const t = now - (301 - i) * 4 * H - 1000, c = 50 + i * 0.1;
 return [t, String(c), String(c + 0.2), String(c - 0.2), String(c), '1000', t + 4 * H - 1, '1'];
});
const down4h = now => up4h(now).map(r => {
 const c = 200 - (Number(r[4]) - 50);
 return [r[0], String(c), String(c + 0.2), String(c - 0.2), String(c), '1000', r[6], '1'];
});
const hourly = now => Array.from({length: 40}, (_, i) => {
 const t = now - (40 - i) * H - 1000, c = 94;
 return [t, String(c), String(c * 1.002), String(c * 0.998), String(c), '1000', t + H - 1, '1'];
});
const SOL = {symbol: 'SOLUSDT', venueSymbol: 'SOL-USDT', tickSize: '0.01', quantityStep: '0.01', minQuantityBase: '0.01', minNotionalUSDT: 2, tradable: true};

function fakeVenue({mode = 'TESTNET', px}) {
 const st = {amt: 0, avg: 0, mark: px};
 const orders = new Map(), calls = [];
 let id = 1;
 const add = (p, extra = {}) => { const o = {orderId: String(id++), ...p, status: 'NEW', ...extra}; orders.set(o.orderId, o); return o; };
 const open = (sign, q, price) => { const a = Math.abs(st.amt); st.avg = (st.avg * a + price * q) / (a + q); st.amt = +(st.amt + sign * q).toFixed(8); };
 const reduce = q => { st.amt = st.amt > 0 ? +Math.max(0, st.amt - q).toFixed(8) : +Math.min(0, st.amt + q).toFixed(8); };
 return {
  st, orders, calls,
  setMark(x) { st.mark = x; },
  client: {
   mode,
   positionMode: async () => ({dualSidePosition: false}),
   marginType: async () => ({marginType: 'CROSSED'}),
   setMarginType: async () => ({}),
   leverage: async () => ({maxLongLeverage: 20, maxShortLeverage: 20}),
   setLeverage: async (s, side, l) => ({leverage: l}),
   positions: async () => st.amt !== 0 ? [{symbol: 'SOL-USDT', positionSide: 'BOTH', positionAmt: String(st.amt), avgPrice: String(st.avg), markPrice: String(st.mark), unrealizedProfit: String((st.mark - st.avg) * st.amt)}] : [],
   openOrders: async () => ({orders: [...orders.values()].filter(o => o.status === 'NEW')}),
   getOrder: async (s, {orderId, clientOrderId}) => ({order: [...orders.values()].find(o => orderId ? o.orderId === String(orderId) : o.clientOrderId === clientOrderId) ?? null}),
   cancelOrder: async (s, oid) => { const o = orders.get(String(oid)); if (o && o.status === 'NEW') o.status = 'CANCELED'; return {}; },
   placeOrder: async (p, {beforeSend} = {}) => {
    const reason = beforeSend?.();
    if (reason) throw Object.assign(Error(reason), {code: 'ENTRY_NOT_SENT', reason});
    calls.push(p);
    const q = Number(p.quantity), sign = p.side === 'SELL' ? -1 : 1, red = String(p.reduceOnly) === 'true';
    if (/STOP|TAKE_PROFIT/.test(p.type)) return {order: add(p)};
    if (p.timeInForce === 'PostOnly') return {order: add(p, {status: 'CANCELED', executedQty: '0'})};
    if (p.type === 'LIMIT' && p.timeInForce === 'IOC') {
     if (red) reduce(q); else open(sign, q, st.mark);
     return {order: add(p, {status: 'FILLED', executedQty: String(q), avgPrice: String(st.mark)})};
    }
    if (p.type === 'MARKET') {
     if (red) reduce(q); else open(sign, q, st.mark);
     return {order: add(p, {status: 'FILLED', executedQty: String(q), avgPrice: String(st.mark)})};
    }
    return {order: add(p, {status: 'CANCELED', executedQty: '0'})};
   },
  },
 };
}

function makeExec({
 side = 'SHORT',
 move = 6,
 live = false,
 env = {},
 crimeRadarOf = null,
 checkCatalyst = null,
 custom5m = null,
 clock = {t: T0},
} = {}) {
 const rows = moveBars({move, side});
 const px = +(Number(rows.at(-1)[4]) + (side === 'SHORT' ? -0.02 : 0.02)).toFixed(2);
 const v = fakeVenue({mode: live ? 'LIVE' : 'TESTNET', px});
 const baseEnv = live
  ? {SCALP_LIVE_MODE: 'LIVE', SCALP_LIVE_CONFIRM: SCALP_LIVE_CONFIRM_TOKEN, SCALP_ZONE_SIGNALS: 'off', SCALP_MIN_SCORE: '0', SCALP_BTC_GUARD: 'off', SCALP_STOP_LOSS: 'off', SCALP_BLOCK_B_SHORT: 'off', ...env}
  : {SCALP_ZONE_SIGNALS: 'off', SCALP_MIN_SCORE: '0', SCALP_BTC_GUARD: 'off', SCALP_STOP_LOSS: 'off', SCALP_DAILY_LOSS_PCT: '10', SCALP_BLOCK_B_SHORT: 'off', ...env};
 const config = live ? scalpLiveExecConfig(baseEnv) : scalpExecConfig(baseEnv);
 const events = [];
 const ex = new ScalpExecutor({
  config,
  client: v.client,
  contracts: async () => new Map([['SOLUSDT', SOL]]),
  tickers: async () => [{symbol: 'SOL-USDT', lastPrice: String(px), quoteVolume: '50000000'}],
  candles: async (s, iv) => iv === '5m' ? (custom5m ? custom5m() : rows) : iv === '1h' ? hourly(clock.t) : (side === 'SHORT' ? down4h(clock.t) : up4h(clock.t)),
  trendCandles: async () => (side === 'SHORT' ? down4h(clock.t) : up4h(clock.t)),
  zoneCandles: async () => [],
  priceOf: async () => v.st.mark,
  markOf: async () => v.st.mark,
  bookOf: async () => ({ok: true, bid: v.st.mark - 0.01, ask: v.st.mark + 0.01, mid: v.st.mark}),
  balance: async () => ({equity: 2000, available: 1600}),
  crimeRadarOf,
  checkCatalyst,
  now: () => clock.t,
  log: () => {},
  onEvent: e => events.push(e),
 });
 ex.arm();
 return {ex, v, events, clock, rows};
}

test('v8 split defaults: TESTNET adopts optimal package ([1,2,3,6]·16h/4h·20%/0.4%·D2·SM3.5·FL60·crime=block) while LIVE stays 100% on proven defaults ([2,2,4,6]·24h/8h·30%/0.5%·D3·SM0·FL75·S1.4x·crime=observe)', () => {
 assert.deepEqual([...TRADER_LADDER.steps], [1, 2, 3, 6]);
 assert.equal(TRADER_LADDER.totalUnits, 12);
 assert.equal(TRADER_LADDER.maxHoldMin, 960);
 assert.equal(TRADER_LADDER.fullStepMaxHoldMin, 240);
 assert.equal(TRADER_LADDER.fullStepFinalLineRoePct, 60);
 assert.deepEqual([...SCALP_LIVE_LADDER_STEPS], [2, 2, 4, 6]);
 assert.equal(SCALP_LIVE_SCORE_TIER_MULTS.S, 1.4);

 const tn = scalpExecConfig({});
 assert.deepEqual(tn.ladderSteps, [1, 2, 3, 6]);
 assert.equal(tn.ladderMaxHoldMin, 960);
 assert.equal(tn.ladderFullStepMaxHoldMin, 240);
 assert.equal(tn.emergencyStopRoePct, 75);
 assert.equal(tn.ladderFullStepFinalLineRoePct, 60);
 assert.equal(tn.ladderPartialPct, 20);
 assert.equal(tn.ladderTrailPct, 0.4);
 assert.equal(tn.ladderDelayMinStep, 2);
 assert.equal(tn.shortMinMovePct, 3.5);
 assert.equal(tn.crimeGuardMode, 'block');
 assert.equal(tn.crimeGuardMinScore, 75);

 const lv = scalpLiveExecConfig({SCALP_LIVE_MODE: 'LIVE', SCALP_LIVE_CONFIRM: SCALP_LIVE_CONFIRM_TOKEN});
 assert.deepEqual(lv.ladderSteps, [2, 2, 4, 6]);
 assert.equal(lv.ladderMaxHoldMin, 1440);
 assert.equal(lv.ladderFullStepMaxHoldMin, 480);
 assert.equal(lv.emergencyStopRoePct, 75);
 assert.equal(lv.ladderFullStepFinalLineRoePct, 75);
 assert.equal(lv.ladderPartialPct, 30);
 assert.equal(lv.ladderTrailPct, 0.5);
 assert.equal(lv.ladderDelayMinStep, 3);
 assert.equal(lv.shortMinMovePct, 0);
 assert.equal(lv.crimeGuardMode, 'observe');
 assert.equal(lv.scoreTierMults.S, 1.4);

 // Explicit opt-in overrides still work on both modes
 assert.equal(scalpExecConfig({SCALP_CRIME_GUARD: 'off'}).crimeGuardMode, 'off');
 assert.equal(scalpExecConfig({SCALP_LADDER_PARTIAL_PCT: '15'}).ladderPartialPct, 15, 'allows partialPct down to 10%');
 const lvOpt = scalpLiveExecConfig({
  SCALP_LIVE_MODE: 'LIVE', SCALP_LIVE_CONFIRM: SCALP_LIVE_CONFIRM_TOKEN,
  SCALP_LIVE_CRIME_GUARD: 'block', SCALP_LIVE_SHORT_MIN_MOVE_PCT: '3.5', SCALP_LIVE_FULL_STEP_FINAL_LINE_ROE_PCT: '60',
  SCALP_LIVE_LADDER_DELAY_MIN_STEP: '2', SCALP_LIVE_LADDER_MAX_HOLD_MIN: '960', SCALP_LIVE_LADDER_FULL_STEP_MAX_HOLD_MIN: '240',
 });
 assert.equal(lvOpt.crimeGuardMode, 'block');
 assert.equal(lvOpt.shortMinMovePct, 3.5);
 assert.equal(lvOpt.ladderFullStepFinalLineRoePct, 60);
 assert.equal(lvOpt.ladderDelayMinStep, 2);
 assert.equal(lvOpt.ladderMaxHoldMin, 960);
 assert.equal(lvOpt.ladderFullStepMaxHoldMin, 240);

 const sum = scalpLiveConfigSummary(lv, {SCALP_LIVE_MODE: 'LIVE', SCALP_LIVE_CONFIRM: SCALP_LIVE_CONFIRM_TOKEN});
 assert.equal(sum.fullStepFinalLineRoePct, 75);
 assert.equal(sum.shortMinMovePct, 0);
 assert.equal(sum.crimeGuardMode, 'observe');

 for (const code of ['SHORT_MOVE_TOO_SMALL', 'CRIME_PUMP_NO_SHORT', 'CRIME_TOP_NO_LONG', 'CRIME_GUARD_OBSERVE', 'CRIME_ADD_OBSERVE']) {
  assert.ok(reasonInfo(code, new ScalpExecutor({config: tn}).status().settings)?.label, code);
 }
});

test('SHORT_MOVE_TOO_SMALL skips confirmed SHORT < 3.5% on TESTNET by default, keeps LIVE default unchanged (0) unless explicitly enabled, keeps SHORT >= 3.5% and LONG < 3.5%', async () => {
 const base = {SCALP_MIN_MOVE_PCT: '2.5'};
 // 1) TESTNET default (3.5%): SHORT ~3.2% -> skipped SHORT_MOVE_TOO_SMALL
 {
  const {ex, v} = makeExec({side: 'SHORT', move: 2.4, live: false, env: base});
  await ex.scan(T0);
  assert.equal(ex.store.open.length, 0);
  assert.equal(v.calls.length, 0);
  assert.ok(ex.store.skips.some(s => s.reason === 'SHORT_MOVE_TOO_SMALL'), JSON.stringify(ex.store.skips));
 }
 // 2) LIVE default (0): SHORT ~3.2% still enters (LIVE unchanged)
 {
  const {ex} = makeExec({side: 'SHORT', move: 2.4, live: true, env: base});
  await ex.scan(T0);
  assert.equal(ex.store.open.length, 1, JSON.stringify(ex.store.skips));
 }
 // 3) LIVE explicit opt-in SCALP_LIVE_SHORT_MIN_MOVE_PCT=3.5 -> skips SHORT < 3.5%
 {
  const {ex, v} = makeExec({side: 'SHORT', move: 2.4, live: true, env: {...base, SCALP_LIVE_SHORT_MIN_MOVE_PCT: '3.5'}});
  await ex.scan(T0);
  assert.equal(ex.store.open.length, 0);
  assert.equal(v.calls.length, 0);
  assert.ok(ex.store.skips.some(s => s.reason === 'SHORT_MOVE_TOO_SMALL'));
 }
 // 4) TESTNET SHORT >= 3.5% -> enters normally
 {
  const {ex} = makeExec({side: 'SHORT', move: 6.0, live: false, env: base});
  await ex.scan(T0);
  assert.equal(ex.store.open.length, 1, JSON.stringify(ex.store.skips));
 }
 // 5) TESTNET LONG < 3.5% -> NOT affected by shortMinMovePct, enters normally
 {
  const {ex} = makeExec({side: 'LONG', move: 2.4, live: false, env: base});
  await ex.scan(T0);
  assert.equal(ex.store.open.length, 1, JSON.stringify(ex.store.skips));
 }
 // 6) TESTNET explicit override to 0 disables SHORT_MOVE_TOO_SMALL
 {
  const {ex} = makeExec({side: 'SHORT', move: 2.4, live: false, env: {...base, SCALP_SHORT_MIN_MOVE_PCT: '0'}});
  await ex.scan(T0);
  assert.equal(ex.store.open.length, 1, JSON.stringify(ex.store.skips));
 }
});

test('TESTNET fullStepFinalLineRoePct=60 & ladderDelayMinStep=2 vs LIVE unchanged (-75% & delayMinStep=3, even on open positions)', async () => {
 // 1) TESTNET step 1-3 keeps -75% EMERGENCY_ROE_STOP (stays open at -65% ROE)
 {
  const {ex, v, clock} = makeExec({side: 'LONG', move: 6, live: false});
  await ex.scan(T0);
  const p = ex.store.open[0];
  assert.equal(p.ladder.filled, 1);
  assert.equal(ex.status().positions[0].ladderView.finalLineRoePct, 75);
  p.ladder.retryAfterAt = clock.t + H;
  v.setMark(+(p.avg * (1 - 0.065)).toFixed(2));
  clock.t += 10_000;
  await ex.reconcile();
  assert.equal(ex.store.open.length, 1, 'step 1 stays open at -65% ROE');
  v.setMark(+(p.avg * (1 - 0.076)).toFixed(2));
  clock.t += 10_000;
  await ex.reconcile();
  assert.equal(ex.store.open.length, 0);
  assert.equal(ex.store.closed[0].closeReason, 'EMERGENCY_ROE_STOP');
 }

 // 2) TESTNET once step 4/4 fills, active final line becomes -60% ROE (ladderView + LADDER_FINAL_LINE)
 {
  const {ex, v, clock} = makeExec({side: 'LONG', move: 6, live: false});
  await ex.scan(T0);
  const p = ex.store.open[0];
  for (let i = 0; i < 3; i++) {
   v.setMark(+(p.ladder.lastFill * 0.969).toFixed(2));
   clock.t += 10_000;
   await ex.reconcile();
  }
  assert.equal(p.ladder.filled, 4);
  assert.equal(ex.status().positions[0].ladderView.finalLineRoePct, 60, 'TESTNET ladderView switches to 60% ROE once full');
  v.setMark(+(p.avg * (1 - 0.055)).toFixed(2));
  clock.t += 10_000;
  await ex.reconcile();
  assert.equal(ex.store.open.length, 1);
  v.setMark(+(p.avg * (1 - 0.061)).toFixed(2));
  clock.t += 10_000;
  await ex.reconcile();
  assert.equal(ex.store.open.length, 0);
  assert.equal(ex.store.closed[0].closeReason, 'LADDER_FINAL_LINE');
  assert.equal(ex.store.closed[0].closeMeta.limitPct, 60);
  assert.equal(ex.store.closed[0].closeMeta.step, 4);
 }

 // 3) TESTNET ladderDelayMinStep=2 delays step 2 on adverse 5m marubozu; LIVE stays delayMinStep=3 (does NOT delay step 2!)
 for (const live of [false, true]) {
  let injectAdverse = false;
  const baseRows = moveBars({move: 6, side: 'LONG'});
  const {ex, v, clock} = makeExec({
   side: 'LONG',
   move: 6,
   live,
   custom5m: () => injectAdverse
    ? [...baseRows.slice(0, -1), [clock.t - I, '96', '96.1', '93.0', '93.2', '5000', clock.t - 1, '466000']]
    : baseRows,
  });
  await ex.scan(T0);
  const p = ex.store.open[0];
  assert.equal(p.ladder.filled, 1);
  injectAdverse = true;
  v.setMark(+(p.avg * 0.969).toFixed(2));
  clock.t += 10_000;
  await ex.reconcile();
  if (!live) {
   assert.equal(p.ladder.filled, 1, 'TESTNET step 2 delayed by adverse marubozu (delayMinStep=2)');
   assert.equal(p.ladder.lastReason, 'LADDER_ADD_DELAYED');
  } else {
   assert.equal(p.ladder.filled, 2, 'LIVE step 2 NOT delayed (delayMinStep=3 unchanged)');
  }
 }
});

test('Crime Radar staleness check uses real CrimePumpRadar.status().lastScanAt: fresh <=30m hits, 31m stale and missing lastScanAt are ignored', async () => {
 const radar = new CrimePumpRadar({enabled: true, sendTelegram: false});
 const cand = {symbol: 'SOLUSDT', score: 85, topWarning: false, reasons: ['거래대금 급증']};
 radar.state.candidates = [cand];

 // 1) Missing lastScanAt (null / 0 before any scan) -> ignored (returns null)
 radar.state.lastScanAt = 0;
 const stMissing = radar.status();
 assert.equal(stMissing.lastScanAt, null, 'real CrimePumpRadar.status() returns lastScanAt: null when unset');
 assert.equal('scannedAt' in stMissing, false, 'status() has lastScanAt, not scannedAt');
 assert.equal(lookupCrimeRadarCandidate(stMissing, 'SOLUSDT', {now: T0}), null, 'missing lastScanAt must be ignored');
 assert.equal(lookupCrimeRadarCandidate({...stMissing, lastScanAt: undefined}, 'SOLUSDT', {now: T0}), null);

 // 2) 31 minutes stale -> ignored (returns null)
 radar.state.lastScanAt = T0 - 31 * 60_000;
 const stStale = radar.status();
 assert.equal(lookupCrimeRadarCandidate(stStale, 'SOLUSDT', {now: T0}), null, '31m stale scan must be ignored');

 // 3) Fresh (5 minutes ago) -> matched (both SOLUSDT and SOL-USDT)
 radar.state.lastScanAt = T0 - 5 * 60_000;
 const stFresh = radar.status();
 assert.equal(lookupCrimeRadarCandidate(stFresh, 'SOLUSDT', {now: T0})?.score, 85);
 assert.equal(lookupCrimeRadarCandidate(stFresh, 'SOL-USDT', {now: T0})?.score, 85);

 // 4) End-to-end with ScalpExecutor wired to real radar.status():
 //    - 31m stale -> TESTNET enters normally (NOT blocked), LIVE enters with ZERO observe event!
 //    - missing lastScanAt -> TESTNET enters normally, LIVE emits ZERO observe event!
 //    - fresh (5m) -> TESTNET blocks CRIME_PUMP_NO_SHORT, LIVE enters and emits CRIME_GUARD_OBSERVE!
 for (const [label, scanAt, expectHit] of [
  ['missing', 0, false],
  ['31m_stale', T0 - 31 * 60_000, false],
  ['5m_fresh', T0 - 5 * 60_000, true],
 ]) {
  radar.state.lastScanAt = scanAt;
  const crimeRadarOf = sym => lookupCrimeRadarCandidate(radar.status(), sym, {now: T0});
  const tn = makeExec({side: 'SHORT', live: false, crimeRadarOf});
  await tn.ex.scan(T0);
  assert.equal(tn.ex.store.open.length, expectHit ? 0 : 1, `TESTNET ${label}`);
  assert.equal(tn.ex.store.skips.some(s => s.reason === 'CRIME_PUMP_NO_SHORT'), expectHit, `TESTNET skip ${label}`);

  const lv = makeExec({side: 'SHORT', live: true, crimeRadarOf});
  await lv.ex.scan(T0);
  assert.equal(lv.ex.store.open.length, 1, `LIVE ${label} never blocks in observe mode`);
  assert.equal(lv.events.some(e => e.type === 'CRIME_GUARD_OBSERVE'), expectHit, `LIVE observe ${label}`);
 }
});

test('Crime Radar entry guard: TESTNET blocks (CRIME_PUMP_NO_SHORT / CRIME_TOP_NO_LONG), LIVE observes without blocking unless set to block', async () => {
 // 1) TESTNET SHORT + Crime Radar score=82, topWarning=false -> blocked CRIME_PUMP_NO_SHORT
 {
  const {ex, v} = makeExec({
   side: 'SHORT',
   live: false,
   crimeRadarOf: () => ({symbol: 'SOLUSDT', score: 82, topWarning: false, reasons: ['거래대금 급증']}),
  });
  await ex.scan(T0);
  assert.equal(ex.store.open.length, 0);
  assert.equal(v.calls.length, 0);
  assert.ok(ex.store.skips.some(s => s.reason === 'CRIME_PUMP_NO_SHORT'), JSON.stringify(ex.store.skips));
 }

 // 2) TESTNET SHORT + Crime Radar topWarning=true -> NOT blocked (topWarning is favorable for SHORT)
 {
  const {ex} = makeExec({
   side: 'SHORT',
   live: false,
   crimeRadarOf: () => ({symbol: 'SOLUSDT', score: 85, topWarning: true, reasons: ['고점 경고']}),
  });
  await ex.scan(T0);
  assert.equal(ex.store.open.length, 1, JSON.stringify(ex.store.skips));
 }

 // 3) TESTNET LONG + Crime Radar topWarning=true -> blocked CRIME_TOP_NO_LONG
 {
  const {ex, v} = makeExec({
   side: 'LONG',
   live: false,
   crimeRadarOf: () => ({symbol: 'SOLUSDT', score: 68, topWarning: true, reasons: ['세력 물량 출회']}),
  });
  await ex.scan(T0);
  assert.equal(ex.store.open.length, 0);
  assert.equal(v.calls.length, 0);
  assert.ok(ex.store.skips.some(s => s.reason === 'CRIME_TOP_NO_LONG'), JSON.stringify(ex.store.skips));
 }

 // 4) LIVE default (observe): logs CRIME_GUARD_OBSERVE and STILL enters!
 {
  const {ex, events} = makeExec({
   side: 'SHORT',
   live: true,
   crimeRadarOf: () => ({symbol: 'SOLUSDT', score: 84, topWarning: false, reasons: ['거래대금 급증']}),
  });
  await ex.scan(T0);
  assert.equal(ex.store.open.length, 1, 'LIVE observe mode does not block entry');
  const obs = events.find(e => e.type === 'CRIME_GUARD_OBSERVE');
  assert.ok(obs, 'CRIME_GUARD_OBSERVE event emitted');
  assert.equal(obs.reason, 'CRIME_PUMP_NO_SHORT');
  assert.equal(obs.score, 84);
 }

 // 5) LIVE explicit SCALP_LIVE_CRIME_GUARD=block -> blocks entry just like TESTNET
 {
  const {ex, v} = makeExec({
   side: 'SHORT',
   live: true,
   env: {SCALP_LIVE_CRIME_GUARD: 'block'},
   crimeRadarOf: () => ({symbol: 'SOLUSDT', score: 84, topWarning: false}),
  });
  await ex.scan(T0);
  assert.equal(ex.store.open.length, 0);
  assert.equal(v.calls.length, 0);
  assert.ok(ex.store.skips.some(s => s.reason === 'CRIME_PUMP_NO_SHORT'));
 }

 // 6) Fail-open when crimeRadarOf throws
 {
  const {ex} = makeExec({
   side: 'SHORT',
   live: false,
   crimeRadarOf: () => { throw new Error('CACHE_READ_FAIL'); },
  });
  await ex.scan(T0);
  assert.equal(ex.store.open.length, 1);
 }
});

test('Crime Radar & Catalyst step 3-4 add guard: TESTNET defers 60s on step 3-4 (never step 2 or stops), LIVE observes once per step without blocking', async () => {
 // 1) TESTNET SHORT: crime hits -> step 2 STILL fills, step 3 deferred 60s with CRIME_PUMP_NO_SHORT, emergency stop STILL fires
 {
  let crimeHit = null;
  const {ex, v, clock} = makeExec({
   side: 'SHORT',
   live: false,
   crimeRadarOf: () => crimeHit,
  });
  await ex.scan(T0);
  const p = ex.store.open[0];
  assert.equal(p.ladder.filled, 1);

  // Activate Crime Radar pump alert before step 2 -> step 2 is NOT blocked (guard is for step 3-4 only)
  crimeHit = {symbol: 'SOLUSDT', score: 86, topWarning: false, reasons: ['급등 세력']};
  v.setMark(+(p.ladder.lastFill * 1.031).toFixed(2));
  clock.t += 10_000;
  await ex.reconcile();
  assert.equal(p.ladder.filled, 2, 'step 2 must not be blocked by deep-add crime guard');

  // Step 3 trigger -> deferred 60s with CRIME_PUMP_NO_SHORT
  v.setMark(+(p.ladder.lastFill * 1.031).toFixed(2));
  clock.t += 10_000;
  await ex.reconcile();
  assert.equal(p.ladder.filled, 2, 'step 3 deferred by Crime Radar');
  assert.equal(p.ladder.lastReason, 'CRIME_PUMP_NO_SHORT');
  assert.equal(p.ladder.retryAfterAt, clock.t + 60_000);

  // Emergency stop STILL executes even while Crime Radar is active
  v.setMark(+(p.avg * 1.08).toFixed(2));
  clock.t += 10_000;
  await ex.reconcile();
  assert.equal(ex.store.open.length, 0, 'emergency stop must never be blocked by crime guard');
  assert.equal(ex.store.closed[0].closeReason, 'EMERGENCY_ROE_STOP');
 }

 // 2) TESTNET SHORT: Catalyst BULLISH news also defers step 3 add by 60s
 {
  let catKind = 'NEUTRAL';
  const {ex, v, clock} = makeExec({
   side: 'SHORT',
   live: false,
   checkCatalyst: async () => ({checked: true, kind: catKind, headlines: [{title: 'Upbit listing'}]}),
  });
  await ex.scan(T0);
  const p = ex.store.open[0];
  v.setMark(+(p.ladder.lastFill * 1.031).toFixed(2));
  clock.t += 10_000;
  await ex.reconcile();
  assert.equal(p.ladder.filled, 2);

  catKind = 'BULLISH';
  v.setMark(+(p.ladder.lastFill * 1.031).toFixed(2));
  clock.t += 16 * 60_000;
  await ex.reconcile();
  assert.equal(p.ladder.filled, 2);
  assert.equal(p.ladder.lastReason, 'CATALYST_BULLISH_NO_SHORT');
  assert.equal(p.ladder.retryAfterAt, clock.t + 60_000);
 }

 // 3) LIVE default (observe): logs CRIME_ADD_OBSERVE once for step 3 and STILL fills step 3
 {
  let crimeHit = null;
  const {ex, v, events, clock} = makeExec({
   side: 'SHORT',
   live: true,
   crimeRadarOf: () => crimeHit,
  });
  await ex.scan(T0);
  const p = ex.store.open[0];
  v.setMark(+(p.ladder.lastFill * 1.031).toFixed(2));
  clock.t += 10_000;
  await ex.reconcile();
  assert.equal(p.ladder.filled, 2);

  crimeHit = {symbol: 'SOLUSDT', score: 88, topWarning: false, reasons: ['OI 급증']};
  v.setMark(+(p.ladder.lastFill * 1.031).toFixed(2));
  clock.t += 10_000;
  await ex.reconcile();
  assert.equal(p.ladder.filled, 3, 'LIVE observe mode does not block step 3 add');
  const obs = events.filter(e => e.type === 'CRIME_ADD_OBSERVE');
  assert.equal(obs.length, 1);
  assert.equal(obs[0].step, 3);
  assert.equal(obs[0].reason, 'CRIME_PUMP_NO_SHORT');
 }
});
