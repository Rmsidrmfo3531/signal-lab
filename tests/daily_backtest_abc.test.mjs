// v9 loss-day comparison A / B / C of the daily backtest (daily_backtest.mjs, user approved 2026-12-10 09:26 KST): replay only.
// A = the real-account package, B = the final ladder budget (after the 1 / capShare cap) x 0.7, C = B with the RSI-extreme score
// item at 0 points; loss days on the 5m account curve as % of the day's start value.
import test from 'node:test';
import assert from 'node:assert/strict';
import {scalpLiveExecConfig,scalpExecConfig} from '../scalp_executor.mjs';
import {
  DailyBacktestScheduler,
  DAILY_BACKTEST_VERSION,
  ABC_DEFAULTS,
  V8_COVERAGE,
  v8ComparisonConfig,
  defaultReplayPackages,
  replaySizing,
  replayScore,
  replayRsiExtremePts,
  prepareReplaySignal,
  selectReplaySignals,
  selectRsiOffSignals,
  simulateLadderReplay,
  ladderReplayStepper,
  applyPortfolioRules,
  runExposureReplay,
  curveDays,
  curveDayStats,
  lossDayMetrics,
  buildAbcReport,
  abcSpecs,
  formatAbcTelegram,
  kstParts,
} from '../daily_backtest.mjs';
import {scoreScalpSetup} from '../scalp_reversal.mjs';
import {syntheticReplayInput} from './fixtures/daily_backtest_synthetic.mjs';

const M = 60_000, H = 3600_000, B = 5 * M, D = 86400_000;
const T0 = Date.parse('2026-12-07T01:00:00Z'); // 10:00 KST (ASIA)
const C = 312.5;
const near = (a, b, msg, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);
const live = () => defaultReplayPackages().live;
const bar = (t, o, h, l, c) => ({t, o, h, l, c});
const flatFrom = (list, from, px, n) => { for (let i = 0; i < n; i++) list.push(bar(from + i * B, px, px + 0.05, px - 0.05, px)); return list; };
/** Every step filled (wick bars: no adverse-candle delay), then flat inside TP and the final line until the 8 h full-step cap. */
const deepLong = t0 => flatFrom([bar(t0, 100, 100.05, 99.95, 100), bar(t0 + B, 100, 100.05, 96.95, 97.5), bar(t0 + 2 * B, 97.5, 97.55, 94.05, 96), bar(t0 + 3 * B, 96, 96.05, 91, 93.5)], t0 + 4 * B, 93.5, 12 * 30);
const deepShort = t0 => flatFrom([bar(t0, 100, 100.05, 99.95, 100), bar(t0 + B, 100, 103.05, 99.95, 102.5), bar(t0 + 2 * B, 102.5, 106.2, 102.45, 104), bar(t0 + 3 * B, 104, 109.4, 103.95, 106.5)], t0 + 4 * B, 106.5, 12 * 30);
/** The stepper bar by bar: the position after the entry and after every bar until it closes. */
function trace(sig, bars, cfg) {
  const st = ladderReplayStepper(sig, bars, cfg), states = [st.initial];
  let row = null;
  while (!row && st.hasNext()) { row = st.step(); states.push(st.state()); }
  return {row: row ?? st.finish(), states, budget: st.budget};
}

