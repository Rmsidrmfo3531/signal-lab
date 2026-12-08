// Seeded synthetic replay input for tests/daily_backtest.test.mjs (no network, no files): 5m bars with trending stretches
// (deep ladders, final lines) and scan signals (both sides, every grade, all sessions) entered at the bar close.
const M = 60_000, B = 5 * M, D = 86400_000;

function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }

export function syntheticReplayInput(seed, {now = Date.parse('2026-12-08T03:00:00Z'), symbols = 12, signals = 160, days = 30} = {}) {
  const r = rng(seed), start = now - (days + 2) * D;
  const syms = Array.from({length: symbols}, (_, i) => `SYN${i}USDT`);
  const bars = new Map();
  for (const sym of syms) {
    const list = [];
    let px = 50 + r() * 100, drift = 0;
    for (let t = start; t < now; t += B) {
      if (r() < 0.004) drift = (r() - 0.5) * 0.004;
      const o = px;
      px = Math.max(1, px * (1 + drift + (r() - 0.5) * 0.012));
      list.push({t, o, h: Math.max(o, px) * (1 + r() * 0.003), l: Math.min(o, px) * (1 - r() * 0.003), c: px});
    }
    bars.set(sym, list);
  }
  const scores = [70, 72, 76, 78, 81, 84, 86, 88, 91, 95];
  const list = [];
  for (let i = 0; i < signals; i++) {
    const symbol = syms[Math.floor(r() * syms.length)];
    const at = now - Math.floor(r() * days * D) - 40 * M;
    const bar = bars.get(symbol)[Math.floor((at - start) / B)];
    if (!bar) continue;
    const direction = r() < 0.5 ? 'LONG' : 'SHORT';
    const trend4h = ['up', 'down', null][Math.floor(r() * 3)];
    list.push({symbol, direction, at, barAt: bar.t, score: {score: scores[Math.floor(r() * scores.length)]}, plan: {entry: bar.c, leverage: 10},
      trend4h, btcTrend4h: ['up', 'down'][Math.floor(r() * 2)], withTrend: trend4h == null ? null : (trend4h === 'up') === (direction === 'LONG')});
  }
  list.sort((a, b) => a.at - b.at);
  const fetchBars = async (sym, s, e) => (bars.get(sym) || []).filter(b => b.t >= s && b.t <= e);
  return {now, signals: list, fetchBars};
}
