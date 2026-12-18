// Independent Read-Only Gate.io Universe Shadow Runner (A / C50 / D).
// Strictly isolated from live order execution and existing paper account:
//  - Accepts ONLY read-only public market data hooks (contracts, tickers, klines, book).
//  - NEVER receives any trade client, adapter, API key, or order/cancel function.
//  - Compares A (top 120 + watchlist), C50 (1~120 + watchlist + 121~200 >= $500k 24h vol),
//    and D (top 200 unfiltered + watchlist) simultaneously using one common paper strategy
//    ([4,2,4,6], 6h/3h via ladderHoldDeadline, -60%/-75%, short 0.5x, spacing min 3%, partial 20%, trail 0.3%, 10% day stop).
import fs from 'node:fs';
import path from 'node:path';
import {atomicWriteStore,readStore} from './persistence.mjs';
import {roundDecimalToStep} from './decimal_grid.mjs';
import {planScalpOrder,scalpAdaptiveLeverage,scalpScoreTierMultiplier,scalpSessionMultiplier,scalpLadderSizeMult} from './scalp_executor.mjs';
import {normalizeGateContract,MAX_BOOK_AGE_MS} from './venue_market_data.mjs';
import {detectScalpReversal,scoreScalpSetup,fourHourTrend} from './scalp_reversal.mjs';
import {ladderTpPrice,ladderHoldDeadline,atrPct,ladderSpacing,planLadder,shouldDelayLadderAdd} from './scalp_ladder.mjs';

export const GATE_UNIVERSE_SHADOW_FILE='gate-universe-shadow-v3.json';
export const SHADOW_VERSION=3;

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
 maxOpenWhenAdding:2,maxSameSide:3,
 symbolLossCooldownMin:120,symbolDailyMaxLosses:2,
 blockBShort:true,ladderCapShare:0.8,ladderSpacingAtrMult:1.1,
 riskPct:1,maxDriftPct:.4,maxDriftAtr:1,stopKeepPct:65,stopLossEnabled:false,
 sessionEuMult:1,
 takerRate:0.00075,
 makerRate:0.0002,
 scanMaxSymbols:45,
 activeRange:0.00875, // (2.5 / 100) * 0.35 matching scalp_executor.#byRecentMove
});

/** Estimate spread (bps), orderbook depth within 25bp (USD), and true VWAP slippage (bps & USD) from a public book snapshot.
 * Supports both venue_market_data.normalizeBook() ({ok, bid, ask, mid, levels:{bids,asks,sizeUnit}}) and raw arrays.
 * Matches bot spread formula: (ask1 - bid1) / mid * 10,000. Rejects ok===false, stale, crossed, or missing quotes. */
export function estimateOrderbookCost(book,side,notionalUSD,{contractSizeBase=1,quantity=null,now=null}={}){
 // Revalidate at the moment of the simulated fill, including time spent waiting for other symbols.
 const stamp=pos(book?.sourceTime);
 const stale=now!=null&&((book?.venue==='GATEIO'&&!stamp)||(stamp&&(now-stamp>MAX_BOOK_AGE_MS||stamp-now>2000)));
 if(!book||book.ok===false||stale){
  return {ok:false,missing:!book,reason:stale?'BOOK_STALE':book?.reasons?.[0]||(!book?'BOOK_MISSING':'BOOK_INVALID'),mid:null,bid1:null,ask1:null,spreadBps:null,depth25bpUSD:0,depthObservedLimited:false,depthShortfall:true,estSlipBps:null,estSlipUSD:0};
 }
 const nUSD=Math.max(0,Number(notionalUSD)||0);
 const mult=(book.levels?.sizeUnit??book.sizeUnit)==='CONTRACT'?pos(contractSizeBase):1;
 if(!mult)return {ok:false,reason:'CONTRACT_SIZE_UNKNOWN'};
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
  if(quantity>0){
   const take=Math.max(0,Math.min(quantity-filledQtyBase,qtyBase));
   filledQtyBase+=take;
   filledUSD+=take*px;
  }else if(nUSD>0&&filledUSD<nUSD){
   const takeUSD=Math.min(nUSD-filledUSD,lvUSD);
   filledQtyBase+=takeUSD/px;
   filledUSD+=takeUSD;
  }
 }
 const depthShortfall=quantity>0?filledQtyBase<quantity*(1-1e-10):filledUSD<nUSD*(1-1e-10);
 const vwap=!depthShortfall&&filledQtyBase>0?filledUSD/filledQtyBase:null;
 const impact=vwap==null?null:Math.max(0,isBuy?vwap-mid:mid-vwap);
 return {ok:true,missing:false,reason:null,mid,bid1,ask1,spreadBps,depth25bpUSD:r2(depth25bpUSD),
  depthObservedLimited:levels.length<=5,depthShortfall,vwap,
  estSlipBps:impact==null?null:r4(impact/mid*10000),estSlipUSD:impact==null?0:r4(impact*filledQtyBase)};
}

