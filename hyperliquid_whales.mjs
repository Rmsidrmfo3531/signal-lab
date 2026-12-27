// Keyless Hyperliquid (하리) whale perpetual position, fill (including TWAP slices), and liquidation-proximity tracker.
// Uses public POST https://api.hyperliquid.xyz/info (same read-only host as hyperliquid_book.mjs; no API keys, no orders).
// Polling & liquidation-warning architecture adapted from extb001-afk/DG-Wallet-Tracker (MIT).
import fs from 'node:fs';
import path from 'node:path';

export const HYPERLIQUID_INFO_URL = 'https://api.hyperliquid.xyz/info';

export const HL_WHALE_DEFAULTS = Object.freeze({
  pollMs: 20_000,
  minUSD: 50_000,
  warnAtPct: Object.freeze([5, 2]), // 5% caution, 2% urgent breakthrough
  liqCooldownMs: 30 * 60_000,
  maxWallets: 50,
  maxEvents: 60,
  alertsEnabled: false,
});

const EVM_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const num = v => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function normalizeHlAddress(addr) {
  const s = String(addr || '').trim();
  if (!EVM_ADDR_RE.test(s)) return '';
  return s.toLowerCase();
}

export function shortAddr(addr) {
  const s = String(addr || '').trim();
  return s.length <= 12 ? s : `${s.slice(0, 6)}…${s.slice(-4)}`;
}

function fmtUsd(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '$0';
  const a = Math.abs(n), sg = n < 0 ? '-' : '';
  if (a >= 1e6) return `${sg}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${sg}$${(a / 1e3).toFixed(1)}K`;
  return `${sg}$${a.toFixed(0)}`;
}

function readJsonSafe(file, fallback) {
  try {
    if (file && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  return fallback;
}

function writeJsonAtomic(file, obj) {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
    fs.renameSync(tmp, file);
  } catch {}
}

async function hlPost(body, { fetcher = globalThis.fetch, timeoutMs = 7000 } = {}) {
  const res = await fetcher(HYPERLIQUID_INFO_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'signal-lab-hl-whales/1.0' },
    body: JSON.stringify(body),
    signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined,
  });
  if (!res?.ok) throw Error(`Hyperliquid HTTP ${res?.status ?? 'ERR'}`);
  return res.json();
}

/** Parse clearinghouseState into a normalized snapshot of equity and open perp positions. */
export function parseClearinghouseState(raw, mids = {}) {
  const margin = raw?.marginSummary || raw?.crossMarginSummary || {};
  const accountValue = num(margin?.accountValue) ?? 0;
  const totalMarginUsed = num(margin?.totalMarginUsed) ?? 0;
  const totalNtlPos = num(margin?.totalNtlPos) ?? 0;
  const withdrawable = num(raw?.withdrawable) ?? 0;
  const positions = [];
  for (const item of Array.isArray(raw?.assetPositions) ? raw.assetPositions : []) {
    const p = item?.position || item;
    const coin = String(p?.coin || '').trim().toUpperCase();
    const szi = num(p?.szi);
    if (!coin || !szi || szi === 0) continue;
    const absSz = Math.abs(szi);
    const side = szi > 0 ? 'LONG' : 'SHORT';
    const entryPx = num(p?.entryPx);
    const posVal = Math.abs(num(p?.positionValue) ?? 0);
    const mid = num(mids?.[coin]) ?? (posVal > 0 && absSz > 0 ? posVal / absSz : entryPx);
    const notionalUSD = mid && absSz ? mid * absSz : posVal;
    const unrealizedPnl = num(p?.unrealizedPnl) ?? 0;
    const returnOnEquity = num(p?.returnOnEquity);
    const liquidationPx = num(p?.liquidationPx);
    const leverage = num(p?.leverage?.value) ?? null;
    const marginMode = String(p?.leverage?.type || 'cross').toLowerCase();
    let liqDistPct = null;
    if (liquidationPx > 0 && mid > 0) {
      liqDistPct = side === 'LONG'
        ? ((mid - liquidationPx) / mid) * 100
        : ((liquidationPx - mid) / mid) * 100;
      liqDistPct = Math.round(liqDistPct * 100) / 100;
    }
    positions.push({
      coin,
      side,
      szi,
      absSz,
      entryPx,
      markPx: mid,
      notionalUSD: Math.round(notionalUSD * 100) / 100,
      unrealizedPnl: Math.round(unrealizedPnl * 100) / 100,
      roePct: returnOnEquity !== null ? Math.round(returnOnEquity * 10000) / 100 : null,
      liquidationPx,
      liqDistPct,
      leverage,
      marginMode,
    });
  }
  positions.sort((a, b) => b.notionalUSD - a.notionalUSD);
  return {
    accountValue: Math.round(accountValue * 100) / 100,
    totalMarginUsed: Math.round(totalMarginUsed * 100) / 100,
    totalNtlPos: Math.round(totalNtlPos * 100) / 100,
    withdrawable: Math.round(withdrawable * 100) / 100,
    positions,
  };
}

