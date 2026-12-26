// 고래-개미 포지션 괴리 숏 + BTC 롱 (S1 기록용 가상 장부 · Neon & Claude 합의, 2026-12-26):
// Pure rules module — no network, no file I/O, no orders.
//
// Once a day after 00:10 UTC (two-pass confirmation at 00:10 / 00:12 UTC, median mark diff <= 0.3% across coins,
// retry every 5 min until 00:40 UTC), three independent phase sleeves (+0/+1/+2 days, 1/3 capital each) take turns
// rebalancing every 3 days on the finished previous-day contract_stats row (`log(top_lsr_size / lsr_account)`).
// After a BTC 4H +2σ shock rest (48h), rule (가) applies: each sleeve waits until its next scheduled 3-day check.
// Tracks S1_Main, S1_NoW1 (excluding pure gate_weak.mjs rule holdings), and 100 fixed-seed random short controls.
import {WEAK_BAR,WEAK_BTC,weakCoin} from './gate_weak.mjs';

export const CROWD_BAR=WEAK_BAR,CROWD_DAY=86_400_000,CROWD_BTC=WEAK_BTC;
/** Fixed rules agreed by Neon & Claude (2026-12-26). Do not alter mid-trial. */
export const CROWD_RULES=Object.freeze({
 top:100,minDayUSD:2e6,minOiUSD:2e5,minUsers:50,
 slots:10,keep:20,fill:30,minCoins:25,
 rebalDays:3,phases:3,restRule:'WAIT_NEXT_CHECK',
 stopPct:20,coolBars:6,restBars:12,hedgeBandPct:5,
 refAtr:.025,sizeMin:.4,sizeMax:1.5,takerFee:.0005,
 checkHour:0,firstCheckMin:10,confirmGapMin:2,retryStepMin:5,giveUpMin:40,
 markMedianMaxDiff:.003,markCoinMaxDiff:.01,minVerifyCoins:30,minPassMatchRatio:.95,
 canaryTopN:150,quarterScale:.25,
 randomTrials:100,randomSeed:20261226,reviewWeeks:8,
});

const num=v=>v===null||v===undefined||String(v).trim()===''||!Number.isFinite(Number(v))?null:Number(v);
const pos=v=>{const x=num(v);return x!==null&&x>0?x:null};
export const crowdDayStart=t=>Math.floor(t/CROWD_DAY)*CROWD_DAY;
export const crowdDayIndex=dayStart=>Math.floor(dayStart/CROWD_DAY);
/** The finished daily row timestamp (UTC seconds) expected after dayStart (00:00 UTC). */
export const crowdExpectedRowSec=dayStart=>Math.floor((dayStart-CROWD_DAY)/1000);
/** Gate USDT contract name -> normalized symbol (BTC_USDT -> BTCUSDT). */
export const crowdSymbolOf=contract=>String(contract||'').replace(/_USDT$/,'USDT');
export const crowdContractOf=symbol=>String(symbol||'').replace(/USDT$/,'_USDT');
export const crowdCoin=weakCoin;

/** Lower score = retail crowded long while top-trader size is short (short candidate). */
export function crowdScore({topSize,lsrAccount}={}){
 const a=pos(topSize),b=pos(lsrAccount);
 return a&&b?Math.log(a/b):null;
}

/** Parse one raw Gate /futures/usdt/contract_stats row without rounding away source values. */
export function crowdParseStatRow(raw){
 if(!raw||typeof raw!=='object')return null;
 const time=num(raw.time);
 if(!(time>0))return null;
 const lsrAccount=pos(raw.lsr_account),topSize=pos(raw.top_lsr_size);
 const lu=num(raw.long_users),su=num(raw.short_users);
 const users=lu!==null&&su!==null?lu+su:null;
 return {
  time,
  oiUSD:num(raw.open_interest_usd),
  longLiqUSD:num(raw.long_liq_usd),
  shortLiqUSD:num(raw.short_liq_usd),
  lsrAccount,
  lsrTaker:pos(raw.lsr_taker),
  topAccount:pos(raw.top_lsr_account),
  topSize,
  users,
  mark:pos(raw.mark_price),
  fundingRate:num(raw.last_funding_rate),
  score:crowdScore({topSize,lsrAccount}),
 };
}

