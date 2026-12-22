import test from 'node:test';
import assert from 'node:assert/strict';
import {ScalpExecutor, scalpLiveExecConfig, SCALP_LIVE_CONFIRM_TOKEN} from '../scalp_executor.mjs';
import {DailyBacktestScheduler, isShortMoveConfirmedBelow, isShortMoveMissing} from '../daily_backtest.mjs';

const I = 300_000;
const BUCKET = Math.floor(Date.parse('2026-12-08T03:00:00Z') / I);
const T0 = BUCKET * I + 5000;

function crash({move = 6, volume = 10, lastOpen = (BUCKET - 1) * I, wick = 0.8} = {}) {
 const rows = [];
 let p = 100;
 const push = (o, h, l, c, v) => rows.push([0, o, h, l, c, v]);
 for (let i = 0; i < 50; i++) {
  const o = p, c = p + (i % 2 ? 0.05 : -0.05);
  push(o, Math.max(o, c) + 0.1, Math.min(o, c) - 0.1, c, 100);
  p = c;
 }
 for (let i = 0; i < 4; i++) {
  const o = p, c = p - move / 4;
  push(o, o + 0.05, c - 0.1, c, 100 * volume * (i === 3 ? 1 : 0.5));
  p = c;
 }
 push(p, p + 0.15, p - wick, p + 0.1, 80 * volume);
 return rows.map((r, i) => {
  const t = lastOpen - (rows.length - 1 - i) * I;
  return [t, ...r.slice(1, 6).map(String), t + I - 1, String(r[5] * r[4])];
 });
}

const ENTRY = Number(crash().at(-1)[4]);
const PX = +(ENTRY + 0.02).toFixed(2);
const SOL = {symbol: 'SOLUSDT', venueSymbol: 'SOL-USDT', tickSize: '0.01', quantityStep: '0.01', minQuantityBase: '0.01', minNotionalUSDT: 2, tradable: true};

function makeVenue(startMark = PX) {
 const st = {mark: startMark, posQty: 0, posAvg: 0, orders: new Map(), closed: []};
 let seq = 1;
 const addOrder = (p, extra = {}) => {
  const o = {orderId: String(seq++), ...p, status: 'NEW', ...extra};
  st.orders.set(o.orderId, o);
  return o;
 };
 const client = {
  mode: 'LIVE',
  positionMode: async () => ({dualSidePosition: false}),
  marginType: async () => ({marginType: 'CROSSED'}),
  setMarginType: async () => ({}),
  leverage: async () => ({maxLongLeverage: 20, maxShortLeverage: 20, availableLongVol: 1e6, availableShortVol: 1e6}),
  setLeverage: async (s, side, l) => ({leverage: l}),
  positions: async () => st.posQty > 0 ? [{symbol: 'SOL-USDT', positionSide: 'BOTH', positionAmt: String(st.posQty), avgPrice: String(st.posAvg), markPrice: String(st.mark)}] : [],
  openOrders: async () => ({orders: [...st.orders.values()].filter(o => o.status === 'NEW')}),
  getOrder: async (s, {orderId, clientOrderId}) => ({order: [...st.orders.values()].find(o => orderId ? o.orderId === orderId : o.clientOrderId === clientOrderId) ?? null}),
  cancelOrder: async (s, oid) => { const o = st.orders.get(oid); if (o && o.status === 'NEW') o.status = 'CANCELED'; return {}; },
  placeOrder: async (p, {beforeSend} = {}) => {
   const reason = beforeSend?.();
   if (reason) throw Object.assign(Error(reason), {code: 'ENTRY_NOT_SENT', reason});
   if (p.type === 'STOP_MARKET' || p.type === 'TAKE_PROFIT' || p.type === 'TAKE_PROFIT_MARKET') {
    return {order: addOrder(p)};
   }
   const qty = Number(p.quantity) || 0;
   if (p.reduceOnly === 'true' || p.side === 'SELL') {
    st.closed.push({qty, price: st.mark, type: p.type});
    st.posQty = Math.max(0, +(st.posQty - qty).toFixed(8));
    return {order: addOrder(p, {status: 'FILLED', executedQty: String(qty), avgPrice: String(st.mark)})};
   }
   const fillPx = st.mark;
   st.posAvg = st.posQty > 0 ? (st.posAvg * st.posQty + fillPx * qty) / (st.posQty + qty) : fillPx;
   st.posQty = +(st.posQty + qty).toFixed(8);
   return {order: addOrder(p, {status: 'FILLED', executedQty: String(qty), avgPrice: String(fillPx)})};
  },
 };
 return {st, client};
}

