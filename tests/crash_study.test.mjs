// The crash study reads public candle files only (crash_study.mjs): the coins and months, a coin's signals with the scalp's own detection,
// what it does when a file is missing or the network is down, going on after a restart, and the server's job around it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {crashCoins,readMonths,coinSignals,runCrashStudy,CrashStudyJob,CRASH_CONFIG,CRASH_STUDY_VERSION} from '../crash_study.mjs';
import {CRASH_CHECK} from '../crash_study_universe.mjs';
import {pushReport} from '../reports_push.mjs';
const BAR=300_000,M=(y,m)=>Date.UTC(y,m,1),tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'crash-'));
const gone=(code='ARCHIVE_HTTP_404')=>Object.assign(Error(code),{code});
/** A month of quiet 5m candles around `p`, with a crash of `drop` % in half an hour at each time in `at`, and a candle that turns after it. */
const month=(start,p,at=[],drop=9)=>{
 const out=[],end=new Date(start);end.setUTCMonth(end.getUTCMonth()+1);let c=p;
 for(let t=start,i=0;t<+end;t+=BAR,i++){
  const k=at.findIndex(a=>t>=a-6*BAR&&t<a+BAR);let o=c,h,l,v=100;
  if(k>=0&&t<at[k]){c=o*(1-drop/600);h=o*1.0004;l=c*.9996;v=900}
  else if(k>=0){l=o*.985;c=o*1.004;h=c*1.0005;v=3000}
  else{c=o+(p-o)*.02+((i%2)?1:-1)*p*.0004;h=Math.max(o,c)*1.0004;l=Math.min(o,c)*.9996}
  out.push({t:t/1000,o,h,l,c,v});
 }
 return out;
};

