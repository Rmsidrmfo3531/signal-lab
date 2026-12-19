// Telegram / screen notices for the testnet reversal scalp ledger (scalp_executor.mjs events), and the
// Korean labels of its skip and close reasons. Entries, closes, the first target and problems only:
// nothing per scan. Text only: symbol, prices and results — never keys or order ids.
import {REASON_ALIASES,REASON_CODES,reasonLabel,ladderStepText} from './public/scalp_reasons.js';
export const SCALP_LABEL='[되돌림 단타·테스트넷]';
export const SCALP_LIVE_LABEL='[단타]';
// Korean labels: the shared glossary (public/scalp_reasons.js, the same short labels the #live screen shows).
export const SCALP_REASON_KO=Object.freeze(Object.fromEntries([...REASON_CODES,...Object.keys(REASON_ALIASES)].map(c=>[c,reasonLabel(c)])));
export const scalpReasonKo=r=>r?reasonLabel(r):'';
const fmt=v=>{const x=Number(v);if(!Number.isFinite(x))return '—';const a=Math.abs(x);return a>=1000?x.toLocaleString('en-US',{maximumFractionDigits:2}):a>=1?String(+x.toFixed(4)):String(+x.toPrecision(4))};
const usd=v=>{const x=Number(v);return Number.isFinite(x)?(x>=0?'+':'−')+'$'+Math.abs(x).toFixed(2):'—'};
const SIDE={LONG:'롱',SHORT:'숏'},side=e=>SIDE[e?.direction]||'롱';
const zoneText=z=>z?.tf?` — ${String(z.tf).toUpperCase()} 매물대 ${fmt(z.low)}~${fmt(z.high)}${Number(z.distPct)>0?` (${Number(z.distPct).toFixed(2)}% 거리)`:''}`:'';
/** Kind label: 급변 (5 % move) / 매물대 (2.5 % at a 4H / 1D volume zone). */
export const scalpKindKo=k=>k==='ZONE_REVERSAL'?'매물대':'급변';
const mins=ms=>Number.isFinite(ms)?Math.max(1,Math.round(ms/60000))+'분':'—';
/** 알림 역매매·단기 (PUMP_FADE_QUICK, 2026-12-01) label: "알림 역매매·5분". */
export const pumpQuickLabel=holdMin=>`알림 역매매·${Number(holdMin)>0?Number(holdMin):5}분`;

