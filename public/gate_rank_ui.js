// 점수 롱·숏 (gate_rank_paper.mjs): its own page. A paper ledger only: two books that go by the same scores, what they hold and what became of it, and the
// measures written down before the first trade. Nothing on this page places an order.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fin=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
const sign=v=>Number(v)>0?'+':Number(v)<0?'−':'';
// The joiner keeps the sign and the amount on one line.
const money=(v,d=0)=>fin(v)?(sign(v)?sign(v)+'\u2060':'')+'$'+Math.abs(Number(v)).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
const usd=v=>fin(v)?'$'+Number(v).toLocaleString('en-US',{maximumFractionDigits:0}):'—';
const pct=(v,d=1)=>fin(v)?`${sign(v)}${Math.abs(Number(v)).toFixed(d)}%`:'—';
const cls=v=>fin(v)?(Number(v)>0?'paper-profit':Number(v)<0?'paper-loss':''):'';
const px=v=>{if(!fin(v))return '—';const x=Number(v),a=Math.abs(x);return a>=1000?x.toLocaleString('en-US',{maximumFractionDigits:1}):a>=1?String(+x.toFixed(4)):String(+x.toPrecision(4))};
const kst=t=>{if(!fin(t))return '—';const d=new Date(Number(t)+9*3600000);return `${d.getUTCMonth()+1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`};
export const RANK_REASON={TP:'익절',STOP:'손절 30%',RANK:'순위가 밀려 정리',GONE:'거래대금이 줄어 목록에서 빠짐',DELISTED:'상장폐지로 마지막 가격에 정리'};
const name=o=>`<b>${esc(String(o.symbol??'').replace(/USDT$/,''))}</b>`,side=o=>o.dir>0?'롱':'숏',roe=o=>o.usd>0?100*o.net/o.usd:null;
const both=(what,head,rows,items)=>`<ul class="copy-list only-mob">${items}</ul><div class="copy-table-scroll" role="region" aria-label="${what}" tabindex="0"><table class="copy-table only-desk"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
function openHTML(list){
 if(!list.length)return '<p class="empty-small">들고 있는 포지션이 없습니다.</p>';
 return both('점수 롱·숏 보유','<th>코인</th><th>방향</th><th>진입</th><th class="num">진입가 → 지금</th><th class="num">펀딩</th><th class="num">손익</th>',
  list.map(o=>`<tr class="gate-score-row"><td>${name(o)}</td><td>${side(o)}</td><td class="muted">${kst(o.entryAt)}</td><td class="num">${px(o.entry)} → ${px(o.mark)}</td><td class="num">${money(-o.funding,2)}</td><td class="num"><b class="${cls(o.net)}">${money(o.net,1)}</b> <small class="muted">${pct(roe(o))}</small></td></tr>`).join(''),
  list.map(o=>`<li class="gate-score-row">${name(o)}<span>${side(o)}</span><b class="end ${cls(o.net)}">${money(o.net,1)} <small class="muted">${pct(roe(o))}</small></b><small class="ls-close-entry muted">${kst(o.entryAt)} · ${px(o.entry)} → ${px(o.mark)}${Math.abs(o.funding)>=.01?` · 펀딩 ${money(-o.funding,2)}`:''}</small></li>`).join(''));
}
function closedHTML(list){
 if(!list.length)return '<p class="empty-small">아직 끝난 거래가 없습니다.</p>';
 const why=o=>esc(RANK_REASON[o.reason]??o.reason);
 return both('점수 롱·숏 끝난 거래','<th>정리</th><th>코인</th><th>방향</th><th class="num">진입가 → 정리가</th><th>까닭</th><th class="num">손익</th>',
  list.map(o=>`<tr class="gate-score-row"><td class="muted">${kst(o.exitAt)}</td><td>${name(o)}</td><td>${side(o)}</td><td class="num">${px(o.entry)} → ${px(o.exit)}</td><td>${why(o)}</td><td class="num"><b class="${cls(o.net)}">${money(o.net,1)}</b> <small class="muted">${pct(roe(o))}</small></td></tr>`).join(''),
  list.map(o=>`<li class="gate-score-row">${name(o)}<span>${side(o)}</span><b class="end ${cls(o.net)}">${money(o.net,1)} <small class="muted">${pct(roe(o))}</small></b><small class="ls-close-entry muted">${kst(o.entryAt)} → ${kst(o.exitAt)} · ${px(o.entry)} → ${px(o.exit)} · ${why(o)}</small></li>`).join(''));
}
/** One book: the figures a decision is made on. */
function bookHTML(b,capital){
 const s=b.stats??{},total=(s.netUSD??0)+(s.openUSD??0),before=b.before?.netUSD??0;
 return `<div class="paper-section"><h4>${esc(b.label)} <small>${b.tp?`${esc(b.tp)}% 이익이면 정리`:'순위가 밀릴 때까지 보유'} · 손절 30%</small></h4>
 <div class="paper-metrics live-metrics tn-metrics gate-listing-metrics">
  <div><span>누적 손익 (끝난 거래 + 보유)</span><strong class="${cls(total+before)}">${money(total+before)}</strong><small>${pct(capital>0?100*(total+before)/capital:null)} · 롱 ${money((s.long?.netUSD??0)+(s.long?.openUSD??0))} · 숏 ${money((s.short?.netUSD??0)+(s.short?.openUSD??0))}</small></div>
  <div><span>끝난 거래 · 승률</span><strong>${esc(s.trades??0)}건 · ${fin(s.winPct)?Number(s.winPct).toFixed(0)+'%':'—'}</strong><small>한 건 평균 ${pct(fin(s.avgBp)?s.avgBp/100:null,2)} · 보유 ${esc(s.open??0)}건</small></div>
  <div><span>체결 미끄러짐 (사고팔 때 합)</span><strong>${fin(s.slipBp)?(Number(s.slipBp)/100).toFixed(2)+'%':'—'}</strong><small>과거 계산은 ${fin(s.assumedBp)?(Number(s.assumedBp)/100).toFixed(2)+'%':'—'}로 가정 · 펀딩 ${money(-(s.fundingUSD??0))}</small></div>
  <div><span>가장 많이 빠졌을 때</span><strong>${b.drawdownUSD>0?'−'+usd(b.drawdownUSD):'—'}</strong><small>손절 ${esc(s.stops??0)}건 · 익절 ${esc(s.targets??0)}건 · 수수료 ${usd(s.feesUSD)}</small></div></div></div>`;
}
function reviewHTML(p){
 const V=p.review??{},days=V.days??[],times=(v,d)=>fin(v)?Number(v).toFixed(d)+'배':'—',line=x=>{const y=(k,t)=>`<span class="${x[k]?.ok?'paper-profit':'muted'}">${t}</span>`;return [y('sum',`합계 ${money(x.sum?.value)}`),y('avg',`한 건 ${pct(fin(x.avg?.value)?x.avg.value/100:null,2)}`),y('slip',`미끄러짐 ${times(x.slip?.value,2)}`),y('old',`오래된 코인만 ${money(x.old?.value)}`),y('sure',`우연의 폭 ${times(x.sure?.value,1)}`)].join(' · ')};
 const rows=(p.books??[]).map(b=>{const m=b.measures??{},past=b.reviewed??[];
  return `<li class="gate-score-row"><b>${esc(b.label)}</b><span>지금 ${fin(m.days)?Math.floor(m.days):0}일 · ${esc(m.trades??0)}건</span><small class="ls-close-entry">${line(m)}</small></li>${past.map(r=>`<li class="gate-score-row"><b>${esc(b.label)}</b><span>${esc(r.day)}일 점검 · ${esc(r.trades)}건</span><small class="ls-close-entry">${line(r)}</small></li>`).join('')}`}).join('');
 return `<div class="paper-section"><h4>미리 정한 점검 <small>${days.map(esc).join('·')}일째, ${esc(V.trades)}건이 넘으면</small></h4><ul class="copy-list">${rows}</ul><p class="muted">기준: 합계 이익 · 한 건 평균 +${esc((V.avgBp??0)/100)}% 이상 · 미끄러짐이 과거 계산 가정의 ${esc(V.slipTimes)}배 이내 · 상장 ${esc(V.oldDays)}일 넘은 코인만 세어도 이익. ${esc(days[0])}일 점검은 실력이 없어도 다섯에 하나쯤 통과할 수 있어 세 번 봅니다. 우연의 폭은 참고입니다. 1.645배를 넘으면 강한 증거이고, 못 넘어도 그것만으로 탈락은 아닙니다.</p></div>`;
}
export function rankPaperHTML(p){
 if(!p)return '<p class="empty-small">점수 롱·숏 장부가 아직 준비되지 않았습니다.</p>';
 const books=p.books??[],l=p.last,state=p.warming?'한 달 치 시세를 모으는 중입니다(처음 한 번, 20분쯤).':!p.startedAt?(p.ready?`첫 순위는 ${kst(p.next)}에 매깁니다.`:'시세를 모을 준비를 하고 있습니다.'):l?.error?`${kst(Date.UTC(2021,0,1)+l.hour*3600000)} 순위는 시세가 모자라 건너뛰었습니다. 보유는 그대로입니다.`:l?`${kst(Date.UTC(2021,0,1)+l.hour*3600000)}에 코인 ${esc(l.ranked)}개의 순위를 매겼습니다.`:'';
 return `<div class="copy-mode live"><span class="copy-chip">점수 순위로 롱 12개·숏 12개 · 가상 장부</span>
  <p class="muted">실제 주문은 내지 않습니다. ${p.startedAt?`${kst(p.startedAt)}부터 기록합니다. `:''}원금 ${usd(p.capitalUSD)}의 절반씩 롱과 숏, 두 방식을 따로 셉니다.</p></div>
 <div class="copy-mode tn-budget gp-scanline"><span>${state} 다음은 ${kst(p.next)}입니다.${p.totals?.missed||p.totals?.failed||p.totals?.late?` 건너뛴 회차 ${esc((p.totals.missed??0)+(p.totals.failed??0)+(p.totals.late??0))}번.`:''}</span></div>
 ${books.map(b=>bookHTML(b,p.capitalUSD)).join('')}${reviewHTML(p)}
 ${books.map(b=>`<div class="paper-section"><h4>보유 중 · ${esc(b.label)} <small>수수료·펀딩 포함</small></h4>${openHTML(b.open??[])}</div>`).join('')}
 ${books.map(b=>`<div class="paper-section"><h4>끝난 거래 · ${esc(b.label)} <small>최근 ${esc(Math.min(30,(b.closed??[]).length))}건</small></h4>${closedHTML((b.closed??[]).slice(0,30))}</div>`).join('')}`;
}

if(typeof document!=='undefined'&&document.getElementById('gateRankRoot')){
 const el=document.getElementById('gateRankPaper'),visible=()=>location.hash==='#gaterank'&&!document.hidden;let busy=false,seen=false;
 async function load(){
  if(busy)return;busy=true;
  try{const r=await fetch('/api/gate/rank',{cache:'no-store',signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error('HTTP_'+r.status);const d=await r.json();el.innerHTML=rankPaperHTML(d.paper);seen=true}
  catch{if(!seen)el.innerHTML='<p class="empty-small">점수 롱·숏 장부를 불러오지 못했습니다. 자동으로 다시 시도합니다.</p>'}
  finally{busy=false}
 }
 if(visible())void load();
 setInterval(()=>{if(visible())void load()},30_000);
 window.addEventListener('hashchange',()=>{if(visible())void load()});
}
