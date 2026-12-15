// Results after fees and their owner on the real account (user 2026-11-30 16:53 "직접 거래 했고 진행", "진행").
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {tagOrigins} from '../venue_positions.mjs';
import {tradeNet,periodSummary,attributeIncome,reconcileMissing,ownerOf,FEE_RATES,coverageStart} from '../pnl_attribution.mjs';
import {COPY_MAX_CLOSED} from '../copy_executor.mjs';
import {SCALP_MAX_CLOSED} from '../scalp_executor.mjs';
import {ledgerSummary} from '../reports_push.mjs';
import {formatDailyReport,formatPositionCell} from '../account_alerts.mjs';

const H=3600000,D=24*H;
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'sl-feepnl-'));
const btw=(o={})=>({symbol:'BTWUSDT',venueSymbol:'BTW-USDT',positionSide:'BOTH',direction:'SHORT',size:1100,avg:0.8,mark:0.8,unrealized:0,leverage:2,marginMode:'CROSSED',...o});
const snap=(at,rows,copy=[])=>({venuePositions:tagOrigins(rows,copy),venuePositionsAt:at,venuePositionsError:null});
function clock(t0=1_795_579_400_070){let t=t0;return {now:()=>t,add:ms=>{t+=ms;return t}}}
// BingX income, refusing a window longer than 7 days (as a long position's window would be).
function incomeClient(rows){const calls=[];return {calls,rows,income:async q=>{calls.push(q);
 if(q.endTime-q.startTime>7*D)throw Object.assign(Error('window'),{code:'INCOME_WINDOW_TOO_LONG'});
 return rows.filter(r=>(!q.symbol||r.symbol===q.symbol)&&r.time>=q.startTime&&r.time<=q.endTime)}}}

test('fee-inclusive math: settled keeps the exchange figure, estimates take off notional x rate and say so',()=>{
 // Manual settled from income: net = realized + fee + funding.
 let v=tradeNet({origin:'manual',netSource:'EXCHANGE',netUSD:16.15,pnlUSD:17,feeUSD:-0.75,fundingUSD:-0.1});
 assert.deepEqual([v.netUSD,v.grossUSD,v.feeUSD,v.fundingUSD,v.estimated],[16.15,17,-0.75,-0.1,false]);
 // Copy settled from fills: no funding row.
 v=tradeNet({netSource:'EXCHANGE_FILLS',netUSD:0.95,pnlUSD:1,feeUSD:-0.05});
 assert.deepEqual([v.netUSD,v.grossUSD,v.feeUSD,v.fundingUSD,v.estimated],[0.95,1,-0.05,0,false]);
 // Copy estimate before fees: 2 BTC opened at 60,000, exit mark 59,000 -> fee 0.05 % of 238,000 = 119.
 v=tradeNet({netSource:'ESTIMATE_BEFORE_FEES',netUSD:-2000,avg:60000,mark:59000,steps:[{kind:'OPEN',qty:1,avg:60000},{kind:'ADD',qty:1,avg:60000}]});
 assert.equal(v.feeUSD,-119);assert.equal(v.netUSD,-2119);assert.equal(v.grossUSD,-2000);assert.equal(v.estimated,true);assert.equal(v.feeEstimated,true);assert.equal(v.feeRate,FEE_RATES.taker);
 // Manual estimate: the ledger already took the fee off; gross is shown with it added back.
 v=tradeNet({origin:'manual',netSource:'ESTIMATE',netUSD:-10.3,estimateUSD:-10.3,tradedNotionalUSD:300,size:1,exitMark:300});
 assert.equal(v.netUSD,-10.3);assert.equal(v.feeUSD,-0.3);assert.equal(v.grossUSD,-10);assert.equal(v.estimated,true);
 assert.equal(tradeNet({netSource:'PENDING',netUSD:null}).netUSD,null);
 // Report totals are after fees.
 const rep=ledgerSummary({closed:[{netSource:'EXCHANGE_FILLS',netUSD:0.95,pnlUSD:1,feeUSD:-0.05,closedAt:2},
  {netSource:'ESTIMATE_BEFORE_FEES',netUSD:-2000,avg:60000,mark:59000,steps:[{kind:'OPEN',qty:2,avg:60000}],closedAt:3}]});
 assert.equal(rep.netUSD,-2118.05);assert.equal(rep.feeUSD,-119.05);assert.equal(rep.grossUSD,-1999);assert.equal(rep.netIncludesFees,true);
 assert.equal(rep.trades[1].ledgerNetUSD,-2000);assert.equal(rep.trades[1].estimated,true);
});

