// 깊은 지정가 단타 (Sung 2026-12-26 "매매에 관련한 모든 내용, 조건들을 하나하나 세심하게 따져가면서 …", then "가상 기록 시작"; research/deep_limit_scalp.md):
// the pure rules of a paper ledger. After a 5m reversal signal a limit order waits 6 % further along the move for an hour. Filled once, no
// averaging in; sold at +8 % or after two hours. It counts only while the 4H trend of BTC is flat.
//
// The signals are those of the four-year study: the server's scan finds the candidates (its settings are the looser ones of the real account) and
// each is judged again here with the detector's own defaults, the 4H trends and the score of the study. No network, no order, no file in this module.
//
// Beside it, on the same signals (Sung 2026-12-28 "나란히 기록해줘"): the same money in two orders, 6 % and 8 % away, each sold in thirds after one, two and
// three hours, or all of it at its own +8 % (deepSplit…).
import {detectScalpReversal,fourHourTrend,scoreScalpSetup,trendAllows,SCALP_SCORE_DEFAULTS,SCALP_SCORE_TIERS} from './scalp_reversal.mjs';
import {sessionOfTs} from './daily_backtest.mjs';
import {replayNetRR} from './long_backtest.mjs';

export const DEEP_BAR=300_000,DEEP_MIN=60_000,DEEP_HOUR=3_600_000,DEEP_DAY=86_400_000,DEEP_4H=14_400_000;
/** offsetPct: how far past the open after the signal the order waits, waitBars: for how long. tpPct: net, holdBars: from the bar of the fill.
 * share: of the account, one trade; slots: at a time. cooldownMin: one signal a coin an hour. lossCooldownMin / dailyLosses / dayStopPct: as the
 * real account's scalp. touchBp: how far beyond the order a traded price must go before the order counts as filled. */
export const DEEP_RULES=Object.freeze({minScore:70,shortMinScore:75,offsetPct:6,waitBars:12,tpPct:8,holdBars:24,share:1/3,slots:3,cooldownMin:60,
 lossCooldownMin:120,dailyLosses:2,dayStopPct:10,touchBp:3,btcTrend:'range'});
/** Shares of the price. maker: the fee of the resting order, paid: of a market order, plan + reserve: what the target adds so that +8 % is net,
 * tpSlip / timeSlip: how much worse than the target, and than the open after two hours, it sells (measured on the real account's trades). */
export const DEEP_COSTS=Object.freeze({maker:.0002,paid:.00047,plan:.0006,reserve:.0004,tpSlip:.0006,timeSlip:.0012});
/** When the paper trades are looked at again, written down on 2026-12-26 before the first one: at `trades` of them, whether the sum is a gain and one
 * trade is worth `avgPct` or more on average (what it was worth in the months the rule was not chosen on). */
export const DEEP_REVIEW=Object.freeze({trades:20,avgPct:.75});
/** The second shape: half of the amount at each of offsetsPct, a third of each half sold at each of holdBars after its own fill. All else as DEEP_RULES. */
export const DEEP_SPLIT=Object.freeze({offsetsPct:Object.freeze([6,8]),holdBars:Object.freeze([12,24,36])});
/** The same for the second shape, written down on 2026-12-28 before its first trade. avgPct: of the whole amount, of which only a part may have been filled. */
export const DEEP_SPLIT_REVIEW=Object.freeze({trades:20,avgPct:.7});

/** Why the scan left a coin out that says nothing about the signal: the real account's own money, positions and orders, what is judged again here (score,
 * trend), a price or a book it could not read just then (the candles are read again here), or a price that had already run on, which an order further down
 * waits for anyway. Every other reason (spread, funding, news, BTC shock, short
 * squeeze …) holds here too. */
