import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DailyBacktestScheduler,
  DAILY_BACKTEST_VERSION,
  DAILY_BACKTEST_FILE,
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
} from '../daily_backtest.mjs';
import {scalpExecConfig, scalpLiveExecConfig, SCALP_LIVE_LADDER_STEPS, SCALP_LIVE_SCORE_TIER_MULTS} from '../scalp_executor.mjs';
import {TRADER_LADDER} from '../scalp_ladder.mjs';
import {SCALP_SCORE_TIER_MULTS} from '../scalp_reversal.mjs';
import {signalsPath} from '../scalp_journal.mjs';
import {dailyBacktestHTML} from '../public/live_control.js';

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
    assert.equal(c.maxHoldMin, TRADER_LADDER.maxHoldMin);
    assert.equal(c.fullStepMaxHoldMin, TRADER_LADDER.fullStepMaxHoldMin, '#479: 8 h once every step is filled');
    assert.equal(c.spacingMinPct, 3.0);
    assert.equal(c.spacingAtrMult, TRADER_LADDER.spacingAtrMult);
    assert.equal(c.partialTrail, true);
    assert.equal(c.partialPct, 30);
    assert.equal(c.trailPct, 0.5);
    assert.equal(c.runnerMaxHoldMin, 120);
    assert.equal(c.finalLineRoePct, 75);
    assert.equal(c.euShortMinScore, 0, 'EU short floor off by default (2026-12-08; #479 had 80)');
    assert.equal(c.euBlockCounterTrend, true, 'the EU counter-trend block stays');
    assert.equal(c.delayAdverse, true);
    assert.equal(c.minScore, 70);
  }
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
    for (const k of ['conservative', 'extended', 'euHalf', 'shortSteps3', 'shortNo4hUp', 'shortHalf', 'euShortFloor80', 'shortNoDoubleDown', 'shortMinMove35']) assert.ok(keys.includes(k), k);
    assert.ok(!keys.includes('euShortFloorOff'), 'no alternative equal to the package itself');
    const floor80 = rep.alternatives.find(a => a.key === 'euShortFloor80');
    assert.equal(floor80.trades, 3, 'the #479 floor would leave GRASS out');
    assert.match(floor80.label, /유럽 숏 80점 하한/);
    assert.ok(rep.unsimulated.length >= 5);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /일일 자동 백테스트/);
    assert.match(sent[0], /2026-12-08/);
    assert.match(formatDailyBacktestTelegram(rep), /대안 비교/);
    assert.match(formatDailyBacktestTelegram(rep), /숏 2·2·4까지만/);
    assert.match(sent[0], /보유 24h\(4단계 체결 후 8h\)/);
    assert.match(sent[0], /유럽숏 하한 없음/);
    assert.doesNotMatch(sent[0], /유럽숏 0점/);
    // The #live scalp details show it (testnet page; /api/live/overview dailyBacktest = status()).
    const view = dailyBacktestView(sched.status());
    assert.ok(JSON.stringify(view).length < JSON.stringify(sched.status()).length, 'the screen gets a trimmed view');
    const html = dailyBacktestHTML(view);
    assert.match(html, /일일 자동 백테스트 \(최신 설정 재생\)/);
    assert.match(html, /실계좌 설정 14일/);
    assert.match(html, /테스트넷 설정/);
    assert.match(html, /숏/);
    assert.match(html, /4H 상승 중 숏 금지/);
    assert.match(html, /재생하지 못하는 실행기 동작/);
    assert.match(html, /보유 24시간\(4단계 체결 후 8시간\)/);
    assert.match(html, /유럽 숏 점수 하한 없음/);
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
    assert.equal(sent.length, 1, 'digest on the existing channel');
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
