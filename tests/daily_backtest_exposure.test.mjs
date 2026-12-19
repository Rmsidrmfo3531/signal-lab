// v7 exposure alternatives of the daily backtest (daily_backtest.mjs, user approved 2026-12-09 09:51 KST): replay only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {
  DailyBacktestScheduler,
  DAILY_BACKTEST_VERSION,
  REPLAY_UNSIMULATED,
  EXPOSURE_UNSIMULATED,
  EXPOSURE_DEFAULTS,
  defaultReplayPackages,
  selectReplaySignals,
  simulateLadderReplay,
  ladderReplayStepper,
  applyPortfolioRules,
  runExposureReplay,
  ladderWorstLossUSD,
  exposureWindowMetrics,
  exposurePeriod,
  curveDrawdownUSD,
  curveDays,
  judgeExposure,
  exposureAltSpecs,
  formatExposureTelegram,
  formatAbcTelegram,
  splitTelegramText,
  kstParts,
} from '../daily_backtest.mjs';
import {ladderReserve, planLadder, ladderTpPrice} from '../scalp_ladder.mjs';
import {syntheticReplayInput} from './fixtures/daily_backtest_synthetic.mjs';

const M = 60_000, H = 3600_000, B = 5 * M;
const T0 = Date.parse('2026-12-07T01:00:00Z'); // 10:00 KST (ASIA); KST midnight = T0 + 14 h; funding at T0 + 7 h, 15 h, 23 h
const NOW = T0 + 40 * H;
const C = 312.5, TAKER = 0.0006, RES = 0.0004, UNIT = 100 / 14; // A ladder 2·2·4·6 = $100
const near = (a, b, msg, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);
const live = () => defaultReplayPackages().live;
/** A prepared signal (selectReplaySignals shape): entry 100, leverage 10, spacing 3 %, A grade (LONG $100, SHORT 0.5x $50). */
const sig = (symbol, direction, at, extra = {}) => ({symbol, direction, at, entry: 100, leverage: 10, spacingPct: 3, spacingSource: 'TEST', sizeMult: 1, score: 82, grade: 'A', ...extra});
const bar = (t, o, h, l, c) => ({t, o, h, l, c});
const flatFrom = (list, from, px, n) => { for (let i = 0; i < n; i++) list.push(bar(from + i * B, px, px + 0.05, px - 0.05, px)); return list; };
/** Flat at 100 for 30 h: no add (3 % below), no TP (≈ +0.96 %), closed by the 24 h cap. */
const flat = t0 => flatFrom([], t0, 100, 12 * 30);
/** LONG 100: step 2 at 97 (bar 1), step 3 at 94.09 (bar 2), step 4 at 91.2673 (bar 3; wick bars, no adverse-candle delay),
 * then flat 93.5 (no TP, no line) until the 8 h full-step cap. */
const deep = t0 => flatFrom([bar(t0, 100, 100.05, 99.95, 100), bar(t0 + B, 100, 100.05, 96.95, 97.5), bar(t0 + 2 * B, 97.5, 97.55, 94.05, 96), bar(t0 + 3 * B, 96, 96.05, 91, 93.5)], t0 + 4 * B, 93.5, 12 * 30);
const avgOf = (margins, prices) => margins.reduce((a, m) => a + m, 0) / margins.reduce((a, m, i) => a + m / prices[i], 0);
const qtyOf = (margins, prices, lev = 10) => margins.reduce((a, m, i) => a + m * lev / prices[i], 0);
const P4 = [100, 97, 97 * 0.97, 97 * 0.97 * 0.97];
const run = (signals, barsBy, rule = {}, cfg = live()) => runExposureReplay(signals, new Map(Object.entries(barsBy)), cfg, {rule, capitalUSD: C, now: NOW});
const syms = r => r.rows.map(x => x.symbol);

test('v7: the replay is a bar stepper — simulateLadderReplay rows unchanged; with no rule the side-by-side replay takes exactly applyPortfolioRules\' rows (both packages, deep ladders)', async () => {
  // simulateLadderReplay == the stepper run to the end, on every row of a seeded replay.
  for (const [seed, opts] of [[777, {signals: 240, symbols: 10}], [4242, {signals: 300, symbols: 8, days: 20}]]) {
    const inp = syntheticReplayInput(seed, opts), bars = new Map();
    const recs = inp.signals.map(s => ({kind: 'MOVE_REVERSAL', venue: 'TESTNET', ...s}));
    for (const s of inp.signals) if (!bars.has(s.symbol)) bars.set(s.symbol, await inp.fetchBars(s.symbol, 0, inp.now));
    for (const [name, cfg] of Object.entries(defaultReplayPackages())) {
      const list = selectReplaySignals(recs, cfg).signals;
      const raw = list.map(s => simulateLadderReplay(s, bars.get(s.symbol), cfg)).filter(Boolean);
      for (const r of raw) if (r.open && r.exitAt < inp.now - 30 * M) r.reason = 'DATA_END';
      const want = applyPortfolioRules(raw, cfg);
      const got = runExposureReplay(list, bars, cfg, {now: inp.now});
      assert.deepEqual(got.rows, want.rows, `${seed} ${name}: same rows`);
      assert.deepEqual(got.skipped, want.skipped, `${seed} ${name}: same skips`);
      assert.equal(got.blocked.length, 0);
      assert.ok(raw.some(r => r.filled >= 4) && want.rows.some(r => r.filled >= 3), `${seed}: deep ladders inside`);
    }
  }
  // The stepper by hand: state right after the entry, then bar by bar.
  const st = ladderReplayStepper(sig('DEEP', 'LONG', T0 + 30_000), deep(T0), live());
  assert.deepEqual([st.initial.filled, st.initial.margin, st.initial.close, st.plannedMarginUSD], [1, 2 * UNIT, 100, 100]);
  for (let k = 2; k <= 4; k++) { assert.equal(st.step(), null); }
  assert.equal(st.step(), null);
  assert.equal(st.state().filled, 4);
  near(st.state().avg, avgOf([2, 2, 4, 6].map(u => u * UNIT), P4), 'avg of the four fills');
});

