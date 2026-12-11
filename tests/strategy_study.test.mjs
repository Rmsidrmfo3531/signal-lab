import test from 'node:test';
import assert from 'node:assert/strict';
import {DailyBacktestScheduler, selectReplaySignals, defaultReplayPackages} from '../daily_backtest.mjs';
import {buildStudyPool, studySelect, studyConfig, baselineParams, weightedScore, paramsDiff, STUDY_DIMS, runStrategyStudy, scoreParts} from '../strategy_study.mjs';
import {syntheticReplayInput} from './fixtures/daily_backtest_synthetic.mjs';

const recsOf = inp => inp.signals.map(s => ({kind: 'MOVE_REVERSAL', venue: 'TESTNET', ...s}));

test('study pool: the package params select exactly the daily backtest signals (keys and size)', () => {
  for (const seed of [777, 4242]) {
    const inp = syntheticReplayInput(seed, {signals: 200, symbols: 8});
    const live = defaultReplayPackages().live;
    const recs = recsOf(inp);
    const a = selectReplaySignals(recs, live).signals;
    const {pool} = buildStudyPool(recs, live);
    const B = baselineParams(live);
    assert.deepEqual(paramsDiff(B, B), {});
    const b = studySelect(pool, studyConfig(live, B)).signals;
    assert.deepEqual(b.map(s => [s.key, s.sizeMult, s.grade]), a.map(s => [s.key, s.sizeMult, s.grade]), `seed ${seed}`);
    assert.ok(pool.length >= a.length);
  }
});

test('study settings: slots keep the total margin, ATR trail, final line, weights', () => {
  const live = defaultReplayPackages().live;
  const B = baselineParams(live);
  const c4 = studyConfig(live, {...B, slots: '4', budgetMult: 1});
  assert.deepEqual([c4.maxOpen, c4.budgetMult, c4.maxOpenWhenAdding], [4, 0.75, 3]);
  const c5 = studyConfig(live, {...B, slots: '5', budgetMult: 0.7});
  assert.equal(+c5.budgetMult.toFixed(4), 0.42);
  const ca = studyConfig(live, {...B, trail: 'atr0.4'});
  assert.deepEqual([ca.trailAtrMult, ca.trailAtrMinPct, ca.trailAtrMaxPct], [0.4, 0.3, 1.5]);
  assert.equal('trailAtrMult' in studyConfig(live, B), false);
  assert.equal(studyConfig(live, {...B, fullStepLine: 60}).fullStepFinalLineRoePct, 60);
  assert.equal('fullStepFinalLineRoePct' in studyConfig(live, {...B, fullStepLine: 75}), false);
  assert.deepEqual(studyConfig(live, {...B, steps: '3-2-4-6'}).steps, [3, 2, 4, 6]);
  assert.deepEqual(studyConfig(live, {...B, longOnly: true}).sides, ['LONG']);
  const sig = {score: 80, parts: {rsiExtreme: 4, trend4h: 10, btcTrend4h: 10}};
  assert.equal(weightedScore(sig, {rsiExtreme: 0}), 76);
  assert.equal(weightedScore(sig, {trend4h: 1.5, btcTrend4h: 1.5}), 90);
  assert.equal(weightedScore({score: 98, parts: {trend4h: 20}}, {trend4h: 1.5}), 100);
  for (const vals of Object.values(STUDY_DIMS)) assert.ok(vals.length >= 2);
  // Score items: the saved breakdown without inputs, today's scoring with them (items add up to the recomputed base score).
  assert.deepEqual(scoreParts({score: {breakdown: {movePct: 24, trend4h: 10, rsiExtreme: 2}}}), {movePct: 24, trend4h: 10, btcTrend4h: 0, moveAtr: 0, retracedPct: 0, climaxVolume: 0, netRR: 0, rsiExtreme: 2});
  const ev = scoreParts({direction: 'SHORT', trend4h: 'range', btcTrend4h: 'down', evidence: {movePct: 4.9, moveAtr: 3.25, climaxVolumeRatio: 4.48, rsiPeak: 73.9, retracedPct: 22.2, rejection: 'WICK'}, plan: {netRR: 0.47}});
  assert.ok(ev && Object.values(ev).every(Number.isFinite) && Object.values(ev).reduce((a, b) => a + b, 0) > 50);
  assert.equal(scoreParts({}), null);
});

