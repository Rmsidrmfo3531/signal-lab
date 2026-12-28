import test from 'node:test';
import assert from 'node:assert/strict';
import {gatePositionRows,gateSummaryFigures,gateTickerMarks,splitWeakShare} from '../gate_position_actions.mjs';
import {formatPositionsSummary,formatWeakSummary} from '../account_alerts.mjs';

// Gate.io adapter rows (GateScalpAdapter #normPosition) as read 2026-12-12 20:33:57 KST, BTC long 80x cross (manual).
const btcRow={symbol:'BTC-USDT',positionSide:'LONG',positionAmt:'0.1502',avgPrice:'47530',markPrice:'47723.3',unrealizedProfit:'29.03',margin:'0',gateInitialMargin:'94.98',leverage:80};

test('Gate position summary: ROI on the margin of the entry price, as its app (29.46 shown as 31.15 %), not on the stated margin at the mark (31.02 %) nor entry value / leverage (32.5 %)',()=>{
 const [p]=gatePositionRows([btcRow]);
 assert.equal(p.venueMargin,94.98);assert.ok(Math.abs(p.roeMargin-.1502*47530*(1/80+.00075))<1e-9);
 // What the app showed for this position half a minute later: +29.46 and 31.15 % (both cut or rounded to two digits).
 assert.ok(29.455/p.roeMargin*100<31.15&&29.47/p.roeMargin*100>31.15);assert.ok(29.47/p.venueMargin*100<31.04);
 const [s]=gateSummaryFigures([p],gateTickerMarks([{contract:'BTC_USDT',mark_price:'47725.9',last:'47723.3'}]));
 assert.equal(s.mark,47725.9);
 assert.ok(Math.abs(s.unrealized-0.1502*(47725.9-47530))<1e-6);
 assert.ok(Math.abs(s.roePct-s.unrealized/p.roeMargin*100)<1e-9);
 const text=formatPositionsSummary([s],{layout:'stacked'});
 assert.match(text,/BTCUSDT 롱<\/b>  <b>\+\$29\.42<\/b> \(\+31\.1%\)/);assert.match(text.replace(/<[^>]+>/g,''),/증거금 \$94\.98/,'the margin line keeps what Gate.io states');
 assert.match(text,/현재가 \$47,725\.9/);
 // the row the scalp and the manual ledger read is unchanged
 assert.equal(p.mark,47723.3);assert.equal(p.unrealized,29.03);
});

