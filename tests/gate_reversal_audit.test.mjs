// Gate Phase 1A pure observation & audit verification suite.
// Covers Codex CO_Neon_Phase1.txt & CO_Neon_Phase1A_1229.txt items 1-4:
//  - A01/A02/N01 raw-to-merged quote provenance & subscription confirmation separation
//  - Signal/order/expiration IDs, secondary candidates, A04 cross-symbol expiry, -1/0/+1ms boundaries
//  - ATR 4-level verification, A08 12-boundary cache diagnosis, A09 float boundary preservation
//  - Checkpoint digest linking, 7 fault injections, disk rotation budget, 120-step sequential vs restart
//    parity, and OFF vs ON vs FAULT 0-diff invariance across all 10 books.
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
  AUDIT_DIR_NAME,
  ATR_CALC_VERSION,
  detectExchangeTimeUnit,
  inspectAtrObservation,
  analyzeAuditLog,
} from '../gate_reversal_audit.mjs';
import {GateTickerStream} from '../gate_ticker_stream.mjs';
import {KlineCache} from '../kline_stream.mjs';

const T = Date.parse('2026-12-29T06:00:00Z');
const S = 1000, M = 60 * S, B = 5 * M, H = 60 * M;

class FakeWS {
  static all = [];
  constructor(url) { this.url = url; this.sent = []; this.l = {}; this.closed = false; FakeWS.all.push(this); }
  addEventListener(k, f) { (this.l[k] ??= []).push(f); }
  emit(k, e = {}) { for (const f of this.l[k] || []) f(e); }
  send(t) { this.sent.push(JSON.parse(t)); }
  close() { this.closed = true; }
}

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

function readAllAuditLines(dir) {
  const auditDir = path.join(dir, AUDIT_DIR_NAME);
  if (!fs.existsSync(auditDir)) return [];
  const files = fs.readdirSync(auditDir).filter(f => /^audit-\d{6}\.jsonl$/.test(f)).sort();
  return files.flatMap(f => fs.readFileSync(path.join(auditDir, f), 'utf8').split('\n').filter(Boolean));
}

