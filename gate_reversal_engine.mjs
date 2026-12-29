// Forward Gate research only. One-way inputs: a normalized signal and public
// mark/last observations. No clock, network, storage, wallet or execution client.
import {ladderHoldDeadline, ladderSpacing, ladderTpPrice, shouldDelayLadderAdd} from './scalp_ladder.mjs';
import {normal, allocation, MIN, BAR, feeModel, signalPass} from './research/gate_scalp/replay.mjs';
import {finalists} from './research/gate_scalp/candidates.mjs';

const five = Object.freeze([1, 2, 4, 8, 16]);
const profile = (label, patch = {}) => Object.freeze({...normal, label, ...patch});
export const ARMS = Object.freeze({
  current: profile('현행형'),
  currentFast: profile('현행형 · 즉시', {adds: 'market'}),
  grow: profile('초기 축소 · 대기', finalists.grow),
  growFast: profile('초기 축소 · 즉시', {...finalists.grow, adds: 'market'}),
  growRest: profile('초기 축소 · 지정가', {...finalists.grow, adds: 'limit'}),
  fiveFast: profile('5단 · 즉시', {steps: five, adds: 'market'}),
  fiveRest: profile('5단 · 지정가', {steps: five, adds: 'limit'}),
  stepFlat: profile('종목 횡보 · 단계별 익절', finalists.stepFlat),
  recoverFlat: profile('종목 횡보 · 회복 익절', {...finalists.recover, trend:'range', filter:undefined}),
  recover: profile('종목 또는 BTC 횡보 · 회복 익절', finalists.recover),
});
// Core 4 arms kept active in forward observation; the other 6 proved redundant or inferior
// and are retired by default without altering ARMS (so existing checkpoint signatures stay valid).
export const ACTIVE_ARMS = Object.freeze(['current', 'growFast', 'stepFlat', 'recover']);
export const RETIRED_ARMS = Object.freeze(Object.keys(ARMS).filter(id => !ACTIVE_ARMS.includes(id)));
export const MODEL = Object.freeze({
  maxAddDrift: .011, capitalKRW: 9_000_000, fees: feeModel, entryMs: 10_000, freshMs: 5000,
  marketMs: 2000, quoteTimeoutMs: 70_000, runnerMs: 120 * MIN,
  tailRank: 120, tailScale: 0.5, gapMs: 15_000, breakEvenBps: 16,
});
const FUND = 8 * 60 * MIN;
const through = feeModel.tradeThrough / 10_000;
const price = (px, d, bps) => px * (1 + d * bps / 10_000);
const unitSum = weights => weights.reduce((a, b) => a + b, 0);

// The extra universe is deliberately scoped to the recovery experiment.
// Changing its coverage must not admit a non-range setup into the control.
export function accepts(s, arm) {
  return signalPass({...s, x:{trend:s.trend}, btc:{trend:s.btcTrend}},arm);
}

export function budget(s, arm, capital) {
  return capital * allocation(s, arm) / 100 * (s.rank === null || s.rank > MODEL.tailRank ? MODEL.tailScale : 1);
}

// Valuation is a mark-to-market after charges already incurred. The hypothetical
// fee for closing an open trade is only charged on its eventual exit.
export const marked = p => p.realized + p.d * p.qty * (p.mark - p.avg) - p.fees - p.funding;
function record(p, t, type, qty, px, maker, quote) {
  const notional = px * qty;
  const fee = notional * (maker ? feeModel.maker : feeModel.fee);
  p.turnover += notional;
  p.fees += fee;
  // Slippage is embedded in px, never deducted from cash again.
  p.impact += qty * Math.abs(px - quote);
  p.fills.push({at: t, type, qty, px, maker, fee});
}

function buy(p, arm, t, px, maker, quote) {
  const part = p.reserve * arm.steps[p.n] / unitSum(arm.steps);
  const qty = part * p.lev / px;
  p.avg = (p.avg * p.qty + px * qty) / (p.qty + qty);
  p.qty += qty;
  p.margin += part;
  record(p, t, p.n ? 'ADD' : 'ENTRY', qty, px, maker, quote);
  p.n++;
  if (p.n === 2) p.addAt = t;
  const full = p.n === arm.steps.length;
  if (full) p.fullAt = t;
  p.deadline = ladderHoldDeadline({openedAt: p.entryAt, maxHoldMin: arm.hold,
    fullStepMaxHoldMin: arm.full, full, lastFillAt: t}).at;
  p.stop = p.avg * (1 - p.d * (full ? arm.finalStop : arm.regularStop) / (100 * p.lev));
  p.next = full ? null : px * (1 - p.d * p.spacing / 100);
  p.tp = ladderTpPrice({direction: p.direction, avg: p.avg, takerRate: .0006,
    reservePct: .0004, tpNetPct: arm.target ? arm.target(p, p.n) : arm.take});
  p.addDue = null;
  p.waiting = false;
}

function sell(p, t, qty, px, maker, quote, type) {
  record(p, t, type, qty, px, maker, quote);
  p.realized += p.d * qty * (px - p.avg);
  p.qty -= qty;
}

