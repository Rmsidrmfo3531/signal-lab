// 추정 청산 히트맵 (Coinglass-style liquidation heatmap) for the "호가·CVD·청산맵" (#orderflow) screen
// (user 2026-12-02 09:19 KST "바로 진행해줘", items 1+2). Display only: nothing here places, sizes or scores a trade.
//
// Columns = closed bars (x: time), rows = a fixed price grid (y), cell = estimated liquidation USD in that price band
// "as seen at that bar". Each column is either
//  - 'stored': the live estimate the server saw during that bar (current mark + then L/S ratio), kept in a small file
//    (liq-heatmap-snapshots.json, per symbol/interval ring buffer + file-size cap), or
//  - 'rebuilt': orderflow.mjs estimateLiquidationMap run again on the candles up to that bar (its close as the mark,
//    that bar's OI (volume proxy when missing), the latest L/S ratio — per-bar L/S history is not in the series).
// The estimate formula itself is orderflow.mjs estimateLiquidationMap, unchanged. `distribution` (bar chart + TOP 5 of
// the 추정 청산맵 card) is the same estimate at the current mark split into 25 bands per side.
// Real liquidations: Gate.io contract_stats long_liq_usd / short_liq_usd per bar (orderflow series longLiqUsd /
// shortLiqUsd). They are per-bar totals, not single fills: a dot sits at the bar time and at the bar low (long
// liquidations) or high (short liquidations) as an approximate price.

import fs from 'node:fs';
import path from 'node:path';
import { estimateLiquidationMap } from './orderflow.mjs';
import { LIQ_HM_DEFAULT_INTERVAL, LIQ_HEATMAP_INTERVALS } from './public/liq_heatmap_ranges.js';

export { LIQ_HEATMAP_INTERVALS };
export const LIQ_HEATMAP_DEFAULTS = Object.freeze({
  interval: LIQ_HM_DEFAULT_INTERVAL,
  columns: 72, // bars shown (1h → 3 days, 15m → 18 h, 4h → 12 days)
  lookback: 72, // candles each column's estimate sees (estimateLiquidationMap itself reads at most the last 72)
  priceBins: 60,
  maxSnapshotsPerKey: 240,
  maxKeys: 30,
  maxFileBytes: 1_500_000,
  flushEveryMs: 60_000,
});
export const LIQ_SNAPSHOT_FILE = 'liq-heatmap-snapshots.json';

const num = (v, fb = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
};
const sig = v => Number(Number(v).toPrecision(7));

/** Smallest form of one estimateLiquidationMap result: bins with usd > 0 as [priceLow, priceHigh, usd]. */
export function compactLiqMap(map, t, at = null) {
  if (!map || !(num(map.markPrice) > 0)) return null;
  const pack = list => (Array.isArray(list) ? list : [])
    .filter(b => num(b.usd) > 0 && num(b.priceHigh) > num(b.priceLow) && num(b.priceLow) > 0)
    .map(b => [sig(b.priceLow), sig(b.priceHigh), Math.round(num(b.usd))]);
  return { t: num(t), at: at == null ? null : num(at), mark: sig(map.markPrice), span: num(map.spanPct, null), a: pack(map.above), b: pack(map.below) };
}

function validSnapshot(s) {
  return s && num(s.t) > 0 && num(s.mark) > 0 && Array.isArray(s.a) && Array.isArray(s.b);
}

/**
 * Per symbol+interval ring buffer of compact live estimates, persisted to one JSON file.
 * Caps: maxSnapshotsPerKey per key, maxKeys keys (least recently written dropped), maxFileBytes on disk (oldest
 * snapshots of the largest key dropped first). A missing or broken file starts empty; a failed write is logged only.
 */