// Explicit allowlist. No live balance, private clients, session state or account files enter a paper book.
export function shadowRules(c={}){
 const selected={};
 for(const key of ['minScore','maxMarginPct','maxTotalMarginPct','maxOpen','maxOpenWhenAdding','maxSameSide',
  'symbolLossCooldownMin','symbolDailyMaxLosses','dailyRealizedLossPct','riskPct','stopLossEnabled','maxDriftPct','maxDriftAtr',
  'driftMovePct','stopKeepPct','autoShiftTargets','leverage','adaptiveLeverage','scoreTiers','scoreTierSizing','scoreTierMults',
  'sessionWeighting','sessionEuMult','sessionUsMult','ladderCapShare','ladderSpacingAtrMult','blockBShort','shortMinMovePct',
  'euShortMinScore','scanMaxSymbols','ladderDelayAdverse','ladderDelayMinStep','zoneMinMovePct','zoneSignals','scoreUnifiedMove']){
  if(c[key]!=null)selected[key]=c[key];
 }
 const steps=c.ladderSteps??SHADOW_LIVE_RULES.steps;
 const minMove=c.zoneSignals&&c.scoreUnifiedMove!==false?Math.min(c.settings?.minMovePct??3.5,c.zoneMinMovePct??2.5):c.settings?.minMovePct;
 return {...SHADOW_LIVE_RULES,...selected,steps,totalUnits:steps.reduce((s,n)=>s+n,0),
  detectSettings:{...c.settings,...(minMove>0?{minMovePct:minMove}:{})},
  activeRange:(minMove??2.5)/100*.35,
  shortSizeMult:c.ladderShortSizeMult??.5,spacingMinPct:c.ladderSpacingMinPct??3,tpNetPct:c.ladderTpNetPct??.8,
  partialPct:c.ladderPartialPct??20,trailPct:c.ladderTrailPct??.3,runnerMaxHoldMin:c.ladderRunnerMaxHoldMin??120,
  maxHoldMin:c.ladderMaxHoldMin??360,fullStepMaxHoldMin:c.ladderFullStepMaxHoldMin??180,
  emergencyStopRoePct:c.emergencyStopRoePct??75,fullStepFinalLineRoePct:c.ladderFullStepFinalLineRoePct??60,
  maxSpreadBps:(c.maxSpreadPct??.25)*100};
}

const lot=(qty,step)=>step?Number(roundDecimalToStep(qty*(1+1e-10),step,'DOWN')):qty;
const openNet=p=>p.unrealizedUSD+(p.partialNetUSD||0)-(p.entryAndAddFeeUSD??(p.feeUSD||0)-(p.partialFeeUSD||0));
const equity=b=>b.capitalUSD+b.realizedUSD+b.open.reduce((s,p)=>s+openNet(p),0);
function markEquity(b){
 const eq=equity(b);
 b.intradayPeakEqUSD=Math.max(b.intradayPeakEqUSD,eq);
 b.intradayMddPct=Math.min(b.intradayMddPct,r2(r2(eq-b.intradayPeakEqUSD)/b.intradayPeakEqUSD*100));
}
function dayRow(b,at){
 const key=kstDay(at);
 return b.byDay[key]??={netUSD:0,trades:0,wins:0,feesUSD:0,estSlipUSD:0,worstUnrealUSD:0};
}
function cashFlow(b,at,net,fee,slip,limit){
 const d=dayRow(b,at);
 d.netUSD=r4(d.netUSD+net);
 d.feesUSD=r4(d.feesUSD+fee);
 d.estSlipUSD=r4(d.estSlipUSD+slip);
 b.worstDayPct=Math.min(b.worstDayPct,r2(d.netUSD/b.capitalUSD*100));
 if(limit>0&&d.netUSD<=-b.capitalUSD*limit/100)b.dayStop={day:kstDay(at),lossUSD:r2(-d.netUSD)};
}
function onCooldown(b,symbol,at,rules){
 const l=b.losses[symbol],today=kstDay(at);
 if(l)return at-l.at<rules.symbolLossCooldownMin*60000||
  (rules.symbolDailyMaxLosses>0&&l.day===today&&l.count>=rules.symbolDailyMaxLosses);
 // Also handles a ledger imported from an earlier test fixture without an index.
 const recent=b.closed.filter(t=>t.symbol===symbol&&t.netUSD<0);
 return recent.some(t=>at-t.closedAt<rules.symbolLossCooldownMin*60000)||
  (rules.symbolDailyMaxLosses>0&&recent.filter(t=>kstDay(t.closedAt)===today).length>=rules.symbolDailyMaxLosses);
}

/** Build causal pre-merge 24h volume ranking from Gate.io public contracts & tickers, then apply A / C50 / D rules. */
export function buildShadowUniverses(rawContracts,rawTickers,{watchlist=['AKEUSDT','EVAAUSDT']}={}){
 const watchSet=new Set((watchlist||[]).map(s=>String(s||'').toUpperCase()));
 const cmap=new Map();
 for(const raw of Array.isArray(rawContracts)?rawContracts:[]){
  const c=normalizeGateContract(raw);
  if(c?.tradable&&!c.tradfi&&!c.symbol.startsWith('NC'))cmap.set(c.symbol,{...c,maxLeverage:pos(raw.leverage_max),takerFeeRate:pos(raw.taker_fee_rate)});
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
   symbol:sym,contract:c,venueSymbol:c.venueSymbol||r.contract,quoteVolume:qv,last,spreadBps,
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
   if(!pass||seen.has(u.symbol))continue;
   list.push({...u,isTail:u.rank>120&&!u.isWatch});
   seen.add(u.symbol);
   if(u.rank>120&&!u.isWatch)added++;
  }
  for(const u of ranked){
   if(u.isWatch&&!seen.has(u.symbol)){list.unshift({...u,isTail:false});seen.add(u.symbol)}
  }
  list.sort((a,b)=>Number(b.isWatch)-Number(a.isWatch)||a.rank-b.rank);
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
  losses:{},hoursKst:{},fullSteps:0,finalStops:0,
  comparison:{commonTrades:0,commonDiffUSD:0,newTailTrades:0,newTailNetUSD:0,
   extraBaseTrades:0,extraBaseNetUSD:0,lostBaseTrades:0,lostBaseNetUSD:0},
  byDay:{},
  rej:{depthShortfall:0,cooldown:0,plan:0,belowScore:0,addDelayed:0,scanMiss:0,scanMissBase:0,scanMissTail:0,maxOpen:0,dupSymbol:0,marginCap:0,dayStop:0,spreadTooWide:0,bookMissing:0,addSpreadRejected:0},
  dayStop:null,
  missedBase:{total:0,bySlot:0,byScan:0,byDayStop:0,recent:[]},
  slotObs:{samples:0,sumElig:0,sumAdded:0,zeroAdded:0},
 };
}

