// Gate Phase 1A lightweight in-memory summary observation verification suite.
// Covers:
//  - Static isolation (zero fs/order/env/network calls) & reports_push SECRET key safety
//  - monitorEventLoopDelay resolution subtraction, reset-per-report, runId & observedFromAt
//  - Per-symbol >15s gaps with restart-span separation, same-1ms ratio, split markAt/lastAt (A02), reject breakdown
//  - Signal/order/expiration separation (A04 cross-symbol, -1/0/+1ms, closed vs expired denominators, preAudit)
//  - ATR 4 verification levels, scanner vs 5m source, A08 all 12 5m slots, A09 exact float boundary,
//    and truly non-mutating KlineCache.inspectClosed() quarantine check
//  - Observer exception isolation, checkpoint digest linking, and 161-step OFF/ON/FAULT/RESTART 0-diff invariance across all 10 books.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ReversalPaper, REVERSAL_FILE} from '../gate_reversal_paper.mjs';
import {ARMS} from '../gate_reversal_engine.mjs';
import {
  ReversalAudit,
  ATR_CALC_VERSION,
  inspectAtrObservation,
} from '../gate_reversal_audit.mjs';
import {KlineCache} from '../kline_stream.mjs';

const T = Date.parse('2026-12-29T06:00:00Z');
const S = 1000, M = 60 * S, B = 5 * M, H = 60 * M;

function signal(symbol = 'ETHUSDT', stamp = T, patch = {}) {
  return {
    at: stamp + 2 * S,
    barAt: stamp,
    symbol,
    direction: 'LONG',
    kind: 'MOVE_REVERSAL',
    reason: 'PAPER_ONLY',
    trend4h: 'range',
    btcTrend4h: 'range',
    score: {score: 80},
    candle: {close: 100},
    atr: 0.5,
    signalAtr1hPct: 4.0,
    universe: {rank: 20},
    ...patch,
  };
}

const quote = (at, last = 100, mark = last, extra = {}) => ({at, lastAt: at, markAt: at, last, mark, ...extra});

function canonicalBooks(paper) {
  const st = paper.status();
  const out = {};
  for (const id of Object.keys(ARMS)) {
    const b = st.books[id];
    out[id] = {
      net: b.net, fees: b.fees, funding: b.funding, impact: b.impact,
      admitted: b.admitted, expired: b.expired, trades: b.trades, wins: b.wins, losses: b.losses,
      rejects: b.rejects, open: b.open, pending: b.pending,
    };
  }
  return JSON.stringify({version: st.version, asOf: st.asOf, accepted: st.accepted, expired: st.expired, quotes: st.quotes, books: out});
}

