// Post-selection examination prompted by the seconds study. Not a fresh holdout.
import fs from 'node:fs';
import path from 'node:path';
import {loadInput} from './catalogue.mjs';
import {replay} from './replay.mjs';
import {finalists} from './candidates.mjs';

const dir=process.argv[2], data=loadInput(dir).filter(w=>w.strict), rows=[];
const variants={
  current:[4,2,4,6], grow:[1,2,4,9], five:[1,2,4,8,16],
};
const settings=Object.entries(variants).flatMap(([name,steps])=>['wait','market','limit'].map(adds=>[name+'-'+adds,{steps,adds}]));
settings.push(['stepFlat',finalists.stepFlat]);
for(const span of ['train','holdout','all']) {
  const part=data.filter(w=>span==='all'||(span==='holdout')===(w.year==='2026'));
  for(const [tag,set] of Object.entries({all:part,month:part.filter(w=>w.sample==='month'),shock:part.filter(w=>w.sample==='shock'),
    seconds:part.filter(w=>w.second)})){
    if(!set.length)continue;
    const minute=tag==='month'||tag==='shock';
    for(const [id,p] of settings)for(const [mode,cfg] of Object.entries({
      base:{},runner:{carryRunner:true},extra:{costs:{extra:10}},runnerExtra:{carryRunner:true,costs:{extra:10}},
      slow:{delay:minute?1:5},rough:{costs:{entry:25,add:15,stop:60,tradeThrough:10,exit:20}},
      fillCosts:{costs:{entry:5,add:5,exit:5,stop:10,tradeThrough:1,fee:0.0005},carryRunner:true},
    })){
      const r=replay(set,p,{...cfg,minute});
      rows.push({id,span,tag,mode,...r.summary});
    }
  }
}
fs.writeFileSync(path.join(dir,'order-study.json'),JSON.stringify(rows));
