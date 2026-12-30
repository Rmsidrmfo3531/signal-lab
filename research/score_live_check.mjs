// 점수 단타 · Binance 실시간 값과 보관 값 대조. The model was taught with the archive (data.binance.vision, daily "metrics" files); the server reads
// /futures/data/* as it happens. Are they the same figures of the same moment? The paper ledger keeps what it read of the newest quarter of an hour (`seen`,
// in the hourly report under gateScore.paper.seen); this holds each against the archive's row of that time and of the rows five and ten minutes around it. If
// another row fits better than the one at 0, the times mean something else than the study took them to.
//
//   node research/score_live_check.mjs 2026-12-28 <report.json> [<report.json> ...]
//
// Give it that day's hourly reports: one holds about half a day. Public files only, no key. The archive of a day is out one or two days later.
import fs from 'node:fs';
import {inflateRawSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';

const BASE='https://s3-ap-northeast-1.amazonaws.com/data.binance.vision/data/futures/um/daily/metrics',MIN=60_000;
export const SCORE_FIELDS=Object.freeze([['미결제약정','sum_open_interest'],['미결제약정 금액','sum_open_interest_value'],['큰손 계정 비율','count_toptrader_long_short_ratio'],['큰손 포지션 비율','sum_toptrader_long_short_ratio'],['전체 계정 비율','count_long_short_ratio']]);
/** Per cent within which a figure is the archive's. Binance answers live with the share of accounts rounded to four places and works the ratio out of that, so its
 * two account ratios are up to 0.04 % off a ratio kept in full (2,291 readings of 2026-12-27 to 29: at most 0.036 %). */
export const SCORE_SAME=Object.freeze({sum_open_interest:.01,sum_open_interest_value:.01,count_toptrader_long_short_ratio:.04,sum_toptrader_long_short_ratio:.01,count_long_short_ratio:.04});
/** The one file of a small zip. */
export function unzipOne(b){
 const end=b.lastIndexOf(Buffer.from([0x50,0x4b,5,6]));if(end<0)throw Error('ZIP_INVALID');
 const c=b.readUInt32LE(end+16),size=b.readUInt32LE(c+20),at=b.readUInt32LE(c+42),from=at+30+b.readUInt16LE(at+26)+b.readUInt16LE(at+28),raw=b.subarray(from,from+size);
 return b.readUInt16LE(c+10)===8?inflateRawSync(raw):raw;
}
/** CSV of a day -> Map(time ms -> the five figures). */
export function archiveRows(csv){
 const [head,...lines]=csv.trim().split(/\r?\n/).map(l=>l.split(',')),at=SCORE_FIELDS.map(([,k])=>head.indexOf(k));if(head[0]!=='create_time'||at.includes(-1))throw Error('ARCHIVE_SCHEMA');
 // Some rows are stamped some seconds late: they belong to the five minutes they are in.
 return new Map(lines.map(l=>[Math.floor(Date.parse(l[0].replace(' ','T')+'Z')/(5*MIN))*5*MIN,at.map(i=>l[i]===''?NaN:Number(l[i]))]));
}
/** The rows of several reports, each coin and quarter once; one without gaps before one with. */
export function mergeSeen(lists){const m=new Map();for(const x of lists.flat()){const k=x[0]+'|'+x[1],y=m.get(k);if(!y||(y.includes(null)&&!x.includes(null)))m.set(k,x)}return [...m.values()]}
/** seen: [name, slot, readAt, oi, usd, topAccounts, topPositions, accounts]; archive(name, day): Map or null. -> per field and offset {n, same, median}. */
export function compareSeen(seen,archive,offsets=[-10,-5,0,5,10]){
 const out=SCORE_FIELDS.map(([label])=>({label,offsets:offsets.map(minutes=>({minutes,off:[]}))}));let rows=0,missing=0,empty=0;
 for(const [name,slot,,...live] of seen){
  const hit=t=>archive(name,new Date(t).toISOString().slice(0,10))?.get(t);if(!hit(slot)){missing++;continue}rows++;if(live.some(v=>v===null))empty++;
  live.forEach((v,i)=>out[i].offsets.forEach(o=>{const a=hit(slot+o.minutes*MIN)?.[i];if(v!==null&&Number.isFinite(a)&&a!==0)o.off.push(Math.abs(v/a-1)*100)}));
 }
 return {rows,missing,empty,fields:out.map((f,i)=>({label:f.label,offsets:f.offsets.map(({minutes,off})=>{off.sort((a,b)=>a-b);return {minutes,n:off.length,same:off.filter(x=>x<=SCORE_SAME[SCORE_FIELDS[i][1]]).length,median:off.length?off[off.length>>1]:null,worst:off.at(-1)??null}})}))};
}
/** The same: at 0 minutes nearly every figure is the archive's, and no other time fits as well. */
export const seenVerdict=r=>r.rows<50?'자료 부족 (50건 미만)':r.fields.every(f=>{const z=f.offsets.find(o=>o.minutes===0);return z.n>=.9*r.rows&&z.same>=.98*z.n&&f.offsets.every(o=>o===z||!o.n||o.same/o.n<z.same/z.n)})?'같음':'다름: 표를 볼 것';

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [day,...files]=process.argv.slice(2);if(!/^\d{4}-\d\d-\d\d$/.test(day??'')||!files.length)throw Error('node research/score_live_check.mjs YYYY-MM-DD <report.json> ...');
 const seen=mergeSeen(files.map(f=>{const r=JSON.parse(fs.readFileSync(f,'utf8'));return (r.gateScore??r).paper?.seen??[]})).filter(x=>new Date(x[1]).toISOString().startsWith(day)),days=new Map();
 const need=new Set(seen.flatMap(([name,slot])=>[-10,0,10].map(m=>name+'|'+new Date(slot+m*MIN).toISOString().slice(0,10))));
 for(const k of need){const [name,d]=k.split('|');if(!/^[A-Z0-9]+$/.test(name))continue;
  try{const x=await fetch(`${BASE}/${name}/${name}-metrics-${d}.zip`,{signal:AbortSignal.timeout(20_000)});if(x.ok)days.set(k,archiveRows(unzipOne(Buffer.from(await x.arrayBuffer())).toString()))}catch(e){console.warn(k,e.message)}}
 const c=compareSeen(seen,(n,d)=>days.get(n+'|'+d)??null);console.log(`읽은 값 ${seen.length}건, 보관 값이 있는 것 ${c.rows}건, 없는 것 ${c.missing}건, 읽을 때 비어 있던 것 ${c.empty}건`);
 for(const f of c.fields)console.log(f.label.padEnd(10),f.offsets.map(o=>`${o.minutes>0?'+':''}${o.minutes}분 ${o.n?(100*o.same/o.n).toFixed(0)+'% 같음, 차이 가운데 '+o.median.toFixed(3)+'%':'없음'}`).join(' | '));
 console.log('판정:',seenVerdict(c));
}
