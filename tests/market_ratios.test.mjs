import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
 RATIO_PAIRS,RATIO_INTERVALS,DOMINANCE_CANDLE_MAX_ROWS,tradingViewUrl,ratioTickSize,trendOf,supportResistance,buildRatioCard,
 appendDominanceCandle,seedDominanceCandles,dominanceKlines,buildDominanceCard,buildLiveMomentumLeader,buildRelativeStrengthLeader,buildMarketRatiosReport,marketRatiosSummary,MarketRatioReader,
} from '../market_ratios.mjs';
import {fourHourTrend} from '../scalp_reversal.mjs';
import {buildReport} from '../reports_push.mjs';
import {renderMarketRatiosHTML,renderRatioCard,sparklineSVG,fmtRatio,patchLiveRatiosDOM} from '../public/market_ratios_ui.js';
import {syntheticKlines} from './fixtures/market_ratios_data.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const H=3600000,D=24*H;
const NOW=Date.UTC(2026,11,1,9,30);
const ETH=RATIO_PAIRS.find(p=>p.symbol==='ETHBTC');
const bars=(o={})=>({
 h1:syntheticKlines({now:NOW,count:300,start:0.035,drift:0.0003,seed:2,...o.h1}),
 h4:syntheticKlines({now:NOW,intervalMs:4*H,count:541,start:0.03,drift:0.0002,seed:5,...o.h4}),
 d1:syntheticKlines({now:NOW,intervalMs:D,count:300,start:0.05,drift:-0.001,seed:9,...o.d1}),
});
const domRows=(days,{from=NOW-days*D,step=15*60000}={})=>{let rows=[];for(let t=from;t<=NOW;t+=step)rows=appendDominanceCandle(rows,{at:t,btcDomPct:58+Math.sin(t/3e7)+(t-from)/D*0.02,ethDomPct:12+Math.cos(t/4e7)*0.3});return rows};

test('pairs are the real Binance spot ratio symbols with inverse labels and TradingView links',()=>{
 assert.deepEqual(RATIO_PAIRS.map(p=>p.symbol),['ETHBTC','SOLBTC','SOLETH']);
 assert.deepEqual(RATIO_PAIRS.map(p=>p.inverseLabel),['BTC/ETH','BTC/SOL','ETH/SOL']);
 assert.equal(tradingViewUrl('CRYPTOCAP:BTC.D'),'https://www.tradingview.com/chart/?symbol=CRYPTOCAP:BTC.D');
 assert.equal(tradingViewUrl('BINANCE:SOLETH'),'https://www.tradingview.com/chart/?symbol=BINANCE:SOLETH');
 assert.equal(tradingViewUrl('A&B"<x>'),'https://www.tradingview.com/chart/?symbol=A%26B%22%3Cx%3E');
 // 1H / 1D: 300 candles (200 closed for the trend), 4H: 541 (zoneBook reads up to 540 closed 4H candles).
 assert.deepEqual(Object.fromEntries(Object.entries(RATIO_INTERVALS).map(([k,v])=>[k,v.limit])),{'1h':300,'4h':541,'1d':300});
});

test('ratioTickSize gives a plain decimal grid about 6 digits below the price',()=>{
 assert.equal(ratioTickSize(0.035),'0.0000001');
 assert.equal(ratioTickSize(0.0021),'0.00000001');
 assert.equal(ratioTickSize(58.4),'0.0001');
 assert.equal(ratioTickSize(250000),'1');
 assert.equal(ratioTickSize(0),null);
});

test('trendOf is the 4H strategy rule (fourHourTrend) on closed candles of any timeframe, with its EMA reason',()=>{
 const {h1,d1}=bars();
 const up=trendOf(h1,NOW),down=trendOf(d1,NOW);
 assert.equal(up.trend,fourHourTrend(h1,NOW));assert.equal(up.trend,'up');assert.equal(up.labelKo,'상승');
 assert.equal(up.reasonKo,'EMA100>EMA200 · 종가 EMA200 위');
 assert.equal(down.trend,'down');assert.equal(down.labelKo,'하락');
 assert.equal(up.closedBars,299,'the candle still open at NOW is not used');
 // The open candle cannot change the verdict, however far it moves.
 const wild=h1.map((r,i)=>i===h1.length-1?[r[0],r[1],'1','0.000001','0.000002',r[5],r[6]]:r);
 assert.deepEqual(trendOf(wild,NOW),up);
 const flat=syntheticKlines({now:NOW,count:300,start:0.035,drift:0,wave:0,seed:4});
 assert.equal(trendOf(flat,NOW).trend,fourHourTrend(flat,NOW));
 const few=trendOf(h1.slice(-120),NOW);
 assert.equal(few.trend,null);assert.equal(few.labelKo,'자료 부족');assert.match(few.reasonKo,/119\/200/);
});

