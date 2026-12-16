import { seededEMA, atrWilder, adx14 } from './indicators.mjs';
import { summarizeBingxWhaleCvd } from './crime_radar.mjs';
import { fetchSymbolCvdSr, CVD_SR_TIMEFRAMES, CVD_SR_CORE_MIN, CVD_SR_STRONG_ENTER } from './cvd_sr.mjs';

const BINANCE_BASE = 'https://fapi.binance.com/fapi/v1';
// Fallback when Binance has no such coin or refuses the host: Gate.io (BingX was retired 2026-12-16).
const GATE_BASE = 'https://api.gateio.ws/api/v4/futures/usdt';

export function normalizeAdvisorSymbol(raw) {
  const clean = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (!clean) return null;
  const compact = clean.replace(/-/g, '');
  const base = compact.endsWith('USDT') ? compact.slice(0, -4) : compact;
  if (!base || base.length < 1 || base.length > 20) return null;
  return {
    base,
    symbol: `${base}USDT`,
    venueSymbol: `${base}-USDT`,
  };
}

function fmtPrice(p) {
  const n = Number(p);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n >= 1000) return +n.toFixed(1);
  if (n >= 100) return +n.toFixed(2);
  if (n >= 1) return +n.toFixed(3);
  if (n >= 0.01) return +n.toFixed(5);
  return +n.toPrecision(5);
}

function fmtQty(q) {
  const n = Number(q);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n >= 1000) return Math.round(n);
  if (n >= 10) return +n.toFixed(1);
  if (n >= 1) return +n.toFixed(2);
  return +n.toFixed(4);
}

function lastVal(x) {
  if (Array.isArray(x)) return x.at(-1);
  if (x && typeof x === 'object') return x.value ?? x.adx ?? null;
  return x;
}

function parseKlines(arr) {
  return (Array.isArray(arr) ? arr : [])
    .map(c => ({
      time: Number(c?.time ?? c?.[0]),
      open: Number(c?.open ?? c?.[1]),
      high: Number(c?.high ?? c?.[2]),
      low: Number(c?.low ?? c?.[3]),
      close: Number(c?.close ?? c?.[4]),
      volume: Number(c?.volume ?? c?.[5]),
    }))
    .filter(c => Number.isFinite(c.time) && c.close > 0 && c.high > 0 && c.low > 0)
    .sort((a, b) => a.time - b.time);
}

function calcRsi14(candles, period = 14) {
  if (!Array.isArray(candles) || candles.length <= period) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = candles[i].close - candles[i - 1].close;
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  for (let i = period + 1; i < candles.length; i++) {
    const d = candles[i].close - candles[i - 1].close;
    gain = (gain * (period - 1) + (d > 0 ? d : 0)) / period;
    loss = (loss * (period - 1) + (d < 0 ? -d : 0)) / period;
  }
  return +(100 - 100 / (1 + gain / (loss || 1e-9))).toFixed(1);
}

function buildSimpleVolumeProfile(candles, bins = 60) {
  if (!Array.isArray(candles) || candles.length < 10) return { poc: null, peaks: [] };
  const lo = Math.min(...candles.map(c => c.low));
  const hi = Math.max(...candles.map(c => c.high));
  if (!(hi > lo)) return { poc: fmtPrice(lo), peaks: [] };
  const step = (hi - lo) / bins;
  const arr = Array.from({ length: bins }, (_, i) => ({
    lo: lo + i * step,
    hi: lo + (i + 1) * step,
    mid: lo + (i + 0.5) * step,
    vol: 0,
  }));
  for (const c of candles) {
    const b0 = Math.max(0, Math.floor((c.low - lo) / step));
    const b1 = Math.min(bins - 1, Math.floor((c.high - lo) / step));
    const share = (c.volume * c.close) / (b1 - b0 + 1);
    for (let b = b0; b <= b1; b++) arr[b].vol += share;
  }
  const poc = arr.reduce((a, b) => (b.vol > a.vol ? b : a));
  const peaks = [];
  for (let i = 1; i < bins - 1; i++) {
    if (arr[i].vol > arr[i - 1].vol && arr[i].vol >= arr[i + 1].vol && arr[i].vol >= poc.vol * 0.25) {
      peaks.push({
        price: fmtPrice(arr[i].mid),
        lo: fmtPrice(arr[i].lo),
        hi: fmtPrice(arr[i].hi),
        relVol: Math.round((arr[i].vol / (poc.vol || 1)) * 100),
      });
    }
  }
  return {
    poc: fmtPrice(poc.mid),
    peaks: peaks.sort((a, b) => b.price - a.price),
  };
}

function tfSummary(candles, label) {
  if (!Array.isArray(candles) || candles.length < 25) return { tf: label, ok: false };
  const closes = candles.map(c => c.close);
  const e20 = Number(lastVal(seededEMA(closes, 20))) || null;
  const e50 = candles.length >= 50 ? Number(lastVal(seededEMA(closes, 50))) || null : null;
  const e200 = candles.length >= 200 ? Number(lastVal(seededEMA(closes, 200))) || null : null;
  const rsi = calcRsi14(candles, 14);
  const atr = Number(lastVal(atrWilder(candles, 14))) || null;
  const adx = Number(lastVal(adx14(candles))) || null;
  const close = closes.at(-1);
  const trend = e20 && e50
    ? (close > e20 && e20 > e50 ? 'UP' : close < e20 && e20 < e50 ? 'DOWN' : 'MIXED')
    : 'MIXED';
  return {
    tf: label,
    ok: true,
    close: fmtPrice(close),
    ema20: e20 ? fmtPrice(e20) : null,
    ema50: e50 ? fmtPrice(e50) : null,
    ema200: e200 ? fmtPrice(e200) : null,
    rsi14: rsi,
    atr14: atr ? fmtPrice(atr) : null,
    adx14: adx ? +adx.toFixed(1) : null,
    trend,
  };
}

