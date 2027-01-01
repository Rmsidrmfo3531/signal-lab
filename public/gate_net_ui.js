// 급락 그물 (Sung 2026-12-22 "표시를 단타 급변이 아닌 다른 걸로 표시해줘"): its own page and its own badge. The real-account
// switch (POST /api/gate/net/arm|disarm|flatten), what it holds and closed, and the paper ledger that always runs beside it.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fin=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
const money=v=>fin(v)?(Number(v)>0?'+':Number(v)<0?'−':'')+'$'+Math.abs(Number(v)).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const usd=v=>fin(v)?'$'+Number(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const pct=v=>fin(v)?`${Number(v)>=0?'+':'−'}${Math.abs(Number(v)).toFixed(2)}%`:'—';
const cls=v=>fin(v)?(Number(v)>0?'paper-profit':Number(v)<0?'paper-loss':''):'';
const px=v=>{if(!fin(v))return '—';const x=Number(v),a=Math.abs(x);return a>=1000?x.toLocaleString('en-US',{maximumFractionDigits:2}):a>=1?String(+x.toFixed(4)):String(+x.toPrecision(4))};
const kst=t=>fin(t)?new Date(Number(t)+9*3600000).toISOString().slice(5,16).replace('T',' '):'—';
const side=d=>d==='LONG'||d===1?'<span class="paper-profit">롱</span>':'<span class="paper-loss">숏</span>';
const left=ms=>{const m=Math.max(0,Math.round(ms/60000));return m>=60?`${Math.floor(m/60)}시간 ${m%60}분`:`${m}분`};

export const NET_BADGE='<span class="vp-badge net" title="4시간봉마다 급락·급등 자리에 지정가를 미리 걸고, 체결되면 다음 4시간봉 시작에 정리 (단타와 별개)">급락 그물</span>';
export const NET_REASON={NEXT_OPEN:'4시간봉 마감 정리',FLATTEN:'직접 전부 정리',BY_HAND:'Gate에서 직접 청산'};
const SKIP={OTHER_POSITION:'다른 포지션·주문 있음',SCALP_HOLDS:'단타 보유 중',MARGIN:'증거금 부족',SEATS:'이번 봉 자리가 참',MIN_ORDER:'최소 주문금액이 더 큼',NOT_TRADABLE:'거래 불가',DELISTING_SOON:'상장폐지 예정',MARGIN_SETUP:'교차 마진 설정 실패',UNSETTLED:'지난 봉 정리 중'};
const REJECT={PRICE_DEVIATE:'가격이 멀어 거래소가 거절 (가까워지면 다시 주문)',POST_ONLY:'이미 지나간 가격',MISSED:'주문 전에 가격이 지나감'};
const SCALE_KO={.25:'1/4 크기',.5:'1/2 크기',1:'1배 크기',2:'2배 크기',3:'3배 크기 (주문 1개 = 계좌 1%)'};
// The loss at which it turns itself off, in % of the account, for one size.
const stopOf=(live,size)=>Math.min(size*(live?.stopPct??8),live?.stopMaxPct??10);
const count=(list,key)=>Object.entries(list.reduce((o,x)=>(o[x[key]]=(o[x[key]]??0)+1,o),{}));

/** One card of a position the runner holds; the same card on this page and in Gate 단타 · 보유 중. */
export function netPositionCardHTML(p,{now=Date.now()}={}){
 const move=fin(p.mark)&&fin(p.avg)?(p.direction==='LONG'?1:-1)*(p.mark/p.avg-1)*100:null;
 return `<article class="paper-trade live-position gate-net-card">
 <header><b>${esc(p.symbol)}</b>${NET_BADGE}${side(p.direction)}<span class="muted">${kst(p.openedAt)} 체결</span></header>
 <div class="paper-trade-values live-values">
  <span>평단<b>${px(p.avg)}</b></span>
  <span>현재가<b>${px(p.mark)}</b></span>
  <span>금액<b>${usd(p.notionalUSD)}</b><small>${esc((p.keys||[]).length)}개 주문 체결</small></span>
  <span>미실현<b class="${cls(p.unrealized)}">${money(p.unrealized)}</b><small>${pct(move)}</small></span>
 </div>
 <p class="muted">손절 없이 ${kst(p.closeAt)} KST(약 ${left(p.closeAt-now)} 뒤)에 자동으로 정리합니다.</p>
</article>`;
}
function tiles(s){
 return `<div><span>누적 손익</span><strong class="${cls(s.net)}">${money(s.net)}</strong><small class="${cls(s.netPct)}">${pct(s.netPct)}</small></div>
 <div><span>거래 · 승률</span><strong>${esc(s.trades)}건</strong><small>${fin(s.winPct)?Number(s.winPct).toFixed(1)+'%':'—'}</small></div>
 <div><span>체결된 4시간봉</span><strong>${esc(s.bars)}개</strong><small>가장 좋은 봉 ${money(s.bestBar)}${fin(s.bestBarSharePct)?` (${Number(s.bestBarSharePct).toFixed(0)}%)`:''}</small></div>
 <div><span>최대 낙폭 (정리 기준)</span><strong class="${cls(s.mdd)}">${money(s.mdd)}</strong><small>손익비 ${fin(s.profitFactor)?Number(s.profitFactor).toFixed(2):'—'}</small></div>`;
}
const days=d=>Object.entries(d||{}).sort((a,b)=>a[0]<b[0]?1:-1).slice(0,14).map(([k,x])=>`<span class="copy-chip ${cls(x.net)}">${esc(k.slice(5))} ${money(x.net)} · ${esc(x.trades)}건</span>`).join(' ');

/** The real-account part: switch, state, positions and closed trades. */
export function netLiveHTML(live,{now=Date.now(),scale=null,longOnly=null}={}){
 if(!live)return '<div class="copy-mode live"><p class="empty-small">Gate.io 실계좌가 연결되어 있지 않아 가상 장부만 계산합니다.</p></div>';
 const on=live.armed===true,pick=on?live.scale:scale??live.scale??.25,onlyLong=on?live.longOnly===true:(longOnly??live.longOnly??true),eq=live.equityUSD??live.baseUSD;
 const sizes=on?`<b>${esc(SCALE_KO[live.scale]??live.scale+'배')}</b> · <b>${esc(netSideKo(onlyLong))}</b>`:`<label>주문 크기 ${netScaleSelectHTML(live)}</label> <label>방향 ${netSideSelectHTML(live)}</label>`;
 const o=live.orders||{},state=!on?(live.stop?`<span class="live-warn-text">손실 한도에 닿아 꺼졌습니다 (${money(live.stop.netUSD)})</span>`:'켜면 다음 4시간봉부터 주문을 겁니다')
  :live.round?.capped?`<span class="live-warn-text">한 봉 체결 상한 ${esc(live.rules?.fills??15)}개에 닿아 나머지 주문을 거뒀습니다 · 다음 주문 ${kst(live.nextAt)} KST</span>`
  :live.round?.blocked==='MARGIN'?'<span class="live-warn-text">증거금이 부족해 이번 4시간봉은 주문하지 않았습니다</span>'
  :o.open||o.waiting?`걸린 주문 ${esc(o.open)}개${o.waiting?` · 가격이 가까워지면 넣을 주문 ${esc(o.waiting)}개`:''}`:`다음 주문 ${kst(live.nextAt)} KST`;
 const skipped=count(live.skipped||[],'reason').map(([k,n])=>`${esc(SKIP[k]??k)} ${n}개`).join(' · ');
 const rejects=Object.entries(live.rejects||{}).map(([k,n])=>`${esc(REJECT[k]??k)} ${esc(n)}건`).join(' · ');
 const pos=(live.positions||[]).map(p=>netPositionCardHTML(p,{now})).join('');
 const rows=(live.closed||[]).slice(0,40).map(t=>`<tr><td>${kst(t.closedAt)}</td><td>${esc(t.symbol)}</td><td>${side(t.direction)}</td><td>${px(t.entry)} → ${px(t.exit)}</td><td>${usd(t.notionalUSD)}</td><td>${esc(NET_REASON[t.reason]??t.reason)}</td><td class="${cls(t.netUSD)}">${money(t.netUSD)}</td></tr>`).join('');
 return `<div class="copy-mode live"><span class="copy-chip">급락 그물 · 실계좌</span>
  <div class="copy-switches"><span class="copy-switch">${on?'<b class="copy-state on">● ON</b><button type="button" class="outline-btn small danger-btn" data-net="disarm">중지</button>':'<b class="copy-state off">○ OFF</b><button type="button" class="outline-btn small" data-net="arm">시작</button>'}</span></div>
  <p class="muted">${sizes} · ${state}${live.late&&now%14400000>60000?` · <span class="live-warn-text">지난 정리 ${esc(live.late)}건을 다시 시도하는 중입니다</span>`:''}${live.error?` · <span class="live-warn-text">확인 필요: ${esc(live.error)}</span>`:''}${live.accountError?` · <span class="live-warn-text">${esc(live.accountError)}</span>`:''}</p>
  ${pos?'<button type="button" class="ghost small" data-net="flatten">지금 전부 정리하고 끄기</button>':''}<span class="copy-msg" data-net-msg></span></div>
 <div class="paper-metrics live-metrics tn-metrics">${tiles(live.stats||{})}
  <div><span>미실현</span><strong class="${cls(live.unrealizedUSD)}">${money(live.unrealizedUSD)}</strong><small>보유 ${esc((live.positions||[]).length)}개</small></div>
  <div><span>주문 1개 금액</span><strong>${usd(live.slotUSD??(fin(eq)?eq*pick/300:null))}</strong><small>계좌 ${usd(eq)}의 1/300 × ${esc(pick)}</small></div>
  <div><span>자동 정지 한도</span><strong>${fin(live.stopLimitUSD)?'−'+usd(on?live.stopLimitUSD:fin(eq)?eq*stopOf(live,pick)/100:null):'—'}</strong><small>켠 뒤 누적 ${money(live.realizedSinceArm)}</small></div>
  <div><span>걸린 주문</span><strong>${esc(o.open??0)}개</strong><small>${o.waiting?`가격 대기 ${esc(o.waiting)}개`:`다음 4시간봉 ${kst(live.nextAt)}`}</small></div>
  ${on&&live.round?.looked?`<div><span>고른 종목</span><strong>${esc(live.round.picked)}개</strong><small>후보 ${esc(live.round.looked)}개 · 체결 ${esc(Number(live.round.filledUnits??0).toFixed(1))}/${esc(live.rules?.fills??15)}</small></div>`:''}</div>
 ${skipped||rejects?`<div class="paper-section"><p class="muted">${skipped?`이번 봉에서 제외: ${skipped}`:''}${skipped&&rejects?'<br>':''}${rejects?`누적 거절: ${rejects}`:''}</p></div>`:''}
 <div class="paper-section"><h4>보유 중 <small>${esc((live.positions||[]).length)}개</small></h4><div class="paper-grid live-grid">${pos||'<p class="empty-small">보유 중인 급락 그물 포지션이 없습니다.</p>'}</div></div>
 ${days(live.stats?.days)?`<div class="paper-section"><h4>날짜별 손익 <small>한국 시간</small></h4><div>${days(live.stats.days)}</div></div>`:''}
 <div class="paper-section"><h4>종료된 거래 <small>최근 ${Math.min(40,(live.closed||[]).length)}건 · 수수료·펀딩비 포함</small></h4>${rows?`<div class="table-wrap"><table class="mini-table"><thead><tr><th>정리</th><th>종목</th><th>방향</th><th>가격</th><th>금액</th><th>사유</th><th>손익</th></tr></thead><tbody>${rows}</tbody></table></div>`:'<p class="empty-small">아직 종료된 거래가 없습니다.</p>'}</div>`;
}
/** The paper part: same orders on every coin of the list, no real order. */
export function netPaperHTML(p){
 if(!p)return '<p class="empty-small">가상 장부를 준비하는 중입니다.</p>';
 const a=p.all||{},f=p.fit||{},r=p.round;
 const line=(name,x,h)=>`<tr><td>${name}</td><td>${esc(x.trades??0)}건</td><td>${fin(x.winPct)?Number(x.winPct).toFixed(1)+'%':'—'}</td><td class="${cls(x.net)}">${money(x.net)} (${pct(x.netPct)})</td><td class="${cls(h?.net)}">${money(h?.net)} (${pct(h?.netPct)})</td></tr>`;
 const rows=(p.recent||[]).slice(0,30).map(t=>`<tr><td>${kst(t.exitAt)}</td><td>${esc(t.symbol)}</td><td>${side(t.side)}</td><td>${px(t.price)} → ${px(t.exit)}</td><td class="${cls(t.net)}">${money(t.net)}</td></tr>`).join('');
 return `<div class="paper-metrics live-metrics tn-metrics">${tiles(a)}</div>
 <div class="copy-mode tn-budget gp-scanline" role="status">${r?`이번 4시간봉 ${esc(r.coins)}개 종목 · 가상 주문 ${esc(r.orders)}개 · `:'첫 종목 목록을 만드는 중입니다 · '}다음 계산 ${kst(p.nextAt)} KST${p.error?` · <span class="live-warn-text">확인 필요: ${esc(p.error)}</span>`:''}</div>
 <div class="table-wrap"><table class="mini-table"><thead><tr><th>가상 장부</th><th>거래</th><th>승률</th><th>보통 비용</th><th>나쁜 비용</th></tr></thead><tbody>${line(`${esc(p.coins??40)}개 종목 전부`,a,p.allHarsh)}${p.study?line(`그중 거래대금 상위 ${esc(p.studyCoins)}개만`,p.study,p.studyHarsh):''}${p.fitLong?line(`실계좌 ${esc(SCALE_KO[p.fitScale]??'')}로 고른 종목만 (롱 전용 · 권장)`,p.fitLong,p.fitLongHarsh):''}${line(`실계좌 ${esc(SCALE_KO[p.fitScale]??'')}로 고른 종목만 (롱+숏)`,f,p.fitHarsh)}</tbody></table></div>
 ${days(a.days)?`<div class="paper-section"><h4>날짜별 손익 <small>한국 시간</small></h4><div>${days(a.days)}</div></div>`:''}
 ${rows?`<details class="paper-settings-fold"><summary>최근 가상 거래</summary><div class="table-wrap"><table class="mini-table"><thead><tr><th>정리</th><th>종목</th><th>방향</th><th>가격</th><th>손익</th></tr></thead><tbody>${rows}</tbody></table></div></details>`:''}
 <p class="muted">약 900만 원(${usd(p.capitalUSD)})으로 ${kst(p.startedAt)} KST부터 계산합니다. 실제 주문은 없습니다.</p>`;
}

/** The order size and direction picked on either page (Gate 단타 · 스위치 or 급락 그물), until it is turned on. */
export const netPick={scale:null,longOnly:null};
/** Asks, then turns it on / off / flat. Returns null when done, 'CANCELLED', or what went wrong in words. */
export async function netAction(action,live){
 const size=netPick.scale??live?.scale??.25,longOnly=netPick.longOnly??live?.longOnly??true,eq=live?.equityUSD??live?.baseUSD,pct=stopOf(live,size),R=live?.rules??{};
 const sideLine=longOnly?`· 【롱 전용 · 권장】 거래대금 상위 ${R.longN??300}개 중 평소 4시간 변동폭 ${100*(R.minAtr??.04)}% 이상 · 최근 하루 ${100*(R.maxUp??.1)}% 이하인 코인만 롱으로 최대 ${R.seats??70}자리를 채웁니다 (숏 주문 없음)`
  :`· 거래대금 상위 ${R.longN??300}개 중 평소 4시간 변동폭 ${100*(R.minAtr??.04)}% 이상인 코인만 고릅니다. 롱은 하루 ${100*(R.maxUp??.1)}% 넘게 오른 코인을 빼고, 숏은 상위 ${R.shortN??40}개만 1/3 크기로 겁니다`;
 const shortWarn=longOnly?'':' 숏은 급등하면 주문 금액보다 크게 잃을 수 있습니다';
 const ask={arm:`【급락 그물】을 ${SCALE_KO[size]} · ${netSideKo(longOnly)}으로 켤까요? (실계좌)\n· 다음 4시간봉부터 Gate.io 실계좌에 지정가 주문이 나갑니다\n${sideLine}\n· 주문 1개 = 계좌의 ${(size/3).toFixed(2)}%${fin(eq)?`(약 $${(eq*size/300).toFixed(1)})`:''}, 한 봉에 주문 ${R.fills??15}개 금액만큼 체결되면 나머지는 취소합니다\n· 체결되면 손절 없이 다음 4시간봉 시작에 정리합니다\n· 켠 뒤 실현 손실이 계좌의 ${pct.toFixed(0)}%${fin(eq)?`(약 $${(eq*pct/100).toFixed(0)})`:''}에 닿으면 스스로 꺼집니다. 한 봉에서 한꺼번에 난 손실은 이 한도를 넘을 수 있습니다\n· 폭락 때는 여러 개가 한꺼번에 체결됩니다. 과거 최악의 4시간이면 정리 전 평가손실이 계좌의 약 ${Math.round(size*(live?.worstBarPct??3.8))}%${fin(eq)?`(약 $${(eq*size*(live?.worstBarPct??3.8)/100).toFixed(0)})`:''}까지 갔고, 취소가 늦으면 약 ${Math.round(size*(live?.worstAllPct??8.8))}%${fin(eq)?`(약 $${(eq*size*(live?.worstAllPct??8.8)/100).toFixed(0)})`:''}까지 갈 수 있습니다.${shortWarn}\n· 걸어 둔 주문이 증거금을 최대 약 ${Math.round(7*size)}% 잡고 있어, 단타를 같이 켜면 단타 진입이 그만큼 작아집니다`,
  disarm:'【급락 그물】을 끌까요?\n· 걸어 둔 주문을 모두 취소합니다\n· 이미 체결된 포지션은 다음 4시간봉 시작에 정리합니다',
  flatten:'【급락 그물】을 끄고, 급락 그물 포지션을 지금 시장가로 모두 정리할까요?'}[action];
 if(!confirm(ask))return 'CANCELLED';
 try{
  const r=await fetch('/api/gate/net/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(action==='arm'?{scale:size,longOnly,confirm:'GATE_NET_ARM'}:action==='flatten'?{confirm:'GATE_NET_FLATTEN'}:{})});
  const d=await r.json().catch(()=>({}));return !r.ok||!d.ok?d.message||d.error||'HTTP_'+r.status:null;
 }catch{return '연결이 끊겼습니다. 잠시 뒤 상태를 다시 확인해 주세요'}
}
export const netScaleSelectHTML=live=>`<select data-net-scale aria-label="급락 그물 주문 크기">${(live?.scales||[]).map(x=>`<option value="${esc(x)}"${x===(netPick.scale??live.scale??.25)?' selected':''}>${esc(SCALE_KO[x]??x+'배')}</option>`).join('')}</select>`;
export const netSideSelectHTML=live=>{const only=netPick.longOnly??live?.longOnly??true;return `<select data-net-side aria-label="급락 그물 방향"><option value="long"${only?' selected':''}>롱 전용 (권장)</option><option value="both"${only?'':' selected'}>롱+숏</option></select>`};
export const netScaleKo=x=>SCALE_KO[x]??x+'배';
export const netSideKo=only=>only===false?'롱+숏':'롱 전용';

if(typeof document!=='undefined'&&document.getElementById('gateNetRoot')){
 const $=id=>document.getElementById(id);
 let last=null,busy=false,acting=false;
 const visible=()=>location.hash==='#gatenet'&&!document.hidden;
 const draw=()=>{
  if(!last)return;
  const a=$('gateNetLive'),b=$('gateNetPaper');
  if(!a.contains(document.activeElement))a.innerHTML=netLiveHTML(last.live,{scale:netPick.scale,longOnly:netPick.longOnly});
  b.innerHTML=netPaperHTML(last.paper);
  if($('navNetMode'))$('navNetMode').textContent=last.live?.armed?'ON':'OFF';
 };
 async function load(){
  if(busy||acting)return;busy=true;
  try{const r=await fetch('/api/gate/net',{cache:'no-store',signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error('HTTP_'+r.status);last=await r.json();draw()}
  catch{if(!last)$('gateNetLive').innerHTML='<p class="empty-small">급락 그물 상태를 불러오지 못했습니다. 자동으로 다시 시도합니다.</p>'}
  finally{busy=false}
 }
 $('gateNetRoot').addEventListener('change',e=>{
  if(e.target.matches('[data-net-scale]')){netPick.scale=Number(e.target.value);e.target.blur();draw()}
  if(e.target.matches('[data-net-side]')){netPick.longOnly=e.target.value==='long';e.target.blur();draw()}
 });
 $('gateNetRoot').addEventListener('click',async e=>{
  const b=e.target.closest('[data-net]');if(!b||acting)return;
  acting=true;b.disabled=true;
  const error=await netAction(b.dataset.net,last?.live);
  acting=false;b.disabled=false;b.blur();
  if(error==='CANCELLED')return;
  await load();
  if(error){const m=document.querySelector('[data-net-msg]');if(m)m.textContent=error}
 });
 void load();
 setInterval(()=>{if(visible())void load()},5000);
 setInterval(()=>{if(!visible()&&!document.hidden)void load()},60000);
 window.addEventListener('hashchange',()=>{if(visible())void load()});
}
