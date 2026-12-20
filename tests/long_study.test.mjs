// Multi-year factor study of the Gate.io real-account scalp (long_study.mjs, user 2026-12-13 07:40 KST): replay only.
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

test('pacedGet: start slots apart for reads at once, used weight waits for the next minute, 400 refused at once, 418 stops', async () => {
  let t = 0; const waits = [];
  const res = (status, w = 100) => ({status, ok: status === 200, headers: {get: k => k === 'x-mbx-used-weight-1m' ? String(w) : null}, json: async () => [status]});
  const g = pacedGet({fetchFn: async () => res(200), gapMs: 400, now: () => t, sleep: async ms => { waits.push(ms); }});
  await Promise.all([g('/a'), g('/b'), g('/c')]);
  assert.deepEqual(waits, [400, 800], 'the second read starts 400 ms after the first, the third 800 ms');
  t = 10_000; const seq = [res(200, 1900), res(200)]; const at = [];
  const h = pacedGet({fetchFn: async () => { at.push(t); return seq.shift(); }, gapMs: 0, now: () => t, sleep: async ms => { t += ms; }});
  await h('/x'); await h('/y');
  assert.equal(at[1], 61_000, 'waited for the next minute'); assert.equal(h.stats.weightPauses, 1);
  const bad = pacedGet({fetchFn: async () => res(400), gapMs: 0, now: () => 0, sleep: async () => {}});
  await assert.rejects(bad('/z'), e => e.code === 'HTTP_400'); assert.equal(bad.stats.requests, 1);
  const ban = pacedGet({fetchFn: async () => res(418), gapMs: 0, now: () => 0, sleep: async () => {}});
  await assert.rejects(ban('/z'), e => e.code === 'HTTP_418');
  assert.deepEqual(await mapLimit([3, 1, 2], 2, async x => x * 2), [6, 2, 4]);
});

test('readRows: fixed pages read at once, joined in time order with the quote volume; StudyBars reads like CompactBars and round-trips on disk', async () => {
  const rows = synthetic5m('ETHUSDT', 0, 95 * B).map(r => [...r, r[5] * r[4]]);
  const urls = [];
  const get = async p => { urls.push(p); await new Promise(r => setTimeout(r, Math.random() * 5)); const q = new URL('https://x' + p).searchParams;
    return rows.filter(r => r[0] >= +q.get('startTime') && r[0] <= +q.get('endTime')).slice(0, +q.get('limit')).map(r => r.map(String)); };
  const out = await readRows(get, 'ETHUSDT', '5m', 0, 95 * B, {limit: 20, concurrency: 3});
  assert.equal(urls.length, 5); assert.equal(out.length, 95);
  assert.deepEqual(out.map(r => r[0]), rows.map(r => r[0]));
  assert.ok(Math.abs(out[7][7] - rows[7][7]) < 1e-6);
  const b = StudyBars.fromRows(out), cols = barColumns(4);
  for (const r of out) cols.push(r);
  const c = CompactBars.fromColumns(cols, cols.n);
  assert.equal(b.length, 95); assert.equal(b.indexAtOrAfter(10 * B + 1), c.indexAtOrAfter(10 * B + 1));
  assert.deepEqual(b.bars(5, 9), c.bars(5, 9));
  const back = StudyBars.fromBuffer(b.toBuffer());
  assert.deepEqual(back.bars(), b.bars()); assert.deepEqual([...back.v], [...b.v]);
  assert.equal(back.columns().n, 95);
});

test('coins month by month: every USDT perpetual coin (settling ones too), ranked on the month before, BTC and ETH always', () => {
  const info = {symbols: [
    {symbol: 'BTCUSDT', contractType: 'PERPETUAL', quoteAsset: 'USDT', status: 'TRADING', baseAsset: 'BTC', underlyingType: 'COIN', onboardDate: 1},
    {symbol: 'FTTUSDT', contractType: '', quoteAsset: 'USDT', status: 'SETTLING', baseAsset: 'FTT', underlyingType: 'COIN'},
    {symbol: 'USDCUSDT', contractType: 'PERPETUAL', quoteAsset: 'USDT', status: 'TRADING', baseAsset: 'USDC', underlyingType: 'COIN'},
    {symbol: 'BTCUSDT_261225', contractType: 'CURRENT_QUARTER', quoteAsset: 'USDT', status: 'TRADING', baseAsset: 'BTC'},
    {symbol: 'DEFIUSDT', contractType: 'PERPETUAL', quoteAsset: 'USDT', status: 'TRADING', baseAsset: 'DEFI', underlyingType: 'INDEX'},
    {symbol: 'TSLAUSDT', contractType: 'TRADIFI_PERPETUAL', quoteAsset: 'USDT', status: 'TRADING', baseAsset: 'TSLA', underlyingType: 'EQUITY'},
    {symbol: 'ETHBTC', contractType: 'PERPETUAL', quoteAsset: 'BTC', status: 'TRADING', baseAsset: 'ETH'},
  ]};
  assert.deepEqual(candidateSymbols(info).map(c => c.symbol), ['BTCUSDT', 'FTTUSDT']);
  const mk = o => new Map(Object.entries(o));
  const monthly = new Map([
    ['BTCUSDT', mk({'2021-01': {qv: 5, days: 31}, '2021-02': {qv: 5, days: 28}, '2021-03': {qv: 5, days: 31}})],
    ['AAAUSDT', mk({'2021-01': {qv: 90, days: 31}, '2021-02': {qv: 1, days: 28}, '2021-03': {qv: 1, days: 31}})],
    ['BBBUSDT', mk({'2021-01': {qv: 50, days: 31}, '2021-02': {qv: 80, days: 28}, '2021-03': {qv: 9, days: 3}})],
    ['NEWUSDT', mk({'2021-01': {qv: 999, days: 4}, '2021-02': {qv: 999, days: 28}})],
  ]);
  const u = monthlyUniverse(monthly, ['2021-02', '2021-03'], {size: 2, always: ['BTCUSDT', 'ETHUSDT'], minHistoryDays: 10});
  // February: ranked on January; NEW had 4 days of candles then (too few), BTC added at its own rank.
  assert.deepEqual(u['2021-02'], [{s: 'AAAUSDT', rank: 1}, {s: 'BBBUSDT', rank: 2}, {s: 'BTCUSDT', rank: 3}]);
  // March: NEW has no March candles (delisted), BBB leads on February, AAA fell behind BTC.
  assert.deepEqual(u['2021-03'], [{s: 'BBBUSDT', rank: 1}, {s: 'BTCUSDT', rank: 2}]);
});