/** Pick strictly the finished daily row (time === expectedDaySec), never the in-progress row. */
export function crowdFindDayRow(rawList,expectedDaySec){
 if(!Array.isArray(rawList))return null;
 for(const r of rawList)if(Number(r?.time)===expectedDaySec)return crowdParseStatRow(r);
 return null;
}

const sameNum=(a,b)=>a===b||(a!==null&&b!==null&&Math.abs(a-b)<=Math.max(1e-9,Math.abs(a)*1e-9));
/** Whether two reads (00:10 and 00:12 UTC) of the same finished daily row agree. */
export function crowdRowsMatch(a,b){
 if(!a||!b||a.time!==b.time)return false;
 return sameNum(a.oiUSD,b.oiUSD)&&sameNum(a.lsrAccount,b.lsrAccount)&&sameNum(a.topSize,b.topSize)&&sameNum(a.users,b.users)&&sameNum(a.mark,b.mark);
}

export function medianOf(values){
 const a=values.filter(v=>Number.isFinite(v)).sort((x,y)=>x-y);
 if(!a.length)return null;
 return a.length%2?a[(a.length-1)/2]:(a[a.length/2-1]+a[a.length/2])/2;
}

/**
 * Verify two-pass (00:10 & 00:12 UTC) contract_stats snapshots against 00:00 UTC closed candle prices.
 * - Rejects if fewer than minVerifyCoins coins have the expected finished row.
 * - Rejects if pass1 and pass2 disagree on finalized row values (stale/flip-flopping values).
 * - Rejects if cross-sectional median |mark / prevClose - 1| exceeds 0.3% (catches stale day-old rows with 0% false pass).
 * - Excludes individual coins whose |mark / prevClose - 1| > 1.0% from that day's candidate pool.
 */
export function crowdVerifySnapshot({pass1,pass2,expectedDaySec,closesBySymbol,rules=CROWD_RULES}){
 const keys=new Set([...(pass1?.keys?.()??[]),...(pass2?.keys?.()??[])]);
 const rows=new Map(),diffs=[],excludedMarkCoins=[];
 let present=0,matched=0,mismatched=0;
 for(const sym of keys){
  const r1=crowdFindDayRow(pass1?.get(sym),expectedDaySec),r2=crowdFindDayRow(pass2?.get(sym),expectedDaySec);
  if(!r1&&!r2)continue;
  present++;
  if(!r1||!r2||!crowdRowsMatch(r1,r2)){mismatched++;continue}
  matched++;
  const close=pos(closesBySymbol?.get?.(sym));
  if(r2.mark&&close){
   const d=Math.abs(r2.mark/close-1);
   diffs.push(d);
   if(d>rules.markCoinMaxDiff){excludedMarkCoins.push({symbol:sym,diff:Math.round(d*1e5)/1e5,mark:r2.mark,close});continue}
  }
  rows.set(sym,r2);
 }
 const medianMarkDiff=medianOf(diffs);
 const matchRatio=present>0?matched/present:0;
 let ok=true,reason='OK';
 if(present<rules.minVerifyCoins){ok=false;reason='TOO_FEW_ROWS'}
 else if(mismatched>0||matchRatio<rules.minPassMatchRatio){ok=false;reason='PASS_MISMATCH'}
 else if(diffs.length<rules.minVerifyCoins||medianMarkDiff===null){ok=false;reason='TOO_FEW_MARKS'}
 else if(medianMarkDiff>rules.markMedianMaxDiff){ok=false;reason='MARK_MEDIAN_STALE'}
 return {ok,reason,expectedDaySec,present,matched,mismatched,matchRatio:Math.round(matchRatio*1e4)/1e4,
  markChecked:diffs.length,medianMarkDiff:medianMarkDiff===null?null:Math.round(medianMarkDiff*1e6)/1e6,
  excludedMarkCoins,rows};
}

