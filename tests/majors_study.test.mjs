// BTC/ETH study (research/majors_*.mjs): archive parsing, the archive-served get, and the walk's fills, stops, costs and funding.
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseKlineCsv,parseFundingCsv,archiveGet,monthsBetween} from '../research/majors_data.mjs';
import {runStrategy,sideCost,metrics,MAJORS_SPECS,MAJORS_STRATEGIES,kstDayIdx} from '../research/majors_strategies.mjs';
import {synthStore} from '../research/majors_synth.mjs';

const M5=300000,H1=3600000;
const flatBars=(from,n,price=100,dip=null)=>Array.from({length:n},(_,i)=>{const t=from+i*M5;const l=dip&&i===dip.at?dip.low:price;return [t,price,price,l,price,1,t+M5-1,price]});
const hours=(m5)=>{const out=[];for(let i=0;i+12<=m5.length;i+=12){const g=m5.slice(i,i+12);out.push([g[0][0],g[0][1],Math.max(...g.map(r=>r[2])),Math.min(...g.map(r=>r[3])),g.at(-1)[4],12,g[0][0]+H1-1,0])}return out};

test('archive csv and get serve readRows pages',async()=>{
 const rows=parseKlineCsv('open_time,open,high,low,close,volume,close_time,quote_volume\n1000,1,2,0.5,1.5,10,1299,15\n1300,1.5,2,1,1.8,5,1599,9\n');
 assert.equal(rows.length,2);assert.deepEqual(rows[0],[1000,1,2,0.5,1.5,10,1299,15]);
 assert.deepEqual(parseFundingCsv('calc_time,funding_interval_hours,last_funding_rate\n28800000,8,0.0001\n'),[[28800000,0.0001]]);
 assert.deepEqual(monthsBetween('2025-11','2026-02'),['2025-11','2025-12','2026-01','2026-02']);
 const get=archiveGet({X:{'5m':rows}});
 const page=await get('/fapi/v1/klines?symbol=X&interval=5m&startTime=1100&endTime=2000&limit=10');
 assert.equal(page.length,1);assert.equal(page[0][0],1300);assert.equal(get.stats.requests,1);
 assert.deepEqual(await get('/fapi/v1/klines?symbol=Y&interval=5m&startTime=0&endTime=9&limit=10'),[]);
});

test('a held position pays two fills of costs and the funding it is held over',()=>{
 const from=Date.UTC(2025,0,1),m5=flatBars(from,24*12),dec=hours(m5);
 const r=runStrategy({symbol:'X',m5,dec,interval:'1h',decide:()=>({side:1}),funding:[[from+8*H1,0.001]],fromMs:from,toMs:from+20*H1,capitalUSD:1000});
 assert.equal(r.trades.length,1);
 const t=r.trades[0];
 assert.equal(t.entryAt,from+H1); // the first 1h candle closes at +1h; filled at that 5m open
 assert.equal(t.reason,'END');
 assert.ok(Math.abs(t.fees-2*1000*sideCost())<1e-9);
 assert.ok(Math.abs(t.funding-1)<1e-9); // long pays 0.1% of $1000 notional
 assert.ok(Math.abs(t.net-(-t.fees-1))<1e-9);
});

test('a stop exits at the stop price, or at the open when the bar opened beyond it',()=>{
 const from=Date.UTC(2025,0,1),m5=flatBars(from,48,100,{at:20,low:90}),dec=hours(m5);
 const r=runStrategy({symbol:'X',m5,dec,interval:'1h',decide:(i,pos)=>pos?{side:1}:{side:1,stop:95},fromMs:from,toMs:from+4*H1,capitalUSD:1000});
 const t=r.trades[0];assert.equal(t.reason,'STOP');assert.equal(t.exit,95);
 assert.ok(Math.abs(t.gross-(-50))<1e-9);
 const gap=flatBars(from,48,100);for(let i=20;i<48;i++){gap[i]=[gap[i][0],90,90,90,90,1,gap[i][6],90]}
 const g=runStrategy({symbol:'X',m5:gap,dec:hours(gap),interval:'1h',decide:(i,pos)=>pos?{side:1}:{side:1,stop:95},fromMs:from,toMs:from+4*H1,capitalUSD:1000});
 assert.equal(g.trades[0].exit,90);
});

