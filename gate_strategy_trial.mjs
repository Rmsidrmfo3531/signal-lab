// New Gate paper ledgers only. A single immutable input tick feeds every candidate.
// Keep the active V2 account, the slot experiment and the new control books independent.
import fs from 'node:fs';
import path from 'node:path';
import {ladderReplayConfig,prepareReplaySignal,atr1hFromBars} from './daily_backtest.mjs';
import {paperLedger as ledger} from './gate_slot_pair.mjs';
import {atrPct} from './scalp_ladder.mjs';
import {hourlyCap,ENTRY_PROFILES,LADDER_PROFILES,GROW_PROFILES,FILL_COSTS,GRID_PROFILES,GRID_STEPS,GRID_OPEN,gridId,REAL_FEE,SEVEN_PROFILES,preparationCases,TRIAL_VARIANTS,TRIAL_CAPITAL_KRW,TRIAL_ENTRY_BPS} from './gate_strategy_variants.mjs';

export const TRIAL_FILE='gate-strategy-trial.json';
const BAR=300000,DAY=86400000,VERSION=1;
export const SEVEN_FILE='gate-seven-atr-v1.json';
export const PREP_FILE='gate-preparation-trial.json';
export const ENTRY_FILE='gate-entry-trial.json';
export const LADDER_FILE='gate-ladder-trial.json';
export const GROW_FILE='gate-grow-trial.json';
export const GRID_FILE='gate-grid-trial.json';
const prepProfiles={live:TRIAL_VARIANTS.live,C:TRIAL_VARIANTS.C};
for(const {id,change:c} of preparationCases()){
 if(id==='halfAll')prepProfiles[id]={...TRIAL_VARIANTS.live,label:'기존 절반',coin:10};
 else prepProfiles[id]={...TRIAL_VARIANTS.C,label:id,coin:c.maxMarginPct,total:c.maxTotalMarginPct??60,
  drift:c.entryDriftBps,protect:Boolean(c.gateAddsHard)};
}
const entryKey=(r,end)=>[r.symbol,r.direction,end].join('|');
// Three at once is the real account's rule: two while a ladder adds, three on a side. The other numbers are only a number.
const openLimits=open=>({maxOpen:open,maxOpenWhenAdding:open===3?2:0,maxSameSide:open===3?3:0});
const isGrowing=profiles=>profiles===GROW_PROFILES||profiles===GRID_PROFILES;
/** The three comparisons that run today fill as the real account does since 2026-12-25 (FILL_COSTS; state.fills 'last'). Before, they took profit and sold
 * at the mark, a price nobody pays: 가상 Gate, which did the same, sold what a take profit leaves 0.67 % above it on average, the real account 0.09 % below.
 * A file from before is kept beside the new one, shown folded, and the comparison starts again: its rules count trades and days. */
