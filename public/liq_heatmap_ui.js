// 추정 청산 히트맵 (Coinglass-style) for the "호가·CVD·청산맵" (#orderflow) screen (user 2026-12-02 09:19 KST, items 1+2).
// x = closed bars (time), y = price, colour brightness = estimated liquidation USD in that price band at that bar
// (server: liq_heatmap.mjs, GET /api/liq-heatmap). Orange = short liquidations (above price), teal = long liquidations
// (below price). Dots = real forced liquidations per bar (Gate.io contract_stats totals; price = bar low/high, approximate).
// Canvas only, no library. Display only: nothing here places or changes an order.
// Pure helpers are exported for unit tests; drawing needs a canvas 2D context.

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };

export { LIQ_HM_INTERVALS } from './liq_heatmap_ranges.js';
export const LIQ_HM_NOTE = '추정치이며 거래소 실제 포지션 자료가 아닙니다';

export function lhmFmtPx(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 1 });
  if (n >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
  if (n >= 0.01) return n.toFixed(5);
  return n.toPrecision(4);
}
export function lhmFmtUsd(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  if (a >= 1e9) return `$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `$${(a / 1e3).toFixed(1)}K`;
  return `$${a.toFixed(0)}`;
}
function kstParts(ts) {
  try {
    return Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(ts)).map(x => [x.type, x.value]));
  } catch { return null; }
}
/** "12.01 14:00" (KST). */
export function lhmFmtTime(ts, dateOnly = false) {
  const p = num(ts) > 0 ? kstParts(ts) : null;
  return p ? `${p.month}.${p.day}${dateOnly ? '' : ` ${p.hour}:${p.minute}`}` : '—';
}

/** Canvas box: right axis for prices, bottom row for times; shorter on a phone. */
export function liqHeatmapLayout(width = 720) {
  const W = Math.max(280, Math.min(1600, Math.round(num(width, 720))));
  const mobile = W < 520;
  const H = mobile ? 280 : 360;
  const PL = 4, PR = mobile ? 60 : 74, PT = 8, PB = 20;
  return { W, H, PL, PR, PT, PB, PW: W - PL - PR, PH: H - PT - PB, mobile };
}

/** Pixel mapping of one heatmap payload in one layout. */
export function liqHeatmapGeometry(hm, layout) {
  const n = Math.max(1, hm?.columns?.length || 0);
  const colW = layout.PW / n;
  const lo = num(hm?.minPrice), hi = num(hm?.maxPrice);
  const span = hi - lo || 1;
  const bins = Math.max(1, num(hm?.priceBins, 1));
  const colIndexByT = new Map((hm?.columns || []).map((c, i) => [c.t, i]));
  return {
    n, colW, bins, lo, hi,
    xOfCol: i => layout.PL + i * colW,
    xCenter: i => layout.PL + (i + 0.5) * colW,
    yOfPrice: p => layout.PT + layout.PH - ((p - lo) / span) * layout.PH,
    priceOfY: y => lo + ((layout.PT + layout.PH - y) / layout.PH) * span,
    colOfX: x => Math.floor((x - layout.PL) / colW),
    binOfPrice: p => Math.floor(((p - lo) / span) * bins),
    colIndexOfT: t => (colIndexByT.has(t) ? colIndexByT.get(t) : -1),
  };
}

const STOPS = {
  SHORT_LIQ: [[59, 26, 10], [249, 115, 22], [253, 224, 71]], // dark ember → orange → yellow
  LONG_LIQ: [[8, 47, 52], [20, 184, 166], [165, 243, 252]], // deep teal → teal → light cyan
};
/** Colour of one cell: ratio 0..1 of the payload's largest cell, square-root scaled so mid values stay visible. */
export function liqHeatColor(side, ratio) {
  const v = Math.sqrt(Math.max(0, Math.min(1, num(ratio))));
  const [a, b, c] = STOPS[side] || STOPS.LONG_LIQ;
  const mix = (x, y, t) => Math.round(x + (y - x) * t);
  const rgb = v < 0.6 ? a.map((x, i) => mix(x, b[i], v / 0.6)) : b.map((x, i) => mix(x, c[i], (v - 0.6) / 0.4));
  const alpha = Math.round((0.18 + 0.82 * v) * 100) / 100;
  return { rgb, alpha, css: `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`, v };
}

/** Dot radius in px on a log scale of USD between the payload's smallest and largest real liquidation. */
export function liqDotRadius(usd, minUsd, maxUsd, { rMin = 2.5, rMax = 11 } = {}) {
  const u = num(usd);
  if (!(u > 0)) return 0;
  const lo = Math.log10(Math.max(1, num(minUsd, u))), hi = Math.log10(Math.max(1, num(maxUsd, u)));
  if (!(hi > lo)) return Math.round(((rMin + rMax) / 2) * 10) / 10;
  const t = Math.max(0, Math.min(1, (Math.log10(Math.max(1, u)) - lo) / (hi - lo)));
  return Math.round((rMin + t * (rMax - rMin)) * 10) / 10;
}

/** Dots placed in the layout (only bars inside the shown columns and price range). */
export function liqDotsPlaced(hm, layout) {
  const dots = hm?.realLiquidations?.dots || [];
  if (!dots.length || !hm?.columns?.length) return [];
  const g = liqHeatmapGeometry(hm, layout);
  const usds = dots.map(d => num(d.usd)).filter(u => u > 0);
  const minUsd = Math.min(...usds), maxUsd = Math.max(...usds);
  const out = [];
  for (const d of dots) {
    const i = g.colIndexOfT(d.t);
    if (i < 0 || !(num(d.price) > 0)) continue;
    const y = g.yOfPrice(d.price);
    if (y < layout.PT || y > layout.PT + layout.PH) continue;
    out.push({ ...d, x: g.xCenter(i), y, r: liqDotRadius(d.usd, minUsd, maxUsd, layout.mobile ? { rMin: 2, rMax: 8 } : undefined) });
  }
  // Big dots first so small ones stay on top (and are found first by the hit test, which walks from the end).
  return out.sort((a, b) => b.r - a.r);
}

/** What sits under (x, y) in CSS px: a real liquidation dot, a heatmap cell, or null outside the plot. */
export function liqHeatmapHitTest(hm, layout, x, y) {
  if (!hm?.columns?.length) return null;
  const placed = liqDotsPlaced(hm, layout);
  for (let k = placed.length - 1; k >= 0; k--) {
    const d = placed[k];
    if (Math.hypot(d.x - x, d.y - y) <= d.r + 3) return { kind: 'dot', dot: d };
  }
  if (x < layout.PL || x > layout.PL + layout.PW || y < layout.PT || y > layout.PT + layout.PH) return null;
  const g = liqHeatmapGeometry(hm, layout);
  const i = Math.max(0, Math.min(g.n - 1, g.colOfX(x)));
  const price = g.priceOfY(y);
  const b = Math.max(0, Math.min(g.bins - 1, g.binOfPrice(price)));
  const col = hm.columns[i];
  const step = (g.hi - g.lo) / g.bins;
  return {
    kind: 'cell',
    t: col.t,
    src: col.src,
    oiBasis: col.oiBasis,
    price,
    priceLow: g.lo + b * step,
    priceHigh: g.lo + (b + 1) * step,
    shortUsd: num(hm.shortUsd?.[i]?.[b]),
    longUsd: num(hm.longUsd?.[i]?.[b]),
    close: col.c,
  };
}

const SRC_KO = { stored: '서버 저장 스냅샷', rebuilt: '봉 기준 재계산', live: '현재(진행 중 봉)' };
const OI_BASIS_KO = { HISTORICAL_OI: '해당 봉 OI 반영', VOLUME_PROXY: 'OI 미확인 · 거래량 기반' };
export function liqHeatmapTooltipHTML(hit, hm) {
  if (!hit) return '';
  const ivMs = num(hm?.intervalMs, 3_600_000);
  if (hit.kind === 'dot') {
    const d = hit.dot;
    const isLong = d.side === 'LONG_LIQ';
    return `<b class="${isLong ? 'lhm-long' : 'lhm-short'}">실제 ${isLong ? '롱' : '숏'} 청산 ${esc(lhmFmtUsd(d.usd))}</b>
      <span>${esc(lhmFmtTime(d.t))} ~ ${esc(lhmFmtTime(num(d.tEnd, d.t + ivMs)))} KST (봉 합계)</span>
      <small>표시 가격 ${esc(lhmFmtPx(d.price))} = 봉 ${isLong ? '저가' : '고가'} 근사</small>`;
  }
  const head = hit.src === 'live' ? '현재 추정' : `${lhmFmtTime(hit.t)} KST`;
  if (hit.src === 'missing') return `<b>${esc(head)}</b><small>이 봉의 시세 데이터 없음</small>`;
  return `<b>${esc(head)}</b>
    <span>${esc(lhmFmtPx(hit.priceLow))} ~ ${esc(lhmFmtPx(hit.priceHigh))}</span>
    <span class="lhm-short">숏 청산 추정 ${esc(lhmFmtUsd(hit.shortUsd))}</span>
    <span class="lhm-long">롱 청산 추정 ${esc(lhmFmtUsd(hit.longUsd))}</span>
    <small>${esc(SRC_KO[hit.src] || '')}${num(hit.close) > 0 ? ` · 종가 ${esc(lhmFmtPx(hit.close))}` : ''}</small>
    ${hit.oiBasis ? `<small>${esc(OI_BASIS_KO[hit.oiBasis] || '')}</small>` : ''}`;
}

/** Text under the chart: scale, real-liquidation status, column sources. */
export function liqHeatmapLegendHTML(hm) {
  const real = hm?.realLiquidations || {};
  const dotsN = real.dots?.length || 0;
  const s = hm?.snapshots || {};
  const { availableColumns, requestedColumns, volumeProxyColumns } = hm?.history || {};
  const realTxt = real.available
    ? `Gate.io 청산 집계 ${num(real.coveredColumns)}/${num(availableColumns)}봉 · ${dotsN ? `실제 청산 ${dotsN}점` : '집계 구간 청산 0'}`
    : '실제 청산 집계 미제공';
  return `<div class="of-lhm-legend">
    <span class="of-lhm-sw short"><i></i>숏 청산 추정 밀집 (현재가 위)</span>
    <span class="of-lhm-sw long"><i></i>롱 청산 추정 밀집 (현재가 아래)</span>
    <span class="of-lhm-dot short"><i></i>실제 숏 청산</span>
    <span class="of-lhm-dot long"><i></i>실제 롱 청산</span>
    <span class="of-lhm-meta" data-of-lhm-real>${esc(realTxt)}</span>
    <span class="of-lhm-meta">최대 칸 ${esc(lhmFmtUsd(hm?.maxCellUsd ?? 0))} · 점 크기 = 금액(로그)</span>
    <span class="of-lhm-meta">${availableColumns < requestedColumns ? `시세 ${num(availableColumns)}/${num(requestedColumns)}봉 · ` : ''}저장 ${num(s.stored)}봉 · 재계산 ${num(s.rebuilt)}봉</span>
    ${volumeProxyColumns > 0 ? `<span class="of-lhm-oi-proxy"><i></i>OI 미확인 · 거래량 기반 ${num(volumeProxyColumns)}봉</span>` : ''}
  </div>`;
}

/** The chart box (canvas + tooltip) or a status line; the controller draws into [data-of-lhm-canvas]. */
export function liqHeatmapChartHTML(hm, { loading = false, error = '' } = {}) {
  if (!hm?.columns?.length) {
    const msg = error ? `청산 히트맵 조회 실패: ${error}` : loading || !hm ? '청산 히트맵을 불러오는 중입니다…' : '청산 히트맵을 계산할 데이터가 부족합니다.';
    return `<div class="empty-small of-lhm-empty" style="padding:28px">${esc(msg)}</div>`;
  }
  const dotsN = hm.realLiquidations?.dots?.length || 0;
  return `<div class="of-lhm-plot" data-of-lhm-plot>
      <canvas class="of-lhm-canvas" data-of-lhm-canvas role="img" aria-label="${esc(`${hm.symbol || ''} 추정 청산 히트맵 ${hm.history?.availableColumns ?? hm.columns.length}개 봉, 실제 청산 ${dotsN}점`)}"></canvas>
      <div class="of-lhm-tip" data-of-lhm-tip hidden></div>
    </div>
    ${liqHeatmapLegendHTML(hm)}`;
}

function cssVar(el, name, fb) {
  try { return (getComputedStyle(el).getPropertyValue(name) || '').trim() || fb; } catch { return fb; }
}

/** Draw one payload into a canvas at CSS width `width` (device-pixel sharp). Returns the layout used. */
export function drawLiqHeatmap(canvas, hm, { width = 720, dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1 } = {}) {
  const layout = liqHeatmapLayout(width);
  if (!canvas || !hm?.columns?.length) return layout;
  const { W, H, PL, PT, PW, PH } = layout;
  const ratio = Math.max(1, Math.min(3, num(dpr, 1)));
  canvas.width = Math.round(W * ratio);
  canvas.height = Math.round(H * ratio);
  canvas.style.width = '100%';
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext('2d');
  if (!ctx) return layout;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const col = {
    bg: cssVar(canvas, '--lhm-bg', '#05080f'),
    grid: cssVar(canvas, '--lhm-grid', 'rgba(120,150,180,.14)'),
    text: cssVar(canvas, '--lhm-text', '#8fa9c2'),
    up: cssVar(canvas, '--lhm-candle-up', '#e2e8f0'),
    down: cssVar(canvas, '--lhm-candle-down', '#64748b'),
    mark: cssVar(canvas, '--lhm-mark', '#f8fafc'),
    labelBg: cssVar(canvas, '--lhm-label-bg', 'rgba(5,8,15,.82)'),
    oiProxy: cssVar(canvas, '--lhm-oi-proxy', '#a5b3c3'),
  };
  const g = liqHeatmapGeometry(hm, layout);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = col.bg;
  ctx.fillRect(0, 0, W, H);

  // Cells
  const max = Math.max(1, num(hm.maxCellUsd, 1));
  const cellH = PH / g.bins;
  for (let i = 0; i < g.n; i++) {
    const x = g.xOfCol(i);
    for (const [side, rows] of [['SHORT_LIQ', hm.shortUsd], ['LONG_LIQ', hm.longUsd]]) {
      const arr = rows?.[i];
      if (!arr) continue;
      for (let b = 0; b < g.bins; b++) {
        const u = num(arr[b]);
        if (!(u > 0) || u / max < 0.004) continue;
        ctx.fillStyle = liqHeatColor(side, u / max).css;
        ctx.fillRect(x, PT + PH - (b + 1) * cellH, g.colW + 0.6, cellH + 0.6);
      }
    }
  }
  // A time-axis strip marks the candles whose amounts were estimated using volume instead of bar OI.
  ctx.fillStyle = col.oiProxy;
  for (let i = 0; i < g.n; i++) {
    if (hm.columns[i].oiBasis === 'VOLUME_PROXY') ctx.fillRect(g.xOfCol(i), PT + PH - 3, g.colW, 3);
  }

  // Grid + price axis
  ctx.font = `${layout.mobile ? 9.5 : 10.5}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  const ticks = layout.mobile ? 4 : 6;
  for (let k = 0; k <= ticks; k++) {
    const p = g.lo + ((g.hi - g.lo) * k) / ticks;
    const y = g.yOfPrice(p);
    ctx.strokeStyle = col.grid;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(PL, Math.round(y) + 0.5); ctx.lineTo(PL + PW, Math.round(y) + 0.5); ctx.stroke();
    ctx.fillStyle = col.text;
    ctx.fillText(lhmFmtPx(p), PL + PW + 6, Math.max(PT + 5, Math.min(PT + PH - 5, y)));
  }
  // Time axis
  ctx.textBaseline = 'alphabetic';
  const tTicks = layout.mobile ? 3 : 5;
  let lastRight = -Infinity;
  for (let k = 0; k <= tTicks; k++) {
    const i = Math.min(g.n - 1, Math.round(((g.n - 1) * k) / tTicks));
    const c = hm.columns[i];
    const label = c.src === 'live' ? '현재' : lhmFmtTime(c.t, hm.interval === '1d');
    const tw = ctx.measureText(label).width;
    const x = Math.max(PL, Math.min(PL + PW - tw, g.xCenter(i) - tw / 2));
    if (x < lastRight + 8) continue;
    lastRight = x + tw;
    ctx.fillStyle = col.text;
    ctx.fillText(label, x, layout.H - 5);
  }

  // Candles (closed bars)
  const bodyW = Math.max(1, Math.min(9, g.colW * 0.56));
  for (let i = 0; i < g.n; i++) {
    const c = hm.columns[i];
    if (!(num(c.h) > 0 && num(c.l) > 0 && num(c.o) > 0 && num(c.c) > 0)) continue;
    const xc = g.xCenter(i);
    const isUp = c.c >= c.o;
    ctx.strokeStyle = isUp ? col.up : col.down;
    ctx.fillStyle = isUp ? col.up : col.down;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(Math.round(xc) + 0.5, g.yOfPrice(c.h)); ctx.lineTo(Math.round(xc) + 0.5, g.yOfPrice(c.l)); ctx.stroke();
    const yTop = g.yOfPrice(Math.max(c.o, c.c)), yBot = g.yOfPrice(Math.min(c.o, c.c));
    ctx.fillRect(xc - bodyW / 2, yTop, bodyW, Math.max(1, yBot - yTop));
  }

  // Current mark
  const mark = num(hm.markPrice);
  if (mark > 0 && mark >= g.lo && mark <= g.hi) {
    const y = Math.round(g.yOfPrice(mark)) + 0.5;
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = col.mark;
    ctx.globalAlpha = 0.85;
    ctx.beginPath(); ctx.moveTo(PL, y); ctx.lineTo(PL + PW, y); ctx.stroke();
    ctx.restore();
    const label = lhmFmtPx(mark);
    ctx.font = `bold ${layout.mobile ? 9.5 : 10.5}px system-ui, sans-serif`;
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = col.mark;
    ctx.fillRect(PL + PW + 2, y - 8, Math.min(layout.PR - 3, tw + 8), 16);
    ctx.fillStyle = '#0b1220';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, PL + PW + 6, y);
  }

  // Real liquidation dots
  const placed = liqDotsPlaced(hm, layout);
  for (const d of placed) {
    ctx.beginPath();
    ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
    ctx.fillStyle = d.side === 'LONG_LIQ' ? 'rgba(45,212,191,.92)' : 'rgba(251,146,60,.92)';
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = col.mark;
    ctx.stroke();
  }
  // Densest short / long bands of the live estimate (the existing "청산존" labels)
  const lm = hm.liquidationMap || {};
  ctx.font = `${layout.mobile ? 9 : 10}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  for (const [m, side, txt] of [[lm.nearestShortMagnet, 'SHORT_LIQ', '숏 청산 밀집'], [lm.nearestLongMagnet, 'LONG_LIQ', '롱 청산 밀집']]) {
    if (!m || !(num(m.price) > 0) || m.price < g.lo || m.price > g.hi) continue;
    const y = g.yOfPrice(m.price);
    const label = `${txt} ${lhmFmtPx(m.price)} · ${lhmFmtUsd(m.usd)}`;
    const tw = ctx.measureText(label).width;
    const x = PL + PW - tw - 12;
    const color = liqHeatColor(side, 1).css;
    ctx.fillStyle = col.labelBg;
    ctx.fillRect(x - 4, y - 8, tw + 10, 16);
    ctx.strokeStyle = color;
    ctx.strokeRect(x - 4 + 0.5, y - 8 + 0.5, tw + 9, 15);
    ctx.fillStyle = color;
    ctx.fillText(label, x, y);
    ctx.beginPath(); ctx.moveTo(PL + PW - 6, y); ctx.lineTo(PL + PW, y); ctx.stroke();
  }

  if (!(hm.realLiquidations?.dots?.length)) {
    ctx.font = `${layout.mobile ? 9.5 : 10.5}px system-ui, sans-serif`;
    ctx.textBaseline = 'top';
    const t = hm.realLiquidations?.available ? '집계 구간 청산 0' : '실제 청산 집계 미제공';
    const tw = ctx.measureText(t).width;
    ctx.fillStyle = col.labelBg;
    ctx.fillRect(PL + 6, PT + 6, tw + 12, 18);
    ctx.fillStyle = col.text;
    ctx.fillText(t, PL + 12, PT + 9);
  }
  return layout;
}
