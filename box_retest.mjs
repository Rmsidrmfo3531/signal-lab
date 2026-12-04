import {binancePerpetualContracts} from './markets.mjs';
// Price-structure breakout and retest. Both execution and replay use only completed hourly candles.
export const BOX_RETEST='BOX_RETEST';
export const BOX_RETEST_LABEL='박스 리테스트';
export const BOX_HOUR=3_600_000;
export const BOX_LOOKBACK=640;
export const BOX_SIGNAL_MAX_AGE=5*60_000;
export const BOX_HOLD_HOURS=48;
export const BOX_RISK_PCT=0.25;
export const BOX_LEVERAGE=2;
export const BOX_MAX_OPEN=3;
export const BOX_MIN_NET_RR=1.5;
export const BOX_CANDLE_COUNT=BOX_LOOKBACK+10;
const CATALOG_MS=5*60_000;
const NEW_CANDLES=96;
const MIN_HISTORY=180;
const WARMUP_BATCH=18;
const SCAN_BATCH=120;
const CONCURRENCY=12;

/** Exact same base/unit on both venues. Display aliases and multiplier variants cannot be substituted for one another. */
export function boxRetestUniverse(binanceInfo,bingxContracts){
 if(!(bingxContracts instanceof Map))throw Error('BingX contract response invalid');
 const symbols=binancePerpetualContracts(binanceInfo).filter(c=>{
  const bingx=bingxContracts.get(c.symbol);
  return (!c.underlyingType||c.underlyingType==='COIN')&&!c.baseAsset.startsWith('NC')&&
   bingx?.tradable===true&&bingx.venueSymbol===c.baseAsset+'-USDT';
 }).map(c=>c.symbol);
 return [...new Set(symbols)].sort();
}
const RETEST_HOURS=8;

function candle(r){
 const [at,open,high,low,close]=r.map(Number);
 return {at,open,high,low,close,end:at+BOX_HOUR};
}

function aggregate(rows,hours){
 const width=hours*BOX_HOUR, bars=[];
 for(let i=0;i<=rows.length-hours;i++){
  const first=rows[i];
  if(first.at%width!==0||rows[i+hours-1].at!==first.at+width-BOX_HOUR)continue;
  const group=rows.slice(i,i+hours);
  bars.push({...first,high:Math.max(...group.map(b=>b.high)),low:Math.min(...group.map(b=>b.low)),close:group.at(-1).close,end:first.at+width});
  i+=hours-1;
 }
 return bars;
}

function pivots(bars){
 const points=[];
 for(let i=2;i<bars.length-2;i++){
  const b=bars[i],neighbors=bars.slice(i-2,i+3).filter(x=>x!==b);
  if(neighbors.every(x=>x.high<=b.high)&&neighbors.some(x=>x.high<b.high))points.push({price:b.high,at:b.at,type:'high'});
  if(neighbors.every(x=>x.low>=b.low)&&neighbors.some(x=>x.low>b.low))points.push({price:b.low,at:b.at,type:'low'});
 }
 return points;
}

function atr(bars){
 if(bars.length<15)return 0;
 return bars.slice(-14).reduce((sum,b,i)=>sum+Math.max(b.high-b.low,Math.abs(b.high-bars.at(i-15).close),Math.abs(b.low-bars.at(i-15).close)),0)/14;
}

function edge(points,type,tolerance,price){
 const levels=points.filter(p=>p.type===type&&(type==='high'?p.price>=price:p.price<=price));
 const groups=levels.map(p=>levels.filter(q=>Math.abs(q.price-p.price)<=tolerance/2))
  .filter(g=>g.length>=2&&g.at(-1).at-g[0].at>=8*BOX_HOUR)
  .map(g=>({price:type==='high'?Math.max(...g.map(x=>x.price)):Math.min(...g.map(x=>x.price)),anchors:g}));
 return groups.sort((a,b)=>Math.abs(a.price-price)-Math.abs(b.price-price)||b.anchors.length-a.anchors.length)[0];
}

