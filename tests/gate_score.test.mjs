// 점수 단타 (gate_score.mjs, gate_score_feed.mjs, gate_score_paper.mjs, public/gate_score_ui.js): the same figures and the same score as the study, nothing
// of a candle that had not closed, the places and sizes, a trade worked out from traded prices, and that a fault or a restart does no harm. Nothing here can
// place an order.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {deflateRawSync,gunzipSync} from 'node:zlib';
import {SCORE_BAR as B,SCORE_BOOKS,SCORE_DAY as D,SCORE_HOUR as H,SCORE_MIN as M,SCORE_RULES as R,scoreBookPrice,scoreBtc,scoreCost,scoreEvent,scoreFeatures,scoreInterval,scoreMarket,scoreModel,scoreOrder,scorePick,scoreSize,scoreStats,scoreTrade} from '../gate_score.mjs';
import {GateScoreFeed,binanceNames,patientBinance,sameCoin} from '../gate_score_feed.mjs';
import {GateScorePaper,SCORE_PAPER_FILE} from '../gate_score_paper.mjs';
import {archiveRows,compareSeen,mergeSeen,seenVerdict,unzipOne} from '../research/score_live_check.mjs';
import {PublicReadBudget,countedReads} from '../public_read_budget.mjs';
import {scorePaperHTML} from '../public/gate_score_ui.js';
import {WHALE_ZONE_DEFAULTS} from '../whale_zones.mjs';
import {WHALE_CVD_DEFAULTS} from '../whale_cvd.mjs';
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
function venue({now,binance={},fail=()=>false,quote=()=>500}={}){
 const calls=[],step={'5m':B,'1m':M,'1h':H},price=(s,t)=>100+Math.sin(t/7e6+s.length);
 const gate={contracts:null,rawContracts:new Map(),
  async loadContracts(){const m=new Map();for(let i=0;i<60;i++){const s=`C${i}USDT`;m.set(s,{symbol:s,tradable:true,contractSizeBase:'0.1',contractStep:'1',minContracts:1});gate.rawContracts.set(s,{launch_time:AT/1000-90*86400})}m.set('BTCUSDT',{symbol:'BTCUSDT',tradable:true,contractSizeBase:'0.1',minContracts:1});m.set('TSLAUSDT',{symbol:'TSLAUSDT',tradable:true,tradfi:true});gate.rawContracts.set('BTCUSDT',{create_time:1.4e9});return gate.contracts=m},
  async tickers(){return [...gate.contracts.keys()].map((s,i)=>({contract:s.replace('USDT','_USDT'),volume_24h_quote:String(1e6+i)}))},
  async klines(s,iv,n,{to}={}){calls.push([s,iv,n,to]);if(fail(s,iv))throw Error('HTTP_502');const x=step[iv],end=Math.floor((to??now())/x)*x;return Array.from({length:Math.min(n,2000)},(_,i)=>{const t=end-(Math.min(n,2000)-1-i)*x,p=price(s,t);return [t,p,p*1.001,p*.999,p,5,t+x-1,quote(s,iv,t)]})},
  async fundingHistory(){return []},async depthBook(){const mid=price('C1USDT',now());return {ok:true,mid,levels:{asks:[[mid*1.001,1e6]],bids:[[mid*.999,1e6]]}}}};
 const feed=new GateScoreFeed({gate,now,binance:async p=>{calls.push(['BN',p]);const k=Object.keys(binance).find(k=>p.includes(k));if(!k)throw Error('Binance HTTP 418');return binance[k](p)}});
 return {gate,feed,calls,price,binance};
}
const listed=(...names)=>({exchangeInfo:()=>({symbols:names.map(symbol=>({symbol,status:'TRADING',contractType:'PERPETUAL'}))})});
test('the feed: 2,400 candles in two reads, coins only, and a coin whose Binance candles fail is not scored as if it were not listed',async()=>{
 const now=()=>AT+9000,a=venue({now,binance:listed('C1USDT')});const u=await a.feed.universe(AT);assert.equal(u.length,61);assert.equal(u[0].rank,0);assert.ok(!u.some(x=>x.symbol==='TSLAUSDT'));
 const rows=await a.feed.history('C5USDT',AT);assert.equal(rows.length,2400);assert.equal(rows.at(-1)[0],AT-B);assert.equal(rows[0][0],AT-2400*B);rows.reduce((p,r)=>{assert.equal(r[0]-p,B);return r[0]},rows[0][0]-B);
 const x=await a.feed.inputs({symbol:'C5USDT',rank:3},AT);assert.equal(x.binance,null,'not listed');assert.ok(Number.isFinite(model.score(scoreFeatures(x))));
 await assert.rejects(a.feed.inputs({symbol:'C1USDT',rank:1},AT),/418/);
 const reads=k=>a.calls.filter(c=>c[1]===k||c[0]===k).length;assert.equal(reads('1h'),61);await a.feed.marketAt(AT+B);assert.equal(reads('1h'),61,'the hour is read once');assert.ok(Object.values(x.market).every(Number.isFinite));
 const btc=reads('BTCUSDT');await Promise.all([1,2,3].map(()=>a.feed.btcAt(AT)));assert.equal(reads('BTCUSDT'),btc,'BTC once a candle');
 const b=venue({now,binance:{...listed('C1USDT'),'/klines':()=>Array.from({length:499},(_,i)=>{const t=AT-(498-i)*B;return [t,'1','1','1',String(b.price('C1USDT',t)),'1',t+B-1,'1000',10,'1','600']})}});await b.feed.universe(AT);await assert.rejects(b.feed.inputs({symbol:'C1USDT',rank:1},AT),/418/,'open interest that cannot be read');
 const slot=Math.floor((AT-B)/(3*B))*3*B;let newest=slot-3*B;b.binance['/futures/data/']=()=>[{timestamp:newest,longShortRatio:'1.5',sumOpenInterest:'10',sumOpenInterestValue:'20'}];b.binance['/premiumIndexKlines']=()=>[];
 const y=await b.feed.inputs({symbol:'C1USDT',rank:1},AT);assert.equal(y.binance.name,'C1USDT');assert.equal(y.binance.late,true);assert.deepEqual(y.binance.seen.slice(0,2),['C1USDT',slot]);assert.equal(y.binance.seen[3],null);assert.ok(b.calls.filter(c=>c[0]==='BN'&&c[1].includes('/futures/data/')).every(c=>c[1].includes('limit=500')));assert.deepEqual(y.binance.premium,[]);near(scoreFeatures(y).tk1h,.2);
 const n=()=>b.calls.filter(c=>c[0]==='BN'&&c[1].includes('/futures/data/')).length;newest=slot;let k=n();assert.equal((await b.feed.inputs({symbol:'C1USDT',rank:1},AT)).binance.late,false);assert.equal(n(),k+4,'a late quarter is asked for again');k=n();await b.feed.inputs({symbol:'C1USDT',rank:1},AT);assert.equal(n(),k,'a whole one is not');
 const old=venue({now:()=>AT-B-1000});await old.gate.loadContracts();await assert.rejects(old.feed.history('C5USDT',AT),/CANDLES_NOT_READY/);
});

