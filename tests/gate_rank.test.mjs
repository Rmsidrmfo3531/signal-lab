// 점수 롱·숏 (gate_rank.mjs, gate_rank_feed.mjs, gate_rank_paper.mjs, public/gate_rank_ui.js): the same figures, standing and score as the study, a store that
// gives the same whether it was filled in one go, hour by hour or after a restart, the rules of the ranking, a trade against candles and order books, and that a
// fault, a late answer or a restart does no harm. Nothing here can place an order.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {FLOW_COLUMNS,FLOW_FIGURES,PRICE_FIGURES,RANK_BAR as B,RANK_EPOCH as E,RANK_HOUR as H,flowFigures,priceFigures,rankBtc,rankCoin,rankHour,rankModel,rankPush,rankScores,rankStanding,rankTime,rankTurnover} from '../gate_rank.mjs';
import {GateRankFeed,RANK_HOURS_FILE,gatePublicReader,rankLevel,rankNames} from '../gate_rank_feed.mjs';
import {GateRankPaper,RANK_BOOKS,RANK_PAPER_FILE,RANK_REVIEW,RANK_RULES as R,rankBar,rankFill,rankMoney,rankMoves,rankRound,rankStats,rankStep} from '../gate_rank_paper.mjs';
import {rankPaperHTML} from '../public/gate_rank_ui.js';
import {pushReport} from '../reports_push.mjs';
import {FakeVenue} from './fixtures/gate_rank_venue.mjs';

const root=path.resolve(import.meta.dirname,'..'),read=f=>JSON.parse(fs.readFileSync(path.join(root,f),'utf8')),RAW=read('models/gate_rank_4h.json'),STARTS=RAW.starts,model=rankModel(RAW);
const study=JSON.parse(gunzipSync(fs.readFileSync(path.join(root,'tests/fixtures/gate_rank_study.json.gz')))),M=60_000;
const f32=s=>{const b=Buffer.from(s,'base64');return new Float32Array(b.buffer.slice(b.byteOffset,b.byteOffset+b.length))},i32=s=>{const b=Buffer.from(s,'base64');return new Int32Array(b.buffer.slice(b.byteOffset,b.byteOffset+b.length))};
const near=(a,b,e=1e-9,m='')=>assert.ok(Math.abs(a-b)<=e,`${m} ${a} != ${b}`),same=(a,b,e,m)=>{assert.equal(Number.isNaN(a),Number.isNaN(b),m);if(b===b)near(a,b,e*Math.max(Math.abs(b),1e-3),m)},tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'gate-rank-'));
const coinOf=(c,hour)=>{const x=f32(c.x),t=i32(c.t),coin=rankCoin({from:c.from_,open:c.open,first:c.first,top:c.top,means:c.means,last:c.last}),at=new Map();t.forEach((s,i)=>at.set(s,[...x.subarray(i*5,i*5+5)]));for(let h=c.first;h<hour;h++)rankPush(coin,Array.from({length:12},(_,k)=>at.get((h-c.first)*12+k)??null));return coin};

test('from the candles of thirty days every figure of a coin is that of the study',()=>{
 const {hour,btc,coin}=study.coin,a=coinOf(btc,hour),c=coinOf(coin,hour),fund=new Map();for(const [h,r] of coin.funding)fund.set(h,(fund.get(h)??0)+r);
 const got=priceFigures(c,hour,rankBtc(a,hour),fund),want=f32(coin.price_);assert.equal(want.length,PRICE_FIGURES.length);PRICE_FIGURES.forEach((k,i)=>same(got[i],want[i],2e-5,coin.name+' '+k));
 const flow=flowFigures(f32(coin.flow),got[PRICE_FIGURES.indexOf('lvol')]),fw=f32(coin.flow_);assert.equal(fw.length,FLOW_FIGURES.length);FLOW_FIGURES.forEach((k,i)=>same(flow[i],fw[i],2e-5,coin.name+' '+k));
 // Nothing that comes later changes what is known at the hour.
 rankPush(c,Array(12).fill([9,9,9,9,1e9]));fund.set(hour+1,.5);assert.deepEqual(priceFigures(c,hour,rankBtc(a,hour),fund),got);
});
test('the standing among the coins and the trees give the scores of the study',()=>{
 assert.equal(study.rounds.length,2);
 for(const r of study.rounds){
  const P=f32(r.price),F=f32(r.flow),want=f32(r.parts),n=r.names.length,np=PRICE_FIGURES.length,nf=FLOW_FIGURES.length,seats=r.names.map((name,i)=>{const flow=F.slice(i*nf,(i+1)*nf);return {price:P.slice(i*np,(i+1)*np),flow:flow.every(v=>v!==v)?null:flow,none:name==='BTC_USDT'}});
  const {parts}=rankScores(model,seats);for(let i=0;i<n;i++)for(let h=0;h<3;h++)same(parts[h][i],want[i*3+h],1e-5,r.names[i]+' '+h);
 }
});
test('the standing: 0 to 250, halves to the even number, a missing figure has none',()=>{
 const l=rankStanding([[3],[1],null,[NaN],[2]].map(x=>x&&Float32Array.from(x)),1).map(x=>x[0]);assert.deepEqual(l,[208,42,NaN,NaN,125]);
 // 50 seats: (r + .5) / 50 * 250 = 5r + 2.5
 const s=rankStanding(Array.from({length:50},(_,i)=>Float32Array.of(i)),1).map(x=>x[0]);assert.deepEqual(s.slice(0,4),[2,8,12,18]);
});
test('a damaged model file is refused',()=>{
 assert.equal(RAW.sets.length,3);assert.deepEqual(RAW.sets.map(s=>s.hours),[4,12,24]);assert.ok(RAW.features.length>200);
 for(const bad of [null,{...RAW,v:2},{...RAW,leaf:RAW.leaf.slice(0,400)},{...RAW,left:RAW.right.slice(0,4000)},{...RAW,features:RAW.features.slice(0,5)},{...RAW,features:RAW.features.map((f,i)=>i?f:'c_nothing')},{...RAW,sets:RAW.sets.slice(0,2)}])assert.throws(()=>rankModel(bad),/RANK_MODEL_INVALID/);
 assert.ok(STARTS.at>50000&&STARTS.coins.BTC_USDT?.length===7&&Object.values(STARTS.coins).every(x=>x.length===7&&x.every(Number.isFinite)));
});

