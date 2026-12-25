// Parts 3 to 8 of the multi-year factor study (long_study.mjs). Apart from tests/long_study.test.mjs since 2026-12-25: together they came near
// the 115 s a test file may take in CI on Windows (58 to 113 s) and twice went past it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {spawnSync} from 'node:child_process';
import {
  pacedGet, mapLimit, readRows, StudyBars, candidateSymbols, monthlyUniverse, halfYearChunks, periodChunks, chunkSegments, stageOneSpecs,
  DETECT_VARIANTS, FILTERS, detectOf, dailySeries, curveDayStats, mergeSeries, seriesMetrics, exposureMetrics, judgeChange,
  buildCombos, rankCorr, dayIndex, dayOfIndex, runLongStudy, LongStudyJob, LONG_STUDY_VERSION, LONG_STUDY_DEFAULTS, LONG_STUDY_PAUSE_FILE, LONG_STUDY_FILE, LONG_STUDY_PART1_FILE, LONG_STUDY_GRID_FILE, LONG_STUDY_DIR, PAUSE_EXIT_CODE,
  bestPlusSpecs, BEST_PLUS_SPECS, LONG_STUDY_PART3, LONG_STUDY_P3_FILE,
  holdSweepSpecs, HOLD_SWEEP_SPECS, LONG_STUDY_PART4, LONG_STUDY_P4_FILE,
  part5Specs, PART5_SPECS, LONG_STUDY_PART5, LONG_STUDY_P5_FILE, applyEntryCap, PART5_FILTERS,
  part6Specs, PART6_RULES, PART6_RUNS, PART6_MARGIN_LIVE, LONG_STUDY_PART6, LONG_STUDY_P6_FILE,
  part7Specs, PART7_VARIANTS, LONG_STUDY_PART7, LONG_STUDY_P7_FILE, minuteBars,
  part8Specs, PART8_VARIANTS, LONG_STUDY_PART8, LONG_STUDY_P8_FILE,
} from '../long_study.mjs';
import {COMBO_GRID} from '../slot_grid.mjs';
import {CompactBars, barColumns} from '../long_backtest.mjs';
import {ladderReplayConfig, replaySpacing, atr1hFromBars} from '../daily_backtest.mjs';
import {STUDY_DIMS, baselineParams} from '../strategy_study.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {SCALP_LIVE_CONFIRM_TOKEN} from '../scalp_executor.mjs';
import {synthetic5m} from './fixtures/long_backtest_synthetic.mjs';
import {fakeStudyBinance} from './fixtures/long_study_synthetic.mjs';

const M = 60_000, H = 3_600_000, D = 86_400_000, B = 5 * M, KST = 9 * H;
const kstMid = day => Date.parse(`${day}T00:00:00Z`) - KST;
const gateCfg = () => scalpGateExecConfig({SCALP_GATE_MODE: 'LIVE', SCALP_GATE_CONFIRM: SCALP_LIVE_CONFIRM_TOKEN});
const payloadOf = (options = {}) => {
  const c = gateCfg();
  return {replay: ladderReplayConfig(c, {name: 'gate'}), detect: {settings: c.settings, zoneSignals: c.zoneSignals, zoneMinMovePct: c.zoneMinMovePct}, currentDayStopPct: 10, options};
};

