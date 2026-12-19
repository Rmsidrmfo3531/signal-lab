// Freeze ranks from the original daily pages. Read additional markets only from
// public Gate data. Separate cache and progress files for this one-off study.
import path from 'node:path';
import {archiveReader} from './gate_archives.mjs';
import {gateReader,readPage,gatePage,historyCache,historyPages,historySegments,historyUniverse,monthlyVolume,DAY,BAR} from './gate_history.mjs';
import {gateSource,supplementalPages} from './gate_venue_study.mjs';
import {buildHistoryTape} from './history_signals.mjs';

const month=(t,add=0)=>{const d=new Date(t);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+add,1)};
export function expandedRanks(cache,assets,manifest){
 const {window}=manifest;
 const daily={},volumes={};
 for(const {symbol} of assets){
  const pages=historyPages({symbol,start:month(window.from,-1),end:month(window.to-1)},'1d');
  daily[symbol]=pages.flatMap(p=>{
   const r=readPage(path.join(cache,'bars'),p);
   if(!r)throw Error('MISSING_RANK_PAGE');
   return r;
  });
  volumes[symbol]=monthlyVolume(daily[symbol]);
 }
 const months=historyUniverse(volumes,{...window,size:assets.length});
 for(const [i,m] of months.entries()){
  if(m.symbols.length<120||m.symbols.slice(0,120).join()!==manifest.months[i]?.symbols.join())throw Error('RANK_MISMATCH');
 }
 return {months,daily};
}
const order=(a,b)=>a.at-b.at||a.rank-b.rank||a.symbol.localeCompare(b.symbol);
// Narrow the symbols to read, keeping original segment boundaries, reference months and rank numbers.
export function rankedSegments(manifest,from,to,ceiling){
 const symbols=new Set(['BTCUSDT']);
 for(const m of manifest.months)if(m.from<to&&m.to>from){
  for(const s of m.symbols.slice(120,ceiling))symbols.add(s);
 }
 return manifest.segments.filter(x=>symbols.has(x.symbol)&&x.from<to&&x.to>from);
}
export function extendedMarket({cache,dir,assets,manifest,guard,notify,config,detect,cacheOnly=false}){
 const {months}=expandedRanks(cache,assets,manifest);
 const original=gateSource({dir:cache,assets,manifest,get:async()=>{throw Error('CACHE_ONLY')}});
 const files=path.join(dir,'bars'),store=cacheOnly?null:historyCache(files,{maxMiB:1850});
 const get=cacheOnly?null:gateReader();if(get)get.archive=archiveReader();
 const by=new Map(assets.map(a=>[a.symbol,a]));
 const extra=historySegments(months.map(m=>({...m,symbols:['BTCUSDT',...m.symbols.slice(120)]})));
 const originals=new Map(),spans=new Map();
 for(const s of manifest.segments){
  if(!originals.has(s.symbol))originals.set(s.symbol,[]);
  originals.get(s.symbol).push(s);
 }
 for(const s of extra){
  const span=spans.get(s.symbol)??{symbol:s.symbol,from:s.from,to:s.to};
  span.to=Math.max(span.to,s.to);spans.set(s.symbol,span);
 }
 let completed=0,reused=0,empty=0;
 const stats=()=>({completed,reused,empty,archive:{...get?.archive?.stats}});
 const present=(sym,a,b)=>originals.get(sym)?.find(s=>s.start<=a&&s.end>=b);
 // Additional 5m pages are aligned to UTC months for archive reuse. A segment
 // can extend into a neighbouring month for indicator warmup and exits.
 function pages(sym,start,end){
  const list=[];
  for(let t=month(start);t<end;t=month(t,1)){
   const a=Math.max(t,manifest.window.from-2*DAY),b=Math.min(month(t,1),manifest.window.to+DAY);
   const p=present(sym,a,b);
   const lo=Math.max(a,start),hi=Math.min(b,end);
   if(p)list.push({old:p,lo,hi});
   else for(const q of historyPages({symbol:sym,start:a,end:b})){
    if(q.end>lo&&q.start<hi)list.push(q);
   }
  }
  return list;
 }
 const need=new Map();
 const add=p=>{if(!p.old)need.set([p.symbol,p.interval,p.start,p.end].join('/'),p)};
 if(!cacheOnly)for(const [sym,s] of spans){
  if(sym==='BTCUSDT')continue;
  const {h4,day}=supplementalPages(s);
  for(const p of [...h4,...day])add(p);
  for(const seg of extra)if(seg.symbol===sym)for(const p of pages(sym,seg.start,seg.end))add(p);
 }
 const read=p=>{
  const data=readPage(files,p);
  if(!data)throw Error('MISSING_EXPANSION_PAGE');
  return data;
 };
 const source={
  bars(s,a,b){
   if(s.symbol==='BTCUSDT')return original.bars(present(s.symbol,a,b),a,b);
   return pages(s.symbol,a,b).flatMap(p=>p.old?original.bars(p.old,p.lo,p.hi):read(p)).filter(r=>r[0]>=a&&r[0]<b);
  },
  context(sym){
   if(sym==='BTCUSDT')return original.context(sym);
   const {h4,day}=supplementalPages(spans.get(sym));
   return {h4:h4.flatMap(read),day:day.flatMap(read),funding:[]};
  }
 };
 // Keep the original monthly 120 and its complete OHLC context intact.
 const base={source:original,manifest,assets,config,detect};
 const more={...base,source,manifest:{...manifest,months,segments:extra}};
 return {base,months,stats,async prepare(){
  if(cacheOnly)throw Error('CACHE_ONLY');
  const jobs=[...need.values()];let next=0,stop=false;
  const worker=async()=>{
   try{
    while(!stop&&next<jobs.length){
     guard();const p=jobs[next++];
     const cached=readPage(files,p);
     if(cached)reused++;
     else{
      const rows=await gatePage(get,by.get(p.symbol),p.interval,p.start,p.end);
      store.put(p,rows);
      if(!rows.length)empty++;
     }
     completed++;
     if(completed%100===0||completed===jobs.length)notify({phase:'KST_MARKETS',done:completed,total:jobs.length,...stats()});
    }
   }catch(e){stop=true;throw e}
  };
  notify({phase:'KST_MARKETS',done:0,total:jobs.length});
  await Promise.all([worker(),worker()]);
 },async tape(from,to,expand,project,ceiling=0){
  const opts={from,to,project,shouldPause:()=>{guard();return false}};
  const main=await buildHistoryTape({...base,...opts});
  if(!expand)return main;
  const selected=ceiling?{...more.manifest,segments:rankedSegments(more.manifest,from,to,ceiling)}:more.manifest;
  const rest=await buildHistoryTape({...more,manifest:selected,...opts});
  for(const s of rest.events)if(s.rank>120)main.events.push(s);
  main.events.sort(order);
  main.stats.extraEligible=rest.stats.eligibleBars-(to-from)/BAR;
  main.stats.extraObserved=rest.stats.observedBars-(to-from)/BAR;
  return main;
 }};
}
