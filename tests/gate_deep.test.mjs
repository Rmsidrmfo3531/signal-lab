// 깊은 지정가 단타 (gate_deep.mjs, gate_deep_paper.mjs, public/gate_deep_ui.js): the same signals and score as the four-year study, an order that counts as
// filled only when the coin has traded beyond it, the hour, the two hours, the account's places, and that a restart, a late look or a fault anywhere
// changes nothing. Beside it the shape in two orders and three parts, on the same signals, which leaves the first one as it is. Nothing here can place an order.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DEEP_BAR as B,DEEP_MIN as M,DEEP_HOUR as H,DEEP_DAY as D,DEEP_4H as H4,DEEP_RULES as R,DEEP_COSTS as C,DEEP_REVIEW,DEEP_SPLIT,DEEP_SPLIT_REVIEW,deepBook,deepCandidate,deepDetect,deepId,deepOrder,deepParts,deepScore,deepSplitOrder,deepSplitTrade,deepStats,deepTouch,deepTrade,deepTrend} from '../gate_deep.mjs';
import {GateDeepPaper,DEEP_PAPER_FILE,deepBookPrice,gateDeepMarket} from '../gate_deep_paper.mjs';
import {GateMarketData} from '../gateio_market.mjs';
import {deepPaperHTML} from '../public/gate_deep_ui.js';
import {detectSymbolSignals,trendReader,barColumns} from '../long_backtest.mjs';
import {replayScore} from '../daily_backtest.mjs';
import {aggregate} from './fixtures/long_backtest_synthetic.mjs';
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'deep-paper-')),near=(a,b,e=1e-9)=>assert.ok(Math.abs(a-b)<=e,`${a} != ${b}`),AT=Date.UTC(2027,0,5,3);
/** Candles from `from`: [o,h,l,c] or one price for each. */
const bars=(from,list,step=B)=>list.map((p,i)=>{const o=Array.isArray(p)?p:[p,p,p,p];return [from+i*step,...o,1,from+(i+1)*step-1,1e5]});
const flat=(n,p=100)=>Array(n).fill(p);

test('candidates: what the scan left out for the real account\'s own reasons is a signal, what it left out for the market is not',()=>{
 const r={kind:'MOVE_REVERSAL',symbol:'ABCUSDT',direction:'LONG',barAt:AT,at:AT+4000,entered:false,reason:'PAPER_ONLY'};
 for(const reason of ['PAPER_ONLY','MAX_OPEN_POSITIONS','SYMBOL_ALREADY_HELD','TREND_4H_NOT_FLAT','SCORE_BELOW_MINIMUM','PRICE_DRIFT','PRICE_UNAVAILABLE','BOOK_UNAVAILABLE','GATE_SYNC_PAUSED'])assert.equal(deepCandidate({...r,reason}),null,reason);
 assert.equal(deepCandidate({...r,entered:true,reason:null}),null);
 for(const reason of ['SPREAD_TOO_WIDE','SHORT_SQUEEZE_GUARD','CATALYST_BEARISH','BTC_DUMP_GUARD','PRE_FUNDING_EXTREME','SOMETHING_NEW'])assert.equal(deepCandidate({...r,reason}),reason);
 assert.equal(deepCandidate({...r,reason:null}),'UNDECIDED');assert.equal(deepCandidate({...r,recheckedAt:AT}),'OTHER_KIND');assert.equal(deepCandidate({...r,trigger:'PUMP_ALERT'}),'OTHER_KIND');assert.equal(deepCandidate({...r,kind:'TWO_PCT'}),'OTHER_KIND');
 assert.equal(deepCandidate({...r,reason:'DELISTING_SOON'}),null,"the real account's own refusal");
 assert.equal(deepCandidate({...r,barAt:AT+1}),'MALFORMED');assert.equal(deepCandidate({...r,symbol:'../x'}),'MALFORMED');assert.equal(deepCandidate(null),'OTHER_KIND');
});

/** A random walk that now and then falls or jumps by a few per cent within half an hour, on more volume, and turns. */
function wild(from,to,seed){
 let x=seed,p=100,left=0,push=0;const rnd=()=>(x=(x*48271)%2147483647)/2147483647,out=[];
 for(let t=from;t<to;t+=B){
  if(!left&&rnd()<.012){left=5;push=(rnd()<.5?-1:1)*(.006+rnd()*.016)}
  const o=p,turn=left===1,step=left?(turn?-push*.45:push*(.6+rnd()*.8)):(rnd()-.5)*.003;p=o*(1+step);const w=.0008+(left?Math.abs(push)*.35*rnd():0),v=(left?500:80)*(1+rnd());if(left)left--;
  const h=Math.max(o,p)*(1+w*rnd()),l=Math.min(o,p)*(1-w*rnd());out.push([t,o,h,l,p,v,t+B-1,v*p]);
 }
 return out;
}
test('a signal is judged exactly as the four-year study judged it: the same candles, the same score',()=>{
 const from=Date.UTC(2026,0,1),to=from+75*D,cols=rows=>{const c=barColumns(8);for(const r of rows)c.push(r);return c};let seen=0,refused=0;
 for(const [i,symbol] of ['AAAUSDT','CCCUSDT','DDDUSDT'].entries()){
  const rows=wild(from,to,11+i),h4=aggregate(rows,'4h'),btc=aggregate(wild(from,to,99),'4h');
  const study=detectSymbolSignals({symbol,cols:cols(rows),from:from+40*D,to,detect:{settings:{}},trendAt:trendReader(h4),btcTrendAt:trendReader(btc)}),by=new Map(study.map(s=>[s.at,s]));
  const index=new Map(rows.map((r,k)=>[r[0],k]));
  for(const s of study){
   const k=index.get(s.at),x=deepDetect({rows:rows.slice(k-70,k+3),symbol,direction:s.direction,at:s.at});
   assert.equal(x.ok,true);assert.deepEqual(x.det.evidence,s.evidence);assert.equal(x.open,s.plan.entry);
   const trend4h=deepTrend(h4,s.at),btcTrend4h=deepTrend(btc,s.at);assert.deepEqual([trend4h,btcTrend4h],[s.trend4h,s.btcTrend4h]);
   const v=deepScore({det:x.det,open:x.open,at:s.at,trend4h,btcTrend4h}),score=replayScore(s,{minScore:70});assert.equal(v.score,score);
   if(score<70)assert.equal(v.skip,'SCORE_LOW');else if(v.ok&&s.direction==='SHORT')assert.ok(score>=75);
   assert.equal(deepDetect({rows:rows.slice(k-70,k+3),symbol,direction:s.direction==='LONG'?'SHORT':'LONG',at:s.at}).why,'OTHER_SIDE');seen++;
  }
  for(let k=index.get(from+41*D);k<index.get(from+43*D);k++)if(!by.has(rows[k][0])){assert.equal(deepDetect({rows:rows.slice(k-70,k+1),symbol,direction:'LONG',at:rows[k][0]}).skip,'NOT_STRICT');refused++}
 }
 assert.ok(seen>=10,`${seen} signals`);assert.ok(refused>1000);
});
test('candles that are not there yet are waited for; a hole in the past is not',()=>{
 const rows=bars(AT-60*B,flat(61)),ask=r=>deepDetect({rows:r,symbol:'AAAUSDT',direction:'LONG',at:AT});
 assert.equal(ask(rows).skip,'NOT_STRICT');assert.equal(ask(rows.slice(0,-1)),null,'the candle after the signal has not begun');assert.equal(ask(rows.filter(r=>r[0]!==AT-B)),null,'its own candle is not published');
 assert.equal(ask(rows.filter(r=>r[0]!==AT-20*B)).skip,'CANDLES_MISSING');assert.equal(ask(rows.slice(5)).skip,'CANDLES_MISSING');
 // Only what was closed by then: a candle that is still open does not change the trend.
 const h4=bars(AT-250*H4-AT%H4,Array.from({length:251},(_,i)=>100+i),H4),at=h4.at(-1)[0]+H;assert.equal(deepTrend(h4,at),'up');h4.at(-1)[4]=1;assert.equal(deepTrend(h4,at),'up');assert.equal(deepTrend(h4.slice(-150),at),null);
});

