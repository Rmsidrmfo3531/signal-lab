// 도미넌스·비율 텔레그램 알림 (user 2026-12-05 16:40 KST "텔레그램 알림으로 도미넌스 다양한 거 알려줬으면 좋겠다").
// Alert / display only: nothing here places, sizes, scores or closes a trade, and nothing reads it back for a trade.
// Data comes from the existing read-only paths (no new source):
//  - dominance: CoinGecko /api/v3/global as market_dominance.mjs parses it (BTC.D, ETH.D, USDT.D, stable sum, OTHERS =
//    100 - the coins CoinGecko lists in market_cap_percentage) and its 7-day point history for the 24h change; BTC.D
//    trend from the own hourly record (market_ratios.mjs buildDominanceCard, '기록 쌓는 중' while it is short).
//  - ratios: market_ratios.mjs cards (Binance spot ETHBTC / SOLBTC / SOLETH, 1H / 4H / 1D trend on closed candles,
//    nearest support / resistance).
// Messages go to the CVD Telegram channel (market data channel). Two kinds:
//  1. scheduled summary at fixed KST hours (default 09 / 17 / 23, DOM_REPORT_HOURS), one message;
//  2. events, checked every few minutes: a ratio's 4H trend change (closed candle), a ratio's 4H close beyond the
//     nearest resistance / support seen at the previous close, BTC.D or USDT.D moving >= 1 %p in 24h.
//     Each event has a rearm rule / cooldown, at most maxPerDay event messages per KST day, state kept in one small JSON
//     file (size capped) so a restart does not repeat them. Every failure is logged only.
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteStore, readStore } from './persistence.mjs';

export const DOM_ALERT_FILE = 'dom-alerts.json';
const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000, KST_OFFSET = 9 * HOUR;
export const DOM_ALERT_DEFAULTS = Object.freeze({
  reportHours: Object.freeze([9, 17, 23]), // KST
  reportGraceMin: 50, // a slot missed by more than this (server off) is skipped, not sent late
  domDeltaPp: 1, // BTC.D / USDT.D 24h change event, %p
  domCooldownMs: 6 * HOUR,
  breakTf: '4h',
  breakCooldownMs: 24 * HOUR, // same pair / direction / level (within sameLevelPct) once per 24h
  sameLevelPct: 0.3,
  maxPerDay: 6, // event messages per KST day (scheduled summaries not counted)
  checkMs: 5 * MIN,
  tickMs: MIN,
  budgetMaxUsedPct: 50,
  globalMaxAgeMs: 30 * MIN, // a CoinGecko value older than this is not used for events
  globalStaleNoteMs: 15 * MIN,
  maxRecent: 30,
  maxBreaks: 60,
  maxFileBytes: 64_000,
});
// Interpretation thresholds (24h): above +x = ↑, below -x = ↓, else 보합.
export const DOM_INTERPRET_THRESHOLDS = Object.freeze({ btcDomPp: 0.3, usdtDomPp: 0.1, ethBtcPct: 1 });
/**
 * Interpretation table: first matching row wins (b = BTC.D, u = USDT.D, e = ETH/BTC, each 'up' | 'down'; a key not
 * named does not matter). Plain wording, no forecast.
 */
