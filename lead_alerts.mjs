// 주도권(우세 코인) 변경 텔레그램 알림 (user 2026-12-05 17:19 KST "실시간으로 도미넌스가 우세한 거를 알려주면 좋겠어 btc eth
// sol 과 비교를 해서"). Alert / display only: nothing here places, sizes, scores or closes a trade, and nothing reads it
// back for a trade.
//
// Ranking = the 도미넌스 page's real-time 1H·4H BTC·ETH·SOL comparison (#470), computed by the same code
// (public/live_leader.js) from the same inputs the page uses between refreshes: the 1H / 4H reference values of the
// cached /api/market-ratios cards (Binance spot ETHBTC · SOLBTC · SOLETH, own BTC.D hourly record) and the live prices
// pushed to the page (futures BTC/ETH/SOL quotes -> ratios, live-projected CoinGecko BTC.D). The page shows the total
// (1H part + 4H part); this alert ranks the 1H part and the 4H part separately.
//
// A timeframe's #1 is "confirmed" when the new #1 leads #2 by at least minGapPct %p of relative performance (converted
// to that timeframe's points, LIVE_LEADER_PTS_PER_PCT) at every check for holdMs. The first confirmed #1 after an empty
// state is the baseline (no message). A message goes to the CVD Telegram channel when a confirmed #1 differs from the
// last announced #1 of that timeframe, at most once per cooldownMs per timeframe and maxPerDay messages per KST day.
// Announced leaders, cooldown times, the daily count and recent alerts are kept in one small JSON file so a restart does
// not repeat them. Every failure is logged only.
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteStore, readStore } from './persistence.mjs';
import { computeLiveLeaderFromRefs, refsFromMarketRatios, LIVE_LEADER_PAIRS, LIVE_LEADER_PTS_PER_PCT, LIVE_LEADER_COINS } from './public/live_leader.js';

export const LEAD_ALERT_FILE = 'lead-alerts.json';
const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000, KST_OFFSET = 9 * HOUR;
export const LEAD_ALERT_TFS = Object.freeze(['1h', '4h']);
export const LEAD_ALERT_DEFAULTS = Object.freeze({
  tfs: LEAD_ALERT_TFS,
  // 0.5%p · 10 min · 60 min (simulated ~5-6 messages a day); 0.15%p · 3 min · 20 min hit the 12/day cap every morning.
  minGapPct: 0.5, // %p of relative performance between #1 and #2 (1H: x65 pts, 4H: x16.8 pts)
  holdMs: 10 * MIN,
  cooldownMs: 60 * MIN, // per timeframe
  maxPerDay: 12, // messages per KST day
  checkMs: 30_000,
  priceMaxAgeMs: 2 * MIN, // live BTC/ETH/SOL quotes older than this: no check
  refsMaxAgeMs: 15 * MIN, // a market-ratios report older than this (or without this hour's 1H candle) is re-read
  refsRetryMs: 60_000, // at most one re-read per minute
  budgetMaxUsedPct: 50, // no re-read while the spot read budget is half used
  maxRecent: 30,
  maxFileBytes: 32_000,
});
const TF_KO = { '1h': '1H', '4h': '4H' };
const FOOTER = '<i>도미넌스 화면 실시간 1H·4H 비교 점수 기준 · 참고용 · 매매 신호 아님</i>';
const OFF_RE = /^(off|false|0|no)$/i;
const COIN_SET = new Set(LIVE_LEADER_COINS);

const num = v => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const clampEnv = (v, lo, hi, fb) => {
  const n = Number(v);
  if (v === undefined || v === null || String(v).trim() === '' || !Number.isFinite(n)) return fb;
  return Math.min(hi, Math.max(lo, n));
};

/** KST label 'MM/DD HH:MM' and day 'YYYY-MM-DD'. */
export function kstParts(ms) {
  const d = new Date(Number(ms) + KST_OFFSET);
  const day = d.toISOString().slice(0, 10);
  return { day, label: `${day.slice(5, 7)}/${day.slice(8, 10)} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}` };
}

/** "1h,4h" -> ['1h','4h'] (subset of 1h / 4h in that order); invalid or empty -> null. */
export function parseLeadTfs(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;
  const parts = s.split(/[\s,]+/).filter(Boolean);
  if (!parts.length || parts.some(p => !LEAD_ALERT_TFS.includes(p))) return null;
  return LEAD_ALERT_TFS.filter(tf => parts.includes(tf));
}

