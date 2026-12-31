// 급락 그물: the rules (gate_net.mjs), the paper ledger (gate_net_paper.mjs) and the real-account runner (gate_net_live.mjs)
// against a fake Gate.io futures account in hedge mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {NET_BAR as BAR,DAY,netAtr,netCoinPlan,netContracts,netFill,netLevels,netRankValue,netRank,netPicks,netCapped,NET_COSTS,NET_RULES} from '../gate_net.mjs';
import {GateNetPaper} from '../gate_net_paper.mjs';
import {GateNetLive,NET_TEXT} from '../gate_net_live.mjs';
import {GateTradeClient} from '../live_clients.mjs';

const T0=Date.UTC(2026,11,10,8);
const row=(t,o,h,l,c,q=1e6)=>[t,o,h,l,c,1,t+BAR-1,q];
const flat=(from,to,price=100,range=2)=>{const out=[];for(let t=from;t<to;t+=BAR)out.push(row(t,price,price+range/2,price-range/2,price));return out};
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'gate-net-'));
const near=(a,b,e=1e-6)=>assert.ok(Math.abs(a-b)<=e,`${a} != ${b}`);

test('ATR reads only the 42 finished bars before the open; six levels; a short or broken history gives none',()=>{
 const rows=[...flat(T0-60*BAR,T0),row(T0,100,500,1,300)];
 assert.equal(netAtr(rows,T0),2,'the forming bar is not read');
 assert.deepEqual(netCoinPlan(rows,T0).levels.map(x=>[x.key,x.price]),[['L4',92],['L5',90],['L6',88],['S5',110],['S6',112],['S8',116]]);
 assert.equal(netAtr(rows.slice(-34),T0),null,'33 bars are not enough');
 assert.equal(netCoinPlan(rows.slice(0,-1),T0).skip,'NO_BAR');
 const gap=[...flat(T0-60*BAR,T0-20*BAR),...flat(T0-13*BAR,T0),row(T0,100,101,99,100)];
 assert.equal(netCoinPlan(gap,T0,{since:Date.UTC(2026,11,1)}).skip,'HISTORY_BREAK');
 assert.deepEqual(netLevels(10,2).map(x=>x.key),['L4','S5','S6','S8'],'no price at or below zero');
});

test('the month list: turnover of the 30 days before, 90 days of history, nothing from the month itself',()=>{
 const start=Date.UTC(2026,11,1),rows=[...flat(start-100*DAY,start),row(start,100,101,99,100,1e15)];
 assert.equal(netRankValue(rows,start),6e6);
 assert.equal(netRankValue(rows.slice(-6*80),start),null);
 assert.deepEqual(netRank([{symbol:'B',value:1},{symbol:'A',value:1},{symbol:'C',value:3},{symbol:'D',value:null}],2).map(x=>x.symbol),['C','A']);
});

test('fills: price must go past the order, costs and funding by side',()=>{
 const base={side:1,price:90,adverse:89.95,exit:99,notional:90};
 assert.equal(netFill(base,NET_COSTS.BASE),null,'touched, not 0.1 % through');
 near(netFill({...base,adverse:85},NET_COSTS.BASE),9-90*.0002-99*.002);
 near(netFill({...base,adverse:85,funding:.001},NET_COSTS.BASE),9-90*.0002-99*.002-.099);
 near(netFill({side:-1,price:110,adverse:115,exit:99,notional:110,funding:.001},NET_COSTS.BASE),11-110*.0002-99*.002+.099);
 assert.equal(netContracts({notional:20,price:10,multiplier:1}),2);
 assert.equal(netContracts({notional:20,price:57,multiplier:1}),0,'the minimum order is far above the slot');
 assert.equal(netContracts({notional:20,price:12,multiplier:1}),2,'24 is within 25 %');
 assert.equal(netContracts({notional:20,price:13,multiplier:1}),1,'26 is not');
});

// ---- paper --------------------------------------------------------------------------
function paperMarket(clock,crash){
 const contracts=new Map(),price=new Map();
 for(let i=0;i<305;i++){const s='C'+String(i).padStart(2,'0')+'USDT';price.set(s,i);
  contracts.set(s,{symbol:s,tradable:true,tradfi:i===44,contractSizeBase:'0.01',contractStep:'1',minContracts:1,tickSize:'0.01',raw:{order_price_deviate:'0.5'}})}
 return {calls:0,contracts:async()=>contracts,funding:async()=>[{t:T0+BAR,rate:.001},{t:T0-4*3600000,rate:.0005}],
  klines:async(s,i,l)=>{
   const t=Math.floor(clock.now/BAR)*BAR,out=[];
   for(let x=t-(l-1)*BAR;x<=t;x+=BAR)out.push(crash&&s==='C03USDT'&&x===T0?row(x,100,101,80,85,1e6-price.get(s)):row(x,crash&&s==='C03USDT'&&x>T0?95:100,101,99,100,1e6-price.get(s)));
   return out;
  }};
}
test('paper: 300 coins once a month (Sung 2026-12-22 "많이 늘리고"), a crash bar fills three buys and the next open closes them',async()=>{
 const clock={now:T0+2000},dir=tmp(),rounds=[];
 const p=new GateNetPaper({directory:dir,market:{...paperMarket(clock,true),order:()=>{throw Error('no orders')}},now:()=>clock.now,sleep:async()=>{},onRound:r=>rounds.push(r)});
 assert.deepEqual(Object.keys(p.market).sort(),['contracts','funding','klines'],'public reads only');
 await p.tick();
 assert.equal(p.state.error,null);assert.equal(p.state.universe.symbols.length,300);
 assert.ok(p.state.universe.symbols.includes('C00USDT')&&!p.state.universe.symbols.includes('C44USDT'),'no TradFi contract');
 assert.equal(rounds.length,1);assert.equal(rounds[0].coins.reduce((a,c)=>a+c.levels.length,0),1800);assert.equal(rounds[0].coins[3].rank,4);
 await p.tick();assert.equal(rounds.length,1,'one round a bar');
 clock.now=T0+BAR+2000;await p.tick();
 const s=p.status();
 assert.deepEqual(s.recent.map(x=>x.key).sort(),['L4','L5','L6']);assert.equal(s.all.trades,3);assert.equal(s.all.bars,1);assert.equal(s.allHarsh.trades,3);
 const x=s.recent.find(x=>x.key==='L4');
 assert.equal(x.price,92);assert.equal(x.exit,95);near(x.funding24h,.0005);assert.equal(x.fundTag,true);
 near(x.net,netFill({side:1,price:92,adverse:80,exit:95,notional:6751.34/300,funding:.001},NET_COSTS.BASE),1e-4);
 assert.equal(new GateNetPaper({directory:dir,market:paperMarket(clock,true),now:()=>clock.now}).status().all.trades,3,'kept on disk');
});
test('paper: a list saved with 40 coins grows before the next open; the 40 largest are still counted on their own',async()=>{
 const clock={now:T0+2000},dir=tmp(),opt={directory:dir,market:paperMarket(clock,true),now:()=>clock.now,sleep:async()=>{}};
 const old=new GateNetPaper(opt);await old.tick();
 const s=old.state;s.universe.symbols=s.universe.symbols.slice(0,40);delete s.universe.want;s.round.coins=s.round.coins.slice(0,40).map(({rank,...c})=>c);
 fs.writeFileSync(path.join(dir,'gate-net-paper.json'),JSON.stringify(s));
 const p=new GateNetPaper(opt);assert.equal(p.state.universe.symbols.length,40);
 clock.now=T0+600_000;assert.equal(await p.tick(),null,'the running bar keeps its orders');
 assert.equal(p.state.universe.symbols.length,300);assert.equal(p.state.round.coins.length,40);
 clock.now=T0+BAR+2000;await p.tick();assert.equal(p.state.round.coins.length,300);
 // The longer list cannot be read: the saved 40 go on. A round with late coins never takes in new ones half way.
 const q=new GateNetPaper({...opt,directory:tmp()});q.state.universe={...p.state.universe,want:undefined,symbols:p.state.universe.symbols.slice(0,40)};
 const klines=q.market.klines;q.market.klines=async(s,i,l)=>{if(l>100||s==='C05USDT')throw Error('down');return klines(s,i,l)};
 await q.tick();assert.equal(q.state.round.coins.length,40);assert.deepEqual(q.state.round.wait,['C05USDT']);
 q.market.klines=klines;q.retryAt=0;clock.now+=60_000;await q.tick();assert.equal(q.state.universe.symbols.length,300);assert.equal(q.state.round.coins.length,40);assert.deepEqual(q.state.round.wait,[]);
 clock.now=T0+BAR+2000;
 p.state.trades.push({...p.state.trades[0],rank:41,net:5});
 const st=p.status();assert.equal(st.all.trades,4);assert.equal(st.study.trades,3,'without a rank: from the days of 40 coins');assert.equal(st.coins,300);
});

