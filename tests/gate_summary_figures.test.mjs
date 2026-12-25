import test from 'node:test';
import assert from 'node:assert/strict';
import {gatePositionRows,gateSummaryFigures,gateTickerMarks,splitWeakShare} from '../gate_position_actions.mjs';
import {formatPositionsSummary} from '../account_alerts.mjs';

// Gate.io adapter rows (GateScalpAdapter #normPosition) as read 2026-12-12 20:33:57 KST, BTC long 80x cross (manual).
const btcRow={symbol:'BTC-USDT',positionSide:'LONG',positionAmt:'0.1502',avgPrice:'47530',markPrice:'47723.3',unrealizedProfit:'29.03',margin:'0',gateInitialMargin:'94.98',leverage:80};

test('Gate position summary: ROI on the margin Gate.io states (its app: 29.46 on 94.98 = 31.0 %), not entry value / leverage (32.5 %)',()=>{
 const [p]=gatePositionRows([btcRow]);
 assert.equal(p.venueMargin,94.98);
 const [s]=gateSummaryFigures([p],gateTickerMarks([{contract:'BTC_USDT',mark_price:'47725.9',last:'47723.3'}]));
 assert.equal(s.mark,47725.9);
 assert.ok(Math.abs(s.unrealized-0.1502*(47725.9-47530))<1e-6);
 assert.ok(Math.abs(s.roePct-s.unrealized/94.98*100)<1e-9);
 const text=formatPositionsSummary([s],{layout:'stacked'});
 assert.match(text,/BTCUSDT 롱<\/b>  <b>\+\$29\.42<\/b> \(\+31\.0%\)/);
 assert.match(text,/현재가 \$47,725\.9/);
 // the row the scalp and the manual ledger read is unchanged
 assert.equal(p.mark,47723.3);assert.equal(p.unrealized,29.03);
});

test('Gate position summary: a short gains as the mark falls; no fresh mark keeps the venue figures; no stated margin keeps the old ROI',()=>{
 const [p]=gatePositionRows([{symbol:'Q-USDT',positionSide:'SHORT',positionAmt:'1000',avgPrice:'0.0242128',markPrice:'0.024451',unrealizedProfit:'-0.24',margin:'0',gateInitialMargin:'0',leverage:10}]);
 assert.equal(p.venueMargin,null);
 const [a]=gateSummaryFigures([p],new Map([['Q-USDT',0.024]]));
 assert.ok(Math.abs(a.unrealized-1000*(0.0242128-0.024))<1e-9);
 assert.ok(Math.abs(a.roePct-a.unrealized/(1000*0.0242128/10)*100)<1e-6);
 const [b]=gateSummaryFigures([p],new Map());
 assert.equal(b.unrealized,-0.24);assert.equal(b.mark,0.024451);assert.equal(b.roePct,p.roePct);
});

