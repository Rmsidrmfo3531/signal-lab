// Gate first-entry execution study. A closed, paired comparison of the same initial order
// against the same public books. No private client, order IDs or account writes.
import {Worker,workerData,parentPort} from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import {makerLimitPrice} from './maker_order.mjs';
import {roundDecimalToStep} from './decimal_grid.mjs';
import {GateMarketData,GATEIO_HOST} from './gateio_market.mjs';
import {readLimitedJSON} from './bingx_market.mjs';

export const ENTRY_FILE='gate-entry-quality.json';
const VERSION=1,MAX_TRACES=500;
const WAITS=[500,1000,2000], CAPS=[10,15,20], BASE='1000-market';
const RULES={waits:WAITS,iocBps:CAPS,spreadBps:25,adverseBps:15,makerBps:2,takerBps:5,
 base:BASE,depthLevels:20,retained:MAX_TRACES};
const round=x=>Number.isFinite(x)?+x.toFixed(6):null;
const byTime=(a,b)=>a.at-b.at;
const positive=x=>Number.isFinite(x)&&x>0;
const side=x=>x.direction==='LONG'?1:-1;
const keyOf=x=>[x.symbol,x.direction,x.barAt].join('|');
const okSymbol=s=>/^[A-Z0-9]{1,30}USDT$/.test(s);
const fail=code=>{throw Error(code)};
const total=(a,f)=>a.reduce((v,x)=>v+f(x),0);
const mean=(a,f)=>a.length?round(total(a,f)/a.length):null;
const policies=WAITS.flatMap(ms=>['market','guard',...CAPS.map(n=>'ioc'+n)].map(method=>({id:ms+'-'+method,ms,method})));
const lots=(qty,step)=>Math.floor(qty/step+1e-8);
const contract=s=>s.slice(0,-4)+'_USDT';

// Keep provider details on a fixed allowlist. Responses may contain URLs or arbitrary text.
function bookIssue(error,b){
 const code=String(error?.code||'');
 if(/^HTTP_[1-5]\d\d$/.test(code)||['NETWORK_UNREACHABLE','INVALID_JSON','BODY_TOO_LARGE'].includes(code))return code;
 const reason=b?.reasons?.find?.(k=>['BOOK_MISSING_OR_MALFORMED','BOOK_CROSSED','BOOK_TIME_MISSING','BOOK_STALE'].includes(k));
 if(reason)return reason;
 if(!b)return 'UNAVAILABLE';
 if(b.levels?.sizeUnit!=='CONTRACT')return 'SIZE_UNIT';
 return 'LEVELS';
}
function bookAt(b,t){
 if(!b?.ok||b.levels?.sizeUnit!=='CONTRACT'||!positive(b.bid)||!(b.ask>b.bid)||
    !positive(b.sourceTime)||!positive(b.receivedAt))fail('BOOK');
 // A request issued at a deadline is a proxy for execution there. Never substitute a later deadline.
 const lag=b.sourceTime-t;
 if(lag< -150||lag>350||b.receivedAt<t||b.receivedAt-t>650||b.sourceTime-b.receivedAt>150)fail('LATE');
 for(const [levels,top,d] of [[b.levels.bids,b.bid,-1],[b.levels.asks,b.ask,1]]){
  if(!levels?.length||levels[0][0]!==top)fail('BOOK');
  for(const [i,[p,q]] of levels.entries()){
   if(!positive(p)||!positive(q)||(i&&d*(p-levels[i-1][0])<=0))fail('BOOK');
  }
 }
 return b;
}

