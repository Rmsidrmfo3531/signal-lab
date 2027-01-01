// 처진 알트 숏: the rules (gate_weak.mjs) and the real-account runner (gate_weak_live.mjs) against a fake Gate.io futures account
// in hedge mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {WEAK_BAR as BAR,WEAK_BTC_SIDE,WEAK_RULES,weakFeatures,weakPlan,weakRestUntil,weakShockPct,weakDueBar} from '../gate_weak.mjs';
import {GateWeakLive,WEAK_LOOK_AFTER,WEAK_TEXT,WEAK_STOP_PCT} from '../gate_weak_live.mjs';
import {tagGateOrigins} from '../gate_position_actions.mjs';
import {GateTradeClient} from '../live_clients.mjs';

const DAY=86_400_000,T0=Date.UTC(2026,11,10,0); // 09:00 KST
const row=(t,o,h,l,c,q=1e6)=>[t,o,h,l,c,1,t+BAR-1,q];
const near=(a,b,e=1e-6)=>assert.ok(Math.abs(a-b)<=e,`${a} != ${b}`);
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'gate-weak-'));
/** 260 bars up to `bar` (the forming one included): 100, then falling by `drop` in all over the last 40. */
const sliding=(bar,drop,q=1e6)=>{const out=[];for(let i=260;i>=0;i--){const c=100-(i>=40?0:drop*(40-i)/40),p=100-(i+1>=40?0:drop*(39-i)/40);out.push(row(bar-i*BAR,p,Math.max(p,c)+1,Math.min(p,c)-1,c,q))}return out};
const btcRows=(bar,shockAgo=null,by=.05)=>{const out=[];let c=50000;for(let i=260;i>=0;i--){const p=c;c=p*(1+(i%2?1:-1)*.001);if(shockAgo!==null&&i===shockAgo)c=p*(1+by);out.push(row(bar-i*BAR,p,Math.max(p,c),Math.min(p,c),c,5e8))}return out};

test('features: finished bars only, at least 18 bars of age, the bar just closed must be there',()=>{
 const rows=sliding(T0,8),f=weakFeatures(rows,T0);
 assert.ok(f.score<0&&f.atrPct>0);near(f.day,6e6);
 const wild=[...rows.slice(0,-1),row(T0,92,900,1,5,1e12)];assert.deepEqual(weakFeatures(wild,T0),f,'the forming bar is not read');
 assert.equal(weakFeatures(rows.filter(r=>r[0]!==T0-BAR),T0),null,'no candle for the last bar');
 assert.equal(weakFeatures(rows.slice(-19),T0),null,'17 bars of age');assert.ok(weakFeatures(rows.slice(-20),T0));
 // a gap of a day starts a new coin
 assert.equal(weakFeatures(rows.filter(r=>r[0]<T0-20*BAR||r[0]>=T0-13*BAR),T0),null);
});

test('rest: a rise of more than two standard deviations rests 48 hours from its close; a fall does not; a hole is never "no rise"',()=>{
 assert.equal(weakRestUntil(btcRows(T0),T0),null);
 assert.equal(weakRestUntil(btcRows(T0,1),T0),T0+12*BAR);
 assert.equal(weakRestUntil(btcRows(T0,12),T0),T0+BAR,'the last bar of the rest');
 assert.equal(weakRestUntil(btcRows(T0,13),T0),null);
 assert.equal(weakRestUntil(btcRows(T0,1,-.05),T0),null);
 assert.throws(()=>weakRestUntil(btcRows(T0).filter(r=>r[0]!==T0-BAR),T0),/MISSING/);
 assert.throws(()=>weakRestUntil(btcRows(T0).filter(r=>r[0]!==T0-5*BAR),T0),/MISSING/);
 assert.throws(()=>weakRestUntil(btcRows(T0).slice(-40),T0),/SHORT/);
 assert.equal(weakDueBar(T0+5*BAR),T0);assert.equal(weakDueBar(T0+6*BAR),T0+DAY);
});

test('plan: the largest 100 by turnover, weakest first, BTC never sold, held coins leave past rank 20',()=>{
 const coins=Array.from({length:130},(_,i)=>({symbol:'C'+String(i).padStart(3,'0')+'USDT',day:2e6-i*1e3,atrPct:.05,score:-i})).concat({symbol:'BTCUSDT',day:9e9,atrPct:.05,score:-999},{symbol:'TINYUSDT',day:9e5,atrPct:.05,score:-9999});
 const p=weakPlan(coins,new Set(['C098USDT','C079USDT','C078USDT','GONEUSDT']));
 assert.equal(p.coins,100);assert.equal(p.size,.5,'2.5 % / 5 %');
 assert.deepEqual(p.wants.slice(0,3),['C097USDT','C096USDT','C095USDT'],'C099 is the 101st with BTC in the hundred');assert.equal(p.rank.get('C098USDT'),0);
 assert.deepEqual(p.exits,['C078USDT','GONEUSDT'],'rank 19 stays, rank 20 goes');assert.equal(p.wants.length,27,'thirty weakest less the three it holds');assert.ok(!p.wants.includes('BTCUSDT'));
 assert.equal(weakPlan(coins.slice(0,14)),null);
 assert.equal(weakPlan(coins.map(c=>({...c,atrPct:.2}))).size,.4);assert.equal(weakPlan(coins.map(c=>({...c,atrPct:.001}))).size,1.5);
});

// ---- the real account ----------------------------------------------------------------
const C=i=>'C'+String(i).padStart(3,'0'),L=WEAK_LOOK_AFTER+5000;
function venue({mode='dual',coins=120}={}){
 const v={orders:new Map(),pos:new Map(),triggers:new Map(),set:new Map(),sent:[],log:[],id:1,mark:new Map(),equity:6000,available:6000,foreign:[],tape:[],drop:new Map(),btc:null,lag:0,income:[]};
 for(let i=0;i<coins;i++)v.drop.set(C(i),i*.1);
 const http=(code,message)=>Object.assign(Error(message),{code}),key=(c,s)=>c+(s>0?'|1':'|-1');
 v.markOf=c=>v.mark.get(c)??(c==='BTC_USDT'?50000:100-(v.drop.get(c.replace('_USDT',''))??0));
 const out=o=>({id:o.id,contract:o.contract,size:o.size,left:o.left,price:o.price,text:o.text,status:o.status??'finished',finish_as:'ioc',fill_price:String(o.fill??0),tkfr:'0.0005',...(o.tif?{tif:o.tif}:{}),...(o.create_time?{create_time:o.create_time}:{})});
 const list=()=>[...v.pos].filter(([,n])=>n>0).map(([k,n])=>{const [contract,s]=k.split('|');return {contract,size:Number(s)*n,mode:s==='1'?'dual_long':'dual_short',leverage:'0',cross_leverage_limit:'10',mark_price:String(v.markOf(contract))}});
 const fire=t=>{const c=t.initial.contract,have=v.pos.get(key(c,-1))??0,n=Math.min(have,t.initial.size,v.stopThin??Infinity),o={id:String(v.id++),contract:c,size:t.initial.size,left:t.initial.size-n,fill:Number(t.trigger.price)*1.001,text:'ao-'+t.id};
  v.orders.set(o.id,o);v.pos.set(key(c,-1),have-n);v.filled(o,n,o.fill,'api');Object.assign(t,{status:'finished',finish_as:'succeeded',trade_id:o.id,finish_time:(v.clock?.now??0)/1000})};
 v.filled=(o,n,price,text=o.text)=>{if(n>0)v.tape.unshift({contract:o.contract,size:Math.sign(o.size)*n,price:String(price),text,order_id:o.id,create_time:(v.clock?.now??0)/1000})};
 v.move=(c,price)=>{v.mark.set(c,price);if(!v.deaf)for(const t of v.triggers.values())if(t.status==='open'&&t.initial.contract===c&&price>=Number(t.trigger.price))fire(t)};
 const lev=c=>v.set.get(c)??v.levOf?.(c)??{leverage:'0',cross_leverage_limit:'10'};
 v.trade={
  account:async()=>({total:String(v.equity),available:String(v.available),position_mode:mode,in_dual_mode:mode==='dual'}),
  positions:async()=>v.stale??list(),
  dualPositions:async c=>{const none=v.lag>0;if(none)v.lag--;
   return [1,-1].map(s=>({contract:c,size:none?0:s*(v.pos.get(key(c,s))??0),mode:s>0?'dual_long':'dual_short',mark_price:String(v.markOf(c)),...lev(c)}))},
  openOrders:async c=>v.foreign.filter(o=>!c||o.contract===c),
  openTriggers:async c=>[...v.triggers.values()].filter(t=>t.status==='open'&&(!c||t.initial.contract===c)),
  finishedTriggers:async c=>[...v.triggers.values()].filter(t=>t.status==='finished'&&t.initial.contract===c),
  myTrades:async q=>v.tape.filter(t=>t.contract===q.contract).slice(Number(q.offset)||0,(Number(q.offset)||0)+(Number(q.limit)||100)),
  setDualCrossLeverage:async(c,l)=>{v.log.push('lev '+c+' '+l);const e=v.failLev?.(c,l);if(e)throw e;const row={leverage:'0',cross_leverage_limit:String(l)};v.set.set(c,row);return [row,row]},
  placeOrder:async(b,{beforeSend}={})=>{
   const stop=beforeSend?.();if(stop)throw Object.assign(Error(stop),{code:'ENTRY_NOT_SENT'});
   if(v.gone)throw http('NETWORK_UNREACHABLE','the process is dead');
   v.sent.push(b);const e=v.fail?.(b);if(e)throw e;
   assert.equal(Number.isInteger(b.size),true,'whole contracts');
   const mark=v.markOf(b.contract),side=b.reduce_only?-b.size:b.size,k=key(b.contract,side),have=v.pos.get(k)??0;
   if(b.reduce_only&&!have)throw http('HTTP_400','POSITION_EMPTY');
   if(Number(b.price)>0&&(b.size<0?Number(b.price)>mark:Number(b.price)<mark)){const o={id:String(v.id++),...b,left:b.size};v.orders.set(o.id,o);return out(o)}
   const n=Math.min(Math.abs(b.size),v.thin?.(b)??Infinity,b.reduce_only?have:Infinity),o={id:String(v.id++),...b,left:b.size-Math.sign(b.size)*n,fill:mark};
   v.pos.set(k,have+(b.reduce_only?-n:n));v.orders.set(o.id,o);v.filled(o,n,mark);
   if(v.lost?.(b))throw http('NETWORK_UNREACHABLE','timeout');
   return out(o);
  },
  getOrder:async id=>{const o=[...v.orders.values()].find(o=>o.id===String(id)||o.text===String(id));if(!o||v.forgets)throw http('HTTP_404','ORDER_NOT_FOUND');return out(o)},
  cancelOrder:async()=>{throw http('HTTP_404','ORDER_NOT_FOUND')},
  placeTrigger:async b=>{const e=v.failTrigger?.(b);if(e)throw e;const t={id:String(v.id++),status:'open',create_time:(v.clock?.now??0)/1000,...structuredClone(b)};v.triggers.set(t.id,t);if(v.lostTrigger){v.lostTrigger=false;throw http('NETWORK_UNREACHABLE','timeout')}return {id:t.id}},
  getTrigger:async id=>{const t=v.triggers.get(String(id));if(!t)throw http('HTTP_404','AUTO_ORDER_NOT_FOUND');return t},
  cancelTrigger:async id=>{const t=v.triggers.get(String(id));if(!t||t.status!=='open')throw http('HTTP_404','AUTO_ORDER_NOT_FOUND');t.status='finished';t.finish_as='cancelled';return t},
 };
 return v;
}
// The file is written only where a test needs it (slow on Windows): {dir:tmp()}. btc: with the BTC side it had until 2026-12-28; what is
// left of one must still be handled, and most tests watch both halves. The server runs it without (shorts only, further down).
function runner(v,{dir=null,clock={now:T0-60_000},held=new Set(),said=[],drainOnly=false,available=()=>true,btc=true}={}){
 v.clock=clock;
 const names=[...v.drop.keys()].map(x=>x+'USDT').concat('BTCUSDT');
 const contracts=new Map(names.map(s=>[s,{symbol:s,tradable:!v.dead?.has(s),delistingAt:v.leaving?.get(s)??null,tradfi:v.stock?.has(s)??false,contractSizeBase:s==='BTCUSDT'?'0.0001':'0.01',contractStep:v.fraction?.has(s)?'0.1':'1',minContracts:v.fraction?.has(s)?.1:1,tickSize:s==='BTCUSDT'?'0.1':'0.01',raw:{leverage_max:v.levMax?.[s]??'50'}}]));
 const r=new GateWeakLive({directory:dir,trade:v.trade,btc,contracts:async()=>contracts,held:()=>held,notify:t=>said.push(t),now:()=>clock.now,sleep:async ms=>{clock.now+=ms;v.onSleep?.()},drainOnly,available,income:async(a,b)=>v.income.filter(x=>x.time>=a&&x.time<=b),funding:async s=>v.rates?.[s]??[],
  tickers:async()=>names.map(s=>{const c=s.replace(/USDT$/,'_USDT');return {contract:c,mark_price:String(v.markOf(c)),volume_24h_quote:s==='BTCUSDT'?'9e9':String(6e6)}}),
  klines:async(s,n)=>{v.reads=(v.reads??0)+1;if(v.dark?.has(s))throw Error('down');const bar=Math.floor(clock.now/BAR)*BAR;return s==='BTCUSDT'?(v.btc??btcRows)(bar):sliding(bar,v.drop.get(s.replace('USDT','')),2e6-Number(s.slice(1,4))*1e3)}});
 return {r,clock,dir,said,held};
}
const go=async(x,at)=>{x.clock.now=at;return x.r.tick()};
/** Some ticks, `every` ms apart, from where the clock is. */
const wait=async(x,n,every=9000)=>{for(let i=0;i<n;i++)await go(x,x.clock.now+every)};
const start=async(x,scale=1)=>{await x.r.arm({scale,confirm:'GATE_WEAK_ARM'});assert.equal(await go(x,T0+L),true,x.r.lastError)};
const opens=v=>v.sent.filter(o=>!o.reduce_only&&o.contract!=='BTC_USDT'),shorts=v=>[...v.pos].filter(([k,n])=>k.endsWith('|-1')&&n>0).map(([k])=>k.split('_')[0]).sort();
const stops=v=>[...v.triggers.values()].filter(t=>t.status==='open'),btc=v=>v.pos.get('BTC_USDT|1')??0;
const top10=Array.from({length:10},(_,i)=>C(i+89)); // C099 .. C119 are outside the largest 100 (BTC is one of them)

test('off by default; turned on with the confirmation and a size it knows, in hedge mode, without another BTC long',async()=>{
 const v=venue(),x=runner(v);
 await go(x,T0+L);assert.equal(v.sent.length,0);
 await assert.rejects(x.r.arm({scale:1}),{code:'CONFIRM_REQUIRED'});await assert.rejects(x.r.arm({scale:2,confirm:'GATE_WEAK_ARM'}),{code:'WEAK_SCALE_INVALID'});
 v.pos.set('BTC_USDT|1',5);await assert.rejects(x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'}),{code:'WEAK_BTC_TAKEN'});v.pos.clear();
 x.held.add('BTCUSDT');await assert.rejects(x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'}),{code:'WEAK_BTC_TAKEN'});x.held.clear();
 v.pos.set('BTC_USDT|-1',5);v.levOf=()=>({leverage:'20',cross_leverage_limit:'0'});await assert.rejects(x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'}),{code:'WEAK_BTC_MODE'},'a BTC short by hand on isolated margin');v.pos.clear();v.levOf=null;
 await assert.rejects(runner(venue({mode:'single'})).r.arm({scale:1,confirm:'GATE_WEAK_ARM'}),{code:'WEAK_HEDGE_REQUIRED'});
 assert.equal(x.r.status().armed,false);assert.equal(x.r.holds('BTCUSDT'),false);
 await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});assert.equal(x.r.holds('BTCUSDT'),true,'BTC is kept free for its other side');
 await wait(x,3);assert.equal(v.sent.length,0,'nothing in the bar it was turned on in');
});

test('the first look: the ten weakest short with a stop each on the venue, as much BTC long, nothing else until the next day',async()=>{
 const v=venue(),x=runner(v);await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});
 await go(x,T0+10_000);assert.equal(v.sent.length,0);assert.equal(v.reads,1,'BTC only: the other readers of the candles go first');await go(x,T0+20_000);assert.equal(v.reads,1);
 assert.equal(await go(x,T0+L),true,x.r.lastError);
 assert.deepEqual(shorts(v),top10);
 // ATR about 2.05 % of the price: size 2.5 / 2.1; $6,000 / 10 x that
 const s=x.r.status(),per=s.positions[0].notionalUSD;assert.ok(per>600&&per<900,String(per));
 assert.ok(opens(v).every(o=>o.tif==='ioc'&&o.size<0&&o.text.startsWith(WEAK_TEXT)&&o.text.length<=28&&Number(o.price)>0));
 const total=s.positions.reduce((a,p)=>a+p.notionalUSD,0);near(s.hedge.notionalUSD,total,5);near(btc(v)*.0001*50000,total,5);
 assert.equal(stops(v).length,10);
 for(const p of s.positions){const t=stops(v).find(t=>t.initial.contract===p.symbol.replace('USDT','_USDT'));assert.equal(t.trigger.price_type,1,'mark price');assert.equal(t.trigger.rule,1);assert.equal(t.initial.reduce_only,true);
  near(t.initial.size*.01,p.size);assert.ok(Number(t.trigger.price)>=p.avg*1.2&&Number(t.trigger.price)<p.avg*1.2+.011);assert.equal(p.stopOnVenue,true)}
 assert.equal(s.nextAt,T0+DAY);assert.equal(x.said.filter(t=>t.includes('점검 ·')).length,1);
 const n=v.sent.length;for(let i=1;i<6;i++)await go(x,T0+i*BAR+L);assert.equal(v.sent.length,n,'no order for the rest of the day');
 const p=s.positions.find(p=>p.symbol===top10[0]+'USDT');
 assert.equal(x.r.owns(p.symbol,'SHORT',p.size),true);assert.equal(x.r.owns(p.symbol,'SHORT',p.size*1.5),false,'more than its own: somebody added to it');assert.equal(x.r.owns('BTCUSDT','LONG'),true);assert.equal(x.r.owns('BTCUSDT','SHORT'),false);assert.equal(x.r.owns(p.symbol,'LONG',1),false);
 assert.deepEqual([...x.r.heldSymbols()].sort(),[...top10.map(c=>c+'USDT'),'BTCUSDT'].sort());
 near(Object.values(s.days).reduce((a,b)=>a+b,0),-2*total*.0005,.01);assert.deepEqual(Object.keys(s.days),['2026-12-10'],'entry fees on the day they were paid');
});

test('the next day: coins past rank 20 are bought back and their stops taken down, the free seats go to the weakest',async()=>{
 const v=venue(),x=runner(v);await start(x);
 v.drop.set(C(98),0);v.drop.set(C(97),1);v.drop.set(C(5),30);v.drop.set(C(6),29);
 assert.equal(await go(x,T0+DAY+L),true,x.r.lastError);
 assert.deepEqual(shorts(v),[C(5),C(6),...top10.slice(0,8)]);
 const s=x.r.status();assert.deepEqual(s.closed.map(c=>c.reason),['RANK','RANK']);assert.equal(s.look.taken.length,2);assert.equal(stops(v).length,10);assert.equal(x.r.state.orphans.length,0);
 near(s.closed.reduce((a,c)=>a+c.netUSD,0),s.realizedSinceArm,1e-3);assert.equal(s.stats.trades,2);
 // what it says it did to the account day by day adds up to closed trades and the fees of the open ones
 near(Object.values(s.days).reduce((a,b)=>a+b,0),s.realizedSinceArm-x.r.state.lanes.reduce((a,l)=>a+l.feeIn,0)-x.r.state.hedge.fees,.01);
});
test('a coin the venue refuses to close does not hold the others back; it is finished as soon as it can be',async()=>{
 const v=venue(),x=runner(v);await start(x);v.drop.set(C(98),0);v.drop.set(C(97),1);v.fail=b=>b.reduce_only&&b.contract===C(98)+'_USDT'?Object.assign(Error('CONTRACT_NOT_TRADABLE'),{code:'HTTP_400'}):null;
 await go(x,T0+DAY+L);assert.ok(shorts(v).includes(C(98)));assert.ok(!shorts(v).includes(C(97)));assert.equal(shorts(v).length,10);assert.equal(x.r.state.check,T0+DAY);
 for(let i=0;i<40;i++)await go(x,x.clock.now+9000);assert.equal(x.said.filter(t=>t.includes('정리가 끝나지')).length,1);
 v.fail=null;await wait(x,8);assert.ok(!shorts(v).includes(C(98)));assert.equal(x.r.status().closed[0].reason,'RANK');assert.equal(stops(v).length,9);
});

