// Long backtest of the Gate.io real-account scalp (long_backtest.mjs, user 2026-12-12 22:15 KST): replay only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {spawnSync} from 'node:child_process';
import {
  CompactBars, barColumns, readKlines, binanceGet, trendReader, replayNetRR, detectSymbolSignals, btcDayConditions,
  daySetMetrics, realizedDayLows, periodQuarters, judgeDayStops, pickUniverse, runLongBacktest, LongBacktestJob,
  LONG_BACKTEST_VERSION, LONG_BACKTEST_FILE, kstDay, kstMidnight,
} from '../long_backtest.mjs';
import {PackedBars, defaultReplayPackages, runExposureReplay, ladderReplayConfig} from '../daily_backtest.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {SCALP_LIVE_CONFIRM_TOKEN} from '../scalp_executor.mjs';
import {fakeBinance, synthetic5m, aggregate} from './fixtures/long_backtest_synthetic.mjs';

const M = 60_000, H = 3_600_000, D = 86_400_000, B = 5 * M;
const gateCfg = () => scalpGateExecConfig({SCALP_GATE_MODE: 'LIVE', SCALP_GATE_CONFIRM: SCALP_LIVE_CONFIRM_TOKEN});
const payloadOf = (options = {}) => {
  const c = gateCfg();
  return {replay: ladderReplayConfig(c, {name: 'gate'}), detect: {settings: c.settings, zoneSignals: c.zoneSignals, zoneMinMovePct: c.zoneMinMovePct}, currentDayStopPct: 10, options};
};

test('CompactBars reads the same bars as PackedBars (times exact, prices to float32)', () => {
  const list = [];
  for (let i = 0; i < 500; i++) list.push({t: 1e12 + i * B, o: 0.0528 + i * 1e-5, h: 0.053 + i * 1e-5, l: 0.0526 + i * 1e-5, c: 0.0529 + i * 1e-5});
  const p = new PackedBars(list), cols = barColumns(4);
  for (const b of list) cols.push([b.t, b.o, b.h, b.l, b.c, 1]);
  const c = CompactBars.fromColumns(cols, cols.n);
  assert.equal(c.length, 500); assert.equal(c.firstT, p.firstT); assert.equal(c.lastT, p.lastT);
  for (const t of [0, 1e12, 1e12 + 3 * B, 1e12 + 3 * B + 1, 2e12]) assert.equal(c.indexAtOrAfter(t), p.indexAtOrAfter(t));
  const a = c.bars(10, 20), b = p.bars(10, 20);
  assert.equal(a.length, 10);
  for (let i = 0; i < 10; i++) { assert.equal(a[i].t, b[i].t); for (const k of ['o', 'h', 'l', 'c']) assert.ok(Math.abs(a[i][k] / b[i][k] - 1) < 1e-6); }
});

test('readKlines pages through startTime / limit and stops at the end; binanceGet paces, waits on 429 and stops on 418', async () => {
  const rows = synthetic5m('ETHUSDT', 0, 50 * B);
  const urls = [];
  const get = async p => { urls.push(p); const q = new URL('https://x' + p).searchParams; return rows.filter(r => r[0] >= +q.get('startTime') && r[0] <= +q.get('endTime')).slice(0, +q.get('limit')); };
  const out = await readKlines(get, 'ETHUSDT', '5m', 0, 50 * B, {limit: 20});
  assert.equal(out.length, 50); assert.deepEqual(out.map(r => r[0]), rows.map(r => r[0]));
  assert.equal(urls.length, 3);
  let t = 0; const slept = [];
  const seq = [{status: 429, headers: {get: () => '2'}}, {status: 200, ok: true, json: async () => [1]}, {status: 418}];
  const g = binanceGet({fetchFn: async () => seq.shift(), gapMs: 1000, now: () => t, sleep: async ms => { slept.push(ms); t += ms; }});
  assert.deepEqual(await g('/a'), [1]);
  assert.ok(slept.includes(2000), 'Retry-After waited');
  await assert.rejects(g('/b'), e => e.code === 'HTTP_418');
  assert.equal(g.stats.waits429, 1);
});