const KEPT=new Set(['PAPER_ONLY','DELISTING_SOON','ACCOUNT_MARGIN_RESERVE','NO_BALANCE','DAILY_LOSS_LIMIT','QUANTITY_BELOW_MINIMUM','DIRECTION_PREFERENCE','MARGIN_SETUP_FAILED','MAX_OPEN_POSITIONS',
 'MAX_SAME_SIDE','SYMBOL_ALREADY_HELD','SYMBOL_HELD_BY_OTHER_STRATEGY','SYMBOL_LOSS_COOLDOWN','PENDING_CANCEL_ORDERS','LADDER_BELOW_MINIMUM','LADDER_SHORT_BELOW_MINIMUM','MANUAL_FIRST',
 'TREND_4H_NOT_FLAT','B_GRADE_LONG_BLOCKED','B_GRADE_SHORT_BLOCKED','SCORE_BELOW_MINIMUM','EU_SESSION_AGAINST_TREND','EU_SESSION_SHORT_MIN_SCORE','PRICE_DRIFT','ENTRY_AT_OR_BEYOND_STOP','ENTRY_SETUP_FAILED','ENTRY_REJECTED','UNKNOWN',
 'UNRESOLVED_ORDER_STATE','PAPER_INTERRUPTED','GATE_SYNC_PAUSED','BINGX_POSITION_MODE_UNKNOWN','PRICE_UNAVAILABLE','BOOK_UNAVAILABLE']);
const num=v=>v===null||v===undefined||v===''||!Number.isFinite(Number(v))?null:Number(v);
export const deepId=r=>`${r.symbol}|${r.direction}|${Number(r.barAt)}`;
/** One line of the scan's log -> is it a candidate? null when it is, else why not. A signal looked at again later (recheckedAt) is not a new one. */
export function deepCandidate(r){
 if(!r||!['MOVE_REVERSAL','ZONE_REVERSAL'].includes(r.kind)||r.trigger&&r.trigger!=='SCAN'||r.recheckedAt)return 'OTHER_KIND';
 const at=Number(r.barAt);
 if(!/^[A-Z0-9]+USDT$/.test(r.symbol??'')||!['LONG','SHORT'].includes(r.direction)||!(at>0)||at%DEEP_BAR!==0)return 'MALFORMED';
 if(!r.entered&&!r.reason)return 'UNDECIDED';
 return r.reason&&!KEPT.has(r.reason)?String(r.reason):null;
}

// Rows: [openTime,open,high,low,close,baseVolume,closeTime,quoteVolume], oldest first (GateMarketData.klines).
/** The 4H trend at `at` from candles closed by then, as the study read it: the last 300. */
export const deepTrend=(rows4h,at)=>fourHourTrend((rows4h??[]).filter(r=>r[0]+DEEP_4H<=at).slice(-300),at);
/** The candidate judged by the detector's own defaults on the 60 candles before `at`, the open after the signal. {ok, det, open} or {ok:false, skip};
 * null while its own candle or the one after it is not there yet. */
export function deepDetect({rows,symbol,direction,at}){
 const open=rows.find(r=>r[0]===at)?.[1];if(!(open>0))return null;
 const before=rows.filter(r=>r[0]<at&&r[0]>=at-60*DEEP_BAR);
 // The candle of the signal itself may come late; one missing further back never will.
 if(before.at(-1)?.[0]!==at-DEEP_BAR)return null;
 if(before.length!==60)return {ok:false,skip:'CANDLES_MISSING'};
 const det=detectScalpReversal(before,{symbol,now:at+1000,interval:'5m'});
 if(!det.ok||det.direction!==direction)return {ok:false,skip:'NOT_STRICT',why:det.ok?'OTHER_SIDE':det.reasons[0]};
 return {ok:true,det,open};
}
/** The score of the study (no order flow, no whales: the four years have none) and what it rules out. {ok, score, ...} or {ok:false, skip}. */
export function deepScore({det,open,at,trend4h,btcTrend4h}){
 const netRR=replayNetRR(det,open);if(netRR===null)return {ok:false,skip:'BEYOND_STOP'};
 const {score}=scoreScalpSetup({direction:det.direction,evidence:det.evidence,trend4h,btcTrend4h,netRR,config:{minScore:DEEP_RULES.minScore,scoreTiers:SCALP_SCORE_TIERS,highScore:SCALP_SCORE_DEFAULTS.highScore}});
 if(score<DEEP_RULES.minScore)return {ok:false,skip:'SCORE_LOW',score};
 if(sessionOfTs(at)==='EUROPE'&&trend4h!==null&&trend4h!=='range'&&!trendAllows(det.direction,trend4h))return {ok:false,skip:'EU_AGAINST_TREND',score};
 if(det.direction==='SHORT'&&score<DEEP_RULES.shortMinScore)return {ok:false,skip:'SHORT_SCORE_LOW',score};
 return {ok:true,score,netRR};
}

