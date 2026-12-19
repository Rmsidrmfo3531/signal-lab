// New Gate paper ledgers only. A single immutable input tick feeds every candidate.
// Keep the active V2 account, the slot experiment and the new control books independent.
import fs from 'node:fs';
import path from 'node:path';
import {ladderReplayConfig,prepareReplaySignal,atr1hFromBars} from './daily_backtest.mjs';
import {paperLedger as ledger} from './gate_slot_pair.mjs';
import {TRIAL_VARIANTS,TRIAL_CAPITAL_KRW,TRIAL_ENTRY_BPS} from './gate_strategy_variants.mjs';

export const TRIAL_FILE='gate-strategy-trial.json';
const BAR=300000,DAY=86400000,VERSION=1;
const ids=Object.keys(TRIAL_VARIANTS);
const rules=JSON.stringify(TRIAL_VARIANTS);
const entryKey=(r,end)=>[r.symbol,r.direction,end].join('|');
function start(at,fx,config){
 if(!Number.isFinite(fx)||fx<500||fx>5000)return null;
 const capital=TRIAL_CAPITAL_KRW/fx;
 const common={...ladderReplayConfig(config,{name:'strategies'}),maxMarginPct:20,steps:[4,2,4,6],
  finalLineRoePct:75,fullStepFinalLineRoePct:60,maxHoldMin:360,fullStepMaxHoldMin:180,
  entryBps:TRIAL_ENTRY_BPS,ladderDelayMs:Number(config.ladderDelayMs)||5000};
 const books={},configs={};
 for(const [id,v] of Object.entries(TRIAL_VARIANTS)){
  configs[id]={...common,sideMult:{SHORT:v.short},spacingMinPct:v.gap,shortMinMovePct:v.move,
   rsiExtremeOff:!v.rsi,blockSideDepth:v.depth,availableCap:id!=='paper'};
  books[id]={...ledger.book(capital),cooldown:{},passed:0};
 }
 return {version:VERSION,rules,startedAt:at,asOf:0,fx,capital,books,configs,seen:{},signals:0,pending:[],expired:0,stale:[]};
}
function verify(s){
 if(s?.version!==VERSION||s.rules!==rules||!(s.startedAt>0&&Number.isFinite(s.asOf)&&s.asOf>=s.startedAt)||
    !(s.fx>=500&&s.fx<=5000)||Math.abs(s.capital*s.fx-TRIAL_CAPITAL_KRW)>.01||!Number.isFinite(s.capital)||
    !Array.isArray(s.pending)||!s.seen||!Array.isArray(s.stale))throw Error('STRATEGY_STATE');
 for(const id of ids){
  const b=s.books[id],v=TRIAL_VARIANTS[id],c=s.configs[id];
  if(c.spacingMinPct!==v.gap||c.rsiExtremeOff!==!v.rsi||c.sideMult.SHORT!==v.short||c.shortMinMovePct!==v.move||
    !Number.isFinite(ledger.equity(b))||!Number.isFinite(ledger.reserve(b))||
    Math.abs(b.balance-s.capital-b.profit+b.loss)>.0001||b.entries!==b.trades+b.open.length||
    !b.cooldown||b.open.some(p=>!(p.sig.leverage>0&&p.sig.leverage<=v.cap))||
    new Set(b.open.map(p=>p.symbol)).size!==b.open.length)throw Error('STRATEGY_LEDGER');
 }
}
function eligible(r,s,t){
 const end=Math.floor(t/BAR)*BAR;
 return r&&r.at>=Math.max(s.startedAt,end)&&r.at<=t&&
  (r.barAt>0?Math.ceil(r.barAt/BAR)*BAR:end)===end&&(!r.barAt||r.barAt>=s.startedAt)&&
  /^[A-Z0-9]{1,30}USDT$/.test(r.symbol)&&['LONG','SHORT'].includes(r.direction)&&!s.seen[entryKey(r,end)];
}
function collect(s,signals,t){
 const end=Math.floor(t/BAR)*BAR;
 for(const [k,at] of Object.entries(s.seen))if(at<end-DAY)delete s.seen[k];
 for(const r of signals.filter(r=>eligible(r,s,t)).sort((a,b)=>a.at-b.at)){
  const key=entryKey(r,end);if(s.seen[key])continue;
  s.seen[key]=t;s.signals++;
  const accepted={};
  for(const id of ids){
   const b=s.books[id],cfg=s.configs[id],profile=TRIAL_VARIANTS[id];
   const reject=k=>ledger.count(b.rejected,k);
   if(cfg.shortMinMovePct>0&&r.direction==='SHORT'&&!(Number(r.evidence?.movePct)>0)){
    reject('MOVE_UNKNOWN');continue;
   }
   // Removing RSI points must change eligibility, grade, size and the per-symbol cooldown together.
   const {sig,reason}=prepareReplaySignal(r,cfg);
   if(!sig){reject(reason);continue}
   if(!profile.rsi&&sig.rsiPts==null){reject('RSI_UNKNOWN');continue}
   if(sig.at-(b.cooldown[sig.symbol]??-Infinity)<3600000){reject('COOLDOWN');continue}
   b.cooldown[sig.symbol]=sig.at;
   sig.leverage=Math.min(sig.leverage,profile.cap);
   b.passed++;accepted[id]=sig;
  }
  if(Object.keys(accepted).length)s.pending.push({symbol:r.symbol,at:r.at,until:end+BAR,accepted});
 }
}
function advance(s,{now:t,signals=[],rates=new Map(),marks=new Map(),bars=new Map(),addLog=null}){
 collect(s,signals,t);
 const stale=new Set();
 for(const id of ids){
  const b=s.books[id];
  ledger.update(b,t);
  b.closed=b.closed.filter(x=>x.exitAt>t-2*DAY);
  for(const p of b.open){
   const m=marks.get(p.symbol);
   if(ledger.fresh(m,t)&&m.at>=p.lastAt)p.mark=m.mark;
   else stale.add(p.symbol);
  }
  for(const p of [...b.open]){
   const m=marks.get(p.symbol);
   if(!ledger.fresh(m,t)||m.at<p.lastAt)continue;
   if(!ledger.step(b,p,m,t,s.configs[id],addLog))b.open.splice(b.open.indexOf(p),1);
  }
  ledger.update(b,t);
 }
 s.stale=[...stale];
 const wait=[];
 for(const e of s.pending){
  if(t>=e.until){
   s.expired++;
   for(const id of Object.keys(e.accepted))ledger.count(s.books[id].rejected,'EXPIRED');
   continue;
  }
  const m=marks.get(e.symbol),rate=Number(rates.get(e.symbol));
  if(!ledger.fresh(m,t)||m.at<e.at||!(rate>0&&rate<.01)){wait.push(e);continue}
  const atr=atr1hFromBars(bars.get(e.symbol)||[],t);
  for(const [id,sig] of Object.entries(e.accepted)){
   const b=s.books[id];
   const p=ledger.admit(b,'base',sig,m,t,s.configs[id],rate,Number.isFinite(atr)?atr:null,b.open.some(p=>stale.has(p.symbol)));
   if(!p)continue;
   b.open.push(p);b.entries++;b.maxCount=Math.max(b.maxCount,p.n);
   for(const g of ledger.dist(b,p))g.entries++;
   ledger.update(b,t);
  }
 }
 s.pending=wait;s.asOf=t;
}
function describe(p){
 return {...ledger.card(p),leverage:p.sig.leverage,score:p.sig.score,grade:p.sig.grade,spacingPct:p.spacing,
  removed:p.sig.rsiPts??0,lagMs:p.at-p.sig.signalAt};
}
export class GateStrategyTrial{
 constructor({directory}={}){
  this.file=directory?path.join(directory,TRIAL_FILE):null;
  this.state=null;
  if(this.file&&fs.existsSync(this.file)){
   const saved=JSON.parse(fs.readFileSync(this.file,'utf8'));verify(saved);this.state=saved;
  }
 }
 tick(input){
  const {now,signals=[],config,fx}=input,prev=this.state;
  if(!(now>0)||prev&&prev.asOf>=now)return;
  if(prev&&!prev.pending.length&&ids.every(id=>!prev.books[id].open.length)&&
    ledger.day(prev.asOf)===ledger.day(now)&&!signals.some(r=>eligible(r,prev,now))){
   prev.asOf=now;return;
  }
  const s=prev?structuredClone(prev):start(now,fx,config);
  if(!s)return;
  advance(s,input);verify(s);
  // All five books commit together. A failed write or bad ledger never resets the comparison.
  if(this.file){
   fs.mkdirSync(path.dirname(this.file),{recursive:true});
   fs.writeFileSync(this.file+'.tmp',JSON.stringify(s));
   fs.renameSync(this.file+'.tmp',this.file);
  }
  this.state=s;
 }
 positions(){return this.state?ids.flatMap(id=>this.state.books[id].open.map(describe)):[]}
 watched(){return this.state?[...new Set([...this.state.pending,...this.positions()].map(x=>x.symbol))]:[]}
 status(){
  const s=this.state;if(!s)return {enabled:true,ready:false};
  const books={};
  for(const id of ids){
   const b=s.books[id],result=ledger.summary(b,'base',s.capital);
   const {common,only,byCount,days,...stats}=result;
   const closedDays=Object.entries(days).filter(([d])=>d<ledger.day(s.asOf)).map(([,v])=>v);
   books[id]={...stats,positions:b.open.map(describe),passed:b.passed,winPct:b.trades?100*b.wins/b.trades:null,
    lossDays:closedDays.filter(d=>d.net<0).length,days:closedDays.length,recent:b.recent.slice(0,15)};
  }
  return {enabled:true,ready:true,startedAt:s.startedAt,asOf:s.asOf,capitalKRW:TRIAL_CAPITAL_KRW,capitalUSD:s.capital,
   fx:s.fx,signals:s.signals,waiting:s.pending.length,expired:s.expired,stale:s.stale,entryBps:TRIAL_ENTRY_BPS,
   profiles:TRIAL_VARIANTS,books};
 }
}
