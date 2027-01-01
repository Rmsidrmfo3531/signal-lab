// Gate Phase 1A lightweight in-memory summary observation layer.
// Pure one-way passive observer:
//  - NEVER writes files to disk (zero JSONL I/O, zero fs imports)
//  - NEVER mutates ReversalPaper state or repairs/rewrites ledger files
//  - NEVER places orders, reads env/keys, sends Telegram, or performs network/REST calls
//  - Keeps gate_ticker_stream.mjs (real-account shared stream) completely untouched
import {randomUUID} from 'node:crypto';
import {monitorEventLoopDelay} from 'node:perf_hooks';
import {MODEL} from './gate_reversal_engine.mjs';

export const AUDIT_VERSION = 1;
export const ATR_CALC_VERSION = 'atr1h-sma14-v1';
const BAR_MS = 5 * 60_000;
const HOUR_MS = 60 * 60_000;

export const AUDIT_DEFAULTS = Object.freeze({
  gapMs: MODEL.gapMs,
  boundaryBandPct: 0.05,
  eventLoopResolutionMs: 20,
  maxSymbolsTracked: 200,
  maxSymbolsReported: 50,
  maxRecentBoundaries: 10,
  maxRecentExpired: 20,
  maxRecentClosed: 60,
  maxRecentStale: 20,
});

const pos = x => Number.isFinite(x) && x > 0;
const num = x => {
  if (x === null || x === undefined || x === '') return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
};

/**
 * Mirror usableQuote + onQuote guards purely to assign an explicit rejection diagnostic
 * without altering usableQuote's boolean behavior.
 */
export function diagnoseQuoteRejection({q, prev, asOf, now, watched, model = MODEL}) {
  if (!watched) return 'NOT_WATCHED';
  if (!Number.isSafeInteger(now)) return 'NON_INT_NOW';
  if (!(q?.at >= asOf)) return 'BEFORE_ASOF';
  if (!pos(q?.last) && !pos(q?.mark)) return 'INVALID_PRICE_BOTH';
  if (!pos(q?.last)) return 'INVALID_LAST';
  if (!pos(q?.mark)) return 'INVALID_MARK';
  if (!Number.isSafeInteger(q.at)) return 'NON_INT_AT';
  if (q.at <= (prev ?? 0)) return 'DUPLICATE_OR_OLD_TICK';
  if (q.at > now) return 'FUTURE_AT';
  if (now - q.at > model.freshMs) return 'STALE_AT';
  if (Number.isFinite(q.exchangeAt) && q.exchangeAt >= 1e9) {
    const source = q.exchangeAt < 1e11 ? q.exchangeAt * 1000 : q.exchangeAt;
    if (Math.abs(now - source) > model.gapMs) return 'EXCHANGE_SKEW';
  }
  const checkSide = (t, side) => {
    if (!Number.isSafeInteger(t)) return `INVALID_${side}_AT`;
    if (t > q.at) return `FUTURE_${side}_AT`;
    if (t <= (prev ?? 0)) return `OLD_${side}_AT`;
    if (now - t > model.freshMs) return `STALE_${side}_AT`;
    return null;
  };
  const lastErr = checkSide(q.lastAt, 'LAST');
  if (lastErr) return lastErr;
  const markErr = checkSide(q.markAt, 'MARK');
  if (markErr) return markErr;
  return 'ACCEPTED';
}

function validateOhlc(o, h, l, c) {
  return pos(o) && pos(h) && pos(l) && pos(c) && h >= Math.max(o, c) && l <= Math.min(o, c);
}

/**
 * Exact SMA(14) True Range / last close (%) on 15 contiguous hourly buckets ending at hourBoundary.
 * Preserves IEEE-754 raw value without arbitrary rounding or tolerance.
 */
function computeStrictAtr1h(hourlyBuckets) {
  if (!Array.isArray(hourlyBuckets) || hourlyBuckets.length !== 15) return null;
  for (let i = 0; i < 15; i++) {
    const b = hourlyBuckets[i];
    if (!validateOhlc(b.o, b.h, b.l, b.c)) return null;
    if (i > 0 && b.t - hourlyBuckets[i - 1].t !== HOUR_MS) return null;
  }
  let trSum = 0;
  for (let i = 1; i < 15; i++) {
    const cur = hourlyBuckets[i], prevClose = hourlyBuckets[i - 1].c;
    const tr = Math.max(cur.h - cur.l, Math.abs(cur.h - prevClose), Math.abs(cur.l - prevClose));
    if (!Number.isFinite(tr) || tr < 0) return null;
    trSum += tr;
  }
  const lastClose = hourlyBuckets[14].c;
  const raw = (trSum / 14) / lastClose * 100;
  if (!Number.isFinite(raw)) return null;
  return {
    raw,
    rawStr: raw.toPrecision(17),
    lastClose,
    lastCloseStr: String(hourlyBuckets[14].cStr ?? hourlyBuckets[14].c),
    buckets: hourlyBuckets,
  };
}

