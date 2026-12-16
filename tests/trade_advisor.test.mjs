import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAdvisorSymbol, detectTrendStructure, buildTradeAdvice, fetchAndAdviseSymbol, formatTradeAdviceTelegram } from '../trade_advisor.mjs';
import { renderTradeAdvice } from '../public/trade_advisor_ui.js';
import { AccountAlerts } from '../account_alerts.mjs';

function makeCandles({ start = 50, end = 70, count = 120, stepMs = 3600_000, spread = 0.8 } = {}) {
  const now = 1_796_000_000_000;
  return Array.from({ length: count }, (_, i) => {
    const frac = i / Math.max(1, count - 1);
    const base = start + (end - start) * frac + Math.sin(i / 4) * spread * 0.4;
    return {
      time: now - (count - 1 - i) * stepMs,
      open: +(base - spread * 0.2).toFixed(3),
      high: +(base + spread).toFixed(3),
      low: +(base - spread).toFixed(3),
      close: +base.toFixed(3),
      volume: 10000 + (i % 7) * 2500,
    };
  });
}

test('normalizeAdvisorSymbol normalizes short and hyphenated symbols', () => {
  assert.deepEqual(normalizeAdvisorSymbol('hype'), { base: 'HYPE', symbol: 'HYPEUSDT', venueSymbol: 'HYPE-USDT' });
  assert.deepEqual(normalizeAdvisorSymbol('HYPE-USDT'), { base: 'HYPE', symbol: 'HYPEUSDT', venueSymbol: 'HYPE-USDT' });
  assert.equal(normalizeAdvisorSymbol('   '), null);
});

test('buildTradeAdvice recommends LONG in uptrend, adapts stop/spacing for 10x vs 3x, and sizes within availableUSD', () => {
  const c15 = makeCandles({ start: 66, end: 70, count: 220, stepMs: 900_000, spread: 0.4 });
  const c1h = makeCandles({ start: 60, end: 70, count: 200, stepMs: 3600_000, spread: 0.8 });
  const c4h = makeCandles({ start: 52, end: 70, count: 120, stepMs: 14400_000, spread: 1.5 });
  const ticker = { lastPrice: '70.0', priceChangePercent: '7.5', highPrice: '72.0', lowPrice: '64.0', quoteVolume: '65000000' };

  const adv3 = buildTradeAdvice({
    symbol: 'HYPEUSDT',
    venueSymbol: 'HYPE-USDT',
    ticker,
    oiUSD: 34_000_000,
    fundingRate: 0.00005,
    klines15m: c15,
    klines1h: c1h,
    klines4h: c4h,
    leverage: 3,
    availableUSD: 1626,
    equityUSD: 1631,
    budgetPct: 20,
  });
  const adv10 = buildTradeAdvice({
    symbol: 'HYPEUSDT',
    venueSymbol: 'HYPE-USDT',
    ticker,
    oiUSD: 34_000_000,
    fundingRate: 0.00005,
    klines15m: c15,
    klines1h: c1h,
    klines4h: c4h,
    leverage: 10,
    availableUSD: 1626,
    equityUSD: 1631,
    budgetPct: 20,
  });

  assert.equal(adv3.ok, true);
  assert.equal(adv3.direction, 'LONG');
  assert.equal(adv3.plan.totalMarginUSD, Math.round(1626 * 0.2));
  assert.equal(adv3.plan.tiers.length, 3);
  assert.ok(adv3.plan.tiers[0].price > adv3.plan.tiers[1].price);
  assert.ok(adv3.plan.tiers[1].price > adv3.plan.tiers[2].price);
  assert.ok(adv3.plan.tiers[2].price > adv3.plan.stopPrice);
  assert.ok(adv3.plan.targets[0].price > adv3.plan.avgEntry);
  assert.ok(adv3.plan.targets[1].price > adv3.plan.targets[0].price);

  // 10x stop distance must be tighter than 3x and flagged with highLeverageWarning
  assert.equal(adv10.plan.highLeverageWarning, true);
  assert.ok(adv10.plan.stopDistPct < adv3.plan.stopDistPct);
  assert.ok(adv10.plan.estStopRoePct <= 35, `expected safe 10x ROE stop, got ${adv10.plan.estStopRoePct}`);

  const msg = formatTradeAdviceTelegram(adv10);
  assert.match(msg, /종목 매매 도우미/);
  assert.match(msg, /HYPEUSDT/);
  assert.match(msg, /10배 교차/);
  assert.match(msg, /손절가/);
});