test('signals: the executor detection on the 60 closed candles, the zone floor, the next open, 4H trends and net RR', () => {
  const rows = synthetic5m('ETHUSDT', 0, 600 * B), cols = barColumns(8);
  for (const r of rows) cols.push(r);
  const c = gateCfg(), h4 = aggregate(rows, '4h');
  const sig = detectSymbolSignals({symbol: 'ETHUSDT', cols, from: 0, to: 600 * B, detect: {settings: c.settings, zoneSignals: true, zoneMinMovePct: 2.5}, trendAt: trendReader(h4)});
  assert.equal(sig.length, 4);
  for (const s of sig) {
    const i = rows.findIndex(r => r[0] + B === s.at);
    assert.ok(i > 0); assert.equal(s.plan.entry, rows[i + 1][1]); assert.equal(s.direction, 'LONG');
    assert.ok(s.evidence.movePct >= 2.5); assert.ok(Number.isFinite(s.plan.netRR));
    assert.equal(s.trend4h, null, 'fewer than 200 closed 4H candles: no trend');
  }
  // Entry beyond the stop: skipped; targets behind the entry shift up the Fibonacci ladder, else 0.
  assert.equal(replayNetRR({direction: 'LONG', stop: 101, targets: [105], evidence: {extreme: 100, origin: 110}}, 100), null);
  assert.ok(replayNetRR({direction: 'LONG', stop: 99, targets: [99.5, 100.2, 104], evidence: {extreme: 99.5, origin: 110}}, 100) > 0);
  assert.equal(replayNetRR({direction: 'SHORT', stop: 112, targets: [111], evidence: {extreme: 111, origin: 100}}, 99), 0);
});

test('market conditions per KST day from BTC 1H: trend over 30 days, crash and pump days', () => {
  const rows = [];
  let px = 100;
  const start = Date.parse('2026-01-01T00:00:00Z') - 9 * H;
  for (let d = 0; d < 80; d++) {
    const f = d < 40 ? 1.004 : d === 50 ? 0.93 : d === 60 ? 1.06 : 0.994;
    for (let h = 0; h < 24; h++) { const o = px; px = o * Math.pow(f, 1 / 24); rows.push([start + d * D + h * H, o, Math.max(o, px), Math.min(o, px), px, 1, start + d * D + (h + 1) * H - 1]); }
  }
  const c = btcDayConditions(rows, {fromDay: '2026-01-31', toDay: '2026-03-21'});
  const by = Object.fromEntries(c.map(x => [x.day, x]));
  assert.equal(by['2026-02-09'].trend, 'UP');
  assert.equal(by['2026-02-20'].event, 'CRASH');
  assert.equal(by['2026-03-02'].event, 'PUMP');
  assert.equal(by['2026-03-21'].trend, 'DOWN');
  assert.ok(c.some(x => x.trend === 'RANGE'));
  assert.equal(by['2026-02-21'].event, null);
});

