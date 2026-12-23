// The record of the seconds around a funding settlement (gate_settle_watch.mjs): which coins, what a line holds, a round from start to end with a
// socket that breaks once, no key and no order anywhere, and hours without such a coin or begun too late.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {settlePicks,settleRecord,takeCost,SettleWatch,SETTLE_WATCH} from '../gate_settle_watch.mjs';
const HOUR=3_600_000,AT=Date.UTC(2026,11,23,16),tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'swatch-'));
const raw=(name,o={})=>({name,quanto_multiplier:'10',funding_next_apply:AT/1000,funding_interval:28800,in_delisting:false,...o}),tick=(contract,rate,v=5e6)=>({contract,funding_rate:String(rate),volume_24h_quote:String(v)});

test('coins: settling at this hour, 0.3 % or more either way, traded enough, the farthest first',()=>{
 const names=['A','B','C','D','E','F','G','BTC'].map(x=>x+'_USDT'),raws=[raw('A_USDT'),raw('B_USDT',{funding_interval:3600}),raw('C_USDT',{funding_next_apply:AT/1000+3600}),raw('D_USDT',{in_delisting:true}),raw('E_USDT'),raw('F_USDT'),raw('BTC_USDT')];
 const tickers=[tick('A_USDT',-.0031),tick('B_USDT',-.02),tick('C_USDT',-.02),tick('D_USDT',-.02),tick('E_USDT',-.02,9e5),tick('F_USDT',.0045),tick('G_USDT',-.02),tick('BTC_USDT',-.02),tick('H_USDT',-.0029),{}];
 assert.deepEqual(settlePicks({tickers,raws,at:AT}).map(p=>[p.contract,p.rate,p.hours,p.mult]),[['B_USDT',-.02,1,10],['F_USDT',.0045,8,10],['A_USDT',-.0031,8,10]]);assert.equal(names.length,8);
 assert.equal(settlePicks({tickers,raws,at:AT,maxCoins:1}).length,1);
});
test('the cost of taking an amount from the book, in bp of the middle; a book that is too thin gives none',()=>{
 const book={mid:100,spreadBps:20,levels:{bids:[[99.9,1],[99,10]],asks:[[100.1,1]]}};// ten coins a contract: 999 USD at the best bid
 const c=takeCost(book,10,1500);assert.equal(c.spread,20);assert.ok(c.sell>10&&c.sell<60);assert.equal(c.buy,null);assert.equal(takeCost(book,10,500).buy,10);assert.equal(takeCost({},10),null);
});
test('a line: the last price before it, second by second, when each level was reached and how much was traded there',()=>{
 const t=(ms,p,q)=>[AT+ms,p,q,AT+ms+40],pick={contract:'A_USDT',rate:-.012,hours:8,volumeUSD:5e6,mult:10};
 const r=settleRecord({pick,at:AT,offsetMs:5,trades:[t(700,.97,-300),t(-30_000,1.01,2),t(-400,1,5),t(300,.985,-100),t(2500,.99,50),t(75_000,.995,10)],books:[[AT-900,.999,1000,1.001,2000],[AT+400,.98,10,.99,10]],depth:[[900,30,12,14]]});
 assert.deepEqual([r.ref,r.refAgeMs,r.spreadBp,r.lagMs,r.trades,r.rate],[1,400,20,45,6,-.012]);assert.deepEqual(r.top,[9990,20020]);assert.deepEqual(r.first,[300,-1500]);assert.deepEqual(r.low,[700,-3000]);assert.deepEqual(r.high,[2500,-1000]);
 assert.deepEqual(r.down,[[.0025,300,4390],[.005,300,4390],[.01,300,4390],[.015,300,3895],[.02,700,2910],[.03,700,2910]]);assert.deepEqual(r.up,[]);
 assert.equal(r.sec.length,70);assert.deepEqual(r.sec[9],[0,0,0,50,0,-100,100]);assert.deepEqual(r.sec[10],[-3000,-1500,-3000,0,3895,-2000,-1000]);assert.deepEqual(r.sec[11],[null,null,null,0,0,-2000,-1000]);assert.deepEqual(r.ten[1],[-500,-500,-500,100,0]);assert.equal(r.ten.length,24);
 const none=settleRecord({pick,at:AT,trades:[],books:[[AT-900,.999,1000,1.001,2000]]});assert.equal(none.ref,1);assert.equal(none.low,null);assert.equal(settleRecord({pick,at:AT,trades:[t(10,1,1)],books:[]}).ref,null,'nothing to measure from');
});
/** A clock that only sleeping moves, a market that has only public reads, a socket that is told what to say. */
const world=({at=AT-44_000,tickers=[tick('A_USDT',-.012),tick('B_USDT',.004)],breakAt=null}={})=>{
 const w={t:at,sent:[],opened:0,asked:[],socks:[]};
 w.now=()=>w.t;w.sleep=async ms=>{const end=w.t+ms;await null;for(const s of w.socks)s.play(w.t,end);w.t=Math.max(w.t,end);await null};
 w.market={clockOffsetMs:0,rawContracts:new Map(),loadContracts:async()=>{w.asked.push('contracts');w.market.rawContracts=new Map([['A',raw('A_USDT')],['B',raw('B_USDT')]])},tickers:async()=>tickers,
  depthBook:async s=>{w.asked.push('depth '+s);return {mid:1,spreadBps:10,sourceTime:w.t,levels:{bids:[[.999,1e6]],asks:[[1.001,1e6]]}}},fundingHistory:async()=>[{t:AT-8*HOUR,rate:-.001},{t:AT,rate:-.0119}],klines:async()=>Array.from({length:95},(_,i)=>[AT-64*60_000+i*60_000,'1','1.1','.9','1.05','5'])};
 w.WS=class extends EventTarget{
  constructor(url){super();w.opened++;this.url=url;this.done=new Set();w.socks.push(this);queueMicrotask(()=>this.dispatchEvent(new Event('open')))}
  send(x){w.sent.push(JSON.parse(x))}
  close(){this.gone=true}
  say(channel,result){this.dispatchEvent(Object.assign(new Event('message'),{data:JSON.stringify({channel,event:'update',result})}))}
  play(a,b){
   if(this.gone)return;const at_=(ms,f)=>{const t=AT+ms;if(t>a&&t<=b&&!this.done.has(ms)){this.done.add(ms);f(t)}};
   at_(-20_000,t=>this.say('futures.trades',[{contract:'A_USDT',price:'2',size:3,create_time_ms:t}]));
   at_(-7000,()=>{this.say('futures.book_ticker',{t:AT-7000,s:'A_USDT',b:'1.999',B:50,a:'2.001',A:60});this.dispatchEvent(Object.assign(new Event('message'),{data:'{'}))});
   if(breakAt!==null&&w.opened===1)at_(breakAt,()=>{this.gone=true;this.dispatchEvent(new Event('close'))});
   at_(14_000,t=>this.say('futures.trades',[{contract:'A_USDT',price:'1.95',size:-40,create_time_ms:AT+13_500},{contract:'A_USDT',price:'.5',size:-9,create_time_ms:t,is_internal:true},{contract:'Z_USDT',price:'1',size:1,create_time_ms:t}]));
  }
 };
 return w;
};
const read=(dir,file)=>fs.readFileSync(path.join(dir,'settle-watch',file),'utf8').trim().split('\n').map(x=>JSON.parse(x));
test('a round: both coins, what the socket said, the depth, then the applied rate and the minutes; only public reads',async()=>{
 const dir=tmp(),w=world();let told=0;const s=new SettleWatch({directory:dir,market:w.market,WebSocketImpl:w.WS,now:w.now,sleep:w.sleep,onRound:()=>told++});
 const round=s.tick();assert.ok(round);assert.equal(s.tick(),null,'one at a time');assert.deepEqual(s.files(),{});await round;
 assert.deepEqual([w.opened,told,s.status().errors],[1,1,0]);assert.deepEqual(w.sent.map(x=>x.channel+' '+x.event),['futures.trades subscribe','futures.book_ticker subscribe','futures.book_ticker unsubscribe']);assert.deepEqual(w.sent[0].payload,['A_USDT','B_USDT']);
 const rows=read(dir,'2026-12-24/01.jsonl');assert.equal(rows.length,4);const [a,b,after]=rows;
 assert.deepEqual([a.contract,a.ref,a.rate,a.trades],['A_USDT',2,-.012,2]);assert.deepEqual(a.low,[13_500,-2500]);assert.equal(a.depth.length,5);assert.equal(b.contract,'B_USDT');assert.equal(b.ref,null);
 assert.deepEqual([after.kind,after.contract,after.applied,after.m1.length,after.m1[0][0],after.m1.at(-1)[0]],['after','A_USDT',-.0119,90,-60,29]);
 assert.deepEqual(Object.keys(s.files()),['scalp-gate/settle-watch/2026-12-24/01.jsonl']);w.t+=3*24*HOUR;assert.deepEqual(s.files(),{});
 assert.equal(s.status().coins,2);assert.equal(s.status().lines,4);
});
test('a line that breaks is opened again; an hour without such a coin opens none; too late is not begun',async()=>{
 const w=world({breakAt:2000}),s=new SettleWatch({directory:tmp(),market:w.market,WebSocketImpl:w.WS,now:w.now,sleep:w.sleep});await s.tick();assert.equal(w.opened,2);assert.equal(s.status().lines,4);
 const q=world({tickers:[tick('A_USDT',-.001)]}),r=new SettleWatch({directory:tmp(),market:q.market,WebSocketImpl:q.WS,now:q.now,sleep:q.sleep});await r.tick();assert.equal(q.opened,0);assert.deepEqual(r.status().lastRound,{at:AT,coins:0});assert.equal(r.tick(),null,'once an hour');
 for(const left of [5000,60_000])assert.equal(new SettleWatch({directory:tmp(),market:q.market,WebSocketImpl:q.WS,now:()=>AT-left}).tick(),null);
 const off=new SettleWatch({directory:tmp(),market:q.market,WebSocketImpl:null,now:()=>AT-30_000});assert.equal(off.enabled,false);assert.equal(off.tick(),null);
 const bad=world(),z=new SettleWatch({directory:tmp(),market:{...bad.market,tickers:async()=>{throw Object.assign(Error('x'),{code:'HTTP_502'})}},WebSocketImpl:bad.WS,now:bad.now,sleep:bad.sleep});await z.tick();assert.equal(z.status().lastError.message,'HTTP_502');assert.equal(SETTLE_WATCH.minRate,.003);
});
test('it has no way to an account or an order',()=>{
 const code=fs.readFileSync(new URL('../gate_settle_watch.mjs',import.meta.url),'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm,'');assert.ok(!/apiKey|SIGN|signature|\/orders|placeOrder|process\.env/.test(code));
});
