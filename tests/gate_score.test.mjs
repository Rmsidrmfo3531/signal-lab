// 점수 단타 (gate_score.mjs, gate_score_feed.mjs, gate_score_paper.mjs, public/gate_score_ui.js): the same figures and the same score as the study, nothing
// of a candle that had not closed, the places and sizes, a trade worked out from traded prices, and that a fault or a restart does no harm. Nothing here can
// place an order.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {SCORE_BAR as B,SCORE_BOOKS,SCORE_DAY as D,SCORE_HOUR as H,SCORE_MIN as M,SCORE_RULES as R,scoreBookPrice,scoreBtc,scoreCost,scoreEvent,scoreFeatures,scoreMarket,scoreModel,scoreOrder,scorePick,scoreSize,scoreStats,scoreTrade} from '../gate_score.mjs';
import {GateScoreFeed,binanceNames,sameCoin} from '../gate_score_feed.mjs';
import {GateScorePaper,SCORE_PAPER_FILE,SCORE_REVIEW} from '../gate_score_paper.mjs';
import {scorePaperHTML} from '../public/gate_score_ui.js';
const root=path.resolve(import.meta.dirname,'..'),RAW=JSON.parse(fs.readFileSync(path.join(root,'models/gate_score_4h.json'))),model=scoreModel(RAW);
const study=JSON.parse(gunzipSync(fs.readFileSync(path.join(root,'tests/fixtures/gate_score_study.json.gz'))));
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'score-paper-')),near=(a,b,e=1e-9,m='')=>assert.ok(Math.abs(a-b)<=e,`${m} ${a} != ${b}`),AT=Date.UTC(2027,0,5,3);
const wide=rows=>rows.map(x=>[...x,x[0]+B-1,x[4]*x[5]]);
/** A case of the study as the live reader would hand it over. */
const inputs=d=>({rows:wide(d.rows),at:d.at,btc:scoreBtc(wide(d.btc),d.at),market:{m_r1h:d.want.m_r1h,m_r4h:d.want.m_r4h,m_r24h:d.want.m_r24h},rank:d.rank,launched:d.launched,funding:d.fund.map(([t,rate])=>({t,rate})),
 binance:d.kl?{klines:d.kl.map(k=>[k[0],'0','0','0',String(k[1]),'0',0,String(k[2]),k[3],'0',String(k[4])]),oi:d.mx.map(x=>({t:x[0],oi:x[1],usd:x[2]})),topAccounts:d.mx.map(x=>({t:x[0],v:x[3]})),topPositions:d.mx.map(x=>({t:x[0],v:x[4]})),accounts:d.mx.map(x=>({t:x[0],v:x[5]})),premium:(d.pr??[]).map(x=>[x[0],0,0,0,String(x[1])])}:null});

