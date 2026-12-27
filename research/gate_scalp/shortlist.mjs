// Pre-declared families after the 2023-24 search. Original exposure remains the control.
import {roots, filterCases} from './families.mjs';
const cool = filterCases.volMax20.filter;
const fewerPoints = w => w.scoreNoRsi >= 73;
const limited = w => w.volRatio > 0 && w.volRatio < 20;
const screens = {
  pass: {},
  surge: {filter: limited},
  surgeHalf: {size: w => cool(w) ? 1 : 0.5},
  rsi: {filter: fewerPoints},
  stabilise: {filter: w => w.scoreNoRsi >= 75 || limited(w)},
  guard: {filter: w => w.d > 0 ? w.retracedPct >= 12 && w.dd48h > -50 : limited(w)},
  phase: {filter: w => w.btc.trend === 'range' || limited(w)},
  elastic: {size: w => Math.min(1, 20 / w.volRatio, 6 / Math.max(1, w.atr))},
  onlyLowOi: filterCases.oiCalm,
  fund: filterCases.fundPayLow,
};
export const shortlist = {
  live: {}, half: {coin: 10}, legacy: {trend: 'legacy'},
  c4: {cap: 5, gap: 4, coin: 15, total: 30, noRsi: true, shortMove: 5},
  ...Object.fromEntries(['grow','grow5','rest4','rest5'].flatMap(k =>
    Object.entries(screens).map(([id, p]) => [k + '_' + id, {...roots[k], ...p}]))),
  ...Object.fromEntries(['grow','grow5'].flatMap(k => [
    [k + '_target', {...roots[k], partial: 100}],
    [k + '_aim1', {...roots[k], take: 1}],
    [k + '_cappedTarget', {...roots[k], filter: limited, partial: 100}],
    [k + '_capped1', {...roots[k], filter: limited, take: 1}],
    [k + '_gap2', {...roots[k], gap: 2}],
    [k + '_lev5', {...roots[k], cap: 5}],
    [k + '_lev7', {...roots[k], cap: 7}],
  ])),
};
