// 도미넌스·비율 텔레그램 알림 (dom_alerts.mjs, user 2026-12-05 16:40 KST): fake snapshots and a fake Telegram sender only.
// No exchange / CoinGecko access, no order path; state files go to a fresh temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DOM_ALERT_DEFAULTS, DOM_INTERPRET_RULES, DomAlertMonitor, buildDomSummary, formatDomReportMessage, formatDomEventMessage,
  interpretDominance, kstParts, parseDomAlertConfig, parseReportHours, fmtRatioValue,
} from '../dom_alerts.mjs';
import { parseGlobalDominance, appendDominanceHistory, computeDominanceDeltas } from '../market_dominance.mjs';
import { trendOf } from '../market_ratios.mjs';
import { domAlertLineHTML, renderMarketRatiosHTML } from '../public/market_ratios_ui.js';

const MIN = 60_000, H = 3_600_000;
// 2026-12-05 09:00 KST = 2026-12-05 00:00 UTC
const KST9 = Date.parse('2026-12-05T00:00:00Z');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dom-alerts-test-'));
const bar4 = t => Math.floor(t / (4 * H)) * 4 * H - 4 * H; // last closed 4H candle's open time at t

function ratioCard(key, label, { price = 0.035, change24hPct = 0.5, trend4 = 'up', barAt = bar4(KST9), close = price, trend1 = 'up', trend1d = 'range', s1 = { low: 0.0340, high: 0.0342, price: 0.0341, distPct: 2.3, sourceKo: '4H 매물대' }, r1 = { low: 0.0358, high: 0.0358, price: 0.0358, distPct: 2.29, sourceKo: '4H 스윙 고점' }, stale = false, ok = true } = {}) {
  if (!ok) return { key, label, kind: 'RATIO', ok: false, errorKo: '조회 실패' };
  return {
    key, label, kind: 'RATIO', ok: true, stale, price, change24hPct,
    trends: {
      '1h': { trend: trend1, labelKo: '', barAt: barAt + 3 * H, close },
      '4h': { trend: trend4, labelKo: '', reasonKo: 'EMA100>EMA200 · 종가 EMA200 위', barAt, close },
      '1d': { trend: trend1d, labelKo: '', barAt: barAt - 20 * H, close },
    },
    supports: s1 ? [s1] : [], resistances: r1 ? [r1] : [], inside: [],
  };
}
const domCardFake = ({ trends = { '1h': { trend: 'up', labelKo: '상승' }, '4h': { trend: null, labelKo: '기록 쌓는 중' }, '1d': { trend: null, labelKo: '기록 쌓는 중' } } } = {}) =>
  ({ key: 'BTC.D', kind: 'DOMINANCE', ok: true, price: 58.42, trends, history: { days: 4.2 } });
const GLOBAL = { btcDomPct: 58.42, ethDomPct: 12.08, usdtDomPct: 4.9, stableDomPct: 7, othersDomPct: 19.4, othersTopCount: 10, altDomPct: 22.5 };
function snap({ now = KST9, cards = null, global = GLOBAL, globalAt = now - 2 * MIN, deltas = { windowHours: 24, is24h: true, btcDomDelta: 0.35, ethDomDelta: -0.1, usdtDomDelta: 0.12, stableDomDelta: 0.15, othersDomDelta: -0.2 } } = {}) {
  return {
    ratios: { cards: cards || [domCardFake(), ratioCard('ETHBTC', 'ETH/BTC'), ratioCard('SOLBTC', 'SOL/BTC', { price: 0.0021 }), ratioCard('SOLETH', 'SOL/ETH', { price: 0.062 })] },
    global, globalAt, deltas,
  };
}
function rig({ config = {}, directory = null, start = KST9 } = {}) {
  const sent = [];
  let now = start, failSend = false;
  const mon = new DomAlertMonitor({
    directory,
    config: { ...parseDomAlertConfig({}, { telegramConfigured: true }), ...config },
    sendText: async text => { if (failSend) throw new Error('TG_DOWN'); sent.push(text); },
    now: () => now,
  });
  return { mon, sent, setNow: t => { now = t; }, getNow: () => now, failSend: v => { failSend = v; } };
}

