// Offline fixture for GET /api/liq-heatmap and the #orderflow screen: Binance Futures klines / OI / L/S / premium and
// Gate.io contract_stats (per-bar long/short liquidation USD), on top of mock_network.mjs. Never imported in production.
// MOCK_LIQ_FAIL=1 → every one of these reads fails (HTTP 500 / network), to show the server stays up.
// MOCK_LIQ_NO_LIQ=1 → contract_stats without any liquidation.
import './mock_network.mjs';
const inner = globalThis.fetch;
// mock_network's fake socket has no send(); the live tick stream subscribes a few seconds after start.
if (globalThis.WebSocket?.prototype && typeof globalThis.WebSocket.prototype.send !== 'function') globalThis.WebSocket.prototype.send = function send() {};
const respond = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
const IV = { '5m': 300_000, '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000 };

function rnd(seed) { let x = seed >>> 0 || 1; return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 4294967296); }
/** Deterministic random walk ending near 81,000 with a dip and a squeeze (so liquidations happen). */
export function liqFixtureBars(intervalMs, count, now = Date.now()) {
  const r = rnd(42 + intervalMs / 60_000);
  const lastOpen = Math.floor(now / intervalMs) * intervalMs - intervalMs; // last closed bar
  const bars = [];
  let px = 78_500;
  for (let i = 0; i < count; i++) {
    const t = lastOpen - (count - 1 - i) * intervalMs;
    const drift = i > count * 0.55 && i < count * 0.65 ? -0.006 : i > count * 0.8 ? 0.004 : 0.0004;
    const o = px;
    const c = Math.max(1000, o * (1 + drift + (r() - 0.5) * 0.008));
    const h = Math.max(o, c) * (1 + r() * 0.004);
    const l = Math.min(o, c) * (1 - r() * 0.004);
    const q = (4 + r() * 6) * 1e8 * (Math.abs(drift) > 0.003 ? 2.2 : 1);
    bars.push({ t, o, h, l, c, q, buy: q * (0.42 + r() * 0.16), longLiq: c < o * 0.997 ? Math.round(q * 0.004 * (1 + r())) : (r() < 0.12 ? Math.round(q * 0.0004) : 0), shortLiq: c > o * 1.003 ? Math.round(q * 0.003 * (1 + r())) : (r() < 0.1 ? Math.round(q * 0.0003) : 0) });
    px = c;
  }
  return bars;
}

globalThis.fetch = async (input, options) => {
  const url = String(input);
  let u;
  try { u = new URL(url); } catch { return inner(input, options); }
  const isBinanceFut = u.hostname === 'fapi.binance.com';
  const isGateStats = u.hostname === 'api.gateio.ws' && u.pathname === '/api/v4/futures/usdt/contract_stats';
  const isGateCandles = u.hostname === 'api.gateio.ws' && u.pathname === '/api/v4/futures/usdt/candlesticks';
  const isOrderflow = isBinanceFut && /\/(fapi\/v1\/(klines|premiumIndex)|futures\/data\/)/.test(u.pathname);
  if (process.env.MOCK_LIQ_FAIL === '1' && (isOrderflow || isGateStats || isGateCandles || u.hostname === 'open-api.bingx.com')) {
    return respond({ msg: 'mock failure' }, 500);
  }
  if (isBinanceFut && u.pathname === '/fapi/v1/klines') {
    const ms = IV[u.searchParams.get('interval')] || 3_600_000;
    const limit = Number(u.searchParams.get('limit')) || 100;
    return respond(liqFixtureBars(ms, limit).map(b => [b.t, String(b.o), String(b.h), String(b.l), String(b.c), String(b.q / b.c), b.t + ms - 1, String(b.q), 1000, String(b.buy / b.c), String(b.buy), '0']));
  }
  if (isBinanceFut && u.pathname === '/futures/data/openInterestHist') {
    const ms = IV[u.searchParams.get('period')] || 3_600_000;
    const limit = Math.min(Number(u.searchParams.get('limit')) || 30, 30 * IV['1d'] / ms);
    return respond(liqFixtureBars(ms, limit).map((b, i) => ({ timestamp: b.t, sumOpenInterestValue: String(7.5e9 + i * 1.2e7) })));
  }
  if (isBinanceFut && /LongShort/.test(u.pathname)) {
    const ms = IV[u.searchParams.get('period')] || 3_600_000;
    return respond(liqFixtureBars(ms, 30).map(b => ({ timestamp: b.t, longShortRatio: '1.18' })));
  }
  if (isBinanceFut && u.pathname === '/fapi/v1/premiumIndex') {
    return respond({ markPrice: String(liqFixtureBars(3_600_000, 2).at(-1).c * 1.001), indexPrice: String(liqFixtureBars(3_600_000, 2).at(-1).c), lastFundingRate: '0.0001', nextFundingTime: Date.now() + 3_600_000 });
  }
  if (isGateStats) {
    const ms = IV[u.searchParams.get('interval')] || 3_600_000;
    const limit = Math.min(Number(u.searchParams.get('limit')) || 100, ms === IV['1d'] ? 40 : 400);
    const none = process.env.MOCK_LIQ_NO_LIQ === '1';
    return respond(liqFixtureBars(ms, limit).map(b => ({ time: b.t / 1000, long_liq_usd: none ? 0 : b.longLiq, short_liq_usd: none ? 0 : b.shortLiq, open_interest_usd: 7.5e9 })));
  }
  if (isBinanceFut && /\/(depth|aggTrades)/.test(u.pathname)) return inner(input, options);
  return inner(input, options);
};
