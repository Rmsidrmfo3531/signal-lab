// 처진 알트 숏, everything at once and in any order: a fake Gate.io that keeps apart whose every contract is (the runner's or one
// by hand). Calls fail before they were carried out, after it, or arrive long after they were given up (orders up to three minutes, but
// Gate turns away one that is past its time limit); positions, lists, stops and trades are read as they were a few seconds ago; an
// order is known by its text for a minute only, the order a stop became has no number for a while or never; the clocks differ, now and
// then by so much that Gate takes every time limit for over; one kind of read may fail for minutes on end; fills are partial, stops go off, there are trades and orders by hand in the
// same coins, some right after a stop went off there, updates, and the process is killed in the middle of a call, before or after it was
// carried out, with its file as it was at that moment, and may stay away for minutes. Whatever happens the runner never closes more than its own, opens nothing once it is off, while an
// update installs or where somebody else has something, leaves nothing behind when it is told to close everything, and its books
// agree with the money. A third of the seeds runs with the BTC side it had until 2026-12-28, a third without, and a third loses it at the
// first restart, as with the update that took it out: from then on BTC is never bought. A failing seed is repeated with WEAK_FUZZ_SEED=<seed>; WEAK_FUZZ_RUNS=<n> tries more of them, from WEAK_FUZZ_FROM on.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {GateWeakLive,WEAK_LIVE_FILE} from '../gate_weak_live.mjs';
const BAR=14_400_000,DAY=86_400_000,T0=Date.UTC(2026,11,10),BTC='BTC_USDT';
async function run(seed,{hours=60,trouble=.06,hands=.02,crash=.004}={}){
 let x=seed>>>0;const rnd=()=>{x=(x+0x6D2B79F5)|0;let t=Math.imul(x^x>>>15,1|x);t=t+Math.imul(t^t>>>7,61|t)^t;return ((t^t>>>14)>>>0)/4294967296},pick=a=>a[Math.floor(rnd()*a.length)];
 const names=Array.from({length:115},(_,i)=>'C'+String(i).padStart(3,'0')),clock={now:T0-60_000},dir=fs.mkdtempSync(path.join(os.tmpdir(),'fz-')),file=path.join(dir,WEAK_LIVE_FILE);
 const drift=new Map(names.map((n,i)=>[n,i*.1])),mark=new Map(names.map((n,i)=>[n+'_USDT',100-i*.1]).concat([[BTC,50000]]));
 const own=new Map(),hand=new Map(),since=new Map(),cool=new Map(),past=new Map(),orders=new Map(),trig=new Map(),tape=[],late=[],theirs=new Map();
 const life=pick([0,0,4,12])*3600; // how long a stop stands that was sent without a time of its own (seconds, 0 = for good)
 const apart=seed%11===5,skew=apart?16_000+rnd()*8000:(rnd()-.5)*6000,untimed=new Set(),soon=[],venueTime=()=>(clock.now+skew)/1000; // Gate's clock is not quite ours
 const side=[true,false,'drop'][seed%3],withBtc=()=>side==='drop'?alive===0:side;
 let r,lag=0,stirred=-Infinity,id=1,calm=true,dead=0,epoch=0,alive=0,off=false,problems=[],cash=0,byHand=0,blur=0,expired=0,surge=null,frozen=null,updating=0;
 const http=(code,m)=>Object.assign(Error(m),{code}),K=(c,s)=>c+'|'+s,get=(m,k)=>m.get(k)??0,total=k=>get(own,k)+get(hand,k);
 const wrong=t=>problems.push(new Date(clock.now).toISOString().slice(5,19)+' '+t);
 // Every change is kept for a while: some reads show what was there a few seconds ago.
 const put=(m,k,n)=>{m.set(k,n);const h=past.get(k)??[[0,0]];h.push([clock.now,total(k)]);if(h.length>60)h.splice(0,20);past.set(k,h);if(m===hand){if(n>0){if(!since.has(k))since.set(k,clock.now)}else since.delete(k)}};
 const seenAt=(k,t)=>{const h=past.get(k);if(!h)return 0;for(let i=h.length-1;i>=0;i--)if(h[i][0]<=t)return h[i][1];return h[0][1]};
 const ago=(p,ms)=>!calm&&rnd()<p?clock.now-rnd()*ms:clock.now;
 // A call fails before it got there, is turned away (429), is carried out and its answer lost, or arrives long after it was given up.
 const down={name:null,until:0};
 const api=(fn,{mutates=false,far=24_000,name=null}={})=>async(...a)=>{
  if(!calm&&name&&down.name===name&&clock.now<down.until)throw http('HTTP_502','down');
  const r=calm?0:rnd();
  if(r>0&&r<trouble*.4)throw http(pick(['NETWORK_UNREACHABLE','HTTP_502','HTTP_503']),'before');
  if(r>=trouble*.4&&r<trouble*.6)throw http('HTTP_429','TOO_MANY_REQUESTS');
  if(mutates&&r>=trouble*.6&&r<trouble*.7){late.push({at:clock.now+1000+rnd()*(rnd()<.5?24_000:far),go:()=>fn(...a)});throw http('NETWORK_UNREACHABLE','on its way')}
  const out=await fn(...a);
  if(mutates&&r>=trouble*.7&&r<trouble)throw http(pick(['NETWORK_UNREACHABLE','HTTP_504']),'answer lost');
  return out;
 };
 // Every coin starts at another leverage; Gate refuses to change that of some. It is never changed under a position, BTC's not at all.
 const stands=n=>({leverage:'0',cross_leverage_limit:String(n)}),lev=new Map([...mark.keys()].map((c,i)=>[c,c===BTC?stands(75):[stands(10),stands(5),stands(7),stands(20),stands(50),stands(3),{leverage:'20',cross_leverage_limit:'0'}][(i*7+seed)%7]])),fixed=c=>c!==BTC&&(Number(c.slice(1,4))+seed)%9===0,told=new Map(),unknown=new Set(),cuts=[];
 const rowOf=(c,s,t)=>({contract:c,size:s*seenAt(K(c,s),t),mode:s>0?'dual_long':'dual_short',mark_price:String(mark.get(c)),...lev.get(c)});
 const shape=o=>({id:o.id,contract:o.contract,size:o.size,left:o.left,text:o.text,status:'finished',finish_as:'ioc',fill_price:String(o.fill??0),tkfr:'0.0005',tif:o.tif??'ioc',is_reduce_only:o.reduce??true,create_time:o.made??0});
 const worth=(c,n,p)=>n*(c===BTC?.0001:.01)*p,pay=(c,signed,p)=>{const v=worth(c,signed,p);cash-=v+Math.abs(v)*.0005};
 // What an order of the runner closes comes off its own part: more than that is somebody else's. By hand first the hand part goes.
 const reduce=(c,s,n,who)=>{
  const k=K(c,s),o=get(own,k),h=get(hand,k),m=mark.get(c);
  if(who==='own'){if(n>o+1e-9)wrong(`${c} ${s>0?'LONG':'SHORT'}: closed ${n} with ${o} of its own (${h} by hand)`);put(own,k,Math.max(0,o-n));if(n>o)put(hand,k,h-(n-o))}
  else{const mine=n-Math.min(h,n);put(hand,k,h-(n-mine));put(own,k,o-mine);if(mine>0){pay(c,-s*mine,m);byHand+=worth(c,mine,m);cuts.push({c,n:mine,at:clock.now})}}
 };
 const traded=(o,n,price,text=o.text)=>{if(n>0)tape.unshift({contract:o.contract,size:Math.sign(o.size)*n,price:String(price),text,order_id:o.id,create_time:venueTime(),at:clock.now})};
 // By hand, or by a program or a stop of Sung's: a short or long opened, or part of the position closed.
 const theirsDid=(c,signed,reduce)=>{stirred=clock.now;const o={id:String(id++),contract:c,size:signed,left:0,text:pick(['web','app','api','ao-77','t-mine']),fill:mark.get(c),at:clock.now,made:venueTime(),reduce,tif:pick(['ioc','gtc'])};orders.set(o.id,o);traded(o,Math.abs(signed),mark.get(c))};
 const handOpen=(c,s,n)=>{const k=K(c,s);if(clock.now<(cool.get(k)??0))return;put(hand,k,get(hand,k)+n);theirsDid(c,s*n,false)};
 const foreign=c=>{const w=theirs.get(c);return w&&clock.now>=w.from&&clock.now<w.to?w:null};
 const place=api(async(b,limit)=>{
  if(limit&&clock.now+skew>limit){untimed.add(b.text);throw http('HTTP_400','REQUEST_EXPIRED')}
  const s=Math.sign(b.reduce_only?-b.size:b.size),k=K(b.contract,s),have=total(k),c=b.contract;
  stirred=clock.now;if(b.reduce_only&&!have)throw http('HTTP_400','POSITION_EMPTY');
  if(!Number.isInteger(b.size))wrong('a fraction of a contract');
  let n=Math.min(Math.abs(b.size),b.reduce_only?have:Infinity);if(!calm&&rnd()<.08)n=Math.floor(n*rnd());
  const m=mark.get(c);if(Number(b.price)>0&&Number(b.price)>m)n=0;
  const o={id:String(id++),contract:c,size:b.size,left:b.size-Math.sign(b.size)*n,text:b.text,fill:m,at:clock.now,made:venueTime(),reduce:!!b.reduce_only};orders.set(o.id,o);
  if(n>0){traded(o,n,m);pay(c,Math.sign(b.size)*n,m);if(b.reduce_only)reduce(c,s,n,'own');else put(own,k,get(own,k)+n)}
  return shape(o)},{mutates:true,far:apart?24_000:180_000});
 // The number of the order a stop became comes a little late, or never.
 const view=t=>{const c=structuredClone(t);if(t.namedAt>clock.now)c.trade_id=0;delete c.namedAt;return c};
 const make=ep=>{
  const T={
   account:api(async()=>({total:'6000',available:'6000',position_mode:'dual',in_dual_mode:true})),
   positions:api(async()=>{const t=ago(.25,5000);return [...mark.keys()].flatMap(c=>[1,-1].map(s=>rowOf(c,s,t))).filter(r=>r.size)}),
   // Now and then Gate says that it does not know the coin: then nobody can tell what leverage it has.
   dualPositions:api(async c=>{const t=ago(.2,3000);unknown.delete(c);if(!calm&&rnd()<.01){unknown.add(c);throw http('HTTP_400','POSITION_NOT_FOUND')}return [1,-1].map(s=>rowOf(c,s,t))}),
   openOrders:api(async c=>foreign(c)?.kind==='order'?[{id:'9'+c,contract:c,text:'web'}]:[]),
   openTriggers:api(async c=>[...trig.values()].filter(t=>t.status==='open'&&(!c||t.initial.contract===c)).map(view).concat([...theirs.keys()].filter(k=>(!c||k===c)&&foreign(k)?.kind==='trigger').map(k=>({id:'8'+k,status:'open',initial:{contract:k,size:0,is_close:true,is_reduce_only:true},trigger:{price:'120',rule:1}})))),
   finishedTriggers:api(async c=>[...trig.values()].filter(t=>t.status==='finished'&&t.initial.contract===c).slice(-100).map(view),{name:'finished'}),
   myTrades:api(async q=>{const t=ago(.2,3000),i=Number(q.offset)||0;return tape.filter(x=>x.contract===q.contract&&x.at<=t).slice(i,i+100)},{name:'trades'}),
   setDualCrossLeverage:api(async(c,l)=>{if(fixed(c))throw http('HTTP_400','RISK_LIMIT_EXCEEDED');lev.set(c,stands(l));return [lev.get(c),lev.get(c)]},{mutates:true}),
   // By its number an order stays known, by its text for a minute after it is done.
   getOrder:api(async q=>{const o=[...orders.values()].find(o=>o.id===String(q)||o.text===String(q)&&clock.now-o.at<60_000);if(!o)throw http('HTTP_404','ORDER_NOT_FOUND');return shape(o)},{name:'order'}),cancelOrder:api(async()=>{throw http('HTTP_404','ORDER_NOT_FOUND')}),
   placeTrigger:api(async b=>{const t={id:String(id++),status:'open',create_time:venueTime(),...structuredClone(b)};t.trigger.expiration=life;trig.set(t.id,t);return {id:t.id}},{mutates:true}),
   getTrigger:api(async i=>{const t=trig.get(String(i));if(!t)throw http('HTTP_404','AUTO_ORDER_NOT_FOUND');const c=view(t);if(t.firedAt>ago(.3,25_000)){c.status='open';delete c.finish_as;delete c.trade_id;delete c.finish_time}return c},{name:'trigger'}),
   // One that is over already: an error, or the order as it ended.
   cancelTrigger:api(async i=>{const t=trig.get(String(i));if(t&&t.status!=='open'&&rnd()<.5)return view(t);if(t?.status!=='open')throw http('HTTP_400','AUTO_ORDER_NOT_FOUND');t.status='finished';t.finish_as='cancelled';return t},{mutates:true})};
  // Killed at one of its calls, before that got out or after it was carried out. What the old process still does counts for nothing.
  const guard=f=>async(...a)=>{
   if(ep!==epoch)throw http('NETWORK_UNREACHABLE','dead process');
   if(dead>0&&--dead===0){frozen=fs.readFileSync(file);epoch++;if(rnd()<.5)try{await f(...a)}catch{}throw http('NETWORK_UNREACHABLE','killed')}
   return f(...a);
  };
  const out=Object.fromEntries(Object.entries(T).map(([k,f])=>[k,guard(f)])),send=guard(place);
  const change=out.setDualCrossLeverage;out.setDualCrossLeverage=async(c,l)=>{
   if(ep===epoch){if(c===BTC&&!unknown.has(c))wrong('the leverage of BTC changed');if([1,-1].some(z=>total(K(c,z))>0&&clock.now-(since.get(K(c,z))??-Infinity)>12_000))wrong('the leverage changed under a position '+c)}
   try{const r=await change(c,l);told.delete(c);return r}catch(e){told.set(c,clock.now);throw e}};
  // What opens something is judged when it is sent, not when it arrives.
  out.placeOrder=async(b,{beforeSend,expireAt}={})=>{
   const stop=beforeSend?.(),c=b.contract,there=z=>clock.now-(since.get(K(c,z))??Infinity)>12_000,w=foreign(c);if(stop)throw http('ENTRY_NOT_SENT',stop);
   if(!b.reduce_only&&ep===epoch){
    if(updating)wrong('opened while an update installs');if(c===BTC&&!withBtc())wrong('bought BTC without a BTC side');if(off)wrong('opened after it was off '+c);
    if(c===BTC?there(1):there(1)||there(-1)||w&&clock.now-w.from>12_000)wrong('opened where somebody else has something '+c);
    if(c!==BTC&&lev.get(c).leverage!=='0')wrong('sold on isolated margin '+c);
    if(c!==BTC&&lev.get(c).cross_leverage_limit!=='10'&&!(clock.now-told.get(c)<30_000))wrong('sold at another leverage than ten '+c);
   }
   if(!(expireAt<=clock.now+15_000||untimed.has(b.text)))wrong('no time limit on an order');
   return send(b,expireAt);
  };
  return out;
 };
 const fire=()=>{for(const t of trig.values()){if(t.status!=='open')continue;if(life&&venueTime()-t.create_time>life){t.status='finished';t.finish_as='expired';expired++;continue}const c=t.initial.contract;if(!(mark.get(c)>=Number(t.trigger.price)))continue;
  const never=!calm&&rnd()<.1;let n=Math.min(total(K(c,-1)),t.initial.size);if(!calm&&rnd()<.15)n=Math.floor(n*rnd());
  const o={id:String(id++),contract:c,size:t.initial.size,left:t.initial.size-n,text:'ao',fill:mark.get(c),at:clock.now,made:venueTime()};orders.set(o.id,o);Object.assign(t,{status:'finished',finish_as:'succeeded',trade_id:o.id,finish_time:venueTime(),firedAt:clock.now,namedAt:calm?0:never?Infinity:clock.now+(rnd()<.3?rnd()*30_000:0)});
  stirred=clock.now;if(!calm&&rnd()<hands*8)soon.push({at:clock.now+rnd()*20_000,c,n:rnd()<.3?t.initial.size:1+Math.floor(rnd()*1500)}); // somebody goes short right there, now and then for just as much
  // Of one that is never named only the trades have the price: where they are read too early it is taken for the price of the stop.
  if(n>0){traded(o,n,mark.get(c),pick(['api','ao-'+t.id]));pay(c,n,mark.get(c));reduce(c,-1,n,'own');if(t.namedAt===Infinity)blur+=worth(c,n,Math.abs(mark.get(c)-Number(t.trigger.price)))}}};
 const row=(t,p,c)=>[t,p,Math.max(p,c)+1,Math.min(p,c)-1,c,1,t+BAR-1,1e6];
 const klines=async s=>{
  if(!calm&&rnd()<trouble*.3)throw Error('down');const bar=Math.floor(clock.now/BAR)*BAR,out=[];
  if(s==='BTCUSDT'){let c=50000;for(let i=260;i>=0;i--){const p=c;c=p*(1+(i%2?1:-1)*.001);if(surge!==null&&bar-i*BAR===surge)c=p*1.05;out.push([bar-i*BAR,p,Math.max(p,c),Math.min(p,c),c,1,0,5e8])}return out}
  const n=s.replace('USDT',''),d=drift.get(n)+((Math.floor(bar/DAY)*7919+Number(n.slice(1))*104729)%97)/12;for(let i=260;i>=0;i--){const c=100-(i>=40?0:d*(40-i)/40),p=100-(i+1>=40?0:d*(39-i)/40);const r=row(bar-i*BAR,p,c);r[7]=2e6-Number(n.slice(1))*1e3;out.push(r)}return out};
 const contracts=new Map([...names,'BTC'].map(n=>[n+'USDT',{symbol:n+'USDT',tradable:true,tradfi:false,contractSizeBase:n==='BTC'?'0.0001':'0.01',contractStep:'1',minContracts:1,tickSize:n==='BTC'?'0.1':'0.01',raw:{leverage_max:'50'}}]));
 const arrive=async()=>{for(;;){const i=late.findIndex(o=>o.at<=clock.now);if(i<0)return;const [o]=late.splice(i,1);await o.go().catch(()=>{})}};
 // While stops cannot be read one of exactly the same size cannot be told from its own: that is left out.
 const byThen=()=>{for(let i;(i=soon.findIndex(o=>o.at<=clock.now))>=0;){const [o]=soon.splice(i,1);handOpen(o.c,-1,down.name==='trigger'&&clock.now<down.until?Math.max(1,o.n-7):o.n)}};
 const walk=k=>{for(const c of mark.keys())if(rnd()<.3)mark.set(c,mark.get(c)*(1+(rnd()-.5)*.012*Math.sqrt(Math.min(1,k))*(c===BTC?.1:1)));if(rnd()<.0012*k){const c=pick([...own.keys()].filter(k=>k.endsWith('|-1')&&own.get(k)>0));if(c){const n=c.split('|')[0],m=mark.get(n);mark.set(n,m*1.25);
  // What was closed by hand is booked at the price of the moment it is noticed: here that is after the jump.
  for(const x of cuts)if(x.c===n&&clock.now-x.at<900_000&&!(x.done||=!!r?.state.events.some(e=>e.type==='CLOSED_BY_HAND'&&e.at>=x.at&&e.symbol===n.replace('_',''))))lag+=worth(n,x.n,m*.25)}}fire()};
 const said=[],start=()=>{const ep=epoch;alive=ep;return new GateWeakLive({directory:dir,trade:make(ep),btc:withBtc(),contracts:async()=>contracts,klines,income:async()=>[],now:()=>clock.now,available:()=>!updating,sleep:async ms=>{clock.now+=ms;if(!calm)walk(ms/20000);byThen();await arrive()},notify:t=>said.push(t),
  tickers:async()=>{if(!calm&&rnd()<trouble*.3)throw http('NETWORK_UNREACHABLE','x');return [...mark].map(([c,m])=>({contract:c,mark_price:String(m),volume_24h_quote:'6e6'}))}})};
 r=start();await r.arm({scale:1,confirm:'GATE_WEAK_ARM'});calm=false;let restarts=0;
 const again=async()=>{
  if(epoch===alive)return;
  // Mostly back at once, now and then only after minutes: stops go off and somebody trades meanwhile.
  if(!calm&&rnd()<.3)for(let k=1+Math.floor(rnd()*30);k>0;k--){clock.now+=20_000;walk(1);byThen();await arrive()}
  fs.writeFileSync(file,frozen);restarts++;dead=0;updating=0;r=start();
 };
 const step=async ms=>{clock.now+=ms;walk(ms/20000);byThen();await arrive();
  if(rnd()<hands){ // a trade by hand
   const c=rnd()<.25?BTC:pick([...own.keys()].map(k=>k.split('|')[0]).concat(names.map(n=>n+'_USDT').slice(-30))),s=pick([1,-1]),k=K(c,s),tot=total(k),what=rnd();
   // Closed by hand beyond the hand part: not opened again there for a while (within one position nobody can tell whose is whose).
   if(what<.55)handOpen(c,s,1+Math.floor(rnd()*900));
   else if(tot>0){const n=what<.8?get(hand,k):Math.ceil(rnd()*tot);if(n>get(hand,k))cool.set(k,clock.now+600_000);if(n>0){theirsDid(c,-s*n,true);reduce(c,s,n,'hand')}}
  }
  if(rnd()<hands*.5){const c=pick(names.slice(-30))+'_USDT';if(!foreign(c))theirs.set(c,{kind:pick(['order','trigger']),from:clock.now,to:clock.now+rnd()*DAY})}
  if(clock.now>=down.until&&rnd()<.002){down.name=pick(['trades','trades','trigger','order','finished']);down.until=clock.now+60_000+rnd()*1_200_000}
  if(!dead&&rnd()<crash)dead=1+Math.floor(rnd()*12); // the process dies in one of its next calls
  if(!updating&&rnd()<.0008)updating=clock.now+30_000+rnd()*240_000;
  if(epoch===alive)await r.tick();
  if(updating&&clock.now>=updating&&epoch===alive&&!r.busy){frozen=fs.readFileSync(file);epoch++} // the update restarts it between two turns
  await again();
 };
 const until=T0+hours*3_600_000;
 while(clock.now<until){
  // The server looks every three seconds; here only where something has just happened, or the hours would take too long.
  const inBar=clock.now%BAR,busy=inBar<20*60_000||clock.now-stirred<180_000;await step(busy?5000+rnd()*5000:60_000+rnd()*240_000);
  if(surge===null&&rnd()<.0004)surge=Math.floor(clock.now/BAR)*BAR;
  if(rnd()<.0006&&r.state.armed)await r.disarm();
  if(rnd()<.002&&!r.state.armed&&!r.state.flatten)await r.arm({scale:pick([.25,.5,1]),confirm:'GATE_WEAK_ARM'}).catch(()=>{});
  await again();if(problems.length)break;
 }
 // The end: no more trouble, everything closed. What is still on its way arrives.
 const handBefore=new Map([...hand].filter(([,n])=>n>0));dead=0;updating=0;calm=true;soon.length=0;if(epoch){frozen=fs.readFileSync(file);epoch++;await again()}
 off=true;await r.flatten({confirm:'GATE_WEAK_FLATTEN'}).catch(()=>{});for(let i=0;i<260;i++){clock.now+=15_000;await arrive();await r.tick()}
 const left=[...own].filter(([,n])=>n>0),stops=[...trig.values()].filter(t=>t.status==='open').length,st=r.status();
 if(left.length)wrong('left at the end '+JSON.stringify(left)+' on record '+JSON.stringify({lanes:r.state.lanes.map(l=>[l.symbol,l.qty,l.out,l.closing]),hedge:r.state.hedge?.qty,err:r.lastError}));
 if(stops)wrong('stops left on the venue '+stops);
 if(st.flattening||r.state.lanes.length||r.state.hedge||r.state.orphans.length||r.state.laying.length||r.state.sent.length)wrong('not finished '+JSON.stringify({f:st.flattening,l:r.state.lanes.length,h:r.state.hedge,o:r.state.orphans.length,y:r.state.laying,s:r.state.sent,err:r.lastError}));
 for(const [k,n] of handBefore)if(get(hand,k)!==n)wrong('changed what was opened by hand '+k+' '+n+' → '+get(hand,k));
 fs.rmSync(dir,{recursive:true,force:true});
 return {seed,problems,restarts,closed:st.stats.trades,reasons:r.state.closed.reduce((o,c)=>(o[c.reason]=(o[c.reason]??0)+1,o),{}),orders:orders.size,cash,booked:st.stats.shortNet+st.stats.btcNet,byHand,blur,lag,expired,renewed:r.state.events.filter(e=>e.type==='STOP_RENEWED').length};
}

