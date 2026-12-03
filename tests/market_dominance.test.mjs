import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
 parseGlobalDominance,
 appendDominanceHistory,
 computeDominanceDeltas,
 computeMarketBreadth,
 captureDominanceAnchorPrices,
 projectLiveDominance,
 mergeLiveTickers,
 computeLiveRatios,
 buildMarketDominanceReport,
 fetchGlobalDominance,
} from '../market_dominance.mjs';
import {renderDominanceHTML} from '../public/dominance_ui.js';
import {patchLiveRatiosDOM} from '../public/market_ratios_ui.js';

const NOW=1_764_000_000_000;

function sampleGlobal(btc=58.4,eth=12.1,usdt=5.2,usdc=2.3){
 return parseGlobalDominance({
  data:{
   market_cap_percentage:{btc,eth,usdt,usdc,sol:3.8,bnb:3.2},
   total_market_cap:{usd:3_250_000_000_000},
   total_volume:{usd:142_000_000_000},
   market_cap_change_percentage_24h_usd:2.45,
  },
 },NOW);
}

function makeTickers(btcPct,ethPct,altPcts){
 const rows=[
  {symbol:'BTCUSDT',priceChangePercent:String(btcPct),quoteVolume:'25000000000',lastPrice:'95000'},
  {symbol:'ETHUSDT',priceChangePercent:String(ethPct),quoteVolume:'12000000000',lastPrice:'3400'},
  // Should be excluded from alt breadth:
  {symbol:'USDCUSDT',priceChangePercent:'0.01',quoteVolume:'900000000',lastPrice:'1'},
  {symbol:'BTCDOMUSDT',priceChangePercent:'3.5',quoteVolume:'50000000',lastPrice:'3000'},
  {symbol:'TINYUSDT',priceChangePercent:'80.0',quoteVolume:'100000',lastPrice:'0.01'},
 ];
 altPcts.forEach((pct,i)=>{
  rows.push({
   symbol:`ALT${i+1}USDT`,
   priceChangePercent:String(pct),
   quoteVolume:String(30_000_000-i*1_000_000),
   lastPrice:'1.5',
  });
 });
 return rows;
}

test('parseGlobalDominance computes BTC.D, ETH.D, SOL.D, USDT.D, Stable.D, and pure Alt OTHERS.D accurately',()=>{
 const g=sampleGlobal(58.4,12.1,5.2,2.3);
 assert.equal(g.btcDomPct,58.4);
 assert.equal(g.ethDomPct,12.1);
 assert.equal(g.solDomPct,3.8);
 assert.equal(g.usdtDomPct,5.2);
 assert.equal(g.stableDomPct,7.5);
 assert.equal(g.otherStableDomPct,2.3);
 assert.equal(g.altDomPct,22.0);
 assert.equal(g.otherAltDomPct,18.2);
 assert.equal(g.exBtcDomPct,34.1);
 assert.equal(g.totalMcapUSD,3_250_000_000_000);
 assert.equal(g.mcapChange24hPct,2.45);
 assert.equal(parseGlobalDominance({data:{}}),null);
 assert.equal(parseGlobalDominance(null),null);
});

test('appendDominanceHistory deduplicates <9m updates and prunes snapshots older than 7 days',()=>{
 const oldPoint={at:NOW-8*86400000,btcDomPct:55,ethDomPct:13,solDomPct:3.5,usdtDomPct:5.5,stableDomPct:8,altDomPct:24};
 const recentPoint={at:NOW-30*60000,btcDomPct:57,ethDomPct:12.5,solDomPct:3.7,usdtDomPct:5.3,stableDomPct:7.5,altDomPct:23};
 const h1=appendDominanceHistory([oldPoint,recentPoint],{at:NOW-25*60000,btcDomPct:57.2,ethDomPct:12.4,solDomPct:3.75,usdtDomPct:5.25,stableDomPct:7.5,altDomPct:22.9});
 assert.equal(h1.length,1,'pruned >7d point and replaced <9m point in-place');
 assert.equal(h1[0].btcDomPct,57.2);
 assert.equal(h1[0].solDomPct,3.75);
 assert.equal(h1[0].usdtDomPct,5.25);
 const h2=appendDominanceHistory(h1,{at:NOW,btcDomPct:58.0,ethDomPct:12.1,solDomPct:3.8,usdtDomPct:5.2,stableDomPct:7.5,altDomPct:22.4});
 assert.equal(h2.length,2,'appended new point after >=9m gap');
});