/**
 * Detect backtest-validated price-action trend structure on 1H/4H candles:
 * - BREAKOUT_CONSOLIDATION: impulse candle (>=1.5 ATR, body>=55%) breaks 24-bar S/R and holds tight (retrace<=35%, max<=55%) -> trend continuation (4H 89.3% holds origin).
 * - WHIPSAW_FAILED_BREAK: impulse S/R break immediately retraces >=70% within 1..5 bars -> trend failure / whipsaw (4H 63.5-65.3% breaks origin).
 * - FRESH_BREAKOUT: impulse S/R break just occurred on the latest closed bar.
 */
export function detectTrendStructure(candles, tfLabel = '4h') {
  const neutral = { tf: tfLabel, state: 'NEUTRAL', direction: null, label: null, detail: null, retracePct: null, impulseAtr: null, barsAgo: null };
  if (!Array.isArray(candles) || candles.length < 40) return neutral;
  const closed = candles.slice(0, -1);
  if (closed.length < 38) return neutral;
  const LOOKBACK_SR = 24;
  const SCAN_WINDOW = 6;

  // Compute simple rolling ATR(14) up to each candidate bar
  const atrAt = idx => {
    if (idx < 15) return null;
    let sum = 0;
    for (let k = idx - 14; k < idx; k++) {
      const tr = Math.max(
        closed[k].high - closed[k].low,
        Math.abs(closed[k].high - closed[k - 1].close),
        Math.abs(closed[k].low - closed[k - 1].close),
      );
      sum += tr;
    }
    return sum / 14;
  };

  let best = null;
  const start = Math.max(LOOKBACK_SR + 14, closed.length - SCAN_WINDOW);
  for (let i = closed.length - 1; i >= start; i--) {
    const atr = atrAt(i);
    if (!(atr > 0)) continue;
    const b = closed[i];
    const body = b.close - b.open;
    const absBody = Math.abs(body);
    const range = b.high - b.low;
    if (!(range > 0) || absBody < 1.5 * atr || absBody / range < 0.55) continue;

    let prevHigh = -Infinity;
    let prevLow = Infinity;
    for (let k = i - LOOKBACK_SR; k < i; k++) {
      if (closed[k].high > prevHigh) prevHigh = closed[k].high;
      if (closed[k].low < prevLow) prevLow = closed[k].low;
    }
    const isUpBreak = body > 0 && b.close > prevHigh;
    const isDnBreak = body < 0 && b.close < prevLow;
    if (!isUpBreak && !isDnBreak) continue;

    best = { idx: i, bar: b, dir: isUpBreak ? 1 : -1, absBody, atr, impulseAtr: +(absBody / atr).toFixed(2) };
    break;
  }
  if (!best) return neutral;

  const { idx, bar, dir, absBody, impulseAtr } = best;
  const followClosed = closed.slice(idx + 1);
  const currentBar = candles.at(-1);
  const followAll = currentBar ? [...followClosed, currentBar] : followClosed;
  const barsAgo = closed.length - 1 - idx;

  if (followClosed.length === 0) {
    const dirKo = dir === 1 ? '저항 돌파 장대양봉' : '지지 이탈 장대음봉';
    return {
      tf: tfLabel,
      state: 'FRESH_BREAKOUT',
      direction: dir === 1 ? 'UP' : 'DOWN',
      label: `⚡ ${tfLabel} ${dirKo} 출현`,
      detail: `${tfLabel} ${dirKo}(${impulseAtr}×ATR) 직후 — 후속 횡보 압축(추세 지속) vs 즉시 반납(휩쏘) 확인 필요`,
      retracePct: 0,
      impulseAtr,
      barsAgo: 0,
    };
  }

  const lastClose = currentBar?.close ?? closed.at(-1).close;
  const closeRetracePct = +(
    (dir === 1 ? (bar.close - lastClose) : (lastClose - bar.close)) / absBody * 100
  ).toFixed(1);
  const maxRetracePct = +(
    (dir === 1
      ? (bar.close - Math.min(...followAll.map(x => x.low)))
      : (Math.max(...followAll.map(x => x.high)) - bar.close)) / absBody * 100
  ).toFixed(1);

  if (closeRetracePct <= 35 && maxRetracePct <= 55) {
    const label = dir === 1
      ? `🔥 ${tfLabel} 저항 돌파·횡보 압축 (상승 추세 지속형)`
      : `🔥 ${tfLabel} 지지 이탈·횡보 압축 (하락 추세 지속형)`;
    const detail = dir === 1
      ? `${tfLabel} 저항 돌파 장대양봉(${impulseAtr}×ATR) 후 ${barsAgo}봉째 되돌림 ${closeRetracePct}% 이내 유지 — 추세 지속 우세`
      : `${tfLabel} 지지 이탈 장대음봉(${impulseAtr}×ATR) 후 ${barsAgo}봉째 반등 ${closeRetracePct}% 이내 유지 — 하락 지속 우세`;
    return { tf: tfLabel, state: 'BREAKOUT_CONSOLIDATION', direction: dir === 1 ? 'UP' : 'DOWN', label, detail, retracePct: closeRetracePct, impulseAtr, barsAgo };
  }

  if (closeRetracePct >= 70) {
    const label = dir === 1
      ? `⚠️ ${tfLabel} 돌파 후 즉시 반납 (상승 실패·휩쏘)`
      : `⚠️ ${tfLabel} 이탈 후 즉시 회수 (하락 실패·휩쏘)`;
    const detail = dir === 1
      ? `${tfLabel} 저항 돌파 장대양봉(${impulseAtr}×ATR) 후 ${barsAgo}봉 만에 ${closeRetracePct}% 반납 — 가짜 돌파(추세 실패) 경계`
      : `${tfLabel} 지지 이탈 장대음봉(${impulseAtr}×ATR) 후 ${barsAgo}봉 만에 ${closeRetracePct}% 회수 — 하락 실패·반등 경계`;
    return { tf: tfLabel, state: 'WHIPSAW_FAILED_BREAK', direction: dir === 1 ? 'UP' : 'DOWN', label, detail, retracePct: closeRetracePct, impulseAtr, barsAgo };
  }

  return neutral;
}

