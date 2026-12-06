import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeOrderflowSeries, estimateLiquidationMap } from '../orderflow.mjs';
import {
  LIQ_HEATMAP_DEFAULTS,
  LiqSnapshotBook,
  buildLiquidationHeatmap,
  compactLiqMap,
  liqHeatmapFromOrderflow,
  realLiquidationDots,
  rebuildColumnMap,
} from '../liq_heatmap.mjs';
import {
  liqDotRadius,
  liqDotsPlaced,
  liqHeatColor,
  liqHeatmapChartHTML,
  liqHeatmapHitTest,
  liqHeatmapLayout,
  liqHeatmapLegendHTML,
  liqHeatmapTooltipHTML,
  drawLiqHeatmap,
  LIQ_HM_NOTE,
} from '../public/liq_heatmap_ui.js';
import { orderflowHTML, orderflowLiqMapHTML } from '../public/orderflow_ui.js';
import { allowedFile } from '../updater.mjs';

const H = 3_600_000;
const T0 = Date.parse('2026-11-28T00:00:00Z');

/** 1h series shaped like analyzeOrderflowSeries output: an up-drift, a dip, a squeeze; liquidations on a few bars. */
function fakeSeries(n = 150, { liq = true } = {}) {
  let px = 80_000;
  return Array.from({ length: n }, (_, i) => {
    const drift = i > 100 && i < 112 ? -0.006 : i > 130 ? 0.004 : 0.0006 * Math.sin(i / 5);
    const o = px, c = o * (1 + drift);
    px = c;
    return {
      t: T0 + i * H, o, h: Math.max(o, c) * 1.002, l: Math.min(o, c) * 0.998, c,
      v: 5000, q: 4e8 + (i % 7) * 3e7, oiUsd: 7.5e9 + i * 1e7,
      longLiqUsd: liq && drift < -0.003 ? 2_500_000 + i * 1000 : 0,
      shortLiqUsd: liq && drift > 0.003 ? 900_000 : 0,
    };
  });
}

test('rebuilt heatmap column = estimateLiquidationMap (unchanged formula) on the candles up to that bar, spread on the price grid', () => {
  const series = fakeSeries();
  const live = estimateLiquidationMap({ candles: series, markPrice: series.at(-1).c * 1.001, oiUsd: 8e9, lsrRatio: 1.2 });
  const hm = buildLiquidationHeatmap({ symbol: 'BTCUSDT', interval: '1h', series, liquidationMap: live, markPrice: live.markPrice, lsrRatio: 1.2, oiUsd: 8e9, hasActualLiq: true, now: T0 + 151 * H });
  assert.equal(hm.ok, true);
  assert.equal(hm.isEstimated, true);
  assert.equal(hm.columns.length, LIQ_HEATMAP_DEFAULTS.columns + 1, '72 closed bars + the live column');
  assert.equal(hm.columns.at(-1).src, 'live');
  assert.equal(hm.columns.at(-1).t, series.at(-1).t + H);
  assert.deepEqual(hm.snapshots, { stored: 0, rebuilt: 72 });
  assert.equal(hm.shortUsd.length, hm.columns.length);
  assert.ok(hm.shortUsd.every(r => r.length === LIQ_HEATMAP_DEFAULTS.priceBins));
  assert.ok(hm.minPrice > 0 && hm.maxPrice > hm.minPrice);
  assert.ok(hm.minPrice <= Math.min(...series.slice(-72).map(b => b.l)));
  assert.ok(hm.maxPrice >= Math.max(...series.slice(-72).map(b => b.h)));

  // Column k (closed bar j): same numbers as running estimateLiquidationMap directly on series[j-71..j].
  const k = 40, j = series.length - 72 + k;
  const direct = estimateLiquidationMap({ candles: series.slice(j - 71, j + 1), markPrice: series[j].c, oiUsd: series[j].oiUsd, lsrRatio: 1.2 });
  assert.deepEqual(rebuildColumnMap(series, j, { lsrRatio: 1.2 }), direct);
  const sum = a => a.reduce((x, y) => x + y, 0);
  // USD inside the grid: each band counts by the share of it that overlaps [minPrice, maxPrice].
  const inGrid = list => list.reduce((x, b) => x + b.usd * Math.max(0, Math.min(b.priceHigh, hm.maxPrice) - Math.max(b.priceLow, hm.minPrice)) / (b.priceHigh - b.priceLow), 0);
  assert.ok(Math.abs(sum(hm.shortUsd[k]) - inGrid(direct.above)) <= hm.priceBins + 2, 'short USD conserved on the grid');
  assert.ok(Math.abs(sum(hm.longUsd[k]) - inGrid(direct.below)) <= hm.priceBins + 2, 'long USD conserved on the grid');
  // Short liquidations sit above that bar's close, long liquidations below.
  const step = (hm.maxPrice - hm.minPrice) / hm.priceBins;
  hm.shortUsd[k].forEach((u, b) => { if (u > 0) assert.ok(hm.minPrice + (b + 1) * step > series[j].c); });
  hm.longUsd[k].forEach((u, b) => { if (u > 0) assert.ok(hm.minPrice + b * step < series[j].c); });
  assert.equal(hm.maxCellUsd, Math.max(...hm.shortUsd.flat(), ...hm.longUsd.flat()));
  assert.equal(hm.liquidationMap, live, 'labels come from the live estimate');
});