/** Minimum #1-#2 score gap (points) per timeframe for a minGapPct (%p). */
export const minGapPoints = (minGapPct, tf) => +(Number(minGapPct) * LIVE_LEADER_PTS_PER_PCT[tf]).toFixed(2);

/**
 * Settings from the environment, clamped. `telegramConfigured` = the CVD Telegram bot (token + a chat) is set; without
 * it everything stays off quietly. No secret values in the result.
 */
export function parseLeadAlertConfig(env = {}, { telegramConfigured = false } = {}) {
  const d = LEAD_ALERT_DEFAULTS;
  const off = OFF_RE.test(String(env.LEAD_ALERTS ?? '').trim());
  const enabled = !off && Boolean(telegramConfigured);
  const tfs = parseLeadTfs(env.LEAD_ALERT_TFS);
  return {
    enabled,
    reason: off ? 'OFF' : !telegramConfigured ? 'NO_CVD_TELEGRAM' : 'ON',
    tfs: tfs || [...d.tfs],
    minGapPct: clampEnv(env.LEAD_ALERT_MIN_GAP, 0.05, 2, d.minGapPct),
    holdMs: clampEnv(env.LEAD_ALERT_HOLD_MIN, 1, 60, d.holdMs / MIN) * MIN,
    cooldownMs: clampEnv(env.LEAD_ALERT_COOLDOWN_MIN, 5, 720, d.cooldownMs / MIN) * MIN,
    maxPerDay: Math.round(clampEnv(env.LEAD_ALERT_MAX_PER_DAY, 1, 48, d.maxPerDay)),
    checkMs: clampEnv(env.LEAD_ALERT_INTERVAL_SEC, 30, 60, d.checkMs / 1000) * 1000,
    priceMaxAgeMs: d.priceMaxAgeMs,
    refsMaxAgeMs: d.refsMaxAgeMs,
    refsRetryMs: d.refsRetryMs,
    budgetMaxUsedPct: d.budgetMaxUsedPct,
  };
}

/**
 * Whether a market-ratios report can serve as the 1H / 4H reference: younger than maxAge and every ratio card read
 * this UTC hour (its last 1H row is the current, still open candle), so the 1H reference is this hour's open.
 */
export function refsUsable(report, now = Date.now(), maxAgeMs = LEAD_ALERT_DEFAULTS.refsMaxAgeMs) {
  if (!report || !Array.isArray(report.cards)) return false;
  const at = num(report.updatedAt);
  if (at == null || now - at > maxAgeMs || at > now + MIN) return false;
  const hourStart = Math.floor(now / HOUR) * HOUR;
  const ratios = report.cards.filter(c => c && c.kind === 'RATIO');
  if (ratios.length < LIVE_LEADER_PAIRS.length) return false;
  return ratios.every(c => c.ok && !c.stale && num(c.ref1h) > 0 && num(c.ref4h) > 0 && num(c.priceAt) != null && c.priceAt >= hourStart);
}

/** All three ratio pairs have this timeframe's change (an alert never ranks on a partial set). */
const tfComplete = (leader, tf) => LIVE_LEADER_PAIRS.every(([key]) => num(leader?.changes?.ratios?.[key]?.[tf === '1h' ? 'c1' : 'c4']) != null);
const btcDomOf = (leader, tf) => num(leader?.changes?.btcDom?.[tf === '1h' ? 'd1' : 'd4']);

// ---- formatting ----
const sign = v => (v > 0 ? '+' : v < 0 ? '−' : '±');
const fmtScore = v => (num(v) == null ? '—' : `${sign(v)}${Math.abs(v).toFixed(1)}`);
const fmtPct = v => (num(v) == null ? '—' : `${sign(v)}${Math.abs(v).toFixed(2)}%`);
const fmtPp = v => (num(v) == null ? '—' : `${sign(v)}${Math.abs(v).toFixed(2)}%p`);

/** "점수 ETH +18.2 › SOL +3.1 › BTC −21.3 · BTC 대비 ETH +0.85% · SOL +0.40% · BTC.D −0.05%p" for one timeframe. */
export function formatTfDetail(leader, tf) {
  const view = leader?.tf?.[tf];
  if (!view) return '';
  const k = tf === '1h' ? 'c1' : 'c4';
  const rel = `BTC 대비 ETH ${fmtPct(leader.changes?.ratios?.ETHBTC?.[k])} · SOL ${fmtPct(leader.changes?.ratios?.SOLBTC?.[k])}`;
  const d = btcDomOf(leader, tf);
  return `점수 ${view.ranking.map(r => `${r.coin} ${fmtScore(r.score)}`).join(' › ')} · ${rel} · BTC.D ${d == null ? '자료 없음' : fmtPp(d)}`;
}

