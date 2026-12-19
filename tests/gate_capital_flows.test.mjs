// Gate 입출금 기록 (Sung 2026-12-19 "출금 기록도 남길 수 있나" / "만들어줘"): deposits and withdrawals of the Gate.io
// futures account from its account book, read only, listed, told once, never counted as profit or loss.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {gateFlowRows,flowTotals,formatFlowNotice,createGateCapitalFlows,GATE_CAPITAL_FLOWS_VIEW_FROM} from '../gate_capital_flows.mjs';
import {formatGateDailyReport} from '../account_alerts.mjs';
import {gateFlowsHTML,gateDayDetailHTML,gateSummaryHTML} from '../public/gate_ui.js';

const S=1000,DAY=86400000;
const T0=Date.parse('2026-12-18T00:00:00+09:00');
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'gate-flows-'));

test('only dnw rows are read (type=dnw asked of Gate), signed, deduplicated, inside the window',async()=>{
 const calls=[];
 const client={async accountBook(q){calls.push(q);return [
  {id:1,type:'dnw',change:'500',balance:'532.5',time:(T0+3600000)/S,text:'anything'},
  {id:1,type:'dnw',change:'500',balance:'532.5',time:(T0+3600000)/S},
  {id:2,type:'dnw',change:'-120.25',balance:'412.25',time:(T0+7200000)/S},
  {id:3,type:'pnl',contract:'SOL_USDT',change:'12.5',time:(T0+7300000)/S},
  {id:4,type:'dnw',change:'0',time:(T0+7400000)/S},
  {id:5,type:'dnw',change:'9',time:(T0-DAY)/S},
 ]}};
 const rows=await gateFlowRows(client,{since:T0,now:T0+DAY});
 assert.deepEqual(rows.map(r=>[r.kind,r.amountUSD,r.balanceUSD]),[['DEPOSIT',500,532.5],['WITHDRAW',-120.25,412.25]]);
 assert.equal(rows[0].at,T0+3600000);
 assert.ok(!('text' in rows[0]),'the free text is not kept');
 assert.equal(calls.length,1);
 assert.deepEqual(calls[0],{type:'dnw',limit:'1000',from:String(T0/S),to:String((T0+DAY)/S)});
 await assert.rejects(gateFlowRows({async accountBook(){return {label:'x'}}},{since:T0,now:T0+1000}),/BAD_FLOW_RESPONSE/);
 await assert.rejects(gateFlowRows({},{since:T0,now:T0+1000}),/NO_CLIENT/);
});

test('long ranges in 7-day windows; a full page is read again in halves',async()=>{
 const calls=[];
 await gateFlowRows({async accountBook(q){calls.push(q);return []}},{since:T0,now:T0+20*DAY});
 assert.equal(calls.length,3);
 assert.ok(calls.every(q=>Number(q.to)-Number(q.from)<=7*86400));
 const split=[];
 const busy={async accountBook(q){split.push(q);return split.length===1?[{id:'a',type:'dnw',change:'1',time:Number(q.from)+1},{id:'b',type:'dnw',change:'2',time:Number(q.from)+2}]:[{id:'c'+split.length,type:'dnw',change:'1',time:Number(q.from)+1}]}};
 const rows=await gateFlowRows(busy,{since:T0,now:T0+DAY,limit:2});
 assert.equal(split.length,3);assert.equal(rows.length,2);
});

test('totals: deposits, withdrawals (negative), net and by KST day; after limits the rows',()=>{
 const rows=[{amountUSD:500,at:T0+1000},{amountUSD:-120.25,at:T0+DAY+1000},{amountUSD:-30,at:T0+DAY+2000}];
 const t=flowTotals(rows);
 assert.deepEqual([t.depositUSD,t.withdrawUSD,t.netUSD,t.count],[500,-150.25,349.75,3]);
 assert.deepEqual(t.byDay,{'2026-12-18':500,'2026-12-19':-150.25});
 assert.deepEqual(flowTotals(rows,{after:T0+DAY}).withdrawUSD,-150.25);
 assert.equal(flowTotals(rows,{after:T0+DAY}).depositUSD,0);
});

