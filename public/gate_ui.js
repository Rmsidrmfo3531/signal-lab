// Gate 단타 (real account): the Gate.io scalp on its own page, read from /api/scalp/gate. The Gate.io testnet layout was removed
// with the Gate.io testnet (user 2026-12-11 "테스트넷 gate 도 지워줘 안쓸거니까"): head with its switch, scan status,
// read-only position cards, the scalp details and the reason glossary. Also the Gate 트레일링 switch and the Gate 수동 주문
// switch with its order panel (the BingX real-account terminal, real_trade.js, on /api/real/gate/trade/*).
import {scalpScanStatusHTML,scalpPositionCardHTML,scalpDetailsHTML,pnlCalendarHTML,setCalMonth} from './live_control.js';
import {reasonGlossaryHTML,bindReasonTips} from './scalp_reasons.js';
import {createRealTradeController} from './real_trade.js';

const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const MODE_KO={LIVE:'실계좌',OFF:'꺼짐'};
const REFUSED_KO={GATE_TESTNET_REMOVED:'테스트넷은 삭제됨 · SCALP_GATE_MODE=LIVE로 켭니다',LIVE_CONFIRM_REQUIRED:'SCALP_GATE_CONFIRM 확인 문구 필요',MODE_INVALID:'SCALP_GATE_MODE 값 확인 필요'};

/** The sidebar badge: LIVE / OFF. */
export function gateNavBadge(s){
 if(!s||!s.configured||s.mode!=='LIVE')return 'OFF';
 return 'LIVE';
}

/** The head line: mode chip, on/off and its switch; a short note when the Gate.io scalp is not set up. */
export function gateHeadHTML(s){
 if(!s)return '<p class="empty-small">Gate.io 단타 상태를 불러오지 못했습니다.</p>';
 if(!s.configured||s.mode!=='LIVE'){
  const why=s.refused?` (${esc(REFUSED_KO[s.refused]||s.refused)})`:'';
  return `<span class="copy-chip">Gate 단타</span><div class="copy-switches"><span class="copy-switch"><b class="copy-state off">○ OFF</b></span></div><p class="muted">서버 설정의 SCALP_GATE_MODE=LIVE와 Gate.io API 키로 켭니다${why}</p>`;
 }
 const on=s.armed===true;
 const blocked=on&&s.blocked?` <span class="live-warn-text">지금 진입 안 함: ${esc(s.blockedKo||s.blocked)}</span>`:'';
 return gateSwitchRowHTML({chip:'Gate 단타',on,onAttr:'data-gate-page-arm',offAttr:'data-gate-page-disarm',
  onTitle:'Gate.io 단타를 시작합니다',offTitle:'Gate.io 단타 신규 진입만 멈춥니다 (보유 포지션 관리는 계속)',
  note:`${MODE_KO[s.mode]||esc(s.mode)} · ${gateBalanceHTML(s)}${blocked}`})+'<span class="copy-msg" data-gate-msg></span>';
}

/** Gate.io real-account balance on the head line (user 2026-12-11 "gate 단타 쪽에 잔고도 표시해줘"): the account's equity
 * and available margin from the scalp's own funds read, and the amount the scalp sizes from (the $300 cap). */
const usd=v=>v!=null&&v!==''&&Number.isFinite(Number(v))?`$${Number(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}`:null;
export function gateBalanceHTML(s){
 const f=s?.funds,total=usd(f?.accountEquity??f?.equity);
 if(!total)return '<span class="gate-balance">잔고 확인 중</span>';
 const avail=usd(f.accountAvailable??f.available),basis=usd(f.equity);
 const cap=Number(s?.settings?.balanceCapUSD)>0?Number(s.settings.balanceCapUSD):null;
 const basisText=basis&&(cap||basis!==total)?` · 단타 기준 <b>${basis}</b>${cap?` <small>(상한 $${cap})</small>`:''}`:'';
 return `<span class="gate-balance">잔고 <b>${total}</b>${avail?` · 사용 가능 <b>${avail}</b>`:''}${basisText}</span>`;
}