test('isolation: gate_reversal_audit.mjs has no execution, account, env, telegram or network calls', () => {
  const src = fs.readFileSync(fileURLToPath(new URL('../gate_reversal_audit.mjs', import.meta.url)), 'utf8');
  assert.doesNotMatch(src, /placeOrder|cancelOrder|GateTradeClient|API_KEY|process\.env|setLeverage|sendTradeTelegram|axios|fetch\(/);
  assert.equal(detectExchangeTimeUnit(1798544700), 's');
  assert.equal(detectExchangeTimeUnit(1798544700000), 'ms');
  assert.equal(detectExchangeTimeUnit(1798544700000000), 'us');
  assert.equal(detectExchangeTimeUnit(1798544700000000000), 'ns');
  assert.equal(detectExchangeTimeUnit(null), 'missing');
  assert.equal(detectExchangeTimeUnit(-1), 'invalid');
});

test('Pillar 1 (A01 & A02/N01): raw-to-merged provenance distinguishes rejected-mark reuse from fresh 2-field tick and logs sub error with subscribed=1', async t => {
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'p1a-a02-case1-'));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'p1a-a02-case2-'));
  t.after(() => {
    fs.rmSync(dir1, {recursive: true, force: true});
    fs.rmSync(dir2, {recursive: true, force: true});
  });

  async function runA02(dir, splitRows) {
    FakeWS.all = [];
    let now = T - B;
    const audit = new ReversalAudit({directory: dir, runId: 'run-a02', now: () => now, flushMs: 60_000});
    const paper = new ReversalPaper({directory: dir, audit});
    const stream = new GateTickerStream({
      WebSocketImpl: FakeWS,
      now: () => now,
      setTimer: () => 0,
      clearTimer: () => {},
      onObserve: ev => audit.onStreamEvent(ev),
      onTick: ev => paper.onQuote(ev.symbol, stream.marks.get(ev.contract), now, ev.meta ?? null),
    });
    paper.tick({now, fx: 1500, signals: []});
    now = T + 4 * S;
    paper.tick({now, fx: 1500, signals: [signal('ETHUSDT', T)]});
    stream.setContracts(paper.watched());
    const ws = FakeWS.all[0];
    ws.emit('open');

    // A01: subscribe error leaves subscribed=1, audit explicitly captures error & subscribedSize=1
    ws.emit('message', {data: JSON.stringify({channel: 'futures.tickers', event: 'subscribe', error: {code: 1, message: 'sub err'}, payload: ['ETH_USDT']})});
    assert.equal(stream.subscribed.size, 1);

    // Parse fail & untracked contract separated
    ws.emit('message', {data: '{broken-json'});
    ws.emit('message', {data: JSON.stringify({channel: 'futures.tickers', event: 'update', result: [{contract: 'OTHER_USDT', mark_price: '10', last: '10'}]})});

    // Valid ack + initial fill at 100
    ws.emit('message', {data: JSON.stringify({channel: 'futures.tickers', event: 'subscribe', result: {status: 'success'}, payload: ['ETH_USDT']})});
    now = T + 10 * S;
    ws.emit('message', {data: JSON.stringify({channel: 'futures.tickers', event: 'update', result: [{contract: 'ETH_USDT', mark_price: '100', last: '100', t: now}]})});
    assert.equal(paper.status().books.current.open.length, 1);

    // A02: same millisecond (T+12s): Case 1 = rejected stale/partial mark=80 alone, then last=100 alone;
    // Case 2 = single row with mark=80 and last=100.
    now = T + 12 * S;
    if (splitRows) {
      ws.emit('message', {data: JSON.stringify({channel: 'futures.tickers', event: 'update', result: [{contract: 'ETH_USDT', mark_price: '80', t: now}]})});
      ws.emit('message', {data: JSON.stringify({channel: 'futures.tickers', event: 'update', result: [{contract: 'ETH_USDT', last: '100', t: now}]})});
    } else {
      ws.emit('message', {data: JSON.stringify({channel: 'futures.tickers', event: 'update', result: [{contract: 'ETH_USDT', mark_price: '80', last: '100', t: now}]})});
    }

    // 2 seconds later at 100 -> STOP finishes identically in both cases
    now = T + 14 * S;
    ws.emit('message', {data: JSON.stringify({channel: 'futures.tickers', event: 'update', result: [{contract: 'ETH_USDT', mark_price: '100', last: '100', t: now}]})});
    paper.flush();
    await paper.saved();
    await audit.flushAsync();
    audit.stop();
    stream.stop();
    return {status: paper.status(), auditStatus: audit.status(), report: analyzeAuditLog(readAllAuditLines(dir))};
  }

  const c1 = await runA02(dir1, true);
  const c2 = await runA02(dir2, false);

  // Ledger outcome (STOP exit & net PnL) is identical across both cases (zero behavior change)
  assert.equal(c1.status.books.current.stops, 1);
  assert.equal(c2.status.books.current.stops, 1);
  assert.equal(c1.status.books.current.net, c2.status.books.current.net);

  // Audit clearly distinguishes Case 1 (reused rejected mark from distinct row) from Case 2 (fresh single row)
  assert.equal(c1.auditStatus.streamCounters.subErrors, 1);
  assert.equal(c1.auditStatus.streamCounters.parseFails, 1);
  assert.ok(c1.auditStatus.streamCounters.distinctRowMerges >= 1);
  assert.ok(c1.auditStatus.streamCounters.reusedPriorMark >= 1);
  assert.ok(c1.auditStatus.streamCounters.reusedRejectedOrigin >= 1);
  assert.ok(c1.report.reusedRejectedOriginEvents.length >= 1);

  assert.equal(c2.auditStatus.streamCounters.distinctRowMerges, 0);
  assert.equal(c2.auditStatus.streamCounters.reusedPriorMark, 0);
  assert.equal(c2.auditStatus.streamCounters.reusedRejectedOrigin, 0);
  assert.equal(c2.report.reusedRejectedOriginEvents.length, 0);

  // Verify raw row records field presence before merge and sub error recorded subscribedSize=1
  const subErrEv = c1.report.events.find(e => e.type === 'WS_SUB_ERROR');
  assert.equal(subErrEv.subscribedSize, 1);
  const splitRawRows = c1.report.events.filter(e => e.type === 'WS_RAW_ROW' && e.receivedAt === T + 12 * S);
  assert.equal(splitRawRows.length, 2);
  assert.deepEqual([splitRawRows[0].hasMarkField, splitRawRows[0].hasLastField], [true, false]);
  assert.deepEqual([splitRawRows[1].hasMarkField, splitRawRows[1].hasLastField], [false, true]);
  const mergedEv = c1.report.events.find(e => e.type === 'WS_MERGED_TICK' && e.at === T + 12 * S && e.reusedPriorMark);
  assert.ok(mergedEv);
  assert.notEqual(mergedEv.markOrigin.frameSeq, mergedEv.lastOrigin.frameSeq);
  assert.equal(mergedEv.reusedRejectedOrigin, true);
  assert.equal(mergedEv.localFrameSeq, true);
});

test('Pillar 1 hot-path guarantee: onQuote performs ZERO file IO synchronously or inline', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1a-no-io-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  let appendCalls = 0;
  const audit = new ReversalAudit({
    directory: dir,
    flushMs: 60_000,
    fsOps: {
      mkdir: async () => {},
      appendFile: async () => { appendCalls++; },
      stat: async () => ({size: 0}),
      readdir: async () => [],
      unlink: async () => {},
      statfs: async () => ({bavail: 1e9, bsize: 4096}),
    },
  });
  const paper = new ReversalPaper({audit});
  paper.tick({now: T - B, fx: 1500});
  paper.tick({now: T + 4 * S, fx: 1500, signals: [signal()]});
  appendCalls = 0;
  for (let i = 0; i < 50; i++) {
    paper.onQuote('ETHUSDT', quote(T + (10 + i) * S, 100 + (i % 2) * 0.05), T + (10 + i) * S);
  }
  assert.equal(appendCalls, 0, 'zero file writes on ticker callback path');
  assert.ok(audit.status().queueDepth > 0);
  audit.stop();
});

