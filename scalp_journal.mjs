// 되돌림 단타 trade journal (user 2026-11-16 22:18: "매매에 대한 패턴 분석 및 개선해야 할 점을 알아야 해서 기록").
// scalp-journal.jsonl: one line per finished scalp trade, appended, never truncated.
// scalp-signals.jsonl: one line per detected signal (entered or why not), rotated at a size cap.
// Pure helpers plus small synchronous file appends: no network, no orders, no keys.
import {whaleSplitOf} from './whale_zones.mjs';
import fs from 'node:fs';
import path from 'node:path';

export const SCALP_JOURNAL_FILE='scalp-journal.jsonl',SCALP_SIGNALS_FILE='scalp-signals.jsonl';
export const SIGNALS_MAX_BYTES=20*1024*1024;
const r4=x=>Number.isFinite(x)?Math.round(x*1e4)/1e4:null,r2=x=>Number.isFinite(x)?Math.round(x*100)/100:null;
const kst=t=>new Date(t+9*3600000);
/** Signals are written one file per KST day (scalp-signals-YYYY-MM-DD.jsonl), so a report reads only the
 * last two days instead of every signal ever logged (review 2026-11-16). */
export const signalsPath=(base,t)=>base.replace(/\.jsonl$/,'')+'-'+kst(t).toISOString().slice(0,10)+'.jsonl';

/** Append one JSON line. maxBytes: the file is moved to <name>.1.jsonl (replacing the older one) first
 * when it has reached the cap. Returns false when nothing could be written (never throws). */
export function appendJsonl(file,obj,{maxBytes=0}={}){
 if(!file)return false;
 try{
  fs.mkdirSync(path.dirname(file),{recursive:true});
  if(maxBytes>0){let size=0;try{size=fs.statSync(file).size}catch{}if(size>=maxBytes)fs.renameSync(file,file.replace(/\.jsonl$/,'')+'.1.jsonl')}
  fs.appendFileSync(file,JSON.stringify(obj)+'\n');return true;
 }catch{return false}
}
/** All lines of a JSONL file (bad lines skipped); [] when it does not exist. */
export function readJsonl(file,{strict=false}={}){
 let text;
 try{text=fs.readFileSync(file,'utf8')}catch(e){if(strict&&e.code!=='ENOENT')throw e;return []}
 const out=[];
 for(const line of text.split('\n')){
  if(!line.trim())continue;
  try{out.push(JSON.parse(line))}catch(e){if(strict)throw e}
 }
 return out;
}
/** readJsonl one value at a time (the same lines skipped: blank, unparsable, a missing file). */
export function eachJsonl(file,fn){
 let text;
 try{text=fs.readFileSync(file,'utf8')}catch{return}
 for(const line of text.split('\n')){
  if(!line.trim())continue;
  let v;try{v=JSON.parse(line)}catch{continue}
  fn(v);
 }
}
/** The newest `limit` lines (oldest first), reading the file from its end in chunks. */
export function tailJsonl(file,limit=200){
 let fd;try{fd=fs.openSync(file,'r')}catch{return []}
 try{
  const size=fs.fstatSync(fd).size,chunk=65536;let pos=size,text='',lines=[];
  while(pos>0){const n=Math.min(chunk,pos);pos-=n;const buf=Buffer.alloc(n);fs.readSync(fd,buf,0,n,pos);text=buf.toString('utf8')+text;
   lines=text.split('\n').filter(l=>l.trim());if(lines.length>limit)break}
  // When the read stopped mid-file the first piece may be a partial line: it is dropped.
  if(pos>0)lines=lines.slice(1);
  const out=[];for(const l of lines.slice(-limit)){try{out.push(JSON.parse(l))}catch{}}return out;
 }finally{fs.closeSync(fd)}
}

/** Last closed candle shape: rejection wick share of the range (toward the extreme), body share. */
export function candleShape(row,direction){
 const [o,h,l,c]=[row?.[1],row?.[2],row?.[3],row?.[4]].map(Number),range=h-l;if(!(range>0))return null;
 const wick=direction==='SHORT'?h-Math.max(o,c):Math.min(o,c)-l;
 return {open:o,high:h,low:l,close:c,volume:Number(row?.[5])||0,wickShare:r4(wick/range),bodyShare:r4(Math.abs(c-o)/range)};
}

