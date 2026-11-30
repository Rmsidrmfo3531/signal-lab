// Backtest-validated 4H/1H High Liquidity Sweep + RSI(14) Bearish Divergence + EMA200 Regime Alert Monitor.
// Alert-only (never places orders): validated on 30 symbols x 1 year (2025-11 ~ 2026-11):
//   - 4H SHORT sweep + RSI div + below EMA200: WR 45.5%, PF 1.51, Net +0.271R (H1 +0.422R / H2 +0.119R)
//   - 4H SHORT sweep + RSI div (all):          WR 43.6%, PF 1.27, Net +0.155R (H1 +0.049R / H2 +0.261R)
//   - 1H SHORT sweep + RSI div (all):          WR 38.8%, PF 1.10, Net +0.065R (H1 +0.036R / H2 +0.093R)
import path from 'node:path';
import { atomicWriteStore, readStore } from './persistence.mjs';
import { fetchOrderflow, normalizeOrderflowSymbol } from './orderflow.mjs';
import { displaySymbol } from './public/symbol_display.js';

export const SWEEP_DIV_DEFAULT_SYMBOLS = Object.freeze([
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT',
  'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'SUIUSDT',
  'NEARUSDT', 'TAOUSDT', 'AAVEUSDT', 'DOTUSDT', 'LTCUSDT',
  'BCHUSDT', 'HBARUSDT', 'APTUSDT', 'ARBUSDT', 'OPUSDT',
]);

export const SWEEP_DIV_TIMEFRAMES = Object.freeze({
  '4h': Object.freeze({ interval: '4h', label: '4H', intervalMs: 4 * 3600_000, limit: 240, pivK: 3, lookback: 120, divLookback: 40 }),
  '1h': Object.freeze({ interval: '1h', label: '1H', intervalMs: 3600_000, limit: 260, pivK: 5, lookback: 240, divLookback: 40 }),
});

const COOLDOWN_MS = 6 * 3600_000;
const MAX_RECENT_ALERTS = 40;
const MAX_SEEN_KEYS = 400;

const escHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const num = (v, fb = NaN) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
};
const round = (v, d = 4) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** d;
  return Math.round(n * f) / f;
};

