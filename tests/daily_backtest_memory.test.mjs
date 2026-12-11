// Memory reduction of the daily backtest (2026-12-09, user "본체 메모리 줄이기"): packed bars, one trade's bar range per replay,
// the exposure steppers made one at a time and their bars let go at the close, only size07's alternative rows kept, the raw
// log records let go after the selection. The report, the Telegram messages and every replay row must stay byte for byte.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  DailyBacktestScheduler, PackedBars, replayBarRange, normalizeBars, simulateLadderReplay, ladderReplayStepper, runExposureReplay,
  exposureAltSpecs, defaultReplayPackages, selectReplaySignals, applyPortfolioRules, replayCapitalUSD,
} from '../daily_backtest.mjs';
import {scalpExecConfig, scalpLiveExecConfig} from '../scalp_executor.mjs';
import {syntheticReplayInput} from './fixtures/daily_backtest_synthetic.mjs';
import {V7_GOLDEN_CASES, v7CaseInput} from './fixtures/daily_backtest_v7_cases.mjs';

const H = 3600_000, M = 60_000;
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
// Made by main 46dfad9 (DAILY_BACKTEST_VERSION 7) before this change, through DailyBacktestScheduler.runNow.
const GOLDEN = JSON.parse(fs.readFileSync(new URL('./fixtures/daily_backtest_v7_golden.json', import.meta.url), 'utf8'));
// LIVE defaults are unchanged from v7; only TESTNET moved to v8, so pin testnet to v7 for the historical v7 golden.
const V7_TN_ENV = {
  SCALP_LADDER_STEPS: '2,2,4,6', SCALP_LADDER_MAX_HOLD_MIN: '1440', SCALP_LADDER_FULL_STEP_MAX_HOLD_MIN: '480',
  SCALP_LADDER_FULL_STEP_FINAL_LINE_ROE_PCT: '75', SCALP_LADDER_PARTIAL_PCT: '30', SCALP_LADDER_TRAIL_PCT: '0.5',
  SCALP_LADDER_DELAY_MIN_STEP: '3', SCALP_SHORT_MIN_MOVE_PCT: '0',
};
const v7Configs = () => ({live: scalpLiveExecConfig({}), testnet: scalpExecConfig(V7_TN_ENV)});

test('v7 golden: the whole report and both Telegram messages are byte for byte those of main before the memory change (5 cases: gaps, failed reads, small pages)', async () => {
  assert.match(GOLDEN.madeBy, /46dfad9/);
  assert.deepEqual(Object.keys(GOLDEN.cases).sort(), Object.keys(V7_GOLDEN_CASES).sort());
  for (const name of Object.keys(V7_GOLDEN_CASES)) {
    const inp = v7CaseInput(name);
    let clock = inp.now;
    const sent = [];
    const sched = new DailyBacktestScheduler({directory: null, getConfigs: v7Configs, fetchBars: inp.fetchBars, sendText: async t => sent.push(t), now: () => clock, sleep: async ms => { clock += ms; }, codeVersion: () => 'golden', options: inp.options});
    const rep = await sched.runNow({notify: true, signals: inp.signals});
    const g = GOLDEN.cases[name];
    assert.equal(rep.exposure.ok, true, name);
    assert.deepEqual(rep.exposure.consistency, {packageRowsMatch: true, size07RowsMatch: true}, name);
    // v9 appends report.abc (the last key) and a third Telegram message (the A/B/C loss days): without them, byte for byte.
    const {abc, ...v7Report} = rep;
    assert.equal(abc?.ok, true, `${name}: v9 abc`);
    assert.equal(Object.keys(rep).at(-1), 'abc', `${name}: abc is appended last`);
    // v11 appends four alternatives (last in the list) and their digest lines: without them, byte for byte.
    const V11 = ['trailAtr025', 'trailAtr04', 'firstStep15', 'firstStep2'];
    assert.deepEqual(v7Report.alternatives.slice(-4).map(x => x.key), V11, `${name}: v11 alternatives appended last`);
    const v11Strip = t => t.split('\n').filter(l => !l.includes('추적 익절 변동성 맞춤') && !l.includes('첫 진입 ')).join('\n');
    assert.equal(sha(JSON.stringify({...v7Report, alternatives: v7Report.alternatives.slice(0, -4), version: 7})), g.reportSha256, `${name}: report`);
    assert.deepEqual(sent.slice(0, g.telegramSha256.length).map((t, i) => sha(i === 0 ? v11Strip(t) : t)), g.telegramSha256, `${name}: Telegram`);
    assert.equal(sent.length, g.telegramSha256.length + 1, `${name}: one more message (A/B/C)`);
    // The memory record stays out of the report, in the scheduler's status.
    assert.equal('memory' in rep || 'lastRunMemory' in rep, false);
    const m = sched.status().lastRunMemory;
    assert.equal(m.ok, true);
    for (const f of ['rss', 'heapUsed', 'heapTotal', 'external', 'arrayBuffers']) assert.ok(m.peak[f] > 0, `${name} peak ${f}`);
    assert.deepEqual(m.marks.slice(0, 5).map(x => x.label), ['START', 'SIGNALS', 'FETCHED', 'PACKAGES', 'ALTERNATIVES']);
    assert.ok(m.marks.some(x => x.label === 'EXPOSURE_package') && m.marks.at(-1).label === 'SAVE');
    assert.equal(sched.memoryStatus().running, false);
    assert.equal(sched.memoryStatus().lastRun, m);
  }
});

