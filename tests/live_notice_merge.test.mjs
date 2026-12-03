import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalNoticeAction, createLiveNoticeMerger } from '../public/live_notice_merge.js';

const SCALP_OPENED = {
  type: 'SCALP_LIVE_OPENED',
  symbol: 'BLESSUSDT',
  text: [
    '🟢 [단타] BLESSUSDT 롱 10배 진입 · 카피식 추매',
    '1/4 단계 · 평단 0.01455 · 다음 추매 0.01405',
    '익절 0.01480 (평단 +1.6% 수수료 뺀) · 마지막 선 −30% ROE · 최대 24시간',
  ].join('\n'),
};

const CONFIRMED_OPENED = {
  type: 'OPENED',
  symbol: 'BLESSUSDT',
  text: [
    '단타 | 신규 진입',
    'BLESSUSDT · 🟢 롱 · 10배',
    '수량 19,193.8 · 평균 진입가 0.014545 USDT',
    '증거금 약 27.9173821 USDT',
    '가용 증거금 787.755 USDT',
  ].join('\n'),
};

test('canonicalNoticeAction maps strategy and exchange-confirmed trade events to shared action keys', () => {
  assert.equal(canonicalNoticeAction('SCALP_LIVE_OPENED'), 'OPENED');
  assert.equal(canonicalNoticeAction('COPY_OPENED'), 'OPENED');
  assert.equal(canonicalNoticeAction('SCALP_LIVE_SCALE_IN_FILLED'), 'ADDED');
  assert.equal(canonicalNoticeAction('SCALP_LIVE_PARTIAL_TAKE_PROFIT'), 'REDUCED');
  assert.equal(canonicalNoticeAction('SCALP_LIVE_CLOSED'), 'CLOSED');
  assert.equal(canonicalNoticeAction('EXTERNAL_SIGNAL'), 'EXTERNAL_SIGNAL');
});

test('createLiveNoticeMerger merges SCALP_LIVE_OPENED + OPENED in both arrival orders with one shared tag', () => {
  for (const [first, second] of [[SCALP_OPENED, CONFIRMED_OPENED], [CONFIRMED_OPENED, SCALP_OPENED]]) {
    const merger = createLiveNoticeMerger({ windowMs: 90_000 });
    const r1 = merger.merge(first, 1_000_000);
    const r2 = merger.merge(second, 1_003_000);

    assert.equal(r1.tag, 'live-BLESSUSDT-OPENED');
    assert.equal(r2.tag, 'live-BLESSUSDT-OPENED');
    assert.equal(r1.merged, false);
    assert.equal(r2.merged, true);
    assert.equal(r2.renotify, false);
    assert.equal(r2.playSound, false);

    assert.equal(r2.title, '🟢 [단타] BLESSUSDT 롱 10배 진입 · 카피식 추매');
    assert.match(r2.body, /1\/4 단계 · 평단 0\.01455 · 다음 추매 0\.01405/);
    assert.match(r2.body, /수량 19,193\.8/);
    assert.match(r2.body, /증거금 약 27\.92 USDT/);
    assert.match(r2.body, /가용 787\.75 USDT/);
    assert.doesNotMatch(r2.body, /BLESSUSDT · 🟢 롱 · 10배/);
    assert.doesNotMatch(r2.body, /평균 진입가/);
  }
});

test('createLiveNoticeMerger keeps different symbols and expired windows separate', () => {
  const merger = createLiveNoticeMerger({ windowMs: 60_000 });
  const r1 = merger.merge(SCALP_OPENED, 1_000_000);
  const rOther = merger.merge({ ...CONFIRMED_OPENED, symbol: 'SOLUSDT' }, 1_002_000);
  const rExpired = merger.merge(CONFIRMED_OPENED, 1_070_000);

  assert.equal(r1.tag, 'live-BLESSUSDT-OPENED');
  assert.equal(rOther.tag, 'live-SOLUSDT-OPENED');
  assert.equal(rOther.merged, false);
  assert.equal(rExpired.merged, false);
  assert.equal(rExpired.renotify, true);
});
