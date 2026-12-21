// Research-only source for the Gate scalp. Public candles, no trading client.
// Month membership uses *only* the preceding completed UTC month's volume.
// KST is used for returns and day stops. Cache pages are local, never in latest.json.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {gzipSync,gunzipSync} from 'node:zlib';
import {setTimeout as wait} from 'node:timers/promises';
import {GATEIO_HOST,startSpacedQueue} from './gateio_market.mjs';
import {normalizeGateContract} from './venue_market_data.mjs';
import {checkArchiveOverlap} from './gate_archives.mjs';
import {gateKlineRows,isCoinSymbol,VENUE_INTERVAL_MS} from './venue_charts.mjs';
import {readLimitedJSON} from './bingx_market.mjs';

export const DAY=86_400_000, BAR=300_000, KST=9*3600_000;
export const HISTORY_VERSION=3;
const PAGE=1998,MiB=1024**2;
const stable=new Set('USDC FDUSD TUSD BUSD USDP DAI USDE EUR PYUSD USD1 RLUSD XUSD BFUSD USDS AEUR'.split(' '));
const month=t=>new Date(t).toISOString().slice(0,7);
const atMonth=(t,offset=0)=>{const d=new Date(t);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+offset,1)};
const errorCode=e=>String(e?.code||(/^HISTORY_[A-Z_]+$/.test(e?.message)?e.message:e?.name)||'ERROR').replace(/[^A-Za-z0-9_]/g,'').slice(0,50);
export const readCache=(file,fallback=null)=>{try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return fallback}};
export function saveCache(file,value){
 const tmp=file+'.'+process.pid+'.tmp';
 fs.writeFileSync(tmp,Buffer.isBuffer(value)?value:JSON.stringify(value));
 fs.renameSync(tmp,file);
}
export function historyWindow(now=Date.now(),days=365){
 if(!Number.isSafeInteger(days)||days<365)throw Error('HISTORY_DAYS');
 // One additional completed day for the 24h exits of the final entry cohort.
 const to=Math.floor((now+KST)/DAY)*DAY-KST-DAY;
 return {from:to-days*DAY,to,days,readTo:to+DAY};
}
export function gateInstruments(raw){
 if(!Array.isArray(raw))throw Error('CONTRACTS_SCHEMA');
 const out=[];
 for(const row of raw){
  const c=normalizeGateContract(row);
  if(!c||c.tradfi||!isCoinSymbol(c.symbol)||stable.has(c.baseAsset)||!(+c.quantityStep>0&&+c.minQuantityBase>0&&+c.tickSize>0)
    ||(row.type&&row.type!=='direct'))continue;
  // Include known inactive instruments; their last quote decides when a replay can still trade.
  out.push({symbol:c.symbol,contract:c.venueSymbol,lot:+c.quantityStep,minQty:+c.minQuantityBase,tick:+c.tickSize,
   multiplier:+c.contractSizeBase,liveNow:c.tradable,fallback:c.decimalStepFallback,taker:+row.taker_fee_rate||null,
   maker:Number.isFinite(Number(row.maker_fee_rate))?Number(row.maker_fee_rate):null});
 }
 if(!out.some(x=>x.symbol==='BTCUSDT'))throw Error('CONTRACTS_EMPTY');
 return out;
}
export function monthlyVolume(rows){
 const by={};
 for(const [t,,,,,,qv] of rows){
  if(!(qv>0&&Number.isFinite(qv)))continue;
  const x=by[month(t)]??={days:0,volume:0};x.days++;x.volume+=qv;
 }
 return by;
}
export function historyUniverse(volumes,{from,to,size=120,minDays=10}){
 const months=[];
 for(let t=atMonth(from);t<to;t=atMonth(t,1)){
  const ref=month(t-1);
  const ranked=Object.entries(volumes).filter(([,by])=>by[ref]?.days>=minDays&&by[ref].volume>0)
   .sort(([a,x],[b,y])=>y[ref].volume-x[ref].volume||a.localeCompare(b)).map(([s])=>s);
  const symbols=ranked.slice(0,size);
  for(const s of ['BTCUSDT','ETHUSDT'])if(!symbols.includes(s)&&ranked.includes(s))symbols.push(s);
  months.push({month:month(t),ref,from:Math.max(t,from),to:Math.min(atMonth(t,1),to),eligible:ranked.length,symbols});
 }
 return months;
}
// Concatenate adjacent months. Warmup and post-window candles are not entry candidates.
export function historySegments(months,{warmup=2*DAY,after=DAY}={}){
 const by=new Map();
 for(const m of months)for(const s of m.symbols){
  if(!by.has(s))by.set(s,[]);
  const list=by.get(s),last=list.at(-1);
  if(last?.to===m.from)last.to=m.to;else list.push({symbol:s,from:m.from,to:m.to});
 }
 const priority=s=>s==='BTCUSDT'?0:s==='ETHUSDT'?1:2;
 return [...by.values()].flat().sort((a,b)=>priority(a.symbol)-priority(b.symbol)||a.from-b.from||b.to-a.to)
  .map(x=>({...x,start:x.from-warmup,end:x.to+after}));
}
export function gateReader({fetcher=globalThis.fetch,sleep=wait,now=Date.now,gapMs=400}={}){
 // A separate low-rate queue: live requests never wait behind historical reads.
 const queue=startSpacedQueue(gapMs,{maxInFlight:2,sleep,now});let pauseUntil=0;
 return async(endpoint,params={})=>{
  if(!['contracts','candlesticks','funding_rate'].includes(endpoint))throw Error('PUBLIC_HISTORY_ONLY');
  const url=GATEIO_HOST+'/api/v4/futures/usdt/'+endpoint+'?'+new URLSearchParams(params);
  for(let attempt=0;;attempt++){
   try{
    return await queue(async()=>{
     if(pauseUntil>now())await sleep(pauseUntil-now());
     const r=await fetcher(url,{method:'GET',redirect:'error',headers:{Accept:'application/json'},signal:AbortSignal.timeout(18_000)});
     if(!r.ok){
      if(r.status===429||r.status===418)pauseUntil=now()+1000*Math.max(60,Math.min(900,+r.headers?.get?.('retry-after')||0));
      await r.body?.cancel?.();
      throw Object.assign(Error('HTTP_'+r.status),{code:'HTTP_'+r.status,permanent:r.status<500&&![408,418,429].includes(r.status)});
     }
     return readLimitedJSON(r,12*MiB);
    });
   }catch(e){if(attempt>=2||e.permanent)throw e;await sleep(1000*2**attempt)}
  }
 };
}
export async function gatePage(get,asset,interval,from,to){
 const ms=VENUE_INTERVAL_MS[interval];
 if(!ms||from%ms||to%ms||!(to>from)||to-from>2000*ms)throw Error('RANGE_INVALID');
 // Gate's from/to are inclusive seconds. limit and range must not be combined.
 const query=(a,b)=>get('candlesticks',{contract:asset.contract,interval,from:a/1000,to:b/1000-1});
 const rest=async(a,b)=>{
  try{return await query(a,b)}catch(e){
   if(e?.code!=='HTTP_400'||b-a<=950*ms)throw e;
   const rows=[];
   for(let t=a;t<b;t+=950*ms)rows.push(...await query(t,Math.min(b,t+950*ms)));
   return rows;
  }
 };
 const raw=get.archive?await get.archive.range(asset.contract,interval,from,to,rest):await rest(from,to);
 if(!Array.isArray(raw)||raw.some(k=>!k||k.t==null||k.t===''||!Number.isInteger(+k.t)||+k.t<0||![k.o,k.h,k.l,k.c].every(v=>+v>0)))throw Error('HISTORY_SCHEMA');
 const rows=gateKlineRows(raw.map(k=>k.sum==null||k.sum===''||(Number(k.sum)===0&&Number(k.v)>0)?{...k,sum:undefined}:k),interval,{multiplier:asset.multiplier});
 if(!rows)throw Error('HISTORY_NUMERIC');
 const out=[];
 for(const [t,o,h,l,c,v,,q] of rows){
  if(t<from||t>=to)continue;
  if(t%ms||h<Math.max(o,c)||l>Math.min(o,c)||v<0||q<0)throw Error('HISTORY_OHLC');
  const a=[t,o,h,l,c,v,q],prev=out.at(-1);
  if(prev?.[0]===t){if(a.some((x,i)=>x!==prev[i]))throw Error('HISTORY_CONFLICT');continue}
  out.push(a);
 }
 if(raw.length&&!out.length)throw Error('HISTORY_TIME_SHIFT');
 return out;
}
export function historyPages(segment,interval='5m'){
 const pages=[],ms=VENUE_INTERVAL_MS[interval];
 if(!ms||segment.start%ms||segment.end%ms)throw Error('RANGE_INVALID');
 for(let t=segment.start;t<segment.end;t+=PAGE*ms)pages.push({symbol:segment.symbol,interval,start:t,end:Math.min(t+PAGE*ms,segment.end)});
 return pages;
}
function pageName(dir,{symbol,interval,start,end}){
 if(!/^[A-Z0-9]{1,24}USDT$/.test(symbol)||!Object.hasOwn(VENUE_INTERVAL_MS,interval))throw Error('CACHE_KEY');
 return path.join(dir,[symbol,interval,start,end].join('-')+'.json.gz');
}
export function readPage(dir,page){
 try{
  const rows=JSON.parse(gunzipSync(fs.readFileSync(pageName(dir,page)),{maxOutputLength:4*MiB}));
  const ms=VENUE_INTERVAL_MS[page.interval];
  if(Array.isArray(rows)&&rows.length<=PAGE&&rows.every((r,i)=>Array.isArray(r)&&r.length===7&&r.every(Number.isFinite)
    &&r[0]>=page.start&&r[0]<page.end&&!(r[0]%ms)&&(!i||r[0]>rows[i-1][0])&&r[3]>0&&r[3]<=Math.min(r[1],r[4])&&r[2]>=Math.max(r[1],r[4])&&r[5]>=0&&r[6]>=0))return rows;
 }catch{}
 return null;
}
export function historyCache(dir,{maxMiB=1200,freeMiB=3072}={}){
 fs.mkdirSync(dir,{recursive:true});
 let bytes=fs.readdirSync(dir,{withFileTypes:true}).filter(d=>d.isFile()).reduce((s,d)=>s+fs.statSync(path.join(dir,d.name)).size,0);
 const check=add=>{
  const st=fs.statfsSync(dir);
  if(bytes+add>maxMiB*MiB||st.bavail*st.bsize<freeMiB*MiB+add)throw Object.assign(Error('DISK_RESERVE'),{code:'DISK_RESERVE'});
 };
 return {get bytes(){return bytes},check:()=>check(0),put(page,rows){
  const b=gzipSync(JSON.stringify(rows),{level:2});check(b.length);
  saveCache(pageName(dir,page),b);bytes+=b.length;
 }};
}

