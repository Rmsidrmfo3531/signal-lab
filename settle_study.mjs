// 펀딩 정산 직후 숏을 1분봉으로 확인하기 위한 자료 (Sung 2026-12-23 21:24 "그럼 단타 후보는 계속 꺼놔? 다른 대안을 꺼내봐야지").
// Research only: Gate.io's public monthly files, no keys, no account reads, no orders, no setting.
//
// Where funding is far below zero longs come in to be paid at the settlement and leave right after it. On 4-hour candles (2021-2026) a short
// from the first price after such a settlement to four hours later made about 1 % a trade after costs. What those candles do not show is
// how fast it falls: an order gets there seconds to a minute later. This writes down the minutes around every settlement of 0.3 % or more
// in the months where that happened (SETTLE_UNIVERSE), whatever the interval of the coin. The rule itself is worked out from those files.
//
// A child process of the server (once_study.mjs, scripts/settle-study.mjs). Off: SETTLE_STUDY=off.
import fs from 'node:fs';
import path from 'node:path';
import {SETTLE_UNIVERSE} from './settle_study_universe.mjs';
import {save,read} from './once_study.mjs';

export const SETTLE_STUDY_VERSION=1,SETTLE_MIN_RATE=.003;
const MIN=60_000,DAY=86_400_000;
const monthAt=(y,m)=>Date.UTC(y,m,1),nextMonth=t=>{const d=new Date(t);return monthAt(d.getUTCFullYear(),d.getUTCMonth()+1)};
/** [{contract, months: starts in order}] */
export function settleCoins(text=SETTLE_UNIVERSE){
 return text.split(',').filter(Boolean).map(part=>{const [coin,hex]=part.split(':'),bits=BigInt('0x'+hex),months=[];for(let i=0;i<120;i++)if(bits>>BigInt(i)&1n)months.push(monthAt(2021,i));return {contract:coin+'_USDT',months}});
}
/** Which candles an event keeps, as [first minute, minutes of one candle, how many]: an hour before in fives, half an hour after minute by
 * minute, then in fives to four hours and in quarters to eight. */
export const SETTLE_BARS=Object.freeze([[-60,5,12],[0,1,30],[30,5,42],[240,15,16]]);
/** The settlements of one coin in one month: {at, rate, late (seconds after the full minute), prev/next (minutes to the neighbouring
 * settlement, null at the edge of the file), prevRate, nextRate, price (the first one within ten minutes), vol (contracts in the four hours
 * after), minutes (contracts in each of the first thirty, as 8*log2(1+v)), bars: one list for each of SETTLE_BARS, [open, high, low, close]
 * in hundred-thousandths above or below that price, null where nothing was traded or the next settlement has been}. */