/** Excursion of a mark from the initial entry: % of the price and R (initial risk per unit). */
export function excursion(p,mark){
 const dir=p.direction==='SHORT'?-1:1,avg=Number(p.firstEntryPrice??p.scaleIn?.initialEntry??p.avg),risk=dir*(avg-Number(p.initialStop??p.stop));
 if(!(mark>0)||!(avg>0))return null;
 const move=dir*(mark-avg);return {pct:move/avg*100,r:risk>0?move/risk:null};
}
/** Keep the best (MFE) and worst (MAE) excursion seen on the position. */
export function trackExcursion(p,mark,at){
 const e=excursion(p,mark);if(!e)return;
 if(p.mfePct==null||e.pct>p.mfePct){p.mfePct=r4(e.pct);p.mfeR=r4(e.r);p.mfeAt=at}
 if(p.maePct==null||e.pct<p.maePct){p.maePct=r4(e.pct);p.maeR=r4(e.r);p.maeAt=at}
}

const positive=v=>Number.isFinite(Number(v))&&Number(v)>0?Number(v):null;

/** Entry notional divided by configured leverage, summed over filled entries. */
export function scalpMargin(x){
 // TRADER_LADDER (scalp_ladder.mjs): the first step and the adds from the ladder's own fills.
 const L=x?.ladder;
 if(Array.isArray(L?.fills)&&L.fills.length){
  const lev=positive(x.leverage??x.entry?.leverage),m=f=>lev&&positive(f?.price)&&positive(f?.qty)?Number(f.price)*Number(f.qty)/lev:null;
  const first=m(L.fills[0]),adds=L.fills.slice(1).map(m);
  const added=adds.some(v=>v===null)?null:adds.reduce((t,v)=>t+v,0);
  return {initialUSD:r4(first),addedUSD:r4(added),totalUSD:first!==null&&added!==null?r4(first+added):null};
 }
 const entry=typeof x.entry==='object'?x.entry:null,a=x.scaleIn,legacy=x.legacyScaleIn;
 const leverage=positive(entry?.leverage??x.leverage);
 const fillMargin=(price,qty)=>positive(price)&&positive(qty)&&leverage?Number(price)*Number(qty)/leverage:null;
 const singleAdd=s=>positive(s?.fillMarginUSD)??(positive(s?.fillQty)?fillMargin(s.fillPrice,s.fillQty):0);
 let added=singleAdd(a);
 if(a?.version===2){
  const orders=Array.isArray(a.orders)?a.orders:[];
  const values=orders.map(o=>positive(o.marginUSD)??fillMargin(o.price,o.qty));
  if(a.state==='RESIZE'&&!orders.some(o=>o.at===a.filledAt))values.push(singleAdd(a));
  values.push(singleAdd(legacy));
  added=Number(a.count||0)>orders.length||values.some(v=>v===null)?null:values.reduce((sum,v)=>sum+v,0);
 }
 const firstPrice=entry?.price??x.firstEntryPrice??a?.initialEntry??(added===0?x.avg:null);
 const firstQty=entry?.qty??x.initialQty??a?.initialQty??(added===0?(x.filled??x.qty):null);
 const initial=fillMargin(firstPrice,firstQty)??positive(x.initialMarginUSD??a?.initialMarginUSD??x.plan?.marginUSD??(added===0?x.marginUSD:null));
 return {initialUSD:r4(initial),addedUSD:r4(added),totalUSD:initial!==null&&added!==null?r4(initial+added):null};
}

