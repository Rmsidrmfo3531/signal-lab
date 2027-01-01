// 처진 알트 숏 (Sung 2026-12-23): its own page, badge and switch. Real account only (POST /api/gate/weak/arm|disarm|flatten): what it
// holds, what it closed, when it looks next and at which loss it turns itself off. Its BTC long was taken out on 2026-12-28 (WEAK_BTC_SIDE
// in gate_weak.mjs): it is shown only as long as something of it is left, and in the closed trades.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fin=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
const money=v=>fin(v)?(Number(v)>0?'+':Number(v)<0?'−':'')+'$'+Math.abs(Number(v)).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const usd=(v,d=2)=>fin(v)?'$'+Number(v).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
const pct=v=>fin(v)?`${Number(v)>=0?'+':'−'}${Math.abs(Number(v)).toFixed(2)}%`:'—';
const cls=v=>fin(v)?(Number(v)>0?'paper-profit':Number(v)<0?'paper-loss':''):'';
const px=v=>{if(!fin(v))return '—';const x=Number(v),a=Math.abs(x);return a>=1000?x.toLocaleString('en-US',{maximumFractionDigits:1}):a>=1?String(+x.toFixed(4)):String(+x.toPrecision(4))};
const kst=t=>{if(!fin(t))return '—';const d=new Date(Number(t)+9*3600000);return `${d.getUTCMonth()+1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`};
const name=s=>esc(String(s??'').replace(/USDT$/,''));

export const WEAK_BADGE='<span class="vp-badge weak" title="매일 한 번, 평균선 아래로 많이 처진 알트 10개를 숏 잡음 (단타와 별개)">처진 알트 숏</span>';
export const WEAK_REASON={RANK:'순위 밖 · 매일 점검 정리',STOP:'손절 (+20%)',REST:'BTC 급등 · 쉬기',HEDGE:'숏 금액에 맞춤',LOSS_LIMIT:'손실 한도 정리',FLATTEN:'직접 전부 정리',BY_HAND:'Gate에서 직접 청산',NO_STOP:'손절 주문 실패 정리',NO_HEDGE:'BTC 짝 없음 정리',LATE:'뒤늦은 체결 정리',ALONE:'숏이 모두 끝남',NO_BTC:'BTC 롱 빼기'};
const SKIP={OTHER_POSITION:'다른 포지션 있음',OTHER_ORDER:'다른 주문 있음',SCALP_HOLDS:'단타 보유 중',MARGIN:'증거금 부족',MIN_ORDER:'최소 주문금액이 더 큼',NOT_TRADABLE:'거래 불가',DELISTING_SOON:'상장폐지 예정',COOLING:'손절 뒤 하루 쉼',NOT_FILLED:'체결 안 됨',NO_STOP:'손절 주문 실패'};
const ERROR={WEAK_CANDLES_INCOMPLETE:'4시간봉을 다 읽지 못해 다시 시도합니다',WEAK_ORDER_UNCONFIRMED:'주문 결과를 확인하는 중입니다',WEAK_STILL_CLOSING:'정리하는 중입니다',NETWORK_UNREACHABLE:'Gate 연결이 늦습니다',SAVE_FAILED:'기록 파일을 저장하지 못했습니다',WEAK_MARGIN_MODE:'다른 포지션 때문에 교차 마진으로 바꿀 수 없습니다',WEAK_BTC_TAKEN:'직접 잡은 BTC 롱이 있어 멈췄습니다',WEAK_BTC_READ:'BTC 롱 수량을 다시 확인하는 중입니다',UPDATE_IN_PROGRESS:'업데이트가 끝난 뒤 이어서 합니다'};
const SCALE_KO={.25:'1/4 크기',.5:'1/2 크기',1:'1배 크기'};
/** Largest fall of the study from a peak, in % of the account, at size 1, shorts only with the look at 09:00 KST (2021 to 2026-11,
 * research/weak_short.md). */
const WORST_PCT=52;
export const weakScaleKo=x=>SCALE_KO[x]??x+'배';
/** The size picked on either page, until it is turned on. */
export const weakPick={scale:null};
export const weakScaleSelectHTML=live=>`<select data-weak-scale aria-label="처진 알트 숏 크기">${(live?.scales||[]).map(x=>`<option value="${esc(x)}"${x===(weakPick.scale??live.scale??.25)?' selected':''}>${esc(weakScaleKo(x))}</option>`).join('')}</select>`;