test('the hour: ranked by its 24 closed hours without the spike of the running one; a failed read is not repeated for the same candle',async()=>{
 const now=()=>AT+62*M,at=AT+H,rank=async quote=>(await venue({now,quote}).feed.universe(at)).map(c=>c.symbol);
 assert.equal((await rank((s,iv,t)=>s==='C7USDT'&&t<at?900:500))[0],'C7USDT');assert.notEqual((await rank((s,iv,t)=>s==='C7USDT'&&t>=at?1e9:s==='C9USDT'?600:500))[0],'C7USDT');
 let bad=true;const c=venue({now,fail:(s,iv)=>bad&&iv==='1h'&&/[05]USDT/.test(s)}),reads=()=>c.calls.filter(x=>x[1]==='1h').length;
 for(let i=0;i<20;i++)await assert.rejects(c.feed.marketAt(at),/SCORE_HOUR_INCOMPLETE/);assert.equal(reads(),61+12,'and once more for those that failed');
 bad=false;await c.feed.marketAt(at+B);assert.equal(reads(),73+61,'tried again at the next candle');await c.feed.marketAt(at+2*B);assert.equal(reads(),73+61);
 const x=venue({now});await assert.rejects(x.feed.inputs({symbol:'C1USDT',rank:0},at));assert.equal(x.feed.contract('C1USDT'),null);const y=venue({now});await y.feed.ready();assert.ok(y.feed.contract('C1USDT'));
 await y.feed.minutes('C1USDT',now()-8*D,now()-7*D+5*H);assert.ok(y.calls.at(-1)[2]<500);assert.deepEqual(await y.feed.minutes('C1USDT',now()-9*D,now()-8*D),[]);
});
test('Binance reads stand back for the rest of the server, wait, and give up in time for the entries',async()=>{
 const clock={t:AT+M},budget=new PublicReadBudget({now:()=>clock.t}),sent=[],get=async p=>{const r=budget.reserve(p);assert.ok(r.ok);sent.push([clock.t,p]);return []},sleep=async ms=>{clock.t+=ms};
 const read=patientBinance({get,budget,now:()=>clock.t,sleep});
 for(let i=0;i<72;i++)budget.reserve('/fapi/v1/aggTrades');assert.equal(budget.snapshot().usedWeight,1440);
 await read('/fapi/v1/klines?limit=499',AT+4.5*M);assert.ok(sent[0][0]>=AT+2*M,'the others\' minute has passed');
 for(let i=0;i<718;i++)await read('/x',AT+4.5*M);assert.equal(budget.snapshot().usedWeight,720);await read('/x',AT+4.5*M);assert.ok(sent.at(-1)[0]>=sent[0][0]+M,'never over 40 %');
 const until=clock.t+20_000;budget.rateLimited(429,300);await assert.rejects(read('/x',until),/BINANCE_BUSY/);assert.ok(clock.t<=until+1000);await assert.rejects(read('/x',until),/BINANCE_BUSY/,'no wait when it is over');
 const c2={t:AT},few=patientBinance({get:async()=>1,budget:{snapshot:()=>({usedWeight:0,maxWeightPerMinute:1800,cooldownUntil:0})},stats:3,now:()=>c2.t,sleep:async ms=>{c2.t+=ms}});
 for(let i=0;i<3;i++)await few('/futures/data/x');await assert.rejects(few('/futures/data/x'),/BINANCE_BUSY/);assert.equal(await few('/fapi/v1/klines'),1);c2.t=AT+6*M;assert.equal(await few('/futures/data/x'),1);
 // Two ledgers with one list: what one of them read counts for the other, which leaves the first some room.
 const c3={t:AT},both=[],one=stats=>patientBinance({get:async()=>1,budget:{snapshot:()=>({usedWeight:0,maxWeightPerMinute:1800,cooldownUntil:0})},stats,sent:both,now:()=>c3.t,sleep:async ms=>{c3.t+=ms}}),a=one(5),b=one(3);
 await a('/futures/data/x');for(let i=0;i<2;i++)await b('/futures/data/x');await assert.rejects(b('/futures/data/x'),/BINANCE_BUSY/);for(let i=0;i<2;i++)await a('/futures/data/x');await assert.rejects(a('/futures/data/x'),/BINANCE_BUSY/);assert.equal(both.length,5);assert.equal(await b('/futures/data/x',AT+6*M),1);assert.ok(c3.t>=AT+5*M);
});

