// Daily results to a separate private GitHub repository (signal-lab-reports) so the results can be
// reviewed and the strategy improved without access to this server. Only results are written:
// readiness, per-pattern insights, automatic journal entries and closed-trade summaries.
// Never .env, keys, tokens, order ids or account numbers. Pushed with its own deploy key
// (deploy/linux/reports.sh) that can write to that repository only.
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {tradeNet,SETTLED_SOURCES} from './pnl_attribution.mjs';

// git gets only what it needs (never the server's keys or tokens from the environment).
// The files of a study are tens of megabytes, packed on one busy core: the commands that do that get ten minutes.
const SLOW_MS=600_000;
const run=(cwd,args,env,timeout=60_000)=>new Promise((ok,fail)=>execFile('git',args,{cwd,env:{PATH:process.env.PATH,HOME:process.env.HOME,LANG:'C',...env},timeout},(e,out,err)=>e?fail(Error(String(err||e.message).trim().split('\n').pop())):ok(String(out).trim())));
const SECRET=/(api[_-]?key|secret|token|password|passphrase|signature)/i;

/** Plain results for one closed live record (no order ids, no client ids). */
export function tradeSummary(r){
 return {symbol:r.symbol,mode:r.mode,direction:r.direction,leverage:r.leverage??null,pattern:r.signal?.pattern??String(r.signalKey||'').split(':')[3]??null,
  score:r.signal?.score??null,btcTrend:r.signal?.btcTrend??null,trend4h:r.signal?.trend4h??null,createdAt:r.createdAt??null,closedAt:r.closedAt??null,
  closeReason:r.closeReason??null,firstEntryPrice:r.firstEntryPrice??r.plannedEntry??null,stop:r.stop??null,targets:r.targets??[],
  adds:{filled:(r.adds||[]).filter(a=>a.filled).length,max:(r.adds||[]).length},breakevenMoved:r.breakevenMoved===true,
  realized:r.realized?{source:r.realized.source,netUSD:r.realized.netUSD??null,pnlUSD:r.realized.pnlUSD??null,feeUSD:r.realized.feeUSD??null}:null,
  events:(r.events||[]).map(e=>({type:e.type,at:e.at,reason:e.reason??null}))};
}

// Events worth a look in the daily check (copy / scalp ledgers).
const SERIOUS_EVENTS=new Set(['ERROR','STOP_NOT_SET','COPY_LOSS_LIMIT','DAILY_LOSS_LIMIT','EMERGENCY_CLOSE_FAILED','STOP_FAILED','ENTRY_OUTCOME_UNKNOWN','TARGET_FAILED','RECONCILE_ERROR','UNRESOLVED_STUCK','STALE_GHOST_CLEARED']);
const num=v=>Number.isFinite(Number(v))&&v!==null&&v!==''?Math.round(Number(v)*1e4)/1e4:null;
// A reason is kept as a short code or a short text cut at 80 characters (venue messages, never ids).
const shortReason=v=>v==null?null:String(v).replace(/\d{9,}/g,'#').slice(0,80);
// Scalp rows: their trigger and management codes (short upper-case constants only), when the ledger keeps them.
const tagCode=v=>typeof v==='string'&&/^[A-Z0-9_]{1,24}$/.test(v)?v:null;
const tradeTags=x=>({...(tagCode(x?.trigger)?{trigger:x.trigger}:{}),...(tagCode(x?.management)?{management:x.management}:{})});
// Scalp rows (2026-12-01, the real-account scalp sized on the available margin): the first entry's margin, the size basis it
// was planned on and, for a TRADER_LADDER trade, its plan (units, unit / reserved margin, steps filled). Numbers only.
const scalpSizing=x=>{
 const out={};
 if(num(x?.initialMarginUSD)!==null)out.initialMarginUSD=num(x.initialMarginUSD);
 if(num(x?.capitalBasisUSD)!==null)out.capitalBasisUSD=num(x.capitalBasisUSD);
 const L=x?.ladder;
 if(L&&typeof L==='object'&&Array.isArray(L.units)){
  const f0=Array.isArray(L.fills)?L.fills[0]:null,lev=Number(x.leverage)||null;
  out.ladder={units:L.units.filter(u=>Number.isFinite(Number(u))).map(Number),filled:Number(L.filled)||0,unitMarginUSD:num(L.unitMarginUSD),reserveMarginUSD:num(L.reserveMarginUSD),reserveRiskUSD:num(L.reserveRiskUSD),
   firstFillMarginUSD:f0&&lev&&num(f0.qty)!==null&&num(f0.price)!==null?num(f0.qty*f0.price/lev):null,sizeMult:num(L.sizeMult),
   // The real-account SHORT cut in that sizeMult (2026-12-08), only on ladders planned with one.
   ...(num(L.sideMult)!==null?{sideMult:num(L.sideMult)}:{})};
 }
 return out;
};

