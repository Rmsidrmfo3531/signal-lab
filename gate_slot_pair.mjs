// Forward-only Gate paper comparison. One signal, one mark and one decision time
// for both books. No replay of fills from before the common start.
import fs from 'node:fs';
import path from 'node:path';
import {ladderReplayConfig,ladderReplayStepper,replayCapitalUSD,portfolioSkipReason,selectReplaySignals,atr1hFromBars} from './daily_backtest.mjs';
import {paperAddInputs,PAPER_COMBOS,GATE_PAPER_DEFAULTS} from './gate_paper.mjs';
import {ladderNextAdd,ladderZoneBoost} from './scalp_ladder.mjs';

export const PAIR_FILE='gate-paper-slot-pair.json';
const VERSION=1, BAR=300_000, DAY=86400000, KST=9*3600000;
const RULES=Object.freeze({coinPct:20,totalPct:60,dayStopPct:10,entryBps:6,marketBps:3,combo:'best-s75-v2'});
const limits={base:{maxOpen:3,maxOpenWhenAdding:2,maxSameSide:3},unlimited:{maxOpen:0,maxOpenWhenAdding:0,maxSameSide:0}};
const day=t=>new Date(t+KST).toISOString().slice(0,10);
// Keep sub-cent differences until conversion to KRW in the view.
const round=n=>Math.round(n*1e7)/1e7;
const count=(o,k)=>{o[k]=(o[k]||0)+1};
const isStop=reason=>reason==='FINAL_LINE'||reason==='EMERGENCY_ROE_STOP';
const fresh=(m,t)=>Number.isFinite(m?.mark)&&m.mark>0&&m.at<=t&&t-m.at<=GATE_PAPER_DEFAULTS.markMaxAgeMs;
const sum=(a,f)=>a.reduce((s,p)=>s+f(p),0);
const direction=p=>p.direction==='LONG'?1:-1;
const net=p=>p.snap.realized+direction(p)*(p.mark-p.snap.avg)*(p.snap.runner?.qty??p.snap.qty)-p.snap.feeUSD-p.snap.fundingUSD-p.slip;
const equity=b=>b.balance+sum(b.open,net);
const committed=p=>p.snap.runner?p.snap.margin*p.snap.runner.qty/p.snap.qty:p.snap.stopped?p.snap.margin:p.planned;
const reserve=b=>sum(b.open,committed);
const group=()=>({entries:0,closed:0,pnl:0});
const view=p=>({symbol:p.symbol,direction:p.direction,at:p.at,exitAt:Infinity,runnerAt:p.snap.runner?.at,fillTimes:p.snap.fills.map(f=>f.t)});
const dist=(b,p)=>[b.byCount[p.n]??=group(),p.only?b.only:b.common];
function book(capital){
 return {balance:capital,open:[],closed:[],recent:[],entries:0,trades:0,wins:0,profit:0,loss:0,fees:0,slip:0,funding:0,
  peak:capital,last:capital,mdd:0,maxCount:0,days:{},stops:0,clusters:0,rejected:{},addBlocks:0,only:group(),common:group(),byCount:{}};
}
function update(b,t){
 const eq=equity(b),k=day(t);
 const d=b.days[k]??={start:b.last,high:b.last,realized:0,stopped:false};
 d.high=Math.max(d.high,eq);d.net=eq-d.start;
 if(b.filtered&&d.high>0)d.mddPct=Math.min(d.mddPct??0,100*(eq/d.high-1));
 if(-d.realized>=d.high*RULES.dayStopPct/100&&d.high>0)d.stopped=true;
 b.peak=Math.max(b.peak,eq);b.mdd=Math.min(b.mdd,100*(eq/b.peak-1));b.last=eq;
 return d;
}
function settle(b,p,r,t){
 const profit=r.net-p.slip;
 b.balance+=profit;b.days[day(t)].realized+=profit;
 b.fees+=r.feeUSD;b.funding+=r.fundingUSD;b.slip+=p.slip;
 b.trades++;if(profit>0){b.wins++;b.profit+=profit}else b.loss-=profit;
 for(const g of dist(b,p)){g.closed++;g.pnl+=profit}
 if(isStop(r.reason)){
  b.stops++;
  const bucket=Math.floor(t/BAR);
  if(b.bucket!==bucket){b.bucket=bucket;b.bucketStops=0}
  if(++b.bucketStops===2)b.clusters++;
 }
 // Kept for the whole run (the closed trades themselves only for two days): trades that filled three steps or more, and the
 // largest single loss and win. Only in books that ask for it (gate_strategy_trial.mjs, 단타 추매 단계 비교).
 if(b.deep!==undefined){if(r.filled>=3)b.deep++;b.worst=Math.min(b.worst,profit);b.best=Math.max(b.best,profit)}
 if(b.used!==undefined)b.used+=p.snap.margin; // the money each trade really put in, summed (추매 금액 늘리기 비교)
 const row={symbol:p.symbol,direction:p.direction,at:p.at,exitAt:t,net:profit,reason:r.reason,only:p.only,n:p.n,steps:r.filled};
 if(p.entryAudit){
  row.entryAudit=p.entryAudit;
  if(p.entryAudit.wouldSkip){
   b.filtered.trades++;
   b.filtered.net+=profit;
   if(profit>0)b.filtered.wins++;
  }
 }
 b.closed.push(row);b.recent.unshift(row);if(b.recent.length>100)b.recent.pop();
}
const candle=(c,px)=>({o:c?.o??px,h:Math.max(c?.h??px,px),l:Math.min(c?.l??px,px),c:px});
// real: with the last traded price (x) and the candle of those so far (fx), for books that fill at it (cfg.tradeFills).
function quote(p,m,t,real){
 const bar=Math.floor(t/BAR)*BAR,px=m.mark,next=p.bar!==bar;
 p.bar=bar;p.candle=candle(next?null:p.candle,px);
 if(real)p.traded=m.last>0?candle(next?null:p.traded,m.last):next?null:p.traded;
 return {t,o:px,h:px,l:px,c:px,sub:true,f:p.candle,...(real&&m.last>0?{x:m.last,fx:p.traded}:{})};
}
// Only new protected comparison books use this overlay. A hard stop latches
// through the KST day. The soft stop affects first entries only.
function protect(b,t,{pause=1,stop=2}={}){
 const d=update(b,t);
 d.paused=d.net<=-d.start*pause/100;
 if(d.paused&&!d.wasPaused)d.wasPaused=true;
 if(d.net<=-d.start*stop/100||d.realized<=-d.high*stop/100)d.stopped=true;
 return d;
}
function step(b,p,m,t,cfg,addLog,staleRisk=false){
 const inp=paperAddInputs(addLog,p.symbol,p.direction);
 const st=ladderReplayStepper(p.sig,[quote(p,m,t,cfg.tradeFills)],{...cfg,postCapBudgetMult:p.scale,fullMarginCapUSD:p.cap,
  takerRate:p.rate,...(p.paid?{paidFeeRate:p.paid}:{}),openView:true,resume:p.snap,...(addLog?inp:{})});
 if(!st?.hasNext())throw Error('PAIR_REPLAY');
 const prev=p.snap?.margin??0;
 const r=st.step(({step})=>{
  if(cfg.trialLimits?.protect&&(staleRisk||protect(b,t,cfg.trialLimits).stopped)){
   b.addBlocks++;
   if(cfg.trialLimits.stop){
    if(!staleRisk)b.dayAddBlocks=(b.dayAddBlocks??0)+1;
    return 'HOLD_TICK';
   }
   return false;
  }
  // Every add, including a zone boost in the same tick, must fit the remaining budget.
  const s=st.state(),snap=st.snapshot(),units=snap.units||st.steps;
  const zone=addLog&&ladderNextAdd({direction:p.direction,lastFill:snap.lastFill,spacingPct:p.spacing,zones:inp.addZones(t)})?.zone;
  const next=zone?ladderZoneBoost(units,step-1).units:units;
  const after=s.margin+st.unitM*next[step-1],eq=equity(b);
  if(!(after<=eq*(cfg.trialLimits?.coin??RULES.coinPct)/100+1e-8&&reserve(b)<=eq*(cfg.trialLimits?.total??RULES.totalPct)/100+1e-8)){
   b.addBlocks++;return false;
  }
  return true;
 });
 p.mark=m.mark;p.lastAt=m.at;p.planned=st.plannedMarginUSD;p.snap=st.snapshot();
 // Model execution cost on filled notional, never on the unfilled reserve
 // or a hypothetical exit on an open position. TP fills are limit fills.
 // cfg.tradeFills (the comparisons of today): the measured costs are in the fill prices already.
 if(!cfg.tradeFills)p.slip+=(p.snap.margin-prev)*st.lev*(prev?RULES.marketBps:(cfg.entryBps??RULES.entryBps))/10000;
 if(r){
  if(!cfg.tradeFills&&r.reason!=='TP')p.slip+=m.mark*(p.snap.runner?.qty??p.snap.qty)*RULES.marketBps/10000;
  settle(b,p,r,t);return false;
 }
 // finish() estimates an exit fee. Use it for the card only, after taking the snapshot.
 const v=st.finish().openView;
 p.spacing=v.spacingPct;p.next=v.nextAddPrice;p.target=v.tpPrice;p.deadline=v.holdCapAt;p.steps=v.stepsPlanned;
 return true;
}
// rate: the fee the take profit is planned with; paid: what a fill costs when that is another one (the real account's, REAL_FEE).
function admit(b,id,sig,m,t,cfg,rate,atr,stale,paid=null){
 const reject=k=>{count(b.rejected,k);return null};
 const d=cfg.trialLimits?.protect?protect(b,t,cfg.trialLimits):update(b,t);
 if(d.paused&&!d.stopped)return reject('DAILY_EQUITY_PAUSE');
 if(d.stopped)return reject('DAILY_LOSS_LIMIT');
 if(stale)return reject('STALE_POSITION');
 const why=portfolioSkipReason({...sig,at:t},[...b.closed,...b.open.map(view)],{...cfg,...(cfg.openLimits??limits[id])});
 if(why)return reject(why);
 const deep=cfg.blockSideDepth??PAPER_COMBOS[RULES.combo].blockSideDepth;
 if(deep&&b.open.some(p=>!p.snap.runner&&p.direction===sig.direction&&p.snap.filled>=deep))return reject('DEEP_SAME_SIDE_BLOCKED');
 const eq=equity(b);
 // In the independent live-rule trial, size from equity less margin already in use.
 const available=cfg.availableCap?eq-sum(b.open,p=>p.snap.runner?committed(p):p.snap.margin):eq;
 const basis=cfg.availableCap?available:b.balance;
 const coin=cfg.trialLimits?.coin??RULES.coinPct,total=cfg.trialLimits?.total??RULES.totalPct;
 const room=available*total/100-reserve(b);
 // Count the opening taker fee and entry cost in the equity used for the caps.
 const share=cfg.steps[0]/cfg.steps.reduce((a,b)=>a+b,0);
 const drag=share*sig.leverage*((paid??rate)+(cfg.entryBps??RULES.entryBps)/10000);
 const cap=Math.min(room/(1+drag*total/100),eq*coin/(100+drag*coin),basis*coin/100);
 // With its own number of coins (추매 횟수 × 최대 포지션) the last bit of room is no position: at least 1 % of the account.
 if(!(cap>(cfg.openLimits?eq*.01:1e-6)))return reject('MARGIN_CAP');
 const p={symbol:sig.symbol,direction:sig.direction,at:t,rate,...(paid?{paid}:{}),cap,scale:basis/replayCapitalUSD(cfg),
  n:b.open.filter(x=>!x.snap.runner).length+1,slip:0,
  sig:{...sig,signalAt:sig.at,at:t,entry:cfg.tradeFills?m.last:m.mark,atr1hPct:atr}};
 if(!step(b,p,cfg.tradeFills?{...m,mark:m.last}:m,t,cfg,null))throw Error('PAIR_ENTRY');
 p.mark=m.mark;
 return p;
}
function card(p){
 return {symbol:p.symbol,direction:p.direction,at:p.at,only:p.only,n:p.n,filled:p.snap.filled,stepsPlanned:p.steps,
  averageEntryPrice:p.snap.avg,currentPrice:p.mark,markAt:p.lastAt,runner:Boolean(p.snap.runner),lastFillPrice:p.snap.lastFill,
  nextAddPrice:p.next,tpPrice:p.target,holdCapAt:p.deadline,pnlUSD:round(net(p)),marginUSD:round(committed(p))};
}
function summary(b,id,cap){
 const value=equity(b),open=b.open;
 const describe=(g,filter)=>({...g,netUSD:round(g.pnl+sum(open.filter(filter),net))});
 const current=b.days[Object.keys(b.days).at(-1)];
 return {limits:limits[id],entries:b.entries,trades:b.trades,wins:b.wins,netUSD:round(value-cap),netPct:100*(value/cap-1),
  equityUSD:round(value),realizedUSD:round(b.balance-cap),openNetUSD:round(value-b.balance),
  marginUSD:round(reserve(b)),maxCount:b.maxCount,mddPct:b.mdd,stops:b.stops,clusters:b.clusters,
  feesUSD:round(b.fees+sum(open,p=>p.snap.feeUSD)),fundingUSD:round(b.funding+sum(open,p=>p.snap.fundingUSD)),
  slipUSD:round(b.slip+sum(open,p=>p.slip)),today:current,days:b.days,rejected:b.rejected,addBlocks:b.addBlocks,
  common:describe(b.common,p=>!p.only),only:describe(b.only,p=>p.only),
  byCount:Object.fromEntries(Object.entries(b.byCount).map(([n,g])=>[n,describe(g,p=>p.n===Number(n))])),
  positions:open.map(card),recent:b.recent};
}

