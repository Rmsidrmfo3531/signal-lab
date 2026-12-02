// 청산 근접 알림 (liq_alerts.mjs, user 2026-12-02 10:25 KST): fake distributions and a fake Telegram sender only.
// No exchange access, no order path; state files go to a fresh temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  LIQ_ALERT_DEFAULTS,
  LiqAlertMonitor,
  formatLiqAlertMessage,
  liqAlertFmtPrice,
  liqAlertFmtUsd,
  liqDistributionFor,
  parseLiqAlertConfig,
} from '../liq_alerts.mjs';
import { liqAlertLineHTML } from '../public/liq_dist_ui.js';
import { orderflowLiqHeatmapCardHTML } from '../public/orderflow_ui.js';

const MIN = 60_000;
const H = 3_600_000;
const T0 = Date.parse('2026-12-02T01:00:00Z');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'liq-alerts-test-'));

/**
 * A distribution shaped like buildLiquidationDistribution's: 25 bands per side around `mark` (step 0.2 %), each band a
 * small filler amount, plus clusters {price, usd} added to the band holding their price.
 */
function dist(mark, clusters = [], { filler = 20_000, step = 0.002 } = {}) {
  const bins = [];
  for (let i = 24; i >= 0; i--) bins.push({ side: 'LONG_LIQ', priceLow: mark * (1 - (i + 1) * step), priceHigh: mark * (1 - i * step), price: mark * (1 - (i + 0.5) * step), longUsd: filler, shortUsd: 0 });
  for (let i = 0; i < 25; i++) bins.push({ side: 'SHORT_LIQ', priceLow: mark * (1 + i * step), priceHigh: mark * (1 + (i + 1) * step), price: mark * (1 + (i + 0.5) * step), longUsd: 0, shortUsd: filler });
  for (const c of clusters) {
    const b = bins.find(x => c.price >= x.priceLow && c.price < x.priceHigh);
    if (!b) continue;
    b.price = c.price; // the band's centre at the cluster (keeps the test's prices exact)
    if (b.side === 'LONG_LIQ') b.longUsd += c.usd; else b.shortUsd += c.usd;
  }
  for (const b of bins) b.distPct = Math.round(((b.price - mark) / mark) * 10000) / 100;
  return {
    isEstimated: true,
    markPrice: mark,
    bins,
    empty: false,
    totals: { longUsd: bins.reduce((s, b) => s + b.longUsd, 0), shortUsd: bins.reduce((s, b) => s + b.shortUsd, 0) },
  };
}

function rig({ config = {}, directory = null } = {}) {
  const sent = [];
  let now = T0;
  const mon = new LiqAlertMonitor({
    directory,
    config: { ...parseLiqAlertConfig({}, { telegramConfigured: true }), ...config },
    sendText: async text => { sent.push(text); },
    now: () => now,
  });
  const marks = {}; // symbol -> { mark, clusters }
  const fetchDistribution = async sym => {
    const m = marks[sym];
    if (!m) throw new Error('NO_FAKE_DATA');
    if (m.fail) throw new Error('ORDERFLOW_UNAVAILABLE');
    return dist(m.mark, m.clusters);
  };
  const round = async ({ held = [], advance = 2 * MIN } = {}) => {
    now += advance;
    return mon.checkOnce({ heldPositions: held, fetchDistribution, now });
  };
  return { mon, sent, marks, round, setNow: t => { now = t; }, getNow: () => now };
}

const BTC_SHORT_CLUSTER = { price: 102, usd: 4_000_000 };
const BTC_LONG_CLUSTER = { price: 98, usd: 3_000_000 };

