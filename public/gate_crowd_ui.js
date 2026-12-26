// 고래-개미 포지션 괴리 숏 (S1 기록용 가상 장부 · Neon & Claude 합의, 2026-12-26).
// Paper recording ledger ONLY: never places an order, never touches live keys or settings.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fin=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
const money=(v,d=0)=>fin(v)?(Number(v)>0?'+':Number(v)<0?'−':'')+'$'+Math.abs(Number(v)).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
const usd=v=>fin(v)?'$'+Number(v).toLocaleString('en-US',{maximumFractionDigits:0}):'—';
const pct=(v,d=1)=>fin(v)?`${Number(v)>0?'+':Number(v)<0?'−':''}${Math.abs(Number(v)).toFixed(d)}%`:'—';
const cls=v=>fin(v)?(Number(v)>0?'paper-profit':Number(v)<0?'paper-loss':''):'';
const px=v=>{if(!fin(v))return '—';const x=Number(v),a=Math.abs(x);return a>=1000?x.toLocaleString('en-US',{maximumFractionDigits:1}):a>=1?String(+x.toFixed(4)):String(+x.toPrecision(4))};
const kst=t=>{if(!fin(t))return '—';const d=new Date(Number(t)+9*3600000);return `${d.getUTCMonth()+1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`};
const symKo=s=>esc(String(s??'').replace(/USDT$/,''));
const REASON={REBAL:'순위 이탈 정리',STOP:'손절 (+20%)',BTC_REST:'BTC 급등 휴식',DELISTING:'상장폐지 정리',HEDGE:'BTC 헤지 조정',HEDGE_STOP:'손절 뒤 헤지 조정'};
const DAY_STATUS={OK:'정상 확정',API_STALE_SKIP:'API 지연 건너뜀',SERVER_DOWN:'서버 중단 누락'};
const both=(label,head,rows,items)=>`<ul class="copy-list only-mob">${items}</ul><div class="copy-table-scroll" role="region" aria-label="${label}" tabindex="0"><table class="copy-table only-desk"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;

function openHTML(list){
 if(!list?.length)return '<p class="empty-small">보유 중인 가상 포지션이 없습니다.</p>';
 return both('S1 가상 보유 중','<th>슬리브</th><th>코인</th><th>진입(KST)</th><th class="num">진입가 → 표시가</th><th class="num">손절가</th><th class="num">시가 대비</th><th class="num">펀딩</th><th class="num">미실현</th>',
  list.map(p=>`<tr class="gate-listing-row"><td>+${esc(p.phase)}일</td><td><b>${symKo(p.symbol)}</b></td><td class="muted">${kst(p.openedAt)}</td><td class="num">${px(p.entry)} → ${px(p.mark)}</td><td class="num">${px(p.stopPrice)}</td><td class="num">${fin(p.slipVsOpenBps)?`${Number(p.slipVsOpenBps).toFixed(1)}bp`:'—'}</td><td class="num ${cls(p.fundingUSD)}">${money(p.fundingUSD,2)}</td><td class="num"><b class="${cls(p.unrealizedUSD)}">${money(p.unrealizedUSD,2)}</b></td></tr>`).join(''),
  list.map(p=>`<li class="gate-listing-row"><b>${symKo(p.symbol)}</b><span>+${esc(p.phase)}일</span><b class="end ${cls(p.unrealizedUSD)}">${money(p.unrealizedUSD,2)}</b><small class="ls-close-entry muted">${kst(p.openedAt)} · ${px(p.entry)} → ${px(p.mark)} · 손절 ${px(p.stopPrice)} · 펀딩 ${money(p.fundingUSD,2)}</small></li>`).join(''));
}

function closedHTML(list){
 const rows=(list||[]).filter(x=>x.direction==='SHORT').slice(0,30);
 if(!rows.length)return '<p class="empty-small">아직 끝난 가상 거래가 없습니다.</p>';
 return both('S1 가상 종료 거래','<th>정리</th><th>슬리브</th><th>코인</th><th class="num">진입가 → 정리가</th><th>사유</th><th class="num">펀딩</th><th class="num">손익</th>',
  rows.map(t=>`<tr class="gate-listing-row"><td class="muted">${kst(t.closedAt)}</td><td>+${esc(t.phase)}일</td><td><b>${symKo(t.symbol)}</b></td><td class="num">${px(t.entry)} → ${px(t.exit)}</td><td>${esc(REASON[t.reason]??t.reason)}</td><td class="num ${cls(t.fundingUSD)}">${money(t.fundingUSD,2)}</td><td class="num"><b class="${cls(t.netUSD)}">${money(t.netUSD,2)}</b></td></tr>`).join(''),
  rows.map(t=>`<li class="gate-listing-row"><b>${symKo(t.symbol)}</b><span>+${esc(t.phase)}일 · ${esc(REASON[t.reason]??t.reason)}</span><b class="end ${cls(t.netUSD)}">${money(t.netUSD,2)}</b><small class="ls-close-entry muted">${kst(t.closedAt)} · ${px(t.entry)} → ${px(t.exit)} · 펀딩 ${money(t.fundingUSD,2)}</small></li>`).join(''));
}

function daysHTML(days){
 if(!days?.length)return '<p class="empty-small">아직 첫 일일 점검(09:10 KST) 전입니다.</p>';
 return both('S1 일일 수집·검증 로그','<th>날짜(UTC)</th><th>상태</th><th class="num">시도</th><th class="num">지연</th><th class="num">mark 중앙값 오차</th><th class="num">원본 스냅샷</th><th class="num">평균 시가 차이</th>',
  days.slice(0,21).map(d=>{
   const stCls=d.status==='OK'?'paper-profit':'paper-loss';
   const lat=fin(d.latencyMs)?`${(Number(d.latencyMs)/60000).toFixed(1)}분`:'—';
   const md=fin(d.verify?.medianMarkDiff)?`${(Number(d.verify.medianMarkDiff)*100).toFixed(3)}%`:'—';
   const snap=d.snapshotFile?`${esc(d.snapshotCoins??0)}종목 저장`:'미저장';
   const slip=fin(d.avgSlipVsOpenBps)?`${Number(d.avgSlipVsOpenBps).toFixed(1)}bp`:'—';
   return `<tr class="gate-listing-row"><td><b>${esc(d.day)}</b></td><td class="${stCls}">${esc(DAY_STATUS[d.status]??d.status)}</td><td class="num">${esc(d.attempts??0)}회</td><td class="num">${lat}</td><td class="num">${md}</td><td class="num">${snap}</td><td class="num">${slip}</td></tr>`;
  }).join(''),
  days.slice(0,14).map(d=>`<li class="gate-listing-row"><b>${esc(d.day)}</b><span class="${d.status==='OK'?'paper-profit':'paper-loss'}">${esc(DAY_STATUS[d.status]??d.status)}</span><b class="end">${d.snapshotFile?`${esc(d.snapshotCoins??0)}종목`:'—'}</b><small class="ls-close-entry muted">mark 오차 ${fin(d.verify?.medianMarkDiff)?`${(Number(d.verify.medianMarkDiff)*100).toFixed(3)}%`:'—'} · 시도 ${esc(d.attempts??0)}회</small></li>`).join(''));
}

export function crowdPaperHTML(p){
 if(!p)return '<p class="empty-small">고래-개미 숏 기록용 장부가 아직 준비되지 않았습니다.</p>';
 const m=p.main?.stats??{},nw=p.noW1?.stats??{},rc=p.randomControl??{},dc=p.dayCounts??{},rv=p.review??{};
 const line=(label,s,btcUSD)=>`<tr><td><b>${label}</b></td><td class="num">${esc(s.trades??0)}건</td><td class="num">${fin(s.winPct)?Number(s.winPct).toFixed(0)+'%':'—'}</td><td class="num ${cls(s.altFundingUSD)}">${money(s.altFundingUSD,2)}</td><td class="num">${fin(s.avgSlipVsOpenBps)?`${Number(s.avgSlipVsOpenBps).toFixed(1)}bp`:'—'}</td><td class="num">${usd(btcUSD)}</td><td class="num"><b class="${cls(s.totalUSD)}">${money(s.totalUSD,2)}</b> <small class="muted">${pct(s.totalPct)}</small></td></tr>`;
 const sleeves=(p.main?.sleeves||[]).map(x=>`+${x.phase}일(${x.open}종목)`).join(' · ');
 return `<div class="copy-mode live"><span class="copy-chip">고래-개미 괴리 숏 (S1) · 기록용 가상 장부</span>
  <p class="muted">실제 주문은 절대 나가지 않습니다. 매일 09:10·09:12 KST 2회 조회 + 전 코인 mark 중앙값 0.3% 검증 후 시작일 +0/+1/+2일 1/3씩 분할 기록합니다. 원금 ${usd(p.capitalUSD)}, 휴식 뒤 규칙 (가) 고정.${p.resting?` <span class="live-warn-text">BTC 급등 휴식 중 (~${kst(p.restUntil)} KST)</span>`:''} 다음 점검 ${kst(p.nextCheckAt)} KST.${p.error?` <span class="live-warn-text">확인 필요: ${esc(p.error)}</span>`:''}</p></div>
 <div class="paper-metrics live-metrics tn-metrics">
  <div><span>S1_Main (보유+종료)</span><strong class="${cls(m.totalUSD)}">${money(m.totalUSD,2)}</strong><small>${pct(m.totalPct)} · 알트 펀딩 ${money(m.altFundingUSD,2)}</small></div>
  <div><span>S1_NoW1 (W1 규칙 제외)</span><strong class="${cls(nw.totalUSD)}">${money(nw.totalUSD,2)}</strong><small>${pct(nw.totalPct)} · 거래 ${esc(nw.trades??0)}건</small></div>
  <div><span>무작위 숏 ${esc(rc.trials??100)}벌 (대조군)</span><strong class="${cls(rc.medianUSD)}">${money(rc.medianUSD,2)}</strong><small>5~95%: ${money(rc.p05USD)} ~ ${money(rc.p95USD)}${fin(rc.mainBeatPct)?` · Main ${esc(rc.mainBeatPct)}% 상회`:''}</small></div>
  <div><span>일일 원본 스냅샷 · 안정성</span><strong>${esc(dc.snapshots??0)}일 저장</strong><small>정상 ${esc(dc.ok??0)} · 지연건너뜀 ${esc(dc.apiStaleSkip??0)} · 서버중단 ${esc(dc.serverDown??0)}</small></div>
 </div>
 <div class="copy-mode tn-budget gp-scanline"><span><b>${esc(rv.weeks??8)}주 기록 진행:</b> ${esc(rv.elapsedDays??0)} / ${esc(rv.targetDays??56)}일 · ${esc(rv.purpose||'지연·누락·체결가 확인용 (수익성 합격 판정 금지)')} · 슬리브: ${esc(sleeves||'—')}</span></div>
 <div class="table-wrap"><table class="mini-table"><thead><tr><th>가상 장부</th><th class="num">종료 거래</th><th class="num">승률</th><th class="num">알트 펀딩</th><th class="num">시가 대비</th><th class="num">BTC 헤지</th><th class="num">누적 손익</th></tr></thead><tbody>${line('S1_Main (전체)',m,p.main?.btcUSD)}${line('S1_NoW1 (W1 제외)',nw,p.noW1?.btcUSD)}</tbody></table></div>
 <div class="paper-section"><h4>S1_Main 보유 중 <small>${esc((p.main?.open||[]).length)}개 · BTC 헤지 ${usd(p.main?.btcUSD)}</small></h4>${openHTML(p.main?.open)}</div>
 <div class="paper-section"><h4>S1_NoW1 보유 중 <small>${esc((p.noW1?.open||[]).length)}개 · W1 규칙 보유 ${esc((p.w1RuleHeld||[]).length)}개 제외</small></h4>${openHTML(p.noW1?.open)}</div>
 <div class="paper-section"><h4>일일 검증 · 원본 스냅샷 기록 <small>최근 ${Math.min(21,(p.days||[]).length)}일</small></h4>${daysHTML(p.days)}</div>
 <div class="paper-section"><h4>S1_Main 끝난 거래 <small>최근 ${Math.min(30,(p.main?.closed||[]).filter(x=>x.direction==='SHORT').length)}건</small></h4>${closedHTML(p.main?.closed)}</div>`;
}

if(typeof document!=='undefined'&&document.getElementById('gateCrowdRoot')){
 const el=document.getElementById('gateCrowdPaper'),visible=()=>location.hash==='#gatecrowd'&&!document.hidden;let busy=false,seen=false;
 async function load(){
  if(busy)return;busy=true;
  try{const r=await fetch('/api/gate/crowd',{cache:'no-store',signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error('HTTP_'+r.status);const d=await r.json();el.innerHTML=crowdPaperHTML(d.paper);seen=true}
  catch{if(!seen)el.innerHTML='<p class="empty-small">고래-개미 숏 기록용 장부를 불러오지 못했습니다. 자동으로 다시 시도합니다.</p>'}
  finally{busy=false}
 }
 if(visible())void load();
 setInterval(()=>{if(visible())void load()},60_000);
 window.addEventListener('hashchange',()=>{if(visible())void load()});
}