function breakout(history,bar){
 // The 4h and daily bars used here closed before the breakout candle opened.
 const four=aggregate(history,4), daily=aggregate(history,24);
 const a=atr(four), shortAtr=atr(history);
 if(!(a>0&&shortAtr>0)||four.length<40)return null;
 const price=history.at(-1).close, recent=pivots(four.slice(-42));
 const upper=edge(recent,'high',a*.75,price), lower=edge(recent,'low',a*.75,price);
 if(!upper||!lower)return null;
 const width=upper.price-lower.price;
 if(width<a*1.8||width>a*9)return null;
 const direction=bar.close>upper.price+a*.08?'LONG':bar.close<lower.price-a*.08?'SHORT':null;
 if(!direction)return null;
 const long=direction==='LONG',level=long?upper.price:lower.price;
 const levels=[...pivots(four),...pivots(daily)];
 const candidates=levels.filter(p=>long?p.type==='high'&&p.price>level+a*.35:p.type==='low'&&p.price<level-a*.35)
  .sort((x,y)=>Math.abs(x.price-level)-Math.abs(y.price-level));
 const target=candidates[0]?.price??level+(long?width:-width);
 return {direction,level,target,targetSource:candidates[0]??null,atr:shortAtr,upper,lower,breakoutAt:bar.end};
}

function retest(setup,bar){
 const long=setup.direction==='LONG',dir=long?1:-1,extreme=long?bar.low:bar.high;
 const depth=dir*(extreme-setup.level);
 if(depth<-.55*setup.atr||dir*(bar.close-setup.level)<0)return {invalid:true};
 if(depth>.18*setup.atr||dir*(bar.close-setup.level)<.04*setup.atr)return null;
 const stop=(long?Math.min(extreme,setup.level):Math.max(extreme,setup.level))-dir*.18*setup.atr;
 if(!(stop>0&&setup.target>0&&dir*(setup.target-bar.close)>0))return {invalid:true};
 return {...setup,entry:bar.close,stop,barAt:bar.end,extreme};
}

export function boxRetestSignal(rows,now){
 const bars=rows.slice(-(BOX_LOOKBACK+RETEST_HOURS+1)).map(candle).filter(b=>b.end<=now);
 if(bars.length<MIN_HISTORY)return null;
 if(bars.some((b,i)=>![b.at,b.open,b.high,b.low,b.close].every(Number.isFinite)||b.low<=0||
   b.low>Math.min(b.open,b.close)||b.high<Math.max(b.open,b.close)||(i>0&&b.at!==bars[i-1].end)))return null;
 const current=bars.at(-1);
 for(let i=bars.length-2;i>=bars.length-1-RETEST_HOURS;i--){
  const setup=breakout(bars.slice(Math.max(0,i-BOX_LOOKBACK),i),bars[i]);
  if(!setup)continue;
  // The first accepted retest consumes the breakout. A failed retest invalidates it.
  for(let j=i+1;j<bars.length;j++){
   const outcome=retest(setup,bars[j]);
   if(!outcome)continue;
   if(!outcome.invalid&&bars[j]===current)return outcome;
   break;
  }
 }
 return null;
}

function contiguous(rows){
 return rows.every((r,i)=>i===0||Number(r[0])===Number(rows[i-1][0])+BOX_HOUR);
}

async function scanBatch(symbols,visit){
 let next=0;
 await Promise.all(Array.from({length:Math.min(CONCURRENCY,symbols.length)},async()=>{
  while(next<symbols.length)await visit(symbols[next++]);
 }));
}