/** One journal line for a finished trade (the closed ledger row). */
export function journalLine(x){
 const dir=x.direction==='SHORT'?-1:1,avg=Number(x.avg),plan=Number(x.checkedPrice??x.entry),signal=Number(x.plannedEntry);
 const firstAvg=Number(x.firstEntryPrice??x.scaleIn?.initialEntry??x.avg)||avg,firstQty=Number(x.initialQty??x.scaleIn?.initialQty??x.filled??x.qty);
 const firstRiskUSD=Number(x.initialRiskUSD??x.scaleIn?.initialRiskUSD??x.riskUSD),firstMarginUSD=Number(x.initialMarginUSD??x.scaleIn?.initialMarginUSD??x.marginUSD);
 const repeat=x.scaleIn?.version===2;
 const isLadderTrade=x.management==='TRADER_LADDER'&&Boolean(x.ladder);
 const riskUnit=dir*(firstAvg-Number(x.initialStop)),riskActual=isLadderTrade?(positive(x.ladder?.reserveRiskUSD)??positive(firstRiskUSD)):(riskUnit>0?riskUnit*firstQty:null);
 const realized=x.realized??null,net=realized?.netUSD??x.netUSD??null;
 const a=x.scaleIn,scaleIn=a?{version:a.version,state:a.state,reason:a.reason??null,riskPct:a.riskPct,budgetUSD:r4(a.budgetUSD),
  touchedAt:a.touchedAt??null,recoveredAt:a.recoveredAt??null,attemptedAt:a.attemptedAt??null,requestedQty:a.requestedQty??null,
  initialEntry:a.initialEntry??null,initialQty:a.initialQty??null,limit:a.limit??null,fillQty:a.fillQty??null,fillPrice:a.fillPrice??null,
  filledAt:a.filledAt??null,budgetAtAddUSD:r4(a.budgetAtAddUSD),riskAfterUSD:r4(a.riskAfterUSD),
  initialRiskUSD:r4(a.initialRiskUSD),initialMarginUSD:r4(a.initialMarginUSD),plannedMarginUSD:r4(a.plannedMarginUSD),fillMarginUSD:r4(a.fillMarginUSD),
  ...(repeat?{count:a.count,orders:a.orders}: {})}:null;
 const bps=(a,b)=>a>0&&b>0?r2(dir*(a-b)/b*1e4):null; // + = worse for us (paid more on a LONG, got less on a SHORT)
 // kind: MOVE_REVERSAL (5 % move) or ZONE_REVERSAL (매물대 반전, 2.5 % at a 4H / 1D zone; zone = the touched zone).
 // trigger: SCAN (the 5m scan) or PUMP_ALERT (급변 알림, user 2026-11-24), counted apart in summarizeJournal.
 // management: TRADER_LADDER (user 2026-11-24, scalp_ladder.mjs) or CURRENT (before); the ladder's steps for the record.
 const L=x.ladder,ladder=L?{units:L.units??null,plannedUnits:L.plannedUnits??null,filled:L.filled??null,state:L.state??null,unitMarginUSD:r4(L.unitMarginUSD),reserveMarginUSD:r4(L.reserveMarginUSD),reserveRiskUSD:r4(L.reserveRiskUSD),
  spacingPct:L.spacingPct??null,spacingCapped:L.spacingCapped===true,atrPct:L.atrPct??null,tpNetPct:L.tpNetPct??null,maxHoldMin:L.maxHoldMin??null,finalLineRoePct:L.finalLineRoePct??null,
  sizeMult:L.sizeMult??null,capped:L.capped===true,raised:L.raised===true,shortened:L.shortened===true,fills:Array.isArray(L.fills)?L.fills:[]}:null;
 const exitSlipBps=(fillPx,refPx)=>fillPx>0&&refPx>0?r2(dir*(refPx-fillPx)/refPx*1e4):null; // + = worse for us on exit
 const cm=x.closeMeta&&typeof x.closeMeta==='object'?x.closeMeta:null;
 let runnerTelemetry=null;
 if(cm&&(positive(cm.trailStop)||positive(cm.triggerPrice))){
  const fills=Array.isArray(x.exitFills)?x.exitFills.filter(f=>positive(f?.price)&&positive(f?.qty)):[];
  const runnerFills=fills.filter(f=>f.kind!=='MAKER');
  const useFills=runnerFills.length?runnerFills:(fills.length?[fills.at(-1)]:[]);
  const sumQ=useFills.reduce((s,f)=>s+Number(f.qty),0);
  const fillPrice=sumQ>0?r4(useFills.reduce((s,f)=>s+Number(f.price)*Number(f.qty),0)/sumQ):null;
  const trailStop=positive(cm.trailStop),triggerPrice=positive(cm.triggerPrice);
  runnerTelemetry={trailStop,triggerPrice,markPrice:positive(cm.markPrice),peakPrice:positive(cm.peakPrice),bePrice:positive(cm.bePrice),
   triggeredAt:cm.triggeredAt??null,fillPrice,
   slippageBpsVsTrailStop:exitSlipBps(fillPrice,trailStop),slippageBpsVsTrigger:exitSlipBps(fillPrice,triggerPrice)};
 }
 return {v:1,strategy:x.strategy,kind:x.kind||'MOVE_REVERSAL',trigger:x.trigger||'SCAN',management:x.management||'CURRENT',...(ladder?{ladder}:{}),...(x.pumpAlert?{pumpAlert:x.pumpAlert}:{}),...(x.pumpQuick?{pumpQuick:x.pumpQuick}:{}),...(x.twoPct?{twoPct:x.twoPct}:{}),zone:x.zone??null,id:x.id,symbol:x.symbol,venueSymbol:x.venueSymbol,direction:x.direction,interval:x.interval||'5m',mode:x.mode,capitalBasisUSD:positive(x.capitalBasisUSD),
  barAt:x.barAt,detectedAt:x.detectedAt??null,evidence:x.evidence??null,candle:x.candle??null,atr:x.atr??null,trend4h:x.trend4h??null,btcTrend4h:x.btcTrend4h??null,withTrend:x.withTrend??null,...(x.scalpScore?{score:x.scalpScore}:{}),
  plan:{signalClose:signal||null,checkedPrice:plan||null,entry:x.entry,stop:x.stopLossEnabled===false?null:x.initialStop,
   ...(x.stopLossEnabled===false?{riskReference:x.initialStop}:{}),targets:x.targets,parts:x.parts,targetCount:x.targetCount??null,merged:x.merged===true,
   tp1NetR:r4(Number(x.netRR)),riskUSD:r4(firstRiskUSD),marginUSD:r4(firstMarginUSD),driftPct:x.driftPct??null},
  entry:{at:x.openedAt??null,price:firstAvg||null,qty:firstQty||x.filled||x.qty,leverage:x.leverage,delayMs:x.openedAt&&x.barAt?x.openedAt-x.barAt:null,
   slippageBpsVsPlan:bps(firstAvg,plan),slippageBpsVsSignal:bps(firstAvg,signal),
   ...(x.latency?.orderSentAt!=null?{submittedAt:x.latency.orderSentAt}:{}),
   ...(x.executionMode?{executionMode:x.executionMode}:{}),
   ...(x.makerFallbackReason?{makerFallbackReason:x.makerFallbackReason}:{}),
   ...(x.entryQuote?{quote:x.entryQuote}:{})},
  margin:scalpMargin(x),
  universe:x.universe??null,scan:x.scan??null,...(x.latency&&typeof x.latency==='object'?{latency:x.latency}:{}),btc:x.btc??null,
  tpFills:(x.tpFills||[]).map((f,i)=>f?{tp:i+1,at:f.at??null,price:f.price??null,qty:f.qty??null}:null).filter(Boolean),tpHits:x.tpHits??0,
  breakeven:{moved:x.breakevenMoved===true,at:x.breakevenAt??null,price:x.breakevenMoved?x.stop:null},
  exit:{reason:x.closeReason,at:x.closedAt,holdMin:x.closedAt&&x.openedAt?r2((x.closedAt-x.openedAt)/60000):null,fills:x.exitFills??null,
   ...(cm?{closeMeta:cm}:{}),...(runnerTelemetry?{runnerTelemetry}:{})},
  excursion:{mfePct:x.mfePct??null,mfeR:x.mfeR??null,mfeAt:x.mfeAt??null,maePct:x.maePct??null,maeR:x.maeR??null,maeAt:x.maeAt??null},
  pnl:{estimate:x.estimate??null,realized,netUSD:net,netSource:realized?'EXCHANGE':'ESTIMATE',feeUSD:realized?.feeUSD??x.estimate?.feeUSD??null,
   riskUSDActual:r4(riskActual),r:riskActual>0&&Number.isFinite(Number(net))?r4(Number(net)/riskActual):null},
  ...(scaleIn?{scaleIn}:{}),backfilled:x.journalBackfill===true||undefined,writtenAt:x.journalAt??null};
}