function makeLiveExec({v, bookOf, now = () => T0, env = {}, priceOf = null} = {}) {
 const config = scalpLiveExecConfig({
  SCALP_LIVE_MODE: 'LIVE',
  SCALP_LIVE_CONFIRM: SCALP_LIVE_CONFIRM_TOKEN,
  SCALP_MIN_SCORE: '0',
  SCALP_TREND_MODE: 'off',
  SCALP_ZONE_SIGNALS: 'off',
  SCALP_BTC_GUARD: 'off',
  SCALP_MAKER_ENTRY: 'off',
  SCALP_LIVE_MAX_SPREAD_PCT: '0.25',
  ...env,
 });
 const ex = new ScalpExecutor({
  config,
  client: v.client,
  contracts: async () => new Map([['SOLUSDT', SOL]]),
  tickers: async () => [{symbol: 'SOL-USDT', lastPrice: String(v.st.mark), quoteVolume: '50000000'}],
  tickersFresh: async () => [{symbol: 'SOL-USDT', lastPrice: String(v.st.mark), quoteVolume: '50000000'}],
  candles: async () => crash(),
  priceOf: priceOf ?? (async () => v.st.mark),
  markOf: async () => v.st.mark,
  bookOf,
  balance: async () => ({equity: 2000, available: 1600}),
  now,
 });
 ex.arm();
 return ex;
}

test('entry book guard: retries once on failure/invalid book, succeeds on retry, blocks with BOOK_UNAVAILABLE when retry fails', async () => {
 // 1. First read invalid (ask < bid), second read valid within spread -> enters cleanly
 {
  const v = makeVenue(PX);
  let calls = 0;
  const ex = makeLiveExec({
   v,
   bookOf: async () => {
    calls++;
    return calls === 1 ? {ok: true, bid: PX + 1, ask: PX} : {ok: true, bid: PX - 0.01, ask: PX + 0.01};
   },
  });
  await ex.scanDue();
  assert.equal(calls, 2, 'should retry once on invalid book');
  assert.equal(ex.store.open.length, 1, 'entry should succeed after valid retry');
 }

 // 2. Both reads fail (null / NaN) -> skipped as BOOK_UNAVAILABLE (distinct from SPREAD_TOO_WIDE)
 {
  const v = makeVenue(PX);
  let calls = 0;
  const ex = makeLiveExec({
   v,
   bookOf: async () => {
    calls++;
    return calls === 1 ? null : {ok: true, bid: NaN, ask: PX};
   },
  });
  await ex.scanDue();
  assert.equal(calls, 2, 'should retry once before failing closed');
  assert.equal(ex.store.open.length, 0);
  assert.ok(ex.store.skips.some(e => e.reason === 'BOOK_UNAVAILABLE'), 'must record BOOK_UNAVAILABLE');
  assert.ok(!ex.store.skips.some(e => e.reason === 'SPREAD_TOO_WIDE'), 'must not mislabel as SPREAD_TOO_WIDE');
 }

 // 3. Retry returns valid book with wide spread -> skipped as SPREAD_TOO_WIDE
 {
  const v = makeVenue(PX);
  let calls = 0;
  const ex = makeLiveExec({
   v,
   bookOf: async () => {
    calls++;
    return calls === 1 ? {ok: false, bid: 0, ask: 0} : {ok: true, bid: PX * 0.995, ask: PX * 1.005};
   },
  });
  await ex.scanDue();
  assert.equal(calls, 2);
  assert.equal(ex.store.open.length, 0);
  assert.ok(ex.store.skips.some(e => e.reason === 'SPREAD_TOO_WIDE'));
 }

 // 4. LIVE mode with missing bookOf (null) -> fail-closed BOOK_UNAVAILABLE
 {
  const v = makeVenue(PX);
  const ex = makeLiveExec({v, bookOf: null});
  await ex.scanDue();
  assert.equal(ex.store.open.length, 0);
  assert.ok(ex.store.skips.some(e => e.reason === 'BOOK_UNAVAILABLE'));
 }
});

