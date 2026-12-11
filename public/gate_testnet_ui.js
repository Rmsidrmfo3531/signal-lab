// 테스트넷 - Gate (user 2026-12-11): the Gate.io scalp on its own page next to 테스트넷 - BingX, read from /api/scalp/gate.
// "ui도 아예 같게 해줘" (user 2026-12-11): on the testnet it is laid out like the 테스트넷 - BingX page and drawn with the same
// parts (손익 요약, 활성화 / 비활성화, 한도, 스캔 상태, 보유 카드와 전량 청산, 종료된 거래, 급변 알림, 단타 상세, 실계좌 준비 점검,
// 사유 설명),
// each wired to the Gate.io testnet scalp's own routes. LIVE keeps the short head with its own switch and read-only cards.
import {scalpScanStatusHTML,scalpPositionCardHTML,scalpDetailsHTML,testnetSummaryHTML,testnetBudgetHTML,testnetClosedHTML,
 closedCountText,pumpAlertsHTML,liveReadinessHTML,tnScaleOf,TESTNET_PAGE_SIZE} from './live_control.js';
import {reasonGlossaryHTML,bindReasonTips} from './scalp_reasons.js';

const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fin=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
const MODE_KO={TESTNET:'테스트넷',LIVE:'실계좌',OFF:'꺼짐'};
const TRADFI_KO={stocks:'주식',stock:'주식',indices:'지수',index:'지수',metals:'금속',forex:'외환',commodities:'원자재',commodity:'원자재'};
export const GATE_DELETE_ATTR='data-gate-scalp-delete';

/** The sidebar badge: TESTNET / LIVE / OFF. */
export function gateNavBadge(s){
 if(!s||!s.configured||s.mode==='OFF'||!s.mode)return 'OFF';
 return String(s.mode);
}

/** True when the page draws the 테스트넷 - BingX layout (the server sent the testnet parts). */
export function gateTestnetLayout(s){return Boolean(s?.configured&&s.mode==='TESTNET'&&s.testnet)}

/** The head line for LIVE / OFF: mode chip, on/off and its switch; a short note when the Gate.io scalp is not set up. */
export function gateHeadHTML(s){
 if(!s)return '<p class="empty-small">Gate.io 단타 상태를 불러오지 못했습니다.</p>';
 if(!s.configured||s.mode==='OFF'){
  const why=s.refused?` (${esc(s.refused)})`:'';
  return `<span class="copy-chip">Gate.io 꺼짐</span><span class="tn-who">서버 설정의 SCALP_GATE_MODE와 Gate.io API 키로 켭니다${why}</span>`;
 }
 const mode=MODE_KO[s.mode]||esc(s.mode),on=s.armed===true;
 const state=on?'<b class="copy-state on">● ON</b>':'<b class="copy-state off">○ OFF</b>';
 const btn=on?'<button type="button" class="outline-btn small danger-btn" data-gate-page-disarm title="Gate.io 단타 신규 진입만 멈춥니다 (보유 포지션 관리는 계속)">중지</button>'
  :'<button type="button" class="outline-btn small" data-gate-page-arm title="Gate.io 단타를 시작합니다">시작</button>';
 const blocked=on&&s.blocked?` <span class="live-warn-text">지금 진입 안 함: ${esc(s.blockedKo||s.blocked)}</span>`:'';
 return `<span class="copy-chip">Gate.io ${mode}</span><div class="copy-switches"><span class="copy-switch"><span class="copy-sw-lbl">단타</span>${state}${btn}</span></div>${blocked}<span class="copy-msg" data-gate-msg></span>`;
}

/** Gate.io TradFi contracts (stocks, indices, metals...) the testnet scalp watches, when the server reports them. */
export function gateTradfiHTML(s){
 const t=s?.tradfi;if(!t)return '';
 const n=Array.isArray(t.eligible)?t.eligible.length:0,held=Array.isArray(t.held)?t.held.length:0;
 const types=t.types&&typeof t.types==='object'?Object.entries(t.types).map(([k,v])=>`${esc(TRADFI_KO[String(k).toLowerCase()]||k)} ${esc(v)}`).join(' · '):'';
 return `<b class="copy-state ${n?'on':'off'}">${n?'●':'○'} 주식·지수 등 ${esc(n)}종목 감시</b><span class="tn-who">${types?`${types} · `:''}거래 안 됨·거래량 없음 ${esc(held)}종목 제외</span>`;
}

