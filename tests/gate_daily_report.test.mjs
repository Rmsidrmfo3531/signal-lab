// Gate.io 하루 손익 at midnight (user 2026-12-13 "자정마다 단타로 얼마나 벌었고 수동으로 얼마를 벌었고 총 얼마나 벌었는지").
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {AccountAlerts,formatGateDailyReport} from '../account_alerts.mjs';

const KST = 9 * 3600000, mid = day => Date.parse(`${day}T00:00:00+09:00`);
const scalp = [
  {closedAt: mid('2026-12-13') + 3600000, netUSD: 4.5}, {closedAt: mid('2026-12-13') + 7200000, netUSD: -1.25},
  {closedAt: mid('2026-12-13') + 86399000, netUSD: 2}, {closedAt: mid('2026-12-14') + 1000, netUSD: 99}, {closedAt: mid('2026-12-12') + 1000, netUSD: 50},
  {closedAt: mid('2026-12-13') + 9000000, netUSD: null},
];
const manual = [{closedAt: mid('2026-12-13') + 5000000, netUSD: 10}, {closedAt: mid('2026-12-12') + 5000000, netUSD: 3}];

test('the day report: 단타 from the scalp own closes, 합계 from the Gate account book, 수동 = 합계 - 단타', () => {
  const t = formatGateDailyReport({day: '2026-12-13', scalpClosed: scalp, manualClosed: manual, dailyByDay: {'2026-12-13': 12.75, '2026-12-12': 1}});
  assert.match(t, /하루 손익 · 2026-12-13/);
  assert.match(t, /단타: <b>\+\$5\.25<\/b> \(3건 · 승 2\)/);
  assert.match(t, /수동: <b>\+\$7\.50<\/b> \(1건\)/);
  assert.match(t, /합계: <b>\+\$12\.75<\/b>/);
  assert.doesNotMatch(t, /99|50\.00/);
  const loss = formatGateDailyReport({day: '2026-12-13', scalpClosed: scalp, dailyByDay: {'2026-12-13': -3}});
  assert.match(loss, /수동: <b>−\$8\.25<\/b>/); assert.match(loss, /합계: <b>−\$3\.00<\/b>/);
  const none = formatGateDailyReport({day: '2026-12-13', scalpClosed: [], dailyByDay: null});
  assert.match(none, /단타: <b>\+\$0\.00<\/b> \(0건\)/); assert.match(none, /합계: <b>—<\/b>/); assert.match(none, /읽지 못해/);
  assert.match(formatGateDailyReport({day: '2026-12-13', dailyByDay: {}, late: true}), /늦게 읽혀/);
});

test('sent once at midnight for the day just ended, after a fresh account-book read; first start mid-day sends nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdr-'));
  let now = mid('2026-12-13') + 12 * 3600000; const sent = [], asked = [];
  const mk = () => new AccountAlerts({directory: dir, now: () => now, sendText: async t => { sent.push(t); return {ok: true}; }});
  const a = mk();
  const args = d => ({scalpClosed: scalp, manualClosed: manual, daily: d, refresh: w => asked.push(w)});
  assert.equal((await a.checkGateDailyReport(args({at: now, byDay: {}}))).reason, 'INITIALIZED');
  assert.equal((await a.checkGateDailyReport(args({at: now, byDay: {}}))).reason, 'ALREADY_SENT');
  now = mid('2026-12-14') + 2000;
  const old = {at: mid('2026-12-13') + 86100000, byDay: {'2026-12-13': 11}};
  assert.equal((await a.checkGateDailyReport(args(old))).reason, 'WAITING_FOR_READ');
  assert.deepEqual(asked, [mid('2026-12-14') - 1], 'one fresh read asked, for a close just before midnight');
  now += 60000; await a.checkGateDailyReport(args(old));
  assert.equal(asked.length, 1); assert.equal(sent.length, 0);
  const r = await a.checkGateDailyReport(args({at: mid('2026-12-14') + 55000, byDay: {'2026-12-13': 12.75}}));
  assert.equal(r.sent, true); assert.equal(r.day, '2026-12-13'); assert.match(sent[0], /합계: <b>\+\$12\.75/);
  assert.doesNotMatch(sent[0], /늦게/);
  assert.equal((await a.checkGateDailyReport(args({at: now, byDay: {}}))).reason, 'ALREADY_SENT');
  assert.equal((await mk().checkGateDailyReport(args({at: now, byDay: {}}))).reason, 'ALREADY_SENT', 'kept across a restart');
  // A read that never comes: sent after 5 minutes, marked late.
  now = mid('2026-12-15') + 5 * 60000 + 1000;
  const late = await a.checkGateDailyReport(args({at: mid('2026-12-14') + 3600000, byDay: {'2026-12-14': 0}}));
  assert.equal(late.sent, true); assert.match(late.text, /늦게 읽혀/);
  // Off with the daily-report switch; force sends today so far.
  a.store.dailyReport = false;
  now = mid('2026-12-16') + 120000;
  assert.equal((await a.checkGateDailyReport(args({at: now, byDay: {}}))).reason, 'DISABLED');
  const f = await a.checkGateDailyReport({...args({at: now, byDay: {}}), force: true});
  assert.equal(f.day, '2026-12-16'); assert.equal(a.store.lastGateDailyReportDay, '2026-12-14', 'force does not mark a day');
  assert.equal(KST, 9 * 3600000);
});
