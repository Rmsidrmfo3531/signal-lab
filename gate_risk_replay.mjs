// Read-only Gate futures study. The caller supplies the Gate live scan log and a public market client.
// No executor, order API, environment overrides or live-account balance enter this calculation.
import {ladderReplayConfig,v8ComparisonConfig,selectReplaySignals,normalizeBars,replayCapitalUSD,
 runExposureReplay,curveDays,exposureWindowMetrics} from './daily_backtest.mjs';
import {ladderReserve} from './scalp_ladder.mjs';

const BAR=300000,DAY=86400000;
const kst=t=>new Date(t+9*3600000).toISOString().slice(0,10);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const scenarios=[
 ['base',{}],['size70',{scale:0.7}],['coin3',{coinPct:3}],['coin5',{coinPct:5}],
 ['total10',{budgetPct:10}],['total15',{budgetPct:15}],
 ['coin3total8',{coinPct:3,budgetPct:8}],['coin5total10',{coinPct:5,budgetPct:10}],
 ['coin5total10Adds',{coinPct:5,budgetPct:10,budgetAdds:true}],
];
const fillKey=r=>[r.symbol,r.direction,r.kind,r.barAt].join('|');
/** Gate scan-log rows a replay may take, between from and to (ms): the logged entries and the rows skipped only for an
 * account or package reason (a separate account can still take them), one per symbol / side / candle, oldest first. */
export function eligibleGateSignals(records,{from=-Infinity,to=Infinity,confirmed=[],alsoReasons=[]}={}){
 // A timeout can leave UNKNOWN in the immutable scan log even after the ledger reconciles a fill.
 // Match only that exact scan candle, contract, setup and side. Never use the exit or its PnL.
 const filled=new Set(confirmed.filter(p=>p?.barAt>0&&p.filled>0&&p.openedAt>0&&p.openedAt<=to&&
  ['OPEN','CLOSED'].includes(p.status)&&(!p.trigger||p.trigger==='SCAN')).map(fillKey));
 const unique=new Map();
 for(const raw of records){
  const r=raw?.reason==='UNKNOWN'&&filled.has(fillKey(raw))?{...raw,entered:true,reason:null,recovered:true}:raw;
  if(!r||!['MOVE_REVERSAL','ZONE_REVERSAL'].includes(r.kind)||(r.trigger&&r.trigger!=='SCAN'))continue;
  if(!/^[A-Z0-9]+USDT$/.test(r.symbol)||!(r.at>=from&&r.at<=to))continue;
  if(r.reason&&!['DELISTING_SOON','MARGIN_SETUP_FAILED','MAX_OPEN_POSITIONS','SYMBOL_ALREADY_HELD','SYMBOL_HELD_BY_OTHER_STRATEGY','B_GRADE_SHORT_BLOCKED','B_GRADE_LONG_BLOCKED','TREND_4H_NOT_FLAT',
   'SCORE_BELOW_MINIMUM','EU_SESSION_AGAINST_TREND','EU_SESSION_SHORT_MIN_SCORE','SHORT_MOVE_TOO_SMALL'].includes(r.reason)&&!alsoReasons.includes(r.reason))continue;
  if(!r.entered&&!r.reason)continue;
  const key=[r.symbol,r.direction,r.barAt||r.at].join('|');
  if(!unique.has(key)||r.entered)unique.set(key,r);
 }
 return [...unique.values()].sort((a,b)=>a.at-b.at);
}
const eligible=(records,end,confirmed)=>eligibleGateSignals(records,{from:end-6*DAY,to:end-2*BAR,confirmed});
function perSignal(sig,cfg,rates,capital,rule){
 const takerRate=rates.get(sig.symbol);
 const opts={...cfg,takerRate};
 if(rule.scale)opts.postCapBudgetMult=rule.scale;
 if(rule.coinPct){
  // Size down, never increase. Cover the larger of the full ladder and the earlier stop with one step left.
  const beforeLast=1-cfg.steps.at(-1)/cfg.steps.reduce((a,b)=>a+b,0);
  const perDollar=(margin,line)=>ladderReserve({totalMarginUSD:margin,leverage:sig.leverage,finalLineRoePct:line,takerRate,reservePct:cfg.reservePct}).riskUSD;
  const risk=Math.max(perDollar(1,cfg.fullStepFinalLineRoePct||cfg.finalLineRoePct),perDollar(beforeLast,cfg.finalLineRoePct));
  opts.fullMarginCapUSD=capital*rule.coinPct/100/risk;
 }
 return opts;
}
function runGroup(cfg,selected,bars,rates,end,start){
 const capital=replayCapitalUSD(cfg),signals=[];
 let missingBars=0;
 for(const s of selected.signals){
  // The signal is logged after the scan. Delay to the next Gate open to avoid trading on the high/low before it existed.
  const at=Math.ceil(s.at/BAR)*BAR,rows=bars.get(s.symbol),entry=rows?.find(b=>b.t===at)?.o;
  const until=Math.min(end,at+(Math.ceil(cfg.maxHoldMin/5)+1)*BAR);
  if(!entry||rows.filter(b=>b.t>=at&&b.t<until).length!==(until-at)/BAR){missingBars++;continue}
  signals.push({...s,entry,at});
 }
 const results={};
 for(const [name,rule] of scenarios){
  const run=runExposureReplay(signals,bars,cfg,{rule,capitalUSD:capital,now:end,
   configForSignal:sig=>perSignal(sig,cfg,rates,capital,rule)});
  const days=curveDays(run.curve,capital,kst(start),kst(end-1));
  const m=exposureWindowMetrics(run,{days});
  const {trades,wins,open,maxLossUSD,maxLossPct,intradayMddUSD,intradayMddPct,worstDay,netUSD,feeUSD,fundingUSD,step4,finalLines}=m;
  results[name]={trades,wins,open,maxLossUSD,maxLossPct,intradayMddUSD,intradayMddPct,worstDay,netUSD,feeUSD,fundingUSD,step4,finalLines,
   blockedEntries:m.blockedEntries.n,blockedAdds:m.blockedAdds.trades,
   equityChangeUSD:run.curve.length?+(run.curve.at(-1).eq-capital).toFixed(2):null};
 }
 const {steps,shortMinMovePct,fullStepMaxHoldMin,delayMinStep,partialPct,trailPct,maxHoldMin,finalLineRoePct,fullStepFinalLineRoePct}=cfg;
 return {config:{steps,shortMinMovePct,fullStepMaxHoldMin,delayMinStep,partialPct,trailPct,maxHoldMin,finalLineRoePct,fullStepFinalLineRoePct},
  candidates:selected.signals.length,missingBars,usable:signals.length,results};
}