export function openTrade(s, arm, reserve, q, limit = null, cap = null) {
  const lev = Math.min(s.lev, arm.cap);
  const spacing = ladderSpacing({atrPct: s.atr1h, leverage: lev, finalLineRoePct: arm.regularStop,
    minPct: arm.gap, atrMult: arm.mult}).spacingPct;
  const t = q.at;
  const p = {...s, reserve, lev, spacing, entryAt: t, at: t, n: 0, qty: 0, margin: 0, avg: 0,
    funding: 0, fees: 0, realized: 0, turnover: 0, impact: 0,
    mark: q.mark, last: q.last, fills: [], gaps: 0, delayed: 0, skipped: 0, runnerAt: null, fullAt: null, addAt: null,
    out: null, bar: {bucket: Math.floor(t / BAR), o: q.last, h: q.last, l: q.last}};
  const market = price(q.last, p.d, feeModel.entry);
  const entry = cap !== null && p.d * (market - cap) > 0 ? cap : market;
  buy(p, arm, t, limit ?? entry, limit !== null, limit ?? q.last);
  p.entryDriftBp = p.d * (p.avg / p.reference - 1) * 10_000;
  if (p.d * (p.mark - p.stop) <= 0) armExit(p, t, 'STOP');
  p.mae = Math.min(0, marked(p));
  return p;
}

function armExit(p, t, reason) {
  p.addDue = null;
  p.out = {due: t + MODEL.marketMs, reason};
}

function runner(p, arm, t) {
  const sign = p.d;
  const peak = sign * Math.max(p.mark * sign, p.last * sign);
  if (p.peak === undefined || sign * (peak - p.peak) > 0) p.peak = peak;
  const floor = price(p.avg, sign, MODEL.breakEvenBps);
  const trail = p.peak * (1 - sign * arm.trail / 100);
  if (t >= Math.min(p.deadline, p.runnerAt + MODEL.runnerMs)) armExit(p, t, 'RUNNER_TIME');
  else if (Math.min(sign * p.mark, sign * p.last) <= Math.max(sign * floor, sign * trail)) armExit(p, t, 'TRAIL');
}

function clockAndBar(p, q) {
  const intervals = Math.floor(q.at / FUND) - Math.floor(p.at / FUND);
  // A long outage is unknown, not a series of fictitious fills. Record the gap.
  if (q.at - p.at > MODEL.gapMs) p.gaps++;
  p.funding += intervals * feeModel.funding * p.qty * q.last;
  p.at = q.at;
  p.last = q.last;
  p.mark = q.mark;
  const bucket = Math.floor(q.at / BAR);
  if (p.bar.bucket !== bucket) p.bar = {bucket, o: q.last, h: q.last, l: q.last};
  p.bar.h = Math.max(p.bar.h, q.last);
  p.bar.l = Math.min(p.bar.l, q.last);
  p.mae = Math.min(p.mae, marked(p));
}

// Market actions are decisions now and fills on a later traded price. If
// protection fires in between, cancel the pending simulated add. The passive
// case represents levels already resting; price must pass them, not just touch.
export function advanceTrade(p, arm, q) {
  const {at: t, last, mark} = q;
  if (t <= p.at) return null;
  clockAndBar(p, q);
  if (p.out) {
    if (q.lastAt < p.out.due) return null;
    const {reason} = p.out;
    const stop = reason === 'FINAL' || reason === 'STOP';
    sell(p, t, p.qty, price(last, -p.d, stop ? feeModel.stop : feeModel.exit), false, last, reason);
    return reason;
  }
  if (p.runnerAt) {
    runner(p, arm, t);
    return null;
  }
  const d = p.d;
  if (arm.adds === 'limit') {
    while (p.next !== null && d * (last - p.next * (1 - d * through)) <= 0) {
      buy(p, arm, t, p.next, true, p.next);
    }
  }
  if (d * (mark - p.stop) <= 0) {
    armExit(p, t, p.fullAt ? 'FINAL' : 'STOP');
  } else if (t >= p.deadline) {
    armExit(p, t, 'TIME');
  } else if (d * (last - p.tp * (1 + d * through)) >= 0) {
    p.addDue = null;
    if (arm.partial === 100) {
      sell(p, t, p.qty, p.tp, true, p.tp, 'TAKE');
      return 'TAKE';
    }
    sell(p, t, p.qty * arm.partial / 100, p.tp, true, p.tp, 'PARTIAL');
    p.runnerAt = t;
    p.deadline = Math.min(p.deadline, t + MODEL.runnerMs);
    p.next = null;
    runner(p, arm, t);
  } else if (arm.adds !== 'limit' && p.next !== null) {
    if (p.addDue !== null && q.lastAt >= p.addDue) {
      const px = price(last, d, feeModel.add);
      if (Math.abs(px / p.next - 1) > MODEL.maxAddDrift) {
        // Do not invent a successful add in a gap or chase a bounce.
        p.addDue = null;
        p.skipped++;
        return null;
      }
      buy(p, arm, t, px, false, last);
      // Re-evaluate the tighter final line on the very same mark.
      if (d * (mark - p.stop) <= 0) armExit(p, t, p.fullAt ? 'FINAL' : 'STOP');
    } else if (p.addDue === null && d * (mark - p.next) <= 0) {
      const wait = arm.adds === 'wait' && shouldDelayLadderAdd({direction: p.direction, filled: p.n,
        bar: {...p.bar, c: last}, minStep: arm.delayAdd}).delay;
      if (wait && !p.waiting) p.delayed++;
      p.waiting = wait;
      if (!wait) p.addDue = t + MODEL.marketMs;
    }
  }
  p.mae = Math.min(p.mae, marked(p));
  return null;
}

export function limitReached(s, last, level) {
  return s.d * (last - level * (1 - s.d * through)) <= 0;
}