test('config: no CVD Telegram → off quietly; DOM_ALERTS=off → off; DOM_REPORT=off keeps events; hours / ranges parsed and clamped', () => {
  const none = parseDomAlertConfig({}, { telegramConfigured: false });
  assert.equal(none.enabled, false); assert.equal(none.reason, 'NO_CVD_TELEGRAM'); assert.equal(none.reportEnabled, false);
  const off = parseDomAlertConfig({ DOM_ALERTS: 'off' }, { telegramConfigured: true });
  assert.equal(off.enabled, false); assert.equal(off.reason, 'OFF');
  const on = parseDomAlertConfig({}, { telegramConfigured: true });
  assert.equal(on.enabled, true); assert.equal(on.reason, 'ON'); assert.equal(on.reportEnabled, true);
  assert.deepEqual(on.reportHours, [9, 17, 23]); assert.equal(on.domDeltaPp, 1); assert.equal(on.maxPerDay, 6); assert.equal(on.breakTf, '4h');
  assert.equal(on.checkMs, 5 * MIN); assert.equal(on.domCooldownMs, 6 * H);
  const noRep = parseDomAlertConfig({ DOM_REPORT: 'off' }, { telegramConfigured: true });
  assert.equal(noRep.enabled, true); assert.equal(noRep.reportEnabled, false);
  const custom = parseDomAlertConfig({ DOM_REPORT_HOURS: '21, 8,8', DOM_ALERT_DOM_PP: '0.01', DOM_ALERT_MAX_PER_DAY: '99', DOM_ALERT_INTERVAL_SEC: '5', DOM_ALERT_BREAK_TF: '1h', DOM_ALERT_COOLDOWN_MIN: '1' }, { telegramConfigured: true });
  assert.deepEqual(custom.reportHours, [8, 21]); assert.equal(custom.domDeltaPp, 0.3); assert.equal(custom.maxPerDay, 30);
  assert.equal(custom.checkMs, 60_000); assert.equal(custom.breakTf, '1h'); assert.equal(custom.domCooldownMs, 30 * MIN);
  assert.equal(parseDomAlertConfig({ DOM_REPORT_HOURS: '9,25' }, { telegramConfigured: true }).reportHours.join(), '9,17,23');
  assert.equal(parseReportHours('x'), null); assert.equal(parseReportHours(''), null);
  assert.doesNotMatch(JSON.stringify(on), /token|chat/i);
});

test('interpretation table: fixed combinations only, first match, missing data noted, no data → 해석 생략', () => {
  const cases = [
    [{ btcDomDelta: 0.5, usdtDomDelta: 0.2, ethBtcPct: 0 }, 'RISK_OFF_BTC', /BTC\.D↑·USDT\.D↑ → 위험 회피/],
    [{ btcDomDelta: -0.5, usdtDomDelta: 0.2, ethBtcPct: 2 }, 'RISK_OFF_STABLE', /BTC\.D↓·USDT\.D↑/],
    [{ btcDomDelta: -0.5, usdtDomDelta: 0, ethBtcPct: 1.5 }, 'ALT_ROTATION', /BTC\.D↓·ETH\/BTC↑ → 알트 강세 신호/],
    [{ btcDomDelta: -0.5, usdtDomDelta: -0.2, ethBtcPct: 0 }, 'RISK_ON_ALT', /위험 선호/],
    [{ btcDomDelta: 0.4, usdtDomDelta: 0, ethBtcPct: -2 }, 'BTC_LEAD_ALT_WEAK', /BTC\.D↑·ETH\/BTC↓/],
    [{ btcDomDelta: 0.4, usdtDomDelta: -0.3, ethBtcPct: 0 }, 'BTC_INFLOW', /BTC 쪽 자금 유입/],
    [{ btcDomDelta: 0.4, usdtDomDelta: 0, ethBtcPct: 0.2 }, 'BTC_CONCENTRATION', /BTC 쏠림/],
    [{ btcDomDelta: -0.4, usdtDomDelta: 0, ethBtcPct: 0 }, 'BTC_SHARE_DOWN', /BTC 비중 감소/],
    [{ btcDomDelta: 0.1, usdtDomDelta: 0.3, ethBtcPct: 0 }, 'STABLE_UP', /스테이블 비중 증가/],
    [{ btcDomDelta: 0.1, usdtDomDelta: -0.3, ethBtcPct: 0 }, 'STABLE_DOWN', /스테이블 비중 감소/],
    [{ btcDomDelta: 0, usdtDomDelta: 0, ethBtcPct: 3 }, 'ETH_STRONG', /ETH 상대 강세/],
    [{ btcDomDelta: 0, usdtDomDelta: 0, ethBtcPct: -3 }, 'ETH_WEAK', /ETH 상대 약세/],
    [{ btcDomDelta: 0.2, usdtDomDelta: 0.05, ethBtcPct: 0.5 }, 'FLAT', /뚜렷한 쏠림 없음/],
  ];
  for (const [input, id, re] of cases) {
    const r = interpretDominance(input);
    assert.equal(r.id, id, JSON.stringify(input));
    assert.match(r.textKo, re);
  }
  assert.equal(DOM_INTERPRET_RULES.length, 12);
  const partial = interpretDominance({ btcDomDelta: null, usdtDomDelta: null, ethBtcPct: 2 });
  assert.equal(partial.id, 'ETH_STRONG'); assert.match(partial.textKo, /BTC\.D·USDT\.D 자료 없음/);
  assert.equal(interpretDominance({}).id, 'NO_DATA');
  // Thresholds: exactly at the edge counts.
  assert.equal(interpretDominance({ btcDomDelta: 0.3, usdtDomDelta: 0.1, ethBtcPct: 0 }).id, 'RISK_OFF_BTC');
});

