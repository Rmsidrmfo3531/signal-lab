// Gate 수동 체결 알림 (gate_manual_fills.mjs, Sung 2026-12-25 17:57): one Telegram message per order filled by hand, never one for a
// strategy's order, none lost or repeated over a restart, and nothing that could touch an order.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {GateManualFills,GATE_EXACT_SIZES,GATE_MANUAL_FILLS_FILE,fillOwner,gateManualFillsEnabled,manualFillText} from '../gate_manual_fills.mjs';
import {gateClientText} from '../gateio_scalp_adapter.mjs';
import {scalpClientId} from '../scalp_executor.mjs';
import {makerChildIds} from '../maker_order.mjs';

const T0=Date.parse('2026-12-25T09:00:00Z'),MULT={BTCUSDT:.0001,NVDAUSDT:.01,AAVEUSDT:.1};
const err=code=>Object.assign(Error(code),{code});
/** A Gate.io account in hedge mode: positions merge by coin and side, trades come newest first, 100 a page. */
function venue(){
 const v={t:T0,trades:[],orders:new Map(),over:[],pos:new Map(),sent:[],asked:[],held:[],stops:[],counted:[],n:1,down:new Set(),take:true,lag:0};
 const contract=s=>s.replace(/USDT$/,'_USDT');
 v.fill=(symbol,direction,contracts,price,{open=true,text='app',id=String(1000+v.n++),order={},pieces=1,at=v.t}={})=>{
  const buy=(direction==='LONG')===open,k=symbol+'|'+direction,p=v.pos.get(k)??{symbol,direction,n:0,cost:0},one=contracts/pieces;
  for(let i=0;i<pieces;i++)v.trades.unshift({id:v.n++,create_time:at/1000,contract:contract(symbol),order_id:id,size:buy?one:-one,close_size:open?0:buy?one:-one,price:String(price),text,fee:String(one*MULT[symbol]*price*.0005),role:'taker'});
  if(open){p.cost+=contracts*price;p.n+=contracts}else{p.cost-=p.cost/p.n*contracts;p.n-=contracts}
  if(p.n>1e-9)v.pos.set(k,p);else v.pos.delete(k);
  v.orders.set(id,{id,status:'finished',size:buy?contracts:-contracts,left:0,price:'0',tif:'ioc',...order});
  return id;
 };
 v.rows=()=>[...v.pos.values()].map(p=>({contract:contract(p.symbol),mode:p.direction==='LONG'?'dual_long':'dual_short',size:String(p.direction==='LONG'?p.n:-p.n),entry_price:String(p.cost/p.n),initial_margin:String(p.cost*MULT[p.symbol]/10)}));
 const api=(name,f)=>async(...a)=>{v.asked.push(name);if(v.down.has(name))throw err('NETWORK_UNREACHABLE');return f(...a)};
 v.make=(more={})=>new GateManualFills({now:()=>v.t,lookupMs:200,
  trades:api('trades',async q=>{const at=Number(q.offset)||0;if(at&&v.down.has('page2'))throw err('HTTP_502');return v.trades.slice(at,at+Number(q.limit))}),
  order:api('order',async id=>{if(!v.orders.has(id))throw err('HTTP_404');return v.orders.get(id)}),
  triggers:api('triggers',async c=>v.over.filter(t=>t.initial.contract===c)),
  positions:api('positions',async()=>v.shown??v.rows()),multiplier:async s=>MULT[s],
  auto:()=>({held:v.held,triggers:v.stops,orders:v.counted}),send:async text=>{if(v.take===true)v.sent.push(text);return v.take},...more});
 return v;
}
/** Seconds of rounds, one every 2 s. */
async function run(v,x,seconds=2){for(let i=0;i<seconds;i+=2){v.t+=2000;await x.tick()}}
const dir=()=>fs.mkdtempSync(path.join(os.tmpdir(),'manual-fills-'));