test('part 3 (user 2026-12-16 "돌려"): the best combination with RSI 35 and with all four detection changes', async () => {
  // Several detection changes at once, left to right; one unknown name refuses the whole.
  const d0 = payloadOf().detect, d = detectOf(d0, 'rsi35+retraced05+wick025+moveAtr2');
  assert.equal(d.settings.rsiExtreme, 35); assert.equal(d.settings.maxRetracedBeforeEntry, 0.5);
  assert.equal(d.settings.wickShare, 0.25); assert.equal(d.settings.minMoveAtr, 2);
  assert.equal(d.settings.minMovePct, d0.settings.minMovePct, 'the rest as live');
  assert.deepEqual(detectOf(d0, 'rsi35'), {...d0, settings: {...d0.settings, rsiExtreme: 35}});
  assert.throws(() => detectOf(d0, 'rsi35+nope'), /UNKNOWN_DETECT_nope/);
  const base = payloadOf().replay, specs = bestPlusSpecs(base), best = COMBO_GRID.find(c => c.id === 'c:all3+hold360');
  assert.deepEqual(specs.map(s => s.id), ['base', 'c:best', 'b:rsi35', 'b:all4']);
  for (const s of specs.slice(1)) for (const [k, v] of Object.entries(best.change)) assert.equal(s.params[k], v, `${s.id} ${k}`);
  assert.equal(specs[0].detect, 'base'); assert.equal(specs[1].detect, 'base');
  assert.deepEqual(specs.slice(2).map(s => s.detect), BEST_PLUS_SPECS.map(x => x.detect));
  // Run after part 2 on the same quarters, saved per quarter, shown while it runs, kept in the final report.
  const from = Date.parse('2026-03-01T00:00:00Z'), now = Date.parse('2026-08-10T03:00:00Z');
  const {get} = fakeStudyBinance({symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'], from: from - 40 * D, to: now});
  const payload = payloadOf({chunkMonths: 6, startDay: '2026-05-01', holdoutFrom: '2026-07-01', universeSize: 2, randomSamples: 2, gapMs: 0, part6: false});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ls3-'));
  const progress = [];
  const r = await runLongStudy({get, payload, workDir: dir, now, onProgress: p => progress.push(p)});
  const i2 = progress.findIndex(p => p.phase === 'PART2_DONE'), i3 = progress.findIndex(p => p.part === 3);
  assert.ok(i2 > 0 && i3 > i2, 'part 3 after part 2');
  assert.equal(r.ok, true); assert.equal(r.part, 2, 'part 2 numbers stay where they were');
  const bp = r.bestPlus;
  assert.equal(bp.ok, true); assert.equal(bp.v, LONG_STUDY_PART3); assert.deepEqual(bp.quartersDone, ['2026H1', '2026H2']);
  assert.deepEqual(bp.settings.map(s => s.id), ['b:rsi35', 'b:all4']);
  assert.ok(bp.settings.every(s => s.all && Number.isFinite(s.all.trades) && 'verdict' in s && 'verdictVsOld' in s));
  assert.equal(bp.best.id, 'c:best'); assert.ok(Number.isFinite(bp.best.all.trades));
  assert.deepEqual(bp.old.all, r.detectPart.base.all, 'the old live rules give the same numbers as in part 2');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, LONG_STUDY_P3_FILE), 'utf8')), bp);
  assert.ok(fs.existsSync(path.join(dir, 'chunk-2026H1-p3.json')) && fs.existsSync(path.join(dir, 'chunk-2026H2-p3.json')));
  // Started again: every part from its saved quarters, no read, same part 3.
  const before = get.paths.length;
  const again = await runLongStudy({get, payload, workDir: dir, now: now + H});
  assert.equal(get.paths.length, before, 'nothing read again');
  assert.deepEqual({...again.bestPlus, at: 0}, {...bp, at: 0});
  // Off: no part 3.
  const off = await runLongStudy({get, payload: payloadOf({...payload.options, bestPlus: false}), workDir: dir, now: now + 2 * H});
  assert.equal(off.bestPlus, undefined);
});

test('LongStudyJob runs a study done at part 2 once more for part 3, then stays done', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp3-'));
  const spawned = [];
  const fakeSpawn = () => { const c = new EventEmitter(); c.pid = 4345; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {}; spawned.push(c); return c; };
  const old = {ok: true, part: 2, singles: [{id: 'd:rsi35'}]};
  fs.mkdirSync(path.join(dir, LONG_STUDY_DIR), {recursive: true});
  fs.writeFileSync(path.join(dir, LONG_STUDY_DIR, 'chunk-2025Q1-d.json'), '{}');
  fs.writeFileSync(path.join(dir, LONG_STUDY_FILE), JSON.stringify({version: LONG_STUDY_VERSION, status: 'DONE', attempts: 2, runs: 22, startedAt: 5, result: old}));
  const mk = () => new LongStudyJob({directory: dir, payload: {replay: {steps: [1]}}, spawn: fakeSpawn, setPriority: () => {}});
  const job = mk();
  assert.equal(job.status().status, 'DONE'); assert.equal(job.wantsPart3(), true);
  assert.equal(job.tick().started, true);
  assert.ok(fs.existsSync(path.join(dir, LONG_STUDY_DIR, 'chunk-2025Q1-d.json')), 'saved quarters kept');
  const st = job.status();
  assert.equal(st.status, 'RUNNING'); assert.equal(st.attempts, 0); assert.equal(st.runs, 23); assert.equal(st.startedAt, 5);
  assert.deepEqual(st.result, old, 'part 2 stays shown while part 3 runs');
  assert.equal(st.bestPlus, null);
  fs.writeFileSync(path.join(dir, LONG_STUDY_DIR, LONG_STUDY_P3_FILE), JSON.stringify({ok: true, v: LONG_STUDY_PART3, done: 1}));
  assert.deepEqual(job.status().bestPlus, {ok: true, v: LONG_STUDY_PART3, done: 1});
  fs.writeFileSync(path.join(dir, 'long-study-output.json'), JSON.stringify({...old, bestPlus: {ok: true, v: LONG_STUDY_PART3, done: 8}, holdSweep: {ok: true, v: LONG_STUDY_PART4, done: 8}, part5: {ok: true, v: LONG_STUDY_PART5, done: 24}, part6: {ok: true, v: LONG_STUDY_PART6, done: 24}, part7: {ok: true, v: LONG_STUDY_PART7, done: 24}, part8: {ok: true, v: LONG_STUDY_PART8, done: 24}}));
  spawned[0].emit('exit', 0, null);
  assert.equal(job.status().status, 'DONE'); assert.equal(job.status().result.bestPlus.done, 8); assert.equal(job.status().bestPlus, null);
  assert.equal(job.status().holdSweep, null);
  assert.equal(job.tick().reason, 'DONE'); assert.equal(mk().tick().reason, 'DONE');
  // A done study without part 2 (an older shape) is left as it is.
  fs.writeFileSync(path.join(dir, LONG_STUDY_FILE), JSON.stringify({version: LONG_STUDY_VERSION, status: 'DONE', result: {ok: true}}));
  assert.equal(mk().tick().reason, 'DONE');
});

