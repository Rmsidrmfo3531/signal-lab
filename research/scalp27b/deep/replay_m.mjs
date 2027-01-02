// research/gate_scalp/replay.mjs with two changes: how the rest is sold after the target (env.tail) and a book that takes two kinds of trades (w.mode)
// Independent, offline replay. All account amounts are in points of a fixed initial 100.
// One instrument's path is simulated in isolation; the book below only sees events already due.
import {ladderSpacing, ladderTpPrice, shouldDelayLadderAdd} from '../../../scalp_ladder.mjs';
import {FILL_COSTS} from '../../../gate_strategy_variants.mjs';

export const MIN = 60_000, BAR = 5 * MIN, DAY = 1440 * MIN, KST = 540 * MIN;
const FUNDING = 480 * MIN;
const sum = xs => xs.reduce((acc, x) => acc + x, 0);
const count = (obj, key) => { obj[key] = (obj[key] || 0) + 1; };
export const kstDay = t => Math.floor((t + KST) / DAY);
export const dayStr = day => new Date(day * DAY).toISOString().slice(0, 10);
export const feeModel = Object.freeze({
  ...FILL_COSTS, maker: 0.0002, tradeThrough: 3, funding: 0.0001, extra: 0,
});
export const normal = Object.freeze({
  name: 'current', steps: Object.freeze([4, 2, 4, 6]), gap: 3, mult: 1.1, cap: 10, sideShort: 0.5,
  coin: 20, total: 60, share: 0.8, maxOpen: 3, adding: 2, daily: 10, hold: 360, full: 180,
  regularStop: 75, finalStop: 60, take: 0.8, partial: 20, trail: 0.3, delayAdd: 3,
  minScore: 75, trend: 'range', entry: 'market', adds: 'wait', patience: 5,
});

export function signalPass(w, p) {
  const score = p.noRsi ? w.scoreNoRsi : w.score;
  if (!Number.isFinite(score) || score < p.minScore || w.d < 0 && score < 75) return false;
  if (p.trend === 'range' && w.x?.trend !== 'range') return false;
  if (p.trend === 'legacy' && w.trend4h !== 'range') return false;
  if (p.trend === 'known' && !['up', 'down', 'range'].includes(w.x?.trend)) return false;
  if (p.trend === 'aligned' && !(w.x.trend === (w.d === 1 ? 'up' : 'down'))) return false;
  if (p.avoidGaps && w.x.gaps) return false;
  if (p.shortMove && w.d < 0 && !(w.movePct >= p.shortMove)) return false;
  return !p.filter || p.filter(w);
}

function tier(score) {
  return score >= 90 ? 1.4 : score >= 85 ? 1.25 : score >= 80 ? 1 : score >= 75 ? 0.75 : 0.5;
}

export function allocation(w, p) {
  const weight = p.flat ? 1 : tier(p.noRsi ? w.scoreNoRsi : w.score);
  const fraction = Math.min(1, p.share * weight * (w.d < 0 ? p.sideShort : 1));
  return p.coin * fraction * (p.size ? p.size(w) : 1);
}

export function entryEvent(w, p, env) {
  const rows = env.minute ? w.minute : w.bars;
  const ms = env.minute ? MIN : BAR;
  if (!rows?.length || !signalPass(w, p)) return null;
  const delay = (env.delay || 0) + (p.wait || 0);
  if (delay * MIN % ms !== 0) return null;
  const i = delay * MIN / ms;
  const row = rows[i];
  if (!row || row[0] !== w.entryAt + delay * MIN) return null;
  // A test on a subsequent closed bar can use only the prefix ending before the entry.
  if (p.confirm) {
    const until = (p.wait || 0) * MIN / ms;
    if (!Number.isInteger(until) || !until || rows[until-1]?.[0] !== w.entryAt + (until - 1) * ms ||
        !p.confirm(w, rows.slice(0, until))) return null;
  }
  if (p.drift != null && w.d * (row[1] / w.entry - 1) * 1e4 > p.drift + 1e-9) return null;
  return {w, t: row[0], i, rows, ms};
}

/** Return a price path scaled to one unit of reserved margin. A waiting order occupies a slot.
 * Executions use the open or an actual through-price; an unfilled limit earns no P&L.
 * A signal at t and a position closed inside the bar starting at t must overlap in the book.
 */