// Signed futures trade sizes are contracts. A touch alone does not establish queue priority.
// Credit only printed volume strictly through the passive limit, after the opening snapshot.
// Never use prints after a candidate's own deadline, even though all prints are read together.
export function throughVolume(event,prints,price,from,until){
 const dir=side(event);
 return total(prints,r=>r.at>from&&r.at<=until&&dir*r.size<0&&dir*(r.price-price)<0?
  Math.abs(r.size)*event.multiplier:0);
}
function walk(levels,n,step,multiplier,dir,limit=null){
 let filled=0,usd=0;
 for(const [p,size] of levels){
  if(filled>=n||limit!==null&&dir*(p-limit)>0)break;
  const take=Math.min(n-filled,lots(size*multiplier,step));
  filled+=take;usd+=p*take*step;
 }
 return {filled,usd};
}
export function replayEntry(event,frames,prints){
 return replayWindows(event,frames,prints,WAITS);
}
function replayWindows(event,frames,prints,waits){
 const {at,checked,qty,tick,step,multiplier}=event,dir=side(event);
 if(![at,checked,qty,tick,step,multiplier].every(positive)||!['LONG','SHORT'].includes(event.direction))fail('ORDER');
 const n=lots(qty,step);
 if(n<1||!Number.isSafeInteger(n)||Math.abs(n*step-qty)>step*1e-6)fail('ORDER');
 const limit=makerLimitPrice({side:dir>0?'BUY':'SELL',markPrice:checked,tickSize:tick});
 if(!positive(limit))fail('ORDER');
 const start=bookAt(frames[0],at);
 const crossed=dir>0?limit>=start.ask:limit<=start.bid;
 if(!Array.isArray(prints))fail('TAPE');
 const views=[],results={};
 for(const ms of waits){
  const sample=bookAt(frames[ms],at+ms);
  // A would-cross maker is rejected immediately, as in the live PostOnly path.
  const b=crossed?start:sample;
  const maker=crossed?0:Math.min(n,lots(throughVolume(event,prints,limit,Math.max(at,start.sourceTime),at+ms),step));
  const rem=n-maker,levels=dir>0?b.levels.asks:b.levels.bids;
  const market=walk(levels,rem,step,multiplier,dir);
  // Never pretend a shallow top-20 book can fill an unrestricted market order.
  if(market.filled!==rem)fail('DEPTH');
  const spread=(b.ask-b.bid)*20000/(b.ask+b.bid);
  const drift=rem?dir*(market.usd/(rem*step*checked)-1)*1e4:0;
  views.push({ms,lagMs:sample.sourceTime-at-ms,spreadBps:round(spread),vwapBps:round(drift),
   makerPct:round(100*maker/n),bid:b.bid,ask:b.ask});
  for(const {method,id} of policies.filter(p=>p.ms===ms)){
   let rest=market;
   if(method==='guard'&&(spread>RULES.spreadBps+1e-8||drift>RULES.adverseBps+1e-8))rest={filled:0,usd:0};
   if(method.startsWith('ioc')){
    // Buy rounds down, sell rounds up so the cap can never be loosened by a tick.
    const bound=checked*(1+dir*Number(method.slice(3))/1e4);
    const ceiling=Number(roundDecimalToStep(bound.toPrecision(15),tick,dir>0?'DOWN':'UP'));
    rest=walk(levels,rem,step,multiplier,dir,ceiling);
   }
   const makerUSD=maker*step*limit;
   const priceCost=dir*(makerUSD+rest.usd-(maker+rest.filled)*step*checked);
   const fee=(makerUSD*RULES.makerBps+rest.usd*RULES.takerBps)/1e4;
   results[id]={fraction:(maker+rest.filled)/n,priceCost,fee};
  }
 }
 return {crossed,views,results};
}