test('computeDominanceDeltas prefers 24h reference and falls back to >=1h window',()=>{
 const current={at:NOW,btcDomPct:59.0,ethDomPct:11.8,solDomPct:4.1,usdtDomPct:4.9,stableDomPct:7.2,altDomPct:22.0};
 const history24h=[
  {at:NOW-26*3600000,btcDomPct:57.5,ethDomPct:12.2,solDomPct:3.7,usdtDomPct:5.3,stableDomPct:7.5,altDomPct:22.8},
  {at:NOW-24*3600000,btcDomPct:58.2,ethDomPct:12.0,solDomPct:3.8,usdtDomPct:5.2,stableDomPct:7.4,altDomPct:22.4},
  {at:NOW-2*3600000,btcDomPct:58.8,ethDomPct:11.9,solDomPct:4.0,usdtDomPct:5.0,stableDomPct:7.3,altDomPct:22.0},
 ];
 const d24=computeDominanceDeltas(current,history24h);
 assert.equal(d24.is24h,true);
 assert.equal(d24.windowHours,24);
 assert.equal(d24.btcDomDelta,0.8);
 assert.equal(d24.solDomDelta,0.3);
 assert.equal(d24.usdtDomDelta,-0.3);
 assert.equal(d24.altDomDelta,-0.4);

 const shortHistory=[{at:NOW-3*3600000,btcDomPct:58.5,ethDomPct:12.0,solDomPct:3.9,usdtDomPct:5.1,stableDomPct:7.3,altDomPct:22.2}];
 const dShort=computeDominanceDeltas(current,shortHistory);
 assert.equal(dShort.is24h,false);
 assert.equal(dShort.windowHours,3);
 assert.equal(dShort.btcDomDelta,0.5);
 assert.equal(dShort.solDomDelta,0.2);
 assert.equal(dShort.usdtDomDelta,-0.2);

 assert.equal(computeDominanceDeltas(current,[{at:NOW-20*60000,btcDomPct:58.9}]),null);
});

test('computeMarketBreadth filters stables/indices/low-volume pairs and computes relative stats',()=>{
 const tickers=[
  ...makeTickers(4.0,1.0,[-2,-1,0,1,2,3]),
  {symbol:'SOLUSDT',priceChangePercent:'6.0',quoteVolume:'5000000000',lastPrice:'240'},
 ];
 const b=computeMarketBreadth(tickers);
 assert.ok(b);
 // ETHUSDT + SOLUSDT + 6 ALT pairs = 8 alts (TINYUSDT, USDCUSDT, BTCDOMUSDT excluded)
 assert.equal(b.sampleCount,8);
 assert.equal(b.btcPct24h,4);
 assert.equal(b.ethPct24h,1);
 assert.equal(b.solPct24h,6);
 assert.ok(b.solBtcPct24h>0);
 assert.equal(b.altMedianPct24h,1);
 assert.equal(b.altSpreadPct,-3);
 assert.equal(b.altBeatBtcPct,12.5);
 assert.ok(b.ethBtcPct24h<0);
 assert.equal(b.topAlts[0].symbol,'SOLUSDT');
 assert.equal(b.bottomAlts[0].symbol,'ALT1USDT');
});