test('scheduled summary message: dominance (BTC.D·ETH.D·USDT.D·stable·OTHERS with method), ratios, trends, levels, interpretation, footer', () => {
  const s = buildDomSummary(snap(), { now: KST9 });
  assert.equal(s.ok, true);
  const msg = formatDomReportMessage(s, { now: KST9 });
  assert.match(msg, /^📊 <b>도미넌스·비율 정기 요약<\/b> · 12\/05 09:00 KST/);
  assert.match(msg, /CoinGecko \/global · 24h 변화/);
  assert.match(msg, /BTC\.D 58\.42% \(\+0\.35%p\) · 추세 1H 상승 · 4H 기록 쌓는 중 · 1D 기록 쌓는 중/);
  assert.match(msg, /ETH\.D 12\.08% \(−0\.10%p\)/);
  assert.match(msg, /USDT\.D 4\.90% \(\+0\.12%p\) · 스테이블 합 7\.00% \(\+0\.15%p\)/);
  assert.match(msg, /OTHERS 19\.40% \(−0\.20%p\) <i>\(100 − CoinGecko 상위 10개 합\)<\/i>/);
  assert.match(msg, /ETH\/BTC 0\.035 \(\+0\.50%\) · 1H 상승 · 4H 상승 · 1D 횡보/);
  assert.match(msg, /지지 0\.034~0\.0342 \(−2\.30%\) · 저항 0\.0358 \(\+2\.29%\)/);
  assert.match(msg, /<b>해석<\/b> BTC\.D↑·USDT\.D↑ → 위험 회피/);
  assert.match(msg, /규칙 기반 참고 · 매매 신호 아님/);
  // Short history: window shown honestly; failed ratio card; no 24h → interpretation from ETH/BTC only.
  const s2 = buildDomSummary(snap({ deltas: { windowHours: 3.5, is24h: false, btcDomDelta: 0.9, usdtDomDelta: 0.5 }, cards: [ratioCard('ETHBTC', 'ETH/BTC', { change24hPct: -1.4 }), ratioCard('SOLETH', 'SOL/ETH', { ok: false })] }), { now: KST9 });
  const m2 = formatDomReportMessage(s2, { now: KST9 });
  assert.match(m2, /최근 3\.5h 변화/); assert.match(m2, /SOL\/ETH 조회 실패/);
  assert.equal(s2.interpretation.id, 'ETH_WEAK');
  // No dominance at all; old CoinGecko value marked with its age.
  assert.match(formatDomReportMessage(buildDomSummary(snap({ global: null }), { now: KST9 })), /<b>도미넌스<\/b> 조회 실패/);
  assert.match(formatDomReportMessage(buildDomSummary(snap({ globalAt: KST9 - 40 * MIN }), { now: KST9 })), /40분 전 값/);
  assert.match(formatDomReportMessage(buildDomSummary(snap({ deltas: { windowHours: 24, is24h: true, btcDomDelta: 0.1, othersDomDelta: null } }), { now: KST9 })), /OTHERS 19\.40% \(변화 기록 쌓는 중\)/);
  const noDelta = formatDomReportMessage(buildDomSummary(snap({ deltas: null }), { now: KST9 }));
  assert.match(noDelta, /24h 비교 기록 쌓는 중/); assert.match(noDelta, /BTC\.D 58\.42% · 추세/);
  assert.equal(buildDomSummary({ ratios: { cards: [] }, global: null }, { now: KST9 }).ok, false);
  assert.equal(fmtRatioValue(0.0021234), '0.002123'); assert.equal(fmtRatioValue(12.3456789), '12.346'); assert.equal(fmtRatioValue(null), '—');
});