/** One switch line of the Gate page, the same for 단타, 트레일링 and 수동 주문 (user 2026-12-11 "통일 좀 시켜줘"): the name
 * chip, ON / OFF, one 시작 / 중지 button and a short note on the right. */
function gateSwitchRowHTML({chip,on,onAttr,offAttr,onTitle='',offTitle='',note=''}){
 const state=on?'<b class="copy-state on">● ON</b>':'<b class="copy-state off">○ OFF</b>';
 const btn=on?`<button type="button" class="outline-btn small danger-btn" ${offAttr}${offTitle?` title="${esc(offTitle)}"`:''}>중지</button>`
  :`<button type="button" class="outline-btn small" ${onAttr}${onTitle?` title="${esc(onTitle)}"`:''}>시작</button>`;
 return `<span class="copy-chip">${esc(chip)}</span><div class="copy-switches"><span class="copy-switch">${state}${btn}</span></div>${note?`<p class="muted">${note}</p>`:''}`;
}

const openOf=s=>(s?.positions||[]).filter(p=>Number(p.size)>0);

/** The Gate 트레일링 line on the Gate page: its switch and what it manages (null status: not set up, line hidden). */
export function gateTrailingHTML(t){
 if(!t)return '';
 return gateSwitchRowHTML({chip:'Gate 트레일링',on:t.enabled===true,onAttr:'data-gate-trailing-page="on"',offAttr:'data-gate-trailing-page="off"',
  note:`수동 포지션만 관리: 순 ROE +${esc(t.partialLockRoePct)}%에서 ${esc(t.partialClosePct)}% 익절, 고점 대비 ${esc(t.trailPullbackRatio)}% 되돌림에서 청산. Gate 단타 포지션과 내 TP/SL이 걸린 포지션은 제외.`});
}

/** The Gate 수동 주문 line: its switch and the panel's limits (null status: not set up, line hidden). */
export function gateManualHTML(m){
 if(!m)return '';
 const cap=Number(m.maxMarginUSD)>0?`1회 증거금 최대 $${Number(m.maxMarginUSD)}`:'1회 증거금 한도 없음';
 return gateSwitchRowHTML({chip:'Gate 수동 주문',on:m.enabled===true,onAttr:'data-gate-manual-page="on"',offAttr:'data-gate-manual-page="off"',
  note:`시작하면 아래에 Gate 실계좌 주문 패널이 열립니다. 교차 마진(단방향·양방향 모두), ${esc(cap)}, Gate 단타가 들고 있는 종목은 주문하지 않습니다. TP/SL은 시장가 주문에만 걸립니다.`});
}

/** Read-only position cards (the real account: closing is done on Gate.io or by the scalp's own exits). */
/** Gate 하루 손익 달력: the BingX real-account calendar, fed by the Gate.io account book (scalp and manual together). */
export function gateDailyHTML(d,{now=Date.now()}={}){
 if(!d?.daily)return '';
 return pnlCalendarHTML(d.daily,{now,subtitle:'Gate.io 기준 · 단타+수동 · 수수료·펀딩 포함 · 날짜를 누르면 코인별 내역'});
}
/** Gate 수동 매매 기록: positions opened by hand on the Gate.io real account (gate_manual_ledger.mjs), with a 수동 tag,
 * their stats and the latest closes; results from Gate.io's account book, an estimate where it cannot be told apart. */
