// 주도권 변경 알림 (lead_alerts.mjs) + the shared #470 real-time 1H·4H comparison (public/live_leader.js), offline:
// fake ratio reports / live prices / fake Telegram. Covers: same values as the page (and the original #470 formulas),
// confirmed #1 change after gap + hold, flicker ignored, 1H / 4H separate, no duplicate, cooldown, daily cap, restart,
// disabled, stale data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  LeadAlertMonitor, parseLeadAlertConfig, parseLeadTfs, refsUsable, minGapPoints, formatLeadMessage, LEAD_ALERT_DEFAULTS, LEAD_ALERT_FILE,
} from '../lead_alerts.mjs';
import {
  computeLiveLeaderFromRefs, liveLeaderFromCards, refsFromMarketRatios, LIVE_LEADER_PTS_PER_PCT,
} from '../public/live_leader.js';
import {buildLiveMomentumLeader, buildMarketRatiosReport} from '../market_ratios.mjs';
import {patchLiveRatiosDOM, leadAlertLineHTML, renderMarketRatiosHTML} from '../public/market_ratios_ui.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIN = 60_000, HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 5, 8, 5, 0); // 17:05 KST
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lead-alerts-'));

// ---- the original #470 code (ab1b17a), kept verbatim as the reference the shared module must match ----
const clampO = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const finO = v => v != null && Number.isFinite(Number(v));
function originalBrowser(refs, domData) {
  if (!refs) return null;
  const score = {BTC: 0, ETH: 0, SOL: 0}; const parts = []; let hasSignal = false;
  const g = domData?.global, lr = domData?.liveRatios;
  const pairs = [['ETHBTC', 'ETH/BTC', 'ETH', 'BTC'], ['SOLBTC', 'SOL/BTC', 'SOL', 'BTC'], ['SOLETH', 'SOL/ETH', 'SOL', 'ETH']];
  for (const [key, label, base, quote] of pairs) {
    const ref = refs[key], px = lr?.[key]?.price;
    if (!ref || !finO(px)) continue;
    const c1 = finO(ref.ref1h) && ref.ref1h > 0 ? (px / ref.ref1h - 1) * 100 : null;
    const c4 = finO(ref.ref4h) && ref.ref4h > 0 ? (px / ref.ref4h - 1) * 100 : null;
    if (c1 != null) { const pts = clampO(c1 / 1.2, -1, 1) * 26; score[base] += pts; score[quote] -= pts; hasSignal = true; parts.push(`${label} 1H ${c1 >= 0 ? '+' : ''}${c1.toFixed(2)}%`); }
    if (c4 != null) { const pts = clampO(c4 / 2.5, -1, 1) * 14; score[base] += pts; score[quote] -= pts; hasSignal = true; }
  }
  if (refs['BTC.D'] && g && finO(g.btcDomPct)) {
    const r = refs['BTC.D'];
    const d1 = finO(r.ref1h) ? Number(g.btcDomPct) - r.ref1h : null;
    const d4 = finO(r.ref4h) ? Number(g.btcDomPct) - r.ref4h : null;
    if (d1 != null) { const pts = clampO(d1 / 0.4, -1, 1) * 22; score.BTC += pts; score.ETH -= pts / 2; score.SOL -= pts / 2; hasSignal = true; parts.unshift(`BTC.D 1H ${d1 >= 0 ? '+' : ''}${d1.toFixed(2)}%p`); }
    if (d4 != null) { const pts = clampO(d4 / 0.8, -1, 1) * 12; score.BTC += pts; score.ETH -= pts / 2; score.SOL -= pts / 2; hasSignal = true; }
  }
  if (!hasSignal) return null;
  const ranking = ['BTC', 'ETH', 'SOL'].map(coin => ({coin, score: +score[coin].toFixed(1)})).sort((a, b) => b.score - a.score);
  const top = ranking[0], second = ranking[1], gap = +(top.score - second.score).toFixed(1), clear = gap >= 6;
  return {best: top.coin, clear, gap, labelKo: clear ? `실시간 ${top.coin} 강세` : `실시간 ${top.coin}·${second.coin} 경합`, summaryKo: parts.join(' · '), ranking};
}
function originalCards({dominance = null, ratios = []} = {}) {
  const meta = {ETHBTC: ['ETH', 'BTC'], SOLBTC: ['SOL', 'BTC'], SOLETH: ['SOL', 'ETH']};
  const ok = ratios.filter(c => c && c.ok && c.kind === 'RATIO');
  if (!ok.length) return null;
  const score = {BTC: 0, ETH: 0, SOL: 0}; const parts = []; let hasSignal = false;
  const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  for (const c of ok) {
    const m = meta[c.key]; if (!m) continue; const [base, quote] = m;
    const c1 = num(c.change1hPct), c4 = num(c.change4hPct);
    if (c1 != null) { const pts = clampO(c1 / 1.2, -1, 1) * 26; score[base] += pts; score[quote] -= pts; hasSignal = true; }
    if (c4 != null) { const pts = clampO(c4 / 2.5, -1, 1) * 14; score[base] += pts; score[quote] -= pts; hasSignal = true; }
    if (c1 != null) parts.push(`${c.label} 1H ${c1 >= 0 ? '+' : ''}${c1.toFixed(2)}%`);
  }
  const d1 = num(dominance?.change1hPoint), d4 = num(dominance?.change4hPoint);
  if (d1 != null) { const pts = clampO(d1 / 0.4, -1, 1) * 22; score.BTC += pts; score.ETH -= pts / 2; score.SOL -= pts / 2; hasSignal = true; parts.unshift(`BTC.D 1H ${d1 >= 0 ? '+' : ''}${d1.toFixed(2)}%p`); }
  if (d4 != null) { const pts = clampO(d4 / 0.8, -1, 1) * 12; score.BTC += pts; score.ETH -= pts / 2; score.SOL -= pts / 2; hasSignal = true; }
  if (!hasSignal) return null;
  const ranking = ['BTC', 'ETH', 'SOL'].map(coin => ({coin, score: +score[coin].toFixed(1)})).sort((a, b) => b.score - a.score);
  const top = ranking[0], second = ranking[1], gap = +(top.score - second.score).toFixed(1), clear = gap >= 6;
  return {best: top.coin, clear, gap, labelKo: clear ? `실시간 ${top.coin} 강세` : `실시간 ${top.coin}·${second.coin} 경합`, summaryKo: parts.join(' · '), ranking};
}
const pageFields = o => o && {best: o.best, clear: o.clear, gap: o.gap, labelKo: o.labelKo, summaryKo: o.summaryKo, ranking: o.ranking};