/** Diff previous and current position maps to classify open/add/reduce/close/flip events. */
export function diffPositions(prevPositions = [], nextPositions = [], { minUSD = HL_WHALE_DEFAULTS.minUSD } = {}) {
  const prevMap = new Map(prevPositions.map(p => [p.coin, p]));
  const nextMap = new Map(nextPositions.map(p => [p.coin, p]));
  const coins = new Set([...prevMap.keys(), ...nextMap.keys()]);
  const changes = [];
  for (const coin of coins) {
    const prev = prevMap.get(coin) || null;
    const next = nextMap.get(coin) || null;
    const prevSz = prev?.szi || 0;
    const nextSz = next?.szi || 0;
    const deltaSz = nextSz - prevSz;
    if (Math.abs(deltaSz) < 1e-12) continue;
    const refPx = next?.markPx || prev?.markPx || next?.entryPx || prev?.entryPx || 0;
    const deltaUSD = Math.abs(deltaSz) * refPx;
    if (deltaUSD < minUSD) continue;

    let kind;
    if (prevSz === 0 && nextSz !== 0) kind = nextSz > 0 ? 'OPEN_LONG' : 'OPEN_SHORT';
    else if (prevSz !== 0 && nextSz === 0) kind = 'CLOSE';
    else if (Math.sign(prevSz) !== Math.sign(nextSz)) kind = nextSz > 0 ? 'FLIP_LONG' : 'FLIP_SHORT';
    else if (Math.abs(nextSz) > Math.abs(prevSz)) kind = 'ADD';
    else kind = 'REDUCE';

    changes.push({
      coin,
      kind,
      side: next ? next.side : prev.side,
      prevSide: prev?.side || null,
      prevSz,
      nextSz,
      deltaSz,
      deltaUSD: Math.round(deltaUSD * 100) / 100,
      refPx,
      entryPx: next?.entryPx ?? prev?.entryPx ?? null,
      notionalUSD: next?.notionalUSD ?? 0,
      leverage: next?.leverage ?? prev?.leverage ?? null,
      liquidationPx: next?.liquidationPx ?? null,
      liqDistPct: next?.liqDistPct ?? null,
      unrealizedPnl: next?.unrealizedPnl ?? null,
    });
  }
  return changes;
}

