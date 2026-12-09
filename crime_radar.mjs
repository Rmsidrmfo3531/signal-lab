// Step 2: Crime-Pump Candidate Radar (MM/Insider Pre-Pump & Top-Risk Scorer)
// Combines BingX small/mid-cap perpetual futures signals (OI buildup, OI/Volume ratio, negative funding squeeze fuel,
// early-ignition price/volume) with Step 1 on-chain CEX outflow/inflow events from OnchainWhaleMonitor.
import fs from 'node:fs';
import path from 'node:path';
import { whaleThresholds, bucketWhaleCvd } from './whale_cvd.mjs';

export const CRIME_RADAR_EXCLUDED = new Set([
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'TRXUSDT',
  'AVAXUSDT', 'LINKUSDT', 'DOTUSDT', 'LTCUSDT', 'BCHUSDT', 'SUIUSDT', 'TONUSDT', 'UNIUSDT',
  'ATOMUSDT', 'NEARUSDT', 'APTUSDT', 'ARBUSDT', 'OPUSDT', 'USDCUSDT', 'FDUSDUSDT',
]);

function isExcludedSymbol(sym) {
  const s = String(sym || '').toUpperCase().replace(/[-_]/g, '');
  if (!s.endsWith('USDT')) return true;
  if (CRIME_RADAR_EXCLUDED.has(s)) return true;
  // Skip TradFi stocks/FX/commodities (NCSK..., NCFX..., NCCO...)
  if (/^NC[A-Z]{2}/.test(s)) return true;
  return false;
}

/**
 * Summarize BingX public swap trades (/openApi/swap/v2/quote/trades) into Material Indicators
 * FireCharts CVD whale buckets (orange=shrimp, red, purple+brown=whale).
 * Merges consecutive same-timestamp & same-side fills into a single taker order.
 */
export function summarizeBingxWhaleCvd(rawTrades, {
  quoteVolume24h = null,
  referenceQuoteVolume24h = 2_000_000_000,
  minPurpleUSD = 10_000,
} = {}) {
  const rows = Array.isArray(rawTrades) ? rawTrades : [];
  if (!rows.length) return null;

  const merged = [];
  let minAt = Infinity;
  let maxAt = -Infinity;
  for (const r of rows) {
    const at = Number(r?.time ?? r?.ts);
    const price = Number(r?.price ?? r?.p);
    const qty = Number(r?.qty ?? r?.q);
    const quoteQty = Number(r?.quoteQty);
    const notionalUSD = quoteQty > 0 ? quoteQty : (price > 0 && qty > 0 ? price * qty : 0);
    if (!(notionalUSD > 0) || !Number.isFinite(at)) continue;
    const side = r?.isBuyerMaker === true || r?.m === true ? 'SELL' : 'BUY';
    if (at < minAt) minAt = at;
    if (at > maxAt) maxAt = at;
    const prev = merged.length ? merged[merged.length - 1] : null;
    if (prev && prev.at === at && prev.side === side) {
      prev.notionalUSD += notionalUSD;
      prev.qty += qty > 0 ? qty : 0;
    } else {
      merged.push({ at, price: price > 0 ? price : 0, qty: qty > 0 ? qty : 0, notionalUSD, side });
    }
  }
  if (!merged.length) return null;

  const thresholds = whaleThresholds({
    mode: 'auto',
    quoteVolume24h,
    referenceQuoteVolume24h,
    minPurpleUSD,
  });
  const res = bucketWhaleCvd(merged, { thresholds });
  const total = Number(res.totalNotionalUSD) || 0;
  const whaleCvdUSD = Number(res.whaleCvdUSD) || 0; // purple + brown
  const redCvdUSD = Number(res.buckets?.red?.cvdUSD) || 0;
  const bigCvdUSD = whaleCvdUSD + redCvdUSD; // red + purple + brown
  const shrimpCvdUSD = (Number(res.buckets?.orange?.cvdUSD) || 0) + (Number(res.buckets?.green?.cvdUSD) || 0); // orange + green (retail)
  const whaleSharePct = total > 0 ? Math.round((Math.abs(whaleCvdUSD) / total) * 1000) / 10 : 0;
  const bigSharePct = total > 0 ? Math.round((Math.abs(bigCvdUSD) / total) * 1000) / 10 : 0;

  const refCvd = res.whaleCount > 0 && Math.abs(whaleCvdUSD) >= thresholds.redMinUSD ? whaleCvdUSD : bigCvdUSD;
  let divergence = null;
  if (refCvd > 0 && shrimpCvdUSD < 0) divergence = 'ACCUMULATION';
  else if (refCvd < 0 && shrimpCvdUSD > 0) divergence = 'DISTRIBUTION';

  // Detect stealth whale (TWAP / algo order splitting): 15s window of >=5 sub-whale trades
  // on the same side (>=80% one-sided), aggregated >= purpleMinUSD, with uniform sizing (CV <= 0.45).
  let stealthWhale = null;
  const subWhales = merged.filter(tr => tr.notionalUSD >= thresholds.greenMinUSD && tr.notionalUSD < thresholds.purpleMinUSD);
  if (subWhales.length >= 5) {
    const winMs = 15_000;
    const buckets = new Map();
    for (const tr of subWhales) {
      const b = Math.floor(tr.at / winMs);
      let entry = buckets.get(b);
      if (!entry) {
        entry = { buy: [], sell: [], buyUSD: 0, sellUSD: 0 };
        buckets.set(b, entry);
      }
      if (String(tr.side || '').toUpperCase() === 'BUY') { entry.buy.push(tr.notionalUSD); entry.buyUSD += tr.notionalUSD; }
      else { entry.sell.push(tr.notionalUSD); entry.sellUSD += tr.notionalUSD; }
    }
    for (const entry of buckets.values()) {
      const tot = entry.buyUSD + entry.sellUSD;
      if (!(tot > 0)) continue;
      for (const [side, arr, sideUSD] of [['BUY', entry.buy, entry.buyUSD], ['SELL', entry.sell, entry.sellUSD]]) {
        if (arr.length < 5 || sideUSD < thresholds.purpleMinUSD || sideUSD / tot < 0.8) continue;
        const mean = sideUSD / arr.length;
        const variance = arr.reduce((s, v) => s + (v - mean) ** 2, 0) / arr.length;
        const cv = mean > 0 ? Math.sqrt(variance) / mean : 1;
        if (cv <= 0.45 && (!stealthWhale || sideUSD > stealthWhale.totalUSD)) {
          stealthWhale = {
            side,
            totalUSD: Math.round(sideUSD),
            count: arr.length,
            avgTradeUSD: Math.round(mean),
            cv: +cv.toFixed(2),
            windowSec: 15,
          };
        }
      }
    }
  }

  return {
    whaleCvdUSD,
    redCvdUSD,
    bigCvdUSD,
    shrimpCvdUSD,
    whaleCount: res.whaleCount,
    redCount: Number(res.buckets?.red?.count) || 0,
    totalNotionalUSD: total,
    trades: res.trades,
    whaleSharePct,
    bigSharePct,
    divergence,
    stealthWhale,
    spanMin: Number.isFinite(minAt) && maxAt >= minAt ? Math.round(((maxAt - minAt) / 60000) * 10) / 10 : 0,
    thresholds,
  };
}

