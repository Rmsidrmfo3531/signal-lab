// BTC.D + ETH/BTC · SOL/BTC · SOL/ETH cards on the 도미넌스 page (GET /api/market-ratios, read only).
// Each card: current value and 24h change, 1H / 4H / 1D trend with its reason, supports / resistances, a sparkline,
// and a TradingView link for the live chart. A failed source shows 조회 실패 only.

import {computeLiveLeaderFromRefs,refsFromMarketRatios} from './live_leader.js';

const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fin=v=>v!=null&&Number.isFinite(Number(v));
export const fmtRatio=v=>{if(!fin(v))return '—';const n=Number(v);return n>=1000?n.toLocaleString('en-US',{maximumFractionDigits:1}):n>=1?n.toPrecision(5):n.toPrecision(4)};
const fmtVal=(card,v)=>card.kind==='DOMINANCE'?(fin(v)?`${Number(v).toFixed(2)}%`:'—'):fmtRatio(v);
const fmtChg=v=>fin(v)?`${Number(v)>0?'+':''}${Number(v).toFixed(2)}%`:'—';
const fmtPt=v=>fin(v)?`${Number(v)>0?'+':''}${Number(v).toFixed(2)}%p`:'—';
const cls=v=>!fin(v)?'':Number(v)>0?'positive':Number(v)<0?'negative':'';
const kst=t=>t?new Date(t).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';
const TF=[['1h','1H'],['4h','4H'],['1d','1D']];
const trendCls=t=>t==='up'?'up':t==='down'?'down':t==='range'?'range':'na';