export function formatHlWhaleAlert(ev) {
  if (!ev) return '';
  const who = ev.label ? `${ev.label} (${shortAddr(ev.address)})` : shortAddr(ev.address);
  if (ev.kind === 'LIQ_NEAR') {
    const icon = ev.urgent ? '🚨' : '⚠️';
    return [
      `${icon} [하리 고래 청산 근접] ${ev.coin} ${ev.side}`,
      '━━━━━━━━━━━━━━━━━━',
      `• 지갑: ${who}`,
      `• 청산가 거리: ${ev.liqDistPct.toFixed(2)}% (기준 ≤ ${ev.tierPct}%)`,
      `• 현재가 / 청산가: $${ev.markPx} / $${ev.liquidationPx}`,
      `• 포지션 규모: ${fmtUsd(ev.notionalUSD)}${ev.leverage ? ` (${ev.leverage}x)` : ''} · uPnL ${fmtUsd(ev.unrealizedPnl)}`,
    ].join('\n');
  }
  const kindKo = {
    OPEN_LONG: '🟢 신규 롱 진입',
    OPEN_SHORT: '🔴 신규 숏 진입',
    FLIP_LONG: '🔄 숏→롱 스위칭',
    FLIP_SHORT: '🔄 롱→숏 스위칭',
    ADD: ev.side === 'LONG' ? '🟢 롱 추가 진입' : '🔴 숏 추가 진입',
    REDUCE: '🟡 부분 청산',
    CLOSE: '⚪ 전량 청산',
  }[ev.kind] || ev.kind;
  const fillNote = ev.fillSummary
    ? `• 체결: 평균 $${ev.fillSummary.avgPx}${ev.fillSummary.twap ? ' (TWAP 포함)' : ''}${ev.fillSummary.closedPnl ? ` · 실현PnL ${fmtUsd(ev.fillSummary.closedPnl)}` : ''}`
    : '';
  return [
    `🐋 [하리 고래] ${ev.coin} · ${kindKo}`,
    '━━━━━━━━━━━━━━━━━━',
    `• 지갑: ${who}`,
    `• 변동 규모: ${fmtUsd(ev.deltaUSD)} → 현재 포지션 ${fmtUsd(ev.notionalUSD)}${ev.leverage ? ` (${ev.leverage}x)` : ''}`,
    ev.entryPx ? `• 평균 진입가: $${ev.entryPx}${ev.liquidationPx ? ` · 청산가 $${ev.liquidationPx} (${ev.liqDistPct != null ? ev.liqDistPct.toFixed(1) + '%' : '-'})` : ''}` : '',
    fillNote,
  ].filter(Boolean).join('\n');
}

export class HyperliquidWhaleTracker {
  constructor({
    directory = null,
    fetcher = globalThis.fetch,
    now = () => Date.now(),
    sendAlert = async () => {},
    log = () => {},
    alertsEnabled = HL_WHALE_DEFAULTS.alertsEnabled,
  } = {}) {
    this.directory = directory;
    this.stateFile = directory ? path.join(directory, 'hyperliquid-whales.json') : null;
    this.fetcher = fetcher;
    this.now = now;
    this.sendAlert = sendAlert;
    this.log = log;

    const saved = readJsonSafe(this.stateFile, null);
    this.settings = {
      alertsEnabled: typeof saved?.settings?.alertsEnabled === 'boolean' ? saved.settings.alertsEnabled : Boolean(alertsEnabled),
      minUSD: Number(saved?.settings?.minUSD) > 0 ? Number(saved.settings.minUSD) : HL_WHALE_DEFAULTS.minUSD,
    };
    this.wallets = Array.isArray(saved?.wallets) ? saved.wallets.slice(0, HL_WHALE_DEFAULTS.maxWallets) : [];
    this.snapshots = saved?.snapshots && typeof saved.snapshots === 'object' ? saved.snapshots : {};
    this.events = Array.isArray(saved?.events) ? saved.events.slice(0, HL_WHALE_DEFAULTS.maxEvents) : [];
    this.liqWarnState = new Map(); // `${addr}:${coin}:${tier}` -> { at, active }
    this.lastPollAt = saved?.lastPollAt || null;
    this.lastError = null;
    this._busy = false;
  }

