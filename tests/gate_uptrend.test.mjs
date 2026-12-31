// 상승장 단타 (gate_uptrend.mjs, and its page in public/gate_deep_ui.js): the same trades and the same places as the four-year study's own calculator and book, the first part at what
// the order book gives, only signals that were seen in time, the judgement written down beforehand, and that a restart, a late look or a fault anywhere changes
// nothing. Nothing here can place an order.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {MIN as M,BAR as B,replay} from '../research/gate_scalp/replay.mjs';
import {GateUptrendPaper,UP_ARMS,UP_COSTS,UP_DAY as D,UP_4H as H4,UP_HOUR as H,UP_PAPER_FILE,UP_METHOD,UP_REVIEW,UP_RULES,UP_SPAN,UP_VIEWS,upAccepts,upBook,upRows,upShare,upSignature,upStats,upTrade,upVerdict} from '../gate_uptrend.mjs';
import {gateDeepMarket} from '../gate_deep_paper.mjs';
import {atomicWriteStore} from '../persistence.mjs';
import {pushReport} from '../reports_push.mjs';
import {GateMarketData} from '../gateio_market.mjs';
import {uptrendPaperHTML} from '../public/gate_deep_ui.js';
const S=1000,AT=Date.UTC(2027,0,5,3),tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'uptrend-')),near=(a,b,e=1e-9)=>assert.ok(Math.abs(a-b)<=e,`${a} != ${b}`);
const ids=Object.keys(UP_ARMS),{up,rest,now:present,other}=UP_ARMS;
/** One-minute candles: [o,h,l,c] or one price for each. */
const bars=(from,list)=>list.map((p,i)=>[from+i*M,...(Array.isArray(p)?p:[p,p,p,p])]);
const sig=(o={})=>({symbol:'AAAUSDT',direction:'LONG',d:1,score:80,grade:'A',rank:10,lev:10,atr1h:2,move:5,reference:100,close:AT,trend:'range',btcTrend:'up',...o});