/** Inline SVG sparkline (no axes): last value marked; null when fewer than 2 points. */
export function sparklineSVG(values,{width=240,height=40}={}){
 const pts=(Array.isArray(values)?values:[]).map(Number).filter(Number.isFinite);
 if(pts.length<2)return '';
 const lo=Math.min(...pts),hi=Math.max(...pts),span=hi-lo||1,pad=3;
 const xy=pts.map((v,i)=>[pad+(width-2*pad)*i/(pts.length-1),pad+(height-2*pad)*(1-(v-lo)/span)]);
 const d=xy.map(([x,y],i)=>`${i?'L':'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
 const [lx,ly]=xy.at(-1),dir=pts.at(-1)>=pts[0]?'up':'down';
 return `<svg class="mr-spark ${dir}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="최근 흐름 ${pts.length}개 지점"><path d="${d}" fill="none" stroke-width="1.6" vector-effect="non-scaling-stroke"/><circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="2.4"/></svg>`;
}

// Resistances are listed farthest first (R3 at the top, R1 next to the price), supports nearest first.
function levelRows(card,list,kind){
 if(!list?.length)return `<li class="mr-lv-empty">${kind==='R'?'위쪽':'아래쪽'} 기준 없음</li>`;
 const rows=kind==='R'?list.map((l,i)=>[l,i]).reverse():list.map((l,i)=>[l,i]);
 return rows.map(([l,i])=>{
  const v=l.low===l.high?fmtVal(card,l.price):`${fmtVal(card,l.low)}~${fmtVal(card,l.high)}`;
  return `<li class="mr-lv ${kind==='R'?'res':'sup'}"><span class="mr-lv-tag">${kind}${i+1}</span><b>${esc(v)}</b><small>${fin(l.distPct)?`${Number(l.distPct).toFixed(2)}%`:''} · ${esc(l.sourceKo||'')}</small></li>`;
 }).join('');
}

export function renderRatioCard(card){
 const title=card.inverseLabel?`${esc(card.label)} <small>↔ ${esc(card.inverseLabel)}</small>`:esc(card.label);
 const tv=card.tvUrl?`<a class="mr-tv" href="${esc(card.tvUrl)}" target="_blank" rel="noopener noreferrer" title="TradingView 실시간 차트 열기">TradingView ↗</a>`:'';
 const head=`<header class="mr-head"><h4>${title}</h4>${tv}</header>`;
 if(!card.ok)return `<article class="mr-card mr-fail" data-mr-key="${esc(card.key)}">${head}<p class="mr-failmsg">조회 실패</p><p class="mr-src">${esc(card.sourceKo||'')}</p></article>`;
 const dom=card.kind==='DOMINANCE';
 const chg=dom?`<span class="mr-chg ${cls(card.change24hPoint)}" title="${fin(card.changeWindowHours)?`${card.changeWindowHours}시간 전 대비`:''}">${fmtPt(card.change24hPoint)} <small>${fin(card.changeWindowHours)&&Math.abs(card.changeWindowHours-24)>6?`${card.changeWindowHours}h`:'24h'}</small></span>`
  :`<span class="mr-chg ${cls(card.change24hPct)}">${fmtChg(card.change24hPct)} <small>24h</small></span>`;
 const sub=dom
  ?`<div class="mr-sub">ETH.D <b data-mr-eth>${fin(card.eth?.price)?`${Number(card.eth.price).toFixed(2)}%`:'—'}</b> <span class="${cls(card.eth?.change24hPoint)}">${fmtPt(card.eth?.change24hPoint)}</span>${card.ethTvUrl?` · <a href="${esc(card.ethTvUrl)}" target="_blank" rel="noopener noreferrer">ETH.D ↗</a>`:''}</div>`
  :`<div class="mr-sub">${esc(card.inverseLabel)} <b data-mr-inv>${fmtRatio(card.inverse)}</b></div>`;
 const trends=TF.map(([k,lbl])=>{const t=card.trends?.[k]||{};
  return `<li><span class="mr-tf">${lbl}</span><span class="mr-trend ${trendCls(t.trend)}">${esc(t.labelKo||'—')}</span><small>${esc(t.reasonKo||'')}</small></li>`}).join('');
 const inside=card.inside?.length?`<p class="mr-inside">현재 ${card.inside.map(z=>`${esc(z.sourceKo)} ${fmtVal(card,z.low)}~${fmtVal(card,z.high)}`).join(' · ')} 안</p>`:'';
 const levels=`<div class="mr-levels"><ul class="mr-res" aria-label="저항">${levelRows(card,card.resistances,'R')}</ul>
  <div class="mr-now">현재 <b data-mr-now>${fmtVal(card,card.price)}</b></div>${inside}
  <ul class="mr-sup" aria-label="지지">${levelRows(card,card.supports,'S')}</ul></div>`;
 const hist=dom&&card.history?`<p class="mr-hist">${esc(card.history.noteKo)}</p>`:'';
 const stale=card.stale||card.error?`<p class="mr-warn">${card.stale?'최근 조회 실패 · 마지막 값 표시':'일부 조회 실패'}</p>`:'';
 const at=dom?card.valueAt||card.fetchedAt:card.priceAt;
 return `<article class="mr-card" data-mr-key="${esc(card.key)}">${head}
  <div class="mr-value"><b data-mr-price>${fmtVal(card,card.price)}</b>${chg}</div>${sub}
  ${sparklineSVG(card.spark)}
  <ul class="mr-trends" aria-label="추세">${trends}</ul>
  ${levels}${hist}${stale}
  <p class="mr-src">${esc(card.sourceKo||'')} · ${kst(at)} KST</p></article>`;
}

function liveLeaderRowHTML(live,trendBest){
 if(!live||!Array.isArray(live.ranking)||!live.ranking.length)return '';
 const flipped=trendBest&&live.best&&live.best!==trendBest;
 const badgeTxt=flipped?`${live.labelKo} (단기 전환)`:live.labelKo;
 return `<div class="mr-leader-live" data-mr-live-leader="${esc(live.best)}">
  <div class="mr-leader-top">
   <span class="mr-leader-badge ${flipped?'flip':live.clear?'clear':'close'}">⚡ ${esc(badgeTxt)} <small>(1H·4H 실시간)</small></span>
   <span class="mr-leader-rank">${live.ranking.map((r,i)=>`<span class="mr-rank-pill${i===0?' top':''}">${i+1}위 <b>${esc(r.coin)}</b></span>`).join(' <span class="mr-rank-sep">›</span> ')}</span>
  </div>
  <p class="mr-leader-why">${esc(live.summaryKo||'')}</p>
 </div>`;
}

const DOM_ALERT_OFF_KO={OFF:'DOM_ALERTS=off',NO_CVD_TELEGRAM:'CVD 텔레그램 채널 미설정',NOT_READY:'서버 준비 중'};
const hm=t=>t?new Date(t).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
/** One line about the 도미넌스·비율 Telegram alerts (dom_alerts.mjs status): on / off, next summary, most recent alert. */
export function domAlertLineHTML(st){
 if(!st||typeof st!=='object')return '';
 if(!st.enabled)return `<p class="mr-domalert off" data-mr-domalert="off">📨 도미넌스 텔레그램 알림 꺼짐 <small>(${esc(DOM_ALERT_OFF_KO[st.reason]||st.reason||'')})</small></p>`;
 const next=st.reportEnabled?(st.nextReportAt?`다음 요약 ${esc(hm(st.nextReportAt))} KST`:'다음 요약 —'):'정기 요약 꺼짐';
 const r=Array.isArray(st.recent)?st.recent[0]:null;
 const last=r?`최근 ${esc(hm(r.at))} ${r.kind==='REPORT'?'요약':'알림'}${r.sent===false?(r.skipped==='DAILY_CAP'?' (하루 상한으로 생략)':' (전송 실패)'):''}${r.kind==='EVENT'&&r.summaryKo?`: ${esc(String(r.summaryKo).slice(0,80))}`:''}`:'최근 알림 없음';
 return `<p class="mr-domalert on" data-mr-domalert="on">📨 도미넌스 텔레그램 알림 켜짐 <small>(CVD 채널)</small> · ${next} · ${last}</p>`;
}

const LEAD_ALERT_OFF_KO={OFF:'LEAD_ALERTS=off',NO_CVD_TELEGRAM:'CVD 텔레그램 채널 미설정',NOT_READY:'서버 준비 중'};
/** One line about the 주도권 변경 Telegram alert (lead_alerts.mjs status): on / off, announced 1H·4H #1, most recent alert. */
export function leadAlertLineHTML(st){
 if(!st||typeof st!=='object')return '';
 if(!st.enabled)return `<p class="mr-domalert mr-leadalert off" data-mr-leadalert="off">⚡ 텔레그램 주도권 알림 꺼짐 <small>(${esc(LEAD_ALERT_OFF_KO[st.reason]||st.reason||'')})</small></p>`;
 const tfs=Array.isArray(st.tfs)?st.tfs:[];
 const now=tfs.map(tf=>`${tf.toUpperCase()} ${esc(st.leaders?.[tf]?.coin||'—')}`).join(' · ');
 const r=Array.isArray(st.recent)?st.recent[0]:null;
 const last=r?`최근 ${esc(hm(r.at))} ${esc(String(r.summaryKo||'').slice(0,60))}${r.sent===false?(r.skipped==='DAILY_CAP'?' (하루 상한으로 생략)':' (전송 실패)'):''}`:'최근 알림 없음';
 return `<p class="mr-domalert mr-leadalert on" data-mr-leadalert="on">⚡ 텔레그램 주도권 알림 켜짐 <small>(CVD 채널 · 차이 ${esc(st.minGapPct)}%p·${esc(st.holdMin)}분 유지)</small> · 확정 1위 ${now||'—'} · ${last}</p>`;
}

export function renderMarketRatiosHTML(data){
 const cards=Array.isArray(data?.cards)?data.cards:[];
 if(!cards.length)return `<div class="mr-head-row"><h3>도미넌스 · 비율 차트 지지/저항·추세</h3></div><p class="mr-failmsg">조회 실패</p>`;
 const L=data?.leader;
 const leaderHtml=L&&Array.isArray(L.ranking)&&L.ranking.length?`<div class="mr-leader" data-mr-leader="${esc(L.best)}">
  ${liveLeaderRowHTML(L.live,L.best)}
  <div class="mr-leader-trend">
   <div class="mr-leader-top">
    <span class="mr-leader-badge ${L.clear?'clear':'close'}">📊 추세: ${esc(L.labelKo)} <small>(EMA·24h)</small></span>
    <span class="mr-leader-rank">${L.ranking.map((r,i)=>`<span class="mr-rank-pill${i===0?' top':''}">${i+1}위 <b>${esc(r.coin)}</b></span>`).join(' <span class="mr-rank-sep">›</span> ')}</span>
   </div>
   <p class="mr-leader-why">${esc(L.summaryKo||'')}${L.cautionKo?` <span class="mr-leader-caution">⚠️ ${esc(L.cautionKo)}</span>`:''}</p>
  </div>
 </div>`:'';
 return `<div class="mr-head-row"><h3>도미넌스 · 비율 차트 지지/저항·추세</h3><div class="mr-actions"><small data-mr-updated>${kst(data.updatedAt)} KST</small><button type="button" class="outline-btn small" data-mr-refresh="1">↻ 갱신</button></div></div>
  ${domAlertLineHTML(data?.domAlerts)}${leadAlertLineHTML(data?.leadAlerts)}${leaderHtml}
  <div class="mr-grid">${cards.map(renderRatioCard).join('')}</div>
  <p class="mr-method">${esc(data.sources?.methodKo||'')} · 참고용 정보이며 매매 판단에 쓰지 않습니다. 실시간 차트는 각 카드의 TradingView 링크에서 확인하세요.</p>`;
}

/** Real-time 1H/4H dominance comparison recomputed in the browser from live SSE prices + cached 1H/4H refs
 * (public/live_leader.js: the same scoring as the server card and the 주도권 Telegram alert). */
export {computeLiveLeaderFromRefs};

/** Patch rendered BTC.D / ETH.D / ratio prices and real-time 1H·4H leader in-place on live SSE dominance pushes. */
export function patchLiveRatiosDOM(host,domData,refs=null){
 if(!host||!domData)return;
 const g=domData.global,lr=domData.liveRatios;
 const domCard=host.querySelector?.('[data-mr-key="BTC.D"]');
 if(domCard&&g&&fin(g.btcDomPct)){
  const txt=`${Number(g.btcDomPct).toFixed(2)}%`;
  const pEl=domCard.querySelector('[data-mr-price]');if(pEl)pEl.textContent=txt;
  const nEl=domCard.querySelector('[data-mr-now]');if(nEl)nEl.textContent=txt;
  if(fin(g.ethDomPct)){const eEl=domCard.querySelector('[data-mr-eth]');if(eEl)eEl.textContent=`${Number(g.ethDomPct).toFixed(2)}%`}
 }
 if(lr&&typeof lr==='object'){
  for(const key of ['ETHBTC','SOLBTC','SOLETH']){
   const r=lr[key];if(!r||!fin(r.price))continue;
   const card=host.querySelector?.(`[data-mr-key="${key}"]`);if(!card)continue;
   const txt=fmtRatio(r.price);
   const pEl=card.querySelector('[data-mr-price]');if(pEl)pEl.textContent=txt;
   const nEl=card.querySelector('[data-mr-now]');if(nEl)nEl.textContent=txt;
   if(fin(r.inverse)){const iEl=card.querySelector('[data-mr-inv]');if(iEl)iEl.textContent=fmtRatio(r.inverse)}
  }
 }
 const liveEl=host.querySelector?.('[data-mr-live-leader]');
 if(liveEl&&refs){
  const live=computeLiveLeaderFromRefs(refs,domData);
  const trendBest=host.querySelector?.('[data-mr-leader]')?.getAttribute?.('data-mr-leader')||null;
  if(live){
   liveEl.setAttribute?.('data-mr-live-leader',live.best);
   const flipped=trendBest&&live.best!==trendBest;
   const badgeTxt=flipped?`${live.labelKo} (단기 전환)`:live.labelKo;
   liveEl.innerHTML=`<div class="mr-leader-top">
    <span class="mr-leader-badge ${flipped?'flip':live.clear?'clear':'close'}">⚡ ${esc(badgeTxt)} <small>(1H·4H 실시간)</small></span>
    <span class="mr-leader-rank">${live.ranking.map((r,i)=>`<span class="mr-rank-pill${i===0?' top':''}">${i+1}위 <b>${esc(r.coin)}</b></span>`).join(' <span class="mr-rank-sep">›</span> ')}</span>
   </div>
   <p class="mr-leader-why">${esc(live.summaryKo||'')}</p>`;
  }
 }
 const upEl=host.querySelector?.('[data-mr-updated]');
 if(upEl&&domData.updatedAt){
  upEl.textContent=`${new Date(domData.updatedAt).toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul',hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'})} KST`;
 }
}

if(typeof document!=='undefined'&&typeof window!=='undefined'){
 const host=document.getElementById('marketRatios');
 if(host){
  let busy=false,lastRefs=null;
  const extractRefs=refsFromMarketRatios;
  const load=async(force=false)=>{
   if(busy)return;busy=true;
   try{
    const r=await fetch('/api/market-ratios'+(force?'?force=1':''),{cache:'no-store',signal:AbortSignal.timeout(30000)});
    const data=r.ok?await r.json().catch(()=>null):null;
    lastRefs=extractRefs(data);
    host.innerHTML=renderMarketRatiosHTML(data);
   }catch{host.innerHTML=renderMarketRatiosHTML(null)}
   finally{busy=false}
  };
  host.addEventListener('click',e=>{const b=e.target.closest?.('[data-mr-refresh]');if(!b)return;e.preventDefault();b.disabled=true;void load(true)});
  // Only while the 도미넌스 page is shown (the section is hidden on other pages).
  const visible=()=>!document.hidden&&!host.closest('[hidden]');
  window.addEventListener('signal-lab:dominance',e=>{if(visible()&&e?.detail)patchLiveRatiosDOM(host,e.detail,lastRefs)});
  void load(false);
  setInterval(()=>{if(visible())void load(false)},60000);
  window.addEventListener('hashchange',()=>{if(visible())void load(false)});
 }
}
