import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {BOX_HOUR,BOX_HOLD_HOURS,BOX_LEVERAGE,BOX_LOOKBACK,BOX_MAX_OPEN,BOX_MIN_NET_RR,BOX_RISK_PCT,BOX_SYMBOLS,boxRetestSignal} from '../box_retest.mjs';
import {SCALP_EXEC_COSTS} from '../scalp_executor.mjs';

const INITIAL=3000,MAX_DAY_LOSS=.03,MAX_OPEN_RISK=.03,MAX_MARGIN=.6,MAX_SYMBOL_MARGIN=.2;
const {takerRate,fundingRate,spreadBps,slippageBps}=SCALP_EXEC_COSTS;
const direction=s=>s.direction==='LONG'?1:-1;
const round=n=>Math.round(n*100)/100;

function plannedEntry(signal,price,cost){
 const dir=direction(signal),loss=dir*(price-signal.stop),reward=dir*(signal.target-price);
 const drift=dir*(price-signal.entry);
 if(drift>Math.min(signal.atr,signal.entry*.0035)||
    (drift<0&&(loss<Math.min(dir*(signal.entry-signal.stop),Math.max(dir*(signal.entry-signal.stop)*.65,price*(2*takerRate+2*cost+fundingRate)*3))||dir*(price-signal.extreme)<=0)))return null;
 const reserve=price*(2*takerRate+2*cost+fundingRate);
 if(!(loss>0&&reward>0&&(reward-reserve)/(loss+reserve)>=BOX_MIN_NET_RR))return null;
 const entry=price*(1+dir*cost);
 return {entry,riskUnit:dir*(entry-signal.stop*(1-dir*cost))+takerRate*(entry+signal.stop)+entry*fundingRate};
}

function exitAt(p,row){
 const [,o,h,l]=row,long=p.direction==='LONG';
 if(long?o<=p.stop:o>=p.stop)return [o,'STOP_GAP'];
 if(long?o>=p.target:o<=p.target)return [p.target,'TP'];
 // With unknown intrabar order and both brackets hit, take the stop.
 if(long?l<=p.stop:h>=p.stop)return [p.stop,'STOP'];
 if(long?h>=p.target:l<=p.target)return [p.target,'TP'];
 return null;
}

function stats(trades){
 const won=trades.filter(t=>t.net>0);
 const wins=won.reduce((s,t)=>s+t.net,0),loss=-trades.filter(t=>t.net<0).reduce((s,t)=>s+t.net,0);
 return {trades:trades.length,winPct:trades.length?round(100*won.length/trades.length):null,net:round(wins-loss),profitFactor:loss?round(wins/loss):null};
}

