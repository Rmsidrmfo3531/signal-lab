import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ScalpExecutor, scalpExecConfig, scalpLiveExecConfig} from '../scalp_executor.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'scalp-vst-fix-'));
const I = 5 * 60_000;
const T0 = Date.parse('2026-12-09T12:15:00Z'); // 21:15 KST

function mkTestnetExec({dir, now, client, priceOf, markOf}) {
  return new ScalpExecutor({
    config: {...scalpExecConfig({}), mode: 'TESTNET'},
    client,
    contracts: async () => new Map(),
    tickers: async () => [],
    candles: async () => [],
    trendCandles: async () => [],
    zoneCandles: async () => [],
    priceOf,
    markOf,
    balance: async () => ({equity: 18000, available: 17000}),
    now,
    directory: dir,
    log: () => {},
  });
}

test('TESTNET VST: liveStatus keeps VST exchangePosition.markPrice and #finish uses VST venue mark instead of diverged mainnet priceOf when fills are empty', async () => {
  const dir = tmp();
  try {
    let clock = T0;
    let openOnVenue = true;
    const vstMark = 0.1207;
    const mainnetPrice = 0.1551; // diverged +28.5% live mainnet price

    const client = {
      mode: 'TESTNET',
      positions: async () => openOnVenue ? [{
        symbol: 'ALLO-USDT', positionSide: 'SHORT', positionAmt: '65535',
        avgPrice: '0.1204', markPrice: String(vstMark), unrealizedProfit: '-19.66', initialMargin: '788.98',
      }] : [],
      openOrders: async () => ({orders: []}),
      // BingX VST returns empty executedQty/avgPrice on close
      getOrder: async () => ({order: {status: 'FILLED', executedQty: '', avgPrice: ''}}),
      cancelOrder: async () => ({}),
      placeOrder: async () => ({order: {orderId: '999', status: 'FILLED', executedQty: '', avgPrice: ''}}),
    };

    const ex = mkTestnetExec({
      dir,
      now: () => clock,
      client,
      priceOf: async () => mainnetPrice,
      markOf: async () => 0.171, // diverged mainnet ticker
    });

    // Seed an open VST ladder position right before reconcile.
    ex.store.open.push({
      id: 'allo-vst-1', symbol: 'ALLOUSDT', venueSymbol: 'ALLO-USDT', direction: 'SHORT', hedge: true,
      status: 'OPEN', management: 'TRADER_LADDER', leverage: 10, quantityStep: 1, tickSize: 0.00001,
      openedAt: T0, createdAt: T0, entry: 0.1204, avg: 0.1204, filled: 65535, size: 65535,
      stopIds: [], tpOrderIds: [], exitIds: ['999'], parts: [65535, 0, 0], initialStop: 0.1294,
      takerRate: 0.0006, stopLossEnabled: false,
      ladder: {units: [2, 2, 4, 6], filled: 4, size: 65535, avg: 0.1204, lastFill: 0.1207, spacingPct: 3, tpNetPct: 0.8, finalLineRoePct: 75, maxHoldMin: 1440, fullStepMaxHoldMin: 480, reserveRiskUSD: 620.46, fills: [{step: 1, units: 2, qty: 65535, price: 0.1204, at: T0}], state: 'COMPLETE'},
    });

    // Reconcile reads VST mark 0.1207 into exchangePosition.
    clock += 5000;
    await ex.reconcile();
    const p = ex.store.open[0];
    assert.equal(p.exchangePosition.markPrice, vstMark);

    // liveStatus must NOT overwrite VST mark/unrealized/excursion with mainnet markOf (0.171).
    const st = await ex.liveStatus();
    assert.equal(st.positions[0].mark, vstMark);
    assert.equal(p.mark, vstMark);
    assert.ok((p.excursion?.maePct ?? 0) > -5, `expected VST maePct near 0, got ${p.excursion?.maePct}`);

    // Close on VST (2 reconciles with 0 position size, empty getOrder fills).
    openOnVenue = false;
    clock += 5000;
    await ex.reconcile();
    clock += 5000;
    await ex.reconcile();

    assert.equal(ex.store.open.length, 0);
    assert.equal(ex.store.closed.length, 1);
    const closed = ex.store.closed[0];
    // Gross on VST mark: -(0.1207 - 0.1204) * 65535 = -$19.66; fees ~$9.48 => ~$ -29.14 (NOT -$2,284!)
    assert.ok(closed.netUSD > -40 && closed.netUSD < -10, `expected VST-based estimate around -$29, got ${closed.netUSD}`);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('TESTNET VST #settle: settles zero-PnL fee-only VST close (TRADING_FEE + FUNDING_FEE, no REALIZED_PNL) on final retry', async () => {
  const dir = tmp();
  try {
    let clock = T0;
    const closedAt = T0 + 10_000;
    const client = {
      mode: 'TESTNET',
      positions: async () => [],
      income: async () => ({
        data: [
          {symbol: 'ALLO-USDT', incomeType: 'TRADING_FEE', income: '-2.5505', time: String(T0 + 1000)},
          {symbol: 'ALLO-USDT', incomeType: 'FUNDING_FEE', income: '0.1089', time: String(T0 + 5000)},
          {symbol: 'ALLO-USDT', incomeType: 'TRADING_FEE', income: '-1.0000', time: String(closedAt)},
        ],
      }),
    };

    const ex = mkTestnetExec({dir, now: () => clock, client, priceOf: async () => 0.15, markOf: async () => 0.15});
    ex.store.closed.push({
      id: 'allo-fee-only', symbol: 'ALLOUSDT', venueSymbol: 'ALLO-USDT', direction: 'SHORT',
      status: 'CLOSED', createdAt: T0, openedAt: T0, closedAt, closeReason: 'LADDER_MAX_HOLD',
      avg: 0.1204, filled: 65535, leverage: 10, netUSD: -29.14, netSource: 'ESTIMATE',
    });

    clock = closedAt + 160_000;
    // First 3 tries wait in case REALIZED_PNL lags; 4th (final) retry accepts fee-only zero-PnL VST settlement.
    for (let i = 0; i < 3; i++) {
      await ex.reconcile();
      assert.equal(ex.store.closed[0].netSource, 'ESTIMATE', `try ${i + 1} still waits for REALIZED_PNL`);
    }
    await ex.reconcile();
    const x = ex.store.closed[0];
    assert.equal(x.netSource, 'EXCHANGE');
    assert.deepEqual(x.realized, {source: 'EXCHANGE', pnlUSD: 0, feeUSD: -3.5505, fundingUSD: 0.1089, netUSD: -3.4416});
    assert.equal(x.netUSD, -3.4416);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('TESTNET one-time migration repairs corrupted ALLOUSDT VST -$2,284.24 record in both store and journal without touching LIVE or other trades', () => {
  const dir = tmp();
  try {
    const storeFile = path.join(dir, 'scalp-store.json');
    const journalFile = path.join(dir, 'scalp-journal.jsonl');
    const badClosed = {
      id: 'allo-bad-1', symbol: 'ALLOUSDT', venueSymbol: 'ALLO-USDT', direction: 'SHORT',
      status: 'CLOSED', openedAt: 1796818539931, createdAt: 1796818539931, closedAt: 1796861124833,
      closeReason: 'LADDER_MAX_HOLD', avg: 0.1204, filled: 65535, leverage: 10,
      initialRiskUSD: 620.46, netUSD: -2284.2412, netSource: 'ESTIMATE', journaled: true,
    };
    const goodClosed = {
      id: 'zro-ok-1', symbol: 'ZROUSDT', venueSymbol: 'ZRO-USDT', direction: 'LONG',
      status: 'CLOSED', openedAt: 1796826935923, createdAt: 1796826935923, closedAt: 1796833023230,
      closeReason: 'LADDER_RUNNER_TRAIL', avg: 2.0, filled: 100, leverage: 10,
      netUSD: 40.0121, netSource: 'ESTIMATE', journaled: true,
    };
    fs.writeFileSync(storeFile, JSON.stringify({version: 1, strategy: 'SCALP_REVERSAL', open: [], closed: [goodClosed, badClosed], events: [], skips: [], skipCounts: {}, sent: []}));

    const jGood = {id: 'zro-ok-1', symbol: 'ZROUSDT', direction: 'LONG', entry: {at: 1796826935923}, exit: {at: 1796833023230, reason: 'LADDER_RUNNER_TRAIL'}, pnl: {netUSD: 40.0121, netSource: 'ESTIMATE'}};
    const jBad = {id: 'allo-bad-1', symbol: 'ALLOUSDT', direction: 'SHORT', entry: {at: 1796818539931}, exit: {at: 1796861124833, reason: 'LADDER_MAX_HOLD'}, pnl: {estimate: {source: 'ESTIMATE', pnlUSD: -2273.4094, feeUSD: -10.8318, netUSD: -2284.2412}, realized: null, netUSD: -2284.2412, netSource: 'ESTIMATE', feeUSD: -10.8318, riskUSDActual: 620.46, r: -3.6815}};
    fs.writeFileSync(journalFile, `${JSON.stringify(jGood)}\n${JSON.stringify(jBad)}\n`);

    const ex = mkTestnetExec({dir, now: () => 1796862000000, client: {mode: 'TESTNET'}, priceOf: async () => 0.15, markOf: async () => 0.15});

    // Store & journal both repaired; cumulative netUSD healed from -$2,244 to +$36.57!
    const fixedStore = ex.store.closed.find(x => x.id === 'allo-bad-1');
    assert.equal(fixedStore.netSource, 'EXCHANGE');
    assert.equal(fixedStore.netUSD, -3.4416);
    assert.deepEqual(fixedStore.realized, {source: 'EXCHANGE', pnlUSD: 0, feeUSD: -3.5505, fundingUSD: 0.1089, netUSD: -3.4416});
    assert.equal(ex.store.migrations.repairAlloVst1796818539, true);

    const jLines = fs.readFileSync(journalFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const fixedJ = jLines.find(x => x.id === 'allo-bad-1');
    assert.equal(fixedJ.pnl.netSource, 'EXCHANGE');
    assert.equal(fixedJ.pnl.netUSD, -3.4416);
    assert.equal(fixedJ.pnl.feeUSD, -3.5505);
    assert.equal(fixedJ.pnl.fundingUSD, 0.1089);
    assert.equal(ex.stats().netUSD, +(40.0121 - 3.4416).toFixed(2));
    assert.equal(jLines.find(x => x.id === 'zro-ok-1').pnl.netUSD, 40.0121);

    // LIVE mode must never run this TESTNET-only migration.
    const liveDir = tmp();
    try {
      fs.writeFileSync(path.join(liveDir, 'scalp-store-live.json'), JSON.stringify({version: 1, strategy: 'SCALP_REVERSAL', open: [], closed: [badClosed], events: [], skips: [], skipCounts: {}, sent: []}));
      const liveEx = new ScalpExecutor({
        config: {...scalpLiveExecConfig({}), mode: 'LIVE', allowLive: true},
        fileName: 'scalp-store-live.json', journalFileName: 'scalp-journal-live.jsonl',
        client: {mode: 'LIVE'}, contracts: async () => new Map(), tickers: async () => [], candles: async () => [],
        priceOf: async () => 0.15, markOf: async () => 0.15, balance: async () => ({equity: 900, available: 900}),
        now: () => 1796862000000, directory: liveDir, log: () => {},
      });
      assert.equal(liveEx.store.closed[0].netUSD, -2284.2412, 'LIVE mode untouched');
    } finally {
      fs.rmSync(liveDir, {recursive: true, force: true});
    }
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