test('part 4 (user 2026-12-17 "유지 시간을 줄이면 어떻게 되는지 백테스트 진행해줘"): shorter hold caps on the best combination', async () => {
  const base = payloadOf().replay, specs = holdSweepSpecs(base), best = COMBO_GRID.find(c => c.id === 'c:all3+hold360');
  assert.deepEqual(specs.map(s => s.id), ['base', 'c:best', ...HOLD_SWEEP_SPECS.map(x => `h4:${x.key}`)]);
  assert.ok(specs.every(s => s.detect === 'base'), 'live detection in every setting');
  for (const s of specs.slice(2)) {
    const x = HOLD_SWEEP_SPECS.find(h => `h4:${h.key}` === s.id);
    for (const [k, v] of Object.entries({...best.change, ...x.change})) assert.equal(s.params[k], v, `${s.id} ${k}`);
  }
  assert.deepEqual(HOLD_SWEEP_SPECS.filter(x => x.change.maxHoldMin).map(x => x.change.maxHoldMin), [60, 120, 180, 240, 300, 480, 600, 720, 960, 1440], 'shorter and longer than 6h');
  const from = Date.parse('2026-03-01T00:00:00Z'), now = Date.parse('2026-08-10T03:00:00Z');
  const {get} = fakeStudyBinance({symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'], from: from - 40 * D, to: now});
  const payload = payloadOf({chunkMonths: 6, startDay: '2026-05-01', holdoutFrom: '2026-07-01', universeSize: 2, randomSamples: 2, gapMs: 0, part5: false});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ls4-'));
  const progress = [];
  const r = await runLongStudy({get, payload, workDir: dir, now, onProgress: p => progress.push(p)});
  const i3 = progress.findIndex(p => p.phase === 'PART3_DONE'), i4 = progress.findIndex(p => p.part === 4);
  assert.ok(i3 > 0 && i4 > i3, 'part 4 after part 3');
  const hs = r.holdSweep;
  assert.equal(hs.ok, true); assert.equal(hs.v, LONG_STUDY_PART4); assert.deepEqual(hs.quartersDone, ['2026H1', '2026H2']);
  assert.deepEqual(hs.settings.map(s => s.id), HOLD_SWEEP_SPECS.map(x => `h4:${x.key}`));
  assert.ok(hs.settings.every(s => s.all && Number.isFinite(s.all.trades) && 'verdict' in s));
  assert.deepEqual(hs.best.all, r.bestPlus.best.all, 'the best combination gives the same numbers as in part 3');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, LONG_STUDY_P4_FILE), 'utf8')), hs);
  const before = get.paths.length;
  const again = await runLongStudy({get, payload, workDir: dir, now: now + H});
  assert.equal(get.paths.length, before, 'nothing read again');
  assert.deepEqual({...again.holdSweep, at: 0}, {...hs, at: 0});
  const off = await runLongStudy({get, payload: payloadOf({...payload.options, holdSweep: false}), workDir: dir, now: now + 2 * H});
  assert.equal(off.part5, undefined);
  assert.equal(off.holdSweep, undefined);
});

test('LongStudyJob runs a study done at part 3 once more for part 4', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp4-'));
  const spawned = [];
  const fakeSpawn = () => { const c = new EventEmitter(); c.pid = 4346; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {}; spawned.push(c); return c; };
  const old = {ok: true, part: 2, bestPlus: {ok: true, v: LONG_STUDY_PART3, done: 8}};
  fs.mkdirSync(path.join(dir, LONG_STUDY_DIR), {recursive: true});
  fs.writeFileSync(path.join(dir, LONG_STUDY_FILE), JSON.stringify({version: LONG_STUDY_VERSION, status: 'DONE', attempts: 1, runs: 23, startedAt: 5, part3StartedAt: 7, result: old}));
  const mk = () => new LongStudyJob({directory: dir, payload: {replay: {steps: [1]}}, spawn: fakeSpawn, setPriority: () => {}});
  const job = mk();
  assert.equal(job.wantsPart3(), true);
  assert.equal(job.tick().started, true);
  const st = job.status();
  assert.equal(st.status, 'RUNNING'); assert.equal(st.part3StartedAt, 7, 'part 3 start kept'); assert.ok(st.part4StartedAt > 0);
  assert.deepEqual(st.result, old, 'part 3 stays shown while part 4 runs'); assert.equal(st.holdSweep, null);
  fs.writeFileSync(path.join(dir, LONG_STUDY_DIR, LONG_STUDY_P4_FILE), JSON.stringify({ok: true, v: LONG_STUDY_PART4, done: 1}));
  assert.deepEqual(job.status().holdSweep, {ok: true, v: LONG_STUDY_PART4, done: 1});
  fs.writeFileSync(path.join(dir, 'long-study-output.json'), JSON.stringify({...old, holdSweep: {ok: true, v: LONG_STUDY_PART4, done: 8}, part5: {ok: true, v: LONG_STUDY_PART5, done: 24}, part6: {ok: true, v: LONG_STUDY_PART6, done: 24}, part7: {ok: true, v: LONG_STUDY_PART7, done: 24}, part8: {ok: true, v: LONG_STUDY_PART8, done: 24}}));
  spawned[0].emit('exit', 0, null);
  assert.equal(job.status().status, 'DONE'); assert.equal(job.status().result.holdSweep.done, 8);
  assert.equal(job.tick().reason, 'DONE'); assert.equal(mk().tick().reason, 'DONE');
});

