// The Telegram message of 처진 알트 숏 against what the server knows at the same moment (Sung 2026-12-28 13:23 KST "현재 텔레그램 매매 관련해서
// 포지션에 대한 정확한 정보가 오지 않는 것 같아 다시 한 번 체크해줘", 13:24 "처진 알트 숏"). A coin that had fallen by 40 % stood there with several
// hundred per cent, and the total was the open result only, where the page of the same server showed what it made since it was turned on.
// The returns are those of the Gate.io app (14:08 "gate앱이랑 똑같이 해야지 수익률"): a short of ten times that had fallen by 16 % stood there at
// about 159 %, not at the 189 % of the margin Gate.io states for a cross position, which follows the mark.
// Coins and figures here are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {runInNewContext} from 'node:vm';
import {AccountAlerts} from '../account_alerts.mjs';
import {gatePositionRows,gateSummaryFigures,splitWeakShare} from '../gate_position_actions.mjs';
import {summaryMarks} from '../gate_ticker_stream.mjs';
import {tagOrigins} from '../venue_positions.mjs';
import {GateWeakLive} from '../gate_weak_live.mjs';

const M=Date.UTC(2026,11,28,4,19,0); // 13:19:00 KST
// coin, entry, mark, coins held, leverage of its cross margin
const HELD=[['AAA',1,.6,300,7],['BBB',2,1.66,150,5],['CCC',.05,.042,6000,10],['DDD',.5,.425,600,6],['EEE',.0004,.00035,750000,10],
 ['FFF',.02,.018,15000,10],['GGG',.16,.148,2000,10],['HHH',.48,.456,625,10],['III',.0008,.000796,375000,10],['JJJ',.025,.027,12000,5]];
/** As the server has it: the adapter's row (cross: no margin of its own, the initial margin at the mark), then read as a position. */
const weakRow=([c,avg,mark,size,lev])=>({...gatePositionRows([{symbol:c+'-USDT',positionSide:'SHORT',positionAmt:String(size),avgPrice:String(avg),markPrice:String(mark),unrealizedProfit:String((avg-mark)*size),margin:'0',gateInitialMargin:String(mark*size*(1/lev+.00075*(1+1/lev))),leverage:lev}])[0],origin:'weak'});
const plain=t=>t.replace(/<[^>]+>/g,'');
/** A runner with the books of that minute. */
function runner({armedAt=M-5*86_400_000,realized=-100.25,openAtArm=0}={}){
 const r=new GateWeakLive({trade:{},contracts:()=>{},tickers:()=>{},klines:()=>{},now:()=>M});
 // Fees and funding of the open ones together: what is between their price result (+$348.00) and their net (+$326.50).
 Object.assign(r.state,{armedAt,realizedSinceArm:realized,openAtArm,days:{'2026-12-28':-2.5,'2026-12-27':-12.75},
  lanes:HELD.map(([c,avg,,size],i)=>({id:c,symbol:c+'USDT',contract:c+'_USDT',mult:1,qty:size,out:0,cost:avg*size,proceeds:0,feeIn:i?0:1.5,feeOut:0,funding:i?0:-20,openedAt:M-3*86_400_000}))});
 for(const [c,,mark] of HELD)r.marks.set(c+'_USDT',{mark,at:M});
 return r;
}
function job({weak,rows,byDay={'2026-12-28':-20}}){
 const src=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8'),start=src.indexOf('let gateSummaryBusy='),end=src.indexOf('\n };',src.indexOf('const gateSummaryJob=',start)),sent=[];
 const accountAlerts=new AccountAlerts({sendSummaryText:async t=>sent.push(t)});Object.assign(accountAlerts.store,{positionSummaryAlerts:true,positionSummaryMinDeltaUSD:0});
 const j=runInNewContext(src.slice(start,end+4)+'\ngateSummaryJob',{gateLive:{lastPositions:()=>null},gateSummaryFigures,splitWeakShare,tagOrigins,summaryMarks,scalpGateExec:null,gateWeakLive:weak,
  gateDailyPnl:{status:()=>({byDay})},gateTickerStream:null,gateSummaryLast:null,accountAlerts,checkGateAllClosed:async()=>{},console:{warn:(...a)=>{throw Error(a.join(' '))}}});
 return {sent,send:()=>j.send({rows,rest:new Map(),restAt:0,readAt:M-2500},{at:M,source:'FRESH'})};
}

