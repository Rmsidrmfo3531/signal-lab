// New Gate paper ledgers only. A single immutable input tick feeds every candidate.
// Keep the active V2 account, the slot experiment and the new control books independent.
import fs from 'node:fs';
import path from 'node:path';
import {ladderReplayConfig,prepareReplaySignal,atr1hFromBars} from './daily_backtest.mjs';
import {paperLedger as ledger} from './gate_slot_pair.mjs';
import {preparationCases,TRIAL_VARIANTS,TRIAL_CAPITAL_KRW,TRIAL_ENTRY_BPS} from './gate_strategy_variants.mjs';

export const TRIAL_FILE='gate-strategy-trial.json';
const BAR=300000,DAY=86400000,VERSION=1;
export const PREP_FILE='gate-preparation-trial.json';
const prepProfiles={live:TRIAL_VARIANTS.live,C:TRIAL_VARIANTS.C};
for(const {id,change:c} of preparationCases()){
 if(id==='halfAll')prepProfiles[id]={...TRIAL_VARIANTS.live,label:'기존 절반',coin:10};
 else prepProfiles[id]={...TRIAL_VARIANTS.C,label:id,coin:c.maxMarginPct,total:c.maxTotalMarginPct??60,
  drift:c.entryDriftBps,protect:Boolean(c.gateAddsHard)};
}
const entryKey=(r,end)=>[r.symbol,r.direction,end].join('|');
function start(at,fx,config,profiles){
 const rules=JSON.stringify(profiles);
 if(!Number.isFinite(fx)||fx<500||fx>5000)return null;
 const capital=TRIAL_CAPITAL_KRW/fx;
 const common={...ladderReplayConfig(config,{name:'strategies'}),maxMarginPct:20,steps:[4,2,4,6],
  finalLineRoePct:75,fullStepFinalLineRoePct:60,maxHoldMin:360,fullStepMaxHoldMin:180,
  entryBps:TRIAL_ENTRY_BPS,ladderDelayMs:Number(config.ladderDelayMs)||5000};
 const books={},configs={};
 for(const [id,v] of Object.entries(profiles)){
  configs[id]={...common,...(v.coin?{maxMarginPct:v.coin,trialLimits:{coin:v.coin,total:v.total??60,protect:!!v.protect}}:{}),sideMult:{SHORT:v.short},spacingMinPct:v.gap,shortMinMovePct:v.move,
   rsiExtremeOff:!v.rsi,blockSideDepth:v.depth,availableCap:id!=='paper'};
  books[id]={...ledger.book(capital),cooldown:{},passed:0};
 }
 return {version:VERSION,rules,startedAt:at,asOf:0,fx,capital,books,configs,seen:{},signals:0,pending:[],expired:0,stale:[]};
}
function verify(s,profiles){
 const rules=JSON.stringify(profiles),ids=Object.keys(profiles);
 if(s?.version!==VERSION||s.rules!==rules||!(s.startedAt>0&&Number.isFinite(s.asOf)&&s.asOf>=s.startedAt)||
    !(s.fx>=500&&s.fx<=5000)||Math.abs(s.capital*s.fx-TRIAL_CAPITAL_KRW)>.01||!Number.isFinite(s.capital)||
    !Array.isArray(s.pending)||!s.seen||!Array.isArray(s.stale))throw Error('STRATEGY_STATE');
 for(const id of ids){
  const b=s.books[id],v=profiles[id],c=s.configs[id];
  if(v.coin&&(c.maxMarginPct!==v.coin||c.trialLimits?.coin!==v.coin||c.trialLimits.total!==(v.total??60)||c.trialLimits.protect!==!!v.protect))throw Error('PREP_LIMITS');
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
function collect(s,signals,t,profiles){
 const ids=Object.keys(profiles);
 const end=Math.floor(t/BAR)*BAR;
 for(const [k,at] of Object.entries(s.seen))if(at<end-DAY)delete s.seen[k];
 for(const r of signals.filter(r=>eligible(r,s,t)).sort((a,b)=>a.at-b.at)){
  const key=entryKey(r,end);if(s.seen[key])continue;
  s.seen[key]=t;s.signals++;
  const accepted={};
  for(const id of ids){
   const b=s.books[id],cfg=s.configs[id],profile=profiles[id];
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
   if(profile.drift){
    const close=r.candle?.close;
    if(!(Number.isFinite(close)&&close>0)){reject('NO_REFERENCE');continue}
    sig.driftReference=close;
   }
   sig.leverage=Math.min(sig.leverage,profile.cap);
   b.passed++;accepted[id]=sig;
  }
  if(Object.keys(accepted).length)s.pending.push({symbol:r.symbol,at:r.at,until:end+BAR,accepted});
 }
}
function advance(s,{now:t,signals=[],rates=new Map(),marks=new Map(),bars=new Map(),addLog=null},profiles){
 const ids=Object.keys(profiles);
 collect(s,signals,t,profiles);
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
  // Revalue all holdings together before any new exposure.
  const guarded=s.configs[id].trialLimits?.protect;
  if(guarded)ledger.protect(b,t);
  for(const p of [...b.open]){
   const m=marks.get(p.symbol);
   if(!ledger.fresh(m,t)||m.at<p.lastAt)continue;
   const staleRisk=guarded&&b.open.some(h=>stale.has(h.symbol));
   if(!ledger.step(b,p,m,t,s.configs[id],addLog,staleRisk))b.open.splice(b.open.indexOf(p),1);
   if(guarded)ledger.protect(b,t);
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
   // Use the first forward mark that can be acted upon, never the historical bar open.
   if(profiles[id].drift&&(sig.direction==='LONG'?1:-1)*(m.mark/sig.driftReference-1)*10000>profiles[id].drift+1e-8){
    ledger.count(b.rejected,'ENTRY_DRIFT');continue;
   }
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
 constructor({directory,preparation=false}={}){
  this.profiles=preparation?prepProfiles:TRIAL_VARIANTS;
  this.ids=Object.keys(this.profiles);
  this.file=directory?path.join(directory,preparation?PREP_FILE:TRIAL_FILE):null;
  this.state=null;
  if(this.file&&fs.existsSync(this.file)){
   const saved=JSON.parse(fs.readFileSync(this.file,'utf8'));verify(saved,this.profiles);this.state=saved;
  }
 }
 tick(input){
  const {now,signals=[],config,fx}=input,prev=this.state;
  if(!(now>0)||prev&&prev.asOf>=now)return;
  if(prev&&!prev.pending.length&&this.ids.every(id=>!prev.books[id].open.length)&&
    ledger.day(prev.asOf)===ledger.day(now)&&!signals.some(r=>eligible(r,prev,now))){
   prev.asOf=now;return;
  }
  const s=prev?structuredClone(prev):start(now,fx,config,this.profiles);
  if(!s)return;
  advance(s,input,this.profiles);verify(s,this.profiles);
  // All books commit together. A failed write or bad ledger never resets the comparison.
  if(this.file){
   fs.mkdirSync(path.dirname(this.file),{recursive:true});
   fs.writeFileSync(this.file+'.tmp',JSON.stringify(s));
   fs.renameSync(this.file+'.tmp',this.file);
  }
  this.state=s;
 }
 positions(){return this.state?this.ids.flatMap(id=>this.state.books[id].open.map(describe)):[]}
 watched(){return this.state?[...new Set([...this.state.pending,...this.positions()].map(x=>x.symbol))]:[]}
 status(){
  const s=this.state;if(!s)return {enabled:true,ready:false};
  const books={};
  for(const id of this.ids){
   const b=s.books[id],result=ledger.summary(b,'base',s.capital);
   const {common,only,byCount,days,...stats}=result;
   const closedDays=Object.entries(days).filter(([d])=>d<ledger.day(s.asOf)).map(([,v])=>v);
   books[id]={...stats,positions:b.open.map(describe),passed:b.passed,winPct:b.trades?100*b.wins/b.trades:null,
    lossDays:closedDays.filter(d=>d.net<0).length,days:closedDays.length,recent:b.recent.slice(0,15)};
  }
  return {enabled:true,ready:true,startedAt:s.startedAt,asOf:s.asOf,capitalKRW:TRIAL_CAPITAL_KRW,capitalUSD:s.capital,
   fx:s.fx,signals:s.signals,waiting:s.pending.length,expired:s.expired,stale:s.stale,entryBps:TRIAL_ENTRY_BPS,
   profiles:this.profiles,books};
 }
}
