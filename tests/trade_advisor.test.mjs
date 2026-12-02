import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAdvisorSymbol, detectTrendStructure, buildTradeAdvice, formatTradeAdviceTelegram } from '../trade_advisor.mjs';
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

