import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getOnchainLabelStats,
  lookupCexWallet,
  lookupProtocolAddress,
  isProtocolNoiseAddress,
  isSameExchangeHotColdShift,
} from '../onchain_labels.mjs';
import {
  KNOWN_CEX_WALLETS,
  classifyTransfer,
  rankTokenWhales,
  OnchainWhaleMonitor,
} from '../onchain_whale.mjs';

test('bundled MIT label dataset loads 3,479 CEX chain-entries and 1,055 protocol chain-entries across 8 chains', () => {
  const stats = getOnchainLabelStats();
  assert.equal(stats.chains, 8);
  assert.equal(stats.cexChainEntries, 3479);
  assert.equal(stats.protocolChainEntries, 1055);
  assert.ok(Object.keys(KNOWN_CEX_WALLETS).length >= 2500);
  // Upbit & Bithumb hot/cold roles are parsed properly
  const bithumbCold = lookupCexWallet('0x000c40cd55ba96d0179e9929244c1d82e1dccc36', 'ethereum');
  assert.equal(bithumbCold?.exchange, 'Bithumb');
  assert.equal(bithumbCold?.role, 'cold');
  const upbitHot = lookupCexWallet('0x0078dc1bb7506c561b2c00fe217040efcb016d6f', 'ethereum');
  assert.equal(upbitHot?.exchange, 'Upbit');
  assert.equal(upbitHot?.role, 'hot');
  // Behavioral acts fallback
  const bybitActsCold = lookupCexWallet('0x01e2fb8f565d5e3cb9e0e8f0b607a96169b94393', 'ethereum');
  assert.equal(bybitActsCold?.exchange, 'Bybit');
  assert.equal(bybitActsCold?.role, 'cold');
  // Same-exchange hot<->cold shift detection
  const bithumbHot = lookupCexWallet('0x00f4a4df8a2db5df0354502803b68365a5c69ddf', 'ethereum');
  assert.equal(isSameExchangeHotColdShift(bithumbCold, bithumbHot), true);
  assert.equal(isSameExchangeHotColdShift(bithumbCold, upbitHot), false);
});

test('classifyTransfer suppresses internal CEX hot<->cold shifts and annotates protocol routers without false AUTO_ALT', async () => {
  const bithumbCold = '0x000c40cd55ba96d0179e9929244c1d82e1dccc36';
  const bithumbHot = '0x00f4a4df8a2db5df0354502803b68365a5c69ddf';
  const oneInchRouter = '0x1111111254eeb25477b68fb85ed929f73a960582';
  const insider = '0x1111111111111111111111111111111111111111';
  const whale = '0x2222222222222222222222222222222222222222';

  // 1) Internal Bithumb cold -> Bithumb hot move is filtered out
  assert.equal(
    classifyTransfer({ from: bithumbCold, to: bithumbHot, amount: 500_000, priceUSD: 1, symbol: 'WLD', chain: 'ethereum', minUSD: 50_000 }),
    null,
  );

  // 2) Unknown whale -> newly imported Upbit hot wallet is detected as CEX_INFLOW with role='hot'
  const upbitHot = '0x0078dc1bb7506c561b2c00fe217040efcb016d6f';
  const ev = classifyTransfer({ from: whale, to: upbitHot, amount: 200_000, priceUSD: 1, symbol: 'WLD', chain: 'ethereum', minUSD: 50_000 });
  assert.equal(ev?.kind, 'CEX_INFLOW');
  assert.equal(ev?.toCexRole, 'hot');

  // 3) Protocol router lookup & noise filter
  const proto = lookupProtocolAddress(oneInchRouter, 'ethereum');
  assert.equal(proto?.category, 'router');
  assert.equal(isProtocolNoiseAddress(oneInchRouter, 'ethereum'), true);

  // 4) rankTokenWhales excludes 1inch router even with huge volume
  const ranked = rankTokenWhales([
    { from: upbitHot, to: oneInchRouter, amount: 1_000_000, timestamp: Date.now() },
    { from: upbitHot, to: whale, amount: 250_000, timestamp: Date.now() },
  ], { chain: 'ethereum', priceUSD: 1, minUSD: 50_000 });
  assert.deepEqual(ranked.map(r => r.address), [whale]);

  // 5) Insider sending to 1inch router labels protocol and does NOT auto-register router as AUTO_ALT
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sig-labels-'));
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const mon = new OnchainWhaleMonitor({
      directory: dir,
      enabled: true,
      etherscanApiKey: 'test-key',
      minUSD: 50_000,
      fetchImpl: async url => {
        const u = String(url);
        if (u.includes('token-pairs/v1')) return { ok: true, json: async () => [] };
        return {
          ok: true,
          json: async () => ({
            status: '1',
            result: [{
              hash: '0xrouter_tx_1',
              from: insider,
              to: oneInchRouter,
              value: String(200_000n * 10n ** 18n),
              tokenDecimal: '18',
              tokenSymbol: 'WLD',
              contractAddress: '0xcontract_wld',
              timeStamp: String(nowSec - 20),
            }],
          }),
        };
      },
      priceOf: async () => 1,
      sendText: async () => {},
    });
    mon.addWallet({ address: insider, chain: 'ethereum', label: '내부자1', tag: 'INSIDER' });
    await mon.pollOnce();
    const st = mon.status();
    assert.equal(st.wallets.some(w => w.address === oneInchRouter), false, '1inch router must never be auto-registered as AUTO_ALT');
    assert.equal(st.builtinCexChainEntries, 3479);
    assert.equal(st.builtinProtocolChainEntries, 1055);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('wallets an earlier version registered by itself are dropped once they are known as an exchange or a contract; the user\'s own stay', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olb-'));
  try {
    const data = JSON.parse(fs.readFileSync(new URL('../onchain_labels_data.json', import.meta.url), 'utf8'));
    const cex = Object.keys(data.exchanges['1'])[0], router = Object.entries(data.protocols['1']).find(([, x]) => x.category === 'router')[0], whale = '0x' + 'ab'.repeat(20);
    const w = (address, auto) => ({ address, chain: 'ethereum', label: auto ? '자동발굴 고래(WLD 거래소 출금)' : '내가 넣은 지갑', tag: auto ? 'AUTO_WHALE' : 'WHALE', auto });
    fs.writeFileSync(path.join(dir, 'onchain-watch.json'), JSON.stringify({ wallets: [w(cex, true), w(router, true), w(whale, true), w(Object.keys(data.exchanges['1'])[1], false)], tokens: [], cexWallets: {} }));
    const m = new OnchainWhaleMonitor({ directory: dir, sendText: async () => {} });
    assert.deepEqual(m.watch.wallets.map(x => x.auto), [true, false]);
    assert.equal(m.watch.wallets[0].address, whale);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an exchange wallet of which nobody knows whether it is hot or cold is not called hot', () => {
  const data = JSON.parse(fs.readFileSync(new URL('../onchain_labels_data.json', import.meta.url), 'utf8'));
  const to = Object.entries(data.exchanges['1']).find(([, x]) => x.name === '바이낸스' && !x.acts)[0];
  assert.equal(classifyTransfer({ from: '0x' + 'ab'.repeat(20), to, amount: 1e6, priceUSD: 1, symbol: 'WLD', chain: 'ethereum', txHash: '0x1', timestamp: Date.now() }).toLabel, '바이낸스 지갑');
});
