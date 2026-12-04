// High-impact macroeconomic indicator calendar bar on the main dashboard.
// Features a live 1-second countdown, immediate actual-vs-forecast results,
// companion sub-indicators, crypto polarity tags, and simultaneous-release reversal conflict warnings.

const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const kstTime=t=>t?new Date(t).toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul',hour12:false,hour:'2-digit',minute:'2-digit'}):'—';

export function formatClientCountdown(at,now=Date.now(),{hasActual=false,expectsActual=true}={}){
 if(hasActual)return '발표 완료';
 const diffMs=Number(at)-Number(now);
 if(diffMs<=0){
  const agoMin=Math.floor(Math.abs(diffMs)/60000);
  if(agoMin<15)return expectsActual?'발표 완료 · 결과 수집 중':'진행 중 · 변동성 유의';
  if(agoMin<60)return `${agoMin}분 전 발표`;
  return `${Math.floor(agoMin/60)}시간 전 발표`;
 }
 if(diffMs<24*3600000){
  const totalSec=Math.max(0,Math.ceil(diffMs/1000));
  const h=Math.floor(totalSec/3600);
  const m=Math.floor((totalSec%3600)/60);
  const s=totalSec%60;
  const p2=n=>String(n).padStart(2,'0');
  return h>0?`T-${p2(h)}:${p2(m)}:${p2(s)}`:`T-${p2(m)}:${p2(s)}`;
 }
 const hrs=Math.floor(diffMs/3600000);
 const days=Math.floor(hrs/24);
 const remHr=hrs%24;
 return remHr>0?`${days}일 ${remHr}시간 후`:`${days}일 후`;
}

function surpriseChip(ev){
 if(!ev?.surprise)return '';
 const dir=String(ev.surprise.direction||'').toLowerCase();
 const delta=ev.surprise.deltaText&&ev.surprise.deltaText!=='0'?` ${ev.surprise.deltaText}`:'';
 return `<span class="econ-surprise ${esc(dir)}">${esc(ev.surprise.labelKo)}${esc(delta)}</span>`;
}

function impactChip(ev){
 if(!ev?.cryptoImpact?.labelKo)return '';
 const tone=String(ev.cryptoImpact.tone||'neutral').toLowerCase();
 return `<span class="econ-impact ${esc(tone)}">${esc(ev.cryptoImpact.labelKo)}</span>`;
}

function renderSubEvents(subEvents){
 if(!Array.isArray(subEvents)||!subEvents.length)return '';
 const rows=subEvents.map(sub=>{
  const vals=[];
  if(sub.actual)vals.push(`<span class="econ-actual">실제 <b>${esc(sub.actual)}</b></span>`);
  if(sub.forecast)vals.push(`예상 <b>${esc(sub.forecast)}</b>`);
  if(sub.previous)vals.push(`이전 <b>${esc(sub.previous)}</b>`);
  const surp=surpriseChip(sub);
  const imp=impactChip(sub);
  return `
   <div class="econ-sub-item">
    <span class="econ-sub-name">↳ ${esc(sub.titleKo)}</span>
    <span class="econ-sub-vals">${vals.length?vals.join(' · '):'발표 대기'}${surp?` ${surp}`:''}${imp?` ${imp}`:''}</span>
   </div>`;
 }).join('');
 return `<div class="econ-sub-box"><div class="econ-sub-label">동시 발표 세부 지표 (${subEvents.length}건)</div>${rows}</div>`;
}

function renderBacktestLine(bt){
 if(!bt||!bt.sampleCount)return '';
 const dirParts=[];
 if(bt.aboveAvgRet60mPct!=null)dirParts.push(`상회 시 ${bt.aboveAvgRet60mPct>=0?'+':''}${bt.aboveAvgRet60mPct}%`);
 if(bt.belowAvgRet60mPct!=null)dirParts.push(`하회 시 ${bt.belowAvgRet60mPct>=0?'+':''}${bt.belowAvgRet60mPct}%`);
 const dirTxt=dirParts.length?` · ${dirParts.join(' / ')}`:'';
 return `<div class="econ-bt">📊 <b>2년 BTC 실측</b> (${bt.sampleCount}회): 15분 <b>${bt.avgRange15mPct}%</b> (평상시 ${bt.vsBaseline15mX}배) · 1H <b>${bt.avgRange60mPct}%</b> (최대 ${bt.maxRange60mPct}%) · 휩소 반전 <b>${bt.whipsawRatePct}%</b>${esc(dirTxt)}</div>`;
}

