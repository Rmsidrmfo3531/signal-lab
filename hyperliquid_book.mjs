// Hyperliquid (하리) BTC perpetual L2 orderbook heatmap collector & snapshot builder.
// Uses public POST https://api.hyperliquid.xyz/info (no API key required).
// Persists compact L2 snapshots to JSONL so a Bookmap-style time-series liquidity heatmap
// survives server restarts and displays both near-price walls (nSigFigs=3) and wide walls (nSigFigs=2).
import fs from 'node:fs';
import path from 'node:path';

export const HYPERLIQUID_INFO_URL='https://api.hyperliquid.xyz/info';
export const HL_BOOK_DEFAULTS=Object.freeze({
 coin:'BTC',
 pollMs:15_000,
 maxHours:48,
 maxSnapshots:48*240,
 maxFileBytes:6*1024*1024,
 fileName:'hl-btc-book-history.jsonl',
});

const num=v=>{const n=Number(v);return Number.isFinite(n)?n:null};

async function hlPost(body,{fetcher=globalThis.fetch,timeoutMs=6000}={}){
 const res=await fetcher(HYPERLIQUID_INFO_URL,{
  method:'POST',
  headers:{'Content-Type':'application/json'},
  body:JSON.stringify(body),
  signal:typeof AbortSignal?.timeout==='function'?AbortSignal.timeout(timeoutMs):undefined,
 });
 if(!res.ok)throw Error(`Hyperliquid HTTP ${res.status}`);
 return res.json();
}

function parseLevels(rawLevels){
 if(!Array.isArray(rawLevels))return [];
 const out=[];
 for(const lv of rawLevels){
  const px=num(lv?.px),sz=num(lv?.sz),n=Math.max(0,Math.round(Number(lv?.n)||0));
  if(!(px>0&&sz>0))continue;
  out.push({px,sz:+sz.toFixed(4),n,usd:Math.round(px*sz)});
 }
 return out;
}

/** Merge fine (nSigFigs=3) and wide (nSigFigs=2) L2 levels without double-counting inside the fine range. */
export function mergeHyperliquidBooks(fineBook,wideBook){
 const fBids=parseLevels(fineBook?.levels?.[0]);
 const fAsks=parseLevels(fineBook?.levels?.[1]);
 const wBids=parseLevels(wideBook?.levels?.[0]);
 const wAsks=parseLevels(wideBook?.levels?.[1]);

 const minFineBid=fBids.length?Math.min(...fBids.map(x=>x.px)):Infinity;
 const maxFineAsk=fAsks.length?Math.max(...fAsks.map(x=>x.px)):0;

 const bidMap=new Map();
 for(const b of fBids)bidMap.set(b.px,b);
 for(const b of wBids){if(b.px<minFineBid&&!bidMap.has(b.px))bidMap.set(b.px,b)}

 const askMap=new Map();
 for(const a of fAsks)askMap.set(a.px,a);
 for(const a of wAsks){if(a.px>maxFineAsk&&!askMap.has(a.px))askMap.set(a.px,a)}

 const bids=[...bidMap.values()].sort((a,b)=>b.px-a.px);
 const asks=[...askMap.values()].sort((a,b)=>a.px-b.px);
 return {bids,asks};
}

export function extractTopWalls(levels,count=4){
 return [...(levels||[])]
  .filter(x=>x.usd>0)
  .sort((a,b)=>b.usd-a.usd)
  .slice(0,count)
  .sort((a,b)=>b.px-a.px);
}

