import {renderReversal} from './gate_reversal_ui.js';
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
 ${s.paper?`<section class="paper-section"><h4>가상 신호 호가 관측</h4>
 <small>전체 시점 유효 ${n(s.paper.valid)} / ${n(s.paper.observations)}건 · 지연 ${n(s.paper.excluded.LATE??0)}건 · 실체결과 별도 집계</small>
 <p>${(s.paper.windows??[]).map(v=>n(v.ms)+'ms 유효 '+n(v.valid)+'건').join(' · ')}</p>
 <small>시점별 수에는 일부 시점에서만 성공한 관측도 포함됩니다. 전체 비교에는 세 시점이 모두 유효한 건만 사용합니다.</small></section>`:''}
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
 ${samplerHTML(s.sampler)}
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
function samplerHTML(q){
 if(!q)return '';
 const row=(label,x)=>[label,n(x.observations),n(x.valid),n(x.late),pct(x.observations?100*x.valid/x.observations:null)];
 return `<details class="paper-settings-fold" data-gs="sampling"><summary>실계좌 신호 호가 관측 · ${q.mode==='worker'?'별도 수집 중':'기본 수집'}</summary>
 ${table(['수집 방식','전체','유효','지연 제외','유효율'],[row('기본',q.before),row('별도',q)])}
 <small>최초 주문 기준 평균 전달 시간 ${n(q.dispatchMs)}ms · 재시도를 포함한 시점별 호가 요청입니다. 체결 자료가 누락되면 전체 비교에서 제외합니다.</small>
 ${table(['목표 시점','시도','시작 지연 제외','평균 시작 지연','평균 조회','유효 호가'],q.windows.map(w=>[n(w.ms)+'ms',n(w.starts),n(w.missedStart),secs(w.startMs),secs(w.readMs),n(w.valid)]))}</details>`;
}
function quoteHealth(q){
 if(!q)return '';
 const labels={OK:'정상',ATR:'시간봉 부족',RATE:'수수료 미확인',EXPIRED:'기한 만료',BEFORE_SIGNAL:'신호 이전',
  CLOCK_AHEAD:'시각 앞섬',STALE:'1초 초과',BOOK_STALE:'오래된 호가',BOOK_TIME_MISSING:'시간 누락',BOOK_CROSSED:'호가 역전',
  BOOK_MISSING_OR_MALFORMED:'호가 누락',INVALID:'호가 무효',HOURS_ERROR:'시간봉 조회 실패',DEPTH_ERROR:'호가 조회 실패',LEDGER_ERROR:'장부 처리 오류'};
 const reasons=Object.entries(q.reasons??{}).map(([k,v])=>(labels[k]??'기타')+' '+n(v)+'회').join(' · ');
 const probe=q.probe?'BTC 공개 시세 점검 '+(labels[q.probe.reason]??'미확인')+' ('+n(q.probe.elapsedMs)+'ms) · 거래 통계에서 제외':'';
 return `<small>현재 서버 세션 · 조회 ${n(q.requests)}회 · 유효 호가 ${n(q.valid)}회${reasons?' · '+esc(reasons):''}</small>
 ${probe?'<small>'+esc(probe)+'</small>':''}`;
}
function sevenHTML(s,now){
 if(!s)return '';
 if(!s.ready)return '<p class="gs-warn">'+(s.error?'7개 가상 장부 확인 필요':'7개 가상 장부 시작 대기')+'</p>';
 const {profiles,books,fx}=s,ids=Object.keys(profiles);
 const label=k=>esc(profiles[k].label);
 const r=books['C-4@30R'],off=books.noDrift.filtered;
 const rows=ids.map(k=>{
  const b=books[k],v=profiles[k],skip=b.rejected.ENTRY_DRIFT??0;
  return [label(k),money(b.netUSD,fx),pct(b.netPct),pct(b.mddPct),pct(b.today?.mddPct),n(b.trades),n(b.positions.length),
   v.hourly?'차등':n(v.cap)+'배',n(v.total??60)+'%',v.drift?n(skip)+' / '+n(b.evaluated):'—',
   v.protect?n(b.pausedDays):'—',n(b.stoppedDays),v.protect?n(b.dayAddBlocks):'—',
   b.today?.stopped?'당일 정지':b.today?.paused?'신규 보류':'관측 중'];
 });
 const entries=ids.flatMap(k=>books[k].positions.map(p=>[label(k),esc(p.symbol),p.direction==='LONG'?'롱':'숏',pct(p.entryAudit?.atr),n(p.leverage)+'배',pct(p.spacingPct),n(p.filled),money(p.pnlUSD,fx)]));
 const paired=r.paired.map(p=>[kst(p.barAt),esc(p.symbol),p.direction==='LONG'?'롱':'숏',price(p.actualPrice),price(p.quote),slip(p.actualBps),slip(p.quoteBps),secs(p.actualAt-p.barAt),secs(p.quoteAt-p.barAt)]);
 return `<section class="paper-section"><h4>7개 가상 전략 · C-4와 1시간 ATR</h4>
 <small>${kst(s.startedAt)} KST부터 각 ${n(s.capitalKRW)}원 · 신호 ${n(s.signals)}건 · 대기 ${n(s.waiting)}건 · 만료 ${n(s.expired)}건</small>
 ${s.error||s.stale.length||now-s.asOf>30000?'<p class="gs-warn">7개 장부의 갱신 상태와 보유 시세를 확인하세요.</p>':''}
 ${table(['장부','순손익','수익률','최대 낙폭','오늘 낙폭','종료','보유','상한','총한도','이탈 / 점검','보류일','정지일','당일 추매 차단¹','오늘'],rows)}
 <small>이탈은 신호 종가보다 매수 호가가 비싸거나 매도 호가가 낮아 0.10%를 초과한 경우입니다. 롱은 최우선 매도호가, 숏은 최우선 매수호가로 진입을 가정하고 별도로 14bp 비용을 차감합니다.</small>
 <p>30R 이탈 제한으로 건너뛴 신호 중 이탈 허용 장부에서 종료된 거래 ${n(off.trades)}건 · ${n(off.wins)}승 · 합산 ${money(off.net,fx)} · 전체 장부 차이(허용 − 제한) ${money(books.noDrift.netUSD-r.netUSD,fx)}</p>
 <details class="paper-settings-fold" data-gs="seven"><summary>보유 내역과 30R 실체결 대조</summary>
 ${table(['장부','종목','방향','1H ATR','배율','간격','단계','평가손익'],entries,'보유 중인 가상 포지션이 없습니다.')}
 ${table(['신호 KST','종목','방향','실체결가','관측 호가','실체결 이탈','호가 이탈','실체결까지','관측까지'],paired,'동일 신호의 실계좌 정산을 기다립니다.')}
 <small>최근 실계좌 정산 30건에서 종목·방향·신호 봉이 일치하는 30R 진입만 표시합니다. 이탈은 신호 종가 기준입니다. 관측 시각과 실제 주문 시각은 다를 수 있습니다.</small>
 <p>30G는 당일 −1% / −2%, 30R은 −2% / −3%에서 각각 신규 보류와 신규·추매 정지를 적용합니다. 보유분 손실은 더 커질 수 있습니다. ¹ 정지로 추매가 보류된 누적 점검 횟수입니다.</p>
 <p>차등 배율은 1시간 ATR 6%부터 최대 7배, 8%부터 최대 5배입니다. 기존 5분봉 기준이 더 낮으면 그 배율을 사용합니다. C-4 계열의 종목 한도는 15%, 현행은 20%입니다.</p>
 ${quoteHealth(s.sampling)}</details></section>`;
}
function atrHTML(s){
 const a=s.atrAnnual;
 if(!a?.complete)return s.atrStudy?'<small>1시간 ATR 과거 비교 · '+esc(s.atrStudy)+'</small>':'';
 const rows=a.cases.map(({id})=>{
  const v=test=>a.rows.find(x=>x.test===test&&x.id===id);
  return [esc(id),n(v('minute')?.trades),pct(v('matched')?.ret),pct(v('minute6')?.ret),pct(v('minute')?.ret),
   pct(v('minute')?.mdd),pct(v('minute')?.worst),pct(v('minute22')?.ret),pct(v('delay')?.ret)];
 });
 return `<section class="paper-section"><h4>배율 비교 · 1분봉 ${n(a.coverage.minute.accepted)}개 신호</h4>
 <small>BASE 현행 · A는 1시간 ATR 6%부터 최대 7배 · G는 8%부터 최대 5배 추가 제한</small>
 ${table(['조건','종료','동일 표본 5분','6bp','14bp','최대 낙폭','최악일','22bp','60초 지연'],rows)}
 <small>복리 모의 수익률 · 거래 수, 낙폭, 최악일, 지연과 5분봉은 14bp 기준입니다.</small></section>`;
}
function annualHTML(s){
 const a=s.annual;
 if(!a?.complete){
  const p=s.progress;
  const title=({OFF:'백테스트 비활성화',FAILED:'계산 실패 · 서버 상태 확인 필요',PAUSED:'일시 중지',INTERRUPTED:'재시작 대기',DONE:'결과 읽기 실패'})[s.study];
  return '<section class="paper-section"><h4>Gate 1년 백테스트</h4><small>'+
   (title||(!p?'계산 대기 중':(p.phase==='POLICY_MINUTE'?'1분봉 대조':'5분봉 계산')+' · '+n(p.done)+' / '+n(p.total)+'일'))+'</small></section>';
 }
 const labels={paper:'가상 v2',live:'실계좌형',A5:'A · 5배 상한',B7:'B · 7배 상한',B8:'B · 8배 상한'};
 const series=a.cases.map(({id})=>{
  const row=k=>a.rows.find(x=>x.id===id&&x.test===k);
  const c=row('compound');
  return [esc(labels[id]||id),pct(row('fixed')?.ret),pct(c?.ret),pct(c?.mdd),pct(row('stress')?.ret),
   pct(row('matched')?.ret),pct(row('minute')?.ret),pct(row('delay')?.ret),n(c?.lossDays),n(c?.trades)];
 });
 const m=a.coverage.minute;
 const day=t=>new Date(t+32400000).toISOString().slice(0,10);
 return `<section class="paper-section"><h4>Gate 1년 백테스트</h4>
 <small>${day(a.window.from)} ~ ${day(a.window.to-1)} KST · 매월 전월 거래대금 상위 120종목 · 1분봉 확보 ${n(m.accepted)} / ${n(m.requested)}건</small>
 ${table(['조건','고정 수익률','복리 수익률','최대 낙폭','비용 0.22%','동일 표본 5분','동일 표본 1분','60초 지연','손실일','거래 수'],series)}
 <small>전체 5분봉 복리 기준이며 고정은 원금 기준입니다. 초기 진입 비용은 0.14%로 가정했습니다. 1분봉과 60초 추가 지연은 동일 표본 5분봉과 비교하세요. 실시간 보조 신호와 실제 호가 체결은 재현하지 못합니다.</small></section>`;
}
/** 단타 진입 조건 개선 비교: the same signals and money, only the entry filter differs. */
export function entryHTML(s,now){
 if(!s)return '';
 if(!s.ready)return '<p class="gs-warn">'+(s.error?'진입 조건 비교 장부 확인 필요':'진입 조건 비교 시작 대기')+'</p>';
 const rows=Object.entries(s.books).map(([id,b])=>[esc(s.profiles[id].label)+(id==='strict'?' <small>실계좌 적용</small>':''),money(b.netUSD,s.fx),pct(b.netPct),pct(b.winPct),pct(b.mddPct),n(b.trades),n(b.positions.length)]);
 return `<section class="paper-section"><h4>단타 진입 조건 개선 비교</h4>
 <small>${kst(s.startedAt)} KST부터 각 ${n(s.capitalKRW)}원 · 같은 신호 ${n(s.signals)}건 · 진입 조건만 다릅니다.</small>
 ${s.error||now-s.asOf>30000||s.stale.length?'<p class="gs-warn">진입 조건 비교 시세 또는 장부 갱신 확인 필요</p>':''}
 ${table(['가상 장부','손익','수익률','승률','최대 낙폭','종료','보유'],rows)}</section>`;
}
/** How the comparisons of today are filled since 2026-12-25, and folded what they showed before it, counted at the mark: rows [name, book], or only a count. */
function fillNote(s,key,rows){
 const c=s.costs,p=x=>n(x/100),o=s.old;
 return `<div><small>체결은 표시가격이 아니라 실제로 거래된 가격으로 셉니다. 실계좌처럼 수수료(체결마다 ${n(c.fee*100)}%)와 주문이 밀리는 비용(진입 ${p(c.entry)}%, 추매 ${p(c.add)}%, 시장가 청산 ${p(c.exit)}%, 손절 ${p(c.stop)}%)도 뺍니다.</small></div>${o?
 `<details class="paper-settings-fold" data-gs="old-${key}"><summary>예전 계산 기록 (${kst(o.startedAt)} ~ ${kst(o.endedAt)})</summary>
 <div><small>남은 물량을 표시가격에 판 것으로 세어 실제보다 좋게 나온 기록입니다. 판정에는 쓰지 않습니다.</small></div>
 ${Array.isArray(rows)?table(['방식','손익','승률','거래'],rows.map(([name,b])=>[name,money(b.netUSD,o.fx),b.trades?pct(100*b.wins/b.trades):'—',n(b.trades)+'건'])):`<div><small>끝난 거래는 ${n(rows)}건이었습니다.</small></div>`}</details>`:''}`;
}
/** 추매 금액 늘리기 비교 (Sung 2026-12-24): the real account's entries and coin limit; only the money of each step differs. */
export function growHTML(s,now){
 if(!s)return '';
 if(!s.ready)return '<p class="gs-warn">'+(s.error?'추매 금액 늘리기 장부 확인 필요':'추매 금액 늘리기 비교 시작 대기')+'</p>';
 const R=s.rules,v=s.verdict,p=v.progress,name=id=>(id==='now'?'지금 방식 ':'늘리기 ')+esc(s.profiles[id].label);
 const man=x=>{const m=x/10000;return m>=10?n(Math.round(m)):n(Math.round(m*10)/10)},steps=x=>{const all=x.steps.reduce((a,b)=>a+b,0);return x.steps.map((u,i)=>i===5?`(${man(s.coinKRW*u/all)})`:man(s.coinKRW*u/all)).join(' → ')};
 const say={EARNS:()=>`판정: ${name(v.id)} 방식이 스스로 이익을 냈습니다. 실계좌는 바뀌지 않으며, 다시 검증한 뒤 정합니다.`,
  LESS_LOSS:()=>`판정: ${name(v.id)} 방식이 지금보다 나았지만, 스스로 번다는 기준은 채우지 못했습니다.`,
  KEEP:()=>'판정: 금액을 늘리는 방식이 지금 방식보다 낫지 않았습니다.',TOO_FEW:()=>'판정: 거래가 모자라 결론을 내지 않습니다.'}[v.state];
 return `<section class="paper-section"><h4>추매 금액 늘리기 비교 · 가상</h4>
 <div><small>실계좌 단타와 같은 신호, 같은 코인당 한도에서 추매마다 넣는 돈만 다릅니다. 실제 주문은 없습니다.</small></div>
 <div><small>${kst(s.startedAt)} KST 시작 · 각 ${man(s.capitalKRW)}만 원</small></div>
 ${say?`<p><b>${say()}</b></p>`:`<div><small>판정까지: 거래 ${n(p.trades)}/${n(R.trades)}건 · 지금 방식의 손절 ${n(p.stops)}/${n(R.stops)}번 · ${n(p.days)}/${n(R.minDays)}일 (늦어도 ${n(R.maxDays)}일)</small></div>`}
 ${s.error||now-s.asOf>30000||s.stale.length?'<p class="gs-warn">추매 금액 늘리기 비교 시세 또는 장부 갱신 확인 필요</p>':''}
 ${table(['방식','손익','수익률','승률','손절','최대 낙폭','거래당 쓴 돈','종료','보유'],Object.entries(s.books).map(([id,b])=>[name(id),money(b.netUSD,s.fx),pct(b.netPct),pct(b.winPct),n(b.stops)+'번',pct(b.mddPct),b.avgMarginUSD>0?'₩'+n(Math.round(b.avgMarginUSD*s.fx)):'—',n(b.trades),n(b.positions.length)]))}
 ${table(['방식','단계마다 넣는 돈 (만 원, 80점대 롱 기준)'],Object.entries(s.profiles).map(([id,x])=>[name(id),steps(x)]))}
 <div><small>괄호 안 6번째 단계는 손절 자리와 거의 같은 곳이라 실제로는 거의 들어가지 않습니다.</small></div>
 <div><small>과거 4년 시험(같은 원금, 계산기 두 개의 범위): 지금 방식 −788만 ~ −612만 원, 1·2·4·9 −175만 ~ +145만 원, 1·1·2·3·4·5 −80만 ~ +86만 원. 지금보다 덜 잃지만 본전 근처라, 미리 정한 합격 기준은 채우지 못했습니다.</small></div>
 ${fillNote(s,'grow',Object.entries(s.old?.books??{}).map(([id,b])=>[name(id),b]))}</section>`;
}
// 추매 횟수 × 최대 포지션 over 2023-01 to 2026-11, 9M KRW, 10,000 KRW (research/scalp_growing_adds.md).
const GRID_PAST=[[-2776,-3192,-3212,-3388],[-668,-849,-815,-902],[-302,-342,-410,-540],[63,144,112,155],[35,48,-2,18],[-20,-4,-25,-15]];
/** 추매 횟수 × 최대 포지션 (Sung 2026-12-24): one cell, one paper account; the signals and the coin limit are the same for all 24. */
export function gridHTML(s,now){
 if(!s)return '';
 if(!s.ready)return '<p class="gs-warn">'+(s.error?'추매 횟수와 최대 포지션 장부 확인 필요':'추매 횟수와 최대 포지션 비교 시작 대기')+'</p>';
 const R=s.rules,v=s.verdict,p=v.progress,name=id=>{const [,a,o]=id.match(/^a(\d+)m(\d+)$/);return `추매 ${a}번 · 최대 ${o}개`};
 const man=x=>{const m=Math.round(x/1000)/10,t=Math.abs(m)>=100?n(Math.round(Math.abs(m))):Math.abs(m).toFixed(1).replace(/\.0$/,'');return `<span class="${m>0?'paper-profit':m<0?'paper-loss':''}">${m>0?'+':m<0?'−':''}${t}만</span>`};
 const first=u=>{const m=s.coinKRW*u[0]/u.reduce((a,b)=>a+b,0)/10000;return m>=10?n(Math.round(m)):n(Math.round(m*10)/10)};
 const row=(u,a,cells)=>[`<b>${a}번</b><br><small>첫 ${first(u)}만</small>`,...cells],head=['추매',...s.open.map((o,i)=>i?`${n(o)}개`:`최대 ${n(o)}개`)],fit=t=>t.replace('gs-scroll','gs-scroll gs-matrix');
 const say={PASS:()=>`판정: ${v.passed.map(name).join(', ')} 칸이 기준을 채웠습니다. 실계좌는 바뀌지 않으며, 다시 검증한 뒤 정합니다.`,NONE:()=>'판정: 기준을 채운 칸이 없습니다.',TOO_FEW:()=>'판정: 거래가 모자라 결론을 내지 않습니다.'}[v.state];
 return `<section class="paper-section"><h4>추매 횟수와 최대 포지션 비교 · 가상</h4>
 <div><small>실계좌 단타와 같은 신호, 같은 코인당 한도로 움직이는 가상 계좌 ${n(Object.keys(s.cells).length)}개입니다. 추매할 때마다 금액을 약 2배로 늘리고, 추매 횟수와 동시에 들고 있는 코인 수만 다릅니다. 실제 주문은 없습니다.</small></div>
 <div><small>${kst(s.startedAt)} KST 시작 · 칸마다 ${n(Math.round(s.capitalKRW/10000))}만 원 · 칸 안은 손익과 최대 낙폭입니다.</small></div>
 ${say?`<p><b>${say()}</b></p>`:`<div><small>판정까지: 추매 3번·최대 3개 칸의 거래 ${n(p.trades)}/${n(R.trades)}건 · 손절 ${n(p.stops)}/${n(R.stops)}번 · ${n(p.days)}/${n(R.minDays)}일 (늦어도 ${n(R.maxDays)}일)</small></div>`}
 ${s.error||now-s.asOf>30000||s.stale.length?'<p class="gs-warn">추매 횟수와 최대 포지션 비교 시세 또는 장부 갱신 확인 필요</p>':''}
 ${fit(table(head,[...s.steps.map((u,a)=>row(u,a,s.open.map(o=>{const c=s.cells[`a${a}m${o}`];return `${man(c.netUSD*s.fx)}<br><small>${Number.isFinite(c.mddPct)?c.mddPct.toFixed(1).replace('-','−').replace('−0.0','0.0')+'%':'—'}</small>`}))),
  ['<small>끝난 거래<br>(추매 3번)</small>',...s.open.map(o=>`<small>${n(s.cells[`a3m${o}`].trades)}건</small>`)]]))}
 <div><small>최대 10개는 계좌 돈이 먼저 다 차서 실제로는 5~9개까지 들어갑니다. 가장 좋은 칸은 운으로도 좋아 보일 수 있습니다. 그래서 손절을 ${n(R.stops)}번 이상 겪고도 이익이고, 비용이 0.1% 더 들어도 이익이고, 위아래와 옆 칸도 이익일 때만 합격입니다.</small></div>
 <details class="paper-settings-fold" data-gs="gridpast"><summary>과거 4년 계산 (같은 원금)</summary>
 ${fit(table(head,s.steps.map((u,a)=>row(u,a,GRID_PAST[a].map(x=>man(x*10000))))))}
 <div><small>2023년 1월부터 2026년 11월까지입니다. 추매 횟수가 결과를 크게 바꾸고, 최대 개수는 거의 바꾸지 않았습니다. 추매 3번부터는 본전 근처입니다. 더 엄격한 계산기에서는 최대 3개일 때 위에서부터 −2,879만, −1,001만, −528만, −175만, −72만, −95만 원으로 이익인 칸이 없었습니다.</small></div></details>
 ${fillNote(s,'grid',s.old?.books.a3m3?.trades)}</section>`;
}
/** 단타 추매 단계 비교: the same signals, money and coin limit, only the steps of the ladder differ. Five columns of two lines each, so that
 * the whole table is on a phone (Sung 2026-12-24 "이건 뭐지": it was cut off, said too little, and its 손익비 was always empty). */