export async function gateRiskReplay({market,config,records,confirmed=[],now=Date.now(),isBusy=()=>false,wait=sleep}){
 const end=Math.floor(now/BAR)*BAR;
 const base=ladderReplayConfig(config,{name:'Gate'}),v8=v8ComparisonConfig(base);
 const pool=eligible(records,end,confirmed);
 const a=selectReplaySignals(pool,base),b=selectReplaySignals(pool,v8);
 const candidates=[...a.signals,...b.signals];
 const symbols=[...new Set(candidates.map(s=>s.symbol))];
 const report={venue:'GATEIO',status:'NO_SIGNALS',asOf:end,signalRows:records.length,pool:pool.length,symbols:symbols.length,
  capitalUSD:replayCapitalUSD(base),maxMarginPct:base.maxMarginPct,maxOpen:base.maxOpen,shortMult:base.sideMult.SHORT,
  entry:'NEXT_GATE_5M_OPEN',funding:'MODEL_8H',fundingRate:base.fundingRate,
  feeSource:'GATE_CONTRACT_TAKER',limits:'정규화 고정 자본. 체결 잔량·호가 충격·실제 펀딩·뉴스 및 크라임 추매 보류는 미재현. 장중 낙폭은 5분 종가 기준.'};
 if(!symbols.length)return report;
 const start=Math.min(...candidates.map(s=>s.at));
 report.from=start;
 const keys=new Set(candidates.map(s=>s.key));
 const picked=pool.filter(r=>keys.has([r.symbol,r.direction,r.barAt||r.at].join('|')));
 report.recordedEntries=picked.filter(r=>r.entered).length;
 report.recoveredEntries=picked.filter(r=>r.recovered).length;
 report.marginFailureCandidates=picked.filter(r=>r.reason==='MARGIN_SETUP_FAILED').length;
 await market.loadContracts();
 const bars=new Map(),rates=new Map(),missingRates=[],failed=[];
 const limit=Math.min(2000,Math.ceil((end-start)/BAR)+260);
 for(const symbol of symbols){
  // A missing Gate rate must never silently substitute a different venue's fees.
  const rate=Number(market.rawContracts?.get(symbol)?.taker_fee_rate);
  if(!(rate>0&&rate<0.01)){missingRates.push(symbol);continue}
  await wait(1100);
  for(let n=0;n<60&&isBusy();n++)await wait(1000);
  if(isBusy()){failed.push(symbol);break}
  try{
   const rows=normalizeBars(await market.klines(symbol,'5m',limit))
    .filter(r=>r.t%BAR===0&&r.t+BAR<=end&&r.l>0&&r.l<=Math.min(r.o,r.c)&&r.h>=Math.max(r.o,r.c));
   if(!rows.length)throw Error('NO_GATE_BARS');
   rates.set(symbol,rate);bars.set(symbol,rows);
  }catch(e){
   failed.push(symbol);
   if(e?.code==='HTTP_429'||failed.length>=5)break;
  }
 }
 report.coverage={loaded:bars.size,missingRates:missingRates.length,failed:failed.length,rateRange:rates.size?[Math.min(...rates.values()),Math.max(...rates.values())]:null};
 if(!bars.size)return {...report,status:'NO_GATE_DATA'};
 report.stable=runGroup(base,a,bars,rates,end,start);
 report.v8=runGroup(v8,b,bars,rates,end,start);
 // Report separately the replay restricted to logged entries. The broad pool also tests
 // hypothetical entries skipped by margin setup, account limits and holdings.
 const entered=pool.filter(r=>r.entered);
 report.enteredOnly={};
 for(const [key,cfg] of [['stable',base],['v8',v8]]){
  const group=runGroup(cfg,selectReplaySignals(entered,cfg),bars,rates,end,start);
  report.enteredOnly[key]={usable:group.usable,missingBars:group.missingBars,...group.results.base};
 }
 report.status=report.stable.missingBars||report.v8.missingBars?'PARTIAL':'READY';
 return report;
}