test('every figure and the score are those of the study, with and without Binance',()=>{
 assert.ok(study.length>=5&&study.some(d=>!d.kl));
 for(const d of study){
  const f=scoreFeatures(inputs(d));
  for(const k of model.features){const a=f[k]??NaN,b=d.want[k]??NaN;assert.equal(Number.isNaN(a),Number.isNaN(b),d.symbol+' '+k);if(b===b)near(a,b,.003*(1+Math.abs(b)),d.symbol+' '+k)}
  near(model.score(f),d.p,.03,d.symbol);
 }
});
test('nothing that was not known when the candle closed changes the score',()=>{
 for(const d of study.slice(0,3)){
  const x=inputs(d),want=model.score(scoreFeatures(x)),later=(rows,step)=>[...rows,...[0,1,2].map(i=>rows.at(-1).map((v,j)=>j?Number(v)*3:d.at+i*step))];
  const y={...x,rows:later(x.rows,B),btc:scoreBtc(later(wide(d.btc),B),d.at),funding:[...x.funding,{t:d.at+H,rate:.5}]};
  if(x.binance){const s=l=>[...l,{...l.at(-1),t:Math.floor(d.at/B)*B,v:99,oi:1,usd:1}];y.binance={klines:later(x.binance.klines,B),oi:s(x.binance.oi),topAccounts:s(x.binance.topAccounts),topPositions:s(x.binance.topPositions),accounts:s(x.binance.accounts),premium:later(x.binance.premium,B)}}
  // The positions of the last quarter of an hour count only once they are five minutes old.
  assert.equal(model.score(scoreFeatures(y)),want,d.symbol);
 }
});
test('a young coin has no score; missing figures are NaN and the model reads them',()=>{
 const d=study.find(d=>d.kl),x=inputs(d);assert.equal(scoreFeatures({...x,launched:d.at-3*D}),null);
 const f=scoreFeatures({...x,binance:{...x.binance,oi:[],topAccounts:[],topPositions:[],accounts:[],premium:[]}});for(const k of ['oi1h','oiq','tlc','tlcd','gl'])assert.ok(Number.isNaN(f[k]),k);assert.ok(Number.isFinite(f.tk1h));
 assert.ok(Number.isFinite(model.score(f)));assert.equal(model.score({}),null);
 assert.equal(scoreFeatures({...x,rows:x.rows.filter(r=>r[0]<d.at-20*B)}),null,'no price for over an hour');
});
test('a damaged model file is refused',()=>{
 assert.equal(model.features.length,59);
 for(const bad of [null,{...RAW,v:2},{...RAW,leaf:RAW.leaf.slice(0,400)},{...RAW,left:RAW.right.slice(0,4000)},{...RAW,features:RAW.features.slice(0,5)},{...RAW,trees:3}])assert.throws(()=>scoreModel(bad),/SCORE_MODEL_INVALID/);
});
test('the market\'s mean move: closed hours only, young and unreadable coins left out',()=>{
 const hour=AT,rows=k=>Array.from({length:28},(_,i)=>[hour-(27-i)*H,0,0,0,i===27?999:100+k*(i>=26?1:0)]);
 const m=scoreMarket([{rows:rows(2),launched:hour-90*D},{rows:rows(4),launched:hour-90*D},{rows:rows(50),launched:hour-2*D},{rows:[],launched:null}],hour);
 near(m.m_r1h,3);near(m.m_r4h,3);near(m.m_r24h,3);
});

const spike=(at,{drop=.05,p=100}={})=>Array.from({length:62},(_,i)=>{const t=at-(61-i)*B,j=i-55;let o=p,c=p,h=p*1.001,l=p*.999;if(j>=0&&j<5){o=p*(1-drop*j/5);c=p*(1-drop*(j+1)/5);h=o*1.0005;l=c*.9995}else if(j===5){o=p*(1-drop);l=o*.995;c=o*1.004;h=c*1.0002}else if(j>5){o=c=p*(1-drop)*1.004;h=o;l=o}return [t,o,h,l,c,10*(j>=0?5:1),t+B-1,1000]});
test('a spike that has turned is an event; a calm coin, a hole or a candle too few is not',()=>{
 const rows=spike(AT),e=scoreEvent({rows,symbol:'AAAUSDT',at:AT});assert.equal(e.spike,'DOWN');assert.ok(e.movePct>4);
 assert.equal(scoreEvent({rows:spike(AT,{drop:.005}),symbol:'AAAUSDT',at:AT}),null);assert.equal(scoreEvent({rows:rows.filter(r=>r[0]!==AT-9*B),symbol:'AAAUSDT',at:AT}),null);assert.equal(scoreEvent({rows,symbol:'AAAUSDT',at:AT+2*B}),null);
});
test('costs, sizes and whole contracts',()=>{
 assert.deepEqual([0,19,20,99,100,199].map(scoreCost),[.21,.21,.31,.31,.51,.51]);
 near(scoreSize(1),5/48**.5);assert.equal(scoreSize(.1),1.5);assert.equal(scoreSize(9),.4);
 const contract={contractSizeBase:'10',contractStep:'1',minContracts:1};assert.deepEqual(scoreOrder({price:2,usd:675,contract}),{qty:33,usd:660});assert.equal(scoreOrder({price:2000,usd:675,contract}),null);assert.equal(scoreOrder({price:2,usd:675,contract:null}),null);
 assert.equal(scoreBookPrice([[10,1],[11,3]],2),10.5);assert.equal(scoreBookPrice([[10,1]],2),null);
});
test('the best scores first, ten places, six one way, one a coin',()=>{
 const book=SCORE_BOOKS[0],s=(i,score)=>({symbol:`C${String(i).padStart(2,'0')}USDT`,score,edge:Math.abs(score)-.5}),L=Array.from({length:9},(_,i)=>s(i,4+i)),S=Array.from({length:9},(_,i)=>s(20+i,-4-i));
 const picks=scorePick([...L,...S,s(50,3.4)],[],book),got=picks.filter(p=>!p.why).map(p=>p.signal.score);
 assert.equal(got.length,10);assert.ok(Math.max(got.filter(x=>x>0).length,got.filter(x=>x<0).length)<=6);assert.deepEqual([got[0],got[1]],[12,-12]);assert.ok(!picks.some(p=>p.signal.score===3.4),'2.9 above the costs is not over 3');
 assert.equal(scorePick([s(1,9)],[{symbol:'C01USDT',direction:'SHORT'}],book)[0].why,'SAME_COIN');
 assert.equal(scorePick([s(1,9)],Array.from({length:6},(_,i)=>({symbol:'X'+i,direction:'LONG'})),book)[0].why,'SIDE_FULL');assert.equal(scorePick([s(1,-9)],Array.from({length:10},(_,i)=>({symbol:'X'+i,direction:i%2?'LONG':'SHORT'})),book)[0].why,'SLOTS_FULL');
});