/**
 * Message (HTML, Korean). changes: [{ tf, from, to, heldMin }]; leaders: announced #1 per timeframe after this message;
 * leader: the live comparison (public/live_leader.js) of this check.
 */
export function formatLeadMessage({ changes = [], leaders = {}, leader = null, tfs = LEAD_ALERT_TFS, now = Date.now() } = {}) {
  const lines = [`⚡ <b>주도권 변경</b> · ${kstParts(now).label} KST`];
  const both = tfs.length > 1 && tfs.every(tf => leaders[tf] && leaders[tf] === leaders[tfs[0]]);
  if (both) lines.push(`🔥 <b>${tfs.map(tf => TF_KO[tf]).join('·')} 모두 ${leaders[tfs[0]]} 우세</b>`);
  for (const tf of tfs) {
    const ch = changes.find(c => c.tf === tf);
    const view = leader?.tf?.[tf];
    if (ch) {
      lines.push(`<b>${TF_KO[tf]}: ${ch.to} 우세</b> (${ch.from} → ${ch.to} · ${ch.heldMin}분 유지)`);
    } else if (leaders[tf]) {
      const pending = view && view.best !== leaders[tf] ? ` <i>(지금 1위 ${view.best}, 확정 전)</i>` : '';
      lines.push(`${TF_KO[tf]}: ${leaders[tf]} 우세 유지${pending}`);
    } else {
      lines.push(`${TF_KO[tf]}: 기준 잡는 중`);
    }
    const detail = formatTfDetail(leader, tf);
    if (detail) lines.push(`  ${detail}`);
  }
  lines.push(FOOTER);
  return lines.join('\n');
}

function emptyTf() { return { leader: null, since: 0, lastAlertAt: 0 }; }
function emptyState() {
  return { tf: Object.fromEntries(LEAD_ALERT_TFS.map(tf => [tf, emptyTf()])), lastAlertAt: 0, daily: { day: '', count: 0 }, recent: [] };
}
function cleanState(v) {
  const st = emptyState();
  if (!v || typeof v !== 'object') return st;
  for (const tf of LEAD_ALERT_TFS) {
    const x = v.tf?.[tf];
    if (!x || typeof x !== 'object') continue;
    st.tf[tf] = { leader: COIN_SET.has(x.leader) ? x.leader : null, since: num(x.since) ?? 0, lastAlertAt: num(x.lastAlertAt) ?? 0 };
  }
  st.lastAlertAt = num(v.lastAlertAt) ?? 0;
  if (v.daily && typeof v.daily.day === 'string') st.daily = { day: v.daily.day.slice(0, 10), count: Math.max(0, Math.round(num(v.daily.count) ?? 0)) };
  st.recent = (Array.isArray(v.recent) ? v.recent : []).filter(r => r && typeof r === 'object' && num(r.at) != null)
    .map(r => ({ at: num(r.at), tfs: (Array.isArray(r.tfs) ? r.tfs : []).filter(tf => LEAD_ALERT_TFS.includes(tf)),
      summaryKo: String(r.summaryKo || '').slice(0, 200), sent: r.sent === true, ...(r.skipped ? { skipped: String(r.skipped).slice(0, 20) } : {}) }))
    .slice(0, LEAD_ALERT_DEFAULTS.maxRecent);
  return st;
}

export class LeadAlertMonitor {
  constructor({ directory = null, fileName = LEAD_ALERT_FILE, config = null, sendText = async () => {}, now = () => Date.now(), log = () => {} } = {}) {
    this.config = { ...parseLeadAlertConfig({}, { telegramConfigured: false }), ...(config || {}) };
    Object.assign(this, { sendText, now, log });
    this.enabled = this.config.enabled === true;
    this.file = directory ? path.join(directory, fileName) : null;
    this.state = emptyState();
    this.cand = {}; // tf -> { coin, since, lastSeen, dom } (memory only: a restart starts the hold again)
    this.current = {}; // tf -> last observed { best, gap, ranking, at }
    this.busy = false;
    this.lastCheckAt = 0;
    this.lastRefsFetchAt = 0;
    this.lastError = '';
    this.lastSkip = '';
    if (this.file) {
      try {
        if (fs.existsSync(this.file)) this.state = cleanState(readStore(this.file));
      } catch (e) {
        this.log('state file unreadable, starting empty', e?.message || 'ERROR');
      }
    }
  }

