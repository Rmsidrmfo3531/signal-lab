// One-off research worker. Aggregate results only. Never loads a trading account.
import path from 'node:path';
import fs from 'node:fs';
import {readCache,saveCache} from '../gate_history.mjs';
import {cachedPaperStudy} from '../gate_paper_sweep.mjs';
import {monthlyCohort,fixedCohort} from '../gate_cohorts.mjs';
const dir=process.argv[2],cache=path.dirname(dir),output=path.join(dir,'result.json');
const input=readCache(path.join(dir,'input.json'));
const shouldPause=()=>fs.existsSync(path.join(dir,'pause.flag'));
const onProgress=p=>process.stdout.write(JSON.stringify(p)+'\n');
const checkpoint=path.join(dir,'monthly.json');
const code=e=>String(e.code||e.message||'ERROR').replace(/[^A-Z0-9_]/g,'').slice(0,48);
try{
 let study=readCache(checkpoint);
 if(!study?.monthly){
  study=await cachedPaperStudy({dir:cache,input,shouldPause,onProgress});
  study.monthly=await monthlyCohort(cache,input,shouldPause,onProgress);
  saveCache(checkpoint,study);
 }
 // A missing fixed sample never invalidates a completed monthly control.
 try{
  study.snapshot=await fixedCohort({dir,input,from:study.monthly.from,shouldPause,onProgress});
 }catch(e){
  if(e.code==='PAUSED')throw e;
  study.snapshot={error:code(e)};
 }
 const raw=JSON.stringify(study);
 if(Buffer.byteLength(raw)>4*1024*1024)throw Error('SWEEP_SIZE');
 saveCache(path.join(dir,'study.json'),Buffer.from(raw));
 saveCache(output,{coverage:study.coverage,cases:study.rows.length,runs:study.runs,
  window:study.window,nominees:study.nominees,report:'scalp-gate/paper-sweep.json',
  fixedSymbols:study.snapshot.symbols?.filter(x=>x.listed).length??0,fixedError:study.snapshot.error??null});
}catch(e){
 saveCache(output,{error:code(e)});process.exitCode=e.code==='PAUSED'?75:1;
}