// ---- Summary for the reports push (latest.json `scalp`) --------------------------------------
const MOVE_BUCKETS=[[2.5,5],[5,6],[6,8],[8,12],[12,Infinity]],RANK_BUCKETS=[[1,10],[11,30],[31,60],[61,Infinity]];
const bucketLabel=([a,b],unit)=>b===Infinity?`${a}${unit}+`:`${a}-${b}${unit}`;
/** Win rate / PF / net / average R of a list of journal lines. */
export function groupStats(list){
 const n=list.length,net=x=>Number(x.pnl?.netUSD)||0,wins=list.filter(x=>net(x)>0),gross=wins.reduce((t,x)=>t+net(x),0),loss=-list.filter(x=>net(x)<0).reduce((t,x)=>t+net(x),0);
 const rs=list.map(x=>x.pnl?.r).filter(Number.isFinite),mfe=list.map(x=>x.excursion?.mfeR).filter(Number.isFinite),mae=list.map(x=>x.excursion?.maeR).filter(Number.isFinite);
 const avg=a=>a.length?r4(a.reduce((s,v)=>s+v,0)/a.length):null;
 return {trades:n,wins:wins.length,winRatePct:n?r2(wins.length/n*100):null,profitFactor:loss>0?r2(gross/loss):null,netUSD:r2(list.reduce((t,x)=>t+net(x),0)),
  avgR:avg(rs),avgMfeR:avg(mfe),avgMaeR:avg(mae),avgHoldMin:avg(list.map(x=>x.exit?.holdMin).filter(Number.isFinite))};
}
// 고래 매물대 split (user 2026-11-25 09:51): plus / zero / minus / unavailable (no data or under 80 % read); trades without a
// zone record (before it, the old window rule's included) apart as unmeasured (whale_zones.mjs whaleSplitOf).
const whaleSplit=x=>whaleSplitOf(x?.score);
const by=(list,key)=>{const m={};for(const x of list){const k=key(x);if(k==null)continue;(m[k]??=[]).push(x)}return Object.fromEntries(Object.entries(m).map(([k,v])=>[k,groupStats(v)]))};
/** Stats by side, exit reason, move-size bucket, hour of day (KST, entry) and universe rank bucket. */
export function summarizeJournal(lines,{now=Date.now()}={}){
 const every=(lines||[]).filter(x=>x&&x.exit);
 // 알림 역매매·단기 (PUMP_FADE_QUICK, 2026-12-01): its trades are summarized on their own (pumpQuick) and kept out of every
 // other figure here (byTrigger lists every trigger).
 const isQuick=x=>x.trigger==='PUMP_FADE_QUICK'||x.management==='PUMP_QUICK';
 const list=every.filter(x=>!isQuick(x)),quick=every.filter(isQuick);
 const experiment=list.filter(x=>x.scaleIn?.version===1),filled=experiment.filter(x=>x.scaleIn.fillQty>0);
 const repeated=list.filter(x=>x.scaleIn?.version===2),repeatedFilled=repeated.filter(x=>x.scaleIn.count>0);
 const move=x=>{const m=Number(x.evidence?.movePct);const b=MOVE_BUCKETS.find(([a,c])=>m>=a&&m<c);return b?bucketLabel(b,'%'):null};
 const rank=x=>{const k=Number(x.universe?.rank);const b=RANK_BUCKETS.find(([a,c])=>k>=a&&k<=c);return b?bucketLabel(b,'위'):null};
 const hour=x=>{const t=x.entry?.at??x.barAt;return t?String(kst(t).getUTCHours()).padStart(2,'0'):null};
 return {generatedAt:new Date(now).toISOString(),all:groupStats(list),byKind:by(list,x=>x.kind||'MOVE_REVERSAL'),byTrigger:by(every,x=>x.trigger||'SCAN'),pumpQuick:{all:groupStats(quick),bySide:by(quick,x=>x.direction),byExitReason:by(quick,x=>x.exit?.reason)},byManagement:by(list,x=>x.management||'CURRENT'),byWhaleCvd:by(list,whaleSplit),bySide:by(list,x=>x.direction),byExitReason:by(list,x=>x.exit?.reason),
  scaleIn:{all:groupStats(experiment),filled:groupStats(filled),withoutFill:groupStats(experiment.filter(x=>!(x.scaleIn.fillQty>0))),
   touched:experiment.filter(x=>x.scaleIn.touchedAt!=null).length,recovered:experiment.filter(x=>x.scaleIn.recoveredAt!=null).length,
   attempted:experiment.filter(x=>x.scaleIn.attemptedAt!=null).length,byDecision:by(experiment,x=>x.scaleIn.reason??x.scaleIn.state)},
  repeatedScaleIn:{all:groupStats(repeated),filled:groupStats(repeatedFilled),adds:repeated.reduce((sum,x)=>sum+(Number(x.scaleIn.count)||0),0),
   byAddCount:by(repeated,x=>x.scaleIn.count)},
  byMoveBucket:by(list,move),byHourKst:by(list,hour),byUniverseRank:by(list,rank),byTrend4h:by(list,x=>x.trend4h??'unknown'),byWithTrend:by(list,x=>x.trend4h==='range'?'range':x.withTrend==null?'unknown':x.withTrend?'with':'against'),
  last:list.slice(-5).map(x=>({symbol:x.symbol,kind:x.kind||'MOVE_REVERSAL',direction:x.direction,exitAt:x.exit?.at,reason:x.exit?.reason,r:x.pnl?.r,netUSD:x.pnl?.netUSD}))};
}
// ---- 단타 지연 계측 (user 2026-12-08: 스캔 개선 전 1단계 "측정"만 승인) ------------------------------------
// Record only: these times are written on the signal line (scalp-signals*.jsonl `latency`), the ledger row and the trade
// journal, and summarized for latest.json (scalpLatency). Nothing reads them back for a decision, a wait, an order or the
// scan order. Stages in the order one coin is handled (a stage that did not run for that candidate is absent):
export const SCALP_LATENCY_STAGES=Object.freeze([
 'barCloseAt',           // the 5m candle's close (det.barAt)
 'scanStartAt',          // this scan's start (close + scanDelayMs when on time)
 'candleReqAt',          // this coin's turn in the scan: its candle read started
 'candleSeenAt',         // its closed candles in hand (stream cache or paced REST read)
 'confirmReqAt',         // stream-cache candidate: the REST re-read started
 'confirmDoneAt',        // ... and answered (the decision is taken on it)
 'detectedAt',           // judged on the candles used (= the signal line `at`)
 'precheckDoneAt',       // 4H trend, BTC shock guard, caps, held / other strategy, cooldowns
 'marketDoneAt',         // contract, price, book (spread), balance, leverage info, BTC 4H (read side by side)
 'enrichDoneAt',         // orderflow (OI / CVD / funding) and whale zones (+1H ATR), side by side
 'catalystDoneAt',       // news catalyst guard (only when it runs)
 'planDoneAt',           // order plan and ladder plan done, entry starts
 'preOrderChecksDoneAt', // position mode, venue position, (real account) open orders, margin / leverage set-up, venue room, budget
 'orderSentAt',          // the order function is called (PostOnly first with makerEntry)
 'orderDoneAt',          // the order function answered with the fill (= ledger openedAt)
 'fillConfirmedAt',      // the venue position read after the fill
 'protectedAt',          // venue stop / targets placed (the OPENED notice follows)
 'doneAt',               // the scan moves on to the next coin
]);
// Summary spans [from, to]; `from` as a list = the first stage present.
export const SCALP_LATENCY_SPANS=Object.freeze({
 scanStart:['barCloseAt','scanStartAt'],candleTurn:['scanStartAt','candleReqAt'],candleRead:['candleReqAt','candleSeenAt'],
 confirmRead:['confirmReqAt','confirmDoneAt'],detect:['barCloseAt','detectedAt'],
 precheck:['detectedAt','precheckDoneAt'],market:['precheckDoneAt','marketDoneAt'],enrich:['marketDoneAt','enrichDoneAt'],
 catalyst:['enrichDoneAt','catalystDoneAt'],plan:[['catalystDoneAt','enrichDoneAt'],'planDoneAt'],preOrder:['planDoneAt','preOrderChecksDoneAt'],
 dispatch:['preOrderChecksDoneAt','orderSentAt'],fill:['orderSentAt','orderDoneAt'],fillCheck:['orderDoneAt','fillConfirmedAt'],protect:['fillConfirmedAt','protectedAt'],
 decide:['detectedAt','orderSentAt'],closeToOrder:['barCloseAt','orderSentAt'],closeToFill:['barCloseAt','orderDoneAt'],
});
export const SCALP_LATENCY_LABELS_KO=Object.freeze({
 scanStart:'봉 마감→스캔 시작',candleTurn:'스캔 시작→이 종목 차례',candleRead:'이 종목 5분봉 읽기',confirmRead:'캐시 후보 REST 재판정 읽기',
 detect:'봉 마감→감지(합계)',precheck:'4H 추세·BTC 급변·한도 점검',market:'가격·호가·잔고·레버리지 조회',enrich:'수급(OI·CVD·펀딩)·고래매물대·1H ATR',
 catalyst:'뉴스 촉매 점검',plan:'주문·사다리 계획',preOrder:'주문 전 점검(포지션 모드·포지션·미체결·마진·레버리지·가용 수량·한도)',
 dispatch:'주문 직전',fill:'주문→체결 응답(메이커 대기 포함)',fillCheck:'체결 뒤 포지션 확인',protect:'거래소 손절·목표 주문',
 decide:'감지→주문(판정·부가 계산·주문 전 점검 합계)',closeToOrder:'봉 마감→주문',closeToFill:'봉 마감→체결(합계)',
});
/** A new trace: the given stage times (finite numbers only) plus who / how. Never throws. */
export function scalpLatencyTrace({mode=null,trigger=null,path=null,confirmed=false,recheck=false,...times}={}){
 const t={v:1,mode:mode??null,trigger:trigger??null,path:path??null};
 if(confirmed)t.confirmed=true;if(recheck)t.recheck=true;
 for(const k of SCALP_LATENCY_STAGES)if(times[k]!=null&&Number.isFinite(Number(times[k])))t[k]=Number(times[k]);
 return t;
}
/** One span of a trace in ms, or null (a stage missing, or a clock that went back). */
export function scalpLatencySpanMs(trace,[from,to]){
 if(!trace||typeof trace!=='object')return null;
 const a=(Array.isArray(from)?from:[from]).map(k=>trace[k]).find(v=>Number.isFinite(v)),b=trace[to];
 return Number.isFinite(a)&&Number.isFinite(b)&&b>=a?b-a:null;
}
const latencyStat=ms=>{
 if(!ms.length)return {n:0};
 const s=[...ms].sort((a,b)=>a-b),m=s.length>>1,sec=v=>+(v/1000).toFixed(2);
 return {n:s.length,medianSec:sec(s.length%2?s[m]:(s[m-1]+s[m])/2),p90Sec:sec(s[Math.min(s.length-1,Math.ceil(.9*s.length)-1)]),maxSec:sec(s.at(-1))};
};
const spanStats=(list,names=Object.keys(SCALP_LATENCY_SPANS))=>Object.fromEntries(names.map(k=>[k,latencyStat(list.map(x=>scalpLatencySpanMs(x.latency,SCALP_LATENCY_SPANS[k])).filter(v=>v!=null))]));
/** Median / p90 / max (seconds) per span over the last `limit` 5m-scan signal lines that carry a trace (rechecks of an
 * older candle and other triggers left out: their candle close is not this scan's), all candidates and entries apart. */