// ---- the real account ----------------------------------------------------------------
function venue({deviate=null,mode='dual'}={}){
 const v={orders:new Map(),pos:new Map(),sent:[],log:[],id:1,mark:new Map(),equity:6000,available:6000,fail:null,foreignOrders:[],triggers:[],tape:[],sec:T0/1000};
 // The account's trades, newest first, as Gate.io states them (close_size: what the trade closed).
 const tape=(contract,size,close,price,text)=>v.tape.unshift({contract,size,close_size:close,price:String(price),text,create_time:v.sec+=.001});
 /** A trade by hand on one side of a coin: n > 0 adds, n < 0 closes. */
 v.hand=(contract,side,n)=>{const k=contract+(side>0?'|1':'|-1');v.pos.set(k,(v.pos.get(k)??0)+n);tape(contract,side*n,n<0?side*n:0,100,'web')};
 const http=(code,message)=>Object.assign(Error(message),{code});
 const out=o=>({id:o.id,contract:o.contract,size:o.size,left:o.left,price:o.price,text:o.text,status:o.status,finish_as:o.finish,fill_price:String(o.fill??0),mkfr:'0.0002',tkfr:'0.0005'});
 const key=(c,s)=>c+(s>0?'|1':'|-1');
 v.fill=(text,contracts,price)=>{const o=[...v.orders.values()].find(o=>o.text===text);const n=contracts??Math.abs(o.left);o.left-=Math.sign(o.size)*n;o.fill=price??Number(o.price);
  if(!o.left){o.status='finished';o.finish='filled'}v.pos.set(key(o.contract,o.size),(v.pos.get(key(o.contract,o.size))??0)+n);tape(o.contract,Math.sign(o.size)*n,0,o.fill,o.text)};
 const find=id=>[...v.orders.values()].find(o=>o.id===String(id)||o.text===String(id));
 v.trade={
  account:async()=>({total:String(v.equity),available:String(v.available),position_mode:mode,in_dual_mode:mode==='dual'}),
  positions:async()=>[...v.pos].filter(([,n])=>n>0).map(([k,n])=>{const [contract,s]=k.split('|');return {contract,size:Number(s)*n,mode:s==='1'?'dual_long':'dual_short',leverage:'0',cross_leverage_limit:'10',mark_price:String(v.mark.get(contract)??100)}}),
  dualPositions:async c=>[1,-1].map(s=>({contract:c,size:s*(v.pos.get(key(c,s))??0),mode:s>0?'dual_long':'dual_short'})),
  openOrders:async c=>[...[...v.orders.values()].filter(o=>o.status==='open').map(out),...v.foreignOrders].filter(o=>!c||o.contract===c),
  openTriggers:async()=>v.triggers,myTrades:async q=>v.trades??v.tape.filter(t=>t.contract===q.contract).slice(Number(q.offset||0),Number(q.offset||0)+100),
  setDualCrossLeverage:async(c,l)=>{v.log.push('lev '+c);return [{leverage:'0',cross_leverage_limit:String(l)},{leverage:'0',cross_leverage_limit:String(l)}]},
  placeOrder:async(b,{beforeSend}={})=>{
   const stop=beforeSend?.();if(stop)throw Object.assign(Error(stop),{code:'ENTRY_NOT_SENT'});
   v.sent.push(b);
   if(v.fail){const e=v.fail(b);if(e)throw e}
   const mark=v.mark.get(b.contract)??100;
   if(b.reduce_only){
    const k=key(b.contract,-b.size),have=v.pos.get(k)??0;
    if(!have&&v.empty==='ZERO_FILL'){const o={id:String(v.id++),...b,left:b.size,status:'finished',finish:'reduce_only'};v.orders.set(o.id,o);return out(o)}
    if(!have)throw http('HTTP_400',v.empty??'POSITION_EMPTY');
    const n=Math.min(have,Math.abs(b.size),v.thin??Infinity);v.pos.set(k,have-n);tape(b.contract,Math.sign(b.size)*n,Math.sign(b.size)*n,mark,b.text);
    const o={id:String(v.id++),...b,left:b.size-Math.sign(b.size)*n,status:'finished',finish:'ioc',fill:mark};v.orders.set(o.id,o);return out(o);
   }
   if(deviate&&Math.abs(Number(b.price)-mark)/mark>deviate)throw http('HTTP_400','PRICE_TOO_DEVIATED');
   const o={id:String(v.id++),...b,left:b.size,status:'open'};
   if(b.size>0?Number(b.price)>=mark:Number(b.price)<=mark){o.status='finished';o.finish='poc'}
   v.orders.set(o.id,o);
   if(v.lost?.(b))throw http('NETWORK_UNREACHABLE','timeout');
   return out(o);
  },
  getOrder:async id=>{const o=find(id);if(!o||o.status==='finished'&&o.left===o.size)throw http('HTTP_404','ORDER_NOT_FOUND');return out(o)},
  cancelOrder:async id=>{const o=find(id);if(!o||o.status!=='open')throw http('HTTP_404','ORDER_NOT_FOUND');o.status='finished';o.finish='cancelled';v.log.push('cancel '+o.text);return out(o)},
 };
 return v;
}
const contractsOf=(list,extra={})=>new Map(list.map(s=>[s,{symbol:s,tradable:true,contractSizeBase:'0.01',contractStep:'1',minContracts:1,tickSize:'0.01',raw:{order_price_deviate:'0.05',leverage_max:'50'},...extra[s]}]));
const roundOf=(t,list)=>({t,coins:list.map(symbol=>({symbol,open:100,atr:2,levels:netLevels(100,2)}))});
function runner(v,{coins=['AUSDT','BUSDT'],extra={},dir=tmp(),clock={now:T0-60_000},held=new Set(),said=[],scales=[.25,.5,1],pick=list=>new Map(list.map(c=>[c.symbol,[1,-1]])),defaultLongOnly=false}={}){
 const r=new GateNetLive({directory:dir,...(scales?{scales}:{}),...(pick?{pick}:{}),...(defaultLongOnly===null?{}:{defaultLongOnly}),trade:v.trade,contracts:async()=>contractsOf(coins,extra),tickers:async()=>coins.map(s=>({contract:s.replace('USDT','_USDT'),mark_price:String(v.mark.get(s.replace('USDT','_USDT'))??100)})),
  funding:async()=>[{t:T0+BAR,rate:.001}],held:()=>held,notify:t=>said.push(t),now:()=>clock.now,sleep:async ms=>{clock.now+=ms}});
 return {r,clock,dir,said};
}
const go=async(x,at)=>{x.clock.now=at;const ok=await x.r.tick();return ok};
const start=async(x,scale=1)=>{await x.r.arm({scale,confirm:'GATE_NET_ARM'});x.clock.now=T0+3000;x.r.onRound(roundOf(T0,['AUSDT','BUSDT']));assert.equal(await x.r.tick(),true,x.r.lastError)};
const order=(v,key)=>[...v.orders.values()].filter(o=>o.contract==='A_USDT'&&!o.reduce_only&&Number(o.price)===key);

test('off by default: a round places nothing until it is turned on with the confirmation, and then from the next bar',async()=>{
 const v=venue(),x=runner(v);
 x.r.onRound(roundOf(T0,['AUSDT']));await go(x,T0+3000);assert.equal(v.sent.length,0);
 await assert.rejects(x.r.arm({scale:1}),{code:'CONFIRM_REQUIRED'});
 await assert.rejects(x.r.arm({scale:2,confirm:'GATE_NET_ARM'}),{code:'NET_SCALE_INVALID'});
 await x.r.arm({scale:.25,confirm:'GATE_NET_ARM'});
 x.r.onRound(roundOf(T0,['AUSDT']));await go(x,T0+6000);assert.equal(v.sent.length,0,'not in the middle of a bar');
 x.r.onRound(roundOf(T0+BAR,['AUSDT']));await go(x,T0+BAR+3000);
 assert.equal(v.sent.length,6);assert.ok(v.sent.every(o=>o.tif==='poc'&&o.text.startsWith(NET_TEXT)&&o.text.length<=28&&!o.reduce_only));
 // $6,000 / 300 x 1/4 = $5 an order: 5 contracts of 0.01 at 92
 assert.equal(v.sent.find(o=>o.price==='92').size,5);assert.equal(v.sent.find(o=>o.price==='116').size,-1,'a SHORT is a third');
 const single=runner(venue({mode:'single'}));await assert.rejects(single.r.arm({scale:1,confirm:'GATE_NET_ARM'}),{code:'NET_HEDGE_REQUIRED'});
});

test('a fill is held to the next 4H open, closed reduce-only at its own size, the rest cancelled and laid again',async()=>{
 const v=venue(),x=runner(v);await start(x);
 assert.equal(v.sent.length,12);assert.equal(x.r.status().orders.open,12);
 v.fill(order(v,92)[0].text);v.fill(order(v,90)[0].text,10);v.mark.set('A_USDT',89);
 await go(x,T0+60_000);
 let s=x.r.status();
 assert.equal(s.positions.length,1);assert.equal(s.positions[0].direction,'LONG');near(s.positions[0].size,.32);assert.ok(s.unrealizedUSD<0);
 assert.equal(x.r.owns('AUSDT','LONG',.32),true);assert.equal(x.r.owns('AUSDT','LONG',.5),true,'may be a fill not read yet');assert.equal(x.r.owns('CUSDT','LONG',1),false);
 await go(x,T0+BAR-5000);assert.equal(v.sent.filter(o=>o.reduce_only).length,0,'no exit before the bar ends');
 v.mark.set('A_USDT',95);x.r.onRound(roundOf(T0+BAR,['AUSDT','BUSDT']));await go(x,T0+BAR+1000);
 const exits=v.sent.filter(o=>o.reduce_only);
 assert.equal(exits.length,1);assert.equal(exits[0].size,-32);assert.equal(exits[0].tif,'ioc');assert.equal(exits[0].price,'0');
 s=x.r.status();assert.equal(s.positions.length,0);assert.equal(s.closed.length,1);
 const gross=.22*(95-92)+.1*(95-90),fees=(.22*92+.1*90)*.0002+.32*95*.0005;
 near(s.closed[0].netUSD,gross-fees,1e-3);assert.equal(s.closed[0].origin,'net');
 assert.equal(s.orders.open,12,'the next bar is laid');assert.equal(v.pos.get('A_USDT|1'),0);
 assert.equal(v.log.filter(l=>l.startsWith('cancel')).length,11);
 // funding of the exit moment is added a few minutes later
 await go(x,T0+BAR+300_000);near(x.r.status().closed[0].fundingUSD,.32*95*.001,1e-3);near(x.r.status().closed[0].netUSD,gross-fees-.32*95*.001,1e-3);
});

test('an announced delisting: no order is laid on that coin, the others go on',async()=>{
 const v=venue(),x=runner(v,{extra:{AUSDT:{delistingAt:T0+8*3600_000}}});await start(x);
 assert.deepEqual([...new Set(v.sent.map(o=>o.contract))],['B_USDT']);assert.deepEqual(x.r.status().skipped,[{symbol:'AUSDT',reason:'DELISTING_SOON'}]);
});

test('a delisting announced in the middle of a bar: nothing is laid again there, and an order that waited for its price is not sent',async()=>{
 const held=new Set(),extra={},v=venue(),x=runner(v,{held,extra});await start(x);assert.equal(resting(v).length,6);
 held.add('AUSDT');await go(x,T0+60_000);assert.equal(resting(v).length,0);
 extra.AUSDT={delistingAt:T0+8*3600_000};held.clear();await go(x,T0+73_000);await go(x,T0+140_000);assert.equal(resting(v).length,0);
 assert.equal(x.r.state.orders.filter(o=>o.symbol==='AUSDT'&&o.reason==='DELISTING_SOON').length,6);assert.equal(resting(v,'B_USDT').length,6);
 const more={},w=venue({deviate:.05}),y=runner(w,{extra:more});await start(y);
 const waits=c=>y.r.state.orders.filter(o=>o.st==='WAIT'&&o.contract===c).length;assert.ok(waits('A_USDT')&&waits('B_USDT'));
 more.AUSDT={delistingAt:T0+8*3600_000};w.mark.set('A_USDT',95);w.mark.set('B_USDT',95);await go(y,T0+60_000);await go(y,T0+75_000);
 assert.equal(resting(w).length,0);assert.ok(resting(w,'B_USDT').length>0,'the other coin goes on');
});

