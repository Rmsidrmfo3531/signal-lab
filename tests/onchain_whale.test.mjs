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

const pool = '0xdddddddddddddddddddddddddddddddddddddddd';
const swapTopic = '0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822';
const json = data => ({ ok: true, json: async () => data });
const tokenPrices = {
  '0xcontract_evaa': ['EVAA', 10], '0xevaa': ['EVAA', 10],
  '0xaa036928c9c0df07d525b55ea8ee690bb5a628c1': ['EVAA', 10],
  '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb': ['BTW', 1.5], SolMintBTW1111: ['BTW', 1.5],
  '0xtiny': ['TINY', 1], '0xalpha': ['ALPHA', 0.36],
};
function withMarkets(fetchTxs) {
  return async url => {
    const u = new URL(url);
    if (u.searchParams.get('action') === 'eth_getTransactionReceipt') {
      return json({ result: { status: '0x1', logs: [{ address: u.searchParams.get('txhash') === '0xdex_sell_1' ? pool.replaceAll('d', 'c') : pool, topics: [swapTopic] }] } });
    }
    if (!u.pathname.includes('/token-pairs/v1/')) return fetchTxs(url);
    const [, , , chainId, address] = u.pathname.split('/');
    const item = tokenPrices[address];
    if (!item) return json([]);
    const [symbol, priceUsd] = item;
    return json(['0xusdt', '0xwbnb'].map(quote => ({
      chainId, pairAddress: quote === '0xwbnb' ? pool.replaceAll('d', 'c') : pool,
      baseToken: { symbol, address }, quoteToken: { address: quote },
      liquidity: { usd: 200_000 }, priceUsd, priceNative: quote === '0xusdt' ? priceUsd : priceUsd / 600,
      volume: { h24: symbol === 'TINY' ? 3_000_000 : null },
    })));
  };
}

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
  assert.match(txt1, /온체인·거래소 입금/);
  assert.doesNotMatch(txt1, /고점|설거지|급락|매도 경보/);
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
  assert.match(formatOnchainAlert(ev3), /온체인·거래소 출금/);
  assert.doesNotMatch(formatOnchainAlert(ev3), /매집|펌핑|품절/);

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
    fetchImpl: withMarkets(mockFetch),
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
  assert.ok(sent.some(t => t.includes('EVAA') && t.includes('거래소 입금')));
  assert.ok(sent.some(t => t.includes('BTW') && t.includes('거래소 출금')));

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