// Display fields only. Never modify the persisted open positions while preparing a snapshot.
function positionSummary(p,rules){
 const count=p.units?.length??rules.steps.length;
 const full=p.steps>=count;
 const cap=ladderHoldDeadline({openedAt:p.openedAt,full,lastFillAt:p.fullStepAt,
  maxHoldMin:rules.maxHoldMin,fullStepMaxHoldMin:rules.fullStepMaxHoldMin});
 const line=full?rules.fullStepFinalLineRoePct:rules.emergencyStopRoePct;
 const dir=p.direction==='LONG'?1:-1;
 return {
  symbol:p.symbol,direction:p.direction,isTail:p.isTail,rank:p.rank,entry:p.entry,score:p.score,grade:p.grade,
  leverage:p.leverage,latencyMs:p.latencyMs,avg:p.avg,mark:p.mark,steps:p.steps,stepsPlanned:count,qty:p.qty,
  marginUSD:r2(p.marginUSD),unrealizedUSD:r2(p.unrealizedUSD),feeUSD:p.feeUSD,realizedOpenUSD:r4(openNet(p)-p.unrealizedUSD),
  tpPrice:p.runner?null:p.tpPrice,nextAddPrice:p.runner||full?null:p.nextAddPx,
  holdCapAt:p.runner?p.runner.at+rules.runnerMaxHoldMin*60000:cap.at,
  holdCapKind:p.runner?'RUNNER':cap.fullStepCapped?'FULL_STEP':'MAX',
  holdCapRuleMin:p.runner?rules.runnerMaxHoldMin:cap.fullStepCapped?rules.fullStepMaxHoldMin:rules.maxHoldMin,
  linePrice:p.leverage>0?p.avg*(1-dir*line/(100*p.leverage)):null,lineRoePct:line,
  runner:Boolean(p.runner),runnerView:p.runner?{bePrice:p.runner.be,peakPrice:p.runner.peak,trailPct:rules.trailPct}:null,
  quotePending:Boolean(p.quotePending),openedAt:p.openedAt,
 };
}
function bookSummary(b,baseBook,rules,history=false){
 const C0=b.capitalUSD||6800;
 const unreal=b.open.reduce((s,p)=>s+(Number(p.unrealizedUSD)||0),0);
 const totalNet=equity(b)-C0;
 const pf=b.grossLossUSD>0?r2(b.grossProfitUSD/b.grossLossUSD):(b.wins>0?99:null);
 const out={
  id:b.id,capitalUSD:C0,trades:b.trades,wins:b.wins,
  winRatePct:b.trades?r2(b.wins/b.trades*100):null,pf,
  openCount:b.open.length,
  realizedUSD:r2(totalNet-unreal),closedNetUSD:r2(b.realizedUSD),unrealizedUSD:r2(unreal),
  netUSD:r2(totalNet),netPct:r2(totalNet/C0*100),
  closedMddPct:r2(b.closedMddPct),intradayMddPct:r2(b.intradayMddPct),
  worstDayPct:r2(b.worstDayPct),maxSingleLossPct:r2(b.maxSingleLossPct),
  costs:{feesUSD:r2(b.feesUSD),estSlipUSD:r2(b.estSlipUSD),entryCostUSD:r2(b.entryCostUSD),addCostUSD:r2(b.addCostUSD),exitCostUSD:r2(b.exitCostUSD)},
  rejections:{...b.rej},
  missedBase:{...b.missedBase,recent:b.missedBase.recent.slice(-5)},
  universeObs:b.slotObs.samples?{
   avgEligible:r2(b.slotObs.sumElig/b.slotObs.samples),
   avgAdded:r2(b.slotObs.sumAdded/b.slotObs.samples),
   zeroAddedPct:r2(b.slotObs.zeroAdded/b.slotObs.samples*100),
  }:null,
  byDay:b.byDay,hoursKst:b.hoursKst,fullSteps:b.fullSteps,finalStops:b.finalStops,dayStop:b.dayStop,
  open:b.open.map(p=>positionSummary(p,rules)),
  grossLossUSD:b.grossLossUSD,
  recentClosed:b.closed.slice(history?-MAX_CLOSED_DISPLAY:-20).reverse(),
 };
 if(baseBook&&baseBook.id!==b.id){
  const d=b.comparison;
  const closedDelta=b.realizedUSD-baseBook.realizedUSD;
  const attributed=d.newTailNetUSD+d.extraBaseNetUSD-d.lostBaseNetUSD+d.commonDiffUSD;
  out.vsA={...d,diffUSD:r2(closedDelta),diffPct:r2(closedDelta/C0*100),
   pendingDiffUSD:r2(closedDelta-attributed),equityDiffUSD:r2(equity(b)-equity(baseBook))};
 }
 return out;
}

