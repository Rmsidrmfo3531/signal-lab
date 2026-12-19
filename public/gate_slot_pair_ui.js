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
const slip=x=>Number.isFinite(x)?(x/100).toFixed(3)+'%':'—';
const why={MISMATCH:'실제 주문 시각·가격·수량 차이',BOOK:'호가 누락',LATE:'시세 지연',DEPTH:'20단 호가 부족',
 TAPE:'체결 내역 확인 불가',TAPE_TRUNCATED:'체결 내역 범위 부족',ORDER:'계약 단위 오류',BUSY:'동시 관측 한도',UNAVAILABLE:'수집 실패'};
const approach=m=>m==='market'?'시장가':m==='guard'?'조건부 시장가':'IOC '+(Number(m.slice(3))/100).toFixed(2)+'%';
const secs=x=>Number.isFinite(x)?(x/1000).toFixed(2)+'초':'—';
function flowHTML(f){
 if(!f)return '';
 if(f.error)return '<p class="gs-warn">점수 비교 기록을 저장하거나 읽지 못했습니다.</p>';
 const rows=f.recent.map(r=>[kst(r.at),esc(r.symbol),r.direction==='SHORT'?'숏':'롱',
  r.step===1?'진입 후보':n(r.step)+'단계',n(r.threshold),n(r.score),n(r.scoreVolume),n(r.scoreFlow),n(r.scoreFull),
  pct(r.oi),pct(Number.isFinite(r.cvd)?100*r.cvd:null),r.squeeze==null?'—':r.squeeze?'경계':'해당 없음']);
 return `<details class="paper-settings-fold" data-gs="flow"><summary>진입 점수·추매 위험 비교 · 후보 ${n(f.signals)}건</summary>
 <p>OI와 CVD 확인 ${n(f.flow)}건 · 고래 매물대까지 확인 ${n(f.full)}건 · 점수 통과 여부 변경 ${n(f.changed)}건</p>
 <p>3·4단계 추매 점검 ${n(f.adds)}건 중 스퀴즈 경계 ${n(f.squeezes)}건, 확인 불가 ${n(f.unknown)}건</p>
 <small>실제 점수와 거래량 가중치 확대안(급변 20점·거래량 10점), OI·CVD 반영안, 고래 매물대까지 반영한 안을 비교합니다. 통과 여부 변경은 실제 점수와 고래 포함 점수의 차이만 집계합니다. 진입 확정이나 주문 변경을 의미하지 않습니다.</small>
 ${table(['점검 KST','종목','방향','구분','통과선','실제','거래량 확대','OI·CVD','고래 포함','30분 OI','CVD 비율','스퀴즈'],rows,'새 신호를 기다리고 있습니다.')}
 <small>바이낸스 보조 자료를 사용합니다. 자료가 불충분하면 — 로 표시합니다. 최근 1,000건 기준이며 같은 단계의 추매 점검은 분당 1건까지 기록합니다.</small></details>`;
}
export function qualityHTML(s){
 if(!s?.enabled)return '<p class="empty-small">체결 품질 관측이 꺼져 있습니다.</p>';
 if(!s.actual)return '<p class="gs-warn">체결 기록을 읽지 못했습니다. 실주문은 그대로 진행됩니다.</p>';
 const a=s.actual;
 const models=s.paired?s.variants.map(v=>[
  esc(v.ms/1000)+'초 · '+esc(approach(v.method))+(v.id===s.rules.base?' (기준)':''),
  money(v.deltaUSD),pct(v.fillPct),money(v.priceImprovementUSD),money(v.feeSavingUSD),
  dollar(v.missedWinUSD),dollar(v.avoidedLossUSD),[v.full,v.partial,v.missed].map(n).join(' / '),pct(v.makerPct)
 ]):[];
 const misses=Object.entries(s.excluded).map(([k,v])=>esc(why[k]||k)+' '+n(v)+'건');
 const waits=Object.entries({toDetection:'봉 마감 → 신호 감지',newsWait:'보조지표 조회 후 뉴스 대기',
  readToOrder:'시세 확인 → 주문 전송',toOrder:'봉 마감 → 주문 전송',order:'주문 전송 → 진입 기록',
  toEntry:'봉 마감 → 진입 기록',toConfirmation:'봉 마감 → 포지션 조회 완료'}).map(([key,label])=>{
  const t=a.latency?.[key];return [label,n(t?.n),secs(t?.median),secs(t?.p90)];
 });
 const samples=s.recent.map(r=>[kst(r.at),esc(r.symbol),r.direction==='LONG'?'롱':'숏',
  r.error?esc(why[r.error]||r.error):r.crossed?'즉시 전환 가정':'수집 완료',
  r.diagnostics?.map(d=>secs(d.ms)+' '+esc(d.reason)+' ('+n(d.elapsed)+'ms)').join(' · ')||'—',
  ...[500,1000,2000].map(ms=>{const v=r.views?.find(x=>x.ms===ms);return v?(v.makerPct===100?'지정가 전량':slip(v.vwapBps)):'—'})]);
 return `<div class="gs-pair eq-view">
 <header><div><h4>Gate 진입 체결 품질</h4><small>실계좌 단타 · 최초 진입만 비교 · 주문 변경 없음</small></div>
 <small>관측 시작 ${kst(s.startedAt)} KST</small></header>
 ${s.error?'<p class="gs-warn">저장에 실패했습니다. 마지막 저장 기록을 표시합니다.</p>':''}
 <div class="gs-grid">
 <section class="gs-card"><h4>실제 체결 · ${n(a.trades)}건</h4><small>주문 전 확인가 대비 평균</small>
 <strong>${slip(a.checkedBps)}</strong><div class="gs-return">신호가 대비 ${slip(a.signalBps)}</div>
 <div class="gs-facts"><span>시장가 <b>${n(a.modes.MARKET)}</b></span><span>지정가 <b>${n(a.modes.MAKER)}</b></span><span>혼합 <b>${n(a.modes.HYBRID)}</b></span></div></section>
 <section class="gs-card"><h4>모의 비교 · ${n(s.paired)}건</h4><small>호가와 정산이 모두 확인된 거래</small>
 <strong>${s.paired?money(s.pairedNetUSD):'표본 대기'}</strong><div class="gs-return">비교 대상의 실제 순손익</div>
 <div class="gs-facts"><span>관측 <b>${n(s.observations)}</b></span><span>정산 미연결 <b>${n(s.pending)}</b></span><span>수집 중 <b>${n(s.collecting)}</b></span></div></section></div>
 <section class="paper-section"><h4>대기시간과 주문 방식별 추정 손익 차이</h4>
 <small>1초 후 시장가 전환을 기준으로 합니다. 양수는 개선, 음수는 악화입니다. 모든 조합에 같은 거래를 사용합니다.</small>
 ${table(['대기 · 전환 방식','순손익 차이','평균 체결률','가격 개선','수수료 절감','놓친 수익','피한 손실','전량 / 부분 / 미체결','지정가 비중'],models,'수집을 시작한 뒤 첫 비교 대상이 종료되면 15가지 조합을 표시합니다.')}
 ${misses.length?'<small>비교 제외 · '+misses.join(' · ')+'</small>':''}</section>
 <section class="paper-section"><h4>진입 소요 시간</h4>
 ${table(['구간','표본','중앙값','90백분위'],waits)}
 <small>구간끼리 시간이 겹칩니다. 시각을 확인할 수 있는 거래만 집계합니다.</small></section>
 ${flowHTML(s.flow)}
 <section class="paper-section"><h4>실계좌 체결 차이</h4>
 <small>거래소 정산 완료 · ${kst(a.from)} ~ ${kst(a.to)} KST · 최초 진입 기준</small>
 <p>주문 전 확인가와 실제 체결가의 차이는 합계 <b>${dollar(a.checkedUSD)}</b>입니다. 양수일수록 불리한 체결입니다. 이미 손익에 반영된 금액이며 전부 절감할 수 있다고 보기는 어렵습니다.</p>
 <p>확인가보다 0.15% 이상 불리했던 ${n(a.above15)}건의 실제 순손익은 ${money(a.above15NetUSD)}입니다.</p>
 ${table(['진입 KST','종목','방향','방식','레버리지','전체 단계 예약 비중','확인가 대비','신호가 대비','거래 순손익'],a.recent.map(r=>[
 kst(r.at),esc(r.symbol),r.direction==='LONG'?'롱':'숏',({MARKET:'시장가',MAKER:'지정가',HYBRID:'혼합'})[r.mode]||'기타',r.leverage>0?n(r.leverage)+'배':'—',pct(r.marginPct),slip(r.checkedBps),slip(r.signalBps),money(r.netUSD)]),'정산된 거래가 없습니다.')}</section>
 <details class="paper-settings-fold" data-gs="samples"><summary>최근 관측한 호가와 수집 상태</summary>
 <p>각 시점에 남은 수량을 시장가로 체결할 때 예상되는 평균 가격과 주문 전 확인가의 차이입니다.</p>
 ${table(['관측 KST','종목','방향','상태','조회 오류 (경과 시간)','0.5초','1초','2초'],samples,'새 단타 주문을 기다리고 있습니다.')}</details>
 <details class="paper-settings-fold" data-gs="model"><summary>계산 기준과 한계</summary>
 <p>시장가 전환 직전에 공개 호가 20단을 다시 읽습니다. 조건부 시장가는 스프레드 0.25% 또는 불리한 방향의 예상 체결가 차이 0.15%를 넘으면 잔량을 포기합니다. IOC는 확인가에서 허용한 범위까지만 즉시 체결하고 잔량을 취소하는 방식입니다.</p>
 <p>최초 지정가를 넘어 거래된 공개 체결량만 지정가 체결로 추정합니다. 첫 호가에서 즉시 체결될 가격이면 지정가 주문이 거절된 것으로 보고 바로 전환합니다. 같은 가격에서 대기 순서와 실제 취소 지연은 재현할 수 없습니다. 가정한 수수료는 지정가 0.02%, 시장가와 IOC 0.05%입니다.</p>
 <p>체결한 비중의 가격 개선과 수수료 절감에 미체결로 피한 손실을 더하고 놓친 수익을 뺍니다. 미체결분은 실제 정산 손익을 수량 비율로 나눠 계산합니다. 추매·청산 경로와 추가 진입 기회가 달라지는 효과는 포함하지 않습니다.</p>
 <p>최근 실계좌 장부 최대 1,000건과 관측 최대 500건을 사용합니다. 과거 호가를 추정해 채우지 않습니다. 수집 지연, 호가 부족, 주문 불일치는 제외합니다.</p></details></div>`;
}
export function bindSlotPair(universe,syncUniverse){
 const root=document.getElementById('gateSlotPair'),tab=document.getElementById('gateSlotTab'),old=document.getElementById('gateUniverseTab');
 if(!root||!tab||!old)return;
 const quality=document.getElementById('gateEntryQuality'),qualityTab=document.getElementById('gateQualityTab');
 let active;
 const visible=()=>(!root.hidden||quality?.hidden===false)&&location.hash==='#gatecompare'&&!document.hidden;
 async function refresh(){
  if(!visible()||active)return;
  const showQuality=quality?.hidden===false,target=showQuality?quality:root;
  const request=new AbortController();active=request;
  const timer=setTimeout(()=>request.abort(),8000);
  try{
   const r=await fetch(showQuality?'/api/shadow/gate/entry-quality':'/api/shadow/gate/slots',{cache:'no-store',signal:request.signal});
   if(!r.ok)throw Error('HTTP');
   const data=await r.json();
   if(active!==request||!visible())return;
   const opened=[...target.querySelectorAll('details[open]')].map(d=>d.dataset.gs);
   const scroll=[...target.querySelectorAll('.gs-scroll')].map(d=>[d.scrollLeft,d.scrollTop]);
   const focus=target.contains(document.activeElement)?document.activeElement.closest('details')?.dataset.gs:null;
   target.innerHTML=showQuality?qualityHTML(data):pairHTML(data);
   for(const el of target.querySelectorAll('details')){
    el.open=opened.includes(el.dataset.gs);
    if(focus===el.dataset.gs)el.querySelector('summary').focus({preventScroll:true});
   }
   target.querySelectorAll('.gs-scroll').forEach((el,i)=>{if(scroll[i])el.scrollTo(...scroll[i])});
  }catch{
   if(active===request&&visible())target.innerHTML='<p class="gs-warn">비교 장부에 연결하지 못했습니다. 자동으로 다시 확인합니다.</p>';
  }finally{clearTimeout(timer);if(active===request)active=null}
 }
 function sync(){if(visible())void refresh();else{active?.abort();active=null}}
 function select(view){
  if(view===quality&&!quality)return;
  active?.abort();active=null;
  for(const [panel,button] of [[root,tab],[universe,old],[quality,qualityTab]]){
   if(!panel||!button)continue;
   panel.hidden=panel!==view;button.setAttribute('aria-pressed',String(panel===view));
  }
  syncUniverse(view===quality);sync();
 }
 tab.addEventListener('click',()=>select(root));
 old.addEventListener('click',()=>select(universe));
 qualityTab?.addEventListener('click',()=>select(quality));
 document.addEventListener('visibilitychange',sync);
 window.addEventListener('hashchange',sync);
 setInterval(refresh,10000);sync();
}