test('maxSide2: a third same-side entry is held (A, B taken, C held); the slot it leaves lets a SHORT in that the package\'s 3-open cap kept out', () => {
  const signals = [sig('A', 'LONG', T0 + 30_000), sig('B', 'LONG', T0 + B + 30_000), sig('C', 'LONG', T0 + 2 * B + 30_000), sig('D', 'SHORT', T0 + 3 * B + 30_000)];
  const barsBy = {A: flat(T0), B: flat(T0), C: flat(T0), D: flat(T0)};
  const pkg = run(signals, barsBy), alt = run(signals, barsBy, {maxSameSide: 2});
  assert.deepEqual(syms(pkg), ['A', 'B', 'C']);
  assert.deepEqual(pkg.skipped, {MAX_OPEN_POSITIONS: 1});
  assert.deepEqual(syms(alt), ['A', 'B', 'D']);
  assert.deepEqual(alt.skipped, {ALT_MAX_SAME_SIDE: 1});
  assert.deepEqual(alt.blocked.map(b => [b.symbol, b.reason]), [['C', 'ALT_MAX_SAME_SIDE']]);
  // What the held entry made alone (the independent replay of the package setting): a 24 h flat trade, fees only = avoided loss.
  const indep = new Map(signals.map(s => { const r = simulateLadderReplay(s, barsBy[s.symbol], live()); return [`${r.symbol}|${r.direction}|${r.at}`, r]; }));
  const m = exposureWindowMetrics(alt, {indepByKey: indep, packageRows: pkg.rows});
  const c = indep.get(`C|LONG|${T0 + 2 * B + 30_000}`);
  assert.ok(c.net < 0 && c.reason === 'MAX_HOLD');
  assert.deepEqual(m.blockedEntries, {n: 1, forgoneProfitUSD: 0, avoidedLossUSD: +(-c.net).toFixed(2), open: 0});
  assert.deepEqual([m.vsPackage.altOnly.n, m.vsPackage.packageOnly.n], [1, 1], 'D only in the alternative, C only in the package');
  // maxSide2Deep3 holds the same here (no ladder reached step 3).
  assert.deepEqual(syms(run(signals, barsBy, {maxSameSide: 2, blockSideDepth: 3})), ['A', 'B', 'D']);
});

test('deep3BlockSide / deep4BlockSide: from the bar the 3rd (4th) step fills, while that position is open and not a runner, a new same-side entry is held; the other side and runners are not', () => {
  const at = T0 + 30_000, barsBy = {DEEP: deep(T0), X: flat(T0), RUN: null};
  const pair = (x, rule) => syms(run([sig('DEEP', 'LONG', at), x], barsBy, rule));
  // DEEP: step 2 at bar T0 + 5 m, step 3 at T0 + 10 m, step 4 at T0 + 15 m (the replay's fill times are the bar opens).
  assert.deepEqual(run([sig('DEEP', 'LONG', at)], barsBy).rows[0].fillTimes, [at, T0 + B, T0 + 2 * B, T0 + 3 * B]);
  const after3 = sig('X', 'LONG', T0 + 2 * B + 30_000), after4 = sig('X', 'LONG', T0 + 3 * B + 30_000);
  assert.deepEqual(pair(after3, {}), ['DEEP', 'X'], 'the package lets it in (1 open < the deep-ladder cap 2)');
  assert.deepEqual(pair(after3, {blockSideDepth: 3}), ['DEEP']);
  assert.deepEqual(pair(after3, {blockSideDepth: 4}), ['DEEP', 'X'], 'step 4 not filled yet');
  assert.deepEqual(pair(after4, {blockSideDepth: 4}), ['DEEP']);
  assert.deepEqual(pair(after4, {blockSideDepth: 3}), ['DEEP']);
  assert.deepEqual(pair(sig('X', 'LONG', T0 + 2 * B), {blockSideDepth: 3}), ['DEEP'], 'from the fill bar open ("직후부터")');
  assert.deepEqual(pair(sig('X', 'LONG', T0 + 2 * B - 1), {blockSideDepth: 3}), ['DEEP', 'X'], 'one ms before: step 2 only');
  assert.deepEqual(pair(sig('X', 'SHORT', T0 + 2 * B + 30_000), {blockSideDepth: 3}), ['DEEP', 'X'], 'the other side is not held');
  assert.deepEqual(run([sig('DEEP', 'LONG', at), after3], barsBy, {blockSideDepth: 3}).blocked.map(b => b.reason), ['ALT_SIDE_DEPTH']);
  // A ladder at step 3 that took its partial TP (a runner on its break-even stop) holds nothing.
  barsBy.RUN = flatFrom([bar(T0, 100, 100.05, 99.95, 100), bar(T0 + B, 100, 100.05, 96.95, 97.5), bar(T0 + 2 * B, 97.5, 97.55, 94.05, 96), bar(T0 + 3 * B, 96, 97.3, 95.9, 97.2)], T0 + 4 * B, 97.2, 12 * 30);
  const r = run([sig('RUN', 'LONG', at)], barsBy).rows[0];
  assert.deepEqual([r.filled, r.runnerAt, r.reason], [3, T0 + 3 * B, 'RUNNER_TIME']);
  assert.deepEqual(syms(run([sig('RUN', 'LONG', at), sig('X', 'LONG', T0 + 3 * B + 30_000)], barsBy, {blockSideDepth: 3})), ['RUN', 'X']);
  assert.deepEqual(syms(run([sig('RUN', 'LONG', at), sig('X', 'LONG', T0 + 2 * B + 30_000)], barsBy, {blockSideDepth: 3})), ['RUN']);
});

