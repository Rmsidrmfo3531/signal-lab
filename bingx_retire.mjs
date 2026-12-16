// BingX retirement (user 2026-12-16 "현재 서버에 있는 bingX와 관련된 모든 것들 지워줘 이제 gateio만 쓰려고 해",
// "이제 bingX 자체를 여러 가지 이유로 안쓸거라 1번으로 진행해줘": tidy up first, then delete).
// Runs once at start-up, in the background, and records each step in bingx-retired.json so a restart resumes it:
//  1. BingX TESTNET (fake money): cancel open orders and market-close every position, then check it is flat.
//  2. BingX real account: read-only position check. Nothing is ever ordered there.
//  3. Records: the BingX data files are packed into archive/bingx-<KST stamp>.tar.gz (checked), then deleted.
//     Telegram copy-listener login files (copy.session*) are deleted without being archived.
//  4. Keys: every BINGX_* line is removed from the server .env, only once the real-account read showed no position.
// No key, secret or signature is ever logged or written to the marker.
import fs from 'node:fs';
import path from 'node:path';
import {createHmac} from 'node:crypto';
import {execFile} from 'node:child_process';

export const BINGX_RETIRE_MARKER='bingx-retired.json';
export const BINGX_RETIRE_HOSTS=Object.freeze({LIVE:'https://open-api.bingx.com',TESTNET:'https://open-api-vst.bingx.com'});
const TRIES=6,RETRY_MS=10*60000;

// BingX data files of the removed features (testnet scalp, real scalp, copy, manual, signal executor, crime radar,
// pump alerts, safety/trailing/margin alerts, readiness). Gate files (gate-*, *-gate-live*) never match.
const FILE_PATTERNS=[
 /^scalp-store(-live)?\.json$/,
 /^scalp-(journal|signals)(-live)?(-\d{4}-\d{2}-\d{2})?(\.\d+)?\.jsonl$/,
 /^copy-(store|controls)(-live)?\.json$/,
 /^copy-listener-health\.json$/,
 /^live-orders\.json$/,
 /^manual-trades-live\.json$/,
 /^real-(trailing|margin-alert|safety)\.json$/,
 /^testnet-(budget|history-reset-[\w-]+|pnl-reset-[\w-]+)\.json$/,
 /^(live-)?readiness\.json$/,
 /^crime-radar-state\.json$/,
 /^pump-alerts\.json$/,
 /^halt-all-[\w-]+\.done$/,
];
const SESSION_PATTERN=/^copy\.session/;

export const isBingxFile=name=>FILE_PATTERNS.some(re=>re.test(name));
export function bingxFiles(dir){
 let names=[];try{names=fs.readdirSync(dir,{withFileTypes:true}).filter(d=>d.isFile()).map(d=>d.name)}catch{return []}
 return names.filter(isBingxFile).sort();
}

/** The names of the BINGX_* settings in an .env text (values never read out). */
export function bingxEnvNames(text){
 const out=[];
 for(const line of String(text||'').split(/\r?\n/)){const m=/^\s*(?:export\s+)?(BINGX_[A-Z0-9_]*)\s*=/.exec(line);if(m&&!out.includes(m[1]))out.push(m[1])}
 return out;
}
/** Removes every BINGX_* line from the .env file in place (same file mode, atomic rename). Returns the removed names. */
export function stripBingxEnv(envPath){
 let text;try{text=fs.readFileSync(envPath,'utf8')}catch(e){if(e?.code==='ENOENT')return [];throw e}
 const names=bingxEnvNames(text);if(!names.length)return [];
 const kept=text.split(/(?<=\n)/).filter(line=>!/^\s*(?:export\s+)?BINGX_[A-Z0-9_]*\s*=/.test(line)).join('');
 const mode=fs.statSync(envPath).mode&0o777;
 const tmp=`${envPath}.${process.pid}.${Date.now()}.tmp`;
 try{fs.writeFileSync(tmp,kept,{mode});fs.chmodSync(tmp,mode);fs.renameSync(tmp,envPath)}finally{try{fs.rmSync(tmp,{force:true})}catch{}}
 return names;
}

/** A minimal signed BingX client: only the calls this clean-up needs. */
export function bingxRetireClient({apiKey,secret,mode,fetcher=globalThis.fetch,now=Date.now,timeoutMs=10000}){
 const host=BINGX_RETIRE_HOSTS[mode];if(!host)throw Error('MODE_INVALID');
 const request=async(method,p,params={})=>{
  const signed={...params,recvWindow:5000,timestamp:now()};
  const raw=Object.keys(signed).sort().map(k=>`${k}=${signed[k]}`).join('&');
  const sig=createHmac('sha256',secret).update(raw).digest('hex');
  const res=await fetcher(`${host}${p}?${raw}&signature=${sig}`,{method,redirect:'error',signal:AbortSignal.timeout(timeoutMs),headers:{'X-BX-APIKEY':apiKey,Accept:'application/json'}});
  let body=null;try{body=await res.json()}catch{}
  if(!res.ok)throw Object.assign(Error('HTTP_'+res.status),{code:'HTTP_'+res.status});
  if(body?.code!==0)throw Object.assign(Error('VENUE_ERROR_'+String(body?.code??'UNKNOWN').slice(0,12)),{code:'VENUE_ERROR_'+String(body?.code??'UNKNOWN').slice(0,12)});
  return body.data;
 };
 return {
  mode,
  positions:()=>request('GET','/openApi/swap/v2/user/positions'),
  positionMode:()=>request('GET','/openApi/swap/v1/positionSide/dual'),
  openOrders:()=>request('GET','/openApi/swap/v2/trade/openOrders'),
  cancelOrder:(symbol,orderId)=>request('DELETE','/openApi/swap/v2/trade/order',{symbol,orderId}),
  placeOrder:params=>request('POST','/openApi/swap/v2/trade/order',params),
 };
}