test('an announced delisting: no new short there, the seat goes to the next weakest; one it holds already keeps its stop and is closed as ever',async()=>{
 const v=venue();v.leaving=new Map([[C(98)+'USDT',T0+7.5*3600_000]]);const x=runner(v);await start(x);
 assert.deepEqual(shorts(v),[C(88),...top10.filter(c=>c!==C(98))]);assert.ok(!opens(v).some(o=>o.contract===C(98)+'_USDT'));assert.ok(!v.log.some(t=>t.startsWith('lev '+C(98)+'_USDT')));
 assert.deepEqual(x.r.status().look.skipped,[{symbol:C(98)+'USDT',reason:'DELISTING_SOON'}]);
 const w=venue(),y=runner(w);await start(y);assert.ok(shorts(w).includes(C(97))&&shorts(w).includes(C(96)));
 w.leaving=new Map([[C(97)+'USDT',T0+3*DAY],[C(96)+'USDT',T0+3*DAY]]);const z=runner(w,{clock:y.clock});z.r.state=y.r.state;w.drop.set(C(97),0);
 assert.equal(await go(z,T0+DAY+L),true,z.r.lastError);
 assert.ok(!shorts(w).includes(C(97)),'past rank 20: bought back');assert.ok(shorts(w).includes(C(96)),'still weak: held');assert.ok(stops(w).some(t=>t.initial.contract===C(96)+'_USDT'));
});

test('a stop that went off is booked at its fill, BTC follows at the next 4H open, the coin stays out for a day',async()=>{
 const v=venue(),x=runner(v);await start(x);const one=top10[9],c=one+'_USDT',p=x.r.status().positions.find(p=>p.symbol===one+'USDT'),had=btc(v);
 v.move(c,125);await wait(x,3);
 let s=x.r.status();assert.equal(s.positions.length,9);assert.equal(s.closed[0].reason,'STOP');near(s.closed[0].exit,Number(p.stopPrice)*1.001,1e-9);
 near(s.closed[0].netUSD,(p.avg-Number(p.stopPrice)*1.001)*p.size-s.closed[0].feesUSD,1e-3);assert.ok(x.said.some(t=>t.includes('손절')));
 assert.equal(btc(v),had,'not in the middle of the bar');await go(x,T0+BAR+6000);near(btc(v)/had,.9,.01);assert.equal(x.r.status().stats.btcNet<0,true,'fees');
 // stopped in the second bar of the day: at the next look its day is not over
 x.r.state.cooling[one+'USDT']=T0+7*BAR;await go(x,T0+DAY+L);assert.ok(!shorts(v).includes(one));assert.ok(x.r.status().look.skipped.some(k=>k.reason==='COOLING'));assert.equal(shorts(v).length,10);
});
test('a stop that filled only in part: the rest is closed from here',async()=>{
 const v=venue(),x=runner(v);await start(x);const c=top10[3]+'_USDT';v.stopThin=2;v.move(c,125);await wait(x,5);
 assert.equal(v.pos.get(c+'|-1'),0);const s=x.r.status();assert.equal(s.closed.filter(t=>t.symbol===top10[3]+'USDT').length,1);assert.equal(s.closed[0].reason,'STOP');
});

test('a sharp BTC rise closes everything for 48 hours, right after the 4H close; the look comes right after',async()=>{
 const v=venue(),x=runner(v);await start(x);
 v.btc=bar=>btcRows(bar,(bar-(T0+BAR))/BAR);
 assert.equal(await go(x,T0+2*BAR+5000),true,x.r.lastError);
 assert.deepEqual(shorts(v),[]);assert.equal(btc(v),0);assert.equal(stops(v).length,0);
 let s=x.r.status();assert.equal(s.resting,true);assert.equal(s.restUntil,T0+2*BAR+12*BAR);assert.equal(s.nextAt,s.restUntil);assert.equal(s.armed,true);assert.ok(s.closed.every(c=>c.reason==='REST'));
 const n=v.sent.length;for(let i=3;i<14;i++)await go(x,T0+i*BAR+L);assert.equal(v.sent.length,n,'also past the daily look');
 assert.equal(await go(x,T0+14*BAR+L),true,x.r.lastError);assert.equal(shorts(v).length,10);assert.equal(x.r.status().resting,false);
 const told=x.said.filter(t=>t.includes('쉽니다'));assert.equal(told.length,1);assert.ok(/비트코인이 4시간 만에 5\.\d% 올라 12\/12 17:00까지 쉽니다/.test(told[0]),told[0]);
});
test('turned on while it rests: what that means is said in plain words, once, also on the page',async()=>{
 const {weakLiveHTML}=await import('../public/gate_weak_ui.js'),rows=btcRows(T0,3);near(weakShockPct(rows,weakRestUntil(rows,T0)),5,1e-6);assert.equal(weakShockPct(rows,T0+50*BAR),null);
 const v=venue(),x=runner(v);v.btc=bar=>btcRows(bar,(bar-T0)/BAR+3);await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});
 for(let i=0;i<3;i++)await go(x,T0+i*BAR+L);assert.equal(v.sent.length,0);const s=x.r.status();assert.equal(s.resting,true);near(s.restPct,5,1e-3);assert.equal(s.restUntil,T0+10*BAR);
 const told=x.said.filter(t=>t.includes('쉬는 중'));assert.equal(told.length,1);for(const w of ['비트코인이 4시간 만에 5.0% 올라','새로 잡지 않습니다','포지션은 지금 없습니다','하실 일은 없습니다'])assert.ok(told[0].includes(w),w);
 const page=weakLiveHTML(s);assert.ok(page.includes('4시간 만에 5.0% 올라')&&page.includes('고장 아님'));assert.ok(weakLiveHTML({...s,restPct:null}).includes('4시간 만에 크게 올라'));
 // off and on again (another size) meanwhile: it says when it really starts
 const {weakAskText}=await import('../public/gate_weak_ui.js');await x.r.disarm();const off=x.r.status();assert.ok(weakLiveHTML(off).includes('쉬는 기간이 끝나는'));assert.ok(weakAskText('arm',off).includes('쉬는 중입니다')&&!weakAskText('arm',off).includes('다음 4시간봉에'));
 x.said.length=0;await x.r.arm({scale:.25,confirm:'GATE_WEAK_ARM'});assert.ok(x.said.at(-1).includes('쉬는 중입니다. 12/12 01:00에 첫 점검'),x.said.at(-1));assert.equal(x.r.status().nextAt,T0+10*BAR);
 await go(x,T0+3*BAR+L);assert.equal(v.sent.length,0);await go(x,T0+10*BAR+L);assert.equal(shorts(v).length,10);
 assert.ok(weakAskText('arm',{...off,resting:false}).includes('다음 4시간봉에 첫 점검'));
});

test('coins with anything else on them are passed over; the other runner gets time to take its orders down',async()=>{
 const v=venue(),x=runner(v,{held:new Set([C(98)+'USDT'])});
 v.pos.set(C(97)+'_USDT|1',3);v.triggers.set('900',{id:'900',status:'open',initial:{contract:C(96)+'_USDT',size:1},trigger:{price:'1',rule:1}});
 v.foreign=[{id:'1',contract:C(95)+'_USDT',size:1,left:1,text:'web'},{id:'2',contract:C(94)+'_USDT',size:1,left:1,text:'t-cnet_a'},{id:'3',contract:C(90)+'_USDT',size:1,left:1,text:'t-cnet_b'}];
 // the other runner looks at the list of taken coins every few seconds: it learns of all of them at once
 const seen=[];v.onSleep=()=>{seen.push(x.r.heldSymbols());v.foreign=v.foreign.filter(o=>!o.text.startsWith('t-cnet_')||!x.r.heldSymbols().has(o.contract.replace('_','')))};
 await start(x);
 assert.deepEqual(shorts(v),[C(85),C(86),C(87),C(88),...top10.slice(0,6)]);assert.ok(seen[0].has(C(90)+'USDT'),'before its turn');
 assert.deepEqual(x.r.status().look.skipped.map(k=>k.reason),['SCALP_HOLDS','OTHER_POSITION','OTHER_ORDER','OTHER_ORDER']);
 assert.equal(v.pos.get(C(97)+'_USDT|1'),3,'never touched');assert.equal(v.triggers.get('900').status,'open');
 assert.equal(x.r.holds(C(84)+'USDT'),false,'what was not taken is free again');
});
const cross=n=>({leverage:'0',cross_leverage_limit:String(n)}),levs=v=>v.log.filter(t=>t.startsWith('lev '));
test('margin: every coin it sells stands at ten times on both sides, whatever it had; BTC keeps what it has',async()=>{
 const had={[C(98)]:{leverage:'20',cross_leverage_limit:'0'},[C(97)]:cross(3),[C(96)]:cross(5),[C(95)]:cross(7),[C(94)]:cross(20),[C(93)]:cross(50)};
 const v=venue(),x=runner(v);v.levOf=c=>had[c.replace('_USDT','')]??(c==='BTC_USDT'?cross(75):null);
 await start(x);assert.deepEqual(shorts(v),top10);
 assert.deepEqual(levs(v),[98,97,96,95,94,93].map(i=>`lev ${C(i)}_USDT 10`),'one call for each coin that stood elsewhere, none for the four at ten, none for BTC');
 // The amounts are those of coins that stood at ten times all along.
 const w=venue(),y=runner(w);await start(y);assert.deepEqual(levs(w),[]);assert.deepEqual([...v.pos],[...w.pos]);assert.deepEqual(v.sent.map(o=>[o.contract,o.size]),w.sent.map(o=>[o.contract,o.size]));
 // Nothing is told again, neither at the next looks nor for what it holds.
 const n=v.log.length;await wait(x,60);await go(x,T0+6*BAR+L);assert.equal(v.log.length,n);
});
test('margin: a coin that allows less than ten times has its own most, told once; one side elsewhere counts as both',async()=>{
 const v=venue(),two=v.trade.dualPositions;v.levMax={[C(98)+'USDT']:'8',[C(97)+'USDT']:'8'};v.levOf=c=>c===C(97)+'_USDT'?cross(8):null;const x=runner(v);
 v.trade.dualPositions=async c=>(await two(c)).map(r=>c===C(96)+'_USDT'&&!v.set.has(c)&&r.mode==='dual_long'?{...r,...cross(25)}:r);
 await start(x);assert.deepEqual(shorts(v),top10);assert.deepEqual(levs(v),[`lev ${C(98)}_USDT 8`,`lev ${C(96)}_USDT 10`]);
});
test('margin: a leverage that Gate does not change is no reason to leave a coin out that is on cross margin; an isolated one is left out',async()=>{
 const no=(c,label='RISK_LIMIT_EXCEEDED')=>Object.assign(Error(`Gate.io HTTP 400 ${label} ${c}`),{code:'HTTP_400',httpStatus:400});
 const v=venue(),x=runner(v);v.levOf=c=>c===C(98)+'_USDT'?cross(20):c===C(97)+'_USDT'?{leverage:'20',cross_leverage_limit:'0'}:null;v.failLev=c=>no(c);
 await start(x);assert.deepEqual(shorts(v),[C(88),...top10.filter(c=>c!==C(97))].sort(),'the isolated one is passed over, the next weakest takes its place');
 assert.deepEqual(x.r.status().look.skipped,[{symbol:C(97)+'USDT',reason:'RISK_LIMIT_EXCEEDED'}]);
 assert.deepEqual(x.r.state.events.filter(e=>e.type==='LEVERAGE_KEPT').map(e=>[e.symbol,e.leverage,e.reason]),[[C(98)+'USDT',20,'RISK_LIMIT_EXCEEDED']]);
 assert.equal(x.said.filter(t=>t.includes(`있던 배율로 잡음: ${C(98)} 20배`)).length,1,'told with the look');assert.ok(!x.said.some(t=>t.includes(`${C(97)} 20배`)));
});
test('margin: no answer to the leverage: what the coin has now is read again, and only an isolated one waits for the next try',async()=>{
 const gone=()=>Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'}),v=venue(),x=runner(v),B=C(97)+'_USDT';
 v.levOf=c=>c===C(98)+'_USDT'?cross(20):c===B?cross(7):null;
 // The first call never got there; the second was carried out and only its answer was lost.
 v.failLev=(c,l)=>{if(c===B)v.set.set(c,cross(l));return gone()};
 await start(x);assert.deepEqual(shorts(v),top10);assert.deepEqual(levs(v),[`lev ${C(98)}_USDT 10`,`lev ${B} 10`]);
 assert.deepEqual(x.r.state.events.filter(e=>e.type==='LEVERAGE_KEPT').map(e=>[e.symbol,e.leverage,e.reason]),[[C(98)+'USDT',20,'NETWORK_UNREACHABLE']]);
 const w=venue(),y=runner(w);w.levOf=c=>c===C(98)+'_USDT'?{leverage:'20',cross_leverage_limit:'0'}:null;let n=0;w.failLev=()=>n++<2?gone():null;
 await y.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});assert.equal(await go(y,T0+L),false);assert.equal(y.r.lastError,'NETWORK_UNREACHABLE');assert.deepEqual(shorts(w),[]);
 for(let i=0;i<60&&shorts(w).length<10;i++)await wait(y,1);
 assert.deepEqual(shorts(w),top10);assert.equal(levs(w).length,3);assert.equal(opens(w).length,10,'each coin sold once');
 // Somebody opened something there while the answer was waited for: the coin is his.
 const z=venue(),q=runner(z);z.levOf=c=>c===C(98)+'_USDT'?cross(20):null;z.failLev=c=>{z.pos.set(c+'|1',5);return gone()};
 await q.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});await go(q,T0+L);for(let i=0;i<60&&shorts(z).length<10;i++)await wait(q,1);
 assert.deepEqual(shorts(z),[C(88),...top10.filter(c=>c!==C(98))]);assert.equal(z.pos.get(C(98)+'_USDT|1'),5);assert.equal(levs(z).length,1);
});
test('margin: too many requests: asked again after a pause, and only then sold at what it has',async()=>{
 const many=()=>Object.assign(Error('TOO_MANY_REQUESTS'),{code:'HTTP_429'}),v=venue(),x=runner(v);v.levOf=c=>c===C(98)+'_USDT'?cross(20):null;let n=0;v.failLev=()=>n++<2?many():null;
 await start(x);assert.deepEqual(shorts(v),top10);assert.equal(levs(v).length,3);assert.deepEqual(v.set.get(C(98)+'_USDT'),cross(10));assert.ok(!x.r.state.events.some(e=>e.type==='LEVERAGE_KEPT'));
 const w=venue(),y=runner(w);w.levOf=v.levOf;w.failLev=many;await start(y);assert.deepEqual(shorts(w),top10);assert.equal(levs(w).length,4);assert.equal(y.r.state.events.filter(e=>e.type==='LEVERAGE_KEPT').length,1);
 // Somebody goes into the coin during the pause: it is not asked again.
 const z=venue(),q=runner(z);z.levOf=v.levOf;z.failLev=many;z.onSleep=()=>{if(levs(z).length)z.pos.set(C(98)+'_USDT|-1',7)};
 await start(q);assert.equal(levs(z).length,1);assert.equal(z.pos.get(C(98)+'_USDT|-1'),7);assert.deepEqual(q.r.status().look.skipped,[{symbol:C(98)+'USDT',reason:'OTHER_POSITION'}]);assert.ok(!opens(z).some(o=>o.contract===C(98)+'_USDT'));
});
test('margin: BTC is never bought on isolated margin, also when a short by hand appears while Gate wants a pause',async()=>{
 const many=()=>Object.assign(Error('TOO_MANY_REQUESTS'),{code:'HTTP_429'}),v=venue(),x=runner(v),two=v.trade.dualPositions;let iso=true;
 v.trade.dualPositions=async c=>(await two(c)).map(r=>c==='BTC_USDT'&&iso&&shorts(v).filter(k=>k!=='BTC').length===10?{...r,leverage:'20',cross_leverage_limit:'0'}:r);
 v.failLev=c=>c==='BTC_USDT'?many():null;v.onSleep=()=>{if(levs(v).includes('lev BTC_USDT 10'))v.pos.set('BTC_USDT|-1',3)};
 await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});assert.equal(await go(x,T0+L),false);assert.equal(x.r.lastError,'WEAK_MARGIN_MODE');assert.equal(btc(v),0);assert.equal(levs(v).length,1);
 assert.ok(!v.sent.some(o=>o.contract==='BTC_USDT'));assert.equal(v.pos.get('BTC_USDT|-1'),3);
 // On cross margin again it goes on, beside the short by hand.
 iso=false;v.onSleep=null;for(let i=0;i<20&&!btc(v);i++)await wait(x,1);assert.ok(btc(v)>0);assert.equal(v.pos.get('BTC_USDT|-1'),3);
});
test('margin: somebody goes into the coin while its leverage is changed: the coin is his, and so is BTC',async()=>{
 const v=venue(),x=runner(v);v.levOf=c=>c===C(98)+'_USDT'?cross(20):null;v.failLev=c=>{v.pos.set(c+'|1',5);return null};
 await start(x);assert.deepEqual(shorts(v),[C(88),...top10.filter(c=>c!==C(98))]);assert.equal(v.pos.get(C(98)+'_USDT|1'),5);assert.ok(!opens(v).some(o=>o.contract===C(98)+'_USDT'));
 assert.deepEqual(x.r.status().look.skipped,[{symbol:C(98)+'USDT',reason:'OTHER_POSITION'}]);
 // BTC stood on isolated margin again when its side was to be bought
 const w=venue(),y=runner(w);let n=0;const two=w.trade.dualPositions;
 w.trade.dualPositions=async c=>(await two(c)).map(r=>c==='BTC_USDT'&&!w.set.has(c)&&shorts(w).length===10?{...r,leverage:'20',cross_leverage_limit:'0'}:r);
 w.failLev=c=>{if(c==='BTC_USDT'&&!n++)w.pos.set('BTC_USDT|1',9);return null};
 await y.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});assert.equal(await go(y,T0+L),false);assert.equal(y.r.lastError,'WEAK_BTC_TAKEN');assert.equal(n,1);assert.equal(btc(w),9,'none of its own was put to it');
});
test('margin: a coin Gate does not know but has in its list of positions is not touched; one that never had anything is set',async()=>{
 const none=()=>Object.assign(Error('POSITION_NOT_FOUND'),{code:'HTTP_400'}),v=venue(),x=runner(v),two=v.trade.dualPositions;
 await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});v.pos.set('BTC_USDT|-1',4);let dumb=true;
 v.trade.dualPositions=async c=>{if(dumb&&c==='BTC_USDT'||c===C(98)+'_USDT'&&!v.set.has(c))throw none();return two(c)};
 assert.equal(await go(x,T0+L),false);assert.equal(x.r.lastError,'GATE_POSITIONS_UNREADABLE');assert.deepEqual(levs(v),[]);assert.equal(v.sent.length,0);
 dumb=false;for(let i=0;i<60&&shorts(v).length<11;i++)await wait(x,1);
 assert.deepEqual(shorts(v).filter(c=>c!=='BTC'),top10);assert.deepEqual(levs(v),[`lev ${C(98)}_USDT 10`]);assert.equal(v.pos.get('BTC_USDT|-1'),4);
});
test('margin: never under a position: a coin somebody else holds keeps its leverage, and so does BTC with a short by hand',async()=>{
 const v=venue(),x=runner(v);v.levOf=c=>c===C(98)+'_USDT'||c==='BTC_USDT'?cross(20):null;await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});
 v.pos.set(C(98)+'_USDT|1',7);v.pos.set('BTC_USDT|-1',3);assert.equal(await go(x,T0+L),true,x.r.lastError);assert.deepEqual(levs(v),[]);assert.equal(shorts(v).filter(c=>c!=='BTC').length,10);assert.ok(!shorts(v).includes(C(98)));
 // BTC on isolated margin under a short by hand (after it was turned on): no short without its other side
 const w=venue(),y=runner(w);await y.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});w.pos.set('BTC_USDT|-1',3);w.levOf=c=>c==='BTC_USDT'?{leverage:'20',cross_leverage_limit:'0'}:{leverage:'0',cross_leverage_limit:'10'};
 assert.equal(await go(y,T0+L),false);assert.equal(w.sent.length,0);assert.equal(y.r.lastError,'WEAK_MARGIN_MODE');assert.equal(w.pos.get('BTC_USDT|-1'),3);
});
test('coins that trade in fractions are taken in whole contracts',async()=>{
 const v=venue();v.fraction=new Set([C(98)+'USDT']);const x=runner(v);await start(x);assert.deepEqual(shorts(v),top10);
});

