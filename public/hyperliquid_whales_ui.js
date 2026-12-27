// Keyless Hyperliquid (하리) whale position, TWAP fill & liquidation-proximity panel.
// Mounted inside #orderflow (#hyperliquidWhalesRoot). Polls only while #orderflow is visible.

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtUsd = v => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '-';
  const a = Math.abs(n), sg = n < 0 ? '-' : '';
  if (a >= 1e6) return `${sg}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${sg}$${(a / 1e3).toFixed(1)}K`;
  return `${sg}$${a.toFixed(0)}`;
};
const fmtPx = v => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? `$${n >= 100 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : n.toLocaleString('en-US', { maximumSignificantDigits: 5 })}` : '-';
};
const shortAddr = a => (String(a || '').length <= 12 ? String(a || '') : `${a.slice(0, 6)}…${a.slice(-4)}`);
const fmtKst = ms => {
  if (!Number.isFinite(Number(ms))) return '-';
  const d = new Date(Number(ms) + 9 * 3600_000);
  return `${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};

const st = { data: null, loading: false, err: '', open: true, draft: { address: '', label: '', minUSD: null } };
/** While an address is being typed or pasted the page is not drawn anew under it. */
const typingIn = root => Boolean(root?.contains?.(document.activeElement) && document.activeElement.tagName === 'INPUT');

function isOrderflowVisible() {
  const sec = document.getElementById('orderflow');
  return Boolean(sec && !sec.hidden);
}

async function apiJson(url, opts) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(data?.error || `HTTP ${res.status}`);
  return data;
}

function render(force = true) {
  const root = document.getElementById('hyperliquidWhalesRoot');
  if (!root || (!force && typingIn(root))) return;
  const d = st.data;
  const set = d?.settings || { alertsEnabled: false, minUSD: 50_000 };
  const wallets = Array.isArray(d?.wallets) ? d.wallets : [];
  const events = Array.isArray(d?.events) ? d.events : [];

  root.innerHTML = `
    <details id="hlWhaleBox" ${st.open ? 'open' : ''} style="margin:12px 0;padding:12px 14px;border:1px solid rgba(56,189,248,0.22);border-radius:12px;background:rgba(4,11,24,0.7)">
      <summary style="cursor:pointer;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
        <span><strong>🐋 Hyperliquid (하리) 고래 포지션 · 청산 근접 추적</strong> <span class="muted" style="font-size:0.82rem">추적 지갑 ${wallets.length}개 · 갱신 ${d?.updatedAt ? fmtKst(d.updatedAt) : '-'}</span></span>
      </summary>
      <div style="margin-top:10px">
        <form id="hlWhaleAddForm" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px;font-size:0.83rem">
          <input id="hlAddr" type="text" placeholder="0x... Hyperliquid 지갑 주소" value="${esc(st.draft.address)}" style="min-width:240px;flex:1;padding:4px 8px" autocomplete="off" />
          <input id="hlLabel" type="text" placeholder="별칭 (예: 고래A)" value="${esc(st.draft.label)}" style="width:130px;padding:4px 8px" autocomplete="off" />
          <input id="hlMinUsd" type="number" min="1000" step="10000" placeholder="최소USD" value="${esc(st.draft.minUSD ?? set.minUSD)}" style="width:95px;padding:4px 6px" />
          <button type="submit" class="outline-btn small">+ 지갑 추가</button>
          <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;margin-left:6px">
            <input type="checkbox" id="hlAlertsOn" ${set.alertsEnabled ? 'checked' : ''} />
            텔레그램 알림 (청산 ≤2% 야간 돌파)
          </label>
          <button type="button" class="outline-btn small" id="hlPollNow">${st.loading ? '조회 중…' : '↻ 지금 조회'}</button>
        </form>

        ${st.err ? `<p style="color:#f87171;font-size:0.82rem;margin:4px 0">${esc(st.err)}</p>` : ''}

        ${wallets.length ? wallets.map(w => `
          <div style="margin-bottom:10px;padding:10px;border:1px solid rgba(148,163,184,0.16);border-radius:8px;background:rgba(15,23,42,0.55)">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:6px">
              <div>
                <strong>${esc(w.label)}</strong>
                <code style="font-size:0.78rem;margin-left:6px;color:#94a3b8">${esc(shortAddr(w.address))}</code>
                <span class="muted" style="font-size:0.82rem;margin-left:8px">자산 ${fmtUsd(w.accountValue)} · 포지션 합계 ${fmtUsd(w.totalNtlPos)}</span>
              </div>
              <button type="button" class="outline-btn small" data-hldel="${esc(w.address)}" style="color:#f87171">삭제</button>
            </div>
            ${w.positions?.length ? `<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:0.82rem">
              <thead><tr style="color:#94a3b8;border-bottom:1px solid rgba(148,163,184,0.15);text-align:left">
                <th style="padding:4px">코인</th><th style="padding:4px">방향</th><th style="padding:4px;text-align:right">규모</th>
                <th style="padding:4px;text-align:right">진입가</th><th style="padding:4px;text-align:right">현재가</th>
                <th style="padding:4px;text-align:right">미실현 손익</th><th style="padding:4px;text-align:right">청산가 (거리)</th>
              </tr></thead>
              <tbody>
                ${w.positions.map(p => {
                  const sideColor = p.side === 'LONG' ? '#34d399' : '#f87171';
                  const pnlColor = p.unrealizedPnl >= 0 ? '#34d399' : '#f87171';
                  const liqColor = p.liqDistPct != null && p.liqDistPct <= 2 ? '#f87171' : p.liqDistPct != null && p.liqDistPct <= 5 ? '#fbbf24' : '#94a3b8';
                  return `<tr style="border-bottom:1px solid rgba(148,163,184,0.08)">
                    <td style="padding:4px;font-weight:600">${esc(p.coin)}${p.leverage ? ` <span class="muted">${p.leverage}x</span>` : ''}</td>
                    <td style="padding:4px;color:${sideColor};font-weight:600">${p.side}</td>
                    <td style="padding:4px;text-align:right">${fmtUsd(p.notionalUSD)}</td>
                    <td style="padding:4px;text-align:right">${fmtPx(p.entryPx)}</td>
                    <td style="padding:4px;text-align:right">${fmtPx(p.markPx)}</td>
                    <td style="padding:4px;text-align:right;color:${pnlColor}">${fmtUsd(p.unrealizedPnl)}${p.roePct != null ? ` (${p.roePct > 0 ? '+' : ''}${p.roePct.toFixed(1)}%)` : ''}</td>
                    <td style="padding:4px;text-align:right;color:${liqColor}">${fmtPx(p.liquidationPx)} ${p.liqDistPct != null ? `(${p.liqDistPct.toFixed(1)}%)` : ''}</td>
                  </tr>`;
                }).join('')}
              </tbody>
            </table></div>` : '<p class="empty-small" style="margin:4px 0">열린 무기한 선물 포지션이 없습니다.</p>'}
          </div>
        `).join('') : '<p class="empty-small">추적 중인 Hyperliquid 지갑이 없습니다. 위 입력창에 <code>0x...</code> 주소를 등록하면 API 키 없이 포지션 변동·TWAP 체결·청산 근접(≤5%/≤2%)을 추적합니다.</p>'}

        ${events.length ? `<div style="margin-top:8px;font-size:0.81rem">
          <div class="muted" style="margin-bottom:4px">최근 변동 · 경고</div>
          ${events.slice(0, 8).map(ev => `<div style="padding:3px 0;border-bottom:1px solid rgba(148,163,184,0.08)">
            <span class="muted">${fmtKst(ev.at)}</span> · <b>${esc(ev.label || shortAddr(ev.address))}</b> · ${esc(ev.coin)} ${esc(ev.kind === 'LIQ_NEAR' ? `청산 근접 ${ev.liqDistPct?.toFixed(2)}%` : `${ev.kind} ${fmtUsd(ev.deltaUSD)}`)}
          </div>`).join('')}
        </div>` : ''}
      </div>
    </details>
  `;

  root.querySelector('#hlWhaleBox')?.addEventListener('toggle', e => { st.open = e.target.open; });
  for (const [id, key] of [['#hlAddr', 'address'], ['#hlLabel', 'label'], ['#hlMinUsd', 'minUSD']]) root.querySelector(id)?.addEventListener('input', e => { st.draft[key] = e.target.value; });
  root.querySelector('#hlWhaleAddForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const address = root.querySelector('#hlAddr')?.value || '';
    const label = root.querySelector('#hlLabel')?.value || '';
    const minUSD = Number(root.querySelector('#hlMinUsd')?.value) || undefined;
    try {
      const res = await apiJson('/api/hyperliquid-whales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add_wallet', address, label, minUSD }),
      });
      st.draft = { address: '', label: '', minUSD: null };
      st.data = res.view; st.err = ''; render();
    } catch (err) {
      st.err = err.message; render();
    }
  });
  root.querySelector('#hlAlertsOn')?.addEventListener('change', async e => {
    try {
      const res = await apiJson('/api/hyperliquid-whales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'settings', alertsEnabled: e.target.checked }),
      });
      st.data = res.view; st.err = ''; render();
    } catch (err) {
      st.err = err.message; render();
    }
  });
  root.querySelector('#hlPollNow')?.addEventListener('click', () => void loadWhales(true));
  for (const btn of root.querySelectorAll('[data-hldel]')) {
    btn.addEventListener('click', async () => {
      try {
        const res = await apiJson('/api/hyperliquid-whales', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'remove_wallet', address: btn.dataset.hldel }),
        });
        st.data = res.view; st.err = ''; render();
      } catch (err) {
        st.err = err.message; render();
      }
    });
  }
}

async function loadWhales(force = false) {
  if (st.loading) return;
  st.loading = true;
  if (!st.data) render();
  try {
    st.data = await apiJson(`/api/hyperliquid-whales${force ? '?force=1' : ''}`);
    st.err = '';
  } catch (err) {
    st.err = err.message;
  } finally {
    st.loading = false;
    render(false);
  }
}

function tick() {
  if (isOrderflowVisible() && !document.hidden) void loadWhales(false);
}

window.addEventListener('hashchange', tick);
setInterval(tick, 20_000);
tick();