test('config: CVD Telegram missing → off quietly; LIQ_ALERTS=off → off; ranges clamped; LIQ_ALERT_SYMBOLS replaces the base list', () => {
  const none = parseLiqAlertConfig({}, { telegramConfigured: false });
  assert.equal(none.enabled, false);
  assert.equal(none.reason, 'NO_CVD_TELEGRAM');
  const off = parseLiqAlertConfig({ LIQ_ALERTS: 'off' }, { telegramConfigured: true });
  assert.equal(off.enabled, false);
  assert.equal(off.reason, 'OFF');
  const on = parseLiqAlertConfig({}, { telegramConfigured: true });
  assert.equal(on.enabled, true);
  assert.deepEqual(on.symbols, ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);
  assert.equal(on.interval, '1h');
  assert.equal(on.proximityPct, 1);
  assert.equal(on.armPct, 1.5);
  assert.equal(on.rearmPct, 2);
  assert.equal(on.cooldownMs, 2 * H);
  assert.equal(on.topN, 3);
  assert.equal(on.minSharePct, 5);
  assert.equal(on.minUsd, 50_000);
  assert.equal(on.maxPerHour, 3);
  assert.equal(on.checkMs, 90_000);
  assert.equal(on.includeHeld, true);
  const custom = parseLiqAlertConfig({
    LIQ_ALERT_SYMBOLS: 'xrp, doge-usdt ,bad!', LIQ_ALERT_PROXIMITY_PCT: '50', LIQ_ALERT_REARM_PCT: '0.1', LIQ_ALERT_INTERVAL_SEC: '5',
    LIQ_ALERT_TOP_N: '9', LIQ_ALERT_TF: '4h', LIQ_ALERT_HELD: 'off', LIQ_ALERT_MAX_PER_HOUR: '0', LIQ_ALERT_COOLDOWN_MIN: '1',
  }, { telegramConfigured: true });
  assert.deepEqual(custom.symbols, ['XRPUSDT', 'DOGEUSDT']);
  assert.equal(custom.proximityPct, 3);
  assert.equal(custom.rearmPct, 3.5); // never inside the arm distance
  assert.equal(custom.checkMs, 60_000);
  assert.equal(custom.topN, 5);
  assert.equal(custom.interval, '4h');
  assert.equal(custom.includeHeld, false);
  assert.equal(custom.maxPerHour, 1);
  assert.equal(custom.cooldownMs, 15 * MIN);
  assert.equal(parseLiqAlertConfig({ LIQ_ALERT_TF: '5m' }, { telegramConfigured: true }).interval, '1h');
});

test('disabled monitor never reads market data', async () => {
  let calls = 0;
  const mon = new LiqAlertMonitor({ config: parseLiqAlertConfig({}, { telegramConfigured: false }) });
  const r = await mon.checkOnce({ fetchDistribution: async () => { calls++; return dist(100); } });
  assert.equal(r.ran, false);
  assert.equal(calls, 0);
  assert.equal(mon.status().enabled, false);
  assert.equal(mon.status().reason, 'NO_CVD_TELEGRAM');
});

test('approach: rising price within 1 % of the TOP short cluster sends one CVD message; the long side is not alerted', async () => {
  const r = rig({ config: { symbols: ['BTCUSDT'] } });
  // Mark 100: the short cluster at 102 is 2 % away (seen far → armed); a long cluster at 99.4 is already near (born near).
  r.marks.BTCUSDT = { mark: 100, clusters: [BTC_SHORT_CLUSTER, { price: 99.4, usd: 3_000_000 }] };
  assert.deepEqual((await r.round()).alerts, []);
  assert.equal(r.sent.length, 0, 'a cluster first seen inside the band never fires');
  r.marks.BTCUSDT.mark = 101.2; // 102 is now +0.79 %; 99.4 is 1.8 % below (price moving away from it)
  const res = await r.round();
  assert.equal(res.alerts.length, 1);
  assert.equal(res.alerts[0].side, 'SHORT_LIQ');
  assert.equal(res.alerts[0].rank, 1);
  assert.equal(r.sent.length, 1);
  const msg = r.sent[0];
  assert.match(msg, /🔥 <b>BTC 숏 청산 밀집 접근<\/b>/);
  assert.match(msg, /102 부근 \(\+0\.8%\) · 추정 \$4\.0M \(위쪽 1위\)/);
  assert.match(msg, /현재가 101\.2 · 1시간봉 추정치 \(실제 청산 아님\)/);
  assert.doesNotMatch(msg, /보유 중/);
  // Long side: falling toward the long cluster at 98 (seen 2 %+ away) → a long message with a negative distance.
  const l = rig({ config: { symbols: ['ETHUSDT'] } });
  l.marks.ETHUSDT = { mark: 100, clusters: [BTC_LONG_CLUSTER] };
  await l.round();
  l.marks.ETHUSDT.mark = 98.8;
  const lr = await l.round();
  assert.equal(lr.alerts.length, 1);
  assert.equal(lr.alerts[0].side, 'LONG_LIQ');
  assert.match(l.sent[0], /🧊 <b>ETH 롱 청산 밀집 접근<\/b>/);
  assert.match(l.sent[0], /98 부근 \(−0\.8%\) · 추정 \$3\.0M \(아래쪽 1위\)/);
});