test('Pillar 2: distinct signal/order IDs, secondary candidate preservation, A04 cross-symbol expiry, -1/0/+1ms boundaries, and denominator separation', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1a-p2-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const audit = new ReversalAudit({directory: dir, runId: 'run-p2', flushMs: 60_000});
  const paper = new ReversalPaper({directory: dir, audit});

  // 1. Secondary candidate with same signalKey after 1st fails SCORE -> never overwrites; both logged in order
  paper.tick({now: T - B, fx: 1500});
  const bad1 = signal('DUPUSDT', T, {score: {score: 70}});
  const good2 = signal('DUPUSDT', T, {at: T + 3 * S, score: {score: 88}});
  paper.tick({now: T + 4 * S, fx: 1500, signals: [bad1, good2]});
  assert.equal(paper.status().accepted, 0);

  // 2. Two FIGHTUSDT shorts 1 hour apart get distinct signalKeys & orderIds.
  // Confirm subscription for FIGHT_USDT so FIGHTUSDT #1 achieves COMPLETE (<= 15,000ms gap, full provenance),
  // whereas YUSDT (unconfirmed sub + no ticks during pending) records CONFIRMED_GAP + overlapUnknown(SUB_UNCONFIRMED).
  audit.onStreamEvent({type: 'WS_SUB_REQ', connGen: 1, subSeq: 1, event: 'subscribe', contracts: ['FIGHT_USDT'], at: T + B});
  audit.onStreamEvent({type: 'WS_SUB_ACK', connGen: 1, subSeq: 1, event: 'subscribe', status: 'success', contracts: ['FIGHT_USDT'], at: T + B + 1 * S});
  const f1 = signal('FIGHTUSDT', T + B, {direction: 'SHORT', candle: {close: 100}});
  paper.tick({now: T + B + 4 * S, fx: 1500, signals: [f1]});
  paper.onQuote('FIGHTUSDT', quote(T + B + 10 * S, 100), T + B + 10 * S);
  // Exact 15,000ms gap vs 15,001ms gap check: 15,000ms is NOT a gap!
  paper.onQuote('FIGHTUSDT', quote(T + B + 25 * S, 98), T + B + 25 * S); // +15,000ms
  paper.onQuote('FIGHTUSDT', quote(T + B + 26 * S, 96.5), T + B + 26 * S); // SHORT PARTIAL -> runner
  paper.onQuote('FIGHTUSDT', quote(T + B + 27 * S, 97.5), T + B + 27 * S); // arms TRAIL (+2s delay)
  paper.onQuote('FIGHTUSDT', quote(T + B + 29 * S, 97.5), T + B + 29 * S); // fills TRAIL -> closes current

  // 3. A04: Two symbols share identical 30m limit expiration; one quote on XUSDT expires BOTH XUSDT and YUSDT at exact 0ms boundary
  const t2 = T + 2 * H;
  paper.tick({now: t2 + 4 * S, fx: 1500, signals: [signal('XUSDT', t2), signal('YUSDT', t2)]});
  paper.onQuote('XUSDT', quote(t2 + 10 * S, 100), t2 + 10 * S);
  paper.onQuote('YUSDT', quote(t2 + 10 * S, 100), t2 + 10 * S);
  assert.equal(paper.status().books.recover.pending.length, 2);
  // At exact 30m boundary (delta = 0ms): quote on XUSDT alone triggers expiration for BOTH XUSDT and YUSDT!
  paper.onQuote('XUSDT', quote(t2 + 30 * M, 97), t2 + 30 * M);
  assert.equal(paper.status().books.recover.pending.length, 0);

  // 4. Boundary check -1ms vs 0ms vs +1ms on 70s inbox timeout & 30m pending timeout (strict monotonic clock)
  const t3 = T + 4 * H;
  paper.tick({now: t3 + 4 * S, fx: 1500, signals: [signal('M1USDT', t3), signal('Z0USDT', t3)]});
  // -1ms before 70s -> still enters!
  paper.onQuote('M1USDT', quote(t3 + 70 * S - 1, 100), t3 + 70 * S - 1);
  // 0ms at 70s -> expires first!
  paper.tick({now: t3 + 70 * S, fx: 1500});
  // 30m - 1ms limit fill on M1USDT (still fills BEFORE t4!)
  paper.onQuote('M1USDT', quote(t3 + 30 * M - 1, 97.9), t3 + 30 * M - 1);
  assert.equal(paper.status().books.recover.open.some(p => p.symbol === 'M1USDT'), true);

  // +1ms test via separate signal at t4, and close XUSDT/YUSDT/M1USDT via PARTIAL -> TRAIL before 2nd FIGHTUSDT
  const t4 = T + 5 * H;
  paper.tick({now: t4 + 4 * S, fx: 1500, signals: [signal('P1BUSDT', t4)]});
  paper.tick({now: t4 + 70 * S + 1, fx: 1500});

  let ct = T + 6 * H;
  for (const sym of ['XUSDT', 'YUSDT', 'M1USDT']) {
    paper.onQuote(sym, quote(ct, 104), ct);
    paper.onQuote(sym, quote(ct + 1 * S, 103), ct + 1 * S);
    paper.onQuote(sym, quote(ct + 3 * S, 103), ct + 3 * S);
    ct += 4 * S;
  }
  const t6 = T + 9 * H;
  paper.tick({now: t6 + 4 * S, fx: 1500, signals: [signal('FIGHTUSDT', t6, {direction: 'SHORT'})]});
  paper.onQuote('FIGHTUSDT', quote(t6 + 10 * S, 100), t6 + 10 * S);

  paper.flush();
  await paper.saved();
  await audit.flushAsync();
  audit.stop();

  const report = analyzeAuditLog(readAllAuditLines(dir));
  const cand1 = report.events.find(e => e.type === 'SIGNAL_CANDIDATE' && e.symbol === 'DUPUSDT');
  const dup2 = report.events.find(e => e.type === 'SIGNAL_CANDIDATE_SEEN_DUPLICATE' && e.symbol === 'DUPUSDT');
  assert.equal(cand1.candidateOrder, 1);
  assert.equal(cand1.accepted, false);
  assert.equal(dup2.candidateOrder, 2);
  assert.equal(dup2.ignoredDueToPriorSeen, true);
  assert.equal(dup2.adoptedCandidate.adopted, false);

  // A04 verification: YUSDT expired by triggerSymbol XUSDT with deltaFromScheduledMs === 0
  const yExp = report.events.find(e => e.type === 'PENDING_EXPIRED' && e.bookId === 'recover' && e.affectedSymbol === 'YUSDT');
  assert.ok(yExp);
  assert.equal(yExp.triggerKind, 'QUOTE_EVENT');
  assert.equal(yExp.triggerSymbol, 'XUSDT');
  assert.equal(yExp.deltaFromScheduledMs, 0);
  assert.equal(yExp.atBoundaryExact, true);
  assert.equal(yExp.noTickDuringPending, true);
  assert.equal(yExp.completeness.status, 'CONFIRMED_GAP');
  assert.equal(yExp.completeness.overlapUnknown, true);
  assert.ok(yExp.completeness.unknownReasons.includes('SUB_UNCONFIRMED'));
  assert.ok(yExp.completeness.unknownReasons.includes('NO_TICK_IN_PENDING_WAIT'));

  // 70s inbox boundary expirations: 0ms and +1ms both recorded
  assert.ok(report.boundaryExpirations.exact0ms >= 2);
  assert.ok(report.boundaryExpirations.after1ms >= 1);

  // Distinct FIGHTUSDT orderIds across 2 signals
  const fightOrders = report.events.filter(e => e.type === 'ORDER_OPENED' && e.bookId === 'current' && e.symbol === 'FIGHTUSDT');
  assert.equal(fightOrders.length, 2);
  assert.notEqual(fightOrders[0].signalKey, fightOrders[1].signalKey);
  assert.notEqual(fightOrders[0].orderId, fightOrders[1].orderId);
  assert.equal(fightOrders[0].timestamps.tSignalClose, T + B);
  assert.equal(fightOrders[0].timestamps.tEligibleAt, T + B + 10 * S);

  // Exact 15,000ms gap on FIGHTUSDT #1 was NOT counted as >15s gap -> COMPLETE closed trade!
  const fightQuote = report.events.find(e => e.type === 'QUOTE_ACCEPTED' && e.symbol === 'FIGHTUSDT' && e.qAt === T + B + 25 * S);
  assert.equal(fightQuote.validGapMs, 15_000);
  assert.equal(fightQuote.gapExact15s, true);
  assert.equal(fightQuote.gapOver15s, false);
  const fightClosed = report.events.find(e => e.type === 'ORDER_CLOSED' && e.bookId === 'current' && e.symbol === 'FIGHTUSDT');
  assert.equal(fightClosed.completeness.status, 'COMPLETE');

  // Separate closed vs expired denominators
  assert.ok(report.denominators.closed.complete >= 1);
  assert.ok(report.denominators.expired.total >= 4);
  assert.ok(report.denominators.expired.confirmedGapOverlapUnknown >= 1);
});

