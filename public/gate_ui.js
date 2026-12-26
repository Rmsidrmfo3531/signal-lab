import {showDirection} from './gate_direction_ui.js';
// Gate 단타 (real account): the Gate.io scalp on its own page, read from /api/scalp/gate. The Gate.io testnet layout was removed
// with the Gate.io testnet (user 2026-12-11 "테스트넷 gate 도 지워줘 안쓸거니까"): head with its switch, scan status,
// read-only position cards, the scalp details and the reason glossary. Also the Gate 트레일링 switch and the Gate 수동 주문
// switch with its order panel (the BingX real-account terminal, real_trade.js, on /api/real/gate/trade/*).
import {scalpScanStatusHTML,scalpPositionCardHTML,scalpDetailsHTML,pnlCalendarHTML,setCalMonth,pnlSplitSmallHTML} from './live_control.js';
import {reasonHTML,skipRowHTML,reasonGlossaryHTML,bindReasonTips} from './scalp_reasons.js';
import {createRealTradeController} from './real_trade.js';
import {NET_BADGE,NET_REASON,netPositionCardHTML,netAction,netPick,netScaleSelectHTML,netSideSelectHTML,netScaleKo,netSideKo} from './gate_net_ui.js';
import {WEAK_BADGE,WEAK_REASON,weakSummaryCardHTML,weakAction,weakPick,weakScaleSelectHTML,weakScaleKo} from './gate_weak_ui.js';

const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const MODE_KO={LIVE:'실계좌',OFF:'꺼짐'};
const REFUSED_KO={GATE_TESTNET_REMOVED:'테스트넷은 삭제됨 · SCALP_GATE_MODE=LIVE로 켭니다',LIVE_CONFIRM_REQUIRED:'SCALP_GATE_CONFIRM 확인 문구 필요',MODE_INVALID:'SCALP_GATE_MODE 값 확인 필요'};

/** The sidebar badge: whether the scalp is on right now (it said LIVE while stopped, which reads as on). */
export function gateNavBadge(s){
 if(!s||!s.configured||s.mode!=='LIVE')return 'OFF';
 return s.armed===true?'ON':'OFF';
}

/** 자동매매 스위치 (Sung 2026-12-22 "단타든 뭐든 각자 on off 버튼을 만들어줘야하지 않을까"): everything that can place an order on
 * the real account, one row and one switch each, at the top of the page. s: /api/scalp/gate, net: /api/gate/net live, weak: /api/gate/weak live,
 * manual: /api/real/gate/trade/status; undefined = not read yet, null = not set up. */
const switchRowHTML=({name,state,on,off,note,extra=''})=>{
 const known=state===true||state===false;
 return `<div class="gsw-row${state===true?' is-on':''}"><div class="gsw-text"><b>${esc(name)}</b>${extra}<small>${note}</small></div>
 <button type="button" class="gsw" role="switch" aria-checked="${state===true}" aria-label="${esc(name)} ${state===true?'끄기':'켜기'}" ${state===true?off:on}${known?'':' disabled'}><span class="gsw-knob"></span><span class="gsw-word">${state===true?'ON':known?'OFF':'…'}</span></button></div>`;
};
export function gateSwitchesHTML({scalp,net,weak,manual}={}){
 const rows=[],setup=scalp?.configured&&scalp.mode==='LIVE',held=n=>n>0?` · 보유 ${n}개`:'';
 if(scalp===undefined||setup){
  const n=openOf(scalp).length;
  rows.push(switchRowHTML({name:'단타',state:scalp?scalp.armed===true:undefined,on:'data-gate-page-arm',off:'data-gate-page-disarm',
   note:!scalp?'상태 확인 중':scalp.armed?(scalp.blocked?`<span class="live-warn-text">지금 진입 안 함: ${esc(scalp.blockedKo||scalp.blocked)}</span>`:'5분봉 급변을 찾아 자동으로 진입합니다')+held(n):`새로 진입하지 않습니다${n>0?` · 보유 ${n}개는 끝까지 관리`:''}`}));
 }else rows.push(switchRowHTML({name:'단타',state:undefined,on:'',off:'',note:`서버 설정에서 꺼져 있습니다${scalp?.refused?` (${esc(REFUSED_KO[scalp.refused]||scalp.refused)})`:''}`}));
 if(net!==null){
  const n=net?.positions?.length??0,o=net?.orders;
  rows.push(switchRowHTML({name:'급락 그물',state:net?net.armed===true:undefined,on:'data-gsw-net="arm"',off:'data-gsw-net="disarm"',extra:net&&!net.armed?`${netScaleSelectHTML(net)} ${netSideSelectHTML(net)}`:net?` <span class="gsw-tag">${esc(netScaleKo(net.scale))} · ${esc(netSideKo(net.longOnly))}</span>`:'',
   note:!net?'상태 확인 중':net.armed?(o?.open||o?.waiting?`4시간봉 지정가 ${esc((o.open||0)+(o.waiting||0))}개 대기`:'다음 4시간봉부터 주문을 겁니다')+held(n):net.stop?'<span class="live-warn-text">손실 한도에 닿아 스스로 꺼졌습니다</span>':`주문을 걸지 않습니다${n>0?` · 보유 ${n}개는 다음 4시간봉에 정리`:''}`}));
 }
 if(weak!==null){
  const n=weak?.positions?.length??0,when=t=>new Date(t+9*3600000).toISOString().slice(5,16).replace('T',' ');
  rows.push(switchRowHTML({name:'처진 알트 숏',state:weak?weak.armed===true:undefined,on:'data-gsw-weak="arm"',off:'data-gsw-weak="disarm"',extra:weak&&!weak.armed?weakScaleSelectHTML(weak):weak?` <span class="gsw-tag">${esc(weakScaleKo(weak.scale))}</span>`:'',
   note:!weak?'상태 확인 중':weak.flattening?'전부 정리하는 중입니다':weak.armed?`${weak.resting?'BTC 급등으로 쉬는 중':'매일 약한 알트 10개 숏 + BTC 롱'} · 다음 점검 ${esc(when(weak.nextAt))}${held(n)}`:weak.stop?'<span class="live-warn-text">손실 한도에 닿아 스스로 꺼졌습니다</span>':`새로 잡지 않습니다${n>0?` · 보유 ${n}개는 끝까지 관리`:''}`}));
 }
 if(manual!==null)rows.push(switchRowHTML({name:'수동 주문 패널',state:manual?manual.enabled===true:undefined,on:'data-gate-manual-page="on"',off:'data-gate-manual-page="off"',
  note:!manual?'상태 확인 중':`직접 주문할 때만 씁니다. 켜면 아래에 주문 화면이 열립니다${Number(manual.maxMarginUSD)>0?` (1회 증거금 최대 $${Number(manual.maxMarginUSD)})`:''}`}));
 // Pressable unless everything is known to be off: a state not read yet must not take the stop button away.
 const any=(setup?scalp.armed===true:scalp===undefined)||(net!==null&&net?.armed!==false)||(weak!==null&&weak?.armed!==false)||(manual!==null&&manual?.enabled!==false);
 return `<div class="gsw-head"><h4>실계좌 스위치</h4><button type="button" class="outline-btn small danger-btn" data-gsw-halt${any?'':' disabled'}>전부 끄기</button></div>
 ${rows.join('')}<p class="copy-msg" data-gsw-msg role="status"></p>`;
}

/** The head line: mode chip and the account's balance; a short note when the Gate.io scalp is not set up. Its switch is in
 * 실계좌 스위치. */