test('every candidate runs on synthetic candles and its day rows add up to its trades',()=>{
 const from=Date.UTC(2025,0,1),to=from+120*86400000,S=synthStore(['A'],from-60*86400000,to);
 for(const spec of MAJORS_SPECS){
  const St=MAJORS_STRATEGIES[spec.strategy],dec=S.A[St.interval];
  const r=runStrategy({symbol:'A',m5:S.A['5m'],dec,interval:St.interval,decide:St.make(dec,spec.params),funding:S.A.funding,fromMs:from,toMs:to,capitalUSD:625});
  const net=r.trades.reduce((a,x)=>a+x.net,0),days=r.days.reduce((a,d)=>a+d[1],0);
  assert.ok(Math.abs(net-days)<1e-6,`${spec.id}: trades ${net} vs days ${days}`);
  for(const d of r.days){assert.ok(d[2]<=Math.min(0,d[1])+1e-9&&d[3]>=Math.max(0,d[1])-1e-9,spec.id)}
  const m=metrics({trades:r.trades,days:r.days,C:625});assert.equal(m.trades,r.trades.length);
  if(spec.strategy==='dayBreak')for(const t of r.trades)assert.ok(kstDayIdx(t.exitAt-1)===kstDayIdx(t.entryAt)||t.exitAt>=to,spec.id+' holds past its day');
 }
});

test('BTC-led follow: regime, pullback entry, one trade per swing, day rows add up',async()=>{
 const {btcRegime,altPullback,BTC_FOLLOW_DEFAULTS:P}=await import('../btc_follow.mjs');
 const {followCandidates,takeTrades,tradeDays}=await import('../research/majors_follow.mjs');
 const H=3600000,t0=Date.UTC(2025,0,1);
 // BTC: flat 100, a low of 95 at candle 30, back to 99 by candle 40 (4.2% off the low)
 const btc=Array.from({length:50},(_,i)=>{const c=i<30?100:i===30?96:Math.min(99,96+(i-30)*0.4);return [t0+i*H,c,Math.max(c,100*(i<30)),i===30?95:c,c,1,t0+(i+1)*H-1]});
 const reg=btcRegime(btc,49,{...P,rallyPct:2.5},null);
 assert.equal(reg.side,1);assert.equal(reg.swing,95);
 // alt: low 9 at 30, up to 10.2 at 36, back to 9.6 inside a green candle closing at 9.7 (42% of the move given back)
 const path=[...Array(30).fill(10),9.2,9.5,9.8,10,10.1,10.15,10.2,10,9.8,9.75,9.7];
 const alt=path.map((c,i)=>{const o=i===40?9.6:c;return [t0+i*H,o,Math.max(o,c),i===30?9:Math.min(o,c),c,1,t0+(i+1)*H-1]});
 const s=altPullback(alt,40,reg,{...P,rallyPct:2.5});
 assert.ok(s&&s.side===1);assert.equal(s.target,10.2);assert.ok(s.stop<9.6&&s.stop>9.5);
 const {synthStore}=await import('../research/majors_synth.mjs');
 const from=Date.UTC(2025,0,1),to=Date.UTC(2025,4,1),S=synthStore(['BTCUSDT','ETHUSDT','SOLUSDT'],from-60*86400000,to);
 const cand=followCandidates({store:S,alts:['ETHUSDT','SOLUSDT'],params:{minCorr:-1},fromMs:from,toMs:to,C:625});
 assert.ok(cand.length>0);
 const {taken}=takeTrades(cand,{maxOpen:1});
 for(let i=1;i<taken.length;i++)assert.ok(taken[i].entryAt>=taken[i-1].exitAt,'one at a time');
 const days=tradeDays(taken,S,{});
 assert.ok(Math.abs(taken.reduce((a,x)=>a+x.net,0)-days.reduce((a,x)=>a+x[1],0))<1e-6);
});
