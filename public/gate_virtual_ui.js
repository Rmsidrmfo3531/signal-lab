// 가상 - Gate (user 2026-12-14 "칸도 따로 만들어줘 테스트넷-bingx 밑에", "안의 UI는 테스트넷 bingx와 똑같이"): the Gate paper
// account on its own page, laid out as the 테스트넷 - BingX page (손익 요약, 보유 중, 일별 손익, 종료된 거래, 설명), read only from
// /api/gate/paper. It shows no real-account figure and has no order or switch button.
// Sung 2026-12-14 "이런식으로 ui 해줘야지" (the 테스트넷 - BingX screen): summary tiles in the testnet order, a limit line and a
// 5m scan line, 보유 중, then 종료된 거래 as the testnet table (시작·종료·구분·종목·방향·보유·배율·증거금·추매·사유·손익,
// 10 per page) with the daily P&L calendar small on its left ("왼쪽에 조그맣게 … 종료된 거래를 바로 오른쪽에").
// Sung 2026-12-14 "이런식으로 보유중인 것도 자세하게 알려줘야지" (the testnet 보유 중 card): each paper position is the testnet
// scalp card (첫 진입가·평균 진입가·현재가·수량·미실현·증거금·실현·추매·익절·다음 추매·진입 이유) plus the last line, and its 전량 청산
// closes the PAPER position only (/api/gate/paper/close; never the testnet or the real-account close).
import {bindSlotPair} from './gate_slot_pair_ui.js';
import {pnlCalendarHTML,scalpPositionCardHTML,pnlSplitSmallHTML} from './live_control.js';
import {reasonHTML,skipRowHTML,bindReasonTips} from './scalp_reasons.js';