test('scheduler: the study runs after the report (report unchanged), off unless asked, baseline = the package', async () => {
  const inp = syntheticReplayInput(777, {signals: 160, symbols: 8});
  const make = study => { let clock = inp.now; return new DailyBacktestScheduler({directory: null, fetchBars: inp.fetchBars, now: () => clock, sleep: async ms => { clock += ms; }, study}); };
  const off = make(null);
  const r0 = await off.runNow({notify: false, signals: inp.signals});
  assert.equal(off.status().lastStudy, null);
  const on = make({enabled: true, options: {randomSamples: 8, refineTop: 1}});
  const r1 = await on.runNow({notify: false, signals: inp.signals});
  assert.deepEqual(r1, r0, 'the report is the same with the study on');
  const st = on.status().lastStudy;
  assert.equal(st.ok, true);
  assert.equal(st.version, 2);
  assert.deepEqual([st.baseline.all.trades, st.baseline.all.netUSD], [r1.windowAll.trades, r1.windowAll.netUSD]);
  assert.equal(st.baseline.train.trades + st.baseline.test.trades, st.baseline.all.trades);
  assert.deepEqual(Object.keys(st.profiles).sort(), ['active', 'aggressive', 'balanced', 'safe']);
  assert.deepEqual(Object.keys(st.sensitivity).sort(), Object.keys(STUDY_DIMS).sort());
  assert.ok(st.run.settings > Object.values(STUDY_DIMS).reduce((a, v) => a + v.length - 1, 0));
  assert.ok(st.signals.trades > 0 && Object.keys(st.signals.byScoreBand).length > 0 && st.signals.byLoggedReason);
  const json = JSON.stringify(st);
  assert.doesNotMatch(json, /NaN|undefined/);
  assert.ok(json.length < 200_000, `${json.length} bytes`);
  // The profiles are picked on the train part only and keep the train trade floor.
  for (const p of Object.values(st.profiles)) if (p) assert.ok(p.train.trades >= st.baseline.train.trades * 0.5);
});

test('study: the time cap still runs the package and reports the stop', async () => {
  const inp = syntheticReplayInput(4242, {signals: 80, symbols: 5});
  const live = defaultReplayPackages().live;
  const {pool} = buildStudyPool(recsOf(inp), live);
  const bars = new Map();
  const {PackedBars, normalizeBars} = await import('../daily_backtest.mjs');
  for (const sym of new Set(pool.map(s => s.symbol))) bars.set(sym, new PackedBars(normalizeBars(await inp.fetchBars(sym, inp.now - 40 * 86400_000, inp.now))));
  let t = 0;
  const st = await runStrategyStudy({pool, barsOf: s => bars.get(s), base: live, now: inp.now, options: {maxMs: 5}, clock: () => (t += 10)});
  assert.equal(st.ok, true);
  assert.equal(st.run.stopped, 'TIME');
  // The package and the named combinations (v2) run even when the time cap stops the rest.
  const {STUDY_CANDIDATES} = await import('../strategy_study.mjs');
  assert.equal(st.run.settings, 1 + STUDY_CANDIDATES.length);
  assert.ok(st.baseline.all.trades >= 0);
  assert.deepEqual(st.candidates.map(c => c.name), STUDY_CANDIDATES.map(c => c.name));
  for (const [i, c] of st.candidates.entries()) {
    for (const [k, v] of Object.entries(STUDY_CANDIDATES[i].change)) assert.equal(String(c.params[k]), String(v), `${c.name}.${k}`);
    assert.ok(c.test && c.train && c.all && Array.isArray(c.folds));
  }
  const none = await runStrategyStudy({pool: [], barsOf: () => null, base: live, now: inp.now});
  assert.deepEqual([none.ok, none.reason], [false, 'NO_POOL']);
});
