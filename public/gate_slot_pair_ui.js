// Read-only panel within 가상 비교. Render text from API values only after escaping.
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const price=x=>x>0?Number(x).toLocaleString('en-US',{maximumSignificantDigits:8}):'—';
const n=x=>Number.isFinite(x)?x.toLocaleString('ko-KR'):'—';
const kst=t=>Number.isFinite(t)?new Date(t+9*3600000).toISOString().slice(5,16).replace('T',' '):'—';
const pct=x=>Number.isFinite(x)?x.toFixed(2)+'%':'—';
const dollar=x=>Number.isFinite(x)?'$'+x.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const money=(x,fx=0)=>{
 if(!Number.isFinite(x))return '—';
 const v=fx?Math.round(x*fx):Math.round(x*100)/100;
 return `<span class="${v>0?'paper-profit':v<0?'paper-loss':''}">${v>0?'+':v<0?'−':''}${fx?'₩'+n(Math.abs(v)):dollar(Math.abs(v))}</span>`;
};
const reason={MARGIN_CAP:'증거금 한도',DEEP_SAME_SIDE_BLOCKED:'3단계 같은 방향',DAILY_LOSS_LIMIT:'일일 손실 정지',
 STALE_POSITION:'보유 시세 지연',MAX_OPEN_POSITIONS:'동시 보유 한도',MAX_SAME_SIDE:'같은 방향 한도',
 SYMBOL_ALREADY_HELD:'이미 보유',SYMBOL_LOSS_COOLDOWN:'손실 후 대기',SYMBOL_DAILY_LOSSES:'종목별 손실 제한',
 FINAL_LINE:'최종 손절',EMERGENCY_ROE_STOP:'비상 손절',TP:'익절',RUNNER_BREAKEVEN:'본전 정리',RUNNER_TRAIL:'추적 익절',
 MAX_HOLD:'시간 종료',RUNNER_TIME:'러너 종료',RUNNER_MAX_HOLD:'러너 시간 종료'};
