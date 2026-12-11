// Gate 트레일링 (user 2026-12-11 "Gate 트레일링 만들어줘" / "그냥 지금 전부 실계좌로 옮겨"): the real-account trailing on
// the Gate.io real account. Only reduce-only closes and close-position stops; never a Gate.io scalp position.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {gatePositionRows,tagGateOrigins,listGateOpenOrders,createGatePositionAction} from '../gate_position_actions.mjs';
import {RealTrailingManager,userTpSlOnLane} from '../real_trailing.mjs';

const row=(o={})=>({symbol:'SOL-USDT',positionSide:'BOTH',positionAmt:'3',avgPrice:'100',markPrice:'104',unrealizedProfit:'12',margin:'30',leverage:10,...o});
function fakeAdapter(){
 const calls=[];
 return {calls,
  async contracts(){return new Map([['SOLUSDT',{symbol:'SOLUSDT',venueSymbol:'SOL-USDT',tickSize:'0.01',quantityStep:'1',minQuantityBase:'1'}]])},
  async placeOrder(o){calls.push({op:'order',o});return {orderId:o.type==='STOP_MARKET'?'tr:'+(calls.length+10):String(calls.length)}},
  async cancelOrder(vs,id){calls.push({op:'cancel',vs,id});return {}}};
}
const manual=(o={})=>tagGateOrigins(gatePositionRows([row(o)]),new Set());

test('Gate positions: normalized, tagged scalp when the Gate.io scalp holds the coin, ROE from margin when leverage is unknown',()=>{
 const [p]=gatePositionRows([row()]);
 assert.equal(p.symbol,'SOLUSDT');assert.equal(p.venueSymbol,'SOL-USDT');assert.equal(p.direction,'LONG');assert.equal(p.size,3);
 assert.equal(Math.round(p.roePct),40,'12 / (3*100/10)');
 const [q]=gatePositionRows([row({leverage:0})]);
 assert.equal(q.initialMargin,30);assert.equal(Math.round(q.roePct),40,'12 / margin 30');
 assert.equal(gatePositionRows([row({positionAmt:'-3',unrealizedProfit:'-12'})])[0].direction,'SHORT');
 assert.equal(tagGateOrigins([p],new Set(['SOLUSDT']))[0].origin,'scalp');
 assert.equal(tagGateOrigins([p],new Set(['SOL-USDT']))[0].origin,'scalp');
 assert.equal(tagGateOrigins([p],new Set(['BTCUSDT']))[0].origin,'manual');
});

test('Gate open orders: a user close stop or reduce-only limit counts as the user\'s TP / SL (trailing stays off)',async()=>{
 const tradeClient={
  async openOrders(){return [{id:5,contract:'SOL_USDT',size:-3,price:'110',is_reduce_only:true,text:'web'}]},
  async openTriggers(){return [{id:9,initial:{contract:'SOL_USDT',size:0,close:true,reduce_only:true},trigger:{price:'95',rule:2}}]}};
 const orders=await listGateOpenOrders(tradeClient);
 assert.deepEqual(orders.map(o=>[o.orderId,o.venueSymbol,o.side,o.type,o.reduceOnly,o.closePosition]),
  [['5','SOL-USDT','SELL','LIMIT',true,false],['tr:9','SOL-USDT','SELL','STOP_MARKET',true,true]]);
 const [p]=manual();
 assert.equal(userTpSlOnLane(p,orders),true);
 assert.equal(userTpSlOnLane(p,orders,new Set(['5','tr:9'])),false,'its own stops are not the user\'s');
 assert.equal(userTpSlOnLane(p,[]),false);
 await assert.rejects(listGateOpenOrders({async openOrders(){throw Error('down')},async openTriggers(){return []}}));
});