test('a cluster that only follows the price (always ~0.9 % away) never fires', async () => {
  const r = rig({ config: { symbols: ['BTCUSDT'] } });
  let mark = 100;
  for (let i = 0; i < 30; i++) {
    mark *= 1.003; // trending up: the estimate keeps a fresh 100x cluster 0.9 % above every new price
    r.marks.BTCUSDT = { mark, clusters: [{ price: mark * 1.009, usd: 5_000_000 }, { price: mark * 0.991, usd: 5_000_000 }] };
    await r.round({ advance: 3 * MIN });
  }
  assert.equal(r.sent.length, 0);
});

test('dedup: same zone (within 0.5 %) once; again only after the price went 2 % away and came back, or after 2 hours', async () => {
  const r = rig({ config: { symbols: ['BTCUSDT'] } });
  r.marks.BTCUSDT = { mark: 100, clusters: [BTC_SHORT_CLUSTER] };
  await r.round();
  r.marks.BTCUSDT = { mark: 101.3, clusters: [BTC_SHORT_CLUSTER] };
  await r.round();
  assert.equal(r.sent.length, 1);
  // Bands shift a little (cluster now 102.3, +0.3 %) and the price wiggles inside the band: no repeat.
  for (const m of [101.5, 101.1, 101.6]) {
    r.marks.BTCUSDT = { mark: m, clusters: [{ price: 102.3, usd: 4_200_000 }] };
    await r.round();
  }
  assert.equal(r.sent.length, 1);
  // 1.7 % away is not enough to rearm (needs 2 %).
  r.marks.BTCUSDT = { mark: 100.3, clusters: [BTC_SHORT_CLUSTER] };
  await r.round();
  r.marks.BTCUSDT = { mark: 101.4, clusters: [BTC_SHORT_CLUSTER] };
  await r.round();
  assert.equal(r.sent.length, 1);
  // 2.5 % away → rearmed → coming back fires again.
  r.marks.BTCUSDT = { mark: 99.5, clusters: [BTC_SHORT_CLUSTER] };
  await r.round();
  r.marks.BTCUSDT = { mark: 101.3, clusters: [BTC_SHORT_CLUSTER] };
  await r.round();
  assert.equal(r.sent.length, 2);
  // Staying near: nothing until the 2-hour cooldown has passed, then one reminder.
  await r.round({ advance: 60 * MIN });
  await r.round({ advance: 55 * MIN });
  assert.equal(r.sent.length, 2);
  await r.round({ advance: 6 * MIN });
  assert.equal(r.sent.length, 3);
});

