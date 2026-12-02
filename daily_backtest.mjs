// Daily automated backtest & parameter drift check for LIVE TRADER_LADDER scalp (user 2026-12-02).
// Runs once per KST day at 03:30 KST, replays recent 7d/14d signals on real BingX 5m candles,
// persists the report for the dashboard, and posts a Korean digest to the Crime Radar Telegram channel.
import fs from 'node:fs';
import path from 'node:path';

const KST_MS = 9 * 3600_000;
export const DAILY_BACKTEST_FILE = 'daily-backtest-state.json';

export function kstParts(ts = Date.now()) {
  const d = new Date(Number(ts) + KST_MS);
  return {
    day: d.toISOString().slice(0, 10),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  };
}

export function sessionOfTs(ts) {
  const { hour } = kstParts(ts);
  if (hour >= 17 && hour < 23) return 'EUROPE';
  if (hour >= 9 && hour < 17) return 'ASIA';
  return 'US';
}

function toBingxSym(sym) {
  const x = String(sym || '').replace(/[-_\s]/g, '').toUpperCase();
  return x.endsWith('USDT') ? `${x.slice(0, -4)}-USDT` : sym;
}

export async function fetchBingx5mBars(symbol, startMs, endMs, { fetchFn = globalThis.fetch, timeoutMs = 6000 } = {}) {
  if (typeof fetchFn !== 'function') return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  timer.unref?.();
  try {
    const url = `https://open-api.bingx.com/openApi/swap/v3/quote/klines?symbol=${encodeURIComponent(toBingxSym(symbol))}&interval=5m&startTime=${Math.floor(startMs)}&endTime=${Math.floor(endMs)}&limit=200`;
    const r = await fetchFn(url, { signal: ctrl.signal });
    if (!r?.ok) return null;
    const j = await r.json();
    if (!Array.isArray(j?.data) || !j.data.length) return null;
    return j.data
      .map(b => ({ t: Number(b.time), o: Number(b.open), h: Number(b.high), l: Number(b.low), c: Number(b.close) }))
      .filter(b => Number.isFinite(b.t) && Number.isFinite(b.c) && b.c > 0)
      .sort((a, b) => a.t - b.t);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Load and deduplicate recent MOVE_REVERSAL signals (score >= minScore) from disk jsonl logs. */
export function loadRecentScalpSignals(directory, {
  lookbackDays = 14,
  minScore = 70,
  now = Date.now(),
  cooldownMs = 60 * 60_000,
  maxSignals = 350,
} = {}) {
  if (!directory || !fs.existsSync(directory)) return [];
  const cutoff = now - lookbackDays * 86400_000;
  const files = ['scalp-signals.jsonl', 'scalp-signals-live.jsonl']
    .map(f => path.join(directory, f))
    .filter(p => fs.existsSync(p));
  const raw = [];
  for (const file of files) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const j = JSON.parse(line);
        if (j?.kind === 'MOVE_REVERSAL' && (Number(j.score?.score) || 0) >= minScore && Number(j.plan?.entry) > 0 && Number(j.at) >= cutoff && Number(j.at) <= now - 30 * 60_000) {
          raw.push(j);
        }
      } catch {}
    }
  }
  raw.sort((a, b) => a.at - b.at);
  const lastAt = new Map();
  const out = [];
  for (const s of raw) {
    const prev = lastAt.get(s.symbol) || 0;
    if (s.at - prev < cooldownMs) continue;
    lastAt.set(s.symbol, s.at);
    out.push(s);
  }
  return out.length > maxSignals ? out.slice(-maxSignals) : out;
}