test('real liquidation dots: per-bar totals at bar low (long) / high (short); missing source → no coverage', () => {
  const series = fakeSeries();
  const dots = realLiquidationDots(series, { intervalMs: H });
  assert.ok(dots.length > 0);
  for (const d of dots) {
    const bar = series.find(b => b.t === d.t);
    assert.equal(d.tEnd, d.t + H);
    if (d.side === 'LONG_LIQ') { assert.equal(d.price, bar.l); assert.equal(d.usd, Math.round(bar.longLiqUsd)); assert.equal(d.priceBasis, 'BAR_LOW'); }
    else { assert.equal(d.side, 'SHORT_LIQ'); assert.equal(d.price, bar.h); assert.equal(d.usd, Math.round(bar.shortLiqUsd)); }
  }
  assert.deepEqual(realLiquidationDots([], {}), []);
  assert.deepEqual(realLiquidationDots(fakeSeries(20, { liq: false })), []);
  assert.deepEqual(realLiquidationDots([{ t: 1, l: 0, h: 0, longLiqUsd: 5 }, { t: NaN, l: 1, longLiqUsd: 5 }]), []);

  const hm = buildLiquidationHeatmap({ series, interval: '1h', hasActualLiq: true });
  assert.ok(hm.realLiquidations.available);
  assert.equal(hm.realLiquidations.source, 'GATEIO_CONTRACT_STATS');
  assert.ok(hm.realLiquidations.dots.every(d => d.t >= hm.columns[0].t), 'only bars inside the shown window');
  const noSource = buildLiquidationHeatmap({ series, interval: '1h', hasActualLiq: false });
  assert.deepEqual(noSource.realLiquidations.dots, []);
  assert.match(liqHeatmapLegendHTML(noSource), /실제 청산 집계 미제공/);
  assert.match(liqHeatmapLegendHTML(hm), new RegExp(`실제 청산 ${hm.realLiquidations.dots.length}점`));
});

