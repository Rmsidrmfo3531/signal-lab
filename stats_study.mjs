// 미결제약정·청산·롱숏 비율이 다음 며칠의 가격을 말해 주는지 보기 위한 자료 (Sung 2026-12-23 21:24 "다른 대안을 꺼내봐야지").
// Research only: Gate.io's public statistics (futures/usdt/contract_stats), no keys, no account reads, no orders, no setting.
//
// Everything tried so far was worked out from prices, volume and funding. These say who holds what: open interest, how much was liquidated on
// either side, and how many accounts and how much of the large ones are long against short. The venue gives 2,000 rows at most: a day each
// since 2023-10, four hours each for the last eleven months. Coins that are listed now only; a delisted one has no statistics any more.
//
// A child process of the server (once_study.mjs, scripts/stats-study.mjs). Off: STATS_STUDY=off.
import fs from 'node:fs';
import path from 'node:path';
import {save,read} from './once_study.mjs';

export const STATS_STUDY_VERSION=1,STATS_HOST='https://api.gateio.ws/api/v4/futures/usdt/',STATS_ROWS=2000;
export const STATS_STEPS=Object.freeze({'1d':86400,'4h':14400});
/** One row: steps since the first one, then these. users: accounts with a position, funding in millionths. */
export const STATS_COLUMNS=Object.freeze(['step','oiUSD','longLiqUSD','shortLiqUSD','lsrAccount','lsrTaker','topAccount','topSize','users','mark','fundingE6']);
const n=(v,d=4)=>{const x=Number(v);return v===null||v===undefined||v===''||!Number.isFinite(x)?null:Number(x.toPrecision(d))},whole=v=>{const x=n(v,4);return x===null?null:Math.round(x)};
/** The venue's rows as rows of STATS_COLUMNS: {t0, rows}; one that is not on the step is left out. */
export function statsRows(list,step){
 const seen=new Map();for(const r of list){const t=Number(r?.time);if(t>0&&t%step===0)seen.set(t,r)}
 const times=[...seen.keys()].sort((a,b)=>a-b),t0=times[0]??null;
 return {t0,rows:times.map(t=>{const r=seen.get(t),users=Number(r.long_users)+Number(r.short_users);return [(t-t0)/step,whole(r.open_interest_usd),whole(r.long_liq_usd),whole(r.short_liq_usd),n(r.lsr_account),n(r.lsr_taker),n(r.top_lsr_account),n(r.top_lsr_size),Number.isFinite(users)?users:null,n(r.mark_price,6),r.last_funding_rate==null?null:Math.round(Number(r.last_funding_rate)*1e6)]})};
}
const failure=code=>Object.assign(Error(code),{code});
/** GET one public list, at most one request in gapMs; trouble is tried twice more, a coin the venue does not know is not. */
export function statsGetter({fetcher=globalThis.fetch,gapMs=350,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 let next=0;const stats={requests:0,failures:0};
 const get=async pathname=>{
  for(let i=0;;i++)try{
   const wait=next-now();next=Math.max(next,now())+gapMs;if(wait>0)await sleep(wait);
   stats.requests++;const r=await fetcher(STATS_HOST+pathname,{method:'GET',redirect:'error',signal:AbortSignal.timeout(20_000),headers:{Accept:'application/json'}});
   if(!r.ok){await r.body?.cancel?.();if(r.status===429)next=now()+30_000;throw failure('HTTP_'+r.status)}
   const list=await r.json();if(!Array.isArray(list))throw failure('STATS_SCHEMA');return list;
  }catch(e){stats.failures++;if(i>=2||/^HTTP_4(?!29)/.test(e?.code??''))throw e;await sleep((i+1)*1500)}
 };
 get.stats=stats;return get;
}
export const STATS_OUTPUTS=Object.freeze(Object.fromEntries(['info.json','daily.jsonl','4h-0.jsonl','4h-1.jsonl','4h-2.jsonl','4h-3.jsonl'].map(f=>['scalp-gate/stats-study/'+f,f])));
/** How large a coin was this year: the middle one of its daily open interests. */
const sizeOf=(x,from)=>{const v=x.rows.filter(r=>x.t0+r[0]*86400>=from&&r[1]!==null).map(r=>r[1]).sort((a,b)=>a-b);return v.length?v[v.length>>1]:0};
/** A day each for every listed coin, then four hours each for the `large` coins with the most open interest this year. */
export async function runStatsStudy({dir,get=statsGetter(),large=300,onProgress=()=>{},now=Date.now}){
 const store=path.join(dir,'coins-v'+STATS_STUDY_VERSION);fs.mkdirSync(store,{recursive:true});
 const coins=(await get('contracts')).filter(c=>/^[A-Z0-9]{1,30}_USDT$/.test(c?.name)&&c.type!=='inverse').map(c=>({contract:c.name,created:Number(c.create_time)||null})).sort((a,b)=>a.contract<b.contract?-1:1);
 if(coins.length<100)throw Error('CONTRACTS_FEW '+coins.length);
 let done=0,rows=0;const missing=[],total=coins.length+Math.min(large,coins.length);
 const one=async(c,name)=>{
  const file=path.join(store,`${c.contract}-${name}.json`);
  if(!fs.existsSync(file)){
   let out;try{out=statsRows(await get(`contract_stats?contract=${c.contract}&interval=${name}&limit=${STATS_ROWS}`),STATS_STEPS[name])}
   catch(e){if(!/^(HTTP_4\d\d|STATS_SCHEMA)$/.test(e?.code??''))throw e;out={t0:null,rows:[],error:e.code}}
   save(file,JSON.stringify({contract:c.contract,created:c.created,...out}));
  }
  onProgress({done:++done,total,contract:c.contract,...get.stats});
  const x=read(file)??{rows:[]};if(!x.rows.length)missing.push([c.contract,name,x.error??'EMPTY']);rows+=x.rows.length;return x;
 };
 const year=Date.UTC(new Date(now()).getUTCFullYear(),0,1)/1000,daily=[],four=[[],[],[],[]];
 for(const c of coins){const x=await one(c,'1d');c.size=sizeOf(x,year);if(x.rows.length)daily.push(JSON.stringify(x))}
 if(missing.length>coins.length/2){fs.rmSync(store,{recursive:true,force:true});throw Error(`STATS_MISSING ${missing.length} ${missing[0][2]}`)}
 // In four files: the report repository takes 50 MB each.
 let i=0;for(const c of [...coins].sort((a,b)=>b.size-a.size).slice(0,large)){const x=await one(c,'4h');if(x.rows.length)four[i++%4].push(JSON.stringify(x))}
 save(path.join(dir,'daily.jsonl'),daily.join('\n')+'\n');four.forEach((l,q)=>save(path.join(dir,`4h-${q}.jsonl`),l.join('\n')+'\n'));
 save(path.join(dir,'info.json'),JSON.stringify({version:STATS_STUDY_VERSION,generatedAt:now(),columns:STATS_COLUMNS,steps:STATS_STEPS,coins:coins.length,rows,missing}));
 return {ok:true,coins:coins.length,rows,missing:missing.length,finishedAt:now()};
}