test('buildMarketDominanceReport classifies all 5 regimes and distinguishes offensive vs defensive BTC dominance',()=>{
 const g=sampleGlobal(60.2,11.5,7.3,1.0);
 const histUp=[{at:NOW-24*3600000,btcDomPct:59.1,ethDomPct:12.0,stableDomPct:7.3,altDomPct:21.6}];
 const histDown=[{at:NOW-24*3600000,btcDomPct:61.3,ethDomPct:11.0,stableDomPct:7.3,altDomPct:20.4}];

 // 1. BTC_STRONG (offensive rally)
 const btcRally=buildMarketDominanceReport({global:g,history:histUp,tickers:makeTickers(5.5,1.0,[-1,-0.5,0.2,0.5,1.0,1.2]),now:NOW});
 assert.equal(btcRally.regime,'BTC_STRONG');
 assert.equal(btcRally.tone,'btc-strong');
 assert.ok(btcRally.score<=-45);
 assert.match(btcRally.phaseKo,/상승장 BTC 단독 주도/);

 // 2. BTC_STRONG (defensive risk-off drop)
 const btcDef=buildMarketDominanceReport({global:g,history:histUp,tickers:makeTickers(-1.5,-4.5,[-7,-6,-5.5,-5,-4.8,-4]),now:NOW});
 assert.equal(btcDef.regime,'BTC_STRONG');
 assert.match(btcDef.phaseKo,/하락장 BTC 방어/);

 // 3. BTC_LEAD (moderate BTC outperformance)
 const btcLead=buildMarketDominanceReport({global:g,history:[],tickers:makeTickers(2.0,1.4,[0.8,1.0,1.2,1.5,2.2,2.4]),now:NOW});
 assert.equal(btcLead.regime,'BTC_LEAD');
 assert.ok(btcLead.score>-45&&btcLead.score<=-15);

 // 4. NEUTRAL
 const neutral=buildMarketDominanceReport({global:g,history:[],tickers:makeTickers(1.0,1.05,[0.6,0.8,0.9,1.1,1.2,1.3]),now:NOW});
 assert.equal(neutral.regime,'NEUTRAL');
 assert.ok(neutral.score>-15&&neutral.score<15);

 // 5. ALT_LEAD (moderate altcoin outperformance)
 const altLead=buildMarketDominanceReport({global:g,history:[],tickers:makeTickers(1.0,1.6,[0.4,0.7,1.4,1.7,2.0,2.2]),now:NOW});
 assert.equal(altLead.regime,'ALT_LEAD');
 assert.ok(altLead.score>=15&&altLead.score<45);

 // 6. ALT_STRONG
 const altSeason=buildMarketDominanceReport({global:g,history:histDown,tickers:makeTickers(1.2,5.5,[4.5,5.2,6.0,7.5,8.2,9.0]),now:NOW});
 assert.equal(altSeason.regime,'ALT_STRONG');
 assert.equal(altSeason.tone,'alt-strong');
 assert.ok(altSeason.score>=45);
 assert.match(altSeason.phaseKo,/알트 순환매 강세/);
});

test('buildMarketDominanceReport degrades gracefully when CoinGecko is unavailable or tickers are pending',()=>{
 const noGlobal=buildMarketDominanceReport({
  global:null,
  history:[],
  tickers:makeTickers(0.2,4.0,[3.5,4.2,5.1,6.0,7.2]),
  now:NOW,
  globalError:'CoinGecko HTTP 429 (요청 한도 초과)',
 });
 assert.equal(noGlobal.ok,true);
 assert.equal(noGlobal.regime,'ALT_STRONG');
 assert.equal(noGlobal.global,null);
 assert.match(noGlobal.globalError,/429/);

 const onlyGlobal=buildMarketDominanceReport({global:sampleGlobal(),history:[],tickers:[],now:NOW});
 assert.equal(onlyGlobal.ok,true);
 assert.equal(onlyGlobal.regime,'UNAVAILABLE');
 assert.match(onlyGlobal.summaryKo,/BTC\.D 58\.4%/);
});

test('fetchGlobalDominance parses CoinGecko response, sends optional demo key, and surfaces HTTP 429',async()=>{
 let seenHeaders=null;
 const ok=await fetchGlobalDominance({
  apiKey:'demo-key-123',
  fetcher:async(_url,opts)=>{
   seenHeaders=opts.headers;
   return {
    ok:true,
    status:200,
    json:async()=>({data:{market_cap_percentage:{btc:57.5,eth:12.5,usdt:6.0}}}),
   };
  },
 });
 assert.equal(seenHeaders['x-cg-demo-api-key'],'demo-key-123');
 assert.equal(ok.btcDomPct,57.5);
 assert.equal(ok.altDomPct,24.0);

 await assert.rejects(
  ()=>fetchGlobalDominance({fetcher:async()=>({ok:false,status:429})}),
  /HTTP 429/
 );
});