export const DOM_INTERPRET_RULES = Object.freeze([
  { id: 'RISK_OFF_BTC', when: { b: 'up', u: 'up' }, textKo: '위험 회피 — BTC·스테이블 비중 증가 (알트 약세 쪽)' },
  { id: 'RISK_OFF_STABLE', when: { b: 'down', u: 'up' }, textKo: '위험 회피 — 스테이블 비중 증가 (코인 전반 약세 쪽)' },
  { id: 'ALT_ROTATION', when: { b: 'down', e: 'up' }, textKo: '알트 강세 신호 — BTC에서 ETH·알트로 순환' },
  { id: 'RISK_ON_ALT', when: { b: 'down', u: 'down' }, textKo: '위험 선호 — 알트 쪽으로 자금 확산' },
  { id: 'BTC_LEAD_ALT_WEAK', when: { b: 'up', e: 'down' }, textKo: 'BTC 주도 — 알트는 BTC 대비 약세' },
  { id: 'BTC_INFLOW', when: { b: 'up', u: 'down' }, textKo: 'BTC 쪽 자금 유입 — 스테이블에서 BTC로' },
  { id: 'BTC_CONCENTRATION', when: { b: 'up' }, textKo: 'BTC 쏠림 — 알트 상대 약세' },
  { id: 'BTC_SHARE_DOWN', when: { b: 'down' }, textKo: 'BTC 비중 감소 — 알트 상대 강세 쪽' },
  { id: 'STABLE_UP', when: { u: 'up' }, textKo: '스테이블 비중 증가 — 관망·위험 회피 쪽' },
  { id: 'STABLE_DOWN', when: { u: 'down' }, textKo: '스테이블 비중 감소 — 코인 쪽으로 자금 이동' },
  { id: 'ETH_STRONG', when: { e: 'up' }, textKo: 'ETH 상대 강세 (BTC.D·USDT.D 보합)' },
  { id: 'ETH_WEAK', when: { e: 'down' }, textKo: 'ETH 상대 약세 (BTC.D·USDT.D 보합)' },
]);
const SERIES_KO = { b: 'BTC.D', u: 'USDT.D', e: 'ETH/BTC' };
const TF_KO = { '1h': '1H', '4h': '4H', '1d': '1D' };
const TREND_KO = { up: '상승', down: '하락', range: '횡보' };
const FOOTER = '<i>규칙 기반 참고 · 매매 신호 아님</i>';

const num = v => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const clamp = (v, lo, hi, fb) => {
  const n = Number(v);
  if (v === undefined || v === null || String(v).trim() === '' || !Number.isFinite(n)) return fb;
  return Math.min(hi, Math.max(lo, n));
};
const escHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const OFF_RE = /^(off|false|0|no)$/i;

/** KST calendar parts of a time: day 'YYYY-MM-DD', hour, minute, label 'MM/DD HH:MM'. */
export function kstParts(ms) {
  const d = new Date(Number(ms) + KST_OFFSET);
  const day = d.toISOString().slice(0, 10), hour = d.getUTCHours(), minute = d.getUTCMinutes();
  return { day, hour, minute, slot: `${day} ${String(hour).padStart(2, '0')}`, label: `${day.slice(5, 7)}/${day.slice(8, 10)} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` };
}
const kstMidnight = ms => Math.floor((Number(ms) + KST_OFFSET) / DAY) * DAY - KST_OFFSET;

/** "9,17,23" -> [9,17,23] (0-23, unique, sorted, at most 8); invalid -> null. */
export function parseReportHours(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const parts = s.split(/[\s,]+/).filter(Boolean);
  if (!parts.length || parts.some(p => !/^\d{1,2}$/.test(p) || Number(p) > 23)) return null;
  return [...new Set(parts.map(Number))].sort((a, b) => a - b).slice(0, 8);
}

/**
 * Settings from the environment, clamped. `telegramConfigured` = the CVD Telegram bot (TELEGRAM_CVD_BOT_TOKEN + a
 * chat) is set; without it everything stays off quietly. No secret values in the result.
 */
export function parseDomAlertConfig(env = {}, { telegramConfigured = false } = {}) {
  const d = DOM_ALERT_DEFAULTS;
  const off = OFF_RE.test(String(env.DOM_ALERTS ?? '').trim());
  const enabled = !off && Boolean(telegramConfigured);
  const hours = parseReportHours(env.DOM_REPORT_HOURS);
  const breakTf = ['1h', '4h'].includes(String(env.DOM_ALERT_BREAK_TF ?? '').trim()) ? String(env.DOM_ALERT_BREAK_TF).trim() : d.breakTf;
  return {
    enabled,
    reason: off ? 'OFF' : !telegramConfigured ? 'NO_CVD_TELEGRAM' : 'ON',
    reportEnabled: enabled && !OFF_RE.test(String(env.DOM_REPORT ?? '').trim()),
    reportHours: hours || [...d.reportHours],
    reportHoursFromEnv: Boolean(hours),
    reportGraceMin: d.reportGraceMin,
    domDeltaPp: clamp(env.DOM_ALERT_DOM_PP, 0.3, 5, d.domDeltaPp),
    domCooldownMs: clamp(env.DOM_ALERT_COOLDOWN_MIN, 30, 1440, d.domCooldownMs / MIN) * MIN,
    breakTf,
    breakCooldownMs: d.breakCooldownMs,
    sameLevelPct: d.sameLevelPct,
    maxPerDay: Math.round(clamp(env.DOM_ALERT_MAX_PER_DAY, 1, 30, d.maxPerDay)),
    checkMs: clamp(env.DOM_ALERT_INTERVAL_SEC, 60, 900, d.checkMs / 1000) * 1000,
    budgetMaxUsedPct: d.budgetMaxUsedPct,
  };
}

