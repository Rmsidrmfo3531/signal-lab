// Historical inputs: [start ms, open, high, low, close, USD turnover, close ms, settled funding].
// The decision is made after a bar closes. Exclude the forming bar even if the archive knows its final price.
import {fourHourTrend} from '../../scalp_reversal.mjs';

export const H4 = 14_400_000;
const last = xs => xs[xs.length - 1];
const sum = xs => xs.reduce((a, b) => a + b, 0);
const ratio = (x, y) => y > 0 ? 100 * (x / y - 1) : null;

export function indexBefore(rows, at) {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid][0] < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Wilder smoothing, with simple mean seed. */
function wilder(values, period) {
  if (values.length < period) return [];
  let avg = sum(values.slice(0, period)) / period;
  const out = [avg];
  for (const value of values.slice(period)) {
    avg += (value - avg) / period;
    out.push(avg);
  }
  return out;
}

export function momentum(rows, period = 14) {
  if (rows.length < period * 2) return null;
  const gain = [], loss = [], tr = [], plus = [], minus = [];
  for (let i = 1; i < rows.length; i++) {
    const [, , h, l, c] = rows[i], prev = rows[i - 1];
    const up = h - prev[2], down = prev[3] - l;
    plus.push(up > 0 && up > down ? up : 0);
    minus.push(down > 0 && down > up ? down : 0);
    tr.push(Math.max(h - l, Math.abs(h - prev[4]), Math.abs(l - prev[4])));
    gain.push(Math.max(c - prev[4], 0));
    loss.push(Math.max(prev[4] - c, 0));
  }
  const g = wilder(gain, period), l = wilder(loss, period);
  const rsi = g.map((x, i) => x + l[i] ? 100 * x / (x + l[i]) : 50);
  const p = wilder(plus, period), m = wilder(minus, period);
  const dx = p.map((x, i) => x + m[i] ? 100 * Math.abs(x - m[i]) / (x + m[i]) : 0);
  const atr = last(wilder(tr, period));
  const slope = last(p) - last(m);
  return {
    adx: last(wilder(dx, period)), di: atr ? 100 * slope / atr : 0, atr4: 100 * atr / last(rows)[4],
    rsi: last(rsi), rsiDelta: last(rsi) - rsi.at(-4),
    // Compare two completed, non-overlapping windows. No centered swing that requires future bars.
    divergence: divergence(rows, rsi),
  };
}

function divergence(rows, rsi) {
  if (rsi.length < 12) return null;
  const prices = rows.slice(-12), values = rsi.slice(-12);
  function extreme(start, col, sign) {
    let best = start;
    for (let i = start + 1; i < start + 6; i++) {
      if (sign * (prices[i][col] - prices[best][col]) > 0) best = i;
    }
    return best;
  }
  const a = extreme(0, 3, -1), b = extreme(6, 3, -1);
  const u = extreme(0, 2, 1), v = extreme(6, 2, 1);
  const bull = prices[b][3] < prices[a][3] && values[b] > values[a];
  const bear = prices[v][2] > prices[u][2] && values[v] < values[u];
  return Number(bull) - Number(bear);
}

const typical = row => (row[2] + row[3] + row[4]) / 3;

