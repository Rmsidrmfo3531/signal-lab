// Gate.io 포지션 모두 종료 알림 (user 2026-12-18 "포지션 모두 종료되면 텔레그램 알림에 누적 실현, 오늘 실현, 매매 횟수로 알림주고
// 원화도 표시해줘", 19:15 "환율은 안보여줘도 될 것 같아", 19:16 "진행").
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {AccountAlerts} from '../account_alerts.mjs';
import {runOnTheMinute} from '../alert_timing.mjs';
import {gateFlatTrades,summarizeGateRealized,krwApprox,formatGateFlatAlert,GATE_FLAT_SETTLE_WAIT_MS,GATE_FLAT_STALE_MS} from '../gate_flat_alert.mjs';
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

test('the settle wait is 4 minutes (user 2026-12-18 20:07 "4분으로 하고"), well under the 30-min stale limit', () => {
  assert.equal(GATE_FLAT_SETTLE_WAIT_MS, 4 * MIN);
  assert.ok(GATE_FLAT_SETTLE_WAIT_MS < GATE_FLAT_STALE_MS);
});

test('waits up to 4 minutes for the last closes to settle, then sends with the estimate marked', async () => {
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
  for (let i = 0; i < 3; i++) { clock.t += MIN; assert.equal((await call(a, clock, [], o)).reason, 'WAITING_SETTLE'); }
  clock.t += MIN - 1;
  assert.equal((await call(a, clock, [], o)).reason, 'WAITING_SETTLE', 'still waiting just before 4 minutes');
  clock.t += 1;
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
  // Ledger open record that never clears: after 4 minutes it goes, both lines marked.
  openCount = 1;
  clock.t += MIN; await call(a, clock, [], o);
  clock.t += 2 * MIN; assert.equal((await call(a, clock, [], o)).reason, 'WAITING_SETTLE', '2 minutes is no longer the limit');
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
  // Restart while waiting for a settle: the wait goes on and ends within 4 minutes of the first empty read.
  const d3 = dir(); clock.t = T0;
  const o = {ledger: () => ({trades: [{owner: 'scalp', closedAt: T0 + 5000, netUSD: 1, final: false}], openCount: 0})};
  await call(mk(d3, clock, sent), clock, [pos()], o);
  clock.t += MIN; assert.equal((await call(mk(d3, clock, sent), clock, [], o)).reason, 'WAITING_SETTLE');
  for (let i = 0; i < 3; i++) { clock.t += MIN; assert.equal((await call(mk(d3, clock, sent), clock, [], o)).reason, 'WAITING_SETTLE'); }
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

// 1분 안에 끝난 포지션 (user 2026-12-18 20:07 KST "적용이 안된 것 같은데?"): BANUSDT opened 19:50 and was fully closed within a
// minute, so no :00 read ever saw it and no alert went. Every successful position read (~5 s) now feeds the same state machine.
const SEC = 1000;
const at = (a, clock, positions, o = {}) => call(a, clock, positions, {readAt: clock.t, ...o});

test('a position opened and closed between two :00 summaries (seen only by the ~5 s reads) is told once', async () => {
  const clock = {t: T0}, sent = [], a = mk(dir(), clock, sent);
  assert.equal((await at(a, clock, [])).reason, 'FLAT', ':00 summary: nothing open');
  clock.t = T0 + 5 * SEC; assert.equal((await at(a, clock, [])).reason, 'FLAT');
  clock.t = T0 + 10 * SEC; assert.equal((await at(a, clock, [pos('BANUSDT')])).reason, 'OPEN', 'fast read sees the scalp');
  clock.t = T0 + 15 * SEC; assert.equal((await at(a, clock, [pos('BANUSDT')])).reason, 'OPEN');
  clock.t = T0 + 50 * SEC;
  const r = await at(a, clock, []);
  assert.equal(r.sent, true, 'settled at once: told from the fast read, before the next :00');
  assert.equal(sent.length, 1);
  // The next :00 summary (its own fresh read) and later fast reads send nothing more.
  for (const dt of [55, 60, 65, 120]) { clock.t = T0 + dt * SEC; assert.equal((await at(a, clock, [])).reason, 'FLAT'); }
  assert.equal(sent.length, 1);
});

test('a ledger event alone is not needed: the close is told after the settle, re-checked on each fast read', async () => {
  const clock = {t: T0}, sent = [], a = mk(dir(), clock, sent);
  const t = {owner: 'scalp', closedAt: T0 + 40 * SEC, netUSD: 8.1, final: false};
  let openCount = 1;
  const o = {ledger: () => ({trades: [t], openCount})};
  clock.t = T0 + 10 * SEC; await at(a, clock, [pos('BANUSDT')], o);
  clock.t = T0 + 45 * SEC; assert.equal((await at(a, clock, [], o)).reason, 'WAITING_SETTLE', 'the scalp record still open');
  openCount = 0;
  // Fast reads every 5 s while the settle is not in.
  for (let s = 50; s < 200; s += 5) { clock.t = T0 + s * SEC; assert.equal((await at(a, clock, [], o)).reason, 'WAITING_SETTLE'); }
  // The scalp's account-book settle lands ~150 s after the close (+ up to its 60 s check).
  Object.assign(t, {netUSD: 8.4, final: true});
  clock.t = T0 + 200 * SEC;
  const r = await at(a, clock, [], o);
  assert.equal(r.sent, true); assert.equal(r.settling, false);
  assert.match(sent[0], /누적 실현 <b>\+\$8\.40<\/b> \(약 \+₩12,000\) · 1건$/m);
  assert.doesNotMatch(sent[0], /정산 대기/);
  assert.ok(clock.t - (T0 + 40 * SEC) < GATE_FLAT_SETTLE_WAIT_MS, 'sent as soon as settled, before the 4-min limit');
});

test('4 minutes without a settle: sent with the estimate marked, by the fast reads', async () => {
  const clock = {t: T0}, sent = [], a = mk(dir(), clock, sent);
  const o = {ledger: () => ({trades: [{owner: 'manual', closedAt: T0 + 20 * SEC, netUSD: -1.5, final: false}], openCount: 0})};
  clock.t = T0 + 10 * SEC; await at(a, clock, [pos()], o);
  const since = T0 + 25 * SEC;
  let r;
  for (clock.t = since; ; clock.t += 5 * SEC) { r = await at(a, clock, [], o); if (r.sent) break; assert.equal(r.reason, 'WAITING_SETTLE'); }
  assert.ok(clock.t - since >= GATE_FLAT_SETTLE_WAIT_MS && clock.t - since < GATE_FLAT_SETTLE_WAIT_MS + 5 * SEC);
  assert.equal(r.settling, true); assert.match(sent[0], /정산 대기 포함/); assert.equal(sent.length, 1);
});

test('a new position seen by a fast read while waiting cancels the alert; its own close is told later', async () => {
  const clock = {t: T0}, sent = [], a = mk(dir(), clock, sent);
  let openCount = 1;
  const o = {ledger: () => ({trades: [], openCount})};
  clock.t = T0 + 5 * SEC; await at(a, clock, [pos('BANUSDT')], o);
  clock.t = T0 + 30 * SEC; assert.equal((await at(a, clock, [], o)).reason, 'WAITING_SETTLE');
  clock.t = T0 + 35 * SEC; assert.equal((await at(a, clock, [pos('SOLUSDT', 'SHORT')], o)).reason, 'REOPENED');
  assert.equal(a.store.venueFlat.GATEIO.pending, null);
  openCount = 0;
  clock.t = T0 + 5 * MIN; assert.equal((await at(a, clock, [pos('SOLUSDT', 'SHORT')], o)).reason, 'OPEN');
  assert.equal(sent.length, 0, 'nothing while a position is open again, even past 4 minutes');
  clock.t = T0 + 6 * MIN; assert.equal((await at(a, clock, [], o)).sent, true);
  assert.equal(sent.length, 1);
});

test('no duplicate: the fast read and the :00 summary at the same moment, and calls during a slow send, send once', async () => {
  const clock = {t: T0}, sent = [];
  let release;
  const slow = new Promise(r => { release = r; });
  const a = mk(dir(), clock, sent, {sendSummaryText: async t => { sent.push(t); await slow; return {ok: true}; }});
  await at(a, clock, [pos()]);
  clock.t += 30 * SEC;
  // Both callers at once with the same read (the :00 summary's fresh read also goes through the fast path).
  const p1 = at(a, clock, []), p2 = at(a, clock, []);
  clock.t += 5 * SEC; const p3 = at(a, clock, []);
  release();
  const rs = await Promise.all([p1, p2, p3]);
  assert.equal(rs.filter(r => r.sent).length, 1); assert.deepEqual(rs.slice(1).map(r => r.reason), ['FLAT', 'FLAT']);
  assert.equal(sent.length, 1);
});

test('an older read arriving late is ignored: a cached empty list does not start an alert, a cached list with positions does not cancel one', async () => {
  const clock = {t: T0}, sent = [], a = mk(dir(), clock, sent);
  clock.t = T0 + 10 * SEC; await at(a, clock, [pos()]);
  // The :00 summary falls back to a cached list read before the position appeared: ignored.
  assert.equal((await call(a, clock, [], {readAt: T0 + 2 * SEC})).reason, 'OLDER_READ');
  assert.equal(a.store.venueFlat.GATEIO.pending, null); assert.equal(a.store.venueFlat.GATEIO.sig, 'BTCUSDT|LONG');
  const o = {ledger: () => ({trades: [], openCount: 1})};
  clock.t = T0 + 40 * SEC; assert.equal((await at(a, clock, [], o)).reason, 'WAITING_SETTLE');
  assert.equal((await call(a, clock, [pos()], {...o, readAt: T0 + 12 * SEC})).reason, 'OLDER_READ');
  assert.ok(a.store.venueFlat.GATEIO.pending, 'the wait goes on');
  assert.equal(sent.length, 0);
});

test('a failed fast read is never "all closed" (NO_READ), and the state on disk is kept', async () => {
  const d = dir(), clock = {t: T0}, sent = [], a = mk(d, clock, sent);
  clock.t = T0 + 5 * SEC; await at(a, clock, [pos()]);
  for (const bad of [null, undefined, {}, 'x']) { clock.t += 5 * SEC; assert.equal((await at(a, clock, bad)).reason, 'NO_READ'); }
  assert.equal(sent.length, 0);
  assert.equal(a.store.venueFlat.GATEIO.sig, 'BTCUSDT|LONG');
  clock.t += 5 * SEC; assert.equal((await at(a, clock, [])).sent, true);
});

test('positions seen every 5 s: written to disk on a change, else at most once a minute', async () => {
  const d = dir(), clock = {t: T0}, sent = [], a = mk(d, clock, sent);
  const file = path.join(d, 'account-alerts.json');
  const disk = () => JSON.parse(fs.readFileSync(file, 'utf8')).venueFlat.GATEIO;
  await at(a, clock, [pos()]);
  assert.equal(disk().seenAt, T0, 'first sight written at once');
  for (let s = 5; s < 60; s += 5) { clock.t = T0 + s * SEC; await at(a, clock, [pos()]); }
  assert.equal(disk().seenAt, T0, 'same positions within a minute: not rewritten');
  assert.equal(a.store.venueFlat.GATEIO.seenAt, T0 + 55 * SEC, 'in memory it is current');
  clock.t = T0 + 57 * SEC; await at(a, clock, [pos(), pos('ETHUSDT', 'SHORT')]);
  assert.equal(disk().sig, 'BTCUSDT|LONG,ETHUSDT|SHORT', 'a change is written at once');
  clock.t = T0 + 2 * MIN; await at(a, clock, [pos(), pos('ETHUSDT', 'SHORT')]);
  assert.equal(disk().seenAt, T0 + 2 * MIN, 'written again after a minute');
  // A restart with the state on disk still tells a close (within the 30-min stale limit).
  clock.t = T0 + 3 * MIN;
  assert.equal((await at(mk(d, clock, sent), clock, [])).sent, true);
});

test('server wiring: every successful Gate.io position read feeds the all-closed check, without waiting for its send', () => {
  const src = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const read = src.slice(src.indexOf('const readGatePositions=async()=>{'), src.indexOf('return rows;', src.indexOf('const readGatePositions=async()=>{')));
  assert.match(read, /await gateAdapter\.positions\(\)/);
  assert.match(read, /\n\s*checkGateAllClosed\(rows,\{now:at,readAt:at\}\);/, 'called after the read succeeded, not awaited');
  assert.match(src, /await checkGateAllClosed\(flatPositions,\{now:at,readAt:/, 'the :00 summary still checks, with its read time');
  assert.match(src, /ev\?\.type==='OPENED'[^\n]*checkGateAllClosed\(\[\{symbol:ev\.symbol,direction:ev\.direction\}\]/, 'a scalp fill marks a position seen');
});

test('a scalp fill (OPENED event) closed before any read saw it: the next empty read tells it once', async () => {
  const clock = {t: T0}, sent = [], a = mk(dir(), clock, sent);
  clock.t = T0 + 1 * SEC; await at(a, clock, []);
  clock.t = T0 + 2 * SEC; assert.equal((await at(a, clock, [{symbol: 'BANUSDT', direction: 'LONG'}])).reason, 'OPEN', 'from the OPENED event');
  // A read that was in flight when the fill came, answering just after with the old (empty) list, waits for the
  // scalp's open record rather than sending.
  let openCount = 1;
  const o = {ledger: () => ({trades: [{owner: 'scalp', closedAt: T0 + 4 * SEC, netUSD: 2, final: true}], openCount})};
  clock.t = T0 + 3 * SEC; assert.equal((await at(a, clock, [], o)).reason, 'WAITING_SETTLE');
  openCount = 0;
  clock.t = T0 + 6 * SEC; assert.equal((await at(a, clock, [], o)).sent, true);
  assert.equal(sent.length, 1);
});
