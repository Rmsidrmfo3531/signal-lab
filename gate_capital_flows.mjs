// Gate 입출금 기록 (Sung 2026-12-19 "출금 기록도 남길 수 있나" / "만들어줘"): money moved into or out of the Gate.io USDT
// futures account (the account book's `dnw` rows: a transfer in from spot or a deposit = 입금, a transfer out or a
// withdrawal = 출금), kept as a list for the Gate page, told once on the trade Telegram, and used only to keep those moves
// apart from trading results (a withdrawal never reads as a loss in the page's return or the midnight report).
//
// Read-only GETs (/futures/usdt/account_book?type=dnw, the same call and API key the Gate calendar already uses). It never
// moves money, and nothing that trades reads it: the scalp's size and its day stop keep their own balance reads.
//
// Its own file is gate-capital-flows.json in the data folder. The first read after a start covers `since` (default the
// day the Gate.io real account went live) and is only recorded; a Telegram line goes out for a row first seen on a
// later read. Reads run in the background at most every `every` ms; the page only ever gets the cached status().
import fs from 'node:fs';
import path from 'node:path';
import {atomicWriteStore,readStore} from './persistence.mjs';

export const GATE_CAPITAL_FLOWS_FILE='gate-capital-flows.json';
/** First day read (KST): the Gate.io real account went live on 2026-12-11. */
export const GATE_CAPITAL_FLOWS_SINCE=Date.parse('2026-12-11T00:00:00+09:00');
/** What the page, totals and reports count from (Sung 2026-12-19 "목요일 12시부터 입금한 시간 후로 진행해줘 아마 약 900만원
 * 정도"): the deposit of about ₩9M, which reached the futures account on 2026-12-18 12:50:52 KST (+$6,751.34). That deposit
 * is shown as the 기준 입금 and kept out of the totals; rows before it stay in the file, only hidden. */
export const GATE_CAPITAL_FLOWS_VIEW_FROM=Date.parse('2026-12-18T12:50:52+09:00');
const DAY=86400000,KST=9*3600000,WINDOW=7*DAY,PAGE=1000,MAX_ROWS=2000,EVERY=5*60000,RECENT=2*DAY;
const FLOW_TYPES=new Set(['dnw']);
const num=v=>(typeof v==='number'||typeof v==='string'&&String(v).trim()!=='')&&Number.isFinite(Number(v))?Number(v):null;
const r4=x=>Math.round(x*1e4)/1e4;
const kstDay=t=>new Date(t+KST).toISOString().slice(0,10);
const fail=code=>Object.assign(Error(code),{code});
const safeError=e=>{const s=String(e||'ERROR');return /^[A-Z0-9_]{1,40}$/.test(s)?s:'READ_FAILED'};

/** The account book's deposit / withdrawal rows between since and now (epoch ms), oldest first:
 * {key, id, kind:'DEPOSIT'|'WITHDRAW', amountUSD (signed), balanceUSD (after the move, or null), at}. A full page is read
 * again in halves, every window is at most 7 days; throws on an unreadable page. The row's free text is not kept. */
export async function gateFlowRows(tradeClient,{since,now=Date.now(),limit=PAGE}={}){
 if(typeof tradeClient?.accountBook!=='function')throw fail('NO_CLIENT');
 if(!Number.isFinite(since)||!Number.isFinite(now)||since>now)throw fail('INVALID_FLOW_WINDOW');
 const out=new Map();
 const read=async(from,to,depth=0)=>{
  const rows=await tradeClient.accountBook({type:'dnw',limit:String(limit),from:String(Math.floor(from/1000)),to:String(Math.ceil(to/1000))});
  if(!Array.isArray(rows))throw fail('BAD_FLOW_RESPONSE');
  if(rows.length>=limit){
   const mid=Math.floor((from+to)/2);
   if(depth>=10||mid<=from||mid>=to)throw fail('FLOW_PAGE_FULL');
   await read(from,mid,depth+1);await read(mid,to,depth+1);return;
  }
  for(const r of rows){
   if(!FLOW_TYPES.has(r?.type))continue;
   const change=num(r.change),time=num(r.time);
   if(change===null||time===null)throw fail('BAD_FLOW_RESPONSE');
   const t=Math.round(time*1000);
   if(t<since||t>now||change===0)continue;
   const key=r.id!=null&&String(r.id).trim()!==''?`id:${r.id}`:['dnw',r.time,r.change,r.balance].join('|');
   out.set(key,{key,id:r.id!=null?String(r.id):null,kind:change>0?'DEPOSIT':'WITHDRAW',amountUSD:r4(change),
    balanceUSD:num(r.balance)===null?null:r4(num(r.balance)),at:t});
  }
 };
 for(let from=since;from<now;from+=WINDOW)await read(from,Math.min(now,from+WINDOW));
 return [...out.values()].sort((a,b)=>a.at-b.at);
}

/** Totals of flow rows: deposits, withdrawals (a negative number), net, count, and net by KST day. after (epoch ms):
 * only rows at or after it. */
export function flowTotals(rows,{after=null}={}){
 let dep=0,wd=0,n=0;const byDay={};
 for(const r of Array.isArray(rows)?rows:[]){
  const v=num(r?.amountUSD),t=num(r?.at);
  if(v===null||t===null||Number.isFinite(after)&&t<after)continue;
  if(v>0)dep+=v;else wd+=v;n++;
  const d=kstDay(t);byDay[d]=r4((byDay[d]||0)+v);
 }
 return {depositUSD:r4(dep),withdrawUSD:r4(wd),netUSD:r4(dep+wd),count:n,byDay};
}

