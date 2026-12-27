// Real-time Kimchi Premium (Upbit & Bithumb vs global spot) monitor, deposit/withdrawal (`doors`) filter,
// orderbook re-verification, 1h-median spike + per-coin target alerts, and on-demand 1h~1y historical chart loader.
// Design ported & adapted from extb001-afk/DG-Wallet-Tracker (MIT) for signal-lab's zero-dependency Node >=22 runtime.
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteStore } from './persistence.mjs';

export const KIMCHI_DEFAULTS = Object.freeze({
  basis: 'bank', // 'bank' (USD/KRW FX) | 'tether' (KRW-USDT)
  spikePct: 3.0, // +3.0%p above 1h median triggers alert
  includeBlocked: false,
  alertsEnabled: false,
  pollMs: 15_000,
  doorsPollMs: 5 * 60_000,
  doorsAlertFreshMs: 30_000,
  shutHoldMs: 15 * 60_000,
  doorsBackoffMs: 10 * 60_000,
  doorsMaxAgeMs: 20 * 60_000, // older than this, nobody knows whether deposits and withdrawals are open
  viewIdleMs: 2 * 60_000, // with no alert to give, prices are read only while somebody looks
  saveMs: 5 * 60_000,
  bankMaxAgeMs: 60 * 60_000,
  tetherMaxAgeMs: 10 * 60_000,
  rateOutlierPct: 0.02, // pause bank-basis alerts if USD/KRW deviates > 2% from 1h median
  maxSpreadGlobal: 1.02,
  maxSpreadKrw: 1.05,
  staleTradeMs: 7 * 60_000, // Upbit last-trade staleness guard
  baselineWindowMs: 60 * 60_000,
  baselineMinSpanMs: 15 * 60_000,
  baselineMinSamples: 3,
  otherCoinMaxUsualPct: 50, // |usual| > 50% treated as ticker collision
  cooldownMs: 10 * 60_000,
  marketBundleCount: 6,
  marketTideMinCoins: 50,
  maxTargets: 50,
});

export const KIMCHI_SPANS = Object.freeze({
  '1h':  { ms: 1 * 3600_000,   stepMs: 60_000,       upbit: 'minutes/1',  bithumb: 'minutes/1',  binance: '1m',  limit: 65,  cbPeriod: 'hour' },
  '6h':  { ms: 6 * 3600_000,   stepMs: 5 * 60_000,   upbit: 'minutes/5',  bithumb: 'minutes/5',  binance: '5m',  limit: 75,  cbPeriod: 'day' },
  '24h': { ms: 24 * 3600_000,  stepMs: 15 * 60_000,  upbit: 'minutes/15', bithumb: 'minutes/15', binance: '15m', limit: 100, cbPeriod: 'day' },
  '7d':  { ms: 7 * 86400_000,  stepMs: 3600_000,     upbit: 'minutes/60', bithumb: 'minutes/60', binance: '1h',  limit: 170, cbPeriod: 'week' },
  '30d': { ms: 30 * 86400_000, stepMs: 4 * 3600_000, upbit: 'minutes/240',bithumb: 'minutes/60', bithumbStepMs: 3600_000, binance: '4h',  limit: 185, cbPeriod: 'month' },
  '1y':  { ms: 365 * 86400_000,stepMs: 86400_000,    upbit: 'days',       bithumb: 'days',       binance: '1d',  limit: 370, cbPeriod: 'year' },
});

const STABLE_EXCLUSIONS = new Set(['USDT', 'USDC', 'FDUSD', 'DAI', 'TUSD', 'USDE', 'PYUSD', 'BUSD', 'USD1']);

const num = v => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function median(values) {
  const arr = (values || []).filter(v => Number.isFinite(v)).sort((a, b) => a - b);
  if (!arr.length) return null;
  const m = arr.length >> 1;
  return arr.length % 2 ? arr[m] : (arr[m - 1] + arr[m]) / 2;
}

export function computePremiumPct(krwPrice, usdPrice, rate) {
  const k = num(krwPrice), u = num(usdPrice), r = num(rate);
  if (!(k > 0 && u > 0 && r > 0)) return null;
  return ((k / (u * r)) - 1) * 100;
}

function midPrice(bid, ask, maxSpread) {
  const b = num(bid), a = num(ask);
  if (!(b > 0 && a > 0) || a < b) return null;
  if (a / b > maxSpread) return null;
  return (b + a) / 2;
}

async function fetchJson(url, { fetcher = globalThis.fetch, timeoutMs = 8000 } = {}) {
  const res = await fetcher(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'signal-lab-kimchi/1.0' },
    signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined,
  });
  if (!res?.ok) {
    const err = Error(`HTTP ${res?.status ?? 'ERR'} ${url}`);
    err.status = res?.status ?? 0;
    throw err;
  }
  return res.json();
}

/** Parse Upbit wallet status response (https://ccx.upbit.com/api/v1/status/wallet). */
export function parseUpbitDoors(rows) {
  const out = {};
  if (!Array.isArray(rows)) return out;
  for (const r of rows) {
    const sym = String(r?.currency || '').trim().toUpperCase();
    if (!sym) continue;
    const st = String(r?.wallet_state || '').trim().toLowerCase();
    let deposit = null, withdraw = null;
    if (st === 'working') { deposit = true; withdraw = true; }
    else if (st === 'deposit_only') { deposit = true; withdraw = false; }
    else if (st === 'withdraw_only') { deposit = false; withdraw = true; }
    else if (st === 'paused' || st === 'unsupported') { deposit = false; withdraw = false; }
    if (deposit === null && withdraw === null) continue;
    // Multi-network currencies on Upbit: open if ANY network allows deposit / withdraw.
    const prev = out[sym];
    out[sym] = {
      in: prev ? (prev.in === true || deposit === true) : deposit,
      out: prev ? (prev.out === true || withdraw === true) : withdraw,
      state: st,
    };
  }
  return out;
}

/** Parse Bithumb assets status response (https://api.bithumb.com/public/assetsstatus/ALL). */
export function parseBithumbDoors(payload) {
  const out = {};
  const data = payload?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return out;
  for (const [k, v] of Object.entries(data)) {
    const sym = String(k || '').trim().toUpperCase();
    if (!sym || !v || typeof v !== 'object') continue;
    const dep = v.deposit_status, wd = v.withdrawal_status;
    const inOk = dep === 1 || dep === '1' || dep === true ? true : (dep === 0 || dep === '0' || dep === false ? false : null);
    const outOk = wd === 1 || wd === '1' || wd === true ? true : (wd === 0 || wd === '0' || wd === false ? false : null);
    if (inOk === null && outOk === null) continue;
    out[sym] = { in: inOk, out: outOk };
  }
  return out;
}

