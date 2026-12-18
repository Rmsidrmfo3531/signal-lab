// Independent Read-Only Gate.io Universe Shadow Runner (A / C50 / D).
// Strictly isolated from live order execution and existing paper account:
//  - Accepts ONLY read-only public market data hooks (contracts, tickers, klines, book).
//  - NEVER receives any trade client, adapter, API key, or order/cancel function.
//  - Compares A (top 120 + watchlist), C50 (1~120 + watchlist + 121~200 >= $500k 24h vol),
//    and D (top 200 unfiltered + watchlist) simultaneously under identical LIVE strategy rules
//    ([4,2,4,6], 6h/3h via ladderHoldDeadline, -60%/-75%, short 0.5x, spacing min 3%, partial 20%, trail 0.3%, 10% day stop).
import fs from 'node:fs';
import path from 'node:path';
import {atomicWriteStore,readStore} from './persistence.mjs';
import {normalizeGateContract} from './venue_market_data.mjs';
import {detectScalpReversal,scoreScalpSetup} from './scalp_reversal.mjs';
import {ladderTpPrice,ladderHoldDeadline} from './scalp_ladder.mjs';

export const GATE_UNIVERSE_SHADOW_FILE='gate-universe-shadow.json';
export const SHADOW_VERSION=2;

const I5=300_000,HOUR=3_600_000,KST=9*HOUR;
const MAX_CLOSED_DISPLAY=500;
const kstDay=t=>new Date(Number(t)+KST).toISOString().slice(0,10);
const num=v=>v===null||v===undefined||String(v).trim()===''||!Number.isFinite(Number(v))?null:Number(v);
const pos=v=>{const x=num(v);return x!==null&&x>0?x:null};
const r2=v=>Math.round(Number(v||0)*100)/100;
const r4=v=>Math.round(Number(v||0)*1e4)/1e4;
const fromGate=c=>String(c||'').replace('_','');

export const SHADOW_CONDITIONS=Object.freeze([
 Object.freeze({id:'A',  label:'A. 현행 120 + 관심종목',                  topN:120, tailFloor:0}),
 Object.freeze({id:'C50',label:'C50. 1~120 유지 + 121~200 ≥$50만',        topN:200, tailFloor:500_000}),
 Object.freeze({id:'D',  label:'D. 상위 200 무필터 + 관심종목',            topN:200, tailFloor:0}),
]);

export const SHADOW_LIVE_RULES=Object.freeze({
 steps:Object.freeze([4,2,4,6]),
 totalUnits:16,
 leverage:10,
 maxMarginPct:20,
 maxTotalMarginPct:60,
 maxOpen:3,
 dailyRealizedLossPct:10,
 shortSizeMult:0.5,
 spacingMinPct:3,
 tpNetPct:0.8,
 partialPct:20,
 trailPct:0.3,
 runnerMaxHoldMin:120,
 maxHoldMin:360,
 fullStepMaxHoldMin:180,
 emergencyStopRoePct:75,
 fullStepFinalLineRoePct:60,
 maxSpreadBps:25,
 minScore:70,
 takerRate:0.00075,
 makerRate:0.0002,
 scanMaxSymbols:45,
 activeRange:0.00875, // (2.5 / 100) * 0.35 matching scalp_executor.#byRecentMove
});

/** Estimate spread (bps), orderbook depth within 25bp (USD), and true VWAP slippage (bps & USD) from a public book snapshot.
 * Supports both venue_market_data.normalizeBook() ({ok, bid, ask, mid, levels:{bids,asks}, sizeUnit}) and raw arrays.
 * Matches bot spread formula: (ask1 - bid1) / mid * 10,000. Rejects ok===false, stale, crossed, or missing quotes. */
export function estimateOrderbookCost(book,side,notionalUSD,{contractSizeBase=1}={}){
 if(!book||book.ok===false){
  return {ok:false,missing:!book,reason:book?.reasons?.[0]||(!book?'BOOK_MISSING':'BOOK_INVALID'),mid:null,bid1:null,ask1:null,spreadBps:null,depth25bpUSD:0,depthObservedLimited:false,depthShortfall:true,estSlipBps:null,estSlipUSD:0};
 }
 const nUSD=Math.max(0,Number(notionalUSD)||0);
 const mult=book.sizeUnit==='CONTRACT'?(pos(contractSizeBase)??1):1;
 const rawBids=Array.isArray(book?.levels?.bids)?book.levels.bids:(Array.isArray(book?.bids)?book.bids:[]);
 const rawAsks=Array.isArray(book?.levels?.asks)?book.levels.asks:(Array.isArray(book?.asks)?book.asks:[]);
 const bid1=pos(book?.bid??book?.bestBid??(Array.isArray(rawBids[0])?rawBids[0][0]:rawBids[0]?.price??rawBids[0]?.p));
 const ask1=pos(book?.ask??book?.bestAsk??(Array.isArray(rawAsks[0])?rawAsks[0][0]:rawAsks[0]?.price??rawAsks[0]?.p));
 if(!(bid1>0&&ask1>0&&ask1>=bid1)){
  return {ok:false,missing:true,reason:'BOOK_CROSSED_OR_EMPTY',mid:null,bid1,ask1,spreadBps:null,depth25bpUSD:0,depthObservedLimited:false,depthShortfall:true,estSlipBps:null,estSlipUSD:0};
 }
 const mid=pos(book?.mid)??(bid1+ask1)/2;
 const spreadBps=r4((ask1-bid1)/mid*10000);
 const isBuy=String(side).toUpperCase()==='BUY'||String(side).toUpperCase()==='LONG';
 const levels=isBuy?rawAsks:rawBids;
 let depth25bpUSD=0,filledUSD=0,filledQtyBase=0;
 const limitPx=isBuy?mid*(1+25/10000):mid*(1-25/10000);
 for(const lv of levels){
  const px=pos(Array.isArray(lv)?lv[0]:lv?.price??lv?.p);
  const rawQty=pos(Array.isArray(lv)?lv[1]:lv?.size??lv?.s??lv?.qty);
  if(!(px>0&&rawQty>0))continue;
  const qtyBase=rawQty*mult;
  const lvUSD=px*qtyBase;
  if(isBuy?px<=limitPx:px>=limitPx)depth25bpUSD+=lvUSD;
  if(nUSD>0&&filledUSD<nUSD){
   const takeUSD=Math.min(nUSD-filledUSD,lvUSD);
   filledQtyBase+=takeUSD/px;
   filledUSD+=takeUSD;
  }
 }
 const depthShortfall=nUSD>0&&filledUSD<nUSD*0.99;
 const depthObservedLimited=levels.length>0&&levels.length<=5;
 let estSlipBps;
 if(nUSD>0&&!depthShortfall&&filledQtyBase>0){
  const vwap=filledUSD/filledQtyBase;
  estSlipBps=Math.max(0,r4((isBuy?(vwap-mid):(mid-vwap))/mid*10000));
 }else{
  const halfSp=spreadBps/2;
  const depthPenalty=depth25bpUSD>0&&nUSD>depth25bpUSD?Math.min(50,((nUSD-depth25bpUSD)/depth25bpUSD)*10):0;
  estSlipBps=r4(halfSp+depthPenalty);
 }
 const estSlipUSD=r4(nUSD*(estSlipBps/10000));
 return {ok:true,missing:false,reason:null,mid,bid1,ask1,spreadBps,depth25bpUSD:r2(depth25bpUSD),depthObservedLimited,depthShortfall,estSlipBps,estSlipUSD};
}

