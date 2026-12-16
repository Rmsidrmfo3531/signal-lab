// Strategy study (replay only, never applied): many entry / exit / portfolio settings of the scalp ladder replayed on the
// same logged scan signals and 5m bars as the daily backtest, split in time (train = the first part, test = the rest) so
// a setting is picked on one period and judged on another. Asked by the user on 2026-12-11 ("안전하지만 수익은 높고, 매매도
// 많은 … 조건들로 … 여러 가지 구상을 해보라"). Nothing here places, sizes or changes an order: the executors never read it.
//
// The pool: every logged scan signal the replay can score, from STUDY_DEFAULTS.poolMinScore up, with the score filters
// opened (EU counter-trend, B-grade SHORT, SHORT move floor) so each setting can apply its own; the guards the replay can
// not recompute (REPLAY_KEPT_SKIPS) stay out, as in the daily backtest. Each setting then filters the pool the way
// prepareReplaySignal does, keeps one signal per coin an hour (selectReplaySignals), replays every signal with
// simulateLadderReplay and applies the portfolio rules (applyPortfolioRules) over the whole period, so a trade taken in
// the test part also saw the trades before it.
//
// Settings: the package (the baseline), each value of each dimension alone (sensitivity), a seeded random sample of the
// whole space, and every one-value change around the best few of those on the train part. Picked on the train part only
// (four profiles: safe, balanced, aggressive, active), then shown with their test part, three equal time folds and the
// whole period, next to the package. The rank correlation of the train and test scores of every setting says how far a
// train pick can be trusted.
import {scoreScalpSetup} from './scalp_reversal.mjs';
import {
 prepareReplaySignal,replaySizing,simulateLadderReplay,replayBarRange,applyPortfolioRules,summarizeReplay,replayCapitalUSD,
 kstParts,isShortMoveConfirmedBelow,
} from './daily_backtest.mjs';

export const STUDY_VERSION=2;
const MIN=60_000,HOUR=60*MIN,DAY=24*HOUR;
export const STUDY_DEFAULTS=Object.freeze({
 poolMinScore:55,
 maxPool:4000,
 cooldownMs:60*MIN,      // selectReplaySignals' one signal per coin an hour
 trainShare:0.6,
 folds:3,
 randomSamples:160,
 refineTop:5,
 seed:20261211,
 maxConfigs:700,
 maxMs:25*MIN,           // wall clock (performance-independent): a study past it stops and reports what it has
 minTrainTradesShare:0.5, // a setting with fewer train trades than this share of the package's is not picked
 topList:12,
});

const num=v=>{if(v===null||v===undefined||v==='')return null;const n=Number(v);return Number.isFinite(n)?n:null};
const pos=v=>{const n=num(v);return n!==null&&n>0?n:null};
const r2=v=>Number.isFinite(v)?Math.round(v*100)/100:0;
const r1=v=>Number.isFinite(v)?Math.round(v*10)/10:0;
const kstDay=ts=>kstParts(ts).day;
const SCORE_PARTS=['movePct','trend4h','btcTrend4h','moveAtr','retracedPct','climaxVolume','netRR','rsiExtreme'];