export function settleEvents({funding,minutes,from,minRate=SETTLE_MIN_RATE}){
 const n=(nextMonth(from)-from)/MIN,at=new Int32Array(n).fill(-1);
 minutes.forEach((r,i)=>{const k=(r.t*1000-from)/MIN;if(Number.isInteger(k)&&k>=0&&k<n)at[k]=i});
 // Settlements are on the hour; one written down up to five minutes later belongs to it all the same.
 const rows=funding.map(r=>{const h=Math.round(r.t/3600)*3600,t=Math.abs(r.t-h)<=300?h:Math.floor(r.t/60)*60;return {t:t*1000,r:r.r,late:r.t-t}}).sort((a,b)=>a.t-b.t),out=[];
 rows.forEach((f,i)=>{
  if(!(Math.abs(f.r)>=minRate))return;
  const k0=(f.t-from)/MIN,prev=rows[i-1],next=rows[i+1],gap=next?(next.t-f.t)/MIN:null;
  let price=null;for(let k=k0;k<Math.min(n,k0+10)&&price===null;k++)if(at[k]>=0)price=minutes[at[k]].o;
  if(!(price>0))return;
  const rel=x=>Math.round((x/price-1)*1e5),end=gap===null?480:Math.min(480,gap+5);
  const bar=(a,m)=>{
   if(a+m>end)return null;let b=null;
   for(let k=k0+a;k<k0+a+m;k++){const r=k>=0&&k<n&&at[k]>=0?minutes[at[k]]:null;if(!r)continue;if(!b)b=[r.o,r.h,r.l,r.c];else{if(r.h>b[1])b[1]=r.h;if(r.l<b[2])b[2]=r.l;b[3]=r.c}}
   return b&&b.map(rel);
  };
  let vol=0;for(let k=k0;k<Math.min(n,k0+240);k++)if(at[k]>=0)vol+=minutes[at[k]].v;
  out.push({at:f.t,rate:f.r,late:f.late,prev:prev?(f.t-prev.t)/MIN:null,prevRate:prev?.r??null,next:gap,nextRate:next?.r??null,price:+price.toPrecision(8),vol:Math.round(vol),
   minutes:Array.from({length:30},(_,q)=>{const k=k0+q;return k<n&&at[k]>=0?Math.round(8*Math.log2(1+minutes[at[k]].v)):null}),bars:SETTLE_BARS.map(([a,m,c])=>Array.from({length:c},(_,q)=>bar(a+q*m,m)))});
 });
 return out;
}
const GONE=/^ARCHIVE_(HTTP_40[034]|EMPTY|PRICE|SIZE|SCHEMA|DUPLICATE|RATE)$/;
/** Reads what is missing, then writes events-<year>.jsonl (one settlement a line) and info.json into `dir`. archives: one reader for each worker. */
export async function runSettleStudy({archives,dir,coins=settleCoins(),onProgress=()=>{},sleep=ms=>new Promise(r=>setTimeout(r,ms))}){
 const store=path.join(dir,'coins-v'+SETTLE_STUDY_VERSION);fs.mkdirSync(store,{recursive:true});let done=0;const again=[];
 const one=async(c,archive)=>{
  const file=path.join(store,c.contract+'.json');
  if(!fs.existsSync(file)){
   const events=[],missing=[];
   for(const from of c.months)try{
    const funding=await archive.file(c.contract,'funding_applies',from);
    if(funding.some(r=>Math.abs(r.r)>=SETTLE_MIN_RATE))events.push(...settleEvents({funding,minutes:await archive.file(c.contract,'candlesticks_1m',from),from}));
   }catch(e){if(!GONE.test(e?.code))throw e;missing.push([new Date(from).toISOString().slice(0,7),e.code])}
   save(file,JSON.stringify({missing,events}));
  }
  onProgress({done:++done,total:coins.length,contract:c.contract,files:archives.reduce((a,x)=>a+(x.stats?.files??0),0),failures:archives.reduce((a,x)=>a+(x.stats?.failures??0),0)});
 };
 const pass=async(list,fail)=>{let i=0;await Promise.all(archives.map(async a=>{while(i<list.length){const c=list[i++];try{await one(c,a)}catch(e){fail(c,e)}}}))};
 await pass(coins,c=>again.push(c));
 // Whatever the network kept from being read gets one more try, later.
 const failed=[];if(again.length){await sleep(60_000);await pass(again,(c,e)=>failed.push([c.contract,String(e?.code||e?.message).slice(0,60)]))}
 if(failed.length>coins.length*.02)throw Error(`COINS_NOT_READ ${failed.length} ${failed[0][1]}`);
 const by=new Map(SETTLE_YEARS.map(y=>[y,[]])),missing=[];let events=0;
 for(const c of coins){const x=read(path.join(store,c.contract+'.json'));if(!x)continue;for(const m of x.missing)missing.push([c.contract,...m]);for(const e of x.events){events++;by.get(new Date(e.at).getUTCFullYear())?.push(JSON.stringify({contract:c.contract,...e}))}}
 // A host that turns every request away answers like one without the file: nothing of that is kept.
 if(missing.length>coins.reduce((a,c)=>a+c.months.length,0)*.3){fs.rmSync(store,{recursive:true,force:true});throw Error(`MONTHS_MISSING ${missing.length} ${missing[0][2]}`)}
 for(const [y,list] of by)save(path.join(dir,`events-${y}.jsonl`),list.join('\n')+'\n');
 save(path.join(dir,'info.json'),JSON.stringify({version:SETTLE_STUDY_VERSION,generatedAt:Date.now(),minRate:SETTLE_MIN_RATE,bars:SETTLE_BARS,coins:coins.length,events,missing,failed}));
 return {ok:true,coins:coins.length,events,missing:missing.length,failed,finishedAt:Date.now()};
}
export const SETTLE_YEARS=Object.freeze([2021,2022,2023,2024,2025,2026]);
export const SETTLE_OUTPUTS=Object.freeze(Object.fromEntries([['scalp-gate/settle-study/info.json','info.json'],...SETTLE_YEARS.map(y=>[`scalp-gate/settle-study/events-${y}.jsonl`,`events-${y}.jsonl`])]));
