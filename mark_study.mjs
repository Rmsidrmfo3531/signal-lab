// 지수에서 벗어난 가격이 다시 붙는지 보기 위한 자료 (Sung 2026-12-23 21:24 "그럼 단타 후보는 계속 꺼놔? 다른 대안을 꺼내봐야지").
// Research only: Gate.io's public monthly files, no keys, no account reads, no orders, no setting.
//
// Gate.io's index price is made of the prices of several exchanges. A price that has left the index while the index stands still is a move of
// Gate.io alone. This follows orders that would rest at a distance above and below the index and move with it: what they would have been
// filled at and where the price was afterwards, from ten seconds to an hour. A net at fixed prices (급락 그물) is filled as well when the
// whole market goes; this one is not. The figures are judged from the files this writes, not here.
//
// A child process of the server (once_study.mjs, scripts/mark-study.mjs). Off: MARK_STUDY=off.
import fs from 'node:fs';
import path from 'node:path';
import {Readable} from 'node:stream';
import {createGunzip} from 'node:zlib';
import {archiveUrl} from './gate_archives.mjs';
import {MARK_UNIVERSE} from './mark_study_universe.mjs';
import {save,read} from './once_study.mjs';

export const MARK_STUDY_VERSION=1;
/** How far from the index the orders rest, and when the price after a fill is written down (seconds). */
export const MARK_LEVELS=Object.freeze([.0075,.01,.015,.02,.03,.04,.06,.08]),MARK_AFTER=Object.freeze([10,30,60,120,300,600,1800,3600]);
export const MARK_COLUMNS=Object.freeze(['at','side','level','usual',...MARK_AFTER.map(s=>'r'+s),'backAfter','backAt','worst600','worst3600','index60','index600','gap']);
const HOUR=3600,USUAL=1800,CLOSE=.002,r5=x=>x===null?null:Math.round(x*1e5),TEN=Array.from({length:23},(_,i)=>10**i);

/** [{contract, month: its start, rank}] in order of time. */
export function markItems(lines=MARK_UNIVERSE){
 return lines.flatMap(line=>{const [ym,list]=line.split(':');return list.split(',').filter(Boolean).map(x=>{const [coin,rank]=x.split('.');return {contract:coin+'_USDT',month:Date.UTC(+ym.slice(0,4),+ym.slice(4)-1,1),rank:+rank}})});
}
/** Reads "seconds,index,mark,last" from bytes as they come and calls row(seconds, index, mark, last); a line that is not four numbers is
 * passed over and counted. */
export function markRows(row){
 const v=[0,0,0,0];let f=0,m=0,dec=-1,exp=0,sign=0,digits=0,bad=false;const s={rows:0,passed:0};
 // Divided by a whole power of ten, so that 1.50 and 1.5 are the same number.
 const field=()=>{if(!digits)bad=true;let x=dec>0?m/(TEN[dec]??10**dec):m;if(exp)x=sign<0?x/(TEN[exp]??10**exp):x*10**exp;if(f<4)v[f]=x;f++;m=0;dec=-1;exp=0;sign=0;digits=0};
 const line=()=>{if(f===0&&!digits&&!bad)return;field();if(f===4&&!bad){s.rows++;row(v[0],v[1],v[2],v[3])}else s.passed++;f=0;bad=false};
 return {stats:s,end:line,push(b){
  for(let i=0;i<b.length;i++){
   const c=b[i];
   if(c>=48&&c<=57){if(sign){exp=exp*10+c-48}else{m=m*10+c-48;digits++;if(dec>=0)dec++}}
   else if(c===46)dec=0;else if(c===44)field();else if(c===10)line();else if(c===13)continue;
   else if(c===101||c===69)sign=1;else if(c===45&&sign===1&&!exp)sign=-1;else if(c===43&&sign===1);else bad=true;
  }
 }};
}
/** The orders of one coin through one month. feed(seconds, index, last) in order; done() gives the fills as rows of MARK_COLUMNS: side 1 bought
 * below, −1 sold above; prices and returns in hundred-thousandths, a gain is positive. */
