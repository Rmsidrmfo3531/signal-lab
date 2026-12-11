// Gate 하루 손익 달력 (user 2026-12-11 "그냥 지금 전부 실계좌로 옮겨"): the Gate.io real account's own results per KST day
// for the Gate page calendar, from Gate's futures account book (realized PnL, trading fees and funding; deposits,
// withdrawals and transfers left out), scalp and manual trades together. Read-only GETs; display only: no trading
// decision reads it (the Gate scalp's daily loss stop keeps its own ledger).
//
// Gate.io's account book takes `from` / `to` in seconds and at most 1000 rows a page. A full page may hide rows, so
// that window is read again in halves (as exchange_pnl.mjs does for BingX), and every window is at most 7 days.
import {summarizeIncome} from './exchange_pnl.mjs';

const DAY=86400000,WINDOW=7*DAY,PAGE=1000;
const TYPES={pnl:'REALIZED_PNL',fee:'TRADING_FEE',fund:'FUNDING_FEE'};
const fail=code=>Object.assign(Error(code),{code});
const num=v=>(typeof v==='number'||typeof v==='string'&&String(v).trim()!=='')&&Number.isFinite(Number(v));
const fromGate=c=>String(c||'').replace('_','');

/** Realized PnL, fee and funding rows of the Gate.io futures account between since and now (epoch ms), in the
 * BingX income shape ({symbol, incomeType, income, time}) that summarizeIncome reads. Throws on an unreadable page. */
export async function gateIncomeRows(tradeClient,{since,now=Date.now(),limit=PAGE}={}){
 if(typeof tradeClient?.accountBook!=='function')throw fail('NO_CLIENT');
 if(!Number.isFinite(since)||!Number.isFinite(now)||since>now)throw fail('INVALID_INCOME_WINDOW');
 const out=new Map();
 const read=async(from,to,depth=0)=>{
  const rows=await tradeClient.accountBook({limit:String(limit),from:String(Math.floor(from/1000)),to:String(Math.ceil(to/1000))});
  if(!Array.isArray(rows))throw fail('BAD_INCOME_RESPONSE');
  if(rows.length>=limit){
   const mid=Math.floor((from+to)/2);
   if(depth>=10||mid<=from||mid>=to)throw fail('INCOME_PAGE_FULL');
   await read(from,mid,depth+1);await read(mid,to,depth+1);return;
  }
  for(const r of rows){
   const type=TYPES[r?.type];
   if(!type)continue;
   if(!num(r.change)||!num(r.time))throw fail('BAD_INCOME_RESPONSE');
   const t=Math.round(Number(r.time)*1000);
   if(t<since||t>now)continue;
   const key=r.id!=null?`id:${r.id}`:[r.type,r.contract,r.time,r.change,r.text].join('|');
   out.set(key,{symbol:r.contract?fromGate(r.contract):'-',incomeType:type,income:String(Number(r.change)),time:t});
  }
 };
 for(let from=since;from<now;from+=WINDOW)await read(from,Math.min(now,from+WINDOW));
 return [...out.values()].sort((a,b)=>a.time-b.time);
}

/** The read function for createDailyPnl (daily_pnl.mjs): {byDay, costs} from the Gate.io account book. */
export function gateDailyRead(tradeClient){
 return async(since,now)=>{
  const rows=await gateIncomeRows(tradeClient,{since,now});
  const s=summarizeIncome(rows,null,{since,now});
  return {byDay:s.byDay,costs:{realizedPnlUSD:s.realizedPnlUSD,feesUSD:s.feesUSD,fundingUSD:s.fundingUSD,
   tradingNetUSD:s.tradingNetUSD,closes:s.closes,bySymbol:s.bySymbol}};
 };
}

/** Gate scalp events after which the account's income has a new row (a full or part close). */
export const GATE_CLOSE_EVENTS=new Set(['CLOSED','PARTIAL_EXIT','PARTIAL_TAKE_PROFIT']);