const isReal=profiles=>isGrowing(profiles)||profiles===LADDER_PROFILES;
function putAway(file){
 const name=n=>file.replace(/\.json$/,`-mark${n>1?n:''}.json`),first=name(1);
 if(fs.existsSync(file)&&JSON.parse(fs.readFileSync(file,'utf8')).fills!=='last'){let n=1;while(fs.existsSync(name(n)))n++;fs.renameSync(file,name(n))}
 if(!fs.existsSync(first))return null;
 try{
  const s=JSON.parse(fs.readFileSync(first,'utf8'));
  return {startedAt:s.startedAt,endedAt:s.asOf,fx:s.fx,books:Object.fromEntries(Object.entries(s.books).map(([id,b])=>[id,{trades:b.trades,wins:b.wins,netUSD:ledger.equity(b)-s.capital}]))};
 }catch{return null}
}
function start(at,fx,config,profiles){
 const rules=JSON.stringify(profiles);
 if(!Number.isFinite(fx)||fx<500||fx>5000)return null;
 // The real account's rules, so only from its configuration: any other one has another coin limit, trail and grades.
 if(isGrowing(profiles)&&config?.mode!=='LIVE')return null;
 const capital=TRIAL_CAPITAL_KRW/fx;
 const common={...ladderReplayConfig(config,{name:'strategies'}),maxMarginPct:20,steps:[4,2,4,6],
  finalLineRoePct:75,fullStepFinalLineRoePct:60,maxHoldMin:360,fullStepMaxHoldMin:180,
  entryBps:TRIAL_ENTRY_BPS,ladderDelayMs:Number(config.ladderDelayMs)||5000};
 const books={},configs={};
 for(const [id,v] of Object.entries(profiles)){
  configs[id]={...common,...(v.steps?{steps:v.steps}:{}),...(v.costs?{costs:v.costs,tradeFills:true,entrySlipBps:v.costs.entry,addSlipBps:v.costs.add,exitSlipBps:v.costs.exit,stopSlipBps:v.costs.stop}:{}),...(v.open?{openLimits:openLimits(v.open)}:{}),...(v.coin?{maxMarginPct:v.coin,trialLimits:{coin:v.coin,total:v.total??60,protect:!!v.protect,...(v.stop?{pause:v.pause,stop:v.stop}:{})}}:{}),sideMult:{SHORT:v.short},spacingMinPct:v.gap,shortMinMovePct:v.move,
   rsiExtremeOff:!v.rsi,blockSideDepth:v.depth,availableCap:id!=='paper'};
  books[id]={...ledger.book(capital),cooldown:{},passed:0};
  if(isReal(profiles))Object.assign(books[id],{deep:0,worst:0,best:0});
  if(isGrowing(profiles))books[id].used=0;
  if(profiles===SEVEN_PROFILES){
   books[id].filtered={trades:0,wins:0,net:0};
   books[id].evaluated=0;
  }
 }
 return {version:VERSION,rules,...(isReal(profiles)?{fills:'last'}:{}),startedAt:at,asOf:0,fx,capital,books,configs,seen:{},signals:0,pending:[],expired:0,stale:[]};
}
function verify(s,profiles){
 const rules=JSON.stringify(profiles),ids=Object.keys(profiles);
 if(s?.version!==VERSION||s.rules!==rules||!(s.startedAt>0&&Number.isFinite(s.asOf)&&s.asOf>=s.startedAt)||
    !(s.fx>=500&&s.fx<=5000)||Math.abs(s.capital*s.fx-TRIAL_CAPITAL_KRW)>.01||!Number.isFinite(s.capital)||
    !Array.isArray(s.pending)||!s.seen||!Array.isArray(s.stale))throw Error('STRATEGY_STATE');
 for(const id of ids){
  const b=s.books[id],v=profiles[id],c=s.configs[id];
  if(profiles===SEVEN_PROFILES&&(!b.filtered||!Number.isFinite(b.filtered.net)||!Number.isInteger(b.evaluated)||
    c.trialLimits?.pause!==v.pause||c.trialLimits?.stop!==v.stop))throw Error('SEVEN_RULES');
  if(v.coin&&(c.maxMarginPct!==v.coin||c.trialLimits?.coin!==v.coin||c.trialLimits.total!==(v.total??60)||c.trialLimits.protect!==!!v.protect))throw Error('PREP_LIMITS');
  if(v.steps&&JSON.stringify(c.steps)!==JSON.stringify(v.steps))throw Error('LADDER_STEPS');
  if(v.open&&JSON.stringify(c.openLimits)!==JSON.stringify(openLimits(v.open)))throw Error('GRID_LIMITS');
  if(v.costs&&(JSON.stringify(c.costs)!==JSON.stringify(v.costs)||c.tradeFills!==true||![b.deep,b.worst,b.best,...(isGrowing(profiles)?[b.used]:[])].every(Number.isFinite)))throw Error('FILL_RULES');
  if(c.spacingMinPct!==v.gap||c.rsiExtremeOff!==!v.rsi||c.sideMult.SHORT!==v.short||c.shortMinMovePct!==v.move||
    !Number.isFinite(ledger.equity(b))||!Number.isFinite(ledger.reserve(b))||
    Math.abs(b.balance-s.capital-b.profit+b.loss)>.0001||b.entries!==b.trades+b.open.length||
    !b.cooldown||b.open.some(p=>!(p.sig.leverage>0&&p.sig.leverage<=v.cap))||
    new Set(b.open.map(p=>p.symbol)).size!==b.open.length)throw Error('STRATEGY_LEDGER');
 }
}
/** When and how the 추매 단계 comparison is judged, fixed before there was a result (Neon and Claude, 2026-12-22;
 * research/scalp_ladder_shape.md). `strict`: the real account's entries, the main one; `wide`: every signal from 75 points.
 * `deep`: trades of the present shape (4·2·4·6) that filled three steps or more — only there the shapes differ. */
