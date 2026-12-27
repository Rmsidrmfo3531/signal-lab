// 점수 단타 (Sung 2026-12-26 "단타는 무조건 켠다는 생각으로 다시 연구해봐 …"): its own page. A paper ledger only: two books side by side, what they hold and
// what became of it. Nothing on this page places an order.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fin=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
const sign=v=>Number(v)>0?'+':Number(v)<0?'−':'';
const money=(v,d=0)=>fin(v)?sign(v)+'$'+Math.abs(Number(v)).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
const usd=v=>fin(v)?'$'+Number(v).toLocaleString('en-US',{maximumFractionDigits:0}):'—';
const pct=(v,d=1)=>fin(v)?`${sign(v)}${Math.abs(Number(v)).toFixed(d)}%`:'—';
const cls=v=>fin(v)?(Number(v)>0?'paper-profit':Number(v)<0?'paper-loss':''):'';
const px=v=>{if(!fin(v))return '—';const x=Number(v),a=Math.abs(x);return a>=1000?x.toLocaleString('en-US',{maximumFractionDigits:1}):a>=1?String(+x.toFixed(4)):String(+x.toPrecision(4))};
const kst=t=>{if(!fin(t))return '—';const d=new Date(Number(t)+9*3600000);return `${d.getUTCMonth()+1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`};
export const SCORE_REASON={TP:'익절',STOP:'비상 손절',TIME:'4시간 뒤 정리',GONE:'거래가 끊겨 정리',LOST:'시세를 읽지 못해 정리'};
const CHECK={slipPct:'진입 미끄러짐',thinPct:'호가 부족 탈락',unreadPct:'급변 채점 실패',coinPct:'캔들 읽기 실패',missedPct:'놓친 봉',latePct:'Binance 자료 지연',binancePct:'Binance 자료 비율'};
const name=o=>`<b>${esc(String(o.symbol??'').replace(/USDT$/,''))}</b>`,side=o=>o.direction==='LONG'?'롱':'숏',label=o=>`<small class="muted">${esc(o.book)}</small>`;
const both=(what,head,rows,items)=>`<ul class="copy-list only-mob">${items}</ul><div class="copy-table-scroll" role="region" aria-label="${what}" tabindex="0"><table class="copy-table only-desk"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
function openHTML(list){
 if(!list.length)return '<p class="empty-small">들고 있는 포지션이 없습니다.</p>';
 return both('점수 단타 보유','<th>코인</th><th>방향</th><th>진입</th><th class="num">점수</th><th class="num">진입가 → 지금</th><th class="num">익절가</th><th>정리 예정</th><th class="num">손익</th>',
  list.map(o=>`<tr class="gate-score-row"><td>${name(o)} ${label(o)}</td><td>${side(o)}</td><td class="muted">${kst(o.entryAt)}</td><td class="num">${pct(o.score)}</td><td class="num">${px(o.entry)} → ${px(o.trade.mark)}</td><td class="num">${px(o.trade.target)}</td><td class="muted">${kst(o.trade.endAt)}</td><td class="num"><b class="${cls(o.netUSD)}">${money(o.netUSD,1)}</b> <small class="muted">${pct(o.trade.net*100)}</small></td></tr>`).join(''),
  list.map(o=>`<li class="gate-score-row">${name(o)}<span>${side(o)}</span><b class="end ${cls(o.netUSD)}">${money(o.netUSD,1)} <small class="muted">${pct(o.trade.net*100)}</small></b><small class="ls-close-entry muted">${esc(o.book)} · ${kst(o.entryAt)} · 점수 ${pct(o.score)} · ${px(o.entry)} → ${px(o.trade.mark)} · 익절 ${px(o.trade.target)} · ${kst(o.trade.endAt)} 정리</small></li>`).join(''));
}
function closedHTML(list){
 if(!list.length)return '<p class="empty-small">아직 끝난 거래가 없습니다.</p>';
 const why=o=>esc(SCORE_REASON[o.trade.reason]??o.trade.reason)+(o.trade.partial?' (중간 시세 일부 없음)':'');
 return both('점수 단타 끝난 거래','<th>정리</th><th>코인</th><th>방향</th><th class="num">점수</th><th class="num">진입가 → 정리가</th><th>까닭</th><th class="num">손익</th>',
  list.map(o=>`<tr class="gate-score-row"><td class="muted">${kst(o.trade.exitAt)}</td><td>${name(o)} ${label(o)}</td><td>${side(o)}</td><td class="num">${pct(o.score)}</td><td class="num">${px(o.entry)} → ${px(o.trade.exit)}</td><td>${why(o)}</td><td class="num"><b class="${cls(o.netUSD)}">${money(o.netUSD,1)}</b> <small class="muted">${pct(o.trade.net*100)}</small></td></tr>`).join(''),
  list.map(o=>`<li class="gate-score-row">${name(o)}<span>${side(o)}</span><b class="end ${cls(o.netUSD)}">${money(o.netUSD,1)} <small class="muted">${pct(o.trade.net*100)}</small></b><small class="ls-close-entry muted">${esc(o.book)} · ${kst(o.entryAt)} → ${kst(o.trade.exitAt)} · 점수 ${pct(o.score)} · ${px(o.entry)} → ${px(o.trade.exit)} · ${why(o)}</small></li>`).join(''));
}
/** One book: the figures a decision is made on. */
function bookHTML(b,capital){
 const s=b.stats??{},f=b.fills??{},total=(s.netUSD??0)+(s.openUSD??0);
 return `<div class="paper-section"><h4>${esc(b.label)} <small>점수 ${esc(b.edge)}%+ · 익절 ${esc(b.tp)}%${b.stop?` · 비상 손절 ${esc(b.stop)}%`:' · 손절 없음'}</small></h4>
 <div class="paper-metrics live-metrics tn-metrics gate-listing-metrics">
  <div><span>누적 손익 (끝난 거래 + 보유)</span><strong class="${cls(total)}">${money(total)}</strong><small>${pct(capital>0?100*total/capital:null)} · 끝난 거래 ${money(s.netUSD)}</small></div>
  <div><span>끝난 거래 · 승률</span><strong>${esc(s.trades??0)}건 · ${fin(s.winPct)?Number(s.winPct).toFixed(0)+'%':'—'}</strong><small>한 건 평균 ${pct(s.avgPct,2)}${fin(s.avgLowPct)&&s.trades>=300?` (우연 범위 ${pct(s.avgLowPct,2)}~${pct(s.avgHighPct,2)})`:''} · 보유 ${esc(s.open??0)}건</small></div>
  <div><span>진입 미끄러짐</span><strong>${fin(s.slipPct)?Number(s.slipPct).toFixed(2)+'%':'—'}</strong><small>호가 부족 탈락 ${f.tries?`${esc(f.thin)}/${esc(f.tries)}건 (${Number(f.thinPct).toFixed(0)}%)`:'—'} · 신호 뒤 5분 움직임 ${pct(s.driftPct,2)} (+면 불리)</small></div>
  <div><span>가장 많이 빠졌을 때</span><strong>${s.maxDrawdownUSD>0?'−'+usd(s.maxDrawdownUSD):'—'}</strong><small>가장 나쁜 거래 ${money(s.worstUSD)} · 나쁜 날 ${money(s.worstDayUSD)}</small></div></div></div>`;
}
export function scorePaperHTML(p){
 if(!p)return '<p class="empty-small">점수 단타 장부가 아직 준비되지 않았습니다.</p>';
 const books=p.books??[],r=p.review?.result,chk=p.review?.check,main=books.find(b=>b.key==='main')?.stats??{},d=p.day??{},all=k=>books.flatMap(b=>(b[k]??[]).map(o=>({...o,book:b.label}))),open=all('open').sort((a,b)=>b.entryAt-a.entryAt),closed=all('closed').sort((a,b)=>b.trade.exitAt-a.trade.exitAt).slice(0,60);
 return `<div class="copy-mode live"><span class="copy-chip">급변한 코인을 점수로 골라 롱·숏 · 가상 장부</span>
  <p class="muted">실제 주문은 내지 않습니다. ${kst(p.startedAt)}부터 기록합니다. 원금 ${usd(p.capitalUSD)}, 두 방식을 따로 셉니다.${p.error?' <span class="live-warn-text">시세를 읽지 못해 다시 시도합니다.</span>':''}</p></div>
 <div class="copy-mode tn-budget gp-scanline"><span>최근 하루 동안 5분봉 ${esc(d.candles??0)}개에서 급변 ${esc(d.events??0)}건을 찾아 ${esc(d.scored??0)}건을 채점했고 ${esc(d.taken??0)}건 들어갔습니다.${d.unread>0?` 자료를 읽지 못한 ${esc(d.unread)}건은 건너뛰었습니다.`:''}${p.last?` 마지막 확인 ${kst(p.last.at)}.`:''}</span></div>
 ${books.map(b=>bookHTML(b,p.capitalUSD)).join('')}
 ${chk?`<div class="copy-mode tn-budget gp-scanline"><span>${chk.result?`1차 점검(${esc(chk.result.trades)}건, 체결과 자료): ${chk.result.over.length?`<b class="paper-loss">한도를 벗어난 것 ${esc(chk.result.over.map(k=>CHECK[k]).join(', '))}</b>`:'<b class="paper-profit">모두 한도 안</b>'}`:`끝난 거래 ${esc(chk.trades)}건에서 체결과 자료만 1차로 점검합니다. 지금 ${esc(main.trades??0)}건입니다`}. ${r?`수익 점검(${esc(r.trades)}건): 한 건 평균 ${pct(r.avgPct,2)}, ${r.verdict==='GOOD'?'<b class="paper-profit">이익으로 보임</b>':r.verdict==='BAD'?'<b class="paper-loss">손실로 보임</b>':'아직 가려지지 않음'}.`:`수익은 ${esc(p.review.steps?.[0])}건부터 봅니다. 그 전의 손익은 우연과 구별되지 않습니다.`}</span></div>`:''}
 <div class="paper-section"><h4>보유 중 <small>수수료·펀딩 포함</small></h4>${openHTML(open)}</div>
 <div class="paper-section"><h4>끝난 거래 <small>최근 ${esc(closed.length)}건 · 수수료·미끄러짐·펀딩 포함</small></h4>${closedHTML(closed)}</div>`;
}

if(typeof document!=='undefined'&&document.getElementById('gateScoreRoot')){
 const el=document.getElementById('gateScorePaper'),visible=()=>location.hash==='#gatescore'&&!document.hidden;let busy=false,seen=false;
 async function load(){
  if(busy)return;busy=true;
  try{const r=await fetch('/api/gate/score',{cache:'no-store',signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error('HTTP_'+r.status);const d=await r.json();el.innerHTML=scorePaperHTML(d.paper);seen=true}
  catch{if(!seen)el.innerHTML='<p class="empty-small">점수 단타 장부를 불러오지 못했습니다. 자동으로 다시 시도합니다.</p>'}
  finally{busy=false}
 }
 if(visible())void load();
 setInterval(()=>{if(visible())void load()},30_000);
 window.addEventListener('hashchange',()=>{if(visible())void load()});
}