test('range keeps missing candle slots blank and marks volume proxies without using carried or current OI', () => {
  const series = fakeSeries(80, { liq: false });
  const last = series.at(-1);
  last.oiUsd = 9e12;
  last.hasHistoricalOi = false;
  series.at(-3).hasActualLiq = true; // a reported zero, distinct from a missing record
  const gap = series.splice(-2, 1)[0];
  const expected = estimateLiquidationMap({ candles: series.slice(-72), markPrice: last.c, oiUsd: 0 });
  assert.deepEqual(rebuildColumnMap(series, series.length - 1), expected);
  const hm = buildLiquidationHeatmap({ series, range: '3d', currentBarT: last.t + H, hasActualLiq: true });
  const slot = hm.columns.findIndex(c => c.t === gap.t);
  assert.equal(hm.columns[slot].src, 'missing');
  assert.ok(hm.shortUsd[slot].every(usd => usd === 0));
  assert.equal(hm.columns.at(-1).oiBasis, 'VOLUME_PROXY');
  assert.deepEqual(hm.history, { requestedColumns: 72, availableColumns: 71, volumeProxyColumns: 1 });
  assert.equal(hm.realLiquidations.coveredColumns, 1);
  assert.equal(hm.realLiquidations.dots.length, 0);
  assert.match(liqHeatmapLegendHTML(hm), /집계 구간 청산 0[\s\S]*시세 71\/72봉[\s\S]*OI 미확인/);
  assert.match(liqHeatmapTooltipHTML({ src: 'missing', t: gap.t }, hm), /시세 데이터 없음/);
  assert.match(liqHeatmapTooltipHTML({ ...hm.columns.at(-1), kind: 'cell' }, hm), /OI 미확인 · 거래량 기반/);
});

test('empty / too short data: heatmap says so and the screen shows no chart (no throw)', () => {
  for (const series of [[], fakeSeries(3), [{ t: 0, c: 0 }]]) {
    const hm = buildLiquidationHeatmap({ series, interval: '1h' });
    assert.equal(hm.ok, true);
    assert.equal(hm.empty, true);
    assert.deepEqual(hm.columns, []);
  }
  assert.match(liqHeatmapChartHTML(buildLiquidationHeatmap({ series: [] })), /데이터가 부족/);
  assert.match(liqHeatmapChartHTML(null, { loading: true }), /불러오는 중/);
  assert.match(liqHeatmapChartHTML(null, { error: 'HTTP 502' }), /조회 실패: HTTP 502/);
  assert.equal(liqHeatmapFromOrderflow(null).ok, false);
  assert.equal(liqHeatmapHitTest(null, liqHeatmapLayout(600), 10, 10), null);
});

test('stored snapshot replaces the rebuilt column of the same bar; liqHeatmapFromOrderflow records the live estimate at the bar in progress', () => {
  const series = fakeSeries();
  const at = series.at(-5).t;
  const storedMap = estimateLiquidationMap({ candles: series.slice(0, -4), markPrice: series.at(-5).c * 1.003, oiUsd: 9e9, lsrRatio: 2 });
  const snap = compactLiqMap(storedMap, at, at + 30 * 60_000);
  assert.ok(snap.a.every(([lo, hi, usd]) => hi > lo && usd > 0));
  const hm = buildLiquidationHeatmap({ series, interval: '1h', stored: [snap, { t: 0 }, null] });
  const idx = hm.columns.findIndex(c => c.t === at);
  assert.equal(hm.columns[idx].src, 'stored');
  assert.deepEqual(hm.snapshots, { stored: 1, rebuilt: 71 });

  // From an orderflow payload (analyzeOrderflowSeries output) with a book.
  const candles = series.map(b => ({ ...b, buyVol: b.q * 0.5, sellVol: b.q * 0.5 }));
  const liqMap = new Map(series.map(b => [b.t, { longUsd: b.longLiqUsd, shortUsd: b.shortLiqUsd }]));
  const data = analyzeOrderflowSeries({ symbol: 'BTCUSDT', interval: '1h', source: 'BINANCE', candles, liqMap, topLsrMap: new Map([[series.at(-1).t, 1.3]]), funding: { markPrice: series.at(-1).c } });
  let now = T0 + 200 * H;
  const book = new LiqSnapshotBook({ now: () => now });
  const out = liqHeatmapFromOrderflow(data, { interval: '1h', book, now });
  assert.equal(out.ok, true);
  assert.equal(out.symbol, 'BTCUSDT');
  assert.ok(out.realLiquidations.dots.length > 0);
  const saved = book.get('BTCUSDT', '1h');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].t, series.at(-1).t + H, 'keyed at the bar in progress');
  // Next bar closes: that stored live estimate becomes the column of that bar.
  const nextBar = { ...candles.at(-1), t: series.at(-1).t + H };
  const data2 = analyzeOrderflowSeries({ symbol: 'BTCUSDT', interval: '1h', candles: [...candles, nextBar], liqMap, funding: { markPrice: nextBar.c } });
  now += H;
  const out2 = liqHeatmapFromOrderflow(data2, { interval: '1h', book, now });
  assert.equal(out2.columns.find(c => c.t === nextBar.t).src, 'stored');
  // A book that throws does not break the payload.
  const broken = { record() { throw new Error('disk'); }, get() { throw new Error('disk'); } };
  assert.equal(liqHeatmapFromOrderflow(data, { interval: '1h', book: broken }).ok, true);
});