// ---- formatting ----
const sign = v => (v > 0 ? '+' : v < 0 ? '−' : '±');
export const fmtPp = v => (num(v) == null ? '—' : `${sign(v)}${Math.abs(v).toFixed(2)}%p`);
export const fmtPctChg = v => (num(v) == null ? '—' : `${sign(v)}${Math.abs(v).toFixed(2)}%`);
export const fmtDom = v => (num(v) == null ? '—' : `${Number(v).toFixed(2)}%`);
/** Ratio value like the 도미넌스 page: 4 significant digits under 1 (0.03412), 5 above. */
export function fmtRatioValue(v) {
  const n = num(v);
  if (n == null || n <= 0) return '—';
  return n >= 1 ? String(Number(n.toPrecision(5))) : String(Number(n.toPrecision(4)));
}
const fmtLevel = l => (!l ? '—' : num(l.low) != null && num(l.high) != null && l.low !== l.high ? `${fmtRatioValue(l.low)}~${fmtRatioValue(l.high)}` : fmtRatioValue(l.price ?? l.low));

const dirOf = (v, thr) => { const n = num(v); return n == null ? null : n >= thr ? 'up' : n <= -thr ? 'down' : 'flat'; };

/**
 * Rule-based one-line reading of the 24h moves (DOM_INTERPRET_RULES, first match). Inputs: BTC.D / USDT.D 24h change
 * (%p) and ETH/BTC 24h change (%); null = no data (never matches).
 */
export function interpretDominance({ btcDomDelta = null, usdtDomDelta = null, ethBtcPct = null } = {}) {
  const t = DOM_INTERPRET_THRESHOLDS;
  const dirs = { b: dirOf(btcDomDelta, t.btcDomPp), u: dirOf(usdtDomDelta, t.usdtDomPp), e: dirOf(ethBtcPct, t.ethBtcPct) };
  const missing = Object.entries(dirs).filter(([, v]) => v == null).map(([k]) => SERIES_KO[k]);
  if (missing.length === 3) return { id: 'NO_DATA', dirs, missing, textKo: '24h 비교 자료 부족 — 해석 생략' };
  const rule = DOM_INTERPRET_RULES.find(r => Object.entries(r.when).every(([k, v]) => dirs[k] === v));
  const note = missing.length ? ` (${missing.join('·')} 자료 없음)` : '';
  if (!rule) return { id: 'FLAT', dirs, missing, textKo: `뚜렷한 쏠림 없음 (BTC.D·USDT.D·ETH/BTC 보합)${note}` };
  const cond = Object.entries(rule.when).map(([k, v]) => `${SERIES_KO[k]}${v === 'up' ? '↑' : '↓'}`).join('·');
  return { id: rule.id, dirs, missing, condKo: cond, textKo: `${cond} → ${rule.textKo}${note}` };
}

const ratioCards = snap => (Array.isArray(snap?.ratios?.cards) ? snap.ratios.cards : []).filter(c => c && c.kind === 'RATIO');
const domCard = snap => (Array.isArray(snap?.ratios?.cards) ? snap.ratios.cards : []).find(c => c && c.kind === 'DOMINANCE') || null;
const globalFresh = (snap, now, maxAge) => {
  const g = snap?.global;
  if (!g || num(g.btcDomPct) == null) return null;
  const at = num(snap.globalAt) ?? num(g.at);
  return at != null && now - at <= maxAge ? g : null;
};

