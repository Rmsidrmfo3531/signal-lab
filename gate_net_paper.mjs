// 급락 그물 · 시세와 가상 장부. Reads Gate.io public data only (contracts, 4H candles, funding history): no key, no account,
// no order client. It works out the month's coins (300), the six order prices of every coin at each 4H open, and keeps a paper
// ledger of what those orders would have done. The real-account runner (gate_net_live.mjs) gets the same round and nothing else.
//
// The paper ledger always runs, whether the real account is on or off, so the two can be compared: `all` counts every
// coin of the list, `study` the 40 largest of them (the list the study used), `fit` what the real account picks of it (netPicks)
// and can place at its order size, with its limit of fills per bar (netCapped).
import fs from 'node:fs';
import path from 'node:path';
import {atomicWriteStore,readStore} from './persistence.mjs';
import {NET_BAR,DAY,NET_RULES,NET_COSTS,NET_EXCLUDED,netBarOf,netMonthStart,netMonthKey,netRankValue,netRank,netCoinPlan,netFill,netContracts,netPicks,netSizeOf,netCapped} from './gate_net.mjs';

export const NET_PAPER_FILE='gate-net-paper.json';
/** About ₩9M, the deposit the real account started with (2026-12-18). */
export const NET_PAPER_CAPITAL_USD=6751.34;
const MAX_TRADES=8000,SIZES=[.25,.5,1,2,3],KST=9*3_600_000,RANK_ROWS=760,ROUND_ROWS=60,FUND_TAG=3e-4;
const num=v=>v===null||v===undefined||String(v).trim()===''||!Number.isFinite(Number(v))?null:Number(v);
const r4=v=>Math.round(Number(v||0)*1e4)/1e4,kstDay=t=>new Date(t+KST).toISOString().slice(0,10);

/** Trades [{at,exitAt,net}] -> the figures the page and the report show. */
export function netStats(trades,capital){
 const days={},bars=new Map();
 let net=0,wins=0,gain=0,loss=0,peak=0,mdd=0;
 for(const x of [...trades].sort((a,b)=>a.exitAt-b.exitAt)){
  net+=x.net;if(x.net>0){wins++;gain+=x.net}else loss-=x.net;
  bars.set(x.bar,(bars.get(x.bar)??0)+x.net);
  const d=days[kstDay(x.exitAt)]??={trades:0,net:0};d.trades++;d.net=r4(d.net+x.net);
 }
 let run=0;
 for(const [,v] of [...bars].sort((a,b)=>a[0]-b[0])){run+=v;peak=Math.max(peak,run);mdd=Math.min(mdd,run-peak)}
 const best=bars.size?Math.max(...bars.values()):0;
 return {trades:trades.length,wins,winPct:trades.length?100*wins/trades.length:null,net:r4(net),netPct:capital>0?100*net/capital:null,
  profitFactor:loss>0?gain/loss:null,bars:bars.size,mdd:r4(mdd),bestBar:r4(best),bestBarSharePct:net>0?100*best/net:null,days};
}

