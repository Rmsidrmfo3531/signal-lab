// Keyless Hyperliquid (하리) whale perpetual position, fill (including TWAP slices), and liquidation-proximity tracker.
// Uses public POST https://api.hyperliquid.xyz/info (same read-only host as hyperliquid_book.mjs; no API keys, no orders).
// Polling & liquidation-warning architecture adapted from extb001-afk/DG-Wallet-Tracker (MIT).
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteStore } from './persistence.mjs';

export const HYPERLIQUID_INFO_URL = 'https://api.hyperliquid.xyz/info';

export const HL_WHALE_DEFAULTS = Object.freeze({
  pollMs: 20_000,
  minUSD: 50_000,
  warnAtPct: Object.freeze([5, 2]), // 5% caution, 2% urgent breakthrough
  liqCooldownMs: 30 * 60_000, // and not twice within this, however often the price goes back and forth
  liqRelease: 1.5, // a level is armed again once the price is this many times further away than the level
  stepGapMs: 10 * 60_000, // a position that keeps growing or shrinking is told of once in ten minutes, with the sum
  lateMs: 10 * 60_000, // changes found after a longer break are listed, not rung for
  restMs: 60_000, // after HTTP 429 nothing is asked for this long
  maxFillLooks: 4, // per poll: a list costs 20 of the 1,200 a minute this address may use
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

async function hlPost(body, { fetcher = globalThis.fetch, timeoutMs = 7000 } = {}) {
  const res = await fetcher(HYPERLIQUID_INFO_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'signal-lab-hl-whales/1.0' },
    body: JSON.stringify(body),
    signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined,
  });
  if (!res?.ok) throw Object.assign(Error(`Hyperliquid HTTP ${res?.status ?? 'ERR'}`), { status: res?.status ?? 0 });
  return res.json();
}

/**
 * How close to liquidation, and which warning that calls for. `warned` = the closest level told so far (null = none).
 * Each level is told once, and again only after the price went well away from it; coming back from 2% to 3% is no news.
 */