/** The order as Gate.io would take it: on the price grid (never closer than asked), a whole number of contracts. {limit, qty, usd} or {skip}. contract:
 * {tickSize, contractSizeBase, contractStep, minContracts, deviate}. deviate: how far from the mark price the venue takes an order at all. */
export function deepOrder({open,direction,usd,contract={},offsetPct=DEEP_RULES.offsetPct}){
 const d=direction==='LONG'?1:-1,raw=open*(1-d*offsetPct/100),tick=num(contract.tickSize),grid=tick>0?(d>0?Math.floor(raw/tick+1e-9):Math.ceil(raw/tick-1e-9))*tick:raw,limit=tick>0?+grid.toPrecision(12):raw;
 if(!(limit>0))return {skip:'TOO_SMALL_PRICE'};
 const deviate=num(contract.deviate);if(deviate!==null&&Math.abs(limit/open-1)>deviate)return {skip:'PRICE_LIMIT'};
 const mult=num(contract.contractSizeBase),step=num(contract.contractStep)||1;if(!(mult>0))return {limit,qty:null,usd};
 const qty=Math.floor(usd/(limit*mult)/step+1e-9)*step;if(!(qty>=Math.max(step,num(contract.minContracts)||0)))return {skip:'TOO_SMALL'};
 return {limit,qty,usd:qty*mult*limit};
}
/** How far a traded price has to go for a resting order to be filled for certain: past it by a price step or by touchBp, whichever is more. Orders are
 * filled in order of price, so once the coin has traded beyond ours, ours is gone, all of it. A mere touch does not count. */
export const deepTouch=(limit,direction,tick=null)=>{const by=Math.max(limit*DEEP_RULES.touchBp/1e4,num(tick)??0);return direction==='LONG'?limit-by*(1-1e-9):limit+by*(1-1e-9)};
/**
 * One order from its candles, as of `now`: waiting, gone after an hour, held, closed. Worked out from closed 5m candles of traded prices alone, so a restart
 * or a late look changes nothing. at: the open the order counts from. placedAt: when a real order could have been there (the scan needs some seconds); the
 * first five minutes are read minute by minute (rows1m, null: not read yet) and count from the first whole minute after it.
 * net and its parts are shares of the amount. out: from when its place is free again. holdBars: how long it is held at most, from the candle of the fill.
 */