// Scalp rows (user 2026-12-01 16:53 "현재 들어가는 포지션에 대한 이유, 추매횟수 등도 같이"): the entry grade and score, the
// ladder step (adds = step − 1) and the main reasons as short codes. The codes: the kind (ZONE_REVERSAL), each score item that
// earned at least 60 % of its max (heaviest first) and the bonuses (OI / CVD / 고래 매물대 ±). Numbers and codes only.
const SCORE_ITEM_CODES=Object.freeze([['movePct','MOVE',25],['trend4h','TREND_4H',20],['btcTrend4h','BTC_4H',15],['moveAtr','MOVE_ATR',15],['retracedPct','RETRACE',10],['climaxVolume','VOLUME',5],['netRR','NET_RR',5],['rsiExtreme','RSI',5]]);
export function scalpReasonCodes(x){
 const sc=x?.scalpScore&&typeof x.scalpScore==='object'?x.scalpScore:null,b=sc?.breakdown&&typeof sc.breakdown==='object'?sc.breakdown:null;
 const out=[];
 if(x?.kind==='ZONE_REVERSAL')out.push('ZONE_REVERSAL');
 if(b)for(const [k,code,max] of SCORE_ITEM_CODES){const v=Number(b[k]);if(Number.isFinite(v)&&v>=max*0.6)out.push(code)}
 if(Number(sc?.oiBonus)>0)out.push('OI_BONUS');
 if(Number(sc?.cvdBonus)>0)out.push('CVD_BONUS');
 const wb=Number(sc?.whaleBonus);if(sc?.whaleCvd&&Number.isFinite(wb)&&wb!==0)out.push(wb>0?'WHALE_ZONE_PLUS':'WHALE_ZONE_MINUS');
 return out;
}
const scalpEntry=x=>{
 const out={},sc=x?.scalpScore&&typeof x.scalpScore==='object'?x.scalpScore:null,L=x?.ladder;
 if(sc){
  if(typeof sc.grade==='string'&&/^(S|A\+?|B\+?|C|D)$/.test(sc.grade))out.grade=sc.grade;
  if(num(sc.score)!==null)out.score=num(sc.score);
  if(sc.breakdown&&typeof sc.breakdown==='object')out.scoreBreakdown=Object.fromEntries(SCORE_ITEM_CODES.filter(([k])=>num(sc.breakdown[k])!==null).map(([k])=>[k,num(sc.breakdown[k])]));
  if(num(sc.effectiveMult)!==null)out.sizeMult=num(sc.effectiveMult);
 }
 if(L&&typeof L==='object'&&Array.isArray(L.units)&&Number.isFinite(Number(L.filled))){out.ladderStep=`${Number(L.filled)}/${L.units.length}`;out.adds=Math.max(0,Number(L.filled)-1)}
 const codes=scalpReasonCodes(x);if(codes.length||sc)out.reasonCodes=codes;
 return out;
};

/** Copy (testnet / real account) or scalp ledger: closed and open positions, totals and serious events.
 * Whitelisted fields only (no order ids, no position ids). Null when the ledger file does not exist. */