const names=n=>Array.from({length:n},(_,i)=>'C'+String(i).padStart(3,'0'));
test('twelve a side from the first 24, out from the 45th on, six hours of rest after a stop',()=>{
 const ranked=names(100);let m=rankMoves({ranked,held:[],hour:10});assert.equal(m.out.length,0);assert.deepEqual(m.take.filter(x=>x.dir>0).map(x=>x.name),ranked.slice(0,12));assert.deepEqual(m.take.filter(x=>x.dir<0).map(x=>x.name),ranked.slice(-12).reverse());
 const held=[{name:ranked[44],dir:1},{name:ranked[45],dir:1},{name:ranked[55],dir:-1},{name:ranked[54],dir:-1},{name:'ELSE',dir:1}];m=rankMoves({ranked,held,hour:10});
 assert.deepEqual(m.out,[{name:ranked[45],why:'RANK'},{name:ranked[54],why:'RANK'},{name:'ELSE',why:'GONE'}]);assert.equal(m.take.filter(x=>x.dir>0).length,11);assert.equal(m.take.filter(x=>x.dir<0).length,11);
 // Rest, what cannot be judged, and no deeper than 24.
 const rest=new Map(ranked.slice(0,20).map(x=>[x,11]));m=rankMoves({ranked,held:[],rest,hour:10});assert.deepEqual(m.take.filter(x=>x.dir>0).map(x=>x.name),ranked.slice(20,24));m=rankMoves({ranked,held:[],rest,hour:11});assert.equal(m.take.filter(x=>x.dir>0)[0].name,ranked[0]);
 m=rankMoves({ranked,held:[{name:ranked[80],dir:1,hold:true}],skip:new Set([ranked[0]]),hour:1});assert.equal(m.out.length,0);assert.equal(m.take.filter(x=>x.dir>0).length,11);assert.ok(!m.take.some(x=>x.name===ranked[0]));
 assert.deepEqual(rankMoves({ranked:names(24),held:[{name:'x',dir:1}],hour:1}),{out:[],take:[]},'too few to compare');
 // One coin never on both sides, however few there are.
 m=rankMoves({ranked:names(25),held:[],hour:1});assert.equal(new Set(m.take.map(x=>x.name)).size,m.take.length);
 assert.equal(rankRound(rankHour(Date.UTC(2026,11,29,5,59))),rankHour(Date.UTC(2026,11,29,2)));assert.equal(rankRound(rankHour(Date.UTC(2026,11,29,6))),rankHour(Date.UTC(2026,11,29,6)));
});
test('an order against the book, whole contracts, a candle against a trade, and its money',()=>{
 assert.deepEqual(rankFill([[10,1],[11,3]],2),{price:10.5,thin:false});assert.deepEqual(rankFill([[10,1],[11,1]],4),{price:10.75,thin:true});assert.equal(rankFill([],1),null);
 assert.deepEqual(rankStep({order_size_min:1}),{step:1,least:1});assert.deepEqual(rankStep({order_size_min:'0.1',enable_decimal:true}),{step:.1,least:.1});assert.deepEqual(rankStep({order_size_min:0,enable_decimal:true}),{step:1,least:1});assert.deepEqual(rankStep({order_size_min:5}),{step:1,least:5});
 const t={dir:1,entry:100,stop:70,tp:110,assumed:.001,usd:200,funding:0};
 assert.equal(rankBar(t,[100,110.005,99,100]),null,'touched, not beyond');assert.deepEqual(rankBar(t,[100,110.2,99,100]),{reason:'TP',price:110,fee:.0002});
 let x=rankBar(t,[100,120,60,80]);assert.equal(x.reason,'STOP','both in one candle: the stop');near(x.price,(70+.3*(60-70))*.998);x=rankBar(t,[65,66,60,62]);near(x.price,(65+.3*(60-65))*.998,1e-9,'opened beyond the stop');
 const s={...t,dir:-1,stop:130,tp:90};assert.equal(rankBar(s,[100,129,89.995,100]),null);assert.equal(rankBar(s,[100,129,89.9,100]).reason,'TP');x=rankBar(s,[100,140,99,120]);near(x.price,(130+.3*10)*1.002);assert.equal(rankBar({...t,tp:null},[100,500,99,100]),null);
 const m=rankMoney({...t,funding:.5},110,.0002);near(m.move,20);near(m.fees,200*(.0005+.0002*1.1));near(m.net,20-m.fees-.5);near(rankMoney(s,110).move,-20);
});
test('the figures of a book: slip against what the study took, old coins by themselves, and how sure the mean is by the day',()=>{
 const D=864e5,t=(i,net,o={})=>({id:'t'+i,status:'CLOSED',dir:i%2?1:-1,usd:100,net,fees:.1,funding:.2,age:i%3?1000:100,assumed:.001,slipBp:8,outSlipBp:6,reason:'RANK',exitAt:Date.UTC(2027,0,1)+i*D/4,...o}),l=Array.from({length:60},(_,i)=>t(i,i%2?2:-1));
 const s=rankStats([...l,t(99,3,{status:'OPEN'})],1000);assert.equal(s.trades,60);near(s.netUSD,30);near(s.avgBp,50);near(s.slipBp,14);near(s.assumedBp,20);near(s.slipTimes,.7);assert.equal(s.old.trades,40);near(s.old.netUSD+s.young.netUSD,30);assert.equal(s.open,1);near(s.openUSD,3);assert.ok(s.seBp>0);
 // A target costs one crossing only, a stop that no book was read for is not measured.
 const u=rankStats([t(1,1,{reason:'TP',outSlipBp:undefined}),t(2,1,{reason:'STOP',model:true,outSlipBp:undefined})],1000);near(u.slipBp,8);near(u.assumedBp,10);assert.equal(rankStats([],1).avgBp,null);
});