test('B: the final ladder budget (after the 1 / capShare cap) x 0.7 — every grade (S included) and both sides exactly 0.7x: budget, first entry and every add, margin, fees, net; size07 (x 0.7 before the cap) gives S LONG 0.784x', () => {
  const base = live(), bCfg = abcSpecs(base).find(s => s.key === 'B').cfg, s07Cfg = abcSpecs(base).find(s => s.key === 'size07').cfg;
  assert.equal(bCfg.postCapBudgetMult, 0.7);
  assert.equal(bCfg.budgetMult, undefined, 'B never touches the pre-cap budget');
  assert.deepEqual([bCfg.leverage, bCfg.capShare, bCfg.sideMult.SHORT, bCfg.steps.join('·')], [base.leverage, base.capShare, 0.5, '2·2·4·6'], 'leverage, cap, SHORT 0.5x, steps kept');
  const scoreOf = {B: 72, 'B+': 77, A: 82, 'A+': 87, S: 92};
  const wantA = {LONG: {B: 50, 'B+': 75, A: 100, 'A+': 125, S: 125}, SHORT: {B: 25, 'B+': 37.5, A: 50, 'A+': 62.5, S: 70}};
  for (const side of ['LONG', 'SHORT']) {
    for (const [grade, score] of Object.entries(scoreOf)) {
      const z = replaySizing(score, 'ASIA', base, side);
      assert.equal(z.grade, grade);
      const sig = {symbol: 'X', direction: side, at: T0 + 30_000, entry: 100, leverage: 10, spacingPct: 3, spacingSource: 'TEST', sizeMult: z.sizeMult, score, grade};
      const bars = side === 'LONG' ? deepLong(T0) : deepShort(T0);
      const a = trace(sig, bars, base), b = trace(sig, bars, bCfg), s07 = trace(sig, bars, s07Cfg);
      const tag = `${side} ${grade}`;
      near(a.budget, wantA[side][grade], `${tag} A budget`, 1e-9);
      near(b.budget, 0.7 * a.budget, `${tag} B budget`, 1e-9);
      assert.equal(a.row.filled, 4, `${tag}: every step filled`);
      assert.deepEqual([b.row.filled, b.row.fillTimes, b.row.reason, b.row.leverage, b.row.spacingPct, b.row.exitAt], [a.row.filled, a.row.fillTimes, a.row.reason, a.row.leverage, a.row.spacingPct, a.row.exitAt], `${tag}: the same trade`);
      assert.equal(b.states.length, a.states.length);
      // The first entry and every add: quantity and margin at exactly 0.7x of A, at the same fill prices (same average).
      a.states.forEach((s, i) => {
        near(b.states[i].qty, 0.7 * s.qty, `${tag} qty after bar ${i}`, 1e-9);
        near(b.states[i].margin, 0.7 * s.margin, `${tag} margin after bar ${i}`, 1e-9);
        near(b.states[i].avg, s.avg, `${tag} avg after bar ${i}`, 1e-9);
        assert.equal(b.states[i].filled, s.filled);
      });
      near(b.row.marginUSD, 0.7 * a.row.marginUSD, `${tag} margin`, 1e-3);
      near(b.row.feeUSD, 0.7 * a.row.feeUSD, `${tag} fees`, 1e-3);
      near(b.row.net, 0.7 * a.row.net, `${tag} net`, 1e-3);
      // size07: x 0.7 before the cap — only a grade the cap clips shrinks less.
      const k07 = s07.budget / a.budget;
      if (side === 'LONG' && grade === 'S') near(k07, 0.784, 'size07 S LONG: 1.4 x 0.7 = 0.98 under the 1.25 cap', 1e-9);
      else near(k07, 0.7, `${tag} size07`, 1e-9);
    }
  }
  // The report's budget table says the same, plus V8 on the same capital.
  const sp = abcSpecs(base);
  assert.deepEqual(sp.map(s => s.key), ['A', 'size07', 'B', 'C', 'V8']);
  assert.match(sp.find(s => s.key === 'B').def, /정확히 0.7배/);
  assert.match(sp.find(s => s.key === 'size07').def, /0\.784배/);
  assert.match(sp.find(s => s.key === 'V8').def, /1·2·3·6.*−60%/);
});

// ---- C: the RSI-extreme item at 0 points ----------------------------------------------------------------------------------
const T1 = Date.parse('2026-12-07T01:10:00Z');
/** A scan record with its inputs (evidence): the replay scores it again with today's rules. */
const rec = (symbol, direction, at, ev, {trend4h = 'up', btcTrend4h = 'range', netRR = 0.8, score = {}} = {}) => ({kind: 'MOVE_REVERSAL', venue: 'TESTNET', symbol, direction, at, barAt: Math.floor(at / B) * B,
  evidence: {movePct: 3.5, moveAtr: 3.5, retracedPct: 20, climaxVolumeRatio: 2, rsiPeak: 40, ...ev}, trend4h, btcTrend4h, withTrend: null, plan: {entry: 100, leverage: 10, netRR}, score: {score: 0, ...score}});
const R = {
  cd72: rec('CD', 'LONG', T1, {retracedPct: 34.5, rsiPeak: 18}),                 // 72 = 67 + RSI 5
  cd75: rec('CD', 'LONG', T1 + 30 * M, {climaxVolumeRatio: 5}),                  // 75, RSI 0, inside CD's 1 h cooldown
  r72: rec('R72', 'LONG', T1 + 1 * M, {retracedPct: 34.5, rsiPeak: 18}),          // 72 B -> 67: out
  r86: rec('R86', 'LONG', T1 + 2 * M, {movePct: 5, climaxVolumeRatio: 2.6, rsiPeak: 18}, {score: {breakdown: {rsiExtreme: 5}}}), // 86 A+ -> 81 A
  s77: rec('S77', 'SHORT', T1 + 3 * M, {rsiPeak: 82}, {trend4h: 'down', netRR: 1.04}),                                             // 77 B+ -> 72 B SHORT: blocked
  r68: rec('R68', 'LONG', T1 + 4 * M, {retracedPct: 34.5, climaxVolumeRatio: 2.6}),                                                // 68: out in A and C
  rb: rec('RB', 'LONG', T1 + 5 * M, {retracedPct: 37.5, rsiPeak: 23}, {score: {cvdBonus: 5, breakdown: {rsiExtreme: 2}}}),         // 68 + CVD 5 = 73 -> 70
  sv: {kind: 'MOVE_REVERSAL', venue: 'TESTNET', symbol: 'SV', direction: 'LONG', at: T1 + 6 * M, plan: {entry: 100, leverage: 10}, score: {score: 86, breakdown: {rsiExtreme: 5}}},
  un: {kind: 'MOVE_REVERSAL', venue: 'TESTNET', symbol: 'UN', direction: 'LONG', at: T1 + 7 * M, plan: {entry: 100, leverage: 10}, score: {score: 72}},
};
const records = Object.values(R).sort((a, b) => a.at - b.at);