const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fin=v=>v!==null&&v!==''&&Number.isFinite(Number(v));
const money=v=>!fin(v)?'—':`${Number(v)>=0?'+':'−'}$${Math.abs(Number(v)).toFixed(2)}`;
const usd=v=>!fin(v)?'—':`$${Number(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
const won=v=>!fin(v)?'—':`${Number(v)<0?'−':''}₩${Math.abs(Math.round(Number(v))).toLocaleString('ko-KR')}`;
const wonSigned=v=>!fin(v)?'—':`${Number(v)>=0?'+':'−'}₩${Math.abs(Math.round(Number(v))).toLocaleString('ko-KR')}`;
const cls=v=>!fin(v)?'':Number(v)>0?'paper-profit':Number(v)<0?'paper-loss':'';
const side=d=>d==='LONG'?'<span class="paper-long">롱</span>':d==='SHORT'?'<span class="paper-short">숏</span>':esc(d);
const kst=t=>fin(t)?new Date(Number(t)+9*3600000).toISOString().slice(5,16).replace('T',' '):'—';
const kstDay=t=>new Date(Number(t)+9*3600000).toISOString().slice(0,10);
const REASON_KO={TP_BELOW_MIN_REMAINDER:'최소 수량 미달 · 전량 익절',TP:'익절',RUNNER_TRAIL:'러너 트레일링',RUNNER_BREAKEVEN:'러너 본전',RUNNER_TIME:'러너 시간 종료',RUNNER_MAX_HOLD:'최대 보유 시간',
 MAX_HOLD:'최대 보유 시간',FINAL_LINE:'최종 손절선',EMERGENCY_ROE_STOP:'비상 손절',MANUAL_CLOSE:'수동 전량 청산',OPEN:'보유 중'};
const ERROR_KO={FX_UNAVAILABLE:'환율을 읽지 못해 시작을 기다리는 중'};

/** The sidebar badge. */
export function paperNavBadge(s){return !s||!s.enabled?'OFF':s.startedAt?'가상':'대기'}

/** 손익 요약: the same tiles as 테스트넷 손익 요약, in dollars with the won figure under it. */
export function paperSummaryHTML(s,{now=Date.now()}={}){
 const r=s?.result;
 if(!s?.startedAt)return `<div><span>시작 잔고</span><strong>${won(s?.capitalKRW??10000000)}</strong><small>${esc(ERROR_KO[s?.error]||'시작 준비 중')}</small></div>`;
 const today=kstDay(now);
 const rec=Array.isArray(r?.recent)?r.recent:[];
 const todays=rec.filter(t=>fin(t.exitAt)&&kstDay(t.exitAt)===today);
 const todayCount=r?.todayTotals?.trades??todays.length;
 const tw=r?.todayTotals?.wins??todays.filter(t=>t.pnlUSD>0).length;
 const tNet=r?.todayTotals?.netUSD??todays.reduce((a,t)=>a+(Number(t.pnlUSD)||0),0);
 // Start: the rate that fixed ₩10,000,000 in dollars. Now: the latest rate every won figure on the page uses.
 const fx=s.fx?`시작 환율 1달러 ${Number(s.fx.rate).toLocaleString('ko-KR')}원`:'';
 const lf=s.fxLive??s.fx,fxNow=lf?`1달러 ${Number(lf.rate).toLocaleString('ko-KR')}원 · ${esc(lf.source)} · ${esc(kst(lf.at))} 기준${s.fxLive?(['open.er-api.com','frankfurter.app'].includes(lf.source)?' (하루 1번 바뀌는 기준 환율)':''):' (시작 환율)'}`:'';
 const pf=fin(r?.profitFactor)?Number(r.profitFactor).toFixed(2):r?.wins?'∞':'—';
 const trades=Number(r?.trades)||0,realUSD=fin(r?.realizedUSD)?Number(r.realizedUSD):null;
 const realKRW=fin(r?.realizedKRW)?Number(r.realizedKRW):(realUSD!==null&&fin(lf?.rate)?realUSD*Number(lf.rate):null);
 const closedUSD=fin(r?.closedNetUSD)?Number(r.closedNetUSD):realUSD;
 const avgTradeUSD=trades>0&&closedUSD!==null?closedUSD/trades:null;
 const avgTradeKRW=s?.comparison&&fin(avgTradeUSD)?avgTradeUSD*lf.rate:trades>0&&realKRW!==null?realKRW/trades:null;
 let avgSplit='';
 if(trades>0&&rec.length>=trades){
  const wRows=rec.filter(t=>Number(t.pnlUSD)>0),lRows=rec.filter(t=>Number(t.pnlUSD)<0);
  const bits=[];
  if(wRows.length)bits.push(`익절 ${money(wRows.reduce((a,t)=>a+Number(t.pnlUSD),0)/wRows.length)}`);
  if(lRows.length)bits.push(`손절 ${money(lRows.reduce((a,t)=>a+Number(t.pnlUSD),0)/lRows.length)}`);
  avgSplit=bits.join(' · ');
 }
 const kstDayNum=t=>Math.floor((Number(t)+9*3600000)/86400000);
 const dayCount=s?.comparison?Math.max(1,kstDayNum(now)-kstDayNum(s.startedAt)+1):Array.isArray(r?.days)&&r.days.length?r.days.length:(trades>0&&fin(s.startedAt)?Math.max(1,kstDayNum(now)-kstDayNum(s.startedAt)+1):0);
 const avgDayUSD=dayCount>0&&realUSD!==null?realUSD/dayCount:null;
 const avgDayKRW=dayCount>0&&realKRW!==null?realKRW/dayCount:null;
 const avgTradeSub=[avgTradeKRW!==null?wonSigned(avgTradeKRW):'',avgSplit].filter(Boolean).join(' · ');
 const avgDaySub=[avgDayKRW!==null?wonSigned(avgDayKRW):'',dayCount>0?`${dayCount}일 기준`:''].filter(Boolean).join(' · ');
 return `<div><span>누적 실현 손익 (수수료 반영)</span><strong class="${cls(r?.realizedUSD)}">${r?money(r.realizedUSD):'—'}</strong><small>${r&&fin(r.realizedKRW)?wonSigned(r.realizedKRW):''}</small></div>
 <div><span>미실현 손익 합계</span><strong class="${cls(r?.unrealizedUSD)}">${r?money(r.unrealizedUSD):'—'}</strong><small>보유 ${esc(r?.positions?.length??0)}건</small></div>
 <div><span>총 손익 (실현+미실현)</span><strong class="${cls(r?.pnlUSD)}">${r?money(r.pnlUSD):'—'}</strong><small>${r?`${wonSigned(r.pnlKRW)} · ${fin(r.pnlPct)?(r.pnlPct>=0?'+':'')+Number(r.pnlPct).toFixed(2)+'%':''}`:''}</small></div>
 <div><span>오늘 매매 (KST 00~24시)</span><strong>${esc(todayCount)}건</strong><small>${tw}승 ${todayCount-tw}패${todayCount||tNet?` · <b class="${cls(tNet)}">${money(tNet)}</b>`:''}</small></div>
 <div><span>거래</span><strong>${esc(r?.trades??0)}건</strong><small>${esc(r?.wins??0)}승 ${esc((r?.trades??0)-(r?.wins??0))}패</small></div>
 <div><span>승률</span><strong>${fin(r?.winRate)?Number(r.winRate).toFixed(1)+'%':'—'}</strong></div>
 <div><span>PF</span><strong>${pf}</strong></div>
 <div><span>건당 평균 손익</span><strong class="${cls(avgTradeUSD)}">${money(avgTradeUSD)}</strong><small>${avgTradeSub}</small></div>
 <div><span>일 평균 손익</span><strong class="${cls(avgDayUSD)}">${money(avgDayUSD)}</strong><small>${avgDaySub}</small></div>
 <div><span>시작 잔고</span><strong>${won(s.capitalKRW)}</strong><small>${usd(s.capitalUSD)} · ${fx}</small></div>
 <div><span>현재 잔고 (가상)</span><strong>${r?usd(r.equityUSD):'—'}</strong><small>${r?won(r.equityKRW):'계산 중'}</small></div>
 <div><span>진입 크기 기준 (${r?.compound===false?'고정':'복리'})</span><strong>${r&&fin(r.sizingUSD)?usd(r.sizingUSD):'—'}</strong><small>${s.comparison?'보유 손익 포함 순자산':r?.compound===false?'시작 잔고 고정':'시작 잔고 + 실현 손익'}</small></div>
 <div><span>원화 환율 (${s.comparison?'시작 시 고정':'실시간'})</span><strong>${lf?Number(lf.rate).toLocaleString('ko-KR')+'원':'—'}</strong><small>${fxNow}</small></div>
 <div><span>최대 낙폭</span><strong class="${cls(r?.maxDrawdownUSD)}">${fin(r?.maxDrawdownPct)?Number(r.maxDrawdownPct).toFixed(2)+'%':'—'}</strong><small>${s.comparison?'보유 손익 포함':r?money(r.maxDrawdownUSD):''}</small></div>`;
}

function cardHTML(t,{open=false}={}){
 const grade=t.grade?`<span class="vp-badge tn-scalp-score">${fin(t.score)?esc(t.score)+'점 ':''}${esc(t.grade)}급</span>`:'';
 return `<article class="paper-trade ${open?'live-position tn-scalp-card':'live-closed'}">
 <header><b>${esc(t.symbol)}</b>${side(t.direction)}${grade}<span>${fin(t.leverage)?esc(t.leverage)+'배 교차':''} · Gate 가상</span><span>${esc(REASON_KO[t.reason]||t.reason)}</span></header>
 <div class="paper-trade-values${open?' live-values':''}">
  <span>${open?'진입':'진입 → 종료'}<b>${esc(kst(t.at))}${open?'':' → '+esc(kst(t.exitAt))}</b></span>
  <span>추매<b>${esc(t.steps)}</b></span>
  <span>증거금<b>${usd(t.marginUSD)}</b></span>
  <span>${open?'미실현 손익':'실현 손익 (수수료 반영)'}<b class="${cls(t.pnlUSD)}">${money(t.pnlUSD)}</b><small>${wonSigned(t.pnlKRW)} · 수수료 ${usd(t.feeUSD)}${fin(t.fundingUSD)&&Number(t.fundingUSD)!==0?' · 펀딩 '+usd(t.fundingUSD):''}</small></span>
 </div>
