// 큰 거래소에 새로 상장된 코인의 다음 며칠을 보기 위한 자료 (Sung 2026-12-23 21:24 "그럼 단타 후보는 계속 꺼놔? 다른 대안을 꺼내봐야지").
// Research only: public market data of Upbit, Bithumb, Binance, Coinbase, OKX and Bybit. No keys, no account reads, no orders, no setting.
//
// A coin that already trades on Gate.io runs up when a large exchange says it will list it, and is said to give most of that back within two
// weeks. A rule that waits until the new market trades does not need the notice: the first hour with a trade in it is known to everyone the
// moment it happens. This writes down for each market that hour, the four days from it on and, where the venue says so, the last trade of a
// market that is gone. What it is worth is judged from the files this writes, not here.
//
// A child process of the server (once_study.mjs, scripts/listing-study.mjs). Off: LISTING_STUDY=off.
import fs from 'node:fs';
import path from 'node:path';
import {save} from './once_study.mjs';

const H=3600,D=86400;
export const LISTING_STUDY_VERSION=1,LISTING_HOURS=96;
/** Markets older than this are written down without their hours: the prices they would be held against begin in 2021. */
export const LISTING_SINCE=Date.UTC(2020,11,1)/1000;
/** hours: since t0 (the first hour with a trade, in seconds), then the prices and the turnover in the quote currency. */
export const LISTING_COLUMNS=Object.freeze(['hour','open','high','low','close','quoteVolume']);
export const LISTING_VENUES=Object.freeze(['upbit','bithumb','binance-spot','binance-futures','coinbase','others']);
export const LISTING_OUTPUTS=Object.freeze(Object.fromEntries(['info.json','krw-btc.json',...LISTING_VENUES.map(v=>v+'.jsonl')].map(f=>['scalp-gate/listing-study/'+f,f])));
const HOSTS=Object.freeze({upbit:['https://api.upbit.com/v1/',150],bithumb:['https://api.bithumb.com/v1/',150],spot:['https://data-api.binance.vision/api/v3/',200],futures:['https://fapi.binance.com/fapi/v1/',250],
 archive:['https://s3-ap-northeast-1.amazonaws.com/data.binance.vision',300],coinbase:['https://api.exchange.coinbase.com/',200],okx:['https://www.okx.com/api/v5/',500],bybit:['https://api.bybit.com/v5/',500]});
const failure=code=>Object.assign(Error(code),{code}),refused=e=>/^HTTP_(401|403|404|451)$/.test(e?.code??''),n=v=>{const x=Number(v);return v===null||v===undefined||v===''||!Number.isFinite(x)?null:Number(x.toPrecision(7))};

/** GET on one public host, a request every gapMs at most; trouble is tried twice more, what the venue refuses is not. */
export function pacedGet([base,gapMs],{fetcher=globalThis.fetch,now=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms)),text=false}={}){
 let next=0;const stats={requests:0,failures:0};
 const get=async p=>{
  for(let i=0;;i++)try{
   const wait=next-now();next=Math.max(next,now())+gapMs;if(wait>0)await sleep(wait);
   stats.requests++;const r=await fetcher(base+p,{method:'GET',redirect:'error',signal:AbortSignal.timeout(30_000),headers:{Accept:text?'application/xml':'application/json','User-Agent':'SignalLab/1.0'}});
   // Told to slow down: a whole minute, as the server's own reads share this address.
   if(!r.ok){await r.body?.cancel?.();if(r.status===429||r.status===418)next=now()+60_000;throw failure('HTTP_'+r.status)}
   return text?await r.text():await r.json();
  }catch(e){stats.failures++;if(i>=2||/^HTTP_4(?!29|18)/.test(e?.code??''))throw e;await sleep((i+1)*1500)}
 };
 get.stats=stats;return get;
}
const market=(t0,rows,extra={})=>t0<=LISTING_SINCE?{t0,old:true,hours:[],...extra}:{t0,hours:rows.filter(r=>r[0]>=t0&&r[0]<t0+LISTING_HOURS*H).sort((a,b)=>a[0]-b[0]).map(r=>[(r[0]-t0)/H,...r.slice(1).map(n)]),...extra};