test('renderDominanceHTML renders regime summary, stack bar, gauge, movers, and escapes error strings',()=>{
 const loadingHtml=renderDominanceHTML(null);
 assert.match(loadingHtml,/시장 주도권 조회 중/);

 const report=buildMarketDominanceReport({
  global:sampleGlobal(58.4,12.1,5.2,2.3),
  history:[{at:NOW-24*3600000,btcDomPct:57.8,ethDomPct:12.3,stableDomPct:7.5,altDomPct:22.4}],
  tickers:makeTickers(3.2,0.8,[-1.5,-0.5,0.2,0.9,1.2,2.0]),
  now:NOW,
  globalError:'<script>alert(1)</script>',
 });
 const html=renderDominanceHTML(report);
 assert.match(html,/dom-badge btc-strong/);
 assert.match(html,/BTC\.D <b>58\.4%<\/b>/);
 assert.match(html,/SOL\.D <b>3\.8%<\/b>/);
 assert.match(html,/USDT\.D <b>5\.2%<\/b>/);
 assert.match(html,/알트\.D <b>22\.0%<\/b>/);
 assert.match(html,/seg-sol/);
 assert.match(html,/seg-usdt/);
 assert.match(html,/dom-stack/);
 assert.match(html,/dom-gauge-dot/);
 assert.match(html,/data-dom-refresh="1"/);
 assert.doesNotMatch(html,/<script>/);
 assert.match(html,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('server.mjs, public/index.html, and public/styles.css wire the market dominance indicator cleanly',()=>{
 const root=path.resolve(import.meta.dirname,'..');
 const serverSrc=fs.readFileSync(path.join(root,'server.mjs'),'utf8');
 const htmlSrc=fs.readFileSync(path.join(root,'public/index.html'),'utf8');
 const cssSrc=fs.readFileSync(path.join(root,'public/styles.css'),'utf8');

 assert.match(serverSrc,/from '\.\/market_dominance\.mjs'/);
 assert.match(serverSrc,/pathname==='\/api\/market-dominance'&&req\.method==='GET'/);
 assert.match(serverSrc,/refreshGlobalDominance/);
 assert.match(htmlSrc,/id="dominanceBar"/);
 assert.match(htmlSrc,/src="\/dominance_ui\.js"/);
 assert.match(cssSrc,/\.dom-bar\{/);
 assert.match(cssSrc,/\.dom-stack\{/);
 assert.match(cssSrc,/\.dom-gauge-track\{/);
 assert.match(serverSrc,/broadcastDominance/);
 assert.match(serverSrc,/event: dominance\\ndata:/);
 const appSrc=fs.readFileSync(path.join(root,'public/app.js'),'utf8');
 const domUiSrc=fs.readFileSync(path.join(root,'public/dominance_ui.js'),'utf8');
 const mrUiSrc=fs.readFileSync(path.join(root,'public/market_ratios_ui.js'),'utf8');
 const hudSrc=fs.readFileSync(path.join(root,'public/mini_hud.js'),'utf8');
 assert.match(appSrc,/addEventListener\('dominance'/);
 assert.match(domUiSrc,/signal-lab:dominance/);
 assert.match(mrUiSrc,/signal-lab:dominance/);
 assert.match(hudSrc,/addEventListener\('dominance'/);
});

test('projectLiveDominance marks CoinGecko anchor to live WebSocket quotes in real time while keeping static snapshots exact',()=>{
 const anchor=sampleGlobal(58.4,12.1,5.2,2.3);
 const initQuotes=new Map([
  ['BTCUSDT',{symbol:'BTCUSDT',price:100000,quoteVolume:30e9}],
  ['ETHUSDT',{symbol:'ETHUSDT',price:3500,quoteVolume:15e9}],
  ['SOLUSDT',{symbol:'SOLUSDT',price:200,quoteVolume:6e9}],
  ['XRPUSDT',{symbol:'XRPUSDT',price:2.0,quoteVolume:4e9}],
  ['DOGEUSDT',{symbol:'DOGEUSDT',price:0.4,quoteVolume:3e9}],
 ]);
 const anchorPrices=captureDominanceAnchorPrices(initQuotes,{now:NOW});
 assert.equal(anchorPrices.btc,100000);
 assert.equal(anchorPrices.alts.length,2);

 // 1) Identical prices -> returns exact anchor unchanged
 const unchanged=projectLiveDominance(anchor,anchorPrices,initQuotes,{now:NOW+3000});
 assert.strictEqual(unchanged,anchor);

 // 2) Crash scenario: BTC -5%, ETH -8%, SOL -10%, Alts -10%, stables stay $1 -> USDT.D & BTC.D rise, Alt.D & totalMcap drop
 const crashQuotes=new Map([
  ['BTCUSDT',{symbol:'BTCUSDT',price:95000,open24h:100000,quoteVolume:30e9}],
  ['ETHUSDT',{symbol:'ETHUSDT',price:3220,open24h:3500,quoteVolume:15e9}],
  ['SOLUSDT',{symbol:'SOLUSDT',price:180,open24h:200,quoteVolume:6e9}],
  ['XRPUSDT',{symbol:'XRPUSDT',price:1.8,open24h:2.0,quoteVolume:4e9}],
  ['DOGEUSDT',{symbol:'DOGEUSDT',price:0.36,open24h:0.4,quoteVolume:3e9}],
 ]);
 const crashed=projectLiveDominance(anchor,anchorPrices,crashQuotes,{now:NOW+5000});
 assert.equal(crashed.liveEstimated,true);
 assert.equal(crashed.anchorAt,NOW);
 assert.ok(crashed.usdtDomPct>anchor.usdtDomPct,`USDT.D rises in crash: ${crashed.usdtDomPct} > ${anchor.usdtDomPct}`);
 assert.ok(crashed.btcDomPct>anchor.btcDomPct,`BTC.D rises when alts fall harder: ${crashed.btcDomPct} > ${anchor.btcDomPct}`);
 assert.ok(crashed.altDomPct<anchor.altDomPct,`Alt.D drops in crash: ${crashed.altDomPct} < ${anchor.altDomPct}`);
 assert.ok(crashed.totalMcapUSD<anchor.totalMcapUSD,'Total market cap shrinks proportionally');
 const sum=+(crashed.btcDomPct+crashed.ethDomPct+crashed.stableDomPct+crashed.altDomPct).toFixed(2);
 assert.ok(Math.abs(sum-100)<=0.05,`shares sum ~100%, got ${sum}`);

 // HTML renders live-estimated source label
 const html=renderDominanceHTML(buildMarketDominanceReport({global:crashed,history:[],tickers:mergeLiveTickers([],crashQuotes),now:NOW+5000}));
 assert.match(html,/CoinGecko 앵커 · 실시간 시세 반영/);
});

test('mergeLiveTickers, computeLiveRatios, and patchLiveRatiosDOM update live breadth and ratio cards in-place',()=>{
 const raw=[
  {symbol:'BTCUSDT',lastPrice:'100000',priceChangePercent:'1.00',quoteVolume:'20000000000'},
  {symbol:'ETHUSDT',lastPrice:'3500',priceChangePercent:'0.50',quoteVolume:'10000000000'},
 ];
 const quotes=new Map([
  ['BTCUSDT',{symbol:'BTCUSDT',price:95000,open24h:100000,quoteVolume:25e9}],
  ['ETHUSDT',{symbol:'ETHUSDT',price:3325,quoteVolume:12e9}], // no open24h -> derived from raw
  ['SOLUSDT',{symbol:'SOLUSDT',price:190,open24h:200,quoteVolume:5e9}],
 ]);
 const merged=mergeLiveTickers(raw,quotes);
 const bySym=Object.fromEntries(merged.map(r=>[r.symbol,r]));
 assert.equal(Number(bySym.BTCUSDT.priceChangePercent),-5);
 assert.ok(Number(bySym.ETHUSDT.priceChangePercent)<-4.4);
 assert.equal(Number(bySym.SOLUSDT.priceChangePercent),-5);

 const lr=computeLiveRatios(quotes);
 assert.ok(Math.abs(lr.ETHBTC.price-3325/95000)<1e-6);
 assert.ok(Math.abs(lr.SOLBTC.price-190/95000)<1e-6);
 assert.ok(Math.abs(lr.SOLETH.price-190/3325)<1e-6);

 // Minimal mock DOM host for patchLiveRatiosDOM
 const els={
  btcP:{textContent:''},btcN:{textContent:''},ethD:{textContent:''},
  ebP:{textContent:''},ebN:{textContent:''},ebI:{textContent:''},
  up:{textContent:''},
 };
 const host={
  querySelector(sel){
   if(sel==='[data-mr-key="BTC.D"]')return {querySelector:s=>s==='[data-mr-price]'?els.btcP:s==='[data-mr-now]'?els.btcN:s==='[data-mr-eth]'?els.ethD:null};
   if(sel==='[data-mr-key="ETHBTC"]')return {querySelector:s=>s==='[data-mr-price]'?els.ebP:s==='[data-mr-now]'?els.ebN:s==='[data-mr-inv]'?els.ebI:null};
   if(sel==='[data-mr-updated]')return els.up;
   return null;
  },
 };
 patchLiveRatiosDOM(host,{updatedAt:NOW,global:{btcDomPct:59.12,ethDomPct:11.84},liveRatios:lr});
 assert.equal(els.btcP.textContent,'59.12%');
 assert.equal(els.btcN.textContent,'59.12%');
 assert.equal(els.ethD.textContent,'11.84%');
 assert.equal(els.ebP.textContent,'0.03500');
 assert.match(els.up.textContent,/KST$/);
});