function renderEventRow(ev,isRecent=false){
 const tierCls=ev.tier==='CRITICAL'?'critical':(ev.tier==='HIGH'?'high':'watch');
 const tierIcon=ev.tier==='CRITICAL'?'🔥':(ev.tier==='HIGH'?'🔴':'🟡');
 const hasActual=Boolean(ev.actual);
 const imminentCls=!isRecent&&!hasActual&&ev.isImminent?' imminent':'';
 const releasedCls=hasActual&&ev.isJustReleased?' released':'';
 const conflictCls=ev.conflict?.detected?' conflict':'';
 const metrics=[];
 if(hasActual)metrics.push(`<span class="econ-actual">실제 <b>${esc(ev.actual)}</b></span>`);
 if(ev.forecast)metrics.push(`<span>예상 <b>${esc(ev.forecast)}</b></span>`);
 if(ev.previousBeforeRevision)metrics.push(`<span>전월 수정 <b>${esc(ev.previousBeforeRevision)} → ${esc(ev.previous)}</b></span>`);
 else if(ev.previous)metrics.push(`<span>이전 <b>${esc(ev.previous)}</b></span>`);
 if(/^https:\/\/mediacenter\.adp\.com\//.test(ev.officialUrl||''))metrics.push(`<a href="${esc(ev.officialUrl)}" target="_blank" rel="noopener noreferrer">ADP 원문</a>`);
 const surp=surpriseChip(ev);
 const imp=impactChip(ev);
 const cdAttrs=!hasActual?` data-econ-cd="1" data-econ-at="${Number(ev.at)||0}" data-econ-expects="${ev.expectsActual===false?'0':'1'}"`:'';
 const periodTag=ev.period?` <span class="econ-period">${esc(ev.period)}</span>`:'';
 const btHtml=renderBacktestLine(ev.backtest);
 const conflictHtml=ev.conflict?.detected?`<div class="econ-conflict-box">⚡ ${esc(ev.conflict.summaryKo)}</div>`:'';
 const subHtml=renderSubEvents(ev.subEvents);
 const hasDetail=Boolean(ev.watchItemsKo||ev.reversalKo);
 const autoOpen=ev.isJustReleased||ev.conflict?.detected?' open':'';
 const detailHtml=hasDetail?`
  <details class="econ-detail-fold"${autoOpen}>
   <summary>세부 항목 · 반전 변수 보기</summary>
   <div class="econ-detail-body">
    ${ev.watchItemsKo?`<div><b>🔍 세부 체크:</b> ${esc(ev.watchItemsKo)}</div>`:''}
    ${ev.reversalKo?`<div><b>🔄 반전 주의:</b> ${esc(ev.reversalKo)}</div>`:''}
   </div>
  </details>`:'';

 return `
  <div class="econ-row${imminentCls}${releasedCls}${conflictCls}${isRecent&&!ev.isJustReleased?' recent':''}">
   <div class="econ-row-main">
    <div class="econ-row-left">
     <span class="econ-tier ${tierCls}">${tierIcon} ${esc(ev.tierLabelKo||'참고')}</span>
     <div class="econ-title-wrap">
      <div class="econ-title">${esc(ev.flag||'🇺🇸')} <b>${esc(ev.titleKo)}</b>${periodTag}${ev.title&&ev.title!==ev.titleKo?` <small class="econ-orig">${esc(ev.title)}</small>`:''}</div>
      ${ev.hintKo?`<div class="econ-hint">${esc(ev.hintKo)}</div>`:''}
      ${btHtml}
     </div>
    </div>
    <div class="econ-row-right">
     <div class="econ-time"><b>${esc(ev.kstDateLabel)} ${esc(ev.kstTimeLabel)}</b> <span class="econ-cd${imminentCls}${hasActual?' done':''}"${cdAttrs}>${esc(ev.countdownKo)}</span></div>
     ${metrics.length||surp||imp?`<div class="econ-vals">${metrics.join(' · ')}${surp?` ${surp}`:''}${imp?` ${imp}`:''}</div>`:''}
    </div>
   </div>
   ${conflictHtml}
   ${subHtml}
   ${detailHtml}
  </div>`;
}

const marketTime=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const usDay=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});