/** Structured summary (also used by the tests): dominance rows, ratio rows, interpretation. */
export function buildDomSummary(snap, { now = Date.now() } = {}) {
  const d = DOM_ALERT_DEFAULTS;
  const g = globalFresh(snap, now, 6 * HOUR); // the summary shows an older value with its age; events need a fresh one
  const globalAt = g ? (num(snap.globalAt) ?? num(g.at)) : null;
  const deltas = g && snap.deltas ? snap.deltas : null;
  const win = deltas ? (deltas.is24h ? '24h' : `최근 ${deltas.windowHours}h`) : null;
  const dc = domCard(snap);
  const dom = g ? {
    btc: num(g.btcDomPct), btcDelta: num(deltas?.btcDomDelta),
    eth: num(g.ethDomPct), ethDelta: num(deltas?.ethDomDelta),
    usdt: num(g.usdtDomPct), usdtDelta: num(deltas?.usdtDomDelta),
    stable: num(g.stableDomPct), stableDelta: num(deltas?.stableDomDelta),
    others: num(g.othersDomPct), othersDelta: num(deltas?.othersDomDelta), othersTopCount: num(g.othersTopCount),
    window: win, is24h: Boolean(deltas?.is24h),
    ageMin: globalAt != null ? Math.max(0, Math.round((now - globalAt) / MIN)) : null,
    btcTrends: dc?.ok && dc.trends ? Object.fromEntries(['1h', '4h', '1d'].map(k => [k, dc.trends[k]?.trend ? TREND_KO[dc.trends[k].trend] || dc.trends[k].labelKo : (dc.trends[k]?.labelKo || '—')])) : null,
    historyDays: dc?.history?.days ?? null,
  } : null;
  const ratios = ratioCards(snap).map(c => c.ok ? {
    key: c.key, label: c.label, ok: true, stale: Boolean(c.stale), price: num(c.price), change24hPct: num(c.change24hPct),
    trends: Object.fromEntries(['1h', '4h', '1d'].map(k => [k, c.trends?.[k]?.trend ?? null])),
    support: c.supports?.[0] || null, resistance: c.resistances?.[0] || null,
  } : { key: c.key, label: c.label, ok: false });
  const ethBtc = ratios.find(r => r.key === 'ETHBTC' && r.ok);
  const interpretation = interpretDominance({
    btcDomDelta: dom?.is24h ? dom.btcDelta : null,
    usdtDomDelta: dom?.is24h ? dom.usdtDelta : null,
    ethBtcPct: ethBtc ? ethBtc.change24hPct : null,
  });
  return { at: now, dom, ratios, interpretation, ok: Boolean(dom) || ratios.some(r => r.ok), staleNote: dom && dom.ageMin != null && dom.ageMin * MIN > d.globalStaleNoteMs };
}

const trendShort = t => (t ? TREND_KO[t] || t : '자료 부족');

/** Scheduled summary text (HTML, Korean). */
export function formatDomReportMessage(summary, { now = summary?.at ?? Date.now() } = {}) {
  const s = summary || {};
  const lines = [`📊 <b>도미넌스·비율 정기 요약</b> · ${kstParts(now).label} KST`];
  const dm = s.dom;
  if (dm) {
    const w = dm.window ? `${dm.window} 변화` : '24h 비교 기록 쌓는 중';
    lines.push(`<b>도미넌스</b> <i>CoinGecko /global · ${escHtml(w)}${s.staleNote ? ` · ${dm.ageMin}분 전 값` : ''}</i>`);
    const ch = v => (dm.window && num(v) != null ? ` (${fmtPp(v)})` : '');
    const bt = dm.btcTrends ? ` · 추세 1H ${escHtml(dm.btcTrends['1h'])} · 4H ${escHtml(dm.btcTrends['4h'])} · 1D ${escHtml(dm.btcTrends['1d'])}` : '';
    lines.push(`BTC.D ${fmtDom(dm.btc)}${ch(dm.btcDelta)}${bt}`);
    lines.push(`ETH.D ${fmtDom(dm.eth)}${ch(dm.ethDelta)}`);
    lines.push(`USDT.D ${fmtDom(dm.usdt)}${ch(dm.usdtDelta)} · 스테이블 합 ${fmtDom(dm.stable)}${ch(dm.stableDelta)} <i>(USDT·USDC 등, CoinGecko 목록 안)</i>`);
    // OTHERS joined the 7-day point history with this feature: its change shows once a reference point has it.
    if (dm.others != null) lines.push(`OTHERS ${fmtDom(dm.others)}${dm.window && dm.othersDelta == null ? ' (변화 기록 쌓는 중)' : ch(dm.othersDelta)} <i>(100 − CoinGecko 상위 ${dm.othersTopCount ?? 10}개 합)</i>`);
    else lines.push('OTHERS — <i>(CoinGecko 상위 목록 없음)</i>');
  } else {
    lines.push('<b>도미넌스</b> 조회 실패 (CoinGecko)');
  }
  lines.push('<b>비율</b> <i>Binance 현물 · 추세는 마감 봉 기준</i>');
  if (!s.ratios?.length) lines.push('조회 실패');
  for (const r of s.ratios || []) {
    if (!r.ok) { lines.push(`${escHtml(r.label)} 조회 실패`); continue; }
    const tr = `1H ${trendShort(r.trends['1h'])} · 4H ${trendShort(r.trends['4h'])} · 1D ${trendShort(r.trends['1d'])}`;
    lines.push(`${escHtml(r.label)} ${fmtRatioValue(r.price)} (${fmtPctChg(r.change24hPct)}) · ${tr}${r.stale ? ' · 마지막 값' : ''}`);
    const sup = r.support ? `지지 ${fmtLevel(r.support)} (−${Number(r.support.distPct ?? 0).toFixed(2)}%)` : '지지 없음';
    const res = r.resistance ? `저항 ${fmtLevel(r.resistance)} (+${Number(r.resistance.distPct ?? 0).toFixed(2)}%)` : '저항 없음';
    lines.push(`  ${sup} · ${res}`);
  }
  lines.push(`<b>해석</b> ${escHtml(s.interpretation?.textKo || '—')}`);
  lines.push(FOOTER);
  return lines.join('\n');
}