export class LiqSnapshotBook {
  constructor({
    directory = null,
    fileName = LIQ_SNAPSHOT_FILE,
    maxSnapshotsPerKey = LIQ_HEATMAP_DEFAULTS.maxSnapshotsPerKey,
    maxKeys = LIQ_HEATMAP_DEFAULTS.maxKeys,
    maxFileBytes = LIQ_HEATMAP_DEFAULTS.maxFileBytes,
    flushEveryMs = LIQ_HEATMAP_DEFAULTS.flushEveryMs,
    now = () => Date.now(),
    log = () => {},
  } = {}) {
    Object.assign(this, { maxSnapshotsPerKey, maxKeys, maxFileBytes, flushEveryMs, now, log });
    this.file = directory ? path.join(directory, fileName) : null;
    this.keys = new Map(); // key -> { updatedAt, list: [snapshot sorted by t] }
    this.dirty = false;
    this.lastFlushAt = -Infinity;
    if (this.file) {
      try {
        if (fs.existsSync(this.file)) {
          const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
          const entries = raw && typeof raw.keys === 'object' && raw.keys ? Object.entries(raw.keys) : [];
          for (const [key, v] of entries) {
            const list = (Array.isArray(v?.list) ? v.list : []).filter(validSnapshot).sort((x, y) => x.t - y.t).slice(-maxSnapshotsPerKey);
            if (list.length) this.keys.set(key, { updatedAt: num(v.updatedAt), list });
          }
          this.#trimKeys();
        }
      } catch (e) {
        this.keys.clear();
        log('[LIQ-HEATMAP] 스냅샷 파일 읽기 실패(빈 상태로 시작)', e?.message);
      }
    }
  }

  static key(symbol, interval) { return `${String(symbol || '').toUpperCase()}|${interval}`; }

  get(symbol, interval) { return this.keys.get(LiqSnapshotBook.key(symbol, interval))?.list.slice() || []; }

  size() { let n = 0; for (const v of this.keys.values()) n += v.list.length; return n; }

  /** Insert or replace (same bar time) one compact snapshot. Returns true when stored. */
  record(symbol, interval, snapshot) {
    if (!validSnapshot(snapshot)) return false;
    const key = LiqSnapshotBook.key(symbol, interval);
    let entry = this.keys.get(key);
    if (!entry) { entry = { updatedAt: 0, list: [] }; this.keys.set(key, entry); }
    entry.updatedAt = this.now();
    const i = entry.list.findIndex(s => s.t === snapshot.t);
    if (i >= 0) entry.list[i] = snapshot;
    else {
      entry.list.push(snapshot);
      entry.list.sort((x, y) => x.t - y.t);
      if (entry.list.length > this.maxSnapshotsPerKey) entry.list = entry.list.slice(-this.maxSnapshotsPerKey);
    }
    this.#trimKeys();
    this.dirty = true;
    this.flush();
    return true;
  }

  #trimKeys() {
    while (this.keys.size > this.maxKeys) {
      let oldKey = null, oldAt = Infinity;
      for (const [k, v] of this.keys) if (v.updatedAt < oldAt) { oldAt = v.updatedAt; oldKey = k; }
      this.keys.delete(oldKey);
    }
  }

  /** JSON body under maxFileBytes: drops the oldest snapshot of the largest key until it fits. */
  serialize() {
    const build = () => JSON.stringify({ version: 1, at: this.now(), keys: Object.fromEntries(this.keys) });
    let body = build();
    while (Buffer.byteLength(body) > this.maxFileBytes && this.size() > 0) {
      const over = Buffer.byteLength(body) - this.maxFileBytes;
      let big = null;
      for (const v of this.keys.values()) if (!big || v.list.length > big.list.length) big = v;
      // Drop roughly enough snapshots in one step (each ~ body / size bytes), at least one.
      const per = Math.max(1, Buffer.byteLength(body) / Math.max(1, this.size()));
      big.list.splice(0, Math.max(1, Math.min(big.list.length, Math.ceil(over / per))));
      for (const [k, v] of this.keys) if (!v.list.length) this.keys.delete(k);
      body = build();
    }
    return body;
  }

  flush({ force = false } = {}) {
    if (!this.file || !this.dirty) return false;
    const t = this.now();
    if (!force && t - this.lastFlushAt < this.flushEveryMs) return false;
    this.lastFlushAt = t;
    const tmp = `${this.file}.tmp-${process.pid}`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, this.serialize());
      fs.renameSync(tmp, this.file);
      this.dirty = false;
      return true;
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      this.log('[LIQ-HEATMAP] 스냅샷 저장 실패', e?.message);
      return false;
    }
  }
}

