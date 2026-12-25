// The real account's scalp closes what is its own, all of it, and nothing that somebody holds by hand in the same coin (2026-12-25, found with tests/gate_scalp_fuzz.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {account} from './helpers/gate_scalp_account.mjs';
const LAST=.0441,FLAT=.048,market=W=>W.orders.filter(o=>o.price==='0'&&/e\d+$/.test(o.text)),clean=W=>{assert.deepEqual(W.problems,[]);assert.equal(W.own,0);assert.equal(W.ex.store.open.length,0);assert.deepEqual([W.resting.length,W.stops.length,W.ex.store.pendingCancels.length],[0,0,0])};
const each=(name,fn)=>{for(const hedge of [true,false])for(const direction of ['LONG','SHORT'])test(`${name} (${hedge?'hedge':'one-way'}, ${direction})`,()=>fn({hedge,direction},direction==='LONG'?p=>p:p=>+(.048*2-p).toFixed(5)))};

each('a close that fills in part only is followed by the next until nothing of its own is left',async(o,at)=>{
 for(const parts of [[600],[1],[999],[300,300,300],[0,0]])for(const hand of [0,250]){
  const W=account(o);await W.go(2);if(hand){W.byHand(hand);await W.go(1)}let n=0;W.fills=()=>parts[n++];
  await W.go(20,at(LAST));clean(W);assert.equal(W.hand,hand);assert.equal(W.closed[0].closeReason,'EMERGENCY_ROE_STOP');assert.equal(market(W).length,parts.length+1);
 }
});
each('its stop on the exchange goes off beside a part by hand: that part is not taken for its own',async(o,at)=>{
 for(const hand of [1,106,1000,5000]){
  const W=account(o);await W.go(2);W.byHand(hand);await W.go(2);const line=Number(W.stops[0].trigger.price);
  await W.go(20,at(+(at(line)*.999).toFixed(5)));clean(W);assert.equal(W.hand,hand);assert.equal(W.closed[0].closeReason,'STOP');assert.equal(market(W).length,0);
 }
});
each('the same with the exchange silent about that stop for minutes: nothing is closed on a guess',async(o,at)=>{
 const W=account(o);await W.go(2);W.byHand(400);await W.go(2);const line=Number(W.stops[0].trigger.price);W.hook=n=>n==='trigger'?'before':null;
 await W.go(40,at(+(at(line)*.999).toFixed(5)));assert.equal(W.hand,400);assert.equal(W.ex.store.open.length,1);W.hook=null;await W.go(3);clean(W);assert.equal(W.hand,400);
});
each('a stop that was laid without an answer is its own: one of them stands, none is left behind',async(o,at)=>{
 const W=account(o);let n=0;W.hook=name=>name==='placeTrigger'&&!n++?'after':null;await W.go(4);assert.equal(W.stops.length,1);assert.equal(W.ex.store.open[0].hardStopOrderId,'tr:'+W.stops[0].id);
 await W.go(4,at(LAST));clean(W);
 // The trade is over before it was seen among the open orders: found by its price and its size, and cancelled.
 const V=account(o);V.hook=name=>name==='placeTrigger'?'after':name==='list'?'before':null;await V.step();V.p.openedAt-=7*3600_000;await V.go(14);assert.equal(V.ex.store.open.length,0);assert.ok(V.stops.length>0);V.byHand(700);V.hook=null;await V.go(30);clean(V);assert.equal(V.hand,700);
});
each('a stop that was laid without an answer goes off before it was ever seen, beside a part by hand: found among those that are over',async(o,at)=>{
 for(const sells of [null,300])for(const silent of [0,4]){
  // In the routine check. Those that are over cannot be read for a while: nothing is decided on a guess.
  const W=account(o);W.byHand(500);W.hook=name=>name==='placeTrigger'?'after':null;await W.step();assert.equal(W.stops.length,1);const line=Number(W.stops[0].trigger.price);W.stopSells=sells;W.pass(at(+(at(line)*.999).toFixed(5)));W.stopSells=null;W.hook=name=>name==='finished'?'before':null;
  await W.go(silent,at(.0470));W.hook=null;await W.go(3,at(.0470));
  if(sells){assert.deepEqual([W.L.size,W.p.manualQty,W.stops.length],[700,500,1]);await W.go(6,at(LAST))}else assert.equal(W.closed[0].closeReason,'STOP');clean(W);assert.equal(W.hand,500);
  // In its close, turned away until then: the price is far from that stop again when the next one goes out.
  const V=account(o);await V.go(2);V.byHand(500);await V.go(2);V.hook=name=>name==='place'?'HTTP_403':name==='placeTrigger'?'after':null;await V.step(at(+(at(line)*1.004).toFixed(5)));assert.ok(V.p.marketExit&&V.stops.length===1&&!V.p.hardStopOrderId);
  V.stopSells=sells;V.pass(at(+(at(line)*.999).toFixed(5)));V.stopSells=null;V.hook=null;await V.go(12,at(.0455));clean(V);assert.equal(V.hand,500);
 }
});
each('a stop whose answer never came and that never arrived holds a close beside a part by hand up for seconds, not for minutes',async(o,at)=>{
 const W=account(o);await W.go(2);W.byHand(500);await W.go(2);const line=Number(W.stops[0].trigger.price);let n=0;W.hook=name=>name==='place'&&!n++?'HTTP_403':name==='placeTrigger'?'before':null;await W.step(at(+(at(line)*1.004).toFixed(5)));assert.ok(W.p.lostStops?.length===1&&W.stops.length===0);
 const from=W.t;W.hook=null;while(W.own&&W.t-from<200_000)await W.step();assert.ok(W.t-from<=20_000,String(W.t-from));await W.go(26);clean(W);assert.equal(W.hand,500);
});
each('the part by hand changes while the close is under way: only its own is closed, all of it',async(o,at)=>{
 for(const change of [500,-300,-800,5000])for(const trouble of ['HTTP_429','before','part']){
  const W=account(o);await W.go(2);W.byHand(800);await W.go(2);let n=0;if(trouble==='part')W.fills=()=>n++?null:400;else W.hook=name=>name==='place'&&n++<2?trouble:null;
  await W.step(at(LAST));W.byHand(change);await W.go(40);clean(W);assert.equal(W.hand,800+change,`${change} ${trouble}`);
 }
});
each('an add whose resting order could not be taken back and fills bit by bit: all of it its own, closed with the rest',async(o,at)=>{
 const W=account(o),rest=()=>W.resting.find(x=>/L2n1/.test(x.text));await W.go(2);
 // The PostOnly order of the add rests, and neither its cancel nor any question about it is answered for a while. It fills meanwhile, not at once.
 W.hook=(name,q)=>/^(cancel|order)$/.test(name)&&rest()&&[rest().id,rest().text].includes(String(q))?'before':null;await W.step(at(.0463));assert.ok(W.L.pending&&rest());W.sip=150;
 for(let i=0;i<3;i++)await W.step(at(.04625));assert.equal(W.own,1450);assert.ok(rest());W.hook=null;W.sip=null;await W.go(4,at(.0463));
 assert.equal(rest(),undefined);assert.equal(W.L.pending,undefined);assert.deepEqual([W.L.size,W.L.filled,W.p.manualQty||0,W.stops.length],[W.own,2,0,1]);assert.equal(Math.abs(W.stops[0].initial.size),W.own);
 await W.go(20,at(.0405));clean(W);
});
each('a close without an answer: found among the trades of the account when the exchange does not know the order any more, never sent twice',async(o,at)=>{
 for(const hand of [0,300]){
  const W=account(o);await W.go(2);if(hand){W.byHand(hand);await W.go(1)}let n=0;W.hook=name=>name==='place'&&!n++?'after':name==='order'?'before':null;await W.step(at(LAST));assert.equal(W.own,0);
  await W.go(20);assert.equal(W.ex.store.open.length,1);W.hook=null;await W.go(4);clean(W);assert.equal(W.hand,hand);assert.equal(market(W).length,1);assert.equal(W.closed[0].exitFills.reduce((t,f)=>t+f.qty,0),1000);
 }
});
each('a close that never arrived: sent again after half a minute, also when the part by hand has changed since',async(o,at)=>{
 const W=account(o);await W.go(2);W.byHand(300);await W.go(1);let n=0;W.hook=name=>name==='place'&&!n++?'before':null;await W.step(at(LAST));const sent=W.t;W.byHand(900);await W.go(5);assert.equal(W.own,1000);await W.go(3);assert.equal(W.own,0);assert.ok(W.t-sent<=45_000);await W.go(3);clean(W);assert.equal(W.hand,1200);
});
each('a stop that may go off while a close is awaited comes down when a part by hand is there',async(o,at)=>{
 const W=account(o);await W.go(2);const line=Number(W.stops[0].trigger.price);let n=0;
 // 400 are closed, the next close never arrives, and nobody says so. Its stop is for a thousand.
 W.fills=()=>400;W.hook=name=>name==='place'&&n++?'before':null;await W.step(at(LAST));assert.deepEqual([W.own,W.stops.length],[600,1]);W.byHand(500);W.hook=null;W.fills=null;await W.go(2);assert.equal(W.own,600,'waited for');
 W.pass(at(+(at(line)*.999).toFixed(5)));W.mark=at(LAST);await W.go(10);clean(W);assert.equal(W.hand,500);
});
each('errors now and then do not keep the trailing exit waiting: seconds, also after many of them',async(o,at)=>{
 const W=account(o);await W.go(2);await W.step(Number(W.resting[0].price));await W.go(2);assert.ok(W.L.runner);
 // Six checks in which nothing could be read, minutes apart. The last one just before the price comes back.
 for(let i=0;i<6;i++){W.hook=name=>name==='positions'?'before':null;await W.step();W.hook=null;if(i<5)await W.go(20)}
 const from=W.t;await W.step(at(.0482));while(W.ex.store.open.length&&W.t-from<60_000)await W.step();assert.ok(W.t-from<=10_000,String(W.t-from));await W.go(2);clean(W);
});
each('the position read as it was before a close or an add, for a moment: nothing of it is taken for a part by hand',async(o,at)=>{
 const told=W=>W.events.filter(e=>e.type==='MANUAL_FIRST').length;
 // From the first order on the position is read as it was before it, for ms.
 const behind=async(W,ms)=>{const client=W.ex.client,read=client.positions.bind(client),old=await read();let until=null;W.hook=name=>{if(name==='place'&&until===null)until=W.t+ms;return null};client.positions=async s=>until!==null&&W.t<until?structuredClone(old):read(s)};
 // After its close.
 {const W=account(o);await W.go(2);await behind(W,2000);await W.go(4,at(LAST));clean(W);assert.equal(told(W),0);assert.equal(W.closed[0].manualSeen,undefined);assert.equal(market(W).length,1)}
 // After an add, and the last line right after it.
 for(const next of [.0466,.0405]){
  const W=account(o);await W.go(2);await behind(W,9000);await W.step(at(.0463));assert.equal(W.L.filled,2);assert.equal(W.L.size,W.own);
  await W.go(1,at(next));await W.go(5,at(next));assert.equal(told(W),0);if(next<.045)clean(W);else{assert.deepEqual([W.L.size,W.p.size,W.stops.length],[W.own,W.own,1]);await W.go(12,at(.0405));clean(W)}
 }
 // One read of too little while its closes are turned away: with the same average as before nobody has closed anything and opened it again.
 {const W=account(o),wrong=n=>{W.own=n;W.byHand(0)};await W.go(2);W.hook=name=>name==='place'?'HTTP_429':null;await W.step(at(LAST));wrong(400);await W.step();wrong(1000);W.hook=null;await W.go(20);clean(W);assert.equal(told(W),0)}
});
each('an add of which nothing can be read for a quarter of an hour, somebody buys by hand meanwhile at the same price: its own answers tell the two apart, nothing is guessed before',async(o,at)=>{
 for(const who of ['its own','by hand','both']){
  const W=account(o);await W.go(2);
  W.hook=(name,q)=>/^(order|trades)$/.test(name)||name==='cancel'&&/L2n/.test(String(q))?'before':name==='place'&&/L2n1/.test(q.text)?(who==='by hand'?'before':'after'):null;
  await W.step(at(.0463));assert.ok(W.L.pending);if(who!=='by hand')await W.go(1,at(.04625));W.mark=at(.0463);if(who!=='its own')W.byHand(300);const own=W.own,hand=W.hand;assert.equal(own>1000,who!=='by hand');
  await W.go(180,at(.0466));assert.ok(W.L.pending);assert.deepEqual([W.L.size,W.p.manualQty||0,W.stops.length],[1000,0,1]);W.hook=null;await W.go(3,at(.0466));
  assert.deepEqual([W.L.pending,W.L.size,W.p.manualQty||0,W.own,W.hand],[undefined,own,hand,own,hand],who);assert.deepEqual(W.stops.map(t=>Math.abs(t.initial.size)),[own]);await W.go(16,at(.0434));clean(W);assert.equal(W.hand,hand);
 }
 // The last line meanwhile: closed, both parts of its own, nothing of his.
 for(const hand of [300,800])for(const deaf of [false,true]){
  const W=account(o);await W.go(2);W.deaf=deaf;W.hook=(name,q)=>/^(order|trades)$/.test(name)||name==='cancel'&&/L2n/.test(String(q))?'before':name==='place'&&/L2n1/.test(q.text)?'after':null;await W.step(at(.0463));await W.go(1,at(.04625));W.byHand(hand);assert.ok(W.own>1000);
  await W.go(140,at(.0466));await W.go(6,at(.0436));assert.deepEqual(W.problems,[]);W.hook=null;await W.go(20,at(.0436));clean(W);assert.equal(W.hand,hand);
 }
});
each('an add that could not be read, a part by hand and its stop going off meanwhile, and which order that became is never told: his part is left alone',async(o,at)=>{
 for(const hand of [300,800])for(const exit of [false,true]){
  const W=account(o);await W.go(2);const line=Number(W.stops[0].trigger.price);W.nameless=true;W.hook=(name,q)=>/^(order|trades)$/.test(name)||name==='cancel'&&/L2n/.test(String(q))?'before':name==='place'&&/L2n1/.test(q.text)?'after':null;
  await W.step(at(.0463));await W.go(1,at(.04625));const bought=W.own-1000;assert.ok(bought>0);W.mark=at(.0463);W.byHand(hand);await W.go(4,at(.0463));W.pass(at(+(at(line)*.999).toFixed(5)));assert.deepEqual([W.own,W.hand],[bought,hand]);
  // The price stays there, so that all is to be closed; or it is back at once.
  const back=at(exit?.0437:.0466);W.mark=back;await W.go(3,back);W.hook=null;await W.go(30,back);assert.deepEqual(W.problems,[]);assert.equal(W.hand,hand);if(!exit)assert.deepEqual([W.L.size,W.p.manualQty],[bought,hand]);
  await W.go(30,at(.0420));clean(W);assert.equal(W.hand,hand);
 }
});
each('everything of its own is gone, and then the add under way fills: that is closed as well',async(o,at)=>{
 const W=account(o),rest=()=>W.resting.find(x=>/L2n1/.test(x.text));await W.go(2);W.hook=(name,q)=>/^(cancel|order)$/.test(name)&&rest()&&[rest().id,rest().text].includes(String(q))?'before':null;await W.step(at(.0463));assert.ok(W.L.pending&&rest());
 W.sip=0;await W.go(3,at(.0438));assert.equal(W.own,0);W.sip=300;await W.step(at(.0438));assert.equal(W.own,300);W.sip=0;await W.go(2);W.hook=null;
 // It has a stop of its own size again, and nothing more is bought after that.
 await W.go(8);assert.deepEqual([W.own,W.L.size,W.L.state,W.p.manualQty||0],[300,300,'STOPPED',0]);assert.deepEqual(W.stops.map(t=>Math.abs(t.initial.size)),[300]);await W.go(8,at(.0400));clean(W);
});
each('everything of its own is gone in the middle of its close, and then the add under way fills: that is closed as well',async(o,at)=>{
 for(const trouble of ['HTTP_429','before']){
  const W=account(o),rest=()=>W.resting.find(x=>/L2n1/.test(x.text));await W.go(2);W.hook=(name,q)=>name==='place'&&W.p.marketExit?trouble:/^(cancel|order)$/.test(name)&&rest()&&[rest().id,rest().text].includes(String(q))?'before':null;W.deaf=true;
  await W.step(at(.0463));assert.ok(W.L.pending&&rest());W.sip=0;await W.go(2,at(.0441));assert.ok(W.p.marketExit);W.deaf=false;W.pass(at(.0438));assert.equal(W.own,0);await W.go(1,at(.0441));W.sip=300;await W.step(at(.0441));assert.equal(W.own,300);W.sip=0;W.hook=null;await W.go(20);clean(W);
 }
});
each('its stop goes off and somebody opens just as much there between two checks: none of that is the scalp\'s',async(o,at)=>{
 const W=account(o);await W.go(2);const line=Number(W.stops[0].trigger.price);W.pass(at(+(at(line)*.999).toFixed(5)));W.byHand(1000);await W.go(3,at(.0470));clean(W);assert.equal(W.hand,1000);assert.equal(W.closed[0].closeReason,'STOP');
});
each('a part is closed, the next close is turned away: its stop is for what is left, not for more',async(o,at)=>{
 const W=account(o);await W.go(2);W.byHand(500);await W.go(2);const line=Number(W.stops[0].trigger.price);let n=0;W.fills=()=>400;W.hook=name=>name==='place'&&n++?'HTTP_403':null;W.p.openedAt-=7*3600_000;await W.go(16,at(.0476));assert.equal(W.own,600);
 W.pass(at(+(at(line)*.999).toFixed(5)));W.mark=at(.0476);W.hook=null;W.fills=null;await W.go(16);clean(W);assert.equal(W.hand,500);
});
each('closed by hand and opened anew by hand while nothing can be read of an add that never arrived: none of that is the scalp\'s, and its stop is gone',async(o,at)=>{
 const W=account(o);await W.go(2);const line=Number(W.stops[0].trigger.price);W.hook=(name,q)=>/^(order|trades)$/.test(name)||name==='place'&&/L2n1/.test(q.text)?'before':null;await W.step(at(.0463));assert.ok(W.L.pending);W.byHand(-Infinity);await W.go(3,at(.0463));assert.ok(W.L.pending);assert.equal(W.stops.length,0);
 // His own is opened, and goes as far against him as the scalp's last line would be.
 W.byHand(700);await W.go(3,at(.0463));W.pass(at(+(at(line)*.999).toFixed(5)));await W.go(4,at(.0420));assert.equal(W.hand,700);W.hook=null;await W.go(40,at(.0420));clean(W);assert.equal(W.hand,700);assert.equal(W.closed[0].closeReason,'EXTERNAL');
 // The add did arrive and fills after that: only that is the scalp's.
 const V=account(o),rest=()=>V.resting.find(x=>/L2n1/.test(x.text));await V.go(2);V.hook=(name,q)=>/^(cancel|order)$/.test(name)&&rest()&&[rest().id,rest().text].includes(String(q))?'before':null;await V.step(at(.0463));assert.ok(V.L.pending&&rest());V.sip=0;V.byHand(-Infinity);await V.go(3,at(.0463));assert.equal(V.stops.length,0);
 V.sip=300;await V.step(at(.0462));assert.equal(V.own,300);V.sip=0;V.byHand(700);await V.go(2,at(.0462));V.hook=null;await V.go(8,at(.0464));assert.deepEqual([V.own,V.L.size,V.hand,V.p.manualQty],[300,300,700,700]);assert.deepEqual(V.stops.map(t=>Math.abs(t.initial.size)),[300]);await V.go(12,at(.0415));clean(V);assert.equal(V.hand,700);
});
each('an add was bought without an answer, all of it is closed by hand, he opens a new one, and then the answer comes: what the add had bought is gone, his is left alone',async(o,at)=>{
 for(const exit of [false,true])for(const again of [400,3000]){
  const W=account(o);await W.go(2);W.hook=(name,q)=>/^(order|trades)$/.test(name)||name==='cancel'&&/L2n/.test(String(q))?'before':name==='place'?(/L2n1/.test(q.text)?'after':exit?'HTTP_429':null):null;await W.step(at(.0463));await W.go(1,at(.04625));assert.ok(W.own>1000&&W.L.pending);
  if(exit){W.deaf=true;await W.go(8,at(.0436));assert.ok(W.p.marketExit);W.deaf=false}else await W.go(2,at(.0460));
  W.byHand(-Infinity);await W.go(3,at(.0470));W.byHand(again);await W.go(3,at(.0470));W.hook=null;await W.go(40,at(.0470));assert.equal(W.hand,again);clean(W);await W.go(20,at(.0478));await W.go(20,at(.0420));assert.equal(W.hand,again);clean(W);
 }
});
each('closed by hand and opened anew by hand: none of that is the scalp\'s',async(o,at)=>{
 for(const size of [1000,400,5000]){
  const W=account(o);await W.go(2);W.byHand(-Infinity);await W.step(at(.0479));W.byHand(size);await W.go(3,at(.0478));assert.equal(W.ex.store.open.length,0);clean(W);
  await W.go(30,at(.0485));await W.go(30,at(LAST));assert.equal(W.hand,size);clean(W);
  // In the middle of its close.
  const V=account(o);await V.go(2);V.hook=name=>name==='place'?'HTTP_429':null;await V.step(at(LAST));V.byHand(-Infinity);await V.step();V.byHand(size);V.hook=null;await V.go(20,at(.0440));clean(V);assert.equal(V.hand,size);
 }
});
each('everything of its own is closed, and then nothing can be read for minutes: its stop is gone by then, a new one opened by hand is left alone',async(o,at)=>{
 for(const hand of [0,300]){
  const W=account(o);await W.go(2);if(hand){W.byHand(hand);await W.go(2)}const line=Number(W.stops[0].trigger.price);let sent=false;W.hook=name=>{if(name==='place')sent=true;return sent&&name==='positions'?'before':null};await W.step(at(LAST));assert.equal(W.own,0);assert.equal(W.stops.length,0);
  W.hook=()=>'before';await W.go(4);W.byHand(700);W.pass(at(+(at(line)*.99).toFixed(5)));W.mark=at(LAST);await W.go(4);assert.equal(W.hand,hand+700);W.hook=null;await W.go(4);clean(W);assert.equal(W.hand,hand+700);
 }
});
each('one read that wrongly shows nothing there ends nothing',async(o,at)=>{
 for(const during of [false,true])for(const hand of [0,500]){
  const W=account(o);await W.go(2);if(during){W.hook=name=>name==='place'?'HTTP_429':null;await W.step(at(LAST))}
  // Somebody has added to it since: another average, known by now.
  if(hand){W.byHand(hand);await W.go(2)}W.hook=null;
  const read=W.ex.client.positions.bind(W.ex.client);W.ex.client.positions=async()=>[];await W.step();W.ex.client.positions=read;assert.equal(W.ex.store.open.length,1);
  await W.go(20,at(LAST));clean(W);assert.equal(W.closed[0].closeReason,'EMERGENCY_ROE_STOP');assert.equal(W.hand,hand);
 }
});
each('its stop goes off and finds nobody, or not enough, to sell to: what is left is still its own, and has a stop again',async(o,at)=>{
 for(const hand of [0,500])for(const sells of [0,300]){
  const W=account(o);await W.go(2);if(hand){W.byHand(hand);await W.go(2)}const line=Number(W.stops[0].trigger.price);W.stopSells=sells;W.ex.config.hardStopRoePct=30; // a stop before the last line
  W.p.hardStopVerifiedAt=0;await W.go(2);const near=Number(W.stops[0].trigger.price);assert.notEqual(near,line);await W.step(at(+(at(near)*.9995).toFixed(5)));W.stopSells=0;await W.go(1);W.mark=at(.0476);await W.go(16);if(hand)W.byHand(-100);await W.go(4);
  assert.equal(W.ex.store.open.length,1);assert.deepEqual([W.own,W.L.size],[1000-sells,1000-sells]);assert.deepEqual(W.stops.map(t=>Math.abs(t.initial.size)),[1000-sells]);assert.equal(W.hand,Math.max(0,hand-100));assert.deepEqual(W.problems,[]);
 }
});
each('which order its stop became is never told: a minute later what is missing in the position tells it',async(o,at)=>{
 for(const sells of [null,0]){
  const W=account(o);await W.go(2);W.byHand(500);await W.go(2);W.nameless=true;W.stopSells=sells;const line=Number(W.stops[0].trigger.price);W.hook=n=>n==='place'?'HTTP_429':null;await W.step(at(+(at(line)*.999).toFixed(5)));W.mark=at(.0470);W.hook=null;
  await W.go(5);if(sells===null)assert.equal(W.ex.store.open.length,1);await W.go(16);assert.equal(W.hand,500);assert.deepEqual(W.problems,[]);if(sells===null)clean(W);else{assert.equal(W.L.size,W.own);if(W.own)assert.equal(W.stops.length,1)}
 }
});
each('the same where it went off between two checks and sold nothing: a part closed by hand later is not taken for what it sold',async(o,at)=>{
 const W=account(o);await W.go(2);W.byHand(500);await W.go(2);const line=Number(W.stops[0].trigger.price);W.nameless=true;W.stopSells=0;W.pass(at(+(at(line)*.999).toFixed(5)));W.stopSells=null;await W.go(20,at(.0470));W.byHand(-200);await W.go(20);
 assert.deepEqual([W.own,W.L.size,W.hand,W.p.manualQty],[1000,1000,300,300]);assert.deepEqual(W.stops.map(t=>Math.abs(t.initial.size)),[1000]);await W.go(12,at(LAST));clean(W);assert.equal(W.hand,300);
});
each('its stop goes off just after the position was read, and which order it became is never told: what is there after that tells it',async(o,at)=>{
 for(const sells of [null,300,0]){
  const W=account(o);await W.go(2);W.byHand(500);await W.go(2);const line=Number(W.stops[0].trigger.price);W.nameless=true;W.stopSells=sells;let n=0;
  // Between the read of the position and the look at its stops in the same check.
  W.hook=name=>{if(name==='list'&&!n++){W.pass(at(+(at(line)*.999).toFixed(5)));W.mark=at(.0470);assert.equal(W.own,sells===null?0:1000-sells)}return null};W.p.hardStopVerifiedAt=0;await W.go(1,at(.0470));assert.ok(n);
  // Not known for a minute: none is laid on a guess beside the part by hand.
  await W.go(6);assert.deepEqual([W.ex.store.open.length,W.stops.length],[1,0]);await W.go(14);
  if(sells===null){clean(W);assert.equal(W.closed[0].closeReason,'STOP')}else assert.deepEqual([W.own,W.L.size,...W.stops.map(t=>Math.abs(t.initial.size))],[1000-sells,1000-sells,1000-sells]);
  assert.equal(W.hand,500);await W.go(12,at(LAST));clean(W);assert.equal(W.hand,500);
 }
});
each('its close is turned away after its stop was taken down for it: the stop is there again until the next one',async(o,at)=>{
 const W=account(o);await W.go(2);W.byHand(500);await W.go(2);const line=Number(W.stops[0].trigger.price);W.hook=name=>name==='place'?'HTTP_403':null;
 // Within one percent of its stop: that is taken down before each close.
 const near=at(+(at(line)*1.004).toFixed(5));for(let i=0;i<16;i++){await W.step(near);assert.ok(market(W).length===0&&W.p.marketExit);assert.deepEqual(W.stops.map(t=>[Number(t.trigger.price),Math.abs(t.initial.size)]),[[line,1000]],String(i))}
 // It stands during a pause: taken down only when the next close goes out (after 3, 6, 12, 24, 48 seconds).
 assert.ok(W.triggers.length<=8,String(W.triggers.length));
 // It goes off there: only its own is closed.
 await W.go(4,at(+(at(line)*.999).toFixed(5)));clean(W);assert.equal(W.hand,500);
});
each('a part is closed, the next close is turned away, and then somebody opens one by hand: its stop is for just what is left by the next check',async(o,at)=>{
 for(const far of [false,true]){
  const W=account(o);await W.go(2);const line=Number(W.stops[0].trigger.price),there=at(far?.0476:+(at(line)*1.004).toFixed(5)),past=at(+(at(line)*.999).toFixed(5));let n=0;W.fills=()=>400;W.hook=name=>name==='place'&&n++?'HTTP_403':null;if(far)W.p.openedAt-=7*3600_000;await W.go(far?14:5,there);assert.equal(W.own,600);
  W.byHand(500);await W.go(1,there);assert.deepEqual(W.stops.map(t=>[Number(t.trigger.price),Math.abs(t.initial.size)]),[[line,600]]);W.pass(past);W.mark=there;assert.deepEqual([W.own,W.hand],[0,500]);W.hook=null;W.fills=null;await W.go(16);clean(W);assert.equal(W.hand,500);
 }
});
each('a close that was carried out without an answer, and nobody says so: its stop is not there beside the part by hand',async(o,at)=>{
 // Neither the order nor the trades can be read; or there are too many trades since to be sure of it.
 for(const many of [false,true]){
  const W=account(o);await W.go(2);W.byHand(500);await W.go(2);const line=Number(W.stops[0].trigger.price),near=at(+(at(line)*1.004).toFixed(5));W.hook=name=>name==='place'?'after':name===(many?'none':'trades')||many&&name==='order'?'before':null;await W.step(near);assert.equal(W.own,0);
  if(many){W.t+=61_000;for(let i=0;i<600;i++)W.trades.unshift({contract:'CLO_USDT',size:1,price:'1',text:'web',order_id:'1',create_time:W.t/1000});W.hook=null}
  for(let i=0;i<30;i++){await W.step(near);assert.equal(W.stops.length,0,String(i))}W.pass(at(+(at(line)*.999).toFixed(5)));W.mark=near;if(many)W.trades.splice(0,600);W.hook=null;await W.go(20);assert.equal(W.hand,500);assert.equal(market(W).length,1);assert.deepEqual(W.problems,[]);if(!many)clean(W);
 }
});
each('its close and its stop are both turned away: the stop is tried again once a minute, not at every check',async(o,at)=>{
 const W=account(o);await W.go(2);W.byHand(500);await W.go(2);const line=Number(W.stops[0].trigger.price);let n=0;W.hook=name=>name==='placeTrigger'&&n++>=0||name==='place'?'HTTP_403':null;await W.go(25,at(+(at(line)*1.004).toFixed(5)));
 assert.ok(n>=2&&n<=3,String(n));assert.equal(W.own,1000);W.hook=null;await W.go(14);clean(W);assert.equal(W.hand,500);
});
each('a part by hand comes to it during a pause, and its stop for more than what is left cannot be taken down: no other one is laid beside it',async(o,at)=>{
 const W=account(o);await W.go(2);const line=Number(W.stops[0].trigger.price);let n=0;W.fills=()=>400;W.hook=name=>name==='place'&&n++?'HTTP_403':null;W.p.openedAt-=7*3600_000;await W.go(12,at(.0476));assert.deepEqual([W.own,W.stops.length],[600,1]);
 W.byHand(500);W.hook=name=>name==='place'?'HTTP_403':name==='cancelTrigger'?'before':null;for(let i=0;i<4;i++){await W.go(1,at(.0476));assert.deepEqual(W.stops.map(t=>Math.abs(t.initial.size)),[1000])}W.hook=name=>name==='place'?'HTTP_403':null;
 await W.go(1,at(+(at(line)*1.004).toFixed(5)));assert.deepEqual(W.stops.map(t=>Math.abs(t.initial.size)),[600]);W.pass(at(+(at(line)*.999).toFixed(5)));W.mark=at(.0476);W.hook=null;W.fills=null;await W.go(16);clean(W);assert.equal(W.hand,500);
});
each('its stop during a pause is for more than what is left, and another one is not accepted: it does not stand when the price comes near',async(o,at)=>{
 const W=account(o);await W.go(2);const line=Number(W.stops[0].trigger.price);let n=0;W.fills=()=>400;W.hook=name=>name==='place'&&n++?'HTTP_403':null;W.p.openedAt-=7*3600_000;await W.go(12,at(.0476));assert.equal(W.own,600);
 W.byHand(500);W.hook=name=>/^place/.test(name)?'HTTP_403':null;await W.go(1,at(.0476));assert.equal(W.stops.length,0);
 await W.go(1,at(+(at(line)*1.004).toFixed(5)));assert.equal(W.stops.length,0);W.pass(at(+(at(line)*.999).toFixed(5)));W.mark=at(.0476);assert.equal(W.own,600);W.hook=null;W.fills=null;await W.go(20);clean(W);assert.equal(W.hand,500);
});
each('its stop has to be another one while the old one cannot be taken down, beside a part by hand: never two of them',async(o,at)=>{
 for(const fail of ['before','HTTP_429','after']){
  // Its take-profit sells a part and the stop moves up to breakeven for what is left.
  const W=account(o);await W.go(2);W.byHand(500);await W.go(2);W.hook=name=>name==='cancelTrigger'?fail:null;await W.step(Number(W.resting[0].price));assert.equal(W.own,800);
  for(let i=0;i<5;i++){await W.step(at(.0487));assert.equal(W.stops.length,1,String(i))}
  W.hook=null;await W.go(3,at(.0487));assert.deepEqual(W.stops.map(t=>[Math.abs(t.initial.size),at(Number(t.trigger.price))>.0479]),[[800,true]]);assert.equal(W.L.size,800);await W.go(4,at(.0470));clean(W);assert.equal(W.hand,500);
 }
});
each('nothing can be read, but its orders are taken down by the answers to their cancels: its close goes out at once beside a part by hand',async(o,at)=>{
 for(const first of [null,'before']){
  const W=account(o);await W.go(2);W.byHand(500);await W.go(2);let n=0;W.hook=name=>/^(order|trigger|trades|finished)$/.test(name)?'before':name==='cancel'&&!n++?first:null;await W.step(at(LAST));assert.deepEqual([W.own,W.hand],[0,500]);
  W.hook=null;await W.go(3);clean(W);assert.equal(W.hand,500);assert.equal(market(W).length,1);
 }
});
each('neither its closes nor the cancels of its stop get through, beside a part by hand: one stop at most, for just its own, whatever the distance',async(o,at)=>{
 for(const fail of ['before','HTTP_429'])for(const fills of [null,300])for(const price of [.0443,.0444,.0476]){
  const W=account(o);await W.go(2);W.byHand(500);await W.go(2);const line=Number(W.stops[0].trigger.price);let n=0,c=0;W.fills=()=>n===1?fills:null;W.hook=name=>name==='place'?n++&&n<8?'HTTP_429':null:name==='cancelTrigger'&&c++<20?fail:null;if(price===.0476)W.p.openedAt-=7*3600_000;
  for(let i=0;i<8;i++){await W.step(at(price));assert.ok(W.stops.length<=1);if(W.stops.length)assert.equal(Math.abs(W.stops[0].initial.size),W.own)}
  W.pass(at(+(at(line)*.999).toFixed(5)));W.mark=at(price);assert.equal(W.hand,500);W.hook=null;W.fills=null;await W.go(16);clean(W);assert.equal(W.hand,500);
 }
});
each('its close is turned away and the price is past its stop: that is not laid in vain, but once the price is back',async(o,at)=>{
 const W=account(o);await W.go(2);W.byHand(500);await W.go(2);const line=Number(W.stops[0].trigger.price);W.deaf=true;W.hook=name=>name==='place'?'HTTP_403':null;for(let i=0;i<8;i++){await W.step(at(+(at(line)*.999).toFixed(5)));assert.equal(W.stops.length,0)}
 assert.equal(W.events.filter(e=>e.type==='STOP_FAILED').length,0);W.deaf=false;await W.go(14,at(+(at(line)*1.004).toFixed(5)));assert.deepEqual(W.stops.map(t=>Math.abs(t.initial.size)),[1000]);W.hook=null;await W.go(14);clean(W);assert.equal(W.hand,500);
});
each('its close is turned away for an hour: told after half an hour, then every ten minutes, and closed at the first chance',async(o,at)=>{
 const W=account(o);await W.go(2);W.hook=name=>name==='place'?'HTTP_403':null;await W.go(12*62,at(LAST));const told=W.events.filter(e=>e.type==='UNRESOLVED_STUCK');assert.ok(told.length===3||told.length===4,String(told.length));
 assert.equal(W.own,1000);assert.equal(W.stops.length,1);W.hook=null;await W.go(13);clean(W);
});
each('an order of its own close to the price that cannot be taken back: no close on top of it beside a part by hand',async(o,at)=>{
 // Its stop, the last line reached just above it.
 {const W=account(o);await W.go(2);W.byHand(500);await W.go(2);const line=Number(W.stops[0].trigger.price);W.hook=name=>name==='cancelTrigger'?'before':null;await W.go(8,at(+(at(line)*1.004).toFixed(5)));assert.equal(market(W).length,0);assert.equal(W.own,1000);
  await W.go(2,at(+(at(line)*.999).toFixed(5)));W.hook=null;await W.go(4);clean(W);assert.equal(W.hand,500)}
 // Its take-profit, the time up just below it.
 {const W=account(o);await W.go(2);W.byHand(500);await W.go(2);const tp=Number(W.resting[0].price),low=at(+(at(tp)*.996).toFixed(5));W.hook=name=>name==='cancel'?'before':null;W.p.openedAt-=7*3600_000;await W.go(20,low);assert.equal(market(W).length,0);assert.equal(W.own,1000);
  W.sip=50;await W.go(2,tp);W.hook=null;W.sip=null;await W.go(6,low);clean(W);assert.equal(W.hand,500)}
});
each('its stop went off during a close and does not answer, the price is far from it again: not guessed whose is left',async(o,at)=>{
 for(const hand of [500,0]){
  const W=account(o);await W.go(2);if(hand){W.byHand(hand);await W.go(2)}const line=Number(W.stops[0].trigger.price);W.deaf=true;W.hook=name=>name==='place'?'HTTP_403':name==='trigger'||name==='cancelTrigger'?'before':null;await W.go(2,at(LAST));
  // Between two checks: it goes off, somebody opens one there, the price is back.
  W.deaf=false;W.pass(at(+(at(line)*.999).toFixed(5)));if(!hand)W.byHand(400);W.hook=name=>name==='trigger'||name==='cancelTrigger'?'before':null;
  await W.go(20,at(.0455));assert.equal(W.hand,hand||400);assert.equal(W.ex.store.open.length,1);W.hook=null;await W.go(5);clean(W);assert.equal(W.hand,hand||400);
 }
});
each('its stop cannot be taken down at the end for too many requests: tried again within seconds, not a minute later',async(o,at)=>{
 const W=account(o);await W.go(2);let n=0;W.hook=name=>name==='cancelTrigger'&&n++<3?'HTTP_429':null;await W.go(2,at(LAST));assert.deepEqual([W.own,W.stops.length],[0,1]);const from=W.t;while(W.stops.length&&W.t-from<90_000)await W.step();assert.ok(W.t-from<=30_000,String(W.t-from));await W.go(2);clean(W);
});
test('the server is stopped before the answer to a stop or a close that was carried out: neither is sent again by the next one',async()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'scalp-exit-')),pause=()=>new Promise(r=>setTimeout(r,30));
 try{
  const W=account({directory});let n=0;W.hook=name=>name==='placeTrigger'&&!n++?'hang':null;void W.step();await pause();assert.equal(W.stops.length,1);W.start();W.hook=null;await W.go(5);assert.equal(W.stops.length,1,'one stop');assert.equal(W.ex.store.open[0].lostStops,undefined);
  W.byHand(300);await W.go(2);n=0;W.hook=name=>name==='place'&&!n++?'hang':null;void W.step(LAST);await pause();assert.equal(W.own,0);W.start();W.hook=null;await W.go(6);clean(W);assert.equal(W.hand,300);assert.equal(market(W).length,1);
 }finally{fs.rmSync(directory,{recursive:true,force:true})}
});
test('the server starts anew in the middle of a close: it goes on from its file',async()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'scalp-exit-'));
 try{for(const trouble of ['HTTP_429','before','after','part']){
  fs.rmSync(directory,{recursive:true,force:true});fs.mkdirSync(directory);const W=account({directory});await W.go(2);W.byHand(70);await W.go(1);let n=0;if(trouble==='part')W.fills=()=>n++?null:10;else W.hook=name=>name==='place'&&!n++?trouble:null;
  await W.step(LAST);W.start();await W.go(20);clean(W);assert.equal(W.hand,70,trouble);assert.equal(W.closed[0].closeReason,'EMERGENCY_ROE_STOP');
 }}finally{fs.rmSync(directory,{recursive:true,force:true})}
});
each('several of its stops on the exchange: the one for just its own size stays, whatever the order they are listed in',async(o,at)=>{
 for(const flip of [false,true]){
  const W=account(o);await W.go(2);const own=W.stops[0];
  // Two of before at the same price, for more, whose cancel failed.
  for(const n of [4000,1500]){const more=structuredClone(own);more.id=9000+n;more.initial.size=Math.sign(own.initial.size)*n;W.triggers[flip?'push':'unshift'](more);W.p.stopIds.push('tr:'+more.id)}
  if(o.hedge)W.p.hardStopOrderId=W.p.stopOrderId=null; // which one is the last is not known either
  W.p.hardStopVerifiedAt=0;await W.go(2);assert.deepEqual(W.stops.map(t=>Math.abs(t.initial.size)),[1000]);W.byHand(600);await W.go(2);
  await W.go(6,at(+(at(Number(own.trigger.price))*.999).toFixed(5)));clean(W);assert.equal(W.hand,600);
 }
});