const money=v=>`${v>=0?'+':'−'}$${Math.abs(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
const usd=v=>`$${Number(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
const kstTime=t=>{const d=new Date(t+KST);return `${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')} ${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`};

/** The one Telegram line for a new deposit / withdrawal (plain text). */
export function formatFlowNotice(r){
 const v=Number(r.amountUSD),kind=v>0?'입금':'출금';
 const bal=num(r.balanceUSD)!==null?` · 선물 잔고 ${usd(r.balanceUSD)}`:'';
 return `[Gate.io] 💸 ${kind} ${money(v)} · ${kstTime(r.at)} KST${bal}\n입출금은 손익·수익률·하루 손실 계산에 넣지 않습니다.`;
}

export function createGateCapitalFlows({tradeClient,directory=null,fileName=GATE_CAPITAL_FLOWS_FILE,since=GATE_CAPITAL_FLOWS_SINCE,
 viewFrom=GATE_CAPITAL_FLOWS_VIEW_FROM,notify=null,now=()=>Date.now(),every=EVERY,log=()=>{},maxNotices=5}={}){
 const file=directory?path.join(directory,fileName):null;
 let saved=null,unreadable=false;
 try{saved=file&&fs.existsSync(file)?readStore(file):null}catch(e){log('[GATE_FLOWS] file unreadable',e?.code||e?.message);unreadable=true}
 const store={since:Number.isFinite(saved?.since)?saved.since:since,rows:Array.isArray(saved?.rows)?saved.rows.filter(r=>r&&typeof r.key==='string'&&num(r.amountUSD)!==null&&num(r.at)!==null):[],
  seeded:saved?.seeded===true,readTo:Number.isFinite(saved?.readTo)?saved.readTo:null};
 // A different start asked for (env) than the file has: read from the earlier of the two again, rows kept.
 if(since<store.since){store.since=since;store.readTo=null}
 let at=null,error=null,errorAt=null,busy=null,timer=null;
 const save=()=>{
  if(!file||unreadable)return;
  store.rows=store.rows.slice(-MAX_ROWS);
  try{fs.mkdirSync(path.dirname(file),{recursive:true});atomicWriteStore(file,{version:1,...store})}catch(e){log('[GATE_FLOWS] save',e?.code||e?.message)}
 };
 async function refresh(){
  if(busy)return busy;
  busy=(async()=>{
   const t=now();
   // The whole range until one read has gone through, then the last two days (rows that show up late are still caught).
   const start=store.readTo===null?store.since:Math.max(store.since,store.readTo-RECENT);
   let rows,short=false;
   try{rows=await gateFlowRows(tradeClient,{since:start,now:t})}
   catch(e){
    error=safeError(e?.code||e?.message);errorAt=t;log('[GATE_FLOWS]',error);
    // The venue may keep a shorter history than asked for: the last 7 days alone, so the list still starts.
    if(store.readTo!==null||start>=t-WINDOW)return;
    try{rows=await gateFlowRows(tradeClient,{since:t-WINDOW,now:t});short=true}catch{return}
   }
   const have=new Set(store.rows.map(r=>r.key)),fresh=rows.filter(r=>!have.has(r.key));
   if(fresh.length){store.rows=[...store.rows,...fresh].sort((a,b)=>a.at-b.at)}
   const announce=store.seeded?fresh:[];
   if(short)store.since=Math.max(store.since,t-WINDOW);else{error=null;errorAt=null}
   store.seeded=true;store.readTo=t;at=t;save();
   if(typeof notify==='function')for(const r of announce.slice(-maxNotices)){try{await notify(formatFlowNotice(r),r)}catch(e){log('[GATE_FLOWS] notice',e?.message)}}
  })().finally(()=>{busy=null});
  return busy;
 }
 function status({limit=100,after=null}={}){
  // Rows from viewFrom on; the deposit at viewFrom itself is the 기준 입금 (base), listed but kept out of every total.
  const from=Number.isFinite(viewFrom)?viewFrom:-Infinity;
  const view=store.rows.filter(r=>r.at>=from),baseRow=Number.isFinite(viewFrom)?view.find(r=>r.at===viewFrom&&Number(r.amountUSD)>0)??null:null;
  const counted=baseRow?view.filter(r=>r!==baseRow):view;
  const all=flowTotals(counted),recent=[...view].sort((a,b)=>b.at-a.at).slice(0,limit).map(r=>r===baseRow?{...r,base:true}:r);
  return {since:store.since,viewFrom:Number.isFinite(viewFrom)?viewFrom:null,at,error,errorAt,rows:recent,total:view.length,hidden:store.rows.length-view.length,
   base:baseRow?{amountUSD:baseRow.amountUSD,balanceUSD:baseRow.balanceUSD,at:baseRow.at}:null,totals:all,byDay:all.byDay,
   ...(Number.isFinite(after)?{after,afterTotals:flowTotals(counted,{after})}:{}),...(unreadable?{fileUnreadable:true}:{})};
 }
 return {
  refresh,status,
  rows:()=>[...store.rows],
  start(){if(timer)return;void refresh().catch(()=>{});timer=setInterval(()=>{void refresh().catch(()=>{})},every);timer.unref?.()},
  stop(){if(timer){clearInterval(timer);timer=null}},
 };
}