test('the order: 6 % away on the price grid, never closer, in whole contracts, and only where the venue takes it',()=>{
 const c={tickSize:'0.01',contractSizeBase:'0.1',contractStep:1,minContracts:'1'};
 const a=deepOrder({open:1.2345,direction:'LONG',usd:1000,contract:c});assert.equal(a.limit,1.16);assert.equal(a.qty,8620);near(a.usd,999.92);
 const b=deepOrder({open:1.2345,direction:'SHORT',usd:1000,contract:c});assert.equal(b.limit,1.31);assert.ok(b.usd<=1000);
 assert.equal(deepOrder({open:100,direction:'LONG',usd:1000,contract:{...c,tickSize:'0.1'}}).limit,94,'on the grid already');assert.equal(deepOrder({open:3e-7,direction:'SHORT',usd:10,contract:{tickSize:'0.0000000001',contractSizeBase:1e6}}).limit,3.18e-7);
 assert.equal(deepOrder({open:100,direction:'LONG',usd:1000,contract:{...c,deviate:'0.05'}}).skip,'PRICE_LIMIT');assert.equal(deepOrder({open:100,direction:'LONG',usd:1000,contract:{...c,deviate:'0.5'}}).skip,undefined);
 assert.equal(deepOrder({open:50_000,direction:'LONG',usd:1000,contract:{...c,contractSizeBase:'0.1'}}).skip,'TOO_SMALL');assert.equal(deepOrder({open:.0001,direction:'LONG',usd:1000,contract:{...c,tickSize:'0.01'}}).skip,'TOO_SMALL_PRICE');
});
const go=(list,o={})=>deepTrade({rows:bars(AT,list),at:AT,direction:'LONG',limit:94,tick:.01,now:AT+list.length*B,...o});
test('waiting: a touch is not a fill, trading beyond the order is; after an hour it is gone',()=>{
 assert.deepEqual([go(flat(3)).status,go(flat(3)).until],['WAIT',AT+12*B]);near(go([100,[100,100,95,99],100]).reachedPct,5);
 assert.equal(go([100,[100,100,94,99],100]).status,'WAIT','only touched');assert.equal(go([100,[100,100,93.98,99],100]).status,'WAIT','one price step, but less than 3 bp');
 const x=go([100,[100,100,93.9,99],100]);assert.deepEqual([x.status,x.entry,x.fillAt],['OPEN',94,AT+B]);near(x.throughPct,100*.1/94);
 assert.equal(deepTouch(94,'LONG',.5)<93.51&&deepTouch(94,'LONG',.5)>=93.5,true,'a coarse grid: one whole step beyond');assert.equal(go([100,[100,100,93.6,99]],{tick:.5}).status,'WAIT');assert.equal(go([100,[100,100,93.5,99]],{tick:.5}).status,'OPEN');
 // The candle has to be over: a look in the middle of it says nothing yet.
 assert.equal(go([100,[100,100,90,91]],{now:AT+B+M}).status,'WAIT');
 // The twelfth candle still counts, the thirteenth does not.
 assert.equal(go([...flat(11),[100,100,90,95]]).fillAt,AT+11*B);assert.equal(go([...flat(12),[100,100,90,95]]).status,'EXPIRED');assert.equal(go(flat(12),{now:AT+12*B-1}).status,'WAIT');
 // The last candle of the hour is late: not decided yet. It never comes: decided half an hour later.
 assert.equal(go(flat(11),{now:AT+12*B+M}).status,'WAIT');assert.equal(go(flat(11),{now:AT+18*B}).status,'EXPIRED');
 // The market falls through between two candles: a resting order gets its own price, not the better one.
 assert.equal(go([100,90,90]).entry,94);
});
test('the first five minutes count only from the first whole minute after the order could have been there',()=>{
 const list=[[100,100,92,96],...flat(3,96)],m=(k,low)=>bars(AT,[0,1,2,3,4].map(i=>i===k?[96,97,low,96]:97),M),ask=(rows1m,s=30_000)=>go(list,{rows1m,placedAt:AT+s});
 assert.deepEqual(ask(null),{status:'WAIT',needs1m:true});
 assert.equal(ask(m(0,92)).status,'WAIT','in the minute the scan was still at work');const x=ask(m(1,92));assert.deepEqual([x.status,x.fillAt,x.filledMinute],['OPEN',AT,AT+M]);
 assert.equal(ask(m(1,92),90_000).status,'WAIT','a slow scan');assert.equal(ask(m(2,92),90_000).status,'OPEN');assert.equal(ask([]).status,'WAIT');
 assert.equal(go([list[0],96,[96,96,93,95]],{rows1m:m(0,92),placedAt:AT+30_000}).fillAt,AT+2*B,'missed at first, reached again later');
 assert.equal(go([100,[100,100,90,95]]).status,'OPEN','no minutes needed when the first candle never got there');
});
test('held: +8 % net or the open after two hours; fees, slippage and funding on the side that pays',()=>{
 const T=94*(1+C.plan+C.reserve+.08)/(1-C.plan),fall=[100,100,93,95];
 const tp=go([100,fall,95,[95,T+.01,95,96],96]);assert.deepEqual([tp.status,tp.reason,tp.exitAt,tp.out],['CLOSED','TP',AT+3*B,AT+4*B]);near(tp.exit,T*(1-C.tpSlip));near(tp.net,tp.exit/94-1-C.maker-C.paid*tp.exit/94);assert.ok(tp.net>.0785&&tp.net<.0815);
 // In the candle of the fill the high may have been before it: only the close counts.
 assert.equal(go([100,[100,105,93,95],95]).status,'OPEN');assert.equal(go([100,[100,105,93,102],95]).reason,'TP');
 const held=[100,fall,...flat(23,95),[96,99,96,97]],t=go(held);assert.deepEqual([t.reason,t.exitAt,t.endAt],['TIME',AT+25*B,AT+25*B]);near(t.exit,96*(1-C.timeSlip));
 assert.equal(go(held,{now:AT+25*B+3000}).reason,'TIME','at the open, not after the candle');assert.equal(go(held.slice(0,-1),{now:AT+25*B+3000}).status,'OPEN');assert.equal(go([...held.slice(0,-1),[96,T+5,96,97]]).reason,'TIME','the high of the candle it is sold at the open of');
 assert.equal(go(held.slice(0,-1),{now:AT+31*B}).reason,'GONE');near(go(held.slice(0,-1),{now:AT+31*B}).exit,95*.99);
 near(go([100,fall,[95,96,80,90]]).worst,80/94-1);
 const funding=[{t:AT+B,rate:.5},{t:AT+5*B,rate:.01},{t:AT+40*B,rate:.5}];near(go(held,{funding}).funding,-.01);
 const s=o=>deepTrade({rows:bars(AT,[100,[100,107,100,105],...flat(23,105),104]),at:AT,direction:'SHORT',limit:106,tick:.01,now:AT+26*B,funding,...o});near(s().funding,.01);near(s().move,-(104*(1+C.timeSlip)/106-1));near(s().exit,104*(1+C.timeSlip));near(s().worst,-(107/106-1));
 assert.equal(deepTrade({rows:bars(AT,[100,[100,107,100,105],[105,105,96,97]]),at:AT,direction:'SHORT',limit:106,now:AT+3*B}).reason,'TP');
});

