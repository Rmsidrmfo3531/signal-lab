import {finalists, stresses, diagnostics} from './candidates.mjs';
import {createBook, entryEvent, normal, feeModel, dayStr, kstDay} from './replay.mjs';

const grow = finalists.grow;
const controls = {
  growFast: {...grow, adds:'market'},
  growRest: {...grow, adds:'limit'},
  grow5Rest: {steps:[1,2,4,8,16], adds:'limit'},
  oldWide: {trend:'known'},
};
const core = {...finalists, ...controls};
const {retest, blend, ...withoutExtremes} = core;
const period = w => w.rank>120 ? 0.5 : 1;
const scans = {
  calm: w => w.five?.adx < 35,
  trend: w => w.five?.adx >= 35,
  confirm: w => w.five?.di * w.d > 0,
  mfi: w => Number.isFinite(w.five?.mfi) && (w.five.mfi-50)*w.d <= -10,
  divergence: w => w.five?.divergence * w.d > 0,
  rsiRecovery: w => w.five?.rsiDelta * w.d > 0,
  vwap: w => w.five?.vwap>0 && w.d*(w.entry/w.five.vwap-1) < -0.03,
  poc: w => w.five?.poc>0 && Math.abs(w.entry/w.five.poc-1)<0.05,
  retrace: w => w.retracedPct>=12,
  funding: w => Number.isFinite(w.rate) && w.d*w.rate < 0,
  lowVol: w => w.volRatio>0 && w.volRatio<20,
  crash: w => w.d < 0 || w.dd48h > -50 && w.retracedPct >= 12,
};
function indicatorCases() {
  const all = {};
  for (const id of ['current','grow','stepFlat']) {
    const p = finalists[id];
    all[id+'.available'] = {...p,filter:w=>!!w.five};
    for (const [key,test] of Object.entries(scans))
      all[id+'.'+key] = {...p,filter:w=>!!w.five && test(w)};
  }
  return all;
}

const phaseCases = {
  base: {standard:core, extra10:core, runner:core, rough:core, compound:core,
    skipBar:finalists, delayed:finalists,
    check:Object.fromEntries(Object.entries(diagnostics).filter(([key])=>key!=='legacy'))},
  minute:{same5:core, m1:core, m1Late:core, m1Extra:core, m1Rough:core, m1Runner:core},
  indicators:{standard:indicatorCases(), m1:indicatorCases()},
  wide:{standard:withoutExtremes, extra10:withoutExtremes, rough:withoutExtremes, runner:withoutExtremes},
};
const modes = {...stresses, same5:{}, check:{}, m1:{minute:true}, m1Late:{minute:true,delay:1},
  m1Extra:{minute:true,...stresses.extra10}, m1Rough:{minute:true,...stresses.rough},
  m1Runner:{minute:true,carryRunner:true}};

function describe(result, phase, scenario, id) {
  const {summary,trades,rejects,daily} = result;
  const months = {}, sides = {}, byDepth = {};
  const record = (group,k,t) => {
    const item = group[k] ??= {n:0,wins:0,net:0,stops:0};
    item.n++;
    item.net += t.net;
    if (t.net>0) item.wins++;
    if (t.reason==='STOP'||t.reason==='FINAL') item.stops++;
  };
  for (const t of trades) {
    record(months,dayStr(kstDay(t.exitAt)).slice(0,7),t);
    record(sides,t.direction,t);
    record(byDepth,t.filled,t);
  }
  const best = daily.map(row=>row[1]).filter(n=>n>0).sort((a,b)=>b-a);
  if (trades.length+Object.values(rejects).reduce((a,b)=>a+b,0)!==summary.signals ||
      Object.values(summary).some(x=>typeof x==='number'&&!Number.isFinite(x))) throw Error('REVERSAL_TOTALS');
  return {phase,scenario,id,...summary,miss:rejects.MISS??0,rejects,months,sides,byDepth,
    noBest5:summary.net-best.slice(0,5).reduce((a,b)=>a+b,0),
    ...(scenario==='standard'||scenario==='m1'?{daily}:{}),
  };
}

// Stream weekly input. Keep positions, daily locks, drawdown peaks and losses
// across every boundary. Only aggregate diagnostics leave the process.
export function startBatch(phase) {
  const jobs = [];
  for (const [scenario,cases] of Object.entries(phaseCases[phase])) {
    for (const [id,candidate] of Object.entries(cases)) {
      const rules = {...normal, ...candidate, ...(phase==='wide'?{size:period}:{})};
      const options = modes[scenario];
      const ledger = createBook(rules,options);
      jobs.push({
        feed(w) {
          if (phase==='indicators' && options.minute && !w.minute) return;
          const e = entryEvent(w,rules,options);
          if (e) ledger.feed(e);
        },
        finish:()=>describe(ledger.finish(),phase,scenario,id),
      });
    }
  }
  return {
    feed: windows => {
      windows.sort((a,b) => a.entryAt - b.entryAt || b.movePct - a.movePct || a.symbol.localeCompare(b.symbol));
      for (const w of windows) for (const job of jobs) job.feed(w);
    },
    finish:()=>jobs.map(job=>job.finish()),
  };
}

export const assumptions = Object.freeze({
  principal:100, costs:feeModel, stress:stresses.rough.costs, extraBp:10,
  delayMinutes:1, narrow:120, wide:200, tailScale:0.5, depthAvailable:false,
  same5:'same entries available to the 1m path before admission, 5m execution',
  runner:'ratchet on completed closes, no intrabar peak credit',
});