/** Warm the whole universe in small batches between closes; reuse history so hourly refreshes use weight-1 reads. */
export function createBoxRetestScanner({universe,candles,submit,isActive,now=Date.now,onError=()=>{}}){
 const history=new Map(),warmRetry=new Map();
 let eligible=new Set(),catalogAt=null,catalogError=null,lastCatalogTry=-Infinity;
 let hour=null,pending=[],seen=new Set(),failedAt=new Map(),running=false;
 let lastWarm=-Infinity;
 const inWindow=close=>Math.floor(now()/BOX_HOUR)*BOX_HOUR===close&&now()-close<=BOX_SIGNAL_MAX_AGE;
 const hasFreshCatalog=()=>catalogAt!==null&&now()-catalogAt<CATALOG_MS;
 const allowed=symbol=>hasFreshCatalog()&&eligible.has(symbol);
 const currentBar=(symbol,close)=>{
  const rows=history.get(symbol);
  return Number(rows?.at(-1)?.[0])===close-BOX_HOUR;
 };
 async function refreshCatalog(){
  const time=now();
  if(hasFreshCatalog()||time-lastCatalogTry<30_000)return;
  lastCatalogTry=time;
  try{
   eligible=new Set(await universe());
   catalogAt=now();
   catalogError=null;
   for(const map of [history,warmRetry,failedAt])for(const symbol of map.keys())if(!eligible.has(symbol))map.delete(symbol);
   for(const symbol of seen)if(!eligible.has(symbol))seen.delete(symbol);
   pending=pending.filter(signal=>eligible.has(signal.symbol));
  }catch(e){
   catalogError=String(e?.code||e?.message||e);
   onError('UNIVERSE',e);
  }
 }
 async function read(symbol,close,full){
  const latest=Number(history.get(symbol)?.at(-1)?.[0]);
  const limit=full?BOX_CANDLE_COUNT:Math.max(3,Math.min(NEW_CANDLES,Math.round((close-latest)/BOX_HOUR)+2));
  const fetched=await candles(symbol,limit);
  if(!Array.isArray(fetched))throw Error('BOX_RETEST_CANDLES_INVALID');
  const fresh=fetched.filter(r=>Array.isArray(r)&&r.length>=5&&Number(r[0])+BOX_HOUR<=close)
   .map(row=>row.slice(0,5).map(Number)).sort((a,b)=>Number(a[0])-Number(b[0]));
  if(!fresh.length||!contiguous(fresh))throw Error('BOX_RETEST_CANDLES_GAP');
  const previous=full?[]:history.get(symbol)||[];
  const recent=[...previous.filter(r=>Number(r[0])<Number(fresh[0][0])),...fresh].slice(-BOX_CANDLE_COUNT);
  if(!contiguous(recent)){
   history.delete(symbol);
   return;
  }
  history.set(symbol,recent);
 }
 function consider(symbol,close){
  if(!currentBar(symbol,close))return;
  const signal=boxRetestSignal(history.get(symbol),close);
  if(signal?.barAt===close)pending.push({...signal,symbol});
  seen.add(symbol);
 }
 async function warm(close){
  if(!hasFreshCatalog()||now()-lastWarm<15_000)return;
  lastWarm=now();
  const candidates=[...eligible].filter(symbol=>{
   const latest=Number(history.get(symbol)?.at(-1)?.[0]);
   return (!Number.isFinite(latest)||close-latest>=(NEW_CANDLES-1)*BOX_HOUR)&&now()>=(warmRetry.get(symbol)??0);
  }).slice(0,WARMUP_BATCH);
  await scanBatch(candidates,async symbol=>{
   try{
    await read(symbol,close,true);
    warmRetry.delete(symbol);
    if(isActive()&&inWindow(close)&&allowed(symbol)&&!seen.has(symbol))consider(symbol,close);
   }catch(e){warmRetry.set(symbol,now()+60_000);onError(symbol,e)}
  });
 }
 async function drain(close){
  while(pending.length&&isActive()&&inWindow(close)&&hasFreshCatalog()){
   const signal=pending[0];
   if(allowed(signal.symbol)){
    const result=await submit(signal);
    if(result?.reason==='SCAN_BUSY')break;
   }
   pending.shift();
  }
 }
 return {
  allowed,
  status:()=>({symbols:hasFreshCatalog()?[...eligible]:[],universeAt:catalogAt,universeError:catalogError,warmSymbols:hasFreshCatalog()?[...history.values()].filter(rows=>rows.length>=MIN_HISTORY).length:0,
   hour,scannedSymbols:seen.size,pendingSignals:pending.length}),
  async tick(){
   if(running)return;
   running=true;
   try{
    const close=Math.floor(now()/BOX_HOUR)*BOX_HOUR;
    if(hour!==close){hour=close;pending=[];seen=new Set();failedAt=new Map()}
    await refreshCatalog();
    if(!hasFreshCatalog())return;
    if(!isActive()||!inWindow(close)){await warm(close);return}
    await drain(close);
    const symbols=[...eligible].filter(s=>!seen.has(s)&&history.has(s)&&now()>=(failedAt.get(s)??0)).slice(0,SCAN_BATCH);
    await scanBatch(symbols,async symbol=>{
     if(!isActive()||!inWindow(close))return;
     try{
      if(!currentBar(symbol,close))await read(symbol,close,false);
      if(inWindow(close))consider(symbol,close);
      if(!seen.has(symbol))failedAt.set(symbol,now()+30_000);
     }catch(e){failedAt.set(symbol,now()+30_000);onError(symbol,e)}
    });
    await drain(close);
    await warm(close);
    await drain(close);
   }finally{running=false}
  },
 };
}
