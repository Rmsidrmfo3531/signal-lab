import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {GateTickerStream,gateContractOf,summaryMarks,gateTickerStreamEnabled} from '../gate_ticker_stream.mjs';
import {gatePositionRows,gateSummaryFigures,gateTickerMarks} from '../gate_position_actions.mjs';

class FakeWS{
 static all=[];
 constructor(url){this.url=url;this.sent=[];this.l={};this.closed=false;FakeWS.all.push(this)}
 addEventListener(k,f){(this.l[k]??=[]).push(f)}
 emit(k,e={}){for(const f of this.l[k]||[])f(e)}
 send(t){this.sent.push(JSON.parse(t))}
 close(){this.closed=true}
}
const clock=()=>{
 let t=1_800_000_000_000;const timers=[];
 return {now:()=>t,setTimer:(fn,ms)=>{const x={fn,at:t+ms};timers.push(x);return x},clearTimer:x=>{const i=timers.indexOf(x);if(i>=0)timers.splice(i,1)},
  advance(ms){const end=t+ms;for(;;){timers.sort((a,b)=>a.at-b.at);const x=timers[0];if(!x||x.at>end)break;timers.shift();t=x.at;x.fn()}t=end}};
};
const push=(ws,rows)=>ws.emit('message',{data:JSON.stringify({time:1,channel:'futures.tickers',event:'update',result:rows})});

test('gateContractOf reads every symbol form; GATE_TICKER_STREAM=off turns the socket off',()=>{
 assert.equal(gateContractOf('BTC-USDT'),'BTC_USDT');assert.equal(gateContractOf('RITUALUSDT'),'RITUAL_USDT');assert.equal(gateContractOf('ETH_USDT'),'ETH_USDT');
 assert.equal(gateContractOf('bad sym'),null);assert.equal(gateContractOf(''),null);
 assert.equal(gateTickerStreamEnabled({GATE_TICKER_STREAM:'off'}),false);assert.equal(gateTickerStreamEnabled({}),true);
 const s=new GateTickerStream({enabled:false,WebSocketImpl:FakeWS});s.setContracts(['BTC-USDT']);
 assert.equal(s.state,'OFF');assert.equal(s.ws,null);
});

test('Gate ticker stream: subscribes the held contracts, keeps their live mark, follows the set as positions change',()=>{
 FakeWS.all=[];const c=clock();
 const s=new GateTickerStream({WebSocketImpl:FakeWS,now:c.now,setTimer:c.setTimer,clearTimer:c.clearTimer});
 s.setContracts(['BTC-USDT','RITUAL-USDT']);
 const ws=FakeWS.all[0];assert.equal(ws.url,'wss://fx-ws.gateio.ws/v4/ws/usdt');
 ws.emit('open');
 assert.deepEqual(ws.sent[0],{time:Math.floor(c.now()/1000),channel:'futures.tickers',event:'subscribe',payload:['BTC_USDT','RITUAL_USDT']});
 push(ws,[{contract:'RITUAL_USDT',last:'0.0526',mark_price:'0.05262'},{contract:'XRP_USDT',mark_price:'2'}]);
 assert.deepEqual([...s.freshMarks()].map(([k,v])=>[k,v.mark]),[['RITUAL-USDT',0.05262]]);
 // a single-object result (older push form) is read too
 ws.emit('message',{data:JSON.stringify({channel:'futures.tickers',event:'update',result:{contract:'BTC_USDT',mark_price:'47725.9'}})});
 assert.equal(s.freshMarks().get('BTC-USDT').mark,47725.9);
 // RITUAL closed, ETH opened: one unsubscribe, one subscribe, RITUAL's mark gone
 s.setContracts(['BTC-USDT','ETH-USDT']);
 assert.deepEqual(ws.sent.slice(1).map(m=>[m.event,m.payload]),[['unsubscribe',['RITUAL_USDT']],['subscribe',['ETH_USDT']]]);
 assert.equal(s.freshMarks().has('RITUAL-USDT'),false);
 // nothing changed: nothing sent
 s.setContracts(['ETH_USDT','BTCUSDT']);assert.equal(ws.sent.length,3);
 // a mark older than freshMs is not live
 c.advance(16000);assert.equal(s.freshMarks().size,0);
 // application ping every 15 s
 assert.ok(ws.sent.some(m=>m.channel==='futures.ping'));
 // no position left: the socket closes
 s.setContracts([]);assert.equal(ws.closed,true);assert.equal(s.state,'IDLE');
 s.stop();
});

