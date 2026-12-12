// Synthetic Binance USDT-M candles for tests/long_backtest.test.mjs: a seeded random walk per symbol with a sharp 5m dump
// and a rejection candle every few hours (a reversal the 5m scalp detection takes), served the way /fapi/v1/klines pages.
const B = 300_000;
const rng = seed => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
/** 5m rows [t, o, h, l, c, v, closeTime] of [from, to) for one symbol. */
export function synthetic5m(symbol, from, to, {seed = 7, every = 48 * 3, dumpPct = 6} = {}) {
  const r = rng(seed + [...symbol].reduce((a, ch) => a + ch.charCodeAt(0), 0));
  const rows = [];
  let px = 100, k = 0;
  for (let t = Math.floor(from / B) * B; t < to; t += B, k++) {
    const phase = k % every;
    let o = px, c, h, l, v = 100 + r() * 20;
    if (phase >= every - 7 && phase < every - 1) { // six falling candles, heavy volume
      c = o * (1 - dumpPct / 100 / 6); h = o * 1.0005; l = c * 0.999; v = 900 + r() * 100;
    } else if (phase === every - 1) { // rejection: long lower wick, close above the previous high
      l = o * 0.99; c = o * 1.012; h = c * 1.0005; v = 500;
    } else {
      c = o * (1 + (r() - 0.5) * 0.002 + 0.00055); h = Math.max(o, c) * 1.0008; l = Math.min(o, c) * 0.9992;
    }
    rows.push([t, o, h, l, c, v, t + B - 1]);
    px = c;
  }
  return rows;
}
const MS = {'5m': B, '1h': 3_600_000, '4h': 14_400_000};
/** Rows of a coarser interval made from the 5m rows. */
export function aggregate(rows5, interval) {
  const ms = MS[interval], out = [];
  for (const r of rows5) {
    const t = Math.floor(r[0] / ms) * ms, last = out.at(-1);
    if (last && last[0] === t) { last[2] = Math.max(last[2], r[2]); last[3] = Math.min(last[3], r[3]); last[4] = r[4]; last[5] += r[5]; }
    else out.push([t, r[1], r[2], r[3], r[4], r[5], t + ms - 1]);
  }
  return out;
}
/** A fake binanceGet over synthetic data: exchangeInfo, ticker/24hr and klines (startTime, endTime, limit), as strings. */
export function fakeBinance({symbols, from, to, seed = 7}) {
  const data = new Map();
  for (const s of symbols) {
    const m5 = synthetic5m(s, from, to, {seed});
    data.set(s, {'5m': m5, '1h': aggregate(m5, '1h'), '4h': aggregate(m5, '4h')});
  }
  const stats = {requests: 0, failed: 0, waits429: 0};
  const get = async p => {
    stats.requests++;
    const u = new URL('https://x' + p);
    if (u.pathname === '/fapi/v1/exchangeInfo') return {symbols: [...symbols, 'USDCUSDT'].map(s => ({symbol: s, contractType: 'PERPETUAL', quoteAsset: 'USDT', status: 'TRADING', baseAsset: s.replace('USDT', ''), underlyingType: 'COIN'}))};
    if (u.pathname === '/fapi/v1/ticker/24hr') return [...symbols, 'USDCUSDT'].map((s, i) => ({symbol: s, quoteVolume: String(1e9 - i)}));
    if (u.pathname === '/fapi/v1/klines') {
      const q = u.searchParams, rows = data.get(q.get('symbol'))?.[q.get('interval')] ?? [];
      const st = Number(q.get('startTime')), en = Number(q.get('endTime')), lim = Number(q.get('limit'));
      return rows.filter(r => r[0] >= st && r[0] <= en).slice(0, lim).map(r => r.map((v, i) => i === 0 || i === 6 ? v : String(v)));
    }
    throw Error('unknown ' + p);
  };
  get.stats = stats;
  return {get, data};
}