// USD turnover aggregated at 4h resolution. Neither a tick VWAP nor volume at individual prices.
export function moneyFlow(rows) {
  if (rows.length < 15 || rows.slice(-15).some(r => !Number.isFinite(r[5]) || r[5] < 0)) return null;
  let up = 0, down = 0;
  for (let i = rows.length - 14; i < rows.length; i++) {
    const diff = typical(rows[i]) - typical(rows[i - 1]);
    if (diff > 0) up += rows[i][5];
    if (diff < 0) down += rows[i][5];
  }
  const tail = rows.slice(-6);
  const turnover = sum(tail.map(r => r[5]));
  const base = sum(tail.map(r => r[5] / typical(r)));
  const window = rows.slice(-42);
  let poc = null;
  if (window.length === 42 && window.every(r => r[5] >= 0 && Number.isFinite(r[5]))) {
    const low = Math.min(...window.map(r => r[3]));
    const step = (Math.max(...window.map(r => r[2])) - low) / 16;
    if (step > 0) {
      const hist = new Float64Array(16);
      for (const r of window) hist[Math.min(15, Math.max(0, Math.floor((typical(r) - low) / step)))] += r[5];
      const volume = Math.max(...hist);
      if (volume > 0) poc = low + (hist.indexOf(volume) + 0.5) * step;
    }
  }
  return {mfi: up + down > 0 ? 100 * up / (up + down) : null,
    vwap: base > 0 ? turnover / base : null, turnover, poc};
}

// Latest 60 consecutive, already closed 5m candles. Column 5 is quote turnover
// in both the archive and normalized stream, not contract count.
export function fiveMinuteIndicators(rows) {
  if (rows.length !== 60 || rows.some((r, i) => !(r[5] > 0) ||
      i > 0 && r[0] !== rows[i-1][0] + 300_000)) return null;
  const flow = moneyFlow(rows);
  const volume = rows.reduce((a,b) => a + b[5],0);
  const approxUnits = rows.reduce((a,b) => a + b[5]*3/(b[2]+b[3]+b[4]),0);
  return {...momentum(rows), mfi:flow.mfi, poc:flow.poc,
    vwap:approxUnits>0 ? volume/approxUnits : null};
}

/** Unlike the legacy signal cache, unknown trend is never silently assigned to range.
 * The history needs 200 valid closes and the latest fully closed bar, including at a month boundary.
 * Expose gaps separately so a second run can test the requirement for consecutive bars. */
export function historicalContext(rows, at) {
  const end = Math.floor(at / H4) * H4;
  const stop = indexBefore(rows, end);
  const window = rows.slice(Math.max(0, stop - 300), stop);
  const n = window.length;
  if (!n || last(window)[0] !== end - H4) return {trend: null, bars: n, missing: 'STALE_4H'};
  const recent = window.slice(-200);
  const gaps = (end - recent[0][0]) / H4 - recent.length;
  const trend = fourHourTrend(window, end);
  const funding = window.slice(-6).map(x => x[7]);
  const c = last(window)[4];
  const fields = {
    trend, bars: n, gaps, missing: trend ? null : 'SHORT_4H',
    close4: c, last4: ratio(c, last(window)[1]),
    day4: n >= 6 ? ratio(c, window.at(-6)[1]) : null,
    week4: n >= 42 ? ratio(c, window.at(-42)[1]) : null,
    fundingBp: funding.length === 6 && funding.every(Number.isFinite) ? sum(funding) * 1e4 : null,
  };
  if (n < 42 || end - window.at(-42)[0] !== 42 * H4) return fields;
  const lo = Math.min(...window.slice(-12).map(r => r[3]));
  const hi = Math.max(...window.slice(-12).map(r => r[2]));
  return {...fields, lo, hi, ...momentum(window.slice(-84)), ...moneyFlow(window)};
}

/** Contract stats can denote a period start. Lag by one complete period and an extra minute. */
export function priorStats(rows, at, step) {
  const i = indexBefore(rows, at - step - 60_000 + 1) - 1;
  if (i < 1 || at - rows[i][0] >= 2 * step + 60_000 || rows[i][0] - rows[i - 1][0] !== step) return null;
  const [, oi, long, short, accounts, taker, top, sizes, users, , funding] = rows[i];
  const prev = rows[i - 1][1];
  return {
    oiChange: oi > 0 && prev > 0 ? ratio(oi, prev) : null,
    liquidation: oi > 0 && Number.isFinite(long) && Number.isFinite(short) ? (long - short) / oi * 1e4 : null,
    accounts, taker, top, sizes, users, funding,
  };
}