/** One event's line (HTML). */
export function formatDomEventLine(ev) {
  if (ev.type === 'TREND_4H') {
    return `• ${escHtml(ev.label)} 4H 추세 전환: ${escHtml(trendShort(ev.from))} → <b>${escHtml(trendShort(ev.to))}</b>${ev.reasonKo ? ` <i>(${escHtml(ev.reasonKo)})</i>` : ''}`;
  }
  if (ev.type === 'BREAK_UP' || ev.type === 'BREAK_DOWN') {
    const up = ev.type === 'BREAK_UP';
    return `• ${escHtml(ev.label)} ${up ? '저항' : '지지'} ${fmtLevel(ev.level)} <b>${up ? '돌파' : '이탈'}</b> (${TF_KO[ev.tf] || ev.tf} 종가 ${fmtRatioValue(ev.close)}${ev.level?.sourceKo ? ` · ${escHtml(ev.level.sourceKo)}` : ''})`;
  }
  if (ev.type === 'DOM_MOVE') {
    return `• ${escHtml(ev.label)} 24h <b>${fmtPp(ev.delta)}</b> (현재 ${fmtDom(ev.value)}) — 기준 ±${ev.thresholdPp}%p`;
  }
  return `• ${escHtml(ev.type)}`;
}

/** Event message (several events of one check in one message). */
export function formatDomEventMessage(events, { now = Date.now() } = {}) {
  return [`🔔 <b>도미넌스·비율 알림</b> · ${kstParts(now).label} KST`, ...events.map(formatDomEventLine), FOOTER].join('\n');
}

const plain = html => String(html || '').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const compactLevel = l => (l && num(l.low) != null ? { low: num(l.low), high: num(l.high) ?? num(l.low), price: num(l.price) ?? num(l.low), sourceKo: String(l.sourceKo || '').slice(0, 40) } : null);
const relDiffPct = (a, b) => (Math.abs(a - b) / Math.abs(b)) * 100;

function emptyState() {
  return { lastReportSlot: '', lastReportAt: 0, lastEventAt: 0, pairs: {}, dom: {}, breaks: [], daily: { day: '', count: 0 }, recent: [] };
}
function cleanState(v) {
  const st = emptyState();
  if (!v || typeof v !== 'object') return st;
  st.lastReportSlot = typeof v.lastReportSlot === 'string' ? v.lastReportSlot.slice(0, 20) : '';
  st.lastReportAt = num(v.lastReportAt) ?? 0;
  st.lastEventAt = num(v.lastEventAt) ?? 0;
  for (const [k, p] of Object.entries(v.pairs && typeof v.pairs === 'object' ? v.pairs : {})) {
    if (!/^[A-Z0-9]{3,20}$/.test(k) || !p || typeof p !== 'object') continue;
    st.pairs[k] = {
      trend4h: ['up', 'down', 'range'].includes(p.trend4h) ? p.trend4h : null,
      trendBarAt: num(p.trendBarAt),
      lvBarAt: num(p.lvBarAt),
      s1: compactLevel(p.s1),
      r1: compactLevel(p.r1),
    };
  }
  for (const k of ['BTC', 'USDT']) {
    const x = v.dom?.[k];
    if (!x || typeof x !== 'object') continue;
    st.dom[k] = { up: { armed: x.up?.armed !== false, lastAt: num(x.up?.lastAt) ?? 0 }, down: { armed: x.down?.armed !== false, lastAt: num(x.down?.lastAt) ?? 0 } };
  }
  st.breaks = (Array.isArray(v.breaks) ? v.breaks : []).filter(b => b && typeof b.pair === 'string' && ['BREAK_UP', 'BREAK_DOWN'].includes(b.dir) && num(b.p) > 0)
    .map(b => ({ pair: b.pair.slice(0, 20), dir: b.dir, p: num(b.p), at: num(b.at) ?? 0 })).slice(-DOM_ALERT_DEFAULTS.maxBreaks);
  if (v.daily && typeof v.daily.day === 'string') st.daily = { day: v.daily.day.slice(0, 10), count: Math.max(0, Math.round(num(v.daily.count) ?? 0)) };
  st.recent = (Array.isArray(v.recent) ? v.recent : []).filter(r => r && typeof r === 'object').slice(0, DOM_ALERT_DEFAULTS.maxRecent);
  return st;
}