function initialize(t,capitalKRW,fx,config){
 if(!(capitalKRW>0&&Number.isFinite(capitalKRW)&&fx>500&&fx<5000))return null;
 const capital=Number((capitalKRW/fx).toFixed(2));
 const base=ladderReplayConfig(config,{name:'slot-pair'});
 const cfg=PAPER_COMBOS[RULES.combo].apply({...base,maxMarginPct:RULES.coinPct,ladderDelayMs:Number(config.ladderDelayMs)||5000});
 if(!(replayCapitalUSD(cfg)>0))throw Error('PAIR_SIZE');
 return {version:VERSION,startedAt:t,asOf:0,capital,capitalKRW,fx,cfg,seen:{},pending:[],offered:0,expired:0,
  stale:[],books:{base:book(capital),unlimited:book(capital)}};
}
function verify(s){
 if(s?.version!==VERSION||!(s.capital>0&&s.startedAt>0&&s.fx>0&&s.cfg?.steps?.length)||!Array.isArray(s.pending))throw Error('PAIR_STATE');
 for(const id of Object.keys(limits)){
  const b=s.books[id];
  if(!Number.isFinite(equity(b))||!Number.isFinite(reserve(b))||b.entries!==b.open.length+b.trades||
   b.entries!==b.common.entries+b.only.entries||new Set(b.open.map(p=>p.symbol)).size!==b.open.length)throw Error('PAIR_LEDGER');
 }
 if(s.books.base.common.entries!==s.books.unlimited.common.entries)throw Error('PAIR_SIGNAL');
}
function advance(s,{signals,marks,rates,bars,addLog},t){
 const end=Math.floor(t/BAR)*BAR;
 for(const [k,v] of Object.entries(s.seen))if(v<end-DAY)delete s.seen[k];
 // Input is the public paper signal feed, including signals rejected for live-account reasons.
 // Apply its cooldown before V2's short-move filter, just like paperRun.
 // Preserve the full cooldown chain of each current symbol, even across a restart.
 const symbols=new Set(signals.filter(x=>x.at>=Math.max(end,s.startedAt)&&x.at<=t&&
  !s.seen[[x.symbol,x.direction,end].join('|')]).map(x=>x.symbol));
 const history=symbols.size?signals.filter(x=>symbols.has(x.symbol)&&x.at<=t).sort((a,b)=>a.at-b.at):[];
 const {signals:eligible}=selectReplaySignals(history,{...s.cfg,shortMinMovePct:0,maxSignals:GATE_PAPER_DEFAULTS.maxSignals});
 for(const sig of eligible){
  // Gate can encode a close as the final millisecond of the previous candle.
  const bar=sig.barAt>0?Math.ceil(sig.barAt/BAR)*BAR:Math.floor(sig.at/BAR)*BAR;
  if(bar!==end||sig.at<end||sig.at<s.startedAt||!/^\w+USDT$/.test(sig.symbol))continue;
  if(sig.direction==='SHORT'&&sig.movePct!=null&&sig.movePct<s.cfg.shortMinMovePct)continue;
  const k=[sig.symbol,sig.direction,bar].join('|');
  if(s.seen[k])continue;
  s.seen[k]=t;s.pending.push({sig,until:end+BAR});
 }
 const books=Object.entries(s.books),stale=new Set();
 for(const [,b] of books){
  update(b,t);
  b.closed=b.closed.filter(x=>x.exitAt>t-2*DAY);
  for(const p of b.open){
   const m=marks.get(p.symbol);
   if(fresh(m,t)&&m.at>=p.lastAt)p.mark=m.mark;
   else stale.add(p.symbol);
  }
 }
 // Both sides finish management on this mark before either may open a new symbol.
 for(const [,b] of books){
  for(const p of [...b.open]){
   const m=marks.get(p.symbol);
   if(!fresh(m,t)||m.at<p.lastAt)continue;
   if(!step(b,p,m,t,s.cfg,addLog))b.open.splice(b.open.indexOf(p),1);
  }
  update(b,t);
 }
 s.stale=[...stale];
 const wait=[];
 for(const e of s.pending){
  const sig=e.sig,m=marks.get(sig.symbol),rate=Number(rates.get(sig.symbol));
  if(e.until<=t){s.expired++;continue}
  if(!fresh(m,t)||m.at<sig.at||!(rate>0&&rate<.01)){wait.push(e);continue}
  const atr=atr1hFromBars(bars.get(sig.symbol)||[],t);
  const pair=books.map(([id,b])=>admit(b,id,sig,m,t,s.cfg,rate,Number.isFinite(atr)?atr:null,b.open.some(p=>stale.has(p.symbol))));
  s.offered++;
  for(const [i,p] of pair.entries()){
   if(!p)continue;
   const b=books[i][1];
   p.only=!pair[1-i];b.open.push(p);b.entries++;
   b.maxCount=Math.max(b.maxCount,p.n);
   for(const g of dist(b,p))g.entries++;
   update(b,t);
  }
 }
 s.pending=wait;s.asOf=t;
}