/** Text for one scalp event, or null when it is not worth a notice. */
export function scalpEventText(e){
 if(!e)return null;
 const isLive=e.mode==='LIVE',label=isLive?SCALP_LIVE_LABEL:SCALP_LABEL;
 const head=`${label} ${e.symbol||''}`.trim();
 if(e.type==='GATE_SYNC_PAUSED')return `⚠️ ${label} ${e.stage==='orders'?'주문':e.stage==='balance'?'잔고':'포지션'} 조회 반복 실패 · 신규 진입과 추매 보류. 거래소 잔량과 손절 주문을 확인하세요.`;
 if(e.type==='GATE_SYNC_RECOVERED')return `✅ ${label} 거래소 조회 복구 · 통신 오류로 인한 보류 해제`;
 if(e.type==='ARMED')return `${label} 활성화 — 5분봉 급락 후 반등 롱·급등 후 되돌림 숏을 ${isLive?'실계좌':'테스트넷'}에서 주문합니다.`;
 if(e.type==='DISARMED')return ['DAILY_LOSS_LIMIT','NO_PROTECTIVE_STOP'].includes(e.reason)?null:`${label} 비활성화`;
 if(e.type==='OPENED'){
  const tierPart=Number.isFinite(Number(e.scoreTierMult))&&Math.abs(Number(e.scoreTierMult)-1)>1e-4?` · 점수배수 ${e.scoreTierMult}x`:'';
  const scorePart=Number.isFinite(Number(e.score))?` · 점수 ${e.score}점(${e.grade||''}급${Number.isFinite(Number(e.sizeMult))&&Math.abs(Number(e.sizeMult)-1)>1e-4?` · 비중 ${e.sizeMult}x`:''}${tierPart})`:'';
  const sessPart=e.sessionLabel&&Number.isFinite(Number(e.sessionMult))&&Math.abs(Number(e.sessionMult)-1)>1e-4?` · ${e.sessionLabel} ${e.sessionMult}x`:'';
  const ofPart=(e.orderflowSummary?` · 수급 ${e.orderflowSummary}`:'')+(e.whaleSummary?` · ${e.whaleSummary}`:'');
  const execPart=e.executionMode==='MAKER'?' · 메이커 체결':e.executionMode==='MAKER+MARKET'?' · 메이커+시장가':'';
  const stopText=e.stopLossEnabled===false
   ?(Number(e.hardStopPrice)>0?`거래소 비상스탑 ${fmt(e.hardStopPrice)} · 한도 계산 위험`:'자동 손절 없음 · 한도 계산 위험')
   :`손절 ${fmt(e.stop)} · 위험`;
  // 카피식 추매 (TRADER_LADDER, user 2026-11-24): the ladder instead of stop / targets.
  if(e.management==='TRADER_LADDER'&&e.ladder){
   const L=e.ladder;
   // The real-account SHORT cut (SCALP_LIVE_SHORT_SIZE_MULT, user 2026-12-08 23:45): next to the grade / session sizing.
   const sidePart=Number(L.sideMult)>0&&Number(L.sideMult)<1?` · 숏 ${+Number(L.sideMult).toFixed(4)}x`:'';
   return `🟢 ${head} ${side(e)} ${e.leverage}배 진입 · 카피식 추매${e.trigger==='PUMP_ALERT'?' · 공습·2% (급변 알림)':''}${e.kind==='ZONE_REVERSAL'?` · 매물대 반전(4H/1D)${zoneText(e.zone)}`:''}\n${ladderStepText(L,{fmt})}\n사다리 ${(L.units||[]).join('·')}단위 · 1단위 $${Number(L.unitMarginUSD||0).toFixed(2)} · 간격 ${L.spacingPct}% · 예약 증거금 $${Number(L.reserveMarginUSD||0).toFixed(2)}\n익절 ${fmt(L.tpPrice)} (평단 +${L.tpNetPct}% 수수료 뺀) · 마지막 선 −${L.finalLineRoePct}% ROE${Number(L.fullStepFinalLineRoePct)>0&&Number(L.fullStepFinalLineRoePct)<Number(L.finalLineRoePct)?`(다 찬 뒤 −${L.fullStepFinalLineRoePct}%)`:''} · 최대 ${+((Number(L.maxHoldMin)||0)/60).toFixed(1)}시간${Number(L.fullStepMaxHoldMin)>0&&Number(L.fullStepMaxHoldMin)<Number(L.maxHoldMin)?`(다 찬 뒤 ${+(Number(L.fullStepMaxHoldMin)/60).toFixed(1)}시간)`:''}\n${e.entryReason?'🎯 '+e.entryReason:`${e.direction==='SHORT'?'급등':'급락'} ${e.movePct??'—'}%`} · 거래량 ${e.volumeX??'—'}배${scorePart}${sessPart}${sidePart}${e.entryReason&&e.orderflowSummary&&e.entryReason.includes(e.orderflowSummary)?(e.whaleSummary?' · '+e.whaleSummary:''):ofPart}${execPart}`;
  }
  if(e.trigger==='PUMP_FADE_QUICK'&&e.pumpQuick){
   const q=e.pumpQuick,alertKo=q.alertDir==='UP'?'급등':'급락',delay=Number(q.delayMs)>=0?` · 알림 뒤 ${Math.round(Number(q.delayMs)/1000)}초`:'';
   return `🟢 ${head} ${side(e)} ${e.leverage}배 진입 · ${pumpQuickLabel(q.holdMin)}\n진입 ${fmt(e.entry)} · 손절 ${fmt(e.stop)} (−${q.slPct}%) · 익절 ${fmt(e.targets?.[0])} (+${q.tpPct}%) · 위험 $${e.riskUSD}\n${alertKo} 알림 ${q.alertPct??e.movePct??'—'}%${delay} · 증거금 $${Number(q.marginUSD||0).toFixed(2)} · 추매 없음 · ${q.holdMin}분 뒤 시장가 정리`;
  }
  if(e.twoPct){
   const isShort=e.direction==='SHORT',tp=e.twoPct,rrTxt=Number.isFinite(Number(tp.netRR))?`1:${Number(tp.netRR).toFixed(2)}`:'—';
   const tpLbl=tp.tpSource==='ATH_BREAKOUT_RR'?'신고점 돌파 목표':tp.tpSource==='ATL_BREAKDOWN_RR'?'신저점 이탈 목표':isShort?'일봉 지지':'일봉 저항';
   const slLbl=isShort?'윗꼬리 손절':'아래꼬리 손절';
   const slPct=Number.isFinite(Number(tp.stopDistPct))?` (${isShort?'+':'−'}${Number(tp.stopDistPct).toFixed(2)}%)`:'';
   const basePct=Number.isFinite(Number(tp.baseCandle?.bodyPct))?`${isShort?'−':'+'}${Number(tp.baseCandle.bodyPct).toFixed(1)}%`:`${e.movePct??'—'}%`;
   const wv=tp.wickPct??tp.lowerWickPct;
   const wickPct=Number.isFinite(Number(wv))?` · ${isShort?'윗꼬리 +':'아래꼬리 −'}${Number(wv).toFixed(2)}%`:'';
   const capTag=tp.tpCapped?' · 상한 적용':'';
   const hasTwo=Array.isArray(e.targets)&&e.targets.length>=2&&Number(e.parts?.[1])>0;
   const tpLine=hasTwo
    ?`1차 목표 ${fmt(e.targets[0])} (50% · 1:2 RR+본전스탑) · 2차 목표 ${fmt(e.targets[1])} (${tpLbl}${capTag} · 손익비 ${rrTxt})`
    :`목표 ${fmt(e.targets?.[0])} (${tpLbl}${capTag} · 손익비 ${rrTxt})`;
   return `🟢 ${head} ${side(e)} ${e.leverage}배 진입 · 공습·2% (15m 2% 매매법)\n진입 ${fmt(e.entry)} · ${slLbl} ${fmt(e.stop)}${slPct} · 위험 $${e.riskUSD}\n${tpLine}\n15m 기준 ${isShort?'음봉':'양봉'} ${basePct}${wickPct}${execPart}`;
  }
  if(e.trigger==='BOX_RETEST')return `🟢 ${head} ${side(e)} ${e.leverage}배 · 박스 리테스트\n진입 ${fmt(e.entry)} · 손절 ${fmt(e.stop)} · 익절 ${fmt(e.targets?.[0])}`;
  if(e.trigger==='SWEEP_DIV'&&e.sweepDiv){
   const sw=e.sweepDiv;
   const tierKo=sw.tier==='TOP'?'⭐ 최우수':sw.tier==='STRONG'?'✅ 우수':'✅ 유효';
   const emaKo=sw.belowEma200===true?'EMA200 아래 하락추세':sw.belowEma200===false?'EMA200 위':'EMA200 미확인';
   const rsiTxt=Number.isFinite(Number(sw.rsiPrev))&&Number.isFinite(Number(sw.rsiNow))?`RSI ${sw.rsiPrev} → ${sw.rsiNow}`:'RSI 하락 다이버전스';
   return `⚡📉 ${head} ${side(e)} ${e.leverage}배 진입 · 스윕·다이버전스 (${sw.tfLabel||'4H'} ${tierKo})\n진입 ${fmt(e.entry)} · 손절 ${fmt(e.stop)} · 목표 ${fmt(e.targets?.[0])} (2R) · 위험 $${e.riskUSD}\n${rsiTxt} · ${emaKo}${execPart}`;
  }
  return `🟢 ${head} ${side(e)} ${e.leverage}배 진입${e.trigger==='PUMP_ALERT'?' · 공습·2% (급변 알림)':e.trigger==='SWEEP_DIV'?' · 스윕·다이버전스':''}${e.kind==='ZONE_REVERSAL'?` · 매물대 반전(4H/1D)${zoneText(e.zone)}`:''}\n진입 ${fmt(e.entry)} · ${stopText} $${e.riskUSD}\n목표 ${(e.targets||[]).map((t,i)=>e.parts?.[i]>0?fmt(t):null).filter(Boolean).join(' / ')}${e.merged?' (최소 주문 때문에 목표 합침)':''}\n${e.direction==='SHORT'?'급등':'급락'} ${e.movePct??'—'}% · 거래량 ${e.volumeX??'—'}배${scorePart}${sessPart}${ofPart}${execPart}`;
 }
 if(e.type==='LADDER_ADD'&&e.qty>0){
  const z=e.zone&&Number(e.boost)>0?` · 강한 매물대 2배 (${(e.zone.why||[]).map(c=>scalpReasonKo(c)).join('·')})`:'';
  const view={step:e.step,of:e.of,avg:e.avg,nextAdd:e.nextAdd>0?{price:e.nextAdd}:null};
  return `➕ ${head} ${side(e)} 카피식 추매 ${e.step}/${e.of}단계${z}${e.adopted?' · 늦게 확인된 체결':''}\n수량 +${fmt(e.qty)} · 체결가 ${fmt(e.price)} · 평단 ${fmt(e.prevAvg)} → ${fmt(e.avg)}\n${ladderStepText(view,{fmt})} · 익절 ${fmt(e.tpPrice)}`;
 }
 // Manual first (user 2026-11-25, real account): a manual position shares the lane / our own size is unknown.
 if(e.type==='MANUAL_FIRST')return `🛡 ${head} ${side(e)} 수동 포지션 우선 — 단타는 자기 수량만 관리${e.detail?` (${e.detail})`:''}`;
 if(e.type==='MANUAL_PROTECT_HOLD')return `🛡 ${head} ${side(e)} 단타 몫 불명 — 수동 보호로 청산 보류`;
 if(e.type==='POSITION_RECOVERED')return `🔄 ${head} ${side(e)} 거래소 포지션 복구 — 오인 종료(EXTERNAL) 해제 · 수량 ${fmt(e.qty)} · 평단 ${fmt(e.entry)}`;
 if(e.type==='STOP_TO_BREAKEVEN')return `🎯 ${head} ${side(e)} 1차 목표 도달 · 손절을 진입가 ${fmt(e.price)}로 올림`;
 if(e.type==='SCALE_IN_FILLED'&&e.qty>0){
  const avgLine=Number(e.prevAvg)>0&&Number(e.avg)>0?`\n평단 ${fmt(e.prevAvg)} → ${fmt(e.avg)}${Number(e.avgImprovePct)>0?` (${Number(e.avgImprovePct).toFixed(2)}% 개선)`:''}`:'';
  const defTag=e.defensive?`${Number.isFinite(Number(e.defensiveRoePct))?` (${Number(e.defensiveRoePct).toFixed(1)}% ROE 방어)`:' (ROE 방어)'}`:'';
  return `${e.defensive?'🛡️':'➕'} ${head} ${side(e)} ${e.defensive?'방어 추매':'추가 진입'}${e.count>0?` ${e.count}회차`:''}${defTag}\n수량 +${fmt(e.qty)} · 체결가 ${fmt(e.price)} · 잔여 ${fmt(e.left)}${avgLine}`;
 }
 if(e.type==='PARTIAL_TAKE_PROFIT'&&e.qty>0){
  const takePct=Number.isFinite(Number(e.takePct))&&Number(e.takePct)>0?Math.round(Number(e.takePct)):50;
  const roePart=Number.isFinite(Number(e.netRoePct))?`현재 ROE ${Number(e.netRoePct)>=0?'+':''}${Number(e.netRoePct).toFixed(1)}%`:'';
  const estPart=Number.isFinite(Number(e.estProfitUSD))?`추정 수익 ${usd(e.estProfitUSD)}`:'';
  const extra=[roePart,estPart].filter(Boolean).join(' · ');
  return `💰 ${head} ${side(e)} ${takePct}% 부분 익절 확정\n청산 ${fmt(e.qty)} · 잔여 ${fmt(e.left)} (러너 트레일링 중)${extra?`\n${extra}`:''}`;
 }
 if(e.type==='PARTIAL_EXIT')return `🎯 ${head} ${side(e)} 부분 청산\n청산 수량 ${fmt(e.qty)} · 잔여 ${fmt(e.left)}`;
 if(e.type==='CLOSED'){
  const trailPart=Number(e.peakRoePct)>0?` (트레일링 고점 +${Number(e.peakRoePct).toFixed(1)}%)`:'';
  const scorePart=Number.isFinite(Number(e.score))?` · ${e.score}점(${e.grade||''}급)`:'';
  const roePart=Number.isFinite(Number(e.roePct))?` (${Number(e.roePct)>=0?'+':''}${Number(e.roePct).toFixed(1)}% ROE)`:'';
  const addPart=e.management==='TRADER_LADDER'&&Number(e.of)>0?` · 카피식 추매 ${e.step}/${e.of}단계`:Number.isFinite(Number(e.adds))?` · 추매 ${Number(e.adds)}회`:'';
  const quickPart=e.trigger==='PUMP_FADE_QUICK'?` · ${pumpQuickLabel(e.pumpQuick?.holdMin)}`:'';
  const ps=e.partialSplit;
  const splitLine=ps&&Number.isFinite(Number(ps.partialUSD))&&Number.isFinite(Number(ps.runnerUSD))&&Number.isFinite(Number(ps.totalUSD))
   ?`\n내역: 반익절 ${usd(ps.partialUSD)} · ${ps.runnerKind==='breakeven'?'본전청산':ps.runnerKind==='time'?'시간청산':ps.runnerKind==='remainder'?'잔여청산':'트레일링'} ${usd(ps.runnerUSD)} · 총 ${usd(ps.totalUSD)}`:'';
  // Gate.io real account (2026-12-19): a close no order of the scalp shows is not called a stop, and the figure says where
  // it comes from (Gate's own result, or the quote after the close when Gate has not booked it yet).
  const reasonPart=e.noOwnFill?'거래소에서 청산됨 (단타 주문 체결 없음)':scalpReasonKo(e.reason);
  const srcPart=e.netSource==='EXCHANGE'?'Gate 실현 손익':e.netSource==='ESTIMATE_PRICE_AFTER'?'체결가 미확인 · 청산 뒤 시세로 추정':'수수료 포함 추정';
  return `${Number(e.netUSD)>0?'✅':Number(e.netUSD)<0?'🔻':'⚪'} ${head} ${side(e)} 청산${quickPart} · ${reasonPart}${trailPart}${scorePart}\n손익 ${usd(e.netUSD)}${roePart} (${srcPart}) · 목표 ${e.tp||0}개${addPart} · 보유 ${mins(e.holdMs)}${splitLine}`;
 }
 if(e.type==='DAILY_LOSS_LIMIT')return e.shared?`⛔ [테스트넷] 하루 손실 한도 도달 (신호+단타 ${usd(e.lossUSD)})\n오늘(한국 시간)은 신호 전략·단타 모두 신규 진입과 추매를 멈췄습니다.`
  :`⛔ ${label} 하루 손실 한도 도달 (${usd(e.lossUSD)})\n${isLive?'오늘(한국 시간)은 새 진입을 멈췄습니다. 이미 열린 포지션의 추매·청산은 계속합니다.':'오늘은 신규 진입과 추매를 멈췄습니다.'}`;
 // Gate 2026-12-12: a stop written against a balance read as about $0 (money moved out) is taken back once the real balance reads back.
 if(e.type==='DAILY_LOSS_LIMIT_CLEARED')return `✅ ${label} 하루 손실 한도 정지 해제 (오늘 확정 ${usd(e.lossUSD)})\n잔고가 잘못 읽혀(약 $0) 걸린 정지라 실제 잔고 기준으로 다시 계산했고, 한도 안이라 신규 진입을 다시 시작합니다.`;
 if(e.type==='REARM_FAILED')return `⚠️ ${label} 하루 손실 한도 정지는 풀었지만 다시 켜지 못했습니다${e.reason?` (${scalpReasonKo(e.reason)})`:''} — 대시보드에서 켜 주세요.`;
 // 취소 대기 (review 2026-12-01): a closed position's stop / take-profit not confirmed cancelled (count only, never ids).
 if(e.type==='CANCEL_FAILED')return `⚠️ ${head} ${side(e)} 청산 뒤 손절·익절 주문${Number(e.count)>0?` ${e.count}건`:''} 취소 확인 안 됨 — 확인 때마다 다시 취소하고, 사라질 때까지 이 종목은 새로 진입하지 않습니다.`;
 if(e.type==='CANCEL_PENDING_DROPPED')return `⚠️ ${head} ${side(e)} 청산 뒤 남은 손절·익절 주문${Number(e.count)>0?` ${e.count}건`:''}을 ${e.reason==='CAP'?'보관 한도를 넘어':'7일 동안 취소 확인하지 못해'} 취소 대기에서 뺐습니다 — 거래소에서 직접 확인해 주세요.`;
 // 고착 해소 (user 2026-12-13 "진행해"): one notice when an unresolved state passes 30 minutes, one when a ghost is cleared.
 if(e.type==='UNRESOLVED_STUCK'){
  const scope=e.scope==='ALL'?'새 진입 전체를 멈춘 상태입니다.':'이 종목만 막고 다른 종목 진입은 계속합니다.';
  const last=e.reason?`\n마지막 거래소 확인: ${scalpReasonKo(e.reason)}`:'';
  return `⚠️ ${head} ${side(e)} ${scalpReasonKo(e.kind)} — ${Number(e.minutes)||0}분째 풀리지 않음${e.detail?` (${scalpReasonKo(e.detail)})`:''}\n${scope}${last}\n거래소 포지션 0·단타 주문 없음이 ${Number(e.confirmations)||0}번 연속 확인되면 ${Number(e.clearMin)||0}분이 지난 뒤 장부에서 자동 정리합니다. 거래소에 포지션이 남아 있으면 지우지 않으니 직접 확인해 주세요.`;
 }
 if(e.type==='STALE_GHOST_CLEARED'){
  const result=e.booked?`장부 손익 ${usd(e.netUSD)} (추정${isLive?'':' · 거래소 자금 내역으로 다시 확정'})`:'체결이 확인된 적 없는 진입 — 거래 기록 없이 정리';
  return `🧹 ${head} ${side(e)} 유령 포지션 정리 — 거래소 포지션 0·단타 주문 없음 ${Number(e.checks)||0}번 연속 확인 (${Number(e.minutes)||0}분 고착)\n${result}${e.reason?` · 원래 청산 사유 ${scalpReasonKo(e.reason)}`:''}`;
 }
 if(['STOP_FAILED','EMERGENCY_CLOSE_FAILED','ENTRY_OUTCOME_UNKNOWN'].includes(e.type))return `⚠️ ${head} ${e.type==='STOP_FAILED'?'손절 주문 실패 — 보호 상태 확인 필요':e.type==='ENTRY_OUTCOME_UNKNOWN'?'진입 결과 확인 안 됨 — 새 진입 멈춤':'자동 청산 확인 중 — 거래소 잔량 확인 필요'}${e.reason?` (${scalpReasonKo(e.reason)})`:''}`;
 return null;
}