const openOf=s=>(s?.positions||[]).filter(p=>Number(p.size)>0);

/** Position cards. On the testnet each card has 전량 청산 (the Gate.io route), as on 테스트넷 - BingX; LIVE stays read-only. */
export function gatePositionsHTML(s){
 const open=openOf(s),tn=gateTestnetLayout(s);
 if(open.length)return open.map(p=>scalpPositionCardHTML(p,{allowClose:tn,budget:tn?s.testnet.budget??null:null})).join('');
 if(!tn)return '<p class="empty-small">보유 중인 Gate.io 단타 포지션이 없습니다.</p>';
 return `<p class="empty-small">${s.armed?'보유 중인 포지션이 없습니다. 단타 진입을 기다리는 중입니다.':'보유 중인 포지션이 없습니다. “활성화”를 눌러야 주문이 나갑니다.'}</p>`;
}

/** The 테스트넷 - BingX overview shape the shared helpers read: {scalp, testnet}. */
export function gateOverview(s){return {mode:s?.mode,scalp:s,testnet:s?.testnet??null}}

/** 손익 요약 metrics: unrealized from the open cards, scaled like 테스트넷 - BingX. */
export function gateSummaryHTML(s){
 const tn=s?.testnet;if(!tn)return '';
 const open=openOf(s).map(p=>{
  const u=p.details?p.details.unrealized:fin(p.unrealized)?{usd:p.unrealized,source:'ESTIMATE'}:null;
  if(!u||!fin(u.usd))return u;
  const sc=tnScaleOf(p,tn.budget);
  return sc<1?{...u,usd:Number(u.usd)*sc}:u;
 });
 return testnetSummaryHTML(tn.stats,{scalpOnly:true,open,budget:tn.budget});
}

/** 종료된 거래 with its own pager and the Gate.io delete route. */
export function gateClosedHTML(s,page=0){
 return testnetClosedHTML(gateOverview(s),{page,deleteAttr:GATE_DELETE_ATTR}).replace(/data-tn-page=/g,'data-gate-tn-page=');
}

