// BTC/ETH strategy study (user 2026-12-19 "비트코인과 이더리움도 매매를 하고 싶은데 단타가 아니더라도"): node scripts/majors-study.mjs <outDir>
// Reads public Binance archive candles (data.binance.vision), replays the candidates of research/majors_strategies.mjs on BTCUSDT
// and ETHUSDT, and the live Gate scalp (best combination) on BTC/ETH alone with its detection floors lowered to their volatility
// (long_study processChunk, the same replay the server's study uses). Writes <outDir>/report.json. Research only: no keys,
// no account, no orders, not run by the server.
import fs from 'node:fs';
import path from 'node:path';
import {loadKlines,loadFunding,archiveGet} from '../research/majors_data.mjs';
import {MAJORS_SPECS,MAJORS_STRATEGIES,runStrategy,metrics,mergeDays,byCondition,kstDayIdx,MAJORS_COSTS,sideCost} from '../research/majors_strategies.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {SCALP_LIVE_CONFIRM_TOKEN} from '../scalp_executor.mjs';
import {ladderReplayConfig,replayCapitalUSD} from '../daily_backtest.mjs';
import {processChunk,periodChunks,bestPlusSpecs,mergeSeries,seriesMetrics,exposureMetrics,LONG_STUDY_DEFAULTS,dayIndex} from '../long_study.mjs';
import {trendReader,btcDayConditions,CONDITIONS} from '../long_backtest.mjs';

const outDir=process.argv[2]||'research/results/majors';
const cacheDir=process.env.MAJORS_CACHE||null;
const HOUR=3_600_000,DAY=86_400_000,KST=9*HOUR;
const say=(...x)=>console.log(new Date().toISOString(),...x);
const START_DAY='2025-01-01',HOLDOUT='2026-01-01';
const dayStartKst=d=>Date.parse(`${d}T00:00:00Z`)-KST;
const now=Date.now();
const todayUtc=new Date(now).toISOString().slice(0,10);
const lastFullYm=(()=>{const d=new Date(now);d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-1);return d.toISOString().slice(0,7)})();
const curMonthFirst=todayUtc.slice(0,7)+'-01';
const SYMBOLS=['BTCUSDT','ETHUSDT'];

const store={};
const t0=Date.now();
if(process.env.MAJORS_SYNTHETIC==='1'){const {synthStore}=await import('../research/majors_synth.mjs');Object.assign(store,synthStore(SYMBOLS,Date.parse('2024-06-01T00:00:00Z'),now))}
else for(const s of SYMBOLS){
 store[s]={};
 for(const iv of ['5m','1h','4h']){
  store[s][iv]=await loadKlines(s,iv,{fromYm:'2024-06',lastFullYm,dailyFrom:curMonthFirst,endDayUtc:todayUtc,cacheDir});
  say('LOAD',s,iv,store[s][iv].length,new Date(store[s][iv].at(-1)[0]).toISOString());
 }
 store[s].funding=await loadFunding(s,{fromYm:'2024-12',lastFullYm,cacheDir});
 say('FUNDING',s,store[s].funding.length);
}
// The period ends at the last KST midnight that every 5m series reaches.
const dataEnd=Math.min(...SYMBOLS.map(s=>store[s]['5m'].at(-1)[0]+300_000));
const endMs=Math.floor((dataEnd+KST)/DAY)*DAY-KST;
const endDay=new Date(endMs-DAY+KST).toISOString().slice(0,10);
const fromMs=dayStartKst(START_DAY),holdIdx=kstDayIdx(dayStartKst(HOLDOUT)),fromIdx=kstDayIdx(fromMs),endIdx=kstDayIdx(endMs);
// Funding after the last monthly file: Binance's archive has no daily funding files, so the current month's is assumed at the last month's average.
const fundingNote={};
for(const s of SYMBOLS){
 const f=store[s].funding,last=f.at(-1)?.[0]??fromMs,avg=f.slice(-90).reduce((a,x)=>a+x[1],0)/Math.max(1,Math.min(90,f.length));
 for(let t=Math.floor(last/(8*HOUR))*8*HOUR+8*HOUR;t<endMs;t+=8*HOUR)f.push([t,avg]);
 fundingNote[s]={lastArchived:new Date(last).toISOString(),assumedRatePer8h:+avg.toFixed(6)};
}
const C=625;
const conds=btcDayConditions(store.BTCUSDT['1h'],{fromDay:START_DAY,toDay:endDay});
const condTests=CONDITIONS;
const split=(trades,days)=>({all:metrics({trades,days,C,fromIdx,toIdx:endIdx}),y2025:metrics({trades,days,C,fromIdx,toIdx:holdIdx}),y2026:metrics({trades,days,C,fromIdx:holdIdx,toIdx:endIdx})});
const dayLossCounts=days=>{const d=days.filter(x=>x[0]>=fromIdx&&x[0]<endIdx);const c=p=>d.filter(x=>Math.min(x[1],x[2])<=-p/100*C).length;return {le2:c(2),le3:c(3),le5:c(5),le10:c(10),le20:c(20)}};

