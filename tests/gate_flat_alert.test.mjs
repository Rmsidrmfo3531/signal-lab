// Gate.io 포지션 모두 종료 알림 (user 2026-12-18 "포지션 모두 종료되면 텔레그램 알림에 누적 실현, 오늘 실현, 매매 횟수로 알림주고
// 원화도 표시해줘", 19:15 "환율은 안보여줘도 될 것 같아", 19:16 "진행").
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {AccountAlerts} from '../account_alerts.mjs';
import {runOnTheMinute} from '../alert_timing.mjs';
import {gateFlatTrades,summarizeGateRealized,krwApprox,formatGateFlatAlert,GATE_FLAT_SETTLE_WAIT_MS} from '../gate_flat_alert.mjs';
import {GATE_LIVE_HISTORY_RESET_AT} from '../gateio_scalp_adapter.mjs';

const RESET = GATE_LIVE_HISTORY_RESET_AT; // 2026-12-18 13:00 KST
const MIN = 60000;
const T0 = Date.parse('2026-12-18T19:30:00+09:00');
const pos = (symbol = 'BTCUSDT', direction = 'LONG') => ({symbol, direction, size: 1, avg: 100, unrealized: 1});
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gflat-'));
const mk = (d, clock, sent, extra = {}) => new AccountAlerts({directory: d, now: () => clock.t, sendText: async () => ({ok: true}),
  sendSummaryText: async t => { sent.push(t); return {ok: true}; }, ...extra});
const settledLedger = (trades = [{owner: 'scalp', closedAt: T0 - 30000, netUSD: 12.34, final: true}]) => () => ({trades, openCount: 0});
const call = (a, clock, positions, o = {}) => a.checkAllClosed({venue: 'GATEIO', positions, now: clock.t, resetAt: RESET, ledger: settledLedger(), krwPerUsd: () => 1450, ...o});

test('the reset time reused is 2026-12-18 13:00 KST', () => {
  assert.equal(RESET, Date.parse('2026-12-18T13:00:00+09:00'));
});

test('one or more -> none sends once; staying at none sends nothing more', async () => {
  const clock = {t: T0}, sent = [], a = mk(dir(), clock, sent);
  assert.equal((await call(a, clock, [])).reason, 'FLAT', 'never had a position: nothing');
  assert.equal((await call(a, clock, [pos(), pos('ETHUSDT', 'SHORT')])).reason, 'OPEN');
  clock.t += MIN;
  const r = await call(a, clock, []);
  assert.equal(r.sent, true); assert.equal(sent.length, 1);
  for (let i = 0; i < 5; i++) { clock.t += MIN; assert.equal((await call(a, clock, [])).reason, 'FLAT'); }
  assert.equal(sent.length, 1);
  console.log('예시 메시지 (정산 완료):\n' + sent[0]);
});

test('opened again and all closed again: one more alert', async () => {
  const clock = {t: T0}, sent = [], a = mk(dir(), clock, sent);
  await call(a, clock, [pos()]); clock.t += MIN; await call(a, clock, []);
  clock.t += MIN; await call(a, clock, []);
  clock.t += MIN; await call(a, clock, [pos('SOLUSDT')]);
  clock.t += MIN; await call(a, clock, [pos('SOLUSDT')]);
  clock.t += MIN; assert.equal((await call(a, clock, [])).sent, true);
  assert.equal(sent.length, 2);
});

test('a failed read is never taken for "all closed"', async () => {
  const clock = {t: T0}, sent = [], a = mk(dir(), clock, sent);
  await call(a, clock, [pos()]);
  clock.t += MIN;
  for (const bad of [null, undefined, 'x', {}]) assert.equal((await call(a, clock, bad)).reason, 'NO_READ');
  assert.equal(sent.length, 0);
  assert.equal(a.store.venueFlat.GATEIO.sig, 'BTCUSDT|LONG', 'a failed read keeps the last good state');
  // The 1-min job: a read that throws never reaches send (runOnTheMinute: NO_SNAPSHOT), so checkAllClosed is not called.
  let calls = 0;
  const r = await runOnTheMinute({at: clock.t, now: () => clock.t, sleep: async () => {}, prepare: () => Promise.reject(Error('GATE_POSITIONS_UNREADABLE')),
    cached: () => null, send: async v => { calls++; return call(a, clock, v.rows); }, extraWaitMs: 0});
  assert.deepEqual(r, {sent: false, reason: 'NO_SNAPSHOT'}); assert.equal(calls, 0); assert.equal(sent.length, 0);
  // The next good read that is empty does send.
  clock.t += MIN; assert.equal((await call(a, clock, [])).sent, true);
});