const num=v=>{const n=Number(v);return Number.isFinite(n)?n:null};
const rowsOf=d=>Array.isArray(d)?d:Array.isArray(d?.positions)?d.positions:Array.isArray(d?.orders)?d.orders:null;
/** Open positions of a positions answer: {venueSymbol, direction, size, positionSide}. null when the answer is not a list. */
export function openPositions(data){
 const rows=rowsOf(data);if(!rows)return null;
 const out=[];
 for(const r of rows){
  const amt=num(r?.positionAmt),size=Math.abs(amt??0);if(!(size>0)||!r?.symbol)continue;
  const side=String(r.positionSide||'').trim().toUpperCase();
  const direction=side==='LONG'||side==='SHORT'?side:amt<0?'SHORT':'LONG';
  out.push({venueSymbol:String(r.symbol).slice(0,40),direction,size,positionSide:['LONG','SHORT','BOTH'].includes(side)?side:null});
 }
 return out;
}
const hedgeOf=r=>{const v=r?.dualSidePosition;return v===true||String(v).toLowerCase()==='true'};
const errCode=e=>String(e?.code||e?.message||'FAILED').slice(0,60);

/** TESTNET only: cancel every open order, market-close every position, then read again. */
export async function flattenTestnet(client){
 if(client?.mode!=='TESTNET')throw Error('TESTNET_ONLY');
 const errors=[];
 try{for(const o of rowsOf(await client.openOrders())||[]){try{await client.cancelOrder(o.symbol,String(o.orderId))}catch(e){errors.push(`cancel ${o.symbol}: ${errCode(e)}`)}}}
 catch(e){errors.push('openOrders: '+errCode(e))}
 let hedge=false;try{hedge=hedgeOf(await client.positionMode())}catch(e){errors.push('positionMode: '+errCode(e))}
 const closed=[];
 const before=openPositions(await client.positions());
 if(!before)throw Error('POSITIONS_UNREADABLE');
 for(const p of before){
  const useHedge=hedge||p.positionSide==='LONG'||p.positionSide==='SHORT';
  const params={symbol:p.venueSymbol,side:p.direction==='LONG'?'SELL':'BUY',positionSide:useHedge?p.direction:'BOTH',type:'MARKET',quantity:String(p.size),
   clientOrderId:('ret'+Date.now().toString(36)+Math.random().toString(36).slice(2,6)).slice(0,32)};
  if(!useHedge)params.reduceOnly='true';
  try{await client.placeOrder(params);closed.push({symbol:p.venueSymbol,direction:p.direction,size:p.size})}
  catch(e){errors.push(`close ${p.venueSymbol}: ${errCode(e)}`)}
 }
 const after=openPositions(await client.positions());
 return {flat:Array.isArray(after)&&after.length===0,closed,left:after||[],errors};
}

const kstStamp=t=>new Date(t+9*3600000).toISOString().slice(0,16).replace(/[-:]/g,'').replace('T','-');
const run=(bin,args)=>new Promise((ok,fail)=>execFile(bin,args,{timeout:120000,maxBuffer:16<<20},(e,out)=>e?fail(e):ok(String(out))));
/** Packs the files into dir/archive/bingx-<stamp>.tar.gz, checks the archive lists every file, then deletes them. */
export async function archiveBingxFiles(dir,{now=Date.now(),tar='tar'}={}){
 const files=bingxFiles(dir);
 const sessions=(()=>{try{return fs.readdirSync(dir).filter(n=>SESSION_PATTERN.test(n))}catch{return []}})();
 let archive=null,bytes=0;
 if(files.length){
  const archDir=path.join(dir,'archive');fs.mkdirSync(archDir,{recursive:true,mode:0o700});
  archive=path.join(archDir,`bingx-${kstStamp(now)}.tar.gz`);
  await run(tar,['-czf',archive,'-C',dir,'--',...files]);
  const listed=new Set((await run(tar,['-tzf',archive])).split('\n').map(s=>s.trim()).filter(Boolean));
  const missing=files.filter(f=>!listed.has(f));
  if(missing.length)throw Object.assign(Error('ARCHIVE_INCOMPLETE'),{code:'ARCHIVE_INCOMPLETE'});
  bytes=fs.statSync(archive).size;
  fs.chmodSync(archive,0o600);
 }
 for(const f of files)fs.rmSync(path.join(dir,f),{force:true});
 for(const f of sessions)fs.rmSync(path.join(dir,f),{force:true});
 return {archive:archive?path.relative(dir,archive).split(path.sep).join('/'):null,bytes,files,sessionsDeleted:sessions.length};
}

