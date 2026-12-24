// 상장 뒤 숏 (Sung 2026-12-23 "다른 대안을 꺼내봐야지"): its own page. A paper ledger only: what large exchanges listed, when it would sell
// each coin short, what it holds and what became of the trades. Nothing on this page places an order.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fin=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
const money=(v,d=0)=>fin(v)?(Number(v)>0?'+':Number(v)<0?'−':'')+'$'+Math.abs(Number(v)).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
const usd=v=>fin(v)?'$'+Number(v).toLocaleString('en-US',{maximumFractionDigits:0}):'—';
const pct=(v,d=1)=>fin(v)?`${Number(v)>0?'+':Number(v)<0?'−':''}${Math.abs(Number(v)).toFixed(d)}%`:'—';
const cls=v=>fin(v)?(Number(v)>0?'paper-profit':Number(v)<0?'paper-loss':''):'';
const px=v=>{if(!fin(v))return '—';const x=Number(v),a=Math.abs(x);return a>=1000?x.toLocaleString('en-US',{maximumFractionDigits:1}):a>=1?String(+x.toFixed(4)):String(+x.toPrecision(4))};
const kst=t=>{if(!fin(t))return '—';const d=new Date(Number(t)+9*3600000);return `${d.getUTCMonth()+1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`};
const VENUE={upbit:'업비트',bithumb:'빗썸','binance-spot':'바이낸스 현물','binance-futures':'바이낸스 선물',coinbase:'코인베이스'};
export const LISTING_REASON={TIME:'7일 뒤 정리',STOP:'손절 (+30%)',FUNDING:'펀딩을 5% 내서 정리',GONE:'거래가 끊겨 정리'};
const SKIP={NOT_ON_GATE:'Gate에 없음',EXCLUDED:'주식·스테이블코인과 이름이 겹쳐 제외',TOO_YOUNG:'Gate에 상장된 지 7일이 안 됨',OTHER_COIN:'이름만 같은 다른 코인',SAME_COIN:'이미 들고 있음',SLOTS_FULL:'열 자리가 다 참',NO_CANDLE:'Gate 시세 없음',NO_PRICE:'상장 가격을 확인하지 못함'};
const name=e=>esc(String(e.symbol??e.base??'').replace(/USDT$/,'')),venue=e=>esc(`${VENUE[e.venue]??e.venue}${e.venue==='upbit'&&e.market?` ${String(e.market).split('-')[0]==='KRW'?'원화':String(e.market).split('-')[0]}`:''}`);
/** Listed, but not in the sums. */
const aside=e=>e.late?' <small class="live-warn-text">늦게 발견 · 합계에서 뺌</small>':e.counted===false?' <small class="muted">거래대금 적음 · 합계에서 뺌</small>':'';
/** The phone's list and the desktop's table of the same rows, as the other lists of the Gate pages. */
const both=(label,head,rows,items)=>`<ul class="copy-list only-mob">${items}</ul><div class="copy-table-scroll" role="region" aria-label="${label}" tabindex="0"><table class="copy-table only-desk"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
function waitingHTML(list){
 if(!list?.length)return '<p class="empty-small">하루를 기다리는 상장이 없습니다.</p>';
 return both('상장 뒤 숏 진입 예정','<th>코인</th><th>상장된 곳</th><th>첫 거래</th><th>숏 진입 예정</th>',
  list.map(e=>`<tr class="gate-listing-row"><td><b>${name(e)}</b></td><td>${venue(e)}</td><td class="muted">${kst(e.t0)}</td><td>${kst(e.entryAt)}</td></tr>`).join(''),
  list.map(e=>`<li class="gate-listing-row"><b>${name(e)}</b><span>${venue(e)}</span><b class="end">${kst(e.entryAt)}</b><small class="ls-close-entry muted">첫 거래 ${kst(e.t0)}</small></li>`).join(''));
}
function openHTML(list){
 if(!list?.length)return '<p class="empty-small">들고 있는 포지션이 없습니다.</p>';
 return both('상장 뒤 숏 보유','<th>코인</th><th>상장된 곳</th><th>진입</th><th class="num">진입가 → 지금</th><th class="num">손절가</th><th>정리 예정</th><th class="num">손익</th>',
  list.map(e=>`<tr class="gate-listing-row"><td><b>${name(e)}</b></td><td>${venue(e)}${aside(e)}</td><td class="muted">${kst(e.entryAt)}</td><td class="num">${px(e.trade.entry)} → ${px(e.trade.mark)}</td><td class="num">${px(e.trade.stopPrice)}</td><td class="muted">${kst(e.trade.endAt)}</td><td class="num"><b class="${cls(e.netUSD)}">${money(e.netUSD)}</b> <small class="muted">${pct(e.trade.net*100)}</small></td></tr>`).join(''),
  list.map(e=>`<li class="gate-listing-row"><b>${name(e)}</b><span>${venue(e)}</span><b class="end ${cls(e.netUSD)}">${money(e.netUSD)} <small class="muted">${pct(e.trade.net*100)}</small></b><small class="ls-close-entry muted">${kst(e.entryAt)} 진입 · ${px(e.trade.entry)} → ${px(e.trade.mark)} · 손절 ${px(e.trade.stopPrice)} · ${kst(e.trade.endAt)} 정리${aside(e)}</small></li>`).join(''));
}
function closedHTML(list){
 if(!list?.length)return '<p class="empty-small">아직 끝난 거래가 없습니다.</p>';
 const why=e=>esc(LISTING_REASON[e.trade.reason]??e.trade.reason);
 return both('상장 뒤 숏 끝난 거래','<th>정리</th><th>코인</th><th>상장된 곳</th><th class="num">진입가 → 정리가</th><th>까닭</th><th class="num">손익</th>',
  list.map(e=>`<tr class="gate-listing-row"><td class="muted">${kst(e.trade.out)}</td><td><b>${name(e)}</b></td><td>${venue(e)}</td><td class="num">${px(e.trade.entry)} → ${px(e.trade.exit)}</td><td>${why(e)}${aside(e)}</td><td class="num"><b class="${cls(e.netUSD)}">${money(e.netUSD)}</b> <small class="muted">${pct(e.trade.net*100)}</small></td></tr>`).join(''),
  list.map(e=>`<li class="gate-listing-row"><b>${name(e)}</b><span>${venue(e)}</span><b class="end ${cls(e.netUSD)}">${money(e.netUSD)} <small class="muted">${pct(e.trade.net*100)}</small></b><small class="ls-close-entry muted">${kst(e.entryAt)} → ${kst(e.trade.out)} · ${px(e.trade.entry)} → ${px(e.trade.exit)} · ${why(e)}${aside(e)}</small></li>`).join(''));
}
export function listingPaperHTML(p){
 if(!p)return '<p class="empty-small">상장 뒤 숏 장부가 아직 준비되지 않았습니다.</p>';
 const s=p.stats??{},a=p.all??{},total=(s.netUSD??0)+(p.openUSD??0),held=(p.open||[]).filter(e=>e.counted!==false&&!e.late).length,skips=Object.entries((p.skipped||[]).reduce((o,x)=>(o[x.reason]=(o[x.reason]??0)+1,o),{})).sort((x,y)=>y[1]-x[1]).map(([r,n])=>`${esc(SKIP[r]??r)} ${n}건`).join(' · ');
 const down=Object.keys(p.errors||{}).map(v=>esc(VENUE[v]??v)),polled=Math.max(0,...Object.values(p.polledAt||{}));
 return `<div class="copy-mode live"><span class="copy-chip">상장 뒤 숏 + BTC 롱 · 가상 장부</span>
  <p class="muted">실제 주문은 내지 않습니다. ${kst(p.from)}부터, 규칙을 정할 때 보지 않은 기간만 셉니다. 원금 ${usd(p.capitalUSD)}, 한 건에 숏 ${usd(p.amountUSD)}과 같은 금액의 BTC 롱입니다.${polled?` 새 상장 확인 ${kst(polled)}.`:''}${down.length?` <span class="live-warn-text">${down.join(', ')} 목록을 읽지 못해 다시 시도합니다.</span>`:''}${p.error?` <span class="live-warn-text">시세를 읽지 못해 다시 시도합니다.</span>`:''}</p></div>
 <div class="paper-metrics live-metrics tn-metrics gate-listing-metrics">
  <div><span>누적 손익 (끝난 거래 + 보유)</span><strong class="${cls(total)}">${money(total)}</strong><small>${pct(fin(p.capitalUSD)?100*total/p.capitalUSD:null)} · 끝난 거래 ${money(s.netUSD)}</small></div>
  <div><span>끝난 거래 · 승률</span><strong>${esc(s.trades??0)}건</strong><small>승률 ${fin(s.winPct)?Number(s.winPct).toFixed(0)+'%':'—'} · 한 건 평균 ${pct(s.avgPct)}</small></div>
  <div><span>보유 중</span><strong>${esc(held)}건</strong><small class="${cls(p.openUSD)}">${money(p.openUSD)}</small></div>
  <div><span>가장 많이 빠졌을 때</span><strong>${s.maxDrawdownUSD>0?'−'+usd(s.maxDrawdownUSD):'—'}</strong><small>손익비 ${fin(s.profitFactor)?Number(s.profitFactor).toFixed(2):'—'} · 손절 ${esc(s.stops??0)}건</small></div></div>
 <div class="copy-mode tn-budget gp-scanline"><span>하루 거래대금이 100만 달러를 넘는 코인만 센 결과입니다. 거래대금이 적은 코인까지 모두 세면 끝난 거래 ${esc(a.trades??0)}건, 승률 ${fin(a.winPct)?Number(a.winPct).toFixed(0)+'%':'—'}, <b class="${cls(a.netUSD)}">${money(a.netUSD)}</b>입니다.</span></div>
 ${p.review?`<div class="copy-mode tn-budget gp-scanline"><span>${p.review.result?`${esc(p.review.result.trades)}건으로 판단: 한 건 평균 ${pct(p.review.result.avgPct)} · ${p.review.result.good?'<b class="paper-profit">기준 충족</b>':'<b class="paper-loss">기준 미달</b>'}`:`실계좌에 넣을지는 끝난 거래 ${esc(p.review.trades)}건이 쌓이면 판단합니다. 지금 ${esc(s.trades??0)}건입니다. 기준은 합계 이익이고 한 건 평균 +${esc(p.review.avgPct)}% 이상입니다.`}</span></div>`:''}
 <div class="paper-section"><h4>진입 예정 <small>상장 하루 뒤에 숏</small></h4>${waitingHTML(p.waiting)}</div>
 <div class="paper-section"><h4>보유 중 <small>수수료·펀딩 포함</small></h4>${openHTML(p.open)}</div>
 <div class="paper-section"><h4>끝난 거래 <small>최근 ${esc((p.closed||[]).length)}건 · 수수료·미끄러짐·펀딩 포함</small></h4>${closedHTML(p.closed)}</div>
 ${skips?`<div class="copy-mode tn-budget gp-scanline">건너뛴 상장: ${skips}</div>`:''}`;
}

if(typeof document!=='undefined'&&document.getElementById('gateListingRoot')){
 const el=document.getElementById('gateListingPaper'),visible=()=>location.hash==='#gatelisting'&&!document.hidden;let busy=false,seen=false;
 async function load(){
  if(busy)return;busy=true;
  try{const r=await fetch('/api/gate/listing',{cache:'no-store',signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error('HTTP_'+r.status);const d=await r.json();el.innerHTML=listingPaperHTML(d.paper);seen=true}
  catch{if(!seen)el.innerHTML='<p class="empty-small">상장 뒤 숏 장부를 불러오지 못했습니다. 자동으로 다시 시도합니다.</p>'}
  finally{busy=false}
 }
 if(visible())void load();
 setInterval(()=>{if(visible())void load()},60_000);
 window.addEventListener('hashchange',()=>{if(visible())void load()});
}