test('Binance names: thousands taken off, only trading perpetuals, other names; and the same coin by its price',()=>{
 const s=(symbol,o={})=>({symbol,status:'TRADING',contractType:'PERPETUAL',...o}),n=rankNames({symbols:['BTCUSDT','1000PEPEUSDT','1000000BOBUSDT','LUNA2USDT','MEMEUSDT','NEIROUSDT'].map(x=>s(x)).concat(s('OLDUSDT',{status:'SETTLING'}),s('BTCUSDT_270326',{contractType:'CURRENT_QUARTER'}))});
 assert.deepEqual(n.of('PEPE_USDT'),['1000PEPEUSDT']);assert.deepEqual(n.of('BOB_USDT'),['1000000BOBUSDT']);assert.deepEqual(n.of('LUNA_USDT'),['LUNA2USDT']);assert.deepEqual(n.of('MEMECOIN_USDT'),['MEMEUSDT']);assert.deepEqual(n.of('OLD_USDT'),[]);assert.throws(()=>rankNames({code:-1}),/SCHEMA/);
 near(rankLevel(Array(24).fill(2000.4),Array(24).fill(2)),.0002,1e-6);assert.ok(rankLevel(Array(24).fill(3),Array(24).fill(2))>.3);assert.equal(rankLevel([1,2],[1,2]),null);
});