test('Pillar 2: pre-1A existing open/pending positions are preserved and NEVER retroactively classified COMPLETE', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1a-pre-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));

  // Before Phase 1A: open a trade and leave a pending order, then persist
  const before = new ReversalPaper({directory: dir});
  before.tick({now: T - B, fx: 1500});
  before.tick({now: T + 4 * S, fx: 1500, signals: [signal('OLDUSDT', T)]});
  before.onQuote('OLDUSDT', quote(T + 10 * S, 100), T + 10 * S);
  before.flush();
  await before.saved();

  // Start Phase 1A audit on existing ledger
  const audit = new ReversalAudit({directory: dir, observedFromAt: T + 12 * S, flushMs: 60_000});
  const after = new ReversalPaper({directory: dir, audit});
  // Close cleanly within 3s (zero gaps after 1A start!)
  after.onQuote('OLDUSDT', quote(T + 12 * S, 102), T + 12 * S);
  after.onQuote('OLDUSDT', quote(T + 13 * S, 101.2), T + 13 * S);
  after.onQuote('OLDUSDT', quote(T + 15 * S, 101.1), T + 15 * S);
  after.flush();
  await after.saved();
  await audit.flushAsync();
  audit.stop();

  const report = analyzeAuditLog(readAllAuditLines(dir));
  const oldClose = report.events.find(e => e.type === 'ORDER_CLOSED' && e.bookId === 'current' && e.symbol === 'OLDUSDT');
  assert.ok(oldClose);
  assert.equal(oldClose.completeness.status, 'UNKNOWN');
  assert.ok(oldClose.completeness.unknownReasons.includes('PRE_AUDIT_START'));
  assert.equal(report.denominators.closed.complete, 0);
});