/** Pure TRADER_LADDER [2,2,4,6] + Strategy E + 3rd/4th adverse delay replay on 5m bars ($100 normalized budget). */
export function simulateLadderReplay(sig, bars, {
  tpNetPct = 0.8,
  partialPct = 30,
  trailPct = 0.5,
  euMult = 1.0,
  runnerMaxMin = 120,
  maxHoldMin = 360,
  delay34 = true,
  units = [2, 2, 4, 6],
  spacingMinPct = 3.0,
} = {}) {
  const dir = sig?.direction === 'LONG' ? 1 : sig?.direction === 'SHORT' ? -1 : 0;
  const entry = Number(sig?.plan?.entry);
  if (!dir || !(entry > 0) || !Array.isArray(bars) || !bars.length) return null;
  const lev = Math.min(10, Math.max(5, Number(sig.plan?.leverage) || 10));
  const spacingCap = (0.45 * 75) / lev;
  const spacingPct = Math.min(spacingCap, Math.max(spacingMinPct, Number(sig.plan?.spacingPct) || 0));
  const sess = sessionOfTs(sig.at);
  const totalBudget = 100 * (sess === 'EUROPE' ? euMult : 1.0);
  const totalU = units.reduce((a, b) => a + b, 0) || 14;
  const unitM = totalBudget / totalU;
  const fee = 0.0006, reserve = 0.0004;

  let filled = 1, margin = units[0] * unitM, qty = (margin * lev) / entry, avg = entry, lastFill = entry;
  const startT = Number(sig.at) || 0;
  const nextAddPrice = () => dir === 1 ? lastFill * (1 - spacingPct / 100) : lastFill * (1 + spacingPct / 100);
  const tpPrice = () => avg * (1 + dir * (fee + reserve + tpNetPct / 100)) / (1 - dir * fee);
  const flPrice = () => avg * (1 - dir * (0.75 / lev));

  const future = bars.filter(b => b.t >= startT - 60_000);
  if (!future.length) return null;

  let runner = null, realizedNet = 0;
  for (const b of future) {
    const heldMin = (b.t - startT) / 60_000;
    const adv = dir === 1 ? b.l : b.h;
    const fav = dir === 1 ? b.h : b.l;

    if (runner) {
      if (dir === 1 ? b.h > runner.peak : b.l < runner.peak) runner.peak = dir === 1 ? b.h : b.l;
      const trailStop = dir === 1 ? runner.peak * (1 - trailPct / 100) : runner.peak * (1 + trailPct / 100);
      const stopPx = dir === 1 ? Math.max(runner.be, trailStop) : Math.min(runner.be, trailStop);
      if (dir === 1 ? b.l <= stopPx : b.h >= stopPx) {
        const net2 = dir * (stopPx - avg) * runner.qty - (avg + stopPx) * runner.qty * fee;
        return { at: startT, symbol: sig.symbol, reason: stopPx === runner.be ? 'RUNNER_BE' : 'RUNNER_TRAIL', net: realizedNet + net2, filled, sess };
      }
      if ((b.t - runner.at) / 60_000 >= runnerMaxMin) {
        const net2 = dir * (b.c - avg) * runner.qty - (avg + b.c) * runner.qty * fee;
        return { at: startT, symbol: sig.symbol, reason: 'RUNNER_TIME', net: realizedNet + net2, filled, sess };
      }
      continue;
    }

    const rng = Math.max(1e-12, b.h - b.l), rngPct = (rng / b.o) * 100;
    const advBody = dir === 1 ? (b.o - b.c) / rng : (b.c - b.o) / rng;
    while (filled < units.length) {
      const np = nextAddPrice();
      if (!(dir === 1 ? adv <= np : adv >= np)) break;
      if (delay34 && filled >= 2 && rngPct >= 0.5 && advBody > 0.65) break;
      const fillPx = (delay34 && filled >= 2 && (dir === 1 ? b.c < np : b.c > np)) ? b.c : np;
      const addM = units[filled] * unitM;
      const addQ = (addM * lev) / fillPx;
      avg = (avg * qty + fillPx * addQ) / (qty + addQ);
      qty += addQ; margin += addM; lastFill = fillPx; filled++;
    }

    const fl = flPrice();
    if (dir === 1 ? adv <= fl : adv >= fl) {
      return { at: startT, symbol: sig.symbol, reason: 'FINAL_LINE', net: dir * (fl - avg) * qty - (avg + fl) * qty * fee, filled, sess };
    }

    const tp = tpPrice();
    if (dir === 1 ? fav >= tp : fav <= tp) {
      if (partialPct > 0 && partialPct < 100) {
        const q1 = qty * (partialPct / 100), q2 = qty - q1;
        realizedNet = dir * (tp - avg) * q1 - (avg + tp) * q1 * fee;
        const be = avg * (1 + dir * (2 * fee + 0.0002));
        runner = { qty: q2, be, peak: fav, at: b.t };
        continue;
      }
      return { at: startT, symbol: sig.symbol, reason: 'TP', net: dir * (tp - avg) * qty - (avg + tp) * qty * fee, filled, sess };
    }

    if (heldMin >= maxHoldMin) {
      return { at: startT, symbol: sig.symbol, reason: 'TIME', net: dir * (b.c - avg) * qty - (avg + b.c) * qty * fee, filled, sess };
    }
  }

  const last = future.at(-1);
  if (runner) {
    const net2 = dir * (last.c - avg) * runner.qty - (avg + last.c) * runner.qty * fee;
    return { at: startT, symbol: sig.symbol, reason: 'END', net: realizedNet + net2, filled, sess };
  }
  return { at: startT, symbol: sig.symbol, reason: 'END', net: dir * (last.c - avg) * qty - (avg + last.c) * qty * fee, filled, sess };
}