test('waits up to 2 minutes for the last closes to settle, then sends with the estimate marked', async () => {
  const clock = {t: T0}, sent = [], asked = [], a = mk(dir(), clock, sent);
  const trades = [
    {owner: 'scalp', closedAt: T0 - 3600000, netUSD: 10, final: true},
    {owner: 'scalp', closedAt: T0 + 20000, netUSD: -2.5, final: false}, // just closed, settle not in yet
  ];
  const o = {ledger: () => ({trades, openCount: 0}), refresh: w => asked.push(w)};
  await call(a, clock, [pos()], o);
  clock.t += MIN;
  assert.equal((await call(a, clock, [], o)).reason, 'WAITING_SETTLE');
  assert.deepEqual(asked, [clock.t], 'the account book is asked for a re-read once');
  clock.t += MIN;
  assert.equal((await call(a, clock, [], o)).reason, 'WAITING_SETTLE');
  clock.t += MIN;
  const r = await call(a, clock, [], o);
  assert.equal(r.sent, true); assert.equal(r.settling, true);
  assert.equal(clock.t - (T0 + MIN), GATE_FLAT_SETTLE_WAIT_MS);
  assert.match(sent[0], /누적 실현 <b>\+\$7\.50<\/b> \(약 \+₩11,000\) · 2건 \(정산 대기 포함\)/);
  assert.match(sent[0], /오늘 실현 <b>\+\$7\.50<\/b> \(약 \+₩11,000\) · 2건 \(정산 대기 포함\)/);
  assert.equal(asked.length, 1);
  console.log('예시 메시지 (정산 대기 포함):\n' + sent[0]);
});

test('settled while waiting: sent at once with the settled figure and no mark', async () => {
  const clock = {t: T0}, sent = [], a = mk(dir(), clock, sent);
  const t = {owner: 'manual', closedAt: T0 + 10000, netUSD: -4, final: false};
  const o = {ledger: () => ({trades: [t], openCount: 0})};
  await call(a, clock, [pos()], o);
  clock.t += MIN; assert.equal((await call(a, clock, [], o)).reason, 'WAITING_SETTLE');
  Object.assign(t, {netUSD: -4.21, final: true});
  clock.t += MIN; const r = await call(a, clock, [], o);
  assert.equal(r.sent, true); assert.equal(r.settling, false);
  assert.match(sent[0], /누적 실현 <b>−\$4\.21<\/b> \(약 −₩6,000\) · 1건$/m);
  assert.doesNotMatch(sent[0], /정산 대기/);
});

test('a ledger record still open waits too; a new position while waiting cancels the alert', async () => {
  const clock = {t: T0}, sent = [], a = mk(dir(), clock, sent);
  let openCount = 1;
  const o = {ledger: () => ({trades: [], openCount})};
  await call(a, clock, [pos()], o);
  clock.t += MIN; assert.equal((await call(a, clock, [], o)).reason, 'WAITING_SETTLE');
  clock.t += MIN; assert.equal((await call(a, clock, [pos('XRPUSDT')], o)).reason, 'REOPENED');
  openCount = 0;
  clock.t += MIN; assert.equal((await call(a, clock, [pos('XRPUSDT')], o)).reason, 'OPEN');
  assert.equal(sent.length, 0, 'nothing sent while a position was open again');
  // Ledger open record that never clears: after 2 minutes it goes, both lines marked.
  openCount = 1;
  clock.t += MIN; await call(a, clock, [], o);
  clock.t += 2 * MIN; const r = await call(a, clock, [], o);
  assert.equal(r.sent, true); assert.equal((sent[0].match(/정산 대기 포함/g) || []).length, 2);
});

