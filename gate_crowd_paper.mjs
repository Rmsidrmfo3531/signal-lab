// 고래-개미 포지션 괴리 숏 + BTC 롱 · 기록용 가상 장부 (S1, Neon & Claude 합의 2026-12-26).
// Public reads ONLY: no API key, no signature, no order client, no live-account hook.
//
// Core design:
//  - Two-stage daily check at 00:10 / 00:12 UTC (retry every 5m up to 00:40 UTC):
//      Stage 1: Read contract_stats(1d, limit=3) twice on fast top-150 candidates (+ open positions), verify exact
//               pass1===pass2 match on yesterday's finished daily row and cross-sectional median |mark/close-1| <= 0.3%.
//               Exclude individual coins > 1.0% mark diff. Distinguish API_STALE_SKIP vs SERVER_DOWN cleanly.
//      Stage 2: Asynchronously archive ALL ~550 contracts' unmodified contract_stats + contracts (in_delisting) +
//               tickers + top-100 order books into daily gzipped snapshots (`s1-snapshots/YYYY-MM-DD.json.gz`).
//  - Three phase sleeves (+0 / +1 / +2 days, 1/3 capital each), fixed rest-end rule (가) (wait until next scheduled check).
//  - Tracks S1_Main, S1_NoW1 (excluding deterministic pure gate_weak.mjs rule holdings), and 100 fixed-seed random short controls.
//  - Directional virtual fills: SELL (alt short entry, BTC long cut) at live bid; BUY (alt short exit, BTC long add) at live ask,
//    recording both 00:00 UTC open slippage (bps) and 1/4-size VWAP.
//  - Restart-safe intraday +20% stop-loss (Gate mark-price candles fallback to 4h), BTC +2σ shock rest, delisting close, funding
//    strictly after openedAt (no entry-bar funding).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {atomicWriteStore,readStore} from './persistence.mjs';
import {WEAK_BAR,WEAK_BTC,WEAK_RULES,weakBarOf,weakFeatures,weakPlan,weakRestUntil} from './gate_weak.mjs';
import {
 CROWD_BAR,CROWD_DAY,CROWD_BTC,CROWD_RULES,
 crowdDayStart,crowdDayIndex,crowdExpectedRowSec,crowdSymbolOf,crowdContractOf,crowdCoin,
 crowdVerifySnapshot,crowdBookPrice,crowdPlan,crowdRandomPlan,crowdStats,medianOf,
} from './gate_crowd.mjs';

export const CROWD_PAPER_FILE='gate-crowd-paper.json';
export const CROWD_SNAPSHOT_DIR='s1-snapshots';
/** About ₩9M, matching gate_net_paper.mjs and gate_listing_paper.mjs. */
export const CROWD_PAPER_CAPITAL_USD=6751.34;
const MAX_CLOSED=2000,MAX_DAYS=400,KL_LIMIT=60,BTC_KL_LIMIT=220,FUND_LIMIT=40;
const num=v=>v===null||v===undefined||String(v).trim()===''||!Number.isFinite(Number(v))?null:Number(v);
const pos=v=>{const x=num(v);return x!==null&&x>0?x:null};
const r4=v=>Math.round(Number(v||0)*1e4)/1e4;
const utcDay=ms=>new Date(ms).toISOString().slice(0,10);
const errCode=e=>String(e?.code||e?.message||'FAILED').slice(0,60);

const makeSleeve=phase=>({phase,positions:[],btc:null,cooling:{},lastCheckDay:null});
const makeBook=()=>({sleeves:[makeSleeve(0),makeSleeve(1),makeSleeve(2)],closed:[],dailyCurve:[]});
const makeRandoms=(n=CROWD_RULES.randomTrials,baseSeed=CROWD_RULES.randomSeed)=>Array.from({length:n},(_,i)=>({
 id:i,seed:(baseSeed+i*7919)>>>0,
 sleeves:[makeSleeve(0),makeSleeve(1),makeSleeve(2)],
 realizedUSD:0,shortNetUSD:0,btcNetUSD:0,feesUSD:0,altFundingUSD:0,btcFundingUSD:0,trades:0,wins:0,stops:0,delistings:0,
}));

function writeGzipAtomic(filePath,obj){
 fs.mkdirSync(path.dirname(filePath),{recursive:true});
 const tmp=`${filePath}.tmp.${process.pid}.${Date.now()}`;
 const buf=zlib.gzipSync(Buffer.from(JSON.stringify(obj),'utf8'),{level:6});
 fs.writeFileSync(tmp,buf);
 fs.renameSync(tmp,filePath);
}