const mins=(from,list)=>list.map((p,i)=>{const o=Array.isArray(p)?p:[p,p,p,p];return [from+i*M,...o,1,from+(i+1)*M-1,100]});
const T=o=>scoreTrade({entryAt:AT,entry:100,direction:'LONG',tp:6,stop:50,now:AT+300*M,...o});
test('a trade: the target only when traded through, the stop first, four hours, funding and fees',()=>{
 let t=T({rows:mins(AT,[100,[100,106.02,100,101],101]),now:AT+3*M});assert.equal(t.status,'OPEN','touched, not beyond');
 t=T({rows:mins(AT,[100,[100,106.2,100,101]])});assert.equal(t.reason,'TP');assert.equal(t.exit,106);near(t.net,.06-.0005-.0002*1.06);
 t=T({rows:mins(AT,[[100,107,45,60]])});assert.equal(t.reason,'STOP','both in one minute: the stop');near(t.exit,50*.998);
 t=T({rows:mins(AT,[60,[40,41,39,40]])});near(t.exit,40*.998,1e-9,'opened beyond the stop');
 t=T({direction:'SHORT',rows:mins(AT,[[100,101,93.9,95]])});assert.equal(t.reason,'TP');assert.equal(t.exit,94);
 t=T({stop:null,direction:'SHORT',rows:mins(AT,[100,240]),now:AT+2*M});assert.equal(t.status,'OPEN');near(t.move,-1.4);
 const all=mins(AT,Array(245).fill(101));t=T({rows:all});assert.equal(t.reason,'TIME');near(t.exit,101*.9988);assert.equal(t.exitAt,AT+4*H);
 t=T({rows:all,exitBook:{at:AT+4*H+4000,price:100.5},funding:[{t:AT+H,rate:.001},{t:AT+5*H,rate:.1},{t:AT,rate:.1}]});assert.equal(t.exit,100.5);near(t.funding,-.001);near(t.net,.005-.001-.0005-.0005*1.005);
 t=T({rows:mins(AT,Array(60).fill(90)),now:AT+4*H+10*M});assert.equal(t.status,'OPEN','the candles may still come');t=T({rows:mins(AT,Array(60).fill(90)),now:AT+4*H+31*M});assert.equal(t.reason,'GONE');near(t.exit,89.1);
});
test('the minute of the entry does not count: its high may have been before it',()=>{
 const rows=mins(AT,[[100,120,100,100],100]);assert.equal(T({rows,entryAt:AT+20_000,now:AT+2*M}).status,'OPEN');assert.equal(T({rows,entryAt:AT,now:AT+2*M}).reason,'TP');
});