export const LADDER_RULES=Object.freeze({wide:Object.freeze({trades:250,deep:15}),strict:Object.freeze({trades:60,deep:5}),minDays:21,maxDays:60,
 pfMore:.05,mddTimes:1.2,worstTimes:1.1});
/** {state:'WAIT'|'CHANGE'|'KEEP'|'ALL_LOSING', steps?, enough, progress, checks}. It only says what the rules give: the real account
 * is never changed by it. Too few trades after maxDays: KEEP. */
export function ladderVerdict(s){
 const R=LADDER_RULES,of=(group,k)=>s.books[`${group}-${k}`],base={strict:of('strict','4246'),wide:of('wide','4246')},days=(s.asOf-s.startedAt)/DAY;
 const pf=(b,x=0)=>{const g=b.profit-Math.max(0,x),l=b.loss+Math.min(0,x);return l>1e-9?g/l:g>1e-9?Infinity:0},net=(b,x=0)=>b.profit-b.loss-x;
 const progress={days:Math.floor(days),...Object.fromEntries(['strict','wide'].map(g=>[g,{trades:base[g].trades,deep:base[g].deep}]))};
 const enough=['strict','wide'].every(g=>base[g].trades>=R[g].trades&&base[g].deep>=R[g].deep);
 const checks=Object.fromEntries(['235','135'].map(k=>{
  const a=of('strict',k),b=base.strict,w=of('wide',k),v=base.wide;
  const without=key=>net(a,a[key])>net(b,b[key])&&pf(a,a[key])>=pf(b,b[key]);
  return [k,{profit:net(a)>0,more:net(a)>net(b),pf:pf(a)>=pf(b)+R.pfMore,mdd:-a.mdd<=-b.mdd*R.mddTimes,worst:-a.worst<=-b.worst*R.worstTimes,
   withoutWorst:without('worst'),withoutBest:without('best'),widePf:pf(w)>=pf(v),wideMdd:-w.mdd<=-v.mdd*R.mddTimes}];
 }));
 const out={enough,progress,checks};
 if(!(days>=R.maxDays||enough&&days>=R.minDays))return {state:'WAIT',...out};
 if(!enough)return {state:'KEEP',...out};
 if(['4246','235','135'].every(k=>net(of('strict',k))<=0))return {state:'ALL_LOSING',...out};
 const rate=k=>{const b=of('strict',k);return net(b)/Math.max(1e-9,-b.mdd)};
 const pass=['235','135'].filter(k=>Object.values(checks[k]).every(Boolean)).sort((x,y)=>rate(y)-rate(x));
 return pass.length?{state:'CHANGE',steps:pass[0],...out}:{state:'KEEP',...out};
}
/** When and how 추매 금액 늘리기 is judged, once, fixed before it had a trade (2026-12-24, research/scalp_growing_adds.md). A win of these ladders
 * is about 1 % of the coin limit and a stop 60-75 % of it, so nothing is said before the present shape has met `stops` of them. */
export const GROW_RULES=Object.freeze({trades:200,stops:5,minDays:30,maxDays:120,pf:1.15});
/** {state:'WAIT'|'EARNS'|'LESS_LOSS'|'KEEP'|'TOO_FEW', id?, progress, checks}. EARNS: the shape makes money by itself, also without its best
 * trade, more than the present one and with no deeper a drawdown. LESS_LOSS: only better than the present one. The real account is never
 * changed by it. */
export function growVerdict(s){
 const R=GROW_RULES,base=s.books.now,days=(s.asOf-s.startedAt)/DAY,net=b=>b.profit-b.loss,pf=b=>b.loss>1e-9?b.profit/b.loss:b.profit>1e-9?Infinity:0;
 const progress={days:Math.floor(days),trades:base.trades,stops:base.stops},enough=base.trades>=R.trades&&base.stops>=R.stops,ids=Object.keys(s.books).filter(k=>k!=='now');
 const checks=Object.fromEntries(ids.map(k=>{const b=s.books[k];
  return [k,{profit:net(b)>0,pf:pf(b)>=R.pf,withoutBest:net(b)-Math.max(0,b.best)>0,more:net(b)>net(base),mdd:-b.mdd<=-base.mdd+1e-9}]}));
 const out={progress,checks},top=list=>list.sort((x,y)=>net(s.books[y])-net(s.books[x]))[0];
 if(!(days>=R.maxDays||enough&&days>=R.minDays))return {state:'WAIT',...out};
 if(!enough)return {state:'TOO_FEW',...out};
 const earns=top(ids.filter(k=>Object.values(checks[k]).every(Boolean)));if(earns)return {state:'EARNS',id:earns,...out};
 const less=top(ids.filter(k=>checks[k].more));return less?{state:'LESS_LOSS',id:less,...out}:{state:'KEEP',...out};
}
/** 추매 횟수 × 최대 포지션, judged once by rules fixed before it had a trade (2026-12-24). The best of 24 looks good by luck alone, and many adds
 * look good until their first stops, so a cell passes only when it has met `stops` of them and still makes money: also without its best
 * trade, with `extraCost` more on every fill, with `pf`, and with the cells above, below and beside it making money too. Drawn again from
 * the four years, cells that only break even pass one time in three (more than one in two without the stops and the extra cost). */