export function ledgerSummary(store,{now=Date.now(),equityUSD=null,settlementOf=p=>p.settlement??null}={}){
 if(!store)return null;
 // manualLive (manual_ledger.mjs): manual trades on the real account, each trade marked origin 'manual'.
 const origin=store.origin==='manual'?'manual':null;
 const closed=(store.closed||[]).filter(x=>x&&x.test!==true&&!x.archivedFromHistory).sort((a,b)=>(a.closedAt||0)-(b.closedAt||0));
 const open=Array.isArray(store.open)?store.open:Object.values(store.positions||{});
 // netUSD everywhere is after fees (user 2026-11-30 "진행"): realized + fees + funding. Settled trades keep the exchange's
 // own figure; a copy estimate taken before fees has an estimated fee taken off (tradeNet, pnl_attribution.mjs).
 let cum=0,peak=0,maxDD=0,wins=0,known=0,settled=0,confirmedWins=0,confirmedNet=0,estimated=0,unknown=0,pending=0,fees=0,funding=0,gross=0,feeEstimated=0;
 const linked={trades:0,netUSD:0};
 for(const x of closed){
  if(x.netSource==='PENDING'){pending++;continue}
  const v=tradeNet(x),n=v.netUSD;
  if(x.netSource==='UNKNOWN'||n==null){unknown++;continue}
  known++;fees+=v.feeUSD??0;funding+=v.fundingUSD??0;gross+=v.grossUSD??n;if(v.feeEstimated)feeEstimated++;
  if(x.manualLinked===true){linked.trades++;linked.netUSD+=n}
  if(SETTLED_SOURCES.has(x.netSource)){settled++;confirmedNet+=n;if(n>0)confirmedWins++}else estimated++;
  if(n>0)wins++;cum+=n;peak=Math.max(peak,cum);maxDD=Math.max(maxDD,peak-cum);
 }
 const week=now-7*86400000,events=(store.events||[]).filter(e=>e&&(e.at||0)>=week);
 const counts={};for(const e of events)counts[e.type]=(counts[e.type]||0)+1;
 return {equityUSD:num(equityUSD),closedCount:closed.length,settled,estimated,unknown,pending,winRateSample:known,wins,
  confirmedWinRatePct:settled?Math.round(confirmedWins/settled*1000)/10:null,confirmedNetUSD:settled?num(confirmedNet):null,
  winRatePct:known?Math.round(wins/known*1000)/10:null,netUSD:known?num(cum):null,maxDrawdownUSD:known?num(maxDD):null,killed:store.killed===true,
  netIncludesFees:true,grossUSD:known?num(gross):null,feeUSD:known?num(fees):null,fundingUSD:known?num(funding):null,feeEstimatedTrades:feeEstimated,
  // Copy records linked to a manual position (user 2026-11-26 ratio follow) hold the user's own quantity: manual results.
  ...(linked.trades?{manualLinked:{trades:linked.trades,netUSD:num(linked.netUSD)},copyOnlyNetUSD:num(cum-linked.netUSD)}:{}),
  // Scalp ledger: trigger / management on each row (2026-12-01: the 알림 역매매·단기 trades PUMP_FADE_QUICK / PUMP_QUICK are
  // counted apart from the scalp figures everywhere else and must be told apart here too).
  trades:closed.slice(-100).map(x=>{const settlement=settlementOf(x);return { ...(origin?{origin}:{}),...(x.kind?{kind:x.kind}:{}),...tradeTags(x),symbol:x.symbol,direction:x.direction,leverage:x.leverage??null,openedAt:x.openedAt??x.createdAt??null,closedAt:x.closedAt??null,closeReason:shortReason(x.closeReason),
   avg:num(x.avg),adds:x.scaleIn?.count??(typeof x.adds==='number'?x.adds:Array.isArray(x.adds)?x.adds.filter(a=>a?.filled).length:null),reduces:x.reduces??null,tpHits:x.tpHits??null,
   ...(()=>{const v=tradeNet(x);return {netUSD:num(v.netUSD),grossUSD:num(v.grossUSD),feeUSD:num(v.feeUSD),fundingUSD:num(v.fundingUSD),estimated:v.estimated,
    ...(x.netSource==='ESTIMATE_BEFORE_FEES'?{ledgerNetUSD:num(x.netUSD)}:{})}})(),
   netSource:x.netSource??null,theirPnlUSD:num(x.theirPnlUSD),...scalpSizing(x),...scalpEntry(x),
   ...(x.manualLinked===true?{manualLinked:true,attribution:'manual'}:{}),
   ...(settlement?{settlement:{state:shortReason(settlement.state),checkedAt:num(settlement.checkedAt),...(settlement.error?{error:shortReason(settlement.error)}:{})}}:{}),
   ...(origin?{maxSize:num(x.maxSize),estimateUSD:num(x.estimateUSD),adoptedAtStart:x.adoptedAtStart===true,mergedIntoCopy:Boolean(x.mergedIntoCopy)}:{})}}),
  open:open.filter(p=>p&&p.status!=='CLOSED').map(p=>({...(origin?{origin}:{}),...tradeTags(p),symbol:p.symbol,direction:p.direction,leverage:p.leverage??null,openedAt:p.openedAt??p.createdAt??null,avg:num(p.avg),
   adds:p.scaleIn?.count??(typeof p.adds==='number'?p.adds:null),stop:p.stopLossEnabled===false?null:num(p.stop),...scalpSizing(p),...scalpEntry(p),
   ...(p.stopLossEnabled===false?{riskReference:num(p.initialStop??p.stop),unrealizedUSD:num(p.unrealized)}:{}),
   ...(p.manualLinked===true?{manualLinked:true,attribution:'manual'}:{}),
   // A position still open with partial closes already realized (manual ledger, fees and funding included).
   ...(p.realizedOpen&&p.realizedOpen.netUSD!=null?{realizedOpenUSD:num(p.realizedOpen.netUSD),realizedOpenFeeUSD:num(p.realizedOpen.feeUSD),realizedOpenCloses:p.realizedOpen.closes??null}:{})})),
  eventCounts7d:counts,
  // Skips and errors of the last 7 days with their reason (user 2026-11-17: "오류로 못 들어간 건지 분석해서 못 들어간 건지").
  issues:events.filter(e=>['SKIPPED','ADD_SKIPPED','ERROR','STOP_NOT_SET','LATE_ENTRY','ENTRY_RETRY_MIN','ENTRY_RETRY','ADD_RETRY','CLOSE_RETRY','RETRY_ABANDONED','ENTRY_NOT_FILLED','UNCONFIRMED_ADOPT'].includes(e.type)).slice(-150).map(e=>({type:e.type,at:e.at,symbol:e.symbol??null,direction:e.direction??null,kind:e.kind??null,
   reason:shortReason(e.reason??e.code),cause:e.cause??null,detail:typeof e.detail==='string'?e.detail.slice(0,160):null,from:num(e.from),to:num(e.to),need:num(e.need)})),
  serious:events.filter(e=>SERIOUS_EVENTS.has(e.type)).slice(-30).map(e=>({type:e.type,at:e.at,symbol:e.symbol??null,reason:shortReason(e.reason??e.code)}))};
}

