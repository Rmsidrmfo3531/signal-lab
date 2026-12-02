// 추정 청산맵 '분포' view for the "호가·CVD·청산맵" (#orderflow) screen (user 2026-12-02 09:59 KST "이런 느낌으로 다시
//수정해줘", reference: KPI cards · price-bucket bar chart · two TOP 5 tables). Data: /api/liq-heatmap `distribution`
// (liq_heatmap.mjs buildLiquidationDistribution = orderflow.mjs estimateLiquidationMap at 25 bands per side).
// x = price (low → high), y = estimated liquidation USD; coral = long liquidations below the mark, blue = short
// liquidations above it. Inline SVG drawn at the box's real width, no library. Display only: nothing here orders.

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };

export const LIQ_VIEWS = Object.freeze([['dist', '분포'], ['heatmap', '히트맵']]);

/** Price label: whole numbers from 1,000 up (as in the reference), more digits for cheap coins. */
export function lqdFmtPx(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1000) return Math.round(n).toLocaleString('en-US');
  if (n >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 3 });
  if (n >= 0.01) return n.toFixed(5);
  return n.toPrecision(4);
}
/** "$1.68B" / "$861.08M" / "$12.3K" / "$0". */
export function lqdFmtUsd(v) {
  const a = Math.abs(num(v));
  if (a >= 1e9) return `$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `$${(a / 1e3).toFixed(1)}K`;
  return `$${a.toFixed(0)}`;
}
/** Axis tick: "$180.00M" on a desktop, "$180M" on a phone. */
export function lqdFmtAxisUsd(v, { short = false } = {}) {
  const a = Math.abs(num(v));
  if (a === 0) return '$0';
  const f = (x, d) => (short ? String(Number(x.toFixed(d > 0 ? 1 : 0))) : x.toFixed(d));
  if (a >= 1e9) return `$${f(a / 1e9, 2)}B`;
  if (a >= 1e6) return `$${f(a / 1e6, 2)}M`;
  if (a >= 1e3) return `$${f(a / 1e3, short ? 0 : 1)}K`;
  return `$${a.toFixed(0)}`;
}
/** "(-4.5%)" style distance, one decimal. */
export function lqdFmtDist(p) {
  const n = num(p, NaN);
  if (!Number.isFinite(n)) return '';
  const r = Math.round(n * 10) / 10;
  return `${r > 0 ? '+' : r < 0 ? '-' : ''}${Math.abs(r).toFixed(1)}%`;
}

/** 1 / 2 / 2.5 / 5 × 10^k step so that about `count` ticks cover max; returns [0, step, …, top]. */
export function lqdNiceTicks(max, count = 5) {
  const m = num(max);
  if (!(m > 0)) return [0, 1];
  const raw = m / Math.max(1, count);
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(k => k * p).find(s => s >= raw) || 10 * p;
  const ticks = [];
  for (let v = 0; v < m + step * 0.999; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  if (ticks.at(-1) < m) ticks.push(ticks.at(-1) + step);
  return ticks;
}

/** SVG box: left USD axis, bottom price axis, room on top for the legend, the mark label and the two callouts. */
export function liqDistLayout(width = 720) {
  const W = Math.max(280, Math.min(1600, Math.round(num(width, 720))));
  const mobile = W < 520;
  const H = mobile ? 250 : 300;
  const PL = mobile ? 42 : 66, PR = mobile ? 6 : 12, PT = mobile ? 50 : 54, PB = 22;
  return { W, H, PL, PR, PT, PB, PW: W - PL - PR, PH: H - PT - PB, mobile };
}

const ok = dist => Boolean(dist?.bins?.length && num(dist.markPrice) > 0);
const binUsd = b => num(b?.longUsd) + num(b?.shortUsd);

/** Bars, mark x and scale of one payload in one layout (pure; used by the SVG and the tests). */
export function liqDistGeometry(dist, layout) {
  const bins = ok(dist) ? dist.bins : [];
  const n = Math.max(1, bins.length);
  const bw = layout.PW / n;
  const gap = bw > 8 ? 2 : bw > 4 ? 1 : 0.5;
  const maxUsd = Math.max(0, ...bins.map(binUsd));
  const ticks = lqdNiceTicks(maxUsd, layout.mobile ? 4 : 5);
  const yTop = ticks.at(-1) || 1;
  const yOf = usd => layout.PT + layout.PH - (num(usd) / yTop) * layout.PH;
  const nBelow = bins.filter(b => b.side === 'LONG_LIQ').length;
  const bars = bins.map((b, i) => {
    const usd = binUsd(b);
    const h = usd > 0 ? Math.max(1, (usd / yTop) * layout.PH) : 0;
    return { i, x: layout.PL + i * bw + gap / 2, w: Math.max(0.5, bw - gap), y: layout.PT + layout.PH - h, h, usd, side: b.side, bin: b };
  });
  const lo = num(bins[0]?.priceLow), hi = num(bins.at(-1)?.priceHigh);
  const xOfPrice = p => layout.PL + ((p - lo) / ((hi - lo) || 1)) * layout.PW;
  return { n, bw, gap, ticks, yTop, yOf, bars, markX: layout.PL + nBelow * bw, lo, hi, xOfPrice, maxUsd };
}

/** Index of the largest bar of one side, -1 when that side is empty. */
export function liqDistMaxIndex(dist, side) {
  let best = -1, bestUsd = 0;
  (ok(dist) ? dist.bins : []).forEach((b, i) => {
    const u = side === 'LONG_LIQ' ? num(b.longUsd) : num(b.shortUsd);
    if (b.side === side && u > bestUsd) { bestUsd = u; best = i; }
  });
  return best;
}

/** Bar chart (string). Every bar sits in a <g data-lqd-i> with a full-height hit area for the hover / tap tooltip. */
export function liqDistSvg(dist, { width = 720 } = {}) {
  const L = liqDistLayout(width);
  if (!ok(dist)) return '';
  const g = liqDistGeometry(dist, L);
  const { W, H, PL, PT, PW, PH, mobile } = L;
  const fs = mobile ? 9.5 : 10.5;
  const parts = [];
  // grid + USD axis
  for (const v of g.ticks) {
    const y = Math.round(g.yOf(v)) + 0.5;
    parts.push(`<line class="lqd-grid" x1="${PL}" x2="${PL + PW}" y1="${y}" y2="${y}"/>`);
    parts.push(`<text class="lqd-axis" x="${PL - 6}" y="${y + 3.5}" text-anchor="end" font-size="${fs}">${esc(lqdFmtAxisUsd(v, { short: mobile }))}</text>`);
  }
  // price axis: evenly spaced prices, ends kept inside
  const nTicks = mobile ? 4 : 7;
  for (let k = 0; k <= nTicks; k++) {
    const p = g.lo + ((g.hi - g.lo) * k) / nTicks;
    const x = g.xOfPrice(p);
    const anchor = k === 0 ? 'start' : k === nTicks ? 'end' : 'middle';
    parts.push(`<line class="lqd-tick" x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${PT + PH}" y2="${PT + PH + 4}"/>`);
    parts.push(`<text class="lqd-axis" x="${x.toFixed(1)}" y="${H - 5}" text-anchor="${anchor}" font-size="${fs}">${esc(lqdFmtPx(p))}</text>`);
  }
  const maxL = liqDistMaxIndex(dist, 'LONG_LIQ'), maxS = liqDistMaxIndex(dist, 'SHORT_LIQ');
  // bars
  for (const b of g.bars) {
    const cls = b.side === 'LONG_LIQ' ? 'long' : 'short';
    const isMax = b.i === maxL || b.i === maxS;
    const label = `${lqdFmtPx(b.bin.price)} 부근 (${lqdFmtDist(b.bin.distPct)}) ${b.side === 'LONG_LIQ' ? '롱' : '숏'} 청산 예상 ${lqdFmtUsd(b.usd)}`;
    parts.push(`<g class="lqd-bin ${cls}${isMax ? ' max' : ''}" data-lqd-i="${b.i}" role="listitem" aria-label="${esc(label)}">`
      + `<rect class="lqd-hit" x="${(PL + b.i * g.bw).toFixed(2)}" y="${PT}" width="${g.bw.toFixed(2)}" height="${PH}"/>`
      + (b.h > 0 ? `<rect class="lqd-bar" x="${b.x.toFixed(2)}" y="${b.y.toFixed(2)}" width="${b.w.toFixed(2)}" height="${b.h.toFixed(2)}" rx="${b.w > 6 ? 1.5 : 0}"/>` : '')
      + '</g>');
  }
  parts.push(`<line class="lqd-base" x1="${PL}" x2="${PL + PW}" y1="${PT + PH + 0.5}" y2="${PT + PH + 0.5}"/>`);
  // current price line + label
  const mx = Math.round(g.markX) + 0.5;
  parts.push(`<line class="lqd-mark" x1="${mx}" x2="${mx}" y1="${PT - 14}" y2="${PT + PH}"/>`);
  parts.push(`<text class="lqd-mark-label" x="${mx}" y="${PT - 18}" text-anchor="middle" font-size="${fs}">현재가</text>`);
  // largest bar of each side: outline + callout "price · amount"
  for (const i of [maxL, maxS]) {
    if (i < 0) continue;
    const b = g.bars[i];
    const cls = b.side === 'LONG_LIQ' ? 'long' : 'short';
    parts.push(`<rect class="lqd-max-outline" x="${(b.x - 0.5).toFixed(2)}" y="${(b.y - 0.5).toFixed(2)}" width="${(b.w + 1).toFixed(2)}" height="${(b.h + 1).toFixed(2)}" rx="1.5"/>`);
    const text = `${lqdFmtPx(b.bin.price)} · ${lqdFmtUsd(b.usd)}`;
    const cfs = mobile ? 9.5 : 11;
    const tw = text.length * cfs * 0.6 + 12;
    const cx = b.x + b.w / 2;
    const bx = Math.max(PL, Math.min(PL + PW - tw, cx - tw / 2));
    const by = Math.max(24, b.y - 24);
    parts.push(`<g class="lqd-callout ${cls}">`
      + `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${tw.toFixed(1)}" height="17" rx="4"/>`
      + `<path d="M${(cx - 4).toFixed(1)} ${(by + 17).toFixed(1)} L${cx.toFixed(1)} ${(by + 22).toFixed(1)} L${(cx + 4).toFixed(1)} ${(by + 17).toFixed(1)} Z"/>`
      + `<text x="${(bx + tw / 2).toFixed(1)}" y="${(by + 12.5).toFixed(1)}" text-anchor="middle" font-size="${cfs}">${esc(text)}</text>`
      + '</g>');
  }
  // legend (top centre)
  const lx = PL + PW / 2;
  parts.push(`<g class="lqd-legend" font-size="${fs + 0.5}">`
    + `<rect class="long" x="${lx - (mobile ? 112 : 124)}" y="6" width="10" height="10" rx="2"/><text x="${lx - (mobile ? 98 : 110)}" y="15">롱 청산 예상</text>`
    + `<rect class="short" x="${lx + 8}" y="6" width="10" height="10" rx="2"/><text x="${lx + 22}" y="15">숏 청산 예상</text>`
    + '</g>');
  const aria = `${dist.interval || ''} 추정 청산 분포: 현재가 ${lqdFmtPx(dist.markPrice)} 아래 롱 청산 ${lqdFmtUsd(dist.totals?.longUsd)}, 위 숏 청산 ${lqdFmtUsd(dist.totals?.shortUsd)}, ${g.bars.length}칸`;
  return `<svg class="lqd-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(aria)}" data-lqd-svg data-w="${W}">${parts.join('')}</svg>`;
}