test('isolation: gate_reversal_audit.mjs has zero fs, order, account, env, telegram or network calls and passes reports_push key check', () => {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const src = fs.readFileSync(path.join(root, 'gate_reversal_audit.mjs'), 'utf8');
  assert.doesNotMatch(src, /node:fs|from ['"]fs['"]|writeFile|appendFile|placeOrder|cancelOrder|GateTradeClient|API_KEY|process\.env|setLeverage|sendTradeTelegram|axios|fetch\(/);

  // Verify reports_push.mjs SECRET regex never matches any key in populated ReversalAudit.status()
  const SECRET = /(api[_-]?key|secret|token|password|passphrase|signature)/i;
  const audit = new ReversalAudit({runId: 'run-secret-check', observedFromAt: T, eventLoopMonitor: false});
  audit.onTickSkipped({reason: 'UPDATING'});
  audit.onCheckpointCommit({digest: 'abc123', asOf: T, persistedAt: T, pendingCount: 1, openCount: 2, unresolvedCount: 1, mode: 'FLUSH'});
  const st = audit.status({
    stream: {state: 'OPEN', subscribed: 3, opens: 1, reconnects: 0, pushes: 10, updates: 10, badFrames: 0, subErrors: 0},
  });
  const json = JSON.stringify({gateReversalAudit: st});
  for (const m of json.matchAll(/"([^"]+)":/g)) {
    assert.equal(SECRET.test(m[1]), false, `forbidden reports_push key found: ${m[1]}`);
  }
  assert.equal(st.mode, 'summary');
  assert.equal(st.runId, 'run-secret-check');
  assert.equal(st.observedFromAt, T);
  audit.stop();
});

test('event-loop delay subtracts resolutionMs, returns null when empty, and resets ONLY when resetEventLoop=true', () => {
  let resetCalls = 0, disableCalls = 0;
  const fakeHistogram = {
    count: 50,
    percentile: p => (p === 50 ? 20.4e6 : p === 95 ? 25.5e6 : 42.25e6),
    max: 68.75e6,
    reset() { resetCalls++; this.count = 0; },
    disable() { disableCalls++; },
  };
  let clk = T;
  const audit = new ReversalAudit({
    runId: 'run-el',
    observedFromAt: T,
    now: () => clk,
    eventLoopMonitor: fakeHistogram,
    eventLoopResolutionMs: 20,
  });

  // Read-only peek (e.g. GET /api/shadow/gate/reversal-audit) must NOT reset histogram
  const peek = audit.status({resetEventLoop: false});
  assert.equal(resetCalls, 0);
  assert.equal(peek.eventLoop.resolutionMs, 20);
  assert.equal(peek.eventLoop.samples, 50);
  assert.equal(peek.eventLoop.p50Ms, 0.4);
  assert.equal(peek.eventLoop.p95Ms, 5.5);
  assert.equal(peek.eventLoop.p99Ms, 22.25);
  assert.equal(peek.eventLoop.maxMs, 48.75);

  // Report upload passes resetEventLoop=true -> returns current window and resets for next report
  clk = T + 15 * M;
  const rep = audit.status({resetEventLoop: true});
  assert.equal(resetCalls, 1);
  assert.equal(rep.eventLoop.p95Ms, 5.5);

  // Next peek right after reset has samples=0 and null percentiles (never negative / bogus min)
  const after = audit.status({resetEventLoop: false});
  assert.equal(after.eventLoop.samples, 0);
  assert.equal(after.eventLoop.p50Ms, null);
  assert.equal(after.eventLoop.p95Ms, null);
  assert.equal(after.eventLoop.p99Ms, null);
  assert.equal(after.eventLoop.maxMs, null);
  assert.equal(after.eventLoop.lastResetAt, T + 15 * M);

  audit.stop();
  assert.equal(disableCalls, 1);
});

test('per-symbol >15s gaps separate restart spans from steady-state, track same-1ms ratio, split markAt/lastAt (A02), and reject reasons', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1a-sym-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));

  // Create pre-restart position on OLDUSDT with last tick at T + 10s
  const before = new ReversalPaper({directory: dir});
  before.tick({now: T - B, fx: 1500});
  before.tick({now: T + 4 * S, fx: 1500, signals: [signal('OLDUSDT', T)]});
  before.onQuote('OLDUSDT', quote(T + 10 * S, 100), T + 10 * S);
  before.flush();
  await before.saved();

  // Restart 4 minutes later with Phase 1A audit attached
  const restartAt = T + 4 * M;
  const audit = new ReversalAudit({runId: 'run-restart', observedFromAt: restartAt, eventLoopMonitor: false});
  const after = new ReversalPaper({directory: dir, audit});

  // 1st quote on OLDUSDT after restart (230s gap across restart) -> counted ONLY in afterRestart, NOT steady-state!
  after.onQuote('OLDUSDT', quote(restartAt, 100), restartAt);
  // Steady-state exact 15,000ms -> NOT >15s; 15,001ms -> steady-state >15s!
  after.onQuote('OLDUSDT', quote(restartAt + 15_000, 100), restartAt + 15_000);
  after.onQuote('OLDUSDT', quote(restartAt + 30_001, 100), restartAt + 30_001);
  // Same-1ms pileup (duplicateTicks) -> counted in sameMsTicks & rejectsByReason.DUPLICATE_OR_OLD_TICK
  after.onQuote('OLDUSDT', quote(restartAt + 30_001, 100), restartAt + 30_001);
  // Split markAt !== lastAt (A02 diagnostic) accepted when both fresh and > prev
  after.onQuote('OLDUSDT', {at: restartAt + 35_000, lastAt: restartAt + 35_000, markAt: restartAt + 34_000, last: 100, mark: 100}, restartAt + 35_000);
  // Stale quote rejected with exact reason STALE_AT
  after.onQuote('OLDUSDT', quote(restartAt + 36_000, 100), restartAt + 42_000);
  // Invalid mark rejected with INVALID_MARK
  after.onQuote('OLDUSDT', {at: restartAt + 43_000, lastAt: restartAt + 43_000, markAt: restartAt + 43_000, last: 100, mark: null}, restartAt + 43_000);

  // Close OLDUSDT cleanly after restart -> must STILL be UNKNOWN / CONFIRMED_GAP with preAudit, NEVER COMPLETE
  after.onQuote('OLDUSDT', quote(restartAt + 44_000, 104), restartAt + 44_000);
  after.onQuote('OLDUSDT', quote(restartAt + 45_000, 103), restartAt + 45_000);
  after.onQuote('OLDUSDT', quote(restartAt + 47_000, 103), restartAt + 47_000);

  const st = audit.status();
  const oldRow = st.bySymbol.find(r => r.symbol === 'OLDUSDT');
  assert.ok(oldRow);
  assert.equal(oldRow.afterRestartGapsOver15s, 1);
  assert.equal(oldRow.afterRestartMaxGapMs, restartAt - (T + 10 * S));
  assert.equal(oldRow.gapsOver15s, 1); // only the 15,001ms steady-state gap!
  assert.equal(oldRow.gapsExact15s, 1); // exact 15,000ms tracked separately
  assert.equal(oldRow.maxGapMs, 15_001);
  assert.equal(oldRow.sameMsTicks, 1);
  assert.equal(oldRow.splitMarkLastTicks, 1);

  assert.equal(st.quotes.sameMsTicks, 1);
  assert.ok(st.quotes.sameMsRatioPct > 0);
  assert.equal(st.quotes.splitMarkLastTicks, 1);
  assert.equal(st.quotes.rejectsByReason.DUPLICATE_OR_OLD_TICK, 1);
  assert.equal(st.quotes.rejectsByReason.STALE_AT, 1);
  assert.equal(st.quotes.rejectsByReason.INVALID_MARK, 1);

  // Pre-1A existing position NEVER retroactively classified COMPLETE
  assert.ok(st.denominators.preAuditAttached.open >= 1);
  assert.equal(st.denominators.closed.complete, 0);
  assert.ok(st.denominators.closed.confirmedGapOverlapUnknown >= 1 || st.denominators.closed.unknown >= 1);
  audit.stop();
});