// ---- 1. The candidates ----------------------------------------------------------------------------------------------------
const strategies=[];
for(const spec of MAJORS_SPECS){
 const S=MAJORS_STRATEGIES[spec.strategy],per={},allTrades=[],allDays=[];let bars=0,expo=0;
 for(const s of SYMBOLS){
  const dec=store[s][S.interval];
  const r=runStrategy({symbol:s,m5:store[s]['5m'],dec,interval:S.interval,decide:S.make(dec,spec.params),funding:store[s].funding,fromMs,toMs:endMs,capitalUSD:C,notionalMult:1});
  per[s]=split(r.trades,r.days);allTrades.push(...r.trades);allDays.push(r.days);expo+=r.exposureBars;bars+=(endMs-fromMs)/300_000;
  per[s].inMarketPct=+(r.exposureBars/((endMs-fromMs)/300_000)*100).toFixed(1);
 }
 const days=mergeDays(allDays);
 const both=split(allTrades,days);
 // The worst moment of margin: both coins held at once, at 10x = 2 x 10% of capital.
 strategies.push({id:spec.id,label:spec.label,benchmark:spec.benchmark===true,strategy:spec.strategy,interval:S.interval,params:spec.params,both,per,
  inMarketPct:+(expo/bars*100).toFixed(1),dayLosses:dayLossCounts(days),byCondition:byCondition(days,conds,C,condTests),
  exits:allTrades.reduce((a,x)=>{a[x.reason]=(a[x.reason]||0)+1;return a},{})});
 say('STRATEGY',spec.id,both.all.netPct,both.all.mddPct,both.all.trades);
}

