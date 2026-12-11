// 테스트넷 - Gate (user 2026-12-11): the Gate.io scalp on its own page next to 테스트넷 - BingX, read from /api/scalp/gate
// and drawn with the same scalp cards as the BingX testnet page. Read-only apart from its own on/off switch.
import {scalpScanStatusHTML,scalpPositionCardHTML,scalpDetailsHTML} from './live_control.js';

const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const MODE_KO={TESTNET:'테스트넷',LIVE:'실계좌',OFF:'꺼짐'};
const TRADFI_KO={stocks:'주식',stock:'주식',indices:'지수',index:'지수',metals:'금속',forex:'외환',commodities:'원자재',commodity:'원자재'};

/** The sidebar badge: TESTNET / LIVE / OFF. */
export function gateNavBadge(s){
 if(!s||!s.configured||s.mode==='OFF'||!s.mode)return 'OFF';
 return String(s.mode);
}

/** The head line: mode chip, on/off and its switch; a short note when the Gate.io scalp is not set up. */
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

export function gatePositionsHTML(s){
 const open=(s?.positions||[]).filter(p=>Number(p.size)>0);
 return open.length?open.map(p=>scalpPositionCardHTML(p,{allowClose:false})).join(''):'<p class="empty-small">보유 중인 Gate.io 단타 포지션이 없습니다.</p>';
}

if(typeof document!=='undefined'&&document.getElementById('livegate')){
 const $=id=>document.getElementById(id);
 let busy=false,last=null;
 const visible=()=>location.hash==='#livegate'&&!document.hidden;
 async function load(){
  if(busy)return;busy=true;
  try{
   const r=await fetch('/api/scalp/gate',{cache:'no-store',signal:AbortSignal.timeout(12000)});
   if(!r.ok)throw Error('HTTP_'+r.status);
   last=await r.json();render(last);
  }catch{if($('gateHead')&&!last)$('gateHead').innerHTML=gateHeadHTML(null)}
  finally{busy=false}
 }
 function render(s){
  if($('navGateMode'))$('navGateMode').textContent=gateNavBadge(s);
  if($('gateHead')&&!$('gateHead').contains(document.activeElement))$('gateHead').innerHTML=gateHeadHTML(s);
  const scan=s?.configured?scalpScanStatusHTML(s):'';
  if($('gateScanStatus')){$('gateScanStatus').hidden=!scan;if(scan)$('gateScanStatus').innerHTML=scan}
  const tf=gateTradfiHTML(s);
  if($('gateTradfi')){$('gateTradfi').hidden=!tf;if(tf)$('gateTradfi').innerHTML=tf}
  const n=(s?.positions||[]).filter(p=>Number(p.size)>0).length;
  if($('gatePositionCount'))$('gatePositionCount').textContent=s?.configured?`단타 ${n}개`:'—';
  if($('gatePositions'))$('gatePositions').innerHTML=s?.configured?gatePositionsHTML(s):'<p class="empty-small">Gate.io 단타가 꺼져 있습니다.</p>';
  const details=s?.configured?scalpDetailsHTML(s):'';
  if($('gateDetailsSection'))$('gateDetailsSection').hidden=!details;
  if(details&&$('gateDetails')&&!$('gateDetails').contains(document.activeElement))$('gateDetails').innerHTML=details;
 }
 async function call(btn,path,body,label){
  const msg=$('gateHead')?.querySelector('[data-gate-msg]');
  btn.disabled=true;if(msg)msg.textContent=label;
  try{
   const r=await fetch(path,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),d=await r.json().catch(()=>({}));
   if(!r.ok)throw Error(d.message||d.error||'HTTP_'+r.status);
   if(msg)msg.textContent='';
  }catch(e){if(msg)msg.textContent=`실패: ${e.message}`}
  finally{btn.disabled=false;await load()}
 }
 $('livegate').addEventListener('click',e=>{
  const arm=e.target.closest('[data-gate-page-arm]');
  if(arm){
   const mode=MODE_KO[last?.mode]||last?.mode||'';
   if(!window.confirm(`Gate.io 되돌림 단타(${mode})를 켤까요?\n· Gate.io USDT 선물 계좌(단방향 모드)로 주문이 나갑니다\n· 스프레드·펀딩비 가드와 거래소 비상스탑이 적용됩니다`))return;
   return call(arm,'/api/scalp/gate/arm',{confirm:'SCALP_GATE_ARM'},'Gate 단타 켜는 중…');
  }
  const disarm=e.target.closest('[data-gate-page-disarm]');
  if(disarm)return call(disarm,'/api/scalp/gate/disarm',{},'Gate 단타 끄는 중…');
 });
 // The sidebar badge stays current everywhere; the page itself refreshes every 5 s while it is shown.
 void load();
 setInterval(()=>{if(visible())void load()},5000);
 setInterval(()=>{if(!visible()&&!document.hidden)void load()},60000);
 window.addEventListener('hashchange',()=>{if(visible())void load()});
}