test('no answer to an entry: never sent twice, found by its text, and it gets its stop',async()=>{
 const v=venue(),x=runner(v);let once=true;v.lost=b=>once&&b.contract===C(97)+'_USDT'&&!(once=false);
 await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});assert.equal(await go(x,T0+L),false);
 assert.equal(shorts(v).length,2);assert.equal(x.r.status().unconfirmed,1);assert.equal(x.r.owns(C(97)+'USDT','SHORT',5),true,'its own, not a position by hand');
 await wait(x,20,3000);
 assert.deepEqual(shorts(v),top10);assert.equal(opens(v).filter(o=>o.contract===C(97)+'_USDT').length,1);assert.equal(stops(v).length,10);assert.equal(x.r.status().unconfirmed,0);
 near(btc(v)*5,x.r.status().shortUSD,5);
});
test('no answer and the venue never took it: dropped after half a minute and tried again; one that arrives later is closed',async()=>{
 const v=venue(),x=runner(v);let once=true;v.fail=b=>once&&b.contract===C(98)+'_USDT'&&!(once=false)?Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'}):null;
 await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});await go(x,T0+L);const text=v.sent[0].text;
 await wait(x,30,3000);
 assert.deepEqual(shorts(v),top10);assert.equal(x.r.state.lost.length,1);
 // it had reached the venue after all: 4 contracts more than are on record
 v.pos.set(C(98)+'_USDT|-1',v.pos.get(C(98)+'_USDT|-1')+4);v.tape.unshift({contract:C(98)+'_USDT',size:-4,price:'90',text});
 const own=x.r.state.lanes.find(l=>l.symbol===C(98)+'USDT').qty;
 await wait(x,12,60_000);
 assert.equal(v.pos.get(C(98)+'_USDT|-1'),own);assert.equal(x.r.state.lost.length,0);assert.ok(x.r.status().closed.some(c=>c.reason==='LATE'));
});
test('a restart between sending and writing down: the order and the stop are found, neither is sent again',async()=>{
 const v=venue(),x=runner(v,{dir:tmp()});const file=path.join(x.dir,'gate-weak-live.json');let copy=null;
 // the state as it was on disk while the third entry was out
 v.lost=b=>{if(b.contract===C(96)+'_USDT'&&!copy){copy=fs.readFileSync(file);v.gone=true;return true}return false};
 await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});await go(x,T0+L);fs.writeFileSync(file,copy);v.lost=null;v.gone=false;
 const y=runner(v,{dir:x.dir,clock:x.clock,said:x.said});await wait(y,20,3000);
 assert.deepEqual(shorts(v),top10);assert.equal(opens(v).length,10);assert.equal(stops(v).length,10);
 // a stop that was laid, but not written down
 const l=y.r.state.lanes[4];l.stopId=null;l.stopQty=0;await go(y,y.clock.now+61_000);assert.equal(stops(v).length,10);assert.ok(l.stopId);
});

test('a short that cannot get its stop is closed again at once; an unanswered stop is found, not laid twice',async()=>{
 const v=venue(),x=runner(v);v.failTrigger=b=>b.initial.contract===C(98)+'_USDT'?Object.assign(Error('TRIGGER_PRICE_INVALID'),{code:'HTTP_400'}):null;v.lostTrigger=true;
 await start(x);
 assert.ok(!shorts(v).includes(C(98)));assert.equal(shorts(v).length,10);assert.equal(stops(v).length,10);assert.ok(x.said.some(t=>t.includes('손절 주문을 걸지 못해')));
 assert.equal(x.r.status().closed[0].reason,'NO_STOP');
});
test('a stop that disappears from the venue is laid again; the position is watched on its own as well',async()=>{
 const v=venue(),x=runner(v);await start(x);const c=top10[0]+'_USDT',t=stops(v).find(t=>t.initial.contract===c);t.status='finished';t.finish_as='cancelled';
 await wait(x,2,61_000);assert.equal(stops(v).filter(t=>t.initial.contract===c).length,1);
 // the venue does not carry it out: closed from here, once it has had forty seconds to say otherwise
 v.deaf=true;v.move(c,130);await wait(x,3);assert.ok(v.pos.get(c+'|-1')>0);await wait(x,4);assert.equal(v.pos.get(c+'|-1'),0);assert.equal(x.r.status().closed[0].reason,'STOP');
});

test('closed by hand: booked, its stop taken down, not taken again for a day; a read that lags behind is not "closed"',async()=>{
 const v=venue(),x=runner(v);await start(x);const c=top10[0]+'_USDT';
 v.stale=[];await wait(x,4);assert.equal(x.r.status().positions.length,10,'the coin itself still says it is there');v.stale=null;
 v.pos.set(c+'|-1',0);await wait(x,3);
 const s=x.r.status();assert.equal(s.positions.length,9);assert.equal(s.closed[0].reason,'BY_HAND');assert.equal(stops(v).length,9);assert.equal(x.r.state.cooling[top10[0]+'USDT'],T0+6*BAR);
 // BTC cut by hand: put back at the next 4H open
 v.pos.set('BTC_USDT|1',0);await wait(x,3);assert.equal(x.r.status().hedge,null);await go(x,T0+BAR+6000);near(btc(v)*5,x.r.status().shortUSD,5);
});
test('everything closed by hand on Gate: one message for all the coins, and what the switch will do next',async()=>{
 const v=venue(),x=runner(v);await start(x);for(const c of top10)v.pos.set(c+'_USDT|-1',0);v.pos.set('BTC_USDT|1',0);await wait(x,4);
 assert.equal(x.r.status().positions.length,0);const told=x.said.filter(t=>t.includes('직접 청산 확인'));assert.equal(told.length,1);assert.match(told[0],/C098/);assert.match(told[0],/다음 점검에서 빈자리를 다시 채웁니다/);assert.equal(stops(v).length,0);
});
test('the stop cannot be read for a while: closing goes on all the same',async()=>{
 const v=venue(),x=runner(v);await start(x);v.trade.getTrigger=async()=>{throw Object.assign(Error('down'),{code:'HTTP_502'})};
 await x.r.flatten({confirm:'GATE_WEAK_FLATTEN'}).catch(()=>{});await wait(x,30,4000);assert.deepEqual(shorts(v),[]);assert.equal(btc(v),0);assert.equal(stops(v).length,0);
});
test('half of a short closed by hand: the rest keeps a stop, for its new size, and is still closed by the rules',async()=>{
 const v=venue(),x=runner(v);await start(x);const c=top10[0]+'_USDT',n=v.pos.get(c+'|-1');v.pos.set(c+'|-1',n-3);await wait(x,4);
 const t=stops(v).filter(t=>t.initial.contract===c);assert.deepEqual(t.map(t=>t.initial.size),[n-3]);assert.equal(x.r.status().positions.length,10);assert.equal(stops(v).length,10);
 v.drop.set(top10[0],0);await go(x,T0+DAY+L);assert.equal(v.pos.get(c+'|-1'),0);const done=x.r.status().closed.filter(k=>k.symbol===top10[0]+'USDT');assert.equal(done.length,1);assert.equal(done[0].reason,'RANK');
});
test('an exit is asked of the venue even when a read says nothing is there',async()=>{
 const v=venue(),x=runner(v);await start(x);
 v.lag=3;await x.r.flatten({confirm:'GATE_WEAK_FLATTEN'});
 assert.deepEqual(shorts(v),[]);assert.equal(btc(v),0);assert.ok(x.r.status().closed.filter(c=>c.direction==='SHORT').every(c=>c.reason==='FLATTEN'));
});

