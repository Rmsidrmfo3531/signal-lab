// Results after fees and their owner on the real account (user 2026-11-30 16:53 "직접 거래 했고 진행", "진행").
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {ManualLedger} from '../manual_ledger.mjs';
import {tagOrigins} from '../venue_positions.mjs';
import {tradeNet,periodSummary,attributeIncome,reconcileMissing,ownerOf,FEE_RATES,coverageStart} from '../pnl_attribution.mjs';
import {COPY_MAX_CLOSED} from '../copy_executor.mjs';
import {MANUAL_MAX_CLOSED} from '../manual_ledger.mjs';
import {SCALP_MAX_CLOSED} from '../scalp_executor.mjs';
import {ledgerSummary} from '../reports_push.mjs';
import {formatDailyReport,formatPositionCell} from '../account_alerts.mjs';
import {buildCopyAnalytics} from '../copy_analytics.mjs';

const H=3600000,D=24*H;
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'sl-feepnl-'));
const btw=(o={})=>({symbol:'BTWUSDT',venueSymbol:'BTW-USDT',positionSide:'BOTH',direction:'SHORT',size:1100,avg:0.8,mark:0.8,unrealized:0,leverage:2,marginMode:'CROSSED',...o});
const snap=(at,rows,copy=[])=>({venuePositions:tagOrigins(rows,copy),venuePositionsAt:at,venuePositionsError:null});
function clock(t0=1_795_579_400_070){let t=t0;return {now:()=>t,add:ms=>{t+=ms;return t}}}
// BingX income, refusing a window longer than 7 days (as a long position's window would be).
function incomeClient(rows){const calls=[];return {calls,rows,income:async q=>{calls.push(q);
 if(q.endTime-q.startTime>7*D)throw Object.assign(Error('window'),{code:'INCOME_WINDOW_TOO_LONG'});
 return rows.filter(r=>(!q.symbol||r.symbol===q.symbol)&&r.time>=q.startTime&&r.time<=q.endTime)}}}

test('BTW pattern: a manual SHORT reduced at a loss 3 times and added to, never flat, carries its realized loss while open and settles it all at the close',async()=>{
 const dir=tmp(),c=clock(),inc=incomeClient([]),m=new ManualLedger({directory:dir,client:inc,now:c.now});
 m.observe(snap(c.now(),[]));
 const t1=c.add(15000);m.observe(snap(t1,[btw()]));const t2=c.add(15000);m.observe(snap(t2,[btw()]));
 assert.equal(m.status().open.length,1);
 const rows=inc.rows,add=(type,income,time,id)=>rows.push({symbol:'BTW-USDT',incomeType:type,income:String(income),time,tranId:id});
 add('TRADING_FEE',-0.44,t1-2000,'f0');
 // Day 1..9: adds as the price rises, three reductions at a loss, funding; the position never goes to 0.
 let size=1100,avg=0.8,n=0;
 const step=async(newSize,newAvg,mark,dt)=>{const at=c.add(dt);m.observe(snap(at,[btw({size:newSize,avg:newAvg,mark})]));const at2=c.add(15000);m.observe(snap(at2,[btw({size:newSize,avg:newAvg,mark})]));size=newSize;avg=newAvg;return at};
 let at=await step(2200,0.85,0.9,1*D);add('TRADING_FEE',-0.5,at-3000,'f'+ ++n);
 at=await step(1500,0.85,0.95,1*D);add('REALIZED_PNL',-70,at-3000,'r1');add('TRADING_FEE',-0.36,at-3000,'f'+ ++n);
 at=await step(3000,0.93,1.0,2*D);add('TRADING_FEE',-0.75,at-3000,'f'+ ++n);add('FUNDING_FEE',1.2,at-H,'u1');
 at=await step(1000,0.93,1.3,1*D);add('REALIZED_PNL',-740,at-3000,'r2');add('TRADING_FEE',-0.65,at-3000,'f'+ ++n);
 at=await step(2500,1.1,1.25,2*D);add('TRADING_FEE',-0.9,at-3000,'f'+ ++n);
 at=await step(1200,1.1,1.4,1*D);add('REALIZED_PNL',-390,at-3000,'r3');add('TRADING_FEE',-0.84,at-3000,'f'+ ++n);
 // Before the fix nothing showed this: the record is open, no close, no result.
 assert.equal(m.status().closed.length,0,'the trade is not lost: it is the one open record');
 assert.equal(m.status().open[0].reduces,3);assert.equal(m.status().open[0].adds,3);
 c.add(60000);await m.settle();await m.settle();
 const o=m.status().open[0];
 assert.equal(o.realizedOpen.source,'EXCHANGE');assert.equal(o.realizedOpen.closes,3);
 assert.equal(o.realizedOpen.pnlUSD,-1200);assert.equal(o.realizedOpen.fundingUSD,1.2);
 assert.equal(o.realizedOpen.feeUSD,-4.44);assert.equal(o.realizedOpen.netUSD,-1203.24);
 assert.ok(inc.calls.every(q=>q.endTime-q.startTime<=7*D),'income read in pieces of at most 7 days');
 // The period card gives every BTW row to the manual side (open part shown), nothing unattributed.
 const groups=[{list:[...m.store.closed,...Object.values(m.store.positions)],origin:'manual'}];
 const ps=periodSummary({rows,groups,now:c.now(),since:t1-D,coverageStart:t1-D});
 const p=ps.periods[0];
 assert.equal(p.exchange.netUSD,-1203.24);assert.equal(p.manual.netUSD,-1203.24);assert.equal(p.manual.openRealizedUSD,-1203.24);
 assert.equal(p.unattributed.netUSD,0);assert.equal(p.reconciles,true);
 // The report shows it on the open row.
 const rep=ledgerSummary(m.store);assert.equal(rep.open[0].realizedOpenUSD,-1203.24);assert.equal(rep.open[0].realizedOpenCloses,3);
 // Final close (9 days after the open): settled from the whole window, read in pieces.
 const gone=c.add(D);m.observe(snap(gone,[]));c.add(15000);m.observe(snap(c.now(),[]));
 add('REALIZED_PNL',-60,gone-4000,'r4');add('TRADING_FEE',-0.8,gone-4000,'f'+ ++n);
 c.add(30000);await m.settle();
 const x=m.status().closed[0];
 assert.equal(x.netSource,'EXCHANGE');assert.equal(x.netUSD,-1264.04);assert.equal(x.pnlUSD,-1260);
 assert.ok(gone-t1>7*D,'the window is longer than one income read');
 assert.ok(inc.calls.every(q=>q.endTime-q.startTime<=7*D));
 fs.rmSync(dir,{recursive:true,force:true});
});

