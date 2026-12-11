// Gate 하루 손익 달력 (user 2026-12-11 "그냥 지금 전부 실계좌로 옮겨"): the Gate.io account book per KST day, read only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gateIncomeRows,gateDailyRead,GATE_CLOSE_EVENTS} from '../gate_daily_pnl.mjs';
import {gateDailyHTML} from '../public/gate_ui.js';

const S=1000,DAY=86400000;
const T0=Date.parse('2026-12-10T00:00:00+09:00');

test('account book rows: pnl / fee / fund only, seconds to ms, inside the window, deduplicated by id',async()=>{
 const calls=[];
 const client={async accountBook(q){calls.push(q);return [
  {id:1,type:'pnl',contract:'SOL_USDT',change:'12.5',time:(T0+3600000)/S},
  {id:1,type:'pnl',contract:'SOL_USDT',change:'12.5',time:(T0+3600000)/S},
  {id:2,type:'fee',contract:'SOL_USDT',change:'-0.4',time:(T0+3600001)/S},
  {id:3,type:'fund',contract:'BTC_USDT',change:'-0.1',time:(T0+7200000)/S},
  {id:4,type:'dnw',change:'500',time:(T0+7200000)/S},
  {id:5,type:'pnl',contract:'SOL_USDT',change:'9',time:(T0-DAY)/S},
 ]}};
 const rows=await gateIncomeRows(client,{since:T0,now:T0+DAY});
 assert.deepEqual(rows.map(r=>[r.symbol,r.incomeType,r.income]),[['SOLUSDT','REALIZED_PNL','12.5'],['SOLUSDT','TRADING_FEE','-0.4'],['BTCUSDT','FUNDING_FEE','-0.1']]);
 assert.equal(rows[0].time,T0+3600000);
 assert.equal(calls.length,1);
 assert.deepEqual(calls[0],{limit:'1000',from:String(T0/S),to:String((T0+DAY)/S)});
});

test('long ranges are read in 7-day windows; a full page is read again in halves',async()=>{
 const calls=[];
 const client={async accountBook(q){calls.push(q);return []}};
 await gateIncomeRows(client,{since:T0,now:T0+20*DAY});
 assert.equal(calls.length,3);
 assert.ok(calls.every(q=>Number(q.to)-Number(q.from)<=7*86400));
 const split=[];
 const busy={async accountBook(q){split.push(q);return split.length===1?[{type:'pnl',change:'1',time:Number(q.from)+1},{type:'fee',change:'-1',time:Number(q.from)+2}]:[{id:split.length,type:'pnl',contract:'ETH_USDT',change:'1',time:Number(q.from)+1}]}};
 const rows=await gateIncomeRows(busy,{since:T0,now:T0+DAY,limit:2});
 assert.equal(split.length,3,'the full first page is re-read as two halves');
 assert.equal(rows.length,2);
});

test('an unreadable account book is an error, not an empty day',async()=>{
 await assert.rejects(gateIncomeRows(null,{since:T0,now:T0+1}),/NO_CLIENT/);
 await assert.rejects(gateIncomeRows({async accountBook(){return {message:'x'}}},{since:T0,now:T0+1}),/BAD_INCOME_RESPONSE/);
 await assert.rejects(gateIncomeRows({async accountBook(){return [{type:'pnl',change:'abc',time:T0/S}]}},{since:T0,now:T0+1000}),/BAD_INCOME_RESPONSE/);
});

test('the daily read adds PnL, fees and funding per KST day',async()=>{
 const late=Date.parse('2026-12-10T23:30:00+09:00'),next=Date.parse('2026-12-11T00:30:00+09:00');
 const client={async accountBook(){return [
  {id:1,type:'pnl',contract:'SOL_USDT',change:'10',time:late/S},
  {id:2,type:'fee',contract:'SOL_USDT',change:'-0.5',time:late/S},
  {id:3,type:'pnl',contract:'SOL_USDT',change:'-3',time:next/S},
 ]}};
 const r=await gateDailyRead(client)(T0,T0+2*DAY);
 assert.deepEqual(r.byDay,{'2026-12-10':9.5,'2026-12-11':-3});
 assert.equal(r.costs.realizedPnlUSD,7);
 assert.equal(r.costs.feesUSD,-0.5);
 assert.ok(GATE_CLOSE_EVENTS.has('CLOSED')&&GATE_CLOSE_EVENTS.has('PARTIAL_TAKE_PROFIT')&&!GATE_CLOSE_EVENTS.has('OPENED'));
});

test('the Gate page calendar says Gate.io and scalp + manual; nothing without data',()=>{
 assert.equal(gateDailyHTML(null),'');
 const now=Date.parse('2026-12-11T15:00:00+09:00');
 const html=gateDailyHTML({daily:{at:now,since:Date.parse('2026-11-01T00:00:00+09:00'),byDay:{'2026-12-11':4.2},error:null}},{now});
 assert.match(html,/Gate\.io 기준 · 단타\+수동/);
 assert.match(html,/data-cal-month="-1"/);
 assert.doesNotMatch(html,/카피\+수동/);
});

test('server: Gate calendar is read only, re-read after a Gate close, and served on its own route',()=>{
 const src=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
 assert.match(src,/gateDailyPnl=createDailyPnl\(\{read:gateDailyRead\(gateTrade\)/);
 assert.match(src,/GATE_CLOSE_EVENTS\.has\(ev\?\.type\)\)gateDailyPnl\?\.afterClose/);
 assert.match(src,/gateCloseWatch\?\.observe\(\{venuePositions:rows/);
 assert.match(src,/pathname==='\/api\/real\/gate\/daily-pnl'&&req\.method==='GET'/);
 const ui=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 assert.match(ui,/id="gateDaily"/);
 assert.match(fs.readFileSync(new URL('../updater.mjs',import.meta.url),'utf8'),/'gate_daily_pnl\.mjs'/);
});
