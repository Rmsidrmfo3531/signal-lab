import test from 'node:test';
import assert from 'node:assert/strict';
import {ScalpExecutor, scalpExecConfig} from '../scalp_executor.mjs';
import {CopyExecutor, copyConfig} from '../copy_executor.mjs';

test('ScalpExecutor.liveStatus bounds slow balance() wait, deduplicates, and caches background result', async () => {
 let calls = 0;
 let clock = 100_000;
 const ex = new ScalpExecutor({
  config: scalpExecConfig({SCALP_EXEC_MODE: 'TESTNET'}),
  client: {mode: 'TESTNET'},
  now: () => clock,
  balance: () => {
   calls++;
   return new Promise(r => setTimeout(() => r({equity: 3456, available: 3100}), 220));
  },
 });
 ex.funds = {equity: 3000, available: 2500, accountEquity: 3000, accountAvailable: 2500, capitalBasis: 'EQUITY', at: 0};

 const t0 = Date.now();
 const s1 = await ex.liveStatus({fundsTimeoutMs: 40});
 const elapsed = Date.now() - t0;
 assert.ok(elapsed < 180, `expected bounded wait, got ${elapsed}ms`);
 assert.equal(s1.funds.equity, 3000);
 assert.equal(calls, 1);

 // Second call while balance() is still in flight shares the same promise instead of stacking calls.
 const s2 = await ex.liveStatus({fundsTimeoutMs: 30});
 assert.equal(calls, 1);
 assert.equal(s2.funds.equity, 3000);

 // When the slow balance() finally resolves in the background, the cached funds update for the next read.
 await new Promise(r => setTimeout(r, 220));
 const s3 = await ex.liveStatus({fundsTimeoutMs: 40});
 assert.equal(calls, 1);
 assert.equal(s3.funds.equity, 3456);
 assert.equal(s3.funds.available, 3100);
});

test('CopyExecutor.liveStatus bounds slow balance() wait, deduplicates, and caches background result', async () => {
 let calls = 0;
 let clock = 100_000;
 const ex = new CopyExecutor({
  config: copyConfig({COPY_ENABLED: 'true', COPY_MODE: 'TESTNET'}),
  client: {mode: 'TESTNET'},
  contractOf: () => null,
  now: () => clock,
  balance: () => {
   calls++;
   return new Promise(r => setTimeout(() => r({equity: 5678, available: 4321}), 220));
  },
 });
 ex.funds = {equity: 5000, available: 4000, at: 0};

 const t0 = Date.now();
 const s1 = await ex.liveStatus({fundsTimeoutMs: 40});
 const elapsed = Date.now() - t0;
 assert.ok(elapsed < 180, `expected bounded wait, got ${elapsed}ms`);
 assert.equal(s1.funds.equity, 5000);
 assert.equal(calls, 1);

 // Concurrent call while in flight deduplicates the balance() read.
 const s2 = await ex.liveStatus({fundsTimeoutMs: 30});
 assert.equal(calls, 1);
 assert.equal(s2.funds.equity, 5000);

 // Once background balance() resolves, the next liveStatus() sees the refreshed funds.
 await new Promise(r => setTimeout(r, 220));
 const s3 = await ex.liveStatus({fundsTimeoutMs: 40});
 assert.equal(calls, 1);
 assert.equal(s3.funds.equity, 5678);
 assert.equal(s3.funds.available, 4321);
});