test('ladder add book guard defers 60s on BOOK_UNAVAILABLE while stop/emergency close still executes without book', async () => {
 const v = makeVenue(PX);
 let clock = T0;
 let bookFn = async () => ({ok: true, bid: PX - 0.01, ask: PX + 0.01});
 const ex = makeLiveExec({v, bookOf: (...a) => bookFn(...a), now: () => clock});

 // Open initial step 1
 await ex.scanDue();
 assert.equal(ex.store.open.length, 1);
 const p = ex.store.open[0];
 assert.equal(p.ladder.filled, 1);

 // Move price down past step 2 trigger, with failing bookOf -> add deferred 60s with BOOK_UNAVAILABLE
 const step2Px = p.ladder.levels?.[1]?.price ?? p.avg * 0.96;
 v.st.mark = step2Px * 0.999;
 let addBookCalls = 0;
 bookFn = async () => { addBookCalls++; return null; };
 clock += 10_000;
 await ex.reconcile();
 assert.equal(addBookCalls, 2, 'add should retry book read once');
 assert.equal(p.ladder.filled, 1, 'add must not execute when book is unavailable');
 assert.equal(p.ladder.lastReason, 'BOOK_UNAVAILABLE');
 assert.equal(p.ladder.retryAfterAt, clock + 60_000);

 // After 60s, book recovers on retry -> add executes
 clock += 61_000;
 let recoverCalls = 0;
 bookFn = async () => {
  recoverCalls++;
  return recoverCalls === 1 ? {bid: 0, ask: 0} : {bid: v.st.mark * 0.9995, ask: v.st.mark * 1.0005};
 };
 await ex.reconcile();
 assert.equal(recoverCalls, 2);
 assert.equal(p.ladder.filled, 2, 'add should execute once retry yields valid book');

 // Now break bookOf completely and crash price past emergency stop -> close MUST still execute!
 bookFn = async () => { throw new Error('BOOK_DOWN'); };
 v.st.mark = p.avg * 0.50;
 clock += 10_000;
 await ex.reconcile();
 assert.equal(ex.store.open.length, 0, 'emergency stop / close must still execute even when bookOf throws');
 assert.equal(ex.store.closed.length, 1);
 assert.ok(v.st.closed.length >= 1, 'venue close order must be placed');
});

test('short 3.5% movePct filter helpers distinguish null, 3.49, 3.50, and LONG', () => {
 const cases = [
  {s: {direction: 'SHORT', movePct: null}, below: false, missing: true},
  {s: {direction: 'SHORT', movePct: undefined}, below: false, missing: true},
  {s: {direction: 'SHORT', movePct: ''}, below: false, missing: true},
  {s: {direction: 'SHORT', movePct: 3.49}, below: true, missing: false},
  {s: {direction: 'SHORT', movePct: 3.50}, below: false, missing: false},
  {s: {direction: 'SHORT', movePct: 4.20}, below: false, missing: false},
  {s: {direction: 'LONG', movePct: null}, below: false, missing: false},
  {s: {direction: 'LONG', movePct: 3.49}, below: false, missing: false},
  {s: {direction: 'LONG', movePct: 3.50}, below: false, missing: false},
 ];
 for (const {s, below, missing} of cases) {
  assert.equal(isShortMoveConfirmedBelow(s, 3.5), below, `below: ${JSON.stringify(s)}`);
  assert.equal(isShortMoveMissing(s), missing, `missing: ${JSON.stringify(s)}`);
 }
});