export class DomAlertMonitor {
  constructor({ directory = null, fileName = DOM_ALERT_FILE, config = null, sendText = async () => {}, now = () => Date.now(), log = () => {} } = {}) {
    this.config = { ...parseDomAlertConfig({}, { telegramConfigured: false }), ...(config || {}) };
    Object.assign(this, { sendText, now, log });
    this.enabled = this.config.enabled === true;
    this.file = directory ? path.join(directory, fileName) : null;
    this.state = emptyState();
    this.busy = false;
    this.lastEventCheckAt = 0;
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

  /** Next scheduled summary time (ms) at or after `now` that has not been sent; null when summaries are off. */
  nextReportAt(now = this.now()) {
    const c = this.config;
    if (!this.enabled || !c.reportEnabled || !c.reportHours?.length) return null;
    const base = kstMidnight(now);
    for (let d = 0; d < 3; d++) {
      for (const h of c.reportHours) {
        const t = base + d * DAY + h * HOUR;
        if (t + c.reportGraceMin * MIN <= now) continue;
        if (kstParts(t).slot === this.state.lastReportSlot) continue;
        return t;
      }
    }
    return null;
  }

  /** The slot due now ('YYYY-MM-DD HH' KST) or '' (summary off, not a report hour, past the grace, already sent). */
  dueReportSlot(now = this.now()) {
    const c = this.config;
    if (!this.enabled || !c.reportEnabled) return '';
    const k = kstParts(now);
    if (!c.reportHours.includes(k.hour) || k.minute >= c.reportGraceMin) return '';
    return k.slot === this.state.lastReportSlot ? '' : k.slot;
  }

  /** Screen / report summary (no token, no chat id, no message bodies beyond a short line). */
  status(now = this.now()) {
    const c = this.config;
    const today = kstParts(now).day;
    return {
      enabled: this.enabled,
      reason: c.reason,
      channel: 'CVD',
      reportEnabled: this.enabled && c.reportEnabled,
      reportHours: [...c.reportHours],
      nextReportAt: this.nextReportAt(now),
      lastReportAt: this.state.lastReportAt || null,
      lastEventAt: this.state.lastEventAt || null,
      lastEventCheckAt: this.lastEventCheckAt || null,
      eventsToday: this.state.daily.day === today ? this.state.daily.count : 0,
      maxPerDay: c.maxPerDay,
      domDeltaPp: c.domDeltaPp,
      breakTf: c.breakTf,
      checkSec: Math.round(c.checkMs / 1000),
      cooldownMin: Math.round(c.domCooldownMs / MIN),
      lastError: this.lastError || null,
      lastSkip: this.lastSkip || null,
      recent: this.state.recent.slice(0, 10),
    };
  }

  /**
   * Events of one snapshot (state updated, events not yet sent). Pure apart from this.state.
   * snap: { ratios: buildMarketRatiosReport result, global: CoinGecko parsed global, globalAt, deltas }.
   */
  evaluateEvents(snap, now = this.now()) {
    const c = this.config;
    const events = [];
    // 1) Ratios: 4H trend change and nearest level crossed, both on a newly closed candle only.
    for (const card of ratioCards(snap)) {
      if (!card.ok || card.stale || !/^[A-Z0-9]{3,20}$/.test(String(card.key || ''))) continue;
      const ps = this.state.pairs[card.key] || (this.state.pairs[card.key] = { trend4h: null, trendBarAt: null, lvBarAt: null, s1: null, r1: null });
      const t4 = card.trends?.['4h'];
      const bar4 = num(t4?.barAt);
      if (bar4 != null) {
        if (ps.trendBarAt == null || bar4 > ps.trendBarAt) {
          if (ps.trendBarAt != null && t4.trend && ps.trend4h && t4.trend !== ps.trend4h) {
            events.push({ type: 'TREND_4H', key: card.key, label: card.label, from: ps.trend4h, to: t4.trend, reasonKo: t4.reasonKo || '', barAt: bar4 });
          }
          if (t4.trend) ps.trend4h = t4.trend;
          ps.trendBarAt = bar4;
        }
      }
      const tb = card.trends?.[c.breakTf];
      const barB = num(tb?.barAt), close = num(tb?.close);
      if (barB != null && close != null && close > 0) {
        if (ps.lvBarAt != null && barB > ps.lvBarAt) {
          const crossed = [];
          if (ps.r1 && close > ps.r1.high) crossed.push(['BREAK_UP', ps.r1]);
          if (ps.s1 && close < ps.s1.low) crossed.push(['BREAK_DOWN', ps.s1]);
          for (const [dir, level] of crossed) {
            const ref = level.price ?? level.low;
            this.state.breaks = this.state.breaks.filter(b => now - b.at < c.breakCooldownMs);
            if (this.state.breaks.some(b => b.pair === card.key && b.dir === dir && relDiffPct(ref, b.p) <= c.sameLevelPct)) { this.lastSkip = `BREAK_COOLDOWN ${card.key}`; continue; }
            this.state.breaks.push({ pair: card.key, dir, p: ref, at: now });
            events.push({ type: dir, key: card.key, label: card.label, level, close, tf: c.breakTf, barAt: barB });
          }
        }
        if (ps.lvBarAt == null || barB > ps.lvBarAt) {
          ps.lvBarAt = barB;
          ps.s1 = compactLevel(card.supports?.[0]);
          ps.r1 = compactLevel(card.resistances?.[0]);
        }
      }
    }
    if (this.state.breaks.length > DOM_ALERT_DEFAULTS.maxBreaks) this.state.breaks = this.state.breaks.slice(-DOM_ALERT_DEFAULTS.maxBreaks);
    // 2) BTC.D / USDT.D 24h move >= domDeltaPp (a fresh CoinGecko value and a real ~24h reference only).
    const g = globalFresh(snap, now, DOM_ALERT_DEFAULTS.globalMaxAgeMs);
    const deltas = g && snap.deltas?.is24h ? snap.deltas : null;
    if (deltas) {
      for (const [k, deltaKey, valueKey, label] of [['BTC', 'btcDomDelta', 'btcDomPct', 'BTC.D'], ['USDT', 'usdtDomDelta', 'usdtDomPct', 'USDT.D']]) {
        const delta = num(deltas[deltaKey]);
        if (delta == null) continue;
        const st = this.state.dom[k] || (this.state.dom[k] = { up: { armed: true, lastAt: 0 }, down: { armed: true, lastAt: 0 } });
        for (const dir of ['up', 'down']) {
          const s = st[dir];
          const beyond = dir === 'up' ? delta >= c.domDeltaPp : delta <= -c.domDeltaPp;
          const back = dir === 'up' ? delta < c.domDeltaPp / 2 : delta > -c.domDeltaPp / 2;
          if (beyond) {
            if (s.armed && now - s.lastAt >= c.domCooldownMs) {
              events.push({ type: 'DOM_MOVE', key: k, label, dir, delta, value: num(g[valueKey]), thresholdPp: c.domDeltaPp });
              s.lastAt = now;
            } else if (s.armed) this.lastSkip = `DOM_COOLDOWN ${label}`;
            s.armed = false;
          } else if (back) s.armed = true; // rearm once the 24h move is back under half the threshold
        }
      }
    }
    return events;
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
    this.state.recent = this.state.recent.slice(0, DOM_ALERT_DEFAULTS.maxRecent);
  }

  /**
   * One tick (server every minute): the scheduled summary when its slot is due, events every checkMs. One snapshot read
   * per tick at most, skipped while the public read budget is half used. Never throws.
   */
  async tick({ fetchSnapshot, budget = null, now = this.now(), force = false } = {}) {
    if (!this.enabled || this.busy || typeof fetchSnapshot !== 'function') return { ran: false, report: false, events: [] };
    const slot = this.dueReportSlot(now);
    const eventsDue = force || now - this.lastEventCheckAt >= this.config.checkMs;
    if (!slot && !eventsDue) return { ran: false, report: false, events: [] };
    this.busy = true;
    try {
      const snapB = budget?.snapshot?.();
      if (snapB && num(snapB.maxWeightPerMinute) > 0 && (num(snapB.usedWeight) / num(snapB.maxWeightPerMinute)) * 100 >= this.config.budgetMaxUsedPct) {
        this.lastSkip = 'PUBLIC_READ_BUDGET';
        return { ran: false, report: false, events: [] };
      }
      if (snapB && num(snapB.cooldownUntil) > now) { this.lastSkip = 'PUBLIC_READ_COOLDOWN'; return { ran: false, report: false, events: [] }; }
      let snap = null;
      try {
        snap = await fetchSnapshot();
      } catch (e) {
        this.lastError = String(e?.message || 'SNAPSHOT_FAILED').slice(0, 200);
        this.log('read failed', this.lastError);
        if (eventsDue) this.lastEventCheckAt = now; // retry events at the next interval, the summary at the next minute
        return { ran: false, report: false, events: [] };
      }
      let reported = false, changed = false;
      const summary = buildDomSummary(snap, { now });
      if (slot) {
        if (summary.ok) {
          const ok = await this.#send(formatDomReportMessage(summary, { now }));
          // The slot is used even if Telegram failed (no repeat every minute); the failure shows in recent / logs.
          this.state.lastReportSlot = slot;
          this.state.lastReportAt = now;
          this.#record({ at: now, kind: 'REPORT', summaryKo: summary.interpretation.textKo.slice(0, 160), sent: ok });
          reported = true; changed = true;
        } else {
          this.lastError = 'NO_DATA';
          this.lastSkip = 'REPORT_NO_DATA';
        }
      }
      let events = [];
      if (eventsDue) {
        this.lastEventCheckAt = now;
        events = this.evaluateEvents(snap, now);
        changed = true;
        if (events.length) {
          const day = kstParts(now).day;
          if (this.state.daily.day !== day) this.state.daily = { day, count: 0 };
          const summaryKo = events.map(ev => plain(formatDomEventLine(ev)).replace(/^• /, '')).join(' · ').slice(0, 300);
          if (this.state.daily.count >= this.config.maxPerDay) {
            this.lastSkip = 'DAILY_CAP';
            this.#record({ at: now, kind: 'EVENT', types: events.map(e => e.type), summaryKo, sent: false, skipped: 'DAILY_CAP' });
          } else {
            const ok = await this.#send(formatDomEventMessage(events, { now }));
            this.state.daily.count += 1;
            this.state.lastEventAt = now;
            this.#record({ at: now, kind: 'EVENT', types: events.map(e => e.type), summaryKo, sent: ok });
          }
        }
      }
      if (summary.ok) this.lastError = '';
      if (changed) this.save(now);
      return { ran: true, report: reported, events };
    } catch (e) {
      this.lastError = String(e?.message || 'ERROR').slice(0, 200);
      this.log('tick failed', this.lastError);
      return { ran: false, report: false, events: [] };
    } finally {
      this.busy = false;
    }
  }

  /** Persist (size capped: breaks trimmed, then recent). Failure is logged only. */
  save(now = this.now()) {
    if (!this.file) return;
    try {
      const value = () => ({ version: 1, savedAt: now, ...this.state });
      const size = () => Buffer.byteLength(JSON.stringify(value(), null, 2));
      if (size() > DOM_ALERT_DEFAULTS.maxFileBytes) this.state.breaks = this.state.breaks.slice(-10);
      while (size() > DOM_ALERT_DEFAULTS.maxFileBytes && this.state.recent.length) this.state.recent = this.state.recent.slice(0, Math.floor(this.state.recent.length / 2));
      for (const r of this.state.recent) if (size() > DOM_ALERT_DEFAULTS.maxFileBytes && r.summaryKo) r.summaryKo = String(r.summaryKo).slice(0, 60);
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      atomicWriteStore(this.file, value());
    } catch (e) {
      this.log('state save failed', e?.message || 'ERROR');
    }
  }
}