test('schedule: 09/17/23 KST once per slot, not before, not after the grace, retried while data is missing; nextReportAt', async () => {
  const r = rig({ start: KST9 - MIN });
  assert.equal(kstParts(KST9).slot, '2026-12-05 09');
  assert.equal(r.mon.nextReportAt(), KST9);
  let calls = 0;
  const fetchSnapshot = async () => { calls++; return snap({ now: r.getNow() }); };
  // 08:59: events only (first check initialises state, no event), no summary.
  let out = await r.mon.tick({ fetchSnapshot });
  assert.equal(out.report, false); assert.equal(r.sent.length, 0); assert.equal(calls, 1);
  r.setNow(KST9 + 30_000);
  out = await r.mon.tick({ fetchSnapshot });
  assert.equal(out.report, true); assert.equal(r.sent.length, 1); assert.match(r.sent[0], /정기 요약/);
  r.setNow(KST9 + 2 * MIN);
  out = await r.mon.tick({ fetchSnapshot });
  assert.equal(out.ran, false, 'nothing due: no read'); assert.equal(calls, 2);
  assert.equal(r.mon.nextReportAt(), KST9 + 8 * H, 'next is 17:00 KST');
  assert.equal(r.mon.status().recent[0].kind, 'REPORT');
  // A server that was off at 17:00 and back at 17:55 skips that slot; 23:00 is next.
  const late = rig({ start: KST9 + 8 * H + 55 * MIN });
  assert.equal(late.mon.dueReportSlot(), '');
  assert.equal(late.mon.nextReportAt(), KST9 + 14 * H);
  // Data missing at 23:00 → no summary, retried the next minute.
  const miss = rig({ start: KST9 + 14 * H });
  let good = false;
  const flaky = async () => (good ? snap({ now: miss.getNow() }) : { ratios: { cards: [] }, global: null });
  await miss.mon.tick({ fetchSnapshot: flaky });
  assert.equal(miss.sent.length, 0); assert.equal(miss.mon.status().lastSkip, 'REPORT_NO_DATA');
  good = true; miss.setNow(KST9 + 14 * H + MIN);
  await miss.mon.tick({ fetchSnapshot: flaky });
  assert.equal(miss.sent.length, 1); assert.match(miss.sent[0], /12\/05 23:01 KST/);
  // Custom hours; DOM_REPORT=off → no summary, no next time, events still checked.
  const custom = rig({ config: parseDomAlertConfig({ DOM_REPORT_HOURS: '12' }, { telegramConfigured: true }), start: KST9 });
  assert.equal(custom.mon.nextReportAt(), KST9 + 3 * H);
  const noRep = rig({ config: parseDomAlertConfig({ DOM_REPORT: 'off' }, { telegramConfigured: true }), start: KST9 });
  out = await noRep.mon.tick({ fetchSnapshot: async () => snap() });
  assert.equal(out.ran, true); assert.equal(out.report, false); assert.equal(noRep.sent.length, 0);
  assert.equal(noRep.mon.status().nextReportAt, null); assert.equal(noRep.mon.status().reportEnabled, false);
  // A Telegram failure uses the slot (no resend every minute) and shows as sent:false.
  const tf = rig({ start: KST9 }); tf.failSend(true);
  await tf.mon.tick({ fetchSnapshot: async () => snap() });
  tf.failSend(false); tf.setNow(KST9 + MIN);
  await tf.mon.tick({ fetchSnapshot: async () => snap(), force: false });
  assert.equal(tf.sent.length, 0); assert.equal(tf.mon.status().recent[0].sent, false);
});

test('event: ratio 4H trend change on a newly closed candle only; restart keeps the state (no repeat)', async () => {
  const dir = tmp();
  const t0 = KST9 + 30 * MIN; // past the 09:00 slot's start, but use DOM_REPORT=off to isolate events
  const cfg = parseDomAlertConfig({ DOM_REPORT: 'off' }, { telegramConfigured: true });
  const r = rig({ directory: dir, config: cfg, start: t0 });
  const b0 = bar4(t0);
  const cards = (trend, barAt) => [ratioCard('ETHBTC', 'ETH/BTC', { trend4: trend, barAt }), ratioCard('SOLBTC', 'SOL/BTC', { trend4: 'down', barAt, price: 0.0021, s1: null, r1: null })];
  let out = await r.mon.tick({ fetchSnapshot: async () => snap({ now: t0, cards: cards('range', b0), deltas: null }) });
  assert.deepEqual(out.events, [], 'first sight only records');
  // Same candle, trend label changed (cannot happen with closed candles, but must not fire).
  r.setNow(t0 + 5 * MIN);
  out = await r.mon.tick({ fetchSnapshot: async () => snap({ now: t0 + 5 * MIN, cards: cards('up', b0), deltas: null }) });
  assert.deepEqual(out.events, []);
  // Next 4H candle closed with a different trend → one event.
  const t1 = b0 + 8 * H + MIN;
  r.setNow(t1);
  out = await r.mon.tick({ fetchSnapshot: async () => snap({ now: t1, cards: cards('down', b0 + 4 * H), deltas: null }) });
  assert.equal(out.events.length, 1);
  assert.equal(out.events[0].type, 'TREND_4H'); assert.equal(out.events[0].from, 'range', 'a label change inside the same candle is not taken'); assert.equal(out.events[0].to, 'down');
  assert.match(r.sent.at(-1), /🔔 <b>도미넌스·비율 알림<\/b>/); assert.match(r.sent.at(-1), /ETH\/BTC 4H 추세 전환: 횡보 → <b>하락<\/b>/);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'dom-alerts.json'), 'utf8'));
  assert.equal(saved.pairs.ETHBTC.trend4h, 'down'); assert.equal(saved.pairs.ETHBTC.trendBarAt, b0 + 4 * H);
  // Restart: same candle again → nothing.
  const r2 = rig({ directory: dir, config: cfg, start: t1 + 6 * MIN });
  out = await r2.mon.tick({ fetchSnapshot: async () => snap({ now: t1 + 6 * MIN, cards: cards('down', b0 + 4 * H), deltas: null }) });
  assert.deepEqual(out.events, []); assert.equal(r2.sent.length, 0);
  assert.equal(r2.mon.status().recent[0].kind, 'EVENT');
  // A stale (last good) card is ignored.
  r2.setNow(t1 + 4 * H);
  out = await r2.mon.tick({ fetchSnapshot: async () => snap({ now: t1 + 4 * H, cards: [ratioCard('ETHBTC', 'ETH/BTC', { trend4: 'up', barAt: b0 + 8 * H, stale: true })], deltas: null }) });
  assert.deepEqual(out.events, []);
});