export function liqWarningStep(distance, warned, levels = HL_WHALE_DEFAULTS.warnAtPct, release = HL_WHALE_DEFAULTS.liqRelease) {
  const inside = levels.filter(l => distance <= l);
  const closest = inside.length ? Math.min(...inside) : null;
  if (closest !== null && (warned === null || closest < warned)) return { tell: closest, warned: closest };
  const held = warned === null ? [] : levels.filter(l => l >= warned && distance <= l * release);
  return { tell: null, warned: held.length ? Math.min(...held) : null };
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
    `🐋 [하리 고래] ${ev.coin} · ${kindKo}${ev.late ? ' (꺼져 있던 동안)' : ''}`,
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
    // Kept in the file: a restart (every update is one) does not ring for what was told before.
    this.warned = saved?.warned && typeof saved.warned === 'object' ? saved.warned : {}; // `${addr}:${coin}:${side}` -> { level, at: { level: when } }
    // Position size last told of, per coin: many small steps (a TWAP) add up against it instead of each being too small.
    this.base = saved?.base && typeof saved.base === 'object' ? saved.base : {}; // addr -> coin -> { szi, at }
    this.restUntil = 0;
    this.saveError = null;
    this.lastPollAt = saved?.lastPollAt || null;
    this.lastError = null;
    this._busy = false;
  }

  #save() {
    if (!this.stateFile) return;
    const state = {
      settings: this.settings,
      wallets: this.wallets,
      snapshots: this.snapshots,
      warned: this.warned,
      base: this.base,
      events: this.events.slice(0, HL_WHALE_DEFAULTS.maxEvents),
      lastPollAt: this.lastPollAt,
    };
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      atomicWriteStore(this.stateFile, state);
      this.saveError = null;
    } catch (e) {
      this.saveError = e?.code || e?.message || 'SAVE_FAILED';
      this.log(`SAVE ${this.saveError}`);
    }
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
    delete this.base[addr];
    for (const k of Object.keys(this.warned)) if (k.startsWith(`${addr}:`)) delete this.warned[k];
    if (this.wallets.length !== before) this.#save();
    return { removed: before - this.wallets.length, remaining: this.wallets.length };
  }

  async #fetchRecentFillSummary(address, coin, sinceMs) {
    const startTime = Math.max(0, sinceMs);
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
    if (this.now() < this.restUntil) return { ok: false, resting: true, alerts: [] };
    this._busy = true;
    const nowMs = this.now();
    let looks = 0;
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
          const askedAt = this.now();
          const raw = await hlPost({ type: 'clearinghouseState', user: w.address }, { fetcher: this.fetcher });
          // An answer without the list of positions is no answer: it does not mean that everything was closed.
          if (!Array.isArray(raw?.assetPositions)) throw Error('HL_BAD_STATE');
          const next = parseClearinghouseState(raw, mids);
          const prev = this.snapshots[w.address] || null;
          const minUSD = Number(w.minUSD) > 0 ? Number(w.minUSD) : this.settings.minUSD;

          // The first look only takes note. After a long break the changes are listed but nobody is rung for them.
          const seeded = Boolean(prev && Array.isArray(prev.positions));
          const late = seeded && nowMs - Number(prev.at || 0) > HL_WHALE_DEFAULTS.lateMs;
          let base = this.base[w.address];
          if (!base) {
            base = this.base[w.address] = {};
            for (const p of (seeded ? prev : next).positions) base[p.coin] = { szi: p.szi, at: seeded ? prev.at : askedAt };
          }
          if (seeded) {
            const before = Object.entries(base).map(([coin, b]) => ({ ...(prev.positions.find(p => p.coin === coin) || {}), coin, szi: b.szi, side: b.szi > 0 ? 'LONG' : 'SHORT' }));
            for (const ch of diffPositions(before, next.positions, { minUSD: 0 })) {
              const from = base[ch.coin];
              // Too small so far: it is measured against the same size next time. The end of a position that was told of is always told.
              if (ch.deltaUSD < minUSD && !(ch.kind === 'CLOSE' && from?.told)) {
                if (ch.kind === 'CLOSE') delete base[ch.coin];
                continue;
              }
              if ((ch.kind === 'ADD' || ch.kind === 'REDUCE') && from?.told && nowMs - from.told < HL_WHALE_DEFAULTS.stepGapMs) continue;
              const since = Math.max(base[ch.coin]?.at || prev.at || 0, nowMs - 6 * 3600_000);
              const fillSummary = looks < HL_WHALE_DEFAULTS.maxFillLooks && ++looks ? await this.#fetchRecentFillSummary(w.address, ch.coin, since).catch(() => null) : null;
              if (ch.nextSz) base[ch.coin] = { szi: ch.nextSz, at: askedAt, told: nowMs };
              else delete base[ch.coin];
              const ev = {
                ...ch,
                address: w.address,
                label: w.label,
                fillSummary,
                late,
                at: nowMs,
              };
              const text = formatHlWhaleAlert(ev);
              ev.text = text;
              this.events.unshift(ev);
              alerts.push(ev);
              if (this.settings.alertsEnabled && !late) {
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

          // Liquidation proximity: each level once (liqWarningStep). A position seen for the first time only takes note: one
          // opened with 40x is never further away than that.
          const open = new Set();
          for (const pos of next.positions) {
            const k = `${w.address}:${pos.coin}:${pos.side}`;
            open.add(k);
            if (pos.liqDistPct === null || pos.notionalUSD < minUSD) continue;
            const was = this.warned[k] || { level: null, at: {} };
            const { tell, warned } = liqWarningStep(Math.max(0, pos.liqDistPct), was.level);
            if (warned === null && was.level === null) continue;
            this.warned[k] = { ...was, level: warned };
            const known = seeded && prev.positions.some(p => p.coin === pos.coin && p.side === pos.side);
            if (tell === null || !known || nowMs - (was.at[tell] || 0) < HL_WHALE_DEFAULTS.liqCooldownMs) continue;
            this.warned[k].at = { ...was.at, [tell]: nowMs };
            const urgent = tell <= 2;
            const ev = {
              kind: 'LIQ_NEAR',
              tierPct: tell,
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
          }
          for (const k of Object.keys(this.warned)) if (k.startsWith(`${w.address}:`) && !open.has(k)) delete this.warned[k];

          this.snapshots[w.address] = { ...next, at: askedAt };
        } catch (e) {
          lastError = `${shortAddr(w.address)}:${e?.message || e}`;
          this.log(`HL_WHALE_ERR ${lastError}`);
          // Asked too often: this address is shared with the order-book page, so everything here rests.
          if (e?.status === 429) { this.restUntil = this.now() + HL_WHALE_DEFAULTS.restMs; break; }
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
      saveError: this.saveError,
      settings: { ...this.settings },
      wallets,
      events: this.events.slice(0, 30),
    };
  }
}
