import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DailyBacktestScheduler,
  simulateLadderReplay,
  formatDailyBacktestTelegram,
  kstParts,
} from '../daily_backtest.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'daily-bt-'));

test('DailyBacktestScheduler runs once per KST day at 03:30 KST, replays signals, persists state, and formats Telegram digest', async t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // 2026-12-03 03:29 KST = 2026-12-02T18:29:00Z
  let clock = Date.parse('2026-12-02T18:29:00Z');
  assert.equal(kstParts(clock).day, '2026-12-03');

  // Write 2 recent signals into scalp-signals.jsonl
  const tSig1 = clock - 3 * 3600_000;
  const tSig2 = clock - 2 * 3600_000;
  const sigLines = [
    JSON.stringify({ at: tSig1, symbol: 'SOLUSDT', kind: 'MOVE_REVERSAL', direction: 'LONG', score: { score: 82 }, plan: { entry: 100, leverage: 10, spacingPct: 2.5 } }),
    JSON.stringify({ at: tSig2, symbol: 'XRPUSDT', kind: 'MOVE_REVERSAL', direction: 'SHORT', score: { score: 85 }, plan: { entry: 1.0, leverage: 10, spacingPct: 2.5 } }),
  ].join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'scalp-signals.jsonl'), sigLines);

  const mockBars = async (sym, startMs) => {
    if (sym === 'SOLUSDT') {
      // Runs +2% then pulls back 0.6% -> Strategy E 30% TP1 + 0.5% trail win
      return [
        { t: tSig1, o: 100, h: 101.2, l: 99.8, c: 101.0 },
        { t: tSig1 + 5 * 60_000, o: 101.0, h: 102.2, l: 100.9, c: 102.0 },
        { t: tSig1 + 10 * 60_000, o: 102.0, h: 102.1, l: 101.5, c: 101.6 },
      ];
    }
    // XRPUSDT SHORT: drops -1.8% then bounces +0.6% -> TP1 + trail win
    return [
      { t: tSig2, o: 1.0, h: 1.002, l: 0.988, c: 0.99 },
      { t: tSig2 + 5 * 60_000, o: 0.99, h: 0.991, l: 0.980, c: 0.982 },
      { t: tSig2 + 10 * 60_000, o: 0.982, h: 0.987, l: 0.981, c: 0.986 },
    ];
  };

  const sent = [];
  const sched = new DailyBacktestScheduler({
    directory: dir,
    fetchBars: mockBars,
    sendText: async text => sent.push(text),
    runHourKst: 3,
    runMinuteKst: 30,
    now: () => clock,
  });

  // At 03:29 KST -> should not run yet
  assert.equal(sched.shouldRunNow(), false);
  assert.equal(await sched.tick(), null);

  // At 03:30 KST -> runs once and sends Telegram digest
  clock = Date.parse('2026-12-02T18:30:00Z');
  assert.equal(sched.shouldRunNow(), true);
  const rep = await sched.tick();
  assert.equal(rep.ok, true);
  assert.equal(rep.current.trades, 2);
  assert.equal(rep.current.wins, 2);
  assert.equal(rep.current.winRatePct, 100);
  assert.ok(rep.current.netUSD > 0);
  assert.equal(rep.alternatives.length, 3);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /일일 자동 백테스트/);
  assert.match(sent[0], /2026-12-03/);

  // Same KST day after restart -> does NOT run again
  const sched2 = new DailyBacktestScheduler({
    directory: dir,
    fetchBars: mockBars,
    sendText: async text => sent.push(text),
    runHourKst: 3,
    runMinuteKst: 30,
    now: () => clock + 3600_000,
  });
  assert.equal(sched2.shouldRunNow(), false);
  assert.equal(sched2.status().lastRunDayKst, '2026-12-03');

  // Pure simulateLadderReplay also detects -75% ROE FINAL_LINE stop cleanly
  const flRes = simulateLadderReplay(
    { at: tSig1, symbol: 'BADUSDT', direction: 'SHORT', plan: { entry: 100, leverage: 10, spacingPct: 3.0 } },
    [
      { t: tSig1, o: 101.0, h: 103.2, l: 101.0, c: 103.0 },
      { t: tSig1 + 5 * 60_000, o: 103.0, h: 118, l: 103.0, c: 117 },
    ],
    { tpNetPct: 0.8, partialPct: 30, trailPct: 0.5, euMult: 1.0, delay34: true },
  );
  assert.equal(flRes.reason, 'FINAL_LINE');
  assert.ok(flRes.net < 0);
  assert.match(formatDailyBacktestTelegram(rep), /대안 비교/);
});
