// The settlement study reads public files only (settle_study.mjs): coins and months, the minutes around a settlement, a missing file against
// a network that is down, going on after a restart, and files that the report repository takes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {settleCoins,settleEvents,runSettleStudy,SETTLE_BARS,SETTLE_YEARS,SETTLE_OUTPUTS,SETTLE_STUDY_VERSION} from '../settle_study.mjs';
import {archiveUrl} from '../gate_archives.mjs';
import {pushReport} from '../reports_push.mjs';
const HOUR=3_600_000,M=(y,m)=>Date.UTC(y,m,1),tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'settle-')),gone=code=>Object.assign(Error(code),{code});
/** A minute for each of a month's: up one step a minute from `p`, so that a minute can be told from its price. */
const minutes=(from,p=100,step=.001)=>{const out=[],end=new Date(from);end.setUTCMonth(end.getUTCMonth()+1);for(let t=from,i=0;t<+end;t+=60_000,i++)out.push({t:t/1000,o:p+i*step,h:p+(i+2)*step,l:p+(i-1)*step,c:p+(i+1)*step,v:7});return out};
const every=(from,hours,rate)=>{const out=[],end=new Date(from);end.setUTCMonth(end.getUTCMonth()+1);for(let t=from;t<+end;t+=hours*HOUR)out.push({t:t/1000,r:typeof rate==='function'?rate(t):rate});return out};