test('나눠 걸기, the orders: half at 6 %, half at 8 %, each sold in three parts of whole contracts',()=>{
 const units=(q,u)=>deepParts(q,u).map(p=>[p.holdBars,p.qty]);assert.deepEqual([DEEP_SPLIT.offsetsPct,DEEP_SPLIT.holdBars],[[6,8],[12,24,36]]);
 assert.deepEqual(units(9),[[12,3],[24,3],[36,3]]);assert.deepEqual(units(10),[[12,3],[24,4],[36,3]]);assert.deepEqual(units(11),[[12,4],[24,3],[36,4]]);assert.deepEqual(units(1),[[24,1]],'one contract: after two hours');assert.deepEqual(units(2),[[12,1],[36,1]]);
 assert.deepEqual(units(47,10),[[12,10],[24,20],[36,17]],'never a part below what the venue takes, and nothing lost');for(const q of [1,2,3,7,100,119])near(deepParts(q).reduce((a,p)=>a+p.share,0),1);assert.deepEqual(deepParts(null).map(p=>p.share),[1/3,1/3,1/3]);
 const c={tickSize:'0.01',contractSizeBase:'0.1',contractStep:1,minContracts:'1'},a=deepSplitOrder({open:100,direction:'LONG',usd:2250,contract:c}),one=deepOrder({open:100,direction:'LONG',usd:2250,contract:c});
 assert.deepEqual(a.legs.map(l=>[l.offsetPct,l.limit,l.qty]),[[6,94,119],[8,92,122]]);assert.equal(a.legs[0].limit,one.limit,'the first half waits where the first shape does');assert.ok(a.usd<=2250&&a.usd>2230);near(a.usd,a.legs[0].usd+a.legs[1].usd);
 assert.deepEqual(deepSplitOrder({open:100,direction:'SHORT',usd:2250,contract:c}).legs.map(l=>l.limit),[106,108]);
 // The venue takes no order further than 7 % away: the nearer half alone, for half of the money.
 const b=deepSplitOrder({open:100,direction:'LONG',usd:2250,contract:{...c,deviate:'0.07'}});assert.deepEqual([b.legs.length,b.legs[0].offsetPct,b.left],[1,6,[{offsetPct:8,skip:'PRICE_LIMIT'}]]);assert.ok(b.usd<1126);
 assert.deepEqual(deepSplitOrder({open:50_000,direction:'LONG',usd:2250,contract:c}),{skip:'TOO_SMALL'});
});
const legsOf=(direction='LONG')=>deepSplitOrder({open:100,direction,usd:3000}).legs;
const goSplit=(list,o={})=>deepSplitTrade({legs:legsOf(o.direction),rows:bars(AT,list),at:AT,direction:'LONG',tick:.01,now:AT+list.length*B,...o});
test('나눠 걸기, what becomes of them: every part an order of its own, one result for the whole amount',()=>{
 // 6 % in the second candle, 8 % never: half of the money, sold at 95, 96 and 97.
 const half=[100,[100,100,93,95],...flat(11,95),95,...flat(11,96),96,...flat(11,97),97,97],x=goSplit(half),only=h=>go(half,{holdBars:h});
 assert.deepEqual([x.status,x.reason,x.fillAt,x.exitAt,x.out],['CLOSED','TIME',AT+B,AT+37*B,AT+38*B]);near(x.filled,.5);near(x.net,.5*(only(12).net+only(24).net+only(36).net)/3);assert.equal(x.legs[1].status,'EXPIRED');near(x.legs[1].reachedPct,7);
 assert.deepEqual(x.legs[0].parts.map(p=>[p.holdBars,p.reason,p.exitAt]),[[12,'TIME',AT+13*B],[24,'TIME',AT+25*B],[36,'TIME',AT+37*B]]);assert.deepEqual(go(half),only(24),'the first shape is the part of two hours');
 // Both, at different times, each with its own clock and its own +8 %.
 const both=[100,[100,100,93,95],94,[94,94,91,92],[92,99.9,92,99],...flat(36,99)],y=goSplit(both);assert.deepEqual(y.legs.map(l=>[l.fillAt,l.parts.map(p=>p.reason).join()]),[[AT+B,'TIME,TIME,TIME'],[AT+3*B,'TP,TP,TP']]);assert.equal(y.reason,'MIXED');near(y.filled,1);
 near(y.net,y.legs.reduce((a,l)=>a+.5*l.parts.reduce((s,p)=>s+p.share*p.net,0),0));near(y.move+y.funding-y.cost,y.net);
 // Nothing reached, not over yet, and the first five minutes minute by minute.
 assert.deepEqual([goSplit(flat(3)).status,goSplit(flat(12)).status],['WAIT','EXPIRED']);assert.equal(goSplit([[100,100,90,95],95]).needs1m,true);assert.equal(goSplit([[100,100,90,95],95],{rows1m:[]}).status,'WAIT');
 const s=goSplit([100,[100,109,100,107],...flat(36,104)],{direction:'SHORT'});assert.equal(s.status,'CLOSED');assert.ok(s.net>.02);assert.deepEqual(s.legs.map(l=>l.limit),[106,108]);
});
test('나눠 걸기, one place in the account: free once all is sold and nothing waits, and never in hindsight',()=>{
 // The nearer half is sold at +8 % after ten minutes, the further one still waits: the place is kept until the hour is over.
 const T=94*(1+C.plan+C.reserve+.08)/(1-C.plan),list=[100,[100,100,93,95],[95,T+1,95,101],...flat(12,101)],at=n=>goSplit(list,{now:AT+n*B});
 assert.deepEqual([at(4).status,at(4).out,at(4).endAt],['OPEN',null,null]);assert.deepEqual([at(13).status,at(13).reason,at(13).out,at(13).exitAt],['CLOSED','TP',AT+12*B,AT+2*B]);
 // Whatever is asked at a later moment, what was open at an earlier one was open then.
 let x=5;const rnd=()=>(x=(x*48271)%2147483647)/2147483647;let seen=0;
 for(let n=0;n<150;n++){
  let p=100;const walk=Array.from({length:60},()=>{const o=p;p*=1+(rnd()-.5)*.05;return [o,Math.max(o,p)*(1+rnd()*.02),Math.min(o,p)*(1-rnd()*.02),p]});walk[0]=[100,100.1,99.9,walk[0][3]];
  const end=goSplit(walk,{rows1m:[]});if(end.status!=='CLOSED')continue;seen++;
  for(let k=1;k<60;k++){const then=goSplit(walk.slice(0,k+1),{now:AT+k*B,rows1m:[]});if(AT+k*B<end.out-B&&then.fillAt)assert.equal(then.status,'OPEN');if(then.status==='CLOSED'){assert.equal(then.out,end.out);near(then.net,end.net)}}
 }
 assert.ok(seen>20,`${seen} trades`);
});

