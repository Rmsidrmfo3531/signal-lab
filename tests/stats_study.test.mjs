// The statistics study asks the venue's public statistics only (stats_study.mjs): the rows it keeps, its pace and what it does when the venue
// refuses, going on after a restart, and files that the report repository takes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {statsRows,statsGetter,runStatsStudy,STATS_COLUMNS,STATS_OUTPUTS,STATS_HOST} from '../stats_study.mjs';
import {pushReport} from '../reports_push.mjs';
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'stats-')),D=86400,T0=19_700*D;
const row=(time,o={})=>({time,open_interest_usd:173865835.852,long_liq_usd:755768.455,short_liq_usd:0,lsr_account:3.29246,lsr_taker:.99871,top_lsr_account:.5,top_lsr_size:.523481188901926,long_users:596,short_users:418,mark_price:7.726123456,last_funding_rate:'-0.0000364',...o});

test('rows: in order of time from the first one, short numbers, nothing made up',()=>{
 const x=statsRows([row(T0+3*D),row(T0),row(T0+D+5),row(T0+D,{lsr_account:null,long_users:undefined,last_funding_rate:null})],D);
 assert.equal(x.t0,T0);assert.deepEqual(x.rows.map(r=>r[0]),[0,1,3]);assert.deepEqual(x.rows[0],[0,173900000,755800,0,3.292,.9987,.5,.5235,1014,7.72612,-36]);assert.equal(x.rows[0].length,STATS_COLUMNS.length);
 assert.deepEqual([x.rows[1][4],x.rows[1][8],x.rows[1][10]],[null,null,null]);assert.deepEqual(statsRows([],D),{t0:null,rows:[]});
});
test('asking: one at a time in its pace, again when the network fails, not when the venue does not know the coin',async()=>{
 let t=0,left=2;const waits=[],asked=[];
 const get=statsGetter({now:()=>t,sleep:async ms=>{waits.push(ms);t+=ms},gapMs:100,fetcher:async(url,o)=>{asked.push(url);assert.equal(o.method,'GET');if(url.includes('bad'))return {ok:false,status:400};if(url.includes('busy')&&left-->0)return {ok:false,status:left?429:502};return {ok:true,json:async()=>[1]}}});
 await get('a');await get('b');assert.deepEqual(waits,[100]);assert.equal(asked[0],STATS_HOST+'a');
 await assert.rejects(get('bad'),{code:'HTTP_400'});assert.equal(asked.length,3);assert.deepEqual(await get('busy'),[1]);assert.equal(asked.length,6);assert.ok(waits.some(w=>w>=28_000),'waits when told to slow down');
});
test('all of it: a day each for every coin, four hours each for the largest, an unknown one noted, only what is missing asked again',async()=>{
 const names=Array.from({length:120},(_,i)=>'C'+String(i).padStart(3,'0')+'_USDT'),dir=tmp(),now=()=>(T0+9*D)*1000;let stop=true,asked=[];
 const get=async p=>{asked.push(p);if(p==='contracts')return [...names.map(name=>({name,type:'direct',create_time:5})),{name:'BTC_USD'}];const c=p.match(/contract=([^&]+)/)[1];if(c==='C007_USDT')throw Object.assign(Error('x'),{code:'HTTP_400'});if(c==='C050_USDT'&&stop)throw Object.assign(Error('x'),{code:'HTTP_502'});const step=p.includes('interval=1d')?D:14400;return [row(T0,{open_interest_usd:500}),row(T0+step,{open_interest_usd:1000+Number(c.slice(1,4))})]};
 const o={dir,get,large:10,now};get.stats={requests:0,failures:0};await assert.rejects(runStatsStudy(o),{code:'HTTP_502'});assert.equal(fs.existsSync(path.join(dir,'info.json')),false);
 stop=false;asked=[];const seen=[],r=await runStatsStudy({...o,onProgress:x=>seen.push(x)});assert.equal(asked.length,1+70+10);assert.deepEqual([r.ok,r.coins,r.rows,r.missing],[true,120,(119+10)*2,1]);assert.deepEqual([seen.at(-1).done,seen.at(-1).total],[130,130]);
 const lines=f=>fs.readFileSync(path.join(dir,f),'utf8').trim().split('\n').filter(Boolean).map(x=>JSON.parse(x));assert.equal(lines('daily.jsonl').length,119);assert.deepEqual([0,1,2,3].map(i=>lines(`4h-${i}.jsonl`).length),[3,3,2,2]);assert.equal(lines('daily.jsonl')[0].rows[1][0],1);
 const big=[0,1,2,3].flatMap(i=>lines(`4h-${i}.jsonl`).map(x=>x.contract)).sort();assert.deepEqual(big,names.slice(110),'the middle of two is the second one: those with the most open interest');
 const shut=async p=>{if(p==='contracts')return names.map(name=>({name}));throw Object.assign(Error('x'),{code:'HTTP_403'})};shut.stats={};const empty=tmp();await assert.rejects(runStatsStudy({dir:empty,get:shut,now}),/STATS_MISSING 120 HTTP_403/);assert.deepEqual(fs.readdirSync(empty),[]);
 const repo=tmp();fs.mkdirSync(path.join(repo,'.git'));const files=Object.fromEntries(Object.entries(STATS_OUTPUTS).map(([to,name])=>[to,fs.readFileSync(path.join(dir,name),'utf8')]));assert.equal((await pushReport(repo,{statsStudy:{status:'DONE'}},{files,git:async(d,a)=>a[0]==='status'?'x':''})).pushed,true);for(const [to,text] of Object.entries(files))assert.equal(fs.readFileSync(path.join(repo,to),'utf8'),text);
});