test('signal/order/expiration separation: secondary duplicate, A04 cross-symbol expiry, -1/0/+1ms boundaries, and closed vs expired denominators', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1a-p2-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const audit = new ReversalAudit({runId: 'run-p2', observedFromAt: T - B, eventLoopMonitor: false});
  const paper = new ReversalPaper({directory: dir, audit});

  // 1. Secondary candidate with same signalKey -> seenDuplicates++ without overwriting 1st decision
  paper.tick({now: T - B, fx: 1500});
  paper.tick({now: T + 4 * S, fx: 1500, signals: [signal('DUPUSDT', T, {score: {score: 70}}), signal('DUPUSDT', T, {at: T + 3 * S, score: {score: 88}})]});
  assert.equal(paper.status().accepted, 0);

  // 2. Clean post-1A trade on FIGHTUSDT with exact 15,000ms gap -> achieves COMPLETE in closed denominator
  paper.tick({now: T + B + 4 * S, fx: 1500, signals: [signal('FIGHTUSDT', T + B, {direction: 'SHORT'})]});
  paper.onQuote('FIGHTUSDT', quote(T + B + 10 * S, 100), T + B + 10 * S);
  paper.onQuote('FIGHTUSDT', quote(T + B + 25 * S, 98), T + B + 25 * S); // exact 15,000ms
  paper.onQuote('FIGHTUSDT', quote(T + B + 26 * S, 96.5), T + B + 26 * S); // PARTIAL
  paper.onQuote('FIGHTUSDT', quote(T + B + 27 * S, 97.5), T + B + 27 * S); // ARM TRAIL
  paper.onQuote('FIGHTUSDT', quote(T + B + 29 * S, 97.5), T + B + 29 * S); // FILL TRAIL

  // 3. A04: quote on XUSDT at exact 30m (delta=0ms) expires BOTH XUSDT and YUSDT
  const t2 = T + 2 * H;
  paper.tick({now: t2 + 4 * S, fx: 1500, signals: [signal('XUSDT', t2), signal('YUSDT', t2)]});
  paper.onQuote('XUSDT', quote(t2 + 10 * S, 100), t2 + 10 * S);
  paper.onQuote('YUSDT', quote(t2 + 10 * S, 100), t2 + 10 * S);
  paper.onQuote('XUSDT', quote(t2 + 30 * M, 97), t2 + 30 * M);

  // 4. Boundary checks -1ms / 0ms / +1ms on 70s inbox timeout & 30m limit
  const t3 = T + 4 * H;
  paper.tick({now: t3 + 4 * S, fx: 1500, signals: [signal('M1USDT', t3), signal('Z0USDT', t3)]});
  paper.onQuote('M1USDT', quote(t3 + 70 * S - 1, 100), t3 + 70 * S - 1);
  paper.tick({now: t3 + 70 * S, fx: 1500}); // exact 0ms inbox expiry on Z0USDT
  paper.onQuote('M1USDT', quote(t3 + 30 * M - 1, 97.9), t3 + 30 * M - 1);
  const t4 = T + 5 * H;
  paper.tick({now: t4 + 4 * S, fx: 1500, signals: [signal('P1BUSDT', t4)]});
  paper.tick({now: t4 + 70 * S + 1, fx: 1500}); // +1ms inbox expiry on P1BUSDT

  const st = audit.status();
  assert.equal(st.signals.seenDuplicates, 1);
  assert.ok(st.expirations.crossSymbol >= 1); // YUSDT expired by XUSDT quote
  assert.ok(st.expirations.boundaryExact0ms >= 2);
  assert.ok(st.expirations.boundaryAfter1ms >= 1);
  assert.ok(st.expirations.noTickDuringWait >= 2);
  assert.ok(st.denominators.closed.complete >= 1);
  assert.ok(st.denominators.expired.total >= 4);
  audit.stop();
});

