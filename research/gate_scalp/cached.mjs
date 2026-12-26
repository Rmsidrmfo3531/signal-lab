// Convert the bot's packed history to small immutable-in-use observation windows.
// No order client, private account input, network call or history-cache write.
import path from 'node:path';
import {historyPages, readCache, readPage} from '../../gate_history.mjs';
import {momentum, moneyFlow} from './context.mjs';
import {BAR, DAY, MIN, KST} from './replay.mjs';

const pct = (v, places) => Number(v.toFixed(places));
const trend = (known, sign) => known !== true ? null : sign === 0 ? 'range' : sign === 1 ? 'up' : sign === -1 ? 'down' : null;

// Volume in the seventh column here is turnover. Only fully closed, contiguous
// history is accepted. Keep the candle forming at the entry completely out.
export function priorFeatures(s, rows, width = 6) {
  const at = s.at, d = s.d;
  const prev = s.market.c[s.i-1];
  const tail = rows.filter(r => r[0] < at && r[0] >= at - 2 * DAY && r[5] > 0 && r[6] > 0);
  if (!tail.length || tail.at(-1)[4] !== prev) return {};
  let n = 0;
  while (n < tail.length && tail[tail.length-1-n][0] === at-(n+1)*BAR) n++;
  const out = {};
  if (n >= width + 1) {
    const window = tail.slice(-width-1);
    const low = d > 0 ? 3 : 2;
    const extreme = window.reduce((a,r) => d * (r[low]-a[low]) < 0 ? r : a);
    const lead = window.slice(0,window.indexOf(extreme)+1);
    const origin = d > 0 ? Math.max(...lead.map(r=>r[2])) : Math.min(...lead.map(r=>r[3]));
    const span = origin - extreme[low];
    if (d * span > 0 && pct(100 * d * span / origin,3) === s.move)
      out.retracedPct = pct(100 * (prev - extreme[low]) / span,1);
  }
  if (n >= 2*DAY/BAR) out.dd48h = 100 * (prev / Math.max(...tail.map(r=>r[2])) - 1);
  if (n >= 60) {
    const ready = tail.slice(-60).map(r => [r[0],r[1],r[2],r[3],r[4],r[6]]);
    const flow = moneyFlow(ready);
    const volume = ready.reduce((a,b) => a + b[5],0);
    const approxUnits = ready.reduce((a,b) => a + b[5]*3/(b[2]+b[3]+b[4]),0);
    out.five = {...momentum(ready), mfi:flow.mfi, poc:flow.poc,
      vwap:approxUnits>0 ? volume/approxUnits : null};
  }
  return out;
}

export function contextSource(cache, manifest, width) {
  const index = new Map(), hot = new Map();
  for (const segment of manifest?.segments ?? []) {
    if (!index.has(segment.symbol)) index.set(segment.symbol,[]);
    index.get(segment.symbol).push({...segment,pages:historyPages(segment)});
  }
  return s => {
    const segment = index.get(s.symbol)?.find(x=>x.from<=s.at && s.at<x.to);
    const rows = [];
    for (const page of segment?.pages ?? []) {
      if (page.start >= s.at || page.end <= s.at-2*DAY) continue;
      if (!hot.has(page)) {
        if (hot.size >= 20) hot.delete(hot.keys().next().value);
        hot.set(page,readPage(path.join(cache,'bars'),page) ?? []);
      }
      rows.push(...hot.get(page));
    }
    return priorFeatures(s,rows,width);
  };
}

export function cachedBars(s, ms = BAR) {
  const m = s.market, out = [];
  if (s.at !== m.start + s.i * ms) throw Error('REVERSAL_BAR_INDEX');
  for (let i=s.i; i<m.o.length && (i-s.i)*ms<=420*MIN; i++) {
    if (!(m.o[i]>0 && m.c[i]>0 && m.l[i]>0 && m.h[i]>=Math.max(m.o[i],m.c[i]) &&
          m.l[i]<=Math.min(m.o[i],m.c[i])) || m.noTrade?.[i]) continue;
    out.push([m.start + i*ms, m.o[i], m.h[i], m.l[i], m.c[i]]);
  }
  return out;
}

export function cachedWindow(s, features = {}) {
  if (!Number.isSafeInteger(s.at) || ![1,-1].includes(s.d) || s.i<1 ||
      !(s.market.c[s.i-1]>0 && s.lev>0 && s.move>0 && s.rank>0)) return null;
  const bars = cachedBars(s);
  if (!bars.length || bars[0][0] !== s.at) return null;
  return {
    symbol:s.symbol, entryAt:s.at, direction:s.direction, d:s.d, lev:s.lev, atr:s.atr,
    year:String(new Date(s.at + KST).getUTCFullYear()), score:s.score,
    scoreNoRsi:s.score-(s.points?.rsiExtreme ?? 0), entry:s.market.c[s.i-1],
    movePct:s.move, volRatio:s.vol, rank:s.rank, quoteDay:s.quoteDay,
    x:{trend:trend(s.knownTrend,s.trend)}, btc:{trend:trend(s.knownBtc,s.btcTrend)},
    rate:s.rate, bars, retracedPct:features.retracedPct, dd48h:features.dd48h, five:features.five,
  };
}

export function cachedContext(cache, source) {
  const manifest = readCache(path.join(cache,'universe.json'));
  const input = readCache(path.join(cache,'paper-sweep-v1','input.json')) ?? readCache(path.join(source,'input.json'));
  const width = Number(input?.detect?.settings?.moveWindow) || 6;
  if (!Number.isInteger(width) || width < 1 || width > 100) throw Error('REVERSAL_WINDOW');
  return contextSource(cache,manifest,width);
}