test('OnchainWhaleMonitor auto-discovers crime-radar token contracts and promotes unknown CEX whale wallets to AUTO_WHALE / AUTO_INSIDER', async () => {
  const dir = tmp();
  const sent = [];
  const nowSec = Math.floor(Date.now() / 1000);
  const bybit = '0xf89d7b9c864f589bbf53a82105107622b35eaa40';
  const binance = '0x28c6c06298d514db089934071355e5743bf21d60';
  const unknownWhale = '0x9999999999999999999999999999999999999999';
  let phase = 1;

  const mockFetch = async url => {
    const u = String(url);
    if (u.includes('api.dexscreener.com/latest/dex/search?q=EVAA')) {
      return {
        ok: true,
        json: async () => ({
          pairs: [
            // Low-liquidity imposter pool must be ignored
            { chainId: 'bsc', baseToken: { symbol: 'EVAA', address: '0x000000000000000000000000000000000000dead' }, liquidity: { usd: 500 }, volume: { h24: 100 } },
            // Real liquid pool
            { chainId: 'bsc', baseToken: { symbol: 'EVAA', address: '0xaa036928c9c0df07d525b55ea8ee690bb5a628c1' }, liquidity: { usd: 540_000 }, volume: { h24: 37_000_000 } },
          ],
        }),
      };
    }
    if (u.includes('api.etherscan.io/v2/api')) {
      if (phase === 1) {
        return {
          ok: true,
          json: async () => ({
            status: '1',
            result: [{
              hash: '0xauto_tx_evaa',
              from: bybit,
              to: unknownWhale,
              value: String(30_000n * 10n ** 18n),
              tokenDecimal: '18',
              tokenSymbol: 'EVAA',
              contractAddress: '0xaa036928c9c0df07d525b55ea8ee690bb5a628c1',
              timeStamp: String(nowSec - 45),
            }],
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          status: '1',
          result: [{
            hash: '0xauto_tx_btw',
            from: binance,
            to: unknownWhale,
            value: String(200_000n * 10n ** 18n),
            tokenDecimal: '18',
            tokenSymbol: 'BTW',
            contractAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            timeStamp: String(nowSec - 20),
          }],
        }),
      };
    }
    throw Error(`unexpected url ${u}`);
  };

  const mon = new OnchainWhaleMonitor({
    directory: dir,
    enabled: true,
    etherscanApiKey: 'test-key',
    minUSD: 100_000,
    cooldownMs: 0,
    fetchImpl: withMarkets(mockFetch),
    priceOf: async sym => (sym === 'EVAAUSDT' ? 10 : sym === 'BTWUSDT' ? 1.5 : null),
    sendText: async text => { sent.push(text); },
  });

  // 1) Auto-discover EVAA contract from crime-radar candidate (silently registers pre-pump whales without spam)
  const sync = await mon.syncCrimeCandidates([{ symbol: 'EVAAUSDT', score: 82 }]);
  assert.equal(sync.discovered.length, 1);
  assert.equal(sync.discovered[0].chain, 'bsc');
  assert.equal(sync.discovered[0].contract, '0xaa036928c9c0df07d525b55ea8ee690bb5a628c1');
  assert.equal(mon.status().autoTokenCount, 1);
  assert.equal(sent.length, 0, 'discovery registration should be silent by default');

  // 2) Unknown whale withdrawing $300K EVAA from Bybit is registered as AUTO_WHALE
  await mon.pollOnce();
  const w1 = mon.status().wallets.find(w => w.address === unknownWhale);
  assert.ok(w1, 'unknown whale should be auto-registered');
  assert.equal(w1.tag, 'AUTO_WHALE');
  assert.equal(w1.auto, true);

  // 3) Same whale withdraws $300K BTW on second token -> silently promoted to AUTO_INSIDER, only movement alert sent
  phase = 2;
  await mon.pollOnce();
  const w2 = mon.status().wallets.find(w => w.address === unknownWhale);
  assert.equal(w2.tag, 'AUTO_INSIDER');
  assert.match(w2.label, /EVAA,BTW/);
  assert.equal(sent.some(t => t.includes('자동승격')), false);

  // 4) Direct huntTokenWhales on a single symbol ranks CEX accumulators/dumpers and supports autoRegisterTop
  phase = 1;
  const hunt = await mon.huntTokenWhales({ symbol: 'EVAA', minUSD: 50_000, autoRegisterTop: 1, notify: true });
  assert.equal(hunt.ok, true);
  assert.ok(hunt.whales.length >= 1);
  assert.equal(hunt.whales[0].address, unknownWhale);
  assert.equal(hunt.whales[0].role, 'CEX_ACCUMULATOR');
  assert.ok(hunt.whales[0].explorerUrl.includes('bscscan.com/address/'));

  // 5) Bulk wallet import helper
  const bulk = mon.addWalletsBulk([
    { address: '0x1234567890123456789012345678901234567890', chain: 'ethereum', label: '채널 참고#1' },
    { address: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd', chain: 'bsc', label: '채널 참고#2' },
  ]);
  assert.equal(bulk.added, 2);
  assert.equal(bulk.errors.length, 0);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('OnchainWhaleMonitor detects high-impact DEX buy/sell, filters small/mega-cap/stablecoin noise, and silently follows 지갑갈이', async () => {
  const dir = tmp();
  const sent = [];
  const nowSec = Math.floor(Date.now() / 1000);
  const smartWallet = '0xc727b771bf71045ca9b62806dde5b16c7fdf5982';
  const dexPool = '0xdddddddddddddddddddddddddddddddddddddddd';
  const burnerWallet = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
  const binance = '0x28c6c06298d514db089934071355e5743bf21d60';

  const mockFetch = async () => ({
    ok: true,
    json: async () => ({
      status: '1',
      result: [
        // 1) High-impact DEX BUY ($180K >= $150K default): smartWallet buys UNLISTED_ALPHA
        { hash: '0xdex_buy_1', from: smartWallet, to: dexPool, value: String(180_000n * 10n ** 18n), tokenDecimal: '18', tokenSymbol: 'USDT', contractAddress: '0xusdt', timeStamp: String(nowSec - 60) },
        { hash: '0xdex_buy_1', from: dexPool, to: smartWallet, value: String(500_000n * 10n ** 18n), tokenDecimal: '18', tokenSymbol: 'ALPHA', contractAddress: '0xalpha', timeStamp: String(nowSec - 60) },
        // 2) High-impact DEX SELL (300 WBNB = $180K): smartWallet sells ALPHA
        { hash: '0xdex_sell_1', from: smartWallet, to: dexPool.replaceAll('d', 'c'), value: String(500_000n * 10n ** 18n), tokenDecimal: '18', tokenSymbol: 'ALPHA', contractAddress: '0xalpha', timeStamp: String(nowSec - 30) },
        { hash: '0xdex_sell_1', from: dexPool.replaceAll('d', 'c'), to: smartWallet, value: String(300n * 10n ** 18n), tokenDecimal: '18', tokenSymbol: 'WBNB', contractAddress: '0xwbnb', timeStamp: String(nowSec - 30) },
        // 3) Small $40K ETH move to Binance (mega-cap < $5M -> must be ignored!)
        { hash: '0xeth_small', from: smartWallet, to: binance, value: String(200n * 10n ** 18n), tokenDecimal: '18', tokenSymbol: 'ETH', contractAddress: '0xeth', timeStamp: String(nowSec - 25) },
        // 4) Standalone $400K USDT transfer -> must be ignored!
        { hash: '0xusdt_only', from: smartWallet, to: binance, value: String(400_000n * 10n ** 18n), tokenDecimal: '18', tokenSymbol: 'USDT', contractAddress: '0xusdt', timeStamp: String(nowSec - 20) },
        // 5) 지갑갈이: smartWallet sends $600K EVAA (>= 2x minUSD) directly to fresh unknown burnerWallet
        { hash: '0xalt_move_1', from: smartWallet, to: burnerWallet, value: String(60_000n * 10n ** 18n), tokenDecimal: '18', tokenSymbol: 'EVAA', contractAddress: '0xevaa', timeStamp: String(nowSec - 15) },
      ],
    }),
  });

  const mon = new OnchainWhaleMonitor({
    directory: dir,
    enabled: true,
    etherscanApiKey: 'test-key',
    minUSD: 250_000,
    cooldownMs: 0,
    fetchImpl: withMarkets(mockFetch),
    priceOf: async sym => (sym === 'BNBUSDT' ? 600 : sym === 'ETHUSDT' ? 2000 : sym === 'EVAAUSDT' ? 10 : null),
    sendText: async text => { sent.push(text); },
  });
  mon.addWallet({ address: smartWallet, chain: 'bsc', label: 'BSC gmgn 레전드', tag: 'WHALE' });

  const r = await mon.pollOnce();
  assert.equal(r.ok, true);
  assert.ok(r.alerts.some(a => a.kind === 'INSIDER_DEX_BUY' && a.symbol === 'ALPHA' && a.usdValue === 180_000));
  assert.ok(r.alerts.some(a => a.kind === 'INSIDER_DEX_SELL' && a.symbol === 'ALPHA' && a.usdValue === 180_000));
  assert.equal(r.alerts.some(a => a.symbol === 'ETH'), false, 'mega-cap < $5M must be filtered');
  assert.equal(r.alerts.some(a => a.symbol === 'USDT'), false, 'standalone stablecoin must be filtered');
  assert.ok(sent.some(t => t.includes('DEX매수') && t.includes('ALPHA')));
  assert.ok(sent.some(t => t.includes('DEX매도') && t.includes('ALPHA')));

  // Burner wallet silently auto-registered as AUTO_ALT (no extra registration spam message)
  const alt = mon.status().wallets.find(w => w.address === burnerWallet);
  assert.ok(alt, '지갑갈이 burner wallet should be auto-registered');
  assert.equal(alt.tag, 'AUTO_ALT');
  assert.match(alt.label, /전송 수신지\(보낸 주소 0xc727…5982\)/);
  assert.equal(sent.some(t => t.includes('연관 지갑(지갑갈이) 자동추적')), false);

  // With onlyListedSymbols=true, unlisted ALPHA DEX swaps are suppressed while BingX-listed EVAA still fires
  const dir2 = tmp();
  const monListed = new OnchainWhaleMonitor({
    directory: dir2,
    enabled: true,
    onlyListedSymbols: true,
    etherscanApiKey: 'test-key',
    minUSD: 250_000,
    cooldownMs: 0,
    fetchImpl: withMarkets(mockFetch),
    priceOf: async sym => (sym === 'BNBUSDT' ? 600 : sym === 'ETHUSDT' ? 2000 : sym === 'EVAAUSDT' ? 10 : null),
  });
  monListed.addWallet({ address: smartWallet, chain: 'bsc', label: 'BSC gmgn 레전드', tag: 'WHALE' });
  const rListed = await monListed.pollOnce();
  assert.equal(rListed.alerts.some(a => a.symbol === 'ALPHA'), false);
  assert.equal(rListed.alerts.some(a => a.symbol === 'EVAA'), true);

  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(dir2, { recursive: true, force: true });
});

test('OnchainWhaleMonitor.huntRotatingBatch rotates through BingX symbols, respects TTL, and auto-registers new whale wallets', async () => {
  const dir = tmp();
  const sent = [];
  const nowSec = Math.floor(Date.now() / 1000);
  const bybit = '0xf89d7b9c864f589bbf53a82105107622b35eaa40';
  const whaleA = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const whaleB = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

  const mockFetch = async url => {
    const u = String(url);
    if (u.includes('dexscreener.com') && u.includes('q=LYN')) {
      return { ok: true, json: async () => ({ pairs: [{ chainId: 'bsc', baseToken: { symbol: 'LYN', address: '0x1111111111111111111111111111111111111111' }, liquidity: { usd: 300_000 }, priceUsd: '2' }] }) };
    }
    if (u.includes('dexscreener.com') && u.includes('q=EUL')) {
      return { ok: true, json: async () => ({ pairs: [{ chainId: 'ethereum', baseToken: { symbol: 'EUL', address: '0x2222222222222222222222222222222222222222' }, liquidity: { usd: 500_000 }, priceUsd: '5' }] }) };
    }
    if (u.includes('contractaddress=0x1111111111111111111111111111111111111111')) {
      return { ok: true, json: async () => ({ status: '1', result: [{ hash: '0xlyn1', from: bybit, to: whaleA, value: String(100_000n * 10n ** 18n), tokenDecimal: '18', tokenSymbol: 'LYN', timeStamp: String(nowSec - 100) }] }) };
    }
    if (u.includes('contractaddress=0x2222222222222222222222222222222222222222')) {
      return { ok: true, json: async () => ({ status: '1', result: [{ hash: '0xeul1', from: bybit, to: whaleB, value: String(50_000n * 10n ** 18n), tokenDecimal: '18', tokenSymbol: 'EUL', timeStamp: String(nowSec - 100) }] }) };
    }
    return { ok: true, json: async () => ({ status: '1', result: [] }) };
  };

  const mon = new OnchainWhaleMonitor({
    directory: dir,
    enabled: true,
    etherscanApiKey: 'test-key',
    minUSD: 100_000,
    fetchImpl: withMarkets(mockFetch),
    priceOf: async sym => (sym === 'LYNUSDT' ? 2 : sym === 'EULUSDT' ? 5 : null),
    sendText: async t => { sent.push(t); },
  });

  // Batch 1 hunts LYN only (batchSize=1)
  const r1 = await mon.huntRotatingBatch(['LYNUSDT', 'EULUSDT'], { batchSize: 1, autoRegisterTop: 2 });
  assert.equal(r1.hunted.length, 1);
  assert.equal(r1.hunted[0].symbol, 'LYN');
  assert.equal(r1.newlyRegistered, 1);
  assert.ok(mon.status().wallets.some(w => w.address === whaleA));
  assert.ok(sent.some(t => t.includes('신규 고래 지갑 자동등록') && t.includes('LYN')));

  // Batch 2 skips recently hunted LYN and rotates to EUL
  const r2 = await mon.huntRotatingBatch(['LYNUSDT', 'EULUSDT'], { batchSize: 1, autoRegisterTop: 2 });
  assert.equal(r2.hunted.length, 1);
  assert.equal(r2.hunted[0].symbol, 'EUL');
  assert.equal(r2.newlyRegistered, 1);
  assert.ok(mon.status().wallets.some(w => w.address === whaleB));
  assert.equal(mon.status().huntedSymbolsCount, 2);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('OnchainWhaleMonitor excludes all majors, applies dynamic 24h-volume impact threshold, and auto-tracks split child wallets', async () => {
  const dir = tmp();
  const sent = [];
  const nowSec = Math.floor(Date.now() / 1000);
  const binance = '0x28c6c06298d514db089934071355e5743bf21d60';
  const insider = '0x1111111111111111111111111111111111111111';
  const splitChild = '0x2222222222222222222222222222222222222222';

  const mockFetch = async () => ({
    ok: true,
    json: async () => ({
      status: '1',
      result: [
        // 1) Huge $20M ETH move -> excluded major, must NOT alert
        { hash: '0xeth_huge', from: insider, to: binance, value: String(10_000n * 10n ** 18n), tokenDecimal: '18', tokenSymbol: 'ETH', contractAddress: '0xeth', timeStamp: String(nowSec - 60) },
        // 2) Small-cap TINY ($3M 24h vol -> 1% dynamic min = $30K): $45K CEX inflow (1.5% of daily vol!) -> MUST alert!
        { hash: '0xtiny_dump', from: insider, to: binance, value: String(45_000n * 10n ** 18n), tokenDecimal: '18', tokenSymbol: 'TINY', contractAddress: '0xtiny', timeStamp: String(nowSec - 40) },
        // 3) Split child wallet: insider splits $20K TINY (>= 0.5x $30K = $15K) to fresh splitChild -> silently registered as AUTO_ALT!
        { hash: '0xtiny_split', from: insider, to: splitChild, value: String(20_000n * 10n ** 18n), tokenDecimal: '18', tokenSymbol: 'TINY', contractAddress: '0xtiny', timeStamp: String(nowSec - 20) },
      ],
    }),
  });

  const mon = new OnchainWhaleMonitor({
    directory: dir,
    enabled: true,
    onlyListedSymbols: true,
    etherscanApiKey: 'test-key',
    minUSD: 250_000,
    cooldownMs: 0,
    fetchImpl: withMarkets(mockFetch),
    tickerOf: async sym => {
      if (sym === 'ETHUSDT') return { price: 2000, quoteVolume24h: 10_000_000_000 };
      if (sym === 'TINYUSDT') return { price: 1, quoteVolume24h: 3_000_000 };
      return null;
    },
    sendText: async text => { sent.push(text); },
  });
  mon.addWallet({ address: insider, chain: 'bsc', label: 'TINY 내부자', tag: 'INSIDER' });

  const r = await mon.pollOnce();
  assert.equal(r.alerts.some(a => a.symbol === 'ETH'), false, 'all majors must be excluded regardless of size');
  const tinyHit = r.alerts.find(a => a.symbol === 'TINY' && a.kind === 'INSIDER_CEX_INFLOW');
  assert.ok(tinyHit, 'small-cap $45K move (1.5% of $3M vol) must alert via dynamic impact threshold');
  assert.equal(tinyHit.volImpactPct, 1.5);
  assert.ok(sent.some(t => t.includes('24h 거래대금의 1.5%')));

  const alt = mon.status().wallets.find(w => w.address === splitChild);
  assert.ok(alt, 'split child wallet receiving 0.5x impact chunk must be auto-tracked');
  assert.equal(alt.tag, 'AUTO_ALT');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('37 observations of nine logs stay deduplicated across scopes, 500 newer logs and a restart', async t => {
  const directory = tmp();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const binance = '0x28c6c06298d514db089934071355e5743bf21d60';
  const rows = [];
  const make = (hash, logIndex, from = '0xalice', to = binance) => ({
    hash, from, to, value: '200000', tokenDecimal: '0', tokenSymbol: 'EVAA', contractAddress: '0xevaa',
    logIndex, timeStamp: Math.floor(Date.now() / 1000),
  });
  for (let n = 0; n < 37; n++) rows.push(make('tx' + n % 9, 3));
  const sent = [];
  const config = { directory, etherscanApiKey: 'test', cooldownMs: 0, autoDiscover: false,
    fetchImpl: withMarkets(async () => json({ result: rows })), sendText: text => sent.push(text) };
  const monitor = new OnchainWhaleMonitor(config);
  monitor.addWallet({ address: '0xalice', label: 'EVAA' });
  monitor.addToken({ chain: 'ethereum', symbol: 'EVAA', contract: '0xevaa' });
  await Promise.all([monitor.pollOnce(), monitor.pollOnce()]);
  assert.equal(sent.length, 9);
  for (let n = 0; n < 510; n++) rows.push(make('noise' + n, 0, '0xother', '0xanother'));
  await monitor.pollOnce();
  const fresh = new OnchainWhaleMonitor(config);
  fresh.addWallet({ address: '0xalice', label: 'VVV' });
  rows.push(make('tx0', 4));
  await fresh.pollOnce();
  assert.equal(sent.length, 10, 'a distinct second log of the same tx is delivered');
  assert.equal(fresh.status().recentAlerts[0].txHash, 'tx0');
});

test('matching wallets require two distinct confirmed swaps near the reference buy and retain the evidence after restart', async t => {
  const directory = tmp();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const reference = '0xreference', other = '0xother', candidate = '0xcandidate';
  const unconfirmed = '0xunconfirmed';
  const now = Math.floor(Date.now() / 1000);
  function buy(w, hash) {
    const base = { hash, tokenDecimal: '0', timeStamp: now };
    return [
      { ...base, from: w, to: pool, logIndex: 2, contractAddress: '0xusdt', tokenSymbol: 'USDT', value: '180000' },
      { ...base, from: pool, to: w, logIndex: 3, contractAddress: '0xalpha', tokenSymbol: 'ALPHA', value: '500000' },
    ];
  }
  const history = [...buy(reference, 'seed'), ...buy(other, 'single'), ...buy(other, 'single'),
    ...buy(candidate, 'first'), ...buy(candidate, 'second'),
    ...buy(unconfirmed, 'mint-liquidity1'), ...buy(unconfirmed, 'mint-liquidity2')];
  const fetchTxs = withMarkets(async url => {
    const params = new URL(url).searchParams;
    return json({ result: params.has('address') ? history.filter(l => [l.from, l.to].includes(params.get('address'))) :
      history.filter(l => l.contractAddress === params.get('contractaddress')) });
  });
  const config = { directory, etherscanApiKey: 'test', cooldownMs: 0, fetchImpl: async url =>
    new URL(url).searchParams.get('txhash')?.includes('liquidity') ? json({ result: { status: '0x1', logs: [] } }) : fetchTxs(url) };
  const mon = new OnchainWhaleMonitor(config);
  mon.addWallet({ address: reference, label: '수동 참고 지갑' });
  await mon.pollOnce();
  const reload = new OnchainWhaleMonitor(config);
  await reload.pollOnce();
  const wallets = reload.status().wallets;
  assert.deepEqual(wallets.map(w => w.address).sort(), [reference, candidate].sort());
  const added = wallets.find(w => w.tag === 'AUTO_SIMILAR');
  assert.equal(added.evidence.reference.address, reference);
  assert.deepEqual(added.evidence.buys.map(b => b.txHash).sort(), ['first', 'second']);
});

test('a mint with an unpriced lookalike symbol cannot generate a buy, dollar value or new watch', async () => {
  const zero = '0x' + '0'.repeat(40);
  const tx = { hash: 'mint', from: zero, to: '0xalice', tokenDecimal: '0', value: '90000000',
    tokenSymbol: 'TAO', contractAddress: '0ximpostor', timeStamp: Math.floor(Date.now() / 1000) };
  const mon = new OnchainWhaleMonitor({ etherscanApiKey: 'test', onlyListedSymbols: true,
    priceOf: async () => 500, fetchImpl: withMarkets(async () => json({ result: [tx] })) });
  mon.addWallet({ address: '0xalice', label: '수동 참고 지갑' });
  const { alerts } = await mon.pollOnce();
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].kind, 'TOKEN_MINT');
  assert.equal(alerts[0].usdValue, null);
  assert.equal(mon.status().wallets.length, 1);
  const hunt = await mon.huntTokenWhales({ symbol: 'TAO', chain: 'ethereum', contract: '0ximpostor', autoRegisterTop: 3 });
  assert.deepEqual(hunt.registered, []);
  assert.deepEqual(hunt.whales, []);
});

test('indexless ERC-20 transfers keep distinct raw quantities and ignore exact replays', async () => {
  const row = { hash: 'same', from: '0xAlice', to: '0x28c6c06298d514db089934071355e5743bf21d60',
    contractAddress: '0xevaa', tokenSymbol: 'EVAA', tokenDecimal: '0', value: '120000',
    timeStamp: Math.floor(Date.now() / 1000) };
  const mon = new OnchainWhaleMonitor({ etherscanApiKey: 'test', cooldownMs: 0, autoDiscover: false,
    fetchImpl: withMarkets(async () => json({ result: [row, { ...row }, { ...row, value: '120001' }] })) });
  mon.addWallet({ address: row.from, label: '참고' });
  assert.equal((await mon.pollOnce()).alerts.length, 2);
  assert.equal((await mon.pollOnce()).alerts.length, 0);
});