export function summarizeScalpLatency(rows,{limit=200}={}){
 const all=(Array.isArray(rows)?rows:[]).filter(x=>x&&x.latency&&typeof x.latency==='object');
 const scan=x=>x.latency.trigger==='SCAN'&&!x.latency.recheck,list=all.filter(scan).slice(-Math.max(1,limit));
 const entered=list.filter(x=>x.entered===true);
 const paths=[...new Set(list.map(x=>x.latency.path??'UNKNOWN'))];
 const sec=ms=>ms==null?null:+(ms/1000).toFixed(2);
 return {n:list.length,otherTriggersOrRechecks:all.length-all.filter(scan).length,
  from:list[0]?.at??null,to:list.at(-1)?.at??null,spans:spanStats(list),
  entered:{n:entered.length,spans:spanStats(entered)},
  byPath:Object.fromEntries(paths.map(p=>{const g=list.filter(x=>(x.latency.path??'UNKNOWN')===p);return [p,{n:g.length,confirmed:g.filter(x=>x.latency.confirmed).length,...spanStats(g,['detect','candleTurn','candleRead','confirmRead'])}]})),
  recent:entered.slice(-10).reverse().map(x=>{const L=x.latency,s=k=>sec(scalpLatencySpanMs(L,SCALP_LATENCY_SPANS[k]));
   return {symbol:x.symbol,direction:x.direction,barCloseAt:L.barCloseAt??x.barAt??null,path:L.path??null,confirmed:L.confirmed===true,position:x.scan?.position??null,
    detectSec:s('detect'),decideSec:s('decide'),fillSec:s('fill'),closeToFillSec:s('closeToFill'),executionMode:L.executionMode??null}})};
}
/** latest.json scalpLatency: the testnet and the real-account scalp apart (null = that executor does not run); `gate` (the
 * Gate.io scalp, 2026-12-11) only while it runs. */