export function trade(event, p, env = {}) {
  const {w, t, i, rows, ms} = event;
  const costs = env.costs ? {...feeModel, ...env.costs} : feeModel;
  const d = w.d, lev = Math.min(w.lev, p.cap, p.leverage ? p.leverage(w) : Infinity);
  const spacing = ladderSpacing({atrPct: w.atr, leverage: lev, finalLineRoePct: p.regularStop,
    minPct: p.gap, atrMult: p.mult}).spacingPct / 100;
  const units = sum(p.steps);
  const timeline = env.trace ? [] : null;
  let qty = 0, avg = 0, margin = 0, fees = 0, funding = 0, cash = 0, impact = 0, turnover = 0;
  let filled = 0, last = 0, deadline = Infinity, target = 0, stop = 0, next = null;
  let entryAt = 0, entryPx = 0, addAt = null, fullAt = null, runnerAt = null;
  let peak = 0, timeout = 0, prevBar = 0, group = null, gaps = 0, ambiguous = 0;
  const price = (x, dir, bp) => x * (1 + dir * bp / 1e4);
  function fill(q, px, quote, fee) {
    fees += q * px * (fee + costs.extra / 1e4);
    turnover += q * px;
    impact += q * Math.abs(px - quote);
  }
  function buy(quote, time, limit, cap = null) {
    let px = limit ? quote : price(quote, d, filled ? costs.add : costs.entry);
    if (cap != null && d * (px - cap) > 0) px = cap;
    const amount = p.steps[filled] / units;
    const q = amount * lev / px;
    avg = (qty * avg + q * px) / (qty + q);
    qty += q;
    fill(q, px, quote, limit ? costs.maker : costs.fee);
    margin += amount;
    filled++;
    last = px;
    if (filled === 1) {
      entryAt = time;
      entryPx = px;
      deadline = time + p.hold * MIN;
    }
    if (filled === 2) addAt = time;
    if (filled === p.steps.length) {
      fullAt = time;
      deadline = Math.min(deadline, time + p.full * MIN);
    }
    const roe = filled === p.steps.length ? p.finalStop : p.regularStop;
    stop = price(avg, -d, roe * 100 / lev);
    next = filled < p.steps.length ? last * (1 - d * spacing) : null;
    const take = p.target ? p.target(w, filled) : p.take;
    target = ladderTpPrice({direction: w.direction, avg, tpNetPct: take});
  }
  function sell(q, quote, bp, limit = false) {
    const px = price(quote, -d, bp);
    fill(q, px, quote, limit ? costs.maker : costs.fee);
    cash += d * q * (px - avg);
    qty -= q;
  }
  function close(time, quote, reason, bp = costs.exit, limit = false) {
    const held = margin;
    if (qty > 0) sell(qty, quote, bp, limit);
    return {entryAt, entryPx, addAt, fullAt, runnerAt, exitAt: time, reason, lev, filled,
      held, net: cash - fees - funding, fees, funding, impact, turnover, timeline, gaps, ambiguous};
  }
  const cut = (time, px) => close(time, px, fullAt != null ? 'FINAL' : 'STOP', costs.stop);
  const through = costs.tradeThrough / 1e4;
  const offset = p.limitDistance ? p.limitDistance(w) : p.offset || 0;
  if (!Number.isFinite(offset) || offset < 0 || offset >= 100) return null;
  const order = p.entry === 'market' ? null : w.entry * (1 - d * offset / 100);
  const expires = t + p.patience * MIN;
  const miss = at => ({exitAt: at, filled: 0, reason: 'MISS', net: 0, timeline: null});
  for (let j = i; j < rows.length; j++) {
    const [at, o, h, l, c] = rows[j];
    const end = at + ms - 1;
    const high = d > 0 ? h : l, low = d > 0 ? l : h;
    if (prevBar && at - prevBar !== ms) gaps++;
    if (entryAt && Math.floor(at / FUNDING) > Math.floor(prevBar / FUNDING)) funding += qty * o * costs.funding;
    prevBar = at;
    let openedInside = false;
    if (!filled) {
      if (order == null) buy(o, at, false);
      else if (at >= expires) return miss(expires);
      else if (j === i && env.deferFirstFill) continue;
      else if (j === i && d * (o - order) <= 0) {
        // A marketable limit can take liquidity but cannot pay through its own cap.
        buy(o, at, false, order);
      }
      else if (d * (low - order) <= -order * through) {
        if (at + ms > expires) return miss(expires);
        buy(order, end, true);
        openedInside = true;
      } else if (at + ms >= expires) return miss(expires);
      else continue;
    }
    if (!runnerAt && !openedInside && d * (o - stop) <= 0 && (p.adds !== 'limit' || at >= deadline)) return cut(at, o);
    if (at >= deadline || runnerAt && at >= timeout) return close(at, o, 'TIME');
    if (runnerAt) {
      const floor = price(avg, d, 16);
      const prev = d > 0 ? Math.max(floor, peak * (1 - p.trail / 100)) : Math.min(floor, peak * (1 + p.trail / 100));
      if (d * (o - prev) <= 0) return close(at, o, 'RUNNER');
      if (d * (low - prev) <= 0) return close(end, prev, 'RUNNER');
      // Only a *closed* price can ratchet this approximation of the remaining runner.
      if (d * (c - peak) > 0) peak = c;
    } else {
      const bar5 = Math.floor(at / BAR);
      if (!group || group.bar !== bar5) group = {bar: bar5, o, h: o, l: o};
      let changed = openedInside;
      while (next != null && d * (low - next) <= 0) {
        const resting = p.adds === 'limit';
        const crossed = d * (o - next) < 0 && !changed;
        if (resting && d * (low - next) > -next * through) break;
        if (d * (next - stop) <= 0) break;
        const touch = crossed && !resting ? o : next;
        // Do not inspect the future close, final range or other side of this candle for the add decision.
        const bar = {o: group.o, h: Math.max(group.h, touch), l: Math.min(group.l, touch), c: touch};
        if (p.adds === 'wait' && shouldDelayLadderAdd({direction: w.direction, filled, bar, minStep: p.delayAdd}).delay) break;
        if (p.adds === 'none') break;
        if (!resting && Math.abs(price(touch, d, costs.add) / next - 1) > 0.011) break;
        buy(touch, end, resting);
        changed = true;
        if (!resting) break;
      }
      group.h = Math.max(group.h, h);
      group.l = Math.min(group.l, l);
      const hit = d * (high - target) >= through * target;
      const out = d * (low - stop) <= 0;
      if (hit && (out || changed)) ambiguous++;
      if (out) return cut(end, d * (o - stop) < 0 ? o : stop);
      // A bar may have reached its favorable extreme before the fill. Require the close on such bars.
      const first = at <= entryAt && env.deferFirstTake;
      if (hit && !first && (!changed || d * (c - target) >= target * through)) {
        if (p.partial >= 100) return close(end, target, 'TARGET', 0, true);
        sell(qty * p.partial / 100, target, 0, true);
        // The base case prices the trailing exit from its activated target, net of measured market impact.
        // It never credits the intrabar extreme. Another run carries the remaining quantity bar by bar.
        const tail = env.tail || 'close', tgt = target, fl = price(avg, d, 16);
        const line0 = d > 0 ? Math.max(fl, tgt * (1 - p.trail / 100)) : Math.min(fl, tgt * (1 + p.trail / 100));
        if (tail === 'base' || tail === 'close' && d * (c - tgt) <= 0) return close(end, tgt, 'TAKE');
        if (tail === 'line' && d * (c - line0) <= 0) return close(end, line0, 'RUNNER');
        if (tail === 'lineClose' && d * (c - line0) <= 0) return close(end, c, 'RUNNER');
        if (tail === 'worst' && d * (low - line0) <= 0) return close(end, line0, 'RUNNER');
        runnerAt = end;
        peak = tail === 'close' ? c : tail === 'next' ? tgt : d * (c - tgt) > 0 ? c : tgt;
        timeout = end + 120 * MIN;
      }
    }
    if (timeline) timeline.push([end, cash + d * (c - avg) * qty - fees - funding, qty * avg / lev, filled]);
  }
  if (!filled) return miss(expires);
  const b = rows.at(-1);
  return close(b[0] + ms - 1, b[4], 'TRUNCATED');
}

