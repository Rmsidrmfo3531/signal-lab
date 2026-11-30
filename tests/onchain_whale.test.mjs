import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  KNOWN_CEX_WALLETS,
  classifyTransfer,
  formatOnchainAlert,
  OnchainWhaleMonitor,
} from '../onchain_whale.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'signal-lab-onchain-'));

test('classifyTransfer detects INSIDER_CEX_INFLOW, CEX_INFLOW, CEX_OUTFLOW, INSIDER_MOVE and suppresses CEX-to-CEX noise', () => {
  const binance = '0x28c6c06298d514db089934071355e5743bf21d60';
  const bybit = '0xf89d7b9c864f589bbf53a82105107622b35eaa40';
  const insider = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const whale = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const watchWallets = [{ address: insider, chain: 'bsc', label: 'EVAA 내부자#1', tag: 'INSIDER' }];

  // 1) Insider -> Binance (HIGH dump warning)
  const ev1 = classifyTransfer({
    from: insider, to: binance, amount: 40_000, priceUSD: 10.5, symbol: 'EVAA', chain: 'bsc',
    txHash: '0xtx1', watchWallets, minUSD: 100_000, supplyTotal: 3_000_000,
  });
  assert.equal(ev1.kind, 'INSIDER_CEX_INFLOW');
  assert.equal(ev1.severity, 'HIGH');
  assert.equal(ev1.toCex, 'Binance');
  assert.equal(ev1.usdValue, 420_000);
  const txt1 = formatOnchainAlert(ev1);
  assert.match(txt1, /고점경보/);
  assert.match(txt1, /EVAA 내부자#1/);
  assert.match(txt1, /bscscan\.com\/tx\/0xtx1/);

  // 2) Unknown whale -> Binance (CEX_INFLOW)
  const ev2 = classifyTransfer({
    from: whale, to: binance, amount: 20_000, priceUSD: 10, symbol: 'EVAA', chain: 'bsc',
    txHash: '0xtx2', watchWallets, minUSD: 100_000,
  });
  assert.equal(ev2.kind, 'CEX_INFLOW');
  assert.equal(ev2.severity, 'MEDIUM');

  // 3) Binance -> Insider (INSIDER_CEX_OUTFLOW accumulation)
  const ev3 = classifyTransfer({
    from: binance, to: insider, amount: 25_000, priceUSD: 10, symbol: 'EVAA', chain: 'bsc',
    txHash: '0xtx3', watchWallets, minUSD: 100_000,
  });
  assert.equal(ev3.kind, 'INSIDER_CEX_OUTFLOW');
  assert.equal(ev3.severity, 'HIGH');
  assert.match(formatOnchainAlert(ev3), /매집포착/);

  // 4) Routine CEX-to-CEX transfer ignored
  const ev4 = classifyTransfer({
    from: binance, to: bybit, amount: 500_000, priceUSD: 10, symbol: 'EVAA', chain: 'ethereum',
    txHash: '0xtx4', watchWallets, minUSD: 100_000,
  });
  assert.equal(ev4, null);

  // 5) Below minUSD ignored
  const ev5 = classifyTransfer({
    from: whale, to: binance, amount: 1_000, priceUSD: 10, symbol: 'EVAA', chain: 'bsc',
    txHash: '0xtx5', watchWallets, minUSD: 100_000,
  });
  assert.equal(ev5, null);

  // 6) Insider wallet-to-wallet large move
  const ev6 = classifyTransfer({
    from: insider, to: whale, amount: 15_000, priceUSD: 10, symbol: 'EVAA', chain: 'bsc',
    txHash: '0xtx6', watchWallets, minUSD: 100_000,
  });
  assert.equal(ev6.kind, 'INSIDER_MOVE');
  assert.ok(Object.keys(KNOWN_CEX_WALLETS).length >= 20);
});

test('OnchainWhaleMonitor persists tokens/wallets, polls EVM & Solana transfers, deduplicates txHash, and enforces cooldown', async () => {
  const dir = tmp();
  const sent = [];
  const nowSec = Math.floor(Date.now() / 1000);
  const binanceEvm = '0x28c6c06298d514db089934071355e5743bf21d60';
  const binanceSol = '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9';
  const insiderEvm = '0x1111111111111111111111111111111111111111';
  const insiderSol = 'So1anaInsiderWallet111111111111111111111111';

  const mockFetch = async url => {
    if (String(url).includes('api.etherscan.io/v2/api')) {
      return {
        ok: true,
        json: async () => ({
          status: '1',
          result: [{
            hash: '0xevm_dump_1',
            from: insiderEvm,
            to: binanceEvm,
            value: String(25_000n * 10n ** 18n),
            tokenDecimal: '18',
            tokenSymbol: 'EVAA',
            contractAddress: '0xcontract_evaa',
            timeStamp: String(nowSec - 60),
          }],
        }),
      };
    }
    if (String(url).includes('api.helius.xyz/v0/addresses/')) {
      return {
        ok: true,
        json: async () => ([{
          signature: 'sol_acc_1',
          timestamp: nowSec - 30,
          tokenTransfers: [{
            fromUserAccount: binanceSol,
            toUserAccount: insiderSol,
            tokenAmount: 500_000,
            symbol: 'BTW',
            mint: 'SolMintBTW1111',
          }],
        }]),
      };
    }
    throw Error(`unexpected url ${url}`);
  };

  const mon = new OnchainWhaleMonitor({
    directory: dir,
    enabled: true,
    etherscanApiKey: 'test-eth-key',
    heliusApiKey: 'test-hel-key',
    minUSD: 50_000,
    cooldownMs: 10 * 60_000,
    fetchImpl: mockFetch,
    priceOf: async sym => (sym === 'EVAAUSDT' ? 10 : sym === 'BTWUSDT' ? 1.5 : null),
    sendText: async text => { sent.push(text); },
  });

  mon.addToken({ symbol: 'EVAA', chain: 'bsc', contract: '0xcontract_evaa', supplyTotal: 1_000_000 });
  mon.addWallet({ address: insiderEvm, chain: 'bsc', label: 'EVAA 내부자', tag: 'INSIDER' });
  mon.addWallet({ address: insiderSol, chain: 'solana', label: 'BTW 고래', tag: 'MM' });

  const r1 = await mon.pollOnce();
  assert.equal(r1.ok, true);
  assert.equal(r1.alerts.length, 2);
  assert.equal(sent.length, 2);
  assert.ok(sent.some(t => t.includes('EVAA') && t.includes('고점경보')));
  assert.ok(sent.some(t => t.includes('BTW') && t.includes('매집포착')));

  // Second poll with same txHashes must dedupe cleanly (0 new alerts)
  const r2 = await mon.pollOnce();
  assert.equal(r2.alerts.length, 0);
  assert.equal(sent.length, 2);

  // Reload from disk verifies persistence of tokens, wallets, and recentAlerts
  const reloaded = new OnchainWhaleMonitor({ directory: dir, enabled: true });
  const st = reloaded.status();
  assert.equal(st.tokens.length, 1);
  assert.equal(st.wallets.length, 2);
  assert.equal(st.recentAlerts.length, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});