/** Estimate for one closed bar j, re-using estimateLiquidationMap on the candles up to j (close = mark). */
const hasHistoricalOi = bar => num(bar.oiUsd) > 0 && bar.hasHistoricalOi !== false;

export function rebuildColumnMap(series, j, { lookback = LIQ_HEATMAP_DEFAULTS.lookback, lsrRatio = 1 } = {}) {
  const bar = series[j];
  if (!bar) return null;
  const candles = series.slice(Math.max(0, j - lookback + 1), j + 1);
  return estimateLiquidationMap({
    candles,
    markPrice: num(bar.c),
    oiUsd: hasHistoricalOi(bar) ? num(bar.oiUsd) : 0,
    lsrRatio,
  });
}

/** Real liquidation dots (per-bar totals) from an orderflow series. Empty list when nothing was liquidated. */
export function realLiquidationDots(series = [], { intervalMs = 3_600_000, fromT = -Infinity } = {}) {
  const dots = [];
  for (const bar of Array.isArray(series) ? series : []) {
    const t = num(bar?.t);
    if (!(t > 0) || t < fromT) continue;
    const longUsd = Math.round(num(bar.longLiqUsd));
    const shortUsd = Math.round(num(bar.shortLiqUsd));
    if (longUsd > 0 && num(bar.l) > 0) dots.push({ t, tEnd: t + intervalMs, side: 'LONG_LIQ', usd: longUsd, price: num(bar.l), priceBasis: 'BAR_LOW' });
    if (shortUsd > 0 && num(bar.h) > 0) dots.push({ t, tEnd: t + intervalMs, side: 'SHORT_LIQ', usd: shortUsd, price: num(bar.h), priceBasis: 'BAR_HIGH' });
  }
  return dots;
}

/** Spread [lo, hi, usd] bands over a fixed grid in proportion to overlap; out-of-range parts are dropped. */
function addBands(target, bands, { minPrice, step, bins }) {
  for (const [lo, hi, usd] of bands) {
    const width = hi - lo;
    if (!(width > 0) || !(usd > 0)) continue;
    const first = Math.max(0, Math.floor((lo - minPrice) / step));
    const last = Math.min(bins - 1, Math.floor((hi - minPrice) / step));
    for (let k = first; k <= last; k++) {
      const cLo = minPrice + k * step, cHi = cLo + step;
      const overlap = Math.min(hi, cHi) - Math.max(lo, cLo);
      if (overlap > 0) target[k] += usd * (overlap / width);
    }
  }
}

/**
 * Pure heatmap payload. series: orderflow series (closed bars, oldest first) of `interval`.
 * liquidationMap: the live estimate (current mark) — drawn as the right-most "now" column and used for the labels.
 */