// A Gate order book carries the matching engine's millisecond clock. Sample it
// BEFORE the candidate. Do not fit the offset using the observations under test.
export function depthClock(samples){
 const good=samples.filter(x=>positive(x.server)&&x.end>=x.start&&x.end-x.start<=260)
  .map(x=>({lo:x.server-x.end,hi:x.server-x.start,rtt:x.end-x.start})).sort((a,b)=>a.rtt-b.rtt);
 for(const [i,x] of good.entries())for(const y of good.slice(i+1)){
  const lo=Math.max(x.lo,y.lo),hi=Math.min(x.hi,y.hi);
  if(lo<=hi&&Math.abs(lo)<10000&&Math.abs(hi)<10000)return {offset:Math.round((lo+hi)/2),uncertainty:Math.ceil((hi-lo)/2)};
 }
 return null;
}
function parsePrints(rows,e,offset){
 if(!Array.isArray(rows)||!rows.length)fail('TAPE_EMPTY');
 const prints=[],seen=new Set();
 let oldest=Infinity;
 for(const row of rows){
  if(row?.contract!==contract(e.symbol))fail('TAPE_SYMBOL');
  if(row.is_internal===true)continue;
  const rawMs=Number(row.create_time_ms),seconds=Number(row.create_time);
  const precise=rawMs>1e12||!Number.isInteger(seconds);
  const at=(rawMs>1e12?rawMs:seconds*1000)-offset;
  if(!positive(at))fail('TAPE_TIME');
  // An old whole-second row cannot invalidate recent millisecond prints. A
  // whole-second print that could overlap our window is still ambiguous.
  oldest=Math.min(oldest,at);
  if(at+(precise?0:999.999)<e.at||at>e.at+2000)continue;
  if(!precise)fail('TAPE_TIME');
  const price=Number(row.price),size=Number(row.size);
  if(!positive(price)||!Number.isFinite(size)||!size||row.id==null)fail('TAPE_FIELDS');
  if(seen.has(String(row.id)))continue;
  seen.add(String(row.id));prints.push({at,size,price});
 }
 if(!Number.isFinite(oldest))fail('TAPE_EMPTY');
 if(rows.length>=1000&&oldest>e.at)fail('TAPE_TRUNCATED');
 return prints;
}
async function publicPrints(symbol){
 const url=GATEIO_HOST+'/api/v4/futures/usdt/trades?contract='+contract(symbol)+'&limit=1000';
 const r=await fetch(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(1800),headers:{Accept:'application/json'}});
 if(!r.ok)fail('TAPE_HTTP_'+r.status);
 return readLimitedJSON(r,1_000_000,{bigIds:'gate'});
}

// The retrospective panel uses only journaled first fills. Never manufacture old books.
function closedRows(journal){
 const seen=new Set(),out=[];
 for(const r of journal){
  if(r.mode!=='LIVE'||r.trigger!=='SCAN'||r.management!=='TRADER_LADDER'||!okSymbol(r.symbol)||
     !['LONG','SHORT'].includes(r.direction)||!positive(r.barAt))continue;
  const key=keyOf(r),net=r.pnl?.realized?.netUSD;
  if(seen.has(key)||r.pnl?.realized?.source!=='EXCHANGE'||!Number.isFinite(net))continue;
  const qty=r.entry?.qty,px=r.entry?.price,checked=r.plan?.checkedPrice,signal=r.plan?.signalClose;
  if(![qty,px,checked,signal,r.entry?.at].every(positive))continue;
  const dir=side(r),mode=r.ladder?.fills?.[0]?.executionMode??r.latency?.executionMode;
  const diff=dir*(px-checked);
  seen.add(key);
  const tr=r.latency??{};
  const diffMs=(a,b)=>positive(a)&&positive(b)&&a>=b?a-b:null;
  const times={toOrder:diffMs(tr.orderSentAt,r.barAt),toEntry:diffMs(r.entry.at,r.barAt),
   readToOrder:diffMs(tr.orderSentAt,tr.marketDoneAt),order:diffMs(r.entry.at,tr.orderSentAt),
   toDetection:diffMs(tr.detectedAt,r.barAt),newsWait:diffMs(tr.catalystDoneAt,tr.enrichDoneAt),
   toConfirmation:diffMs(tr.fillConfirmedAt,r.barAt)};
  out.push({key,qty,barAt:r.barAt,entryPrice:px,at:r.entry.at,sentAt:tr.orderSentAt,symbol:r.symbol,direction:r.direction,net,checked,times,
   marginPct:positive(r.capitalBasisUSD)&&positive(r.ladder?.reserveMarginUSD)?round(100*r.ladder.reserveMarginUSD/r.capitalBasisUSD):null,
   leverage:r.entry.leverage,
   mode:['MAKER','MARKET','HYBRID'].includes(mode)?mode:'OTHER',cost:qty*diff,slip:diff/checked*1e4,
   signalSlip:dir*(px-signal)/signal*1e4,signalCost:dir*(px-signal)*qty});
 }
 return out.sort(byTime);
}
function timing(rows){
 const stats={};
 for(const field of ['toOrder','toEntry','readToOrder','order','toDetection','newsWait','toConfirmation']){
  const vals=rows.map(r=>r.times[field]).filter(Number.isFinite).sort((a,b)=>a-b);
  const n=vals.length;
  stats[field]={n,median:n?(vals[Math.floor((n-1)/2)]+vals[Math.floor(n/2)])/2:null,p90:n?vals[Math.ceil(n*.9)-1]:null};
 }
 return stats;
}
function actual(rows){
 const tail=rows.filter(r=>r.slip>=15);
 return {trades:rows.length,latency:timing(rows),from:rows[0]?.at??null,to:rows.at(-1)?.at??null,netUSD:round(total(rows,r=>r.net)),
  modes:Object.fromEntries(['MAKER','MARKET','HYBRID','OTHER'].map(m=>[m,rows.filter(r=>r.mode===m).length])),
  signalBps:mean(rows,r=>r.signalSlip),checkedBps:mean(rows,r=>r.slip),checkedUSD:round(total(rows,r=>r.cost)),
  signalUSD:round(total(rows,r=>r.signalCost)),above15:tail.length,above15NetUSD:round(total(tail,r=>r.net)),
  recent:rows.slice(-30).reverse().map(r=>({symbol:r.symbol,at:r.at,barAt:r.barAt,entryPrice:r.entryPrice,direction:r.direction,mode:r.mode,marginPct:r.marginPct,leverage:r.leverage,
   checkedBps:round(r.slip),signalBps:round(r.signalSlip),netUSD:round(r.net)}))};
}