// The day stop rule of runExposureReplay (scalp_executor #liveDayStop): closed trades of the KST day down by X % -> no new entry that day.
const T0 = Date.parse('2026-12-07T01:00:00Z'); // 10:00 KST; the next KST midnight is T0 + 14 h
const sig = (symbol, at) => ({symbol, direction: 'LONG', at, entry: 100, leverage: 10, spacingPct: 3, spacingSource: 'TEST', sizeMult: 1, score: 82, grade: 'A'});
const bar = (t, o, h, l, c) => ({t, o, h, l, c});
const flat = (t0, px = 100, n = 12 * 30, out = []) => { for (let i = 0; i < n; i++) out.push(bar(t0 + i * B, px, px + 0.05, px - 0.05, px)); return out; };
const crash = t0 => flat(t0 + 5 * B, 80, 12 * 30, [bar(t0, 100, 100.05, 99.95, 100), bar(t0 + B, 100, 100.05, 96.95, 97.5), bar(t0 + 2 * B, 97.5, 97.55, 94.05, 96), bar(t0 + 3 * B, 96, 96.05, 91, 93.5), bar(t0 + 4 * B, 93.5, 93.5, 80, 80)]);
test('day stop: a loss closed today holds the later entries of that KST day only; a limit never reached changes nothing', () => {
  const cfg = defaultReplayPackages().live;
  const bars = new Map([['AAA', crash(T0)], ['BBB', flat(T0)], ['CCC', flat(T0 + 15 * H)]]);
  const signals = [sig('AAA', T0), sig('BBB', T0 + 2 * H), sig('CCC', T0 + 16 * H)];
  const run = rule => runExposureReplay(signals, bars, cfg, {rule, capitalUSD: 312.5, now: T0 + 60 * H});
  const off = run({}), on = run({dayStopPct: 1}), never = run({dayStopPct: 99}), cap = run({dayStopPct: 1, dayStopBase: 'CAPITAL'});
  assert.deepEqual(off.rows.map(r => r.symbol), ['AAA', 'BBB', 'CCC']);
  assert.ok(off.rows[0].net < -3.125, 'the crash closes at a loss over 1 %');
  assert.deepEqual(on.rows.map(r => r.symbol), ['AAA', 'CCC']);
  assert.equal(on.skipped.ALT_DAY_STOP, 1);
  assert.deepEqual(on.stopDays.map(d => d.day), ['2026-12-07']);
  assert.deepEqual(cap.rows.map(r => r.symbol), ['AAA', 'CCC']);
  assert.deepEqual(never.rows.map(r => [r.symbol, r.net]), off.rows.map(r => [r.symbol, r.net]));
  assert.equal(off.stopDays, undefined, 'no stop rule, no stopDays field (the nightly report unchanged)');
});

test('metrics: day sets, realized day lows, quarters, the judge', () => {
  const C = 100;
  const days = ['2026-01-01', '2026-01-02', '2026-01-03'].map((day, i) => ({day, changeUSD: [5, -12, 3][i]}));
  const rows = [{at: Date.parse('2026-01-01T03:00:00Z'), exitAt: Date.parse('2026-01-01T04:00:00Z'), net: 5}, {at: Date.parse('2026-01-02T03:00:00Z'), exitAt: Date.parse('2026-01-02T04:00:00Z'), net: -8},
    {at: Date.parse('2026-01-02T05:00:00Z'), exitAt: Date.parse('2026-01-02T06:00:00Z'), net: -4}, {at: Date.parse('2026-01-02T07:00:00Z'), exitAt: Date.parse('2026-01-02T08:00:00Z'), net: 2}];
  const m = daySetMetrics(rows, days, new Set(['2026-01-01', '2026-01-02']), C);
  assert.equal(m.trades, 4); assert.equal(m.wins, 2); assert.equal(m.netUSD, -5); assert.equal(m.mddPct, -12); assert.equal(m.worstDay.day, '2026-01-02'); assert.equal(m.lossDays10, 1);
  const low = realizedDayLows(rows, C);
  assert.deepEqual(low.worst.map(d => [d.day, d.lowPct]), [['2026-01-02', -12]]); assert.equal(low.reached10, 1); assert.equal(low.reached20, 0);
  const q = periodQuarters('2026-01-01', '2026-12-31');
  assert.equal(q.length, 4); assert.equal(q[0].fromDay, '2026-01-01'); assert.equal(q.at(-1).toDay, '2026-12-31');
  assert.equal(q.reduce((a, x) => a + (x.end - x.start) / D, 0), 365);
  const row = (pct, net, dd, worst, trades = 10) => ({key: pct === null ? 'off' : 'stop' + pct, pct, overall: {trades, netUSD: net, intradayMddUSD: dd, worstDay: {pct: worst}}});
  assert.equal(judgeDayStops([row(10, 50, -10, -3), row(20, 50, -10, -3), row(null, 50, -10, -3)]).code, 'SAME');
  const j = judgeDayStops([row(10, 40, -10, -3, 9), row(20, 60, -10, -3), row(null, 60, -12, -4)]);
  assert.equal(j.code, 'OTHER_BETTER'); assert.equal(j.pick, 20);
  assert.equal(judgeDayStops([row(10, 40, -8, -3, 9), row(null, 60, -15, -6)]).code, 'KEEP_CURRENT');
});