/** Tooltip of one bar: "price 부근 (±%)", long / short estimate, band and dominant leverage. */
export function liqDistTooltipHTML(bin) {
  if (!bin) return '';
  return `<b>${esc(lqdFmtPx(bin.price))} 부근 (${esc(lqdFmtDist(bin.distPct))})</b>
    <span><i class="lqd-sw long"></i>롱 청산 예상 <b>${esc(lqdFmtUsd(bin.longUsd))}</b></span>
    <span><i class="lqd-sw short"></i>숏 청산 예상 <b>${esc(lqdFmtUsd(bin.shortUsd))}</b></span>
    <small>${esc(lqdFmtPx(bin.priceLow))} ~ ${esc(lqdFmtPx(bin.priceHigh))}${bin.lev ? ` · 주 배율 ${esc(bin.lev)}x` : ''}</small>`;
}

const maxLine = m => (m && num(m.usd) > 0
  ? `최대 집중 <em>${esc(lqdFmtPx(m.price))}</em> (${esc(lqdFmtDist(m.distPct))}) · ${esc(lqdFmtUsd(m.usd))}`
  : '최대 집중 —');
const LONG_TITLE = { ACCOUNT: '롱 계좌 비중 가정', TOP_TRADER: '롱 포지션 비중 가정', DEFAULT: '롱 비중 가정' };