test('ATR 4 levels, scanner vs 5m source, A08 12 slots, A09 IEEE-754 boundary, and truly read-only KlineCache.inspectClosed()', () => {
  const mk5mRows = (count, endCloseMs, base = 100, spanPct = 0.035) => {
    const rows = [];
    for (let i = count; i >= 1; i--) {
      const openTime = endCloseMs - i * B;
      const hi = Number((base * (1 + spanPct / 2)).toFixed(6));
      const lo = Number((base * (1 - spanPct / 2)).toFixed(6));
      rows.push([openTime, String(base), String(hi), String(lo), String(base), '10', openTime + B - 1]);
    }
    return rows;
  };

  // A08: verify all 12 5m slots from :00 to :55
  const hourBase = Date.parse('2026-12-29T12:00:00Z');
  for (let slot = 0; slot < 12; slot++) {
    const close = hourBase + slot * B;
    const req = 180 + slot;
    const rows = mk5mRows(req, close);
    const cache = new KlineCache({now: () => close + 1000});
    cache.seed('A08USDT', '5m', [...rows, [close, '100', '101', '99', '100', '1', close + B - 1]], close + 1000);
    const diag = cache.inspectClosed('A08USDT', '5m', close);
    assert.equal(diag.rawStatus, 'OK');
    assert.equal(cache.peekClosed('A08USDT', '5m', 192, close), null);

    const obs = inspectAtrObservation({signal: signal('A08USDT', close, {signalAtr1hPct: null}), close, cacheDiag: diag, existingAtr1h: null});
    assert.equal(obs.decisionTime.required5mCount, req);
    assert.equal(obs.decisionTime.verificationLevel, 'INDEPENDENT_5M_COMPUTED');
    assert.equal(obs.decisionTime.cacheCause, 'CACHE_RANGE_INSUFFICIENT');
    assert.equal(obs.decisionTime.existingSource, 'NONE');
  }

  // Verify KlineCache.inspectClosed() NEVER mutates expired quarantine entries (quarantineReleases stays 0!)
  const qCache = new KlineCache({now: () => hourBase, symbolQuarantineMs: 60_000, symbolReleaseMatches: 0});
  qCache.quarantine.set('QUSDT|5m', {since: hourBase - 120_000, until: hourBase - 10_000, clean: 0, strikes: 1, bad: 1, lastBadAt: hourBase - 120_000, fields: ['c'], releasedAt: null});
  const qDiag = qCache.inspectClosed('QUSDT', '5m', hourBase);
  assert.equal(qDiag.quarantined, false);
  assert.equal(qCache.quarantineReleases, 0);
  assert.equal(qCache.quarantine.get('QUSDT|5m').releasedAt, null);

  // Verify 4 verification levels + scanner vs 5m source
  const scannerOnly = inspectAtrObservation({signal: signal('S1USDT', hourBase, {signalAtr1hPct: 4.1}), close: hourBase, existingAtr1h: 4.1});
  assert.equal(scannerOnly.decisionTime.verificationLevel, 'SCANNER_VALUE_ONLY');
  assert.equal(scannerOnly.decisionTime.existingSource, 'SCANNER');

  const insuff = inspectAtrObservation({signal: signal('N1USDT', hourBase, {signalAtr1hPct: null}), close: hourBase, existingAtr1h: null});
  assert.equal(insuff.decisionTime.verificationLevel, 'INSUFFICIENT_DATA');

  const raw1hBars = Array.from({length: 15}, (_, i) => [hourBase - (15 - i) * H, '100', '104', '100', '100', '10', hourBase - (14 - i) * H - 1]);
  const raw1hObs = inspectAtrObservation({signal: signal('H1USDT', hourBase, {signalAtr1hPct: 4.0}), close: hourBase, hourlyRows: raw1hBars, existingAtr1h: 4.0});
  assert.equal(raw1hObs.decisionTime.verificationLevel, 'RAW_1H_CONFIRMED');
  assert.equal(raw1hObs.decisionTime.raw1hRaw, 4);

  // A09: exact decimal 3% pair produces 2.9999999999999916 (<3) vs 3.0000000000000027 (>3)
  const lowRows = Array.from({length: 15}, (_, i) => [hourBase - (15 - i) * H, '0.0001', '0.000103', '0.0001', '0.0001', '10', hourBase - (14 - i) * H - 1]);
  const highRows = Array.from({length: 15}, (_, i) => [hourBase - (15 - i) * H, '0.3', '0.309', '0.3', '0.3', '10', hourBase - (14 - i) * H - 1]);
  const obsLow = inspectAtrObservation({signal: signal('A09LUSDT', hourBase, {signalAtr1hPct: 3.0}), close: hourBase, hourlyRows: lowRows, existingAtr1h: 3.0});
  const obsHigh = inspectAtrObservation({signal: signal('A09HUSDT', hourBase, {signalAtr1hPct: 3.0}), close: hourBase, hourlyRows: highRows, existingAtr1h: 3.0});
  assert.equal(obsLow.calcVersion, ATR_CALC_VERSION);
  assert.ok(obsLow.decisionTime.verifiedRaw < 3);
  assert.equal(obsLow.decisionTime.rounded2dp, 3);
  assert.equal(obsLow.decisionTime.judgmentMismatch, true);
  assert.equal(obsLow.decisionTime.boundaryCase, true);
  assert.ok(obsHigh.decisionTime.verifiedRaw > 3);
  assert.equal(obsHigh.decisionTime.boundaryCase, true);
});

