// Gate-specific public inputs for the same replay as the Binance control. Never pass a private client to this module.
import path from 'node:path';
import {DAY,HISTORY_VERSION,gatePage,gateReader,readCache,saveCache,historyCache,historyPages,readPage} from './gate_history.mjs';
import {hasContractRate} from './history_portfolio.mjs';
import {chronologicalSplits,minuteCandidates,replayPrecision,runVenueStudy} from './history_study.mjs';
const H4=14400000;
const safePause=check=>{if(check())throw Object.assign(Error('PAUSED'),{code:'PAUSED'})};
const bounds=(segments)=>{
 const spans=new Map();
 for(const s of segments){
  if(!/^[A-Z0-9]{1,20}USDT$/.test(s.symbol))throw Error('BAD_INSTRUMENT');
  const span=spans.get(s.symbol)??{symbol:s.symbol,from:s.from,to:s.to};
  span.from=Math.min(span.from,s.from);span.to=Math.max(span.to,s.to);spans.set(s.symbol,span);
 }
 return spans;
};
export function supplementalPages(s){
 const list=(interval,ms,n)=>historyPages({symbol:s.symbol,start:Math.floor(s.from/ms)*ms-ms*n,end:Math.floor((s.to+DAY)/ms)*ms},interval);
 return {day:list('1d',DAY,185),h4:list('4h',H4,550)};
}
export function fundingRows(raw,start,end){
 if(!Array.isArray(raw))throw Error('FUNDING_SCHEMA');
 const seen=new Map();
 for(const x of raw){
  const t=+x?.t*1000,rate=+x?.r;
  if(!(Number.isSafeInteger(t)&&t>0&&Number.isFinite(rate)&&Math.abs(rate)<1)||x?.r==null||x.r==='')throw Error('FUNDING_ROW');
  if(t<start||t>=end)continue;
  if(seen.has(t)&&seen.get(t)!==rate)throw Error('FUNDING_CONFLICT');
  seen.set(t,rate);
 }
 return [...seen].sort((a,b)=>a[0]-b[0]);
}
export async function fetchFunding(get,asset,span,shouldPause=()=>false){
 const out=[],start=span.from-DAY,end=span.to+DAY;
 // At most 40 days (960 hourly payments). An API that ignores range parameters must not
 // have its latest rates copied backwards. Missing payments stay marked as estimates.
 for(let from=start;from<end;from+=40*DAY){
  safePause(shouldPause);
  const to=Math.min(end,from+40*DAY);
  const params={contract:asset.contract,from:from/1000,to:to/1000-1,limit:1000};
  const raw=await get('funding_rate',params);
  out.push(...fundingRows(raw,from,to));
  if(raw.length&&raw.every(x=>+x.t*1000>=to)){
   // A latest-only response may still contain valid payments near the end of this symbol's window.
   out.push(...fundingRows(raw,to,end));break;
  }
 }
 return out.sort((a,b)=>a[0]-b[0]);
}
export function gateSource({dir,manifest,assets,get=gateReader(),onProgress=()=>{},shouldPause=()=>false,cacheOptions}){
 const pagesDir=path.join(dir,'bars'),cache=historyCache(pagesDir,cacheOptions),spans=bounds(manifest.segments);
 const by=new Map(assets.map(a=>[a.symbol,a]));
 const gaps=new Set((manifest.gaps||[]).map(p=>p.symbol+'@'+p.start));
 const fundingFile=s=>path.join(pagesDir,s+'-funding.json');
 const stats={fundingRows:0,fundingSymbols:0,missingFunding:0,missingTrend:0};
 const download=async page=>{
  safePause(shouldPause);
  const hit=readPage(pagesDir,page);
  if(hit)return hit;
  const rows=await gatePage(get,by.get(page.symbol),page.interval,page.start,page.end);
  cache.put(page,rows);return rows;
 };
 const load=(pages,a=-Infinity,b=Infinity)=>{
  const rows=[];
  for(const page of pages){
   if(page.start>=b||page.end<=a)continue;
   const r=readPage(pagesDir,page);
   if(!r&&page.interval==='5m'&&gaps.has(page.symbol+'@'+page.start))continue;
   if(!r)throw Error('CORRUPT_PRICE_CACHE');
   for(const x of r)if(x[0]>=a&&x[0]<b)rows.push(x);
  }
  return rows;
 };
 async function prepare(){
  let done=0,failures=0;
  for(const span of spans.values()){
   safePause(shouldPause);
   const {h4,day}=supplementalPages(span);
   let n=0;
   for(const page of [...h4,...day])n+=(await download(page)).length;
   if(!n)stats.missingTrend++;
   const s=span.symbol,file=fundingFile(s);
   let rows=readCache(file);
   if(!Array.isArray(rows)&&failures<4){
    try{
     rows=await fetchFunding(get,by.get(s),span,shouldPause);
     if(rows.length){cache.check();saveCache(file,rows);failures=0}
     else failures++;
    }catch(e){
     if(['PAUSED','DISK_RESERVE','HTTP_429','HTTP_418'].includes(e?.code))throw e;
     failures++;
    }
   }
   if(rows?.length){stats.fundingSymbols++;stats.fundingRows+=rows.length}else stats.missingFunding++;
   if(++done%5===0||done===spans.size)onProgress({phase:'CONTEXT',done,total:spans.size,...stats});
  }
  return stats;
 }
 return {prepare,
  bars:(segment,a,b)=>load(historyPages(segment),a,b),
  context:s=>{
   const {h4,day}=supplementalPages(spans.get(s));
   return {h4:load(h4),day:load(day),funding:readCache(fundingFile(s),[])};
  },
  async minutes(s,start,end){
   if(!by.has(s))throw Error('BAD_SYMBOL');
   const rows=[];for(const p of historyPages({symbol:s,start,end},'1m'))rows.push(...await download(p));
   return rows;
  }};
}
// Group reads by contract and time so a monthly archive is reused, while replaying
// the resulting observations in time order. Read at most two contracts at once.
export async function prepareMinuteWindows(windows,read,{onProgress=()=>{},shouldPause=()=>false}={}){
 const by=new Map(),missing=new Set(),errors={};
 for(const w of windows){
  if(!by.has(w.symbol))by.set(w.symbol,[]);
  by.get(w.symbol).push(w);
 }
 const groups=[...by.values()];
 let index=0,done=0,stop=null;
 const notify=()=>onProgress({phase:'MINUTE_READ',done,total:windows.length,failed:missing.size,errors:{...errors}});
 notify();
 async function worker(){
  while(!stop&&index<groups.length){
   const group=groups[index++].sort((a,b)=>a.at-b.at);
   for(const {symbol,at,end} of group){
    if(stop)return;
    try{
     safePause(shouldPause);
     await read(symbol,at,end);
    }catch(e){
     if(['PAUSED','DISK_RESERVE','HTTP_429','HTTP_418','ARCHIVE_HTTP_429'].includes(e.code)){stop=e;return}
     const code=String(e.code||'UNAVAILABLE').replace(/[^A-Z0-9_]/g,'').slice(0,40);
     errors[code]=(errors[code]||0)+1;missing.add(symbol+'@'+at);
    }
    if(++done%25===0)notify();
   }
  }
 }
 await Promise.all([worker(),worker()]);
 if(stop)throw stop;
 notify();
 return {missing,errors};
}
export async function gateVenueStudy({dir,data,input,get=gateReader(),onProgress=()=>{},shouldPause=()=>false,cacheOptions,options={}}){
 const {manifest,assets,coverage}=data;
 chronologicalSplits(manifest.window);
 const source=gateSource({dir,manifest,assets,get,onProgress,shouldPause,cacheOptions});
 const context=await source.prepare();
 const used=new Set(manifest.segments.map(x=>x.symbol));
 const rates=assets.filter(a=>used.has(a.symbol)&&hasContractRate(a)).map(a=>a.taker);
 context.fees={source:'GATE_CONTRACT_TAKER_SNAPSHOT',fallbackBps:input.replay.feeBps??6,contracts:used.size,priced:rates.length,
  min:rates.length?Math.min(...rates):null,max:rates.length?Math.max(...rates):null};
 const config={...input.replay,contractTaker:true,dailyRealizedLossPct:input.currentDayStopPct??10,maxTotalMarginPct:input.maxTotalMarginPct??60};
 const market={source,manifest,assets,detect:input.detect,config};
 const windows=[],seen=new Map();
 const onTape=async(tape,split)=>{
  if(split.name!=='year')return;
  for(const s of minuteCandidates(tape,config,{all:true,seen})){
   windows.push({symbol:s.symbol,at:s.at,end:s.at+(config.maxHoldMin+6)*60000});
  }
 };
 const onLock=x=>saveCache(path.join(dir,'lock.json'),x);
 const ledgers={};
 function onRun(stage,row,run){
  if(stage==='year'&&row.capital===1700&&!row.compound&&!row.stress){
   ledgers[row.id]=run.days.map(x=>[x.day,+x.net.toFixed(6),+x.low.toFixed(6),x.entries,x.exits,x.blocked]);
  }
 }
 const result=await runVenueStudy({market,venue:'GATEIO',chunkDays:14,onTape,onLock,onRun,onProgress,shouldPause,...options});
 const report={schema:2,version:HISTORY_VERSION,coverage,context,config,detect:input.detect,ledgers,...result};
 const file=path.join(dir,'study.json');
 saveCache(file,{...report,complete:false,minute:{pending:true,total:windows.length}});
 const {missing,errors}=await prepareMinuteWindows(windows,source.minutes,{shouldPause,onProgress});
 const minuteGet=(s,a,b)=>{
  if(missing.has(s+'@'+a))throw Error('MINUTE_UNAVAILABLE');
  return source.minutes(s,a,b);
 };
 const minute=await replayPrecision({market,get:minuteGet,locked:result.locked,chunkDays:options.chunkDays??14,shouldPause,onProgress});
 if(minute.stats.requested!==windows.length)throw Error('MINUTE_CANDIDATE_MISMATCH');
 minute.errors=errors;
 saveCache(file,{...report,minute,complete:true});
 return {coverage,context,period:result.full,tested:result.tested,locked:result.locked,checks:result.checks,minute:minute.stats,
  reference:result.summary.reference_1700_fixed?.stats,report:'scalp-gate/annual-study.json'};
}
