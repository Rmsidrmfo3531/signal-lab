// Same score for every book. Only the features observable at the time of
// the scan cross this boundary. In particular no later P&L or filled price.
import {atr1hFromBars, ladderReplayConfig, prepareReplaySignal} from './daily_backtest.mjs';
import {fiveMinuteIndicators} from './research/gate_scalp/context.mjs';
import {BAR, MIN} from './research/gate_scalp/replay.mjs';
import {MODEL} from './gate_reversal_engine.mjs';

export const validSymbol = symbol => typeof symbol === 'string' && /^[A-Z0-9]{1,30}USDT$/.test(symbol);
const positive = x => Number.isFinite(x) && x > 0;
const finiteOrNull = x => Number.isFinite(x) ? x : null;

// Freeze a public, reproducible gate. The live toggle, current direction,
// balances and position count cannot leak into the paper allocation.
const config = ladderReplayConfig({minScore: 75, leverage: 10, adaptiveLeverage: true,
  blockBShort: true, shortMinMovePct: 0, sides: ['LONG', 'SHORT']}, {name:'reversal'});

export function signalKey(r, now, start) {
  if (r?.kind !== 'MOVE_REVERSAL' || r.trigger && r.trigger !== 'SCAN' ||
      !validSymbol(r.symbol) || !['LONG','SHORT'].includes(r.direction) ||
      !Number.isSafeInteger(r.at) || !Number.isSafeInteger(r.barAt) ||
      r.at > now || r.at < start || r.at < now - BAR) return null;
  const close = Math.ceil(r.barAt / BAR) * BAR;
  if (close < start || r.at < close || r.at >= close + BAR || close < now - BAR) return null;
  return {close, key: [close,r.symbol,r.direction].join('|')};
}

function enrichment(symbol, close, reference, bars, closed) {
  const cached = closed?.(symbol, 192, close) ?? closed?.(symbol, 60, close);
  const stream = Array.isArray(cached) && cached.at(-1)?.[0] === close - BAR &&
    Math.abs(cached.at(-1)[4] / reference - 1) < 1e-6
    ? cached.map(r => ({t:r[0], o:r[1], h:r[2], l:r[3], c:r[4], q:r[7]})) : [];
  const paper = (bars?.get(symbol) ?? []).filter(r => r.t < close && r.t >= close - 20 * 60 * MIN);
  // Do not merge two partially populated series. The latest *closed hour*
  // must be available, not merely fifteen historic candles from a past trade.
  const boundary = Math.floor(close / 3_600_000) * 3_600_000;
  let atr1h = null;
  for (const rows of [stream, paper]) {
    const complete = rows.filter(r => r.t < boundary).slice(-180);
    if (complete.length !== 180 || complete.some((r, i) => r.t !== boundary - (180-i)*BAR ||
        ![r.o, r.h, r.l, r.c].every(positive))) continue;
    const n = atr1hFromBars(complete, close);
    if (positive(n)) { atr1h = n; break; }
  }
  let data = null;
  if (stream.length >= 60) {
    const rows = stream.slice(-60).map(r=>[r.t,r.o,r.h,r.l,r.c,r.q]);
    if (rows.every(r => r.slice(1).every(positive))) data = fiveMinuteIndicators(rows);
  }
  return {atr1h, five: data ? {rsi:data.rsi, rsiDelta:data.rsiDelta, divergence:data.divergence, adx:data.adx, mfi:data.mfi,
    vwap:data.vwap, poc:data.poc} : null};
}

export function candidate(r, stamp, {now, bars, closed}) {
  const {key, close} = stamp;
  if (now >= close + MODEL.quoteTimeoutMs) return {reason: 'LATE'};
  if (!['up','down','range'].includes(r.trend4h)) return {reason:'MISSING_TREND'};
  if (r.trend4h !== 'range' && r.btcTrend4h !== 'range') return {reason:'TREND'};
  const reference = r.candle?.close;
  if (!positive(reference) || !positive(r.atr)) return {reason:'MISSING_INPUT'};
  const {sig, reason} = prepareReplaySignal(r, config);
  if (!sig || !Number.isFinite(sig.score) || sig.score < 75) return {reason: reason ?? 'SCORE'};
  const observation = enrichment(r.symbol, close, reference, bars, closed);
  // A just-started WS cache may hold 60 closes, less than 15 full hours.
  // Reuse the scanner's already observed ATR, never a later trade or fill.
  const atr1h = positive(r.signalAtr1hPct) ? r.signalAtr1hPct : observation.atr1h;
  const five = observation.five;
  const rank = r.universe?.rank;
  const record = {
    key, symbol:r.symbol, direction:r.direction, d:r.direction === 'LONG' ? 1 : -1,
    close, signalAt:r.at, registered:now, score:sig.score, grade:sig.grade,
    reference, lev:sig.leverage, rank:Number.isSafeInteger(rank) && rank>0 ? rank : null,
    move:finiteOrNull(r.evidence?.movePct), retrace:finiteOrNull(r.evidence?.retracedPct),
    oi:finiteOrNull(r.score?.orderflow?.oiChange30mPct), cvd:finiteOrNull(r.score?.orderflow?.dirDeltaNorm),
    fundingPct:finiteOrNull(r.score?.orderflow?.fundingRatePct), atr1h, five,
    trend:r.trend4h, btcTrend:['up','down','range'].includes(r.btcTrend4h) ? r.btcTrend4h : null,
  };
  return {record};
}

// Gate can send partial rows. A retained last or mark must not impersonate
// a new price. Require both to advance and both to be within the freshness bound.
// Signal decisions use the local receipt clock throughout, never a mix of seconds and ms.
export function usableQuote(q, previous, now) {
  if (!positive(q?.last) || !positive(q.mark) || !Number.isSafeInteger(q.at) ||
      q.at <= (previous ?? 0) || q.at > now || now-q.at > MODEL.freshMs) return false;
  // If Gate supplies an exchange timestamp, reject clearly delayed or
  // future-dated pushes even if the local socket has just delivered them.
  if (Number.isFinite(q.exchangeAt) && q.exchangeAt >= 1e9) {
    const source = q.exchangeAt < 1e11 ? q.exchangeAt * 1000 : q.exchangeAt;
    if (Math.abs(now - source) > MODEL.gapMs) return false;
  }
  return [q.lastAt,q.markAt].every(t => Number.isSafeInteger(t) && t <= q.at &&
    t > (previous ?? 0) && now-t <= MODEL.freshMs);
}
