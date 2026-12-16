// Gate 가상 단타 (user 2026-12-14 00:36 KST "Gate 테스트넷에 말고 본넷에 가상으로 천만원을 기준의 달러가 있다고 가정하고
// 가상 매매를 할 수 있나", "실계좌와 절대로 혼합되어선 안되고 칸도 따로 만들어줘"): a paper account on Gate mainnet public
// prices. It takes the signals the live Gate scan logs from its start on (entered ones and the ones skipped only for an
// account reason), runs them with the live Gate package (ladder, exits, limits, 10 % day stop) on Gate public 5m candles,
// and sizes them on ₩10,000,000 in dollars at the rate read once at its start.
// Separate from the real account by construction: no key, no order client, no live ledger, balance or day-stop input; its
// own state file; nothing here is read by an order, a sizing or a safety decision. Off: GATE_PAPER=off.
import fs from 'node:fs';
import path from 'node:path';
import {ladderReplayConfig,selectReplaySignals,normalizeBars,replayCapitalUSD,runExposureReplay,curveDays,curveDrawdownUSD,atr1hFromBars} from './daily_backtest.mjs';
import {eligibleGateSignals} from './gate_risk_replay.mjs';
import {scoreScalpSetup} from './scalp_reversal.mjs';
import {ladderTpPrice} from './scalp_ladder.mjs';
import {paperAlertEvents,paperAlertTexts,paperSummaryText} from './gate_paper_alerts.mjs';

export const GATE_PAPER_VERSION=1;
export const GATE_PAPER_FILE='gate-paper.json';
export const GATE_PAPER_BARS_FILE='gate-paper-bars.json';
export const GATE_PAPER_TICKS_FILE='gate-paper-ticks.json';
/** Gate 가상 only rule sets (user 2026-12-16 "먼저 넣어봐야지 물론 1번 결과를 보고 진행해"): the long study's best combination
 * (slot grid c:best+S75: first entry 2x 4·2·4·6, final line −60% after the 4th fill, 3 h after the 4th fill, max hold 6 h,
 * short 0.75x; 2 years +1,657% vs +1,008% now, drawdown −52% vs −53%, better in both years) applied to the paper entries
 * from the moment it is switched on; trades opened before keep their rules. The real account never reads these.
 * Off: GATE_PAPER_COMBO=live. */
export const PAPER_COMBOS=Object.freeze({
 'best-s75':Object.freeze({label:'최고 조합 · 숏 0.75배',detail:'첫 진입 2배(4·2·4·6) · 4단계 후 최종선 −60% · 4단계 후 보유 3시간 · 최대 보유 6시간 · 숏 0.75배',
  apply:c=>({...c,steps:[4,2,4,6],fullStepFinalLineRoePct:60,fullStepMaxHoldMin:180,maxHoldMin:360,sideMult:{...(c.sideMult||{}),SHORT:0.75}})}),
});
export const GATE_PAPER_COMBO_DEFAULT='best-s75';
/** The rules of one paper entry: the package's, or the combination's when the entry is at or after combo.from. */
export function paperSignalConfig(c,sig,combo){
 const k=combo?.key,from=Number(combo?.from);
 return k&&PAPER_COMBOS[k]&&Number.isFinite(from)&&Number(sig?.at)>=from?PAPER_COMBOS[k].apply(c):c;
}
export const GATE_PAPER_DEFAULTS=Object.freeze({
 capitalKRW:10_000_000,
 recentMax:300,        // closed trades kept for the page's 10-per-page list (testnet 종료된 거래)
 dayStopPct:10,        // the live Gate day stop (Sung 2026-12-13 "10% 그대로")
 // 복리 (user 2026-12-16 "복리로 바꿔"): each new entry sized from the start capital plus the closed PnL so far, as the real
 // account sizes from its balance. Trades opened before keep their size.
 compound:true,
 readGapMs:1100,       // one Gate candle read at a time, about one a second, never while the live scan runs
 maxReadsPerTick:20,
 preBarsMs:21*3600000, // ATR(1H) for the ladder spacing reads the 20 hours before a signal
 maxSignals:20000,
 // 5초 판단 (user 2026-12-15 "가상도 5초로 맞춰"): the held positions are checked on the Gate mark every 5 seconds, as the real
 // account's ladder checks run. Each check's mark is kept, so every later replay makes the same decision at the same price.
 sampleMs:5000,
 markMaxAgeMs:10000,     // a mark older than this is not a check (the socket is behind): that 5m bar falls back to its candle
 entryChecksSec:Object.freeze([20,50,100]), // after each 5m close: new signals and the entry bar's open (the live scan takes 20-45 s)
 cutLagMs:2*3600000,    // the replay goes on from a saved point 2 hours back, so a check reads only the last hours
 cutStepMs:30*60000,
 fxEveryMs:60000, // the won figures' rate, read again each minute from a minute-level source (user 2026-12-15 "다른 출처 넣기")
 fxDailyEveryMs:10*60000, // ... and every 10 min while only a daily reference rate answers
});
/** Live skips that come from the real account's own money (its balance, margin reserve, day stop or a size too small for
 * it), not from the signal: the paper account has its own capital and day stop, so it still takes these signals. */