export function summarizeReplay(rows = []) {
  const trades = rows.length;
  const wins = rows.filter(r => r.net > 0);
  const losses = rows.filter(r => r.net <= 0);
  const finalLines = rows.filter(r => r.reason === 'FINAL_LINE').length;
  const netUSD = +rows.reduce((s, r) => s + r.net, 0).toFixed(2);
  const grossWin = wins.reduce((s, r) => s + r.net, 0);
  const grossLoss = Math.abs(losses.reduce((s, r) => s + r.net, 0));
  const maxLossUSD = +rows.reduce((m, r) => Math.min(m, r.net), 0).toFixed(2);
  const winRatePct = trades ? +(wins.length / trades * 100).toFixed(1) : 0;
  const avgUSD = trades ? +(netUSD / trades).toFixed(2) : 0;
  const profitFactor = grossLoss > 0 ? +(grossWin / grossLoss).toFixed(2) : (wins.length > 0 ? 99.9 : 0);
  const bySession = {};
  for (const s of ['ASIA', 'EUROPE', 'US']) {
    const sub = rows.filter(r => r.sess === s);
    const sw = sub.filter(r => r.net > 0).length;
    bySession[s] = {
      trades: sub.length,
      winRatePct: sub.length ? +(sw / sub.length * 100).toFixed(1) : 0,
      netUSD: +sub.reduce((a, r) => a + r.net, 0).toFixed(2),
    };
  }
  return { trades, wins: wins.length, losses: losses.length, winRatePct, finalLines, netUSD, avgUSD, maxLossUSD, profitFactor, bySession };
}