function fmtPrice(p) {
  const n = Number(p);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1000) return `$${n.toLocaleString('en-US', { maximumFractionDigits: 1 })}`;
  if (n >= 10) return `$${n.toFixed(2)}`;
  if (n >= 1) return `$${n.toFixed(3)}`;
  if (n >= 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toPrecision(4)}`;
}

export function calcEmaSeries(values, period) {
  const out = new Array(values.length).fill(NaN);
  if (!Array.isArray(values) || values.length < period || period < 1) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    const v = num(values[i]);
    if (!Number.isFinite(v)) return out;
    if (i < period - 1) {
      sum += v;
    } else if (i === period - 1) {
      sum += v;
      out[i] = sum / period;
    } else {
      out[i] = v * k + out[i - 1] * (1 - k);
    }
  }
  return out;
}

export function calcAtrSeries(bars, period = 14) {
  const out = new Array(bars.length).fill(NaN);
  if (!Array.isArray(bars) || bars.length <= period) return out;
  let sum = 0;
  for (let i = 1; i < bars.length; i++) {
    const tr = Math.max(
      bars[i].h - bars[i].l,
      Math.abs(bars[i].h - bars[i - 1].c),
      Math.abs(bars[i].l - bars[i - 1].c)
    );
    if (i < period) {
      sum += tr;
    } else if (i === period) {
      sum += tr;
      out[i] = sum / period;
    } else {
      out[i] = (out[i - 1] * (period - 1) + tr) / period;
    }
  }
  return out;
}

export function calcRsiSeries(closes, period = 14) {
  const out = new Array(closes.length).fill(NaN);
  if (!Array.isArray(closes) || closes.length <= period) return out;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    if (i <= period) {
      avgGain += g;
      avgLoss += l;
      if (i === period) {
        avgGain /= period;
        avgLoss /= period;
        out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
      }
    } else {
      avgGain = (avgGain * (period - 1) + g) / period;
      avgLoss = (avgLoss * (period - 1) + l) / period;
      out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    }
  }
  return out;
}

function normalizeBars(series = [], { intervalMs = 3600_000, now = Date.now() } = {}) {
  const out = [];
  for (const row of Array.isArray(series) ? series : []) {
    const t = num(row?.t ?? row?.[0]);
    const o = num(row?.o ?? row?.[1]);
    const h = num(row?.h ?? row?.[2]);
    const l = num(row?.l ?? row?.[3]);
    const c = num(row?.c ?? row?.[4]);
    if (!(t > 0 && o > 0 && h >= l && h > 0 && c > 0)) continue;
    // Only use closed candles (strictly causal)
    if (Number.isFinite(now) && t + intervalMs > now) continue;
    out.push({ t, o, h, l, c });
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

/**
 * Pure detector for the latest closed candle:
 * - High liquidity sweep of a confirmed prior swing high (`b.h > piv + 0.1*ATR`, `b.c < piv`, `b.c < b.o`)
 * - RSI(14) bearish divergence (`rsiNow > 55`, prior pivot high within 40 bars with `b.h >= prev.h * 0.997` & `rsiNow <= rsiPrev - 2.5`)
 * - EMA200 regime classification (`belowEma200`: TOP priority on 4H)
 */
export function detectBearishSweepDivergence(series = [], {
  symbol = '',
  timeframe = '4h',
  now = Date.now(),
} = {}) {
  const cfg = SWEEP_DIV_TIMEFRAMES[timeframe] || SWEEP_DIV_TIMEFRAMES['4h'];
  const bars = normalizeBars(series, { intervalMs: cfg.intervalMs, now });
  const minBars = Math.max(40, cfg.pivK * 2 + 20);
  if (bars.length < minBars) return null;

  const closes = bars.map(b => b.c);
  const atr = calcAtrSeries(bars, 14);
  const rsi = calcRsiSeries(closes, 14);
  const ema200 = bars.length >= 200 ? calcEmaSeries(closes, 200) : null;

  const i = bars.length - 1;
  const b = bars[i];
  const a = atr[i];
  const rsiNow = rsi[i];
  if (!(a > 0) || !Number.isFinite(rsiNow) || rsiNow <= 55) return null;
  // Require bearish close
  if (!(b.c < b.o)) return null;

  // Confirmed pivot highs strictly before bar i (causal: j <= i - pivK - 1)
  const k = cfg.pivK;
  const maxP = i - k - 1;
  const minP = Math.max(k, i - cfg.lookback);
  const pivotHighs = [];
  for (let j = minP; j <= maxP; j++) {
    let isH = true;
    for (let m = j - k; m <= j + k; m++) {
      if (m !== j && bars[m].h >= bars[j].h) {
        isH = false;
        break;
      }
    }
    if (isH) pivotHighs.push({ idx: j, price: bars[j].h, rsi: rsi[j], t: bars[j].t });
  }
  if (!pivotHighs.length) return null;

  // 1) High liquidity sweep: wick above prior pivot high, close back below it, wick not absurd (>2.2 ATR)
  const swept = pivotHighs
    .filter(p => b.h > p.price + a * 0.1 && b.c < p.price && (b.h - p.price) <= a * 2.2)
    .sort((x, y) => y.price - x.price)[0];
  if (!swept) return null;

  // 2) RSI(14) bearish divergence against a recent pivot high (within divLookback bars)
  const divPiv = pivotHighs
    .filter(p => p.idx >= i - cfg.divLookback && Number.isFinite(p.rsi) && b.h >= p.price * 0.997 && rsiNow <= p.rsi - 2.5)
    .sort((x, y) => y.rsi - x.rsi)[0];
  if (!divPiv) return null;

  const ema200Val = ema200 && Number.isFinite(ema200[i]) ? ema200[i] : null;
  const belowEma200 = ema200Val !== null ? b.c < ema200Val : null;
  const stopRef = Math.max(b.h + a * 0.8, b.c + a * 1.5);
  const risk = stopRef - b.c;
  const riskPct = (risk / b.c) * 100;
  if (!(risk > 0) || riskPct < 0.5 || riskPct > 8.0) return null;
  const tp2rRef = b.c - risk * 2.0;

  let tier = 'WATCH';
  if (cfg.interval === '4h' && belowEma200 === true) tier = 'TOP';
  else if (cfg.interval === '4h') tier = 'STRONG';
  else if (belowEma200 === true) tier = 'VALID';

  const sym = normalizeOrderflowSymbol(symbol);
  return {
    ok: true,
    symbol: sym,
    displaySymbol: displaySymbol(sym || symbol),
    timeframe: cfg.interval,
    tfLabel: cfg.label,
    direction: 'SHORT',
    tier,
    barTime: b.t,
    close: round(b.c, 6),
    sweepHigh: round(b.h, 6),
    sweepLevel: round(swept.price, 6),
    rsiNow: round(rsiNow, 1),
    rsiPrev: round(divPiv.rsi, 1),
    rsiDrop: round(divPiv.rsi - rsiNow, 1),
    ema200: ema200Val !== null ? round(ema200Val, 6) : null,
    belowEma200,
    atr: round(a, 6),
    entryRef: round(b.c, 6),
    stopRef: round(stopRef, 6),
    tp2rRef: round(tp2rRef, 6),
    riskPct: round(riskPct, 2),
  };
}

/** Format a concise HTML Telegram alert (NO <pre> / NO <code> / NO <blockquote>). */
export function formatSweepDivAlert(sig, { isTest = false } = {}) {
  if (!sig) return '';
  const sym = escHtml(sig.displaySymbol || displaySymbol(sig.symbol));
  const tf = escHtml(sig.tfLabel || String(sig.timeframe || '4h').toUpperCase());
  const testTag = isTest ? '[테스트] ' : '';

  let badge = '✅ 유효';
  let statHint = '백테스트 PF 1.10 · +0.065R';
  if (sig.tier === 'TOP') {
    badge = '⭐ 최우수';
    statHint = '백테스트 PF 1.51 · +0.271R';
  } else if (sig.tier === 'STRONG') {
    badge = '✅ 우수';
    statHint = '백테스트 PF 1.27 · +0.155R';
  } else if (sig.tier === 'WATCH') {
    badge = '👀 참고';
    statHint = '1H 고점 스윕 + 다이버전스';
  }

  const emaText = sig.belowEma200 === true
    ? `EMA200 아래 하락추세 (${fmtPrice(sig.ema200)})`
    : sig.belowEma200 === false
      ? `EMA200 위 (${fmtPrice(sig.ema200)})`
      : 'EMA200 데이터 부족';

  const lines = [
    `⚡📉 ${testTag}<b>${sym} · ${tf} 고점 스윕 + RSI 다이버전스 (숏 참고)</b>`,
    `${badge} │ ${escHtml(statHint)}`,
    '',
    `스윕 고점 <b>${escHtml(fmtPrice(sig.sweepHigh))}</b> → 기준선 <b>${escHtml(fmtPrice(sig.sweepLevel))}</b> 아래 마감`,
    `RSI(14) <b>${sig.rsiPrev} → ${sig.rsiNow}</b> (−${sig.rsiDrop} 하락 다이버전스)`,
    `추세: <b>${escHtml(emaText)}</b>`,
    '',
    `참고 종가 <b>${escHtml(fmtPrice(sig.entryRef))}</b> · 참고 손절 <b>${escHtml(fmtPrice(sig.stopRef))}</b> (+${sig.riskPct}%) · 2R 목표 <b>${escHtml(fmtPrice(sig.tp2rRef))}</b>`,
    '<i>참고 알림 전용 (자동 진입 없음)</i>',
  ];
  return lines.join('\n');
}

export class SweepDivAlertMonitor {
  constructor({
    directory,
    filename = 'sweep-div-alerts.json',
    sendText = async () => ({ ok: true }),
    sendTelegram = true,
    onSignal = null,
    now = () => Date.now(),
    cooldownMs = COOLDOWN_MS,
    enabled = true,
    log = () => {},
  } = {}) {
    this.file = directory ? path.join(directory, filename) : null;
    this.sendText = sendText;
    this.sendTelegram = sendTelegram !== false;
    this.onSignal = typeof onSignal === 'function' ? onSignal : null;
    this.now = now;
    this.cooldownMs = cooldownMs;
    this.enabled = enabled !== false;
    this.log = log;
    this.store = this.#load();
  }

  #load() {
    const empty = { seen: {}, cooldowns: {}, recentAlerts: [], lastScanAt: 0, lastScanSymbols: 0 };
    if (!this.file) return empty;
    const raw = readStore(this.file, empty);
    return {
      seen: raw?.seen && typeof raw.seen === 'object' ? raw.seen : {},
      cooldowns: raw?.cooldowns && typeof raw.cooldowns === 'object' ? raw.cooldowns : {},
      recentAlerts: Array.isArray(raw?.recentAlerts) ? raw.recentAlerts.slice(0, MAX_RECENT_ALERTS) : [],
      lastScanAt: Number(raw?.lastScanAt) || 0,
      lastScanSymbols: Number(raw?.lastScanSymbols) || 0,
    };
  }

  #save() {
    if (!this.file) return;
    atomicWriteStore(this.file, this.store);
  }

  status() {
    return {
      enabled: this.enabled,
      sendTelegram: this.sendTelegram,
      testnetWired: Boolean(this.onSignal),
      lastScanAt: this.store.lastScanAt,
      lastScanSymbols: this.store.lastScanSymbols,
      recentAlerts: this.store.recentAlerts.slice(0, 15),
    };
  }

  async evaluateSeries({ symbol, timeframe = '4h', series = [], now = this.now() } = {}) {
    if (!this.enabled) return { alert: null, sent: false };
    const sig = detectBearishSweepDivergence(series, { symbol, timeframe, now });
    if (!sig) return { alert: null, sent: false };

    const seenKey = `${sig.symbol}|${sig.timeframe}|${sig.barTime}`;
    if (this.store.seen[seenKey]) return { alert: sig, sent: false, deduped: true };

    const cdKey = `${sig.symbol}|${sig.timeframe}`;
    const lastCd = Number(this.store.cooldowns[cdKey]) || 0;
    if (now - lastCd < this.cooldownMs) return { alert: sig, sent: false, cooledDown: true };

    this.store.seen[seenKey] = now;
    this.store.cooldowns[cdKey] = now;
    const entry = { ...sig, at: now };

    // Prune old seen entries
    const keys = Object.keys(this.store.seen);
    if (keys.length > MAX_SEEN_KEYS) {
      keys.sort((a, b) => (this.store.seen[a] || 0) - (this.store.seen[b] || 0));
      for (const k of keys.slice(0, keys.length - MAX_SEEN_KEYS)) delete this.store.seen[k];
    }

    let testnetResult = null;
    if (this.onSignal) {
      try {
        testnetResult = await this.onSignal(sig);
        if (testnetResult) entry.testnet = { entered: testnetResult.entered === true, reason: testnetResult.reason ?? null };
      } catch (e) {
        this.log('[SWEEP_DIV] testnet entry hook failed', sig.symbol, e?.message || 'ERROR');
      }
    }

    this.store.recentAlerts.unshift(entry);
    this.store.recentAlerts = this.store.recentAlerts.slice(0, MAX_RECENT_ALERTS);

    let sent = false;
    if (this.sendTelegram) {
      try {
        await this.sendText(formatSweepDivAlert(sig));
        sent = true;
      } catch (e) {
        this.log('[SWEEP_DIV] telegram send failed', e?.message || 'ERROR');
      }
    }
    this.#save();
    return { alert: entry, sent, testnet: testnetResult };
  }

  async scanSymbols(symbols = SWEEP_DIV_DEFAULT_SYMBOLS, {
    timeframes = ['4h', '1h'],
    concurrency = 2,
    fetchSeries = fetchOrderflow,
    budget = null,
    now = this.now(),
  } = {}) {
    if (!this.enabled) return { ok: true, scanned: 0, alerts: [] };
    const unique = [...new Set((Array.isArray(symbols) ? symbols : []).map(normalizeOrderflowSymbol).filter(s => /^[A-Z0-9]{4,25}$/.test(s)))];
    const alerts = [];
    const lim = Math.max(1, Math.min(4, concurrency));

    for (let i = 0; i < unique.length; i += lim) {
      const chunk = unique.slice(i, i + lim);
      const batch = await Promise.all(chunk.map(async sym => {
        const found = [];
        for (const tf of timeframes) {
          const cfg = SWEEP_DIV_TIMEFRAMES[tf];
          if (!cfg) continue;
          try {
            const data = await fetchSeries(sym, { interval: cfg.interval, limit: cfg.limit, budget });
            const res = await this.evaluateSeries({ symbol: sym, timeframe: cfg.interval, series: data?.series || [], now });
            if (res.alert && !res.deduped && !res.cooledDown) found.push(res.alert);
          } catch (e) {
            this.log('[SWEEP_DIV] scan failed', sym, tf, e?.message || 'ERROR');
          }
        }
        return found;
      }));
      for (const list of batch) alerts.push(...list);
    }

    this.store.lastScanAt = now;
    this.store.lastScanSymbols = unique.length;
    this.#save();
    return { ok: true, scanned: unique.length, alerts };
  }

  async sendTestAlert({ symbol = 'BTCUSDT', now = this.now() } = {}) {
    const sample = {
      ok: true,
      symbol,
      displaySymbol: displaySymbol(symbol),
      timeframe: '4h',
      tfLabel: '4H',
      direction: 'SHORT',
      tier: 'TOP',
      barTime: now,
      close: 61850,
      sweepHigh: 62480,
      sweepLevel: 62169,
      rsiNow: 61.4,
      rsiPrev: 69.8,
      rsiDrop: 8.4,
      ema200: 63200,
      belowEma200: true,
      atr: 620,
      entryRef: 61850,
      stopRef: 62976,
      tp2rRef: 59598,
      riskPct: 1.82,
    };
    const text = formatSweepDivAlert(sample, { isTest: true });
    await this.sendText(text);
    return { ok: true, text };
  }
}
