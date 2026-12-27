// Offline, post-selection diagnostics. Reads the catalogue, not an account.
// This file has no updater or server dependency. No results are used to place orders.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {FILL_LADDERS, FILL_COST} from '../../fill_study.mjs';
import {loadInput} from './catalogue.mjs';
import {finalists, stresses} from './candidates.mjs';
import {normal, replay, book, eventOrder} from './replay.mjs';
import {secondResult} from './seconds.mjs';

const sum = (xs,fn) => xs.reduce((s,v) => s+fn(v),0);
const total = xs => sum(xs,t=>t.net);
const check = (a,b) => {
  if (!(Math.abs(a-b)<1e-7)) throw Error('EXECUTION_RECONCILIATION');
};

function indexTrades(rows) {
  const m = new Map();
  for (const r of rows) {
    const k = [r.signalAt,r.symbol,r.direction].join('/');
    if (!Number.isSafeInteger(r.signalAt) || !r.symbol || !Number.isFinite(r.net) || m.has(k))
      throw Error('INVALID_OR_DUPLICATE_TRADE');
    m.set(k,r);
  }
  return m;
}

// Compare only decisions on the same signal. Keep unmatched P&L separate
// because the two paths can release slots or hit a daily lock at different times.
export function pairedResults(reference, candidate) {
  const a=indexTrades(reference), b=indexTrades(candidate);
  let onlyX=0, onlyY=0, netOnlyX=0, netOnlyY=0;
  let common=0, basePair=0, testPair=0, plus=0, minus=0, overturn=0, absError=0, stepsDifferent=0;
  for(const [key,t] of a) {
    const u=b.get(key);
    if (!u) {onlyX++; netOnlyX+=t.net; continue;}
    common++;
    basePair+=t.net;
    testPair+=u.net;
    absError+=Math.abs(u.net-t.net);
    if (u.net>t.net+1e-7) plus++;
    if (u.net<t.net-1e-7) minus++;
    if ((t.net>0)!==(u.net>0)) overturn++;
    if (t.filled!==u.filled) stepsDifferent++;
  }
  for (const [key,t] of b) if (!a.has(key)) {onlyY++; netOnlyY+=t.net;}
  const delta=testPair-basePair, netDifference=delta+netOnlyY-netOnlyX;
  check(total(candidate)-total(reference),netDifference);
  return {common,basePair,testPair,delta,plus,minus,overturn,stepsDifferent,
    avgError:common?absError/common:null,onlyX,onlyY,netOnlyX,netOnlyY,netDifference};
}

// The maximum budget must shrink WITH the final order weight. Merely
// changing the ratios would make the first two entries larger.
export function budgetCases(rules) {
  const steps=rules.steps.slice();
  const units=sum(steps,x=>x);
  if (steps.length<2 || !steps.every(x=>Number.isFinite(x)&&x>0) ||
      !(Number.isFinite(rules.coin)&&rules.coin>0)) throw Error('INVALID_LADDER');
  steps[steps.length-1]/=2;
  const coin=rules.coin*sum(steps,x=>x)/units;
  return {base:rules,uniform:{...rules,coin},lastHalf:{...rules,steps,coin}};
}

const arms={
  current:finalists.current, growFast:{...finalists.grow,adds:'market'},
  stepFlat:finalists.stepFlat, recoverFlat:{...finalists.recover,trend:'range',filter:undefined},
  recover:finalists.recover,
};