const order=(id,symbol,fill,out,net,o={})=>({id,symbol,move:o.move??5,usd:o.usd??1000,trade:{status:out===null?'OPEN':'CLOSED',fillAt:fill,out,net,reason:'TIME'}});
const book=(list,o)=>Object.fromEntries(deepBook(list,{capital:9000,...o}));
test('the account: three at a time, one a coin, two hours off after a loss, two losses of a coin a day',()=>{
 const t=AT;
 assert.deepEqual(book([order('a','A',t,t+20*B,.01),order('b','B',t,t+20*B,.01),order('c','C',t,t+20*B,.01,{move:9}),order('d','D',t,t+20*B,.01,{move:4}),order('e','E',t+20*B,t+30*B,.01),order('f','E',t+22*B,t+32*B,.01)]),{c:null,a:null,b:null,d:'SLOTS_FULL',e:null,f:'SAME_COIN'});
 assert.deepEqual(book([order('a','A',t,t+B,-.01),order('b','A',t+24*B,t+25*B,.01),order('c','A',t+25*B,t+26*B,-.01),order('d','A',t+60*B,t+61*B,.01)]),{a:null,b:'LOSS_COOLDOWN',c:null,d:'COIN_DAY_LOSSES'});
 assert.deepEqual(book([order('a','A',t,null,-.1),order('b','A',t+99*B,null,.1)]),{a:null,b:'SAME_COIN'},'still held');
 // 10 % of the capital from the best point of the day: no more that day (Korean time), the next day again.
 const mid=Date.UTC(2027,0,5,15);
 assert.deepEqual(book([order('a','A',mid-30*B,mid-29*B,.2),order('b','B',mid-28*B,mid-20*B,-.9),order('c','C',mid-10*B,mid-9*B,.01),order('d','D',mid,mid+B,.01)]),{a:null,b:null,c:'DAY_STOP',d:null});
 assert.equal(book([order('b','B',mid-28*B,mid-20*B,-.899),order('c','C',mid-10*B,mid-9*B,.01)]).c,null,'just under');
 const s=deepStats([order('a','A',t,t+B,.1),order('b','B',t,t+2*B,-.3),order('c','C',t,t+3*B,.05),order('d','D',t,null,.02)],{capital:9000});
 assert.deepEqual([s.trades,s.wins,s.open,Math.round(s.netUSD),Math.round(s.maxDrawdownUSD),Math.round(s.worstUSD),Math.round(s.openUSD)],[3,2,1,-150,300,-300,20]);assert.equal(deepStats([],{capital:9000}).winPct,null);
});
test('what happens later never changes what was decided before',()=>{
 let x=7;const rnd=()=>(x=(x*48271)%2147483647)/2147483647,list=Array.from({length:400},(_,i)=>{const f=AT+Math.floor(rnd()*3000)*B;return order('o'+i,'S'+Math.floor(rnd()*25),f,f+Math.ceil(rnd()*24)*B,(rnd()-.55)*.5,{usd:3000,move:rnd()*20})});
 const all=deepBook(list,{capital:9000}),kinds=new Set(all.values());for(const k of [null,'SLOTS_FULL','SAME_COIN','LOSS_COOLDOWN','DAY_STOP'])assert.ok(kinds.has(k),String(k));
 for(const at of [AT+500*B,AT+1500*B,AT+2500*B]){
  const then=list.filter(o=>o.trade.fillAt<=at).map(o=>o.trade.out>at?{...o,trade:{...o.trade,status:'OPEN',out:null}}:o);for(const [id,why] of deepBook(then,{capital:9000}))assert.equal(why,all.get(id));
 }
});

