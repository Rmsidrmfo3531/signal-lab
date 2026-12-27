// Real-time Kimchi Premium (Upbit & Bithumb) dashboard tab + on-demand 1h~1y SVG chart + KST quiet-hours/storm settings.
// Mounted inside #kimchi (#kimchiRoot). Polls only while #kimchi is visible.

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtPct = (v, d = 2) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '-';
  return `${n > 0 ? '+' : ''}${n.toFixed(d)}%`;
};
const fmtKrw = v => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '-';
  return '₩' + (n >= 1000 ? Math.round(n).toLocaleString('en-US') : n.toLocaleString('en-US', { maximumFractionDigits: 2 }));
};
const fmtUsd = v => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '-';
  return '$' + (n >= 100 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : n.toLocaleString('en-US', { maximumSignificantDigits: 5 }));
};
const fmtKst = ms => {
  if (!Number.isFinite(Number(ms))) return '-';
  const d = new Date(Number(ms) + 9 * 3600_000);
  return `${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:${String(d.getUTCSeconds()).padStart(2, '0')}`;
};

const state = {
  exchange: 'all',
  search: '',
  includeBlocked: null,
  data: null,
  notify: null,
  selected: null, // { exchange, symbol, span }
  chart: null,
  chartLoading: false,
  loading: false,
  again: false, // something changed while a request was under way
  err: '',
  target: { dir: 'above', pct: '5' }, // what is being typed survives the refresh every ten seconds
  quiet: null, // unsaved quiet hours
  settingsOpen: false,
};

/** Is somebody typing or choosing on the page? Then only the table is renewed. */
const typingIn = root => Boolean(root?.contains?.(document.activeElement) && /^(?:INPUT|SELECT)$/.test(document.activeElement.tagName));

function isKimchiVisible() {
  const sec = document.getElementById('kimchi');
  return Boolean(sec && !sec.hidden);
}

async function apiJson(url, opts) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(data?.error || `HTTP ${res.status}`);
  return data;
}