function fmtUsdSigned(v) {
  const n = Number(v) || 0;
  const sign = n >= 0 ? '+' : '-';
  const abs = Math.abs(n);
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${Math.round(abs)}`;
}

/**
 * Score a single BingX small/mid-cap futures symbol for crime-pump candidacy (0..100).
 * Factors:
 *  - OI buildup & OI/24hVol ratio (up to 35 pts)
 *  - Negative funding squeeze fuel (up to 25 pts)
 *  - Early ignition price/volume sweet spot (up to 20 pts)
 *  - FireCharts CVD whale accumulation / distribution (up to 18 pts; flags distribution)
 *  - On-chain CEX outflow / insider accumulation bonus (up to 20 pts)
 * Also attaches `topWarning: true` when on-chain CEX inflow or pumped-coin CVD whale distribution is detected.
 */
export function scoreCrimeCandidate({
  symbol,
  lastPrice,
  change24hPct = 0,
  quoteVolume24hUSD = 0,
  oiUSD = 0,
  prevOiUSD = null,
  fundingRate = 0,
  whaleCvd = null,
  onchainEvents = [],
  monitorHolding = false,
  nowMs = Date.now(),
  inflowMaxAgeMs = 4 * 3600_000,
} = {}) {
  const sym = String(symbol || '').toUpperCase().replace(/[-_]/g, '');
  if (isExcludedSymbol(sym)) return null;
  const price = Number(lastPrice);
  const vol = Number(quoteVolume24hUSD);
  const oi = Number(oiUSD);
  const chg = Number(change24hPct);
  const fund = Number(fundingRate);
  if (!(price > 0) || !(vol > 0) || (!monitorHolding && (vol < 500_000 || vol > 350_000_000))) return null;

  let score = 0;
  const reasons = [];

  // 1) OI concentration & buildup (max 35 pts)
  const oiVolRatio = vol > 0 && oi > 0 ? oi / vol : 0;
  const oiChangePct = Number(prevOiUSD) > 0 && oi > 0 ? ((oi / Number(prevOiUSD)) - 1) * 100 : null;
  if (oiVolRatio >= 0.6) { score += 18; reasons.push(`OI/거래대금 ${(oiVolRatio * 100).toFixed(0)}% 과밀`); }
  else if (oiVolRatio >= 0.35) { score += 12; reasons.push(`OI/거래대금 ${(oiVolRatio * 100).toFixed(0)}%`); }
  else if (oiVolRatio >= 0.2) { score += 6; }

  if (oiChangePct !== null) {
    if (oiChangePct >= 40) { score += 17; reasons.push(`OI 급증 +${oiChangePct.toFixed(0)}%`); }
    else if (oiChangePct >= 20) { score += 12; reasons.push(`OI 증가 +${oiChangePct.toFixed(0)}%`); }
    else if (oiChangePct >= 10) { score += 6; reasons.push(`OI +${oiChangePct.toFixed(0)}%`); }
  }

  // 2) Negative funding = short-squeeze fuel (max 25 pts)
  const fundPct = fund * 100;
  if (fundPct <= -0.15) { score += 25; reasons.push(`강한 음펀딩 ${fundPct.toFixed(3)}%`); }
  else if (fundPct <= -0.05) { score += 18; reasons.push(`음펀딩 ${fundPct.toFixed(3)}%`); }
  else if (fundPct <= -0.015) { score += 10; reasons.push(`약음펀딩 ${fundPct.toFixed(3)}%`); }

  // 3) Early ignition sweet spot: +5%..+80% (not dead, not already +500% exhausted) (max 20 pts)
  if (chg >= 8 && chg <= 65) { score += 20; reasons.push(`초기 시동 +${chg.toFixed(1)}%`); }
  else if (chg > 65 && chg <= 150) { score += 12; reasons.push(`급등 진행 +${chg.toFixed(1)}%`); }
  else if (chg >= 2 && chg < 8) { score += 10; reasons.push(`압축/상승 초입 +${chg.toFixed(1)}%`); }
  else if (chg > 150) { score += 6; reasons.push(`24시간 급등 +${chg.toFixed(1)}%`); }

  // 4) FireCharts CVD Whale flow (보라+갈색 대형고래 / 빨강 중형고래 vs 주황 새우) (max +18 pts)
  let cvdWhaleFlag = null;
  let cvdWhaleSummary = null;
  let topWarning = false;
  if (whaleCvd && Number(whaleCvd.totalNotionalUSD) > 0) {
    const wUsd = Number(whaleCvd.whaleCvdUSD) || 0;
    const bUsd = Number(whaleCvd.bigCvdUSD) || 0;
    const sUsd = Number(whaleCvd.shrimpCvdUSD) || 0;
    const wShare = Number(whaleCvd.whaleSharePct) || 0;
    const bShare = Number(whaleCvd.bigSharePct) || 0;
    const wCount = Number(whaleCvd.whaleCount) || 0;
    const div = whaleCvd.divergence || null;

    if (wCount > 0 && wUsd > 0 && wShare >= 8 && div === 'ACCUMULATION') {
      score += 18;
      cvdWhaleFlag = 'WHALE_ACCUMULATION';
      reasons.push(`CVD 보라/갈색 고래 순매수 ${fmtUsdSigned(wUsd)}·새우 매도`);
    } else if (wCount > 0 && wUsd > 0 && wShare >= 8) {
      score += 14;
      cvdWhaleFlag = 'WHALE_BUY';
      reasons.push(`CVD 보라/갈색 고래 순매수 ${fmtUsdSigned(wUsd)}`);
    } else if (bUsd > 0 && bShare >= 12 && div === 'ACCUMULATION') {
      score += 10;
      cvdWhaleFlag = 'BIG_ACCUMULATION';
      reasons.push(`CVD 중대형 고래 순매수 ${fmtUsdSigned(bUsd)}·새우 매도`);
    } else if ((wCount > 0 && wUsd < 0 && wShare >= 8) || (bUsd < 0 && bShare >= 15 && div === 'DISTRIBUTION')) {
      cvdWhaleFlag = 'WHALE_DISTRIBUTION';
      const dumpUsd = wCount > 0 && wUsd < 0 ? wUsd : bUsd;
      if (chg >= 40) {
        topWarning = true;
        reasons.push(`⚠️ CVD 고래 대량 순매도 ${fmtUsdSigned(dumpUsd)}`);
      } else {
        score = Math.max(0, score - 10);
        reasons.push(`⚠️ CVD 고래 순매도 ${fmtUsdSigned(dumpUsd)}`);
      }
    }

    if (whaleCvd.stealthWhale) {
      const sw = whaleCvd.stealthWhale;
      if (sw.side === 'BUY') {
        if (cvdWhaleFlag !== 'WHALE_ACCUMULATION') {
          score += 10;
          cvdWhaleFlag = cvdWhaleFlag || 'STEALTH_ACCUMULATION';
        }
        reasons.push(`🕵️ 유사 규모 연속 매수 체결( +${fmtUsdSigned(sw.totalUSD).replace(/^\+/, '')}·${sw.count}건)`);
      } else if (sw.side === 'SELL') {
        if (chg >= 50) topWarning = true;
        cvdWhaleFlag = cvdWhaleFlag || 'STEALTH_DISTRIBUTION';
        reasons.push(`⚠️ 유사 규모 연속 매도 체결( -${fmtUsdSigned(sw.totalUSD).replace(/^\+/, '')}·${sw.count}건)`);
      }
    }

    cvdWhaleSummary = {
      whaleCvdUSD: Math.round(wUsd),
      bigCvdUSD: Math.round(bUsd),
      shrimpCvdUSD: Math.round(sUsd),
      whaleCount: wCount,
      whaleSharePct: wShare,
      bigSharePct: bShare,
      divergence: div,
      stealthWhale: whaleCvd.stealthWhale || null,
      flag: cvdWhaleFlag,
    };
  }

  // 5) On-chain bonus / top warning (max 20 pts)
  const baseSym = sym.replace(/USDT$/, '');
  const matched = (onchainEvents || []).filter(e => String(e?.symbol || '').toUpperCase().replace(/USDT$/, '') === baseSym);
  const freshInflow = e => !e?.timestamp || (Number(nowMs) - Number(e.timestamp)) <= inflowMaxAgeMs;
  const hasInsiderOutflow = matched.some(e => e.kind === 'INSIDER_CEX_OUTFLOW');
  const hasCexOutflow = matched.some(e => e.kind === 'CEX_OUTFLOW' || e.kind === 'COORDINATED_CEX_OUTFLOW');
  const hasInsiderInflow = matched.some(e => e.kind === 'INSIDER_CEX_INFLOW' && freshInflow(e));
  const hasCexInflow = matched.some(e => (e.kind === 'CEX_INFLOW' || e.kind === 'COORDINATED_CEX_INFLOW') && freshInflow(e));

  let onchainFlag = null;
  if (hasInsiderOutflow) {
    score += 20;
    onchainFlag = 'INSIDER_OUTFLOW';
    reasons.push('온체인 참고지갑 대량 출금');
  } else if (hasCexOutflow) {
    score += 12;
    onchainFlag = 'CEX_OUTFLOW';
    reasons.push('온체인 거래소 대량 출금');
  }
  if (hasInsiderInflow || hasCexInflow) {
    // Early-stage (< +30%) with active futures whale accumulation -> mixed/conflict (block auto-entry, avoid false TOP_WARNING dump)
    if (chg < 30 && cvdWhaleSummary?.flag === 'WHALE_ACCUMULATION') {
      score = Math.max(0, score - 10);
      onchainFlag = 'INFLOW_CONFLICT';
      reasons.push('⚠️ 거래소 입금·CVD 순매수 혼조(신규 진입 보류)');
    } else {
      topWarning = true;
      onchainFlag = hasInsiderInflow ? 'INSIDER_INFLOW' : 'CEX_INFLOW';
      reasons.push(hasInsiderInflow ? '⚠️ 참고지갑 거래소 입금' : '⚠️ 거래소 대량 입금');
    }
  }

  score = Math.min(100, Math.round(score));
  const stage = topWarning
    ? 'TOP_WARNING'
    : chg > 150
      ? 'OVERHEATED'
      : score >= 75
        ? 'HIGH_ALERT'
        : score >= 55
          ? 'WATCH'
          : 'LOW';

  return {
    symbol: sym,
    lastPrice: price,
    change24hPct: Math.round(chg * 100) / 100,
    quoteVolume24hUSD: Math.round(vol),
    oiUSD: Math.round(oi),
    oiVolRatioPct: Math.round(oiVolRatio * 1000) / 10,
    oiChangePct: oiChangePct !== null ? Math.round(oiChangePct * 10) / 10 : null,
    fundingPct: Math.round(fundPct * 10000) / 10000,
    cvdWhale: cvdWhaleSummary,
    onchainFlag,
    topWarning,
    stage,
    score,
    reasons,
  };
}

export function crimeMarketWarning(candidate) {
  if (candidate.topWarning || candidate.stage === 'TOP_WARNING') return 'TOP';
  if (candidate.stage === 'OVERHEATED' || candidate.change24hPct > 150) return 'OVERHEATED';
  if (candidate.cvdWhale?.flag === 'WHALE_DISTRIBUTION' || candidate.cvdWhale?.flag === 'STEALTH_DISTRIBUTION') return 'DISTRIBUTION';
  if (candidate.onchainFlag === 'INFLOW_CONFLICT') return 'INFLOW_CONFLICT';
  return null;
}

export function formatCrimeRadarAlert(cand) {
  if (!cand) return '';
  const isTop = Boolean(cand.topWarning);
  const isDist = cand.cvdWhale?.flag === 'WHALE_DISTRIBUTION';
  const head = isTop
    ? `🚨 [크라임·위험 점검] ${cand.symbol} · ${cand.score}점`
    : `🔥 [크라임 후보] ${cand.symbol} · ${cand.score}점`;
  const signalText = isTop
    ? '전략 위험 조건 감지'
    : isDist
      ? '고래 매도 혼조 (추격 주의)'
      : cand.stage === 'OVERHEATED'
        ? '24시간 급등'
        : '크라임 후보 관측';
  const meaningText = isTop
    ? '전략의 신규 롱 진입 보류 조건에 해당합니다.'
    : isDist
      ? '대형 체결 구간에서 매도 우위가 관측됐습니다.'
      : cand.stage === 'OVERHEATED'
        ? '이미 큰 폭으로 오른 과열 구간입니다. 추가 스퀴즈와 급락 변동성이 모두 크니 추격 진입을 주의하세요.'
        : '선물 지표와 관측된 수급을 바탕으로 계산한 후보 점수입니다.';
  const oiPart = cand.oiUSD >= 1e6 ? `$${(cand.oiUSD / 1e6).toFixed(2)}M` : `$${(cand.oiUSD / 1e3).toFixed(0)}K`;
  const volPart = cand.quoteVolume24hUSD >= 1e6 ? `$${(cand.quoteVolume24hUSD / 1e6).toFixed(2)}M` : `$${(cand.quoteVolume24hUSD / 1e3).toFixed(0)}K`;
  const fundNote = cand.fundingPct <= -0.15 ? ' (강한 숏 과밀)' : cand.fundingPct <= -0.05 ? ' (숏 우위)' : '';
  const lines = [
    head,
    '━━━━━━━━━━━━━━━━━━',
    `• 종목: ${cand.symbol}`,
    `• 신호: ${signalText}`,
    `• 가격: $${cand.lastPrice} (24h ${cand.change24hPct >= 0 ? '+' : ''}${cand.change24hPct}%)`,
    `• 선물: OI ${oiPart} (거래대금 ${volPart} 대비 ${cand.oiVolRatioPct}%${cand.oiChangePct != null ? ` · 변동 ${cand.oiChangePct >= 0 ? '+' : ''}${cand.oiChangePct}%` : ''})`,
    `• 펀딩: ${cand.fundingPct}%${fundNote}`,
  ];
  if (cand.cvdWhale && (cand.cvdWhale.whaleCount > 0 || cand.cvdWhale.bigCvdUSD !== 0)) {
    const w = cand.cvdWhale;
    const divLabel = w.divergence === 'ACCUMULATION' ? ' · 대형 체결 순매수/소형 체결 순매도' : w.divergence === 'DISTRIBUTION' ? ' · 고래매도/새우매수' : '';
    lines.push(`• 🐋 CVD 고래: 보라+갈색 ${fmtUsdSigned(w.whaleCvdUSD)} (비중 ${w.whaleSharePct}%) · 중대형 ${fmtUsdSigned(w.bigCvdUSD)} · 새우 ${fmtUsdSigned(w.shrimpCvdUSD)}${divLabel}`);
  }
  if (cand.cvdWhale?.stealthWhale) {
    const sw = cand.cvdWhale.stealthWhale;
    lines.push(`• 🕵️ 유사 규모 연속 체결: ${sw.side === 'BUY' ? '연속 매수 체결' : '연속 매도 체결'} ${sw.side === 'BUY' ? '+' : '-'}$${(sw.totalUSD / 1e3).toFixed(1)}K (${sw.windowSec}초 내 ${sw.count}건 · 건당 약 $${sw.avgTradeUSD})`);
  }
  if (cand.catalyst?.summaryKo) {
    lines.push(`• 📰 재료/뉴스: ${cand.catalyst.summaryKo}`);
  }
  lines.push(`• 근거: ${cand.reasons.join(' · ')}`);
  lines.push(`• 의미: ${meaningText}`);
  return lines.join('\n');
}

export function formatCrimeDowngradeAlert(cand, prev = null, alertMinScore = 75) {
  if (!cand) return '';
  const prevScore = Number(prev?.score);
  const scorePart = Number.isFinite(prevScore) ? `${cand.score}점 (이전 ${prevScore}점)` : `${cand.score}점`;
  const oiPart = cand.oiUSD >= 1e6 ? `$${(cand.oiUSD / 1e6).toFixed(2)}M` : `$${(cand.oiUSD / 1e3).toFixed(0)}K`;
  const volPart = cand.quoteVolume24hUSD >= 1e6 ? `$${(cand.quoteVolume24hUSD / 1e6).toFixed(2)}M` : `$${(cand.quoteVolume24hUSD / 1e3).toFixed(0)}K`;
  const fundNote = cand.fundingPct <= -0.15 ? ' (강한 숏 과밀)' : cand.fundingPct <= -0.05 ? ' (숏 우위)' : '';
  const lines = [
    `📉 [크라임 → 관찰 후보] ${cand.symbol} · ${scorePart}`,
    '━━━━━━━━━━━━━━━━━━',
    `• 종목: ${cand.symbol}`,
    '• 신호: 강도 약화 · 크라임 후보 → 관찰 후보 하향',
    `• 가격: $${cand.lastPrice} (24h ${cand.change24hPct >= 0 ? '+' : ''}${cand.change24hPct}%)`,
    `• 선물: OI ${oiPart} (거래대금 ${volPart} 대비 ${cand.oiVolRatioPct}%${cand.oiChangePct != null ? ` · 변동 ${cand.oiChangePct >= 0 ? '+' : ''}${cand.oiChangePct}%` : ''})`,
    `• 펀딩: ${cand.fundingPct}%${fundNote}`,
  ];
  if (cand.cvdWhale && (cand.cvdWhale.whaleCount > 0 || cand.cvdWhale.bigCvdUSD !== 0)) {
    const w = cand.cvdWhale;
    const divLabel = w.divergence === 'ACCUMULATION' ? ' · 대형 체결 순매수/소형 체결 순매도' : w.divergence === 'DISTRIBUTION' ? ' · 고래매도/새우매수' : '';
    lines.push(`• 🐋 CVD 고래: 보라+갈색 ${fmtUsdSigned(w.whaleCvdUSD)} (비중 ${w.whaleSharePct}%) · 중대형 ${fmtUsdSigned(w.bigCvdUSD)} · 새우 ${fmtUsdSigned(w.shrimpCvdUSD)}${divLabel}`);
  }
  lines.push(`• 근거: ${cand.reasons.join(' · ')}`);
  lines.push(`• 의미: 크라임 후보 기준(${alertMinScore}점)에서 내려와 관찰 후보(55~${alertMinScore - 1}점)로 강도가 약화됐습니다. 추격 진입을 보류하고 재강화·이탈 여부를 지켜보세요.`);
  return lines.join('\n');
}

export function formatCrimeAutoExitAlert(cand, held = null, result = null) {
  if (!cand) return '';
  const stateLabel = held?.inProfit === true ? '수익 구간' : held?.inProfit === false ? '손실 구간 (강제 리스크 축소)' : '보유 롱';
  const closeLine = result?.fullClosed
    ? `전량 시장가 청산 완료${result?.closeResult?.fallbackFromHalf ? ' (최소 주문 단위 미만으로 전량 전환)' : ''}`
    : result?.halfClosed
      ? '50% 시장가 익절·청산 완료'
      : `청산 실패 (${result?.closeResult?.error || result?.error || 'UNKNOWN'})`;
  let stopLine = '';
  if (result?.fullClosed) {
    stopLine = '잔여 포지션 없음';
  } else if (result?.stopResult?.ok) {
    stopLine = `잔여 50% 본전 스탑 설정 (${result.stopResult.stopPrice} USDT)`;
  } else if (result?.stopResult?.error === 'NOT_IN_PROFIT') {
    stopLine = '본전 스탑 불가 (손실 구간 · 잔여 50% 수동 확인 필요)';
  } else if (result?.stopResult?.error === 'VENUE_ERROR_110406') {
    stopLine = '기존 보호 스탑 유지 중';
  } else if (result?.halfClosed && result?.stopResult) {
    stopLine = `본전 스탑 실패 (${result.stopResult.error || 'UNKNOWN'} · 잔여 50% 확인 필요)`;
  }
  const execSummary = stopLine ? `${closeLine} · ${stopLine}` : closeLine;
  const lines = [
    `🛡️ [실계좌 자동 청산·익절] ${cand.symbol} · ${cand.score}점`,
    '━━━━━━━━━━━━━━━━━━',
    `• 종목: ${cand.symbol} (실계좌 롱 · ${stateLabel})`,
    '• 트리거: 전략 위험 조건',
    `• 가격: $${cand.lastPrice} (24h ${cand.change24hPct >= 0 ? '+' : ''}${cand.change24hPct}%)`,
    `• 체결: ${execSummary}`,
    `• 근거: ${(cand.reasons || []).join(' · ')}`,

  ];
  return lines.join('\n');
}

export function computeCrimeEntryPlan(cand, {
  minMarginUSD = 200,
  maxMarginUSD = 300,
  minLeverage = 2,
  maxLeverage = 3,
  slPct = 12,
} = {}) {
  const minM = Math.max(10, Number(minMarginUSD) || 200);
  const maxM = Math.max(minM, Number(maxMarginUSD) || 300);
  const minL = Math.max(1, Math.min(20, Math.round(Number(minLeverage) || 2)));
  const maxL = Math.max(minL, Math.min(20, Math.round(Number(maxLeverage) || 3)));
  const score = Number(cand?.score) || 0;
  let marginUSD = minM;
  let leverage = minL;
  if (score >= 85) {
    marginUSD = maxM;
    leverage = maxL;
  } else if (score >= 80) {
    marginUSD = Math.round((minM + maxM) / 2);
    leverage = maxL;
  }
  const price = Number(cand?.lastPrice) || 0;
  const sl = Number(slPct) > 0 && price > 0
    ? Number((price * (1 - Number(slPct) / 100)).toPrecision(6))
    : null;
  return {
    symbol: cand?.symbol || '',
    side: 'LONG',
    marginUSD,
    leverage,
    notionalUSD: Math.round(marginUSD * leverage),
    marginMode: 'CROSSED',
    slPct: Number(slPct) > 0 ? Number(slPct) : 0,
    slPrice: sl,
  };
}

export function formatCrimeAutoEntryAlert(cand, plan, result = null) {
  if (!cand || !plan) return '';
  const ok = Boolean(result?.ok);
  const execLine = ok
    ? `시장가 진입 완료 · 수량 ${result?.filledQty ?? result?.plan?.qty ?? '-'}${plan.slPrice ? ` · 손절가 $${plan.slPrice} (-${plan.slPct}%)` : ''}`
    : `진입 실패 (${result?.error || result?.message || 'UNKNOWN'})`;
  const lines = [
    `${ok ? '🚀' : '⚠️'} [실계좌 크라임 후보 자동 진입${ok ? '' : ' 실패'}] ${cand.symbol} · ${cand.score}점`,
    '━━━━━━━━━━━━━━━━━━',
    `• 종목: ${cand.symbol} (실계좌 롱 · ${plan.marginMode === 'ISOLATED' ? '격리' : '교차'})`,
    `• 진입: 증거금 $${plan.marginUSD} · 레버리지 ${plan.leverage}배 (명목 약 $${plan.notionalUSD})`,
    `• 가격: $${cand.lastPrice} (24h ${cand.change24hPct >= 0 ? '+' : ''}${cand.change24hPct}%)`,
    `• 체결: ${execLine}`,
    ...(cand.catalyst?.summaryKo ? [`• 📰 재료/뉴스: ${cand.catalyst.summaryKo}`] : []),
    `• 근거: ${(cand.reasons || []).join(' · ')}`,
    `• 의미: ${ok
      ? '크라임 후보 신규 등록으로 실계좌 롱 자동 진입을 완료했습니다. 전략 위험 조건 충족 시 절반 익절+본전 스탑이 자동 작동합니다.'
      : '크라임 후보 신규 등록으로 자동 진입을 시도했으나 거절/실패했습니다. 잔고·증거금·포지션 상태를 확인해 주세요.'}`,
  ];
  return lines.join('\n');
}

export function formatCrimeCatalystBlockAlert(cand, cat) {
  if (!cand || !cat) return '';
  const lines = [
    `🛑 [크라임 진입 차단 · ${cat.labelKo || cat.kind}] ${cand.symbol} · ${cand.score}점`,
    '━━━━━━━━━━━━━━━━━━',
    `• 종목: ${cand.symbol} ($${cand.lastPrice} · 24h ${cand.change24hPct >= 0 ? '+' : ''}${cand.change24hPct}%)`,
    `• 사유: ${cat.summaryKo || cat.blockReason || 'CATALYST_BLOCK'}`,
    ...(Array.isArray(cat.headlines) && cat.headlines.length
      ? [`• 확인 기사: ${cat.headlines.slice(0, 2).map(h => `[${h.source || '뉴스'}] ${h.title}`).join(' / ')}`]
      : []),
    `• 의미: 상장빔 추격 또는 악재 구간으로 확인되어 크라임 자동 진입을 보류했습니다.`,
  ];
  return lines.join('\n');
}

// Older saved radar cards contain the original interpretation in their reason strings.
function restoreCards(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map(card => ({
    ...card,
    reasons: (card.reasons || []).map(reason => String(reason)
      .replace(/\((?:매집|품절|고점경보|설거지 주의|고점 설거지 주의)\)/g, '')
      .replace('거래소 입금·CVD 매집 혼조', '거래소 입금·CVD 순매수 혼조')
      .replace('은닉 고래(TWAP 쪼개기 매집', '유사 규모 연속 매수 체결(')
      .replace('은닉 고래(TWAP 쪼개기 매도', '유사 규모 연속 매도 체결(')
      .replace('고점 과열 구간', '24시간 급등').replace('고래 매집', '고래 순매수')),
  }));
}

function readJsonSafe(file, fallback) {
  try { if (file && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  return fallback;
}
function writeJsonSafe(file, obj) {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
    fs.renameSync(tmp, file);
  } catch {}
}

/**
 * Step 2 Crime-Pump Candidate Radar.
 * Scans BingX small/mid-cap perpetual tickers, fetches OI & funding for top active candidates,
 * merges Step 1 on-chain alerts, and emits optional Telegram alerts for high-conviction candidates.
 */
export class CrimePumpRadar {
  constructor({
    directory = null,
    enabled = true,
    sendTelegram = false,
    alertMinScore = 75,
    cooldownMs = 6 * 3600_000,
    maxInspect = 25,
    autoExitEnabled = false,
    autoExitCooldownMs = 12 * 3600_000,
    autoEntryEnabled = false,
    autoEntryCooldownMs = 24 * 3600_000,
    maxAutoEntryOpen = 3,
    autoEntryConfig = {},
    fetchTickers = async () => [],
    fetchSymbolMetrics = async () => ({ oiUSD: 0, fundingRate: 0 }),
    getOnchainEvents = () => [],
    getHeldLongs = async () => null,
    getStrategyLongs = () => [],
    onTradingScan = () => {},
    onHeldTopWarning = null,
    onCrimeEntry = null,
    checkCatalyst = null,
    catalystCacheMs = 15 * 60_000,
    sendText = async () => {},
    log = () => {},
    now = () => Date.now(),
  } = {}) {
    this.directory = directory;
    this.enabled = Boolean(enabled);
    this.sendTelegram = Boolean(sendTelegram);
    this.alertMinScore = Number(alertMinScore) || 75;
    this.cooldownMs = Number(cooldownMs) >= 0 ? Number(cooldownMs) : 6 * 3600_000;
    this.maxInspect = Math.max(5, Math.min(60, Number(maxInspect) || 25));
    this.autoExitEnabled = Boolean(autoExitEnabled);
    this.autoExitCooldownMs = Number(autoExitCooldownMs) >= 0 ? Number(autoExitCooldownMs) : 12 * 3600_000;
    this.autoEntryEnabled = Boolean(autoEntryEnabled);
    this.autoEntryCooldownMs = Number(autoEntryCooldownMs) >= 0 ? Number(autoEntryCooldownMs) : 24 * 3600_000;
    this.maxAutoEntryOpen = Math.max(1, Math.min(10, Number(maxAutoEntryOpen) || 3));
    this.autoEntryConfig = autoEntryConfig && typeof autoEntryConfig === 'object' ? { ...autoEntryConfig } : {};
    this.fetchTickers = fetchTickers;
    this.fetchSymbolMetrics = fetchSymbolMetrics;
    this.getOnchainEvents = getOnchainEvents;
    this.getHeldLongs = getHeldLongs;
    this.getStrategyLongs = getStrategyLongs;
    this.onTradingScan = onTradingScan;
    this.onHeldTopWarning = typeof onHeldTopWarning === 'function' ? onHeldTopWarning : null;
    this.onCrimeEntry = typeof onCrimeEntry === 'function' ? onCrimeEntry : null;
    this.checkCatalyst = typeof checkCatalyst === 'function' ? checkCatalyst : null;
    this.catalystCacheMs = Number(catalystCacheMs) >= 0 ? Number(catalystCacheMs) : 15 * 60_000;
    this._catalystCache = new Map();
    this.sendText = sendText;
    this.log = log;
    this.now = now;

    this.stateFile = directory ? path.join(directory, 'crime-radar-state.json') : null;
    const saved = readJsonSafe(this.stateFile, null);
    this.state = {
      prevOi: saved?.prevOi && typeof saved.prevOi === 'object' ? saved.prevOi : {},
      cooldowns: saved?.cooldowns && typeof saved.cooldowns === 'object' ? saved.cooldowns : {},
      activeHighAlerts: saved?.activeHighAlerts && typeof saved.activeHighAlerts === 'object' ? saved.activeHighAlerts : {},
      autoExitedPositions: saved?.autoExitedPositions && typeof saved.autoExitedPositions === 'object' ? saved.autoExitedPositions : {},
      autoEnteredActive: saved?.autoEnteredActive && typeof saved.autoEnteredActive === 'object' ? saved.autoEnteredActive : {},
      autoEntryCooldowns: saved?.autoEntryCooldowns && typeof saved.autoEntryCooldowns === 'object' ? saved.autoEntryCooldowns : {},
      candidates: restoreCards(saved?.candidates),
      heldWarnings: [],
      heldScanAt: null,
      detections: restoreCards(saved?.detections),
      lastScanAt: Number(saved?.lastScanAt) || 0,
      lastError: saved?.lastError || null,
    };
  }

  #save() { writeJsonSafe(this.stateFile, this.state); }

  scanOnce() {
    this.pendingScan ??= this.#scan().finally(() => { this.pendingScan = null; });
    return this.pendingScan;
  }

  async #scan() {
    const tNow = this.now();
    try {
      const [tickers, holds] = await Promise.all([this.fetchTickers(), this.getHeldLongs().catch(() => null)]);
      const heldSymbols = new Set((holds ?? []).map(position => position.symbol));
      if (!Array.isArray(tickers) || !tickers.length) throw Error('BINGX_TICKERS_UNAVAILABLE');
      const onchain = (this.getOnchainEvents() || []).filter(e => tNow - (Number(e?.timestamp) || 0) <= 24 * 3600_000);
      const onchainSyms = new Set(onchain.map(e => `${String(e?.symbol || '').toUpperCase().replace(/USDT$/, '')}USDT`));

      const rows = tickers.map(r => {
        const sym = String(r.symbol || '').toUpperCase().replace(/[-_]/g, '');
        const price = Number(r.lastPrice ?? r.close ?? 0);
        const vol = Number(r.quoteVolume ?? (Number(r.volume || 0) * price));
        const chg = Number(r.priceChangePercent ?? r.changePct ?? 0);
        const vs = r.venueSymbol || (sym.endsWith('USDT') ? `${sym.slice(0, -4)}-USDT` : sym);
        return { sym, vs, price, vol, chg };
      });
      const btcRow = rows.find(x => x.sym === 'BTCUSDT' && x.vol > 0);
      const btcQuoteVolume24h = btcRow ? btcRow.vol : 2_000_000_000;

      // Pre-filter to eligible small/mid-cap movers + any symbol with recent on-chain activity
      const uniqueRows = [...new Map(rows.map(row => [row.sym, row])).values()];
      const market = uniqueRows.filter(x => !isExcludedSymbol(x.sym) && x.price > 0 && x.vol >= 500_000 && x.vol <= 350_000_000);
      const eligible = [...market]
        .sort((a, b) => {
          const ao = onchainSyms.has(a.sym) ? 1 : 0;
          const bo = onchainSyms.has(b.sym) ? 1 : 0;
          if (ao !== bo) return bo - ao;
          return Math.abs(b.chg) - Math.abs(a.chg);
        })
        .slice(0, this.maxInspect);

      const candidateSymbols = new Set(eligible.map(item => item.sym));
      const strategyLongs = new Set(this.getStrategyLongs());
      const activeHighSyms = new Set(Object.keys(this.state.activeHighAlerts || {}));
      const heldRows = uniqueRows.filter(item => heldSymbols.has(item.sym) || strategyLongs.has(item.sym));
      const trackedHighRows = market.filter(item => activeHighSyms.has(item.sym));
      const strategyTops = [];
      const entryCandidates = [];
      const inspect = new Map([...heldRows, ...trackedHighRows, ...eligible].map(item => [item.sym, item]));
      const heldWarnings = [];
      const scored = [];
      const scoredBySym = new Map();
      const newAlerts = [];
      for (const item of inspect.values()) {
        let metrics = { oiUSD: 0, fundingRate: 0, whaleCvd: null };
        try {
          metrics = await this.fetchSymbolMetrics(item.vs, item.price, {
            quoteVolume24h: item.vol,
            btcQuoteVolume24h,
          });
        } catch {}
        const prevOi = Number(this.state.prevOi[item.sym]?.oiUSD) || null;
        const cand = scoreCrimeCandidate({
          symbol: item.sym,
          lastPrice: item.price,
          change24hPct: item.chg,
          quoteVolume24hUSD: item.vol,
          oiUSD: Number(metrics?.oiUSD) || 0,
          prevOiUSD: prevOi,
          fundingRate: Number(metrics?.fundingRate) || 0,
          whaleCvd: metrics?.whaleCvd || null,
          onchainEvents: onchain,
          monitorHolding: strategyLongs.has(item.sym) || heldSymbols.has(item.sym),
          nowMs: tNow,
        });
        if (Number(metrics?.oiUSD) > 0) {
          this.state.prevOi[item.sym] = { oiUSD: Number(metrics.oiUSD), at: tNow };
        }
        if (!cand) continue;
        scoredBySym.set(cand.symbol, cand);
        const warning = crimeMarketWarning(cand);
        if (strategyLongs.has(item.sym) && warning === 'TOP') strategyTops.push(cand);
        if (candidateSymbols.has(item.sym) && !warning && cand.score >= this.alertMinScore &&
            metrics?.oiUSD > 0 && metrics.marketDataComplete === true) entryCandidates.push(cand);
        if (heldSymbols.has(item.sym) && crimeMarketWarning(cand)) heldWarnings.push(cand);
        if ((candidateSymbols.has(item.sym) || activeHighSyms.has(item.sym)) && cand.score >= 45) scored.push(cand);
      }

      scored.sort((a, b) => b.score - a.score);
      this.state.candidates = scored.slice(0, 20);
      this.state.heldWarnings = heldWarnings;
      this.state.heldScanAt = holds ? tNow : null;
      this.state.lastScanAt = tNow;
      this.state.lastError = null;

      const catalystBlocks = [];
      let allowedEntryCandidates = entryCandidates;
      let allowedStrategyTops = strategyTops;
      if (this.checkCatalyst && (entryCandidates.length > 0 || strategyTops.length > 0)) {
        const lookupCat = async (sym) => {
          const cached = this._catalystCache.get(sym);
          if (cached && this.catalystCacheMs > 0 && tNow - cached.at < this.catalystCacheMs) return cached.cat;
          let cat = null;
          try { cat = await this.checkCatalyst(sym); } catch {}
          if (cat) this._catalystCache.set(sym, { at: tNow, cat });
          return cat;
        };
        const toCheck = [...new Set([...entryCandidates.map(c => c.symbol), ...strategyTops.map(c => c.symbol)])];
        const catMap = new Map(await Promise.all(toCheck.map(async sym => [sym, await lookupCat(sym)])));
        allowedEntryCandidates = [];
        for (const cand of entryCandidates) {
          const cat = catMap.get(cand.symbol) || null;
          if (cat) cand.catalyst = cat;
          if (cat && cat.allowLong === false) {
            catalystBlocks.push({ symbol: cand.symbol, direction: 'LONG', reason: cat.blockReason || 'CATALYST_BLOCK', catalyst: cat });
            this.log(`CATALYST_BLOCK ${cand.symbol} LONG ${cat.blockReason || cat.kind}: ${cat.summaryKo || ''}`);
            if (this.sendTelegram) {
              const cdKey = `${cand.symbol}:CAT_BLOCK:${cat.kind}`;
              const lastSent = Number(this.state.cooldowns[cdKey]) || 0;
              if (!(this.cooldownMs > 0 && tNow - lastSent < this.cooldownMs)) {
                this.state.cooldowns[cdKey] = tNow;
                try { await this.sendText(formatCrimeCatalystBlockAlert(cand, cat)); } catch (e) { this.log(`SEND_FAILED ${e?.message || e}`); }
              }
            }
          } else {
            allowedEntryCandidates.push(cand);
          }
        }
        allowedStrategyTops = [];
        for (const cand of strategyTops) {
          const cat = catMap.get(cand.symbol) || null;
          if (cat) cand.catalyst = cat;
          if (cat && cat.allowShort === false) {
            catalystBlocks.push({ symbol: cand.symbol, direction: 'SHORT', reason: cat.shortBlockReason || 'CATALYST_BULLISH_NO_SHORT', catalyst: cat });
            this.log(`CATALYST_BLOCK ${cand.symbol} SHORT ${cat.shortBlockReason || cat.kind}: ${cat.summaryKo || ''}`);
          } else {
            allowedStrategyTops.push(cand);
          }
        }
      }

      const qualified = scored.filter(c => c.score >= this.alertMinScore || c.topWarning);
      const detectionKey = c => c.symbol + (c.topWarning ? ':TOP' : ':CAND');
      const latest = new Map(this.state.detections.map(c => [detectionKey(c), c]));
      for (const c of qualified) latest.set(detectionKey(c), {...c, detectedAt: tNow});
      this.state.detections = [...latest.values()].sort((a,b) => b.detectedAt-a.detectedAt || b.score-a.score).slice(0,100);

      this.onTradingScan({at:tNow, tops:allowedStrategyTops, entries:allowedEntryCandidates.sort((a,b)=>b.score-a.score)});

      // Detect downgrades from 크라임 후보 (>= alertMinScore) -> 관찰 후보 (WATCH, 55..alertMinScore-1)
      const downgrades = [];
      for (const [sym, prev] of Object.entries(this.state.activeHighAlerts || {})) {
        const cur = scoredBySym.get(sym);
        if (!cur || tNow - (Number(prev?.at) || 0) > 24 * 3600_000) {
          delete this.state.activeHighAlerts[sym];
          continue;
        }
        if (cur.topWarning) {
          delete this.state.activeHighAlerts[sym];
          continue;
        }
        if (cur.score < this.alertMinScore) {
          delete this.state.activeHighAlerts[sym];
          if (cur.stage === 'WATCH' || (cur.stage !== 'OVERHEATED' && cur.score >= 55 && cur.score < this.alertMinScore)) {
            downgrades.push({ cand: cur, prev });
          }
        }
      }
      for (const c of qualified) {
        if (!c.topWarning && c.score >= this.alertMinScore) {
          this.state.activeHighAlerts[c.symbol] = { score: c.score, at: tNow, lastPrice: c.lastPrice };
        }
      }

      const heldMap = new Map((holds ?? []).map(position => [position.symbol, position]));
      if (holds !== null) {
        for (const key of Object.keys(this.state.autoExitedPositions || {})) {
          const sym = key.replace(/:LONG$/, '');
          if (!heldSymbols.has(sym)) delete this.state.autoExitedPositions[key];
        }
        for (const sym of Object.keys(this.state.autoEnteredActive || {})) {
          if (!heldSymbols.has(sym)) delete this.state.autoEnteredActive[sym];
        }
      }

      const autoExits = [];
      if (this.autoExitEnabled && this.onHeldTopWarning && holds !== null) {
        for (const cand of heldWarnings) {
          if (crimeMarketWarning(cand) !== 'TOP') continue;
          const held = heldMap.get(cand.symbol);
          if (!held || (held.openedAt && held.openedAt > tNow)) continue;
          const key = `${cand.symbol}:LONG`;
          const prev = this.state.autoExitedPositions[key];
          if (prev) {
            if (held.openedAt && prev.openedAt === held.openedAt) continue;
            if (!held.openedAt && tNow - (Number(prev.at) || 0) < this.autoExitCooldownMs) continue;
          }
          let res;
          try {
            res = await this.onHeldTopWarning(cand, held);
          } catch (e) {
            res = { ok: false, error: e?.code || e?.message || 'AUTO_EXIT_FAILED' };
          }
          if (res?.ok || res?.halfClosed || res?.fullClosed) {
            this.state.autoExitedPositions[key] = {
              at: tNow,
              openedAt: held.openedAt ?? null,
              score: cand.score,
              summary: res?.summary || '',
            };
          }
          autoExits.push({ symbol: cand.symbol, inProfit: Boolean(held.inProfit), ...res });
          this.log(`AUTO_EXIT ${cand.symbol} half=${Boolean(res?.halfClosed)} full=${Boolean(res?.fullClosed)} stop=${Boolean(res?.stopResult?.ok)} err=${res?.error || res?.closeResult?.error || ''}`);
          if (this.sendTelegram) {
            try {
              await this.sendText(formatCrimeAutoExitAlert(cand, held, res));
            } catch (e) {
              this.log(`SEND_FAILED ${e?.message || e}`);
            }
          }
        }
      }

      const autoEntries = [];
      if (this.autoEntryEnabled && this.onCrimeEntry && holds !== null) {
        let enteredThisScan = 0;
        for (const cand of allowedEntryCandidates) {
          if (enteredThisScan >= 2) break;
          if (Object.keys(this.state.autoEnteredActive || {}).length >= this.maxAutoEntryOpen) break;
          if (heldSymbols.has(cand.symbol) || this.state.autoEnteredActive[cand.symbol]) continue;
          const lastEntered = Number(this.state.autoEntryCooldowns?.[cand.symbol]) || 0;
          if (this.autoEntryCooldownMs > 0 && tNow - lastEntered < this.autoEntryCooldownMs) continue;
          const plan = computeCrimeEntryPlan(cand, this.autoEntryConfig);
          let res;
          try {
            res = await this.onCrimeEntry(cand, plan);
          } catch (e) {
            res = { ok: false, error: e?.code || e?.message || 'AUTO_ENTRY_FAILED', message: e?.message };
          }
          if (res?.ok) {
            enteredThisScan++;
            heldSymbols.add(cand.symbol);
            this.state.autoEnteredActive[cand.symbol] = {
              at: tNow,
              score: cand.score,
              marginUSD: plan.marginUSD,
              leverage: plan.leverage,
              orderId: res?.orderId || null,
            };
            this.state.autoEntryCooldowns[cand.symbol] = tNow;
          } else {
            // Short 1h retry backoff on failure (e.g. insufficient margin / copy lane conflict) to avoid scan spam
            this.state.autoEntryCooldowns[cand.symbol] = tNow - Math.max(0, this.autoEntryCooldownMs - 3600_000);
          }
          autoEntries.push({ symbol: cand.symbol, plan, ...res });
          this.log(`AUTO_ENTRY ${cand.symbol} ok=${Boolean(res?.ok)} margin=$${plan.marginUSD} lev=${plan.leverage}x err=${res?.error || ''}`);
          if (this.sendTelegram) {
            try {
              await this.sendText(formatCrimeAutoEntryAlert(cand, plan, res));
            } catch (e) {
              this.log(`SEND_FAILED ${e?.message || e}`);
            }
          }
        }
      }

      if (this.sendTelegram) {
        for (const c of qualified) {
          const cdKey = `${c.symbol}:${c.topWarning ? 'TOP' : 'CAND'}`;
          const lastSent = Number(this.state.cooldowns[cdKey]) || 0;
          if (this.cooldownMs > 0 && tNow - lastSent < this.cooldownMs) continue;
          this.state.cooldowns[cdKey] = tNow;
          newAlerts.push(c);
          try {
            await this.sendText(formatCrimeRadarAlert(c));
            this.log(`ALERT ${c.symbol} score=${c.score}`);
          } catch (e) {
            this.log(`SEND_FAILED ${e?.message || e}`);
          }
        }
        for (const { cand, prev } of downgrades) {
          const cdKey = `${cand.symbol}:DOWNGRADE`;
          const lastSent = Number(this.state.cooldowns[cdKey]) || 0;
          if (this.cooldownMs > 0 && tNow - lastSent < this.cooldownMs) continue;
          this.state.cooldowns[cdKey] = tNow;
          newAlerts.push({ ...cand, downgradedFrom: prev.score, alertType: 'DOWNGRADE_TO_WATCH' });
          try {
            await this.sendText(formatCrimeDowngradeAlert(cand, prev, this.alertMinScore));
            this.log(`DOWNGRADE ${cand.symbol} ${prev.score}->${cand.score}`);
          } catch (e) {
            this.log(`SEND_FAILED ${e?.message || e}`);
          }
        }
      }

      this.#save();
      return { ok: true, inspected: eligible.length, candidates: this.state.candidates, alerts: newAlerts, autoExits, autoEntries, catalystBlocks };
    } catch (e) {
      this.onTradingScan({at:tNow, tops:[], entries:[]});
      this.state.lastError = e?.message || 'SCAN_FAILED';
      this.#save();
      return { ok: false, error: this.state.lastError, candidates: this.state.candidates, alerts: [], autoExits: [], autoEntries: [] };
    }
  }

  async holdingStatus() {
    const positions = await this.getHeldLongs().catch(() => null);
    const holdings = new Map((positions ?? []).map(position => [position.symbol, position]));
    return {
      verified: positions !== null,
      scannedAt: this.state.heldScanAt,
      warnings: this.state.heldWarnings.filter(row => holdings.has(row.symbol) &&
        !(holdings.get(row.symbol).openedAt > this.state.heldScanAt)).map(row => ({
        ...row, inProfit: holdings.get(row.symbol).inProfit,
      })),
    };
  }

  status() {
    return {
      enabled: this.enabled,
      sendTelegram: this.sendTelegram,
      alertMinScore: this.alertMinScore,
      autoExitEnabled: this.autoExitEnabled,
      autoExitedCount: Object.keys(this.state.autoExitedPositions || {}).length,
      autoEntryEnabled: this.autoEntryEnabled,
      autoEnteredActiveCount: Object.keys(this.state.autoEnteredActive || {}).length,
      maxAutoEntryOpen: this.maxAutoEntryOpen,
      lastScanAt: this.state.lastScanAt || null,
      lastError: this.state.lastError || null,
      candidates: this.state.candidates,
      detections: this.state.detections,
    };
  }
}

/** Look up an active Crime Radar candidate from CrimePumpRadar.status() (requires valid lastScanAt within maxAgeMs). */
export function lookupCrimeRadarCandidate(status, symbol, {now = Date.now(), maxAgeMs = 30 * 60_000} = {}) {
  if (!status || !Array.isArray(status.candidates) || !status.candidates.length) return null;
  const scanAt = Number(status.lastScanAt);
  if (!Number.isFinite(scanAt) || scanAt <= 0) return null;
  if (Number(now) - scanAt > maxAgeMs) return null;
  const key = String(symbol || '').toUpperCase().replace(/-/g, '');
  if (!key) return null;
  return status.candidates.find(c => String(c?.symbol || '').toUpperCase().replace(/-/g, '') === key) || null;
}

