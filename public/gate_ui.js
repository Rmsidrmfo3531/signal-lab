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
  return `<span class="copy-chip">Gate.io 꺼짐</span><span class="tn-who">서버 설정의 SCALP_GATE_MODE=LIVE와 Gate.io API 키로 켭니다${why}</span>`;
 }
 const mode=MODE_KO[s.mode]||esc(s.mode),on=s.armed===true;
 const state=on?'<b class="copy-state on">● ON</b>':'<b class="copy-state off">○ OFF</b>';
 const btn=on?'<button type="button" class="outline-btn small danger-btn" data-gate-page-disarm title="Gate.io 단타 신규 진입만 멈춥니다 (보유 포지션 관리는 계속)">중지</button>'
  :'<button type="button" class="outline-btn small" data-gate-page-arm title="Gate.io 단타를 시작합니다">시작</button>';
 const blocked=on&&s.blocked?` <span class="live-warn-text">지금 진입 안 함: ${esc(s.blockedKo||s.blocked)}</span>`:'';
 return `<span class="copy-chip">Gate.io ${mode}</span><div class="copy-switches"><span class="copy-switch"><span class="copy-sw-lbl">단타</span>${state}${btn}</span></div>${blocked}<span class="copy-msg" data-gate-msg></span>`;
}

const openOf=s=>(s?.positions||[]).filter(p=>Number(p.size)>0);

/** The Gate 트레일링 line on the Gate page: its switch and what it manages (null status: not set up, line hidden). */
export function gateTrailingHTML(t){
 if(!t)return '';
 const on=t.enabled===true;
 return `<span class="copy-chip">Gate 트레일링</span><div class="copy-switches"><span class="copy-switch">${on?'<b class="copy-state on">● ON</b>':'<b class="copy-state off">○ OFF</b>'}${on?'<button type="button" class="outline-btn small danger-btn" data-gate-trailing-page="off">중지</button>':'<button type="button" class="outline-btn small" data-gate-trailing-page="on">시작</button>'}</span></div>`
  +`<p class="muted">수동 포지션만 관리: 순 ROE +${t.partialLockRoePct}%에서 ${t.partialClosePct}% 익절, 고점 대비 ${t.trailPullbackRatio}% 되돌림에서 청산. Gate 단타 포지션과 내 TP/SL이 걸린 포지션은 제외.</p>`;
}

/** The Gate 수동 주문 line: its switch and the panel's limits (null status: not set up, line hidden). */
export function gateManualHTML(m){
 if(!m)return '';
 const on=m.enabled===true;
 const cap=Number(m.maxMarginUSD)>0?`1회 증거금 최대 $${Number(m.maxMarginUSD)}`:'1회 증거금 한도 없음';
 return `<span class="copy-chip">Gate 수동 주문</span><div class="copy-switches"><span class="copy-switch">${on?'<b class="copy-state on">● ON</b>':'<b class="copy-state off">○ OFF</b>'}${on?'<button type="button" class="outline-btn small danger-btn" data-gate-manual-page="off">끄기</button>':'<button type="button" class="outline-btn small" data-gate-manual-page="on">켜기</button>'}</span></div>`
  +`<p class="muted">켜면 아래에 Gate 실계좌 주문 패널이 열립니다. 교차 마진(단방향·양방향 모두), ${esc(cap)}, Gate 단타가 들고 있는 종목은 주문하지 않습니다. TP/SL은 시장가 주문에만 걸립니다.</p>`;
}

/** Read-only position cards (the real account: closing is done on Gate.io or by the scalp's own exits). */
/** Gate 하루 손익 달력: the BingX real-account calendar, fed by the Gate.io account book (scalp and manual together). */
export function gateDailyHTML(d,{now=Date.now()}={}){
 if(!d?.daily)return '';
 return pnlCalendarHTML(d.daily,{now,subtitle:'Gate.io 기준 · 단타+수동 · 수수료·펀딩 포함'});
}
const ymShift=(ym,n)=>{const [y,m]=ym.split('-').map(Number),d=new Date(Date.UTC(y,m-1+n,1));return d.toISOString().slice(0,7)};
const kstMonth=t=>new Date(t+9*3600000).toISOString().slice(0,7);
export function gatePositionsHTML(s){
 const open=openOf(s);
 if(open.length)return open.map(p=>scalpPositionCardHTML(p,{allowClose:false,budget:null})).join('');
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
   const dp=await fetch('/api/real/gate/daily-pnl',{cache:'no-store',signal:AbortSignal.timeout(12000)}).then(x=>x.ok?x.json():null).catch(()=>null);
   lastDaily=dp;renderDaily();
   tradeCtrl?.syncContext({visible:mg?.enabled===true,availableUSD:mg?.availableUSD??null,equityUSD:mg?.equityUSD??null,heldPositions:mg?.positions??[]});
  }catch{if($('gateHead')&&!last)$('gateHead').innerHTML=gateHeadHTML(null)}
  finally{busy=false}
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
}