function renderMarketRow(event){
 const when=event.at?marketTime.format(event.at)+' KST'+(event.after?' 이후':''):event.date?event.date+' 미국 현지일':'';
 const category=event.category?`<span class="econ-tier watch">시장 이벤트 · ${esc(event.category)}</span>`:'';
 const status=event.status?`<span class="econ-tier ${event.confirmed?'high':'watch'}">${esc(event.status)}</span>`:'';
 const href=/^https:\/\//i.test(event.url||'')?event.url:null;
 return `<div class="econ-row">
  <div class="econ-title">${category} <b>${esc(event.title)}</b>${when?` · ${esc(when)}`:''} ${status}</div>
  <div class="econ-hint">${esc(event.detail||'')}${href?`${event.detail?' · ':''}<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(event.source)} 원문</a>`:''}</div>
 </div>`;
}

function scheduleEntries(indicators,marketEvents){
 return [
  ...indicators.map(event=>({at:event.at,html:renderEventRow(event)})),
  ...marketEvents.map(event=>({at:event.at??Date.parse(event.date+'T23:59:59+09:00'),html:renderMarketRow(event)})),
 ].sort((a,b)=>a.at-b.at).map(row=>row.html);
}

export function renderEconomicCalendarHTML(d){
 if(!d){
  return `<summary class="econ-summary"><span class="econ-badge neutral">📅 주요 발표 일정</span><span class="econ-pills"><span class="econ-pill">발표 일정 불러오는 중…</span></span><span class="econ-chevron">일정 <span aria-hidden="true">▾</span></span></summary>`;
 }
 const next=d.nextEvent||null;
 const upcoming=Array.isArray(d.upcoming)?d.upcoming:[];
 const recent=Array.isArray(d.recent)?d.recent:[];
 const justReleased=Array.isArray(d.justReleased)?d.justReleased:[];
 const now=Number(d.serverNow)||Number(d.updatedAt)||Date.now();
 const todayUS=usDay.format(now);
 const market=(d.marketEvents||[]).filter(event=>event.at?event.at>now:event.date>=todayUS);
 const pastMarket=(d.marketEvents||[]).filter(event=>event.at?event.at<=now:event.date<todayUS);
 const entries=scheduleEntries(upcoming,market);
 const latestResult=justReleased[0]||null;
 const activeConflict=justReleased.find(e=>e.conflict?.detected)?.conflict||null;

 let badgeCls='neutral',badgeTxt='📅 주요 발표 일정';
 if(activeConflict){badgeCls='conflict';badgeTxt='⚡ 지표 엇갈림 · 반전 주의'}
 else if(next?.isAwaitingResult){badgeCls='imminent';badgeTxt='⏳ 지표 결과 수집 중'}
 else if(latestResult){badgeCls='released';badgeTxt='📢 지표 발표 결과'}
 else if(next?.isImminent){badgeCls='imminent';badgeTxt='⚠️ ★★★ 지표 발표 임박'}
 else if(next?.tier==='CRITICAL'){badgeCls='critical';badgeTxt='🔥 ★★★ 초강력 경제지표'}
 else if(next?.tier==='HIGH'){badgeCls='high';badgeTxt='🔴 ★★★ 강력 경제지표'}
 else if(next){badgeCls='high';badgeTxt='🟡 ★★★ 주요 경제지표'}

 const pills=[];
 if(latestResult){
  const fc=latestResult.forecast?` (예상 ${esc(latestResult.forecast)})`:'';
  const surp=surpriseChip(latestResult);
  const imp=impactChip(latestResult);
  pills.push(`<span class="econ-pill econ-result">${esc(latestResult.flag||'')} <b>${esc(latestResult.titleKo)}</b> · <span class="econ-actual">실제 <b>${esc(latestResult.actual)}</b></span>${fc}${surp?` ${surp}`:''}${imp?` ${imp}`:''}</span>`);
 }
 if(activeConflict){
  pills.push(`<span class="econ-pill econ-conflict-pill">⚡ 동시 지표 방향 엇갈림 — 초반 추격 금지 · 반전 유의</span>`);
 }
 if(next){
  const fc=next.forecast?` · 예상 <b>${esc(next.forecast)}</b>`:'';
  const cdAttrs=` data-econ-cd="1" data-econ-at="${Number(next.at)||0}" data-econ-expects="${next.expectsActual===false?'0':'1'}"`;
  pills.push(`<span class="econ-pill econ-next${next.isImminent?' imminent':''}">${esc(next.flag||'')} <b>${esc(next.titleKo)}</b> · ${esc(next.kstDateLabel)} ${esc(next.kstTimeLabel)} KST · <em class="econ-cd-inline"${cdAttrs}>${esc(next.countdownKo)}</em>${fc}</span>`);
  const crit=d.criticalCount>0?` · 초강력 ${d.criticalCount}`:'';
  pills.push(`<span class="econ-pill">예정 ${entries.length}건${crit}</span>`);
  if(!latestResult&&!activeConflict&&upcoming.length>1){
   const second=upcoming[1];
   pills.push(`<span class="econ-pill econ-sub">다음: ${esc(second.flag||'')} ${esc(second.titleKo)} (${esc(second.kstDateLabel)} ${esc(second.kstTimeLabel)})</span>`);
  }
 }else if(!latestResult&&entries.length){
  pills.push(`<span class="econ-pill">예정 ${entries.length}건</span>`);
 }else if(!latestResult&&d.error){
  pills.push(`<span class="econ-pill">경제지표 일정 일시 조회 지연 (${esc(d.error)})</span>`);
 }else if(!latestResult){
  pills.push(`<span class="econ-pill">예정 발표 일정이 없습니다</span>`);
 }

 const errNote=d.error?`<span class="econ-err">캘린더 조회 참고: ${esc(d.error)}${upcoming.length||recent.length?' (마지막 캐시 일정 표시 중)':''}</span>`:'';
 const conflictBanner=activeConflict?`<div class="econ-conflict-box">⚡ ${esc(activeConflict.summaryKo)}</div>`:'';
 const justReleasedHtml=justReleased.length?`
  <div class="econ-just-wrap">
   <div class="econ-subhead released">📢 방금 발표된 고영향 지표 결과 (${justReleased.length}건)</div>
   <div class="econ-list">${justReleased.map(ev=>renderEventRow(ev,false)).join('')}</div>
  </div>`:'';

 const upcomingHtml=entries.length
  ?`<div class="econ-list">${entries.join('')}</div>`
  :'<div class="econ-empty">예정 발표 일정이 없습니다.</div>';
 const followupHtml=d.congressionalFollowup?
  `<h3 class="econ-subhead">발표일 미정</h3><div class="econ-list">${renderMarketRow(d.congressionalFollowup)}</div>`:'';
 const pastMarketHtml=pastMarket.length?
  `<details class="econ-detail-fold"><summary>지난 정책·공식 일정 (${pastMarket.length}건)</summary><div class="econ-list">${scheduleEntries([],pastMarket).reverse().join('')}</div></details>`:'';
 const delayedSources={nasdaq:'나스닥100',sp500:'S&P 500',hearings:'미 하원',earnings:'실적 일정',ipo:'IPO',avgo:'브로드컴 IR',orcl:'오라클 IR'};
 const marketNote=d.marketEventSourcesDelayed?.length?`<p class="econ-err">시장 이벤트 갱신 지연 · ${esc(d.marketEventSourcesDelayed.map(key=>delayedSources[key]||key).join(', '))}</p>`:'';
 const chipNote=d.chipError?'<p class="econ-err">미 연방관보 후속 공고 갱신 지연</p>':'';

 const olderRecent=recent.filter(ev=>!ev.isJustReleased);
 const recentHtml=olderRecent.length?`
  <div class="econ-recent-wrap">
   <div class="econ-subhead">최근 24시간 발표 완료 (${olderRecent.length}건)</div>
   <div class="econ-list">${olderRecent.map(ev=>renderEventRow(ev,true)).join('')}</div>
  </div>`:'';

 return `
  <summary class="econ-summary">
   <span class="econ-badge ${badgeCls}">${badgeTxt}</span>
   <span class="econ-pills">${pills.join('')}</span>
   <span class="econ-chevron">일정 <span aria-hidden="true">▾</span></span>
  </summary>
  <div class="econ-body">
   <div class="econ-top-row">
    <p class="econ-desc"><b>Investing.com 미국 중요도 ★★★(별 3개 이상 · 높은 변동성 예상)</b> 지표에는, 최근 2년 BTC 5분봉 실측 변동성 등급(<b>S초강력 · A강력 · B주요</b>)을 함께 표시합니다. 중국·타국 지표와 별 1~2개 지표(미시간대 소비심리·주택·산업생산·단독 근원 PPI·주간 ADP 등)는 모두 제외했습니다.</p>
    <div class="econ-actions"><small>${esc(d.source||'')} · ${kstTime(d.updatedAt)} KST</small><button type="button" class="outline-btn small" data-econ-refresh="1">↻ 갱신</button></div>
   </div>
   ${errNote}
   ${conflictBanner}
   ${justReleasedHtml}
   <h3 class="econ-subhead">예정 일정 · 한국시간</h3>
   ${upcomingHtml}
   ${followupHtml}
   ${recentHtml}
   ${pastMarketHtml}
   ${chipNote}
   ${marketNote}
  </div>`;
}