// Deterministic pseudo-random (no Math.random in tests).
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

// ---- fake data ----
const PX = {ETHBTC: 0.03, SOLBTC: 0.0015, SOLETH: 0.05};
const DOM = 58;
/**
 * Report + live inputs for given 1H / 4H moves: eth / sol = [1H %, 4H %] vs BTC, dom = [1H %p, 4H %p] of BTC.D (null =
 * no BTC.D). Live prices fixed; refs chosen so the page's computation gives exactly these changes.
 */
function scenario(now, {eth = [0, 0], sol = [0, 0], dom = [0, 0]} = {}) {
  const ref = (p, c) => p / (1 + c / 100);
  const soleth = i => ((1 + sol[i] / 100) / (1 + eth[i] / 100) - 1) * 100;
  const card = (key, label, c1, c4) => ({key, label, kind: 'RATIO', ok: true, stale: false, price: PX[key], ref1h: ref(PX[key], c1), ref4h: ref(PX[key], c4), priceAt: now});
  const cards = [
    dom ? {key: 'BTC.D', kind: 'DOMINANCE', ok: true, price: DOM, ref1h: DOM - dom[0], ref4h: DOM - dom[1]} : {key: 'BTC.D', kind: 'DOMINANCE', ok: false},
    card('ETHBTC', 'ETH/BTC', eth[0], eth[1]), card('SOLBTC', 'SOL/BTC', sol[0], sol[1]), card('SOLETH', 'SOL/ETH', soleth(0), soleth(1)),
  ];
  const report = {ok: true, updatedAt: now, cards};
  const live = {global: {btcDomPct: DOM}, liveRatios: {ETHBTC: {price: PX.ETHBTC}, SOLBTC: {price: PX.SOLBTC}, SOLETH: {price: PX.SOLETH}}, pricesAt: now - 2000};
  return {report, live};
}
const ETH_LEAD = {eth: [0.6, 0.2], sol: [0.1, 0.1], dom: [0, 0]};
const SOL_LEAD = {eth: [0.1, 0.2], sol: [0.6, 0.1], dom: [0, 0]};

function monitor(extra = {}, {dir = null, sent = []} = {}) {
  // Scenario tests keep the original 0.15%p · 3 min · 20 min thresholds; defaults are checked separately below.
  const config = {...parseLeadAlertConfig({}, {telegramConfigured: true}), minGapPct: 0.15, holdMs: 3 * MIN, cooldownMs: 20 * MIN, ...extra};
  const mon = new LeadAlertMonitor({directory: dir, config, sendText: async t => { sent.push(t); }});
  return {mon, sent};
}
/** Run checks every 30 s from `from` (inclusive) to `to` (exclusive) with scenario(now) = pick(now). */
async function run(mon, from, to, pick, step = 30_000) {
  let last = null;
  for (let now = from; now < to; now += step) {
    const s = scenario(now, pick(now));
    last = await mon.tick({now, force: true, peekReport: () => s.report, getLive: () => s.live});
  }
  return last;
}

