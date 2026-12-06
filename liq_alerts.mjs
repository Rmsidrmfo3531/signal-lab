// 청산 근접 알림 (user 2026-12-02 10:25 KST "청산에 가까워질 때마다 (현재가 기준 1% 내외로) 알림으로 알려줘 CVD 텔레그램 채널에").
// Alert only: nothing here places, sizes, scores or closes a trade. It reads the same 추정 청산맵 distribution as the
// #orderflow screen (liq_heatmap.mjs buildLiquidationDistribution over orderflow.mjs fetchOrderflow — 30 s cache, the
// shared public read budget) and sends a short Korean message to the CVD Telegram channel when the mark price comes
// within ±proximityPct of one of the TOP N estimated liquidation clusters of a side:
//  - above the mark: short liquidation cluster (price rising toward it), below: long liquidation cluster (falling).
//  - "approach", not "sits next to": the estimate always puts a 100x cluster ~0.9 % from every recent bar, so a cluster
//    first seen already inside the band never fires. A cluster level is armed only after the mark was seen at least
//    proximity + armExtraPct away from it on the approach side (within approachWindowMs).
//  - one alert per symbol / side / zone (zones within sameZonePct are one zone): again only after the mark went
//    rearmPct away on the approach side and came back, or cooldownMs passed; at most maxPerHour messages per symbol.
// State (zone levels, alert records, recent alerts) is kept in one small JSON file (size capped) so a restart does not
// repeat alerts. Every failure is logged only.
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteStore, readStore } from './persistence.mjs';
import { fetchOrderflow, normalizeOrderflowSymbol } from './orderflow.mjs';
import { buildLiquidationDistribution, LIQ_HEATMAP_DEFAULTS } from './liq_heatmap.mjs';

export const LIQ_ALERT_FILE = 'liq-alerts.json';
export const LIQ_ALERT_DEFAULTS = Object.freeze({
  symbols: Object.freeze(['BTCUSDT', 'ETHUSDT', 'SOLUSDT']),
  includeHeld: true,
  interval: '1h', // same as the 추정 청산맵 card's default
  proximityPct: 1,
  armExtraPct: 0.5, // a level arms once the mark was >= proximity + 0.5 % away on the approach side
  rearmPct: 2,
  cooldownMs: 2 * 3_600_000,
  sameZonePct: 0.5,
  topN: 3,
  minSharePct: 5, // a cluster must hold >= 5 % of its side's estimated total ...
  minUsd: 50_000, // ... and >= $50K
  trackSharePct: 2, // bins tracked as zone levels (to see the mark far from them before it comes near)
  approachWindowMs: 6 * 3_600_000,
  maxPerHour: 3, // messages per symbol per rolling hour
  checkMs: 90_000,
  maxSymbols: 12,
  budgetMaxUsedPct: 50, // skip a round while the shared public read budget is already half used
  maxRecent: 30,
  maxLevelsPerSide: 40,
  maxTrackedSymbols: 40,
  maxFileBytes: 256_000,
  saveEveryMs: 5 * 60_000,
});
const TF_KO = { '15m': '15분봉', '1h': '1시간봉', '4h': '4시간봉' };
const SIDE_KO = { SHORT_LIQ: { name: '숏', where: '위쪽', icon: '🔥' }, LONG_LIQ: { name: '롱', where: '아래쪽', icon: '🧊' } };

const num = (v, fb = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
};
const clamp = (v, lo, hi, fb) => {
  const n = Number(v);
  if (v === undefined || v === null || String(v).trim() === '' || !Number.isFinite(n)) return fb;
  return Math.min(hi, Math.max(lo, n));
};
const escHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const OFF_RE = /^(off|false|0|no)$/i;

/**
 * Settings from the environment (names below), clamped to safe ranges. `telegramConfigured` = the CVD Telegram bot
 * (TELEGRAM_CVD_BOT_TOKEN + a chat) is set: without it the alerts stay off quietly. Returns no secret values.
 */
