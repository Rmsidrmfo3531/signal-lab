// 추정 청산맵 '분포' view (user 2026-12-02 09:59 KST): liq_heatmap.mjs buildLiquidationDistribution + public/liq_dist_ui.js.
// Fake candles only; no exchange access, no order path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeOrderflowSeries, estimateLiquidationMap } from '../orderflow.mjs';
import { buildLiquidationDistribution, liqHeatmapFromOrderflow, LIQ_DIST_BINS_PER_SIDE } from '../liq_heatmap.mjs';
import {
  liqDistGeometry,
  liqDistKpiHTML,
  liqDistLayout,
  liqDistMaxIndex,
  liqDistSvg,
  liqDistTooltipHTML,
  liqDistTopHTML,
  liqDistViewHTML,
  lqdFmtAxisUsd,
  lqdFmtDist,
  lqdFmtPx,
  lqdFmtUsd,
  lqdNiceTicks,
} from '../public/liq_dist_ui.js';

const H = 3_600_000;
const T0 = Date.parse('2026-11-28T00:00:00Z');
function fakeSeries(n = 150, start = 80_000) {
  let px = start;
  return Array.from({ length: n }, (_, i) => {
    const drift = i > 100 && i < 112 ? -0.006 : i > 130 ? 0.004 : 0.0006 * Math.sin(i / 5);
    const o = px, c = o * (1 + drift);
    px = c;
    return { t: T0 + i * H, o, h: Math.max(o, c) * 1.002, l: Math.min(o, c) * 0.998, c, v: 5000, q: 4e8 + (i % 7) * 3e7, oiUsd: 7.5e9 + i * 1e7 };
  });
}
const sum = (list, k) => list.reduce((a, b) => a + b[k], 0);

test('estimateLiquidationMap: default output unchanged (= binsPerSide 9); finer bins keep both side totals', () => {
  const series = fakeSeries();
  const args = { candles: series, markPrice: series.at(-1).c, oiUsd: 8e9, lsrRatio: 1.4 };
  const def = estimateLiquidationMap(args);
  assert.deepEqual(estimateLiquidationMap({ ...args, binsPerSide: 9 }), def);
  assert.equal(def.above.length, 9);
  for (const k of [3, 25, 60]) {
    const fine = estimateLiquidationMap({ ...args, binsPerSide: k });
    assert.equal(fine.above.length, k);
    assert.equal(fine.spanPct, def.spanPct, 'same price range');
    assert.ok(Math.abs(sum(fine.above, 'usd') - sum(def.above, 'usd')) <= k + 9, `short total kept at ${k} bins`);
    assert.ok(Math.abs(sum(fine.below, 'usd') - sum(def.below, 'usd')) <= k + 9, `long total kept at ${k} bins`);
  }
  // Out-of-range values fall back inside 3..60.
  assert.equal(estimateLiquidationMap({ ...args, binsPerSide: 999 }).above.length, 60);
  assert.equal(estimateLiquidationMap({ ...args, binsPerSide: 'x' }).above.length, 9);
});