test('shared #470 comparison: same values as the original page / server code, total = 1H part + 4H part', () => {
  const rand = rng(470);
  for (let i = 0; i < 400; i++) {
    const r = () => (rand() - 0.5) * 6; // -3 % .. +3 %
    const refs = {
      ETHBTC: {ref1h: PX.ETHBTC * (1 + r() / 100), ref4h: PX.ETHBTC * (1 + r() / 100)},
      SOLBTC: {ref1h: PX.SOLBTC * (1 + r() / 100), ref4h: PX.SOLBTC * (1 + r() / 100)},
      SOLETH: {ref1h: PX.SOLETH * (1 + r() / 100), ref4h: PX.SOLETH * (1 + r() / 100)},
      ...(i % 5 ? {'BTC.D': {ref1h: DOM + r() / 3, ref4h: i % 7 ? DOM + r() / 2 : null}} : {}),
    };
    if (i % 11 === 0) delete refs.SOLETH;
    const domData = {global: {btcDomPct: DOM}, liveRatios: {ETHBTC: {price: PX.ETHBTC}, SOLBTC: {price: PX.SOLBTC}, SOLETH: {price: PX.SOLETH}}};
    const mine = computeLiveLeaderFromRefs(refs, domData);
    assert.deepEqual(pageFields(mine), originalBrowser(refs, domData), `browser path #${i}`);
    for (const coin of ['BTC', 'ETH', 'SOL']) {
      const total = mine.ranking.find(x => x.coin === coin).score;
      const parts = ['1h', '4h'].map(tf => mine.tf[tf]?.ranking.find(x => x.coin === coin).score ?? 0);
      assert.ok(Math.abs(total - parts[0] - parts[1]) <= 0.11, `total = 1H + 4H #${i} ${coin}`);
    }
    const c = v => +(v).toFixed(4);
    const cards = [
      {key: 'ETHBTC', label: 'ETH/BTC', kind: 'RATIO', ok: true, change1hPct: c(r()), change4hPct: i % 3 ? c(r()) : null},
      {key: 'SOLBTC', label: 'SOL/BTC', kind: 'RATIO', ok: i % 13 !== 0, change1hPct: c(r()), change4hPct: c(r())},
      {key: 'SOLETH', label: 'SOL/ETH', kind: 'RATIO', ok: true, change1hPct: c(r()), change4hPct: c(r())},
    ];
    const dominance = i % 4 ? {change1hPoint: c(r() / 3), change4hPoint: c(r() / 2)} : null;
    assert.deepEqual(pageFields(buildLiveMomentumLeader({dominance, ratios: cards})), originalCards({dominance, ratios: cards}), `card path #${i}`);
    assert.deepEqual(pageFields(liveLeaderFromCards({dominance, ratios: cards})), originalCards({dominance, ratios: cards}));
  }
  assert.equal(computeLiveLeaderFromRefs(null, {}), null);
  assert.equal(buildLiveMomentumLeader({ratios: []}), null);
  // Gap units: 1 %p of relative performance = 65 points (1H) / 16.8 points (4H); 0.15 %p -> 9.75 / 2.52.
  assert.equal(LIVE_LEADER_PTS_PER_PCT['1h'], 65);
  assert.ok(Math.abs(LIVE_LEADER_PTS_PER_PCT['4h'] - 16.8) < 1e-9);
  assert.equal(minGapPoints(0.15, '1h'), 9.75);
  assert.equal(minGapPoints(0.15, '4h'), 2.52);
  // ETH beating SOL and BTC by 0.15 % in 1H (unclamped) gives a 9.75-point gap.
  const s = scenario(T0, {eth: [0.3, 0], sol: [0.15, 0], dom: null});
  const L = computeLiveLeaderFromRefs(refsFromMarketRatios(s.report), s.live);
  assert.equal(L.tf['1h'].best, 'ETH');
  assert.ok(Math.abs(L.tf['1h'].gap - 9.7) <= 0.15, String(L.tf['1h'].gap));
});

