// Cache-only Gate study. Weekly shards never reset the simulated account.
import fs from 'node:fs';
import path from 'node:path';
import {deserialize} from 'node:v8';
import {gunzipSync} from 'node:zlib';
import {DAY,readCache,saveCache,historyPages,readPage,HISTORY_VERSION} from '../gate_history.mjs';
import {KRW_PER_USDT} from '../gate_paper_sweep.mjs';
import {restoreTape} from '../gate_kst_study.mjs';
import {matchedMinuteTape} from '../history_study.mjs';
import {selectSlots,CAPITAL} from '../gate_slot_study.mjs';
import {trialCases,defenseCases,comboCases,preparationCases,c4Cases,atrCases} from '../gate_strategy_variants.mjs';
import {longContext,reboundCases,counterCases,counterScenarios,policyCases,policyBatch,scenarios as standardScenarios,c4Scenarios} from '../gate_policy_study.mjs';

const c4=process.argv[3]==='--c4';
const atr=process.argv[3]==='--atr';
const rebound=process.argv[3]==='--rebound';
const counter=process.argv[3]==='--counter'||rebound;
const scenarios=rebound?c4Scenarios:counter?counterScenarios:atr?[...c4Scenarios,['minute6',6,true,'m1'],['minuteFixed',14,false,'m1']]:c4?c4Scenarios:standardScenarios;
const prepare=process.argv[3]==='--prepare';
const combo=process.argv[3]==='--combo';
const defense=process.argv[3]==='--defense';
const trial=process.argv[3]==='--strategies';
const dir=process.argv[2],cache=path.dirname(dir),source=path.join(cache,'kst-study-v1');
const file=name=>path.join(dir,name);
const paused=()=>fs.existsSync(file('pause.flag'));
function minutes(symbol,start,end){
 return historyPages({symbol,start,end},'1m').flatMap(p=>{
  const rows=readPage(path.join(cache,'bars'),p);
  if(!rows)throw Error('MISSING_PAGE');
  return rows;
 });
}
// Weekly packs retain one pre-entry bar. Read older bars only from the original
// Gate cache, without downloading a different sample or using the entry candle.
function contextReader(){
 const manifest=readCache(path.join(cache,'universe.json'));
 const by=new Map(),pages=new Map();
 const input=readCache(path.join(cache,'paper-sweep-v1','input.json'))??readCache(path.join(source,'input.json'));
 const win=Number(input?.detect?.settings?.moveWindow)||6;
 for(const segment of manifest.segments){
  if(!by.has(segment.symbol))by.set(segment.symbol,[]);
  by.get(segment.symbol).push({...segment,pages:historyPages(segment)});
 }
 return s=>{
  const segment=by.get(s.symbol)?.find(x=>x.from<=s.at&&s.at<x.to);
  const rows=[];
  for(const page of segment?.pages??[]){
   if(page.start>=s.at||page.end<=s.at-2*DAY)continue;
   if(!pages.has(page)){
    if(pages.size>=16)pages.delete(pages.keys().next().value);
    pages.set(page,readPage(path.join(cache,'bars'),page)??[]);
   }
   rows.push(...pages.get(page));
  }
  return longContext(s,rows,win);
 };
}
async function run(){
 const prior=readCache(path.join(source,'study.json'));
 const {config,window:w}=prior;
 if(prior.version!==HISTORY_VERSION||prior.venue!=='GATEIO'||w.to-w.from!==365*DAY||
    config.minScore!==70||!config.quoteDay||!config.blockBShort)throw Error('POLICY_INPUT');
 const context=rebound?contextReader():null,contexts=new Map();
 const cases=rebound?reboundCases():counter?counterCases():atr?atrCases():c4?c4Cases():prepare?preparationCases():combo?comboCases():defense?defenseCases():trial?trialCases():policyCases(),report=readCache(file('study.json'))??{version:HISTORY_VERSION,schema:2,
  venue:prior.fixtureOnly?'FIXTURE':'GATEIO',window:w,config,capital:CAPITAL,krwPerUsdt:KRW_PER_USDT,
  scenarios,cases,coverage:{},rows:[],complete:false};
 if(report.window.from!==w.from||report.window.to!==w.to||JSON.stringify(report.cases)!==JSON.stringify(cases)||
    JSON.stringify(report.scenarios)!==JSON.stringify(scenarios))throw Error('POLICY_MISMATCH');
 // Pick inputs by required tape. Cost stress scenarios can follow minute tests.
 const full=scenarios.filter(x=>x[3]==='all'),matched=scenarios.filter(x=>x[3]!=='all');
 const batches=trial||atr||counter?[['base',full]]:[['base',full.slice(0,2)],['cost',full.slice(2)]];
 for(const [phase,tests] of [...batches,['minute',matched]]){
  if(report.coverage[phase])continue;
  const job=policyBatch(config,w,cases,tests,{details:combo||prepare||c4||atr||counter,daily:c4||atr||counter,counter}),seen=new Map(),stats={signals:0};
  function countAtr(events){
   for(const s of events){
    const k=!(s.atr>0)?'missing':s.atr>=8?'high':s.atr>=6?'middle':'low';
    stats[k]=(stats[k]||0)+1;
   }
  }
  for(let from=w.from;from<w.to;from+=7*DAY){
   if(paused())throw Object.assign(Error('PAUSED'),{code:'PAUSED'});
   const to=Math.min(w.to,from+7*DAY);
   const buf=fs.readFileSync(path.join(source,'base-'+from+'.bin.gz'));
   const tape=restoreTape(deserialize(gunzipSync(buf,{maxOutputLength:128*1048576})));
   if(tape.from!==from||tape.to!==to)throw Error('POLICY_RANGE');
   const all=selectSlots(tape,'120');
   if(rebound)for(const s of all.events){
    if(s.d!==1)continue;
    const key=s.symbol+'@'+s.at;
    if(!contexts.has(key))contexts.set(key,context(s));
    s.context=contexts.get(key);
    stats.longs=(stats.longs||0)+1;
    for(const field of ['drop48','drop24','retrace'])stats[field]=(stats[field]||0)+Number(Number.isFinite(s.context[field]));
   }
   stats.signals+=all.events.length;
   if(phase==='minute'){
    const pair=await matchedMinuteTape(all,{...config,maxHoldMin:960},minutes,{all:true,seen,shouldPause:paused});
    for(const k of ['requested','accepted','failed','incomplete','disagree'])stats[k]=(stats[k]||0)+pair.stats[k];
    if(atr)countAtr(pair.m1.events);
    job.feed(pair);
   }else {if(atr)countAtr(all.events);job.feed({all})}
   process.stdout.write(JSON.stringify({phase:'POLICY_'+phase.toUpperCase(),done:(to-w.from)/DAY,total:365})+'\n');
  }
  if(!stats.signals||stats.signals!==prior.coverage.HOURS.signals)throw Error('POLICY_SIGNALS');
  if(phase!=='minute'||stats.accepted)report.rows.push(...job.finish());
  report.coverage[phase]=stats;
  saveCache(file('study.json'),report);
 }
 report.complete=true;
 saveCache(file('study.json'),report);
 return {coverage:report.coverage,cases:cases.length,runs:report.rows.length,report:rebound?'scalp-gate/rebound-study.json':counter?'scalp-gate/counter-study.json':atr?'scalp-gate/atr-study.json':c4?'scalp-gate/c4-study.json':prepare?'scalp-gate/preparation-study.json':combo?'scalp-gate/combo-study.json':defense?'scalp-gate/defense-study.json':trial?'scalp-gate/strategy-study.json':'scalp-gate/policy-study.json'};
}
try{saveCache(file('result.json'),await run())}
catch(e){
 const error=String(e.code||e.message||'ERROR').replace(/[^A-Z0-9_]/g,'').slice(0,48);
 saveCache(file('result.json'),{error});process.exitCode=e.code==='PAUSED'?75:1;
}