/** Build causal pre-merge 24h volume ranking from Gate.io public contracts & tickers, then apply A / C50 / D rules. */
export function buildShadowUniverses(rawContracts,rawTickers,{watchlist=['AKEUSDT','EVAAUSDT']}={}){
 const watchSet=new Set((watchlist||[]).map(s=>String(s||'').toUpperCase()));
 const cmap=new Map();
 for(const raw of Array.isArray(rawContracts)?rawContracts:[]){
  const c=normalizeGateContract(raw);
  if(c&&c.tradable&&!c.tradfi)cmap.set(c.symbol,c);
 }
 const ranked=[];
 let missingQuoteVol=0;
 for(const r of Array.isArray(rawTickers)?rawTickers:[]){
  const sym=fromGate(r?.contract||r?.symbol);
  const c=cmap.get(sym);
  if(!c)continue;
  const settle=num(r?.volume_24h_settle),quote=num(r?.volume_24h_quote),qv=settle??quote??0;
  if(settle===null&&quote===null)missingQuoteVol++;
  if(!(qv>0))continue;
  const last=pos(r?.last??r?.lastPrice);
  const bid1=pos(r?.highest_bid),ask1=pos(r?.lowest_ask);
  const mid=bid1&&ask1?(bid1+ask1)/2:null;
  const spreadBps=mid&&ask1>=bid1?r4((ask1-bid1)/mid*10000):null;
  ranked.push({
   symbol:sym,venueSymbol:c.venueSymbol||r.contract,quoteVolume:qv,last,spreadBps,
   contractSizeBase:pos(c.contractSizeBase)??1,isWatch:watchSet.has(sym),
  });
 }
 ranked.sort((a,b)=>b.quoteVolume-a.quoteVolume);
 ranked.forEach((u,i)=>{u.rank=i+1});
 const byCond={};
 for(const cd of SHADOW_CONDITIONS){
  const list=[],seen=new Set();
  let added=0;
  for(const u of ranked){
   if(u.rank>cd.topN)break;
   const pass=u.rank<=120||u.isWatch||!(cd.tailFloor>0)||u.quoteVolume>=cd.tailFloor;
   if(!pass)continue;
   list.push({...u,isTail:u.rank>120&&!u.isWatch});
   seen.add(u.symbol);
   if(u.rank>120&&!u.isWatch)added++;
  }
  for(const u of ranked){
   if(u.isWatch&&!seen.has(u.symbol)){list.unshift({...u,isTail:false});seen.add(u.symbol)}
  }
  byCond[cd.id]={list,eligibleCount:list.length,addedCount:added,zeroAdded:added===0};
 }
 return {
  eligibleTotal:ranked.length,
  missingQuoteVol,
  qv120:ranked[119]?.quoteVolume??null,
  qv150:ranked[149]?.quoteVolume??null,
  qv200:ranked[199]?.quoteVolume??null,
  rankedTop200:ranked.slice(0,200),
  byCond,
 };
}

function emptyBook(id,capitalUSD,now){
 return {
  id,startedAt:now,capitalUSD,
  realizedUSD:0,closedPeakEqUSD:capitalUSD,intradayPeakEqUSD:capitalUSD,
  closedMddPct:0,intradayMddPct:0,
  maxSingleLossPct:0,worstDayPct:0,
  trades:0,wins:0,grossProfitUSD:0,grossLossUSD:0,
  feesUSD:0,estSlipUSD:0,entryCostUSD:0,addCostUSD:0,exitCostUSD:0,
  open:[],closed:[],
  // Cumulative archive of evicted closed trades (beyond MAX_CLOSED_DISPLAY) so vsA attribution always reconciles 100%
  archivedClosed:{tailTrades:0,tailNetUSD:0,baseTrades:0,baseNetUSD:0},
  byDay:{},
  rej:{scanMiss:0,scanMissBase:0,scanMissTail:0,maxOpen:0,dupSymbol:0,marginCap:0,dayStop:0,spreadTooWide:0,bookMissing:0,addSpreadRejected:0},
  dayStop:null,
  missedBase:{total:0,bySlot:0,byScan:0,byDayStop:0,recent:[]},
  slotObs:{samples:0,sumElig:0,sumAdded:0,zeroAdded:0},
 };
}