  /** Screen / report summary (no token, no chat id). */
  status(now = this.now()) {
    const c = this.config;
    const today = kstParts(now).day;
    const tfs = c.tfs.filter(tf => LEAD_ALERT_TFS.includes(tf));
    return {
      enabled: this.enabled,
      reason: c.reason,
      channel: 'CVD',
      tfs: [...tfs],
      minGapPct: c.minGapPct,
      minGapPoints: Object.fromEntries(tfs.map(tf => [tf, minGapPoints(c.minGapPct, tf)])),
      holdMin: Math.round(c.holdMs / MIN),
      cooldownMin: Math.round(c.cooldownMs / MIN),
      maxPerDay: c.maxPerDay,
      checkSec: Math.round(c.checkMs / 1000),
      leaders: Object.fromEntries(tfs.map(tf => [tf, { coin: this.state.tf[tf]?.leader || null, since: this.state.tf[tf]?.since || null, lastAlertAt: this.state.tf[tf]?.lastAlertAt || null }])),
      pending: Object.fromEntries(tfs.map(tf => [tf, this.cand[tf] ? { coin: this.cand[tf].coin, since: this.cand[tf].since } : null])),
      current: Object.fromEntries(tfs.map(tf => [tf, this.current[tf] || null])),
      lastCheckAt: this.lastCheckAt || null,
      lastAlertAt: this.state.lastAlertAt || null,
      alertsToday: this.state.daily.day === today ? this.state.daily.count : 0,
      lastError: this.lastError || null,
      lastSkip: this.lastSkip || null,
      recent: this.state.recent.slice(0, 10),
    };
  }

  #resetCandidates() { this.cand = {}; }

  /**
   * One evaluation of a live comparison (state updated). Returns the confirmed changes to announce
   * [{ tf, from, to, heldMin, gap }]; baselines are set silently. Pure apart from this.state / this.cand.
   */
  evaluate(leader, now = this.now()) {
    const c = this.config;
    const changes = [];
    const staleGap = Math.max(3 * c.checkMs, 2 * MIN);
    for (const tf of c.tfs) {
      if (!LEAD_ALERT_TFS.includes(tf)) continue;
      const st = this.state.tf[tf] || (this.state.tf[tf] = emptyTf());
      const view = leader?.tf?.[tf];
      if (!view || !tfComplete(leader, tf)) { this.cand[tf] = null; this.current[tf] = null; continue; }
      this.current[tf] = { best: view.best, gap: view.gap, ranking: view.ranking.map(r => ({ coin: r.coin, score: r.score })), at: now };
      const top = view.best;
      const decisive = view.gap >= minGapPoints(c.minGapPct, tf);
      if (!decisive || top === st.leader) { this.cand[tf] = null; continue; }
      const dom = btcDomOf(leader, tf) != null; // BTC.D in / out of the score changes the scale: restart the hold
      let cand = this.cand[tf];
      if (!cand || cand.coin !== top || cand.dom !== dom || now - cand.lastSeen > staleGap) cand = this.cand[tf] = { coin: top, since: now, dom, lastSeen: now };
      cand.lastSeen = now;
      if (now - cand.since < c.holdMs) continue;
      if (!st.leader) { // first confirmed #1: baseline, no message
        st.leader = top; st.since = now; this.cand[tf] = null;
        continue;
      }
      if (st.lastAlertAt && now - st.lastAlertAt < c.cooldownMs) { this.lastSkip = `COOLDOWN ${TF_KO[tf]}`; continue; }
      changes.push({ tf, from: st.leader, to: top, heldMin: Math.max(1, Math.round((now - cand.since) / MIN)), gap: view.gap });
    }
    return changes;
  }

