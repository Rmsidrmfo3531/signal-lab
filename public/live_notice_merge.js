// Coalesces overlapping live Chrome notifications across all strategies and exchange-confirmed
// manual_ledger notices (SCALP_LIVE_*, SCALP_*, COPY_*, live signal PROTECTED/ADD_FILLED/SETTLED
// + MANUAL_OPEN/MANUAL_ADD/MANUAL_REDUCE/MANUAL_SETTLED) into a single clean notification.

const ACTION_MAP = Object.freeze({
  // Open / entry
  OPENED: 'OPENED',
  MANUAL_OPEN: 'OPENED',
  PROTECTED: 'OPENED',
  SCALP_OPENED: 'OPENED',
  SCALP_LIVE_OPENED: 'OPENED',
  COPY_OPENED: 'OPENED',
  // Add / scale-in / ladder add
  ADDED: 'ADDED',
  MANUAL_ADD: 'ADDED',
  ADD_FILLED: 'ADDED',
  LADDER_ADD: 'ADDED',
  SCALE_IN_FILLED: 'ADDED',
  SCALP_LADDER_ADD: 'ADDED',
  SCALP_LIVE_LADDER_ADD: 'ADDED',
  SCALP_SCALE_IN_FILLED: 'ADDED',
  SCALP_LIVE_SCALE_IN_FILLED: 'ADDED',
  COPY_ADDED: 'ADDED',
  // Partial take-profit / reduce
  REDUCED: 'REDUCED',
  MANUAL_REDUCE: 'REDUCED',
  PARTIAL_EXIT: 'REDUCED',
  PARTIAL_TAKE_PROFIT: 'REDUCED',
  SCALP_PARTIAL_EXIT: 'REDUCED',
  SCALP_LIVE_PARTIAL_EXIT: 'REDUCED',
  SCALP_PARTIAL_TAKE_PROFIT: 'REDUCED',
  SCALP_LIVE_PARTIAL_TAKE_PROFIT: 'REDUCED',
  COPY_REDUCED: 'REDUCED',
  // Full close / settled
  CLOSED: 'CLOSED',
  MANUAL_SETTLED: 'CLOSED',
  SETTLED: 'CLOSED',
  SCALP_CLOSED: 'CLOSED',
  SCALP_LIVE_CLOSED: 'CLOSED',
  SCALP_EMERGENCY_ROE_STOP: 'CLOSED',
  SCALP_LIVE_EMERGENCY_ROE_STOP: 'CLOSED',
  SCALP_BTC_SHOCK_EXIT: 'CLOSED',
  SCALP_LIVE_BTC_SHOCK_EXIT: 'CLOSED',
  SCALP_MAX_HOLD_EXIT: 'CLOSED',
  SCALP_LIVE_MAX_HOLD_EXIT: 'CLOSED',
  COPY_CLOSED: 'CLOSED',
  // Breakeven stop
  STOP_TO_BREAKEVEN: 'BREAKEVEN',
  SCALP_STOP_TO_BREAKEVEN: 'BREAKEVEN',
  SCALP_LIVE_STOP_TO_BREAKEVEN: 'BREAKEVEN',
});

const MERGEABLE_ACTIONS = new Set(['OPENED', 'ADDED', 'REDUCED', 'CLOSED']);
const CONFIRMED_FILL_TYPES = new Set(['MANUAL_OPEN', 'MANUAL_ADD', 'MANUAL_REDUCE', 'MANUAL_SETTLED', 'OPENED', 'ADDED', 'REDUCED', 'CLOSED']);

export function canonicalNoticeAction(type) {
  const key = String(type || '').trim().toUpperCase();
  return ACTION_MAP[key] || key;
}