test('DailyBacktestScheduler separates ① current, ② confirmed <3.5% short, ③ missing movePct short, ④ both, and counts missing shorts', async () => {
 const now = Date.UTC(2026, 11, 8, 12, 0, 0);
 const H = 3600_000;
 const M5 = 5 * 60_000;
 const mkSig = (hoursAgo, symbol, direction, movePct) => ({
  kind: 'MOVE_REVERSAL',
  venue: 'TESTNET',
  at: now - hoursAgo * H,
  symbol,
  venueSymbol: symbol.replace(/USDT$/, '-USDT'),
  direction,
  plan: {entry: 100, netRR: 1.5, leverage: 10},
  candle: {close: 100},
  score: {score: 85, oiBonus: 50},
  withTrend: true,
  evidence: movePct === undefined ? {close: 100} : {close: 100, movePct},
 });
 // 1) SHORT movePct=3.49 (confirmed <3.5%), 2) SHORT movePct=null (missing), 3) SHORT movePct=3.50 (kept), 4) LONG movePct=3.49 (kept)
 const signals = [
  mkSig(30, 'AAAUSDT', 'SHORT', 3.49),
  mkSig(24, 'BBBUSDT', 'SHORT', null),
  mkSig(18, 'CCCUSDT', 'SHORT', 3.50),
  mkSig(12, 'DDDUSDT', 'LONG', 3.49),
 ];
 const fetchBars = async (symbol, startMs, endMs) => {
  const rows = [];
  const tStart = Math.floor(startMs / M5) * M5;
  const sig = signals.find(s => s.symbol === symbol);
  for (let t = tStart; t <= endMs; t += M5) {
   const after = sig && t > sig.at;
   const px = !after ? 100 : sig.direction === 'SHORT' ? 97 : 103;
   rows.push([t, '100', String(Math.max(100, px)), String(Math.min(100, px)), String(px), '1000', t + M5 - 1, '100000']);
  }
  return rows;
 };
 const sched = new DailyBacktestScheduler({
  directory: null,
  fetchBars,
  sendText: async () => {},
  now: () => now,
  sleep: async () => {},
 });
 const rep = await sched.runNow({notify: false, signals});
 const byKey = Object.fromEntries(rep.alternatives.map(a => [a.key, a]));

 assert.deepEqual(rep.shortMoveStats.d14, {totalShorts: 3, below35Shorts: 1, missingMoveShorts: 1});
 assert.deepEqual(rep.shortMoveStats.all, {totalShorts: 3, below35Shorts: 1, missingMoveShorts: 1});

 // ① current: all 4 trades
 assert.equal(rep.current.trades, 4);
 // ② confirmed <3.5% short excluded only (3.49 dropped; null, 3.50, LONG kept -> 3 trades)
 assert.equal(byKey.shortMinMove35Confirmed.trades, 3);
 // ③ missing movePct short excluded only (null dropped; 3.49, 3.50, LONG kept -> 3 trades)
 assert.equal(byKey.shortMissingMoveOnly.trades, 3);
 // ④ both excluded (3.49 and null dropped; 3.50 and LONG kept -> 2 trades)
 assert.equal(byKey.shortMinMove35.trades, 2);

 for (const key of ['shortMinMove35Confirmed', 'shortMissingMoveOnly', 'shortMinMove35']) {
  assert.ok(Number.isFinite(byKey[key].maxLossUSD));
  assert.ok(Number.isFinite(byKey[key].maxDrawdownUSD));
  assert.ok(Number.isFinite(byKey[key].netUSD));
 }
});

test('price read timeout: the spread check book mid stands in; no fresh book still skips', async () => {
 // 1. priceOf gives nothing (timed out) but the spread check reads a fresh book -> enters at that mid
 {
  const v = makeVenue(PX);
  const ex = makeLiveExec({v, priceOf: async () => null, bookOf: async () => ({ok: true, bid: PX - 0.01, ask: PX + 0.01})});
  await ex.scanDue();
  assert.equal(ex.store.open.length, 1, 'entry should go ahead on the book mid');
  assert.ok(!ex.store.skips.some(e => e.reason === 'PRICE_UNAVAILABLE'));
  const rec = (ex.signalsMem || []).find(e => e.symbol === 'SOLUSDT' && e.plan);
  assert.ok(rec, 'signal record with plan'); assert.equal(rec.plan.priceSource, 'BOOK_MID');
 }
 // 2. priceOf gives nothing and no valid book -> still skipped (BOOK_UNAVAILABLE first), no order
 {
  const v = makeVenue(PX);
  const ex = makeLiveExec({v, priceOf: async () => null, bookOf: async () => null});
  await ex.scanDue();
  assert.equal(ex.store.open.length, 0);
  assert.ok(ex.store.skips.some(e => e.reason === 'BOOK_UNAVAILABLE'));
 }
 // 3. priceOf works -> priceSource not set (unchanged path)
 {
  const v = makeVenue(PX);
  const ex = makeLiveExec({v, bookOf: async () => ({ok: true, bid: PX - 0.01, ask: PX + 0.01})});
  await ex.scanDue();
  assert.equal(ex.store.open.length, 1);
  const rec = (ex.signalsMem || []).find(e => e.symbol === 'SOLUSDT' && e.plan);
  assert.ok(rec, 'signal record with plan'); assert.equal(rec.plan.priceSource, undefined);
 }
});
