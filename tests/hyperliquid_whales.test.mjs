import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeHlAddress,
  parseClearinghouseState,
  diffPositions,
  HyperliquidWhaleTracker,
} from '../hyperliquid_whales.mjs';

const json = data => ({ ok: true, status: 200, json: async () => data });

test('parseClearinghouseState and diffPositions classify open, flip, close, and liquidation distance accurately', () => {
  assert.equal(normalizeHlAddress('0xAbCdEf0123456789aBcDeF0123456789AbCdEf01'), '0xabcdef0123456789abcdef0123456789abcdef01');
  assert.equal(normalizeHlAddress('not-an-address'), '');

  const s1 = parseClearinghouseState({
    marginSummary: { accountValue: '500000', totalMarginUsed: '100000', totalNtlPos: '200000' },
    assetPositions: [
      { position: { coin: 'BTC', szi: '2.0', entryPx: '100000', positionValue: '200000', unrealizedPnl: '2000', returnOnEquity: '0.02', liquidationPx: '95500', leverage: { type: 'cross', value: 10 } } },
    ],
  }, { BTC: '100000' });
  assert.equal(s1.positions.length, 1);
  assert.equal(s1.positions[0].side, 'LONG');
  assert.equal(s1.positions[0].liqDistPct, 4.5);

  const s2 = parseClearinghouseState({
    marginSummary: { accountValue: '505000', totalMarginUsed: '120000', totalNtlPos: '300000' },
    assetPositions: [
      { position: { coin: 'BTC', szi: '-1.5', entryPx: '101000', positionValue: '151500', unrealizedPnl: '0', liquidationPx: '106000', leverage: { type: 'cross', value: 10 } } },
      { position: { coin: 'ETH', szi: '50', entryPx: '3000', positionValue: '150000', unrealizedPnl: '500', liquidationPx: '2700', leverage: { type: 'cross', value: 5 } } },
    ],
  }, { BTC: '101000', ETH: '3000' });

  const diffs = diffPositions(s1.positions, s2.positions, { minUSD: 50_000 });
  assert.equal(diffs.find(d => d.coin === 'BTC')?.kind, 'FLIP_SHORT');
  assert.equal(diffs.find(d => d.coin === 'ETH')?.kind, 'OPEN_LONG');
});

test('HyperliquidWhaleTracker seeds silently, detects position opens with TWAP fill summary, and triggers urgent <=2% liquidation warning', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sig-hl-whales-'));
  const addr = '0x1111111111111111111111111111111111111111';
  let clock = Date.parse('2026-12-27T05:00:00Z');
  let phase = 1;
  const sent = [];

  const mockFetcher = async (_url, opt) => {
    const body = JSON.parse(opt.body);
    if (body.type === 'allMids') return json({ BTC: phase === 3 ? '91500' : '100000', SOL: '200' });
    if (body.type === 'clearinghouseState') {
      if (phase === 1) {
        return json({ marginSummary: { accountValue: '1000000' }, assetPositions: [] });
      }
      if (phase === 2) {
        return json({
          marginSummary: { accountValue: '1000000', totalMarginUsed: '50000', totalNtlPos: '200000' },
          assetPositions: [
            { position: { coin: 'BTC', szi: '2', entryPx: '100000', positionValue: '200000', unrealizedPnl: '0', liquidationPx: '90000', leverage: { type: 'cross', value: 10 } } },
          ],
        });
      }
      // Phase 3: price drops near liquidation (91500 vs 90000 -> 1.64% distance -> urgent!)
      return json({
        marginSummary: { accountValue: '983000', totalMarginUsed: '50000', totalNtlPos: '183000' },
        assetPositions: [
          { position: { coin: 'BTC', szi: '2', entryPx: '100000', positionValue: '183000', unrealizedPnl: '-17000', liquidationPx: '90000', leverage: { type: 'cross', value: 10 } } },
        ],
      });
    }
    if (body.type === 'userFillsByTime') return json([{ coin: 'BTC', sz: '1.5', px: '99950', closedPnl: '0' }]);
    if (body.type === 'userTwapSliceFillsByTime') return json([{ fill: { coin: 'BTC', sz: '0.5', px: '100150', closedPnl: '0' } }]);
    throw Error('unexpected ' + body.type);
  };

  try {
    const tracker = new HyperliquidWhaleTracker({
      directory: dir,
      fetcher: mockFetcher,
      now: () => clock,
      alertsEnabled: true,
      sendAlert: async (text, meta) => { sent.push({ text, meta }); },
    });
    tracker.addWallet({ address: addr, label: '하리큰손A' });

    // Phase 1: baseline seed -> 0 alerts
    const r1 = await tracker.pollOnce();
    assert.equal(r1.alerts.length, 0);

    // Phase 2: opens 2 BTC long ($200k) with TWAP slice -> fires OPEN_LONG alert
    phase = 2; clock += 20_000;
    const r2 = await tracker.pollOnce();
    assert.equal(r2.alerts.length, 1);
    assert.equal(r2.alerts[0].kind, 'OPEN_LONG');
    assert.equal(r2.alerts[0].fillSummary.twap, true);
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /신규 롱 진입/);
    assert.match(sent[0].text, /TWAP 포함/);

    // Phase 3: price approaches liquidation within 1.64% -> fires LIQ_NEAR urgent breakthrough
    phase = 3; clock += 20_000;
    const r3 = await tracker.pollOnce();
    assert.equal(r3.alerts.length, 1);
    assert.equal(r3.alerts[0].kind, 'LIQ_NEAR');
    assert.equal(r3.alerts[0].urgent, true);
    assert.equal(sent[1].meta.urgent, true);
    assert.match(sent[1].text, /청산 근접/);

    // Reload from disk verifies persistence
    const reloaded = new HyperliquidWhaleTracker({ directory: dir });
    assert.equal(reloaded.getView().wallets.length, 1);
    assert.equal(reloaded.getView().events.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