/** Upbit and Bithumb answer alike and only backwards from a time: the first month, its first day, that day's first hour. kst: a time without
 * a zone is Korean there. */
export async function krwListing(get,name,{kst=false}={}){
 const at=r=>Date.parse(r.candle_date_time_utc+'Z')/1000,first=l=>l.reduce((m,r)=>Math.min(m,at(r)),Infinity);
 const ask=async(unit,until)=>{
  const to=until===undefined?'':'&to='+encodeURIComponent(kst?new Date((until+9*H)*1000).toISOString().slice(0,19):new Date(until*1000).toISOString().slice(0,19)+'Z');
  const l=await get(`candles/${unit}?market=${name}&count=200${to}`);if(!Array.isArray(l))throw failure('CANDLES_SCHEMA');return l;
 };
 const month=first(await ask('months'));if(!Number.isFinite(month))return null;
 if(month+31*D<=LISTING_SINCE)return market(month,[]);
 const day=first(await ask('days',month+33*D));if(!Number.isFinite(day))return null;
 if(day<=LISTING_SINCE)return market(day,[]);
 const rows=(await ask('minutes/60',day+5*D)).map(r=>[at(r),r.opening_price,r.high_price,r.low_price,r.trade_price,r.candle_acc_trade_price]);
 return rows.length?market(Math.min(...rows.map(r=>r[0])),rows):null;
}
/** Binance gives the first hours when asked from a time on. gone: also the minute of the last trade. */
export async function binanceListing(get,symbol,{gone=false}={}){
 const rows=(await get(`klines?symbol=${symbol}&interval=1h&startTime=${LISTING_SINCE*1000}&limit=${LISTING_HOURS}`)).map(k=>[k[0]/1000,k[1],k[2],k[3],k[4],k[7]]);
 if(!rows.length)return null;
 const last=gone?(await get(`klines?symbol=${symbol}&interval=1m&limit=1`)).at(-1)?.[0]/1000:NaN;
 return market(rows[0][0],rows,Number.isFinite(last)?{end:last}:{});
}
/** Coinbase answers for 300 candles at a time: through the years a window each until there is one with a trade in it. */
export async function coinbaseListing(get,id,now){
 const ask=(step,from,to)=>get(`products/${id}/candles?granularity=${step}&start=${new Date(from*1000).toISOString()}&end=${new Date(to*1000).toISOString()}`);
 for(let from=LISTING_SINCE;from<now;from+=299*D){
  const days=await ask(D,from,from+298*D);if(!Array.isArray(days))throw failure('CANDLES_SCHEMA');if(!days.length)continue;
  const day=Math.min(...days.map(r=>r[0]));if(day<=LISTING_SINCE)return market(day,[]);
  const rows=(await ask(H,day,day+5*D)).map(r=>[r[0],r[3],r[2],r[1],r[4],r[4]*r[5]]);
  return rows.length?market(Math.min(...rows.map(r=>r[0])),rows):null;
 }
 return null;
}
/** What a venue lists: [{market, base, quote, ...}]. */
const LISTS={
 async upbit({upbit}){return (await upbit('market/all')).map(x=>x.market).filter(m=>/^(KRW|BTC|USDT)-[A-Z0-9]+$/.test(m)).map(m=>({market:m,quote:m.split('-')[0],base:m.split('-')[1]}))},
 async bithumb({bithumb}){return (await bithumb('market/all')).map(x=>x.market).filter(m=>/^KRW-[A-Z0-9]+$/.test(m)).map(m=>({market:m,quote:'KRW',base:m.slice(4)}))},
 // One market a coin: the dollar one where there is one. Those that are gone stay in the list (BREAK).
 async 'binance-spot'({spot}){
  const best=new Map(),order=['USDT','FDUSD','USDC','BUSD','BTC'];
  for(const x of (await spot('exchangeInfo?showPermissionSets=false')).symbols){const q=order.indexOf(x.quoteAsset);if(q<0||!/^[A-Z0-9]+$/.test(x.symbol))continue;const o=best.get(x.baseAsset);if(!o||q<o.q)best.set(x.baseAsset,{q,market:x.symbol,base:x.baseAsset,quote:x.quoteAsset,state:x.status})}
  return [...best.values()].map(({q,...x})=>x);
 },
 // The perpetuals that are gone are missing from the venue's list and still have a folder in its public archive.
 async 'binance-futures'({futures,archive}){
  const out=new Map();for(const x of (await futures('exchangeInfo')).symbols)if(x.contractType==='PERPETUAL'&&x.quoteAsset==='USDT')out.set(x.symbol,{market:x.symbol,base:x.baseAsset,quote:'USDT',state:x.status,onboard:Number(x.onboardDate)/1000||null});
  let note=null;
  try{for(let marker='';;){
   const xml=await archive(`?delimiter=/&prefix=data/futures/um/monthly/klines/${marker&&'&marker='+encodeURIComponent(marker)}`),names=[...xml.matchAll(/<Prefix>data\/futures\/um\/monthly\/klines\/([^<\/]+)\/<\/Prefix>/g)].map(m=>m[1]);
   for(const s of names)if(/^[A-Z0-9]+USDT$/.test(s)&&!out.has(s))out.set(s,{market:s,base:s.slice(0,-4),quote:'USDT',state:'GONE'});
   if(!/<IsTruncated>true</.test(xml)||!names.length)break;marker=`data/futures/um/monthly/klines/${names.at(-1)}/`;
  }}catch(e){if(!refused(e))throw e;note='ARCHIVE_'+e.code}
  return Object.assign([...out.values()],{note});
 },
 async coinbase({coinbase}){return (await coinbase('products')).filter(x=>x.quote_currency==='USD'&&/^[A-Z0-9]+-USD$/.test(x.id)).map(x=>({market:x.id,base:x.base_currency,quote:'USD',state:x.status}))},
};
const READ={
 upbit:(g,x)=>krwListing(g.upbit,x.market),bithumb:(g,x)=>krwListing(g.bithumb,x.market,{kst:true}),
 'binance-spot':(g,x)=>binanceListing(g.spot,x.market,{gone:x.state!=='TRADING'}),'binance-futures':(g,x)=>binanceListing(g.futures,x.market,{gone:x.state!=='TRADING'}),coinbase:(g,x,now)=>coinbaseListing(g.coinbase,x.market,now),
};
/** OKX and Bybit say when each market began, those that are there now. */
async function others({okx,bybit}){
 const out=[],errors={},some=async(name,f)=>{try{await f()}catch(e){errors[name]=String(e?.code||e?.message).slice(0,60)}};
 for(const type of ['SPOT','SWAP'])await some('okx-'+type.toLowerCase(),async()=>{for(const x of (await okx('public/instruments?instType='+type)).data){const [base,quote]=x.instId.split('-');if(quote==='USDT'&&Number(x.listTime)>0)out.push({ex:'okx-'+type.toLowerCase(),market:x.instId,base,quote,t0:Math.floor(Number(x.listTime)/1000)})}});
 await some('bybit-linear',async()=>{for(let cursor='';;){const {list=[],nextPageCursor=''}=(await bybit(`market/instruments-info?category=linear&limit=1000${cursor&&'&cursor='+encodeURIComponent(cursor)}`)).result??{};
  for(const x of list)if(x.quoteCoin==='USDT'&&x.contractType==='LinearPerpetual'&&Number(x.launchTime)>0)out.push({ex:'bybit-linear',market:x.symbol,base:x.baseCoin,quote:'USDT',t0:Math.floor(Number(x.launchTime)/1000)});if(!nextPageCursor||nextPageCursor===cursor||!list.length)break;cursor=nextPageCursor}});
 return {out,errors};
}
/** Bitcoin in won, the close of each hour since LISTING_SINCE: what a Korean price is held against. */
export async function krwBtc(get,now){
 const seen=new Map();let end=0,start=Infinity;
 for(let until=Math.floor(now/H)*H;until>LISTING_SINCE;){
  const l=await get(`candles/minutes/60?market=KRW-BTC&count=200&to=${encodeURIComponent(new Date(until*1000).toISOString().slice(0,19)+'Z')}`);if(!Array.isArray(l)||!l.length)break;
  const at=l.map(r=>Date.parse(r.candle_date_time_utc+'Z')/1000);l.forEach((r,i)=>seen.set(at[i],n(r.trade_price)));const first=Math.min(...at);end=Math.max(end,...at);start=Math.min(start,first);if(!(first<until))break;until=first;
 }
 const t0=Math.max(LISTING_SINCE,start);return {t0:seen.size?t0:null,step:H,close:seen.size?Array.from({length:(end-t0)/H+1},(_,i)=>seen.get(t0+i*H)??null):[]};
}
export function listingGetters(o={}){return Object.fromEntries(Object.entries(HOSTS).map(([k,h])=>[k,pacedGet(h,{...o,text:k==='archive'})]))}
export async function runListingStudy({dir,get=listingGetters(),onProgress=()=>{},now=()=>Date.now()/1000}){
 fs.mkdirSync(dir,{recursive:true});const info={version:LISTING_STUDY_VERSION,since:LISTING_SINCE,hours:LISTING_HOURS,columns:LISTING_COLUMNS,venues:{}},requests=()=>Object.values(get).reduce((s,g)=>s+(g.stats?.requests??0),0);
 const write=(venue,rows)=>save(path.join(dir,venue+'.jsonl'),[JSON.stringify({venue,...info.venues[venue]}),...rows.map(r=>JSON.stringify(r))].join('\n')+'\n');
 for(const venue of LISTING_VENUES.filter(v=>READ[v])){
  // A line for each market as it is known: a study that is stopped goes on after the last whole one.
  const part=path.join(dir,`part-v${LISTING_STUDY_VERSION}-${venue}.jsonl`),have=new Map();
  if(fs.existsSync(part))for(const line of fs.readFileSync(part,'utf8').split('\n'))try{const x=JSON.parse(line);have.set(x.market,x)}catch{}
  let list;try{list=await LISTS[venue](get)}catch(e){if(!refused(e))throw e;info.venues[venue]={markets:0,error:e.code};write(venue,[]);continue}
  fs.writeFileSync(part,[...have.values()].map(x=>JSON.stringify(x)+'\n').join(''));let done=0;
  for(const x of list){
   if(!have.has(x.market)){
    let r;try{r=await READ[venue](get,x,now())??{t0:null,error:'EMPTY'}}catch(e){if(!/^(HTTP_4\d\d|CANDLES_SCHEMA)$/.test(e?.code??'')||/^HTTP_4(29|18)$/.test(e.code))throw e;r={t0:null,error:e.code}}
    const row={...x,...r};have.set(x.market,row);fs.appendFileSync(part,JSON.stringify(row)+'\n');
   }
   onProgress({venue,done:++done,total:list.length,requests:requests()});
  }
  const rows=list.map(x=>have.get(x.market)),bad=rows.filter(r=>r.t0===null);
  // Most of them unread: a venue that does not answer this server is noted, anything else is tried again later, from the start.
  if(list.length>=20&&bad.length>list.length/2){
   fs.rmSync(part,{force:true});if(!bad.every(r=>refused({code:r.error})))throw Error(`LISTING_MISSING ${venue} ${bad.length} ${bad[0].error}`);
   info.venues[venue]={markets:0,error:bad[0].error};write(venue,[]);continue;
  }
  info.venues[venue]={markets:rows.length,recent:rows.filter(r=>r.t0>LISTING_SINCE).length,missing:bad.length,...(list.note?{note:list.note}:{})};write(venue,rows);
 }
 const rest=await others(get);info.venues.others={markets:rest.out.length,errors:rest.errors};write('others',rest.out);
 let won={t0:null,step:H,close:[]};if(!info.venues.upbit.error)won=await krwBtc(get.upbit,now());save(path.join(dir,'krw-btc.json'),JSON.stringify(won));
 const known=LISTING_VENUES.reduce((s,v)=>s+(info.venues[v].markets??0),0);if(!known)throw Error('LISTING_NOTHING');
 save(path.join(dir,'info.json'),JSON.stringify({...info,generatedAt:now()*1000,requests:requests()}));for(const v of LISTING_VENUES)fs.rmSync(path.join(dir,`part-v${LISTING_STUDY_VERSION}-${v}.jsonl`),{force:true});
 return {ok:true,markets:known,venues:Object.fromEntries(Object.entries(info.venues).map(([k,v])=>[k,v.error??v.recent??v.markets])),btcHours:won.close.length,finishedAt:now()*1000};
}