test('half-year chunks, holdout from 2025, and read segments per run of months with the replay margins', () => {
  const ch = halfYearChunks('2020-01-01', '2026-12-12', '2025-01-01');
  assert.equal(ch.length, 14);
  assert.deepEqual(ch.map(c => c.id).slice(0, 3), ['2020H1', '2020H2', '2021H1']);
  assert.deepEqual(ch.filter(c => c.holdout).map(c => c.id), ['2025H1', '2025H2', '2026H1', '2026H2']);
  assert.equal(ch[0].start, kstMid('2020-01-01')); assert.equal(ch[0].end, kstMid('2020-07-01'));
  assert.equal(ch.at(-1).toDay, '2026-12-12'); assert.deepEqual(ch.at(-1).months, ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
  const q = periodChunks('2020-01-01', '2026-12-12', '2025-01-01');
  assert.equal(q.length, 28); assert.deepEqual(q.slice(0, 2).map(c => c.id), ['2020Q1', '2020Q2']);
  assert.deepEqual(q[1].months, ['2020-04', '2020-05', '2020-06']); assert.equal(q.filter(c => c.holdout)[0].id, '2025Q1');
  assert.deepEqual(q.at(-1).months, ['2026-10', '2026-11', '2026-12']);
  const universe = {'2020-01': [{s: 'BTCUSDT', rank: 1}, {s: 'AUSDT', rank: 2}], '2020-02': [{s: 'BTCUSDT', rank: 1}], '2020-03': [{s: 'BTCUSDT', rank: 1}, {s: 'AUSDT', rank: 3}]};
  const segs = chunkSegments({...ch[0], months: ['2020-01', '2020-02', '2020-03']}, universe, {readCap: Infinity});
  assert.deepEqual(segs.map(s => [s.symbol, s.from === kstMid(s.from === kstMid('2020-03-01') ? '2020-03-01' : '2020-01-01'), s.to]).map(x => x[0]), ['AUSDT', 'AUSDT', 'BTCUSDT']);
  const btc = segs.find(s => s.symbol === 'BTCUSDT');
  assert.equal(btc.from, kstMid('2020-01-01')); assert.equal(btc.to, kstMid('2020-04-01'));
  assert.equal(btc.readFrom, Math.floor((btc.from - 20 * H) / B) * B - 60 * B); assert.equal(btc.readTo, btc.to + 25 * H);
  assert.deepEqual(btc.ranks, {'2020-01': 1, '2020-02': 1, '2020-03': 1});
  const a = segs.filter(s => s.symbol === 'AUSDT');
  assert.deepEqual(a.map(s => [s.from, s.to]), [[kstMid('2020-01-01'), kstMid('2020-02-01')], [kstMid('2020-03-01'), kstMid('2020-04-01')]]);
  assert.equal(a[1].ranks['2020-03'], 3);
});

test('stage 1 settings: the package first, each value of each dimension alone, detection changes, new filters, a fixed random sample', () => {
  const base = payloadOf().replay, specs = stageOneSpecs(base, {randomSamples: 20, seed: 1, detectVariants: true});
  const B = baselineParams(base);
  assert.equal(specs[0].id, 'base'); assert.deepEqual(specs[0].params, B);
  assert.equal(new Set(specs.map(s => s.id)).size, specs.length);
  for (const [d, vals] of Object.entries(STUDY_DIMS)) for (const v of vals) if (String(v) !== String(B[d])) assert.ok(specs.some(s => s.id === `p:${d}=${v}`), `${d}=${v}`);
  for (const k of Object.keys(DETECT_VARIANTS)) assert.ok(specs.some(s => s.id === `d:${k}` && s.detect === k));
  for (const k of Object.keys(FILTERS)) assert.ok(specs.some(s => s.id === `f:${k}` && s.filters[0] === k && s.type === 'add'));
  assert.equal(specs.find(s => s.id === 'p:euBlock=false').type, 'remove');
  assert.equal(specs.find(s => s.id === 'p:weights=noRsi').type, 'remove');
  assert.equal(specs.find(s => s.id === 'd:zoneOff').type, 'remove');
  assert.ok(specs.filter(s => s.kind === 'random').length >= 19);
  assert.deepEqual(stageOneSpecs(base, {randomSamples: 20, seed: 1, detectVariants: true}).map(s => s.id), specs.map(s => s.id), 'the same list every chunk');
  // v3 (user 2026-12-14 "신호 규칙 시험 빼기"): by default no detection-rule change, everything else the same.
  const v3 = stageOneSpecs(base, {randomSamples: 20, seed: 1});
  assert.ok(!v3.some(s => s.kind === 'detect' || s.detect !== 'base'));
  assert.deepEqual(v3.map(s => s.id), specs.filter(s => s.kind !== 'detect').map(s => s.id));
  const d = detectOf(payloadOf().detect, 'move4');
  assert.equal(d.settings.minMovePct, 4); assert.equal(d.settings.minMoveAtr, payloadOf().detect.settings.minMoveAtr);
  assert.equal(detectOf(payloadOf().detect, 'zoneOff').zoneSignals, false);
  assert.ok(FILTERS.top10.test({rank: 10}) && !FILTERS.top10.test({rank: 11}) && !FILTERS.top10.test({rank: null}));
  assert.ok(!FILTERS.trendOnly.test({withTrend: false}) && FILTERS.trendOnly.test({withTrend: null}));
  assert.ok(!FILTERS.btcAligned.test({direction: 'LONG', btcTrend4h: 'down'}) && FILTERS.btcAligned.test({direction: 'SHORT', btcTrend4h: 'down'}));
  assert.ok(!FILTERS.noWeekend.test({at: kstMid('2026-12-12') + H}) && FILTERS.noWeekend.test({at: kstMid('2026-12-14') + H}));
});

test('daily series, merged and measured: net, trades, wins, PF, closed drawdown by day, worst day and trade; exposure days chained', () => {
  const d0 = kstMid('2024-03-01');
  const rows = [
    {exitAt: d0 + H, net: 10, reason: 'TP'}, {exitAt: d0 + 2 * H, net: -4, reason: 'FINAL_LINE'},
    {exitAt: d0 + D + H, net: -12, reason: 'HOLD'}, {exitAt: d0 + 2 * D + H, net: 3, reason: 'TP'},
    {exitAt: d0 + 3 * D, net: 99, open: true, reason: 'OPEN'},
  ];
  const s = dailySeries(rows);
  assert.deepEqual(s.map(r => r[0]), [dayIndex(d0), dayIndex(d0) + 1, dayIndex(d0) + 2]);
  assert.equal(dayOfIndex(s[0][0]), '2024-03-01');
  assert.deepEqual(s[0], [dayIndex(d0), 6, 2, 1, 10, 4, -4, 1]);
  const m = mergeSeries([s, [[dayIndex(d0) + 1, -1, 1, 0, 0, 1, -1, 0]]]);
  assert.deepEqual(m[1].slice(1, 7), [-13, 2, 0, 0, 13, -12]);
  const x = seriesMetrics(m, 100);
  assert.equal(x.trades, 5); assert.equal(x.netUSD, -4); assert.equal(x.winRatePct, 40);
  assert.equal(x.profitFactor, +(13 / 17).toFixed(2)); assert.equal(x.mddUSD, -13); assert.equal(x.worstDayUSD, -13); assert.equal(x.maxLossUSD, -12); assert.equal(x.finalLines, 1);
  assert.equal(seriesMetrics(m, 100, dayIndex(d0) + 2).netUSD, 3);
  const curve = [{t: d0 + B, eq: 100}, {t: d0 + 2 * B, eq: 95}, {t: d0 + 3 * B, eq: 104}, {t: d0 + D + B, eq: 98}, {t: d0 + D + 2 * B, eq: 101}];
  const cd = curveDayStats(curve, 100);
  assert.deepEqual(cd, [[dayIndex(d0), 4, -5, 4, -5], [dayIndex(d0) + 1, -3, -6, 0, -6]]);
  const e = exposureMetrics(cd, 100, [[dayIndex(d0) + 1, 6]]);
  assert.equal(e.netUSD, 1); assert.equal(e.intradayMddUSD, -6); assert.equal(e.stopDays, 1); assert.equal(e.worstDay.day, '2024-03-02');
  assert.equal(rankCorr([1, 2, 3, 4], [10, 20, 30, 40]), 1); assert.equal(rankCorr([1, 2, 3, 4], [4, 3, 2, 1]), -1);
});

const tableOf = (byYear, hold) => {
  const years = {}, all = {trades: 0, netUSD: 0, mddUSD: 0, worstDayUSD: 0, maxLossUSD: 0};
  for (const [y, n] of Object.entries(byYear)) { years[y] = {netUSD: n, trades: 10, mddUSD: -5, worstDayUSD: -3, maxLossUSD: -2}; all.netUSD += n; all.trades += 10; }
  const train = {netUSD: Object.values(byYear).reduce((a, b) => a + b, 0), trades: 10, mddUSD: -5, worstDayUSD: -3, maxLossUSD: -2};
  return {years, all: {...all, netUSD: all.netUSD + hold.netUSD}, train, holdout: {trades: 5, mddUSD: -5, worstDayUSD: -3, maxLossUSD: -2, ...hold}};
};

test('judgeChange: better in most train years and on the holdout = confirmed; train only; worse; safer; the same trades = SAME', () => {
  const years = [2020, 2021, 2022, 2023, 2024], C = 100;
  const b = tableOf({2020: 10, 2021: 10, 2022: 10, 2023: 10, 2024: 10}, {netUSD: 10});
  const up = tableOf({2020: 12, 2021: 12, 2022: 12, 2023: 12, 2024: 9}, {netUSD: 12});
  assert.equal(judgeChange(up, b, {years, C}).code, 'IMPROVE_CONFIRMED');
  assert.equal(judgeChange(up, b, {years, C}).yearsBetter, 4);
  assert.equal(judgeChange({...up, holdout: {...up.holdout, netUSD: 8}}, b, {years, C}).code, 'TRAIN_ONLY');
  const mixed = tableOf({2020: 12, 2021: 12, 2022: 8, 2023: 8, 2024: 11}, {netUSD: 12});
  assert.equal(judgeChange(mixed, b, {years, C}).code, 'NO_CLEAR_DIFFERENCE', '3 of 5 years is not enough');
  const down = tableOf({2020: 8, 2021: 8, 2022: 8, 2023: 8, 2024: 11}, {netUSD: 8});
  assert.equal(judgeChange(down, b, {years, C}).code, 'WORSE');
  const risky = tableOf({2020: 12, 2021: 12, 2022: 12, 2023: 12, 2024: 12}, {netUSD: 12});
  risky.train.mddUSD = -9;
  assert.equal(judgeChange(risky, b, {years, C}).code, 'NO_CLEAR_DIFFERENCE', 'more net but 80 % more drawdown');
  const safe = tableOf({2020: 10, 2021: 10, 2022: 10, 2023: 10, 2024: 10}, {netUSD: 10, mddUSD: -3, worstDayUSD: -2, maxLossUSD: -1});
  Object.assign(safe.train, {mddUSD: -3, worstDayUSD: -2, maxLossUSD: -1}); safe.all.trades -= 3;
  assert.equal(judgeChange(safe, b, {years, C}).code, 'SAFER');
  assert.equal(judgeChange(b, b, {years, C}).code, 'SAME');
});

test('buildCombos: the best train change of each dimension, one detection change and one filter per group, prefixes and leave-one-out', () => {
  const B = baselineParams(payloadOf().replay);
  const s = (id, kind, dim, value, gain, ok = true) => ({id, kind, dim, value, label: id, trainBetter: ok, trainGain: gain});
  const singles = [s('p:tpNetPct=1', 'param', 'tpNetPct', 1, 0.5), s('p:tpNetPct=1.2', 'param', 'tpNetPct', 1.2, 0.9), s('d:move4', 'detect', 'detect', 'move4', 0.7),
    s('d:move5', 'detect', 'detect', 'move5', 0.6), s('f:noAsia', 'filter', 'filter:noAsia', 'noAsia', 0.4), s('f:noUS', 'filter', 'filter:noUS', 'noUS', 0.3),
    s('f:top20', 'filter', 'filter:top20', 'top20', 0.2), s('p:minScore=65', 'param', 'minScore', 65, 0.8, false), s('c:robust3', 'candidate', null, null, 9)];
  const {parts, combos} = buildCombos(singles, {B});
  assert.deepEqual(parts, ['p:tpNetPct=1.2', 'd:move4', 'f:noAsia', 'f:top20']);
  assert.deepEqual(combos.map(c => c.id), ['x:top2', 'x:top3', 'x:top4', 'x:all-ptpNetPct12', 'x:all-dmove4', 'x:all-fnoAsia', 'x:all-ftop20']);
  const top4 = combos.find(c => c.id === 'x:top4');
  assert.equal(top4.params.tpNetPct, 1.2); assert.equal(top4.detect, 'move4'); assert.deepEqual(top4.filters, ['noAsia', 'top20']);
  assert.equal(top4.params.minScore, B.minScore);
  assert.deepEqual(buildCombos(singles.map(x => ({...x, trainBetter: false})), {B}).combos, []);
});

test('runLongStudy: point-in-time coins, every chunk replayed, combinations from train, holdout and stage 2, resumed from its files', async () => {
  const from = Date.parse('2026-03-01T00:00:00Z'), now = Date.parse('2026-08-10T03:00:00Z');
  const symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT', 'OLDUSDT'];
  const {get} = fakeStudyBinance({symbols, from: from - 40 * D, to: now, settled: ['OLDUSDT'], unknown: ['GONEUSDT']});
  const payload = payloadOf({chunkMonths: 6, startDay: '2026-05-01', holdoutFrom: '2026-07-01', universeSize: 3, randomSamples: 6, gapMs: 0, concurrency: 2, detectVariants: true, part6: false});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lst-'));
  const progress = [];
  const r = await runLongStudy({get, payload, workDir: dir, now, onProgress: p => progress.push(p.phase)});
  assert.equal(r.ok, true); assert.equal(r.version, LONG_STUDY_VERSION);
  assert.deepEqual(r.period, {from: '2026-05-01', to: '2026-08-09', days: 101, chunks: 2});
  // Three by volume a month plus BTC and ETH (already in the three): BTC, ETH, SOL.
  assert.equal(r.universe.everIncluded, 3); assert.equal(r.universe.candidates, 7);
  assert.ok(!get.paths.some(p => p.includes('symbol=XRPUSDT&interval=5m')), 'a coin outside every month list is never read in 5m');
  assert.ok(get.paths.some(p => p.includes('symbol=GONEUSDT&interval=1d')));
  assert.deepEqual(r.chunks.map(c => c.id), ['2026H1', '2026H2']);
  assert.ok(r.signals.records > 50);
  assert.ok(r.base.all.trades > 10);
  assert.deepEqual(r.dayStops.map(d => d.key), ['stop5', 'stop10', 'stop20', 'off']);
  assert.ok(r.singles.length > 50);
  for (const s of r.singles) assert.ok(['IMPROVE_CONFIRMED', 'SAFER', 'TRAIN_ONLY', 'WORSE', 'NO_CLEAR_DIFFERENCE', 'SAME'].includes(s.verdict));
  assert.ok(r.labels['d:move4'] && r.labels['f:top10']);
  const combos = JSON.parse(fs.readFileSync(path.join(dir, 'combos.json'), 'utf8'));
  assert.equal(r.combos.rows.length, combos.combos.length);
  if (combos.combos.length) {
    assert.ok(fs.existsSync(path.join(dir, 'chunk-2026H1-s2.json')), 'stage 2 on the train chunk');
    const row = r.combos.rows[0];
    assert.ok(row.train.trades > 0 && row.holdout.trades > 0);
    assert.ok(row.live.combo.days > 0 && row.live.base.days > 0);
  }
  assert.ok(JSON.stringify(r).length < 300_000);
  assert.ok(progress.includes('UNIVERSE') && progress.includes('READ') && progress.includes('REPLAY'));
  // A second run goes on from the files: no read at all, the same numbers.
  const before = get.stats.requests;
  const again = await runLongStudy({get, payload, workDir: dir, now: now + H});
  assert.equal(get.stats.requests, before);
  assert.deepEqual(again.base, r.base); assert.deepEqual(again.singles, r.singles); assert.deepEqual(again.dayStops, r.dayStops);
  // Bars kept on disk (enough space) serve a chunk read again: same series, no 5m read.
  fs.rmSync(path.join(dir, 'chunk-2026H2.json'));
  const n5 = get.paths.filter(p => p.includes('interval=5m')).length;
  const third = await runLongStudy({get, payload: {...payload, options: {...payload.options, cacheMinFreeBytes: 0}}, workDir: dir, now: now + H});
  assert.equal(get.paths.filter(p => p.includes('interval=5m')).length, n5);
  assert.deepEqual(third.base, r.base);
});

test('runLongStudy stops at a safe point when asked (the nightly window) and a new run goes on from the saved chunks', async () => {
  const from = Date.parse('2026-03-01T00:00:00Z'), now = Date.parse('2026-08-10T03:00:00Z');
  const {get} = fakeStudyBinance({symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'], from: from - 40 * D, to: now});
  const payload = payloadOf({chunkMonths: 6, startDay: '2026-05-01', holdoutFrom: '2026-07-01', universeSize: 2, randomSamples: 2, gapMs: 0, part6: false});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-'));
  let reads = 0;
  await assert.rejects(runLongStudy({get, payload, workDir: dir, now, onProgress: p => { if (p.phase === 'READ') reads++; }, shouldPause: () => reads >= 1 && fs.existsSync(path.join(dir, 'chunk-2026H1.json'))}), e => e.code === 'PAUSE');
  assert.ok(fs.existsSync(path.join(dir, 'chunk-2026H1.json')) && !fs.existsSync(path.join(dir, 'chunk-2026H2.json')));
  const r = await runLongStudy({get, payload, workDir: dir, now});
  assert.equal(r.ok, true); assert.deepEqual(r.chunks.map(c => c.id), ['2026H1', '2026H2']);
});

test('LongStudyJob: a niced child once per version; a pause or a restart is no try, a failure is; the bar cache goes when done', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsj-'));
  let t = Date.parse('2026-12-12T13:00:00Z'); // 22:00 KST
  const spawned = [], prio = [];
  const fakeSpawn = (cmd, args) => { const c = new EventEmitter(); c.pid = 4343; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {}; spawned.push({cmd, args, c}); return c; };
  let busyNow = false;
  const mk = (o = {}) => new LongStudyJob({directory: dir, payload: () => payloadOf(), spawn: fakeSpawn, now: () => t, setPriority: (pid, p) => prio.push([pid, p]), busy: () => busyNow, ...o});
  const job = mk();
  assert.equal(job.status().status, 'NONE');
  assert.equal(job.tick().started, true);
  assert.deepEqual(prio, [[4343, 19]]);
  assert.ok(spawned[0].args[0].startsWith('--max-old-space-size='));
  assert.ok(spawned[0].args[1].endsWith(path.join('scripts', 'long-study.mjs')));
  assert.equal(spawned[0].args[4], path.join(dir, 'long-study'));
  const input = JSON.parse(fs.readFileSync(path.join(dir, 'long-study-input.json'), 'utf8'));
  assert.deepEqual(input.replay.steps, [2, 2, 4, 6]);
  assert.doesNotMatch(JSON.stringify(input), /secret|apiKey|API_KEY/i);
  assert.equal(job.tick().reason, 'RUNNING');
  spawned[0].c.stdout.emit('data', '{"phase":"READ","chunk":"2021H1","index":3,"of":32}\n');
  assert.equal(job.status().progress.chunk, '2021H1');
  // The nightly backtest starts: the job asks the child to stop at a safe point through the flag file.
  const flag = path.join(dir, 'long-study', LONG_STUDY_PAUSE_FILE);
  assert.ok(!fs.existsSync(flag));
  busyNow = true;
  assert.equal(job.tick().reason, 'PAUSING'); assert.ok(fs.existsSync(flag), 'pause flag written');
  // The other job ends before the child stops (it only stops between chunks): the flag is taken back, the child goes on.
  busyNow = false; assert.equal(job.tick().reason, 'RUNNING'); assert.ok(!fs.existsSync(flag), 'stale pause flag cleared');
  busyNow = true; assert.equal(job.tick().reason, 'PAUSING'); assert.ok(fs.existsSync(flag));
  spawned[0].c.emit('exit', PAUSE_EXIT_CODE, null);
  assert.equal(job.status().status, 'PAUSED'); assert.equal(job.status().attempts, 0);
  assert.equal(job.tick().reason, 'OTHER_JOB');
  // No fixed night window: at 03:00 KST it starts again as soon as the other job has finished, with the flag cleared.
  busyNow = false; t = Date.parse('2026-12-12T18:00:00Z');
  assert.equal(job.tick().started, true); assert.ok(!fs.existsSync(flag), 'pause flag cleared');
  spawned[1].c.emit('exit', null, 'SIGTERM');
  assert.equal(job.status().status, 'INTERRUPTED'); assert.equal(job.status().attempts, 0);
  assert.equal(job.tick().started, true);
  spawned[2].c.stderr.emit('data', 'RangeError: oops\n');
  spawned[2].c.emit('exit', 1, null);
  assert.equal(job.status().status, 'FAILED'); assert.equal(job.status().attempts, 1); assert.match(job.status().error, /oops/);
  assert.equal(job.tick().started, true);
  fs.mkdirSync(path.join(dir, 'long-study', 'cache', '2020H1'), {recursive: true});
  fs.writeFileSync(path.join(dir, 'long-study', 'chunk-2020H1.json'), '{}');
  fs.writeFileSync(path.join(dir, 'long-study-output.json'), JSON.stringify({ok: true, version: LONG_STUDY_VERSION, period: {from: '2020-01-01', to: '2026-12-12'}}));
  let done = null; job.onDone = s => { done = s; };
  spawned[3].c.emit('exit', 0, null);
  assert.equal(done.status, 'DONE'); assert.equal(job.status().result.period.from, '2020-01-01'); assert.equal(job.status().runs, 4);
  assert.ok(!fs.existsSync(path.join(dir, 'long-study', 'cache')), 'bar cache removed');
  assert.ok(fs.existsSync(path.join(dir, 'long-study', 'chunk-2020H1.json')), 'chunk results kept');
  assert.equal(job.tick().reason, 'DONE');
  // Kept across a restart; a run cut by a restart reads INTERRUPTED.
  assert.equal(mk().status().status, 'DONE');
  const st = JSON.parse(fs.readFileSync(path.join(dir, LONG_STUDY_FILE), 'utf8'));
  fs.writeFileSync(path.join(dir, LONG_STUDY_FILE), JSON.stringify({...st, status: 'RUNNING', result: null}));
  assert.equal(mk().status().status, 'INTERRUPTED');
  fs.writeFileSync(path.join(dir, LONG_STUDY_FILE), JSON.stringify({version: LONG_STUDY_VERSION, status: 'FAILED', attempts: 3}));
  assert.equal(mk().tick().reason, 'MAX_ATTEMPTS');
  assert.equal(mk({enabled: false}).tick().reason, 'OFF');
  fs.writeFileSync(path.join(dir, LONG_STUDY_FILE), JSON.stringify({version: LONG_STUDY_VERSION, status: 'PAUSED', attempts: 0}));
  assert.equal(mk({busy: () => true}).tick().reason, 'OTHER_JOB', 'never beside the one-year replay');
  // An older version starts over: its work folder goes.
  fs.writeFileSync(path.join(dir, LONG_STUDY_FILE), JSON.stringify({version: LONG_STUDY_VERSION - 1, status: 'DONE', result: {ok: true}}));
  const old = mk();
  assert.equal(old.status().result, null); assert.equal(old.tick().started, true);
  assert.ok(!fs.existsSync(path.join(dir, 'long-study', 'chunk-2020H1.json')));
});

test('the child script writes {ok:false, error} when it cannot run (no network used)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lss-'));
  const input = path.join(dir, 'in.json'), output = path.join(dir, 'out.json');
  fs.writeFileSync(input, JSON.stringify({options: {}}));
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'scripts', 'long-study.mjs'), input, output, path.join(dir, 'work')], {encoding: 'utf8', timeout: 60_000});
  assert.equal(r.status, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), {ok: false, error: 'REPLAY_CONFIG_MISSING'});
});

