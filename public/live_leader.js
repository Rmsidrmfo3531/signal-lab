// 실시간 1H·4H BTC·ETH·SOL 우세 비교 (#470) — one definition shared by the 도미넌스 page (browser, live SSE prices),
// market_ratios.mjs (server, closed-card changes) and lead_alerts.mjs (주도권 변경 Telegram alert).
// Read-only context: nothing here places, sizes or scores a trade.
//
// Score per coin (points), from the ratio pairs ETH/BTC · SOL/BTC · SOL/ETH and BTC.D:
//  - each ratio's 1H change c1 (%): clamp(c1 / 1.2, -1, 1) × 26 to the base coin, the same minus to the quote coin;
//  - each ratio's 4H change c4 (%): clamp(c4 / 2.5, -1, 1) × 14 (base +, quote −);
//  - BTC.D 1H change d1 (%p): clamp(d1 / 0.4, -1, 1) × 22 to BTC, half of it minus to ETH and to SOL;
//  - BTC.D 4H change d4 (%p): clamp(d4 / 0.8, -1, 1) × 12 (BTC +, ETH / SOL − half each).
// The page shows the total (1H part + 4H part, "1H 65% + 4H 35%"); the 1H-only and 4H-only parts rank the coins per
// timeframe (used by the 주도권 alert). 1H reference = open of the current 1H candle, 4H reference = close of the
// candle that closed at least 4 hours ago (market_ratios.mjs ratioSnapshot / buildDominanceCard).

export const LIVE_LEADER_COINS = Object.freeze(['BTC', 'ETH', 'SOL']);
/** [key, label, base, quote] in the order the page and the server cards use. */
export const LIVE_LEADER_PAIRS = Object.freeze([
  Object.freeze(['ETHBTC', 'ETH/BTC', 'ETH', 'BTC']),
  Object.freeze(['SOLBTC', 'SOL/BTC', 'SOL', 'BTC']),
  Object.freeze(['SOLETH', 'SOL/ETH', 'SOL', 'ETH']),
]);
export const LIVE_LEADER_WEIGHTS = Object.freeze({
  ratio: Object.freeze({ '1h': Object.freeze({ scalePct: 1.2, pts: 26 }), '4h': Object.freeze({ scalePct: 2.5, pts: 14 }) }),
  btcDom: Object.freeze({ '1h': Object.freeze({ scalePp: 0.4, pts: 22 }), '4h': Object.freeze({ scalePp: 0.8, pts: 12 }) }),
  clearGap: 6, // page badge: total-score gap >= 6 -> "실시간 X 강세", else "X·Y 경합"
});
/**
 * Points of score gap per 1 %p of relative performance between two coins, per timeframe (unclamped, BTC.D aside):
 * one coin beating another by x % moves three ratio terms, so the gap is 3 × pts / scale × x.
 * 1H: 3 × 26 / 1.2 = 65 pts per 1 %p, 4H: 3 × 14 / 2.5 = 16.8 pts per 1 %p.
 */
export const LIVE_LEADER_PTS_PER_PCT = Object.freeze({
  '1h': 3 * LIVE_LEADER_WEIGHTS.ratio['1h'].pts / LIVE_LEADER_WEIGHTS.ratio['1h'].scalePct,
  '4h': 3 * LIVE_LEADER_WEIGHTS.ratio['4h'].pts / LIVE_LEADER_WEIGHTS.ratio['4h'].scalePct,
});

const fin = v => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r1 = v => +Number(v).toFixed(1);
const r4 = v => +Number(v).toFixed(4);

/** Ranking (score rounded to 0.1, highest first, ties keep BTC · ETH · SOL order), best, gap. */
export function rankLeaderScores(score) {
  const ranking = LIVE_LEADER_COINS.map(coin => ({ coin, score: r1(score[coin]) })).sort((a, b) => b.score - a.score);
  const top = ranking[0], second = ranking[1];
  return { best: top.coin, second: second.coin, gap: r1(top.score - second.score), ranking };
}

/**
 * Core scoring. ratios: { ETHBTC: { c1, c4 }, SOLBTC: {...}, SOLETH: {...} } (% changes, null = no data);
 * btcDom: { d1, d4 } (%p, null = no data); labels: optional { key: label }.
 * Returns null without any input, else { best, clear, gap, labelKo, summaryKo, ranking } (the page's object) plus
 * tf['1h' | '4h'] = { best, second, gap, ranking, hasSignal } and changes (the inputs, rounded).
 */