test('distribution: 50 contiguous price bars, long only below the mark and short only above, totals = 9-bin estimate', () => {
  const series = fakeSeries();
  const mark = series.at(-1).c * 1.001;
  const d = buildLiquidationDistribution({ candles: series, markPrice: mark, oiUsd: 8e9, ratios: { account: { ratio: 1.86 } }, interval: '1h' });
  assert.equal(d.isEstimated, true);
  assert.equal(d.empty, false);
  assert.equal(d.binsPerSide, LIQ_DIST_BINS_PER_SIDE);
  assert.equal(d.bins.length, 2 * LIQ_DIST_BINS_PER_SIDE);
  assert.equal(d.lookbackBars, 72);
  // ascending, contiguous, equal width
  const w0 = d.bins[0].priceHigh - d.bins[0].priceLow;
  for (let i = 0; i < d.bins.length; i++) {
    const b = d.bins[i];
    assert.ok(b.priceHigh > b.priceLow);
    assert.ok(Math.abs((b.priceHigh - b.priceLow) - w0) / w0 < 0.01, 'same width');
    if (i) assert.ok(Math.abs(b.priceLow - d.bins[i - 1].priceHigh) / mark < 1e-5, 'no gap');
  }
  // split at the mark
  const below = d.bins.filter(b => b.side === 'LONG_LIQ'), above = d.bins.filter(b => b.side === 'SHORT_LIQ');
  assert.equal(below.length, 25);
  assert.ok(below.every(b => b.shortUsd === 0 && b.priceHigh <= mark * 1.000001 && b.distPct < 0));
  assert.ok(above.every(b => b.longUsd === 0 && b.priceLow >= mark * 0.999999 && b.distPct > 0));
  assert.equal(d.bins.findIndex(b => b.side === 'SHORT_LIQ'), 25, 'all long bars first');
  // totals = bars = the 9-bin estimate with the same inputs
  assert.equal(d.totals.longUsd, sum(below, 'longUsd'));
  assert.equal(d.totals.shortUsd, sum(above, 'shortUsd'));
  const nine = estimateLiquidationMap({ candles: series, markPrice: mark, oiUsd: 8e9, lsrRatio: 1.86 });
  assert.ok(Math.abs(d.totals.longUsd - sum(nine.below, 'usd')) <= 40);
  assert.ok(Math.abs(d.totals.shortUsd - sum(nine.above, 'usd')) <= 40);
  // max band + TOP 5
  const maxL = Math.max(...below.map(b => b.longUsd)), maxS = Math.max(...above.map(b => b.shortUsd));
  assert.equal(d.maxLong.usd, maxL);
  assert.equal(d.maxShort.usd, maxS);
  assert.equal(d.bins[liqDistMaxIndex(d, 'LONG_LIQ')].longUsd, maxL);
  assert.equal(d.bins[liqDistMaxIndex(d, 'SHORT_LIQ')].shortUsd, maxS);
  for (const [top, side] of [[d.topLong, -1], [d.topShort, 1]]) {
    assert.ok(top.length > 0 && top.length <= 5);
    for (let k = 1; k < top.length; k++) assert.ok(top[k - 1].usd >= top[k].usd, 'sorted by amount');
    assert.ok(top.every(r => Math.sign(r.distPct) === side && r.usd > 0));
  }
  assert.deepEqual(d.topLong[0], d.maxLong);
  // the long share the formula used + where the ratio came from
  assert.equal(d.longSharePct, 65);
  assert.equal(d.lsrSource, 'ACCOUNT');
  assert.equal(d.lsrSourceKo, '바이낸스 롱숏 계좌비 기준');
  assert.equal(d.oiUsd, 8e9);
  assert.equal(d.oiSource, 'OPEN_INTEREST');
});