test('a chunk restarted mid-replay (a deploy) goes on from its saved settings and ends with the same numbers', async () => {
  const from = Date.parse('2026-03-01T00:00:00Z'), now = Date.parse('2026-08-10T03:00:00Z');
  const {get} = fakeStudyBinance({symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'], from: from - 40 * D, to: now});
  const payload = payloadOf({chunkMonths: 6, startDay: '2026-05-01', holdoutFrom: '2026-07-01', universeSize: 2, randomSamples: 4, gapMs: 0, checkpointMs: 0, detectPart: false});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsc-'));
  const r = await runLongStudy({get, payload, workDir: dir, now});
  const f = path.join(dir, 'chunk-2026H1.json'), whole = JSON.parse(fs.readFileSync(f, 'utf8'));
  const cache = path.join(dir, 'cache', '2026H1');
  const parts = fs.readdirSync(cache).filter(n => n.startsWith('partial-'));
  assert.ok(parts.length >= 1, 'the finished settings are saved beside the bars');
  // As if the server restarted halfway: the chunk file not written yet, half of the settings saved.
  const pf = parts.map(n => path.join(cache, n)).find(p => JSON.parse(fs.readFileSync(p, 'utf8')).series.base);
  const part = JSON.parse(fs.readFileSync(pf, 'utf8'));
  const ids = Object.keys(part.series), keep = ids.slice(0, Math.ceil(ids.length / 2));
  part.series = Object.fromEntries(keep.map(id => [id, part.series[id]]));
  const mark = keep.at(-1), marked = [[0, 1, 2, 3, 4, 5, 6, 7]];
  part.series[mark] = marked; // shows that the saved setting is taken as it is, not replayed again
  fs.writeFileSync(pf, JSON.stringify(part));
  fs.rmSync(f); fs.rmSync(path.join(dir, 'chunk-2026H1-s2.json'), {force: true});
  const again = await runLongStudy({get, payload, workDir: dir, now: now + H});
  const redo = JSON.parse(fs.readFileSync(f, 'utf8'));
  const strip = o => JSON.stringify(o, (k, v) => (k === 'ms' || k === 'replays' ? undefined : v));
  assert.deepEqual(redo.series[mark], marked);
  redo.series[mark] = whole.series[mark];
  assert.equal(strip(redo), strip(whole));
  assert.ok(again.ok);
});

test('replaySpacing: an ATR worked out once (sig.atr1hPct) gives the same spacing as reading the bars again; null = no ATR', () => {
  const cfg = ladderReplayConfig(gateCfg(), {name: 'gate'});
  const t0 = Date.parse('2026-05-01T00:00:00Z');
  let p = 100;
  const bars = Array.from({length: 400}, (_, i) => { const o = p; p = p * (1 + Math.sin(i / 7) * 0.004); return {t: t0 + i * B, o, h: Math.max(o, p) * 1.002, l: Math.min(o, p) * 0.998, c: p, v: 1}; });
  const sig = {at: t0 + 300 * B, symbol: 'SOLUSDT', direction: 'LONG'};
  const lev = cfg.leverage || 10;
  const plain = replaySpacing(sig, bars, cfg, lev);
  assert.equal(plain.source, 'ATR_BARS');
  assert.deepEqual(replaySpacing({...sig, atr1hPct: atr1hFromBars(bars, sig.at)}, bars, cfg, lev), plain);
  assert.notEqual(replaySpacing({...sig, atr1hPct: null}, bars, cfg, lev).source, 'ATR_BARS');
});

test('studyStillPending: the Gate one-year check waits until the multi-year study is done or has given up',async()=>{
 const {studyStillPending}=await import('../long_study.mjs');
 assert.equal(studyStillPending({enabled:true,status:'RUNNING',attempts:1}),true);
 assert.equal(studyStillPending({enabled:true,status:'NONE',attempts:0}),true);
 assert.equal(studyStillPending({enabled:true,status:'PAUSED',attempts:1}),true);
 assert.equal(studyStillPending({enabled:true,status:'INTERRUPTED',attempts:2}),true);
 assert.equal(studyStillPending({enabled:true,status:'FAILED',attempts:1}),true);
 assert.equal(studyStillPending({enabled:true,status:'FAILED',attempts:3}),false);
 assert.equal(studyStillPending({enabled:true,status:'DONE',attempts:1}),false);
 assert.equal(studyStillPending({enabled:false,status:'NONE'}),false);
 assert.equal(studyStillPending(null),false);
});

test('v3 defaults: two years (train 2025, holdout 2026), quarters, detection-rule changes in part 2', () => {
  assert.equal(LONG_STUDY_VERSION, 3);
  assert.equal(LONG_STUDY_DEFAULTS.startDay, '2025-01-01');
  assert.equal(LONG_STUDY_DEFAULTS.holdoutFrom, '2026-01-01');
  assert.equal(LONG_STUDY_DEFAULTS.detectVariants, false);
  assert.equal(LONG_STUDY_DEFAULTS.detectPart, true, 'the 21 detection-rule changes run as part 2');
  const q = periodChunks(LONG_STUDY_DEFAULTS.startDay, '2026-12-13');
  assert.equal(q.length, 8);
  assert.deepEqual(q.filter(c => !c.holdout).map(c => c.id), ['2025Q1', '2025Q2', '2025Q3', '2025Q4']);
  assert.deepEqual(q.filter(c => c.holdout).map(c => c.id), ['2026Q1', '2026Q2', '2026Q3', '2026Q4']);
});

test('v3 in two parts: part 1 without detection-rule changes is saved and shown first, part 2 adds the 21 changes on the same quarters', async () => {
  const from = Date.parse('2026-03-01T00:00:00Z'), now = Date.parse('2026-08-10T03:00:00Z');
  const {get} = fakeStudyBinance({symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'], from: from - 40 * D, to: now});
  const payload = payloadOf({chunkMonths: 6, startDay: '2026-05-01', holdoutFrom: '2026-07-01', universeSize: 2, randomSamples: 2, gapMs: 0, part6: false});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ls2-'));
  const progress = [];
  const r = await runLongStudy({get, payload, workDir: dir, now, onProgress: p => progress.push(p)});
  const p1 = JSON.parse(fs.readFileSync(path.join(dir, LONG_STUDY_PART1_FILE), 'utf8'));
  assert.equal(p1.ok, true); assert.equal(p1.part, 1);
  assert.ok(!p1.singles.some(s => s.kind === 'detect'), 'part 1 has no detection-rule change');
  const i1 = progress.findIndex(p => p.phase === 'PART1_DONE');
  assert.ok(i1 > 0 && progress.slice(i1 + 1).some(p => p.part === 2 && p.phase === 'READ'), 'part 2 reads after part 1 is out');
  assert.equal(r.ok, true); assert.equal(r.part, 2);
  const det = r.singles.filter(s => s.kind === 'detect');
  assert.equal(det.length, Object.keys(DETECT_VARIANTS).length);
  // The held-score settings (user 2026-12-15 "2부에 넣어줘") ride along in part 2, reported on their own.
  const held = r.singles.filter(s => s.kind === 'hold');
  assert.deepEqual(held.map(s => s.id), ['h:score70-adds', 'h:score70-close']);
  assert.deepEqual(r.heldScore.settings.map(s => s.id), held.map(s => s.id));
  assert.equal(r.labels['h:score70-adds'], '보유 중 점수 70 아래면 추매 중단');
  assert.ok(held.every(s => s.all && Number.isFinite(s.all.trades)));
  assert.ok(!p1.singles.some(s => s.kind === 'hold'), 'not in part 1');
  // The 4H / 1D zone-add settings (user 2026-12-16 "진행해") ride along in part 2 too, reported on their own.
  const zone = r.singles.filter(s => s.kind === 'zone');
  assert.deepEqual(zone.map(s => s.id), ['z:zone-4h1d', 'z:zone-4h1d-same']);
  assert.deepEqual(r.zoneAdd.settings.map(s => s.id), zone.map(s => s.id));
  assert.ok(zone.every(s => s.all && Number.isFinite(s.all.trades)));
  assert.ok(!p1.singles.some(s => s.kind === 'zone'), 'not in part 1');
  assert.equal(r.detectPart.settings, det.length + held.length + zone.length);
  assert.deepEqual(r.detectPart.base.all, p1.base.all, 'the live rules give the same numbers in both parts');
  assert.deepEqual(r.base, p1.base); assert.deepEqual(r.dayStops, p1.dayStops);
  for (const s of p1.singles) assert.ok(r.singles.some(x => x.id === s.id));
  assert.ok(fs.existsSync(path.join(dir, 'chunk-2026H1-d.json')) && fs.existsSync(path.join(dir, 'chunk-2026H2-d.json')));
  // Part 2 restarted (a deploy): goes on from its saved quarters, no read.
  fs.rmSync(path.join(dir, 'chunk-2026H2-d.json'));
  const before = get.paths.filter(p => p.includes('interval=5m')).length;
  const again = await runLongStudy({get, payload, workDir: dir, now: now + H});
  assert.equal(get.paths.filter(p => p.includes('interval=5m')).length, before, 'bars from the cache');
  assert.deepEqual(again.singles.filter(s => s.kind === 'detect').map(s => s.id), det.map(s => s.id));
  // A quarter saved before the held-score settings joined part 2: only they are replayed on it, with the same numbers.
  const f1 = path.join(dir, 'chunk-2026H1-d.json'), c1 = JSON.parse(fs.readFileSync(f1, 'utf8'));
  for (const id of ['h:score70-adds', 'h:score70-close', 'z:zone-4h1d']) delete c1.series[id];
  fs.writeFileSync(f1, JSON.stringify(c1));
  const third = await runLongStudy({get, payload, workDir: dir, now: now + 2 * H});
  assert.deepEqual(third.heldScore, again.heldScore);
  assert.deepEqual(third.zoneAdd, again.zoneAdd);
  assert.deepEqual(third.singles.filter(s => s.kind === 'detect'), again.singles.filter(s => s.kind === 'detect'));
  assert.ok(JSON.parse(fs.readFileSync(f1, 'utf8')).series['h:score70-close'], 'saved with the quarter');
});

test('the concurrency / sizing grid runs after part 1 and before part 2, resumes from its quarters and is shown while it runs', async () => {
  const from = Date.parse('2026-03-01T00:00:00Z'), now = Date.parse('2026-08-10T03:00:00Z');
  const {get} = fakeStudyBinance({symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'], from: from - 40 * D, to: now});
  const payload = payloadOf({chunkMonths: 6, startDay: '2026-05-01', holdoutFrom: '2026-07-01', universeSize: 2, randomSamples: 2, gapMs: 0, part6: false});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsg-'));
  const progress = [];
  const r = await runLongStudy({get, payload, workDir: dir, now, onProgress: p => progress.push(p)});
  const i1 = progress.findIndex(p => p.phase === 'PART1_DONE'), ig = progress.findIndex(p => p.phase === 'GRID_DONE');
  const i2 = progress.findIndex(p => p.part === 2);
  assert.ok(i1 > 0 && ig > i1 && i2 > ig, 'part 1, then the grid, then part 2');
  const g = JSON.parse(fs.readFileSync(path.join(dir, LONG_STUDY_GRID_FILE), 'utf8'));
  assert.equal(g.ok, true); assert.equal(g.done, 2); assert.deepEqual(g.quartersDone, ['2026H1', '2026H2']);
  assert.deepEqual(r.slotGrid, g, 'kept in the final report');
  const base = g.rows.find(x => x.id === 'base'), same = g.rows.find(x => x.id === 'g:3/2s3x100');
  assert.deepEqual(same.all, base.all, 'the grid pick of the live limits = the package');
  assert.equal(same.taken, base.taken); assert.ok(base.replayed >= base.taken && base.skipped === base.replayed - base.taken);
  assert.ok(g.rows.length > 200 && g.rows.every(x => x.all && Number.isFinite(x.all.trades)));
  assert.ok(g.rows.some(x => x.id === 'g:steps224|4/3') && g.rows.some(x => x.id === 'g:size50'));
  assert.deepEqual(g.budget.map(b => b.key), ['live', 'budget10', 'budget10live', 'budget15', 'budget15live', 'budget25', 'budget25live', 'budget40', 'budget40live', 'best', 'best4L2S2']);
  assert.ok(g.budget.every(b => Number.isFinite(b.intradayMddPct) && b.years['2026']));
  assert.ok(fs.existsSync(path.join(dir, 'chunk-2026H1-g.json')));
  // A restart: the grid's quarters come from their files (no replay of the grid), same report.
  const progress2 = [];
  const again = await runLongStudy({get, payload, workDir: dir, now: now + H, onProgress: p => progress2.push(p)});
  assert.ok(!progress2.some(p => p.part === 'grid' && p.phase === 'REPLAY'));
  assert.deepEqual(again.slotGrid.rows, g.rows);
  // The hold-time settings are in the grid's table, and a quarter saved before they joined gets only them replayed.
  const holds = g.rows.filter(x => x.group === 'hold');
  assert.ok(holds.length >= 20 && holds.some(x => x.id === 'g:hold480') && holds.some(x => x.id === 'g:full0') && holds.some(x => x.id === 'g:runner60'));
  assert.ok(holds.some(x => JSON.stringify(x.all) !== JSON.stringify(base.all)), 'a hold cap changes the result');
  const fg = path.join(dir, 'chunk-2026H1-g.json'), cg = JSON.parse(fs.readFileSync(fg, 'utf8'));
  const combos = g.rows.filter(x => x.group === 'combo');
  assert.ok(combos.some(x => x.id === 'c:all3') && combos.some(x => x.id === 'c:all3|4/2s3'));
  assert.ok(combos.some(x => JSON.stringify(x.all) !== JSON.stringify(base.all)), 'a combination changes the result');
  // The long-size settings and the best combination's day-stop runs (2026-12-16) join a saved quarter the same way.
  const sides = g.rows.filter(x => x.group === 'sideSize');
  assert.ok(sides.some(x => x.id === 's:L150') && sides.some(x => x.id === 's:shortOnly'));
  assert.ok(combos.some(x => x.id === 'c:best|4/3L2S2') && combos.some(x => x.id === 'c:best+L100S100') && combos.some(x => x.id === 'c:best+S75') && combos.some(x => x.id === 'c:best+L125S100'));
  const bestStop = g.budget.find(b => b.key === 'best');
  assert.notDeepEqual(bestStop, {...g.budget.find(b => b.key === 'live'), key: 'best', label: bestStop.label}, 'the best combination is replayed, not the package');
  for (const x of [...holds, ...combos, ...sides]) { delete cg.series[x.id]; delete cg.picked[x.id]; }
  delete cg.exposure['b:best']; delete cg.exposure['b:best4L2S2']; delete cg.stopDays['b:best']; delete cg.stopDays['b:best4L2S2'];
  fs.writeFileSync(fg, JSON.stringify(cg));
  const progress3 = [];
  const filled = await runLongStudy({get, payload, workDir: dir, now: now + 2 * H, onProgress: p => progress3.push(p)});
  assert.ok(progress3.some(p => p.part === 'grid' && p.phase === 'REPLAY'), 'the missing settings replayed');
  assert.deepEqual(filled.slotGrid.rows, g.rows);
  assert.deepEqual(filled.slotGrid.budget, g.budget, 'the day-stop runs filled to the same numbers');
  assert.ok(JSON.parse(fs.readFileSync(fg, 'utf8')).series['g:runner60'], 'saved with the quarter');
  assert.ok(JSON.parse(fs.readFileSync(fg, 'utf8')).series['c:all3|4/2s3'], 'a combination\'s own cap rule saved too');
  // A grid row missing while its setting is saved (c:best|4/3L2S2 on c:all3+hold360, 2026-12-16) is filled too.
  const cg2 = JSON.parse(fs.readFileSync(fg, 'utf8'));
  assert.ok(cg2.series['c:all3+hold360']);
  delete cg2.series['c:best|4/3L2S2']; delete cg2.series['c:best+S75|4/3L2S2']; fs.writeFileSync(fg, JSON.stringify(cg2));
  const refilled = await runLongStudy({get, payload, workDir: dir, now: now + 3 * H, onProgress: () => {}});
  assert.deepEqual(refilled.slotGrid.rows, g.rows, 'grid row refilled to the same numbers');
  assert.ok(JSON.parse(fs.readFileSync(fg, 'utf8')).series['c:best|4/3L2S2'] && g.rows.some(x => x.id === 'c:best+S75|4/3L2S2'));
  // Off: no grid.
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'lsg2-'));
  const off = await runLongStudy({get, payload: {...payload, options: {...payload.options, slotGrid: false}}, workDir: dir2, now});
  assert.equal(off.slotGrid, undefined);
});

test('LongStudyJob shows part 1 while part 2 runs, and not once the study is done', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsq-'));
  const spawned = [];
  const fakeSpawn = () => { const c = new EventEmitter(); c.pid = 4344; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {}; spawned.push(c); return c; };
  const job = new LongStudyJob({directory: dir, payload: {replay: {steps: [1]}}, spawn: fakeSpawn, setPriority: () => {}});
  assert.equal(job.tick().started, true);
  assert.equal(job.status().part1, null); assert.equal(job.status().slotGrid, null);
  fs.writeFileSync(path.join(dir, LONG_STUDY_DIR, LONG_STUDY_GRID_FILE), JSON.stringify({ok: true, done: 1}));
  assert.deepEqual(job.status().slotGrid, {ok: true, done: 1});
  fs.writeFileSync(path.join(dir, LONG_STUDY_DIR, LONG_STUDY_PART1_FILE), JSON.stringify({ok: true, part: 1, base: {x: 1}}));
  assert.deepEqual(job.status().part1, {ok: true, part: 1, base: {x: 1}});
  fs.writeFileSync(path.join(dir, 'long-study-output.json'), JSON.stringify({ok: true, part: 2}));
  spawned[0].emit('exit', 0, null);
  assert.equal(job.status().status, 'DONE'); assert.equal(job.status().part1, null);
});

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