function renderSvgChart(chart) {
  const pts = Array.isArray(chart?.points) ? chart.points : [];
  if (pts.length < 2) return '<p class="empty-small" style="padding:16px">차트 데이터가 부족합니다.</p>';
  const W = 720, H = 200, padL = 48, padR = 14, padT = 14, padB = 24;
  const cw = W - padL - padR, ch = H - padT - padB;
  const vals = pts.map(p => p.premiumPct);
  let minV = Math.min(...vals, 0), maxV = Math.max(...vals, 0);
  if (maxV - minV < 0.2) { minV -= 0.5; maxV += 0.5; }
  const spanV = maxV - minV;
  minV -= spanV * 0.08; maxV += spanV * 0.08;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t, spanT = Math.max(1, t1 - t0);
  const xOf = t => padL + ((t - t0) / spanT) * cw;
  const yOf = v => padT + (1 - (v - minV) / (maxV - minV)) * ch;
  const zeroY = yOf(0);
  const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.t).toFixed(1)},${yOf(p.premiumPct).toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1];
  const color = last.premiumPct >= 0 ? '#34d399' : '#f87171';
  const yTicks = [maxV, (maxV + minV) / 2, 0, minV].filter((v, i, a) => a.findIndex(x => Math.abs(x - v) < 0.05) === i);

  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;max-height:220px;display:block;background:#071120;border-radius:8px;border:1px solid rgba(148,163,184,0.16)">
    ${yTicks.map(v => {
      const y = yOf(v).toFixed(1);
      const isZero = Math.abs(v) < 0.01;
      return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${isZero ? 'rgba(248,250,252,0.3)' : 'rgba(148,163,184,0.12)'}" stroke-dasharray="${isZero ? '4,3' : '2,3'}"/>
      <text x="${padL - 6}" y="${Number(y) + 3}" text-anchor="end" fill="#94a3b8" font-size="10">${v.toFixed(1)}%</text>`;
    }).join('')}
    <path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/>
    <circle cx="${xOf(last.t).toFixed(1)}" cy="${yOf(last.premiumPct).toFixed(1)}" r="3.5" fill="${color}"/>
    <text x="${padL}" y="${H - 6}" fill="#94a3b8" font-size="10">${esc(fmtKst(t0))}</text>
    <text x="${W - padR}" y="${H - 6}" text-anchor="end" fill="#94a3b8" font-size="10">${esc(fmtKst(t1))}</text>
  </svg>`;
}

function rowsHTML(d, basis, set) {
  const rows = Array.isArray(d?.rows) ? d.rows : [];
  if (!rows.length) return `<tr><td colspan="8" style="padding:18px;text-align:center" class="muted">${state.loading && !d ? '업비트·빗썸 및 해외 시세를 불러오는 중…' : '표시할 종목이 없습니다.'}</td></tr>`;
  return rows.slice(0, 80).map(r => {
    const prem = basis === 'tether' ? r.tetherPremiumPct : r.bankPremiumPct;
    const pColor = prem == null ? '#94a3b8' : prem >= 3 ? '#34d399' : prem <= -1 ? '#f87171' : '#e2e8f0';
    const dColor = r.blocked ? '#f87171' : r.door?.unknown ? '#fbbf24' : r.door ? '#34d399' : '#94a3b8';
    return `<tr style="border-bottom:1px solid rgba(148,163,184,0.08)">
      <td style="padding:6px;font-weight:600">${esc(r.symbol)}</td>
      <td style="padding:6px">${r.exchange === 'upbit' ? '업비트' : '빗썸'}</td>
      <td style="padding:6px;text-align:right;font-weight:700;color:${pColor}">${fmtPct(prem)}</td>
      <td style="padding:6px;text-align:right;color:${(r.jumpPct ?? 0) >= set.spikePct ? '#fbbf24' : '#94a3b8'}">${r.jumpPct != null ? `${r.jumpPct > 0 ? '+' : ''}${r.jumpPct.toFixed(2)}%p` : '-'}</td>
      <td style="padding:6px;text-align:right">${fmtKrw(r.krwPrice)}</td>
      <td style="padding:6px;text-align:right">${fmtUsd(r.globalPrice)} <span class="muted" style="font-size:0.75rem">${esc(r.globalVenue)}</span></td>
      <td style="padding:6px;color:${dColor};font-size:0.8rem">${esc(r.doorLabel)}</td>
      <td style="padding:6px;text-align:center"><button type="button" class="outline-btn small" data-kcoin="${esc(r.exchange)}:${esc(r.symbol)}">차트</button></td>
    </tr>`;
  }).join('');
}

/** After a refresh: the whole page, or only the table while something is being typed or the settings are open. */
function refresh() {
  const root = document.getElementById('kimchiRoot'), body = root?.querySelector?.('#kRows');
  if (!body || !(typingIn(root) || state.settingsOpen)) return render();
  const set = state.data?.settings || { basis: 'bank', spikePct: 3 };
  body.innerHTML = rowsHTML(state.data, set.basis === 'tether' ? 'tether' : 'bank', set);
}

function render() {
  const root = document.getElementById('kimchiRoot');
  if (!root) return;
  const d = state.data;
  const set = d?.settings || { basis: 'bank', spikePct: 3, includeBlocked: false, alertsEnabled: false };
  const basis = set.basis === 'tether' ? 'tether' : 'bank';
  const targets = Array.isArray(d?.targets) ? d.targets : [];
  const qh = state.quiet || state.notify?.quietHours || { enabled: false, from: '23:00', to: '08:00', allowTradeBreakthrough: true };
  const stormOn = state.quiet ? state.quiet.storm : state.notify?.stormBundle !== false;

  const badge = document.getElementById('navKimchiBadge');
  if (badge && d?.usdtPremiumPct != null) {
    badge.textContent = fmtPct(d.usdtPremiumPct, 1);
  }

  const sel = state.selected;
  const chartBox = sel ? `
    <div style="margin:12px 0;padding:12px;border:1px solid rgba(56,189,248,0.3);border-radius:10px;background:rgba(15,23,42,0.75)">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px">
        <strong>📈 ${esc(sel.symbol)} (${sel.exchange === 'upbit' ? '업비트' : '빗썸'}) 김프 차트 · ${basis === 'tether' ? '테더' : '환율'} 기준</strong>
        <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap">
          ${['1h', '6h', '24h', '7d', '30d', '1y'].map(sp => `<button type="button" class="outline-btn small" data-kspan="${sp}" style="${sel.span === sp ? 'border-color:#38bdf8;color:#38bdf8' : ''}">${sp}</button>`).join('')}
          <button type="button" class="outline-btn small" id="kChartClose">닫기 ✕</button>
        </div>
      </div>
      ${state.chartLoading ? '<p class="empty-small" style="padding:12px">과거 김프 캔들을 불러오는 중…</p>' : renderSvgChart(state.chart)}
      ${state.chart?.summary ? `<div class="muted" style="font-size:0.82rem;margin-top:6px">최근 <b>${fmtPct(state.chart.summary.latest)}</b> · 최저 ${fmtPct(state.chart.summary.min)} · 중앙 ${fmtPct(state.chart.summary.median)} · 최고 ${fmtPct(state.chart.summary.max)} (${esc(state.chart.globalVenue || '-')})${state.chart.rateApprox ? ' · ⚠ 과거 환율을 받지 못해 오늘 환율로 계산했습니다' : ''}</div>` : ''}
      <form id="kTargetForm" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:10px">
        <span class="muted" style="font-size:0.82rem">목표 알림:</span>
        <select id="kTargetDir" style="padding:4px 6px"><option value="above">이상 (≥)</option><option value="below" ${state.target.dir === 'below' ? 'selected' : ''}>이하 (≤)</option></select>
        <input id="kTargetPct" type="number" step="0.1" value="${esc(state.target.pct)}" style="width:76px;padding:4px 6px" />
        <span class="muted">%</span>
        <button type="submit" class="outline-btn small">+ 알림 걸기</button>
      </form>
    </div>` : '';

  root.innerHTML = `
    <div style="padding:12px 14px;border:1px solid rgba(255,255,255,0.12);border-radius:12px;background:rgba(255,255,255,0.02)">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
        <div>
          <strong>🌶️ 김프 모니터 (업비트 · 빗썸 vs 해외 현물)</strong>
          <span class="muted" style="font-size:0.82rem;margin-left:8px">
            환율 ${d?.bankRate ? `₩${d.bankRate.toLocaleString('en-US')}` : '-'}${d?.bankTrusted === false ? ' ⚠이상치' : ''}
            · 테더 ${d?.tetherRate ? `₩${d.tetherRate.toLocaleString('en-US')}` : '-'} (${fmtPct(d?.usdtPremiumPct)})
            · 갱신 ${d?.updatedAt ? fmtKst(d.updatedAt) : '-'}
          </span>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
          <button type="button" class="outline-btn small" id="kBasisBank" style="${basis === 'bank' ? 'border-color:#38bdf8;color:#38bdf8' : ''}">환율 기준</button>
          <button type="button" class="outline-btn small" id="kBasisTether" style="${basis === 'tether' ? 'border-color:#38bdf8;color:#38bdf8' : ''}">테더 기준</button>
          <button type="button" class="outline-btn small" id="kRefresh">${state.loading ? '조회 중…' : '↻ 새로고침'}</button>
        </div>
      </div>

      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px;font-size:0.84rem">
        <div style="display:flex;gap:4px">
          ${[['all', '전체'], ['upbit', '업비트'], ['bithumb', '빗썸']].map(([k, lb]) => `<button type="button" class="outline-btn small" data-kex="${k}" style="${state.exchange === k ? 'border-color:#38bdf8;color:#38bdf8' : ''}">${lb}</button>`).join('')}
        </div>
        <input id="kSearch" type="text" placeholder="코인 검색 (예: BTC, WLD)" value="${esc(state.search)}" style="width:165px;padding:4px 8px" />
        <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer">
          <input type="checkbox" id="kIncludeBlocked" ${(state.includeBlocked ?? set.includeBlocked) ? 'checked' : ''} />
          입출금 막힘 포함 (${d?.blockedCount ?? 0}개 제외됨)
        </label>
        <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer">
          <input type="checkbox" id="kAlertsToggle" ${set.alertsEnabled ? 'checked' : ''} />
          텔레그램 김프 급등 알림 (+
          <input type="number" id="kSpikePct" step="0.5" min="0.5" max="50" value="${esc(set.spikePct)}" style="width:54px;padding:2px 4px" />%p)
        </label>
      </div>

      ${state.err ? `<p style="color:#f87171;font-size:0.84rem;margin:6px 0">${esc(state.err)}</p>` : ''}
      ${chartBox}

      ${targets.length ? `<div style="margin:8px 0;display:flex;gap:6px;flex-wrap:wrap;align-items:center;font-size:0.82rem">
        <span class="muted">목표 알림:</span>
        ${targets.map(t => `<span style="padding:2px 8px;border-radius:99px;border:1px solid rgba(56,189,248,0.35);background:rgba(56,189,248,0.08)">${esc(t.symbol)}(${t.exchange === 'upbit' ? '업' : '빗'}) ${t.direction === 'below' ? '≤' : '≥'}${t.pct}% <button type="button" data-kdeltarget="${esc(t.id)}" style="background:none;border:none;color:#f87171;cursor:pointer;padding:0 2px">✕</button></span>`).join('')}
      </div>` : ''}

      <div style="overflow-x:auto">
        <table style="width:100%;border-collapse:collapse;font-size:0.85rem">
          <thead>
            <tr style="border-bottom:1px solid rgba(148,163,184,0.2);text-align:left;color:#94a3b8">
              <th style="padding:6px">코인</th>
              <th style="padding:6px">거래소</th>
              <th style="padding:6px;text-align:right">김프 (${basis === 'tether' ? '테더' : '환율'})</th>
              <th style="padding:6px;text-align:right">1h 평소 대비</th>
              <th style="padding:6px;text-align:right">국내가</th>
              <th style="padding:6px;text-align:right">해외가</th>
              <th style="padding:6px">입출금</th>
              <th style="padding:6px;text-align:center">차트</th>
            </tr>
          </thead>
          <tbody id="kRows">
            ${rowsHTML(d, basis, set)}
          </tbody>
        </table>
      </div>

      <details id="kSettings" ${state.settingsOpen ? 'open' : ''} style="margin-top:12px;padding-top:10px;border-top:1px solid rgba(148,163,184,0.15)">
        <summary style="cursor:pointer;font-size:0.85rem">🌙 텔레그램 KST 조용한 시간 · 폭주 묶음 설정</summary>
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:8px;font-size:0.83rem">
          <label style="display:inline-flex;align-items:center;gap:4px">
            <input type="checkbox" id="kQuietOn" ${qh.enabled ? 'checked' : ''} />
            조용한 시간 (무음)
          </label>
          <input type="time" id="kQuietFrom" value="${esc(qh.from || '23:00')}" style="padding:2px 6px" />
          <span>~</span>
          <input type="time" id="kQuietTo" value="${esc(qh.to || '08:00')}" style="padding:2px 6px" />
          <label style="display:inline-flex;align-items:center;gap:4px">
            <input type="checkbox" id="kQuietBreak" ${qh.allowTradeBreakthrough !== false ? 'checked' : ''} />
            체결·긴급 경고는 소리 유지
          </label>
          <label style="display:inline-flex;align-items:center;gap:4px">
            <input type="checkbox" id="kStormOn" ${stormOn ? 'checked' : ''} />
            급변장 폭주 묶음 발송 (10분 6건+ 1통 요약)
          </label>
          <button type="button" class="outline-btn small" id="kSaveNotify">저장</button>
        </div>
      </details>
    </div>
  `;

  bindEvents(root);
}

function bindEvents(root) {
  root.querySelector('#kRefresh')?.addEventListener('click', () => void loadKimchi(true));
  root.querySelector('#kBasisBank')?.addEventListener('click', () => void updateKimchiSettings({ basis: 'bank' }));
  root.querySelector('#kBasisTether')?.addEventListener('click', () => void updateKimchiSettings({ basis: 'tether' }));
  root.querySelector('#kIncludeBlocked')?.addEventListener('change', e => {
    state.includeBlocked = e.target.checked;
    void loadKimchi(false);
  });
  root.querySelector('#kAlertsToggle')?.addEventListener('change', e => void updateKimchiSettings({ alertsEnabled: e.target.checked }));
  root.querySelector('#kSpikePct')?.addEventListener('change', e => void updateKimchiSettings({ spikePct: Number(e.target.value) }));
  root.querySelector('#kSearch')?.addEventListener('input', e => {
    state.search = e.target.value;
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => void loadKimchi(false), 250);
  });
  root.querySelector('#kTargetDir')?.addEventListener('change', e => { state.target.dir = e.target.value; });
  root.querySelector('#kTargetPct')?.addEventListener('input', e => { state.target.pct = e.target.value; });
  root.querySelector('#kSettings')?.addEventListener('toggle', e => {
    state.settingsOpen = e.target.open;
    if (!state.settingsOpen) state.quiet = null;
  });
  root.querySelector('#kSettings')?.addEventListener('input', () => {
    state.quiet = {
      enabled: Boolean(root.querySelector('#kQuietOn')?.checked),
      from: root.querySelector('#kQuietFrom')?.value || '23:00',
      to: root.querySelector('#kQuietTo')?.value || '08:00',
      allowTradeBreakthrough: Boolean(root.querySelector('#kQuietBreak')?.checked),
      storm: Boolean(root.querySelector('#kStormOn')?.checked),
    };
  });
  for (const btn of root.querySelectorAll('[data-kex]')) {
    btn.addEventListener('click', () => {
      state.exchange = btn.dataset.kex;
      void loadKimchi(false);
    });
  }
  // On the table itself: its rows are renewed without the rest of the page.
  root.querySelector('#kRows')?.addEventListener('click', e => {
    const btn = e.target.closest?.('[data-kcoin]');
    if (!btn) return;
    const [exchange, symbol] = btn.dataset.kcoin.split(':');
    state.selected = { exchange, symbol, span: state.selected?.span || '24h' };
    void loadChart();
  });
  for (const btn of root.querySelectorAll('[data-kspan]')) {
    btn.addEventListener('click', () => {
      if (!state.selected) return;
      state.selected.span = btn.dataset.kspan;
      void loadChart();
    });
  }
  root.querySelector('#kChartClose')?.addEventListener('click', () => {
    state.selected = null; state.chart = null; render();
  });
  root.querySelector('#kTargetForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    if (!state.selected) return;
    const direction = root.querySelector('#kTargetDir')?.value || 'above';
    const pct = Number(root.querySelector('#kTargetPct')?.value);
    try {
      await apiJson('/api/kimchi/targets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add', exchange: state.selected.exchange, symbol: state.selected.symbol, direction, pct }),
      });
      await loadKimchi(false);
    } catch (err) {
      state.err = err.message; render();
    }
  });
  for (const btn of root.querySelectorAll('[data-kdeltarget]')) {
    btn.addEventListener('click', async () => {
      try {
        await apiJson('/api/kimchi/targets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'remove', id: btn.dataset.kdeltarget }),
        });
        await loadKimchi(false);
      } catch {}
    });
  }
  root.querySelector('#kSaveNotify')?.addEventListener('click', async () => {
    try {
      const quietHours = {
        enabled: Boolean(root.querySelector('#kQuietOn')?.checked),
        from: root.querySelector('#kQuietFrom')?.value || '23:00',
        to: root.querySelector('#kQuietTo')?.value || '08:00',
        allowTradeBreakthrough: Boolean(root.querySelector('#kQuietBreak')?.checked),
      };
      const stormBundle = Boolean(root.querySelector('#kStormOn')?.checked);
      state.notify = await apiJson('/api/notifications/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quietHours, stormBundle }),
      });
      state.quiet = null;
      state.err = '';
      render();
    } catch (err) {
      state.err = err.message; render();
    }
  });
}

