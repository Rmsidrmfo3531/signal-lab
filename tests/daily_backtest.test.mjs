import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DailyBacktestScheduler,
  DAILY_BACKTEST_VERSION,
  DAILY_BACKTEST_FILE,
  CATCH_UP_MAX_ATTEMPTS,
  simulateLadderReplay,
  formatDailyBacktestTelegram,
  kstParts,
  collectScalpSignals,
  selectReplaySignals,
  scalpSignalFiles,
  ladderReplayConfig,
  defaultReplayPackages,
  applyPortfolioRules,
  loadRecentScalpSignals,
  summarizeReplay,
  dailyBacktestView,
  replaySizing,
  shortLastStepUnits,
  SHORT_HIGH_TIER_1X,
  RISK_ALT_KEYS,
  replayCapitalUSD,
  maxDrawdownUSD,
  shortSideAlt,
  packageShortMult,
} from '../daily_backtest.mjs';
import crypto from 'node:crypto';
import {scalpExecConfig, scalpLiveExecConfig, SCALP_LIVE_LADDER_STEPS, SCALP_LIVE_SCORE_TIER_MULTS, scalpLadderSizeMult, scalpScoreTierMultiplier, scalpSessionMultiplier, SCALP_LIVE_CONFIRM_TOKEN} from '../scalp_executor.mjs';
import {TRADER_LADDER, planLadder} from '../scalp_ladder.mjs';
import {SCALP_SCORE_TIER_MULTS} from '../scalp_reversal.mjs';
import {signalsPath} from '../scalp_journal.mjs';
import {dailyBacktestHTML} from '../public/live_control.js';
import {syntheticReplayInput} from './fixtures/daily_backtest_synthetic.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'daily-bt-'));
const M = 60_000, H = 3600_000, B = 5 * M;
// Real signal lines copied from the reports repository (tests/fixtures/daily_backtest_signals.json; replay-irrelevant
// observation fields removed): BTW LONG entered 82, ZEN SHORT entered 91, GRASS SHORT EU 75 (#479 EU short floor; off by
// default since 2026-12-08), CKB SHORT
// squeeze guard, DASH SHORT skipped before the score (same side), XPL LONG 45, TAG SHORT box retest (not a scan signal).
const FIXTURE = JSON.parse(fs.readFileSync(new URL('./fixtures/daily_backtest_signals.json', import.meta.url), 'utf8')).signals;
const bySym = s => FIXTURE.find(x => x.symbol === s);
const writeLines = (file, rows) => fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
/** Flat 5m bars around a price from `from` for `n` bars. */
const flat = (from, n, px) => Array.from({length: n}, (_, i) => ({t: from + i * B, o: px, h: px * 1.0005, l: px * 0.9995, c: px}));
// v6 (2026-12-08 23:45): the real-account package cuts SHORT to 0.5x (SCALP_LIVE_SHORT_SIZE_MULT, default 0.5). The v4 / v5
// alternatives and goldens below were defined on the package before it (SHORT 1.0x), so they run on that package
// (SCALP_LIVE_SHORT_SIZE_MULT=1, the user's way back); the v6 tests at the end check the default against them.
const V5_LIVE_ENV = {SCALP_LIVE_SHORT_SIZE_MULT: '1'};
const V7_TN_ENV = {
  SCALP_LADDER_STEPS: '2,2,4,6', SCALP_LADDER_MAX_HOLD_MIN: '1440', SCALP_LADDER_FULL_STEP_MAX_HOLD_MIN: '480',
  SCALP_LADDER_FULL_STEP_FINAL_LINE_ROE_PCT: '75', SCALP_LADDER_PARTIAL_PCT: '30', SCALP_LADDER_TRAIL_PCT: '0.5',
  SCALP_LADDER_DELAY_MIN_STEP: '3', SCALP_SHORT_MIN_MOVE_PCT: '0',
};
const v5Packages = () => ({live: ladderReplayConfig(scalpLiveExecConfig(V5_LIVE_ENV), {name: 'live'}), testnet: ladderReplayConfig(scalpExecConfig(V7_TN_ENV), {name: 'testnet'})});
const v5Configs = () => ({live: scalpLiveExecConfig(V5_LIVE_ENV), testnet: scalpExecConfig(V7_TN_ENV)});
const v6Configs = () => ({live: scalpLiveExecConfig({}), testnet: scalpExecConfig(V7_TN_ENV)});

