const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function renderTradeAdvice(adv) {
  if (!adv) return '';
  if (!adv.ok) {
    return `<p class="muted">⚠️ ${esc(adv.message || adv.error || '종목 조회 실패')}</p>`;
  }
  const m = adv.market;
  const p = adv.plan;
  const badgeCls = adv.direction === 'LONG' ? 'ok' : 'danger';
  const availNote = p.availableUSD != null
    ? `실계좌 가용 $${Math.round(p.availableUSD).toLocaleString()}의 ${p.budgetPct}% → 총 증거금 $${p.totalMarginUSD.toLocaleString()}`
    : `예시 증거금 총 $${p.totalMarginUSD.toLocaleString()}`;
  const tiersHtml = p.tiers.map(t => `
    <tr>
      <td><strong>${esc(t.step)}</strong> (${t.weightPct}%)</td>
      <td><b>$${esc(t.price)}</b></td>
      <td>$${t.marginUSD.toLocaleString()}</td>
      <td>약 ${esc(t.qty)}</td>
      <td class="muted">${esc(t.basis)}</td>
    </tr>`).join('');
  const tpHtml = p.targets.map(tp => `
    <li><strong>${esc(tp.label)}</strong>: <b>$${esc(tp.price)}</b> <span class="muted">(+${tp.roePct}% ROE · 약 +$${tp.estProfitUSD.toLocaleString()})</span></li>`).join('');
  const structItems = [adv.trendStructure?.h4, adv.trendStructure?.h1]
    .filter(s => s && s.state !== 'NEUTRAL' && s.detail)
    .map(s => `<div style="font-size:0.86rem;margin-top:4px">${esc(s.label)} — <span class="muted">${esc(s.detail)}</span></div>`)
    .join('');
  return `
    <div class="advisor-result" style="margin-top:12px;padding:12px;border:1px solid rgba(255,255,255,0.12);border-radius:10px;background:rgba(255,255,255,0.03)">
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:8px">
        <strong style="font-size:1.05rem">${esc(adv.symbol)}</strong>
        <span class="badge ${badgeCls}">${esc(adv.stanceLabel)}</span>
        <span class="muted">현재가 <b>$${esc(m.price)}</b> (24h ${m.chg24hPct >= 0 ? '+' : ''}${m.chg24hPct}%) · OI $${(m.oiUSD / 1e6).toFixed(2)}M (${m.oiVolRatioPct}%) · 펀딩 ${m.fundingPct >= 0 ? '+' : ''}${m.fundingPct}%</span>
      </div>
      <div class="muted" style="font-size:0.88rem;margin-bottom:8px">
        15m RSI ${adv.timeframes.m15.rsi14 ?? '-'} · 1h RSI ${adv.timeframes.h1.rsi14 ?? '-'} (ADX ${adv.timeframes.h1.adx14 ?? '-'}) · 4h RSI ${adv.timeframes.h4.rsi14 ?? '-'} · 근거: ${esc((adv.reasons || []).join(' · '))}
      </div>
      ${structItems ? `<div style="margin-bottom:8px;padding:6px 10px;border-radius:6px;background:rgba(255,255,255,0.04);border-left:3px solid rgba(255,200,80,0.7)">${structItems}</div>` : ''}
      <div style="font-size:0.9rem;margin-bottom:8px">
        <strong>${esc(adv.direction)} · ${p.leverage}배 교차</strong> · ${esc(availNote)} · 예상 평단 <b>$${esc(p.avgEntry)}</b> (총 명목 $${p.totalNotionalUSD.toLocaleString()})
      </div>
      <div style="overflow-x:auto">
        <table style="width:100%;border-collapse:collapse;font-size:0.88rem;margin-bottom:10px">
          <thead>
            <tr style="text-align:left;border-bottom:1px solid rgba(255,255,255,0.1)">
              <th style="padding:4px 6px">단계</th>
              <th style="padding:4px 6px">가격</th>
              <th style="padding:4px 6px">증거금</th>
              <th style="padding:4px 6px">수량</th>
              <th style="padding:4px 6px">근거</th>
            </tr>
          </thead>
          <tbody>${tiersHtml}</tbody>
        </table>
      </div>
      <div style="font-size:0.9rem;margin-bottom:6px">
        🛑 <strong>필수 손절가</strong>: <b>$${esc(p.stopPrice)}</b> <span class="muted">(평단 대비 -${p.stopDistPct}% ≈ -${p.estStopRoePct}% ROE · 예상 손실 약 -$${p.estStopLossUSD.toLocaleString()}${p.estStopEquityPct != null ? ` / 자산 -${p.estStopEquityPct}%` : ''})</span>
      </div>
      <ul style="margin:6px 0 0 16px;padding:0;font-size:0.88rem;line-height:1.6">${tpHtml}</ul>
      ${p.highLeverageWarning ? '<p class="muted" style="margin:8px 0 0;font-size:0.85rem">⚠️ 고배율(6배↑) 구간입니다. 반드시 손절가 STOP_MARKET을 함께 걸어두세요.</p>' : ''}
    </div>`;
}

function mount() {
  const form = document.getElementById('tradeAdvisorForm');
  const symEl = document.getElementById('advisorSymbol');
  const levEl = document.getElementById('advisorLeverage');
  const pctEl = document.getElementById('advisorBudgetPct');
  const btn = document.getElementById('advisorSubmit');
  const out = document.getElementById('tradeAdvisorResult');
  if (!form || !symEl || !out) return;

  async function runLookup(ev) {
    ev?.preventDefault?.();
    const symbol = String(symEl.value || '').trim();
    if (!symbol) {
      out.innerHTML = '<p class="muted">종목명을 입력하세요 (예: HYPE, SOL, BTC)</p>';
      return;
    }
    const leverage = Math.max(1, Math.min(50, Math.round(Number(levEl?.value) || 3)));
    const budgetPct = Math.max(5, Math.min(50, Math.round(Number(pctEl?.value) || 20)));
    if (btn) btn.disabled = true;
    out.innerHTML = `<p class="muted">${esc(symbol.toUpperCase())} 실시간 분석 중…</p>`;
    try {
      const qs = new URLSearchParams({ symbol, leverage: String(leverage), budgetPct: String(budgetPct) });
      const res = await fetch(`/api/trade-advisor?${qs.toString()}`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      const data = await res.json().catch(() => ({ ok: false, error: 'INVALID_RESPONSE' }));
      out.innerHTML = renderTradeAdvice(data);
    } catch {
      out.innerHTML = '<p class="muted">⚠️ 조회 시간이 초과되었거나 서버 연결에 실패했습니다.</p>';
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  form.addEventListener('submit', runLookup);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
}