test('whose order it is, by its text',()=>{
 for(const t of ['web','app','t-gmmjl2k3xq9ab2','t-mybot-1'])assert.equal(fillOwner(t),'manual',t);
 const id=scalpClientId('BTCUSDT',T0),kids=makerChildIds(id+'L2n1');
 for(const t of ['t-cwk_e12-abc','t-cnet_9x-1',...[id,id+'x',id+'ws2',id+'L4n2',kids.limit,kids.market,'a3f'.repeat(11)].map(gateClientText)])assert.equal(fillOwner(t),'auto',t);
 for(const t of ['liquidation','liq-123','hedge-liq-9','pm_liquidate','auto_deleveraging','insurance'])assert.equal(fillOwner(t),'venue',t);
 for(const t of ['api','ao-551','','-',null])assert.equal(fillOwner(t),'unknown',String(t));
 assert.equal(gateManualFillsEnabled({}),true);assert.equal(gateManualFillsEnabled({GATE_MANUAL_FILL_ALERTS:'off'}),false);
});

test('entry, add, part close and whole close, one message each; what was there before the first start is not told',async()=>{
 const v=venue();v.fill('NVDAUSDT','SHORT',500,150,{at:T0-60_000});v.fill('NVDAUSDT','SHORT',500,150,{open:false,at:T0-50_000});
 const x=v.make();await run(v,x,4);assert.deepEqual(v.sent,[]);
 v.fill('NVDAUSDT','SHORT',1000,140);await run(v,x);
 assert.deepEqual(v.sent,['🟢 [수동] NVDAUSDT 숏 진입 체결\n체결가 $140 · 10 NVDA (약 $1,400)']);
 await run(v,x,10);v.fill('NVDAUSDT','SHORT',1000,144);await run(v,x);
 assert.equal(v.sent[1],'➕ [수동] NVDAUSDT 숏 추매 체결\n체결가 $144 · 10 NVDA (약 $1,440)\n평단 $140 → $142 · 보유 20 NVDA (약 $2,840)');
 await run(v,x,10);v.fill('NVDAUSDT','SHORT',500,138,{open:false});await run(v,x);
 // (142 - 138) x 5 - 0.345 of fee; 5 of 20 at a tenth of the size as margin.
 assert.equal(v.sent[2],'✅ [수동] NVDAUSDT 숏 일부 청산 (25%) 체결\n손익 +$19.66 (+27.7%) · 청산 수수료 포함\n체결가 $138 · 5 NVDA (약 $690)\n남은 수량 15 NVDA (약 $2,130) · 평단 $142');
 await run(v,x,10);v.fill('NVDAUSDT','SHORT',1500,143,{open:false});await run(v,x);
 assert.equal(v.sent[3],'🔻 [수동] NVDAUSDT 숏 전체 청산 체결\n손익 −$16.07 (−7.5%) · 청산 수수료 포함\n체결가 $143 · 15 NVDA (약 $2,145)');
 await run(v,x,200);assert.equal(v.sent.length,4);
 const s=x.status();assert.equal(s.sent,4);assert.ok(s.lagMs.max<=2000,'told at the next round');assert.equal(s.waiting+s.outbox,0);
});

test('an entry and its whole close between two rounds still come out as both, with the result',async()=>{
 const v=venue(),x=v.make();await run(v,x,4);
 v.t+=100;v.fill('AAVEUSDT','LONG',10,300);v.t+=300;v.fill('AAVEUSDT','LONG',10,303,{open:false});await run(v,x);
 assert.equal(v.sent.length,1);const [a,b]=v.sent[0].split('\n\n');
 assert.match(a,/^🟢 \[수동\] AAVEUSDT 롱 진입 체결/);assert.match(b,/^✅ \[수동\] AAVEUSDT 롱 전체 청산 체결\n손익 \+\$2\.85/);
});