test('Binance names: thousands taken off, only trading perpetuals; and the same coin by its price',()=>{
 const s=(symbol,o={})=>({symbol,status:'TRADING',contractType:'PERPETUAL',...o}),m=binanceNames({symbols:[s('BTCUSDT'),s('1000PEPEUSDT'),s('1000000BOBUSDT'),s('BOBUSDT'),s('OLDUSDT',{status:'SETTLING'}),s('BTCUSDT_270326',{contractType:'CURRENT_QUARTER'}),s('ETHUSDC')]});
 assert.deepEqual(m.get('PEPEUSDT'),['1000PEPEUSDT']);assert.deepEqual(m.get('BOBUSDT'),['1000000BOBUSDT','BOBUSDT']);assert.deepEqual(m.get('BTCUSDT'),['BTCUSDT']);assert.equal(m.get('OLDUSDT'),undefined);assert.throws(()=>binanceNames({code:-1}));
 const rows=mins(AT,Array(50).fill(2)),k=f=>rows.map((r,i)=>[r[0],0,0,0,String(f(i))]);assert.equal(sameCoin(rows,k(()=>2000.5)),true);assert.equal(sameCoin(rows,k(i=>2+i/10)),false);assert.equal(sameCoin(rows,[]),false);
});

/** A venue made of one candle function: what the feed reads, counted. */
function venue({now,binance={},fail=()=>false}={}){
 const calls=[],step={'5m':B,'1m':M,'1h':H},price=(s,t)=>100+Math.sin(t/7e6+s.length);
 const gate={contracts:null,rawContracts:new Map(),
  async loadContracts(){const m=new Map();for(let i=0;i<60;i++){const s=`C${i}USDT`;m.set(s,{symbol:s,tradable:true,contractSizeBase:'0.1',contractStep:'1',minContracts:1});gate.rawContracts.set(s,{launch_time:AT/1000-90*86400})}m.set('BTCUSDT',{symbol:'BTCUSDT',tradable:true,contractSizeBase:'0.1',minContracts:1});m.set('TSLAUSDT',{symbol:'TSLAUSDT',tradable:true,tradfi:true});gate.rawContracts.set('BTCUSDT',{create_time:1.4e9});return gate.contracts=m},
  async tickers(){return [...gate.contracts.keys()].map((s,i)=>({contract:s.replace('USDT','_USDT'),volume_24h_quote:String(1e6+i)}))},
  async klines(s,iv,n,{to}={}){calls.push([s,iv,n,to]);if(fail(s,iv))throw Error('HTTP_502');const x=step[iv],end=Math.floor((to??now())/x)*x;return Array.from({length:Math.min(n,2000)},(_,i)=>{const t=end-(Math.min(n,2000)-1-i)*x,p=price(s,t);return [t,p,p*1.001,p*.999,p,5,t+x-1,500]})},
  async fundingHistory(){return []},async depthBook(){const mid=price('C1USDT',now());return {ok:true,mid,levels:{asks:[[mid*1.001,1e6]],bids:[[mid*.999,1e6]]}}}};
 const feed=new GateScoreFeed({gate,now,binance:async p=>{calls.push(['BN',p]);const k=Object.keys(binance).find(k=>p.includes(k));if(!k)throw Error('Binance HTTP 418');return binance[k](p)}});
 return {gate,feed,calls,price};
}
const listed=(...names)=>({exchangeInfo:()=>({symbols:names.map(symbol=>({symbol,status:'TRADING',contractType:'PERPETUAL'}))})});
test('the feed: 2,400 candles in two reads, coins only, and a coin whose Binance candles fail is not scored as if it were not listed',async()=>{
 const now=()=>AT+9000,a=venue({now,binance:listed('C1USDT')});const u=await a.feed.universe();assert.equal(u.length,61);assert.equal(u[0].rank,0);assert.ok(!u.some(x=>x.symbol==='TSLAUSDT'));
 const rows=await a.feed.history('C5USDT',AT);assert.equal(rows.length,2400);assert.equal(rows.at(-1)[0],AT-B);assert.equal(rows[0][0],AT-2400*B);rows.reduce((p,r)=>{assert.equal(r[0]-p,B);return r[0]},rows[0][0]-B);
 const x=await a.feed.inputs({symbol:'C5USDT',rank:3},AT);assert.equal(x.binance,null,'not listed');assert.ok(Number.isFinite(model.score(scoreFeatures(x))));
 await assert.rejects(a.feed.inputs({symbol:'C1USDT',rank:1},AT),/418/);
 const reads=a.calls.filter(c=>c[1]==='1h').length;await a.feed.marketAt(AT+B);assert.equal(a.calls.filter(c=>c[1]==='1h').length,reads,'the market is read once an hour');
 const b=venue({now,binance:{...listed('C1USDT'),'/klines':()=>Array.from({length:499},(_,i)=>{const t=AT-(498-i)*B;return [t,'1','1','1',String(b.price('C1USDT',t)),'1',t+B-1,'1000',10,'1','600']})}});await b.feed.universe();
 const y=await b.feed.inputs({symbol:'C1USDT',rank:1},AT);assert.equal(y.binance.name,'C1USDT');assert.equal(y.binance.missing,5,'the lesser figures may be missing');near(scoreFeatures(y).tk1h,.2);
 const c=venue({now,fail:(s,iv)=>iv==='1h'});await c.feed.universe();await assert.rejects(c.feed.marketAt(AT),/SCORE_MARKET_INCOMPLETE/);
 const old=venue({now:()=>AT-B-1000});await old.feed.universe();await assert.rejects(old.feed.history('C5USDT',AT),/CANDLES_NOT_READY/);
});