export function markOrders({warm=2*HOUR}={}){
 const n=MARK_LEVELS.length,ready=[new Uint8Array(n),new Uint8Array(n)],open=[Array(n).fill(null),Array(n).fill(null)],out=[],gaps=[0,0,0,0,0];
 let t0=null,pt=null,pi=0,pl=0,usual=0,live=0;
 const finish=(q,k)=>{const o=open[q][k];open[q][k]=null;live--;out.push([Math.round(o.t),o.s,k,r5(o.u),...o.r.map(r5),o.bt,r5(o.br),r5(o.w6),r5(o.w36),r5(o.i1),r5(o.i10),Math.round(o.g*10)/10])};
 const cut=()=>{for(const q of [0,1])for(let k=0;k<n;k++)if(open[q][k])finish(q,k)};
 return {gaps,done(){cut();return out.sort((a,b)=>a[0]-b[0])},feed(t,index,last){
  if(!(index>0)||!(last>0)||!(t>0)||pt!==null&&t<=pt)return;
  const dt=pt===null?0:t-pt;
  if(pt===null||dt>600){cut();ready[0].fill(0);ready[1].fill(0);t0=t;usual=last/index-1;pt=t;pi=index;pl=last;return}
  gaps[dt<=2?0:dt<=6?1:dt<=15?2:dt<=60?3:4]++;
  const traded=last!==pl,anchor=pi*(1+usual),d=last/anchor-1;
  if(live)for(const q of [0,1])for(let k=0;k<n;k++){
   const o=open[q][k];if(!o)continue;const age=t-o.t,now=o.s*(last/o.L-1);
   while(o.j<MARK_AFTER.length&&age>=MARK_AFTER[o.j]){o.r[o.j]=age===MARK_AFTER[o.j]?now:o.s*(pl/o.L-1);o.j++}
   if(age<=600&&now<o.w6)o.w6=now;if(now<o.w36)o.w36=now;
   if(o.i1===null&&age>=60)o.i1=o.s*(index/o.i-1);if(o.i10===null&&age>=600)o.i10=o.s*(index/o.i-1);
   // The way back: an order at the usual distance from the index as it is now, met by a new trade.
   if(o.bt===null&&traded){const back=pi*(1+o.u);if(o.s*(last-back)>=0){o.bt=Math.round(age);o.br=o.s*(back/o.L-1)}}
   if(o.j===MARK_AFTER.length)finish(q,k);
  }
  if(Math.abs(d)<CLOSE)for(let k=0;k<n;k++){if(!open[0][k])ready[0][k]=1;if(!open[1][k])ready[1][k]=1}
  if(traded&&dt<=60&&t-t0>=warm)for(let k=0;k<n&&Math.abs(d)>=MARK_LEVELS[k];k++){
   const q=d<0?0:1,s=d<0?1:-1;if(!ready[q][k]||open[q][k])continue;
   const L=anchor*(1-s*MARK_LEVELS[k]),w=s*(last/L-1);ready[q][k]=0;live++;
   open[q][k]={t,s,L,u:usual,i:index,g:dt,j:0,r:Array(MARK_AFTER.length).fill(null),bt:null,br:null,w6:w,w36:w,i1:null,i10:null};
  }
  const slow=Math.min(USUAL,Math.max(60,t-t0)),x=last/index-1-usual;usual+=Math.max(-.005,Math.min(.005,x))*(1-Math.exp(-Math.min(dt,60)/slow));
  pt=t;pi=index;pl=last;
 }};
}
const failure=code=>Object.assign(Error(code),{code}),GONE=/^ARCHIVE_(HTTP_40[034]|EMPTY)$/;
/** The bytes of one public file, unpacked, piece by piece. */
export async function* archiveBytes(url,{fetcher=globalThis.fetch,timeoutMs=600_000,maxBytes=300*1048576}={}){
 const r=await fetcher(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
 if(!r.ok){await r.body?.cancel?.();throw failure('ARCHIVE_HTTP_'+r.status)}
 if(Number(r.headers?.get?.('content-length'))>maxBytes){await r.body?.cancel?.();throw failure('ARCHIVE_SIZE')}
 const zip=createGunzip(),src=Readable.fromWeb(r.body);src.on('error',e=>zip.destroy(e));src.pipe(zip);
 try{for await(const b of zip)yield b}finally{src.destroy()}
}
/** One coin and month: {contract, month, rank, rows, passed, gaps (samples up to 2, 6, 15, 60 seconds apart and more), head, fills}. */
export async function markMonth(item,{bytes=archiveBytes,...o}={}){
 const book=markOrders(),rows=markRows((t,index,mark,last)=>book.feed(t,index,last));let head='',size=0;
 for await(const b of bytes(archiveUrl(item.contract,'mark_prices',item.month),o)){if(!size)head=Buffer.from(b.subarray(0,160)).toString('latin1');size+=b.length;rows.push(b)}
 rows.end();if(!rows.stats.rows)throw failure('ARCHIVE_EMPTY');
 return {contract:item.contract,month:item.month,rank:item.rank,...rows.stats,size,head,gaps:book.gaps,fills:book.done()};
}
export const MARK_YEARS=Object.freeze([2022,2023,2024,2025,2026]);
export const MARK_OUTPUTS=Object.freeze(Object.fromEntries([['scalp-gate/mark-study/info.json','info.json'],...MARK_YEARS.map(y=>[`scalp-gate/mark-study/fills-${y}.jsonl`,`fills-${y}.jsonl`])]));
export async function runMarkStudy({dir,items=markItems(),workers=2,gapMs=700,onProgress=()=>{},sleep=ms=>new Promise(r=>setTimeout(r,ms)),now=Date.now,...o}){
 const store=path.join(dir,'items-v'+MARK_STUDY_VERSION);fs.mkdirSync(store,{recursive:true});let done=0,next=0,bytes=0;
 const name=x=>path.join(store,x.contract+'-'+new Date(x.month).toISOString().slice(0,7)+'.json');
 const one=async x=>{
  if(!fs.existsSync(name(x))){
   const wait=next-now();next=Math.max(next,now())+gapMs;if(wait>0)await sleep(wait);
   let got;try{got=await markMonth(x,o)}catch(e){if(!GONE.test(e?.code))throw e;got={contract:x.contract,month:x.month,rank:x.rank,missing:e.code}}
   bytes+=got.size??0;save(name(x),JSON.stringify(got));
  }
  onProgress({done:++done,total:items.length,contract:x.contract,month:new Date(x.month).toISOString().slice(0,7),bytes});
  // A year is written as soon as all of it is known: the first ones are worked on while the others are read.
  const y=new Date(x.month).getUTCFullYear();left.set(y,left.get(y)-1);if(!left.get(y))write(y);
 };
 const left=new Map();for(const x of items){const y=new Date(x.month).getUTCFullYear();left.set(y,(left.get(y)??0)+1)}
 const write=y=>save(path.join(dir,`fills-${y}.jsonl`),items.filter(x=>new Date(x.month).getUTCFullYear()===y).map(x=>read(name(x))).filter(g=>g&&!g.missing).map(g=>JSON.stringify(g)).join('\n')+'\n');
 const pass=async(list,fail)=>{let i=0;await Promise.all(Array.from({length:workers},async()=>{while(i<list.length){const x=list[i++];try{await one(x)}catch(e){fail(x,e)}}}))};
 const again=[],failed=[];await pass(items,x=>again.push(x));
 if(again.length){await sleep(60_000);await pass(again,(x,e)=>failed.push([x.contract,x.month,String(e?.code||e?.message).slice(0,60)]))}
 if(failed.length>items.length*.03)throw Error(`MONTHS_NOT_READ ${failed.length} ${failed[0][2]}`);
 const missing=[];let fills=0,sample=null;
 for(const x of items){const g=read(name(x));if(!g)continue;if(g.missing){missing.push([g.contract,g.month,g.missing]);continue}sample??=g.head;fills+=g.fills.length}
 if(missing.length>items.length*.5){fs.rmSync(store,{recursive:true,force:true});for(const y of MARK_YEARS)fs.rmSync(path.join(dir,`fills-${y}.jsonl`),{force:true});throw Error(`MONTHS_MISSING ${missing.length} ${missing[0][2]}`)}
 for(const y of MARK_YEARS)write(y);
 save(path.join(dir,'info.json'),JSON.stringify({version:MARK_STUDY_VERSION,generatedAt:now(),levels:MARK_LEVELS,after:MARK_AFTER,columns:MARK_COLUMNS,items:items.length,fills,missing,failed,sample}));
 return {ok:true,items:items.length,fills,missing:missing.length,failed:failed.length,finishedAt:now()};
}