test('C rescoring: total − its RSI-extreme points; 72 (RSI 5) drops under 70, 86 A+ becomes 81 A with the A size, B+ SHORT 77 -> 72 B is blocked, CVD bonus kept, nothing new passes', () => {
  const base = live(), cfgC = {...base, rsiExtremeOff: true};
  // The designed scores (today's scoring of the recorded inputs).
  const s = r => replayScore(r, base);
  assert.deepEqual([s(R.cd72), s(R.cd75), s(R.r72), s(R.r86), s(R.s77), s(R.r68), s(R.rb), s(R.sv), s(R.un)], [72, 75, 72, 86, 77, 68, 73, 86, 72]);
  assert.deepEqual(['cd72', 'r72', 'r86', 's77', 'r68', 'rb', 'sv', 'un'].map(k => replayRsiExtremePts(R[k], base)),
    [{pts: 5, method: 'EVIDENCE'}, {pts: 5, method: 'EVIDENCE'}, {pts: 5, method: 'EVIDENCE'}, {pts: 5, method: 'EVIDENCE'}, {pts: 0, method: 'EVIDENCE'},
      {pts: 3, method: 'EVIDENCE'}, {pts: 5, method: 'SAVED_BREAKDOWN'}, {pts: null, method: 'UNSCORABLE'}]);
  assert.equal(scoreScalpSetup({direction: 'LONG', evidence: R.rb.evidence, trend4h: 'up', btcTrend4h: 'range', netRR: 0.8}).breakdown.rsiExtreme, 3, 'the recomputed item, not the saved 2');

  // 72 with RSI 5 -> 67: out at the 70 gate.
  assert.deepEqual(prepareReplaySignal(R.r72, base).sig.score, 72);
  assert.deepEqual(prepareReplaySignal(R.r72, cfgC), {ok: false, reason: 'SCORE_BELOW_MINIMUM'});
  // 86 A+ (1.25) -> 81 A (1.0): grade and size follow.
  const a86 = prepareReplaySignal(R.r86, base).sig, c86 = prepareReplaySignal(R.r86, cfgC).sig;
  assert.deepEqual([a86.score, a86.grade, a86.tierMult, a86.sizeMult], [86, 'A+', 1.25, 1.25]);
  assert.deepEqual([c86.score, c86.grade, c86.tierMult, c86.sizeMult, c86.scoreFull, c86.rsiPts, c86.rescore], [81, 'A', 1, 1, 86, 5, 'EVIDENCE']);
  // The size in the replay: B's 0.7x of the A-grade ladder ($70) instead of the A+ one ($87.50).
  const bCfg = abcSpecs(base).find(x => x.key === 'C').cfg, bars = deepLong(Math.floor(R.r86.at / B) * B);
  near(simulateLadderReplay(a86, bars, bCfg).budgetUSD, 87.5, 'A+ under B');
  near(simulateLadderReplay(c86, bars, bCfg).budgetUSD, 70, 'A under C');
  near(simulateLadderReplay(a86, bars, base).budgetUSD, 125, 'A+ in A');
  // A SHORT B+ 77 -> 72 B: the package's B-grade SHORT block reads the new score.
  assert.equal(prepareReplaySignal(R.s77, base).ok, true);
  assert.deepEqual(prepareReplaySignal(R.s77, cfgC), {ok: false, reason: 'B_GRADE_SHORT_BLOCKED'});
  // The CVD bonus stays: 68 + 5 = 73 -> 73 − 3 = 70, still in (B).
  const cb = prepareReplaySignal(R.rb, cfgC).sig;
  assert.deepEqual([cb.score, cb.grade, cb.scoreFull, cb.rsiPts], [70, 'B', 73, 3]);
  // No inputs: the saved breakdown (86 − 5 = 81); neither: the score kept and counted.
  assert.deepEqual([prepareReplaySignal(R.sv, cfgC).sig.score, prepareReplaySignal(R.sv, cfgC).sig.rescore], [81, 'SAVED_BREAKDOWN']);
  assert.deepEqual([prepareReplaySignal(R.un, cfgC).sig.score, prepareReplaySignal(R.un, cfgC).sig.rescore], [72, 'UNSCORABLE']);
  // Without the flag: the sig is exactly the one before v9 (no new field).
  assert.deepEqual(Object.keys(prepareReplaySignal(R.r86, base).sig).filter(k => ['scoreFull', 'rsiPts', 'rescore'].includes(k)), []);

  // C's list (v10): full re-selection with rsiExtremeOff=true so cooldown-released follow-up entries (CD 10:40 75) ARE entered.
  const A = selectReplaySignals(records, base);
  assert.deepEqual(A.signals.map(x => `${x.symbol}${x.score}`), ['CD72', 'R7272', 'R8686', 'S7777', 'RB73', 'SV86', 'UN72']);
  assert.deepEqual(A.excluded, {COOLDOWN: 1, SCORE_BELOW_MINIMUM: 1});
  const {signals, stats} = selectRsiOffSignals(records, base, A.signals);
  assert.deepEqual(signals.map(x => `${x.symbol}${x.score}${x.grade}`), ['R8681A', 'RB70B', 'SV81A', 'UN72B', 'CD75B+']);
  assert.deepEqual(stats.dropped, {SCORE_BELOW_MINIMUM: 2, B_GRADE_SHORT_BLOCKED: 1});
  assert.deepEqual([stats.aSignals, stats.keptFromA, stats.kept, stats.droppedTotal, stats.gradeChanged], [7, 4, 5, 3, 2]);
  assert.deepEqual(stats.transitions, {'A+→A': 2});
  assert.deepEqual(stats.methods, {EVIDENCE: 5, SAVED_BREAKDOWN: 1, UNSCORABLE: 1});
  assert.deepEqual([stats.unscorable, stats.unscorableNearGate, stats.rsiPositive], [1, 1, 6]);
  assert.deepEqual([stats.savedBreakdown, stats.savedBreakdownMatch], [2, 1], 'R86 saved 5 = replay 5; RB saved 2 ≠ replay 3');
  // CD 10:10 (72 -> 67) drops -> CD 10:40 (75) is freed from A's cooldown and enters C.
  assert.equal(stats.cooldownReleased, 1);
  assert.equal(stats.includesCooldownReleased, true);
  assert.equal(stats.scoreNeverHigher, true);
  assert.ok(!signals.some(x => x.symbol === 'R68'), 'below-gate R68 still excluded');
  assert.ok(signals.some(x => x.symbol === 'CD' && x.score === 75), 'cooldown-released CD 75 entered in C');
});