// Match before trimming the display queue. Keep only unmatched keys while the other leg is open.
function settleComparison(a,b){
 const d=b.comparison;
 const waiting=b.waiting??={};
 for(const [stream,side] of [[a,'a'],[b,'b']]){
  for(let i=stream.closed.length-1;i>=0;i--){
   const t=stream.closed[i];
   const flag=side+b.id;
   if(t.counted?.[flag])break;
   (t.counted??={})[flag]=true;
   (waiting[t.key]??={})[side]={net:t.netUSD,tail:t.isTail};
  }
 }
 for(const [key,v] of Object.entries(waiting)){
  if(a.open.some(p=>p.key===key)||b.open.some(p=>p.key===key))continue;
  if(v.a&&v.b){d.commonTrades++;d.commonDiffUSD=r4(d.commonDiffUSD+v.b.net-v.a.net)}
  else if(v.a){d.lostBaseTrades++;d.lostBaseNetUSD=r4(d.lostBaseNetUSD+v.a.net)}
  else if(v.b.tail){d.newTailTrades++;d.newTailNetUSD=r4(d.newTailNetUSD+v.b.net)}
  else{d.extraBaseTrades++;d.extraBaseNetUSD=r4(d.extraBaseNetUSD+v.b.net)}
  delete waiting[key];
 }
}

// Only pure planning functions are shared with the executor. All capital, positions and fills stay local.
function scoreCandidate(cand,quote,r,now,equityUSD){
 const {det,contract:c,trend4h,btcTrend4h}=cand;
 const price=det.direction==='LONG'?quote.ask1:quote.bid1;
 const lev=scalpAdaptiveLeverage({atr:det.atr,price,baseLeverage:r.leverage,maxLeverage:c.maxLeverage,config:r});
 const plan=planScalpOrder({det,price,contract:c,equity:equityUSD,leverage:lev,config:r});
 const ladderOnly=['TARGETS_NOT_BEYOND_EXECUTABLE_ENTRY','TP1_NET_RR_BELOW_MINIMUM'];
 if(!plan.ok&&!plan.reasons?.every(reason=>ladderOnly.includes(reason)))return null;
 const netRR=plan.netRR??0;
 const sc=scoreScalpSetup({direction:det.direction,evidence:det.evidence,trend4h,btcTrend4h,netRR,config:r});
 const sess=scalpSessionMultiplier(now,r);
 const short=det.direction==='SHORT';
 if(!sc.pass||short&&(r.blockBShort&&sc.grade==='B'||det.evidence.movePct<r.shortMinMovePct||
  sess.session==='EUROPE'&&sc.score<r.euShortMinScore))return null;
 const tier=scalpScoreTierMultiplier(sc.score,r);
 const {sizeMult,sideMult}=scalpLadderSizeMult({euMult:sess.session==='EUROPE'?sess.mult:1,tierMult:tier.mult,
  direction:det.direction,config:{ladderShortSizeMult:r.shortSizeMult},live:true});
 const {spacingPct}=ladderSpacing({atrPct:cand.hourAtr,leverage:lev,finalLineRoePct:r.emergencyStopRoePct,
  minPct:r.spacingMinPct,atrMult:r.ladderSpacingAtrMult});
 return {score:sc.score,grade:sc.grade,lev,price,sizeMult,sideMult,spacingPct,netRR};
}