/** Four KPI cards: current price + OI, long total below, short total above, the long share the estimate used. */
export function liqDistKpiHTML(dist, symbol = '') {
  const coin = String(symbol || '').toUpperCase().replace(/USDT$/, '') || '선택 종목';
  const d = dist || {};
  const oiTxt = num(d.oiUsd) > 0 ? `미결제약정 ${lqdFmtUsd(d.oiUsd)}` : '미결제약정 자료 없음 · 거래량으로 대체 추정';
  const share = num(d.longSharePct, NaN);
  const shareSub = `${d.lsrSourceKo || '—'}${d.lsrClamped ? ' (비율 0.33~3으로 제한)' : ''}`;
  return `<div class="lqd-kpis">
    <div class="lqd-kpi"><span>${esc(coin)} 현재가</span><b>${esc(lqdFmtPx(d.markPrice))}</b><small>${esc(oiTxt)}</small></div>
    <div class="lqd-kpi long"><span>롱 청산 예상(아래)</span><b>${esc(lqdFmtUsd(d.totals?.longUsd))}</b><small>${maxLine(d.maxLong)}</small></div>
    <div class="lqd-kpi short"><span>숏 청산 예상(위)</span><b>${esc(lqdFmtUsd(d.totals?.shortUsd))}</b><small>${maxLine(d.maxShort)}</small></div>
    <div class="lqd-kpi"><span>${esc(LONG_TITLE[d.lsrSource] || LONG_TITLE.DEFAULT)}</span><b>${Number.isFinite(share) ? `${esc(Math.round(share))}%` : '—'}</b><small>${esc(shareSub)}</small></div>
  </div>`;
}