test('LongStudyJob runs a study done at part 4 once more for part 5', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp5-'));
  const spawned = [];
  const fakeSpawn = () => { const c = new EventEmitter(); c.pid = 4347; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {}; spawned.push(c); return c; };
  const old = {ok: true, part: 2, bestPlus: {ok: true, v: LONG_STUDY_PART3, done: 8}, holdSweep: {ok: true, v: LONG_STUDY_PART4, done: 8}};
  fs.mkdirSync(path.join(dir, LONG_STUDY_DIR), {recursive: true});
  fs.writeFileSync(path.join(dir, LONG_STUDY_FILE), JSON.stringify({version: LONG_STUDY_VERSION, status: 'DONE', attempts: 0, runs: 25, startedAt: 5, part3StartedAt: 7, part4StartedAt: 9, result: old}));
  const mk = () => new LongStudyJob({directory: dir, payload: {replay: {steps: [1]}}, spawn: fakeSpawn, setPriority: () => {}});
  const job = mk();
  assert.equal(job.wantsPart3(), true);
  assert.equal(job.tick().started, true);
  const st = job.status();
  assert.equal(st.part4StartedAt, 9, 'part 4 start kept'); assert.ok(st.part5StartedAt > 0); assert.equal(st.part5, null);
  assert.deepEqual(st.result, old, 'part 4 stays shown while part 5 runs');
  fs.writeFileSync(path.join(dir, LONG_STUDY_DIR, LONG_STUDY_P5_FILE), JSON.stringify({ok: true, v: LONG_STUDY_PART5, done: 1}));
  assert.deepEqual(job.status().part5, {ok: true, v: LONG_STUDY_PART5, done: 1});
  fs.writeFileSync(path.join(dir, 'long-study-output.json'), JSON.stringify({...old, part5: {ok: true, v: LONG_STUDY_PART5, done: 24}, part6: {ok: true, v: LONG_STUDY_PART6, done: 24}, part7: {ok: true, v: LONG_STUDY_PART7, done: 24}, part8: {ok: true, v: LONG_STUDY_PART8, done: 24}}));
  spawned[0].emit('exit', 0, null);
  assert.equal(job.status().status, 'DONE'); assert.equal(job.status().result.part5.done, 24);
  assert.equal(job.tick().reason, 'DONE'); assert.equal(mk().tick().reason, 'DONE');
});