test('page and alert use the same value: patchLiveRatiosDOM shows the leader the monitor ranks', async () => {
  const s = scenario(T0, {eth: [-0.4, -0.3], sol: [-0.5, -0.2], dom: [0.2, 0.3]});
  const {mon} = monitor();
  const res = await mon.tick({now: T0, force: true, peekReport: () => s.report, getLive: () => s.live});
  assert.equal(res.ran, true);
  const liveNode = {attrs: {}, innerHTML: '', setAttribute(k, v) { this.attrs[k] = v; }};
  const host = {querySelector: sel => (sel === '[data-mr-live-leader]' ? liveNode : null)};
  patchLiveRatiosDOM(host, {updatedAt: T0, global: s.live.global, liveRatios: s.live.liveRatios}, refsFromMarketRatios(s.report));
  assert.equal(liveNode.attrs['data-mr-live-leader'], res.leader.best);
  assert.equal(res.leader.best, 'BTC');
  for (const r of res.leader.ranking) assert.match(liveNode.innerHTML, new RegExp(`위 <b>${r.coin}</b>`));
  const st = mon.status(T0);
  assert.deepEqual(st.current['1h'].ranking, res.leader.tf['1h'].ranking);
  assert.deepEqual(st.current['4h'].ranking, res.leader.tf['4h'].ranking);
  // Server card (closed-card changes) with the same changes ranks the same.
  const cards = s.report.cards.filter(c => c.kind === 'RATIO').map(c => ({...c, change1hPct: (c.price / c.ref1h - 1) * 100, change4hPct: (c.price / c.ref4h - 1) * 100}));
  const rep = buildMarketRatiosReport({dominance: {key: 'BTC.D', kind: 'DOMINANCE', ok: true, change1hPoint: 0.2, change4hPoint: 0.3}, ratios: cards, now: T0});
  assert.deepEqual(rep.leader.live.ranking, res.leader.ranking);
  assert.deepEqual(rep.leader.live.tf['1h'].ranking, res.leader.tf['1h'].ranking);
});

test('config: defaults, env overrides (clamped), LEAD_ALERTS=off, no CVD bot', () => {
  const d = parseLeadAlertConfig({}, {telegramConfigured: true});
  assert.equal(d.enabled, true); assert.equal(d.reason, 'ON');
  assert.deepEqual(d.tfs, ['1h', '4h']); assert.equal(d.minGapPct, 0.5); assert.equal(d.holdMs, 10 * MIN);
  assert.equal(d.cooldownMs, 60 * MIN); assert.equal(d.maxPerDay, 12); assert.equal(d.checkMs, 30_000);
  assert.equal(parseLeadAlertConfig({LEAD_ALERTS: 'off'}, {telegramConfigured: true}).enabled, false);
  assert.equal(parseLeadAlertConfig({LEAD_ALERTS: 'off'}, {telegramConfigured: true}).reason, 'OFF');
  assert.equal(parseLeadAlertConfig({}, {telegramConfigured: false}).reason, 'NO_CVD_TELEGRAM');
  const e = parseLeadAlertConfig({LEAD_ALERT_MIN_GAP: '0.3', LEAD_ALERT_HOLD_MIN: '5', LEAD_ALERT_COOLDOWN_MIN: '1', LEAD_ALERT_MAX_PER_DAY: '999', LEAD_ALERT_TFS: '4H', LEAD_ALERT_INTERVAL_SEC: '5'}, {telegramConfigured: true});
  assert.equal(e.minGapPct, 0.3); assert.equal(e.holdMs, 5 * MIN); assert.equal(e.cooldownMs, 5 * MIN, 'cooldown floor 5 min');
  assert.equal(e.maxPerDay, 48); assert.deepEqual(e.tfs, ['4h']); assert.equal(e.checkMs, 30_000);
  assert.equal(parseLeadAlertConfig({LEAD_ALERT_MIN_GAP: '0'}, {telegramConfigured: true}).minGapPct, 0.05, 'gap floor');
  assert.deepEqual(parseLeadTfs('4h, 1h'), ['1h', '4h']);
  assert.equal(parseLeadTfs('1d'), null); assert.equal(parseLeadTfs(''), null);
  assert.deepEqual(parseLeadAlertConfig({LEAD_ALERT_TFS: '15m'}, {telegramConfigured: true}).tfs, ['1h', '4h']);
  assert.doesNotMatch(JSON.stringify(d), /token|chat/i);
});

test('refsUsable: report of this hour only (1H reference = this hour open), not stale, all pairs', () => {
  const now = T0;
  const {report} = scenario(now - 2 * MIN, ETH_LEAD);
  assert.equal(refsUsable(report, now), true);
  const hourStart = Math.floor(now / HOUR) * HOUR;
  const prevHour = {...report, cards: report.cards.map(c => (c.kind === 'RATIO' ? {...c, priceAt: hourStart - 1} : c))};
  assert.equal(refsUsable(prevHour, now), false, 'rows of the previous hour');
  assert.equal(refsUsable({...report, updatedAt: now - 16 * MIN}, now), false, 'too old');
  assert.equal(refsUsable({...report, cards: report.cards.map(c => (c.key === 'SOLETH' ? {...c, stale: true} : c))}, now), false);
  assert.equal(refsUsable({...report, cards: report.cards.filter(c => c.key !== 'SOLBTC')}, now), false);
  assert.equal(refsUsable(null, now), false);
});