test('the strategies are never told as 수동: their orders by text, their stops by number, whatever text the venue gives those',async()=>{
 const v=venue();v.held=[{symbol:'AAVEUSDT',direction:'SHORT',size:10,avg:300,label:'처진 알트 숏',stops:true}];v.stops=['77'];
 v.fill('AAVEUSDT','SHORT',100,300,{text:'t-cwk_e1-a',at:T0-9e5});
 const x=v.make();await run(v,x,4);
 v.fill('BTCUSDT','LONG',300,90000,{text:'t-cwk_a2-b'});v.fill('NVDAUSDT','LONG',10,140,{text:'t-cnet_aa-1'});v.fill('NVDAUSDT','LONG',10,140,{text:gateClientText(scalpClientId('NVDAUSDT',T0))});
 await run(v,x);assert.deepEqual(v.sent,[]);
 for(const text of ['ao-77','api','']){
  const y=venue();y.held=v.held;y.stops=['77'];y.fill('AAVEUSDT','SHORT',100,300,{text:'t-cwk_e1-a',at:T0-9e5});const z=y.make();await run(y,z,4);
  const id=y.fill('AAVEUSDT','SHORT',100,360,{open:false,text});
  // The strategy may have let go of the stop by the time it is looked at.
  y.stops=[];y.held=[];y.over.push({id:77,trade_id:id,status:'finished',finish_as:'succeeded',trigger:{rule:1,price:'360'},initial:{contract:'AAVE_USDT',text:'api'}});
  await run(y,z,60);assert.deepEqual(y.sent,[],text);
 }
 // Counted by the strategy, with no price order to be found; and one nobody can place: silence, not 수동.
 const id=v.fill('AAVEUSDT','SHORT',40,360,{open:false,text:'api'});v.counted=[id];await run(v,x,4);
 v.fill('AAVEUSDT','SHORT',60,360,{open:false,text:'api'});await run(v,x,50);
 assert.deepEqual(v.sent,[]);assert.equal(x.status().unsure,1);
});

test('a take profit or stop set by hand is told as that, on a coin of its own and next to a strategy',async()=>{
 const v=venue(),x=v.make();v.fill('NVDAUSDT','LONG',200,140,{at:T0-1e6});await run(v,x,4);
 const go=(symbol,direction,n,price,rule,from,text)=>{const id=v.fill(symbol,direction,n,price,{open:false,text});v.over.push({id:v.n++,trade_id:id,trigger:{rule},initial:{contract:symbol.replace('USDT','_USDT'),text:from}})};
 go('NVDAUSDT','LONG',100,150,1,'app','ao-5');await run(v,x);assert.match(v.sent.at(-1),/^✅ \[수동\] NVDAUSDT 롱 일부 청산 \(50%\) 체결 · 익절 주문\n/);
 go('NVDAUSDT','LONG',100,130,2,'web','api');await run(v,x);assert.match(v.sent.at(-1),/^🔻 \[수동\] NVDAUSDT 롱 전체 청산 체결 · 손절 주문\n/);
 // A short by hand on top of a strategy's in the same coin, which has a stop of its own there.
 v.held=[{symbol:'AAVEUSDT',direction:'SHORT',size:10,avg:300,label:'처진 알트 숏',stops:true}];v.stops=['77'];
 v.fill('AAVEUSDT','SHORT',100,300,{text:'t-cwk_e1-a'});await run(v,x,4);v.fill('AAVEUSDT','SHORT',50,330);await run(v,x,4);
 assert.match(v.sent.at(-1),/^🟢 \[수동\] AAVEUSDT 숏 진입 체결\n체결가 \$330 · 5 AAVE \(약 \$1,650\)\n자동 매매\(처진 알트 숏\) 몫 10 AAVE는 뺀 수량입니다$/);
 go('AAVEUSDT','SHORT',50,310,2,'app','ao-9');await run(v,x);
 assert.match(v.sent.at(-1),/^✅ \[수동\] AAVEUSDT 숏 전체 청산 체결 · 익절 주문\n손익 \+\$99\.23/);assert.match(v.sent.at(-1),/몫 10 AAVE는 뺀 수량입니다$/);
});

