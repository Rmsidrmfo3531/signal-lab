// Process memory measurement (user 2026-12-09 11:39 KST "본체 메모리 줄이기"): record only. Nothing here decides a trade,
// changes a cache or frees anything the server reads; the server's report (latest.json `memory`) carries the result.
//
// - process.memoryUsage() (rss, heapUsed, heapTotal, external, arrayBuffers) every sampleMs, the samples of the last
//   windowMs kept (a bounded ring), their maximum per field ("max1h") and the maximum since the process started.
// - Named size probes (registerProbe): a function returning {count, approxBytes?, ...} for a cache or an array; read at
//   most once per probeMinMs (the report asks every 15 minutes) and never allowed to throw into the caller.
// - approxJsonBytes: a rough size, sampled JSON length x count (the heap holds about 2-3x a JSON's length for parsed
//   rows: 288 bytes per Binance kline row against 127 of JSON, measured on Node 22).
import os from 'node:os';
export const MEMORY_FIELDS=Object.freeze(['rss','heapUsed','heapTotal','external','arrayBuffers']);
export const MEMORY_MONITOR_DEFAULTS=Object.freeze({sampleMs:60_000,windowMs:3_600_000,probeMinMs:60_000,maxSamples:240});
const MB=1024*1024;
const mb=v=>Number.isFinite(v)?Math.round(v/MB*10)/10:null;

/** One reading of process.memoryUsage() in bytes (the fields above) with its time. */
export function memorySample(usage=process.memoryUsage,now=Date.now()){
 let u={};try{u=usage()||{}}catch{}
 const out={at:now};
 for(const f of MEMORY_FIELDS)out[f]=Number.isFinite(u[f])?u[f]:null;
 return out;
}
/** The same sample in MB (one decimal), for the report. */
export function sampleMb(s){
 if(!s)return null;
 const out={at:s.at??null};
 for(const f of MEMORY_FIELDS)out[f]=mb(s[f]);
 return out;
}
/** Per-field maximum (and when) over samples. */
export function peakOf(samples){
 const out={};
 for(const f of MEMORY_FIELDS){
  let best=null,at=null;
  for(const s of samples||[]){const v=s?.[f];if(Number.isFinite(v)&&(best===null||v>best)){best=v;at=s.at??null}}
  out[f]=best;out[`${f}At`]=at;
 }
 return out;
}
const peakMb=p=>{if(!p)return null;const out={};for(const f of MEMORY_FIELDS){out[f]=mb(p[f]);out[`${f}At`]=p[`${f}At`]??null}return out};

/** Rough bytes of a list: the JSON length of up to `sample` evenly spaced items x the item count (null when nothing could
 * be measured). `items` is an array, a Map (its values) or any iterable; `count` overrides the count. */
export function approxJsonBytes(items,{sample=5,count=null,maxItemChars=5_000_000}={}){
 let list;
 if(Array.isArray(items))list=items;
 else if(items instanceof Map)list=null;
 else if(items&&typeof items[Symbol.iterator]==='function')list=[...items];
 else return null;
 const n=count??(list?list.length:items.size);
 if(!(n>0))return 0;
 const picks=[];
 if(list){const k=Math.min(sample,list.length);for(let i=0;i<k;i++)picks.push(list[Math.floor(i*list.length/k)])}
 else{const k=Math.min(sample,items.size),step=Math.max(1,Math.floor(items.size/k));let i=0;for(const v of items.values()){if(i%step===0)picks.push(v);if(picks.length>=k)break;i++}}
 let total=0,measured=0;
 for(const v of picks){
  let s;try{s=JSON.stringify(v)}catch{continue}
  if(typeof s!=='string')continue;
  total+=Math.min(s.length,maxItemChars);measured++;
 }
 return measured?Math.round(total/measured*n):null;
}