test('universe: the most traded USDT perpetual coins, stablecoins and non-coin underlyings out, BTC first', () => {
  const info = {symbols: [['BTCUSDT', 'BTC'], ['ETHUSDT', 'ETH'], ['USDCUSDT', 'USDC'], ['XAUUSDT', 'XAU', 'COMMODITY'], ['SOLUSDT', 'SOL'], ['OLDUSDT', 'OLD', 'COIN', 'SETTLING']]
    .map(([symbol, baseAsset, underlyingType = 'COIN', status = 'TRADING']) => ({symbol, baseAsset, underlyingType, status, contractType: 'PERPETUAL', quoteAsset: 'USDT'}))};
  const tickers = ['USDCUSDT', 'XAUUSDT', 'SOLUSDT', 'ETHUSDT', 'OLDUSDT', 'BTCUSDT'].map((symbol, i) => ({symbol, quoteVolume: String(100 - i)}));
  assert.deepEqual(pickUniverse(info, tickers, 3), ['BTCUSDT', 'SOLUSDT', 'ETHUSDT']);
});

test('runLongBacktest: reads, finds the signals, replays the day stops and splits by condition, quarter and month', async () => {
  const now = Date.parse('2026-12-12T13:00:00Z');
  const {get} = fakeBinance({symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'USDCUSDT'], from: now - 100 * D, to: now});
  const progress = [];
  const r = await runLongBacktest({get, now, payload: payloadOf({days: 40, coins: 3}), onProgress: p => progress.push(p.phase), yieldFn: async () => {}});
  assert.equal(r.ok, true); assert.equal(r.version, LONG_BACKTEST_VERSION);
  assert.equal(r.period.to, kstDay(kstMidnight(now) - 1)); assert.equal(r.period.days, 40);
  assert.deepEqual(r.universe.list.map(x => x.symbol), ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);
  assert.ok(r.signals.records > 0 && r.signals.selected > 0);
  assert.equal(r.capitalUSD, 625);
  assert.deepEqual(r.dayStops.map(d => d.key), ['stop5', 'stop10', 'stop20', 'off']);
  for (const d of r.dayStops) {
    assert.ok(d.overall.trades > 0);
    assert.deepEqual(Object.keys(d.byCondition), ['UP', 'DOWN', 'RANGE', 'CRASH', 'PUMP']);
    assert.equal(d.quarters.length, 4); assert.equal(d.months.length, 2);
    assert.equal(d.byCondition.UP.days + d.byCondition.DOWN.days + d.byCondition.RANGE.days, 40);
  }
  assert.ok(['SAME', 'KEEP_CURRENT', 'OTHER_BETTER'].includes(r.judge.code));
  assert.ok(progress.includes('READ') && progress.includes('REPLAY'));
  assert.ok(JSON.stringify(r).length < 400_000);
});

