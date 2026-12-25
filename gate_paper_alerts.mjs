// 가상 Gate 매매 알림 (user 2026-12-14 18:51 KST "현재 gate 가상 매매 진행중인데 알림 오게 할 수 있나 단, 실시간 포지션은
// 안알려줘도 되고 사고 팔고만 알려주면 좋을 것 같은데"): the paper account's entries, ladder adds, partial takes and closes as
// Telegram text, worked out by comparing each replay (gate_paper.mjs paperRun, every 5 minutes) with the last one. No
// position summary, no per-minute message. Every text says 가상 at the top and 실제 주문 없음 at the end, so it never reads as
// the real account's. Text only: symbol, side, prices, paper dollars and won; no key, no live-account figure.

import {formatPositionsSummary} from './account_alerts.mjs';

export const PAPER_ALERT_LABEL='🧪 [가상 Gate]';
export const PAPER_ALERT_MAX_PER_TICK=12;
const SEEN_CLOSED_MAX=600;
const SIDE={LONG:'롱',SHORT:'숏'};
const REASON_KO={TP:'익절',RUNNER_TRAIL:'러너 트레일링',RUNNER_BREAKEVEN:'러너 본전',RUNNER_TIME:'러너 시간 종료',RUNNER_MAX_HOLD:'최대 보유 시간',
 MAX_HOLD:'최대 보유 시간',FINAL_LINE:'최종 손절선',EMERGENCY_ROE_STOP:'비상 손절',MANUAL_CLOSE:'수동 전량 청산',DAY_STOP:'하루 손실 한도'};
const fin=v=>Number.isFinite(Number(v))&&v!==null&&v!=='';
const px=v=>{if(!fin(v))return '—';const x=Number(v),a=Math.abs(x);return a>=1000?x.toLocaleString('en-US',{maximumFractionDigits:2}):a>=1?String(+x.toFixed(4)):String(+x.toPrecision(4))};
const usd=v=>fin(v)?(Number(v)>=0?'+':'−')+'$'+Math.abs(Number(v)).toFixed(2):'—';
const krw=v=>fin(v)?(Number(v)>=0?'+':'−')+'₩'+Math.abs(Math.round(Number(v))).toLocaleString('en-US'):'';
const won=v=>fin(v)?'₩'+Math.round(Number(v)).toLocaleString('en-US'):'—';
const kst=t=>fin(t)?new Date(Number(t)+9*3600000).toISOString().slice(5,16).replace('T',' '):'—';
const hold=m=>{const x=Math.max(0,Math.round(Number(m)||0));return x>=60?`${Math.floor(x/60)}시간 ${x%60}분`:`${x}분`};
// The same key as gate_paper.mjs paperPositionKey (symbol, side, the bar the entry filled at).
const keyOf=r=>r?.key||`${r?.symbol}|${r?.direction}|${Number(r?.at)}`;

/**
 * What happened since the last replay: OPEN (a new position), ADD (a ladder step filled), PARTIAL (part taken at the TP, the
 * rest on a trail), CLOSE (a trade closed). seen = the last replay's {open:{key:{filled,realized}}, closed:[key]}; null = first run:
 * it records the current state and sends nothing (no flood of old trades). A position that vanished without a close (the
 * replay moved) is dropped quietly.
 * @returns {{events:object[], seen:object}}
 */
export function paperAlertEvents(seen,result){
 const positions=Array.isArray(result?.positions)?result.positions:[],recent=Array.isArray(result?.recent)?result.recent:[];
 const next={open:{},closed:[]};
 for(const p of positions)next.open[keyOf(p)]={filled:Number(p.filled)||1,runner:Boolean(p.runner)};
 const closedKeys=recent.map(keyOf);
 if(!seen||typeof seen!=='object'||!seen.open){next.closed=closedKeys.slice(0,SEEN_CLOSED_MAX);return {events:[],seen:next}}
 const was=new Set(seen.closed||[]),events=[];
 // Closes first in time order (recent is newest first), then the open positions in entry order.
 for(const r of [...recent].reverse()){const k=keyOf(r);if(!was.has(k))events.push({type:'CLOSE',key:k,trade:r,alerted:Boolean(seen.open[k])})}
 for(const p of [...positions].sort((a,b)=>(a.at||0)-(b.at||0))){
  const k=keyOf(p),prev=seen.open[k];
  if(!prev){if(!was.has(k))events.push({type:'OPEN',key:k,position:p});continue}
  if((Number(p.filled)||1)>prev.filled)events.push({type:'ADD',key:k,position:p,from:prev.filled});
  // The partial take at the TP (the rest runs on a trail): the replay's runner appears. Fees and funding move the realized
  // figure too, so that alone is no sign of a take.
  if(p.runner&&!prev.runner)events.push({type:'PARTIAL',key:k,position:p,amountUSD:fin(p.realizedOpenUSD)?+Number(p.realizedOpenUSD).toFixed(2):null});
 }
 // An entry sent before that a later replay no longer holds and never closed (2026-12-15 JOEUSDT/LABUSDT: taken at one check,
 // skipped at the next by the open-position limit): one correction, so the chat matches the page.
 const now=new Set(closedKeys);
 for(const k of Object.keys(seen.open)){if(next.open[k]||now.has(k)||was.has(k))continue;const [symbol,direction,at]=k.split('|');events.push({type:'VOID',key:k,position:{symbol,direction,at:Number(at)}})}
 next.closed=[...new Set([...closedKeys,...(seen.closed||[])])].slice(0,SEEN_CLOSED_MAX);
 return {events,seen:next};
}