test('baseline is silent; a #1 change is sent once after gap + 3 min hold; same #1 never repeats', async () => {
  const {mon, sent} = monitor({tfs: ['1h']});
  // First 4 minutes: ETH leads -> baseline after 3 min, no message.
  await run(mon, T0, T0 + 4 * MIN, () => ETH_LEAD);
  assert.equal(sent.length, 0);
  assert.equal(mon.status(T0 + 4 * MIN).leaders['1h'].coin, 'ETH');
  // SOL takes over: no message before 3 min, one message at 3 min.
  const t1 = T0 + 4 * MIN;
  await run(mon, t1, t1 + 2.5 * MIN, () => SOL_LEAD);
  assert.equal(sent.length, 0, 'not before the hold');
  await run(mon, t1 + 2.5 * MIN, t1 + 3.5 * MIN, () => SOL_LEAD);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /⚡ <b>주도권 변경<\/b> · 12\/05 17:1\d KST/);
  assert.match(sent[0], /<b>1H: SOL 우세<\/b> \(ETH → SOL · 3분 유지\)/);
  assert.match(sent[0], /SOL \+\d+\.\d › ETH .* › BTC −\d+\.\d · BTC 대비 ETH \+0\.10% · SOL \+0\.60% · BTC\.D ±0\.00%p/);
  assert.match(sent[0], /매매 신호 아님/);
  assert.doesNotMatch(sent[0], /\n4H:/, 'only the configured timeframe');
  // SOL stays #1 for an hour: nothing more.
  await run(mon, t1 + 3.5 * MIN, t1 + 63.5 * MIN, () => SOL_LEAD);
  assert.equal(sent.length, 1);
  const st = mon.status(t1 + 64 * MIN);
  assert.equal(st.leaders['1h'].coin, 'SOL'); assert.equal(st.alertsToday, 1);
  assert.equal(st.recent[0].summaryKo, '1H ETH→SOL'); assert.equal(st.recent[0].sent, true);
});

test('flicker is ignored: alternating #1, a gap under the minimum, or a lead shorter than the hold', async () => {
  const {mon, sent} = monitor({tfs: ['1h']});
  await run(mon, T0, T0 + 4 * MIN, () => ETH_LEAD); // baseline ETH
  const t1 = T0 + 4 * MIN;
  // 1) SOL / ETH alternate every minute for 30 min.
  await run(mon, t1, t1 + 30 * MIN, now => (Math.floor((now - t1) / MIN) % 2 ? ETH_LEAD : SOL_LEAD));
  // 2) SOL #1 for 30 min but only 0.05 %p ahead (gap ~3 points < 9.75).
  await run(mon, t1 + 30 * MIN, t1 + 60 * MIN, () => ({eth: [0.3, 0.2], sol: [0.35, 0.1], dom: [0, 0]}));
  // 3) SOL clearly #1 for 2.5 min, then ETH again, repeated.
  await run(mon, t1 + 60 * MIN, t1 + 90 * MIN, now => (((now - t1 - 60 * MIN) % (5 * MIN)) < 2.5 * MIN ? SOL_LEAD : ETH_LEAD));
  assert.equal(sent.length, 0, sent.join('\n'));
  assert.equal(mon.status(t1 + 90 * MIN).leaders['1h'].coin, 'ETH');
  // One missed check (stale prices) restarts the hold.
  const t2 = t1 + 90 * MIN;
  await run(mon, t2, t2 + 2 * MIN, () => SOL_LEAD);
  const s = scenario(t2 + 2 * MIN, SOL_LEAD);
  await mon.tick({now: t2 + 2 * MIN, force: true, peekReport: () => s.report, getLive: () => ({...s.live, pricesAt: t2 - 10 * MIN})});
  assert.equal(mon.status(t2 + 2 * MIN).lastSkip, 'PRICES_STALE');
  await run(mon, t2 + 2.5 * MIN, t2 + 5 * MIN, () => SOL_LEAD);
  assert.equal(sent.length, 0, 'hold restarted after the missed check');
  await run(mon, t2 + 5 * MIN, t2 + 6 * MIN, () => SOL_LEAD);
  assert.equal(sent.length, 1);
});