test('Pillar 3 (A08 & A09): ATR 4 verification levels, all 12 5m boundaries cache diagnosis, and exact IEEE-754 boundary preservation', () => {
  const baseHour = Date.parse('2026-12-29T12:00:00Z');
  // Test all 12 five-minute positions (:00 through :55) for A08 (180..191 bars present -> existing 192 fails!)
  for (let slot = 0; slot < 12; slot++) {
    const close = baseHour + slot * B;
    const required = 180 + slot;
    const cache = new KlineCache({now: () => close});
    const rows = Array.from({length: required}, (_, i) => {
      const t = close - (required - i) * B;
      return [t, '100', '103', '99', '100', '100', t + B - 1, '10000'];
    });
    cache.seed('ETHUSDT', '5m', [...rows, [close, '100', '100', '100', '100', '10', close + B - 1, '1000']], close);
    // Existing 192-bar peek returns null!
    assert.equal(cache.peekClosed('ETHUSDT', '5m', 192, close), null, `slot ${slot} expected 192 peek null`);
    const diag = cache.inspectClosed('ETHUSDT', '5m', close);
    assert.equal(cache.hits, 0);
    assert.deepEqual(cache.misses, {});
    const atr = inspectAtrObservation({
      signal: {symbol: 'ETHUSDT', signalAtr1hPct: null},
      close,
      cacheDiag: diag,
      existingAtr1h: null,
    });
    assert.equal(atr.decisionTime.required5mCount, required, `slot ${slot}`);
    assert.equal(atr.decisionTime.cacheCause, 'CACHE_RANGE_INSUFFICIENT', `slot ${slot}`);
    assert.equal(atr.decisionTime.verificationLevel, 'INDEPENDENT_5M_COMPUTED', `slot ${slot}`);
    assert.equal(atr.decisionTime.independent5mRaw, 4);
    assert.equal(atr.postHoc, null);
  }

  // Cache AHEAD vs ACTUAL_MISSING vs CAUSE_UNKNOWN
  const aheadCache = new KlineCache({now: () => baseHour + B});
  aheadCache.seed('ETHUSDT', '5m', [
    [baseHour - B, '100', '101', '99', '100', '10', baseHour - 1, '1000'],
    [baseHour, '100', '101', '99', '100', '10', baseHour + B - 1, '1000'],
    [baseHour + B, '100', '101', '99', '100', '10', baseHour + 2 * B - 1, '1000'],
  ], baseHour + 2 * B);
  assert.equal(
    inspectAtrObservation({signal: {symbol: 'ETHUSDT', signalAtr1hPct: 3.5}, close: baseHour, cacheDiag: aheadCache.inspectClosed('ETHUSDT', '5m', baseHour), existingAtr1h: 3.5}).decisionTime.cacheCause,
    'CACHE_AHEAD_OF_SIGNAL',
  );
  assert.equal(
    inspectAtrObservation({signal: {symbol: 'ETHUSDT', signalAtr1hPct: 3.5}, close: baseHour, cacheDiag: null, existingAtr1h: 3.5}).decisionTime.verificationLevel,
    'SCANNER_VALUE_ONLY',
  );
  const zeroCheck = inspectAtrObservation({signal: {symbol: 'ETHUSDT', signalAtr1hPct: 0}, close: baseHour, cacheDiag: null, existingAtr1h: null});
  assert.equal(zeroCheck.decisionTime.verificationLevel, 'INSUFFICIENT_DATA');
  assert.equal(zeroCheck.decisionTime.scannerValueZero, true);
  assert.equal(zeroCheck.decisionTime.scannerValueMissing, false);

  // RAW_1H_CONFIRMED + A09 exact IEEE-754 floating-point boundary preservation:
  // decimal exact 3% yields 2.9999999999999916 (<3) at 0.0001/0.000103 vs 3.0000000000000027 (>3) at 0.3/0.309
  const make1h = (cStr, hStr) => Array.from({length: 15}, (_, i) => {
    const t = baseHour - (15 - i) * H;
    return [t, cStr, hStr, cStr, cStr, '100', t + H - 1, '1000'];
  });
  const s1 = inspectAtrObservation({signal: {symbol: 'A09USDT', signalAtr1hPct: 3}, close: baseHour, hourlyRows: make1h('0.0001', '0.000103'), existingAtr1h: 3});
  const s2 = inspectAtrObservation({signal: {symbol: 'A09USDT', signalAtr1hPct: 3}, close: baseHour, hourlyRows: make1h('0.3', '0.309'), existingAtr1h: 3});
  assert.equal(s1.calcVersion, ATR_CALC_VERSION);
  assert.equal(s1.decisionTime.verificationLevel, 'RAW_1H_CONFIRMED');
  assert.equal(s1.decisionTime.boundaryCase, true);
  assert.equal(s1.decisionTime.boundaryRawBuckets.length, 15);
  assert.equal(s1.decisionTime.boundaryRawBuckets[0].h, '0.000103');
  assert.equal(s1.decisionTime.verifiedRawStr, '2.9999999999999916');
  assert.equal(s1.decisionTime.verifiedRaw < 3, true);
  assert.equal(s1.decisionTime.independentGe3, false);
  assert.equal(s1.decisionTime.rounded2dp, 3);
  assert.equal(s1.decisionTime.judgmentMismatch, true);
  assert.equal(s2.decisionTime.verifiedRaw > 3, true);
  assert.equal(s2.decisionTime.independentGe3, true);
  assert.equal(s2.decisionTime.boundaryCase, true);
});

