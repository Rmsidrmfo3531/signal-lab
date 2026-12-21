import test from 'node:test';
import assert from 'node:assert/strict';
import {gatePositionRows,gateSummaryFigures,gateTickerMarks} from '../gate_position_actions.mjs';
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