test('coins: two years of the 126 most traded, delisted ones too, the two months before each month read as well, BTC first and whole',()=>{
 const coins=crashCoins(),btc=coins[0];assert.equal(btc.contract,'BTC_USDT');assert.equal(btc.wanted.size,25);
 assert.ok(coins.length>=279&&coins.length<=310);assert.equal(new Set(coins.map(c=>c.contract)).size,coins.length);
 for(const c of coins){assert.match(c.contract,/^[A-Z0-9]{1,20}_USDT$/);for(const m of c.wanted){const d=new Date(m);for(const b of [0,1,2])assert.ok(c.read.includes(M(d.getUTCFullYear(),d.getUTCMonth()-b)))}assert.deepEqual(c.read,[...c.read].sort((a,b)=>a-b))}
 const files=coins.reduce((a,c)=>a+c.read.length,0);assert.ok(files<5200,String(files));
 for(const c of CRASH_CHECK)assert.ok(coins.find(x=>x.contract===c).wanted.has(M(2024,11)),c);
 const small=crashCoins('AAA:800000',[]);assert.deepEqual([...small.find(c=>c.contract==='AAA_USDT').wanted],[M(2022,11)]);
});
test('a month whose file is not there comes from the minutes, else is left out; trouble with the network is not taken for that',async()=>{
 const asked=[],minute=Array.from({length:10},(_,i)=>({t:M(2021,1)/1000+60*i,o:1,h:2,l:.5,c:1.5,v:3}));
 const archive={file:async(c,kind,at)=>{asked.push(kind+' '+new Date(at).toISOString().slice(0,7));if(at===M(2021,0))return month(at,10).slice(0,5);if(at===M(2021,1)&&kind.endsWith('1m'))return minute;throw gone()}};
 const {rows,missing}=await readMonths(archive,'A_USDT',[M(2021,0),M(2021,1),M(2021,2)]);
 assert.equal(rows.length,7);assert.deepEqual(rows.at(-1),{t:M(2021,1)+BAR,o:1,h:2,l:.5,c:1.5,v:15});assert.deepEqual(missing,['2021-03']);assert.equal(asked.length,5);
 await assert.rejects(readMonths({file:async()=>{throw gone('ARCHIVE_HTTP_503')}},'A_USDT',[M(2021,0)]),{code:'ARCHIVE_HTTP_503'});
});
test('signals: found and scored as the scalp does, longs with the candles from the entry on',()=>{
 const at=M(2022,4)+10*86_400_000,rows=[M(2022,2),M(2022,3),M(2022,4)].flatMap(m=>month(m,100,[at])).map(r=>({...r,t:r.t*1000})),flat=()=>'range';
 const got=coinSignals(rows,{contract:'AAA_USDT',wanted:new Set([M(2022,4)]),trendAt:flat,btcTrendAt:flat});
 assert.equal(got.length,1);const [dir,t,score,lev,atr,move,trend,btc,price,bars]=got[0];assert.equal(dir,1);assert.equal(t,at+BAR,'the candle after the one that turned');assert.ok(score>=CRASH_CONFIG.minScore);assert.ok([5,7,10].includes(lev));assert.ok(atr>0&&move>8);assert.equal(trend,0);assert.equal(btc,0);
 assert.equal(bars.length,76);const i=rows.findIndex(r=>r.t===t);assert.equal(price,rows[i].o);assert.equal(bars[0][0],0);
 for(const k of [0,1,75])for(const [j,x] of ['o','h','l','c'].entries())assert.ok(Math.abs(price*(1+bars[k][j]/1e5)/rows[i+k][x]-1)<6e-6,k+x);
 assert.equal(coinSignals(rows,{contract:'AAA_USDT',wanted:new Set([M(2022,3)]),trendAt:flat,btcTrendAt:flat}).length,0,'another month');
 const hole=rows.filter(r=>r.t!==t+2*BAR);assert.equal(coinSignals(hole,{contract:'AAA_USDT',wanted:new Set([M(2022,4)]),trendAt:flat,btcTrendAt:flat})[0][9][2],null);
});
const world=(n,{fail=()=>null}={})=>{
 const at=M(2022,4)+10*86_400_000,names=Array.from({length:n},(_,i)=>'C'+i+'_USDT'),read=[M(2022,2),M(2022,3),M(2022,4)],asked=[];
 const coins=[{contract:'BTC_USDT',wanted:new Set([M(2022,4)]),read},...names.map(contract=>({contract,wanted:new Set([M(2022,4)]),read}))];
 // C0 to C10 fall within ten minutes, the last one alone a day later.
 const when=c=>c==='BTC_USDT'?[]:[c===names.at(-1)?at+86_400_000:at+(Number(c.slice(1,-5))%3)*BAR];
 return {at,coins,asked,archive:{stats:{files:0,failures:0},file:async(c,kind,m)=>{asked.push(c);const e=fail(c,kind,m);if(e)throw e;return month(m,c==='BTC_USDT'?40_000:100,when(c),c==='BTC_USDT'?0:9)}}};
};
test('all of it: who came with how many others, candles kept only for those, and after a restart only what is missing is read',async()=>{
 const dir=tmp(),w=world(12);let stop=true;const broken=world(12,{fail:c=>stop&&c==='C7_USDT'?gone('ARCHIVE_HTTP_503'):null});
 await assert.rejects(runCrashStudy({archive:broken.archive,dir,coins:broken.coins,sleep:async()=>{}}),/COINS_NOT_READ/);
 const r=await runCrashStudy({archive:w.archive,dir,coins:w.coins,sleep:async()=>{}});assert.deepEqual([...new Set(w.asked)],['C7_USDT']);
 assert.equal(r.ok,true);assert.equal(r.longs,12);assert.equal(r.windows>0&&r.windows<12,true);
 const s=JSON.parse(fs.readFileSync(path.join(dir,'signals.json'),'utf8')),rows=fs.readFileSync(path.join(dir,'windows.jsonl'),'utf8').trim().split('\n').map(x=>JSON.parse(x));
 assert.equal(s.version,CRASH_STUDY_VERSION);assert.equal(s.signals.length,12);assert.equal(s.columns.length,s.signals[0].length);assert.deepEqual(s.signals.map(x=>x[2]),[...s.signals.map(x=>x[2])].sort((a,b)=>a-b));
 for(const x of rows){assert.equal(x.same,s.signals.filter(y=>y[2]<=x.at&&y[2]>=x.at-900_000).length);assert.ok(x.same>=10);assert.equal(x.bars.length,76)}
 assert.ok(!rows.some(x=>x.contract==='C11_USDT'),'the one that came alone');
 // the report repository takes both files as they are (reports_push.mjs refuses anything that looks like a key)
 const repo=tmp();fs.mkdirSync(path.join(repo,'.git'));const files={'scalp-gate/crash-study/signals.json':fs.readFileSync(path.join(dir,'signals.json'),'utf8'),'scalp-gate/crash-study/windows.jsonl':fs.readFileSync(path.join(dir,'windows.jsonl'),'utf8')};
 const pushed=await pushReport(repo,{crashStudy:{status:'DONE',result:r}},{files,git:async(d,args)=>args[0]==='status'?'x':''});assert.equal(pushed.pushed,true);
 for(const [k,v] of Object.entries(files))assert.equal(fs.readFileSync(path.join(repo,k),'utf8'),v);
 // one coin in a hundred that cannot be read does not stop it
 const big=world(3,{fail:c=>c==='C1_USDT'?gone('ARCHIVE_HTTP_503'):null});big.coins=[...big.coins,...Array.from({length:60},(_,i)=>({contract:'X'+i+'_USDT',wanted:new Set(),read:[]}))];
 const q=await runCrashStudy({archive:big.archive,dir:tmp(),coins:big.coins,sleep:async()=>{}});assert.equal(q.failed.length,1);assert.equal(q.failed[0][0],'C1_USDT');
});
test('the job: lowest priority, no keys, once; a stop by the server is not a failed try; the files go into the report when done',()=>{
 const dir=tmp(),kids=[],prio=[];let busy=true;
 const spawn=(cmd,args,opts)=>{const c=Object.assign(new EventEmitter(),{pid:100+kids.length,stdout:new EventEmitter(),stderr:new EventEmitter(),killed:null,kill(s){this.killed=s}});kids.push({c,args,opts});return c};
 const make=(o={})=>new CrashStudyJob({directory:dir,spawn,setPriority:(...a)=>prio.push(a),busy:()=>busy,now:()=>5,...o});
 let job=make();assert.equal(job.tick(),false,'another study is running');busy=false;assert.equal(make({enabled:false}).tick(),false);
 assert.equal(job.tick(),true);assert.equal(job.tick(),false);assert.deepEqual(prio,[[100,19]]);assert.deepEqual(Object.keys(kids[0].opts.env).sort(),['HOME','NODE_ENV','PATH']);assert.ok(kids[0].args[0].startsWith('--max-old-space-size='));
 kids[0].c.stdout.emit('data',Buffer.from('{"done":3,"total":9}\n{"do'));assert.equal(job.status().progress.done,3);assert.equal(job.status().status,'RUNNING');job.stop();assert.equal(kids[0].c.killed,'SIGTERM');
 job=make();assert.equal(job.status().status,'INTERRUPTED');assert.equal(job.status().attempts,0);assert.equal(job.tick(),true);
 kids[1].c.stdout.emit('data',Buffer.from('{"ok":false,"error":"COINS_NOT_READ 9"}\n'));kids[1].c.emit('exit',1);assert.equal(job.status().status,'FAILED');assert.match(job.status().error,/COINS_NOT_READ/);assert.deepEqual(job.files(),{});
 let told=0;job=make({onDone:()=>told++});assert.equal(job.tick(),true);kids[2].c.stdout.emit('data',Buffer.from('{"ok":true,"signals":4}\n'));kids[2].c.emit('exit',0);assert.equal(told,1);assert.equal(job.status().status,'DONE');assert.equal(job.tick(),false);
 fs.writeFileSync(path.join(dir,'crash-study','signals.json'),'{}');fs.writeFileSync(path.join(dir,'crash-study','windows.jsonl'),'\n');
 assert.deepEqual(Object.keys(make().files()),['scalp-gate/crash-study/signals.json','scalp-gate/crash-study/windows.jsonl']);assert.equal(make().tick(),false,'never twice');
 job=make();job.sent();assert.equal(job.status().sentAt,5);assert.deepEqual(make().files(),{},'once in the report repository is enough');
});
