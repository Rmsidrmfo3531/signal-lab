// Public price cache only. A separate low-priority process, never the live scanner.
import fs from 'node:fs';
import path from 'node:path';
import {deserialize} from 'node:v8';
import {gunzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
import {save,read} from '../once_study.mjs';
import {historyPages,readPage,HISTORY_VERSION,DAY} from '../gate_history.mjs';
import {restoreTape,packSignal} from '../gate_kst_study.mjs';
import {extendedMarket} from '../gate_kst_data.mjs';
import {matchedMinuteTape,minuteCandidates} from '../history_study.mjs';
import {selectSlots} from '../gate_slot_study.mjs';
import {cachedBars,cachedContext,cachedWindow} from '../research/gate_scalp/cached.mjs';
import {startBatch,assumptions} from '../research/gate_scalp/batch.mjs';

const SCHEMA=1;
const reportName='summary-v'+SCHEMA+'.json';
const pack = obj => JSON.stringify(obj,(_,v)=>typeof v==='number' ? +v.toFixed(8) : v);
const fail = reason => {throw Error(reason)};
const reasons = e => String(e?.code||e?.message||'ERROR').match(/^[A-Z0-9_]{1,60}$/)?.[0] || 'REVERSAL_ERROR';
const say = o => process.stdout.write(JSON.stringify(o)+'\n');
const count = (o,key,n=1) => {o[key]=(o[key]??0)+n};
const readShard=(file,from,to)=>{
  const raw=gunzipSync(fs.readFileSync(file),{maxOutputLength:128*1048576});
  const tape=restoreTape(deserialize(raw));
  if(tape.from!==from||tape.to!==to) fail('REVERSAL_SHARD');
  return tape;
};

// Only the final weeks of an earlier wide scan may be missing. Its historical
// segment reader is pinned to cacheOnly and never calls prepare or a venue.
function wideReader(cache,source,window,config,guard){
  let reader;
  return async(from,to,coverage)=>{
    const file=path.join(source,'wide-'+from+'.bin.gz');
    if(fs.existsSync(file)) return readShard(file,from,to);
    if(from<window.from+343*DAY) fail('REVERSAL_WIDE_INCOMPLETE');
    if(!reader){
      const input=read(path.join(cache,'paper-sweep-v1','input.json'))??read(path.join(source,'input.json'));
      const manifest=read(path.join(cache,'universe.json')),assets=read(path.join(cache,'contracts.json'));
      if(!input?.detect||!assets||manifest?.window?.from!==window.from||manifest.window.to!==window.to)
        fail('REVERSAL_NO_RANK');
      reader=extendedMarket({cache,dir:source,manifest,assets,cacheOnly:true,guard,config,detect:input.detect});
    }
    count(coverage,'rebuiltDays',(to-from)/DAY);
    return restoreTape(await reader.tape(from,to,true,packSignal,200));
  };
}

function getMinutes(cache) {
  return (symbol,start,end) => historyPages({symbol,start,end},'1m').flatMap(page=>{
    const rows=readPage(path.join(cache,'bars'),page);
    if(!rows) fail('MISSING_PAGE');
    return rows;
  });
}

export async function runCached({dir,onProgress=()=>{}}){
  if(!dir) fail('REVERSAL_DIRECTORY');
  const cache=path.join(path.dirname(dir),'gate-history');
  const source=path.join(cache,'kst-study-v1');
  const prior=read(path.join(source,'study.json'));
  const {config,window} = prior??{};
  if(prior?.version!==HISTORY_VERSION||prior.venue!=='GATEIO'||window?.to-window?.from!==365*DAY||
     !prior.coverage?.HOURS?.signals||config?.minScore!==70||config?.scoreTiers?.['B+']!==75||
     !config.quoteDay||!config.blockBShort) fail('REVERSAL_INPUT');
  const guard=()=>{
    if(fs.existsSync(path.join(dir,'pause.flag'))||fs.existsSync(path.join(source,'pause.flag'))) fail('PAUSED');
  };
  const context=cachedContext(cache,source), minutes=getMinutes(cache);
  const wide=wideReader(cache,source,window,config,guard);
  const venue=prior.fixtureOnly?'FIXTURE':'GATEIO';
  const report={schema:SCHEMA,venue,window,assumptions,coverage:{},rows:[],complete:false};
  const contextMemo=new Map();
  const contextAt=s=>{
    const k=s.symbol+'@'+s.at;
    if(!contextMemo.has(k)) contextMemo.set(k,context(s));
    return contextMemo.get(k);
  };
  async function section(phase){
    const seen=new Map(), seenMinute=new Map(), coverage={signals:0};
    const batch=startBatch(phase);
    for(let from=window.from;from<window.to;from+=7*DAY){
      guard();
      const to=Math.min(window.to,from+7*DAY);
      const large=phase==='wide';
      const pack=large?await wide(from,to,coverage):readShard(path.join(source,'base-'+from+'.bin.gz'),from,to);
      const tape=selectSlots(pack,large?'200':'120');
      count(coverage,'signals',tape.events.length);
      const selected=minuteCandidates(tape,config,{all:true,seen});
      count(coverage,'eligible',selected.length);
      const fine=new Map();
      if(phase==='minute'||phase==='indicators'){
        const pair=await matchedMinuteTape(tape,{...config,maxHoldMin:960},minutes,{all:true,seen:seenMinute,shouldPause:()=>{guard();return false}});
        for(const key of ['requested','accepted','failed','incomplete','disagree'])
          count(coverage,key,pair.stats[key]);
        for(const s of pair.m1.events) fine.set(s.symbol+'@'+s.at,s);
      }
      const windows=[];
      for(const s of selected){
        if(s.score<75) continue;
        const sub=fine.get(s.symbol+'@'+s.at);
        if(phase==='minute'&&!sub) continue;
        if(s.rank>120) count(coverage,'tail');
        const w=cachedWindow(s,large?{}:contextAt(s));
        if(!w){count(coverage,'missing');continue}
        if(!w.x.trend){count(coverage,'unknownTrend');continue}
        if(w.x.trend==='range') count(coverage,'range');
        if(sub){
          w.minute=cachedBars(sub,60000);
          if(!w.minute.length||w.minute[0][0]!==s.at) {
            count(coverage,'untradedOpen');
            if(phase==='minute')continue;
            delete w.minute;
          }
        }
        if(w.five) count(coverage,'indicator');
        if(Number.isFinite(w.retracedPct))count(coverage,'retraced');
        if(Number.isFinite(w.dd48h))count(coverage,'drop48');
        count(coverage,'ready');
        windows.push(w);
      }
      batch.feed(windows);
      onProgress({phase,done:(to-window.from)/DAY,total:365});
    }
    if(!coverage.signals||phase!=='wide'&&coverage.signals!==prior.coverage.HOURS.signals)
      fail('REVERSAL_SIGNAL_COUNT');
    const rows=batch.finish();
    return {coverage,rows};
  }
  for(const phase of ['base','minute','indicators','wide']){
    const file=path.join(dir,'phase-'+SCHEMA+'-'+phase+'.json');
    let result=read(file);
    if(result?.from!==window.from||result?.to!==window.to||result?.venue!==venue||
       !result?.coverage||!Array.isArray(result?.rows)||!result.rows.length){
      try{
        result={venue,from:window.from,to:window.to,...await section(phase)};
        save(file,pack(result));
      }catch(e){
        if(phase!=='wide'||e?.message==='PAUSED') throw e;
        report.coverage.wide={error:reasons(e)};
        continue;
      }
    }
    report.rows.push(...result.rows);
    report.coverage[phase]=result.coverage;
  }
  report.complete=true;
  report.partial=!!report.coverage.wide?.error||!report.coverage.minute?.ready||!report.coverage.indicators?.indicator;
  const text=pack(report);
  if(Buffer.byteLength(text)>16*1048576) fail('REVERSAL_SIZE');
  save(path.join(dir,reportName),text);
  return {ok:true,partial:report.partial,venue,runs:report.rows.length,coverage:report.coverage};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{say(await runCached({dir:process.argv[2],onProgress:say}))}
  catch(e){say({ok:false,error:reasons(e)});process.exitCode=1}
}