export function isDoorShut(door) {
  if (!door) return false;
  return door.in === false || door.out === false;
}

export function doorStatusLabel(door) {
  if (!door) return '입출금 모름';
  if (door.unknown) return '입출금 확인 불가';
  if (door.in === true && door.out === true) return '정상';
  if (door.in === false && door.out === false) return '입출금 중단';
  if (door.in === false) return '입금 중단';
  if (door.out === false) return '출금 중단';
  return '입출금 모름';
}

function readJsonSafe(file, fallback) {
  try {
    if (file && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  return fallback;
}

/** Verify live Korean orderbook midpoint before firing an alert (prevents stale last-trade false positives). */
export async function verifyKoreanOrderbook(exchange, symbols, { fetcher = globalThis.fetch, maxSpread = KIMCHI_DEFAULTS.maxSpreadKrw } = {}) {
  const syms = [...new Set((symbols || []).map(s => String(s || '').trim().toUpperCase()).filter(Boolean))].slice(0, 400);
  const out = new Map();
  if (!syms.length) return out;
  if (exchange === 'upbit') {
    const queryBatch = async batch => {
      const markets = batch.map(s => `KRW-${s}`).join(',');
      try {
        const rows = await fetchJson(`https://api.upbit.com/v1/orderbook?count=1&markets=${encodeURIComponent(markets)}`, { fetcher, timeoutMs: 6000 });
        for (const r of Array.isArray(rows) ? rows : []) {
          const sym = String(r?.market || '').replace(/^KRW-/, '').toUpperCase();
          const unit = Array.isArray(r?.orderbook_units) ? r.orderbook_units[0] : null;
          const mid = midPrice(unit?.bid_price, unit?.ask_price, maxSpread);
          if (sym && mid > 0) out.set(sym, mid);
        }
      } catch (e) {
        // Split batch on 404 (unknown ticker) so remaining valid symbols still verify.
        if (e?.status === 404 && batch.length > 1) {
          const mid = batch.length >> 1;
          await queryBatch(batch.slice(0, mid));
          await queryBatch(batch.slice(mid));
        }
      }
    };
    for (let i = 0; i < syms.length; i += 40) await queryBatch(syms.slice(i, i + 40));
    return out;
  }
  if (exchange === 'bithumb') {
    try {
      const data = await fetchJson('https://api.bithumb.com/public/orderbook/ALL_KRW?count=1', { fetcher, timeoutMs: 6000 });
      const map = data?.data || {};
      for (const sym of syms) {
        const entry = map[sym];
        const bid = entry?.bids?.[0]?.price;
        const ask = entry?.asks?.[0]?.price;
        const mid = midPrice(bid, ask, maxSpread);
        if (mid > 0) out.set(sym, mid);
      }
    } catch {}
  }
  return out;
}

/**
 * Fetch on-demand historical Kimchi Premium series (1h ~ 1y) without DB persistence.
 * Uses public Upbit/Bithumb candles + Binance spot klines (fallback Gate spot) + historical USD/KRW or KRW-USDT.
 */
export async function fetchKimchiHistory({
  exchange = 'upbit',
  symbol = 'BTC',
  span = '24h',
  basis = 'bank',
  fetcher = globalThis.fetch,
  now = Date.now,
} = {}) {
  const ex = exchange === 'bithumb' ? 'bithumb' : 'upbit';
  const sym = String(symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!sym) throw Object.assign(Error('INVALID_SYMBOL'), { httpStatus: 400 });
  const spec = KIMCHI_SPANS[span] || KIMCHI_SPANS['24h'];
  const effectiveBasis = basis === 'tether' ? 'tether' : 'bank';
  const nowMs = typeof now === 'function' ? now() : Number(now) || Date.now();
  const cutoff = nowMs - spec.ms;

  const parseUpbitCandles = rows => {
    const pts = [];
    for (const r of Array.isArray(rows) ? rows : []) {
      const rawT = r?.candle_date_time_utc;
      const t = rawT ? Date.parse(rawT.endsWith('Z') ? rawT : `${rawT}Z`) : num(r?.timestamp);
      const c = num(r?.trade_price);
      if (t > 0 && c > 0) pts.push({ t, price: c });
    }
    return pts.sort((a, b) => a.t - b.t);
  };

  // The day of Bithumb ends at midnight in Korea (UTC+9), that of Upbit at 00:00 UTC (09:00 KST).
  const dayZone = ex === 'bithumb' ? 9 : 0;
  const fetchKrCandles = async (venue, coin) => {
    const host = venue === 'upbit' ? 'https://api.upbit.com' : 'https://api.bithumb.com';
    const step = venue === 'bithumb' && spec.bithumbStepMs ? spec.bithumbStepMs : spec.stepMs;
    // `to` without a zone is UTC at Upbit and Korean time at Bithumb.
    const text = ms => new Date(ms + (venue === 'bithumb' ? 9 * 3600_000 : 0)).toISOString().slice(0, 19);
    const from = cutoff - 2 * spec.stepMs;
    let pts = [], to = null;
    for (let page = 0; page < 6; page++) {
      const want = Math.min(200, Math.ceil(((to ?? nowMs) - from) / step) + 1);
      const url = `${host}/v1/candles/${spec[venue]}?market=KRW-${coin}&count=${want}${to === null ? '' : `&to=${encodeURIComponent(text(to))}`}`;
      let rows;
      try { rows = parseUpbitCandles(await fetchJson(url, { fetcher })); }
      catch (e) { if (page === 0) throw e; break; }
      if (!rows.length || (to !== null && rows[0].t >= to)) break;
      pts = [...rows.filter(r => to === null || r.t < to), ...pts];
      to = rows[0].t;
      if (to <= from || want < 200) break;
    }
    return pts;
  };

  const fetchGlobalCandles = async coin => {
    // On daily candles Binance is asked for the same day as the Korean exchange's.
    const tz = spec.binance === '1d' && dayZone ? `&timeZone=${dayZone}` : '';
    try {
      const rows = await fetchJson(`https://data-api.binance.vision/api/v3/klines?symbol=${coin}USDT&interval=${spec.binance}&limit=${Math.min(500, spec.limit)}${tz}`, { fetcher });
      if (Array.isArray(rows) && rows.length) {
        return {
          venue: 'binance',
          points: rows.map(r => ({ t: num(r?.[0]), price: num(r?.[4]) })).filter(p => p.t > 0 && p.price > 0),
        };
      }
    } catch {}
    // Fallback: Gate.io public spot candlesticks. Its day is Upbit's, not Bithumb's: there the day's close comes from 1h bars
    // (as far back as they go) rather than from another moment.
    try {
      const daily = spec.binance === '1d' && dayZone;
      const rows = await fetchJson(`https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=${coin}_USDT&interval=${daily ? '1h' : spec.binance}&limit=${daily ? 999 : Math.min(500, spec.limit)}`, { fetcher });
      if (Array.isArray(rows) && rows.length) {
        return {
          venue: 'gate',
          points: rows.map(r => ({ t: num(r?.[0]) * 1000, price: num(r?.[2]) })).filter(p => p.t > 0 && p.price > 0).sort((a, b) => a.t - b.t),
        };
      }
    } catch {}
    return { venue: null, points: [] };
  };

  // Only today's rate was to be had: a chart over months is then off by as much as the won moved.
  let rateApprox = false;
  const fetchRateSeries = async () => {
    if (effectiveBasis === 'tether') {
      try {
        return await fetchKrCandles('upbit', 'USDT');
      } catch {
        return [];
      }
    }
    try {
      const res = await fetchJson(`https://api.coinbase.com/v2/prices/USDC-KRW/historic?period=${spec.cbPeriod}`, { fetcher });
      const prices = res?.data?.prices;
      if (Array.isArray(prices)) {
        return prices
          .map(p => ({ t: num(p?.time) * 1000, price: num(p?.price) }))
          .filter(p => p.t > 0 && p.price > 0)
          .sort((a, b) => a.t - b.t);
      }
    } catch {}
    // Fallback to current spot USD/KRW rate if historic endpoint fails
    try {
      const res = await fetchJson('https://api.coinbase.com/v2/exchange-rates?currency=USD', { fetcher });
      const r = num(res?.data?.rates?.KRW);
      if (r > 0) { rateApprox = true; return [{ t: nowMs, price: r }]; }
    } catch {}
    return [];
  };

  const [krPts, globalRes, ratePts] = await Promise.all([
    fetchKrCandles(ex, sym).catch(() => []),
    fetchGlobalCandles(sym),
    fetchRateSeries(),
  ]);

  const interp = (series, t, maxDistMs) => {
    if (!series.length) return null;
    if (series.length === 1) return series[0].price;
    let lo = 0, hi = series.length - 1;
    if (t <= series[0].t) return series[0].t - t <= maxDistMs ? series[0].price : null;
    if (t >= series[hi].t) return t - series[hi].t <= maxDistMs ? series[hi].price : null;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (series[mid].t <= t) lo = mid;
      else hi = mid;
    }
    const a = series[lo], b = series[hi];
    if (Math.min(t - a.t, b.t - t) > maxDistMs) return null;
    const spanT = b.t - a.t;
    if (!(spanT > 0)) return a.price;
    return a.price + ((b.price - a.price) * (t - a.t)) / spanT;
  };

  // Buckets begin where the candles of this exchange begin; what is compared is the price at the END of each candle.
  const origin = spec.stepMs === 86400_000 ? -dayZone * 3600_000 : 0;
  const snap = t => Math.floor((t - origin) / spec.stepMs) * spec.stepMs + origin;
  const globalByBucket = new Map();
  for (const p of globalRes.points) globalByBucket.set(snap(p.t), p.price);

  const points = [];
  const rateMaxGap = Math.max(spec.stepMs * 4, 24 * 3600_000);
  for (const kp of krPts) {
    if (kp.t < cutoff - spec.stepMs) continue;
    const bucket = snap(kp.t);
    const usd = globalByBucket.get(bucket) ?? interp(globalRes.points, kp.t, spec.stepMs * 2);
    const rate = interp(ratePts, Math.min(nowMs, bucket + spec.stepMs), rateMaxGap);
    const prem = computePremiumPct(kp.price, usd, rate);
    if (prem === null) continue;
    points.push({
      t: bucket,
      krw: kp.price,
      usd,
      rate: Math.round(rate * 100) / 100,
      premiumPct: Math.round(prem * 1000) / 1000,
    });
  }

  // Deduplicate by bucket keeping last point
  const dedup = [...new Map(points.map(p => [p.t, p])).values()].sort((a, b) => a.t - b.t);
  const vals = dedup.map(p => p.premiumPct);
  return {
    ok: dedup.length > 0,
    exchange: ex,
    symbol: sym,
    span,
    basis: effectiveBasis,
    globalVenue: globalRes.venue,
    rateApprox,
    points: dedup,
    summary: dedup.length ? {
      latest: vals[vals.length - 1],
      min: Math.min(...vals),
      max: Math.max(...vals),
      median: Math.round((median(vals) ?? 0) * 1000) / 1000,
      count: dedup.length,
    } : null,
  };
}

export class KimchiPremiumMonitor {
  constructor({
    directory = null,
    fetcher = globalThis.fetch,
    now = () => Date.now(),
    sendAlert = async () => {},
    log = () => {},
    alertsEnabled = KIMCHI_DEFAULTS.alertsEnabled,
  } = {}) {
    this.directory = directory;
    this.stateFile = directory ? path.join(directory, 'kimchi-premium-state.json') : null;
    this.fetcher = fetcher;
    this.now = now;
    this.sendAlert = sendAlert;
    this.log = log;

    const saved = readJsonSafe(this.stateFile, null);
    this.settings = {
      basis: saved?.settings?.basis === 'tether' ? 'tether' : KIMCHI_DEFAULTS.basis,
      spikePct: Number(saved?.settings?.spikePct) > 0 ? Number(saved.settings.spikePct) : KIMCHI_DEFAULTS.spikePct,
      includeBlocked: Boolean(saved?.settings?.includeBlocked),
      alertsEnabled: typeof saved?.settings?.alertsEnabled === 'boolean' ? saved.settings.alertsEnabled : Boolean(alertsEnabled),
      mutedSymbols: Array.isArray(saved?.settings?.mutedSymbols) ? saved.settings.mutedSymbols.map(s => String(s).toUpperCase()) : [],
    };
    this.targets = Array.isArray(saved?.targets) ? saved.targets.slice(0, KIMCHI_DEFAULTS.maxTargets) : [];
    // Rolling 1-minute snapshots: { bankRates: [{m, v}], series: { 'upbit:BTC': [{m, p}] } }
    this.history = {
      bankRates: Array.isArray(saved?.history?.bankRates) ? saved.history.bankRates.slice(-90) : [],
      series: saved?.history?.series && typeof saved.history.series === 'object' ? saved.history.series : {},
    };
    this.alertMemory = new Map(); // key -> { at, overPct }
    this.recentAlerts = Array.isArray(saved?.recentAlerts) ? saved.recentAlerts.slice(0, 40) : [];

    this.doors = {
      upbit: { data: {}, fetchedAt: 0, backoffUntil: 0, shutSince: {} },
      bithumb: { data: {}, fetchedAt: 0, backoffUntil: 0, shutSince: {} },
    };
    this.rates = { bank: null, bankAt: 0, tether: null, tetherAt: 0 };
    this.latest = { at: 0, rows: [], globalVenueCounts: {}, errors: [] };
    this.chartCache = new Map();
    this.saveError = null;
    this.lastSeenAt = 0;
    this._pending = new Map(); // chart key -> the request that is under way
    this._busy = false;
    this._lastSaveAt = 0;
  }

  /** Somebody has the page open. */
  seen() { this.lastSeenAt = this.now(); }
  /** Prices are read when there is something to tell, or somebody looks. */
  wanted() { return this.settings.alertsEnabled || this.targets.length > 0 || this.now() - this.lastSeenAt < KIMCHI_DEFAULTS.viewIdleMs; }
  olderThan(ms) { return !this.latest.at || this.now() - this.latest.at > ms; }

  /** Whether a coin can be moved in and out of the exchange. What was read too long ago is not "open", it is not known. */
  #doorAt(ex, sym, nowMs) {
    const slot = this.doors[ex];
    if (!slot.fetchedAt || nowMs - slot.fetchedAt > KIMCHI_DEFAULTS.doorsMaxAgeMs) return { in: null, out: null, unknown: true };
    return slot.data[sym] || null;
  }

  #save(force = false) {
    const nowMs = this.now();
    if (!this.stateFile || (!force && nowMs - this._lastSaveAt < KIMCHI_DEFAULTS.saveMs)) return;
    this._lastSaveAt = nowMs;
    const state = {
      settings: this.settings,
      targets: this.targets,
      history: {
        bankRates: this.history.bankRates.slice(-70),
        series: this.history.series,
      },
      recentAlerts: this.recentAlerts.slice(0, 40),
    };
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      atomicWriteStore(this.stateFile, state);
      this.saveError = null;
    } catch (e) {
      this.saveError = e?.code || e?.message || 'SAVE_FAILED';
      this.log(`SAVE ${this.saveError}`);
    }
  }

  updateSettings(patch = {}) {
    if ((patch.basis === 'bank' || patch.basis === 'tether') && patch.basis !== this.settings.basis) {
      // What is usual was measured by the other rate: it starts again.
      this.settings.basis = patch.basis;
      this.history.series = {};
      this.alertMemory.clear();
    }
    if (patch.spikePct != null) {
      const v = Number(patch.spikePct);
      if (Number.isFinite(v) && v >= 0.5 && v <= 50) this.settings.spikePct = Math.round(v * 10) / 10;
    }
    if (typeof patch.includeBlocked === 'boolean') this.settings.includeBlocked = patch.includeBlocked;
    if (typeof patch.alertsEnabled === 'boolean') this.settings.alertsEnabled = patch.alertsEnabled;
    if (Array.isArray(patch.mutedSymbols)) {
      this.settings.mutedSymbols = [...new Set(patch.mutedSymbols.map(s => String(s || '').trim().toUpperCase()).filter(Boolean))].slice(0, 200);
    }
    this.#save(true);
    return { ...this.settings };
  }

  addTarget({ exchange = 'upbit', symbol, direction = 'above', pct, basis = null } = {}) {
    const ex = exchange === 'bithumb' ? 'bithumb' : 'upbit';
    const sym = String(symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const dir = direction === 'below' ? 'below' : 'above';
    const p = Number(pct);
    if (!sym || !Number.isFinite(p) || p < -90 || p > 1000) {
      throw Object.assign(Error('INVALID_TARGET'), { httpStatus: 400 });
    }
    if (this.targets.length >= KIMCHI_DEFAULTS.maxTargets) {
      throw Object.assign(Error('TARGET_LIMIT_REACHED'), { httpStatus: 400 });
    }
    const item = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      exchange: ex,
      symbol: sym,
      direction: dir,
      pct: Math.round(p * 100) / 100,
      basis: basis === 'tether' || basis === 'bank' ? basis : this.settings.basis,
      createdAt: this.now(),
    };
    this.targets.push(item);
    this.#save(true);
    return item;
  }

  removeTarget(id) {
    const before = this.targets.length;
    this.targets = this.targets.filter(t => t.id !== String(id));
    if (this.targets.length !== before) this.#save(true);
    return { removed: before - this.targets.length, remaining: this.targets.length };
  }

  async refreshDoors({ force = false } = {}) {
    const nowMs = this.now();
    const jobs = [];
    const pollOne = async (ex, url, parser) => {
      const slot = this.doors[ex];
      if (!force && nowMs - slot.fetchedAt < KIMCHI_DEFAULTS.doorsPollMs) return;
      if (nowMs < slot.backoffUntil) return;
      try {
        const raw = await fetchJson(url, { fetcher: this.fetcher, timeoutMs: 7000 });
        const parsed = parser(raw);
        for (const [sym, d] of Object.entries(parsed)) {
          if (isDoorShut(d)) slot.shutSince[sym] = nowMs;
          else if (slot.shutSince[sym] && nowMs - slot.shutSince[sym] < KIMCHI_DEFAULTS.shutHoldMs) {
            // Keep shut latch briefly to prevent flapping during wallet maintenance
            parsed[sym] = { in: false, out: false, latched: true };
          } else {
            delete slot.shutSince[sym];
          }
        }
        slot.data = parsed;
        slot.fetchedAt = nowMs;
      } catch (e) {
        if (e?.status >= 400 && e?.status < 500) slot.backoffUntil = nowMs + KIMCHI_DEFAULTS.doorsBackoffMs;
        this.log(`DOORS_ERR ${ex}: ${e?.message || e}`);
      }
    };
    jobs.push(pollOne('upbit', 'https://ccx.upbit.com/api/v1/status/wallet', parseUpbitDoors));
    jobs.push(pollOne('bithumb', 'https://api.bithumb.com/public/assetsstatus/ALL', parseBithumbDoors));
    await Promise.allSettled(jobs);
  }

  #bankRateTrusted(rate, nowMs) {
    if (!(rate > 0)) return false;
    const recent = this.history.bankRates.filter(x => nowMs - x.m <= KIMCHI_DEFAULTS.baselineWindowMs).map(x => x.v);
    if (recent.length < 3) return true;
    const med = median(recent);
    if (!(med > 0)) return true;
    return Math.abs(rate / med - 1) <= KIMCHI_DEFAULTS.rateOutlierPct;
  }

  #recordMinute(nowMs, bankRate, rows) {
    const bucket = Math.floor(nowMs / 60_000) * 60_000;
    const cutoff = bucket - KIMCHI_DEFAULTS.baselineWindowMs;
    if (bankRate > 0) {
      const last = this.history.bankRates[this.history.bankRates.length - 1];
      if (!last || last.m !== bucket) this.history.bankRates.push({ m: bucket, v: bankRate });
      else last.v = bankRate;
      this.history.bankRates = this.history.bankRates.filter(x => x.m >= cutoff);
    }
    const basis = this.settings.basis;
    for (const r of rows) {
      const p = basis === 'tether' ? r.tetherPremiumPct : r.bankPremiumPct;
      if (p === null || r.staleTrade) continue;
      const key = `${r.exchange}:${r.symbol}`;
      let list = this.history.series[key];
      if (!Array.isArray(list)) { list = []; this.history.series[key] = list; }
      const last = list[list.length - 1];
      if (!last || last.m !== bucket) list.push({ m: bucket, p: Math.round(p * 1000) / 1000 });
      else last.p = Math.round(p * 1000) / 1000;
      while (list.length && list[0].m < cutoff) list.shift();
    }
  }

  #usualOf(exchange, symbol, nowMs) {
    const list = this.history.series[`${exchange}:${symbol}`];
    if (!Array.isArray(list) || list.length < KIMCHI_DEFAULTS.baselineMinSamples) return null;
    const cutoff = nowMs - KIMCHI_DEFAULTS.baselineWindowMs;
    const valid = list.filter(x => x.m >= cutoff);
    if (valid.length < KIMCHI_DEFAULTS.baselineMinSamples) return null;
    const span = valid[valid.length - 1].m - valid[0].m;
    if (span < KIMCHI_DEFAULTS.baselineMinSpanMs) return null;
    return median(valid.map(x => x.p));
  }

  async pollOnce() {
    if (this._busy) return { ok: false, skipped: true };
    this._busy = true;
    const nowMs = this.now();
    const errors = [];
    try {
      const [upbitRes, bithumbRes, binanceRes, bybitRes, okxRes, gateRes, fxRes] = await Promise.allSettled([
        fetchJson('https://api.upbit.com/v1/ticker/all?quote_currencies=KRW', { fetcher: this.fetcher }),
        fetchJson('https://api.bithumb.com/public/orderbook/ALL_KRW?count=1', { fetcher: this.fetcher }),
        fetchJson('https://data-api.binance.vision/api/v3/ticker/bookTicker', { fetcher: this.fetcher }),
        fetchJson('https://api.bybit.com/v5/market/tickers?category=spot', { fetcher: this.fetcher }),
        fetchJson('https://www.okx.com/api/v5/market/tickers?instType=SPOT', { fetcher: this.fetcher }),
        fetchJson('https://api.gateio.ws/api/v4/spot/tickers', { fetcher: this.fetcher }),
        fetchJson('https://api.coinbase.com/v2/exchange-rates?currency=USD', { fetcher: this.fetcher }),
      ]);
      await this.refreshDoors();

      // 1) Parse global spot prices (Binance primary; Bybit/OKX/Gate fallback median)
      const binance = new Map();
      const altPools = new Map(); // sym -> number[]
      const pushAlt = (sym, px) => {
        if (!sym || !(px > 0)) return;
        let arr = altPools.get(sym);
        if (!arr) { arr = []; altPools.set(sym, arr); }
        arr.push(px);
      };

      if (binanceRes.status === 'fulfilled' && Array.isArray(binanceRes.value)) {
        for (const r of binanceRes.value) {
          const s = String(r?.symbol || '');
          if (!s.endsWith('USDT')) continue;
          const mid = midPrice(r.bidPrice, r.askPrice, KIMCHI_DEFAULTS.maxSpreadGlobal);
          if (mid > 0) binance.set(s.slice(0, -4), mid);
        }
      } else if (binanceRes.status === 'rejected') errors.push(`binance:${binanceRes.reason?.message || 'ERR'}`);

      if (bybitRes.status === 'fulfilled' && Array.isArray(bybitRes.value?.result?.list)) {
        for (const r of bybitRes.value.result.list) {
          const s = String(r?.symbol || '');
          if (!s.endsWith('USDT')) continue;
          const mid = midPrice(r.bid1Price, r.ask1Price, KIMCHI_DEFAULTS.maxSpreadGlobal);
          if (mid > 0) pushAlt(s.slice(0, -4), mid);
        }
      }
      if (okxRes.status === 'fulfilled' && Array.isArray(okxRes.value?.data)) {
        for (const r of okxRes.value.data) {
          const s = String(r?.instId || '');
          if (!s.endsWith('-USDT')) continue;
          const mid = midPrice(r.bidPx, r.askPx, KIMCHI_DEFAULTS.maxSpreadGlobal);
          if (mid > 0) pushAlt(s.slice(0, -5), mid);
        }
      }
      if (gateRes.status === 'fulfilled' && Array.isArray(gateRes.value)) {
        for (const r of gateRes.value) {
          const s = String(r?.currency_pair || '');
          if (!s.endsWith('_USDT')) continue;
          const mid = midPrice(r.highest_bid, r.lowest_ask, KIMCHI_DEFAULTS.maxSpreadGlobal);
          if (mid > 0) pushAlt(s.slice(0, -5), mid);
        }
      }

      const globalPriceOf = sym => {
        if (binance.has(sym)) return { price: binance.get(sym), venue: 'binance' };
        const arr = altPools.get(sym);
        if (arr && arr.length) return { price: median(arr), venue: arr.length > 1 ? 'global-med' : 'global-alt' };
        return null;
      };

      // 2) Parse Korean venues + rates
      const krRows = [];
      let upbitUsdt = null, bithumbUsdt = null;

      if (upbitRes.status === 'fulfilled' && Array.isArray(upbitRes.value)) {
        for (const r of upbitRes.value) {
          const m = String(r?.market || '');
          if (!m.startsWith('KRW-')) continue;
          const sym = m.slice(4).toUpperCase();
          const px = num(r?.trade_price);
          if (!(px > 0)) continue;
          if (sym === 'USDT') { upbitUsdt = px; continue; }
          if (STABLE_EXCLUSIONS.has(sym)) continue;
          const tradeTs = num(r?.trade_timestamp) || num(r?.timestamp) || nowMs;
          krRows.push({
            exchange: 'upbit',
            symbol: sym,
            krwPrice: px,
            vol24hKrw: num(r?.acc_trade_price_24h) || 0,
            staleTrade: nowMs - tradeTs > KIMCHI_DEFAULTS.staleTradeMs,
          });
        }
      } else if (upbitRes.status === 'rejected') errors.push(`upbit:${upbitRes.reason?.message || 'ERR'}`);

      if (bithumbRes.status === 'fulfilled' && bithumbRes.value?.data && typeof bithumbRes.value.data === 'object') {
        for (const [k, v] of Object.entries(bithumbRes.value.data)) {
          if (k === 'timestamp' || k === 'payment_currency') continue;
          const sym = String(k || '').toUpperCase();
          const mid = midPrice(v?.bids?.[0]?.price, v?.asks?.[0]?.price, KIMCHI_DEFAULTS.maxSpreadKrw);
          if (!(mid > 0)) continue;
          if (sym === 'USDT') { bithumbUsdt = mid; continue; }
          if (STABLE_EXCLUSIONS.has(sym)) continue;
          krRows.push({
            exchange: 'bithumb',
            symbol: sym,
            krwPrice: mid,
            vol24hKrw: 0,
            staleTrade: false,
          });
        }
      } else if (bithumbRes.status === 'rejected') errors.push(`bithumb:${bithumbRes.reason?.message || 'ERR'}`);

      if (fxRes.status === 'fulfilled') {
        const fx = num(fxRes.value?.data?.rates?.KRW);
        if (fx > 0) { this.rates.bank = fx; this.rates.bankAt = nowMs; }
      }
      const tetherPx = upbitUsdt || bithumbUsdt;
      if (tetherPx > 0) { this.rates.tether = tetherPx; this.rates.tetherAt = nowMs; }

      const bankRate = nowMs - this.rates.bankAt <= KIMCHI_DEFAULTS.bankMaxAgeMs ? this.rates.bank : null;
      const tetherRate = nowMs - this.rates.tetherAt <= KIMCHI_DEFAULTS.tetherMaxAgeMs ? this.rates.tether : null;
      const bankTrusted = this.#bankRateTrusted(bankRate, nowMs);

      // 3) Compute per-coin premium rows
      const rows = [];
      for (const kr of krRows) {
        const g = globalPriceOf(kr.symbol);
        if (!g || !(g.price > 0)) continue;
        const bankPrem = computePremiumPct(kr.krwPrice, g.price, bankRate);
        const tetherPrem = computePremiumPct(kr.krwPrice, g.price, tetherRate);
        const door = this.#doorAt(kr.exchange, kr.symbol, nowMs);
        const blocked = isDoorShut(door);
        const usualPct = this.#usualOf(kr.exchange, kr.symbol, nowMs);
        const activePrem = this.settings.basis === 'tether' ? tetherPrem : bankPrem;
        const jumpPct = (activePrem !== null && usualPct !== null) ? activePrem - usualPct : null;
        rows.push({
          exchange: kr.exchange,
          symbol: kr.symbol,
          krwPrice: kr.krwPrice,
          globalPrice: g.price,
          globalVenue: g.venue,
          vol24hKrw: kr.vol24hKrw,
          staleTrade: kr.staleTrade,
          bankPremiumPct: bankPrem !== null ? Math.round(bankPrem * 100) / 100 : null,
          tetherPremiumPct: tetherPrem !== null ? Math.round(tetherPrem * 100) / 100 : null,
          usualPct: usualPct !== null ? Math.round(usualPct * 100) / 100 : null,
          jumpPct: jumpPct !== null ? Math.round(jumpPct * 100) / 100 : null,
          door,
          blocked,
          doorLabel: doorStatusLabel(door),
        });
      }

      this.#recordMinute(nowMs, bankRate, rows);
      rows.sort((a, b) => {
        const pa = (this.settings.basis === 'tether' ? a.tetherPremiumPct : a.bankPremiumPct) ?? -999;
        const pb = (this.settings.basis === 'tether' ? b.tetherPremiumPct : b.bankPremiumPct) ?? -999;
        return pb - pa;
      });

      this.latest = {
        at: nowMs,
        bankRate: bankRate ? Math.round(bankRate * 100) / 100 : null,
        bankTrusted,
        tetherRate: tetherRate ? Math.round(tetherRate * 100) / 100 : null,
        usdtPremiumPct: bankRate && tetherRate ? Math.round(((tetherRate / bankRate) - 1) * 10000) / 100 : null,
        rows,
        globalVenueCounts: { binance: binance.size, alt: altPools.size },
        errors,
      };

      const alerts = await this.#evaluateAlerts(rows, { nowMs, bankRate, tetherRate, bankTrusted });
      this.#save(false);
      return { ok: true, count: rows.length, alerts, errors };
    } finally {
      this._busy = false;
    }
  }

  async #evaluateAlerts(rows, { nowMs, bankRate, tetherRate, bankTrusted }) {
    const fired = [];
    const muted = new Set(this.settings.mutedSymbols || []);
    const activeBasis = this.settings.basis;
    const rateFor = basis => (basis === 'tether' ? tetherRate : (bankTrusted ? bankRate : null));

    // A) Custom per-coin threshold targets (always active when alertsEnabled or target exists)
    const hitTargets = [];
    for (const tgt of this.targets) {
      const row = rows.find(r => r.exchange === tgt.exchange && r.symbol === tgt.symbol);
      if (!row) continue;
      const rate = rateFor(tgt.basis);
      if (!(rate > 0)) continue;
      const prem = tgt.basis === 'tether' ? row.tetherPremiumPct : row.bankPremiumPct;
      if (prem === null) continue;
      const hit = tgt.direction === 'below' ? prem <= tgt.pct : prem >= tgt.pct;
      if (hit) hitTargets.push({ tgt, row, rate });
    }

    // Those that were told of and are near what is usual again: the next jump is news. Looked at every time, not only when
    // the coin is up (then it can never be near usual).
    for (const r of rows) {
      const told = this.alertMemory.get(`${r.exchange}:${r.symbol}`);
      if (told && !told.back && r.jumpPct !== null && r.jumpPct < this.settings.spikePct / 2) told.back = true;
    }

    // B) 1h-median spike candidates (only when alertsEnabled)
    const spikeCandidates = [];
    if (this.settings.alertsEnabled && rateFor(activeBasis) > 0) {
      const jumps = rows.map(r => r.jumpPct).filter(v => v !== null);
      const tide = jumps.length >= KIMCHI_DEFAULTS.marketTideMinCoins ? (median(jumps) ?? 0) : 0;
      for (const r of rows) {
        if (muted.has(r.symbol) || r.staleTrade) continue;
        if (r.blocked && !this.settings.includeBlocked) continue;
        if (r.usualPct === null || r.jumpPct === null) continue;
        if (Math.abs(r.usualPct) > KIMCHI_DEFAULTS.otherCoinMaxUsualPct) continue;
        const threshold = this.settings.spikePct + Math.max(0, tide);
        if (r.jumpPct < threshold) continue;
        const key = `${r.exchange}:${r.symbol}`;
        const prev = this.alertMemory.get(key);
        if (prev) {
          const again = prev.back && nowMs - prev.at >= KIMCHI_DEFAULTS.cooldownMs;
          const jumpedMore = r.jumpPct >= prev.overPct + this.settings.spikePct;
          if (!again && !jumpedMore) continue;
        }
        spikeCandidates.push({ row: r, tide });
      }
    }

    if (!hitTargets.length && !spikeCandidates.length) return fired;

    // Refresh doors if stale (> 30s) before alerting
    const doorsStale = (nowMs - this.doors.upbit.fetchedAt > KIMCHI_DEFAULTS.doorsAlertFreshMs)
      || (nowMs - this.doors.bithumb.fetchedAt > KIMCHI_DEFAULTS.doorsAlertFreshMs);
    if (doorsStale) await this.refreshDoors({ force: true });

    // Re-verify live Korean orderbooks before firing any alert
    const byEx = { upbit: new Set(), bithumb: new Set() };
    for (const h of hitTargets) byEx[h.row.exchange].add(h.row.symbol);
    for (const c of spikeCandidates) byEx[c.row.exchange].add(c.row.symbol);
    const [upbitBooks, bithumbBooks] = await Promise.all([
      verifyKoreanOrderbook('upbit', [...byEx.upbit], { fetcher: this.fetcher }),
      verifyKoreanOrderbook('bithumb', [...byEx.bithumb], { fetcher: this.fetcher }),
    ]);
    const liveBookOf = (ex, sym) => (ex === 'upbit' ? upbitBooks : bithumbBooks).get(sym) ?? null;

    // 1) Process verified target alerts (one-shot, removed on trigger)
    const triggeredIds = new Set();
    for (const { tgt, row, rate } of hitTargets) {
      const liveKrw = liveBookOf(row.exchange, row.symbol);
      if (!(liveKrw > 0)) continue;
      const verifiedPrem = computePremiumPct(liveKrw, row.globalPrice, rate);
      if (verifiedPrem === null) continue;
      const stillHit = tgt.direction === 'below' ? verifiedPrem <= tgt.pct : verifiedPrem >= tgt.pct;
      if (!stillHit) continue;
      const exKo = row.exchange === 'upbit' ? '업비트' : '빗썸';
      const door = this.#doorAt(row.exchange, row.symbol, nowMs);
      const text = [
        `🎯 [김프 목표 도달] ${row.symbol} (${exKo})`,
        '━━━━━━━━━━━━━━━━━━',
        `• 현재 김프: ${verifiedPrem >= 0 ? '+' : ''}${verifiedPrem.toFixed(2)}% (목표 ${tgt.direction === 'below' ? '≤' : '≥'} ${tgt.pct}%)`,
        `• 기준: ${tgt.basis === 'tether' ? '테더(USDT)' : '환율(USD/KRW)'} · 입출금: ${doorStatusLabel(door)}`,
        `• 호가 확인가: ₩${Math.round(liveKrw).toLocaleString('en-US')} / $${row.globalPrice}`,
      ].join('\n');
      const alertObj = { kind: 'TARGET', exchange: row.exchange, symbol: row.symbol, premiumPct: Math.round(verifiedPrem * 100) / 100, text, at: nowMs };
      const told = await this.sendAlert(text, { key: 'kimchi', title: '김프 알림', summary: `${row.symbol} (${exKo}) ${verifiedPrem >= 0 ? '+' : ''}${verifiedPrem.toFixed(2)}% 목표 도달`, dedupeKey: `tgt:${row.exchange}:${row.symbol}` });
      // Telegram did not take it: the target stays and is told of at the next look.
      if (told?.sent === false && !told?.bundled) continue;
      triggeredIds.add(tgt.id);
      fired.push(alertObj);
      this.recentAlerts.unshift(alertObj);
    }
    if (triggeredIds.size) {
      this.targets = this.targets.filter(t => !triggeredIds.has(t.id));
      this.#save(true);
    }

    // 2) Process verified spike alerts (bundle if >= 6 simultaneous coins)
    const verifiedSpikes = [];
    const activeRate = rateFor(activeBasis);
    for (const { row, tide } of spikeCandidates) {
      const door = this.#doorAt(row.exchange, row.symbol, nowMs);
      if (isDoorShut(door) && !this.settings.includeBlocked) continue;
      const liveKrw = liveBookOf(row.exchange, row.symbol);
      if (!(liveKrw > 0)) continue;
      const verifiedPrem = computePremiumPct(liveKrw, row.globalPrice, activeRate);
      if (verifiedPrem === null) continue;
      const verifiedJump = verifiedPrem - row.usualPct;
      if (verifiedJump < this.settings.spikePct + Math.max(0, tide)) continue;
      verifiedSpikes.push({ row, door, liveKrw, verifiedPrem, verifiedJump });
    }

    if (verifiedSpikes.length >= KIMCHI_DEFAULTS.marketBundleCount) {
      verifiedSpikes.sort((a, b) => b.verifiedJump - a.verifiedJump);
      for (const s of verifiedSpikes) {
        this.alertMemory.set(`${s.row.exchange}:${s.row.symbol}`, { at: nowMs, overPct: s.verifiedJump, back: false });
      }
      const top = verifiedSpikes.slice(0, 5);
      const extra = verifiedSpikes.length - top.length;
      const text = [
        `🌶️ [김프 동시 급등] ${verifiedSpikes.length}개 코인 급등 (${activeBasis === 'tether' ? '테더' : '환율'} 기준)`,
        '━━━━━━━━━━━━━━━━━━',
        ...top.map(s => `• ${s.row.symbol} (${s.row.exchange === 'upbit' ? '업비트' : '빗썸'}): ${s.verifiedPrem >= 0 ? '+' : ''}${s.verifiedPrem.toFixed(2)}% (평소 대비 +${s.verifiedJump.toFixed(1)}%p · ${doorStatusLabel(s.door)})`),
        ...(extra > 0 ? [`… 외 ${extra}개`] : []),
      ].join('\n');
      const alertObj = { kind: 'SPIKE_BUNDLE', count: verifiedSpikes.length, text, at: nowMs };
      fired.push(alertObj);
      this.recentAlerts.unshift(alertObj);
      await this.sendAlert(text, { key: 'kimchi', title: '김프 동시 급등', summary: `${verifiedSpikes.length}개 동시 급등`, urgent: false });
    } else {
      for (const s of verifiedSpikes) {
        const exKo = s.row.exchange === 'upbit' ? '업비트' : '빗썸';
        this.alertMemory.set(`${s.row.exchange}:${s.row.symbol}`, { at: nowMs, overPct: s.verifiedJump, back: false });
        const text = [
          `🌶️ [김프 급등] ${s.row.symbol} (${exKo})`,
          '━━━━━━━━━━━━━━━━━━',
          `• 현재 김프: ${s.verifiedPrem >= 0 ? '+' : ''}${s.verifiedPrem.toFixed(2)}% (1시간 평소 대비 +${s.verifiedJump.toFixed(1)}%p)`,
          `• 기준: ${activeBasis === 'tether' ? '테더(USDT)' : '환율(USD/KRW)'} · 입출금: ${doorStatusLabel(s.door)}`,
          `• 호가 확인가: ₩${Math.round(s.liveKrw).toLocaleString('en-US')} / $${s.row.globalPrice} (${s.row.globalVenue})`,
        ].join('\n');
        const alertObj = { kind: 'SPIKE', exchange: s.row.exchange, symbol: s.row.symbol, premiumPct: Math.round(s.verifiedPrem * 100) / 100, jumpPct: Math.round(s.verifiedJump * 100) / 100, text, at: nowMs };
        fired.push(alertObj);
        this.recentAlerts.unshift(alertObj);
        await this.sendAlert(text, {
          key: 'kimchi',
          title: '김프 급등 알림',
          summary: `${s.row.symbol} (${exKo}) ${s.verifiedPrem >= 0 ? '+' : ''}${s.verifiedPrem.toFixed(2)}% (+${s.verifiedJump.toFixed(1)}%p)`,
          dedupeKey: `spike:${s.row.exchange}:${s.row.symbol}`,
        });
      }
    }
    this.recentAlerts = this.recentAlerts.slice(0, 40);
    return fired;
  }

  async getHistory({ exchange = 'upbit', symbol = 'BTC', span = '24h', basis = null } = {}) {
    const b = basis === 'tether' || basis === 'bank' ? basis : this.settings.basis;
    const key = `${exchange}:${String(symbol).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20)}:${span}:${b}`;
    const ttl = span === '1h' ? 45_000 : span === '1y' ? 5 * 60_000 : 120_000;
    const cached = this.chartCache.get(key);
    const nowMs = this.now();
    if (cached && nowMs - cached.at < ttl) return cached.data;
    if (this._pending.has(key)) return this._pending.get(key);
    const job = fetchKimchiHistory({ exchange, symbol, span, basis: b, fetcher: this.fetcher, now: this.now }).finally(() => this._pending.delete(key));
    this._pending.set(key, job);
    const data = await job;
    {
      this.chartCache.set(key, { at: data.ok ? nowMs : nowMs - ttl + 15_000, data });
      if (this.chartCache.size > 60) {
        const oldest = this.chartCache.keys().next().value;
        this.chartCache.delete(oldest);
      }
    }
    return data;
  }

  getView({ exchange = 'all', includeBlocked = null, search = '', limit = 120 } = {}) {
    const showBlocked = includeBlocked === null ? this.settings.includeBlocked : Boolean(includeBlocked);
    const q = String(search || '').trim().toUpperCase();
    let rows = this.latest.rows || [];
    if (exchange === 'upbit' || exchange === 'bithumb') rows = rows.filter(r => r.exchange === exchange);
    const blockedCount = rows.filter(r => r.blocked).length;
    if (!showBlocked) rows = rows.filter(r => !r.blocked);
    if (q) rows = rows.filter(r => r.symbol.includes(q));
    return {
      ok: true,
      updatedAt: this.latest.at || null,
      bankRate: this.latest.bankRate ?? null,
      bankTrusted: this.latest.bankTrusted !== false,
      tetherRate: this.latest.tetherRate ?? null,
      usdtPremiumPct: this.latest.usdtPremiumPct ?? null,
      settings: { ...this.settings },
      targets: [...this.targets],
      blockedCount,
      totalCount: rows.length,
      doorsStatus: {
        upbitAt: this.doors.upbit.fetchedAt || null,
        upbitKnown: !this.#doorAt('upbit', '', this.now())?.unknown,
        bithumbKnown: !this.#doorAt('bithumb', '', this.now())?.unknown,
        upbitCount: Object.keys(this.doors.upbit.data).length,
        bithumbAt: this.doors.bithumb.fetchedAt || null,
        bithumbCount: Object.keys(this.doors.bithumb.data).length,
      },
      rows: rows.slice(0, Math.max(1, Math.min(300, Number(limit) || 120))),
      recentAlerts: this.recentAlerts.slice(0, 20),
      errors: this.latest.errors || [],
      saveError: this.saveError,
    };
  }
}