export const GATE_PAPER_ACCOUNT_REASONS=Object.freeze(['ACCOUNT_MARGIN_RESERVE','NO_BALANCE','DAILY_LOSS_LIMIT','QUANTITY_BELOW_MINIMUM']);
const BAR=300000,HOUR=3600000,MIN=60000;
/** One paper position's key (symbol, side, the bar its entry filled at): what the page's 전량 청산 sends back. */
export const paperPositionKey=r=>`${r.symbol}|${r.direction}|${Number(r.at)}`;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const kstDay=t=>new Date(t+9*HOUR).toISOString().slice(0,10);
const r2=v=>Number.isFinite(v)?+v.toFixed(2):null;
const r0=v=>Number.isFinite(v)?Math.round(v):null;
function readJson(f,d){try{return JSON.parse(fs.readFileSync(f,'utf8'))}catch{return d}}
function writeJson(f,v){const tmp=f+'.tmp';fs.writeFileSync(tmp,JSON.stringify(v));fs.renameSync(tmp,f)}

/** KRW per USD from public reference-rate sources (no key), the first that answers: {rate, source, at} or null.
 * live (the won figures, user 2026-12-15 "실시간으로 바꿔줘"): the minute-by-minute bank rate (Dunamu, as on Korean finance
 * pages) first, then the daily reference rates. */
const fxNum=v=>v==null?NaN:Number(String(v).replace(/,/g,''));
/** The minute-level USD/KRW sources (live: the paper's won figures), tried in order before the daily reference rates. */
export const FX_LIVE_SOURCES=Object.freeze([
 ['dunamu','https://quotation-api-cdn.dunamu.com/v1/forex/recent?codes=FRX.KRWUSD',j=>Array.isArray(j)?j[0]?.basePrice:null],
 ['yahoo','https://query1.finance.yahoo.com/v8/finance/chart/KRW=X?interval=1m&range=1d',j=>j?.chart?.result?.[0]?.meta?.regularMarketPrice],
 ['naver','https://api.stock.naver.com/marketindex/exchange/FX_USDKRW',j=>j?.exchangeInfo?.closePrice??j?.closePrice],
 ['naver-m','https://m.stock.naver.com/front-api/marketIndex/productDetail?category=exchange&reutersCode=FX_USDKRW',j=>j?.result?.closePrice],
]);
const FX_BROWSER_UA='Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
/** USD/KRW: with live, the minute-level sources first (user 2026-12-15 "다른 출처 넣기"), then the daily reference rates.
 * misses: which sources failed and why, so the report shows it. */
export async function fetchKrwPerUsd({fetchFn=globalThis.fetch,timeoutMs=10000,now=Date.now,live=false}={}){
 const sources=[
  ...(live?FX_LIVE_SOURCES.map(x=>[...x,true]):[]),
  ['open.er-api.com','https://open.er-api.com/v6/latest/USD',j=>j?.rates?.KRW,false],
  ['frankfurter.app','https://api.frankfurter.app/latest?from=USD&to=KRW',j=>j?.rates?.KRW,false],
 ];
 const misses=[];
 for(const [source,url,pick,browser] of sources){
  const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),timeoutMs);
  try{
   const res=await fetchFn(url,{signal:ctrl.signal,headers:{'User-Agent':browser?FX_BROWSER_UA:'SignalLab/1.0','Accept':'application/json'}});
   if(!res?.ok){misses.push({source,why:`HTTP ${res?.status??'?'}`});continue}
   const rate=fxNum(pick(await res.json()));
   if(rate>500&&rate<5000)return {rate:+rate.toFixed(2),source,at:now(),...(misses.length?{misses}:{})};
   misses.push({source,why:'NO_RATE'});
  }catch(e){misses.push({source,why:e?.name==='AbortError'?'TIMEOUT':String(e?.code||e?.message||'ERROR').slice(0,60)})}finally{clearTimeout(timer)}
 }
 return null;
}

/** The longest a trade of this package can stay open after its entry (ms), with a margin for the runner. */
const holdSpanMs=cfg=>(Math.max(Number(cfg.maxHoldMin)||0,Number(cfg.fullStepMaxHoldMin)||0)+(Number(cfg.runnerMaxHoldMin)||0)+60)*MIN;

/**
 * The Gate 5m bar whose open is the paper fill (user 2026-12-14 HEIUSDT: the paper short went in 5 minutes after the live
 * scan would have). The live scan reads the bar that just closed (barAt = its close) and orders at market seconds later, so
 * the fill is the open of the bar that starts at barAt when the record was written inside that bar; a record without
 * barAt, or written later than that, keeps the next open after it.
 */
export function paperEntryBar(s){
 const at=Number(s?.at)||0,close=Number(s?.barAt);
 if(Number.isFinite(close)&&close>0&&close%BAR===0&&at>=close&&at<close+BAR)return close;
 return Math.ceil(at/BAR)*BAR;
}
/**
 * One replay of the paper account: the selected signals (entry at the open of the Gate 5m bar right after the signal bar, paperEntryBar), the live package and day stop on
 * the normalized capital, every dollar figure scaled to capitalUSD (sizes compound from the start capital plus closed PnL since 2026-12-16, user "복리로 바꿔").
 * bars: Map symbol -> [{t,o,h,l,c}] (closed Gate bars); rates: Map symbol -> Gate taker rate.
 */
/**
 * One symbol's bars for the replay: the closed Gate 5m candles, except a 5m period with kept 5-second marks, which is those
 * marks (one bar each, o = h = l = c, sub) with the entry's own price first when a paper entry opened it; the 5m bar formed
 * so far rides on each (f) for the 3rd / 4th add's adverse-candle check. The bar still forming has only its marks.
 */