test('part 5 (user 2026-12-18 "오전 오후 시간 매매 횟수", "종목 범위 늘리기"): time of day, entry caps, wider coin lists on the best combination', async () => {
  const base = payloadOf().replay, specs = part5Specs(base), best = COMBO_GRID.find(c => c.id === 'c:all3+hold360');
  assert.deepEqual(specs.map(s => s.id), ['c:best', ...PART5_SPECS.map(x => x.key)]);
  assert.deepEqual(specs[0].filters, ['rank120'], 'the reference is today\'s top 120');
  for (const s of specs) for (const [k, v] of Object.entries(best.change)) if (!PART5_SPECS.find(x => x.key === s.id)?.change) assert.equal(s.params[k], v, `${s.id} ${k}`);
  const h = id => specs.find(s => s.id === id).params;
  assert.equal(h('h:7h3h').maxHoldMin, 420); assert.equal(h('h:7h3h').fullHoldMin, 180);
  assert.equal(h('h:8h1h').maxHoldMin, 480); assert.equal(h('h:8h1h').fullHoldMin, 60);
  assert.deepEqual(specs.filter(s => s.id.startsWith('t:') || s.id.startsWith('n:') || s.id.startsWith('h:')).map(s => s.filters[0]), Array(18).fill('rank120'));
  assert.deepEqual(specs.find(s => s.id === 'z:us05').sizeBy, [[21, 24, 0.5]]);
  assert.equal(h('x:bundle').maxHoldMin, 420); assert.deepEqual(specs.find(s => s.id === 'x:bundle').filters, ['rank200', 'vol2m']);
  // Filters: ranks (BTC / ETH always in) and KST hours.
  const at = hh => Date.parse('2026-05-04T00:00:00Z') - 9 * H + hh * H;
  assert.equal(PART5_FILTERS.rank150.test({rank: 150, symbol: 'X'}), true); assert.equal(PART5_FILTERS.rank150.test({rank: 151, symbol: 'X'}), false);
  assert.equal(PART5_FILTERS.rank120.test({rank: null, symbol: 'BTCUSDT'}), true);
  assert.deepEqual([0, 5, 6, 11, 12, 17, 18, 23].map(x => PART5_FILTERS.noMorning.test({at: at(x)})), [true, true, false, false, true, true, true, true]);
  assert.deepEqual([5, 6].map(x => PART5_FILTERS.noDawn.test({at: at(x)})), [false, true]);
  assert.deepEqual([11, 12].map(x => PART5_FILTERS.amOnly.test({at: at(x)})), [true, false]);
  assert.deepEqual([17, 18].map(x => PART5_FILTERS.noEvening.test({at: at(x)})), [true, false]);
  // Entry caps: per KST 6-hour window or day, after the package's own rules.
  const row = (sym, hh, len = 10) => ({symbol: sym, direction: 'LONG', at: at(hh), exitAt: at(hh) + len * 60000});
  const rows = [row('A', 0), row('B', 1), row('C', 2), row('D', 7), row('A', 0.05)];
  assert.deepEqual(applyEntryCap(rows, {maxOpen: 3}, {per: '6h', max: 2}).map(r => r.symbol), ['A', 'B', 'D'], 'A held: second A skipped; C over the cap');
  assert.deepEqual(applyEntryCap(rows, {maxOpen: 3}, {per: 'day', max: 3}).map(r => r.symbol), ['A', 'B', 'C']);
  const half = [row('A', 0), row('B', 1), row('C', 13), row('D', 14), row('E', 15), row('F', 16)];
  assert.deepEqual(applyEntryCap(half, {maxOpen: 9}, {per: 'half', max: {am: 1, pm: 3}}).map(r => r.symbol), ['A', 'C', 'D', 'E']);
  assert.deepEqual([1e6, 2e6, null].map(v => PART5_FILTERS.vol2m.test({vol24USD: v})), [false, true, true]);
  assert.deepEqual([20, 21, 22, 23].map(x => PART5_FILTERS.noUS2.test({at: at(x)})), [true, false, false, true]);
  assert.deepEqual([20, 21, 23].map(x => PART5_FILTERS.noUS3.test({at: at(x)})), [true, false, false]);
  // A run: part 5 after part 4, month by month, the best combination equal on its own list.
  const from = Date.parse('2026-03-01T00:00:00Z'), now = Date.parse('2026-08-10T03:00:00Z');
  const {get} = fakeStudyBinance({symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'], from: from - 40 * D, to: now});
  const payload = payloadOf({chunkMonths: 6, startDay: '2026-05-01', holdoutFrom: '2026-07-01', universeSize: 2, randomSamples: 2, gapMs: 0, part6: false});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ls5-'));
  const progress = [];
  const r = await runLongStudy({get, payload, workDir: dir, now, onProgress: p => progress.push(p)});
  const i4 = progress.findIndex(p => p.phase === 'PART4_DONE'), i5 = progress.findIndex(p => p.part === 5);
  assert.ok(i4 > 0 && i5 > i4, 'part 5 after part 4');
  const p5 = r.part5;
  assert.equal(p5.ok, true); assert.equal(p5.v, LONG_STUDY_PART5); assert.deepEqual(p5.monthsDone, ['2026M5', '2026M6', '2026M7', '2026M8']);
  assert.deepEqual(p5.settings.map(s => s.id), PART5_SPECS.map(x => x.key));
  assert.ok(p5.settings.every(s => s.all && Number.isFinite(s.all.trades) && 'verdict' in s));
  assert.ok(p5.groups.best.all && p5.groups.best['2026'], 'trades by group for every year');
  assert.ok(Object.keys(p5.groups.best.all).some(k => k.startsWith('hour:')) && Object.keys(p5.groups.best.all).some(k => k.startsWith('window:')));
  const sum = k => Object.entries(p5.groups.best.all).filter(([g]) => g.startsWith(k + ':')).reduce((a, [, v]) => a + v.trades, 0);
  assert.equal(sum('hour'), p5.best.all.trades, 'every trade of the best combination has its hour');
  assert.equal(sum('window'), p5.best.all.trades);
  assert.ok(fs.existsSync(path.join(dir, 'universe-wide.json')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, LONG_STUDY_P5_FILE), 'utf8')), p5);
  assert.equal(fs.existsSync(path.join(dir, 'cache', 'p5-2026M5')), false, 'a month\'s bars go once it is saved');
  const before = get.paths.length;
  const again = await runLongStudy({get, payload, workDir: dir, now: now + H});
  assert.equal(get.paths.length, before, 'nothing read again');
  assert.deepEqual({...again.part5, at: 0}, {...p5, at: 0});
});

test('LongStudyJob runs a study done at part 5 once more for part 6', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp6-'));
  const spawned = [];
  const fakeSpawn = () => { const c = new EventEmitter(); c.pid = 4348; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {}; spawned.push(c); return c; };
  const old = {ok: true, part: 2, bestPlus: {ok: true, v: LONG_STUDY_PART3, done: 8}, holdSweep: {ok: true, v: LONG_STUDY_PART4, done: 8}, part5: {ok: true, v: LONG_STUDY_PART5, done: 24}};
  fs.mkdirSync(path.join(dir, LONG_STUDY_DIR), {recursive: true});
  fs.writeFileSync(path.join(dir, LONG_STUDY_FILE), JSON.stringify({version: LONG_STUDY_VERSION, status: 'DONE', attempts: 0, runs: 26, startedAt: 5, part3StartedAt: 7, part4StartedAt: 9, part5StartedAt: 11, result: old}));
  const mk = () => new LongStudyJob({directory: dir, payload: {replay: {steps: [1]}}, spawn: fakeSpawn, setPriority: () => {}});
  const job = mk();
  assert.equal(job.wantsPart3(), true);
  assert.equal(job.tick().started, true);
  const st = job.status();
  assert.equal(st.part5StartedAt, 11, 'part 5 start kept'); assert.ok(st.part6StartedAt > 0); assert.equal(st.part6, null);
  assert.deepEqual(st.result, old, 'part 5 stays shown while part 6 runs');
  fs.writeFileSync(path.join(dir, LONG_STUDY_DIR, LONG_STUDY_P6_FILE), JSON.stringify({ok: true, v: LONG_STUDY_PART6, done: 1}));
  assert.deepEqual(job.status().part6, {ok: true, v: LONG_STUDY_PART6, done: 1});
  fs.writeFileSync(path.join(dir, 'long-study-output.json'), JSON.stringify({...old, part6: {ok: true, v: LONG_STUDY_PART6, done: 24}, part7: {ok: true, v: LONG_STUDY_PART7, done: 24}, part8: {ok: true, v: LONG_STUDY_PART8, done: 24}}));
  spawned[0].emit('exit', 0, null);
  assert.equal(job.status().status, 'DONE'); assert.equal(job.status().result.part6.done, 24);
  assert.equal(job.tick().reason, 'DONE'); assert.equal(mk().tick().reason, 'DONE');
});