export function buildLiquidationHeatmap({
  symbol = '',
  interval = LIQ_HEATMAP_DEFAULTS.interval,
  source = null,
  series = [],
  liquidationMap = null,
  markPrice = 0,
  lsrRatio = 1,
  stored = [],
  hasActualLiq = false,
  range = null,
  currentBarT = null,
  columns = LIQ_HEATMAP_DEFAULTS.columns,
  lookback = LIQ_HEATMAP_DEFAULTS.lookback,
  priceBins = LIQ_HEATMAP_DEFAULTS.priceBins,
  now = Date.now(),
} = {}) {
  const intervalMs = LIQ_HEATMAP_INTERVALS[interval] || 3_600_000;
  const sorted = (Array.isArray(series) ? series : []).filter(b => num(b?.t) > 0 && num(b?.c) > 0).sort((a, b) => a.t - b.t);
  const liveT = currentBarT ?? (num(sorted.at(-1)?.t) + intervalMs);
  const base = {
    ok: true, isEstimated: true, symbol, interval, intervalMs, range, source, at: now,
    markPrice: num(markPrice) || num(liquidationMap?.markPrice) || num(sorted.at(-1)?.c),
    columns: [], shortUsd: [], longUsd: [], minPrice: 0, maxPrice: 0, priceBins, maxCellUsd: 0,
    liquidationMap: liquidationMap || null,
    realLiquidations: { available: false, coveredColumns: 0, source: hasActualLiq ? 'GATEIO_CONTRACT_STATS' : null, granularity: 'BAR_TOTAL', dots: [] },
    snapshots: { stored: 0, rebuilt: 0 },
    history: { requestedColumns: columns, availableColumns: 0, volumeProxyColumns: 0 },
  };
  if (sorted.length < 4) return { ...base, empty: true };

  const startIdx = Math.max(0, sorted.length - columns);
  const storedByT = new Map((Array.isArray(stored) ? stored : []).filter(validSnapshot).map(s => [s.t, s]));
  const cols = [];
  const cutoff = range ? liveT - columns * intervalMs : -Infinity;
  let availableColumns = 0, volumeProxyColumns = 0, coveredColumns = 0;
  for (let j = startIdx; j < sorted.length; j++) {
    const bar = sorted[j];
    if (bar.t < cutoff || bar.t >= liveT) continue;
    appendGaps(bar.t);
    let snap = storedByT.get(bar.t);
    let src = 'stored';
    let oiBasis = null;
    if (!snap) {
      snap = compactLiqMap(rebuildColumnMap(sorted, j, { lookback, lsrRatio }), bar.t);
      src = 'rebuilt';
      oiBasis = hasHistoricalOi(bar) ? 'HISTORICAL_OI' : 'VOLUME_PROXY';
      if (oiBasis === 'VOLUME_PROXY') volumeProxyColumns++;
    }
    cols.push({ t: bar.t, o: num(bar.o), h: num(bar.h), l: num(bar.l), c: num(bar.c), src, oiBasis, snap });
    availableColumns++;
    if (bar.hasActualLiq ?? (num(bar.longLiqUsd) > 0 || num(bar.shortLiqUsd) > 0)) coveredColumns++;
  }
  if (!availableColumns) return { ...base, empty: true };
  function appendGaps(until) {
    if (!range || !cols.length) return;
    for (let t = cols.at(-1).t + intervalMs; t < until; t += intervalMs) cols.push({ t, src: 'missing' });
  }
  appendGaps(liveT);
  // "now" column: the live estimate for the bar in progress (no candle yet).
  const liveSnap = liquidationMap ? compactLiqMap(liquidationMap, liveT, now) : null;
  if (liveSnap) cols.push({ t: liveSnap.t, o: null, h: null, l: null, c: null, src: 'live', snap: liveSnap });

  // Price grid: candle range of the shown bars ∪ the live estimate's span, 0.5 % padding.
  let lo = Infinity, hi = -Infinity;
  for (const c of cols) {
    if (c.l > 0) lo = Math.min(lo, c.l);
    if (c.h > 0) hi = Math.max(hi, c.h);
  }
  const mark = base.markPrice;
  const span = num(liquidationMap?.spanPct) / 100;
  if (mark > 0 && span > 0) { lo = Math.min(lo, mark * (1 - span)); hi = Math.max(hi, mark * (1 + span)); }
  if (!(hi > lo) || !(lo > 0)) return { ...base, empty: true };
  lo *= 0.995; hi *= 1.005;
  const step = (hi - lo) / priceBins;
  const grid = { minPrice: lo, step, bins: priceBins };

  const shortUsd = [], longUsd = [];
  let maxCell = 0, nStored = 0, nRebuilt = 0;
  for (const c of cols) {
    const s = new Array(priceBins).fill(0), l = new Array(priceBins).fill(0);
    if (c.snap) {
      addBands(s, c.snap.a, grid);
      addBands(l, c.snap.b, grid);
    }
    const sr = s.map(Math.round), lr = l.map(Math.round);
    for (let k = 0; k < priceBins; k++) maxCell = Math.max(maxCell, sr[k], lr[k]);
    shortUsd.push(sr);
    longUsd.push(lr);
    if (c.src === 'stored') nStored++; else if (c.src === 'rebuilt') nRebuilt++;
  }

  const firstT = cols[0].t;
  const dots = hasActualLiq ? realLiquidationDots(sorted.filter(bar => bar.t < liveT), { intervalMs, fromT: firstT }) : [];
  return {
    ...base,
    columns: cols.map(({ t, o, h, l, c, src, oiBasis }) => ({ t, o, h, l, c, src, oiBasis })),
    shortUsd,
    longUsd,
    minPrice: sig(lo),
    maxPrice: sig(hi),
    priceStep: sig(step),
    maxCellUsd: maxCell,
    realLiquidations: { ...base.realLiquidations, available: hasActualLiq && coveredColumns > 0, coveredColumns: hasActualLiq ? coveredColumns : 0, dots },
    snapshots: { stored: nStored, rebuilt: nRebuilt },
    history: { requestedColumns: columns, availableColumns, volumeProxyColumns },
  };
}