export function paperBars(candles,samples,entries,endBar){
 const out=[],byP=new Map();
 for(const [t,p] of samples||[]){if(!(p>0))continue;const P=Math.floor(t/BAR)*BAR;(byP.get(P)||byP.set(P,[]).get(P)).push([t,p])}
 const ent=new Map();for(const e of entries||[])if(e.entry>0)ent.set(e.at,e.entry);
 const fine=(P,list)=>{
  const xs=[];if(ent.has(P))xs.push([P,ent.get(P)]);
  for(const x of list.sort((a,b)=>a[0]-b[0]))if(!xs.length||x[0]>xs.at(-1)[0])xs.push(x);
  let o=null,h=-Infinity,l=Infinity;
  for(const [t,p] of xs){if(o===null)o=p;if(p>h)h=p;if(p<l)l=p;out.push({t,o:p,h:p,l:p,c:p,sub:true,f:{o,h,l,c:p}})}
 };
 for(const c of candles||[]){if(c.t>=endBar)break;const list=byP.get(c.t);if(list&&list.length){fine(c.t,list);byP.delete(c.t)}else out.push(c)}
 for(const [P,list] of byP)fine(P,list);
 if(ent.has(endBar)&&!out.some(b=>b.t===endBar))fine(endBar,[]);
 return out.sort((a,b)=>a.t-b.t);
}
/**
 * One replay of the paper account: the selected signals (entry at the open of the Gate 5m bar right after the signal bar,
 * paperEntryBar), the live package and day stop on the normalized capital, every dollar figure scaled to capitalUSD (sizes
 * compound: start capital plus closed PnL at each entry, since 2026-12-16). bars: Map symbol -> [{t,o,h,l,c}] (closed Gate candles); samples: Map symbol ->
 * [[t, mark]] (the 5-second checks); entryOpens: key -> the open of an entry bar still forming; rates: Map symbol -> Gate
 * taker rate. cut / frozen: the saved point the replay goes on from and what was settled before it; cutAt: a new point.
 */
