// Read-only Gate comparison. All strings from the report pass through esc().
const titles = {
  current:'현행형', currentFast:'현행형 · 즉시', grow:'초기 축소 · 대기',
  growFast:'초기 축소 · 즉시', growRest:'초기 축소 · 지정가',
  fiveFast:'5단 · 즉시', fiveRest:'5단 · 지정가', stepFlat:'종목 횡보 · 단계별 익절',
  recoverFlat:'종목 횡보 · 회복 익절', recover:'종목 또는 BTC 횡보 · 회복 익절',
};
const why = {STOP:'비상 손절',FINAL:'최종 손절',TIME:'보유 만료',
  RUNNER_TIME:'러너 만료',TRAIL:'추적 청산',TAKE:'지정가 익절'};
const problems = {MODULE_FAILED:'비교용 모듈을 읽지 못했습니다. 서버 버전과 설치 파일을 확인하세요.',
  PRICE_FAILED:'공개 시세 처리에 실패했습니다.',CHECK_FAILED:'최근 장부를 갱신하지 못했습니다.',
  INIT_FAILED:'장부를 읽을 수 없습니다. 기존 기록을 유지합니다.',
  FEED_OFF:'비교용 공개 시세 수신이 꺼져 있습니다.',HALTED:'장부 검증에 실패해 계산을 보류했습니다.',
  SAVE_FAILED:'마지막 저장에 실패했습니다. 표시된 값은 메모리 기준입니다.'};
const ratio=(a,b)=>b>0?100*a/b:null;
const atDate=t=>Number.isFinite(t) && Math.abs(t)<8.63e15 ? new Date(t+9*3600000).toISOString().slice(0,10) : '—';
const delta=(x,suffix='')=>Number.isFinite(x)?(x>0?'+':'')+x.toFixed(2)+suffix:'—';
const side=p=>p.direction==='SHORT'?'숏':'롱';
const name=id=>Object.hasOwn(titles,id)?titles[id]:'기타';

const conditions = {
  rsi:'RSI 3봉 변화가 진입 방향',trend:'ADX 35 이상',mfi:'롱 MFI 40 이하 · 숏 60 이상',
  divergence:'RSI 다이버전스',vwap:'5시간 VWAP과 역방향 3% 초과',poc:'거래 집중 가격과 5% 이내',
  retrace:'되돌림 12% 이상',oi:'30분 OI 1% 이상 감소',cvd:'진입 방향 CVD 15% 초과',funding:'롱 음수 · 숏 양수 펀딩',
};
function indicatorView(books,fmt,cash) {
  const {table,n,pct}=fmt;
  const cells=g=>[n(g.n),pct(ratio(g.w,g.n)),g.n?cash(g.net/g.n):'—',g.n?cash(g.worst):'—'];
  const sections=['current','growFast','recover'].map(id=>{
    const b=books[id];
    if (!b?.trades || !b.indicators) return '';
    const rows=Object.entries(conditions).flatMap(([key,label])=>{
      const g=b.indicators[key];
      return g?[[label,...cells(g.yes),...cells(g.no),n(g.missing)]]:[];
    });
    return rows.length?`<h4>${name(id)} · 종료 ${n(b.trades)}건</h4>`+
      table(['진입 당시 조건','충족','승률','건당 순손익','최대 손실','미충족','승률','건당 순손익','최대 손실','미확인'],rows,''):'';
  }).join('');
  return `<details class="paper-settings-fold" data-gs="rev-indicators">
   <summary>진입 지표별 승률과 건당 순손익</summary>
   <p>신호 시점의 지표로 종료 거래를 나눴습니다. 값이 없는 거래는 미확인에 표시합니다. 같은 거래가 여러 지표에 포함되며, 각 조건을 적용했을 때의 수익을 보장하지 않습니다.</p>
   ${sections||'<p>현행형, 초기 축소 즉시형, BTC 횡보를 포함한 회복 익절형에서 첫 종료 거래를 기다립니다.</p>'}
   <p>5분봉 60개로 계산합니다. 거래 집중 가격은 최근 42개 봉의 대표 가격과 거래대금으로 추정합니다. OI, CVD, 펀딩은 스캐너가 수집한 값만 사용합니다.</p>
  </details>`;
}