test('hourly cap per symbol; TOP N and minimum share / amount filters', async () => {
  const r = rig({ config: { symbols: ['BTCUSDT'], maxPerHour: 1 } });
  r.marks.BTCUSDT = { mark: 100, clusters: [BTC_SHORT_CLUSTER] };
  await r.round();
  r.marks.BTCUSDT.mark = 101.3;
  await r.round();
  r.marks.BTCUSDT.mark = 99.5; // rearm
  await r.round();
  r.marks.BTCUSDT.mark = 101.3; // would fire, but the hour already had one
  await r.round();
  assert.equal(r.sent.length, 1);
  assert.match(r.mon.status().lastSkip, /RATE_CAP BTCUSDT/);
  await r.round({ advance: 60 * MIN }); // the hour has passed: the pending approach is sent now
  assert.equal(r.sent.length, 2);

  // Small cluster (< 5 % of the side) or not in the side's TOP 3 → no alert even when approached.
  const s = rig({ config: { symbols: ['SOLUSDT'] } });
  const big = [{ price: 104, usd: 9_000_000 }, { price: 104.6, usd: 8_000_000 }, { price: 103.4, usd: 7_000_000 }];
  s.marks.SOLUSDT = { mark: 100, clusters: [...big, { price: 102, usd: 1_500_000 }] }; // 4th largest
  await s.round();
  s.marks.SOLUSDT.mark = 101.3;
  await s.round();
  assert.equal(s.sent.length, 0);
  const t = rig({ config: { symbols: ['SOLUSDT'], minUsd: 5_000_000 } });
  t.marks.SOLUSDT = { mark: 100, clusters: [{ price: 102, usd: 3_000_000 }] };
  await t.round();
  t.marks.SOLUSDT.mark = 101.3;
  await t.round();
  assert.equal(t.sent.length, 0, 'below LIQ_ALERT_MIN_USD');
});

test('held real-account symbols are added and marked 보유 중; a failing read is logged only and other symbols go on', async () => {
  const r = rig({ config: { symbols: ['BTCUSDT'] } });
  const held = [{ symbol: 'XRP-USDT', direction: 'LONG' }, { venueSymbol: 'BTC-USDT', direction: 'SHORT' }];
  assert.deepEqual(r.mon.targetSymbols(held).symbols, ['BTCUSDT', 'XRPUSDT']);
  r.marks.BTCUSDT = { mark: 100, clusters: [BTC_SHORT_CLUSTER] };
  r.marks.XRPUSDT = { fail: true };
  const first = await r.round({ held });
  assert.equal(first.ran, true);
  assert.match(r.mon.status().lastError, /XRPUSDT: ORDERFLOW_UNAVAILABLE/);
  r.marks.BTCUSDT.mark = 101.2;
  await r.round({ held });
  assert.equal(r.sent.length, 1);
  assert.match(r.sent[0], /BTC 숏 청산 밀집 접근<\/b> · 보유 중\(숏\)/);
  const st = r.mon.status();
  assert.equal(st.symbolCount, 2);
  assert.equal(st.heldCount, 2);
  assert.equal(st.recent[0].symbol, 'BTCUSDT');
  assert.deepEqual(st.recent[0].held, ['SHORT']);
  // A Telegram failure is recorded (sent:false), never thrown.
  const f = new LiqAlertMonitor({ config: parseLiqAlertConfig({ LIQ_ALERT_SYMBOLS: 'BTCUSDT' }, { telegramConfigured: true }), sendText: async () => { throw new Error('HTTP_502'); } });
  const fd = { m: 100 };
  await f.checkOnce({ fetchDistribution: async () => dist(fd.m, [BTC_SHORT_CLUSTER]), now: T0 });
  fd.m = 101.2;
  const fr = await f.checkOnce({ fetchDistribution: async () => dist(fd.m, [BTC_SHORT_CLUSTER]), now: T0 + 2 * MIN });
  assert.equal(fr.alerts.length, 1);
  assert.equal(fr.alerts[0].sent, false);
});

