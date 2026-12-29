// Gate Phase 1A pure observation & append-only audit layer.
// One-way passive observer: NEVER mutates ReversalPaper state, never places orders,
// never performs REST/network calls, never performs file IO inside a ticker callback,
// and never rewrites or repairs existing ledger checkpoints.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {MODEL} from './gate_reversal_engine.mjs';

export const AUDIT_VERSION = 1;
export const AUDIT_DIR_NAME = 'reversal-audit';
export const ATR_CALC_VERSION = 'atr1h-sma14-v1';
const BAR_MS = 5 * 60_000;
const HOUR_MS = 60 * 60_000;

export const AUDIT_DEFAULTS = Object.freeze({
  maxQueue: 8192,
  maxFileBytes: 4 * 1024 * 1024,
  maxFiles: 16,
  minFreeBytes: 128 * 1024 * 1024,
  flushMs: 250,
  gapMs: MODEL.gapMs,
  boundaryBandPct: 0.05,
});

const pos = x => Number.isFinite(x) && x > 0;
const num = x => {
  if (x === null || x === undefined || x === '') return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
};

/** Classify raw exchange timestamp unit without mutating or normalizing the decision path. */
export function detectExchangeTimeUnit(raw) {
  if (raw === null || raw === undefined || raw === '') return 'missing';
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 'invalid';
  if (n >= 1e17) return 'ns';
  if (n >= 1e14) return 'us';
  if (n >= 1e11) return 'ms';
  if (n >= 1e9) return 's';
  return 'invalid';
}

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
 * Preserves IEEE-754 raw value without rounding or tolerance.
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
  const seenTimes = new Set();
  for (const r of rows) {
    const t = Array.isArray(r) ? Number(r[0]) : Number(r?.t);
    if (!Number.isSafeInteger(t) || t < start || t >= hourBoundary) continue;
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
  const calc = ordered.length === 15 && duplicates === 0 && ohlcInvalid === 0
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
 * Pure read-only ATR observation snapshot at signal decision time.
 * Distinguishes 4 verification levels, diagnoses A08 cache range insufficiency,
 * and preserves A09 floating-point boundary raw values without altering decisions.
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

  // Determine which source the existing candidate() logic actually chose.
  let existingSource = 'NONE';
  if (pos(scannerRaw)) existingSource = 'SCANNER';
  else if (pos(existingAtr1h)) {
    const streamHas192 = Array.isArray(cacheDiag?.rowsUpToClose) && cacheDiag.rowsUpToClose.length >= 192;
    existingSource = streamHas192 ? 'STREAM_5M' : 'PAPER_BARS';
  }

  // Evaluate raw 1H bars if already supplied in memory (no extra REST).
  const raw1h = buildStrictHourlyFromRaw1h(hourlyRows, hourBoundary);

  // Evaluate 5m cache bars covering [hourBoundary - 15h, hourBoundary) (A08 diagnosis).
  const streamRows = Array.isArray(cacheDiag?.rowsUpToClose) ? cacheDiag.rowsUpToClose : [];
  const paperRows = Array.isArray(bars?.get?.(signal?.symbol)) ? bars.get(signal.symbol) : [];
  const from5mStream = streamRows.length ? buildHourlyFrom5m(streamRows, hourBoundary, 12) : null;
  const from5mPaper = !from5mStream?.calc && paperRows.length ? buildHourlyFrom5m(paperRows, hourBoundary, 12) : null;
  const best5m = from5mStream?.calc ? {source: 'STREAM_5M', ...from5mStream}
    : from5mPaper?.calc ? {source: 'PAPER_BARS', ...from5mPaper}
      : from5mStream ? {source: 'STREAM_5M', ...from5mStream}
        : from5mPaper ? {source: 'PAPER_BARS', ...from5mPaper}
          : null;

  // Legacy 10/12 compat check ONLY for diagnostic comparison when strict 12/12 failed.
  const compat10of12 = !best5m?.calc && (streamRows.length || paperRows.length)
    ? buildHourlyFrom5m(streamRows.length ? streamRows : paperRows, hourBoundary, 10)
    : null;

  // Diagnose 5m cache status (exact 4 categories required by Codex #3 / A08).
  let cacheCause = 'CAUSE_UNKNOWN';
  if (!cacheDiag) {
    cacheCause = 'CAUSE_UNKNOWN';
  } else if (cacheDiag.disabled || cacheDiag.degraded || !cacheDiag.trusted || cacheDiag.quarantined) {
    cacheCause = 'CAUSE_UNKNOWN';
  } else if (cacheDiag.rawStatus === 'AHEAD') {
    cacheCause = 'CACHE_AHEAD_OF_SIGNAL';
  } else if (from5mStream?.calc) {
    // Full 15 closed hours (180 5m bars) existed in cache! Check if existing 192-bar peek failed (A08).
    cacheCause = cacheDiag.contiguous < 192 ? 'CACHE_RANGE_INSUFFICIENT' : 'OK';
  } else if (['EMPTY', 'STALE', 'SHORT', 'GAP', 'OK'].includes(cacheDiag.rawStatus)) {
    cacheCause = 'ACTUAL_MISSING';
  }

  // Classify 4 verification levels strictly.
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
  const rounded2dp = compareRaw !== null ? Math.round(compareRaw * 100) / 100 : null;
  const existingGe3 = pos(existingAtr1h) ? existingAtr1h >= 3 : null;
  const independentGe3 = independentRaw !== null ? independentRaw >= 3 : null;
  const rounded2dpGe3 = rounded2dp !== null ? rounded2dp >= 3 : null;
  const judgmentMismatch = (existingGe3 !== null && independentGe3 !== null && existingGe3 !== independentGe3) ||
    (independentGe3 !== null && rounded2dpGe3 !== null && independentGe3 !== rounded2dpGe3);
  const boundaryCase = (compareRaw !== null && Math.abs(compareRaw - 3) <= boundaryBandPct) ||
    (pos(existingAtr1h) && Math.abs(existingAtr1h - 3) <= boundaryBandPct) ||
    rounded2dp === 3 ||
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
      cacheSnapshot: cacheDiag ? {
        rawStatus: cacheDiag.rawStatus,
        totalRows: cacheDiag.totalRows,
        contiguous: cacheDiag.contiguous,
        firstOpenTime: cacheDiag.firstOpenTime,
        lastOpenTime: cacheDiag.lastOpenTime,
        expectedLastOpenTime: cacheDiag.expectedLastOpenTime,
      } : null,
      raw1hCount: raw1h?.hourlyCount ?? 0,
      raw1hRaw: raw1h?.calc?.raw ?? null,
      raw1hRawStr: raw1h?.calc?.rawStr ?? null,
      verifiedRaw: verifiedCalc?.raw ?? null,
      verifiedRawStr: verifiedCalc?.rawStr ?? null,
      independent5mSource: best5m?.source ?? null,
      independent5mRaw: best5m?.calc?.raw ?? null,
      independent5mRawStr: best5m?.calc?.rawStr ?? null,
      independent5mHourlyCount: best5m?.hourlyCount ?? 0,
      independent5mUnique5mCount: best5m?.totalUnique5mInWindow ?? 0,
      independent5mBarsPerHourMin: best5m?.barsPerHourMin ?? 0,
      independent5mBarsPerHourMax: best5m?.barsPerHourMax ?? 0,
      independent5mDuplicates: best5m?.duplicates ?? 0,
      independent5mOhlcInvalid: best5m?.ohlcInvalid ?? 0,
      compat10of12Raw: compat10of12?.calc?.raw ?? null,
      last1hClose: verifiedCalc?.lastClose ?? null,
      last1hCloseStr: verifiedCalc?.lastCloseStr ?? null,
      existingGe3,
      independentGe3,
      rounded2dp,
      rounded2dpGe3,
      judgmentMismatch,
      boundaryCase,
      // Preserve raw OHLC strings on boundary cases (Codex #3 / A09) without arbitrary tolerance.
      boundaryRawBuckets: boundaryCase && verifiedCalc?.buckets
        ? verifiedCalc.buckets.map(b => ({t: b.t, o: b.oStr, h: b.hStr, l: b.lStr, c: b.cStr, n: b.n}))
        : null,
    },
    postHoc: null,
  };
}