test('an add held: that step and every later one are skipped; average, quantity, TP, the final line and the 24 h cap follow the filled steps (no 8 h full-step cap)', () => {
  const cfg = live(), s = sig('DEEP', 'LONG', T0 + 30_000), bars = deep(T0);
  const runGate = stopAt => { const st = ladderReplayStepper(s, bars, cfg); while (st.hasNext()) { const r = st.step(ctx => ctx.step < stopAt); if (r) return r; } return st.finish(); };
  const full = simulateLadderReplay(s, bars, cfg);
  assert.deepEqual([full.filled, full.reason, full.fullStepCapped, full.exitAt], [4, 'MAX_HOLD', true, T0 + 3 * B + 8 * H], 'package: 8 h after the 4th fill');
  assert.ok(!('addsStopped' in full), 'package rows carry nothing new');
  // Held at step 4: 3 steps, never "full" -> the 24 h cap from the entry (the executor's STOPPED ladder).
  const s4 = runGate(4);
  assert.deepEqual([s4.filled, s4.reason, s4.fullStepCapped], [3, 'MAX_HOLD', false]);
  assert.equal(s4.exitAt, Math.ceil((T0 + 30_000 + 24 * H) / B) * B);
  assert.deepEqual(s4.addsStopped, {at: T0 + 3 * B, step: 4, skippedSteps: 1});
  near(s4.marginUSD, 8 * UNIT, 'margin of 3 steps', 1e-4);
  const m3 = [2, 2, 4].map(u => u * UNIT), q3 = qtyOf(m3, P4), a3 = avgOf(m3, P4);
  const fund = [T0 + 7 * H, T0 + 15 * H, T0 + 23 * H].reduce((a) => a + 0.0001 * q3 * 93.5, 0);
  const fees = m3.reduce((a, m) => a + m * 10 * TAKER, 0) + 93.5 * q3 * TAKER;
  near(s4.net, +((93.5 - a3) * q3 - fees - fund).toFixed(4), 'net from the 3 filled steps', 1e-3);
  // Held at step 3: average of 2 steps (98.477) -> its line 0.925 x avg is hit in the bar that would have filled step 4.
  const s3 = runGate(3), m2 = [2, 2].map(u => u * UNIT), a2 = avgOf(m2, P4), q2 = qtyOf(m2, P4), line2 = a2 * (1 - 0.075);
  assert.deepEqual([s3.filled, s3.reason, s3.exitAt, s3.addsStopped.step, s3.addsStopped.skippedSteps], [2, 'EMERGENCY_ROE_STOP', T0 + 3 * B, 3, 2]);
  near(s3.net, +((line2 - a2) * q2 - m2.reduce((a, m) => a + m * 10 * TAKER, 0) - line2 * q2 * TAKER).toFixed(4), '−75 % ROE on the 2-step margin + fees', 1e-3);
  near(-(line2 - a2) * q2, 4 * UNIT * 0.75, 'the line loss is 75 % of the filled margin');
  // Held at step 3, then a rebound: the TP is the 2-step average's (not the package's 3-step one).
  const reb = flatFrom([bar(T0, 100, 100.05, 99.95, 100), bar(T0 + B, 100, 100.05, 96.95, 97.5), bar(T0 + 2 * B, 97.5, 97.55, 94.05, 96), bar(T0 + 3 * B, 96, 99.5, 95.9, 99.3), bar(T0 + 4 * B, 99.3, 99.3, 98.8, 98.9)], T0 + 5 * B, 98.9, 12 * 30);
  const st = ladderReplayStepper(s, reb, cfg); let r = null; while (!r && st.hasNext()) r = st.step(ctx => ctx.step < 3);
  const tp2 = ladderTpPrice({direction: 'LONG', avg: a2, takerRate: TAKER, tpNetPct: cfg.tpNetPct, reservePct: cfg.reservePct});
  const trail = 99.5 * (1 - cfg.trailPct / 100);
  assert.deepEqual([r.filled, r.runnerAt, r.reason, r.partial], [2, T0 + 3 * B, 'RUNNER_TRAIL', true]);
  const p1 = q2 * 0.3, fees2 = m2.reduce((a, m) => a + m * 10 * TAKER, 0) + tp2 * p1 * TAKER + trail * (q2 - p1) * TAKER;
  near(r.net, +((tp2 - a2) * p1 + (trail - a2) * (q2 - p1) - fees2).toFixed(4), '30 % at the 2-step TP, the rest at the trail', 1e-3);
  const pk = simulateLadderReplay(s, reb, cfg);
  assert.equal(pk.filled, 3, 'the package filled step 3 and took its TP at the 3-step average');
  assert.notEqual(pk.net, r.net);
});

