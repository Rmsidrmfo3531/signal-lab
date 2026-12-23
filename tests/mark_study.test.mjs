// The index study reads public files only (mark_study.mjs): the drawn coins and months, the bytes of a file as they come, orders that rest at a
// distance from the index and move with it, and the run over all of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import {markItems,markRows,markOrders,markMonth,runMarkStudy,archiveBytes,MARK_LEVELS,MARK_AFTER,MARK_COLUMNS,MARK_OUTPUTS} from '../mark_study.mjs';
import {archiveUrl} from '../gate_archives.mjs';
import {pushReport} from '../reports_push.mjs';
const M=(y,m)=>Date.UTC(y,m,1),tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'mark-')),col=k=>MARK_COLUMNS.indexOf(k);

test('coins and months: drawn once, each at most one time, all of them files that can be asked for',()=>{
 const items=markItems();assert.equal(items.length,545);assert.equal(new Set(items.map(x=>x.contract+x.month)).size,545);
 for(const x of items){assert.ok(x.rank>=0&&x.rank<200&&x.month>=M(2022,0)&&x.month<=M(2026,10)&&x.contract!=='BTC_USDT');assert.match(archiveUrl(x.contract,'mark_prices',x.month),/\/futures_usdt\/mark_prices\/20\d{4}\/[A-Z0-9]+_USDT-20\d{4}\.csv\.gz$/)}
 assert.deepEqual(markItems(['202403:AA.5,1B.130']),[{contract:'AA_USDT',month:M(2024,2),rank:5},{contract:'1B_USDT',month:M(2024,2),rank:130}]);
});
test('bytes: numbers however they are cut, a header, an exponent, an empty field',()=>{
 const text='timestamp,index_price,mark_price,last_price\r\n1625097565.537,35041.68,35041.67,35020.7\n1625097566,0.0000012,1.2e-06,0.00000120\r\n1625097567,1,,3\n1625097568,2,2,2.50',want=[[1625097565.537,35041.68,35041.67,35020.7],[1625097566,.0000012,.0000012,.0000012],[1625097568,2,2,2.5]];
 for(const step of [1,7,1000]){const got=[],r=markRows((...x)=>got.push(x)),b=Buffer.from(text);for(let i=0;i<b.length;i+=step)r.push(b.subarray(i,i+step));r.end();assert.deepEqual(got,want);assert.deepEqual(r.stats,{rows:3,passed:2})}
});
/** Every ten seconds for `hours`: index 100 and price 99.9 (it usually trades 0.1 % below), except where `at` says otherwise. */
const feed=(book,hours,at={})=>{for(let i=0;i<=hours*360;i++){const [index,last]=at[i]??[100,99.9+(i%2)*.0001];book.feed(1.7e9+i*10,index,last)}return book.done()};
test('a fall of this exchange alone fills the orders below it at their own prices, and the way back is counted from there',()=>{
 const i=1000,low=99.9*.979,rows=feed(markOrders(),6,{[i]:[100,low],[i+1]:[100,99.0],[i+2]:[100,99.0],[i+3]:[100,99.91]});
 assert.deepEqual(rows.map(r=>r[col('level')]),[0,1,2,3]);assert.ok(rows.every(r=>r[col('side')]===1&&r[0]===1.7e9+i*10));
 const r=rows[3],L=99.9*.98;const near=(x,y)=>assert.ok(Math.abs(x-y*1e5)<=4,x+' '+y*1e5);
 near(r[col('usual')],-.001);near(r[col('r10')],99/L-1);near(r[col('r30')],99.91/L-1);near(r[col('r3600')],99.9/L-1);assert.equal(r[col('backAfter')],30);near(r[col('backAt')],99.9/L-1);near(r[col('worst600')],low/L-1);assert.equal(r[col('index60')],0);assert.equal(r[col('gap')],10);
});
test('when the index goes as well the orders have gone with it; a price that stands still is no trade',()=>{
 const down={},late={},still={};for(let k=0;k<2000;k++){const f=Math.max(.9,1-k*.004);down[1000+k]=[100*f,99.9*f*(1+(k%2)*1e-6)]}
 assert.equal(feed(markOrders(),6,down).length,0,'both down ten percent, 0.4 % at a time');
 late[1000]=[97,99.9];for(let k=1;k<2000;k++)late[1000+k]=[97,96.903+(k%2)*.0001];assert.equal(feed(markOrders(),6,late).length,0,'the price follows the index within one sample');
 for(let k=0;k<30;k++)still[1000+k]=[97,99.9];assert.equal(feed(markOrders(),6,still).length,0,'the index left, nobody traded');
 const up=feed(markOrders(),6,{1000:[100,99.9*1.0101]});assert.deepEqual(up.map(r=>[r[col('side')],r[col('level')]]),[[-1,0],[-1,1]]);assert.ok(up.every(r=>r[col('r10')]>0));
 assert.equal(feed(markOrders(),1.9,{500:[100,90]}).length,0,'the first two hours only watch');
});
test('one order at a time: filled again only after its hour and a price back at the index; a hole in the file ends what is open',()=>{
 const twice={1000:[100,98],1100:[100,98],1500:[100,98]},rows=feed(markOrders(),6,twice).filter(r=>r[col('level')]===0);assert.deepEqual(rows.map(r=>(r[0]-1.7e9)/10),[1000,1500]);
 const book=markOrders();for(let i=0;i<1000;i++)book.feed(1.7e9+i*10,100,100+(i%2)*.001);book.feed(1.7e9+10_000,100,99);book.feed(1.7e9+12_000,100,100);const cut=book.done();assert.equal(cut.length,2);assert.equal(cut[0][col('r10')],null);
});
const file=(from,dip)=>{let s='';for(let i=0;i<360*5;i++)s+=`${from/1000+i*10}.${i%10},100,100,${i===dip?98.4:100+(i%2)*.001}\n`;return gzipSync(s)};
const fetcher=(asked,{fail=()=>null}={})=>async url=>{asked.push(url);const code=fail(url);if(code)return {ok:false,status:code,body:null,headers:new Map()};const ym=url.match(/-(\d{6})\./)[1],b=file(Date.UTC(+ym.slice(0,4),+ym.slice(4)-1,1),900);
 return {ok:true,status:200,headers:new Map([['content-length',String(b.length)]]),body:new ReadableStream({start(c){for(let i=0;i<b.length;i+=1000)c.enqueue(new Uint8Array(b.subarray(i,i+1000)));c.close()}})}};