// ---- Pool ------------------------------------------------------------------------------------------------------------
/** The score items of a record under today's rules (scoreScalpSetup on its inputs), else its saved breakdown, else null. */
export function scoreParts(rec){
 const dir=rec?.direction;
 if(rec?.evidence){
  const trend4h=rec.trend4h??(rec.withTrend===true?(dir==='LONG'?'up':'down'):rec.withTrend===false?(dir==='LONG'?'down':'up'):null);
  const r=scoreScalpSetup({direction:dir,evidence:rec.evidence,trend4h,btcTrend4h:rec.btcTrend4h??null,netRR:num(rec.plan?.netRR),config:{}});
  if(r?.breakdown)return Object.fromEntries(SCORE_PARTS.map(k=>[k,num(r.breakdown[k])??0]));
 }
 const b=rec?.score?.breakdown;
 return b&&typeof b==='object'?Object.fromEntries(SCORE_PARTS.map(k=>[k,num(b[k])??0])):null;
}
/** The open config the pool is prepared with: the package with its score filters off and the pool floor as its gate. */
export function poolConfig(base,minScore=STUDY_DEFAULTS.poolMinScore){
 return {...base,minScore,euBlockCounterTrend:false,blockBShort:false,euShortMinScore:0,shortMinMovePct:0,sides:['LONG','SHORT']};
}
/** Every logged signal the replay can take at the pool floor, oldest first, with its score items and its logged reason. */
export function buildStudyPool(records,base,{poolMinScore=STUDY_DEFAULTS.poolMinScore,maxPool=STUDY_DEFAULTS.maxPool}={}){
 const cfg=poolConfig(base,poolMinScore),excluded={},out=[];
 for(const rec of Array.isArray(records)?records:[]){
  const p=prepareReplaySignal(rec,cfg);
  if(!p.ok){excluded[p.reason]=(excluded[p.reason]||0)+1;continue}
  out.push({...p.sig,parts:scoreParts(rec),loggedReason:rec.entered===true?'ENTERED':(rec.reason||null)});
 }
 out.sort((a,b)=>a.at-b.at);
 const pool=out.length>maxPool?out.slice(-maxPool):out;
 if(out.length>maxPool)excluded.MAX_POOL=out.length-maxPool;
 return {pool,excluded};
}