export function paperRun({config,signals,bars,samples=new Map(),entryOpens={},rates,capitalUSD,krwPerUsd,startKrwPerUsd=krwPerUsd,startedAt,end,now=end,dayStopPct=GATE_PAPER_DEFAULTS.dayStopPct,capitalKRW=null,manualCloses={},cut=null,frozen=null,cutAt=null,compound=GATE_PAPER_DEFAULTS.compound,combo=null}){
 const cfg=ladderReplayConfig(config,{name:'gate-paper'}),C0=replayCapitalUSD(cfg)??100,k=capitalUSD/C0;
 const sel=selectReplaySignals(signals,cfg,{maxSignals:GATE_PAPER_DEFAULTS.maxSignals});
 const held=new Set((cut?.open||[]).map(o=>paperPositionKey(o.sig)));
 const usable=[];let waiting=0,missing=0;
 for(const s of sel.signals){
  const at=paperEntryBar(s),rows=bars.get(s.symbol);
  if(cut&&at<cut.at)continue; // decided before the saved point (taken or skipped)
  const key=paperPositionKey({...s,at});if(held.has(key))continue;
  if(at>end){waiting++;continue}
  // The entry bar's open as read while it was forming, kept, so the fill never moves; else the closed candle's open.
  const entry=Number(entryOpens?.[key])||(at<end?rows?.find(b=>b.t===at)?.o:null);
  if(!entry&&at===end){waiting++;continue}
  if(!entry||!(rates.get(s.symbol)>0)){missing++;continue}
  // ATR(1H) for the ladder spacing from the candles only (5-second marks never change it).
  const atr=rows?.length?atr1hFromBars(rows,at):null;
  usable.push({...s,entry,at,signalAt:s.at,atr1hPct:Number.isFinite(atr)?atr:null});
 }
 const series=new Map();
 const barsOf=sym=>{if(!series.has(sym)){
  const ents=[...usable,...(cut?.open||[]).map(o=>o.sig)].filter(u=>u.symbol===sym).map(u=>({at:u.at,entry:u.entry}));
  series.set(sym,paperBars(bars.get(sym)||[],samples.get(sym)||[],ents,end))}return series.get(sym)};
 // The scan record behind each entry (for the card's 진입 이유), by the signal's own time.
 const recs=new Map((Array.isArray(signals)?signals:[]).map(r=>[`${r.symbol}|${r.direction}|${Number(r.at)}`,r]));
 const bySig=new Map([...(cut?.open||[]).map(o=>o.sig),...usable].map(u=>[paperPositionKey(u),u]));
 // 전량 청산 on the page (manualCloses: key -> press time): that paper trade closes at the next check (5-second mark, or the
 // next 5m open without one), nothing else.
 const run=runExposureReplay(usable,null,cfg,{rule:{dayStopPct},capitalUSD:C0,now,barsFor:s=>barsOf(s.symbol),seed:cut,cutAt,heldOpenRows:true,compound,
  configForSignal:sig=>{const mc=Number(manualCloses?.[paperPositionKey(sig)]);return {...paperSignalConfig(cfg,sig,combo),takerRate:rates.get(sig.symbol),openView:true,ladderDelayMs:Number(config?.ladderDelayMs)||5000,...(mc>0?{manualCloseAt:mc}:{})}}});
 const usd=v=>r2(v*k),krw=v=>r0(v*k*krwPerUsd);
 const keyOfRow=r=>paperPositionKey(r);
 const old=Array.isArray(frozen?.rows)?frozen.rows:[];
 const oldKeys=new Set(old.map(keyOfRow));
 const rows=[...old,...run.rows.filter(r=>r&&!oldKeys.has(keyOfRow(r)))];
 // A trade still running at the last check is a position; one whose bars stopped early (DATA_END) is left out.
 const positions=rows.filter(r=>r.open&&r.reason==='OPEN');
 const closed=rows.filter(r=>!r.open&&r.reason!=='OPEN'&&r.reason!=='DATA_END').sort((a,b)=>a.exitAt-b.exitAt||a.at-b.at);
 const curve=[...(frozen?.curve||[]).map(([t,eq])=>({t,eq})),...run.curve];
 const skippedAll={...(frozen?.skipped||{})};for(const [r,n] of Object.entries(run.skipped||{}))skippedAll[r]=(skippedAll[r]||0)+n;
 const stopDaysAll=[...(frozen?.stopDays||[]),...(run.stopDays||[]).map(d=>d.day)];
 const realized=closed.reduce((a,r)=>a+r.net,0),unreal=positions.reduce((a,r)=>a+r.net,0);
 const wins=closed.filter(r=>r.net>0).length;
 const grossWin=closed.reduce((a,r)=>a+(r.net>0?r.net:0),0),grossLoss=closed.reduce((a,r)=>a+(r.net<0?-r.net:0),0);
 const equity=C0+realized+unreal;
 const days=curveDays(curve,C0,kstDay(startedAt),kstDay(Math.max(end,now)-1)).map(d=>({day:d.day,pnlUSD:usd(d.changeUSD),pnlKRW:krw(d.changeUSD),pct:d.pct}));
 const dd=curveDrawdownUSD(curve,C0);
 let peak=C0,mddPct=0;for(const p of curve){if(p.eq>peak)peak=p.eq;const x=(p.eq-peak)/peak*100;if(x<mddPct)mddPct=x}
 // 부분 익절 / 러너 (Sung 2026-12-16): the partial take's net and the rest of the trade, at the paper capital.
 const partSplit=r=>{const p=paperPartialNetUSD(r,cfg,rates.get(r.symbol));if(p===null)return {};const pu=usd(p);return {partialUSD:pu,runnerUSD:r2(usd(r.net)-pu)}};
 const trade=r=>({symbol:r.symbol,direction:r.direction,at:r.at,exitAt:r.open?null:r.exitAt,reason:r.reason,grade:r.grade,score:r.score,
  steps:`${r.filled}/${r.stepsPlanned}`,marginUSD:usd(r.marginUSD),pnlUSD:usd(r.net),pnlKRW:krw(r.net),feeUSD:usd(r.feeUSD),fundingUSD:usd(r.fundingUSD),leverage:r.leverage,holdMin:r.holdMin,
  kind:r.kind??null,adds:Math.max(0,(Number(r.filled)||1)-1),...partSplit(r)});
 // 보유 중 card (the testnet card's cells): prices as replayed, money and quantity at the paper capital.
 const openCard=r=>{
  const v=r.openView;if(!v)return trade(r);
  const u=bySig.get(paperPositionKey(r)),rec=u?recs.get(`${u.symbol}|${u.direction}|${Number(u.signalAt)}`):null;
  let score=null;
  if(rec?.evidence){
   const trend4h=u.trend4h??null;
   const sc=scoreScalpSetup({direction:r.direction,evidence:rec.evidence,trend4h,btcTrend4h:rec.btcTrend4h??null,netRR:Number(rec.plan?.netRR)||null,config:{minScore:cfg.minScore,scoreTiers:cfg.scoreTiers}});
   const saved=rec.score&&typeof rec.score==='object'?rec.score:{};
   const bonus=Object.fromEntries(['oiBonus','cvdBonus','whaleBonus'].filter(k=>Number.isFinite(Number(saved[k]))).map(k=>[k,Number(saved[k])]));
   score={score:r.score,grade:r.grade,breakdown:{...sc.breakdown,...bonus},summary:`${r.score}점(${r.grade}급) · ${sc.shortBreakdown||''}`};
  }
  const mc=Number(manualCloses?.[paperPositionKey(r)]);
  return {...trade(r),key:paperPositionKey(r),closeRequestedAt:mc>0?mc:null,firstEntryPrice:v.firstEntry,averageEntryPrice:v.avg,currentPrice:v.mark,markAt:v.markAt,quantity:v.qty*k,
   unrealizedUSD:usd(v.unrealizedUSD),unrealizedPct:v.marginUSD>0?r2(v.unrealizedUSD/v.marginUSD*100):null,openMarginUSD:usd(v.marginUSD),realizedOpenUSD:usd(v.realizedUSD),
   filled:v.filled,stepsPlanned:v.stepsPlanned,tpPrice:v.tpPrice,tpNetPct:v.tpNetPct,nextAddPrice:v.nextAddPrice,spacingPct:v.spacingPct,
   linePrice:v.linePrice,lineRoePct:v.lineRoePct,runner:v.runner,addWaitUntil:v.addWaitUntil??null,addDelays:v.addDelays??0,
   holdCapAt:v.holdCapAt??null,holdCapMin:v.holdCapMin??null,holdCapKind:v.holdCapKind??null,holdCapRuleMin:v.holdCapRuleMin??null,scalpScore:score,evidence:rec?.evidence??null,trend4h:u?.trend4h??null};
 };
 return {
  asOf:end,capitalUSD:r2(capitalUSD),capitalKRW:capitalKRW??r0(capitalUSD*krwPerUsd),krwPerUsd,
  // Every won figure at krwPerUsd (the latest rate): the start ₩ moved by the rate since the start, plus the P&L in won now.
  equityUSD:usd(equity),equityKRW:r0((capitalKRW??capitalUSD*startKrwPerUsd)*krwPerUsd/startKrwPerUsd)+krw(realized+unreal),pnlUSD:usd(realized+unreal),pnlKRW:krw(realized+unreal),pnlPct:r2((realized+unreal)/C0*100),
  realizedUSD:usd(realized),realizedKRW:krw(realized),unrealizedUSD:usd(unreal),
  // 복리: the balance the next entry is sized from (start + closed PnL); the start capital when compounding is off.
  compound:Boolean(compound),sizingUSD:usd(compound?C0+realized:C0),
  combo:combo&&PAPER_COMBOS[combo.key]?{key:combo.key,label:PAPER_COMBOS[combo.key].label,detail:PAPER_COMBOS[combo.key].detail,from:Number(combo.from)}:null,
  trades:closed.length,wins,winRate:closed.length?r2(wins/closed.length*100):null,
  // PF over every closed paper trade (null with no loss yet: the page shows ∞ when there are wins).
  profitFactor:grossLoss>0?r2(grossWin/grossLoss):null,dayStopPct,
  maxDrawdownUSD:usd(dd),maxDrawdownPct:r2(mddPct),
  stopDays:[...new Set(stopDaysAll)],skipped:skippedAll,
  signals:{logged:signals.length,selected:sel.signals.length,waiting,missingBars:missing,replayed:usable.length},
  positions:positions.map(openCard),manualCloses:Object.keys(manualCloses||{}).length,recent:closed.slice(-GATE_PAPER_DEFAULTS.recentMax).reverse().map(trade),days,
  // The new saved point (cutAt only) and what is settled before it: kept by the account, not shown.
  ...(run.cut?{_next:{cut:{...run.cut,closed:undefined},frozen:{
   rows:[...old,...(run.cut.closed||[]).filter(r=>!oldKeys.has(keyOfRow(r)))],
   curve:[...(frozen?.curve||[]),...downsample(run.curve.filter(p=>p.t<=run.cut.at))],
   skipped:Object.fromEntries(Object.entries(run.cut.skipped||{}).reduce((m,[r,n])=>(m.set(r,(m.get(r)||0)+n),m),new Map(Object.entries(frozen?.skipped||{})))),
   stopDays:[...new Set([...(frozen?.stopDays||[]),...(run.cut.stopDays||[]).map(d=>d.day).filter(Boolean)])],
  }}}:{}),
 };
}
/** Curve points kept for the settled past: the last value of each 5m step (the calendar and the drawdown read these). */
function downsample(points){const m=new Map();for(const p of points)m.set(Math.ceil(p.t/BAR)*BAR,p.eq);return [...m].sort((a,b)=>a[0]-b[0]).map(([t,eq])=>[t,+eq.toFixed(6)])}

