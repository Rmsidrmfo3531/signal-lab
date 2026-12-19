// 가상 - 알트 추종 (Sung 2026-12-19 "비트코인이 반등하면 다른 종목들도 거의 오르는데 이것에 대한 눌림롱을 진행하고 싶어 물론
// 하락할 때는 반등숏을 하고 싶고", "한 번 테스트해보고 싶어 가상매매에 일단"): the BTC-led alt follow paper ledger
// (btc_follow_paper.mjs, GET /api/paper/btc-follow). Paper only: the one button closes a paper position, nothing else.
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fin=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
const money=v=>fin(v)?(Number(v)>=0?'+':'−')+'$'+Math.abs(Number(v)).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const usd=v=>fin(v)?'$'+Number(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const cls=v=>fin(v)?(Number(v)>0?'pos':Number(v)<0?'neg':''):'';
const px=v=>{if(!fin(v))return '—';const x=Number(v),a=Math.abs(x);return a>=1000?x.toLocaleString('en-US',{maximumFractionDigits:2}):a>=1?String(+x.toFixed(4)):String(+x.toPrecision(4))};
const kst=t=>fin(t)?new Date(Number(t)+9*3600000).toISOString().slice(5,16).replace('T',' '):'—';
const hold=m=>{const x=Math.max(0,Math.round(Number(m)||0));return x>=60?`${Math.floor(x/60)}시간 ${x%60}분`:`${x}분`};
const SIDE={1:'롱',[-1]:'숏'};
const REASON={STOP:'손절',TARGET:'익절',BTC_BREAK:'BTC 기준 이탈',TIME:'시간 종료',MANUAL:'수동 청산'};
const REGIME={1:'BTC 반등 중 · 알트 눌림 롱 대기',[-1]:'BTC 하락 중 · 알트 반등 숏 대기',0:'BTC 방향 없음 · 대기'};

export function followHTML(s,now=Date.now()){
 if(!s?.ok){return `<p class="empty-small">${esc(s?.reason==='BTC_FOLLOW_PAPER_OFF'?'가상 알트 추종이 꺼져 있습니다 (BTC_FOLLOW_PAPER=off).':'가상 알트 추종 장부를 준비하는 중입니다.')}</p>`}
 const net=s.equityUSD-s.capitalUSD,ret=s.capitalUSD?net/s.capitalUSD*100:0,reg=s.lastRegime;
 const open=s.positions.length?s.positions.map(p=>`<div class="live-pos-card"><div class="live-pos-head"><b>${esc(p.symbol)}</b> <span class="${p.side>0?'pos':'neg'}">${SIDE[p.side]}</span>
   <span class="${cls(p.unrealizedUSD)}">${money(p.unrealizedUSD)}</span>
   <button type="button" class="outline-btn small" data-bf-close="${esc(p.key)}" data-symbol="${esc(p.symbol)}" data-side="${p.side}">전량 청산</button></div>
  <div class="section-note">진입 ${px(p.entry)} · 현재 ${px(p.mark)} · 손절 ${px(p.stop)} · 익절 ${px(p.target)} · BTC 기준 ${px(p.btcSwing)} · 상관 ${esc(p.corr)} · ${hold(p.heldMin)} 보유 · 명목 ${usd(p.notionalUSD)}</div></div>`).join(''):'<p class="empty-small">보유 중인 가상 포지션이 없습니다.</p>';
 const rows=(s.recent||[]).slice(0,40).map(r=>`<tr><td>${kst(r.exitAt)}</td><td>${esc(r.symbol)}</td><td class="${r.side>0?'pos':'neg'}">${SIDE[r.side]}</td><td>${px(r.entry)} → ${px(r.exit)}</td><td>${esc(REASON[r.reason]||r.reason)}</td><td>${hold(r.holdMin)}</td><td class="${cls(r.netUSD)}">${money(r.netUSD)}</td></tr>`).join('');
 const days=Object.entries(s.daily||{}).sort((a,b)=>a[0]<b[0]?1:-1).slice(0,14).map(([d,x])=>`<span class="copy-chip ${cls(x.netUSD)}">${esc(d.slice(5))} ${money(x.netUSD)} · ${x.trades}건</span>`).join(' ');
 const L=s.bySide?.LONG,S=s.bySide?.SHORT;
 return `<section class="paper-section tn-summary">
  <div class="tn-summary-head"><h4>가상 알트 추종 손익 · 실제 주문 없음</h4><span class="gu-condition">BTC 반등 때 알트 눌림 롱 · BTC 하락 때 알트 반등 숏</span></div>
  <div class="paper-metrics live-metrics tn-metrics">
   <div><span>평가 자산</span><strong>${usd(s.equityUSD)}</strong><small>시작 ${usd(s.capitalUSD)}</small></div>
   <div><span>총손익</span><strong class="${cls(net)}">${money(net)}</strong><small class="${cls(ret)}">${ret>=0?'+':''}${ret.toFixed(2)}%</small></div>
   <div><span>실현 · 미실현</span><strong class="${cls(s.realizedUSD)}">${money(s.realizedUSD)}</strong><small class="${cls(s.unrealizedUSD)}">${money(s.unrealizedUSD)}</small></div>
   <div><span>거래 · 승률</span><strong>${esc(s.trades)}건</strong><small>${fin(s.winRatePct)?Number(s.winRatePct).toFixed(1)+'%':'—'} · 롱 ${L?.trades??0} / 숏 ${S?.trades??0}</small></div>
   <div><span>수수료 · 펀딩비</span><strong>${usd(s.feesUSD)}</strong><small>펀딩 ${money(-s.fundingUSD)}</small></div>
  </div>
 </section>
 <div class="copy-mode tn-budget gp-scanline" role="status"><span class="copy-chip gp-scan on">${esc(REGIME[reg?.side??0])}</span>
  ${reg?.swing?`BTC 기준 ${reg.side>0?'저점':'고점'} ${px(reg.swing)} · `:''}마지막 판단 ${esc(kst(s.lastScan?.at))} KST · 1시간봉 마감 1분 뒤 판단 · 손절·익절은 10초마다 확인</div>
 <div class="paper-section"><h4>보유 중 <small>${s.positions.length}/${esc(s.rules?.maxOpen)}개</small></h4>${open}</div>
 ${days?`<div class="paper-section"><h4>날짜별 손익 <small>한국 시간</small></h4><div>${days}</div></div>`:''}
 <div class="paper-section"><h4>종료된 거래 <small>최근 ${Math.min(40,s.recent?.length||0)}건</small></h4>${rows?`<div class="table-wrap"><table class="mini-table"><thead><tr><th>청산</th><th>종목</th><th>방향</th><th>가격</th><th>사유</th><th>보유</th><th>손익</th></tr></thead><tbody>${rows}</tbody></table></div>`:'<p class="empty-small">아직 종료된 거래가 없습니다.</p>'}</div>
 <details class="paper-settings-fold"><summary>규칙 · 가상 전용</summary>
  <p class="section-note">BTC가 최근 ${esc(s.rules?.lookback)}시간 안의 저점(고점)에서 ${esc(s.rules?.rallyPct)}% 이상 되돌아오고 1시간 EMA${esc(s.rules?.emaLen)} 위(아래)에서 마감하면, 최근 30일 BTC와의 상관이 ${esc(s.rules?.minCorr)} 이상인 알트 중 따라 움직인 뒤 그 움직임의 ${Math.round((s.rules?.depth||0)*100)}% 이상을 되돌리고 다시 돌아서는 종목에 들어갑니다.</p>
  <p class="section-note">손절은 눌림 저점(고점), 익절은 ${s.rules?.exit==='r2'?'손절폭의 2배':'직전 고점(저점)'}, BTC가 시작 저점(고점)을 깨거나 ${esc(s.rules?.maxBars)}시간이 지나면 정리합니다. 종목당 한 포지션, 동시 ${esc(s.rules?.maxOpen)}개, 포지션당 명목 = 시작 자산 × ${esc(s.rules?.notionalMult)} (10배). 수수료·미끄러짐 한쪽 ${esc(s.rules?.costsPerSidePct)}%, 펀딩비는 Gate 펀딩 비율로 반영합니다.</p>
  <p class="section-note">대상: ${esc((s.rules?.alts||[]).join(', '))}. 시작 ${esc(kst(s.startedAt))} KST. 실계좌·가상 - Gate·가상 비교와 완전히 따로 계산합니다.</p>
 </details>`;
}

if(typeof document!=='undefined'&&$('btcFollowRoot')){
 const root=$('btcFollowRoot'),badge=$('navFollowMode');let last=null,busy=false;
 const visible=()=>location.hash==='#gatefollow'&&!document.hidden;
 async function load(force=false){
  if((!visible()&&!force)||busy)return;busy=true;
  try{const r=await fetch('/api/paper/btc-follow',{cache:'no-store'});last=await r.json();
   if(!root.contains(document.activeElement))root.innerHTML=followHTML(last);
   if(badge)badge.textContent=last?.ok?String(last.positions?.length??0)+'개':'OFF';
  }catch{if(!last)root.innerHTML='<p class="empty-small">가상 알트 추종 장부를 불러오지 못했습니다. 자동으로 다시 시도합니다.</p>'}
  finally{busy=false}
 }
 void load(true);
 setInterval(()=>void load(),10000);
 window.addEventListener('hashchange',()=>void load());
 root.addEventListener('click',async e=>{
  const b=e.target.closest('[data-bf-close]');if(!b)return;
  if(!confirm(`가상 ${b.dataset.symbol} ${SIDE[b.dataset.side]} 포지션을 전량 청산할까요?\n가상 장부만 닫히고 실계좌에는 아무 주문도 나가지 않습니다.`))return;
  b.disabled=true;
  try{const r=await fetch('/api/paper/btc-follow/close',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key:b.dataset.bfClose,confirm:'CLOSE_BTC_FOLLOW_PAPER'})});
   const d=await r.json().catch(()=>({}));if(!r.ok||!d.ok)alert(d.error==='POSITION_NOT_FOUND'?'이미 종료된 가상 포지션입니다':'청산 요청 실패 ('+(d.error||r.status)+')')}
  finally{await load(true)}
 });
}