/** A ledger on a clock of its own, with chosen prices and faults. */
function bench({dir=tmp(),scores={},start=AT+8000,mid=()=>100,spread=.0005,minutes=()=>[],notify,fail={}}={}){
 const clock={t:start},reads=[];
 const feed={async universe(){if(fail.universe)throw Error('HTTP_429');return Object.keys(scores).map((symbol,rank)=>({symbol,rank}))},async recent(symbol,at){reads.push(symbol);return {rows:spike(at),cached:true}},
  async inputs(){throw Error('SET_BY_RIG')},contract:()=>({contractSizeBase:'0.01',contractStep:'1',minContracts:1}),async minutes(s,from){if(fail.minutes)throw Error('HTTP_502');return minutes(s,from,clock.t)},async funding(){return []},
  async book(s){if(fail.book)throw Error('X');const m=mid(s,clock.t);return {ok:true,mid:m,levels:{asks:[[m*(1+spread),1e9]],bids:[[m*(1-spread),1e9]]}}}};
 const p=new GateScorePaper({directory:dir,feed,model:RAW,capitalUSD:10_000,now:()=>clock.t,notify});
 return {p,clock,feed,dir,reads,scores};
}
const study0=inputs(study[0]);
/** With chosen scores: every coin has the candles of the study, and the model answers by its rank. */
function rig(o){
 const b=bench(o);b.feed.inputs=async e=>{if(o.fail?.[e.symbol])throw Error('HTTP_502');return {...study0,rank:e.rank}};
 b.p.model={score:f=>b.scores[Object.keys(b.scores)[f.rk]]};return b;
}
test('the ledger: enters at the book, both books by their own rule, once a candle, and closes at the target',async()=>{
 const px=study0.rows.at(-1)[4],b=rig({scores:{AAAUSDT:4,BBBUSDT:-3,CCCUSDT:1},mid:()=>px,minutes:(s,from,now)=>mins(Math.ceil(from/M)*M,Array(Math.max(0,Math.floor((now-from)/M))).fill(0).map((_,i)=>i===5?[px,px*1.07,px,px]:px))});
 assert.equal(await b.p.tick(),true);const s=b.p.status(),[main,win]=s.books;
 assert.deepEqual(main.open.map(t=>[t.symbol,t.direction]),[['AAAUSDT','LONG']]);assert.deepEqual(win.open.map(t=>t.symbol).sort(),['AAAUSDT','BBBUSDT']);
 const t=main.open[0];near(t.entry,px*1.0005,px*1e-9);near(t.slipPct,.05,1e-6);assert.ok(t.usd<=10_000*.15&&t.usd>10_000*.03);assert.equal(s.last.scored,3);
 await b.p.tick();assert.equal(b.p.status().totals.candles,1,'the same candle is not looked at twice');assert.equal(await b.p.tick(),false,'nothing to do');
 // Eight minutes later: the next candle, the target reached meanwhile.
 b.clock.t+=8*M;b.p.model={score:()=>0};await b.p.tick();const n=b.p.status();assert.equal(n.books[0].closed[0].trade.reason,'TP');assert.ok(n.books[0].stats.netUSD>0);assert.equal(n.books[1].open.length,1,'the short is still on');assert.equal(n.books[1].stats.trades,1);
 // A restart: the same trades.
 const again=new GateScorePaper({directory:b.dir,feed:b.feed,model:RAW,now:()=>b.clock.t});assert.deepEqual(again.status().books.map(x=>x.stats),n.books.map(x=>x.stats));await again.tick();assert.equal(again.status().totals.candles,2);
});
test('a thin book, a jump and a late look are not entered; a free place goes to the next signal',async()=>{
 const px=study0.rows.at(-1)[4],one=async o=>{const b=rig({scores:{AAAUSDT:9},mid:()=>px,...o});await b.p.tick();return b.p.state};
 let s=await one({spread:.006});assert.equal(s.trades.length,0);assert.equal(s.left['main:BOOK_THIN'],1);s=await one({mid:()=>px*1.4});assert.equal(s.left['main:GAP'],1);s=await one({fail:{book:true}});assert.equal(s.left['main:NO_BOOK'],1);
 s=await one({start:AT+7*M});assert.equal(s.lastBar,AT+B);
 const names=Object.fromEntries(Array.from({length:8},(_,i)=>[`C${i}USDT`,20-i])),b=rig({scores:names,mid:()=>px}),book=b.feed.book;b.feed.book=async n=>n==='C0USDT'?{ok:false}:book(n);await b.p.tick();
 assert.deepEqual(b.p.status().books[0].open.map(t=>t.symbol).sort(),['C1USDT','C2USDT','C3USDT','C4USDT','C5USDT','C6USDT']);assert.equal(b.p.state.left['main:SIDE_FULL'],1);
});
test('faults stay inside: a coin, the list, the prices, the disk; missed candles are counted, not made up for',async()=>{
 const px=study0.rows.at(-1)[4],fail={AAAUSDT:true},b=rig({scores:{AAAUSDT:9,BBBUSDT:9},mid:()=>px,fail});await b.p.tick();assert.deepEqual(b.p.status().books[0].open.map(t=>t.symbol),['BBBUSDT']);assert.equal(b.p.status().day.unread,1);
 fail.universe=true;fail.minutes=true;b.clock.t+=3*B;assert.equal(await b.p.tick(),true);let s=b.p.status();assert.equal(s.error,'HTTP_429');assert.equal(s.totals.missed,2);assert.equal(s.books[0].open[0].fault,'HTTP_502');
 b.clock.t+=2*D;await b.p.tick();assert.equal(b.p.status().books[0].closed[0].trade.reason,'LOST');
 fail.universe=false;b.clock.t+=B;await b.p.tick();assert.equal(b.p.status().error,null);
 b.p.file=path.join(b.dir,SCORE_PAPER_FILE,'x','y.json');b.clock.t+=B;await b.p.tick();assert.ok(b.p.status().error);
 assert.throws(()=>new GateScorePaper({feed:{},model:RAW}),/SCORE_FEED_REQUIRED/);
 const d=tmp();fs.writeFileSync(path.join(d,SCORE_PAPER_FILE),JSON.stringify({v:9}));assert.throws(()=>new GateScorePaper({directory:d,feed:b.feed,model:RAW}),/SCORE_PAPER_VERSION/);
});
test('four hours later the exit is what the book gives then',async()=>{
 const px=study0.rows.at(-1)[4],b=rig({scores:{AAAUSDT:9},mid:(s,t)=>t>AT+4*H?px*1.02:px,minutes:(s,from,now)=>mins(Math.ceil(from/M)*M,Array(Math.max(0,Math.floor((now-from)/M))).fill(px))});await b.p.tick();
 b.p.model={score:()=>0};b.clock.t=AT+4*H+12_000;await b.p.tick();const t=b.p.status().books[0].closed[0];assert.equal(t.trade.reason,'TIME');near(t.trade.exit,px*1.02*.9995,px*1e-9);
});
test('judged once by what was written down, and said until it has gone out',async()=>{
 let ok=false;const said=[],b=rig({scores:{AAAUSDT:0},notify:t=>{said.push(t);return ok}});await b.p.tick();
 const t=i=>({id:'x'+i,book:'main',symbol:'AAAUSDT',direction:'LONG',usd:100,slipPct:.1,trade:{status:'CLOSED',reason:'TP',net:i%4?.02:-.03,exitAt:AT+i*M,entryAt:AT}});
 b.p.state.trades.push(...Array.from({length:SCORE_REVIEW.trades-1},(_,i)=>t(i)));b.clock.t+=B;await b.p.tick();assert.equal(said.length,0);
 b.p.state.trades.push(t(59));for(const good of [false,true,true]){ok=good;b.clock.t+=B;await b.p.tick();await new Promise(r=>setImmediate(r))}
 assert.equal(said.length,2);assert.match(said[0],/60건.*\n승률 75%.*[\s\S]*충족/);assert.equal(b.p.state.review.good,true);
});
test('the figures of a book',()=>{
 const t=(net,exitAt,o={})=>({id:String(exitAt),symbol:'A',direction:'LONG',usd:1000,slipPct:.1,trade:{status:'CLOSED',reason:'TP',net,exitAt},...o}),s=scoreStats([t(.05,AT),t(-.08,AT+D),t(.01,AT+2*D,{direction:'SHORT'}),{id:'o',symbol:'B',direction:'SHORT',usd:500,slipPct:.3,trade:{status:'OPEN',net:.02}}],10_000);
 near(s.netUSD,-20);near(s.maxDrawdownUSD,80);near(s.winPct,200/3);near(s.profitFactor,.75);near(s.openUSD,10);near(s.slipPct,.15);assert.equal(s.short.trades,1);assert.equal(scoreStats([],1).winPct,null);
});
test('the page: plain words, no order, nothing unescaped; and the ledger cannot reach the account',async()=>{
 const px=study0.rows.at(-1)[4],b=rig({scores:{'AAAUSDT':9},mid:()=>px});assert.match(scorePaperHTML(null),/준비되지/);await b.p.tick();const p=b.p.status();p.books[0].open[0].symbol='<img>USDT';
 const html=scorePaperHTML(p);assert.match(html,/실제 주문은 내지 않습니다/);assert.match(html,/승률형/);assert.doesNotMatch(html,/<img>|undefined|NaN|<button/);
 for(const f of ['gate_score.mjs','gate_score_feed.mjs','gate_score_paper.mjs'])assert.doesNotMatch(fs.readFileSync(path.join(root,f),'utf8'),/live_clients|GateTradeClient|placeOrder|API_KEY|API_SECRET/,f);
 const server=fs.readFileSync(path.join(root,'server.mjs'),'utf8');assert.match(server,/GATE_SCORE!=='off'/);assert.match(server,/report\.gateScore=/);assert.match(server,/\/api\/gate\/score/);
});