test('distribution: TOP 5 ties → nearer the mark first; ratio source / clamp / missing OI; empty data', () => {
  const series = fakeSeries();
  const top = buildLiquidationDistribution({ candles: series, markPrice: series.at(-1).c, oiUsd: 8e9, ratios: { topTrader: { ratio: 5 }, account: { ratio: 1 } }, source: 'GATEIO' });
  assert.equal(top.lsrSource, 'TOP_TRADER');
  assert.equal(top.lsrClamped, true);
  assert.equal(top.longSharePct, 75, '5 is clamped to 3 by the formula → 75 %');
  assert.match(top.lsrSourceKo, /Gate\.io 상위 트레이더/);
  const none = buildLiquidationDistribution({ candles: series, markPrice: series.at(-1).c, oiUsd: null, ratios: null });
  assert.equal(none.lsrSource, 'DEFAULT');
  assert.equal(none.longSharePct, 50);
  assert.equal(none.oiUsd, null);
  assert.equal(none.oiSource, 'VOLUME_PROXY');
  assert.ok(none.totals.longUsd > 0, 'volume proxy still estimates');
  assert.match(liqDistKpiHTML(none, 'ETHUSDT'), /ETH 현재가[\s\S]*미결제약정 자료 없음 · 거래량으로 대체 추정[\s\S]*롱 비중 가정[\s\S]*50%[\s\S]*50% 가정/);
  // Equal amounts: the nearer band ranks first (deterministic).
  const flat = Array.from({ length: 10 }, (_, i) => ({ t: T0 + i * H, o: 100, h: 100, l: 100, c: 100, v: 0, q: 1e6 }));
  const tie = buildLiquidationDistribution({ candles: flat, markPrice: 100, oiUsd: 1e6, ratios: { account: { ratio: 1 } } });
  for (const list of [tie.topLong, tie.topShort]) {
    for (let k = 1; k < list.length; k++) {
      if (list[k - 1].usd === list[k].usd) assert.ok(Math.abs(list[k - 1].distPct) <= Math.abs(list[k].distPct));
    }
  }
  // Too few candles → empty, no bars; the view says so and does not throw.
  const empty = buildLiquidationDistribution({ candles: series.slice(0, 3), markPrice: 80_000, oiUsd: 1e9 });
  assert.equal(empty.empty, true);
  assert.deepEqual(empty.bins, []);
  assert.deepEqual(empty.totals, { longUsd: 0, shortUsd: 0 });
  assert.equal(empty.maxLong, null);
  assert.equal(liqDistSvg(empty), '');
  assert.match(liqDistViewHTML(empty, { symbol: 'BTCUSDT' }), /추정 청산맵을 계산할 데이터가 부족합니다/);
  assert.match(liqDistViewHTML(null, { loading: true }), /불러오는 중/);
  assert.match(liqDistViewHTML(null, { error: 'HTTP 502' }), /조회 실패: HTTP 502/);
  // All bars $0 (no OI, no volume): bars still drawn, no max, TOP 5 tables say so.
  const zero = buildLiquidationDistribution({ candles: flat.map(b => ({ ...b, q: 0 })), markPrice: 100, oiUsd: 0 });
  assert.equal(zero.empty, true);
  assert.equal(zero.bins.length, 50);
  assert.equal(zero.maxLong, null);
  assert.equal(liqDistMaxIndex(zero, 'LONG_LIQ'), -1);
  assert.equal((liqDistTopHTML(zero).match(/추정 물량 없음/g) || []).length, 2);
  assert.match(liqDistViewHTML(zero), /추정 청산 물량이 없습니다/);
  assert.doesNotMatch(liqDistSvg(zero), /lqd-max-outline/);
});

test('/api/liq-heatmap payload carries the distribution of the same inputs as the screen estimate', () => {
  const series = fakeSeries();
  const candles = series.map(b => ({ ...b, buyVol: b.q * 0.5, sellVol: b.q * 0.5 }));
  const data = analyzeOrderflowSeries({ symbol: 'BTCUSDT', interval: '1h', candles, funding: { markPrice: series.at(-1).c, openInterestUsd: 8e9 } });
  const hm = liqHeatmapFromOrderflow({ ...data, ratios: { account: { ratio: 1.5 }, topTrader: null } }, { interval: '1h' });
  assert.equal(hm.ok, true);
  const d = hm.distribution;
  assert.equal(d.interval, '1h');
  assert.equal(d.markPrice, data.price.mark);
  assert.equal(d.oiUsd, data.oi.usd);
  assert.equal(d.lsrSource, 'ACCOUNT');
  assert.equal(d.bins.length, 50);
  const same = liqHeatmapFromOrderflow(data, { interval: '1h' }).distribution; // data.ratios as analyzed
  const lm = data.liquidationMap;
  assert.ok(Math.abs(same.totals.longUsd - sum(lm.below, 'usd')) <= 40, 'KPI total = summary estimate total');
  assert.ok(Math.abs(same.totals.shortUsd - sum(lm.above, 'usd')) <= 40);
  assert.equal(liqHeatmapFromOrderflow({ ok: false }).ok, false);
});