if(typeof document!=='undefined'&&typeof window!=='undefined'){
 const host=document.getElementById('econCalendarBar');
 if(host){
  let busy=false;
  let lastData=null;
  let clockOffsetMs=0;
  let lastFastFetchAt=0;

  const syncNavBadge=(data,now=Date.now()+clockOffsetMs)=>{
   const navBadge=document.getElementById('navEconBadge');
   if(!navBadge||!data)return;
   const just=Array.isArray(data.justReleased)?data.justReleased:[];
   const hasConflict=just.some(e=>e.conflict?.detected);
   const next=data.nextEvent||null;
   if(hasConflict){navBadge.textContent='반전주의';navBadge.className='navright tone-neg';return}
   if(just.length){navBadge.textContent='발표됨';navBadge.className='navright tone-pos';return}
   if(next?.isAwaitingResult){navBadge.textContent='수집중';navBadge.className='navright tone-warn';return}
   if(next&&Number(next.at)-now<=3600000&&Number(next.at)-now>0){
    navBadge.textContent=formatClientCountdown(next.at,now,{hasActual:false,expectsActual:next.expectsActual!==false});
    navBadge.className='navright tone-neg';return;
   }
   const todayUS=usDay.format(now);
   const cnt=(data.upcoming||[]).filter(event=>event.at>now).length+
    (data.marketEvents||[]).filter(event=>event.at?event.at>now:event.date>=todayUS).length;
   navBadge.textContent=cnt>0?`${cnt}건`:'★★★';
   navBadge.className='navright'+(next?.isImminent?' tone-neg':'');
  };

  const applyData=data=>{
   if(!data)return;
   lastData=data;
   if(Number.isFinite(Number(data.serverNow)))clockOffsetMs=Number(data.serverNow)-Date.now();
   host.innerHTML=renderEconomicCalendarHTML(data);
   syncNavBadge(data);
  };

  const load=async(force=false)=>{
   if(busy)return;
   busy=true;
   try{
    const r=await fetch('/api/economic-calendar'+(force?'?force=1':''),{cache:'no-store',signal:AbortSignal.timeout(15000)});
    if(!r.ok)throw Error('일정 조회 실패');
    applyData(await r.json());
   }catch{
    const fallback=lastData||{};
    host.innerHTML=renderEconomicCalendarHTML({...fallback,error:'일정 조회 지연'});
   }
   finally{
    busy=false;
    const b=host.querySelector('[data-econ-refresh]');
    if(b)b.disabled=false;
   }
  };

  const tickCountdowns=()=>{
   if(document.hidden||!lastData)return;
   const now=Date.now()+clockOffsetMs;
   let needsFastRefresh=Boolean(lastData.releaseWatch);
   for(const el of host.querySelectorAll('[data-econ-cd]')){
    const at=Number(el.getAttribute('data-econ-at'));
    if(!Number.isFinite(at)||at<=0)continue;
    const expects=el.getAttribute('data-econ-expects')!=='0';
    el.textContent=formatClientCountdown(at,now,{hasActual:false,expectsActual:expects});
    const diffMs=at-now;
    if(expects&&diffMs<=15000&&diffMs>=-15*60000)needsFastRefresh=true;
   }
   syncNavBadge(lastData,now);
   if(needsFastRefresh&&now-lastFastFetchAt>=15000){
    lastFastFetchAt=now;
    void load(false);
   }
  };

  host.addEventListener('click',e=>{
   const btn=e.target.closest?.('[data-econ-refresh]');
   if(!btn)return;
   e.preventDefault();e.stopPropagation();
   btn.disabled=true;
   void load(true);
  });

  window.addEventListener('signal-lab:econ-calendar',e=>{
   if(e?.detail)applyData(e.detail);
  });

  void load(false);
  setInterval(tickCountdowns,1000);
  setInterval(()=>{if(!document.hidden)void load(false)},60000);
 }
}
