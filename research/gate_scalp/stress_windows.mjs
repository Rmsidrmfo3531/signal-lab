// Stress check only. The producer pre-selected high-ATR reversals for a
// different strategy. The file cannot reproduce the whole period's universe.
import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {addFourHour, cleanBars} from './catalogue.mjs';
import {historicalContext} from './context.mjs';
import {finalists} from './candidates.mjs';
import {MIN,replay} from './replay.mjs';

const [root, output]=process.argv.slice(2);
const file=path.join(root,'four-year-study','candA_unseen_windows_neon.json.gz');
const raw=JSON.parse(gunzipSync(fs.readFileSync(file)));
const history=new Map(), wanted=new Set(raw.windows.map(w=>w.venueSymbol));
wanted.add('BTC_USDT');
for(let y=2021;y<=2026;y++)
  addFourHour(history,path.join(root,'slow-study','gate_4h_'+y+(y===2026?'_sealed':'')+'.csv.gz'),wanted);
const ids=new Set(), groups={}, report={};
for (const w of raw.windows) {
  const key=w.symbol+':'+w.entryAt;
  if (ids.has(key)) throw Error('REPEATED_EVENT '+key);
  ids.add(key);
  if (w.barAt+5*MIN!==w.entryAt || !(w.score>=75 && w.atr>=2.8) ||
      !['LONG','SHORT'].includes(w.direction)) throw Error('INVALID_RECORD '+key);
  const gaps=cleanBars(w, MIN);
  const x=historicalContext(history.get(w.venueSymbol)??[],w.entryAt);
  const btc=historicalContext(history.get('BTC_USDT')??[],w.entryAt);
  const valid=w.bars[0][0]===w.entryAt && w.bars.length>=391 && !gaps;
  // The old archive omits pre-entry close. For passive orders only, anchor
  // the offset to the first available open, then test both signs of 20 bp.
  const obs={...w,minute:w.bars,d:w.direction==='LONG'?1:-1,entry:w.bars[0][1],x,btc,gaps,valid};
  (groups[w.dataset]??=[]).push(obs);
}
const candidates={current:{},growFast:{...finalists.grow,adds:'market'},
  growRest:{...finalists.grow,adds:'limit'},stepFlat:finalists.stepFlat,
  recoverFlat:{...finalists.recover,trend:'range',filter:undefined},recover:finalists.recover};
for (const [key,rows] of Object.entries(groups)) {
  const data=rows.filter(w=>w.valid && w.x.trend);
  const cases=[];
  for (const [id,c] of Object.entries(candidates)) {
    for (const [scenario,env] of Object.entries({
      core:{},extra10:{costs:{extra:10}},late:{delay:1},
      ...(c.entry==='limit'?{looser:{offset:1.8},deeper:{offset:2.2}}:{})
    })) {
      const r=replay(data,{...c,...env},{minute:true,trace:true,...env});
      cases.push({id,scenario,...r.summary});
    }
  }
  report[key]={n:rows.length,unknown:rows.filter(w=>!w.x.trend).length,
    gaps:rows.filter(w=>!w.valid).length,used:data.length,delisted:data.filter(w=>w.isDelisted).length,
    from:Math.min(...rows.map(w=>w.entryAt)),to:Math.max(...rows.map(w=>w.entryAt)),cases};
}
fs.writeFileSync(path.join(output,'stress-windows.json'),JSON.stringify(report));