export function replay(series,{start,end,extraSlippageBps=0}){
 const cost=(slippageBps+spreadBps/2+extraSlippageBps)/10_000;
 const states=Object.entries(series).map(([symbol,rows])=>({symbol,rows,byTime:new Map(rows.map((r,i)=>[r[0],i]))}));
 const active=new Map(),trades=[];
 let capital=INITIAL,peak=INITIAL,drawdown=0,day='',dayNet=0,unrealizedDrawdown=0;
 function close(p,price,reason,at){
  const stopAlignedPrice=price*(1-direction(p)*cost);
  const funding=Math.floor(at/(BOX_HOUR*8))-Math.floor(p.openedAt/(BOX_HOUR*8));
  const net=p.qty*(direction(p)*(stopAlignedPrice-p.entry)-(p.entry+stopAlignedPrice)*takerRate-p.entry*fundingRate*funding);
  trades.push({symbol:p.symbol,direction:p.direction,entry:p.entry,exit:stopAlignedPrice,qty:p.qty,openedAt:p.openedAt,closedAt:at,reason,net});
  capital+=net;dayNet+=net;peak=Math.max(peak,capital);drawdown=Math.max(drawdown,peak-capital);
  active.delete(p.symbol);
 }
 let equityPeak=INITIAL;
 for(let at=start;at<end;at+=BOX_HOUR){
  const kstDay=Math.floor((at+9*BOX_HOUR)/(24*BOX_HOUR));
  if(kstDay!==day){day=kstDay;dayNet=0}
  const available=states.map(state=>[state,state.byTime.get(at)]).filter(([,i])=>i!==undefined);
  for(const [state,i] of available){
   const p=active.get(state.symbol);
   if(p&&at>=p.deadline)close(p,state.rows[i][1],'TIME',at);
  }
  for(const [state,i] of available){
   const {symbol,rows}=state;
   if(active.has(symbol)||i<180||rows[i-1][0]!==at-BOX_HOUR||active.size>=BOX_MAX_OPEN||dayNet<=-capital*MAX_DAY_LOSS)continue;
   const signal=boxRetestSignal(rows.slice(Math.max(0,i-BOX_LOOKBACK-10),i),at);
   if(signal?.barAt!==at)continue;
   const plan=plannedEntry(signal,rows[i][1],cost);
   if(!plan)continue;
   const positions=[...active.values()];
   const marginRoom=Math.min(capital*MAX_SYMBOL_MARGIN,capital*MAX_MARGIN-positions.reduce((s,p)=>s+p.qty*p.entry/BOX_LEVERAGE,0));
   const riskRoom=Math.min(capital*BOX_RISK_PCT/100,capital*MAX_OPEN_RISK-Math.max(0,-dayNet)-positions.reduce((s,p)=>s+p.qty*p.riskUnit,0));
   const qty=Math.min(riskRoom/plan.riskUnit,marginRoom*BOX_LEVERAGE/plan.entry);
   if(qty>0)active.set(symbol,{...signal,...plan,symbol,qty,openedAt:at,deadline:at+BOX_HOLD_HOURS*BOX_HOUR,last:rows[i][1]});
  }
  for(const [state,i] of available){
   const p=active.get(state.symbol);
   if(!p)continue;
   const row=state.rows[i],exit=exitAt(p,row);
   if(exit)close(p,...exit,exit[1]==='STOP_GAP'?at:at+BOX_HOUR);
   else p.last=row[4];
  }
  const equity=capital+[...active.values()].reduce((sum,p)=>sum+p.qty*(direction(p)*(p.last-p.entry)-p.entry*takerRate),0);
  equityPeak=Math.max(equityPeak,equity);unrealizedDrawdown=Math.max(unrealizedDrawdown,equityPeak-equity);
 }
 const beforeEnd=[...active.values()];
 for(const p of beforeEnd)close(p,p.last,'END_OF_SAMPLE',end);
 return {...stats(trades),initial:INITIAL,endEquity:round(capital),closedDrawdown:round(drawdown),hourlyDrawdown:round(unrealizedDrawdown),
  forcedExit:beforeEnd.length,byDirection:Object.fromEntries(['LONG','SHORT'].map(d=>[d,stats(trades.filter(t=>t.direction===d))])),
  bySymbol:Object.fromEntries(states.map(({symbol})=>[symbol,stats(trades.filter(t=>t.symbol===symbol))]))};
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const [dir,endArg]=process.argv.slice(2);
 if(!dir||!endArg)throw Error('Usage: node scripts/backtest-box-retest.mjs path/to/dataset 2026-12-04T00:00:00Z');
 const end=Date.parse(endArg),series={},excluded={};
 if(!Number.isFinite(end)||end%BOX_HOUR!==0)throw Error('Use an hourly UTC sample boundary');
 for(const symbol of BOX_SYMBOLS){
  let rows;
  try{rows=JSON.parse(readFileSync(resolve(dir,symbol+'.json'),'utf8'))}catch(e){if(e.code!=='ENOENT')throw e;excluded[symbol]='MISSING';continue}
  const ordered=rows.filter(r=>Number(r[0])<end).map(r=>r.slice(0,5).map(Number)).sort((a,b)=>a[0]-b[0]);
  const gap=ordered.some((r,i)=>i>0&&r[0]!==ordered[i-1][0]+BOX_HOUR);
  if(gap||ordered.length<BOX_LOOKBACK||ordered.at(-1)?.[0]!==end-BOX_HOUR){
   excluded[symbol]=gap?'CANDLE_GAP':'INSUFFICIENT_OR_STALE';continue;
  }
  series[symbol]=ordered;
 }
 const day=24*BOX_HOUR,start=end-60*day,split=end-30*day;
 const coverage=Object.fromEntries(Object.entries(series).map(([s,r])=>[s,{from:new Date(r[0][0]).toISOString(),bars:r.length}]));
 console.log(JSON.stringify({source:'Binance USDT-M perpetual 1h',start:new Date(start).toISOString(),split:new Date(split).toISOString(),end:new Date(end).toISOString(),
  coverage,excluded,standard:{full:replay(series,{start,end}),first30:replay(series,{start,end:split}),last30:replay(series,{start:split,end})},
  stress:replay(series,{start,end,extraSlippageBps:5})},null,2));
}
