import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {ScalpExecutor,scalpExecConfig} from '../scalp_executor.mjs';
import {scanCoverageHTML,scalpScanStatusHTML} from '../public/live_control.js';

const I=300000,BUCKET=Math.floor(Date.parse('2026-12-11T03:00:00Z')/I),T0=BUCKET*I+5000;
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'cov-'));

function make(clock,{move=()=>0.5}={}){
 const syms=Array.from({length:30},(_,i)=>({symbol:`C${i}USDT`,venueSymbol:`C${i}-USDT`,quoteVolume:1e8-i*1e5}));
 const fetched=[];
 const ex=new ScalpExecutor({
  directory:tmp(),
  config:{...scalpExecConfig({SCALP_EXEC_MODE:'TESTNET',SCALP_UNIVERSE_SIZE:'30',SCALP_SCAN_MAX_SYMBOLS:'10'}),scanGapMs:0,klineGapMs:0},
  client:{mode:'TESTNET',positions:async()=>[],openOrders:async()=>[]},
  tickers:async()=>syms.map((s,i)=>({symbol:s.venueSymbol,lastPrice:'100',quoteVolume:String(s.quoteVolume),priceChangePercent:String(move(i))})),
  contracts:async()=>new Map(syms.map(s=>[s.symbol,{symbol:s.symbol,venueSymbol:s.venueSymbol,tickSize:'0.01',quantityStep:'0.01',minQuantityBase:0.01,minNotionalUSDT:2,tradable:true}])),
  candles:async sym=>{fetched.push(sym);return []},
  balance:async()=>({equity:3000,available:3000}),
  now:()=>clock.t,
 });
 return {ex,fetched};
}

test('오늘 검사한 종목: counts the coins read in 5m scans today, out of the scan list',async()=>{
 const clock={t:T0};
 let hot=new Set([0,1,2,3,4,5,6,7,8,9]);
 const {ex,fetched}=make(clock,{move:i=>hot.has(i)?12:0.5});
 assert.deepEqual({checked:ex.coverageStatus().checked,since:ex.coverageStatus().since},{checked:0,since:null});
 ex.arm();
 await ex.scan(clock.t);
 const first=new Set(fetched);
 let c=ex.coverageStatus();
 assert.equal(c.total,30);assert.equal(c.checked,first.size);assert.equal(c.since,T0);
 assert.equal(c.day,'2026-12-11');
 // Another scan picks other movers: the count grows, coins read twice count once.
 hot=new Set([20,21,22,23,24,25,26,27,28,29]);clock.t+=I;fetched.length=0;
 await ex.scan(clock.t);
 c=ex.coverageStatus();
 assert.equal(c.checked,new Set([...first,...fetched]).size);
 assert.ok(c.checked>first.size);
 assert.ok(c.checked<=c.total);
 assert.equal(ex.status().coverage.checked,c.checked,'status() carries the coverage');
 // A new KST day starts from zero.
 clock.t=Date.parse('2026-12-11T15:00:30Z');
 c=ex.coverageStatus();
 assert.deepEqual({day:c.day,checked:c.checked,since:c.since},{day:'2026-12-12',checked:0,since:null});
});

test('scanCoverageHTML shows checked/total, percent, start time and the unchecked count',()=>{
 const since=Date.parse('2026-12-11T00:05:00Z');
 const html=scanCoverageHTML({checked:310,total:622,since});
 assert.match(html,/오늘 한 번 이상 검사 <b>310\/622종목<\/b> \(50%\)/);
 assert.match(html,/09:05부터/);
 assert.match(html,/미검사 312종목/);
 assert.equal(scanCoverageHTML(null),'');
 assert.equal(scanCoverageHTML({checked:0,total:0}),'');
 assert.doesNotMatch(scanCoverageHTML({checked:622,total:622,since}),/미검사/);
 assert.match(scanCoverageHTML({checked:999,total:5,since:null}),/5\/5종목/);
 const bar=scalpScanStatusHTML({mode:'TESTNET',credentials:true,armed:true,universe:{count:622},lastScan:{at:Date.now(),checked:45,signals:0,entered:0},coverage:{checked:120,total:622,since}});
 assert.match(bar,/검사 <b>45\/622종목<\/b>/);
 assert.match(bar,/오늘 한 번 이상 검사 <b>120\/622종목<\/b>/);
});