const SOURCE_KO={EXCHANGE:'거래소 확정',ESTIMATE:'추정',PENDING:'정산 대기',MIXED_WITH_SCALP:'단타와 섞여 추정',MIXED_WITH_MANUAL:'다른 수동과 섞여 추정'};
export function gateManualTradesHTML(m,{shown=20}={}){
 if(!m||m.ok===false)return '';
 const fin=v=>v!=null&&v!==''&&Number.isFinite(Number(v));
 const money=v=>!fin(v)?'—':`${Number(v)>=0?'+':'−'}$${Math.abs(Number(v)).toFixed(2)}`,cls=v=>Number(v)>0?'paper-profit':Number(v)<0?'paper-loss':'';
 const when=t=>t?new Date(t).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}):'';
 const held=(a,b)=>{const x=(b-a)/60000;return !(x>=0)?'':x<90?Math.max(1,Math.round(x))+'분':(+(x/60).toFixed(1))+'시간'};
 const side=d=>d==='LONG'?'<span class="paper-long">롱</span>':d==='SHORT'?'<span class="paper-short">숏</span>':esc(d);
 const sym=v=>esc(String(v??'').replace(/USDT$/,''));
 const tag='<span class="vp-badge manual">수동</span>';
 const open=Array.isArray(m.open)?m.open:[],closed=Array.isArray(m.closed)?m.closed:[];
 const stats=`<p class="copy-stamp">종료 <b>${esc(m.settled??0)}건</b>${m.pending?` (정산 대기 ${esc(m.pending)}건)`:''} · 승률 <b>${fin(m.winRatePct)?esc(m.winRatePct)+'%':'—'}</b> · PF <b>${fin(m.profitFactor)?esc(m.profitFactor):'—'}</b> · 누적 손익 <b class="${cls(m.netUSD)}">${money(m.netUSD)}</b>${m.estimated?` <small class="muted">(추정 ${esc(m.estimated)}건 포함)</small>`:''} · 기록 중 <b>${open.length}개</b></p>`;
 const openList=open.length?`<ul class="copy-list">${open.map(p=>`<li class="vp-manual"><span class="muted">${when(p.openedAt)}${p.adoptedAtStart?' (시작 시 보유)':''}</span><b>${sym(p.symbol)}</b>${tag}${side(p.direction)}<span>${fin(p.leverage)?esc(p.leverage)+'x':''}</span><span class="muted">${held(p.openedAt,Date.now())}</span><b class="${cls(p.unrealized)} end">미실현 ${money(p.unrealized)}</b></li>`).join('')}</ul>`:'';
 const rows=closed.slice(0,shown).map(x=>{
  const net=fin(x.netUSD)?x.netUSD:x.estimateUSD,src=SOURCE_KO[x.netSource]||esc(x.netSource||'');
  return `<li class="vp-manual"><span class="muted">${when(x.closedAt)}</span><b>${sym(x.symbol)}</b>${tag}${side(x.direction)}<span class="muted">${held(x.openedAt,x.closedAt)}</span>${x.adds||x.reduces?`<small>추매 ${esc(x.adds||0)} · 분할 ${esc(x.reduces||0)}</small>`:''}<small class="muted">${src}</small><b class="${cls(net)} end">${money(net)}</b></li>`;
 }).join('');
 const list=closed.length?`<h5 class="copy-sub">최근 종료 <small>전체 ${esc(m.closedTotal??closed.length)}건</small></h5><ul class="copy-list">${rows}</ul>`:'<p class="empty-small">아직 종료된 수동 매매가 없습니다. Gate.io에서 직접 잡은 포지션이 닫히면 여기에 쌓입니다.</p>';
 const warn=m.fileUnreadable?'<p class="live-warn-text">기록 파일을 읽지 못해 새 기록을 저장하지 않고 있습니다.</p>':'';
 return `<h4>수동 매매 기록 <small>Gate.io에서 직접 잡은 포지션 · 수수료·펀딩 포함</small></h4>${warn}${stats}${openList}${list}`;
}
/** One tapped calendar day by coin (user 2026-12-11 "만들기"): realized PnL, fees and funding from the account book. */
export function gateDayDetailHTML(d){
 if(!d)return '';
 const fin=v=>v!=null&&v!==''&&Number.isFinite(Number(v));
 const money=v=>!fin(v)?'—':`${Number(v)>=0?'+':'−'}$${Math.abs(Number(v)).toFixed(2)}`,cls=v=>Number(v)>0?'paper-profit':Number(v)<0?'paper-loss':'';
 const hm=t=>t?new Date(t).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit',hour12:false,timeZone:'Asia/Seoul'}):'';
 const close='<button type="button" class="outline-btn small" data-gate-day-close>닫기</button>';
 if(d.loading)return `<h5 class="copy-sub">${esc(d.date)} 내역 <small>불러오는 중…</small></h5>`;
 if(d.error)return `<h5 class="copy-sub">${esc(d.date)} 내역</h5><p class="live-warn-text">Gate.io 내역을 읽지 못했습니다 (${esc(d.error)})</p>${close}`;
 const list=Array.isArray(d.symbols)?d.symbols:[];
 if(!list.length)return `<h5 class="copy-sub">${esc(d.date)} 내역</h5><p class="empty-small">이 날 Gate.io 선물 계좌에 손익·수수료·펀딩 기록이 없습니다.</p>${close}`;
 const sym=v=>esc(String(v??'').replace(/USDT$/,''));
 const rows=list.map(x=>`<li><b>${sym(x.symbol)}</b><span>실현 <b class="${cls(x.realizedUSD)}">${money(x.realizedUSD)}</b>${x.closes?` <small>(${esc(x.closes)}건)</small>`:''}</span><span>수수료 ${money(x.feeUSD)}</span><span>펀딩 ${money(x.fundingUSD)}</span><span class="muted">${hm(x.firstAt)}${x.lastAt&&x.lastAt!==x.firstAt?`~${hm(x.lastAt)}`:''}</span><b class="${cls(x.netUSD)} end">${money(x.netUSD)}</b></li>`).join('');
 return `<h5 class="copy-sub">${esc(d.date)} 내역 <small>Gate.io 선물 계좌 기록 · 코인별 · 합계 <b class="${cls(d.netUSD)}">${money(d.netUSD)}</b></small></h5><ul class="copy-list">${rows}</ul>${close}`;
}
const ymShift=(ym,n)=>{const [y,m]=ym.split('-').map(Number),d=new Date(Date.UTC(y,m-1+n,1));return d.toISOString().slice(0,7)};
const kstMonth=t=>new Date(t+9*3600000).toISOString().slice(0,7);
export function gatePositionsHTML(s){
 const open=openOf(s);
 if(open.length)return open.map(p=>scalpPositionCardHTML(p,{allowClose:false,budget:null,venueLabel:'Gate.io'})).join('');
 return '<p class="empty-small">보유 중인 Gate.io 단타 포지션이 없습니다.</p>';
}