</article>`;
}

/** One open paper position as the testnet 보유 중 card (scalpPositionCardHTML, no testnet close button) with a paper-only 전량 청산. */
export function paperOpenCardHTML(t,{busy=false,readOnly=false}={}){
 if(!fin(t.averageEntryPrice))return cardHTML(t,{open:true});
 const p={symbol:t.symbol,direction:t.direction,kind:t.kind,trigger:'SCAN',leverage:t.leverage,management:'TRADER_LADDER',status:'OPEN',size:t.quantity,
  evidence:t.evidence,scalpScore:t.scalpScore||(fin(t.score)?{score:t.score,grade:t.grade}:null),
  holdCap:fin(t.holdCapAt)?{at:t.holdCapAt,kind:t.holdCapKind,ruleMin:t.holdCapRuleMin}:null,
  ladderView:{of:t.stepsPlanned,tpPrice:t.tpPrice,tpNetPct:t.tpNetPct,nextAdd:fin(t.nextAddPrice)?{price:t.nextAddPrice,...(t.nextAddZone?{zone:t.nextAddZone}:{})}:null,
   runner:t.runner?{bePrice:t.runner.bePrice,peakPrice:t.runner.peakPrice,trailPct:t.runner.trailPct}:null,
   finalLinePrice:t.linePrice,finalLineRoePct:t.lineRoePct,addWaitUntil:t.addWaitUntil??null},
  details:{firstEntryPrice:t.firstEntryPrice,averageEntryPrice:t.averageEntryPrice,currentPrice:t.currentPrice,currentPriceSource:readOnly?'VENUE_BOOK':fin(t.liveAt)?'PAPER_LIVE':'PAPER_BAR',
   asset:String(t.symbol||'').replace(/USDT$/,''),quantity:{base:t.quantity},
   unrealized:fin(t.unrealizedUSD)?{usd:t.unrealizedUSD,pct:t.unrealizedPct,source:'PAPER'}:null,
   margin:fin(t.openMarginUSD)?{usd:t.openMarginUSD,source:'PAPER'}:null,
   realizedOpen:fin(t.realizedOpenUSD)?{usd:t.realizedOpenUSD,source:'PAPER'}:null,
   adds:{filled:Math.max(0,(Number(t.filled)||1)-1),max:Math.max(0,(Number(t.stepsPlanned)||1)-1)}}};
 const card=scalpPositionCardHTML(p,{allowClose:false,venueLabel:'Gate 가상',footer:false});
 const pending=fin(t.closeRequestedAt);
 const cross=t.liveCross&&CROSS_KO[t.liveCross]?`<p class="live-line live-warn-text gp-cross">${esc(crossText(t))}</p>`:'';
 const action=readOnly?'':`<button type="button" class="outline-btn small danger-btn" data-gate-paper-close="${esc(t.key)}" data-symbol="${esc(t.symbol)}" data-direction="${esc(t.direction)}"${pending||busy?' disabled':''}>${pending?'청산 예약됨 · 다음 5초 확인':busy?'청산 요청 중…':'전량 청산'}</button>`;
 const status=t.quotePending?'<small class="live-warn-text">호가 확인 대기</small>':'';
 const btn=`${cross}<div class="tn-close-actions gp-foot"><small class="muted">진입 ${esc(when(t.at))} · ${esc(held(t.at,Date.now()))}째${fin(t.feeUSD)?` · 수수료 ${usd(t.feeUSD)}`:''}</small>${status}${action}</div>`;
 return card.replace(/\s*<\/article>\s*$/,`\n ${btn}\n </article>`);
}

/**
 * 실시간 시세 (Sung 2026-12-14 "최대한 실시간으로 보유 중인 포지션에 대한 정보를 실시간으로 받았으면 해"): the paper result with each
 * open position's 현재가 and 미실현 손익 at the Gate live mark (/api/gate/paper/live), and the 미실현·총 손익·현재 잔고 tiles moved by the
 * same difference. Fills, exits and the levels (익절, 다음 추매, 마지막 선) stay the 5m replay's; a price already past one is flagged
 * until the next 5m bar decides it. A mark older than 15 s, or none, leaves the replay's figure.
 */
export function applyLiveMarks(result,live,{krwPerUsd=null,now=Date.now()}={}){
 if(!result||!Array.isArray(result.positions)||!live?.marks)return result;
 let delta=0,n=0;
 const positions=result.positions.map(p=>{
  const m=live.marks[p.symbol],px=Number(m?.mark)||Number(m?.last);
  if(!(px>0)||!(now-Number(m.at)<=15000)||!fin(p.averageEntryPrice)||!fin(p.quantity))return p;
  const dir=p.direction==='SHORT'?-1:1,u=dir*(px-Number(p.averageEntryPrice))*Number(p.quantity);
  const was=fin(p.unrealizedUSD)?Number(p.unrealizedUSD):u;delta+=u-was;n++;
  const past=(v,q=px)=>fin(v)&&dir*(q-Number(v));
  // tradeFills (since 2026-12-25): the take profit is reached at the last traded price, as the replay decides it.
  const tpAt=past(p.tpPrice,p.tradeFills&&Number(m?.last)>0?Number(m.last):px);
  const cross=p.runner?null:past(p.linePrice)!==false&&past(p.linePrice)<=0?'LINE':tpAt!==false&&tpAt>=0?'TP':past(p.nextAddPrice)!==false&&past(p.nextAddPrice)<=0?'ADD':null;
  const r2=v=>+v.toFixed(2);
  return {...p,currentPrice:px,liveAt:Number(m.at),unrealizedUSD:r2(u),unrealizedPct:fin(p.openMarginUSD)&&p.openMarginUSD>0?r2(u/p.openMarginUSD*100):p.unrealizedPct,
   pnlUSD:fin(p.pnlUSD)?r2(Number(p.pnlUSD)+u-was):p.pnlUSD,liveCross:cross};
 });
 if(!n)return result;
 const r2=v=>fin(v)?+(Number(v)+delta).toFixed(2):v,k=v=>fin(v)&&fin(krwPerUsd)?Math.round(Number(v)+delta*krwPerUsd):v;
 return {...result,positions,live:{n,at:live.at},unrealizedUSD:r2(result.unrealizedUSD),pnlUSD:r2(result.pnlUSD),equityUSD:r2(result.equityUSD),
  pnlKRW:k(result.pnlKRW),equityKRW:k(result.equityKRW),pnlPct:fin(result.pnlPct)&&fin(result.capitalUSD)&&result.capitalUSD>0?+(Number(result.pnlPct)+delta/result.capitalUSD*100).toFixed(2):result.pnlPct};
}
const CROSS_KO={TP:'현재가가 익절가에 닿음 · 5초 안에 반영',ADD:'현재가가 다음 추매가에 닿음 · 5초 안에 반영',LINE:'현재가가 마지막 선에 닿음 · 5초 안에 반영'};
// Sung 2026-12-16 "가상 매매에 이런 메시지가 뜨는데 왜 바로 반영을 안해?": an add held by a strong adverse 5m candle (the
// real account's rule: body over 65% and range 0.5% or more against the position) says so, with its 30-second retry.
export function crossText(t,now=Date.now()){
 if(t?.liveCross==='ADD'&&fin(t.addWaitUntil)&&Number(t.addWaitUntil)>now-6000)
  return '현재가가 다음 추매가에 닿음 · 5분봉이 반대로 강하게 움직이는 중이라 추매 대기 (실계좌와 같은 규칙) · 5초마다 다시 확인';
 return CROSS_KO[t?.liveCross]||'';
}

const PAGE_SIZE=10;
let gpPage=0,lastStatus=null,lastLive=null;
const LIVE_MS=2000;
const closeBusy=new Set();
const when=t=>fin(t)?new Date(Number(t)).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}):'—';
// 남은 시간 (Sung 2026-12-15 "차라리 남은 시간을 표시 하면 좋겠따 07:27 이런식으로"): as gate_paper_alerts paperHoldText, on the page's clock.
export function holdLine(t,now=Date.now()){
 const capAt=Number(t?.holdCapAt);
 if(!(capAt>0))return null;
 const m=Math.max(0,Math.floor((capAt-now)/60000)),hhmm=`${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`;
 const dur=x=>{x=Math.round(x);const h=Math.floor(x/60),r=x%60;return h?(r?`${h}시간 ${r}분`:`${h}시간`):`${r}분`};
 const rule=Number(t.holdCapRuleMin)>0?dur(t.holdCapRuleMin):null;
 const why=t.holdCapKind==='FULL_STEP'&&rule?` (마지막 추매 후 ${rule})`:t.holdCapKind==='RUNNER'&&rule?` (익절 후 남은 물량 ${rule})`:'';
 return `남은 시간 ${hhmm}${why}`;
}
const held=(a,b)=>{const m=(b-a)/60000;return !(m>=0)?'—':m<90?Math.max(1,Math.round(m))+'분':m<48*60?(+(m/60).toFixed(1))+'시간':(+(m/1440).toFixed(1))+'일'};
const GRADES=['S','A+','A','B+','B'];
const scoreBadge=t=>{if(!fin(t.score)&&!t.grade)return '';const g=t.grade||'';const gc=GRADES.includes(g)?' grade-'+g.toLowerCase().replace('+','-plus'):'';
 return `<span class="vp-badge tn-scalp-score${gc}">${fin(t.score)?esc(t.score)+'점':''}${g?`${fin(t.score)?' ':''}${esc(g)}급`:''}</span>`};
const addsCell=t=>{const a=fin(t.adds)?Number(t.adds):null;return a===null?'—':a>0?`<b>${a}회</b>`:'<span class="muted">0회</span>'};
const reasonText=t=>esc(REASON_KO[t.reason]||t.reason||'');
/** The combination in force by itself, since its switch (Sung 2026-12-25): the totals above also hold the trades of the rules before it. */
export function paperComboHTML(r){
 const c=r?.combo,x=c?.since;if(!x||!fin(c.from))return '';
 const n=x.trades,both=v=>`<b class="${cls(v.usd)}">${money(v.usd)}</b> (${wonSigned(v.krw)})`;
 return `<div class="copy-mode tn-budget gp-since" role="status"><b>새 조건 성적</b> · ${esc(when(c.from))}부터 들어간 거래만 · 종료 <b>${esc(n)}건</b>${n?` (${esc(x.wins)}승 ${esc(n-x.wins)}패 · 승률 ${(100*x.wins/n).toFixed(1)}%)`:''} · 실현 ${both({usd:x.realizedUSD,krw:x.realizedKRW})} · 보유 <b>${esc(x.open)}개</b>${x.open?` · 미실현 ${both({usd:x.unrealizedUSD,krw:x.unrealizedKRW})}`:''}${r.gone?` · <b class="paper-loss">❗ ${esc(when(r.gone.at))}에 계좌가 바닥났습니다. 실계좌였다면 이때 전부 강제 청산되어 끝났습니다. 이 뒤 성적은 참고만 하세요</b>`:''}</div>`;
}
const paperSplit=t=>pnlSplitSmallHTML(fin(t.partialUSD)&&fin(t.runnerUSD)?{partialUSD:t.partialUSD,runnerUSD:t.runnerUSD,runnerKind:t.reason}:null);
const pnlCell=t=>`<b class="${cls(t.pnlUSD)}">${money(t.pnlUSD)}</b><small class="gp-won">${wonSigned(t.pnlKRW)}</small>${paperSplit(t)}`;
const feeNote=t=>`<small class="ls-close-entry">수수료 ${usd(t.feeUSD)}${fin(t.fundingUSD)&&Number(t.fundingUSD)!==0?' · 펀딩 '+usd(t.fundingUSD):''}${t.steps?` · ${esc(t.steps)}단계`:''}</small>`;

/** 종료된 거래: the 테스트넷 - BingX table (desktop) and list (phone), 10 per page, no delete button. */
export function paperClosedHTML(closed,{page=gpPage}={}){
 if(!closed.length)return '<p class="empty-small">아직 종료된 가상 거래가 없습니다.</p>';
 const pages=Math.max(1,Math.ceil(closed.length/PAGE_SIZE)),p=Math.min(Math.max(0,page|0),pages-1),shown=closed.slice(p*PAGE_SIZE,p*PAGE_SIZE+PAGE_SIZE);
 // User 2026-12-17: virtual Gate is scalp-only, so omit the redundant 단타·급변 badge and show only the score badge.
 const tag=t=>scoreBadge(t);
 const table=`<div class="copy-table-scroll" role="region" aria-label="가상 Gate 종료 거래" tabindex="0"><table class="copy-table only-desk"><thead><tr><th>시작</th><th>종료</th><th>구분</th><th>종목</th><th>방향</th><th>보유</th><th>배율</th><th class="num">증거금</th><th class="num">추매</th><th>사유</th><th class="num">손익</th></tr></thead><tbody>${shown.map(t=>`<tr class="tn-scalp"><td class="muted">${when(t.at)}</td><td class="muted">${when(t.exitAt)}</td><td>${tag(t)||'<span class="muted">—</span>'}</td><td><b>${esc(t.symbol)}</b></td><td>${side(t.direction)}</td><td class="muted">${held(t.at,t.exitAt)}</td><td>${fin(t.leverage)?esc(t.leverage)+'배':'—'}</td><td class="num">${usd(t.marginUSD)}</td><td class="num">${addsCell(t)}</td><td class="tn-reason">${reasonText(t)}${feeNote(t)}</td><td class="num">${pnlCell(t)}</td></tr>`).join('')}</tbody></table></div>`;
 const list=`<ul class="copy-list only-mob">${shown.map(t=>`<li class="tn-scalp"><span class="muted">${when(t.at)} → ${when(t.exitAt)}</span><b>${esc(t.symbol)}</b>${tag(t)}${side(t.direction)}<span>${reasonText(t)}</span><span class="muted">${held(t.at,t.exitAt)}</span><span>${fin(t.leverage)?esc(t.leverage)+'배':'—'}</span><span>추매 ${fin(t.adds)?esc(t.adds):'—'}회</span><small>증거금 ${usd(t.marginUSD)}</small><b class="${cls(t.pnlUSD)} end">${money(t.pnlUSD)}</b>${paperSplit(t)}</li>`).join('')}</ul>`;
 const pager=pages>1?`<div class="copy-pager"><button type="button" class="outline-btn small" data-gp-page="-1"${p===0?' disabled':''}>‹ 이전</button><span class="muted">총 ${closed.length}건 · ${p+1} / ${pages}쪽</span><button type="button" class="outline-btn small" data-gp-page="1"${p>=pages-1?' disabled':''}>다음 ›</button></div>`:'';
 return list+table+pager;
}

/** 보유 중 (its own box so the live marks redraw only it). */
export function paperOpenHTML(r,{readOnly=false}={}){
 const pos=r?.positions||[],lv=r?.live;
 const liveNote=pos.length?(readOnly?'<span class="gp-live">공개 호가 기준 · 15초마다 점검</span>':lv?`<span class="gp-live on">● 실시간 시세 · ${LIVE_MS/1000}초마다 · ${esc(new Date(Number(lv.at)).toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul',hour12:false}))}</span>`:'<span class="gp-live">실시간 시세 대기 · 5분봉 기준 값</span>'):'';
 return `<h4>보유 중 <small>${esc(pos.length)}개 · 가상</small> ${liveNote}</h4><div class="paper-grid live-grid">${pos.length?pos.map(t=>paperOpenCardHTML(t,{busy:closeBusy.has(t.key),readOnly})).join(''):'<p class="empty-small">보유 중인 가상 포지션이 없습니다. 단타 진입을 기다리는 중입니다.</p>'}</div>`;
}

/** 가상 매매 진입 실패·건너뜀 사유 요약 및 최근 종목 목록 (사유 클릭 시 설명 툴팁). */
export function paperSkipsHTML(r){
 const S={...(fin(r?.dayStopPct)?{dailyRealizedLossPct:Number(r.dayStopPct)}:{}),...(fin(r?.combo?.minFreePct)?{minFreeAccountMarginPct:Number(r.combo.minFreePct)}:{}),...(fin(r?.combo?.shortMinMovePct)?{shortMinMovePct:Number(r.combo.shortMinMovePct)}:{})};
 const counts=Array.isArray(r?.skipCounts)
  ?r.skipCounts.filter(c=>c&&Number(c.count)>0).slice(0,8)
  :Object.entries(r?.skipped||{}).filter(([,n])=>Number(n)>0).map(([reason,count])=>({reason,count:Number(count)})).sort((a,b)=>b.count-a.count).slice(0,8);
 const skips=Array.isArray(r?.skips)?r.skips.slice(0,15):[];
 const pills=counts.length?`<p class="copy-rules">${counts.map(c=>`${reasonHTML(c.reason,S)} ${esc(c.count)}회`).join(' · ')}</p>`:'';
 const list=skips.length?`<ul class="copy-list rz-list">${skips.map(x=>skipRowHTML(x,S,when)).join('')}</ul>`:'<p class="empty-small">최근 진입 실패·건너뛴 종목이 없습니다.</p>';
 return `<h4>진입 실패·건너뜀 <small>최근 ${esc(skips.length)}건 · 사유를 누르면 설명</small></h4>${pills}${list}`;
}

function paperLimitHTML(s,now=Date.now()){
 const r=s?.result;
 // 하루 손실 한도 line (the testnet 공동 한도 line), the real account's way (Sung 2026-12-16 "실계좌처럼 맞춰"): today's closed loss
 // against 10% of the day's highest paper balance, as the replay decides it (result.dayLimit); older results fall back to the start capital.
 const today=kstDay(now),dl=r?.dayLimit&&r.dayLimit.day===today?r.dayLimit:null,todayPnl=(r?.days||[]).find(d=>d.day===today)?.pnlUSD;
 const stopPct=fin(r?.dayStopPct)?Number(r.dayStopPct):10,limit=dl?dl.limitUSD:fin(s?.capitalUSD)?s.capitalUSD*stopPct/100:null;
 const todayLoss=dl?dl.lossUSD:fin(todayPnl)&&todayPnl<0?-todayPnl:0;
 const stopped=dl?Boolean(dl.stopped):(r?.stopDays||[]).includes(today);
 const basis=dl?`기준: 오늘 가장 높았던 가상 잔고 ${usd(dl.baseUSD)} · 실계좌와 같은 방식(실현 손실 기준)`:`기준 자본 ${usd(s?.capitalUSD)} (${won(s?.capitalKRW)})`;
 return s?.startedAt?`<div class="copy-mode tn-budget gp-limit" role="status"><b>하루 손실 한도 · 오늘 손실 ${usd(todayLoss)} / 한도 ${usd(limit)} (${esc(stopPct)}%)</b>${stopped?' · <span class="live-warn-text">오늘 한도 도달 · 새 진입 멈춤</span>':''} <span class="muted">${basis}${r?.stopDays?.length?` · 한도 정지일 ${esc(r.stopDays.join(', '))}`:''}</span></div>`:'';
}

function paperHistoryHTML(s,{id='gatePaperClosed',page=gpPage,now=Date.now(),selectedMonth}={}){
 const r=s?.result,closed=r?.recent||[],today=kstDay(now);
 const byDay={};for(const d of r?.days||[])if(fin(d.pnlUSD))byDay[d.day]=d.pnlUSD;
 const subtitle=s?.comparison?'가상 비교 · 수수료 포함 · 펀딩 제외 · 달러':'가상 · 수수료·펀딩 모형 포함 · 달러';
 const cal=s?.startedAt?pnlCalendarHTML({byDay,at:r?.asOf??s.lastRunAt,since:s.startedAt,availableSince:s.startedAt},{subtitle,now,selectedMonth}):'';
 const todayCount=r?.todayTotals?.trades??closed.filter(t=>fin(t.exitAt)&&kstDay(t.exitAt)===today).length;
 const truncated=closed.length<r?.trades?` · 최근 ${closed.length}건 표시`:'';
 return `<div class="paper-section gp-split${cal?'':' gp-split-solo'}">${cal?`<div class="gp-cal">${cal}</div>`:''}<div class="gp-closed"><h4>종료된 거래 <small>오늘 ${esc(todayCount)}건(KST) · 총 ${esc(r?.trades??closed.length)}건${truncated}</small></h4><div class="live-closed-list tn-closed" id="${id}">${paperClosedHTML(closed,{page})}</div></div></div>`;
}

/** The whole page body after the summary. */
export function paperBodyHTML(s){
 if(s!==undefined)lastStatus=s;
 const r=s?.result;
 const sig=r?.signals?`신호 ${esc(r.signals.logged)}개 중 조건 통과 ${esc(r.signals.selected)}개${r.signals.waiting?` · 다음 봉 대기 ${esc(r.signals.waiting)}`:''}${r.signals.missingBars?` · 시세 없음 ${esc(r.signals.missingBars)}`:''}`:'';
 const limitLine=paperLimitHTML(s);
 const on=s?.enabled&&s?.startedAt&&!s?.error;
 const chip=`<span class="copy-chip gp-scan${on?' on':''}">${on?'● 5초마다 판단 중':!s?.enabled?'꺼짐 (GATE_PAPER=off)':esc(ERROR_KO[s?.error]||(s?.startedAt?'갱신 실패':'시작 준비 중'))}</span>`;
 const scanner=s?.scanner;
 const feed=scanner?.source==='PAPER_SCAN'?
  '실계좌 단타 중지 · 가상 전용 스캔'+(scanner.error?' 오류':scanner.finishedAt?' · '+esc(when(scanner.finishedAt))+' 확인':' · 첫 봉 대기'):
  scanner?.source==='LIVE_SCAN'?'실계좌 신호 공유':scanner?'신호 수집 중지':'';
 const scanLine=`<div class="copy-mode tn-budget gp-scanline" role="status">${chip} <span class="muted">가상 · 실제 주문 없음</span>${feed?` · <span>${feed}</span>`:''}${s?.lastRunAt?` · 마지막 갱신 <b>${esc(when(s.lastRunAt))}</b>`:''}${sig?` · ${sig}`:''}${s?.startedAt?` <span class="muted">· 시작 ${esc(when(s.startedAt))}</span>`:''}${r?.combo?` · <span class="copy-chip gp-combo" title="${esc(r.combo.detail||'')}">${esc(r.combo.label)} · ${esc(when(r.combo.from))}부터 진입</span>`:''}${r?.liveAdds?` · <span class="copy-chip gp-combo gp-liveadds" title="${esc(r.liveAdds.detail||'')}">${esc(r.liveAdds.label)} · ${esc(when(r.liveAdds.from))}부터 진입</span>`:''}${s?.error&&s?.startedAt?` · <span class="live-warn-text">갱신 실패 ${esc(s.error)}</span>`:''}</div>`;
 return `${limitLine}${scanLine}${paperComboHTML(r)}
 <div class="paper-section" id="gatePaperOpen">${paperOpenHTML(r)}</div>
 ${paperHistoryHTML(s)}
 <div class="paper-section" id="gatePaperSkips">${paperSkipsHTML(r)}</div>
 <details class="paper-settings-fold"><summary>설명 · 실계좌와 분리</summary>
 <p class="section-note"><strong>실제 주문은 나가지 않습니다.</strong> API 키를 쓰지 않고, 실계좌 잔고·포지션·손익·하루 손실 한도와 섞이지 않습니다. 기록은 서버의 별도 파일에만 남습니다. 진입·추매·일부 청산·청산은 텔레그램 매매 알림 채팅에 <strong>🧪 [가상 Gate]</strong> 표시로 옵니다. 보유 중인 가상 포지션이 있으면 실계좌처럼 1분마다 요약도 따로 옵니다.</p>
 <p class="section-note">매매 조건·진입 조건·추매·익절·손절·보유 시간·동시 보유 수·하루 손실 한도 10%는 실계좌 Gate 단타 설정을 읽어 씁니다(실계좌 설정이 바뀌면 다음 갱신부터 따라옵니다).${r?.combo?` 단, 위에 보라색으로 표시한 조합(${esc(r.combo.label)})은 가상 계좌에만 넣은 것이라 그 부분은 실계좌와 다를 수 있습니다.${fin(r.combo.minFreePct)?` 이 조합은 동시 보유 개수에 제한이 없습니다. 대신 주문을 넣으면 남는 돈이 잔고의 ${esc(r.combo.minFreePct)}%보다 적어질 때 새 진입은 건너뛰고 추매는 기다립니다.`:''}`:''} 신호는 실계좌 Gate 단타의 5분 검사가 남긴 기록에서 가져오며, 실계좌가 잔고·보유·증거금 이유로 건너뛴 신호도 가상 계좌는 자기 기준으로 판단합니다.</p>
 <p class="section-note">체결은 신호 봉이 닫힌 직후 시작하는 Gate 5분봉의 시가로 가정하고(실계좌가 시장가로 주문하는 시점), 보유 중에는 실계좌처럼 5초마다 Gate 표시가격으로 익절·추매·마지막 선·보유 시간을 판단합니다(그 시세는 저장해 두어 다시 계산해도 같은 결과가 나오고, 실시간 시세가 끊긴 동안은 5분봉으로 판단합니다). 수수료는 ${r?.realFee?`${esc(when(r.realFee.from))}부터 들어간 거래는 실계좌와 같은 요율(체결마다 약 ${esc(r.realFee.paidPct)}%)이고, 그 전 거래는 Gate 종목별 시장가 수수료(약 0.075%)`:'Gate 종목별 테이커 수수료'}, 펀딩은 8시간 모형입니다. ${r?.combo?.slip?`${esc(when(r.combo.from))}부터 들어간 거래는 익절·추매·청산을 표시가격이 아니라 실제로 거래된 가격으로 셉니다. 실계좌처럼 주문이 밀리는 비용도 뺍니다(진입 ${(r.combo.slip.entry/100).toFixed(2)}%, 추매 ${(r.combo.slip.add/100).toFixed(2)}%, 시장가 청산 ${(r.combo.slip.exit/100).toFixed(2)}%, 손절 ${(r.combo.slip.stop/100).toFixed(2)}%). 체결 잔량은 반영하지 않습니다.`:'호가 충격·체결 잔량은 반영하지 않습니다.'} ${r?.compound?'주문 크기는 시작 잔고에 실현 손익을 더한 잔고 기준(복리)입니다.':'주문 크기는 시작 잔고 기준으로 고정(복리 없음)입니다.'} ${scanner&&scanner.source!=='OFF'?'실계좌 Gate 단타가 꺼져 있는 동안에는 가상 전용 검사가 5분마다 신호를 모읍니다.':'실계좌 Gate 단타가 꺼져 있으면 5분 검사가 돌지 않아 새 신호도 없습니다.'}</p>
 </details>`;
}

const $=id=>document.getElementById(id);
// Public comparison ledgers have their own controls, fixed FX and clock. They never become the paper close target.
const BOOKS=[
 ['A','기준','거래대금 상위 120위'],
 ['C50','우선 검증','121~200위 중 24시간 거래대금 50만 USDT 이상 추가'],
 ['D','전체 확장','거래대금 상위 200위'],
];
const SKIP_LABELS={scanMiss:'스캔 제외',maxOpen:'동시 보유 한도',dupSymbol:'이미 보유',dayStop:'하루 손실 한도',spreadTooWide:'스프레드 초과',
 bookMissing:'호가 미확인',addSpreadRejected:'추매 스프레드 초과',depthShortfall:'호가 잔량 부족',cooldown:'손실 후 대기',
 plan:'최소 주문 수량',belowScore:'진입 조건 미충족',addDelayed:'추매 대기',marginCap:'증거금 한도'};

export function comparisonAccount(s,id,now=Date.now()){
 const b=s?.books?.[id],fx=Number(s?.startFx?.rate);
 if(!BOOKS.some(([k])=>k===id)||!b||!(fx>0)||!s.startedAt)return null;
 const today=kstDay(now),todayTotals=b.byDay?.[today]??{trades:0,wins:0,netUSD:0};
 const positions=b.open.map(p=>({
  ...p,at:p.openedAt,firstEntryPrice:p.entry,averageEntryPrice:p.avg,currentPrice:p.mark,
  filled:p.steps,quantity:p.qty,openMarginUSD:p.marginUSD,runner:p.runnerView,
  unrealizedPct:p.marginUSD>0?100*p.unrealizedUSD/p.marginUSD:null,
  tpNetPct:s.rules?.tpNetPct,
 }));
 const recent=b.recentClosed.map(t=>({...t,at:t.openedAt,exitAt:t.closedAt,adds:Math.max(0,t.steps-1),pnlUSD:t.netUSD,pnlKRW:t.netUSD*fx}));
 const days=Object.entries(b.byDay||{}).map(([day,d])=>({day,pnlUSD:d.netUSD}));
 const equityUSD=s.capitalUSD+b.netUSD;
 return {comparison:true,enabled:true,startedAt:s.startedAt,capitalUSD:s.capitalUSD,capitalKRW:Math.round(s.capitalUSD*fx),fx:s.startFx,
  result:{positions,recent,days,todayTotals,asOf:now,closedNetUSD:b.closedNetUSD,
   trades:b.trades,wins:b.wins,winRate:b.winRatePct,profitFactor:(b.grossLossUSD===0||b.grossLossUSD==null&&b.pf===99)?null:b.pf,
   realizedUSD:b.realizedUSD,realizedKRW:b.realizedUSD*fx,unrealizedUSD:b.unrealizedUSD,
   pnlUSD:b.netUSD,pnlKRW:b.netUSD*fx,pnlPct:b.netPct,equityUSD,equityKRW:equityUSD*fx,sizingUSD:equityUSD,
   maxDrawdownPct:b.intradayMddPct,dayStopPct:s.rules?.dailyRealizedLossPct,stopDays:b.dayStop?.day===today?[today]:[]}};
}
function comparisonDetails(b){
 const d=b.vsA,hours=Object.entries(b.hoursKst||{});
 const entries=(am)=>hours.reduce((sum,[h,v])=>sum+((Number(h)<12)===am?v.entries:0),0);
 const skips=Object.entries(SKIP_LABELS).filter(([key])=>b.rejections[key]>0)
  .map(([key,label])=>`${label} <b>${esc(b.rejections[key])}회</b>`).join(' · ');
 return `<div class="paper-section gu-details"><h4>검증 내역 <small>시작 이후 누적 · 한국 시간</small></h4>
 <p class="copy-rules">오전 진입 <b>${entries(true)}건</b> · 오후 진입 <b>${entries(false)}건</b> · 4단 진입 <b>${esc(b.fullSteps)}건</b> · 최종 손절 <b>${esc(b.finalStops)}건</b></p>
 <p class="copy-rules">수수료 <b>${usd(b.costs.feesUSD)}</b> · 예상 슬리피지 <b>${usd(b.costs.estSlipUSD)}</b> · 호가 잔량 부족 <b>${esc(b.rejections.depthShortfall)}회</b></p>
 ${d?`<p class="copy-rules">확장 종목 종료 손익 <b>${money(d.newTailNetUSD)}</b> · 놓친 A 거래 손익 <b>${money(d.lostBaseNetUSD)}</b></p>`:''}
 <h4>진입 실패·건너뜀 <small>시세 점검과 추매 보류 포함</small></h4>
 <p class="copy-rules">${skips||'기록된 거절 사유가 없습니다.'}</p></div>`;
}
export function shadowComparisonHTML(s,now=Date.now(),{id='C50',page=0,month=null}={}){
 if(!s?.enabled)return '';
 const account=comparisonAccount(s,id,now);
 if(!account){
  const state={FX_PENDING:'시작 환율 확인 중',INIT_FAILED:'장부를 불러오지 못했습니다. 기존 기록은 보존됩니다.'};
  return '<p class="empty-small">'+esc(state[s.reason]||'독립 가상장부 준비 중')+'</p>';
 }
 const b=s.books[id],fx=account.fx.rate;
 const diff=b.vsA?.equityDiffUSD;
 const relative=fin(diff)?`<strong class="${cls(diff)}">${money(diff)}</strong><small>${wonSigned(diff*fx)}</small>`:'<strong>기준</strong><small>상위 120위와 관심종목</small>';
 const choices=BOOKS.map(([key,label])=>{
  const item=s.books[key],value=item.netUSD;
  return `<button type="button" class="gu-choice" data-gu-book="${key}" aria-pressed="${key===id}" aria-controls="gateCompareDetail">
   <span class="gu-label"><b>${key}</b> ${label}</span><span class="gu-count">${esc(s.eligible?.[key]??'—')}종목</span>
   <strong class="${cls(value)}">${wonSigned(value*fx)}</strong>
   <span class="gu-return ${cls(item.netPct)}">${item.netPct>0?'+':''}${Number(item.netPct).toFixed(2)}%</span>
  </button>`;
 }).join('');
 const msg=!s.ok?'저장 오류':s.error?'시세 재확인 중':s.lastScanAt&&now-s.lastScanAt>650000?'스캔 지연':s.lastScan?.failed||s.lastScan?.staleBars?'일부 시세 누락':'';
 const scan=s.lastScanAt?`마지막 스캔 ${esc(kst(s.lastScanAt))} KST`:'첫 5분봉 대기';
 const rule=BOOKS.find(([key])=>key===id)[2];
 return `<div class="gu-choices" role="group" aria-label="가상 장부 선택 · 총손익">${choices}</div>
 <div id="gateCompareDetail">
  <section class="paper-section tn-summary">
   <div class="tn-summary-head"><h4>${id} 가상 손익 요약 · 실제 주문 없음</h4><span class="gu-condition">${rule} · 관심종목 공통 포함</span></div>
   <div class="paper-metrics live-metrics tn-metrics">${paperSummaryHTML(account,{now})}
    <div><span>A 대비 총손익 차이</span>${relative}</div>
   </div>
  </section>
  ${paperLimitHTML(account,now)}
  <div class="copy-mode tn-budget gp-scanline" role="status"><span class="copy-chip gp-scan${msg?'':' on'}">${msg||'5분마다 검사'}</span>
    ${scan} · 시작 ${esc(kst(s.startedAt))} KST · 보유 점검 15초 · 펀딩비 제외</div>
  <div class="paper-section">${paperOpenHTML(account.result,{readOnly:true})}</div>
  ${paperHistoryHTML(account,{id:'gateCompareClosed',page,now,selectedMonth:month})}
  ${comparisonDetails(b)}
  <details class="paper-settings-fold"><summary>비교 기준 · 가상 전용</summary>
   <p class="section-note">세 장부 모두 ${won(account.capitalKRW)}에서 시작합니다. 관심종목은 공통으로 포함하고 30분마다 거래대금 순위를 갱신합니다. C50은 120위까지 유지하고 121~200위 중 직전 24시간 거래대금이 50만 USDT 이상인 종목만 추가합니다.</p>
   <p class="section-note">5분봉 마감 45초 후에 검사를 시작합니다. 모의 체결가에는 호가에 따른 슬리피지가 반영됩니다. 수수료는 포함하고 펀딩비는 제외합니다. 공정한 비교를 위해 수동 청산은 지원하지 않습니다.</p>
  </details>
 </div>`;
}

function bindComparison(root){
 let id='C50',page=0,month=null,data=null,activeRequest=null;
 const notice=$('gateCompareNotice'),badge=$('navCompareMode');
 const visible=()=>location.hash==='#gatecompare'&&!document.hidden&&!root.hidden;
 const render=()=>{
  const details=root.querySelector('.paper-settings-fold')?.open;
  const current=root.contains(document.activeElement)?document.activeElement:null;
  const focus=current?.closest('[data-gu-book],[data-gp-page],[data-cal-month]');
  root.innerHTML=shadowComparisonHTML(data,Date.now(),{id,page,month})||'<p class="empty-small">가상 비교가 꺼져 있습니다.</p>';
  if(details)root.querySelector('.paper-settings-fold')?.setAttribute('open','');
  if(focus){
   const attr=['data-gu-book','data-gp-page','data-cal-month'].find(a=>focus.hasAttribute(a));
   const target=[...root.querySelectorAll('['+attr+']')].find(el=>el.getAttribute(attr)===focus.getAttribute(attr));
   target?.focus({preventScroll:true});
  }
 };
 async function load(){
  if(!visible()||activeRequest)return;
  const request=new AbortController();
  activeRequest=request;
  const timer=setTimeout(()=>request.abort(),12000);
  try{
   const res=await fetch('/api/shadow/gate/universe?book='+id,{cache:'no-store',signal:request.signal});
   if(!res.ok)throw Error('HTTP');
   const next=await res.json();
   if(request!==activeRequest)return;
   data=next;
   notice.hidden=true;
   badge.textContent=data.enabled?id:'OFF';
   render();
  }catch{
   if(request!==activeRequest)return;
   notice.hidden=false;
   notice.textContent=data?'갱신 실패 · 마지막으로 받은 장부를 표시합니다.':'가상 비교 장부를 불러오지 못했습니다. 자동으로 다시 시도합니다.';
   if(!data)root.innerHTML='';
  }finally{
   clearTimeout(timer);
   if(request===activeRequest)activeRequest=null;
  }
 }
 function cancel(){activeRequest?.abort();activeRequest=null}
 root.addEventListener('click',e=>{
  const tab=e.target.closest('[data-gu-book]'),pg=e.target.closest('[data-gp-page]'),cm=e.target.closest('[data-cal-month]');
  if(tab&&id!==tab.dataset.guBook){
   cancel();id=tab.dataset.guBook;badge.textContent=id;page=0;month=null;
   render();void load();
  }else if(pg){
   page=Math.max(0,page+Number(pg.dataset.gpPage));render();
  }else if(cm){
   // Keep this calendar independent from the original Gate and paper calendars.
   e.stopPropagation();
   const [y,m]=cm.closest('.pnl-cal').querySelector('[data-cal-ym]').dataset.calYm.split('-').map(Number);
   month=new Date(Date.UTC(y,m-1+Number(cm.dataset.calMonth),1)).toISOString().slice(0,7);
   render();
  }
 });
 const sync=()=>{if(visible())void load();else cancel()};
 bindSlotPair(root,(quality,strategies)=>{
  if(root.hidden){notice.hidden=true;badge.textContent=strategies?'전략':quality?'체결':'한도'}
  else badge.textContent=id;
  sync();
 });
 window.addEventListener('hashchange',sync);
 document.addEventListener('visibilitychange',sync);
 setInterval(load,15000);
 sync();
}
if(typeof document!=='undefined'){
 if($('gateUniverseComparison'))bindComparison($('gateUniverseComparison'));
 else if($('gateReversal')||$('gateStrategies')||$('gateEntryQuality')){
  const badge=$('navCompareMode');
  bindSlotPair(null,(quality,strategies,reversal)=>{if(badge)badge.textContent=reversal?'검증':quality?'체결':'추매'});
 }
}

async function refresh(){
 const root=$('gatePaperBody'),sum=$('gatePaperSummary');
 if(!root||!sum)return;
 try{
  const res=await fetch('/api/gate/paper',{cache:'no-store'});
  const s=await res.json();
  const shown=withLive(s);
  sum.innerHTML=paperSummaryHTML(shown);
  if(!root.contains(document.activeElement))root.innerHTML=paperBodyHTML(shown);
  lastStatus=s;
  if($('navPaperMode'))$('navPaperMode').textContent=paperNavBadge(s);
 }catch{if(!root.innerHTML)root.innerHTML='<p class="empty-small">가상 매매 상태를 불러오지 못했습니다.</p>'}
}
const withLive=s=>s?.result&&lastLive?{...s,result:applyLiveMarks(s.result,lastLive,{krwPerUsd:s.result.krwPerUsd??s.fxLive?.rate??s.fx?.rate})}:s;
/** Every LIVE_MS while the page is open and a paper position is held: the marks, then 보유 중 and the tiles redrawn. */
async function refreshLive(){
 const page=$('gatepaper');
 if(!lastStatus?.result?.positions?.length||!page||page.hidden||page.offsetParent===null)return;
 try{
  const r=await fetch('/api/gate/paper/live',{cache:'no-store'});
  lastLive=await r.json();
  const shown=withLive(lastStatus);
  const sum=$('gatePaperSummary'),box=$('gatePaperOpen');
  if(sum)sum.innerHTML=paperSummaryHTML(shown);
  if(box&&!box.contains(document.activeElement))box.innerHTML=paperOpenHTML(shown.result);
 }catch{}
}
if(typeof document!=='undefined'&&$('gatePaperBody')){
 try{bindReasonTips(document)}catch{}
 void refresh();
 setInterval(()=>{if(!document.hidden)void refresh()},30000);
 setInterval(()=>{if(!document.hidden)void refreshLive()},LIVE_MS);
 document.addEventListener('click',e=>{
  if(e.target?.closest?.('#gatepaper [data-cal-month]'))setTimeout(refresh,50);
  const pg=e.target?.closest?.('#gatepaper [data-gp-page]');
  if(pg&&lastStatus){gpPage=Math.max(0,gpPage+Number(pg.dataset.gpPage));const el=$('gatePaperClosed');if(el)el.innerHTML=paperClosedHTML(lastStatus.result?.recent||[])}
  const cl=e.target?.closest?.('#gatepaper [data-gate-paper-close]');
  if(cl)void closePaper(cl);
 });
}
async function closePaper(button){
 const {gatePaperClose:key,symbol,direction}=button.dataset;
 if(!key||closeBusy.has(key))return;
 const position=`${symbol} ${direction==='SHORT'?'숏':'롱'}`;
 if(!confirm(`가상 ${position} 포지션을 전량 청산할까요?\n가상 계좌만 닫히고 실계좌·테스트넷에는 아무 주문도 나가지 않습니다. 다음 5초 확인 때 그 시세로 청산됩니다(실시간 시세가 끊겨 있으면 다음 5분봉 시가).`))return;
 closeBusy.add(key);button.disabled=true;button.textContent='청산 요청 중…';
 try{
  const r=await fetch('/api/gate/paper/close',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key,confirm:'CLOSE_GATE_PAPER'})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||d.ok!==true)alert(`${position} · ${d.error==='POSITION_NOT_FOUND'?'이미 종료된 가상 포지션입니다':'청산 요청 실패 ('+(d.error||r.status)+')'}`);
 }finally{closeBusy.delete(key);button.blur?.();await refresh()}
}