async function updateKimchiSettings(patch) {
  try {
    const res = await apiJson('/api/kimchi/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res?.view) state.data = res.view;
    state.err = '';
    render();
    if (state.selected) void loadChart();
  } catch (err) {
    state.err = err.message; render();
  }
}

async function loadChart() {
  if (!state.selected) return;
  state.chartLoading = true;
  render();
  const asked = state.chartAsked = (state.chartAsked || 0) + 1;
  try {
    const { exchange, symbol, span } = state.selected;
    const basis = state.data?.settings?.basis || 'bank';
    const chart = await apiJson(`/api/kimchi/history?exchange=${encodeURIComponent(exchange)}&symbol=${encodeURIComponent(symbol)}&span=${encodeURIComponent(span)}&basis=${encodeURIComponent(basis)}`);
    // An answer that was overtaken by a later click is not shown under the later one's name.
    if (asked !== state.chartAsked) return;
    state.chart = chart;
    state.err = '';
  } catch (err) {
    if (asked !== state.chartAsked) return;
    state.chart = null;
    state.err = `차트 로드 실패: ${err.message}`;
  } finally {
    if (asked === state.chartAsked) { state.chartLoading = false; render(); }
  }
}

async function loadKimchi(force = false) {
  if (state.loading) { state.again = true; return; }
  state.loading = true;
  if (!state.data) render();
  try {
    const params = new URLSearchParams({ exchange: state.exchange, search: state.search });
    if (state.includeBlocked !== null) params.set('includeBlocked', state.includeBlocked ? '1' : '0');
    if (force) params.set('force', '1');
    const [kData, nData] = await Promise.all([
      apiJson(`/api/kimchi?${params.toString()}`),
      state.notify ? Promise.resolve(state.notify) : apiJson('/api/notifications/settings').catch(() => null),
    ]);
    state.data = kData;
    if (nData) state.notify = nData;
    state.err = '';
  } catch (err) {
    state.err = `시세 조회 오류: ${err.message}`;
  } finally {
    state.loading = false;
    refresh();
    if (state.again) { state.again = false; void loadKimchi(false); }
  }
}

function tick() {
  if (isKimchiVisible() && !document.hidden) void loadKimchi(false);
}

window.addEventListener('hashchange', tick);
setInterval(tick, 10_000);
tick();