test('Gate position action: closes and stops go out reduce-only / close-position; a Gate.io scalp position is refused',async()=>{
 const adapter=fakeAdapter();
 let list=manual();
 const act=createGatePositionAction({adapter,readPositions:async()=>list});
 // CLOSE_ALL: a market close of the whole position.
 let r=await act({symbol:'SOLUSDT',direction:'LONG',action:'CLOSE_ALL'});
 assert.equal(r.ok,true);assert.deepEqual(adapter.calls.at(-1).o,{symbol:'SOL-USDT',side:'SELL',type:'MARKET',closePosition:'true'});
 // CLOSE_HALF: half, rounded down to the step, reduce-only.
 r=await act({symbol:'SOLUSDT',direction:'LONG',action:'CLOSE_HALF',closePct:50});
 assert.equal(r.ok,true);assert.deepEqual(adapter.calls.at(-1).o,{symbol:'SOL-USDT',side:'SELL',type:'MARKET',quantity:'1',reduceOnly:'true'});
 // Too small to split: the code the trailing manager reads to trail the whole position instead.
 list=manual({positionAmt:'1'});
 r=await act({symbol:'SOLUSDT',direction:'LONG',action:'CLOSE_HALF',closePct:50});
 assert.equal(r.ok,false);assert.equal(r.error,'HALF_QTY_TOO_SMALL');
 list=manual();
 // BREAKEVEN_STOP: entry + 0.10 % fees, rounded up for a LONG, close-position stop.
 r=await act({symbol:'SOLUSDT',direction:'LONG',action:'BREAKEVEN_STOP',feePct:0.1});
 assert.equal(r.ok,true);assert.equal(r.stopPrice,100.1);
 assert.deepEqual(adapter.calls.at(-1).o,{symbol:'SOL-USDT',side:'SELL',type:'STOP_MARKET',stopPrice:'100.1',closePosition:'true'});
 // TRAIL_STOP: the new stop first, then the old one cancelled.
 const before=adapter.calls.length;
 r=await act({symbol:'SOLUSDT',direction:'LONG',action:'TRAIL_STOP',stopPrice:102.349,replaceOrderIds:['tr:1']});
 assert.equal(r.ok,true);assert.equal(r.stopPrice,102.34);
 assert.deepEqual(adapter.calls.slice(before).map(c=>c.op),['order','cancel']);assert.equal(adapter.calls.at(-1).id,'tr:1');
 // A stop past the price, or no profit for break-even: refused, nothing sent.
 const n=adapter.calls.length;
 assert.equal((await act({symbol:'SOLUSDT',direction:'LONG',action:'TRAIL_STOP',stopPrice:105})).error,'STOP_PASSED');
 list=manual({markPrice:'100.05',unrealizedProfit:'0.15'});
 assert.equal((await act({symbol:'SOLUSDT',direction:'LONG',action:'BREAKEVEN_STOP'})).error,'NOT_IN_PROFIT');
 assert.equal(adapter.calls.length,n);
 // The Gate.io scalp's own position: never touched.
 list=tagGateOrigins(gatePositionRows([row()]),new Set(['SOLUSDT']));
 for(const action of ['CLOSE_ALL','CLOSE_HALF','BREAKEVEN_STOP','TRAIL_STOP','SET_STOP_LOSS']){
  assert.equal((await act({symbol:'SOLUSDT',direction:'LONG',action,stopPrice:101})).error,'GATE_SCALP_POSITION',action);
 }
 assert.equal(adapter.calls.length,n);
 // Unknown position, unknown action, no account.
 assert.equal((await act({symbol:'BTCUSDT',action:'CLOSE_ALL'})).error,'POSITION_NOT_FOUND');
 assert.equal((await act({symbol:'SOLUSDT',action:'OPEN'})).error,'INVALID_ACTION');
 assert.equal((await createGatePositionAction({adapter,readPositions:async()=>list,available:()=>false})({symbol:'SOLUSDT',action:'CLOSE_ALL'})).error,'GATE_LIVE_UNAVAILABLE');
 // CANCEL_STOP.
 assert.equal((await act({action:'CANCEL_STOP',venueSymbol:'SOL-USDT',orderId:'tr:7'})).ok,true);assert.equal(adapter.calls.at(-1).id,'tr:7');
});

