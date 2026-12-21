// A single chronological, cash-conserving research account. Entries use the next open, guards only completed
// observations. Quantities are multiples of the contract grid. Orders never leave this module.
import {BAR,DAY,KST} from './gate_history.mjs';
import {HOUR,lowerBound,lastSettled} from './history_signals.mjs';
import {replaySizing} from './daily_backtest.mjs';
import {ladderSpacing,ladderReserve,ladderNextAdd,ladderZoneBoost,ladderTpPrice,shouldDelayLadderAdd} from './scalp_ladder.mjs';

const sign=n=>n>0?1:n<0?-1:0;
const count=(o,k)=>{o[k]=(o[k]||0)+1};
const sum=a=>a.reduce((x,y)=>x+y,0);
const gridDown=(q,lot)=>Math.floor(q/lot+1e-9)*lot;
const known=n=>Number.isFinite(n);
const kst=t=>new Date(t+KST).toISOString().slice(0,10);
const slip=(px,d,bps,tick)=>{const raw=px*(1+d*bps/10000)/tick;return (d>0?Math.ceil(raw-1e-8):Math.floor(raw+1e-8))*tick};
const direction=d=>d>0?'LONG':'SHORT';
export function adjustUnits(steps,index,mult){
 if(mult===2)return ladderZoneBoost(steps,index).units;
 if(!(mult>1))return steps;
 const u=steps.slice();let remaining=u[index]*(mult-1);
 for(let j=u.length-1;j>index&&remaining>0;j--){
  const n=Math.min(u[j],remaining);u[j]-=n;u[index]+=n;remaining-=n;
 }
 while(u.length>index+1&&u.at(-1)<=1e-9)u.pop();
 return u;
}
export function historyScore(s,c){
 let score=s.score;
 for(const [key,weight] of Object.entries(c.weights||{}))score-=(1-weight)*(s.points[key]||0);
 return Math.max(0,Math.min(100,score));
}
function eligible(s,c,score){
 if(score<c.minScore)return 'SCORE';
 if(s.d<0&&c.blockBShort&&score<(c.scoreTiers['B+']??75))return 'SHORT_GRADE';
 if(!c.sides.includes(s.direction))return 'SIDE';
 if(s.session==='EUROPE'&&((c.euBlockCounterTrend&&s.trend*s.d<0)||(s.d<0&&score<c.euShortMinScore)))return 'EUROPE';
 if(s.move<(s.d<0?c.shortMinMovePct:c.longMinMovePct))return 'MOVE';
 if(c.requireZone&&s.move<3.5&&!s.zone)return 'ZONE';
 if(c.zoneOnly&&!s.zone)return 'ZONE';
 if(c.align==='4h'&&s.trend!==s.d)return 'TREND';
 if(c.align==='1h'&&!(s.hourly*s.d>0))return 'TREND';
 if(c.align==='1d'&&!(s.daily*s.d>0))return 'TREND';
 if(c.align==='multi'&&!(s.hourly*s.d>0&&s.trend===s.d&&s.daily*s.d>0))return 'TREND';
 if(c.align==='btc'&&s.btcTrend!==s.d)return 'BTC_TREND';
 if(c.align==='noCounter'&&(s.trend*s.d<0||s.btcTrend*s.d<0))return 'COUNTER';
 if(c.btcShock&&(s.btcHour==null||Math.abs(s.btcHour)>=c.btcShock))return 'BTC_SHOCK';
 if(c.minVol&&!(s.vol>=c.minVol))return 'VOLUME';
 if(c.minRR&&!(s.rr>=c.minRR))return 'RR';
 if(c.minTurn&&!(s.turnover>=c.minTurn))return 'TURNOVER';
 if(c.maxRank&&s.rank>c.maxRank)return 'RANK';
 if(c.minQuoteDay&&!(s.quoteDay>=c.minQuoteDay))return 'VOLUME_DAY';
 if(c.minBody&&!(s.body>=c.minBody))return 'BODY';
 if(c.flow&&(s.flow==null||s.flow*s.d<0))return 'FLOW';
 if(c.fundingGuard&&(s.rate==null||s.rate*s.d>=.001))return 'FUNDING';
 if(c.session&&s.session!==c.session)return 'SESSION';
 if(c.noWeekend&&s.weekend)return 'WEEKEND';
 if(c.regime&&!(known(s.btcMonth)&&Math.abs(s.btcMonth)<10))return 'REGIME';
 return null;
}
function makeCandidates(tape,c,skips,cool,end){
 const out=[];
 for(const s of tape.events){
  const score=historyScore(s,c),why=eligible(s,c,score);
  if(why){count(skips,why);continue}
  let d=s.d;
  if(c.follow==='always'||(c.follow==='regime'&&known(s.btcMonth)&&Math.abs(s.btcMonth)>=10&&sign(s.btcMonth)===-d))d=-d;
  if(c.follow==='pullback'&&!(s.trend===d&&s.hourly*d<0)){count(skips,'PULLBACK');continue}
  const ms=tape.ms??BAR,delay=((c.delayBars||0)*BAR+(c.delayMinutes||0)*60000)/ms,m=s.market,j=s.i+delay,at=s.at+delay*ms;
  if(!Number.isInteger(delay))throw Error('INCOMPATIBLE_RESOLUTION');
  if(at>=end||!(m.o[j]>0)){count(skips,'NO_OPEN');continue}
  if(c.confirm&&(!(m.c[j-1]>0)||d*(m.c[j-1]-m.o[s.i])<=0)){count(skips,'CONFIRM');continue}
  if(c.follow==='breakout'){
   if(!delay||!(s.d>0?m.c[j-1]<m.l[s.i-1]:m.c[j-1]>m.h[s.i-1])){count(skips,'BREAKOUT');continue}
   d=-s.d;
  }
  if(at-(cool.get(s.symbol)??-Infinity)<c.cooldownHours*HOUR){count(skips,'SIGNAL_COOLDOWN');continue}
  cool.set(s.symbol,at);
  out.push({s,score,d,at,j});
 }
 return out;
}
export function historyConfig(base,variant={}){
 return {longMinMovePct:0,zoneBoost:2,zoneLevels:true,scale:1,cooldownHours:1,slipBps:3,feeBps:6,
  dailyRealizedLossPct:10,maxTotalMarginPct:60,...base,...variant};
}
// Replays retain the executor's configured TP trigger (c.takerRate), but must
// expense the contract's published costs. Stress multipliers are relative to
// the six-basis-point control. No account tier or historical fee is inferred.
export const hasContractRate=asset=>Number.isFinite(asset?.taker)&&asset.taker>0&&asset.taker<.01;
function fillRate(c,asset){
 return c.contractTaker&&hasContractRate(asset)?asset.taker*(c.feeBps/6):c.feeBps/10000;
}
export function entryBudget({base,room,score,s,d,c}){
 const {sizeMult,grade}=replaySizing(score,s.session,c,direction(d));
 const side=c.sideMult?.[direction(d)]??1;
 const factor=Math.min(1,c.capShare*sizeMult*side);
 const riskPerDollar=ladderReserve({totalMarginUSD:10000,leverage:s.lev,finalLineRoePct:c.finalLineRoePct,
  takerRate:fillRate(c,s.market?.asset),reservePct:Math.max(c.reservePct,2*c.slipBps/10000+c.fundingRate)}).riskUSD/10000;
 const raw=Math.max(0,base*c.maxMarginPct/100*factor*c.scale*(c.entryScale?.(s.at)??1)*(c.signalScale?.(s,grade)??1));
 const full=Math.min(raw,room,c.coinRiskPct?base*c.coinRiskPct/100/riskPerDollar:Infinity);
 // A reduced last step must never redistribute its unused budget to earlier orders.
 const unit=full/(c.unitDivisor??sum(c.steps)),units=c.steps.slice(0,c.maxStages??c.steps.length);
 const total=unit*sum(units);
 return {unit,units,total,grade,risk:total*riskPerDollar,rate:riskPerDollar};
}
function configureExit(p,c){
 const {qty,avg,d,lev,asset}=p;
 const full=p.step===p.units.length&&p.step>1;
 const line=full?(c.fullStepFinalLineRoePct||c.finalLineRoePct):c.finalLineRoePct;
 // Replaced after the first actual add. No change to spacing or reserved size.
 const guard=p.step===1&&c.firstStopRoe>0?Math.min(line,c.firstStopRoe):line;
 p.stop=avg*(1-d*guard/(100*lev));
 const stage=c.stageExits?.[p.step-1];
 p.partialPct=stage?.partialPct??c.partialPct;
 if(stage)p.trail=stage.trailPct;
 p.target=ladderTpPrice({direction:p.direction,avg,takerRate:c.takerRate,tpNetPct:stage?.tpNetPct??c.tpNetPct,reservePct:c.reservePct});
 p.target=slip(p.target,d,0,asset.tick);
 p.deadline=Math.min(p.at+c.maxHoldMin*60000,full&&c.fullStepMaxHoldMin>0?p.lastTime+c.fullStepMaxHoldMin*60000:Infinity);
 p.level=null;p.zone=false;p.bucket=null;
 p.margin=qty*avg/lev;
}
function levelAt(p,c,t){
 const bucket=Math.floor(t/(4*HOUR));
 if(p.bucket===bucket)return;
 p.bucket=bucket;
 const zones=c.zoneLevels&&p.market.zones?p.market.zones(t,p.direction):[];
 if(zones.length){
  const n=ladderNextAdd({direction:p.direction,lastFill:p.last,spacingPct:p.spacing,zones});
  p.level=n.level;p.zone=Boolean(n.zone);
 }else{p.level=p.last*(1-p.d*p.spacing/100);p.zone=false}
}
function touches(s,d,x){return d*(s-x)<=0}
function guardedAdd(p,c,t,j,ms){
 if(c.firstWaitMin&&p.step===1&&t<p.at+c.firstWaitMin*60000)return 'FIRST_WAIT';
 const market=p.market.parent??p.market;
 j=Math.floor((t-market.start)/BAR);
 // Only the previously closed 5m candle can confirm a fourth order. Require it
 // to have opened after step 3, including in the minute replay.
 if(c.confirmFourth&&p.step===3){
  const open=market.o[j-1],close=market.c[j-1];
  if(market.start+(j-1)*BAR<p.lastTime+ms||!(open>0&&close>0&&p.d*(close-open)>0))return 'FOURTH';
 }
 if(c.delayAdverse&&p.step+1>=c.delayMinStep){
  const {o,h,l,c:close,delta}=market;
  const cv=delta?.[j-1];
  if(shouldDelayLadderAdd({direction:p.direction,filled:p.step,minStep:c.delayMinStep,
    bar:[t-BAR,o[j-1],h[j-1],l[j-1],close[j-1]],orderflow:c.addFlow&&cv!=null&&cv!==-32768?{ok:true,cvd:{lastDeltaNorm:cv/10000}}:null}).delay)return 'ADVERSE';
 }
 if(p.step+1>=3){
  if(c.addFunding){const f=lastSettled(p.market.funding,t);if(f==null||p.d*f>=.001)return 'ADD_FUNDING'}
  if(c.addTrend){const tr=p.market.trend?.(t);if((p.d>0&&tr==='down')||(p.d<0&&tr==='up'))return 'ADD_TREND'}
  if(c.addShock){
   const m=market;
   if(j<7||!m.c[j-7]||p.d*(m.c[j-1]/m.c[j-7]-1)<-c.addShock/100)return 'ADD_SHOCK';
  }
 }
 return null;
}
function stepQuantity(dollars,lev,px,asset){
 const q=gridDown(dollars*lev/px,asset.lot);
 return q+1e-12>=asset.minQty&&q*px+1e-9>=(asset.minNotional||0)?q:0;
}
function stopPx(p){
 if(!p.runner)return p.stop;
 const trail=p.peak*(1-p.d*p.trail/100);
 return p.d>0?Math.max(p.be,trail):Math.min(p.be,trail);
}
function fundingAt(p,t,c,diag,ms){
 const rows=p.market.funding;
 let charge=0;
 // Charge actual settlements on positions already held at the boundary. An exchange's +few-ms stamps
 // are normalised only here; an entry guard always consults the exact published timestamp.
 while(p.fi<rows.length&&rows[p.fi][0]<t+ms){
  const [ts,rate,mark]=rows[p.fi++];
  if(ts<t||t<=p.at)continue;
  charge+=p.d*rate*(mark||p.mark)*p.qty;count(diag,'actualFunding');
 }
 if(t>p.at&&t%(8*HOUR)===0&&!(p.fi>0&&rows[p.fi-1][0]>=t-12*HOUR)){
  charge+=c.fundingRate*p.qty*p.mark;count(diag,'estimatedFunding');
 }
 return charge;
}
const unreal=p=>p.d*(p.mark-p.avg)*p.qty;
export function runHistoryPortfolio(tape,base,variant={},options={}){
 const job=historyStream(base,variant,{...options,until:tape.to});
 job.next();job.next(tape);return job.next(null).value;
}
// Supplying consecutive shards allows a long run under the worker's heap cap without resetting positions,
// fees, running equity, cooldowns or the current day at a month or validation boundary.
export function* historyStream(base,variant={},options={}){
 let tape=yield;
 const ms=tape.ms??BAR;
 const c=historyConfig(base,variant),capital=options.capital??1700,compound=Boolean(options.compound);
 if(!(capital>0)||!(c.scale>0)||!(c.steps?.length>0)||c.steps.some(v=>!(v>0)))throw Error('BAD_REPLAY_BUDGET');
 const skips={},diag={},adds={},trades=[],days=[],active=[],cool=new Map(),losses=new Map();
 // Optional paper-account day stop. Use the KST day of the closing fill,
 // including a close marked at the next midnight at the end of a bar.
 let peakToday=capital;
 const settled=new Map();
 const signalClock=new Map();let deferred=[],candidateCount=0;
 let cash=capital,equity=capital,peak=capital,peakAt=tape.from,mdd=0,ddUsd=0,maxRecoveryMs=0,fees=0,funding=0,tradeN=0;
 const sums={n:0,wins:0,losses:0,gain:0,loss:0,worst:0,lowPct:0,symbol:null,streak:0,maxStreak:0,step4:0,stops:0,boosts:0,forced:0,lastAt:0,lastLoss:false};
 let day=null,dayStart=capital,startCash=capital,soft=false,hard=false,edge=0,exposure=0,unresolved=0;
 function mark(t){
  equity=cash;
  for(const p of active)equity+=unreal(p);
  if(equity>=peak){maxRecoveryMs=Math.max(maxRecoveryMs,t-peakAt);peak=equity;peakAt=t}
  mdd=Math.min(mdd,100*(equity/peak-1));ddUsd=Math.min(ddUsd,equity-peak);
  day.low=Math.min(day.low,equity);day.high=Math.max(day.high,equity);
  day.peak=Math.max(day.peak,equity);day.dd=Math.min(day.dd,100*(equity/day.peak-1));
  if(!c.paperDayStop&&c.dailyRealizedLossPct>0&&cash-startCash<=-dayStart*c.dailyRealizedLossPct/100){hard=true;day.hard=true}
  if(c.dayLimit&&equity-dayStart<=-dayStart*c.dayLimit/100){hard=true;day.hard=true}
  if(c.combinedPausePct){
   soft=equity-dayStart<=-dayStart*c.combinedPausePct/100;
   if(soft)day.soft=true;
  }
  if(c.softPct){
   let negative=0;for(const p of active)negative+=Math.min(0,unreal(p));
   if(negative<=-dayStart*c.softPct/100){soft=true;day.soft=true}
   else if(negative>=-dayStart*c.softPct*.8/100)soft=false;
  }
 }
 function endDay(t){
  const pnl=equity-dayStart;
  days.push({day:kst(t-1),start:dayStart,close:equity,net:pnl,ret:pnl/dayStart,low:(day.low-dayStart)/dayStart,dd:day.dd,
   hard:day.hard,soft:day.soft,blocked:day.blocked,maxRisk:day.maxRisk,entries:day.entries,exits:day.exits});
 }
 function dailyRisk(){
  // Full-ladder reserves already include unfilled steps and round-trip costs. Never add the current
  // unrealised loss again. Subtract entry fees already expensed and anchor carry-over risk to yesterday's mark.
  let committed=0;
  for(const p of active){
   if(p.runner){committed+=Math.max(0,p.d*(p.mark-stopPx(p))*p.qty+p.mark*p.qty*(p.feeRate+c.slipBps/10000));continue}
   const openToStop=Math.max(0,p.d*(p.mark-p.stop)*p.qty+p.mark*p.qty*(p.feeRate+c.slipBps/10000));
   committed+=Math.max(openToStop,p.risk+unreal(p)-p.entryFees);
  }
  return {committed,budget:Math.max(0,dayStart-equity+committed)};
 }
 function fill(p,qty,px,feeRate,at){
  const cost=qty*px*feeRate;
  p.avg=(p.qty*p.avg+qty*px)/(p.qty+qty);p.qty+=qty;p.peakQty=Math.max(p.peakQty,p.qty);
  p.last=px;p.lastTime=at;p.step++;p.cost+=cost;p.entryFees+=cost;cash-=cost;fees+=cost;
  if(options.fills)p.fills.push([at,px,qty,p.step]);
  configureExit(p,c);
 }
 function sell(p,q,ref,t,why,limit=false){
  const firstStop=p.step===1&&!p.runner&&['STOP','STOP_GAP'].includes(why);
  if(firstStop)count(diag,'firstStop');
  const price=slip(ref,-p.d,limit?0:c.slipBps+(firstStop?c.firstStopExtraBps||0:0),p.asset.tick);
  const cost=q*price*(limit&&c.limitFeeBps!=null?c.limitFeeBps/10000:p.feeRate),gain=p.d*(price-p.avg)*q;
  cash+=gain-cost;fees+=cost;p.cost+=cost;p.gross+=gain;p.qty-=q;
  if(options.fills)p.fills.push([t,price,-q,why]);
  if(p.qty>p.asset.lot*.01){p.margin=p.qty*p.avg/p.lev;return}
  const net=p.gross-p.cost-p.funding;
  if(c.paperDayStop){
   const key=Math.floor((t+KST)/DAY);
   settled.set(key,(settled.get(key)||0)+net);
  }
  if(net<0){cool.set(p.symbol,t+c.symbolLossCooldownMin*60000);losses.set(p.symbol,1+(losses.get(p.symbol)||0))}
  day.exits++;
  sums.n++;sums.wins+=Number(net>0);sums.losses+=Number(net<0);
  sums.gain+=Math.max(0,net);sums.loss+=Math.max(0,-net);sums.worst=Math.min(net,sums.worst);
  if(100*net/p.entryDay<sums.lowPct){sums.lowPct=100*net/p.entryDay;sums.symbol=p.symbol}
  sums.streak=net<0?sums.streak+1:0;sums.maxStreak=Math.max(sums.streak,sums.maxStreak);
  sums.step4+=Number(p.step>=4);sums.stops+=Number(why.includes('STOP'));
  sums.boosts+=p.boosts;sums.forced+=Number(why==='SPLIT_MARK');sums.lastAt=t;sums.lastLoss=net<0;
  options.onExit?.(p,net,t,why);
  if(!options.summaryOnly)trades.push({symbol:p.symbol,direction:p.direction,at:p.at,exitAt:t,step:p.step,why,score:p.score,grade:p.grade,net,gross:p.gross,fee:p.cost,funding:p.funding,
   pct:100*net/p.entryDay,session:p.s.session,zoneAdds:p.boosts,hold:(t-p.at)/60000,regime:p.s.btcMonth==null?'UNKNOWN':p.s.btcMonth>10?'UP':p.s.btcMonth< -10?'DOWN':'RANGE',
   ...(options.fills?{fills:p.fills,rate:p.s.rate,rank:p.s.rank,move:p.s.move,atr:p.s.atr,volume:p.s.vol,risk:p.risk,scoreParts:p.s.points}:{} )});
  active.splice(active.indexOf(p),1);
 }
 function open(order,t){
  const {d,j,score}=order,m=order.s.market,sym=order.s.symbol;
  // Copy the candidate so other portfolios see the original leverage and price path.
  const s=c.leverageCap?{...order.s,lev:Math.min(order.s.lev,c.leverageCap(order.s))}:order.s;
  if(hard||soft||!(equity>0)){day.blocked++;return 'DAY_PAUSE'}
  if(c.entryGate){
   const reason=c.entryGate(t);
   if(reason)return reason;
  }
  if(active.some(p=>p.symbol===sym))return 'HELD';
  if((cool.get(sym)??0)>t||c.symbolDailyMaxLosses>0&&(losses.get(sym)||0)>=c.symbolDailyMaxLosses)return 'LOSS_COOLDOWN';
  if(c.afterLoss&&sums.lastLoss&&t-sums.lastAt<c.afterLoss*60000)return 'ACCOUNT_COOLDOWN';
  const partial=active.some(p=>p.step>=2&&!p.runner);
  // The executor releases count limits after partial TP, but keeps symbol and margin occupied.
  const counted=c.releaseRunnerSlots?active.filter(p=>!p.runner):active;
  if(c.maxOpen&&counted.length>=c.maxOpen||partial&&c.maxOpenWhenAdding&&counted.length>=c.maxOpenWhenAdding)return 'SLOTS';
  if(c.maxSameSide&&counted.filter(p=>p.d===d).length>=c.maxSameSide)return 'SAME_SIDE';
  if(c.freezeDepth&&active.some(p=>p.step>=c.freezeDepth&&!p.runner))return 'DEEP';
  if(c.deep&&active.some(p=>p.d===d&&p.step>=c.deep&&!p.runner))return 'DEEP';
  if(c.correlation&&Math.abs(s.correlation)>=.7&&active.some(p=>Math.abs(p.s.correlation)>=.7&&sign(p.s.correlation)*p.d===sign(s.correlation)*d))return 'CLUSTER';
  let locked=0,reserved=0;for(const p of active){locked+=p.margin;reserved+=p.runner?p.margin:p.total}
  const sizingBase=c.closedSizing?Math.max(.05*capital,capital+sums.gain-sums.loss):Math.max(0,equity-locked);
  const basis=compound?sizingBase:capital;
  const capBase=c.availableCap?Math.min(equity-locked,basis):Math.min(equity,compound?equity:capital);
  const room=Math.max(0,capBase*c.maxTotalMarginPct/100-reserved);
  const b=entryBudget({base:basis,room,score,s,d,c});
  const risk=dailyRisk();
  if(c.totalRiskPct&&risk.committed+b.risk>dayStart*c.totalRiskPct/100)return 'RISK';
  if(c.budgetPct&&risk.budget+b.risk>dayStart*c.budgetPct/100)return 'BUDGET';
  const asset=m.asset,ref=m.o[j],entry=slip(ref,d,c.entrySlipBps??c.slipBps,asset.tick);
  // A signal-to-open drift screen, before entry costs. Not an IOC fill model.
  // Minute samples start at the entry, so use the parent signal close.
  if(c.entryDriftBps){
   const parent=m.parent??m,ix=(s.at-parent.start)/BAR,prior=parent.c[ix-1];
   if(!(prior>0))return 'NO_REFERENCE';
   if(d*(ref/prior-1)*10000>c.entryDriftBps+1e-8)return 'ENTRY_DRIFT';
  }
  if(c.turnShare&&!(s.turnover>0&&b.total*s.lev<=s.turnover*c.turnShare))return 'IMPACT';
  const q=stepQuantity(b.unit*b.units[0],s.lev,entry,asset);
  if(!q||q*entry/s.lev>room+1e-8)return 'MIN_ORDER';
  const spacing=ladderSpacing({atrPct:s.atr,leverage:s.lev,finalLineRoePct:c.finalLineRoePct,minPct:c.spacingMinPct,atrMult:c.spacingAtrMult});
  if(spacing.capped)count(diag,'spacingCapped');
  const p={...b,s,market:m,symbol:sym,asset,at:t,d,direction:direction(d),score,step:0,qty:0,avg:0,peakQty:0,mark:ref,
   spacing:spacing.spacingPct,lev:s.lev,cost:0,entryFees:0,funding:0,gross:0,fi:lowerBound(m.funding,t),entryDay:dayStart,
   trail:c.trailAtr&&s.atr?Math.min(1.5,Math.max(.3,c.trailAtr*s.atr)):c.trailPct,boosts:0,fills:options.fills?[]:null};
  p.feeRate=fillRate(c,asset);
  if(c.contractTaker)count(diag,hasContractRate(asset)?'contractRateTrades':'fallbackRateTrades');
  fill(p,q,entry,p.feeRate,t);
  active.push(p);day.entries++;tradeN++;
  c.onEntry?.(t,counted.length+1);
  day.maxRisk=Math.max(day.maxRisk,(risk.committed+b.risk)/dayStart);
  exposure=Math.max(exposure,(reserved+b.total)/Math.max(.01,equity));return null;
 }
 function step(p,t,blockAdds){
  const m=p.market,j=(t-m.start)/ms,o=m.o[j],d=p.d,tick=p.asset.tick;
  // A reported minute with zero trades is not a lost quote. Keep the last valuation
  // but do not fill an order on that minute or force an exit at the following open.
  if(!o&&m.noTrade?.[j]&&!c.exitAfterEmpty){count(diag,'noTradeMinutes');return}
  if(!o){p.missing=true;count(diag,'missingBar');return}
  if(p.missing){count(diag,'gapExit');sell(p,p.qty,o,t,'FIRST_QUOTE_AFTER_GAP');return}
  const bad=d>0?m.l[j]:m.h[j],good=d>0?m.h[j]:m.l[j],close=m.c[j];
  const prevStop=stopPx(p);
  if(touches(o,d,prevStop)){sell(p,p.qty,o,t,p.runner?'TRAIL_GAP':'STOP_GAP');return}
  if(t>=p.deadline||p.runner&&c.runnerMaxHoldMin>0&&t>=p.runner+c.runnerMaxHoldMin*60000){sell(p,p.qty,o,t,'TIME');return}
  if(p.runner){
   if(touches(bad,d,prevStop)){sell(p,p.qty,prevStop,t+ms,'TRAIL');return}
   if(d*(good-p.peak)>0)p.peak=good;
   const moved=stopPx(p);
   if(touches(close,d,moved)){sell(p,p.qty,moved,t+ms,'TRAIL');return}
   p.mark=close;return;
  }
  // An opening gap through the standing profit target is already executable before this bar's extremes.
  const profitAtOpen=d*(o-p.target)>=0;
  if(c.breakCut&&!p.trimmed&&!profitAtOpen&&p.step>=2&&j>=2&&m.c[j-2]>0&&d*(m.c[j-1]/m.c[j-2]-1)<-.015){
   const part=gridDown(p.qty*c.breakCut,p.asset.lot);
   if(part>=p.asset.minQty){
    p.trimmed=true;
    if(c.breakCut>=1||p.qty-part<p.asset.minQty){sell(p,p.qty,o,t,'MOMENTUM_CUT');return}
    sell(p,part,o,t,'REDUCE');
    p.units=p.units.slice(0,p.step);p.total=p.margin;p.risk=p.margin*p.rate;
    configureExit(p,c);
   }
  }
  let added=false,addQuote=null;
  // The adverse path is first when OHLC cannot resolve the order of a touch and a target.
  if(!profitAtOpen&&p.step<p.units.length){
   levelAt(p,c,t);
   if(touches(bad,d,p.level)&&d*(p.level-p.stop)>0){
    const gate=blockAdds||guardedAdd(p,c,t,j,ms);
    if(gate)count(adds,gate);
    else{
     // Do not let a zone boost move reserved fourth-step funds ahead of its confirmation.
     const parts=p.zone&&!c.confirmFourth?adjustUnits(p.units,p.step,c.zoneBoost):p.units;
     const ref=touches(o,d,p.level)?o:p.level;
     const maker=c.makerAdd&&d*(bad-p.level)<-tick&&d*(o-p.level)>0;
     const px=maker?slip(p.level,-d,0,tick):slip(ref,d,c.slipBps,tick);
     const qty=stepQuantity(p.unit*parts[p.step]*(c.addFill??1),p.lev,px,p.asset);
     if(qty){
      if(parts[p.step]>p.units[p.step])p.boosts++;
      if(maker)count(diag,'makerScenario');
      p.units=parts;
      fill(p,qty,px,maker?(c.makerFeeBps??2)/10000:p.feeRate,t);
      added=true;addQuote=ref;
     }else count(adds,'MIN_ORDER');
    }
   }
  }
  const stopHit=touches(bad,d,p.stop),targetHit=d*(good-p.target)>=0;
  if(stopHit&&targetHit)count(diag,'ambiguousBar');
  if(!profitAtOpen&&stopHit){
   // A tighter stop did not exist until the add filled. If the executable quote was
   // already beyond it, close at that quote with exit slippage, never at a past level.
   const crossed=added&&touches(addQuote,d,p.stop);
   if(crossed)count(diag,'crossedOnAdd');
   sell(p,p.qty,crossed?addQuote:p.stop,t+ms,p.step===p.units.length?'FULL_STOP':'STOP');return
  }
  if(profitAtOpen||targetHit&&(!added||d*(close-p.target)>=0)){
   const qty=gridDown(p.qty*p.partialPct/100,p.asset.lot);
   const when=profitAtOpen?t:t+ms;
   if(!c.partialTrail||!(p.partialPct>0&&p.partialPct<100)||qty<p.asset.minQty||p.qty-qty<p.asset.minQty){
    sell(p,p.qty,p.target,when,'TP',true);return;
   }
   sell(p,qty,p.target,when,'PARTIAL',true);
   p.runner=when;p.peak=p.target;
   const beCost=c.breakEvenCost?Math.max(0,(p.cost+p.funding-p.gross)/p.qty):p.avg*(p.feeRate+c.reservePct);
   p.be=(p.avg+d*beCost)/(1-d*(p.feeRate+c.slipBps/10000));
   // After a partial, assume the new break-even order is already active on an adverse move.
   const s=stopPx(p);
   if(touches(profitAtOpen?bad:close,d,s)){sell(p,p.qty,s,t+ms,'PARTIAL_TRAIL');return}
  }
  p.mark=close;
 }
 let boundary;
 for(;;){
 boundary=tape.to;
 const incoming=makeCandidates(tape,c,skips,signalClock,options.until??boundary);
 const orders=deferred.concat(incoming);
 const candidates=orders.filter(x=>x.at<boundary);
 deferred=orders.filter(x=>x.at>=boundary);candidateCount+=candidates.length;edge=0;
 for(let t=tape.from;t<boundary;){
  if(!day||(t+KST)%DAY===0){
   if(day)endDay(t);
   dayStart=Math.max(.0001,equity);peakToday=dayStart;startCash=cash;hard=false;losses.clear();
   day={low:equity,high:equity,peak:equity,dd:0,hard:false,soft:false,blocked:0,maxRisk:0,entries:0,exits:0};
  }
  for(const p of active){
   const j=(t-p.market.start)/ms;
   if(p.market.o[j])p.mark=p.market.o[j];
   const pay=fundingAt(p,t,c,diag,ms);cash-=pay;p.funding+=pay;funding+=pay;
  }
  mark(t);
  if(c.paperDayStop&&c.dailyRealizedLossPct>0&&t%BAR===0){
   peakToday=Math.max(equity,peakToday);
   if((settled.get(Math.floor((t+KST)/DAY))||0)<=-peakToday*c.dailyRealizedLossPct/100){hard=true;day.hard=true}
  }
  while(edge<candidates.length&&candidates[edge].at===t){
   const why=open(candidates[edge++],t);
   if(why)count(skips,why);else mark(t);
  }
  const gate=c.gateAddsHard&&hard?'DAY_PAUSE':active.length&&c.gateAdds?((hard||soft)?'DAY_PAUSE':
   c.budgetPct&&dailyRisk().budget>dayStart*c.budgetPct/100?'BUDGET':null):null;
  if(active.length){
   for(const p of active.slice())step(p,t,gate);
   mark(t+ms);
  }
  const nextDay=Math.floor((t+KST)/DAY)*DAY+DAY-KST;
  // Skip only completely flat intervals. Still emit every flat day in the denominator.
  t=active.length?t+ms:Math.min(boundary,nextDay,candidates[edge]?.at??Infinity);
 }
 tape=yield;
 if(!tape)break;
 if(tape.from!==boundary||(tape.ms??BAR)!==ms)throw Error('SHARD_DISCONTINUITY');
 }
 for(const p of active.slice()){
  if(p.missing){unresolved++;count(diag,'gapReserve');sell(p,p.qty,p.avg*(1-p.d/p.lev),boundary,'UNPRICED_MARGIN_RESERVE')}
  else sell(p,p.qty,p.mark,boundary,'SPLIT_MARK');
 }
 mark(boundary);endDay(boundary);
 maxRecoveryMs=Math.max(maxRecoveryMs,boundary-peakAt);
 const net=equity-capital;
 if(Math.abs(sums.gain-sums.loss-net)>1e-6*Math.max(1,capital)||tradeN!==sums.n)throw Error('LEDGER_IMBALANCE');
 return {capital,compound,net,equity,mdd,ddUsd,maxRecoveryDays:maxRecoveryMs/DAY,unresolved,fees,funding,exposure,candidates:candidateCount,
  diag,skips,adds,days,trades,sums};
}