function bookSummary(b,baseBook=null){
 const C0=b.capitalUSD||6800;
 const unreal=b.open.reduce((s,p)=>s+(Number(p.unrealizedUSD)||0),0);
 const totalNet=b.realizedUSD+unreal;
 const pf=b.grossLossUSD>0?r2(b.grossProfitUSD/b.grossLossUSD):(b.wins>0?99:null);
 const out={
  id:b.id,capitalUSD:C0,trades:b.trades,wins:b.wins,
  winRatePct:b.trades?r2(b.wins/b.trades*100):null,pf,
  openCount:b.open.length,
  realizedUSD:r2(b.realizedUSD),unrealizedUSD:r2(unreal),
  netUSD:r2(totalNet),netPct:r2(totalNet/C0*100),
  closedMddPct:r2(b.closedMddPct),intradayMddPct:r2(b.intradayMddPct),
  worstDayPct:r2(b.worstDayPct),maxSingleLossPct:r2(b.maxSingleLossPct),
  costs:{feesUSD:r2(b.feesUSD),estSlipUSD:r2(b.estSlipUSD),entryCostUSD:r2(b.entryCostUSD),addCostUSD:r2(b.addCostUSD),exitCostUSD:r2(b.exitCostUSD)},
  rejections:{...b.rej},
  missedBase:{total:b.missedBase.total,bySlot:b.missedBase.bySlot,byScan:b.missedBase.byScan,byDayStop:b.missedBase.byDayStop},
  universeObs:b.slotObs.samples?{
   avgEligible:r2(b.slotObs.sumElig/b.slotObs.samples),
   avgAdded:r2(b.slotObs.sumAdded/b.slotObs.samples),
   zeroAddedPct:r2(b.slotObs.zeroAdded/b.slotObs.samples*100),
  }:null,
  byDay:b.byDay,
  open:b.open.map(p=>({symbol:p.symbol,direction:p.direction,isTail:p.isTail,rank:p.rank,entry:p.entry,avg:p.avg,mark:p.mark,steps:p.steps,marginUSD:r2(p.marginUSD),unrealizedUSD:r2(p.unrealizedUSD),runner:Boolean(p.runner),quotePending:Boolean(p.quotePending),openedAt:p.openedAt})),
  recentClosed:b.closed.slice(-20).reverse(),
 };
 if(baseBook&&baseBook.id!==b.id){
  const baseMap=new Map(baseBook.closed.map(t=>[t.key,t]));
  const candMap=new Map(b.closed.map(t=>[t.key,t]));
  const archB=b.archivedClosed||{tailTrades:0,tailNetUSD:0,baseTrades:0,baseNetUSD:0};
  const archA=baseBook.archivedClosed||{tailTrades:0,tailNetUSD:0,baseTrades:0,baseNetUSD:0};
  let newTailTrades=archB.tailTrades,newTailNetUSD=archB.tailNetUSD;
  let extraBaseTrades=0,extraBaseNetUSD=0;
  let lostBaseTrades=0,lostBaseNetUSD=0;
  let commonTrades=0,commonDiffUSD=0;
  for(const t of b.closed){
   const m=baseMap.get(t.key);
   if(m){commonTrades++;commonDiffUSD+=t.netUSD-m.netUSD}
   else if(t.isTail){newTailTrades++;newTailNetUSD+=t.netUSD}
   else{extraBaseTrades++;extraBaseNetUSD+=t.netUSD}
  }
  for(const m of baseBook.closed){
   if(!candMap.has(m.key)){lostBaseTrades++;lostBaseNetUSD+=m.netUSD}
  }
  // Archived base delta (if any base trades were evicted from display window)
  const archBaseDiff=archB.baseNetUSD-archA.baseNetUSD;
  commonDiffUSD+=extraBaseNetUSD+archBaseDiff;
  out.vsA={
   diffUSD:r2(b.realizedUSD-baseBook.realizedUSD),
   diffPct:r2((b.realizedUSD-baseBook.realizedUSD)/C0*100),
   newTailTrades,newTailNetUSD:r2(newTailNetUSD),
   extraBaseTrades,extraBaseNetUSD:r2(extraBaseNetUSD),
   lostBaseTrades,lostBaseNetUSD:r2(lostBaseNetUSD),
   commonTrades,commonDiffUSD:r2(commonDiffUSD),
  };
 }
 return out;
}