test('a short by hand in the same coin is never touched: not when its stop goes off, not later',async()=>{
 // review 2026-12-23: the stop bought back its own 750 of 1,050; the 300 by hand were taken for its own and bought back too
 for(const manual of [300,'same',5000]){
  const v=venue(),x=runner(v);await start(x);const coin=top10[9],c=coin+'_USDT',own=v.pos.get(c+'|-1'),hand=manual==='same'?own:manual;
  v.pos.set(c+'|-1',own+hand);await wait(x,3);assert.equal(x.r.owns(coin+'USDT','SHORT',(own+hand)*.01),false,'more than its own');
  v.move(c,125);assert.equal(v.pos.get(c+'|-1'),hand);await wait(x,12);
  assert.equal(v.pos.get(c+'|-1'),hand,'the hand one stands');const done=x.r.status().closed.filter(t=>t.symbol===coin+'USDT');assert.equal(done.length,1);assert.equal(done[0].reason,'STOP');assert.equal(x.r.status().positions.length,9);
  v.drop.set(coin,0);v.mark.delete(c);await go(x,T0+DAY+L);await wait(x,6);assert.equal(v.pos.get(c+'|-1'),hand);assert.equal(v.sent.filter(o=>o.contract===c&&o.reduce_only).length,0);
 }
 // opened by hand in the seconds after the stop went off
 const v=venue(),x=runner(v);await start(x);const c=top10[9]+'_USDT',own=v.pos.get(c+'|-1');v.move(c,125);v.pos.set(c+'|-1',own);v.deaf=true;v.move(c,95);await wait(x,10);
 assert.equal(v.pos.get(c+'|-1'),own);assert.equal(x.r.status().positions.length,9);
 // an exit by rank takes its own part only
 const w=venue(),y=runner(w);await start(y);const d=C(98)+'_USDT',mine=w.pos.get(d+'|-1');w.pos.set(d+'|-1',mine+40);w.drop.set(C(98),0);await go(y,T0+DAY+L);assert.equal(w.pos.get(d+'|-1'),40);
});
test('its stop goes off while it is closing: bought back once',async()=>{
 const v=venue(),x=runner(v);await start(x);const c=C(98)+'_USDT',own=v.pos.get(c+'|-1');v.pos.set(c+'|-1',own+500);v.drop.set(C(98),0);
 // just before the look the price touches the stop
 const read=x.r.tickers;x.r.tickers=async()=>{if(!v.hit){v.hit=true;v.move(c,125);v.mark.set(c,100)}return read()};
 await go(x,T0+DAY+L);await wait(x,6);assert.equal(v.pos.get(c+'|-1'),500);assert.equal(x.r.status().closed.find(t=>t.symbol===C(98)+'USDT').reason,'STOP');
});
test('past its stop and Gate did not carry it out: closed from here, and while no order gets through its stop still stands',async()=>{
 // second review 2026-12-23: the stop was taken down first; with the order API failing the short had none, from 125 to 163
 const v=venue(),x=runner(v);await start(x);const coin=top10[9],c=coin+'_USDT',busy=()=>Object.assign(Error('busy'),{code:'HTTP_503'});let down=true;
 v.fail=b=>down&&b.contract===c&&b.reduce_only?busy():null;
 v.deaf=true;v.move(c,125);await wait(x,6);assert.ok(v.sent.some(b=>b.contract===c&&b.reduce_only),'tried');assert.equal(stops(v).filter(t=>t.initial.contract===c).length,1,'still there');
 v.deaf=false;v.move(c,126);assert.equal(v.pos.get(c+'|-1'),0,'the stop does it');await wait(x,12);assert.equal(x.r.status().closed.filter(t=>t.symbol===coin+'USDT'&&t.reason==='STOP').length,1,'booked once its last order is accounted for');assert.equal(x.r.status().positions.length,9);
 // both at the same moment: together they buy what there was
 const w=venue(),y=runner(w);await start(y);w.deaf=true;w.move(c,125);const place=w.trade.placeOrder;
 w.trade.placeOrder=async(b,o)=>{if(b.contract===c&&b.reduce_only&&w.deaf){w.deaf=false;w.stopThin=300;w.move(c,125)}return place(b,o)};
 await wait(y,8);assert.equal(w.pos.get(c+'|-1'),0);const done=y.r.status().closed.filter(t=>t.symbol===coin+'USDT');assert.equal(done.length,1);assert.equal(done[0].reason,'STOP');assert.equal(stops(w).length,9);
 // with a short by hand in the same position both would buy: there the stop goes first, and comes back when the close fails
 const u=venue(),z=runner(u);await start(z);const own=u.pos.get(c+'|-1');u.pos.set(c+'|-1',own+300);u.deaf=true;u.move(c,125);let no=true;u.fail=b=>no&&b.contract===c&&b.reduce_only?busy():null;
 await wait(z,7);assert.equal(stops(u).filter(t=>t.initial.contract===c).length,0);assert.equal(u.pos.get(c+'|-1'),own+300);
 u.move(c,101);await wait(z,8);for(let i=0;i<10;i++){await wait(z,1);assert.equal(stops(u).filter(t=>t.initial.contract===c&&t.initial.size===own).length,1,'laid again, and it stays')}
 u.deaf=false;u.move(c,130);assert.equal(u.pos.get(c+'|-1'),300,'only its own');no=false;await wait(z,12);assert.equal(u.pos.get(c+'|-1'),300);assert.equal(z.r.status().positions.length,9);assert.equal(stops(u).filter(t=>t.initial.contract===c).length,0,'and none left that would buy the other');
 // the stop cannot be read either: closed after three tries
 const q=venue(),m=runner(q);await start(m);const id=m.r.state.lanes.find(l=>l.contract===c).stopId,get=q.trade.getTrigger;q.trade.getTrigger=async i=>{if(String(i)===id)throw busy();return get(i)};
 q.deaf=true;q.move(c,125);await wait(m,8);assert.equal(q.pos.get(c+'|-1'),0);
});
test('closed for another reason just under its stop: with a short by hand beside it the stop goes first, and never buys that one back',async()=>{
 // 2026-12-25, random faults: closed by the loss limit at 108.70 with the stop at 108.72 still standing; seven seconds later that bought back 322 by hand
 const prep=async(near,{hand=400}={})=>{
  const v=venue(),x=runner(v);await start(x);const coin=top10[9],c=coin+'_USDT',own=v.pos.get(c+'|-1'),stop=Number(x.r.state.lanes.find(l=>l.contract===c).stopPrice),calls=[];
  if(hand)v.pos.set(c+'|-1',own+hand);v.mark.set(c,stop*near);await wait(x,3);
  const cancel=v.trade.cancelTrigger,place=v.trade.placeOrder;
  v.trade.cancelTrigger=async id=>{if(v.triggers.get(String(id))?.initial.contract===c)calls.push('cancel');return cancel(id)};
  // The price goes through the stop right after its part was closed.
  v.trade.placeOrder=async(b,o)=>{const r=await place(b,o);if(b.contract===c&&b.reduce_only){calls.push('close');v.move(c,stop*1.02)}return r};
  return {v,x,c,coin,own,stop,calls,cancel,limit:()=>{x.r.state.realizedSinceArm=-x.r.status().limitUSD-20}};
 };
 for(const near of [.9999,.97]){
  const t=await prep(near);t.limit();await wait(t.x,8);assert.deepEqual(t.calls.slice(0,2),['cancel','close'],`${near}`);
  assert.equal(t.v.pos.get(t.c+'|-1'),400,'the one by hand stands');assert.equal(t.x.r.status().stop.reason,'LOSS_LIMIT');assert.deepEqual(shorts(t.v),[t.coin]);assert.equal(stops(t.v).length,0);
 }
 // The same when it leaves by its rank or everything is closed by hand from here.
 const q=await prep(.98);q.v.drop.set(q.coin,0);q.v.mark.set(q.c,q.stop*.98);await go(q.x,T0+DAY+L);await wait(q.x,3);assert.deepEqual(q.calls.slice(0,2),['cancel','close']);assert.equal(q.v.pos.get(q.c+'|-1'),400);assert.equal(q.x.r.state.closed.find(t=>t.symbol===q.coin+'USDT').reason,'RANK');
 const f=await prep(.98);await f.x.r.flatten({confirm:'GATE_WEAK_FLATTEN'});await wait(f.x,6);assert.equal(f.v.pos.get(f.c+'|-1'),400);
 // Alone in the position, or far from its stop: the stop stands until the short is closed, as before.
 for(const [near,o] of [[.98,{hand:0}],[.9,{}]]){const t=await prep(near,o);t.v.trade.placeOrder=(p=>async(b,o)=>{if(b.contract===t.c&&b.reduce_only)assert.equal(stops(t.v).filter(y=>y.initial.contract===t.c).length,1,'stands');return p(b,o)})(t.v.trade.placeOrder);t.v.deaf=true;t.limit();await wait(t.x,8);assert.equal(t.calls[0],'close');assert.equal(t.v.pos.get(t.c+'|-1'),o.hand===0?0:400)}
 // Gate does not take the stop back: nothing is sent on top of it, he is told once, and it goes on when it can be taken back.
 const n=await prep(.98);let no=true;const can=n.v.trade.cancelTrigger;n.v.trade.cancelTrigger=async id=>{if(no&&n.v.triggers.get(String(id))?.initial.contract===n.c)throw Object.assign(Error('busy'),{code:'HTTP_502'});return can(id)};
 n.limit();await wait(n.x,30);assert.ok(!n.calls.includes('close'));assert.equal(n.v.pos.get(n.c+'|-1'),n.own+400);assert.equal(n.x.said.filter(t=>t.includes('정리하려는데 Gate가 손절 주문을 취소하지 않고')).length,1);
 no=false;await wait(n.x,12);assert.equal(n.v.pos.get(n.c+'|-1'),400);assert.deepEqual(n.calls.slice(0,2),['cancel','close']);
 // The close fails after its stop was taken down: that is laid again for its own size, once it is known that nothing was closed.
 for(const [code,least] of [['HTTP_400',12],['HTTP_503',5]]){
  const u=await prep(.96);let bad=true;const put=u.v.trade.placeOrder;u.v.trade.placeOrder=async(b,o)=>{if(bad&&b.contract===u.c&&b.reduce_only){u.calls.push('refused');throw Object.assign(Error('ORDER_REJECTED'),{code})}return put(b,o)};
  u.v.drop.set(u.coin,0);u.v.mark.set(u.c,u.stop*.96);await go(u.x,T0+DAY+L);assert.deepEqual(u.calls.slice(0,2),['cancel','refused']);let back=0;
  for(let i=0;i<20;i++){await wait(u.x,1);const of=stops(u.v).filter(t=>t.initial.contract===u.c);assert.ok(of.length<=1&&of.every(t=>t.initial.size===u.own));back+=of.length}
  assert.ok(back>=least,`${code}: laid again between the tries, ${back} of 20`);bad=false;await wait(u.x,12);assert.equal(u.v.pos.get(u.c+'|-1'),400);assert.equal(stops(u.v).filter(t=>t.initial.contract===u.c).length,0);
 }
});
test('a stop that goes off while it is taken down is counted, whatever Gate answers: the short by hand beside it stays whole',async()=>{
 // review 2026-12-25: Gate may answer the cancel of a stop that has just gone off with that order instead of an error
 for(const answer of ['the order','nothing','an error','still open'])for(const hand of [400,5000])for(const thin of [Infinity,300]){
  const v=venue(),x=runner(v);await start(x);const coin=top10[9],c=coin+'_USDT',own=v.pos.get(c+'|-1'),stop=Number(x.r.state.lanes.find(l=>l.contract===c).stopPrice),cancel=v.trade.cancelTrigger;let hit=0;
  v.pos.set(c+'|-1',own+hand);v.mark.set(c,stop*.99);await wait(x,3);
  v.trade.cancelTrigger=async id=>{
   const t=v.triggers.get(String(id));if(t?.initial.contract!==c||hit++)return cancel(id);
   if(answer==='still open'){const r={...structuredClone(t),status:'open',finish_as:''};await cancel(id);return r}
   v.stopThin=thin;v.move(c,stop*1.001);v.stopThin=undefined;v.mark.set(c,stop*.99);
   if(answer==='an error')throw Object.assign(Error('AUTO_ORDER_NOT_FOUND'),{code:'HTTP_400'});
   return answer==='nothing'?null:structuredClone(t);
  };
  x.r.state.realizedSinceArm=-x.r.status().limitUSD-20;await wait(x,12);const at=`${answer} ${hand} ${thin}`;
  assert.equal(v.pos.get(c+'|-1'),hand,at);assert.deepEqual(shorts(v),[coin]);assert.equal(stops(v).length,0,at);
  const bought=v.tape.filter(t=>t.contract===c&&t.size>0).reduce((q,t)=>q+t.size,0);assert.equal(bought,own,at+': its own once');
  const done=x.r.state.closed.filter(t=>t.symbol===coin+'USDT');assert.equal(done.length,1,at);assert.equal(done[0].reason,answer==='still open'?'LOSS_LIMIT':'STOP',at);
 }
});
test('a stop renewed beside a short by hand that goes off just then: nothing new is laid for what is closed',async()=>{
 for(const thin of [Infinity,300]){
  const v=venue(),x=runner(v);await start(x);const coin=top10[9],c=coin+'_USDT',own=v.pos.get(c+'|-1'),cancel=v.trade.cancelTrigger;let hit=0;v.pos.set(c+'|-1',own+400);await wait(x,3);
  const id=x.r.state.lanes.find(l=>l.contract===c).stopId,t=v.triggers.get(id),stop=Number(t.trigger.price);t.trigger.expiration=86_400;t.create_time-=50_000;
  v.trade.cancelTrigger=async i=>{if(String(i)!==id||hit++)return cancel(i);v.stopThin=thin;v.move(c,stop*1.001);v.stopThin=undefined;v.mark.set(c,stop*.9);return structuredClone(t)};
  await wait(x,24);assert.equal(hit>0,true,'renewed');assert.equal(v.pos.get(c+'|-1'),400);assert.equal(stops(v).filter(q=>q.initial.contract===c).length,0);assert.equal(x.r.status().positions.length,9);assert.equal(x.r.state.closed.find(q=>q.symbol===coin+'USDT').reason,'STOP');
 }
});
test('closed far from its stop beside a short by hand: the stop is taken down right after, in the same turn',async()=>{
 const v=venue(),x=runner(v);await start(x);const coin=top10[9],c=coin+'_USDT',own=v.pos.get(c+'|-1'),stop=Number(x.r.state.lanes.find(l=>l.contract===c).stopPrice),calls=[],cancel=v.trade.cancelTrigger,place=v.trade.placeOrder;
 v.pos.set(c+'|-1',own+400);v.mark.set(c,stop*.85);await wait(x,3);
 v.trade.cancelTrigger=async id=>{const k=v.triggers.get(String(id))?.initial.contract;calls.push(['cancel',k,x.clock.now]);return cancel(id)};
 v.trade.placeOrder=async(b,o)=>{const r=await place(b,o);if(b.reduce_only)calls.push(['close',b.contract,x.clock.now]);return r};
 x.r.state.realizedSinceArm=-x.r.status().limitUSD-20;await wait(x,3);
 const mine=calls.filter(q=>q[1]===c);assert.deepEqual(mine.map(q=>q[0]),['close','cancel']);assert.ok(mine[1][2]-mine[0][2]<1000,'at once');
 assert.ok(calls.indexOf(mine[1])<calls.findLastIndex(q=>q[0]==='close'),'before the last of the others is closed');v.move(c,stop*1.05);assert.equal(v.pos.get(c+'|-1'),400);
});
test('past its stop, and Gate neither carries that out nor takes it back: with a short by hand beside it nothing is sent on top of it, however long',async()=>{
 // audit 2026-12-25: after three tries the close was sent with the stop still standing; the stop went off later and bought back the one by hand
 for(const code of ['HTTP_502','NETWORK_UNREACHABLE','HTTP_429','HTTP_400','HTTP_403'])for(const end of ['goes off','can be taken down']){
  const v=venue(),x=runner(v);await start(x);const coin=top10[9],c=coin+'_USDT',own=v.pos.get(c+'|-1'),cancel=v.trade.cancelTrigger;let tries=0;
  v.pos.set(c+'|-1',own+400);await wait(x,3);v.trade.cancelTrigger=async()=>{tries++;throw Object.assign(Error('busy'),{code})};v.deaf=true;v.move(c,125);await wait(x,60);
  assert.ok(tries>4);assert.equal(v.sent.filter(o=>o.contract===c&&o.reduce_only).length,0);assert.equal(v.pos.get(c+'|-1'),own+400);assert.equal(stops(v).filter(t=>t.initial.contract===c).length,1,'its stop still stands');
  const told=()=>x.said.filter(t=>t.includes('실행하지도 취소하지도')).length;assert.equal(told(),1,'told once');
  if(code==='HTTP_502'){const at=x.clock.now;while(x.clock.now-at<31*60_000)await wait(x,1);assert.equal(told(),2,'and again every half an hour');assert.equal(v.pos.get(c+'|-1'),own+400);assert.equal(v.sent.filter(o=>o.contract===c&&o.reduce_only).length,0)}
  if(end==='goes off'){v.deaf=false;v.move(c,126)}else v.trade.cancelTrigger=cancel;
  await wait(x,12);assert.equal(v.pos.get(c+'|-1'),400,`${code} ${end}: only its own`);v.trade.cancelTrigger=cancel;v.deaf=false;v.move(c,140);await wait(x,6);assert.equal(v.pos.get(c+'|-1'),400);
  const done=x.r.status().closed.filter(t=>t.symbol===coin+'USDT');assert.equal(done.length,1);assert.equal(done[0].reason,'STOP');assert.equal(x.r.status().positions.length,9);
 }
 // alone in the position: closed from here all the same, as before
 const v=venue(),x=runner(v);await start(x);const c=top10[9]+'_USDT';v.trade.cancelTrigger=async()=>{throw Object.assign(Error('busy'),{code:'HTTP_502'})};v.deaf=true;v.move(c,125);await wait(x,8);assert.equal(v.pos.get(c+'|-1'),0);
});
test('one read that is wrong decides nothing: not that something is gone, nor that a coin is free',async()=>{
 // second review 2026-12-23, harsher fuzz: a coin's own read said "no such position" once
 const v=venue(),x=runner(v);await start(x);const own=btc(v),c=top10[2]+'_USDT',n=v.pos.get(c+'|-1'),dual=v.trade.dualPositions;let bad=0;
 v.pos.set('BTC_USDT|1',own-100);v.pos.set(c+'|-1',n-50);v.trade.dualPositions=async k=>{if(bad<6){bad++;throw Object.assign(Error('POSITION_NOT_FOUND'),{code:'HTTP_400'})}return dual(k)};
 await wait(x,12);assert.ok(bad>=6);assert.equal(x.r.state.hedge.qty,own-100);assert.equal(x.r.state.lanes.length,10);assert.equal(x.r.state.lanes.find(l=>l.contract===c).out,50);assert.equal(stops(v).filter(t=>t.initial.contract===c&&t.initial.size===n-50).length,1);
 // free only when the list of all positions says so as well
 const w=venue(),y=runner(w),read=w.trade.dualPositions;w.pos.set(C(98)+'_USDT|1',7);w.trade.dualPositions=async k=>(await read(k)).map(r=>k===C(98)+'_USDT'?{...r,size:0}:r);
 await y.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});await go(y,T0+L);assert.ok(!shorts(w).includes(C(98)));assert.equal(y.r.status().look.skipped.find(k=>k.symbol===C(98)+'USDT').reason,'OTHER_POSITION');
 const u=venue(),z=runner(u),ask=u.trade.dualPositions;await z.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});u.pos.set('BTC_USDT|1',40);u.trade.dualPositions=async k=>(await ask(k)).map(r=>({...r,size:0}));
 await go(z,T0+L);assert.equal(z.r.lastError,'WEAK_BTC_TAKEN');assert.equal(u.sent.length,0);
 // a number that still moves is not a close by hand yet: the stop goes off between two reads
 // (and says so late: what it bought back is not counted twice)
 for(const late of [0,1,3]){
  const q=venue(),m=runner(q);await start(m);const d=top10[9]+'_USDT',had=q.pos.get(d+'|-1');q.pos.set(d+'|-1',had-500);await wait(m,1);q.stopThin=60;q.move(d,125);const get=q.trade.getTrigger;let slow=late;
  q.trade.getTrigger=async i=>{const t=await get(i);if(slow>0&&t.finish_as==='succeeded'){slow--;return {...t,status:'open',finish_as:undefined}}return t};
  await wait(m,16);assert.equal(q.pos.get(d+'|-1'),0,'nothing left behind');assert.equal(m.r.state.lanes.length,9);const done=m.r.status().closed.filter(t=>t.symbol===top10[9]+'USDT');assert.equal(done.length,1);assert.equal(stops(q).length,9);
 }
 // went off after the close by hand was booked: that is new
 const k=venue(),j=runner(k);await start(j);const e=top10[8]+'_USDT',all=k.pos.get(e+'|-1');k.pos.set(e+'|-1',all-500);const cut=k.trade.cancelTrigger;k.trade.cancelTrigger=async()=>{throw Object.assign(Error('busy'),{code:'HTTP_503'})};
 await wait(j,4);assert.equal(j.r.state.lanes.find(l=>l.contract===e).out,500);k.stopThin=60;k.pos.set(e+'|-1',all-500+30);k.move(e,125);k.trade.cancelTrigger=cut;await wait(j,16);assert.equal(k.pos.get(e+'|-1'),30-0,'the 30 by hand stand');assert.equal(j.r.state.lanes.length,9);
});
test('a stop whose answer was lost and that went off at once is counted, never laid a second time',async()=>{
 const v=venue(),x=runner(v);await start(x);const coin=top10[9],c=coin+'_USDT',own=v.pos.get(c+'|-1'),lay=v.trade.placeTrigger;
 // part of it closed by hand, a short by hand beside it: the stop for what is left goes off the moment it arrives, its answer never comes
 v.pos.set(c+'|-1',own-100);let laid=0;v.trade.placeTrigger=async b=>{const before=stops(v),r=await lay(b);if(b.initial.contract===c){laid++;for(const t of before)if(t.initial.contract===c)Object.assign(t,{status:'finished',finish_as:'cancelled'});v.pos.set(c+'|-1',own-100+400);v.move(c,125);throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'})}return r};
 await wait(x,12);assert.equal(laid,1);assert.equal(v.pos.get(c+'|-1'),400,'the hand one stands');const done=x.r.status().closed.filter(t=>t.symbol===coin+'USDT');assert.equal(done.length,1);assert.equal(done[0].reason,'STOP');
 assert.equal(x.r.state.laying.length,0);assert.equal(stops(v).length,9);assert.equal(v.sent.filter(b=>b.contract===c&&b.reduce_only).length,0);
});
test('a stop taken down while the price is past it: closed at market, Gate takes no stop below the price',async()=>{
 const v=venue(),x=runner(v);await start(x);const c=top10[9]+'_USDT',lay=v.trade.placeTrigger;let asked=0;v.trade.placeTrigger=async b=>{if(v.markOf(b.initial.contract)>=Number(b.trigger.price)){asked++;throw Object.assign(Error('AUTO_TRIGGER_PRICE'),{code:'HTTP_400'})}return lay(b)};
 v.deaf=true;for(const t of stops(v).filter(t=>t.initial.contract===c))Object.assign(t,{status:'finished',finish_as:'failed'});v.move(c,125);await wait(x,9);
 assert.equal(asked,0);assert.equal(v.pos.get(c+'|-1'),0);assert.equal(x.r.status().closed[0].reason,'STOP');assert.ok(!x.said.some(t=>t.includes('다시 걸리지 않아')));
});
test('what a stop bought back is counted once, whatever the clocks say and however late it says so',async()=>{
 // third review 2026-12-23 (N5): Gate's clock was compared with the server's; (N4): a counted stop was found again among the finished ones
 for(const skew of [-20_000,0,8000,20_000]){
  const v=venue(),x=runner(v);await start(x);const coin=top10[9],c=coin+'_USDT',get=v.trade.getTrigger;let quiet=Infinity;
  v.trade.getTrigger=async i=>{const t=await get(i);if(t.finish_as!=='succeeded')return t;if(quiet===Infinity)quiet=x.clock.now+30_000;return x.clock.now<quiet?{...t,status:'open',finish_as:undefined,finish_time:undefined}:{...t,finish_time:t.finish_time+skew/1000}};
  v.stopThin=300;v.move(c,125);v.deaf=true;v.move(c,95);v.deaf=false;await wait(x,16);
  assert.equal(v.pos.get(c+'|-1'),0,`nothing left behind, clocks ${skew} ms apart`);assert.equal(x.r.state.lanes.length,9);assert.equal(stops(v).length,9);
 }
 const v=venue(),x=runner(v);await start(x);const c=top10[9]+'_USDT',l=x.r.state.lanes.find(l=>l.contract===c);
 x.r.state.laying.push({contract:c,size:l.qty,price:l.stopPrice,lane:l.id,at:x.clock.now}); // a second one whose answer was lost and that never arrived
 v.stopThin=300;v.move(c,125);await wait(x,12);assert.equal(v.pos.get(c+'|-1'),0);assert.deepEqual(v.sent.filter(b=>b.contract===c&&b.reduce_only).map(b=>b.size),[450]);assert.equal(x.r.state.lanes.length,9);
 assert.ok(!x.said.some(t=>t.includes('정리 직후')),'no false alarm');await wait(x,20,60_000);assert.equal(x.r.state.laying.length,0);assert.equal(x.r.holds(top10[9]+'USDT'),false);
});
test('nothing is there any more and its stop can never be read: closed on record all the same, after some minutes',async()=>{
 const v=venue(),x=runner(v);await start(x);const c=top10[4]+'_USDT',id=x.r.state.lanes.find(l=>l.contract===c).stopId,get=v.trade.getTrigger;
 v.trade.getTrigger=async i=>{if(String(i)===id)throw Object.assign(Error('busy'),{code:'HTTP_503'});return get(i)};
 v.pos.set(c+'|-1',0);await assert.rejects(x.r.flatten({confirm:'GATE_WEAK_FLATTEN'}));await wait(x,60,15_000);assert.equal(x.r.state.lanes.length,0);assert.equal(x.r.state.hedge,null);assert.equal(btc(v),0);
});
test('one stop that cannot be read never keeps the others from getting theirs',async()=>{
 const v=venue(),x=runner(v);await start(x);const [a,b]=x.r.state.lanes.map(l=>({c:l.contract,id:l.stopId})),get=v.trade.getTrigger;
 for(const {id} of [a,b])Object.assign(v.triggers.get(id),{status:'finished',finish_as:'cancelled'});
 v.trade.getTrigger=async i=>{if(String(i)===a.id)throw Object.assign(Error('busy'),{code:'HTTP_503'});return get(i)};
 const on=c=>stops(v).filter(t=>t.initial.contract===c).length;await wait(x,3,61_000);assert.deepEqual([on(a.c),on(b.c)],[0,1]);assert.equal(x.r.lastError,'HTTP_503');
 v.trade.getTrigger=get;await wait(x,2,61_000);assert.deepEqual([on(a.c),on(b.c)],[1,1]);assert.equal(stops(v).length,10);assert.equal(x.r.lastError,null);
});
test('a BTC order of its own that arrives late is not taken for one by hand',async()=>{
 const v=venue(),x=runner(v),place=v.trade.placeOrder;let late=null;v.trade.placeOrder=async(b,o)=>{if(b.contract==='BTC_USDT'&&!b.reduce_only&&!late){o?.beforeSend?.();late=b;throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'})}return place(b,o)};
 await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});await go(x,T0+L);assert.ok(late);
 while(x.r.state.sent.length)await wait(x,1);await place(late);const n=btc(v); // after it was given up
 await wait(x,90);assert.ok(!x.said.some(t=>t.includes('직접 잡은 BTC 롱')));assert.equal(x.r.state.hedge.qty,btc(v));near(btc(v)/n,.5,.05);assert.ok(x.said.some(t=>t.includes('BTC 롱이 숏보다 많아져')),'twice the shorts: cut at once');assert.equal(x.r.state.lanes.length,10);
});
test('a stop that cannot be taken down keeps its coin: nobody else gets in there until the venue says it is gone',async()=>{
 for(const code of ['HTTP_503','HTTP_403','HTTP_429']){
  const v=venue(),x=runner(v,{dir:tmp()});await start(x);const c=C(98)+'_USDT',cancel=v.trade.cancelTrigger;let down=true;
  v.trade.cancelTrigger=async id=>{if(down)throw Object.assign(Error('X'),{code});return cancel(id)};
  v.drop.set(C(98),0);await go(x,T0+DAY+L);await wait(x,8);
  assert.ok(!shorts(v).includes(C(98)));assert.equal(stops(v).filter(t=>t.initial.contract===c).length,1);assert.equal(x.r.holds(C(98)+'USDT'),true,code);assert.equal(x.r.uses(C(98)+'USDT','SHORT'),true);
  // also after a restart
  const y=runner(v,{dir:x.dir,clock:x.clock});assert.equal(y.r.holds(C(98)+'USDT'),true);
  down=false;await wait(y,50,15_000);assert.equal(stops(v).filter(t=>t.initial.contract===c).length,0);assert.equal(y.r.holds(C(98)+'USDT'),false,'free again');
 }
});
test('stops whose answers were lost are found later and taken down, however many there are',async()=>{
 // three answers lost, the list does not show them yet: the short is closed again, none of the three stays behind
 const v=venue(),c=C(98)+'_USDT',place=v.trade.placeTrigger,list=v.trade.openTriggers;let laid=0,blind=true;
 v.trade.placeTrigger=async b=>{const r=await place(b);if(b.initial.contract===c&&laid<3){laid++;throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'})}return r};
 v.trade.openTriggers=async k=>k===c&&laid>0&&blind?[]:list(k);
 const x=runner(v);await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});await go(x,T0+L);assert.ok(!shorts(v).includes(C(98)));assert.equal(stops(v).filter(t=>t.initial.contract===c).length,3);assert.equal(x.r.holds(C(98)+'USDT'),true);
 blind=false;await wait(x,12,30_000);assert.equal(stops(v).filter(t=>t.initial.contract===c).length,0);assert.equal(x.r.holds(C(98)+'USDT'),false);assert.equal(stops(v).length,10);
 // one lost, a second one laid: the first is taken down while the short keeps the other
 const w=venue(),put=w.trade.placeTrigger,read=w.trade.openTriggers;let n=0,dark=true;
 w.trade.placeTrigger=async b=>{const r=await put(b);if(b.initial.contract===c&&n<1){n++;throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'})}return r};w.trade.openTriggers=async k=>k===c&&n===1&&dark?[]:read(k);
 const y=runner(w);await y.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});await go(y,T0+L);dark=false;assert.equal(stops(w).filter(t=>t.initial.contract===c).length,2);
 await wait(y,6,30_000);assert.equal(stops(w).filter(t=>t.initial.contract===c).length,1);assert.equal(y.r.status().positions.find(p=>p.symbol===C(98)+'USDT').stopOnVenue,true);
 // lost and never taken by the venue: forgotten after ten minutes
 const u=venue();let m=0;const lay=u.trade.placeTrigger;u.trade.placeTrigger=async b=>{if(b.initial.contract===c&&m<1){m++;throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'})}return lay(b)};
 const z=runner(u);await z.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});await go(z,T0+L);assert.equal(z.r.state.laying.length,1);await wait(z,24,30_000);assert.equal(z.r.state.laying.length,0);assert.equal(stops(u).length,10);
});
test('the BTC side is not taken off the record on a guess, and it never joins a BTC long by hand',async()=>{
 for(const armed of [true,false]){
  const v=venue(),x=runner(v);await start(x);v.move(top10[9]+'_USDT',125);await wait(x,3);if(!armed)await x.r.disarm();
  const had=btc(v),dual=v.trade.dualPositions;let no=2;v.trade.dualPositions=async k=>{if(k==='BTC_USDT'&&no>0){no--;throw Object.assign(Error('POSITION_NOT_FOUND'),{code:'HTTP_400'})}return dual(k)};
  await go(x,T0+BAR+6000);await wait(x,15,5000);near(btc(v)/had,.9,.01);assert.equal(x.r.state.hedge.qty,btc(v));assert.equal(x.r.owns('BTCUSDT','LONG',btc(v)*.0001),true);
 }
 const v=venue(),x=runner(v);await start(x);const own=btc(v);v.pos.set('BTC_USDT|1',own+200);v.drop.set(C(98),0);v.drop.set(C(97),1);
 await go(x,T0+DAY+L);assert.equal(x.r.lastError,'WEAK_BTC_TAKEN');assert.equal(shorts(v).length,8,'what is no longer weak leaves');assert.equal(opens(v).length,10,'nothing new');near(btc(v)-200,own*.8,own*.02);
 assert.equal(x.said.filter(t=>t.includes('직접 잡은 BTC 롱')).length,1,'told at once');await wait(x,220);assert.equal(x.said.filter(t=>t.includes('직접 잡은 BTC 롱')).length,2,'and with the reason when it is late');
 v.pos.set('BTC_USDT|1',btc(v)-200);await wait(x,20);assert.equal(shorts(v).length,10,'goes on once it is gone');near(btc(v)*5,x.r.status().shortUSD,250*1.2);
});
test('a look that cannot be finished is tried again without reading every candle again',async()=>{
 const v=venue(),x=runner(v);await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});v.pos.set('BTC_USDT|-1',3);v.levOf=c=>c==='BTC_USDT'?{leverage:'20',cross_leverage_limit:'0'}:{leverage:'0',cross_leverage_limit:'10'};
 await go(x,T0+L);const once=v.reads;for(let t=T0+L;t<T0+BAR;t+=30_000)await go(x,t);assert.equal(v.reads,once);assert.equal(v.sent.length,0);assert.ok(x.r.state.events.filter(e=>e.type==='LOOKED').length<=1);
});
test('a loss past the limit counts also when everything has just been closed',async()=>{
 const v=venue(),x=runner(v);await start(x,.25);v.btc=bar=>btcRows(bar,(bar-(T0+BAR))/BAR);await go(x,T0+2*BAR+5000);assert.deepEqual(shorts(v),[]);
 x.r.state.realizedSinceArm=-x.r.status().limitUSD-20;await wait(x,4);assert.equal(x.r.status().armed,false);assert.equal(x.r.status().stop.reason,'LOSS_LIMIT');assert.equal(x.r.status().flattening,false);
});
test('funding of a coin somebody else holds as well: its own share, from the applied rate',async()=>{
 const v=venue(),x=runner(v);await start(x);const a=top10[0],p=x.r.status().positions.find(p=>p.symbol===a+'USDT'),h=x.r.status().hedge;
 v.pos.set('BTC_USDT|-1',9000);v.pos.set(a+'_USDT|1',77);v.rates={BTCUSDT:[{t:T0+BAR,rate:.0001}],[a+'USDT']:[{t:T0+BAR,rate:-.002},{t:T0-BAR,rate:.5}]};
 v.income=[{symbol:'BTC-USDT',incomeType:'FUNDING_FEE',income:'44',time:T0+BAR},{symbol:a+'-USDT',incomeType:'FUNDING_FEE',income:'5',time:T0+BAR},{symbol:C(98)+'-USDT',incomeType:'FUNDING_FEE',income:'-.7',time:T0+BAR}];
 await wait(x,2);await go(x,T0+BAR+700_000);const s=x.r.status();near(s.hedge.fundingUSD,-h.size*50000*.0001,1e-3);near(s.positions.find(q=>q.symbol===p.symbol).fundingUSD,-p.size*v.markOf(a+'_USDT')*.002,1e-3);near(s.positions.find(q=>q.symbol===C(98)+'USDT').fundingUSD,-.7);
});