test('the first read only records; a row first seen later is told once on Telegram; the file keeps them over a restart',async()=>{
 const dir=tmp();let book=[{id:1,type:'dnw',change:'500',balance:'500',time:(T0+60000)/S}],t=T0+DAY;
 const client={async accountBook(q){return book.filter(r=>r.time>=Number(q.from)&&r.time<=Number(q.to))}};
 const sent=[];
 const f=createGateCapitalFlows({viewFrom:null,tradeClient:client,directory:dir,since:T0,now:()=>t,notify:text=>{sent.push(text)}});
 await f.refresh();
 assert.equal(sent.length,0,'rows already there at the first read are not announced');
 assert.equal(f.status().rows.length,1);
 book=[...book,{id:2,type:'dnw',change:'-200',balance:'300',time:(t+60000)/S}];t+=120000;
 await f.refresh();await f.refresh();
 assert.equal(sent.length,1,'told once');
 assert.match(sent[0],/출금 −\$200\.00/);
 assert.match(sent[0],/손익·수익률·하루 손실 계산에 넣지 않습니다/);
 const st=f.status({after:T0+DAY});
 assert.deepEqual([st.totals.depositUSD,st.totals.withdrawUSD,st.afterTotals.withdrawUSD,st.afterTotals.depositUSD],[500,-200,-200,0]);
 assert.equal(st.rows[0].amountUSD,-200,'newest first');
 // After a restart: the rows come back from the file, and nothing old is told again.
 const g=createGateCapitalFlows({viewFrom:null,tradeClient:client,directory:dir,since:T0,now:()=>t,notify:text=>{sent.push(text)}});
 assert.equal(g.status().rows.length,2);
 await g.refresh();
 assert.equal(sent.length,1);
});