test('distribution screen: formatters, nice ticks, SVG bars / mark / callouts, KPI, TOP 5, tooltip, phone width', () => {
  assert.equal(lqdFmtPx(57137.4), '57,137');
  assert.equal(lqdFmtPx(2.45678), '2.457');
  assert.equal(lqdFmtUsd(1.68e9), '$1.68B');
  assert.equal(lqdFmtUsd(861.08e6), '$861.08M');
  assert.equal(lqdFmtUsd(0), '$0');
  assert.equal(lqdFmtAxisUsd(180e6), '$180.00M');
  assert.equal(lqdFmtAxisUsd(180e6, { short: true }), '$180M');
  assert.equal(lqdFmtAxisUsd(1.2e9, { short: true }), '$1.2B');
  assert.equal(lqdFmtDist(-4.46), '-4.5%');
  assert.equal(lqdFmtDist(10.5), '+10.5%');
  assert.deepEqual(lqdNiceTicks(148.77e6, 5), [0, 50e6, 100e6, 150e6]);
  assert.deepEqual(lqdNiceTicks(0), [0, 1]);

  const series = fakeSeries();
  const d = buildLiquidationDistribution({ candles: series, markPrice: series.at(-1).c, oiUsd: 6.14e9, ratios: { account: { ratio: 1.86 } }, interval: '1h' });
  const svg = liqDistSvg(d, { width: 1100 });
  assert.equal((svg.match(/data-lqd-i="/g) || []).length, 50);
  assert.equal((svg.match(/class="lqd-max-outline"/g) || []).length, 2, 'largest bar of each side outlined');
  assert.ok(svg.includes(`${lqdFmtPx(d.maxLong.price)} · ${lqdFmtUsd(d.maxLong.usd)}`));
  assert.ok(svg.includes(`${lqdFmtPx(d.maxShort.price)} · ${lqdFmtUsd(d.maxShort.usd)}`));
  assert.match(svg, />현재가</);
  assert.match(svg, />롱 청산 예상</);
  assert.match(svg, />숏 청산 예상</);
  assert.match(svg, /\$\d+\.00M/);
  const L = liqDistLayout(1100), g = liqDistGeometry(d, L);
  assert.ok(Math.abs(g.markX - (L.PL + 25 * g.bw)) < 1e-6, 'mark line between the 25 long and 25 short bars');
  assert.ok(g.yTop >= g.maxUsd);
  assert.ok(g.bars.every(b => b.x >= L.PL && b.x + b.w <= L.PL + L.PW + 1e-6 && b.y >= L.PT - 1e-6));

  // Phone: everything inside the SVG width, short axis labels.
  const phone = liqDistLayout(358);
  assert.equal(phone.mobile, true);
  const ps = liqDistSvg(d, { width: 358 });
  assert.match(ps, /viewBox="0 0 358 250"/);
  for (const m of ps.matchAll(/<rect[^>]*\bx="([-\d.]+)"[^>]*width="([\d.]+)"/g)) assert.ok(Number(m[1]) >= -0.01 && Number(m[1]) + Number(m[2]) <= 358.01, m[0]);
  assert.match(ps, /\$\d+M</);

  const kpi = liqDistKpiHTML(d, 'BTCUSDT');
  assert.match(kpi, /BTC 현재가/);
  assert.match(kpi, /미결제약정 \$6\.14B/);
  assert.ok(kpi.includes(lqdFmtUsd(d.totals.longUsd)) && kpi.includes(lqdFmtUsd(d.totals.shortUsd)));
  assert.match(kpi, /롱 계좌 비중 가정[\s\S]*65%[\s\S]*바이낸스 롱숏 계좌비 기준/);
  assert.match(kpi, new RegExp(`최대 집중 <em>${lqdFmtPx(d.maxLong.price)}</em> \\(${lqdFmtDist(d.maxLong.distPct).replace('+', '\\+')}\\)`));

  const tops = liqDistTopHTML(d);
  assert.match(tops, /롱 청산 물량 많은 가격대 TOP 5 \(현재가 아래\)[\s\S]*숏 청산 물량 많은 가격대 TOP 5 \(현재가 위\)/);
  assert.equal((tops.match(/<td class="rk">/g) || []).length, d.topLong.length + d.topShort.length);
  assert.ok(tops.indexOf(`${lqdFmtPx(d.topLong[0].price)} 부근`) < tops.indexOf(`${lqdFmtPx(d.topLong[1].price)} 부근`));

  const bin = d.bins[liqDistMaxIndex(d, 'LONG_LIQ')];
  const tip = liqDistTooltipHTML(bin);
  assert.match(tip, new RegExp(`${lqdFmtPx(bin.price)} 부근 \\(${lqdFmtDist(bin.distPct)}\\)`));
  assert.match(tip, /롱 청산 예상 <b>\$[\d.]+[MKB]<\/b>[\s\S]*숏 청산 예상 <b>\$0<\/b>/);
  assert.match(tip, /주 배율 \d+x/);
  assert.equal(liqDistTooltipHTML(null), '');
  // Escaping: a hostile symbol cannot inject markup.
  assert.doesNotMatch(liqDistKpiHTML(d, '<img src=x>'), /<img/);
});
