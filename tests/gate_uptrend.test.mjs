// 상승장 단타 (gate_uptrend.mjs, and its page in public/gate_deep_ui.js): the same trades and the same places as the four-year study's own calculator and book, the first part at what
// the order book gives, only signals that were seen in time, the judgement written down beforehand, and that a restart, a late look or a fault anywhere changes
// nothing. Nothing here can place an order.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {MIN as M,BAR as B,replay} from '../research/gate_scalp/replay.mjs';
import {GateUptrendPaper,UP_ARMS,UP_COSTS,UP_DAY as D,UP_4H as H4,UP_HOUR as H,UP_PAPER_FILE,UP_REVIEW,UP_RULES,upAccepts,upBook,upRows,upShare,upSignature,upStats,upTrade,upVerdict} from '../gate_uptrend.mjs';
import {gateDeepMarket} from '../gate_deep_paper.mjs';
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
test('candles: a minute without a trade stands still, the newest one is waited for, what is not over yet does not count',()=>{
 const r=bars(AT,[100,101,102,103]);assert.equal(upRows(r,AT,AT+4*M-1).length,3);assert.equal(upRows(r,AT+M,AT+4*M)[0][0],AT+M);
 assert.deepEqual(upRows([r[0],r[3]],AT,AT+4*M).map(x=>x[4]),[100,100,100,103]);assert.deepEqual(upRows([r[2]],AT,AT+3*M).map(x=>[x[0],x[4]]),[[AT,102],[AT+M,102],[AT+2*M,102]]);
 assert.equal(upRows(r,AT,AT+8*M).length,4,'missing at the end: waited for');assert.equal(upRows(r,AT,AT+20*M).length,20,'gone quiet');assert.deepEqual(upRows([],AT,AT+D),[]);assert.deepEqual(upRows(null,AT,AT+D),[]);
 assert.equal(upRows([[AT,100,101,99,0],r[1]],AT,AT+2*M)[0][4],101,'a broken candle is no price');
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
const closed=(i,net,reason='TARGET')=>({id:'t'+i,signal:sig(),share:16,r:{status:'CLOSED',entryAt:AT+i*H,exitAt:AT+i*H+30*M,lowAt:AT+i*H+M,low:Math.min(0,net),net,reason,fullAt:reason==='FINAL'?AT+i*H:null,lev:10,fees:0,funding:0}});
test('the judgement is the one written down before the first trade, and stands',()=>{
 assert.deepEqual({...UP_REVIEW},{trades:60,maxFinals:1,stopFinals:2,stopKRW:1_000_000});const run=(n,net,more=[])=>upVerdict([...Array.from({length:n},(_,i)=>closed(i,net)),...more]);
 assert.equal(run(59,.005),null);assert.deepEqual([run(60,.005).pass,run(60,.005).trades],[true,60]);assert.equal(run(60,-.0001).why,'NO_GAIN');
 const one=closed(-5,-.6,'FINAL'),two=closed(-4,-.6,'FINAL');assert.equal(run(20,.005,[one]),null);assert.equal(run(80,.02,[one]).pass,true);assert.deepEqual([run(20,.005,[one,two]).why,run(20,.005,[one,two]).trades],['FINALS',2]);
 assert.equal(run(20,.005,[closed(-3,-.2,'STOP'),closed(-2,-.2,'STOP')]),null,'a stop before the fourth part counts by its loss alone');assert.equal(run(20,.005,[closed(-3,-.35,'STOP'),closed(-2,-.35,'STOP')]).why,'LOSS');
 assert.equal(run(60,.005,[closed(90,-.6,'FINAL'),closed(91,-.6,'FINAL')]).pass,true,'what comes later does not change it');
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
  klines:async(s,i,limit)=>{
   w.asked.push(i+' '+s);if(w.fail[s])throw Error(w.fail[s]);
   if(i==='4h')return line.map((p,k)=>{const t=at4(w.now)-(309-k)*H4;return [t,p,p,p,p,1,t+H4-1,1]});
   return coins[s].filter(r=>r[0]<=w.now).slice(-limit).map(r=>[...r,1,r[0]+M-1,1e5]);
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
 w.fail.AAAUSDT='CONTRACT_NOT_FOUND';w.now=AT+D+M;await p.tick();assert.equal(p.status().arms.up.closed.find(o=>o.symbol==='AAAUSDT').reason,'LOST');assert.equal(p.status().arms.up.open.length,0);
 const blocked=path.join(tmp(),'x');fs.writeFileSync(blocked,'a file');const q=world({coins:{AAAUSDT:UPWARD}}),r=q.paper(null);r.file=path.join(blocked,'no',UP_PAPER_FILE);q.log.push(q.signal());await q.run(r,AT+20*S);assert.ok(r.status().error);
 // A trade whose candles are slow does not keep the next signal waiting.
 const z=world({coins:{AAAUSDT:UPWARD}}),k=z.paper(tmp()),slow=z.market.klines;let free;z.market.klines=(s,i,l)=>i==='4h'?new Promise(ok=>{free=()=>ok(slow(s,i,l))}):slow(s,i,l);void k.tick();z.log.push(z.signal());z.now=AT+8*S;await k.running.enter;void k.tick();await k.running.enter;assert.equal(k.state.orders.length,1);free();
});
test('the judgement is said once, and until it has gone out',async()=>{
 const w=world({coins:{AAAUSDT:UPWARD}}),p=w.paper(tmp()),wait=()=>new Promise(r=>setTimeout(r,5));w.log.push(w.signal());await w.run(p,AT+20*S);
 const done=(n,net,reason)=>Array.from({length:n},(_,i)=>({id:'d'+i,signalAt:AT-(100-i)*H,decidedAt:AT-(100-i)*H,signal:sig({symbol:'T'+i+'USDT',close:AT-(100-i)*H}),arms:{up:{t:AT-(100-i)*H,price:100,r:{...closed(i-100,net,reason).r,t:AT-(100-i)*H,addAt:null,fills:[[AT-(100-i)*H,1]]}}}}));
 p.state.orders.unshift(...done(59,.005));w.fail.notify=true;await w.run(p,AT+3*M);await wait();assert.equal(w.said.length,0);await w.run(p,AT+5*M);await wait();assert.ok(w.said.length>=1);assert.equal(p.state.review.toldAt,undefined);
 w.fail.notify=false;w.said.length=0;w.now+=M;await p.tick();await wait();assert.equal(w.said.length,1);assert.match(w.said[0],/상승장 단타 · 가상[\s\S]*실제 주문 아님[\s\S]*60건[\s\S]*지금 실계좌 규칙: 1건[\s\S]*합격/);assert.doesNotMatch(w.said[0],/undefined|NaN|null/);w.now+=M;await p.tick();await wait();assert.equal(w.said.length,1);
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