/** Public Gate /api/v4/futures/usdt/contract_stats reader with its own gentle spacing. */
export function crowdStatsReader({fetcher=globalThis.fetch,host='https://api.gateio.ws',gapMs=220,timeoutMs=12_000,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 let next=0;
 return async(contract,{interval='1d',limit=3}={})=>{
  const q=new URLSearchParams({contract,interval,limit:String(limit)}).toString();
  for(let i=0;;i++)try{
   const wait=next-now();next=Math.max(next,now())+gapMs;if(wait>0)await sleep(wait);
   const r=await fetcher(`${host}/api/v4/futures/usdt/contract_stats?${q}`,{method:'GET',redirect:'error',signal:AbortSignal.timeout(timeoutMs),headers:{Accept:'application/json'}});
   if(!r.ok){await r.body?.cancel?.();if(r.status===429)next=now()+15_000;throw Object.assign(Error('HTTP_'+r.status),{code:'HTTP_'+r.status})}
   const arr=await r.json();
   if(!Array.isArray(arr))throw Object.assign(Error('STATS_SCHEMA'),{code:'STATS_SCHEMA'});
   return arr;
  }catch(e){
   if(i>=2||/^HTTP_4(?!29)/.test(e?.code??''))throw e;
   await sleep((i+1)*1000);
  }
 };
}

export class GateCrowdPaper{
 constructor({
  directory,market,capitalUSD=CROWD_PAPER_CAPITAL_USD,
  confirmGapMs=CROWD_RULES.confirmGapMin*60_000,
  retryStepMs=CROWD_RULES.retryStepMin*60_000,
  randomTrials=CROWD_RULES.randomTrials,
  now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),
  log=()=>{},onChange=()=>{},fileName=CROWD_PAPER_FILE,
 }={}){
  for(const f of ['contracts','tickers','klines','funding','book','contractStats']){
   if(typeof market?.[f]!=='function')throw Error('CROWD_MARKET_REQUIRED');
  }
  // Strictly public read-only methods: anything else passed in is dropped.
  this.market={
   contracts:()=>market.contracts(),
   tickers:()=>market.tickers(),
   klines:(s,i,l)=>market.klines(s,i,l),
   markKlines:typeof market.markKlines==='function'?(s,i,l)=>market.markKlines(s,i,l):null,
   funding:(s,o)=>market.funding(s,o),
   book:s=>market.book(s),
   contractStats:(c,o)=>market.contractStats(c,o),
  };
  Object.assign(this,{confirmGapMs,retryStepMs,now,sleep,log,onChange});
  this.dir=directory??null;
  this.file=directory?path.join(directory,fileName):null;
  this.snapDir=directory?path.join(directory,CROWD_SNAPSHOT_DIR):null;
  const saved=this.file&&fs.existsSync(this.file)?readStore(this.file):null;
  if(saved&&saved.v!==1)throw Error('CROWD_PAPER_VERSION');
  this.state=saved??{
   v:1,startedAt:now(),capitalUSD,reviewWeeks:CROWD_RULES.reviewWeeks,seed:CROWD_RULES.randomSeed,
   resting:false,restUntil:null,lastRestBar:null,lastIntradayAt:0,
   w1RuleHeld:[],w1RuleCool:{},w1RuleDay:null,
   books:{main:makeBook(),noW1:makeBook()},
   randoms:makeRandoms(randomTrials,CROWD_RULES.randomSeed),
   days:[],today:null,marks:{},lastTickAt:null,error:null,
  };
  this.running=null;
  this._contractMult=new Map();
 }

 #syncContractMults(contracts){
  if(!(contracts instanceof Map))return;
  for(const [sym,c] of contracts.entries()){
   const m=pos(c?.contractSizeBase??c?.raw?.quanto_multiplier);
   if(m)this._contractMult.set(sym,m);
  }
 }

 #save(){
  if(!this.file)return;
  const s=this.state;
  for(const b of Object.values(s.books)){
   if(b.closed.length>MAX_CLOSED)b.closed=b.closed.slice(-MAX_CLOSED);
   if(b.dailyCurve.length>MAX_DAYS)b.dailyCurve=b.dailyCurve.slice(-MAX_DAYS);
  }
  if(s.days.length>MAX_DAYS)s.days=s.days.slice(-MAX_DAYS);
  try{fs.mkdirSync(path.dirname(this.file),{recursive:true});atomicWriteStore(this.file,s)}
  catch(e){this.log('[GATE_CROWD] save',errCode(e))}
 }

 /** All open symbols across main, noW1, and random control sleeves. */
 #allOpenSymbols(){
  const set=new Set();
  for(const b of Object.values(this.state.books))for(const sl of b.sleeves)for(const p of sl.positions)set.add(p.symbol);
  for(const r of this.state.randoms)for(const sl of r.sleeves)for(const p of sl.positions)set.add(p.symbol);
  return set;
 }

 #hasAnyPosition(){
  for(const b of Object.values(this.state.books))for(const sl of b.sleeves)if(sl.positions.length||sl.btc)return true;
  for(const r of this.state.randoms)for(const sl of r.sleeves)if(sl.positions.length||sl.btc)return true;
  return false;
 }

 /** Directional fill price from live book, falling back to ticker mark/last. */
 #fillQuote(symbol,side,books,tickersBySym,targetUSD=0){
  const book=books.get(symbol);
  const sizeMultiplier=book?.levels?.sizeUnit==='CONTRACT'?(this._contractMult.get(symbol)??1):1;
  const bp=crowdBookPrice(book,side,targetUSD,{sizeMultiplier});
  if(bp?.best>0)return bp;
  const tk=tickersBySym.get(symbol);
  const px=side==='SELL'?(pos(tk?.highest_bid)??pos(tk?.mark_price)??pos(tk?.last)):(pos(tk?.lowest_ask)??pos(tk?.mark_price)??pos(tk?.last));
  return px?{best:px,vwap:px,spreadBps:null,depthUSD:null}:null;
 }

 /** Open one alt short on a sleeve (used for main, noW1, and randoms). */
 #openShort(sl,symbol,notionalUSD,quote,barOpen,now,quarterNotional,{score=null,rank=null}={}){
  const entry=quote.best;
  if(!(entry>0&&notionalUSD>0))return null;
  const qty=notionalUSD/entry,feeIn=notionalUSD*CROWD_RULES.takerFee;
  const slipVsOpenBps=barOpen>0?Math.round((barOpen-entry)/barOpen*1e4*100)/100:null;
  const posObj={
   symbol,entry,qty,notionalUSD:r4(notionalUSD),
   stopPrice:entry*(1+CROWD_RULES.stopPct/100),
   openedAt:now,lastFundingAt:now,lastMarkCheckAt:now,
   barOpen:barOpen??null,slipVsOpenBps,vwapQuarter:quote.vwap??entry,spreadBps:quote.spreadBps??null,
   feeIn:r4(feeIn),fundingUSD:0,score,rank,quarterNotional:r4(quarterNotional),
  };
  sl.positions.push(posObj);
  return posObj;
 }

 /** Close one alt short on a sleeve and record stats (book or random trial). */
 #closeShort(target,sl,posObj,exitPx,now,reason,{isRandom=false,exitSlipBps=null}={}){
  const exit=pos(exitPx)??posObj.entry;
  const exitUSD=posObj.qty*exit,feeOut=exitUSD*CROWD_RULES.takerFee;
  const gross=(posObj.entry-exit)*posObj.qty;
  const fees=posObj.feeIn+feeOut;
  // Positive fundingUSD = funding received by short (positive funding rate).
  const fund=Number(posObj.fundingUSD)||0;
  const netUSD=r4(gross-fees+fund);
  sl.positions=sl.positions.filter(p=>p!==posObj);
  if(reason==='STOP')sl.cooling[posObj.symbol]=weakBarOf(now)+CROWD_RULES.coolBars*CROWD_BAR;
  if(isRandom){
   target.realizedUSD=r4(target.realizedUSD+netUSD);
   target.shortNetUSD=r4(target.shortNetUSD+netUSD);
   target.feesUSD=r4(target.feesUSD+fees);
   target.altFundingUSD=r4(target.altFundingUSD+fund);
   target.trades++;
   if(netUSD>0)target.wins++;
   if(reason==='STOP')target.stops++;
   if(reason==='DELISTING')target.delistings++;
  }else{
   target.closed.push({
    id:`${sl.phase}|${posObj.symbol}|${posObj.openedAt}`,phase:sl.phase,
    symbol:posObj.symbol,direction:'SHORT',openedAt:posObj.openedAt,closedAt:now,
    entry:posObj.entry,exit,notionalUSD:posObj.notionalUSD,
    barOpen:posObj.barOpen,slipVsOpenBps:posObj.slipVsOpenBps,exitSlipBps,
    vwapQuarter:posObj.vwapQuarter,spreadBps:posObj.spreadBps,
    feesUSD:r4(fees),fundingUSD:r4(fund),netUSD,reason,
   });
  }
  return netUSD;
 }

 /** Rebalance a sleeve's BTC long hedge to match its total open alt short notional (5% band). */
 #syncBtcHedge(target,sl,books,tickersBySym,now,reason,{isRandom=false,force=false}={}){
  const wantUSD=sl.positions.reduce((a,p)=>a+p.notionalUSD,0);
  const cur=sl.btc;
  const refPx=this.#fillQuote(CROWD_BTC,'SELL',books,tickersBySym)?.best??this.state.marks[CROWD_BTC]??cur?.entry??null;
  if(!refPx)return;
  const curUSD=cur?cur.qty*refPx:0;
  const sleeveCap=this.state.capitalUSD/CROWD_RULES.phases;
  const band=Math.max(sleeveCap*0.01,wantUSD*(CROWD_RULES.hedgeBandPct/100));
  if(!force&&wantUSD>0&&cur&&Math.abs(wantUSD-curUSD)<=band)return;
  if(wantUSD<=1e-6){
   if(!cur)return;
   const q=this.#fillQuote(CROWD_BTC,'SELL',books,tickersBySym,curUSD);
   const exit=q?.best??refPx,exitUSD=cur.qty*exit,feeOut=exitUSD*CROWD_RULES.takerFee;
   const gross=(exit-cur.entry)*cur.qty,fees=cur.feeIn+feeOut,fund=Number(cur.fundingUSD)||0;
   const netUSD=r4(gross-fees+fund);
   sl.btc=null;
   if(isRandom){
    target.realizedUSD=r4(target.realizedUSD+netUSD);target.btcNetUSD=r4(target.btcNetUSD+netUSD);
    target.feesUSD=r4(target.feesUSD+fees);target.btcFundingUSD=r4(target.btcFundingUSD+fund);
   }else{
    target.closed.push({id:`${sl.phase}|BTC|${cur.openedAt}|${now}`,phase:sl.phase,symbol:CROWD_BTC,direction:'LONG',
     openedAt:cur.openedAt,closedAt:now,entry:cur.entry,exit,notionalUSD:r4(cur.qty*cur.entry),
     feesUSD:r4(fees),fundingUSD:r4(fund),netUSD,reason});
   }
   return;
  }
  const diffUSD=wantUSD-curUSD;
  if(diffUSD>0){
   const q=this.#fillQuote(CROWD_BTC,'BUY',books,tickersBySym,diffUSD);
   const px=q?.best??refPx,addQty=diffUSD/px,fee=diffUSD*CROWD_RULES.takerFee;
   if(!cur){
    sl.btc={symbol:CROWD_BTC,entry:px,qty:addQty,openedAt:now,lastFundingAt:now,feeIn:r4(fee),fundingUSD:0};
   }else{
    const newQty=cur.qty+addQty;
    cur.entry=(cur.entry*cur.qty+px*addQty)/newQty;
    cur.qty=newQty;cur.feeIn=r4(cur.feeIn+fee);
   }
  }else if(diffUSD<0&&cur){
   const cutUSD=-diffUSD,q=this.#fillQuote(CROWD_BTC,'SELL',books,tickersBySym,cutUSD);
   const px=q?.best??refPx,cutQty=Math.min(cur.qty,cutUSD/px),frac=cutQty/cur.qty;
   const feeInPart=cur.feeIn*frac,fundPart=(Number(cur.fundingUSD)||0)*frac,feeOut=cutQty*px*CROWD_RULES.takerFee;
   const netUSD=r4((px-cur.entry)*cutQty-feeInPart-feeOut+fundPart);
   cur.qty-=cutQty;cur.feeIn=r4(cur.feeIn-feeInPart);cur.fundingUSD=r4((Number(cur.fundingUSD)||0)-fundPart);
   if(cur.qty<=1e-10)sl.btc=null;
   if(isRandom){
    target.realizedUSD=r4(target.realizedUSD+netUSD);target.btcNetUSD=r4(target.btcNetUSD+netUSD);
    target.feesUSD=r4(target.feesUSD+feeInPart+feeOut);target.btcFundingUSD=r4(target.btcFundingUSD+fundPart);
   }else{
    target.closed.push({id:`${sl.phase}|BTC|${cur.openedAt}|${now}`,phase:sl.phase,symbol:CROWD_BTC,direction:'LONG',
     openedAt:cur.openedAt,closedAt:now,entry:cur.entry,exit:px,notionalUSD:r4(cutQty*cur.entry),
     feesUSD:r4(feeInPart+feeOut),fundingUSD:r4(fundPart),netUSD,reason});
   }
  }
 }

 /** Flatten all sleeves across main, noW1, and randoms (on BTC +2σ shock rest). */
 #flattenAll(books,tickersBySym,now,reason){
  const closeBook=(target,isRandom)=>{
   for(const sl of target.sleeves){
    for(const p of [...sl.positions]){
     const q=this.#fillQuote(p.symbol,'BUY',books,tickersBySym,p.notionalUSD);
     this.#closeShort(target,sl,p,q?.best??this.state.marks[p.symbol]??p.entry,now,reason,{isRandom});
    }
    this.#syncBtcHedge(target,sl,books,tickersBySym,now,reason,{isRandom,force:true});
   }
  };
  closeBook(this.state.books.main,false);
  closeBook(this.state.books.noW1,false);
  for(const r of this.state.randoms)closeBook(r,true);
 }

 /** Maintain deterministic pure gate_weak.mjs held set (so S1_NoW1 never depends on live W1 armed state). */
 #updateW1Rule(dayStart,weakFeatList,btcRestUntil){
  const s=this.state;
  if(s.w1RuleDay===dayStart)return;
  s.w1RuleDay=dayStart;
  if(btcRestUntil&&btcRestUntil>dayStart){s.w1RuleHeld=[];return}
  const heldSet=new Set(s.w1RuleHeld||[]);
  const plan=weakPlan(weakFeatList,heldSet);
  if(!plan)return;
  for(const sym of plan.exits)heldSet.delete(sym);
  for(const sym of plan.wants){
   if(heldSet.size>=WEAK_RULES.slots)break;
   if((s.w1RuleCool?.[sym]??0)>dayStart)continue;
   heldSet.add(sym);
  }
  s.w1RuleHeld=[...heldSet];
 }

 /** Public tick: runs intraday monitoring (stops/funding/delisting/rest) and daily 00:10~00:40 check + archival. */
 tick(){
  if(this.running)return this.running;
  this.running=this.#tick().catch(e=>{
   this.state.error=errCode(e);this.log('[GATE_CROWD]',this.state.error);return null;
  }).finally(()=>{this.running=null});
  return this.running;
 }

 async #tick(){
  const s=this.state,now=this.now();
  s.lastTickAt=now;
  await this.#intradayCheck(now);
  await this.#dailyCheck(now);
  this.#save();
  return this.status();
 }

 async #intradayCheck(now){
  const s=this.state,bar=weakBarOf(now);
  const restExpired=s.resting&&(!s.restUntil||now>=s.restUntil);
  const needIntraday=this.#hasAnyPosition()||restExpired||(s.lastRestBar!==bar&&now>=bar+90_000);
  if(!needIntraday)return;
  const [contracts,tickers]=await Promise.all([this.market.contracts(),this.market.tickers()]);
  this.#syncContractMults(contracts);
  const tickersBySym=new Map();
  for(const tk of tickers||[]){
   const sym=crowdSymbolOf(tk?.contract);if(!sym)continue;
   tickersBySym.set(sym,tk);
   const mk=pos(tk.mark_price)??pos(tk.last);if(mk)s.marks[sym]=mk;
  }
  // 1. BTC +2σ shock rest check on latest closed 4h bar
  let btcRest=null;
  try{
   const btcRows=await this.market.klines(CROWD_BTC,'4h',BTC_KL_LIMIT);
   btcRest=weakRestUntil(btcRows,bar);
   if(now>=bar+90_000)s.lastRestBar=bar;
  }catch{}
  if(btcRest&&btcRest>now){
   const wasResting=s.resting;
   s.resting=true;s.restUntil=Math.max(s.restUntil??0,btcRest);
   if(!wasResting||this.#hasAnyPosition()){
    const books=new Map();
    const syms=[...this.#allOpenSymbols(),CROWD_BTC];
    for(const sym of syms)try{const b=await this.market.book(sym);if(b)books.set(sym,b)}catch{}
    this.#flattenAll(books,tickersBySym,now,'BTC_REST');
    this.onChange();
   }
   return;
  }else if(s.resting&&(!s.restUntil||now>=s.restUntil)){
   // Rest-end rule (가): simply clear resting flag; sleeves DO NOT re-enter until their next scheduled 3-day check!
   s.resting=false;s.restUntil=null;
  }
  if(!this.#hasAnyPosition())return;

  const openSyms=[...this.#allOpenSymbols()];
  const klineCache=new Map(),fundCache=new Map();
  // Read restart-safe mark-price candles (or regular 4h candles) + funding history once per open symbol
  for(const sym of openSyms){
   try{
    const mk=this.market.markKlines?await this.market.markKlines(sym,'5m',120):await this.market.klines(sym,'4h',20);
    if(Array.isArray(mk)&&mk.length)klineCache.set(sym,mk);
   }catch{
    try{const kl=await this.market.klines(sym,'4h',20);if(Array.isArray(kl)&&kl.length)klineCache.set(sym,kl)}catch{}
   }
   try{const fr=await this.market.funding(sym,{limit:FUND_LIMIT});if(Array.isArray(fr))fundCache.set(sym,fr)}catch{}
  }
  try{const bfr=await this.market.funding(CROWD_BTC,{limit:FUND_LIMIT});if(Array.isArray(bfr))fundCache.set(CROWD_BTC,bfr)}catch{}

  const books=new Map();
  let btcNeedsBook=false,changed=false;

  const processBook=(target,isRandom)=>{
   for(const sl of target.sleeves){
    let closedAny=false;
    for(const p of [...sl.positions]){
     // Apply applied funding strictly AFTER openedAt (never entry bar!)
     const fRows=fundCache.get(p.symbol);
     if(fRows){
      let maxT=p.lastFundingAt;
      for(const r of fRows){
       if(r.t>p.lastFundingAt&&r.t>p.openedAt&&r.t<=now&&Number.isFinite(r.rate)){
        const markPx=s.marks[p.symbol]??p.entry;
        // Short receives positive funding rate!
        p.fundingUSD=r4((Number(p.fundingUSD)||0)+p.qty*markPx*r.rate);
        if(r.t>maxT)maxT=r.t;
       }
      }
      p.lastFundingAt=maxT;
     }
     // Check delisting (in_delisting === true or missing from contracts)
     const cObj=contracts instanceof Map?contracts.get(p.symbol):null;
     const delisting=!cObj||cObj.raw?.in_delisting===true||cObj.tradable===false;
     if(delisting){
      const px=s.marks[p.symbol]??p.entry;
      this.#closeShort(target,sl,p,px,now,'DELISTING',{isRandom});
      closedAny=true;changed=true;btcNeedsBook=true;
      continue;
     }
     // Check restart-safe +20% mark-price stop-loss
     const rows=klineCache.get(p.symbol)||[];
     let hitBar=null;
     for(const r of rows){
      if(r[0]>=p.openedAt&&r[0]>=p.lastMarkCheckAt-CROWD_BAR&&r[2]>=p.stopPrice){hitBar=r;break}
     }
     const liveMark=s.marks[p.symbol];
     if(hitBar||(liveMark&&liveMark>=p.stopPrice)){
      const exitPx=hitBar?Math.max(hitBar[1],p.stopPrice):liveMark;
      this.#closeShort(target,sl,p,exitPx,now,'STOP',{isRandom});
      closedAny=true;changed=true;btcNeedsBook=true;
     }else{
      p.lastMarkCheckAt=now;
     }
    }
    // Settle BTC long funding strictly after openedAt
    if(sl.btc){
     const bRows=fundCache.get(CROWD_BTC);
     if(bRows){
      let maxT=sl.btc.lastFundingAt;
      for(const r of bRows){
       if(r.t>sl.btc.lastFundingAt&&r.t>sl.btc.openedAt&&r.t<=now&&Number.isFinite(r.rate)){
        const bPx=s.marks[CROWD_BTC]??sl.btc.entry;
        // Long pays positive funding rate!
        sl.btc.fundingUSD=r4((Number(sl.btc.fundingUSD)||0)-sl.btc.qty*bPx*r.rate);
        if(r.t>maxT)maxT=r.t;
       }
      }
      sl.btc.lastFundingAt=maxT;
     }
     if(closedAny){
      if(btcNeedsBook&&!books.has(CROWD_BTC)){books.set(CROWD_BTC,null)}
      sl._needHedge=true;
     }
    }
   }
  };
  processBook(s.books.main,false);
  processBook(s.books.noW1,false);
  for(const r of s.randoms)processBook(r,true);

  if(btcNeedsBook){
   try{const b=await this.market.book(CROWD_BTC);if(b)books.set(CROWD_BTC,b)}catch{}
   const finishHedge=(target,isRandom)=>{
    for(const sl of target.sleeves){
     if(!sl._needHedge)continue;
     delete sl._needHedge;
     this.#syncBtcHedge(target,sl,books,tickersBySym,now,'HEDGE_STOP',{isRandom});
    }
   };
   finishHedge(s.books.main,false);
   finishHedge(s.books.noW1,false);
   for(const r of s.randoms)finishHedge(r,true);
  }
  s.lastIntradayAt=now;
  if(changed)this.onChange();
 }

 async #dailyCheck(now){
  const s=this.state,dayStart=crowdDayStart(now),dayKey=utcDay(dayStart),expectedDaySec=crowdExpectedRowSec(dayStart);
  const minOfDay=(now-dayStart)/60_000;
  // Already finalized today?
  const doneRec=s.days.find(d=>d.day===dayKey);
  if(doneRec){
   // If snapshot archival was interrupted by a restart, finish it quietly.
   if(s.today?.day===dayKey&&!s.today.snapshotDone){
    await this.#archiveFullSnapshot({dayKey,dayStart,expectedDaySec,dayRec:doneRec,pass2Raw:new Map(),books:new Map()}).catch(e=>this.log('[GATE_CROWD] archive',errCode(e)));
   }
   return;
  }
  // Before 00:10 UTC: wait.
  if(minOfDay<CROWD_RULES.firstCheckMin)return;

  // Past 00:40 UTC: finalize as SERVER_DOWN (never tried today) or API_STALE_SKIP (tried & failed).
  if(minOfDay>=CROWD_RULES.giveUpMin){
   const hadAttempt=s.today?.day===dayKey&&(s.today.attempts??0)>0;
   const status=hadAttempt?'API_STALE_SKIP':'SERVER_DOWN';
   const rec={
    day:dayKey,dayStart,status,attempts:hadAttempt?s.today.attempts:0,
    pass1At:hadAttempt?s.today.pass1At:null,pass2At:hadAttempt?s.today.pass2At:null,confirmedAt:null,latencyMs:null,
    verify:hadAttempt?s.today.lastVerify:{reason:status},snapshotFile:null,snapshotCoins:0,missingStatsCount:null,
    resting:s.resting,activePhase:crowdDayIndex(dayStart)%CROWD_RULES.phases,w1RuleHeld:[...s.w1RuleHeld],avgSlipVsOpenBps:null,
   };
   s.days.push(rec);
   s.today={day:dayKey,dayStart,status,snapshotDone:false};
   this.#recordDailyCurves(dayKey,dayStart);
   this.#save();
   // Still archive today's raw contract_stats snapshot so delisting history has no gap!
   await this.#archiveFullSnapshot({dayKey,dayStart,expectedDaySec,dayRec:rec,pass2Raw:new Map(),books:new Map()}).catch(e=>this.log('[GATE_CROWD] archive',errCode(e)));
   this.onChange();
   return;
  }

  // Respect 5-minute retry spacing within 00:10~00:40 UTC.
  if(s.today?.day===dayKey&&now<(s.today.nextRetryAt??0))return;

  // ---- Stage 1: Fast canary / top-150 two-pass confirmation (00:10 & 00:12 UTC) ----
  const [contracts,tickers]=await Promise.all([this.market.contracts(),this.market.tickers()]);
  this.#syncContractMults(contracts);
  const tickersBySym=new Map(),tickerList=[];
  for(const tk of tickers||[]){
   const sym=crowdSymbolOf(tk?.contract);if(!sym)continue;
   tickersBySym.set(sym,tk);
   const mk=pos(tk.mark_price)??pos(tk.last);if(mk)s.marks[sym]=mk;
   tickerList.push({sym,contract:tk.contract,vol:num(tk.volume_24h_settle)??num(tk.volume_24h_quote)??0});
  }
  const openSet=this.#allOpenSymbols();
  const validSyms=new Set([...contracts.values()].filter(c=>crowdCoin(c)&&c.symbol!==CROWD_BTC&&c.tradable!==false).map(c=>c.symbol));
  const stage1Syms=[...new Set([
   ...tickerList.filter(x=>validSyms.has(x.sym)).sort((a,b)=>b.vol-a.vol).slice(0,CROWD_RULES.canaryTopN).map(x=>x.sym),
   ...openSet,
  ])];

  // Read BTC & Stage-1 4h candles for weakFeatures, 00:00 UTC prevClose/barOpen, and BTC shock rest
  const btcRows=await this.market.klines(CROWD_BTC,'4h',BTC_KL_LIMIT);
  const btcRest=weakRestUntil(btcRows,dayStart);
  const btcFeat=weakFeatures(btcRows,dayStart);
  const closesBySymbol=new Map(),opensBySymbol=new Map(),weakFeats=[],featBySym=new Map();
  if(btcFeat)weakFeats.push({symbol:CROWD_BTC,...btcFeat});
  const btcBar=btcRows.find(r=>r[0]===dayStart);
  if(btcBar)opensBySymbol.set(CROWD_BTC,btcBar[1]);

  for(let i=0;i<stage1Syms.length;i+=8){
   const batch=stage1Syms.slice(i,i+8);
   await Promise.all(batch.map(async sym=>{
    try{
     const rows=await this.market.klines(sym,'4h',KL_LIMIT);
     const prev=rows.find(r=>r[0]===dayStart-CROWD_BAR),cur=rows.find(r=>r[0]===dayStart);
     if(prev?.[4]>0)closesBySymbol.set(sym,prev[4]);
     if(cur?.[1]>0)opensBySymbol.set(sym,cur[1]);
     const wf=weakFeatures(rows,dayStart);
     if(wf){const obj={symbol:sym,...wf};weakFeats.push(obj);featBySym.set(sym,obj)}
    }catch{}
   }));
  }

  // Pass 1 (00:10 UTC)
  const pass1At=this.now(),pass1=new Map();
  for(const sym of stage1Syms){
   try{pass1.set(sym,await this.market.contractStats(crowdContractOf(sym),{interval:'1d',limit:3}))}catch{}
  }
  // Wait 2 minutes before Pass 2 (00:12 UTC)
  if(this.confirmGapMs>0)await this.sleep(this.confirmGapMs);
  const pass2At=this.now(),pass2=new Map();
  for(const sym of stage1Syms){
   try{pass2.set(sym,await this.market.contractStats(crowdContractOf(sym),{interval:'1d',limit:3}))}catch{}
  }

  const verify=crowdVerifySnapshot({pass1,pass2,expectedDaySec,closesBySymbol});
  const attempts=(s.today?.day===dayKey?(s.today.attempts??0):0)+1;
  const verifySummary={
   reason:verify.reason,present:verify.present,matched:verify.matched,mismatched:verify.mismatched,
   matchRatio:verify.matchRatio,markChecked:verify.markChecked,medianMarkDiff:verify.medianMarkDiff,
   excludedMarkCount:verify.excludedMarkCoins.length,
  };

  if(!verify.ok){
   const nextNow=this.now();
   s.today={day:dayKey,dayStart,attempts,pass1At,pass2At,nextRetryAt:nextNow+this.retryStepMs,lastVerify:verifySummary,status:'RETRYING',snapshotDone:false};
   this.#save();
   // If we already crossed 00:40 UTC during the attempt, finalize immediately as API_STALE_SKIP.
   if((nextNow-dayStart)/60_000>=CROWD_RULES.giveUpMin){
    const rec={
     day:dayKey,dayStart,status:'API_STALE_SKIP',attempts,pass1At,pass2At,confirmedAt:null,latencyMs:null,
     verify:verifySummary,snapshotFile:null,snapshotCoins:0,missingStatsCount:stage1Syms.length-verify.present,
     resting:s.resting,activePhase:crowdDayIndex(dayStart)%CROWD_RULES.phases,w1RuleHeld:[...s.w1RuleHeld],avgSlipVsOpenBps:null,
    };
    s.days.push(rec);s.today.status='API_STALE_SKIP';this.#recordDailyCurves(dayKey,dayStart);this.#save();
    await this.#archiveFullSnapshot({dayKey,dayStart,expectedDaySec,dayRec:rec,pass2Raw:pass2,books:new Map()}).catch(e=>this.log('[GATE_CROWD] archive',errCode(e)));
    this.onChange();
   }
   return;
  }

  // ---- Verified! Execute deterministic virtual rebalance ----
  const confirmedAt=this.now(),activePhase=crowdDayIndex(dayStart)%CROWD_RULES.phases;
  this.#updateW1Rule(dayStart,weakFeats,btcRest);

  // Build eligible S1 candidate rows
  const candidates=[];
  for(const [sym,wf] of featBySym.entries()){
   const st=verify.rows.get(sym);if(!st)continue;
   candidates.push({symbol:sym,day:wf.day,atrPct:wf.atrPct,oiUSD:st.oiUSD,users:st.users,lsrAccount:st.lsrAccount,topSize:st.topSize,score:st.score});
  }

  // Fetch post-signal live order books for BTC + open positions + top S1/eligible candidates
  const books=new Map();
  const mainPreview=crowdPlan(candidates,new Set(),{now:confirmedAt});
  const bookSyms=[...new Set([CROWD_BTC,...openSet,...(mainPreview?.eligible??[]).slice(0,CROWD_RULES.top)])];
  for(const sym of bookSyms)try{const b=await this.market.book(sym);if(b)books.set(sym,b)}catch{}

  const slipsToday=[];
  if(btcRest&&btcRest>dayStart){
   s.resting=true;s.restUntil=btcRest;
   this.#flattenAll(books,tickersBySym,confirmedAt,'BTC_REST');
  }else{
   s.resting=false;s.restUntil=null;
   const sleeveCap=s.capitalUSD/CROWD_RULES.phases;

   const runBookSleeve=(book,excludeSet)=>{
    const sl=book.sleeves[activePhase];
    const held=new Set(sl.positions.map(p=>p.symbol));
    const plan=crowdPlan(candidates,held,{cooling:sl.cooling,now:confirmedAt,excludeSymbols:excludeSet});
    if(!plan)return {plan:null,targetCount:sl.positions.length};
    const slotNotional=sleeveCap*(1/CROWD_RULES.slots)*plan.size;
    const quarterNotional=s.capitalUSD*CROWD_RULES.quarterScale*(1/CROWD_RULES.slots)*plan.size;
    // Exit coins outside top-20 keep band at live ask
    for(const sym of plan.exits){
     const p=sl.positions.find(x=>x.symbol===sym);if(!p)continue;
     const q=this.#fillQuote(sym,'BUY',books,tickersBySym,p.notionalUSD);
     const openPx=opensBySymbol.get(sym);
     const exitSlipBps=openPx&&q?.best?Math.round((q.best-openPx)/openPx*1e4*100)/100:null;
     this.#closeShort(book,sl,p,q?.best??s.marks[sym]??p.entry,confirmedAt,'REBAL',{isRandom:false,exitSlipBps});
    }
    // Enter new shorts up to 10 slots at live bid
    for(const sym of plan.wants){
     if(sl.positions.length>=CROWD_RULES.slots)break;
     const q=this.#fillQuote(sym,'SELL',books,tickersBySym,quarterNotional);
     if(!q?.best)continue;
     const opened=this.#openShort(sl,sym,slotNotional,q,opensBySymbol.get(sym),confirmedAt,quarterNotional,{score:plan.scoreBySymbol.get(sym),rank:plan.rank.get(sym)});
     if(opened&&Number.isFinite(opened.slipVsOpenBps))slipsToday.push(opened.slipVsOpenBps);
    }
    this.#syncBtcHedge(book,sl,books,tickersBySym,confirmedAt,'HEDGE',{isRandom:false});
    sl.lastCheckDay=dayKey;
    return {plan,targetCount:sl.positions.length};
   };

   const mainRes=runBookSleeve(s.books.main,new Set());
   runBookSleeve(s.books.noW1,new Set(s.w1RuleHeld));

   // Rebalance 100 fixed-seed random short controls on the exact same eligible pool & target count!
   if(mainRes.plan){
    const slotNotional=sleeveCap*(1/CROWD_RULES.slots)*mainRes.plan.size;
    const quarterNotional=s.capitalUSD*CROWD_RULES.quarterScale*(1/CROWD_RULES.slots)*mainRes.plan.size;
    const dayIdx=crowdDayIndex(dayStart);
    for(const r of s.randoms){
     const sl=r.sleeves[activePhase];
     const held=new Set(sl.positions.map(p=>p.symbol));
     const rp=crowdRandomPlan({eligible:mainRes.plan.eligible,held,cooling:sl.cooling,now:confirmedAt,targetCount:mainRes.targetCount,seed:(r.seed+dayIdx*104729)>>>0});
     for(const sym of rp.exits){
      const p=sl.positions.find(x=>x.symbol===sym);if(!p)continue;
      const q=this.#fillQuote(sym,'BUY',books,tickersBySym,p.notionalUSD);
      this.#closeShort(r,sl,p,q?.best??s.marks[sym]??p.entry,confirmedAt,'REBAL',{isRandom:true});
     }
     for(const sym of rp.wants){
      if(sl.positions.length>=rp.targetCount)break;
      const q=this.#fillQuote(sym,'SELL',books,tickersBySym,quarterNotional);
      if(!q?.best)continue;
      this.#openShort(sl,sym,slotNotional,q,opensBySymbol.get(sym),confirmedAt,quarterNotional);
     }
     this.#syncBtcHedge(r,sl,books,tickersBySym,confirmedAt,'HEDGE',{isRandom:true});
     sl.lastCheckDay=dayKey;
    }
   }
  }

  const avgSlip=slipsToday.length?Math.round(slipsToday.reduce((a,b)=>a+b,0)/slipsToday.length*100)/100:null;
  const rec={
   day:dayKey,dayStart,status:'OK',attempts,pass1At,pass2At,confirmedAt,latencyMs:confirmedAt-dayStart,
   verify:verifySummary,snapshotFile:null,snapshotCoins:0,missingStatsCount:stage1Syms.length-verify.present,
   resting:s.resting,activePhase,w1RuleHeld:[...s.w1RuleHeld],avgSlipVsOpenBps:avgSlip,
  };
  s.days.push(rec);
  s.today={day:dayKey,dayStart,attempts,pass1At,pass2At,confirmedAt,status:'OK',snapshotDone:false};
  s.error=null;
  this.#recordDailyCurves(dayKey,dayStart);
  this.#save();
  this.onChange();

  // ---- Stage 2: Archive ALL contracts' unmodified raw contract_stats + metadata into daily .json.gz ----
  await this.#archiveFullSnapshot({dayKey,dayStart,expectedDaySec,dayRec:rec,pass2Raw:pass2,books,contracts,tickers}).catch(e=>this.log('[GATE_CROWD] archive',errCode(e)));
 }

 /** Stage 2: Archive full-universe raw Gate snapshots into separate gzipped daily file (eliminates future delisting bias). */
 async #archiveFullSnapshot({dayKey,dayStart,expectedDaySec,dayRec,pass2Raw,books,contracts=null,tickers=null}){
  if(!this.snapDir)return;
  const cMap=contracts??await this.market.contracts();
  const tList=tickers??await this.market.tickers();
  const allStats={};
  for(const [sym,raw] of pass2Raw.entries())allStats[crowdContractOf(sym)]=raw;
  const allContracts=[];
  for(const c of cMap.values()){
   const name=c.raw?.name??crowdContractOf(c.symbol);
   allContracts.push({
    name,symbol:c.symbol,tradable:c.tradable===true,tradfi:c.tradfi===true,
    in_delisting:c.raw?.in_delisting===true,status:c.raw?.status??null,
    create_time:num(c.raw?.create_time),quanto_multiplier:c.contractSizeBase??null,
    order_size_min:c.minContracts??null,
   });
   if(!Object.hasOwn(allStats,name)){
    try{allStats[name]=await this.market.contractStats(name,{interval:'1d',limit:3})}
    catch(e){allStats[name]={error:errCode(e)}}
   }
  }
  const rawBooks={};
  for(const [sym,b] of books.entries()){
   if(!b)continue;
   const bids=b.levels?.bids??b.bids,asks=b.levels?.asks??b.asks;
   rawBooks[crowdContractOf(sym)]={
    bid:pos(b.bid),ask:pos(b.ask),sizeUnit:b.levels?.sizeUnit??null,
    bids:Array.isArray(bids)?bids.slice(0,10):undefined,
    asks:Array.isArray(asks)?asks.slice(0,10):undefined,
   };
  }
  const fileName=`${dayKey}.json.gz`,fullPath=path.join(this.snapDir,fileName);
  writeGzipAtomic(fullPath,{
   v:1,day:dayKey,dayStart,expectedDaySec,capturedAt:this.now(),
   status:dayRec.status,pass1At:dayRec.pass1At,pass2At:dayRec.pass2At,confirmedAt:dayRec.confirmedAt,
   verify:dayRec.verify,w1RuleHeld:dayRec.w1RuleHeld,
   contracts:allContracts,
   tickers:(tList||[]).map(t=>({
    contract:t.contract,mark_price:t.mark_price,last:t.last,funding_rate:t.funding_rate,
    volume_24h_settle:t.volume_24h_settle,highest_bid:t.highest_bid,lowest_ask:t.lowest_ask,
   })),
   contractStats:allStats,
   books:rawBooks,
  });
  dayRec.snapshotFile=fileName;
  dayRec.snapshotCoins=Object.keys(allStats).length;
  if(this.state.today?.day===dayKey)this.state.today.snapshotDone=true;
  this.#save();
 }

 #openUnrealized(target){
  const marks=this.state.marks;
  let u=0;
  for(const sl of target.sleeves){
   for(const p of sl.positions){
    const mk=marks[p.symbol]??p.entry;
    u+=(p.entry-mk)*p.qty-p.feeIn+(Number(p.fundingUSD)||0);
   }
   if(sl.btc){
    const bmk=marks[CROWD_BTC]??sl.btc.entry;
    u+=(bmk-sl.btc.entry)*sl.btc.qty-sl.btc.feeIn+(Number(sl.btc.fundingUSD)||0);
   }
  }
  return r4(u);
 }

 #recordDailyCurves(dayKey,dayStart){
  for(const key of ['main','noW1']){
   const b=this.state.books[key];
   const openUSD=this.#openUnrealized(b);
   const st=crowdStats(b.closed,this.state.capitalUSD,{openUSD});
   b.dailyCurve.push({day:dayKey,t:dayStart,netUSD:st.netUSD,openUSD,totalUSD:st.totalUSD});
  }
 }

 status({recent=50}={}){
  const s=this.state,marks=s.marks;
  const openList=book=>{
   const rows=[];
   for(const sl of book.sleeves){
    for(const p of sl.positions){
     const mk=marks[p.symbol]??p.entry;
     const net=r4((p.entry-mk)*p.qty-p.feeIn+(Number(p.fundingUSD)||0));
     rows.push({phase:sl.phase,symbol:p.symbol,direction:'SHORT',entry:p.entry,mark:mk,stopPrice:p.stopPrice,
      notionalUSD:p.notionalUSD,openedAt:p.openedAt,slipVsOpenBps:p.slipVsOpenBps,fundingUSD:r4(p.fundingUSD),unrealizedUSD:net});
    }
   }
   return rows.sort((a,b)=>a.phase-b.phase||b.openedAt-a.openedAt);
  };
  const btcOpen=book=>book.sleeves.reduce((a,sl)=>a+(sl.btc?sl.btc.qty*(marks[CROWD_BTC]??sl.btc.entry):0),0);
  const mainOpen=this.#openUnrealized(s.books.main),noW1Open=this.#openUnrealized(s.books.noW1);
  const mainStats=crowdStats(s.books.main.closed,s.capitalUSD,{openUSD:mainOpen,dailyCurve:s.books.main.dailyCurve});
  const noW1Stats=crowdStats(s.books.noW1.closed,s.capitalUSD,{openUSD:noW1Open,dailyCurve:s.books.noW1.dailyCurve});

  // 100 fixed-seed random short control distribution
  const randTotals=s.randoms.map(r=>r4(r.realizedUSD+this.#openUnrealized(r))).sort((a,b)=>a-b);
  const pctile=(arr,q)=>arr.length?arr[Math.min(arr.length-1,Math.max(0,Math.floor((arr.length-1)*q)))]:null;
  const randomSummary={
   trials:s.randoms.length,seed:s.seed,
   medianUSD:medianOf(randTotals),p05USD:pctile(randTotals,0.05),p95USD:pctile(randTotals,0.95),
   mainBeatPct:randTotals.length?Math.round(100*randTotals.filter(x=>mainStats.totalUSD>x).length/randTotals.length):null,
   noW1BeatPct:randTotals.length?Math.round(100*randTotals.filter(x=>noW1Stats.totalUSD>x).length/randTotals.length):null,
  };

  const dayCounts={ok:0,apiStaleSkip:0,serverDown:0,snapshots:0};
  const latencies=[];
  for(const d of s.days){
   if(d.status==='OK'){dayCounts.ok++;if(Number.isFinite(d.latencyMs))latencies.push(d.latencyMs)}
   else if(d.status==='API_STALE_SKIP')dayCounts.apiStaleSkip++;
   else if(d.status==='SERVER_DOWN')dayCounts.serverDown++;
   if(d.snapshotFile)dayCounts.snapshots++;
  }
  const elapsedDays=Math.max(0,Math.floor((this.now()-s.startedAt)/CROWD_DAY));
  const nextCheckAt=(()=>{
   const d0=crowdDayStart(this.now()),t0=d0+CROWD_RULES.firstCheckMin*60_000;
   const doneToday=s.days.some(d=>d.day===utcDay(d0));
   return doneToday||this.now()>=d0+CROWD_RULES.giveUpMin*60_000?t0+CROWD_DAY:t0;
  })();

  return {
   ok:true,paperOnly:true,startedAt:s.startedAt,capitalUSD:s.capitalUSD,
   rules:CROWD_RULES,
   review:{weeks:s.reviewWeeks,elapsedDays,targetDays:s.reviewWeeks*7,purpose:'지연·누락·체결가 확인용 (수익성 합격 판정 금지)'},
   resting:s.resting,restUntil:s.restUntil,nextCheckAt,lastTickAt:s.lastTickAt,error:s.error,
   w1RuleHeld:s.w1RuleHeld,
   dayCounts,medianLatencyMs:medianOf(latencies),
   main:{stats:mainStats,btcUSD:r4(btcOpen(s.books.main)),open:openList(s.books.main),
    sleeves:s.books.main.sleeves.map(sl=>({phase:sl.phase,open:sl.positions.length,lastCheckDay:sl.lastCheckDay})),
    closed:s.books.main.closed.slice(-recent).reverse()},
   noW1:{stats:noW1Stats,btcUSD:r4(btcOpen(s.books.noW1)),open:openList(s.books.noW1),
    sleeves:s.books.noW1.sleeves.map(sl=>({phase:sl.phase,open:sl.positions.length,lastCheckDay:sl.lastCheckDay})),
    closed:s.books.noW1.closed.slice(-recent).reverse()},
   randomControl:randomSummary,
   days:s.days.slice(-30).reverse(),
  };
 }
}