test('누적 / 오늘: closes before the reset are left out, scalp + manual together, with counts; today starts at the reset on 12-18', () => {
  const at = s => Date.parse(s);
  const trades = gateFlatTrades({
    scalpJournal: [
      {closedAt: at('2026-12-18T12:59:00+09:00'), netUSD: 100}, // before the reset: out
      {closedAt: at('2026-12-18T13:05:00+09:00'), netUSD: 5},
    ],
    scalpClosed: [
      {closedAt: at('2026-12-18T13:05:00+09:00'), netUSD: 5, journaled: true}, // already in the journal: not twice
      {closedAt: at('2026-12-18T15:00:00+09:00'), netUSD: -1.2, netSource: 'ESTIMATE'},
      {closedAt: at('2026-12-19T01:00:00+09:00'), netUSD: 3, netSource: 'EXCHANGE', realized: {}},
    ],
    manualClosed: [
      {closedAt: at('2026-12-18T11:00:00+09:00'), netUSD: 50, netSource: 'EXCHANGE'}, // before the reset: out
      {closedAt: at('2026-12-18T14:00:00+09:00'), netUSD: 7.25, netSource: 'EXCHANGE'},
      {closedAt: at('2026-12-19T02:00:00+09:00'), netUSD: null, estimateUSD: -0.5, netSource: 'PENDING'},
    ],
  });
  assert.equal(trades.length, 7);
  assert.equal(trades.find(t => t.netUSD === -1.2).final, false, 'a scalp estimate still to settle is not final');
  assert.equal(trades.find(t => t.netUSD === -0.5).final, false, 'a manual PENDING close uses its estimate, not final');
  let s = summarizeGateRealized(trades, {now: at('2026-12-18T20:00:00+09:00'), resetAt: RESET});
  assert.deepEqual([s.total.netUSD, s.total.count], [11.05, 3]);
  assert.deepEqual([s.today.netUSD, s.today.count], [11.05, 3], 'today on 12-18 = from 13:00');
  assert.equal(s.dayFrom, RESET);
  s = summarizeGateRealized(trades, {now: at('2026-12-19T03:00:00+09:00'), resetAt: RESET});
  assert.deepEqual([s.total.netUSD, s.total.count], [13.55, 5]);
  assert.deepEqual([s.today.netUSD, s.today.count], [2.5, 2], 'today on 12-19 = from 00:00 KST');
  assert.equal(s.dayFrom, at('2026-12-19T00:00:00+09:00'));
});

test('won figure: rounded to 1,000 won with commas; no usable rate leaves the brackets out', () => {
  assert.equal(krwApprox(123.45, 1458.3), 180000);
  assert.equal(krwApprox(45.67, 1458.3), 67000);
  assert.equal(krwApprox(-4.21, 1450), -6000);
  assert.equal(krwApprox(0.2, 1450), 0);
  assert.equal(krwApprox(-0.2, 1450), 0, 'no −0');
  assert.equal(krwApprox(10, null), null); assert.equal(krwApprox(10, 3), null, 'an absurd rate is refused');
  const total = {netUSD: 123.45, count: 15, settling: false}, today = {netUSD: -45.67, count: 6, settling: false};
  assert.equal(formatGateFlatAlert({total, today, krwPerUsd: 1458.3}),
    '✅ <b>포지션 모두 종료</b>\n누적 실현 <b>+$123.45</b> (약 +₩180,000) · 15건\n오늘 실현 <b>−$45.67</b> (약 −₩67,000) · 6건');
  assert.equal(formatGateFlatAlert({total, today, krwPerUsd: null}),
    '✅ <b>포지션 모두 종료</b>\n누적 실현 <b>+$123.45</b> · 15건\n오늘 실현 <b>−$45.67</b> · 6건');
  assert.doesNotMatch(formatGateFlatAlert({total, today, krwPerUsd: 1458.3}), /환율|1458/, 'the rate itself is not shown');
});