test('coins and months: whole months since 2021 that can be asked for, delisted coins too',()=>{
 const coins=settleCoins();assert.equal(coins.length,659);assert.equal(coins.reduce((a,c)=>a+c.months.length,0),1889);assert.equal(new Set(coins.map(c=>c.contract)).size,659);
 for(const c of coins)for(const m of c.months){assert.ok(m>=M(2021,0)&&m<=M(2026,10));archiveUrl(c.contract,'candlesticks_1m',m);archiveUrl(c.contract,'funding_applies',m)}
 assert.deepEqual(settleCoins('AAA:5,BB1:800000000'),[{contract:'AAA_USDT',months:[M(2021,0),M(2021,2)]},{contract:'BB1_USDT',months:[M(2023,11)]}]);
});
test('a settlement: the first price at it, the candles around it by their minutes, nothing past the next one',()=>{
 const from=M(2025,2),at=from+9*24*HOUR+8*HOUR,mins=minutes(from),k=(at-from)/60_000,x0=mins[k].o,rel=x=>Math.round((x/x0-1)*1e5);
 const [e,...rest]=settleEvents({funding:every(from,8,t=>t===at?-.012:t===at-8*HOUR?-.001:.0001),minutes:mins,from});
 assert.equal(rest.length,0);assert.deepEqual([e.at,e.rate,e.late,e.prev,e.prevRate,e.next,e.nextRate,e.price],[at,-.012,0,480,-.001,480,.0001,+x0.toPrecision(8)]);
 assert.equal(e.vol,240*7);assert.deepEqual(e.minutes,Array(30).fill(24));assert.deepEqual(e.bars.map(b=>b.length),SETTLE_BARS.map(b=>b[2]));
 assert.deepEqual(e.bars[1][0],[0,2,-1,1].map(d=>rel(mins[k].o+d*.001)));assert.deepEqual(e.bars[1][29],[rel(mins[k+29].o),rel(mins[k+29].h),rel(mins[k+29].l),rel(mins[k+29].c)]);
 assert.deepEqual(e.bars[0][11],[rel(mins[k-5].o),rel(mins[k-1].h),rel(mins[k-5].l),rel(mins[k-1].c)],'the five minutes before it');
 assert.deepEqual(e.bars[2][41],[rel(mins[k+235].o),rel(mins[k+239].h),rel(mins[k+235].l),rel(mins[k+239].c)],'up to four hours');assert.deepEqual(e.bars[3][15].at(-1),rel(mins[k+479].c));
 // once an hour: candles end with the next settlement; positive ones are written down as well, small ones are not
 const h=settleEvents({funding:every(from,1,t=>t===at?-.004:t===at+HOUR?.0031:t===at+2*HOUR?-.0029:0),minutes:mins,from});
 assert.deepEqual(h.map(z=>[z.at,z.rate,z.prev,z.next]),[[at,-.004,60,60],[at+HOUR,.0031,60,60]]);assert.ok(h[0].bars[2][6]);assert.equal(h[0].bars[2][7],null);assert.ok(h[0].bars[3].every(b=>b===null));
});
test('a settlement written down some seconds later is the one of that hour; minutes without a trade are not made up',()=>{
 const from=M(2025,2),at=from+5*24*HOUR,late=every(from,8,t=>t===at?-.01:0).map(r=>({...r,t:r.t+11})),k=(at-from)/60_000,mins=minutes(from).filter((_,i)=>i<k||i>=k+3&&i!==k+6);
 const [e]=settleEvents({funding:late,minutes:mins,from});assert.equal(e.at,at);assert.equal(e.late,11);assert.equal(e.next,480);
 assert.deepEqual(e.bars[1].slice(0,3),[null,null,null]);assert.equal(e.bars[1][3][0],0,'the first price there is');assert.equal(e.bars[1][6],null);assert.equal(e.minutes[6],null);assert.equal(e.price,+mins[k].o.toPrecision(8));
 assert.deepEqual(settleEvents({funding:late,minutes:minutes(from).filter((_,i)=>i<k||i>k+20),from}),[],'nothing traded for twenty minutes');
 const last=M(2025,3)-8*HOUR,[z]=settleEvents({funding:every(from,8,t=>t===last?-.01:0),minutes:minutes(from),from});assert.equal(z.next,null);assert.ok(z.bars[3][15],'the last of a month has its eight hours');
});
const world=({fail=()=>null}={})=>{
 const coins=['A','B','C','D'].map((c,i)=>({contract:c+'_USDT',months:[M(2021+i,5),M(2026,2)]})),asked=[];
 const file=async(c,kind,from)=>{asked.push(c+' '+kind);const e=fail(c,kind,from);if(e)throw e;return kind==='funding_applies'?every(from,8,t=>c!=='D_USDT'&&t===from+48*HOUR?-.008:.0001):minutes(from)};
 return {coins,asked,archives:[{file,stats:{files:1,failures:0}},{file,stats:{files:2,failures:0}}]};
};
test('all of it: a missing month is noted, trouble with the network is tried again, and only what is missing is read after a restart',async()=>{
 const dir=tmp(),bad=world({fail:(c,kind,from)=>c==='C_USDT'?gone('ARCHIVE_HTTP_503'):c==='B_USDT'&&kind==='candlesticks_1m'&&from===M(2026,2)?gone('ARCHIVE_HTTP_404'):null});
 await assert.rejects(runSettleStudy({archives:bad.archives,dir,coins:bad.coins,sleep:async()=>{}}),/COINS_NOT_READ/);assert.equal(fs.existsSync(path.join(dir,'info.json')),false);
 const good=world(),seen=[];const r=await runSettleStudy({archives:good.archives,dir,coins:good.coins,sleep:async()=>{},onProgress:x=>seen.push(x)});
 assert.deepEqual([...new Set(good.asked.map(x=>x.split(' ')[0]))],['C_USDT']);assert.equal(r.ok,true);assert.equal(r.events,5);assert.equal(r.missing,1);assert.deepEqual(r.failed,[]);assert.deepEqual([seen.at(-1).done,seen.at(-1).total,seen.at(-1).files],[4,4,3]);
 const info=JSON.parse(fs.readFileSync(path.join(dir,'info.json'),'utf8'));assert.equal(info.version,SETTLE_STUDY_VERSION);assert.deepEqual(info.missing,[['B_USDT','2026-03','ARCHIVE_HTTP_404']]);
 const lines=y=>fs.readFileSync(path.join(dir,`events-${y}.jsonl`),'utf8').split('\n').filter(Boolean).map(x=>JSON.parse(x));
 assert.deepEqual(SETTLE_YEARS.map(y=>lines(y).length),[1,1,1,0,0,2]);assert.deepEqual(lines(2026).map(x=>x.contract),['A_USDT','C_USDT']);assert.equal(lines(2021)[0].bars.length,4);
 const never=world();await runSettleStudy({archives:never.archives,dir,coins:never.coins,sleep:async()=>{}});assert.deepEqual(never.asked,[]);
 // a host that refuses everything is not a study without settlements
 const shut=world({fail:()=>gone('ARCHIVE_HTTP_403')}),empty=tmp();await assert.rejects(runSettleStudy({archives:shut.archives,dir:empty,coins:shut.coins,sleep:async()=>{}}),/MONTHS_MISSING 8 ARCHIVE_HTTP_403/);assert.deepEqual(fs.readdirSync(empty),[]);
 // the report repository takes every file as it is (reports_push.mjs refuses anything that looks like a key)
 const repo=tmp();fs.mkdirSync(path.join(repo,'.git'));const files=Object.fromEntries(Object.entries(SETTLE_OUTPUTS).map(([to,name])=>[to,fs.readFileSync(path.join(dir,name),'utf8')]));assert.equal(Object.keys(files).length,7);
 assert.equal((await pushReport(repo,{settleStudy:{status:'DONE',result:r}},{files,git:async(d,args)=>args[0]==='status'?'x':''})).pushed,true);for(const [to,text] of Object.entries(files))assert.equal(fs.readFileSync(path.join(repo,to),'utf8'),text);
});
