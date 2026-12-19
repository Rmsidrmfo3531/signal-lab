// Offline replay. Read completed public-price cache shards, write only study aggregates.
import fs from 'node:fs';
import path from 'node:path';
import {deserialize} from 'node:v8';
import {gunzipSync} from 'node:zlib';
import {DAY,readCache,saveCache,historyPages,readPage,HISTORY_VERSION} from '../gate_history.mjs';
import {KRW_PER_USDT} from '../gate_paper_sweep.mjs';
import {restoreTape} from '../gate_kst_study.mjs';
import {matchedMinuteTape} from '../history_study.mjs';
import {slotBatch,selectSlots,CAPITAL} from '../gate_slot_study.mjs';

const dir=process.argv[2],cache=path.dirname(dir),source=path.join(cache,'kst-study-v1');
const file=name=>path.join(dir,name);
const paused=()=>fs.existsSync(file('pause.flag'));
function load(prefix,from,to){
 const data=fs.readFileSync(path.join(source,prefix+'-'+from+'.bin.gz'));
 const tape=deserialize(gunzipSync(data,{maxOutputLength:128*1048576}));
 if(tape.from!==from||tape.to!==to)throw Error('SLOT_RANGE');
 return restoreTape(tape);
}
function minutes(symbol,start,end){
 return historyPages({symbol,start,end},'1m').flatMap(p=>{
  const rows=readPage(path.join(cache,'bars'),p);
  if(!rows)throw Error('MISSING_PAGE');
  return rows;
 });
}
async function run(){
 const prior=readCache(path.join(source,'study.json'));
 const {config,window:w}=prior;
 if(prior.version!==HISTORY_VERSION||prior.venue!=='GATEIO'||w.to-w.from!==365*DAY||
  config.minScore!==70||!config.quoteDay||!config.blockBShort)throw Error('SLOT_INPUT');
 const report=readCache(file('study.json'))??{version:HISTORY_VERSION,schema:2,venue:'GATEIO',window:w,
  config,capital:CAPITAL,krwPerUsdt:KRW_PER_USDT,coverage:{},rows:[],complete:false};
 if(report.window.from!==w.from||report.window.to!==w.to)throw Error('SLOT_WINDOW');
 async function batch(prefix,groups){
  const phase='SLOTS_'+prefix.toUpperCase();
  if(report.coverage[prefix])return;
  const jobs=groups.map(k=>slotBatch(k,config,w)),seen=new Map();
  const stats={signals:0,selected:groups.map(()=>0)};
  for(let from=w.from;from<w.to;from+=7*DAY){
   if(paused())throw Object.assign(Error('PAUSED'),{code:'PAUSED'});
   const to=Math.min(w.to,from+7*DAY);
   const tape=load(prefix==='wide'?'wide':'base',from,to);
   stats.signals+=tape.events.length;
   let pair;
   if(prefix==='minute'){
    pair=await matchedMinuteTape(tape,{...config,maxHoldMin:960},minutes,{all:true,seen,shouldPause:paused});
    for(const k of ['requested','accepted','failed','incomplete','disagree'])stats[k]=(stats[k]||0)+pair.stats[k];
   }
   for(const [i,g] of groups.entries()){
    const selected=pair?(g==='matched'?pair.m5:pair.m1):selectSlots(tape,g);
    stats.selected[i]+=selected.events.length;
    jobs[i].feed(selected);
   }
   process.stdout.write(JSON.stringify({phase,done:(to-w.from)/DAY,total:365})+'\n');
  }
  if(!stats.signals||prefix==='base'&&stats.selected[0]!==prior.coverage.HOURS.signals)throw Error('SLOT_SIGNALS');
  if(prefix!=='minute'||stats.accepted)report.rows.push(...jobs.flatMap(j=>j.finish()));
  report.coverage[prefix]={groups,...stats};
  saveCache(file('study.json'),report);
 }
 await batch('base',['120']);
 await batch('minute',['matched','minute','lag']);
 await batch('wide',['C50','200']);
 report.complete=true;
 saveCache(file('study.json'),report);
 return {coverage:report.coverage,cases:report.rows.length,report:'scalp-gate/slot-study.json'};
}
try{saveCache(file('result.json'),await run())}
catch(e){
 const error=String(e.code||e.message||'ERROR').replace(/[^A-Z0-9_]/g,'').slice(0,48);
 saveCache(file('result.json'),{error});process.exitCode=e.code==='PAUSED'?75:1;
}