test('buildTradeAdvice recommends SHORT in downtrend with inverted DCA & targets', () => {
  const c15 = makeCandles({ start: 74, end: 70, count: 220, stepMs: 900_000, spread: 0.4 });
  const c1h = makeCandles({ start: 82, end: 70, count: 200, stepMs: 3600_000, spread: 0.8 });
  const c4h = makeCandles({ start: 95, end: 70, count: 120, stepMs: 14400_000, spread: 1.5 });
  const ticker = { lastPrice: '70.0', priceChangePercent: '-6.5', highPrice: '75.0', lowPrice: '69.0', quoteVolume: '40000000' };

  const adv = buildTradeAdvice({
    symbol: 'TESTUSDT',
    venueSymbol: 'TEST-USDT',
    ticker,
    oiUSD: 20_000_000,
    fundingRate: 0.0009,
    klines15m: c15,
    klines1h: c1h,
    klines4h: c4h,
    leverage: 5,
    availableUSD: 1000,
  });

  assert.equal(adv.ok, true);
  assert.equal(adv.direction, 'SHORT');
  assert.ok(adv.plan.tiers[0].price < adv.plan.tiers[1].price);
  assert.ok(adv.plan.tiers[1].price < adv.plan.tiers[2].price);
  assert.ok(adv.plan.tiers[2].price < adv.plan.stopPrice);
  assert.ok(adv.plan.targets[0].price < adv.plan.avgEntry);
});

test('AccountAlerts handles /분석 HYPE 10 command with live snapshot funds', async () => {
  const calls = [];
  const alerts = new AccountAlerts({
    allowedChatId: '7091493410',
    getSnapshot: async () => ({ availableUSD: 1626, equityUSD: 1631, positions: [] }),
    getTradeAdvice: async opts => {
      calls.push(opts);
      return `OK ${opts.symbol} ${opts.leverage}x avail=${opts.availableUSD}`;
    },
  });
  const reply = await alerts.handleCommand('/분석 HYPE 10', '7091493410');
  assert.equal(reply, 'OK HYPE 10x avail=1626');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].leverage, 10);
  assert.equal(calls[0].budgetPct, 20);
});

test('detectTrendStructure identifies BREAKOUT_CONSOLIDATION vs WHIPSAW_FAILED_BREAK and renders in Telegram & UI', () => {
  const now = 1_796_000_000_000;
  const stepMs = 14_400_000;
  const baseBars = Array.from({ length: 50 }, (_, i) => ({
    time: now - (55 - i) * stepMs,
    open: 100,
    high: 101,
    low: 99,
    close: 100 + (i % 2 === 0 ? 0.3 : -0.3),
    volume: 10000,
  }));

  // 1) Resistance breakout impulse (+6 = 3x ATR) + 3 bars holding tightly near top (retrace ~10%)
  const breakoutConsol = [
    ...baseBars,
    { time: now - 4 * stepMs, open: 100, high: 106.5, low: 99.8, close: 106, volume: 30000 },
    { time: now - 3 * stepMs, open: 106, high: 106.4, low: 105.2, close: 105.8, volume: 12000 },
    { time: now - 2 * stepMs, open: 105.8, high: 106.2, low: 105.1, close: 105.5, volume: 11000 },
    { time: now - 1 * stepMs, open: 105.5, high: 106.0, low: 105.0, close: 105.4, volume: 10500 },
    { time: now, open: 105.4, high: 105.9, low: 105.1, close: 105.4, volume: 5000 },
  ];
  const stFlag = detectTrendStructure(breakoutConsol, '4h');
  assert.equal(stFlag.state, 'BREAKOUT_CONSOLIDATION');
  assert.equal(stFlag.direction, 'UP');
  assert.ok(stFlag.retracePct <= 35);
  assert.match(stFlag.label, /횡보 압축/);

  // 2) Same resistance breakout impulse, then immediately gives back 85% -> WHIPSAW_FAILED_BREAK
  const whipsaw = [
    ...baseBars,
    { time: now - 3 * stepMs, open: 100, high: 106.5, low: 99.8, close: 106, volume: 30000 },
    { time: now - 2 * stepMs, open: 106, high: 106.1, low: 102.0, close: 102.5, volume: 22000 },
    { time: now - 1 * stepMs, open: 102.5, high: 103.0, low: 100.5, close: 100.9, volume: 20000 },
    { time: now, open: 100.9, high: 101.2, low: 100.4, close: 100.8, volume: 8000 },
  ];
  const stFail = detectTrendStructure(whipsaw, '4h');
  assert.equal(stFail.state, 'WHIPSAW_FAILED_BREAK');
  assert.equal(stFail.direction, 'UP');
  assert.ok(stFail.retracePct >= 70);
  assert.match(stFail.label, /즉시 반납/);

  // Verify buildTradeAdvice + Telegram + Web UI include price-action structure diagnosis
  const adv = buildTradeAdvice({
    symbol: 'SOLUSDT',
    venueSymbol: 'SOL-USDT',
    ticker: { lastPrice: '105.4', priceChangePercent: '5.4', highPrice: '106.5', lowPrice: '99.0', quoteVolume: '50000000' },
    klines15m: makeCandles({ start: 100, end: 105.4, count: 120, stepMs: 900_000, spread: 0.4 }),
    klines1h: makeCandles({ start: 100, end: 105.4, count: 120, stepMs: 3600_000, spread: 0.8 }),
    klines4h: breakoutConsol,
    leverage: 3,
    availableUSD: 1500,
  });
  assert.equal(adv.trendStructure.h4.state, 'BREAKOUT_CONSOLIDATION');
  assert.match(formatTradeAdviceTelegram(adv), /가격구조\(4h\):/);
  assert.match(renderTradeAdvice(adv), /횡보 압축/);
});