export function compareLastAdd(tape) {
  const rows=[];
  const samples={
    all:tape, train:tape.filter(t=>t.year<'2026'), recent:tape.filter(t=>t.year==='2026'),
    month:tape.filter(t=>t.sample==='month'), shock:tape.filter(t=>t.sample==='shock'),
    minuteBoth:tape.filter(t=>t.minute), withoutDexe:tape.filter(t=>t.symbol!=='DEXEUSDT')
  };
  for(const [id,arm] of Object.entries(arms)) {
    const config=budgetCases({...normal,...arm});
    for(const [sample,sub] of Object.entries(samples)) {
      if (!sub.length) continue;
      const minute=['month','shock','minuteBoth'].includes(sample);
      const envs={standard:{},extra10:stresses.extra10,late:{delay:minute?1:5},rough:stresses.rough};
      for(const [mode,env] of Object.entries(envs)) {
        const results={};
        for(const [profile,p] of Object.entries(config)) {
          const run=results[profile]=replay(sub,p,{minute,trace:true,...env});
          const {summary:s,trades}=run;
          check(s.net,total(trades));
          const completed=trades.filter(t=>t.filled===p.steps.length);
          const days=run.daily.map(r=>r[1]).filter(x=>x>0).sort((a,b)=>b-a);
          const pair=pairedResults(results.base.trades,trades);
          rows.push({id,sample,mode,profile,weights:p.steps,cap:p.coin,...s,
            complete:completed.length,lastNet:total(completed),
            noBest5:s.net-days.slice(0,5).reduce((a,b)=>a+b,0),
            delta:s.net-results.base.summary.net,
            vsUniform:profile==='lastHalf'?s.net-results.uniform.summary.net:null,pair});
        }
      }
    }
  }
  return rows;
}

const feeMatch={
  entry:FILL_COST.market*1e4,add:FILL_COST.market*1e4,exit:FILL_COST.market*1e4,
  stop:FILL_COST.stop*1e4,tradeThrough:FILL_COST.thr*1e4,fee:FILL_COST.taker,maker:FILL_COST.maker,
};

function outcomes(trades) {
  const s=trades.length;
  const gain=sum(trades,t=>Math.max(t.net,0)), loss=-sum(trades,t=>Math.min(0,t.net));
  return {n:s,net:gain-loss,wr:s?100*trades.filter(t=>t.net>0).length/s:null,
    pf:loss>0?gain/loss:null,worst:trades.reduce((v,t)=>Math.min(v,t.net),0),
    last4:trades.filter(t=>t.filled===4).length};
}

function paths(sub,events,k,slots,minutes) {
  const spec=FILL_LADDERS[k];
  if (spec.entry!=='market') throw Error('MARKET_ENTRY_REQUIRED');
  // No recorded add time in the seconds export. Use the same fixed cap for
  // both candle and seconds runs. No after-the-fact inference from fill count.
  const rules={...normal,steps:spec.steps,adds:spec.adds,maxOpen:slots,adding:slots};
  const observe=extra=>book(events,rules,{
    execution:e=>secondResult(e.w,k,1,extra),trace:false,
  }).trades;
  const set={seconds:observe(0),secondsExtra:observe(10)};
  for(const minute of (minutes?[false,true]:[false])) {
    const opts={Base:{},Trail:{carryRunner:true},
      CostTrail:{carryRunner:true,costs:feeMatch},CostNow:{costs:feeMatch}};
    for(const [name,changes] of Object.entries(opts)) {
      set[(minute?'m1':'m5')+name]=replay(sub,rules,{...changes,minute}).trades;
    }
  }
  return set;
}

export function compareRunner(data) {
  const tape=data.filter(w=>w.strict&&w.second);
  // Intersections exist to study model disagreement. Do not extrapolate
  // these complete-case results to unseen signals or the trading universe.
  const all3=tape.filter(w=>w.minute&&[0,8].every(k=>secondResult(w,k,1)?.filled>0));
  const even=all3.filter(w=>!w.gaps&&!w.minuteGaps);
  const rows=[];
  for(const [sample,sub] of Object.entries({tape,all3,even})) {
    if (!sub.length) continue;
    const events=sub.map(w=>({w,t:w.entryAt+1000*FILL_COST.delay})).sort(eventOrder);
    for(const slots of [3,2]) {
      const [x,y]=[0,8].map(k=>paths(sub,events,k,slots,sample!=='tape'));
      for(const [name,a] of Object.entries(x)) {
        const b=y[name], current=outcomes(a), growFast=outcomes(b);
        rows.push({sample,slots,name,signals:sub.length,current,growFast,
          effect:growFast.net-current.net, cross:pairedResults(a,b),
          currentTape:pairedResults(x.seconds,a),growTape:pairedResults(y.seconds,b)});
      }
    }
  }
  return rows;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const dir=process.argv[2], data=loadInput(dir);
  for (const [file,compute] of [['last-add',compareLastAdd],['runner-match',compareRunner]]) {
    const rows=compute(data);
    fs.writeFileSync(path.join(dir,file+'.json'),JSON.stringify(rows));
    console.log(file,rows.length);
  }
}