// ---- Settings ----------------------------------------------------------------------------------------------------------
/** Score weight sets: the score minus (1 - weight) x each item (the OI / CVD / whale bonus kept), within 0..100. */
export const WEIGHT_SETS=Object.freeze({
 base:{},
 noRsi:{rsiExtreme:0},
 noVolume:{climaxVolume:0},
 noRR:{netRR:0},
 trend15:{trend4h:1.5,btcTrend4h:1.5},
 move13:{movePct:1.3,moveAtr:1.3},
 retrace15:{retracedPct:1.5},
});
const STEP_SETS=Object.freeze({'2-2-4-6':[2,2,4,6],'3-2-4-6':[3,2,4,6],'4-2-4-6':[4,2,4,6],'1-2-3-6':[1,2,3,6],'2-2-4':[2,2,4],'1-1-2-4':[1,1,2,4],'2-3-4':[2,3,4]});
/** Positions at once with the same total margin: 4 or 5 slots shrink each ladder so 3 x 20 % stays the total. */
const SLOT_SETS=Object.freeze({3:{maxOpen:3,size:1,whenAdding:2},4:{maxOpen:4,size:0.75,whenAdding:3},5:{maxOpen:5,size:0.6,whenAdding:3}});
export const STUDY_DIMS=Object.freeze({
 minScore:[60,65,70,75],
 euBlock:[true,false],
 blockBShort:[true,false],
 shortMinMove:[0,3.5],
 weights:Object.keys(WEIGHT_SETS),
 shortMult:[0.5,0.75,1],
 longOnly:[false,true],
 slots:['3','4','5'],
 maxSameSide:[2,3],
 lossCooldownMin:[60,120,240],
 steps:Object.keys(STEP_SETS),
 tpNetPct:[0.6,0.8,1,1.2],
 partialPct:[20,30,50],
 trail:['0.3','0.4','0.5','0.8','atr0.25','atr0.4'],
 fullStepLine:[50,60,75],
 budgetMult:[0.7,0.85,1],
 maxHoldMin:[720,960,1440],
});
const EXIT_DIMS=['steps','tpNetPct','partialPct','trail','fullStepLine','maxHoldMin'];
/** The package's own value of each dimension (a value outside the list is kept as it is). */
export function baselineParams(base){
 const stepsKey=Object.keys(STEP_SETS).find(k=>STEP_SETS[k].join()===(base.steps||[]).join())??(base.steps||[]).join('-');
 return {minScore:num(base.minScore)??70,euBlock:base.euBlockCounterTrend!==false,blockBShort:base.blockBShort===true,shortMinMove:num(base.shortMinMovePct)??0,
  weights:'base',shortMult:num(base.sideMult?.SHORT)??1,longOnly:false,slots:String(num(base.maxOpen)||3),maxSameSide:num(base.maxSameSide)||3,
  lossCooldownMin:num(base.symbolLossCooldownMin)??120,steps:stepsKey,tpNetPct:num(base.tpNetPct)??0.8,partialPct:num(base.partialPct)??30,
  trail:String(num(base.trailPct)??0.5),fullStepLine:pos(base.fullStepFinalLineRoePct)??num(base.finalLineRoePct)??75,budgetMult:1,maxHoldMin:num(base.maxHoldMin)??1440};
}
/** A replay config from the package and the params. */
export function studyConfig(base,p){
 const slot=SLOT_SETS[p.slots]??{maxOpen:Number(p.slots)||base.maxOpen,size:1,whenAdding:base.maxOpenWhenAdding};
 const trail=String(p.trail),atr=trail.startsWith('atr')?Number(trail.slice(3)):null;
 const steps=STEP_SETS[p.steps]??String(p.steps).split('-').map(Number);
 const line=Number(p.fullStepLine),baseLine=num(base.finalLineRoePct)??75;
 const cfg={...base,minScore:p.minScore,euBlockCounterTrend:p.euBlock,blockBShort:p.blockBShort,shortMinMovePct:p.shortMinMove,
  // longMult / shortOnly: the long-size check (slot_grid.mjs SIDE_SIZE_GRID); unset = the package's own.
  sides:p.longOnly?['LONG']:p.shortOnly?['SHORT']:['LONG','SHORT'],sideMult:{...(base.sideMult||{}),SHORT:p.shortMult,...(num(p.longMult)>0?{LONG:num(p.longMult)}:{})},
  maxOpen:slot.maxOpen,maxOpenWhenAdding:slot.whenAdding,maxSameSide:Math.min(slot.maxOpen,Number(p.maxSameSide)||slot.maxOpen),
  symbolLossCooldownMin:p.lossCooldownMin,steps,tpNetPct:p.tpNetPct,partialPct:p.partialPct,partialTrail:p.partialPct>0&&p.partialPct<100,
  trailPct:atr?(num(base.trailPct)??0.5):Number(trail),maxHoldMin:p.maxHoldMin,scoreWeights:WEIGHT_SETS[p.weights]??{}};
 delete cfg.fullStepFinalLineRoePct;delete cfg.trailAtrMult;delete cfg.budgetMult;
 if(line>0&&line<baseLine)cfg.fullStepFinalLineRoePct=line;
 if(atr){cfg.trailAtrMult=atr;cfg.trailAtrMinPct=0.3;cfg.trailAtrMaxPct=1.5}
 const size=slot.size*(Number(p.budgetMult)||1);
 if(size!==1)cfg.budgetMult=size;
 return cfg;
}
const paramsKey=p=>Object.keys(STUDY_DIMS).map(k=>`${k}=${p[k]}`).join('|');
const exitKey=p=>EXIT_DIMS.map(k=>`${k}=${p[k]}`).join('|')+`|w=${p.weights}|s=${p.shortMult}|b=${p.budgetMult}|slots=${p.slots}`;
/** Named combinations checked on every run (v2, 2026-12-11 22:10 KST, from the first study's results): the single changes
 * that helped both the train and the test part without more risk, together, plus variants. Each is the package with these
 * values changed; they run right after the one-value pass, so the caps never skip them. */