test('Gate ticker stream: a dropped or quiet line reconnects with backoff and resubscribes; its old marks are not used meanwhile',()=>{
 FakeWS.all=[];const c=clock();
 const s=new GateTickerStream({WebSocketImpl:FakeWS,now:c.now,setTimer:c.setTimer,clearTimer:c.clearTimer});
 s.setContracts(['BTC-USDT']);
 const a=FakeWS.all[0];a.emit('open');push(a,[{contract:'BTC_USDT',mark_price:'100'}]);
 assert.equal(s.freshMarks().size,1);
 a.emit('close',{code:1006});
 assert.equal(s.state,'RECONNECTING');assert.equal(s.freshMarks().size,0);
 c.advance(1000);
 const b=FakeWS.all[1];assert.ok(b);b.emit('open');
 assert.deepEqual(b.sent[0].payload,['BTC_USDT']);assert.equal(s.c.reconnects,1);
 // quiet for longer than idleMs (pings get no answer): the watchdog drops it and opens a new one
 c.advance(50000);
 assert.equal(b.closed,true);assert.match(s.lastError,/^IDLE_/);
 c.advance(2000);assert.ok(FakeWS.all.length>=3);
 // failed opens back off: 1 s, 2 s, 4 s ... never a tight loop
 const n=FakeWS.all.length;FakeWS.all.at(-1).emit('close',{});c.advance(500);assert.equal(FakeWS.all.length,n);
 s.stop();
});

test('summaryMarks: the live mark replaces the REST one only when it came in after the REST read',()=>{
 const rest=new Map([['BTC-USDT',47700],['RITUAL-USDT',0.0524]]);
 const stream={freshMarks:()=>new Map([['BTC-USDT',{mark:47725.9,at:1000}],['RITUAL-USDT',{mark:0.0526,at:3500}],['ETH-USDT',{mark:3000,at:900}]])};
 const {marks,live}=summaryMarks(rest,3000,stream);
 assert.equal(marks.get('RITUAL-USDT'),0.0526);   // pushed after the REST read
 assert.equal(marks.get('BTC-USDT'),47700);       // the REST read is newer
 assert.equal(marks.get('ETH-USDT'),3000);        // no REST mark at all
 assert.equal(live,2);
 assert.equal(summaryMarks(rest,3000,null).marks.get('BTC-USDT'),47700);
 assert.equal(summaryMarks(new Map(),0,stream).live,3);
});

test('Gate position summary at the send: RITUAL long worked out on the mark at :00, not on the one read 3 s before',()=>{
 const [p]=gatePositionRows([{symbol:'RITUAL-USDT',positionSide:'LONG',positionAmt:'22880',avgPrice:'0.0528503',markPrice:'0.05241',unrealizedProfit:'-10.02',margin:'0',gateInitialMargin:'604.6',leverage:2}]);
 const rest=gateTickerMarks([{contract:'RITUAL_USDT',mark_price:'0.05241'}]);
 const stream={freshMarks:()=>new Map([['RITUAL-USDT',{mark:0.0526,at:2}]])};
 const [s]=gateSummaryFigures([p],summaryMarks(rest,1,stream).marks);
 assert.equal(s.mark,0.0526);
 assert.ok(Math.abs(s.unrealized-22880*(0.0526-0.0528503))<1e-6);
});

test('server: the Gate summary works out its figures at the send, from live marks, and reports the stream',()=>{
 const src=readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(src,/gateTickerStream\?\.setContracts\(rows\.map/);
 assert.match(src,/send:async\(value,\{at,source\}\)=>\{[\s\S]{0,200}const positions=gateSummaryAt\(value,\{at,source\}\)/);
 assert.match(src,/report\.gateTickerStream=\{\.\.\.gateTickerStream\.status\(\),lastSummary:gateSummaryLast\}/);
});

test('a push with one of the two prices keeps the other only while that one is fresh itself: an old traded price never goes on under a new time (audit 2026-12-25)',()=>{
 let now=1_000_000;const ticks=[],s=new GateTickerStream({WebSocketImpl:FakeWS,now:()=>now,onTick:t=>ticks.push(t),setTimer:()=>0,clearTimer:()=>{}});s.setContracts(['XRP_USDT']);
 const push=r=>s.handleMessage(JSON.stringify({channel:'futures.tickers',event:'update',result:[{contract:'XRP_USDT',...r}]})),of=()=>{const {mark,last,at,markAt,lastAt}=s.marks.get('XRP_USDT');return [mark,last,at-1_000_000,markAt-1_000_000,lastAt-1_000_000]};
 push({mark_price:'2',last:'2.01'});assert.deepEqual(of(),[2,2.01,0,0,0]);
 now+=15_000;push({mark_price:'2.1'});assert.deepEqual(of(),[2.1,2.01,15_000,15_000,0]);
 now+=1;push({mark_price:'2.2'});assert.deepEqual(of(),[2.2,null,15_001,15_001,0]);assert.deepEqual([ticks.at(-1).mark,ticks.at(-1).last],[2.2,null]);
 push({last:'2.3'});assert.deepEqual(of(),[2.2,2.3,15_001,15_001,15_001]);now+=20_000;push({last:'2.4'});assert.deepEqual(of().slice(0,2),[null,2.4]);
});
