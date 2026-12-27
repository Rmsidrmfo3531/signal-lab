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
  KIMCHI_SPANS,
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

// ---- a made-up pair of worlds: Upbit against Binance, a minute at a time --------------------------------------------------
function world() { return { t: Date.parse('2026-12-27T00:00:00Z'), krw: {}, usd: {}, doors: {}, doorHttp: 200, books: 0 }; }
const worldFetcher = w => async url => {
  const u = String(url);
  if (u.includes('upbit.com/v1/ticker/all')) return json([...Object.entries(w.krw).map(([s, p]) => ({ market: `KRW-${s}`, trade_price: p, trade_timestamp: w.t })), { market: 'KRW-USDT', trade_price: 1400, trade_timestamp: w.t }]);
  if (u.includes('upbit.com/v1/orderbook')) { w.books++; return json(new URL(u).searchParams.get('markets').split(',').map(m => ({ market: m, orderbook_units: [{ bid_price: w.krw[m.slice(4)], ask_price: w.krw[m.slice(4)] }] }))); }
  if (u.includes('ccx.upbit.com')) return w.doorHttp === 200 ? json(Object.entries(w.doors).map(([currency, wallet_state]) => ({ currency, wallet_state }))) : { ok: false, status: w.doorHttp, json: async () => ({}) };
  if (u.includes('api.bithumb.com')) return json({ data: {} });
  if (u.includes('bookTicker')) return json(Object.entries(w.usd).map(([s, p]) => ({ symbol: `${s}USDT`, bidPrice: p, askPrice: p })));
  if (u.includes('exchange-rates')) return json({ data: { rates: { KRW: '1400' } } });
  return json({ result: { list: [] }, data: [] });
};
function monitor(w, options = {}) {
  const sent = [];
  const mon = new KimchiPremiumMonitor({ fetcher: worldFetcher(w), now: () => w.t, alertsEnabled: true, sendAlert: async text => { sent.push(text); return { sent: true }; }, ...options });
  const run = async (minutes, step = 1) => { for (let i = 0; i < minutes; i += step) { w.t += step * 60_000; await mon.pollOnce(); } };
  return { mon, sent, run };
}

test('a coin that was told of, went back to usual and jumps again is told of again; while it stays up it is not', async () => {
  const w = world(); w.krw.AAA = 1400; w.usd.AAA = 1; w.doors.AAA = 'working';
  const { sent, run } = monitor(w);
  await run(30); w.krw.AAA = 1470; await run(20);
  assert.equal(sent.length, 1, 'once while it is up');
  w.krw.AAA = 1400; await run(180); w.krw.AAA = 1470; await run(1);
  assert.equal(sent.length, 2, 'the next jump is news');
});

test('deposits and withdrawals that could not be read are "not known", never "normal"', async () => {
  const w = world(); w.krw.AAA = 1400; w.usd.AAA = 1; w.doors.AAA = 'working';
  const { mon, sent, run } = monitor(w);
  await run(1); assert.equal(mon.getView().rows[0].doorLabel, '정상');
  w.doors.AAA = 'paused'; w.doorHttp = 403;
  await run(40); assert.equal(mon.getView().rows[0].doorLabel, '입출금 확인 불가'); assert.equal(mon.getView().doorsStatus.upbitKnown, false);
  w.krw.AAA = 1500; await run(1); assert.match(sent.at(-1), /입출금: 입출금 확인 불가/);
  w.doorHttp = 200; await run(20); assert.equal(mon.getView({ includeBlocked: true }).rows[0].doorLabel, '입출금 중단');
});

test('more than twenty coins at once are one message with the right number', async () => {
  const w = world(); for (let i = 0; i < 120; i++) { w.krw[`C${i}`] = 1400; w.usd[`C${i}`] = 1; w.doors[`C${i}`] = 'working'; }
  const { sent, run } = monitor(w);
  await run(30); for (let i = 0; i < 55; i++) w.krw[`C${i}`] = 1470 + i / 10;
  await run(2, 0.25);
  assert.equal(sent.length, 1); assert.match(sent[0], /55개 코인 급등/);
});

test('nothing is read while there is no alert to give and nobody looks; a target that Telegram refused stays', async () => {
  const w = world(); w.krw.AAA = 1500; w.usd.AAA = 1; w.doors.AAA = 'working'; let up = false;
  const { mon, run } = monitor(w, { alertsEnabled: false, sendAlert: async () => ({ sent: up, bundled: false }) });
  assert.equal(mon.wanted(), false); mon.seen(); assert.equal(mon.wanted(), true); w.t += 3 * 60_000; assert.equal(mon.wanted(), false);
  mon.addTarget({ exchange: 'upbit', symbol: 'AAA', direction: 'above', pct: 5 }); assert.equal(mon.wanted(), true);
  await run(1); assert.equal(mon.targets.length, 1, 'not told yet'); up = true; await run(1); assert.equal(mon.targets.length, 0);
});

test('the chart: same price on both sides is 0% on every span and exchange, over the whole span', async () => {
  const H = 3600_000, D = 24 * H, now = Date.parse('2026-12-27T05:20:00Z');
  const price = t => 100 * (1 + 0.3 * Math.sin(t / (17 * H)));
  const day = { 'api.upbit.com': 0, 'api.bithumb.com': 15 * H }, zone = { 'api.upbit.com': 'Z', 'api.bithumb.com': '+09:00' };
  const fetcher = async url => {
    const u = new URL(url), q = u.searchParams;
    if (u.host in day) {
      const m = u.pathname.match(/minutes\/(\d+)/), step = m ? m[1] * 60_000 : D, shift = m ? 0 : day[u.host], to = q.get('to') ? Date.parse(q.get('to') + zone[u.host]) : now, out = [];
      let t = Math.floor((to - 1 - shift) / step) * step + shift;
      for (let i = 0; i < Math.min(200, Number(q.get('count'))); i++, t -= step) out.push({ candle_date_time_utc: new Date(t).toISOString().slice(0, 19), trade_price: price(Math.min(now, t + step)) * 1400 });
      return json(out);
    }
    if (u.host === 'data-api.binance.vision') {
      const step = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '1h': H, '4h': 4 * H, '1d': D }[q.get('interval')], shift = step === D && q.get('timeZone') === '9' ? 15 * H : 0, out = [];
      let t = Math.floor((now - shift) / step) * step + shift;
      for (let i = 0; i < Number(q.get('limit')); i++, t -= step) out.unshift([t, '0', '0', '0', String(price(Math.min(now, t + step)))]);
      return json(out);
    }
    return json({ data: { prices: Array.from({ length: 380 }, (_, i) => ({ time: String(Math.floor((now - i * D) / 1000)), price: '1400' })) } });
  };
  for (const exchange of ['upbit', 'bithumb']) for (const [span, spec] of Object.entries(KIMCHI_SPANS)) {
    const h = await fetchKimchiHistory({ exchange, symbol: 'BTC', span, basis: 'bank', fetcher, now: () => now });
    assert.ok(Math.max(...h.points.map(p => Math.abs(p.premiumPct))) < 0.01, `${exchange} ${span}: ${h.summary.min} ~ ${h.summary.max}`);
    assert.ok(h.points.at(-1).t - h.points[0].t >= spec.ms * 0.97, `${exchange} ${span} covers ${(h.points.at(-1).t - h.points[0].t) / D} days`);
  }
});
