import test from 'node:test';
import assert from 'node:assert/strict';
import {realTradeMessage,entryFeeText} from '../live_telegram.mjs';

// user 2026-12-05 "여기에 수수료 비용도 적어줘": entry / add alerts carry the fee.
const base={type:'MANUAL_OPEN',symbol:'ETHUSDT',direction:'LONG',leverage:80,fromFills:true,size:2.74,fillPrice:1404.64,avg:1404.64,observedAt:Date.UTC(2026,11,5,0,43,52)};

test('entry alert shows the exchange fee from fills',()=>{
 const t=realTradeMessage({...base,feeUSD:-1.924357},{availableMargin:1029.7068}).text;
 assert.match(t,/증거금 약 48\.10892 USDT\n수수료 1\.9244 USDT \(거래소 체결\)\n가용 증거금/);
});
test('entry alert estimates the fee at 0.05% when fills carry none',()=>{
 const t=realTradeMessage(base,{availableMargin:1029.7068}).text;
 assert.match(t,/수수료 약 1\.9244 USDT \(추정 · 시장가 0\.05%\)/);
});
test('add alert shows the fee of that add; close alert unchanged',()=>{
 assert.match(realTradeMessage({...base,type:'MANUAL_ADD',from:1,to:3.74,positionAvg:1400,feeUSD:-0.5}).text,/수수료 0\.50 USDT \(거래소 체결\)/);
 const close=realTradeMessage({...base,type:'MANUAL_SETTLED',netSource:'EXCHANGE_FILLS',netUSD:-3,from:2.74,to:0,feeUSD:-2}).text;
 assert.doesNotMatch(close,/^수수료/m);
 assert.match(close,/수수료 포함/);
});
test('no fee line without a usable price or size',()=>{assert.equal(entryFeeText({fillPrice:0,size:1}),null)});
test('add alert shows updated position average (평단) for scalp, manual, and copy trades',()=>{
 const scalpAdd=realTradeMessage({...base,alertOrigin:'SCALP',type:'MANUAL_ADD',from:1,to:3.74,avg:1404.64,positionAvg:1400,feeUSD:-0.5},{availableMargin:850}).text;
 assert.match(scalpAdd,/추가 체결가 1,404\.64 USDT\n평단 1,400 USDT/);
 const manualAdd=realTradeMessage({...base,type:'MANUAL_ADD',from:1,to:3.74,avg:1404.64,positionAvg:1400,feeUSD:-0.5},{availableMargin:850}).text;
 assert.match(manualAdd,/추가 체결가 1,404\.64 USDT\n평단 1,400 USDT/);
 const copyAdd=realTradeMessage({...base,alertOrigin:'COPY',type:'MANUAL_ADD',from:1,to:3.74,fillPrice:1404.64,positionAvg:1400,feeUSD:-0.5},{availableMargin:850}).text;
 assert.match(copyAdd,/추매가 1,404\.64 USDT\n평단 1,400 USDT/);
});