test('buildTradeAdvice integrates multi-TF CVD S/R zones into anchors, warnings, Telegram, and UI', () => {
  const c15 = makeCandles({ start: 96, end: 100, count: 220, stepMs: 900_000, spread: 0.6 });
  const c1h = makeCandles({ start: 90, end: 100, count: 200, stepMs: 3600_000, spread: 2.2 });
  const c4h = makeCandles({ start: 82, end: 100, count: 120, stepMs: 14400_000, spread: 3.0 });
  const ticker = { lastPrice: '100.0', priceChangePercent: '4.2', highPrice: '101.5', lowPrice: '95.0', quoteVolume: '80000000' };
  const mockCvdSr = {
    symbol: 'SOLUSDT',
    markPrice: 100,
    source: 'gate',
    strongCount: 3,
    timeframes: {
      LIVE: {
        key: 'LIVE', labelKo: '실시간', bars: 24,
        bestSupport: { kind: 'SUPPORT', centerPrice: 98.8, low: 98.4, high: 99.1, distPct: -1.2, netDeltaUsd: 1_500_000, totalUsd: 4_000_000, strength: 84, grade: 'STRONG' },
        bestResistance: { kind: 'RESISTANCE', centerPrice: 100.6, low: 100.4, high: 100.8, distPct: 0.6, netDeltaUsd: -1_800_000, totalUsd: 4_500_000, strength: 86, grade: 'STRONG' },
        strongSupports: [{ kind: 'SUPPORT', centerPrice: 98.8, low: 98.4, high: 99.1, distPct: -1.2, netDeltaUsd: 1_500_000, totalUsd: 4_000_000, strength: 84, grade: 'STRONG' }],
        strongResistances: [{ kind: 'RESISTANCE', centerPrice: 100.6, low: 100.4, high: 100.8, distPct: 0.6, netDeltaUsd: -1_800_000, totalUsd: 4_500_000, strength: 86, grade: 'STRONG' }],
      },
      '1D': {
        key: '1D', labelKo: '1D', bars: 96,
        bestSupport: { kind: 'SUPPORT', centerPrice: 96.8, low: 96.4, high: 97.1, distPct: -3.2, netDeltaUsd: 3_200_000, totalUsd: 9_000_000, strength: 82, grade: 'STRONG' },
        bestResistance: { kind: 'RESISTANCE', centerPrice: 105.0, low: 104.5, high: 105.4, distPct: 5.0, netDeltaUsd: -2_900_000, totalUsd: 8_200_000, strength: 76, grade: 'STRONG' },
        strongSupports: [{ kind: 'SUPPORT', centerPrice: 96.8, low: 96.4, high: 97.1, distPct: -3.2, netDeltaUsd: 3_200_000, totalUsd: 9_000_000, strength: 82, grade: 'STRONG' }],
        strongResistances: [{ kind: 'RESISTANCE', centerPrice: 105.0, low: 104.5, high: 105.4, distPct: 5.0, netDeltaUsd: -2_900_000, totalUsd: 8_200_000, strength: 76, grade: 'STRONG' }],
      },
    },
  };

  const adv = buildTradeAdvice({
    symbol: 'SOLUSDT',
    venueSymbol: 'SOL-USDT',
    ticker,
    klines15m: c15,
    klines1h: c1h,
    klines4h: c4h,
    cvdSr: mockCvdSr,
    leverage: 3,
    availableUSD: 1000,
  });

  assert.equal(adv.ok, true);
  assert.ok(adv.cvdSr);
  assert.equal(adv.cvdSr.nearestCoreSupport.centerPrice, 98.8);
  assert.equal(adv.cvdSr.nearestCoreResistance.centerPrice, 100.6);
  assert.ok(adv.plan.tiers.some(t => /CVD 핵심 지지/.test(t.basis)), 'expected at least one DCA tier anchored to CVD core support');
  assert.match(adv.plan.tpObstacleWarning || '', /100\.6/);
  assert.ok(adv.plan.targets.every(tp => Number.isFinite(tp.rr) && tp.rr > 0));

  const tg = formatTradeAdviceTelegram(adv);
  assert.match(tg, /CVD 핵심 지지\/저항:/);
  assert.match(tg, /98\.8/);
  assert.match(tg, /100\.6/);

  const html = renderTradeAdvice(adv);
  assert.match(html, /CVD 핵심 지지 · 저항/);
  assert.match(html, /핵심 지지 \$98\.8/);
  assert.match(html, /핵심 저항 \$100\.6/);
  assert.match(html, /TP1 전방에 CVD 핵심 저항/);
});

