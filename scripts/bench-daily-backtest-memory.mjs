// Memory bench of the daily backtest at about the production size (2026-12-09: 175 symbols, 317 windows, 359 reads, 661
// replayed signals of 3,673 loaded, 23 days). Synthetic, no network, no files: bars come from a per-symbol packed walk made
// once (the same for every code version), so what grows is the scheduler's own memory.
//   node --trace-gc scripts/bench-daily-backtest-memory.mjs [root]   (root: the signal-lab folder to load, default this one)
// Prints the peak RSS (sampled every 20 ms by a worker while the replay runs synchronously), the largest heap before / after
// a GC from --trace-gc, and the report's sha256 (two versions must agree).
import crypto from 'node:crypto';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {Worker} from 'node:worker_threads';

const root = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const {DailyBacktestScheduler} = await import(pathToFileURL(path.join(root, 'daily_backtest.mjs')).href);
const M = 60_000, B = 5 * M, D = 86400_000;
const SYMBOLS = Number(process.env.BENCH_SYMBOLS || 175), SIGNALS = Number(process.env.BENCH_SIGNALS || 700), RAW = Number(process.env.BENCH_RAW || 3700), DAYS = Number(process.env.BENCH_DAYS || 23);
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const now = Date.parse('2026-12-09T02:00:00Z'), start = now - (DAYS + 2) * D, n = Math.floor((now - start) / B);
const r = rng(20261209), walk = new Map();
const syms = Array.from({length: SYMBOLS}, (_, i) => `BEN${i}USDT`);
for (const sym of syms) {
  const a = new Float64Array(n * 4); let px = 1 + r() * 100, drift = 0;
  for (let i = 0; i < n; i++) {
    if (r() < 0.004) drift = (r() - 0.5) * 0.004;
    const o = px; px = Math.max(1e-6, px * (1 + drift + (r() - 0.5) * 0.012));
    a[i * 4] = o; a[i * 4 + 1] = Math.max(o, px) * (1 + r() * 0.003); a[i * 4 + 2] = Math.min(o, px) * (1 - r() * 0.003); a[i * 4 + 3] = px;
  }
  walk.set(sym, a);
}
const scores = [70, 72, 76, 78, 81, 84, 86, 88, 91, 95];
const filler = 'x'.repeat(1200);
const signals = [];
for (let i = 0; i < RAW; i++) {
  const keep = i < SIGNALS, symbol = syms[Math.floor(r() * syms.length)];
  const at = now - Math.floor(r() * DAYS * D) - 40 * M, k = Math.floor((at - start) / B), a = walk.get(symbol);
  const direction = r() < 0.5 ? 'LONG' : 'SHORT', trend4h = ['up', 'down', null][Math.floor(r() * 3)];
  signals.push({symbol, direction, at, barAt: start + k * B, score: {score: keep ? scores[Math.floor(r() * scores.length)] : 40}, plan: {entry: a[k * 4 + 3], leverage: 10},
    trend4h, btcTrend4h: ['up', 'down'][Math.floor(r() * 2)], withTrend: trend4h == null ? null : (trend4h === 'up') === (direction === 'LONG'), note: filler + i});
}
signals.sort((a, b) => a.at - b.at);
// A read returns BingX-like rows (arrays, as bingxKlineRows), made fresh per read.
const fetchBars = async (sym, s, e) => {
  const a = walk.get(sym), out = [];
  for (let k = Math.max(0, Math.ceil((s - start) / B)); k < n && start + k * B <= e; k++) out.push([start + k * B, a[k * 4], a[k * 4 + 1], a[k * 4 + 2], a[k * 4 + 3], 0, start + k * B + B - 1]);
  return out;
};
const w = new Worker(`const {parentPort}=require('node:worker_threads');let peak=0,on=true;const tick=()=>{const v=process.memoryUsage.rss();if(v>peak)peak=v};const t=setInterval(tick,20);parentPort.on('message',m=>{tick();parentPort.postMessage(peak);if(m==='stop'){clearInterval(t);parentPort.close()}else peak=0})`, {eval: true});
const ask = m => new Promise(ok => { w.once('message', ok); w.postMessage(m); });
global.gc?.();
const base = process.memoryUsage();
await ask('reset');
let clock = now;
const sched = new DailyBacktestScheduler({directory: null, fetchBars, sendText: async () => {}, now: () => clock, sleep: async ms => { clock += ms; }, codeVersion: () => 'bench'});
const t0 = Date.now();
const rep = await sched.runNow({notify: true, signals});
const ms = Date.now() - t0;
const peakRss = await ask('stop');
global.gc?.();
const after = process.memoryUsage();
const mb = v => Math.round(v / 1048576 * 10) / 10;
console.log(JSON.stringify({root, symbols: SYMBOLS, signals: SIGNALS, raw: RAW, days: DAYS, reads: rep.fetch.requests, windows: rep.fetch.windows, replayed: rep.replayed, ms,
  baseRssMB: mb(base.rss), peakRssMB: mb(peakRss), peakRssOverBaseMB: mb(peakRss - base.rss), afterGcHeapUsedMB: mb(after.heapUsed), baseHeapUsedMB: mb(base.heapUsed),
  runMemory: sched.status().lastRunMemory ?? null,
  reportSha256: crypto.createHash('sha256').update(JSON.stringify({...rep, finishedAt: 0})).digest('hex')}));