async function mapInPairs(jobs,work){
 let i=0,stop=null;
 async function run(){
  while(!stop&&i<jobs.length){const j=i++;try{await work(jobs[j],j)}catch(e){stop=e}}
 }
 await Promise.all([run(),run()]);if(stop)throw stop;
}
// A checkpoint per successful page, including pre-listing empty pages. Failed requests are never cached.
export async function collectGateHistory({dir,get=gateReader(),window=historyWindow(),size=120,onProgress=()=>{},shouldPause=()=>false,
 now=Date.now,cacheOptions}){
 const pagesDir=path.join(dir,'bars'),cache=historyCache(pagesDir,cacheOptions);
 const listFile=path.join(dir,'contracts.json'),stats={requests:0,reused:0,failed:0,errors:{},empty:0};
 const guard=()=>{if(shouldPause())throw Object.assign(Error('PAUSED'),{code:'PAUSED'})};
 cache.check();guard();
 const assets=readCache(listFile)??gateInstruments(await get('contracts'));
 if(!fs.existsSync(listFile))saveCache(listFile,assets);
 const by=new Map(assets.map(a=>[a.symbol,a]));
 if(get.archive?.file){
  stats.overlap=[];
  for(const s of ['BTCUSDT','ETHUSDT'])if(by.has(s))stats.overlap.push(await checkArchiveOverlap(get,by.get(s),window.to));
 }
 let last=-Infinity,consecutive=0;
 function progress(phase,done,total,extra={},force=false){
  if(force||now()-last>=15_000){
   last=now();onProgress({phase,done,total,...stats,cacheMiB:Math.ceil(cache.bytes/MiB),archive:get.archive?.stats,...extra});
  }
 }
 async function load(page){
  guard();
  let rows=readPage(pagesDir,page);
  if(rows){stats.reused++;return rows}
  stats.requests++;
  try{
   rows=await gatePage(get,by.get(page.symbol),page.interval,page.start,page.end);
   consecutive=0;
  }catch(e){
   const k=errorCode(e);stats.failed++;stats.errors[k]=(stats.errors[k]||0)+1;
   progress('RETRY',stats.failed,60,{symbol:page.symbol,interval:page.interval,first:page.start,reason:k},true);
   if(++consecutive>=8||stats.failed>=60)throw e;
   return null;
  }
  if(!rows.length)stats.empty++;
  cache.put(page,rows);return rows;
 }
 const volumes={};let done=0;
 progress('DAILY',0,assets.length);
 // Do not use a single candle from the target month in ranking, even to test its membership.
 const dailyStart=atMonth(window.from,-1),dailyEnd=atMonth(window.to-1);
 await mapInPairs(assets,async a=>{
  const rows=[];
  for(const p of historyPages({symbol:a.symbol,start:dailyStart,end:dailyEnd},'1d')){
   const rs=await load(p);if(rs)rows.push(...rs);
  }
  volumes[a.symbol]=monthlyVolume(rows);
  progress('DAILY',++done,assets.length);
 });
 const months=historyUniverse(volumes,{...window,size});
 if(months.some(m=>!m.symbols.includes('BTCUSDT')||m.symbols.length<Math.min(size,10)))throw Error('THIN_UNIVERSE');
 // A failed daily response could move the cutoff. Retry the missing reads before freezing ranks.
 if(stats.failed)throw Object.assign(Error('DAILY_INCOMPLETE'),{code:'DAILY_INCOMPLETE'});
 const segments=historySegments(months);
 const manifest={window,size,months,segments};
 saveCache(path.join(dir,'universe.json'),manifest);
 done=0;
 let bars=0,observed=0,expected=0;
 for(const s of segments)expected+=(s.to-s.from)/BAR;
 const tasks=segments.flatMap(s=>historyPages(s).map(p=>({p,s})));
 const gaps=[];
 progress('5M',0,tasks.length,{bars,observed,expected},true);
 await mapInPairs(tasks,async({p,s})=>{
  const rows=await load(p);
  if(!rows)gaps.push(p);
  if(rows){bars+=rows.length;for(const r of rows)if(r[0]>=s.from&&r[0]<s.to)observed++}
  progress('5M',++done,tasks.length,{bars,observed,expected});
 });
 progress('5M',done,tasks.length,{bars,observed,expected},true);
 // Retain a small number of individually unavailable markets as explicit, uncached gaps.
 // The next run may recover those pages; a missing page is never filled at yesterday's price.
 if(stats.failed&&(!gaps.length||gaps.some(p=>p.symbol==='BTCUSDT')||gaps.length>Math.ceil(tasks.length*.01)))throw Object.assign(Error('PAGES_INCOMPLETE'),{code:'PAGES_INCOMPLETE'});
 manifest.gaps=gaps;
 saveCache(path.join(dir,'universe.json'),manifest);
 if(!observed)throw Error('NO_FIVE_MINUTE_DATA');
 const coverage={...stats,universeSource:'GATE_CONTRACT_SNAPSHOT',assets:assets.length,inactiveKnown:assets.filter(a=>!a.liveNow).length,
  symbols:new Set(segments.map(x=>x.symbol)).size,months:months.length,pages:done,bars,observed,expected,
  archive:get.archive?{...get.archive.stats}:null,missing:expected-observed,coveragePct:+(100*observed/expected).toFixed(3),cacheMiB:Math.ceil(cache.bytes/MiB)};
 saveCache(path.join(dir,'coverage.json'),coverage);
 return {coverage,manifest,assets};
}