test('ratio card: current value, inverse, 24h change, 1H/4H/1D trends, up to 3 supports below and 3 resistances above',()=>{
 const b=bars(),c=buildRatioCard(ETH,{...b,now:NOW,fetchedAt:NOW});
 assert.equal(c.ok,true);assert.equal(c.kind,'RATIO');assert.equal(c.label,'ETH/BTC');assert.equal(c.inverseLabel,'BTC/ETH');
 const last=Number(b.h1.at(-1)[4]);
 assert.ok(Math.abs(c.price-last)/last<1e-6);
 assert.ok(Math.abs(c.inverse-1/last)*last<1e-6,'BTC/ETH = 1 / ETHBTC');
 const ref=Number(b.h1.at(-26)[4]);// the hourly candle that closed 24 h before NOW (NOW is 30 min into the open candle)
 assert.ok(Math.abs(c.change24hPct-(last/ref-1)*100)<1e-3);
 assert.deepEqual(Object.keys(c.trends),['1h','4h','1d']);
 assert.equal(c.trends['1h'].trend,fourHourTrend(b.h1,NOW));
 assert.equal(c.trends['4h'].trend,fourHourTrend(b.h4,NOW));
 assert.equal(c.trends['1d'].trend,fourHourTrend(b.d1,NOW));
 assert.ok(c.supports.length>=1&&c.supports.length<=3);assert.ok(c.resistances.length>=1&&c.resistances.length<=3);
 for(const s of c.supports)assert.ok(s.high<c.price,'support below the price');
 for(const r of c.resistances)assert.ok(r.low>c.price,'resistance above the price');
 for(const side of [c.supports,c.resistances])for(let i=1;i<side.length;i++)assert.ok(side[i].distPct>=side[i-1].distPct,'nearest first');
 assert.ok([...c.supports,...c.resistances].some(l=>l.kind==='ZONE'&&/^(4H|1D) 매물대$/.test(l.sourceKo)),'4H / 1D volume zones (zoneBook) are used');
 assert.ok([...c.supports,...c.resistances].every(l=>['ZONE','SWING'].includes(l.kind)));
 assert.equal(c.tvUrl,'https://www.tradingview.com/chart/?symbol=BINANCE:ETHBTC');
 assert.equal(c.spark.length,48);
});

test('supportResistance skips a level within 0.3 % of one already listed and falls back to swing pivots without volume',()=>{
 const b=bars(),price=Number(b.h1.at(-1)[4]);
 const sr=supportResistance({...b,price,symbol:'ETHBTC',now:NOW});
 for(const side of [sr.supports,sr.resistances])for(let i=0;i<side.length;i++)for(let j=0;j<i;j++){
  const a=side[i],o=side[j];assert.ok(!(a.low<=o.high*1.003&&o.low<=a.high*1.003),'no overlapping levels');
 }
 const swingOnly=supportResistance({...b,price,symbol:'ETHBTC',now:NOW,useZones:false});
 assert.ok([...swingOnly.supports,...swingOnly.resistances].every(l=>l.kind==='SWING'));
 assert.deepEqual(supportResistance({price:0}),{supports:[],resistances:[],inside:[]});
});

test('a ratio pair without data shows 조회 실패 only',()=>{
 const c=buildRatioCard(RATIO_PAIRS[2],{h1:null,h4:null,d1:null,now:NOW,error:'Binance HTTP 400: 공개 조회 일시 보류'});
 assert.equal(c.ok,false);assert.equal(c.errorKo,'조회 실패');assert.equal(c.tvUrl,'https://www.tradingview.com/chart/?symbol=BINANCE:SOLETH');
 assert.deepEqual(c.supports,[]);assert.equal(c.trends,null);
});