test('UI and Telegram text: net after fees with 총·수수료 detail, 추정 marks, linked badge, period card and open realized',async()=>{
 const m=await import('../public/live_control.js');const T=1_796_020_000_000;
 const withPnl=x=>({...x,pnl:tradeNet(x)});
 const closed=[withPnl({symbol:'ETHUSDT',direction:'LONG',openedAt:T-2*H,closedAt:T-H,netSource:'EXCHANGE_FILLS',netUSD:5,pnlUSD:5.5,feeUSD:-0.5}),
  withPnl({symbol:'BTCUSDT',direction:'LONG',manualLinked:true,openedAt:T-3*H,closedAt:T,netSource:'EXCHANGE_FILLS',netUSD:-317.08,pnlUSD:-240,feeUSD:-77.08}),
  withPnl({symbol:'SOLUSDT',direction:'SHORT',openedAt:T-3*H,closedAt:T-2*H,netSource:'ESTIMATE_BEFORE_FEES',netUSD:-1,avg:100,mark:101,steps:[{kind:'OPEN',qty:1,avg:100}]})];
 m.setCopyPage(0);
 const c={mode:'LIVE',enabled:true,positions:[],events:[],closed,closedTotal:3,manual:{open:[],closed:[],closedTotal:0}};
 const st=m.copyStats(c,{confirmedOnly:true});
 assert.equal(st.manual.n,1,'the linked record is counted as manual');assert.equal(st.copy.n,1);
 assert.equal(st.copy.fee,-0.5);assert.equal(st.manual.fee,-77.08);
 const h=m.copyHTML(c);
 assert.match(h,/수동·비율연결/);
 assert.match(h,/총 \+\$5\.50 · 수수료 −\$0\.50/);
 assert.match(h,/총 −\$240\.00 · 수수료 −\$77\.08/);
 assert.match(h,/정산 미확정 · 추정 −\$1\.10/,'estimate: -1 minus 0.05 % of 201 notional');
 assert.match(h,/수수료 추정 −\$0\.10 \(0\.05%\)/);
 assert.match(h,/내 손익 <small>\(수수료 포함\)<\/small>/);
 assert.match(h,/data-fee-split>수수료 포함 · 총/);
 // Period card.
 const rows=[{symbol:'ETH-USDT',incomeType:'REALIZED_PNL',income:'5.5',time:T-H-500,tranId:'e1'},{symbol:'ETH-USDT',incomeType:'TRADING_FEE',income:'-0.5',time:T-H-500,tranId:'e2'},
  {symbol:'DOGE-USDT',incomeType:'REALIZED_PNL',income:'-3',time:T-5*H,tranId:'d1'}];
 const pp=periodSummary({rows,groups:[{list:closed,origin:'copy'}],now:T+60000,since:T-16*D,coverageStart:T-10*D,incomeAt:T});
 const card=m.pnlPeriodsHTML(pp);
 assert.match(card,/기간별 손익 <small>거래소 자금 내역 · 수수료·펀딩 포함<\/small>/);
 assert.match(card,/data-period="since"/);assert.match(card,/data-period="7d"/);assert.match(card,/최근 7일/);
 assert.match(card,/<td>카피 <small class="muted">2건<\/small><\/td><td class="num"><b class="paper-profit">\+\$5\.00<\/b><\/td><td class="num">\+\$5\.50<\/td><td class="num paper-loss">−\$0\.50<\/td>/);
 assert.match(card,/미귀속 <small class="muted">원장에 없음 −\$3\.00<\/small>/);
 assert.match(card,/✓ 카피 \+ 수동 \+ 미귀속 = 거래소 합계/);
 assert.match(m.pnlPeriodsHTML({error:'LOADING'}),/불러오는 중/);
 assert.equal(m.pnlPeriodsHTML(null),'');
 assert.match(m.copyHTML({...c,pnlPeriods:pp}),/data-pnl-periods/);
 // An open manual position with partial closes realized.
 const vp=m.venuePositionsHTML({mode:'LIVE',venuePositions:[{symbol:'BTWUSDT',venueSymbol:'BTW-USDT',direction:'SHORT',origin:'manual',size:1200,avg:1.1,mark:1.4,unrealized:-360,leverage:2,
  realizedOpen:{netUSD:-1203.24,feeUSD:-4.44,closes:3}}],venuePositionsAt:T});
 assert.match(vp,/실현 <b class="paper-loss">−\$1203\.24<\/b> \(수수료 포함 · 수수료 −\$4\.44\)/);
 // Telegram: the daily report and the position summary.
 const day=new Date(T+9*H).toISOString().slice(0,10);
 const text=formatDailyReport({day,copyClosed:closed,manualClosed:[],dailyByDay:{[day]:-400},equityUSD:2000,openCount:1});
 assert.match(text,/<b>카피<\/b>[^\n]*1건[^\n]*\+\$5\.00/);
 assert.match(text,/<b>수동<\/b>[^\n]*1건[^\n]*-\$317\.08|<b>수동<\/b>[^\n]*1건[^\n]*−\$317\.08/);
 assert.match(text,/수수료 포함 순손익 · 총 [^\n]*\$234\.50 · 수수료 [^\n]*\$77\.58 \(카피 [^\n]*\$0\.50 · 수동 [^\n]*\$77\.08\)/);
 assert.match(text,/원장 미귀속/);
 assert.match(formatPositionCell({symbol:'BTWUSDT',direction:'SHORT',unrealized:-360,realizedOpen:{netUSD:-1203.24,closes:3}}),/실현 −\$1203\.24/);
});