/** Telegram text (plain, no parse mode) for one event; totals = the paper account's result (누적 손익, 잔고). */
export function paperAlertText(ev,totals=null){
 const x=ev.position||ev.trade||{},side=SIDE[x.direction]||'롱',head=`${PAPER_ALERT_LABEL} ${x.symbol||''}`.trim();
 const scorePart=fin(x.score)?` · 점수 ${x.score}점${x.grade?`(${x.grade}급)`:''}`:'';
 const tail='실제 주문 없음 (가상 매매)';
 if(ev.type==='OPEN'){
  const steps=fin(x.stepsPlanned)?` · ${x.filled||1}/${x.stepsPlanned}단계`:'';
  return [`🟢 ${head} ${side} 진입${x.leverage?` ${x.leverage}배`:''}`,
   `진입가 ${px(x.firstEntryPrice??x.averageEntryPrice)} · ${kst(x.at)} 체결${steps}`,
   `증거금 $${fin(x.openMarginUSD??x.marginUSD)?Number(x.openMarginUSD??x.marginUSD).toFixed(2):'—'}${scorePart}`,
   `익절 ${px(x.tpPrice)}${fin(x.nextAddPrice)?` · 다음 추매 ${px(x.nextAddPrice)}`:''}${fin(x.linePrice)?` · 마지막 선 ${px(x.linePrice)}`:''}`,tail].join('\n');
 }
 if(ev.type==='ADD')return [`➕ ${head} ${side} 추매 ${x.filled}/${x.stepsPlanned}단계`,
  `평단 ${px(x.averageEntryPrice)} · 증거금 $${fin(x.openMarginUSD)?Number(x.openMarginUSD).toFixed(2):'—'}`,
  `익절 ${px(x.tpPrice)}${fin(x.nextAddPrice)?` · 다음 추매 ${px(x.nextAddPrice)}`:''}`,tail].join('\n');
 if(ev.type==='VOID')return [`↩️ ${head} ${side} 진입 취소`,`${kst(x.at)} 진입 알림은 무효입니다 · 다시 계산한 결과 들어가지 않은 진입입니다 (동시 보유 한도 등)`,tail].join('\n');
 if(ev.type==='PARTIAL')return [`💰 ${head} ${side} 일부 익절${fin(ev.amountUSD)?` · 지금까지 확정 ${usd(ev.amountUSD)}`:''}`,
  `남은 수량은 트레일링${fin(x.runner?.bePrice)?` · 본전 ${px(x.runner.bePrice)}`:''}`,tail].join('\n');
 const pnl=Number(x.pnlUSD),icon=pnl>0?'✅':pnl<0?'❌':'➖';
 const lines=[`${icon} ${head} ${side} 청산 ${usd(pnl)}${fin(x.pnlKRW)?` (${krw(x.pnlKRW)})`:''}`,
  `${REASON_KO[x.reason]||x.reason||'청산'} · 보유 ${hold(x.holdMin)}${x.steps?` · ${x.steps}단계`:''}`,
  `진입 ${kst(x.at)} → 청산 ${kst(x.exitAt)}`];
 if(totals&&fin(totals.pnlUSD))lines.push(`누적 가상 손익 ${usd(totals.pnlUSD)}${fin(totals.pnlKRW)?` (${krw(totals.pnlKRW)})`:''} · 잔고 ${won(totals.equityKRW)}`);
 lines.push(tail);
 return lines.join('\n');
}

/** Texts for one tick, at most max (the rest counted in one last line). */
export function paperAlertTexts(events,totals,{max=PAPER_ALERT_MAX_PER_TICK}={}){
 const out=events.slice(0,max).map(e=>paperAlertText(e,totals));
 if(events.length>max)out.push(`${PAPER_ALERT_LABEL} 알림 ${events.length-max}건 더 있음 · 가상 - Gate 화면에서 확인\n실제 주문 없음 (가상 매매)`);
 return out;
}

/** Once: the moment the whole account would have been gone on the real one (gate_paper.mjs result.gone). */
export function paperGoneText(gone){
 return `${PAPER_ALERT_LABEL} ❗ 계좌가 바닥난 순간이 있었습니다\n${kst(gone.at)} · 남은 돈 ${usd(gone.equityUSD).replace('+','')} · 들고 있던 금액 $${Math.round(Number(gone.heldUSD)||0).toLocaleString('en-US')}\n실계좌였다면 이때 전부 강제 청산되어 끝났습니다. 이 뒤의 성적은 참고만 하세요.\n실제 주문 없음 (가상 매매)`;
}