test('reconcile: income no ledger covers becomes EXCHANGE_RECONCILE manual trades; covered, too recent or pre-ledger rows do not; never twice',()=>{
 const T=1_796_000_000_000,row=(symbol,type,income,time,id)=>({symbol,incomeType:type,income:String(income),time,tranId:id});
 const rows=[
  row('BTW-USDT','REALIZED_PNL',-24.9,T-40*D,'old'),                  // before the ledgers existed
  row('ABC-USDT','TRADING_FEE',-0.3,T-5*H,'a0'),row('ABC-USDT','REALIZED_PNL',12,T-4*H,'a1'),row('ABC-USDT','REALIZED_PNL',3,T-4*H+10*60000,'a2'),
  row('ABC-USDT','TRADING_FEE',-0.4,T-4*H+10*60000,'a3'),
  row('ABC-USDT','REALIZED_PNL',-5,T-H,'b1'),row('ABC-USDT','TRADING_FEE',-0.2,T-H,'b2'),      // a second trade (gap > 30 min)
  row('ETH-USDT','REALIZED_PNL',7,T-3*H,'e1'),                         // inside a copy trade
  row('XYZ-USDT','REALIZED_PNL',2,T-5*60000,'z1'),                     // too recent
 ];
 const groups=[{list:[{venueSymbol:'ETH-USDT',symbol:'ETHUSDT',openedAt:T-4*H,closedAt:T-3*H+1000,netSource:'EXCHANGE_FILLS',netUSD:7}],origin:'copy'}];
 const recs=reconcileMissing(rows,{groups,now:T,coverageStart:T-10*D});
 assert.equal(recs.length,2);
 assert.deepEqual(recs.map(r=>[r.symbol,r.netSource,r.origin,r.closes,r.netUSD]),[['ABCUSDT','EXCHANGE_RECONCILE','manual',2,14.3],['ABCUSDT','EXCHANGE_RECONCILE','manual',1,-5.2]]);
 assert.deepEqual(recs[0].incomeIds,['a0','a1','a2','a3']);assert.equal(recs[0].feeUSD,-0.7);
 const m=new ManualLedger({now:()=>T});
 assert.equal(m.addReconciled(recs),2);assert.equal(m.addReconciled(recs),0,'the same records again: nothing');
 assert.equal(m.addReconciled(reconcileMissing(rows,{groups,now:T,coverageStart:T-10*D}).map(r=>({...r,id:r.id+'x'}))),0,'claimed income rows are never used twice');
 const st=m.status();assert.equal(st.closed.length,2);assert.equal(st.netUSD,9.1);assert.equal(st.closed[0].netSource,'EXCHANGE_RECONCILE');
 // Once in the ledger, the rows are covered: nothing more to rebuild.
 const after=reconcileMissing(rows,{groups:[...groups,{list:m.store.closed,origin:'manual'}],now:T,coverageStart:T-10*D});
 assert.equal(after.length,0);
 // The report counts them as settled.
 const rep=ledgerSummary(m.store);assert.equal(rep.settled,2);assert.equal(rep.trades[0].netSource,'EXCHANGE_RECONCILE');assert.equal(rep.trades[0].feeUSD,-0.7);
});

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