if(typeof document!=='undefined'&&document.getElementById('livegate')){
 const $=id=>document.getElementById(id);
 let busy=false,last=null,actionBusy=false,tradeCtrl=null,lastDaily=null;
 const visible=()=>location.hash==='#livegate'&&!document.hidden;
 const fail=e=>{const el=$('gateError');if(el){el.hidden=false;el.textContent='Gate.io 요청 실패: '+e.message}};
 async function load(){
  if(busy)return;busy=true;
  try{
   const r=await fetch('/api/scalp/gate',{cache:'no-store',signal:AbortSignal.timeout(12000)});
   if(!r.ok)throw Error('HTTP_'+r.status);
   last=await r.json();if($('gateError'))$('gateError').hidden=true;render(last);
   const tr=await fetch('/api/real/gate/trailing',{cache:'no-store',signal:AbortSignal.timeout(12000)}).then(x=>x.ok?x.json():null).catch(()=>null);
   const trHtml=gateTrailingHTML(tr?.trailing??null),trEl=$('gateTrailing');
   if(trEl&&!trEl.contains(document.activeElement)){trEl.hidden=!trHtml;trEl.innerHTML=trHtml}
   const mg=await fetch('/api/real/gate/trade/status',{cache:'no-store',signal:AbortSignal.timeout(12000)}).then(x=>x.ok?x.json():null).catch(()=>null);
   const mgHtml=gateManualHTML(mg),mgEl=$('gateManual');
   if(mgEl&&!mgEl.contains(document.activeElement)){mgEl.hidden=!mgHtml;mgEl.innerHTML=mgHtml}
   if(mg&&!tradeCtrl&&$('gateTradePanel'))tradeCtrl=createRealTradeController($('gateTradePanel'),{venue:'GATEIO',onOrderDone:()=>void load()});
   // A coin sent from 외부 신호 or FireCharts fills this form only (no order is placed); BingX's form was removed 2026-12-16.
   if(tradeCtrl&&window.__signalLabPendingRealOrder){const pending=window.__signalLabPendingRealOrder;window.__signalLabPendingRealOrder=null;setTimeout(()=>tradeCtrl.prefill(pending),40)}
   const dp=await fetch('/api/real/gate/daily-pnl',{cache:'no-store',signal:AbortSignal.timeout(12000)}).then(x=>x.ok?x.json():null).catch(()=>null);
   lastDaily=dp;renderDaily();
   const mt=await fetch('/api/real/gate/manual-trades',{cache:'no-store',signal:AbortSignal.timeout(12000)}).then(x=>x.ok?x.json():null).catch(()=>null);
   const mtHtml=gateManualTradesHTML(mt),mtEl=$('gateManualTrades');
   if(mtEl){mtEl.hidden=!mtHtml;if(mtEl.dataset.html!==mtHtml){mtEl.innerHTML=mtHtml;mtEl.dataset.html=mtHtml}}
   tradeCtrl?.syncContext({visible:mg?.enabled===true,availableUSD:mg?.availableUSD??null,equityUSD:mg?.equityUSD??null,heldPositions:mg?.positions??[]});
  }catch{if($('gateHead')&&!last)$('gateHead').innerHTML=gateHeadHTML(null)}
  finally{busy=false}
 }
 let dayReq=0;
 async function showDay(date){
  const el=$('gateDayDetail');if(!el||!/^\d{4}-\d{2}-\d{2}$/.test(date||''))return;
  const id=++dayReq;el.hidden=false;el.innerHTML=gateDayDetailHTML({date,loading:true});
  let d;
  try{
   const r=await fetch('/api/real/gate/daily-pnl/day?date='+encodeURIComponent(date),{cache:'no-store',signal:AbortSignal.timeout(20000)});
   const j=await r.json().catch(()=>({}));
   d=r.ok&&j.ok!==false?j:{date,error:j.error||'HTTP_'+r.status};
  }catch(e){d={date,error:e?.name==='TimeoutError'?'TIMEOUT':'NETWORK'}}
  if(id===dayReq){el.innerHTML=gateDayDetailHTML(d);el.scrollIntoView?.({block:'nearest',behavior:'smooth'})}
 }
 function renderDaily(){const html=gateDailyHTML(lastDaily),el=$('gateDaily');if(el){el.hidden=!html;el.innerHTML=html}}
 const show=(id,html)=>{const el=$(id);if(!el)return null;el.hidden=!html;return el};
 function render(s){
  if($('navGateMode'))$('navGateMode').textContent=gateNavBadge(s);
  const head=$('gateHead');
  if(head&&!head.contains(document.activeElement))head.innerHTML=gateHeadHTML(s);
  const scan=s?.configured?scalpScanStatusHTML(s):'',scanEl=show('gateScanStatus',scan);if(scanEl&&scan)scanEl.innerHTML=scan;
  const n=openOf(s).length;
  if($('gatePositionCount'))$('gatePositionCount').textContent=s?.configured?`단타 ${n}개`:'—';
  if($('gatePositions'))$('gatePositions').innerHTML=s?.configured?gatePositionsHTML(s):'<p class="empty-small">Gate.io 단타가 꺼져 있습니다.</p>';
  const details=s?.configured?scalpDetailsHTML(s):'';
  if($('gateDetailsSection'))$('gateDetailsSection').hidden=!details;
  if(details&&$('gateDetails')&&!$('gateDetails').contains(document.activeElement))$('gateDetails').innerHTML=details;
  const g=s?.configured&&s.settings?reasonGlossaryHTML(s.settings):'';
  if($('gateReasonSection'))$('gateReasonSection').hidden=!g;
  if(g&&$('gateReasons')&&$('gateReasons').dataset.html!==g){$('gateReasons').innerHTML=g;$('gateReasons').dataset.html=g}
  try{bindReasonTips($('livegate'))}catch{}
 }
 const post=async(path,body)=>{
  const r=await fetch(path,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})}),d=await r.json().catch(()=>({}));
  if(!r.ok||d.ok===false)throw Error(d.message||d.error||d.reason||'HTTP_'+r.status);
  return d;
 };
 async function action(btn,path,body){
  if(actionBusy)return;actionBusy=true;if(btn)btn.disabled=true;
  try{await post(path,body)}catch(e){fail(e)}
  finally{actionBusy=false;await load()}
 }
 const confirmArm=()=>window.confirm('Gate.io 되돌림 단타(실계좌)를 켤까요?\n· Gate.io USDT 선물 실계좌로 주문이 나갑니다 (단방향·양방향 모드 모두)\n· 스프레드·펀딩비 가드와 거래소 비상스탑이 적용됩니다');
 $('livegate').addEventListener('click',e=>{
  const arm=e.target.closest('[data-gate-page-arm]');
  if(arm){if(confirmArm())void action(arm,'/api/scalp/gate/arm',{confirm:'SCALP_GATE_ARM'});return}
  const tr=e.target.closest('[data-gate-trailing-page]');
  if(tr){
   const on=tr.dataset.gateTrailingPage==='on';
   if(on&&!window.confirm('Gate 트레일링(실계좌)을 켤까요?\n· Gate.io 수동 포지션만 관리합니다 (Gate 단타 포지션·내 TP/SL이 걸린 포지션 제외)\n· 부분 익절·트레일링 청산·거래소 잠금 스탑만 넣고, 새 진입은 하지 않습니다'))return;
   void action(tr,'/api/real/gate/trailing',{enabled:on});return;
  }
  const mgBtn=e.target.closest('[data-gate-manual-page]');
  if(mgBtn){
   const on=mgBtn.dataset.gateManualPage==='on';
   if(on&&!window.confirm('Gate 수동 주문(실계좌)을 켤까요?\n· 패널에서 주문할 때마다 실제 자금으로 Gate.io에 주문이 나갑니다 (주문마다 한 번 더 확인)\n· 교차 마진(단방향·양방향 모두), Gate 단타가 들고 있는 종목은 주문하지 않습니다'))return;
   void action(mgBtn,'/api/real/gate/trade/switch',{enabled:on});return;
  }
  const dayCell=e.target.closest('#gateDaily [data-cal-date]');
  if(dayCell){void showDay(dayCell.dataset.calDate);return}
  if(e.target.closest('[data-gate-day-close]')){const el=$('gateDayDetail');if(el){el.hidden=true;el.innerHTML=''}return}
  const cm=e.target.closest('#gateDaily [data-cal-month]');
  if(cm){
   const cur=cm.closest('.pnl-cal')?.querySelector('[data-cal-ym]')?.dataset.calYm;
   if(cur){const next=ymShift(cur,Number(cm.dataset.calMonth));setCalMonth(next>=kstMonth(Date.now())?null:next)}
   renderDaily();return;
  }
  const disarm=e.target.closest('[data-gate-page-disarm]');
  if(disarm)void action(disarm,'/api/scalp/gate/disarm',{});
 });
 // The sidebar badge stays current everywhere; the page itself refreshes every 5 s while it is shown.
 void load();
 setInterval(()=>{if(visible())void load()},5000);
 setInterval(()=>{if(!visible()&&!document.hidden)void load()},60000);
 window.addEventListener('hashchange',()=>{if(visible())void load()});
 window.addEventListener('signal-lab:prefill-real-trade',e=>{
  const detail=e?.detail||window.__signalLabPendingRealOrder;if(!detail)return;
  if(tradeCtrl){window.__signalLabPendingRealOrder=null;setTimeout(()=>tradeCtrl.prefill(detail),40)}
  else{window.__signalLabPendingRealOrder=detail;void load()}
 });
}
