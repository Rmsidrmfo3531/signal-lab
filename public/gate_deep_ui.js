// 깊은 지정가 단타 (Sung 2026-12-26 "가상 기록 시작"): its own page. A paper ledger only: which orders wait 6 % away, which were filled and what became of
// them. Beside it, on the same signals, the shape in two orders (6 % and 8 %) sold in three parts (Sung 2026-12-28 "나란히 기록해줘"). Nothing on this page
// places an order.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fin=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
const sign=v=>Number(v)>0?'+':Number(v)<0?'−':'';
const money=(v,d=0)=>fin(v)?sign(v)+'$'+Math.abs(Number(v)).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
const usd=v=>fin(v)?'$'+Number(v).toLocaleString('en-US',{maximumFractionDigits:0}):'—';
const pct=(v,d=1)=>fin(v)?`${sign(v)}${Math.abs(Number(v)).toFixed(d)}%`:'—';
const cls=v=>fin(v)?(Number(v)>0?'paper-profit':Number(v)<0?'paper-loss':''):'';
const px=v=>{if(!fin(v))return '—';const x=Number(v),a=Math.abs(x);return a>=1000?x.toLocaleString('en-US',{maximumFractionDigits:1}):a>=1?String(+x.toFixed(4)):String(+x.toPrecision(4))};
const kst=t=>{if(!fin(t))return '—';const d=new Date(Number(t)+9*3600000);return `${d.getUTCMonth()+1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`};
const TREND={up:'상승',down:'하락',range:'횡보'};
export const DEEP_REASON={TP:'+8% 익절',TIME:'2시간 뒤 정리',GONE:'거래가 끊겨 정리',LOST:'시세를 읽지 못해 정리',MIXED:'나눠 정리'};
const WHY={BTC_TREND:'BTC 횡보 아님',DAY_STOP:'하루 정지',SAME_COIN:'이미 들고 있음',SLOTS_FULL:'세 자리가 다 참',LOSS_COOLDOWN:'손실 뒤 2시간 쉬기',COIN_DAY_LOSSES:'하루 두 번 손실'};
const name=o=>`<b>${esc(String(o.symbol??'').replace(/USDT$/,''))}</b>`,side=o=>o.direction==='LONG'?'롱':'숏';
/** Listed, but not in the sums. */
const aside=o=>o.counted?'':` <small class="muted">${esc(WHY[o.why]??o.why)} · 합계에서 뺌</small>`;
/** The phone's list and the desktop's table of the same rows, as the other lists of the Gate pages. */
const both=(label,head,rows,items)=>`<ul class="copy-list only-mob">${items}</ul><div class="copy-table-scroll" role="region" aria-label="${label}" tabindex="0"><table class="copy-table only-desk"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
/** Where the orders of a signal wait: the first shape's and, when it is another price, the second one's lower half. */
const limits=o=>[...new Set([o.limit,...(o.limits??[])])].map(px).join(' · ');
function waitingHTML(list){
 if(!list?.length)return '<p class="empty-small">기다리는 주문이 없습니다.</p>';
 return both('깊은 지정가 단타 대기 주문','<th>코인</th><th>방향</th><th>신호</th><th class="num">신호가 → 주문가</th><th class="num">점수</th><th>취소 예정</th>',
  list.map(o=>`<tr class="gate-deep-row"><td>${name(o)}</td><td>${side(o)}${aside(o)}</td><td class="muted">${kst(o.at)}</td><td class="num">${px(o.open)} → ${limits(o)}</td><td class="num">${esc(o.score)}</td><td>${kst(o.until)}</td></tr>`).join(''),
  list.map(o=>`<li class="gate-deep-row">${name(o)}<span>${side(o)}</span><b class="end">${limits(o)}</b><small class="ls-close-entry muted">신호 ${kst(o.at)} · ${px(o.open)} · ${kst(o.until)}에 취소${aside(o)}</small></li>`).join(''));
}
function openHTML(list){
 if(!list?.length)return '<p class="empty-small">들고 있는 포지션이 없습니다.</p>';
 return both('깊은 지정가 단타 보유','<th>코인</th><th>방향</th><th>체결</th><th class="num">진입가 → 지금</th><th class="num">익절가</th><th>정리 예정</th><th class="num">손익</th>',
  list.map(o=>`<tr class="gate-deep-row"><td>${name(o)}</td><td>${side(o)}${aside(o)}</td><td class="muted">${kst(o.trade.fillAt)}</td><td class="num">${px(o.trade.entry)} → ${px(o.trade.mark)}</td><td class="num">${px(o.trade.target)}</td><td class="muted">${kst(o.trade.endAt)}</td><td class="num"><b class="${cls(o.netUSD)}">${money(o.netUSD)}</b> <small class="muted">${pct(o.trade.net*100)}</small></td></tr>`).join(''),
  list.map(o=>`<li class="gate-deep-row">${name(o)}<span>${side(o)}</span><b class="end ${cls(o.netUSD)}">${money(o.netUSD)} <small class="muted">${pct(o.trade.net*100)}</small></b><small class="ls-close-entry muted">${kst(o.trade.fillAt)} 체결 · ${px(o.trade.entry)} → ${px(o.trade.mark)} · 익절 ${px(o.trade.target)} · ${kst(o.trade.endAt)} 정리${aside(o)}</small></li>`).join(''));
}
/** What the order book would really have given at the end of the two hours, against the price the ledger counts with. */
const book=o=>o.exitBook?.price>0?` · 실제 호가 ${px(o.exitBook.price)}`:o.exitBook?' · 호가가 얇음':'';
function closedHTML(list){
 if(!list?.length)return '<p class="empty-small">아직 끝난 거래가 없습니다.</p>';
 const why=o=>esc(DEEP_REASON[o.trade.reason]??o.trade.reason);
 return both('깊은 지정가 단타 끝난 거래','<th>정리</th><th>코인</th><th>방향</th><th class="num">진입가 → 정리가</th><th>까닭</th><th class="num">손익</th>',
  list.map(o=>`<tr class="gate-deep-row"><td class="muted">${kst(o.trade.exitAt)}</td><td>${name(o)}</td><td>${side(o)}${aside(o)}</td><td class="num">${px(o.trade.entry)} → ${px(o.trade.exit)}</td><td>${why(o)}<small class="muted">${book(o)}</small></td><td class="num"><b class="${cls(o.netUSD)}">${money(o.netUSD)}</b> <small class="muted">${pct(o.trade.net*100)}</small></td></tr>`).join(''),
  list.map(o=>`<li class="gate-deep-row">${name(o)}<span>${side(o)}</span><b class="end ${cls(o.netUSD)}">${money(o.netUSD)} <small class="muted">${pct(o.trade.net*100)}</small></b><small class="ls-close-entry muted">${kst(o.trade.fillAt)} → ${kst(o.trade.exitAt)} · ${px(o.trade.entry)} → ${px(o.trade.exit)} · ${why(o)}${book(o)}${aside(o)}</small></li>`).join(''));
}
/** One order of the second shape: how far away it waited and what each part of it made. */
const HOURS=n=>`${+(n*5/60).toFixed(1)}시간`;
const legText=l=>{
 if(!l.parts)return `${esc(l.offsetPct)}% ${l.status==='WAIT'?'대기':'안 닿음'}`;
 return `${esc(l.offsetPct)}% ${px(l.limit)}: ${l.parts.map(p=>`${p.status==='OPEN'?`${HOURS(p.holdBars)} 보유`:p.reason==='TP'?'익절':p.reason==='TIME'?HOURS(p.holdBars):esc(DEEP_REASON[p.reason]??p.reason)} <span class="${cls(p.net)}">${pct(p.net*100)}</span>`).join(', ')}`;
};
function splitHTML(list,open){
 if(!list?.length)return `<p class="empty-small">${open?'들고 있는 포지션이 없습니다.':'아직 끝난 거래가 없습니다.'}</p>`;
 const when=o=>open?kst(o.trade.fillAt):kst(o.trade.exitAt),legs=o=>(o.trade.legs??[]).map(legText).join('<br>'),lost=o=>o.trade.reason==='LOST'?` <small class="muted">${esc(DEEP_REASON.LOST)}</small>`:'';
 const made=o=>`<b class="${cls(o.netUSD)}">${money(o.netUSD)}</b> <small class="muted">${pct(o.trade.net*100)}</small>`;
 return both(open?'나눠 걸기 보유':'나눠 걸기 끝난 거래',`<th>${open?'체결':'정리'}</th><th>코인</th><th>방향</th><th>주문마다</th><th class="num">손익</th>`,
  list.map(o=>`<tr class="gate-deep-row"><td class="muted">${when(o)}</td><td>${name(o)}</td><td>${side(o)}${aside(o)}</td><td>${legs(o)}${lost(o)}</td><td class="num">${made(o)}</td></tr>`).join(''),
  list.map(o=>`<li class="gate-deep-row">${name(o)}<span>${side(o)}</span><b class="end ${cls(o.netUSD)}">${money(o.netUSD)} <small class="muted">${pct(o.trade.net*100)}</small></b><small class="ls-close-entry muted">${kst(o.trade.fillAt)}${open?' 체결':` → ${kst(o.trade.exitAt)}`}<br>${legs(o)}${lost(o)}${aside(o)}</small></li>`).join(''));
}
/** The two shapes on the same signals, from the day the second one began. */
function compareHTML(p){
 const x=p.split;if(!x)return '';
 const rows=[['한 번 걸기','6%에 한 번, 2시간 뒤 정리',x.same?.stats],['나눠 걸기','6%와 8%에 반씩, 1·2·3시간 뒤 3분의 1씩',x.stats]].map(([title,how,s={}])=>({title,how,s,total:(s.netUSD??0)+(s.openUSD??0)}));
 const trades=s=>`${esc(s.trades??0)}건${fin(s.winPct)?` · ${Number(s.winPct).toFixed(0)}%`:''}`,down=s=>s.maxDrawdownUSD>0?'−'+usd(s.maxDrawdownUSD):'—',r=x.review?.result;
 return `<div class="paper-section"><h4>두 방식 비교 <small>${kst(x.startedAt)}부터 같은 신호, 같은 금액</small></h4>${both('깊은 지정가 단타 두 방식 비교','<th>방식</th><th class="num">누적 손익</th><th class="num">끝난 거래 · 승률</th><th class="num">한 건 평균</th><th class="num">가장 많이 빠졌을 때</th><th class="num">가장 나쁜 거래</th>',
  rows.map(o=>`<tr class="gate-deep-row"><td><b>${o.title}</b><br><small class="muted">${o.how}</small></td><td class="num"><b class="${cls(o.total)}">${money(o.total)}</b></td><td class="num">${trades(o.s)}</td><td class="num">${pct(o.s.avgPct,2)}</td><td class="num">${down(o.s)}</td><td class="num">${money(o.s.worstUSD)}</td></tr>`).join(''),
  rows.map(o=>`<li class="gate-deep-row"><b>${o.title}</b><span></span><b class="end ${cls(o.total)}">${money(o.total)}</b><small class="ls-close-entry muted">${o.how}<br>끝난 거래 ${trades(o.s)} · 한 건 평균 ${pct(o.s.avgPct,2)} · 가장 많이 빠졌을 때 ${down(o.s)}</small></li>`).join(''))}
 <p class="muted">${r?`나눠 걸기 ${esc(r.trades)}건으로 판단: 한 건 평균 ${pct(r.avgPct,2)} · ${r.good?'<b class="paper-profit">기준 충족</b>':'<b class="paper-loss">기준 미달</b>'}`:`나눠 걸기도 끝난 거래 ${esc(x.review?.trades)}건이 쌓이면 다시 봅니다. 지금 ${esc(x.stats?.trades??0)}건입니다. 기준은 합계 이익이고 한 건 평균 +${esc(x.review?.avgPct)}% 이상입니다.`} 추세를 가리지 않고 모두 세면 한 번 걸기 ${money(x.same?.all?.netUSD)}, 나눠 걸기 ${money(x.all?.stats?.netUSD)}입니다.</p></div>`;
}
export function deepPaperHTML(p){
 if(!p)return '<p class="empty-small">깊은 지정가 단타 장부가 아직 준비되지 않았습니다.</p>';
 const s=p.stats??{},c=p.counts??{},a=p.all?.stats??{},total=(s.netUSD??0)+(s.openUSD??0),flat=p.btc?.trend==='range',r=p.review?.result;
 return `<div class="copy-mode live"><span class="copy-chip">신호 뒤 6% 더 밀리면 한 번 · 가상 장부</span>
  <p class="muted">실제 주문은 내지 않습니다. ${kst(p.startedAt)}부터 기록합니다. 원금 ${usd(p.capitalUSD)}, 한 건 ${usd(p.amountUSD)}, 동시 ${esc(p.rules?.slots)}건입니다.${p.lastSignalAt?` 마지막 신호 ${kst(p.lastSignalAt)}.`:''}${p.error?` <span class="live-warn-text">시세를 읽지 못해 다시 시도합니다.</span>`:''}</p></div>
 <div class="copy-mode tn-budget gp-scanline"><span>${p.btc?`지금 비트코인 4시간 추세는 <b>${esc(TREND[p.btc.trend]??'확인 안 됨')}</b>입니다. ${flat?'새 신호가 나오면 합계에 들어갑니다.':'횡보가 될 때까지 새 신호는 비교용으로만 적고 합계에서 뺍니다.'}`:'비트코인 4시간 추세를 확인하는 중입니다.'}</span></div>
 ${compareHTML(p)}
 <div class="paper-section"><h4>한 번 걸기 <small>${kst(p.startedAt)}부터 모두</small></h4></div>
 <div class="paper-metrics live-metrics tn-metrics gate-listing-metrics">
  <div><span>누적 손익 (끝난 거래 + 보유)</span><strong class="${cls(total)}">${money(total)}</strong><small>${pct(fin(p.capitalUSD)?100*total/p.capitalUSD:null)} · 끝난 거래 ${money(s.netUSD)}</small></div>
  <div><span>끝난 거래 · 승률</span><strong>${esc(s.trades??0)}건</strong><small>승률 ${fin(s.winPct)?Number(s.winPct).toFixed(0)+'%':'—'} · 한 건 평균 ${pct(s.avgPct,2)}</small></div>
  <div><span>주문 · 체결</span><strong>${esc(c.orders??0)}건 · ${esc(c.filled??0)}건</strong><small>안 닿아 취소 ${esc(c.expired??0)}건</small></div>
  <div><span>가장 많이 빠졌을 때</span><strong>${s.maxDrawdownUSD>0?'−'+usd(s.maxDrawdownUSD):'—'}</strong><small>가장 나쁜 거래 ${money(s.worstUSD)} · 나쁜 날 ${money(s.worstDayUSD)}</small></div></div>
 <div class="copy-mode tn-budget gp-scanline"><span>비트코인 추세를 가리지 않고 모두 세면 끝난 거래 ${esc(a.trades??0)}건, 승률 ${fin(a.winPct)?Number(a.winPct).toFixed(0)+'%':'—'}, <b class="${cls(a.netUSD)}">${money(a.netUSD)}</b>입니다. 비교용입니다.</span></div>
 ${p.review?`<div class="copy-mode tn-budget gp-scanline"><span>${r?`${esc(r.trades)}건으로 판단: 한 건 평균 ${pct(r.avgPct,2)} · ${r.good?'<b class="paper-profit">기준 충족</b>':'<b class="paper-loss">기준 미달</b>'}`:`실계좌에 넣을지는 끝난 거래 ${esc(p.review.trades)}건이 쌓이면 다시 봅니다. 지금 ${esc(s.trades??0)}건입니다. 기준은 합계 이익이고 한 건 평균 +${esc(p.review.avgPct)}% 이상입니다.`}</span></div>`:''}
 <div class="paper-section"><h4>기다리는 주문 <small>60분 안에 안 닿으면 취소</small></h4>${waitingHTML(p.waiting)}</div>
 <div class="paper-section"><h4>보유 중 <small>수수료·펀딩 포함</small></h4>${openHTML(p.open)}</div>
 <div class="paper-section"><h4>끝난 거래 <small>최근 ${esc((p.closed||[]).length)}건 · 수수료·미끄러짐·펀딩 포함</small></h4>${closedHTML(p.closed)}</div>${p.split?`
 <div class="paper-section"><h4>나눠 걸기 보유 중 <small>주문마다 1·2·3시간 뒤 3분의 1씩 정리, 또는 +8%</small></h4>${splitHTML(p.split.open,true)}</div>
 <div class="paper-section"><h4>나눠 걸기 끝난 거래 <small>최근 ${esc((p.split.closed||[]).length)}건 · 손익은 한 건 금액 전체 기준</small></h4>${splitHTML(p.split.closed,false)}</div>`:''}`;
}

// 상승장 단타 (Sung 2026-12-29 "가상 기록 시작"; gate_uptrend.mjs): the other half of the same plan, on a page of its own (#gateup). A paper ledger too: what would have become
// of the scalp's signals while BTC's 4H trend is up, bought at once and added to three times, beside two other ways to trade the same signals.
/** Won, in units of ten thousand: one place after the point below a hundred thousand. */
const man=(v,plain=false)=>{if(!fin(v))return '—';const a=Math.abs(Number(v))/1e4,d=a>0&&a<10?1:0;return `${plain?'':sign(v)}${a.toLocaleString('ko-KR',{minimumFractionDigits:d,maximumFractionDigits:d})}만 원`};
export const UP_REASON={TARGET:'익절',TAKE:'익절',TIME:'시간이 다 되어 정리',FINAL:'네 번 다 산 뒤 손절',STOP:'손절',UNKNOWN:'결과 확인 불가'};
const UP_WHY={DAY_STOP:'하루 정지',SAME_COIN:'이미 들고 있음',SLOTS_FULL:'자리가 다 참',LOSS_COOLDOWN:'손실 뒤 2시간 쉬기',COIN_DAY_LOSSES:'하루 두 번 손실',NO_MONEY:'남은 돈이 모자람'};
const upAside=o=>o.why?` <small class="muted">${esc(UP_WHY[o.why]??o.why)} · 합계에서 뺌</small>`:'';
const made=o=>`<b class="${cls(o.net)}">${o.netKRW===null?'—':man(o.netKRW)}</b> <small class="muted">${pct(o.net*100)}</small>`;
function upOpenHTML(list,label){
 if(!list?.length)return '<p class="empty-small">들고 있는 포지션이 없습니다.</p>';
 return both(label,'<th>코인</th><th>방향</th><th>진입</th><th class="num">평균가 → 지금</th><th class="num">익절가</th><th class="num">산 횟수</th><th>정리 예정</th><th class="num">손익</th>',
  list.map(o=>`<tr class="gate-uptrend-row"><td>${name(o)}</td><td>${side(o)}${upAside(o)}</td><td class="muted">${kst(o.entryAt)}</td><td class="num">${px(o.avg)} → ${px(o.mark)}</td><td class="num">${px(o.target)}</td><td class="num">${esc(o.filled)}번</td><td class="muted">${kst(o.endAt)}</td><td class="num">${made(o)}</td></tr>`).join(''),
  list.map(o=>`<li class="gate-uptrend-row">${name(o)}<span>${side(o)}</span><span class="end">${made(o)}</span><small class="ls-close-entry muted">${kst(o.entryAt)} 진입 · ${esc(o.filled)}번 삼 · 평균 ${px(o.avg)} → ${px(o.mark)} · 익절 ${px(o.target)} · ${kst(o.endAt)} 정리${upAside(o)}</small></li>`).join(''));
}
function upClosedHTML(list,label){
 if(!list?.length)return '<p class="empty-small">아직 끝난 거래가 없습니다.</p>';
 const why=o=>esc(UP_REASON[o.reason]??o.reason),late=o=>fin(o.delayMs)?`${Math.round(o.delayMs/1000)}초`:'—';
 return both(label,'<th>정리</th><th>코인</th><th>방향</th><th class="num">첫 진입가</th><th class="num">신호 뒤</th><th class="num">배율 · 산 횟수</th><th>까닭</th><th class="num">손익</th>',
  list.map(o=>`<tr class="gate-uptrend-row"><td class="muted">${kst(o.exitAt)}</td><td>${name(o)}</td><td>${side(o)}${upAside(o)}</td><td class="num">${px(o.entryPx)}</td><td class="num">${late(o)}</td><td class="num">${esc(o.lev)}배 · ${esc(o.filled)}번</td><td>${why(o)}</td><td class="num">${made(o)}</td></tr>`).join(''),
  list.map(o=>`<li class="gate-uptrend-row">${name(o)}<span>${side(o)}</span><span class="end">${made(o)}</span><small class="ls-close-entry muted">${kst(o.entryAt)} → ${kst(o.exitAt)} · ${px(o.entryPx)} · ${esc(o.lev)}배 · ${esc(o.filled)}번 삼 · ${why(o)}${upAside(o)}</small></li>`).join(''));
}
const HOW={up:'신호 때 바로 1, 떨어질 때마다 2·4·9, 평균가 +0.8%에 전량 익절',rest:'신호가보다 2% 아래에 30분 지정가, 같은 추매, 산 만큼 익절폭도 넓게. 점수에 따라 108만~180만 원',restFlat:'바로 위와 같은 거래에 점수와 상관없이 144만 원(숏 72만 원)씩 넣었다면',now:'바로 4, 떨어질 때마다 2·4·6, 일부 익절 뒤 추적',other:'첫 방식 그대로, 비트코인이 횡보나 하락일 때'};
const total=s=>(s?.netKRW??0)+(s?.openKRW??0),trades=s=>`${esc(s?.trades??0)}건${fin(s?.winPct)?` · ${Number(s.winPct).toFixed(0)}%`:''}`,down=s=>s?.downKRW>0?'−'+man(s.downKRW,true):'—';
function upCompareHTML(p){
 const rows=['up','rest','restFlat','now','other'].map(id=>({id,...(p.arms?.[id]??p.views?.[id])})).filter(o=>o.stats),aside=id=>id==='other'?' <small class="muted">비교용</small>':'';
 return `<div class="paper-section"><h4>같은 신호, 다른 방식 <small>마지막 줄을 뺀 나머지는 비트코인 상승 때의 같은 신호입니다</small></h4>${both('상승장 단타 방식 비교','<th>방식</th><th class="num">누적 손익</th><th class="num">끝난 거래 · 승률</th><th class="num">가장 많이 빠졌을 때</th><th class="num">가장 나쁜 거래</th><th class="num">큰 손절</th>',
  rows.map(o=>`<tr class="gate-uptrend-row"><td><b>${esc(o.label)}</b>${aside(o.id)}<br><small class="muted">${HOW[o.id]}</small></td><td class="num"><b class="${cls(total(o.stats))}">${man(total(o.stats))}</b></td><td class="num">${trades(o.stats)}</td><td class="num">${down(o.stats)}</td><td class="num">${man(o.stats?.worstKRW)}</td><td class="num">${esc(o.stats?.finals??0)}번</td></tr>`).join(''),
  rows.map(o=>`<li class="gate-uptrend-row"><b>${esc(o.label)}</b><span>${aside(o.id)}</span><b class="end ${cls(total(o.stats))}">${man(total(o.stats))}</b><small class="ls-close-entry muted">${HOW[o.id]}<br>끝난 거래 ${trades(o.stats)} · 가장 많이 빠졌을 때 ${down(o.stats)} · 큰 손절 ${esc(o.stats?.finals??0)}번</small></li>`).join(''))}</div>`;
}
const FAILED={FINALS:'네 번 다 산 뒤의 손절이 두 번 나옴',LOSS:'누적 손실 100만 원 초과',NO_GAIN:'이익이 남지 않음'};
export function uptrendPaperHTML(p){
 if(!p)return '<p class="empty-small">상승장 단타 장부가 아직 준비되지 않았습니다.</p>';
 const main=p.arms?.[p.main]??{},s=main.stats??{},sum=total(s),up=p.btc?.trend==='up',v=p.review?.result,e=p.entry??{};
 return `<div class="copy-mode live"><span class="copy-chip">비트코인 상승장에서만 바로 사고 세 번까지 추매 · 가상 장부</span>
  <p class="muted">실제 주문은 내지 않습니다. ${kst(p.startedAt)}부터 기록합니다. 원금 ${man(p.capitalKRW,true)}, 한 코인에 최대 ${man(p.coinKRW,true)}, 동시 ${esc(p.rules?.maxOpen)}개입니다.${p.lastSignalAt?` 마지막 신호 ${kst(p.lastSignalAt)}.`:''}${p.error?` <span class="live-warn-text">시세를 읽지 못해 다시 시도합니다.</span>`:''}</p></div>
 <div class="copy-mode tn-budget gp-scanline"><span>${p.btc?`지금 비트코인 4시간 추세는 <b>${esc(TREND[p.btc.trend]??'확인 안 됨')}</b>입니다. ${up?'새 신호가 나오면 합계에 들어갑니다.':'상승이 될 때까지 합계에 들어가는 거래가 없습니다. 그동안의 신호는 아래 "상승장이 아닐 때"에 비교용으로만 적습니다.'}`:'비트코인 4시간 추세를 확인하는 중입니다.'}</span></div>
 <div class="paper-metrics live-metrics tn-metrics gate-listing-metrics">
  <div><span>누적 손익 (끝난 거래 + 보유)</span><strong class="${cls(sum)}">${man(sum)}</strong><small>${pct(fin(p.capitalKRW)?100*sum/p.capitalKRW:null)} · 끝난 거래 ${man(s.netKRW)}</small></div>
  <div><span>끝난 거래 · 승률</span><strong>${esc(s.trades??0)}건</strong><small>승률 ${fin(s.winPct)?Number(s.winPct).toFixed(0)+'%':'—'} · 한 건 평균 ${man(s.avgKRW)}</small></div>
  <div><span>가장 많이 빠졌을 때</span><strong>${down(s)}</strong><small>열린 손실 포함 · 나쁜 날 ${man(s.worstDayKRW)}</small></div>
  <div><span>네 번 다 산 뒤 손절</span><strong>${esc(s.finals??0)}번</strong><small>가장 나쁜 거래 ${man(s.worstKRW)}</small></div></div>
 <div class="copy-mode tn-budget gp-scanline"><span>${v?`${esc(v.trades)}건으로 판정: 합계 ${man(v.netKRW)} · ${v.pass===null?'<b>판정 보류</b>. 결과를 확인하지 못한 거래가 있어 합격도 불합격도 아닙니다.':v.pass?'<b class="paper-profit">1차 관찰 기준 충족</b>. 실계좌에 넣을 근거로는 부족합니다.':`<b class="paper-loss">불합격</b> (${esc(FAILED[v.why]??v.why)})`}${v.differs?` <b class="live-warn-text">그 뒤 바뀐 가격 자료로 다시 계산하면 결과가 달라, 이 판정은 쓰지 않아야 합니다.</b>`:''}`:`1차 관찰 기준은 끝난 거래 ${esc(p.review?.trades)}건에 합계 이익이고 네 번 다 산 뒤 손절이 ${esc(p.review?.maxFinals)}번 이하입니다. 그 손절이 ${esc(p.review?.stopFinals)}번 나오거나 누적 손실이 ${man(p.review?.stopKRW,true)}에 닿으면 바로 불합격입니다. 지금 ${esc(s.trades??0)}건입니다. 이익이 없는 방식도 절반쯤은 이 기준을 넘으므로, 넘더라도 더 지켜볼 만하다는 뜻일 뿐입니다.`}${s.unknown>0?` 결과를 확인하지 못한 거래 ${esc(s.unknown)}건은 합계에서 뺐습니다.`:''}${s.early>0?` 첫 1분 안에 추매까지 한 거래가 ${esc(s.early)}건 있습니다. 그 추매 가격은 진입 전의 것이었을 수 있습니다.`:''}</span></div>
 ${upCompareHTML(p)}
 <div class="paper-section"><h4>보유 중 <small>지금 정리한다고 쳤을 때, 비용 포함</small></h4>${upOpenHTML(main.open,'상승장 단타 보유')}</div>
 <div class="paper-section"><h4>끝난 거래 <small>최근 ${esc((main.closed??[]).length)}건 · 수수료·미끄러짐·펀딩 포함</small></h4>${upClosedHTML(main.closed,'상승장 단타 끝난 거래')}</div>
 <div class="paper-section"><h4>비교용: 상승장이 아닐 때 <small>합계와 판정에 넣지 않습니다</small></h4>${p.arms?.other?.open?.length?upOpenHTML(p.arms.other.open,'상승장이 아닐 때 보유'):''}${upClosedHTML(p.arms?.other?.closed,'상승장이 아닐 때 끝난 거래')}</div>
 ${e.signals?`<div class="paper-section"><p class="muted">신호 ${esc(e.signals)}건, 5분봉이 닫히고 평균 ${(e.delayMs/1000).toFixed(1)}초 뒤에 들어갔습니다.${fin(e.driftBp)?` 실제 호가로 산 값은 신호가보다 평균 ${pct(e.driftBp/100,2)}${e.driftBp>0?' 불리했습니다':e.driftBp<0?' 유리했습니다':'입니다'}.`:''}</p></div>`:''}`;
}

/** One page: read while it is on screen, twice a minute. */
function mount(root,into,hash,url,html,title){
 if(typeof document==='undefined'||!document.getElementById(root))return;
 const el=document.getElementById(into),visible=()=>location.hash===hash&&!document.hidden;let busy=false,seen=false;
 async function load(){
  if(busy)return;busy=true;
  try{const r=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error('HTTP_'+r.status);const d=await r.json();el.innerHTML=html(d.paper);seen=true}
  catch{if(!seen)el.innerHTML=`<p class="empty-small">${title} 장부를 불러오지 못했습니다. 자동으로 다시 시도합니다.</p>`}
  finally{busy=false}
 }
 if(visible())void load();
 setInterval(()=>{if(visible())void load()},30_000);
 window.addEventListener('hashchange',()=>{if(visible())void load()});
}
mount('gateDeepRoot','gateDeepPaper','#gatedeep','/api/gate/deep',deepPaperHTML,'깊은 지정가 단타');
mount('gateUptrendRoot','gateUptrendPaper','#gateup','/api/gate/uptrend',uptrendPaperHTML,'상승장 단타');
