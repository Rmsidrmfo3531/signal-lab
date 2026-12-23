// Gate's own public monthly USDT futures downloads (gate.com/developer/historical_quotes).
// Historical minute bars can predate the REST lookback. Keep source failures distinct from empty candles.
import {gunzipSync} from 'node:zlib';
import {setTimeout as wait} from 'node:timers/promises';
import {startSpacedQueue} from './gateio_market.mjs';

const MiB=1048576;
const intervals={'1m':60000,'5m':300000,'1h':3600000,'4h':14400000};
const monthStart=(t,k=0)=>{const d=new Date(t);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+k,1)};
const tag=t=>new Date(t).toISOString().slice(0,7).replace('-','');
function failure(code){return Object.assign(Error(code),{code})}
export function archiveUrl(contract,kind,t){
 if(!/^[A-Z0-9]{1,20}_USDT$/.test(contract)||!['candlesticks_1m','candlesticks_5m','candlesticks_1h','funding_applies','mark_prices'].includes(kind))throw failure('ARCHIVE_PATH');
 const ym=tag(t);
 return 'https://download.gatedata.org/futures_usdt/'+kind+'/'+ym+'/'+contract+'-'+ym+'.csv.gz';
}
export function decodeArchive(buf,kind,at){
 if(!Buffer.isBuffer(buf)||buf.length>8*MiB)throw failure('ARCHIVE_SIZE');
 const plain=buf[0]===31&&buf[1]===139?gunzipSync(buf,{maxOutputLength:16*MiB}):buf;
 const rows=[],rate=kind==='funding_applies',step=intervals[kind.slice('candlesticks_'.length)];
 if(!rate&&!step)throw failure('ARCHIVE_KIND');
 const begin=monthStart(at),end=monthStart(at,1);
 for(const line of plain.toString('utf8').replace(/^\uFEFF/,'').split(/\r?\n/)){
  if(!line.trim()||/^(timestamp|time|t),/i.test(line))continue;
  const f=line.split(',').map(v=>v.trim());
  if((rate?f.length!==2:![6,7].includes(f.length))||f.some(x=>!x||!Number.isFinite(+x)))throw failure('ARCHIVE_SCHEMA');
  const n=+f[0],t=Math.round(n<1e11?n*1000:n);
  if(t<begin||t>=end)continue;
  if(rate){
   if(Math.abs(+f[1])>=1)throw failure('ARCHIVE_RATE');
   rows.push({t:t/1000,r:+f[1]});continue;
  }
  // The futures dump is time, contracts, close, high, low, open. It is not exchange kline order.
  const [,v,c,h,l,o]=f.map(Number);
  if(!v&&!o&&!c&&!l&&!h)continue;
  if(t%step||v<0||l<=0||h<Math.max(c,o)||l>Math.min(c,o))throw failure('ARCHIVE_PRICE');
  rows.push({t:t/1000,o,h,l,c,v});
 }
 if(!rows.length||rows.length>50000)throw failure('ARCHIVE_EMPTY');
 rows.sort((a,b)=>a.t-b.t);
 for(let i=1;i<rows.length;i++)if(rows[i-1].t===rows[i].t)throw failure('ARCHIVE_DUPLICATE');
 return rows;
}
export function aggregateGateMinutes(rows,ms){
 const out=[];
 let a,n;
 for(const r of rows){
  if(r.t*1000%ms===0){a={...r};n=1;continue}
  if(!a||r.t!==a.t+60*n){a=null;continue}
  a.h=Math.max(a.h,r.h);a.l=Math.min(a.l,r.l);a.c=r.c;a.v+=r.v;
  if(++n===ms/60000){out.push(a);a=null}
 }
 return out;
}
export function archiveReader({fetcher=globalThis.fetch,now=Date.now,sleep=wait,gapMs=500}={}){
 const queue=startSpacedQueue(gapMs,{maxInFlight:2,now,sleep}),memo=new Map(),missing=new Set();
 const stats={files:0,bytes:0,skipped:0,failures:0,rest:0,rollups:0,lastError:null};
 let blockedUntil=0;
 async function read(url,kind,at){
  for(let i=0;i<3;i++){
   try{
    return await queue(async()=>{
     if(blockedUntil>now())await sleep(blockedUntil-now());
     const r=await fetcher(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(30000)});
     if(!r.ok){
      if(r.status===429)blockedUntil=now()+Math.min(600,Math.max(60,Number(r.headers?.get?.('retry-after'))||0))*1000;
      await r.body?.cancel?.();throw failure('ARCHIVE_HTTP_'+r.status);
     }
     if(+r.headers?.get?.('content-length')>8*MiB){await r.body?.cancel?.();throw failure('ARCHIVE_SIZE')}
     let n=0;const chunks=[];
     for await(const x of r.body??[]){n+=x.byteLength;if(n>8*MiB)throw failure('ARCHIVE_SIZE');chunks.push(x)}
     const rows=decodeArchive(Buffer.concat(chunks),kind,at);
     stats.files++;stats.bytes+=n;return rows;
    });
   }catch(e){
    if(i===2||/^ARCHIVE_(HTTP_40[034]|PRICE|SIZE|SCHEMA|EMPTY|DUPLICATE)/.test(e?.code))throw e;
    await sleep((i+1)*1200);
   }
  }
 }
 async function file(contract,kind,at){
  const key=archiveUrl(contract,kind,at);
  if(missing.has(key))throw failure('ARCHIVE_HTTP_404');
  if(!memo.has(key)){
   while(memo.size>=4)memo.delete(memo.keys().next().value);
   const p=read(key,kind,at).catch(e=>{
    stats.failures++;stats.lastError=String(e.code||'ARCHIVE_UNAVAILABLE').slice(0,45);memo.delete(key);
    if(e.code==='ARCHIVE_HTTP_404')missing.add(key);throw e;
   });
   memo.set(key,p);
  }
  return memo.get(key);
 }
 async function range(contract,interval,a,b,rest){
  const old=now()-a>9400*intervals[interval];
  if(!old||!['1m','5m'].includes(interval)){stats.rest++;return rest(a,b)}
  const rows=[];
  for(let x=monthStart(a);x<b;x=monthStart(x,1)){
   const lo=Math.max(a,x),hi=Math.min(b,monthStart(x,1));
   let raw=null;
   if(monthStart(x,1)<=now()){
    try{raw=await file(contract,'candlesticks_'+interval,x)}
    catch(e){
     if(e.code==='ARCHIVE_HTTP_429')throw e;
     if(interval==='5m'&&['ARCHIVE_HTTP_404','ARCHIVE_HTTP_403','ARCHIVE_EMPTY'].includes(e.code)){
      try{raw=aggregateGateMinutes(await file(contract,'candlesticks_1m',x),300000);stats.rollups++}
      catch(err){if(err.code==='ARCHIVE_HTTP_429')throw err}
     }
    }
   }
   if(!raw){stats.rest++;raw=await rest(lo,hi)}
   if(!Array.isArray(raw))throw failure('ARCHIVE_REST_SCHEMA');
   for(const r of raw)if(r.t*1000>=lo&&r.t*1000<hi)rows.push(r);
  }
  return rows;
 }
 return {range,file,stats};
}