test('buildTradeAdvice keeps 20x stop strictly beyond 2차 추매 (p3) and renders WAIT with neutral badge', () => {
  const c15 = makeCandles({ start: 98, end: 100, count: 220, stepMs: 900_000, spread: 0.8 });
  const c1h = makeCandles({ start: 94, end: 100, count: 200, stepMs: 3600_000, spread: 1.5 });
  const c4h = makeCandles({ start: 88, end: 100, count: 120, stepMs: 14400_000, spread: 2.5 });
  const ticker = { lastPrice: '100.0', priceChangePercent: '2.0', highPrice: '102.0', lowPrice: '97.0', quoteVolume: '50000000' };

  const adv20 = buildTradeAdvice({
    symbol: 'BTCUSDT',
    venueSymbol: 'BTC-USDT',
    ticker,
    klines15m: c15,
    klines1h: c1h,
    klines4h: c4h,
    leverage: 20,
    availableUSD: 1000,
  });
  assert.equal(adv20.ok, true);
  assert.ok(adv20.plan.tiers[2].price > adv20.plan.stopPrice, `20x LONG stop (${adv20.plan.stopPrice}) must be strictly below p3 (${adv20.plan.tiers[2].price})`);
  assert.ok(adv20.plan.estLiqPrice > 0 && adv20.plan.estLiqPrice < adv20.plan.stopPrice);

  // Mixed timeframes (4h UP +30, 1h DOWN -25, 15m DOWN -15 -> bias -10) -> WAIT with neutral badge in UI
  const mix15 = makeCandles({ start: 104, end: 100, count: 120, stepMs: 900_000, spread: 0.4 });
  const mix1h = makeCandles({ start: 108, end: 100, count: 120, stepMs: 3600_000, spread: 0.6 });
  const mix4h = makeCandles({ start: 85, end: 100, count: 120, stepMs: 14400_000, spread: 1.0 });
  const advWait = buildTradeAdvice({
    symbol: 'MIXUSDT',
    venueSymbol: 'MIX-USDT',
    ticker: { lastPrice: '100.0', priceChangePercent: '0.1', highPrice: '101.0', lowPrice: '99.0', quoteVolume: '10000000' },
    klines15m: mix15,
    klines1h: mix1h,
    klines4h: mix4h,
    leverage: 3,
  });
  assert.equal(advWait.recommendation, 'WAIT');
  const htmlWait = renderTradeAdvice(advWait);
  assert.match(htmlWait, /badge neutral/);
  assert.match(htmlWait, /관망 구간/);
});

