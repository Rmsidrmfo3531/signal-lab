// 상장 뒤 숏 (gate_listing.mjs, gate_listing_paper.mjs, public/gate_listing_ui.js): when it enters and leaves, what a trade is worth, which new
// markets count, and that the ledger comes out the same after a restart or a late look. Nothing here can place an order.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {LISTING_BAR as B,LISTING_HOUR as H,LISTING_DAY as D,LISTING_RULES as R,listingEntryAt,listingAliases,listingFirstPrice,listingNote,listingTrade,listingStats} from '../gate_listing.mjs';
import {GateListingPaper,LISTING_PAPER_FROM} from '../gate_listing_paper.mjs';
import {listingPaperHTML} from '../public/gate_listing_ui.js';
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'listing-paper-')),near=(a,b,e=1e-9)=>assert.ok(Math.abs(a-b)<=e,`${a} != ${b}`),AT=Date.UTC(2027,0,5);
const flat=(from,n,price)=>Array.from({length:n},(_,i)=>{const p=typeof price==='function'?price(i):price,o=Array.isArray(p)?p:[p,p,p,p];return [from+i*B,...o,0,0,0]});

test('entry: the first 4H open a whole day after the first hour of trading is over',()=>{
 assert.equal(listingEntryAt(AT),AT+28*H,'traded from 00:00: known at 01:00, a day later 01:00, the next open is 04:00');
 assert.equal(listingEntryAt(AT+3*H),AT+28*H);assert.equal(listingEntryAt(AT+4*H),AT+32*H);
 assert.deepEqual(listingAliases('PEPE')[0],['PEPE',1]);assert.ok(listingAliases('1000PEPE').some(([n,k])=>n==='PEPE'&&k===1000));assert.ok(listingAliases('1000000MOG').some(([n,k])=>n==='MOG'&&k===1e6));assert.ok(listingAliases('SHIB').some(([n,k])=>n==='1000SHIB'&&k===.001));
 assert.deepEqual(listingFirstPrice([[0,1,1,1,1,5],[3,1,1,1,2,5],[5,1,1,1,0,0],[6,1,1,1,9,5]]),{hour:6,price:9});assert.equal(listingFirstPrice([]),null);
});
test('a trade: seven days, both sides, fees, slippage and funding; still open before that',()=>{
 const rows=flat(AT-B,60,i=>i<=20?100:80),btc=flat(AT-B,60,i=>i<=30?50_000:51_000),fund=[{t:AT,rate:-.01},{t:AT+B,rate:-.001},{t:AT+42*B,rate:.0005},{t:AT+43*B,rate:-.5}],args={rows,btc,funding:fund,btcFunding:[{t:AT+2*B,rate:.0001}],at:AT};
 const x=listingTrade({...args,now:AT+50*B});assert.deepEqual([x.closed,x.reason,x.exitAt,x.out],[true,'TIME',AT+42*B,AT+42*B]);near(x.short,.2);near(x.long,.02);near(x.funding,-.001+.0005-.0001);near(x.cost,.0025*1.8+.002);near(x.net,x.short+x.long+x.funding-x.cost);
 const y=listingTrade({...args,now:AT+10*B+60_000});assert.deepEqual([y.closed,y.out,y.mark],[false,null,100]);near(y.funding,-.0011);
 assert.equal(listingTrade({...args,at:AT-9*B,now:AT}),null);assert.equal(listingTrade({...args,rows:rows.filter(r=>r[0]!==AT+42*B),now:AT+42*B+60_000}).closed,false,'the closing candle has not come yet');
 const gone=listingTrade({...args,rows:rows.filter(r=>r[0]<AT+30*B),now:AT+44*B});assert.deepEqual([gone.reason,gone.exit],['GONE',80.8]);
});
test('a stop: 30 % above the entry, one more for slipping, the open when the coin jumps over it; the bar has to be over',()=>{
 const make=(i,bar)=>flat(AT,50,k=>k===i?bar:k>i?200:100),btc=flat(AT,50,k=>50_000+k),go=(rows,now)=>listingTrade({rows,btc,at:AT,now});
 const a=go(make(5,[100,130,99,120]),AT+20*B);assert.deepEqual([a.reason,a.exit,a.exitAt,a.out],['STOP',131,AT+5*B,AT+6*B]);assert.equal(a.btcMark,50_006);near(a.short,-.31);
 assert.equal(go(make(5,[150,160,140,150]),AT+20*B).exit,150);assert.equal(go(make(0,[100,140,99,120]),AT+20*B).exit,131);assert.equal(go(make(5,[100,129.9,99,120]).slice(0,6),AT+5*B+H).closed,false);
 assert.equal(go(make(5,[100,130,99,120]),AT+5*B+H).closed,false);assert.equal(go(make(5,[100,130,99,120]),AT+6*B).closed,true);
 const s=listingStats([{out:3,net:.1,reason:'TIME'},{out:1,net:.2,reason:'TIME'},{out:2,net:-.3,reason:'STOP'}],{amount:1000,capital:10_000});assert.deepEqual([s.trades,s.wins,s.stops,Math.round(s.netUSD),Math.round(s.maxDrawdownUSD)],[3,2,1,0,300]);assert.equal(listingStats([],{amount:1,capital:1}).winPct,null);
});

