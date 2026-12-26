// Diagnose the mechanics of retesting an extreme, after 2025 invalidated much of discovery.
// Every configuration in this file was explored on 2023–25 only, including every cost stress.
import fs from 'node:fs';
import path from 'node:path';
import {loadInput} from './catalogue.mjs';
import {build, vector} from './second_pass.mjs';
import {replay} from './replay.mjs';

const [dir] = process.argv.slice(2);
const data = loadInput(dir).filter(w => w.year < '2026' && w.score >= 75 &&
  (w.x.trend === 'range' || w.btc.trend === 'range'));
const sets = {all: data, month: data.filter(w => w.sample === 'month'), shock: data.filter(w => w.sample === 'shock')};
const tests = [
  ['month','month',{minute:true}], ['shock','shock',{minute:true}],
  ['late','month',{minute:true,delay:1}], ['shockLate','shock',{minute:true,delay:1}],
  ['skip','all',{deferFirstFill:true}], ['rough','all',{costs:{entry:25,add:15,stop:60,tradeThrough:10,exit:20}}],
  ['delay','all',{delay:5}], ['extra','all',{costs:{extra:10}}],
];
const exits = {
  short: {take: 1.2},
  medium: {take: 2},
  long: {take: 3},
  fastThenFar: {target: (w,n) => n === 1 ? 1.2 : 3},
  farThenFast: {target: (w,n) => n === 1 ? 3 : 1.2},
  deeper: {target: (w,n) => Math.min(3, n * 0.8)},
  shallower: {target: (w,n) => Math.max(0.8, (4-n) * 0.8)},
  dynamic: {target: w => Math.max(0.8, Math.min(3, 0.3 * w.movePct))},
};
const saved = [];
for (const region of ['flat','btc','fade']) for (const order of ['d1','d2','test']) {
  for (const ladder of ['l3','l4','a4']) for (const [exit, rule] of Object.entries(exits)) {
    const change = {...build({region, order, ladder, take:1.2}), ...rule};
    const row = {region,order,ladder,exit, ...vector(sets.all, change, {})};
    for (const [k, sample, opts] of tests) {
      const r = replay(sets[sample], change, opts).summary;
      row[k] = r.net;
      if (opts.minute && !opts.delay) row[k+'N'] = r.n;
    }
    saved.push(row);
  }
  console.log(region, order);
}
fs.writeFileSync(path.join(dir,'refine.json'), JSON.stringify(saved));