export const STUDY_CANDIDATES=Object.freeze([
 {name:'robust3',label:'최대 보유 16시간 + 추적 0.3% + 부분 익절 20%',change:{maxHoldMin:960,trail:'0.3',partialPct:20}},
 {name:'robust3hold12',label:'최대 보유 12시간 + 추적 0.3% + 부분 익절 20%',change:{maxHoldMin:720,trail:'0.3',partialPct:20}},
 {name:'robust3score65',label:'위 조합 + 점수 65점',change:{maxHoldMin:960,trail:'0.3',partialPct:20,minScore:65}},
 {name:'robust3first2',label:'위 조합 + 첫 진입 2배 (4·2·4·6)',change:{maxHoldMin:960,trail:'0.3',partialPct:20,steps:'4-2-4-6'}},
 {name:'robust3first15',label:'위 조합 + 첫 진입 1.5배 (3·2·4·6)',change:{maxHoldMin:960,trail:'0.3',partialPct:20,steps:'3-2-4-6'}},
 {name:'activeSlots3',label:'매매 많은형, 동시 3개 유지',change:{minScore:75,blockBShort:false,weights:'move13',shortMult:0.75,lossCooldownMin:240,steps:'1-2-3-6',partialPct:50,trail:'0.3',fullStepLine:60,maxHoldMin:720}},
]);

/** The dimensions where params differ from the baseline, as {dim: value}. */
export function paramsDiff(p,b){const d={};for(const k of Object.keys(STUDY_DIMS))if(String(p[k])!==String(b[k]))d[k]=p[k];return d}
/** Seeded random numbers (mulberry32). */
function rng(seed){let a=seed>>>0;return ()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296}}

// ---- One setting -------------------------------------------------------------------------------------------------------
/** The score under a weight set. */
export function weightedScore(sig,weights){
 if(!weights||!sig.parts)return sig.score;
 let s=sig.score;
 for(const [k,w] of Object.entries(weights))s-= (1-Number(w))*(num(sig.parts[k])??0);
 return Math.max(0,Math.min(100,+s.toFixed(4)));
}
/** prepareReplaySignal's score rules and selectReplaySignals' per-coin hour on the pool, for one config. */
export function studySelect(pool,cfg,{cooldownMs=STUDY_DEFAULTS.cooldownMs}={}){
 const out=[],lastAt=new Map(),excluded={};
 const skip=r=>{excluded[r]=(excluded[r]||0)+1};
 const weights=cfg.scoreWeights&&Object.keys(cfg.scoreWeights).length?cfg.scoreWeights:null;
 for(const s of pool){
  const dir=s.direction;
  if(!cfg.sides.includes(dir)){skip('SIDE_OFF');continue}
  const score=weights?weightedScore(s,weights):s.score;
  if(cfg.minScore>0&&score<cfg.minScore){skip('SCORE_BELOW_MINIMUM');continue}
  if(cfg.minScore>0&&cfg.euBlockCounterTrend&&s.session==='EUROPE'&&s.withTrend===false){skip('EU_SESSION_AGAINST_TREND');continue}
  if(cfg.minScore>0&&cfg.sessionWeighting!==false&&dir==='SHORT'&&s.session==='EUROPE'&&cfg.euShortMinScore>cfg.minScore&&score<cfg.euShortMinScore){skip('EU_SESSION_SHORT_MIN_SCORE');continue}
  if(cfg.minScore>0&&cfg.blockBShort&&dir==='SHORT'&&score<(Number(cfg.scoreTiers?.['B+'])||75)){skip('B_GRADE_SHORT_BLOCKED');continue}
  if(Number(cfg.shortMinMovePct)>0&&isShortMoveConfirmedBelow({direction:dir,movePct:s.movePct},Number(cfg.shortMinMovePct))){skip('SHORT_MOVE_TOO_SMALL');continue}
  const prev=lastAt.get(s.symbol);
  if(prev!=null&&s.at-prev<cooldownMs){skip('COOLDOWN');continue}
  lastAt.set(s.symbol,s.at);
  const z=replaySizing(score,s.session,cfg,dir);
  out.push({...s,score,grade:z.grade,tierMult:z.tierMult,euMult:z.euMult,sizeMult:z.sizeMult});
 }
 return {signals:out,excluded};
}
/** Trades of one period: closed and open rows whose entry is in [from, to). */
const inPeriod=(rows,from,to)=>rows.filter(r=>r.at>=from&&r.at<to);
/** The study's numbers of a set of rows: trades, trades a day, net, win rate, profit factor, worst trade, closed-trade
 * drawdown, worst KST day (by exit day), final lines, each in USD and % of the capital where it is money. */