// Flat exits stay in the denominator, exactly like the displayed win rate.
// No break-even estimate before we have observed both a profit and a loss.
export function payoffStats({n, wins, profit, loss}) {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(wins) || wins<=0 || wins>=n ||
      !Number.isFinite(profit) || !Number.isFinite(loss) || profit<=0 || loss<=0) return null;
  const up=profit/wins, down=loss/(n-wins);
  const threshold=100*down/(up+down);
  return {up, down, threshold, room:100*wins/n-threshold, multiple:down/up};
}

function evidenceView(list,{n,esc,table},cash) {
  const closed=list.filter(([,b])=>b.trades>0);
  if (!closed.length || !closed.some(([,b])=>b.evidence)) return '';
  const ready=closed.filter(([,b])=>b.evidence);
  const seconds=ms=>Number.isFinite(ms)?(ms/1000).toFixed(2)+'초':'—';
  const rows=ready.map(([id,b])=>{
    const x=b.evidence;
    return [name(id),n(x.n),n(x.symbols),cash(x.net),
      x.top ? esc(x.top.symbol)+'<small>'+cash(x.top.net)+'</small>' : '—',cash(x.withoutTop),
      n(x.gaps),n(x.clean),cash(x.cleanNet),id==='current'?'기준':n(x.paired),
      id==='current'?'—':cash(x.pairedDelta)];
  });
  const timing=ready.map(([id,b])=>{
    const x=b.evidence;
    return [name(id),n(x.timed),seconds(x.signalMs),seconds(x.registerMs),seconds(x.fillMs)];
  });
  const one=ready.filter(([,b])=>b.evidence.symbols===1).length;
  const none=ready.filter(([,b])=>b.evidence.clean===0).length;
  return `<details class="paper-settings-fold" data-gs="rev-evidence">
   <summary>종목 집중도와 시세 공백 · 장부별 최근 최대 48건</summary>
   <p>집계 가능한 ${n(ready.length)}개 장부 중 ${n(one)}개는 종료 거래가 한 종목에 몰렸고, ${n(none)}개는 공백 없는 종료 거래가 없습니다.</p>
   ${ready.length<closed.length||ready.some(([,b])=>b.evidence.unknown)?'<p>일부 종료 기록의 시세 간격 또는 거래 식별 정보가 없어 해당 비교에서 제외했습니다.</p>':''}
   ${table(['전략','종료','종목 수','순손익','이익 1위 종목','1위 제외','공백 거래','공백 없음','공백 없는 손익','현행과 공통','공통 차이'],rows,'')}
   <p>1위 제외는 가장 많이 번 종목의 거래를 모두 뺀 순손익입니다. 남은 종목이나 흑자 종목이 없으면 표시하지 않습니다. 거래를 다시 선택하지는 않습니다.</p>
   <p>보유 중 유효 시세 사이가 15초를 넘으면 공백으로 셉니다. 공통 차이는 종목·방향·신호 시각이 같고 두 장부 모두 공백이 없는 거래에 한해 후보 손익에서 현행형 손익을 뺀 값입니다. 대기 중 시세 공백은 확인할 수 없습니다.</p>
   <h4>봉 마감부터 첫 체결까지 · 구간별 평균</h4>
   ${table(['전략','시각 확인','마감 → 신호 기록','신호 기록 → 장부 접수','접수 → 첫 체결'],timing,'')}
   <p>마지막 구간에는 봉 마감 후 최소 10초를 기다리는 시간 중 접수 후 남은 시간과 지정가 대기가 포함됩니다. 실제 서버 처리 시간은 이 값과 다를 수 있습니다.</p>
  </details>`;
}