// Hold exits, adds and funding proportional to participating size. Compare each policy
// with the simulated 1s market fallback, never with a different set of signals.
export function executionReport(journal,traces=[]){
 const rows=closedRows(journal),matched=new Map(rows.map(r=>[r.key,r])),paired=[],excluded={};
 let pending=0,valid=0;
 const exclude=k=>{excluded[k]=(excluded[k]||0)+1};
 for(const a of traces){
  if(a.error){exclude(a.error);continue}
  valid++;
  const r=matched.get(a.key);
  if(!r){pending++;continue}
  if(!positive(r.sentAt)||Math.abs(r.sentAt-a.at)>100||Math.abs(r.qty-a.qty)>a.step*1e-5||
     Math.abs(r.checked-a.checked)>a.tick*1e-5){exclude('MISMATCH');continue}
  paired.push({a,r});
 }
 const variants=policies.map(policy=>{
  let full=0,partial=0,missed=0,maker=0,price=0,fees=0,missedWin=0,avoidedLoss=0,participation=0;
  for(const {a,r} of paired){
   const base=a.results[BASE],v=a.results[policy.id],f=v.fraction;
   if(f===1)full++;else if(f>0)partial++;else missed++;
   participation+=f;
   maker+=a.views.find(x=>x.ms===policy.ms).makerPct;
   price+=base.priceCost*f-v.priceCost;
   fees+=base.fee*f-v.fee;
   missedWin+=Math.max(0,r.net)*(1-f);
   avoidedLoss+=Math.max(0,-r.net)*(1-f);
  }
  return {...policy,full,partial,missed,fillPct:paired.length?round(participation/paired.length*100):null,
   makerPct:paired.length?round(maker/paired.length):null,priceImprovementUSD:round(price),feeSavingUSD:round(fees),
   missedWinUSD:round(missedWin),avoidedLossUSD:round(avoidedLoss),
   deltaUSD:paired.length?round(price+fees+avoidedLoss-missedWin):null};
 });
 return {actual:actual(rows),observations:traces.length,valid,pending,excluded,paired:paired.length,
  pairedNetUSD:round(total(paired,x=>x.r.net)),variants,
  recent:traces.slice(-15).reverse().map(a=>({symbol:a.symbol,direction:a.direction,at:a.at,error:a.error,
   views:a.views,crossed:a.crossed,clock:a.clock,diagnostics:a.diagnostics}))};
}