test('fetchAndAdviseSymbol prefers Binance Futures and falls back to Gate.io (not BingX) when Binance is unavailable', async () => {
  const klinesArr = makeCandles({ start: 90, end: 100, count: 120, stepMs: 3600_000, spread: 1.0 })
    .map(c => [c.time, String(c.open), String(c.high), String(c.low), String(c.close), String(c.volume)]);

  // 1) Binance available -> source === 'BINANCE', oiUSD = openInterest * lastPrice
  const binanceFetch = async url => {
    const u = String(url);
    if (!u.includes('fapi.binance.com')) throw new Error('Should not call BingX when Binance succeeds');
    if (u.includes('/ticker/24hr?symbol=BTCUSDT')) return { ok: true, json: async () => ({ quoteVolume: '5000000000' }) };
    if (u.includes('/ticker/24hr')) return { ok: true, json: async () => ({ lastPrice: '100', priceChangePercent: '3.5', highPrice: '102', lowPrice: '96', quoteVolume: '90000000' }) };
    if (u.includes('/openInterest')) return { ok: true, json: async () => ({ openInterest: '250000' }) };
    if (u.includes('/premiumIndex')) return { ok: true, json: async () => ({ lastFundingRate: '0.0001' }) };
    if (u.includes('/klines')) return { ok: true, json: async () => klinesArr };
    if (u.includes('/aggTrades')) return { ok: true, json: async () => [{ T: 1_796_000_000_000, p: '100', q: '500', m: false }] };
    return { ok: false };
  };

  const advBin = await fetchAndAdviseSymbol({ symbol: 'SOL', leverage: 3, fetchImpl: binanceFetch, fetchCvdSrImpl: async () => null });
  assert.equal(advBin.ok, true);
  assert.equal(advBin.market.source, 'BINANCE');
  assert.equal(advBin.market.oiUSD, 25_000_000);
  assert.match(formatTradeAdviceTelegram(advBin), /SOLUSDT \(BINANCE\)/);
  assert.match(renderTradeAdvice(advBin), />BINANCE</);

  // 2) Binance returns 451 / unavailable -> automatically falls back to Gate.io (BingX retired 2026-12-16); never BingX.
  const gateKl = makeCandles({ start: 92, end: 100, count: 120 }).map(c => ({ t: c.time / 1000, o: String(c.open), h: String(c.high), l: String(c.low), c: String(c.close), v: String(c.volume) }));
  const fallbackFetch = async url => {
    const u = String(url);
    assert.ok(!u.includes('bingx'), 'no BingX call: ' + u);
    if (u.includes('fapi.binance.com')) return { ok: false, status: 451 };
    if (!u.includes('api.gateio.ws')) return { ok: false };
    if (u.includes('/tickers?contract=BTC_USDT')) return { ok: true, json: async () => [{ volume_24h_quote: '2000000000' }] };
    if (u.includes('/tickers?contract=ONLYGT_USDT')) return { ok: true, json: async () => [{ last: '100', mark_price: '100', change_percentage: '2.0', high_24h: '101', low_24h: '97', volume_24h_quote: '20000000', total_size: '800000', funding_rate: '0.00005' }] };
    if (u.includes('/contracts/ONLYGT_USDT')) return { ok: true, json: async () => ({ quanto_multiplier: '0.1' }) };
    if (u.includes('/candlesticks')) return { ok: true, json: async () => gateKl };
    if (u.includes('/trades')) return { ok: true, json: async () => [{ create_time_ms: 1_796_000_000_000, price: '100', size: -50 }, { create_time_ms: 1_796_000_000_100, price: '100', size: 30 }] };
    return { ok: false };
  };

  const advGt = await fetchAndAdviseSymbol({ symbol: 'ONLYGT', leverage: 3, fetchImpl: fallbackFetch, fetchCvdSrImpl: async () => null });
  assert.equal(advGt.ok, true);
  assert.equal(advGt.market.source, 'GATEIO');
  assert.equal(advGt.market.oiUSD, 8_000_000); // 800,000 contracts x 0.1 x $100
  assert.equal(advGt.market.price, 100);
  assert.match(formatTradeAdviceTelegram(advGt), /ONLYGTUSDT \(GATEIO\)/);
  const none = await fetchAndAdviseSymbol({ symbol: 'NOWHERE', leverage: 3, fetchImpl: async u => (String(u).includes('bingx') ? assert.fail('BingX') : { ok: false }), fetchCvdSrImpl: async () => null });
  assert.equal(none.ok, false); assert.match(none.message, /Binance·Gate\.io/);
});