export const LIQ_DIST_BINS_PER_SIDE = 25; // 50 price bars over the estimate's own ±spanPct range (4.5–14 %)
const LSR_SOURCE_KO = {
  BINANCE: { TOP_TRADER: '바이낸스 상위 트레이더 롱숏 포지션비 기준', ACCOUNT: '바이낸스 롱숏 계좌비 기준' },
  GATEIO: { TOP_TRADER: 'Gate.io 상위 트레이더 롱숏 비율 기준', ACCOUNT: 'Gate.io 롱숏 계좌비 기준' },
};

/**
 * 추정 청산맵 bar-chart payload (read-only, display only): orderflow.mjs estimateLiquidationMap (same inputs as the
 * screen's live estimate: all candles, mark, OI, top-trader ratio first then account ratio) at a finer price split.
 * bins: low → high price; below the mark only longUsd (long liquidations), above only shortUsd. Side totals equal the
 * 9-bin estimate's totals (same formula, finer bins). The L/S ratio is clamped to 0.33..3 by the formula; longSharePct
 * is the share the formula actually used.
 */
export function buildLiquidationDistribution({
  candles = [],
  markPrice = 0,
  oiUsd = 0,
  ratios = null,
  source = null,
  interval = null,
  binsPerSide = LIQ_DIST_BINS_PER_SIDE,
  topN = 5,
} = {}) {
  const list = Array.isArray(candles) ? candles : [];
  const top = num(ratios?.topTrader?.ratio) > 0 ? num(ratios.topTrader.ratio) : null;
  const acc = num(ratios?.account?.ratio) > 0 ? num(ratios.account.ratio) : null;
  const lsrRatio = top ?? acc ?? 1;
  const lsrSource = top != null ? 'TOP_TRADER' : acc != null ? 'ACCOUNT' : 'DEFAULT';
  const used = Math.min(3, Math.max(0.33, lsrRatio));
  const oi = num(oiUsd) > 0 ? num(oiUsd) : 0;
  const venue = String(source || 'BINANCE').toUpperCase() === 'GATEIO' ? 'GATEIO' : 'BINANCE';
  const map = estimateLiquidationMap({ candles: list, markPrice: num(markPrice), oiUsd: oi, lsrRatio, binsPerSide });
  const mark = num(map.markPrice);
  const base = {
    isEstimated: true,
    interval,
    lookbackBars: Math.min(72, list.length),
    markPrice: mark,
    spanPct: map.spanPct ?? null,
    binsPerSide: 0,
    bins: [],
    totals: { longUsd: 0, shortUsd: 0 },
    maxLong: null,
    maxShort: null,
    topLong: [],
    topShort: [],
    oiUsd: oi > 0 ? Math.round(oi) : null,
    oiSource: oi > 0 ? 'OPEN_INTEREST' : 'VOLUME_PROXY',
    lsrRatio: Number(lsrRatio.toFixed(4)),
    lsrSource,
    lsrSourceKo: lsrSource === 'DEFAULT' ? '롱숏 비율 자료 없음 · 50% 가정' : LSR_SOURCE_KO[venue][lsrSource],
    lsrClamped: used !== lsrRatio,
    longSharePct: Math.round((used / (1 + used)) * 1000) / 10,
  };
  if (!(mark > 0) || !map.above?.length || !map.below?.length) return { ...base, empty: true };
  const pick = b => ({ price: b.price, priceLow: b.priceLow, priceHigh: b.priceHigh, distPct: b.distPct, usd: b.usd, lev: b.dominantLeverage });
  const below = [...map.below].reverse(); // low → high, ends at the mark
  const bins = [
    ...below.map(b => ({ ...pick(b), side: 'LONG_LIQ', longUsd: b.usd, shortUsd: 0 })),
    ...map.above.map(b => ({ ...pick(b), side: 'SHORT_LIQ', longUsd: 0, shortUsd: b.usd })),
  ].map(({ usd, ...b }) => b);
  // Largest first; equal amounts → nearer the mark first (stable, deterministic).
  const rank = side => side.filter(b => b.usd > 0).sort((a, b) => b.usd - a.usd || Math.abs(a.distPct) - Math.abs(b.distPct)).map(pick);
  const longRank = rank(map.below), shortRank = rank(map.above);
  const longTotal = map.below.reduce((a, b) => a + b.usd, 0);
  const shortTotal = map.above.reduce((a, b) => a + b.usd, 0);
  return {
    ...base,
    empty: longTotal + shortTotal <= 0,
    binsPerSide: map.below.length,
    minPrice: bins[0].priceLow,
    maxPrice: bins.at(-1).priceHigh,
    bins,
    totals: { longUsd: longTotal, shortUsd: shortTotal },
    maxLong: longRank[0] || null,
    maxShort: shortRank[0] || null,
    topLong: longRank.slice(0, topN),
    topShort: shortRank.slice(0, topN),
  };
}