function fmtUsdCompact(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const sign = n > 0 ? '+' : n < 0 ? '-' : '';
  const a = Math.abs(n);
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(0)}K`;
  return `${sign}$${Math.round(a)}`;
}

function summarizeCvdSrForAdvisor(cvdSr, price) {
  if (!cvdSr || typeof cvdSr !== 'object' || !cvdSr.timeframes) return null;
  const rows = [];
  const allSupports = [];
  const allResistances = [];

  for (const tf of CVD_SR_TIMEFRAMES) {
    const entry = cvdSr.timeframes[tf.key];
    if (!entry) continue;
    const normZone = z => {
      if (!z || !(Number(z.centerPrice) > 0)) return null;
      const centerPrice = fmtPrice(z.centerPrice);
      const distPct = price > 0 ? +(((centerPrice - price) / price) * 100).toFixed(2) : Number(z.distPct || 0);
      const strength = Math.round(Number(z.strength) || 0);
      const tier = strength >= CVD_SR_CORE_MIN ? 'CORE' : strength >= CVD_SR_STRONG_ENTER ? 'STRONG' : 'MEDIUM';
      return {
        tf: tf.key,
        tfLabel: tf.labelKo,
        kind: z.kind,
        centerPrice,
        low: fmtPrice(z.low),
        high: fmtPrice(z.high),
        distPct,
        absDistPct: Math.abs(distPct),
        netDeltaUsd: Math.round(Number(z.netDeltaUsd) || 0),
        totalUsd: Math.round(Number(z.totalUsd) || 0),
        strength,
        tier,
      };
    };
    const bestSupport = normZone(entry.bestSupport);
    const bestResistance = normZone(entry.bestResistance);
    const strongSupports = (entry.strongSupports || []).map(normZone).filter(Boolean);
    const strongResistances = (entry.strongResistances || []).map(normZone).filter(Boolean);

    rows.push({
      key: tf.key,
      labelKo: tf.labelKo,
      bars: Number(entry.bars) || 0,
      bestSupport,
      bestResistance,
      strongSupportCount: strongSupports.length,
      strongResistanceCount: strongResistances.length,
    });
    for (const z of strongSupports) allSupports.push(z);
    for (const z of strongResistances) allResistances.push(z);
    if (!strongSupports.length && bestSupport) allSupports.push(bestSupport);
    if (!strongResistances.length && bestResistance) allResistances.push(bestResistance);
  }

  const pickBest = (list, minStrength) => {
    const filtered = list.filter(z => z.strength >= minStrength);
    if (!filtered.length) return null;
    return [...filtered].sort((a, b) => {
      if (a.tier !== b.tier) return a.tier === 'CORE' ? -1 : 1;
      const sA = a.strength - a.absDistPct * 1.2;
      const sB = b.strength - b.absDistPct * 1.2;
      return sB - sA;
    })[0];
  };

  const strongSupports = allSupports
    .filter(z => z.strength >= CVD_SR_STRONG_ENTER && z.distPct < 0)
    .sort((a, b) => a.absDistPct - b.absDistPct);
  const strongResistances = allResistances
    .filter(z => z.strength >= CVD_SR_STRONG_ENTER && z.distPct > 0)
    .sort((a, b) => a.absDistPct - b.absDistPct);

  return {
    source: cvdSr.source || null,
    strongCount: Number(cvdSr.strongCount) || (strongSupports.length + strongResistances.length),
    nearestCoreSupport: pickBest(strongSupports, CVD_SR_CORE_MIN),
    nearestCoreResistance: pickBest(strongResistances, CVD_SR_CORE_MIN),
    nearestStrongSupport: strongSupports[0] || pickBest(allSupports, 45),
    nearestStrongResistance: strongResistances[0] || pickBest(allResistances, 45),
    strongSupports: strongSupports.slice(0, 6),
    strongResistances: strongResistances.slice(0, 6),
    rows,
  };
}

/**
 * Pure trade advisor: analyzes multi-timeframe trend, RSI, ATR, HVN/POC volume zones,
 * multi-TF CVD S/R walls, funding, OI, and Whale CVD to produce a leverage-aware
 * entry + 2-step DCA + Hard SL + TP1/2/3 plan.
 */
export function buildTradeAdvice({
  symbol,
  venueSymbol,
  source = 'GATEIO',
  ticker,
  oiUSD = 0,
  fundingRate = 0,
  klines15m = [],
  klines1h = [],
  klines4h = [],
  trades = [],
  cvdSr = null,
  btcQuoteVolume24h = 2_000_000_000,
  leverage = 3,
  availableUSD = null,
  equityUSD = null,
  budgetPct = 20,
} = {}) {
  const c15 = parseKlines(klines15m);
  const c1h = parseKlines(klines1h);
  const c4h = parseKlines(klines4h);
  const price = Number(ticker?.lastPrice ?? c15.at(-1)?.close ?? c1h.at(-1)?.close ?? 0);
  if (!(price > 0)) return { ok: false, error: 'PRICE_UNAVAILABLE' };

  const chg24hPct = +(Number(ticker?.priceChangePercent) || 0).toFixed(2);
  const high24h = fmtPrice(Number(ticker?.highPrice) || Math.max(...c1h.slice(-24).map(c => c.high), price));
  const low24h = fmtPrice(Number(ticker?.lowPrice) || Math.min(...c1h.slice(-24).map(c => c.low), price));
  const vol24hUSD = Math.round(Number(ticker?.quoteVolume) || 0);
  const oi = Math.round(Number(oiUSD) || 0);
  const oiVolRatioPct = vol24hUSD > 0 ? +((oi / vol24hUSD) * 100).toFixed(1) : 0;
  const fundingPct = +(Number(fundingRate || 0) * 100).toFixed(4);

  const tf15 = tfSummary(c15, '15m');
  const tf1h = tfSummary(c1h, '1h');
  const tf4h = tfSummary(c4h, '4h');
  const struct4h = detectTrendStructure(c4h, '4h');
  const struct1h = detectTrendStructure(c1h, '1h');
  const trendStructure = {
    h4: struct4h,
    h1: struct1h,
    primary: struct4h.state !== 'NEUTRAL' ? struct4h : (struct1h.state !== 'NEUTRAL' ? struct1h : null),
  };
  const vp15 = buildSimpleVolumeProfile(c15, 60);
  const vp1h = buildSimpleVolumeProfile(c1h, 60);
  const whaleCvd = Array.isArray(trades) && trades.length > 0
    ? summarizeBingxWhaleCvd(trades, { quoteVolume24h: vol24hUSD || 10_000_000, referenceQuoteVolume24h: btcQuoteVolume24h })
    : null;
  const cvdSummary = summarizeCvdSrForAdvisor(cvdSr, price);

  // Score directional bias (-100 .. +100)
  let bias = 0;
  const reasons = [];
  if (tf4h.trend === 'UP') { bias += 30; reasons.push('4h 상승 정배열'); }
  else if (tf4h.trend === 'DOWN') { bias -= 30; reasons.push('4h 하락 역배열'); }
  if (tf1h.trend === 'UP') { bias += 25; reasons.push('1h 상승 추세'); }
  else if (tf1h.trend === 'DOWN') { bias -= 25; reasons.push('1h 하락 추세'); }
  if (tf15.trend === 'UP') { bias += 15; reasons.push('15m 단기 상승'); }
  else if (tf15.trend === 'DOWN') { bias -= 15; reasons.push('15m 단기 하락'); }

  // Price-action structure adjustment (4h weighted higher than 1h per 1Y 30-coin backtest)
  for (const [st, w] of [[struct4h, 15], [struct1h, 10]]) {
    if (st.state === 'BREAKOUT_CONSOLIDATION') {
      bias += st.direction === 'UP' ? w : -w;
      reasons.push(st.label);
    } else if (st.state === 'WHIPSAW_FAILED_BREAK') {
      bias += st.direction === 'UP' ? -w : w;
      reasons.push(st.label);
    } else if (st.state === 'FRESH_BREAKOUT') {
      reasons.push(st.label);
    }
  }

  if (tf1h.adx14 >= 25) reasons.push(`1h ADX ${tf1h.adx14} (추세 강함)`);
  if (fundingPct <= -0.05) { bias += 10; reasons.push(`음수 펀딩 ${fundingPct}% (숏 과밀)`); }
  else if (fundingPct >= 0.08) { bias -= 10; reasons.push(`높은 양수 펀딩 +${fundingPct}% (롱 과열)`); }
  else { reasons.push(`펀딩 ${fundingPct >= 0 ? '+' : ''}${fundingPct}% (중립)`); }

  if (whaleCvd?.divergence === 'ACCUMULATION') { bias += 15; reasons.push('🐋 대형·소형 체결 CVD 역행'); }
  else if (whaleCvd?.divergence === 'DISTRIBUTION') { bias -= 15; reasons.push('🐋 CVD 고래 매도'); }

  // Multi-TF CVD Support/Resistance proximity confluence & opposing core wall check
  if (cvdSummary) {
    const nearSup = cvdSummary.strongSupports.find(z => z.absDistPct <= 3.5);
    const nearRes = cvdSummary.strongResistances.find(z => z.absDistPct <= 3.5);
    if (nearSup && bias >= 0) {
      bias += 8;
      reasons.push(`🛡️ CVD ${nearSup.tier === 'CORE' ? '핵심' : '강한'} 지지 근접(${nearSup.tfLabel}·$${nearSup.centerPrice})`);
    }
    if (nearRes && bias <= 0) {
      bias -= 8;
      reasons.push(`🛡️ CVD ${nearRes.tier === 'CORE' ? '핵심' : '강한'} 저항 근접(${nearRes.tfLabel}·$${nearRes.centerPrice})`);
    }
    if (nearRes && nearRes.tier === 'CORE' && nearRes.absDistPct <= 2.5 && bias > 0) {
      bias -= 8;
      reasons.push(`🧱 직전 CVD 핵심 저항 벽(${nearRes.tfLabel}·$${nearRes.centerPrice}, +${nearRes.distPct}%)`);
    }
    if (nearSup && nearSup.tier === 'CORE' && nearSup.absDistPct <= 2.5 && bias < 0) {
      bias += 8;
      reasons.push(`🧱 직전 CVD 핵심 지지 벽(${nearSup.tfLabel}·$${nearSup.centerPrice}, ${nearSup.distPct}%)`);
    }
  }

  const overbought = (tf4h.rsi14 ?? 50) >= 74 && (tf1h.rsi14 ?? 50) >= 72;
  const oversold = (tf4h.rsi14 ?? 50) <= 26 && (tf1h.rsi14 ?? 50) <= 28;
  let recommendation = 'WAIT';
  let direction = bias >= 0 ? 'LONG' : 'SHORT';
  let stanceLabel = '관망 · 방향 혼조';
  if (bias >= 20) {
    recommendation = overbought ? 'WAIT_PULLBACK_LONG' : 'LONG';
    direction = 'LONG';
    stanceLabel = overbought ? '눌림목 대기 롱 (단기 과매수)' : '눌림목 분할 롱 (LONG)';
  } else if (bias <= -20) {
    recommendation = oversold ? 'WAIT_BOUNCE_SHORT' : 'SHORT';
    direction = 'SHORT';
    stanceLabel = oversold ? '반등 대기 숏 (단기 과매도)' : '반등 분할 숏 (SHORT)';
  }

  const lev = Math.max(1, Math.min(50, Math.round(Number(leverage) || 3)));
  const highLev = lev >= 6;
  const dir = direction === 'LONG' ? 1 : -1;
  const atr1h = tf1h.atr14 || price * 0.015;
  const atrPct = atr1h / price;

  // Leverage-aware spacing: tighter for high leverage so all DCA tiers & stop stay well before liquidation
  const maxStopDistPct = Math.max(0.015, Math.min(highLev ? 0.032 : 0.065, 0.27 / lev));
  const step1Dist = Math.min(Math.max(atrPct * 0.45, 0.006), maxStopDistPct * 0.25);
  const step2Dist = Math.min(Math.max(atrPct * 1.0, 0.014), maxStopDistPct * 0.52);
  const step3Dist = Math.min(Math.max(atrPct * 2.0, 0.028), maxStopDistPct * 0.85);

  // Collect candidate support/resistance anchors (CVD S/R walls + EMAs + Volume Profile HVNs/POCs)
  const cvdAnchors = cvdSummary
    ? (direction === 'LONG' ? cvdSummary.strongSupports : cvdSummary.strongResistances).map(z => ({
        price: z.centerPrice,
        label: `CVD ${z.tier === 'CORE' ? '핵심' : '강한'} ${direction === 'LONG' ? '지지' : '저항'}(${z.tfLabel}·${z.strength})`,
        isCvd: true,
      }))
    : [];

  const anchors = [
    ...cvdAnchors,
    tf15.ema50 && { price: tf15.ema50, label: '15m EMA50' },
    vp15.poc && { price: vp15.poc, label: '4일 POC' },
    tf1h.ema20 && { price: tf1h.ema20, label: '1h EMA20' },
    tf1h.ema50 && { price: tf1h.ema50, label: '1h EMA50' },
    tf4h.ema20 && { price: tf4h.ema20, label: '4h EMA20' },
    vp1h.poc && { price: vp1h.poc, label: '8일 POC' },
    ...(vp15.peaks || []).map(z => ({ price: z.price, label: `단기 HVN(${z.relVol}%)` })),
    ...(vp1h.peaks || []).map(z => ({ price: z.price, label: `8일 HVN(${z.relVol}%)` })),
  ].filter(Boolean);

  const pickAnchor = (targetPrice, minDistPct, maxDistPct, fallbackLabel) => {
    const matched = anchors
      .filter(a => {
        const d = dir * (price - a.price) / price;
        return d >= minDistPct && d <= maxDistPct;
      })
      .sort((a, b) => {
        // Give CVD strong zones a slight proximity preference (0.4% bonus) over generic HVNs
        const dA = Math.abs(a.price - targetPrice) / price - (a.isCvd ? 0.004 : 0);
        const dB = Math.abs(b.price - targetPrice) / price - (b.isCvd ? 0.004 : 0);
        return dA - dB;
      });
    if (matched.length) return matched[0];
    return { price: fmtPrice(targetPrice), label: fallbackLabel };
  };

  const a1 = pickAnchor(price * (1 - dir * step1Dist), 0.002, step2Dist * 0.85, '단기 눌림·1차 지지');
  const a2 = pickAnchor(price * (1 - dir * step2Dist), step1Dist * 1.15, step3Dist * 0.85, '1h 추세 지지(EMA20)');
  const a3 = pickAnchor(price * (1 - dir * step3Dist), step2Dist * 1.15, maxStopDistPct * 0.90, '핵심 매물대(HVN)');

  // Ensure strict monotonic ordering against direction
  const p1 = fmtPrice(a1.price);
  const p2 = dir * (p1 - a2.price) > price * 0.003 ? fmtPrice(a2.price) : fmtPrice(p1 * (1 - dir * Math.max(0.006, step2Dist - step1Dist)));
  const p3 = dir * (p2 - a3.price) > price * 0.003 ? fmtPrice(a3.price) : fmtPrice(p2 * (1 - dir * Math.max(0.008, step3Dist - step2Dist)));

  const weights = highLev ? [0.25, 0.35, 0.40] : [0.30, 0.30, 0.40];
  // Exact USD-weighted harmonic mean average entry (since each tier allocates USD margin -> qty = notional / price)
  const harmonicAvg = 1 / (weights[0] / p1 + weights[1] / p2 + weights[2] / p3);
  const avgEntry = fmtPrice(harmonicAvg);

  // Hard Stop strictly beyond p3, capped near leverage-safe ROE while NEVER crossing inside p3
  const rawStop = p3 * (1 - dir * Math.max(0.006, Math.min(atrPct * 0.6, maxStopDistPct * 0.5)));
  const cappedStop = avgEntry * (1 - dir * maxStopDistPct);
  const minBeyondP3 = p3 * (1 - dir * 0.004);
  const stopCandidate = dir === 1 ? Math.max(rawStop, cappedStop) : Math.min(rawStop, cappedStop);
  const stopPrice = fmtPrice(dir === 1 ? Math.min(stopCandidate, minBeyondP3) : Math.max(stopCandidate, minBeyondP3));
  const stopDistPct = Math.abs(avgEntry - stopPrice) / avgEntry;
  const estStopRoePct = +((stopDistPct * lev + 0.0012 * lev) * 100).toFixed(1);
  const estLiqPrice = fmtPrice(Math.max(price * 0.001, avgEntry * (1 - dir * Math.min(0.95, 0.9 / lev))));

  // Budget allocation based on live available margin
  const pct = Math.max(5, Math.min(50, Number(budgetPct) || 20));
  const avail = Number(availableUSD) > 0 ? Number(availableUSD) : null;
  const eq = Number(equityUSD) > 0 ? Number(equityUSD) : avail;
  const totalMarginUSD = avail ? Math.max(20, Math.round(avail * (pct / 100))) : 300;

  const tiers = [
    { step: '1차 진입', price: p1, weightPct: Math.round(weights[0] * 100), basis: a1.label },
    { step: '1차 추매', price: p2, weightPct: Math.round(weights[1] * 100), basis: a2.label },
    { step: '2차 추매', price: p3, weightPct: Math.round(weights[2] * 100), basis: a3.label },
  ].map(t => {
    const marginUSD = Math.round(totalMarginUSD * (t.weightPct / 100));
    const notionalUSD = Math.round(marginUSD * lev);
    const qty = fmtQty(notionalUSD / t.price);
    return { ...t, marginUSD, notionalUSD, qty };
  });

  const totalQty = fmtQty(tiers.reduce((s, t) => s + t.qty, 0));
  const totalNotionalUSD = tiers.reduce((s, t) => s + t.notionalUSD, 0);
  const estStopLossUSD = Math.round(totalNotionalUSD * (stopDistPct + 0.0012));
  const estStopEquityPct = eq ? +((estStopLossUSD / eq) * 100).toFixed(1) : null;

  // Take-profit targets (1.3R, 2.2R, 3.5R from avgEntry) with CVD opposing wall awareness
  const rDist = Math.max(stopDistPct, 0.015);
  const tp1Raw = avgEntry * (1 + dir * rDist * 1.3);
  const tp2Raw = avgEntry * (1 + dir * rDist * 2.2);
  const tp3Raw = avgEntry * (1 + dir * rDist * 3.5);
  const tp1Price = fmtPrice(tp1Raw);
  const tp2Price = fmtPrice(tp2Raw);
  const tp3Price = fmtPrice(tp3Raw);

  const opposingCvdWalls = cvdSummary
    ? (direction === 'LONG' ? cvdSummary.strongResistances : cvdSummary.strongSupports)
    : [];
  const blockingWallBeforeTp1 = opposingCvdWalls.find(w =>
    dir === 1 ? (w.centerPrice > price && w.centerPrice < tp1Price) : (w.centerPrice < price && w.centerPrice > tp1Price)
  ) || null;
  const tpObstacleWarning = blockingWallBeforeTp1
    ? `TP1 전방에 CVD ${blockingWallBeforeTp1.tier === 'CORE' ? '핵심' : '강한'} ${direction === 'LONG' ? '저항' : '지지'}(${blockingWallBeforeTp1.tfLabel}·$${blockingWallBeforeTp1.centerPrice}, ${blockingWallBeforeTp1.distPct >= 0 ? '+' : ''}${blockingWallBeforeTp1.distPct}%) 위치 — 분할 익절 권장`
    : null;

  const targets = [
    { label: 'TP1 (50% 익절 + 본전 스탑)', price: tp1Price, sharePct: 50 },
    { label: 'TP2 (30% 익절)', price: tp2Price, sharePct: 30 },
    { label: 'TP3 (잔여 20% 트레일링)', price: tp3Price, sharePct: 20 },
  ].map(tp => {
    const movePct = Math.abs(tp.price - avgEntry) / avgEntry;
    const roePct = +(movePct * lev * 100).toFixed(1);
    const rr = +(movePct / Math.max(stopDistPct, 0.001)).toFixed(2);
    const estProfitUSD = Math.round(totalNotionalUSD * (tp.sharePct / 100) * movePct);
    const nearWall = opposingCvdWalls.find(w => Math.abs(w.centerPrice - tp.price) / tp.price <= 0.015) || null;
    const cvdWallNote = nearWall
      ? `CVD ${nearWall.tier === 'CORE' ? '핵심' : '강한'} ${direction === 'LONG' ? '저항' : '지지'}(${nearWall.tfLabel}·$${nearWall.centerPrice})`
      : null;
    return { ...tp, movePct: +(movePct * 100).toFixed(2), roePct, rr, estProfitUSD, cvdWallNote };
  });

  return {
    ok: true,
    symbol,
    venueSymbol,
    at: Date.now(),
    market: { source: source || 'GATEIO', price: fmtPrice(price), chg24hPct, high24h, low24h, vol24hUSD, oiUSD: oi, oiVolRatioPct, fundingPct },
    timeframes: { m15: tf15, h1: tf1h, h4: tf4h },
    trendStructure,
    volumeProfile: { poc4d: vp15.poc, poc8d: vp1h.poc },
    whaleCvd,
    cvdSr: cvdSummary,
    recommendation,
    direction,
    stanceLabel,
    biasScore: bias,
    reasons,
    plan: {
      leverage: lev,
      marginMode: 'CROSSED',
      budgetPct: pct,
      availableUSD: avail ? +avail.toFixed(2) : null,
      equityUSD: eq ? +eq.toFixed(2) : null,
      totalMarginUSD,
      totalNotionalUSD,
      totalQty,
      avgEntry,
      tiers,
      stopPrice,
      estLiqPrice,
      stopDistPct: +(stopDistPct * 100).toFixed(2),
      estStopRoePct,
      estStopLossUSD,
      estStopEquityPct,
      targets,
      tpObstacleWarning,
      highLeverageWarning: highLev,
    },
  };
}

export async function fetchAndAdviseSymbol({
  symbol,
  leverage = 3,
  budgetPct = 20,
  availableUSD = null,
  equityUSD = null,
  fetchImpl = fetch,
  fetchCvdSrImpl = fetchSymbolCvdSr,
} = {}) {
  const norm = normalizeAdvisorSymbol(symbol);
  if (!norm) return { ok: false, error: 'INVALID_SYMBOL', message: '올바른 종목명을 입력하세요 (예: HYPE, HYPEUSDT)' };
  const getJson = url => fetchImpl(url, { signal: AbortSignal.timeout(9000) }).then(r => (r.ok ? r.json() : null)).catch(() => null);
  const cvdSrPromise = typeof fetchCvdSrImpl === 'function'
    ? Promise.resolve(fetchCvdSrImpl(norm.symbol)).catch(() => null)
    : Promise.resolve(null);

  // 1) Try Binance USDT-M Futures first (deeper liquidity, cleaner klines & aggTrades)
  const bSym = encodeURIComponent(norm.symbol);
  const [bt, boi, bprem, bk15m, bk1h, bk4h, btr, bBtcT] = await Promise.all([
    getJson(`${BINANCE_BASE}/ticker/24hr?symbol=${bSym}`),
    getJson(`${BINANCE_BASE}/openInterest?symbol=${bSym}`),
    getJson(`${BINANCE_BASE}/premiumIndex?symbol=${bSym}`),
    getJson(`${BINANCE_BASE}/klines?symbol=${bSym}&interval=15m&limit=300`),
    getJson(`${BINANCE_BASE}/klines?symbol=${bSym}&interval=1h&limit=200`),
    getJson(`${BINANCE_BASE}/klines?symbol=${bSym}&interval=4h&limit=120`),
    getJson(`${BINANCE_BASE}/aggTrades?symbol=${bSym}&limit=1000`),
    getJson(`${BINANCE_BASE}/ticker/24hr?symbol=BTCUSDT`),
  ]);

  if (bt?.lastPrice && Number(bt.lastPrice) > 0 && Array.isArray(bk1h) && bk1h.length > 0) {
    const lastPrice = Number(bt.lastPrice);
    const oiCoin = Number(boi?.openInterest) || 0;
    const tradesNorm = Array.isArray(btr)
      ? btr.map(x => ({ time: Number(x?.T ?? x?.time), price: Number(x?.p ?? x?.price), qty: Number(x?.q ?? x?.qty), isBuyerMaker: Boolean(x?.m ?? x?.isBuyerMaker) }))
      : [];
    const cvdSr = await cvdSrPromise;
    return buildTradeAdvice({
      symbol: norm.symbol,
      venueSymbol: norm.venueSymbol,
      source: 'BINANCE',
      ticker: bt,
      oiUSD: oiCoin * lastPrice,
      fundingRate: Number(bprem?.lastFundingRate) || 0,
      klines15m: Array.isArray(bk15m) ? bk15m : [],
      klines1h: bk1h,
      klines4h: Array.isArray(bk4h) ? bk4h : [],
      trades: tradesNorm,
      cvdSr,
      btcQuoteVolume24h: Number(bBtcT?.quoteVolume) || 2_000_000_000,
      leverage,
      availableUSD,
      equityUSD,
      budgetPct,
    });
  }

  // 2) Fallback to Gate.io perpetual futures (coins not on Binance, or a Binance-restricted host). Sizes are contracts:
  // x quanto_multiplier for coins; a trade's size is signed (+ taker buy, − taker sell).
  const gc = encodeURIComponent(norm.symbol.replace(/USDT$/, '_USDT'));
  const [gt, ginfo, gk15m, gk1h, gk4h, gtr, gBtc, cvdSr] = await Promise.all([
    getJson(`${GATE_BASE}/tickers?contract=${gc}`),
    getJson(`${GATE_BASE}/contracts/${gc}`),
    getJson(`${GATE_BASE}/candlesticks?contract=${gc}&interval=15m&limit=300`),
    getJson(`${GATE_BASE}/candlesticks?contract=${gc}&interval=1h&limit=200`),
    getJson(`${GATE_BASE}/candlesticks?contract=${gc}&interval=4h&limit=120`),
    getJson(`${GATE_BASE}/trades?contract=${gc}&limit=1000`),
    getJson(`${GATE_BASE}/tickers?contract=BTC_USDT`),
    cvdSrPromise,
  ]);
  const t = Array.isArray(gt) ? gt[0] : null;
  const last = Number(t?.last);
  if (!(last > 0)) {
    return { ok: false, error: 'SYMBOL_NOT_FOUND', message: `Binance·Gate.io 무기한 선물에서 ${norm.symbol} 시세를 찾지 못했습니다` };
  }
  const mult = Number(ginfo?.quanto_multiplier) > 0 ? Number(ginfo.quanto_multiplier) : 1;
  const gateKl = rows => (Array.isArray(rows) ? rows : []).map(k => ({ time: Number(k?.t) * 1000, open: Number(k?.o), high: Number(k?.h), low: Number(k?.l), close: Number(k?.c), volume: Number(k?.v) * mult }));
  const gateTrades = (Array.isArray(gtr) ? gtr : []).map(x => {
    const size = Number(x?.size);
    return { time: Math.round(Number(x?.create_time_ms) || Number(x?.create_time) * 1000), price: Number(x?.price), qty: Math.abs(size) * mult, isBuyerMaker: size < 0 };
  });
  const quoteVol = r => Number(r?.volume_24h_quote) || Number(r?.volume_24h_settle) || 0;
  return buildTradeAdvice({
    symbol: norm.symbol,
    venueSymbol: norm.venueSymbol,
    source: 'GATEIO',
    ticker: { lastPrice: last, priceChangePercent: Number(t.change_percentage) || 0, highPrice: Number(t.high_24h) || 0, lowPrice: Number(t.low_24h) || 0, quoteVolume: quoteVol(t) },
    oiUSD: (Number(t.total_size) || 0) * mult * (Number(t.mark_price) || last),
    fundingRate: Number(t.funding_rate) || 0,
    klines15m: gateKl(gk15m),
    klines1h: gateKl(gk1h),
    klines4h: gateKl(gk4h),
    trades: gateTrades,
    cvdSr,
    btcQuoteVolume24h: quoteVol(Array.isArray(gBtc) ? gBtc[0] : null) || 2_000_000_000,
    leverage,
    availableUSD,
    equityUSD,
    budgetPct,
  });
}

export function formatTradeAdviceTelegram(adv) {
  if (!adv?.ok) return `⚠️ 종목 분석 실패: ${adv?.message || adv?.error || 'UNKNOWN'}`;
  const m = adv.market;
  const p = adv.plan;
  const dirIcon = adv.recommendation === 'WAIT' ? '⏸️' : (adv.direction === 'LONG' ? '📈' : '📉');
  const budgetNote = p.availableUSD != null
    ? `가용 $${Math.round(p.availableUSD).toLocaleString()}의 ${p.budgetPct}% = 총 $${p.totalMarginUSD}`
    : `예시 증거금 총 $${p.totalMarginUSD}`;
  const structLines = [adv.trendStructure?.h4, adv.trendStructure?.h1]
    .filter(s => s && s.state !== 'NEUTRAL' && s.detail)
    .map(s => `• 가격구조(${s.tf}): ${s.detail}`);
  const cvdLines = [];
  if (adv.whaleCvd) {
    const wc = adv.whaleCvd;
    const whaleVal = wc.whaleCount > 0 ? wc.whaleCvdUSD : (wc.bigCvdUSD ?? wc.whaleCvdUSD);
    const retailVal = wc.shrimpCvdUSD;
    cvdLines.push(`• 실시간 체결 CVD: 고래 ${fmtUsdCompact(whaleVal)} · 개미 ${fmtUsdCompact(retailVal)}${wc.divergence ? ` (${wc.divergence})` : ''}${wc.stealthWhale ? ` · 🕵️ 분할알고 ${wc.stealthWhale.side} ${fmtUsdCompact(wc.stealthWhale.totalUSD)}` : ''}`);
  }
  if (adv.cvdSr) {
    const sup = adv.cvdSr.nearestCoreSupport || adv.cvdSr.nearestStrongSupport;
    const res = adv.cvdSr.nearestCoreResistance || adv.cvdSr.nearestStrongResistance;
    const parts = [];
    if (sup) parts.push(`지지 $${sup.centerPrice} (${sup.tfLabel}·${sup.distPct}%·강도${sup.strength})`);
    if (res) parts.push(`저항 $${res.centerPrice} (${res.tfLabel}·+${res.distPct}%·강도${res.strength})`);
    if (parts.length) cvdLines.push(`• CVD 핵심 지지/저항: ${parts.join(' / ')}`);
  }
  const lines = [
    `${dirIcon} [종목 매매 도우미] ${adv.symbol}${m.source ? ` (${m.source})` : ''} · ${adv.stanceLabel}`,
    '━━━━━━━━━━━━━━━━━━',
    `• 현재가: $${m.price} (24h ${m.chg24hPct >= 0 ? '+' : ''}${m.chg24hPct}% · 고 $${m.high24h} / 저 $${m.low24h})`,
    `• 선물: OI $${(m.oiUSD / 1e6).toFixed(2)}M (거래대금 대비 ${m.oiVolRatioPct}%) · 펀딩 ${m.fundingPct >= 0 ? '+' : ''}${m.fundingPct}%`,
    `• 추세: 15m RSI ${adv.timeframes.m15.rsi14 ?? '-'} · 1h RSI ${adv.timeframes.h1.rsi14 ?? '-'} (ADX ${adv.timeframes.h1.adx14 ?? '-'}) · 4h RSI ${adv.timeframes.h4.rsi14 ?? '-'}`,
    ...structLines,
    ...cvdLines,
    `• 근거: ${adv.reasons.join(' · ')}`,
    '━━━━━━━━━━━━━━━━━━',
    `🎯 추천 플랜 (${adv.direction} · ${p.leverage}배 교차 · ${budgetNote})`,
  ];
  for (const t of p.tiers) {
    lines.push(`• ${t.step} (${t.weightPct}%): $${t.price} · 증거금 $${t.marginUSD} (약 ${t.qty}) [${t.basis}]`);
  }
  lines.push(`• 예상 평단: $${p.avgEntry} (총 수량 약 ${p.totalQty} · 명목 $${p.totalNotionalUSD.toLocaleString()})`);
  lines.push(`• 🛑 손절가: $${p.stopPrice} (평단 대비 -${p.stopDistPct}% ≈ -${p.estStopRoePct}% ROE · 약 -$${p.estStopLossUSD}${p.estStopEquityPct != null ? ` / 자산 -${p.estStopEquityPct}%` : ''})`);
  for (const tp of p.targets) {
    lines.push(`• 💰 ${tp.label}: $${tp.price} (+${tp.roePct}% ROE · ${tp.rr}R · 약 +$${tp.estProfitUSD}${tp.cvdWallNote ? ` · ${tp.cvdWallNote}` : ''})`);
  }
  if (p.tpObstacleWarning) {
    lines.push(`🧱 ${p.tpObstacleWarning}`);
  }
  if (p.highLeverageWarning) {
    lines.push(`⚠️ 고배율(6배↑) 구간입니다. 추정 청산가 ~$${p.estLiqPrice} 전에 반드시 손절가 STOP_MARKET을 함께 설정하세요.`);
  }
  return lines.join('\n');
}