/** A world with one clock: each coin a list of 5m candles from START, the scan's log, a venue that can fail. */
const START=AT-80*B;
function world({coins={},btc='range',fail={}}={}){
 const w={now:AT,log:[],reads:[],fail,said:[],changes:0,coins,btc};
 const trend={range:()=>100,up:i=>100+i,down:i=>1000-i};
 const five=s=>{const all=coins[s];return all.map((r,i)=>[START+i*B,...r]).filter(r=>r[0]<=w.now).map(r=>r[0]+B<=w.now?r:[r[0],r[1],r[1],r[1],r[1],0,r[6],0])};
 w.market={contracts:async()=>{if(fail.contracts)throw Object.assign(Error('x'),{code:fail.contracts});return new Map(Object.keys(coins).map(s=>[s,{symbol:s,tradable:true,tickSize:'0.001',contractSizeBase:'0.1',contractStep:1,minContracts:'1',raw:{order_price_deviate:'0.5'}}]))},
  klines:async(s,i,n)=>{w.reads.push(`${s} ${i}`);if(fail[s])throw Object.assign(Error('x'),{code:fail[s]});
   if(i==='4h'){const end=Math.floor(w.now/H4)*H4,f=trend[s==='BTCUSDT'?w.btc:'range'];return Array.from({length:Math.min(n,320)},(_,k)=>{const t=end-(Math.min(n,320)-1-k)*H4,c=f(k);return [t,c,c,c,c,1,t+H4-1,1]})}
   if(i==='1m')return five(s).flatMap(r=>Array.from({length:5},(_,k)=>[r[0]+k*M,k===4?r[1]:r[1],k===4?r[2]:r[1],k===4?r[3]:r[1],k===4?r[4]:r[1],1,0,1])).filter(r=>r[0]+M<=w.now).slice(-n);
   return five(s).slice(-n)},
  funding:async()=>[{t:AT+6*B,rate:.001}],depth:async s=>({ok:true,mid:95,levels:{bids:[[94.9,1e6]],asks:[[95.1,1e6]]}}),place:()=>{throw Error('never')}};
 w.paper=(dir,o={})=>new GateDeepPaper({directory:dir,market:w.market,records:all=>{w.full=all;if(fail.records)throw Error('log');return w.log.filter(r=>r.at<=w.now)},now:()=>w.now,notify:t=>{w.said.push(t);return fail.notify?Promise.reject(Error('tg')):true},onChange:()=>{w.changes++;if(fail.onChange)throw Error('report')},...o});
 w.run=async(p,until,step=30_000)=>{for(;w.now<until;w.now+=step)await p.tick();await p.tick();return p};
 return w;
}
/** 80 quiet candles and a fall that turns: a long signal at AT for the strict detector; then `after`. */
function falling(after){
 const q=v=>[v,v*1.001,v*.999,v,100,0,1e4],out=Array.from({length:74},(_,i)=>q(110+(i%2)*.05));
 for(const [o,h,l,c,v] of [[110,110,108,108.2,200],[108.2,108.3,105.5,105.8,400],[105.8,106,102.5,102.8,900],[102.8,103,99.2,99.6,1500],[99.6,99.8,97.4,98.6,1500],[98.5,100,98.3,99.9,700]])out.push([o,h,l,c,v,0,v*100]);
 return [...out,...after.map(p=>{const o=Array.isArray(p)?p:[p,p,p,p];return [...o,100,0,5e4]})];
}
const signal=(symbol,o={})=>({v:1,kind:'MOVE_REVERSAL',symbol,direction:'LONG',barAt:AT,at:AT+20_000,entered:false,reason:'PAPER_ONLY',universe:{rank:7},...o});
const DOWN=[100,100,[100,100,93,95],...flat(23,95),96,96,96];
test('the ledger: a signal, an order for an hour, a fill, two hours, a trade; the book at the end is written beside it',async()=>{
 const w=world({coins:{AAAUSDT:falling(DOWN)}}),dir=tmp(),p=w.paper(dir);assert.equal(p.market.place,undefined,'nothing but public reads is kept');
 w.now=AT-10*M;await p.tick();assert.equal(w.full,true,'the whole log once');assert.equal(p.status().btc.trend,'range');p.state.startedAt=AT-H;
 w.log.push(signal('AAAUSDT'),signal('AAAUSDT',{barAt:AT-2*H,at:AT-2*H}),signal('BBBUSDT',{reason:'SPREAD_TOO_WIDE'}));
 w.now=AT+25_000;await p.tick();assert.equal(w.full,false,'then its newest lines');let s=p.status();
 assert.equal(s.waiting.length,1);assert.deepEqual([s.waiting[0].open,s.waiting[0].limit,s.waiting[0].until,s.waiting[0].counted,s.waiting[0].rank],[100,94,AT+H,true,7]);assert.deepEqual(s.left,{SPREAD_TOO_WIDE:1},'the one of before the ledger is not even counted');
 await w.run(p,AT+3*B+10_000);s=p.status();assert.equal(s.open.length,1);assert.equal(s.open[0].trade.entry,94);assert.equal(s.stats.open,1);near(s.stats.openUSD,s.open[0].netUSD);
 await w.run(p,AT+27*B);s=p.status();assert.equal(s.closed.length,1);const x=s.closed[0];assert.deepEqual([x.trade.reason,x.trade.exitAt,x.counted],['TIME',AT+26*B,true]);near(x.trade.funding,-.001);
 assert.equal(x.exitBook.price.toFixed(1),'94.9');assert.ok(x.exitBook.at-x.trade.exitAt<60_000);assert.equal(s.stats.trades,1);near(s.stats.netUSD,x.netUSD);near(x.usd,s.amountUSD,10);assert.ok(w.changes>=3);
 const quiet=w.reads.length;w.now+=60_000;await p.tick();await p.tick();assert.equal(w.reads.length,quiet,'nothing to ask for when nothing is open');
});
test('나란히: the second shape on the same signal, in books of its own; the first one is as it would be alone',async()=>{
 const deep=[100,100,[100,100,93,95],95,[95,95,91,93],...flat(40,95)],w=world({coins:{AAAUSDT:falling(deep)}}),p=w.paper(tmp());w.log.push(signal('AAAUSDT'));await w.run(p,AT+M);
 let s=p.status();assert.deepEqual(s.waiting[0].limits,[94,92]);assert.equal(s.split.startedAt,AT);assert.deepEqual([s.split.open.length,s.split.counts.orders],[0,1]);
 await w.run(p,AT+6*B);s=p.status();assert.equal(s.split.open.length,1);assert.equal(s.split.open[0].trade.filled>.99,true);near(s.split.stats.openUSD,s.split.open[0].netUSD);
 await w.run(p,AT+27*B);s=p.status();assert.deepEqual([s.closed.length,s.split.open.length],[1,1],'the first is over after two hours, the second goes on');const one=JSON.stringify(p.state.orders[0].trade);
 assert.equal(s.split.open[0].trade.legs[0].parts[0].reason,'TIME');near(s.split.open[0].trade.legs[0].parts[0].exitBook.price,94.9);
 await w.run(p,AT+42*B);s=p.status();assert.equal(JSON.stringify(p.state.orders[0].trade),one,'what is written of the first one stays');assert.deepEqual([s.split.open.length,s.split.closed.length,s.split.stats.trades,s.split.same.stats.trades,s.stats.trades],[0,1,1,1,1]);
 const rows=falling(deep).map((r,i)=>[START+i*B,...r]),x=s.split.closed[0],plan=p.state.orders[0],alone=deepTrade({rows,rows1m:plan.minutes??null,funding:[{t:AT+6*B,rate:.001}],at:AT,placedAt:plan.placedAt,direction:'LONG',limit:94,tick:.001,now:w.now});
 assert.deepEqual(plan.trade,{...alone,barUSD:plan.trade.barUSD});near(s.split.same.stats.netUSD,s.stats.netUSD);near(x.netUSD,x.trade.net*x.usd);near(x.usd,s.amountUSD,20);assert.equal(x.counted,true);
 for(const l of x.trade.legs)for(const part of l.parts)assert.ok(part.exitBook.at-part.exitAt<60_000,'the real book at each of the times');
 const quiet=w.reads.length;w.now+=60_000;await p.tick();await p.tick();assert.equal(w.reads.length,quiet);
});
test('나란히: a ledger of before the second shape goes on as it was, and has the second one from the next signal on',async()=>{
 const make=()=>{const w=world({coins:{AAAUSDT:falling(DOWN),CCCUSDT:falling(DOWN)}});w.log.push(signal('AAAUSDT'));return w},old=make(),dir=tmp(),file=path.join(dir,DEEP_PAPER_FILE);await old.run(old.paper(dir),AT+4*B);
 // As the file of the version before looked: an order that is filled, no word of a second shape.
 const was=JSON.parse(fs.readFileSync(file,'utf8'));delete was.split;for(const o of was.orders)delete o.split;fs.writeFileSync(file,JSON.stringify(was));
 const p=old.paper(dir);assert.equal(p.status().split.startedAt,old.now);assert.equal(p.status().open.length,1);old.log.push(signal('CCCUSDT',{at:old.now}));await old.run(p,AT+44*B);const s=p.status();
 assert.deepEqual([s.closed.length,s.split.closed.length,s.stats.trades,s.split.stats.trades,s.split.same.stats.trades],[2,1,2,1,1]);assert.equal(s.split.closed[0].symbol,'CCCUSDT');
 const alone=make(),q=alone.paper(tmp());await alone.run(q,AT+44*B);const row=x=>({...x.status().closed.find(o=>o.symbol==='AAAUSDT'),exitBook:0,limits:0});assert.deepEqual(row(p),row(q));
});
test('나란히: what goes wrong in the second shape stays with it',async()=>{
 const w=world({coins:{AAAUSDT:falling(DOWN)}}),p=w.paper(tmp());w.log.push(signal('AAAUSDT'));await w.run(p,AT+M);p.state.orders[0].split.legs=null;await w.run(p,AT+28*B);let s=p.status();assert.equal(s.closed.length,1);assert.equal(s.error,null);assert.ok(p.state.orders[0].split.fault);
 const v=world({coins:{AAAUSDT:falling(DOWN)}}),q=v.paper(tmp());v.log.push(signal('AAAUSDT'));await v.run(q,AT+4*B);v.fail.AAAUSDT='CONTRACT_NOT_FOUND';await v.run(q,AT+D+60*B,5*M);s=q.status();assert.deepEqual([s.closed[0].trade.reason,s.split.closed[0].trade.reason,s.split.open.length],['LOST','LOST',0]);
 // Nothing is left to ask for: a look in the same candle does nothing.
 assert.equal(await q.tick(),false);assert.doesNotMatch(deepPaperHTML(s),/undefined|NaN|null/);
});
test('a restart at every single look, one long absence, and no break at all come out the same',async()=>{
 const make=()=>{const w=world({coins:{AAAUSDT:falling([...DOWN,...flat(30,96)]),CCCUSDT:falling([100,[100,100,93.5,94],[94,103,94,102],...flat(60)]),DDDUSDT:falling(flat(60)),EEEUSDT:falling([[100,100,90,95],...flat(60,95)])}});w.log.push(...['AAAUSDT','CCCUSDT','DDDUSDT','EEEUSDT'].map(x=>signal(x)));return w};
 const end=AT+52*B,view=p=>{const s=p.status();return JSON.stringify([s.closed,s.missed,s.stats,s.all,s.counts,{...s.split,startedAt:0}].map(v=>v),(k,v)=>['exitBook','reachedPct'].includes(k)?undefined:v)};
 const a=make(),pa=a.paper(tmp());await a.run(pa,end);assert.deepEqual(pa.status().closed.map(o=>o.symbol).sort(),['AAAUSDT','CCCUSDT','EEEUSDT']);assert.equal(pa.status().closed.find(o=>o.symbol==='CCCUSDT').trade.reason,'TP');assert.deepEqual(pa.status().missed.map(o=>o.symbol),['DDDUSDT']);
 assert.deepEqual(pa.status().split.closed.map(o=>[o.symbol,o.trade.legs.map(l=>l.status).join()]).sort(),[['AAAUSDT','CLOSED,EXPIRED'],['CCCUSDT','CLOSED,EXPIRED'],['EEEUSDT','CLOSED,CLOSED']]);
 const b=make(),dir=tmp();for(;b.now<=end;b.now+=60_000)await b.paper(dir).tick();assert.equal(view(b.paper(dir)),view(pa));
 const c=make(),dc=tmp();await c.paper(dc).tick();c.now=AT+25_000;await c.paper(dc).tick();c.now=end;const pc=c.paper(dc);await pc.tick();assert.equal(view(pc),view(pa),'off from the signal to the end');
 assert.ok(!fs.readdirSync(dir).some(f=>f.includes('.tmp')));assert.equal(JSON.parse(fs.readFileSync(path.join(dir,DEEP_PAPER_FILE),'utf8')).orders.length,4);
});
test('through the real Gate.io client: the venue\'s own fields give the same trade, and only public reads are made',async()=>{
 const run=async real=>{
  const w=world({coins:{AAAUSDT:falling(DOWN)}}),fake=w.market,asked=[];w.log.push(signal('AAAUSDT'));
  const fetcher=async(url,o)=>{
   const u=new URL(url),q=Object.fromEntries(u.searchParams),symbol=(q.contract??'').replace('_','');asked.push([o.method,u.pathname.split('/').slice(-1)[0],Object.keys(o.headers).join()].join(' '));let body;
   if(u.pathname.endsWith('/contracts'))body=[{name:'AAA_USDT',type:'direct',quanto_multiplier:'0.1',order_price_round:'0.001',mark_price_round:'0.001',order_size_min:1,order_size_max:1e6,order_price_deviate:'0.5',in_delisting:false,status:'trading',leverage_max:'50'}];
   else if(u.pathname.endsWith('/candlesticks'))body=(await fake.klines(symbol,q.interval,Number(q.limit))).map(r=>({t:r[0]/1000,o:String(r[1]),h:String(r[2]),l:String(r[3]),c:String(r[4]),v:r[5]*10,sum:String(r[5]*r[4])}));
   else if(u.pathname.endsWith('/funding_rate'))body=(await fake.funding(symbol)).map(r=>({t:r.t/1000,r:String(r.rate)}));
   else if(u.pathname.endsWith('/order_book'))body={current:w.now/1000,bids:[{p:'94.9',s:1e6}],asks:[{p:'95.1',s:1e6}]};
   else body={server_time:w.now};
   return new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});
  };
  if(real)w.market=gateDeepMarket(new GateMarketData({fetcher,now:()=>w.now,minIntervalMs:0,bookCacheMs:0,sleep:async()=>{}}));
  const p=w.paper(tmp());await w.run(p,AT+28*B);return {x:p.status().closed[0],asked};
 };
 const a=await run(true),b=await run(false),{barUSD:_,...ta}=a.x.trade,{barUSD:__,...tb}=b.x.trade;assert.deepEqual(ta,tb);assert.equal(a.x.usd,b.x.usd);assert.equal(a.x.score,b.x.score);assert.deepEqual(a.x.exitBook,b.x.exitBook);
 assert.deepEqual([...new Set(a.asked)].sort(),['GET candlesticks Accept','GET contracts Accept','GET funding_rate Accept','GET order_book Accept','GET time Accept']);
});
test('BTC not flat: followed for comparison, not in the sums; one signal a coin an hour',async()=>{
 const w=world({coins:{AAAUSDT:falling(DOWN)},btc:'up'}),p=w.paper(tmp());w.log.push(signal('AAAUSDT'));await w.run(p,AT+28*B);const s=p.status();
 assert.deepEqual([s.btc.trend,s.closed[0].counted,s.closed[0].why,s.stats.trades,s.all.stats.trades,s.counts.orders,s.all.orders],['up',false,'BTC_TREND',0,1,0,1]);
 const h=world({coins:{AAAUSDT:falling(DOWN)}}),q=h.paper(tmp());h.log.push(signal('AAAUSDT'));await h.run(q,AT+B);const o=q.state.orders[0];
 q.state.orders.push({...o,id:'earlier',at:AT-55*M,status:'EXPIRED'});delete q.state.seen[o.id];q.state.orders=q.state.orders.filter(x=>x!==o);await q.tick();assert.equal(q.status().left.COOLDOWN,1);
});
test('no fault gets out: the venue, the log, the report, the Telegram and the disk may all fail',async()=>{
 const w=world({coins:{AAAUSDT:falling(DOWN),CCCUSDT:falling(DOWN)}}),p=w.paper(tmp());w.log.push(signal('AAAUSDT'),signal('CCCUSDT'));
 w.fail.contracts='HTTP_503';await w.run(p,AT+M);assert.equal(p.status().error,'HTTP_503');delete w.fail.contracts;
 w.fail.CCCUSDT='HTTP_500';w.fail.onChange=true;await w.run(p,AT+4*B);let s=p.status();assert.deepEqual(s.open.map(o=>o.symbol),['AAAUSDT'],'one coin that cannot be read does not hold up the others');assert.equal(s.error,null);
 w.fail.records=true;await w.run(p,AT+6*B);assert.equal(p.status().open.length,1);delete w.fail.records;delete w.fail.CCCUSDT;await w.run(p,AT+7*B);s=p.status();assert.equal(s.open.length,2);assert.equal(s.open.find(o=>o.symbol==='CCCUSDT').trade.fillAt,AT+2*B,'read later, filled when it was');
 w.fail.AAAUSDT='CONTRACT_NOT_FOUND';await w.run(p,AT+D+30*B,5*M);s=p.status();assert.equal(s.closed.find(o=>o.symbol==='AAAUSDT').trade.reason,'LOST');
 const blocked=path.join(tmp(),'x');fs.writeFileSync(blocked,'a file');const q=w.paper(null);q.file=path.join(blocked,'no',DEEP_PAPER_FILE);await q.tick();assert.ok(q.status().error);
 assert.throws(()=>new GateDeepPaper({market:{},records:()=>[]}),/DEEP_MARKET_REQUIRED/);const dir=tmp();fs.writeFileSync(path.join(dir,DEEP_PAPER_FILE),'{"v":2,"orders":[]}');assert.throws(()=>w.paper(dir),/DEEP_PAPER_VERSION/);
 const two=world({coins:{AAAUSDT:falling(DOWN)}}),r=two.paper(tmp());assert.equal(r.tick(),r.tick(),'one run at a time');await r.running;
});
test('twenty trades: looked at once, said until it has gone out',async()=>{
 const w=world(),p=w.paper(tmp()),done=(n,net)=>p.state.orders=Array.from({length:n},(_,i)=>({id:'t'+i,symbol:'T'+i+'USDT',direction:'LONG',at:AT-(90-i*3)*H,status:'CLOSED',btc:'range',move:5,usd:2000,trade:{status:'CLOSED',fillAt:AT-(90-i*3)*H,out:AT-(88-i*3)*H,net,reason:'TIME'}}));
 done(19,.01);w.now=AT+B;await p.tick();assert.equal(p.status().review.result,null);done(20,.01);w.fail.notify=true;w.now+=B;await p.tick();await new Promise(r=>setTimeout(r,5));assert.equal(w.said.length,1);assert.equal(p.status().review.result.toldAt,undefined);
 w.fail.notify=false;w.now+=B;await p.tick();await new Promise(r=>setTimeout(r,5));assert.equal(w.said.length,2);assert.match(w.said[1],/가상.*20건[\s\S]*실제 주문 아님[\s\S]*충족/);w.now+=B;await p.tick();assert.equal(w.said.length,2);assert.equal(p.status().review.result.good,true);
 delete p.state.review;done(20,DEEP_REVIEW.avgPct/100-.001);w.now+=B;await p.tick();assert.equal(p.status().review.result.good,false);
 // The second shape has a number of its own, and says what the first one made of the same signals.
 await new Promise(r=>setTimeout(r,5));w.said.length=0;assert.equal(p.status().split.review.result,null);for(const o of p.state.orders)o.split={status:'CLOSED',usd:2000,legs:[],trade:{...o.trade,net:DEEP_SPLIT_REVIEW.avgPct/100+.001,legs:[]}};
 w.now+=B;await p.tick();await new Promise(r=>setTimeout(r,5));assert.equal(w.said.length,1);assert.match(w.said[0],/나눠 걸기[\s\S]*20건[\s\S]*실제 주문 아님[\s\S]*같은 신호에 한 번만 걸었다면: 20건[\s\S]*충족/);w.now+=B;await p.tick();assert.equal(w.said.length,1);assert.equal(p.status().split.review.result.good,true);
});
test('the price of an order book for a whole order',()=>{near(deepBookPrice([[10,5],[9,5]],8),(50+27)/8);assert.equal(deepBookPrice([[10,5]],8),null);assert.equal(deepBookPrice(null,1),null)});