export function liveLeaderFromChanges({ ratios = {}, btcDom = null, labels = null } = {}) {
  const W = LIVE_LEADER_WEIGHTS;
  const score = { BTC: 0, ETH: 0, SOL: 0 };
  const byTf = { '1h': { BTC: 0, ETH: 0, SOL: 0 }, '4h': { BTC: 0, ETH: 0, SOL: 0 } };
  const has = { '1h': false, '4h': false };
  const parts = [];
  const changes = { ratios: {}, btcDom: { d1: null, d4: null } };
  // Same accumulation order as the original #470 code (pair: 1H then 4H; then BTC.D 1H, 4H) so totals round the same.
  const add = (tf, coin, pts) => { score[coin] += pts; byTf[tf][coin] += pts; };
  for (const [key, defLabel, base, quote] of LIVE_LEADER_PAIRS) {
    const r = ratios?.[key];
    if (!r) continue;
    const label = labels?.[key] || defLabel;
    const c1 = fin(r.c1) ? Number(r.c1) : null, c4 = fin(r.c4) ? Number(r.c4) : null;
    changes.ratios[key] = { c1: c1 == null ? null : r4(c1), c4: c4 == null ? null : r4(c4) };
    if (c1 != null) {
      const pts = clamp(c1 / W.ratio['1h'].scalePct, -1, 1) * W.ratio['1h'].pts;
      add('1h', base, pts); add('1h', quote, -pts); has['1h'] = true;
    }
    if (c4 != null) {
      const pts = clamp(c4 / W.ratio['4h'].scalePct, -1, 1) * W.ratio['4h'].pts;
      add('4h', base, pts); add('4h', quote, -pts); has['4h'] = true;
    }
    if (c1 != null) parts.push(`${label} 1H ${c1 >= 0 ? '+' : ''}${c1.toFixed(2)}%`);
  }
  const d1 = fin(btcDom?.d1) ? Number(btcDom.d1) : null, d4 = fin(btcDom?.d4) ? Number(btcDom.d4) : null;
  changes.btcDom = { d1: d1 == null ? null : r4(d1), d4: d4 == null ? null : r4(d4) };
  if (d1 != null) {
    const pts = clamp(d1 / W.btcDom['1h'].scalePp, -1, 1) * W.btcDom['1h'].pts;
    add('1h', 'BTC', pts); add('1h', 'ETH', -pts / 2); add('1h', 'SOL', -pts / 2); has['1h'] = true;
    parts.unshift(`BTC.D 1H ${d1 >= 0 ? '+' : ''}${d1.toFixed(2)}%p`);
  }
  if (d4 != null) {
    const pts = clamp(d4 / W.btcDom['4h'].scalePp, -1, 1) * W.btcDom['4h'].pts;
    add('4h', 'BTC', pts); add('4h', 'ETH', -pts / 2); add('4h', 'SOL', -pts / 2); has['4h'] = true;
  }
  if (!has['1h'] && !has['4h']) return null;
  const total = rankLeaderScores(score);
  const clear = total.gap >= W.clearGap;
  const labelKo = clear ? `실시간 ${total.best} 강세` : `실시간 ${total.best}·${total.second} 경합`;
  const tf = {};
  for (const k of ['1h', '4h']) tf[k] = has[k] ? { ...rankLeaderScores(byTf[k]), hasSignal: true } : null;
  return { best: total.best, clear, gap: total.gap, labelKo, summaryKo: parts.join(' · '), ranking: total.ranking, tf, changes };
}

/** From the server's market-ratio cards (change1hPct / change4hPct, BTC.D change1hPoint / change4hPoint). */
export function liveLeaderFromCards({ dominance = null, ratios = [] } = {}) {
  const ok = (Array.isArray(ratios) ? ratios : []).filter(c => c && c.ok && c.kind === 'RATIO');
  if (!ok.length) return null;
  const known = new Set(LIVE_LEADER_PAIRS.map(p => p[0]));
  const input = {}, labels = {};
  for (const c of ok) {
    if (!known.has(c.key)) continue;
    input[c.key] = { c1: fin(c.change1hPct) ? Number(c.change1hPct) : null, c4: fin(c.change4hPct) ? Number(c.change4hPct) : null };
    if (c.label) labels[c.key] = c.label;
  }
  const btcDom = { d1: fin(dominance?.change1hPoint) ? Number(dominance.change1hPoint) : null, d4: fin(dominance?.change4hPoint) ? Number(dominance.change4hPoint) : null };
  return liveLeaderFromChanges({ ratios: input, btcDom, labels });
}

/** 1H / 4H reference prices per card key from a /api/market-ratios body (what the page keeps between SSE pushes). */
export function refsFromMarketRatios(data) {
  if (!Array.isArray(data?.cards)) return null;
  const out = {};
  for (const c of data.cards) if (c?.ok && c.key) out[c.key] = { ref1h: c.ref1h ?? null, ref4h: c.ref4h ?? null };
  return Object.keys(out).length ? out : null;
}

/** Live changes from cached refs + a live dominance push ({ global: { btcDomPct }, liveRatios: { KEY: { price } } }). */
export function liveChangesFromRefs(refs, domData) {
  if (!refs) return null;
  const g = domData?.global, lr = domData?.liveRatios;
  const ratios = {};
  for (const [key] of LIVE_LEADER_PAIRS) {
    const ref = refs[key], px = lr?.[key]?.price;
    if (!ref || !fin(px)) continue;
    const p = Number(px);
    ratios[key] = {
      c1: fin(ref.ref1h) && ref.ref1h > 0 ? (p / ref.ref1h - 1) * 100 : null,
      c4: fin(ref.ref4h) && ref.ref4h > 0 ? (p / ref.ref4h - 1) * 100 : null,
    };
  }
  let btcDom = null;
  if (refs['BTC.D'] && g && fin(g.btcDomPct)) {
    const r = refs['BTC.D'];
    btcDom = { d1: fin(r.ref1h) ? Number(g.btcDomPct) - r.ref1h : null, d4: fin(r.ref4h) ? Number(g.btcDomPct) - r.ref4h : null };
  }
  return { ratios, btcDom };
}

/** The page's real-time leader from refs + live push (null without data). */
export function computeLiveLeaderFromRefs(refs, domData) {
  const input = liveChangesFromRefs(refs, domData);
  return input ? liveLeaderFromChanges(input) : null;
}