// ---- 2. The live scalp on BTC/ETH only, detection lowered -----------------------------------------------------------------
const cfg=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:SCALP_LIVE_CONFIRM_TOKEN});
const baseReplay=ladderReplayConfig(cfg,{name:'gate'}),baseDetect={settings:cfg.settings,zoneSignals:cfg.zoneSignals,zoneMinMovePct:cfg.zoneMinMovePct};
const SCALP_VARIANTS=[
 {id:'s:live',label:'지금 단타 (최고 조합) · BTC·ETH만',detect:{},replay:{},params:{}},
 {id:'s:m15',label:'급변 1.5% · 구간 1.5%',detect:{minMovePct:1.5},zone:1.5,replay:{},params:{}},
 {id:'s:m10',label:'급변 1.0% · 구간 1.0%',detect:{minMovePct:1,minMoveAtr:3},zone:1,replay:{},params:{}},
 {id:'s:m10sp',label:'급변 1.0% · 추매 간격 1.2% · 익절 0.4%',detect:{minMovePct:1,minMoveAtr:3},zone:1,replay:{spacingMinPct:1.2},params:{tpNetPct:0.4}},
 {id:'s:m07sp',label:'급변 0.7% · ATR 2.5배 · 추매 간격 1% · 익절 0.3%',detect:{minMovePct:0.7,minMoveAtr:2.5},zone:0.7,replay:{spacingMinPct:1},params:{tpNetPct:0.3}},
 {id:'s:m10sp60',label:'급변 1.0% · 추매 간격 1.2% · 익절 0.4% · 최소 점수 60',detect:{minMovePct:1,minMoveAtr:3},zone:1,replay:{spacingMinPct:1.2},params:{tpNetPct:0.4,minScore:60}},
];
const get=archiveGet(store);
const universe={};for(let t=fromMs;t<endMs;t+=27*DAY){const m=new Date(t+KST).toISOString().slice(0,7);universe[m]=[{s:'BTCUSDT',rank:1},{s:'ETHUSDT',rank:2}]}
const lastM=new Date(endMs-1+KST).toISOString().slice(0,7);universe[lastM]=[{s:'BTCUSDT',rank:1},{s:'ETHUSDT',rank:2}];
const chunks=periodChunks(START_DAY,endDay,HOLDOUT,3);
const O={...LONG_STUDY_DEFAULTS,concurrency:1};
const btcTrendAt=trendReader(store.BTCUSDT['4h']);
const scalp=[];
for(const v of SCALP_VARIANTS){
 const replay={...baseReplay,...v.replay},detect={...baseDetect,settings:{...baseDetect.settings,...v.detect},...(v.zone?{zoneMinMovePct:v.zone}:{})};
 const best=bestPlusSpecs(replay)[1],spec={...best,id:'c:best',params:{...best.params,...v.params}};
 const payload={replay,detect,currentDayStopPct:10};
 const res=[];
 for(const ch of chunks){
  const r=await processChunk({chunk:ch,specs:[spec],universe,get,payload,O,btcTrendAt,btc4hRows:store.BTCUSDT['4h'],readCap:endMs,now:endMs,exposure:['c:best'],dayStops:false,groups:false});
  res.push(r);
 }
 const series=mergeSeries(res.map(r=>r.series['c:best']||[]));
 const expo=res.flatMap(r=>r.exposure?.['x:c:best']||[]);
 const hi=dayIndex(dayStartKst(HOLDOUT));
 const m=(a,b)=>seriesMetrics(series,C,a,b);
 scalp.push({id:v.id,label:v.label,detect:detect.settings,zoneMinMovePct:detect.zoneMinMovePct,spacingMinPct:replay.spacingMinPct,tpNetPct:spec.params.tpNetPct,minScore:spec.params.minScore,
  all:m(-Infinity,Infinity),y2025:m(-Infinity,hi),y2026:m(hi,Infinity),
  signals:res.reduce((a,r)=>a+(r.signals?.base?.records??0),0),pool:res.reduce((a,r)=>a+(r.signals?.base?.pool??0),0),
  picked:res.reduce((a,r)=>{const p=r.picked?.['c:best']||[0,0];return [a[0]+p[0],a[1]+p[1]]},[0,0]),
  dayStop10:expo.length?{all:exposureMetrics(expo,C),y2025:exposureMetrics(expo,C,[],-Infinity,hi),y2026:exposureMetrics(expo,C,[],hi,Infinity)}:null});
 say('SCALP',v.id,scalp.at(-1).all.netPct,scalp.at(-1).all.trades);
}

const report={ok:true,v:1,generatedAt:new Date().toISOString(),minutes:Math.round((Date.now()-t0)/60000),
 period:{from:START_DAY,to:endDay,holdoutFrom:HOLDOUT},capitalUSD:C,
 basis:'Binance USDT-M 공개 보관 자료(data.binance.vision) 5분·1시간·4시간봉 · 판단은 닫힌 봉, 체결은 다음 5분봉 시가 · 고정 자본 $625, 종목당 명목 1배(10배 레버리지면 증거금 10%) · 복리 없음',
 costs:{...MAJORS_COSTS,perSidePct:+(sideCost()*100).toFixed(3),funding:'Binance 실제 펀딩비(8시간), 마지막 보관 달 이후는 평균값 가정',fundingNote},
 data:Object.fromEntries(SYMBOLS.map(s=>[s,{m5:store[s]['5m'].length,last5m:new Date(store[s]['5m'].at(-1)[0]).toISOString(),funding:store[s].funding.length}])),
 btcConditions:Object.fromEntries(condTests.map(c=>[c.key,conds.filter(c.test).length])),
 strategies,scalp,
 caveats:['Binance 봉 기준(실계좌는 Gate.io)','체결 지연·호가 미끄러짐은 고정 가정','추세 전략은 한 종목에 한 포지션, 크기는 명목 1배 고정(2배로 하면 손익·낙폭 모두 약 2배)','단타 재생은 장기 시험과 같은 함수(주문흐름·고래·뉴스 가드는 재현 못 함)']};
fs.mkdirSync(outDir,{recursive:true});
fs.writeFileSync(path.join(outDir,'report.json'),JSON.stringify(report,null,1));
say('DONE',report.minutes,'min');
