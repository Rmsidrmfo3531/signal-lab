// A fake Binance for tests/long_study.test.mjs: the synthetic 5m walk of long_backtest_synthetic per symbol, its 1h / 4h /
// 1d candles (1d with the quote volume, KST days), exchangeInfo with listing days, a settled coin and an unknown one.
import {synthetic5m, aggregate} from './long_backtest_synthetic.mjs';
const D = 86_400_000, KST = 9 * 3_600_000;
/** KST-day candles [t, o, h, l, c, v, closeTime, quoteVolume]; the quote volume scaled by volMult. */
function daily(rows5, volMult) {
  const out = [];
  for (const r of rows5) {
    const t = Math.floor((r[0] + KST) / D) * D - KST, last = out.at(-1), qv = r[5] * r[4] * volMult;
    if (last && last[0] === t) { last[2] = Math.max(last[2], r[2]); last[3] = Math.min(last[3], r[3]); last[4] = r[4]; last[5] += r[5]; last[7] += qv; }
    else out.push([t, r[1], r[2], r[3], r[4], r[5], t + D - 1, qv]);
  }
  return out;
}
/** 1m candles from each 5m one: the low first on an up bar (the high first on a down bar), so they rebuild the 5m candle. */
function minutes(rows5) {
  const out = [];
  for (const [t, o, h, l, c, v] of rows5) {
    const pts = c >= o ? [o, l, l, h, h, c] : [o, h, h, l, l, c];
    for (let i = 0; i < 5; i++) { const a = pts[i], b = pts[i + 1]; out.push([t + i * 60_000, a, Math.max(a, b), Math.min(a, b), b, v / 5, t + (i + 1) * 60_000 - 1, 0]); }
  }
  return out;
}
export function fakeStudyBinance({symbols, from, to, seed = 7, settled = [], unknown = [], volMult = s => symbols.length - symbols.indexOf(s)}) {
  const data = new Map();
  symbols.forEach((s, i) => {
    const m5 = synthetic5m(s, from, to, {seed: seed + i});
    data.set(s, {'1m': minutes(m5), '5m': m5, '1h': aggregate(m5, '1h'), '4h': aggregate(m5, '4h'), '1d': daily(m5, volMult(s))});
  });
  const stats = {requests: 0, failed: 0, waits429: 0, weightPauses: 0}, paths = [];
  const get = async p => {
    stats.requests++; paths.push(p);
    const u = new URL('https://x' + p);
    if (u.pathname === '/fapi/v1/exchangeInfo') return {symbols: [...symbols, 'USDCUSDT', 'BTCUSDT_261225', ...unknown].map(s => ({
      symbol: s, contractType: s.includes('_') ? 'CURRENT_QUARTER' : 'PERPETUAL', quoteAsset: 'USDT', status: settled.includes(s) ? 'SETTLING' : 'TRADING',
      baseAsset: s.replace(/USDT.*/, ''), underlyingType: 'COIN', onboardDate: from}))};
    if (u.pathname === '/fapi/v1/klines') {
      const q = u.searchParams, sym = q.get('symbol');
      if (unknown.includes(sym)) { const e = Error('HTTP_400'); e.code = 'HTTP_400'; throw e; }
      const rows = data.get(sym)?.[q.get('interval')] ?? [];
      const st = Number(q.get('startTime')), en = Number(q.get('endTime')), lim = Number(q.get('limit'));
      return rows.filter(r => r[0] >= st && r[0] <= en).slice(0, lim).map(r => r.map((v, i) => i === 0 || i === 6 ? v : String(v)));
    }
    throw Error('unknown ' + p);
  };
  get.stats = stats; get.paths = paths;
  return {get, data};
}