  async #send(text) {
    try {
      await this.sendText(text);
      return true;
    } catch (e) {
      this.log('telegram send failed', e?.message || 'ERROR');
      return false;
    }
  }

  #record(row) {
    this.state.recent.unshift(row);
    this.state.recent = this.state.recent.slice(0, LEAD_ALERT_DEFAULTS.maxRecent);
  }

  #budgetBusy(budget, now) {
    const b = budget?.snapshot?.();
    if (!b) return '';
    if (num(b.cooldownUntil) > now) return 'PUBLIC_READ_COOLDOWN';
    if (num(b.maxWeightPerMinute) > 0 && (num(b.usedWeight) / num(b.maxWeightPerMinute)) * 100 >= this.config.budgetMaxUsedPct) return 'PUBLIC_READ_BUDGET';
    return '';
  }

  /**
   * One check (server every checkMs). peekReport(): the cached market-ratios report (no read); fetchReport(): a fresh
   * one (cached Binance spot klines, only when the cached one is not usable, at most once a minute, not while the spot
   * read budget is half used); getLive(): { global: { btcDomPct }, liveRatios, pricesAt }. Never throws.
   */
  async tick({ peekReport = null, fetchReport = null, getLive = null, budget = null, now = this.now(), force = false } = {}) {
    const none = { ran: false, changes: [] };
    if (!this.enabled || this.busy || typeof getLive !== 'function') return none;
    if (!force && now - this.lastCheckAt < this.config.checkMs - 1000) return none;
    this.busy = true;
    this.lastCheckAt = now;
    try {
      let report = typeof peekReport === 'function' ? peekReport() : null;
      if (!refsUsable(report, now, this.config.refsMaxAgeMs) && typeof fetchReport === 'function' && now - this.lastRefsFetchAt >= this.config.refsRetryMs) {
        const busy = this.#budgetBusy(budget, now);
        if (!busy) {
          this.lastRefsFetchAt = now;
          try { report = await fetchReport(); } catch (e) { this.lastError = String(e?.message || 'REPORT_FAILED').slice(0, 200); this.log('ratio read failed', this.lastError); }
        } else this.lastSkip = busy;
      }
      if (!refsUsable(report, now, this.config.refsMaxAgeMs)) {
        this.#resetCandidates();
        if (!/^PUBLIC_READ/.test(this.lastSkip)) this.lastSkip = 'REFS_NOT_READY';
        return none;
      }
      const live = getLive();
      const pricesAt = num(live?.pricesAt);
      if (!live?.liveRatios || pricesAt == null || now - pricesAt > this.config.priceMaxAgeMs) {
        this.#resetCandidates();
        this.lastSkip = 'PRICES_STALE';
        return none;
      }
      const leader = computeLiveLeaderFromRefs(refsFromMarketRatios(report), { global: live.global, liveRatios: live.liveRatios });
      const before = JSON.stringify(this.state.tf);
      const changes = this.evaluate(leader, now);
      this.lastError = '';
      if (changes.length) {
        for (const ch of changes) { const st = this.state.tf[ch.tf]; st.leader = ch.to; st.since = now; st.lastAlertAt = now; this.cand[ch.tf] = null; }
        const leaders = Object.fromEntries(this.config.tfs.map(tf => [tf, this.state.tf[tf]?.leader || null]));
        const summaryKo = this.config.tfs.map(tf => {
          const ch = changes.find(x => x.tf === tf);
          return ch ? `${TF_KO[tf]} ${ch.from}→${ch.to}` : `${TF_KO[tf]} ${leaders[tf] || '—'} 유지`;
        }).join(' · ');
        const day = kstParts(now).day;
        if (this.state.daily.day !== day) this.state.daily = { day, count: 0 };
        this.state.lastAlertAt = now;
        if (this.state.daily.count >= this.config.maxPerDay) {
          this.lastSkip = 'DAILY_CAP';
          this.#record({ at: now, tfs: changes.map(x => x.tf), summaryKo, sent: false, skipped: 'DAILY_CAP' });
        } else {
          const ok = await this.#send(formatLeadMessage({ changes, leaders, leader, tfs: this.config.tfs, now }));
          this.state.daily.count += 1;
          this.#record({ at: now, tfs: changes.map(x => x.tf), summaryKo, sent: ok });
        }
        this.save(now);
      } else if (JSON.stringify(this.state.tf) !== before) {
        this.save(now); // a baseline was set
      }
      return { ran: true, changes, leader };
    } catch (e) {
      this.lastError = String(e?.message || 'ERROR').slice(0, 200);
      this.log('tick failed', this.lastError);
      return none;
    } finally {
      this.busy = false;
    }
  }

  /** Persist (size capped: recent halved until it fits). Failure is logged only. */
  save(now = this.now()) {
    if (!this.file) return;
    try {
      const value = () => ({ version: 1, savedAt: now, ...this.state });
      const size = () => Buffer.byteLength(JSON.stringify(value(), null, 2));
      while (size() > LEAD_ALERT_DEFAULTS.maxFileBytes && this.state.recent.length) this.state.recent = this.state.recent.slice(0, Math.floor(this.state.recent.length / 2));
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      atomicWriteStore(this.file, value());
    } catch (e) {
      this.log('state save failed', e?.message || 'ERROR');
    }
  }
}