test('coins with another position, order, trigger or a scalp reservation are left alone; a later one pulls the orders',async()=>{
 const v=venue(),x=runner(v,{coins:['AUSDT','BUSDT','CUSDT','DUSDT','EUSDT'],held:new Set(['DUSDT'])});
 v.pos.set('A_USDT|-1',7);v.foreignOrders.push({id:'900',contract:'B_USDT',size:1,left:1,price:'50',text:'web',status:'open'});v.triggers.push({initial:{contract:'C_USDT'}});
 await x.r.arm({scale:1,confirm:'GATE_NET_ARM'});x.clock.now=T0+3000;x.r.onRound(roundOf(T0,['AUSDT','BUSDT','CUSDT','DUSDT','EUSDT']));await x.r.tick();
 assert.deepEqual([...new Set(v.sent.map(o=>o.contract))],['E_USDT']);
 assert.deepEqual(x.r.status().skipped.map(k=>k.reason).sort(),['OTHER_POSITION','OTHER_POSITION','OTHER_POSITION','SCALP_HOLDS']);
 // the user opens E by hand
 v.pos.set('E_USDT|1',50);await go(x,T0+60_000);
 assert.equal(x.r.status().orders.open,0,'all six pulled');assert.equal(x.r.owns('EUSDT','LONG',.5),false);
 await go(x,T0+BAR+1000);assert.equal(v.pos.get('E_USDT|1'),50,'never closed');assert.equal(v.pos.get('A_USDT|-1'),7);assert.equal(v.sent.filter(o=>o.reduce_only).length,0);
});

const resting=(v,c='A_USDT')=>[...v.orders.values()].filter(o=>o.contract===c&&o.status==='open'&&!o.reduce_only);
const levels=list=>list.map(o=>[o.price,o.size]).sort((a,b)=>a[0]-b[0]);
test('a coin the scalp only looked at gets its orders back; one it entered, or with anything else on it, does not',async()=>{
 const held=new Set(),v=venue(),x=runner(v,{held});await start(x);const was=levels(resting(v)),texts=new Set(resting(v).map(o=>o.text));
 held.add('AUSDT');await go(x,T0+60_000);assert.equal(resting(v).length,0,'taken down at once, as before');assert.equal(resting(v,'B_USDT').length,6);
 await go(x,T0+70_000);assert.equal(resting(v).length,0,'not while the scalp has it');
 held.clear();await go(x,T0+73_000);
 assert.deepEqual(levels(resting(v)),was,'the same prices and sizes');assert.ok(resting(v).every(o=>!texts.has(o.text)),'as new orders');
 assert.equal(x.r.status().orders.open,12);assert.deepEqual(x.r.status().rejects,{});
 await go(x,T0+76_000);await go(x,T0+110_000);assert.equal(v.sent.length,18,'once');
 // Their fills are kept and closed like any other.
 v.fill(resting(v).find(o=>o.price==='92').text);await go(x,T0+120_000);assert.equal(x.r.status().positions.length,1);
 // A coin with a fill of ours: only the levels that did not fill come back.
 held.add('AUSDT');await go(x,T0+130_000);held.clear();await go(x,T0+133_000);assert.equal(resting(v).length,5);
 // The user's position, order or trigger on the coin: looked at again a minute later.
 for(const [i,put,take] of [[1,()=>v.pos.set('B_USDT|1',9),()=>v.pos.set('B_USDT|1',0)],[2,()=>v.foreignOrders.push({id:'9',contract:'B_USDT',size:1,left:1,price:'50',text:'web',status:'open'}),()=>v.foreignOrders.pop()],
  [3,()=>v.triggers.push({initial:{contract:'B_USDT'}}),()=>v.triggers.pop()]]){
  const at=T0+i*600_000;held.add('BUSDT');await go(x,at);held.clear();put();await go(x,at+3000);assert.equal(resting(v,'B_USDT').length,0);
  take();await go(x,at+6000);assert.equal(resting(v,'B_USDT').length,0);await go(x,at+64_000);assert.equal(resting(v,'B_USDT').length,6,'case '+i);
 }
 // The price went past a level meanwhile: that one is gone.
 held.add('BUSDT');await go(x,T0+3_000_000);held.clear();v.mark.set('B_USDT',91);await go(x,T0+3_003_000);assert.deepEqual(resting(v,'B_USDT').filter(o=>o.size>0).map(o=>o.price).sort(),['88','90']);
 // Taken down by hand: stays down.
 for(const o of resting(v,'B_USDT')){o.status='finished';o.finish='cancelled'}await go(x,T0+3_100_000);held.add('BUSDT');await go(x,T0+3_110_000);held.clear();await go(x,T0+3_113_000);assert.equal(resting(v,'B_USDT').length,0);
 // The last minutes of the bar: not any more.
 held.add('AUSDT');await go(x,T0+BAR-320_000);held.clear();await go(x,T0+BAR-290_000);assert.equal(resting(v).length,0);
});
test('orders taken down for the scalp do not come back after 중지, nor when it is turned on again in the same bar',async()=>{
 const held=new Set(['AUSDT']),v=venue(),x=runner(v,{held});held.clear();await start(x);
 held.add('AUSDT');await go(x,T0+60_000);await x.r.disarm();held.clear();await go(x,T0+63_000);assert.equal(resting(v).length,0);
 await x.r.arm({scale:1,confirm:'GATE_NET_ARM'});await go(x,T0+70_000);await go(x,T0+140_000);assert.equal(resting(v).length+resting(v,'B_USDT').length,0);
});
test('a coin the scalp has when the bar is laid: laid once it is left, within the time for laying; taken up in the middle: left out and laid later',async()=>{
 const held=new Set(['AUSDT']),v=venue(),x=runner(v,{held});await start(x);
 assert.equal(resting(v).length,0);assert.deepEqual(x.r.status().skipped,[{symbol:'AUSDT',reason:'SCALP_HOLDS'}]);
 await go(x,T0+10_000);assert.equal(v.sent.length,6);held.clear();await go(x,T0+13_000);
 assert.equal(resting(v).length,6);assert.deepEqual(x.r.status().skipped,[]);assert.equal(v.sent.length,12);await go(x,T0+16_000);assert.equal(v.sent.length,12);
 const late=new Set(['AUSDT']),w=venue(),y=runner(w,{held:late});await start(y);late.clear();await go(y,T0+21*60_000);assert.equal(resting(w).length,0);
 // Reserved while the orders are going out.
 const mid=new Set(),u=venue(),z=runner(u,{held:mid});u.fail=()=>{mid.add('BUSDT');return null};await start(z);
 u.fail=null;assert.ok(resting(u,'B_USDT').length<6);await go(z,T0+6000);assert.equal(resting(u,'B_USDT').length,0);mid.clear();await go(z,T0+9000);
 assert.equal(resting(u,'B_USDT').length,6);assert.equal(resting(u).length,6);
});

test('a bar passed over for lack of margin stays without orders; a late coin that does not fit is left out alone',async()=>{
 const held=new Set(['AUSDT']),v=venue(),x=runner(v,{held});v.available=1;await x.r.arm({scale:1,confirm:'GATE_NET_ARM'});
 x.clock.now=T0+3000;x.r.onRound(roundOf(T0,['AUSDT','BUSDT']));await x.r.tick();assert.equal(v.sent.length,0);assert.equal(x.r.state.round.blocked,'MARGIN');
 // The scalp leaves A, the margin is there again, and the round is handed over once more.
 held.clear();v.available=6000;await go(x,T0+6000);x.r.onRound(roundOf(T0,['AUSDT','BUSDT']));await go(x,T0+9000);await go(x,T0+12_000);
 assert.equal(v.sent.length,0);assert.equal(x.said.filter(t=>/주문하지 않았습니다/.test(t)).length,1);
 const late=new Set(['AUSDT']),w=venue(),y=runner(w,{held:late});await start(y);assert.equal(w.sent.length,6);
 late.clear();w.available=1;await go(y,T0+6000);await go(y,T0+9000);
 assert.equal(w.sent.length,6);assert.equal(y.r.state.round.blocked,undefined);assert.deepEqual(y.r.status().skipped,[{symbol:'AUSDT',reason:'MARGIN'}]);assert.equal(y.said.filter(t=>/주문하지 않았습니다/.test(t)).length,0);
 assert.equal(y.r.status().orders.open,6);
});

test('a manual position added on top of a fill: only its own size is closed',async()=>{
 const v=venue(),x=runner(v);await start(x);
 v.fill(order(v,92)[0].text);await go(x,T0+20_000);
 v.hand('A_USDT',1,100);await go(x,T0+40_000);
 assert.equal(x.r.status().orders.list.filter(o=>o.symbol==='AUSDT').length,0);
 assert.equal(x.r.owns('AUSDT','LONG',1.22),false,'shown as manual');
 await go(x,T0+BAR+1000);assert.equal(v.pos.get('A_USDT|1'),100);assert.equal(v.sent.at(-1).size,-22);
});

test('closed by hand meanwhile: nothing is sold twice',async()=>{
 const v=venue(),x=runner(v);await start(x);
 v.fill(order(v,92)[0].text);await go(x,T0+20_000);v.pos.set('A_USDT|1',0);
 await go(x,T0+40_000);assert.equal(x.r.status().positions.length,1,'one read is not enough');
 await go(x,T0+60_000);const s=x.r.status();assert.equal(s.positions.length,0);assert.equal(s.closed[0].reason,'BY_HAND');
 await go(x,T0+BAR+1000);assert.equal(v.sent.filter(o=>o.reduce_only).length,0);
});