/**
 * Estimate directional execution price from a Gate order book.
 * side: 'SELL' (alt short entry / BTC long exit -> hits bids) | 'BUY' (alt short exit / BTC long entry -> hits asks).
 * Supports both full depth books ({bids:[[px,qty]], asks:[[px,qty]]}) and top-of-book ({bid, ask}).
 */
export function crowdBookPrice(book,side,targetUSD=0,{sizeMultiplier=1}={}){
 if(!book)return null;
 const isSell=side==='SELL';
 const srcBids=book.levels?.bids??book.bids,srcAsks=book.levels?.asks??book.asks;
 const rawLevels=isSell?srcBids:srcAsks;
 const mult=pos(sizeMultiplier)??1;
 const levels=Array.isArray(rawLevels)?rawLevels.map(l=>Array.isArray(l)?[pos(l[0]),pos(l[1])]:[pos(l?.p??l?.price),pos(l?.s??l?.size)]).filter(([p,q])=>p&&q):[];
 const bestBid=pos(book.bid)??(Array.isArray(srcBids)&&pos(srcBids[0]?.[0]??srcBids[0]?.p));
 const bestAsk=pos(book.ask)??(Array.isArray(srcAsks)&&pos(srcAsks[0]?.[0]??srcAsks[0]?.p));
 const best=isSell?bestBid:bestAsk;
 if(!best)return null;
 const spreadBps=bestBid&&bestAsk&&bestAsk>=bestBid?(bestAsk-bestBid)/((bestAsk+bestBid)/2)*1e4:null;
 let vwap=best,depthUSD=0;
 if(levels.length){
  let rem=targetUSD>0?targetUSD:0,spent=0,qty=0;
  for(const [p,q] of levels){
   const lvUSD=p*q*mult;
   depthUSD+=lvUSD;
   if(rem>0){
    const takeUSD=Math.min(rem,lvUSD);
    spent+=takeUSD;qty+=takeUSD/p;rem-=takeUSD;
   }
  }
  if(targetUSD>0&&qty>0){
   if(rem>1e-6){const worst=levels[levels.length-1][0];spent+=rem;qty+=rem/worst}
   vwap=spent/qty;
  }
 }
 return {best,vwap,spreadBps:spreadBps===null?null:Math.round(spreadBps*100)/100,depthUSD:Math.round(depthUSD*100)/100};
}

/**
 * Daily S1 ranking & rebalance plan for one phase sleeve.
 * candidates: [{symbol, day, atrPct, oiUSD, users, lsrAccount, topSize, score}]
 */
export function crowdPlan(candidates,held=new Set(),{cooling={},now=0,excludeSymbols=new Set(),rules=CROWD_RULES}={}){
 const base=(candidates||[]).filter(c=>c&&c.symbol&&c.symbol!==CROWD_BTC&&c.day>=rules.minDayUSD&&c.atrPct>0);
 const top=base.sort((a,b)=>b.day-a.day||(a.symbol<b.symbol?-1:1)).slice(0,rules.top);
 const list=top.filter(c=>c.oiUSD>rules.minOiUSD&&c.users>=rules.minUsers&&c.lsrAccount>0&&c.topSize>0&&Number.isFinite(c.score))
  .sort((a,b)=>a.score-b.score||(a.symbol<b.symbol?-1:1));
 if(list.length<rules.minCoins)return null;
 const mid=medianOf(top.map(c=>c.atrPct));
 if(!(mid>0))return null;
 const size=Math.min(rules.sizeMax,Math.max(rules.sizeMin,rules.refAtr/mid));
 const rank=new Map(list.map((c,i)=>[c.symbol,i]));
 const scoreBySymbol=new Map(list.map(c=>[c.symbol,c.score]));
 const exits=[...held].filter(s=>!(rank.get(s)<rules.keep));
 const wants=list.slice(0,rules.fill).map(c=>c.symbol).filter(s=>!held.has(s)&&!(cooling[s]>now)&&!excludeSymbols.has(s));
 return {coins:top.length,eligibleCount:list.length,medianAtrPct:mid,size,rank,scoreBySymbol,eligible:list.map(c=>c.symbol),exits,wants};
}

