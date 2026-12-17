// One-time, resumable public market study. No private credentials or orders.
import path from 'node:path';
import fs from 'node:fs';
import {serialize,deserialize} from 'node:v8';
import {gzipSync,gunzipSync} from 'node:zlib';
import {DAY,readCache,saveCache,HISTORY_VERSION} from '../gate_history.mjs';
import {extendedMarket} from '../gate_kst_data.mjs';
import {HOLDS,cases,streamCase,packSignal,restoreTape} from '../gate_kst_study.mjs';
import {matchedMinuteTape} from '../history_study.mjs';

const dir=process.argv[2],cache=path.dirname(dir);
const file=name=>path.join(dir,name);
const notify=p=>process.stdout.write(JSON.stringify(p)+'\n');
let nextDiskCheck=0;
function guard(){
 if(fs.existsSync(file('pause.flag')))throw Object.assign(Error('PAUSED'),{code:'PAUSED'});
 if(Date.now()>nextDiskCheck){
  const st=fs.statfsSync(dir);
  if(st.bavail*st.bsize<3100*1048576)throw Error('DISK_RESERVE');
  nextDiskCheck=Date.now()+10000;
 }
}
async function run(){
 const manifest=readCache(path.join(cache,'universe.json')),assets=readCache(path.join(cache,'contracts.json'));
 const input=readCache(path.join(cache,'paper-sweep-v1','input.json'))??readCache(file('input.json'));
 const {window}=manifest;
 if(window.to-window.from!==365*DAY||!input?.replay||manifest.size!==120)throw Error('KST_INPUT');
 const config={...input.replay,contractTaker:true,feeBps:6,slipBps:3,quoteDay:true,
  dailyRealizedLossPct:input.currentDayStopPct??10,maxTotalMarginPct:input.maxTotalMarginPct??60};
 if(config.minScore!==70||config.scoreTiers['B+']!==75||!config.blockBShort)throw Error('KST_SCORE');
 const data=extendedMarket({cache,dir,assets,manifest,guard,notify,config,detect:input.detect});
 const report=readCache(file('study.json'))??{version:HISTORY_VERSION,schema:2,venue:'GATEIO',complete:false,window,config,
  months:data.months.map(m=>[m.month,m.ref,m.symbols.length]),symbols:assets.length,coverage:{},rows:[],groups:[]};
 const save=()=>{
  const b=Buffer.from(JSON.stringify(report));
  if(b.length>4*1048576)throw Error('KST_SIZE');
  saveCache(file('study.json'),b);
 };
 // One local cache per time slice. No raw candles leave this worker.
 async function batch(key,defs,expanded=false,minute=false){
  if(report.groups.includes(key))return;
  const jobs=defs.map(d=>streamCase(d,config,window)),seen=new Map();
  const coverage={signals:0,eligible:0,observed:0,requested:0,accepted:0,failed:0,incomplete:0,disagree:0};
  for(let from=window.from;from<window.to;){
   guard();
   const to=Math.min(window.to,from+7*DAY);
   const p=file((expanded?'wide':'base')+'-'+from+'.bin.gz');
   let tape;
   if(!minute&&fs.existsSync(p)){
    tape=restoreTape(deserialize(gunzipSync(fs.readFileSync(p),{maxOutputLength:128*1048576})));
   }else{
    const raw=await data.tape(from,to,expanded,minute?null:packSignal);
    if(minute){
     const pair=await matchedMinuteTape(raw,{...config,maxHoldMin:960},data.base.source.minutes,
      {all:true,seen,shouldPause:()=>fs.existsSync(file('pause.flag'))});
     for(const k of ['requested','accepted','failed','incomplete','disagree'])coverage[k]+=pair.stats[k];
     for(let j=0;j<jobs.length;j++)jobs[j].feed(defs[j].tag==='matched'?pair.m5:pair.m1);
     tape=raw;
    }else{
     tape=raw;
     saveCache(p,gzipSync(serialize(tape),{level:1}));
     restoreTape(tape);
    }
   }
   if(!minute)for(const job of jobs)job.feed(tape);
   coverage.signals+=tape.events.length;
   coverage.eligible+=tape.stats.eligibleBars+(tape.stats.extraEligible||0);
   coverage.observed+=tape.stats.observedBars+(tape.stats.extraObserved||0);
   from=to;
   notify({phase:'KST_'+key,done:(to-window.from)/DAY,total:365,cases:jobs.length,finished:report.rows.length});
  }
  if(!coverage.observed||minute&&!coverage.accepted)throw Error('KST_NO_DATA');
  report.rows.push(...jobs.map(j=>j.finish()));
  report.groups.push(key);report.coverage[key]=coverage;
  save();
 }
 const main=cases(120);
 await batch('HOURS',main);
 await batch('TOP80',cases(80));
 const precision=HOLDS.flatMap(([h,f])=>['matched','minute','lag'].map(tag=>({h,f,size:120,tag,delay:tag==='lag'?1:0})));
 await batch('MINUTE',precision,false,true);
 if(!report.groups.includes('TOP200')){
  await data.prepare();report.reads=data.stats();
 }
 for(const size of [200,150,250,300,0])await batch('TOP'+(size||'ALL'),cases(size),true);
 report.complete=true;save();
 return {coverage:report.coverage,cases:report.rows.length,report:'scalp-gate/kst-study.json'};
}
try{saveCache(file('result.json'),await run())}
catch(e){
 const error=String(e.code||e.message||'ERROR').replace(/[^A-Z0-9_]/g,'').slice(0,48);
 saveCache(file('result.json'),{error});process.exitCode=e.code==='PAUSED'?75:1;
}