/** The two TOP 5 tables (largest bands below / above the mark). */
export function liqDistTopHTML(dist) {
  const table = (rows, side) => {
    const isLong = side === 'LONG_LIQ';
    const title = isLong ? '롱 청산 물량 많은 가격대 TOP 5 (현재가 아래)' : '숏 청산 물량 많은 가격대 TOP 5 (현재가 위)';
    const body = rows.length
      ? rows.map((r, k) => `<tr${k === 0 ? ' class="first"' : ''}><td class="rk">${k + 1}</td><td class="px">${esc(lqdFmtPx(r.price))} 부근 <span>(${esc(lqdFmtDist(r.distPct))})</span></td><td class="amt">${esc(lqdFmtUsd(r.usd))}</td></tr>`).join('')
      : '<tr><td colspan="3" class="none">추정 물량 없음</td></tr>';
    return `<section class="lqd-top ${isLong ? 'long' : 'short'}" aria-label="${esc(title)}">
      <h5><span aria-hidden="true">${isLong ? '▼' : '▲'}</span> ${esc(title)}</h5>
      <table><thead class="sr-only"><tr><th>순위</th><th>가격 부근 (현재가 대비)</th><th>추정 청산 금액</th></tr></thead><tbody>${body}</tbody></table>
    </section>`;
  };
  return `<div class="lqd-tops">${table(dist?.topLong || [], 'LONG_LIQ')}${table(dist?.topShort || [], 'SHORT_LIQ')}</div>`;
}

/** Whole '분포' view: KPI row, chart box (SVG + tooltip) and the TOP 5 tables, or a status line. */
export function liqDistViewHTML(dist, { symbol = '', width = 720, loading = false, error = '' } = {}) {
  if (!ok(dist)) {
    const msg = error ? `추정 청산맵 조회 실패: ${error}` : loading || !dist ? '추정 청산맵을 불러오는 중입니다…' : '추정 청산맵을 계산할 데이터가 부족합니다.';
    return `<div class="empty-small lqd-empty" style="padding:28px">${esc(msg)}</div>`;
  }
  const empty = dist.empty ? '<p class="lqd-empty-note">현재가 주변에 추정 청산 물량이 없습니다 (모든 칸 $0).</p>' : '';
  return `${liqDistKpiHTML(dist, symbol)}
    <div class="lqd-plot" data-of-lqd-plot>
      <div class="lqd-box" data-of-lqd-box role="list">${liqDistSvg(dist, { width })}</div>
      <div class="lqd-tip" data-of-lqd-tip hidden></div>
    </div>${empty}
    ${liqDistTopHTML(dist)}`;
}

const LIQ_ALERT_OFF_KO = { OFF: 'LIQ_ALERTS=off', NO_CVD_TELEGRAM: 'CVD 텔레그램 미설정', NOT_READY: '준비 중' };
const kstHm = at => {
  try { return new Date(num(at)).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' }); } catch { return ''; }
};
/**
 * One line under the 추정 청산맵 card: 청산 근접 알림 (server liq_alerts.mjs, /api/liq-heatmap `liqAlerts`) on/off, target
 * count, band and the latest alert. Empty when the server sent no status.
 */
export function liqAlertLineHTML(st) {
  if (!st || typeof st !== 'object') return '';
  if (!st.enabled) {
    return `<p class="lqd-alert-line off">청산 근접 알림 꺼짐 · ${esc(LIQ_ALERT_OFF_KO[st.reason] || st.reason || '설정 없음')}</p>`;
  }
  const last = Array.isArray(st.recent) ? st.recent[0] : null;
  const lastTxt = last
    ? `최근 알림 ${esc(String(last.symbol || '').replace(/USDT$/, ''))} ${last.side === 'LONG_LIQ' ? '롱' : '숏'} ${esc(lqdFmtPx(last.price))} 부근 (${esc(kstHm(last.at))})`
    : '최근 알림 없음';
  const n = num(st.symbolCount, 0);
  return `<p class="lqd-alert-line on"><span aria-hidden="true">🔔</span> 청산 근접 알림 켜짐 · 대상 ${esc(n)}종목 · TOP ${esc(st.topN || 3)} 구간 ±${esc(st.proximityPct ?? 1)}% · ${lastTxt}</p>`;
}
