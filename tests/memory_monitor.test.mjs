// memory_monitor.mjs (2026-12-09 "본체 메모리 줄이기"): record only; the TTL cache sweep keeps everything a reader can return.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {MemoryMonitor, memoryPeakTracker, approxJsonBytes, sweepExpiredEntries, peakOf, MEMORY_FIELDS} from '../memory_monitor.mjs';
import {buildReport, pushReport} from '../reports_push.mjs';
import {scalpReportFiles, readJsonl, signalsOfDay, signalsPath} from '../scalp_journal.mjs';

const MB = 1024 * 1024;
const fakeUsage = seq => { let i = 0; return () => { const v = seq[Math.min(i++, seq.length - 1)]; return {rss: v * MB, heapUsed: v / 2 * MB, heapTotal: v / 1.5 * MB, external: MB, arrayBuffers: MB / 2}; }; };

test('MemoryMonitor: samples of the last hour only, their maximum per field, the maximum since the start', () => {
  let t = 0;
  const mon = new MemoryMonitor({usage: fakeUsage([100, 300, 120, 110, 90]), now: () => t, sampleMs: 60_000, windowMs: 3_600_000});
  mon.sample();               // 100 at 0
  t = 60_000; mon.sample();   // 300 at 1 min
  t = 3_700_000; mon.sample(); // 120: the 300 is now older than an hour
  t = 3_760_000;
  const st = mon.status({force: true}); // takes 110
  assert.equal(st.unit, 'MB');
  assert.equal(st.current.rss, 110);
  assert.equal(st.max1h.rss, 120);
  assert.equal(st.max1h.rssAt, 3_700_000);
  assert.equal(st.maxSinceStart.rss, 300);
  assert.equal(st.maxSinceStart.rssAt, 60_000);
  assert.equal(st.max1h.samples, 2);
  for (const f of MEMORY_FIELDS) assert.ok(f in st.current && f in st.max1h);
});

test('MemoryMonitor: probes sorted largest first, read at most once per probeMinMs, a failing probe is reported not thrown; sections as given', () => {
  let t = 0, calls = 0;
  const mon = new MemoryMonitor({usage: fakeUsage([10]), now: () => t, probeMinMs: 60_000});
  mon.registerProbe('small', () => { calls++; return {count: 3, approxBytes: 100}; })
    .registerProbe('big', () => ({count: 1, approxBytes: 5 * MB}))
    .registerProbe('bad', () => { throw Error('nope'); })
    .registerProbe('num', () => 7)
    .registerSection('dailyBacktest', () => ({running: false, lastRun: null}));
  const a = mon.status();
  assert.deepEqual(Object.keys(a.caches), ['big', 'small', 'num', 'bad']);
  assert.equal(a.caches.big.approxMB, 5);
  assert.deepEqual(a.caches.num, {count: 7});
  assert.match(a.caches.bad.error, /nope/);
  assert.deepEqual(a.dailyBacktest, {running: false, lastRun: null});
  t = 30_000; mon.status();
  assert.equal(calls, 1, 'cached within probeMinMs');
  t = 61_000; mon.status();
  assert.equal(calls, 2);
});

test('MemoryMonitor.start: one timer, unref-ed, stopped by stop()', () => {
  const timers = [];
  const mon = new MemoryMonitor({usage: fakeUsage([10]), setInterval: (fn, ms) => { const h = {fn, ms, unref() { this.u = true; }}; timers.push(h); return h; }, clearInterval: h => { h.cleared = true; }});
  mon.start(); mon.start();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].u, true);
  timers[0].fn();
  assert.equal(mon.samples.length, 2);
  mon.stop();
  assert.equal(timers[0].cleared, true);
});

test('memoryPeakTracker: the peak over the marks, each mark kept, stop() once', () => {
  let t = 0;
  const tr = memoryPeakTracker({usage: fakeUsage([50, 80, 200, 60]), now: () => t++});
  tr.mark('A'); tr.mark('B');
  const r = tr.stop('END');
  assert.equal(r.peak.rss, 200);
  assert.deepEqual(r.marks.map(m => [m.label, m.rss]), [['START', 50], ['A', 80], ['B', 200], ['END', 60]]);
  assert.equal(tr.stop(), r);
  tr.mark('late');
  assert.equal(r.marks.length, 4);
  assert.equal(peakOf([]).rss, null);
});

test('approxJsonBytes: sampled JSON length x count for arrays, Maps and iterables', () => {
  const rows = Array.from({length: 100}, () => [1, '2.5', '3']);
  assert.equal(approxJsonBytes(rows), JSON.stringify(rows[0]).length * 100);
  assert.equal(approxJsonBytes(rows, {count: 7}), JSON.stringify(rows[0]).length * 7);
  assert.equal(approxJsonBytes(new Map([['a', {x: 1}], ['b', {x: 2}]])), JSON.stringify({x: 1}).length * 2);
  assert.equal(approxJsonBytes(new Set([1, 2, 3])), 3);
  assert.equal(approxJsonBytes([]), 0);
  assert.equal(approxJsonBytes(null), null);
  const loop = {}; loop.self = loop;
  assert.equal(approxJsonBytes([loop]), null);
});

