// Reproduce the locked tests with: node evaluate.mjs <catalogue output folder>.
import fs from 'node:fs';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import {loadInput} from './catalogue.mjs';
import {replay, kstDay, dayStr} from './replay.mjs';
import {finalists, stresses, diagnostics} from './candidates.mjs';

const directory = process.argv[2];
const data = loadInput(directory);
const rows = [], group = {}, details = {};
const sum = xs => xs.reduce((acc, x) => acc + x, 0);
function bucket(trades, key) {
  const out = {};
  for (const t of trades) {
    const x = out[key(t)] ??= {net:0, gain:0, n:0, wins:0, stops:0};
    x.net += t.net;
    x.gain += Math.max(0,t.net);
    x.n++;
    if (t.net > 0) x.wins++;
    if (['FINAL','STOP'].includes(t.reason)) x.stops++;
  }
  return out;
}
const grouped = (trades, key) => Object.values(bucket(trades, key)).map(r => r.net).sort((a,b) => b-a);

const full = Object.entries(finalists);
for (const [span, part] of Object.entries({
  train:data.filter(w => w.year < '2026'), holdout:data.filter(w => w.year === '2026'), all:data,
})) {
  const sets = Object.entries({
    full:part, month:part.filter(w => w.sample === 'month'),
    shock:part.filter(w => w.sample === 'shock'),
    clean:part.filter(w => !w.gaps && !w.x.gaps),
  });
  for (const [sample, windows] of sets) {
    const all = sample === 'full';
    const minute = ['month','shock'].includes(sample);
    const conditions = all ? stresses : minute
      ? {same5:{}, m1:{minute:true}, m1Late:{minute:true,delay:1}, m1Extra:{minute:true,costs:{extra:10}}, m1Rough:{minute:true,...stresses.rough}}
      : {standard:{}};
    for (const [env, options] of Object.entries(conditions)) {
      const base = ['standard','m1'].includes(env);
      const configs = base && sample !== 'clean' ? [...full,...Object.entries(diagnostics)] : full;
      for (const [id,p] of configs) {
        const detail = sample !== 'clean' && base && !!finalists[id];
        const r = replay(windows,p,{...options,curve:detail && all && span === 'all'});
        const {summary:s, trades:ts, rejects} = r;
        if (ts.length + sum(Object.values(rejects)) !== s.signals) throw Error('TRADE_COUNT');
        if (Math.abs(sum(ts.map(t=>t.net)) - s.net)>1e-7 || !Number.isFinite(s.net)) throw Error('PAYOUT');
        const bestDays = grouped(ts,t=>kstDay(t.exitAt)), coins = grouped(ts,t=>t.symbol), months = grouped(ts,t=>dayStr(kstDay(t.exitAt)).slice(0,7));
        const key = [span, sample, env, id].join('/');
        const row = {key,span,sample,env,id, ...s,rejects,miss:rejects.MISS??0,positiveMonths:months.filter(x=>x>0).length,
          activeMonths:months.length,noBest:s.net - Math.max(0,...bestDays),
          noBest5:s.net - sum(bestDays.slice(0,5).filter(n=>n>0)),
          noBestMonth:s.net - Math.max(0,...months), noTop:s.net - Math.max(0,...coins),
          ambiguityNet:sum(ts.filter(t=>t.ambiguous).map(t=>t.net))};
        rows.push(row);
        if (detail) {
          group[key] = {
            days:bucket(ts,t=>dayStr(kstDay(t.exitAt))), monthly:bucket(ts,t=>dayStr(kstDay(t.exitAt)).slice(0,7)),
            side:bucket(ts,t=>t.direction),steps:bucket(ts,t=>t.filled), reason:bucket(ts,t=>t.reason),
          };
          if (span === 'all') details[key] = {trades:ts,curve:r.curve};
        }
      }
    }
  }
  console.log(span, rows.length);
}
fs.writeFileSync(path.join(directory,'locked.json'),JSON.stringify({rows,group}));
fs.writeFileSync(path.join(directory,'locked-details.json.gz'),gzipSync(JSON.stringify(details),{level:2}));
