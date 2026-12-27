// Exploratory re-design after the first shortlist lost money in 2025. No access to 2026 outcomes here.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {loadInput} from './catalogue.mjs';
import {feeModel, replay} from './replay.mjs';

const universe = {
  flat: {trend: 'range'},
  btc: {trend: 'known', filter: w => w.btc.trend === 'range'},
  fade: {trend: 'known', filter: w => w.x.trend === 'range' || w.btc.trend === 'range'},
  any: {trend: 'known'},
  // The shock itself must be large and the market outside it relatively quiet.
  independent: {trend: 'known', filter: w => Math.abs(w.btc15) < 0.5 && w.movePct >= 6},
};
const entries = {
  m: {entry: 'market'},
  test: {entry: 'limit', limitDistance: w => Math.max(0.4, Math.min(4, w.retracedPct * w.movePct / 100))},
  atr: {entry: 'limit', limitDistance: w => Math.max(1, Math.min(6, w.atr))},
  ...Object.fromEntries([0.5, 1, 2, 3, 4, 5, 6].map(offset => ['d' + offset, {entry: 'limit', offset}])),
};
const plans = {
  l3: {steps: [1,3,5], gap: 4, cap: 5},
  l4: {steps: [1,2,4,9], gap: 3, cap: 10},
  l5: {steps: [1,2,4,8,16], gap: 3, cap: 10},
  a4: {steps: [1,2,4,9], gap: 4, cap: 5},
  a5: {steps: [1,2,4,8,16], gap: 4, cap: 5},
  b4: {steps: [1,2,4,9], gap: 5, cap: 3},
  b3: {steps: [1,2,4], gap: 5, cap: 3},
  b2: {steps: [1,2], gap: 5, cap: 3},
  r4: {steps: [1,2,4,9], gap: 4, cap: 5, adds: 'limit'},
  r5: {steps: [1,2,4,8,16], gap: 3, cap: 10, adds: 'limit'},
};
export function build({region, order, ladder, take, hold = 360, patience = 30}) {
  return {...universe[region], ...entries[order], ...plans[ladder], take, partial: 100, hold, patience};
}

export function vector(events, change, env) {
  const {summary: x, trades: rows} = replay(events, change, env);
  const totals = {}, slices = {}, gross = {}, gains = [];
  let tail = 0;
  for (const r of rows) {
    totals[r.year] = (totals[r.year] || 0) + r.net;
    const h = r.year + (new Date(r.signalAt + 32400000).getUTCMonth() < 6 ? 'A' : 'B');
    slices[h] = (slices[h] || 0) + r.net;
    gross[r.symbol] = (gross[r.symbol] || 0) + r.net;
    if (r.net > 0) gains.push(r.net);
    else tail = Math.min(tail, r.net);
  }
  const qualified = Object.values(slices).filter(n => n > 0).length;
  const top = Math.max(0, ...Object.values(gross));
  const profit = gains.reduce((a, b) => a+b, 0);
  return {n:x.n, wr:x.wr, pf:x.pf, net:x.net, stress:x.net - x.turnover * 0.001,
    y23:totals['2023'] || 0, y24:totals['2024'] || 0, y25:totals['2025'] || 0, qualified,
    noBest:x.net-x.bestDay, noTop:x.net-top, mdd:x.mdd, draw:x.draw, worst:x.worst,
    worstDay:x.worstDay, lossDays:x.lossDays, stops:x.stops, fourth:x.fourth,
    meanWin:gains.length ? profit / gains.length : 0, tail, ambiguous:x.ambiguous};
}
export function study(input, regions = Object.keys(universe), output = 'search') {
  const d = loadInput(input).filter(w => w.year < '2026');
  const fd = fs.openSync(path.join(input, output + '.jsonl'), 'w');
  for (const region of regions) {
    const pool = d.filter(w => w.score >= 75 && (region !== 'flat' || w.strict));
    for (const order of Object.keys(entries)) for (const ladder of Object.keys(plans)) for (const take of [0.8,1.2,2,3]) {
      const trial = {region, order, ladder, take};
      const config = build(trial);
      const s = vector(pool, config, {});
      const row = {...trial, ...s};
      if (s.n >= 450 && s.net > 0 && s.wr > 87) {
        const md = pool.filter(w => w.sample === 'month'), shock = pool.filter(w => w.sample === 'shock');
        for (const [k, joint, env] of [
          ['month', md, {minute:true}], ['shock', shock, {minute:true}],
          ['delay', md, {minute:true, delay:1}], ['next', pool, {delay:5}],
          ['rough', pool, {costs:{...feeModel, entry:25, add:15, stop:60, tradeThrough:10, exit:20}}],
        ]) row[k] = replay(joint, config, env).summary.net;
      }
      fs.writeSync(fd, JSON.stringify(row, (_,x) => typeof x === 'number' ? +x.toFixed(5) : x) + '\n');
    }
    console.log(region, 'complete');
  }
  fs.closeSync(fd);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  study(process.argv[2], process.argv[3]?.split(','), process.argv[4]);
}