export class GateUniverseShadow{
 constructor({directory=null,fileName=GATE_UNIVERSE_SHADOW_FILE,market=null,capitalUSD=6800,startFx=null,watchlist=['AKEUSDT','EVAAUSDT'],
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
  this.trends=new Map();
  this.recentBars=new Map();

  const saved=this.file&&fs.existsSync(this.file)?readStore(this.file):null;
  if(this.file&&fs.existsSync(this.file)&&(!saved?.books?.A||!saved?.books?.C50||!saved?.books?.D||saved.version!==SHADOW_VERSION))
   throw Error('SHADOW_STORE_INVALID');
  const t=this.now();
  this.store=saved||{
   version:SHADOW_VERSION,startedAt:t,capitalUSD:this.capitalUSD,startFx,
   books:Object.fromEntries(SHADOW_CONDITIONS.map(cd=>[cd.id,emptyBook(cd.id,this.capitalUSD,t)])),
   loadImpact:{
    shadowScans:0,shadowScanMsSum:0,shadowScanMsMax:0,restCallsSum:0,
    yieldedToLive:0,abortedMidScan:0,bookMissingCount:0,
    liveScanIdleMsSum:0,liveScanIdleN:0,liveScanDuringMsSum:0,liveScanDuringN:0,
    lastLiveBucketSeen:null,
   },
  };
  this.lastScanAt=this.store.lastScanAt??0;
  this.lastScanBucket=this.store.lastScanBucket??null;
  this.capitalUSD=this.store.capitalUSD;
 }
 #save(){
  const {A,C50,D}=this.store.books;
  settleComparison(A,C50);
  settleComparison(A,D);
  for(const b of [A,C50,D]){
   if(b.closed.length>MAX_CLOSED_DISPLAY)b.closed.splice(0,b.closed.length-MAX_CLOSED_DISPLAY);
   if(b.missedBase.recent.length>50)b.missedBase.recent=b.missedBase.recent.slice(-50);
  }
  if(!this.file)return;
  try{fs.mkdirSync(path.dirname(this.file),{recursive:true});atomicWriteStore(this.file,this.store);this.saveError=false}
  catch(e){this.saveError=true;this.log('[GATE_SHADOW] save',e?.message)}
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
  const next=buildShadowUniverses(contracts,tickers,{watchlist:this.watchlist});
  if(!next.eligibleTotal)throw Error('EMPTY_GATE_UNIVERSE');
  this.universe=next;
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
  for(const u of this.universe.rankedTop200){const p=lastMap.get(u.symbol);u.last=p??null}
  for(const cd of SHADOW_CONDITIONS){
   for(const u of this.universe.byCond[cd.id]?.list||[]){const p=lastMap.get(u.symbol);u.last=p??null}
  }
  return lastMap.size>0;
 }
 /** Update 8-bar recent move range (matching scalp_executor.#byRecentMove) and return planned scanned symbol sets per condition. */
 #selectScannedPerCond(bucket){
  if(!this.universe)return null;
  const active=new Map(this.universe.rankedTop200.map(u=>[u.symbol,u]));
  for(const u of this.universe.byCond.D.list)if(u.isWatch)active.set(u.symbol,u);
  const activeSyms=new Set(active.keys());
  for(const k of this.pxHist.keys())if(!activeSyms.has(k))this.pxHist.delete(k);
  const score=new Map();
  let warmed=0;
  for(const u of active.values()){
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
 async #trend(sym,read){
  const bucket=Math.floor(this.now()/(4*HOUR));
  const hit=this.trends.get(sym);
  if(hit?.bucket===bucket)return hit.value;
  const value=fourHourTrend(await read(sym,'4h',301),this.now());
  if(value)this.trends.set(sym,{bucket,value});
  return value;
 }
 #defer(){
  this.store.loadImpact.yieldedToLive++;
  this.store.loadImpact.abortedMidScan++;
  return {skipped:'LIVE_BUSY_MID_SCAN'};
 }
 async scan(){
  if(this.scanning||!this.market?.klines)return null;
  if(this.isLiveBusy()){this.store.loadImpact.yieldedToLive++;return {skipped:'LIVE_BUSY'}}
  const t0=this.now(),bucket=Math.floor(t0/I5),barCloseAt=bucket*I5;
  if(this.lastScanBucket===bucket)return {skipped:'ALREADY_SCANNED'};
  this.scanning=true;
  this.#observeLiveScan(false);
  let restCalls=0,failed=0;
  const read=(...args)=>{restCalls++;return this.market.klines(...args)};
  try{
   const {refreshed}=await this.refreshUniverse();
   if(!this.universe)return null;
   restCalls+=refreshed?2:1;
   if(!refreshed&&!await this.#refreshFiveMinPrices())throw Error('NO_FRESH_TICKERS');
   if(this.isLiveBusy())return this.#defer();
   const planned=this.#selectScannedPerCond(bucket);
   const symbols=new Set(Object.values(planned).flatMap(set=>[...set]));
   const lists=Object.fromEntries(SHADOW_CONDITIONS.map(({id})=>[id,new Map(this.universe.byCond[id].list.map(u=>[u.symbol,u]))]));
   const candidates=[];
   let staleBars=0;
   // The first 45 vary by book. Scan their union once and keep each book's eligibility independent.
   for(const sym of symbols){
    if(this.isLiveBusy())return this.#defer();
    try{
     const bars=await read(sym,'5m',61);
     if(!Array.isArray(bars))throw Error('BAD_CANDLES');
     const closed=bars.filter(row=>Number(row[6])<this.now()).slice(-60);
     if(Number(closed.at(-1)?.[0])!==barCloseAt-I5){staleBars++;continue}
     this.recentBars.set(sym,closed.at(-1));
     const det=detectScalpReversal(closed,{symbol:sym,now:this.now(),settings:this.rules.detectSettings||{}});
     if(det?.ok!==true||!det.direction||det.barAt!==barCloseAt)continue;
     candidates.push({symbol:sym,det,detectedAt:this.now(),contract:lists.D.get(sym).contract});
    }catch{failed++}
   }
   const ready=[];
   for(const cand of candidates){
    if(this.isLiveBusy())return this.#defer();
    try{
     cand.btcTrend4h=await this.#trend('BTCUSDT',read);
     if(this.isLiveBusy())return this.#defer();
     cand.trend4h=await this.#trend(cand.symbol,read);
     if(this.isLiveBusy())return this.#defer();
     cand.hourAtr=atrPct(await read(cand.symbol,'1h',40),{now:this.now()});
     ready.push(cand);
    }catch{failed++}
   }
   for(const cand of ready){
    if(this.isLiveBusy())return this.#defer();
    try{restCalls++;cand.book=await this.market.book(cand.symbol)}catch{cand.book=null}
   }
   if(this.isLiveBusy())return this.#defer();
   const at=this.now();
   if(Math.floor(at/I5)!==bucket)return {skipped:'BAR_EXPIRED'};
   // No awaits after this point. All three portfolios see the same time and public book snapshots.
   const entered={};
   for(const {id} of SHADOW_CONDITIONS){
    const b=this.store.books[id];
    if(b.dayStop?.day!==kstDay(at))b.dayStop=null;
    entered[id]=new Set();
    for(const cand of ready){
     const u=lists[id].get(cand.symbol);
     if(!u)continue;
     if(!planned[id].has(cand.symbol)){
      b.rej.scanMiss++;
      if(u.isTail)b.rej.scanMissTail++;else b.rej.scanMissBase++;
      continue;
     }
     const key=this.#enter(b,cand,u,at);
     if(key)entered[id].add(key);
    }
    markEquity(b);
   }
   for(const key of entered.A)for(const id of ['C50','D']){
    if(entered[id].has(key))continue;
    const b=this.store.books[id],sym=key.split('|')[0];
    const reason=!planned[id].has(sym)?'byScan':b.dayStop?'byDayStop':b.open.some(p=>p.symbol===sym)?'bySymbol':
     onCooldown(b,sym,at,this.rules)?'byCooldown':this.#atLimit(b,key.split('|')[1])?'bySlot':'byOther';
    b.missedBase.total++;
    b.missedBase[reason]=(b.missedBase[reason]||0)+1;
    b.missedBase.recent.push({at,key,reason});
   }
   const ms=this.now()-t0,li=this.store.loadImpact;
   this.store.lastScanAt=this.lastScanAt=at;
   this.store.lastScanBucket=this.lastScanBucket=bucket;
   this.store.lastScan={bucket,ms,restCalls,staleBars,failed,signalsFound:candidates.length,unionChecked:symbols.size,
    checked:Object.fromEntries(Object.entries(planned).map(([id,set])=>[id,set.size]))};
   li.shadowScans++;li.shadowScanMsSum+=ms;
   li.shadowScanMsMax=Math.max(ms,li.shadowScanMsMax);
   li.restCallsSum+=restCalls;
   this.#observeLiveScan(true);
   this.#save();
   return {ok:true,...this.store.lastScan};
  }finally{this.scanning=false}
 }
 #atLimit(b,direction){
  const r=this.rules;
  const deep=b.open.some(p=>p.steps>=2)&&r.maxOpenWhenAdding>0?r.maxOpenWhenAdding:Infinity;
  return r.maxOpen>0&&b.open.length>=Math.min(r.maxOpen,deep)||
   r.maxSameSide>0&&b.open.filter(p=>p.direction===direction).length>=Math.min(r.maxSameSide,deep);
 }
 #enter(b,cand,u,at){
  const {symbol,det,book,contract:c}=cand,{direction,barAt}=det,r=this.rules;
  const reject=k=>{b.rej[k]++;return null};
  if(b.dayStop)return reject('dayStop');
  if(this.#atLimit(b,direction))return reject('maxOpen');
  if(b.open.some(p=>p.symbol===symbol))return reject('dupSymbol');
  if(onCooldown(b,symbol,at,r))return reject('cooldown');
  const dir=direction==='LONG'?1:-1,side=dir>0?'BUY':'SELL';
  const opts={contractSizeBase:u.contractSizeBase,now:at};
  const probe=estimateOrderbookCost(book,side,0,opts);
  if(!probe.ok){this.store.loadImpact.bookMissingCount++;return reject('bookMissing')}
  if(probe.spreadBps>r.maxSpreadBps)return reject('spreadTooWide');
  const eq=equity(b);
  const score=scoreCandidate(cand,probe,r,at,eq);
  if(!score)return reject('belowScore');
  const {lev,price,sizeMult,sideMult,spacingPct}=score;
  const used=b.open.reduce((s,p)=>s+p.marginUSD,0);
  const full=eq*r.maxMarginPct/100;
  const room=Math.min(eq*r.maxTotalMarginPct/100-used,(eq-used)*.9);
  if(!(room>0))return reject('marginCap');
  const lad=planLadder({symbolCapUSD:full*r.ladderCapShare,maxCapUSD:full,roomUSD:room,leverage:lev,price,
   quantityStep:c.quantityStep,minQty:c.minQuantityBase,sizeMult,steps:r.steps,allowRaise:sideMult>=1});
  if(!lad.ok)return reject('plan');
  const qty=lad.qty0;
  const cost=estimateOrderbookCost(book,side,qty*price,{...opts,quantity:qty});
  if(cost.depthShortfall||!cost.vwap)return reject('depthShortfall');
  const fillPx=cost.vwap,notional=qty*fillPx,margin=notional/lev;
  if(margin>room||margin>full)return reject('marginCap');
  const feeUSD=r4(notional*r.takerRate);
  const key=[symbol,direction,barAt].join('|');
  b.feesUSD=r4(b.feesUSD+feeUSD);
  b.estSlipUSD=r4(b.estSlipUSD+cost.estSlipUSD);
  b.entryCostUSD=r4(b.entryCostUSD+feeUSD+cost.estSlipUSD);
  cashFlow(b,at,-feeUSD,feeUSD,cost.estSlipUSD,r.dailyRealizedLossPct);
  const hour=new Date(at+KST).getUTCHours();
  const slot=b.hoursKst[hour]??={entries:0,closed:0,netUSD:0};
  slot.entries++;
  const unrealizedUSD=r4(dir*(cost.mid-fillPx)*qty);
  b.open.push({
   key,symbol,direction,isTail:u.isTail,rank:u.rank,contractSizeBase:u.contractSizeBase,quantityStep:c.quantityStep,minQty:c.minQuantityBase,
   openedAt:at,barAt,fullStepAt:null,score:score.score,grade:score.grade,trend4h:cand.trend4h,netRR:score.netRR,
   entry:fillPx,avg:fillPx,mark:cost.mid,qty,marginUSD:r4(margin),unitMarginUSD:lad.unitMarginUSD,units:lad.units,
   leverage:lev,spacingPct,steps:1,runner:null,quotePending:false,
   tpPrice:ladderTpPrice({direction,avg:fillPx,tpNetPct:r.tpNetPct,takerRate:r.takerRate,reservePct:.0004}),
   nextAddPx:fillPx*(1-dir*spacingPct/100),
   entryAndAddFeeUSD:feeUSD,partialFeeUSD:0,feeUSD,estSlipUSD:cost.estSlipUSD,partialNetUSD:0,
   unrealizedUSD,worstUnrealUSD:unrealizedUSD,entrySpreadBps:cost.spreadBps,entryDepth25bpUSD:cost.depth25bpUSD,
   detectionMs:cand.detectedAt-barAt,latencyMs:at-barAt,
  });
  return key;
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
   const positions=new Set(Object.values(this.store.books).flatMap(b=>b.open));
   const books=new Map();
   for(const sym of openSyms){
    if(this.isLiveBusy())return this.#defer();
    try{books.set(sym,await this.market.book(sym))}catch{books.set(sym,null)}
   }
   if(this.isLiveBusy())return this.#defer();
   const t=this.now();
   for(const b of Object.values(this.store.books)){
    const C0=b.capitalUSD||6800,day=kstDay(t);
    const keep=[];
    for(const p of b.open){
     if(!positions.has(p)){keep.push(p);continue}
     const bk=books.get(p.symbol);
     const lev=p.leverage??this.rules.leverage,units=p.units??this.rules.steps;
     const opts={contractSizeBase:p.contractSizeBase??1,now:t};
     const probe=estimateOrderbookCost(bk,p.direction==='LONG'?'SELL':'BUY',0,opts);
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

     const roePct=p.avg>0?(dir*(mid-p.avg)/p.avg*lev*100):0;
     const isFull=p.steps>=units.length;
     const finalLine=isFull?this.rules.fullStepFinalLineRoePct:this.rules.emergencyStopRoePct;
     const holdDue=ladderHoldDeadline({
      openedAt:p.openedAt,maxHoldMin:this.rules.maxHoldMin,
      fullStepMaxHoldMin:this.rules.fullStepMaxHoldMin,
      full:isFull,lastFillAt:p.fullStepAt??p.openedAt,
     });

     // 1. Check final line or ladderHoldDeadline exit
     let closeReason=p.pendingExit??null;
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
     if(!closeReason&&!p.runner&&dir*((dir>0?probe.bid1:probe.ask1)-p.tpPrice)>=0){
      const takeQty=lot(p.qty*(this.rules.partialPct/100),p.quantityStep);
      if(!(takeQty>0)||takeQty<Number(p.minQty||0)||p.qty-takeQty<Number(p.minQty||0)){
       closeReason='TP_BELOW_MIN_REMAINDER';
      }else{
      const depth=estimateOrderbookCost(bk,dir>0?'SELL':'BUY',takeQty*mid,{...opts,quantity:takeQty});
      if(depth.depthShortfall||dir*(depth.vwap-p.tpPrice)<0){
       p.quotePending=true;b.rej.depthShortfall++;keep.push(p);continue;
      }
      const takeNotional=takeQty*p.tpPrice;
      const makerFee=r4(takeNotional*this.rules.makerRate);
      const partNet=r4(dir*(p.tpPrice-p.avg)*takeQty-makerFee);
      cashFlow(b,t,partNet,makerFee,0,this.rules.dailyRealizedLossPct);
      p.marginUSD=r4(p.marginUSD*(p.qty-takeQty)/p.qty);
      p.qty=lot(p.qty-takeQty,p.quantityStep);
      p.partialNetUSD=r4((p.partialNetUSD||0)+partNet);
      p.partialFeeUSD=r4((p.partialFeeUSD||0)+makerFee);
      p.feeUSD=r4(p.feeUSD+makerFee);
      b.feesUSD=r4(b.feesUSD+makerFee);
      b.exitCostUSD=r4(b.exitCostUSD+makerFee);
      const be=p.avg*(1+dir*(2*this.rules.takerRate+0.0004));
      p.runner={at:t,peak:mid,be};
      p.unrealizedUSD=r4(dir*(mid-p.avg)*p.qty);
      }
     }

     // 4. Check ladder add (steps 2..4) with 25bp spread guard + immediate unrealized refresh + fullStepAt tracking
     if(!closeReason&&!p.runner&&p.steps<units.length&&dir*(mid-p.nextAddPx)<=0){
      const addMargin=p.unitMarginUSD*units[p.steps];
      const usedMargin=b.open.reduce((s,x)=>s+x.marginUSD,0);
      const prev=this.recentBars.get(p.symbol);
      const bar=prev&&Number(prev[0])===(Math.floor(t/I5)-1)*I5?prev:null;
      if(this.rules.ladderDelayAdverse&&shouldDelayLadderAdd({direction:p.direction,filled:p.steps,bar,minStep:this.rules.ladderDelayMinStep}).delay){
       b.rej.addDelayed++;keep.push(p);continue;
      }
      const cap=equity(b)*this.rules.maxTotalMarginPct/100;
      if(usedMargin+addMargin<=cap){
       const addQty=lot(addMargin*lev/(dir>0?probe.ask1:probe.bid1),p.quantityStep);
       const cost=estimateOrderbookCost(bk,dir>0?'BUY':'SELL',addQty*mid,{...opts,quantity:addQty});
       if(!(addQty>0)||addQty<Number(p.minQty||0))b.rej.plan++;
       else if(cost.spreadBps>this.rules.maxSpreadBps)b.rej.addSpreadRejected++;
       else if(cost.depthShortfall||!cost.vwap)b.rej.depthShortfall++;
       else if(usedMargin+cost.vwap*addQty/lev>cap)b.rej.marginCap++;
       else{
        const addPx=cost.vwap,addNotional=addPx*addQty;
        const addFee=r4(addNotional*this.rules.takerRate);
        cashFlow(b,t,-addFee,addFee,cost.estSlipUSD,this.rules.dailyRealizedLossPct);
        p.avg=(p.avg*p.qty+addPx*addQty)/(p.qty+addQty);
        p.qty+=addQty;
        p.marginUSD=r4(p.marginUSD+addNotional/lev);
        p.steps++;
        if(p.steps>=units.length){p.fullStepAt=t;b.fullSteps++}
        p.tpPrice=ladderTpPrice({direction:p.direction,avg:p.avg,tpNetPct:this.rules.tpNetPct,takerRate:this.rules.takerRate,reservePct:0.0004});
        p.nextAddPx=addPx*(1-dir*(p.spacingPct??this.rules.spacingMinPct)/100);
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
      const cost=estimateOrderbookCost(bk,dir>0?'SELL':'BUY',exitNotional,{...opts,quantity:p.qty});
      if(cost.depthShortfall||!cost.vwap){
       p.quotePending=true;p.pendingExit=closeReason;b.rej.depthShortfall++;keep.push(p);continue;
      }
      const exitPx=cost.vwap;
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
      const cdd=(eqClosed-b.closedPeakEqUSD)/b.closedPeakEqUSD*100;
      if(cdd<b.closedMddPct)b.closedMddPct=r2(cdd);
      const lossPct=netUSD/C0*100;
      if(lossPct<b.maxSingleLossPct)b.maxSingleLossPct=r2(lossPct);

      cashFlow(b,t,netUSD-(p.partialNetUSD||0)+entryAndAddFee,exitFee,cost.estSlipUSD,this.rules.dailyRealizedLossPct);
      const dRow=dayRow(b,t);
      dRow.trades++;if(netUSD>0)dRow.wins++;
      const hour=new Date(p.openedAt+KST).getUTCHours();
      const slot=b.hoursKst[hour]??={entries:0,closed:0,netUSD:0};
      slot.closed++;slot.netUSD=r4(slot.netUSD+netUSD);
      if(closeReason==='FINAL_LINE')b.finalStops++;
      if(netUSD<0){
       const last=b.losses[p.symbol];
       b.losses[p.symbol]={at:t,day,count:last?.day===day?last.count+1:1};
      }
      b.closed.push({
       key:p.key,symbol:p.symbol,direction:p.direction,isTail:p.isTail,rank:p.rank,
       openedAt:p.openedAt,closedAt:t,reason:closeReason,steps:p.steps,
       leverage:lev,score:p.score,grade:p.grade,marginUSD:p.marginUSD,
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
    markEquity(b);
    const dRow=dayRow(b,t);
    if(openUnreal<dRow.worstUnrealUSD)dRow.worstUnrealUSD=r2(openUnreal);
   }
   this.#save();
   return {ok:true,open:openSyms.size};
  }finally{
   this.reconciling=false;
  }
 }
 /** Read-only status snapshot for /api/shadow/gate/universe. */
 status({historyBook=null}={}){
  const li=this.store.loadImpact;
  const baseA=this.store.books.A;
  return {
   ok:!this.saveError,enabled:true,readOnly:true,version:SHADOW_VERSION,startedAt:this.store.startedAt,
   startFx:this.store.startFx,capitalUSD:this.store.capitalUSD,lastScan:this.store.lastScan??null,
   eligible:Object.fromEntries(SHADOW_CONDITIONS.map(({id})=>[id,this.universe?.byCond[id].eligibleCount??null])),
   lastScanAt:this.lastScanAt||null,universeAt:this.universeAt||null,
   universeSnapshot:this.universe?{
    eligibleTotal:this.universe.eligibleTotal,missingQuoteVol:this.universe.missingQuoteVol,
    qv120USD:this.universe.qv120?r2(this.universe.qv120):null,
    qv150USD:this.universe.qv150?r2(this.universe.qv150):null,
    qv200USD:this.universe.qv200?r2(this.universe.qv200):null,
   }:null,
   rules:this.rules,
   books:Object.fromEntries(SHADOW_CONDITIONS.map(cd=>[cd.id,bookSummary(this.store.books[cd.id],baseA,this.rules,historyBook===cd.id)])),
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
