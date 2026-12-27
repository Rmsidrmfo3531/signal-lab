import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computePremiumPct,
  parseUpbitDoors,
  parseBithumbDoors,
  isDoorShut,
  doorStatusLabel,
  KimchiPremiumMonitor,
  fetchKimchiHistory,
} from '../kimchi_premium.mjs';

const json = data => ({ ok: true, status: 200, json: async () => data });

test('parseUpbitDoors & parseBithumbDoors classify deposit/withdrawal suspension cleanly', () => {
  const up = parseUpbitDoors([
    { currency: 'BTC', wallet_state: 'working' },
    { currency: 'WLD', wallet_state: 'paused' },
    { currency: 'XRP', wallet_state: 'deposit_only' },
    { currency: 'ETH', wallet_state: 'paused' },
    { currency: 'ETH', wallet_state: 'working' }, // multi-network: open on another network
  ]);
  assert.equal(isDoorShut(up.BTC), false);
  assert.equal(isDoorShut(up.WLD), true);
  assert.equal(doorStatusLabel(up.WLD), '입출금 중단');
  assert.equal(isDoorShut(up.XRP), true);
  assert.equal(doorStatusLabel(up.XRP), '출금 중단');
  assert.equal(isDoorShut(up.ETH), false, 'multi-network open overrides paused');

  const bt = parseBithumbDoors({
    data: {
      BTC: { deposit_status: 1, withdrawal_status: 1 },
      SOL: { deposit_status: 0, withdrawal_status: 1 },
    },
  });
  assert.equal(isDoorShut(bt.BTC), false);
  assert.equal(isDoorShut(bt.SOL), true);
  assert.equal(doorStatusLabel(bt.SOL), '입금 중단');
  assert.equal(Math.round(computePremiumPct(150_000_000, 100_000, 1400) * 100) / 100, 7.14);
});

test('KimchiPremiumMonitor filters blocked coins, re-verifies orderbook, and fires spike & target alerts cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sig-kimchi-'));
  let clock = Date.parse('2026-12-27T04:00:00Z');
  let wldUpbitPx = 1430; // ~2.14% premium at 1400 FX, $1 global
  let wldBookBid = 1430, wldBookAsk = 1430;
  let blockedCoinPx = 1600; // huge +14.3% premium, but deposit/withdrawal suspended
  const sent = [];

  const mockFetcher = async url => {
    const u = String(url);
    if (u.includes('api.upbit.com/v1/ticker/all')) {
      return json([
        { market: 'KRW-USDT', trade_price: 1410, trade_timestamp: clock },
        { market: 'KRW-WLD', trade_price: wldUpbitPx, trade_timestamp: clock, acc_trade_price_24h: 9e10 },
        { market: 'KRW-LOCK', trade_price: blockedCoinPx, trade_timestamp: clock, acc_trade_price_24h: 1e10 },
      ]);
    }
    if (u.includes('api.upbit.com/v1/orderbook')) {
      return json([
        { market: 'KRW-WLD', orderbook_units: [{ bid_price: wldBookBid, ask_price: wldBookAsk }] },
      ]);
    }
    if (u.includes('ccx.upbit.com/api/v1/status/wallet')) {
      return json([
        { currency: 'WLD', wallet_state: 'working' },
        { currency: 'LOCK', wallet_state: 'paused' },
      ]);
    }
    if (u.includes('api.bithumb.com/public/orderbook/ALL_KRW')) {
      return json({ data: { timestamp: String(clock), payment_currency: 'KRW' } });
    }
    if (u.includes('api.bithumb.com/public/assetsstatus/ALL')) {
      return json({ data: {} });
    }
    if (u.includes('data-api.binance.vision/api/v3/ticker/bookTicker')) {
      return json([
        { symbol: 'WLDUSDT', bidPrice: '0.999', askPrice: '1.001' },
        { symbol: 'LOCKUSDT', bidPrice: '0.999', askPrice: '1.001' },
      ]);
    }
    if (u.includes('api.coinbase.com/v2/exchange-rates')) {
      return json({ data: { rates: { KRW: '1400' } } });
    }
    return json({ result: { list: [] }, data: [] });
  };

  try {
    const mon = new KimchiPremiumMonitor({
      directory: dir,
      fetcher: mockFetcher,
      now: () => clock,
      alertsEnabled: true,
      sendAlert: async (text, meta) => { sent.push({ text, meta }); },
    });

    // Build 1h median baseline (>= 15m span, >= 3 samples)
    for (let i = 0; i < 4; i++) {
      await mon.pollOnce();
      clock += 6 * 60_000;
    }
    const view1 = mon.getView();
    assert.equal(view1.blockedCount, 1, 'LOCK is counted as blocked');
    assert.equal(view1.rows.some(r => r.symbol === 'LOCK'), false, 'LOCK is excluded by default');
    assert.equal(sent.length, 0);

    // Case 1: Ticker spikes to +7.14% (+5%p jump), but orderbook stays at 1430 -> aborted!
    wldUpbitPx = 1500;
    wldBookBid = 1430; wldBookAsk = 1430;
    const rFake = await mon.pollOnce();
    assert.equal(rFake.alerts.length, 0, 'stale last-trade spike must be aborted when orderbook disagrees');

    // Case 2: Both ticker and live orderbook jump to 1500 -> spike alert fires!
    wldBookBid = 1499; wldBookAsk = 1501;
    mon.addTarget({ exchange: 'upbit', symbol: 'WLD', direction: 'above', pct: 6.5, basis: 'bank' });
    clock += 60_000;
    const rReal = await mon.pollOnce();
    assert.equal(rReal.alerts.length, 2, 'fires both target hit and spike alert');
    assert.ok(sent.some(s => s.text.includes('김프 목표 도달') && s.text.includes('WLD')));
    assert.ok(sent.some(s => s.text.includes('김프 급등') && s.text.includes('WLD')));
    assert.equal(mon.getView().targets.length, 0, 'one-shot target deleted after trigger');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fetchKimchiHistory aligns Upbit candles, Binance klines, and Coinbase historic USD/KRW', async () => {
  const t0 = Date.parse('2026-12-27T00:00:00Z');
  const mockFetcher = async url => {
    const u = String(url);
    if (u.includes('api.upbit.com/v1/candles/minutes/60')) {
      return json([
        { candle_date_time_utc: '2026-12-27T01:00:00', trade_price: 147_000_000 },
        { candle_date_time_utc: '2026-12-27T00:00:00', trade_price: 144_200_000 },
      ]);
    }
    if (u.includes('data-api.binance.vision/api/v3/klines')) {
      return json([
        [t0, '100000', '100500', '99500', '100000'],
        [t0 + 3600_000, '100000', '101000', '99800', '100000'],
      ]);
    }
    if (u.includes('api.coinbase.com/v2/prices/USDC-KRW/historic')) {
      return json({
        data: {
          prices: [
            { time: String(t0 / 1000), price: '1400' },
            { time: String((t0 + 3600_000) / 1000), price: '1400' },
          ],
        },
      });
    }
    throw Error('unexpected ' + u);
  };
  const h = await fetchKimchiHistory({ exchange: 'upbit', symbol: 'BTC', span: '7d', basis: 'bank', fetcher: mockFetcher, now: () => t0 + 7200_000 });
  assert.equal(h.ok, true);
  assert.equal(h.points.length, 2);
  assert.equal(h.points[0].premiumPct, 3);
  assert.equal(h.points[1].premiumPct, 5);
  assert.equal(h.summary.latest, 5);
  assert.equal(h.summary.min, 3);
  assert.equal(h.summary.max, 5);
});