/** One line for 보유 중 on the Gate page: the ten coins have their own page. */
export function weakSummaryCardHTML(live){
 const n=live?.positions?.length??0,h=live?.hedge;
 if(!n&&!h)return '';
 return `<article class="paper-trade live-position gate-weak-card">
 <header><b>숏 ${esc(n)}개${h?' + BTC 롱':''}</b>${WEAK_BADGE}<a class="muted" href="#gateweak">코인별로 보기 ›</a></header>
 <div class="paper-trade-values live-values">
  <span>숏 금액<b>${usd(live.shortUSD,0)}</b></span>
${h?`  <span>BTC 롱 금액<b>${usd(h.notionalUSD,0)}</b></span>\n`:''}  <span>미실현<b class="${cls(live.openNetUSD)}">${money(live.openNetUSD)}</b><small>수수료·펀딩 포함</small></span>
  <span>켠 뒤 손익<b class="${cls(live.sinceArmUSD)}">${money(live.sinceArmUSD)}</b></span>
 </div>
</article>`;
}
const sideKo=d=>d==='SHORT'?'<span class="paper-loss">숏</span>':'<span class="paper-profit">롱</span>';
/** The phone's list and the desktop's table of the same rows, as the other lists of the Gate page. */
const both=(label,head,rows,items)=>`<ul class="copy-list only-mob">${items}</ul><div class="copy-table-scroll" role="region" aria-label="${label}" tabindex="0"><table class="copy-table only-desk"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
function heldHTML(live){
 const list=[...(live.positions||[]),...(live.hedge?[live.hedge]:[])];
 if(!list.length)return '<p class="empty-small">들고 있는 포지션이 없습니다.</p>';
 const of=p=>{const short=p.direction==='SHORT',move=fin(p.mark)&&fin(p.avg)?(short?-1:1)*(p.mark/p.avg-1)*100:null;
  return {short,move,rank:short?fin(p.rank)?`${p.rank+1}위`:'—':'짝',stop:short?`${px(p.stopPrice)}${p.stopOnVenue?'':' <span class="live-warn-text">거는 중</span>'}`:'없음',fund:fin(p.fundingUSD)&&Number(p.fundingUSD)!==0?money(p.fundingUSD):'—'}};
 const rows=list.map(p=>{const x=of(p);return `<tr class="gate-weak-row"><td class="muted">${esc(x.rank)}</td><td><b>${name(p.symbol)}</b> ${sideKo(p.direction)}</td><td class="muted">${kst(p.openedAt)}</td><td class="num">${usd(p.notionalUSD,0)}</td><td class="num">${px(p.avg)}</td><td class="num">${px(p.mark)}</td><td class="num">${x.stop}</td><td class="num">${x.fund}</td><td class="num"><b class="${cls(p.unrealized)}">${money(p.unrealized)}</b> <small class="muted">${pct(x.move)}</small></td></tr>`}).join('');
 const items=list.map(p=>{const x=of(p);return `<li class="gate-weak-row"><span class="muted">${esc(x.rank)}</span><b>${name(p.symbol)}</b>${sideKo(p.direction)}<span>${usd(p.notionalUSD,0)}</span><b class="end ${cls(p.unrealized)}">${money(p.unrealized)} <small class="muted">${pct(x.move)}</small></b><small class="ls-close-entry muted">${px(p.avg)} → ${px(p.mark)}${x.short?` · 손절 ${x.stop}`:' · 숏과 짝'}${x.fund==='—'?'':` · 펀딩 ${x.fund}`} · ${kst(p.openedAt)}부터</small></li>`}).join('');
 return both('처진 알트 숏 보유','<th>약한 순위</th><th>종목</th><th>진입</th><th class="num">금액</th><th class="num">평단</th><th class="num">현재가</th><th class="num">손절가</th><th class="num">펀딩</th><th class="num">미실현</th>',rows,items);
}
function closedHTML(live){
 const list=(live.closed||[]).slice(0,40);
 if(!list.length)return '<p class="empty-small">아직 종료된 거래가 없습니다.</p>';
 const why=t=>esc(WEAK_REASON[t.reason]??t.reason);
 const rows=list.map(t=>`<tr class="gate-weak-row"><td class="muted">${kst(t.openedAt)}</td><td class="muted">${kst(t.closedAt)}</td><td><b>${name(t.symbol)}</b> ${sideKo(t.direction)}</td><td class="num">${usd(t.notionalUSD,0)}</td><td class="num">${px(t.entry)} → ${px(t.exit)}</td><td>${why(t)}</td><td class="num"><b class="${cls(t.netUSD)}">${money(t.netUSD)}</b></td></tr>`).join('');
 const items=list.map(t=>`<li class="gate-weak-row"><b>${name(t.symbol)}</b>${sideKo(t.direction)}<span>${usd(t.notionalUSD,0)}</span><b class="end ${cls(t.netUSD)}">${money(t.netUSD)}</b><small class="ls-close-entry muted">${kst(t.openedAt)} → ${kst(t.closedAt)} · ${px(t.entry)} → ${px(t.exit)} · ${why(t)}</small></li>`).join('');
 return both('처진 알트 숏 종료 거래','<th>진입</th><th>정리</th><th>종목</th><th class="num">금액</th><th class="num">가격</th><th>사유</th><th class="num">손익</th>',rows,items);
}
export function weakLiveHTML(live,{scale=null}={}){
 if(!live)return '<div class="copy-mode live"><p class="empty-small">Gate.io 실계좌가 연결되어 있지 않습니다.</p></div>';
 const on=live.armed===true,pick=on?live.scale:scale??live.scale??.25,eq=on?live.baseUSD:live.equityUSD??live.baseUSD,s=live.stats||{},n=(live.positions||[]).length,R=live.rules||{};
 const state=live.flattening?'<span class="live-warn-text">전부 정리하는 중입니다</span>':!on?(live.stop?`<span class="live-warn-text">손실 한도에 닿아 꺼졌습니다 (${money(live.stop.netUSD)})</span>`:n?`새로 잡지 않습니다 · 들고 있는 숏 ${n}개는 끝까지 관리합니다`:live.resting?`켜면 쉬는 기간이 끝나는 ${kst(live.restUntil)}에 첫 점검을 합니다`:'켜면 다음 4시간봉에 첫 점검을 합니다')
  :live.resting?`<span class="live-warn-text">쉬는 중</span> · 비트코인이 4시간 만에 ${fin(live.restPct)?Number(live.restPct).toFixed(1)+'%':'크게'} 올라 ${kst(live.restUntil)}까지 새로 잡지 않습니다 (고장 아님)`:`다음 점검 ${kst(live.nextAt)} (한국 시간)`;
 const k=live.look,skips=Object.entries((k?.skipped||[]).reduce((o,x)=>(o[x.reason]=(o[x.reason]??0)+1,o),{})).map(([r,c])=>`${esc(SKIP[r]??r)} ${c}개`).join(' · ');
 const days=Object.entries(live.days||{}).sort((a,b)=>a[0]<b[0]?1:-1).slice(0,14).map(([d,v])=>`<span class="copy-chip ${cls(v)}">${esc(d.slice(5))} ${money(v)}</span>`).join(' ');
 const each=fin(eq)?[eq*pick/10*(R.sizeMin??.4),eq*pick/10*(R.sizeMax??1.5)]:null;
 return `<div class="copy-mode live"><span class="copy-chip">처진 알트 숏 · 실계좌</span>
  <div class="copy-switches"><span class="copy-switch">${on?'<b class="copy-state on">● ON</b><button type="button" class="outline-btn small danger-btn" data-weak="disarm">중지</button>':`<b class="copy-state off">○ OFF</b><button type="button" class="outline-btn small" data-weak="arm"${live.flattening?' disabled':''}>시작</button>`}</span></div>
  <p class="muted">${on?`<b>${esc(weakScaleKo(live.scale))}</b>`:`<label>크기 ${weakScaleSelectHTML(live)}</label>`} · ${state}${live.error?` · <span class="live-warn-text">${esc(ERROR[live.error]??'확인 필요: '+live.error)}</span>`:''}${live.accountError?` · <span class="live-warn-text">${esc(live.accountError)}</span>`:''}</p>
  ${n||live.hedge?`<button type="button" class="ghost small" data-weak="flatten"${live.flattening?' disabled':''}>지금 전부 정리하고 끄기</button>`:''}<span class="copy-msg" data-weak-msg role="status"></span></div>
 <div class="paper-metrics live-metrics tn-metrics">
  <div><span>켠 뒤 손익 (실현+미실현)</span><strong class="${cls(live.sinceArmUSD)}">${money(live.sinceArmUSD)}</strong><small>수수료·펀딩 포함</small></div>
  <div><span>자동 정지 한도</span><strong>${on||n||live.hedge?'−'+usd(live.limitUSD,0):fin(eq)?'−'+usd(eq*pick*(live.stopLimitPct??12)/100,0):'—'}</strong><small>닿으면 전부 정리하고 꺼짐</small></div>
  <div><span>숏 금액</span><strong>${usd(live.shortUSD,0)}</strong><small>숏 ${esc(n)}개 · 미실현 ${money(live.openNetUSD)}${live.hedge?` · 남은 BTC 롱 ${usd(live.hedge.notionalUSD,0)}`:''}</small></div>
  <div><span>코인 1개 금액</span><strong>${each?`${usd(each[0],0)}~${usd(each[1],0)}`:'—'}</strong><small>시장이 거칠수록 작게 · 새 숏은 교차 10배</small></div>
  <div><span>끝난 숏</span><strong>${esc(s.trades??0)}건</strong><small>승률 ${fin(s.winPct)?Number(s.winPct).toFixed(1)+'%':'—'} · 숏 ${money(s.shortNet)}${Number(s.btcNet)?` · 예전 BTC 롱 ${money(s.btcNet)}`:''}</small></div>
  <div><span>누적 실현 손익</span><strong class="${cls(s.net)}">${money(s.net)}</strong><small>수수료 ${usd(s.fees)} · 펀딩 ${money(s.funding)}</small></div></div>
 ${k?`<div class="copy-mode tn-budget gp-scanline" role="status">마지막 점검 ${kst(k.at)} · 새 숏 ${esc((k.taken||[]).length)}개 · 정리 ${esc(k.out??0)}개${skips?` · 건너뜀: ${skips}`:''}</div>`:''}
 <div class="paper-section"><h4>보유 중 <small>숏 ${esc(n)}개${live.hedge?' + BTC 롱':''}</small></h4>${heldHTML(live)}</div>
 ${days?`<div class="paper-section"><h4>날짜별 손익 <small>한국 시간 · 실현·수수료·펀딩</small></h4><div>${days}</div></div>`:''}
 <div class="paper-section"><h4>종료된 거래 <small>최근 ${Math.min(40,(live.closed||[]).length)}건 · 수수료·펀딩 포함</small></h4>${closedHTML(live)}</div>`;
}
/** What it asks before the switch goes over. */
export function weakAskText(action,live){
 const size=weakPick.scale??live?.scale??.25,eq=live?.equityUSD??live?.baseUSD,R=live?.rules??{},won=fin(eq),lim=live?.stopLimitPct??12;
 return {arm:`【처진 알트 숏】을 ${weakScaleKo(size)}로 켤까요? (실계좌)\n· ${live?.resting?`지금은 비트코인이 크게 오른 뒤라 쉬는 중입니다. ${kst(live.restUntil)}에 첫 점검`:'다음 4시간봉에 첫 점검'}, 그 뒤로 매일 아침 9시쯤 점검합니다\n· 거래대금 상위 100개 중 평균선 아래로 가장 많이 처진 10개를 바로 체결되는 주문(가격 제한 1%)으로 숏 잡습니다. BTC는 잡지 않습니다\n· 코인 1개 = 계좌의 ${(size*10*(R.sizeMin??.4)).toFixed(1)}~${(size*10*(R.sizeMax??1.5)).toFixed(1)}%${won?` (약 $${(eq*size/10*(R.sizeMin??.4)).toFixed(0)}~$${(eq*size/10*(R.sizeMax??1.5)).toFixed(0)})`:''}, 들고 있을 때 숏 합계는 보통 계좌의 약 ${(size*60).toFixed(0)}%(많으면 ${(size*120).toFixed(0)}%)\n· 새로 숏 잡는 코인의 배율은 모두 교차 10배로 맞춥니다\n· 코인마다 +${R.stopPct??20}% 손절 주문을 Gate에 걸고, BTC가 급등하면 전부 정리하고 48시간 쉽니다\n· 켠 뒤 손실이 계좌의 ${(size*lim).toFixed(1)}%${won?`(약 $${(eq*size*lim/100).toFixed(0)})`:''}에 닿으면 전부 정리하고 꺼집니다\n· 숏만 들기 때문에 알트가 함께 오르면 그대로 손실입니다\n· 과거 시험(2021~2026-11)에서 가장 나빴을 때 이 크기로 계좌의 약 ${(size*WORST_PCT).toFixed(0)}%를 잃었습니다. 과거 결과가 앞으로를 보장하지 않습니다`,
  disarm:'【처진 알트 숏】을 끌까요?\n· 새 숏은 잡지 않습니다\n· 들고 있는 숏은 손절·매일 점검·손실 한도로 끝까지 관리합니다\n· 지금 바로 정리하려면 "지금 전부 정리하고 끄기"를 누르세요',
  flatten:`【처진 알트 숏】을 끄고, 이 전략의 숏${live?.hedge?'과 BTC 롱':''}을 지금 시장가로 모두 정리할까요?`}[action];
}
/** Asks, then turns it on / off / flat. Returns null when done, 'CANCELLED', or what went wrong in words. */
export async function weakAction(action,live){
 if(!confirm(weakAskText(action,live)))return 'CANCELLED';
 const size=weakPick.scale??live?.scale??.25;
 try{
  const r=await fetch('/api/gate/weak/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(action==='arm'?{scale:size,confirm:'GATE_WEAK_ARM'}:action==='flatten'?{confirm:'GATE_WEAK_FLATTEN'}:{})});
  const d=await r.json().catch(()=>({}));return !r.ok||!d.ok?d.message||d.error||'HTTP_'+r.status:null;
 }catch{return '연결이 끊겼습니다. 잠시 뒤 상태를 다시 확인해 주세요'}
}

if(typeof document!=='undefined'&&document.getElementById('gateWeakRoot')){
 const $=id=>document.getElementById(id);
 let last=null,busy=false,acting=false;
 const visible=()=>location.hash==='#gateweak'&&!document.hidden;
 const draw=()=>{
  if(!last)return;
  const el=$('gateWeakLive');
  if(!el.contains(document.activeElement)){const msg=el.querySelector('[data-weak-msg]')?.textContent??'';el.innerHTML=weakLiveHTML(last.live,{scale:weakPick.scale});const m=el.querySelector('[data-weak-msg]');if(m)m.textContent=msg}
  if($('navWeakMode'))$('navWeakMode').textContent=last.live?.armed?'ON':'OFF';
 };
 const say=text=>{const m=$('gateWeakLive').querySelector('[data-weak-msg]');if(m)m.textContent=text};
 async function load(){
  if(busy||acting)return;busy=true;
  try{const r=await fetch('/api/gate/weak',{cache:'no-store',signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error('HTTP_'+r.status);last=await r.json();draw()}
  catch{if(!last)$('gateWeakLive').innerHTML='<p class="empty-small">처진 알트 숏 상태를 불러오지 못했습니다. 자동으로 다시 시도합니다.</p>'}
  finally{busy=false}
 }
 $('gateWeakRoot').addEventListener('change',e=>{if(e.target.matches('[data-weak-scale]')){weakPick.scale=Number(e.target.value);e.target.blur();draw()}});
 $('gateWeakRoot').addEventListener('click',async e=>{
  const b=e.target.closest('[data-weak]');if(!b||acting)return;
  acting=true;b.disabled=true;say('');
  const error=await weakAction(b.dataset.weak,last?.live);
  acting=false;b.disabled=false;b.blur();
  if(error==='CANCELLED')return;
  await load();
  if(error)say('실패: '+error);
 });
 void load();
 setInterval(()=>{if(visible())void load()},5000);
 setInterval(()=>{if(!visible()&&!document.hidden)void load()},60000);
 window.addEventListener('hashchange',()=>{if(visible())void load()});
}
