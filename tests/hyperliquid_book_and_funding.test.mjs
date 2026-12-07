import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
 mergeHyperliquidBooks,
 extractTopWalls,
 downsampleSnapshots,
 HyperliquidBookTracker,
} from '../hyperliquid_book.mjs';
import {
 summarizeBtcFundingRows,
 fetchBtcFundingByExchange,
} from '../btc_funding.mjs';

test('mergeHyperliquidBooks combines fine (nSigFigs=3) and wide (nSigFigs=2) levels without double-counting',()=>{
 const fine={levels:[
  [{px:'48400',sz:'10',n:5},{px:'48000',sz:'25',n:12}],
  [{px:'48500',sz:'8',n:4},{px:'49500',sz:'40',n:20}],
 ]};
 const wide={levels:[
  [{px:'48000',sz:'99',n:50},{px:'46000',sz:'60',n:30}],
  [{px:'49000',sz:'99',n:50},{px:'54200',sz:'120',n:45}],
 ]};
 const {bids,asks}=mergeHyperliquidBooks(fine,wide);
 assert.deepEqual(bids.map(x=>x.px),[48400,48000,46000]);
 assert.equal(bids[1].sz,25,'keeps fine level at 48000 without replacing with wide');
 assert.deepEqual(asks.map(x=>x.px),[48500,49500,54200]);
 assert.equal(extractTopWalls(asks,1)[0].px,54200);
});

test('HyperliquidBookTracker persists snapshots, reloads across restarts, and returns downsampled view with candles',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hl-book-'));
 let clock=Date.parse('2026-12-07T10:00:00Z');
 const mockFetcher=async(url,opt)=>{
  const body=JSON.parse(opt.body);
  if(body.type==='l2Book'){
   const px=body.nSigFigs===3?48500:54200;
   return {ok:true,json:async()=>({levels:[[{px:'48000',sz:'15',n:8}],[{px:String(px),sz:'30',n:12}]]})};
  }
  if(body.type==='metaAndAssetCtxs'){
   return {ok:true,json:async()=>([{universe:[{name:'BTC'}]},[{markPx:'48460',funding:'-0.000017',dayNtlVlm:'4650000000',openInterest:'50000'}]])};
  }
  if(body.type==='candleSnapshot'){
   return {ok:true,json:async()=>[{t:clock-300000,o:'48300',h:'48500',l:'48200',c:'48460',v:'120.5'}]};
  }
  throw Error('unexpected '+body.type);
 };
 const t1=new HyperliquidBookTracker({dir,fetcher:mockFetcher,now:()=>clock});
 await t1.tick();
 clock+=15_000;
 await t1.tick();
 const view=await t1.getView({hours:4});
 assert.equal(view.ok,true);
 assert.equal(view.mark,48460);
 assert.equal(view.funding1hPct,-0.0017);
 assert.equal(view.funding8hPct,-0.0136);
 assert.equal(view.snapshots.length,2);
 assert.equal(view.candles.length,1);

 // Reload from persisted JSONL
 const t2=new HyperliquidBookTracker({dir,fetcher:mockFetcher,now:()=>clock});
 assert.equal(t2.snapshots.length,2);
 assert.equal(downsampleSnapshots(Array.from({length:500},(_,i)=>({at:i})),50).length,50);
 fs.rmSync(dir,{recursive:true,force:true});
});

test('btc_funding normalizes 1H Hyperliquid to 8H, sorts by 24h volume descending, and tolerates failed exchanges',async()=>{
 const summary=summarizeBtcFundingRows([
  {id:'HYPERLIQUID',label:'Hyperliquid',labelKo:'하리(HL)',intervalH:1,vol24hUSD:4_600_000_000,fundingPct:-0.0017,mark:47632},
  {id:'OKX',label:'OKX',labelKo:'OKX',intervalH:8,vol24hUSD:11_400_000_000,fundingPct:-0.0085,mark:47654},
  {id:'BINGX',label:'BingX',labelKo:'빙엑스',intervalH:8,vol24hUSD:1_200_000_000,fundingPct:-0.0038,mark:47651},
 ]);
 assert.deepEqual(summary.rows.map(r=>r.id),['OKX','HYPERLIQUID','BINGX']);
 assert.equal(summary.rows[1].funding8hPct,-0.0136);
 assert.equal(summary.bias,'SHORT_CROWDED');

 const res=await fetchBtcFundingByExchange({
  force:true,
  exchanges:[
   {id:'OKX',label:'OKX',labelKo:'OKX',intervalH:8,read:async()=>({vol24hUSD:10e9,fundingPct:-0.008,mark:47650})},
   {id:'BINANCE',label:'Binance',labelKo:'바이낸스',intervalH:8,read:async()=>{throw Error('HTTP 451')}},
  ],
 });
 assert.equal(res.ok,true);
 assert.equal(res.rows.length,1);
 assert.equal(res.failed.length,1);
 assert.equal(res.failed[0].id,'BINANCE');
});

test('server & UI wiring for Hyperliquid BTC orderbook heatmap and BTC funding table',()=>{
 const server=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 assert.match(server,/pathname==='\/api\/hyperliquid-book'/);
 assert.match(server,/pathname==='\/api\/btc-funding'/);
 assert.match(html,/id="hyperliquidBookRoot"/);
 assert.match(html,/id="btcFundingRoot"/);
 assert.match(html,/src="\/hyperliquid_book_ui\.js"/);
});