/** Fetch live Hyperliquid perp L2 book (merged fine + wide) and asset context (mark, funding, OI, 24h vol). */
export async function fetchHyperliquidBook({coin=HL_BOOK_DEFAULTS.coin,fetcher=globalThis.fetch,timeoutMs=6000,now=Date.now()}={}){
 const [fine,wide,meta]=await Promise.all([
  hlPost({type:'l2Book',coin,nSigFigs:3},{fetcher,timeoutMs}),
  hlPost({type:'l2Book',coin,nSigFigs:2},{fetcher,timeoutMs}).catch(()=>null),
  hlPost({type:'metaAndAssetCtxs'},{fetcher,timeoutMs}).catch(()=>null),
 ]);
 const {bids,asks}=mergeHyperliquidBooks(fine,wide);
 let mark=null,funding1hPct=null,dayVolUSD=null,openInterestUSD=null;
 if(Array.isArray(meta)&&Array.isArray(meta[0]?.universe)&&Array.isArray(meta[1])){
  const idx=meta[0].universe.findIndex(u=>u?.name===coin);
  const ctx=idx>=0?meta[1][idx]:null;
  if(ctx){
   mark=num(ctx.markPx)??num(ctx.midPx);
   const fr=num(ctx.funding);
   funding1hPct=fr!=null?+(fr*100).toFixed(5):null;
   dayVolUSD=num(ctx.dayNtlVlm);
   const oi=num(ctx.openInterest);
   openInterestUSD=oi!=null&&mark?Math.round(oi*mark):null;
  }
 }
 if(!(mark>0)&&bids.length&&asks.length)mark=+((bids[0].px+asks[0].px)/2).toFixed(2);
 const bidTotalUSD=bids.reduce((s,x)=>s+x.usd,0);
 const askTotalUSD=asks.reduce((s,x)=>s+x.usd,0);
 const total=bidTotalUSD+askTotalUSD;
 const imbalancePct=total>0?+(((bidTotalUSD-askTotalUSD)/total)*100).toFixed(1):0;
 return {
  at:now,
  coin,
  mark,
  funding1hPct,
  funding8hPct:funding1hPct!=null?+(funding1hPct*8).toFixed(4):null,
  dayVolUSD:dayVolUSD!=null?Math.round(dayVolUSD):null,
  openInterestUSD,
  bids,
  asks,
  bidTotalUSD,
  askTotalUSD,
  imbalancePct,
  topAskWalls:extractTopWalls(asks,4),
  topBidWalls:extractTopWalls(bids,4),
 };
}

/** Fetch Hyperliquid perp OHLCV candles for the heatmap price/volume overlay. */
export async function fetchHyperliquidCandles({coin=HL_BOOK_DEFAULTS.coin,hours=4,fetcher=globalThis.fetch,timeoutMs=6000,now=Date.now()}={}){
 const interval=hours<=2?'1m':hours<=12?'5m':hours<=24?'15m':'30m';
 const startTime=now-Math.max(1,hours)*3600_000;
 const rows=await hlPost({type:'candleSnapshot',req:{coin,interval,startTime,endTime:now}},{fetcher,timeoutMs});
 if(!Array.isArray(rows))return [];
 return rows.map(r=>({
  t:Number(r.t),
  o:Number(r.o),
  h:Number(r.h),
  l:Number(r.l),
  c:Number(r.c),
  v:Number(r.v),
 })).filter(r=>Number.isFinite(r.t)&&r.c>0);
}

/** Downsample time-series snapshots evenly to at most maxCols columns while always keeping the newest snapshot. */
export function downsampleSnapshots(list,maxCols=220){
 if(!Array.isArray(list)||list.length<=maxCols)return list||[];
 const step=(list.length-1)/(maxCols-1);
 const out=[];
 for(let i=0;i<maxCols-1;i++)out.push(list[Math.round(i*step)]);
 out.push(list[list.length-1]);
 return out;
}