test('BTC by hand on top of the BTC long of 처진 알트 숏: only the user\'s own is counted, and a close that takes the strategy\'s part says so',async()=>{
 const v=venue();v.held=[{symbol:'BTCUSDT',direction:'LONG',size:.0637,avg:87000,label:'처진 알트 숏',stops:false}];
 v.fill('BTCUSDT','LONG',637,87000,{text:'t-cwk_a1-a',at:T0-1e6});const x=v.make();await run(v,x,4);
 v.fill('BTCUSDT','LONG',200,88000);await run(v,x);
 assert.equal(v.sent.at(-1),'🟢 [수동] BTCUSDT 롱 진입 체결\n체결가 $88,000 · 0.02 BTC (약 $1,760)\n자동 매매(처진 알트 숏) 몫 0.0637 BTC는 뺀 수량입니다');
 await run(v,x,6);v.fill('BTCUSDT','LONG',200,86000);await run(v,x);
 assert.match(v.sent.at(-1),/^➕ \[수동\] BTCUSDT 롱 추매 체결\n.*\n평단 \$88,000 → \$87,000 · 보유 0\.04 BTC \(약 \$3,480\)\n자동/);
 await run(v,x,6);v.fill('BTCUSDT','LONG',100,89000,{open:false});await run(v,x);
 assert.match(v.sent.at(-1),/^✅ \[수동\] BTCUSDT 롱 일부 청산 \(25%\) 체결\n손익 \+\$19\.5/);assert.match(v.sent.at(-1),/남은 수량 0\.03 BTC/);
 // The whole position closed in the app: 0.03 of the user's and 0.0637 of the strategy's.
 await run(v,x,6);v.fill('BTCUSDT','LONG',937,89000,{open:false,text:'api'});await run(v,x);
 assert.match(v.sent.at(-1),/^✅ \[수동\] BTCUSDT 롱 전체 청산 체결\n/);assert.match(v.sent.at(-1),/⚠️ 자동 매매\(처진 알트 숏\) 몫 0\.0637 BTC도 함께 청산되었습니다$/);
 // A strategy's own position closed by hand.
 v.held=[{symbol:'AAVEUSDT',direction:'SHORT',size:10,avg:300,label:'처진 알트 숏',stops:true}];v.fill('AAVEUSDT','SHORT',100,300,{text:'t-cwk_e1-a'});await run(v,x,6);
 v.fill('AAVEUSDT','SHORT',100,290,{open:false,text:'app'});await run(v,x);
 assert.match(v.sent.at(-1),/^✅ \[수동\] AAVEUSDT 숏 전체 청산 체결\n손익 \+\$98\.55[^]*⚠️ 자동 매매\(처진 알트 숏\) 포지션을 직접 청산하신 체결입니다$/);
});

test('an order matched in many pieces is one message; one that keeps resting is told after 10 s, and its rest once it is over',async()=>{
 const v=venue(),x=v.make();await run(v,x,4);
 v.fill('NVDAUSDT','LONG',1000,140,{pieces:40});await run(v,x);assert.equal(v.sent.length,1);assert.match(v.sent[0],/10 NVDA/);
 const id='9001',limit={status:'open',size:1000,left:600,price:'290',tif:'gtc'};
 v.fill('AAVEUSDT','LONG',300,290,{id,order:{...limit,left:700}});await run(v,x);v.fill('AAVEUSDT','LONG',100,290,{id,order:limit});await run(v,x,6);assert.equal(v.sent.length,1);
 await run(v,x,4);assert.equal(v.sent.length,2);assert.equal(v.sent[1],'🟢 [수동] AAVEUSDT 롱 진입 체결 · 지정가\n체결가 $290 · 40 AAVE (약 $11,600)\n주문의 40%가 체결되었고 나머지는 대기 중입니다');
 v.fill('AAVEUSDT','LONG',100,290,{id,order:{...limit,left:500}});await run(v,x,30);assert.equal(v.sent.length,2,'once a minute at most while it rests');
 v.fill('AAVEUSDT','LONG',500,290,{id,order:{...limit,status:'finished',left:0}});await run(v,x);
 assert.equal(v.sent[2],'🟢 [수동] AAVEUSDT 롱 진입 체결 · 지정가\n체결가 $290 · 60 AAVE (약 $17,400)\n먼저 알려 드린 주문의 나머지 체결입니다');
 // Several orders of one kind that fill together are one block; the order is over but a trade of it is not in the list yet: waited for.
 v.fill('NVDAUSDT','LONG',100,139);v.fill('NVDAUSDT','LONG',100,137);await run(v,x);assert.match(v.sent[3],/^➕ \[수동\] NVDAUSDT 롱 추매 체결 · 주문 2건\n체결가 \$138 · 2 NVDA/);
 v.fill('NVDAUSDT','SHORT',50,137,{id:'9002',order:{size:-100}});await run(v,x,4);assert.equal(v.sent.length,4);
 v.fill('NVDAUSDT','SHORT',50,137,{id:'9002',order:{size:-100}});await run(v,x);assert.match(v.sent[4],/숏 진입 체결\n체결가 \$137 · 1 NVDA/);
});