export function parseLiqAlertConfig(env = {}, { telegramConfigured = false } = {}) {
  const d = LIQ_ALERT_DEFAULTS;
  const off = OFF_RE.test(String(env.LIQ_ALERTS ?? '').trim());
  const list = String(env.LIQ_ALERT_SYMBOLS ?? '').split(/[\s,]+/).filter(s => /^[A-Za-z0-9]{2,25}(?:[-_]?USDT)?$/i.test(s)).map(s => normalizeOrderflowSymbol(s)).filter(s => /^[A-Z0-9]{4,25}$/.test(s));
  const configuredInterval = String(env.LIQ_ALERT_TF ?? '').trim();
  const interval = ['15m', '1h', '4h'].includes(configuredInterval) ? configuredInterval : d.interval;
  const proximityPct = clamp(env.LIQ_ALERT_PROXIMITY_PCT, 0.2, 3, d.proximityPct);
  const rearmPct = clamp(env.LIQ_ALERT_REARM_PCT, proximityPct + d.armExtraPct, 10, Math.max(d.rearmPct, proximityPct + d.armExtraPct));
  const cfg = {
    enabled: !off && Boolean(telegramConfigured),
    reason: off ? 'OFF' : !telegramConfigured ? 'NO_CVD_TELEGRAM' : 'ON',
    symbols: list.length ? [...new Set(list)] : [...d.symbols],
    symbolsFromEnv: list.length > 0,
    includeHeld: !OFF_RE.test(String(env.LIQ_ALERT_HELD ?? '').trim()),
    interval,
    proximityPct,
    armPct: proximityPct + d.armExtraPct,
    rearmPct,
    cooldownMs: clamp(env.LIQ_ALERT_COOLDOWN_MIN, 15, 1440, d.cooldownMs / 60_000) * 60_000,
    sameZonePct: d.sameZonePct,
    topN: Math.round(clamp(env.LIQ_ALERT_TOP_N, 1, 5, d.topN)),
    minSharePct: clamp(env.LIQ_ALERT_MIN_SHARE_PCT, 1, 50, d.minSharePct),
    minUsd: clamp(env.LIQ_ALERT_MIN_USD, 0, 1e10, d.minUsd),
    trackSharePct: d.trackSharePct,
    approachWindowMs: d.approachWindowMs,
    maxPerHour: Math.round(clamp(env.LIQ_ALERT_MAX_PER_HOUR, 1, 10, d.maxPerHour)),
    checkMs: clamp(env.LIQ_ALERT_INTERVAL_SEC, 60, 300, d.checkMs / 1000) * 1000,
    maxSymbols: Math.round(clamp(env.LIQ_ALERT_MAX_SYMBOLS, 1, 30, d.maxSymbols)),
    budgetMaxUsedPct: d.budgetMaxUsedPct,
  };
  return cfg;
}