test('loss budget: the open / new worst loss is the executor\'s reserveRiskUSD (fixed while steps fill, 0 for a runner, filled margin once stopped); a closed trade moves from ΣR to D, never both', () => {
  const cfg = live();
  // The new A LONG ladder: ladderReserve on the whole planned margin = what #ladderPlan books for the same plan.
  const st = ladderReplayStepper(sig('DEEP', 'LONG', T0 + 30_000), deep(T0), cfg);
  const W = ladderWorstLossUSD(st, null);
  near(W, 100 * 0.75 + 100 * 10 * (2 * TAKER + RES), 'M x 75 % + M x lev x (2 taker + reserve)');
  const plan = planLadder({symbolCapUSD: C * 0.4 * 0.8, maxCapUSD: C * 0.4, leverage: 10, price: 100, quantityStep: '0.0001', minQty: 0.0001, sizeMult: 1, steps: cfg.steps});
  near(W, ladderReserve({totalMarginUSD: plan.totalMarginUSD, leverage: 10, finalLineRoePct: 75, takerRate: TAKER, reservePct: RES}).riskUSD, 'executor reserveRiskUSD', 1e-4);
  // The same before and after every fill (the filled steps' fees are inside it, never added again).
  near(ladderWorstLossUSD(st, st.initial), W, 'right after the entry');
  for (let i = 0; i < 6; i++) { st.step(); near(ladderWorstLossUSD(st, st.state()), W, `after bar ${i}`); }
  assert.equal(st.state().filled, 4);
  // SHORT A at 0.5x; a stopped ladder: its filled margin; a runner: 0.
  near(ladderWorstLossUSD(ladderReplayStepper(sig('X', 'SHORT', T0 + 30_000), flat(T0), cfg), null), 50 * 0.766, 'SHORT A $50');
  const stopped = ladderReplayStepper(sig('DEEP', 'LONG', T0 + 30_000), deep(T0), cfg);
  for (let i = 0; i < 4; i++) stopped.step(ctx => ctx.step < 3);
  near(ladderWorstLossUSD(stopped, stopped.state()), 4 * UNIT * 0.766, 'stopped at 2 steps: the filled margin');
  assert.equal(ladderWorstLossUSD(st, {...st.state(), runner: true}), 0);
  // The X rationale: one full ladder of every grade as % of the capital.
  const specs = exposureAltSpecs(cfg).map(s => s.key);
  assert.deepEqual(specs, ['size07', 'maxSide2', 'deep3BlockSide', 'deep4BlockSide', 'maxSide2Deep3', 'budgetEntry10', 'budgetEntry15', 'budgetEntry25', 'budgetEntry40',
    'budgetEntryAdd10', 'budgetEntryAdd15', 'budgetEntryAdd25', 'budgetEntryAdd40', 'softPause5', 'softPause7']);
  assert.deepEqual(EXPOSURE_DEFAULTS.budgetPcts, [10, 15, 25, 40]);

  // Entries: X = 25 % ($78.125) admits one A LONG ($76.6), not a second one while it is open.
  const at = T0 + 30_000, two = [sig('A', 'LONG', at), sig('B', 'LONG', at + B)];
  const r25 = run(two, {A: flat(T0), B: flat(T0)}, {budgetPct: 25});
  assert.deepEqual(syms(r25), ['A']);
  const b = r25.blocked[0];
  assert.equal(b.reason, 'ALT_BUDGET');
  near(b.dayLossUSD, 0, 'D'); near(b.openWorstUSD, W, 'ΣR = A', 1e-4); near(b.newWorstUSD, W, 'W_new', 1e-4); near(b.limitUSD, 78.125, 'X');
  assert.deepEqual(syms(run(two, {A: flat(T0), B: flat(T0)}, {budgetPct: 50})), ['A', 'B']);
  // A trade closed at its final line (bar T0 + 20 m): in its exit bar still open (ΣR, no D); after it only in D.
  const crash = flatFrom([...deep(T0).slice(0, 4), bar(T0 + 4 * B, 93.5, 93.55, 86, 87)], T0 + 5 * B, 87, 12 * 30);
  const d = run([sig('DEEP', 'LONG', at)], {DEEP: crash}).rows[0];
  assert.deepEqual([d.reason, d.exitAt], ['FINAL_LINE', T0 + 4 * B]);
  assert.ok(-d.net < W, `the line loss ${d.net} stays inside its reserve ${W}`);
  const probe = (t, pct = 25) => run([sig('DEEP', 'LONG', at), sig('Y', 'LONG', t)], {DEEP: crash, Y: flat(T0)}, {budgetPct: pct});
  const same = probe(T0 + 4 * B + 30_000).blocked[0];
  near(same.dayLossUSD, 0, 'exit bar: not known yet'); near(same.openWorstUSD, W, 'exit bar: still its reserve', 1e-4);
  const later = probe(T0 + 6 * B + 30_000).blocked[0];
  near(later.dayLossUSD, -d.net, 'after: today\'s closed loss', 1e-4); near(later.openWorstUSD, 0, 'after: no reserve left');
  assert.deepEqual(syms(probe(T0 + 6 * B + 30_000, 50)), ['DEEP', 'Y']);
  // The next KST day (00:00 KST = T0 + 14 h) starts with D = 0.
  assert.equal(kstParts(T0 + 14 * H).hour, 0);
  assert.deepEqual(syms(probe(T0 + 14 * H + 30_000)), ['DEEP', 'Y']);
});

test('budgetEntryAdd: an add is held only when D + ΣR passed X after the entry (a gap loss beyond its reserve); the held ladder is replayed stopped, and the blocked adds report what the full ladder would have made', () => {
  const at = T0 + 30_000;
  // G (A LONG $100, R 76.6) gaps to 30 in bar 6: its loss (~$100) is more than its reserve.
  const G = flatFrom([...flatFrom([], T0, 100, 6), bar(T0 + 6 * B, 30, 30, 30, 30)], T0 + 7 * B, 30, 12 * 30);
  // H (B LONG $50, R 38.3) dips to its step 2 in bar 8, step 3 in bar 9, TP and a runner in bar 10, falls in bar 11.
  const Hb = flatFrom([...flatFrom([], T0, 100, 8), bar(T0 + 8 * B, 100, 100.05, 96.95, 97.5), bar(T0 + 9 * B, 97.5, 97.55, 94.05, 97),
    bar(T0 + 10 * B, 97, 99.5, 96.9, 99.3), bar(T0 + 11 * B, 99.3, 99.3, 92.4, 92.6)], T0 + 12 * B, 92.6, 12 * 30);
  const signals = [sig('G', 'LONG', at), sig('H', 'LONG', at + B, {sizeMult: 0.5, score: 72, grade: 'B'})];
  const entry = run(signals, {G, H: Hb}, {budgetPct: 40}), adds = run(signals, {G, H: Hb}, {budgetPct: 40, budgetAdds: true});
  const g = adds.rows[0], indepH = simulateLadderReplay(signals[1], Hb, live());
  assert.deepEqual([g.reason, g.exitAt], ['EMERGENCY_ROE_STOP', T0 + 6 * B]);
  assert.ok(-g.net > 76.6 + 20, `gap loss ${g.net} beyond the reserve`);
  assert.deepEqual(syms(entry), ['G', 'H'], '76.6 + 38.3 <= 125 at the entry');
  assert.deepEqual(entry.rows[1], indepH, 'entries only: H keeps every add');
  assert.equal(entry.addBlocks.length, 0);
  const h = adds.rows[1];
  assert.equal(adds.addBlocks.length, 1);
  near(adds.addBlocks[0].usedUSD, -g.net + 38.3, 'D (G) + R (H)', 1e-3);
  near(adds.addBlocks[0].limitUSD, 125, 'X 40 %');
  assert.deepEqual([h.filled, h.addsStopped, h.reason, h.exitAt], [1, {at: T0 + 8 * B, step: 2, skippedSteps: 3}, 'EMERGENCY_ROE_STOP', T0 + 11 * B]);
  near(h.net, +(-(50 * 2 / 14) * 0.75 - (50 * 2 / 14) * 10 * TAKER - 92.5 * (50 * 2 / 14) * 10 / 100 * TAKER).toFixed(4), '1 step at its line −75 % ROE', 1e-3);
  assert.deepEqual([indepH.filled, indepH.reason], [3, 'RUNNER_TRAIL']);
  const m = exposureWindowMetrics(adds, {indepByKey: new Map([[`H|LONG|${at + B}`, indepH]])});
  assert.deepEqual(m.blockedAdds, {trades: 1, skippedSteps: 3, forgoneProfitUSD: +(indepH.net - h.net).toFixed(2), avoidedLossUSD: 0, open: 0});
  assert.ok(indepH.net > 0 && h.net < 0);
});