test('a restart neither repeats nor loses a fill, and a close during it still has its result',async()=>{
 const directory=dir(),v=venue();let x=v.make({directory});await run(v,x,4);
 v.fill('NVDAUSDT','SHORT',1000,140);await run(v,x,6);assert.equal(v.sent.length,1);
 // Down for four minutes: closed meanwhile.
 v.t+=60_000;v.fill('NVDAUSDT','SHORT',1000,135,{open:false});v.t+=180_000;
 x=v.make({directory});await run(v,x);
 assert.equal(v.sent.length,2);assert.match(v.sent[1],/^✅ \[수동\] NVDAUSDT 숏 전체 청산 체결\n손익 \+\$49\.33[^]*체결 시각 12-25 18:01:1\d \(늦게 확인한 체결\)$/);
 x=v.make({directory});await run(v,x,300);assert.equal(v.sent.length,2);
 // Stopped between writing the message and sending it.
 v.fill('NVDAUSDT','LONG',100,135);v.take=false;await run(v,x);x=v.make({directory});v.take=true;await run(v,x,20);assert.equal(v.sent.length,3);
 // A file that cannot be read: starts from now, the file is left alone.
 fs.writeFileSync(path.join(directory,GATE_MANUAL_FILLS_FILE),'{');for(const f of fs.readdirSync(directory))if(f!==GATE_MANUAL_FILLS_FILE)fs.rmSync(path.join(directory,f),{recursive:true});
 x=v.make({directory});await run(v,x,4);assert.equal(v.sent.length,3);assert.equal(fs.readFileSync(path.join(directory,GATE_MANUAL_FILLS_FILE),'utf8'),'{');
 fs.rmSync(directory,{recursive:true,force:true});
});

test('Telegram or Gate.io down: said later, in order, once',async()=>{
 const v=venue(),x=v.make();await run(v,x,4);
 v.take=false;v.fill('NVDAUSDT','LONG',100,140);await run(v,x,30);v.fill('NVDAUSDT','LONG',100,150,{open:false});await run(v,x,120);assert.deepEqual(v.sent,[]);assert.ok(x.status().sendFailures<12,'not hammered');
 v.take=true;await run(v,x,62);assert.equal(v.sent.length,2);assert.match(v.sent[0],/진입 체결[^]*알림이 늦게 나갔습니다 \(체결 시각 12-25 18:00:0\d\)$/);assert.match(v.sent[1],/전체 청산/);
 // Messages switched off: nothing is kept for later.
 v.take='off';v.fill('NVDAUSDT','LONG',100,140);await run(v,x,4);v.take=true;await run(v,x,20);assert.equal(v.sent.length,2);assert.equal(x.status().off,1);
 v.down.add('trades');v.fill('NVDAUSDT','LONG',100,142);await run(v,x,20);assert.equal(v.sent.length,2);assert.equal(x.status().error,'NETWORK_UNREACHABLE');
 v.down.clear();await run(v,x);assert.equal(v.sent.length,3);assert.equal(x.status().error,null);
 // The order and the positions unreadable: told without what is not known, not kept back.
 for(const d of ['order','triggers','positions'])v.down.add(d);
 v.fill('NVDAUSDT','LONG',200,145,{open:false});await run(v,x,14);assert.equal(v.sent.length,4);assert.match(v.sent[3],/^✅ \[수동\] NVDAUSDT 롱 전체 청산 체결\n손익 \+\$7\.86/);
});

test('more than one page of trades is read, and a page that fails hides nothing',async()=>{
 const v=venue(),x=v.make();await run(v,x,4);
 v.fill('NVDAUSDT','LONG',10,140);for(let i=0;i<250;i++)v.fill('BTCUSDT','SHORT',1,90000,{text:'t-cnet_a-'+i});
 v.down.add('page2');await run(v,x,4);assert.deepEqual(v.sent,[]);v.down.clear();await run(v,x);
 assert.equal(v.sent.length,1);assert.match(v.sent[0],/NVDAUSDT 롱 진입/);assert.equal(x.status().skippedAuto,250);
 // A burst: one Telegram message, the blocks past the twelfth only counted.
 for(let i=0;i<20;i++){v.t+=1;v.fill(i%2?'NVDAUSDT':'AAVEUSDT',i%4<2?'LONG':'SHORT',10,140)}
 await run(v,x);assert.ok(v.sent.length<=3);
});