export function formatDailyBacktestTelegram(report) {
  if (!report) return '';
  const cur = report.current || {};
  const w7 = report.window7d || {};
  const warns = Array.isArray(report.warnings) ? report.warnings : [];
  const headIcon = warns.length ? '⚠️' : '📊';
  const pfTxt = v => v >= 99 ? '∞' : Number(v || 0).toFixed(2);
  const sgn = v => `${Number(v) >= 0 ? '+' : '−'}$${Math.abs(Number(v) || 0).toFixed(2)}`;
  const cfg = report.liveConfig || {};
  const lines = [
    `${headIcon} [일일 자동 백테스트] ${report.dayKst || ''}`,
    '━━━━━━━━━━━━━━━━━━',
    `• 현재 실계좌 설정: TP ${cfg.tpNetPct ?? 0.8}% · ${cfg.partialPct ?? 30}% 반익절 · ${cfg.trailPct ?? 0.5}% 트레일 · 유럽 ${cfg.euMult ?? 1.0}x`,
    `• 최근 14일 (${cur.trades ?? 0}건): 승률 ${cur.winRatePct ?? 0}% · PF ${pfTxt(cur.profitFactor)} · 마지막선 ${cur.finalLines ?? 0}건 · 순손익 ${sgn(cur.netUSD)}`,
    `• 최근 7일 (${w7.trades ?? 0}건): 승률 ${w7.winRatePct ?? 0}% · PF ${pfTxt(w7.profitFactor)} · 마지막선 ${w7.finalLines ?? 0}건 · 순손익 ${sgn(w7.netUSD)}`,
  ];
  if (cur.bySession) {
    const s = cur.bySession;
    lines.push(`• 세션별(14일): 아시아 ${s.ASIA?.winRatePct ?? 0}%(${sgn(s.ASIA?.netUSD)}) · 유럽 ${s.EUROPE?.winRatePct ?? 0}%(${sgn(s.EUROPE?.netUSD)}) · 미국 ${s.US?.winRatePct ?? 0}%(${sgn(s.US?.netUSD)})`);
  }
  if (Array.isArray(report.alternatives) && report.alternatives.length) {
    lines.push('• 대안 비교 (14일 · $100/건 정규화):');
    for (const alt of report.alternatives) {
      lines.push(`  - ${alt.label}: 승률 ${alt.winRatePct}% · PF ${pfTxt(alt.profitFactor)} · ${sgn(alt.netUSD)}`);
    }
  }
  lines.push(warns.length
    ? `• 점검 경보: ${warns.join(' / ')}`
    : '• 상태: 정상 (현재 실계좌 설정이 최적권 유지 중 · 자동 변경 없음)');
  return lines.join('\n');
}