test('own dominance record: one OHLC row per UTC hour, size cap, no rewriting older hours',()=>{
 const t0=Date.UTC(2026,10,30,5,0);
 let rows=appendDominanceCandle([],{at:t0+60000,btcDomPct:58,ethDomPct:12});
 rows=appendDominanceCandle(rows,{at:t0+20*60000,btcDomPct:58.6,ethDomPct:11.8});
 rows=appendDominanceCandle(rows,{at:t0+40*60000,btcDomPct:57.9,ethDomPct:12.2});
 rows=appendDominanceCandle(rows,{at:t0+55*60000,btcDomPct:58.2,ethDomPct:12.1});
 assert.deepEqual(rows,[[t0,58,58.6,57.9,58.2,12,12.2,11.8,12.1,4]]);
 rows=appendDominanceCandle(rows,{at:t0+H+5,btcDomPct:58.3,ethDomPct:null});
 assert.equal(rows.length,2);assert.deepEqual(rows[1].slice(0,5),[t0+H,58.3,58.3,58.3,58.3]);assert.equal(rows[1][5],null);
 assert.deepEqual(appendDominanceCandle(rows,{at:t0-H,btcDomPct:50}),rows,'older sample ignored');
 assert.deepEqual(appendDominanceCandle(rows,{at:t0+2*H,btcDomPct:0}),rows,'invalid sample ignored');
 let many=[];for(let i=0;i<30;i++)many=appendDominanceCandle(many,{at:t0+i*H,btcDomPct:50+i},{maxRows:10});
 assert.equal(many.length,10);assert.equal(many[0][0],t0+20*H);
 assert.equal(DOMINANCE_CANDLE_MAX_ROWS,7200);
 // 300 days of hourly rows stay under 1 MB as written to disk.
 let big=[];for(let i=0;i<DOMINANCE_CANDLE_MAX_ROWS+50;i++)big.push([t0+i*H,58.12,58.34,57.98,58.21,12.11,12.23,12.01,12.15,4]);
 big=appendDominanceCandle(big,{at:t0+(DOMINANCE_CANDLE_MAX_ROWS+60)*H,btcDomPct:58});
 assert.equal(big.length,DOMINANCE_CANDLE_MAX_ROWS);assert.ok(JSON.stringify({v:1,rows:big}).length<1_000_000);
});

test('seedDominanceCandles fills hours from the 7-day dominance-history.json points without replacing recorded hours',()=>{
 const t0=Date.UTC(2026,10,24,0,0);
 const history=[];for(let t=t0;t<t0+7*D;t+=15*60000)history.push({at:t,btcDomPct:58+(t-t0)/D*0.1,ethDomPct:12});
 const recorded=[[t0+7*D-H,60,60,60,60,12,12,12,12,1]];
 const seeded=seedDominanceCandles(history,recorded);
 assert.equal(seeded.length,7*24);
 assert.deepEqual(seeded.at(-1),recorded[0],'recorded hour kept');
 for(let i=1;i<seeded.length;i++)assert.ok(seeded[i][0]>seeded[i-1][0]);
 assert.equal(seedDominanceCandles([],recorded),recorded);
});

test('dominanceKlines aggregates 1H rows into UTC 4H / 1D candles',()=>{
 const t0=Date.UTC(2026,10,30,0,0);
 const rows=[0,1,2,3,4].map(i=>[t0+i*H,58+i,58.5+i,57.5+i,58.2+i,12,12,12,12,1]);
 assert.deepEqual(dominanceKlines(rows,'btc',4*H),[[t0,58,61.5,57.5,61.2,0,t0+4*H-1],[t0+4*H,62,62.5,61.5,62.2,0,t0+8*H-1]]);
 assert.equal(dominanceKlines(rows,'eth',D).length,1);
});