test('a position list that lags behind the trades is waited for, not taken at its word',async()=>{
 const v=venue(),x=v.make();v.fill('NVDAUSDT','SHORT',1000,140,{at:T0-1e6});await run(v,x,4);
 v.shown=v.rows();v.fill('NVDAUSDT','SHORT',1000,140,{open:false});await run(v,x);assert.deepEqual(v.sent,[]);
 v.shown=null;await run(v,x);assert.equal(v.sent.length,1);assert.match(v.sent[0],/전체 청산/);
 // It never comes: told anyway after a few rounds.
 v.shown=v.rows();v.fill('NVDAUSDT','SHORT',1000,140);await run(v,x,12);assert.equal(v.sent.length,2);
});

test('closed by Gate.io itself: 강제 청산 for the user\'s position, silence for a strategy\'s',async()=>{
 const v=venue(),x=v.make();v.fill('NVDAUSDT','LONG',100,140,{at:T0-1e6});v.held=[{symbol:'AAVEUSDT',direction:'SHORT',size:10,avg:300,label:'처진 알트 숏',stops:true}];v.fill('AAVEUSDT','SHORT',100,300,{text:'t-cwk_e1-a',at:T0-1e6});await run(v,x,4);
 v.fill('NVDAUSDT','LONG',100,120,{open:false,text:'liq-77'});v.fill('AAVEUSDT','SHORT',100,400,{open:false,text:'liq-78'});await run(v,x);
 assert.equal(v.sent.length,1);assert.match(v.sent[0],/^🔻 \[수동\] NVDAUSDT 롱 전체 청산 체결 · 강제 청산\n/);
});

test('parts of a contract count',async()=>{
 const v=venue(),x=v.make();await run(v,x,4);v.fill('BTCUSDT','LONG',.5,90000);await run(v,x);v.fill('BTCUSDT','LONG',2.7,91000);await run(v,x);v.fill('BTCUSDT','LONG',.4,91000,{open:false});await run(v,x);
 assert.match(v.sent[0],/0\.00005 BTC \(약 \$4\.50\)/);assert.match(v.sent[1],/보유 0\.00032 BTC/);assert.match(v.sent[2],/일부 청산 \(13%\)[^]*남은 수량 0\.00028 BTC/);
});

test('small prices and sizes are written out',()=>{
 const t=manualFillText({symbol:'PEPEUSDT',direction:'LONG',open:true,kind:'진입',qty:12_500_000,price:.0000041237,at:T0},{now:T0});
 assert.equal(t,'🟢 [수동] PEPEUSDT 롱 진입 체결\n체결가 $0.0000041237 · 12,500,000 PEPE (약 $51.55)');
});

test('it only reads, and the server runs it on its own with a switch',()=>{
 const src=fs.readFileSync(new URL('../gate_manual_fills.mjs',import.meta.url),'utf8'),server=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(src.replace(/^\s*\/\/.*$/gm,''),/placeOrder|placeTrigger|cancelOrder|cancelTrigger|setCrossLeverage|setDual|disarm|\.arm\(/);
 const made=server.slice(server.indexOf('gateManualFills=new GateManualFills('),server.indexOf('[MANUAL_FILLS] init'));
 assert.doesNotMatch(made,/place|cancel|setLeverage|readPositions/);assert.match(server,/request\('GET','\/futures\/usdt\/'\+what,\{query,headers:GATE_EXACT_SIZES\}\)/);assert.deepEqual(GATE_EXACT_SIZES,{'X-Gate-Size-Decimal':'1'});assert.match(made,/TELEGRAM_PRIORITY\.TRADE/);
 assert.match(server,/if\(gateManualFillsEnabled\(\)\)try\{/);assert.match(server,/report\.gateManualFills=/);
 assert.match(fs.readFileSync(new URL('../updater.mjs',import.meta.url),'utf8'),/'gate_manual_fills\.mjs'/);
});