const only=Number(process.env.WEAK_FUZZ_SEED)||0,first=Number(process.env.WEAK_FUZZ_FROM)||1,runs=Number(process.env.WEAK_FUZZ_RUNS)||(process.platform==='win32'?6:12); // the file it is killed with is written at every step: slow there
test('trouble, trades by hand and crashes in any order: only its own is ever closed, and nothing is left behind',async()=>{
 let restarts=0,trades=0,renewed=0;const reasons={};
 for(const [seed,options] of only?[[only,{}],[only,{trouble:.2,hands:.05,crash:.02}]]:Array.from({length:runs},(_,i)=>[first+i,i%2?{trouble:.2,hands:.05,crash:.02}:{}])){
  const r=await run(seed,options);assert.deepEqual(r.problems,[],`seed ${seed}`);const off=r.booked-r.cash,room=6+r.byHand*.02+r.blur*1.01;assert.ok(off<=room&&-off<=room+r.lag*1.01,`seed ${seed}: the books say ${r.booked.toFixed(2)}, the money ${r.cash.toFixed(2)}, closed by hand ${r.byHand.toFixed(0)}, price of a stop not known ${r.blur.toFixed(0)}, booked after a jump ${r.lag.toFixed(0)}`);restarts+=r.restarts;trades+=r.closed;renewed+=r.renewed;for(const k of Object.keys(r.reasons))reasons[k]=true;
  if(process.env.WEAK_FUZZ_SHOW)console.log(seed,'cash',r.cash.toFixed(2),'booked',r.booked.toFixed(2),'off by',(r.booked-r.cash).toFixed(2),'closed by hand',r.byHand.toFixed(0),'restarts',r.restarts,'expired',r.expired,'renewed',r.renewed,JSON.stringify(r.reasons));
 }
 if(!only)assert.ok(restarts>runs*3&&trades>runs*4&&(runs<12||renewed>0&&['STOP','RANK','REST','HEDGE','BY_HAND'].every(k=>reasons[k])),'the runs cover the ways out '+JSON.stringify({restarts,trades,renewed,reasons}));
});