/** Four hundred signals of twelve coins in four weeks, each with ten hours of a price that wanders, jumps, comes back, and one time in seven falls hard for longer. */
function history(seed){
 let x=seed;const rnd=()=>(x=(x*48271)%2147483647)/2147483647,out=[];
 for(let i=0;i<400;i++){
  const d=rnd()<.85?1:-1,at=AT+Math.floor(rnd()*8000)*B,minute=[],hard=rnd()<.15?.0025:0,dip=Math.floor(rnd()*40);let p=100,push=0;
  for(let k=0;k<620;k++){
   if(rnd()<.003)push=-d*(.003+rnd()*.009)*(rnd()<.7?1:-1);else push*=.9;
   const o=p,step=(rnd()-.5)*.004+push+(100-p)*.0002-(k>=dip&&k<dip+80?d*hard:0);p=o*(1+step);const w=.0015*rnd();minute.push([at+k*M,o,Math.max(o,p)*(1+w),Math.min(o,p)*(1-w),p]);
  }
  out.push({symbol:'C'+Math.floor(rnd()*12)+'USDT',direction:d>0?'LONG':'SHORT',d,score:75+Math.floor(rnd()*20),lev:5+Math.floor(rnd()*6),atr:1+rnd()*4,movePct:3+rnd()*6,entry:100,entryAt:at,minute,bars:[],x:{trend:rnd()<.9?'range':'up'},btc:{trend:rnd()<.6?'up':rnd()<.5?'range':'down'}});
 }
 return out.filter((w,i)=>out.findIndex(v=>v.symbol===w.symbol&&v.entryAt===w.entryAt)===i);
}
test('the ledger makes of every signal exactly what the study made of it: the same trades, the same places, the same money',()=>{
 const W=history(7),kinds=new Set(),refused=new Set();
 for(const id of ids){
  const a=UP_ARMS[id],study=replay(W,{...a,filter:a.btc==='up'?w=>w.btc.trend==='up':w=>w.btc.trend!=='up'},{costs:UP_COSTS,minute:true}),orders=[];
  for(const w of W){
   const signal=sig({symbol:w.symbol,direction:w.direction,d:w.d,score:w.score,lev:w.lev,atr1h:w.atr,move:w.movePct,reference:w.entry,close:w.entryAt,trend:w.x.trend,btcTrend:w.btc.trend});
   if(upAccepts(signal,a))orders.push({id:w.symbol+w.entryAt,signal,r:upTrade(a,{signal,t:w.entryAt,rows:w.minute})});
  }
  const v=upBook(orders,a),mine=orders.filter(o=>v.get(o.id).why===null&&o.r.status==='CLOSED').map(o=>({...o,share:v.get(o.id).share})),by=new Map(mine.map(o=>[o.id,o]));
  assert.equal(orders.length,study.summary.signals);assert.equal(mine.length,study.trades.length,id);assert.ok(mine.length>=(id==='rest'?25:100),`${id}: ${mine.length}`);
  for(const t of study.trades){const o=by.get(t.symbol+t.signalAt);assert.ok(o,id+' '+t.symbol);near(o.share*o.r.net,t.net);near(o.share,t.budget);assert.deepEqual([o.r.reason,o.r.exitAt,o.r.filled,o.r.addAt],[t.reason,t.exitAt,t.filled,t.addAt]);kinds.add(t.reason)}
  const s=upStats(mine);near(s.netPct,study.summary.net,1e-6);assert.equal(s.wins,study.summary.wins);near(Math.min(0,s.worstKRW),study.summary.worst*UP_RULES.krw/100,1e-3);assert.equal(s.finals,study.summary.finals);
  // Open losses are in the fall; where two were open at once it may only be told too deep.
  assert.ok(s.downKRW>=-study.summary.closedDraw*UP_RULES.krw/100-1e-3);assert.ok(s.downKRW>=-study.summary.draw*UP_RULES.krw/100*.97);
  for(const o of v.values())if(o.why)refused.add(o.why);
 }
 for(const kind of ['FINAL','TAKE','TARGET','TIME'])assert.ok(kinds.has(kind),kind);for(const why of ['SLOTS_FULL','LOSS_COOLDOWN','SAME_COIN','DAY_STOP'])assert.ok(refused.has(why),why);
});
test('who takes a signal, and for how much',()=>{
 const takes=o=>ids.filter(id=>upAccepts(sig(o),UP_ARMS[id]));
 assert.deepEqual(takes(),['up','rest','now']);assert.deepEqual(takes({btcTrend:'range'}),['other']);assert.deepEqual(takes({btcTrend:'down'}),['other']);assert.deepEqual(takes({btcTrend:null}),[]);assert.deepEqual(takes({trend:'up'}),[]);assert.deepEqual(takes({trend:null}),[]);assert.deepEqual(takes({score:74}),[]);
 near(upShare(sig(),up),16);near(upShare(sig({score:95}),up),16,1e-9);near(upShare(sig({rank:121}),up),8);near(upShare(sig({rank:null}),up),8);near(upShare(sig({d:-1,direction:'SHORT'}),up),8);near(upShare(sig(),present),16);near(upShare(sig({score:76}),present),12);
 assert.deepEqual([up.steps,up.take,up.partial,up.adds,up.maxOpen,up.adding,up.hold,up.full],[[1,2,4,9],.8,100,'market',3,2,360,180]);assert.deepEqual([rest.entry,rest.offset,rest.patience,rest.cap],['limit',2,30,5]);assert.deepEqual(present.steps,[4,2,4,6]);assert.deepEqual({...other,label:0,btc:0},{...up,label:0,btc:0});
});
test('candles: those that are there, up to the first one that is missing; no price is made up for that one',()=>{
 const r=bars(AT,[100,101,102,103]);assert.equal(upRows(r,AT,AT+4*M-1).length,3);assert.equal(upRows(r,AT+M,AT+4*M)[0][0],AT+M);assert.deepEqual(upRows([[AT-M,90,90,90,90],...r,r[3]],AT,AT+D).map(x=>x[4]),[100,101,102,103]);
 assert.deepEqual(upRows([r[0],r[3]],AT,AT+4*M).map(x=>x[4]),[100],'a hole');assert.deepEqual(upRows([r[2]],AT,AT+3*M),[],'the first one is missing: a later price is not taken back');assert.equal(upRows(r,AT,AT+D).length,4,'and none is taken forward');
 assert.deepEqual(upRows([],AT,AT+D),[]);assert.deepEqual(upRows(null,AT,AT+D),[]);assert.deepEqual(upRows([[AT,100,101,99,0],r[1]],AT,AT+2*M),[],'a broken candle is no price');
});
test('CO\'s cases of 2026-12-29: no fill from a price of after the order had ended, or of before it was there',()=>{
 // The order waits at 98 for half an hour. The first candle after it is of minute 32, at 95: it was filled in the first minute, at 95.12.
 const late=Array.from({length:40},(_,k)=>[AT+(32+k)*M,95,95.2,94.8,95.1]),ask=(rows,now,a=rest,o={})=>upTrade(a,{signal:sig(),t:AT,rows:upRows(rows,AT,now),...o});
 assert.deepEqual(ask(late,AT+80*M),{status:'WAIT',t:AT,until:AT+30*M},'not known, and not a fill');
 // The price before the first candle is not put into it either: at 96 it lay below the order.
 assert.equal(ask([[AT-M,96,96,96,96],...late],AT+80*M).status,'WAIT');
 // The venue's own candles of minutes without a trade, at the last price: looked at to the end, and not filled.
 const quiet=[...Array.from({length:32},(_,k)=>[AT+k*M,100,100,100,100]),...late];assert.equal(ask(quiet,AT+80*M).status,'EXPIRED');assert.equal(ask(quiet.slice(0,29),AT+80*M).status,'WAIT','one minute of the wait has not been seen');
 // One candle and then nothing for thirty hours: the time of the trade does not run out on prices that nobody has seen.
 const one=ask([[AT,100,100.1,99.9,100]],AT+30*H,up,{price:100});assert.deepEqual([one.status,one.asOf],['OPEN',AT+M]);
 // Bought at the book's price, and the second part in the same minute: the low may be from before.
 assert.equal(ask([[AT,100,100.1,96.5,99]],AT+M,up,{price:100}).early,true);assert.equal(ask([[AT,100,100.1,99,99],[AT+M,99,99,96,96.5]],AT+2*M,up,{price:100}).early,undefined);
});
const go=(list,o={},a=up)=>upTrade(a,{signal:sig(),t:AT,rows:bars(AT,list),...o});
test('the first part costs what the book gave; what the first minute had reached before that is not a profit',()=>{
 const r=go([[100,103,99.9,100.5],100.5],{price:100.2});near(r.entryPx,100.2);assert.deepEqual([r.status,r.filled,r.entryAt],['OPEN',1,AT]);near(r.avg,100.2,1e-6);near(r.mark,100.5);assert.equal(r.endAt,AT+6*H);
 near(go([100]).entryPx,100*(1+UP_COSTS.entry/1e4));assert.equal(go([[100,103,99.9,100]]).status,'CLOSED','at the open of the minute its high is after the entry');
 // Bought at 100.2, sold where 0.8 % is left after the costs, by the limit order: the candle has to go beyond it.
 const x=go([100.2,100.2,[100.2,101.5,100.1,101]],{price:100.2});assert.deepEqual([x.status,x.reason,x.exitAt],['CLOSED','TARGET',AT+3*M-1]);near(x.net,.008*r.lev/16,.0007);assert.ok(x.net>0);
 const short=upTrade(up,{signal:sig({direction:'SHORT',d:-1}),t:AT,price:99.8,rows:bars(AT,[[100,100.4,97,99.7],99.7])});assert.equal(short.status,'OPEN');near(short.entryPx,99.8);
 assert.equal(go([]).status,'WAIT');const first=go([],{price:100});assert.deepEqual([first.status,first.filled],['OPEN',1]);assert.ok(first.net<0,'the costs are paid already');
});
test('it falls: 2, 4 and 9 parts, the final line after the fourth, about eleven per cent of the account at once',()=>{
 const down=[];for(let p=100;p>80;p*=.9965)down.push([p,p,p*.9965,p*.9965]);
 const r=go(down);assert.deepEqual([r.status,r.reason,r.filled,r.held],['CLOSED','FINAL',4,1]);assert.deepEqual(r.fills.map(f=>+(16*f[1]).toFixed(6)),[1,3,7,16]);assert.ok(r.fullAt>r.addAt);
 const loss=16*r.net*UP_RULES.krw/100;assert.ok(loss<-880_000&&loss>-1_020_000,String(loss));near(r.low,r.net);
 const t=go(Array(400).fill([100,100.2,99.8,100]));assert.deepEqual([t.reason,t.filled],['TIME',1]);assert.equal(t.exitAt,AT+6*H);
});
test('the order 2 % away: from the next whole minute, half an hour, all of its price',()=>{
 const wait=(list,o)=>go(list,o,rest);assert.deepEqual([wait([]).status,wait([]).until],['WAIT',AT+30*M]);assert.equal(wait(Array(29).fill(100)).status,'WAIT');assert.equal(wait(Array(30).fill(100)).status,'EXPIRED');
 assert.equal(wait([100,[100,100,98,99]]).status,'WAIT','only touched');const r=wait([100,[100,100,97.9,98.5],98.5]);assert.deepEqual([r.status,r.lev,r.filled],['OPEN',5,1]);near(r.entryPx,98);near(r.avg,98,1e-6);
});
test('the funding of the venue takes the place of the study\'s hundredth of a per cent',()=>{
 const t=AT-AT%(8*H)+8*H-30*M,rows=bars(t,Array(60).fill([100,100.1,99.9,100])),ask=funding=>upTrade(up,{signal:sig({close:t}),t,rows,funding}),guess=ask(null),none=ask([]),dear=ask([{t:t-8*H,rate:.05},{t:t+30*M,rate:.01}]);
 near(none.net-guess.net,guess.funding);assert.ok(guess.funding>0);near(none.net-dear.net,.01*10/16);near(dear.funding,.01*10/16);
 const s=upTrade(up,{signal:sig({close:t,d:-1,direction:'SHORT'}),t,rows,funding:[{t:t+30*M,rate:.01}]});near(s.funding,-.01*10/16);
});
const closed=(i,net,reason='TARGET')=>({id:'t'+i,signal:sig(),share:16,r:{status:'CLOSED',t:AT+i*H,entryAt:AT+i*H,exitAt:AT+i*H+30*M,lowAt:AT+i*H+M,low:Math.min(0,net),net,reason,fullAt:reason==='FINAL'?AT+i*H:null,lev:10,fees:0,funding:0}});
test('the judgement is the one written down before the first trade, and stands',()=>{
 assert.deepEqual({...UP_REVIEW},{trades:60,maxFinals:1,stopFinals:2,stopKRW:1_000_000});const run=(n,net,more=[])=>upVerdict([...Array.from({length:n},(_,i)=>closed(i,net)),...more]);
 assert.equal(run(59,.005),null);assert.deepEqual([run(60,.005).pass,run(60,.005).trades],[true,60]);assert.equal(run(60,-.0001).why,'NO_GAIN');
 const one=closed(-5,-.6,'FINAL'),two=closed(-4,-.6,'FINAL');assert.equal(run(20,.005,[one]),null);assert.equal(run(80,.02,[one]).pass,true);assert.deepEqual([run(20,.005,[one,two]).why,run(20,.005,[one,two]).trades],['FINALS',2]);
 assert.equal(run(20,.005,[closed(-3,-.2,'STOP'),closed(-2,-.2,'STOP')]),null,'a stop before the fourth part counts by its loss alone');assert.equal(run(20,.005,[closed(-3,-.35,'STOP'),closed(-2,-.35,'STOP')]).why,'LOSS');
 assert.equal(run(60,.005,[closed(90,-.6,'FINAL'),closed(91,-.6,'FINAL')]).pass,true,'what comes later does not change it');
});
test('the judgement does not hang on the order within a minute, nor on a trade that nobody has seen the end of',()=>{
 const many=(n,net=.001)=>Array.from({length:n},(_,i)=>closed(i,net)),at=AT+100*H,one=(id,o)=>{const x=closed(100,0);return {...x,id,r:{...x.r,t:at-H,entryAt:at-H,exitAt:at+M-1,...o}}};
 // CO's C06: a gain and a stop after the fourth part in one minute. By the names of the two it was a pass or none.
 for(const [a,b] of [['a','b'],['b','a']]){const v=upVerdict([...many(59),one(a,{net:.001,reason:'TARGET'}),one(b,{net:-.6,reason:'FINAL'})]);assert.deepEqual([v.pass,v.why,v.trades,v.finals],[false,'NO_GAIN',61,1])}
 assert.equal(upVerdict([...many(59),one('a',{exitAt:at,net:.001,reason:'TIME'}),one('b',{exitAt:at+M-1,net:-.6,reason:'FINAL'})]).pass,false,'at its open and at its end: one minute');
 assert.equal(upVerdict([...many(59),one('a',{net:.001}),one('b',{exitAt:at+M,net:-.6,reason:'FINAL'})]).pass,true,'the next minute is later');
 // A trade of before that has not been worked out up to then: nothing is said yet. When it has been, it counts, or is still open.
 const open=(asOf,status='OPEN')=>one('z',{status,exitAt:null,reason:null,net:-.3,asOf});for(const s of ['OPEN','WAIT'])for(const t of [undefined,at-H,at])assert.equal(upVerdict([...many(59),one('a',{net:.001}),open(t,s)]),null);
 assert.equal(upVerdict([...many(59),one('a',{net:.001}),open(at+M)]).pass,true);assert.equal(upVerdict([...many(60),open(undefined)]).pass,true,'decided after the judgement');
 // One that never could be: in no sum, not among the 60, and with one there is neither a pass nor a fail at the last count, however much the others made. What the known ones alone have ended has ended.
 const gone=(i,share=16)=>({...closed(i,-.6),id:'u'+i,share,r:{...closed(i,-.6).r,status:'UNKNOWN',reason:'UNKNOWN'}});assert.equal(upVerdict([...many(59),gone(5)]),null);
 for(const net of [.005,.02,-.0001]){const v=upVerdict([...many(400,net),gone(5,.001)]);assert.deepEqual([v.pass,v.why,v.trades,v.unknown],[null,'UNSURE',60,1],String(net))}
 assert.equal(upVerdict([...many(400,.02),gone(5),closed(2,-.6,'FINAL')]).pass,null);assert.equal(upVerdict([...many(20),gone(5),closed(30,-.6,'FINAL'),closed(31,-.6,'FINAL')]).why,'FINALS');assert.equal(upVerdict([...many(20),gone(5),closed(30,-.75,'STOP')]).why,'LOSS');assert.equal(upVerdict([...many(400,.005),gone(70)]).pass,true,'decided after the judgement');
 for(const [asOf,pass] of [[AT+62*H,true],[AT+58*H,null],[undefined,null]]){const o=gone(5,.001);o.r.asOf=asOf;assert.equal(upVerdict([...many(400,.005),o]).pass,pass,'seen open until after the last count, or not')}
 assert.deepEqual([upStats([...many(3),gone(5)]).trades,upStats([...many(3),gone(5)]).unknown],[3,1]);
});