test('event: closed 4H candle beyond the nearest resistance / support seen at the previous close; same level 24h cooldown', async () => {
  const cfg = parseDomAlertConfig({ DOM_REPORT: 'off' }, { telegramConfigured: true });
  const t0 = KST9 + 30 * MIN, b0 = bar4(t0);
  const r = rig({ config: cfg, start: t0 });
  const R1 = { low: 0.0352, high: 0.0353, price: 0.03525, distPct: 0.6, sourceKo: '4H 매물대' };
  const S1 = { low: 0.0345, high: 0.0345, price: 0.0345, distPct: 1.4, sourceKo: '1H 스윙 저점' };
  const at = (t, barAt, close, s1, r1) => async () => snap({ now: t, deltas: null, cards: [ratioCard('ETHBTC', 'ETH/BTC', { barAt, close, price: close, s1, r1 })] });
  await r.mon.tick({ fetchSnapshot: at(t0, b0, 0.0350, S1, R1) });
  // A live price above R1 inside the candle does not count: same candle, nothing.
  r.setNow(t0 + 5 * MIN);
  let out = await r.mon.tick({ fetchSnapshot: at(t0 + 5 * MIN, b0, 0.0350, S1, R1) });
  assert.deepEqual(out.events, []);
  // Next candle closes above R1's top → 돌파.
  let t = b0 + 8 * H + MIN; r.setNow(t);
  const newS = { low: 0.0352, high: 0.0353, price: 0.03525, distPct: 0.3, sourceKo: '4H 매물대' };
  out = await r.mon.tick({ fetchSnapshot: at(t, b0 + 4 * H, 0.0354, newS, { low: 0.0362, high: 0.0362, price: 0.0362, distPct: 2, sourceKo: '1D 매물대' }) });
  assert.equal(out.events.length, 1); assert.equal(out.events[0].type, 'BREAK_UP');
  assert.match(r.sent.at(-1), /ETH\/BTC 저항 0\.0352~0\.0353 <b>돌파<\/b> \(4H 종가 0\.0354 · 4H 매물대\)/);
  // Closes back below the old resistance (now support) → 이탈 of that level (different direction).
  t += 4 * H; r.setNow(t);
  out = await r.mon.tick({ fetchSnapshot: at(t, b0 + 8 * H, 0.0351, S1, R1) });
  assert.equal(out.events.length, 1); assert.equal(out.events[0].type, 'BREAK_DOWN');
  // Above the same resistance again within 24h → suppressed (cooldown).
  t += 4 * H; r.setNow(t);
  out = await r.mon.tick({ fetchSnapshot: at(t, b0 + 12 * H, 0.0354, newS, null) });
  assert.deepEqual(out.events, []); assert.match(r.mon.status().lastSkip, /BREAK_COOLDOWN ETHBTC/);
  assert.equal(r.sent.length, 2);
  // DOM_ALERT_BREAK_TF=1h uses the 1H candle.
  const h1 = rig({ config: parseDomAlertConfig({ DOM_REPORT: 'off', DOM_ALERT_BREAK_TF: '1h' }, { telegramConfigured: true }), start: t0 });
  await h1.mon.tick({ fetchSnapshot: at(t0, b0, 0.0350, S1, R1) });
  h1.setNow(t0 + H);
  out = await h1.mon.tick({ fetchSnapshot: async () => { const s = snap({ now: t0 + H, deltas: null, cards: [ratioCard('ETHBTC', 'ETH/BTC', { barAt: b0, close: 0.0350, s1: S1, r1: R1 })] }); s.ratios.cards[0].trends['1h'] = { trend: 'up', barAt: b0 + 4 * H, close: 0.0344 }; return s; } });
  assert.equal(out.events[0]?.type, 'BREAK_DOWN'); assert.match(h1.sent.at(-1), /1H 종가 0\.0344/);
});

