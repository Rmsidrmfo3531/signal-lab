// The real account's scalp with everything at once and in any order: the real executor behind the real Gate.io adapter on a fake account that keeps apart whose every contract is (the
// scalp's or somebody's by hand). Calls fail before they were carried out, after it, or are turned away; one kind of them may fail for minutes; positions are read as they were seconds ago;
// an order is known by its text for a minute after it is over; market orders fill in part, stops go off, the price jumps; somebody trades the same coin and side by hand and may close
// everything; the server starts anew. Whatever happens: the scalp never closes more than its own, never leaves any of its own open once its book is closed, nothing of it stays on the
// exchange afterwards, no close stands still for good, and book and account agree. A failing seed is repeated with SCALP_FUZZ_SEED=<seed>; SCALP_FUZZ_RUNS=<n> tries more, from SCALP_FUZZ_FROM on.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {account,random} from './helpers/gate_scalp_account.mjs';

async function run(seed){
 const rnd=random(seed*7919),pick=a=>a[Math.floor(rnd()*a.length)],directory=fs.mkdtempSync(path.join(os.tmpdir(),'scalp-fuzz-')),direction=pick(['LONG','SHORT']),trouble=pick([0,.03,.08,.15]),hands=rnd()<.6,out=[];
 const W=account({seed,hedge:rnd()<.7,direction,size:pick([1000,997,4000,13]),trouble,directory}),d=direction==='LONG'?1:-1,kind=pick(['down','down','crash','up','up','chop','hold','late']),steps=kind==='hold'?420:260;
 W.nameless=!hands&&rnd()<.2;
 try{
  await W.step();let px=.048;
  for(let i=0;i<steps;i++){
   const drift={down:-.0011,crash:i>30&&i<60?-.006:0,up:.0009,chop:0,hold:0,late:i>150?-.0025:.0002}[kind],wide={chop:.004,hold:.0012}[kind]??.0018;px=Math.max(.024,px*(1+d*(drift+wide*(rnd()-.5)*2)));if(rnd()<.01)px*=1+d*(rnd()-.5)*.03;
   const answers=!(W.down&&W.t<W.down.until),act=hands&&answers&&rnd()<.03?rnd():1;
   // Closed by hand, and the scalp has not looked since: he opens a new one once it has.
   if(act<.45&&(W.own>0||!W.ex.store.open.length))W.byHand(pick([1,106,400,1000,5000]));else if(act>=.45&&act<.8&&W.hand>0)W.byHand(-Math.ceil(W.hand*rnd()));else if(act>=.8&&act<.85&&W.own>0)W.byHand(-Infinity);
   if(trouble&&rnd()<.01)W.down={name:pick(['all','place','order','positions','cancel','list','trades','trigger','cancelTrigger','placeTrigger']),until:W.t+pick([10e3,40e3,130e3,400e3])};
   if(rnd()<.008){
    // The server starts anew, now and then in the middle of a call that was carried out.
    if(rnd()<.6){let hung=false;W.hook=name=>!hung&&/^(place|cancel)/.test(name)?(hung=true,'hang'):null;const step=W.step(+px.toFixed(5));await Promise.race([step,new Promise(r=>setTimeout(r,400))]);W.hook=null}
    W.start();
   }
   await W.step(+px.toFixed(5),kind==='hold'?60e3:5e3);
  }
  // Nothing goes wrong any more and the price stands still.
  W.calm=true;W.thin=false;W.down=null;await W.go(60);await W.go(75,null,60e3);
 }finally{fs.rmSync(directory,{recursive:true,force:true})}
 const p=W.ex.store.open[0];if(W.problems.length)out.push(W.problems[0]);
 if(!p){if(W.own>0)out.push(`${W.own} of its own still open with its book closed (${W.closed[0]?.closeReason})`);if(W.resting.length||W.stops.length)out.push(`left on the exchange: ${W.resting.length} orders, ${W.stops.length} stops`)}
 else if(p.marketExit)out.push(`a close that stands still: ${p.marketExit.reason} ${p.marketExit.lastReason}, ${W.own} of its own, ${W.hand} by hand`);
 else{if(p.ladder.size!==W.own)out.push(`book ${p.ladder.size}, account ${W.own} (${W.hand} by hand)`);if(W.own>0&&W.stops.length!==1)out.push(`${W.stops.length} stops`);else if(W.own>0&&Math.abs(W.stops[0].initial.size)!==W.own)out.push(`a stop for ${W.stops[0].initial.size} of ${W.own}`)}
 return out;
}
test('everything at once and in any order: only its own is ever closed, all of it, and nothing is left behind',async()=>{
 // The book is written at every step: slow on Windows, so fewer of them there.
 const only=process.env.SCALP_FUZZ_SEED,from=Number(process.env.SCALP_FUZZ_FROM)||1,seeds=only?[Number(only)]:Array.from({length:Number(process.env.SCALP_FUZZ_RUNS)||(process.platform==='win32'?5:40)},(_,i)=>from+i),bad=[];
 for(const seed of seeds){const out=await run(seed);if(out.length)bad.push(`seed ${seed}: ${out.join('; ')}`)}
 assert.deepEqual(bad,[]);
});