test('softPause: the open positions\' unrealized PnL at the last closed 5m bar before the decision (no look-ahead into its own bar)', () => {
  // DEEP to step 3 (avg 96.234), then 91.5 (no step 4): unrealized (91.5 − avg) x qty ≈ −$28.1 = −9.0 % of $312.50.
  const P = flatFrom([bar(T0, 100, 100.05, 99.95, 100), bar(T0 + B, 100, 100.05, 96.95, 97.5), bar(T0 + 2 * B, 97.5, 97.55, 94.05, 96), bar(T0 + 3 * B, 96, 96.05, 91.4, 91.5)], T0 + 4 * B, 91.5, 12 * 30);
  const m3 = [2, 2, 4].map(u => u * UNIT), u = (91.5 - avgOf(m3, P4)) * qtyOf(m3, P4);
  assert.ok(u < -0.07 * C && u > -0.1 * C, `unrealized ${u}`);
  const at = T0 + 30_000, x = t => [sig('P', 'LONG', at), sig('X', 'SHORT', t)];
  const bars = {P, X: flat(T0)};
  assert.deepEqual(syms(run(x(T0 + 4 * B + 30_000), bars, {softPausePct: 5})), ['P']);
  const b = run(x(T0 + 4 * B + 30_000), bars, {softPausePct: 7}).blocked[0];
  assert.equal(b.reason, 'ALT_SOFT_PAUSE');
  near(b.unrealizedUSD, u, 'the 91.5 close', 1e-3);
  assert.deepEqual(syms(run(x(T0 + 4 * B + 30_000), bars, {softPausePct: 10})), ['P', 'X'], 'above −10 %');
  // In bar 3 itself (its 91.5 close not known yet): the bar-2 close 96 counts.
  assert.deepEqual(syms(run(x(T0 + 3 * B + 30_000), bars, {softPausePct: 5})), ['P', 'X']);
});

test('intraday drawdown on 5m closes (unrealized included) and the worst KST day vs its start value; the closed-trade MDD misses the dip', () => {
  const at = T0 + 30_000;
  const bars = flatFrom([bar(T0, 100, 100.05, 99.95, 100), bar(T0 + B, 100, 100, 98.95, 99), bar(T0 + 2 * B, 99, 99, 98.45, 98.5), bar(T0 + 3 * B, 98.5, 99.55, 98.5, 99.5)], T0 + 4 * B, 99.5, 12 * 30);
  const r = run([sig('A', 'LONG', at)], {A: bars});
  const q = 2 * UNIT * 10 / 100, fee0 = 100 * q * TAKER;
  assert.deepEqual(r.curve.slice(0, 4).map(p => p.t), [T0 + B, T0 + 2 * B, T0 + 3 * B, T0 + 4 * B], 'valued at every bar close');
  [100, 99, 98.5, 99.5].forEach((c, i) => near(r.curve[i].eq, C - fee0 + (c - 100) * q, `close ${c}`, 1e-9));
  near(curveDrawdownUSD(r.curve, C), -fee0 - 1.5 * q, 'the 98.5 close');
  const row = r.rows[0], days = curveDays(r.curve, C, '2026-12-07', '2026-12-08');
  assert.equal(row.reason, 'MAX_HOLD');
  const m = exposureWindowMetrics(r, {days});
  near(m.intradayMddUSD, +(-fee0 - 1.5 * q).toFixed(2), 'intraday');
  assert.equal(m.closedMddUSD, Math.round(row.net * 100) / 100, 'closed MDD: the one closed loss (cents)');
  assert.ok(m.intradayMddUSD < m.closedMddUSD, 'the dip is deeper than the close');
  assert.equal(m.intradayMddPct, +(m.intradayMddUSD / C * 100).toFixed(2));
  // Day 1 (12-07 KST) ends at 15:00 UTC = T0 + 14 h: the 99.5 mark, the entry fee and the 08:00 UTC funding.
  const end1 = C - fee0 - 0.5 * q - 0.0001 * q * 99.5;
  assert.deepEqual(days.map(d => d.day), ['2026-12-07', '2026-12-08']);
  near(days[0].startUSD, C, 'day 1 start'); near(days[0].changeUSD, end1 - C, 'day 1', 1e-4);
  near(days[1].startUSD, end1, 'day 2 start', 1e-4); near(days[1].changeUSD, C + row.net - end1, 'day 2: the rest to the close', 1e-4);
  assert.equal(days[1].pct, +((C + row.net - end1) / end1 * 100).toFixed(2));
  const worst = days[0].pct <= days[1].pct ? days[0] : days[1];
  assert.deepEqual(m.worstDay, {day: worst.day, usd: +worst.changeUSD.toFixed(2), pct: worst.pct});
  // Pure helpers: the peak starts at the window's start value.
  const cv = [{t: 1, eq: 100}, {t: 2, eq: 90}, {t: 3, eq: 95}, {t: 4, eq: 80}, {t: 5, eq: 120}, {t: 6, eq: 110}];
  assert.equal(curveDrawdownUSD(cv, 100), -20);
  assert.equal(curveDrawdownUSD(cv, 100, 3), -15, 'from t 3 (95)');
  assert.equal(curveDrawdownUSD(cv, 100, 4.5), -10, 'from t 4.5 (80): 120 -> 110');
  assert.equal(curveDrawdownUSD(cv, 100, -Infinity, 2), -10);
});