test('BTC.D card: CoinGecko value, 24h %p change, own-record trend and swing levels; honest 기록 쌓는 중',()=>{
 const g={at:NOW,btcDomPct:58.42,ethDomPct:12.08},deltas={btcDomDelta:0.31,ethDomDelta:-0.12,windowHours:24};
 const week=buildDominanceCard({global:g,deltas,candles:domRows(7),now:NOW,fetchedAt:NOW});
 assert.equal(week.ok,true);assert.equal(week.price,58.42);assert.equal(week.change24hPoint,0.31);assert.equal(week.eth.price,12.08);
 assert.equal(week.tvUrl,'https://www.tradingview.com/chart/?symbol=CRYPTOCAP:BTC.D');
 assert.match(week.sourceKo,/CoinGecko 기준 · TradingView BTC\.D와 소폭 다를 수 있음/);
 assert.equal(week.history.days,7);
 for(const k of ['1h','4h','1d']){assert.equal(week.trends[k].trend,null);assert.equal(week.trends[k].labelKo,'기록 쌓는 중')}
 assert.match(week.trends['1h'].reasonKo,/^7일 \/ 약 9일 필요/);
 assert.match(week.trends['1d'].reasonKo,/약 200일 필요/);
 const ten=buildDominanceCard({global:g,deltas,candles:domRows(10),now:NOW});
 assert.ok(['up','down','range'].includes(ten.trends['1h'].trend),'200 closed hourly rows give the 1H trend');
 assert.equal(ten.trends['4h'].labelKo,'기록 쌓는 중');
 for(const s of ten.supports)assert.ok(s.high<58.42);for(const r of ten.resistances)assert.ok(r.low>58.42);
 assert.ok([...ten.supports,...ten.resistances].every(l=>l.kind==='SWING'),'no volume: swing pivots only');
 // No point history for the delta: the own record's hourly close 24 h ago.
 const rows=domRows(3),ref=[...rows].reverse().find(r=>r[0]+H<=NOW-D);
 const own=buildDominanceCard({global:g,deltas:null,candles:rows,now:NOW});
 assert.equal(own.change24hPoint,+(58.42-ref[4]).toPrecision(4));assert.equal(own.changeWindowHours,24.5);
 assert.equal(own.eth.change24hPoint,+(12.08-ref[8]).toPrecision(4));
 const fail=buildDominanceCard({global:null,candles:domRows(3),now:NOW,error:'CoinGecko HTTP 429 (요청 한도 초과)'});
 assert.equal(fail.ok,false);assert.equal(fail.errorKo,'조회 실패');
});

test('MarketRatioReader caches per interval, keeps the last rows 30 min on failure, never throws',async()=>{
 let now=NOW,calls=[],fail=new Set();
 const b=bars();
 const reader=new MarketRatioReader({now:()=>now,fetchRows:async(symbol,interval,limit)=>{
  calls.push(`${symbol}|${interval}|${limit}`);
  if(fail.has(symbol))throw Error('Binance HTTP 400: 공개 조회 일시 보류');
  return interval==='1h'?b.h1:interval==='4h'?b.h4:b.d1}});
 fail.add('SOLETH');
 const first=await reader.cards();
 assert.deepEqual(first.map(c=>[c.symbol,c.ok]),[['ETHBTC',true],['SOLBTC',true],['SOLETH',false]]);
 assert.equal(first[2].errorKo,'조회 실패');
 assert.ok(calls.includes('ETHBTC|4h|541')&&calls.includes('ETHBTC|1d|300')&&calls.includes('ETHBTC|1h|300'));
 const n=calls.length;
 now+=30000;await reader.cards();
 assert.equal(calls.length,n,'all cached within 60 s (failures retried after 60 s)');
 now+=40000;await reader.cards();
 assert.deepEqual(calls.slice(n).sort(),['ETHBTC|1h|300','SOLBTC|1h|300','SOLETH|1d|300','SOLETH|1h|300','SOLETH|4h|541'].sort(),'only 1H refreshed (+ failed retried)');
 fail.add('ETHBTC');now+=5*60000;
 const stale=await reader.cards();
 assert.equal(stale[0].ok,true);assert.equal(stale[0].stale,true);
 now+=31*60000;
 const gone=await reader.cards();
 assert.equal(gone[0].ok,false);assert.equal(gone[0].errorKo,'조회 실패');
 assert.throws(()=>new MarketRatioReader({}),/MARKET_RATIO_FETCH_REQUIRED/);
});