test('off: no new short, what it holds still leaves by rank and with a BTC rise, BTC only shrinks',async()=>{
 const v=venue(),x=runner(v,{dir:tmp()});await start(x);await x.r.disarm();
 assert.equal(shorts(v).length,10);v.drop.set(C(98),0);await go(x,T0+DAY+L);
 assert.equal(shorts(v).length,9);assert.equal(opens(v).length,10);assert.equal(x.r.holds('BTCUSDT'),true);
 v.btc=bar=>btcRows(bar,1);await go(x,T0+DAY+BAR+6000);assert.deepEqual(shorts(v),[]);assert.equal(btc(v),0);assert.equal(x.r.holds('BTCUSDT'),false);
 assert.equal(GateWeakLive.leftover(x.dir),false);
});
test('turned off in the middle of the look: no BTC is bought any more, so the shorts that stand alone are closed again',async()=>{
 const v=venue(),x=runner(v);let off=null;v.fail=b=>{if(b.contract===C(95)+'_USDT'&&!off)off=x.r.disarm();return null};
 await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});await go(x,T0+L);await off;assert.equal(opens(v).length,4);assert.equal(btc(v),0);
 await wait(x,6,3000);assert.deepEqual(shorts(v),[]);assert.equal(btc(v),0);assert.equal(stops(v).length,0);assert.ok(x.r.status().closed.every(c=>c.reason==='NO_HEDGE'));assert.ok(x.said.some(t=>t.includes('BTC 롱이 아직 없던 숏 4개')));
 // later on it is off with everything covered: nothing is closed
 const w=venue(),y=runner(w);await start(y);await y.r.disarm();await wait(y,4);assert.equal(shorts(w).length,10);
});
test('turned off while the candles are read: answered at once, nothing opened; what it held is still looked at',async()=>{
 const v=venue(),x=runner(v);await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});let off=null;x.r.klines=(k=>async(s,n)=>{if(!off&&s==='C050USDT')off=x.r.disarm();return k(s,n)})(x.r.klines);
 await go(x,T0+L);await off;assert.equal(v.sent.length,0);assert.ok(v.reads<120,'not all of them');
 const w=venue(),y=runner(w);await start(y);w.drop.set(C(98),0);let no=null;y.r.klines=(k=>async(s,n)=>{if(!no&&s==='C050USDT')no=y.r.disarm();return k(s,n)})(y.r.klines);
 await go(y,T0+DAY+L);await no;assert.equal(shorts(w).length,10);await wait(y,6);assert.equal(shorts(w).length,9);assert.equal(opens(w).length,10);
});
test('BTC cannot be bought: told within minutes, tried on, and after two hours the shorts are closed',async()=>{
 const v=venue(),x=runner(v);v.fail=b=>b.contract==='BTC_USDT'?Object.assign(Error('INSUFFICIENT_AVAILABLE'),{code:'HTTP_400'}):null;
 await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});await go(x,T0+L);assert.equal(shorts(v).length,10);
 await wait(x,30);assert.equal(x.said.filter(t=>t.includes('BTC 롱을 맞추지')).length,1);assert.equal(shorts(v).length,10);
 for(let i=0;i<130;i++)await go(x,x.clock.now+60_000);assert.deepEqual(shorts(v),[]);assert.ok(x.said.some(t=>t.includes('두 시간')));assert.equal(x.r.status().armed,true);
});
test('all closed by hand after it was turned off: the BTC side goes at once',async()=>{
 const v=venue(),x=runner(v);await start(x);await x.r.disarm();for(const c of top10)v.pos.set(c+'_USDT|-1',0);await wait(x,4);assert.equal(btc(v),0);assert.equal(x.r.status().hedge,null);
});
test('everything closed at once with the confirmation; what fails is tried again by itself, also after a restart',async()=>{
 const v=venue(),x=runner(v,{dir:tmp()});await start(x);await assert.rejects(x.r.flatten({}),{code:'CONFIRM_REQUIRED'});
 v.fail=b=>b.reduce_only&&b.contract===top10[0]+'_USDT'?Object.assign(Error('busy'),{code:'HTTP_503'}):null;v.forgets=true;
 await assert.rejects(x.r.flatten({confirm:'GATE_WEAK_FLATTEN'}),{code:'WEAK_FLATTEN_PARTIAL'});
 assert.deepEqual(shorts(v),[top10[0]]);assert.equal(x.r.status().armed,false);assert.equal(GateWeakLive.leftover(x.dir),true);
 await assert.rejects(x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'}),{code:'WEAK_STILL_CLOSING'});
 v.fail=null;v.forgets=false;const y=runner(v,{dir:x.dir,clock:x.clock,said:x.said});
 for(let i=0;i<20&&(shorts(v).length||btc(v));i++)await go(y,y.clock.now+5000);
 assert.deepEqual(shorts(v),[]);assert.equal(btc(v),0);await wait(y,2);assert.equal(y.r.status().flattening,false);assert.equal(stops(v).length,0);assert.equal(x.said.filter(t=>t.includes('모두 정리했습니다')).length,1);
});
test('switched off in the settings while it holds something: only closed',async()=>{
 const v=venue(),x=runner(v,{dir:tmp()});await start(x);const y=runner(v,{dir:x.dir,clock:x.clock,drainOnly:true});
 await wait(y,3);assert.deepEqual(shorts(v),[]);assert.equal(btc(v),0);await assert.rejects(y.r.arm({scale:1,confirm:'GATE_WEAK_ARM'}),{code:'GATE_WEAK_OFF'});
});

test('the loss limit counts open and closed losses since it was turned on, closes everything and stays off',async()=>{
 const v=venue(),x=runner(v);await start(x,.5);near(x.r.status().limitUSD,6000*.5*WEAK_STOP_PCT/100);const at=k=>{for(const c of top10)v.mark.set(c+'_USDT',(100-v.drop.get(c))*k)};
 at(1.09);await wait(x,3);assert.equal(x.r.status().stop,null,'9 % up: about $320 of $360');
 at(1.13);await wait(x,1);assert.equal(x.r.status().stop,null,'one read is not enough');at(1.05);await wait(x,1);assert.equal(x.r.status().armed,true);
 at(1.13);await wait(x,3);const s=x.r.status();
 assert.equal(s.armed,false);assert.equal(s.stop?.reason,'LOSS_LIMIT');assert.deepEqual(shorts(v),[]);assert.equal(btc(v),0);assert.equal(x.said.filter(t=>t.includes('손실 한도 도달')).length,1);assert.ok(s.closed.every(c=>c.reason==='LOSS_LIMIT'));
 await go(x,T0+DAY+L);assert.deepEqual(shorts(v),[]);
 // turned on again it starts from zero
 await x.r.arm({scale:.25,confirm:'GATE_WEAK_ARM'});assert.equal(x.r.status().sinceArmUSD,0);assert.equal(x.r.status().stop,null);
});

test('holes in the candles or too little margin: nothing is done, and it is tried again',async()=>{
 const v=venue(),x=runner(v);v.dark=new Set([C(1),C(2),C(3),C(4),C(5),C(6),C(7)].map(c=>c+'USDT'));
 await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});assert.equal(await go(x,T0+L),false);assert.equal(x.r.lastError,'WEAK_CANDLES_INCOMPLETE');assert.equal(v.sent.length,0);
 v.dark=null;await go(x,x.clock.now+5000);assert.equal(v.sent.length,0,'not before half a minute');await go(x,x.clock.now+60_000);assert.equal(shorts(v).length,10);
 const w=venue(),y=runner(w);w.available=200;await start(y);assert.equal(w.sent.length,0);assert.ok(y.said.some(t=>t.includes('증거금이 부족')));
 const b=venue(),z=runner(b);b.btc=bar=>btcRows(bar).filter(r=>r[0]!==bar-BAR);await z.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});await go(z,T0+L);assert.equal(b.sent.length,0);assert.match(z.r.lastError,/BTC_CANDLE/);
 await go(z,T0+31*60_000);assert.ok(z.said.some(t=>t.includes('늦어지고')));
});

test('an update waits for nothing half done: no new order while it installs, the look goes on after the restart',async()=>{
 const v=venue();let ok=true;const x=runner(v,{dir:tmp(),available:()=>ok});v.fail=b=>{if(b.contract===C(95)+'_USDT')ok=false;return null};
 await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});await go(x,T0+L);assert.equal(shorts(v).length,4);assert.equal(x.r.busy,false);
 ok=true;v.fail=null;const y=runner(v,{dir:x.dir,clock:x.clock});await wait(y,15,5000);
 assert.deepEqual(shorts(v),top10);assert.equal(opens(v).length,10);assert.equal(stops(v).length,10);near(btc(v)*5,y.r.status().shortUSD,5);
});

test('funding goes to the coin it was paid on, also when it arrives after the close',async()=>{
 const v=venue(),x=runner(v);await start(x);const a=top10[0],c=top10[9];
 v.income=[{symbol:a+'-USDT',incomeType:'FUNDING_FEE',income:'-1.5',time:T0+BAR},{symbol:'BTC-USDT',incomeType:'FUNDING_FEE',income:'-.4',time:T0+BAR},{symbol:'ZZZ-USDT',incomeType:'FUNDING_FEE',income:'9',time:T0+BAR},{symbol:a+'-USDT',incomeType:'TRADING_FEE',income:'-7',time:T0+BAR},{symbol:c+'-USDT',incomeType:'FUNDING_FEE',income:'2',time:T0+2*BAR}];
 await go(x,T0+BAR+700_000);let s=x.r.status();near(s.positions.find(p=>p.symbol===a+'USDT').fundingUSD,-1.5);near(s.hedge.fundingUSD,-.4);
 v.pos.set(c+'_USDT|-1',0);await go(x,T0+2*BAR+20_000);await go(x,T0+2*BAR+30_000);const before=x.r.status().closed[0].netUSD;
 await go(x,T0+2*BAR+900_000);s=x.r.status();near(s.closed[0].fundingUSD,2);near(s.closed[0].netUSD,before+2,1e-3);
});

test('a full disk: nothing new is opened, what is there can still be closed',async()=>{
 const v=venue(),x=runner(v,{dir:tmp()});await start(x);const file=path.join(x.dir,'gate-weak-live.json');
 fs.rmSync(x.dir,{recursive:true});fs.writeFileSync(x.dir,'not a folder');
 v.drop.set(C(98),0);await go(x,T0+DAY+L);assert.equal(opens(v).length,10);assert.ok(!shorts(v).includes(C(98)));assert.ok(x.said.some(t=>t.includes('저장하지 못하고')));
 await x.r.flatten({confirm:'GATE_WEAK_FLATTEN'});assert.deepEqual(shorts(v),[]);assert.equal(btc(v),0);assert.ok(file);fs.rmSync(x.dir);
});

test('for the manual ledger: its shorts for as long as they were there, BTC only at the moments it traded',async()=>{
 const v=venue(),x=runner(v);await start(x);const r=x.r.records();assert.equal(r.filter(t=>t.symbol!=='BTCUSDT').length,10);assert.ok(r.every(t=>t.origin==='weak'));
 const b=r.filter(t=>t.symbol==='BTCUSDT');assert.equal(b.length,1);assert.equal(b[0].openedAt,b[0].closedAt);
});
test('the totals keep what falls off the list of closed trades',async()=>{
 const v=venue(),x=runner(v,{dir:tmp()});await start(x);const st=x.r.state,one={direction:'SHORT',symbol:'AUSDT',netUSD:2,feesUSD:.5,fundingUSD:-.25,closedAt:1,openedAt:0};
 st.closed.push(...Array.from({length:2100},(_,i)=>i%3?{...one}:{...one,netUSD:-1}));const before=x.r.status().stats;assert.equal(before.trades,2100);
 await x.r.disarm();const s=x.r.status().stats;assert.equal(st.closed.length,2000);assert.deepEqual(s,before);near(s.shortNet,1400*2-700);near(s.funding,-525);
});

