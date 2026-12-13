import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {archiveUrl,decodeArchive,archiveReader,aggregateGateMinutes,checkArchiveOverlap} from '../gate_archives.mjs';
import {BAR,DAY,gatePage} from '../gate_history.mjs';
const asset={contract:'BTC_USDT',symbol:'BTCUSDT',multiplier:.001},start=Date.UTC(2025,11,1);
const line=(t,o=11)=>[t/1000,3000,12,14,10,o].join(',');
const data=gzipSync(line(start+BAR)+'\n'+line(start)+'\n');
test('Gate futures public monthly filenames and inverse CSV order, gzip, multiplier and corrupt data',async()=>{
 assert.equal(archiveUrl(asset.contract,'candlesticks_5m',start),'https://download.gatedata.org/futures_usdt/candlesticks_5m/202512/BTC_USDT-202512.csv.gz');
 assert.throws(()=>archiveUrl('../BTC_USDT','candlesticks_5m',start),/PATH/);
 assert.throws(()=>archiveUrl('BTC_USDT','orders',start),/PATH/);
 assert.throws(()=>decodeArchive(Buffer.from(line(start,16)),'candlesticks_5m',start),/PRICE/);
 assert.throws(()=>decodeArchive(Buffer.from('err'),'candlesticks_5m',start),/SCHEMA/);
 assert.throws(()=>decodeArchive(Buffer.from([line(start),line(start)].join('\n')),'candlesticks_5m',start),/DUPLICATE/);
 const get=async()=>{throw Error('no REST')};
 let calls=0;
 get.archive=archiveReader({now:()=>start+365*DAY,gapMs:0,fetcher:async(url,opts)=>{
  calls++;assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');assert.equal(opts.headers,undefined);return new Response(data);
 }});
 const [r,q]=await Promise.all([gatePage(get,asset,'5m',start,start+BAR),gatePage(get,asset,'5m',start+BAR,start+2*BAR)]);
 assert.equal(calls,1);assert.deepEqual(r,[[start,11,14,10,12,3,36]]);assert.equal(q[0][0],start+BAR);
});
test('5m monthly file unavailable: reaggregate strictly consecutive 1m records with no gap fill',async()=>{
 const a=Array.from({length:10},(_,i)=>line(start+i*60000));
 a.splice(7,1);
 const bytes=gzipSync(a.join('\n'));
 const get=async()=>{throw Error('no REST')};
 get.archive=archiveReader({now:()=>start+365*DAY,gapMs:0,fetcher:async url=>url.includes('candlesticks_1m')?new Response(bytes):new Response('',{status:404})});
 const rows=await gatePage(get,asset,'5m',start,start+2*BAR);
 assert.deepEqual(rows,[[start,11,14,10,12,15,180]]);
 assert.equal(aggregateGateMinutes([],BAR).length,0);assert.equal(get.archive.stats.rollups,1);
});
test('recent ranges use REST; an oversized range is split without limit or overlap',async()=>{
 let reads=0;
 const get=async(_,q)=>{
  reads++;assert.equal(q.limit,undefined);
  if(q.to-q.from>=950*300)throw Object.assign(Error('HTTP_400'),{code:'HTTP_400'});
  return [{t:q.from,v:10,o:10,h:11,l:9,c:10}];
 };
 get.archive=archiveReader({now:()=>start+9*DAY,fetcher:async()=>{throw Error('no archive')}});
 const r=await gatePage(get,asset,'5m',start,start+1998*BAR);
 assert.equal(reads,4);assert.equal(r.length,3);assert.equal(r[2][0],start+1900*BAR);
});
test('official archive and REST prices are checked on the same closed timestamps',async()=>{
 const t=Date.UTC(2026,11,1)-BAR;
 const rows=decodeArchive(gzipSync(line(t)),'candlesticks_5m',t);
 const symbol={...asset,tick:.01};
 const get=async()=>rows;
 get.archive={file:async()=>rows};
 const match=await checkArchiveOverlap(get,symbol,t+DAY);
 assert.equal(match.checked,1);assert.equal(match.maxTicks,0);
 const stale=async()=>[{...rows[0],o:11.05}];stale.archive=get.archive;
 await assert.rejects(checkArchiveOverlap(stale,symbol,t+DAY),/PRICE_DISAGREEMENT/);
});