export class GatePaperAccount{
 constructor({directory,config,records,confirmed=()=>[],market,isBusy=()=>false,fetchFn=globalThis.fetch,now=()=>Date.now(),wait=sleep,
  log=()=>{},enabled=true,capitalKRW=GATE_PAPER_DEFAULTS.capitalKRW,krwPerUsd=null,notify=null,notifySummary=null,summary=true,marks=null,combo=null}={}){
  this.comboKey=combo&&PAPER_COMBOS[combo]?combo:null; // null (GATE_PAPER_COMBO=live): the package's rules for every entry
  // marks(): Map symbol -> {mark, at} from the paper's own Gate public ticker socket (never the real account's stream).
  this.marks=typeof marks==='function'?marks:null;
  // notify(text): the paper entries / adds / partial takes / closes (gate_paper_alerts.mjs), null = none sent.
  Object.assign(this,{directory,config,records,confirmed,market,isBusy,fetchFn,now,wait,log,enabled,capitalKRW,notify});
  this.summaryEnabled=summary!==false; // the hourly position summary
  this.notifySummary=typeof notifySummary==='function'?notifySummary:null; // where it goes (HTML, as the real summary); else notify
  this.fixedRate=Number(krwPerUsd)>500&&Number(krwPerUsd)<5000?Number(krwPerUsd):null;
  this.file=directory?path.join(directory,GATE_PAPER_FILE):null;
  this.barsFile=directory?path.join(directory,GATE_PAPER_BARS_FILE):null;
  this.ticksFile=directory?path.join(directory,GATE_PAPER_TICKS_FILE):null;
  this.running=false;this.bars=null;this.checks=new Set();this.ticksSavedAt=0;this.stateSavedAt=0;
  this.samples=new Map();
  if(this.ticksFile){const raw=readJson(this.ticksFile,{});for(const [sym,list] of Object.entries(raw||{}))if(Array.isArray(list))this.samples.set(sym,list.filter(x=>Array.isArray(x)&&x.length===2))}
  const s=this.file?readJson(this.file,null):null;
  this.state=s&&s.version===GATE_PAPER_VERSION?s:{version:GATE_PAPER_VERSION,startedAt:null,capitalKRW:capitalKRW,fx:null,capitalUSD:null,signals:[],result:null,error:null,lastRunAt:null};
  if(!this.state.manualCloses||typeof this.state.manualCloses!=='object')this.state.manualCloses={};
  if(!this.state.entryOpens||typeof this.state.entryOpens!=='object')this.state.entryOpens={};
 }
 saveTicks(){if(!this.ticksFile)return;const o={};for(const [s,l] of this.samples)if(l.length)o[s]=l;try{writeJson(this.ticksFile,o);this.ticksSavedAt=this.now()}catch(e){this.log('[GATE_PAPER] ticks',e.message)}}
 save(){if(this.file)try{writeJson(this.file,this.state)}catch(e){this.log('[GATE_PAPER] save',e.message)}}
 loadBars(){const raw=this.barsFile?readJson(this.barsFile,{}):{};const m=new Map();for(const [s,list] of Object.entries(raw||{}))m.set(s,normalizeBars(list));return m}
 saveBars(m){if(!this.barsFile)return;const o={};for(const [s,list] of m)o[s]=list.map(b=>[b.t,b.o,b.h,b.l,b.c]);try{writeJson(this.barsFile,o)}catch(e){this.log('[GATE_PAPER] bars',e.message)}}
 /** Starts the account once: reads the rate (or GATE_PAPER_KRW_PER_USD) and fixes the start capital in dollars. */
 async ensureStarted(){
  if(this.state.startedAt)return true;
  const fx=this.fixedRate?{rate:this.fixedRate,source:'GATE_PAPER_KRW_PER_USD',at:this.now()}:await fetchKrwPerUsd({fetchFn:this.fetchFn,now:this.now});
  if(!fx){this.state.error='FX_UNAVAILABLE';this.save();return false}
  this.state={...this.state,startedAt:this.now(),fx,capitalKRW:this.capitalKRW,capitalUSD:+(this.capitalKRW/fx.rate).toFixed(2),error:null};
  this.save();this.log(`[GATE_PAPER] 시작 ₩${this.capitalKRW.toLocaleString('en-US')} = $${this.state.capitalUSD} (1달러 ${fx.rate}원, ${fx.source})`);
  return true;
 }
 /** The won figures' rate (user 2026-12-15 "실시간으로 바꿔줘"): read again every fxEveryMs in the background, used by the next
  * replay. Trading stays in dollars on the start capital; a failed read keeps the last rate. */
 refreshFx(){
  if(this.fixedRate||this.fxBusy||!this.state.startedAt)return;
  const now=this.now(),daily=!this.state.fxLive||['open.er-api.com','frankfurter.app'].includes(this.state.fxLive.source);
  if(now-(this.fxTriedAt||0)<(daily?GATE_PAPER_DEFAULTS.fxDailyEveryMs:GATE_PAPER_DEFAULTS.fxEveryMs))return;
  this.fxTriedAt=now;this.fxBusy=true;
  void fetchKrwPerUsd({fetchFn:this.fetchFn,now:this.now,live:true}).then(fx=>{if(fx){this.state.fxLive=fx;this.save()}}).catch(()=>{}).finally(()=>{this.fxBusy=false});
 }
 /** New eligible scan-log rows since the start, kept in the account's own list (the log rotates; this list does not). */
 collect(end){
  const have=new Set(this.state.signals.map(r=>[r.symbol,r.direction,r.barAt||r.at].join('|')));
  const rows=eligibleGateSignals(this.records()||[],{from:this.state.startedAt,to:end,confirmed:this.confirmed()||[],alsoReasons:GATE_PAPER_ACCOUNT_REASONS});
  let added=0;
  for(const r of rows){const key=[r.symbol,r.direction,r.barAt||r.at].join('|');
   if(have.has(key)){const i=this.state.signals.findIndex(x=>[x.symbol,x.direction,x.barAt||x.at].join('|')===key);if(i>=0&&r.entered&&!this.state.signals[i].entered)this.state.signals[i]=r;continue}
   have.add(key);this.state.signals.push(r);added++}
  this.state.signals.sort((a,b)=>a.at-b.at);
  return added;
 }
 /** Reads the Gate candles each signal's window still lacks (oldest need first, a few a tick, never during the live scan). */
 async readBars(bars,end,cfg){
  const span=holdSpanMs(cfg),need=new Map();
  for(const s of this.state.signals){
   const from=Math.floor((s.at-GATE_PAPER_DEFAULTS.preBarsMs)/BAR)*BAR,to=Math.min(end,Math.ceil(s.at/BAR)*BAR+span);
   const list=bars.get(s.symbol)||[],first=list[0]?.t??Infinity,last=list.at(-1)?.t??-Infinity;
   if(first<=from&&last+BAR>=to)continue;
   const x=need.get(s.symbol);
   const want=last>=from&&first<=from?last:from;
   if(!x||want<x)need.set(s.symbol,want);
  }
  let reads=0,failed=0;
  await this.market.loadContracts?.();
  for(const [symbol,from] of [...need].sort((a,b)=>a[1]-b[1])){
   if(reads>=GATE_PAPER_DEFAULTS.maxReadsPerTick)break;
   for(let n=0;n<60&&this.isBusy();n++)await this.wait(1000);
   if(this.isBusy())break;
   if(reads)await this.wait(GATE_PAPER_DEFAULTS.readGapMs);
   reads++;
   try{
    const limit=Math.min(2000,Math.ceil((end-from)/BAR)+2);
    const rows=normalizeBars(await this.market.klines(symbol,'5m',limit)).filter(b=>b.t%BAR===0&&b.t+BAR<=end&&b.l>0&&b.l<=Math.min(b.o,b.c)&&b.h>=Math.max(b.o,b.c));
    const m=new Map((bars.get(symbol)||[]).map(b=>[b.t,b]));for(const b of rows)m.set(b.t,b);
    bars.set(symbol,[...m.values()].sort((a,b)=>a.t-b.t));
   }catch(e){failed++;if(e?.code==='HTTP_429'||e?.status===429)break}
  }
  return {reads,failed};
 }
 /** Keeps only the candles some signal's window uses. */
 prune(bars,cfg){
  const span=holdSpanMs(cfg),wins=new Map();
  for(const s of this.state.signals){const a=s.at-GATE_PAPER_DEFAULTS.preBarsMs-BAR,b=s.at+span+BAR;(wins.get(s.symbol)||wins.set(s.symbol,[]).get(s.symbol)).push([a,b])}
  for(const [sym,list] of bars){const w=wins.get(sym);if(!w){bars.delete(sym);continue}bars.set(sym,list.filter(x=>w.some(([a,b])=>x.t>=a&&x.t<=b)))}
 }
 /** The open of each new entry bar still forming (one Gate read per new entry), kept so the fill never moves. */
 async readEntryOpens(end){
  const cfg=ladderReplayConfig(this.config(),{name:'gate-paper'});
  const sel=selectReplaySignals(this.state.signals,cfg,{maxSignals:GATE_PAPER_DEFAULTS.maxSignals}).signals;
  let reads=0;
  for(const s of sel){
   const at=paperEntryBar(s);if(at!==end)continue;
   const key=paperPositionKey({...s,at});if(this.state.entryOpens[key])continue;
   if(this.isBusy()||reads>=5)break;
   try{reads++;const row=normalizeBars(await this.market.klines(s.symbol,'5m',3)).find(b=>b.t===at);if(row?.o>0)this.state.entryOpens[key]=row.o}catch{}
  }
  // Older than two days: the candle's own open is used.
  for(const k of Object.keys(this.state.entryOpens)){if(Number(k.split('|')[2])<end-2*86400000)delete this.state.entryOpens[k]}
  return reads;
 }
 /** One replay from the saved point on the candles and the kept marks (cutAt: also move the saved point there). */
 /** The combination in force and since when (saved, so a restart keeps the same switch time); null = the package's rules. */
 comboState(now){
  if(!this.comboKey){return null}
  if(this.state.combo?.key!==this.comboKey)this.state.combo={key:this.comboKey,from:Number(now)||this.now()};
  return this.state.combo;
 }
 replay({end,now,cutAt=null}){
  const rates=new Map();
  for(const s of new Set(this.state.signals.map(x=>x.symbol))){const v=Number(this.market.rawContracts?.get?.(s)?.taker_fee_rate);if(v>0&&v<0.01)rates.set(s,v)}
  const r=paperRun({config:this.config(),signals:this.state.signals,bars:this.bars||new Map(),samples:this.samples,entryOpens:this.state.entryOpens,rates,
   capitalUSD:this.state.capitalUSD,krwPerUsd:this.state.fxLive?.rate??this.state.fx.rate,startKrwPerUsd:this.state.fx.rate,startedAt:this.state.startedAt,end,now,dayStopPct:GATE_PAPER_DEFAULTS.dayStopPct,
   capitalKRW:this.state.capitalKRW,manualCloses:this.state.manualCloses,cut:this.state.cut??null,frozen:this.state.frozen??null,cutAt,combo:this.comboState(now)});
  const next=r._next;delete r._next;
  if(next&&next.cut&&!(next.cut.at<=(this.state.cut?.at??-Infinity))){
   this.state.cut=next.cut;this.state.frozen=next.frozen;
   // 5-second marks before the saved point are never read again.
   for(const [sym,l] of this.samples){const k=l.filter(x=>x[0]>=next.cut.at);if(k.length)this.samples.set(sym,k);else this.samples.delete(sym)}
   this.saveTicks();
  }
  return r;
 }
 /** After a replay: alerts for what changed, and the hourly summary while a position is held. */
 async afterReplay(){
  // What changed since the last replay, kept even with alerts off (turning them on later sends no backlog).
  const {events,seen}=paperAlertEvents(this.state.alertSeen??null,this.state.result);
  this.state.alertSeen=seen;
  const send=typeof this.notify==='function'?this.notify:null;
  const out=(events.length?paperAlertTexts(events,this.state.result):[]).map(t=>[t,send]);
  // Hourly summary of the positions still held (user 2026-12-14 "실시간으로 오게는 하는데 자주는 말고"; "실계좌 알림 내용 처럼"):
  // the first run of each KST hour with a position, none while flat, none for the hour already sent (a restart sends no
  // second one). It goes where the real summary goes (notifySummary), else with the other paper alerts.
  const hour=Math.floor(this.now()/HOUR);
  if(send&&this.summaryEnabled&&this.state.summaryHour!==hour&&(this.state.result.positions||[]).length){
   const t=paperSummaryText(this.state.result,{now:this.now()});if(t){out.push([t,this.notifySummary||send]);this.state.summaryHour=hour}
  }
  this.save();this.stateSavedAt=this.now();
  for(const [t,fn] of out){if(!fn)continue;try{await fn(t)}catch(e){this.log('[GATE_PAPER] alert',e?.message)}}
  return events;
 }
 async tick(){
  if(!this.enabled||this.running)return null;
  this.running=true;
  try{
   if(!(await this.ensureStarted()))return null;
   const now=this.now(),end=Math.floor(now/BAR)*BAR,cfg=ladderReplayConfig(this.config(),{name:'gate-paper'});
   this.collect(now);
   const bars=this.loadBars();
   const io=await this.readBars(bars,end,cfg);
   this.prune(bars,cfg);this.saveBars(bars);this.bars=bars;
   await this.readEntryOpens(end);
   // Move the saved point to 2 hours back once it is 30 minutes behind that (never before the account's start).
   const want=Math.floor((now-GATE_PAPER_DEFAULTS.cutLagMs)/BAR)*BAR;
   const cutAt=want>this.state.startedAt&&want-(this.state.cut?.at??-Infinity)>=GATE_PAPER_DEFAULTS.cutStepMs?want:null;
   this.state.result=this.replay({end,now,cutAt});
   this.state.result.reads=io;
   this.state.lastRunAt=now;this.state.error=null;
   await this.afterReplay();
   return this.state.result;
  }catch(e){this.state.error=String(e?.code||e?.message||'PAPER_FAILED').slice(0,80);this.save();this.log('[GATE_PAPER]',e?.message);return null}
  finally{this.running=false}
 }
 /**
  * The 5-second check (user 2026-12-15 "가상도 5초로 맞춰"): the Gate mark of each held paper coin is kept, and the replay
  * goes on with it, so the take profit, the adds, the final line and the hold limits act on the price of that moment, as
  * the real account's ladder checks do every 5 seconds. A few seconds after each 5m close (and twice more) the full tick
  * runs instead: new signals, the closed candles and the entry bar's open. Nothing here is an order.
  */
 async check(){
  if(!this.enabled||this.running)return null;
  this.refreshFx();
  const now=this.now(),end=Math.floor(now/BAR)*BAR,sec=(now-end)/1000;
  // Not started yet (a new account, or the FX read failed): the full tick starts it, tried once a minute.
  if(!this.state.startedAt){if(now-(this.startTriedAt||0)<60000)return null;this.startTriedAt=now;return this.tick()}
  const due=GATE_PAPER_DEFAULTS.entryChecksSec.find(x=>sec>=x&&!this.checks.has(`${end}|${x}`));
  if(due!==undefined||!this.bars){for(const x of GATE_PAPER_DEFAULTS.entryChecksSec)if(sec>=x)this.checks.add(`${end}|${x}`);
   for(const k of this.checks)if(Number(k.split('|')[0])<end)this.checks.delete(k);
   return this.tick()}
  const held=new Set((this.state.result?.positions||[]).map(p=>p.symbol));
  if(!held.size||!this.marks)return null;
  let marks;try{marks=this.marks()}catch{marks=null}
  if(!(marks instanceof Map))return null;
  const t=Math.floor(now/1000)*1000;let added=0;
  for(const sym of held){
   const m=marks.get(sym),p=Number(m?.mark);
   if(!(p>0)||!(now-Number(m.at)<=GATE_PAPER_DEFAULTS.markMaxAgeMs))continue;
   const l=this.samples.get(sym)||[];if(l.length&&l.at(-1)[0]>=t)continue;
   l.push([t,p]);this.samples.set(sym,l);added++;
  }
  if(!added)return null;
  this.running=true;
  try{
   this.state.result={...this.replay({end,now}),reads:this.state.result?.reads??null};
   this.state.lastCheckAt=now;
   const {events}=paperAlertEvents(this.state.alertSeen??null,this.state.result);
   // A decision (entry, add, take, close) keeps its marks on disk at once; otherwise every 30 s.
   if(events.length||now-this.ticksSavedAt>=30000)this.saveTicks();
   if(events.length||this.state.summaryHour!==Math.floor(now/HOUR)||now-this.stateSavedAt>=60000)await this.afterReplay();
   return this.state.result;
  }catch(e){this.log('[GATE_PAPER] check',e?.message);return null}
  finally{this.running=false}
 }
 /**
  * 전량 청산 on the 가상 - Gate page (user 2026-12-14 "이런식으로 보유중인 것도 자세하게 알려줘야지", the testnet card with its
  * 전량 청산 button). Paper only: it writes the press time for that one paper position into this account's own file, and the
  * next replay closes it at the next Gate 5m open (MANUAL_CLOSE). No order client, no key, nothing of the real account.
  */
 closePaper(key,at=this.now()){
  if(typeof key!=='string'||!key||key.length>120)return {ok:false,status:400,error:'INVALID_POSITION'};
  const open=(this.state.result?.positions||[]).find(p=>p.key===key);
  if(!open)return {ok:false,status:404,error:'POSITION_NOT_FOUND'};
  if(!this.state.manualCloses[key])this.state.manualCloses[key]=at;
  this.save();
  // The next 5-second check of that coin (its next 5m open when its marks are not coming in).
  const live=this.marks&&(()=>{try{const m=this.marks()?.get?.(open.symbol);return m&&this.now()-Number(m.at)<=GATE_PAPER_DEFAULTS.markMaxAgeMs}catch{return false}})();
  const pressed=this.state.manualCloses[key];
  return {ok:true,key,closeAt:live?Math.ceil((pressed+1)/1000)*1000+GATE_PAPER_DEFAULTS.sampleMs:Math.ceil(pressed/BAR)*BAR,paper:true};
 }
 /** For the screen and latest.json: no key, no live-account figure. */
 status(){
  const s=this.state;
  return {venue:'GATEIO',kind:'PAPER',enabled:this.enabled,version:s.version,startedAt:s.startedAt,capitalKRW:s.capitalKRW,
   fx:s.fx,fxLive:s.fxLive??null,capitalUSD:s.capitalUSD,lastRunAt:s.lastRunAt,error:s.error,result:s.result,
   lastCheckAt:s.lastCheckAt??null,
   basis:'Gate 본넷 공개 시세 · 실계좌 Gate 단타와 같은 신호·조건 · 신호 봉이 닫힌 직후 5분봉 시가 체결 가정 · 보유 중엔 5초마다 Gate 표시가격으로 익절·추매·손절선 판단 · 실제 주문 없음'};
 }
}

/** What a closed paper trade's partial take made, after its own entry + exit fees (null: no partial take). New rows carry it
 * (partialNetUSD); rows from before 2026-12-16 get it from the same TP arithmetic: the partial takes partialPct % of the
 * position (marginUSD x leverage) at the TP price, a fixed ratio of the average. */
export function paperPartialNetUSD(r,cfg,rate){
 if(!r||r.partial!==true)return null;
 if(r.partialNetUSD!=null&&Number.isFinite(Number(r.partialNetUSD)))return Number(r.partialNetUSD);
 const pp=Number(cfg?.partialPct)||0,lev=Number(r.leverage),m=Number(r.marginUSD);
 const fee=Number(rate)>0?Number(rate):Number(cfg?.takerRate);
 if(!(pp>0&&pp<100&&lev>0&&m>0&&fee>=0))return null;
 const ratio=ladderTpPrice({direction:r.direction,avg:1,takerRate:fee,tpNetPct:cfg?.tpNetPct,reservePct:cfg?.reservePct});
 if(!(ratio>0))return null;
 const notional=m*lev*pp/100,dir=r.direction==='SHORT'?-1:1;
 return dir*(ratio-1)*notional-(1+ratio)*notional*fee;
}