test('161-step invariance across all 10 books: OFF vs ON vs THROWING_AUDIT vs per-step RESTART = 0 diffs + checkpoint digest link', async t => {
  const syms = ['AAAUSDT', 'BBBUSDT', 'CCCUSDT', 'DDDUSDT', 'EEEUSDT', 'FFFUSDT', 'GGGUSDT', 'HHHUSDT'];
  const steps = [{kind: 'tick', now: T - B, fx: 1500, signals: []}];
  for (let round = 0; round < 20; round++) {
    const close = T + round * 2 * H;
    const sym = syms[round % syms.length];
    const dir = round % 2 === 0 ? 'LONG' : 'SHORT';
    const d = dir === 'LONG' ? 1 : -1;
    const sig = signal(sym, close, {direction: dir, score: {score: round % 7 === 0 ? 70 : 84}, signalAtr1hPct: 3.8 + (round % 4) * 0.5, trend4h: round % 5 === 0 ? 'up' : 'range'});
    steps.push({kind: 'tick', now: close + 4 * S, fx: 1500, signals: [sig]});
    steps.push({kind: 'quote', sym, q: quote(close + 10 * S, 100), now: close + 10 * S});
    steps.push({kind: 'quote', sym, q: quote(close + 20 * S, 100 - d * 2.1), now: close + 20 * S});
    steps.push({kind: 'quote', sym, q: quote(close + 30 * S, 100 - d * 3.8), now: close + 30 * S});
    steps.push({kind: 'quote', sym, q: quote(close + 33 * S, 100 - d * 3.7), now: close + 33 * S});
    const win = round % 3 !== 0;
    const px = win ? (100 + d * 4.2) : (100 - d * 18.0);
    steps.push({kind: 'quote', sym, q: quote(close + 45 * S, px), now: close + 45 * S});
    steps.push({kind: 'quote', sym, q: quote(close + 46 * S, win ? (100 + d * 3.0) : px), now: close + 46 * S});
    steps.push({kind: 'quote', sym, q: quote(close + 49 * S, win ? (100 + d * 3.0) : px), now: close + 49 * S});
  }
  assert.equal(steps.length, 161);

  const throwingAudit = new Proxy({}, {get: () => () => { throw new Error('INJECTED_OBSERVER_BOOM'); }});

  const runMode = async mode => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `p1a-inv-${mode}-`));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    const audit = mode === 'ON' ? new ReversalAudit({runId: 'run-on', eventLoopMonitor: false})
      : mode === 'THROW' ? throwingAudit : null;
    let paper = new ReversalPaper({directory: dir, audit});
    const snaps = [];
    for (const st of steps) {
      if (st.kind === 'tick') paper.tick({now: st.now, fx: st.fx, signals: st.signals});
      else paper.onQuote(st.sym, st.q, st.now);
      if (mode === 'RESTART') {
        paper.flush();
        await paper.saved();
        paper = new ReversalPaper({directory: dir, audit: null});
      }
      snaps.push(canonicalBooks(paper));
    }
    paper.flush();
    await paper.saved();
    const persisted = JSON.parse(fs.readFileSync(path.join(dir, REVERSAL_FILE), 'utf8'));
    const auditStatus = mode === 'ON' ? audit.status() : null;
    if (mode === 'ON') audit.stop();
    return {snaps, digest: persisted.digest, dataJson: JSON.stringify(persisted.data), auditStatus};
  };

  const rOff = await runMode('OFF');
  const rOn = await runMode('ON');
  const rThrow = await runMode('THROW');
  const rRestart = await runMode('RESTART');

  for (let i = 0; i < steps.length; i++) {
    assert.equal(rOn.snaps[i], rOff.snaps[i], `OFF vs ON diff at step ${i}`);
    assert.equal(rThrow.snaps[i], rOff.snaps[i], `OFF vs THROW diff at step ${i}`);
    assert.equal(rRestart.snaps[i], rOff.snaps[i], `OFF vs RESTART diff at step ${i}`);
  }
  assert.equal(rOn.digest, rOff.digest);
  assert.equal(rThrow.digest, rOff.digest);
  assert.equal(rRestart.digest, rOff.digest);
  assert.equal(rOn.dataJson, rOff.dataJson);
  assert.equal(rOn.auditStatus.lastCheckpoint.ledgerDigest, rOff.digest);
  assert.ok(rOn.auditStatus.seq > 0);
});