test('reads that Binance counts but does not weigh neither wait for the shared minute nor use it up, and a pause holds for both',async()=>{
 const clock={t:AT},now=()=>clock.t,budget=new PublicReadBudget({now}),sent=[],got=[],sleep=async ms=>{clock.t+=ms},get=async(p,b)=>{const r=b.reserve(p);assert.ok(r.ok,r.code);got.push([clock.t,p]);return []};
 const full=n=>{while(budget.reserve('/fapi/v1/klines?limit=150').ok&&budget.snapshot().usedWeight<n);},rank=patientBinance({budget,share:.55,stats:850,sent,counted:countedReads(budget,{now}),get,now,sleep});
 // Nothing of the shared minute is left: the counted reads go out all the same, 400 in a minute, and leave no trace in it.
 full(1800);assert.equal(budget.snapshot().usedWeight,1800);for(let i=0;i<400;i++)await rank('/futures/data/openInterestHist?symbol=A',AT+9*M);assert.equal(clock.t,AT);assert.equal(budget.snapshot().usedWeight,1800);assert.deepEqual(rank.waited,{times:0,used:0});
 await rank('/futures/data/openInterestHist?symbol=A',AT+9*M);assert.ok(clock.t>=AT+M&&clock.t<AT+M+2000,'the 401st waits a minute');assert.ok(rank.waited.times>0);assert.equal(rank.waited.used,0,'and that was not for the others');
 // As many as may go in five minutes, whoever sent them.
 for(let i=401;i<850;i++)await rank('/futures/data/x',AT+9*M);assert.equal(sent.length,850);await assert.rejects(rank('/futures/data/x',clock.t+10_000),/BINANCE_BUSY/);
 // What is weighed may use the shared minute up to a little below where the real scalp's whale zones stop. With 30 %, as before 2026-12-29 21:00, a server that is always a third busy never let it through.
 clock.t=AT+20*M;full(700);await rank('/fapi/v1/klines?limit=6',AT+20*M);assert.equal(budget.snapshot().usedWeight,701);await assert.rejects(patientBinance({budget,share:.3,sent:[],get,now,sleep:async()=>{clock.t+=1000;full(700)}})('/fapi/v1/klines?limit=6',AT+29*M),/BINANCE_BUSY/);
 clock.t=AT+40*M;full(990);const from=clock.t;await rank('/fapi/v1/klines?limit=6',from+9*M);assert.ok(clock.t>=from+M);assert.equal(rank.waited.used,990);
 for(const d of [WHALE_ZONE_DEFAULTS,WHALE_CVD_DEFAULTS])assert.ok(.55*1800+20<=(1-d.reservePct/100)*1800,'a page of the whale zones still fits when the ledger has read up to its share');
 // The venue asks for a pause: on whichever side it was heard, both stop.
 clock.t=AT+60*M;const counted=countedReads(budget,{now});counted.rateLimited(429,'120');for(const b of [budget,counted])assert.equal(b.reserve('/futures/data/x').code,'BINANCE_PUBLIC_COOLDOWN');await assert.rejects(rank('/futures/data/x',clock.t+5000),/BINANCE_BUSY/);await rank('/futures/data/x',clock.t+3*M);assert.ok(clock.t>=AT+62*M);
 // Together they stay under the 2,400 a minute of the venue, even if it weighed them after all.
 assert.ok(new PublicReadBudget().maxWeight+400<=2400);
 const src=fs.readFileSync(path.join(root,'server.mjs'),'utf8');assert.match(src,/patientBinance\(\{budget:publicReadBudget,share:\.55,stats:850,sent:binanceStatsReads,counted:countedReads\(publicReadBudget\),get:\(path,budget\)=>budgetedPublicRead\(path,\{budget,timeoutMs:8000\}\)\}\)/);
});

