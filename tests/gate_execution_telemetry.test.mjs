import test from 'node:test';
import assert from 'node:assert/strict';
import {journalLine} from '../scalp_journal.mjs';

test('journalLine persists entry quote, submittedAt, executionMode, makerFallbackReason, and runnerTelemetry slippage', () => {
 const rec = journalLine({
  id: 't-runner-1',
  strategy: 'SCALP_REVERSAL',
  symbol: 'BTCUSDT',
  venueSymbol: 'BTC_USDT',
  direction: 'LONG',
  mode: 'LIVE',
  barAt: 1700000000000,
  openedAt: 1700000012000,
  closedAt: 1700000612000,
  plannedEntry: 100,
  checkedPrice: 100.05,
  entry: 100.05,
  firstEntryPrice: 100.1,
  avg: 100.1,
  filled: 10,
  qty: 10,
  leverage: 10,
  executionMode: 'MARKET',
  makerFallbackReason: 'POST_ONLY_REJECTED',
  latency: { orderSentAt: 1700000011200, orderDoneAt: 1700000012000 },
  entryQuote: { bid: 100.04, ask: 100.06, mid: 100.05, spreadBps: 2, at: 1700000011000 },
  closeReason: 'LADDER_RUNNER_TRAIL',
  closeMeta: {
   trailStop: 102.0,
   triggerPrice: 101.95,
   markPrice: 101.96,
   triggeredAt: 1700000611500,
   peakPrice: 102.31,
   bePrice: 100.28,
   trailPct: 0.3,
   peakRoePct: 22.1,
   step: 1,
   of: 4,
  },
  exitFills: [
   { at: 1700000300000, price: 101.0, qty: 2, kind: 'MAKER' },
   { at: 1700000612000, price: 101.8776, qty: 8, kind: 'MARKET' },
  ],
  estimate: { netUSD: 15.0, feeUSD: 1.0 },
 });

 assert.equal(rec.entry.submittedAt, 1700000011200);
 assert.equal(rec.entry.executionMode, 'MARKET');
 assert.equal(rec.entry.makerFallbackReason, 'POST_ONLY_REJECTED');
 assert.deepEqual(rec.entry.quote, { bid: 100.04, ask: 100.06, mid: 100.05, spreadBps: 2, at: 1700000011000 });

 assert.equal(rec.exit.closeMeta.trailStop, 102.0);
 assert.equal(rec.exit.closeMeta.triggerPrice, 101.95);
 assert.equal(rec.exit.runnerTelemetry.trailStop, 102.0);
 assert.equal(rec.exit.runnerTelemetry.triggerPrice, 101.95);
 assert.equal(rec.exit.runnerTelemetry.fillPrice, 101.8776);
 // LONG exit: (102.0 - 101.8776) / 102.0 * 10000 = +12.0 bp (worse for us)
 assert.equal(rec.exit.runnerTelemetry.slippageBpsVsTrailStop, 12);
 // vs triggerPrice 101.95: (101.95 - 101.8776) / 101.95 * 10000 = +7.1 bp
 assert.equal(rec.exit.runnerTelemetry.slippageBpsVsTrigger, 7.1);
});

test('journalLine computes positive slippageBps for worse SHORT runner fill', () => {
 const rec = journalLine({
  id: 't-runner-short',
  strategy: 'SCALP_REVERSAL',
  symbol: 'ETHUSDT',
  venueSymbol: 'ETH_USDT',
  direction: 'SHORT',
  mode: 'LIVE',
  barAt: 1700000000000,
  openedAt: 1700000010000,
  closedAt: 1700000310000,
  plannedEntry: 100,
  checkedPrice: 100,
  entry: 100,
  firstEntryPrice: 100,
  avg: 100,
  filled: 10,
  qty: 10,
  leverage: 10,
  closeReason: 'LADDER_RUNNER_TRAIL',
  closeMeta: { trailStop: 98.0, triggerPrice: 98.05, peakPrice: 97.7, bePrice: 99.8, triggeredAt: 1700000309500 },
  exitFills: [{ at: 1700000310000, price: 98.196, qty: 8, kind: 'MARKET' }],
  estimate: { netUSD: 12.0, feeUSD: 1.0 },
 });
 // SHORT exit: buying back higher (98.196 vs 98.0) => +20.0 bp worse
 assert.equal(rec.exit.runnerTelemetry.slippageBpsVsTrailStop, 20);
 assert.equal(rec.exit.runnerTelemetry.slippageBpsVsTrigger, 14.89);
});