test('part 6 (user 2026-12-19 "최대 포지션 보유 한도가 3개인데 그걸 늘리면"): more positions at once on the best combination, count rules and margin runs', async () => {
  const base = payloadOf().replay, specs = part6Specs(base), best = COMBO_GRID.find(c => c.id === 'c:all3+hold360');
  assert.deepEqual(specs.map(s => s.id), ['c:best', 'p6:best200']);
  assert.deepEqual(specs.map(s => s.filters), [['rank120'], ['rank200']]);
  for (const s of specs) for (const [k, v] of Object.entries(best.change)) assert.equal(s.params[k], v, `${s.id} ${k}`);
  const L3 = PART6_RULES.find(r => r.key === 'L3');
  assert.deepEqual(L3.over, {maxOpen: base.maxOpen, maxOpenWhenAdding: base.maxOpenWhenAdding, maxSameSide: base.maxSameSide}, 'L3 is the live rule');
  assert.deepEqual(PART6_RULES.filter(r => r.key.startsWith('A')).map(r => [r.over.maxOpen, r.over.maxOpenWhenAdding, r.over.maxSameSide]), [[4, 2, 3], [5, 2, 3], [6, 2, 3], [8, 2, 3]]);
  assert.deepEqual(PART6_RULES.filter(r => r.key.startsWith('B')).map(r => [r.over.maxOpen, r.over.maxOpenWhenAdding, r.over.maxSameSide]), [[4, 3, 4], [5, 4, 5], [6, 5, 6], [8, 7, 8]]);
  assert.deepEqual(PART6_MARGIN_LIVE, {coinPct: base.maxMarginPct, totalPct: 60, minFreePct: 20, sizeFrom: 'available'}, 'the live margin limits');
  assert.equal(new Set(PART6_RUNS.map(r => r.key)).size, PART6_RUNS.length);
  assert.ok(PART6_RUNS.every(r => r.spec === (r.universe === '200' ? 'p6:best200' : 'c:best')));
  // A run: part 6 after part 5, month by month, its reference equal to part 5's best combination on the same list.
  const from = Date.parse('2026-03-01T00:00:00Z'), now = Date.parse('2026-08-10T03:00:00Z');
  const {get} = fakeStudyBinance({symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'], from: from - 40 * D, to: now});
  const payload = payloadOf({chunkMonths: 6, startDay: '2026-05-01', holdoutFrom: '2026-07-01', universeSize: 2, randomSamples: 2, gapMs: 0});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ls6-'));
  const progress = [];
  const r = await runLongStudy({get, payload, workDir: dir, now, onProgress: p => progress.push(p)});
  const i5 = progress.findIndex(p => p.phase === 'PART5_DONE'), i6 = progress.findIndex(p => p.part === 6);
  assert.ok(i5 > 0 && i6 > i5, 'part 6 after part 5');
  const p6 = r.part6;
  assert.equal(p6.ok, true); assert.equal(p6.v, LONG_STUDY_PART6); assert.deepEqual(p6.monthsDone, ['2026M5', '2026M6', '2026M7', '2026M8']);
  assert.deepEqual(p6.best['120'].all, r.part5.best.all, 'same numbers as part 5\'s best combination');
  assert.equal(p6.grid.length, PART6_RULES.length * 2);
  const g = id => p6.grid.find(x => x.id === id);
  assert.deepEqual(g('g6:120:L3').all, p6.best['120'].all, 'the live count rule equals the reference');
  assert.ok(p6.grid.every(x => 'verdict' in x && Number.isFinite(x.all.trades)));
  assert.deepEqual(p6.runs.map(x => x.key), PART6_RUNS.map(x => x.key));
  for (const x of p6.runs) {
    assert.ok(Number.isFinite(x.netPct) && Number.isFinite(x.trades) && x.years['2026'], x.key);
    assert.equal(x.margin === 'none' ? x.years['2026'].margin : typeof x.years['2026'].margin, x.margin === 'none' ? undefined : 'object', x.key);
  }
  const run = k => p6.runs.find(x => x.key === k);
  assert.ok(run('x6:120:B8:m60').margin.maxOpen <= 8);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, LONG_STUDY_P6_FILE), 'utf8')), p6);
  assert.equal(fs.existsSync(path.join(dir, 'cache', 'p6-2026M5')), false, 'a month\'s bars go once it is saved');
  // Part 7 runs after part 6 in the same study: 5m against 1m bars on the same signals.
  const i7 = progress.findIndex(p => p.part === 7), i6d = progress.findIndex(p => p.phase === 'PART6_DONE');
  assert.ok(i6d > 0 && i7 > i6d, 'part 7 after part 6');
  const p7 = r.part7;
  assert.equal(p7.ok, true); assert.equal(p7.v, LONG_STUDY_PART7); assert.deepEqual(p7.monthsDone, ['2026M5', '2026M6', '2026M7', '2026M8']);
  assert.ok(get.paths.some(p => p.includes('interval=1m')), '1m bars read');
  assert.ok(p7.coverage.live.kept > 0 && p7.coverage.live.kept <= p7.coverage.live.signals);
  assert.deepEqual(p7.settings.map(x => x.id), PART7_VARIANTS.map(v => v.id));
  const x = id => p7.settings.find(s => s.id === id);
  // Paired: every live setting replays the same kept signals.
  const n = x('r7:5m').independent.signals;
  assert.ok(n > 0); for (const v of PART7_VARIANTS.filter(v => v.set === 'live')) assert.equal(x(v.id).independent.signals, n, v.id);
  assert.ok(x('r7:5m:s7').independent.netPct < x('r7:5m').independent.netPct, 'slippage costs money');
  assert.ok(x('r7:1m:s17').independent.netPct < x('r7:1m:s7').independent.netPct);
  assert.equal(x('r7:5m').verdict, null, 'the reference is not judged');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, LONG_STUDY_P7_FILE), 'utf8')), p7);
  // Part 8 runs after part 7: the exits on 1m bars + 7 bp, today's top 120 and the top 200; its 1m reference = part 7's r7:1m:s7.
  const i8 = progress.findIndex(p => p.part === 8), i7d = progress.findIndex(p => p.phase === 'PART7_DONE');
  assert.ok(i7d > 0 && i8 > i7d, 'part 8 after part 7');
  const p8 = r.part8, y = id => p8.settings.find(s => s.id === id);
  assert.equal(p8.ok, true); assert.equal(p8.v, LONG_STUDY_PART8); assert.deepEqual(p8.monthsDone, ['2026M5', '2026M6', '2026M7', '2026M8']);
  assert.deepEqual(p8.settings.map(s => s.id), PART8_VARIANTS.map(v => v.id));
  assert.deepEqual(Object.keys(p8.coverage), ['live', 'w200']);
  assert.ok(p8.coverage.live.kept > 0 && p8.coverage.w200.kept >= p8.coverage.live.kept);
  assert.deepEqual(y('r8:1m:s7').all, x('r7:1m:s7').all, 'the reference equals part 7\'s 1m + 7 bp');
  assert.deepEqual(y('r8:5m').all, x('r7:5m').all, 'the 5m line equals part 7\'s');
  const m = y('r8:1m:s7').independent.signals;
  for (const v of PART8_VARIANTS.filter(v => v.set === 'live')) assert.equal(y(v.id).independent.signals, m, v.id);
  assert.ok(y('r8:maker').independent.netPct > y('r8:1m:s7').independent.netPct, 'no entry slippage earns more');
  assert.equal(y('r8:1m:s7').verdict, null, 'the reference is not judged');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, LONG_STUDY_P8_FILE), 'utf8')), p8);
  assert.equal(fs.existsSync(path.join(dir, 'cache', 'p8-2026M5')), false);
  const before = get.paths.length;
  const again = await runLongStudy({get, payload, workDir: dir, now: now + H});
  assert.equal(get.paths.length, before, 'nothing read again');
  assert.deepEqual({...again.part6, at: 0}, {...p6, at: 0});
  assert.deepEqual({...again.part7, at: 0}, {...r.part7, at: 0});
  assert.deepEqual({...again.part8, at: 0}, {...r.part8, at: 0});
  const off = await runLongStudy({get, payload: payloadOf({...payload.options, part6: false}), workDir: dir, now: now + 2 * H});
  assert.equal(off.part6, undefined); assert.equal(off.part7, undefined); assert.equal(off.part8, undefined);
});