if(typeof document!=='undefined'&&document.getElementById('livegate')){
 const $=id=>document.getElementById(id);
 let busy=false,last=null,actionBusy=false,closedPage=0;
 const closeBusy=new Set(),deleteBusy=new Set();
 const visible=()=>location.hash==='#livegate'&&!document.hidden;
 const fail=e=>{const el=$('gateError');if(el){el.hidden=false;el.textContent='Gate.io 요청 실패: '+e.message}};
 async function load(){
  if(busy)return;busy=true;
  try{
   const r=await fetch('/api/scalp/gate',{cache:'no-store',signal:AbortSignal.timeout(12000)});
   if(!r.ok)throw Error('HTTP_'+r.status);
   last=await r.json();if($('gateError'))$('gateError').hidden=true;render(last);
  }catch{if($('gateHead')&&!last)$('gateHead').innerHTML=gateHeadHTML(null)}
  finally{busy=false}
 }
 const show=(id,html)=>{const el=$(id);if(!el)return null;el.hidden=!html;return el};
 function render(s){
  const tn=gateTestnetLayout(s),t=s?.testnet;
  if($('navGateMode'))$('navGateMode').textContent=gateNavBadge(s);
  // LIVE / OFF: the short head with its own switch. TESTNET: the 테스트넷 - BingX layout below.
  const head=$('gateHead');
  if(head){head.hidden=tn;if(!tn&&!head.contains(document.activeElement))head.innerHTML=gateHeadHTML(s)}
  if($('gateSummarySection'))$('gateSummarySection').hidden=!tn;
  if(tn&&$('gateSummary'))$('gateSummary').innerHTML=gateSummaryHTML(s);
  if($('gateActions'))$('gateActions').hidden=!tn;
  const on=s?.armed===true;
  if($('gateArm')){$('gateArm').disabled=actionBusy||on;$('gateArm').textContent=on?'● 활성화됨':'활성화';$('gateArm').classList.toggle('is-current',on)}
  if($('gateDisarm')){$('gateDisarm').disabled=actionBusy||!on;$('gateDisarm').textContent=on?'비활성화':'○ 비활성';$('gateDisarm').classList.toggle('is-current',!on)}
  const budget=tn?testnetBudgetHTML(t):'',bEl=show('gateBudget',budget);if(bEl&&budget)bEl.innerHTML=budget;
  const edit=$('gateBudgetEdit'),form=$('gateBudgetForm');
  if(edit&&form){
   edit.hidden=!tn||!t?.budget;
   if(t?.budget&&!edit.open){
    for(const key of ['dailyLossPct','marginCapPct'])form.elements.namedItem(key).value=t.budget[key]??'';
    const cap=form.elements.namedItem('capitalCapUSD');if(cap)cap.value=t.budget.capitalCapUSD??0;
   }
  }
  const scan=s?.configured?scalpScanStatusHTML(s):'',scanEl=show('gateScanStatus',scan);if(scanEl&&scan)scanEl.innerHTML=scan;
  const tf=gateTradfiHTML(s),tfEl=show('gateTradfi',tf);if(tfEl&&tf)tfEl.innerHTML=tf;
  const n=openOf(s).length;
  if($('gatePositionCount'))$('gatePositionCount').textContent=s?.configured?`단타 ${n}개`:'—';
  if($('gatePositions')&&!closeBusy.size)$('gatePositions').innerHTML=s?.configured?gatePositionsHTML(s):'<p class="empty-small">Gate.io 단타가 꺼져 있습니다.</p>';
  if($('gateClosedSection'))$('gateClosedSection').hidden=!tn;
  if(tn){
   if($('gateClosedCount'))$('gateClosedCount').textContent=closedCountText(gateOverview(s),{tn:true});
   if($('gateClosed')&&!deleteBusy.size)$('gateClosed').innerHTML=gateClosedHTML(s,closedPage);
  }
  const pump=tn&&s.pumpAlerts?pumpAlertsHTML(s.pumpAlerts):'',pEl=$('gatePumpSection');
  if(pEl){pEl.hidden=!pump;if(pump&&$('gatePump'))$('gatePump').innerHTML=pump}
  const details=s?.configured?scalpDetailsHTML(s):'';
  if($('gateDetailsSection'))$('gateDetailsSection').hidden=!details;
  if(details&&$('gateDetails')&&!$('gateDetails').contains(document.activeElement))$('gateDetails').innerHTML=details;
  const ready=tn?liveReadinessHTML(s.liveReadiness):'',rEl=$('gateReadySection');
  if(rEl){rEl.hidden=!ready;if(ready&&$('gateReady'))$('gateReady').innerHTML=ready}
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
 const confirmArm=()=>{
  const mode=MODE_KO[last?.mode]||last?.mode||'';
  return window.confirm(`Gate.io 되돌림 단타(${mode})를 켤까요?\n· Gate.io USDT 선물 계좌(단방향 모드)로 주문이 나갑니다\n· 스프레드·펀딩비 가드와 거래소 비상스탑이 적용됩니다`);
 };
 $('gateArm')?.addEventListener('click',e=>{if(confirmArm())void action(e.currentTarget,'/api/scalp/gate/arm',{confirm:'SCALP_GATE_ARM'})});
 $('gateDisarm')?.addEventListener('click',e=>{void action(e.currentTarget,'/api/scalp/gate/disarm',{})});
 $('gateResetPnl')?.addEventListener('click',async e=>{
  const btn=e.currentTarget;if(btn.disabled)return;
  if(!window.confirm('Gate.io 테스트넷 누적 실현 손익(종료 거래 기록)과 오늘 하루 손실 정지를 초기화할까요?\n\n보유 중인 포지션은 그대로 유지되고, BingX 테스트넷 기록은 바뀌지 않습니다.'))return;
  const label=btn.textContent;btn.disabled=true;btn.textContent='초기화 중…';
  try{await post('/api/scalp/gate/testnet-reset-pnl',{confirm:'RESET_TESTNET_PNL'});closedPage=0}catch(err){fail(err)}
  finally{btn.disabled=false;btn.textContent=label;await load()}
 });
 $('gateBudget')?.addEventListener('click',async e=>{
  const btn=e.target.closest?.('[data-testnet-clear-stop]');if(!btn||btn.disabled)return;
  if(!window.confirm('오늘 Gate.io 테스트넷 하루 손실 정지를 해제하고 5분봉 단타 스캔을 바로 재개할까요?'))return;
  btn.disabled=true;btn.textContent='해제 중…';
  try{await post('/api/scalp/gate/testnet-clear-stop',{})}catch(err){fail(err)}
  finally{await load()}
 });
 $('gateBudgetForm')?.addEventListener('submit',async e=>{
  e.preventDefault();
  const form=e.currentTarget,msg=$('gateBudgetMessage'),val=n=>form.elements.namedItem(n)?.value;
  const payload={dailyLossPct:Number(val('dailyLossPct')),marginCapPct:Number(val('marginCapPct')),capitalCapUSD:Number(val('capitalCapUSD')||0)};
  if(msg)msg.textContent='저장 중…';
  // The limits are shared with 테스트넷 - BingX (the server copies them to the Gate.io budget).
  try{await post('/api/live/testnet-budget',payload);if(msg)msg.textContent='✓ 저장됨 (BingX 테스트넷과 같은 값)';$('gateBudgetEdit').open=false}
  catch(err){if(msg)msg.textContent='저장 실패: '+err.message}
  finally{await load()}
 });
 $('gatePositions')?.addEventListener('click',async e=>{
  const button=e.target.closest?.('[data-testnet-close]');if(!button)return;
  const {testnetClose:key,symbol,direction}=button.dataset;if(!key||closeBusy.has(key))return;
  const position=`${symbol} ${direction==='SHORT'?'숏':'롱'}`;
  if(!window.confirm(`Gate.io 테스트넷 ${position} 포지션을 시장가로 전량 청산할까요?`))return;
  const message=$('gateCloseResult');
  const tell=(text,error=false)=>{if(message){message.hidden=false;message.classList.toggle('live-warn-text',error);message.textContent=text}};
  closeBusy.add(key);button.disabled=true;button.textContent='청산 확인 중…';tell(position+' 청산 확인 중…');
  try{
   const result=await post('/api/scalp/gate/testnet-close',{key,confirm:'CLOSE_TESTNET'});
   tell(position+(result.alreadyFlat?' 이미 청산됨':' 전량 청산 완료')+(result.cleanupPending?' · 남은 주문 취소 확인 필요':''),result.cleanupPending);
  }catch(error){
   const reason={SYMBOL_BUSY:'주문 처리 중입니다. 잠시 후 다시 시도하세요',POSITION_NOT_FOUND:'이미 종료된 포지션입니다',
    ADD_CANCEL_UNCONFIRMED:'대기 추매 주문의 취소를 확인하지 못했습니다',CLOSE_UNCONFIRMED:'거래소 잔량이 0인지 확인하지 못했습니다',
    POSITION_MODE_CHANGED:'거래소 포지션 모드가 변경됐습니다',POSITION_SIDE_MISMATCH:'거래소 포지션 방향이 달라졌습니다'}[error.message];
   tell(`${position} · ${reason||'청산 결과 확인 필요 ('+error.message+')'}`,true);
  }finally{closeBusy.delete(key);await load()}
 });
 $('gateClosed')?.addEventListener('click',async e=>{
  const pg=e.target.closest?.('[data-gate-tn-page]');
  if(pg){
   const total=Math.max(1,Math.ceil((last?.closed||[]).length/TESTNET_PAGE_SIZE));
   closedPage=Math.min(total-1,Math.max(0,closedPage+Number(pg.dataset.gateTnPage)));
   if(last)$('gateClosed').innerHTML=gateClosedHTML(last,closedPage);
   return;
  }
  const del=e.target.closest?.(`[${GATE_DELETE_ATTR}]`);if(!del)return;
  const key=del.getAttribute(GATE_DELETE_ATTR);if(!key||deleteBusy.has(key))return;
  if(!window.confirm('이 기록을 누적 수익에서 제외하고 삭제합니다. 되돌릴 수 없습니다. 계속할까요?'))return;
  deleteBusy.add(key);del.disabled=true;
  try{await post('/api/scalp/gate/testnet-delete',{key})}catch(err){fail(err)}
  finally{deleteBusy.delete(key);await load()}
 });
 // LIVE / OFF head switch.
 $('livegate').addEventListener('click',e=>{
  const arm=e.target.closest('[data-gate-page-arm]');
  if(arm){if(confirmArm())void action(arm,'/api/scalp/gate/arm',{confirm:'SCALP_GATE_ARM'});return}
  const disarm=e.target.closest('[data-gate-page-disarm]');
  if(disarm)void action(disarm,'/api/scalp/gate/disarm',{});
 });
 // The sidebar badge stays current everywhere; the page itself refreshes every 5 s while it is shown.
 void load();
 setInterval(()=>{if(visible())void load()},5000);
 setInterval(()=>{if(!visible()&&!document.hidden)void load()},60000);
 window.addEventListener('hashchange',()=>{if(visible())void load()});
}
