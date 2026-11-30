import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  detectBearishSweepDivergence,
  formatSweepDivAlert,
  SweepDivAlertMonitor,
} from '../sweep_div_alerts.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'signal-lab-sweep-div-'));

/**
 * Construct a deterministic 220-bar candle series with:
 *  - Optional downtrend (below EMA200) or uptrend (above EMA200)
 *  - Strong earlier rally peaking at bar `pivIdx` with high RSI (~78)
 *  - Pullback then weaker rally sweeping above `pivIdx` high on the final closed bar, closing bearish below `pivIdx` high with lower RSI (~62)
 */
function makeSweepDivSeries({ belowEma200 = true, withSweep = true, withDiv = true, bearishClose = true, intervalMs = 4 * 3600_000 } = {}) {
  const start = 1790000000000;
  const bars = [];
  let px = belowEma200 ? 150 : 60;
  for (let i = 0; i < 190; i++) {
    px = belowEma200 ? Math.max(95, px - 0.25) : px + 0.2;
    const o = px;
    const c = px + (i % 2 === 0 ? 0.2 : -0.2);
    bars.push({ t: start + i * intervalMs, o, h: Math.max(o, c) + 0.5, l: Math.min(o, c) - 0.5, c });
  }
  const base = bars.at(-1).c; // ~102.5 (below EMA200 ~120) or ~98 (above EMA200 ~82)
  // Sharp impulse up to form high-RSI pivot high at index 200
  for (let k = 1; k <= 10; k++) {
    const o = base + (k - 1) * 1.1;
    const c = base + k * 1.1;
    bars.push({ t: start + bars.length * intervalMs, o, h: c + 0.4, l: o - 0.2, c });
  }
  const pivHigh = bars.at(-1).h; // strong pivot high
  // Pullback 8 bars to cool RSI
  for (let k = 1; k <= 8; k++) {
    const prev = bars.at(-1).c;
    const c = prev - 0.75;
    bars.push({ t: start + bars.length * intervalMs, o: prev, h: prev + 0.2, l: c - 0.2, c });
  }
  // Slower grind back up toward pivHigh (lower RSI than first peak if withDiv=true)
  const target = withDiv ? pivHigh - 0.6 : pivHigh + 10;
  const steps = 6;
  const curStart = bars.at(-1).c;
  for (let k = 1; k <= steps; k++) {
    const prev = bars.at(-1).c;
    const c = curStart + ((target - curStart) * k) / steps;
    const wobble = (withDiv && k % 2 === 0) ? -0.35 : 0.1;
    const close = c + wobble;
    bars.push({ t: start + bars.length * intervalMs, o: prev, h: Math.max(prev, close) + 0.2, l: Math.min(prev, close) - 0.2, c: close });
  }
  // Final sweep candle
  const lastC = bars.at(-1).c;
  const sweepHigh = withSweep ? pivHigh + 0.9 : pivHigh - 0.5;
  const closePx = bearishClose ? pivHigh - 0.8 : pivHigh + 0.5;
  const openPx = bearishClose ? Math.max(lastC, closePx + 0.6) : Math.min(lastC, closePx - 0.5);
  bars.push({
    t: start + bars.length * intervalMs,
    o: openPx,
    h: sweepHigh,
    l: Math.min(openPx, closePx) - 0.2,
    c: closePx,
  });
  return { bars, now: bars.at(-1).t + intervalMs + 1000 };
}

test('detectBearishSweepDivergence detects 4H TOP (below EMA200) and STRONG (above EMA200) setups and rejects invalid candles', () => {
  const topCase = makeSweepDivSeries({ belowEma200: true });
  const sigTop = detectBearishSweepDivergence(topCase.bars, { symbol: 'BTCUSDT', timeframe: '4h', now: topCase.now });
  assert.ok(sigTop, 'should detect 4H high sweep + RSI bearish divergence below EMA200');
  assert.equal(sigTop.direction, 'SHORT');
  assert.equal(sigTop.tier, 'TOP');
  assert.equal(sigTop.belowEma200, true);
  assert.ok(sigTop.rsiPrev - sigTop.rsiNow >= 2.5);
  assert.ok(sigTop.sweepHigh > sigTop.sweepLevel);
  assert.ok(sigTop.close < sigTop.sweepLevel);
  assert.ok(sigTop.stopRef > sigTop.entryRef && sigTop.tp2rRef < sigTop.entryRef);

  const msg = formatSweepDivAlert(sigTop);
  assert.match(msg, /⚡📉 <b>BTCUSDT · 4H 고점 스윕 \+ RSI 다이버전스 \(숏 참고\)<\/b>/);
  assert.match(msg, /⭐ 최우수/);
  assert.match(msg, /EMA200 아래 하락추세/);
  assert.match(msg, /자동 진입 없음/);
  assert.doesNotMatch(msg, /<pre>|<code>|<blockquote>/);

  const aboveCase = makeSweepDivSeries({ belowEma200: false });
  const sigAbove = detectBearishSweepDivergence(aboveCase.bars, { symbol: 'ETHUSDT', timeframe: '4h', now: aboveCase.now });
  assert.ok(sigAbove, 'should detect 4H setup above EMA200 as STRONG');
  assert.equal(sigAbove.tier, 'STRONG');
  assert.equal(sigAbove.belowEma200, false);

  const noSweep = makeSweepDivSeries({ belowEma200: true, withSweep: false });
  assert.equal(detectBearishSweepDivergence(noSweep.bars, { symbol: 'BTCUSDT', timeframe: '4h', now: noSweep.now }), null);

  const bullishClose = makeSweepDivSeries({ belowEma200: true, bearishClose: false });
  assert.equal(detectBearishSweepDivergence(bullishClose.bars, { symbol: 'BTCUSDT', timeframe: '4h', now: bullishClose.now }), null);
});