test('LongStudyJob runs a study done at part 6 once more for part 7', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp7-'));
  const spawned = [];
  const fakeSpawn = () => { const c = new EventEmitter(); c.pid = 4349; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {}; spawned.push(c); return c; };
  const old = {ok: true, part: 2, bestPlus: {ok: true, v: LONG_STUDY_PART3, done: 8}, holdSweep: {ok: true, v: LONG_STUDY_PART4, done: 8}, part5: {ok: true, v: LONG_STUDY_PART5, done: 24}, part6: {ok: true, v: LONG_STUDY_PART6, done: 24}};
  fs.mkdirSync(path.join(dir, LONG_STUDY_DIR), {recursive: true});
  fs.writeFileSync(path.join(dir, LONG_STUDY_FILE), JSON.stringify({version: LONG_STUDY_VERSION, status: 'DONE', attempts: 0, runs: 27, startedAt: 5, part6StartedAt: 13, result: old}));
  const mk = () => new LongStudyJob({directory: dir, payload: {replay: {steps: [1]}}, spawn: fakeSpawn, setPriority: () => {}});
  const job = mk();
  assert.equal(job.wantsPart3(), true);
  assert.equal(job.tick().started, true);
  const st = job.status();
  assert.equal(st.part6StartedAt, 13); assert.ok(st.part7StartedAt > 0); assert.equal(st.part7, null);
  fs.writeFileSync(path.join(dir, LONG_STUDY_DIR, LONG_STUDY_P7_FILE), JSON.stringify({ok: true, v: LONG_STUDY_PART7, done: 1}));
  assert.deepEqual(job.status().part7, {ok: true, v: LONG_STUDY_PART7, done: 1});
  fs.writeFileSync(path.join(dir, 'long-study-output.json'), JSON.stringify({...old, part7: {ok: true, v: LONG_STUDY_PART7, done: 24}, part8: {ok: true, v: LONG_STUDY_PART8, done: 24}}));
  spawned[0].emit('exit', 0, null);
  assert.equal(job.status().status, 'DONE'); assert.equal(job.tick().reason, 'DONE'); assert.equal(mk().tick().reason, 'DONE');
});