export function deepTrade({rows,rows1m=null,funding=[],at,placedAt=at,direction,limit,tick=null,now,holdBars=DEEP_RULES.holdBars,costs=DEEP_COSTS}){
 const R=DEEP_RULES,d=direction==='LONG'?1:-1,past=deepTouch(limit,direction,tick),end=at+R.waitBars*DEEP_BAR,adv=r=>d>0?r[3]:r[2],fav=r=>d>0?r[2]:r[3],hit=r=>d*(adv(r)-past)<=0;
 const bars=rows.filter(r=>r[0]>=at&&r[1]>0),closed=bars.filter(r=>r[0]+DEEP_BAR<=now),wait=closed.filter(r=>r[0]<end);
 let fill=null,first=null;
 for(const r of wait){
  if(!hit(r))continue;
  if(r[0]===at){
   if(rows1m===null)return {status:'WAIT',needs1m:true};
   first=rows1m.find(m=>m[0]>=placedAt&&m[0]<at+DEEP_BAR&&m[1]>0&&hit(m))??null;if(!first)continue;
  }
  fill=r;break;
 }
 if(!fill){
  const best=wait.reduce((a,r)=>Math.max(a,d*(1-adv(r)/firstOpen(bars,at))),0);
  // Over only when the last candle of the hour is there, or can no longer be expected.
  if(now>=end&&(closed.some(r=>r[0]>=end-DEEP_BAR)||now>=end+30*DEEP_MIN))return {status:'EXPIRED',reachedPct:100*best};
  return {status:'WAIT',reachedPct:100*best,until:end};
 }
 const dead=fill[0]+holdBars*DEEP_BAR,target=limit*(1+d*(costs.plan+costs.reserve+R.tpPct/100))/(1-d*costs.plan);
 let exit=null,exitAt=null,out=null,reason=null,worst=0,last=fill;
 for(const r of bars){
  if(r[0]<fill[0])continue;
  if(r[0]>=dead){exit=r[1]*(1-d*costs.timeSlip);exitAt=r[0];out=r[0]+DEEP_BAR;reason='TIME';break}
  if(r[0]+DEEP_BAR>now)break;
  last=r;worst=Math.min(worst,d*(adv(r)/limit-1));
  // In the candle of the fill the high may have come first: only its close counts.
  if(d*((r===fill?r[4]:fav(r))-target)>=0){exit=target*(1-d*costs.tpSlip);exitAt=r[0];out=r[0]+DEEP_BAR;reason='TP';break}
 }
 // Nothing has traded for half an hour after the two hours: gone from the venue. The last price, 1 % worse.
 if(!reason&&now>=dead+30*DEEP_MIN){exit=last[4]*(1-d*.01);exitAt=dead;out=dead+DEEP_BAR;reason='GONE'}
 const done=reason!==null,mark=done?exit:last[4],until=done?exitAt:now,paid=funding.filter(f=>f.t>fill[0]&&f.t<=until).reduce((a,f)=>a+f.rate,0);
 const move=d*(mark/limit-1),fund=-d*paid,cost=costs.maker+costs.paid*mark/limit;
 return {status:done?'CLOSED':'OPEN',entry:limit,fillAt:fill[0],filledMinute:first?.[0]??null,throughPct:100*d*(1-adv(first??fill)/limit),barUSD:Math.round(num(fill[7])??0),target,endAt:dead,
  mark,exit,exitAt,out,reason,move,funding:fund,cost,net:move+fund-cost,worst};
}
const firstOpen=(bars,at)=>bars.find(r=>r[0]===at)?.[1]??bars[0]?.[1]??NaN;

/** `qty` contracts sold in n parts: as even as they go, what is left over in the middle, or first and last, so that the time held on average stays the same.
 * unit: the smallest number that can be sold; an odd rest goes with the last part. A part that gets nothing is left out. Shares of the whole. */