test('report summary for latest.json: values, inverse, trends and levels, no secret-looking fields',()=>{
 const b=bars();
 const rep=buildMarketRatiosReport({now:NOW,dominance:buildDominanceCard({global:{at:NOW,btcDomPct:58.42,ethDomPct:12.08},deltas:{btcDomDelta:.3,windowHours:24},candles:domRows(10),now:NOW}),
  ratios:[buildRatioCard(RATIO_PAIRS[0],{...b,now:NOW}),buildRatioCard(RATIO_PAIRS[1],{...b,now:NOW}),buildRatioCard(RATIO_PAIRS[2],{now:NOW,error:'x'})]});
 assert.equal(rep.readOnly,true);assert.deepEqual(rep.cards.map(c=>c.key),['BTC.D','ETHBTC','SOLBTC','SOLETH']);
 const sum=marketRatiosSummary(rep);
 assert.equal(sum.cards.length,4);
 assert.equal(sum.cards[0].value,58.42);assert.equal(sum.cards[0].change24hPoint,.3);assert.equal(sum.cards[0].historyDays,10);assert.equal(sum.cards[0].ethD,12.08);
 assert.equal(sum.cards[1].inverseLabel,'BTC/ETH');assert.ok(sum.cards[1].inverse>0);
 assert.deepEqual(Object.keys(sum.cards[1].trend),['1h','4h','1d']);
 assert.ok(sum.cards[1].supports.length>=1);
 assert.deepEqual(sum.cards[3],{key:'SOLETH',label:'SOL/ETH',error:'조회 실패'});
 assert.ok(!('spark' in sum.cards[1]));
 const report=buildReport({readiness:null,insights:null,marketRatios:sum,now:NOW});
 assert.deepEqual(report.marketRatios,sum);
 assert.equal(buildReport({readiness:null,insights:null,now:NOW}).marketRatios,undefined);
 assert.equal(marketRatiosSummary(null),null);
});