// Each completed week emits progress. Bound both silence and overall use of the idle study window.
export function slotWatchExpired(startedAt,progress,now){
 return now-Math.max(startedAt,progress?.at??startedAt)>=5*60_000||now-startedAt>=45*60_000;
}

// The server starts a private, low-priority worker. No order or private account object crosses this boundary.
export class GateHistoryJob{
 constructor({directory,paperSweep=false,kstStudy=false,slotStudy=false,policyStudy=false,strategyStudy=false,defenseStudy=false,preparationStudy=false,atrStudy=false,counterStudy=false,reboundStudy=false,c4Study=false,comboStudy=false,enabled=true,now=Date.now,onDone=()=>{},busy=()=>false,spawnFn=spawn,priority=os.setPriority,
  payload=()=>({}),script=fileURLToPath(new URL('./scripts/gate-history.mjs',import.meta.url))}={}){
  if(strategyStudy||defenseStudy||comboStudy||preparationStudy||atrStudy||counterStudy||reboundStudy||c4Study)policyStudy=true;
  this.dir=directory&&path.join(directory,'gate-history');
  if((paperSweep||kstStudy||slotStudy||policyStudy)&&this.dir){
   this.paperWindow=readCache(path.join(this.dir,'universe.json'))?.window;
   this.dir=path.join(this.dir,reboundStudy?'rebound-study-v1':counterStudy?'counter-study-v1':atrStudy?'atr-study-v1':c4Study?'c4-study-v1':preparationStudy?'preparation-study-v1':comboStudy?'combo-study-v1':defenseStudy?'defense-study-v1':strategyStudy?'strategy-study-v1':policyStudy?'policy-study-v1':slotStudy?'slot-study-v1':kstStudy?'kst-study-v1':'paper-sweep-v1');
  }
  this.file=this.dir&&path.join(this.dir,'state.json');this.child=null;
  this.flag=this.dir&&path.join(this.dir,'pause.flag');
  Object.assign(this,{paperSweep,kstStudy,slotStudy,policyStudy,strategyStudy,defenseStudy,comboStudy,preparationStudy,atrStudy,counterStudy,reboundStudy,c4Study,enabled,now,onDone,busy,spawnFn,priority,payload,script});
  const state=this.file&&readCache(this.file);
  this.state=state?.version===HISTORY_VERSION?state:{version:HISTORY_VERSION,status:'NEW',failures:0,window:state?.window??null};
  if(this.state.status==='RUNNING')this.state.status='INTERRUPTED';
  // The previous five-minute wall clock could kill an actively advancing first pass.
  // Let just that first interrupted pass retry in the startup window, keeping the failure count.
  const s=this.state;
  if(slotStudy&&s.status==='FAILED'&&s.error==='CHILD_EXIT'&&s.failures===1&&
    s.progress?.done>0&&s.progress.at-s.startedAt>=4*60_000)delete s.nextTry;
 }
 save(){saveCache(this.file,this.state)}
 status(){return this.enabled?{...this.state}:{status:'OFF'}}
 reportFile(){
  if(!this.enabled||!this.dir)return null;
  const pending=this.state.status==='RUNNING'&&(this.kstStudy||['MINUTE_READ','MINUTE_REPLAY'].includes(this.state.progress?.phase));
  const partialSlots=(this.slotStudy||this.policyStudy)&&['RUNNING','PAUSED','FAILED'].includes(this.state.status);
  if(!pending&&!partialSlots&&this.state.status!=='DONE')return null;
  try{
   const p=path.join(this.dir,'study.json');
   if(fs.statSync(p).size>4*MiB)return null;
   let raw=fs.readFileSync(p,'utf8'),report=JSON.parse(raw);
   // The first paper sweep passed serialized JSON to saveCache. Unwrap that format once.
   if(this.paperSweep&&typeof report==='string'){
    raw=report;
    report=JSON.parse(raw);
   }
   if((this.paperSweep||this.slotStudy||this.policyStudy)&&(report.venue!=='GATEIO'||!Array.isArray(report.rows)))return null;
   if(this.paperSweep&&report.complete!==true)return null;
   if((this.slotStudy||this.policyStudy)&&(!report.coverage?.base||!report.rows.length||report.complete!==(this.state.status==='DONE')))return null;
   if(report.version!==HISTORY_VERSION||report.schema!==2)return null;
   if(this.kstStudy){
    if(report.venue!=='GATEIO'||!Array.isArray(report.rows)||!report.rows.length)return null;
    if(report.complete!==true&&!(pending&&report.complete===false))return null;
   }else if(!partialSlots&&!report.complete&&(!pending||report.minute?.pending!==true))return null;
   return raw;
  }catch{return null}
 }
 tick(){
  if(!this.enabled||!this.dir||this.state.status==='DONE'||this.state.failures>=4)return false;
  if(this.busy()){
   if(this.child)fs.writeFileSync(this.flag,'1');
   return false;
  }
  if(this.child||this.now()<(this.state.nextTry??0))return false;
  fs.mkdirSync(this.dir,{recursive:true});
  const output=path.join(this.dir,'result.json');
  fs.rmSync(this.flag,{force:true});fs.rmSync(output,{force:true});
  this.state.window??=this.paperWindow??historyWindow(this.now());
  const {replay,detect,size,currentDayStopPct,maxTotalMarginPct}=this.payload();
  saveCache(path.join(this.dir,'input.json'),{window:this.state.window,replay,detect,size,currentDayStopPct,maxTotalMarginPct});
  this.state.status='RUNNING';this.state.startedAt??=this.now();this.state.error=null;this.state.progress=null;
  this.save();
  let child;
  const finish=(code)=>{
   if(this.child!==child)return;
   this.child=null;
   const r=readCache(output);
   if(code===0&&r?.coverage){
    this.state.status='DONE';this.state.result=r;this.state.finishedAt=this.now();
   }else if(code===75){this.state.status='PAUSED'}
   else{
    this.state.status='FAILED';this.state.error=r?.error||'CHILD_EXIT';
    this.state.failures++;this.state.nextTry=this.now()+this.state.failures*10*60_000;
   }
   try{this.save();this.onDone()}catch{}
  };
  try{
   child=this.spawnFn(process.execPath,['--max-old-space-size=384',this.script,this.dir,...(this.reboundStudy?['--rebound']:this.counterStudy?['--counter']:this.atrStudy?['--atr']:this.c4Study?['--c4']:this.preparationStudy?['--prepare']:this.comboStudy?['--combo']:this.defenseStudy?['--defense']:this.strategyStudy?['--strategies']:[])],
    {stdio:['ignore','pipe','ignore'],env:{PATH:process.env.PATH,NODE_ENV:'production'}});
  }catch{child=null;finish(1);return false}
  this.child=child;
  try{if(child.pid)this.priority(child.pid,19)}catch{}
  let buf='';
  child.stdout?.on('data',chunk=>{
   buf+=chunk;
   let idx;while((idx=buf.indexOf('\n'))>=0){
    const line=buf.slice(0,idx);buf=buf.slice(idx+1);
    try{
     const prev=this.state.progress,at=this.now();
     this.state.progress={...JSON.parse(line),at};
     if(prev?.phase!==this.state.progress.phase||at-(this.lastPing||0)>10*60_000){
      this.lastPing=at;this.save();this.onDone();
     }
    }catch{}
   }
   if(buf.length>8192)buf='';
  });
  child.once('error',()=>finish(1));child.once('exit',finish);return true;
 }
 stop(){if(this.child)this.child.kill()}
}
