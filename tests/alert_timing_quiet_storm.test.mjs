import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TELEGRAM_PRIORITY,
  parseQuietHours,
  isKstQuietHour,
  applyQuietHoursToTelegram,
  TelegramStormBundler,
} from '../alert_timing.mjs';

test('parseQuietHours and isKstQuietHour handle overnight wrap and daytime windows accurately in KST', () => {
  const q1 = parseQuietHours('23:00-08:00');
  assert.deepEqual(q1, { enabled: true, from: '23:00', to: '08:00', allowTradeBreakthrough: true });
  assert.equal(parseQuietHours('off').enabled, false);
  assert.equal(parseQuietHours('9:05~17:30').from, '09:05');
  assert.equal(parseQuietHours('9:5~17:30').enabled, false);

  // 23:30 KST = 14:30 UTC
  assert.equal(isKstQuietHour(Date.parse('2026-12-27T14:30:00Z'), q1), true);
  // 07:59 KST = 22:59 UTC
  assert.equal(isKstQuietHour(Date.parse('2026-12-27T22:59:00Z'), q1), true);
  // 08:00 KST = 23:00 UTC (exclusive end)
  assert.equal(isKstQuietHour(Date.parse('2026-12-27T23:00:00Z'), q1), false);
  // 15:00 KST = 06:00 UTC
  assert.equal(isKstQuietHour(Date.parse('2026-12-27T06:00:00Z'), q1), false);

  // Daytime window 01:00-06:00 KST
  const q2 = parseQuietHours({ enabled: true, from: '01:00', to: '06:00' });
  assert.equal(isKstQuietHour(Date.parse('2026-12-26T16:30:00Z'), q2), true); // 01:30 KST
  assert.equal(isKstQuietHour(Date.parse('2026-12-26T21:00:00Z'), q2), false); // 06:00 KST

  // Equal start/end means disabled/empty window
  assert.equal(isKstQuietHour(Date.parse('2026-12-27T14:30:00Z'), { from: '23:00', to: '23:00' }), false);
});

test('applyQuietHoursToTelegram silences routine alerts at night while allowing trade fills & urgent warnings through', () => {
  const quiet = { enabled: true, from: '23:00', to: '08:00', allowTradeBreakthrough: true };
  const nightMs = Date.parse('2026-12-27T15:00:00Z'); // 00:00 KST
  const dayMs = Date.parse('2026-12-27T03:00:00Z'); // 12:00 KST

  const routineNight = applyQuietHoursToTelegram({ chat_id: '1', text: 'kimchi' }, { quiet, now: nightMs, priority: TELEGRAM_PRIORITY.NORMAL });
  assert.equal(routineNight.disable_notification, true);

  const routineDay = applyQuietHoursToTelegram({ chat_id: '1', text: 'kimchi' }, { quiet, now: dayMs, priority: TELEGRAM_PRIORITY.NORMAL });
  assert.equal(routineDay.disable_notification, undefined);

  const tradeNight = applyQuietHoursToTelegram({ chat_id: '1', text: 'filled' }, { quiet, now: nightMs, priority: TELEGRAM_PRIORITY.TRADE });
  assert.equal(tradeNight.disable_notification, undefined);

  const urgentNight = applyQuietHoursToTelegram({ chat_id: '1', text: 'liq 1.5%' }, { quiet, now: nightMs, priority: TELEGRAM_PRIORITY.NORMAL, urgent: true });
  assert.equal(urgentNight.disable_notification, undefined);

  const explicitLoud = applyQuietHoursToTelegram({ chat_id: '1', text: 'x', disable_notification: false }, { quiet, now: nightMs });
  assert.equal(explicitLoud.disable_notification, false);
});

test('TelegramStormBundler sends first 5 alerts individually, bundles 6th+ into a single digest, and bypasses urgent alerts', async () => {
  let clock = 1_700_000_000_000;
  const sent = [];
  const bundler = new TelegramStormBundler({
    enabled: true,
    windowMs: 10 * 60_000,
    maxIndividual: 5,
    flushDelayMs: 5000,
    now: () => clock,
    setTimer: () => 1,
    clearTimer: () => {},
  });
  const send = async (text, meta) => { sent.push({ text, meta }); };

  for (let i = 1; i <= 5; i++) {
    const r = await bundler.submit({ key: 'kimchi', title: '김프 급등', summary: `COIN${i} +5%`, text: `Alert ${i}`, dedupeKey: `COIN${i}`, send });
    assert.equal(r.bundled, false);
  }
  assert.equal(sent.length, 5);

  // 6th, 7th, and duplicate 7th get buffered
  const r6 = await bundler.submit({ key: 'kimchi', title: '김프 급등', summary: 'COIN6 +6%', text: 'Alert 6', dedupeKey: 'COIN6', send });
  const r7 = await bundler.submit({ key: 'kimchi', title: '김프 급등', summary: 'COIN7 +7%', text: 'Alert 7', dedupeKey: 'COIN7', send });
  const r7dup = await bundler.submit({ key: 'kimchi', title: '김프 급등', summary: 'COIN7 +8%', text: 'Alert 7b', dedupeKey: 'COIN7', send });
  assert.equal(r6.bundled, true);
  assert.equal(r7.buffered, 2);
  assert.equal(r7dup.buffered, 2, 'dedupeKey replaces buffered entry instead of duplicating');

  // Urgent bypasses buffer immediately
  const rUrg = await bundler.submit({ key: 'kimchi', title: '김프 급등', summary: 'URGENT', text: 'URGENT ALERT', urgent: true, send });
  assert.equal(rUrg.urgent, true);
  assert.equal(sent.length, 6);

  // Flushing sends one digest containing both deduplicated coins
  await bundler.flush('kimchi');
  assert.equal(sent.length, 7);
  assert.equal(sent[6].meta.bundled, true);
  assert.match(sent[6].text, /김프 급등.*2건 동시 감지/);
  assert.match(sent[6].text, /COIN6 \+6%/);
  assert.match(sent[6].text, /COIN7 \+8%/);

  // After window passes, individual sends resume
  clock += 11 * 60_000;
  const rAfter = await bundler.submit({ key: 'kimchi', title: '김프 급등', summary: 'COIN9 +4%', text: 'Alert 9', send });
  assert.equal(rAfter.bundled, false);
  bundler.stop();
});