test('halves: cut at the KST midnight nearest the middle; trades by entry, the curve and days by time; the back half counts step 3 / 4', () => {
  const from = Date.parse('2026-11-16T00:12:00Z'), to = Date.parse('2026-12-08T18:30:00Z');
  const p = exposurePeriod(from, to);
  assert.equal(kstParts(p.mid).hour, 0);
  assert.equal(kstParts(p.mid).minute, 0);
  assert.ok(Math.abs(p.mid - (from + to) / 2) <= 12 * H);
  assert.equal(p.frontDays + p.backDays, p.days);
  assert.deepEqual([p.fromDay, p.toDay, p.days], ['2026-11-16', '2026-12-09', 24]);
  assert.equal(exposurePeriod(5, 5), null);
  // Two trades, one each side of a cut at T0 + 1 h: the deep one in the back half.
  const at = T0 + 30_000;
  const r = run([sig('A', 'LONG', at), sig('DEEP', 'LONG', T0 + H + 30_000)], {A: flat(T0), DEEP: deep(T0 + H)});
  const front = exposureWindowMetrics(r, {end: T0 + H}), back = exposureWindowMetrics(r, {start: T0 + H, curveStart: T0 + H});
  assert.deepEqual([front.trades, back.trades, back.step3, back.step4, front.step3], [1, 1, 1, 1, 0]);
});

test('judge: 1~3 against the package first, then the intraday cut against 0.7x\'s (80 %), then the net against 0.7x, again on the back half', () => {
  const w = (maxLossUSD, intradayMddUSD, worstDayPct, netUSD) => ({maxLossUSD, intradayMddUSD, worstDay: {pct: worstDayPct}, netUSD});
  const row = (key, all, back = all) => ({key, label: key, all, back});
  const pkg = row('package', w(-30, -100, -10, 200)), ref = row('size07', w(-21, -70, -7, 140));
  const J = judgeExposure([pkg, ref,
    row('good', w(-30, -75, -9, 160)),                                  // cut 25 % >= 0.8 x 30 %, net above 0.7x, back the same
    row('backFails', w(-30, -75, -9, 160), w(-30, -110, -9, 160)),
    row('small', w(-30, -90, -9, 190)),                                  // cut 10 %
    row('worse', w(-35, -60, -9, 190)),                                  // worst trade worse
    row('none', w(-30, -100, -10, 200)),
    row('lowNet', w(-28, -70, -8, 120)),
  ]);
  const v = Object.fromEntries(J.rows.map(r => [r.key, r.verdict]));
  assert.deepEqual(v, {package: 'BASE', size07: 'REF', good: 'BETTER_THAN_REF', backFails: 'BACK_NOT_HELD', small: 'RISK_GAIN_SMALL', worse: 'RISK_WORSE', none: 'NO_RISK_GAIN', lowNet: 'NET_NOT_ABOVE_REF'});
  assert.deepEqual(J.winners, ['good']);
  const g = J.rows.find(r => r.key === 'good');
  assert.deepEqual([g.all.ddCutPct, g.all.refDdCutPct, g.all.netKeepPct], [25, 30, 80]);
  assert.match(J.rows.find(r => r.key === 'backFails').verdictKo, /뒤쪽 미유지/);
});

test('Telegram: messages cut at line ends under 4096 characters', () => {
  const lines = Array.from({length: 120}, (_, i) => `• 줄 ${i} ` + 'x'.repeat(60));
  const parts = splitTelegramText(lines.join('\n'));
  assert.ok(parts.length > 1 && parts.every(p => p.length <= 4096));
  assert.equal(parts.join('\n'), lines.join('\n'));
  assert.deepEqual(splitTelegramText('짧은 글'), ['짧은 글']);
  assert.deepEqual(splitTelegramText(''), []);
  assert.ok(splitTelegramText('y'.repeat(9000)).every(p => p.length <= 4096));
});

// Made by the code of main 435edf7 (DAILY_BACKTEST_VERSION 6) before this change, three seeded multi-step replays with the
// default packages: the whole report (without version), the Telegram digest and the sha256 of every base replay row.
const GOLDEN = JSON.parse(fs.readFileSync(new URL('./fixtures/daily_backtest_v6_golden.json', import.meta.url), 'utf8'));