test('1H and 4H are judged separately; both on the same coin are highlighted', async () => {
  const {mon, sent} = monitor();
  // Baseline: 1H ETH, 4H SOL.
  const base = {eth: [0.6, 0.1], sol: [0.1, 0.8], dom: [0, 0]};
  await run(mon, T0, T0 + 4 * MIN, () => base);
  assert.equal(sent.length, 0);
  let st = mon.status(T0 + 4 * MIN);
  assert.equal(st.leaders['1h'].coin, 'ETH'); assert.equal(st.leaders['4h'].coin, 'SOL');
  // 1H flips to SOL, 4H unchanged -> one message: 1H change, 4H 유지, and "1H·4H 모두 SOL 우세".
  const t1 = T0 + 4 * MIN;
  await run(mon, t1, t1 + 3.5 * MIN, () => ({eth: [0.1, 0.1], sol: [0.6, 0.8], dom: [0, 0]}));
  assert.equal(sent.length, 1);
  assert.match(sent[0], /🔥 <b>1H·4H 모두 SOL 우세<\/b>/);
  assert.match(sent[0], /<b>1H: SOL 우세<\/b> \(ETH → SOL/);
  assert.match(sent[0], /\n4H: SOL 우세 유지\n/);
  assert.match(sent[0], /BTC 대비 ETH \+0\.10% · SOL \+0\.80%/, '4H detail uses 4H changes');
  // 4H flips to BTC (BTC.D 4H up, alts down over 4H) while 1H stays SOL -> one 4H message, no highlight.
  const t2 = t1 + 3.5 * MIN;
  await run(mon, t2, t2 + 3.5 * MIN, () => ({eth: [0.1, -0.6], sol: [0.6, -0.5], dom: [0, 0.5]}));
  assert.equal(sent.length, 2);
  assert.match(sent[1], /\n1H: SOL 우세 유지\n/);
  assert.match(sent[1], /<b>4H: BTC 우세<\/b> \(SOL → BTC/);
  assert.doesNotMatch(sent[1], /모두/);
  st = mon.status(t2 + 4 * MIN);
  assert.equal(st.leaders['1h'].coin, 'SOL'); assert.equal(st.leaders['4h'].coin, 'BTC');
  assert.equal(st.recent[0].summaryKo, '1H SOL 유지 · 4H SOL→BTC');
});

test('cooldown 20 min per timeframe and the daily cap', async () => {
  const {mon, sent} = monitor({tfs: ['1h'], maxPerDay: 2});
  await run(mon, T0, T0 + 4 * MIN, () => ETH_LEAD);
  let t = T0 + 4 * MIN;
  await run(mon, t, t + 4 * MIN, () => SOL_LEAD); // ETH -> SOL sent
  assert.equal(sent.length, 1);
  t += 4 * MIN;
  // Back to ETH 4 min later: within the 20 min cooldown -> held back, sent once the cooldown ends (ETH still #1).
  await run(mon, t, t + 10 * MIN, () => ETH_LEAD);
  assert.equal(sent.length, 1);
  assert.equal(mon.status(t + 10 * MIN).lastSkip, 'COOLDOWN 1H');
  const firstAt = mon.status(t).leaders['1h'].lastAlertAt;
  await run(mon, t + 10 * MIN, t + 20 * MIN, () => ETH_LEAD);
  assert.equal(sent.length, 2);
  assert.ok(mon.status(t + 20 * MIN).leaders['1h'].lastAlertAt - firstAt >= 20 * MIN);
  assert.match(sent[1], /\(SOL → ETH/);
  // Third change the same KST day: over the cap of 2 -> recorded, not sent, leader taken (no later repeat).
  t += 40 * MIN;
  await run(mon, t, t + 4 * MIN, () => SOL_LEAD);
  assert.equal(sent.length, 2);
  const st = mon.status(t + 4 * MIN);
  assert.equal(st.recent[0].skipped, 'DAILY_CAP'); assert.equal(st.recent[0].sent, false);
  assert.equal(st.leaders['1h'].coin, 'SOL'); assert.equal(st.alertsToday, 2);
  await run(mon, t + 4 * MIN, t + 30 * MIN, () => SOL_LEAD);
  assert.equal(mon.status(t + 30 * MIN).recent.length, 3, 'no repeated cap record');
  // Next KST day (00:00 KST = 15:00 UTC) the count starts again.
  const next = Date.UTC(2026, 11, 5, 15, 1, 0);
  await run(mon, next, next + 4 * MIN, () => ETH_LEAD);
  assert.equal(sent.length, 3);
  assert.equal(mon.status(next + 4 * MIN).alertsToday, 1);
});

test('restart keeps announced leaders, cooldown and daily count (no repeat); state file has no secrets', async () => {
  const dir = tmpDir();
  try {
    const a = monitor({tfs: ['1h', '4h']}, {dir});
    await run(a.mon, T0, T0 + 4 * MIN, () => ETH_LEAD);
    let t = T0 + 4 * MIN;
    await run(a.mon, t, t + 4 * MIN, () => SOL_LEAD);
    assert.equal(a.sent.length, 1);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, LEAD_ALERT_FILE), 'utf8'));
    assert.equal(saved.tf['1h'].leader, 'SOL'); assert.equal(saved.daily.count, 1);
    assert.doesNotMatch(JSON.stringify(saved), /token|chat_id|bot\d/i);
    // Restart: same SOL #1 -> nothing; ETH back within the cooldown -> held back.
    t += 4 * MIN;
    const b = monitor({tfs: ['1h', '4h']}, {dir});
    assert.equal(b.mon.status(t).leaders['1h'].coin, 'SOL');
    assert.equal(b.mon.status(t).alertsToday, 1);
    await run(b.mon, t, t + 10 * MIN, () => SOL_LEAD);
    await run(b.mon, t + 10 * MIN, t + 14 * MIN, () => ETH_LEAD);
    assert.equal(b.sent.length, 0);
    assert.equal(b.mon.status(t + 14 * MIN).lastSkip, 'COOLDOWN 1H');
    // A broken state file starts empty (logged), never throws.
    fs.writeFileSync(path.join(dir, LEAD_ALERT_FILE), '{broken');
    const c = monitor({}, {dir});
    assert.equal(c.mon.status(t).leaders['1h'].coin, null);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('disabled (LEAD_ALERTS=off / no CVD bot): no read, no message, no file', async () => {
  for (const env of [{LEAD_ALERTS: 'off'}, {}]) {
    const dir = tmpDir();
    try {
      const sent = [];
      const config = parseLeadAlertConfig(env, {telegramConfigured: !('LEAD_ALERTS' in env) ? false : true});
      const mon = new LeadAlertMonitor({directory: dir, config, sendText: async t => { sent.push(t); }});
      let reads = 0;
      for (let now = T0; now < T0 + 30 * MIN; now += 30_000) {
        const s = scenario(now, now < T0 + 10 * MIN ? ETH_LEAD : SOL_LEAD);
        const r = await mon.tick({now, force: true, peekReport: () => { reads++; return s.report; }, fetchReport: async () => { reads++; return s.report; }, getLive: () => s.live});
        assert.equal(r.ran, false);
      }
      assert.equal(reads, 0); assert.equal(sent.length, 0);
      assert.equal(fs.existsSync(path.join(dir, LEAD_ALERT_FILE)), false);
      assert.equal(mon.status(T0).enabled, false);
      assert.match(leadAlertLineHTML(mon.status(T0)), /텔레그램 주도권 알림 꺼짐/);
    } finally { fs.rmSync(dir, {recursive: true, force: true}); }
  }
});

test('stale references are re-read at most once a minute, not while the spot budget is half used; send failure logged', async () => {
  const {mon} = monitor({tfs: ['1h']});
  const now = T0;
  const old = scenario(now - 20 * MIN, ETH_LEAD).report; // too old
  const fresh = scenario(now, ETH_LEAD);
  let fetches = 0;
  const busyBudget = {snapshot: () => ({maxWeightPerMinute: 300, usedWeight: 200, cooldownUntil: 0})};
  let r = await mon.tick({now, force: true, budget: busyBudget, peekReport: () => old, fetchReport: async () => { fetches++; return fresh.report; }, getLive: () => fresh.live});
  assert.equal(r.ran, false); assert.equal(fetches, 0); assert.equal(mon.status(now).lastSkip, 'PUBLIC_READ_BUDGET');
  const okBudget = {snapshot: () => ({maxWeightPerMinute: 300, usedWeight: 10, cooldownUntil: 0})};
  r = await mon.tick({now: now + 30_000, force: true, budget: okBudget, peekReport: () => old, fetchReport: async () => { fetches++; return fresh.report; }, getLive: () => fresh.live});
  assert.equal(r.ran, true); assert.equal(fetches, 1);
  r = await mon.tick({now: now + 45_000, force: true, budget: okBudget, peekReport: () => old, fetchReport: async () => { fetches++; return old; }, getLive: () => fresh.live});
  assert.equal(fetches, 1, 'once a minute at most');
  // Telegram failure: recorded as not sent, leader still taken (no retry storm).
  const sent = [];
  const logs = [];
  const m2 = new LeadAlertMonitor({config: {...parseLeadAlertConfig({}, {telegramConfigured: true}), minGapPct: 0.15, holdMs: 3 * MIN, cooldownMs: 20 * MIN, tfs: ['1h']}, sendText: async () => { throw Error('HTTP 502'); }, log: (...a) => logs.push(a.join(' '))});
  await run(m2, T0, T0 + 4 * MIN, () => ETH_LEAD);
  await run(m2, T0 + 4 * MIN, T0 + 8 * MIN, () => SOL_LEAD);
  await run(m2, T0 + 8 * MIN, T0 + 20 * MIN, () => SOL_LEAD);
  const st = m2.status(T0 + 20 * MIN);
  assert.equal(st.recent.length, 1); assert.equal(st.recent[0].sent, false); assert.equal(st.leaders['1h'].coin, 'SOL');
  assert.ok(logs.some(l => /telegram send failed/.test(l)));
  assert.equal(sent.length, 0);
});

test('message format and screen line', () => {
  const s = scenario(T0, {eth: [0.9, 0.3], sol: [0.5, 1.2], dom: [-0.05, 0.1]});
  const leader = computeLiveLeaderFromRefs(refsFromMarketRatios(s.report), s.live);
  const msg = formatLeadMessage({changes: [{tf: '1h', from: 'SOL', to: 'ETH', heldMin: 3}], leaders: {'1h': 'ETH', '4h': 'SOL'}, leader, now: Date.UTC(2026, 11, 5, 8, 32)});
  assert.equal(msg.split('\n')[0], '⚡ <b>주도권 변경</b> · 12/05 17:32 KST');
  assert.match(msg, /<b>1H: ETH 우세<\/b> \(SOL → ETH · 3분 유지\)\n  점수 ETH \+[\d.]+ › SOL [+−][\d.]+ › BTC −[\d.]+ · BTC 대비 ETH \+0\.90% · SOL \+0\.50% · BTC\.D −0\.05%p/);
  assert.match(msg, /\n4H: SOL 우세 유지\n  점수 SOL /);
  assert.match(msg, /매매 신호 아님<\/i>$/);
  const html = leadAlertLineHTML({enabled: true, tfs: ['1h', '4h'], minGapPct: 0.15, holdMin: 3, leaders: {'1h': {coin: 'ETH'}, '4h': {coin: 'SOL'}}, recent: [{at: Date.UTC(2026, 11, 5, 8, 32), summaryKo: '1H SOL→ETH · 4H SOL 유지', sent: true}]});
  assert.match(html, /data-mr-leadalert="on"/);
  assert.match(html, /텔레그램 주도권 알림 켜짐 <small>\(CVD 채널 · 차이 0\.15%p·3분 유지\)<\/small> · 확정 1위 1H ETH · 4H SOL · 최근 12\. 05\. 17:32 1H SOL→ETH · 4H SOL 유지|최근 .*1H SOL→ETH/);
  const page = renderMarketRatiosHTML({updatedAt: T0, cards: s.report.cards.filter(c => c.ok).map(c => ({...c, trends: {}, supports: [], resistances: [], spark: []})), leadAlerts: {enabled: false, reason: 'OFF'}});
  assert.match(page, /주도권 알림 꺼짐 <small>\(LEAD_ALERTS=off\)/);
});

test('server wiring: CVD channel, budget, report/API exposure, updater allow list; no trading imports', () => {
  const server = fs.readFileSync(path.join(root, 'server.mjs'), 'utf8');
  assert.match(server, /import \{LeadAlertMonitor,parseLeadAlertConfig\} from '\.\/lead_alerts\.mjs'/);
  assert.match(server, /new LeadAlertMonitor\(\{directory:storage\.dir,config:leadCfg,sendText:sendCvdTelegram/);
  assert.match(server, /leadAlertMonitor\.tick\(\{budget:spotReadBudget,peekReport:\(\)=>marketRatiosLast,fetchReport:\(\)=>marketRatiosReport\(\),getLive:\(\)=>leadLiveInputs\(\)\}\)/);
  assert.match(server, /pathname==='\/api\/lead-alerts'/);
  assert.match(server, /report\.leadAlerts=/);
  assert.match(fs.readFileSync(path.join(root, 'updater.mjs'), 'utf8'), /'lead_alerts\.mjs'/);
  const mod = fs.readFileSync(path.join(root, 'lead_alerts.mjs'), 'utf8');
  const imports = [...mod.matchAll(/from '([^']+)'/g)].map(m => m[1]);
  assert.deepEqual(imports.sort(), ['./persistence.mjs', './public/live_leader.js', 'node:fs', 'node:path']);
  assert.doesNotMatch(mod, /\b(fetch|placeOrder|createOrder|signedRequest)\(/);
  const shared = fs.readFileSync(path.join(root, 'public/live_leader.js'), 'utf8');
  assert.doesNotMatch(shared, /\bimport\b|\bfetch\(/);
  assert.equal(LEAD_ALERT_DEFAULTS.checkMs, 30_000);
});