// ---- Loss days --------------------------------------------------------------------------------------------------------------
test('loss days by hand: start = the value at 00:00 KST (capital + everything before), intraday low on the 5m points (≤ −3 % inclusive), close, worst 3 days, complete observation days denominator', () => {
  const d0 = Date.parse('2026-12-06T15:00:00Z'); // 2026-12-07 00:00 KST
  const at = (day, min) => d0 + day * D + min * M;
  const curve = [
    {t: at(0, 5), eq: 990}, {t: at(0, 600), eq: 965}, {t: at(0, 1440), eq: 985},  // day 1: low −3.5 %, close −1.5 %
    {t: at(1, 5), eq: 940}, {t: at(1, 700), eq: 930}, {t: at(1, 1440), eq: 950},  // day 2 (start 985): low −5.58 %, close −3.55 %
    {t: at(2, 60), eq: 955.5}, {t: at(2, 90), eq: 921.5}, {t: at(2, 1440), eq: 1000}, // day 3 (start 950): low exactly −3 %, close +5.26 %
    // day 4: no point (no position): flat at 1000
    {t: at(4, 30), eq: 900}, {t: at(4, 1440), eq: 940},                          // day 5 (start 1000): low −10 %, close −6 %
  ];
  const days = curveDayStats(curve, 1000, '2026-12-07', '2026-12-11');
  assert.deepEqual(days.map(d => d.day), ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']);
  assert.deepEqual(days.map(d => [d.startUSD, d.endUSD, d.lowUSD]), [[1000, 985, 965], [985, 950, 930], [950, 1000, 921.5], [1000, 1000, 1000], [1000, 940, 900]]);
  near(days[1].lowPct, (930 - 985) / 985 * 100, 'day 2 low');
  near(days[2].lowPct, -3, 'day 3 low', 1e-12);
  // The same start / change / % as the exposure comparison's curveDays.
  const ref = curveDays(curve, 1000, '2026-12-07', '2026-12-11');
  days.forEach((d, i) => { assert.equal(+d.startUSD.toFixed(4), ref[i].startUSD); assert.equal(+d.changeUSD.toFixed(4), ref[i].changeUSD); assert.equal(+d.pct.toFixed(2), ref[i].pct); });
  const m = lossDayMetrics(days, {withDays: true});
  assert.deepEqual(m.intraday[3], {days: 4, completeDays: 5, sharePct: 80, ratioText: '4/5', list: ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-11']});
  assert.deepEqual(m.intraday[5], {days: 2, completeDays: 5, sharePct: 40, ratioText: '2/5', list: ['2026-12-08', '2026-12-11']});
  assert.deepEqual(m.close[3], {days: 2, completeDays: 5, sharePct: 40, ratioText: '2/5', list: ['2026-12-08', '2026-12-11']});
  assert.deepEqual(m.close[5], {days: 1, completeDays: 5, sharePct: 20, ratioText: '1/5', list: ['2026-12-11']});
  const worst = (-6 + (950 - 985) / 985 * 100 + -1.5) / 3;
  assert.equal(m.worstClose.avgPct, +worst.toFixed(2));
  assert.equal(m.worstClose.avgPct, -3.68);
  assert.deepEqual(m.worstClose.days, [{day: '2026-12-11', pct: -6}, {day: '2026-12-08', pct: -3.55}, {day: '2026-12-07', pct: -1.5}]);
  assert.deepEqual(m.worstIntraday.days.map(d => d.day), ['2026-12-11', '2026-12-08', '2026-12-07']);
  assert.deepEqual([m.days, m.completeDays, m.partialDays], [5, 5, 0]);
  assert.equal(m.list.length, 5);
  // Partial start day (observedFrom after 00:00 KST) and partial end day (now before 24:00 KST) are excluded from completeDays.
  const partialDays = curveDayStats(curve, 1000, '2026-12-07', '2026-12-11', {observedFrom: at(0, 60), now: at(4, 60)});
  assert.deepEqual(partialDays.map(d => d.complete), [false, true, true, true, false]);
  const mp = lossDayMetrics(partialDays);
  assert.deepEqual([mp.days, mp.completeDays, mp.partialDays], [5, 3, 2]);
  assert.deepEqual(mp.intraday[3], {days: 2, completeDays: 3, sharePct: 66.7, ratioText: '2/3', list: ['2026-12-08', '2026-12-09']});
  assert.deepEqual(mp.close[3], {days: 1, completeDays: 3, sharePct: 33.3, ratioText: '1/3', list: ['2026-12-08']});
  // Fewer days than 3: the average of what there is; no day: zeros, no NaN.
  assert.equal(lossDayMetrics(days.slice(0, 2)).worstClose.avgPct, +((-1.5 + (950 - 985) / 985 * 100) / 2).toFixed(2));
  assert.deepEqual(lossDayMetrics([]).intraday[3], {days: 0, completeDays: 0, sharePct: 0, ratioText: '0/0', list: []});
  assert.equal(lossDayMetrics([]).worstClose.avgPct, null);
  // The day that is not over yet is marked.
  assert.equal(curveDayStats(curve, 1000, '2026-12-07', '2026-12-08', {now: at(1, 30)})[1].partial, true);
});

test('loss days on a replay: an open ladder crossing 00:00 KST — the next day starts at capital + its marked value then, the low is the worst 5m close of that day', () => {
  const base = live(), t0 = Date.parse('2026-12-07T13:00:00Z'); // 22:00 KST
  const sig = {symbol: 'X', direction: 'LONG', at: t0 + 30_000, entry: 100, leverage: 10, spacingPct: 3, spacingSource: 'TEST', sizeMult: 1, score: 82, grade: 'A'};
  const run = runExposureReplay([sig], new Map([['X', deepLong(t0)]]), base, {capitalUSD: C, now: t0 + 40 * H});
  const days = curveDayStats(run.curve, C, '2026-12-07', '2026-12-08');
  const mid = Date.parse('2026-12-07T15:00:00Z');
  const before = run.curve.filter(p => p.t <= mid).at(-1), inDay2 = run.curve.filter(p => p.t > mid && p.t <= mid + D);
  near(days[1].startUSD, before.eq, 'day 2 start = the 23:55 close value');
  assert.ok(days[1].startUSD < C, 'unrealized loss of the open ladder is in the start');
  near(days[1].lowUSD, Math.min(days[1].startUSD, ...inDay2.map(p => p.eq)), 'day 2 low');
  near(days[0].startUSD, C, 'day 1 starts at the capital');
  // By hand: A LONG $100 ladder 2·2·4·6 filled at 100 / 97 / 94.09 / 91.2673 by 22:15 KST, then flat at 93.5.
  const TAKER = 0.0006, px = [100, 97, 97 * 0.97, 97 * 0.97 * 0.97], mg = [2, 2, 4, 6].map(u => u * 100 / 14), q = mg.map((x, i) => x * 10 / px[i]);
  const entryFees = mg.reduce((a, x) => a + x * 10 * TAKER, 0), Q = q.reduce((a, b) => a + b, 0);
  const marked = q.reduce((a, x, i) => a + x * (93.5 - px[i]), 0) - entryFees; // ≈ −6.34: unrealized + the four fills' fees
  near(days[0].lowUSD, C + marked, 'day 1 low: every step filled, marked at the 93.5 close', 1e-9);
  near(days[0].endUSD, C + marked, 'day 1 ends there (flat)', 1e-9);
  near(days[1].startUSD, C + marked, 'day 2 start = capital + the open ladder\'s value at 24:00 (unrealized and fees paid)', 1e-9);
  // Day 2: the 01:00 KST funding on the open notional, then the 8 h full-step cap (06:15 KST) closes at 93.5 with the exit fee.
  const row = run.rows[0], funding = 0.0001 * Q * 93.5, exitFee = 93.5 * Q * TAKER;
  assert.equal(row.reason, 'MAX_HOLD');
  near(row.net, marked - funding - exitFee, 'the closed trade', 1e-3);
  near(days[1].endUSD, C + row.net, 'day 2 end', 1e-9);
  near(days[1].lowUSD, days[1].endUSD, 'day 2 low = after the funding and the exit fee', 1e-9);
  near(days[0].lowPct, marked / C * 100, 'day 1 low %', 1e-9);
  assert.ok(days[0].lowPct > -3 && days[0].lowPct < -2, `about −2.03 %: ${days[0].lowPct}`);
  near(days[1].pct, (row.net - marked) / (C + marked) * 100, 'day 2 close % of its own start', 1e-6);
  const m = lossDayMetrics(days);
  assert.deepEqual([m.intraday[3].days, m.close[3].days], [0, 0]);
  // With a 2 % threshold day 1 counts intraday (−2.03 %) and at its close (flat at the low).
  const m2 = lossDayMetrics(days, {lossPcts: [2]});
  assert.deepEqual([m2.intraday[2].list, m2.close[2].list], [['2026-12-07'], ['2026-12-07']]);
});

test('buildAbcReport v10: A, size07, B, C, V8 on same capital; conditionLockedAtKst gates complete new-period days; worst intraday & close both printed', () => {
  const base = live();
  const t = (d, h) => T0 + d * D + h * H;
  // Four days of LONG / SHORT ladders; S1 has movePct 3.1 (filtered out by V8's shortMinMovePct 3.5).
  const barsBy = new Map([['L1', deepLong(t(0, 0))], ['S1', deepShort(t(0, 1))], ['L2', deepLong(t(1, 0))], ['S2', deepShort(t(2, 0))]]);
  const mk = (symbol, direction, at, score, movePct = 4.0) => ({key: `${symbol}|${direction}|${at}`, symbol, direction, at, entry: 100, leverage: 10, spacingPct: 3, spacingSource: 'TEST', movePct, score, ...(() => { const z = replaySizing(score, 'ASIA', base, direction); return {grade: z.grade, tierMult: z.tierMult, euMult: z.euMult, sizeMult: z.sizeMult}; })()});
  const aSignals = [mk('L1', 'LONG', t(0, 0) + 30_000, 92, 4.0), mk('S1', 'SHORT', t(0, 1) + 30_000, 92, 3.1), mk('L2', 'LONG', t(1, 0) + 30_000, 77, 4.0), mk('S2', 'SHORT', t(2, 0) + 30_000, 82, 4.2)];
  const cSignals = [mk('L1', 'LONG', t(0, 0) + 30_000, 87, 4.0), aSignals[2], aSignals[3]];
  const now = t(3, 15); // 2026-12-11 01:00 KST -> 2026-12-08, 12-09, 12-10 are complete
  const pkgRows = applyPortfolioRules(aSignals.map(s => simulateLadderReplay(s, barsBy.get(s.symbol), base)).map(r => { if (r.open && r.exitAt < now - 30 * M) r.reason = 'DATA_END'; return r; }), base).rows;
  const s07Cfg = {...base, budgetMult: 0.7};
  const s07Rows = applyPortfolioRules(aSignals.map(s => simulateLadderReplay(s, barsBy.get(s.symbol), s07Cfg)), s07Cfg).rows;
  const newDay = '2026-12-09';
  const lockStr = '2026-12-09T10:00:00+09:00'; // 12-09 is partialStart, 12-10 is complete, 12-11 is partialEnd
  const x = buildAbcReport({aSignals, cSignals, cStats: {scoreNeverHigher: true, includesCooldownReleased: true}, bars: barsBy, base, capitalUSD: C, now, packageRows: pkgRows, size07Rows: s07Rows, options: {newPeriodFromKst: newDay, conditionLockedAtKst: lockStr}});
  assert.equal(x.ok, true);
  assert.deepEqual(x.consistency, {aRowsMatch: true, size07RowsMatch: true, bSameTrades: true, bBudgetExact: true, cIncludesCooldownReleased: true, cScoreNeverHigher: true, v8SameCapital: true});
  assert.deepEqual(x.rows.map(r => r.key), ['A', 'size07', 'B', 'C', 'V8']);
  const [A, S07, Bx, Cx, V8] = x.rows;
  assert.equal(A.all.trades, 4);
  near(Bx.all.netUSD, 0.7 * A.all.netUSD, 'B net 0.7x (cents)', 0.02);
  near(Bx.all.feeUSD, 0.7 * A.all.feeUSD, 'B fees 0.7x (cents)', 0.02);
  near(Bx.all.maxLossUSD, 0.7 * A.all.maxLossUSD, 'B worst trade', 0.02);
  assert.deepEqual([Bx.all.step3, Bx.all.step4, Bx.all.trades], [A.all.step3, A.all.step4, A.all.trades]);
  assert.equal(Cx.all.trades, 3);
  assert.equal(V8.all.trades, 3, 'V8 skips S1 (SHORT movePct 3.1 < 3.5)');
  assert.ok(Array.isArray(x.v8Coverage.simulated) && x.v8Coverage.simulated.length >= 6);
  assert.ok(Array.isArray(x.v8Coverage.unsimulated) && x.v8Coverage.unsimulated.some(s => s.includes('크라임 레이더')) && x.v8Coverage.unsimulated.some(s => s.includes('뉴스')));
  assert.notEqual(S07.all.netUSD, Bx.all.netUSD, 'size07 differs from B on the S LONG (0.784x vs 0.7x)');
  assert.equal(x.period.conditionLockedAtKst, lockStr);
  assert.equal(x.period.firstCompleteNewDayKst, '2026-12-10');
  assert.equal(x.period.newPeriodCompleteDays, 1, 'only 2026-12-10 is complete between lock (12-09 10:00 KST) and now (12-11 01:00 KST)');
  for (const r of x.rows) {
    assert.equal(r.front.trades + r.back.trades, r.all.trades, `${r.key} halves`);
    assert.equal(r.prior.trades + r.newPeriod.trades, r.all.trades, `${r.key} prior + new`);
    assert.equal(r.front.lossDays.days + r.back.lossDays.days, r.all.lossDays.days, `${r.key} days split`);
    assert.equal(r.prior.lossDays.days + r.newPeriod.lossDays.days, r.all.lossDays.days, `${r.key} days split at the new period`);
    assert.equal(r.newPeriod.lossDays.completeDays, 1);
    for (const w of ['all', 'front', 'back', 'prior', 'newPeriod']) for (const k of [3, 5]) {
      const I = new Set(r[w].lossDays.intraday[k].list);
      assert.ok(r[w].lossDays.close[k].list.every(d => I.has(d)), `${r.key} ${w} −${k}%: close days ⊆ intraday days`);
      assert.ok(r[w].lossDays.intraday[k].days <= r[w].lossDays.completeDays);
      assert.equal(r[w].lossDays.intraday[k].ratioText, `${r[w].lossDays.intraday[k].days}/${r[w].lossDays.completeDays}`);
    }
  }
  // When locked on 2026-12-10 10:00 KST and now is 2026-12-10 23:00 KST -> 0 complete new-period days!
  const beforeFirstComplete = buildAbcReport({aSignals, cSignals, bars: barsBy, base, capitalUSD: C, now: Date.parse('2026-12-10T14:00:00Z'), options: {newPeriodFromKst: '2026-12-10', conditionLockedAtKst: '2026-12-10T10:00:00+09:00'}});
  assert.equal(beforeFirstComplete.period.newPeriodStarted, true);
  assert.equal(beforeFirstComplete.period.firstCompleteNewDayKst, '2026-12-11');
  assert.equal(beforeFirstComplete.period.newPeriodCompleteDays, 0);
  const bfcTg = formatAbcTelegram({dayKst: '2026-12-10', abc: beforeFirstComplete});
  assert.match(bfcTg, /완전 관측 0일/);
  assert.match(bfcTg, /첫 완전일 12\/11/);
  // Future boundary: not started yet.
  const y = buildAbcReport({aSignals, cSignals, bars: barsBy, base, capitalUSD: C, now, options: {newPeriodFromKst: '2027-01-01', conditionLockedAtKst: '2027-01-01T10:00:00+09:00'}});
  assert.deepEqual([y.period.newPeriodStarted, y.period.newPeriodDays, y.period.newPeriodCompleteDays], [false, 0, 0]);
  assert.ok(formatAbcTelegram({dayKst: 'x', abc: y}).includes('아직 시작 전'));
  // Other thresholds / worst-day count from options: Telegram shows worst intraday/close and exact ratio format.
  const z = buildAbcReport({aSignals, cSignals, bars: barsBy, base, capitalUSD: C, now, options: {lossPcts: [4], worstDays: 2, newPeriodFromKst: newDay, conditionLockedAtKst: lockStr}});
  const zt = formatAbcTelegram({dayKst: 'x', abc: z});
  assert.deepEqual([Object.keys(z.rows[0].all.lossDays.intraday), z.rows[0].all.lossDays.worstClose.n], [['4'], 2]);
  assert.match(zt, /장중 −4% \(도달\/완전\) \| 마감 −4% \| 최악 2일 \(장중\/마감\)/);
  assert.match(zt, /V8: 테스트넷 v8 재현.*누락: 크라임 레이더/);
  assert.doesNotMatch(zt, /undefined|NaN|null/);
  // Defaults check.
  assert.equal(ABC_DEFAULTS.newPeriodFromKst, '2026-12-10');
  assert.equal(ABC_DEFAULTS.conditionLockedAtKst, '2026-12-10T10:00:00+09:00');
});

test('period boundary labeling: 11/16~12/09 (24 days) splits cleanly with exact inclusive day counts (11/29~12/09 = 11 days, never mislabeled 12 days)', () => {
  const base = live();
  const f = Date.parse('2026-11-16T01:00:00Z'); // 2026-11-16 10:00 KST (partialStart)
  const now = Date.parse('2026-12-09T01:00:00Z'); // 2026-12-09 10:00 KST (partialEnd)
  const sigs = [{key: 'L1|LONG|1', symbol: 'L1', direction: 'LONG', at: f, entry: 100, leverage: 10, spacingPct: 3, spacingSource: 'TEST', score: 82, grade: 'A', tierMult: 1, euMult: 1, sizeMult: 1}];
  const rep = buildAbcReport({aSignals: sigs, cSignals: sigs, bars: new Map([['L1', deepLong(f - 30_000)]]), base, capitalUSD: C, now});
  assert.equal(rep.ok, true);
  assert.equal(rep.period.fromDay, '2026-11-16');
  assert.equal(rep.period.toDay, '2026-12-09');
  assert.equal(rep.period.days, 24);
  assert.equal(rep.period.frontDays + rep.period.backDays, 24);
  // Check exact inclusive count matches frontEndDay..fromDay and toDay..midDay
  const inclusive = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / D) + 1;
  assert.equal(rep.period.frontDays, inclusive(rep.period.fromDay, rep.period.frontEndDay));
  assert.equal(rep.period.backDays, inclusive(rep.period.midDay, rep.period.toDay));
  assert.equal(rep.rows[0].all.lossDays.days, 24);
  assert.equal(rep.rows[0].all.lossDays.completeDays, 22, 'first partial day (11/16) and in-progress last day (12/09) excluded');
  const tg = formatAbcTelegram({dayKst: '2026-12-09', abc: rep});
  assert.ok(tg.includes(`${rep.period.backDays}일`), 'header backDays matches exact inclusive count');
  assert.ok(tg.includes(`총 ${rep.period.backDays}일 · 완전 관측 ${rep.period.backDays - 1}일`));
});

test('scheduler v10: the report carries abc (A / size07 / B / C / V8, self-consistent), a third Telegram message under 4096 per part, and the earlier blocks as before', async () => {
  assert.equal(DAILY_BACKTEST_VERSION, 10);
  const inp = syntheticReplayInput(777, {signals: 240, symbols: 10});
  // Saved breakdowns (no inputs in the synthetic log): RSI 0..5 so C differs from B.
  inp.signals.forEach((s, i) => { s.score = {...s.score, breakdown: {rsiExtreme: i % 6}}; });
  for (const options of [{}, {abc: {newPeriodFromKst: '2026-12-01', conditionLockedAtKst: '2026-12-01T00:00:00+09:00'}}]) {
    let clock = inp.now;
    const sent = [];
    const sched = new DailyBacktestScheduler({directory: null, fetchBars: inp.fetchBars, sendText: async t => sent.push(t), now: () => clock, sleep: async ms => { clock += ms; }, codeVersion: () => 'v10 test', options});
    const rep = await sched.runNow({notify: true, signals: inp.signals});
    const x = rep.abc;
    assert.equal(x.ok, true);
    assert.equal(Object.keys(rep).at(-1), 'abc');
    assert.deepEqual(x.consistency, {aRowsMatch: true, size07RowsMatch: true, bSameTrades: true, bBudgetExact: true, cIncludesCooldownReleased: true, cScoreNeverHigher: true, v8SameCapital: true});
    const [A, , Bx, Cx, V8] = x.rows;
    assert.deepEqual([A.all.trades, A.all.netUSD, A.all.maxLossUSD], [rep.windowAll.trades, rep.windowAll.netUSD, rep.windowAll.maxLossUSD], 'A = the package');
    near(Bx.all.netUSD, 0.7 * A.all.netUSD, 'B = 0.7 x A', 0.01 * A.all.trades);
    assert.ok(Cx.all.trades <= A.all.trades + (x.rescore.cooldownReleased || 0));
    assert.equal(x.rescore.methods.SAVED_BREAKDOWN, x.rescore.aSignals);
    assert.equal(x.rescore.includesCooldownReleased, true);
    assert.equal(x.rescore.kept, x.rescore.cSignals);
    assert.ok(V8 && Number.isFinite(V8.all.netUSD));
    assert.equal(x.period.newPeriodStarted, Boolean(options.abc));
    // Telegram: digest, exposure, then the loss days (each part ≤ 4096, no undefined / NaN / null).
    assert.equal(sent.length, 3);
    assert.match(sent[2], /^📉 \[손실일 비교 A·B·C·V8\]/);
    assert.equal(sent[2], formatAbcTelegram(rep));
    assert.ok(sent.every(p => p.length <= 4096));
    assert.doesNotMatch(sent[2], /undefined|NaN|null/);
    for (const k of ['A:', 'size07:', 'B:', 'C:', 'V8:']) assert.ok(sent[2].includes(`• ${k} `), k);
    assert.match(sent[2], /새 기간 12\/(10|01)~/);
    // The memory record marks all five runs.
    assert.ok(['ABC_A', 'ABC_size07', 'ABC_B', 'ABC_C', 'ABC_V8'].every(k => sched.status().lastRunMemory.marks.some(m => m.label === k)));
  }
});

test('production v8 replay keeps the pre-rollout A baseline on the same bars',async()=>{
 const inp=syntheticReplayInput(777,{signals:48,symbols:4});
 let clock=inp.now;
 const sched=new DailyBacktestScheduler({directory:null,fetchBars:inp.fetchBars,now:()=>clock,sleep:async ms=>{clock+=ms},
  getConfigs:()=>({live:scalpLiveExecConfig({},{v8Entries:true}),abcBaseline:scalpLiveExecConfig({}),testnet:scalpExecConfig({})})});
 const rep=await sched.runNow({notify:false,signals:inp.signals});
 assert.equal(rep.abc.ok,true);
 assert.deepEqual(rep.packages.live.config.steps,[1,2,3,6]);
 assert.deepEqual(rep.abc.baseline.config.steps,[2,2,4,6]);
 assert.equal(rep.abc.baseline.config.maxHoldMin,1440);
 assert.equal(rep.packages.live.config.maxHoldMin,960);
});