function normalizeSymbol(sym) {
  return String(sym || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function isConfirmedFillType(type) {
  const key = String(type || '').trim().toUpperCase();
  return CONFIRMED_FILL_TYPES.has(key);
}

function splitLines(text) {
  const lines = String(text || '')
    .split('\n')
    .map(s => s.trim())
    .filter(Boolean);
  return { title: lines[0] || '', lines: lines.slice(1) };
}

function compactUsdt(str) {
  return String(str || '').replace(/(\d+(?:,\d{3})*\.\d{3,})\s*USDT/g, (_, num) => {
    const n = Number(num.replace(/,/g, ''));
    if (!Number.isFinite(n)) return `${num} USDT`;
    const fixed = n >= 100 ? n.toFixed(2) : n >= 1 ? n.toFixed(2) : n.toPrecision(5);
    return `${Number(fixed).toLocaleString('en-US', { maximumFractionDigits: 5 })} USDT`;
  });
}

function extractFillSummaryLines(fillLines, strategyBody) {
  const hasAvg = /평단|진입가/.test(strategyBody);
  const hasQty = /수량\s*[+\d]|청산\s+[\d,]/.test(strategyBody);
  const hasPnl = /순손익|실현\s*손익|손익\s+[+−-]/.test(strategyBody);
  const compactParts = [];
  const extraLines = [];

  for (const raw of fillLines) {
    const line = compactUsdt(raw);
    // Skip dividers, redundant symbol/direction/leverage headers, timestamps, and duplicate price lines
    if (/^[━─-]+$/.test(line)) continue;
    if (/^[A-Z0-9-]+\s*(?:·|\s+)\s*[🟢🔴]/.test(line)) continue;
    if (/^체결\s+\d{4}-/.test(line)) continue;
    if (/^(진입가|청산가|추매가|현재가|추가 체결가|포지션 평균 진입가)\s/.test(line) && hasAvg) continue;
    // Skip redundant close qty if strategy already displays 청산 <qty>
    if (line.startsWith('청산 수량 ')) {
      if (!hasQty) compactParts.push(line);
      continue;
    }
    // Extract quantity (strip redundant avg entry price if strategy body already shows 평단)
    if (line.startsWith('수량 ')) {
      if (!hasQty) {
        const qtyPart = hasAvg ? line.split('·')[0].trim() : line;
        compactParts.push(qtyPart);
      }
      continue;
    }
    if (line.startsWith('증거금 ') || line.startsWith('이번 증거금 ')) {
      compactParts.push(line);
      continue;
    }
    if (line.startsWith('가용 증거금 ')) {
      compactParts.push(line.replace(/^가용 증거금 /, '가용 '));
      continue;
    }
    if (/^(순손익|실현\s*손익|손익)\s/.test(line)) {
      if (!hasPnl) {
        const compactPnl = line.replace(/\s*\(거래소 체결[^)]*\)/, '').trim();
        compactParts.unshift(compactPnl);
      }
      continue;
    }
    if (/수수료/.test(line)) {
      extraLines.push(line);
    }
  }

  const out = [];
  if (compactParts.length) out.push(compactParts.join(' · '));
  for (const l of extraLines) {
    if (!strategyBody.includes(l)) out.push(l);
  }
  return out;
}

function mergeTwoNotices(strategyPart, fillPart) {
  const strat = splitLines(strategyPart.text);
  const fill = splitLines(fillPart.text);
  const strategyBody = strat.lines.join('\n');
  const fillSummary = extractFillSummaryLines(fill.lines, strategyBody);

  // Place the key ladder/step first line, then compact confirmed fill/PnL/margin line, then remaining strategy lines
  const mergedLines = [];
  if (strat.lines.length) mergedLines.push(strat.lines[0]);
  for (const fl of fillSummary) mergedLines.push(fl);
  for (let i = 1; i < strat.lines.length; i++) {
    const line = strat.lines[i];
    if (!mergedLines.includes(line)) mergedLines.push(line);
  }
  return {
    title: strat.title || fill.title,
    body: mergedLines.join('\n'),
  };
}

export function createLiveNoticeMerger({ windowMs = 90_000 } = {}) {
  const recent = new Map();

  function prune(now) {
    for (const [k, v] of recent.entries()) {
      if (now - v.at > windowMs) recent.delete(k);
    }
  }

  function merge(n, now = Date.now()) {
    prune(now);
    const sym = normalizeSymbol(n?.symbol);
    const rawType = String(n?.type || '').trim().toUpperCase();
    const action = canonicalNoticeAction(rawType);
    const tag = `live-${sym}-${action}`;
    const { title, lines } = splitLines(n?.text);
    const body = lines.join('\n');

    if (!sym || !MERGEABLE_ACTIONS.has(action)) {
      return { title, body, tag, merged: false, renotify: true, playSound: true };
    }

    const prev = recent.get(tag);
    const incomingIsFill = isConfirmedFillType(rawType);

    if (prev && now - prev.at <= windowMs) {
      const strategyPart = incomingIsFill ? prev.strategy : n;
      const fillPart = incomingIsFill ? n : prev.fill;
      if (strategyPart && fillPart) {
        const combined = mergeTwoNotices(strategyPart, fillPart);
        recent.set(tag, { at: now, strategy: strategyPart, fill: fillPart });
        return {
          title: combined.title,
          body: combined.body,
          tag,
          merged: true,
          renotify: false,
          playSound: false,
        };
      }
    }

    recent.set(tag, {
      at: now,
      strategy: incomingIsFill ? null : n,
      fill: incomingIsFill ? n : null,
    });
    return { title, body, tag, merged: false, renotify: true, playSound: true };
  }

  return { merge };
}