test('a rate that throws or is missing: sent without the won figure', async () => {
  const clock = {t: T0}, sent = [], a = mk(dir(), clock, sent);
  await call(a, clock, [pos()], {krwPerUsd: () => { throw Error('fx'); }});
  clock.t += MIN; await call(a, clock, [], {krwPerUsd: () => null});
  assert.doesNotMatch(sent[0], /₩/); assert.match(sent[0], /누적 실현 <b>\+\$12\.34<\/b> · 1건/);
});

test('restart: a close during the restart is told; a state older than 30 minutes is not; a wait in progress carries over', async () => {
  const d = dir(), clock = {t: T0}, sent = [];
  await call(mk(d, clock, sent), clock, [pos()]);
  clock.t += 3 * MIN; // server down, position closed meanwhile
  assert.equal((await call(mk(d, clock, sent), clock, [])).sent, true);
  assert.equal(sent.length, 1);
  assert.equal((await call(mk(d, clock, sent), clock, [])).reason, 'FLAT', 'not again after a second restart');
  // Old state: no alert.
  const d2 = dir(); clock.t = T0;
  await call(mk(d2, clock, sent), clock, [pos()]);
  clock.t += 31 * MIN;
  assert.equal((await call(mk(d2, clock, sent), clock, [])).reason, 'STALE');
  assert.equal((await call(mk(d2, clock, sent), clock, [])).reason, 'FLAT');
  assert.equal(sent.length, 1);
  // Restart while waiting for a settle: the wait goes on and ends within 2 minutes of the first empty read.
  const d3 = dir(); clock.t = T0;
  const o = {ledger: () => ({trades: [{owner: 'scalp', closedAt: T0 + 5000, netUSD: 1, final: false}], openCount: 0})};
  await call(mk(d3, clock, sent), clock, [pos()], o);
  clock.t += MIN; assert.equal((await call(mk(d3, clock, sent), clock, [], o)).reason, 'WAITING_SETTLE');
  clock.t += MIN; assert.equal((await call(mk(d3, clock, sent), clock, [], o)).reason, 'WAITING_SETTLE');
  clock.t += MIN; assert.equal((await call(mk(d3, clock, sent), clock, [], o)).sent, true);
  assert.equal(sent.length, 2);
});

test('the /pos switch off (positionSummaryAlerts) sends nothing', async () => {
  const clock = {t: T0}, sent = [], a = mk(dir(), clock, sent);
  a.configure({positionSummaryAlerts: false});
  await call(a, clock, [pos()]);
  clock.t += MIN; assert.equal((await call(a, clock, [])).reason, 'DISABLED');
  clock.t += MIN; assert.equal((await call(a, clock, [])).reason, 'FLAT');
  assert.equal(sent.length, 0);
});

test('the 1-min summary is unchanged: same text with positions, nothing with none, its own slot untouched', async () => {
  const clock = {t: T0}, sent = [], a = mk(dir(), clock, sent);
  const ref = mk(dir(), {t: T0}, []);
  const p = [pos()];
  const r1 = await a.checkPositionSummary({positions: p, now: clock.t, venue: 'GATEIO', layout: 'stacked'});
  const r0 = await ref.checkPositionSummary({positions: p, now: T0, venue: 'GATEIO', layout: 'stacked'});
  assert.equal(r1.text, r0.text);
  await call(a, clock, p);
  const before = JSON.stringify(a.store.venueSummaries);
  clock.t += MIN;
  assert.equal((await a.checkPositionSummary({positions: [], now: clock.t, venue: 'GATEIO', layout: 'stacked'})).reason, 'NO_POSITIONS');
  await call(a, clock, []);
  assert.equal(JSON.stringify(a.store.venueSummaries), before, 'the summary slot is not changed by the all-closed alert');
  assert.equal(sent.length, 2); assert.match(sent[1], /포지션 모두 종료/);
});