test('v7 report: every v6 value, the Telegram digest (byte for byte) and every replay row are unchanged; only codeVersion, exposure and the appended unsimulated lines are new; the comparison is self-consistent', async () => {
  assert.equal(DAILY_BACKTEST_VERSION, 11);
  assert.match(GOLDEN.madeBy, /435edf73b66744e12c0a36e87e2879edbbc08936 \(DAILY_BACKTEST_VERSION 6\)/);
  assert.deepEqual(Object.keys(GOLDEN.cases).sort(), ['20261208', '4242', '777']);
  const {scalpExecConfig, scalpLiveExecConfig} = await import('../scalp_executor.mjs');
  const {ladderReplayConfig} = await import('../daily_backtest.mjs');
  const V7_TN_ENV = {
    SCALP_LADDER_STEPS: '2,2,4,6', SCALP_LADDER_MAX_HOLD_MIN: '1440', SCALP_LADDER_FULL_STEP_MAX_HOLD_MIN: '480',
    SCALP_LADDER_FULL_STEP_FINAL_LINE_ROE_PCT: '75', SCALP_LADDER_PARTIAL_PCT: '30', SCALP_LADDER_TRAIL_PCT: '0.5',
    SCALP_LADDER_DELAY_MIN_STEP: '3', SCALP_SHORT_MIN_MOVE_PCT: '0',
  };
  const v7Configs = () => ({live: scalpLiveExecConfig({}), testnet: scalpExecConfig(V7_TN_ENV)});
  const v7Pk = () => { const c = v7Configs(); return {live: ladderReplayConfig(c.live, {name: 'live'}), testnet: ladderReplayConfig(c.testnet, {name: 'testnet'})}; };
  for (const [seed, c] of Object.entries(GOLDEN.cases)) {
    const inp = syntheticReplayInput(Number(seed), c.opts);
    let clock = inp.now;
    const sent = [];
    const sched = new DailyBacktestScheduler({directory: null, getConfigs: v7Configs, fetchBars: inp.fetchBars, sendText: async t => sent.push(t), now: () => clock, sleep: async ms => { clock += ms; }, codeVersion: () => '2026-12-09 test'});
    const rep = await sched.runNow({notify: true, signals: inp.signals});
    const cur = JSON.parse(JSON.stringify(rep));
    assert.equal(cur.version, 11);
    delete cur.version;
    const old = c.report;
    assert.deepEqual(Object.keys(cur).filter(k => !(k in old)).sort(), ['abc', 'codeVersion', 'exposure', 'shortMoveStats'], `${seed}: new keys`);
    const SHORT_AUDIT_KEYS = ['shortMinMove35Confirmed', 'shortMissingMoveOnly', 'trailAtr025', 'trailAtr04', 'firstStep15', 'firstStep2'];
    for (const k of Object.keys(old)) {
      if (k === 'unsimulated') assert.deepEqual(cur[k], [...old[k], ...EXPOSURE_UNSIMULATED], `${seed}: unsimulated appended`);
      else if (k === 'alternatives') {
        assert.deepEqual(cur[k].slice(0, old[k].length), old[k], `${seed}: v6 alternatives unchanged`);
        assert.deepEqual(cur[k].slice(old[k].length).map(a => a.key), SHORT_AUDIT_KEYS, `${seed}: short-move audit alternatives appended`);
      }
      else assert.deepEqual(cur[k], old[k], `${seed}.${k}`);
    }
    assert.deepEqual(old.unsimulated, [...REPLAY_UNSIMULATED]);
    assert.equal(cur.codeVersion, '2026-12-09 test');
    // Telegram: the v6 digest (with the two appended short-move audit lines stripped) byte for byte, then the comparison,
    // then (v9) the A/B/C loss days.
    assert.equal(sent.length, 3);
    assert.equal(sent[2], formatAbcTelegram(rep));
    const strippedDigest = sent[0].split('\n').filter(l => !l.includes('숏 급변 확인 3.5% 미만 금지:') && !l.includes('숏 급변 폭 누락만 금지:') && !l.includes('추적 익절 변동성 맞춤') && !l.includes('첫 진입 ')).join('\n');
    assert.equal(strippedDigest, c.telegram[0], `${seed}: digest unchanged aside from short-move audit lines`);
    assert.equal(sent[1], formatExposureTelegram(rep));
    assert.ok(sent[1].length <= 4096, `${seed}: ${sent[1].length}`);
    assert.doesNotMatch(sent[1], /undefined|NaN|null/);
    // Every base replay row of both packages, byte for byte.
    const pk = v7Pk(), recs = inp.signals.map(s => ({kind: 'MOVE_REVERSAL', venue: 'TESTNET', ...s}));
    for (const name of ['live', 'testnet']) {
      const rows = [];
      for (const s of selectReplaySignals(recs, pk[name]).signals) rows.push(simulateLadderReplay(s, await inp.fetchBars(s.symbol, s.at - 16 * H, s.at + 30 * H), pk[name]));
      assert.equal(crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex'), c.rowsSha[name].sha256, `${seed} ${name} rows`);
    }
    // The comparison: the package and 0.7x through the side-by-side replay are the report's own rows.
    const x = rep.exposure;
    assert.equal(x.ok, true);
    assert.deepEqual(x.consistency, {packageRowsMatch: true, size07RowsMatch: true});
    assert.deepEqual(x.rows.map(r => r.key), ['package', ...exposureAltSpecs(defaultReplayPackages().live).map(s => s.key)]);
    const P = x.rows[0], R = x.rows[1], s07 = rep.alternatives.find(a => a.key === 'size07');
    assert.deepEqual([P.all.trades, P.all.netUSD, P.all.maxLossUSD, P.all.closedMddUSD, P.all.profitFactor], [rep.windowAll.trades, rep.windowAll.netUSD, rep.windowAll.maxLossUSD, rep.windowAll.maxDrawdownUSD, rep.windowAll.profitFactor]);
    assert.deepEqual([R.all.trades, R.all.netUSD, R.all.maxLossUSD], [s07.all.trades, s07.all.netUSD, s07.all.maxLossUSD]);
    assert.equal(x.capitalUSD, 312.5);
    assert.deepEqual(x.baseline.config.scoreTierMults, {B: 0.5, 'B+': 0.75, A: 1, 'A+': 1.25, S: 1.4});
    assert.deepEqual([x.baseline.config.shortSizeMult, x.baseline.config.maxOpen, x.baseline.config.maxSameSide, x.baseline.config.maxOpenWhenAdding, x.baseline.config.capShare], [0.5, 3, 3, 2, 0.8]);
    assert.deepEqual(x.budget.fullLadderWorstPct.LONG, {B: 12.26, 'B+': 18.38, A: 24.51, 'A+': 30.64, S: 30.64});
    assert.deepEqual(x.budget.fullLadderWorstPct.SHORT, {B: 6.13, 'B+': 9.19, A: 12.26, 'A+': 15.32, S: 17.16});
    for (const r of x.rows) {
      for (const w of ['all', 'front', 'back']) for (const f of ['trades', 'netUSD', 'profitFactor', 'maxLossUSD', 'intradayMddUSD', 'intradayMddPct', 'step3', 'step4']) assert.ok(Number.isFinite(r[w][f]), `${seed} ${r.key} ${w} ${f}`);
      assert.equal(r.front.trades + r.back.trades, r.all.trades, `${seed} ${r.key}: halves add up`);
      assert.equal(r.front.blockedEntries.n + r.back.blockedEntries.n, r.all.blockedEntries.n);
      assert.equal(r.all.blockedEntries.n, Object.entries(r.skipped).filter(([k]) => k.startsWith('ALT_')).reduce((a, [, v]) => a + v, 0));
      assert.ok(r.all.intradayMddUSD <= 0 && r.back.intradayMddUSD <= 0);
    }
    // Entries-only and entries + adds differ only by held adds (none here: no gap beyond a reserve in these inputs).
    for (const X of EXPOSURE_DEFAULTS.budgetPcts) {
      const a = x.rows.find(r => r.key === `budgetEntry${X}`), b = x.rows.find(r => r.key === `budgetEntryAdd${X}`);
      if (b.addBlocks === 0) assert.deepEqual(b.all, a.all, `${seed} X ${X}`);
    }
    assert.ok(x.judge.rows.length === x.rows.length && x.judge.rows.every(r => typeof r.verdictKo === 'string'));
    assert.match(x.budget.formula, /D \+ ΣR \+ W_new/);
    assert.match(x.budget.reserveRiskUSD, /남은 예약 추매 포함/);
  }
});

test('compound (Gate 가상, user 2026-12-16 "복리로 바꿔"): the next entry is sized on capital + closed PnL; off = fixed; a trade resumed from a cut keeps its size', () => {
  const win = t0 => flatFrom([bar(t0, 100, 100.05, 99.95, 100), bar(t0 + B, 100, 103, 99.9, 102.5)], t0 + 2 * B, 102.5, 12 * 30);
  const bars = new Map(Object.entries({AUSDT: win(T0), BUSDT: flat(T0 + 3 * H)}));
  const list = [sig('AUSDT', 'LONG', T0), sig('BUSDT', 'LONG', T0 + 3 * H)];
  const go = opts => runExposureReplay(list, bars, live(), {capitalUSD: C, now: NOW, ...opts});
  const fixed = go({}), comp = go({compound: true});
  const [a, b] = comp.rows;
  assert.ok(a.net > 0, 'the first trade wins');
  near(fixed.rows[1].budgetUSD, 100, 'off: fixed budget');
  near(a.budgetUSD, 100, 'nothing closed before the first entry');
  near(b.budgetUSD, 100 * (C + a.net) / C, 'second entry sized on capital + closed PnL', 1e-3);
  // Cut while BUSDT is held, then resume: the same rows (its size rides on the saved signal).
  const cutAt = T0 + 5 * H, first = go({compound: true, cutAt});
  assert.ok(first.cut.open.some(o => o.sig.symbol === 'BUSDT' && o.sig.compoundScale > 1), 'the held trade keeps its factor in the cut');
  const resumed = runExposureReplay([], bars, live(), {capitalUSD: C, now: NOW, compound: true, seed: first.cut});
  const got = resumed.rows.find(r => r.symbol === 'BUSDT');
  near(got.budgetUSD, b.budgetUSD, 'resumed size');
  near(got.net, b.net, 'resumed net');
});

test('part 6 margin model (rule.margin): sized from the available balance, cut to the room under the total cap, skipped with no room; off = no change', () => {
  const cfg = {...live(), maxOpen: 10, maxOpenWhenAdding: 0, maxSameSide: 10, steps: [4, 2, 4, 6], capShare: 0.8, maxMarginPct: 20};
  const C6 = 625, barsBy = {}, signals = [];
  ['A', 'B', 'C', 'D', 'E', 'F'].forEach((s, i) => { barsBy[s] = flat(T0); signals.push(sig(s, 'LONG', T0 + i * B)); });
  const go = rule => runExposureReplay(signals, new Map(Object.entries(barsBy)), cfg, {rule, capitalUSD: C6, now: NOW});
  const plain = go({});
  assert.equal(plain.rows.length, 6); assert.equal(plain.marginStats, undefined, 'no margin model: as before');
  const m60 = go({margin: {}});
  // A LONG ladder = $100 of $625 (16 %); each next one on the available balance (625 − the filled 4/16 of the open ladders).
  assert.deepEqual(m60.rows.map(r => r.symbol), ['A', 'B', 'C', 'D']);
  near(m60.rows[1].budgetUSD, 100 * (625 - 25) / 625, 'B on the available balance (less A\'s entry fee)', 0.1);
  const heldABC = m60.rows.slice(0, 3).reduce((a, r) => a + r.budgetUSD, 0), filled = m60.rows.slice(0, 3).reduce((a, r) => a + r.marginUSD, 0);
  near(m60.rows[3].budgetUSD, (625 - filled) * 0.6 - heldABC, 'D cut to the room under 60 % of the available balance', 0.5);
  assert.deepEqual(m60.skipped, {MARGIN_CAP: 2});
  assert.equal(m60.marginStats.maxOpen, 4); assert.equal(m60.marginStats.shrunk, 1);
  const m90 = go({margin: {totalPct: 90}});
  assert.equal(m90.rows.length, 5); assert.equal(m90.marginStats.shrunk, 0);
  const free = go({margin: {totalPct: 95, minFreePct: 97}});
  assert.deepEqual(free.skipped, {MARGIN_FREE: 5}, 'under the free-margin floor after the first fill');
});