export function scalpLatencyReport({testnet=null,live=null,gate=null,limit=200}={}){
 return {v:1,unit:'sec',stat:'median / p90 (상위 10%) / max',labelsKo:SCALP_LATENCY_LABELS_KO,
  testnet:testnet?summarizeScalpLatency(testnet,{limit}):null,live:live?summarizeScalpLatency(live,{limit}):null,
  ...(gate?{gate:summarizeScalpLatency(gate,{limit})}:{})};
}

/** A journal line for the reports repository: no client order id (a trade key instead). */
export function exportLine(x){const {id,venueSymbol,...rest}=x;return {...rest,margin:x.margin??scalpMargin(x),tradeKey:`${x.symbol}|${x.direction}|${x.barAt}`}}
/** Signals of one KST day (YYYY-MM-DD). */
export const signalsOfDay=(lines,day)=>(lines||[]).filter(x=>x?.at&&kst(x.at).toISOString().slice(0,10)===day);
/** Files and summary for the reports repository: scalp/trades.jsonl (every trade) and
 * scalp/signals-<KST day>.jsonl for today and yesterday (the day just finished is written complete).
 * `dir` names the folder (the Gate.io scalp writes scalp-gate/, 2026-12-11). */
export function scalpReportFiles({journalFile,signalsFile,now=Date.now(),dir='scalp'}){
 if(!/^[a-z0-9][a-z0-9_-]*$/.test(dir))throw Error('SCALP_REPORT_DIR_INVALID');
 const trades=journalFile?readJsonl(journalFile):[];
 const files={[`${dir}/trades.jsonl`]:trades.map(x=>JSON.stringify(exportLine(x))).join('\n')+(trades.length?'\n':'')};
 if(signalsFile){
  for(const t of [now-86400000,now]){const f=signalsPath(signalsFile,t),day=kst(t).toISOString().slice(0,10);
   // Line by line (memory, 2026-12-09): each line is parsed, kept as its JSON text when it is of the day and let go, instead of
   // parsing both files into one array first. The same lines in the same order as readJsonl + signalsOfDay.
   const lines=[];
   for(const file of [f.replace(/\.jsonl$/,'')+'.1.jsonl',f])eachJsonl(file,v=>{const {venueSymbol,...x}=v;if(signalsOfDay([x],day).length)lines.push(JSON.stringify(x))});
   if(lines.length)files[`${dir}/signals-${day}.jsonl`]=lines.join('\n')+'\n'}
 }
 return {files,summary:summarizeJournal(trades,{now})};
}