export function studyMetrics(rows,{capitalUSD,days}){
 const s=summarizeReplay(rows,{capitalUSD});
 const byDay=new Map();
 for(const r of rows){if(r.open||r.reason==='OPEN')continue;const d=kstDay(r.exitAt);byDay.set(d,(byDay.get(d)||0)+r.net)}
 const dayNets=[...byDay.values()];
 const worstDay=dayNets.length?Math.min(0,...dayNets):0;
 const pct=v=>capitalUSD>0?r2(v/capitalUSD*100):null;
 return {trades:s.trades,perDay:days>0?r1(s.trades/days):0,netUSD:s.netUSD,netPct:pct(s.netUSD),winRatePct:s.winRatePct,profitFactor:s.profitFactor,
  maxLossUSD:s.maxLossUSD,maxLossPct:pct(s.maxLossUSD),mddUSD:r2(s.maxDrawdownUSD),mddPct:pct(s.maxDrawdownUSD),worstDayUSD:r2(worstDay),worstDayPct:pct(worstDay),
  lossDays:dayNets.filter(v=>v<0).length,finalLines:s.finalLines+s.emergencyStops,avgHoldMin:s.avgHoldMin,feeUSD:s.feeUSD,open:s.open};
}
/** The risk number a profile is judged by: the largest of the drawdown, the worst day and the worst trade (USD, >= 0). */
export const riskOf=m=>Math.max(Math.abs(m.mddUSD),Math.abs(m.worstDayUSD),Math.abs(m.maxLossUSD));
/** Net over risk with a floor of 2 % of the capital on the risk. */
export const balancedScore=(m,capitalUSD)=>m.netUSD/Math.max(riskOf(m),0.02*capitalUSD,1e-9);

// ---- The study ---------------------------------------------------------------------------------------------------------
/**
 * Runs the study. barsOf(symbol) -> PackedBars | null. base: the package (ladderReplayConfig). now: end of the data.
 * yieldFn: awaited between settings (the server waits for a scan and lets the event loop run). Returns the report.
 */
