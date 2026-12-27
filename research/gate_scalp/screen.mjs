import fs from 'node:fs';
import path from 'node:path';
import {loadInput} from './catalogue.mjs';
import {feeModel, replay} from './replay.mjs';
import {roots, filterCases, managementCases} from './families.mjs';

const [input, period = 'discovery'] = process.argv.slice(2);
if (!input || !['discovery', 'validation'].includes(period)) throw Error('screen.mjs <data> discovery|validation');
const windows = loadInput(input).filter(w => period === 'discovery' ? w.year < '2025' : w.year === '2025');
const cases = [
  ...Object.entries(roots).flatMap(([root, r]) => Object.entries(filterCases)
    .map(([id, p]) => ({root, id, kind: 'filter', config: {...r, ...p}}))),
  ...['live', 'grow', 'grow5', 'rest4'].flatMap(root => Object.entries(managementCases)
    .map(([id, p]) => ({root, id, kind: 'execution', config: {...roots[root], ...p}}))),
];
const costs = {...feeModel, extra: 10};
const scenarios = {standard: {}, extra10: {costs}, carry: {carryRunner: true}, late: {delay: 5},
  month: {minute: true}, shock: {minute: true}};
const out = [];
let count = 0;
for (const [mode, env] of Object.entries(scenarios)) {
  const batch = mode === 'month' || mode === 'shock' ? windows.filter(w => w.sample === mode) : windows;
  for (const {root, id, kind, config} of cases) {
    const {summary, trades} = replay(batch, config, env);
    const span = year => trades.reduce((a, t) => a + (t.year === year ? t.net : 0), 0);
    out.push({mode, root, id, kind, ...summary, y23: span('2023'), y24: span('2024')});
    count++;
  }
  console.log(period, mode, batch.length, count);
}
fs.writeFileSync(path.join(input, period + '.json'), JSON.stringify(out));