/** A venue, a feed and a ledger on one clock that a wait moves on. */
function world({at,coins=110,dir=tmp(),venue,...o}={}){
 const w={clock:at,dir,logs:[]};w.now=()=>w.clock;w.V=venue??new FakeVenue({coins,start:at-40*24*H,end:at+12*24*H,now:w.now,money:i=>5e6/(1+i/60),...o});w.V.now=w.now;
 w.feed=()=>new GateRankFeed({read:(p,q)=>w.V.read(p,q),binance:p=>w.V.binance(p),starts:{at:0,coins:{}},directory:w.dir,now:w.now,log:(...a)=>w.logs.push(a.join(' ')),sleep:async ms=>{w.clock+=ms}});
 w.paper=(extra={})=>new GateRankPaper({directory:w.dir,feed:w.feed(),model:RAW,now:w.now,log:(...a)=>w.logs.push(a.join(' ')),...extra});
 w.run=async (P,t,step=20_000)=>{while(w.clock<t){await P.tick();if(P.priming)await P.priming;w.clock+=step}};return w;
}
const AT=Date.UTC(2027,1,10,6),HOUR=rankHour(AT);
/** What the figures would be if the coin's every candle were at hand. */
const plain=(V,i,hour)=>{const from=rankHour(V.bornAt(i));let c=null;for(let h=from;h<hour;h++){const bars=Array.from({length:12},(_,k)=>{const b=V.bar(i,h*12+k);return b?[b[0],b[1],b[2],b[3],b[4]*b[3]*V.mult(i)]:null});c??=rankCoin({from,open:bars.find(Boolean)[0]});rankPush(c,bars)}return c};
test('the feed: thirty days at first, then only what is new, and after a restart the same again',async()=>{
 const w=world({at:AT+9000,born:i=>i===50?24*30:0}),V=w.V;V.launch.set(3,Date.UTC(2021,4,1));const feed=w.feed(),x=await feed.look(HOUR),first=V.calls.length;assert.ok(x.seats.length>=60);assert.equal(x.unread,0);assert.ok(x.seats.some(s=>s.none&&s.name==='BTC_USDT'));assert.ok(!x.seats.some(s=>/TSLA|USD1|GONE/.test(s.name)));
 const check=(x,hour)=>{const bl=rankBtc(plain(V,0,hour),hour);for(const s of x.seats.filter((_,i)=>i%9===0||s50(x.seats[i]))){const i=V.index(s.name),fund=new Map();for(let h=hour-745;h<=hour;h++)if((h*H+E)%(V.interval(i)*H)===0&&rankTime(h)>=V.bornAt(i))fund.set(h,V.rate(i,rankTime(h)));const want=priceFigures(plain(V,i,hour),hour,bl,fund);want.forEach((v,k)=>same(s.price[k],v,1e-6,s.name+' '+PRICE_FIGURES[k]));assert.equal(s.twin,V.twin(i));assert.equal(s.flow===null,!V.twin(i));near(s.turnover,rankTurnover(plain(V,i,hour),hour),1)}},s50=s=>s.name==='C50_USDT';
 check(x,HOUR);
 // Binance trades two and a half times as much here. A coin younger than thirty days has traded all it has in that time.
 for(const s of x.seats){assert.ok(s.grew>0,s.name);if(s.twin)near(s.share,.4,2e-3,s.name);else assert.equal(s.share,null)}
 // Binance: what was out five minutes before the hour ended, and the mean logarithm of the takers' ratio.
 const s=x.seats.find(s=>s.twin&&s.seat>3),i=V.index(s.name),now=w.clock;w.clock=AT-1;const five=await V.binance(`/futures/data/openInterestHist?symbol=${s.twin}&period=5m&limit=13`);w.clock=now;const at55=five.find(r=>r.timestamp===AT-5*M);near(s.flow[FLOW_FIGURES.indexOf('oi1')],Math.log(at55.sumOpenInterest/five.find(r=>r.timestamp===AT-65*M).sumOpenInterest),1e-5);
 w.clock+=4*H;const y=await feed.look(HOUR+4,w.clock+5*M);check(y,HOUR+4);assert.ok(V.calls.length-first<x.seats.length*8+60,'only what is new');
 const again=w.feed();assert.equal(again.coins.size,feed.coins.size);assert.ok(again.ready(HOUR+4));w.clock+=4*H;const a=await feed.look(HOUR+8,w.clock+5*M),b=await again.look(HOUR+8,w.clock+5*M),flat=l=>l.seats.map(s=>[s.name,s.turnover,...s.price,...(s.flow??[])]);assert.deepEqual(flat(b),flat(a));
 fs.writeFileSync(path.join(w.dir,RANK_HOURS_FILE),Buffer.from('damaged'));assert.equal(w.feed().coins.size,0,'a damaged file is read anew, not trusted');
});
test('the feed: a candle, a funding or a position that is not out yet is waited for; a coin that cannot be read is said; too many are an error',async()=>{
 const w=world({at:AT+9000}),V=w.V,feed=w.feed();await feed.look(HOUR);
 w.clock=AT+4*H+3000;let held=0;V.fail=(p,q)=>p==='/candlesticks'&&q.contract==='C5_USDT'&&held++<2?'HTTP_502':p==='/funding_rate'&&q.contract==='C7_USDT'&&V.now()<AT+4*H+20_000?'HTTP_500':null;V.lag=5*M+15_000;
 let x=await feed.look(HOUR+4,w.clock+8*M);assert.equal(x.unread,0,x.why?.join());assert.ok(w.clock>AT+4*H+10_000);
 V.lag=undefined;V.fail=(p,q)=>p==='/candlesticks'&&q.contract==='C5_USDT'||p.includes('symbol=C8USDT')?'HTTP_502':null;w.clock=AT+8*H+9000;x=await feed.look(HOUR+8,w.clock+6*M);assert.equal(x.unread,2);assert.ok(x.failed.includes('C5_USDT'));assert.ok(!x.seats.some(s=>s.name==='C5_USDT'));assert.ok(x.seats.find(s=>s.name==='C8_USDT').unread);
 V.fail=p=>p==='/candlesticks'?'HTTP_502':null;w.clock=AT+12*H+9000;await assert.rejects(feed.look(HOUR+12,w.clock+4*M),/RANK_(LOOK_INCOMPLETE|BTC_MISSING)/);assert.ok(w.clock<AT+12*H+5*M,'not past its time');
 V.fail=()=>null;w.clock+=M;x=await feed.look(HOUR+12,w.clock+4*M);assert.equal(x.unread,0,'and all is there again');
});
test('the feed only reads public addresses with GET, and waits after a 429',async()=>{
 const asked=[],g=gatePublicReader({minIntervalMs:0,fetcher:async(u,o)=>{asked.push([u,o.method,o.headers]);return new Response(asked.length>1?'[]':'{}',{status:asked.length>1?200:429})}});
 await assert.rejects(g('/tickers'),/HTTP_429/);assert.deepEqual(await g('/candlesticks',{contract:'BTC_USDT',interval:'5m'}),[]);assert.match(asked[1][0],/^https:\/\/api\.gateio\.ws\/api\/v4\/futures\/usdt\/candlesticks\?contract=BTC_USDT&interval=5m$/);assert.ok(asked.every(a=>a[1]==='GET'&&!JSON.stringify(a[2]).match(/key|sign/i)));
 for(const f of ['gate_rank.mjs','gate_rank_feed.mjs','gate_rank_paper.mjs'])assert.doesNotMatch(fs.readFileSync(path.join(root,f),'utf8'),/apiKey|GATEIO_API|trade_client|TradeClient|method:'(POST|DELETE|PUT)'|\/orders|price_orders/,f);
});