export async function runStrategyStudy({pool,barsOf,base,now,yieldFn=async()=>{},options={},label=null,clock=()=>performance.now()}){
 const O={...STUDY_DEFAULTS,...options};
 const t0=clock();
 const capitalUSD=replayCapitalUSD(base)||1000;
 if(!pool.length)return {ok:false,version:STUDY_VERSION,reason:'NO_POOL'};
 const firstAt=pool[0].at,span=Math.max(DAY,now-firstAt);
 const trainEnd=firstAt+span*O.trainShare;
 const folds=Array.from({length:O.folds},(_,i)=>({from:firstAt+span*i/O.folds,to:firstAt+span*(i+1)/O.folds}));
 const daysOf=(a,b)=>Math.max(1,(b-a)/DAY);
 const periods={all:{from:firstAt,to:now+1},train:{from:firstAt,to:trainEnd},test:{from:trainEnd,to:now+1}};
 // Replay cache: one exit setting at a time (settings are run grouped by it), keyed by signal, size and side multiplier.
 let cacheKey=null,cache=new Map(),replays=0,cacheHits=0,noBars=0;
 const replayOne=(s,cfg,ek)=>{
  if(ek!==cacheKey){cacheKey=ek;cache=new Map()}
  const k=`${s.key}|${s.sizeMult}`;
  if(cache.has(k)){cacheHits++;return cache.get(k)}
  const b=barsOf(s.symbol);let r=null;
  if(b&&b.length){r=simulateLadderReplay(s,replayBarRange(b,s,cfg),cfg);replays++}
  if(r&&r.open&&r.exitAt<now-30*MIN)r.reason='DATA_END';
  if(!r)noBars++;
  cache.set(k,r);return r;
 };
 const evaluate=p=>{
  const cfg=studyConfig(base,p),ek=exitKey(p);
  const sel=studySelect(pool,cfg,{cooldownMs:O.cooldownMs});
  const rows=[];for(const s of sel.signals){const r=replayOne(s,cfg,ek);if(r)rows.push(r)}
  const taken=applyPortfolioRules(rows,cfg).rows;
  const m={};
  for(const [k,v] of Object.entries(periods))m[k]=studyMetrics(inPeriod(taken,v.from,v.to),{capitalUSD,days:daysOf(v.from,Math.min(v.to,now))});
  m.folds=folds.map(f=>{const x=studyMetrics(inPeriod(taken,f.from,f.to),{capitalUSD,days:daysOf(f.from,f.to)});return {netUSD:x.netUSD,trades:x.trades,mddUSD:x.mddUSD,worstDayUSD:x.worstDayUSD}});
  m.positiveFolds=m.folds.filter(f=>f.netUSD>0).length;
  m.selected=sel.signals.length;
  return m;
 };
 const B=baselineParams(base);
 const results=new Map();
 let stopped=null;
 const run=async list=>{
  // Grouped by exit setting so the replay cache serves every setting of a group.
  const first=results.size===0?[list[0]]:[];
  const todo=[...first,...list.filter(p=>!results.has(paramsKey(p))&&p!==first[0]).sort((a,b)=>exitKey(a).localeCompare(exitKey(b)))];
  for(const p of todo){
   // The package itself always runs (the first setting); the caps stop the rest.
   if(results.size>0&&results.size>=O.maxConfigs){stopped='MAX_CONFIGS';return}
   if(results.size>0&&clock()-t0>O.maxMs){stopped='TIME';return}
   const key=paramsKey(p);
   if(results.has(key))continue;
   results.set(key,{params:p,m:evaluate(p)});
   await yieldFn();
  }
 };
 // 1. The package and every value of every dimension alone.
 const oat=[B];
 for(const [d,vals] of Object.entries(STUDY_DIMS))for(const v of vals)if(String(v)!==String(B[d]))oat.push({...B,[d]:v});
 await run(oat);
 // 1b. The named combinations (STUDY_CANDIDATES), before anything the caps could stop.
 const cands=(O.candidates??STUDY_CANDIDATES).map(c=>({...c,params:{...B,...c.change}}));
 for(const c of cands){const key=paramsKey(c.params);if(!results.has(key)){results.set(key,{params:c.params,m:evaluate(c.params)});await yieldFn()}}
 // 2. A seeded random sample of the whole space.
 const rand=rng(O.seed),pick=a=>a[Math.floor(rand()*a.length)];
 const sample=[];for(let i=0;i<O.randomSamples;i++){const p={};for(const [d,vals] of Object.entries(STUDY_DIMS))p[d]=pick(vals);sample.push(p)}
 if(!stopped)await run(sample);
 // 3. One-value changes around the best few on the train part (balanced score, enough trades).
 const base0=results.get(paramsKey(B)).m;
 const minTrain=base0.train.trades*O.minTrainTradesShare;
 const eligible=()=>[...results.values()].filter(x=>x.m.train.trades>=minTrain);
 const top=eligible().sort((a,b)=>balancedScore(b.m.train,capitalUSD)-balancedScore(a.m.train,capitalUSD)).slice(0,O.refineTop);
 const refine=[];
 for(const t of top)for(const [d,vals] of Object.entries(STUDY_DIMS))for(const v of vals)if(String(v)!==String(t.params[d]))refine.push({...t.params,[d]:v});
 if(!stopped)await run(refine);

 // Profiles, picked on the train part only.
 const all=[...results.values()],el=eligible();
 const bTrain=base0.train,bRisk=riskOf(bTrain);
 const pickBy=(list,score)=>list.length?list.reduce((a,b)=>score(b)>score(a)?b:a):null;
 const profiles={
  safe:pickBy(el.filter(x=>x.m.train.netUSD>=0.8*bTrain.netUSD),x=>-riskOf(x.m.train)+x.m.train.netUSD*1e-6),
  balanced:pickBy(el,x=>balancedScore(x.m.train,capitalUSD)),
  aggressive:pickBy(el.filter(x=>riskOf(x.m.train)<=1.5*bRisk),x=>x.m.train.netUSD),
  active:pickBy(el.filter(x=>x.m.train.netUSD>=bTrain.netUSD&&riskOf(x.m.train)<=1.2*bRisk),x=>x.m.train.trades+x.m.train.netUSD*1e-6),
 };
 // How far a train pick holds: Spearman rank correlation of the train and test balanced scores of every setting.
 const rankCorr=(xs,ys)=>{const rk=a=>{const o=a.map((v,i)=>[v,i]).sort((p,q)=>p[0]-q[0]),r=new Array(a.length);o.forEach(([,i],j)=>{r[i]=j});return r};
  const n=xs.length;if(n<3)return null;const a=rk(xs),b=rk(ys);let d=0;for(let i=0;i<n;i++)d+=(a[i]-b[i])**2;return +(1-6*d/(n*(n*n-1))).toFixed(3)};
 const trainScores=el.map(x=>balancedScore(x.m.train,capitalUSD)),testScores=el.map(x=>balancedScore(x.m.test,capitalUSD));
 const testRank=x=>{if(!x)return null;const s=balancedScore(x.m.test,capitalUSD);return el.filter(y=>balancedScore(y.m.test,capitalUSD)>s).length+1};
 const view=x=>x?{change:paramsDiff(x.params,B),params:x.params,train:x.m.train,test:x.m.test,all:x.m.all,folds:x.m.folds,positiveFolds:x.m.positiveFolds,
  trainScore:+balancedScore(x.m.train,capitalUSD).toFixed(3),testScore:+balancedScore(x.m.test,capitalUSD).toFixed(3),testRank:testRank(x)}:null;
 const brief=x=>({change:paramsDiff(x.params,B),train:pick6(x.m.train),test:pick6(x.m.test),all:pick6(x.m.all),positiveFolds:x.m.positiveFolds,
  trainScore:+balancedScore(x.m.train,capitalUSD).toFixed(3),testScore:+balancedScore(x.m.test,capitalUSD).toFixed(3)});
 // Each dimension alone (sensitivity), from step 1.
 const sensitivity={};
 for(const [d,vals] of Object.entries(STUDY_DIMS)){
  sensitivity[d]=vals.map(v=>{const r=results.get(paramsKey({...B,[d]:v}));return r?{value:v,baseline:String(v)===String(B[d]),train:pick6(r.m.train),test:pick6(r.m.test),all:pick6(r.m.all),positiveFolds:r.m.positiveFolds}:null}).filter(Boolean);
 }
 // Where trades are lost: every pool signal on the package's exits without the open / same-side caps, by logged reason,
 // score band, session, side and each score item.
 const signalStudy=(()=>{
  // Every signal at the same size (no grade, session or side multiplier), so the groups compare signal quality.
  const cfg={...studyConfig(base,{...B,minScore:0,euBlock:false,blockBShort:false,shortMinMove:0}),scoreTierSizing:false,sessionEuMult:1,sideMult:{SHORT:1}},ek='signals|'+exitKey(B);
  const sel=studySelect(pool,{...cfg,minScore:0},{cooldownMs:O.cooldownMs});
  const rows=[];for(const s of sel.signals){const r=replayOne(s,cfg,ek);if(r&&!(r.open||r.reason==='OPEN'||r.reason==='DATA_END'))rows.push({r,s})}
  const group=f=>{const g={};for(const x of rows){const k=f(x.s);if(k==null)continue;(g[k]??=[]).push(x.r)}
   return Object.fromEntries(Object.entries(g).map(([k,v])=>[k,small(v,capitalUSD)]))};
  const band=s=>{const v=Math.floor(s.score/5)*5;return v>=90?'90+':`${v}-${v+4}`};
  const parts={};
  for(const k of SCORE_PARTS){
   const vals=rows.map(x=>num(x.s.parts?.[k])).filter(v=>v!==null);
   if(!vals.length)continue;
   const sorted=[...vals].sort((a,b)=>a-b),lo=sorted[Math.floor(sorted.length/3)],hi=sorted[Math.floor(sorted.length*2/3)];
   parts[k]={cuts:[lo,hi],low:small(rows.filter(x=>(x.s.parts?.[k]??-1)<lo).map(x=>x.r),capitalUSD),mid:small(rows.filter(x=>{const v=x.s.parts?.[k];return v!=null&&v>=lo&&v<hi}).map(x=>x.r),capitalUSD),high:small(rows.filter(x=>(x.s.parts?.[k]??-1)>=hi).map(x=>x.r),capitalUSD)};
  }
  return {note:'패키지 익절·사다리로 각 신호를 독립 재생(동시 보유 한도 없음)',trades:rows.length,byLoggedReason:group(s=>s.loggedReason||'NONE'),byScoreBand:group(band),
   bySession:group(s=>s.session),bySide:group(s=>s.direction),byTrend:group(s=>s.withTrend===true?'WITH':s.withTrend===false?'AGAINST':'NONE'),byPart:parts};
 })();
 const leaders=(score)=>[...el].sort((a,b)=>score(b)-score(a)).slice(0,O.topList).map(brief);
 return {
  ok:true,version:STUDY_VERSION,label,at:now,
  data:{fromDay:kstDay(firstAt),toDay:kstDay(now),days:r1(span/DAY),trainUntilKst:kstDay(trainEnd),trainShare:O.trainShare,folds:O.folds,pool:pool.length,capitalUSD},
  run:{settings:results.size,stopped,replays,cacheHits,noBars,ms:Math.round(clock()-t0)},
  baseline:{params:B,train:base0.train,test:base0.test,all:base0.all,folds:base0.folds,positiveFolds:base0.positiveFolds,trainScore:+balancedScore(base0.train,capitalUSD).toFixed(3),testScore:+balancedScore(base0.test,capitalUSD).toFixed(3)},
  profiles:Object.fromEntries(Object.entries(profiles).map(([k,v])=>[k,view(v)])),
  candidates:cands.map(c=>({name:c.name,label:c.label,...view(results.get(paramsKey(c.params)))})),
  generalization:{settings:el.length,trainTestRankCorr:rankCorr(trainScores,testScores)},
  leaders:{balanced:leaders(x=>balancedScore(x.m.train,capitalUSD)),net:leaders(x=>x.m.train.netUSD),trades:leaders(x=>x.m.train.trades)},
  sensitivity,
  signals:signalStudy,
  unsimulated:['BingX 5분봉·BingX 스캔 신호로 재생(실계좌는 Gate.io: 코인 범위·호가·체결이 다를 수 있음)','모든 체결 테이커 수수료로 계산(실제 메이커 일부는 더 유리)',
   '낙폭은 청산된 거래 기준(보유 중 평가손실 미포함)','계좌 증거금 한도·잔고 복리는 재생하지 않음(슬롯 4·5개는 1건 크기를 줄여 총 60% 유지로 가정)','기간이 짧아(약 한 달) 결과는 참고용'],
 };
}
const pick6=m=>({trades:m.trades,perDay:m.perDay,netUSD:m.netUSD,netPct:m.netPct,winRatePct:m.winRatePct,profitFactor:m.profitFactor,maxLossUSD:m.maxLossUSD,mddUSD:m.mddUSD,worstDayUSD:m.worstDayUSD});
const small=(rows,capitalUSD)=>{const s=summarizeReplay(rows,{capitalUSD});return {trades:s.trades,winRatePct:s.winRatePct,netUSD:s.netUSD,avgUSD:s.avgUSD,profitFactor:s.profitFactor,maxLossUSD:s.maxLossUSD,finalLines:s.finalLines+s.emergencyStops}};