function buildHourlyFrom5m(rows, hourBoundary, minPerHour = 12) {
  const start = hourBoundary - 15 * HOUR_MS;
  const map = new Map();
  let duplicates = 0;
  let ohlcInvalid = 0;
  let offGrid = 0;
  const seenTimes = new Set();
  for (const r of rows) {
    const t = Array.isArray(r) ? Number(r[0]) : Number(r?.t);
    if (!Number.isSafeInteger(t) || t < start || t >= hourBoundary) continue;
    if (t % BAR_MS !== 0) { offGrid++; continue; }
    if (seenTimes.has(t)) { duplicates++; continue; }
    seenTimes.add(t);
    const oStr = Array.isArray(r) ? String(r[1]) : String(r.o);
    const hStr = Array.isArray(r) ? String(r[2]) : String(r.h);
    const lStr = Array.isArray(r) ? String(r[3]) : String(r.l);
    const cStr = Array.isArray(r) ? String(r[4]) : String(r.c);
    const o = Number(oStr), h = Number(hStr), l = Number(lStr), c = Number(cStr);
    if (!validateOhlc(o, h, l, c)) { ohlcInvalid++; continue; }
    const hb = Math.floor(t / HOUR_MS) * HOUR_MS;
    let bucket = map.get(hb);
    if (!bucket) {
      bucket = {t: hb, o, h, l, c, oStr, hStr, lStr, cStr, n: 0, firstT: t, lastT: t};
      map.set(hb, bucket);
    } else {
      if (t < bucket.firstT) { bucket.o = o; bucket.oStr = oStr; bucket.firstT = t; }
      if (t > bucket.lastT) { bucket.c = c; bucket.cStr = cStr; bucket.lastT = t; }
      if (h > bucket.h) { bucket.h = h; bucket.hStr = hStr; }
      if (l < bucket.l) { bucket.l = l; bucket.lStr = lStr; }
    }
    bucket.n++;
  }
  const ordered = [];
  let minBars = Infinity, maxBars = 0, completeHours = 0;
  for (let i = 0; i < 15; i++) {
    const hb = start + i * HOUR_MS;
    const b = map.get(hb);
    const count = b?.n ?? 0;
    if (count < minBars) minBars = count;
    if (count > maxBars) maxBars = count;
    if (b && count >= minPerHour) { completeHours++; ordered.push(b); }
  }
  const calc = ordered.length === 15 && duplicates === 0 && ohlcInvalid === 0 && offGrid === 0
    ? computeStrictAtr1h(ordered)
    : null;
  return {
    calc,
    hourlyCount: completeHours,
    totalUnique5mInWindow: seenTimes.size,
    barsPerHourMin: minBars === Infinity ? 0 : minBars,
    barsPerHourMax: maxBars,
    duplicates,
    ohlcInvalid,
    offGrid,
  };
}

function buildStrictHourlyFromRaw1h(hourlyRows, hourBoundary) {
  if (!Array.isArray(hourlyRows) || !hourlyRows.length) return null;
  const start = hourBoundary - 15 * HOUR_MS;
  const map = new Map();
  let duplicates = 0, ohlcInvalid = 0;
  for (const r of hourlyRows) {
    const t = Array.isArray(r) ? Number(r[0]) : Number(r?.t);
    if (!Number.isSafeInteger(t) || t < start || t >= hourBoundary) continue;
    if (map.has(t)) { duplicates++; continue; }
    const oStr = Array.isArray(r) ? String(r[1]) : String(r.o);
    const hStr = Array.isArray(r) ? String(r[2]) : String(r.h);
    const lStr = Array.isArray(r) ? String(r[3]) : String(r.l);
    const cStr = Array.isArray(r) ? String(r[4]) : String(r.c);
    const o = Number(oStr), h = Number(hStr), l = Number(lStr), c = Number(cStr);
    if (!validateOhlc(o, h, l, c)) { ohlcInvalid++; continue; }
    map.set(t, {t, o, h, l, c, oStr, hStr, lStr, cStr, n: 1});
  }
  const ordered = [];
  for (let i = 0; i < 15; i++) {
    const b = map.get(start + i * HOUR_MS);
    if (b) ordered.push(b);
  }
  const calc = ordered.length === 15 && duplicates === 0 && ohlcInvalid === 0
    ? computeStrictAtr1h(ordered)
    : null;
  return {calc, hourlyCount: ordered.length, duplicates, ohlcInvalid};
}

/**
 * Whether the ledger's own enrichment (gate_reversal_signals.mjs) was given the stream's candles and could use them.
 * Rows lying in the cache are not enough: a degraded, unverified or quarantined cache answers null, and the last candle
 * must be the signal's own.
 */
function ledgerUsedStream(diag, close, hourBoundary, reference) {
  const rows = diag?.rowsUpToClose;
  if (diag?.rawStatus !== 'OK' || !(diag.contiguous >= 192) || !Array.isArray(rows) || rows.length < 192) return false;
  const last = rows[rows.length - 1];
  if (last[0] !== close - BAR_MS || !(Math.abs(last[4] / reference - 1) < 1e-6)) return false;
  return rows.filter(r => r[0] < hourBoundary).slice(-180).every(r => [1, 2, 3, 4].every(i => pos(r[i])));
}

/**
 * Pure read-only ATR observation snapshot at signal decision time.
 * Distinguishes 4 verification levels, identifies scanner vs 5m source, diagnoses A08 cache
 * insufficiency across all 12 5m slots, and preserves A09 floating-point boundary raw values.
 */