test('Gate trailing manager: off by default, its own file, a manual Gate position at +40 % ROE takes the 50 % partial',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gate-trail-'));
 try{
  const adapter=fakeAdapter(),texts=[];
  const list=manual();
  const tr=new RealTrailingManager({directory:dir,fileName:'real-trailing-gate.json',venueLabel:'Gate 실계좌',
   executeAction:createGatePositionAction({adapter,readPositions:async()=>list}),sendText:async t=>{texts.push(t)}});
  assert.equal(tr.status().enabled,false);assert.equal(tr.status().applyToManual,false);
  assert.deepEqual(await tr.evaluate(list,Date.now(),{openOrders:[]}),[]);assert.equal(adapter.calls.length,0,'off: nothing sent');
  tr.configure({enabled:true,applyToManual:true});
  assert.ok(fs.existsSync(path.join(dir,'real-trailing-gate.json')));assert.equal(fs.existsSync(path.join(dir,'real-trailing.json')),false);
  // The user's own TP / SL on the position (or orders unreadable): left alone.
  await tr.evaluate(list,Date.now(),{openOrders:null});
  assert.equal(adapter.calls.filter(c=>c.op==='order').length,0);
  const tr2=new RealTrailingManager({directory:dir,fileName:'real-trailing-gate-2.json',venueLabel:'Gate 실계좌',
   executeAction:createGatePositionAction({adapter,readPositions:async()=>list}),sendText:async t=>{texts.push(t)}});
  tr2.configure({enabled:true,applyToManual:true});
  const acts=await tr2.evaluate(list,Date.now(),{openOrders:[]});
  assert.ok(acts.some(a=>a.action==='CLOSE_HALF'),JSON.stringify(acts));
  assert.ok(adapter.calls.some(c=>c.op==='order'&&c.o.reduceOnly==='true'&&c.o.quantity==='1'));
  assert.ok(texts.some(t=>t.includes('[Gate 실계좌 자동 익절]')),texts.join('\n'));
  assert.ok(!texts.some(t=>/\[실계좌 /.test(t)),'messages name the Gate.io account');
  // A scalp position is skipped by the manager itself too.
  const adapter2=fakeAdapter();
  const tr3=new RealTrailingManager({directory:dir,fileName:'real-trailing-gate-3.json',
   executeAction:createGatePositionAction({adapter:adapter2,readPositions:async()=>[]}),sendText:async()=>{}});
  tr3.configure({enabled:true,applyToManual:true});
  await tr3.evaluate(tagGateOrigins(gatePositionRows([row()]),new Set(['SOLUSDT'])),Date.now(),{openOrders:[]});
  assert.equal(adapter2.calls.length,0);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('server: Gate trailing only with the Gate.io real account, its own file, off on 전체 정지, never on scalp positions',()=>{
 const srv=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(srv,/if\(SCALP_GATE_EXEC\.mode==='LIVE'\)\{\s*const readGatePositions=/);
 assert.match(srv,/fileName:'real-trailing-gate\.json',venueLabel:'Gate 실계좌'/);
 assert.match(srv,/const list=\(await readGatePositions\(\)\)\.filter\(p=>p\.origin!=='scalp'\);/);
 assert.match(srv,/try\{if\(gateTrailing\?\.store\?\.enabled\)\{gateTrailing\.configure\(\{enabled:false\}\);stopped\.push\('Gate 트레일링'\)\}\}catch\{\}/);
 assert.match(srv,/pathname==='\/api\/real\/gate\/trailing'/);
 // The Gate trailing module sends no opening order: every order is a close, a reduce-only close or a close stop.
 const mod=fs.readFileSync(new URL('../gate_position_actions.mjs',import.meta.url),'utf8');
 for(const m of mod.matchAll(/adapter\.placeOrder\(\{([^}]*)\}\)/g))assert.match(m[1],/closePosition:'true'|reduceOnly:'true'/,m[1]);
 const ui=fs.readFileSync(new URL('../public/live_control.js',import.meta.url),'utf8');
 assert.match(ui,/copy-sw-lbl">Gate 트레일링<\/span>/);
 assert.match(ui,/'\/api\/real\/gate\/trailing',\{enabled:on\}/);
});