test('attribution: manual-linked copy record is manual, a shared lane is mixed, the rest unattributed with its reason, and it all adds up to BingX',()=>{
 const T=1_796_020_000_000,row=(symbol,type,income,time,id)=>({symbol,incomeType:type,income:String(income),time,tranId:id});
 // 11-30 pattern: manual BTC LONG opened 11:53, the copy linked it 11:56 (ratio follow) and it closed at 15:00 for -317.
 const linked={symbol:'BTCUSDT',venueSymbol:'BTC-USDT',direction:'LONG',manualLinked:true,manualOpenedAt:T-3*H-180000,openedAt:T-3*H,closedAt:T,
  netSource:'EXCHANGE_FILLS',netUSD:-317.08,pnlUSD:-240,feeUSD:-77.08,adds:0};
 const copyOwn={symbol:'ETHUSDT',venueSymbol:'ETH-USDT',direction:'LONG',openedAt:T-2*H,closedAt:T-H,netSource:'EXCHANGE_FILLS',netUSD:5,pnlUSD:5.5,feeUSD:-0.5};
 const shared={symbol:'SOLUSDT',venueSymbol:'SOL-USDT',direction:'LONG',openedAt:T-2*H,closedAt:T-H,netSource:'EXCHANGE_FILLS',netUSD:9,manualQtyMax:3};
 const rows=[
  row('BTC-USDT','TRADING_FEE',-38.5,T-3*H-170000,'b0'),row('BTC-USDT','REALIZED_PNL',-240,T-1000,'b1'),row('BTC-USDT','TRADING_FEE',-38.58,T-1000,'b2'),
  row('ETH-USDT','TRADING_FEE',-0.25,T-2*H+500,'e0'),row('ETH-USDT','REALIZED_PNL',5.5,T-H-500,'e1'),row('ETH-USDT','TRADING_FEE',-0.25,T-H-500,'e2'),
  row('SOL-USDT','REALIZED_PNL',11,T-H-500,'s1'),
  row('BTW-USDT','REALIZED_PNL',-24.9,T-20*D,'w1'),row('DOGE-USDT','REALIZED_PNL',-3,T-5*H,'d1'),
  row('ETH-USDT','TRANSFER',1000,T-5*H,'t1'),
 ];
 assert.equal(ownerOf(linked,'copy'),'manual');assert.equal(ownerOf(copyOwn,'copy'),'copy');
 const groups=[{list:[linked,copyOwn,shared],origin:'copy'},{list:[],origin:'manual'}];
 const a=attributeIncome(rows,{groups,now:T+60000,coverageStart:T-10*D});
 assert.equal(a.exchange.netUSD,-328.98,'transfers are not trading');
 assert.equal(a.manual.netUSD,-317.08);assert.equal(a.manual.feeUSD,-77.08);
 assert.equal(a.copy.netUSD,5);assert.equal(a.copy.feeUSD,-0.5);
 assert.equal(a.mixed.netUSD,11);
 assert.equal(a.unattributed.netUSD,-27.9);assert.deepEqual(a.unattributed.reasons,{BEFORE_LEDGER:-24.9,NO_LEDGER:-3});
 const total=a.copy.netUSD+a.manual.netUSD+a.mixed.netUSD+a.scalp.netUSD+a.unattributed.netUSD;
 assert.ok(Math.abs(total-a.exchange.netUSD)<1e-9,'the sides add up to the exchange total');
 // Period card: since + last 7 days.
 const ps=periodSummary({rows,groups,now:T+60000,since:T-30*D,coverageStart:T-10*D,incomeAt:T});
 assert.deepEqual(ps.periods.map(p=>p.key),['since','7d']);
 assert.ok(ps.periods.every(p=>p.reconciles));
 assert.equal(ps.periods[0].unattributed.netUSD,-27.9);assert.equal(ps.periods[1].unattributed.netUSD,-3,'the 20-day-old row is outside the last 7 days');
 assert.equal(ps.periods[0].ledger.manual.linked,1);assert.equal(ps.periods[0].ledger.copy.trades,2);
 // The copy ledger report keeps the record but says it is manual.
 const rep=ledgerSummary({closed:[linked,copyOwn]});
 assert.equal(rep.manualLinked.trades,1);assert.equal(rep.manualLinked.netUSD,-317.08);assert.equal(rep.copyOnlyNetUSD,5);
 assert.equal(rep.trades.find(t=>t.symbol==='BTCUSDT').attribution,'manual');assert.equal(rep.trades.find(t=>t.symbol==='ETHUSDT').attribution,undefined);
 // Analytics by origin: linked counted as 수동.
 const an=buildCopyAnalytics({copyClosed:[linked,copyOwn]});
 assert.equal(an.byOrigin.find(x=>x.key==='manual').trades,1);assert.equal(an.byOrigin.find(x=>x.key==='copy').trades,1);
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
 assert.match(formatPositionCell({symbol:'BTWUSDT',direction:'SHORT',unrealized:-360,realizedOpen:{netUSD:-1203.24,closes:3}}),/실현 −\$1203\.24 \(수수료 포함\)/);
});