const SECRET_VALUE=/(-----BEGIN [A-Z ]*PRIVATE KEY-----|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|bot\d{6,}:[A-Za-z0-9_-]{20,}|(?:api[_-]?key|secret|token|password|passphrase|signature)\s*[:=]\s*[^\s"',}{]{8,})/i;
const shellQuote=v=>`'${String(v).replace(/'/g,"'\\''")}'`;
function assertNoSecrets(text,label){
 for(const key of text.matchAll(/"([^"]+)":/g))if(SECRET.test(key[1]))throw Error('REPORT_SECRET_FIELD '+key[1]);
 if(SECRET_VALUE.test(text))throw Error('REPORT_SECRET_VALUE '+label);
}

/** The report object (also used by tests to prove nothing secret is included). */
// scalp: the 되돌림 단타 journal summary (scalp_journal.mjs summarizeJournal), when given.
// marketRatios: BTC.D · ETH/BTC · SOL/BTC · SOL/ETH 요약 (market_ratios.mjs marketRatiosSummary), read-only market context.
export function buildReport({readiness,insights,journal=[],records=[],scalp=null,ledgers={},exchange=null,pnlPeriods=null,marketRatios=null,now=Date.now()}){
 // exchange = the BingX accounts' own income history and balance (exchange_pnl.mjs), the exact result.
 const report={generatedAt:new Date(now).toISOString(),readiness,insights,...(scalp?{scalp}:{}),...(exchange?{exchange}:{}),
  // The real account's income split copy / manual / mixed / unattributed (pnl_attribution.mjs periodSummary).
  ...(pnlPeriods?{pnlPeriods}:{}),
  ...(marketRatios?{marketRatios}:{}),
  journal:journal.filter(x=>x.source==='LIVE_AUTO').map(({id,...x})=>x),
  trades:records.filter(r=>r.status==='CLOSED'&&r.test!==true).map(tradeSummary),
  open:records.filter(r=>r.status==='OPEN'&&r.test!==true).map(r=>({symbol:r.symbol,direction:r.direction,createdAt:r.createdAt,pattern:r.signal?.pattern??null})),
  // copyLive = real-money copy (copy-store-live.json), manualLive = manual trades on that account
  // (manual-trades-live.json), copyTestnet, scalp (testnet only).
  ledgers:Object.fromEntries(Object.entries(ledgers).map(([k,v])=>[k,v?ledgerSummary(v.store,{now,equityUSD:v.equityUSD,settlementOf:v.settlementOf}):null]))};
 assertNoSecrets(JSON.stringify(report),'report');
 return report;
}

export const REPORT_FILE_MAX_BYTES=50*1024*1024;
/** Write latest.json and days/<KST date>.json (and `files`: {relative path: text}, e.g. the scalp journal),
 * commit and push. Returns {pushed, reason}. A file path outside the repository, or one larger than
 * REPORT_FILE_MAX_BYTES, is not written. */
export async function pushReport(dir,report,{keyFile,git=run,now=Date.now(),files={}}={}){
 if(!dir||!fs.existsSync(path.join(dir,'.git')))return {pushed:false,reason:'REPORTS_REPO_NOT_SET_UP'};
 if(keyFile&&/[\0\r\n]/.test(String(keyFile)))throw Error('REPORT_KEYFILE_INVALID');
 const env=keyFile?{GIT_SSH_COMMAND:`ssh -i ${shellQuote(keyFile)} -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes`}:{};
 const day=new Date(now+9*3600000).toISOString().slice(0,10);
 await git(dir,['pull','--ff-only','--quiet'],env).catch(()=>{});
 fs.mkdirSync(path.join(dir,'days'),{recursive:true});
 const body=JSON.stringify(report,null,1)+'\n';
 assertNoSecrets(body,'latest.json');
 fs.writeFileSync(path.join(dir,'latest.json'),body);fs.writeFileSync(path.join(dir,'days',day+'.json'),body);
 const rootDir=path.resolve(dir);
 const extra=[];
 for(const [rel,text] of Object.entries(files||{})){
  if(typeof text!=='string'||!/^[a-z0-9][a-z0-9_\-/.]*$/i.test(rel)||rel.includes('..')||rel==='latest.json'||rel.startsWith('days/')||rel.startsWith('.git/')||Buffer.byteLength(text)>REPORT_FILE_MAX_BYTES)continue;
  const target=path.resolve(rootDir,rel);
  if(!target.startsWith(rootDir+path.sep))continue;
  let symlink=false;
  for(let cur=target;cur!==rootDir&&cur.startsWith(rootDir+path.sep);cur=path.dirname(cur)){
   try{if(fs.lstatSync(cur).isSymbolicLink()){symlink=true;break}}catch{}
  }
  if(symlink)continue;
  assertNoSecrets(text,rel);
  fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,text);extra.push(rel);
 }
 await git(dir,['add','latest.json','days/'+day+'.json',...extra],env,SLOW_MS);
 const changed=await git(dir,['status','--porcelain'],env);
 if(!changed)return {pushed:false,reason:'NO_CHANGE'};
 await git(dir,['-c','user.name=signal-lab-server','-c','user.email=signal-lab-server@users.noreply.github.com','commit','-q','-m','report '+day],env,SLOW_MS);
 // No search for differences between those files: it takes longer than sending them.
 await git(dir,['-c','pack.window=0','push','-q','origin','HEAD'],env,SLOW_MS);
 return {pushed:true,day};
}