/** A month's list made when it was meant to be shorter. One that is short because the venue has no more coins is not. */
const grown=u=>(u?.want??u?.symbols.length??0)>=NET_RULES.topN;
export class GateNetPaper{
 constructor({directory,market,capitalUSD=NET_PAPER_CAPITAL_USD,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),log=()=>{},onRound=null}){
  for(const f of ['contracts','klines','funding'])if(typeof market?.[f]!=='function')throw Error('NET_MARKET_REQUIRED');
  // Public reads only: anything else handed in is dropped.
  this.market={contracts:()=>market.contracts(),klines:(s,i,l)=>market.klines(s,i,l),funding:(s,o)=>market.funding(s,o)};
  Object.assign(this,{now,sleep,log,onRound});
  this.file=directory?path.join(directory,NET_PAPER_FILE):null;
  const saved=this.file&&fs.existsSync(this.file)?readStore(this.file):null;
  if(saved&&saved.v!==1)throw Error('NET_PAPER_VERSION');
  this.state=saved??{v:1,startedAt:now(),capitalUSD,universe:null,shortlist:null,broken:{},round:null,trades:[],rounds:0,missedBars:0,lastRoundAt:null,error:null};
  this.raw=new Map();this.running=null;
 }
 #save(){if(!this.file)return;try{fs.mkdirSync(path.dirname(this.file),{recursive:true});atomicWriteStore(this.file,this.state)}catch(e){this.log('[GATE_NET] save',e?.code||e?.message)}}
 async #contracts(){
  const list=await this.market.contracts();
  if(!(list instanceof Map)||!list.size)throw Error('NET_CONTRACTS');
  this.raw=list;return list;
 }
 /** The rank value of many coins; one unreadable coin is retried once, then left out and counted. */
 async #rank(symbols,start){
  const entries=[],failed=[];
  const read=async symbol=>{
   for(let i=0;i<2;i++)try{return {symbol,value:netRankValue(await this.market.klines(symbol,'4h',RANK_ROWS),start)}}
   catch{if(i===0)await this.sleep(500)}
   failed.push(symbol);return null;
  };
  // Small batches: the market client spaces the requests, this keeps memory flat (760 candles a coin).
  for(let i=0;i<symbols.length;i+=8)entries.push(...(await Promise.all(symbols.slice(i,i+8).map(read))).filter(Boolean));
  return {entries,failed};
 }
 #coins(){return [...this.raw.values()].filter(c=>!c.tradfi&&!NET_EXCLUDED.has(c.symbol)).map(c=>c.symbol)}
 /** The month's coins, once a month. A short list prepared before the month turns keeps the first round quick. A saved list
  * shorter than topN (it was made longer in the middle of a month) is worked out again, on the same candles before the month. */
 async ensureUniverse(t){
  const month=netMonthKey(t),start=netMonthStart(t),s=this.state;
  if(s.universe?.month===month&&grown(s.universe))return s.universe;
  await this.#contracts();
  const short=s.shortlist?.month===month&&s.shortlist.symbols.length>NET_RULES.topN?s.shortlist.symbols:null;
  const symbols=short??this.#coins();
  const {entries,failed}=await this.#rank(symbols,start);
  // Too many holes would silently change the list: keep trying at the next round instead.
  if(failed.length>Math.max(2,symbols.length*.02))throw Error('NET_RANK_INCOMPLETE');
  const top=netRank(entries);
  if(top.length<Math.min(100,NET_RULES.topN))throw Error('NET_RANK_SHORT');
  const was=s.universe?.month;
  s.universe={month,at:this.now(),want:NET_RULES.topN,symbols:top.map(x=>x.symbol),values:top.map(x=>Math.round(x.value)),checked:symbols.length,failed};
  s.shortlist=null;if(s.universe.month!==was)s.broken={};this.#save();
  return s.universe;
 }
 /** In the last hours of a month: rank the next month on what is known so far and keep the top 200 as its short list. */
 async prepareNextMonth(t){
  const start=netMonthStart(t+DAY);
  const month=netMonthKey(start);
  if(start<=t||this.state.shortlist?.month===month)return false;
  await this.#contracts();
  const {entries,failed}=await this.#rank(this.#coins(),start);
  if(failed.length>this.raw.size*.02)return false;
  this.state.shortlist={month,at:this.now(),symbols:netRank(entries,NET_RULES.topN*2).map(x=>x.symbol)};this.#save();
  return true;
 }
 /** One 4H open: settle the last round on the finished bar, then lay the new one. One run at a time. */
 tick(){
  if(this.running)return this.running;
  this.running=this.#tick().catch(e=>{this.state.error=String(e?.code||e?.message||'NET_FAILED').slice(0,60);this.log('[GATE_NET]',this.state.error);return null})
   .finally(()=>{this.running=null});
  return this.running;
 }
 async #tick(){
  const s=this.state,now=this.now(),t=netBarOf(now);
  if(s.round?.t===t&&!s.round.wait?.length){
   // The last hours of a month: the next list is prepared once, so the first round after midnight is not late.
   // So is a list that was made longer: not at the next open, when the orders are waiting for it.
   if(s.universe&&!grown(s.universe)&&!(now<(this.retryAt??0))){this.retryAt=now+300_000;await this.ensureUniverse(t)}
   if(netMonthKey(now+2.5*3_600_000)!==netMonthKey(now)&&!(now<(this.prepareAt??0))){this.prepareAt=now+1_800_000;await this.prepareNextMonth(now)}
   return null;
  }
  // A failed month list (hundreds of reads) is tried again after five minutes, not every minute.
  if(now<(this.retryAt??0))return null;
  if(s.universe?.month!==netMonthKey(t)||!grown(s.universe))this.retryAt=now+300_000;
  // A longer list that cannot be read yet: this bar goes on with the saved one.
  const universe=await this.ensureUniverse(t).catch(e=>{if(s.universe?.month===netMonthKey(t))return s.universe;throw e});this.retryAt=0;
  await this.#contracts();
  const prev=s.round&&s.round.t<t?s.round:null;
  const resume=s.round?.t===t?s.round:null;
  const held=prev?.coins.filter(c=>c.levels?.length).map(c=>c.symbol)??[];
  let todo=resume?[...resume.wait]:[...new Set([...universe.symbols,...held])];
  const rows=new Map();
  // The new bar shows up on the venue with its first trade: coins without it are asked again for a short while.
  for(let i=0;i<4&&todo.length;i++){
   if(i)await this.sleep(3000);
   const got=await Promise.all(todo.map(async symbol=>{try{return [symbol,await this.market.klines(symbol,'4h',ROUND_ROWS)]}catch{return [symbol,null]}}));
   for(const [symbol,k] of got)if(k)rows.set(symbol,k);
   todo=todo.filter(x=>!rows.get(x)?.some(r=>r[0]===t));
  }
  if(prev)await this.#settle(prev,rows,t);
  // A round that goes on keeps its own coins, also when the list got longer meanwhile.
  const coins=(resume?resume.coins.map(c=>c.symbol):universe.symbols).map((symbol,i)=>{
   const k=rows.get(symbol),rank=i+1;
   if(!k)return resume?.coins.find(c=>c.symbol===symbol)??{symbol,rank,skip:'NO_DATA'};
   if(s.broken[symbol])return {symbol,rank,skip:'HISTORY_BREAK'};
   const p=netCoinPlan(k,t,{since:netMonthStart(t)});
   if(p.skip==='HISTORY_BREAK')s.broken[symbol]=t;
   return {symbol,rank,...p,...(p.skip?{}:this.#venue(symbol))};
  });
  const picks=netPicks(coins),longPicks=netPicks(coins,{longOnly:true});for(const c of coins){c.pick=picks.get(c.symbol)??[];c.pickLong=longPicks.get(c.symbol)?.includes(1)===true}
  const wait=coins.filter(c=>c.skip==='NO_BAR'||c.skip==='NO_DATA').map(c=>c.symbol);
  const late=this.now()-t>20*60_000;
  s.round={t,readyAt:this.now(),coins,wait:late?[]:wait};s.rounds++;s.lastRoundAt=this.now();s.error=null;
  this.#save();
  try{this.onRound?.(s.round)}catch(e){this.log('[GATE_NET] round',e?.message)}
  return s.round;
 }
 /** What the venue says about the coin at order time, kept with the round for the record. */
 #venue(symbol){
  const c=this.raw.get(symbol),slot=this.state.capitalUSD/NET_RULES.slots;
  return {tradable:c?.tradable===true,deviate:num(c?.raw?.order_price_deviate),multiplier:num(c?.contractSizeBase),step:num(c?.contractStep)??1,min:num(c?.minContracts)??1,
   ordersLimit:num(c?.raw?.orders_limit),slotUSD:slot};
 }
 async #settle(prev,rows,t){
  const s=this.state,slot=s.capitalUSD/NET_RULES.slots,done=[];
  for(const c of prev.coins){
   if(!c.levels?.length)continue;
   const k=rows.get(c.symbol),i=k?k.findIndex(r=>r[0]===prev.t):-1;
   if(i<0){s.missedBars++;continue}
   const bar=k[i],next=k[i+1]??null;
   // No later bar (delisted or not traded): the study closes at the last price less 1 %.
   const broken=!next||next[0]-bar[0]>=DAY||next[1]>bar[4]*3||next[1]<bar[4]/3;
   for(const x of c.levels){
    const adverse=x.side>0?bar[3]:bar[2];
    if(!(x.side>0?adverse<=x.price*(1-NET_COSTS.BASE.through):adverse>=x.price*(1+NET_COSTS.BASE.through)))continue;
    done.push({symbol:c.symbol,rank:c.rank??null,side:x.side,key:x.key,bar:prev.t,open:c.open,atr:c.atr,up:c.up??null,pick:c.pick?.includes(x.side)===true,pickLong:x.side>0&&(c.pickLong??c.pick?.includes(1)===true),price:x.price,adverse,
     exit:broken?bar[4]*(1-x.side*.01):next[1],exitAt:broken?t:next[0],broken,deviate:c.deviate??null,readyLagMs:prev.readyAt-prev.t,
     // The order sizes of the real account at which this one can be placed at all (its minimum order).
     fits:c.tradable!==false&&c.multiplier>0?SIZES.filter(k=>netContracts({notional:slot*k*netSizeOf(x.side),price:x.price,multiplier:c.multiplier,step:c.step,min:c.min})>0):[]});
   }
  }
  const funding=new Map();
  for(const symbol of new Set(done.map(x=>x.symbol)))try{funding.set(symbol,await this.market.funding(symbol,{limit:100}))}catch{}
  for(const x of done){
   const f=funding.get(x.symbol);
   const at=f?.find(r=>Math.abs(r.t-x.exitAt)<60_000)?.rate??0;
   const day=f?f.filter(r=>r.t>=x.bar-DAY-60_000&&r.t<x.bar-60_000).reduce((a,r)=>a+r.rate,0):null;
   const args={side:x.side,price:x.price,adverse:x.adverse,exit:x.exit,notional:slot,funding:x.broken?0:at};
   // funding24h is a note for the review, never a filter (Neon and Claude, 2026-12-22): fixed before the first trade.
   s.trades.push({...x,net:r4(netFill(args,NET_COSTS.BASE)),harsh:(v=>v===null?null:r4(v))(netFill(args,NET_COSTS.HARSH)),
    funding:f?at:null,funding24h:day,fundTag:day===null?null:x.side*day>=FUND_TAG-1e-10});
  }
  if(s.trades.length>MAX_TRADES)s.trades=s.trades.slice(-MAX_TRADES);
 }
 status({recent=50,scale=.25}={}){
  const s=this.state,cap=s.capitalUSD,harsh=l=>l.filter(x=>x.harsh!==null).map(x=>({...x,net:x.harsh}));
  const size=SIZES.includes(scale)?scale:.25,
   // Trades from before the list was longer carry no rank: all of them were among the 40.
   study=s.trades.filter(x=>(x.rank??1)<=NET_RULES.studyN),
   allLong=s.trades.filter(x=>x.side>0),
   // What the real account would have had: the orders it picks and can place, up to its limit of fills in one bar.
   fit=netCapped(s.trades.filter(x=>x.pick&&x.fits?.includes(size))),
   fitLong=netCapped(s.trades.filter(x=>x.side>0&&(x.pickLong??x.pick)&&x.fits?.includes(size)),{longOnly:true});
  const planned=s.round?.coins.filter(c=>c.levels?.length)??[];
  return {ok:true,startedAt:s.startedAt,capitalUSD:cap,slotUSD:cap/NET_RULES.slots,universe:s.universe?{month:s.universe.month,symbols:s.universe.symbols}:null,
   round:s.round?{t:s.round.t,readyAt:s.round.readyAt,coins:planned.length,orders:planned.reduce((a,c)=>a+c.levels.length,0),picked:planned.filter(c=>c.pick?.length).length,
    pickedLong:planned.filter(c=>c.pickLong).length,
    skipped:s.round.coins.filter(c=>c.skip).map(c=>({symbol:c.symbol,reason:c.skip}))}:null,
   nextAt:netBarOf(this.now())+NET_BAR,rounds:s.rounds,missedBars:s.missedBars,error:s.error,
   all:netStats(s.trades,cap),allHarsh:netStats(harsh(s.trades),cap),allLong:netStats(allLong,cap),allLongHarsh:netStats(harsh(allLong),cap),
   study:netStats(study,cap),studyHarsh:netStats(harsh(study),cap),
   coins:NET_RULES.topN,studyCoins:NET_RULES.studyN,fitScale:size,fit:netStats(fit,cap),fitHarsh:netStats(harsh(fit),cap),
   fitLong:netStats(fitLong,cap),fitLongHarsh:netStats(harsh(fitLong),cap),
   tagged:netStats(s.trades.filter(x=>x.fundTag),cap),recent:s.trades.slice(-recent).reverse()};
 }
}