test('open manual realizedOpen: no figure while a copy record (other hedge lane) of the same coin shares the window (review 2026-11-30)',async()=>{
 const dir=tmp(),c=clock(),inc=incomeClient([]);
 const copy=[];
 const m=new ManualLedger({directory:dir,client:inc,now:c.now,copyRecords:()=>copy});
 const pos=(o={})=>({symbol:'BTCUSDT',venueSymbol:'BTC-USDT',positionSide:'SHORT',direction:'SHORT',size:1,avg:90000,mark:90000,unrealized:0,leverage:5,marginMode:'CROSSED',...o});
 m.observe(snap(c.now(),[]));
 const t1=c.add(15000);m.observe(snap(t1,[pos()]));c.add(15000);m.observe(snap(c.now(),[pos()]));
 assert.equal(m.status().open.length,1);
 // Alone on the coin: its own partial close shows.
 inc.rows.push({symbol:'BTC-USDT',incomeType:'REALIZED_PNL',income:'-12',time:c.now()-1000,tranId:'own1'},{symbol:'BTC-USDT',incomeType:'TRADING_FEE',income:'-0.5',time:c.now()-1000,tranId:'own2'});
 c.add(6*60000);await m.settle();
 assert.equal(m.status().open[0].realizedOpen.netUSD,-12.5);
 // The copy opens a LONG on the other lane and the trader cuts it: +250 realized on the same contract.
 copy.push({venueSymbol:'BTC-USDT',symbol:'BTCUSDT',direction:'LONG',openedAt:c.now(),status:'OPEN'});
 inc.rows.push({symbol:'BTC-USDT',incomeType:'REALIZED_PNL',income:'250',time:c.now()+60000,tranId:'cp1'},{symbol:'BTC-USDT',incomeType:'TRADING_FEE',income:'-4',time:c.now()+60000,tranId:'cp2'});
 c.add(6*60000);const calls=inc.calls.length;await m.settle();
 const ro=m.status().open[0].realizedOpen;
 assert.equal(ro.netUSD,null,'the copy LONG partial close is not shown as the manual SHORT realized');
 assert.equal(ro.mixed,'MIXED_WITH_COPY');assert.equal(inc.calls.length,calls,'nothing read for a figure that cannot be told apart');
 assert.equal(ledgerSummary(m.store).open[0].realizedOpenUSD,undefined);
 assert.doesNotMatch(formatPositionCell({symbol:'BTCUSDT',direction:'SHORT',unrealized:0,realizedOpen:ro}),/실현/);
 fs.rmSync(dir,{recursive:true,force:true});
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

test('a ledger full to its file cap has dropped its oldest closes: their income is BEFORE_LEDGER, never a rebuilt manual trade; archived copy closes keep theirs (review 2026-11-30)',()=>{
 const T=1_796_000_000_000,M=60000,row=(symbol,type,income,time,id)=>({symbol,incomeType:type,income:String(income),time,tranId:id});
 assert.deepEqual([COPY_MAX_CLOSED,MANUAL_MAX_CLOSED,SCALP_MAX_CLOSED],[2000,1000,300],'the caps the server passes');
 // The copy ledger is full: its oldest kept close is 1 day ago, while a long hold it still keeps opened 3 days ago.
 const kept=Array.from({length:4},(_,i)=>({venueSymbol:'ETH-USDT',symbol:'ETHUSDT',openedAt:T-3*D+i,closedAt:T-D+i*M,netSource:'EXCHANGE_FILLS',netUSD:1}));
 // A SOL copy trade 2 days ago was dropped from the file; its income is still on BingX.
 const rows=[row('SOL-USDT','TRADING_FEE',-0.5,T-2*D,'s0'),row('SOL-USDT','REALIZED_PNL',40,T-2*D+H,'s1'),row('SOL-USDT','TRADING_FEE',-0.5,T-2*D+H,'s2')];
 const groups=[{list:kept,origin:'copy'}];
 const notFull=coverageStart([{start:T-3*D,closed:kept,cap:5},{start:T-10*D,closed:[],cap:1000}]);
 assert.equal(notFull,T-3*D,'below its cap a ledger is bounded by its first record and the manual ledger start only');
 assert.equal(reconcileMissing(rows,{groups,now:T,coverageStart:notFull,settleMs:30*M}).length,1,'(what the dropped trade would become)');
 const full=coverageStart([{start:T-3*D,closed:kept,cap:4},{start:T-10*D,closed:[],cap:1000}]);
 assert.equal(full,T-D+120000,'full: the earliest kept close + 2 min');
 assert.equal(reconcileMissing(rows,{groups,now:T,coverageStart:full,settleMs:30*M}).length,0,'the dropped copy trade is not rebuilt as manual');
 const a=attributeIncome(rows,{groups,now:T,coverageStart:full});
 assert.deepEqual(a.unattributed.reasons,{BEFORE_LEDGER:39},'shown as before the ledger, with its amount');
 assert.equal(coverageStart([{closed:[],cap:300}]),null);
 // An archived copy close (kept for attribution) still holds its income: copy, never rebuilt.
 const archived={venueSymbol:'ARC-USDT',symbol:'ARCUSDT',openedAt:T-5*H,closedAt:T-4*H,netSource:'ESTIMATE_BEFORE_FEES',netUSD:-2,archivedFromHistory:true};
 const arc=[row('ARC-USDT','REALIZED_PNL',-2,T-4*H-1000,'a1'),row('ARC-USDT','TRADING_FEE',-0.1,T-4*H-1000,'a2')];
 assert.equal(attributeIncome(arc,{groups:[{list:[archived],origin:'copy'}],now:T,coverageStart:T-D}).copy.netUSD,-2.1);
 assert.equal(reconcileMissing(arc,{groups:[{list:[archived],origin:'copy'}],now:T,coverageStart:T-D}).length,0);
 assert.equal(periodSummary({rows:arc,groups:[{list:[archived],origin:'copy'}],now:T,since:T-D}).periods[0].ledger.copy.trades,0,'still out of the trade counts');
});

test('a round trip already rebuilt from income (no direction) is not recorded again from fills (review 2026-11-30)',async()=>{
 const c=clock(),start=c.now();
 const fill=(tradeId,side,time,realizedPnl=0)=>({tradeId,orderId:tradeId,symbol:'BTC-USDT',side,qty:2,price:10,fee:-.1,realizedPnl,time:start+time,positionSide:'BOTH'});
 const m=new ManualLedger({now:c.now,client:{fillOrders:async()=>[fill('1','BUY',1000),fill('2','SELL',2000,2)]}});
 // The fill scan was late (its API failing); the income reconcile rebuilt the same round trip first.
 assert.equal(m.addReconciled([{id:'reconcile:x',origin:'manual',symbol:'BTCUSDT',venueSymbol:'BTC-USDT',direction:null,openedAt:start+1000,closedAt:start+2000,
  pnlUSD:2,feeUSD:-0.2,fundingUSD:0,netUSD:1.8,incomeIds:['i1','i2','i3']}]),1);
 m.observe(snap(start,[btw({symbol:'ETHUSDT',venueSymbol:'ETH-USDT',positionSide:'BOTH',direction:'LONG'})]));m.observe(snap(c.add(15000),[]));
 c.add(45000);await m.recoverFastTrades();await m.recoverFastTrades();
 assert.deepEqual(m.status().closed.filter(t=>t.venueSymbol==='BTC-USDT').map(t=>t.netSource),['EXCHANGE_RECONCILE'],'one record, not two');
});