function payoffView(list, {n,pct,table}, cash) {
  const rows=list.filter(([,b])=>b.trades>0).map(([id,b])=>{
    const x=payoffStats({n:b.trades,wins:b.wins,profit:b.profit,loss:b.loss});
    return [name(id),n(b.trades),pct(b.wr),pct(x?.threshold),delta(x?.room,'%p'),
      x?cash(x.up):'—',x?cash(-x.down):'—',x?x.multiple.toFixed(1)+'회':'—',
      b.losses>0 && b.worst<0?cash(b.net+b.worst):'—'];
  });
  return `<details class="paper-settings-fold" data-gs="rev-payoff">
   <summary>승률과 손익분기점 · 최악 손실이 한 번 더 난다면</summary>
   <p>종료 거래만 사용합니다. 여유는 승률에서 손익분기 승률을 뺀 값입니다. 이익과 손실이 모두 관측돼야 계산하며, 보합은 비수익 거래에 포함합니다.</p>
   ${table(['전략','종료','승률','손익분기 승률','여유','평균 이익','평균 비수익','손실 만회¹','최악 1건 추가²'],rows,'종료 거래를 기다리고 있습니다.')}
   <p>¹ 평균 비수익액을 메우는 데 필요한 평균 이익 횟수입니다. ² 종료 순손익에 가장 큰 손실 한 건을 다시 더한 가정입니다. 손실 기록이 없으면 표시하지 않습니다.</p>
  </details>`;
}

function historyView(a,{n,table,pct}) {
  if (!a?.rows?.length) return '';
  const rate=x=>Number.isFinite(x) && x!==0 && Math.abs(x)<.005
    ? (x<0?'−':'+')+Math.abs(x).toPrecision(2)+'%' : delta(x,'%');
  const rows=a.rows.map(r=>[name(r.id),n(r.base.n),rate(r.base.net),rate(r.same),n(r.minute.n),
    rate(r.minute.net),pct(r.minute.wr),rate(r.minute.mdd),rate(r.extra),rate(r.late),rate(r.minute.noBest5)]);
  const exits=a.rows.filter(r=>r.trails && (r.trail5 || r.trail1)).map(r=>[
    name(r.id),rate(r.base.net),rate(r.trail5?.net),n(r.trail5?.n),rate(r.minute.net),
    rate(r.trail1?.net),n(r.trail1?.n),rate(r.trail1?.mdd)]);
  const risk=a.rows.map(r=>{
    const z=r.minute, x=payoffStats(z);
    return [name(r.id),n(z.n),pct(z.wr),pct(x?.threshold),delta(x?.room,'%p'),rate(z.worst),
      Number.isFinite(z.net) && Number.isFinite(z.worst) && z.worst<0?rate(z.net+z.worst):'—'];
  });
  return `<details class="paper-settings-fold" data-gs="rev-history">
   <summary>365일 백테스트 · 5분봉과 1분봉</summary>
   <p>${atDate(a.from)} ~ ${atDate(a.to-1)} KST · 전월 거래대금 상위 120종목 · 고정 원금 기준입니다.
    전체 신호 ${n(a.input)}건 중 1분봉 요청 ${n(a.eligible)}건, 자료 완성 ${n(a.minute)}건입니다. 봉 간격의 영향은 동일 표본 5분봉과 1분봉에서 비교하세요.</p>
   <p>아래 기본 계산은 부분 익절 후 잔량을 목표가에서 시장가 비용을 빼고 정리합니다. 실시간 가상 장부는 잔량을 추적합니다. 전량 익절형은 잔량이 없습니다.</p>
   ${table(['전략','5분 종료','5분 수익률','동일 표본 5분','1분 종료','1분 수익률','1분 승률','1분 최대 낙폭','비용 +10bp','1분 지연','상위 5일 제외'],rows,'')}
   <p>마지막 세 가지는 1분봉에서 따로 계산했습니다. 체결마다 0.1% 추가 비용, 진입 1분 지연, 수익 상위 5일 제외의 영향입니다.</p>
   ${exits.length?`<h4>부분 익절 후 잔량을 추적하면</h4>
    <p>20% 익절 후 남은 수량에 0.3% 추적 청산을 적용합니다. 마감가로 추적선을 갱신하므로 실시간 시세와 차이가 있습니다. 보유 시간이 바뀌면 다음 진입과 종료 건수도 달라질 수 있습니다.</p>
    ${table(['전략','5분 기본','5분 추적','5분 추적 종료','1분 기본','1분 추적','1분 추적 종료','1분 추적 낙폭'],exits,'')}`:''}
   <h4>1분봉 기본 계산 · 손실 민감도</h4>
   <p>최악 1건 추가는 같은 규모의 손실을 한 번 더 가정한 누적 수익률입니다. 과거 모의 결과와 새 가상 장부의 손익은 별도입니다.</p>
   ${table(['전략','종료','승률','손익분기 승률','여유','최악 1건','최악 1건 추가'],risk,'')}
  </details>`;
}