export function inspectAtrObservation({
  signal,
  close,
  cacheDiag = null,
  bars = null,
  hourlyRows = null,
  existingAtr1h = null,
  boundaryBandPct = AUDIT_DEFAULTS.boundaryBandPct,
}) {
  const hourBoundary = Math.floor(close / HOUR_MS) * HOUR_MS;
  const barsAfterHour = Math.floor((close - hourBoundary) / BAR_MS);
  const required5mCount = 180 + barsAfterHour;
  const scannerRaw = signal?.signalAtr1hPct;
  const scannerNum = num(scannerRaw);
  const scannerValueZero = scannerNum === 0;
  const scannerValueMissing = scannerRaw === null || scannerRaw === undefined || scannerRaw === '';

  let existingSource = 'NONE';
  if (pos(scannerRaw)) existingSource = 'SCANNER';
  else if (pos(existingAtr1h)) {
    existingSource = ledgerUsedStream(cacheDiag, close, hourBoundary, signal?.candle?.close) ? 'STREAM_5M' : 'PAPER_BARS';
  }

  const raw1h = buildStrictHourlyFromRaw1h(hourlyRows, hourBoundary);
  const streamRows = Array.isArray(cacheDiag?.rowsUpToClose) ? cacheDiag.rowsUpToClose : [];
  const paperRows = Array.isArray(bars?.get?.(signal?.symbol)) ? bars.get(signal.symbol) : [];
  const from5mStream = streamRows.length ? buildHourlyFrom5m(streamRows, hourBoundary, 12) : null;
  const from5mPaper = !from5mStream?.calc && paperRows.length ? buildHourlyFrom5m(paperRows, hourBoundary, 12) : null;
  const best5m = from5mStream?.calc ? {source: 'STREAM_5M', ...from5mStream}
    : from5mPaper?.calc ? {source: 'PAPER_BARS', ...from5mPaper}
      : from5mStream ? {source: 'STREAM_5M', ...from5mStream}
        : from5mPaper ? {source: 'PAPER_BARS', ...from5mPaper}
          : null;

  let cacheCause = 'CAUSE_UNKNOWN';
  if (!cacheDiag) {
    cacheCause = 'CAUSE_UNKNOWN';
  } else if (cacheDiag.disabled || cacheDiag.degraded || !cacheDiag.trusted || cacheDiag.quarantined) {
    cacheCause = 'CAUSE_UNKNOWN';
  } else if (cacheDiag.rawStatus === 'AHEAD') {
    cacheCause = 'CACHE_AHEAD_OF_SIGNAL';
  } else if (from5mStream?.calc) {
    cacheCause = cacheDiag.contiguous < 192 ? 'CACHE_RANGE_INSUFFICIENT' : 'OK';
  } else if (['EMPTY', 'STALE', 'SHORT', 'GAP', 'OK'].includes(cacheDiag.rawStatus)) {
    cacheCause = 'ACTUAL_MISSING';
  }

  let verificationLevel = 'INSUFFICIENT_DATA';
  let verifiedCalc = null;
  if (raw1h?.calc) {
    verificationLevel = 'RAW_1H_CONFIRMED';
    verifiedCalc = raw1h.calc;
  } else if (best5m?.calc) {
    verificationLevel = 'INDEPENDENT_5M_COMPUTED';
    verifiedCalc = best5m.calc;
  } else if (pos(scannerRaw)) {
    verificationLevel = 'SCANNER_VALUE_ONLY';
  }

  const independentRaw = verifiedCalc?.raw ?? null;
  const compareRaw = independentRaw ?? (pos(existingAtr1h) ? existingAtr1h : null);
  const rounded2dp = compareRaw !== null ? Number(compareRaw.toFixed(2)) : null;
  const existingGe3 = pos(existingAtr1h) ? existingAtr1h >= 3 : null;
  const independentGe3 = independentRaw !== null ? independentRaw >= 3 : null;
  const rounded2dpGe3 = rounded2dp !== null ? rounded2dp >= 3 : null;
  // Two questions: do two sources disagree about 3%, and does showing one value with two decimals change its side?
  const judgmentMismatch = existingGe3 !== null && independentGe3 !== null && existingGe3 !== independentGe3;
  const roundingFlip = compareRaw !== null && (compareRaw >= 3) !== rounded2dpGe3;
  const boundaryCase = (compareRaw !== null && Math.abs(compareRaw - 3) <= boundaryBandPct) ||
    (pos(existingAtr1h) && Math.abs(existingAtr1h - 3) <= boundaryBandPct) ||
    rounded2dp === 3 ||
    roundingFlip ||
    judgmentMismatch;

  return {
    calcVersion: ATR_CALC_VERSION,
    decisionTime: {
      hourBoundary,
      close,
      barsAfterHour,
      required5mCount,
      existingAtr1h: pos(existingAtr1h) ? existingAtr1h : null,
      existingAtr1hStr: pos(existingAtr1h) ? existingAtr1h.toPrecision(17) : null,
      existingSource,
      scannerValueRaw: scannerRaw ?? null,
      scannerValueZero,
      scannerValueMissing,
      verificationLevel,
      cacheCause,
      raw1hCount: raw1h?.hourlyCount ?? 0,
      raw1hRaw: raw1h?.calc?.raw ?? null,
      raw1hRawStr: raw1h?.calc?.rawStr ?? null,
      verifiedRaw: verifiedCalc?.raw ?? null,
      verifiedRawStr: verifiedCalc?.rawStr ?? null,
      independent5mSource: best5m?.source ?? null,
      independent5mRaw: best5m?.calc?.raw ?? null,
      independent5mRawStr: best5m?.calc?.rawStr ?? null,
      independent5mHourlyCount: best5m?.hourlyCount ?? 0,
      existingGe3,
      independentGe3,
      rounded2dp,
      rounded2dpGe3,
      judgmentMismatch,
      roundingFlip,
      boundaryCase,
      boundaryRawBuckets: boundaryCase && verifiedCalc?.buckets
        ? verifiedCalc.buckets.map(b => ({t: b.t, o: b.oStr, h: b.hStr, l: b.lStr, c: b.cStr, n: b.n}))
        : null,
    },
    postHoc: null,
  };
}

function spanTracker(startAt) {
  return {
    startedAt: startAt,
    endedAt: null,
    ticks: 0,
    lastTickAt: startAt,
    gapsOver15s: 0,
    gapsExact15s: 0,
    maxGapMs: 0,
  };
}

function advanceSpan(span, tickAt, gapMs) {
  if (!span || !Number.isSafeInteger(tickAt)) return;
  const delta = span.lastTickAt !== null ? tickAt - span.lastTickAt : 0;
  if (delta > span.maxGapMs) span.maxGapMs = delta;
  if (delta > gapMs) span.gapsOver15s++;
  else if (delta === gapMs) span.gapsExact15s++;
  span.ticks++;
  span.lastTickAt = tickAt;
}

function closeSpan(span, endAt, gapMs) {
  if (!span) return null;
  span.endedAt = endAt;
  if (span.lastTickAt !== null && Number.isSafeInteger(endAt) && endAt > span.lastTickAt) {
    const tail = endAt - span.lastTickAt;
    if (tail > span.maxGapMs) span.maxGapMs = tail;
    if (tail > gapMs) span.gapsOver15s++;
    else if (tail === gapMs) span.gapsExact15s++;
  }
  return {...span};
}

