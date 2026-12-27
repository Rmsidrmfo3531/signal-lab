import fs from 'node:fs';
import path from 'node:path';
import {loadInput} from './catalogue.mjs';
import {feeModel, replay} from './replay.mjs';
import {shortlist} from './shortlist.mjs';

const input = process.argv[2];
const windows = loadInput(input).filter(w => w.year <= '2025');
const results = [];
for (const group of ['2023', '2024', '2025']) {
  const data = windows.filter(w => w.year === group);
  for (const [name, cfg] of Object.entries(shortlist)) {
    for (const [mode, env] of Object.entries({
      standard: {}, extra10: {costs: {...feeModel, extra: 10}}, carry: {carryRunner: true},
      late: {delay: 5}, month: {minute: true}, shock: {minute: true}, late1: {minute: true, delay: 1},
    })) {
      const batch = ['month','shock'].includes(mode) ? data.filter(w => w.sample === mode) : data;
      const {summary, trades} = replay(batch, cfg, env);
      const byCoin = new Map();
      for (const t of trades) byCoin.set(t.symbol, (byCoin.get(t.symbol) || 0) + t.net);
      results.push({group, name, mode, ...summary, bestCoin: Math.max(0, ...byCoin.values())});
    }
  }
}
fs.writeFileSync(path.join(input, 'validation.json'), JSON.stringify(results));