test('event: BTC.D / USDT.D 24h move ≥ 1%p — fresh 24h data only, rearm under half the threshold, 6h cooldown', async () => {
  const cfg = parseDomAlertConfig({ DOM_REPORT: 'off' }, { telegramConfigured: true });
  const r = rig({ config: cfg, start: KST9 });
  let t = KST9;
  const d = (btc, usdt, extra = {}) => async () => snap({ now: t, cards: [], deltas: { windowHours: 24, is24h: true, btcDomDelta: btc, usdtDomDelta: usdt }, ...extra });
  let out = await r.mon.tick({ fetchSnapshot: d(1.2, -1.05) });
  assert.deepEqual(out.events.map(e => [e.label, e.dir]), [['BTC.D', 'up'], ['USDT.D', 'down']]);
  assert.equal(r.sent.length, 1, 'both in one message');
  assert.match(r.sent[0], /BTC\.D 24h <b>\+1\.20%p<\/b> \(현재 58\.42%\) — 기준 ±1%p/);
  assert.match(r.sent[0], /USDT\.D 24h <b>−1\.05%p<\/b> \(현재 4\.90%\)/);
  t += 5 * MIN; r.setNow(t);
  out = await r.mon.tick({ fetchSnapshot: d(1.3, -1.1) });
  assert.deepEqual(out.events, [], 'still beyond: no repeat');
  t += 30 * MIN; r.setNow(t);
  await r.mon.tick({ fetchSnapshot: d(0.3, -0.2) }); // back under half → rearmed
  t += 30 * MIN; r.setNow(t);
  out = await r.mon.tick({ fetchSnapshot: d(1.1, 0) });
  assert.deepEqual(out.events, [], 'rearmed but within the 6h cooldown');
  assert.match(r.mon.status().lastSkip, /DOM_COOLDOWN BTC\.D/);
  t += 6 * H; r.setNow(t);
  await r.mon.tick({ fetchSnapshot: d(0.2, 0) });
  t += 5 * MIN; r.setNow(t);
  out = await r.mon.tick({ fetchSnapshot: d(-1.4, 0) });
  assert.deepEqual(out.events.map(e => [e.label, e.dir]), [['BTC.D', 'down']], 'other direction has its own state');
  // Not a 24h window, or a CoinGecko value older than 30 min → no event.
  const r2 = rig({ config: cfg, start: KST9 });
  out = await r2.mon.tick({ fetchSnapshot: async () => snap({ cards: [], deltas: { windowHours: 3, is24h: false, btcDomDelta: 2, usdtDomDelta: 2 } }) });
  assert.deepEqual(out.events, []);
  r2.setNow(KST9 + 10 * MIN);
  out = await r2.mon.tick({ fetchSnapshot: async () => snap({ now: KST9 + 10 * MIN, cards: [], globalAt: KST9 - 40 * MIN, deltas: { windowHours: 24, is24h: true, btcDomDelta: 2, usdtDomDelta: 2 } }) });
  assert.deepEqual(out.events, []);
});

test('daily cap: at most maxPerDay event messages per KST day, extra ones recorded as skipped (not sent later); resets next day', async () => {
  const cfg = { ...parseDomAlertConfig({ DOM_REPORT: 'off' }, { telegramConfigured: true }), maxPerDay: 1 };
  const r = rig({ config: cfg, start: KST9 });
  let t = KST9;
  const d = btc => async () => snap({ now: t, cards: [], deltas: { windowHours: 24, is24h: true, btcDomDelta: btc, usdtDomDelta: 0 } });
  await r.mon.tick({ fetchSnapshot: d(1.5) });
  assert.equal(r.sent.length, 1);
  t += 7 * H; r.setNow(t);
  await r.mon.tick({ fetchSnapshot: d(-1.5) });
  assert.equal(r.sent.length, 1);
  const st = r.mon.status();
  assert.equal(st.recent[0].skipped, 'DAILY_CAP'); assert.equal(st.recent[0].sent, false); assert.equal(st.eventsToday, 1);
  t += 5 * MIN; r.setNow(t);
  await r.mon.tick({ fetchSnapshot: d(-1.6) });
  assert.equal(r.sent.length, 1, 'the capped event is not sent later');
  // Next KST day (2026-12-06 00:10 KST): counter reset.
  t = Date.parse('2026-12-05T15:10:00Z'); r.setNow(t);
  await r.mon.tick({ fetchSnapshot: d(0.1) });
  t += 7 * H; r.setNow(t);
  await r.mon.tick({ fetchSnapshot: d(1.7) });
  assert.equal(r.sent.length, 2); assert.equal(r.mon.status().eventsToday, 1);
});