function reserve(p, at) {
  return p.result.runnerAt != null && p.result.runnerAt <= at ? p.margin : p.budget;
}
const openRisk = (positions, at) => positions.filter(p => p.result.runnerAt == null || p.result.runnerAt > at);
const netEquity = (realized, positions) => 100 + realized + sum(positions.map(p => p.live));

/** Process simultaneous closes/marks as one observation. No summing each trade's worst excursion. */
export function createBook(rules, options = {}) {
  const env = {trace: true, ...options};
  const trades = [], pending = [], daily = new Map(), rejects = {}, curve = [];
  const cooldown = new Map();
  let day = null, realized = 0, peak = 100, mdd = 0, draw = 0, low = 100, peakRealized = 100, closedDraw = 0;
  let lastEquity = 100, stopped = false, maxPositions = 0, peakMargin = 0, signals = 0, last = 0, finished = false;
  const dayAt = time => {
    const k = kstDay(time);
    if (day?.k === k) return day;
    day = {k, start: lastEquity, peak: lastEquity, net: 0, trades: 0, low: 0, locked: false, losses: new Map(), stops: new Set()};
    daily.set(k, day);
    return day;
  };
  const mark = time => {
    const y = dayAt(time);
    const eq = netEquity(realized, pending);
    lastEquity = eq;
    y.peak = Math.max(y.peak, eq);
    y.low = Math.min(y.low, eq - y.start);
    if (y.net <= -rules.daily * y.peak / 100) y.locked = true;
    if (rules.lock && eq <= y.start * (1 - rules.lock / 100)) y.locked = true;
    peak = Math.max(peak, eq);
    low = Math.min(low, eq);
    draw = Math.min(draw, eq - peak);
    mdd = Math.min(mdd, 100 * (eq / peak - 1));
    peakRealized = Math.max(peakRealized, 100 + realized);
    closedDraw = Math.min(closedDraw, 100 + realized - peakRealized);
    if (eq <= 0) stopped = true;
    if (env.curve) curve.push([time, eq, 100 + realized]);
  };
  function settle(position) {
    const {event, budget, result: r} = position;
    const {w} = event;
    if (!r.filled) {
      count(rejects, r.reason);
      return;
    }
    const profit = budget * r.net, k = dayAt(r.exitAt);
    k.net += profit;
    k.trades++;
    realized += profit;
    // Neon's symStop1 (2026-12-31): after a stop the coin is left alone until the next day (KST)
    if (r.reason === 'STOP' || r.reason === 'FINAL') k.stops.add(w.symbol);
    if (profit < 0) {
      k.losses.set(w.symbol, 1 + (k.losses.get(w.symbol) || 0));
      cooldown.set(w.symbol, r.exitAt + 120 * MIN);
    }
    const {timeline, ...details} = r;details.mode = w.mode;
    trades.push({...details, symbol: w.symbol, direction: w.direction, signalAt: w.entryAt,
      score: w.score, year: w.year, net: profit, budget, fees: r.fees * budget, funding: r.funding * budget,
      impact: r.impact * budget, turnover: r.turnover * budget, used: r.held * budget});
  }
  function advance(time) {
    while (pending.length) {
      let at = Infinity;
      for (const p of pending) at = Math.min(at, p.result.timeline?.[p.cursor]?.[0] ?? p.result.exitAt);
      if (at >= time) return;
      dayAt(at);
      for (let i = pending.length - 1; i >= 0; --i) {
        const p = pending[i];
        const item = p.result.timeline?.[p.cursor];
        if (item?.[0] === at) {
          p.live = item[1] * p.budget;
          p.margin = item[2] * p.budget;
          p.cursor++;
        }
        if (p.result.exitAt === at) {
          pending.splice(i, 1);
          settle(p);
        }
      }
      mark(at);
    }
  }
  function admit(e) {
    const {w, t} = e;
    const y = dayAt(t);
    if (stopped) return 'EXHAUSTED';
    if (y.locked) return 'DAILY';
    if (rules.pause && lastEquity <= y.start * (1 - rules.pause / 100)) return 'PAUSE';
    if (cooldown.get(w.symbol) > t) return 'COOLDOWN';
    if (y.losses.get(w.symbol) >= 2) return 'TWO_LOSSES';
    if (rules.symStop && y.stops.has(w.symbol)) return 'SYM_STOP_DAY';
    if (pending.some(p => p.event.w.symbol === w.symbol)) return 'DUPLICATE';
    const held = openRisk(pending, t);
    const deep = held.some(p => p.result.addAt != null && p.result.addAt < t);
    if (held.length >= (deep ? Math.min(rules.maxOpen, rules.adding) : rules.maxOpen)) return 'CAPACITY';
    if (rules.sideLimit && held.filter(p => p.event.w.d === w.d).length >= rules.sideLimit) return 'SIDE';
    const basis = env.compound ? lastEquity : 100;
    const available = Math.max(0, basis - sum(pending.map(p => p.margin)));
    const remaining = available * rules.total / 100 - sum(pending.map(p => reserve(p, t)));
    const desired = w.mode === 'side' ? (typeof env.sideShare === 'function' ? env.sideShare(w) : env.sideShare ?? 100 / 3) : allocation(w, rules) * available / 100;
    const budget = Math.min(desired, w.mode ? basis * (env.cap ?? 100) / 100 - sum(pending.map(p => reserve(p, t))) : remaining);
    if (w.mode === 'side' && budget < desired - 1e-6) return 'MARGIN';
    if (budget > lastEquity - sum(pending.map(p => reserve(p,t))) + 1e-9) return 'FUNDS';
    if (!(budget > 0.01 * basis)) return 'MARGIN';
    const result = env.execution ? env.execution(e, rules, env) : trade(e, rules, env);
    if (!result) return 'UNAVAILABLE';
    // Do not reserve a final filled amount known only in the future. Only the opening fill,
    // if executable at this timestamp, is used when sizing another simultaneous entry.
    const now = result.entryAt === t ? budget * rules.steps[0] / sum(rules.steps) : 0;
    pending.push({event: e, result, cursor: 0, budget, margin: now, live: 0});
    maxPositions = Math.max(maxPositions, pending.length);
    peakMargin = Math.max(peakMargin, sum(pending.map(p => reserve(p, t))) / basis * 100);
    return null;
  }
  function feed(e) {
    if (finished) throw Error('BOOK_FINISHED');
    if (!Number.isSafeInteger(e.t) || e.t < last) throw Error('UNSORTED_EVENTS');
    signals++;
    last = e.t;
    advance(e.t);
    const rejected = admit(e);
    if (rejected) count(rejects, rejected);
  }
  function finish() {
    if (finished) throw Error('BOOK_FINISHED');
    finished = true;
    advance(Infinity);
    const wins = trades.filter(t => t.net > 0);
    const gain = sum(wins.map(t => t.net)), loss = gain - realized;
    const days = [...daily.values()];
    const dailyNet = days.map(x => x.net);
    const outputs = trades.map(t => t.net);
    const summary = {
      signals, n: trades.length, wins: wins.length, wr: trades.length ? 100 * wins.length / trades.length : null,
      net: realized, profit: gain, loss, pf: loss > 1e-9 ? gain / loss : null, avg: trades.length ? realized / trades.length : null,
      mdd: env.trace ? mdd : null, draw: env.trace ? draw : null, closedDraw, low: env.trace ? low : null,
      worst: Math.min(0, ...outputs), best: Math.max(0, ...outputs), worstDay: Math.min(0, ...dailyNet),
      dayLow: env.trace ? Math.min(0, ...days.map(y => y.low)) : null, lossDays: dailyNet.filter(x => x < 0).length,
      bestDay: Math.max(0, ...dailyNet), days: days.filter(d => d.trades > 0).length, stopped,
      locked: days.filter(d => d.locked).length, maxPositions, peakMargin,
      deep: trades.filter(t => t.filled >= 3).length, fourth: trades.filter(t => t.filled >= 4).length,
      stops: trades.filter(t => t.reason === 'STOP' || t.reason === 'FINAL').length,
      finals: trades.filter(t => t.reason === 'FINAL').length, truncated: trades.filter(t => t.reason === 'TRUNCATED').length,
      ambiguous: trades.filter(t => t.ambiguous > 0).length, gaps: trades.filter(t => t.gaps > 0).length,
      fees: sum(trades.map(t => t.fees)), impact: sum(trades.map(t => t.impact)), funding: sum(trades.map(t => t.funding)),
      turnover: sum(trades.map(t => t.turnover)), used: sum(trades.map(t => t.used)),
    };
    return {summary, trades, rejects, curve, daily: days.filter(y => y.trades).map(y => [y.k, y.net, y.trades, y.low])};
  }
  return {feed, finish};
}

export function book(events, rules, options = {}) {
  const ledger = createBook(rules, options);
  for (const e of events) ledger.feed(e);
  return ledger.finish();
}

// Emit in an explicit, deterministic scan order. No performance information participates.
export const eventOrder = (a, b) => a.t - b.t || b.w.movePct - a.w.movePct || a.w.symbol.localeCompare(b.w.symbol);

export function replay(windows, change = {}, env = {}) {
  const p = {...normal, ...change};
  const events = windows.map(w => entryEvent(w, p, env)).filter(Boolean)
    .sort(eventOrder);
  return book(events, p, env);
}
