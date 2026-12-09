// Inputs of the v7 byte-for-byte golden (tests/daily_backtest_memory.test.mjs, fixture daily_backtest_v7_golden.json): the
// three v6 golden seeds through the scheduler (fetch -> replay -> exposure), plus one with data gaps (missing hours and failed
// reads) and one with small read pages (one window read in many pieces, merged per symbol), so the replay's bar store and its
// per-trade bar ranges are checked where the bars stop, restart and overlap.
import {syntheticReplayInput} from './daily_backtest_synthetic.mjs';
const H = 3600_000;
const hash = x => { let h = 2166136261 >>> 0; for (const c of String(x)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h; };

export const V7_GOLDEN_CASES = Object.freeze({
  '777': {seed: 777, opts: {signals: 240, symbols: 10}},
  '4242': {seed: 4242, opts: {signals: 300, symbols: 8, days: 20}},
  '20261208': {seed: 20261208, opts: {}},
  'gaps-4242': {seed: 4242, opts: {signals: 300, symbols: 8, days: 20}, gaps: true},
  'pages-777': {seed: 777, opts: {signals: 240, symbols: 10}, options: {maxBarsPerRequest: 137}},
});

/** {now, signals, fetchBars, options} of one case. gaps: every bar in a 2 h block whose hash says so is missing, and one
 * read in nine fails (null), deterministic. */
export function v7CaseInput(name) {
  const c = V7_GOLDEN_CASES[name];
  const inp = syntheticReplayInput(c.seed, c.opts);
  let fetchBars = inp.fetchBars;
  if (c.gaps) {
    let calls = 0;
    fetchBars = async (sym, s, e, o) => {
      calls++;
      if (calls % 9 === 0) return null;
      const rows = await inp.fetchBars(sym, s, e, o);
      return rows.filter(b => hash(`${sym}|${Math.floor(b.t / (2 * H))}`) % 11 !== 0);
    };
  }
  return {now: inp.now, signals: inp.signals, fetchBars, options: c.options || {}};
}