export function renderReversal(data,fmt) {
  const {esc,n,kst,pct,money,table,price}=fmt;
  const s=data?.reversal, hist=historyView(data?.history,fmt);
  const problem=s?.error && (Object.hasOwn(problems,s.error)?problems[s.error]:'장부 갱신 상태를 확인하세요.');
  const state=!s?.enabled?'비교 장부가 꺼져 있습니다.':'시작 환율을 기다리고 있습니다.';
  if (!s?.ready || !s.books?.current) return `<div class="gs-pair gr-view">
    <p class="${problem?'gs-warn':'empty-small'}">${problem||state}</p>${hist}</div>`;

  const cash=x=>money(x,s.fx), list=Object.entries(s.books);
  const elapsed=s.asOf-s.startedAt;
  const age=Number.isFinite(s.asOf) && Date.now()-s.asOf > 90000;
  const delayed=Number.isFinite(data.scanAt) && s.asOf-data.scanAt>10*60000;
  const stale=s.stale??[];
  const warn=[problem,age?'장부가 90초 넘게 갱신되지 않았습니다.':null,
    delayed?'마지막 스캔 이후 10분이 지났습니다.':null,
    stale.length?'가격 지연 · '+esc(stale.join(', ')):null].filter(Boolean);
  const hdr=warn.length?'확인 필요':s.waiting?'시세 대기':data.scanAt?'관측 중':'첫 스캔 대기';
  const pnl=b=>b.net+b.floating;
  const selected=list.map(([id,b])=>{
    const prof=s.profiles?.[id];
    const strategy=esc(prof?.label??name(id));
    const steps=esc(prof?.steps?.join('·'));
    const draining=prof?.retired?' · 종료 대기(신규 중지)':'';
    const x=b.evidence;
    const note=x && (x.symbols===1 || !x.clean)
      ? '<small class="gr-alert">최근 '+n(x.n)+'건'+(x.symbols===1?' 단일 종목':'')+
        (x.clean?'':x.gaps===x.n?'<br>모두 시세 공백':'<br>공백 여부 확인 필요')+'</small>' : '';
    return `<tr>
     <th scope="row"><strong>${strategy}</strong><small>${steps} · 최대 ${n(prof?.cap)}배${draining}</small></th>
     <td><b>${cash(pnl(b))}</b><small>${delta(b.equityPct,'%')}</small>${note}</td>
     <td>${n(b.open.length)} / ${n(b.trades)}<small>대기 ${n(b.pending.length)}</small></td>
     <td>${pct(b.wr)}<small>${n(b.wins)}승 ${n(b.losses)}패</small></td>
     <td>${b.trades||b.open.length?pct(b.drawdown):'—'}<small>${n(b.stops)}회 손절</small></td>
     <td>${b.losses?cash(b.worst):'—'}<small>최종 단계 ${n(b.full)}건</small></td>
    </tr>`;
  }).join('');
  const held=list.flatMap(([id,b])=>b.open.map(p=>[name(id),esc(p.symbol),side(p),n(p.n)+'단',
    price(p.avg),price(p.mark),cash(p.floating),p.runnerAt?'추적 중':price(p.next),p.exitPending?'청산 대기':kst(p.deadline)]));
  const waiting=list.flatMap(([id,b])=>b.pending.map(p=>[name(id),esc(p.symbol),side(p),price(p.level),kst(p.until)]));
  const paired=list.filter(([id])=>id!=='current').map(([id,b])=>{
    const c=b.comparison;
    return [name(id),n(c.common),c.common?cash(c.sameDelta):'—',n(c.only),c.only?cash(c.onlyNet):'—',
      n(c.missed),c.missed?cash(c.missedNet):'—',cash(c.sameDelta+c.onlyNet-c.missedNet)];
  });
  const costs=list.map(([id,b])=>[name(id),cash(b.net),cash(b.floating),cash(-b.fees),cash(-b.funding),
    cash(-b.impact),b.trades?cash(b.netPlus10):'—',b.trades?delta(b.avgLatencyMs/1000,'초').replace(/^\+/,''):'—',
    b.trades?delta(b.avgDriftBp,'bp'):'—',n(b.skipped),n(b.gaps)]);
  const recent=list.flatMap(([id,b])=>b.recent.map(t=>({...t,id}))).sort((a,b)=>b.exitAt-a.exitAt)
    .map(t=>[name(t.id),esc(t.symbol),side(t),n(t.n)+'단',cash(t.net),
      Object.hasOwn(why,t.reason)?why[t.reason]:esc(t.reason),kst(t.entryAt),kst(t.exitAt)]);
  return `<div class="gs-pair gr-view">
   <section class="gr-intro">
    <div class="gr-title"><h4>단타 검증 <span>가상 전용</span></h4>
     <span class="gr-status${warn.length?' gr-alert':''}">${hdr} · ${kst(s.asOf)} KST</span>
    </div>
    <p>장부별 원금 ${n(s.capitalKRW/10000)}만 원 · ${kst(s.startedAt)} 시작 · ${n(Math.floor(elapsed/3600000))}시간 경과</p>
    <div class="gr-stat">
     <div>관측 신호<strong>${n(s.observed)}<small>건</small></strong></div>
     <div>종목 횡보 통과<strong>${n(s.core)}<small>건</small></strong></div>
     <div>BTC 횡보 추가<strong>${n(s.accepted-s.core)}<small>건</small></strong></div>
     <div>시세 대기 만료<strong>${n(s.expired)}<small>건</small></strong></div>
    </div>
    ${warn.map(x=>'<p class="gs-warn">'+x+'</p>').join('')}
   </section>
   <section class="gr-result">
    <div class="gr-title"><h4>비용 차감 성과</h4><small>미실현 손익 포함 · 10초마다 갱신</small></div>
    <div class="gs-scroll"><table>
      <thead><tr>${['전략과 비중','순손익','보유 / 종료','승률','최대 낙폭','최대 단일 손실'].map(t=>'<th scope="col">'+t+'</th>').join('')}</tr></thead>
      <tbody>${selected}</tbody>
    </table></div>
    <p>${list.some(([,b])=>b.trades)?'승률·손절·단일 손실은 종료 거래 기준입니다.':'종료 거래가 없어 승률과 단일 손실은 아직 표시하지 않습니다.'} 같은 신호를 여러 장부가 사용하므로 거래 수를 합산하지 않습니다.</p>
   </section>
   ${held.length?`<section class="gr-result"><h4>현재 보유</h4>${table(['전략','종목','방향','단계','평단','표시가격','평가손익','다음 추매','보유 기한 KST'],held,'')}</section>`:''}
   ${waiting.length?`<section class="gr-result"><h4>첫 지정가 대기</h4>${table(['전략','종목','방향','가격','만료 KST'],waiting,'')}</section>`:''}
   ${evidenceView(list,fmt,cash)}
   ${payoffView(list,fmt,cash)}
   <details class="paper-settings-fold" data-gs="rev-match"><summary>현행형 대비 차이 · 공통 거래와 놓친 거래</summary>
    <p>모든 장부에서 종료 또는 만료된 신호끼리 비교합니다. 미결 신호는 ${n(s.unresolved)}건입니다. 마지막 열은 공통 거래의 차액에 후보만 진입한 손익을 더하고 현행형만 진입한 손익을 뺀 값입니다.</p>
    ${table(['전략','공통 건수','공통 손익 차이','후보만','후보 손익','현행만','현행 손익','전체 차이'],paired,'')}
   </details>
   <details class="paper-settings-fold" data-gs="rev-cost"><summary>체결 비용과 지연 · 추가 10bp 검증</summary>
    <p>종료 거래의 비용은 순손익에 이미 반영됩니다. 추가 비용은 매수·매도 체결금액마다 10bp를 더 뺀 결과입니다. 마감 → 체결은 지정가 대기를 포함한 누적 평균입니다. 진입 이탈은 신호 종가 대비 불리하면 양수입니다.</p>
    ${table(['전략','종료 손익','평가손익','수수료','펀딩 추정','체결 비용','추가 비용 후','마감 → 체결','진입 이탈','추매 보류','시세 공백 거래'],costs,'')}
   </details>
   <details class="paper-settings-fold" data-gs="rev-end"><summary>최근 종료 거래 · 장부별 최대 6건</summary>
    ${table(['전략','종목','방향','단계','순손익','종료 사유','진입 KST','종료 KST'],recent,'아직 종료된 거래가 없습니다.')}
   </details>
   ${indicatorView(s.books,fmt,cash)}
   ${hist}
   <details class="paper-settings-fold" data-gs="rev-rules"><summary>조건과 관측 품질</summary>
    <p>공통 조건은 75점 이상, 종목 4시간 횡보입니다. 마지막 장부만 BTC 4시간 횡보일 때 종목 추세가 확인된 신호도 허용합니다. 종목당 최대 20%, 합계 60%, 동시 3종목, 추매 중 2종목이 한도입니다.</p>
    <p>대기형은 3단계부터 역방향 장대봉에서 추매를 미룹니다. 즉시형은 추매 조건이 맞은 뒤 2초가 지나서 관측한 가격을 사용하고 지정가형은 3bp 이상 통과해야 체결로 봅니다. 기본 익절은 20% 정리 후 0.3% 추적입니다.</p>
    <p>1·3·5 장부는 신호 종가보다 2% 유리한 지정가를 30분간 기다립니다. 수수료 여유분을 더하기 전 익절 폭은 단계별 방식이 0.8·1.6·2.4%, 회복 방식이 1.2·3·3%입니다. 해당 가격에서 전량 정리합니다.</p>
    <p>공개 체결가와 표시가격으로 체결을 추정합니다. 첫 진입은 봉 마감 10초 이후 새 시세부터 평가합니다. 비용은 진입 14bp, 추매 5bp, 일반 청산 12bp, 손절 25bp이며 시장가 수수료 4.7bp, 지정가 수수료 2bp와 8시간마다 펀딩 1bp를 가정합니다. 호가 잔량과 대기 순서는 확인할 수 없습니다.</p>
    <p>환율 ${price(s.fx)}원 고정 · 시세 쌍 ${n(s.quotes)}건 · 장부 갱신 15초 초과 공백 ${n(s.gaps)}회 · 시간봉 ATR 미확보 ${n(s.missingAtr)}건 · 5분봉 지표 미확보 ${n(s.missingIndicators)}건 · 순위 미확보 ${n(s.missingRank)}건</p>
    <p>121위 이하와 순위 미확보 종목은 배정액을 절반으로 줄입니다. 마지막 스캔 ${kst(data.scanAt)} KST · 마지막 시세 ${kst(s.quoteAt)} KST</p>
    ${s.retiredIds?.length?`<p>실효성이 낮거나 중복된 ${n(s.retiredIds.length)}개 장부는 신규 진입을 중지하고 화면에서 숨겼습니다. 기존 기록은 파일에 그대로 보존됩니다.</p>`:''}
   </details>
  </div>`;
}