const EVIDENCE={movePct:6,moveAtr:4,retracedPct:20,climaxVolumeRatio:6,rsiPeak:15};
/** A venue, a scan's log and a clock. */
function world({coins={},btc='up',trend='range'}={}){
 const w={now:AT-2*M,log:[],said:[],asked:[],fail:{},ask:100.1,rate:0};
 const line=Array.from({length:310},(_,i)=>btc==='up'?100+i:btc==='down'?500-i:i<300?100+i:120),at4=n=>Math.floor(n/H4)*H4;
 w.market={
  contracts:async()=>{if(w.fail.contracts)throw Error(w.fail.contracts);return new Map(Object.keys(coins).map(k=>[k,{contractSizeBase:.1}]))},
  depth:async s=>{w.asked.push('depth '+s);if(w.fail.depth)throw Error(w.fail.depth);return {ok:true,mid:100,levels:{asks:[[w.ask,1e6]],bids:[[99.9,1e6]]}}},
  funding:async()=>{if(w.fail.funding)throw Error(w.fail.funding);return [{t:AT-AT%(8*H)+8*H,rate:w.rate}]},
  klines:async(s,i,limit,{to=Infinity}={})=>{
   w.asked.push(i+' '+s);if(w.fail[s])throw Error(w.fail[s]);if(w.answer)return w.answer(s,i,limit,to);
   if(i==='4h')return line.map((p,k)=>{const t=at4(w.now)-(309-k)*H4;return [t,p,p,p,p,1,t+H4-1,1]});
   return coins[s].filter(r=>r[0]<=Math.min(w.now,to)).slice(-limit).map(r=>[...r,1,r[0]+M-1,1e5]);
  }};
 w.paper=dir=>new GateUptrendPaper({directory:dir,market:w.market,signals:()=>{if(w.fail.log)throw Error('LOG');return w.log.filter(r=>r.at<=w.now)},now:()=>w.now,log:()=>{},notify:async t=>{w.said.push(t);return !w.fail.notify}});
 w.run=async(p,until,step=2*S)=>{for(;w.now<=until;w.now+=step)await p.tick()};
 w.signal=(symbol='AAAUSDT',o={})=>({at:AT+7*S,barAt:AT,symbol,direction:'LONG',kind:'MOVE_REVERSAL',reason:'PAPER_ONLY',trend4h:trend,btcTrend4h:btc,score:{score:90},plan:{netRR:3},candle:{close:100},atr:.5,signalAtr1hPct:2,evidence:EVIDENCE,universe:{rank:20},...o});
 return w;
}
const UPWARD=bars(AT,[[100,100.3,99.9,100.1],100.2,[100.2,100.4,100,100.3],[100.3,101.5,100.2,101.2],...Array(500).fill(101)]);
test('a signal is taken within two seconds of being written down, at the price of the book, and followed to its end',async()=>{
 const w=world({coins:{AAAUSDT:UPWARD}}),p=w.paper(tmp());w.log.push(w.signal());await w.run(p,AT+20*S);
 let s=p.status(),o=p.state.orders[0];assert.equal(p.state.orders.length,1);assert.deepEqual([o.signalAt-AT,o.decidedAt-AT],[7*S,8*S]);assert.deepEqual(Object.keys(o.arms),['up','rest','now']);
 assert.deepEqual([o.arms.up.price,o.arms.up.t,o.arms.rest.price,o.arms.rest.t],[100.1,AT,null,AT+M]);assert.deepEqual([s.arms.up.open.length,s.arms.rest.waiting.length],[1,1]);assert.ok(s.arms.up.open[0].net<0);
 await w.run(p,AT+M+6*S);s=p.status();assert.deepEqual([s.arms.up.open.length,s.arms.rest.waiting.length,s.arms.now.open.length],[1,1,1]);near(s.arms.up.open[0].entryPx,100.1);near(s.arms.up.open[0].marginKRW,1_440_000);
 await w.run(p,AT+5*M);s=p.status();assert.deepEqual([s.arms.up.closed.length,s.arms.up.closed[0].reason,s.arms.up.stats.trades,s.arms.other.stats.trades],[1,'TARGET',1,0]);near(s.arms.up.stats.netKRW,.009*10/16*1_440_000,300);near(s.entry.delayMs,8*S);near(s.entry.driftBp,10,1e-6);
 await w.run(p,AT+32*M,10*S);assert.equal(p.status().arms.rest.expired,1);const n=w.asked.filter(x=>x.startsWith('1m')).length;await w.run(p,AT+60*M,30*S);assert.equal(w.asked.filter(x=>x.startsWith('1m')).length,n,'nothing is asked for once all is over');
 assert.equal(s.btc.trend,'up');assert.equal(s.error,null);
});
test('only signals of the scan that are seen in time and that the study knows; one a coin an hour',async()=>{
 const w=world({coins:{AAAUSDT:UPWARD,BBBUSDT:UPWARD}}),p=w.paper(tmp());await w.run(p,AT-M);
 w.log.push(w.signal(),w.signal(),w.signal('BBBUSDT',{evidence:{...EVIDENCE,movePct:2.5}}),w.signal('BBBUSDT',{trend4h:'down',btcTrend4h:'range'}),w.signal('CCCUSDT',{trigger:'SWEEP_DIV'}),w.signal('DDDUSDT',{trend4h:null}),w.signal('EEEUSDT',{trend4h:'up'}));await w.run(p,AT+30*S);
 assert.deepEqual(p.state.orders.map(o=>o.signal.symbol),['AAAUSDT']);assert.equal(p.status().left.MISSING_TREND,1);assert.equal(p.status().left.TREND,1);
 w.log.push(w.signal('AAAUSDT',{at:AT+B+6*S,barAt:AT+B}));await w.run(p,AT+B+20*S);assert.equal(p.status().left.COOLDOWN,1);assert.equal(p.state.orders.length,1);
 // The server was away: a minute and more after the candle closed the study's result is no longer to be had.
 const l=world({coins:{AAAUSDT:UPWARD}}),q=l.paper(tmp());await q.tick();l.log.push(l.signal());l.now=AT+72*S;await q.tick();assert.deepEqual([q.state.orders.length,q.status().left.LATE],[0,1]);
 const old=world({coins:{AAAUSDT:UPWARD}});old.log.push(old.signal());old.now=AT+20*S;const r=old.paper(tmp());await r.tick();assert.equal(r.state.orders.length,0,'a signal of before the ledger existed');
});
test('BTC not up: followed beside, never in the sums nor in the judgement',async()=>{
 for(const btc of ['down','range']){
  const w=world({coins:{AAAUSDT:UPWARD},btc}),p=w.paper(tmp());w.log.push(w.signal());await w.run(p,AT+5*M);const s=p.status();
  assert.deepEqual([s.btc.trend,s.arms.up.signals,s.arms.up.stats.trades,s.arms.other.stats.trades,s.arms.other.closed[0].btc],[btc,0,0,1,btc]);
 }
});
test('no book, or one too thin: at the open of the next minute, at the usual cost',async()=>{
 for(const how of ['fail','thin']){
  const w=world({coins:{AAAUSDT:UPWARD}}),p=w.paper(tmp());if(how==='fail')w.fail.depth='HTTP_503';else w.market.depth=async()=>({ok:true,mid:100,levels:{asks:[[100.1,.01]],bids:[]}});
  w.log.push(w.signal());await w.run(p,AT+2*M+6*S);const x=p.status().arms.up.open[0];assert.deepEqual([x.book,x.entryAt],[false,AT+M]);near(x.entryPx,100.2*(1+UP_COSTS.entry/1e4));
 }
});
test('a restart at any moment, or a server that was away until the end, changes nothing of a trade',async()=>{
 const fall=[];for(let p=100;p>92;p*=.997)fall.push([p,p,p*.997,p*.997]);const coins={AAAUSDT:bars(AT,[...fall,...Array(600).fill([95,95.2,94.8,95])]),BBBUSDT:UPWARD};
 const make=()=>{const w=world({coins});w.rate=.003;w.log.push(w.signal(),w.signal('BBBUSDT'));return w},view=p=>JSON.stringify(ids.map(id=>[p.status().arms[id].closed,p.status().arms[id].stats])),end=AT+7*H;
 const a=make(),pa=a.paper(tmp());await a.run(pa,AT+M);await a.run(pa,end,30*S);assert.equal(pa.status().arms.up.closed.length,2);
 const b=make(),db=tmp();await b.run(b.paper(db),AT+10*S);for(;b.now<=end;b.now+=5*M)await b.paper(db).tick();b.now=end;await b.paper(db).tick();assert.equal(view(b.paper(db)),view(pa));
 const c=make(),dc=tmp();await c.run(c.paper(dc),AT+10*S);c.now=end;const pc=c.paper(dc);await pc.tick();assert.equal(view(pc),view(pa));assert.ok(!fs.readdirSync(dc).some(f=>f.includes('.tmp')));
 assert.ok(pa.status().arms.up.stats.fundingKRW>0);
});
test('a ledger of other rules is not gone on with, and is left as it is',()=>{
 const w=world(),dir=tmp(),file=path.join(dir,UP_PAPER_FILE),text=JSON.stringify({v:1,signature:'other',orders:[]});fs.writeFileSync(file,text);assert.throws(()=>w.paper(dir),/UP_RULES_CHANGED/);assert.equal(fs.readFileSync(file,'utf8'),text);
 const d=tmp(),first=w.paper(d).status().startedAt;w.now+=H;assert.equal(w.paper(d).status().startedAt,first);
 fs.writeFileSync(file,'{"v":2,"orders":[]}');assert.throws(()=>w.paper(dir),/UP_PAPER_VERSION/);assert.throws(()=>new GateUptrendPaper({market:{},signals:()=>[]}),/UP_MARKET_REQUIRED/);
 // What the running ledger was begun with. A change of a shared rule file that moves it ends the record: that has to be meant.
 assert.equal(upSignature,'8ab1ea3607d21227');
});
test('no fault gets out: the venue, the log, the Telegram and the disk may all fail',async()=>{
 const w=world({coins:{AAAUSDT:UPWARD.map(r=>[r[0],100,100.2,99.8,100]),BBBUSDT:UPWARD}}),p=w.paper(tmp());w.fail.log=true;await w.run(p,AT+4*S);assert.equal(p.status().error,'LOG');w.fail.log=false;w.log.push(w.signal(),w.signal('BBBUSDT'));await w.run(p,AT+20*S);assert.equal(p.status().error,null);
 w.fail.AAAUSDT='HTTP_500';await w.run(p,AT+6*M);let s=p.status();assert.equal(s.arms.up.closed.length,1,'one coin that cannot be read does not hold up the others');assert.equal(s.arms.up.open[0].fault,'HTTP_500');
 delete w.fail.AAAUSDT;await w.run(p,AT+8*M);s=p.status();assert.equal(s.arms.up.open[0].entryAt,AT);assert.equal(s.arms.up.open[0].fault,undefined);
 const blocked=path.join(tmp(),'x');fs.writeFileSync(blocked,'a file');const q=world({coins:{AAAUSDT:UPWARD}}),r=q.paper(null);r.file=path.join(blocked,'no',UP_PAPER_FILE);q.log.push(q.signal());await q.run(r,AT+20*S);assert.ok(r.status().error);
 // A trade whose candles are slow does not keep the next signal waiting.
 const z=world({coins:{AAAUSDT:UPWARD}}),k=z.paper(tmp()),slow=z.market.klines;let free;z.market.klines=(s,i,l)=>i==='4h'?new Promise(ok=>{free=()=>ok(slow(s,i,l))}):slow(s,i,l);void k.tick();z.log.push(z.signal());z.now=AT+8*S;await k.running.enter;void k.tick();await k.running.enter;assert.equal(k.state.orders.length,1);free();
});
test('a trade that cannot be read is looked for as long as the venue has its candles, then kept as unknown',async()=>{
 const flat=bars(AT,Array(15*1440).fill([100,100.2,99.8,100])),make=(fail,o={})=>{const w=world({coins:{AAAUSDT:flat,BBBUSDT:UPWARD},...o}),dir=tmp();w.log.push(w.signal());return {w,dir,p:w.paper(dir)}},up1=p=>p.status().arms.up;
 // The server is off for three days and a half: what became of the trade is worked out from the candles of its own time.
 const a=make();await a.w.run(a.p,AT+10*M);a.w.now=AT+3.5*D;const again=a.w.paper(a.dir);await again.tick();assert.deepEqual(up1(again).closed.map(o=>[o.reason,o.exitAt]),[['TIME',AT+6*H]]);assert.equal(again.status().arms.rest.expired,1);assert.equal(again.state.orders[0].fault,undefined);
 // The coin cannot be read for two days, then it can: the same. Meanwhile it is asked for every minute at first and every ten minutes later.
 const b=make();await b.w.run(b.p,AT+10*M);b.w.fail.AAAUSDT='HTTP_500';const n=()=>b.w.asked.filter(x=>x==='1m AAAUSDT').length;let was=n();await b.w.run(b.p,AT+2*D,M);const asked=n()-was;assert.ok(asked>200&&asked<320,String(asked));
 let s=b.p.status();assert.deepEqual([up1(b.p).open.length,up1(b.p).open[0].fault,s.arms.up.stats.trades,s.arms.rest.waiting.length,s.arms.rest.expired],[1,'HTTP_500',0,1,0]);delete b.w.fail.AAAUSDT;await b.w.run(b.p,AT+2*D+11*M,30*S);assert.deepEqual(up1(b.p).closed.map(o=>[o.reason,o.exitAt]),[['TIME',AT+6*H]]);
 // It never can again: neither closed nor an order that was not filled, whether it had been read before or not. Nothing more is asked for.
 for(const until of [AT+10*M,AT+9*S]){
  const c=make();await c.w.run(c.p,until);c.w.fail.AAAUSDT='CONTRACT_NOT_FOUND';if(until<AT+M)c.p.state.orders[0].arms.up.r={status:'WAIT'};c.w.now=AT+6*D+20*M;await c.p.tick();s=c.p.status();
  assert.deepEqual([s.arms.up.closed.length,s.arms.up.open.length,s.arms.up.expired,s.arms.up.unknown.length,s.arms.up.stats.unknown,s.arms.up.stats.trades],[0,0,0,1,1,0]);assert.equal(s.arms.rest.unknown.length,1);assert.equal(s.arms.up.stats.netKRW,0);
  const k=c.w.asked.length;c.w.now+=M;await c.p.tick();assert.equal(c.w.asked.slice(k).filter(x=>x.startsWith('1m')).length,0);assert.match(uptrendPaperHTML(s),/결과를 확인하지 못한 거래 1건/);assert.doesNotMatch(uptrendPaperHTML(s),/undefined|NaN|null/);
 }
 // Answers without an error that say less than before: nothing is unlearned, nothing runs out of time, and it is seen as a fault.
 const e=make();await e.w.run(e.p,AT+3*M);const before=e.p.state.orders[0].arms.up.r.asOf;for(const answer of [()=>[],s=>flat.slice(0,1).map(r=>[...r,1,r[0]+M-1,1])]){
  e.w.answer=(s,i,l,to)=>i==='4h'?[]:answer(s);await e.w.run(e.p,e.w.now+8*M,20*S);const o=e.p.state.orders[0];assert.deepEqual([o.arms.up.r.status,o.arms.up.r.asOf,o.arms.rest.r.status,o.fault],['OPEN',before,'WAIT','CANDLES_MISSING']);
 }
 e.w.now=AT+20*H;await e.p.tick();assert.equal(e.p.state.orders[0].arms.up.r.status,'OPEN');e.w.answer=null;e.w.now+=11*M;await e.p.tick();assert.deepEqual([e.p.state.orders[0].arms.up.r.status,e.p.state.orders[0].arms.up.r.reason,e.p.state.orders[0].fault],['CLOSED','TIME',undefined]);
 // Its place is free again after the longest it can have lasted: here the third coin finds one, the fourth had not.
 const o=(id,t,r)=>({id,signal:sig({symbol:id}),r:{t,...r}}),held={status:'OPEN',exitAt:null,addAt:null,fills:[[AT,1/16]]};
 const book=t=>upBook([o('A',AT,held),o('B',AT+M,held),o('C',AT+2*M,held),o('X',t,held)],up).get('X').why;assert.equal(book(AT+60*M),'SLOTS_FULL');assert.equal(book(AT+UP_SPAN+M),null);
 const dark={...held,status:'UNKNOWN',exitAt:AT+5*M};assert.equal(upBook([o('A',AT,dark),o('B',AT,held),o('C',AT,held),o('X',AT+60*M,held)],up).get('X').why,'SLOTS_FULL','when it was seen last is not when it ended');
});
test('the same orders with other money in them, and since when which method holds',async()=>{
 const w=world({coins:{AAAUSDT:bars(AT,[100,100,[100,100,97.5,98.2],...Array(400).fill([98.2,99.6,98,99.5])])}}),dir=tmp(),p=w.paper(dir);w.log.push(w.signal());await w.run(p,AT+5*M);
 const s=p.status(),v=s.views.restFlat;assert.deepEqual([v.of,v.signals,v.stats.trades,s.arms.rest.stats.trades],['rest',1,1,1]);assert.equal(p.state.orders[0].signal.score,90);near(v.stats.netKRW/s.arms.rest.stats.netKRW,16/20,1e-9);
 near(upShare(sig({score:76}),UP_VIEWS.restFlat.arm),16);near(upShare(sig({score:95}),UP_VIEWS.restFlat.arm),16);near(upShare(sig({d:-1,direction:'SHORT',score:76}),UP_VIEWS.restFlat.arm),8);near(upShare(sig({d:-1,direction:'SHORT',score:76}),rest),6);
 assert.deepEqual(s.methods,[{...UP_METHOD,since:p.state.startedAt}]);assert.match(uptrendPaperHTML(s),/2% 아래 지정가, 금액 고정/);
 // The ledger that runs since 2026-12-29 has no such list: its first part was made with the first methods. Its record goes on.
 const file=path.join(dir,UP_PAPER_FILE),old=JSON.parse(fs.readFileSync(file,'utf8'));delete old.methods;old.startedAt=AT-H;const lost=(id,r)=>({...structuredClone(old.orders[0]),id,arms:{up:{t:AT,price:100,r}}});old.orders.push(lost('l1',{status:'CLOSED',reason:'LOST',exitAt:AT+M,net:.01}),lost('l2',{status:'EXPIRED',unread:true,exitAt:AT}));fs.writeFileSync(file,JSON.stringify(old));const q=w.paper(dir);
 assert.deepEqual(q.state.orders.slice(1).map(o=>o.arms.up.r.status),['WAIT','WAIT'],'looked for again');await q.tick();assert.deepEqual(q.state.orders.slice(1).map(o=>[o.arms.up.r.status,o.arms.up.r.asOf]),[['OPEN',AT+4*M],['OPEN',AT+4*M]]);q.state.orders.length=1;assert.deepEqual(q.status().methods,[{candles:1,judgement:1,since:AT-H},{...UP_METHOD,since:w.now}]);assert.equal(q.state.orders.length,1);
 await q.tick();assert.equal(w.paper(dir).status().methods.length,2);
});
/** Fifty-nine closed trades of before, each with the same small gain. */
const before=(net=.0012,n=59)=>Array.from({length:n},(_,i)=>{const t=AT-(n+1-i)*8*H;return {id:'d'+i,signalAt:t,seenAt:t,decidedAt:t,signal:sig({symbol:'T'+i+'USDT',close:t}),arms:{up:{t,price:100,r:{...closed(0,net).r,t,entryAt:t,exitAt:t+H-1,addAt:null,fills:[[t,1/16]]}}}}});
test('CO\'s cases of 2026-12-30: a minute counts as looked at once its candle is in, not when the book has given a price',async()=>{
 const none=upTrade(up,{signal:sig(),t:AT,price:100,rows:[]});assert.deepEqual([none.status,none.asOf],['OPEN',AT]);assert.equal(upTrade(up,{signal:sig(),t:AT,price:100,rows:bars(AT,[100])}).asOf,AT+M);
 // P10: two trades begin together, one ends with a gain in its first minute, of the other no candle has come in yet. It ended with a loss in that same minute.
 for(const book of [true,false])for(const late of [true,false]){
  // Without a book the first part is bought a minute later.
  const lead=book?[]:[100],win=bars(AT,[...lead,[100,103,100,103],...Array(400).fill(103)]),stop=bars(AT,[...lead,[100,100,80,80],...Array(400).fill(80)]);
  const w=world({coins:{AAAUSDT:win,BBBUSDT:stop}}),dir=tmp(),p=w.paper(dir),wait=()=>new Promise(r=>setTimeout(r,2));if(!book)w.fail.depth='HTTP_500';w.log.push(w.signal(),w.signal('BBBUSDT'));p.state.orders.push(...before());
  const held=(s,i,l,to)=>i==='4h'||s==='BBBUSDT'?[]:win.filter(r=>r[0]<=Math.min(w.now,to)).map(r=>[...r,1,r[0]+M-1,1]);if(late)w.answer=held;
  await w.run(p,AT+(book?1:2)*M+20*S);await wait();if(late){assert.equal(p.state.review,null);assert.equal(w.said.length,0);assert.equal(p.status().arms.up.stats.trades,60)}
  w.answer=null;await w.run(p,AT+5*M);await wait();const v=w.paper(dir).status().review.result;assert.deepEqual([v.pass,v.why,v.trades,w.said.length],[false,'NO_GAIN',61,1],`${book} ${late}`);assert.equal(v.differs,undefined);
 }
});
test('CO\'s cases of 2026-12-30: the day\'s loss is looked at once a minute, whoever of those that ended in it is asked first',()=>{
 const o=(id,t,net,exitAt)=>({id,signal:sig({symbol:id}),r:{status:'CLOSED',t,entryAt:t,exitAt,net,addAt:null,fills:[[t,1/16]]}}),won=(krw,share)=>krw/(share*UP_RULES.krw/100);
 for(const [first,second] of [[-920_000,120_000],[120_000,-920_000]]){
  const two=[o('A',AT,0,AT+5*M-1),o('B',AT,0,AT+5*M-1)],share=[...upBook(two,up).values()].map(x=>x.share);two[0].r.net=won(first,share[0]);two[1].r.net=won(second,share[1]);
  assert.equal(upBook([...two,o('C',AT+6*M,0,AT+9*M)],up).get('C').why,null);
  // Each coin has its own loss all the same. A minute apart they are two, and the first one ends the day.
  assert.equal(upBook([...two,o(first<0?'A':'B',AT+6*M,0,AT+9*M)],up).get(first<0?'A':'B').why,'LOSS_COOLDOWN');
 }
 const a=o('A',AT,-.65,AT+5*M-1),b=o('B',AT,.08,AT+6*M-1);assert.equal(upBook([a,b,o('C',AT+7*M,0,AT+9*M)],up).get('C').why,'DAY_STOP');
});
test('CO\'s cases of 2026-12-30: a signal that is waiting for the book when the server stops is not lost',async()=>{
 const w=world({coins:{AAAUSDT:UPWARD}}),dir=tmp(),p=w.paper(dir);w.log.push(w.signal());let free;w.market.depth=()=>new Promise(ok=>{free=()=>ok({ok:true,mid:100,levels:{asks:[[100.1,1e6]],bids:[]}})});
 w.now=AT+8*S;const run=p.tick();await new Promise(r=>setTimeout(r,2));assert.equal(p.status().entry.signals,1);assert.doesNotMatch(uptrendPaperHTML(p.status()),/undefined|NaN/);
 const q=w.paper(dir),x=q.state.orders[0];assert.deepEqual([q.state.orders.length,x.bookFault,x.arms.up.price,x.arms.up.t,x.decidedAt],[1,'RESTART',null,AT+M,AT+8*S]);w.now=AT+5*M;await q.tick();near(q.status().arms.up.closed[0].entryPx,100.2*(1+UP_COSTS.entry/1e4),1e-9);
 free();await run;assert.deepEqual([p.state.orders.length,p.state.orders[0].arms.up.price],[1,100.1],'the one that was not stopped has it once, at the price of the book');
});
test('CO\'s cases of 2026-12-30: a shorter answer ends nothing, a trade is over with the venue\'s own funding, and too many requests stop all reading for a minute',async()=>{
 const flat=bars(AT,Array(600).fill([100,100.2,99.8,100])),make=()=>{const w=world({coins:{AAAUSDT:flat,BBBUSDT:flat}}),dir=tmp();w.log.push(w.signal());return {w,dir,p:w.paper(dir)}},one=p=>p.state.orders[0].arms.up.r;
 const a=make();await a.w.run(a.p,AT+26*M);const seen=one(a.p).asOf;a.w.answer=(s,i)=>i==='4h'?[]:UPWARD.slice(0,4).map(r=>[...r,1,r[0]+M-1,1]);await a.w.run(a.p,AT+28*M);assert.deepEqual([one(a.p).status,one(a.p).asOf,a.p.state.orders[0].fault],['OPEN',seen,'CANDLES_MISSING']);
 // The same end from an answer that reaches as far: the venue has corrected its candles, and it is noted.
 a.w.answer=(s,i)=>i==='4h'?[]:UPWARD.filter(r=>r[0]<=a.w.now).map(r=>[...r,1,r[0]+M-1,1]);await a.w.run(a.p,AT+30*M);assert.deepEqual([one(a.p).status,one(a.p).reason,one(a.p).revised],['CLOSED','TARGET',true]);
 const b=make();b.w.rate=.01;b.w.fail.funding='HTTP_500';await b.w.run(b.p,AT+6*H+5*M,30*S);assert.deepEqual([one(b.p).status,b.p.state.orders[0].fault,b.p.status().arms.up.stats.trades],['OPEN','FUNDING_MISSING',0]);delete b.w.fail.funding;await b.w.run(b.p,AT+6*H+20*M,30*S);assert.deepEqual([one(b.p).status,one(b.p).fundingGuess,b.p.state.orders[0].fault],['CLOSED',undefined,undefined]);near(one(b.p).funding,.01*10/16,1e-9);
 const c=make();c.w.fail.funding='HTTP_500';await c.w.run(c.p,AT+10*M);c.w.now=AT+6*D+20*M;await c.p.tick();assert.deepEqual([one(c.p).status,one(c.p).reason,one(c.p).fundingGuess],['CLOSED','TIME',true],'not to be had any more: the study\'s assumption, and it says so');
 for(const what of ['funding','AAAUSDT']){
  const d=make();d.w.log.push(d.w.signal('BBBUSDT'));await d.w.run(d.p,AT+10*M);d.w.fail[what]='HTTP_429';d.w.now=AT+6*H+5*M;const n=d.w.asked.length;d.p.state.btc=null;d.p.btcTriedAt=0;await d.p.tick();assert.deepEqual(d.w.asked.slice(n),['1m AAAUSDT'],what);
  delete d.w.fail[what];d.w.now+=M+S;await d.p.tick();assert.ok(d.w.asked.slice(n).includes('4h BTCUSDT'));assert.deepEqual(d.p.state.orders.map(o=>o.arms.up.r.status),['CLOSED','CLOSED']);
 }
});
test('what has been said stands; should the record say something else later, that is said too, once',async()=>{
 const win=bars(AT,[100,[100,103,100,103],...Array(500).fill(103)]),w=world({coins:{AAAUSDT:win,CCCUSDT:bars(AT,Array(500).fill([100,100.2,99.8,100]))}}),dir=tmp(),p=w.paper(dir),wait=()=>new Promise(r=>setTimeout(r,2));
 w.log.push(w.signal(),w.signal('CCCUSDT'));p.state.orders.push(...before());await w.run(p,AT+4*M);await wait();assert.deepEqual([p.state.review.pass,p.state.review.trades,w.said.length],[true,60,1]);
 // The venue corrects a candle of before: the trade that was open then had ended with a loss.
 const cut=bars(AT,[[100,100,80,80],...Array(500).fill(80)]);w.answer=(s,i,l,to)=>i==='4h'?[]:(s==='AAAUSDT'?win:cut).filter(r=>r[0]<=w.now).map(r=>[...r,1,r[0]+M-1,1]);
 w.fail.notify=true;await w.run(p,AT+6*M);await wait();const said=w.said.length;w.fail.notify=false;await w.run(p,AT+8*M);await wait();const v=p.status().review.result;
 assert.deepEqual([v.pass,v.trades,v.differs.pass,v.differs.why,v.differs.trades],[true,60,false,'NO_GAIN',60]);assert.ok(v.differs.toldAt);assert.ok(w.said.length>said);const n=w.said.length;assert.match(w.said.at(-1),/판정을 그대로 쓰지 마십시오[\s\S]*그때: 충족 · 60건[\s\S]*지금: 불합격 · 60건/);assert.doesNotMatch(w.said.at(-1),/undefined|NaN|null/);
 await w.run(w.paper(dir),AT+12*M);await wait();assert.equal(w.said.length,n);assert.match(uptrendPaperHTML(p.status()),/다시 계산하면/);
});
test('CO\'s cases of 2026-12-31: of two signals at once, the one that has its price keeps it when the server stops while the other one is asked for',async()=>{
 const w=world({coins:{AAAUSDT:bars(AT,Array(600).fill(100)),BBBUSDT:bars(AT,Array(600).fill(100))}}),dir=tmp(),p=w.paper(dir);w.log.push(w.signal(),w.signal('BBBUSDT'));
 const asked=[];let free;const depth=ask=>({ok:true,mid:100,levels:{asks:[[ask,1e6]],bids:[]}});w.market.depth=s=>{asked.push(s);return asked.length===1?Promise.resolve(depth(100.55)):new Promise(ok=>{free=()=>ok(depth(100.7))})};
 w.now=AT+8*S;const run=p.tick();await new Promise(r=>setTimeout(r,5));assert.equal(asked.length,2);const view=x=>Object.fromEntries(x.state.orders.map(o=>[o.signal.symbol,[o.arms.up.price,o.arms.up.t,o.bookFault??null,o.decidedAt]]));
 assert.deepEqual(view(w.paper(dir)),{[asked[0]]:[100.55,AT,null,AT+8*S],[asked[1]]:[null,AT+M,'RESTART',AT+8*S]});
 free();await run;assert.deepEqual(view(w.paper(dir)),{[asked[0]]:[100.55,AT,null,AT+8*S],[asked[1]]:[100.7,AT,null,AT+8*S]});
});
test('CO\'s cases of 2026-12-31: a judgement of an earlier way of counting is worked out by the present one too, with no trade left to be followed, and said once',async()=>{
 const wait=()=>new Promise(r=>setTimeout(r,3)),t=AT-30*8*H+M,gone={id:'gone',signalAt:t,seenAt:t,decidedAt:t,signal:sig({symbol:'GONEUSDT',close:t}),arms:{up:{t,price:100,r:{status:'UNKNOWN',was:'OPEN',reason:'UNKNOWN',exitAt:t+M,asOf:t+M,entryAt:t,addAt:null,fills:[[t,1/16]],lev:10}}}};
 const v2=[{candles:2,judgement:2,since:AT-60*D}],known=[...v2,{...UP_METHOD,since:AT-D}];
 // [the record, the methods noted in the file, what is found beside what was said]. The last but one: noted already, and the server stopped before it was worked out.
 for(const [orders,methods,why] of [[[...before(.0012,60),gone],v2,'UNSURE'],[before(.0012,60),v2,null],[[...before(.0012,60),gone],known,'UNSURE'],[before(.0012,59),v2,'EARLY']]){
  const w=world(),dir=tmp(),told={at:AT-H,pass:true,why:'ENOUGH',trades:60,netKRW:103_680,wins:60,winPct:100,finals:0,unknown:orders.length-60,toldAt:AT-H,beside:{}},early=why==='EARLY',n=why&&!early?1:0;
  atomicWriteStore(path.join(dir,UP_PAPER_FILE),{...w.paper(tmp()).state,startedAt:AT-60*D,orders,methods,review:told});
  // Three servers one after the other, some minutes each: what was said stands, and what is found beside it is said once.
  for(let i=0;i<3;i++){
   const p=w.paper(dir);await w.run(p,w.now+3*M,20*S);await wait();const v=w.paper(dir).status().review.result;
   assert.deepEqual([v.pass,v.why,v.trades,v.differs?.why??null,Boolean(v.differs?.toldAt),v.by===UP_METHOD.judgement,w.said.length],[true,'ENOUGH',60,n?why:null,Boolean(n),!early,n]);
  }
  if(n)assert.match(w.said[0],/판정을 그대로 쓰지 마십시오[\s\S]*그때: 충족 · 60건[\s\S]*지금: 판정 보류/);
  // Too early to say by the present way: held against it as soon as it can be.
  if(early){const p=w.paper(dir),u=AT-2*H;p.state.orders.push({...before(-.2,1)[0],id:'last',arms:{up:{t:u,price:100,r:{...closed(0,-.2).r,t:u,entryAt:u,exitAt:u+H-1,addAt:null,fills:[[u,1/16]]}}}});await w.run(p,w.now+2*M,20*S);await wait();assert.deepEqual([p.state.review.why,p.state.review.differs?.why,w.said.length],['ENOUGH','NO_GAIN',1])}
 }
});
test('the judgement is said once, and until it has gone out',async()=>{
 const w=world({coins:{AAAUSDT:UPWARD}}),p=w.paper(tmp()),wait=()=>new Promise(r=>setTimeout(r,5));w.log.push(w.signal());await w.run(p,AT+20*S);
 const done=(n,net,reason)=>Array.from({length:n},(_,i)=>({id:'d'+i,signalAt:AT-(100-i)*H,decidedAt:AT-(100-i)*H,signal:sig({symbol:'T'+i+'USDT',close:AT-(100-i)*H}),arms:{up:{t:AT-(100-i)*H,price:100,r:{...closed(i-100,net,reason).r,t:AT-(100-i)*H,addAt:null,fills:[[AT-(100-i)*H,1]]}}}}));
 p.state.orders.unshift(...done(59,.005));w.fail.notify=true;await w.run(p,AT+3*M);await wait();assert.equal(w.said.length,0);await w.run(p,AT+5*M);await wait();assert.ok(w.said.length>=1);assert.equal(p.state.review.toldAt,undefined);
 w.fail.notify=false;w.said.length=0;w.now+=M;await p.tick();await wait();assert.equal(w.said.length,1);assert.match(w.said[0],/상승장 단타 · 가상[\s\S]*실제 주문 아님[\s\S]*60건[\s\S]*지금 실계좌 규칙: 1건[\s\S]*1차 관찰 기준을 충족[\s\S]*실계좌에 넣을 근거는 되지 않습니다/);assert.doesNotMatch(w.said[0],/undefined|NaN|null/);w.now+=M;await p.tick();await wait();assert.equal(w.said.length,1);
 const f=world({coins:{AAAUSDT:UPWARD}}),q=f.paper(tmp());f.log.push(f.signal());await f.run(q,AT+20*S);q.state.orders.unshift(...done(2,-.6,'FINAL'));await f.run(q,AT+2*M);await wait();assert.equal(f.said.length,1);assert.match(f.said[0],/불합격: 큰 손절이 2번/);
});
test('through the real Gate.io client: the same trade, and only public reads are made',async()=>{
 const run=async real=>{
  const w=world({coins:{AAAUSDT:UPWARD}}),fake={...w.market},asked=[];w.log.push(w.signal());
  const fetcher=async(url,o)=>{
   const u=new URL(url),q=Object.fromEntries(u.searchParams),symbol=(q.contract??'').replace('_','');asked.push([o.method,u.pathname.split('/').at(-1),Object.keys(o.headers).join()].join(' '));let body;
   if(u.pathname.endsWith('/contracts'))body=[{name:'AAA_USDT',type:'direct',quanto_multiplier:'0.1',order_price_round:'0.001',mark_price_round:'0.001',order_size_min:1,order_size_max:1e6,order_price_deviate:'0.5',in_delisting:false,status:'trading',leverage_max:'50'}];
   else if(u.pathname.endsWith('/candlesticks'))body=(await fake.klines(symbol,q.interval,Number(q.limit))).map(r=>({t:r[0]/1000,o:String(r[1]),h:String(r[2]),l:String(r[3]),c:String(r[4]),v:10,sum:'1000'}));
   else if(u.pathname.endsWith('/funding_rate'))body=[];
   else if(u.pathname.endsWith('/order_book'))body={current:w.now/1000,bids:[{p:'99.9',s:1e6}],asks:[{p:'100.1',s:1e6}]};
   else body={server_time:w.now};
   return new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});
  };
  if(real)w.market=gateDeepMarket(new GateMarketData({fetcher,now:()=>w.now,minIntervalMs:0,bookCacheMs:0,sleep:async()=>{}}));
  const p=w.paper(tmp());await w.run(p,AT+5*M);return {x:p.status().arms.up.closed[0],asked};
 };
 const a=await run(true),b=await run(false);assert.ok(a.x.book);assert.deepEqual(a.x,b.x);assert.ok(a.asked.every(x=>/^GET (candlesticks|contracts|funding_rate|order_book|time) Accept$/.test(x)),a.asked.join('\n'));
});
test('the results upload takes what the ledger says: no name in it reads like a secret',async()=>{
 // reports_push.mjs refuses the whole report, every other ledger's part with it, for one key such as "signature".
 const w=world({coins:{AAAUSDT:UPWARD,BBBUSDT:UPWARD.map(r=>[r[0],100,100.2,99.8,100])}}),p=w.paper(tmp());w.log.push(w.signal(),w.signal('BBBUSDT'),w.signal('CCCUSDT',{trend4h:null}));await w.run(p,AT+5*M);
 const v=p.status();v.review.result={at:AT,pass:true,why:'ENOUGH',trades:60,netKRW:1,finals:0,winPct:95,closedAt:AT,beside:{},toldAt:AT};assert.ok(v.arms.up.closed.length&&v.arms.up.open.length&&v.arms.rest.waiting.length&&v.left.MISSING_TREND);
 const dir=tmp();fs.mkdirSync(path.join(dir,'.git'));await pushReport(dir,{gateUptrend:{ok:true,error:null,paper:v}},{git:async()=>''});assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'latest.json'),'utf8')).gateUptrend.paper.rulesId,upSignature);
});
test('there is no way from this ledger to an order',()=>{
 const read=f=>fs.readFileSync(new URL('../'+f,import.meta.url),'utf8'),own=read('gate_uptrend.mjs'),server=read('server.mjs'),i=server.indexOf('let gateUptrendPaper=null'),part=server.slice(i,server.indexOf('const gateUptrendSnapshot',i));
 assert.deepEqual([...own.matchAll(/^import .* from '([^']+)'/gm)].map(m=>m[1]).sort(),['./gate_deep.mjs','./gate_deep_paper.mjs','./gate_reversal_signals.mjs','./persistence.mjs','./research/gate_scalp/candidates.mjs','./research/gate_scalp/replay.mjs','./scalp_ladder.mjs','node:crypto','node:fs','node:path']);
 assert.doesNotMatch(own,/API_KEY|API_SECRET|placeOrder|createOrder|TradeClient|process\.env|fetch\(/);assert.ok(i>0&&part.length<2500);assert.match(part,/market:gateDeepMarket\(new GateMarketData\(/);assert.doesNotMatch(part,/gateLive|TradeClient|API_KEY|scalpGateExec\b/);
 assert.deepEqual([...new Set(server.match(/gateUptrendPaper\??\.\w+/g))].sort(),['gateUptrendPaper.tick','gateUptrendPaper?.status']);assert.equal(server.match(/\/api\/gate\/uptrend/g).length,1);assert.match(server,/pathname==='\/api\/gate\/uptrend'&&req\.method==='GET'/);
});
test('the page: what it says, and nothing from outside gets in as markup',async()=>{
 const clean=h=>{assert.doesNotMatch(h,/undefined|NaN|null|Infinity/);return h},w=world({coins:{AAAUSDT:UPWARD,BBBUSDT:UPWARD}}),p=w.paper(tmp());assert.match(uptrendPaperHTML(null),/준비되지/);assert.match(clean(uptrendPaperHTML(p.status())),/확인하는 중/);
 w.log.push(w.signal());await w.run(p,AT+M+6*S);let html=clean(uptrendPaperHTML(p.status()));assert.match(html,/상승<\/b>입니다. 새 신호가 나오면/);assert.match(html,/한 코인에 최대 144만 원/);assert.match(html,/AAA/);assert.match(html,/1번 삼/);assert.match(html,/끝난 거래 60건/);
 await w.run(p,AT+5*M);html=clean(uptrendPaperHTML(p.status()));assert.match(html,/익절/);assert.match(html,/평균 8\.0초/);assert.match(html,/지금 실계좌 규칙/);assert.match(html,/0\.10% 불리/);
 const v=p.status();v.review.result={pass:false,why:'FINALS',trades:9,netKRW:-1_500_000};v.arms.up.closed[0].symbol='<img src=x>USDT';v.arms.up.closed[0].reason='<b>';html=clean(uptrendPaperHTML(v));assert.match(html,/불합격<\/b> \(네 번 다 산 뒤의 손절이 두 번 나옴/);assert.match(html,/−150만 원/);assert.doesNotMatch(html,/<img/);
 const d=world({coins:{AAAUSDT:UPWARD},btc:'down'}),q=d.paper(tmp());await q.tick();assert.match(clean(uptrendPaperHTML(q.status())),/하락<\/b>입니다. 상승이 될 때까지 합계에 들어가는 거래가 없습니다/);
});