export const PAPER_SUMMARY_TITLE='🧪 가상 Gate';
/** Positions listed one by one in the summary: there is no limit on their number since 2026-12-25. */
export const PAPER_SUMMARY_SHOW=8;
const kstDayOf=t=>new Date(Number(t)+9*3600000).toISOString().slice(0,10);
// A paper position as a row of the real account's summary (account_alerts.mjs formatPositionsSummary): unrealized, ROI on the
// paper margin, mark and average, what a partial take already realized, the scalp score and the ladder step / next add.
/** 남은 시간 (user 2026-12-15 "보유중인 포지션에 대해서 보유 시간 / 최대 보유 시간 이렇게 알려주면 좋겠어", then "차라리 남은 시간을
 * 표시 하면 좋겠따 07:27 이런식으로"): hours:minutes until the hold limit closes the position (16 h from the entry, or the earlier
 * of 4 h after the last add once every step is filled / the runner's own limit, named in brackets). Null without a limit. */
export function paperHoldText(p,{now=Date.now()}={}){
 const capAt=Number(p?.holdCapAt);
 if(!(capAt>0))return null;
 const m=Math.max(0,Math.floor((capAt-now)/60000)),hhmm=`${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`;
 const dur=x=>{x=Math.round(x);const h=Math.floor(x/60),r=x%60;return h?(r?`${h}시간 ${r}분`:`${h}시간`):`${r}분`};
 const rule=Number(p.holdCapRuleMin)>0?dur(p.holdCapRuleMin):null;
 const why=p.holdCapKind==='FULL_STEP'&&rule?` (마지막 추매 후 ${rule})`:p.holdCapKind==='RUNNER'&&rule?` (익절 후 남은 물량 ${rule})`:'';
 return `${hhmm}${why}`;
}

const paperSummaryRow=(p,now)=>({
 holdText:paperHoldText(p,{now}),
 symbol:p.symbol,direction:p.direction,origin:'scalp',
 unrealized:fin(p.unrealizedUSD)?Number(p.unrealizedUSD):null,roePct:fin(p.unrealizedPct)?Number(p.unrealizedPct):null,margin:p.openMarginUSD,
 mark:p.currentPrice,avg:p.averageEntryPrice,
 realizedOpen:p.runner&&fin(p.realizedOpenUSD)?{netUSD:Number(p.realizedOpenUSD),closes:1}:null,
 scalpMeta:fin(p.score)||p.grade?{score:fin(p.score)?Number(p.score):null,grade:p.grade||null}:null,
 scalpLadder:{step:Number(p.filled)||1,of:Number(p.stepsPlanned)||0,
  tpPrice:!p.runner&&fin(p.tpPrice)&&Number(p.tpPrice)>0?Number(p.tpPrice):null,
  runner:p.runner?{bePrice:fin(p.runner?.bePrice)?Number(p.runner.bePrice):null,peakPrice:fin(p.runner?.peakPrice)?Number(p.runner.peakPrice):null,trailPct:fin(p.runner?.trailPct)?Number(p.runner.trailPct):null}:null,
  plannedAdds:!p.runner&&fin(p.nextAddPrice)&&Number(p.nextAddPrice)>0?[{price:Number(p.nextAddPrice)}]:[]},
});

/**
 * The hourly paper position summary (user 2026-12-14 19:08 KST "아니면 실시간으로 오게는 하는데 자주는 말고"; 19:15 KST "요약을
 * 보내줄 때 실계좌 알림 내용 처럼 보내주기만 하면 될 것 같은데"): the real account's 💼 summary (stacked, as the Gate one) with
 * the title 🧪 가상 Gate, today's (KST) paper realized result, the paper balance and a 가상 line last. Once in each KST hour while
 * the paper account holds a position, never with none. Prices are the last closed Gate 5m bar's. HTML (bold), like the real one.
 * @returns {string|null}
 */
export function paperSummaryText(result,{now=Date.now()}={}){
 const list=Array.isArray(result?.positions)?result.positions:[];
 if(!list.length)return null;
 const today=kstDayOf(now);
 const closedToday=(Array.isArray(result?.recent)?result.recent:[]).filter(t=>fin(t?.exitAt)&&kstDayOf(t.exitAt)===today&&fin(t?.pnlUSD));
 const dayRealized=closedToday.length?closedToday.reduce((a,t)=>a+Number(t.pnlUSD),0):0;
 const text=formatPositionsSummary(list.map(p=>paperSummaryRow(p,now)),{dailyPnlUSD:Math.round(dayRealized*100)/100,title:PAPER_SUMMARY_TITLE,layout:'stacked',show:PAPER_SUMMARY_SHOW});
 const bal=fin(result?.equityKRW)?`잔고 ${won(result.equityKRW)}${fin(result?.pnlUSD)?` (누적 ${usd(result.pnlUSD)})`:''}`:null;
 return [text,'',...(bal?[bal]:[]),'🧪 가상 매매 · 실제 주문 없음'].join('\n');
}
