// PAPER_TRADING=on turns automatic paper entries back on (BingX live tests were removed with BingX on 2026-12-16).
import test from 'node:test';
import assert from 'node:assert/strict';
import {ENTRY} from './fixtures/pipeline_market.mjs';
import {sandbox,until} from './helpers/pipeline_sandbox.mjs';

test('PAPER_TRADING=on turns automatic paper entries back on',{timeout:30000},async()=>{
 const app=await sandbox({scenarios:{BTCUSDT:'breakout-long'},prices:{BTCUSDT:ENTRY},emit:true,env:{PAPER_TRADING:'on'}});
 try{
  await app.start();assert.equal((await app.get('/api/status')).paperTrading,true);
  await app.get('/api/analyze?symbol=BTCUSDT');
  const paper=await until(()=>app.get('/api/paper'),p=>p.openCount===1,{label:'paper entry with PAPER_TRADING=on'});
  assert.equal(paper.enabled,true);assert.equal((await app.get('/api/notifications/settings')).paperTrading,true);
 }finally{await app.close()}
});