export function ladderHTML(s,now){
 if(!s)return '';
 if(!s.ready)return '<p class="gs-warn">'+(s.error?'추매 단계 비교 장부 확인 필요':'추매 단계 비교 시작 대기')+'</p>';
 const two=(a,b)=>`${a}<br><small>${b}</small>`,signed=x=>{const t=Number.isFinite(x)?Math.abs(x).toFixed(1):'';return t?(Number(t)?x>0?'+':'−':'')+t+'%':'—'};
 const part=(group,title)=>`<h5>${title}</h5>${table(['비율','손익','승률','최대 낙폭','거래'],Object.entries(s.books).filter(([id])=>s.profiles[id].group===group).map(([id,b])=>[
  two(`<b>${esc(s.profiles[id].label)}</b>`,id.endsWith('-4246')?'지금 방식':'후보'),two(money(b.netUSD,s.fx),signed(b.netPct)),
  two(Number.isFinite(b.winPct)?b.winPct.toFixed(1)+'%':'—','손익비 '+(Number.isFinite(b.pf)?b.pf.toFixed(b.pf<10?2:0):'—')),signed(b.mddPct),two(n(b.trades)+'건','보유 '+n(b.positions.length))]))
  .replace('gs-scroll','gs-scroll gs-matrix')}`;
 const v=s.verdict,R=s.rules,p=v?.progress,say={CHANGE:()=>`기준 통과: ${Object.values(s.profiles).find(x=>x.steps.join('')===v.steps)?.label??v.steps} · 실계좌는 승인 뒤에만 바꿉니다`,
  KEEP:()=>'판정: 지금 방식(4·2·4·6) 유지',ALL_LOSING:()=>'판정: 세 방식 모두 손실 · 단타 운영을 다시 정해야 합니다'};
 const judge=!v?'':v.state==='WAIT'?`<div><small>판정까지 (모두 채우거나 ${R.maxDays}일): 실계좌 조건 ${n(p.strict.trades)}/${R.strict.trades}건, 3단계 이상 ${n(p.strict.deep)}/${R.strict.deep}건 · 75점부터 ${n(p.wide.trades)}/${R.wide.trades}건, 3단계 이상 ${n(p.wide.deep)}/${R.wide.deep}건 · ${n(p.days)}/${R.minDays}일</small></div>`:`<p><b>${esc(say[v.state]())}</b></p>`;
 return `<section class="paper-section"><h4>단타 추매 단계 비교 · 가상</h4>
 <div><small>추매할 때 돈을 어떤 비율로 나눠 넣는 것이 나은지 봅니다. 4·2·4·6은 첫 진입에 4, 추매마다 2, 4, 6을 넣는다는 뜻이고, 지금 실계좌 단타의 방식입니다. 종목당 총금액은 세 방식이 같고, 실제 주문은 없습니다.</small></div>
 <div><small>${kst(s.startedAt)} KST 시작 · 각 ${n(Math.round(s.capitalKRW/10000))}만 원 · 손익에는 보유 중인 거래의 평가손익도 들어 있습니다. 손익비는 번 돈 ÷ 잃은 돈입니다.</small></div>
 ${judge}
 ${s.error||now-s.asOf>30000||s.stale.length?'<p class="gs-warn">추매 단계 비교 시세 또는 장부 갱신 확인 필요</p>':''}
 ${part('strict','실계좌와 같은 진입 (75점부터 + 4시간 횡보)')}${part('wide','75점부터 전부 (횡보 조건 없이, 거래를 빨리 모으는 용도)')}
 ${fillNote(s,'ladder',Object.entries(s.old?.books??{}).map(([id,b])=>[`${s.profiles[id]?.group==='wide'?'75점부터 전부':'실계좌 조건'} ${esc(s.profiles[id]?.label)}`,b]))}</section>`;
}
function preparationHTML(s,now){
 if(!s)return '';
 if(!s.ready)return '<p class="gs-warn">'+(s.error?'축소 비교 장부 확인 필요':'축소 비교 시작 대기')+'</p>';
 const rows=Object.entries(s.books).map(([id,b])=>{
  const v=s.profiles[id];
  return [esc(v.label),n(v.coin??20)+'%',n(v.total??60)+'%',v.drift?n(v.drift)+'bp':'—',
   v.protect?'1% / 2%':'기존',money(b.netUSD,s.fx),pct(b.netPct),pct(b.mddPct),n(b.trades),n(b.positions.length),
   n(b.rejected.ENTRY_DRIFT??0),n(b.addBlocks),b.today?.stopped?(v.protect?'진입·추매 정지':'진입 정지'):b.today?.paused?'진입 보류':'—'];
 });
 return `<section class="paper-section"><h4>재개 전 가상 검증 · C-3 / C-5</h4>
 <small>${kst(s.startedAt)} KST부터 각 ${n(s.capitalKRW)}원 · 공통 신호 ${n(s.signals)}건 · 기존 장부와 시작 시각이 다릅니다.</small>
 ${s.error||now-s.asOf>30000||s.stale.length?'<p class="gs-warn">축소 비교 시세 또는 장부 갱신 확인 필요</p>':''}
 ${table(['가상 장부','종목','전체','이탈 제한','일일 제한','손익','수익률','최대 낙폭','종료','보유','이탈 제외','추매 보류','현재 상태'],rows)}
 <small>@ 뒤는 종목별 증거금 상한입니다. G는 KST 당일 평가손익 포함 −1%에서 신규 진입 보류, −2%에서 당일 신규 진입과 추매 정지입니다. 이탈은 신호 종가와 첫 유효 표시가격을 비교합니다. 실제 체결가는 다를 수 있습니다.</small></section>`;
}
export function strategyHTML(s,now=Date.now()){
 if(!s?.enabled)return '<div class="gs-pair eq-view"><p class="empty-small">가상 전략 비교가 꺼져 있습니다.</p>'+annualHTML(s)+'</div>';
 if(s.legacyRetired||!s.profiles||!s.books){
  const warning=s.error?'계산이 중단되어 마지막 저장값을 표시합니다.':s.stream==='OFF'?'표시가격 구독이 꺼져 있습니다.':'';
  const blocks=[growHTML(s.grow,now),gridHTML(s.grid,now),entryHTML(s.entry,now),ladderHTML(s.ladder,now),sevenHTML(s.seven,now),preparationHTML(s.preparation,now)].filter(Boolean).join('');
  return `<div class="gs-pair eq-view gs-strategies">${warning?'<p class="gs-warn" role="status">'+warning+'</p>':''}${blocks||'<p class="empty-small">활성화된 가상 비교 장부가 없습니다.</p>'}</div>`;
 }
 const annual=annualHTML(s);
 if(!s.ready)return '<div class="gs-pair eq-view"><p class="empty-small">'+(s.error?'장부를 열지 못했습니다. 기존 기록을 보존합니다.':'가상 장부 시작 환율을 기다립니다.')+'</p>'+annual+'</div>';
 const {books,profiles,fx}=s,ids=Object.keys(profiles);
 const title=id=>esc(profiles[id].label);
 const warning=s.error?'계산이 중단되어 마지막 저장값을 표시합니다.':now-s.asOf>30000?'장부 갱신이 지연되고 있습니다.':
  s.stale.length?'시세 갱신 대기 · '+s.stale.map(esc).join(', '):s.stream==='OFF'?'표시가격 구독이 꺼져 있습니다.':'';
 const rows=ids.map(id=>{
  const b=books[id];
  return [title(id),money(b.netUSD,fx),pct(b.netPct),id==='live'?'기준':money(b.netUSD-books.live.netUSD,fx),
   pct(b.winPct),pct(b.mddPct),n(b.lossDays)+' / '+n(b.days),n(b.positions.length),n(b.entries),n(b.trades),
   b.today?.stopped?'손실 한도 도달':'—'];
 });
 const open=ids.flatMap(id=>books[id].positions.map(p=>[title(id),esc(p.symbol),
  p.direction==='LONG'?'<b class="paper-long">롱</b>':'<b class="paper-short">숏</b>',money(p.pnlUSD,fx),
  n(p.score)+' · '+esc(p.grade),n(p.leverage)+'배',p.runner?'러너':n(p.filled)+' / '+n(p.stepsPlanned),
  price(p.averageEntryPrice),price(p.currentPrice),price(p.nextAddPrice),kst(p.at)]));
 const recent=ids.flatMap(id=>books[id].recent.map(x=>({...x,id}))).sort((a,b)=>b.exitAt-a.exitAt);
 return `<div class="gs-pair eq-view gs-strategies">
 <header><div><h4>진입 조건 비교 · 가상 전용</h4><small>각 ${n(s.capitalKRW)}원 · ${kst(s.startedAt)} KST 동시 시작</small></div>
 <small>공통 신호 ${n(s.signals)}건 · 시세 대기 ${n(s.waiting)}건 · 만료 ${n(s.expired)}건</small></header>
 ${warning?'<p class="gs-warn" role="status">'+warning+'</p>':''}
 ${growHTML(s.grow,now)}
 ${gridHTML(s.grid,now)}
 ${entryHTML(s.entry,now)}
 ${ladderHTML(s.ladder,now)}
 ${sevenHTML(s.seven,now)}
 ${atrHTML(s)}
 ${preparationHTML(s.preparation,now)}
 <div class="gs-profiles">${['A','B','C'].map((id,i)=>{
  const b=books[id];
  return `<section class="gs-card"><h4>${['A · 간격과 숏 조건','B · RSI 가점 제거','C · 최대 5배'][i]}</h4>
  <small>${['추매 간격 4% · 숏 급등 5% 이상','A 기준 · 진입 점수와 주문 크기 재계산','B 기준 · 레버리지 상한 적용'][i]}</small>
  <strong>${money(b.netUSD,fx)}</strong><div class="gs-return">${pct(b.netPct)} · ${n(b.trades)}건 종료</div></section>`;
 }).join('')}</div>
 <section class="paper-section"><h4>실시간 성과</h4>
 ${table(['가상 장부','순손익','수익률','실계좌형 대비','승률','최대 낙폭','손실일 / 경과일','보유','진입','종료','신규 진입 정지'],rows)}
 <small>모든 장부는 가상입니다. 기존 가상 v2와 실계좌의 규칙을 각각 복제해 같은 자본으로 비교합니다. 보유 손익도 포함하며 손실일은 KST 기준으로 마감한 날만 셉니다.</small></section>
 <section class="paper-section"><h4>보유 포지션</h4>
 ${table(['장부','종목','방향','순손익','점수 · 등급','배율','단계','평균 진입','표시가격','다음 추매','진입 KST'],open,'현재 보유 중인 가상 포지션이 없습니다.')}</section>
 <details data-gs="expenses" class="paper-settings-fold"><summary>조건별 진입과 비용</summary>
 ${table(['장부','간격 설정','숏 급등 기준','숏 비중','RSI 가점','최대 배율','조건 통과','수수료','추정 펀딩','추정 슬리피지'],ids.map(id=>{
  const b=books[id],v=profiles[id];return [title(id),n(v.gap)+'%',v.move?n(v.move)+'%':'추가 기준 없음',n(v.short)+'배',v.rsi?'유지':'제거',
   n(v.cap)+'배',n(b.passed),money(b.feesUSD,fx),money(b.fundingUSD,fx),money(b.slipUSD,fx)];
 }))}
 <p>가상 v2는 3단계부터 같은 방향 신규 진입을 제한하고, 나머지는 실계좌형 보유 한도를 따릅니다. 종목당 20%, 전체 60%, 평소 3종목·추매 중 2종목, 일일 실현손실 한도 10%를 적용합니다. 보유는 최대 6시간, 마지막 단계 도달 후 최대 3시간입니다.</p>
 <p>간격은 ATR과 손절선에 따라 달라집니다. 10배에서는 상한이 3.375%입니다. Gate 표시가격을 5초마다 확인하며 첫 진입 0.14%, 추매와 시장가 종료 0.03% 비용을 가정합니다. 실제 호가와 다를 수 있습니다. 고정 환율 1 USDT당 ${price(fx)}원 · ${kst(s.asOf)} KST 갱신</p></details>
 <details data-gs="trades" class="paper-settings-fold"><summary>최근 종료 거래</summary>
 ${table(['장부','종목','방향','순손익','사유','종료 KST'],recent.map(x=>[title(x.id),esc(x.symbol),x.direction==='LONG'?'롱':'숏',money(x.net,fx),esc(reason[x.reason]||x.reason),kst(x.exitAt)]),'종료된 거래가 없습니다.')}</details>
 ${annual}</div>`;
}