test('LiqSnapshotBook caps: per key, number of keys, file bytes; reload; broken file starts empty', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'liq-hm-'));
  try {
    let now = 1_000;
    const mk = (t, bins = 9) => ({ t, at: t, mark: 100, span: 6, a: Array.from({ length: bins }, (_, i) => [100 + i, 101 + i, 1000 + i]), b: Array.from({ length: bins }, (_, i) => [99 - i, 100 - i, 2000 + i]) });
    const book = new LiqSnapshotBook({ directory: dir, maxSnapshotsPerKey: 5, maxKeys: 3, maxFileBytes: 1_000_000, flushEveryMs: 0, now: () => now });
    for (let i = 1; i <= 8; i++) assert.equal(book.record('BTCUSDT', '1h', mk(i * H)), true);
    assert.deepEqual(book.get('BTCUSDT', '1h').map(s => s.t / H), [4, 5, 6, 7, 8], 'oldest dropped past 5 per key');
    assert.equal(book.record('BTCUSDT', '1h', { ...mk(8 * H), mark: 101 }), true);
    assert.equal(book.get('BTCUSDT', '1h').length, 5, 'same bar replaced, not added');
    assert.equal(book.get('BTCUSDT', '1h').at(-1).mark, 101);
    assert.equal(book.record('BTCUSDT', '1h', { t: 0 }), false, 'invalid snapshot refused');
    for (const s of ['ETHUSDT', 'SOLUSDT', 'XRPUSDT']) { now += 10; book.record(s, '1h', mk(H)); }
    assert.equal(book.keys.size, 3);
    assert.deepEqual(book.get('BTCUSDT', '1h'), [], 'least recently written key dropped past 3 keys');

    const file = path.join(dir, 'liq-heatmap-snapshots.json');
    assert.ok(fs.existsSync(file));
    const reloaded = new LiqSnapshotBook({ directory: dir });
    assert.equal(reloaded.get('XRPUSDT', '1h').length, 1);

    // File byte cap: drops oldest snapshots of the largest key until the JSON fits.
    const small = new LiqSnapshotBook({ directory: dir, fileName: 'small.json', maxSnapshotsPerKey: 500, maxFileBytes: 6_000, flushEveryMs: 0, now: () => now });
    for (let i = 1; i <= 60; i++) small.record('BTCUSDT', '1h', mk(i * H));
    for (let i = 1; i <= 3; i++) small.record('ETHUSDT', '1h', mk(i * H));
    small.flush({ force: true });
    const bytes = fs.statSync(path.join(dir, 'small.json')).size;
    assert.ok(bytes <= 6_000, `file ${bytes} bytes`);
    const kept = JSON.parse(fs.readFileSync(path.join(dir, 'small.json'), 'utf8')).keys['BTCUSDT|1h'].list;
    assert.ok(kept.length > 0 && kept.length < 60);
    assert.equal(kept.at(-1).t, 60 * H, 'newest kept');

    // Throttled flush: within flushEveryMs nothing is rewritten.
    const slow = new LiqSnapshotBook({ directory: dir, fileName: 'slow.json', flushEveryMs: 60_000, now: () => now });
    slow.record('BTCUSDT', '1h', mk(H));
    const m1 = fs.statSync(path.join(dir, 'slow.json')).mtimeMs;
    slow.record('BTCUSDT', '1h', mk(2 * H));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'slow.json'), 'utf8')).keys['BTCUSDT|1h'].list.length, 1);
    assert.equal(fs.statSync(path.join(dir, 'slow.json')).mtimeMs, m1);
    assert.equal(slow.flush({ force: true }), true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'slow.json'), 'utf8')).keys['BTCUSDT|1h'].list.length, 2);

    fs.writeFileSync(path.join(dir, 'bad.json'), '{not json');
    const logs = [];
    const bad = new LiqSnapshotBook({ directory: dir, fileName: 'bad.json', log: (...a) => logs.push(a.join(' ')) });
    assert.equal(bad.size(), 0);
    assert.match(logs.join(), /읽기 실패/);
    // No directory → memory only, flush is a no-op.
    const mem = new LiqSnapshotBook();
    mem.record('BTCUSDT', '1h', mk(H));
    assert.equal(mem.flush({ force: true }), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('screen helpers: layout fits a phone, colour ramps by side, log-scaled dots, hit test finds dots and cells, tooltip text', () => {
  const phone = liqHeatmapLayout(343), desk = liqHeatmapLayout(1100);
  assert.equal(phone.mobile, true);
  assert.equal(phone.W, 343);
  assert.ok(phone.PW > 240 && phone.H < desk.H);
  assert.equal(liqHeatmapLayout(100).W, 280, 'never narrower than 280 px');

  const hot = liqHeatColor('SHORT_LIQ', 1), cold = liqHeatColor('SHORT_LIQ', 0.01), longHot = liqHeatColor('LONG_LIQ', 1);
  assert.ok(hot.alpha > cold.alpha);
  assert.notDeepEqual(hot.rgb, longHot.rgb);
  assert.ok(hot.rgb[0] > hot.rgb[2], 'short ramp is warm');
  assert.ok(longHot.rgb[2] > longHot.rgb[0], 'long ramp is cool');

  assert.equal(liqDotRadius(0, 1, 10), 0);
  assert.equal(liqDotRadius(1e3, 1e3, 1e7), 2.5);
  assert.equal(liqDotRadius(1e7, 1e3, 1e7), 11);
  assert.ok(Math.abs(liqDotRadius(1e5, 1e3, 1e7) - 6.75) < 0.06, 'half way on a log scale');
  assert.ok(liqDotRadius(5e4, 1e3, 1e7) < liqDotRadius(5e5, 1e3, 1e7));

  const series = fakeSeries();
  const live = estimateLiquidationMap({ candles: series, markPrice: series.at(-1).c, oiUsd: 8e9, lsrRatio: 1 });
  const hm = buildLiquidationHeatmap({ symbol: 'BTCUSDT', interval: '1h', series, liquidationMap: live, markPrice: live.markPrice, hasActualLiq: true });
  const layout = liqHeatmapLayout(800);
  const placed = liqDotsPlaced(hm, layout);
  assert.equal(placed.length, hm.realLiquidations.dots.length);
  const d = placed.find(x => x.side === 'LONG_LIQ');
  const hitDot = liqHeatmapHitTest(hm, layout, d.x + 1, d.y);
  assert.equal(hitDot.kind, 'dot');
  const tipDot = liqHeatmapTooltipHTML(hitDot, hm);
  assert.match(tipDot, /실제 (롱|숏) 청산 \$/);
  assert.match(tipDot, /KST \(봉 합계\)/);
  assert.match(liqHeatmapTooltipHTML({ kind: 'dot', dot: { ...d, side: 'LONG_LIQ', usd: 2_500_000 } }, hm), /실제 롱 청산 \$2\.50M[\s\S]*봉 저가 근사/);

  const hitCell = liqHeatmapHitTest(hm, layout, layout.PL + layout.PW - 2, layout.PT + 4);
  assert.equal(hitCell.kind, 'cell');
  assert.equal(hitCell.src, 'live');
  assert.ok(hitCell.priceHigh > hitCell.priceLow);
  assert.match(liqHeatmapTooltipHTML(hitCell, hm), /현재 추정[\s\S]*숏 청산 추정[\s\S]*롱 청산 추정/);
  assert.equal(liqHeatmapHitTest(hm, layout, layout.W - 2, layout.H - 2), null, 'axis area is not a hit');
});

test('drawLiqHeatmap paints cells, candles, the mark, both labels and every dot on a 2D context (fake)', () => {
  const calls = { fillRect: 0, arc: 0, text: [] };
  const ctx = new Proxy({}, {
    get(target, k) {
      if (k in target) return target[k];
      if (k === 'measureText') return s => ({ width: String(s).length * 6 });
      if (k === 'fillRect') return () => { calls.fillRect++; };
      if (k === 'arc') return () => { calls.arc++; };
      if (k === 'fillText') return s => { calls.text.push(String(s)); };
      return () => {};
    },
    set(target, k, v) { target[k] = v; return true; },
  });
  const canvas = { style: {}, getContext: () => ctx };
  const series = fakeSeries();
  const live = estimateLiquidationMap({ candles: series, markPrice: series.at(-1).c, oiUsd: 8e9, lsrRatio: 1 });
  const hm = buildLiquidationHeatmap({ symbol: 'BTCUSDT', interval: '1h', series, liquidationMap: live, markPrice: live.markPrice, hasActualLiq: true });
  const layout = drawLiqHeatmap(canvas, hm, { width: 390, dpr: 2 });
  assert.equal(layout.mobile, true);
  assert.equal(canvas.width, 780);
  assert.equal(canvas.style.height, `${layout.H}px`);
  assert.equal(calls.arc, liqDotsPlaced(hm, layout).length);
  assert.ok(calls.fillRect > 200, 'cells drawn');
  assert.ok(calls.text.some(s => s.startsWith('숏 청산 밀집')) && calls.text.some(s => s.startsWith('롱 청산 밀집')));
  assert.ok(calls.text.includes('현재'));
  // No real data: the canvas says so.
  calls.text = [];
  drawLiqHeatmap(canvas, buildLiquidationHeatmap({ series, interval: '1h', liquidationMap: live, hasActualLiq: false }), { width: 700, dpr: 1 });
  assert.ok(calls.text.includes('실제 청산 집계 미제공'));
});

test('#orderflow screen: 추정 청산맵 card (분포 default / 히트맵 view), summary list only as a fallback, estimate note kept', () => {
  const series = fakeSeries();
  const candles = series.map(b => ({ ...b, buyVol: b.q * 0.5, sellVol: b.q * 0.5 }));
  const data = analyzeOrderflowSeries({ symbol: 'BTCUSDT', interval: '5m', candles, funding: { markPrice: series.at(-1).c } });
  const hm = liqHeatmapFromOrderflow({ ...data, liquidations: { hasActualData: true } }, { interval: '1h' });
  // Default view: 분포 (bars, KPI, TOP 5), no canvas; both toggles present.
  const html = orderflowHTML(data, { symbol: 'BTCUSDT', liqHm: hm, liqHmInterval: '1h' });
  assert.match(html, /추정 청산맵/);
  assert.match(html, /data-of-lhm-view="dist" aria-pressed="true"[\s\S]*data-of-lhm-view="heatmap" aria-pressed="false"/);
  assert.match(html, /data-of-lhm-iv="15m"[\s\S]*data-of-lhm-iv="1h" aria-pressed="true"[\s\S]*data-of-lhm-iv="4h"/);
  assert.match(html, /data-lqd-svg/);
  assert.doesNotMatch(html, /data-of-lhm-canvas/);
  assert.match(html, /롱 청산 물량 많은 가격대 TOP 5 \(현재가 아래\)/);
  assert.ok(html.includes(LIQ_HM_NOTE));
  assert.doesNotMatch(html, /<details class="of-liq-details">/, 'TOP 5 + 50 bars replace the folded 9-row list');
  assert.equal((html.match(/class="of-liq-row /g) || []).length, 0);
  assert.equal((html.match(/상단 최대 숏 청산존/g) || []).length, 1);
  assert.match(html, /1시간봉 청산맵의 현재 추정/);
  // 히트맵 view keeps the canvas, the real-liquidation legend and the interval buttons.
  const heat = orderflowHTML(data, { symbol: 'BTCUSDT', liqHm: hm, liqHmInterval: '1h', liqHmView: 'heatmap' });
  assert.match(heat, /data-of-lhm-canvas/);
  assert.match(heat, /실제 숏 청산/);
  assert.match(heat, /data-of-lhm-iv="4h"/);
  assert.match(heat, /data-of-lhm-range="3d" aria-pressed="true"/);
  const daily = orderflowHTML(data, { liqHmInterval: '1d', liqHmRange: '180d', liqHmView: 'heatmap' });
  assert.match(daily, /data-of-lhm-iv="5m"[\s\S]*data-of-lhm-iv="1d" aria-pressed="true"/);
  assert.match(daily, /data-of-lhm-range="30d"[\s\S]*data-of-lhm-range="90d"[\s\S]*data-of-lhm-range="180d" aria-pressed="true"/);
  assert.doesNotMatch(heat, /data-lqd-svg/);
  assert.match(heat, /추정치이며 거래소 실제 포지션 자료가 아닙니다/);
  // Heatmap of another symbol (switching) is not shown; summary falls back to the screen's estimate and its 9-row list.
  const other = orderflowHTML(data, { symbol: 'BTCUSDT', liqHm: { ...hm, symbol: 'ETHUSDT' }, liqHmLoading: true });
  assert.match(other, /추정 청산맵을 불러오는 중/);
  assert.match(other, /화면 범위 봉 기준 추정/);
  assert.equal((other.match(/class="of-liq-row /g) || []).length, 18);
  // A failed read: message in both views, list still there.
  const failed = orderflowHTML(data, { symbol: 'BTCUSDT', liqHmError: 'HTTP 502' });
  assert.match(failed, /추정 청산맵 조회 실패: HTTP 502/);
  assert.match(orderflowHTML(data, { symbol: 'BTCUSDT', liqHmError: 'HTTP 502', liqHmView: 'heatmap' }), /청산 히트맵 조회 실패: HTTP 502/);
  assert.equal((failed.match(/class="of-liq-row /g) || []).length, 18);
  // The old list renderer keeps its own magnets by default.
  assert.match(orderflowLiqMapHTML(data.liquidationMap), /상단 최대 숏 청산존/);
  assert.doesNotMatch(orderflowLiqMapHTML(data.liquidationMap, { magnets: false }), /상단 최대 숏 청산존/);
});

test('auto-update bundle lists the new server module and the screen file', () => {
  assert.equal(allowedFile('liq_heatmap.mjs'), true);
  assert.equal(allowedFile('public/liq_heatmap_ui.js'), true);
  assert.equal(allowedFile('public/liq_heatmap_ranges.js'), true);
  assert.equal(allowedFile('public/liq_dist_ui.js'), true);
  assert.equal(allowedFile('tests/mock_liq_heatmap.mjs'), true);
});