test('all of it: one coin and month from its file, missing ones noted, only what is missing read after a restart, files the report takes',async()=>{
 const asked=[],one=await markMonth({contract:'A_USDT',month:M(2024,2),rank:7},{fetcher:fetcher(asked)});assert.equal(one.rows,1800);assert.equal(one.fills.length,3);assert.match(one.head,/^\d+\.0,100,100,100/);assert.equal(one.gaps[2],1799);
 await assert.rejects(archiveBytes(archiveUrl('A_USDT','mark_prices',M(2024,2)),{fetcher:fetcher([]),maxBytes:10}).next(),{code:'ARCHIVE_SIZE'});
 const dir=tmp(),items=markItems(['202203:A.1,B.60','202405:C.150','202611:D.3']),o={dir,items,gapMs:0,sleep:async()=>{}};
 await assert.rejects(runMarkStudy({...o,fetcher:fetcher([],{fail:u=>u.includes('C_USDT')?503:0})}),/MONTHS_NOT_READ 1/);
 assert.deepEqual(fs.readdirSync(dir).filter(f=>f.endsWith('.jsonl')).sort(),['fills-2022.jsonl','fills-2026.jsonl'],'the years that are whole are there already');
 const later=[],r=await runMarkStudy({...o,fetcher:fetcher(later)});assert.equal(later.length,1);assert.deepEqual([r.ok,r.items,r.fills,r.missing],[true,4,12,0]);
 const lines=y=>fs.readFileSync(path.join(dir,`fills-${y}.jsonl`),'utf8').split('\n').filter(Boolean).map(x=>JSON.parse(x));assert.deepEqual(lines(2022).map(x=>[x.contract,x.rank]),[['A_USDT',1],['B_USDT',60]]);assert.equal(lines(2025).length,0);
 const info=JSON.parse(fs.readFileSync(path.join(dir,'info.json'),'utf8'));assert.deepEqual(info.columns.length,lines(2022)[0].fills[0].length);assert.equal(info.levels.length,MARK_LEVELS.length);assert.equal(info.after.length,MARK_AFTER.length);
 const gone=await runMarkStudy({...o,dir:tmp(),fetcher:fetcher([],{fail:u=>u.includes('A_USDT')?404:0})});assert.equal(gone.missing,1);
 const shut=tmp();await assert.rejects(runMarkStudy({...o,dir:shut,fetcher:fetcher([],{fail:()=>403})}),/MONTHS_MISSING 4/);assert.deepEqual(fs.readdirSync(shut),[]);
 const repo=tmp();fs.mkdirSync(path.join(repo,'.git'));const files=Object.fromEntries(Object.entries(MARK_OUTPUTS).map(([to,name])=>[to,fs.readFileSync(path.join(dir,name),'utf8')]));assert.equal((await pushReport(repo,{markStudy:{status:'DONE'}},{files,git:async(d,a)=>a[0]==='status'?'x':''})).pushed,true);for(const [to,text] of Object.entries(files))assert.equal(fs.readFileSync(path.join(repo,to),'utf8'),text);
});