test('LongBacktestJob: once per version in a low-priority child, never in the nightly window, 3 tries, result kept on disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lbt-'));
  let t = Date.parse('2026-12-12T13:00:00Z'); // 22:00 KST
  const spawned = [], prio = [];
  const fakeSpawn = (cmd, args) => { const c = new EventEmitter(); c.pid = 4242; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {}; spawned.push({cmd, args, c}); return c; };
  const job = new LongBacktestJob({directory: dir, payload: () => payloadOf(), spawn: fakeSpawn, now: () => t, setPriority: (pid, p) => prio.push([pid, p])});
  assert.equal(job.status().status, 'NONE');
  assert.equal(job.tick().started, true);
  assert.deepEqual(prio, [[4242, 19]]);
  assert.ok(spawned[0].args.some(a => a.endsWith(path.join('scripts', 'long-backtest.mjs'))));
  const input = JSON.parse(fs.readFileSync(path.join(dir, 'long-backtest-input.json'), 'utf8'));
  assert.deepEqual(input.replay.steps, [2, 2, 4, 6]);
  assert.doesNotMatch(JSON.stringify(input), /secret|apiKey|API_KEY/i);
  assert.equal(job.tick().reason, 'RUNNING');
  spawned[0].c.stdout.emit('data', '{"phase":"READ","index":3,"of":40}\n');
  assert.equal(job.status().progress.index, 3);
  // A failed run counts a try.
  spawned[0].c.emit('exit', 1);
  assert.equal(job.status().status, 'FAILED'); assert.equal(job.status().attempts, 1);
  // 03:00 KST: the nightly backtest's window.
  t = Date.parse('2026-12-12T18:00:00Z');
  assert.equal(job.tick().reason, 'NIGHTLY_WINDOW');
  t = Date.parse('2026-12-12T21:00:00Z');
  assert.equal(job.tick().started, true);
  fs.writeFileSync(path.join(dir, 'long-backtest-output.json'), JSON.stringify({ok: true, version: LONG_BACKTEST_VERSION, period: {from: 'a', to: 'b'}, signals: {selected: 5}}));
  let done = null; job.onDone = s => { done = s; };
  spawned[1].c.emit('exit', 0);
  assert.equal(done.status, 'DONE'); assert.equal(job.status().result.signals.selected, 5);
  assert.equal(job.tick().reason, 'DONE');
  // Kept across a restart; a run cut by a restart reads INTERRUPTED and may run again.
  const again = new LongBacktestJob({directory: dir, payload: () => payloadOf(), spawn: fakeSpawn, now: () => t});
  assert.equal(again.status().status, 'DONE'); assert.equal(again.tick().reason, 'DONE');
  const st = JSON.parse(fs.readFileSync(path.join(dir, LONG_BACKTEST_FILE), 'utf8'));
  fs.writeFileSync(path.join(dir, LONG_BACKTEST_FILE), JSON.stringify({...st, status: 'RUNNING', result: null, attempts: 1}));
  const cut = new LongBacktestJob({directory: dir, payload: () => payloadOf(), spawn: fakeSpawn, now: () => t});
  assert.equal(cut.status().status, 'INTERRUPTED'); assert.equal(cut.tick().started, true);
  // Three failed tries stop it for this version; off never starts.
  fs.writeFileSync(path.join(dir, LONG_BACKTEST_FILE), JSON.stringify({version: LONG_BACKTEST_VERSION, status: 'FAILED', attempts: 3}));
  assert.equal(new LongBacktestJob({directory: dir, payload: () => payloadOf(), spawn: fakeSpawn, now: () => t}).tick().reason, 'MAX_ATTEMPTS');
  assert.equal(new LongBacktestJob({directory: dir, payload: () => payloadOf(), spawn: fakeSpawn, now: () => t, enabled: false}).tick().reason, 'OFF');
  // An older version's result is not shown and runs again.
  fs.writeFileSync(path.join(dir, LONG_BACKTEST_FILE), JSON.stringify({version: LONG_BACKTEST_VERSION - 1, status: 'DONE', attempts: 1, result: {ok: true}}));
  const old = new LongBacktestJob({directory: dir, payload: () => payloadOf(), spawn: fakeSpawn, now: () => t});
  assert.equal(old.status().result, null); assert.equal(old.tick().started, true);
});

test('the child script writes {ok:false, error} when it cannot run (no network used)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lbt-'));
  const input = path.join(dir, 'in.json'), output = path.join(dir, 'out.json');
  fs.writeFileSync(input, JSON.stringify({options: {}}));
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'scripts', 'long-backtest.mjs'), input, output], {encoding: 'utf8', timeout: 60_000});
  assert.equal(r.status, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), {ok: false, error: 'REPLAY_CONFIG_MISSING'});
});