test('PackedBars: the same bars back (values, key order), the same search as on the list', () => {
  const {fetchBars} = syntheticReplayInput(31, {symbols: 1, signals: 0, days: 3});
  return fetchBars('SYN0USDT', 0, Infinity).then(raw => {
    const list = normalizeBars(raw), p = new PackedBars(list);
    assert.equal(p.length, list.length);
    assert.equal(JSON.stringify(p.bars()), JSON.stringify(list));
    assert.equal(JSON.stringify(p.bars(5, 9)), JSON.stringify(list.slice(5, 9)));
    assert.equal(p.firstT, list[0].t);
    assert.equal(p.lastT, list.at(-1).t);
    for (const t of [list[0].t - 1, list[0].t, list[7].t + 1, list.at(-1).t, list.at(-1).t + 1]) assert.equal(p.indexAtOrAfter(t), list.findIndex(b => b.t >= t) === -1 ? list.length : list.findIndex(b => b.t >= t));
    const e = new PackedBars([]);
    assert.equal(e.length, 0);
    assert.equal(e.firstT, null);
    assert.deepEqual(e.bars(), []);
    assert.equal(replayBarRange(e, {at: 1}, {}), null);
    assert.equal(replayBarRange(null, {at: 1}, {}), null);
  });
});

/** Every bar of every symbol of a case (gaps: the gap filter of the v7 golden's gap case), as normalizeBars lists. */
async function caseBars(name, signals) {
  const inp = v7CaseInput(name), out = new Map();
  for (const sym of new Set(signals.map(s => s.symbol))) {
    let rows = null;
    for (let i = 0; i < 3 && rows === null; i++) rows = await inp.fetchBars(sym, 0, Infinity);
    out.set(sym, normalizeBars(rows || []));
  }
  return out;
}

test('replayBarRange: each signal\'s replay on its range equals the replay on the whole list (both packages, hold caps 24 h / 8 h / 1 h / none, alternatives, bars with gaps)', async () => {
  for (const name of ['gaps-4242', '20261208']) {
    const inp = v7CaseInput(name);
    const recs = inp.signals.map(s => ({kind: 'MOVE_REVERSAL', venue: 'TESTNET', ...s}));
    const full = await caseBars(name, inp.signals);
    const packed = new Map([...full].map(([k, v]) => [k, new PackedBars(v)]));
    const pk = defaultReplayPackages();
    const cfgs = [pk.live, pk.testnet, {...pk.live, maxHoldMin: 480}, {...pk.live, maxHoldMin: 60, fullStepMaxHoldMin: 30}, {...pk.live, maxHoldMin: 0},
      {...pk.live, tpNetPct: 1.0, partialPct: 30, trailPct: 0.5, partialTrail: true, runnerMaxHoldMin: 600}, {...pk.live, fullStepFinalLineRoePct: 50}, {...pk.live, budgetMult: 0.7}];
    let compared = 0, closedByCap = 0, open = 0;
    for (const cfg of cfgs) {
      for (const s of selectReplaySignals(recs, cfg).signals) {
        const a = simulateLadderReplay(s, full.get(s.symbol), cfg), b = simulateLadderReplay(s, replayBarRange(packed.get(s.symbol), s, cfg), cfg);
        assert.equal(JSON.stringify(b), JSON.stringify(a), `${name} ${s.symbol} ${s.at} ${cfg.maxHoldMin}`);
        compared++;
        if (a && /MAX_HOLD/.test(a.reason)) closedByCap++;
        if (a?.open) open++;
      }
    }
    assert.ok(compared > 500 && closedByCap > 10 && open > 0, `${name}: ${compared} / ${closedByCap} / ${open}`);
  }
  // The range ends at the first bar at or after entry + the hold cap, that bar included; no cap: to the end; no time: everything.
  const list = Array.from({length: 600}, (_, i) => ({t: i * 5 * M, o: 1, h: 1, l: 1, c: 1})), p = new PackedBars(list);
  const at = 300 * 5 * M + 2 * M;
  const r = replayBarRange(p, {at}, {...defaultReplayPackages().live, maxHoldMin: 60});
  assert.equal(r[0].t, Math.floor((at - 20 * H) / H) * H);
  assert.equal(r.at(-1).t, 313 * 5 * M);
  const noCap = replayBarRange(p, {at}, {...defaultReplayPackages().live, maxHoldMin: 0});
  assert.deepEqual([noCap[0].t, noCap.at(-1).t], [r[0].t, list.at(-1).t], 'no hold cap: to the end of the list');
  assert.equal(replayBarRange(p, {at: 'x'}, defaultReplayPackages().live).length, 600);
});

