// BTC/ETH study data (user 2026-12-19 "비트코인과 이더리움도 매매를 하고 싶은데 단타가 아니더라도"): public Binance USDT-M
// archive candles and funding rates from data.binance.vision (monthly files, daily files for the current month). Research only:
// no keys, no account, no orders. The server's live API (fapi.binance.com) is not used, so nothing here shares its weight budget.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const ARCHIVE_BASE='https://data.binance.vision/data/futures/um';
const DAY=86_400_000;

/** The one file inside a .zip (stored or deflated), from its central directory. */
export function unzipFirst(buf){
 let eocd=-1;
 for(let i=buf.length-22;i>=Math.max(0,buf.length-65557);i--)if(buf.readUInt32LE(i)===0x06054b50){eocd=i;break}
 if(eocd<0)throw Error('ZIP_NO_EOCD');
 const cd=buf.readUInt32LE(eocd+16);
 if(buf.readUInt32LE(cd)!==0x02014b50)throw Error('ZIP_BAD_CD');
 const method=buf.readUInt16LE(cd+10),size=buf.readUInt32LE(cd+20),local=buf.readUInt32LE(cd+42);
 if(buf.readUInt32LE(local)!==0x04034b50)throw Error('ZIP_BAD_LOCAL');
 const start=local+30+buf.readUInt16LE(local+26)+buf.readUInt16LE(local+28),data=buf.subarray(start,start+size);
 if(method===0)return data;
 if(method===8)return zlib.inflateRawSync(data);
 throw Error('ZIP_METHOD_'+method);
}

/** Kline CSV (with or without the header line) into rows [t, o, h, l, c, v, closeTime, quoteVolume]. */
export function parseKlineCsv(text){
 const out=[];
 for(const line of String(text).split('\n')){
  const f=line.trim().split(',');if(f.length<8)continue;
  const t=Number(f[0]);if(!Number.isFinite(t))continue;
  const row=[t,+f[1],+f[2],+f[3],+f[4],+f[5],Number(f[6]),+f[7]];
  if(row.slice(1,5).every(v=>Number.isFinite(v)&&v>0))out.push(row);
 }
 return out;
}
/** Funding CSV into [calcTime, rate]. */
export function parseFundingCsv(text){
 const out=[];
 for(const line of String(text).split('\n')){
  const f=line.trim().split(',');if(f.length<3)continue;
  const t=Number(f[0]),r=Number(f[2]);if(Number.isFinite(t)&&Number.isFinite(r))out.push([t,r]);
 }
 return out;
}
export const monthsBetween=(fromYm,toYm)=>{const out=[];let [y,m]=fromYm.split('-').map(Number);const [ty,tm]=toYm.split('-').map(Number);
 while(y<ty||(y===ty&&m<=tm)){out.push(`${y}-${String(m).padStart(2,'0')}`);m++;if(m>12){m=1;y++}}return out};

async function fetchZip(url,fetchFn,cacheDir){
 const file=cacheDir?path.join(cacheDir,url.replace(/[^A-Za-z0-9.-]/g,'_')):null;
 if(file&&fs.existsSync(file))return unzipFirst(fs.readFileSync(file)).toString('utf8');
 for(let attempt=1;;attempt++){
  let res=null;
  try{res=await fetchFn(url)}catch{res=null}
  if(res&&res.status===404)return null;
  if(res&&res.ok){const buf=Buffer.from(await res.arrayBuffer());if(file){fs.mkdirSync(cacheDir,{recursive:true});fs.writeFileSync(file,buf)}return unzipFirst(buf).toString('utf8')}
  if(attempt>=4)throw Error('ARCHIVE_READ_FAILED '+url+' '+(res?.status??'NET'));
  await new Promise(r=>setTimeout(r,2000*attempt));
 }
}

/** Every row of one symbol / interval from monthly files fromYm..lastFullYm, then daily files up to (not including) endDayUtc. */
export async function loadKlines(symbol,interval,{fromYm,lastFullYm,dailyFrom=null,endDayUtc=null,fetchFn=globalThis.fetch,cacheDir=null}){
 const rows=[];
 for(const ym of monthsBetween(fromYm,lastFullYm)){
  const txt=await fetchZip(`${ARCHIVE_BASE}/monthly/klines/${symbol}/${interval}/${symbol}-${interval}-${ym}.zip`,fetchFn,cacheDir);
  if(txt)rows.push(...parseKlineCsv(txt));
 }
 if(dailyFrom&&endDayUtc)for(let t=Date.parse(dailyFrom+'T00:00:00Z');t<Date.parse(endDayUtc+'T00:00:00Z');t+=DAY){
  const d=new Date(t).toISOString().slice(0,10);
  const txt=await fetchZip(`${ARCHIVE_BASE}/daily/klines/${symbol}/${interval}/${symbol}-${interval}-${d}.zip`,fetchFn,cacheDir);
  if(txt)rows.push(...parseKlineCsv(txt));
 }
 rows.sort((a,b)=>a[0]-b[0]);
 const out=[];let last=-Infinity;for(const r of rows)if(r[0]>last){out.push(r);last=r[0]}
 return out;
}
export async function loadFunding(symbol,{fromYm,lastFullYm,fetchFn=globalThis.fetch,cacheDir=null}){
 const out=[];
 for(const ym of monthsBetween(fromYm,lastFullYm)){
  const txt=await fetchZip(`${ARCHIVE_BASE}/monthly/fundingRate/${symbol}/${symbol}-fundingRate-${ym}.zip`,fetchFn,cacheDir);
  if(txt)out.push(...parseFundingCsv(txt));
 }
 return out.sort((a,b)=>a[0]-b[0]);
}

/** A get() with the shape long_study readRows expects ('/fapi/v1/klines?symbol=..&interval=..&startTime=..&endTime=..&limit=..'),
 * served from loaded rows: store[symbol][interval] = rows. Unknown symbols answer an empty page. */
export function archiveGet(store){
 const get=async p=>{
  get.stats.requests++;
  const q=new URLSearchParams(String(p).split('?')[1]||'');
  const rows=store?.[q.get('symbol')]?.[q.get('interval')]||[];
  const a=Number(q.get('startTime')),b=Number(q.get('endTime')),limit=Number(q.get('limit'))||1000;
  let lo=0,hi=rows.length;while(lo<hi){const m=(lo+hi)>>1;if(rows[m][0]<a)lo=m+1;else hi=m}
  const out=[];
  for(let i=lo;i<rows.length&&rows[i][0]<=b&&out.length<limit;i++){const r=rows[i];out.push([r[0],String(r[1]),String(r[2]),String(r[3]),String(r[4]),String(r[5]),r[6],String(r[7])])}
  return out;
 };
 get.stats={requests:0,failed:0,waits429:0,weightPauses:0};
 return get;
}