test('public read budget half used or cooling down → the round is skipped without reads', async () => {
  let calls = 0;
  const mon = new LiqAlertMonitor({ config: parseLiqAlertConfig({}, { telegramConfigured: true }) });
  const fetchDistribution = async () => { calls++; return dist(100); };
  const busy = { snapshot: () => ({ maxWeightPerMinute: 1800, usedWeight: 900, cooldownUntil: 0 }) };
  assert.equal((await mon.checkOnce({ fetchDistribution, budget: busy, now: T0 })).ran, false);
  assert.equal(mon.status().lastSkip, 'PUBLIC_READ_BUDGET');
  const cool = { snapshot: () => ({ maxWeightPerMinute: 1800, usedWeight: 10, cooldownUntil: T0 + MIN }) };
  assert.equal((await mon.checkOnce({ fetchDistribution, budget: cool, now: T0 })).ran, false);
  assert.equal(calls, 0);
  const free = { snapshot: () => ({ maxWeightPerMinute: 1800, usedWeight: 10, cooldownUntil: 0 }) };
  assert.equal((await mon.checkOnce({ fetchDistribution, budget: free, now: T0 })).ran, true);
  assert.equal(calls, 3);
});

test('restart: alert records and armed zone levels come back from the state file (no repeat, approach still caught)', async () => {
  const dir = tmp();
  try {
    const a = rig({ directory: dir, config: { symbols: ['BTCUSDT'] } });
    a.marks.BTCUSDT = { mark: 100, clusters: [BTC_SHORT_CLUSTER, BTC_LONG_CLUSTER] };
    await a.round();
    a.marks.BTCUSDT.mark = 101.3;
    await a.round();
    assert.equal(a.sent.length, 1);
    assert.ok(fs.existsSync(path.join(dir, 'liq-alerts.json')));
    // New process, same folder, price still near the short cluster: no repeat.
    const b = rig({ directory: dir, config: { symbols: ['BTCUSDT'] } });
    b.setNow(a.getNow());
    b.marks.BTCUSDT = { mark: 101.4, clusters: [BTC_SHORT_CLUSTER, BTC_LONG_CLUSTER] };
    await b.round();
    assert.equal(b.sent.length, 0);
    assert.equal(b.mon.status().recent.length, 1, 'recent alerts survive the restart');
    // The long cluster at 98 was seen far before the restart: falling to it fires right away.
    b.marks.BTCUSDT = { mark: 98.7, clusters: [BTC_LONG_CLUSTER] };
    await b.round();
    assert.equal(b.sent.length, 1);
    assert.match(b.sent[0], /롱 청산 밀집 접근/);
    // A broken file starts empty instead of throwing.
    fs.writeFileSync(path.join(dir, 'liq-alerts.json'), '{broken');
    const logs = [];
    const c = new LiqAlertMonitor({ directory: dir, config: parseLiqAlertConfig({}, { telegramConfigured: true }), log: (...x) => logs.push(x.join(' ')) });
    assert.deepEqual(c.state.symbols, {});
    assert.match(logs.join('\n'), /state file unreadable/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('state file stays under its size cap', () => {
  const dir = tmp();
  try {
    const mon = new LiqAlertMonitor({ directory: dir, config: parseLiqAlertConfig({}, { telegramConfigured: true }) });
    for (let s = 0; s < 40; s++) {
      const level = i => ({ p: 1000 + s * 100 + i * 1.234567, firstAt: T0, seenAt: T0 + i, farAt: T0 + i });
      mon.state.symbols[`COIN${s}USDT`] = {
        checkedAt: T0 + s,
        levels: { LONG_LIQ: Array.from({ length: 40 }, (_, i) => level(i)), SHORT_LIQ: Array.from({ length: 40 }, (_, i) => level(i + 50)) },
        alerts: [],
        sent: [],
      };
    }
    mon.state.recent = Array.from({ length: 30 }, (_, i) => ({ symbol: 'BTCUSDT', side: 'SHORT_LIQ', price: 100 + i, at: T0 + i }));
    mon.save(T0);
    const size = fs.statSync(path.join(dir, 'liq-alerts.json')).size;
    assert.ok(size <= LIQ_ALERT_DEFAULTS.maxFileBytes, `size ${size}`);
    const back = new LiqAlertMonitor({ directory: dir, config: parseLiqAlertConfig({}, { telegramConfigured: true }) });
    assert.ok(Object.keys(back.state.symbols).length > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('formatting helpers and message text', () => {
  assert.equal(liqAlertFmtPrice(84698.4), '84,698');
  assert.equal(liqAlertFmtPrice(142.37), '142.4');
  assert.equal(liqAlertFmtPrice(2.34567), '2.346');
  assert.equal(liqAlertFmtPrice(0.0000123456), '0.00001235');
  assert.equal(liqAlertFmtUsd(42_300_000), '$42.3M');
  assert.equal(liqAlertFmtUsd(1_250_000_000), '$1.25B');
  assert.equal(liqAlertFmtUsd(350_400), '$350K');
  const msg = formatLiqAlertMessage({ symbol: 'BTCUSDT', side: 'SHORT_LIQ', price: 84698, distPct: 0.9, usd: 42_300_000, rank: 1, markPrice: 83940, interval: '1h', held: ['LONG'] });
  assert.equal(msg, '🔥 <b>BTC 숏 청산 밀집 접근</b> · 보유 중(롱)\n84,698 부근 (+0.9%) · 추정 $42.3M (위쪽 1위)\n현재가 83,940 · 1시간봉 추정치 (실제 청산 아님)');
  assert.doesNotMatch(msg, /token|chat_id/i);
});

test('liqDistributionFor: the heatmap screen\'s read (1h, 144 bars, shared budget) and buildLiquidationDistribution', async () => {
  const calls = [];
  const series = Array.from({ length: 144 }, (_, i) => {
    const c = 80_000 * (1 + 0.001 * Math.sin(i / 6));
    return { t: T0 + i * H, o: c, h: c * 1.003, l: c * 0.997, c, v: 4000, q: 3e8 };
  });
  const budget = { snapshot: () => ({}) };
  const d = await liqDistributionFor('BTCUSDT', {
    budget,
    fetchSeries: async (sym, opts) => { calls.push({ sym, ...opts }); return { ok: true, series, price: { mark: 80_100 }, oi: { usd: 7e9 }, ratios: { topTrader: { ratio: 1.2 } }, source: 'BINANCE' }; },
  });
  assert.deepEqual(calls, [{ sym: 'BTCUSDT', interval: '1h', limit: 144, budget }]);
  assert.equal(d.markPrice, 80_100);
  assert.equal(d.bins.length, 50);
  await assert.rejects(liqDistributionFor('BTCUSDT', { fetchSeries: async () => ({ ok: false }) }), /NO_ORDERFLOW/);
});

test('screen line: on with target count and the latest alert, off with the reason; card shows it', () => {
  const on = liqAlertLineHTML({ enabled: true, symbolCount: 4, topN: 3, proximityPct: 1, recent: [{ symbol: 'BTCUSDT', side: 'SHORT_LIQ', price: 84698, at: Date.parse('2026-12-02T01:31:00Z') }] });
  assert.match(on, /청산 근접 알림 켜짐 · 대상 4종목 · TOP 3 구간 ±1% · 최근 알림 BTC 숏 84,698 부근 \(10:31\)/);
  assert.match(liqAlertLineHTML({ enabled: true, symbolCount: 3, recent: [] }), /최근 알림 없음/);
  assert.match(liqAlertLineHTML({ enabled: false, reason: 'NO_CVD_TELEGRAM' }), /꺼짐 · CVD 텔레그램 미설정/);
  assert.match(liqAlertLineHTML({ enabled: false, reason: 'OFF' }), /LIQ_ALERTS=off/);
  assert.equal(liqAlertLineHTML(null), '');
  const card = orderflowLiqHeatmapCardHTML({ liqHm: { symbol: 'BTCUSDT', interval: '1h', distribution: null, liqAlerts: { enabled: true, symbolCount: 3, recent: [] } } });
  assert.match(card, /lqd-alert-line on/);
  assert.doesNotMatch(orderflowLiqHeatmapCardHTML({ liqHm: null }), /lqd-alert-line/);
});