test('LongStudyJob runs a study done at part 7 once more for part 8', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp8-'));
  const spawned = [];
  const fakeSpawn = () => { const c = new EventEmitter(); c.pid = 4350; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {}; spawned.push(c); return c; };
  const old = {ok: true, part: 2, bestPlus: {ok: true, v: LONG_STUDY_PART3, done: 8}, holdSweep: {ok: true, v: LONG_STUDY_PART4, done: 8}, part5: {ok: true, v: LONG_STUDY_PART5, done: 24}, part6: {ok: true, v: LONG_STUDY_PART6, done: 24}, part7: {ok: true, v: LONG_STUDY_PART7, done: 24}};
  fs.mkdirSync(path.join(dir, LONG_STUDY_DIR), {recursive: true});
  fs.writeFileSync(path.join(dir, LONG_STUDY_FILE), JSON.stringify({version: LONG_STUDY_VERSION, status: 'DONE', attempts: 0, runs: 28, startedAt: 5, part7StartedAt: 14, result: old}));
  const mk = () => new LongStudyJob({directory: dir, payload: {replay: {steps: [1]}}, spawn: fakeSpawn, setPriority: () => {}});
  const job = mk();
  assert.equal(job.wantsPart3(), true);
  assert.equal(job.tick().started, true);
  const st = job.status();
  assert.equal(st.part7StartedAt, 14); assert.ok(st.part8StartedAt > 0); assert.equal(st.part8, null);
  fs.writeFileSync(path.join(dir, LONG_STUDY_DIR, LONG_STUDY_P8_FILE), JSON.stringify({ok: true, v: LONG_STUDY_PART8, done: 1}));
  assert.deepEqual(job.status().part8, {ok: true, v: LONG_STUDY_PART8, done: 1});
  fs.writeFileSync(path.join(dir, 'long-study-output.json'), JSON.stringify({...old, part8: {ok: true, v: LONG_STUDY_PART8, done: 24}}));
  spawned[0].emit('exit', 0, null);
  assert.equal(job.status().status, 'DONE'); assert.equal(job.tick().reason, 'DONE'); assert.equal(mk().tick().reason, 'DONE');
});

test('part 8: the exits and a limit entry on 1m bars with 7 bp, on today\'s top 120 and the top 200', () => {
  const base = payloadOf().replay, specs = part8Specs(base);
  assert.deepEqual(specs.map(s => s.id), ['c:best', 'p8:best200']);
  assert.deepEqual(specs.map(s => s.filters), [['rank120'], ['rank200']]);
  assert.ok(PART8_VARIANTS.filter(v => v.bars === '1m').every(v => v.change.slipBps === 7));
  assert.deepEqual(PART8_VARIANTS.filter(v => v.bars === '5m').map(v => v.id), ['r8:5m', 'r8w:5m']);
  assert.equal(PART8_VARIANTS.find(v => v.id === 'r8:maker').change.entrySlipBps, 0);
  assert.equal(new Set(PART8_VARIANTS.map(v => v.id)).size, PART8_VARIANTS.length);
});

test('part 7: the same signals on 5m and 1m bars (the 5m candle formed so far), with slippage, live rules and the paper v2', async () => {
  // minuteBars: each 1m bar carries the 5m candle formed so far.
  const t0 = Date.parse('2026-05-04T00:00:00Z');
  const mb = minuteBars([[t0, 10, 11, 9.5, 10.5], [t0 + M, 10.5, 12, 10.4, 11.8], [t0 + 5 * M, 11.8, 11.9, 11, 11.2]]);
  assert.deepEqual(mb.map(b => b.f), [{o: 10, h: 11, l: 9.5, c: 10.5}, {o: 10, h: 12, l: 9.5, c: 11.8}, {o: 11.8, h: 11.9, l: 11, c: 11.2}]);
  assert.ok(mb.every(b => b.sub === true));
  const base = payloadOf().replay, specs = part7Specs(base);
  assert.deepEqual(specs.map(s => s.id), ['c:best', 'r7:v2spec']);
  assert.equal(specs[1].params.shortMult, 0.75); assert.equal(specs[1].params.shortMinMove, 5);
  assert.deepEqual(PART7_VARIANTS.filter(v => v.change.slipBps).map(v => v.change.slipBps), [7, 7, 17, 7]);
});
