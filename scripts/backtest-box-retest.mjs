import {mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {BingXMarketData} from '../bingx_market.mjs';
import {PublicReadBudget,budgetedPublicRead} from '../public_read_budget.mjs';
import {BOX_HOUR,BOX_HOLD_HOURS,BOX_LEVERAGE,BOX_LOOKBACK,BOX_MAX_OPEN,BOX_MIN_NET_RR,BOX_RISK_PCT,boxRetestUniverse,boxRetestSignal} from '../box_retest.mjs';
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

export function replay(series,{start,end,extraSlippageBps=0,signalCache=new Map()}){
 const cost=(slippageBps+spreadBps/2+extraSlippageBps)/10_000;
 const states=Object.entries(series).map(([symbol,rows])=>{
  if(!signalCache.has(rows))signalCache.set(rows,new Map());
  return {symbol,rows,byTime:new Map(rows.map((r,i)=>[r[0],i])),signals:signalCache.get(rows)};
 });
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
   const {symbol,rows,signals}=state;
   if(active.has(symbol)||i<180||rows[i-1][0]!==at-BOX_HOUR||active.size>=BOX_MAX_OPEN||dayNet<=-capital*MAX_DAY_LOSS)continue;
   if(!signals.has(at))signals.set(at,boxRetestSignal(rows.slice(Math.max(0,i-BOX_LOOKBACK-10),i),at));
   const signal=signals.get(at);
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

async function binanceHistory(symbol,start,end,read){
 const rows=[];
 for(let from=start;from<end;){
  const batch=await read(`/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=1h&startTime=${from}&endTime=${end-1}&limit=800`);
  if(!Array.isArray(batch))throw Error('KLINES_INVALID');
  if(!batch.length)break;
  rows.push(...batch);
  const next=Number(batch.at(-1)[0])+BOX_HOUR;
  if(!Number.isFinite(next)||next<=from)throw Error('KLINES_NOT_ADVANCING');
  from=next;
 }
 return rows;
}

async function commonContracts(read){
 const [binance,bingx]=await Promise.all([read('/fapi/v1/exchangeInfo'),new BingXMarketData().loadContracts()]);
 const symbols=boxRetestUniverse(binance,bingx);
 if(!symbols.length)throw Error('거래소 공통 USDT 무기한 계약을 확인하지 못했습니다');
 return symbols;
}

// The list is a current listing snapshot. Excluded histories remain visible in the report.
async function main([dir,endArg,mode]){
 if(!dir||!endArg||(mode!==undefined&&mode!=='--common'))
  throw Error('Usage: node scripts/backtest-box-retest.mjs path/to/dataset 2026-12-04T00:00:00Z [--common]');
 const end=Date.parse(endArg),series={},excluded={};
 if(!Number.isFinite(end)||end%BOX_HOUR!==0)throw Error('Use an hourly UTC sample boundary');
 const day=24*BOX_HOUR,start=end-60*day,split=end-30*day;
 const historyStart=start-(BOX_LOOKBACK+10)*BOX_HOUR;
 const common=mode==='--common';
 const budget=new PublicReadBudget({maxWeight:1000});
 const read=async route=>{
  for(let attempt=0;;attempt++){
   await sleep(310);
   try{return await budgetedPublicRead(route,{budget,timeoutMs:8000})}
   catch(e){
    if(attempt>=3||/^Binance HTTP 4(?!18|29)/.test(e.message))throw e;
    const cooldown=budget.snapshot().cooldownUntil-Date.now();
    await sleep(Math.max(cooldown,1000*(attempt+1)));
   }
  }
 };
 if(common)mkdirSync(dir,{recursive:true});
 const symbols=common?await commonContracts(read):
  readdirSync(dir).filter(name=>/^[A-Z0-9]{1,20}USDT\.json$/.test(name)).map(name=>name.slice(0,-5)).sort();
 if(!symbols.length)throw Error('No USDT perpetual candle files');
 for(const symbol of symbols){
  const file=resolve(dir,symbol+'.json');
  let rows=[];
  try{rows=JSON.parse(readFileSync(file,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
  if(common&&(!rows.length||Number(rows.at(-1)?.[0])<end-BOX_HOUR)){
   try{rows=await binanceHistory(symbol,historyStart,end,read);writeFileSync(file,JSON.stringify(rows))}
   catch(e){excluded[symbol]='DOWNLOAD_FAILED: '+e.message;continue}
  }
  if(!rows.length){excluded[symbol]='MISSING';continue}
  const ordered=rows.filter(r=>Number(r[0])<end).map(r=>r.slice(0,5).map(Number)).sort((a,b)=>a[0]-b[0]);
  const gap=ordered.some((r,i)=>i>0&&r[0]!==ordered[i-1][0]+BOX_HOUR);
  if(gap||ordered.length<BOX_LOOKBACK||ordered.at(-1)?.[0]!==end-BOX_HOUR){
   excluded[symbol]=gap?'CANDLE_GAP':'INSUFFICIENT_OR_STALE';continue;
  }
  series[symbol]=ordered;
 }
 if(!Object.keys(series).length)throw Error('No continuous and current 1h candle histories');
 const signalCache=new Map();
 const coverage=Object.fromEntries(Object.entries(series).map(([s,r])=>[s,{from:new Date(r[0][0]).toISOString(),bars:r.length}]));
 console.log(JSON.stringify({source:'Binance USDT-M perpetual 1h',universe:common?'CURRENT_BINANCE_BINGX_COMMON':'DATASET_FILES',
  universeSize:symbols.length,start:new Date(start).toISOString(),split:new Date(split).toISOString(),end:new Date(end).toISOString(),
  coverage,excluded,standard:{full:replay(series,{start,end,signalCache}),first30:replay(series,{start,end:split,signalCache}),last30:replay(series,{start:split,end,signalCache})},
  stress:replay(series,{start,end,extraSlippageBps:5,signalCache})},null,2));
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)await main(process.argv.slice(2));