export const GRID_RULES=Object.freeze({trades:200,stops:3,minDays:30,maxDays:120,pf:1.15,extraCost:.001});
/** {state:'WAIT'|'PASS'|'NONE'|'TOO_FEW', passed, id?, progress}. progress counts the cell with three adds and three coins. */
export function gridVerdict(s){
 const R=GRID_RULES,ref=s.books[gridId(3,3)],days=(s.asOf-s.startedAt)/DAY,net=b=>b.profit-b.loss,enough=ref.trades>=R.trades&&ref.stops>=R.stops;
 const at=(a,i)=>s.books[gridId(a,GRID_OPEN[i])],passed=[];
 for(let a=0;a<GRID_STEPS.length;a++)for(let i=0;i<GRID_OPEN.length;i++){
  const b=at(a,i),near=[at(a-1,i),at(a+1,i),at(a,i-1),at(a,i+1)].filter(Boolean);
  // The fees are the filled notional at REAL_FEE.paid, so the extra cost of the same fills follows from them.
  if(b.stops>=R.stops&&net(b)-b.fees/REAL_FEE.paid*R.extraCost>0&&b.profit>=R.pf*b.loss&&net(b)-Math.max(0,b.best)>0&&near.every(x=>net(x)>0))passed.push(gridId(a,GRID_OPEN[i]));
 }
 const out={progress:{days:Math.floor(days),trades:ref.trades,stops:ref.stops},passed};
 if(!(days>=R.maxDays||enough&&days>=R.minDays))return {state:'WAIT',...out};
 if(!enough)return {state:'TOO_FEW',...out};
 return passed.length?{state:'PASS',id:[...passed].sort((x,y)=>net(s.books[y])-net(s.books[x]))[0],...out}:{state:'NONE',...out};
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
   if(profile.from75&&sig.grade==='B'){reject('BELOW_75');continue}
   if(profile.flat&&sig.trend4h!=='range'){reject('TREND_NOT_FLAT');continue}
   if(sig.at-(b.cooldown[sig.symbol]??-Infinity)<3600000){reject('COOLDOWN');continue}
   b.cooldown[sig.symbol]=sig.at;
   if(profile.drift||profiles===SEVEN_PROFILES){
    const close=r.candle?.close;
    if(!(Number.isFinite(close)&&close>0)){reject('NO_REFERENCE');continue}
    sig.driftReference=close;
   }
   sig.leverage=Math.min(sig.leverage,profile.cap);
   b.passed++;accepted[id]=sig;
  }
  if(Object.keys(accepted).length)s.pending.push({symbol:r.symbol,at:r.at,until:profiles===SEVEN_PROFILES?Math.min(end+BAR,r.at+30000):end+BAR,accepted});
 }
}
function advance(s,{now:t,signals=[],rates=new Map(),marks=new Map(),bars=new Map(),addLog=null,quotes=new Map(),entryOnly=false},profiles){
 const ids=Object.keys(profiles);
 collect(s,signals,t,profiles);
 const stale=new Set();
 const seven=profiles===SEVEN_PROFILES,real=isReal(profiles);
 // The comparisons that fill at the last traded price look at a coin only with one: by the mark alone a held position could end otherwise.
 const known=(p,m)=>ledger.fresh(m,t)&&m.at>=p.lastAt&&(!real||m.last>0);
 for(const id of ids){
  const b=s.books[id];
  ledger.update(b,t);
  b.closed=b.closed.filter(x=>x.exitAt>t-2*DAY);
  // 24 books: only what the table and the rules read is kept.
  if(profiles===GRID_PROFILES){if(b.recent.length>10)b.recent.length=10;const k=Object.keys(b.days);for(const d of k.slice(0,Math.max(0,k.length-7)))delete b.days[d]}
  if(seven&&entryOnly){
   for(const p of b.open)if(!ledger.fresh({at:p.lastAt,mark:p.mark},t))stale.add(p.symbol);
   continue;
  }
  for(const p of b.open){
   const m=marks.get(p.symbol);
   if(known(p,m))p.mark=m.mark;
   else stale.add(p.symbol);
  }
  // Revalue all holdings together before any new exposure.
  const guarded=s.configs[id].trialLimits?.protect;
  if(guarded)ledger.protect(b,t,s.configs[id].trialLimits);
  for(const p of [...b.open]){
   const m=marks.get(p.symbol);
   if(!known(p,m))continue;
   const staleRisk=guarded&&b.open.some(h=>stale.has(h.symbol));
   if(!ledger.step(b,p,m,t,s.configs[id],addLog,staleRisk))b.open.splice(b.open.indexOf(p),1);
   if(guarded)ledger.protect(b,t,s.configs[id].trialLimits);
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
  let m=marks.get(e.symbol);
  const rate=Number(rates.get(e.symbol)),q=quotes.get(e.symbol);
  if(seven){
   if(!validQuote(q,e.at,t)){wait.push(e);continue}
   const dir=Object.values(e.accepted)[0].direction;
   m={mark:dir==='LONG'?q.ask:q.bid,at:q.receivedAt};
  }
  if(!ledger.fresh(m,t)||m.at<e.at||!(rate>0&&rate<.01)||real&&!(m.last>0)){wait.push(e);continue}
  const atr=seven?q.atr:atr1hFromBars(bars.get(e.symbol)||[],t);
  for(const [id,sig] of Object.entries(e.accepted)){
   const b=s.books[id];
   const drift=(sig.direction==='LONG'?1:-1)*(m.mark/sig.driftReference-1)*10000;
   if(seven){
    if((q.ask-q.bid)*20000/(q.ask+q.bid)>25+1e-8){ledger.count(b.rejected,'SPREAD');continue}
    b.evaluated++;
    sig.leverage=Math.min(sig.leverage,hourlyCap(profiles[id].hourly,atr));
   }
   if(profiles[id].drift&&drift>profiles[id].drift+1e-8){
    ledger.count(b.rejected,'ENTRY_DRIFT');continue;
   }
   // The comparisons of today pay what the real account pays and take profit where it does.
   const p=ledger.admit(b,'base',sig,m,t,s.configs[id],real?REAL_FEE.plan:rate,Number.isFinite(atr)?atr:null,b.open.some(p=>stale.has(p.symbol)),real?REAL_FEE.paid:null);
   if(!p)continue;
   if(seven){
    p.entryAudit={signalAt:e.at,barAt:sig.barAt,signalClose:sig.driftReference,quote:m.mark,quoteAt:q.sourceTime,
     atr,drift,leverage:sig.leverage,wouldSkip:id==='noDrift'&&drift>10+1e-8&&!!e.accepted['C-4@30R']};
   }
   b.open.push(p);b.entries++;b.maxCount=Math.max(b.maxCount,p.n);
   for(const g of ledger.dist(b,p))g.entries++;
   if(seven&&profiles[id].protect)ledger.protect(b,t,s.configs[id].trialLimits);
   else ledger.update(b,t);
  }
 }
 s.pending=wait;s.asOf=t;
}
function describe(p){
 return {...ledger.card(p),...(p.entryAudit?{entryAudit:p.entryAudit}:{}),leverage:p.sig.leverage,score:p.sig.score,grade:p.sig.grade,spacingPct:p.spacing,
  removed:p.sig.rsiPts??0,lagMs:p.at-p.sig.signalAt};
}
export class GateStrategyTrial{
 constructor({directory,preparation=false,seven=false,entry=false,ladder=false,grow=false,grid=false,onVerdict=null}={}){
  this.onVerdict=onVerdict;this.judge=grid?gridVerdict:grow?growVerdict:null;
  this.profiles=grid?GRID_PROFILES:grow?GROW_PROFILES:ladder?LADDER_PROFILES:entry?ENTRY_PROFILES:seven?SEVEN_PROFILES:preparation?prepProfiles:TRIAL_VARIANTS;
  this.ids=Object.keys(this.profiles);
  this.file=directory?path.join(directory,grid?GRID_FILE:grow?GROW_FILE:ladder?LADDER_FILE:entry?ENTRY_FILE:seven?SEVEN_FILE:preparation?PREP_FILE:TRIAL_FILE):null;
  this.state=null;this.old=this.file&&isReal(this.profiles)?putAway(this.file):null;
  if(this.file&&fs.existsSync(this.file)){
   const saved=JSON.parse(fs.readFileSync(this.file,'utf8'));
   verify(saved,this.profiles);this.state=saved;
  }
 }
 tick(input){
  const {now,signals=[],config,fx}=input,prev=this.state;
  if(!(now>0)||prev&&prev.asOf>=now)return;
  if(prev&&!prev.pending.length&&this.ids.every(id=>!prev.books[id].open.length)&&
    ledger.day(prev.asOf)===ledger.day(now)&&!signals.some(r=>eligible(r,prev,now))&&!this.#due(prev,now)){
   prev.asOf=now;this.#tell(now);return;
  }
  const s=prev?structuredClone(prev):start(now,fx,config,this.profiles);
  if(!s)return;
  advance(s,input,this.profiles);verify(s,this.profiles);
  // Judged once: the first answer the rules give is kept, whatever the books do afterwards.
  if(this.#due(s,now)){const v=this.judge(s);s.judged={at:now,...v,books:Object.fromEntries(this.ids.map(k=>{const b=s.books[k];return [k,{trades:b.trades,wins:b.wins,stops:b.stops,net:b.profit-b.loss,mddPct:b.mdd}]}))};}
  // All books commit together. A failed write or bad ledger never resets the comparison.
  // The 24 books are 0.2 MB: written when something happened (an entry, a fill, a take, a close, a new day, the judgement), else twice a minute.
  const mark=this.profiles===GRID_PROFILES?JSON.stringify([ledger.day(now),s.pending.length,!!s.judged,...this.ids.map(id=>{const b=s.books[id];return [b.entries,b.trades,...b.open.map(p=>p.snap.runner?-1:p.snap.filled)]})]):null;
  if(mark===null||mark!==this.savedMark||now-this.savedAt>=30000){this.#save(s);this.savedMark=mark;this.savedAt=now}
  this.state=s;this.#tell(now);
 }
 #save(s){
  if(!this.file)return;
  fs.mkdirSync(path.dirname(this.file),{recursive:true});
  fs.writeFileSync(this.file+'.tmp',JSON.stringify(s));
  fs.renameSync(this.file+'.tmp',this.file);
 }
 #due(s,now){return !!this.judge&&!s.judged&&this.judge({...s,asOf:now}).state!=='WAIT'}
 /** The judgement is told once: onVerdict answers true when the message has gone out, else it is tried again ten minutes later. */
 #tell(now){
  const j=this.state?.judged;if(!j||j.toldAt||!this.onVerdict||this.telling||now-(this.triedAt??-Infinity)<600000)return;
  this.telling=true;this.triedAt=now;
  void Promise.resolve().then(()=>this.onVerdict(j,this.state)).then(ok=>{const s=this.state;if(ok===true&&s.judged&&!s.judged.toldAt){s.judged.toldAt=now;this.#save(s)}}).catch(()=>{}).finally(()=>{this.telling=false});
 }
 positions(){return this.state?this.ids.flatMap(id=>this.state.books[id].open.map(describe)):[]}
 watched(){return this.state?[...new Set([...this.state.pending,...this.positions()].map(x=>x.symbol))]:[]}
 status(actual=[]){
  const s=this.state,old=this.old?{old:this.old}:{};if(!s)return {enabled:true,ready:false,...old};
  if(this.profiles===GRID_PROFILES){
   const c=s.configs[gridId(3,3)];
   return {enabled:true,ready:true,...old,costs:FILL_COSTS,startedAt:s.startedAt,asOf:s.asOf,capitalKRW:TRIAL_CAPITAL_KRW,fx:s.fx,signals:s.signals,waiting:s.pending.length,stale:s.stale,
    coinKRW:TRIAL_CAPITAL_KRW*c.maxMarginPct/100*(c.capShare||1),steps:GRID_STEPS,open:GRID_OPEN,rules:GRID_RULES,verdict:s.judged??gridVerdict(s),
    cells:Object.fromEntries(this.ids.map(id=>{const b=s.books[id];return [id,{netUSD:ledger.equity(b)-s.capital,mddPct:b.mdd,trades:b.trades,winPct:b.trades?100*b.wins/b.trades:null,stops:b.stops,held:b.open.length,avgMarginUSD:b.trades?b.used/b.trades:null}]}))};
  }
  const books={};
  for(const id of this.ids){
   const b=s.books[id],result=ledger.summary(b,'base',s.capital);
   const {common,only,byCount,days,...stats}=result;
   const closedDays=Object.entries(days).filter(([d])=>d<ledger.day(s.asOf)).map(([,v])=>v);
   if(this.profiles===SEVEN_PROFILES){
    stats.evaluated=b.evaluated;stats.filtered=b.filtered;
    stats.pausedDays=Object.values(days).filter(d=>d.wasPaused).length;
    stats.stoppedDays=Object.values(days).filter(d=>d.stopped).length;
    stats.dayAddBlocks=b.dayAddBlocks??0;
    stats.daysKst=Object.entries(days).slice(-31).map(([day,d])=>({day,net:d.net,mddPct:d.mddPct,stopped:d.stopped,paused:!!d.wasPaused}));
    const entries=[...b.recent,...b.open];
    stats.paired=actual.flatMap(r=>{
     const match=entries.find(p=>p.symbol===r.symbol&&p.direction===r.direction&&p.entryAudit?.barAt>0&&p.entryAudit.barAt===r.barAt);
     if(!match)return [];
     const a=match.entryAudit;
     return [{symbol:r.symbol,direction:r.direction,barAt:r.barAt,actualAt:r.at,actualPrice:r.entryPrice,
      actualBps:r.signalBps,quoteAt:a.quoteAt,quote:a.quote,quoteBps:a.drift}];
    });
   }
   books[id]={...stats,positions:b.open.map(describe),passed:b.passed,winPct:b.trades?100*b.wins/b.trades:null,pf:b.loss>1e-9?b.profit/b.loss:null,
    ...(b.deep===undefined?{}:{deep:b.deep,worstUSD:b.worst,bestUSD:b.best}),...(b.used===undefined?{}:{avgMarginUSD:b.trades?b.used/b.trades:null}),lossDays:closedDays.filter(d=>d.net<0).length,days:closedDays.length,recent:b.recent.slice(0,15)};
  }
  return {enabled:true,ready:true,...old,...(isReal(this.profiles)?{costs:FILL_COSTS}:{}),startedAt:s.startedAt,asOf:s.asOf,capitalKRW:TRIAL_CAPITAL_KRW,capitalUSD:s.capital,
   fx:s.fx,signals:s.signals,waiting:s.pending.length,expired:s.expired,stale:s.stale,entryBps:TRIAL_ENTRY_BPS,
   profiles:this.profiles,books,...(this.profiles===LADDER_PROFILES?{verdict:ladderVerdict(s),rules:LADDER_RULES}:{}),
   ...(this.profiles===GROW_PROFILES?{verdict:s.judged??growVerdict(s),rules:GROW_RULES,
    coinKRW:TRIAL_CAPITAL_KRW*s.configs.now.maxMarginPct/100*(s.configs.now.capShare||1)}:{})};
 }
}

// A clock mismatch, stale depth and a slow request need different remedies.
function quoteIssue(q,at,now){
 if(q?.ok!==true)return ['BOOK_MISSING_OR_MALFORMED','BOOK_CROSSED','BOOK_TIME_MISSING','BOOK_STALE'].find(k=>q?.reasons?.includes(k))??'INVALID';
 if(![q.sourceTime,q.receivedAt,q.atr,q.ask,q.bid].every(x=>Number.isFinite(x)&&x>0)||q.ask<=q.bid)return 'INVALID';
 if(q.sourceTime<at||q.receivedAt<at)return 'BEFORE_SIGNAL';
 if(q.sourceTime>now||q.receivedAt>now)return 'CLOCK_AHEAD';
 if(now-q.sourceTime>1000||now-q.receivedAt>1000)return 'STALE';
 return null;
}
const validQuote=(q,at,now)=>!quoteIssue(q,at,now);

// Read only the 15 consecutive, completed hourly bars before this signal.
// A hole must not silently produce a lower ATR and a higher leverage.
export function closedHourAtr(rows,at){
 const H=3600000,end=Math.floor(at/H)*H;
 const closed=rows.filter(r=>r[0]<end&&r[6]<end).slice(-15);
 if(closed.length!==15||closed.some(([t,o,h,l,c],i)=>t!==end-(15-i)*H||
   ![o,h,l,c].every(x=>Number.isFinite(x)&&x>0)||l>Math.min(o,c)||h<Math.max(o,c)))return null;
 return atrPct(closed,{now:end});
}

// Single public quote per pending symbol shared by all seven arms. The existing
// five-second mark checks continue even when the REST reads are slow.
export class SevenFeed{
 constructor({trial,readHours,readDepth,rate,now=Date.now,available=()=>true,wait=ms=>new Promise(r=>setTimeout(r,ms))}){
  Object.assign(this,{trial,readHours,readDepth,rate,now,available,wait});
  this.pending=new Set();this.stats={requests:0,valid:0,failed:0,late:0,unpriced:0,reasons:{}};
 }
 tick(input){
  this.trial.tick(input);
  const jobs=[];
  for(const {symbol,at,until} of this.trial.state?.pending??[]){
   if(this.pending.size>=3||this.pending.has(symbol)||this.now()>=until)continue;
   this.pending.add(symbol);
   jobs.push(this.sample(symbol,at,until).finally(()=>this.pending.delete(symbol)));
  }
  return Promise.all(jobs);
 }
 // The one-off public health check never calls the ledger or reuses its quote.
 async probe(){
  if(this.pending.size||!this.available())return;
  const at=this.now();
  const {diagnostic}=await this.read('BTCUSDT',at,at+30000);
  this.stats.probe=diagnostic;
 }
 async read(symbol,at,until){
  const start=this.now(),diagnostic={at:start};
  const result=(reason,extra={})=>({diagnostic:{...diagnostic,reason,elapsedMs:this.now()-start},...extra});
  let stage='HOURS';
  try{
   const atr=closedHourAtr(await this.readHours(symbol),at);
   diagnostic.hourMs=this.now()-start;
   if(!(atr>0))return result('ATR');
   const rate=Number(this.rate(symbol));
   if(!(rate>0&&rate<.01))return result('RATE');
   if(!this.available()||this.now()>=until)return result('EXPIRED');
   stage='DEPTH';
   for(let i=0;i<2;i++){
    const sent=this.now(),q={...await this.readDepth(symbol),atr};
    diagnostic.depthMs=this.now()-sent;
    const ahead=q.sourceTime-this.now();
    diagnostic.sourceAgeMs=Number.isFinite(ahead)?-ahead:null;
    // Wait out small clock differences. Never shift a timestamp or extend either deadline.
    if(q.ok&&ahead>0&&ahead<=150&&q.sourceTime<until){
     diagnostic.waitMs=Math.ceil(ahead);
     await this.wait(diagnostic.waitMs);
    }
    const now=this.now();
    if(!this.available()||now>=until)return result('EXPIRED');
    const issue=quoteIssue(q,at,now);
    // A snapshot taken just before the signal cannot be used even if it
    // arrives afterwards. Request a new one once, preserving the cutoff.
    if(i===0&&issue==='BEFORE_SIGNAL'&&at-q.sourceTime<=1000&&q.receivedAt>=at){
     const delay=Math.max(100,Math.ceil(at-q.sourceTime)+100);
     if(now+delay<until){
      diagnostic.retryMs=delay;
      await this.wait(delay);
      if(!this.available()||this.now()>=until)return result('EXPIRED');
      continue;
     }
    }
    return issue?result(issue):result('OK',{q,rate});
   }
  }catch{return result(stage+'_ERROR')}
 }
 async sample(symbol,at,until){
  const stats=this.stats;
  stats.requests++;
  const {diagnostic,q,rate}=await this.read(symbol,at,until);
  stats.last=diagnostic;
  const now=this.now();
  let reason=diagnostic.reason;
  if(q){
   if(!this.available()||now>=until)reason='EXPIRED';
   else if(!validQuote(q,at,now))reason=quoteIssue(q,at,now);
   else try{
    this.trial.tick({now,entryOnly:true,quotes:new Map([[symbol,q]]),rates:new Map([[symbol,rate]])});
    stats.valid++;return;
   }catch{reason='LEDGER_ERROR'}
  }
  diagnostic.reason=reason;
  stats.reasons[reason]=(stats.reasons[reason]??0)+1;
  if(reason==='RATE'||reason==='ATR')stats.unpriced++;
  else if(reason.endsWith('_ERROR'))stats.failed++;
  else stats.late++;
 }
}