const delay=t=>new Promise(resolve=>{const id=setTimeout(resolve,Math.max(0,t));id.unref?.()});
const failures=new Set(['LATE','BOOK','DEPTH','ORDER','TAPE','TAPE_TRUNCATED']);
export class GateEntryQuality{
 constructor({directory=null,now=Date.now,wait=delay,readBook,readPrints=publicPrints,offset=()=>0}={}){
  this.file=directory?path.join(directory,ENTRY_FILE):null;
  this.now=now;this.wait=wait;this.active=new Set();
  this.readPrints=readPrints;this.error=null;this.revision=0;
  // A dedicated public client. Do not queue these observations ahead of an executor read.
  const market=new GateMarketData({timeoutMs:1100,minIntervalMs:90,maxInFlight:3});
  this.readBook=readBook??(async (symbol,adjust)=>{market.clockOffsetMs=adjust;return market.depthBook(symbol)});
  this.offset=offset;
  this.state={version:VERSION,startedAt:now(),traces:[]};
  if(this.file&&fs.existsSync(this.file)){
   const s=JSON.parse(fs.readFileSync(this.file,'utf8'));
   if(s?.version!==VERSION||!positive(s.startedAt)||!Array.isArray(s.traces)||
      s.traces.some(a=>!a?.key||!okSymbol(a.symbol)||!positive(a.at)||(!a.error&&
       (!Array.isArray(a.views)||a.views.length!==3||policies.some(p=>!Number.isFinite(a.results?.[p.id]?.fraction))))))fail('STATE');
   this.state=s;
  }
 }
 record(item){
  const next={...this.state,traces:[...this.state.traces,item].sort(byTime).slice(-MAX_TRACES)};
  if(this.file){
   try{
    fs.mkdirSync(path.dirname(this.file),{recursive:true});
    fs.writeFileSync(this.file+'.tmp',JSON.stringify(next));
    fs.renameSync(this.file+'.tmp',this.file);
   }catch{this.error='STORAGE';return}
  }
  this.state=next;this.revision++;this.error=null;
 }
 // Clock, deadlines, REST and tape parsing run outside the scanner's event loop.
 // Only the parent owns the persistent file, including after a worker failure.
 isolate(){
  if(this.worker)return;
  const w=new Worker(new URL(import.meta.url),{workerData:{kind:'gate-depth-v2'},env:{},execArgv:[]});
  this.worker=w;
  this.jobs=new Map();
  const lost=()=>{
   if(this.worker!==w)return;
   this.worker=null;
   for(const [key,item] of this.jobs){
    this.active.delete(key);this.record({...item,error:'UNAVAILABLE',sampler:'worker'});
   }
   this.jobs.clear();this.revision++;
  };
  w.on('error',lost);w.on('exit',lost);
  w.on('message',msg=>{
   if(this.worker!==w)return;
   if(msg.type==='clock'){this.clock=msg.clock;this.revision++;return}
   if(msg.type!=='result'||!this.jobs.delete(msg.item.key))return;
   this.active.delete(msg.item.key);
   this.record({...msg.item,sampler:'worker'});
  });
  w.unref();
 }
 clockAt(at){
  return this.clock&&this.clock.at<=at&&at-this.clock.at<400000?this.clock:null;
 }
 async warmClock(){
  if(this.worker){this.worker.postMessage({type:'warm'});return}
  if(this.warming||this.active.size)return;
  this.warming=true;
  try{
   // Cold connections can use the first two requests. Still require two
   // independently timed, overlapping reads with round trips <= 260 ms.
   const samples=[],started=this.now();
   for(let i=0;i<5&&!this.active.size&&this.now()-started<2200;i++){
    const start=this.now();
    let b;
    try{b=await this.readBook('BTCUSDT',0)}catch(e){
     if(e?.code==='HTTP_429')return;
     continue;
    }
    if(b?.ok)samples.push({start,end:this.now(),server:b.sourceTime});
    const result=depthClock(samples);
    if(result){this.clock={...result,at:this.now()};this.revision++;break}
   }
  }catch{}finally{this.warming=false}
 }
 async observe(e){
  if(!okSymbol(e?.symbol)||!positive(e.barAt)||!positive(e.at)||!['LONG','SHORT'].includes(e.direction))return;
  const key=keyOf(e);
  if(this.active.has(key)||this.state.traces.some(r=>r.key===key))return;
  const item={key,symbol:e.symbol,direction:e.direction,at:e.at,qty:e.qty,step:e.step,tick:e.tick,checked:e.checked};
  if(this.active.size>=3){this.record({...item,error:'BUSY'});return}
  if(this.worker){
   const {symbol,direction,at,barAt,checked,qty,tick,step,multiplier}=e;
   try{
    this.worker.postMessage({type:'observe',offset:Number(this.offset())||0,
     event:{symbol,direction,at,barAt,checked,qty,tick,step,multiplier}});
    this.active.add(key);this.jobs.set(key,item);return;
   }catch{this.record({...item,error:'UNAVAILABLE'});return}
  }
  this.active.add(key);
  item.dispatchMs=this.now()-e.at;
  item.frames=[];
  try{
   const calibrated=this.clockAt(e.at);
   const offset=calibrated?this.clock.offset:Number(this.offset())||0;
   item.clock={offset,calibrated:Boolean(calibrated),uncertainty:calibrated?this.clock.uncertainty:null};
   const frames={},diagnostics=[];
   const reads=[0,...WAITS].map(async ms=>{
    const t=e.at+ms;
    if(t>this.now())await this.wait(t-this.now());
    // Retry only an early transient failure, inside the original deadline.
    // Do not retry 429, use a later sample, or weaken bookAt's timestamps.
    for(let attempt=1;attempt<=2;attempt++){
     const sent=this.now();
     if(sent-t>350){item.frames.push({ms,attempt,startMs:sent-t});diagnostics.push({ms,attempt,elapsed:sent-t,reason:'LATE'});fail('LATE')}
     let book,error;
     try{book=await this.readBook(e.symbol,offset)}catch(err){error=err}
     const timing={ms,attempt,startMs:sent-t,readMs:this.now()-sent};
     item.frames.push(timing);
     try{frames[ms]=bookAt(book,t);timing.valid=true;break}
     catch(err){
      const elapsed=this.now()-t,reason=err.message==='LATE'?'LATE':bookIssue(error,book);
      diagnostics.push({ms,attempt,elapsed,reason,sourceLag:positive(book?.sourceTime)?round(book.sourceTime-t):null});
      const earlyStale=reason==='LATE'&&positive(book?.sourceTime)&&book.sourceTime<t-150;
      if(attempt>1||elapsed>180||(!earlyStale&&!['HTTP_502','HTTP_503','HTTP_504','NETWORK_UNREACHABLE','BOOK_CROSSED','BOOK_STALE'].includes(reason)))throw err;
      await this.wait(40);
     }
    }
   });
   const done=await Promise.allSettled(reads);
   if(diagnostics.length)item.diagnostics=diagnostics.sort((a,b)=>a.ms-b.ms);
   const bad=done.find(d=>d.status==='rejected');
   // A late 2s sample must not erase a valid 500ms observation. Never
   // use partial sets for paired PnL, or borrow a frame from another time.
   if(bad&&(!frames[0]||!WAITS.some(ms=>frames[ms])))throw bad.reason;
   const at=e.at+2250;
   if(this.now()<at)await this.wait(at-this.now());
   let prints;
   try{
    const tape=await this.readPrints(e.symbol);
    prints=parsePrints(tape,e,offset);
   }catch(err){
    item.diagnostics=[...(item.diagnostics||[]),{ms:2250,reason:/^TAPE_(HTTP_[1-5]\d\d|TRUNCATED|EMPTY|TIME|SYMBOL|FIELDS)$/.test(err?.message)?err.message:'TAPE_READ'}];
    fail(err?.message==='TAPE_TRUNCATED'?'TAPE_TRUNCATED':'TAPE');
   }
   item.validWindows=[];
   for(const ms of WAITS){
    if(!frames[ms])continue;
    try{
     const {views}=replayWindows(e,frames,prints,[ms]);
     item.validWindows.push(views[0]);
    }catch{} // Full replay below retains the exact exclusion reason.
   }
   if(bad)throw bad.reason;
   this.record({...item,...replayEntry(e,frames,prints)});
  }catch(err){this.record({...item,error:failures.has(err.message)?err.message:'UNAVAILABLE'})}
  finally{this.active.delete(key)}
 }
 // No live PnL or inferred maker wins in a hypothetical order experiment.
 paperStatus(){
  const rows=this.state.traces,valid=rows.filter(x=>!x.error),excluded={};
  for(const x of rows)if(x.error)excluded[x.error]=(excluded[x.error]||0)+1;
  return {startedAt:this.state.startedAt,clock:this.clock||null,error:this.error,observations:rows.length,valid:valid.length,excluded,
   windows:WAITS.map(ms=>({ms,valid:rows.filter(x=>(x.views??x.validWindows??[]).some(v=>v.ms===ms)).length})),
   variants:policies.map(({id})=>({id,fillPct:mean(valid,x=>100*x.results[id].fraction),
    full:valid.filter(x=>x.results[id].fraction===1).length,missed:valid.filter(x=>!x.results[id].fraction).length})),
   recent:rows.slice(-10).map(({symbol,at,error,diagnostics,clock,views})=>({symbol,at,error,diagnostics,clock,views}))};
 }
 status(journal){
  return {enabled:true,startedAt:this.state.startedAt,asOf:this.now(),error:this.error,collecting:this.active.size,
   sampler:{mode:this.worker?'worker':'local',clock:this.clock??null,...sampleHealth(this.state.traces.filter(x=>x.sampler==='worker')),
    before:sampleHealth(this.state.traces.filter(x=>x.sampler!=='worker'))},
   rules:RULES,...executionReport(journal,this.state.traces)};
 }
}