function classifyOrderCompleteness({order, endAt, gapMs}) {
  const unknownReasons = [];
  if (order.preAudit) unknownReasons.push('PRE_AUDIT_START');
  if (order.inboxSpan && order.inboxSpan.ticks === 0 && !order.tEntryFillAt) unknownReasons.push('NO_TICK_IN_INBOX_WAIT');
  if (order.pendingSpan && order.pendingSpan.ticks === 0 && order.tPendingAt !== null) unknownReasons.push('NO_TICK_IN_PENDING_WAIT');
  if (order.holdingSpan && order.holdingSpan.ticks === 0 && order.tEntryFillAt !== null && endAt - order.tEntryFillAt > gapMs) {
    unknownReasons.push('NO_TICK_IN_HOLDING');
  }
  if (!Number.isSafeInteger(order.tSignalClose) || !Number.isSafeInteger(order.tRegistered)) {
    unknownReasons.push('MISSING_SIGNAL_TIMESTAMPS');
  }
  const confirmedGaps =
    (order.inboxSpan?.gapsOver15s ?? 0) +
    (order.pendingSpan?.gapsOver15s ?? 0) +
    (order.holdingSpan?.gapsOver15s ?? 0);
  const confirmedGap = confirmedGaps > 0;
  let status;
  if (confirmedGap) status = 'CONFIRMED_GAP';
  else if (unknownReasons.length > 0) status = 'UNKNOWN';
  else status = 'COMPLETE';
  return {
    status,
    confirmedGap,
    confirmedGaps,
    overlapUnknown: confirmedGap && unknownReasons.length > 0,
    unknownReasons,
  };
}

const emptyDenom = () => ({total: 0, complete: 0, confirmedGap: 0, confirmedGapOverlapUnknown: 0, unknown: 0});
const emptySymbolStats = () => ({
  accepted: 0,
  sameMsTicks: 0,
  splitMarkLastTicks: 0,
  gapsOver15s: 0,
  gapsExact15s: 0,
  maxGapMs: 0,
  afterRestartGapsOver15s: 0,
  afterRestartMaxGapMs: 0,
});