test('the message: every coin with its result and return as in the Gate.io app, the open result, and what it made since it was turned on',async()=>{
 const {sent,send}=job({weak:runner(),rows:HELD.map(weakRow)});await send();
 assert.equal(sent.length,1);
 assert.equal(plain(sent[0]),['📉 처진 알트 숏 10개','미실현 +$348.00 (+87.6%)','켠 뒤 손익 +$226.25 · 정리분·수수료·펀딩 포함','🟢 AAA  +$120.00 (+278.3%)','🟢 CCC  +$48.00 (+158.7%)','🟢 EEE  +$37.50 (+124.0%)','🟢 FFF  +$30.00 (+99.2%)',
  '🟢 DDD  +$45.00 (+89.5%)','🟢 BBB  +$51.00 (+84.6%)','🟢 GGG  +$24.00 (+74.4%)','🟢 HHH  +$15.00 (+49.6%)','🟢 III  +$1.50 (+5.0%)','🔴 JJJ  −$24.00 (−39.8%)'].join('\n'));
});

test('beside a position by hand: two messages, and 오늘 실현 of the first says how much of it is of 처진 알트 숏',async()=>{
 const hand={symbol:'XYZUSDT',venueSymbol:'XYZ-USDT',direction:'SHORT',origin:'manual',avg:100,mark:101,size:20,unrealized:-20,margin:0,venueMargin:200};
 const {sent,send}=job({weak:runner(),rows:[hand,...HELD.map(weakRow)]});await send();
 assert.equal(sent.length,2);const [a,b]=sent.map(plain);
 assert.match(a,/^💼 포지션 1개 \(수동 1\)\n미실현 −\$20\.00\n오늘 실현 −\$20\.00 \(처진 알트 숏 −\$2\.50 포함\)\n오늘 합계 −\$40\.00\n/);assert.match(a,/XYZUSDT 숏  −\$20\.00 \(−10\.0%\)/,'by hand as the Gate.io app shows it, unchanged');
 assert.match(b,/^📉 처진 알트 숏 10개\n/);
});

test('since it was turned on: the figure of its page, at the prices of the message; without the runner the rest still goes out',async()=>{
 const r=runner();assert.equal(r.sinceArm(),r.status().sinceArmUSD);assert.equal(r.sinceArm(),226.25);assert.equal(r.dayUSD(M),-2.5);assert.equal(r.dayUSD(M-86_400_000),-12.75);assert.equal(r.dayUSD(M+86_400_000),null);
 // AAA a cent lower in the message than at the runner's last look: 300 coins, $3 more. A coin without a price keeps the runner's.
 assert.ok(Math.abs(r.sinceArm(s=>s==='AAAUSDT'?.59:null)-229.25)<1e-3);for(const bad of [0,NaN,'',undefined])assert.equal(r.sinceArm(()=>bad),226.25);
 assert.equal(runner({armedAt:null}).sinceArm(),null);
 const none=job({weak:null,rows:HELD.map(weakRow)});await none.send();assert.equal(none.sent.length,1);assert.doesNotMatch(none.sent[0],/켠 뒤/);
});

test('/pos: 처진 알트 숏 apart from the rest, with the same figures',async()=>{
 const ask=async snap=>plain(await new AccountAlerts({allowedChatId:'1',now:()=>M,getSnapshot:async()=>snap}).handleCommand('/pos','1',M));
 const hand={symbol:'XYZUSDT',direction:'SHORT',origin:'manual',avg:100,mark:101,size:20,unrealized:-20,venueMargin:200},weak=HELD.map(weakRow),dailyByDay={'2026-12-28':-20};
 const both=await ask({positions:[hand,...weak],dailyByDay,weakSinceUSD:226.25});
 assert.match(both,/^💼 포지션 \(1개\) · 합계 −\$20\.00\n📅 오늘 실현 −\$20\.00 · 미실현 포함 −\$40\.00\n/);assert.match(both,/\n\n📉 처진 알트 숏 10개\n미실현 \+\$348\.00 \(\+87\.6%\)\n켠 뒤 손익 \+\$226\.25/);assert.match(both,/AAA  \+\$120\.00 \(\+278\.3%\)/);
 const only=await ask({positions:weak,dailyByDay,weakSinceUSD:226.25});assert.match(only,/^📉 처진 알트 숏 10개\n/);assert.match(only,/\n\n📅 오늘 실현\(계좌 전체\) −\$20\.00$/);assert.doesNotMatch(only,/보유 중인 포지션이 없습니다/);
 assert.match(await ask({positions:[hand],dailyByDay}),/^💼 포지션 \(1개\)/);assert.match(await ask({positions:[],dailyByDay}),/보유 중인 포지션이 없습니다/);
});