test('sweepExpiredEntries: drops only entries a TTL reader would never return (expired, not pending); fresh and pending stay with the same value', () => {
  const now = 1_000_000, pending = Promise.resolve([1]);
  const m = new Map([['fresh', {data: [1], until: now + 1}], ['old', {data: [2], until: now - 1}], ['edge', {data: [3], until: now}],
    ['pend', {data: [4], until: 0, pending}], ['failedKeep', {data: [5], until: 0}], ['noUntil', {rows: [6]}]]);
  // The reader (server.mjs binance() / venueKlines()): fresh data, or the pending read, else a new read.
  const read = k => { const c = m.get(k); return c && c.until > now ? c.data : c?.pending ? c.pending : 'REFETCH'; };
  const before = [...m.keys()].map(read);
  assert.equal(sweepExpiredEntries(m, {now}), 4);
  assert.deepEqual([...m.keys()].sort(), ['fresh', 'pend']);
  assert.deepEqual([...['fresh', 'old', 'edge', 'pend', 'failedKeep', 'noUntil']].map(read), before, 'every read returns what it returned before');
  assert.equal(sweepExpiredEntries(null), 0);
});

test('latest.json: the memory block passes the secret check and is written as given', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-report-'));
  fs.mkdirSync(path.join(dir, '.git'));
  const mon = new MemoryMonitor({usage: fakeUsage([100])});
  mon.registerProbe('binanceRestCache', () => ({count: 2, expired: 1, pending: 0, rows: 300, approxBytes: 1234}))
    .registerSection('dailyBacktest', () => ({running: false, phase: null, lastRun: {peak: {rss: 1}}}))
    .registerSection('sweeps', () => ({apiCache: {runs: 1, dropped: 2, last: 2}}));
  const report = buildReport({readiness: {}, insights: [], now: Date.parse('2026-12-09T03:00:00Z')});
  report.memory = mon.status();
  const calls = [];
  const git = async (_d, args) => { calls.push(args[0]); return args[0] === 'status' ? ' M latest.json' : ''; };
  const r = await pushReport(dir, report, {git, now: Date.parse('2026-12-09T03:00:00Z')});
  assert.equal(r.pushed, true);
  const back = JSON.parse(fs.readFileSync(path.join(dir, 'latest.json'), 'utf8'));
  assert.deepEqual(Object.keys(back.memory).filter(k => ['current', 'max1h', 'maxSinceStart', 'caches', 'dailyBacktest', 'sweeps'].includes(k)).sort(), ['caches', 'current', 'dailyBacktest', 'max1h', 'maxSinceStart', 'sweeps']);
  assert.equal(back.memory.current.rss, 100);
  assert.equal(back.memory.caches.binanceRestCache.expired, 1);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('scalpReportFiles: the signal files read line by line give the same files, byte for byte, as parsing them whole', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scalp-export-'));
  const now = Date.parse('2026-12-09T03:00:00Z'), base = path.join(dir, 'scalp-signals.jsonl');
  const journal = path.join(dir, 'scalp-journal.jsonl');
  fs.writeFileSync(journal, [JSON.stringify({id: 'a', symbol: 'XUSDT', direction: 'LONG', barAt: 1, closedAt: now - 1000, pnl: {netUSD: 1}}), '', 'not json'].join('\n'));
  for (const t of [now - 86400000, now]) {
    const f = signalsPath(base, t), rot = f.replace(/\.jsonl$/, '') + '.1.jsonl';
    const line = (at, i) => JSON.stringify({at, symbol: `S${i}USDT`, venueSymbol: `S${i}-USDT`, direction: i % 2 ? 'LONG' : 'SHORT', evidence: {movePct: i}, note: '한글 ' + i});
    fs.writeFileSync(rot, Array.from({length: 30}, (_, i) => line(t - i * 3600_000, i)).join('\n') + '\n\n{bad\n');
    fs.writeFileSync(f, Array.from({length: 30}, (_, i) => line(t - i * 1800_000 + 7, 100 + i)).join('\n'));
  }
  const got = scalpReportFiles({journalFile: journal, signalsFile: base, now});
  // The previous code: both files parsed, venueSymbol dropped, filtered to the day, joined.
  for (const t of [now - 86400000, now]) {
    const f = signalsPath(base, t), day = new Date(t + 9 * 3600_000).toISOString().slice(0, 10);
    const list = signalsOfDay([...readJsonl(f.replace(/\.jsonl$/, '') + '.1.jsonl'), ...readJsonl(f)].map(({venueSymbol, ...x}) => x), day);
    assert.ok(list.length > 5);
    assert.equal(got.files[`scalp/signals-${day}.jsonl`], list.map(x => JSON.stringify(x)).join('\n') + '\n', day);
  }
  assert.equal(Object.keys(got.files).length, 3);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('the report names the machine: CPU count, load and memory (record only)', () => {
  const m = new MemoryMonitor({});
  const h = m.status().host;
  assert.ok(h.cpus >= 1 && h.load.length === 3 && h.totalMB > 0 && h.freeMB >= 0);
});