export class HyperliquidBookTracker{
 constructor({dir=null,coin=HL_BOOK_DEFAULTS.coin,maxHours=HL_BOOK_DEFAULTS.maxHours,fetcher=globalThis.fetch,now=()=>Date.now()}={}){
  this.dir=dir;
  this.coin=coin;
  this.maxHours=maxHours;
  this.fetcher=fetcher;
  this.now=now;
  this.filePath=dir?path.join(dir,HL_BOOK_DEFAULTS.fileName):null;
  this.snapshots=[];
  this.latest=null;
  this.candleCache=new Map();
  this.lastError=null;
  this.busy=false;
  this.#load();
 }
 #load(){
  if(!this.filePath||!fs.existsSync(this.filePath))return;
  try{
   const cutoff=this.now()-this.maxHours*3600_000;
   const raw=fs.readFileSync(this.filePath,'utf8').split(/\r?\n/).filter(Boolean);
   for(const line of raw){
    try{
     const row=JSON.parse(line);
     if(Number(row?.at)>=cutoff&&Array.isArray(row?.b)&&Array.isArray(row?.a))this.snapshots.push(row);
    }catch{}
   }
   if(this.snapshots.length>HL_BOOK_DEFAULTS.maxSnapshots)this.snapshots=this.snapshots.slice(-HL_BOOK_DEFAULTS.maxSnapshots);
  }catch{}
 }
 #persist(compact){
  if(!this.filePath)return;
  try{
   fs.mkdirSync(path.dirname(this.filePath),{recursive:true});
   fs.appendFileSync(this.filePath,JSON.stringify(compact)+'\n');
   const st=fs.statSync(this.filePath);
   if(st.size>HL_BOOK_DEFAULTS.maxFileBytes){
    const tmp=this.filePath+'.tmp';
    fs.writeFileSync(tmp,this.snapshots.map(s=>JSON.stringify(s)).join('\n')+'\n');
    fs.renameSync(tmp,this.filePath);
   }
  }catch{}
 }
 async tick(){
  if(this.busy)return this.latest;
  this.busy=true;
  try{
   const snap=await fetchHyperliquidBook({coin:this.coin,fetcher:this.fetcher,now:this.now()});
   this.latest=snap;
   this.lastError=null;
   const compact={
    at:snap.at,
    mark:snap.mark,
    b:snap.bids.map(x=>[x.px,x.usd]),
    a:snap.asks.map(x=>[x.px,x.usd]),
   };
   const cutoff=snap.at-this.maxHours*3600_000;
   this.snapshots.push(compact);
   while(this.snapshots.length>HL_BOOK_DEFAULTS.maxSnapshots||(this.snapshots.length&&this.snapshots[0].at<cutoff))this.snapshots.shift();
   this.#persist(compact);
   return snap;
  }catch(e){
   this.lastError=e?.message||'HL_BOOK_ERROR';
   return this.latest;
  }finally{
   this.busy=false;
  }
 }
 async getView({hours=4,force=false}={}){
  const h=Math.max(1,Math.min(this.maxHours,Number(hours)||4));
  const now=this.now();
  if(force||!this.latest||now-(this.latest.at||0)>HL_BOOK_DEFAULTS.pollMs*1.5){
   await this.tick();
  }
  const cKey=String(h);
  const cachedC=this.candleCache.get(cKey);
  let candles=cachedC&&now-cachedC.at<30_000?cachedC.rows:null;
  if(!candles){
   try{
    candles=await fetchHyperliquidCandles({coin:this.coin,hours:h,fetcher:this.fetcher,now});
    this.candleCache.set(cKey,{at:now,rows:candles});
   }catch{
    candles=cachedC?.rows||[];
   }
  }
  const cutoff=now-h*3600_000;
  const inRange=this.snapshots.filter(s=>s.at>=cutoff);
  const sampled=downsampleSnapshots(inRange,220);
  return {
   ok:Boolean(this.latest),
   coin:this.coin,
   hours:h,
   updatedAt:this.latest?.at||null,
   historyCount:inRange.length,
   historySince:inRange[0]?.at||null,
   mark:this.latest?.mark??null,
   funding1hPct:this.latest?.funding1hPct??null,
   funding8hPct:this.latest?.funding8hPct??null,
   dayVolUSD:this.latest?.dayVolUSD??null,
   openInterestUSD:this.latest?.openInterestUSD??null,
   currentBook:this.latest?{
    bids:this.latest.bids,
    asks:this.latest.asks,
    bidTotalUSD:this.latest.bidTotalUSD,
    askTotalUSD:this.latest.askTotalUSD,
    imbalancePct:this.latest.imbalancePct,
    topAskWalls:this.latest.topAskWalls,
    topBidWalls:this.latest.topBidWalls,
   }:null,
   candles,
   snapshots:sampled,
   error:this.lastError,
  };
 }
}
