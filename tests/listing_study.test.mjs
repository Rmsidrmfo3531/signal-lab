// The listing study asks the exchanges' public market data only (listing_study.mjs): the first hour of a market from answers that only go
// backwards or in windows, its pace, going on after a stop, a venue that refuses, and files that the report repository takes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pacedGet,krwListing,binanceListing,coinbaseListing,krwBtc,runListingStudy,LISTING_SINCE,LISTING_OUTPUTS,LISTING_COLUMNS,LISTING_VENUES} from '../listing_study.mjs';
import {OnceStudyJob} from '../once_study.mjs';
import {pushReport} from '../reports_push.mjs';
const H=3600,D=86400,tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'listing-')),T=Date.UTC(2024,2,15,4)/1000,NOW=T+400*D,refuse=code=>{throw Object.assign(Error(code),{code})};

/** A venue like Upbit: candles that end before `to`, newest first, at most count, none for an hour without a trade. kst: a time without a zone is Korean. */
function krw(starts,{kst=false,dayAt=0,asked=[]}={}){
 return async p=>{
  asked.push(p);if(p==='market/all')return Object.keys(starts).map(market=>({market}));
  const u=new URL('https://x/'+p),unit=u.pathname.slice(9),q=u.searchParams,t0=starts[q.get('market')];if(t0===undefined)refuse('HTTP_404');
  let to=q.get('to');to=to===null?NOW:Date.parse(kst?to+'+09:00':to)/1000;if(kst&&q.get('to')!==null)assert.doesNotMatch(q.get('to'),/Z$/);
  const month=t=>{const d=new Date((t+dayAt)*1000);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1)/1000-dayAt},begin=t=>unit==='months'?month(t):unit==='days'?Math.floor((t+dayAt)/D)*D-dayAt:Math.floor(t/H)*H;
  const out=[];for(let t=begin(to-1);out.length<+q.get('count');t=begin(t-1)){if((unit==='months'?month(t+32*D):t+(unit==='days'?D:H))<=t0)break;out.push({candle_date_time_utc:new Date(t*1000).toISOString().slice(0,19),opening_price:t,high_price:t+2,low_price:t-2,trade_price:t+1,candle_acc_trade_price:5e9+.123456789})}
  return out;
 };
}
test('Upbit and Bithumb: month, day, then the first hour with a trade in it and four days from there',async()=>{
 for(const [kst,dayAt] of [[false,0],[true,9*H]]){
  const asked=[],get=krw({'KRW-NEW':T,'KRW-OLD':Date.UTC(2018,3,18)/1000,'KRW-EDGE':LISTING_SINCE+5*D},{kst,dayAt,asked}),x=await krwListing(get,'KRW-NEW',{kst});
  assert.equal(x.t0,T);assert.equal(x.hours.length,96);assert.deepEqual(x.hours[0],[0,T,T+2,T-2,T+1,5e9].map(v=>Number(v.toPrecision(7))));assert.equal(x.hours[0].length,LISTING_COLUMNS.length);assert.equal(x.hours[95][0],95);assert.equal(asked.length,3);
  assert.equal((await krwListing(get,'KRW-OLD',{kst})).old,true);assert.equal(asked.length,4,'an old one is known from its months');assert.equal((await krwListing(get,'KRW-EDGE',{kst})).t0,LISTING_SINCE+5*D);
 }
 assert.equal(await krwListing(async()=>[],'KRW-NONE'),null);await assert.rejects(krwListing(async()=>({error:1}),'KRW-BAD'),{code:'CANDLES_SCHEMA'});
});
/** A venue like Binance: from startTime on, or the latest ones. */
const binance=(coins,asked=[])=>async p=>{
 asked.push(p);if(p.startsWith('exchangeInfo'))return {symbols:Object.entries(coins).map(([symbol,c])=>({symbol,baseAsset:c.base??symbol.slice(0,-4),quoteAsset:c.quote??'USDT',status:c.end?'BREAK':'TRADING',contractType:c.type??'PERPETUAL',onboardDate:c.t0*1000}))};
 const q=new URL('https://x/'+p).searchParams,c=coins[q.get('symbol')]??refuse('HTTP_400'),step=q.get('interval')==='1h'?H:60,end=c.end??NOW,k=t=>[t*1000,'1.23456789','2','1','1.5','10',0,'777.77'];
 if(q.get('startTime')===null)return [k(Math.floor((end-1)/step)*step)];
 const out=[];for(let t=Math.max(Math.floor(c.t0/step)*step,+q.get('startTime')/1000);t<end&&out.length<+q.get('limit');t+=step)out.push(k(t));return out;
};
test('Binance: the first four days, and the last minute of a market that is gone',async()=>{
 const get=binance({NEWUSDT:{t0:T},OLDUSDT:{t0:LISTING_SINCE-90*D},GONEUSDT:{t0:T,end:T+50*D},DEADUSDT:{t0:LISTING_SINCE-90*D,end:LISTING_SINCE-D}});
 const x=await binanceListing(get,'NEWUSDT');assert.deepEqual([x.t0,x.hours.length,x.end],[T,96,undefined]);assert.deepEqual(x.hours[1],[1,1.234568,2,1,1.5,777.77]);assert.equal((await binanceListing(get,'OLDUSDT')).old,true);
 assert.equal((await binanceListing(get,'GONEUSDT',{gone:true})).end,T+50*D-60);assert.equal(await binanceListing(get,'DEADUSDT',{gone:true}),null);
});
const coinbase=(coins,asked=[])=>async p=>{
 asked.push(p);if(p==='products')return Object.keys(coins).map(id=>({id,base_currency:id.split('-')[0],quote_currency:id.split('-')[1],status:'online'}));
 const u=new URL('https://x/'+p),q=u.searchParams,step=+q.get('granularity'),from=Date.parse(q.get('start'))/1000,to=Date.parse(q.get('end'))/1000,t0=coins[u.pathname.split('/')[2]];assert.ok((to-from)/step<=299,'300 candles at most');
 const out=[];for(let t=Math.max(Math.floor(t0/step),Math.ceil(from/step))*step;t<=to&&t<NOW;t+=step)out.unshift([t,1,4,2,3,10]);return out;
};
test('Coinbase: windows of three hundred days until the first with a trade',async()=>{
 const asked=[],get=coinbase({'NEW-USD':T,'OLD-USD':LISTING_SINCE-D,'LATE-USD':NOW+D},asked),x=await coinbaseListing(get,'NEW-USD',NOW);assert.equal(x.t0,T);assert.deepEqual(x.hours[0],[0,2,4,1,3,30]);assert.equal(x.hours.length,96);assert.equal(asked.length,6);
 assert.equal((await coinbaseListing(get,'OLD-USD',NOW)).old,true);assert.equal(await coinbaseListing(get,'LATE-USD',NOW),null);
});
test('Bitcoin in won: every hour since the start, a gap stays a gap',async()=>{
 const all=krw({'KRW-BTC':LISTING_SINCE-9*D}),now=LISTING_SINCE+30*D+1800,x=await krwBtc(async p=>(await all(p)).filter(r=>r.candle_date_time_utc!=='2020-12-03T05:00:00'),now);
 assert.equal(x.t0,LISTING_SINCE);assert.equal(x.close.length,30*24);assert.equal(x.close[53],null);assert.equal(x.close[54],Number((LISTING_SINCE+54*H+1).toPrecision(7)));assert.deepEqual((await krwBtc(async()=>[],now)).close,[]);
});
test('asking: one at a time in its pace, a minute of rest when told to slow down, no second try when refused',async()=>{
 let t=0,left=2;const waits=[],asked=[],get=pacedGet(['https://a/',100],{now:()=>t,sleep:async ms=>{waits.push(ms);t+=ms},fetcher:async(url,o)=>{asked.push(url);assert.equal(o.method,'GET');assert.equal(o.headers.Authorization,undefined);if(url.endsWith('no'))return {ok:false,status:403};if(url.endsWith('busy')&&left-->0)return {ok:false,status:left?429:502};return {ok:true,json:async()=>[1],text:async()=>'x'}}});
 await get('1');await get('2');assert.deepEqual(waits,[100]);await assert.rejects(get('no'),{code:'HTTP_403'});assert.equal(asked.length,3);assert.deepEqual(await get('busy'),[1]);assert.equal(asked.length,6);assert.ok(waits.some(w=>w>=58_000));
});
const world=(o={})=>{
 const asked=[],names=Array.from({length:30},(_,i)=>'C'+String(i).padStart(2,'0')),up=Object.fromEntries([['KRW-BTC',LISTING_SINCE-9*D],...names.map((c,i)=>['KRW-'+c,T+i*H])]),spot=Object.fromEntries(names.map((c,i)=>[c+'USDT',{t0:T+i*H,...(i===3?{end:T+90*D}:{})}]));
 spot.C05BTC={t0:T,base:'C05',quote:'BTC'};spot.ONLYBTC={t0:T,base:'ONLY',quote:'BTC'};spot.C06EUR={t0:T,base:'C06',quote:'EUR'};
 const get={upbit:krw(up,{asked}),bithumb:krw(up,{kst:true,dayAt:9*H,asked}),spot:binance(spot,asked),futures:binance({...Object.fromEntries(names.map(c=>[c+'USDT',{t0:T}])),LOSTUSDT:{t0:T,end:T+9*D}},asked),
  archive:async p=>{asked.push(p);const first=!p.includes('marker=');return `<ListBucketResult><Prefix>data/futures/um/monthly/klines/</Prefix><IsTruncated>${first}</IsTruncated>${(first?['C01USDT','BTCUSDT_240628']:['LOSTUSDT']).map(s=>`<CommonPrefixes><Prefix>data/futures/um/monthly/klines/${s}/</Prefix></CommonPrefixes>`).join('')}</ListBucketResult>`},
  coinbase:coinbase(Object.fromEntries([...names.map(c=>[c+'-USD',T]),['C01-EUR',T]]),asked),okx:async p=>({data:p.endsWith('SPOT')?[{instId:'C01-USDT',listTime:String(T*1000)},{instId:'C01-USDC',listTime:'5'}]:[{instId:'C02-USDT-SWAP',listTime:String(T*1000)}]}),
  bybit:async p=>({result:p.includes('cursor')?{list:[{symbol:'C04USDT',baseCoin:'C04',quoteCoin:'USDT',contractType:'LinearPerpetual',launchTime:String(T*1000)}],nextPageCursor:''}:{list:[{symbol:'C03PERP',baseCoin:'C03',quoteCoin:'USDC',contractType:'LinearPerpetual',launchTime:'5'}],nextPageCursor:'x'}}),...o};
 // The perpetual that is gone is not in the venue's own list.
 const all=get.futures;get.futures=async p=>{const r=await all(p);return p==='exchangeInfo'?{symbols:r.symbols.filter(x=>x.symbol!=='LOSTUSDT')}:r};return {get,asked};
};
const lines=(dir,v)=>fs.readFileSync(path.join(dir,v+'.jsonl'),'utf8').trim().split('\n').map(x=>JSON.parse(x));
test('all of it: a line for each market, a venue that refuses noted, a stop gone on from, the files taken by the reports',async()=>{
 let stop=true;const {get,asked}=world({}),spot=get.spot,dir=tmp();get.spot=async p=>{if(stop&&p.includes('C20USDT'))refuse('HTTP_502');return spot(p)};
 await assert.rejects(runListingStudy({dir,get,now:()=>NOW}),{code:'HTTP_502'});assert.deepEqual(lines(dir,'upbit')[0],{venue:'upbit',markets:31,recent:30,missing:0});assert.equal(fs.existsSync(path.join(dir,'info.json')),false);
 fs.appendFileSync(path.join(dir,'part-v1-binance-spot.jsonl'),'{"market":"C2');stop=false;asked.length=0;const seen=[],r=await runListingStudy({dir,get,now:()=>NOW,onProgress:x=>seen.push(x)});
 assert.equal(asked.filter(p=>p.includes('KRW-C')).length,0,'nothing is asked twice');assert.equal(asked.filter(p=>/symbol=C0\dUSDT&interval=1h/.test(p)).length,10,'the ten of the futures only');
 assert.deepEqual(r.venues,{upbit:30,bithumb:30,'binance-spot':31,'binance-futures':31,coinbase:30,others:3});assert.deepEqual([r.ok,r.markets],[true,31+31+31+31+30+3]);assert.deepEqual([seen.at(-1).venue,seen.at(-1).done,seen.at(-1).total],['coinbase',30,30]);
 const s=lines(dir,'binance-spot').slice(1);assert.equal(s.find(x=>x.base==='C05').market,'C05USDT');assert.equal(s.find(x=>x.base==='ONLY').quote,'BTC');assert.equal(s.find(x=>x.base==='C03').end,T+90*D-60);assert.equal(lines(dir,'binance-futures').find(x=>x.market==='LOSTUSDT').end,T+9*D-60);
 assert.deepEqual(lines(dir,'others').slice(1).map(x=>x.ex+x.base),['okx-spotC01','okx-swapC02','bybit-linearC04']);assert.deepEqual(fs.readdirSync(dir).sort(),Object.values(LISTING_OUTPUTS).sort());
 const repo=tmp();fs.mkdirSync(path.join(repo,'.git'));const files=Object.fromEntries(Object.entries(LISTING_OUTPUTS).map(([to,f])=>[to,fs.readFileSync(path.join(dir,f),'utf8')]));assert.equal((await pushReport(repo,{onceStudies:[]},{files,git:async(d,a)=>a[0]==='status'?'x':''})).pushed,true);for(const [to,text] of Object.entries(files))assert.equal(fs.readFileSync(path.join(repo,to),'utf8'),text);
 const no=async()=>refuse('HTTP_403'),half=world({}),dir2=tmp(),up=half.get.upbit;half.get.upbit=async p=>p==='market/all'?up(p):refuse('HTTP_403');half.get.bithumb=no;half.get.archive=no;half.get.okx=no;const r2=await runListingStudy({dir:dir2,get:half.get,now:()=>NOW});assert.equal(r2.venues.upbit,'HTTP_403');assert.equal(r2.venues.bithumb,'HTTP_403');assert.equal(lines(dir2,'binance-futures')[0].note,'ARCHIVE_HTTP_403');assert.equal(r2.btcHours,0);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir2,'info.json'),'utf8')).venues.others.errors,{'okx-spot':'HTTP_403','okx-swap':'HTTP_403'});
 await assert.rejects(runListingStudy({dir:tmp(),get:Object.fromEntries(Object.keys(half.get).map(k=>[k,no])),now:()=>NOW}),/LISTING_NOTHING/);
 const blank=world({}),b=blank.get.upbit;blank.get.upbit=async p=>p==='market/all'?b(p):[];await assert.rejects(runListingStudy({dir:tmp(),get:blank.get,now:()=>NOW}),/LISTING_MISSING upbit 31 EMPTY/);
 assert.equal(new Set(LISTING_VENUES).size,6);assert.doesNotThrow(()=>new OnceStudyJob({directory:tmp(),name:'listing-study',version:1,script:'x',outputs:LISTING_OUTPUTS}));
});
