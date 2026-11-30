import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scoreCrimeCandidate, formatCrimeRadarAlert, CrimePumpRadar } from '../crime_radar.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'signal-lab-crime-radar-'));

test('scoreCrimeCandidate ranks small-cap OI buildup + negative funding + on-chain outflow high and flags CEX inflow as TOP_WARNING', () => {
  // Majors & TradFi excluded
  assert.equal(scoreCrimeCandidate({ symbol: 'BTCUSDT', lastPrice: 60000, quoteVolume24hUSD: 50_000_000 }), null);
  assert.equal(scoreCrimeCandidate({ symbol: 'NCSKANTHROPIC2USDUSDT', lastPrice: 105, quoteVolume24hUSD: 10_000_000 }), null);

  // High-conviction pre-pump candidate
  const cand = scoreCrimeCandidate({
    symbol: 'EVAAUSDT',
    lastPrice: 3.2,
    change24hPct: 28,
    quoteVolume24hUSD: 20_000_000,
    oiUSD: 14_000_000,
    prevOiUSD: 9_000_000,
    fundingRate: -0.0018,
    onchainEvents: [{ symbol: 'EVAA', kind: 'INSIDER_CEX_OUTFLOW' }],
  });
  assert.ok(cand.score >= 85, `expected >= 85, got ${cand.score}`);
  assert.equal(cand.stage, 'HIGH_ALERT');
  assert.equal(cand.onchainFlag, 'INSIDER_OUTFLOW');
  assert.equal(cand.topWarning, false);
  const txt = formatCrimeRadarAlert(cand);
  assert.match(txt, /크라임 후보/);
  assert.match(txt, /EVAAUSDT/);

  // Top warning when insider CEX inflow arrives
  const top = scoreCrimeCandidate({
    symbol: 'EVAAUSDT',
    lastPrice: 13.0,
    change24hPct: 450,
    quoteVolume24hUSD: 80_000_000,
    oiUSD: 25_000_000,
    fundingRate: -0.0002,
    onchainEvents: [{ symbol: 'EVAA', kind: 'INSIDER_CEX_INFLOW' }],
  });
  assert.equal(top.topWarning, true);
  assert.equal(top.stage, 'TOP_WARNING');
  assert.match(formatCrimeRadarAlert(top), /고점경보/);
});

test('CrimePumpRadar scans BingX tickers, tracks OI delta across scans, alerts once per cooldown, and persists state', async () => {
  const dir = tmp();
  const sent = [];
  let oiVal = 8_000_000;
  const radar = new CrimePumpRadar({
    directory: dir,
    enabled: true,
    sendTelegram: true,
    alertMinScore: 70,
    cooldownMs: 3600_000,
    fetchTickers: async () => [
      { symbol: 'BTC-USDT', lastPrice: '60000', quoteVolume: '900000000', priceChangePercent: '2' },
      { symbol: 'FOOUSDT', venueSymbol: 'FOO-USDT', lastPrice: '1.25', quoteVolume: '12000000', priceChangePercent: '24' },
    ],
    fetchSymbolMetrics: async () => ({ oiUSD: oiVal, fundingRate: -0.0016 }),
    getOnchainEvents: () => [{ symbol: 'FOO', kind: 'CEX_OUTFLOW', timestamp: Date.now() - 60_000 }],
    sendText: async text => { sent.push(text); },
  });

  const r1 = await radar.scanOnce();
  assert.equal(r1.ok, true);
  assert.equal(r1.candidates.length, 1);
  assert.equal(r1.candidates[0].symbol, 'FOOUSDT');
  assert.ok(r1.candidates[0].score >= 70);
  assert.equal(sent.length, 1);

  // Second scan with higher OI still respects cooldown (no duplicate spam)
  oiVal = 12_000_000;
  const r2 = await radar.scanOnce();
  assert.equal(r2.candidates[0].oiChangePct, 50);
  assert.equal(sent.length, 1);

  // Reload from disk preserves candidates & prevOi
  const reloaded = new CrimePumpRadar({ directory: dir });
  assert.equal(reloaded.status().candidates.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});