export class ReversalAudit {
  #now;
  #opts;
  #runId;
  #observedFromAt;
  #seq = 0;
  #elMonitor = null;
  #elResolutionMs;
  #elLastResetAt;
  #lastValidTickBySymbol = new Map();
  #restartPendingSymbols = new Map(); // symbol -> checkpoint last tickAt (or null)
  #bySymbol = new Map();
  #inboxMeta = new Map();
  #activeOrders = new Map();
  #preAuditAttached = {inbox: 0, open: 0, pending: 0};
  #denominators = {closed: emptyDenom(), expired: emptyDenom()};
  #byBookDenominators = new Map();
  #observerErrors = 0;
  #quotes = {
    total: 0,
    accepted: 0,
    rejected: 0,
    sameMsTicks: 0,
    splitMarkLastTicks: 0,
    gapsOver15s: 0,
    gapsExact15s: 0,
    maxGapMs: 0,
    afterRestartGapsOver15s: 0,
    afterRestartMaxGapMs: 0,
  };
  #quoteRejects = {};
  #skips = {};
  #scanTimers = {total: 0, gapsOver15s: 0, gapsExact15s: 0, maxGapMs: 0};
  #signals = {total: 0, accepted: 0, rejected: 0, seenDuplicates: 0};
  #expirations = {
    inbox: 0,
    pending: 0,
    crossSymbol: 0,
    boundaryBefore1ms: 0,
    boundaryExact0ms: 0,
    boundaryAfter1ms: 0,
    noTickDuringWait: 0,
    lateOver15s: 0,
    lateMaxMs: 0,
  };
  #recentExpired = [];
  #recentStale = [];
  #recentClosed = [];
  #orderRejects = {};
  #atrLevels = {};
  #atrSources = {};
  #atrCacheCauses = {};
  #atrBoundaryCount = 0;
  #atrBoundaryMismatchCount = 0;
  #atrRoundingFlips = 0;
  #atrReadFailed = 0;
  #recentBoundaries = [];
  #lastCheckpoint = null;

  constructor({
    runId = null,
    observedFromAt = null,
    now = () => Date.now(),
    eventLoopMonitor = true,
    eventLoopResolutionMs = AUDIT_DEFAULTS.eventLoopResolutionMs,
    ...opts
  } = {}) {
    this.#now = now;
    this.#opts = {...AUDIT_DEFAULTS, eventLoopResolutionMs, ...opts};
    this.#runId = runId ?? randomUUID();
    this.#observedFromAt = observedFromAt ?? now();
    this.#elResolutionMs = Math.max(1, Number(eventLoopResolutionMs) || AUDIT_DEFAULTS.eventLoopResolutionMs);
    this.#elLastResetAt = this.#observedFromAt;
    if (eventLoopMonitor === true) {
      try {
        const h = monitorEventLoopDelay({resolution: this.#elResolutionMs});
        h.enable();
        this.#elMonitor = h;
      } catch {
        this.#elMonitor = null;
      }
    } else if (eventLoopMonitor && typeof eventLoopMonitor.percentile === 'function') {
      this.#elMonitor = eventLoopMonitor;
    }
  }

  get runId() { return this.#runId; }
  get observedFromAt() { return this.#observedFromAt; }
  get seq() { return this.#seq; }

  #inc(dict, key) { dict[key] = (dict[key] ?? 0) + 1; }

  #keep(list, row, max) { list.push(row); if (list.length > max) list.shift(); }

  /** With no signal and no order left the ledger stops watching the coin, so the time until it is chosen again is not a
   * quote gap (nor a restart gap): the next first quote has nothing to be compared with. */
  #release(symbol) {
    for (const x of this.#inboxMeta.values()) if (x.symbol === symbol) return;
    for (const x of this.#activeOrders.values()) if (x.symbol === symbol) return;
    this.#lastValidTickBySymbol.delete(symbol);
    this.#restartPendingSymbols.delete(symbol);
  }

  #symbolStats(symbol) {
    if (!symbol) return null;
    let st = this.#bySymbol.get(symbol);
    if (!st) {
      if (this.#bySymbol.size >= this.#opts.maxSymbolsTracked) {
        // Evict the lowest-signal symbol with zero gaps so high-gap coins are never dropped.
        let evictKey = null;
        for (const [k, v] of this.#bySymbol) {
          if (v.gapsOver15s === 0 && v.afterRestartGapsOver15s === 0) { evictKey = k; break; }
        }
        if (!evictKey) evictKey = this.#bySymbol.keys().next().value;
        if (evictKey) this.#bySymbol.delete(evictKey);
      }
      st = emptySymbolStats();
      this.#bySymbol.set(symbol, st);
    }
    return st;
  }

  /** Read event-loop delay histogram (subtracting resolutionMs) and optionally reset for report intervals. */
  sampleEventLoop({reset = false} = {}) {
    const h = this.#elMonitor;
    const resMs = this.#elResolutionMs;
    if (!h) {
      return {
        resolutionMs: resMs,
        samples: 0,
        p50Ms: null,
        p95Ms: null,
        p99Ms: null,
        maxMs: null,
        lastResetAt: this.#elLastResetAt,
      };
    }
    const samples = Number(h.count) || 0;
    const adj = ns => Math.max(0, Number(((Number(ns) / 1e6) - resMs).toFixed(2)));
    const snap = samples > 0
      ? {
        resolutionMs: resMs,
        samples,
        p50Ms: adj(h.percentile(50)),
        p95Ms: adj(h.percentile(95)),
        p99Ms: adj(h.percentile(99)),
        maxMs: adj(h.max),
        lastResetAt: this.#elLastResetAt,
      }
      : {
        resolutionMs: resMs,
        samples: 0,
        p50Ms: null,
        p95Ms: null,
        p99Ms: null,
        maxMs: null,
        lastResetAt: this.#elLastResetAt,
      };
    if (reset) {
      try { h.reset(); } catch {}
      this.#elLastResetAt = this.#now();
    }
    return snap;
  }

  stop() {
    if (this.#elMonitor && typeof this.#elMonitor.disable === 'function') {
      try { this.#elMonitor.disable(); } catch {}
    }
  }

  /**
   * Mark pre-existing inbox/open/pending items loaded from an existing checkpoint on startup
   * so Phase 1A never retroactively classifies pre-observation spans as COMPLETE, and
   * separates the first tick after restart from steady-state >15s gaps.
   */
  attachExistingState(state, at = this.#now()) {
    if (!state?.books) return;
    this.#seq++;
    const since = new Map(); // per coin: the earliest registration among what is still open
    const watchedSince = (sym, registered) => since.set(sym, Math.min(since.get(sym) ?? Infinity, registered));
    let preInbox = 0, preOpen = 0, prePending = 0;
    for (const r of state.inbox ?? []) {
      preInbox++;
      watchedSince(r.symbol, r.registered);
      this.#inboxMeta.set(r.key, {
        signalKey: r.key,
        symbol: r.symbol,
        direction: r.direction,
        tSignalClose: r.close,
        tRegistered: r.registered,
        dueAt: r.close + MODEL.quoteTimeoutMs,
        inboxSpan: spanTracker(at),
        preAudit: true,
      });
    }
    for (const [bookId, b] of Object.entries(state.books)) {
      for (const p of b.open ?? []) {
        preOpen++;
        watchedSince(p.symbol, p.registered);
        this.#activeOrders.set(`${bookId}|${p.key}`, {
          bookId,
          signalKey: p.key,
          symbol: p.symbol,
          tSignalClose: p.close,
          tRegistered: p.registered,
          tPendingAt: null,
          tEntryFillAt: p.entryAt,
          inboxSpan: null,
          pendingSpan: null,
          holdingSpan: spanTracker(at),
          preAudit: true,
        });
      }
      for (const o of b.pending ?? []) {
        prePending++;
        const r = o.r;
        watchedSince(r.symbol, r.registered);
        this.#activeOrders.set(`${bookId}|${r.key}`, {
          bookId,
          signalKey: r.key,
          symbol: r.symbol,
          tSignalClose: r.close,
          tRegistered: r.registered,
          tPendingAt: r.registered,
          tEntryFillAt: null,
          dueAt: o.until,
          inboxSpan: null,
          pendingSpan: spanTracker(at),
          holdingSpan: null,
          preAudit: true,
        });
      }
    }
    // The state keeps a coin's last quote after the coin is no longer watched. A quote from before the present registration
    // belongs to an earlier watch: then the first quote after the restart has nothing to be compared with.
    for (const [sym, registered] of since) {
      const last = state.ticks?.[sym];
      if (Number.isSafeInteger(last) && last >= registered) this.#restartPendingSymbols.set(sym, last);
    }
    this.#preAuditAttached = {inbox: preInbox, open: preOpen, pending: prePending};
  }

  onTickSkipped({reason}) {
    this.#seq++;
    this.#inc(this.#skips, reason || 'UNKNOWN');
  }

  onScanTimer({heartbeatGapMs}) {
    this.#seq++;
    this.#scanTimers.total++;
    if (Number.isFinite(heartbeatGapMs) && heartbeatGapMs > 0) {
      if (heartbeatGapMs > this.#scanTimers.maxGapMs) this.#scanTimers.maxGapMs = heartbeatGapMs;
      if (heartbeatGapMs > this.#opts.gapMs) this.#scanTimers.gapsOver15s++;
      else if (heartbeatGapMs === this.#opts.gapMs) this.#scanTimers.gapsExact15s++;
    }
  }

  onSignalCandidateSeenDuplicate() {
    this.#seq++;
    this.#signals.seenDuplicates++;
  }

  onSignalCandidate({signalKey, close, signal, record, accepted, cacheDiag = null, bars = null, hourlyRows = null, readFailed = 0, now}) {
    this.#seq++;
    this.#signals.total++;
    this.#atrReadFailed += readFailed;
    if (accepted) this.#signals.accepted++;
    else this.#signals.rejected++;

    // First of all: the comparison of candles below may fail, the wait for the first price must be on record anyway.
    if (accepted && record) {
      this.#inboxMeta.set(signalKey, {
        signalKey,
        symbol: record.symbol,
        direction: record.direction,
        tSignalClose: close,
        tRegistered: now,
        dueAt: close + MODEL.quoteTimeoutMs,
        inboxSpan: spanTracker(now),
        preAudit: false,
      });
    }

    const atrDiag = inspectAtrObservation({
      signal,
      close,
      cacheDiag,
      bars,
      hourlyRows,
      existingAtr1h: record?.atr1h ?? null,
      boundaryBandPct: this.#opts.boundaryBandPct,
    });
    const d = atrDiag.decisionTime;
    this.#inc(this.#atrLevels, d.verificationLevel);
    this.#inc(this.#atrSources, d.existingSource);
    this.#inc(this.#atrCacheCauses, d.cacheCause);

    if (d.boundaryCase) {
      this.#atrBoundaryCount++;
      if (d.judgmentMismatch) this.#atrBoundaryMismatchCount++;
      if (d.roundingFlip) this.#atrRoundingFlips++;
      this.#recentBoundaries.push({
        at: now,
        symbol: signal?.symbol ?? null,
        close,
        existingAtr1h: d.existingAtr1h,
        existingAtr1hStr: d.existingAtr1hStr,
        existingSource: d.existingSource,
        verificationLevel: d.verificationLevel,
        verifiedRaw: d.verifiedRaw,
        verifiedRawStr: d.verifiedRawStr,
        rounded2dp: d.rounded2dp,
        judgmentMismatch: d.judgmentMismatch,
        roundingFlip: d.roundingFlip,
      });
      if (this.#recentBoundaries.length > this.#opts.maxRecentBoundaries) {
        this.#recentBoundaries.shift();
      }
    }
  }

  onQuoteOutcome({accepted, symbol, q, prev, asOf, now, watched}) {
    this.#seq++;
    if (watched) this.#quotes.total++;
    const symStats = watched ? this.#symbolStats(symbol) : null;

    // Count exact same-1ms quote arrivals (matching duplicateTicks) and split markAt/lastAt ticks (A02).
    const sameMs = Boolean(watched && q && Number.isSafeInteger(q.at) && Number.isSafeInteger(prev) && q.at === prev);
    if (sameMs) {
      this.#quotes.sameMsTicks++;
      if (symStats) symStats.sameMsTicks++;
    }
    const splitMarkLast = Boolean(
      watched && q && Number.isSafeInteger(q.markAt) && Number.isSafeInteger(q.lastAt) && q.markAt !== q.lastAt
    );
    if (splitMarkLast) {
      this.#quotes.splitMarkLastTicks++;
      if (symStats) symStats.splitMarkLastTicks++;
    }

    if (!accepted) {
      if (watched) this.#quotes.rejected++;
      const reason = diagnoseQuoteRejection({q, prev, asOf, now, watched});
      this.#inc(this.#quoteRejects, reason);
      return;
    }

    this.#quotes.accepted++;
    if (symStats) symStats.accepted++;

    // Separate restart-spanning gap (first valid tick after startup on pre-existing symbol) from steady-state gaps.
    if (this.#restartPendingSymbols.has(symbol)) {
      const prevCkpt = this.#restartPendingSymbols.get(symbol);
      this.#restartPendingSymbols.delete(symbol);
      if (Number.isSafeInteger(prevCkpt) && q.at > prevCkpt) {
        const restartGapMs = q.at - prevCkpt;
        if (restartGapMs > this.#quotes.afterRestartMaxGapMs) this.#quotes.afterRestartMaxGapMs = restartGapMs;
        if (symStats && restartGapMs > symStats.afterRestartMaxGapMs) symStats.afterRestartMaxGapMs = restartGapMs;
        if (restartGapMs > this.#opts.gapMs) {
          this.#quotes.afterRestartGapsOver15s++;
          if (symStats) symStats.afterRestartGapsOver15s++;
        }
      }
    } else {
      const prevValidAt = this.#lastValidTickBySymbol.get(symbol) ?? null;
      if (prevValidAt !== null && q.at > prevValidAt) {
        const validGapMs = q.at - prevValidAt;
        if (validGapMs > this.#quotes.maxGapMs) this.#quotes.maxGapMs = validGapMs;
        if (symStats && validGapMs > symStats.maxGapMs) symStats.maxGapMs = validGapMs;
        if (validGapMs > this.#opts.gapMs) {
          this.#quotes.gapsOver15s++;
          if (symStats) symStats.gapsOver15s++;
        } else if (validGapMs === this.#opts.gapMs) {
          this.#quotes.gapsExact15s++;
          if (symStats) symStats.gapsExact15s++;
        }
      }
    }
    this.#lastValidTickBySymbol.set(symbol, q.at);

    // A quote at or after the due time ends the wait, it is not part of it.
    for (const item of this.#inboxMeta.values()) {
      if (item.symbol === symbol && q.at < item.dueAt) advanceSpan(item.inboxSpan, q.at, this.#opts.gapMs);
    }
    for (const order of this.#activeOrders.values()) {
      if (order.symbol !== symbol) continue;
      if (order.holdingSpan) advanceSpan(order.holdingSpan, q.at, this.#opts.gapMs);
      else if (order.pendingSpan && q.at < order.dueAt) advanceSpan(order.pendingSpan, q.at, this.#opts.gapMs);
    }
  }

  #recordExpiryBoundary(deltaMs, noTick, crossSymbol) {
    if (crossSymbol) this.#expirations.crossSymbol++;
    if (noTick) this.#expirations.noTickDuringWait++;
    if (deltaMs === -1) this.#expirations.boundaryBefore1ms++;
    else if (deltaMs === 0) this.#expirations.boundaryExact0ms++;
    else if (deltaMs === 1) this.#expirations.boundaryAfter1ms++;
    if (deltaMs > this.#expirations.lateMaxMs) this.#expirations.lateMaxMs = deltaMs;
    if (deltaMs > this.#opts.gapMs) this.#expirations.lateOver15s++;
  }

  /** One line per order that ended without an entry. Closed trades already have theirs in the ledger's own report. */
  #expired({bookId, record, dueAt, actualProcessedAt, span, comp, reason}) {
    this.#keep(this.#recentExpired, {
      bookId, symbol: record.symbol, direction: record.direction, close: record.close, reason, dueAt, processedAt: actualProcessedAt,
      lateMs: Math.max(0, actualProcessedAt - dueAt), ticks: span?.ticks ?? null, gapsOver15s: span?.gapsOver15s ?? null,
      maxGapMs: span?.maxGapMs ?? null, status: comp.status,
    }, this.#opts.maxRecentExpired);
  }

  onInboxExpired({record, trigger, scheduledExpireAt, actualProcessedAt}) {
    this.#seq++;
    this.#expirations.inbox++;
    const meta = this.#inboxMeta.get(record.key) ?? null;
    this.#inboxMeta.delete(record.key);
    // Handled late is not the same as no quotes: the wait ends when it was due, the lateness is counted apart.
    const endAt = Math.min(actualProcessedAt, scheduledExpireAt);
    const closedInbox = closeSpan(meta?.inboxSpan ?? null, endAt, this.#opts.gapMs);
    const comp = classifyOrderCompleteness({
      order: {
        preAudit: meta?.preAudit ?? true,
        tSignalClose: record.close,
        tRegistered: record.registered,
        tPendingAt: null,
        tEntryFillAt: null,
        inboxSpan: closedInbox,
        pendingSpan: null,
        holdingSpan: null,
      },
      endAt,
      gapMs: this.#opts.gapMs,
    });
    this.#countDenom(this.#denominators.expired, comp);
    const cross = Boolean(trigger?.kind === 'QUOTE_EVENT' && trigger.symbol && trigger.symbol !== record.symbol);
    this.#recordExpiryBoundary(actualProcessedAt - scheduledExpireAt, (closedInbox?.ticks ?? 0) === 0, cross);
    this.#expired({bookId: null, record, dueAt: scheduledExpireAt, actualProcessedAt, span: closedInbox, comp, reason: 'NO_QUOTE_70S'});
    this.#release(record.symbol);
  }

  onOrderRejected({bookId = null, record = null, reason, at = null, blockedBy = null}) {
    this.#seq++;
    this.#inc(this.#orderRejects, reason || 'UNKNOWN');
    if (reason === 'STALE_POSITION') this.#keep(this.#recentStale, {bookId, symbol: record?.symbol ?? null, at, blockedBy}, this.#opts.maxRecentStale);
  }

  onOrderPending({bookId, record, until, at}) {
    this.#seq++;
    const inbox = this.#inboxMeta.get(record.key) ?? null;
    const closedInbox = inbox?.inboxSpan ? closeSpan({...inbox.inboxSpan}, at, this.#opts.gapMs) : null;
    this.#activeOrders.set(`${bookId}|${record.key}`, {
      bookId,
      signalKey: record.key,
      symbol: record.symbol,
      tSignalClose: record.close,
      tRegistered: record.registered,
      tPendingAt: at,
      tEntryFillAt: null,
      dueAt: until,
      inboxSpan: closedInbox,
      pendingSpan: spanTracker(at),
      holdingSpan: null,
      preAudit: inbox?.preAudit ?? true,
    });
  }

  onOrderOpened({bookId, record, fromPending = false, at}) {
    this.#seq++;
    const key = `${bookId}|${record.key}`;
    let tracker = this.#activeOrders.get(key);
    if (tracker && fromPending) {
      tracker.pendingSpan = closeSpan(tracker.pendingSpan, at, this.#opts.gapMs);
      tracker.tEntryFillAt = at;
      tracker.holdingSpan = spanTracker(at);
    } else {
      const inbox = this.#inboxMeta.get(record.key) ?? null;
      const closedInbox = inbox?.inboxSpan ? closeSpan({...inbox.inboxSpan}, at, this.#opts.gapMs) : null;
      tracker = {
        bookId,
        signalKey: record.key,
        symbol: record.symbol,
        tSignalClose: record.close,
        tRegistered: record.registered,
        tPendingAt: null,
        tEntryFillAt: at,
        inboxSpan: closedInbox,
        pendingSpan: null,
        holdingSpan: spanTracker(at),
        preAudit: inbox?.preAudit ?? true,
      };
      this.#activeOrders.set(key, tracker);
    }
  }

  onInboxSubmitted(signalKey) {
    const symbol = this.#inboxMeta.get(signalKey)?.symbol;
    this.#inboxMeta.delete(signalKey);
    if (symbol) this.#release(symbol); // every book refused it
  }

  onOrderAction() {
    this.#seq++;
  }

  onPendingExpired({bookId, order, reason = null, trigger, actualProcessedAt}) {
    this.#seq++;
    this.#expirations.pending++;
    const key = `${bookId}|${order.r.key}`;
    const tracker = this.#activeOrders.get(key) ?? null;
    this.#activeOrders.delete(key);
    const endAt = Math.min(actualProcessedAt, order.until);
    const closedPending = closeSpan(tracker?.pendingSpan ?? null, endAt, this.#opts.gapMs);
    const comp = classifyOrderCompleteness({
      order: {
        preAudit: tracker?.preAudit ?? true,
        tSignalClose: order.r.close,
        tRegistered: order.r.registered,
        tPendingAt: tracker?.tPendingAt ?? order.r.registered,
        tEntryFillAt: null,
        inboxSpan: tracker?.inboxSpan ?? null,
        pendingSpan: closedPending,
        holdingSpan: null,
      },
      endAt,
      gapMs: this.#opts.gapMs,
    });
    this.#countDenom(this.#denominators.expired, comp);
    this.#countBookDenom(bookId, 'expired', comp);
    const cross = Boolean(trigger?.kind === 'QUOTE_EVENT' && trigger.symbol && trigger.symbol !== order.r.symbol);
    this.#recordExpiryBoundary(actualProcessedAt - order.until, (closedPending?.ticks ?? 0) === 0, cross);
    this.#expired({bookId, record: order.r, dueAt: order.until, actualProcessedAt, span: closedPending, comp, reason});
    this.#release(order.r.symbol);
  }

  onOrderClosed({bookId, trade, reason = null, net = null, at}) {
    this.#seq++;
    const key = `${bookId}|${trade.key}`;
    const tracker = this.#activeOrders.get(key) ?? null;
    this.#activeOrders.delete(key);
    const closedHold = closeSpan(tracker?.holdingSpan ?? null, at, this.#opts.gapMs);
    const comp = classifyOrderCompleteness({
      order: {
        preAudit: tracker?.preAudit ?? true,
        tSignalClose: trade.close,
        tRegistered: trade.registered,
        tPendingAt: tracker?.tPendingAt ?? null,
        tEntryFillAt: trade.entryAt,
        inboxSpan: tracker?.inboxSpan ?? null,
        pendingSpan: tracker?.pendingSpan ?? null,
        holdingSpan: closedHold,
      },
      endAt: at,
      gapMs: this.#opts.gapMs,
    });
    this.#countDenom(this.#denominators.closed, comp);
    this.#countBookDenom(bookId, 'closed', comp);
    // Which trade was complete, not only how many: the ledger's own line knows the gaps while it was held, not those before.
    // `sinceRestart`: the trade was open or waiting when this observer started, so its gaps are only those from then on.
    const wait = [tracker?.inboxSpan, tracker?.pendingSpan].filter(Boolean);
    this.#keep(this.#recentClosed, {
      bookId, symbol: trade.symbol, direction: trade.direction, close: trade.close, entryAt: trade.entryAt, exitAt: at, reason, net,
      status: comp.status, overlapUnknown: comp.overlapUnknown ?? false, sinceRestart: tracker?.preAudit ?? true,
      waitGaps: wait.length ? wait.reduce((n, x) => n + x.gapsOver15s, 0) : null, waitMaxMs: wait.length ? Math.max(...wait.map(x => x.maxGapMs)) : null,
      holdGaps: closedHold?.gapsOver15s ?? null, holdMaxMs: closedHold?.maxGapMs ?? null,
    }, this.#opts.maxRecentClosed);
    this.#release(trade.symbol);
  }

  onObserverError() {
    this.#observerErrors++;
  }

  #countBookDenom(bookId, kind, comp) {
    if (!bookId) return;
    let entry = this.#byBookDenominators.get(bookId);
    if (!entry) {
      entry = {closed: emptyDenom(), expired: emptyDenom()};
      this.#byBookDenominators.set(bookId, entry);
    }
    this.#countDenom(entry[kind], comp);
  }

  #countDenom(denom, comp) {
    denom.total++;
    if (comp.status === 'COMPLETE') denom.complete++;
    else if (comp.status === 'CONFIRMED_GAP') {
      denom.confirmedGap++;
      if (comp.overlapUnknown) denom.confirmedGapOverlapUnknown++;
    } else denom.unknown++;
  }

  onCheckpointCommit({digest, asOf, persistedAt, pendingCount, openCount, unresolvedCount, mode}) {
    this.#seq++;
    this.#lastCheckpoint = {
      ledgerDigest: digest,
      asOf,
      persistedAt,
      pendingCount,
      openCount,
      unresolvedCount,
      mode,
      observedSeq: this.#seq,
    };
  }

  status({resetEventLoop = false, stream = null} = {}) {
    const bySymbol = [...this.#bySymbol.entries()]
      .map(([symbol, s]) => ({symbol, ...s}))
      .sort((a, b) =>
        (b.gapsOver15s - a.gapsOver15s) ||
        (b.maxGapMs - a.maxGapMs) ||
        (b.afterRestartGapsOver15s - a.afterRestartGapsOver15s) ||
        (b.accepted - a.accepted) ||
        a.symbol.localeCompare(b.symbol)
      )
      .slice(0, this.#opts.maxSymbolsReported);

    const sameMsRatioPct = this.#quotes.total > 0
      ? Number(((this.#quotes.sameMsTicks / this.#quotes.total) * 100).toFixed(2))
      : 0;

    return {
      enabled: true,
      mode: 'summary',
      version: AUDIT_VERSION,
      runId: this.#runId,
      observedFromAt: this.#observedFromAt,
      seq: this.#seq,
      eventLoop: this.sampleEventLoop({reset: resetEventLoop}),
      quotes: {
        ...this.#quotes,
        sameMsRatioPct,
        rejectsByReason: {...this.#quoteRejects},
        skipsByReason: {...this.#skips},
      },
      bySymbol,
      trackedSymbols: this.#bySymbol.size,
      scanTimers: {...this.#scanTimers},
      signals: {...this.#signals},
      expirations: {...this.#expirations, recent: this.#recentExpired.map(x => ({...x}))},
      orderRejects: {...this.#orderRejects},
      stalePositions: this.#recentStale.map(x => ({...x})),
      recentClosed: this.#recentClosed.map(x => ({...x})),
      observerErrors: this.#observerErrors,
      denominators: {
        closed: {...this.#denominators.closed},
        expired: {...this.#denominators.expired},
        byBook: Object.fromEntries(
          [...this.#byBookDenominators.entries()].map(([id, d]) => [id, {closed: {...d.closed}, expired: {...d.expired}}])
        ),
        activeOrders: this.#activeOrders.size,
        activeInbox: this.#inboxMeta.size,
        preAuditAttached: {...this.#preAuditAttached},
      },
      atr: {
        calcVersion: ATR_CALC_VERSION,
        levels: {...this.#atrLevels},
        sources: {...this.#atrSources},
        cacheCauses: {...this.#atrCacheCauses},
        boundaryCount: this.#atrBoundaryCount,
        boundaryMismatchCount: this.#atrBoundaryMismatchCount,
        roundingMismatchCount: this.#atrRoundingFlips,
        readFailed: this.#atrReadFailed,
        recentBoundaries: this.#recentBoundaries.map(x => ({...x})),
      },
      stream: stream ? {...stream} : null,
      lastCheckpoint: this.#lastCheckpoint ? {...this.#lastCheckpoint} : null,
    };
  }
}