test('the careful rule: out at the next 4H open once the short has paid 5 % in funding, unless the stop came first',()=>{
 const rows=flat(AT-7*B,60,i=>[100,100,100,100]).map(r=>[...r.slice(0,7),2e5]),btc=flat(AT-7*B,60,50_000),funding=Array.from({length:40},(_,i)=>({t:AT+i*H,rate:-.005})),args={rows,btc,funding,at:AT,now:AT+50*B};
 const x=listingTrade({...args,maxFundingPaid:.05});assert.deepEqual([x.reason,x.exitAt,x.out],['FUNDING',AT+3*B,AT+3*B]);near(x.funding,-.06,1e-12);assert.equal(listingTrade(args).reason,'TIME');
 assert.equal(listingTrade({...args,funding:funding.map(f=>({...f,rate:.005})),maxFundingPaid:.05}).reason,'TIME','what the short is paid is no reason to leave');assert.equal(listingTrade({...args,maxFundingPaid:.05,now:AT+2*B}).closed,false);
 assert.equal(listingTrade({...args,rows:rows.map(r=>r[0]===AT+2*B?[r[0],100,135,99,100,0,0,0]:r),maxFundingPaid:.05}).reason,'STOP');assert.deepEqual(listingNote(rows,funding,AT),{dayUSD:1_200_000,rate:-.005});assert.equal(listingNote(rows,[],AT).rate,null);
});