test('SweepDivAlertMonitor deduplicates alerts per candle, persists across restarts, and sends test alerts cleanly', async () => {
  const dir = tmp();
  try {
    const sent = [];
    const { bars, now } = makeSweepDivSeries({ belowEma200: true });
    const monitor = new SweepDivAlertMonitor({
      directory: dir,
      now: () => now,
      sendText: async text => { sent.push(text); return { ok: true }; },
    });

    const r1 = await monitor.evaluateSeries({ symbol: 'SOLUSDT', timeframe: '4h', series: bars, now });
    assert.equal(r1.sent, true);
    assert.equal(sent.length, 1);
    assert.equal(monitor.status().recentAlerts.length, 1);

    // Same candle re-evaluated -> deduped
    const r2 = await monitor.evaluateSeries({ symbol: 'SOLUSDT', timeframe: '4h', series: bars, now: now + 60_000 });
    assert.equal(r2.sent, false);
    assert.equal(r2.deduped, true);
    assert.equal(sent.length, 1);

    // Reloaded monitor preserves state & deduplication
    const reloaded = new SweepDivAlertMonitor({
      directory: dir,
      now: () => now + 120_000,
      sendText: async text => { sent.push(text); return { ok: true }; },
    });
    assert.equal(reloaded.status().recentAlerts.length, 1);
    const r3 = await reloaded.evaluateSeries({ symbol: 'SOLUSDT', timeframe: '4h', series: bars, now: now + 120_000 });
    assert.equal(r3.sent, false);
    assert.equal(r3.deduped, true);

    // Test alert works cleanly
    const tRes = await reloaded.sendTestAlert({ symbol: 'BTCUSDT', now });
    assert.equal(tRes.ok, true);
    assert.equal(sent.length, 2);
    assert.match(sent[1], /\[테스트\]/);
    assert.doesNotMatch(sent[1], /<pre>|<code>|<blockquote>/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TESTNET SWEEP_DIV executes as its own separate category (fixed SL + 2R TP, never TRADER_LADDER, never LIVE) and renders 스윕·다이버전스 UI badge', async () => {
  const { ScalpExecutor, scalpExecConfig, SCALP_KINDS, SCALP_TRIGGERS } = await import('../scalp_executor.mjs');
  const { testnetStats } = await import('../live_overview.mjs');
  const { scalpBadge, scalpPositionCardHTML, testnetSummaryHTML } = await import('../public/live_control.js');

  const dir = tmp();
  try {
    const orders = [];
    const client = {
      mode: 'TESTNET',
      contracts: async () => [{ symbol: 'BTC-USDT', tickSize: '0.1', quantityStep: '0.001', minQuantityBase: '0.001', minNotionalUSDT: '5', takerFeeRate: 0.0005 }],
      positionMode: async () => ({ dualSidePosition: 'true' }),
      leverage: async () => ({ maxShortLeverage: 50, maxLongLeverage: 50 }),
      setLeverage: async () => ({}),
      setMarginType: async () => ({ marginType: 'CROSSED' }),
      marginType: async () => ({ marginType: 'CROSSED' }),
      balance: async () => ({ balance: { equity: '3000', availableMargin: '2800' } }),
      price: async () => ({ price: '61850' }),
      positions: async () => [],
      openOrders: async () => [],
      placeOrder: async o => {
        orders.push(o);
        return { order: { orderId: `ord-${orders.length}`, executedQty: String(o.quantity || '0.02'), avgPrice: '61850', status: 'FILLED' } };
      },
      cancelOrder: async () => ({}),
      getOrder: async () => ({}),
    };

    const now = 1796000000000;
    const contractMap = new Map([
      ['BTCUSDT', { symbol: 'BTCUSDT', venueSymbol: 'BTC-USDT', tradable: true, tickSize: '0.1', quantityStep: '0.001', minQuantityBase: '0.001', minNotionalUSDT: '5', takerFeeRate: 0.0005 }],
    ]);
    const ex = new ScalpExecutor({
      directory: dir,
      client,
      contracts: async () => contractMap,
      priceOf: async () => 61850,
      config: { ...scalpExecConfig({ SCALP_EXEC_MODE: 'TESTNET', SCALP_STOP_LOSS: 'off' }), makerEntry: false, btcGuard: false, squeezeGuard: false, trendMode: 'off' },
      now: () => now,
      balance: async () => ({ equity: 3000, available: 2800 }),
    });
    ex.arm();

    const sig = {
      ok: true, symbol: 'BTCUSDT', displaySymbol: 'BTCUSDT', timeframe: '4h', tfLabel: '4H',
      direction: 'SHORT', tier: 'TOP', barTime: now - 60_000,
      close: 61850, sweepHigh: 62480, sweepLevel: 62169,
      rsiNow: 61.4, rsiPrev: 69.8, rsiDrop: 8.4,
      ema200: 63200, belowEma200: true, atr: 620,
      entryRef: 61850, stopRef: 62976, tp2rRef: 59598, riskPct: 1.82,
    };

    // 1) WATCH tier is filtered out by default
    const filtered = await ex.considerSweepSignal({ ...sig, tier: 'WATCH' });
    assert.equal(filtered.entered, false);
    assert.equal(filtered.reason, 'SWEEP_DIV_TIER_FILTERED');

    // 2) TOP tier enters on TESTNET with separate SWEEP_DIV kind/trigger, fixed SL + 2R TP, CURRENT management (NOT TRADER_LADDER)
    const entered = await ex.considerSweepSignal(sig);
    assert.equal(entered.entered, true, JSON.stringify(entered));
    assert.equal(ex.store.open.length, 1);
    const p = ex.store.open[0];
    assert.equal(p.kind, SCALP_KINDS.SWEEP);
    assert.equal(p.trigger, SCALP_TRIGGERS.SWEEP);
    assert.equal(p.management, 'CURRENT');
    assert.equal(p.stopLossEnabled, true);
    assert.equal(p.leverage, 5);
    assert.equal(p.interval, '4h');
    assert.ok(p.sweepDiv && p.sweepDiv.tier === 'TOP');

    // 3) LIVE mode strictly refuses considerSweepSignal
    const liveEx = new ScalpExecutor({
      directory: dir,
      filename: 'live-sweep.json',
      client: { ...client, mode: 'LIVE' },
      config: { ...scalpExecConfig({ SCALP_EXEC_MODE: 'TESTNET' }), mode: 'LIVE', allowLive: true },
      now: () => now,
    });
    const liveRefused = await liveEx.considerSweepSignal(sig);
    assert.equal(liveRefused.entered, false);
    assert.equal(liveRefused.reason, 'SCALP_TESTNET_ONLY');

    // 4) UI badge, position card, and summary breakdown clearly distinguish 스윕·다이버전스 from 단타·급변
    assert.match(scalpBadge('SWEEP_DIV', 'SWEEP_DIV'), /tn-scalp-sweep.*스윕·다이버전스/);
    assert.doesNotMatch(scalpBadge('SWEEP_DIV', 'SWEEP_DIV'), /단타·급변/);
    const cardHtml = scalpPositionCardHTML(p);
    assert.match(cardHtml, /스윕·다이버전스/);
    assert.match(cardHtml, /4H ⭐ 최우수/);
    assert.match(cardHtml, /EMA200 아래 하락추세/);
    assert.match(cardHtml, /2R 고정 익절/);

    const st = testnetStats({
      records: [],
      mode: null,
      scalpStats: {
        trades: 5, wins: 4, grossProfitUSD: 90, grossLossUSD: 20, netUSD: 70,
        byTrigger: {
          SCAN: { trades: 3, wins: 3, grossProfitUSD: 40, grossLossUSD: 0, netUSD: 40 },
          SWEEP_DIV: { trades: 2, wins: 1, grossProfitUSD: 50, grossLossUSD: 20, netUSD: 30 },
        },
      },
    });
    assert.equal(st.sweepDiv.trades, 2);
    assert.equal(st.sweepDiv.netUSD, 30);
    const sumHtml = testnetSummaryHTML(st, { scalpOnly: true });
    assert.match(sumHtml, /단타·급변.*3건/);
    assert.match(sumHtml, /스윕·다이버전스.*2건/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