test('runExposureReplay: per-trade packed ranges made one at a time give the same rows, skips, blocks, held adds and curve as the whole lists, for every alternative', async () => {
  for (const name of ['gaps-4242', '777']) {
    const inp = v7CaseInput(name);
    const recs = inp.signals.map(s => ({kind: 'MOVE_REVERSAL', venue: 'TESTNET', ...s}));
    const full = await caseBars(name, inp.signals);
    const packed = new Map([...full].map(([k, v]) => [k, new PackedBars(v)]));
    const base = defaultReplayPackages().live, signals = selectReplaySignals(recs, base).signals, C = replayCapitalUSD(base);
    const specs = [{key: 'package', cfg: base, rule: {}}, ...exposureAltSpecs(base), {key: 'tight', cfg: base, rule: {budgetPct: 5, budgetAdds: true}}];
    for (const sp of specs) {
      const a = runExposureReplay(signals, full, sp.cfg, {rule: sp.rule, capitalUSD: C, now: inp.now});
      const b = runExposureReplay(signals, packed, sp.cfg, {rule: sp.rule, capitalUSD: C, now: inp.now, barsFor: (s, cfg) => replayBarRange(packed.get(s.symbol), s, cfg)});
      assert.equal(JSON.stringify(b), JSON.stringify(a), `${name} ${sp.key}`);
      if (sp.key === 'package') {
        const rows = [];
        for (const s of signals) { const r = simulateLadderReplay(s, full.get(s.symbol), base); if (r) { if (r.open && r.exitAt < inp.now - 30 * M) r.reason = 'DATA_END'; rows.push(r); } }
        assert.equal(JSON.stringify(b.rows), JSON.stringify(applyPortfolioRules(rows, base).rows), `${name}: the package's own rows`);
      }
    }
  }
});

test('ladderReplayStepper.release: a closed trade lets its bars go; the scalars the budget reads stay', () => {
  const bars = Array.from({length: 400}, (_, i) => ({t: 1_800_000_000_000 + i * 5 * M, o: 100, h: 100.2, l: 99.8, c: 100}));
  const st = ladderReplayStepper({symbol: 'XUSDT', direction: 'LONG', at: bars[300].t + M, entry: 100, score: 80, leverage: 10}, bars, defaultReplayPackages().live);
  assert.ok(st.hasNext());
  const t = st.nextT(), plan = st.plannedMarginUSD;
  st.release();
  assert.equal(st.hasNext(), false);
  assert.equal(st.nextT(), null);
  assert.equal(st.plannedMarginUSD, plan);
  assert.equal(typeof t, 'number');
  assert.equal(st.state().filled, 1, 'state() reads no bar');
});

test('scheduler: a failed run keeps its memory record; memorySampleMs null turns the record off', async () => {
  const a = new DailyBacktestScheduler({directory: null, getConfigs: () => { throw Error('boom'); }, codeVersion: null});
  await assert.rejects(() => a.runNow({notify: false, signals: []}));
  assert.equal(a.status().lastRunMemory.ok, false);
  assert.equal(a.status().lastRunMemory.marks.at(-1).label, 'FAILED');
  const b = new DailyBacktestScheduler({directory: null, memorySampleMs: null});
  await b.runNow({notify: false, signals: []});
  assert.equal(b.status().lastRunMemory, null);
});