test('Gate position summary (stacked): shows total margin and scale-in (추매) margin from ladder fills',async()=>{
 const {tagOrigins}=await import('../venue_positions.mjs');
 const skyRow={symbol:'SKYAI-USDT',positionSide:'LONG',positionAmt:'21460',avgPrice:'0.104542',markPrice:'0.10411',unrealizedProfit:'-9.20',margin:'0',gateInitialMargin:'224.39',leverage:10};
 const [skyVenue]=gatePositionRows([skyRow]);
 // 1/4 step (no scale-in yet)
 const [sky1]=tagOrigins([skyVenue],[],[{
  status:'OPEN',symbol:'SKYAIUSDT',venueSymbol:'SKYAI-USDT',direction:'LONG',leverage:10,initialMarginUSD:224.39,
  ladder:{filled:1,units:[1,1,2,4],fills:[{step:1,qty:21460,price:0.104542}],tpPrice:0.10555},
 }]);
 assert.equal(sky1.scalpLadder.addMarginUSD,0);
 const text1=formatPositionsSummary(gateSummaryFigures([sky1]),{layout:'stacked',dailyPnlUSD:96.3});
 assert.match(text1,/총 증거금 <b>\$224\.39<\/b>/);
 assert.doesNotMatch(text1,/총 증거금 <b>\$224\.39<\/b> \(추매/);
 assert.match(text1,/증거금 <b>\$224\.39<\/b> · 추매 <b>\$0\.00<\/b>/);

 // 2/4 step (after scale-in of $200 margin) + manual BTC position ($94.98)
 const sky2Venue={...skyVenue,venueMargin:424.39,margin:424.39,initialMargin:424.39};
 const [sky2]=tagOrigins([sky2Venue],[],[{
  status:'OPEN',symbol:'SKYAIUSDT',venueSymbol:'SKYAI-USDT',direction:'LONG',leverage:10,initialMarginUSD:224.39,
  ladder:{filled:2,units:[1,1,2,4],fills:[{step:1,qty:21460,price:0.104542},{step:2,qty:20000,price:0.1}],tpPrice:0.103},
 }]);
 assert.equal(sky2.scalpLadder.addMarginUSD,200);
 const [btc]=tagOrigins(gatePositionRows([btcRow]),[],[]);
 const text2=formatPositionsSummary(gateSummaryFigures([sky2,btc]),{layout:'stacked',dailyPnlUSD:96.3});
 assert.match(text2,/포지션 2개<\/b> \(단타 1 · 수동 1\)/);
 assert.match(text2,/총 증거금 <b>\$519\.37<\/b> \(추매 <b>\$200\.00<\/b> · 수동 <b>\$94\.98<\/b>\)/);
 assert.match(text2,/증거금 <b>\$424\.39<\/b> · 추매 <b>\$200\.00<\/b>/);
 assert.match(text2,/증거금 <b>\$94\.98<\/b>(?! · 추매)/);
 assert.match(text2,/✋ <b>수동 매매<\/b>/);

 // Mixed scalp + manual on the same lane
 const [skyMixed]=tagOrigins([sky2Venue],[],[{
  status:'OPEN',symbol:'SKYAIUSDT',venueSymbol:'SKYAI-USDT',direction:'LONG',leverage:10,initialMarginUSD:224.39,manualQty:10000,
  ladder:{filled:2,units:[1,1,2,4],fills:[{step:1,qty:21460,price:0.104542},{step:2,qty:20000,price:0.1}],tpPrice:0.103},
 }]);
 const text3=formatPositionsSummary(gateSummaryFigures([skyMixed]),{layout:'stacked'});
 assert.match(text3,/✋ <b>수동 혼합<\/b> · 수동 증거금 <b>\$104\.54<\/b>/);
 assert.match(text3,/총 증거금 <b>\$424\.39<\/b> \(추매 <b>\$200\.00<\/b> · 수동 <b>\$104\.54<\/b>\)/);
});

// 처진 알트 숏 in the summary (Sung 2026-12-25 17:16 / 17:17 KST).
const plain=t=>t.replace(/<[^>]+>/g,'');
const weak=(symbol,venueMargin,{avg=2,mark=2.1,size=100,direction='SHORT'}={})=>({symbol,direction,origin:'weak',size,avg,mark,venueMargin});
test('처진 알트 숏: every coin has result, prices and margin; the same margin is said once; BTC says it is the pair',()=>{
 const rows=[weak('AAAUSDT',32.41),weak('BBBUSDT',32.7,{mark:1.9}),weak('CCCUSDT',32.5),weak('DDDUSDT',64.8),weak('EEEUSDT',64.8),weak('FFFUSDT',27.76),
  weak('BTCUSDT',39.76,{avg:49931,mark:49868.97,size:.0637,direction:'LONG'}),
  {symbol:'NVDAUSDT',direction:'SHORT',origin:'manual',size:14,avg:139.674,mark:140.59,venueMargin:199.44}];
 const text=plain(formatPositionsSummary(gateSummaryFigures(rows,new Map(rows.map(r=>[r.symbol,r.mark]))),{layout:'stacked'})),blocks=text.split('\n\n');
 assert.match(blocks[0],/^💼 포지션 8개 \(수동 1\)\n/);assert.match(blocks[0],/총 증거금 \$494\.17 \(수동 \$199\.44\)/);
 assert.match(blocks[1],/NVDAUSDT 숏[\s\S]*✋ 수동 매매$/,'by hand first');
 assert.equal(blocks[2],'📉 처진 알트 숏 6개 + BTC 롱\n미실현 −$43.95 · 증거금 $294.73');
 assert.equal(blocks[3],['▪️ 증거금 각 $32.41~$32.70 (3개)','🟢 BBBUSDT 숏  +$10.00 (+30.6%)','현재 $1.9 · 진입 $2','🔴 AAAUSDT 숏  −$10.00 (−30.9%)','현재 $2.1 · 진입 $2','🔴 CCCUSDT 숏  −$10.00 (−30.8%)','현재 $2.1 · 진입 $2'].join('\n'));
 assert.match(blocks[4],/^▪️ 증거금 각 \$64\.80 \(2개\)\n🔴 DDDUSDT[\s\S]*EEEUSDT/);
 assert.equal(blocks[5],'🔴 FFFUSDT 숏  −$10.00 (−36.0%)\n현재 $2.1 · 진입 $2\n증거금 $27.76');
 assert.equal(blocks[6],'🔴 BTCUSDT 롱  −$3.95 (−9.9%)\n현재 $49,869 · 진입 $49,931\n증거금 $39.76\n📉 처진 알트 숏의 짝 (자동 매매)');
 assert.equal(blocks.length,7);
});
test('처진 알트 숏: a row without figures leaves nothing broken; prices too wide for a phone take two lines; too long for one message: one line again',()=>{
 const text=plain(formatPositionsSummary([weak('AAAUSDT',null,{avg:null,mark:null}),weak('BBBUSDT',30,{avg:.000406743,mark:.000409812})],{layout:'stacked'}));
 assert.doesNotMatch(text,/undefined|NaN|null/);assert.match(text,/미실현 — · 증거금 \$30\.00/);assert.match(text,/⚪ AAAUSDT 숏$/m);assert.match(text,/현재 \$0\.000409812\n진입 \$0\.000406743\n증거금 \$30\.00/);
 const many=[...Array.from({length:44},(_,i)=>({symbol:`M${i}USDT`,direction:'LONG',origin:'manual',unrealized:1,avg:1,mark:1,venueMargin:5})),...Array.from({length:10},(_,i)=>({...weak(`W${i}USDT`,32),unrealized:-1}))];
 const long=formatPositionsSummary(many,{layout:'stacked'});assert.match(long,/M43USDT/);assert.match(long,/처진 알트 숏 10개<\/b> · 미실현 <b>−\$10\.00/);assert.doesNotMatch(long,/W3USDT/);
 assert.ok(formatPositionsSummary(many.slice(24),{layout:'stacked'}).length<4096);assert.match(formatPositionsSummary(many.slice(24),{layout:'stacked'}),/W3USDT/);
});
test('BTC held by hand on top of the BTC long of 처진 알트 숏 (one position at Gate.io) is shown as two, adding up to it',()=>{
 const own={symbol:'BTCUSDT',direction:'LONG',size:.06,avg:50000},row={symbol:'BTCUSDT',venueSymbol:'BTC-USDT',direction:'LONG',origin:'manual',size:.1,avg:49600,mark:49800,venueMargin:62,unrealized:20};
 const [a,b,...rest]=splitWeakShare([row],[null,own]);assert.equal(rest.length,0);
 assert.deepEqual([a.origin,b.origin],['weak','manual']);assert.ok(Math.abs(a.unrealized+12)<1e-9);assert.ok(Math.abs(b.unrealized-32)<1e-9);assert.ok(Math.abs(b.avg-49000)<1e-6);
 assert.ok(Math.abs(a.size+b.size-.1)<1e-12);assert.ok(Math.abs(a.venueMargin+b.venueMargin-62)<1e-9);assert.ok(Math.abs(a.roePct+12/37.2*100)<1e-9);
 assert.deepEqual(row.size,.1,'the row that is read elsewhere is unchanged');
 const text=plain(formatPositionsSummary([a,b],{layout:'stacked'}));assert.match(text,/포지션 2개 \(수동 1\)/);assert.match(text,/BTCUSDT 롱  \+\$32\.00[\s\S]*✋ 수동 매매[\s\S]*BTCUSDT 롱  −\$12\.00[\s\S]*처진 알트 숏의 짝/);
 // An average that cannot be right (part closed by hand): the venue's for both, the result by size.
 const [c,d]=splitWeakShare([{...row,size:.0601,avg:40000}],[own]);assert.equal(c.avg,40000);assert.equal(d.avg,40000);assert.ok(Math.abs(c.unrealized+d.unrealized-20)<1e-9);
 // Nothing to tell apart: the same rows.
 for(const r of [{...row,size:.06},{...row,origin:'weak'},{...row,origin:'scalp'},{...row,direction:'SHORT'},{...row,symbol:'ETHUSDT'},{...row,avg:null}])assert.deepEqual(splitWeakShare([r],[own]),[r]);
 assert.deepEqual(splitWeakShare(null,[own]),[]);
});