/** 84,698 / 3,120.5 / 142.37 / 0.5123 / 0.00001234 */
export function liqAlertFmtPrice(p) {
  const n = num(p);
  if (!(n > 0)) return '—';
  if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (n >= 100) return n.toLocaleString('en-US', { maximumFractionDigits: 1 });
  if (n >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 3 });
  return String(Number(n.toPrecision(4)));
}
export function liqAlertFmtUsd(v) {
  const a = Math.abs(num(v));
  if (a >= 1e9) return `$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `$${Math.round(a / 1e3)}K`;
  return `$${Math.round(a)}`;
}
const coinOf = sym => String(sym || '').toUpperCase().replace(/USDT$/, '') || String(sym || '');

/**
 * One alert's Telegram text (HTML; short, Korean). e.g.
 * 🔥 BTC 숏 청산 밀집 접근 · 보유 중(롱)
 * 84,698 부근 (+0.9%) · 추정 $42.3M (위쪽 1위)
 * 현재가 83,940 · 1시간봉 추정치 (실제 청산 아님)
 */
export function formatLiqAlertMessage({ symbol, side, price, distPct, usd, rank, markPrice, interval = '1h', held = null }) {
  const s = SIDE_KO[side] || SIDE_KO.SHORT_LIQ;
  const dirs = Array.isArray(held) ? held.filter(d => d === 'LONG' || d === 'SHORT') : [];
  const heldTxt = held ? ` · 보유 중${dirs.length ? `(${dirs.map(d => (d === 'LONG' ? '롱' : '숏')).join('/')})` : ''}` : '';
  const d = num(distPct);
  const distTxt = `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(1)}%`;
  return [
    `${s.icon} <b>${escHtml(coinOf(symbol))} ${s.name} 청산 밀집 접근</b>${escHtml(heldTxt)}`,
    `${escHtml(liqAlertFmtPrice(price))} 부근 (${distTxt}) · 추정 ${escHtml(liqAlertFmtUsd(usd))} (${s.where} ${num(rank, 1)}위)`,
    `현재가 ${escHtml(liqAlertFmtPrice(markPrice))} · ${TF_KO[interval] || interval} 추정치 (실제 청산 아님)`,
  ].join('\n');
}

/** Distribution of one symbol for the alerts: same reads and formula as GET /api/liq-heatmap's `distribution`. */
export async function liqDistributionFor(symbol, { interval = LIQ_ALERT_DEFAULTS.interval, budget = null, fetchSeries = fetchOrderflow } = {}) {
  // Same limit as the heatmap screen so both share orderflow.mjs's 30 s cache entry.
  const data = await fetchSeries(symbol, { interval, limit: LIQ_HEATMAP_DEFAULTS.columns + LIQ_HEATMAP_DEFAULTS.lookback, budget });
  if (!data?.ok) throw new Error('NO_ORDERFLOW');
  return buildLiquidationDistribution({
    candles: Array.isArray(data.series) ? data.series : [],
    markPrice: data.price?.mark,
    oiUsd: data.oi?.usd,
    ratios: data.ratios,
    source: data.source,
    interval,
  });
}

/** Distance (%) from the mark to `price` on a side's approach direction: > 0 = the mark has not reached it yet. */
const approachDist = (side, price, mark) => (side === 'SHORT_LIQ' ? (price - mark) / mark : (mark - price) / mark) * 100;
const relDiffPct = (a, b) => (Math.abs(a - b) / b) * 100;

function emptySymbolState() {
  return { checkedAt: 0, levels: { LONG_LIQ: [], SHORT_LIQ: [] }, alerts: [], sent: [] };
}
function cleanSymbolState(v) {
  const st = emptySymbolState();
  if (!v || typeof v !== 'object') return st;
  st.checkedAt = num(v.checkedAt);
  for (const side of ['LONG_LIQ', 'SHORT_LIQ']) {
    st.levels[side] = (Array.isArray(v.levels?.[side]) ? v.levels[side] : [])
      .filter(l => num(l?.p) > 0)
      .map(l => ({ p: num(l.p), firstAt: num(l.firstAt), seenAt: num(l.seenAt), farAt: num(l.farAt) }));
  }
  st.alerts = (Array.isArray(v.alerts) ? v.alerts : [])
    .filter(a => (a?.side === 'LONG_LIQ' || a?.side === 'SHORT_LIQ') && num(a.p) > 0)
    .map(a => ({ side: a.side, p: num(a.p), at: num(a.at), rearmed: a.rearmed === true }));
  st.sent = (Array.isArray(v.sent) ? v.sent : []).map(Number).filter(Number.isFinite);
  return st;
}

export class LiqAlertMonitor {
  constructor({ directory = null, fileName = LIQ_ALERT_FILE, config = null, sendText = async () => {}, now = () => Date.now(), log = () => {} } = {}) {
    this.config = { ...parseLiqAlertConfig({}, { telegramConfigured: false }), ...(config || {}) };
    Object.assign(this, { sendText, now, log });
    this.enabled = this.config.enabled === true;
    this.file = directory ? path.join(directory, fileName) : null;
    this.state = { symbols: {}, recent: [] };
    this.busy = false;
    this.lastCheckAt = 0;
    this.lastError = '';
    this.lastSkip = '';
    this.lastSymbols = [];
    this.lastHeldCount = 0;
    this.lastSaveAt = 0;
    this.dirty = false;
    if (this.file) {
      try {
        const saved = fs.existsSync(this.file) ? readStore(this.file) : null;
        if (saved && typeof saved === 'object') {
          for (const [sym, v] of Object.entries(saved.symbols && typeof saved.symbols === 'object' ? saved.symbols : {})) {
            if (/^[A-Z0-9]{4,25}$/.test(sym)) this.state.symbols[sym] = cleanSymbolState(v);
          }
          this.state.recent = (Array.isArray(saved.recent) ? saved.recent : []).filter(r => r && typeof r === 'object').slice(0, LIQ_ALERT_DEFAULTS.maxRecent);
        }
      } catch (e) {
        this.log('state file unreadable, starting empty', e?.message || 'ERROR');
      }
    }
  }

  /** Screen / report summary (no secret values). */
  status() {
    const c = this.config;
    return {
      enabled: this.enabled,
      reason: c.reason,
      interval: c.interval,
      proximityPct: c.proximityPct,
      rearmPct: c.rearmPct,
      cooldownMin: Math.round(c.cooldownMs / 60_000),
      checkSec: Math.round(c.checkMs / 1000),
      topN: c.topN,
      minSharePct: c.minSharePct,
      minUsd: c.minUsd,
      maxPerHour: c.maxPerHour,
      includeHeld: c.includeHeld,
      symbolsFromEnv: c.symbolsFromEnv,
      baseSymbols: [...c.symbols],
      symbols: [...this.lastSymbols],
      symbolCount: this.enabled ? (this.lastSymbols.length || Math.min(c.maxSymbols, c.symbols.length)) : 0,
      heldCount: this.lastHeldCount,
      lastCheckAt: this.lastCheckAt || null,
      lastError: this.lastError || null,
      lastSkip: this.lastSkip || null,
      recent: this.state.recent.slice(0, 10),
    };
  }

  /** Symbols of one round: the base list (BTC/ETH/SOL or LIQ_ALERT_SYMBOLS) first, then held ones, capped at maxSymbols. */
  targetSymbols(heldPositions = []) {
    const held = new Map();
    for (const p of Array.isArray(heldPositions) ? heldPositions : []) {
      const raw = String(p?.symbol || p?.venueSymbol || '').trim();
      if (!raw) continue;
      const sym = normalizeOrderflowSymbol(raw);
      if (!/^[A-Z0-9]{4,25}$/.test(sym)) continue;
      if (!held.has(sym)) held.set(sym, new Set());
      const dir = String(p?.direction || p?.side || '').toUpperCase();
      if (dir === 'LONG' || dir === 'SHORT') held.get(sym).add(dir);
    }
    const list = [...new Set([...this.config.symbols, ...(this.config.includeHeld ? held.keys() : [])])].slice(0, this.config.maxSymbols);
    return { symbols: list, held: this.config.includeHeld ? held : new Map() };
  }

  /**
   * Evaluate one symbol's distribution (pure apart from this.state). Returns the alerts to send (already recorded).
   * held: null (not held) or an array of directions.
   */
  evaluate(symbol, dist, { held = null, now = this.now() } = {}) {
    const c = this.config;
    const sym = normalizeOrderflowSymbol(symbol);
    const mark = num(dist?.markPrice);
    if (!sym || !(mark > 0) || !Array.isArray(dist?.bins) || !dist.bins.length || dist.empty) return { alerts: [], skipped: 'NO_DISTRIBUTION' };
    const st = this.state.symbols[sym] || (this.state.symbols[sym] = emptySymbolState());
    st.checkedAt = now;
    this.dirty = true;
    let changed = false;

    // 1) Rearm / expire alert records, mark levels the price is far from now (approach side), drop stale levels.
    for (const a of st.alerts) {
      if (!a.rearmed && approachDist(a.side, a.p, mark) >= c.rearmPct) { a.rearmed = true; changed = true; }
    }
    const before = st.alerts.length;
    st.alerts = st.alerts.filter(a => !a.rearmed && now - a.at < c.cooldownMs);
    if (st.alerts.length !== before) changed = true;
    for (const side of ['LONG_LIQ', 'SHORT_LIQ']) {
      st.levels[side] = st.levels[side].filter(l => now - l.seenAt <= c.approachWindowMs);
      for (const l of st.levels[side]) if (approachDist(side, l.p, mark) >= c.armPct) l.farAt = now;
    }

    const alerts = [];
    for (const side of ['SHORT_LIQ', 'LONG_LIQ']) {
      const key = side === 'SHORT_LIQ' ? 'shortUsd' : 'longUsd';
      const bins = dist.bins.filter(b => b.side === side && num(b[key]) > 0 && num(b.price) > 0).map(b => ({ price: num(b.price), usd: num(b[key]), distPct: num(b.distPct) }));
      const total = bins.reduce((s, b) => s + b.usd, 0);
      if (!(total > 0)) continue;
      const levels = st.levels[side];
      // 2) Track zone levels (first-seen price; a bin within sameZonePct of a level is that level).
      for (const b of bins) {
        if (b.usd < total * (c.trackSharePct / 100)) continue;
        let best = null;
        for (const l of levels) { const dd = relDiffPct(b.price, l.p); if (dd <= c.sameZonePct && (!best || dd < best.dd)) best = { l, dd }; }
        const far = approachDist(side, b.price, mark) >= c.armPct;
        if (best) { best.l.seenAt = now; if (far) best.l.farAt = now; }
        else { levels.push({ p: b.price, firstAt: now, seenAt: now, farAt: far ? now : 0 }); changed = true; }
      }
      if (levels.length > LIQ_ALERT_DEFAULTS.maxLevelsPerSide) {
        levels.sort((x, y) => y.seenAt - x.seenAt);
        levels.length = LIQ_ALERT_DEFAULTS.maxLevelsPerSide;
      }
      // 3) TOP N clusters of this side that are large enough and within the proximity band.
      const ranked = [...bins].sort((x, y) => y.usd - x.usd || Math.abs(x.distPct) - Math.abs(y.distPct)).slice(0, c.topN)
        .map((b, i) => ({ ...b, rank: i + 1 }))
        .filter(b => b.usd >= total * (c.minSharePct / 100) && b.usd >= c.minUsd);
      const near = ranked.filter(b => { const d = approachDist(side, b.price, mark); return d >= 0 && d <= c.proximityPct; });
      if (!near.length) continue;
      const blocked = b => st.alerts.some(a => a.side === side && relDiffPct(b.price, a.p) <= c.sameZonePct);
      const armed = b => levels.some(l => relDiffPct(b.price, l.p) <= c.sameZonePct && l.farAt > 0 && now - l.farAt <= c.approachWindowMs);
      const pick = near.find(b => !blocked(b) && armed(b));
      if (!pick) continue;
      // Hourly cap per symbol (one message per alert).
      st.sent = st.sent.filter(t => now - t < 3_600_000);
      if (st.sent.length >= c.maxPerHour) { this.lastSkip = `RATE_CAP ${sym}`; continue; }
      st.sent.push(now);
      // Record the alert for this zone and its near siblings on the same side (one message for the band).
      for (const b of near) if (!blocked(b)) st.alerts.push({ side, p: b.price, at: now, rearmed: false });
      changed = true;
      alerts.push({
        symbol: sym,
        side,
        price: pick.price,
        distPct: Math.round((side === 'SHORT_LIQ' ? 1 : -1) * approachDist(side, pick.price, mark) * 100) / 100,
        usd: Math.round(pick.usd),
        rank: pick.rank,
        markPrice: mark,
        interval: c.interval,
        held: held ? [...held] : null,
        at: now,
      });
    }
    if (changed) this.forceSave = true;
    return { alerts };
  }

  async #send(alert) {
    try {
      await this.sendText(formatLiqAlertMessage(alert));
      return true;
    } catch (e) {
      this.log('telegram send failed', e?.message || 'ERROR');
      return false;
    }
  }

  /** One round over the target symbols. Never throws. */
  async checkOnce({ heldPositions = [], fetchDistribution, budget = null, now = this.now() } = {}) {
    if (!this.enabled || this.busy || typeof fetchDistribution !== 'function') return { ran: false, alerts: [] };
    this.busy = true;
    const sent = [];
    try {
      const snap = budget?.snapshot?.();
      if (snap && num(snap.maxWeightPerMinute) > 0 && (num(snap.usedWeight) / num(snap.maxWeightPerMinute)) * 100 >= this.config.budgetMaxUsedPct) {
        this.lastSkip = 'PUBLIC_READ_BUDGET';
        return { ran: false, alerts: [] };
      }
      if (snap && num(snap.cooldownUntil) > now) { this.lastSkip = 'PUBLIC_READ_COOLDOWN'; return { ran: false, alerts: [] }; }
      const { symbols, held } = this.targetSymbols(heldPositions);
      this.lastSymbols = symbols;
      this.lastHeldCount = held.size;
      this.lastSkip = '';
      const errors = [];
      for (const sym of symbols) {
        try {
          const dist = await fetchDistribution(sym);
          const { alerts } = this.evaluate(sym, dist, { held: held.has(sym) ? [...held.get(sym)] : null, now });
          for (const a of alerts) {
            const ok = await this.#send(a);
            const row = { ...a, sent: ok };
            this.state.recent.unshift(row);
            sent.push(row);
          }
        } catch (e) {
          errors.push(`${sym}: ${e?.message || 'ERROR'}`);
        }
      }
      this.state.recent = this.state.recent.slice(0, LIQ_ALERT_DEFAULTS.maxRecent);
      this.lastCheckAt = now;
      this.lastError = errors.length ? errors.slice(0, 3).join(' · ').slice(0, 300) : '';
      if (errors.length) this.log('read failed', this.lastError);
      this.#prune(symbols, now);
      if (this.forceSave || sent.length || now - this.lastSaveAt >= LIQ_ALERT_DEFAULTS.saveEveryMs) this.save(now);
      return { ran: true, alerts: sent };
    } catch (e) {
      this.lastError = String(e?.message || 'ERROR').slice(0, 300);
      this.log('check failed', this.lastError);
      return { ran: false, alerts: sent };
    } finally {
      this.busy = false;
    }
  }

  #prune(activeSymbols, now) {
    const keep = new Set(activeSymbols);
    for (const [sym, st] of Object.entries(this.state.symbols)) {
      // A symbol no longer watched keeps its alert records until they expire (a re-opened position does not repeat one).
      if (!keep.has(sym) && now - st.checkedAt > Math.max(this.config.cooldownMs, this.config.approachWindowMs)) delete this.state.symbols[sym];
    }
    const entries = Object.entries(this.state.symbols);
    if (entries.length > LIQ_ALERT_DEFAULTS.maxTrackedSymbols) {
      entries.sort((a, b) => b[1].checkedAt - a[1].checkedAt);
      for (const [sym] of entries.slice(LIQ_ALERT_DEFAULTS.maxTrackedSymbols)) delete this.state.symbols[sym];
    }
  }

  /** Persist (size capped: levels trimmed, then recent, then least recently checked symbols). Failure is logged only. */
  save(now = this.now()) {
    this.forceSave = false;
    this.dirty = false;
    this.lastSaveAt = now;
    if (!this.file) return;
    try {
      const value = { version: 1, savedAt: now, symbols: this.state.symbols, recent: this.state.recent };
      const size = () => Buffer.byteLength(JSON.stringify(value, null, 2));
      let cap = LIQ_ALERT_DEFAULTS.maxLevelsPerSide;
      while (size() > LIQ_ALERT_DEFAULTS.maxFileBytes && cap > 5) {
        cap = Math.floor(cap / 2);
        for (const st of Object.values(this.state.symbols)) for (const side of ['LONG_LIQ', 'SHORT_LIQ']) {
          st.levels[side].sort((x, y) => y.seenAt - x.seenAt);
          st.levels[side].length = Math.min(st.levels[side].length, cap);
        }
      }
      if (size() > LIQ_ALERT_DEFAULTS.maxFileBytes) this.state.recent = value.recent = this.state.recent.slice(0, 5);
      while (size() > LIQ_ALERT_DEFAULTS.maxFileBytes && Object.keys(this.state.symbols).length) {
        const oldest = Object.entries(this.state.symbols).sort((a, b) => a[1].checkedAt - b[1].checkedAt)[0][0];
        delete this.state.symbols[oldest];
      }
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      atomicWriteStore(this.file, value);
    } catch (e) {
      this.log('state save failed', e?.message || 'ERROR');
    }
  }
}