  #save() {
    writeJsonAtomic(this.stateFile, {
      settings: this.settings,
      wallets: this.wallets,
      snapshots: this.snapshots,
      events: this.events.slice(0, HL_WHALE_DEFAULTS.maxEvents),
      lastPollAt: this.lastPollAt,
    });
  }

  updateSettings(patch = {}) {
    if (typeof patch.alertsEnabled === 'boolean') this.settings.alertsEnabled = patch.alertsEnabled;
    if (patch.minUSD != null) {
      const v = Number(patch.minUSD);
      if (Number.isFinite(v) && v >= 1_000 && v <= 100_000_000) this.settings.minUSD = Math.round(v);
    }
    this.#save();
    return { ...this.settings };
  }

  addWallet({ address, label = '', minUSD = null } = {}) {
    const addr = normalizeHlAddress(address);
    if (!addr) throw Object.assign(Error('INVALID_HL_ADDRESS'), { httpStatus: 400 });
    const cleanLabel = String(label || '').trim().slice(0, 48) || `고래 ${shortAddr(addr)}`;
    const customMin = Number(minUSD) > 0 ? Math.round(Number(minUSD)) : null;
    const existing = this.wallets.find(w => w.address === addr);
    if (existing) {
      existing.label = cleanLabel;
      if (customMin !== null) existing.minUSD = customMin;
      this.#save();
      return existing;
    }
    if (this.wallets.length >= HL_WHALE_DEFAULTS.maxWallets) {
      throw Object.assign(Error('HL_WALLET_LIMIT_REACHED'), { httpStatus: 400 });
    }
    const entry = { address: addr, label: cleanLabel, minUSD: customMin, addedAt: this.now() };
    this.wallets.push(entry);
    this.#save();
    return entry;
  }

  removeWallet(address) {
    const addr = normalizeHlAddress(address);
    const before = this.wallets.length;
    this.wallets = this.wallets.filter(w => w.address !== addr);
    delete this.snapshots[addr];
    if (this.wallets.length !== before) this.#save();
    return { removed: before - this.wallets.length, remaining: this.wallets.length };
  }

  async #fetchRecentFillSummary(address, coin, sinceMs) {
    const startTime = Math.max(0, sinceMs - 15_000);
    const [fillsRes, twapRes] = await Promise.allSettled([
      hlPost({ type: 'userFillsByTime', user: address, startTime, aggregateByTime: true }, { fetcher: this.fetcher, timeoutMs: 5000 }),
      hlPost({ type: 'userTwapSliceFillsByTime', user: address, startTime }, { fetcher: this.fetcher, timeoutMs: 5000 }),
    ]);
    const rows = [];
    let twap = false;
    if (fillsRes.status === 'fulfilled' && Array.isArray(fillsRes.value)) {
      for (const f of fillsRes.value) {
        if (String(f?.coin || '').toUpperCase() === coin) rows.push(f);
      }
    }
    if (twapRes.status === 'fulfilled' && Array.isArray(twapRes.value)) {
      for (const item of twapRes.value) {
        const f = item?.fill || item;
        if (String(f?.coin || '').toUpperCase() === coin) { rows.push(f); twap = true; }
      }
    }
    if (!rows.length) return null;
    let totalSz = 0, totalVal = 0, closedPnl = 0;
    for (const f of rows) {
      const sz = Math.abs(num(f?.sz) || 0);
      const px = num(f?.px) || 0;
      totalSz += sz;
      totalVal += sz * px;
      closedPnl += num(f?.closedPnl) || 0;
    }
    if (!(totalSz > 0)) return null;
    return {
      avgPx: Math.round((totalVal / totalSz) * 1e6) / 1e6,
      closedPnl: Math.round(closedPnl * 100) / 100,
      fillsCount: rows.length,
      twap,
    };
  }

  async pollOnce() {
    if (this._busy) return { ok: false, skipped: true };
    if (!this.wallets.length) return { ok: true, checked: 0, alerts: [] };
    this._busy = true;
    const nowMs = this.now();
    const alerts = [];
    let lastError = null;
    try {
      let mids = {};
      try {
        const rawMids = await hlPost({ type: 'allMids' }, { fetcher: this.fetcher });
        if (rawMids && typeof rawMids === 'object') mids = rawMids;
      } catch (e) {
        lastError = `allMids:${e?.message || e}`;
      }

      for (const w of this.wallets) {
        try {
          const raw = await hlPost({ type: 'clearinghouseState', user: w.address }, { fetcher: this.fetcher });
          const next = parseClearinghouseState(raw, mids);
          const prev = this.snapshots[w.address] || null;
          const minUSD = Number(w.minUSD) > 0 ? Number(w.minUSD) : this.settings.minUSD;

          // First snapshot seeds baseline without spamming historical open positions
          if (prev && Array.isArray(prev.positions)) {
            const changes = diffPositions(prev.positions, next.positions, { minUSD });
            for (const ch of changes) {
              const fillSummary = await this.#fetchRecentFillSummary(w.address, ch.coin, prev.at || (nowMs - 60_000)).catch(() => null);
              const ev = {
                ...ch,
                address: w.address,
                label: w.label,
                fillSummary,
                at: nowMs,
              };
              const text = formatHlWhaleAlert(ev);
              ev.text = text;
              this.events.unshift(ev);
              alerts.push(ev);
              if (this.settings.alertsEnabled) {
                await this.sendAlert(text, {
                  key: 'hl_whale',
                  title: '하리 고래 포지션',
                  summary: `${w.label} · ${ev.coin} ${ev.kind} ${fmtUsd(ev.deltaUSD)}`,
                  dedupeKey: `${w.address}:${ev.coin}:${ev.kind}`,
                  urgent: false,
                });
              }
            }
          }

          // Liquidation proximity checks (tightest tier first: 2% urgent breakthrough, 5% caution)
          const sortedTiers = [...HL_WHALE_DEFAULTS.warnAtPct].sort((a, b) => a - b);
          for (const pos of next.positions) {
            if (pos.liqDistPct === null || pos.liqDistPct < 0 || pos.notionalUSD < minUSD) continue;
            for (const tier of sortedTiers) {
              const k = `${w.address}:${pos.coin}:${tier}`;
              const st = this.liqWarnState.get(k);
              if (pos.liqDistPct > tier + 1.5) {
                if (st) this.liqWarnState.delete(k);
                continue;
              }
              if (pos.liqDistPct <= tier) {
                if (st && nowMs - st.at < HL_WHALE_DEFAULTS.liqCooldownMs) break;
                this.liqWarnState.set(k, { at: nowMs, active: true });
                const urgent = tier <= 2;
                const ev = {
                  kind: 'LIQ_NEAR',
                  tierPct: tier,
                  urgent,
                  address: w.address,
                  label: w.label,
                  coin: pos.coin,
                  side: pos.side,
                  markPx: pos.markPx,
                  liquidationPx: pos.liquidationPx,
                  liqDistPct: pos.liqDistPct,
                  notionalUSD: pos.notionalUSD,
                  leverage: pos.leverage,
                  unrealizedPnl: pos.unrealizedPnl,
                  at: nowMs,
                };
                ev.text = formatHlWhaleAlert(ev);
                this.events.unshift(ev);
                alerts.push(ev);
                if (this.settings.alertsEnabled) {
                  await this.sendAlert(ev.text, {
                    key: 'hl_whale',
                    title: '하리 고래 청산 근접',
                    summary: `${w.label} · ${pos.coin} ${pos.side} 청산거리 ${pos.liqDistPct.toFixed(2)}%`,
                    dedupeKey: `liq:${k}`,
                    urgent,
                  });
                }
                break; // fire tightest applicable tier once per tick
              }
            }
          }

          this.snapshots[w.address] = { ...next, at: nowMs };
        } catch (e) {
          lastError = `${shortAddr(w.address)}:${e?.message || e}`;
          this.log(`HL_WHALE_ERR ${lastError}`);
        }
      }

      this.events = this.events.slice(0, HL_WHALE_DEFAULTS.maxEvents);
      this.lastPollAt = nowMs;
      this.lastError = lastError;
      this.#save();
      return { ok: true, checked: this.wallets.length, alerts, lastError };
    } finally {
      this._busy = false;
    }
  }

  getView() {
    const wallets = this.wallets.map(w => {
      const snap = this.snapshots[w.address] || null;
      return {
        ...w,
        accountValue: snap?.accountValue ?? null,
        totalMarginUsed: snap?.totalMarginUsed ?? null,
        totalNtlPos: snap?.totalNtlPos ?? null,
        positions: snap?.positions || [],
        updatedAt: snap?.at || null,
      };
    });
    return {
      ok: true,
      updatedAt: this.lastPollAt,
      lastError: this.lastError,
      settings: { ...this.settings },
      wallets,
      events: this.events.slice(0, 30),
    };
  }
}