test('Pillar 4: same asOf/persistedAt with pending 0->1->2 before save is never deduplicated by timestamp alone', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1a-same-ts-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const audit = new ReversalAudit({directory: dir, runId: 'run-same-ts', flushMs: 60_000});
  const paper = new ReversalPaper({directory: dir, audit});
  paper.tick({now: T - B, fx: 1500});
  paper.tick({now: T + 4 * S, fx: 1500, signals: [signal('AUSDT', T), signal('BUSDT', T)]});
  paper.flush();
  await paper.saved();
  const savedBeforePending = JSON.parse(fs.readFileSync(path.join(dir, REVERSAL_FILE), 'utf8'));
  const diskBefore = new ReversalPaper({directory: dir}).status();
  assert.equal(diskBefore.books.recover.pending.length, 0);

  // Two symbols receive quotes at the EXACT same timestamp (T+10s): pending goes 0 -> 1 -> 2 in memory BEFORE saving!
  paper.onQuote('AUSDT', quote(T + 10 * S, 100), T + 10 * S);
  assert.equal(paper.status().books.recover.pending.length, 1);
  paper.onQuote('BUSDT', quote(T + 10 * S, 100), T + 10 * S);
  assert.equal(paper.status().books.recover.pending.length, 2);
  // Before flush(), disk STILL has 0 pending (same persistedAt as before)!
  assert.equal(new ReversalPaper({directory: dir}).status().books.recover.pending.length, 0);
  assert.equal(paper.status().persistedAt, T + 4 * S);

  // Audit recorded BOTH pending events with distinct monotonic seq at identical timestamp!
  await audit.flushAsync();
  const midReport = analyzeAuditLog(readAllAuditLines(dir), {ledgerDigest: savedBeforePending.digest});
  const recPendings = midReport.events.filter(e => e.type === 'ORDER_PENDING' && e.bookId === 'recover');
  assert.equal(recPendings.length, 2);
  assert.notEqual(recPendings[0].seq, recPendings[1].seq);
  assert.notEqual(recPendings[0].orderId, recPendings[1].orderId);
  assert.equal(midReport.lastCheckpoint.pendingCount, 0);

  // After flush(), CHECKPOINT_COMMIT links the new digest with updated pendingCount (>0) and auditLastContiguousSeq
  paper.flush();
  await paper.saved();
  await audit.flushAsync();
  audit.stop();
  const savedAfter = JSON.parse(fs.readFileSync(path.join(dir, REVERSAL_FILE), 'utf8'));
  const finalReport = analyzeAuditLog(readAllAuditLines(dir), {ledgerDigest: savedAfter.digest});
  assert.equal(finalReport.checkpointDigestMismatch, false);
  assert.ok(finalReport.lastCheckpoint.pendingCount >= 6);
  assert.ok(finalReport.lastCheckpoint.auditLastContiguousSeq > 0);
});

test('Pillar 4: 7 fault injections, disk rotation budget, checkpoint digest linking, and non-repair guarantee', async t => {
  // Fault 1: Queue saturation -> AUDIT_GAP + continuityBroken + ledger unaffected
  const qAudit = new ReversalAudit({maxQueue: 3});
  const qPaper = new ReversalPaper({audit: qAudit});
  qPaper.tick({now: T - B, fx: 1500});
  qPaper.tick({now: T + 4 * S, fx: 1500, signals: [signal()]});
  qPaper.onQuote('ETHUSDT', quote(T + 10 * S, 100), T + 10 * S);
  assert.ok(qAudit.status().dropped.queueFull > 0);
  assert.equal(qAudit.status().continuityBroken, true);
  assert.equal(qPaper.status().books.current.open.length, 1);

  // Fault 2: Disk low / ENOSPC -> DISK_LOW + continuityBroken + ledger unaffected
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'p1a-f2-'));
  t.after(() => fs.rmSync(dir2, {recursive: true, force: true}));
  const dAudit = new ReversalAudit({
    directory: dir2,
    minFreeBytes: 1024 * 1024 * 1024,
    flushMs: 60_000,
    fsOps: {
      mkdir: (d, o) => fs.promises.mkdir(d, o),
      appendFile: (f, data, o) => fs.promises.appendFile(f, data, o),
      stat: f => fs.promises.stat(f),
      readdir: d => fs.promises.readdir(d),
      unlink: f => fs.promises.unlink(f),
      statfs: async () => ({bavail: 10, bsize: 4096}), // 40 KiB free < 1 GiB
    },
  });
  const dPaper = new ReversalPaper({directory: dir2, audit: dAudit});
  dPaper.tick({now: T - B, fx: 1500});
  dPaper.tick({now: T + 4 * S, fx: 1500, signals: [signal()]});
  const resLow = await dAudit.flushAsync();
  assert.equal(resLow.ok, false);
  assert.equal(resLow.error, 'DISK_LOW');
  assert.equal(dAudit.status().continuityBroken, true);
  assert.equal(dPaper.status().ready, true);
  dAudit.stop();

  // Fault 3: Write failure (EIO)
  const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'p1a-f3-'));
  t.after(() => fs.rmSync(dir3, {recursive: true, force: true}));
  const eAudit = new ReversalAudit({
    directory: dir3,
    flushMs: 60_000,
    fsOps: {
      mkdir: (d, o) => fs.promises.mkdir(d, o),
      appendFile: async () => { throw Object.assign(Error('disk I/O error'), {code: 'EIO'}); },
      stat: f => fs.promises.stat(f),
      readdir: d => fs.promises.readdir(d),
      unlink: f => fs.promises.unlink(f),
      statfs: async () => ({bavail: 1e9, bsize: 4096}),
    },
  });
  const ePaper = new ReversalPaper({directory: dir3, audit: eAudit});
  ePaper.tick({now: T - B, fx: 1500});
  ePaper.tick({now: T + 4 * S, fx: 1500, signals: [signal()]});
  const resErr = await eAudit.flushAsync();
  assert.equal(resErr.ok, false);
  assert.equal(eAudit.status().writeErrors, 1);
  assert.equal(eAudit.status().continuityBroken, true);
  eAudit.stop();

  // Faults 4, 5, 6, 7: partial line, seq gap, duplicate key conflicting content, checkpoint digest mismatch
  const dir4 = fs.mkdtempSync(path.join(os.tmpdir(), 'p1a-f4-'));
  t.after(() => fs.rmSync(dir4, {recursive: true, force: true}));
  const a4 = new ReversalAudit({directory: dir4, runId: 'r4', flushMs: 60_000});
  const p4 = new ReversalPaper({directory: dir4, audit: a4});
  p4.tick({now: T - B, fx: 1500});
  p4.tick({now: T + 4 * S, fx: 1500, signals: [signal()]});
  p4.onQuote('ETHUSDT', quote(T + 10 * S, 100), T + 10 * S);
  p4.onQuote('ETHUSDT', quote(T + 12 * S, 102), T + 12 * S);
  p4.onQuote('ETHUSDT', quote(T + 13 * S, 101.2), T + 13 * S);
  p4.onQuote('ETHUSDT', quote(T + 15 * S, 101.1), T + 15 * S);
  p4.flush();
  await p4.saved();
  await a4.flushAsync();
  a4.stop();

  const ledgerFile = path.join(dir4, REVERSAL_FILE);
  const ledgerRawBefore = fs.readFileSync(ledgerFile, 'utf8');
  const ledgerDigest = JSON.parse(ledgerRawBefore).digest;
  const cleanLines = readAllAuditLines(dir4);
  const cleanRep = analyzeAuditLog(cleanLines, {ledgerDigest});
  assert.equal(cleanRep.disrupted, false);
  assert.equal(cleanRep.checkpointDigestMismatch, false);

  // Inject Fault 4 (partial line) + Fault 5 (deleted middle line -> seq gap) + Fault 6 (same orderId conflicting payload) + Fault 7 (wrong digest)
  const mutated = cleanLines.filter((_, idx) => idx !== 2); // seq gap
  const closedLine = JSON.parse(cleanLines.find(l => l.includes('"ORDER_CLOSED"')));
  mutated.push(JSON.stringify({...closedLine, seq: 99999, net: 999999})); // key content conflict
  mutated.push('{"v":1,"runId":"r4","seq":100000,"type":"TRUNCAT'); // partial line
  const badRep = analyzeAuditLog(mutated, {ledgerDigest: '0000deadbeef'});
  assert.equal(badRep.partialLines, 1);
  assert.ok(badRep.seqGaps.length >= 1);
  assert.ok(badRep.keyContentConflicts.length >= 1);
  assert.equal(badRep.checkpointDigestMismatch, true);
  assert.equal(badRep.disrupted, true);
  // Existing ledger file was NEVER rewritten or modified by analysis
  assert.equal(fs.readFileSync(ledgerFile, 'utf8'), ledgerRawBefore);

  // Disk retention & rotation cap check
  const dirRot = fs.mkdtempSync(path.join(os.tmpdir(), 'p1a-rot-'));
  t.after(() => fs.rmSync(dirRot, {recursive: true, force: true}));
  const rotAudit = new ReversalAudit({directory: dirRot, maxFileBytes: 1024, maxFiles: 3, flushMs: 60_000});
  for (let i = 0; i < 60; i++) {
    rotAudit.onStreamEvent({type: 'WS_RAW_ROW', connGen: 1, subSeq: 1, frameSeq: i + 1, rowIdx: 0, contract: 'ETH_USDT', tracked: true, hasMarkField: true, markRaw: '100', markVal: 100, hasLastField: true, lastRaw: '100', lastVal: 100, exchangeTimeRaw: T + i * 1000, receivedAt: T + i * 1000, skipReason: null, at: T + i * 1000});
    if (i % 4 === 3) await rotAudit.flushAsync();
  }
  await rotAudit.flushAsync();
  rotAudit.stop();
  const segFiles = fs.readdirSync(path.join(dirRot, AUDIT_DIR_NAME)).filter(f => /^audit-\d{6}\.jsonl$/.test(f));
  assert.ok(segFiles.length <= 3, `rotated file count ${segFiles.length} exceeded maxFiles=3`);
});