/** Independent read-only shadow runner comparing A, C50, and D under live strategy rules. */
export class GateUniverseShadow{
 constructor({directory=null,fileName=GATE_UNIVERSE_SHADOW_FILE,market=null,capitalUSD=6800,watchlist=['AKEUSDT','EVAAUSDT'],
  rules=SHADOW_LIVE_RULES,isLiveBusy=()=>false,liveLastScan=()=>null,now=()=>Date.now(),log=()=>{}}={}){
  // Enforce read-only boundary: explicitly strip any non-readonly methods if accidentally passed
  this.market=market?{
   contracts:typeof market.contracts==='function'?()=>market.contracts():null,
   tickers:typeof market.tickers==='function'?()=>market.tickers():null,
   klines:typeof market.klines==='function'?(s,i,l)=>market.klines(s,i,l):null,
   book:typeof market.book==='function'?s=>market.book(s):null,
  }:null;
  this.rules={...SHADOW_LIVE_RULES,...(rules||{})};
  this.watchlist=[...new Set((watchlist||[]).map(s=>String(s||'').toUpperCase()))];
  this.isLiveBusy=isLiveBusy;
  this.liveLastScan=liveLastScan;
  this.now=now;
  this.log=log;
  this.file=directory?path.join(directory,fileName):null;
  this.capitalUSD=pos(capitalUSD)??6800;
  this.universe=null;
  this.universeAt=0;
  this.pxHist=new Map();
  this.scanning=false;
  this.reconciling=false;
  this.lastScanAt=0;
  this.lastScanBucket=null;

  let saved=null;
  try{saved=this.file&&fs.existsSync(this.file)?readStore(this.file):null}catch(e){this.log('[GATE_SHADOW] load',e?.message)}
  const t=this.now();
  this.store=saved&&saved.version===SHADOW_VERSION&&saved.books?saved:{
   version:SHADOW_VERSION,startedAt:t,capitalUSD:this.capitalUSD,
   books:Object.fromEntries(SHADOW_CONDITIONS.map(cd=>[cd.id,emptyBook(cd.id,this.capitalUSD,t)])),
   loadImpact:{
    shadowScans:0,shadowScanMsSum:0,shadowScanMsMax:0,restCallsSum:0,
    yieldedToLive:0,abortedMidScan:0,bookMissingCount:0,
    liveScanIdleMsSum:0,liveScanIdleN:0,liveScanDuringMsSum:0,liveScanDuringN:0,
    lastLiveBucketSeen:null,
   },
  };
 }
 #save(){
  for(const b of Object.values(this.store.books)){
   b.archivedClosed??={tailTrades:0,tailNetUSD:0,baseTrades:0,baseNetUSD:0};
   if(b.closed.length>MAX_CLOSED_DISPLAY){
    const evict=b.closed.splice(0,b.closed.length-MAX_CLOSED_DISPLAY);
    for(const t of evict){
     const net=Number(t?.netUSD)||0;
     if(t?.isTail){b.archivedClosed.tailTrades++;b.archivedClosed.tailNetUSD=r4(b.archivedClosed.tailNetUSD+net)}
     else{b.archivedClosed.baseTrades++;b.archivedClosed.baseNetUSD=r4(b.archivedClosed.baseNetUSD+net)}
    }
   }
   if(b.missedBase.recent.length>50)b.missedBase.recent=b.missedBase.recent.slice(-50);
  }
  if(!this.file)return;
  try{fs.mkdirSync(path.dirname(this.file),{recursive:true});atomicWriteStore(this.file,this.store)}
  catch(e){this.log('[GATE_SHADOW] save',e?.message)}
 }
 #observeLiveScan(duringShadow){
  try{
   const ls=this.liveLastScan?.();
   if(!ls||!Number.isFinite(ls.durationMs)||ls.bucket===this.store.loadImpact.lastLiveBucketSeen)return;
   this.store.loadImpact.lastLiveBucketSeen=ls.bucket;
   if(duringShadow){this.store.loadImpact.liveScanDuringMsSum+=ls.durationMs;this.store.loadImpact.liveScanDuringN++}
   else{this.store.loadImpact.liveScanIdleMsSum+=ls.durationMs;this.store.loadImpact.liveScanIdleN++}
  }catch{}
 }
 /** Refresh 30m rolling 24h volume ranking from public contracts + tickers. */
 async refreshUniverse(force=false){
  const t=this.now();
  if(!force&&this.universe&&t-this.universeAt<30*60_000)return {universe:this.universe,refreshed:false};
  if(!this.market?.contracts||!this.market?.tickers)return {universe:null,refreshed:false};
  const [contracts,tickers]=await Promise.all([this.market.contracts(),this.market.tickers()]);
  this.universe=buildShadowUniverses(contracts,tickers,{watchlist:this.watchlist});
  this.universeAt=t;
  for(const cd of SHADOW_CONDITIONS){
   const u=this.universe.byCond[cd.id],b=this.store.books[cd.id];
   if(u&&b){b.slotObs.samples++;b.slotObs.sumElig+=u.eligibleCount;b.slotObs.sumAdded+=u.addedCount;if(u.zeroAdded)b.slotObs.zeroAdded++}
  }
  this.#save();
  return {universe:this.universe,refreshed:true};
 }
 /** Refresh 5m ticker last prices independently of the 30m universe refresh so pxHist never stalls on stale prices. */
 async #refreshFiveMinPrices(){
  if(!this.universe||!this.market?.tickers)return false;
  const tickers=await this.market.tickers();
  if(!Array.isArray(tickers))return false;
  const lastMap=new Map();
  for(const r of tickers){
   const sym=fromGate(r?.contract||r?.symbol);
   const p=pos(r?.last??r?.lastPrice);
   if(sym&&p)lastMap.set(sym,p);
  }
  for(const u of this.universe.rankedTop200){const p=lastMap.get(u.symbol);if(p)u.last=p}
  for(const cd of SHADOW_CONDITIONS){
   for(const u of this.universe.byCond[cd.id]?.list||[]){const p=lastMap.get(u.symbol);if(p)u.last=p}
  }
  return true;
 }
 /** Update 8-bar recent move range (matching scalp_executor.#byRecentMove) and return planned scanned symbol sets per condition. */
 #selectScannedPerCond(bucket){
  if(!this.universe)return null;
  const activeSyms=new Set(this.universe.rankedTop200.map(u=>u.symbol));
  for(const k of this.pxHist.keys())if(!activeSyms.has(k))this.pxHist.delete(k);
  const score=new Map();
  let warmed=0;
  for(const u of this.universe.rankedTop200){
   if(!(u.last>0))continue;
   const h=(this.pxHist.get(u.symbol)||[]).filter(x=>x.bucket>bucket-8&&x.bucket!==bucket);
   h.push({bucket,p:u.last});
   this.pxHist.set(u.symbol,h);
   if(h.length>=2)warmed++;
   const ps=h.map(x=>x.p),lo=Math.min(...ps);
   score.set(u.symbol,lo>0?(Math.max(...ps)-lo)/lo:0);
  }
  const hasHist=warmed>=Math.ceil(this.universe.rankedTop200.length*0.5);
  const scannedByCond={};
  for(const cd of SHADOW_CONDITIONS){
   const list=this.universe.byCond[cd.id]?.list||[];
   const sorted=[...list].sort((a,b)=>(score.get(b.symbol)??-1)-(score.get(a.symbol)??-1));
   const set=new Set();
   for(let i=0;i<sorted.length;i++){
    const u=sorted[i];
    if(u.isWatch||i<this.rules.scanMaxSymbols||(hasHist&&(score.get(u.symbol)??0)>=this.rules.activeRange))set.add(u.symbol);
   }
   scannedByCond[cd.id]=set;
  }
  return scannedByCond;
 }
 /** Run one independent 5m read-only scan across union(A, C50, D) and evaluate all 3 shadow books on identical signals. */
 async scan(){
  if(this.scanning||!this.market?.klines)return null;
  if(this.isLiveBusy?.()){this.store.loadImpact.yieldedToLive++;this.#save();return {skipped:'LIVE_BUSY'}}
  this.#observeLiveScan(false);
  this.scanning=true;
  const t0=this.now(),bucket=Math.floor(t0/I5),barCloseAt=bucket*I5;
  let restCalls=0,signalsFound=0;
  try{
   const {refreshed}=await this.refreshUniverse();
   if(!this.universe)return null;
   if(!refreshed){restCalls++;await this.#refreshFiveMinPrices().catch(()=>{})}
   const plannedByCond=this.#selectScannedPerCond(bucket);
   const unionSyms=new Set();
   for(const s of Object.values(plannedByCond))for(const sym of s)unionSyms.add(sym);
   const metaBySym=new Map(this.universe.rankedTop200.map(u=>[u.symbol,u]));

   // Read BTC 4H trend once
   let btcTrend4h='range';
   try{
    restCalls++;
    const btc4h=await this.market.klines('BTCUSDT','4h',60);
    if(Array.isArray(btc4h)&&btc4h.length>=25){
     const closes=btc4h.map(x=>Number(x[4]??x.c??0)).filter(x=>x>0);
     const ema=closes.slice(-20).reduce((a,b)=>a+b,0)/Math.min(20,closes.length);
     const last=closes.at(-1);
     btcTrend4h=last>ema*1.003?'up':last<ema*0.997?'down':'range';
    }
   }catch{}

   // Collect candidate signals across unionSyms; abort cleanly without partial mutation if live scan becomes busy mid-loop
   const candidates=[],actuallyChecked=new Set();
   for(const sym of unionSyms){
    if(this.isLiveBusy?.()){
     this.store.loadImpact.yieldedToLive++;
     this.store.loadImpact.abortedMidScan++;
     this.#save();
     return {skipped:'LIVE_BUSY_MID_SCAN',checked:actuallyChecked.size,planned:unionSyms.size};
    }
    try{
     restCalls++;
     const bars5m=await this.market.klines(sym,'5m',60);
     actuallyChecked.add(sym);
     if(!Array.isArray(bars5m)||bars5m.length<20)continue;
     const det=detectScalpReversal(bars5m,{now:this.now(),symbol:sym,settings:this.rules.detectSettings||{}});
     // Must check det.ok === true (detectScalpReversal still attaches direction on NO_REJECTION_CANDLE / LAST_CANDLE_AGAINST)
     if(!det||det.ok!==true||!det.direction)continue;
     const sc=scoreScalpSetup({direction:det.direction,evidence:det.evidence||det,trend4h:'range',btcTrend4h,netRR:1.2,config:{minScore:this.rules.minScore}});
     if(!sc||sc.score<this.rules.minScore)continue;
     const meta=metaBySym.get(sym);
     signalsFound++;
     candidates.push({
      symbol:sym,direction:det.direction,barAt:det.barAt||barCloseAt,
      score:sc.score,grade:sc.grade,movePct:det.evidence?.movePct??det.movePct??0,
      entryRef:pos(det.close??bars5m.at(-1)?.[4]??bars5m.at(-1)?.c??meta?.last),
      rank:meta?.rank??999,quoteVolume:meta?.quoteVolume??0,contractSizeBase:meta?.contractSizeBase??1,
      isWatch:Boolean(meta?.isWatch),
      detectedAt:this.now(),latencyMs:Math.max(0,this.now()-barCloseAt),
     });
    }catch{}
   }

   candidates.sort((a,b)=>b.score-a.score);
   const bookBySym=new Map();
   for(const cand of candidates){
    if(bookBySym.has(cand.symbol)||!this.market.book)continue;
    try{
     restCalls++;
     const b0=this.now();
     const bk=await this.market.book(cand.symbol);
     bookBySym.set(cand.symbol,{book:bk,bookMs:this.now()-b0});
    }catch{bookBySym.set(cand.symbol,{book:null,bookMs:0})}
   }

   const enteredKeysByCond={};
   for(const cd of SHADOW_CONDITIONS){
    const b=this.store.books[cd.id];
    const condMap=new Map((this.universe.byCond[cd.id]?.list||[]).map(u=>[u.symbol,u]));
    const scannedSet=plannedByCond[cd.id];
    enteredKeysByCond[cd.id]=new Set();
    const day=kstDay(this.now());
    if(b.dayStop&&b.dayStop.day!==day)b.dayStop=null;

    for(const cand of candidates){
     const u=condMap.get(cand.symbol);
     if(!u)continue;
     const key=`${cand.symbol}|${cand.direction}|${cand.barAt}`;
     if(!scannedSet.has(cand.symbol)||!actuallyChecked.has(cand.symbol)){
      b.rej.scanMiss++;
      if(u.isTail)b.rej.scanMissTail++;else b.rej.scanMissBase++;
      continue;
     }
     if(b.dayStop){b.rej.dayStop++;continue}
     if(b.open.length>=this.rules.maxOpen){b.rej.maxOpen++;continue}
     if(b.open.some(p=>p.symbol===cand.symbol)){b.rej.dupSymbol++;continue}

     const sideMult=cand.direction==='SHORT'?this.rules.shortSizeMult:1;
     const unitMargin=b.capitalUSD*(this.rules.maxMarginPct/100)/this.rules.totalUnits*sideMult;
     const initMargin=unitMargin*this.rules.steps[0];
     const usedMargin=b.open.reduce((s,p)=>s+p.marginUSD,0);
     if(usedMargin+initMargin>b.capitalUSD*(this.rules.maxTotalMarginPct/100)){b.rej.marginCap++;continue}

     const notional=initMargin*this.rules.leverage;
     const bkInfo=bookBySym.get(cand.symbol);
     const cost=estimateOrderbookCost(bkInfo?.book,cand.direction==='LONG'?'BUY':'SELL',notional,{contractSizeBase:u.contractSizeBase});
     if(!cost.ok){b.rej.bookMissing++;this.store.loadImpact.bookMissingCount++;continue}
     if(cost.spreadBps>this.rules.maxSpreadBps){b.rej.spreadTooWide++;continue}

     const dir=cand.direction==='LONG'?1:-1;
     const fillPx=cost.mid*(1+dir*(cost.estSlipBps/10000));
     const qty=notional/fillPx;
     const feeUSD=r4(notional*this.rules.takerRate);
     const tpPrice=ladderTpPrice({direction:cand.direction,avg:fillPx,tpNetPct:this.rules.tpNetPct,takerRate:this.rules.takerRate,reservePct:0.0004});
     const nextAddPx=fillPx*(1-dir*(this.rules.spacingMinPct/100));

     b.feesUSD=r4(b.feesUSD+feeUSD);
     b.estSlipUSD=r4(b.estSlipUSD+cost.estSlipUSD);
     b.entryCostUSD=r4(b.entryCostUSD+feeUSD+cost.estSlipUSD);
     b.open.push({
      key,symbol:cand.symbol,direction:cand.direction,isTail:u.isTail,rank:u.rank,contractSizeBase:u.contractSizeBase??1,
      openedAt:this.now(),barAt:cand.barAt,fullStepAt:null,score:cand.score,grade:cand.grade,
      entry:fillPx,avg:fillPx,mark:cost.mid,qty,marginUSD:r2(initMargin),unitMarginUSD:r4(unitMargin),
      steps:1,tpPrice,nextAddPx,runner:null,quotePending:false,
      entryAndAddFeeUSD:feeUSD,partialFeeUSD:0,feeUSD,estSlipUSD:cost.estSlipUSD,partialNetUSD:0,
      unrealizedUSD:r4(dir*(cost.mid-fillPx)*qty),worstUnrealUSD:r4(dir*(cost.mid-fillPx)*qty),
      entrySpreadBps:cost.spreadBps,entryDepth25bpUSD:cost.depth25bpUSD,latencyMs:cand.latencyMs,
     });
     enteredKeysByCond[cd.id].add(key);
    }
   }

   for(const key of enteredKeysByCond.A||[]){
    for(const cid of ['C50','D']){
     if(enteredKeysByCond[cid]?.has(key))continue;
     const b=this.store.books[cid];
     const sym=key.split('|')[0];
     b.missedBase.total++;
     if(!plannedByCond[cid]?.has(sym)||!actuallyChecked.has(sym))b.missedBase.byScan++;
     else if(b.dayStop)b.missedBase.byDayStop++;
     else b.missedBase.bySlot++;
     b.missedBase.recent.push({at:this.now(),key,reason:!plannedByCond[cid]?.has(sym)?'SCAN_MISS':b.dayStop?'DAY_STOP':'SLOT_COMPETITION'});
    }
   }

   const ms=this.now()-t0;
   this.lastScanAt=this.now();
   this.lastScanBucket=bucket;
   this.store.loadImpact.shadowScans++;
   this.store.loadImpact.shadowScanMsSum+=ms;
   if(ms>this.store.loadImpact.shadowScanMsMax)this.store.loadImpact.shadowScanMsMax=ms;
   this.store.loadImpact.restCallsSum+=restCalls;
   this.#observeLiveScan(true);
   this.#save();
   return {ok:true,bucket,ms,restCalls,signalsFound,unionChecked:actuallyChecked.size,unionPlanned:unionSyms.size};
  }finally{
   this.scanning=false;
  }
 }
 /** Reconcile open shadow positions across A, C50, D using valid public quotes only (never fills on stale/missing quotes). */
 async reconcile(){
  if(this.reconciling||!this.market?.book)return null;
  if(this.isLiveBusy?.())return {skipped:'LIVE_BUSY'};
  const openSyms=new Set();
  for(const b of Object.values(this.store.books))for(const p of b.open)openSyms.add(p.symbol);
  if(!openSyms.size)return {ok:true,open:0};
  this.reconciling=true;
  try{
   const books=new Map();
   for(const sym of openSyms){
    try{books.set(sym,await this.market.book(sym))}catch{books.set(sym,null)}
   }
   const t=this.now();
   for(const b of Object.values(this.store.books)){
    const C0=b.capitalUSD||6800,day=kstDay(t);
    const keep=[];
    for(const p of b.open){
     const bk=books.get(p.symbol);
     const probe=estimateOrderbookCost(bk,p.direction==='LONG'?'SELL':'BUY',0,{contractSizeBase:p.contractSizeBase??1});
     if(!probe.ok){
      // Never simulate a fill on previous mark when quote is missing/stale/crossed
      p.quotePending=true;
      b.rej.bookMissing++;
      this.store.loadImpact.bookMissingCount++;
      keep.push(p);
      continue;
     }
     p.quotePending=false;
     const dir=p.direction==='LONG'?1:-1;
     const mid=probe.mid;
     p.mark=mid;
     p.unrealizedUSD=r4(dir*(mid-p.avg)*p.qty);
     if(p.unrealizedUSD<p.worstUnrealUSD)p.worstUnrealUSD=p.unrealizedUSD;

     const roePct=p.avg>0?(dir*(mid-p.avg)/p.avg*this.rules.leverage*100):0;
     const isFull=p.steps>=this.rules.steps.length;
     const finalLine=isFull?this.rules.fullStepFinalLineRoePct:this.rules.emergencyStopRoePct;
     const holdDue=ladderHoldDeadline({
      openedAt:p.openedAt,maxHoldMin:this.rules.maxHoldMin,
      fullStepMaxHoldMin:this.rules.fullStepMaxHoldMin,
      full:isFull,lastFillAt:p.fullStepAt??p.openedAt,
     });

     // 1. Check final line or ladderHoldDeadline exit
     let closeReason=null;
     if(roePct<=-finalLine)closeReason='FINAL_LINE';
     else if(!p.runner&&holdDue?.at&&t>=holdDue.at)closeReason='MAX_HOLD';

     // 2. Check runner trail / breakeven / runner time
     if(!closeReason&&p.runner){
      if(dir>0?mid>p.runner.peak:mid<p.runner.peak)p.runner.peak=mid;
      const trailRaw=dir>0?p.runner.peak*(1-this.rules.trailPct/100):p.runner.peak*(1+this.rules.trailPct/100);
      const stopPx=dir>0?Math.max(p.runner.be,trailRaw):Math.min(p.runner.be,trailRaw);
      if(dir*(mid-stopPx)<=0)closeReason=dir*(trailRaw-p.runner.be)>0?'RUNNER_TRAIL':'RUNNER_BREAKEVEN';
      else if((t-p.runner.at)/60_000>=this.rules.runnerMaxHoldMin)closeReason='RUNNER_TIME';
     }

     // 3. Check 20% partial TP -> activate runner (deduct maker fee once inside partialNetUSD, refresh unrealized)
     if(!closeReason&&!p.runner&&dir*(mid-p.tpPrice)>=0){
      const takeQty=p.qty*(this.rules.partialPct/100);
      const takeNotional=takeQty*p.tpPrice;
      const makerFee=r4(takeNotional*this.rules.makerRate);
      const partNet=r4(dir*(p.tpPrice-p.avg)*takeQty-makerFee);
      p.qty-=takeQty;
      p.marginUSD=r2(p.marginUSD*(1-this.rules.partialPct/100));
      p.partialNetUSD=r4((p.partialNetUSD||0)+partNet);
      p.partialFeeUSD=r4((p.partialFeeUSD||0)+makerFee);
      p.feeUSD=r4(p.feeUSD+makerFee);
      b.feesUSD=r4(b.feesUSD+makerFee);
      b.exitCostUSD=r4(b.exitCostUSD+makerFee);
      const be=p.avg*(1+dir*(2*this.rules.takerRate+0.0004));
      p.runner={at:t,peak:mid,be};
      p.unrealizedUSD=r4(dir*(mid-p.avg)*p.qty);
     }

     // 4. Check ladder add (steps 2..4) with 25bp spread guard + immediate unrealized refresh + fullStepAt tracking
     if(!closeReason&&!p.runner&&p.steps<this.rules.steps.length&&dir*(mid-p.nextAddPx)<=0){
      const addMargin=p.unitMarginUSD*this.rules.steps[p.steps];
      const usedMargin=b.open.reduce((s,x)=>s+x.marginUSD,0);
      if(usedMargin+addMargin<=C0*(this.rules.maxTotalMarginPct/100)){
       const addNotional=addMargin*this.rules.leverage;
       const cost=estimateOrderbookCost(bk,p.direction==='LONG'?'BUY':'SELL',addNotional,{contractSizeBase:p.contractSizeBase??1});
       if(!cost.ok){b.rej.bookMissing++;this.store.loadImpact.bookMissingCount++}
       else if(cost.spreadBps>this.rules.maxSpreadBps){b.rej.addSpreadRejected++}
       else{
        const addPx=cost.mid*(1+dir*(cost.estSlipBps/10000));
        const addQty=addNotional/addPx;
        const addFee=r4(addNotional*this.rules.takerRate);
        p.avg=(p.avg*p.qty+addPx*addQty)/(p.qty+addQty);
        p.qty+=addQty;
        p.marginUSD=r2(p.marginUSD+addMargin);
        p.steps++;
        if(p.steps>=this.rules.steps.length)p.fullStepAt=t;
        p.tpPrice=ladderTpPrice({direction:p.direction,avg:p.avg,tpNetPct:this.rules.tpNetPct,takerRate:this.rules.takerRate,reservePct:0.0004});
        p.nextAddPx=addPx*(1-dir*(this.rules.spacingMinPct/100));
        p.entryAndAddFeeUSD=r4((p.entryAndAddFeeUSD??p.feeUSD??0)+addFee);
        p.feeUSD=r4(p.feeUSD+addFee);
        p.estSlipUSD=r4(p.estSlipUSD+cost.estSlipUSD);
        b.feesUSD=r4(b.feesUSD+addFee);
        b.estSlipUSD=r4(b.estSlipUSD+cost.estSlipUSD);
        b.addCostUSD=r4(b.addCostUSD+addFee+cost.estSlipUSD);
        p.unrealizedUSD=r4(dir*(mid-p.avg)*p.qty);
        if(p.unrealizedUSD<p.worstUnrealUSD)p.worstUnrealUSD=p.unrealizedUSD;
       }
      }
     }

     if(closeReason){
      const exitNotional=p.qty*mid;
      const cost=estimateOrderbookCost(bk,p.direction==='LONG'?'SELL':'BUY',exitNotional,{contractSizeBase:p.contractSizeBase??1});
      if(!cost.ok){p.quotePending=true;b.rej.bookMissing++;keep.push(p);continue}
      const exitPx=cost.mid*(1-dir*(cost.estSlipBps/10000));
      const exitFee=r4(p.qty*exitPx*this.rules.takerRate);
      // Deduct entry+add fees and exit fee EXACTLY ONCE (partialFeeUSD already deducted inside partialNetUSD)
      const entryAndAddFee=Number(p.entryAndAddFeeUSD??(p.feeUSD-(p.partialFeeUSD||0)))||0;
      const remainGross=dir*(exitPx-p.avg)*p.qty;
      const netUSD=r4((p.partialNetUSD||0)+remainGross-entryAndAddFee-exitFee);
      const totalTradeFee=r4(entryAndAddFee+(p.partialFeeUSD||0)+exitFee);
      b.feesUSD=r4(b.feesUSD+exitFee);
      b.estSlipUSD=r4(b.estSlipUSD+cost.estSlipUSD);
      b.exitCostUSD=r4(b.exitCostUSD+exitFee+cost.estSlipUSD);
      b.realizedUSD=r4(b.realizedUSD+netUSD);
      b.trades++;
      if(netUSD>0){b.wins++;b.grossProfitUSD=r4(b.grossProfitUSD+netUSD)}
      else b.grossLossUSD=r4(b.grossLossUSD-netUSD);
      const eqClosed=C0+b.realizedUSD;
      if(eqClosed>b.closedPeakEqUSD)b.closedPeakEqUSD=eqClosed;
      const cdd=(eqClosed-b.closedPeakEqUSD)/C0*100;
      if(cdd<b.closedMddPct)b.closedMddPct=r2(cdd);
      const lossPct=netUSD/C0*100;
      if(lossPct<b.maxSingleLossPct)b.maxSingleLossPct=r2(lossPct);

      const dRow=b.byDay[day]||(b.byDay[day]={netUSD:0,trades:0,wins:0,feesUSD:0,estSlipUSD:0,worstUnrealUSD:0});
      dRow.netUSD=r2(dRow.netUSD+netUSD);dRow.trades++;if(netUSD>0)dRow.wins++;
      dRow.feesUSD=r2(dRow.feesUSD+totalTradeFee);dRow.estSlipUSD=r2(dRow.estSlipUSD+p.estSlipUSD+cost.estSlipUSD);
      const dayPct=dRow.netUSD/C0*100;
      if(dayPct<b.worstDayPct)b.worstDayPct=r2(dayPct);
      if(dRow.netUSD<=-C0*(this.rules.dailyRealizedLossPct/100))b.dayStop={day,lossUSD:r2(-dRow.netUSD)};

      b.closed.push({
       key:p.key,symbol:p.symbol,direction:p.direction,isTail:p.isTail,rank:p.rank,
       openedAt:p.openedAt,closedAt:t,reason:closeReason,steps:p.steps,
       entry:p.entry,avg:p.avg,exit:exitPx,netUSD:r4(netUSD),
       feeUSD:totalTradeFee,estSlipUSD:r4(p.estSlipUSD+cost.estSlipUSD),
       entrySpreadBps:p.entrySpreadBps,entryDepth25bpUSD:p.entryDepth25bpUSD,latencyMs:p.latencyMs,
      });
     }else{
      keep.push(p);
     }
    }
    b.open=keep;
    // Update intraday unrealized MDD using its own separate intradayPeakEqUSD
    const openUnreal=b.open.reduce((s,p)=>s+(Number(p.unrealizedUSD)||0),0);
    const eqIntraday=C0+b.realizedUSD+openUnreal;
    if(eqIntraday>b.intradayPeakEqUSD)b.intradayPeakEqUSD=eqIntraday;
    const idd=(eqIntraday-b.intradayPeakEqUSD)/C0*100;
    if(idd<b.intradayMddPct)b.intradayMddPct=r2(idd);
    const dRow=b.byDay[day]||(b.byDay[day]={netUSD:0,trades:0,wins:0,feesUSD:0,estSlipUSD:0,worstUnrealUSD:0});
    if(openUnreal<dRow.worstUnrealUSD)dRow.worstUnrealUSD=r2(openUnreal);
   }
   this.#save();
   return {ok:true,open:openSyms.size};
  }finally{
   this.reconciling=false;
  }
 }
 /** Read-only status snapshot for /api/shadow/gate/universe. */
 status(){
  const li=this.store.loadImpact;
  const baseA=this.store.books.A;
  return {
   ok:true,readOnly:true,version:SHADOW_VERSION,startedAt:this.store.startedAt,
   lastScanAt:this.lastScanAt||null,universeAt:this.universeAt||null,
   universeSnapshot:this.universe?{
    eligibleTotal:this.universe.eligibleTotal,missingQuoteVol:this.universe.missingQuoteVol,
    qv120USD:this.universe.qv120?r2(this.universe.qv120):null,
    qv150USD:this.universe.qv150?r2(this.universe.qv150):null,
    qv200USD:this.universe.qv200?r2(this.universe.qv200):null,
   }:null,
   rules:this.rules,
   books:Object.fromEntries(SHADOW_CONDITIONS.map(cd=>[cd.id,bookSummary(this.store.books[cd.id],baseA)])),
   loadImpact:{
    shadowScans:li.shadowScans,
    shadowScanAvgMs:li.shadowScans?r2(li.shadowScanMsSum/li.shadowScans):null,
    shadowScanMaxMs:li.shadowScanMsMax||null,
    restCallsPerScanAvg:li.shadowScans?r2(li.restCallsSum/li.shadowScans):null,
    yieldedToLive:li.yieldedToLive,
    abortedMidScan:li.abortedMidScan||0,
    bookMissingCount:li.bookMissingCount,
    liveScanAvgMsWhenShadowIdle:li.liveScanIdleN?r2(li.liveScanIdleMsSum/li.liveScanIdleN):null,
    liveScanAvgMsWhenShadowActive:li.liveScanDuringN?r2(li.liveScanDuringMsSum/li.liveScanDuringN):null,
   },
  };
 }
}