/** The machine (record only): CPU count, load and memory, so long jobs can be sized to it. */
export function hostInfo(){
 try{return {cpus:os.cpus().length,load:os.loadavg().map(x=>+x.toFixed(2)),totalMB:Math.round(os.totalmem()/1048576),freeMB:Math.round(os.freemem()/1048576)}}catch{return null}
}
export class MemoryMonitor{
 constructor({usage=process.memoryUsage,now=Date.now,sampleMs=MEMORY_MONITOR_DEFAULTS.sampleMs,windowMs=MEMORY_MONITOR_DEFAULTS.windowMs,
  probeMinMs=MEMORY_MONITOR_DEFAULTS.probeMinMs,maxSamples=MEMORY_MONITOR_DEFAULTS.maxSamples,setInterval:si=globalThis.setInterval,clearInterval:ci=globalThis.clearInterval}={}){
  Object.assign(this,{usage,now,sampleMs,windowMs,probeMinMs,maxSamples});
  this.setIntervalFn=si;this.clearIntervalFn=ci;
  this.samples=[];this.startedAt=now();this.sinceStart=null;this.timer=null;
  this.probes=new Map();this.probeCache=null;this.extra=new Map();
 }
 start(){
  if(this.timer)return this;
  this.sample();
  this.timer=this.setIntervalFn(()=>{try{this.sample()}catch{}},this.sampleMs);
  this.timer?.unref?.();
  return this;
 }
 stop(){if(this.timer){this.clearIntervalFn(this.timer);this.timer=null}}
 sample(){
  const s=memorySample(this.usage,this.now());
  this.samples.push(s);
  const from=s.at-this.windowMs;
  while(this.samples.length&&(this.samples[0].at<from||this.samples.length>this.maxSamples))this.samples.shift();
  const p=this.sinceStart||{};
  for(const f of MEMORY_FIELDS)if(Number.isFinite(s[f])&&!(p[f]>=s[f])){p[f]=s[f];p[`${f}At`]=s.at}
  this.sinceStart=p;
  return s;
 }
 /** fn() -> {count, approxBytes?, ...}: a cache or an array to watch (by name, replaced when registered again). */
 registerProbe(name,fn){if(typeof fn==='function')this.probes.set(String(name),fn);return this}
 /** fn() -> any JSON value shown as is (e.g. the daily backtest's peak). */
 registerSection(name,fn){if(typeof fn==='function')this.extra.set(String(name),fn);return this}
 probeSizes({force=false}={}){
  const t=this.now();
  if(!force&&this.probeCache&&t-this.probeCache.at<this.probeMinMs)return this.probeCache;
  const out={};
  for(const [name,fn] of this.probes){
   try{
    const v=fn();
    if(v==null){out[name]=null;continue}
    const row=typeof v==='number'?{count:v}:{...v};
    if(Number.isFinite(row.approxBytes))row.approxMB=mb(row.approxBytes);
    out[name]=row;
   }catch(e){out[name]={error:String(e?.message||e).slice(0,80)}}
  }
  // Largest first (approxBytes, then count), so the report reads top-down.
  const sorted=Object.fromEntries(Object.entries(out).sort(([,a],[,b])=>(Number(b?.approxBytes)||0)-(Number(a?.approxBytes)||0)||(Number(b?.count)||0)-(Number(a?.count)||0)));
  this.probeCache={at:t,ms:this.now()-t,sizes:sorted};
  return this.probeCache;
 }
 status({force=false}={}){
  const cur=this.sample();
  const sections={};
  for(const [name,fn] of this.extra){try{sections[name]=fn()??null}catch(e){sections[name]={error:String(e?.message||e).slice(0,80)}}}
  const probes=this.probeSizes({force});
  return {at:cur.at,unit:'MB',sampleMs:this.sampleMs,windowMs:this.windowMs,startedAt:this.startedAt,uptimeMin:Math.round((cur.at-this.startedAt)/60000),
   current:sampleMb(cur),max1h:{...peakMb(peakOf(this.samples)),samples:this.samples.length},maxSinceStart:peakMb(this.sinceStart),
   caches:probes.sizes,cachesAt:probes.at,cachesMs:probes.ms,
   host:hostInfo(),
   note:'approxBytes = 표본 JSON 길이 × 개수(힙은 JSON 길이의 약 2~3배). 기록 전용 — 매매 판단·캐시 내용에 영향 없음.',
   ...sections};
 }
}

/** A sampler for one job (the daily backtest): mark(label) at its phase boundaries (synchronous code never lets a timer
 * fire, so the phases mark themselves) plus an optional timer while it awaits; result() is the peak per field, the first
 * and last reading and each label's reading, in MB. */
export function memoryPeakTracker({usage=process.memoryUsage,now=Date.now,intervalMs=0,setInterval:si=globalThis.setInterval,clearInterval:ci=globalThis.clearInterval}={}){
 const marks=[],samples=[];
 const take=label=>{const s=memorySample(usage,now());samples.push(s);if(label)marks.push({label,...s});return s};
 const first=take('START');
 let timer=null;
 if(intervalMs>0){timer=si(()=>{try{take(null)}catch{}},intervalMs);timer?.unref?.()}
 let done=null;
 return {
  mark:label=>{if(!done)take(label)},
  stop:(label='END')=>{
   if(done)return done;
   if(timer){ci(timer);timer=null}
   const last=take(label);
   done={startedAt:first.at,finishedAt:last.at,durationMs:last.at-first.at,samples:samples.length,peak:peakMb(peakOf(samples)),
    start:sampleMb(first),end:sampleMb(last),
    // Each phase's heapUsed / rss at its mark (MB): where the peak came from.
    marks:marks.map(m=>({label:m.label,at:m.at,heapUsed:mb(m.heapUsed),rss:mb(m.rss),arrayBuffers:mb(m.arrayBuffers)}))};
   samples.length=0;
   return done;
  },
 };
}

/** Drops the entries of a TTL cache map whose `until` has passed and that have no pending read. Only for caches whose reader
 * never returns an expired entry's data (server.mjs binance(): `cache.until > now` or the pending read; venueKlines(): the
 * same), so the values the readers return do not change; the dead data is just not kept until the size cap. Returns the
 * number dropped. */
export function sweepExpiredEntries(map,{now=Date.now()}={}){
 if(!(map instanceof Map))return 0;
 let n=0;
 for(const [k,v] of map){
  if(v&&v.pending)continue;
  const until=Number(v?.until);
  if(Number.isFinite(until)&&until>now)continue;
  map.delete(k);n++;
 }
 return n;
}