test('Pillar 4 core proof: 128-step workload has 0 diffs across OFF vs ON vs FAULT vs per-step RESTART on all 10 books + latency p95/p99', async t => {
  const mkDir = tag => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), `p1a-inv-${tag}-`));
    t.after(() => fs.rmSync(d, {recursive: true, force: true}));
    return d;
  };
  const dOff = mkDir('off'), dOn = mkDir('on'), dFault = mkDir('fault'), dRestart = mkDir('restart');

  // Build deterministic 128-step synthetic scenario covering longs, shorts, BTC-range, adds,
  // stops, trails, limit fills, 30m expirations, 70s timeouts, day stop, midnight reset, gaps & duplicate candidates.
  const steps = [];
  const syms = ['AAAUSDT', 'BBBUSDT', 'CCCUSDT', 'DDDUSDT', 'EEEUSDT'];
  let clock = T;
  for (let round = 0; round < 16; round++) {
    const base = clock + round * (2 * H);
    const sym = syms[round % syms.length];
    const dir = round % 3 === 0 ? 'SHORT' : 'LONG';
    const d = dir === 'LONG' ? 1 : -1;
    const btcOnly = round % 4 === 3;
    steps.push({kind: 'tick', now: base + 4 * S, signals: [
      signal(sym, base, {direction: dir, trend4h: btcOnly ? 'down' : 'range', btcTrend4h: 'range', score: {score: 78 + (round % 15)}}),
      signal(sym, base, {at: base + 3 * S, direction: dir, score: {score: 95}}), // duplicate candidate
    ]});
    // Entry quote
    steps.push({kind: 'quote', symbol: sym, q: quote(base + 10 * S, 100), now: base + 10 * S});
    if (round % 3 === 0) {
      // Pullback for limit fill then favorable exit
      steps.push({kind: 'quote', symbol: sym, q: quote(base + 12 * S, 100 - 2.2 * d), now: base + 12 * S});
      steps.push({kind: 'quote', symbol: sym, q: quote(base + 15 * S, 100 + 2.5 * d), now: base + 15 * S});
      steps.push({kind: 'quote', symbol: sym, q: quote(base + 17 * S, 100 + 1.5 * d), now: base + 17 * S});
      steps.push({kind: 'quote', symbol: sym, q: quote(base + 19 * S, 100 + 1.4 * d), now: base + 19 * S});
    } else if (round % 3 === 1) {
      // Adverse move -> add -> stop
      steps.push({kind: 'quote', symbol: sym, q: quote(base + 12 * S, 100 - 3.2 * d), now: base + 12 * S});
      steps.push({kind: 'quote', symbol: sym, q: quote(base + 14 * S, 100 - 3.3 * d), now: base + 14 * S});
      steps.push({kind: 'quote', symbol: sym, q: quote(base + 16 * S, 100 - 10 * d), now: base + 16 * S});
      steps.push({kind: 'quote', symbol: sym, q: quote(base + 18 * S, 100 - 11 * d), now: base + 18 * S});
    } else {
      // Holding gap >15s + 30m limit expiration + timer tick
      steps.push({kind: 'quote', symbol: sym, q: quote(base + 30 * S, 100 + 1.8 * d), now: base + 30 * S});
      steps.push({kind: 'quote', symbol: sym, q: quote(base + 32 * S, 100 + 1.1 * d), now: base + 32 * S});
      steps.push({kind: 'quote', symbol: sym, q: quote(base + 34 * S, 100 + 1.0 * d), now: base + 34 * S});
      steps.push({kind: 'tick', now: base + 31 * M, signals: []});
    }
    // Stale/duplicate rejected quote + flush boundary check
    steps.push({kind: 'quote', symbol: sym, q: quote(base + 10 * S, 99), now: base + 31 * M + S});
    steps.push({kind: 'tick', now: base + 35 * M, signals: []});
  }
  assert.ok(steps.length >= 113, `expected >= 113 synthetic steps, got ${steps.length}`);

  async function execute(dir, mode) {
    let audit = null;
    if (mode === 'ON' || mode === 'RESTART') {
      audit = new ReversalAudit({directory: dir, runId: `run-${mode}`, flushMs: 60_000});
    } else if (mode === 'FAULT') {
      audit = new ReversalAudit({
        directory: dir,
        runId: 'run-FAULT',
        maxQueue: 4,
        flushMs: 60_000,
        fsOps: {
          mkdir: (d, o) => fs.promises.mkdir(d, o),
          appendFile: async () => { throw Object.assign(Error('injected EIO'), {code: 'EIO'}); },
          stat: f => fs.promises.stat(f),
          readdir: d => fs.promises.readdir(d),
          unlink: f => fs.promises.unlink(f),
          statfs: async () => ({bavail: 1, bsize: 4096}),
        },
      });
    }
    let paper = new ReversalPaper({directory: dir, audit});
    paper.tick({now: T - B, fx: 1500});
    const latenciesUs = [];
    for (const step of steps) {
      const t0 = performance.now();
      if (step.kind === 'tick') paper.tick({now: step.now, fx: 1500, signals: step.signals});
      else paper.onQuote(step.symbol, step.q, step.now);
      latenciesUs.push((performance.now() - t0) * 1000);
      if (mode === 'RESTART') {
        paper.flush();
        await paper.saved();
        paper = new ReversalPaper({directory: dir, audit});
      }
      if (mode === 'FAULT' && latenciesUs.length % 10 === 0) await audit.flushAsync();
    }
    paper.flush();
    await paper.saved();
    if (audit) { await audit.flushAsync(); audit.stop(); }
    const fileContent = fs.readFileSync(path.join(dir, REVERSAL_FILE), 'utf8');
    latenciesUs.sort((a, b) => a - b);
    const p95 = latenciesUs[Math.floor(latenciesUs.length * 0.95)];
    const p99 = latenciesUs[Math.floor(latenciesUs.length * 0.99)];
    return {status: paper.status(), digest: JSON.parse(fileContent).digest, auditStatus: audit?.status() ?? null, p95, p99};
  }

  const rOff = await execute(dOff, 'OFF');
  const rOn = await execute(dOn, 'ON');
  const rFault = await execute(dFault, 'FAULT');
  const rRestart = await execute(dRestart, 'RESTART');

  // 0-diff invariance across ALL 10 books + exact persisted digest equality
  assert.equal(Object.keys(rOff.status.books).length, Object.keys(ARMS).length);
  assert.deepEqual(rOn.status, rOff.status, 'ON vs OFF must have 0 diff');
  assert.deepEqual(rFault.status, rOff.status, 'FAULT vs OFF must have 0 diff');
  assert.deepEqual(rRestart.status, rOff.status, 'RESTART vs OFF must have 0 diff');
  assert.equal(rOn.digest, rOff.digest, 'persisted checkpoint digest ON === OFF');
  assert.equal(rFault.digest, rOff.digest, 'persisted checkpoint digest FAULT === OFF');
  assert.equal(rRestart.digest, rOff.digest, 'persisted checkpoint digest RESTART === OFF');

  // Audit recorded clean contiguous log in ON, and captured drops/errors in FAULT
  const onReport = analyzeAuditLog(readAllAuditLines(dOn), {ledgerDigest: rOn.digest});
  assert.equal(onReport.disrupted, false);
  assert.equal(onReport.checkpointDigestMismatch, false);
  assert.equal(rOn.auditStatus.dropped.queueFull, 0);
  assert.equal(rOn.auditStatus.writeErrors, 0);
  assert.ok(rFault.auditStatus.dropped.queueFull + rFault.auditStatus.dropped.diskLow + rFault.auditStatus.dropped.writeFailed > 0);
  assert.equal(rFault.auditStatus.continuityBroken, true);
});