export function deepParts(qty,unit=1,holds=DEEP_SPLIT.holdBars){
 const n=holds.length;if(qty===null)return holds.map(holdBars=>({holdBars,qty:null,share:1/n}));
 const all=Math.floor(qty/unit+1e-9),each=Math.floor(all/n),left=all-each*n,extra=left===1?[(n-1)/2|0]:left===2?[0,n-1]:[];
 const parts=holds.map((holdBars,i)=>({holdBars,qty:(each+(extra.includes(i)?1:0))*unit})).filter(p=>p.qty>0);
 parts.at(-1).qty+=qty-all*unit;return parts.map(p=>({...p,share:p.qty/qty}));
}
/** The two orders of the second shape, for the amount of one trade: {usd, legs:[{offsetPct, limit, usd, qty, parts}]}, or {skip} when the venue takes neither. */
export function deepSplitOrder({open,direction,usd,contract={}}){
 const {offsetsPct}=DEEP_SPLIT,legs=[],left=[];
 for(const offsetPct of offsetsPct){
  const o=deepOrder({open,direction,usd:usd/offsetsPct.length,contract,offsetPct});
  if(o.skip)left.push({offsetPct,skip:o.skip});else legs.push({offsetPct,...o,parts:deepParts(o.qty,Math.max(num(contract.contractStep)||1,num(contract.minContracts)||0))});
 }
 return legs.length?{usd:legs.reduce((a,l)=>a+l.usd,0),legs,...(left.length?{left}:{})}:{skip:left[0].skip};
}
/**
 * What became of them: every part is an order of its own (deepTrade) with the price of its leg and its own time to be sold. The shape has one place in the
 * account and one result: net and its parts are shares of the whole amount, filled or not. Over once all that was filled is sold and nothing waits any more;
 * its place is free from then on (out), so what is decided at a moment never hangs on what comes later. filled: the share of the amount that was bought.
 */
export function deepSplitTrade({legs,at,...o}){
 const all=legs.reduce((a,l)=>a+l.usd,0),done=legs.map(l=>({leg:l,parts:l.parts.map(p=>({part:p,t:deepTrade({...o,at,limit:l.limit,holdBars:p.holdBars})}))})),every=done.flatMap(l=>l.parts.map(p=>p.t));
 if(every.some(t=>t.needs1m))return {status:'WAIT',needs1m:true};
 const got=done.flatMap(l=>l.parts.filter(p=>p.t.fillAt).map(p=>({t:p.t,w:l.leg.usd/all*p.part.share}))),end=at+DEEP_RULES.waitBars*DEEP_BAR;
 if(!got.length)return {status:every.every(t=>t.status==='EXPIRED')?'EXPIRED':'WAIT',reachedPct:every[0].reachedPct,until:end};
 const sum=f=>got.reduce((a,x)=>a+x.w*f(x.t),0),open=got.filter(x=>x.t.status==='OPEN'),closed=got.filter(x=>x.t.status==='CLOSED'),over=!open.length&&every.every(t=>t.status==='CLOSED'||t.status==='EXPIRED'),kinds=new Set(closed.map(x=>x.t.reason));
 return {status:over?'CLOSED':'OPEN',filled:sum(()=>1),fillAt:Math.min(...got.map(x=>x.t.fillAt)),endAt:open.length?Math.min(...open.map(x=>x.t.endAt)):null,
  exitAt:over?Math.max(...closed.map(x=>x.t.exitAt)):null,out:over?Math.max(...closed.map(x=>x.t.out),...(got.length<every.length?[end]:[])):null,reason:over?(kinds.size===1?[...kinds][0]:'MIXED'):null,
  move:sum(t=>t.move),funding:sum(t=>t.funding),cost:sum(t=>t.cost),net:sum(t=>t.net),worst:sum(t=>t.worst),
  legs:done.map(({leg,parts})=>{const f=parts[0].t;return {offsetPct:leg.offsetPct,limit:leg.limit,usd:leg.usd,...(f.fillAt?{status:parts.every(p=>p.t.status==='CLOSED')?'CLOSED':'OPEN',fillAt:f.fillAt,filledMinute:f.filledMinute,throughPct:f.throughPct,barUSD:f.barUSD,target:f.target,
   parts:parts.map(({part:p,t})=>({holdBars:p.holdBars,share:p.share,status:t.status,endAt:t.endAt,mark:t.mark,exit:t.exit,exitAt:t.exitAt,reason:t.reason,net:t.net}))}:{status:f.status,reachedPct:f.reachedPct})}})};
}