// Read completed public 1m bars for the largest recent one-step losses.
// Candles overlapping an entry/exit are labelled, never treated as a trigger log.
export async function lossWindows(journal,get,now=Date.now()){
 const cases=journal.filter(r=>r?.mode==='LIVE'&&r.trigger==='SCAN'&&r.management==='TRADER_LADDER'&&
  okSymbol(r.symbol)&&r.ladder?.filled===1&&r.pnl?.realized?.source==='EXCHANGE'&&r.pnl.realized.netUSD<0&&
  r.entry?.at>=now-7*86400000&&r.exit?.at>r.entry.at&&r.exit.at<now-60000&&r.exit.at-r.entry.at<1800000)
  .sort((a,b)=>a.pnl.realized.netUSD-b.pnl.realized.netUSD).slice(0,3);
 const result=[];
 for(const r of cases){
  const from=Math.floor(r.entry.at/60000)*60,to=Math.floor(r.exit.at/60000)*60+59;
  const item={symbol:r.symbol,direction:r.direction,entryAt:r.entry.at,exitAt:r.exit.at,price:r.entry.price,leverage:r.entry.leverage};
  for(const basis of ['last','mark']){
   try{
    const data=await get('candlesticks',{contract:(basis==='mark'?'mark_':'')+contract(r.symbol),interval:'1m',from,to});
    const bars=data.map(b=>[Number(b.t),Number(b.o),Number(b.h),Number(b.l),Number(b.c)])
     .filter(([t])=>t>=from&&t<=to).sort((a,b)=>a[0]-b[0]);
    if(bars.length!==Math.ceil((to-from+1)/60)||bars.some(([t,o,h,l,c],i)=>
      t!==from+i*60||![o,h,l,c].every(positive)||h<Math.max(o,c)||l>Math.min(o,c)))throw Error('INCOMPLETE');
    item[basis]=bars;
   }catch{item[basis]=null}
  }
  result.push(item);
 }
 return result;
}