function readJsonSafe(file, fallback) {
  try { if (file && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  return fallback;
}

export class DailyBacktestScheduler {
  constructor({
    directory = null,
    getLiveConfig = () => ({ tpNetPct: 0.8, partialPct: 30, trailPct: 0.5, euMult: 1.0, delay34: true }),
    fetchBars = fetchBingx5mBars,
    sendText = async () => {},
    runHourKst = 3,
    runMinuteKst = 30,
    now = () => Date.now(),
    log = () => {},
  } = {}) {
    this.directory = directory;
    this.file = directory ? path.join(directory, DAILY_BACKTEST_FILE) : null;
    this.getLiveConfig = getLiveConfig;
    this.fetchBars = fetchBars;
    this.sendText = sendText;
    this.runHourKst = runHourKst;
    this.runMinuteKst = runMinuteKst;
    this.now = now;
    this.log = log;
    this.running = false;
    this.state = readJsonSafe(this.file, { lastRunDayKst: null, lastReport: null });
  }

  #save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
      fs.renameSync(tmp, this.file);
    } catch {}
  }

  status() {
    return {
      running: this.running,
      scheduleKst: `${String(this.runHourKst).padStart(2, '0')}:${String(this.runMinuteKst).padStart(2, '0')} KST`,
      lastRunDayKst: this.state.lastRunDayKst || null,
      lastReport: this.state.lastReport || null,
    };
  }

  shouldRunNow(ts = this.now()) {
    const p = kstParts(ts);
    if (this.state.lastRunDayKst === p.day) return false;
    const curMin = p.hour * 60 + p.minute;
    const targetMin = this.runHourKst * 60 + this.runMinuteKst;
    return curMin >= targetMin;
  }

  async tick() {
    if (this.running || !this.shouldRunNow()) return null;
    return this.runNow({ notify: true });
  }

  async runNow({ notify = true, signals = null } = {}) {
    if (this.running) return { ok: false, reason: 'ALREADY_RUNNING' };
    this.running = true;
    const tNow = this.now();
    const { day } = kstParts(tNow);
    try {
      const sigs = Array.isArray(signals) ? signals : loadRecentScalpSignals(this.directory, { lookbackDays: 14, minScore: 70, now: tNow });
      const cfg = this.getLiveConfig() || { tpNetPct: 0.8, partialPct: 30, trailPct: 0.5, euMult: 1.0, delay34: true };
      const liveConfig = {
        tpNetPct: Number(cfg.tpNetPct) || 0.8,
        partialPct: Number(cfg.partialPct) || 30,
        trailPct: Number(cfg.trailPct) || 0.5,
        euMult: Number(cfg.euMult) || 1.0,
        delay34: cfg.delay34 !== false,
      };

      const dataset = [];
      let idx = 0;
      const conc = 5;
      await Promise.all(Array.from({ length: conc }, async () => {
        while (idx < sigs.length) {
          const s = sigs[idx++];
          const bars = await this.fetchBars(s.symbol, s.at - 5 * 60_000, s.at + 6.5 * 3600_000);
          if (bars && bars.length) dataset.push({ s, bars });
        }
      }));

      const curRows = dataset.map(({ s, bars }) => simulateLadderReplay(s, bars, liveConfig)).filter(Boolean);
      const cutoff7d = tNow - 7 * 86400_000;
      const cur7dRows = curRows.filter(r => r.at >= cutoff7d);
      const current = summarizeReplay(curRows);
      const window7d = summarizeReplay(cur7dRows);

      const altSpecs = [
        { label: '보수형 (TP 0.6% · 50% · 0.8%)', tpNetPct: 0.6, partialPct: 50, trailPct: 0.8, euMult: 1.0, delay34: true },
        { label: '확장형 (TP 1.0% · 30% · 0.5%)', tpNetPct: 1.0, partialPct: 30, trailPct: 0.5, euMult: 1.0, delay34: true },
        { label: '유럽축소 (유럽 0.5x)', ...liveConfig, euMult: 0.5 },
      ];
      const alternatives = altSpecs.map(spec => ({
        label: spec.label,
        ...summarizeReplay(dataset.map(({ s, bars }) => simulateLadderReplay(s, bars, spec)).filter(Boolean)),
      }));

      const warnings = [];
      if (window7d.trades >= 10 && window7d.winRatePct < 90) warnings.push(`최근 7일 승률 하락 (${window7d.winRatePct}%)`);
      if (window7d.trades >= 10 && window7d.profitFactor < 2.0) warnings.push(`최근 7일 PF 저하 (${window7d.profitFactor})`);
      for (const alt of alternatives) {
        if (current.trades >= 20 && current.netUSD > 0 && alt.netUSD >= current.netUSD * 1.25 && alt.finalLines <= current.finalLines) {
          warnings.push(`${alt.label}이 현행 대비 +${Math.round((alt.netUSD / current.netUSD - 1) * 100)}% 우세`);
        }
      }

      const report = {
        ok: true,
        at: tNow,
        dayKst: day,
        signalsLoaded: sigs.length,
        replayed: dataset.length,
        liveConfig,
        current,
        window7d,
        alternatives,
        warnings,
      };
      this.state.lastRunDayKst = day;
      this.state.lastReport = report;
      this.#save();
      this.log(`DAILY_BACKTEST ${day} n=${current.trades} WR=${current.winRatePct}% PF=${current.profitFactor} net=$${current.netUSD}`);

      if (notify && current.trades > 0) {
        try { await this.sendText(formatDailyBacktestTelegram(report)); } catch (e) { this.log(`SEND_FAILED ${e?.message || e}`); }
      }
      return report;
    } finally {
      this.running = false;
    }
  }
}