test('off / budget / read failure: no read when disabled or budget half used; a failing read never throws and is retried', async () => {
  const dir = tmp();
  const off = new DomAlertMonitor({ directory: dir, config: parseDomAlertConfig({}, { telegramConfigured: false }), sendText: async () => { throw new Error('must not send'); } });
  let calls = 0;
  const out = await off.tick({ fetchSnapshot: async () => { calls++; return snap(); }, now: KST9 });
  assert.equal(out.ran, false); assert.equal(calls, 0);
  assert.equal(off.status().enabled, false); assert.equal(off.status().reason, 'NO_CVD_TELEGRAM'); assert.equal(off.status().nextReportAt, null);
  assert.equal(fs.existsSync(path.join(dir, 'dom-alerts.json')), false);
  const r = rig({ start: KST9 });
  const busy = { snapshot: () => ({ maxWeightPerMinute: 300, usedWeight: 200, cooldownUntil: 0 }) };
  let res = await r.mon.tick({ budget: busy, fetchSnapshot: async () => { calls++; return snap(); } });
  assert.equal(res.ran, false); assert.equal(calls, 0); assert.equal(r.mon.status().lastSkip, 'PUBLIC_READ_BUDGET');
  const cool = { snapshot: () => ({ maxWeightPerMinute: 300, usedWeight: 0, cooldownUntil: KST9 + MIN }) };
  res = await r.mon.tick({ budget: cool, fetchSnapshot: async () => { calls++; return snap(); } });
  assert.equal(res.ran, false); assert.equal(r.mon.status().lastSkip, 'PUBLIC_READ_COOLDOWN');
  res = await r.mon.tick({ fetchSnapshot: async () => { throw new Error('CoinGecko HTTP 429'); } });
  assert.equal(res.ran, false); assert.match(r.mon.status().lastError, /429/); assert.equal(r.sent.length, 0);
  r.setNow(KST9 + MIN);
  res = await r.mon.tick({ fetchSnapshot: async () => snap({ now: KST9 + MIN }) });
  assert.equal(res.report, true); assert.equal(r.sent.length, 1); assert.equal(r.mon.status().lastError, null);
  // Concurrent ticks: the second one does nothing.
  const c = rig({ start: KST9 + 2 * H, config: parseDomAlertConfig({ DOM_REPORT: 'off' }, { telegramConfigured: true }) });
  let release;
  const slow = () => new Promise(ok => { release = () => ok(snap()); });
  const p1 = c.mon.tick({ fetchSnapshot: slow });
  const p2 = await c.mon.tick({ fetchSnapshot: async () => snap() });
  assert.equal(p2.ran, false); release(); assert.equal((await p1).ran, true);
});