export function gateHeadHTML(s){
 if(!s)return '<p class="empty-small">Gate.io 단타 상태를 불러오지 못했습니다.</p>';
 if(!s.configured||s.mode!=='LIVE'){
  const why=s.refused?` (${esc(REFUSED_KO[s.refused]||s.refused)})`:'';
  return `<span class="copy-chip">Gate 단타</span><div class="copy-switches"><span class="copy-switch"><b class="copy-state off">○ OFF</b></span></div><p class="muted">서버 설정의 SCALP_GATE_MODE=LIVE와 Gate.io API 키로 켭니다${why}</p>`;
 }
 return `<span class="copy-chip">${MODE_KO[s.mode]||esc(s.mode)}</span><p class="muted">${gateBalanceHTML(s)}</p>`;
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

/** Read-only position cards (the real account: closing is done on Gate.io or by the scalp's own exits). */
/** Gate 하루 손익 달력: the BingX real-account calendar, fed by the Gate.io account book (scalp and manual together). */
export function gateDailyHTML(d,{now=Date.now()}={}){
 if(!d?.daily)return '';
 return pnlCalendarHTML(d.daily,{now,subtitle:'Gate.io 기준 · 단타+수동 · 수수료·펀딩 포함 · 날짜를 누르면 코인별 내역'});
}
/** Gate 수동 매매 기록: positions opened by hand on the Gate.io real account (gate_manual_ledger.mjs), with a 수동 tag,
 * their stats and the latest closes; results from Gate.io's account book, an estimate where it cannot be told apart. */
const SOURCE_KO={EXCHANGE:'거래소 확정',ESTIMATE:'추정',PENDING:'정산 대기',MIXED_WITH_SCALP:'단타와 섞여 추정',MIXED_WITH_MANUAL:'다른 수동과 섞여 추정',MIXED_WITH_NET:'급락 그물과 섞여 추정',MIXED_WITH_WEAK:'처진 알트 숏과 섞여 추정'};
export function gateManualTradesHTML(m,{shown=20,lists=true}={}){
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
 const note=lists?'':`<p class="muted">보유 중인 수동 포지션과 끝난 수동 거래는 위 '보유 중'·'종료된 거래'에 <span class="vp-badge manual">수동</span> 표시로 함께 나옵니다.</p>`;
 return `<h4>수동 매매 기록 <small>Gate.io에서 직접 잡은 포지션 · 수수료·펀딩 포함</small></h4>${warn}${stats}${note}${lists?openList+list:''}`;
}
/** One tapped calendar day by coin (user 2026-12-11 "만들기"): realized PnL, fees and funding from the account book. */
export function gateDayDetailHTML(d,{flows=null}={}){
 if(!d)return '';
 const fin=v=>v!=null&&v!==''&&Number.isFinite(Number(v));
 const money=v=>!fin(v)?'—':`${Number(v)>=0?'+':'−'}$${Math.abs(Number(v)).toFixed(2)}`,cls=v=>Number(v)>0?'paper-profit':Number(v)<0?'paper-loss':'';
 const hm=t=>t?new Date(t).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit',hour12:false,timeZone:'Asia/Seoul'}):'';
 const close='<button type="button" class="outline-btn small" data-gate-day-close>닫기</button>';
 if(d.loading)return `<h5 class="copy-sub">${esc(d.date)} 내역 <small>불러오는 중…</small></h5>`;
 if(d.error)return `<h5 class="copy-sub">${esc(d.date)} 내역</h5><p class="live-warn-text">Gate.io 내역을 읽지 못했습니다 (${esc(d.error)})</p>${close}`;
 const list=Array.isArray(d.symbols)?d.symbols:[];
 // 그날 입출금 (gate_capital_flows.mjs): its own line, never in the day's total.
 const dayFlows=(Array.isArray(flows)?flows:[]).filter(r=>fin(r?.at)&&new Date(Number(r.at)+9*3600000).toISOString().slice(0,10)===d.date);
 const flowLine=dayFlows.length?`<p class="muted">입출금 ${dayFlows.map(r=>`${Number(r.amountUSD)>0?'입금':'출금'} ${money(r.amountUSD)} (${hm(r.at)})`).join(' · ')} · 합계에 넣지 않음</p>`:'';
 if(!list.length)return `<h5 class="copy-sub">${esc(d.date)} 내역</h5><p class="empty-small">이 날 Gate.io 선물 계좌에 손익·수수료·펀딩 기록이 없습니다.</p>${flowLine}${close}`;
 const sym=v=>esc(String(v??'').replace(/USDT$/,''));
 const rows=list.map(x=>`<li><b>${sym(x.symbol)}</b><span>실현 <b class="${cls(x.realizedUSD)}">${money(x.realizedUSD)}</b>${x.closes?` <small>(${esc(x.closes)}건)</small>`:''}</span><span>수수료 ${money(x.feeUSD)}</span><span>펀딩 ${money(x.fundingUSD)}</span><span class="muted">${hm(x.firstAt)}${x.lastAt&&x.lastAt!==x.firstAt?`~${hm(x.lastAt)}`:''}</span><b class="${cls(x.netUSD)} end">${money(x.netUSD)}</b></li>`).join('');
 return `<h5 class="copy-sub">${esc(d.date)} 내역 <small>Gate.io 선물 계좌 기록 · 코인별 · 합계 <b class="${cls(d.netUSD)}">${money(d.netUSD)}</b></small></h5><ul class="copy-list">${rows}</ul>${flowLine}${close}`;
}
/** Gate 입출금 기록 (Sung 2026-12-19 "출금 기록도 남길 수 있나" / "만들어줘"): deposits and withdrawals of the Gate.io
 * futures account from its account book (gate_capital_flows.mjs), newest first; never counted as profit or loss. */
export function gateFlowsHTML(f,{shown=20}={}){
 if(!f||f.ok===false)return '';
 const fin=v=>v!=null&&v!==''&&Number.isFinite(Number(v));
 const amt=v=>!fin(v)?'—':`${Number(v)>=0?'+':'−'}$${Math.abs(Number(v)).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
 const bal=v=>fin(v)?`$${Number(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}`:'';
 const when=t=>fin(t)?new Date(Number(t)).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}):'';
 // From the 기준 입금 (Sung 2026-12-19, the ~₩9M deposit) when the server sets one, else from the first day read.
 const sinceTxt=fin(f.viewFrom)?`${when(f.viewFrom)} 기준 입금부터`:fin(f.since)?new Date(Number(f.since)+9*3600000).toISOString().slice(0,10)+'부터':'';
 const rows=Array.isArray(f.rows)?f.rows:[],t=f.totals||{};
 const warn=f.error?`<p class="live-warn-text">Gate.io 입출금 기록을 읽지 못했습니다 (${esc(f.error)})${f.at?' · 마지막으로 읽은 기록을 보여 줍니다':''}</p>`:'';
 const head=`<h4>입출금 기록 <small>Gate.io 선물 계좌 · ${esc(sinceTxt)} · 손익·수익률·하루 손실에 넣지 않음</small></h4>`;
 if(!rows.length)return `${head}${warn}<p class="empty-small">${f.at?'아직 입금·출금 기록이 없습니다.':'Gate.io 입출금 기록을 읽는 중입니다.'}</p>`;
 const base=f.base&&fin(f.base.amountUSD)?`기준 입금 <b>${amt(f.base.amountUSD)}</b> (${when(f.base.at)}) · 이후 `:'';
 const stats=`<p class="copy-stamp">${base}입금 <b class="paper-profit">${amt(t.depositUSD)}</b> · 출금 <b class="paper-loss">${amt(t.withdrawUSD)}</b> · 순 <b>${amt(t.netUSD)}</b> · ${esc(t.count??rows.length)}건</p>`;
 const list=rows.slice(0,shown).map(r=>{
  const dep=Number(r.amountUSD)>0;
  return `<li><span class="muted">${when(r.at)}</span><b class="${dep?'paper-profit':'paper-loss'}">${r.base?'기준 입금':dep?'입금':'출금'}</b><span class="muted">${r.balanceUSD!=null?'이후 잔고 '+bal(r.balanceUSD):''}</span><b class="${dep?'paper-profit':'paper-loss'} end">${amt(r.amountUSD)}</b></li>`;
 }).join('');
 const more=(Number(f.total)||rows.length)>shown?`<p class="muted">최근 ${shown}건만 보여 줍니다 · 전체 ${esc(f.total)}건</p>`:'';
 return `${head}${warn}${stats}<ul class="copy-list">${list}</ul>${more}`;
}
const ymShift=(ym,n)=>{const [y,m]=ym.split('-').map(Number),d=new Date(Date.UTC(y,m-1+n,1));return d.toISOString().slice(0,7)};
const kstMonth=t=>new Date(t+9*3600000).toISOString().slice(0,7);
const kstDay=t=>new Date(t+9*3600000).toISOString().slice(0,10);
const fin=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
const money=v=>!fin(v)?'—':`${Number(v)>=0?'+':'−'}$${Math.abs(Number(v)).toFixed(2)}`;
const usdFmt=v=>!fin(v)?'—':`$${Number(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
const won=v=>!fin(v)?'—':`${Number(v)<0?'−':''}₩${Math.abs(Math.round(Number(v))).toLocaleString('ko-KR')}`;
const wonSigned=v=>!fin(v)?'—':`${Number(v)>=0?'+':'−'}₩${Math.abs(Math.round(Number(v))).toLocaleString('ko-KR')}`;
const kstShort=t=>fin(t)?new Date(Number(t)+9*3600000).toISOString().slice(5,16).replace('T',' '):'—';
const pnlCls=v=>!fin(v)?'':Number(v)>0?'paper-profit':Number(v)<0?'paper-loss':'';
const sideSpan=d=>d==='LONG'?'<span class="paper-long">롱</span>':d==='SHORT'?'<span class="paper-short">숏</span>':esc(d);
const whenKst=t=>fin(t)?new Date(Number(t)).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}):'—';
const heldSpan=(a,b)=>{const m=(b-a)/60000;return !(m>=0)?'—':m<90?Math.max(1,Math.round(m))+'분':m<48*60?(+(m/60).toFixed(1))+'시간':(+(m/1440).toFixed(1))+'일'};
const GRADES=['S','A+','A','B+','B'];
const PAGE_SIZE=10;

const scoreBadge=t=>{
 const sc=t?.scalpScore?.score??t?.score,gr=t?.scalpScore?.grade??t?.grade??'';
 if(!fin(sc)&&!gr)return '';
 const gc=GRADES.includes(gr)?' grade-'+gr.toLowerCase().replace('+','-plus'):'';
 return `<span class="vp-badge tn-scalp-score${gc}">${fin(sc)?esc(sc)+'점':''}${gr?`${fin(sc)?' ':''}${esc(gr)}급`:''}</span>`;
};
const marginOf=t=>fin(t?.margin?.totalUSD)?Number(t.margin.totalUSD):fin(t?.marginUSD)?Number(t.marginUSD):fin(t?.initialMarginUSD)?Number(t.initialMarginUSD):null;
const addsCell=t=>{const a=fin(t?.adds)?Number(t.adds):null;return a===null?'—':a>0?`<b>${a}회</b>`:'<span class="muted">0회</span>'};
const stepsOf=t=>t?.steps||(t?.ladder&&Array.isArray(t.ladder.units)&&fin(t.ladder.filled)?`${t.ladder.filled}/${t.ladder.units.length}`:null);
const feeNote=t=>{
 const parts=[];
 if(fin(t?.feeUSD))parts.push(`수수료 ${usdFmt(Math.abs(Number(t.feeUSD)))}`);
 if(fin(t?.fundingUSD)&&Number(t.fundingUSD)!==0)parts.push(`펀딩 ${usdFmt(Number(t.fundingUSD))}`);
 const st=stepsOf(t);if(st)parts.push(`${esc(st)}단계`);
 return parts.length?`<small class="ls-close-entry">${parts.join(' · ')}</small>`:'';
};

/** 실계좌 손익 요약 타일 (가상 Gate 손익 요약과 같은 14개 구성·순서·원화 환산). */
export function gateSummaryHTML(s,{now=Date.now(),flows=null,manual=null,net=null,weak=null}={}){
 if(!s)return '<p class="empty-small">Gate.io 단타 상태를 불러오는 중입니다.</p>';
 if(!s.configured||s.mode!=='LIVE'){
  return `<div><span>Gate 단타</span><strong>꺼짐</strong><small>${esc(REFUSED_KO[s.refused]||'SCALP_GATE_MODE=LIVE 필요')}</small></div>`;
 }
 const st=s.stats||{},open=openOf(s);
 const realized=fin(st.netUSD)?Number(st.netUSD):0;
 const uVals=open.map(p=>fin(p?.details?.unrealized?.usd)?Number(p.details.unrealized.usd):fin(p?.unrealized)?Number(p.unrealized):null).filter(v=>v!==null);
 const unreal=uVals.length?uVals.reduce((a,b)=>a+b,0):open.length?null:0;
 // 수동 (Sung 2026-12-20 "맨위에는 단타만이 아닌 수동도 포함된 손익으로 변경", "단타 손익, 수동 손익은 따로 분리"): the manual
 // ledger's closes and open positions (gate_manual_ledger.mjs, display only). The 단타 tiles below stay the scalp's own.
 const mm=manual&&manual.ok!==false?manual:null;
 const mClosedNet=fin(mm?.netUSD)?Number(mm.netUSD):0,mSettled=Number(mm?.settled)||0,mWins=Number(mm?.wins)||0;
 const mOpen=Array.isArray(mm?.open)?mm.open.filter(Boolean):[];
 const mUVals=mOpen.map(p=>fin(p.unrealized)?Number(p.unrealized):null).filter(v=>v!==null);
 const mUnreal=mUVals.length?mUVals.reduce((a,b)=>a+b,0):mOpen.length?null:0;
 // 급락 그물 (gate_net_live.mjs): its own tile, inside the totals. Hidden until it has been used.
 const nt=net?.stats?.trades||net?.positions?.length||net?.armed?net:null,nNet=Number(nt?.stats?.net)||0,nUnreal=Number(nt?.unrealizedUSD)||0;
 // 처진 알트 숏 (gate_weak_live.mjs): the same. Its open result has the fees and funding paid so far in it (positions are held for days).
 const wk=weak?.stats?.trades||weak?.positions?.length||weak?.hedge||weak?.armed?weak:null,wNet=Number(wk?.stats?.net)||0,wUnreal=Number(wk?.openNetUSD)||0;
 const realizedAll=realized+mClosedNet+nNet+wNet,unrealAll=unreal!==null&&mUnreal!==null?unreal+mUnreal+nUnreal+wUnreal:null;
 const totalPnl=unrealAll!==null?realizedAll+unrealAll:null;
 const todayTrades=Number(st.todayTrades)||0,todayWins=Number(st.todayWins)||0,todayNet=fin(st.todayNetUSD)?Number(st.todayNetUSD):0;
 const trades=Number(st.trades)||0,wins=Number(st.wins)||0,losses=Math.max(0,trades-wins);
 const pf=fin(st.profitFactor)?Number(st.profitFactor).toFixed(2):wins>0?'∞':'—';
 const avgTrade=trades>0?realized/trades:null;
 const avgBits=[];
 if(wins>0&&fin(st.grossProfitUSD))avgBits.push(`익절 ${money(Number(st.grossProfitUSD)/wins)}`);
 if(losses>0&&fin(st.grossLossUSD))avgBits.push(`손절 ${money(-Math.abs(Number(st.grossLossUSD))/losses)}`);
 const closed=Array.isArray(s.closed)?s.closed:[];
 const closedTimes=closed.map(t=>Number(t.closedAt??t.openedAt??t.createdAt)).filter(t=>Number.isFinite(t)&&t>0);
 const kstDayNum=t=>Math.floor((Number(t)+9*3600000)/86400000);
 const firstAt=fin(st.firstAt)&&Number(st.firstAt)>0?Number(st.firstAt):(closedTimes.length?Math.min(...closedTimes):null);
 const dayCount=firstAt?Math.max(1,kstDayNum(now)-kstDayNum(firstAt)+1):(trades>0?1:0);
 const avgDay=dayCount>0&&trades>0?realized/dayCount:null;
 const f=s.funds||{},acctEq=f.accountEquity??f.equity,acctAvail=f.accountAvailable??f.available,sizingEq=f.equity;
 const cap=Number(s.settings?.balanceCapUSD)>0?Number(s.settings.balanceCapUSD):null;
 const lf=s.fxLive??s.fx??null;
 const fxRate=fin(lf?.rate)&&Number(lf.rate)>0?Number(lf.rate):null;
 const toKrw=v=>fin(v)&&fxRate?Number(v)*fxRate:null;
 const fxNow=lf&&fxRate?`1달러 ${fxRate.toLocaleString('ko-KR')}원${lf.source?` · ${esc(lf.source)}`:''}${fin(lf.at)?` · ${esc(kstShort(lf.at))} 기준`:''}${['open.er-api.com','frankfurter.app'].includes(lf.source)?' (하루 1번 바뀌는 기준 환율)':''}`:'';
 const fa=flows?.afterTotals??null,wdBack=fin(fa?.withdrawUSD)?Math.abs(Number(fa.withdrawUSD)):0,flowNet=fin(fa?.netUSD)&&Number(fa.count)>0?Number(fa.netUSD):null;
 let startUSD=null,startLabel='';
 if(fin(s.startBalanceUSD)&&Number(s.startBalanceUSD)>0){startUSD=Number(s.startBalanceUSD);startLabel='설정 기준'}
 // 출금 (gate_capital_flows.mjs, Sung 2026-12-19): money taken out since the record start is added back, so a withdrawal
 // never shrinks this base (which would inflate the return) nor reads as a loss; a deposit raises it, as before.
 else if(fin(acctEq)&&totalPnl!==null&&(Number(acctEq)-totalPnl+wdBack)>0){startUSD=Number(acctEq)-totalPnl+wdBack;startLabel=wdBack>0?`현재 잔고 − 총 손익 + 출금 ${usdFmt(wdBack)} 기준`:'현재 잔고 − 총 손익 기준'}
 else if(fin(st.firstCapitalUSD)&&Number(st.firstCapitalUSD)>0){startUSD=Number(st.firstCapitalUSD);startLabel='첫 거래 기준'}
 const realKRW=toKrw(realizedAll),totalKRW=toKrw(totalPnl),avgTradeKRW=toKrw(avgTrade),avgDayKRW=toKrw(avgDay),startKRW=toKrw(startUSD),acctKRW=toKrw(acctEq);
 const pnlPct=totalPnl!==null&&startUSD>0?(totalPnl/startUSD)*100:null;
 const totalSub=[totalKRW!==null?wonSigned(totalKRW):'',pnlPct!==null?`${pnlPct>=0?'+':''}${pnlPct.toFixed(2)}%`:''].filter(Boolean).join(' · ')||(trades?`실현 ${money(realized)}`:'');
 const avgTradeSub=[avgTradeKRW!==null?wonSigned(avgTradeKRW):'',...avgBits].filter(Boolean).join(' · ');
 const avgDaySub=[avgDayKRW!==null?wonSigned(avgDayKRW):'',dayCount>0&&trades>0?`${dayCount}일 기준`:''].filter(Boolean).join(' · ');
 const startSub=startUSD!==null?[startKRW!==null?won(startKRW):'',startLabel].filter(Boolean).join(' · '):'잔고 확인 중';
 const acctSub=[acctKRW!==null?won(acctKRW):'',fin(acctAvail)?`사용 가능 ${usdFmt(acctAvail)}`:(!fin(acctEq)?'잔고 확인 중':''),flowNet!==null?`입출금 ${money(flowNet)} 포함`:''].filter(Boolean).join(' · ');
 let maxDdUSD=fin(st.maxDrawdownUSD)?Number(st.maxDrawdownUSD):null;
 let peakAtDd=fin(st.maxDrawdownPeakUSD)?Number(st.maxDrawdownPeakUSD):0;
 if(maxDdUSD===null&&closed.length){
  const ordered=[...closed].filter(t=>fin(t?.netUSD)).sort((a,b)=>(Number(a.closedAt??a.openedAt??a.createdAt)||0)-(Number(b.closedAt??b.openedAt??b.createdAt)||0));
  if(ordered.length){
   let cum=0,peak=0,ddMin=0,ddPeak=0;
   for(const t of ordered){cum+=Number(t.netUSD);if(cum>peak)peak=cum;const dd=cum-peak;if(dd<ddMin){ddMin=dd;ddPeak=peak}}
   maxDdUSD=+ddMin.toFixed(2);peakAtDd=+ddPeak.toFixed(2);
  }
 }
 const ddBase=startUSD>0?startUSD+peakAtDd:(fin(acctEq)&&Number(acctEq)>0?Number(acctEq):null);
 const maxDdPct=maxDdUSD!==null&&ddBase>0?(maxDdUSD/ddBase)*100:null;
 const mPending=Number(mm?.pending)||0,mEst=Number(mm?.estimated)||0;
 const mSub=mm?[`${mSettled}건`,mSettled?`승률 ${fin(mm.winRatePct)?Number(mm.winRatePct).toFixed(1)+'%':'—'}`:'',mEst?`추정 ${mEst}건 포함`:'',mPending?`정산 대기 ${mPending}건`:''].filter(Boolean).join(' · '):'수동 기록 확인 중';
 return `<div><span>누적 실현 손익 (단타+수동${nt?'+급락 그물':''}${wk?'+처진 알트 숏':''} · 수수료 반영)</span><strong class="${pnlCls(realizedAll)}">${money(realizedAll)}</strong><small>${realKRW!==null?wonSigned(realKRW)+' · ':''}단타 ${money(realized)} · 수동 ${mm?money(mClosedNet):'—'}${nt?` · 급락 그물 ${money(nNet)}`:''}${wk?` · 처진 알트 숏 ${money(wNet)}`:''}</small></div>
 <div><span>미실현 손익 합계</span><strong class="${pnlCls(unrealAll)}">${money(unrealAll)}</strong><small>보유 단타 ${esc(open.length)}건 · 수동 ${esc(mOpen.length)}건${nt?` · 급락 그물 ${esc(nt.positions?.length??0)}건`:''}${wk?` · 처진 알트 숏 ${esc(wk.positions?.length??0)}건${wk.hedge?'+BTC':''}(낸 수수료·펀딩 포함)`:''}</small></div>
 <div><span>총 손익 (실현+미실현)</span><strong class="${pnlCls(totalPnl)}">${money(totalPnl)}</strong><small>${totalSub}</small></div>
 <div class="gs-scalp"><span>단타 손익 (실현)</span><strong class="${pnlCls(realized)}">${money(realized)}</strong><small>${esc(trades)}건 · 승률 ${fin(st.winRatePct)?Number(st.winRatePct).toFixed(1)+'%':'—'}${fin(toKrw(realized))?' · '+wonSigned(toKrw(realized)):''}</small></div>
 <div class="gs-manual"><span>수동 손익 (실현)</span><strong class="${pnlCls(mClosedNet)}">${mm?money(mClosedNet):'—'}</strong><small>${mSub}</small></div>${nt?`
 <div class="gs-net"><span>급락 그물 손익 (실현)</span><strong class="${pnlCls(nNet)}">${money(nNet)}</strong><small>${esc(nt.stats?.trades??0)}건 · 승률 ${fin(nt.stats?.winPct)?Number(nt.stats.winPct).toFixed(1)+'%':'—'}${nt.armed?' · 켜짐':' · 꺼짐'}</small></div>`:''}${wk?`
 <div class="gs-weak"><span>처진 알트 숏 손익 (실현)</span><strong class="${pnlCls(wNet)}">${money(wNet)}</strong><small>${esc(wk.stats?.trades??0)}건 · 승률 ${fin(wk.stats?.winPct)?Number(wk.stats.winPct).toFixed(1)+'%':'—'}${wk.armed?' · 켜짐':' · 꺼짐'}</small></div>`:''}
 <div><span>오늘 단타 매매 (KST 00~24시)</span><strong>${esc(todayTrades)}건</strong><small>${todayWins}승 ${Math.max(0,todayTrades-todayWins)}패${todayTrades?` · <b class="${pnlCls(todayNet)}">${money(todayNet)}</b>`:''}</small></div>
 <div><span>단타 거래</span><strong>${esc(trades)}건</strong><small>${esc(wins)}승 ${esc(losses)}패</small></div>
 <div><span>단타 승률</span><strong>${fin(st.winRatePct)?Number(st.winRatePct).toFixed(1)+'%':'—'}</strong></div>
 <div><span>단타 PF</span><strong>${pf}</strong></div>
 <div><span>단타 건당 평균 손익</span><strong class="${pnlCls(avgTrade)}">${money(avgTrade)}</strong><small>${avgTradeSub}</small></div>
 <div><span>단타 일 평균 손익</span><strong class="${pnlCls(avgDay)}">${money(avgDay)}</strong><small>${avgDaySub}</small></div>
 <div><span>시작 잔고</span><strong>${startUSD!==null?usdFmt(startUSD):'—'}</strong><small>${startSub}</small></div>
 <div><span>현재 잔고 (실계좌)</span><strong>${usdFmt(acctEq)}</strong><small>${acctSub}</small></div>
 <div><span>진입 크기 기준 (복리)</span><strong>${usdFmt(sizingEq)}</strong><small>${cap?`상한 ${usdFmt(cap)}`:'계좌 가용 잔고 기준'}</small></div>
 <div><span>원화 환율 (실시간)</span><strong>${fxRate?fxRate.toLocaleString('ko-KR')+'원':'—'}</strong><small>${fxNow||'환율 확인 중'}</small></div>
 <div><span>단타 최대 낙폭</span><strong class="${pnlCls(maxDdUSD)}">${fin(maxDdPct)?Number(maxDdPct).toFixed(2)+'%':(maxDdUSD!==null?money(maxDdUSD):'—')}</strong><small>${maxDdUSD!==null?money(maxDdUSD):''}</small></div>`;
}

/** 하루 손실 한도 및 적용 조합 줄 (가상 Gate의 .gp-limit과 같은 구성). */
export function gateLimitLineHTML(s,{now=Date.now()}={}){
 if(!s?.configured||s.mode!=='LIVE')return '';
 const S=s.settings||{};
 const pct=fin(S.dailyRealizedLossPct)?Number(S.dailyRealizedLossPct):fin(S.dailyLossPct)?Number(S.dailyLossPct):10;
 const today=kstDay(now),ds=s.dailyStop?.day===today?s.dailyStop:null;
 const base=fin(ds?.equity)?Number(ds.equity):Math.max(Number(s.funds?.accountEquity)||0,Number(s.funds?.equity)||0)||null;
 const limit=base?base*pct/100:null;
 const todayNet=fin(s.stats?.todayNetUSD)?Number(s.stats.todayNetUSD):0;
 const todayLoss=fin(ds?.lossUSD)?Math.abs(Number(ds.lossUSD)):(todayNet<0?-todayNet:0);
 const stopped=Boolean(ds)||s.dayStopPaused===true;
 const steps=Array.isArray(S.ladderSteps)&&S.ladderSteps.length?S.ladderSteps.join('·'):null;
 const fullLine=fin(S.ladderFullStepFinalLineRoePct)?`−${Number(S.ladderFullStepFinalLineRoePct)}%`:null;
 const holdTxt=fin(S.ladderFullStepMaxHoldHours)&&fin(S.ladderMaxHoldHours)?`${Number(S.ladderFullStepMaxHoldHours)}h/${Number(S.ladderMaxHoldHours)}h`:null;
 const shortTxt=fin(S.ladderShortSizeMult)&&Number(S.ladderShortSizeMult)<1?`숏 ${Number(S.ladderShortSizeMult)}배`:null;
 const comboBits=[steps,fullLine?`최종 ${fullLine}`:null,holdTxt?`보유 ${holdTxt}`:null,shortTxt].filter(Boolean);
 const comboChip=comboBits.length?` · <span class="copy-chip gp-combo">${esc(comboBits.join(' · '))}</span>`:'';
 return `<b>하루 손실 한도 · 오늘 손실 ${usdFmt(todayLoss)} / 한도 ${usdFmt(limit)} (${esc(pct)}%)</b>${stopped?' · <span class="live-warn-text">오늘 한도 도달 · 새 진입 멈춤</span>':''} <span class="muted">기준: 오늘 순자산 ${usdFmt(base)} · 실현 손실 기준 (열린 포지션 추매·청산 계속)</span>${comboChip}`;
}

/** 종료된 실계좌 단타 거래: 가상 Gate 종료된 거래(paperClosedHTML)와 동일한 10건 페이지네이션 테이블·모바일 리스트 (단타·급변 배지 없음). */
export function gateClosedTradesHTML(closed,{page=0}={}){
 const list=Array.isArray(closed)?closed:[];
 if(!list.length)return '<p class="empty-small">아직 종료된 실계좌 거래가 없습니다.</p>';
 const pages=Math.max(1,Math.ceil(list.length/PAGE_SIZE)),p=Math.min(Math.max(0,page|0),pages-1),shown=list.slice(p*PAGE_SIZE,p*PAGE_SIZE+PAGE_SIZE);
 // own: a manual or 급락 그물 trade, which has no score, step or partial split of the scalp.
 const weak=t=>t?.origin==='weak',net=t=>t?.origin==='net'||weak(t),own=t=>t?.origin==='manual'||net(t),manual=own;
 const tag=t=>weak(t)?WEAK_BADGE:net(t)?NET_BADGE:manual(t)?MANUAL_TAG:scoreBadge(t);
 const reason=t=>weak(t)?`${esc(WEAK_REASON[t.reason]??t.reason)} <small class="muted">금액 ${usdFmt(t.notionalUSD)}</small>`:net(t)?`${esc(NET_REASON[t.reason]??t.reason)} <small class="muted">금액 ${usdFmt(t.notionalUSD)}</small>`:manual(t)?`수동 청산${SOURCE_KO[t.netSource]&&t.netSource!=='EXCHANGE'?` <small class="muted">${esc(SOURCE_KO[t.netSource])}</small>`:''}`:esc(t.closeReasonKo||t.closeReason||'');
 const split=t=>pnlSplitSmallHTML(t.partialSplit||null);
 const pnlCell=t=>`<b class="${pnlCls(t.netUSD)}">${money(t.netUSD)}</b>${manual(t)?'':split(t)}`;
 const openAt=t=>t.openedAt??t.createdAt;
 const table=`<div class="copy-table-scroll" role="region" aria-label="Gate 실계좌 종료 거래" tabindex="0"><table class="copy-table only-desk"><thead><tr><th>시작</th><th>종료</th><th>구분</th><th>종목</th><th>방향</th><th>보유</th><th>배율</th><th class="num">증거금</th><th class="num">추매</th><th>사유</th><th class="num">손익</th></tr></thead><tbody>${shown.map(t=>`<tr class="${weak(t)?'gate-weak-row':net(t)?'gate-net-row':manual(t)?'vp-manual':'tn-scalp'}"><td class="muted">${whenKst(openAt(t))}</td><td class="muted">${whenKst(t.closedAt)}</td><td>${tag(t)||'<span class="muted">—</span>'}</td><td><b>${esc(t.symbol)}</b></td><td>${sideSpan(t.direction)}</td><td class="muted">${heldSpan(openAt(t),t.closedAt)}</td><td>${fin(t.leverage)?esc(t.leverage)+'배':'—'}</td><td class="num">${usdFmt(marginOf(t))}</td><td class="num">${addsCell(t)}</td><td class="tn-reason">${reason(t)}${manual(t)?'':feeNote(t)}</td><td class="num">${pnlCell(t)}</td></tr>`).join('')}</tbody></table></div>`;
 const mob=`<ul class="copy-list only-mob">${shown.map(t=>`<li class="${weak(t)?'gate-weak-row':net(t)?'gate-net-row':manual(t)?'vp-manual':'tn-scalp'}"><span class="muted">${whenKst(openAt(t))} → ${whenKst(t.closedAt)}</span><b>${esc(t.symbol)}</b>${tag(t)}${sideSpan(t.direction)}<span>${reason(t)}</span><span class="muted">${heldSpan(openAt(t),t.closedAt)}</span>${net(t)?'':`<span>${fin(t.leverage)?esc(t.leverage)+'배':'—'}</span><span>추매 ${fin(t.adds)?esc(t.adds):'—'}회</span>`}${manual(t)?'':`<small>증거금 ${usdFmt(marginOf(t))}</small>`}<b class="${pnlCls(t.netUSD)} end">${money(t.netUSD)}</b>${manual(t)?'':split(t)}</li>`).join('')}</ul>`;
 const pager=pages>1?`<div class="copy-pager"><button type="button" class="outline-btn small" data-gl-page="-1"${p===0?' disabled':''}>‹ 이전</button><span class="muted">총 ${list.length}건 · ${p+1} / ${pages}쪽</span><button type="button" class="outline-btn small" data-gl-page="1"${p>=pages-1?' disabled':''}>다음 ›</button></div>`:'';
 return mob+table+pager;
}

const MANUAL_TAG='<span class="vp-badge manual" title="Gate.io에서 직접 잡은 포지션 · 이 화면은 보기만 합니다">수동</span>';
/** Sung 2026-12-20 "내가 수동으로 매매한 것도 다 표시를 해줘야지 현재 가지고 있는 포지션이라던지 매매를 종료했을 때 기록이라던지":
 * the Gate scalp's closed trades and the manual ledger's closes (gate_manual_ledger.mjs, read-only) in one list, newest first.
 * Display only: the scalp's stats, limits and day stop still come from its own trades. */
export function gateMergedClosed(scalpClosed,manual,net=null,weak=null){
 const sc=(Array.isArray(scalpClosed)?scalpClosed:[]).filter(Boolean);
 const mc=(Array.isArray(manual?.closed)?manual.closed:[]).filter(Boolean).map(x=>({...x,origin:'manual',netUSD:fin(x.netUSD)?Number(x.netUSD):fin(x.estimateUSD)?Number(x.estimateUSD):null}));
 const nc=[net,weak].flatMap(x=>Array.isArray(x?.closed)?x.closed:[]).filter(Boolean);
 if(!mc.length&&!nc.length)return sc;
 const at=t=>Number(t?.closedAt)||0;
 return [...sc,...mc,...nc].sort((a,b)=>at(b)-at(a));
}
/** A read-only card for a position opened by hand (no close button: manual positions are the user's own). */
export function gateManualPositionCardHTML(p,{now=Date.now()}={}){
 const px=v=>fin(v)?esc(+Number(v).toPrecision(6)):'—';
 const lev=fin(p.leverage)&&Number(p.leverage)>0?Number(p.leverage):null;
 const margin=lev&&fin(p.size)&&fin(p.avg)?Number(p.size)*Number(p.avg)/lev:null;
 const roe=fin(margin)&&margin>0&&fin(p.unrealized)?Number(p.unrealized)/margin*100:null;
 const sym=esc(p.symbol);
 return `<article class="paper-trade live-position gate-manual-card">
 <header><b>${sym}</b>${MANUAL_TAG}${sideSpan(p.direction)}${lev?`<span class="muted">${esc(lev)}배</span>`:''}<span class="muted">${heldSpan(p.openedAt,now)}${p.adoptedAtStart?' · 서버 시작 때 보유':''}</span></header>
 <div class="paper-trade-values live-values">
  <span>평단<b>${px(p.avg)}</b></span>
  <span>현재가<b>${px(p.mark)}</b></span>
  <span>수량<b>${px(p.size)}</b>${p.adds||p.reduces?`<small>추매 ${esc(p.adds||0)} · 분할 ${esc(p.reduces||0)}</small>`:''}</span>
  <span>미실현<b class="${pnlCls(p.unrealized)}">${money(p.unrealized)}</b>${fin(roe)?`<small>${roe>=0?'+':''}${roe.toFixed(1)}%</small>`:''}</span>
 </div>
 <p class="muted">Gate.io에서 직접 관리하는 포지션입니다. 단타는 이 포지션을 건드리지 않습니다.</p>
</article>`;
}
/** 실계좌 진입 실패·건너뜀 사유 요약 및 최근 종목 목록 (사유 클릭 시 설명 툴팁). */
export function gateSkipsHTML(s){
 if(!s?.configured)return '';
 const S=s.settings||{};
 const counts=(Array.isArray(s.skipCounts)?s.skipCounts:[]).filter(c=>c&&Number(c.count)>0).slice(0,8);
 const skips=(Array.isArray(s.skips)?s.skips:[]).slice(0,15);
 const pills=counts.length?`<p class="copy-rules">${counts.map(c=>`${reasonHTML(c.reason,S)} ${esc(c.count)}회`).join(' · ')}</p>`:'';
 const list=skips.length?`<ul class="copy-list rz-list">${skips.map(x=>skipRowHTML(x,S,whenKst)).join('')}</ul>`:'<p class="empty-small">최근 진입 실패·건너뛴 종목이 없습니다.</p>';
 return `<h4>진입 실패·건너뜀 <small>최근 ${esc(skips.length)}건 · 사유를 누르면 설명</small></h4>${pills}${list}`;
}

export function gatePositionsHTML(s,manual=null,{now=Date.now(),net=null,weak=null}={}){
 const open=openOf(s),mOpen=Array.isArray(manual?.open)?manual.open.filter(Boolean):[];
 const cards=open.map(p=>scalpPositionCardHTML(p,{allowClose:false,budget:null,venueLabel:'Gate.io'})).join('')+mOpen.map(p=>gateManualPositionCardHTML(p,{now})).join('')+(net?.positions||[]).map(p=>netPositionCardHTML(p,{now})).join('')+weakSummaryCardHTML(weak);
 return cards||'<p class="empty-small">보유 중인 Gate.io 포지션이 없습니다.</p>';
}

if(typeof document!=='undefined'&&document.getElementById('livegate')){
 const $=id=>document.getElementById(id);
 let busy=false,last=null,actionBusy=false,tradeCtrl=null,lastDaily=null,lastFlows=null,lastManual=null,lastNet=null,lastWeak=null,glPage=0,sw={},loadSeq=0;
 const visible=()=>location.hash==='#livegate'&&!document.hidden;
 const fail=e=>{const el=$('gateError');if(el){el.hidden=false;el.textContent='Gate.io 요청 실패: '+e.message}};
 async function load(){
  if(busy)return;busy=true;const seq=++loadSeq;
  try{
   // The three switches first and together, so a press shows its result at once.
   const get=path=>fetch(path,{cache:'no-store',signal:AbortSignal.timeout(12000)}).then(async x=>({status:x.status,body:x.ok?await x.json():null}),()=>({status:0,body:null}));
   const [sr,nr,wr,mr]=await Promise.all([get('/api/scalp/gate'),get('/api/gate/net'),get('/api/gate/weak'),get('/api/real/gate/trade/status')]);
   // Overtaken by the read that follows a press: its answer is older than the press.
   if(seq!==loadSeq)return;
   // A failed read keeps the last known state: a switch never jumps to OFF because the connection did.
   sw={scalp:sr.body??sw.scalp,net:nr.body?nr.body.live??null:sw.net,weak:wr.body?wr.body.live??null:sw.weak,manual:mr.body??(mr.status===404?null:sw.manual)};
   if(nr.body)lastNet=nr.body.live??null;
   if(wr.body)lastWeak=wr.body.live??null;
   drawSwitches();
   if(!sr.body)throw Error('HTTP_'+sr.status);
   last=sr.body;if($('gateError'))$('gateError').hidden=true;render(last);
   const tr=await fetch('/api/real/gate/trailing',{cache:'no-store',signal:AbortSignal.timeout(12000)}).then(x=>x.ok?x.json():null).catch(()=>null);
   const trHtml=gateTrailingHTML(tr?.trailing??null),trEl=$('gateTrailing');
   if(trEl&&!trEl.contains(document.activeElement)){trEl.hidden=!trHtml;trEl.innerHTML=trHtml}
   const mg=mr.body;
   if(mg&&!tradeCtrl&&$('gateTradePanel'))tradeCtrl=createRealTradeController($('gateTradePanel'),{venue:'GATEIO',onOrderDone:()=>void load()});
   // A coin sent from 외부 신호 or FireCharts fills this form only (no order is placed); BingX's form was removed 2026-12-16.
   if(tradeCtrl&&window.__signalLabPendingRealOrder){const pending=window.__signalLabPendingRealOrder;window.__signalLabPendingRealOrder=null;setTimeout(()=>tradeCtrl.prefill(pending),40)}
   const dp=await fetch('/api/real/gate/daily-pnl',{cache:'no-store',signal:AbortSignal.timeout(12000)}).then(x=>x.ok?x.json():null).catch(()=>null);
   lastDaily=dp;renderDaily();
   const cf=await fetch('/api/real/gate/capital-flows',{cache:'no-store',signal:AbortSignal.timeout(12000)}).then(x=>x.ok?x.json():null).catch(()=>null);
   lastFlows=cf;const cfHtml=gateFlowsHTML(cf),cfEl=$('gateFlows');
   if(cfEl){cfEl.hidden=!cfHtml;if(cfEl.dataset.html!==cfHtml){cfEl.innerHTML=cfHtml;cfEl.dataset.html=cfHtml}}
   const sumEl=$('gateSummary');if(sumEl&&last&&!sumEl.contains(document.activeElement))sumEl.innerHTML=gateSummaryHTML(last,{flows:lastFlows,manual:lastManual,net:lastNet,weak:lastWeak});
   const mt=await fetch('/api/real/gate/manual-trades',{cache:'no-store',signal:AbortSignal.timeout(12000)}).then(x=>x.ok?x.json():null).catch(()=>null);
   lastManual=mt&&mt.ok!==false?mt:null;
   const mtHtml=gateManualTradesHTML(mt,{lists:false}),mtEl=$('gateManualTrades');
   if(mtEl){mtEl.hidden=!mtHtml;if(mtEl.dataset.html!==mtHtml){mtEl.innerHTML=mtHtml;mtEl.dataset.html=mtHtml}}
   if(last){renderHeld(last);const se=$('gateSummary');if(se&&!se.contains(document.activeElement))se.innerHTML=gateSummaryHTML(last,{flows:lastFlows,manual:lastManual,net:lastNet,weak:lastWeak})}
   tradeCtrl?.syncContext({visible:mg?.enabled===true,availableUSD:mg?.availableUSD??null,equityUSD:mg?.equityUSD??null,heldPositions:mg?.positions??[]});
  }catch{if($('gateHead')&&!last)$('gateHead').innerHTML=gateHeadHTML(null)}
  finally{if(seq===loadSeq)busy=false}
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
  if(id===dayReq){el.innerHTML=gateDayDetailHTML(d,{flows:lastFlows?.rows});el.scrollIntoView?.({block:'nearest',behavior:'smooth'})}
 }
 function renderDaily(){
  const html=gateDailyHTML(lastDaily),el=$('gateDaily'),wrap=$('gateDailyWrap'),split=$('gateSplit');
  if(el){el.hidden=!html;el.innerHTML=html}
  if(wrap)wrap.hidden=!html;
  if(split)split.classList.toggle('gp-split-solo',!html);
 }
 function renderClosed(s){
  const closed=Array.isArray(s?.closed)?s.closed:[];
  const today=kstDay(Date.now());
  const todayCount=fin(s?.stats?.todayTrades)?Number(s.stats.todayTrades):closed.filter(t=>fin(t.closedAt)&&kstDay(t.closedAt)===today).length;
  const totalCount=Math.max(Number(s?.stats?.trades)||0,closed.length);
  const mClosed=Array.isArray(lastManual?.closed)?lastManual.closed:[];
  const mToday=mClosed.filter(t=>fin(t.closedAt)&&kstDay(t.closedAt)===today).length,mTotal=Math.max(Number(lastManual?.closedTotal)||0,mClosed.length);
  const mTxt=(mClosed.length?` · 수동 오늘 ${mToday}건 · 총 ${mTotal}건`:'')+(lastNet?.stats?.trades?` · 급락 그물 총 ${lastNet.stats.trades}건`:'')+(lastWeak?.stats?.trades?` · 처진 알트 숏 총 ${lastWeak.stats.trades}건`:'');
  if($('gateLiveClosedCount'))$('gateLiveClosedCount').textContent=s?.configured?`단타 오늘 ${todayCount}건(KST) · 총 ${totalCount}건${mTxt}`:'—';
  const el=$('gateLiveClosed');
  if(el&&!el.contains(document.activeElement))el.innerHTML=s?.configured?gateClosedTradesHTML(gateMergedClosed(closed,lastManual,lastNet,lastWeak),{page:glPage}):'<p class="empty-small">Gate.io 단타가 꺼져 있습니다.</p>';
 }
 const show=(id,html)=>{const el=$(id);if(!el)return null;el.hidden=!html;return el};
 // 보유 중 and 종료된 거래: the scalp's own plus the manual ledger's (read-only) with a 수동 tag.
 function renderHeld(s){
  const n=openOf(s).length,mn=Array.isArray(lastManual?.open)?lastManual.open.length:0,nn=lastNet?.positions?.length??0,wn=lastWeak?.positions?.length??0;
  if($('gatePositionCount'))$('gatePositionCount').textContent=s?.configured?`단타 ${n}개${mn?` · 수동 ${mn}개`:''}${nn?` · 급락 그물 ${nn}개`:''}${wn?` · 처진 알트 숏 ${wn}개`:''} · 실계좌`:'—';
  if($('gateLiveNote'))$('gateLiveNote').innerHTML=s?.configured&&n+mn+nn+wn>0?'<span class="gp-live on">● 실시간 시세 · 5초마다</span>':'';
  if($('gatePositions'))$('gatePositions').innerHTML=s?.configured?gatePositionsHTML(s,lastManual,{net:lastNet,weak:lastWeak}):'<p class="empty-small">Gate.io 단타가 꺼져 있습니다.</p>';
  renderClosed(s);
 }
 function drawSwitches(){
  const el=$('gateSwitches');
  // Not while the size list is open under the finger.
  if(el&&!el.contains(document.activeElement)){const msg=el.querySelector('[data-gsw-msg]')?.textContent??'';el.innerHTML=gateSwitchesHTML(sw);const m=el.querySelector('[data-gsw-msg]');if(m)m.textContent=msg}
  if($('navNetMode')&&sw.net!==undefined)$('navNetMode').textContent=sw.net?.armed?'ON':'OFF';
  if($('navWeakMode')&&sw.weak!==undefined)$('navWeakMode').textContent=sw.weak?.armed?'ON':'OFF';
 }
 const say=text=>{const m=$('gateSwitches')?.querySelector('[data-gsw-msg]');if(m)m.textContent=text};
 function render(s){
  if($('navGateMode'))$('navGateMode').textContent=gateNavBadge(s);
  const sum=$('gateSummary');
  if(sum&&!sum.contains(document.activeElement))sum.innerHTML=gateSummaryHTML(s,{flows:lastFlows,manual:lastManual,net:lastNet,weak:lastWeak});
  showDirection($('gateLiveDirection'),s?.configured&&s.mode==='LIVE'?s.directionPreference:null);
  const head=$('gateHead');
  if(head&&!head.contains(document.activeElement))head.innerHTML=gateHeadHTML(s);
  const lim=gateLimitLineHTML(s),limEl=show('gateLimitLine',lim);if(limEl&&lim)limEl.innerHTML=lim;
  const scan=s?.configured?scalpScanStatusHTML(s):'',scanEl=show('gateScanStatus',scan);if(scanEl&&scan)scanEl.innerHTML=scan;
  renderHeld(s);
  const skipsHtml=gateSkipsHTML(s),skipsEl=show('gateSkipsBox',skipsHtml);
  if(skipsEl&&skipsHtml&&!skipsEl.contains(document.activeElement))skipsEl.innerHTML=skipsHtml;
  const details=s?.configured?scalpDetailsHTML(s):'';
  if($('gateDetailsSection'))$('gateDetailsSection').hidden=!details;
  if(details&&$('gateDetails')&&!$('gateDetails').contains(document.activeElement))$('gateDetails').innerHTML=details;
  const g=s?.configured&&s.settings?reasonGlossaryHTML(s.settings):'';
  if($('gateReasonSection'))$('gateReasonSection').hidden=!g;
  if(g&&$('gateReasons')&&$('gateReasons').dataset.html!==g){$('gateReasons').innerHTML=g;$('gateReasons').dataset.html=g}
  try{bindReasonTips(document)}catch{}
 }
 const post=async(path,body)=>{
  const r=await fetch(path,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})}),d=await r.json().catch(()=>({}));
  if(!r.ok||d.ok===false)throw Error(d.message||d.error||d.reason||'HTTP_'+r.status);
  return d;
 };
 async function action(btn,path,body){
  if(actionBusy)return;actionBusy=true;if(btn)btn.disabled=true;
  btn?.blur();say('');
  try{await post(path,body)}catch(e){fail(e);say('실패: '+e.message)}
  finally{actionBusy=false;busy=false;await load()}
 }
 const confirmArm=()=>window.confirm('【단타】를 켤까요? (실계좌)\n· Gate.io USDT 선물 실계좌로 주문이 나갑니다 (단방향·양방향 모드 모두)\n· 스프레드·펀딩비 가드와 거래소 비상스탑이 적용됩니다');
 $('livegate').addEventListener('change',e=>{if(e.target.matches('[data-net-scale]')){netPick.scale=Number(e.target.value);e.target.blur();drawSwitches()}if(e.target.matches('[data-net-side]')){netPick.longOnly=e.target.value==='long';e.target.blur();drawSwitches()}if(e.target.matches('[data-weak-scale]')){weakPick.scale=Number(e.target.value);e.target.blur();drawSwitches()}});
 $('livegate').addEventListener('click',e=>{
  const nb=e.target.closest('[data-gsw-net],[data-gsw-weak]');
  if(nb){
   if(actionBusy)return;actionBusy=true;nb.disabled=true;nb.blur();say('');
   void (nb.dataset.gswWeak?weakAction(nb.dataset.gswWeak,sw.weak):netAction(nb.dataset.gswNet,sw.net)).then(async error=>{
    actionBusy=false;busy=false;await load();
    if(error&&error!=='CANCELLED')say('실패: '+error);
   });
   return;
  }
  const halt=e.target.closest('[data-gsw-halt]');
  if(halt){if(window.confirm('단타, 급락 그물, 처진 알트 숏, 수동 주문 패널을 모두 끌까요?\n· 새 주문이 나가지 않고, 급락 그물이 걸어 둔 주문은 취소합니다\n· 이미 보유한 포지션은 지금 청산하지 않습니다. 처진 알트 숏이 든 것은 손절과 매일 점검으로 끝까지 관리합니다'))void action(halt,'/api/trading/halt-all',{});return}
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
   if(on&&!window.confirm('【수동 주문 패널】을 켤까요? (실계좌)\n· 패널에서 주문할 때마다 실제 자금으로 Gate.io에 주문이 나갑니다 (주문마다 한 번 더 확인)\n· 교차 마진(단방향·양방향 모두), Gate 단타가 들고 있는 종목은 주문하지 않습니다'))return;
   void action(mgBtn,'/api/real/gate/trade/switch',{enabled:on});return;
  }
  const pg=e.target.closest('#livegate [data-gl-page]');
  if(pg&&last){
   const list=gateMergedClosed(Array.isArray(last.closed)?last.closed:[],lastManual,lastNet,lastWeak);
   const maxPage=Math.max(0,Math.ceil(list.length/PAGE_SIZE)-1);
   glPage=Math.min(maxPage,Math.max(0,glPage+Number(pg.dataset.glPage)));
   const el=$('gateLiveClosed');if(el)el.innerHTML=gateClosedTradesHTML(list,{page:glPage});
   return;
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