test('reconcile never stretches a rebuilt trade over another ledger trade, and waits for its closing rows (review 2026-11-30)',()=>{
 const T=1_796_000_000_000,M=60000,row=(symbol,type,income,time,id)=>({symbol,incomeType:type,income:String(income),time,tranId:id});
 // A stray fee 10 days ago, a copy trade 5 days ago, then a manual trade no ledger saw.
 const copyTrade={venueSymbol:'ABC-USDT',symbol:'ABCUSDT',openedAt:T-5*D,closedAt:T-5*D+H,netSource:'EXCHANGE_FILLS',netUSD:10};
 const rows=[row('ABC-USDT','TRADING_FEE',-0.3,T-10*D,'orphan'),
  row('ABC-USDT','TRADING_FEE',-0.5,T-5*D+1000,'cf1'),row('ABC-USDT','REALIZED_PNL',11,T-5*D+H-1000,'cr'),row('ABC-USDT','TRADING_FEE',-0.5,T-5*D+H-1000,'cf2'),
  row('ABC-USDT','TRADING_FEE',-0.1,T-3*H,'m0'),row('ABC-USDT','REALIZED_PNL',-7,T-2*H,'m1'),row('ABC-USDT','TRADING_FEE',-0.2,T-2*H,'m2')];
 const groups=[{list:[copyTrade],origin:'copy'}],opts={now:T,coverageStart:T-20*D,settleMs:30*M};
 const recs=reconcileMissing(rows,{groups,...opts});
 assert.equal(recs.length,1);assert.deepEqual(recs[0].incomeIds,['m0','m1','m2'],'the stray fee before the copy trade stays out');
 assert.equal(recs[0].openedAt,T-3*H);assert.equal(recs[0].netUSD,-7.3);
 const before=attributeIncome(rows,{groups,...opts}),after=attributeIncome(rows,{groups:[...groups,{list:recs,origin:'manual'}],...opts});
 assert.equal(after.copy.netUSD,before.copy.netUSD,'the copy trade keeps its income');assert.equal(after.mixed.netUSD,0);
 assert.equal(after.unattributed.netUSD,-0.3,'the stray fee stays 미귀속, shown');
 // Free closes on both sides of a ledger trade, 20 minutes apart: two trades, not one across it.
 const mid={venueSymbol:'QQQ-USDT',symbol:'QQQUSDT',openedAt:T-3*H+5*M,closedAt:T-3*H+8*M,netSource:'EXCHANGE_FILLS',netUSD:1};
 const two=reconcileMissing([row('QQQ-USDT','REALIZED_PNL',2,T-3*H,'q1'),row('QQQ-USDT','REALIZED_PNL',3,T-3*H+20*M,'q2')],{groups:[{list:[mid],origin:'copy'}],...opts});
 assert.deepEqual(two.map(r=>r.incomeIds),[['q1'],['q2']]);
 // Closed 31 minutes ago with its closing fee 90 s later: not yet (the fee is inside the settle line); later, whole.
 const xyz=[row('XYZ-USDT','REALIZED_PNL',5,T-31*M,'x1'),row('XYZ-USDT','TRADING_FEE',-0.4,T-31*M+90000,'x2')];
 assert.equal(reconcileMissing(xyz,{...opts}).length,0);
 const late=reconcileMissing(xyz,{...opts,now:T+30*M});
 assert.equal(late.length,1);assert.equal(late[0].netUSD,4.6);assert.deepEqual(late[0].incomeIds,['x1','x2']);
});

