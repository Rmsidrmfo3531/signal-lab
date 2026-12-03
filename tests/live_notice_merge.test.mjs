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
  type: 'MANUAL_OPEN',
  symbol: 'BLESSUSDT',
  text: [
    '단타 | 신규 진입',
    'BLESSUSDT · 🟢 롱 · 10배',
    '수량 19,193.8 · 평균 진입가 0.014545 USDT',
    '증거금 약 27.9173821 USDT',
    '가용 증거금 787.755 USDT',
  ].join('\n'),
};

const SCALP_PARTIAL_TP = {
  type: 'SCALP_LIVE_PARTIAL_TAKE_PROFIT',
  symbol: 'RIVERUSDT',
  text: [
    '💰 [단타] RIVERUSDT 숏 30% 부분 익절 확정',
    '청산 52.521 · 잔여 122.551 (러너 트레일링 중)',
  ].join('\n'),
};

const CONFIRMED_REDUCE = {
  type: 'MANUAL_REDUCE',
  symbol: 'RIVERUSDT',
  text: [
    '단타 | 부분 익절',
    'RIVERUSDT · 🔴 숏 · 5배',
    '청산 수량 52.521 · 잔여 122.551',
    '순손익 +$1.12 (거래소 체결 · 수수료 포함, 펀딩 제외)',
    '가용 증거금 1,531.2039 USDT',
    '체결 2026-12-03 11:35:00 KST',
  ].join('\n'),
};

test('canonicalNoticeAction maps MANUAL_* and strategy trade events to shared action keys', () => {
  assert.equal(canonicalNoticeAction('MANUAL_OPEN'), 'OPENED');
  assert.equal(canonicalNoticeAction('SCALP_LIVE_OPENED'), 'OPENED');
  assert.equal(canonicalNoticeAction('COPY_OPENED'), 'OPENED');
  assert.equal(canonicalNoticeAction('MANUAL_ADD'), 'ADDED');
  assert.equal(canonicalNoticeAction('SCALP_LIVE_SCALE_IN_FILLED'), 'ADDED');
  assert.equal(canonicalNoticeAction('MANUAL_REDUCE'), 'REDUCED');
  assert.equal(canonicalNoticeAction('SCALP_LIVE_PARTIAL_TAKE_PROFIT'), 'REDUCED');
  assert.equal(canonicalNoticeAction('PARTIAL_EXIT'), 'REDUCED');
  assert.equal(canonicalNoticeAction('MANUAL_SETTLED'), 'CLOSED');
  assert.equal(canonicalNoticeAction('SCALP_LIVE_CLOSED'), 'CLOSED');
  assert.equal(canonicalNoticeAction('EXTERNAL_SIGNAL'), 'EXTERNAL_SIGNAL');
});

test('createLiveNoticeMerger merges SCALP_LIVE_OPENED + MANUAL_OPEN in both arrival orders with one shared tag', () => {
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

test('createLiveNoticeMerger merges SCALP_LIVE_PARTIAL_TAKE_PROFIT + MANUAL_REDUCE cleanly without duplicating qty', () => {
  for (const [first, second] of [[SCALP_PARTIAL_TP, CONFIRMED_REDUCE], [CONFIRMED_REDUCE, SCALP_PARTIAL_TP]]) {
    const merger = createLiveNoticeMerger({ windowMs: 90_000 });
    const r1 = merger.merge(first, 2_000_000);
    const r2 = merger.merge(second, 2_004_000);

    assert.equal(r1.tag, 'live-RIVERUSDT-REDUCED');
    assert.equal(r2.tag, 'live-RIVERUSDT-REDUCED');
    assert.equal(r2.merged, true);
    assert.equal(r2.renotify, false);
    assert.equal(r2.playSound, false);

    assert.equal(r2.title, '💰 [단타] RIVERUSDT 숏 30% 부분 익절 확정');
    assert.match(r2.body, /청산 52\.521 · 잔여 122\.551 \(러너 트레일링 중\)/);
    assert.match(r2.body, /순손익 \+\$1\.12 · 가용 1,531\.2 USDT/);
    assert.doesNotMatch(r2.body, /청산 수량 52\.521/);
    assert.doesNotMatch(r2.body, /RIVERUSDT · 🔴 숏 · 5배/);
  }
});

test('createLiveNoticeMerger merges SCALP_LIVE_LADDER_ADD + MANUAL_ADD, SETTLED + MANUAL_SETTLED, and hyphenated symbols', () => {
  const merger = createLiveNoticeMerger({ windowMs: 90_000 });
  const ladderAdd = {
    type: 'SCALP_LIVE_LADDER_ADD',
    symbol: 'BLESS-USDT',
    text: [
      '➕ [단타] BLESSUSDT 롱 카피식 추매 2/4단계',
      '수량 +19,193.8 · 체결가 0.01405 · 평단 0.01455 → 0.01430',
      '2/4 단계 · 평단 0.01430 · 다음 추매 0.01356 · 익절 0.01454',
    ].join('\n'),
  };
  const manualAdd = {
    type: 'MANUAL_ADD',
    symbol: 'BLESSUSDT',
    text: [
      '단타 | 추가 진입',
      'BLESSUSDT · 🟢 롱 · 10배',
      '수량 +19,193.8 · 잔여 38,387.6',
      '추가 체결가 0.01405 USDT',
      '증거금 약 26.967289 USDT',
      '가용 증거금 760.788 USDT',
    ].join('\n'),
  };
  const r1 = merger.merge(ladderAdd, 3_000_000);
  const r2 = merger.merge(manualAdd, 3_002_000);
  assert.equal(r1.tag, 'live-BLESSUSDT-ADDED');
  assert.equal(r2.tag, 'live-BLESSUSDT-ADDED');
  assert.equal(r2.merged, true);
  assert.equal(r2.renotify, false);
  assert.match(r2.body, /증거금 약 26\.97 USDT · 가용 760\.79 USDT/);
  assert.doesNotMatch(r2.body, /추가 체결가/);

  const sigClose = {
    type: 'SETTLED',
    symbol: 'SOLUSDT',
    text: '✅ 전량 청산 · 신호 전략 SOLUSDT 롱\n익절 완료',
  };
  const manClose = {
    type: 'MANUAL_SETTLED',
    symbol: 'SOLUSDT',
    text: '자동 신호 | 전량 익절\nSOLUSDT · 🟢 롱 · 5배\n청산 수량 10\n순손익 +$25.40 (거래소 체결 · 수수료 포함, 펀딩 제외)\n가용 증거금 1,200.50 USDT',
  };
  const c1 = merger.merge(sigClose, 4_000_000);
  const c2 = merger.merge(manClose, 4_003_000);
  assert.equal(c1.tag, 'live-SOLUSDT-CLOSED');
  assert.equal(c2.tag, 'live-SOLUSDT-CLOSED');
  assert.equal(c2.merged, true);
  assert.match(c2.body, /순손익 \+\$25\.40 · 청산 수량 10 · 가용 1,200\.50 USDT/);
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