export class GateSlotPair{
 constructor({directory}={}){
  this.file=directory?path.join(directory,PAIR_FILE):null;
  this.state=null;
  if(this.file&&fs.existsSync(this.file)){
   const saved=JSON.parse(fs.readFileSync(this.file,'utf8'));
   verify(saved);this.state=saved;
  }
 }
 tick({now,capitalKRW,fx,config,signals=[],marks=new Map(),rates=new Map(),bars=new Map(),addLog=null}){
  if(this.state&&now<=this.state.asOf)return;
  const prev=this.state;
  if(prev&&!prev.pending.length&&!prev.books.base.open.length&&!prev.books.unlimited.open.length&&
     day(prev.asOf)===day(now)&&!signals.some(x=>x.at>=Math.max(prev.startedAt,Math.floor(now/BAR)*BAR)&&x.at<=now&&
      !prev.seen[[x.symbol,x.direction,Math.floor(now/BAR)*BAR].join('|')])){
   // No holdings or current signal. Avoid writing a heartbeat to disk every five seconds.
   prev.asOf=now;return;
  }
  const s=prev?structuredClone(prev):initialize(now,capitalKRW,fx,config);
  if(!s)return;
  advance(s,{signals,marks,rates,bars,addLog},now);
  verify(s);
  // Both sides and the signal deduplication cursor commit together. Never reset a bad ledger.
  if(this.file){
   fs.mkdirSync(path.dirname(this.file),{recursive:true});
   fs.writeFileSync(this.file+'.tmp',JSON.stringify(s));
   fs.renameSync(this.file+'.tmp',this.file);
  }
  this.state=s;
 }
 watched(){
  const s=this.state;
  return s?[...new Set([...s.pending.map(e=>e.sig.symbol),...this.positions().map(p=>p.symbol)])]:[];
 }
 positions(){return this.state?Object.values(this.state.books).flatMap(b=>b.open.map(card)):[]}
 status(){
  const s=this.state;
  if(!s)return {enabled:true,ready:false};
  const base=summary(s.books.base,'base',s.capital),unlimited=summary(s.books.unlimited,'unlimited',s.capital);
  return {enabled:true,ready:true,startedAt:s.startedAt,asOf:s.asOf,capitalUSD:s.capital,capitalKRW:s.capitalKRW,fx:s.fx,
   rules:RULES,signals:s.offered,waiting:s.pending.length,expired:s.expired,stale:s.stale,base,unlimited,
   differenceUSD:round(unlimited.netUSD-base.netUSD),commonDeltaUSD:round(unlimited.common.netUSD-base.common.netUSD)};
 }
}

// Pure, in-memory ledger operations reused by the separate strategies. No shared state.
export const paperLedger=Object.freeze({book,update,protect,step,admit,card,summary,dist,equity,reserve,day,fresh,count});
