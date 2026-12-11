// Read-only 5m sensitivity study. Signals use Binance bars, fills use the next VST bar.
import {detectScalpReversal} from './scalp_reversal.mjs';
import {ladderReplayConfig,selectReplaySignals,normalizeBars,runExposureReplay,curveDays,exposureWindowMetrics,replayCapitalUSD} from './daily_backtest.mjs';

const BAR=300000;
const kst=t=>new Date(t+9*3600000).toISOString().slice(0,10);
export async function compareTradfi({eligible,config,readSignal,readVenue,now=Date.now()}){
 const end=Math.floor(now/BAR)*BAR,start=end-900*BAR;
 const base=ladderReplayConfig(config,{name:'testnet'});
 const variants=[
  {name:'current',move:config.zoneSignals&&config.scoreUnifiedMove?config.zoneMinMovePct:config.settings.minMovePct,cfg:base},
  {name:'tradfiCandidate',move:1.5,cfg:{...base,shortMinMovePct:1.5,spacingMinPct:1.5,tpNetPct:0.4}}
 ];
 const bars=new Map(),records=variants.map(()=>[]),missing=[];
 for(const u of eligible){
  try{
   const raw=await readSignal(u.signalSymbol,start-60*BAR,end);
   const venue=normalizeBars(await readVenue(u.symbol,start,end)).filter(b=>b.t>=start&&b.t<end);
   const byTime=new Map(venue.map(b=>[b.t,b]));
   if(!venue.length||!Array.isArray(raw)||raw.length<60){missing.push(u.symbol);continue}
   bars.set(u.symbol,venue);
   for(let i=59;i<raw.length;i++){
    const at=Number(raw[i][0])+BAR;
    if(at<start||at+base.maxHoldMin*60000>=end)continue;
    const orderBar=byTime.get(at);
    if(!orderBar||Math.abs(orderBar.o/Number(raw[i][4])-1)>0.01)continue;
    const window=raw.slice(i-59,i+1);
    for(const [k,v] of variants.entries()){
     const d=detectScalpReversal(window,{symbol:u.symbol,now:at,settings:{...config.settings,minMovePct:v.move}});
     if(d.ok)records[k].push({...d,symbol:u.symbol,at,plan:{entry:orderBar.o}});
    }
   }
  }catch{missing.push(u.symbol)}
 }
 const capitalUSD=replayCapitalUSD(base);
 const results=variants.map(({name,cfg},k)=>{
  const {signals}=selectReplaySignals(records[k].sort((a,b)=>a.at-b.at),cfg);
  const run=runExposureReplay(signals,bars,cfg,{capitalUSD,now:end});
  const days=curveDays(run.curve,capitalUSD,kst(start),kst(end-1));
  const {trades,open,maxLossUSD,intradayMddPct,worstDay,netUSD}=exposureWindowMetrics(run,{days});
  return {name,signals:signals.length,trades,open,maxLossUSD,intradayMddPct,worstDay,netUSD};
 });
 return {start,end,capitalUSD,covered:bars.size,missing,results,
  scope:'5분봉 예비 비교 · TradFi 단독 포트폴리오 · 정규화 자본 · 과거 호가·장 마감 강제청산·실시간 가점 미반영'};
}