test('loader reads the KST day files (testnet, real account, rotated) that scalp_journal writes; v1 names alone found nothing', () => {
  const dir = tmp();
  try {
    const now = Date.parse('2026-12-08T00:00:00Z');
    // The executor's own file naming (scalp_executor #logSignal: signalsPath(<dir>/scalp-signals.jsonl, at)).
    for (const s of FIXTURE) {
      const f = signalsPath(path.join(dir, 'scalp-signals.jsonl'), s.at);
      fs.appendFileSync(f, JSON.stringify(s) + '\n');
    }
    // The real account logs the same BTW signal (duplicate key) into its own day file, and a rotated part exists.
    const btw = bySym('BTWUSDT');
    writeLines(signalsPath(path.join(dir, 'scalp-signals-live.jsonl'), btw.at), [{...btw, entered: false, reason: 'MAX_OPEN_POSITIONS'}]);
    const zen = bySym('ZENUSDT');
    writeLines(signalsPath(path.join(dir, 'scalp-signals.jsonl'), zen.at).replace(/\.jsonl$/, '.1.jsonl'), [{...zen, symbol: 'ZENROTUSDT'}]);
    // Older than the lookback: left out.
    writeLines(signalsPath(path.join(dir, 'scalp-signals.jsonl'), now - 40 * 86400_000), [{...btw, symbol: 'OLDUSDT', at: now - 40 * 86400_000, barAt: now - 40 * 86400_000}]);

    const files = scalpSignalFiles(dir, {now, lookbackDays: 35});
    assert.ok(files.some(f => f.name === 'scalp-signals-2026-12-06.jsonl' && f.venue === 'TESTNET'));
    assert.ok(files.some(f => f.name === 'scalp-signals-live-2026-12-07.jsonl' && f.venue === 'LIVE'), 'BTW 06:55 KST 12-07');
    assert.ok(files.some(f => f.name === 'scalp-signals-2026-12-06.1.jsonl' && f.rotated), 'ZEN 02:10 KST 12-06');
    assert.ok(!files.some(f => f.name.includes('2026-10')), 'files older than the lookback are not read');
    assert.equal(fs.existsSync(path.join(dir, 'scalp-signals.jsonl')), false, 'the v1 file name does not exist on a rotated setup');

    const {signals, stats} = collectScalpSignals(dir, {now, lookbackDays: 35});
    assert.equal(stats.byVenue.LIVE, 1);
    assert.equal(stats.duplicates, 1, 'testnet + real account copy of one signal is one');
    assert.ok(!signals.some(s => s.symbol === 'TAGUSDT'), 'box retest trigger is not a scan signal');
    assert.ok(!signals.some(s => s.symbol === 'OLDUSDT'));
    const keptBtw = signals.find(s => s.symbol === 'BTWUSDT');
    assert.equal(keptBtw.entered, true, 'the richer (entered) record is kept');

    const pk = defaultReplayPackages();
    const sel = selectReplaySignals(signals, pk.live);
    const syms = sel.signals.map(s => s.symbol).sort();
    assert.deepEqual(syms, ['BTWUSDT', 'DASHUSDT', 'GRASSUSDT', 'ZENROTUSDT', 'ZENUSDT'], 'GRASS EU short 75 replayed: no EU short floor by default');
    assert.equal(sel.excluded.EU_SESSION_SHORT_MIN_SCORE, undefined);
    // SCALP_EU_SHORT_MIN_SCORE=80 (the #479 floor) still keeps it out.
    const sel80 = selectReplaySignals(signals, ladderReplayConfig(scalpLiveExecConfig({SCALP_EU_SHORT_MIN_SCORE: '80'})));
    assert.deepEqual(sel80.signals.map(s => s.symbol).sort(), ['BTWUSDT', 'DASHUSDT', 'ZENROTUSDT', 'ZENUSDT']);
    assert.equal(sel80.excluded.EU_SESSION_SHORT_MIN_SCORE, 1, 'GRASS short 75 in the EU session < 80');
    assert.equal(sel.excluded.SHORT_SQUEEZE_GUARD, 1, 'recorded market guard stays');
    assert.equal(sel.excluded.SCORE_BELOW_MINIMUM, 1, 'XPL 45');
    const dash = sel.signals.find(s => s.symbol === 'DASHUSDT');
    assert.equal(dash.source, 'PRE_SCORE_SKIP', 'skipped before the score: re-scored from its inputs, entered at the signal close');
    assert.equal(dash.entry, bySym('DASHUSDT').candle.close);
    const zenSel = sel.signals.find(s => s.symbol === 'ZENUSDT');
    assert.equal(zenSel.grade, 'S');
    assert.equal(zenSel.sizeMult, SCALP_LIVE_SCORE_TIER_MULTS.S);
    // The v1 entry point returns the same signals.
    assert.equal(loadRecentScalpSignals(dir, {now, lookbackDays: 35}).length, 5);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('replay settings are read from the executor configs (no copies): real account and testnet packages, .env override', () => {
  const live = ladderReplayConfig(scalpLiveExecConfig({}));
  const tn = ladderReplayConfig(scalpExecConfig({}));
  assert.deepEqual(live.steps, [...SCALP_LIVE_LADDER_STEPS]);
  assert.deepEqual(tn.steps, [...TRADER_LADDER.steps]);
  for (const c of [live, tn]) {
    assert.equal(c.management, 'TRADER_LADDER');
    assert.equal(c.tpNetPct, TRADER_LADDER.tpNetPct);
    assert.equal(c.spacingMinPct, 3.0);
    assert.equal(c.spacingAtrMult, TRADER_LADDER.spacingAtrMult);
    assert.equal(c.partialTrail, true);
    assert.equal(c.runnerMaxHoldMin, 120);
    assert.equal(c.finalLineRoePct, 75);
    assert.equal(c.euShortMinScore, 0, 'EU short floor off by default (2026-12-08; #479 had 80)');
    assert.equal(c.euBlockCounterTrend, true, 'the EU counter-trend block stays');
    assert.equal(c.delayAdverse, true);
    assert.equal(c.minScore, 70);
  }
  // LIVE stays on v7 defaults; TESTNET runs v8 optimal defaults.
  assert.deepEqual([live.maxHoldMin, live.fullStepMaxHoldMin, live.partialPct, live.trailPct, live.delayMinStep, live.shortMinMovePct], [1440, 480, 30, 0.5, 3, 0]);
  assert.equal(live.fullStepFinalLineRoePct, undefined);
  assert.deepEqual([tn.maxHoldMin, tn.fullStepMaxHoldMin, tn.partialPct, tn.trailPct, tn.delayMinStep, tn.shortMinMovePct, tn.fullStepFinalLineRoePct], [960, 240, 20, 0.4, 2, 3.5, 60]);
  assert.equal(live.sessionEuMult, 1.0);
  assert.equal(tn.sessionEuMult, 0.5);
  assert.deepEqual(live.scoreTierMults, {...SCALP_LIVE_SCORE_TIER_MULTS});
  assert.deepEqual(tn.scoreTierMults, {...SCALP_SCORE_TIER_MULTS});
  assert.equal(live.capShare, 0.8);
  assert.equal(tn.capShare, TRADER_LADDER.capShare);
  assert.equal(live.maxOpen, 3);
  assert.equal(live.maxSameSide, 3);
  assert.equal(live.maxOpenWhenAdding, 2);
  assert.equal(tn.maxSameSide, 4);
  // A value set in .env reaches the replay.
  const o = ladderReplayConfig(scalpLiveExecConfig({SCALP_LIVE_LADDER_TP_PCT: '1.2', SCALP_LADDER_FULL_STEP_MAX_HOLD_MIN: '360', SCALP_EU_SHORT_MIN_SCORE: '85'}));
  assert.equal(o.tpNetPct, 1.2);
  assert.equal(o.fullStepMaxHoldMin, 360);
  assert.equal(o.euShortMinScore, 85);
  // SCALP_STOP_LOSS=on runs the CURRENT management, not the ladder.
  assert.equal(ladderReplayConfig(scalpExecConfig({SCALP_STOP_LOSS: 'on'})).management, 'CURRENT');
});

test('replay: 8 h cap from the last fill once every step is filled, 24 h from the entry, final line vs emergency stop, adverse-candle delay, funding', () => {
  const live = defaultReplayPackages().live;
  const at = Date.parse('2026-12-07T01:00:30Z');
  const t0 = Math.floor(at / B) * B;
  const sig = {symbol: 'AAAUSDT', direction: 'LONG', at, entry: 100, leverage: 10, sizeMult: 1, score: 80, grade: 'A', spacingPct: 3, spacingSource: 'TEST'};
  // Price walks down through all three add levels (97, 94.09, 91.27) in small steps, then stays flat above the final line.
  const walk = [];
  let px = 100;
  for (let i = 0; i < 30; i++) { const o = px; px = Math.max(91.0, px - 0.35); walk.push({t: t0 + i * B, o, h: o + 0.05, l: px - 0.02, c: px}); }
  const full = [...walk, ...flat(t0 + 30 * B, 12 * 30, px)];
  const r1 = simulateLadderReplay(sig, full, live);
  assert.equal(r1.filled, 4);
  assert.equal(r1.reason, 'MAX_HOLD');
  assert.equal(r1.fullStepCapped, true);
  const sinceLast1 = (r1.exitAt - r1.fillTimes.at(-1)) / M;
  assert.ok(sinceLast1 >= 8 * 60 && sinceLast1 < 8 * 60 + 10, `closed 8 h after the last fill (${sinceLast1} min)`);
  assert.ok(r1.fillTimes.at(-1) - at > H, 'the 4th step filled about 2 h in, so it is not 8 h from the entry');
  assert.ok(r1.fundingUSD > 0, 'funding charged at 08:00 UTC');
  // The same walk starting `startH` hours after the entry, flat for long after it.
  const walkAt = startH => [...flat(t0, 12 * startH, 100), ...walk.map((b, i) => ({...b, t: t0 + (12 * startH + i) * B})), ...flat(t0 + (12 * startH + 30) * B, 12 * 30, px)];
  // (a) 4th step about 7 h after the entry: not closed right after it (#479 closed it at 8 h from the entry), closed 8 h after it.
  const r5 = simulateLadderReplay(sig, walkAt(5), live);
  assert.equal(r5.filled, 4);
  const fill5 = r5.fillTimes.at(-1);
  assert.ok(fill5 - at >= 6.5 * H && fill5 - at < 8 * H, `4th fill ${(fill5 - at) / M} min after the entry`);
  assert.equal(r5.reason, 'MAX_HOLD');
  assert.equal(r5.fullStepCapped, true);
  assert.ok(r5.exitAt >= fill5 + 8 * H && r5.exitAt < fill5 + 8 * H + 10 * M, `closed 8 h after the 4th fill (${(r5.exitAt - fill5) / M} min)`);
  // (b) 4th step about 20 h after the entry: the 24 h cap from the entry comes first, not flagged as the 8 h cap.
  const r6 = simulateLadderReplay(sig, walkAt(18), live);
  assert.equal(r6.filled, 4);
  assert.ok(r6.fillTimes.at(-1) - at >= 19.5 * H && r6.fillTimes.at(-1) - at < 21 * H);
  assert.equal(r6.reason, 'MAX_HOLD');
  assert.equal(r6.fullStepCapped, false);
  assert.ok(r6.exitAt >= at + 24 * H && r6.exitAt < at + 24 * H + 10 * M, `closed at 24 h from the entry (${r6.holdMin} min)`);

  // Three steps only (price stops above the 4th level): no 8 h cap, the 24 h cap closes it.
  const walk3 = [];
  px = 100;
  for (let i = 0; i < 20; i++) { const o = px; px = Math.max(93.5, px - 0.35); walk3.push({t: t0 + i * B, o, h: o + 0.05, l: px - 0.02, c: px}); }
  const three = [...walk3, ...flat(t0 + 20 * B, 12 * 26, px)];
  const r2 = simulateLadderReplay(sig, three, live);
  assert.equal(r2.filled, 3);
  assert.equal(r2.reason, 'MAX_HOLD');
  assert.equal(r2.fullStepCapped, false);
  assert.ok(r2.holdMin >= 24 * 60, `held to 24 h (${r2.holdMin} min)`);

  // A crash through the line before the ladder is full: the executor's EMERGENCY_ROE_STOP; after it: LADDER_FINAL_LINE.
  const crash = [{t: t0, o: 100, h: 100.1, l: 99.5, c: 99.6}, {t: t0 + B, o: 99.6, h: 99.6, l: 80, c: 80}];
  const r3 = simulateLadderReplay({...sig, delay: true}, crash, {...live, delayAdverse: false});
  assert.equal(r3.reason, 'FINAL_LINE', 'all adds filled in the crash bar, then the line');
  const r4 = simulateLadderReplay(sig, crash, live);
  assert.equal(r4.reason, 'EMERGENCY_ROE_STOP', 'the 3rd add is held back on the adverse marubozu, the line closes the 2-step position');
  assert.equal(r4.filled, 2);
  assert.equal(r4.delays, 1);
  assert.ok(r4.net < 0);
});

test('replay: TP 0.8 % net with a 30 % partial and a 0.5 % trailing runner; a TP in an add bar needs the close', () => {
  const live = defaultReplayPackages().live;
  const at = Date.parse('2026-12-07T02:00:10Z');
  const t0 = Math.floor(at / B) * B;
  const sig = {symbol: 'SOLUSDT', direction: 'SHORT', at, entry: 1.0, leverage: 10, sizeMult: 1, score: 85, spacingPct: 3, spacingSource: 'TEST'};
  const bars = [
    {t: t0, o: 1.0, h: 1.002, l: 0.988, c: 0.99},
    {t: t0 + B, o: 0.99, h: 0.991, l: 0.980, c: 0.982},
    {t: t0 + 2 * B, o: 0.982, h: 0.987, l: 0.981, c: 0.986},
  ];
  const r = simulateLadderReplay(sig, bars, live);
  assert.equal(r.reason, 'RUNNER_TRAIL');
  assert.equal(r.partial, true);
  assert.ok(r.net > 0);
  assert.ok(r.feeUSD > 0);
  // Bar touches the 2nd step (1.03) and the original TP's side within one bar but closes above the new TP: no TP.
  const up = [{t: t0, o: 1.0, h: 1.031, l: 0.985, c: 1.02}, {t: t0 + B, o: 1.02, h: 1.021, l: 1.019, c: 1.02}];
  const r2 = simulateLadderReplay(sig, up, live);
  assert.equal(r2.filled, 2);
  assert.equal(r2.reason, 'OPEN');
});

test('portfolio rules: one position per coin, same-side cap with the deep-ladder limit, loss cooldown', () => {
  const live = defaultReplayPackages().live;
  const t = Date.parse('2026-12-07T00:00:00Z');
  const row = (symbol, direction, at, exitAt, net, extra = {}) => ({symbol, direction, at, exitAt, net, fillTimes: [at], runnerAt: null, ...extra});
  const rows = [
    row('A', 'SHORT', t, t + 5 * H, 5),
    row('A', 'SHORT', t + H, t + 2 * H, 5),            // A still held
    row('B', 'SHORT', t + H, t + 6 * H, -50, {fillTimes: [t + H, t + 1.5 * H]}),
    row('C', 'SHORT', t + 2 * H, t + 3 * H, 5),        // deep ladder (B step 2) -> cap 2 same side
    row('D', 'LONG', t + 2 * H, t + 3 * H, 5),
    row('B', 'SHORT', t + 7 * H, t + 8 * H, 5),        // 1 h after B's loss: cooldown 120 min
  ];
  // Real account: 3 open at most, 2 once a ladder is at step 2+ (SCALP_LIVE_MAX_OPEN_WHEN_ADDING), same side 3.
  const {rows: taken, skipped} = applyPortfolioRules(rows, live);
  assert.deepEqual(taken.map(r => r.symbol), ['A', 'B']);
  assert.equal(skipped.SYMBOL_ALREADY_HELD, 1);
  assert.equal(skipped.MAX_OPEN_POSITIONS, 2, 'B is at step 2: C and D wait');
  assert.equal(skipped.SYMBOL_LOSS_COOLDOWN, 1);
  // Testnet (#487 maxOpenWhenAdding 2, like scalp_executor): with no total cap (maxOpen 0) the deep-ladder limit only
  // tightens the same side to 2, so short C waits and long D enters.
  const tn = applyPortfolioRules(rows, defaultReplayPackages().testnet);
  assert.deepEqual(tn.rows.map(r => r.symbol), ['A', 'B', 'D']);
  assert.equal(tn.skipped.SYMBOL_LOSS_COOLDOWN, 1);
  const side = applyPortfolioRules([0, 1, 2, 3, 4].map(i => row('S' + i, 'SHORT', t + i * M, t + H, 1)), defaultReplayPackages().testnet);
  assert.equal(side.rows.length, 4);
  assert.equal(side.skipped.MAX_SAME_SIDE, 1);
});

function writeDayFixture(dir) {
  for (const s of FIXTURE) fs.appendFileSync(signalsPath(path.join(dir, 'scalp-signals.jsonl'), s.at), JSON.stringify(s) + '\n');
}
/** Bars for any symbol: a small dip then a drift in the trade's favour, from 20 h before to 30 h after the signal. */
function barsFor(sym, startMs, endMs) {
  const s = FIXTURE.find(x => x.symbol === sym);
  const px = Number(s?.plan?.entry) || Number(s?.candle?.close) || 1;
  const dir = s?.direction === 'SHORT' ? -1 : 1;
  const out = [];
  for (let t = Math.floor(startMs / B) * B; t <= endMs; t += B) {
    const k = t < s.at ? 0 : Math.min(1, (t - s.at) / (2 * H));
    const c = px * (1 + dir * 0.02 * k);
    out.push({t, o: c, h: c * 1.001, l: c * 0.999, c});
  }
  return out;
}

test('scheduler: 03:30 KST once a day on the day files, report split by side / session / grade / step, Telegram digest', async () => {
  const dir = tmp();
  try {
    writeDayFixture(dir);
    let clock = Date.parse('2026-12-07T18:29:00Z'); // 2026-12-08 03:29 KST
    const calls = [], sent = [];
    const sched = new DailyBacktestScheduler({
      directory: dir,
      fetchBars: async (sym, s, e) => { calls.push({sym, at: clock}); return barsFor(sym, s, e); },
      sendText: async text => sent.push(text),
      now: () => clock,
      sleep: async ms => { clock += ms; },
    });
    assert.equal(sched.shouldRunNow(), false);
    assert.equal(await sched.tick(), null);
    clock = Date.parse('2026-12-07T18:30:00Z');
    const rep = await sched.tick();
    assert.equal(rep.ok, true);
    assert.equal(rep.version, DAILY_BACKTEST_VERSION);
    assert.equal(rep.signalsLoaded, 6, 'six scan signals in the day files (box retest left out)');
    assert.equal(rep.packages.live.signals, 4, 'GRASS EU short 75 is replayed: no EU short floor by default');
    assert.equal(rep.windowAll.trades, 4);
    assert.equal(rep.windowAll.wins, 4);
    assert.ok(rep.breakdownAll.bySide.LONG.trades === 1 && rep.breakdownAll.bySide.SHORT.trades === 3);
    assert.ok(rep.breakdownAll.byGrade.S.trades === 1);
    assert.ok(rep.breakdownAll.bySteps['1'].trades === 4);
    assert.equal(rep.liveConfig.euShortMinScore, 0);
    assert.ok(rep.windowAll.feeUSD > 0);
    assert.equal(rep.packages.testnet.config.sessionEuMult, 0.5);
    assert.deepEqual(rep.liveConfig.steps, [...SCALP_LIVE_LADDER_STEPS]);
    const keys = rep.alternatives.map(a => a.key);
    // v6: the package cuts SHORT to 0.5x (the executor default), so the SHORT-size alternative is 1.0x (이전), never 0.25x.
    for (const k of ['conservative', 'extended', 'euHalf', 'shortSteps3', 'shortNo4hUp', 'shortFull', 'euShortFloor80', 'shortNoDoubleDown', 'shortMinMove35', 'shortLastStep4', 'shortHighTier1x', 'shortRiskCombo']) assert.ok(keys.includes(k), k);
    assert.ok(!keys.includes('euShortFloorOff'), 'no alternative equal to the package itself');
    assert.ok(!keys.includes('shortHalf'), 'no alternative equal to the package itself (0.5x) nor 0.25x');
    const floor80 = rep.alternatives.find(a => a.key === 'euShortFloor80');
    assert.equal(floor80.trades, 3, 'the #479 floor would leave GRASS out');
    assert.match(floor80.label, /유럽 숏 80점 하한/);
    assert.ok(rep.unsimulated.length >= 5);
    // v7: the digest, then the exposure comparison as a second message (the digest itself unchanged); v10: the A/B/C/V8 loss days third.
    assert.equal(sent.length, 3);
    assert.match(sent[1], /^🧪 \[백테스트 비교안\] 2026-12-08/);
    assert.match(sent[2], /^📉 \[손실일 비교 A·B·C·V8\] 2026-12-08/);
    assert.match(sent[0], /일일 자동 백테스트/);
    assert.match(sent[0], /2026-12-08/);
    assert.match(formatDailyBacktestTelegram(rep), /대안 비교/);
    assert.match(formatDailyBacktestTelegram(rep), /숏 2·2·4까지만/);
    assert.match(sent[0], /- 숏 4단계 4단위 \(2·2·4·4\): 4건/);
    assert.match(sent[0], /- 숏 S·A\+ 1\.0배: 4건/);
    assert.match(sent[0], /- 숏 4단계 4단위 \+ S·A\+ 1\.0배 \(함께\): 4건/);
    assert.match(sent[0], /보유 24h\(4단계 체결 후 8h\)/);
    assert.match(sent[0], /유럽숏 하한 없음/);
    assert.doesNotMatch(sent[0], /유럽숏 0점/);
    assert.match(sent[0], /유럽 1x · 숏 0\.5x · /, 'the package line shows the SHORT cut');
    assert.match(sent[0], /- 숏 1\.0배 \(이전\): 4건/);
    // The #live scalp details show it (testnet page; /api/live/overview dailyBacktest = status()).
    const view = dailyBacktestView(sched.status());
    assert.ok(JSON.stringify(view).length < JSON.stringify(sched.status()).length, 'the screen gets a trimmed view');
    const html = dailyBacktestHTML(view);
    assert.match(html, /일일 자동 백테스트 \(최신 설정 재생\)/);
    assert.match(html, /실계좌 설정 14일/);
    assert.match(html, /테스트넷 설정/);
    assert.match(html, /숏/);
    assert.match(html, /4H 상승 중 숏 금지/);
    assert.match(html, /숏 4단계 4단위 \(2·2·4·4\)/);
    assert.match(html, /숏 S·A\+ 1\.0배/);
    assert.match(html, /재생하지 못하는 실행기 동작/);
    assert.match(html, /보유 24시간\(4단계 체결 후 8시간\)/);
    assert.match(html, /유럽 숏 점수 하한 없음/);
    assert.match(html, /등급·세션 배수 적용 · 숏 0\.5x\)/);
    assert.match(html, /<tr><td>숏 1\.0배 \(이전\)<\/td>/);
    assert.doesNotMatch(html, /유럽 숏 0점|진입 기준 계산/);
    assert.doesNotMatch(html, /undefined|NaN/);
    assert.match(dailyBacktestHTML({running: true, progress: {phase: 'FETCH', windows: 10, windowsDone: 3, requests: 4}, scheduleKst: '03:30 KST', lastReport: null}), /봉 구간 3\/10/);
    // Same KST day after a restart: not again.
    const sched2 = new DailyBacktestScheduler({directory: dir, fetchBars: async () => [], now: () => clock + H});
    assert.equal(sched2.shouldRunNow(), false);
    assert.equal(sched2.needsCatchUp(), false);
    assert.equal(sched2.status().lastReport.version, DAILY_BACKTEST_VERSION);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('EU short floor turned back on (SCALP_EU_SHORT_MIN_SCORE=80): the package keeps GRASS out, the alternative lifts it, texts show 80', async () => {
  const dir = tmp();
  try {
    writeDayFixture(dir);
    let clock = Date.parse('2026-12-07T18:30:00Z');
    const sent = [];
    const env = {SCALP_EU_SHORT_MIN_SCORE: '80'};
    const sched = new DailyBacktestScheduler({
      directory: dir,
      getConfigs: () => ({live: scalpLiveExecConfig(env), testnet: scalpExecConfig(env)}),
      fetchBars: async (sym, s, e) => barsFor(sym, s, e),
      sendText: async t => sent.push(t),
      now: () => clock,
      sleep: async ms => { clock += ms; },
    });
    const rep = await sched.tick();
    assert.equal(rep.liveConfig.euShortMinScore, 80);
    assert.equal(rep.packages.live.signals, 3);
    assert.equal(rep.packages.live.excluded.EU_SESSION_SHORT_MIN_SCORE, 1);
    const keys = rep.alternatives.map(a => a.key);
    assert.ok(keys.includes('euShortFloorOff') && !keys.includes('euShortFloor80'), keys.join());
    const off = rep.alternatives.find(a => a.key === 'euShortFloorOff');
    assert.equal(off.label, '유럽 숏 80점 하한 해제');
    assert.equal(off.trades, 4);
    assert.match(sent[0], /유럽숏 80점/);
    assert.match(dailyBacktestHTML(dailyBacktestView(sched.status())), /유럽 숏 80점 이상/);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('catch-up: a run cut short by a restart (no done mark) is tried again, at most CATCH_UP_MAX_ATTEMPTS a day', async () => {
  const dir = tmp();
  try {
    writeDayFixture(dir);
    const day = '2026-12-08';
    let clock = Date.parse('2026-12-08T01:00:00Z'); // 10:00 KST
    // The server on 2026-12-09: the v-current catch-up started (key saved), then an auto-update restart killed it.
    fs.writeFileSync(path.join(dir, DAILY_BACKTEST_FILE), JSON.stringify({lastRunDayKst: day, lastReport: {ok: true, at: 1796668374736, dayKst: day, signalsLoaded: 5, replayed: 1, version: DAILY_BACKTEST_VERSION - 1}, catchUp: {key: `${DAILY_BACKTEST_VERSION}|${day}`, at: clock - 30 * M, reason: 'VERSION'}}));
    const mk = (fetchBars) => new DailyBacktestScheduler({directory: dir, fetchBars, sendText: async () => {}, now: () => clock, sleep: async ms => { clock += ms; }});
    const a = mk(async (sym, s, e) => barsFor(sym, s, e));
    assert.equal(a.needsCatchUp(), true, 'interrupted (no done mark) → retried');
    const rep = await a.catchUp();
    assert.equal(rep.trigger, 'STARTUP_CATCHUP');
    assert.equal(rep.version, DAILY_BACKTEST_VERSION);
    assert.equal(a.status().catchUp.done, true);
    assert.equal(a.status().catchUp.attempts, 2);
    assert.equal(mk(async () => []).needsCatchUp(), false, 'finished → not again');

    // A run that keeps failing (throws every time) stops after CATCH_UP_MAX_ATTEMPTS that day.
    fs.writeFileSync(path.join(dir, DAILY_BACKTEST_FILE), JSON.stringify({lastRunDayKst: day, lastReport: {ok: true, at: 1796668374736, dayKst: day, signalsLoaded: 5, replayed: 1, version: DAILY_BACKTEST_VERSION - 1}}));
    let tries = 0;
    for (let i = 0; i < CATCH_UP_MAX_ATTEMPTS + 2; i++) {
      const b = mk(async () => { throw new Error('boom'); });
      b.getConfigs = () => { throw new Error('boom'); };
      if (!b.needsCatchUp()) break;
      tries++;
      await b.catchUp().catch(() => {});
    }
    assert.equal(tries, CATCH_UP_MAX_ATTEMPTS);
    const st = JSON.parse(fs.readFileSync(path.join(dir, DAILY_BACKTEST_FILE), 'utf8'));
    assert.equal(st.catchUp.attempts, CATCH_UP_MAX_ATTEMPTS);
    assert.equal(st.catchUp.done, false);
    // The next KST day it is due again.
    clock += 24 * 60 * M;
    assert.equal(mk(async () => []).needsCatchUp(), true);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('catch-up: an empty or older-version last report is replaced once shortly after a start, never repeated that day', async () => {
  const dir = tmp();
  try {
    writeDayFixture(dir);
    // The server's state today: v1 report at 03:32 KST with signalsLoaded 0.
    fs.writeFileSync(path.join(dir, DAILY_BACKTEST_FILE), JSON.stringify({lastRunDayKst: '2026-12-08', lastReport: {ok: true, at: 1796668374736, dayKst: '2026-12-08', signalsLoaded: 0, replayed: 0}}));
    let clock = Date.parse('2026-12-08T01:00:00Z'); // 10:00 KST, after the 03:30 run
    let reads = 0;
    const sent = [];
    const mk = () => new DailyBacktestScheduler({directory: dir, fetchBars: async (sym, s, e) => { reads++; return barsFor(sym, s, e); }, sendText: async t => sent.push(t), now: () => clock, sleep: async ms => { clock += ms; }});
    const a = mk();
    assert.equal(a.shouldRunNow(), false, 'the scheduled run already happened today');
    assert.equal(a.needsCatchUp(), true);
    const rep = await a.catchUp();
    assert.equal(rep.trigger, 'STARTUP_CATCHUP');
    assert.ok(rep.signalsLoaded > 0);
    assert.ok(reads > 0);
    assert.equal(sent.length, 3, 'digest, the v7 exposure comparison and the v9 A/B/C loss days on the existing channel');
    assert.equal(await a.catchUp(), null, 'once');
    const b = mk();
    assert.equal(b.needsCatchUp(), false, 'not again after a restart');
    assert.equal(await b.catchUp(), null);

    // No signal files at all: the catch-up runs once that day and does not loop on restarts.
    const empty = tmp();
    try {
      fs.writeFileSync(path.join(empty, DAILY_BACKTEST_FILE), JSON.stringify({lastRunDayKst: null, lastReport: {signalsLoaded: 0}}));
      clock = Date.parse('2026-12-07T16:00:00Z'); // 01:00 KST, before 03:30
      const c = new DailyBacktestScheduler({directory: empty, fetchBars: async () => [], now: () => clock});
      const r = await c.catchUp();
      assert.equal(r.signalsLoaded, 0);
      assert.ok(r.warnings.some(w => w.includes('신호 파일')));
      assert.equal(c.status().lastRunDayKst, null, 'before 03:30 the scheduled run of the day still comes');
      const d = new DailyBacktestScheduler({directory: empty, fetchBars: async () => [], now: () => clock + 10 * M});
      assert.equal(d.needsCatchUp(), false);
      clock = Date.parse('2026-12-07T18:31:00Z');
      assert.equal(d.shouldRunNow(), true);
    } finally {
      fs.rmSync(empty, {recursive: true, force: true});
    }
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('BingX reads: spaced by requestGapMs, never while a scan runs, capped at maxRequests (newest windows first)', async () => {
  const dir = tmp();
  try {
    writeDayFixture(dir);
    let clock = Date.parse('2026-12-08T01:00:00Z');
    const times = [];
    let busyUntil = clock + 30_000;
    const sched = new DailyBacktestScheduler({
      directory: dir,
      fetchBars: async (sym, s, e, o) => { times.push(clock); assert.ok(clock >= busyUntil, 'no read during the scan'); assert.ok(o.limit <= 1000); return barsFor(sym, s, e); },
      now: () => clock,
      sleep: async ms => { clock += ms; },
      isBusy: () => clock < busyUntil,
      options: {requestGapMs: 1100, maxRequests: 5, maxBarsPerRequest: 300},
    });
    const rep = await sched.runNow({notify: false});
    // Four coins (GRASS in the real-account package; the EU floor 80 alternative leaves it out), one window each of 2 reads
    // of 300 bars: the two newest windows fit in 5 reads, the two oldest do not.
    assert.equal(rep.fetch.windows, 4);
    assert.equal(rep.fetch.requests, 4);
    assert.equal(rep.fetch.truncated, 2, 'windows past the cap are left out and reported');
    for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 1100, `gap ${times[i] - times[i - 1]}`);
    assert.ok(rep.warnings.some(w => w.includes('조회 한도')));
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('v1 call shape still works: simulateLadderReplay(sig with plan, bars, {tpNetPct, partialPct, trailPct, euMult, delay34})', () => {
  const tSig = Date.parse('2026-12-02T15:00:00Z');
  const flRes = simulateLadderReplay(
    {at: tSig, symbol: 'BADUSDT', direction: 'SHORT', plan: {entry: 100, leverage: 10, spacingPct: 3.0}},
    [
      {t: tSig, o: 101.0, h: 103.2, l: 101.0, c: 103.0},
      {t: tSig + B, o: 103.0, h: 118, l: 103.0, c: 117},
    ],
    {tpNetPct: 0.8, partialPct: 30, trailPct: 0.5, euMult: 1.0, delay34: true},
  );
  assert.ok(['FINAL_LINE', 'EMERGENCY_ROE_STOP'].includes(flRes.reason));
  assert.ok(flRes.net < 0);
  const s = summarizeReplay([flRes]);
  assert.equal(s.trades, 1);
  assert.equal(s.finalLines + s.emergencyStops, 1);
  assert.ok(s.finalLineLossUSD < 0);
  assert.equal(kstParts(tSig).day, '2026-12-03');
});

test('replay follows #487: B-grade SHORT blocked when the config blocks it, B-grade LONG kept',()=>{
 const src=fs.readFileSync(new URL('../daily_backtest.mjs',import.meta.url),'utf8');
 assert.match(src,/cfg\.blockBShort&&direction==='SHORT'&&score<\(Number\(cfg\.scoreTiers\?\.\['B\+'\]\)\|\|75\)\)return \{ok:false,reason:'B_GRADE_SHORT_BLOCKED'\}/);
 assert.equal(defaultReplayPackages().testnet.blockBShort,true);
});

// ---- Short-risk alternatives (v4, 2026-12-08): replay comparison only, the executor and the packages unchanged -------------
/** A walk through all three add levels (3 % spacing) against the trade, then a bar through the final line. */
function deepWalk(direction, t0) {
  const d = direction === 'SHORT' ? -1 : 1, out = [];
  let px = 100;
  for (let i = 0; i < 30; i++) {
    const o = px;
    px = d > 0 ? Math.max(91.0, px - 0.35) : Math.min(109.5, px + 0.35);
    out.push(d > 0 ? {t: t0 + i * B, o, h: o + 0.05, l: px - 0.02, c: px} : {t: t0 + i * B, o, h: px + 0.02, l: o - 0.05, c: px});
  }
  out.push(d > 0 ? {t: t0 + 30 * B, o: px, h: px + 0.1, l: 80, c: 81} : {t: t0 + 30 * B, o: px, h: 125, l: px - 0.1, c: 124});
  return out;
}
const AT = Date.parse('2026-12-07T01:00:30Z'), T0 = Math.floor(AT / B) * B; // no funding time inside the walk
const ladderSig = (direction, extra = {}) => ({symbol: 'AAAUSDT', direction, at: AT, entry: 100, leverage: 10, spacingPct: 3, spacingSource: 'TEST', ...extra});
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-3, `${msg}: ${a} vs ${b}`);

test('alternative shortLastStep4: the SHORT 4th step is 4 units of the package unit (2·2·4·4), LONG keeps 6; spacing and final line as the package', () => {
  const live = v5Packages().live;
  assert.deepEqual(live.steps, [2, 2, 4, 6], 'real-account steps today');
  assert.deepEqual(shortLastStepUnits(live.steps, 4), [2, 2, 4, 4]);
  assert.deepEqual(shortLastStepUnits([2, 2, 4], 4), [2, 2, 4], 'a last step of 4 or less stays');
  assert.deepEqual(live.steps, [2, 2, 4, 6], 'the package steps are not changed');
  const alt = {...live, stepsBySide: {SHORT: shortLastStepUnits(live.steps, 4)}};
  const unit = 100 / 14; // A grade, outside the EU session: $100 for the whole 2·2·4·6 ladder
  for (const direction of ['LONG', 'SHORT']) {
    const sig = ladderSig(direction, {sizeMult: 1, score: 82, grade: 'A'});
    const bars = deepWalk(direction, T0);
    const base = simulateLadderReplay(sig, bars, live), r = simulateLadderReplay(sig, bars, alt);
    for (const x of [base, r]) {
      assert.equal(x.filled, 4, `${direction} all four steps filled`);
      assert.equal(x.stepsPlanned, 4);
      assert.equal(x.reason, 'FINAL_LINE', 'the line after the last step');
      assert.equal(x.fundingUSD, 0);
      // The final line is finalLineRoePct (75 %) of ROE on the average whatever the steps: gross loss = 0.75 x margin.
      near(x.net + x.feeUSD + x.fundingUSD, -0.75 * x.marginUSD, `${direction} final line at -75 % ROE`);
    }
    assert.equal(r.budgetUSD, base.budgetUSD, 'same budget: the unit stays budget / 14');
    assert.equal(r.spacingPct, base.spacingPct);
    assert.deepEqual(r.fillTimes, base.fillTimes, 'same add levels and times');
    near(base.marginUSD, 14 * unit, `${direction} package: 2+2+4+6 units`);
    if (direction === 'LONG') assert.deepEqual(r, base, 'LONG: unchanged (6 units)');
    else {
      near(r.marginUSD, 12 * unit, 'SHORT: 2+2+4+4 units');
      near(r.marginUSD - 8 * unit, 4 * unit, 'SHORT 4th step = 4 units');
      near(base.marginUSD - 8 * unit, 6 * unit, 'package SHORT 4th step = 6 units');
      assert.ok(r.net > base.net, 'a smaller last step loses less at the line');
    }
  }
  // The ladder replay of the alternative with a spacing read from the bars: the same spacing as the package.
  const sig = ladderSig('SHORT', {sizeMult: 1, score: 82, spacingPct: undefined, spacingSource: undefined});
  const bars = [...flat(T0 - 20 * H, 240, 100), ...deepWalk('SHORT', T0)];
  assert.equal(simulateLadderReplay(sig, bars, alt).spacingPct, simulateLadderReplay(sig, bars, live).spacingPct);
});

test('alternative shortHighTier1x: SHORT A+ / S at 1.0x, LONG S keeps 1.4x, every other grade and the packages unchanged', () => {
  const pk = v5Packages(), live = pk.live;
  assert.deepEqual(live.scoreTierMults, {B: 0.5, 'B+': 0.75, A: 1, 'A+': 1.25, S: 1.4}, 'real-account grade weights today');
  const alt = {...live, tierMultsBySide: SHORT_HIGH_TIER_1X};
  const scores = {B: 72, 'B+': 77, A: 82, 'A+': 87, S: 92};
  for (const cfg of [live, pk.testnet]) {
    const altCfg = {...cfg, tierMultsBySide: SHORT_HIGH_TIER_1X};
    for (const [grade, score] of Object.entries(scores)) for (const session of ['ASIA', 'EUROPE', 'US']) {
      const eu = session === 'EUROPE' ? cfg.sessionEuMult : 1;
      // Without the alternative setting: grade weight x EU weight on both sides, as before (and as the executor).
      for (const direction of ['LONG', 'SHORT', null]) {
        const s = replaySizing(score, session, cfg, direction);
        assert.deepEqual(s, replaySizing(score, session, cfg), 'the side does not matter without tierMultsBySide');
        assert.equal(s.grade, grade);
        assert.equal(s.tierMult, cfg.scoreTierMults[grade]);
        assert.equal(s.sizeMult, +(cfg.scoreTierMults[grade] * eu).toFixed(4));
      }
      const L = replaySizing(score, session, altCfg, 'LONG'), S = replaySizing(score, session, altCfg, 'SHORT');
      assert.deepEqual(L, replaySizing(score, session, cfg, 'LONG'), `LONG ${grade} unchanged`);
      const want = grade === 'A+' || grade === 'S' ? 1 : cfg.scoreTierMults[grade];
      assert.equal(S.tierMult, want, `SHORT ${grade}`);
      assert.equal(S.sizeMult, +(want * eu).toFixed(4), `SHORT ${grade} ${session}: the EU weight still applies`);
    }
  }
  assert.equal(replaySizing(92, 'ASIA', alt, 'LONG').tierMult, 1.4, 'LONG S 1.4x');
  assert.equal(replaySizing(92, 'ASIA', alt, 'SHORT').tierMult, 1, 'SHORT S 1.0x');
  assert.equal(replaySizing(87, 'ASIA', alt, 'SHORT').tierMult, 1, 'SHORT A+ 1.0x');
  // Scoring off: no grade weight, nothing to replace.
  assert.equal(replaySizing(92, 'ASIA', {...alt, scoreTierSizing: false}, 'SHORT').sizeMult, 1);
  // Replay budget with the size worked out again (the scheduler drops the package's sizeMult for this alternative): the
  // ladder is capped at 1 / capShare (1.25 on the real account), so LONG S 1.4x replays as $125, as the executor's planLadder.
  const bars = flat(T0, 3, 100);
  const budget = (direction, score, cfg) => simulateLadderReplay(ladderSig(direction, {score}), bars, cfg).budgetUSD;
  assert.equal(budget('SHORT', 92, alt), 100);
  assert.equal(budget('SHORT', 87, alt), 100);
  assert.equal(budget('SHORT', 82, alt), 100);
  assert.equal(budget('SHORT', 77, alt), 75);
  assert.equal(budget('LONG', 92, alt), 125);
  assert.equal(budget('LONG', 87, alt), 125);
  assert.equal(budget('SHORT', 92, live), 125, 'package: SHORT S at the cap');
  assert.equal(budget('SHORT', 87, live), 125, 'package: SHORT A+ 1.25x');
});

test('alternative shortRiskCombo: 2·2·4·4 and SHORT A+ / S 1.0x together; LONG unchanged', () => {
  const live = v5Packages().live;
  const combo = {...live, stepsBySide: {SHORT: shortLastStepUnits(live.steps, 4)}, tierMultsBySide: SHORT_HIGH_TIER_1X};
  const S = ladderSig('SHORT', {score: 92}), L = ladderSig('LONG', {score: 92}), A = ladderSig('SHORT', {score: 82});
  const sBars = deepWalk('SHORT', T0), lBars = deepWalk('LONG', T0);
  const s0 = simulateLadderReplay(S, sBars, live), s1 = simulateLadderReplay(S, sBars, combo);
  assert.equal(s0.budgetUSD, 125);
  near(s0.marginUSD, 125, 'package SHORT S: 14 units of 125 / 14');
  assert.equal(s1.budgetUSD, 100, 'S at 1.0x');
  near(s1.marginUSD, 12 * 100 / 14, 'and the 4th step at 4 units');
  near(s1.marginUSD - 8 * 100 / 14, 4 * 100 / 14, '4th step 4 units of 100 / 14');
  assert.ok(s1.net > s0.net);
  // Each part alone sits in between.
  const onlySteps = simulateLadderReplay(S, sBars, {...live, stepsBySide: combo.stepsBySide});
  const onlyTier = simulateLadderReplay(S, sBars, {...live, tierMultsBySide: SHORT_HIGH_TIER_1X});
  near(onlySteps.marginUSD, 12 * 125 / 14, 'steps only');
  near(onlyTier.marginUSD, 100, 'grade only');
  assert.deepEqual(simulateLadderReplay(L, lBars, combo), simulateLadderReplay(L, lBars, live), 'LONG S unchanged (1.4x capped at 1.25, 6 units)');
  const a0 = simulateLadderReplay(A, sBars, live), a1 = simulateLadderReplay(A, sBars, combo);
  assert.equal(a1.budgetUSD, a0.budgetUSD, 'SHORT A: only the steps change');
  near(a1.marginUSD, 12 * 100 / 14, 'SHORT A 2·2·4·4');
});

test('v4 report: the package results and the existing alternatives are those of v3 (seeded multi-step replay), the new three are reported like them', async () => {
  const inp = syntheticReplayInput(20261208);
  let clock = inp.now;
  const sent = [];
  const sched = new DailyBacktestScheduler({directory: null, getConfigs: v5Configs, fetchBars: inp.fetchBars, sendText: async t => sent.push(t), now: () => clock, sleep: async ms => { clock += ms; }});
  const rep = await sched.runNow({notify: true, signals: inp.signals});
  // Values made by the v3 code (main 9abe65d) on the same input: deep ladders and final lines included.
  assert.deepEqual([rep.current.trades, rep.current.netUSD, rep.current.finalLines + rep.current.emergencyStops], [47, -999.51, 13]);
  assert.deepEqual([rep.windowAll.trades, rep.windowAll.netUSD], [108, -2332.41]);
  assert.deepEqual([rep.independent.current.trades, rep.independent.current.netUSD], [52, -1049.02]);
  assert.deepEqual([rep.packages.testnet.current.trades, rep.packages.testnet.current.netUSD], [49, -939.82]);
  assert.deepEqual(Object.fromEntries(Object.entries(rep.breakdownAll.bySteps).map(([k, v]) => [k, v.trades])), {1: 65, 2: 7, 3: 3, 4: 33});
  assert.deepEqual(Object.fromEntries(Object.entries(rep.breakdownAll.byGrade).map(([k, v]) => [k, v.trades])), {S: 21, 'A+': 22, A: 30, 'B+': 24, B: 11});
  const v3 = {
    conservative: [47, -901.16, -2013.89, -951.65], extended: [47, -979.99, -2394.6, -1027.02], euHalf: [47, -928.71, -2099.07, -978.22],
    shortSteps3: [47, -736.92, -1734.22, -786.43], shortNo4hUp: [44, -770.55, -1918.36, -820.06], shortHalf: [47, -735.59, -1716.44, -787.07],
    longOnly: [27, -567.27, -1256.36, -621.26], euShortFloor80: [47, -999.51, -2278.46, -1049.02], shortNoDoubleDown: [43, -927.05, -1906.21, -976.56],
    shortMinMove35: [27, -567.27, -1256.36, -621.26],
  };
  const got = Object.fromEntries(rep.alternatives.map(a => [a.key, [a.trades, a.netUSD, a.all.netUSD, a.independent14d.netUSD]]));
  for (const [k, v] of Object.entries(v3)) assert.deepEqual(got[k], v, k);
  // v5 appends the four risk-reduction alternatives after the v4 three, plus two separated short-move audit alternatives.
  assert.deepEqual(rep.alternatives.map(a => a.key).slice(-13), ['shortLastStep4', 'shortHighTier1x', 'shortRiskCombo', 'finalLine60', 'finalLine50', 'size07', 'size07FinalLine60', 'shortMinMove35Confirmed', 'shortMissingMoveOnly', 'trailAtr025', 'trailAtr04', 'firstStep15', 'firstStep2']);
  const ref = rep.alternatives.find(a => a.key === 'shortSteps3');
  for (const key of ['shortLastStep4', 'shortHighTier1x', 'shortRiskCombo']) {
    const a = rep.alternatives.find(x => x.key === key);
    assert.deepEqual(Object.keys(a).sort(), Object.keys(ref).sort(), `${key}: 14 d, all, independent like the others`);
    for (const part of [a.all, a.independent14d, a.independentAll]) assert.deepEqual(Object.keys(part).sort(), Object.keys(ref.all).sort());
    assert.ok(a.trades > 0 && Number.isFinite(a.netUSD) && Number.isFinite(a.all.netUSD) && Number.isFinite(a.independentAll.netUSD));
    assert.notEqual(a.all.netUSD, rep.windowAll.netUSD, `${key} differs from the package on deep shorts / high grades`);
  }
  assert.equal(got.shortLastStep4[0] + got.shortHighTier1x[0] + got.shortRiskCombo[0], 3 * 47);
  // Telegram and the #live screen list them as the others (v7: the exposure comparison follows as a second message, v9: the
  // A/B/C loss days a third).
  assert.equal(sent.length, 3);
  for (const label of ['숏 4단계 4단위 (2·2·4·4)', '숏 S·A+ 1.0배', '숏 4단계 4단위 + S·A+ 1.0배 (함께)']) {
    assert.ok(sent[0].includes(`  - ${label}: `), label);
    assert.ok(dailyBacktestHTML(dailyBacktestView(sched.status())).includes(label), label);
  }
  assert.doesNotMatch(sent[0], /undefined|NaN/);
});

test('v6..v11: a v10 (v9, v8, v7, v6, v5, v4) report is replaced once, 3 minutes after a start (catch-up), with the package SHORT 0.5x and the 숏 1.0배 (이전) alternative', async () => {
  for (const stored of [10, 9, 8, 7, 6, 5, 4]) {
  const dir = tmp();
  try {
    writeDayFixture(dir);
    // The server's report today: older version, run at 03:30 KST with signals (the scheduled run of the day is done).
    fs.writeFileSync(path.join(dir, DAILY_BACKTEST_FILE), JSON.stringify({lastRunDayKst: '2026-12-08', lastReport: {ok: true, version: stored, dayKst: '2026-12-08', signalsLoaded: 6, replayed: 4, alternatives: []}}));
    let clock = Date.parse('2026-12-08T01:00:00Z');
    const sched = new DailyBacktestScheduler({directory: dir, fetchBars: async (sym, s, e) => barsFor(sym, s, e), now: () => clock, sleep: async ms => { clock += ms; }});
    assert.equal(DAILY_BACKTEST_VERSION, 11);
    assert.equal(sched.opts.catchUpDelayMs, 180_000);
    assert.equal(sched.shouldRunNow(), false, 'not the scheduled run');
    assert.equal(sched.needsCatchUp(), true);
    const rep = await sched.catchUp();
    assert.equal(sched.status().catchUp.reason, 'VERSION');
    assert.equal(rep.version, 11);
    assert.equal(rep.abc?.ok, true, 'the v10 A/B/C/V8 loss-day comparison is in the catch-up report');
    assert.deepEqual(rep.liveConfig.sideMult, {SHORT: 0.5}, 'the real-account package with the executor SHORT cut');
    assert.deepEqual(rep.packages.testnet.config.sideMult, {SHORT: 1}, 'the testnet package without it');
    assert.ok(rep.alternatives.some(a => a.key === 'shortFull' && a.label === '숏 1.0배 (이전)'));
    assert.ok(!rep.alternatives.some(a => a.key === 'shortHalf'), 'no 0.5x of the 0.5x package (0.25x)');
    assert.ok(rep.alternatives.some(a => a.key === 'shortRiskCombo'));
    for (const k of ['finalLine60', 'finalLine50', 'size07', 'size07FinalLine60']) assert.ok(rep.alternatives.some(a => a.key === k), k);
    assert.equal(await sched.catchUp(), null, 'once');
    assert.equal(new DailyBacktestScheduler({directory: dir, fetchBars: async () => [], now: () => clock}).needsCatchUp(), false, 'not again after a restart');
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
  }
});

// ---- Risk-reduction alternatives (v5, 2026-12-08): replay comparison only, the executor and the packages unchanged -------
// After the real-account INITUSDT SHORT (B+ 76) filled all four steps and closed at the final line −75 % ROE (−$149, ~$642).
/** 30 bars through every add level (3 % spacing), then one bar from the walk's end to `to` (no gap), then flat at `to`. */
function stallAt(direction, to, flatBars = 12 * 12) {
  const walk = deepWalk(direction, T0).slice(0, 30), last = walk.at(-1).c;
  const bar = direction === 'SHORT' ? {t: T0 + 30 * B, o: last, h: to, l: last - 0.01, c: to} : {t: T0 + 30 * B, o: last, h: last + 0.01, l: to, c: to};
  return [...walk, bar, ...flat(T0 + 31 * B, flatBars, to)];
}
/** The average of the four 3 % fills (2·2·4·6) of deepWalk: LONG 100, 97, 94.09, 91.2673 (SHORT mirrored). */
const avg4 = direction => { const d = direction === 'SHORT' ? 1 : -1, px = [0, 1, 2, 3].map(i => 100 * (1 + d * 0.03) ** i); return (2 * px[0] + 2 * px[1] + 4 * px[2] + 6 * px[3]) / 14; };
/** The executor's #ladderFinalLine ROE: direction x (mark − average) / average x leverage x 100 (no fees). */
const execRoe = (direction, mark, avg, lev = 10) => (direction === 'SHORT' ? -1 : 1) * (mark - avg) / avg * lev * 100;

test('alternatives finalLine60 / finalLine50: after the 4th step the line is −60 / −50 % ROE on the average and the whole margin (both sides); before it, the spacing and the 8 h / 24 h caps stay the package\'s', () => {
  const live = defaultReplayPackages().live;
  assert.equal(live.finalLineRoePct, 75, 'the package line today');
  const alt = pct => ({...live, fullStepFinalLineRoePct: pct});
  for (const direction of ['LONG', 'SHORT']) {
    const d = direction === 'SHORT' ? -1 : 1, avg = avg4(direction);
    const sig = ladderSig(direction, {sizeMult: 1, score: 82, grade: 'A'});
    // (1) A bar through every line after the 4th fill: closed at that line, at that ROE of the whole margin.
    const crashBars = deepWalk(direction, T0);
    const base = simulateLadderReplay(sig, crashBars, live);
    assert.equal(base.reason, 'FINAL_LINE');
    near(base.net + base.feeUSD + base.fundingUSD, -0.75 * base.marginUSD, `${direction} package −75 %`);
    for (const pct of [60, 50]) {
      const r = simulateLadderReplay(sig, crashBars, alt(pct));
      assert.equal(r.filled, 4, `${direction} −${pct}: all four steps`);
      assert.equal(r.reason, 'FINAL_LINE');
      assert.deepEqual(r.fillTimes, base.fillTimes, 'same adds');
      assert.equal(r.spacingPct, base.spacingPct);
      assert.equal(r.marginUSD, base.marginUSD, 'same size');
      assert.equal(r.fundingUSD, 0);
      // Gross = −pct % of the position margin (Σ step margins = average x quantity / leverage), the executor's definition.
      near(r.net + r.feeUSD, -pct / 100 * r.marginUSD, `${direction} −${pct} % of the whole margin`);
      assert.ok(r.net > base.net, 'an earlier line loses less on the same crash');
    }
    // (2) Stalled between −50 and −75 % (ROE −63 %): −60 and −50 close at their line, the package waits for its 8 h cap.
    const mid = avg * (1 - d * 0.063);
    near(execRoe(direction, mid, avg), -63, 'the stall level');
    const stall = stallAt(direction, mid);
    const p = simulateLadderReplay(sig, stall, live);
    assert.equal(p.filled, 4);
    assert.equal(p.reason, 'MAX_HOLD');
    assert.equal(p.fullStepCapped, true, 'package: 8 h after the last fill');
    for (const pct of [60, 50]) {
      const r = simulateLadderReplay(sig, stall, alt(pct));
      assert.equal(r.reason, 'FINAL_LINE', `${direction} −${pct}`);
      assert.equal(r.exitAt, T0 + 30 * B, 'in the bar that crossed it');
      near(r.net + r.feeUSD, -pct / 100 * r.marginUSD, `${direction} −${pct}`);
    }
    // (3) Stalled at −55 %: −50 closes, −60 and the package keep the same 8 h cap from the last fill (caps unchanged).
    const s55 = stallAt(direction, avg * (1 - d * 0.055));
    const p55 = simulateLadderReplay(sig, s55, live), a55 = simulateLadderReplay(sig, s55, alt(60));
    assert.equal(p55.reason, 'MAX_HOLD');
    assert.deepEqual(a55, p55, `${direction} −60: identical to the package above its line`);
    assert.equal(simulateLadderReplay(sig, s55, alt(50)).reason, 'FINAL_LINE');
  }
  // (4) Before the 4th step the line stays the package's −75 % (EMERGENCY_ROE_STOP): a crash with the 3rd add held back.
  const at = Date.parse('2026-12-07T01:00:30Z'), t0 = Math.floor(at / B) * B;
  const crash = [{t: t0, o: 100, h: 100.1, l: 99.5, c: 99.6}, {t: t0 + B, o: 99.6, h: 99.6, l: 80, c: 80}];
  const s2 = {symbol: 'AAAUSDT', direction: 'LONG', at, entry: 100, leverage: 10, sizeMult: 1, score: 80, grade: 'A', spacingPct: 3, spacingSource: 'TEST'};
  const e75 = simulateLadderReplay(s2, crash, live);
  assert.equal(e75.reason, 'EMERGENCY_ROE_STOP');
  assert.equal(e75.filled, 2);
  for (const pct of [60, 50]) assert.deepEqual(simulateLadderReplay(s2, crash, alt(pct)), e75, `−${pct}: the 2-step emergency line is still −75 %`);
  near(e75.net + e75.feeUSD, -0.75 * e75.marginUSD, 'at −75 % of the 2-step margin');
  // (5) The spacing cap keeps the package line (0.45 x 75 / leverage), not the alternative's: at 20x it binds (3 % > 1.6875 %).
  const live20 = {...live, leverage: 20};
  const s20 = ladderSig('SHORT', {sizeMult: 1, score: 82, leverage: 20, spacingPct: undefined, spacingSource: undefined});
  const bars20 = [...flat(T0 - 20 * H, 240, 100), ...flat(T0, 3, 100)];
  const r20 = simulateLadderReplay(s20, bars20, live20);
  assert.equal(r20.leverage, 20);
  near(r20.spacingPct, 0.45 * 75 / 20, 'package cap at 20x');
  for (const pct of [60, 50]) assert.equal(simulateLadderReplay(s20, bars20, {...live20, fullStepFinalLineRoePct: pct}).spacingPct, r20.spacingPct, `−${pct}: not 0.45 x ${pct} / 20`);
});

test('alternative size07: the ladder budget x 0.7 under the unchanged per-symbol cap — margin, quantity (fees at the same prices) and net 0.7x for B..A+; S, clipped today at 1 / capShare, becomes 0.98 / 1.25; the executor planLadder with capShare 0.8 -> 0.56 sizes the same', () => {
  const live = v5Packages().live, alt = {...live, budgetMult: 0.7};
  assert.equal(live.capShare, 0.8);
  assert.equal(live.maxMarginPct, 40);
  const scores = {B: 72, 'B+': 77, A: 82, 'A+': 87, S: 92};
  const ratioOf = grade => { const m = live.scoreTierMults[grade], cap = 1 / live.capShare; return Math.min(m * 0.7, cap) / Math.min(m, cap); };
  for (const grade of ['B', 'B+', 'A', 'A+']) near(ratioOf(grade), 0.7, `${grade} plain 0.7`);
  near(ratioOf('S'), 0.98 / 1.25, 'S: 1.4 was clipped to 1.25; 1.4 x 0.7 = 0.98 fits');
  for (const direction of ['LONG', 'SHORT']) {
    for (const bars of [deepWalk(direction, T0), stallAt(direction, avg4(direction) * (1 - (direction === 'SHORT' ? -1 : 1) * 0.063))]) {
      for (const [grade, score] of Object.entries(scores)) {
        const sig = ladderSig(direction, {score}); // 10:00 KST (ASIA): the size multiplier is the grade's
        const b = simulateLadderReplay(sig, bars, live), r = simulateLadderReplay(sig, bars, alt), k = ratioOf(grade);
        assert.equal(r.grade ?? grade, b.grade ?? grade);
        assert.equal(r.reason, b.reason, `${direction} ${grade}: same exit`);
        assert.equal(r.exitAt, b.exitAt);
        assert.deepEqual(r.fillTimes, b.fillTimes, 'same adds');
        assert.equal(r.filled, b.filled);
        assert.equal(r.spacingPct, b.spacingPct, 'same spacing');
        assert.equal(r.stepsPlanned, b.stepsPlanned, 'same steps');
        near(r.budgetUSD / b.budgetUSD, k, `${direction} ${grade} budget`);
        near(r.marginUSD / b.marginUSD, k, `${direction} ${grade} margin`);
        near(r.feeUSD / b.feeUSD, k, `${direction} ${grade} quantity (fees at the same prices)`);
        near(r.net / b.net, k, `${direction} ${grade} net`);
      }
    }
  }
  // The executor's sizing (planLadder, scalp_executor #ladderPlan): budget = basis x 40 % x capShare, hard cap basis x 40 %.
  // capShare x 0.7 gives the replay's ratio for every grade: quantity and margin, the same steps.
  const basis = 642;
  for (const [grade, m] of Object.entries(live.scoreTierMults)) {
    const plan = share => planLadder({symbolCapUSD: basis * live.maxMarginPct / 100 * share, maxCapUSD: basis * live.maxMarginPct / 100, leverage: 10, price: 100,
      quantityStep: '0.0001', minQty: 0.0001, minNotional: 2, sizeMult: m, steps: live.steps});
    const p0 = plan(live.capShare), p1 = plan(live.capShare * 0.7);
    assert.equal(p0.ok && p1.ok, true);
    assert.deepEqual(p1.units, p0.units, `${grade} steps`);
    near(p1.totalMarginUSD / p0.totalMarginUSD, ratioOf(grade), `${grade} executor margin`);
    near(p1.qty0 / p0.qty0, ratioOf(grade), `${grade} executor first quantity`);
  }
});

test('risk: the replay capital is $100 / (per-symbol cap x capShare); the drawdown is the cumulative net in exit order from 0; % of the capital', () => {
  const pk = defaultReplayPackages();
  assert.equal(replayCapitalUSD(pk.live), 312.5, 'real account: the A ladder ($100) is 40 % x 0.8 of the available margin');
  assert.equal(replayCapitalUSD(pk.testnet), 1000, 'testnet: 20 % x 0.5');
  assert.equal(replayCapitalUSD({capShare: 0.8}), null);
  assert.equal(replayCapitalUSD(null), null);
  const row = (exitAt, net, extra = {}) => ({at: exitAt - H, exitAt, net, reason: 'TP', ...extra});
  // Exit order (+10, −30, +5, −20, +50; the −20 entered first): peak 10, trough −35.
  const rows = [row(5 * H, -20, {at: 0}), row(H, 10), row(2 * H, -30), row(3 * H, 5), row(9 * H, 50), row(10 * H, -999, {open: true, reason: 'OPEN'})];
  assert.equal(maxDrawdownUSD(rows), -45, 'open rows left out');
  assert.equal(maxDrawdownUSD([row(H, -5), row(2 * H, 3)]), -5, 'a first loss counts from 0');
  assert.equal(maxDrawdownUSD([row(H, 5), row(2 * H, 6)]), 0);
  assert.equal(maxDrawdownUSD([]), 0);
  assert.equal(maxDrawdownUSD([row(H, NaN), row(2 * H, -4)]), -4, 'a NaN net is skipped');
  const s = summarizeReplay(rows, {capitalUSD: 312.5});
  assert.deepEqual([s.maxLossUSD, s.maxLossPctOfCapital, s.maxDrawdownUSD, s.maxDrawdownPctOfCapital, s.capitalUSD], [-30, -9.6, -45, -14.4, 312.5]);
  const n = summarizeReplay(rows);
  assert.equal(n.maxDrawdownUSD, -45);
  assert.ok(!('maxLossPctOfCapital' in n) && !('capitalUSD' in n), 'no capital, no %');
  const e = summarizeReplay([], {capitalUSD: 312.5});
  assert.deepEqual([e.trades, e.maxLossUSD, e.maxDrawdownUSD, e.maxLossPctOfCapital, e.maxDrawdownPctOfCapital], [0, 0, 0, 0, 0]);
});

// Made by the code of main 9386850 (DAILY_BACKTEST_VERSION 4) with the steps of the test below: runNow on
// syntheticReplayInput(seed, opts), the report without its run-time fields (packages.live without the summaries it repeats,
// packages.testnet without its splits), and the sha256 of every base replay row of both packages.
const GOLDEN = JSON.parse(fs.readFileSync(new URL('./fixtures/daily_backtest_v4_golden.json', import.meta.url), 'utf8'));
/** Every value of the v4 output kept in the golden equals the v5 one (keys v5 added are allowed): alternatives matched by
 * key, the v4 warnings first in the same order. */
function assertSuperset(old, cur, at, extra) {
  if (old && typeof old === 'object') {
    if (Array.isArray(old)) {
      assert.ok(Array.isArray(cur), `${at}: array`);
      if (at.endsWith('.alternatives')) {
        for (const a of old) assertSuperset(a, cur.find(x => x.key === a.key), `${at}[${a.key}]`, extra);
        extra.push(...cur.filter(x => !old.some(o => o.key === x.key)).map(x => x.key));
        return;
      }
      if (at.endsWith('.warnings')) { assert.deepEqual(cur.slice(0, old.length), old, at); return; }
      assert.equal(cur.length, old.length, `${at}: length`);
      old.forEach((x, i) => assertSuperset(x, cur[i], `${at}[${i}]`, extra));
      return;
    }
    assert.ok(cur && typeof cur === 'object', `${at}: object`);
    for (const k of Object.keys(old)) assertSuperset(old[k], cur[k], `${at}.${k}`, extra);
    return;
  }
  assert.ok(Object.is(old, cur), `${at}: v4 ${JSON.stringify(old)} vs v5 ${JSON.stringify(cur)}`);
}

test('v5 report: every v4 value (package summaries, splits, testnet, the 13 existing alternatives, warnings) and every base replay row are unchanged on two seeded multi-step replays; the four risk alternatives report 14 d / all / independent with the worst trade and the drawdown', async () => {
  assert.match(GOLDEN.madeBy, /DAILY_BACKTEST_VERSION 4/);
  assert.deepEqual(Object.keys(GOLDEN.cases).sort(), ['20261208', '777']);
  const H16 = 16 * H, H30 = 30 * H;
  for (const [seed, c] of Object.entries(GOLDEN.cases)) {
    const inp = syntheticReplayInput(Number(seed), c.opts);
    let clock = inp.now;
    const sent = [];
    const sched = new DailyBacktestScheduler({directory: null, getConfigs: v5Configs, fetchBars: inp.fetchBars, sendText: async t => sent.push(t), now: () => clock, sleep: async ms => { clock += ms; }});
    const rep = await sched.runNow({notify: true, signals: inp.signals});
    const added = [];
    assertSuperset(c.report, rep, `seed ${seed}`, added);
    assert.deepEqual(added, [...RISK_ALT_KEYS, 'shortMinMove35Confirmed', 'shortMissingMoveOnly', 'trailAtr025', 'trailAtr04', 'firstStep15', 'firstStep2'], 'only the four risk, two short-move audit and four v11 alternatives are new');
    assert.equal(c.report.alternatives.length, 13);
    // Every replay row of both packages (no portfolio rules), byte for byte.
    const pk = v5Packages();
    const recs = inp.signals.map(s => ({kind: 'MOVE_REVERSAL', venue: 'TESTNET', ...s}));
    for (const name of ['live', 'testnet']) {
      const rows = [];
      for (const s of selectReplaySignals(recs, pk[name]).signals) rows.push(simulateLadderReplay(s, await inp.fetchBars(s.symbol, s.at - H16, s.at + H30), pk[name]));
      assert.equal(rows.filter(Boolean).length, c.rowsSha[name].n, `${seed} ${name} rows`);
      assert.equal(crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex'), c.rowsSha[name].sha256, `${seed} ${name} rows unchanged`);
    }

    // The new alternatives: the same keys as the others, every window with the worst trade and the drawdown.
    const cap = rep.riskCapital.usd;
    assert.equal(cap, 312.5);
    assert.deepEqual(rep.riskCapital, {usd: 312.5, maxMarginPct: 40, capShare: 0.8});
    const ref = rep.alternatives.find(a => a.key === 'shortSteps3');
    const A = Object.fromEntries(rep.alternatives.map(a => [a.key, a]));
    assert.equal(A.finalLine60.label, '최종선 −60% ROE');
    assert.equal(A.finalLine50.label, '최종선 −50% ROE');
    assert.equal(A.size07.label, '1건 크기 0.7배');
    assert.equal(A.size07FinalLine60.label, '0.7배 + 최종선 −60%');
    for (const key of RISK_ALT_KEYS) {
      const a = A[key];
      assert.deepEqual(Object.keys(a).sort(), Object.keys(ref).sort(), key);
      for (const [w, part] of [['14d', a], ['all', a.all], ['ind14', a.independent14d], ['indAll', a.independentAll]]) {
        for (const f of ['trades', 'winRatePct', 'profitFactor', 'netUSD', 'finalLines', 'finalLineLossUSD', 'maxLossUSD', 'maxDrawdownUSD', 'maxLossPctOfCapital', 'maxDrawdownPctOfCapital']) assert.ok(Number.isFinite(part[f]), `${key} ${w} ${f}`);
        assert.ok(part.maxLossUSD <= 0 && part.maxDrawdownUSD <= part.maxLossUSD + 1e-9, `${key} ${w}: drawdown at least the worst trade`);
        assert.equal(part.maxLossPctOfCapital, +(part.maxLossUSD / cap * 100).toFixed(2));
        assert.equal(part.maxDrawdownPctOfCapital, +(part.maxDrawdownUSD / cap * 100).toFixed(2));
      }
    }
    // The package's own summaries carry the same risk fields (the 현행 row).
    for (const s of [rep.current, rep.windowAll, rep.independent.current, rep.independent.windowAll]) {
      assert.equal(s.capitalUSD, cap);
      assert.equal(s.maxLossPctOfCapital, +(s.maxLossUSD / cap * 100).toFixed(2));
      assert.equal(s.maxDrawdownPctOfCapital, +(s.maxDrawdownUSD / cap * 100).toFixed(2));
    }
    assert.equal(rep.packages.testnet.current.capitalUSD, 1000, 'testnet package on its own capital');
    // The worst trade shrinks with the earlier line / the smaller size (deep S ladders at the line in these inputs).
    assert.ok(rep.current.maxLossUSD < A.finalLine60.maxLossUSD && A.finalLine60.maxLossUSD < A.finalLine50.maxLossUSD, `${seed} worst trade −75 < −60 < −50`);
    assert.ok(A.size07FinalLine60.maxLossUSD > A.size07.maxLossUSD && A.size07FinalLine60.maxLossUSD > A.finalLine60.maxLossUSD);
    // A full S ladder at the line: package 125 x 75 %, −60: 125 x 60 %, −50: 125 x 50 %, 0.7x: 98 x 75 %, both: 98 x 60 % (+ fees).
    for (const [x, want] of [[rep.windowAll, 125 * 0.75], [A.finalLine60.all, 125 * 0.6], [A.finalLine50.all, 125 * 0.5], [A.size07.all, 98 * 0.75], [A.size07FinalLine60.all, 98 * 0.6]]) {
      assert.ok(-x.maxLossUSD >= want && -x.maxLossUSD < want + 3, `${seed} worst ${x.maxLossUSD} vs ${want}`);
    }
    // 0.7x keeps the package's trades (count-based portfolio rules), the size changes only.
    for (const [a, p] of [[A.size07, rep.current], [A.size07.all, rep.windowAll], [A.size07.independent14d, rep.independent.current], [A.size07.independentAll, rep.independent.windowAll]]) {
      assert.equal(a.trades, p.trades);
      assert.equal(a.winRatePct, p.winRatePct);
      assert.equal(a.finalLines, p.finalLines + (p.emergencyStops ?? 0));
      const k = a.netUSD / p.netUSD;
      assert.ok(k >= 0.7 - 1e-3 && k <= 0.784 + 1e-3, `${seed} 0.7x net ratio ${k} (S 0.784)`);
    }

    // Telegram: listed like the other alternatives, then the risk comparison (v7: the exposure comparison is message 2, v9:
    // the A/B/C loss days message 3).
    assert.equal(sent.length, 3);
    const tg = sent[0];
    for (const key of RISK_ALT_KEYS) assert.ok(tg.includes(`  - ${A[key].label}: ${A[key].trades}건 · 승률 `), key);
    assert.match(tg, /• 위험 비교 \(자본 대비, 자본 \$312\.50 = A급 사다리 \$100 ÷ 종목당 40%×0\.8 · 최종선 대안은 4단계 체결 후 선만 변경\):/);
    const pct = v => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}%`;
    assert.ok(tg.includes(`  - 현행: 최대 1건 ${pct(rep.current.maxLossPctOfCapital)} · MDD ${pct(rep.current.maxDrawdownPctOfCapital)} (14일) / ${pct(rep.windowAll.maxLossPctOfCapital)} · ${pct(rep.windowAll.maxDrawdownPctOfCapital)} (전체)`));
    for (const key of RISK_ALT_KEYS) assert.ok(tg.includes(`  - ${A[key].label}: 최대 1건 ${pct(A[key].maxLossPctOfCapital)} · MDD ${pct(A[key].maxDrawdownPctOfCapital)} (14일) / ${pct(A[key].all.maxLossPctOfCapital)}`), key);
    assert.doesNotMatch(tg, /undefined|NaN|null/);
    assert.ok(tg.length < 4096, `one Telegram message (${tg.length})`);
    // The #live screen: the rows with the worst trade (14 d) and the drawdown (14 d · all) as % of the capital.
    const html = dailyBacktestHTML(dailyBacktestView(sched.status()));
    for (const key of RISK_ALT_KEYS) assert.ok(html.includes(`<tr><td>${A[key].label}</td>`), key);
    assert.match(html, /최대 1건 14일<\/th><th class="num">MDD 14일 · 전체<\/th>/);
    assert.match(html, /자본 \$312\.50 대비 %/);
    assert.ok(html.includes(`${pct(A.finalLine60.maxDrawdownPctOfCapital)} · ${pct(A.finalLine60.all.maxDrawdownPctOfCapital)}`));
    assert.doesNotMatch(html, /undefined|NaN/);
    // The v4 report stored on the server until the catch-up replaces it (no riskCapital, no drawdown, no %): no broken cells.
    const V5_ONLY = new Set(['riskCapital', 'maxDrawdownUSD', 'capitalUSD', 'maxLossPctOfCapital', 'maxDrawdownPctOfCapital', 'maxMarginPct']);
    const asV4 = x => Array.isArray(x) ? x.map(asV4) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([k]) => !V5_ONLY.has(k)).map(([k, v]) => [k, asV4(v)])) : x;
    const v4 = asV4({...sched.status(), version: 4, lastReport: {...sched.status().lastReport, version: 4, alternatives: sched.status().lastReport.alternatives.filter(a => !RISK_ALT_KEYS.includes(a.key))}});
    assert.ok(!JSON.stringify(v4).includes('maxDrawdown'));
    const h4 = dailyBacktestHTML(dailyBacktestView(v4));
    assert.match(h4, /숏 비중 0\.5x/);
    assert.doesNotMatch(h4, /undefined|NaN|자본 \$/);
    assert.doesNotMatch(formatDailyBacktestTelegram(v4.lastReport), /undefined|NaN|위험 비교/);
  }
});

// ---- v6 (2026-12-08 23:45, user "1번(실계좌만 숏 0.5배)으로 진행"): the real-account package reads the executor's SHORT cut ------
const brief = x => ({trades: x.trades, winRatePct: x.winRatePct, profitFactor: x.profitFactor, netUSD: x.netUSD, finalLines: x.finalLines + (x.emergencyStops ?? 0), finalLineLossUSD: x.finalLineLossUSD});
const SUMMARY_KEYS = ['trades', 'wins', 'losses', 'winRatePct', 'finalLines', 'emergencyStops', 'finalLineLossUSD', 'netUSD', 'avgUSD', 'maxLossUSD', 'profitFactor', 'feeUSD', 'fundingUSD', 'avgHoldMin', 'open', 'openNetUSD', 'bySession'];

test('v6: on both golden replays the default package (SHORT 0.5x from the executor) is v5\'s shortHalf, its 숏 1.0배 (이전) alternative is v5\'s package, LONG and the testnet unchanged', async () => {
  for (const [seed, c] of Object.entries(GOLDEN.cases)) {
    const inp = syntheticReplayInput(Number(seed), c.opts);
    let clock = inp.now;
    const sent = [];
    const sched = new DailyBacktestScheduler({directory: null, getConfigs: v6Configs, fetchBars: inp.fetchBars, sendText: async t => sent.push(t), now: () => clock, sleep: async ms => { clock += ms; }});
    const rep = await sched.runNow({notify: true, signals: inp.signals});
    const old = c.report, oldHalf = old.alternatives.find(a => a.key === 'shortHalf');
    assert.deepEqual(rep.liveConfig.sideMult, {SHORT: 0.5}, seed);
    // The package = v5's shortHalf (the same definition: grade x session x 0.5 before the 1 / capShare cap, same signals and rules).
    for (const k of SUMMARY_KEYS) assert.deepEqual(rep.current[k], oldHalf[k], `${seed} 14 d ${k}`);
    assert.deepEqual(brief(rep.windowAll), oldHalf.all, `${seed} all`);
    assert.deepEqual(brief(rep.independent.current), oldHalf.independent14d, `${seed} independent 14 d`);
    assert.deepEqual(brief(rep.independent.windowAll), oldHalf.independentAll, `${seed} independent all`);
    assert.deepEqual(rep.breakdown14d.bySide.SHORT, oldHalf.short14d, `${seed} SHORT 14 d`);
    assert.deepEqual(rep.breakdown14d.bySide.LONG, old.breakdown14d.bySide.LONG, `${seed} LONG unchanged`);
    // The alternative the other way round = v5's package (SHORT 1.0x), not 0.25x.
    const A = Object.fromEntries(rep.alternatives.map(a => [a.key, a]));
    assert.ok(!A.shortHalf, 'no 0.5x of the 0.5x package');
    assert.equal(A.shortFull.label, '숏 1.0배 (이전)');
    for (const k of SUMMARY_KEYS) assert.deepEqual(A.shortFull[k], old.current[k], `${seed} shortFull 14 d ${k}`);
    assert.deepEqual(A.shortFull.all, {...brief(old.windowAll), maxLossUSD: A.shortFull.all.maxLossUSD, maxDrawdownUSD: A.shortFull.all.maxDrawdownUSD, maxLossPctOfCapital: A.shortFull.all.maxLossPctOfCapital, maxDrawdownPctOfCapital: A.shortFull.all.maxDrawdownPctOfCapital}, `${seed} shortFull all`);
    assert.equal(A.shortFull.all.maxLossUSD, old.windowAll.maxLossUSD);
    assert.deepEqual(brief(A.shortFull.independent14d), brief(old.independent.current), `${seed} shortFull independent 14 d`);
    assert.deepEqual(A.shortFull.short14d, old.breakdown14d.bySide.SHORT, `${seed} shortFull SHORT 14 d`);
    // The testnet package (no cut) is v5's, value for value.
    assertSuperset(old.packages.testnet, rep.packages.testnet, `${seed}.packages.testnet`, []);
    assert.deepEqual(rep.packages.testnet.config.sideMult, {SHORT: 1});
    // The worst full S SHORT ladder at the line is now 70 x 75 % (1.4 x 0.5 = 0.7, under the 1.25 cap) instead of 125 x 75 %.
    const sRows = rep.breakdownAll.bySide.SHORT;
    assert.ok(-sRows.maxLossUSD < 0.7 * 100 * 0.75 + 3, `${seed} worst SHORT ${sRows.maxLossUSD}`);
    // Telegram and the screen show the cut on the package line and the 1.0x row.
    assert.match(sent[0], /유럽 1x · 숏 0\.5x · /);
    assert.ok(sent[0].includes(`  - 숏 1.0배 (이전): ${A.shortFull.trades}건 · 승률 `));
    const html = dailyBacktestHTML(dailyBacktestView(sched.status()));
    assert.match(html, /등급·세션 배수 적용 · 숏 0\.5x\)/);
    assert.ok(html.includes('<tr><td>숏 1.0배 (이전)</td>'));
    assert.doesNotMatch(sent[0] + html, /undefined|NaN|숏 0\.25x/);
  }
});

test('v6: the executor (scalpLadderSizeMult + planLadder) and the replay size every ladder in the same order — grade x session x SHORT cut, then the 1 / capShare cap; LONG and the testnet uncut', () => {
  const bars = flat(T0, 3, 100);
  const scores = {B: 72, 'B+': 77, A: 82, 'A+': 87, S: 92};
  const EU_AT = Date.parse('2026-12-07T10:00:00Z'), ASIA_AT = Date.parse('2026-12-07T01:00:00Z');
  const on = {SCALP_LIVE_MODE: 'LIVE', SCALP_LIVE_CONFIRM: SCALP_LIVE_CONFIRM_TOKEN};
  const cases = [
    ...[{}, {SCALP_LIVE_SHORT_SIZE_MULT: '0.3'}, {SCALP_LIVE_SHORT_SIZE_MULT: '0.9'}, {SCALP_LIVE_SHORT_SIZE_MULT: '1'}, {SCALP_LIVE_SESSION_EU_MULT: '0.5'}, {SCALP_LIVE_LADDER_CAP_SHARE: '0.5'}]
      .map(env => ({name: JSON.stringify(env), exec: scalpLiveExecConfig({...on, ...env}), live: true})),
    {name: 'testnet', exec: scalpExecConfig({}), live: false},
  ];
  const budgetOf = {};
  for (const {name, exec, live} of cases) {
    const cfg = ladderReplayConfig(exec), full = 1600 * exec.maxMarginPct / 100, symCap = full * exec.ladderCapShare;
    for (const [grade, score] of Object.entries(scores)) for (const session of ['ASIA', 'EUROPE']) for (const direction of ['LONG', 'SHORT']) {
      // The executor: #enter's tier and session multipliers, then #ladderPlan's planLadder (basis $1,600).
      const tierMult = scalpScoreTierMultiplier(score, exec).mult, euMult = scalpSessionMultiplier(session === 'EUROPE' ? EU_AT : ASIA_AT, exec).mult;
      const m = scalpLadderSizeMult({euMult, tierMult, direction, config: exec, live});
      const plan = planLadder({symbolCapUSD: symCap, maxCapUSD: full, leverage: 10, price: 100, quantityStep: '0.0001', minQty: 0.0001, minNotional: 2, sizeMult: m.sizeMult, steps: exec.ladderSteps});
      assert.equal(plan.ok, true);
      // The replay: $100 = the A ladder outside the EU session.
      const r = simulateLadderReplay(ladderSig(direction, {score, session}), bars, cfg);
      near(plan.totalMarginUSD / symCap, r.budgetUSD / 100, `${name} ${grade} ${session} ${direction}`);
      if (session === 'ASIA') budgetOf[`${name}|${grade}|${direction}`] = r.budgetUSD;
    }
  }
  const d = JSON.stringify({});
  // Default: S SHORT 1.4 x 0.5 = 0.7 (the cut goes before the cap, not 1.25 x 0.5), A+ 0.625, A 0.5, B+ 0.375, B 0.25; LONG as before.
  assert.deepEqual(['S', 'A+', 'A', 'B+', 'B'].map(g => budgetOf[`${d}|${g}|SHORT`]), [70, 62.5, 50, 37.5, 25]);
  assert.deepEqual(['S', 'A+', 'A', 'B+', 'B'].map(g => budgetOf[`${d}|${g}|LONG`]), [125, 125, 100, 75, 50]);
  // 0.9: S SHORT 1.26 is clipped at 1.25 after the cut (the order matters there).
  assert.equal(budgetOf[`${JSON.stringify({SCALP_LIVE_SHORT_SIZE_MULT: '0.9'})}|S|SHORT`], 125);
  assert.equal(budgetOf[`${JSON.stringify({SCALP_LIVE_SHORT_SIZE_MULT: '1'})}|S|SHORT`], 125);
  assert.equal(budgetOf[`testnet|A|SHORT`], 100);
  assert.equal(budgetOf[`testnet|S|SHORT`], 140, 'testnet capShare 0.5: 1.4 fits under 2.0, no cut');
});

test('v6: the SHORT-size alternative replaces the package\'s side multiplier, never multiplies it (no 0.25x)', () => {
  const cut = ladderReplayConfig(scalpLiveExecConfig({})), none = ladderReplayConfig(scalpLiveExecConfig(V5_LIVE_ENV)), c3 = ladderReplayConfig(scalpLiveExecConfig({SCALP_LIVE_SHORT_SIZE_MULT: '0.3'}));
  assert.deepEqual(cut.sideMult, {SHORT: 0.5});
  assert.deepEqual(none.sideMult, {SHORT: 1});
  assert.deepEqual(defaultReplayPackages().live.sideMult, {SHORT: 0.5});
  assert.deepEqual(defaultReplayPackages().testnet.sideMult, {SHORT: 1});
  assert.deepEqual([packageShortMult(cut), packageShortMult(none), packageShortMult(c3), packageShortMult({}), packageShortMult({sideMult: {SHORT: 3}})], [0.5, 1, 0.3, 1, 1]);
  const a = shortSideAlt(cut), b = shortSideAlt(none), c = shortSideAlt(c3);
  assert.deepEqual([a.key, a.label, a.cfg.sideMult], ['shortFull', '숏 1.0배 (이전)', {SHORT: 1}]);
  assert.deepEqual([b.key, b.label, b.cfg.sideMult], ['shortHalf', '숏 비중 0.5x', {SHORT: 0.5}]);
  assert.deepEqual([c.key, c.cfg.sideMult], ['shortFull', {SHORT: 1}]);
  assert.deepEqual(cut.sideMult, {SHORT: 0.5}, 'the package itself is not changed');
  // A grade SHORT (ASIA): package 50, its alternative 100 (never 25); the uncut package 100, its alternative 50.
  const bars = flat(T0, 3, 100), sig = ladderSig('SHORT', {score: 82});
  const budget = cfg => simulateLadderReplay(sig, bars, cfg).budgetUSD;
  assert.deepEqual([budget(cut), budget(a.cfg), budget(none), budget(b.cfg), budget(c3), budget(c.cfg)], [50, 100, 100, 50, 30, 100]);
  // shortFull on the cut package replays every row as the uncut package (v5's), both sides, deep ladders included.
  for (const direction of ['LONG', 'SHORT']) for (const score of [77, 82, 92]) {
    const s = ladderSig(direction, {score}), w = deepWalk(direction, T0);
    assert.deepEqual(simulateLadderReplay(s, w, a.cfg), simulateLadderReplay(s, w, none), `${direction} ${score}`);
    if (direction === 'LONG') assert.deepEqual(simulateLadderReplay(s, w, cut), simulateLadderReplay(s, w, none), 'LONG: the cut does nothing');
  }
});

test('v11 alternatives: the runner trail follows ATR(1H) % within its band (fixed trail without ATR), and the first entry 1.5x keeps the unit', async () => {
  const {firstStepUnits} = await import('../daily_backtest.mjs');
  const live = defaultReplayPackages().live;
  const at = Date.parse('2026-12-07T01:00:30Z');
  const t0 = Math.floor(at / B) * B;
  const sig = {symbol: 'AAAUSDT', direction: 'LONG', at, entry: 100, leverage: 10, sizeMult: 1, score: 80, grade: 'A', spacingPct: 3, spacingSource: 'TEST'};
  // 20 h before the entry: every hour swings 99 -> 101 (ATR(1H) about 2 %), then flat at 100 up to the entry.
  const hist = [];
  for (let i = 20 * 12; i > 0; i--) { const t = t0 - i * B, k = (i % 12); const o = k < 6 ? 99 + k / 3 : 101 - (k - 6) / 3; hist.push({t, o, h: o + 1 / 3, l: o - 0.01, c: o + 1 / 3}); }
  hist.forEach(b => { b.h = Math.min(101, b.h); b.c = Math.min(101, b.c); });
  // After the entry: up 3 % in small steps (TP and a runner), then back down to 99.
  const after = [];
  let px = 100;
  for (let i = 0; i < 40; i++) { const o = px; px = +(i < 20 ? px + 0.15 : px - 0.2).toFixed(4); after.push({t: t0 + i * B, o, h: Math.max(o, px) + 0.01, l: Math.min(o, px) - 0.01, c: px}); }
  const bars = [...hist, ...after, ...flat(t0 + 40 * B, 12 * 4, px)];
  const base = simulateLadderReplay(sig, bars, live);
  assert.equal(base.partial, true, 'the package takes the partial TP and runs the rest');
  assert.equal('trailPct' in base, false, 'the package rows are as before');
  const a04 = simulateLadderReplay(sig, bars, {...live, trailAtrMult: 0.4, trailAtrMinPct: 0.3, trailAtrMaxPct: 1.5});
  assert.equal(a04.trailSource, 'ATR');
  assert.ok(a04.trailPct > 0.5 && a04.trailPct <= 1.5, `0.4 x ATR within the band (${a04.trailPct})`);
  assert.ok(a04.net !== base.net, 'a wider trail closes the runner elsewhere');
  const hi = simulateLadderReplay(sig, bars, {...live, trailAtrMult: 5, trailAtrMinPct: 0.3, trailAtrMaxPct: 1.5});
  assert.equal(hi.trailPct, 1.5, 'capped at the band top');
  const lo = simulateLadderReplay(sig, bars, {...live, trailAtrMult: 0.01, trailAtrMinPct: 0.3, trailAtrMaxPct: 1.5});
  assert.equal(lo.trailPct, 0.3, 'floored at the band bottom');
  // No history before the entry: no ATR, the package trail.
  const noAtr = simulateLadderReplay(sig, [...after, ...flat(t0 + 40 * B, 12 * 4, px)], {...live, trailAtrMult: 0.4});
  assert.deepEqual([noAtr.trailSource, noAtr.trailPct], ['FIXED', live.trailPct]);
  // First entry 1.5x on the package's unit (budget / all units of base.steps).
  assert.deepEqual(firstStepUnits([1, 2, 3, 6], 1.5), [1.5, 2, 3, 6]);
  assert.deepEqual(firstStepUnits([2, 2, 4, 6], 2), [4, 2, 4, 6]);
  const st = firstStepUnits(live.steps, 1.5);
  const f15 = simulateLadderReplay(sig, bars, {...live, stepsBySide: {LONG: st, SHORT: st}});
  assert.equal(f15.filled, 1);
  assert.ok(Math.abs(f15.marginUSD / base.marginUSD - 1.5) < 1e-3, `first margin 1.5x (${f15.marginUSD} vs ${base.marginUSD})`);
  assert.equal(f15.budgetUSD, base.budgetUSD);
});