// Compare the archive and REST on a shared, already closed interval. A price conflict is a hard
// data-integrity error. Network failure is reported separately and is never counted as a match.
export async function checkArchiveOverlap(get,asset,t){
 const end=monthStart(t),start=end-300000*12;
 let file,api;
 try{
  file=await get.archive.file(asset.contract,'candlesticks_5m',start);
  api=await get('candlesticks',{contract:asset.contract,interval:'5m',from:start/1000,to:end/1000-1});
  if(!Array.isArray(api))throw failure('OVERLAP_SCHEMA');
 }catch(e){return {symbol:asset.symbol,checked:0,reason:e.code||'OVERLAP_UNAVAILABLE'}}
 const lookup=new Map(api.map(x=>[+x.t,x]));
 let checked=0,maxTicks=0;
 for(const x of file){
  const y=lookup.get(x.t);if(x.t*1000<start||x.t*1000>=end||!y)continue;
  for(const k of ['o','h','l','c']){
   const diff=Math.abs(x[k]-Number(y[k]))/asset.tick;
   if(!Number.isFinite(diff)||diff>1.00001)throw failure('ARCHIVE_PRICE_DISAGREEMENT');
   maxTicks=Math.max(diff,maxTicks);
  }
  checked++;
 }
 return {symbol:asset.symbol,checked,maxTicks:checked?+maxTicks.toFixed(4):null,from:start};
}