test('state file: written after a check, size capped, unreadable file → empty state (logged), status has no secrets', async () => {
  const dir = tmp();
  const r = rig({ directory: dir, start: KST9 });
  await r.mon.tick({ fetchSnapshot: async () => snap() });
  const file = path.join(dir, 'dom-alerts.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.lastReportSlot, '2026-12-05 09'); assert.ok(saved.pairs.ETHBTC);
  // Bloat the recent list and breaks: the save stays under the cap.
  for (let i = 0; i < 200; i++) r.mon.state.recent.push({ at: KST9, kind: 'EVENT', summaryKo: 'x'.repeat(300) });
  for (let i = 0; i < 200; i++) r.mon.state.breaks.push({ pair: 'ETHBTC', dir: 'BREAK_UP', p: 0.03 + i * 1e-5, at: KST9 });
  r.mon.save(KST9);
  assert.ok(fs.statSync(file).size <= DOM_ALERT_DEFAULTS.maxFileBytes);
  // Restart reads it back (slot kept: no second 09:00 summary).
  const r2 = rig({ directory: dir, start: KST9 + 10 * MIN });
  assert.equal(r2.mon.dueReportSlot(), '');
  fs.writeFileSync(file, '{ not json');
  const logs = [];
  const r3 = new DomAlertMonitor({ directory: dir, config: parseDomAlertConfig({}, { telegramConfigured: true }), log: (...a) => logs.push(a.join(' ')) });
  assert.equal(r3.state.lastReportSlot, ''); assert.match(logs.join(), /unreadable/);
  const st = JSON.stringify(r.mon.status());
  assert.doesNotMatch(st, /token|chat_id|bot\d/i);
  assert.equal(r.mon.status().channel, 'CVD');
});

test('event message bundles lines with the KST time and footer', () => {
  const msg = formatDomEventMessage([{ type: 'DOM_MOVE', label: 'USDT.D', delta: 1.01, value: 5.9, thresholdPp: 1 }], { now: KST9 + 4 * H });
  assert.equal(msg, '🔔 <b>도미넌스·비율 알림</b> · 12/05 13:00 KST\n• USDT.D 24h <b>+1.01%p</b> (현재 5.90%) — 기준 ±1%p\n<i>규칙 기반 참고 · 매매 신호 아님</i>');
});

test('market_dominance OTHERS = 100 − CoinGecko listed coins (method kept), its 24h delta; trendOf gives the last closed candle time', () => {
  const g = parseGlobalDominance({ data: { market_cap_percentage: { btc: 58, eth: 12, usdt: 5, usdc: 2, sol: 3, xrp: 2.5, bnb: 2.5, steth: 1, doge: 1, trx: 0.5 } } }, KST9);
  assert.equal(g.othersDomPct, 12.5); assert.equal(g.othersTopCount, 10);
  assert.equal(parseGlobalDominance({ data: { market_cap_percentage: { btc: 58 } } }).othersDomPct, null);
  let h = appendDominanceHistory([], { ...g, at: KST9 - 24 * H, othersDomPct: 13 });
  h = appendDominanceHistory(h, g);
  assert.equal(h[0].othersDomPct, 13);
  assert.equal(computeDominanceDeltas(g, h).othersDomDelta, -0.5);
  const old = appendDominanceHistory([], { at: KST9 - 24 * H, btcDomPct: 57, ethDomPct: 12, stableDomPct: 7, altDomPct: 24 });
  assert.equal(computeDominanceDeltas(g, old).othersDomDelta, null, 'older points without OTHERS: no delta');
  const rows = [];
  for (let i = 0; i < 210; i++) { const t = KST9 - (210 - i) * H; rows.push([t, 1 + i * 0.001, 1.01 + i * 0.001, 0.99 + i * 0.001, 1 + i * 0.001, 1, t + H - 1]); }
  rows.push([KST9, 1.3, 1.3, 1.3, 1.3, 1, KST9 + H - 1]); // open candle
  const tr = trendOf(rows, KST9 + 10 * MIN);
  assert.equal(tr.barAt, KST9 - H); assert.equal(tr.trend, 'up');
  assert.equal(trendOf(rows.slice(-20), KST9 + 10 * MIN).barAt, KST9 - H);
});

test('도미넌스 page line: on (next summary, latest alert) / off (reason); rendered above the cards', () => {
  const on = domAlertLineHTML({ enabled: true, reportEnabled: true, nextReportAt: KST9 + 8 * H, recent: [{ at: KST9 + 4 * H, kind: 'EVENT', summaryKo: 'ETH/BTC 4H 추세 전환: 상승 → 하락 <x>', sent: true }] });
  assert.match(on, /도미넌스 텔레그램 알림 켜짐/); assert.match(on, /다음 요약 12\. 05\. 17:00 KST|다음 요약 12\/05 17:00 KST|다음 요약 .*17:00 KST/);
  assert.match(on, /최근 .*13:00 알림: ETH\/BTC 4H 추세 전환/); assert.doesNotMatch(on, /<x>/);
  assert.match(domAlertLineHTML({ enabled: true, reportEnabled: false, recent: [] }), /정기 요약 꺼짐 · 최근 알림 없음/);
  assert.match(domAlertLineHTML({ enabled: true, reportEnabled: true, nextReportAt: KST9, recent: [{ at: KST9, kind: 'EVENT', sent: false, skipped: 'DAILY_CAP' }] }), /하루 상한으로 생략/);
  assert.match(domAlertLineHTML({ enabled: false, reason: 'NO_CVD_TELEGRAM' }), /꺼짐 <small>\(CVD 텔레그램 채널 미설정\)/);
  assert.equal(domAlertLineHTML(null), '');
  const html = renderMarketRatiosHTML({ updatedAt: KST9, cards: [{ key: 'ETHBTC', kind: 'RATIO', label: 'ETH/BTC', ok: false }], domAlerts: { enabled: false, reason: 'OFF' } });
  assert.match(html, /data-mr-domalert="off"/); assert.match(html, /DOM_ALERTS=off/);
  assert.doesNotMatch(renderMarketRatiosHTML({ updatedAt: KST9, cards: [{ key: 'ETHBTC', kind: 'RATIO', label: 'ETH/BTC', ok: false }] }), /data-mr-domalert/);
});