const kstDay=t=>Math.floor((t+9*DEEP_HOUR)/DEEP_DAY);
/**
 * Which filled orders the account had a place for, in the order they were filled (the larger move first when it is the same candle): three at a time, one a
 * coin, two hours off a coin after a loss and no third loss of a coin in a day, no new one once the day has lost 10 % of the capital from its best point.
 * Always worked out from all orders again: nothing to remember, nothing to lose in a restart. orders: [{id, symbol, move, usd, trade}] -> Map id -> null
 * (taken) or the reason. capital: USD.
 */
export function deepBook(orders,{capital,rules=DEEP_RULES}={}){
 const verdict=new Map(),active=[],lastLoss=new Map(),losses=new Map();let eq=0,day=-1,high=0,stopped=false;
 const settle=t=>{
  for(;;){
   let k=-1;for(let i=0;i<active.length;i++)if(active[i].trade.out!==null&&active[i].trade.out<=t&&(k<0||active[i].trade.out<active[k].trade.out))k=i;
   if(k<0)return;
   const o=active.splice(k,1)[0],pnl=o.trade.net*o.usd,on=kstDay(o.trade.out);
   if(on!==day){day=on;high=eq;stopped=false}
   eq+=pnl;if(eq>high)high=eq;
   if(rules.dayStopPct>0&&high-eq>=rules.dayStopPct/100*capital)stopped=true;
   if(pnl<=0){lastLoss.set(o.symbol,o.trade.out);const key=o.symbol+'|'+on;losses.set(key,(losses.get(key)??0)+1)}
  }
 };
 for(const o of orders.filter(o=>o.trade?.fillAt).sort((a,b)=>a.trade.fillAt-b.trade.fillAt||b.move-a.move||(a.id<b.id?-1:1))){
  const t=o.trade.fillAt,on=kstDay(t);settle(t);
  if(on!==day){day=on;high=eq;stopped=false}
  const why=stopped?'DAY_STOP':active.some(a=>a.symbol===o.symbol)?'SAME_COIN':active.length>=rules.slots?'SLOTS_FULL':t-(lastLoss.get(o.symbol)??-Infinity)<rules.lossCooldownMin*DEEP_MIN?'LOSS_COOLDOWN'
   :(losses.get(o.symbol+'|'+on)??0)>=rules.dailyLosses?'COIN_DAY_LOSSES':null;
  verdict.set(o.id,why);if(!why)active.push(o);
 }
 return verdict;
}
/** Taken orders -> the figures of the page and the report; capital: the account in USD, never compounded. */
export function deepStats(orders,{capital}){
 const list=orders.filter(o=>o.trade.status==='CLOSED').sort((a,b)=>a.trade.out-b.trade.out||(a.id<b.id?-1:1)),days=new Map();let sum=0,peak=0,mdd=0,gain=0,loss=0,wins=0,worst=null;
 for(const o of list){
  const x=o.trade.net*o.usd;sum+=x;if(x>0){wins++;gain+=x}else loss-=x;
  peak=Math.max(peak,sum);mdd=Math.max(mdd,peak-sum);worst=worst===null?x:Math.min(worst,x);days.set(kstDay(o.trade.out),(days.get(kstDay(o.trade.out))??0)+x);
 }
 const n=list.length,open=orders.filter(o=>o.trade.status==='OPEN');
 return {trades:n,wins,winPct:n?100*wins/n:null,netUSD:sum,netPct:capital>0?100*sum/capital:null,avgPct:n?100*list.reduce((a,o)=>a+o.trade.net,0)/n:null,profitFactor:loss>0?gain/loss:null,
  maxDrawdownUSD:mdd,worstUSD:worst,worstDayUSD:days.size?Math.min(...days.values()):null,takeProfits:list.filter(o=>o.trade.reason==='TP').length,open:open.length,openUSD:open.reduce((a,o)=>a+o.trade.net*o.usd,0)};
}