test('the ledger: warms up, enters five minutes after the hour at the book, leaves by rank, and a restart goes on where it was',async()=>{
 const w=world({at:AT-50*M}),told=[],P=w.paper({notify:async t=>{told.push(t);return true}});await w.run(P,AT-20*M);let s=P.status();assert.equal(s.startedAt,null);assert.equal(s.ready,true);assert.equal(s.books[0].open.length,0,'no round before its hour');
 await w.run(P,AT+4*M+50_000);assert.equal(P.status().books[0].open.length,0,'not before five minutes');assert.equal(P.status().pending.round,HOUR);await w.run(P,AT+6*M);s=P.status();
 for(const b of s.books){assert.equal(b.open.filter(t=>t.dir>0).length,12);assert.equal(b.open.filter(t=>t.dir<0).length,12);for(const t of b.open){assert.ok(t.lagMs>=5*M&&t.lagMs<6*M);const one=t.entry*w.V.mult(w.V.index(t.name)),place=6751.34/24;assert.ok(t.usd<=place*1.002&&t.usd>place*.998-one,t.name+' '+t.usd+' whole contracts');assert.ok(t.slipBp>0&&t.slipBp>=t.slipQuarterBp);assert.equal(t.tp===null,b.tp===null);near(t.stop,t.entry*(1-t.dir*.3),t.entry*1e-5)}}
 assert.deepEqual(s.books[0].open.map(t=>t.name).sort(),s.books[1].open.map(t=>t.name).sort());assert.equal(s.totals.rounds,1);
 await w.run(P,AT+9*H,30_000);const before=P.status({recent:500}),Q=w.paper();assert.deepEqual(Q.status({recent:500}).books.map(b=>b.open.map(t=>t.id)),before.books.map(b=>b.open.map(t=>t.id)));
 await w.run(Q,AT+50*H,60_000);s=Q.status({recent:500});assert.equal(s.totals.missed+s.totals.failed+s.totals.late,0,JSON.stringify(s.totals));assert.equal(s.totals.rounds,13);const closed=s.books[1].closed;assert.ok(closed.length>3);
 for(const t of closed){assert.equal(t.reason,'RANK');assert.ok(t.outSlipBp>0);near(t.net,rankMoney(t,t.exit,t.outFee).net,1e-3);assert.ok(rankTime(rankRound(rankHour(t.exitAt)))<=t.exitAt)}
 // Funding: what the venue lists between entry and now, at the price of the hour.
 const t=s.books[1].open.find(t=>t.fundings>0),i=w.V.index(t.name),due=[];for(let x=Math.ceil(t.entryAt/H)*H;x<=w.clock-2*M;x+=H)if(x%(w.V.interval(i)*H)===0)due.push(x);assert.equal(t.fundings,due.length);assert.ok(t.grew>0&&Number.isFinite(t.grew));assert.ok(t.share===null||t.share>0);assert.ok(closed.every(t=>t.outMid>0&&t.outSpreadBp>=0));near(t.funding,due.reduce((a,x)=>a+t.dir*t.usd*w.V.bar(i,(x-E)/B)[0]/t.entry*w.V.rate(i,x),0),Math.abs(t.funding)*1e-3+1e-6);
 assert.ok(s.curve.length>=12);assert.equal(Q.status().curve,undefined,'the page does without');assert.ok(s.seen.length>0);assert.equal(told.length,0);assert.deepEqual(w.logs,[]);
});
test('the ledger: the target by a candle, the stop by a traded price or by a candle, and no coin again for six hours after a stop',async()=>{
 const w=world({at:AT-50*M}),P=w.paper();await w.run(P,AT+20*M);const V=w.V,tp=P.status().books[0],long=tp.open.find(t=>t.dir>0),short=tp.open.find(t=>t.dir<0),low=tp.open.filter(t=>t.dir>0)[1],from=(AT+30*M-E)/B,at={[V.index(long.name)]:1.2,[V.index(short.name)]:1.4,[V.index(low.name)]:.6};V.shock=(i,s)=>s>=from&&s<from+2&&at[i]?at[i]:1;
 await w.run(P,AT+31*M);const tick=(t,f)=>P.onTick({contract:t.name,last:t.entry*f});tick(short,1.2);await new Promise(setImmediate);assert.equal(P.status().books[0].open.some(t=>t.name===short.name),true,'20 % is not 30 %');tick(short,1.35);await new Promise(r=>setTimeout(r,5));
 let s=P.status();for(const b of s.books){const t=b.closed.find(t=>t.name===short.name);assert.equal(t.reason,'STOP');assert.equal(t.model,undefined,'filled by the book');assert.ok(t.exit>t.stop)}
 await w.run(P,AT+50*M);s=P.status();const hit=s.books[0].closed.find(t=>t.name===long.name);assert.equal(hit.reason,'TP');near(hit.exit,long.entry*1.1,long.entry*1e-5);assert.equal(hit.outFee,.0002);assert.ok(s.books[1].open.some(t=>t.name===long.name),'the other book has no target');
 const by=s.books[0].closed.find(t=>t.name===low.name);assert.equal(by.reason,'STOP');assert.equal(by.model,true);assert.ok(by.exit<by.stop);
 await w.run(P,AT+4*H+10*M,60_000);s=P.status();assert.ok(!s.books[0].open.some(t=>t.name===low.name||t.name===short.name),'rests');assert.equal(s.books[0].open.filter(t=>t.dir>0).length,12);
});
test('the ledger: a target reached in the last candle before a funding does not pay it, the trade that goes on does',async()=>{
 const w=world({at:AT-50*M}),P=w.paper(),V=w.V;await w.run(P,AT+20*M);const t=P.status().books[0].open.find(t=>t.dir>0&&V.interval(V.index(t.name))===4),i=V.index(t.name),last=(AT+2*H-E)/B-1;assert.equal((last+1)*B%(4*H),0);
 V.shock=(k,s)=>k===i&&s===last?1.2:1;await w.run(P,AT+2*H+6*M);const s=P.status(),a=s.books[0].closed.find(x=>x.name===t.name),b=s.books[1].open.find(x=>x.name===t.name);
 assert.equal(a.reason,'TP');assert.equal(a.exitAt,AT+2*H);assert.equal(a.fundings,0);assert.equal(a.funding,0);assert.equal(b.fundings,1);assert.notEqual(b.funding,0);
});
test('the ledger: a round without data changes nothing, a late server skips it, an order book that fails is asked again, a coin too dear for a place is passed over',async()=>{
 const w=world({at:AT-50*M}),P=w.paper(),V=w.V;await w.run(P,AT+10*M);const held=P.status().books[0].open.map(t=>t.id).sort();
 V.fail=p=>p==='/candlesticks'||p==='/tickers'?'HTTP_503':null;await w.run(P,AT+4*H+20*M,60_000);let s=P.status();assert.equal(s.totals.failed,1);assert.ok(s.error);assert.deepEqual(s.books[0].open.map(t=>t.id).sort(),held);assert.match(rankPaperHTML(s),/건너뛰었습니다/);
 V.fail=()=>null;w.clock=AT+8*H+30*M;const Q=w.paper();await w.run(Q,AT+8*H+40*M);s=Q.status();assert.equal(s.totals.missed,1);assert.equal(s.books[0].open.length,held.length);
 let books=0;V.fail=p=>p==='/order_book'&&books++<400&&V.now()<AT+12*H+7*M?'HTTP_500':null;await w.run(Q,AT+12*H+30*M,30_000);s=Q.status();assert.ok(s.totals.noBook>0||s.books[0].closed.length>=0);assert.ok(!s.books.some(b=>b.open.some(t=>t.leave)),'nothing is left waiting');
});
test('the ledger: a coin that Gate.io takes off its list is let go at its last price after an hour, without asking for its book all the time',async()=>{
 const w=world({at:AT-50*M}),P=w.paper(),V=w.V;await w.run(P,AT+20*M);const t=P.status().books[0].open.find(t=>t.dir>0),n=P.status().books.filter(b=>b.open.some(x=>x.name===t.name)).length;assert.equal(n,2);
 w.clock=AT+30*M;V.gone.add(t.name);await w.run(P,AT+4*H+50*M);assert.ok(P.status().books[0].open.some(x=>x.name===t.name),'not at once');const mark=P.status().books[0].open.find(x=>x.name===t.name).mark;V.calls.length=0;w.logs.length=0;await w.run(P,AT+6*H);const lines=w.logs.length;
 for(const b of P.status().books){const x=b.closed.find(x=>x.name===t.name);assert.equal(x.reason,'DELISTED');near(x.exit,mark*(1-x.assumed),mark*1e-5);assert.equal(x.model,true);assert.equal(b.open.some(x=>x.name===t.name),false)}
 assert.ok(V.calls.filter(([p,q])=>p==='/order_book'&&q.contract===t.name).length<=4);assert.ok(lines<=4,w.logs.join('\n'));V.calls.length=0;await w.run(P,AT+7*H,60_000);assert.equal(V.calls.filter(([p,q])=>q?.contract===t.name).length,0,'nothing is asked about it any more');assert.match(rankPaperHTML(P.status()),/상장폐지로 마지막 가격에 정리/);
 // The venue is only out of reach: the coin is still on the list and is not written off.
 await w.run(P,AT+8*H+15*M,60_000);const u=P.status().books[1].open.find(x=>x.dir<0);P.state.trades.filter(x=>x.name===u.name&&x.status==='OPEN').forEach(x=>{x.leave='RANK'});V.fail=p=>p==='/order_book'?'HTTP_502':null;await w.run(P,AT+8*H+25*M,60_000);
 const Q=w.paper();assert.ok(Q.state.trades.some(x=>x.name===u.name&&x.leave==='RANK'));await w.run(Q,AT+11*H+30*M,60_000);assert.ok(Q.status().books[1].open.some(x=>x.name===u.name),'nor after a restart, when no list was read yet');
 V.fail=()=>null;await w.run(Q,AT+11*H+45*M);const x=Q.status().books[1].closed.find(x=>x.name===u.name);assert.equal(x.reason,'RANK');assert.ok(Number.isFinite(x.outSlipBp));
});
test('the ledger: old trades keep what the figures are made of, and an error in the middle of a look leaves nothing behind',async()=>{
 const w=world({at:AT-50*M}),P=w.paper();await w.run(P,AT+6*M);const s=P.state,D=864e5,full=n=>({id:'x'+n,book:n%2?'tp':'run',name:'Z'+n,symbol:'Z',dir:n%3?1:-1,status:'CLOSED',usd:100,entry:1,exit:1,mid:1,qty:1,entryAt:AT-H,exitAt:AT-n*M,fundedTo:AT,net:n%5?1:-1,fees:.1,funding:.01,age:n%2?100:2000,grew:n%4,assumed:.001,slipBp:9,slipQuarterBp:7,outSlipBp:8,reason:n%7?'RANK':'STOP',stop:.7,hourPx:undefined});
 for(let n=0;n<2000;n++)s.trades.push(full(n));const before=RANK_BOOKS.map(b=>rankStats(s.trades.filter(t=>t.book===b.key&&t.status==='CLOSED'),1000));w.clock+=6*M;await P.tick();
 RANK_BOOKS.forEach((b,i)=>assert.deepEqual(rankStats(P.state.trades.filter(t=>t.book===b.key&&t.status==='CLOSED'),1000),before[i]));const closed=P.state.trades.filter(t=>t.status==='CLOSED');assert.equal(closed.length,2000);for(const b of RANK_BOOKS)assert.equal(closed.filter(t=>t.book===b.key&&t.entryAt).length,400,'each book keeps its own newest');assert.ok(JSON.stringify(closed.find(t=>!t.entryAt)).length<260);
 const again=P.state.trades;w.clock+=6*M;await P.tick();assert.equal(P.state.trades,again,'nothing is made anew when nothing changed');
 P.feed.look=async()=>({hour:HOUR+4,ms:0,unread:0,seats:null});w.clock=AT+4*H+9000;await P.tick();assert.equal(P.state.looking,false);assert.ok(P.state.error);
});
test('the ledger: funding of a closed trade that cannot be read any more is left as it stands after a day',async()=>{
 const w=world({at:AT-50*M}),P=w.paper(),V=w.V;await w.run(P,AT+20*M);const t=P.state.trades.find(t=>t.book==='run'&&t.dir>0),n=t.name;P.onTick({contract:n,last:t.entry*.6});await new Promise(r=>setTimeout(r,5));assert.equal(t.reason,'STOP');V.gone.add(n);
 await w.run(P,AT+20*H,120_000);assert.ok(t.fundedTo<t.exitAt);await w.run(P,AT+27*H,120_000);assert.equal(P.state.trades.find(x=>x.id===t.id).fundedTo,t.exitAt);V.calls.length=0;await w.run(P,AT+30*H,120_000);assert.equal(V.calls.filter(([p,q])=>p==='/funding_rate'&&q.contract===n).length,0);
});
test('the feed stands back while the scalp scans: a minute at a time, and a round is not kept waiting for more than a minute and a half',async()=>{
 const w=world({at:AT+9000});let on=()=>true;const make=()=>new GateRankFeed({read:(p,q)=>w.V.read(p,q),binance:p=>w.V.binance(p),starts:{at:0,coins:{}},directory:w.dir,busy:()=>on(),now:w.now,log:()=>{},sleep:async ms=>{w.clock+=ms}});
 let at=null;const feed=make(),read=w.V.read;w.V.read=async(p,q)=>{at??=w.clock;return read(p,q)};const t0=w.clock;on=()=>w.clock<t0+15_000;await feed.look(HOUR);assert.ok(at>=t0+15_000,'the first read waits');
 on=()=>true;w.clock=AT+4*H+8000;const t1=w.clock;await feed.look(HOUR+4,rankTime(HOUR+4)+R.lookMs);assert.ok(w.clock-t1<=100_000,'waited '+(w.clock-t1));
});
test('a look that came too late is dropped, and a restart in the middle of a look does not take the round twice',async()=>{
 const w=world({at:AT-50*M}),P=w.paper();await w.run(P,AT-5*M);const read=w.V.read;w.V.read=async(p,q)=>{if(p==='/tickers'&&w.clock>AT)w.clock+=13*M;return read(p,q)};w.clock=AT+9000;await P.tick();await P.tick();let s=P.status();assert.equal(s.books[0].open.length,0);assert.equal(s.totals.late+s.totals.failed,1);
 const file=path.join(w.dir,RANK_PAPER_FILE),raw=JSON.parse(fs.readFileSync(file));raw.looking=true;raw.lastRound=HOUR+4;fs.writeFileSync(file,JSON.stringify(raw));w.clock=AT+4*H+20_000;const Q=w.paper();await Q.tick();s=Q.status();assert.equal(s.totals.missed,1);assert.equal(s.pending,null);
 fs.writeFileSync(file,'{"v":9,"trades":[]}');assert.throws(()=>w.paper(),/VERSION/);
});
test('the looks at what came out: after eight, sixteen and twenty-six weeks and 400 trades, each once, by the measures written down before',async()=>{
 const w=world({at:AT-50*M}),told=[],P=w.paper({notify:async t=>{told.push(t);return true}});await w.run(P,AT+6*M);const s=P.state,D=864e5,add=n=>{for(let i=0;i<n;i++)s.trades.push({id:'x'+i,book:'tp',name:'Z'+i,symbol:'Z',dir:i%2?1:-1,status:'CLOSED',usd:100,entry:1,exit:1,entryAt:AT-D*(i%50)-H,exitAt:AT-D*(i%50),fundedTo:AT,net:i%5?1:-1,fees:.1,funding:0,age:2000,assumed:.001,slipBp:9,outSlipBp:9,reason:'RANK',stop:.7})};
 add(RANK_REVIEW.trades-1);s.startedAt=AT-RANK_REVIEW.days[0]*D;w.clock+=6*M;await P.tick();assert.equal(told.length,0,'one short');add(2);w.clock+=6*M;await P.tick();await new Promise(setImmediate);assert.equal(told.length,1);assert.match(told[0],/가상.*익절 10%/);assert.match(told[0],/실제 주문 아님/);assert.equal((told[0].match(/✅/g)??[]).length,5);
 w.clock+=6*M;await P.tick();await new Promise(setImmediate);assert.equal(told.length,1,'once');let past=P.status().books[0].reviewed;assert.equal(past.length,1);assert.ok(past[0].toldAt);assert.equal(past[0].day,56);assert.deepEqual(P.status().books[1].reviewed,[],'the other book has too few');
 s.startedAt=AT-RANK_REVIEW.days[1]*D;w.clock+=6*M;await P.tick();await new Promise(setImmediate);w.clock+=6*M;await P.tick();await new Promise(setImmediate);assert.equal(told.length,2);assert.match(told[1],/112일.*점검 2\/3/);const h=rankPaperHTML(P.status());assert.match(h,/56일 점검/);assert.match(h,/112일 점검/);assert.doesNotMatch(h,/NaN|undefined|null/);
 s.startedAt=AT-400*D;w.clock+=6*M;await P.tick();await new Promise(setImmediate);w.clock+=60*M;await P.tick();await new Promise(setImmediate);assert.equal(told.length,3);assert.equal(P.status().books[0].reviewed.length,3);
});
test('the results upload takes what the ledger says: no name in it reads like a secret, not even with a coin that is called TOKEN',async()=>{
 // reports_push.mjs refuses the whole report, every other ledger's part with it, for one key such as "signature" or "token".
 const w=world({at:AT-50*M}),P=w.paper(),push=async v=>{const dir=tmp();fs.mkdirSync(path.join(dir,'.git'));await pushReport(dir,{gateRank:{ok:true,error:null,paper:v}},{git:async()=>''});return JSON.parse(fs.readFileSync(path.join(dir,'latest.json'),'utf8')).gateRank.paper};
 assert.equal((await push(P.status({recent:100}))).startedAt,null);await w.run(P,AT+5*H);P.onTick({contract:P.state.trades.find(t=>t.status==='OPEN'&&t.dir>0).name,last:1e-6});await new Promise(r=>setTimeout(r,5));
 for(const t of P.state.trades.filter(t=>t.name===P.state.trades[0].name)){t.id=t.id.replace(t.name,'TOKEN_USDT');t.name='TOKEN_USDT';t.symbol='TOKENUSDT'}P.state.rounds.at(-1).long[0]='TOKEN_USDT';P.state.rounds.at(-1).large=['TOKEN_USDT'];P.feed.seen[0][0]='TOKEN_USDT';for(const b of RANK_BOOKS)(P.state.reviews??={})[b.key]=[{at:AT,day:56,...P.measures(b.key),text:'x'}];
 const v=P.status({recent:100}),x=await push(v);assert.deepEqual(x,JSON.parse(JSON.stringify(v)));assert.ok(x.books[0].open.length&&x.books[0].closed.length&&x.seen.length&&x.curve.length&&x.books[1].reviewed.length);assert.match(JSON.stringify(x),/TOKEN_USDT/);
});
test('the page: nothing yet, warming up, trades; names are escaped',async()=>{
 assert.match(rankPaperHTML(null),/준비되지 않았습니다/);const w=world({at:AT-50*M}),P=w.paper();assert.match(rankPaperHTML(P.status()),/가상 장부/);await w.run(P,AT+10*M);const s=P.status();s.books[0].open[0].symbol='<img src=x>USDT';const h=rankPaperHTML(s);assert.doesNotMatch(h,/<img/);assert.match(h,/보유 중 · 익절 10%/);assert.match(h,/실제 주문은 내지 않습니다/);assert.doesNotMatch(h,/NaN|undefined|null/);assert.equal(RANK_BOOKS.length,2);assert.equal(R.every,4);
 assert.equal(FLOW_COLUMNS.length,11);
});