/** A world with one clock: markets of the exchanges by the hour they first trade, coins of Gate.io with a price by bar. */
function world({start=AT,coins={},markets={}}){
 const w={now:start,fail:{},reads:0,coins,markets,contracts:()=>new Map(Object.keys(coins).map(s=>[s+'USDT',{symbol:s+'USDT',tradfi:coins[s].tradfi===true}]))};
 const seen=v=>Object.entries(markets[v]??{}).filter(([,m])=>(m.listed??m.t0)<=w.now),filler=(v,make)=>Array.from({length:30},(_,i)=>make('OLD'+i)),iso=t=>new Date(t).toISOString().slice(0,19);
 const hours=m=>Array.from({length:96},(_,i)=>[m.t0+i*H,m.price]).filter(([t])=>t<=w.now),bad=v=>{if(w.fail[v])throw Object.assign(Error('x'),{code:w.fail[v]})};
 const kr=v=>async p=>{bad(v);if(p==='market/all')return [...filler(v,x=>({market:'KRW-'+x})),...seen(v).map(([m])=>({market:m}))];const u=new URL('https://x/'+p),name=u.searchParams.get('market');if(name==='KRW-BTC')return [{trade_price:50_000*1400}];
  const m=markets[v][name],h=hours(m);if(!h.length)return [];const c=t=>({candle_date_time_utc:iso(t),opening_price:m.price,high_price:m.price,low_price:m.price,trade_price:m.price,candle_acc_trade_price:1});
  return p.startsWith('candles/months')?[c(Date.UTC(new Date(m.t0).getUTCFullYear(),new Date(m.t0).getUTCMonth(),1))]:p.startsWith('candles/days')?[c(Math.floor(m.t0/D)*D)]:h.map(([t])=>c(t))};
 const bn=v=>async p=>{bad(v);if(p==='ticker/price')return [...filler(v,x=>({symbol:x+'USDT'})),{symbol:'OLD1BTC'},{symbol:'USDTTRY'},...seen(v).map(([m])=>({symbol:m}))];return hours(markets[v][new URL('https://x/'+p).searchParams.get('symbol')]).map(([t,q])=>[t,q,q,q,q,1,0,1])};
 const cb=async p=>{bad('coinbase');if(p==='products')return [...filler('coinbase',x=>({id:x+'-USD',base_currency:x,quote_currency:'USD'})),{id:'OLD1-EUR',quote_currency:'EUR'},...seen('coinbase').map(([m])=>({id:m,base_currency:m.split('-')[0],quote_currency:'USD'}))];const m=markets.coinbase[p.split('/')[1]],u=new URL('https://x/'+p).searchParams,a=Date.parse(u.get('start')),b=Date.parse(u.get('end'));return u.get('granularity')==='86400'?(m.t0<=w.now&&m.t0>=a&&m.t0<=b?[[Math.floor(m.t0/D)*D/1000,1,1,1,1,1]]:[]):hours(m).map(([t,q])=>[t/1000,q,q,q,q,1])};
 w.get={upbit:kr('upbit'),bithumb:kr('bithumb'),spot:bn('binance-spot'),futures:bn('binance-futures'),coinbase:cb};
 w.market={contracts:async()=>{bad('gate');return w.contracts()},klines:async(s,i,n)=>{assert.equal(i,'4h');w.reads++;const c=coins[s.replace('USDT','')]??{price:50_000},last=Math.floor(w.now/B)*B,out=[];for(let t=last-(n-1)*B;t<=last;t+=B)if(t>=(c.from??0)){const p=typeof c.price==='function'?c.price(t):c.price;out.push([t,p,p,p,p,0,0,c.usd??1e6])}return out},funding:async()=>[],bid:async s=>coins[s.replace('USDT','')].bid??null,place:async()=>{throw Error('no order')}};
 w.said=[];w.paper=dir=>new GateListingPaper({directory:dir,market:w.market,get:w.get,now:()=>w.now,notify:t=>w.said.push(t)});
 w.run=async(p,until,step=30*60_000)=>{for(;w.now<until;w.now+=step)await p.tick();await p.tick()};return w;
}
const T0=AT+13*H,E0=listingEntryAt(T0);
test('the ledger: finds a new market within the hour, waits for its first trade, sells a day later, closes after seven days',async()=>{
 const w=world({coins:{NEW:{price:t=>t<E0?10:t<E0+20*B?9:8,bid:8.95},BTC:{price:50_000}},markets:{upbit:{'KRW-NEW':{t0:T0,listed:AT+9*H,price:14_000}}}}),dir=tmp(),p=w.paper(dir);
 assert.equal(p.market.place,undefined,'nothing but public reads is kept');await w.run(p,AT+10*H);assert.equal(p.state.events.length,0);assert.equal(p.state.pending.length,1,'in the list, no trade yet');
 await w.run(p,T0+2*H);assert.equal(p.state.pending.length,0);let s=p.status();assert.deepEqual(s.waiting.map(e=>[e.base,e.t0,e.entryAt]),[['NEW',T0,E0]]);assert.match(listingPaperHTML(s),/진입 예정[\s\S]*NEW[\s\S]*업비트 원화/);
 await w.run(p,E0);assert.equal(p.status().open.length,0);w.now=E0+65_000;await p.tick();w.now=E0+30*60_000;await w.run(p,E0+2*H);s=p.status();assert.deepEqual([s.open.length,s.open[0].symbol,s.open[0].trade.entry,s.open[0].late,s.open[0].counted],[1,'NEWUSDT',9,false,true]);assert.equal(s.open[0].note.dayUSD,6e6);assert.equal(s.open[0].note.bid.price,8.95);assert.equal(s.open[0].note.bid.at,E0+65_000);
 // Stopped for two days: the result is the same as without it.
 const again=w.paper(dir);w.now=E0+2*D;await again.tick();await w.run(again,E0+43*B);s=again.status();assert.deepEqual([s.open.length,s.closed.length,s.closed[0].trade.reason,s.stats.trades,s.sinceStart.trades],[0,1,'TIME',1,1]);near(s.closed[0].trade.short,1-8/9);near(s.closed[0].netUSD,s.closed[0].trade.net*s.capitalUSD*.1);
 assert.match(listingPaperHTML(s),/7일 뒤 정리/);assert.match(listingPaperHTML(s),/승률 100%/);assert.doesNotMatch(listingPaperHTML(s),/data-|<button/,'nothing to press');
});
test('which ones count: another coin of the same name, one that Gate.io has not or only just has, one it already holds, and packs of a thousand',async()=>{
 const mk=(price,t0=T0)=>({t0,price}),w=world({coins:{SAME:{price:2},YOUNG:{price:2,from:T0-6*D},PEPE:{price:.00001},TWICE:{price:3},STOCK:{price:5,tradfi:true},USDE:{price:1},BTC:{price:50_000}},
  markets:{'binance-spot':{SAMEUSDT:mk(3),YOUNGUSDT:mk(2),NOWHEREUSDT:mk(1),STOCKUSDT:mk(5),USDEUSDT:mk(1),TWICEBTC:mk(3/50_000)},'binance-futures':{'1000PEPEUSDT':mk(.0101)},bithumb:{'KRW-TWICE':mk(3*1400,T0+6*H)},coinbase:{'TWICE-USD':mk(3,T0+20*D)}}}),p=w.paper(tmp());
 await w.run(p,E0+3*B);const by=Object.fromEntries(p.state.events.map(e=>[e.venue+':'+e.market,[e.status,e.reason??e.symbol]]));
 assert.deepEqual(by,{'binance-spot:SAMEUSDT':['SKIP','OTHER_COIN'],'binance-spot:YOUNGUSDT':['SKIP','TOO_YOUNG'],'binance-spot:NOWHEREUSDT':['SKIP','NOT_ON_GATE'],'binance-spot:STOCKUSDT':['SKIP','NOT_ON_GATE'],'binance-spot:USDEUSDT':['SKIP','EXCLUDED'],'binance-spot:TWICEBTC':['OPEN','TWICEUSDT'],'binance-futures:1000PEPEUSDT':['OPEN','PEPEUSDT'],'bithumb:KRW-TWICE':['SKIP','SAME_COIN']});
 await w.run(p,listingEntryAt(T0+20*D)+H,4*H);assert.equal(p.state.events.find(e=>e.venue==='coinbase').status,'OPEN','free again after the first one closed');assert.match(listingPaperHTML(p.status()),/이름만 같은 다른 코인 1건/);
});
test('a coin with little turnover is followed and not counted; an earlier contract of the same name is another coin; what pays too much leaves early',async()=>{
 const mk=price=>({t0:T0,price}),w=world({coins:{THIN:{price:2,usd:1e5},AGAIN:{price:t=>t<T0-5*D?90:2},DEAR:{price:3},BTC:{price:50_000}},markets:{coinbase:{'THIN-USD':mk(2),'AGAIN-USD':mk(2),'DEAR-USD':mk(3)}}});
 w.market.funding=async s=>s==='DEARUSDT'?Array.from({length:60},(_,i)=>({t:E0+(i+1)*H,rate:-.01})):[];const p=w.paper(tmp());await w.run(p,E0+4*B);let s=p.status();
 assert.deepEqual(s.skipped.map(e=>[e.base,e.reason]),[['AGAIN','TOO_YOUNG']]);assert.deepEqual(s.open.map(e=>[e.base,e.counted]),[['THIN',false]]);assert.deepEqual(s.closed.map(e=>[e.base,e.trade.reason,e.plain.reason]),[['DEAR','FUNDING',null]]);assert.deepEqual([s.stats.trades,s.all.trades,s.openUSD],[1,0,0]);
 const html=listingPaperHTML(s);assert.match(html,/거래대금 적음/);assert.match(html,/펀딩을 5% 내서 정리/);await w.run(p,E0+43*B,4*H);s=p.status();assert.deepEqual([s.stats.trades,s.all.trades,s.closed.length],[1,2,2]);
});
test('ten at a time, a venue that fails does not hold up the others, and one that fails is asked again',async()=>{
 const names=Array.from({length:12},(_,i)=>'C'+String.fromCharCode(65+i)),w=world({coins:{BTC:{price:50_000},...Object.fromEntries(names.map(n=>[n,{price:1}]))},markets:{coinbase:Object.fromEntries(names.map((n,i)=>[n+'-USD',{t0:T0+i*60_000*0,price:1}])),upbit:{'KRW-CA':{t0:T0+9*D,price:1400}}}}),p=w.paper(tmp());
 await p.tick();w.fail={upbit:'HTTP_502',gate:'HTTP_502'};await w.run(p,E0+H);assert.equal(p.state.errors.upbit,'HTTP_502');assert.equal(p.state.error,'HTTP_502');assert.equal(p.status().open.length,0);assert.match(listingPaperHTML(p.status()),/업비트 목록을 읽지 못해/);
 w.fail={};await w.run(p,E0+3*H);const s=p.status();assert.equal(s.open.length,R.slots);assert.deepEqual(s.skipped.map(e=>e.reason),['SLOTS_FULL','SLOTS_FULL']);assert.deepEqual(s.errors,{});assert.equal(s.open.every(e=>e.entryAt===E0),true);
});
test('two ledgers, each with its own ten places: a coin that is only followed takes none from those that are counted, and the other way round',async()=>{
 // audit 2026-12-25: on the server four of the five places in use belonged to coins that are not counted
 const mk=(names,t0)=>Object.fromEntries(names.map(n=>[n+'-USD',{t0,price:1}])),abc=(x,n)=>Array.from({length:n},(_,i)=>x+String.fromCharCode(65+i));
 for(const [first,usd,then,usd2] of [[abc('T',10),1e5,abc('B',11),1e6],[abc('B',10),1e6,abc('T',2),1e5]]){
  const w=world({coins:{BTC:{price:50_000},...Object.fromEntries(first.map(n=>[n,{price:1,usd}])),...Object.fromEntries(then.map(n=>[n,{price:1,usd:usd2}]))},markets:{coinbase:{...mk(first,T0),...mk(then,T0+D)}}}),p=w.paper(tmp());
  await w.run(p,E0+2*D,2*H);const s=p.status(),counted=s.open.filter(e=>e.counted).length;assert.equal(counted,10,'ten that count');
  // The plain ledger of the study holds ten as well, never more: what it had no place for is not in its sum.
  assert.equal(p.state.events.filter(e=>e.trade&&e.only!=='careful').length,10);assert.deepEqual(s.skipped.map(e=>e.reason),usd<usd2?['SLOTS_FULL']:['SLOTS_FULL','SLOTS_FULL']);
  await w.run(p,E0+9*D,6*H);const z=p.status();assert.equal(z.stats.trades,10);assert.equal(z.all.trades,10);
 }
 // The same coin again while only the plain ledger holds it: with more turnover by now it counts.
 const w=world({coins:{ONE:{price:1,usd:1e5},BTC:{price:50_000}},markets:{coinbase:{'ONE-USD':{t0:T0,price:1}},upbit:{'KRW-ONE':{t0:T0+2*D,price:1400}}}}),p=w.paper(tmp());
 await w.run(p,E0+H);assert.deepEqual(p.status().open.map(e=>[e.venue,e.counted]),[['coinbase',false]]);w.coins.ONE.usd=1e6;await w.run(p,E0+2*D+H,H);
 assert.deepEqual(p.status().open.map(e=>[e.venue,e.counted]),[['upbit',true],['coinbase',false]]);assert.deepEqual(p.status().skipped,[]);await w.run(p,E0+10*D,6*H);assert.deepEqual([p.status().stats.trades,p.status().all.trades],[1,1]);
 // Both hold it already: passed over, as before.
 const v=world({coins:{TWO:{price:1},BTC:{price:50_000}},markets:{coinbase:{'TWO-USD':{t0:T0,price:1}},upbit:{'KRW-TWO':{t0:T0+2*D,price:1400}}}}),q=v.paper(tmp());await v.run(q,E0+2*D+H,H);assert.deepEqual(q.status().skipped.map(e=>e.reason),['SAME_COIN']);
});
test('no price of the first hours: an empty answer is asked for again until the first bar is over, then it is passed over',async()=>{
 for(const back of [true,false]){
  const w=world({coins:{NEW:{price:10},BTC:{price:50_000}},markets:{upbit:{'KRW-NEW':{t0:T0,price:14_000}}}}),p=w.paper(tmp()),up=w.get.upbit;let empty=false;w.get.upbit=async q=>empty&&q.includes('KRW-NEW')?[]:up(q);
  await w.run(p,E0);empty=true;await w.run(p,E0+90*60_000);assert.deepEqual(p.state.events.map(e=>[e.status,e.fault]),[['WAIT','NO_PRICE']]);assert.equal(p.status().waiting.length,1);
  if(back)empty=false;await w.run(p,E0+B+H);const e=p.state.events[0];assert.deepEqual([e.status,e.reason,e.fault],back?['OPEN',undefined,undefined]:['SKIP','NO_PRICE','NO_PRICE']);if(back)assert.equal(e.trade.at??e.entryAt,E0);
 }
});
test('the judgement is said until it has gone out, and only then no more',async()=>{
 const dir=tmp(),w=world({coins:{BTC:{price:50_000}}}),p=w.paper(dir),t=i=>({id:'x'+i,venue:'upbit',market:'KRW-X'+i,base:'X'+i,quote:'KRW',t0:AT-60*D,entryAt:AT-50*D+i*B,status:'CLOSED',symbol:'X'+i+'USDT',note:{dayUSD:2e6},trade:{net:.02,closed:true,out:AT-40*D+i*B,reason:'TIME',entry:1,exit:1,mark:1},careful:{net:.02,closed:true,out:AT-40*D+i*B,reason:'TIME',entry:1,exit:1,mark:1}});
 p.state.events=Array.from({length:40},(_,i)=>t(i));let out=false,n=0;p.notify=async()=>{n++;if(n===2)throw Error('down');return out};
 for(let i=0;i<3;i++){await p.tick();w.now+=H}assert.equal(n,3);assert.equal(p.state.review.toldAt,undefined);const at=p.state.reviewedAt;
 // Judged once: what comes later does not change it.
 p.state.events.push({...t(41),careful:{...t(41).careful,net:-9}});out=true;await p.tick();await new Promise(r=>setImmediate(r));assert.equal(n,4);assert.ok(p.state.review.toldAt>0);assert.equal(p.state.review.good,true);assert.equal(p.state.reviewedAt,at);
 for(let i=0;i<3;i++){w.now+=H;await p.tick()}assert.equal(n,4);const q=w.paper(dir);w.now+=H;await q.tick();assert.equal(w.said.length,0,'also after a restart');
 // Three days without getting through: given up, the page has it.
 const late=w.paper(null);late.state.events=Array.from({length:40},(_,i)=>t(i));let m=0;late.notify=async()=>{m++;return false};await late.tick();w.now+=4*D;await late.tick();assert.equal(m,1);
});
test('whatever breaks inside, a look never throws: the server goes on (audit 2026-12-25)',async()=>{
 const w=world({coins:{BTC:{price:50_000}}}),p=w.paper(null);p.state.events=null;assert.equal(await p.tick(),false);assert.equal(p.running,null);p.state.events=[];w.now+=H;assert.equal(await p.tick(),true,'and it goes on afterwards');
 const q=w.paper(null);q.state.pending=[{venue:'nowhere',market:'X',since:w.now},{venue:'upbit',market:'KRW-Q',since:w.now}];q.notify=()=>{throw Error('x')};q.onChange=()=>{throw Error('x')};w.fail={upbit:'HTTP_502',gate:'HTTP_502'};
 for(let i=0;i<5;i++){w.now+=H;assert.equal(await q.tick(),true)}
});
test('judged once at forty trades, by what was written down beforehand',async()=>{
 const t=(i,net)=>({id:'x'+i,venue:'upbit',market:'KRW-X'+i,base:'X'+i,quote:'KRW',t0:AT-60*D,entryAt:AT-50*D+i*B,status:'CLOSED',symbol:'X'+i+'USDT',note:{dayUSD:2e6},trade:{net,closed:true,out:AT-40*D+i*B,reason:'TIME',entry:1,exit:1,mark:1},careful:{net,closed:true,out:AT-40*D+i*B,reason:'TIME',entry:1,exit:1,mark:1}});
 for(const [net,want] of [[.02,/충족\. 실계좌에 작은 크기로/],[.005,/미달\. 실계좌에는 넣지 않는/]]){
  const dir=tmp(),w=world({coins:{BTC:{price:50_000}}}),p=w.paper(dir);p.state.events=Array.from({length:39},(_,i)=>t(i,net));await p.tick();assert.equal(w.said.length,0);assert.match(listingPaperHTML(p.status()),/40건이 쌓이면 판단합니다\. 지금 39건/);
  p.state.events.push(t(39,net));w.now+=H;await p.tick();assert.equal(w.said.length,1);assert.match(w.said[0],want);assert.match(w.said[0],/실제 주문 아님/);const q=w.paper(dir);w.now+=H;await q.tick();assert.equal(w.said.length,1,'once, also after a restart');assert.match(listingPaperHTML(q.status()),net>.01?/기준 충족/:/기준 미달/);
 }
});
test('from the study: its markets are known, its events since 12-01 are worked out at once and marked, older ones are left alone',async()=>{
 const dir=tmp(),f=LISTING_PAPER_FROM,line=(market,t0,extra={})=>({market,base:market.split('-')[1],quote:'KRW',t0:t0/1000,hours:[],...extra});fs.mkdirSync(path.join(dir,'listing-study'));
 fs.writeFileSync(path.join(dir,'listing-study','upbit.jsonl'),[{venue:'upbit'},line('KRW-OLD0',f-900*D,{old:true}),line('KRW-PAST',f-3*D),line('KRW-SEED',f+D)].map(x=>JSON.stringify(x)).join('\n')+'\n');
 const w=world({start:f+20*D,coins:{SEED:{price:t=>t<f+5*D?10:7},GAP:{price:4},BTC:{price:50_000}},markets:{upbit:{'KRW-SEED':{t0:f+D,price:14_000},'KRW-PAST':{t0:f-3*D,price:1},'KRW-GAP':{t0:f+15*D,price:5600}}}}),p=w.paper(dir);await p.tick();
 const e=p.state.events;assert.deepEqual(e.filter(x=>x.base==='SEED').map(x=>[x.seed,x.status,x.trade.reason]),[[true,'CLOSED','TIME']]);assert.equal(e.some(x=>x.base==='PAST'),false);
 // Listed between the study and the first look: found, but too late to have been traded in time, so it is counted on its own.
 assert.deepEqual(e.filter(x=>x.base==='GAP').map(x=>[x.seed,x.late,x.status]),[[undefined,true,'OPEN']]);const s=p.status();assert.equal(s.stats.trades,1);assert.equal(s.all.trades,1);assert.equal(s.sinceStart.trades,0);assert.match(listingPaperHTML(s),/늦게 발견/);near(s.stats.netUSD,e.find(x=>x.base==='SEED').trade.net*675.134,1e-6);
 assert.match(listingPaperHTML(null),/준비되지 않았습니다/);assert.throws(()=>new GateListingPaper({market:{}}),/LISTING_MARKET_REQUIRED/);
});