function readMarker(file){try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return null}}
function writeMarker(file,m){const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(m,null,1),{mode:0o600});fs.renameSync(tmp,file)}

/** Runs (or resumes) the retirement. Returns the marker. Never throws. */
export async function runBingxRetire({dir,envPath,env=process.env,fetcher=globalThis.fetch,now=()=>Date.now(),sleep=ms=>new Promise(r=>setTimeout(r,ms).unref?.()),
 tar='tar',retryMs=RETRY_MS,tries=TRIES,log=()=>{}}={}){
 const file=path.join(dir,BINGX_RETIRE_MARKER);
 const m=readMarker(file)||{version:1,startedAt:now(),testnet:{state:'pending',attempts:0},live:{state:'pending',attempts:0},archive:null,keys:null,doneAt:null};
 if(m.doneAt)return m;
 const save=()=>{try{writeMarker(file,m)}catch(e){log('[BINGX RETIRE] marker',e.message)}};
 save();
 const apiKey=env.BINGX_API_KEY||env.BINGX_TESTNET_API_KEY,secret=env.BINGX_API_SECRET||env.BINGX_TESTNET_API_SECRET;
 const liveKey=env.BINGX_API_KEY,liveSecret=env.BINGX_API_SECRET;
 // 1. Records first: nothing writes these files any more.
 if(!m.archive){
  try{m.archive=await archiveBingxFiles(dir,{now:now(),tar});log('[BINGX RETIRE] archived',m.archive.files.length,'files',m.archive.archive||'')}
  catch(e){m.archive={error:errCode(e)};log('[BINGX RETIRE] archive failed',errCode(e))}
  save();
 }else if(m.archive.error){
  try{m.archive=await archiveBingxFiles(dir,{now:now(),tar})}catch(e){m.archive={error:errCode(e)}}
  save();
 }
 // 2. Testnet positions (fake money), retried every 10 minutes.
 if(m.testnet.state==='pending'){
  if(!apiKey||!secret)m.testnet={...m.testnet,state:'no-key'};
  else{
   const client=bingxRetireClient({apiKey,secret,mode:'TESTNET',fetcher,now});
   while(m.testnet.attempts<tries){
    m.testnet.attempts++;
    try{const r=await flattenTestnet(client);m.testnet.closed=[...(m.testnet.closed||[]),...r.closed];m.testnet.left=r.left;m.testnet.errors=r.errors.slice(0,10);
     if(r.flat){m.testnet.state='flat';break}}
    catch(e){m.testnet.errors=[errCode(e)]}
    save();
    if(m.testnet.attempts<tries)await sleep(retryMs);
   }
   if(m.testnet.state==='pending')m.testnet.state='left';
  }
  save();
 }
 // 3. Real account, read only.
 if(m.live.state==='pending'){
  if(!liveKey||!liveSecret)m.live={...m.live,state:'no-key'};
  else{
   const client=bingxRetireClient({apiKey:liveKey,secret:liveSecret,mode:'LIVE',fetcher,now});
   while(m.live.attempts<tries){
    m.live.attempts++;
    try{const open=openPositions(await client.positions());if(!open)throw Error('POSITIONS_UNREADABLE');
     m.live.count=open.length;m.live.state=open.length?'positions':'flat';
     if(open.length)m.live.positions=open.map(p=>({symbol:p.venueSymbol,direction:p.direction,size:p.size}));
     break}
    catch(e){m.live.error=errCode(e);save();if(m.live.attempts<tries)await sleep(retryMs)}
   }
   if(m.live.state==='pending')m.live.state='unreadable';
  }
  save();
 }
 // 4. Keys: only when the real account is known to hold nothing (or there was no key to read with).
 if(!m.keys){
  if(m.live.state==='flat'||m.live.state==='no-key'){
   try{const removed=envPath?stripBingxEnv(envPath):[];for(const k of Object.keys(env))if(k.startsWith('BINGX_'))delete env[k];m.keys={removed}}
   catch(e){m.keys={error:errCode(e)}}
  }else m.keys={kept:true,reason:m.live.state};
 }
 m.doneAt=now();save();
 log('[BINGX RETIRE] done',JSON.stringify({testnet:m.testnet.state,live:m.live.state,files:m.archive?.files?.length??0,keys:m.keys?.removed?.length??0}));
 return m;
}

/** Report block for latest.json (no secrets: setting names and file names only). */
export function bingxRetireSummary(dir){
 const m=readMarker(path.join(dir,BINGX_RETIRE_MARKER));if(!m)return null;
 return {startedAt:m.startedAt,doneAt:m.doneAt,testnet:m.testnet,live:m.live,
  archive:m.archive?{file:m.archive.archive??null,bytes:m.archive.bytes??0,files:m.archive.files??[],sessionsDeleted:m.archive.sessionsDeleted??0,error:m.archive.error??null}:null,keys:m.keys};
}