function sampleHealth(rows){
 const frames=rows.flatMap(x=>x.frames??[]),late=rows.filter(x=>x.error==='LATE').length;
 return {observations:rows.length,valid:rows.filter(x=>!x.error).length,late,
  dispatchMs:mean(rows.filter(x=>Number.isFinite(x.dispatchMs)),x=>x.dispatchMs),
  windows:[0,...WAITS].map(ms=>{
   const f=frames.filter(x=>x.ms===ms),sent=f.filter(x=>Number.isFinite(x.readMs));
   return {ms,valid:f.filter(x=>x.valid).length,starts:f.length,missedStart:f.filter(x=>x.startMs>350).length,
    startMs:mean(f,x=>x.startMs),readMs:mean(sent,x=>x.readMs)};
  })};
}
if(parentPort&&workerData?.kind==='gate-depth-v2'){
 let fallback=0;
 const sampler=new GateEntryQuality({offset:()=>fallback});
 sampler.record=item=>parentPort.postMessage({type:'result',item});
 parentPort.on('message',async msg=>{
  if(msg.type==='warm'){
   await sampler.warmClock();
   parentPort.postMessage({type:'clock',clock:sampler.clock??null});
  }else if(msg.type==='observe'){
   fallback=msg.offset;
   await sampler.observe(msg.event);
  }
 });
}
