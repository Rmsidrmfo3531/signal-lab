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