/** A ledger on a clock of its own, with chosen prices and faults. */
function bench({dir=tmp(),scores={},start=AT+M+2000,mid=()=>100,spread=.0005,minutes=()=>[],notify,busy,fail={}}={}){
 const clock={t:start},reads=[];
 const feed={async universe(){if(fail.universe)throw Error('HTTP_429');return Object.keys(scores).map((symbol,rank)=>({symbol,rank}))},async recent(symbol,at){reads.push(symbol);return {rows:spike(at),cached:true}},
  async inputs(){throw Error('SET_BY_RIG')},async ready(){feed.known=true},contract:()=>feed.known===false?null:({contractSizeBase:'0.01',contractStep:'1',minContracts:1}),async minutes(s,from,to){reads.push('1m');if(fail.minutes)throw Error('HTTP_502');return minutes(s,from,to)},async funding(){return []},
  async book(s){if(fail.book)throw Error('X');const m=mid(s,clock.t);return {ok:true,mid:m,levels:{asks:[[m*(1+spread),1e9]],bids:[[m*(1-spread),1e9]]}}}};
 const p=new GateScorePaper({directory:dir,feed,model:RAW,capitalUSD:10_000,now:()=>clock.t,notify,busy});
 // The candle is scored, and four minutes later the entries are made.
 const enter=async()=>{await p.tick();clock.t=p.state.lastBar+R.enterMs+2000;return p.tick()};
 return {enter,p,clock,feed,dir,reads,scores};
}
const study0=inputs(study[0]);
/** With chosen scores: every coin has the candles of the study, and the model answers by its rank. */
function rig(o){
 const b=bench(o);b.feed.inputs=async e=>{if(o.fail?.[e.symbol])throw Error('HTTP_502');return {...study0,rank:e.rank}};
 b.p.model={score:f=>b.scores[Object.keys(b.scores)[f.rk]]};return b;
}
test('the ledger: enters at the book, both books by their own rule, once a candle, and closes at the target',async()=>{
 const px=study0.rows.at(-1)[4],b=rig({scores:{AAAUSDT:4,BBBUSDT:-3,CCCUSDT:1},mid:()=>px,minutes:(s,from,now)=>mins(Math.ceil(from/M)*M,Array(Math.max(0,Math.floor((now-from)/M))).fill(0).map((_,i)=>i===5?[px,px*1.07,px,px]:px))});
 assert.equal(await b.p.tick(),true);assert.equal(b.p.state.trades.length,0,'not before five minutes, as in the study');assert.equal(b.p.state.pending.signals.length,2);await b.p.tick();assert.equal(b.p.state.trades.length,0);
 b.clock.t=AT+5*M+2000;assert.equal(await b.p.tick(),true);assert.equal(b.p.state.pending,null);const s=b.p.status(),[main,win]=s.books;
 assert.deepEqual(main.open.map(t=>[t.symbol,t.direction]),[['AAAUSDT','LONG']]);assert.deepEqual(win.open.map(t=>t.symbol).sort(),['AAAUSDT','BBBUSDT']);
 const t=main.open[0];assert.equal(t.entryAt,AT+5*M+2000);near(t.entry,px*1.0005,px*1e-9);near(t.slipPct,.05,1e-6);assert.ok(t.usd<=10_000*.15&&t.usd>10_000*.03);assert.equal(s.last.scored,3);
 await b.p.tick();assert.equal(b.p.status().totals.candles,1,'the same candle is not looked at twice');assert.equal(await b.p.tick(),false,'nothing to do');
 // Eight minutes later: another candle, the target reached meanwhile.
 b.clock.t+=8*M;b.p.model={score:()=>0};await b.p.tick();const n=b.p.status();assert.equal(n.books[0].closed[0].trade.reason,'TP');assert.ok(n.books[0].stats.netUSD>0);assert.equal(n.books[1].open.length,1,'the short is still on');assert.equal(n.books[1].stats.trades,1);
 // A restart: the same trades.
 const again=new GateScorePaper({directory:b.dir,feed:b.feed,model:RAW,now:()=>b.clock.t});assert.deepEqual(again.status().books.map(x=>x.stats),n.books.map(x=>x.stats));await again.tick();assert.equal(again.status().totals.candles,2);
 // A restart between the score and the entry: entered all the same, unless it took too long.
 for(const [wait,n] of [[5.5*M,1],[8*M,0]]){const c=rig({scores:{AAAUSDT:4},mid:()=>px});await c.p.tick();c.clock.t=AT+wait;c.feed.known=false;const q=new GateScorePaper({directory:c.dir,feed:c.feed,model:RAW,now:()=>c.clock.t});await q.tick();assert.equal(q.status().books[0].open.length,n);assert.equal(q.state.left['main:LATE']??0,1-n)}
});
test('a thin book, a jump and a late look are not entered; a free place goes to the next signal',async()=>{
 const px=study0.rows.at(-1)[4],one=async o=>{const b=rig({scores:{AAAUSDT:9},mid:()=>px,...o});await b.enter();return b.p.state};
 let s=await one({spread:.006});assert.equal(s.trades.length,0);assert.equal(s.left['main:BOOK_THIN'],1);assert.deepEqual([s.fills.main.tries,s.fills.main.thin],[1,1]);near(s.fills.main.slips[0],.6,1e-6);s=await one({mid:()=>px*1.4});assert.equal(s.left['main:GAP'],1);s=await one({fail:{book:true}});assert.equal(s.left['main:NO_BOOK'],1);
 s=await one({start:AT+4.5*M});assert.equal(s.totals.missed,1);assert.equal(s.totals.candles,0,'too late to be read before the entry');
 let busy=true;const w=rig({scores:{AAAUSDT:9},mid:()=>px,busy:()=>busy});assert.equal(await w.p.tick(),false,'the real scalp reads first');busy=false;w.clock.t+=5000;assert.equal(await w.p.tick(),true);
 const names=Object.fromEntries(Array.from({length:8},(_,i)=>[`C${i}USDT`,20-i])),b=rig({scores:names,mid:()=>px}),book=b.feed.book;b.feed.book=async n=>n==='C0USDT'?{ok:false}:book(n);await b.enter();
 assert.deepEqual(b.p.status().books[0].open.map(t=>t.symbol).sort(),['C1USDT','C2USDT','C3USDT','C4USDT','C5USDT','C6USDT']);assert.equal(b.p.state.left['main:SIDE_FULL'],1);
});
test('faults stay inside: a coin, the list, the prices, the disk; missed candles are counted, not made up for',async()=>{
 const px=study0.rows.at(-1)[4],fail={AAAUSDT:true},b=rig({scores:{AAAUSDT:9,BBBUSDT:9},mid:()=>px,fail});await b.enter();assert.deepEqual(b.p.status().books[0].open.map(t=>t.symbol),['BBBUSDT']);assert.equal(b.p.status().day.unread,1);
 fail.universe=true;fail.minutes=true;b.clock.t=AT+3*B+M;assert.equal(await b.p.tick(),true);let s=b.p.status();assert.equal(s.error,'HTTP_429');assert.equal(s.totals.missed,2);assert.equal(s.books[0].open[0].fault,'HTTP_502');
 const n=b.reads.length;b.clock.t+=5*H;await b.p.tick();for(let i=0;i<60;i++){b.clock.t+=5000;await b.p.tick()}assert.ok(b.reads.length-n<=4,'a trade that is over and cannot be read is not asked for every ten seconds');
 b.clock.t+=2*D;await b.p.tick();assert.equal(b.p.status().books[0].closed[0].trade.reason,'LOST');
 fail.universe=false;b.clock.t=Math.ceil(b.clock.t/B)*B+M;await b.p.tick();assert.equal(b.p.status().error,null);
 {const missed=b.p.state.totals.missed,f=path.join(tmp(),SCORE_PAPER_FILE);fs.writeFileSync(f,JSON.stringify({...b.p.state,scanning:true}));assert.equal(new GateScorePaper({directory:path.dirname(f),feed:b.feed,model:RAW}).state.totals.missed,missed+1,'stopped in the middle of a candle')}
 b.p.file=path.join(b.dir,SCORE_PAPER_FILE,'x','y.json');b.clock.t+=B;await b.p.tick();assert.ok(b.p.status().error);
 assert.throws(()=>new GateScorePaper({feed:{},model:RAW}),/SCORE_FEED_REQUIRED/);
 const d=tmp();fs.writeFileSync(path.join(d,SCORE_PAPER_FILE),JSON.stringify({v:9}));assert.throws(()=>new GateScorePaper({directory:d,feed:b.feed,model:RAW}),/SCORE_PAPER_VERSION/);
});
test('four hours later the exit is what the book gives then',async()=>{
 const px=study0.rows.at(-1)[4],b=rig({scores:{AAAUSDT:9},mid:(s,t)=>t>AT+4*H?px*1.02:px,minutes:(s,from,now)=>mins(Math.ceil(from/M)*M,Array(Math.max(0,Math.floor((now-from)/M))).fill(px))});await b.enter();
 b.p.model={score:()=>0};b.clock.t=AT+4*H+12_000;await b.p.tick();const t=b.p.status().books[0].closed[0];assert.equal(t.trade.reason,'TIME');near(t.trade.exit,px*1.02*.9995,px*1e-9);
});
test('days without the server: the trade ends as it did then, and what is not known any more is marked',async()=>{
 const px=study0.rows.at(-1)[4],run=async first=>{const b=rig({scores:{AAAUSDT:9},mid:()=>px,minutes:(s,from,to)=>mins(Math.ceil(from/M)*M,Array(Math.floor((to-from)/M)).fill(0).map((_,i)=>i===60?[px,px*1.07,px,px]:px)).filter((_,i)=>i>=first)});
  await b.enter();b.p.model={score:()=>0};b.clock.t+=50*H;await b.p.tick();return b.p.status().books[0].closed[0].trade};
 const t=await run(0);assert.equal(t.reason,'TP');assert.equal(t.exitAt,AT+5*M+M+60*M);assert.equal(t.partial,undefined);
 const u=await run(100);assert.equal(u.reason,'TIME');assert.equal(u.partial,true);
});
test('two looks: at 60 trades only the prices and the data, from 300 the profit and only when it is clear; each said until it has gone out',async()=>{
 let ok=false;const said=[],b=rig({scores:{AAAUSDT:0},notify:t=>{said.push(t);return ok}}),p=b.p;await p.tick();
 const t=(i,net)=>({id:'x'+i,book:'main',symbol:'AAAUSDT',direction:'LONG',usd:100,at:AT-(i%40)*D,slipPct:.1,driftPct:.3,trade:{status:'CLOSED',reason:'TP',net,exitAt:AT-(i%40)*D,entryAt:AT}}),next=async()=>{b.clock.t+=B;await p.tick();await new Promise(r=>setImmediate(r))},fill=(n,f)=>{for(let i=p.state.trades.length;i<n;i++)p.state.trades.push(t(i,f(i)))};
 fill(59,()=>.05);await next();assert.equal(said.length,0);p.state.fills={main:{tries:80,thin:20,slips:[...Array(60).fill(.1),...Array(20).fill(null)]}};Object.assign(p.state.totals,{looked:9000,failed:900,scored:100,binance:80,late:2,events:100});
 fill(60,()=>.05);await next();ok=true;await next();await next();assert.equal(said.length,2);assert.match(said[0],/60건 1차 점검[\s\S]*탈락 25\.0%[\s\S]*한도를 벗어난 것: 호가 부족 탈락, 캔들 읽기 실패\n[\s\S]*수익은 아직/);assert.doesNotMatch(said[0],/실계좌|승률/);assert.equal(p.state.review,undefined);
 // 300 trades that go up and down with their days: not clear, asked again at 600; then clear.
 fill(300,i=>i%40<20?.1:-.09);p.state.trades=p.state.trades.map((x,i)=>t(i,i%40<20?.1:-.09));await next();assert.equal(p.state.review.verdict,'OPEN');assert.match(said.at(-1),/300건 수익 점검[\s\S]*알 수 없습니다. 600건/);
 await next();assert.equal(said.length,3);fill(600,i=>i%40<20?.1:-.09);await next();assert.equal(p.state.review.step,600);assert.equal(p.state.review.verdict,'OPEN');
 fill(900,i=>i%2?.05:.03);p.state.trades=p.state.trades.map((x,i)=>t(i,i%2?.05:.03));await next();assert.equal(p.state.review.verdict,'GOOD');assert.equal(said.length,5);fill(1300,()=>-.05);await next();assert.equal(said.length,5);assert.equal(p.state.review.step,900);
});
test('the range of chance counts days, not trades',()=>{
 const t=(d,net)=>({at:AT+d*D,trade:{net}}),same=Array.from({length:200},(_,i)=>t(i%20,(i%20)%2?.03:-.01)),lone=Array.from({length:200},(_,i)=>t(i,i%2?.03:-.01)),a=scoreInterval(same),b=scoreInterval(lone);
 near(a.avg,1);assert.ok(a.high-a.low>2.9*(b.high-b.low));near((b.high-b.low)/2,2.6*2/Math.sqrt(199),1e-9);assert.equal(scoreInterval(same.filter(x=>x.at<AT+5*D)).low,null);assert.equal(scoreInterval([]).avg,null);
});
test('the figures of a book',()=>{
 const t=(net,exitAt,o={})=>({id:String(exitAt),symbol:'A',direction:'LONG',usd:1000,slipPct:.1,trade:{status:'CLOSED',reason:'TP',net,exitAt},...o}),s=scoreStats([t(.05,AT),t(-.08,AT+D),t(.01,AT+2*D,{direction:'SHORT'}),{id:'o',symbol:'B',direction:'SHORT',usd:500,slipPct:.3,trade:{status:'OPEN',net:.02}}],10_000);
 near(s.netUSD,-20);near(s.maxDrawdownUSD,80);near(s.winPct,200/3);near(s.profitFactor,.75);near(s.openUSD,10);near(s.slipPct,.15);assert.equal(s.short.trades,1);assert.equal(scoreStats([],1).winPct,null);
});
test('the page: plain words, no order, nothing unescaped; and the ledger cannot reach the account',async()=>{
 const px=study0.rows.at(-1)[4],b=rig({scores:{'AAAUSDT':9},mid:()=>px});assert.match(scorePaperHTML(null),/준비되지/);await b.enter();const p=b.p.status();p.books[0].open[0].symbol='<img>USDT';
 const html=scorePaperHTML(p);assert.match(html,/실제 주문은 내지 않습니다/);assert.match(html,/승률형/);assert.match(html,/300건부터/);assert.match(html,/호가 부족 탈락/);assert.doesNotMatch(html,/<img>|undefined|NaN|<button/);
 for(const f of ['gate_score.mjs','gate_score_feed.mjs','gate_score_paper.mjs'])assert.doesNotMatch(fs.readFileSync(path.join(root,f),'utf8'),/live_clients|GateTradeClient|placeOrder|API_KEY|API_SECRET/,f);
 const server=fs.readFileSync(path.join(root,'server.mjs'),'utf8');assert.match(server,/GATE_SCORE!=='off'/);assert.match(server,/report\.gateScore=/);assert.match(server,/\/api\/gate\/score/);
});