test('Gate position summary: a short gains as the mark falls; no fresh mark keeps the venue figures; no stated margin keeps the old ROI',()=>{
 const [p]=gatePositionRows([{symbol:'Q-USDT',positionSide:'SHORT',positionAmt:'1000',avgPrice:'0.0242128',markPrice:'0.024451',unrealizedProfit:'-0.24',margin:'0',gateInitialMargin:'0',leverage:10}]);
 assert.equal(p.venueMargin,null);
 const [a]=gateSummaryFigures([p],new Map([['Q-USDT',0.024]]));
 assert.ok(Math.abs(a.unrealized-1000*(0.0242128-0.024))<1e-9);
 const m=1000*0.0242128*(.1+.00075*1.1);assert.ok(Math.abs(a.roePct-a.unrealized/m*100)<1e-6);
 const [b]=gateSummaryFigures([p],new Map());
 assert.equal(b.unrealized,-0.24);assert.equal(b.mark,0.024451);assert.ok(Math.abs(b.roePct+.24/m*100)<1e-9);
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

// 처진 알트 숏 in a message of its own (Sung 2026-12-25 17:56 KST "처진 알트숏으로 통합해줘", 18:21 "−$10.08 (−5.1%) 이런식으로").
const plain=t=>t.replace(/<[^>]+>/g,'');
// 2026-12-28 14:08 "gate앱이랑 똑같이 해야지 수익률": the return is that of the app, as in the other summary.
test('처진 알트 숏: one list of coin, result and return on the margin, BTC on top, then best first; nothing broken without figures',()=>{
 const w=(symbol,mark,venueMargin,o={})=>({symbol,direction:'SHORT',origin:'weak',size:100,avg:2,mark,venueMargin,...o});
 const rows=[w('AAAUSDT',2.1,64.8),w('BBBUSDT',1.9,32.7),w('CCCUSDT',2.01,32.5),w('BTCUSDT',49868.97,39.76,{avg:49931,size:.0637,direction:'LONG'})];
 const text=plain(formatWeakSummary(gateSummaryFigures(rows,new Map(rows.map(r=>[r.symbol,r.mark])))));
 assert.equal(text,['📉 처진 알트 숏 3개 + BTC 롱','미실현 −$4.95 (−2.9%)','🔴 BTC  −$3.95 (−9.9%)','🟢 BBB  +$10.00 (+30.6%)','🔴 CCC  −$1.00 (−3.1%)','🔴 AAA  −$10.00 (−15.4%)'].join('\n'));
 assert.equal(plain(formatWeakSummary(gateSummaryFigures([w('AAAUSDT',null,null,{avg:null}),{...w('BBBUSDT',2,30),unrealized:-3}]))),'📉 처진 알트 숏 2개\n미실현 −$3.00\n🔴 BBB  −$3.00 (−10.0%)\n⚪ AAA  —');
 assert.equal(plain(formatWeakSummary([w('AAAUSDT',null,null)])),'📉 처진 알트 숏 1개\n⚪ AAA  —');
 // Cross margin as Gate.io states it shrinks as a short falls (mark value); the return does not run away with it. A fall of 16 % at ten times.
 const fell=(mark,o={})=>gateSummaryFigures(gatePositionRows([{symbol:'CCC-USDT',positionSide:'SHORT',positionAmt:'100',avgPrice:'2',markPrice:String(mark),unrealizedProfit:String((2-mark)*100),margin:'0',gateInitialMargin:String(100*mark*(.1+.00075*1.1)),leverage:10,...o}]));
 assert.match(plain(formatWeakSummary(fell(1.68))),/🟢 CCC  \+\$32\.00 \(\+158\.7%\)/);assert.ok(Math.abs(fell(1.68)[0].roeMargin-fell(1.2)[0].roeMargin)<1e-9);
 // Its price between the read and the send moves the result, not the margin. Isolated: Gate.io's own margin as it is. Without a price in the row: the stated one.
 const [sent]=gateSummaryFigures(fell(1.68),new Map([['CCC-USDT',1.6]]));assert.ok(Math.abs(sent.roePct-40/20.165*100)<1e-9);
 assert.equal(fell(1.68,{margin:'25',gateInitialMargin:'20.15'})[0].roeMargin,20.15);assert.equal(fell(1.68,{margin:'25',gateInitialMargin:'0'})[0].roeMargin,25);assert.equal(fell(1.68,{markPrice:'0',gateInitialMargin:'17'})[0].roeMargin,17);
 // The exit fee in it: of a short on the price of its bankruptcy (1 + 1 / leverage), of a long on its entry (gate.com help 22156).
 const at=(side,lev,o={})=>gatePositionRows([{symbol:'CCC-USDT',positionSide:side,positionAmt:'100',avgPrice:'2',markPrice:'2',unrealizedProfit:'0',margin:'0',gateInitialMargin:'0',leverage:lev,...o}])[0].roeMargin;
 for(const [side,lev,m] of [['SHORT',2,100.225],['SHORT',7,200/7+.15*8/7],['SHORT',10,20.165],['LONG',2,100.15],['LONG',10,20.15]])assert.ok(Math.abs(at(side,lev)-m)<1e-9,side+lev);
 // Leverage not known, or not the one behind the margin Gate.io states: that margin, moved to the entry price. A little apart (another moment): the formula.
 assert.equal(at('SHORT',0,{gateInitialMargin:'30',markPrice:'1.5'}),40);assert.equal(at('SHORT',10,{gateInitialMargin:'30',markPrice:'1.5'}),40);assert.ok(Math.abs(at('SHORT',10,{gateInitialMargin:'20.4'})-20.165)<1e-9);
 // What it made since it was turned on, below the open result; a loss of the whole is not hidden by open profits.
 assert.equal(plain(formatWeakSummary([{...w('BBBUSDT',1.9,30),unrealized:10}],{sinceUSD:-12.3456})),'📉 처진 알트 숏 1개\n미실현 +$10.00 (+33.3%)\n켠 뒤 손익 −$12.35 · 정리분·수수료·펀딩 포함\n🟢 BBB  +$10.00 (+33.3%)');
 for(const x of [null,undefined,NaN,'x'])assert.doesNotMatch(plain(formatWeakSummary([w('BBBUSDT',1.9,30)],{sinceUSD:x})),/켠 뒤/);
 // The other summary does not speak of it: count, margin and results are of what it lists.
 const hand={symbol:'NVDAUSDT',direction:'SHORT',origin:'manual',unrealized:-12.9,venueMargin:199.44};
 assert.doesNotMatch(formatPositionsSummary([hand],{layout:'stacked'}),/처진/);
 // But for its part of today's realized, which is of the whole account.
 const both=o=>plain(formatPositionsSummary([hand],{layout:'stacked',dailyPnlUSD:120,...o}));
 assert.match(both({weakDayUSD:-30.4567}),/\n오늘 실현 \+\$120\.00 \(처진 알트 숏 −\$30\.46 포함\)\n/);for(const v of [null,undefined,0,.004,NaN])assert.match(both({weakDayUSD:v}),/\n오늘 실현 \+\$120\.00\n/);
});
test('BTC held by hand on top of the BTC long of 처진 알트 숏 (one position at Gate.io) is shown as two, adding up to it',()=>{
 const own={symbol:'BTCUSDT',direction:'LONG',size:.06,avg:50000},row={symbol:'BTCUSDT',venueSymbol:'BTC-USDT',direction:'LONG',origin:'manual',size:.1,avg:49600,mark:49800,venueMargin:62,unrealized:20};
 const [a,b,...rest]=splitWeakShare([row],[null,own]);assert.equal(rest.length,0);
 assert.deepEqual([a.origin,b.origin],['weak','manual']);assert.ok(Math.abs(a.unrealized+12)<1e-9);assert.ok(Math.abs(b.unrealized-32)<1e-9);assert.ok(Math.abs(b.avg-49000)<1e-6);
 assert.ok(Math.abs(a.size+b.size-.1)<1e-12);assert.ok(Math.abs(a.venueMargin+b.venueMargin-62)<1e-9);assert.ok(Math.abs(a.roePct+12/37.2*100)<1e-9);
 assert.deepEqual(row.size,.1,'the row that is read elsewhere is unchanged');
 assert.match(plain(formatPositionsSummary([b],{layout:'stacked'})),/포지션 1개 \(수동 1\)[\s\S]*BTCUSDT 롱  \+\$32\.00[\s\S]*✋ 수동 매매/);assert.match(plain(formatWeakSummary([a])),/🔴 BTC  −\$12\.00 \(−32\.3%\)/);
 // Each on the margin of its own entry price.
 const [e,f]=splitWeakShare([{...row,roeMargin:62}],[own]);assert.ok(Math.abs(e.roeMargin-62*.06*50000/(.1*49600))<1e-9);assert.ok(Math.abs(e.roeMargin+f.roeMargin-62)<1e-9);assert.ok(Math.abs(e.roePct-e.unrealized/e.roeMargin*100)<1e-9);
 // An average that cannot be right (part closed by hand): the venue's for both, the result by size.
 const [c,d]=splitWeakShare([{...row,size:.0601,avg:40000}],[own]);assert.equal(c.avg,40000);assert.equal(d.avg,40000);assert.ok(Math.abs(c.unrealized+d.unrealized-20)<1e-9);
 // Nothing to tell apart: the same rows.
 for(const r of [{...row,size:.06},{...row,origin:'weak'},{...row,origin:'scalp'},{...row,direction:'SHORT'},{...row,symbol:'ETHUSDT'},{...row,avg:null}])assert.deepEqual(splitWeakShare([r],[own]),[r]);
 assert.deepEqual(splitWeakShare(null,[own]),[]);
});