test('a failed read keeps the rows and reports a short code; no money-moving call exists',async()=>{
 const dir=tmp();let fail=false;
 const client={async accountBook(){if(fail)throw Object.assign(Error('x'),{code:'HTTP_500'});return [{id:1,type:'dnw',change:'10',time:(T0+1000)/S}]}};
 const f=createGateCapitalFlows({viewFrom:null,tradeClient:client,directory:dir,since:T0,now:()=>T0+DAY});
 await f.refresh();fail=true;await f.refresh();
 const st=f.status();
 assert.equal(st.error,'HTTP_500');assert.equal(st.rows.length,1);
 const src=fs.readFileSync(new URL('../gate_capital_flows.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(src,/\/withdrawals|\/wallet\/transfers|['"](?:POST|PUT|DELETE)['"]/,'read-only: no withdrawal or transfer call');
 assert.doesNotMatch(src,/\.(?:transfer|withdraw|request)\(/,'only accountBook is called');
});

test('a venue that keeps a shorter history: the list still starts from the last 7 days',async()=>{
 const t=T0+30*DAY,calls=[];
 const client={async accountBook(q){calls.push(q);if(Number(q.from)*S<t-8*DAY)throw Object.assign(Error('x'),{code:'GATE_INVALID_PARAM'});return [{id:9,type:'dnw',change:'-5',time:(t-DAY)/S}]}};
 const f=createGateCapitalFlows({viewFrom:null,tradeClient:client,since:T0,now:()=>t});
 await f.refresh();
 const st=f.status();
 assert.equal(st.rows.length,1);assert.equal(st.since,t-7*DAY);
});

test('Telegram notice: deposit and withdrawal in plain text with the KST time and the balance after',()=>{
 const at=Date.parse('2026-12-19T13:05:00+09:00');
 assert.equal(formatFlowNotice({amountUSD:-500,balanceUSD:6578.5,at}),'[Gate.io] 💸 출금 −$500.00 · 12-19 13:05 KST · 선물 잔고 $6,578.50\n입출금은 손익·수익률·하루 손실 계산에 넣지 않습니다.');
 assert.match(formatFlowNotice({amountUSD:1000,balanceUSD:null,at}),/^\[Gate\.io\] 💸 입금 \+\$1,000\.00 · 12-19 13:05 KST\n/);
});

test('midnight report: the day\'s 입출금 on its own line, never in the 합계',()=>{
 const day='2026-12-19';
 const scalp=[{closedAt:Date.parse('2026-12-19T10:00:00+09:00'),netUSD:20}];
 const text=formatGateDailyReport({day,scalpClosed:scalp,dailyByDay:{[day]:25},flowsByDay:{[day]:-500}});
 assert.match(text,/합계: <b>\+\$25\.00<\/b>/);
 assert.match(text,/입출금: −\$500\.00 <i>\(손익에 넣지 않음\)<\/i>/);
 assert.doesNotMatch(formatGateDailyReport({day,scalpClosed:scalp,dailyByDay:{[day]:25},flowsByDay:{}}),/입출금/);
 assert.doesNotMatch(formatGateDailyReport({day,scalpClosed:scalp,dailyByDay:{[day]:25}}),/입출금/);
});

test('Gate page: the list, the tapped day and the return base (a withdrawal is added back, never a loss)',()=>{
 const f={ok:true,since:T0,at:T0+DAY,total:2,totals:{depositUSD:500,withdrawUSD:-200,netUSD:300,count:2},
  rows:[{amountUSD:-200,balanceUSD:300,at:Date.parse('2026-12-19T13:05:00+09:00')},{amountUSD:500,balanceUSD:500,at:T0+60000}],
  afterTotals:{depositUSD:0,withdrawUSD:-200,netUSD:-200,count:1}};
 const html=gateFlowsHTML(f);
 assert.match(html,/입출금 기록/);assert.match(html,/출금<\/b>/);assert.match(html,/−\$200\.00/);assert.match(html,/이후 잔고 \$300\.00/);
 assert.match(gateFlowsHTML({ok:true,rows:[],at:1,totals:{}}),/아직 입금·출금 기록이 없습니다/);
 assert.equal(gateFlowsHTML(null),'');
 const day=gateDayDetailHTML({date:'2026-12-19',symbols:[],netUSD:0},{flows:f.rows});
 assert.match(day,/입출금 출금 −\$200\.00 \(13:05\) · 합계에 넣지 않음/);
 const s={configured:true,mode:'LIVE',stats:{netUSD:50,trades:2,wins:2},positions:[],closed:[],funds:{accountEquity:1050,equity:1050}};
 const before=gateSummaryHTML(s,{now:T0+DAY});
 assert.match(before,/<span>시작 잔고<\/span><strong>\$1,000\.00<\/strong>/);
 // After a $200 withdrawal the account reads $850: the start stays $1,000 and the return stays +5.00 %.
 const after=gateSummaryHTML({...s,funds:{accountEquity:850,equity:850}},{now:T0+DAY,flows:f});
 assert.match(after,/<span>시작 잔고<\/span><strong>\$1,000\.00<\/strong><small>[^<]*출금 \$200\.00 기준/);
 assert.match(after,/\+5\.00%/);
 assert.match(after,/입출금 −\$200\.00 포함/);
});

test('shown from the ~₩9M deposit (Sung 2026-12-19): it is the 기준 입금, earlier rows stay in the file but are hidden',async()=>{
 const V=GATE_CAPITAL_FLOWS_VIEW_FROM;
 assert.equal(V,Date.parse('2026-12-18T12:50:52+09:00'));
 const dir=tmp(),t=V+DAY;
 const book=[
  {id:2379,type:'dnw',change:'-1608.179',balance:'0',time:Date.parse('2026-12-13T16:31:53+09:00')/S},
  {id:2390,type:'dnw',change:'31.909',balance:'32.0297',time:Date.parse('2026-12-15T08:58:16+09:00')/S},
  {id:2752,type:'dnw',change:'6751.338',balance:'6784.0466',time:V/S},
  {id:2800,type:'dnw',change:'-300',balance:'6600',time:(V+3600000)/S},
 ];
 const client={async accountBook(q){return book.filter(r=>r.time>=Number(q.from)&&r.time<=Number(q.to))}};
 const f=createGateCapitalFlows({tradeClient:client,directory:dir,since:Date.parse('2026-12-11T00:00:00+09:00'),now:()=>t});
 await f.refresh();
 const st=f.status({after:Date.parse('2026-12-18T13:00:00+09:00')});
 assert.deepEqual(st.rows.map(r=>[r.amountUSD,r.base===true]),[[-300,false],[6751.338,true]]);
 assert.equal(st.hidden,2);assert.equal(st.total,2);
 assert.deepEqual(st.base,{amountUSD:6751.338,balanceUSD:6784.0466,at:V});
 assert.deepEqual([st.totals.depositUSD,st.totals.withdrawUSD,st.totals.count],[0,-300,1],'the base deposit is not in the totals');
 assert.equal(st.afterTotals.withdrawUSD,-300);
 assert.equal(f.rows().length,4,'nothing deleted');
 const html=gateFlowsHTML({ok:true,...st});
 assert.match(html,/기준 입금부터/);assert.match(html,/기준 입금 <b>\+\$6,751\.34<\/b>/);assert.match(html,/<b class="paper-profit">기준 입금<\/b>/);
 assert.doesNotMatch(html,/1,608/);
});