// ---- what the user sees ----------------------------------------------------------------
test('screens: the switch, what it holds and closed, and what is asked before it is turned on',async()=>{
 const {weakLiveHTML,weakAskText,weakSummaryCardHTML,WEAK_BADGE}=await import('../public/gate_weak_ui.js'),{gatePositionsHTML,gateClosedTradesHTML,gateMergedClosed,gateSummaryHTML}=await import('../public/gate_ui.js');
 const v=venue(),x=runner(v);await go(x,T0-30_000);const off=weakLiveHTML(x.r.status());
 assert.match(off,/○ OFF/);assert.match(off,/data-weak="arm"/);assert.match(off,/value="0\.25" selected/);assert.match(off,/−\$180/,'12 % of a quarter of $6,000');assert.doesNotMatch(off,/data-weak="flatten"/);
 const ask=weakAskText('arm',x.r.status());assert.match(ask,/1\/4 크기/);assert.match(ask,/\$60~\$225/);assert.match(ask,/약 \$180/);assert.match(ask,/약 13%를 잃었습니다/,'a quarter of 52 %');assert.match(ask,/BTC는 잡지 않습니다/);assert.doesNotMatch(ask,/BTC 롱|BTC를 롱/);
 await start(x);v.move(top10[2]+'_USDT',125);await wait(x,3);const st=x.r.status(),on=weakLiveHTML(st);
 assert.match(on,/● ON/);assert.match(on,/data-weak="disarm"/);assert.match(on,/지금 전부 정리하고 끄기/);assert.match(on,/다음 점검 12\/11 09:00/);assert.match(on,/손절 \(\+20%\)/);
 assert.equal((on.match(/<li class="gate-weak-row">/g)||[]).length,9+1+1,'nine shorts, BTC, one closed');assert.doesNotMatch(on,/undefined|NaN|\[object/);
 const s={configured:true,mode:'LIVE',positions:[],funds:{equity:6000,accountEquity:6000,accountAvailable:5000},stats:{trades:1,wins:1,netUSD:5}};
 const held=gatePositionsHTML(s,null,{weak:st});assert.match(held,/숏 9개 \+ BTC 롱/);assert.match(held,/href="#gateweak"/);assert.equal((held.match(/<article/g)||[]).length,1,'one card, not ten');
 assert.equal(weakSummaryCardHTML(null),'');assert.equal(weakSummaryCardHTML({positions:[]}),'');
 const list=gateClosedTradesHTML(gateMergedClosed([],null,null,st));assert.ok(list.includes(WEAK_BADGE));assert.match(list,/손절/);
 const sum=gateSummaryHTML(s,{weak:st});assert.match(sum,/처진 알트 숏 손익/);assert.match(sum,/단타\+수동\+처진 알트 숏/);assert.doesNotMatch(gateSummaryHTML(s,{weak:{armed:false,stats:{trades:0},positions:[]}}),/처진 알트 숏/,'nothing until it was used');
 assert.doesNotMatch(sum,/undefined|NaN/);
});

test('Telegram: weak summary sends only on big position/unrealized moves or lineup changes, and routes to dedicated channel when set',async()=>{
 const {AccountAlerts,formatWeakSummary,formatGateDailyReport,kstDay}=await import('../account_alerts.mjs');const {gateSummaryFigures}=await import('../gate_position_actions.mjs');
 const own=[...top10.map(c=>({symbol:c+'USDT',direction:'SHORT',origin:'weak',unrealized:1,avg:2,size:50,venueMargin:50})),{symbol:'BTCUSDT',direction:'LONG',origin:'weak',unrealized:-4,avg:50000,size:.02,venueMargin:50}];
 const rows=gateSummaryFigures(own),text=formatWeakSummary(rows),lines=text.split('\n');assert.equal(lines.length,13);assert.match(lines[0],/처진 알트 숏 10개 \+ BTC 롱<\/b>$/);assert.equal(lines[1],'미실현 <b>+$6.00</b> (+1.1%)');for(const c of top10)assert.ok(lines.includes(`🟢 <b>${c}</b>  <b>+$1.00</b> (+2.0%)`),c);assert.equal(lines[2],'🔴 <b>BTC</b>  <b>−$4.00</b> (−8.0%)');
 // Separate channel for weak summaries, separate cooldown from hand positions, and big-move-only gating.
 const sent=[],weakSent=[],a=new AccountAlerts({directory:tmp(),sendText:async t=>sent.push(t),sendSummaryText:async t=>sent.push(t),sendWeakSummaryText:async t=>weakSent.push(t)}),mine={symbol:'ETHUSDT',direction:'LONG',origin:'manual',unrealized:2,avg:1,mark:1,size:1};
 a.store.positionSummaryAlerts=true;a.store.positionSummaryIntervalMin=1;
 const minute=(at,hand,w=rows)=>Promise.all([a.checkPositionSummary({positions:hand,venue:'GATEIO',layout:'stacked',now:at}),a.checkPositionSummary({positions:w,venue:'GATEIO_WEAK',layout:'weak',now:at})]);
 let [x1,x2]=await minute(T0,[mine]);assert.ok(x1.sent&&x2.sent);assert.equal(sent.length,1);assert.equal(weakSent.length,1);assert.match(sent[0],/ETH/);assert.doesNotMatch(sent[0],/처진 알트/);assert.equal(weakSent[0],text);
 // Next minute with unchanged weak positions -> UNCHANGED (no spam)
 [x1,x2]=await minute(T0+60_000,[]);assert.equal(x1.reason,'NO_POSITIONS');assert.equal(x2.sent,false);assert.equal(x2.reason,'UNCHANGED');assert.equal(weakSent.length,1);
 // Small move (+2%p on one coin, +$1 total) -> still UNCHANGED
 const smallMove=rows.map((r,i)=>i===0?{...r,unrealized:2}:r);
 [,x2]=await minute(T0+120_000,[],smallMove);assert.equal(x2.sent,false);assert.equal(x2.reason,'UNCHANGED');
 // Big single-position move (+6%p ROE on coin 0: unrealized 1 -> 4 on margin 50) -> SENT
 const bigPosMove=rows.map((r,i)=>i===0?{...r,unrealized:4}:r);
 [,x2]=await minute(T0+180_000,[],bigPosMove);assert.ok(x2.sent);assert.equal(weakSent.length,2);
 // Same minute slot -> COOLDOWN
 [,x2]=await minute(T0+181_000,[],bigPosMove);assert.equal(x2.reason,'COOLDOWN');
 // Big total unrealized move (+$33 spread across 11 coins, each < 5%p ROE) -> SENT
 const bigTotalMove=bigPosMove.map(r=>({...r,unrealized:r.unrealized+2}));
 [,x2]=await minute(T0+240_000,[],bigTotalMove);assert.ok(x2.sent);assert.equal(weakSent.length,3);
 // Lineup change (one coin closed) -> SENT
 [,x2]=await minute(T0+300_000,[],bigTotalMove.slice(1));assert.ok(x2.sent);assert.equal(weakSent.length,4);
 a.store.positionSummaryAlerts=false;[,x2]=await minute(T0+360_000,[]);assert.equal(x2.reason,'DISABLED');
 const day=kstDay(T0),r=formatGateDailyReport({day,dailyByDay:{[day]:10},weakClosed:[{direction:'SHORT',closedAt:T0+1000,netUSD:3},{direction:'LONG',closedAt:T0+1000,netUSD:-1}],weakByDay:{[day]:-2.5}});
 assert.match(r,/처진 알트 숏: <b>−\$2\.50<\/b> \(정리 1건 · 승 1\)/);assert.match(r,/수동: <b>\+\$12\.50/);assert.match(r,/단타·처진 알트 숏을 뺀 값/);
 assert.match(formatGateDailyReport({day,dailyByDay:{[day]:10}}),/단타를 뺀 값/);assert.match(formatGateDailyReport({day,dailyByDay:{[day]:-1},weakByDay:{[day]:-1}}),/\(수수료·펀딩\)/);
});

test('manual panel: the same side of a coin it uses is refused, its stops are not in the list of orders to cancel',async()=>{
 const {listGateOrdersForPanel}=await import('../gate_manual_trade.mjs');
 const v=venue(),x=runner(v);assert.equal(x.r.uses('BTCUSDT','LONG'),false);await start(x);
 assert.equal(x.r.uses('BTCUSDT','LONG'),true);assert.equal(x.r.uses('BTCUSDT','SHORT'),false);assert.equal(x.r.uses(top10[0]+'USDT','SHORT'),true);assert.equal(x.r.uses(top10[0]+'USDT','LONG'),false);assert.equal(x.r.uses('ETHUSDT','SHORT'),false);
 const mine=await v.trade.placeTrigger({initial:{contract:'ETH_USDT',size:-1,price:'0',tif:'ioc',reduce_only:true},trigger:{strategy_type:0,price_type:1,price:'1',rule:2}});
 const rows=await listGateOrdersForPanel({tradeClient:v.trade,contracts:new Map(),hidden:x.r.stopIds()});assert.deepEqual(rows.map(r=>r.orderId),['tr:'+mine.id]);assert.equal((await listGateOrdersForPanel({tradeClient:v.trade,contracts:new Map()})).length,11);
 const src=fs.readFileSync(new URL('../gate_manual_trade.mjs',import.meta.url),'utf8');assert.ok(src.indexOf('weakUses(c.symbol,plan.side)')<src.indexOf('adapter.setLeverage('),'before anything is changed on the account');
});

test('server: made only for the real account, turned on by nothing but its own POST, off with 전체 정지, told apart everywhere',()=>{
 const src=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.equal((src.match(/gateWeakLive\.arm\(/g)||[]).length,1);assert.match(src,/'\/api\/gate\/weak\/arm','\/api\/gate\/weak\/disarm','\/api\/gate\/weak\/flatten'\]\.includes\(pathname\)&&req\.method==='POST'/);
 assert.match(src,/if\(wanted&&live\|\|left!==false\)try\{[\s\S]{0,900}gateWeakLive=new GateWeakLive\(/);
 assert.match(src,/function haltAllTrading[\s\S]*?gateWeakLive\.disarm\('HALT'\)/);assert.match(src,/function allIdle\(\)\{[^}]*gateWeakLive\?\.busy/);
 assert.match(src,/isBusy:symbol=>gateNetLive\?\.holds\(symbol\)===true\|\|gateWeakLive\?\.holds\(symbol\)===true/);
 assert.match(src,/held:\(\)=>new Set\(\[\.\.\.\(scalpGateExec\?\.heldSymbols\?\.\(\)\?\?\[\]\),\.\.\.\(gateWeakLive\?\.heldSymbols\(\)\?\?\[\]\)\]\)/,'the other runner leaves its coins alone');
 assert.match(src,/p\?\.origin!=='net'&&p\?\.origin!=='weak'/);assert.doesNotMatch(fs.readFileSync(new URL('../gate_weak_live.mjs',import.meta.url),'utf8'),/process\.env/);
});

// ---- shorts only (Sung 2026-12-28 "처진 알트 숏에 btc롱은 빼줬으면 해 자꾸 내 수동매매에 방해가 돼") --------------------------------------
test('shorts only is how the server runs it: no BTC is bought, and BTC is kept from nobody',async()=>{
 assert.equal(WEAK_BTC_SIDE,false);const plain=new GateWeakLive({trade:{},contracts:()=>{},tickers:()=>{},klines:()=>{}});assert.equal(plain.btc,false);
 assert.doesNotMatch(fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8').match(/gateWeakLive=new GateWeakLive\(\{[\s\S]*?\}\);/)[0],/\bbtc\b/);
 // Whatever is there of BTC by hand: long and short, on isolated margin, with orders on it. It is turned on, looks and sells all the same.
 const v=venue(),x=runner(v,{btc:false});v.pos.set('BTC_USDT|1',700);v.pos.set('BTC_USDT|-1',300);v.levOf=c=>c==='BTC_USDT'?{leverage:'20',cross_leverage_limit:'0'}:null;
 v.foreign.push({contract:'BTC_USDT',text:'web',size:50});await v.trade.placeTrigger({initial:{contract:'BTC_USDT',size:0,price:'0',tif:'ioc',is_close:true},trigger:{strategy_type:0,price_type:1,price:'60000',rule:1},order_type:'close-long-position'});x.held.add('BTCUSDT');
 v.available=460; // ten shorts of about $730 at ten times: $730 of margin would be more than half; with BTC beside them it would be twice that
 await x.r.arm({scale:.25,confirm:'GATE_WEAK_ARM'});assert.equal(await go(x,T0+L),true,x.r.lastError);
 assert.deepEqual(shorts(v),['BTC',...top10].sort());assert.ok(v.sent.every(o=>o.contract!=='BTC_USDT'));assert.equal(v.pos.get('BTC_USDT|1'),700);assert.equal(v.pos.get('BTC_USDT|-1'),300);assert.equal(v.set.has('BTC_USDT'),false,'its leverage is not touched');
 const s=x.r.status();assert.equal(s.btc,false);assert.equal(s.hedge,null);assert.equal(s.positions.length,10);assert.ok(s.positions.every(p=>p.stopOnVenue));
 for(const d of ['LONG','SHORT']){assert.equal(x.r.uses('BTCUSDT',d),false);assert.equal(x.r.owns('BTCUSDT',d,1),false)}
 assert.equal(x.r.holds('BTCUSDT'),false);assert.deepEqual([...x.r.heldSymbols()].sort(),top10.map(c=>c+'USDT').sort());
 for(let i=1;i<=6;i++)await go(x,T0+i*BAR+L);assert.ok(v.sent.every(o=>o.contract!=='BTC_USDT'));assert.equal(x.r.status().positions.length,10,'none is closed for want of a BTC side');
 assert.ok(!x.said.some(t=>/BTC 롱/.test(t)),x.said.join('\n'));assert.match(x.said[0],/숏으로 잡습니다 \(BTC는 잡지 않습니다\)/);
});

test('the BTC side is taken out while it holds one: its own part is sold at once, the shorts and their stops stay',async()=>{
 const v=venue(),dir=tmp(),x=runner(v,{dir});await start(x);const own=btc(v),before=x.r.status(),stands=stops(v).length;assert.ok(own>1000);
 v.pos.set('BTC_USDT|1',own+250); // 250 by hand on top of it, one position at Gate
 const n=v.sent.length,y=runner(v,{dir,clock:x.clock,btc:false});assert.equal(y.r.uses('BTCUSDT','LONG'),true,'until it is gone');
 await wait(y,1,3000);
 const sent=v.sent.slice(n);assert.equal(sent.length,1);assert.deepEqual([sent[0].contract,sent[0].size,sent[0].reduce_only,sent[0].tif],['BTC_USDT',-own,true,'ioc']);
 assert.equal(btc(v),250,'what was bought by hand stays');assert.deepEqual(shorts(v),top10);assert.equal(stops(v).length,stands);
 const s=y.r.status();assert.equal(s.armed,true);assert.equal(s.hedge,null);assert.equal(s.positions.length,10);assert.equal(s.closed[0].reason,'NO_BTC');near(s.sinceArmUSD,before.sinceArmUSD-own*.0001*50000*.0005,.02);
 assert.equal(y.said.length,1);assert.match(y.said[0],/BTC 롱이 모두 정리되었습니다 −\$\d+\.\d\d · 이제 이 방식은 BTC를 잡지 않아 직접 잡은 BTC와 섞이지 않습니다 · 숏 10개는 그대로 관리합니다/);
 for(const q of ['holds','uses'])assert.equal(y.r[q]('BTCUSDT','LONG'),false);assert.equal(y.r.owns('BTCUSDT','LONG',.01),false);
 await wait(y,20);for(let i=1;i<=6;i++)await go(y,T0+i*BAR+L);assert.equal(btc(v),250);assert.equal(v.sent.slice(n+1).filter(o=>o.contract==='BTC_USDT').length,0);assert.equal(y.said.filter(t=>/BTC 롱/.test(t)).length,1,'said once');
 // The manual ledger still knows the moment it traded BTC.
 assert.ok(y.r.records().some(r=>r.symbol==='BTCUSDT'));
});

test('taking the BTC side out: less is there than on record, no answer, or a refusal; never more than its own, and tried until it is gone',async()=>{
 // Part of it had been closed by hand while the server was away.
 {const v=venue(),dir=tmp(),x=runner(v,{dir});await start(x);const own=btc(v);v.pos.set('BTC_USDT|1',own-400);
  const y=runner(v,{dir,clock:x.clock,btc:false});await wait(y,6);assert.equal(btc(v),0);assert.equal(y.r.status().hedge,null);const c=y.r.status().closed.filter(t=>t.symbol==='BTCUSDT');assert.deepEqual(c.map(t=>t.reason).sort(),['BY_HAND','NO_BTC']);
  assert.ok(!y.said.some(t=>/다시 맞춥니다/.test(t)),'nothing is bought again')}
 // All of it closed by hand.
 {const v=venue(),dir=tmp(),x=runner(v,{dir});await start(x);v.pos.set('BTC_USDT|1',0);const n=v.sent.length,y=runner(v,{dir,clock:x.clock,btc:false});await wait(y,6);assert.equal(y.r.status().hedge,null);assert.equal(v.sent.slice(n).filter(o=>o.contract==='BTC_USDT').length,0);assert.equal(y.r.status().positions.length,10)}
 // The order is turned away for a while: told after three minutes, tried on, done as soon as it goes. The bars and the daily look go on.
 {const v=venue(),dir=tmp(),x=runner(v,{dir});await start(x);const place=v.trade.placeOrder;let down=true;v.trade.placeOrder=async(b,o)=>{if(down&&b.contract==='BTC_USDT')throw Object.assign(Error('SERVER_ERROR'),{code:'HTTP_400'});return place(b,o)};
  const y=runner(v,{dir,clock:x.clock,btc:false});await wait(y,30);assert.ok(btc(v)>0);assert.equal(y.said.filter(t=>/정리가 끝나지 않았습니다/.test(t)).length,1);assert.equal(y.r.status().positions.length,10,'the shorts are looked after meanwhile');
  for(let i=1;i<=6;i++)await go(y,T0+i*BAR+L);assert.ok(btc(v)>0);assert.equal(y.r.status().nextAt,T0+2*DAY,'the next day was looked at');assert.equal(y.r.state.lastBar,T0+6*BAR);assert.ok(stops(v).length===10);
  down=false;await wait(y,2);assert.equal(btc(v),0);assert.equal(y.r.status().hedge,null);assert.equal(y.said.filter(t=>/BTC 롱이 모두 정리되었습니다/.test(t)).length,1)}
 // The answer to it is lost: looked up, not sent a second time on the part by hand.
 {const v=venue(),dir=tmp(),x=runner(v,{dir});await start(x);const own=btc(v);v.pos.set('BTC_USDT|1',own+90);const place=v.trade.placeOrder;let lost=1;v.trade.placeOrder=async(b,o)=>{const r=await place(b,o);if(b.contract==='BTC_USDT'&&lost-->0)throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'});return r};
  const y=runner(v,{dir,clock:x.clock,btc:false});await wait(y,8);assert.equal(btc(v),90);assert.equal(y.r.status().hedge,null);assert.equal(y.r.state.sent.length,0);assert.equal(y.said.filter(t=>/BTC 롱이 모두 정리되었습니다 −/.test(t)).length,1,'told also when it is known later')}
});

test('taking the BTC side out: an order Gate knows nothing of is never sold a second time out of a long by hand',async()=>{
 const gone=Object.assign(Error('ORDER_NOT_FOUND'),{code:'HTTP_404'}),lose=Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'});
 // arrives: it is carried out, only its answer is lost. blind: for how long neither the order nor its trade is found.
 const setUp=async(hand,arrives,{by=0,blind=Infinity,turns=12}={})=>{
  const v=venue(),dir=tmp(),x=runner(v,{dir});await start(x);const own=btc(v),t0=x.clock.now;v.pos.set('BTC_USDT|1',own+hand);const place=v.trade.placeOrder,get=v.trade.getOrder,trades=v.trade.myTrades,n=v.sent.length;let first=true;
  v.trade.placeOrder=async(b,o)=>{if(b.contract!=='BTC_USDT'||!first)return place(b,o);first=false;if(arrives)await place(b,o);v.pos.set('BTC_USDT|1',btc(v)+by);throw lose};
  v.trade.getOrder=async id=>{if(String(id).startsWith(WEAK_TEXT+'c')&&x.clock.now-t0<blind)throw gone;return get(id)};v.trade.myTrades=async q=>q?.contract==='BTC_USDT'&&x.clock.now-t0<blind?[]:trades(q);
  const y=runner(v,{dir,clock:x.clock,btc:false});await wait(y,turns);
  return {v,y,own,sold:v.sent.slice(n).filter(o=>o.contract==='BTC_USDT').map(o=>-o.size)};
 };
 for(const hand of [0,250,5000]){
  const a=await setUp(hand,true);assert.deepEqual(a.sold,[a.own],`beside ${hand}`);assert.equal(btc(a.v),hand);assert.equal(a.y.r.status().hedge,null);assert.equal(a.y.r.status().positions.length,10);
  assert.equal(a.y.said.filter(t=>/BTC 롱이 모두 정리되었습니다 −/.test(t)).length,1);assert.equal(a.y.r.state.sent.length,0);assert.equal(a.y.r.status().closed[0].reason,'NO_BTC');
  // It never got there: nothing has changed on the venue, so it is sold after all.
  const b=await setUp(hand,false);assert.deepEqual(b.sold,[b.own]);assert.equal(btc(b.v),hand);assert.equal(b.y.r.status().hedge,null);
 }
 // Bought or sold by hand in the same seconds: nothing more is sent before the order was looked for much longer.
 for(const by of [300,-100]){
  const c=await setUp(500,true,{by,blind:300_000});assert.deepEqual(c.sold,[c.own]);assert.ok(c.y.r.state.sent.length===1);assert.equal(btc(c.v),500+by);await wait(c.y,30);assert.deepEqual(c.sold,[c.own]);assert.equal(c.v.sent.filter(o=>o.contract==='BTC_USDT'&&o.reduce_only).length,1,'found later: not sold again');assert.equal(btc(c.v),500+by);assert.equal(c.y.r.status().hedge,null);
  const d=await setUp(500,false,{by,turns:90});assert.deepEqual(d.sold,[d.own]);assert.equal(btc(d.v),500+by,'his part is whole');assert.equal(d.y.r.status().hedge,null);
 }
});

test('shorts only: turned off in the middle of the look, or a bar that cannot be finished: what is short stays with its stop',async()=>{
 const v=venue(),x=runner(v,{btc:false});await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});let n=0;const place=v.trade.placeOrder;
 v.trade.placeOrder=async(b,o)=>{const r=await place(b,o);if(++n===4)void x.r.disarm();return r};await go(x,T0+L);v.trade.placeOrder=place;await wait(x,30);
 const held=shorts(v);assert.ok(held.length>=3&&held.length<10,String(held.length));assert.equal(stops(v).length,held.length);assert.equal(x.r.status().armed,false);assert.ok(!x.said.some(t=>/BTC/.test(t.replace('(BTC는 잡지 않습니다)',''))),x.said.join('\n'));assert.match(x.said.join('\n'),/숏 \d개는 손절·매일 점검/);
 // Candles that cannot be read for hours: with a BTC side the shorts would be closed after two hours.
 const w=venue(),y=runner(w,{btc:false});await start(y);w.dark=new Set(['BTCUSDT']);for(let i=0;i<10;i++)await go(y,T0+BAR+L+i*900_000);assert.equal(y.r.status().positions.length,10);assert.equal(stops(w).length,10);
});

test('shorts only: a sharp BTC rise still closes everything for 48 hours, the loss limit counts the shorts alone',async()=>{
 const v=venue(),x=runner(v,{btc:false});await start(x);v.btc=bar=>btcRows(bar,1);await go(x,T0+BAR+5000);
 assert.deepEqual(shorts(v),[]);assert.equal(stops(v).length,0);assert.equal(x.r.status().resting,true);assert.match(x.said.at(-1),/모두 정리했습니다 · 숏 10개 [+−]\$/);assert.ok(v.sent.every(o=>o.contract!=='BTC_USDT'));
 const w=venue(),y=runner(w,{btc:false});await start(y);for(const c of top10)w.mark.set(c+'_USDT',w.markOf(c+'_USDT')*1.12);await wait(y,4);
 assert.equal(y.r.status().armed,false);assert.equal(y.r.status().stop.reason,'LOSS_LIMIT');assert.deepEqual(shorts(w),[]);
});

test('screens without a BTC side: it is not spoken of, but what is left of one is shown until it is gone',async()=>{
 const {weakLiveHTML,weakAskText,weakSummaryCardHTML,WEAK_REASON}=await import('../public/gate_weak_ui.js'),{gateSwitchesHTML}=await import('../public/gate_ui.js');
 const v=venue(),x=runner(v,{btc:false});await start(x);const st=x.r.status(),on=weakLiveHTML(st);
 assert.doesNotMatch(on.replace(/BTC 급등/g,''),/BTC/);assert.match(on,/<span>숏 금액<\/span>/);assert.doesNotMatch(weakSummaryCardHTML(st),/BTC/);assert.doesNotMatch(weakAskText('flatten',st)+weakAskText('disarm',st),/BTC/);assert.doesNotMatch(on,/undefined|NaN/);
 assert.match(gateSwitchesHTML({weak:st,net:null,manual:null}),/매일 약한 알트 10개 숏 ·/);assert.ok(WEAK_REASON.NO_BTC);
 const left=runner(venue());await start(left);const l=left.r.status();assert.match(weakLiveHTML(l),/남은 BTC 롱 \$/);assert.match(weakAskText('flatten',l),/숏과 BTC 롱/);assert.match(weakSummaryCardHTML(l),/BTC 롱 금액/);
});

test('the list of price orders is read to its end, a hundred at a time',async()=>{
 const make=(n,body=null)=>{const asked=[],all=Array.from({length:n},(_,i)=>`{"id":${100000000000000000n+BigInt(i)},"status":"open","initial":{"contract":"${i%2?'BTC_USDT':'ETH_USDT'}","size":1}}`);
  return {asked,c:new GateTradeClient({apiKey:'k'.repeat(10),secret:'s'.repeat(10),mode:'LIVE',fetcher:async url=>{const u=new URL(url),k=u.searchParams.get('contract'),from=Number(u.searchParams.get('offset')||0);asked.push(u.search);return new Response(body??'['+all.filter(t=>!k||t.includes(k)).slice(from,from+Number(u.searchParams.get('limit')||100)).join()+']',{status:200,headers:{'content-type':'application/json'}})}})}};
 for(const [n,calls] of [[0,1],[99,1],[100,2],[230,3]]){const {c,asked}=make(n),rows=await c.openTriggers();assert.equal(rows.length,n);assert.equal(new Set(rows.map(t=>String(t.id_string??t.id))).size,n,'none twice, long numbers kept');assert.equal(asked.length,calls);assert.equal(asked[0],'?status=open','the first question is the old one')}
 const {c}=make(230);assert.equal((await c.openTriggers('ETH_USDT')).length,115);assert.deepEqual(await make(5,'{"label":"x"}').c.openTriggers(),{label:'x'},'no list: handed on as it is');
 const f=make(3);await f.c.finishedTriggers('ETH_USDT');assert.deepEqual(f.asked,['?contract=ETH_USDT&status=finished&limit=100']);
});
test('positions on the account carry their owner',()=>{
 const rows=[{symbol:'AUSDT',direction:'SHORT',size:5},{symbol:'BUSDT',direction:'LONG',size:1},{symbol:'CUSDT',direction:'SHORT',size:1},{symbol:'DUSDT',direction:'LONG',size:1}];
 assert.deepEqual(tagGateOrigins(rows,new Set(['BUSDT']),s=>s==='CUSDT',s=>s==='AUSDT').map(r=>r.origin),['weak','scalp','net','manual']);
});

// ---- found by Neon's audit before the first order (2026-12-23) ---------------------------------
test('Gate: 205 for a price order means that there is none, for taking one down that it is refused; the time limit goes into the header',async()=>{
 const calls=[],client=status=>new GateTradeClient({apiKey:'k'.repeat(12),secret:'s'.repeat(12),mode:'LIVE',now:()=>1_700_000_000_000,fetcher:async(url,o)=>{calls.push({url,...o});return status===205?new Response(null,{status}):new Response('{"id":1,"size":1,"left":0}',{status:200})}});
 await assert.rejects(client(205).getTrigger('7'),{code:'HTTP_404',message:'AUTO_ORDER_NOT_FOUND'});await assert.rejects(client(205).cancelTrigger('7'),{code:'HTTP_400'});
 await assert.rejects(client(205).account(),{code:'RESPONSE_NOT_JSON'},'nowhere else');
 calls.length=0;await client(200).placeOrder({contract:'A_USDT',size:1},{expireAt:1_700_000_020_000.7});await client(200).placeOrder({contract:'A_USDT',size:1});
 assert.equal(calls[0].headers['x-gate-exptime'],'1700000020000');assert.equal('x-gate-exptime' in calls[1].headers,false);assert.equal(calls[0].headers.SIGN,calls[1].headers.SIGN,'not part of what is signed');
});
test('a stop that Gate no longer knows gets laid again, also through the real client (205)',async()=>{
 const v=venue(),x=runner(v);await start(x);const l=x.r.state.lanes[0],client=new GateTradeClient({apiKey:'k'.repeat(12),secret:'s'.repeat(12),mode:'LIVE',fetcher:async()=>new Response(null,{status:205})});
 v.triggers.delete(l.stopId);const get=v.trade.getTrigger;v.trade.getTrigger=async id=>v.triggers.has(String(id))?get(id):client.getTrigger(id);
 await wait(x,3,61_000);assert.equal(stops(v).filter(t=>t.initial.contract===l.contract).length,1);assert.equal(x.r.lastError,null);
});
test('every order has a time limit shorter than the wait before it is given up: one that comes later buys back nobody\'s short',async()=>{
 const v=venue(),x=runner(v),place=v.trade.placeOrder,limits=[];let held=null;
 v.trade.placeOrder=async(b,o)=>{assert.ok(o?.expireAt>x.clock.now&&o.expireAt<=x.clock.now+20_000,'a time limit');limits.push(o.expireAt-x.clock.now);if(b.reduce_only&&!held&&b.contract===C(98)+'_USDT'){held={b,o};throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'})}return place(b,o)};
 await start(x);const c=C(98)+'_USDT',own=x.r.state.lanes.find(l=>l.contract===c).qty;v.pos.set(c+'|-1',own+300);await wait(x,2);
 v.drop.set(C(98),0);await go(x,T0+DAY+L);assert.ok(held);const sent=x.r.state.sent.find(r=>r.contract===c).at;
 while(x.r.state.sent.some(r=>r.contract===c))await wait(x,1);assert.ok(x.clock.now-sent>=30_000);
 await wait(x,8);assert.equal(v.pos.get(c+'|-1'),300,'its own is closed, the one by hand stays');assert.ok(x.clock.now>held.o.expireAt,'Gate would turn the first one away by now');assert.ok(limits.every(n=>n<30_000));
});
test('a time limit Gate will not have never keeps something from being closed',async()=>{
 for(const [word,code] of [['REQUEST_EXPIRED','HTTP_400'],['REQUEST_EXPIRED','HTTP_401'],['request expired','HTTP_403'],['SOMETHING_ELSE','HTTP_400']]){
  const v=venue(),x=runner(v),place=v.trade.placeOrder,expired=/expired/i.test(word);let on=expired;v.trade.placeOrder=async(b,o)=>{if(on&&o?.expireAt)throw Object.assign(Error(word),{code});return place(b,o)};
  await start(x);on=true;assert.equal(shorts(v).length,10,word+code);assert.ok(btc(v)>0);
  await x.r.flatten({confirm:'GATE_WEAK_FLATTEN'});assert.deepEqual(shorts(v),[]);assert.equal(btc(v),0);
  assert.equal(x.r.status().events.some(e=>e.type==='CLOCK_APART'),expired);assert.equal(x.said.filter(t=>t.includes('시계')).length,expired?1:0);
 }
 // what opens something is sent once: turned away by a name nobody knows it is passed over, never sent a second time without its time limit
 for(const word of ['BALANCE_NOT_ENOUGH','CANCEL_ONLY','TOO_MANY_ORDERS','SOMETHING_ELSE']){
  const v=venue(),x=runner(v),place=v.trade.placeOrder,all=[];v.trade.placeOrder=async(b,o)=>{all.push([b,o]);if(b.contract===C(98)+'_USDT'||b.contract==='BTC_USDT'&&!v.btcOpen)throw Object.assign(Error(word),{code:'HTTP_400'});return place(b,o)};
  await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});await go(x,T0+L);assert.ok(!shorts(v).includes(C(98)));assert.equal(x.r.status().look.skipped.find(k=>k.symbol===C(98)+'USDT').reason,word);
  assert.equal(all.filter(([b])=>b.contract===C(98)+'_USDT').length,1);assert.ok(all.every(([,o])=>o?.expireAt>0),'always with a time limit');
 }
 // a refusal of the order itself is not tried a second time
 const v=venue(),x=runner(v);await start(x);let n=0;const place=v.trade.placeOrder;v.trade.placeOrder=async(b,o)=>{if(b.reduce_only&&b.contract!=='BTC_USDT'){n++;throw Object.assign(Error('CONTRACT_IN_DELISTING'),{code:'HTTP_400'})}return place(b,o)};
 v.drop.set(C(98),0);await go(x,T0+DAY+L);assert.equal(n,1);
});
/** The stop of a coin goes off and buys back `fill`, and Gate gives no number for its order. tape: its trades can be read. */
const unnamed=(v,c,fill,{tape=true,price=119.7}={})=>{
 const t=stops(v).find(t=>t.initial.contract===c),o={id:String(v.id++),contract:c,size:t.initial.size,left:t.initial.size-fill,fill:price,text:'api'};
 v.pos.set(c+'|-1',(v.pos.get(c+'|-1')??0)-fill);if(tape){v.orders.set(o.id,o);v.filled(o,fill,price)}Object.assign(t,{status:'finished',finish_as:'succeeded',trade_id:0,finish_time:v.clock.now/1000});return o;
};
/** Somebody else trades in the coin: n contracts more (or less) on one side of it. */
const byHand=(v,c,n,{side=-1,text='web',...more}={})=>{const o={id:String(v.id++),contract:c,size:side*n,left:0,fill:v.markOf(c),text,...more};v.pos.set(c+'|'+side,(v.pos.get(c+'|'+side)??0)+n);v.orders.set(o.id,o);v.filled({...o,size:Math.sign(o.size)},Math.abs(n),o.fill)};
const bad=(code='HTTP_502')=>async()=>{throw Object.assign(Error('bad gateway'),{code})};
test('a stop whose order Gate does not name: it is found by its trades, else what is still there tells',async()=>{
 for(const tape of [true,false])for(const part of [.2,1]){
  const v=venue(),x=runner(v);await start(x);const l=x.r.state.lanes[2],c=l.contract,n=Math.floor(l.qty*part);unnamed(v,c,n,{tape});await wait(x,12);
  assert.equal(v.pos.get(c+'|-1'),0,`${part}`);const s=x.r.status(),one=s.closed.filter(t=>t.symbol===l.symbol);assert.equal(one.length,1);assert.equal(one[0].reason,'STOP');assert.equal(x.r.lastError,null);assert.equal(shorts(v).length,9);
  if(tape&&part===1)near(one[0].exit,119.7);
 }
 // all of it on the trades: settled at once, not after forty seconds; named, but the order itself is not known to Gate any more: the same
 for(const named of [false,true]){const v=venue(),x=runner(v);await start(x);const l=x.r.state.lanes[2],c=l.contract,t=stops(v).find(t=>t.initial.contract===c),o=unnamed(v,c,l.qty);if(named){t.trade_id=o.id;v.orders.delete(o.id)}await wait(x,2,31_000);const one=x.r.status().closed.find(t=>t.symbol===l.symbol);near(one.exit,119.7);assert.equal(one.reason,'STOP')}
 // named after a few seconds: its own fill counts
 {const v=venue(),x=runner(v);await start(x);const l=x.r.state.lanes[2],c=l.contract,t=stops(v).find(t=>t.initial.contract===c);unnamed(v,c,l.qty,{tape:false});await wait(x,2);v.orders.set('77',{id:'77',contract:c,size:l.qty,left:0,fill:119.5,text:'ao'});t.trade_id='77';await wait(x,8);near(x.r.status().closed.find(t=>t.symbol===l.symbol).exit,119.5)}
 // with a short by hand in it when it went off: the trades tell, also when it filled in part only. Not even on the trades: said, and what
 // is by hand is left alone
 for(const part of [1,.2]){const v=venue(),x=runner(v);await start(x);const l=x.r.state.lanes[2],c=l.contract;byHand(v,c,300);await wait(x,2);unnamed(v,c,Math.floor(l.qty*part));await wait(x,12,20_000);assert.equal(v.pos.get(c+'|-1'),300,`${part}`);assert.ok(!x.r.state.lanes.some(k=>k.contract===c));assert.equal(x.said.filter(t=>t.includes('체결된 수량을 읽지 못했습니다')).length,0)}
 {const v=venue(),x=runner(v);await start(x);const l=x.r.state.lanes[2],c=l.contract;byHand(v,c,300);await wait(x,2);unnamed(v,c,l.qty,{tape:false});await wait(x,12,20_000);assert.equal(v.pos.get(c+'|-1'),300);assert.ok(!x.r.state.lanes.some(k=>k.contract===c));assert.equal(x.said.filter(t=>t.includes('체결된 수량을 읽지 못했습니다')).length,1)}
 // somebody goes short in the same coin right after it, before anything is settled: that one stays, also when it is as large or larger,
 // after a restart, and when a part of its own was left over. Seen before that (reads): also without the trades
 for(const tape of [true,false])for(const part of [1,.2])for(const by of [.5,1,2])for(const again of [false,true])for(const seen of tape?[true,false]:[true]){
  const v=venue(),x=runner(v,{dir:again?tmp():null});await start(x);await wait(x,2);const l=x.r.state.lanes[2],c=l.contract,own=l.qty,hand=Math.floor(own*by);unnamed(v,c,Math.floor(own*part),{tape});
  if(seen)await wait(x,2);byHand(v,c,hand);if(seen)await wait(x,1);
  const y=again?runner(v,{dir:x.dir,clock:x.clock}):x;await wait(y,20,12_000);
  assert.equal(v.pos.get(c+'|-1'),hand,JSON.stringify({tape,part,by,again,seen}));assert.ok(!y.r.state.lanes.some(k=>k.contract===c));assert.equal(y.r.status().closed.filter(t=>t.symbol===l.symbol).length,1);assert.equal(y.r.lastError,null);
 }
 // what others bought in the coin is not taken for it, and more than a page of trades is read to its end
 {const v=venue(),x=runner(v);await start(x);const l=x.r.state.lanes[2],c=l.contract,n=Math.floor(l.qty/5);byHand(v,c,300);await wait(x,2);unnamed(v,c,n);
  for(let i=0;i<130;i++)v.filled({id:'70'+i,contract:c,size:50},50,119,['t-scalp_1','web','app','liquidation','api'][i%5]);await wait(x,12,20_000);assert.equal(v.pos.get(c+'|-1'),300);assert.equal(x.r.status().closed.find(t=>t.symbol===l.symbol).reason,'STOP')}
});
test('half of an unnamed stop filled and somebody else bought in the same seconds: that is not taken for the other half',async()=>{
 for(const text of ['api','ao-9'])for(const hand of [400,0])for(const finish of [true,false]){
  const v=venue(),x=runner(v);await start(x);const l=x.r.state.lanes[2],c=l.contract,k=c+'|-1';if(hand)byHand(v,c,hand);await wait(x,3);
  const t=stops(v).find(t=>t.initial.contract===c);unnamed(v,c,Math.floor(l.qty/2));if(!finish)t.finish_time=0;
  // Somebody's own short is bought back, or a long is opened.
  if(hand)byHand(v,c,-hand,{text});else byHand(v,c,400,{side:1,text});
  await wait(x,12,20_000);assert.equal(v.pos.get(k),0,JSON.stringify({text,hand,finish}));if(!hand)assert.equal(v.pos.get(c+'|1'),400);
  assert.ok(!x.r.state.lanes.some(q=>q.contract===c));assert.equal(x.r.status().closed.find(q=>q.symbol===l.symbol).reason,'STOP');
 }
});
test('an order of somebody else for just as much as the stop is not taken for it, resting or done, and nothing waits for ever',async()=>{
 for(const kind of ['resting','resting, no tif','another time','the same second']){
  const v=venue(),x=runner(v,{dir:tmp()});await start(x);const l=x.r.state.lanes[2],c=l.contract,k=c+'|-1',own=l.qty,hand=kind==='the same second'?own:400;byHand(v,c,hand);await wait(x,3);
  // A buy order of the same size, partly or wholly filled a moment before the stop, which buys back half.
  const n=kind==='the same second'?own:100,o={id:String(v.id++),contract:c,size:own,left:own-n,fill:119,text:'api',status:kind.startsWith('resting')?'open':'finished',...(kind==='resting'?{tif:'gtc'}:{}),create_time:x.clock.now/1000-(kind==='another time'?600:1)};
  v.pos.set(k,v.pos.get(k)-n);v.orders.set(o.id,o);v.filled(o,n,119);unnamed(v,c,Math.floor(own/2));
  await wait(x,20,20_000);assert.ok(!x.r.state.lanes.some(q=>q.contract===c),kind);assert.equal(x.r.lastError,null);
  // Two alike: nobody can tell which one it was. That is said, and what is by hand is left alone.
  if(kind==='the same second')assert.equal(x.said.filter(t=>t.includes('체결된 수량을 읽지 못했습니다')).length,1);else assert.equal(v.pos.get(k),hand-n,kind);
  await x.r.flatten({confirm:'GATE_WEAK_FLATTEN'}).catch(()=>{});await wait(x,6);assert.equal(x.r.status().flattening,false);assert.equal(btc(v),0);
 }
});
test('the trades, or the stop itself, cannot be read for a long time: a short by hand in the same coin is never closed for it',async()=>{
 // It went off, unnamed, and the trades are down: written down as gone after a while, and said.
 {const v=venue(),x=runner(v);await start(x);const l=x.r.state.lanes[2],c=l.contract;byHand(v,c,300);await wait(x,3);unnamed(v,c,l.qty);v.trade.myTrades=bad();await wait(x,4);
  await x.r.flatten({confirm:'GATE_WEAK_FLATTEN'}).catch(()=>{});await wait(x,120,10_000);assert.equal(v.pos.get(c+'|-1'),300);assert.equal(btc(v),0);assert.equal(x.r.status().flattening,false);assert.equal(x.said.filter(t=>t.includes('체결된 수량을 읽지 못했습니다')).length,1)}
 // Whether it went off cannot be read at all: nothing is closed there, told every half an hour; the stop, if it still stands, stays.
 for(const fired of [true,false]){const v=venue(),x=runner(v);await start(x);const l=x.r.state.lanes[2],c=l.contract,own=l.qty;byHand(v,c,300);await wait(x,3);if(fired)unnamed(v,c,own);const get=v.trade.getTrigger;v.trade.getTrigger=async id=>String(id)===l.stopId||v.triggers.get(String(id))?.initial.contract===c?bad()():get(id);
  await x.r.flatten({confirm:'GATE_WEAK_FLATTEN'}).catch(()=>{});await wait(x,200,10_000);assert.equal(v.pos.get(c+'|-1'),300+(fired?0:own));assert.equal(x.r.state.lanes.length,1);if(!fired)assert.equal(stops(v).filter(t=>t.initial.contract===c).length,1);assert.ok(x.said.some(t=>t.includes('정리가 끝나지 않았습니다')));
  // It can be read again: what is its own goes, and nothing else.
  v.trade.getTrigger=get;await wait(x,40,10_000);assert.equal(v.pos.get(c+'|-1'),300);assert.equal(x.r.state.lanes.length,0);assert.equal(stops(v).length,0);assert.equal(btc(v),0)}
});
test('its stop went off and somebody went short in the same coin before anything was read again: that one waits for the reads to come back',async()=>{
 // fuzz seed 4202: the order of the stop could not be read, and what was there, a little less than its own size, was closed for the rest of it
 for(const down of [['getOrder'],['getOrder','myTrades'],['getTrigger']]){
  const v=venue(),x=runner(v);await start(x);await wait(x,2);const l=x.r.state.lanes[2],c=l.contract,own=l.qty,keep=Object.fromEntries(down.map(k=>[k,v.trade[k]]));
  v.move(c,125);v.mark.set(c,100);byHand(v,c,own-7);for(const k of down)v.trade[k]=bad();
  await wait(x,3);await x.r.flatten({confirm:'GATE_WEAK_FLATTEN'}).catch(()=>{});await wait(x,100,14_000);assert.equal(v.pos.get(c+'|-1'),own-7,down.join());
  if(down.length===1&&down[0]==='getOrder')assert.equal(x.r.state.lanes.length,0,'the trades tell by the number of the order');else assert.equal(x.r.state.lanes.length,1);
  Object.assign(v.trade,keep);await wait(x,12);assert.equal(v.pos.get(c+'|-1'),own-7);assert.equal(x.r.state.lanes.length,0);assert.equal(btc(v),0);assert.equal(x.r.status().closed.find(t=>t.symbol===l.symbol).reason,'STOP');
 }
});
test('the stop went off and Gate still has it standing for some seconds: what somebody shorts there meanwhile is not taken for its own',async()=>{
 // fuzz seeds 9048, 9214, 8245: closed from here ten seconds later, and with it a new short by hand
 for(const by of [1,.6,2])for(const back of [false,true]){
  const v=venue(),x=runner(v);await start(x);await wait(x,2);const l=x.r.state.lanes[2],c=l.contract,own=l.qty,hand=Math.floor(own*by),get=v.trade.getTrigger,until=x.clock.now+30_000;
  v.move(c,125);byHand(v,c,hand);v.trade.getTrigger=async id=>{const t=await get(id);return t.finish_as==='succeeded'&&x.clock.now<until?{...t,status:'open',finish_as:undefined,finish_time:undefined,trade_id:0}:t};
  await wait(x,2);if(back)v.mark.set(c,100);if(by!==2)await x.r.flatten({confirm:'GATE_WEAK_FLATTEN'}).catch(()=>{});
  await wait(x,12);assert.equal(v.pos.get(c+'|-1'),hand,JSON.stringify({by,back}));assert.equal(x.r.state.lanes.some(q=>q.contract===c),false);assert.equal(x.r.status().closed.find(t=>t.symbol===l.symbol).reason,'STOP');
 }
});
test('Gate does not carry the stop out and the price goes back and forth over it: closed from here within some minutes',async()=>{
 for(const [over,under] of [[3,5],[3,3],[5,5]]){
  const v=venue(),x=runner(v);await start(x);const c=top10[9]+'_USDT';v.deaf=true;let n=0;
  while((v.pos.get(c+'|-1')??0)>0&&n<400){v.move(c,125);for(let i=0;i<over&&v.pos.get(c+'|-1')>0;i++,n+=9)await wait(x,1);v.move(c,115);for(let i=0;i<under&&v.pos.get(c+'|-1')>0;i++,n+=9)await wait(x,1)}
  assert.ok(n<150,`${over}/${under}: ${n} s`);assert.equal(x.r.status().closed[0].reason,'STOP');
 }
});
test('the price was past the stop an hour ago, before a restart: the next time counts anew',async()=>{
 const v=venue(),x=runner(v,{dir:tmp()});await start(x);const l=x.r.state.lanes[2],c=l.contract,own=l.qty,stop=v.trade.getTrigger;Object.assign(l,{pastAt:x.clock.now-3_600_000,pastTo:x.clock.now-3_600_000});x.r.state.lanes.find(q=>q===l);await x.r.disarm();
 const y=runner(v,{dir:x.dir,clock:x.clock}),until=x.clock.now+30_000;assert.ok(y.r.state.lanes.find(q=>q.contract===c).pastAt);v.move(c,125);byHand(v,c,own);
 v.trade.getTrigger=async id=>{const t=await stop(id);return t.finish_as==='succeeded'&&y.clock.now<until?{...t,status:'open',finish_as:undefined,finish_time:undefined,trade_id:0}:t};
 await wait(y,14);assert.equal(v.pos.get(c+'|-1'),own);assert.equal(y.r.state.lanes.some(q=>q.contract===c),false);
});
test('a part was closed by hand long before its stop went off: a read that lags behind does not make that the stop',async()=>{
 const v=venue(),x=runner(v);await start(x);const l=x.r.state.lanes[2],c=l.contract,own=l.qty,k=c+'|-1';
 v.pos.set(k,own-100);await wait(x,6);assert.equal(l.out,100);assert.equal(l.hands.length,1);await wait(x,12,61_000);assert.equal(stops(v).find(t=>t.initial.contract===c).initial.size,own-100);
 // It goes off for all that is left; for some seconds the coin's own read still shows what was there before. Then somebody goes short there.
 v.move(c,125);const sides=v.trade.dualPositions,until=x.clock.now+20_000;assert.equal(v.pos.get(k),0);
 v.trade.dualPositions=async q=>(await sides(q)).map(r=>q===c&&r.mode==='dual_short'&&x.clock.now<until?{...r,size:-(own-100)}:r);
 v.mark.set(c,100);x.r.stopsAt=0;await go(x,x.clock.now+9000);v.pos.set(k,300);await wait(x,12);
 assert.equal(v.pos.get(k),300);const one=x.r.status().closed.filter(t=>t.symbol===l.symbol);assert.equal(one.length,1);assert.equal(one[0].reason,'STOP');
});
test('turned away as too late: the clock is measured again and the order goes out with a time limit all the same',async()=>{
 const v=venue(),x=runner(v,{dir:tmp()}),place=v.trade.placeOrder;let gap=20_000,synced=0,untimed=0;x.r.syncClock=async()=>{synced++;gap=0};
 v.trade.placeOrder=async(b,o)=>{if(!o?.expireAt)untimed++;else if(gap)throw Object.assign(Error('REQUEST_EXPIRED'),{code:'HTTP_400'});return place(b,o)};
 await start(x);assert.equal(shorts(v).length,10);assert.ok(btc(v)>0);assert.ok(synced>=1);assert.equal(untimed,0);assert.equal(x.said.filter(t=>t.includes('시계')).length,0);assert.equal(x.r.status().events.some(e=>e.type==='CLOCK_APART'),false);
});
test('a close that went out without a time limit and got no answer is not sent again for two minutes where somebody else has a part of the position',async()=>{
 const late=(v,c,held)=>{const place=v.trade.placeOrder;v.trade.placeOrder=async(b,o)=>{if(b.reduce_only&&o?.expireAt)throw Object.assign(Error('REQUEST_EXPIRED'),{code:'HTTP_400'});if(b.contract===c&&b.reduce_only){held.tries++;if(!held.order){held.order=[b,o];throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'})}}return place(b,o)};return place};
 for(const hand of [true,false])for(const again of [false,true]){
  const v=venue(),x=runner(v,{dir:again?tmp():null});await start(x);const l=x.r.state.lanes.find(l=>l.symbol===C(98)+'USDT'),c=l.contract,own=l.qty,held={tries:0};
  if(hand)byHand(v,c,own);await wait(x,2);v.drop.set(C(98),0);const place=late(v,c,held);
  await go(x,T0+DAY+L);const y=again?runner(v,{dir:x.dir,clock:x.clock,said:x.said}):x;await wait(y,10);assert.equal(held.tries,hand?1:2,'a minute and a half later');
  // It comes in after all: its own part is gone and nothing more is sent.
  if(hand){await place(...held.order);await wait(y,12);assert.equal(v.pos.get(c+'|-1'),own);assert.equal(held.tries,1);assert.equal(y.r.state.lanes.some(k=>k.contract===c),false)}
  assert.equal(y.r.status().closed.filter(t=>t.symbol===l.symbol).length,1);
 }
 // The same for BTC, whose part by hand is not written down anywhere else: also after a restart.
 for(const again of [false,true]){
  const v=venue(),x=runner(v,{dir:again?tmp():null});await start(x);x.r.state.realizedSinceArm=5000;byHand(v,'BTC_USDT',2000,{side:1});await wait(x,3);const held={tries:0},place=late(v,'BTC_USDT',held);
  for(const c of top10.slice(0,5))v.move(c+'_USDT',125);for(let i=0;i<20&&!held.order;i++)await wait(x,1);assert.ok(held.order);
  const y=again?runner(v,{dir:x.dir,clock:x.clock,said:x.said}):x;await wait(y,9);assert.equal(held.tries,1);await place(...held.order);await wait(y,20);assert.equal(btc(v),2000+y.r.state.hedge.qty);
 }
 // It never does: sent again once the two minutes are over.
 const v=venue(),x=runner(v);await start(x);const l=x.r.state.lanes.find(l=>l.symbol===C(98)+'USDT'),c=l.contract,held={tries:0};byHand(v,c,40);await wait(x,2);v.drop.set(C(98),0);late(v,c,held);
 await go(x,T0+DAY+L);await wait(x,20);assert.equal(held.tries,2);assert.equal(v.pos.get(c+'|-1'),40);
});
test('the loss limit also counts once it is off, for as long as it holds something',async()=>{
 const v=venue(),x=runner(v);await start(x);await x.r.disarm();assert.ok(x.said.at(-1).includes('손실 한도'));await wait(x,3);assert.equal(shorts(v).length,10);
 for(const l of x.r.state.lanes)v.mark.set(l.contract,l.cost/l.qty*1.18);await wait(x,6);
 assert.deepEqual(shorts(v),[]);assert.equal(btc(v),0);const s=x.r.status();assert.equal(s.stop.reason,'LOSS_LIMIT');assert.equal(s.flattening,false);assert.equal(x.said.filter(t=>t.includes('손실 한도 도달')).length,1);
 const n=v.sent.length;await wait(x,20);assert.equal(v.sent.length,n);assert.equal(x.said.filter(t=>t.includes('손실 한도 도달')).length,1,'once');
});
test('at the daily look the stops of what was closed are gone before anything new is sold',async()=>{
 const v=venue(),x=runner(v);await start(x);const c=C(98)+'_USDT',place=v.trade.placeOrder;let seen=null;
 v.trade.placeOrder=async(b,o)=>{if(!b.reduce_only&&seen===null)seen=stops(v).filter(t=>t.initial.contract===c).length;return place(b,o)};
 v.drop.set(C(98),0);await go(x,T0+DAY+L);assert.equal(seen,0);assert.equal(shorts(v).length,10);
});
test('several shorts stopped out within one bar: BTC follows at once, not up to four hours later',async()=>{
 for(const n of [2,3,10]){
  const v=venue(),x=runner(v);await start(x);x.r.state.realizedSinceArm=5000;const had=btc(v);
  for(const c of top10.slice(0,n))v.move(c+'_USDT',125);await wait(x,6);assert.equal(shorts(v).length,10-n);
  if(n<3)assert.equal(btc(v),had,'one or two wait for the next bar, as in the study');
  else{near(btc(v)/had,1-n/10,.03);assert.equal(x.said.filter(t=>t.includes('BTC 롱이 숏보다 많아져')).length,1);if(n===10)assert.equal(x.r.state.hedge,null)}
 }
});
test('orders and price orders that would touch a BTC long keep it from being turned on; those of a BTC short do not',async()=>{
 const none=venue(),y=runner(none);none.trade.openTriggers=async()=>null;await assert.rejects(y.r.arm({scale:1,confirm:'GATE_WEAK_ARM'}),{code:'GATE_OPEN_ORDERS_UNREADABLE'});
 const B='BTC_USDT',arm=async(orders,triggers=[])=>{const v=venue(),x=runner(v);v.foreign=orders;v.trade.openTriggers=async()=>triggers;try{await x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'});return 'ON'}catch(e){assert.equal(x.r.status().armed,false);return e.code}};
 for(const o of [{contract:B,size:100,text:'web'},{contract:B,size:-100,is_reduce_only:true},{contract:B,size:-5,reduce_only:true}])assert.equal(await arm([o]),'WEAK_BTC_ORDERS',JSON.stringify(o));
 for(const o of [{contract:B,size:-100,text:'web'},{contract:B,size:100,is_reduce_only:true}])assert.equal(await arm([o]),'ON',JSON.stringify(o));
 const t=(initial,order_type)=>({id:'5',status:'open',initial:{contract:B,...initial},trigger:{price:'1',rule:1},...(order_type?{order_type}:{})});
 for(const o of [t({size:0,auto_size:'close_long'}),t({size:0},'close-long-position'),t({size:-3,is_reduce_only:true}),t({size:3}),t({size:0,is_close:true})])assert.equal(await arm([],[o]),'WEAK_BTC_ORDERS',JSON.stringify(o));
 for(const o of [t({size:0,auto_size:'close_short'}),t({size:0},'close-short-position'),t({size:3,is_reduce_only:true})])assert.equal(await arm([],[o]),'ON',JSON.stringify(o));
});
test('cross margin on one side of the coin only does not count as cross margin',async()=>{
 const v=venue(),x=runner(v),two=v.trade.dualPositions;v.pos.set('BTC_USDT|-1',5);
 v.trade.dualPositions=async c=>(await two(c)).map(r=>r.mode==='dual_short'?{...r,leverage:'20',cross_leverage_limit:'0'}:r);
 await assert.rejects(x.r.arm({scale:1,confirm:'GATE_WEAK_ARM'}),{code:'WEAK_BTC_MODE'});
 v.pos.clear();await start(x);assert.ok(v.log.some(t=>t.startsWith('lev '+top10[0]+'_USDT')),'set for both sides where nothing is open');
});
test('a stop is laid anew at half of the time Gate gives it, the new one before the old one goes; without a time it stays',async()=>{
 for(const life of [86_400,0,null]){
  const v=venue(),x=runner(v),lay=v.trade.placeTrigger;v.trade.placeTrigger=async b=>{assert.equal('expiration' in b.trigger,false);const r=await lay(b),t=v.triggers.get(r.id);if(life!==null)t.trigger.expiration=life;return r};
  let least=99;const cancel=v.trade.cancelTrigger;v.trade.cancelTrigger=async id=>{const r=await cancel(id);least=Math.min(least,stops(v).length);return r};
  await start(x);const first=new Set(stops(v).map(t=>t.id));await wait(x,3,61_000);assert.equal(x.r.status().stopLifeSec,life?86_400:0);
  await go(x,T0+11*3_600_000);await wait(x,2,61_000);assert.ok(stops(v).every(t=>first.has(t.id)),'not before half of it');
  await go(x,T0+13*3_600_000);await wait(x,3,61_000);assert.equal(stops(v).length,10);assert.equal(x.r.state.orphans.length,0);
  assert.equal(stops(v).filter(t=>first.has(t.id)).length,life?0:10);if(life){assert.equal(least,10,'never one short less with a stop');assert.equal(x.r.status().events.filter(e=>e.type==='STOP_RENEWED').length,10)}
  for(const l of x.r.state.lanes)assert.equal(stops(v).filter(t=>t.initial.contract===l.contract&&t.initial.size===l.qty&&t.id===l.stopId).length,1);
 }
});
test('a stop is laid anew with a short by hand in the same position: never two of them at once, which would buy that one too',async()=>{
 const v=venue(),x=runner(v),lay=v.trade.placeTrigger;let most=0;v.trade.placeTrigger=async b=>{const r=await lay(b);v.triggers.get(r.id).trigger.expiration=86_400;most=Math.max(most,stops(v).filter(t=>t.initial.contract===b.initial.contract).length);return r};
 await start(x);const l=x.r.state.lanes[4],c=l.contract,first=l.stopId;v.pos.set(c+'|-1',l.qty+300);await wait(x,2);most=0;v.trade.placeTrigger=(f=>async b=>{const r=await f(b);if(b.initial.contract===c)assert.equal(stops(v).filter(t=>t.initial.contract===c).length,1);return r})(v.trade.placeTrigger);
 await go(x,T0+13*3_600_000);await wait(x,3,61_000);assert.notEqual(l.stopId,first);assert.equal(stops(v).filter(t=>t.initial.contract===c).length,1);assert.equal(stops(v).length,10);
 v.move(c,130);assert.equal(v.pos.get(c+'|-1'),300);
});
test('a stop that cannot be laid anew stays the one it has, until it can',async()=>{
 const v=venue(),x=runner(v),lay=v.trade.placeTrigger;v.trade.placeTrigger=async b=>{const r=await lay(b);v.triggers.get(r.id).trigger.expiration=86_400;return r};
 await start(x);const first=stops(v).map(t=>t.id).sort();v.failTrigger=()=>Object.assign(Error('TOO_BUSY'),{code:'HTTP_400'});
 await go(x,T0+13*3_600_000);await wait(x,4,61_000);assert.deepEqual(stops(v).map(t=>t.id).sort(),first);assert.equal(x.r.state.orphans.length,0);assert.ok(x.r.state.lanes.every(l=>l.stopId));assert.equal(shorts(v).length,10,'nothing is closed for that');
 v.failTrigger=null;await wait(x,4,61_000);assert.equal(stops(v).length,10);assert.ok(stops(v).every(t=>!first.includes(t.id)));assert.equal(x.r.lastError,null);
});
test('when everything has been closed at once its stops are gone as well, not a few seconds later',async()=>{
 const v=venue(),x=runner(v);await start(x);await x.r.flatten({confirm:'GATE_WEAK_FLATTEN'});assert.equal(stops(v).length,0);assert.equal(x.r.state.orphans.length,0);assert.deepEqual(shorts(v),[]);
});
test('Gate: finished price orders are read to the end',async()=>{
 const asked=[],g=new GateTradeClient({apiKey:'k'.repeat(12),secret:'s'.repeat(12),mode:'LIVE',fetcher:async url=>{const u=new URL(url),o=Number(u.searchParams.get('offset')||0);asked.push(o);assert.equal(u.searchParams.get('status'),'finished');return new Response(JSON.stringify(Array.from({length:o<200?100:7},(_,i)=>({id:o+i}))),{status:200})}});
 assert.equal((await g.finishedTriggers('A_USDT')).length,207);assert.deepEqual(asked,[0,100,200]);
});

test('the message of the daily look names the coins it closed, not only how many (Sung 2026-12-28 "포지션에 대한 정확한 정보가 오지 않는 것 같아")',async()=>{
 const v=venue(),x=runner(v,{btc:false});await x.r.arm({scale:.25,confirm:'GATE_WEAK_ARM'});assert.equal(await go(x,T0+L),true,x.r.lastError);
 assert.match(x.said.at(-1),/점검 · 새 숏 10개 \([^)]*\) · 정리 0개 · 보유 10개/,'none closed: nothing named');
 const c=top10[0],d=top10[1];v.drop.set(c,0);v.drop.set(d,0);await go(x,T0+DAY+L);
 const told=x.said.at(-1),names=/ · 정리 2개 \(([^)]*)\) [+−]\$\d/.exec(told);assert.ok(names,told);assert.deepEqual(names[1].split(', ').sort(),[c,d].sort());
 assert.deepEqual(x.r.status().closed.filter(t=>t.reason==='RANK').map(t=>t.symbol).sort(),[c+'USDT',d+'USDT'].sort());
 assert.equal(x.r.sinceArm(),x.r.status().sinceArmUSD);
});