/** Deterministic Mulberry32 PRNG for reproducible 100-trial random short control. */
export function crowdMulberry32(seed){
 let a=seed>>>0;
 return ()=>{
  a=(a+0x6D2B79F5)>>>0;
  let t=Math.imul(a^(a>>>15),1|a);
  t=(t+Math.imul(t^(t>>>7),61|t))^t;
  return ((t^(t>>>14))>>>0)/4294967296;
 };
}

/** Deterministic daily rebalance step for one fixed-seed random short control trial. */
export function crowdRandomPlan({eligible,held=new Set(),cooling={},now=0,targetCount=CROWD_RULES.slots,keep=CROWD_RULES.keep,fill=CROWD_RULES.fill,seed=1}){
 const rng=crowdMulberry32(seed);
 const ranked=eligible.map(symbol=>({symbol,r:rng()})).sort((a,b)=>a.r-b.r||(a.symbol<b.symbol?-1:1));
 const rank=new Map(ranked.map((x,i)=>[x.symbol,i]));
 const exits=[...held].filter(s=>!(rank.get(s)<keep));
 const cap=Math.max(0,Math.min(CROWD_RULES.slots,targetCount));
 const wants=ranked.slice(0,fill).map(x=>x.symbol).filter(s=>!held.has(s)&&!(cooling[s]>now));
 return {exits,wants,targetCount:cap};
}

const r4=v=>Math.round(Number(v||0)*1e4)/1e4;
/** Compute ledger performance & execution quality statistics for one S1 book. */
export function crowdStats(trades,capitalUSD,{openUSD=0,dailyCurve=[]}={}){
 let shortNet=0,btcNet=0,fees=0,altFund=0,btcFund=0,wins=0,gain=0,loss=0,stops=0,delistings=0,shortTrades=0;
 const slips=[];
 for(const t of trades||[]){
  const net=Number(t.netUSD)||0;
  fees+=Number(t.feesUSD)||0;
  if(t.direction==='SHORT'){
   shortTrades++;shortNet+=net;altFund+=Number(t.fundingUSD)||0;
   if(net>0){wins++;gain+=net}else loss-=net;
   if(t.reason==='STOP')stops++;
   if(t.reason==='DELISTING')delistings++;
   if(Number.isFinite(t.slipVsOpenBps))slips.push(t.slipVsOpenBps);
  }else{
   btcNet+=net;btcFund+=Number(t.fundingUSD)||0;
  }
 }
 const netUSD=r4(shortNet+btcNet),totalUSD=r4(netUSD+(Number(openUSD)||0));
 let peak=0,mdd=0;
 for(const pt of dailyCurve||[]){
  const eq=Number(pt.totalUSD);if(!Number.isFinite(eq))continue;
  if(eq>peak)peak=eq;
  if(peak-eq>mdd)mdd=peak-eq;
 }
 return {
  trades:shortTrades,wins,winPct:shortTrades?100*wins/shortTrades:null,stops,delistings,
  shortNetUSD:r4(shortNet),btcNetUSD:r4(btcNet),netUSD,netPct:capitalUSD>0?100*netUSD/capitalUSD:null,
  openUSD:r4(openUSD),totalUSD,totalPct:capitalUSD>0?100*totalUSD/capitalUSD:null,
  feesUSD:r4(fees),altFundingUSD:r4(altFund),btcFundingUSD:r4(btcFund),fundingUSD:r4(altFund+btcFund),
  profitFactor:loss>0?gain/loss:null,maxDrawdownUSD:r4(mdd),
  avgSlipVsOpenBps:slips.length?Math.round(slips.reduce((a,b)=>a+b,0)/slips.length*100)/100:null,
 };
}