function table(head,rows,empty){
 if(!rows.length)return '<p class="empty-small">'+empty+'</p>';
 return '<div class="gs-scroll"><table><thead><tr>'+head.map(h=>'<th scope="col">'+h+'</th>').join('')+'</tr></thead><tbody>'+
  rows.map(r=>'<tr>'+r.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
function tile(b,name,info,fx){
 const held=b.positions.length;
 return `<section class="gs-card"><h4>${name}</h4><small>${info}</small>
  <strong>${money(b.netUSD,fx)}</strong><div class="gs-return">${money(b.netUSD)} · ${pct(b.netPct)}</div>
  <div class="gs-track" aria-hidden="true"><i style="width:${Math.max(0,Math.min(100,b.marginUSD/Math.max(.01,b.equityUSD)*100))}%"></i></div>
  <small>증거금(예약 포함) ${b.equityUSD>0?pct(100*b.marginUSD/b.equityUSD):'—'} / 60%</small>
  <div class="gs-facts"><span>보유 <b>${held}</b></span><span>진입 <b>${n(b.entries)}</b></span><span>종료 <b>${n(b.trades)}</b></span></div>
  ${b.today?.stopped?'<b class="paper-loss">일일 손실로 진입 정지</b>':''}</section>`;
}
function holdingRows(b,label){
 return b.positions.map(p=>[label,esc(p.symbol)+(p.only?' <small>단독</small>':''),p.direction==='LONG'?'<b class="paper-long">롱</b>':'<b class="paper-short">숏</b>',
  money(p.pnlUSD),n(p.n)+'번째',p.runner?'러너':n(p.filled)+' / '+n(p.stepsPlanned),price(p.averageEntryPrice),price(p.currentPrice),kst(p.at)]);
}
export function pairHTML(s,now=Date.now()){
 if(!s?.enabled)return '<p class="empty-small">보유 한도 비교가 꺼져 있습니다.</p>';
 if(!s.ready)return '<p class="empty-small">'+(s.error?'장부를 열 수 없습니다. 저장 파일을 확인하세요.':'시작 환율과 가상 Gate 신호를 기다리고 있습니다.')+'</p>';
 const {base:a,unlimited:b,fx}=s;
 const warning=s.error?'계산 중 오류가 발생해 마지막 저장 값을 표시합니다.':now-s.asOf>30000?'장부 갱신이 지연되고 있습니다.':
  s.stream==='OFF'?'시세 수집이 꺼져 있습니다.':s.stale.length?'시세 대기 중 · '+s.stale.map(esc).join(', '):
  s.sourceError||!s.sourceAt||now-s.sourceAt>10*60000?'가상 Gate의 신호 갱신을 기다리고 있습니다.':'';
 const metrics=[
  ['거래 종료 손익',x=>money(x.realizedUSD,fx)],['보유 손익',x=>money(x.openNetUSD,fx)],
  ['최대 낙폭',x=>pct(x.mddPct)],['최대 동시 보유¹',x=>n(x.maxCount)+'개'],
  ['손절 / 동시 손절 구간',x=>n(x.stops)+'건 / '+n(x.clusters)+'회'],
  ['수수료',x=>dollar(x.feesUSD)],['추정 슬리피지',x=>dollar(x.slipUSD)],['추정 펀딩비',x=>dollar(x.fundingUSD)],
  ['증거금으로 진입 차단',x=>n(x.rejected.MARGIN_CAP||0)+'건'],['증거금으로 추매 차단',x=>n(x.addBlocks)+'건']
 ];
 const attribution=[
  ['무제한에서만 진입',b.only.entries,b.only.netUSD],
  ['기준에서만 진입',a.only.entries,a.only.netUSD],
  ['공통 진입 손익 차이',b.common.entries,s.commonDeltaUSD]
 ];
 const counts=[...new Set([...Object.keys(a.byCount),...Object.keys(b.byCount)])].map(Number).sort((x,y)=>x-y);
 const keys=[...new Set([...Object.keys(a.rejected),...Object.keys(b.rejected)])];
 const closes=[...a.recent.map(x=>({...x,label:'기준'})),...b.recent.map(x=>({...x,label:'무제한'}))].sort((x,y)=>y.exitAt-x.exitAt);
 return `<div class="gs-pair">
 <header><div><h4>동시 보유 한도 비교</h4><small>가상 전용 · ${kst(s.startedAt)} KST 시작 · 각 ₩${n(s.capitalKRW)}</small></div>
 <small>공통 신호 ${n(s.signals)}건 · 시세 대기 ${n(s.waiting)}건 · 미체결 ${n(s.expired)}건</small></header>
 ${warning?'<p class="gs-warn" role="status">'+warning+'</p>':''}
 <div class="gs-grid">${tile(a,'기준 3 / 2','평소 3개 · 추매 중 2개',fx)}${tile(b,'무제한','보유 개수 제한 없음',fx)}</div>
 <section class="paper-section gs-gap"><div><h4>기준 대비 무제한 순손익</h4><strong>${money(s.differenceUSD,fx)}</strong></div>
 ${attribution.map(([title,nr,v])=>`<div><small>${title} · ${n(nr)}건</small><b>${money(v,fx)}</b></div>`).join('')}
 </section>
 <section class="paper-section"><h4>보유 포지션 · USDT</h4>
 ${table(['장부','종목','방향','순손익','진입 순서','단계','평균 진입','현재가','진입 KST'],[...holdingRows(a,'기준'),...holdingRows(b,'무제한')],'현재 두 장부에 보유 중인 종목이 없습니다.')}</section>
 <section class="paper-section"><h4>손익과 위험</h4>${table(['항목','기준 3 / 2','무제한'],metrics.map(([title,get])=>[title,get(a),get(b)]))}
 <small>¹ 첫 부분 익절 뒤 남은 물량은 개수에서 제외합니다. 같은 5분 구간에 손절이 2건 이상이면 동시 손절 1회로 집계합니다.</small></section>
 <section class="paper-section"><h4>진입 당시 동시 보유 개수별 손익</h4>
 ${table(['진입 순서','기준 건수','기준 손익','무제한 건수','무제한 손익'],counts.map(k=>[k+'번째',...[a,b].flatMap(x=>[n(x.byCount[k]?.entries??0),money(x.byCount[k]?.netUSD,fx)])]),'첫 진입 이후부터 집계합니다.')}</section>
 <details class="paper-settings-fold" data-gs="days"><summary>일별 손익과 진입 제한</summary>
 ${table(['날짜 KST','기준','무제한','차이'],Object.keys(a.days).sort().reverse().map(k=>[esc(k),money(a.days[k].net,fx),money(b.days[k].net,fx),money(b.days[k].net-a.days[k].net,fx)]),'집계 대기 중')}
 ${table(['사유','기준','무제한'],keys.map(k=>[esc(reason[k]||k),n(a.rejected[k]||0),n(b.rejected[k]||0)]),'제한된 진입이 없습니다.')}</details>
 <details class="paper-settings-fold" data-gs="closed"><summary>최근 종료 거래</summary>
 ${table(['장부','종목','방향','순손익','사유','종료 KST'],closes.slice(0,40).map(r=>[r.label,esc(r.symbol)+(r.only?' · 단독':''),r.direction==='LONG'?'롱':'숏',money(r.net,fx),esc(reason[r.reason]||r.reason),kst(r.exitAt)]),'종료된 거래가 없습니다.')}</details>
 <details class="paper-settings-fold" data-gs="rules"><summary>계산 기준과 체결 가정</summary>
 <p>두 장부는 가상 Gate v2의 신호와 복리 규칙을 사용합니다. 무제한은 평상시·추매 중·같은 방향의 개수 제한만 해제합니다. 두 장부 모두 추매 예약분을 포함해 종목당 20%, 전체 60% 한도에서 진입합니다. 3단계부터 같은 방향 신규 진입을 막고, 당일 순실현손실이 장중 최고 순자산의 10%에 이르면 당일 신규 진입을 중단합니다.</p>
 <p>5초마다 확인한 Gate 표시가격으로 모의 체결합니다. 첫 유효 시세를 봉 안에 확인하지 못하면 진입을 건너뜁니다. 수수료와 추정 펀딩비, 진입 0.06% 및 추매·시장가 종료 0.03%의 추정 슬리피지를 차감합니다. 실제 호가 체결은 달라질 수 있습니다.</p>
 <p>시작 환율 1 USDT당 ${price(fx)}원 고정. 순손익은 보유 손익을 포함합니다. 무제한 단독 손익에서 기준 단독 손익을 빼고 공통 거래 차이를 더하면 전체 차이가 됩니다. 마지막 계산 ${kst(s.asOf)} KST.</p></details>
 </div>`;
}
export function bindSlotPair(universe,syncUniverse){
 const root=document.getElementById('gateSlotPair'),tab=document.getElementById('gateSlotTab'),old=document.getElementById('gateUniverseTab');
 if(!root||!tab||!old)return;
 let active;
 const visible=()=>!root.hidden&&location.hash==='#gatecompare'&&!document.hidden;
 async function refresh(){
  if(!visible()||active)return;
  const request=new AbortController();active=request;
  const timer=setTimeout(()=>request.abort(),8000);
  try{
   const r=await fetch('/api/shadow/gate/slots',{cache:'no-store',signal:request.signal});
   if(!r.ok)throw Error('HTTP');
   const data=await r.json();
   if(active!==request||!visible())return;
   const opened=[...root.querySelectorAll('details[open]')].map(d=>d.dataset.gs);
   const scroll=[...root.querySelectorAll('.gs-scroll')].map(d=>[d.scrollLeft,d.scrollTop]);
   const focus=root.contains(document.activeElement)?document.activeElement.closest('details')?.dataset.gs:null;
   root.innerHTML=pairHTML(data);
   for(const el of root.querySelectorAll('details')){
    el.open=opened.includes(el.dataset.gs);
    if(focus===el.dataset.gs)el.querySelector('summary').focus({preventScroll:true});
   }
   root.querySelectorAll('.gs-scroll').forEach((el,i)=>{if(scroll[i])el.scrollTo(...scroll[i])});
  }catch{
   if(active===request&&visible())root.innerHTML='<p class="gs-warn">비교 장부에 연결하지 못했습니다. 자동으로 다시 확인합니다.</p>';
  }finally{clearTimeout(timer);if(active===request)active=null}
 }
 function sync(){if(visible())void refresh();else{active?.abort();active=null}}
 function select(pair){
  root.hidden=!pair;universe.hidden=pair;
  tab.setAttribute('aria-pressed',String(pair));old.setAttribute('aria-pressed',String(!pair));
  syncUniverse();sync();
 }
 tab.addEventListener('click',()=>select(true));
 old.addEventListener('click',()=>select(false));
 document.addEventListener('visibilitychange',sync);
 window.addEventListener('hashchange',sync);
 setInterval(refresh,10000);sync();
}