test('lost answers: an entry is found by its text and never sent twice, an exit too',async()=>{
 const v=venue(),x=runner(v);v.lost=b=>b.price==='92'&&b.contract==='A_USDT';await start(x);
 assert.equal(x.r.status().orders.unknown,1);
 v.fill(order(v,92)[0].text);await go(x,T0+40_000);
 assert.equal(x.r.status().orders.unknown,0);near(x.r.status().positions[0].size,.22);
 v.lost=null;let once=true;
 const place=v.trade.placeOrder;v.trade.placeOrder=async(b,o)=>{const r=await place(b,o);if(b.reduce_only&&once){once=false;throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'})}return r};
 assert.equal(await go(x,T0+BAR+1000),false);await go(x,T0+BAR+4000);
 assert.equal(v.sent.filter(o=>o.reduce_only).length,1);assert.equal(x.r.status().closed.length,1);assert.equal(x.r.status().positions.length,0);
});

test('restart: a crash while sending leaves nothing behind, overdue positions close first, the switch stays as it was',async()=>{
 const v=venue(),x=runner(v);await start(x);
 v.fill(order(v,88)[0].text);
 const file=path.join(x.dir,'gate-net-live.json'),saved=JSON.parse(fs.readFileSync(file,'utf8'));
 // as saved before the first order was sent: no ids, no states
 for(const o of saved.orders){o.st='PLANNED';delete o.id;delete o.sentAt}
 fs.writeFileSync(file,JSON.stringify(saved));
 const y=runner(v,{dir:x.dir,clock:{now:T0+2*BAR+5000}});
 assert.equal(y.r.status().armed,true);assert.equal(await y.r.tick(),true,y.r.lastError);
 assert.equal([...v.orders.values()].filter(o=>o.status==='open').length,0,'no order left on the venue');
 assert.equal(v.pos.get('A_USDT|1'),0);assert.equal(y.r.status().closed.length,1);
 // filled long ago and no longer found by its text: the account's own trades tell
 const w=venue(),z=runner(w);await start(z);const o=order(w,92)[0];w.fill(o.text);w.trades=[{contract:'A_USDT',text:o.text,size:o.size,close_size:0,create_time:T0/1000+60,price:'92'}];w.orders.delete(o.id);
 const st=JSON.parse(fs.readFileSync(path.join(z.dir,'gate-net-live.json'),'utf8'));for(const q of st.orders){q.st='PLANNED';delete q.id}
 fs.writeFileSync(path.join(z.dir,'gate-net-live.json'),JSON.stringify(st));
 const q=runner(w,{dir:z.dir,clock:{now:T0+BAR+5000}});await q.r.tick();assert.equal(w.pos.get('A_USDT|1'),0);
 // an order of ours the file does not know is taken down at the next round
 w.orders.set('777',{id:'777',contract:'B_USDT',size:3,left:3,price:'50',text:NET_TEXT+'zz-1',status:'open'});
 q.r.onRound(roundOf(T0+BAR,['AUSDT','BUSDT']));await go(q,T0+BAR+8000);assert.equal(w.orders.get('777').status,'finished');
});

test('turning off cancels every resting order and keeps the exit; flatten closes at once',async()=>{
 const v=venue(),x=runner(v);await start(x);v.fill(order(v,92)[0].text);await go(x,T0+20_000);
 await x.r.disarm();
 assert.equal([...v.orders.values()].filter(o=>o.status==='open').length,0);assert.equal(x.r.status().positions.length,1);
 x.r.onRound(roundOf(T0+BAR,['AUSDT','BUSDT']));await go(x,T0+BAR+1000);
 assert.equal(x.r.status().positions.length,0);assert.equal([...v.orders.values()].filter(o=>o.status==='open').length,0,'nothing new');
 const w=venue(),y=runner(w);await start(y);w.fill(order(w,92)[0].text);await go(y,T0+20_000);
 await assert.rejects(y.r.flatten({}),{code:'CONFIRM_REQUIRED'});await y.r.flatten({confirm:'GATE_NET_FLATTEN'});
 assert.equal(w.pos.get('A_USDT|1'),0);assert.equal(y.r.status().armed,false);assert.equal(y.r.status().closed[0].reason,'FLATTEN');
});

test('the venue refuses far prices: laid later, when the market has come close enough; one already passed is dropped',async()=>{
 const v=venue({deviate:.05}),x=runner(v);await start(x);
 let s=x.r.status();assert.equal(s.orders.open,0);assert.ok(s.orders.waiting>0);assert.ok(s.rejects.PRICE_DEVIATE>0);
 const sent=v.sent.length;v.mark.set('A_USDT',96);await go(x,T0+30_000);
 s=x.r.status();assert.deepEqual(s.orders.list.filter(o=>o.st==='OPEN').map(o=>o.symbol+o.key),['AUSDTL4']);assert.equal(v.sent.length,sent+1);
 v.mark.set('A_USDT',89);await go(x,T0+60_000);
 s=x.r.status();assert.equal(s.rejects.MISSED,1,'L5 at 90 is already behind');assert.ok(s.orders.list.some(o=>o.st==='OPEN'&&o.key==='L6'));
});

test('minimum order, thin exit, no margin, loss limit',async()=>{
 const v=venue(),x=runner(v,{extra:{BUSDT:{contractSizeBase:'5'}}});await start(x);
 assert.deepEqual(x.r.status().skipped,[{symbol:'BUSDT',reason:'MIN_ORDER'}]);
 v.fill(order(v,92)[0].text);await go(x,T0+20_000);v.thin=9;await go(x,T0+BAR+1000);
 assert.equal(v.pos.get('A_USDT|1'),0);assert.deepEqual(v.sent.filter(o=>o.reduce_only).map(o=>o.size),[-22,-13,-4]);
 const w=venue(),y=runner(w);w.available=30;await start(y);assert.equal(w.sent.length,0);assert.equal(y.r.status().round.blocked,'MARGIN');
 const u=venue(),z=runner(u);await start(z);
 for(const o of [...u.orders.values()].filter(o=>o.size>0))u.fill(o.text);
 await go(z,T0+20_000);u.mark.set('A_USDT',.01);u.mark.set('B_USDT',.01);u.equity=100;
 z.r.state.baseUSD=1000;await go(z,T0+BAR+1000);
 assert.equal(z.r.status().armed,false);assert.equal(z.r.status().stop.reason,'LOSS_LIMIT');assert.ok(z.said.some(t=>t.includes('손실 한도')));
});

test('GateTradeClient.openOrders follows full pages',async()=>{
 const urls=[],all=Array.from({length:230},(_,i)=>({id:i+1,contract:'A_USDT',size:1}));
 const c=new GateTradeClient({apiKey:'k',secret:'s',fetcher:async url=>{urls.push(url);const o=Number(new URL(url).searchParams.get('offset')||0);
  return new Response(JSON.stringify(all.slice(o,o+100)),{status:200,headers:{'Content-Type':'application/json'}})}});
 assert.equal((await c.openOrders()).length,230);assert.equal(urls.length,3);
});

test('the rest of the account: positions tagged, the manual ledger and the order panel leave them out, the midnight report has its own line',async()=>{
 const {tagGateOrigins}=await import('../gate_position_actions.mjs'),{GateManualLedger}=await import('../gate_manual_ledger.mjs');
 const {listGateOrdersForPanel}=await import('../gate_manual_trade.mjs'),{formatGateDailyReport,formatPositionsSummary}=await import('../account_alerts.mjs');
 const rows=[{symbol:'AUSDT',venueSymbol:'A-USDT',direction:'LONG',size:1,avg:10,unrealized:-1},{symbol:'BUSDT',venueSymbol:'B-USDT',direction:'LONG',size:1,avg:10,unrealized:2}];
 const tagged=tagGateOrigins(rows,new Set(),(s,d,n)=>s==='AUSDT'&&d==='LONG'&&n===1);
 assert.deepEqual(tagged.map(r=>r.origin),['net','manual']);
 const ledger=new GateManualLedger({});ledger.observe(tagged,1000);assert.deepEqual(Object.keys(ledger.store.positions),['BUSDT|LONG']);
 const text=formatPositionsSummary(tagged,{layout:'stacked'});assert.match(text,/🕸 <b>급락 그물 1개<\/b> · 미실현 <b>−\$1\.00/);assert.doesNotMatch(text,/AUSDT|A 🟢|수동 2/);assert.match(text,/포지션 2개/);
 const v=venue();v.foreignOrders.push({id:'1',contract:'A_USDT',size:1,left:1,price:'5',text:NET_TEXT+'abc-1',status:'open'},{id:'2',contract:'A_USDT',size:1,left:1,price:'5',text:'web',status:'open'});
 assert.deepEqual((await listGateOrdersForPanel({tradeClient:v.trade,contracts:new Map()})).map(o=>o.orderId),['2']);
 const at=Date.parse('2026-12-22T10:00:00+09:00');
 const report=formatGateDailyReport({day:'2026-12-22',scalpClosed:[{closedAt:at,netUSD:5}],netClosed:[{closedAt:at,netUSD:-2}],dailyByDay:{'2026-12-22':10}});
 assert.match(report,/급락 그물: <b>−\$2\.00<\/b> \(1건 · 승 0\)/);assert.match(report,/수동: <b>\+\$7\.00/);
 assert.doesNotMatch(formatGateDailyReport({day:'2026-12-22',dailyByDay:{'2026-12-22':10}}),/급락 그물/);
});

test('screen: its own badge, never 단타·급변; the switch, the size and the paper figures',async()=>{
 const {netLiveHTML,netPaperHTML,NET_BADGE}=await import('../public/gate_net_ui.js'),{gatePositionsHTML,gateClosedTradesHTML,gateMergedClosed,gateSummaryHTML}=await import('../public/gate_ui.js');
 const v=venue(),x=runner(v);
 const off=netLiveHTML(x.r.status());assert.match(off,/○ OFF/);assert.match(off,/data-net="arm"/);assert.match(off,/<option value="0\.25" selected>1\/4 크기/);
 await start(x);v.fill(order(v,92)[0].text);await go(x,T0+20_000);
 const on=netLiveHTML(x.r.status(),{now:x.clock.now});assert.match(on,/● ON/);assert.match(on,/걸린 주문 11개/);assert.match(on,/data-net="flatten"/);
 const s={configured:true,mode:'LIVE',stats:{trades:1,netUSD:3},positions:[],closed:[]};
 assert.ok(gatePositionsHTML(s,null,{net:x.r.status()}).includes(NET_BADGE));
 v.mark.set('A_USDT',95);await go(x,T0+BAR+1000);const live=x.r.status();
 const list=gateClosedTradesHTML(gateMergedClosed([],null,live));assert.ok(list.includes('급락 그물'));assert.doesNotMatch(list,/단타·급변|급\d|NaN|undefined/);assert.match(list,/4시간봉 마감 정리/);
 const sum=gateSummaryHTML(s,{net:live});assert.match(sum,/급락 그물 손익 \(실현\)/);assert.doesNotMatch(gateSummaryHTML(s,{}),/급락 그물/);
 assert.doesNotMatch(on+netLiveHTML(live),/NaN|undefined/);
 const p=new GateNetPaper({market:paperMarket({now:T0+2000},true),now:()=>T0+2000,sleep:async()=>{}});
 assert.doesNotMatch(netPaperHTML(p.status()),/NaN|undefined/);await p.tick();assert.match(netPaperHTML(p.status()),/300개 종목 · 가상 주문 1800개/);assert.match(netPaperHTML(p.status()),/300개 종목 전부[\s\S]*그중 거래대금 상위 40개만/);
 assert.match(netLiveHTML(null),/가상 장부만/);
});

// ---- what the real account picks (Sung 2026-12-22 20:07) ------------------------------------
const coin=(i,o={})=>({symbol:'P'+String(i).padStart(3,'0')+'USDT',rank:i,open:100,atr:5,up:0,levels:netLevels(100,o.atr??5),...o});
test('picks: lively coins of the 300, LONG not after a run, SHORT only the 40 largest, 70 seats, unknown left out',()=>{
 const of=o=>netPicks([coin(o.rank??1,o)]).get('P'+String(o.rank??1).padStart(3,'0')+'USDT')??[];
 assert.deepEqual(of({}),[1,-1]);assert.deepEqual(of({rank:40}),[1,-1]);assert.deepEqual(of({rank:41}),[1]);assert.deepEqual(of({rank:300}),[1]);assert.deepEqual(of({rank:301}),[]);
 assert.deepEqual(of({atr:3.99}),[]);assert.deepEqual(of({atr:4}),[1,-1]);
 assert.deepEqual(of({up:.1}),[1,-1]);assert.deepEqual(of({up:.101}),[-1],'after a run: no LONG');assert.deepEqual(of({up:-.5}),[1,-1]);
 for(const up of [null,undefined,NaN,'0'])assert.deepEqual(of({up,rank:41}),[],String(up));
 for(const bad of [{atr:NaN},{atr:null},{open:0},{open:NaN},{levels:[]}])assert.deepEqual(of(bad),[]);
 const many=netPicks(Array.from({length:300},(_,i)=>coin(i+1,{atr:4+(i%100)/100})));
 assert.equal([...many.values()].flat().length,NET_RULES.live.seats);assert.equal([...many.keys()][0],'P100USDT','the liveliest first');
 assert.equal(netPicks(Array.from({length:301},(_,i)=>({...coin(i+1),rank:undefined}))).has('P301USDT'),false);
});
test('24 hours: from the open six bars back, unknown when that bar is missing',()=>{
 const rows=Array.from({length:50},(_,i)=>row(T0-(49-i)*BAR,i===43?80:100,101,99,100));
 near(netCoinPlan(rows,T0).up,.25);assert.equal(netCoinPlan(rows.filter(r=>r[0]!==T0-6*BAR),T0).up,null);
});
test('paper of the picks: the nearest orders of a bar up to 15 whole ones, a SHORT counts and earns a third',()=>{
 const t=(i,side,price,net=3)=>({bar:1,side,price,open:100,net,harsh:null,id:i});
 const list=[...Array.from({length:20},(_,i)=>t(i,1,80-i)),t(90,-1,101,9)],got=netCapped(list);
 assert.equal(got[0].id,90);assert.equal(got[0].net,3);assert.equal(got.length,16);assert.deepEqual(got.slice(1).map(x=>x.id),Array.from({length:15},(_,i)=>i));
 assert.equal(netCapped([...list,{...t(5,1,50),bar:2}]).length,17,'each bar on its own');
});
const lively=(n,t=T0)=>({t,coins:Array.from({length:n},(_,i)=>coin(i+1))});
test('the real account lays what is picked: LONG whole, SHORT a third, the round again adds nothing, a changed way is told once',async()=>{
 const list=lively(60),coins=list.coins.map(c=>c.symbol),v=venue(),x=runner(v,{coins,scales:null,pick:null});
 assert.deepEqual(x.r.status().scales,[.25,.5,1,2,3]);await assert.rejects(x.r.arm({scale:4,confirm:'GATE_NET_ARM'}),{code:'NET_SCALE_INVALID'});
 list.coins[4].up=.3;list.coins[5].atr=3;
 await x.r.arm({scale:3,confirm:'GATE_NET_ARM'});x.clock.now=T0+3000;x.r.onRound(list);await x.r.tick();
 const by=c=>v.sent.filter(o=>o.contract===c.replace('USDT','_USDT')),s=x.r.status();
 // 59 lively coins: 70 seats, in the order of the list (all move alike).
 assert.equal(v.sent.length,210);assert.equal(s.round.looked,60);
 assert.deepEqual([by('P001USDT').filter(o=>o.size>0).length,by('P001USDT').filter(o=>o.size<0).length],[3,3]);assert.equal(by('P005USDT').filter(o=>o.size>0).length,0);assert.equal(by('P006USDT').length,0);
 for(const o of v.sent)near(Math.abs(o.size)*.01*Number(o.price),o.size>0?60:20,1.3);
 x.r.onRound(list);assert.equal(x.r.pending,null);await go(x,T0+6000);assert.equal(v.sent.length,210);assert.equal(x.said.filter(t=>/후보/.test(t)).length,0);
 const f=path.join(x.dir,'gate-net-live.json'),saved=JSON.parse(fs.readFileSync(f));delete saved.rule;fs.writeFileSync(f,JSON.stringify(saved));
 const y=runner(v,{coins,scales:null,pick:null,dir:x.dir,clock:x.clock});await go(y,T0+30_000);await go(y,T0+40_000);
 assert.equal(y.said.filter(t=>/후보를 300개로 넓히고 .*한 봉에 주문 15개 금액만큼 체결되면 나머지는 취소 · 새 주문은 다음 4시간봉부터/.test(t)).length,1);assert.equal(v.sent.length,210);
 // Its loss limit: 8 % x size, never more than 10 % of the account.
 near(y.r.status().stopLimitUSD,600);const z=runner(venue(),{scales:null});await z.r.arm({scale:1,confirm:'GATE_NET_ARM'});near(z.r.status().stopLimitUSD,480);
});
const batch=v=>{v.batches=[];v.trade.cancelOrders=async ids=>{if(v.batchFail)throw Object.assign(Error('down'),{code:'HTTP_500'});v.batches.push(ids);
 return ids.map(id=>{const o=v.orders.get(id);if(o?.status!=='open')return {id,succeeded:false};o.status='finished';o.finish='cancelled';return {id,succeeded:true}})};return v};
const openOf=v=>[...v.orders.values()].filter(o=>o.status==='open'&&!o.reduce_only);
for(const fails of [false,true])test('15 whole orders filled in one bar: everything else is taken down at once, nothing is laid again, the next bar is normal'+(fails?' (the batch request fails)':''),async()=>{
 const list=lively(40),coins=list.coins.map(c=>c.symbol),held=new Set(),v=batch(venue()),x=runner(v,{coins,scales:null,pick:null,held});
 await x.r.arm({scale:3,confirm:'GATE_NET_ARM'});x.clock.now=T0+3000;x.r.onRound(list);await x.r.tick();assert.equal(openOf(v).length,210);
 const longs=openOf(v).filter(o=>o.size>0),shorts=openOf(v).filter(o=>o.size<0);
 // 14 LONG and two SHORT (a third each): 14.7, not yet.
 for(const o of longs.slice(0,14))v.fill(o.text);for(const o of shorts.slice(0,2))v.fill(o.text);
 await go(x,T0+10_000);assert.equal(x.r.status().round.capped,null);near(x.r.status().round.filledUnits,14.67,.4);assert.equal(openOf(v).length,194);
 // The scalp takes one coin before the limit is reached: its six orders are taken off, and must not come back once it is.
 held.add(coins[33]);await go(x,T0+11_500);assert.equal(openOf(v).length,188);
 // Two more, and one half filled while the orders are being taken down.
 v.batchFail=fails;v.fill(longs[14].text);v.fill(longs[15].text);v.fill(longs[16].text,10);await go(x,T0+14_500);
 let s=x.r.status();assert.equal(openOf(v).length,0);assert.ok(s.round.capped.units>=15);assert.equal(s.orders.open+s.orders.waiting+s.orders.unknown,0);
 if(!fails){assert.ok(v.batches.every(b=>b.length<=20));assert.equal(v.batches.flat().length,188)}
 const onVenue=[...v.pos].filter(([,n])=>n>0).reduce((a,[,n])=>a+n,0),onRecord=x.r.state.lanes.reduce((a,l)=>a+l.qty,0);near(onRecord,onVenue);
 assert.equal(x.said.filter(t=>/체결 상한\(주문 15개 금액\)에 닿아 남은 주문/.test(t)).length,1);
 // Nothing comes back in this bar: not after the scalp left a coin, not for a coin that came late, not after a restart.
 const kept=x.r.state.orders.length;held.add(coins[30]);await go(x,T0+20_000);held.clear();await go(x,T0+30_000);x.r.onRound({...lively(45)});await go(x,T0+40_000);await go(x,T0+110_000);
 assert.equal(x.r.state.orders.length,kept);assert.equal(x.r.pending,null);assert.equal(x.r.state.events.filter(e=>e.type==='LAID_AGAIN').length,0);
 const y=runner(v,{coins,scales:null,pick:null,dir:x.dir,clock:x.clock});y.r.onRound(lively(40));await go(y,T0+120_000);assert.equal(openOf(v).length,0);assert.equal(v.sent.length,210);
 v.batchFail=false;y.r.onRound(lively(40,T0+BAR));await go(y,T0+BAR+3000);s=y.r.status();assert.equal(s.positions.length,0);assert.equal([...v.pos.values()].reduce((a,n)=>a+n,0),0);assert.equal(openOf(v).length,210);assert.equal(s.round.capped,null);
});
test('a crash while the bar is being laid: the rest is not sent; an order the venue would not cancel is tried again',async()=>{
 const list=lively(34),coins=[...list.coins.map(c=>c.symbol),'LATEUSDT'],v=batch(venue()),x=runner(v,{coins,scales:null,pick:null});
 await x.r.arm({scale:3,confirm:'GATE_NET_ARM'});x.clock.now=T0+3000;let n=0;
 v.fail=()=>{if(++n===61)for(const o of openOf(v).filter(o=>o.size>0).slice(0,18))v.fill(o.text);return null};
 const cancel=v.trade.cancelOrder,batchOf=v.trade.cancelOrders;let stuck=null;
 v.trade.cancelOrders=async ids=>{stuck??=ids.find(i=>v.orders.get(i).status==='open');return batchOf(ids.filter(i=>i!==stuck))};v.trade.cancelOrder=async id=>{if(id===stuck&&x.clock.now<T0+100_000)throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'});return cancel(id)};
 x.r.onRound(list);await x.r.tick();
 assert.ok(v.sent.length<=90,String(v.sent.length));assert.equal(openOf(v).length,1);assert.ok(x.r.status().round.capped);
 await go(x,T0+300_000);assert.equal(openOf(v).length,0);assert.equal(x.r.status().orders.open,0);
 // A coin whose candle came late is not laid in a bar that is closed that way.
 const kept=x.r.state.orders.length;list.coins[0].atr=6;x.r.onRound({t:T0,coins:[...list.coins,{...coin(1),symbol:'LATEUSDT',atr:9}]});await go(x,T0+303_000);assert.equal(x.r.state.orders.length,kept);assert.equal(x.r.pending,null);
});
test('no answer to an order when the limit is reached: it arrives later, fills, and is still closed at the next open',async()=>{
 const list=lively(20),coins=list.coins.map(c=>c.symbol),v=batch(venue()),x=runner(v,{coins,scales:null,pick:null});
 const place=v.trade.placeOrder;let late=null;v.trade.placeOrder=async(b,o)=>{if(!late&&b.contract==='P001_USDT'&&b.size>0){late=()=>place(b);throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'})}return place(b,o)};
 await x.r.arm({scale:3,confirm:'GATE_NET_ARM'});x.clock.now=T0+3000;x.r.onRound(list);await x.r.tick();assert.ok(late);assert.equal(x.r.status().orders.unknown,1);
 for(const o of openOf(v).filter(o=>o.size>0&&o.contract!=='P001_USDT').slice(0,16))v.fill(o.text);
 await go(x,T0+8000);assert.ok(x.r.status().round.capped);assert.equal(openOf(v).length,0);assert.equal(x.r.status().orders.unknown,0);
 v.trade.placeOrder=place;const row=await late();v.fill(row.text);assert.ok(v.pos.get('P001_USDT|1')>0);
 for(const at of [3000,6000,9000])await go(x,T0+BAR+at);
 assert.equal([...v.pos.values()].reduce((a,n)=>a+n,0),0);assert.equal(x.r.status().positions.length,0);
});
test('the nearest order of 15 coins filled is 15 whole orders on the first read, before any order was looked up',async()=>{
 const list=lively(20),coins=list.coins.map(c=>c.symbol),v=batch(venue()),x=runner(v,{coins,scales:null,pick:null});
 await x.r.arm({scale:3,confirm:'GATE_NET_ARM'});x.clock.now=T0+3000;x.r.onRound(list);await x.r.tick();
 for(const o of openOf(v).filter(o=>o.size>0&&o.price==='80').slice(0,15))v.fill(o.text);
 await go(x,T0+8000);assert.equal(x.r.status().round.capped?.units,15);assert.equal(openOf(v).length,0);
});
test('everything closed by hand right after the limit: the positions go first, not after the last look at 190 orders',async()=>{
 const list=lively(40),coins=list.coins.map(c=>c.symbol),v=batch(venue()),x=runner(v,{coins,scales:null,pick:null});
 await x.r.arm({scale:3,confirm:'GATE_NET_ARM'});x.clock.now=T0+3000;x.r.onRound(list);await x.r.tick();
 for(const o of openOf(v).filter(o=>o.size>0).slice(0,18))v.fill(o.text);
 const get=v.trade.getOrder,place=v.trade.placeOrder,log=[];let flat=null;
 v.trade.getOrder=async id=>{log.push('get');return get(id)};v.trade.placeOrder=async(b,o)=>{if(b.reduce_only)log.push('close');return place(b,o)};
 x.r.sleep=async ms=>{x.clock.now+=ms;if(ms===300&&!flat){log.length=0;flat=x.r.flatten({confirm:'GATE_NET_FLATTEN'})}};
 await go(x,T0+8000);assert.ok(flat,'pressed while the orders are looked up');await flat;
 assert.ok(log.indexOf('close')>=0&&log.indexOf('close')<45,String(log.indexOf('close')));
 assert.equal([...v.pos.values()].reduce((a,n)=>a+n,0),0);const s=x.r.status();assert.equal(s.armed,false);assert.equal(s.positions.length,0);assert.equal(s.orders.open+s.orders.waiting+s.orders.unknown,0);assert.equal(openOf(v).length,0);
});
test('a coin whose candle came late: what filled is counted before its orders go out',async()=>{
 const list=lively(30),coins=[...list.coins.map(c=>c.symbol),'LATEUSDT'],v=batch(venue()),x=runner(v,{coins,scales:null,pick:null});
 await x.r.arm({scale:3,confirm:'GATE_NET_ARM'});x.clock.now=T0+3000;x.r.onRound(list);await x.r.tick();assert.equal(v.sent.length,180);
 for(const o of openOf(v).filter(o=>o.size>0).slice(0,18))v.fill(o.text);
 x.r.onRound({t:T0,coins:[...list.coins,{...coin(31),symbol:'LATEUSDT'}]});assert.ok(x.r.pending);await go(x,T0+4000);
 assert.equal(v.sent.length,180);assert.ok(x.r.status().round.capped);assert.equal(openOf(v).length,0);
});
test('laying a bar: what filled cannot be counted, so the rest is not sent; it goes on once it can, and stops at the limit',async()=>{
 const list=lively(30),coins=list.coins.map(c=>c.symbol),v=batch(venue()),x=runner(v,{coins,scales:null,pick:null}),positions=v.trade.positions;let down=false;
 v.fail=()=>{if(v.sent.length===30)down=true;return null};
 v.trade.positions=async()=>{if(down)throw Object.assign(Error('down'),{code:'HTTP_502'});return positions()};
 await x.r.arm({scale:3,confirm:'GATE_NET_ARM'});x.clock.now=T0+3000;x.r.onRound(list);assert.equal(await x.r.tick(),false);
 assert.equal(v.sent.length,30);assert.equal(x.r.status().orders.waiting,150);
 await go(x,T0+20_000);assert.equal(v.sent.length,30,'still not counted');
 down=false;await go(x,T0+40_000);assert.equal(v.sent.length,180);assert.equal(x.r.status().orders.waiting,0);assert.equal(new Set(v.sent.map(o=>o.text)).size,180);
 // The same, with the limit reached meanwhile: nothing more is sent.
 const w=batch(venue()),y=runner(w,{coins,scales:null,pick:null}),read=w.trade.positions;let off=false;
 w.fail=()=>{if(w.sent.length===60)off=true;return null};w.trade.positions=async()=>{if(off)throw Object.assign(Error('down'),{code:'HTTP_502'});return read()};
 await y.r.arm({scale:3,confirm:'GATE_NET_ARM'});y.clock.now=T0+3000;y.r.onRound(list);await y.r.tick();
 const open=openOf(w).filter(o=>o.size>0);for(const o of open)w.fill(o.text);assert.equal(open.length,30);
 off=false;await go(y,T0+40_000);assert.equal(w.sent.length,60);assert.equal(openOf(w).length,0);assert.ok(y.r.status().round.capped);
});
test('a size that no longer exists: the largest that does, and the loss limit it was turned on with',async()=>{
 const v=venue(),y=runner(v);await start(y);assert.equal(y.r.status().scale,1);
 v.fill(order(v,92)[0].text);await go(y,T0+20_000);
 const f=path.join(y.dir,'gate-net-live.json'),s=JSON.parse(fs.readFileSync(f));for(const k of ['coins','armedScale','toldScale'])delete s[k];s.realizedSinceArm=-300;fs.writeFileSync(f,JSON.stringify(s));
 const z=runner(v,{scales:[.25,.5],dir:y.dir,clock:y.clock});assert.equal(z.r.status().scale,.5);assert.equal(z.r.status().armed,true);
 await go(z,T0+30_000);await go(z,T0+40_000);
 assert.equal(z.said.filter(t=>/주문 크기 1배 → 0\.5배 .* 약 2%/.test(t)).length,1);
 await go(z,T0+BAR+1000);assert.equal(z.r.status().closed[0].scale,1,'the size it was filled at');
 assert.equal(z.r.status().armed,true,'-300 of 6000: past 4 %, not past 8 %');
 z.r.onRound(roundOf(T0+BAR,['AUSDT']));await go(z,T0+BAR+5000);
 assert.equal(z.r.state.orders.filter(o=>o.bar===T0+BAR&&o.side>0).every(o=>Math.abs(o.size*o.mult*o.price-10)<2.5),true,'half of 1/300');
});
test('the account takes no more orders: 60 of ours make room, the rest is not tried, and it is told',async()=>{
 const coins=Array.from({length:20},(_,i)=>'X'+String(i).padStart(2,'0')+'USDT'),v=venue(),x=runner(v,{coins,scales:null});
 v.fail=b=>!b.reduce_only&&[...v.orders.values()].filter(o=>o.status==='open').length>=100?Object.assign(Error('TOO_MANY_ORDERS'),{code:'HTTP_400'}):null;
 await x.r.arm({scale:.5,confirm:'GATE_NET_ARM'});x.clock.now=T0+3000;x.r.onRound(roundOf(T0,coins));await x.r.tick();
 assert.equal([...v.orders.values()].filter(o=>o.status==='open').length,40);assert.ok(x.said.some(t=>t.includes('60개를 거두고')));
 assert.ok(x.r.status().rejects.ACCOUNT_ORDERS_FULL>0);assert.ok(v.sent.length<=104,'not one refusal per order');
});

test('an answer that comes after turning off: the stray order is found and taken down, its fill is kept and closed',async()=>{
 const v=venue(),x=runner(v);let late=null;
 const place=v.trade.placeOrder;v.trade.placeOrder=async(b,o)=>{if(b.price==='92'&&b.contract==='A_USDT'&&!late){late=()=>place(b);throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'})}return place(b,o)};
 await start(x);await x.r.disarm();assert.equal(x.r.status().orders.unknown,0);
 await late();v.fill(order(v,92)[0].text,5);assert.equal([...v.orders.values()].filter(o=>o.status==='open').length,1);
 await go(x,T0+90_000);
 assert.equal([...v.orders.values()].filter(o=>o.status==='open').length,0);near(x.r.status().positions[0].size,.05);
 await go(x,T0+BAR+1000);assert.equal(v.pos.get('A_USDT|1'),0);
});

test('a refused cancel does not hold up the exits of other coins, and is tried again',async()=>{
 const v=venue(),x=runner(v);await start(x);v.fill(order(v,92)[0].text);await go(x,T0+20_000);
 const cancel=v.trade.cancelOrder;let bad=true;v.trade.cancelOrder=async id=>{const o=v.orders.get(String(id));if(bad&&o?.contract==='B_USDT')throw Object.assign(Error('busy'),{code:'HTTP_502'});return cancel(id)};
 assert.equal(await go(x,T0+BAR+1000),false);assert.equal(v.pos.get('A_USDT|1'),0,'closed all the same');
 x.r.onRound(roundOf(T0+BAR,['AUSDT','BUSDT']));await go(x,T0+BAR+4000);
 let s=x.r.status();assert.equal(s.round.t,T0+BAR);assert.deepEqual(s.skipped,[{symbol:'BUSDT',reason:'UNSETTLED'}],'only the stuck coin waits');
 assert.equal(s.orders.list.filter(o=>o.symbol==='AUSDT').length,6);
 await go(x,T0+BAR+200_000);await go(x,T0+BAR+300_000);assert.equal(x.said.filter(t=>t.includes('정리가 끝나지 않았습니다')).length,1,'told once');
 await go(x,T0+BAR+2_100_000);assert.equal(x.said.filter(t=>t.includes('정리가 끝나지 않았습니다')).length,2,'and again after half an hour');
 bad=false;await go(x,T0+BAR+2_200_000);assert.equal([...v.orders.values()].filter(o=>o.status==='open'&&o.contract==='B_USDT').length,0);
});

// Independent review 2026-12-22: each case below had left an order or a position unmanaged.
test('review H1: a position list that lags behind the fill is never read as closed by hand',async()=>{
 const v=venue(),x=runner(v);await start(x);const list=v.trade.positions,one=v.trade.dualPositions;let hide=true;
 v.trade.positions=async()=>hide?[]:list();v.trade.dualPositions=async c=>hide?one(c).then(r=>r.map(y=>({...y,size:0}))):one(c);
 await go(x,T0+BAR-9000);v.fill(order(v,92)[0].text);await go(x,T0+BAR+500);
 assert.equal(v.pos.get('A_USDT|1'),0,'sold all the same: the venue decides');assert.equal(x.r.status().closed[0].reason,'NEXT_OPEN');
 // both reads miss it for a while in the middle of a bar
 const w=venue(),y=runner(w);await start(y);w.fill(order(w,92)[0].text);await go(y,T0+20_000);const l2=w.trade.positions;w.trade.positions=async()=>[];
 await go(y,T0+40_000);await go(y,T0+60_000);await go(y,T0+80_000);assert.equal(y.r.status().positions.length,1,'the coin itself is asked');
 w.trade.positions=l2;await go(y,T0+BAR+1000);assert.equal(w.pos.get('A_USDT|1'),0);
});
test('review H2: a file that cannot be written stops new orders, never an exit',async()=>{
 const v=venue(),x=runner(v);await start(x);v.fill(order(v,92)[0].text);await go(x,T0+20_000);
 const plain=path.join(x.dir,'plain');fs.writeFileSync(plain,'');x.r.file=path.join(plain,'net.json');x.r.onRound(roundOf(T0+BAR,['AUSDT','BUSDT']));const sent=v.sent.length;
 await go(x,T0+BAR+1000);assert.equal(v.pos.get('A_USDT|1'),0);assert.equal(v.sent.length,sent+1,'the exit only');
 assert.ok(x.said.some(t=>t.includes('저장하지 못하고')));assert.equal([...v.orders.values()].filter(o=>o.status==='open').length,0);
 const y=runner(venue());y.r.file=path.join(plain,'net.json');await assert.rejects(y.r.arm({scale:1,confirm:'GATE_NET_ARM'}),{code:'NET_SAVE_FAILED'});assert.equal(y.r.state.armed,false);
});
test('review H3: what a switched-off runner left behind is seen and drained, and cannot be turned on',async()=>{
 const v=venue(),x=runner(v);assert.equal(GateNetLive.leftover(x.dir),false);await start(x);v.fill(order(v,92)[0].text);await go(x,T0+20_000);
 assert.equal(GateNetLive.leftover(x.dir),true);
 const clock={now:T0+60_000},d=new GateNetLive({directory:x.dir,trade:v.trade,contracts:async()=>new Map(),tickers:async()=>[],drainOnly:true,now:()=>clock.now,sleep:async()=>{}});
 await d.disarm('GATE_NET_OFF');assert.equal([...v.orders.values()].filter(o=>o.status==='open').length,0);
 await assert.rejects(d.arm({scale:.5,confirm:'GATE_NET_ARM'}),{code:'GATE_NET_OFF'});
 clock.now=T0+BAR+1000;await d.tick();assert.equal(v.pos.get('A_USDT|1'),0);assert.equal(GateNetLive.leftover(x.dir),false);
 fs.writeFileSync(path.join(x.dir,'gate-net-live.json'),'{broken');assert.equal(GateNetLive.leftover(x.dir),null);
});
test('review M1, M2: flatten goes on past a failing cancel; a stop pressed while it is being turned on wins',async()=>{
 const v=venue(),x=runner(v);await start(x);v.fill(order(v,92)[0].text);await go(x,T0+20_000);
 const cancel=v.trade.cancelOrder;let bad=true;v.trade.cancelOrder=async id=>{if(bad&&v.orders.get(String(id))?.contract==='B_USDT')throw Object.assign(Error('busy'),{code:'HTTP_502'});return cancel(id)};
 await assert.rejects(x.r.flatten({confirm:'GATE_NET_FLATTEN'}),{code:'NET_FLATTEN_PARTIAL'});assert.equal(v.pos.get('A_USDT|1'),0,'sold now');
 // one of the stuck orders fills before its cancel gets through: closed at once as well
 const b=[...v.orders.values()].find(o=>o.contract==='B_USDT'&&o.status==='open'&&o.size>0);v.fill(b.text);bad=false;
 await go(x,T0+120_000);await go(x,T0+130_000);assert.equal(v.pos.get('B_USDT|1'),0);assert.equal([...v.orders.values()].filter(o=>o.status==='open').length,0);
 const w=venue(),y=runner(w),account=w.trade.account;let go2;w.trade.account=async()=>{await new Promise(r=>{go2=r});return account()};
 const arming=y.r.arm({scale:1,confirm:'GATE_NET_ARM'});await new Promise(r=>setImmediate(r));const off=y.r.disarm('HALT');go2();
 await assert.rejects(arming,{code:'ARM_CANCELLED'});await off;assert.equal(y.r.status().armed,false);
});
test('review M3: a lost exit answer never sells the manual part twice',async()=>{
 const v=venue(),x=runner(v);await start(x);v.fill(order(v,92)[0].text);await go(x,T0+20_000);v.pos.set('A_USDT|1',122);
 const place=v.trade.placeOrder,get=v.trade.getOrder;let once=true;v.trades=[];
 v.trade.placeOrder=async(b,o)=>{const r=await place(b,o);if(b.reduce_only&&once){once=false;throw Object.assign(Error('bad gateway'),{code:'HTTP_502'})}return r};
 v.trade.getOrder=async id=>{if(String(id).startsWith(NET_TEXT+'x'))throw Object.assign(Error('ORDER_NOT_FOUND'),{code:'HTTP_404'});return get(id)};
 for(const s of [1,4,8,15,30,60])await go(x,T0+BAR+s*1000);
 assert.equal(v.pos.get('A_USDT|1'),100);assert.equal(x.r.status().positions.length,0);
 // really not done: sent again, after a wait
 const w=venue(),y=runner(w);await start(y);w.fill(order(w,92)[0].text);await go(y,T0+20_000);const p2=w.trade.placeOrder;let n=0;
 w.trade.placeOrder=async(b,o)=>{if(b.reduce_only&&!n++)throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'});return p2(b,o)};
 await go(y,T0+BAR+1000);await go(y,T0+BAR+5000);assert.equal(w.pos.get('A_USDT|1'),22);for(const s of [25,60])await go(y,T0+BAR+s*1000);assert.equal(w.pos.get('A_USDT|1'),0);
});
test('review M5, M7, M8: a failing placement does not stop the watch; a later trigger or scalp entry pulls the coin',async()=>{
 const v=venue(),held=new Set(),x=runner(v,{coins:['AUSDT','BUSDT','CUSDT'],held});await start(x);
 const account=v.trade.account;v.trade.account=async()=>{throw Object.assign(Error('down'),{code:'HTTP_503'})};
 x.r.onRound(roundOf(T0,['AUSDT','BUSDT','CUSDT']));v.pos.set('A_USDT|1',50);assert.equal(await go(x,T0+40_000),false);
 assert.equal(x.r.status().orders.list.some(o=>o.symbol==='AUSDT'),false);v.trade.account=account;
 held.add('BUSDT');await go(x,T0+43_000);assert.equal(x.r.status().orders.list.some(o=>o.symbol==='BUSDT'),false);
 await go(x,T0+46_000);assert.equal(x.r.status().orders.list.filter(o=>o.symbol==='CUSDT').length,6);
 v.triggers.push({initial:{contract:'C_USDT'}});await go(x,T0+80_000);assert.equal(x.r.status().orders.open,0);
});
test('review M6: a manual trade that overlaps one of these on the same coin is an estimate, not the account book sum',async()=>{
 const {GateManualLedger}=await import('../gate_manual_ledger.mjs');let now=1_000_000;
 const l=new GateManualLedger({now:()=>now,netRecords:()=>[{id:'n',symbol:'AUSDT',openedAt:900_000,closedAt:1_300_000}],incomeRows:async()=>[{symbol:'AUSDT',incomeType:'REALIZED_PNL',income:'-80',time:1_290_000}]});
 const at=(t,size)=>{now=t;l.observe(size?[{symbol:'AUSDT',venueSymbol:'A-USDT',direction:'SHORT',size,avg:10,mark:9,origin:'manual'}]:[],t)};
 at(1_000_000,0);at(1_005_000,1);at(1_010_000,1);at(1_200_000,0);at(1_205_000,0);now=1_300_000;await l.settle();
 const c=l.status().closed[0];assert.equal(c.netSource,'MIXED_WITH_NET');assert.ok(c.netUSD>0.9);
});
test('review L1, L2, L3, L7: loss limit after funding, tagging by size, the rest after an update, a very late fill',async()=>{
 const v=venue(),x=runner(v);await start(x);v.fill(order(v,92)[0].text);await go(x,T0+20_000);
 assert.equal(x.r.owns('AUSDT','LONG',.22+.23+.22),true,'may be fills not read yet');assert.equal(x.r.owns('AUSDT','LONG',10),false,'more than all its orders');
 await go(x,T0+BAR+1000);x.r.state.realizedSinceArm=-479.99;await go(x,T0+BAR+300_000);assert.equal(x.r.status().stop?.reason,'LOSS_LIMIT','the funding tips it over');
 // an update begins after two orders
 const w=venue(),y=runner(w);let ok=true;y.r.available=()=>ok;const place=w.trade.placeOrder;w.trade.placeOrder=async(b,o)=>{const r=await place(b,o);if(w.sent.length>=2)ok=false;return r};
 await start(y);assert.ok(w.sent.length<12);ok=true;w.trade.placeOrder=place;await go(y,T0+10_000);assert.equal(y.r.status().orders.open,12);
 // no answer, given up, then it arrives and fills
 const u=venue(),z=runner(u);let late=null;const p3=u.trade.placeOrder;u.trade.placeOrder=async(b,o)=>{if(b.price==='92'&&b.contract==='A_USDT'&&!late){late=()=>p3(b);throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'})}return p3(b,o)};
 await start(z);await go(z,T0+40_000);assert.equal(z.r.status().orders.unknown,0);await late();u.fill(order(u,92)[0].text);
 await go(z,T0+BAR+1000);await go(z,T0+BAR+5000);assert.equal(u.pos.get('A_USDT|1'),0);
});

test('second review H1: closed by hand while the server was down — one order at most, and a later manual position is never sold',async()=>{
 for(const empty of ['ZERO_FILL','REDUCE_ONLY_FAIL','POSITION_EMPTY']){
  const v=venue(),x=runner(v);v.empty=empty;await start(x);v.fill(order(v,92)[0].text);await go(x,T0+20_000);
  v.hand('A_USDT',1,-22);const y=runner(v,{dir:x.dir,clock:{now:T0+BAR+600_000}}),sent=()=>v.sent.filter(o=>o.reduce_only).length;
  await y.r.tick();assert.equal(y.r.status().closed[0]?.reason,'BY_HAND',empty);assert.ok(sent()<=1);
  v.hand('A_USDT',1,100);for(let i=1;i<30;i++)await go(y,T0+BAR+600_000+i*60_000);
  assert.equal(v.pos.get('A_USDT|1'),100,empty);assert.ok(sent()<=1);
 }
 // closed and opened again, larger, before the restart: not one order
 const v=venue(),x=runner(v);await start(x);v.fill(order(v,92)[0].text);await go(x,T0+20_000);v.hand('A_USDT',1,-22);v.hand('A_USDT',1,100);
 const y=runner(v,{dir:x.dir,clock:{now:T0+BAR+600_000}});await y.r.tick();
 assert.equal(v.pos.get('A_USDT|1'),100);assert.equal(v.sent.filter(o=>o.reduce_only).length,0);assert.equal(y.r.status().positions.length,0);
 // part of it closed, then more added: only the part that was never closed is its own; a short on the same coin does not count
 const w=venue(),z=runner(w);await start(z);w.fill(order(w,92)[0].text);await go(z,T0+20_000);w.hand('A_USDT',1,-10);w.hand('A_USDT',1,50);w.hand('A_USDT',-1,40);w.hand('A_USDT',-1,-40);
 const q=runner(w,{dir:z.dir,clock:{now:T0+BAR+600_000}});await q.r.tick();assert.equal(w.pos.get('A_USDT|1'),50);assert.equal(w.sent.at(-1).size,-12);
});
test('second review M1, L1, L2: exits come before the search for lost entries; flatten does not wait; prices down, watch on',async()=>{
 const v=venue(),x=runner(v);const place=v.trade.placeOrder;
 v.trade.placeOrder=async(b,o)=>{if(b.contract==='B_USDT'&&!b.reduce_only)throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'});return place(b,o)};
 await start(x);v.fill(order(v,92)[0].text);await go(x,T0+40_000);
 const log=[],trades=v.trade.myTrades;v.trade.myTrades=async q=>{log.push('trades '+q.contract);if(q.contract==='B_USDT')throw Object.assign(Error('timeout'),{code:'NETWORK_UNREACHABLE'});return trades(q)};
 const p2=v.trade.placeOrder;v.trade.placeOrder=async(b,o)=>{if(b.reduce_only)log.push('exit');return p2(b,o)};
 await go(x,T0+BAR+1000);assert.equal(log.indexOf('exit')<log.indexOf('trades B_USDT'),true,log.join());assert.equal(log.filter(l=>l==='trades B_USDT').length,1,'one read for all six');
 await go(x,T0+BAR+2000);assert.equal(log.filter(l=>l==='trades B_USDT').length,1,'and a pause after a failure');
 const w=venue(),y=runner(w);await start(y);w.fill(order(w,92)[0].text);await go(y,T0+20_000);y.r.state.lanes[0].retryAt=T0+9e6;
 await y.r.flatten({confirm:'GATE_NET_FLATTEN'});assert.equal(w.pos.get('A_USDT|1'),0);
 const u=venue(),z=runner(u);await start(z);const o=z.r.state.orders.find(o=>o.symbol==='BUSDT');o.st='WAIT';o.later=true;z.r.tickers=async()=>{throw Object.assign(Error('down'),{code:'HTTP_503'})};
 u.hand('A_USDT',1,50);assert.equal(await go(z,T0+20_000),false);assert.equal(z.r.status().orders.list.some(o=>o.symbol==='AUSDT'),false);
});
test('second review M2: orders laid after an update are on record before they are sent, so a crash never sends them twice',async()=>{
 const v=venue(),x=runner(v);let ok=true;x.r.available=()=>ok;const place=v.trade.placeOrder;
 v.trade.placeOrder=async(b,o)=>{const r=await place(b,o);if(v.sent.length>=2)ok=false;return r};
 await start(x);v.trade.placeOrder=place;ok=true;
 const file=path.join(x.dir,'gate-net-live.json');let atSend=null;v.trade.placeOrder=async(b,o)=>{atSend??=fs.readFileSync(file,'utf8');return place(b,o)};
 await go(x,T0+10_000);v.trade.placeOrder=place;assert.equal(x.r.status().orders.open,12);
 fs.writeFileSync(file,atSend);// killed while sending
 const y=runner(v,{dir:x.dir,clock:{now:T0+60_000}});await y.r.tick();await go(y,T0+100_000);
 assert.equal([...v.orders.values()].filter(o=>o.status==='open').length,12);assert.equal(new Set([...v.orders.values()].map(o=>o.text)).size,12);
 // should the venue ever hold the same text twice, the one not on record goes
 const o=order(v,92)[0];v.orders.set('999',{...o,id:'999'});await go(y,T0+140_000);assert.equal(v.orders.get('999').status,'finished');assert.equal(o.status,'open');
});

test('third review: whose part is it — trades since the bar began are replayed, ours and the hand apart',async()=>{
 const A='A_USDT',L=A+'|1',at=(v,t)=>{v.sec=t/1000};
 const down=async(hours,script)=>{const v=venue(),x=runner(v);await start(x);at(v,T0+3_600_000);script(v);const y=runner(v,{dir:x.dir,clock:{now:T0+hours*3_600_000}});for(let i=0;i<40;i++)await go(y,T0+hours*3_600_000+i*3000);return [v.pos.get(L),y.r.status().positions.length]};
 const l4=v=>v.fill(order(v,92)[0].text);
 assert.deepEqual(await down(48,v=>{l4(v);at(v,T0+36e6);v.hand(A,1,-22);at(v,T0+72e6);v.hand(A,1,100)}),[100,0],'back after two days');
 assert.deepEqual(await down(5,v=>{l4(v);v.hand(A,1,-22);v.hand(A,1,100);v.fill(order(v,90)[0].text)}),[100,0],'only the later fill is its own');
 assert.deepEqual(await down(5,v=>{l4(v);v.hand(A,1,100);v.hand(A,1,-110);v.hand(A,1,50)}),[50,0],'twelve of its own were left');
 assert.deepEqual(await down(5,v=>{l4(v);v.hand(A,1,-22);v.hand(A,1,10)}),[10,0],'smaller than its own');
 assert.deepEqual(await down(5,v=>{l4(v);v.hand(A,-1,30);v.hand(A,-1,-30);for(const t of v.tape)delete t.close_size}),[0,0],'no close_size: the exact size decides');
 assert.deepEqual(await down(5,v=>{l4(v);for(let i=0;i<260;i++)v.hand(A,1,1)}),[260,0],'three pages of trades');
 // closed by hand and ten opened again in the last seconds of the bar, server running
 const v=venue(),x=runner(v);await start(x);at(v,T0+20_000);l4(v);await go(x,T0+20_000);for(let t=T0+BAR-30_000;t<T0+BAR-3000;t+=3000)await go(x,t);
 at(v,T0+BAR-2000);v.hand(A,1,-22);v.hand(A,1,10);await go(x,T0+BAR+500);assert.equal(v.pos.get(L),10);
 // the trades cannot be read for a while, the size is exactly its own: closed in the end
 const w=venue(),y=runner(w);await start(y);l4(w);await go(y,T0+20_000);w.trade.myTrades=async()=>{throw Object.assign(Error('down'),{code:'HTTP_503'})};
 const z=runner(w,{dir:y.dir,clock:{now:T0+BAR+600_000}});for(let i=0;i<120;i++)await go(z,T0+BAR+600_000+i*3000);assert.equal(w.pos.get(L),0);
});

test('longOnly option: production default is true, refills all 70 seats with LONG only, preserves legacy armed L+S, and reports fitLong in paper/UI',async()=>{
 // Pure rules: 80 lively coins -> L+S mixes 40 shorts + 30 longs = 70 seats; longOnly refills all 70 seats with LONG only.
 const list=lively(80),picksLS=netPicks(list.coins),picksLO=netPicks(list.coins,{longOnly:true});
 assert.equal([...picksLS.values()].filter(s=>s.includes(-1)).length,35,'L+S takes shorts among top 40');
 assert.equal([...picksLO.values()].filter(s=>s.includes(-1)).length,0,'longOnly never picks shorts');
 assert.equal(picksLO.size,70,'longOnly refills all 70 seats with longs');
 assert.deepEqual(netCapped([{bar:T0,side:-1,price:110,open:100,net:10,harsh:10},{bar:T0,side:1,price:90,open:100,net:5,harsh:5}],{longOnly:true}).map(x=>x.side),[1]);

 // GateNetLive production default (defaultLongOnly omitted -> true)
 const coins=list.coins.map(c=>c.symbol),v=venue(),x=runner(v,{coins,scales:null,pick:null,defaultLongOnly:null});
 assert.equal(x.r.status().longOnly,true);
 await assert.rejects(x.r.arm({scale:1,longOnly:'yes',confirm:'GATE_NET_ARM'}),{code:'NET_LONG_ONLY_INVALID'});
 await x.r.arm({scale:1,confirm:'GATE_NET_ARM'});
 assert.equal(x.r.status().longOnly,true);
 assert.ok(x.said.some(t=>t.includes('롱 전용')));
 x.clock.now=T0+3000;x.r.onRound(list);await x.r.tick();
 assert.equal(v.sent.length,210,'70 LONG seats x 3 levels = 210 orders');
 assert.ok(v.sent.every(o=>o.size>0),'zero SHORT orders in longOnly mode');

 // Legacy armed state saved before longOnly existed stays L+S until disarmed
 const v2=venue(),dir2=tmp(),y=runner(v2,{coins:['AUSDT'],defaultLongOnly:false,dir:dir2});
 await y.r.arm({scale:1,longOnly:false,confirm:'GATE_NET_ARM'});
 const f2=path.join(dir2,'gate-net-live.json'),raw2=JSON.parse(fs.readFileSync(f2,'utf8'));
 delete raw2.longOnly;fs.writeFileSync(f2,JSON.stringify(raw2));
 const y2=runner(v2,{coins:['AUSDT'],defaultLongOnly:null,dir:dir2,clock:y.clock});
 assert.equal(y2.r.status().longOnly,false,'legacy armed file stays L+S');

 // Paper ledger exposes fitLong / fitLongHarsh and UI renders Long-Only direction selector + badge
 const {netLiveHTML,netPaperHTML}=await import('../public/gate_net_ui.js');
 const liveHtmlOff=netLiveHTML({...x.r.status(),armed:false});
 assert.match(liveHtmlOff,/data-net-side/);assert.match(liveHtmlOff,/롱 전용 \(권장\)/);
 assert.match(netLiveHTML(x.r.status()),/롱 전용/);
 const clock={now:T0+2000},p=new GateNetPaper({directory:tmp(),market:paperMarket(clock,true),now:()=>clock.now,sleep:async()=>{}});
 await p.tick();clock.now=T0+BAR+2000;await p.tick();
 const ps=p.status();assert.equal(ps.allLong.trades,3);assert.ok(ps.fitLong&&ps.fitLongHarsh);
 assert.match(netPaperHTML(ps),/롱 전용 · 권장/);
});