test('UI: four cards with value, trend badges, levels, sparkline and TradingView links; 조회 실패 for a failed card',()=>{
 const b=bars();
 const rep=buildMarketRatiosReport({now:NOW,dominance:buildDominanceCard({global:{at:NOW,btcDomPct:58.42,ethDomPct:12.08},deltas:{btcDomDelta:.3,ethDomDelta:-.1,windowHours:24},candles:domRows(10),now:NOW}),
  ratios:[buildRatioCard(RATIO_PAIRS[0],{...b,now:NOW}),buildRatioCard(RATIO_PAIRS[1],{...b,now:NOW}),buildRatioCard(RATIO_PAIRS[2],{now:NOW,error:'x'})]});
 const html=renderMarketRatiosHTML(rep);
 assert.equal((html.match(/class="mr-card/g)||[]).length,4);
 for(const s of ['CRYPTOCAP:BTC.D','BINANCE:ETHBTC','BINANCE:SOLBTC','BINANCE:SOLETH','CRYPTOCAP:ETH.D'])assert.ok(html.includes(`https://www.tradingview.com/chart/?symbol=${s}`),s);
 assert.equal((html.match(/target="_blank" rel="noopener noreferrer"/g)||[]).length,5);
 assert.match(html,/ETH\/BTC <small>↔ BTC\/ETH<\/small>/);
 assert.match(html,/58\.42%/);assert.match(html,/\+0\.30%p/);
 assert.match(html,/CoinGecko 기준 · TradingView BTC\.D와 소폭 다를 수 있음/);
 assert.match(html,/자체 기록 10일/);
 assert.match(html,/mr-trend (up|down|range)/);assert.match(html,/기록 쌓는 중/);
 assert.match(html,/class="mr-spark/);assert.match(html,/R1/);assert.match(html,/S1/);
 assert.match(renderRatioCard(rep.cards[3]),/조회 실패/);
 assert.match(renderMarketRatiosHTML(null),/조회 실패/);
 // Resistances: farthest at the top, R1 next to the current price.
 const eth=renderRatioCard(rep.cards[1]),res=eth.slice(eth.indexOf('mr-res'),eth.indexOf('mr-now'));
 const tags=[...res.matchAll(/mr-lv-tag">(R\d)/g)].map(m=>m[1]);assert.equal(tags.at(-1),'R1');
 // Escaping
 const evil=renderRatioCard({...rep.cards[3],label:'<img src=x onerror=alert(1)>',tvUrl:'"><script>'});
 assert.ok(!evil.includes('<img')&&!evil.includes('<script>'));
 assert.equal(sparklineSVG([1]),'');assert.match(sparklineSVG([1,2,3]),/mr-spark up/);
 assert.equal(fmtRatio(0.0351234),'0.03512');assert.equal(fmtRatio(28.4712),'28.471');
});

test('page wiring: #dominance hosts the cards; CSS keeps the grid one column on phones',()=>{
 const html=fs.readFileSync(path.join(root,'public/index.html'),'utf8');
 const sec=html.slice(html.indexOf('<section id="dominance"'),html.indexOf('</section>',html.indexOf('<section id="dominance"')));
 assert.match(sec,/id="marketRatios"/);
 assert.match(html,/<script type="module" src="\/market_ratios_ui\.js"><\/script>/);
 const css=fs.readFileSync(path.join(root,'public/styles.css'),'utf8');
 assert.match(css,/\.mr-grid\{display:grid;grid-template-columns:repeat\(auto-fit,minmax\(min\(270px,100%\),1fr\)\)/);
});

test('server: /api/market-ratios reads Binance spot on its own budget; trading modules never import market_ratios',()=>{
 const src=fs.readFileSync(path.join(root,'server.mjs'),'utf8');
 assert.match(src,/pathname==='\/api\/market-ratios'&&req\.method==='GET'/);
 assert.match(src,/const spotReadBudget=new PublicReadBudget\(\{maxWeight:300\}\)/);
 assert.match(src,/budgetedPublicRead\(`\/api\/v3\/klines\?symbol=\$\{encodeURIComponent\(symbol\)\}&interval=\$\{interval\}&limit=\$\{limit\}`,\{budget:spotReadBudget,timeoutMs:8000,base:'https:\/\/api\.binance\.com'\}\)/);
 assert.match(src,/recordDominanceCandle\(parsed\)/);
 assert.match(src,/\(\/HTTP 429\/\.test\(dominanceCache\.error\)\?15:5\)\*60000/,'CoinGecko 429: 15 min back-off');
 for(const f of fs.readdirSync(root).filter(f=>f.endsWith('.mjs')&&f!=='server.mjs'&&f!=='market_ratios.mjs')){
  assert.doesNotMatch(fs.readFileSync(path.join(root,f),'utf8'),/from '\.\/market_ratios\.mjs'|import\('\.\/market_ratios/,`${f} must not import market_ratios`);
 }
 const mod=fs.readFileSync(path.join(root,'market_ratios.mjs'),'utf8');
 assert.doesNotMatch(mod,/\b(fetch|placeOrder|createOrder|signedRequest)\(/,'no network or order calls inside the module');
});

test('buildRelativeStrengthLeader ranks BTC/ETH/SOL upside favorability and surfaces real-time 1H/4H BTC flip vs EMA/24h trend',()=>{
 // Scenario 1: Medium-term EMA/24h favors SOL, but real-time 1H/4H shows BTC.D bouncing & ETH/BTC·SOL/BTC pulling back -> BTC short-term flip!
 const domFlip={key:'BTC.D',kind:'DOMINANCE',ok:true,change24hPoint:-2.26,change1hPoint:0.35,change4hPoint:0.45,trends:{'1h':{trend:'down'}}};
 const ratiosFlip=[
  {key:'ETHBTC',kind:'RATIO',label:'ETH/BTC',ok:true,change24hPct:8.4,change1hPct:-0.65,change4hPct:-0.4,trends:{'1h':{trend:'up'},'4h':{trend:'range'},'1d':{trend:'range'}},resistances:[{price:0.0309,distPct:1.88}],supports:[]},
  {key:'SOLBTC',kind:'RATIO',label:'SOL/BTC',ok:true,change24hPct:8.86,change1hPct:-0.92,change4hPct:-0.5,trends:{'1h':{trend:'up'},'4h':{trend:'range'},'1d':{trend:'up'}},resistances:[{price:0.001308,distPct:0.38}],supports:[]},
  {key:'SOLETH',kind:'RATIO',label:'SOL/ETH',ok:true,change24hPct:0.42,change1hPct:-0.25,change4hPct:-0.1,trends:{'1h':{trend:'up'},'4h':{trend:'up'},'1d':{trend:'up'}},resistances:[{price:0.04305,distPct:0.21}],supports:[]},
 ];
 const repSol=buildMarketRatiosReport({dominance:domFlip,ratios:ratiosFlip,now:NOW});
 assert.equal(repSol.leader.best,'SOL');
 assert.equal(repSol.leader.live.best,'BTC','real-time 1H/4H catches BTC bounce immediately');
 assert.equal(repSol.leader.clear,true);
 assert.deepEqual(repSol.leader.ranking.map(x=>x.coin),['SOL','ETH','BTC']);
 assert.match(repSol.leader.labelKo,/SOL 상승 가장 유리/);
 assert.match(repSol.leader.cautionKo,/SOL\/BTC R1/);
 assert.match(repSol.leader.cautionKo,/SOL\/ETH R1/);
 const html=renderMarketRatiosHTML(repSol);
 assert.match(html,/data-mr-leader="SOL"/);
 assert.match(html,/data-mr-live-leader="BTC"/);
 assert.match(html,/⚡ 실시간 BTC 강세 \(단기 전환\)/);
 assert.match(html,/📊 추세: SOL 상승 가장 유리/);
 assert.match(html,/mr-leader-caution/);
 const sum=marketRatiosSummary(repSol);
 assert.equal(sum.leader.best,'SOL');

 // Live SSE patch recomputes real-time leader in-place when BTC.D surges and ratios drop
 const liveNode={attrs:{},innerHTML:'',setAttribute(k,v){this.attrs[k]=v}};
 const leaderNode={getAttribute:()=>'SOL'};
 const host={querySelector:sel=>sel==='[data-mr-live-leader]'?liveNode:sel==='[data-mr-leader]'?leaderNode:null};
 const refs={'BTC.D':{ref1h:55.1,ref4h:55.0},ETHBTC:{ref1h:0.0306,ref4h:0.0305},SOLBTC:{ref1h:0.00131,ref4h:0.00130},SOLETH:{ref1h:0.0428,ref4h:0.0427}};
 patchLiveRatiosDOM(host,{updatedAt:NOW,global:{btcDomPct:55.55,ethDomPct:10.1},liveRatios:{ETHBTC:{price:0.0302,inverse:33.1},SOLBTC:{price:0.00128,inverse:781.2},SOLETH:{price:0.0423,inverse:23.6}}},refs);
 assert.equal(liveNode.attrs['data-mr-live-leader'],'BTC');
 assert.match(liveNode.innerHTML,/실시간 BTC 강세 \(단기 전환\)/);

 // Scenario 2: BTC dominant across both live & trend
 const leaderBtc=buildRelativeStrengthLeader({
  dominance:{key:'BTC.D',kind:'DOMINANCE',ok:true,change24hPoint:1.1,change1hPoint:0.3,trends:{'1h':{trend:'up'}}},
  ratios:[
   {key:'ETHBTC',kind:'RATIO',label:'ETH/BTC',ok:true,change24hPct:-3.2,change1hPct:-0.5,trends:{'1h':{trend:'down'},'4h':{trend:'down'},'1d':{trend:'down'}},resistances:[],supports:[]},
   {key:'SOLBTC',kind:'RATIO',label:'SOL/BTC',ok:true,change24hPct:-4.5,change1hPct:-0.8,trends:{'1h':{trend:'down'},'4h':{trend:'down'},'1d':{trend:'down'}},resistances:[],supports:[]},
   {key:'SOLETH',kind:'RATIO',label:'SOL/ETH',ok:true,change24hPct:-1.2,change1hPct:-0.3,trends:{'1h':{trend:'down'},'4h':{trend:'range'},'1d':{trend:'range'}},resistances:[],supports:[]},
  ],
 });
 assert.equal(leaderBtc.best,'BTC');
 assert.equal(leaderBtc.live.best,'BTC');
 assert.equal(leaderBtc.ranking.at(-1).coin,'SOL');
 assert.equal(typeof buildLiveMomentumLeader,'function');
});