test('there is no way from this ledger to an order',()=>{
 const read=f=>fs.readFileSync(new URL('../'+f,import.meta.url),'utf8'),from=s=>[...s.matchAll(/^import .* from '([^']+)'/gm)].map(m=>m[1]).sort();
 assert.deepEqual(from(read('gate_deep_paper.mjs')),['./gate_deep.mjs','./persistence.mjs','node:fs','node:path']);assert.deepEqual(from(read('gate_deep.mjs')),['./daily_backtest.mjs','./long_backtest.mjs','./scalp_reversal.mjs']);
 for(const f of ['gate_deep.mjs','gate_deep_paper.mjs'])assert.doesNotMatch(read(f),/API_KEY|API_SECRET|placeOrder|createOrder|TradeClient|process\.env|fetch\(/);
 // In the server it is made without a key or a client, and no runner of the real account is given it.
 const server=read('server.mjs'),i=server.indexOf('let gateDeepPaper=null'),part=server.slice(i,server.indexOf('const gateDeepSnapshot',i));assert.ok(i>0&&part.length<2500);assert.match(part,/market:gateDeepMarket\(new GateMarketData\(/);assert.doesNotMatch(part,/gateLive|TradeClient|API_KEY|scalpGateExec\b/);
 assert.deepEqual([...new Set(server.match(/gateDeepPaper\??\.\w+/g))].sort(),['gateDeepPaper.tick','gateDeepPaper?.status']);
 assert.doesNotMatch(server,/\/api\/gate\/deep\/|'\/api\/gate\/deep'&&req\.method==='POST'/);
});
test('the page: what it says, and nothing from outside gets in as markup',async()=>{
 const w=world({coins:{AAAUSDT:falling([...DOWN,...flat(30,96)])}}),p=w.paper(tmp());w.log.push(signal('AAAUSDT'));assert.match(deepPaperHTML(null),/준비되지/);assert.match(deepPaperHTML(p.status()),/확인하는 중/);
 w.now=AT+M;await p.tick();let html=deepPaperHTML(p.status());assert.match(html,/횡보/);assert.match(html,/AAA/);assert.match(html,/60분/);assert.doesNotMatch(html,/undefined|NaN|null/);
 await w.run(p,AT+4*B);html=deepPaperHTML(p.status());assert.match(html,/보유 중/);assert.doesNotMatch(html,/undefined|NaN|null/);await w.run(p,AT+28*B);html=deepPaperHTML(p.status());assert.match(html,/2시간 뒤 정리/);assert.match(html,/실제 호가 94\.9/);assert.doesNotMatch(html,/undefined|NaN|null/);
 assert.match(html,/두 방식 비교/);assert.match(html,/나눠 걸기 보유 중/);assert.match(html,/6% 94: 1시간 /);assert.match(html,/8% 안 닿음/);await w.run(p,AT+41*B);const bad=JSON.parse(JSON.stringify(p.status()));assert.match(deepPaperHTML(bad),/나눠 걸기 끝난 거래/);
 bad.split.closed[0].trade.legs[0].parts[0].reason='<i>x';bad.split.closed[0].trade.legs[1].offsetPct='<u>';assert.doesNotMatch(deepPaperHTML(bad),/<i>|<u>|undefined|NaN|null/);assert.doesNotMatch(deepPaperHTML({...bad,split:undefined}),/나눠 걸기|undefined/);
 const s=JSON.parse(JSON.stringify(p.status()));s.closed[0].symbol='<img src=x>';s.closed[0].counted=false;s.closed[0].why='<b>';s.btc.trend='down';html=deepPaperHTML(s);assert.doesNotMatch(html,/<img/);assert.match(html,/횡보가 될 때까지/);
});