function defaultFsOps() {
  return {
    mkdir: (dir, opts) => fs.promises.mkdir(dir, opts),
    appendFile: (file, data, opts) => fs.promises.appendFile(file, data, opts),
    stat: file => fs.promises.stat(file),
    readdir: dir => fs.promises.readdir(dir),
    unlink: file => fs.promises.unlink(file),
    statfs: typeof fs.promises.statfs === 'function' ? dir => fs.promises.statfs(dir) : null,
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
  if (order.auditDisrupted) unknownReasons.push('AUDIT_DISRUPTED');
  if (order.subUnconfirmed) unknownReasons.push('SUB_UNCONFIRMED');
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

export class ReversalAudit {
  #dir;
  #fsOps;
  #now;
  #setTimer;
  #clearTimer;
  #opts;
  #runId;
  #observedFromAt;
  #seq = 0;
  #flushedSeq = 0;
  #lastContiguousSeq = 0;
  #continuityBroken = false;
  #pendingGapMarker = null;
  #queue = [];
  #flushing = null;
  #flushTimer = null;
  #segmentIndex = 1;
  #segmentBytes = 0;
  #files = [];
  #bytesUsed = 0;
  #freeBytes = null;
  #dropped = {queueFull: 0, diskLow: 0, writeFailed: 0};
  #writeErrors = 0;
  #lastError = null;
  #lastCheckpoint = null;
  #subState = new Map(); // contract -> {connGen, subSeq, reqAt, ackAt, errorAt, firstValidAt}
  #lastValidTickBySymbol = new Map(); // symbol -> at
  #rejectedOrigins = new Map(); // symbol -> Map(originKey -> {seq, reason, at})
  #candidateCounts = new Map(); // signalKey -> count
  #adoptedCandidates = new Map(); // signalKey -> {order, adopted, reason, at}
  #attemptCounts = new Map(); // bookId|signalKey -> attemptNo
  #inboxMeta = new Map(); // signalKey -> {tSignalClose, tRegistered, tEligibleAt, tFirstValidTick, tFirstEligibleTick, inboxSpan, preAudit, auditDisrupted, subUnconfirmed}
  #activeOrders = new Map(); // bookId|signalKey -> orderTracker
  #denominators = {closed: emptyDenom(), expired: emptyDenom()};
  #atrLevels = {};
  #atrCacheCauses = {};
  #quoteRejects = {};
  #streamCounters = {
    connects: 0, opens: 0, retries: 0, closes: 0,
    subReqs: 0, subAcks: 0, subUnconfirmed: 0, subErrors: 0, parseFails: 0,
    rawRows: 0, mergedTicks: 0, distinctRowMerges: 0,
    reusedPriorMark: 0, reusedPriorLast: 0, reusedRejectedOrigin: 0,
    skippedServerState: 0, skippedOtherStrategy: 0,
  };

  constructor({
    directory = null,
    runId = null,
    observedFromAt = null,
    now = () => Date.now(),
    setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
    clearTimer = t => clearTimeout(t),
    fsOps = null,
    ...opts
  } = {}) {
    this.#dir = directory ? path.join(directory, AUDIT_DIR_NAME) : null;
    this.#fsOps = fsOps ?? defaultFsOps();
    this.#now = now;
    this.#setTimer = setTimer;
    this.#clearTimer = clearTimer;
    this.#opts = {...AUDIT_DEFAULTS, ...opts};
    this.#runId = runId ?? randomUUID();
    this.#observedFromAt = observedFromAt ?? now();
  }

  get runId() { return this.#runId; }
  get observedFromAt() { return this.#observedFromAt; }
  get seq() { return this.#seq; }
  get lastContiguousSeq() { return this.#lastContiguousSeq; }
  get auditDir() { return this.#dir; }

  #inc(dict, key) { dict[key] = (dict[key] ?? 0) + 1; }

  #markActiveDisrupted() {
    for (const m of this.#inboxMeta.values()) m.auditDisrupted = true;
    for (const o of this.#activeOrders.values()) o.auditDisrupted = true;
  }

  #record(type, payload, at = this.#now()) {
    const seq = ++this.#seq;
    if (this.#queue.length >= this.#opts.maxQueue) {
      this.#dropped.queueFull++;
      this.#continuityBroken = true;
      this.#markActiveDisrupted();
      if (!this.#pendingGapMarker) {
        this.#pendingGapMarker = {firstDroppedSeq: seq, lastDroppedSeq: seq, droppedCount: 1, reason: 'QUEUE_FULL'};
      } else {
        this.#pendingGapMarker.lastDroppedSeq = seq;
        this.#pendingGapMarker.droppedCount++;
      }
      this.#scheduleFlush();
      return null;
    }
    if (this.#pendingGapMarker) {
      const marker = this.#pendingGapMarker;
      this.#pendingGapMarker = null;
      this.#queue.push({
        v: AUDIT_VERSION,
        runId: this.#runId,
        seq: marker.lastDroppedSeq,
        ts: at,
        type: 'AUDIT_GAP',
        firstDroppedSeq: marker.firstDroppedSeq,
        lastDroppedSeq: marker.lastDroppedSeq,
        droppedCount: marker.droppedCount,
        reason: marker.reason,
      });
    }
    const ev = {v: AUDIT_VERSION, runId: this.#runId, seq, ts: at, type, ...payload};
    this.#queue.push(ev);
    if (this.#dir) this.#scheduleFlush();
    return ev;
  }

  #scheduleFlush() {
    if (!this.#dir || this.#flushing || this.#flushTimer) return;
    this.#flushTimer = this.#setTimer(() => {
      this.#flushTimer = null;
      void this.flushAsync();
    }, this.#opts.flushMs);
  }

  #segmentFile(index = this.#segmentIndex) {
    return path.join(this.#dir, `audit-${String(index).padStart(6, '0')}.jsonl`);
  }

  async #scanSegments() {
    await this.#fsOps.mkdir(this.#dir, {recursive: true, mode: 0o700});
    const entries = (await this.#fsOps.readdir(this.#dir)).filter(f => /^audit-\d{6}\.jsonl$/.test(f)).sort();
    const sized = [];
    let total = 0;
    for (const name of entries) {
      const st = await this.#fsOps.stat(path.join(this.#dir, name));
      sized.push({name, size: st.size});
      total += st.size;
    }
    this.#files = sized;
    this.#bytesUsed = total;
    if (sized.length) {
      const last = sized.at(-1);
      this.#segmentIndex = Number(last.name.slice(6, 12));
      this.#segmentBytes = last.size;
    } else {
      this.#segmentIndex = 1;
      this.#segmentBytes = 0;
    }
  }

  async #rotateIfNeeded(nextBytes) {
    if (!this.#files.length) await this.#scanSegments();
    if (this.#segmentBytes > 0 && this.#segmentBytes + nextBytes > this.#opts.maxFileBytes) {
      this.#segmentIndex++;
      this.#segmentBytes = 0;
    }
    while (this.#files.length >= this.#opts.maxFiles && this.#segmentBytes === 0) {
      const oldest = this.#files.shift();
      if (!oldest) break;
      try {
        await this.#fsOps.unlink(path.join(this.#dir, oldest.name));
        this.#bytesUsed = Math.max(0, this.#bytesUsed - oldest.size);
      } catch {
        break;
      }
    }
  }

  async #checkFreeSpace() {
    if (!this.#fsOps.statfs) return true;
    try {
      const s = await this.#fsOps.statfs(this.#dir);
      const free = Number(s?.bavail ?? s?.bfree ?? 0) * Number(s?.bsize ?? 0);
      if (Number.isFinite(free)) {
        this.#freeBytes = free;
        return free >= this.#opts.minFreeBytes;
      }
    } catch {
      // statfs failure falls back to actual appendFile check
    }
    return true;
  }

  /** Flush queued JSONL audit records asynchronously off the hot path. Never throws. */
  async flushAsync() {
    if (!this.#dir) {
      this.#queue.length = 0;
      if (!this.#continuityBroken) this.#lastContiguousSeq = this.#seq;
      this.#flushedSeq = this.#seq;
      return {ok: true, written: 0};
    }
    if (this.#flushing) return this.#flushing;
    if (!this.#queue.length) return {ok: true, written: 0};

    this.#flushing = (async () => {
      let totalWritten = 0;
      try {
        if (!this.#files.length) await this.#scanSegments();
        while (this.#queue.length) {
          const okSpace = await this.#checkFreeSpace();
          if (!okSpace) {
            const batch = this.#queue.splice(0, this.#queue.length);
            this.#dropped.diskLow += batch.length;
            this.#writeErrors++;
            this.#lastError = 'DISK_LOW';
            this.#continuityBroken = true;
            this.#markActiveDisrupted();
            return {ok: false, error: 'DISK_LOW', written: totalWritten};
          }
          const batch = this.#queue.splice(0, Math.min(this.#queue.length, 512));
          const text = batch.map(ev => JSON.stringify(ev)).join('\n') + '\n';
          const bytes = Buffer.byteLength(text, 'utf8');
          await this.#rotateIfNeeded(bytes);
          const target = this.#segmentFile(this.#segmentIndex);
          try {
            await this.#fsOps.appendFile(target, text, {mode: 0o600});
          } catch (err) {
            this.#dropped.writeFailed += batch.length;
            this.#writeErrors++;
            this.#lastError = err?.code || err?.message || 'WRITE_FAILED';
            this.#continuityBroken = true;
            this.#markActiveDisrupted();
            return {ok: false, error: this.#lastError, written: totalWritten};
          }
          this.#segmentBytes += bytes;
          this.#bytesUsed += bytes;
          const name = path.basename(target);
          const existing = this.#files.find(f => f.name === name);
          if (existing) existing.size = this.#segmentBytes;
          else this.#files.push({name, size: this.#segmentBytes});
          totalWritten += batch.length;
          const lastEv = batch.at(-1);
          if (lastEv?.seq > this.#flushedSeq) this.#flushedSeq = lastEv.seq;
          if (!this.#continuityBroken && lastEv?.seq > this.#lastContiguousSeq) {
            this.#lastContiguousSeq = lastEv.seq;
          }
        }
        return {ok: true, written: totalWritten};
      } catch (err) {
        this.#writeErrors++;
        this.#lastError = err?.code || err?.message || 'FLUSH_FAILED';
        this.#continuityBroken = true;
        this.#markActiveDisrupted();
        return {ok: false, error: this.#lastError, written: totalWritten};
      } finally {
        this.#flushing = null;
        if (this.#queue.length && !this.#lastError) this.#scheduleFlush();
      }
    })();
    return this.#flushing;
  }

  /** Best-effort synchronous exit flush (only called on process exit, never on tick path). */
  flushSyncOnExit() {
    if (this.#flushTimer) { this.#clearTimer(this.#flushTimer); this.#flushTimer = null; }
    if (!this.#dir || !this.#queue.length) return;
    try {
      fs.mkdirSync(this.#dir, {recursive: true, mode: 0o700});
      const batch = this.#queue.splice(0, this.#queue.length);
      const text = batch.map(ev => JSON.stringify(ev)).join('\n') + '\n';
      fs.appendFileSync(this.#segmentFile(this.#segmentIndex), text, {mode: 0o600});
      const lastEv = batch.at(-1);
      if (lastEv?.seq > this.#flushedSeq) this.#flushedSeq = lastEv.seq;
      if (!this.#continuityBroken && lastEv?.seq > this.#lastContiguousSeq) {
        this.#lastContiguousSeq = lastEv.seq;
      }
    } catch (err) {
      this.#writeErrors++;
      this.#lastError = err?.code || err?.message || 'EXIT_FLUSH_FAILED';
      this.#continuityBroken = true;
    }
  }

  stop() {
    if (this.#flushTimer) { this.#clearTimer(this.#flushTimer); this.#flushTimer = null; }
  }

  /**
   * Mark pre-existing inbox/open/pending items loaded from an existing checkpoint on startup
   * so Phase 1A never retroactively classifies pre-observation spans as COMPLETE.
   */
  attachExistingState(state, at = this.#now()) {
    if (!state?.books) return;
    let preInbox = 0, preOpen = 0, prePending = 0;
    for (const r of state.inbox ?? []) {
      preInbox++;
      this.#inboxMeta.set(r.key, {
        signalKey: r.key,
        symbol: r.symbol,
        direction: r.direction,
        tSignalClose: r.close,
        tRegistered: r.registered,
        tEligibleAt: Math.max(r.close + MODEL.entryMs, r.registered),
        tFirstValidTick: null,
        tFirstEligibleTick: null,
        inboxSpan: spanTracker(at),
        preAudit: true,
        auditDisrupted: false,
        subUnconfirmed: true,
      });
    }
    for (const [bookId, b] of Object.entries(state.books)) {
      for (const p of b.open ?? []) {
        preOpen++;
        const attemptNo = this.#nextAttempt(bookId, p.key);
        const orderId = this.#orderId(state.version ?? 1, bookId, p.key, attemptNo);
        this.#activeOrders.set(`${bookId}|${p.key}`, {
          orderId,
          ledgerVersion: state.version ?? 1,
          bookId,
          signalKey: p.key,
          symbol: p.symbol,
          direction: p.direction,
          attemptNo,
          tSignalClose: p.close,
          tRegistered: p.registered,
          tEligibleAt: Math.max(p.close + MODEL.entryMs, p.registered),
          tFirstValidTick: null,
          tFirstEligibleTick: null,
          tPendingAt: null,
          tEntryFillAt: p.entryAt,
          inboxSpan: null,
          pendingSpan: null,
          holdingSpan: spanTracker(at),
          preAudit: true,
          auditDisrupted: false,
          subUnconfirmed: true,
        });
      }
      for (const o of b.pending ?? []) {
        prePending++;
        const r = o.r;
        const attemptNo = this.#nextAttempt(bookId, r.key);
        const orderId = this.#orderId(state.version ?? 1, bookId, r.key, attemptNo);
        this.#activeOrders.set(`${bookId}|${r.key}`, {
          orderId,
          ledgerVersion: state.version ?? 1,
          bookId,
          signalKey: r.key,
          symbol: r.symbol,
          direction: r.direction,
          attemptNo,
          tSignalClose: r.close,
          tRegistered: r.registered,
          tEligibleAt: Math.max(r.close + MODEL.entryMs, r.registered),
          tFirstValidTick: null,
          tFirstEligibleTick: null,
          tPendingAt: r.registered,
          tEntryFillAt: null,
          inboxSpan: null,
          pendingSpan: spanTracker(at),
          holdingSpan: null,
          preAudit: true,
          auditDisrupted: false,
          subUnconfirmed: true,
        });
      }
    }
    this.#record('AUDIT_ATTACH_EXISTING', {
      observedFromAt: this.#observedFromAt,
      ledgerVersion: state.version ?? 1,
      asOf: state.asOf,
      preInbox,
      preOpen,
      prePending,
    }, at);
  }

  #nextAttempt(bookId, signalKey) {
    const k = `${bookId}|${signalKey}`;
    const n = (this.#attemptCounts.get(k) ?? 0) + 1;
    this.#attemptCounts.set(k, n);
    return n;
  }

  #orderId(version, bookId, signalKey, attemptNo) {
    return `v${version}:${bookId}:${signalKey}#${attemptNo}`;
  }

  #originKey(origin) {
    if (!origin) return null;
    return `${origin.connGen}:${origin.frameSeq}:${origin.rowIdx}`;
  }

  #isSubUnconfirmed(symbol) {
    const contract = symbol?.endsWith('_USDT') ? symbol : symbol?.replace(/USDT$/, '_USDT');
    const st = this.#subState.get(contract);
    return !st || st.ackAt === null || (st.errorAt !== null && st.errorAt >= st.reqAt);
  }

  /** Pillar 1: Raw WebSocket frame -> merged tick observer (called from GateTickerStream). */
  onStreamEvent(ev) {
    if (!ev?.type) return;
    const at = Number.isSafeInteger(ev.at) ? ev.at : this.#now();
    switch (ev.type) {
      case 'WS_CONNECT':
        this.#streamCounters.connects++;
        this.#record('WS_CONNECT', ev, at);
        break;
      case 'WS_OPEN':
        this.#streamCounters.opens++;
        this.#record('WS_OPEN', ev, at);
        break;
      case 'WS_RETRY':
        this.#streamCounters.retries++;
        this.#subState.clear();
        this.#record('WS_RETRY', ev, at);
        break;
      case 'WS_CLOSE':
        this.#streamCounters.closes++;
        this.#subState.clear();
        this.#record('WS_CLOSE', ev, at);
        break;
      case 'WS_SUB_REQ':
        this.#streamCounters.subReqs++;
        if (ev.event === 'subscribe') {
          for (const c of ev.contracts ?? []) {
            this.#subState.set(c, {connGen: ev.connGen, subSeq: ev.subSeq, reqAt: at, ackAt: null, errorAt: null, firstValidAt: null});
          }
        } else if (ev.event === 'unsubscribe') {
          for (const c of ev.contracts ?? []) this.#subState.delete(c);
        }
        this.#record('WS_SUB_REQ', ev, at);
        break;
      case 'WS_SUB_ACK':
        this.#streamCounters.subAcks++;
        for (const c of ev.contracts ?? []) {
          const st = this.#subState.get(c);
          if (st && st.connGen === ev.connGen) st.ackAt = at;
        }
        this.#record('WS_SUB_ACK', ev, at);
        break;
      case 'WS_SUB_UNCONFIRMED':
        this.#streamCounters.subUnconfirmed++;
        this.#record('WS_SUB_UNCONFIRMED', ev, at);
        break;
      case 'WS_SUB_ERROR':
        this.#streamCounters.subErrors++;
        for (const c of ev.contracts ?? []) {
          const st = this.#subState.get(c);
          if (st && st.connGen === ev.connGen) st.errorAt = at;
        }
        if (!(ev.contracts?.length)) {
          for (const st of this.#subState.values()) {
            if (st.connGen === ev.connGen && st.ackAt === null) st.errorAt = at;
          }
        }
        this.#record('WS_SUB_ERROR', ev, at);
        break;
      case 'WS_PARSE_FAIL':
        this.#streamCounters.parseFails++;
        this.#record('WS_PARSE_FAIL', ev, at);
        break;
      case 'WS_RAW_ROW':
        this.#streamCounters.rawRows++;
        this.#record('WS_RAW_ROW', {
          ...ev,
          exchangeTimeUnit: detectExchangeTimeUnit(ev.exchangeTimeRaw),
        }, at);
        break;
      case 'WS_MERGED_TICK': {
        this.#streamCounters.mergedTicks++;
        if (ev.mergedFromDistinctRows) this.#streamCounters.distinctRowMerges++;
        if (ev.reusedPriorMark) this.#streamCounters.reusedPriorMark++;
        if (ev.reusedPriorLast) this.#streamCounters.reusedPriorLast++;
        const st = this.#subState.get(ev.contract);
        const firstValidAfterSub = Boolean(st && st.firstValidAt === null && pos(ev.mark) && pos(ev.last));
        if (firstValidAfterSub && st) st.firstValidAt = at;
        const rejMap = this.#rejectedOrigins.get(ev.symbol);
        const markRej = rejMap?.get(this.#originKey(ev.markOrigin)) ?? null;
        const lastRej = rejMap?.get(this.#originKey(ev.lastOrigin)) ?? null;
        const reusedRejectedOrigin = Boolean(markRej || lastRej);
        if (reusedRejectedOrigin) this.#streamCounters.reusedRejectedOrigin++;
        this.#record('WS_MERGED_TICK', {
          ...ev,
          firstValidAfterSub,
          subAckConfirmed: Boolean(st?.ackAt !== null && !(st?.errorAt !== null && st.errorAt >= st.reqAt)),
          reusedRejectedOrigin,
          reusedRejectedMark: markRej,
          reusedRejectedLast: lastRej,
        }, at);
        break;
      }
      default:
        this.#record(ev.type, ev, at);
    }
  }

  onTickSkipped({reason, symbol, contract, meta = null, at = this.#now()}) {
    if (reason === 'OTHER_STRATEGY_ONLY') this.#streamCounters.skippedOtherStrategy++;
    else this.#streamCounters.skippedServerState++;
    this.#record('TICK_SKIPPED', {reason, symbol, contract, meta}, at);
  }

  onScanTimer({now, heartbeatGapMs, signalCount, inboxCount, openCount, pendingCount}) {
    if (heartbeatGapMs > this.#opts.gapMs || signalCount > 0 || inboxCount > 0 || openCount > 0 || pendingCount > 0) {
      this.#record('SCAN_TIMER_TICK', {
        now,
        heartbeatGapMs,
        gapOver15s: heartbeatGapMs > this.#opts.gapMs,
        gapExact15s: heartbeatGapMs === this.#opts.gapMs,
        signalCount,
        inboxCount,
        openCount,
        pendingCount,
      }, now);
    }
  }

  /** Pillar 2 & 3: Record signal candidate (including seen-duplicate secondary candidates & ATR diagnosis). */
  onSignalCandidateSeenDuplicate({signalKey, signal, priorSeenAt, now}) {
    const candidateOrder = (this.#candidateCounts.get(signalKey) ?? 0) + 1;
    this.#candidateCounts.set(signalKey, candidateOrder);
    const adopted = this.#adoptedCandidates.get(signalKey) ?? null;
    this.#record('SIGNAL_CANDIDATE_SEEN_DUPLICATE', {
      signalKey,
      candidateOrder,
      symbol: signal?.symbol ?? null,
      direction: signal?.direction ?? null,
      rawAt: signal?.at ?? null,
      barAt: signal?.barAt ?? null,
      candidateScore: signal?.score?.score ?? null,
      candidateSignalAtr1hPct: signal?.signalAtr1hPct ?? null,
      candidateClose: signal?.candle?.close ?? null,
      ignoredDueToPriorSeen: true,
      priorSeenAt,
      adoptedCandidate: adopted,
    }, now);
  }

  onSignalCandidate({signalKey, close, signal, record, reason, accepted, coreEligible = null, extendedEligible = null, cacheDiag = null, bars = null, hourlyRows = null, now}) {
    const candidateOrder = (this.#candidateCounts.get(signalKey) ?? 0) + 1;
    this.#candidateCounts.set(signalKey, candidateOrder);
    const atrDiag = inspectAtrObservation({
      signal,
      close,
      cacheDiag,
      bars,
      hourlyRows,
      existingAtr1h: record?.atr1h ?? null,
      boundaryBandPct: this.#opts.boundaryBandPct,
    });
    this.#inc(this.#atrLevels, atrDiag.decisionTime.verificationLevel);
    this.#inc(this.#atrCacheCauses, atrDiag.decisionTime.cacheCause);

    const adoptionSummary = {
      candidateOrder,
      adopted: Boolean(accepted),
      reason: accepted ? null : (reason ?? 'REJECTED'),
      score: record?.score ?? signal?.score?.score ?? null,
      atr1h: record?.atr1h ?? null,
      reference: record?.reference ?? signal?.candle?.close ?? null,
      at: now,
    };
    if (!this.#adoptedCandidates.has(signalKey)) {
      this.#adoptedCandidates.set(signalKey, adoptionSummary);
    }

    if (accepted && record) {
      this.#inboxMeta.set(signalKey, {
        signalKey,
        symbol: record.symbol,
        direction: record.direction,
        tSignalClose: close,
        tRegistered: now,
        tEligibleAt: Math.max(close + MODEL.entryMs, now),
        tFirstValidTick: null,
        tFirstEligibleTick: null,
        inboxSpan: spanTracker(now),
        preAudit: false,
        auditDisrupted: false,
        subUnconfirmed: this.#isSubUnconfirmed(record.symbol),
      });
    }

    this.#record('SIGNAL_CANDIDATE', {
      signalKey,
      candidateOrder,
      symbol: signal?.symbol ?? null,
      direction: signal?.direction ?? null,
      tSignalClose: close,
      tRegistered: now,
      tEligibleAt: Math.max(close + MODEL.entryMs, now),
      rawAt: signal?.at ?? null,
      barAt: signal?.barAt ?? null,
      accepted: Boolean(accepted),
      reason: accepted ? null : (reason ?? null),
      coreEligible,
      extendedEligible,
      score: record?.score ?? signal?.score?.score ?? null,
      rank: record?.rank ?? signal?.universe?.rank ?? null,
      reference: record?.reference ?? signal?.candle?.close ?? null,
      trend: record?.trend ?? signal?.trend4h ?? null,
      btcTrend: record?.btcTrend ?? signal?.btcTrend4h ?? null,
      atr: atrDiag,
    }, now);
  }

  /** Pillar 1 & 2: Quote accept/reject linked back to raw frame & order spans. */
  onQuoteOutcome({accepted, symbol, q, prev, asOf, now, watched, meta = null, extra = null}) {
    const reason = accepted
      ? 'ACCEPTED'
      : diagnoseQuoteRejection({q, prev, asOf, now, watched});
    const rejMap = this.#rejectedOrigins.get(symbol);
    const markRej = meta?.markOrigin ? (rejMap?.get(this.#originKey(meta.markOrigin)) ?? null) : null;
    const lastRej = meta?.lastOrigin ? (rejMap?.get(this.#originKey(meta.lastOrigin)) ?? null) : null;
    const reusedRejectedOrigin = Boolean(markRej || lastRej);

    if (!accepted) {
      this.#inc(this.#quoteRejects, reason);
      const ev = this.#record('QUOTE_REJECTED', {
        symbol,
        reason,
        watched,
        asOf,
        prevTickAt: prev ?? null,
        q: q ? {at: q.at ?? null, last: q.last ?? null, mark: q.mark ?? null, lastAt: q.lastAt ?? null, markAt: q.markAt ?? null, exchangeAt: q.exchangeAt ?? null} : null,
        meta,
        reusedRejectedOrigin,
      }, Number.isSafeInteger(now) ? now : this.#now());
      // Remember rejected origin(s) so later merged reuse (A02/N01) is explicitly flagged.
      if (meta && ev) {
        let map = this.#rejectedOrigins.get(symbol);
        if (!map) { map = new Map(); this.#rejectedOrigins.set(symbol, map); }
        for (const origin of [meta.markOrigin, meta.lastOrigin]) {
          const k = this.#originKey(origin);
          if (k) map.set(k, {seq: ev.seq, reason, at: ev.ts});
        }
        if (map.size > 64) map.delete(map.keys().next().value);
      }
      return;
    }

    const prevValidAt = this.#lastValidTickBySymbol.get(symbol) ?? null;
    const validGapMs = prevValidAt !== null ? q.at - prevValidAt : null;
    this.#lastValidTickBySymbol.set(symbol, q.at);

    // Update inbox wait spans and active order spans for this symbol.
    for (const item of this.#inboxMeta.values()) {
      if (item.symbol !== symbol) continue;
      if (item.tFirstValidTick === null) item.tFirstValidTick = q.at;
      if (item.tFirstEligibleTick === null && Math.min(q.markAt, q.lastAt) >= item.tEligibleAt) {
        item.tFirstEligibleTick = q.at;
      }
      advanceSpan(item.inboxSpan, q.at, this.#opts.gapMs);
      if (!this.#isSubUnconfirmed(symbol)) item.subUnconfirmed = false;
    }
    for (const order of this.#activeOrders.values()) {
      if (order.symbol !== symbol) continue;
      if (order.holdingSpan) advanceSpan(order.holdingSpan, q.at, this.#opts.gapMs);
      else if (order.pendingSpan) advanceSpan(order.pendingSpan, q.at, this.#opts.gapMs);
      if (!this.#isSubUnconfirmed(symbol)) order.subUnconfirmed = false;
    }

    this.#record('QUOTE_ACCEPTED', {
      symbol,
      qAt: q.at,
      mark: q.mark,
      last: q.last,
      markAt: q.markAt,
      lastAt: q.lastAt,
      exchangeAt: q.exchangeAt ?? null,
      prevValidAt,
      validGapMs,
      gapOver15s: validGapMs !== null && validGapMs > this.#opts.gapMs,
      gapExact15s: validGapMs !== null && validGapMs === this.#opts.gapMs,
      meta,
      reusedRejectedOrigin,
      reusedRejectedMark: markRej,
      reusedRejectedLast: lastRej,
      ...(extra ?? {}),
    }, q.at);
  }

  onInboxExpired({record, trigger, scheduledExpireAt, actualProcessedAt}) {
    const meta = this.#inboxMeta.get(record.key) ?? null;
    this.#inboxMeta.delete(record.key);
    const closedInbox = closeSpan(meta?.inboxSpan ?? null, actualProcessedAt, this.#opts.gapMs);
    const pseudoOrder = {
      preAudit: meta?.preAudit ?? false,
      auditDisrupted: meta?.auditDisrupted ?? this.#continuityBroken,
      subUnconfirmed: meta?.subUnconfirmed ?? this.#isSubUnconfirmed(record.symbol),
      tSignalClose: record.close,
      tRegistered: record.registered,
      tPendingAt: null,
      tEntryFillAt: null,
      inboxSpan: closedInbox,
      pendingSpan: null,
      holdingSpan: null,
    };
    const comp = classifyOrderCompleteness({order: pseudoOrder, endAt: actualProcessedAt, gapMs: this.#opts.gapMs});
    this.#countDenom(this.#denominators.expired, comp);
    this.#record('INBOX_EXPIRED', {
      signalKey: record.key,
      affectedSymbol: record.symbol,
      direction: record.direction,
      reason: 'QUOTE_TIMEOUT_70S',
      triggerKind: trigger?.kind ?? 'UNKNOWN',
      triggerSymbol: trigger?.symbol ?? null,
      triggerMeta: trigger?.meta ?? null,
      scheduledExpireAt,
      actualProcessedAt,
      deltaFromScheduledMs: actualProcessedAt - scheduledExpireAt,
      atBoundaryExact: actualProcessedAt === scheduledExpireAt,
      noTickDuringWait: (closedInbox?.ticks ?? 0) === 0,
      timestamps: {
        tSignalClose: record.close,
        tRegistered: record.registered,
        tEligibleAt: Math.max(record.close + MODEL.entryMs, record.registered),
        tFirstValidTick: meta?.tFirstValidTick ?? null,
        tFirstEligibleTick: meta?.tFirstEligibleTick ?? null,
        tExpireAt: actualProcessedAt,
      },
      inboxSpan: closedInbox,
      completeness: comp,
    }, actualProcessedAt);
  }

  onOrderRejected({ledgerVersion, bookId, record, reason, at, meta = null}) {
    this.#record('ORDER_REJECTED', {
      ledgerVersion,
      bookId,
      signalKey: record.key,
      symbol: record.symbol,
      direction: record.direction,
      reason,
      meta,
    }, at);
  }

  onOrderPending({ledgerVersion, bookId, record, level, reserve, until, at, meta = null}) {
    const inbox = this.#inboxMeta.get(record.key) ?? null;
    const attemptNo = this.#nextAttempt(bookId, record.key);
    const orderId = this.#orderId(ledgerVersion, bookId, record.key, attemptNo);
    const closedInbox = inbox?.inboxSpan ? closeSpan({...inbox.inboxSpan}, at, this.#opts.gapMs) : null;
    const tracker = {
      orderId,
      ledgerVersion,
      bookId,
      signalKey: record.key,
      symbol: record.symbol,
      direction: record.direction,
      attemptNo,
      tSignalClose: record.close,
      tRegistered: record.registered,
      tEligibleAt: Math.max(record.close + MODEL.entryMs, record.registered),
      tFirstValidTick: inbox?.tFirstValidTick ?? at,
      tFirstEligibleTick: inbox?.tFirstEligibleTick ?? at,
      tPendingAt: at,
      tEntryFillAt: null,
      inboxSpan: closedInbox,
      pendingSpan: spanTracker(at),
      holdingSpan: null,
      preAudit: inbox?.preAudit ?? false,
      auditDisrupted: inbox?.auditDisrupted ?? false,
      subUnconfirmed: inbox?.subUnconfirmed ?? this.#isSubUnconfirmed(record.symbol),
    };
    this.#activeOrders.set(`${bookId}|${record.key}`, tracker);
    this.#record('ORDER_PENDING', {
      orderId,
      ledgerVersion,
      bookId,
      signalKey: record.key,
      symbol: record.symbol,
      direction: record.direction,
      attemptNo,
      level,
      reserve,
      scheduledExpireAt: until,
      timestamps: {
        tSignalClose: tracker.tSignalClose,
        tRegistered: tracker.tRegistered,
        tEligibleAt: tracker.tEligibleAt,
        tFirstValidTick: tracker.tFirstValidTick,
        tFirstEligibleTick: tracker.tFirstEligibleTick,
        tPendingAt: at,
      },
      meta,
    }, at);
  }

  onOrderOpened({ledgerVersion, bookId, record, trade, fromPending = false, at, meta = null}) {
    const key = `${bookId}|${record.key}`;
    let tracker = this.#activeOrders.get(key);
    if (tracker && fromPending) {
      tracker.pendingSpan = closeSpan(tracker.pendingSpan, at, this.#opts.gapMs);
      tracker.tEntryFillAt = at;
      tracker.holdingSpan = spanTracker(at);
    } else {
      const inbox = this.#inboxMeta.get(record.key) ?? null;
      const attemptNo = this.#nextAttempt(bookId, record.key);
      const orderId = this.#orderId(ledgerVersion, bookId, record.key, attemptNo);
      const closedInbox = inbox?.inboxSpan ? closeSpan({...inbox.inboxSpan}, at, this.#opts.gapMs) : null;
      tracker = {
        orderId,
        ledgerVersion,
        bookId,
        signalKey: record.key,
        symbol: record.symbol,
        direction: record.direction,
        attemptNo,
        tSignalClose: record.close,
        tRegistered: record.registered,
        tEligibleAt: Math.max(record.close + MODEL.entryMs, record.registered),
        tFirstValidTick: inbox?.tFirstValidTick ?? at,
        tFirstEligibleTick: inbox?.tFirstEligibleTick ?? at,
        tPendingAt: null,
        tEntryFillAt: at,
        inboxSpan: closedInbox,
        pendingSpan: null,
        holdingSpan: spanTracker(at),
        preAudit: inbox?.preAudit ?? false,
        auditDisrupted: inbox?.auditDisrupted ?? false,
        subUnconfirmed: inbox?.subUnconfirmed ?? this.#isSubUnconfirmed(record.symbol),
      };
      this.#activeOrders.set(key, tracker);
    }
    this.#record('ORDER_OPENED', {
      orderId: tracker.orderId,
      ledgerVersion: tracker.ledgerVersion,
      bookId,
      signalKey: record.key,
      symbol: record.symbol,
      direction: record.direction,
      attemptNo: tracker.attemptNo,
      fromPending,
      entryPrice: trade.avg,
      qty: trade.qty,
      margin: trade.margin,
      reserve: trade.reserve,
      lev: trade.lev,
      spacing: trade.spacing,
      stop: trade.stop,
      tp: trade.tp,
      deadline: trade.deadline,
      timestamps: {
        tSignalClose: tracker.tSignalClose,
        tRegistered: tracker.tRegistered,
        tEligibleAt: tracker.tEligibleAt,
        tFirstValidTick: tracker.tFirstValidTick,
        tFirstEligibleTick: tracker.tFirstEligibleTick,
        tPendingAt: tracker.tPendingAt,
        tEntryFillAt: at,
      },
      meta,
    }, at);
  }

  onInboxSubmitted(signalKey) {
    this.#inboxMeta.delete(signalKey);
  }

  onOrderAction({ledgerVersion, bookId, trade, action, detail = null, at, meta = null}) {
    const tracker = this.#activeOrders.get(`${bookId}|${trade.key}`);
    this.#record('ORDER_ACTION', {
      orderId: tracker?.orderId ?? this.#orderId(ledgerVersion, bookId, trade.key, 0),
      ledgerVersion,
      bookId,
      signalKey: trade.key,
      symbol: trade.symbol,
      direction: trade.direction,
      action,
      step: trade.n,
      avg: trade.avg,
      qty: trade.qty,
      stop: trade.stop,
      tp: trade.tp,
      detail,
      meta,
    }, at);
  }

  onPendingExpired({ledgerVersion, bookId, order, reason, trigger, actualProcessedAt}) {
    const key = `${bookId}|${order.r.key}`;
    const tracker = this.#activeOrders.get(key) ?? null;
    this.#activeOrders.delete(key);
    const closedPending = closeSpan(tracker?.pendingSpan ?? null, actualProcessedAt, this.#opts.gapMs);
    const evalObj = {
      preAudit: tracker?.preAudit ?? false,
      auditDisrupted: tracker?.auditDisrupted ?? this.#continuityBroken,
      subUnconfirmed: tracker?.subUnconfirmed ?? this.#isSubUnconfirmed(order.r.symbol),
      tSignalClose: order.r.close,
      tRegistered: order.r.registered,
      tPendingAt: tracker?.tPendingAt ?? order.r.registered,
      tEntryFillAt: null,
      inboxSpan: tracker?.inboxSpan ?? null,
      pendingSpan: closedPending,
      holdingSpan: null,
    };
    const comp = classifyOrderCompleteness({order: evalObj, endAt: actualProcessedAt, gapMs: this.#opts.gapMs});
    this.#countDenom(this.#denominators.expired, comp);
    this.#record('PENDING_EXPIRED', {
      orderId: tracker?.orderId ?? this.#orderId(ledgerVersion, bookId, order.r.key, 0),
      ledgerVersion,
      bookId,
      signalKey: order.r.key,
      affectedSymbol: order.r.symbol,
      direction: order.r.direction,
      reason,
      triggerKind: trigger?.kind ?? 'UNKNOWN',
      triggerSymbol: trigger?.symbol ?? null,
      triggerMeta: trigger?.meta ?? null,
      scheduledExpireAt: order.until,
      actualProcessedAt,
      deltaFromScheduledMs: actualProcessedAt - order.until,
      atBoundaryExact: actualProcessedAt === order.until,
      noTickDuringPending: (closedPending?.ticks ?? 0) === 0,
      timestamps: {
        tSignalClose: order.r.close,
        tRegistered: order.r.registered,
        tEligibleAt: Math.max(order.r.close + MODEL.entryMs, order.r.registered),
        tFirstValidTick: tracker?.tFirstValidTick ?? null,
        tFirstEligibleTick: tracker?.tFirstEligibleTick ?? null,
        tPendingAt: tracker?.tPendingAt ?? null,
        tExpireAt: actualProcessedAt,
      },
      inboxSpan: tracker?.inboxSpan ?? null,
      pendingSpan: closedPending,
      completeness: comp,
    }, actualProcessedAt);
  }

  onOrderClosed({ledgerVersion, bookId, trade, reason, net, at, meta = null}) {
    const key = `${bookId}|${trade.key}`;
    const tracker = this.#activeOrders.get(key) ?? null;
    this.#activeOrders.delete(key);
    const closedHold = closeSpan(tracker?.holdingSpan ?? null, at, this.#opts.gapMs);
    const evalObj = {
      preAudit: tracker?.preAudit ?? false,
      auditDisrupted: tracker?.auditDisrupted ?? this.#continuityBroken,
      subUnconfirmed: tracker?.subUnconfirmed ?? this.#isSubUnconfirmed(trade.symbol),
      tSignalClose: trade.close,
      tRegistered: trade.registered,
      tPendingAt: tracker?.tPendingAt ?? null,
      tEntryFillAt: trade.entryAt,
      inboxSpan: tracker?.inboxSpan ?? null,
      pendingSpan: tracker?.pendingSpan ?? null,
      holdingSpan: closedHold,
    };
    const comp = classifyOrderCompleteness({order: evalObj, endAt: at, gapMs: this.#opts.gapMs});
    this.#countDenom(this.#denominators.closed, comp);
    this.#record('ORDER_CLOSED', {
      orderId: tracker?.orderId ?? this.#orderId(ledgerVersion, bookId, trade.key, 0),
      ledgerVersion,
      bookId,
      signalKey: trade.key,
      symbol: trade.symbol,
      direction: trade.direction,
      reason,
      step: trade.n,
      net,
      fees: trade.fees,
      funding: trade.funding,
      impact: trade.impact,
      ledgerGaps: trade.gaps,
      timestamps: {
        tSignalClose: trade.close,
        tRegistered: trade.registered,
        tEligibleAt: Math.max(trade.close + MODEL.entryMs, trade.registered),
        tFirstValidTick: tracker?.tFirstValidTick ?? null,
        tFirstEligibleTick: tracker?.tFirstEligibleTick ?? null,
        tPendingAt: tracker?.tPendingAt ?? null,
        tEntryFillAt: trade.entryAt,
        tExitAt: at,
      },
      spans: {
        inbox: tracker?.inboxSpan ?? null,
        pending: tracker?.pendingSpan ?? null,
        holding: closedHold,
      },
      completeness: comp,
      meta,
    }, at);
  }

  #countDenom(denom, comp) {
    denom.total++;
    if (comp.status === 'COMPLETE') denom.complete++;
    else if (comp.status === 'CONFIRMED_GAP') {
      denom.confirmedGap++;
      if (comp.overlapUnknown) denom.confirmedGapOverlapUnknown++;
    } else denom.unknown++;
  }

  /** Pillar 4: Link persisted ledger digest with the last contiguous disk-flushed audit sequence. */
  onCheckpointCommit({digest, asOf, persistedAt, pendingCount, openCount, unresolvedCount, mode}) {
    const link = {
      ledgerDigest: digest,
      asOf,
      persistedAt,
      pendingCount,
      openCount,
      unresolvedCount,
      mode,
      auditLastContiguousSeq: this.#lastContiguousSeq,
      auditFlushedSeq: this.#flushedSeq,
      auditQueuedSeq: this.#seq,
      auditContinuityBroken: this.#continuityBroken,
    };
    this.#lastCheckpoint = link;
    this.#record('CHECKPOINT_COMMIT', link, persistedAt);
  }

  status() {
    return {
      enabled: true,
      version: AUDIT_VERSION,
      runId: this.#runId,
      observedFromAt: this.#observedFromAt,
      seq: this.#seq,
      flushedSeq: this.#flushedSeq,
      lastContiguousSeq: this.#lastContiguousSeq,
      queueDepth: this.#queue.length,
      maxQueue: this.#opts.maxQueue,
      dropped: {...this.#dropped},
      writeErrors: this.#writeErrors,
      lastError: this.#lastError,
      continuityBroken: this.#continuityBroken,
      files: this.#files.length,
      bytesUsed: this.#bytesUsed,
      maxTotalBytes: this.#opts.maxFileBytes * this.#opts.maxFiles,
      freeBytes: this.#freeBytes,
      minFreeBytes: this.#opts.minFreeBytes,
      denominators: {
        closed: {...this.#denominators.closed},
        expired: {...this.#denominators.expired},
        activeOrders: this.#activeOrders.size,
        activeInbox: this.#inboxMeta.size,
      },
      atrLevels: {...this.#atrLevels},
      atrCacheCauses: {...this.#atrCacheCauses},
      quoteRejects: {...this.#quoteRejects},
      streamCounters: {...this.#streamCounters},
      lastCheckpoint: this.#lastCheckpoint ? {...this.#lastCheckpoint} : null,
    };
  }
}

/**
 * Defensive offline / replay verifier for JSONL audit logs (Codex #4).
 * Detects partial lines, sequence gaps, duplicate/conflicting keys, and checkpoint digest mismatches.
 * Marks disrupted records as UNKNOWN; NEVER repairs or rewrites ledger files.
 */
export function analyzeAuditLog(rawLinesOrFiles, {ledgerDigest = null} = {}) {
  const lines = [];
  if (typeof rawLinesOrFiles === 'string') {
    lines.push(...rawLinesOrFiles.split('\n'));
  } else if (Array.isArray(rawLinesOrFiles)) {
    for (const item of rawLinesOrFiles) {
      if (typeof item === 'string' && fs.existsSync(item)) {
        lines.push(...fs.readFileSync(item, 'utf8').split('\n'));
      } else if (typeof item === 'string') {
        lines.push(item);
      }
    }
  }

  let parsed = 0, partialLines = 0;
  const seqGaps = [];
  const seqOutOfOrder = [];
  const duplicateSeqConflicts = [];
  const keyContentConflicts = [];
  const checkpointCommits = [];
  const reusedRejectedOriginEvents = [];
  const boundaryExpirations = {before1ms: 0, exact0ms: 0, after1ms: 0};
  const denominators = {closed: emptyDenom(), expired: emptyDenom()};
  const atrLevels = {};
  const atrCacheCauses = {};
  const seenSeqByRun = new Map(); // runId -> Map(seq -> canonicalJson)
  const lastSeqByRun = new Map(); // runId -> lastSeq
  const seenOrderEvents = new Map(); // eventKey -> canonicalJson
  const events = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || !line.trim()) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { partialLines++; continue; }
    if (!ev || typeof ev !== 'object' || !Number.isSafeInteger(ev.seq) || typeof ev.type !== 'string' || typeof ev.runId !== 'string') {
      partialLines++;
      continue;
    }
    parsed++;
    events.push(ev);

    let runSeqs = seenSeqByRun.get(ev.runId);
    if (!runSeqs) { runSeqs = new Map(); seenSeqByRun.set(ev.runId, runSeqs); }
    const canonical = JSON.stringify(ev);
    if (runSeqs.has(ev.seq)) {
      if (runSeqs.get(ev.seq) !== canonical) {
        duplicateSeqConflicts.push({runId: ev.runId, seq: ev.seq, line: i + 1});
      }
      continue;
    }
    runSeqs.set(ev.seq, canonical);

    const prev = lastSeqByRun.get(ev.runId);
    if (ev.type === 'AUDIT_GAP') {
      seqGaps.push({runId: ev.runId, from: ev.firstDroppedSeq, to: ev.lastDroppedSeq, reason: ev.reason});
    } else if (prev !== undefined) {
      if (ev.seq < prev) seqOutOfOrder.push({runId: ev.runId, prev, seq: ev.seq});
      else if (ev.seq > prev + 1) seqGaps.push({runId: ev.runId, from: prev + 1, to: ev.seq - 1, reason: 'MISSING_SEQ'});
    }
    if (prev === undefined || ev.seq > prev) lastSeqByRun.set(ev.runId, ev.seq);

    // Detect same semantic key with different content (e.g. forged/conflicting duplicate record).
    if (ev.orderId && ['ORDER_PENDING', 'ORDER_OPENED', 'ORDER_CLOSED', 'PENDING_EXPIRED'].includes(ev.type)) {
      const k = `${ev.type}|${ev.orderId}`;
      const strip = {...ev, seq: 0, runId: ''};
      const body = JSON.stringify(strip);
      if (seenOrderEvents.has(k) && seenOrderEvents.get(k) !== body) {
        keyContentConflicts.push({key: k, seq: ev.seq});
      } else {
        seenOrderEvents.set(k, body);
      }
    }

    if (ev.type === 'SIGNAL_CANDIDATE' && ev.atr?.decisionTime) {
      const d = ev.atr.decisionTime;
      atrLevels[d.verificationLevel] = (atrLevels[d.verificationLevel] ?? 0) + 1;
      atrCacheCauses[d.cacheCause] = (atrCacheCauses[d.cacheCause] ?? 0) + 1;
    }
    if (ev.reusedRejectedOrigin) reusedRejectedOriginEvents.push({seq: ev.seq, type: ev.type, symbol: ev.symbol});
    if (ev.type === 'INBOX_EXPIRED' || ev.type === 'PENDING_EXPIRED') {
      if (ev.deltaFromScheduledMs === -1) boundaryExpirations.before1ms++;
      else if (ev.deltaFromScheduledMs === 0) boundaryExpirations.exact0ms++;
      else if (ev.deltaFromScheduledMs === 1) boundaryExpirations.after1ms++;
    }
    if (ev.type === 'CHECKPOINT_COMMIT') checkpointCommits.push(ev);
  }

  const disrupted = partialLines > 0 || seqGaps.length > 0 || seqOutOfOrder.length > 0 ||
    duplicateSeqConflicts.length > 0 || keyContentConflicts.length > 0;
  const lastCommit = checkpointCommits.at(-1) ?? null;
  const checkpointDigestMismatch = Boolean(ledgerDigest && lastCommit && lastCommit.ledgerDigest !== ledgerDigest);
  const checkpointUnlinked = Boolean(ledgerDigest && !lastCommit);

  // Tally denominators defensively: if the log itself is corrupted/gapped, non-gap COMPLETE items downgrade to UNKNOWN.
  for (const ev of events) {
    if (ev.type === 'ORDER_CLOSED' && ev.completeness) {
      const c = disrupted && ev.completeness.status === 'COMPLETE'
        ? {...ev.completeness, status: 'UNKNOWN', unknownReasons: [...(ev.completeness.unknownReasons ?? []), 'LOG_DISRUPTED']}
        : ev.completeness;
      denominators.closed.total++;
      if (c.status === 'COMPLETE') denominators.closed.complete++;
      else if (c.status === 'CONFIRMED_GAP') {
        denominators.closed.confirmedGap++;
        if (c.overlapUnknown || disrupted) denominators.closed.confirmedGapOverlapUnknown++;
      } else denominators.closed.unknown++;
    } else if ((ev.type === 'INBOX_EXPIRED' || ev.type === 'PENDING_EXPIRED') && ev.completeness) {
      const c = disrupted && ev.completeness.status === 'COMPLETE'
        ? {...ev.completeness, status: 'UNKNOWN', unknownReasons: [...(ev.completeness.unknownReasons ?? []), 'LOG_DISRUPTED']}
        : ev.completeness;
      denominators.expired.total++;
      if (c.status === 'COMPLETE') denominators.expired.complete++;
      else if (c.status === 'CONFIRMED_GAP') {
        denominators.expired.confirmedGap++;
        if (c.overlapUnknown || disrupted) denominators.expired.confirmedGapOverlapUnknown++;
      } else denominators.expired.unknown++;
    }
  }

  return {
    parsed,
    partialLines,
    seqGaps,
    seqOutOfOrder,
    duplicateSeqConflicts,
    keyContentConflicts,
    disrupted,
    checkpointCommits: checkpointCommits.length,
    lastCheckpoint: lastCommit,
    checkpointDigestMismatch,
    checkpointUnlinked,
    denominators,
    atrLevels,
    atrCacheCauses,
    reusedRejectedOriginEvents,
    boundaryExpirations,
    events,
  };
}