export const reversalHTML=data=>renderReversal(data,{esc,price,n,kst,pct,money,table});

export function bindSlotPair(universe,syncUniverse){
 const root=document.getElementById('gateSlotPair'),tab=document.getElementById('gateSlotTab'),old=document.getElementById('gateUniverseTab');
 const strategies=document.getElementById('gateStrategies'),strategiesTab=document.getElementById('gateStrategiesTab');
 const quality=document.getElementById('gateEntryQuality'),qualityTab=document.getElementById('gateQualityTab');
 const reversal=document.getElementById('gateReversal'),reversalTab=document.getElementById('gateReversalTab');
 if(!root&&!strategies&&!quality&&!reversal)return;
 let active;
 const visible=()=>((root&&!root.hidden)||quality?.hidden===false||strategies?.hidden===false||reversal?.hidden===false)&&location.hash==='#gatecompare'&&!document.hidden;
 async function refresh(){
  if(!visible()||active)return;
  const showQuality=quality?.hidden===false,showStrategies=strategies?.hidden===false;
  const showReversal=reversal?.hidden===false;
  const target=showReversal?reversal:showStrategies?strategies:showQuality?quality:root;
  if(!target)return;
  const request=new AbortController();active=request;
  const timer=setTimeout(()=>request.abort(),8000);
  try{
   const r=await fetch(showReversal?'/api/shadow/gate/strategies?view=reversal':showStrategies?'/api/shadow/gate/strategies':showQuality?'/api/shadow/gate/entry-quality':'/api/shadow/gate/slots',{cache:'no-store',signal:request.signal});
   if(!r.ok)throw Error('HTTP');
   const data=await r.json();
   if(active!==request||!visible())return;
   const opened=[...target.querySelectorAll('details[open]')].map(d=>d.dataset.gs);
   const scroll=[...target.querySelectorAll('.gs-scroll')].map(d=>[d.scrollLeft,d.scrollTop]);
   const focus=target.contains(document.activeElement)?document.activeElement.closest('details')?.dataset.gs:null;
   target.innerHTML=showReversal?reversalHTML(data):showStrategies?strategyHTML(data):showQuality?qualityHTML(data):pairHTML(data);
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
  if(!view)return;
  active?.abort();active=null;
  for(const [panel,button] of [[root,tab],[universe,old],[quality,qualityTab],[strategies,strategiesTab],[reversal,reversalTab]]){
   if(!panel||!button)continue;
   panel.hidden=panel!==view;button.setAttribute('aria-pressed',String(panel===view));
  }
  syncUniverse?.(view===quality,view===strategies,view===reversal);sync();
 }
 tab?.addEventListener('click',()=>select(root));
 old?.addEventListener('click',()=>select(universe));
 strategiesTab?.addEventListener('click',()=>select(strategies));
 reversalTab?.addEventListener('click',()=>select(reversal));
 qualityTab?.addEventListener('click',()=>select(quality));
 document.addEventListener('visibilitychange',sync);
 window.addEventListener('hashchange',sync);
 setInterval(refresh,10000);sync();
}