test('live against the archive: the same row fits, a row of another time is noticed, and the zip is read',()=>{
 const t0=Date.UTC(2026,11,24,3),head='create_time,symbol,sum_open_interest,sum_open_interest_value,count_toptrader_long_short_ratio,sum_toptrader_long_short_ratio,count_long_short_ratio,sum_taker_long_short_vol_ratio',v=i=>[100+i,(100+i)*7,1+i/50,2+i/70,3+i/90];
 const day=archiveRows([head,...Array.from({length:200},(_,i)=>new Date(t0+i*B+2000).toISOString().slice(0,19).replace('T',' ')+',AUSDT,'+v(i).join(',')+',1')].join('\n')),seen=k=>Array.from({length:60},(_,i)=>['AUSDT',t0+(3*i+3)*B,0,...v(3*i+3+k)]),get=(n,d)=>d==='2026-12-24'?day:null;
 const good=compareSeen(seen(0),get);assert.equal(good.rows,60);assert.equal(seenVerdict(good),'같음');const bad=compareSeen(seen(1),get);assert.match(seenVerdict(bad),/다름/);assert.equal(bad.fields[0].offsets.find(o=>o.minutes===5).same,60);
 assert.match(seenVerdict(compareSeen(seen(0).slice(0,9),get)),/부족/);assert.equal(compareSeen([['B',t0,0,1,1,1,1,1]],()=>null).missing,1);
 assert.deepEqual(mergeSeen([[['A',1,0,null],['B',1,0,2]],[['A',1,5,3],['B',1,9,7]]]),[['A',1,5,3],['B',1,0,2]]);
 const body=deflateRawSync('hello'),local=Buffer.alloc(31),central=Buffer.alloc(47),end=Buffer.alloc(22);local.writeUInt16LE(1,26);central.writeUInt16LE(8,10);central.writeUInt32LE(body.length,20);central.writeUInt32LE(0,42);end.writeUInt32LE(0x06054b50,0);end.writeUInt32LE(31+body.length,16);
 assert.equal(unzipOne(Buffer.concat([local,body,central,end])).toString(),'hello');assert.throws(()=>unzipOne(Buffer.from('x')),/ZIP_INVALID/);assert.throws(()=>archiveRows('a,b\n1,2'),/ARCHIVE_SCHEMA/);
});