/**
 * Orderflow snapshot (fetchOrderflow result of `interval`) → heatmap payload. Records the live estimate in `book`
 * (keyed at the bar in progress, so it replaces the rebuilt column once that bar closes). A book failure is ignored.
 */
export function liqHeatmapFromOrderflow(data, { interval = LIQ_HEATMAP_DEFAULTS.interval, book = null, now = Date.now(), ...opts } = {}) {
  if (!data?.ok) return { ok: false, error: 'NO_ORDERFLOW' };
  const intervalMs = LIQ_HEATMAP_INTERVALS[interval] || 3_600_000;
  const currentBarT = opts.range ? Math.floor(now / intervalMs) * intervalMs : null;
  const series = (Array.isArray(data.series) ? data.series : []).filter(bar => currentBarT == null || bar.t < currentBarT);
  const liveCandles = series.slice(-(LIQ_HEATMAP_DEFAULTS.columns + LIQ_HEATMAP_DEFAULTS.lookback));
  const lsrRatio = data.ratios?.topTrader?.ratio ?? data.ratios?.account?.ratio ?? 1;
  const liquidationMap = opts.range ? estimateLiquidationMap({ candles: liveCandles, markPrice: data.price?.mark, oiUsd: data.oi?.usd, lsrRatio }) : data.liquidationMap;
  let stored = [];
  if (book) {
    try {
      const last = series.at(-1);
      const nextBar = num(last?.t) + intervalMs;
      if (last && liquidationMap && (currentBarT == null || nextBar === currentBarT)) {
        book.record(data.symbol, interval, compactLiqMap(liquidationMap, nextBar, now));
      }
      stored = book.get(data.symbol, interval);
    } catch {}
  }
  const distribution = buildLiquidationDistribution({
    candles: liveCandles,
    markPrice: data.price?.mark,
    oiUsd: data.oi?.usd,
    ratios: data.ratios,
    source: data.source,
    interval,
  });
  const heatmap = buildLiquidationHeatmap({
    symbol: data.symbol,
    interval,
    source: data.source || null,
    series,
    liquidationMap: liquidationMap || null,
    markPrice: data.price?.mark,
    lsrRatio,
    stored,
    hasActualLiq: Boolean(data.liquidations?.hasActualData),
    now,
    currentBarT,
    ...opts,
  });
  return { ...heatmap, distribution };
}
