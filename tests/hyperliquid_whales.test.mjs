import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeHlAddress,
  parseClearinghouseState,
  diffPositions,
  liqWarningStep,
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

// ---- one wallet, twenty seconds at a time -----------------------------------------------------------------------------------
const WALLET = '0x' + 'a1'.repeat(20);
function rig({ dir = null } = {}) {
  const w = { t: Date.parse('2026-12-27T12:00:00Z'), pos: [], btc: 100_000, answer: null, asked: [] }, sent = [];
  const state = () => ({ marginSummary: { accountValue: '1000000' }, assetPositions: w.pos.map(p => ({ position: { coin: p.coin || 'BTC', szi: String(p.sz), entryPx: '100000', positionValue: String(Math.abs(p.sz) * w.btc), unrealizedPnl: '0', liquidationPx: p.liq == null ? null : String(p.liq), leverage: { type: 'cross', value: 10 } } })) });
  const tracker = new HyperliquidWhaleTracker({ directory: dir, now: () => w.t, alertsEnabled: true, sendAlert: async (text, meta) => { sent.push({ text, meta }); }, fetcher: async (u, q) => {
    const b = JSON.parse(q.body); w.asked.push(b.type);
    if (w.answer) return w.answer(b);
    return json(b.type === 'allMids' ? { BTC: String(w.btc) } : b.type === 'clearinghouseState' ? state() : []);
  } });
  return { w, sent, tracker, poll: async (seconds = 20) => { w.t += seconds * 1000; return tracker.pollOnce(); } };
}

test('a position built up in small steps (TWAP) is told of with the sum, at most once in ten minutes, and so is its end', async () => {
  const { w, sent, tracker, poll } = rig(); tracker.addWallet({ address: WALLET, label: 'A' }); await poll();
  let sz = 0;
  for (let i = 0; i < 180; i++) { sz += 0.4; w.pos = [{ sz }]; await poll(); }
  const up = sent.length; assert.match(sent[0].text, /신규 롱 진입/); assert.ok(up >= 5 && up <= 8, String(up));
  for (let i = 0; i < 180; i++) { sz -= 0.4; w.pos = sz > 1e-6 ? [{ sz }] : []; await poll(); }
  assert.match(sent.at(-1).text, /전량 청산/); assert.ok(sent.length - up <= 8, String(sent.length - up));
});

test('an answer without positions, or one that came to nothing, is not a close', async () => {
  const { w, sent, tracker, poll } = rig(); w.pos = [{ sz: 20 }]; tracker.addWallet({ address: WALLET, label: 'A' }); await poll();
  for (const bad of [{}, null, { error: 'x' }]) { w.answer = () => json(bad); await poll(); }
  w.answer = null; await poll(); assert.deepEqual(sent, []);
});

test('liquidation levels: each once, not on the way back, again only after the price went well away', () => {
  let warned = null; const said = [];
  for (const d of [8, 4.9, 4.2, 1.9, 1.2, 2.1, 2.9, 1.8, 3.1, 1.9, 7.4, 8, 4.8]) { const r = liqWarningStep(d, warned); warned = r.warned; if (r.tell) said.push([d, r.tell]); }
  assert.deepEqual(said, [[4.9, 5], [1.9, 2], [1.9, 2], [4.8, 5]]);
});

test('a position that is always near its liquidation price does not ring all night, nor after a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hlw-'));
  try {
    const a = rig({ dir }); a.w.pos = [{ sz: 20, liq: 98_800 }]; a.tracker.addWallet({ address: WALLET, label: 'A' });
    for (let i = 0; i < 200; i++) await a.poll();
    assert.equal(a.sent.length, 0, 'near from the first look on: noted, not told');
    const b = rig({ dir }); b.w.t = a.w.t; b.w.pos = a.w.pos; for (let i = 0; i < 5; i++) await b.poll(); assert.equal(b.sent.length, 0);
    b.w.pos = [{ sz: 20, liq: 90_000 }]; await b.poll(); b.w.btc = 91_500; await b.poll(); await b.poll(); b.w.btc = 92_100; await b.poll();
    assert.deepEqual(b.sent.map(s => s.meta.urgent), [true], 'once at 1.6%, nothing at 2.3%');
    const c = rig({ dir }); c.w.t = b.w.t; c.w.pos = b.w.pos; c.w.btc = 91_500; await c.poll(); assert.equal(c.sent.length, 0, 'told before the restart');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('after HTTP 429 nothing is asked for a minute; after a long break the changes are listed, not rung for', async () => {
  const { w, sent, tracker, poll } = rig(); w.pos = [{ sz: 5 }]; tracker.addWallet({ address: WALLET, label: 'A' }); await poll();
  w.answer = b => (b.type === 'allMids' ? json({}) : { ok: false, status: 429, json: async () => ({}) }); await poll();
  const n = w.asked.length; await poll(); assert.equal(w.asked.length, n); w.answer = null;
  w.pos = [{ sz: -30 }]; await poll(3 * 86_400); assert.equal(sent.length, 0); assert.match(tracker.getView().events[0].text, /꺼져 있던 동안/);
  w.pos = [{ sz: -60 }]; await poll(700); assert.equal(sent.length, 0); await poll(); w.pos = [{ sz: 20 }]; await poll(); assert.match(sent[0].text, /숏→롱/);
});
