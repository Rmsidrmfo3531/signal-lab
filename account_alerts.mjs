// Real-account Telegram operations & alerts (user 2026-11-20):
//  - #2 Combined manual + copy real-time risk alerts (margin usage % & unrealized loss %)
//  - #5 Daily closing summary report (00:00 KST, plus on-demand /report)
//  - #6 Private-chat Telegram bot commands (/status, /pause, /resume, /close + /confirm, /report, /help)
//    2026-11-23 (user decision (c)): /resume and /size are 2-step too (/confirm within 60 s); /resume never releases
//    the copy loss-limit stop (screen COPY_RESUME only); commands older than the process start or 2 minutes are dropped.
//  - #7 Position ROI milestone alerts (manual + copy)
//  - #8 Copy entry/add skip alert toggle + 5-min deduplication
// Never emits scan signals; only operates on confirmed real-account state & authorized private chat.
import fs from 'node:fs';
import path from 'node:path';
import {randomInt} from 'node:crypto';
import {atomicWriteStore,readStore} from './persistence.mjs';
import {createTelegramNetworkRecovery} from './telegram_transport.mjs';
import {displaySymbol} from './public/symbol_display.js';
import {reasonLabel} from './public/scalp_reasons.js';
import {tradeNet,ownerOf,SETTLED_SOURCES} from './pnl_attribution.mjs';
import {GATE_FLAT_SETTLE_WAIT_MS,GATE_FLAT_STALE_MS,GATE_FLAT_RECENT_MS,summarizeGateRealized,formatGateFlatAlert} from './gate_flat_alert.mjs';

export const ACCOUNT_ALERTS_DEFAULTS=Object.freeze({
 riskAlerts:true,
 marginWarnPcts:[50,70],
 lossWarnPcts:[10,20],
 dailyReport:true,
 roiAlerts:true,
 profitRoiPcts:[50,100,200],
 lossRoiPcts:[30,50,75],
 positionSummaryAlerts:true,
 positionSummaryIntervalMin:1,
 positionSummaryMinDeltaUSD:0,
 skipAlerts:true,
 remoteCommands:true,
});

export const WEAK_SUMMARY_MOVE_DEFAULTS=Object.freeze({
 posRoePct:5,
 posUsd:15,
 totalRoePct:3,
 totalUsd:30,
});

const KST_MS=9*3600000;
const RISK_COOLDOWN_MS=30*60000;
const SKIP_DEDUP_MS=5*60000;
const CONFIRM_TTL_MS=60000;
const COMMAND_MAX_AGE_MS=120000;
const NOISY_SKIPS=new Set(['NOT_COPIED','COPY_OFF','MONITOR_RESTART_SNAPSHOT','STALE_MESSAGE']);

export const kstDay=t=>new Date(Number(t)+KST_MS).toISOString().slice(0,10);
const money=v=>{const n=Number(v);return v==null||!Number.isFinite(n)?'—':`${n>=0?'+':'−'}$${Math.abs(n).toFixed(2)}`};
const usd=v=>{const n=Number(v);return v==null||!Number.isFinite(n)?'—':`$${n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}`};
const px=v=>{const n=Number(v);return Number.isFinite(n)&&n>0?String(+n.toPrecision(6)):'—'};
const sideKo=d=>d==='LONG'?'🟢 롱':d==='SHORT'?'🔴 숏':String(d||'');
const originKo=o=>o==='copy'?'카피':o==='net'?'급락 그물':o==='weak'?'처진 알트 숏':'수동';
const err=msg=>Object.assign(Error(msg),{code:'INVALID_ACCOUNT_ALERTS',httpStatus:400});

const escHtml=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const isHtmlMessage=s=>/<(?:b|i|u|s|a|pre|code|blockquote)\b[^>]*>[\s\S]*<\/(?:b|i|u|s|a|pre|code|blockquote)>/.test(String(s||''));

const markPx=v=>{
 const n=Number(v);
 if(!Number.isFinite(n)||!(n>0))return null;
 if(n>=1000)return `$${Number(n.toFixed(1)).toLocaleString('en-US',{maximumFractionDigits:2})}`;
 return `$${+n.toPrecision(6)}`;
};

function positionRowParts(p){
 const sym=displaySymbol(p?.symbol||p?.venueSymbol||'');
 const dir=String(p?.direction||p?.side||'').toUpperCase();
 const side=dir==='LONG'?'롱':dir==='SHORT'?'숏':'';
 const u=Number(p?.unrealized);
 const hasU=p?.unrealized!=null&&Number.isFinite(u);
 const pnl=hasU?`${u>=0?'+':'-'}$${Math.abs(u).toFixed(2)}`:'—';
 let roeNum=Number(p?.roePct);
 if((p?.roePct==null||!Number.isFinite(roeNum))&&hasU&&Number(p?.margin)>0)roeNum=u/Number(p.margin)*100;
 const roe=Number.isFinite(roeNum)?`${roeNum>=0?'+':'-'}${Math.abs(roeNum).toFixed(1)}%`:null;
 const dot=!hasU?'⚪':u>0?'🟢':u<0?'🔴':'⚪';
 const mark=markPx(p?.mark??p?.markPrice??p?.price);
 const entry=markPx(p?.avg??p?.avgPrice??p?.entryPrice??p?.entry);
 return {sym,side,u:hasU?u:null,pnl,roe,dot,mark,entry};
}

export function formatPositionPnlLine(p){
 const r=positionRowParts(p);
 const sidePart=r.side?` [${r.side}]`:'';
 const roe=r.roe?` (${r.roe})`:'';
 return `${r.dot} <b>${escHtml(r.sym)}</b>${sidePart}   ${r.pnl}${roe}`;
}

const FIG_SPACE='\u2007';
const EN_SPACE='\u2002';
const THIN_SPACE='\u2009';
const padFig=(s,len)=>FIG_SPACE.repeat(Math.max(0,len-String(s??'').length))+String(s??'');
const tabMinus=s=>String(s??'').replace(/^-/,'−');
const PROP_WIDTHS={I:30,J:48,L:54,F:56,E:58,T:60,P:62,S:62,Z:60,R:64,A:66,B:66,K:66,V:66,X:66,Y:66,C:68,D:70,G:70,H:70,N:70,U:70,O:72,Q:72,M:88,W:92,'1':52};
function propWidth(s){
 let w=0;
 for(const ch of String(s??'')){
  if(PROP_WIDTHS[ch]!=null)w+=PROP_WIDTHS[ch];
  else if(ch>='0'&&ch<='9')w+=56;
  else if(/[\uAC00-\uD7A3]/.test(ch))w+=94;
  else w+=60;
 }
 return w;
}
function propPadSuffix(s,targetWidth){
 const gap=Math.max(0,targetWidth-propWidth(s));
 const en=Math.floor(gap/50);
 const thin=Math.round((gap-en*50)/20);
 return EN_SPACE.repeat(en)+THIN_SPACE.repeat(thin);
}

export function formatPositionCell(p,now=Date.now()){
 const r=positionRowParts(p);
 const symRaw=r.sym||'—';
 const sidePart=r.side?` · ${r.side}`:'';
 const markPart=r.mark?` │ 현재가 ${escHtml(r.mark)}`:'';
 const entryPart=r.entry?` │ 진입가 ${escHtml(r.entry)}`:'';
 const pnl=tabMinus(r.pnl);
 const roe=r.roe?tabMinus(r.roe):null;
 const line1=`${r.dot} <b>${escHtml(symRaw)}</b>${sidePart}${markPart}${entryPart}`;
 const ro=p?.realizedOpen,roNet=ro&&ro.netUSD!=null&&String(ro.netUSD).trim()!==''&&Number.isFinite(Number(ro.netUSD))?Number(ro.netUSD):null;
 // Partial closes of a still-open position, after fees and funding (user 2026-11-30, BTW).
 const realized=roNet!=null&&(ro.closes>0||roNet!==0)?` │ 실현 ${escHtml(tabMinus(`${roNet>=0?'+':'-'}$${Math.abs(roNet).toFixed(2)}`))}`:'';
 const line2=`   <b>${escHtml(pnl)}</b>${roe?` │ ${escHtml(roe)}`:''}${realized}`;
 const score=summaryScore(p);
 const metaLine=score?'\n   '+score:'';
 const sl=p?.origin==='scalp'?p?.scalpLadder:null;
 let line3='';
 if(sl){
  const fmtP=v=>Number.isFinite(Number(v))&&Number(v)>0?`$${+Number(v).toPrecision(5)}`:'—';
  if(sl.runner){
   line3=`\n   🏃 단타 반익절 러너 (추매 종료${sl.runner.bePrice?` · 본전스탑 ${escHtml(fmtP(sl.runner.bePrice))}`:''})`;
  }else if(Array.isArray(sl.plannedAdds)&&sl.plannedAdds.length){
   const levels=sl.plannedAdds.map(a=>`${a.zone?'⚡':''}${fmtP(a.price)}`).join(' → ');
   line3=`\n   📍 단타 ${sl.step}/${sl.of}단계 · 추매 예정 ${escHtml(levels)}`;
  }else if(sl.of>0&&sl.step>=sl.of){
   line3=`\n   📍 단타 ${sl.step}/${sl.of}단계 · 추매 완료`;
  }
 }
 const hold=summaryHold(p,now);
 return `${line1}\n${line2}${metaLine}${line3}${hold?'\n   '+hold:''}`;
}

// Entry alerts retain the setup explanation. Repeated position summaries keep only the score and grade.
function summaryScore(p){
 const sm=p?.origin==='scalp'?p.scalpMeta:null;
 if(!sm)return '';
 const grade=sm.grade?sm.grade+'급':'';
 const text=sm.score!=null&&Number.isFinite(Number(sm.score))?Number(sm.score)+'점'+(grade?'('+grade+')':''):grade;
 return text?'🎯 단타 <b>'+escHtml(text)+'</b>':'';
}
function summaryHold(p,now){
 if(typeof p?.holdText==='string'&&p.holdText)return '⏱ 남은 시간 '+escHtml(p.holdText);
 const at=p?.origin==='scalp'?p.scalpLadder?.holdUntil:null;
 if(!Number.isFinite(at)||at<=0)return '';
 const ms=at-now,m=Math.floor(ms/60000),h=Math.floor(m/60);
 const text=ms<=0?'기한 도달':m<1?'1분 미만':[h?h+'시간':'',m%60?m%60+'분':''].filter(Boolean).join(' ');
 return '⏱ 남은 유지 시간 <b>'+text+'</b>';
}

const posMarginOf=p=>{
 for(const v of [p?.venueMargin,p?.margin,p?.initialMargin]){
  const n=Number(v);if(v!=null&&Number.isFinite(n)&&n>0)return n;
 }
 return null;
};
const posAddMarginOf=(p,totalMargin)=>{
 const sl=p?.origin==='scalp'?p?.scalpLadder:null;
 if(!sl)return null;
 if(sl.addMarginUSD!=null&&Number.isFinite(Number(sl.addMarginUSD))&&Number(sl.addMarginUSD)>=0)return Number(sl.addMarginUSD);
 if(Number.isFinite(Number(sl.step))&&Number(sl.step)<=1)return 0;
 if(totalMargin!=null&&sl.initialMarginUSD!=null&&Number.isFinite(Number(sl.initialMarginUSD))&&Number(sl.initialMarginUSD)>0){
  return Math.max(0,totalMargin-Number(sl.initialMarginUSD));
 }
 return null;
};

// Stacked layout (user 2026-12-11 "이런식으로 나오니까 보기가 힘든데 가시성 좋게"): on a phone the one-line
// "현재가 │ 진입가" row wrapped mid-value. One fact per short line, no leading indent, so nothing breaks in the middle.
export function formatPositionCellStacked(p,now=Date.now()){
 const r=positionRowParts(p);
 const head=`${r.dot} <b>${escHtml(r.sym||'—')}${r.side?` ${r.side}`:''}</b>`;
 const pnl=r.u!=null?`<b>${escHtml(tabMinus(r.pnl))}</b>${r.roe?` (${escHtml(tabMinus(r.roe))})`:''}`:'';
 const lines=[pnl?`${head}  ${pnl}`:head];
 if(r.mark)lines.push(`현재가 ${escHtml(r.mark)}`);
 if(r.entry)lines.push(`진입가 ${escHtml(r.entry)}`);
 const m=posMarginOf(p);
 const addM=posAddMarginOf(p,m);
 if(m!=null){
  lines.push(addM!=null?`증거금 <b>${escHtml(usd(m))}</b> · 추매 <b>${escHtml(usd(addM))}</b>`:`증거금 <b>${escHtml(usd(m))}</b>`);
 }else if(addM!=null){
  lines.push(`추매 증거금 <b>${escHtml(usd(addM))}</b>`);
 }
 const ro=p?.realizedOpen,roNet=ro&&ro.netUSD!=null&&String(ro.netUSD).trim()!==''&&Number.isFinite(Number(ro.netUSD))?Number(ro.netUSD):null;
 if(roNet!=null&&(ro.closes>0||roNet!==0))lines.push(`부분 실현 ${escHtml(tabMinus(`${roNet>=0?'+':'-'}$${Math.abs(roNet).toFixed(2)}`))}`);
 if(p?.origin==='manual')lines.push('✋ <b>수동 매매</b>');
 const score=summaryScore(p);
 if(score)lines.push(score);
 if(p?.origin==='scalp'&&Number(p?.manualQty)>0){
  const mm=Number(p?.manualMarginUSD);
  lines.push(Number.isFinite(mm)&&mm>0?`✋ <b>수동 혼합</b> · 수동 증거금 <b>${escHtml(usd(mm))}</b>`:'✋ <b>수동 혼합</b>');
 }
 const sl=p?.origin==='scalp'?p?.scalpLadder:null;
 if(sl){
  const fmtP=v=>Number.isFinite(Number(v))&&Number(v)>0?`$${+Number(v).toPrecision(5)}`:'—';
  if(sl.runner){
   lines.push(`🏃 러너 (추매 끝)${sl.runner.bePrice?` · 본전스탑 ${escHtml(fmtP(sl.runner.bePrice))}`:''}`);
   const pk=Number(sl.runner.peakPrice),tr=Number(sl.runner.trailPct),be=Number(sl.runner.bePrice);
   if(pk>0&&tr>0){
    const dir=p?.direction==='SHORT'?-1:1;
    const raw=dir>0?pk*(1-tr/100):pk*(1+tr/100);
    const stop=be>0?(dir>0?Math.max(be,raw):Math.min(be,raw)):raw;
    lines.push(`└ 트레일 스탑 ${escHtml(fmtP(stop))} (${dir>0?'고점':'저점'} ${escHtml(fmtP(pk))} · ${escHtml(String(+tr.toFixed(2)))}%)`);
   }
  }else{
   if(Array.isArray(sl.plannedAdds)&&sl.plannedAdds.length){
    lines.push(`📍 ${sl.step}/${sl.of}단계 · 다음 추매`);
    lines.push(`└ ${escHtml(sl.plannedAdds.map(a=>`${a.zone?'⚡':''}${fmtP(a.price)}`).join(' → '))}`);
   }else if(sl.of>0&&sl.step>=sl.of){
    lines.push(`📍 ${sl.step}/${sl.of}단계 · 추매 완료`);
   }
   const tp=Number(sl.tpPrice),mk=Number(p?.mark);
   if(tp>0){
    const dir=p?.direction==='SHORT'?-1:1;
    const hit=mk>0&&dir*(mk-tp)>=0;
    lines.push(hit
     ?`🏃 러너 전환 대기 · 익절가 ${escHtml(fmtP(tp))} 도달`
     :sl.holdUntil?`💰 익절가 ${escHtml(fmtP(tp))}`:`⏳ 러너 전 (일반 보유) · 익절가 ${escHtml(fmtP(tp))}`);
   }else if(sl.of>0){
    lines.push('⏳ 러너 전 (일반 보유)');
   }
  }
 }
 const hold=summaryHold(p,now);
 if(hold)lines.push(hold);
 return lines.join('\n');
}

export function formatPositionsTable(positions=[],now=Date.now()){
 const list=Array.isArray(positions)?positions:[];
 return list.map(p=>formatPositionCell(p,now)).join('\n\n');
}

// dailySettling (daily_pnl.mjs status().settling): a close was just seen and the exchange income has not moved yet, so
// today's figure may not include it (user 2026-12-08). The figure itself is never estimated.
export const DAILY_SETTLING_NOTE=' (방금 청산분 정산 대기)';
export function formatPositionsSummary(positions=[],{dailyPnlUSD=null,dailySettling=false,title=null,layout=null,show=Infinity,weakDayUSD=null,now=Date.now()}={}){
 const list=Array.isArray(positions)?positions:[];
 if(layout==='stacked')return formatPositionsSummaryStacked(list,{dailyPnlUSD,dailySettling,title,show,weakDayUSD,now});
 const dayVal=dailyPnlUSD!=null&&String(dailyPnlUSD).trim()!==''&&Number.isFinite(Number(dailyPnlUSD))?Number(dailyPnlUSD):null;
 const fmtSigned=v=>`${v>=0?'+':'−'}$${Math.abs(v).toFixed(2)}`;
 const note=dailySettling===true?DAILY_SETTLING_NOTE:'';
 if(!list.length){
  const who=title?`${escHtml(title)} `:'';
  return dayVal!=null
   ?`${who}보유 중인 포지션이 없습니다.\n📅 오늘 실현 PnL: <b>${fmtSigned(dayVal)}</b>${note}`
   :`${who}보유 중인 포지션이 없습니다.`;
 }
 const sorted=[...list].sort((a,b)=>(Number(b?.unrealized)||0)-(Number(a?.unrealized)||0));
 const hasTotal=sorted.some(p=>p?.unrealized!=null&&Number.isFinite(Number(p.unrealized)));
 const totalVal=hasTotal?sorted.reduce((s,p)=>s+(Number(p?.unrealized)||0),0):null;
 const totalText=hasTotal?` · 합계 <b>${fmtSigned(totalVal)}</b>`:'';
 const lines=[`💼 <b>${title?`${escHtml(title)} `:''}포지션 (${sorted.length}개)</b>${totalText}`];
 if(dayVal!=null){
  const combined=hasTotal?` · 미실현 포함 <b>${fmtSigned(dayVal+totalVal)}</b>`:'';
  lines.push(`📅 오늘 실현 <b>${fmtSigned(dayVal)}</b>${note}${combined}`);
 }
 lines.push('',formatPositionsTable(sorted,now));
 return lines.join('\n');
}

function formatPositionsSummaryStacked(list,{dailyPnlUSD=null,dailySettling=false,title=null,show=Infinity,weakDayUSD=null,now=Date.now()}={}){
 const dayVal=dailyPnlUSD!=null&&String(dailyPnlUSD).trim()!==''&&Number.isFinite(Number(dailyPnlUSD))?Number(dailyPnlUSD):null;
 const fmtSigned=v=>`${v>=0?'+':'−'}$${Math.abs(v).toFixed(2)}`;
 const note=dailySettling===true?DAILY_SETTLING_NOTE:'';
 // 오늘 실현 is of the whole account. The positions of 처진 알트 숏 are in a message of their own, so its part of the figure is named.
 const weakDay=Number(weakDayUSD),ofWeak=weakDayUSD!=null&&Number.isFinite(weakDay)&&Math.abs(weakDay)>=.005?` (처진 알트 숏 ${fmtSigned(weakDay)} 포함)`:'';
 const who=title?`${escHtml(title)} `:'';
 if(!list.length){
  return dayVal!=null
   ?`💼 <b>${who}포지션 없음</b>\n오늘 실현 <b>${fmtSigned(dayVal)}</b>${ofWeak}${note}`
   :`💼 <b>${who}포지션 없음</b>`;
 }
 const sorted=[...list].sort((a,b)=>(Number(b?.unrealized)||0)-(Number(a?.unrealized)||0));
 const hasTotal=sorted.some(p=>p?.unrealized!=null&&Number.isFinite(Number(p.unrealized)));
 const totalVal=hasTotal?sorted.reduce((s,p)=>s+(Number(p?.unrealized)||0),0):null;
 const manualCount=sorted.filter(p=>p?.origin==='manual').length;
 const scalpCount=sorted.filter(p=>p?.origin==='scalp').length;
 const countSplit=manualCount>0?(scalpCount>0?` (단타 ${scalpCount} · 수동 ${manualCount})`:` (수동 ${manualCount})`):'';
 const lines=[`💼 <b>${who}포지션 ${sorted.length}개</b>${countSplit}`];
 // 급락 그물 can hold dozens at once: one line for all of them, the page lists each.
 const nets=sorted.filter(p=>p?.origin==='net');
 if(hasTotal)lines.push(`미실현 <b>${fmtSigned(totalVal)}</b>`);
 if(dayVal!=null){
  lines.push(`오늘 실현 <b>${fmtSigned(dayVal)}</b>${ofWeak}${note}`);
  if(hasTotal)lines.push(`오늘 합계 <b>${fmtSigned(dayVal+totalVal)}</b>`);
 }
 const margins=sorted.map(posMarginOf).filter(v=>v!=null);
 const totalMargin=margins.length?margins.reduce((a,b)=>a+b,0):null;
 const addMargins=sorted.map(p=>posAddMarginOf(p,posMarginOf(p))).filter(v=>v!=null);
 const totalAddMargin=addMargins.length?addMargins.reduce((a,b)=>a+b,0):null;
 const manualMargin=sorted.reduce((s,p)=>s+(p?.origin==='manual'?(posMarginOf(p)||0):(Number(p?.manualMarginUSD)>0?Number(p.manualMarginUSD):0)),0);
 if(totalMargin!=null){
  const parts=[];
  if(totalAddMargin!=null&&totalAddMargin>0)parts.push(`추매 <b>${escHtml(usd(totalAddMargin))}</b>`);
  if(manualMargin>0)parts.push(`수동 <b>${escHtml(usd(manualMargin))}</b>`);
  lines.push(parts.length?`총 증거금 <b>${escHtml(usd(totalMargin))}</b> (${parts.join(' · ')})`:`총 증거금 <b>${escHtml(usd(totalMargin))}</b>`);
 }
 if(nets.length)lines.push('',`🕸 <b>급락 그물 ${nets.length}개</b> · 미실현 <b>${fmtSigned(nets.reduce((s,p)=>s+(Number(p.unrealized)||0),0))}</b>`);
 // show: at most that many one by one, those with the most won or lost so far (a message has a longest length); the totals above are of all.
 const each=sorted.filter(p=>p?.origin!=='net'),big=p=>Math.abs(Number(p?.unrealized)||0),few=each.length>show?new Set([...each].sort((a,b)=>big(b)-big(a)).slice(0,show)):null;
 for(const p of each)if(!few||few.has(p))lines.push('',formatPositionCellStacked(p,now));
 if(few)lines.push('',`외 ${each.length-few.size}개는 화면에서 볼 수 있습니다`);
 return lines.join('\n');
}

/** 처진 알트 숏 in a message of its own every minute, apart from the positions held by hand (Sung 2026-12-25 17:56 KST "1분마다
 * 수동포지션과 별개로 알림이 오는데 대신 더 간략하게 보여줘 종목과 수익률만, 어차피 알트는 모두 숏이니까" and "증거금으로 분리하지 말고 그냥 처진
 * 알트숏으로 통합해줘"; 18:21 "이렇게 오지 말고 −$10.08 (−5.1%) 이런식으로"): one list, coin with its result and return on its margin (as in the
 * other summary), best return first, but its BTC on top (18:22 "btc 롱도 롱 글자를 지우고 맨위로 정렬하게": the head says it is a long);
 * the total in the same form.
 * The returns are those of the Gate.io app (Sung 2026-12-28 14:08 "gate앱이랑 똑같이 해야지 수익률"), worked out in gateSummaryFigures and the
 * same in the other summary; the one of all of them is on the same margins together. sinceUSD: what it made since it was turned on
 * (GateWeakLive.sinceArm), closed trades, fees and funding in it: the open result alone read as a profit on days the whole was a loss. */
export function formatWeakSummary(weaks=[],{sinceUSD=null}={}){
 const percent=v=>v===null?null:`${v>=0?'+':'-'}${Math.abs(v).toFixed(1)}%`;
 const rows=(Array.isArray(weaks)?weaks:[]).map(p=>{const r=positionRowParts(p),m=Number(p?.roeMargin),margin=m>0&&Number.isFinite(m)?m:posMarginOf(p);return {p,r,margin,pct:r.u!=null&&margin?r.u/margin*100:null}});
 const shorts=rows.filter(x=>x.p?.direction==='SHORT').sort((a,b)=>(b.pct??-1e9)-(a.pct??-1e9)),btc=rows.filter(x=>x.p?.direction!=='SHORT'),known=rows.filter(x=>x.r.u!=null);
 const result=(pnl,pct)=>`<b>${escHtml(tabMinus(pnl))}</b>${pct===null?'':` (${escHtml(tabMinus(percent(pct)))})`}`;
 const line=({r,pct})=>`${r.dot} <b>${escHtml(r.sym.replace(/[-_]?USDT$/,'')||'—')}</b>  ${result(r.pnl,pct)}`;
 // The return of all of it: on all of its margin, so only when every row is known.
 const sum=known.reduce((s,x)=>s+x.r.u,0),all=known.length&&rows.every(x=>x.pct!==null)?sum/rows.reduce((s,x)=>s+x.margin,0)*100:null;
 const since=sinceUSD!=null&&Number.isFinite(Number(sinceUSD))?Number(sinceUSD):null;
 return [`📉 <b>처진 알트 숏 ${shorts.length}개${btc.length?' + BTC 롱':''}</b>`,
  ...(known.length?[`미실현 ${result(money(sum),all)}`]:[]),
  ...(since===null?[]:[`켠 뒤 손익 <b>${escHtml(money(since))}</b> · 정리분·수수료·펀딩 포함`]),
  ...[...btc,...shorts].map(line)].join('\n');
}

function parseTierList(raw,lo,hi,field){
 if(!Array.isArray(raw))throw err(`${field} must be an array`);
 const nums=[...new Set(raw.map(Number).filter(v=>Number.isFinite(v)&&v>=lo&&v<=hi).map(v=>+v.toFixed(1)))].sort((a,b)=>a-b);
 if(nums.length>6)throw err(`${field}는 최대 6개 단계까지 설정할 수 있습니다`);
 return nums;
}

export function formatDailyReport({day,copyClosed=[],manualClosed=[],dailyByDay=null,equityUSD=null,openCount=0,liveToday=false}){
 // Results after fees (user 2026-11-30 "진행"): each row's net is realized + fees + funding as BingX settled it; a copy
 // record linked to a manual position (ratio follow) holds the user's own quantity and is counted as 수동.
 const confirmed=x=>SETTLED_SOURCES.has(x?.netSource)&&x?.netUSD!=null&&Number.isFinite(Number(x.netUSD));
 const onDay=list=>(Array.isArray(list)?list:[]).filter(x=>!x?.archivedFromHistory&&Number(x?.closedAt)>0&&kstDay(x.closedAt)===day&&confirmed(x));
 const all=[...onDay(copyClosed).map(x=>({x,o:ownerOf(x,'copy')})),...onDay(manualClosed).map(x=>({x,o:'manual'}))];
 const summarize=list=>{
  const v=list.map(({x})=>tradeNet(x)),n=v.length,wins=v.filter(t=>t.netUSD>0).length;
  const net=v.reduce((s,t)=>s+t.netUSD,0),fee=v.reduce((s,t)=>s+(t.feeUSD??0),0),gross=v.reduce((s,t)=>s+(t.grossUSD??t.netUSD),0);
  return {n,wins,wr:n?Math.round(wins/n*100):null,net,fee,gross};
 };
 const cp=summarize(all.filter(t=>t.o==='copy')),man=summarize(all.filter(t=>t.o==='manual'));
 const ledgerTotal=cp.net+man.net;
 const exchangeDay=dailyByDay&&Number.isFinite(Number(dailyByDay[day]))?Number(dailyByDay[day]):null;
 const items=[{label:'카피',s:cp},{label:'수동',s:man}].map(({label,s})=>({
  label,cnt:`${s.n}건`,wr:s.n?`${s.wr}%`:'—',net:s.n?money(s.net):'—',
 }));
 const cntW=Math.max(...items.map(x=>x.cnt.length));
 const wrW=Math.max(...items.map(x=>x.wr.length));
 const netW=Math.max(...items.map(x=>x.net.length));
 const rowLines=items.map(x=>`<b>${x.label}</b> │ ${padFig(x.cnt,cntW)} │ 승률 ${padFig(x.wr,wrW)} │ <b>${escHtml(padFig(x.net,netW))}</b>`);
 const feeLine=cp.n+man.n?`수수료 포함 순손익 · 총 ${escHtml(money(cp.gross+man.gross))} · 수수료 ${escHtml(money(cp.fee+man.fee))} (카피 ${escHtml(money(cp.fee))} · 수동 ${escHtml(money(man.fee))})`:null;
 const gap=exchangeDay!=null&&cp.n+man.n?exchangeDay-ledgerTotal:null;
 const lines=[
  `📊 <b>${liveToday?'오늘 중간 리포트':'일일 마감 리포트'} · ${escHtml(day)} KST</b>`,
  exchangeDay!=null?`거래소 실현 합계: <b>${escHtml(money(exchangeDay))}</b> (수수료·펀딩 포함)`:`원장 정산 합계: <b>${escHtml(money(cp.n+man.n?ledgerTotal:0))}</b> (수수료 포함)`,
  '',
  ...rowLines,
  ...(feeLine?[feeLine]:[]),
  ...(gap!=null&&Math.abs(gap)>=0.01?[`원장 미귀속 ${escHtml(money(gap))} (열린 포지션 부분 청산·날짜 경계 등)`]:[]),
  '',
  `현재 순자산: ${escHtml(usd(equityUSD))} · 보유 포지션 ${openCount}개`,
 ];
 return lines.join('\n');
}

/** Gate.io 하루 손익 (user 2026-12-13 "내일 자정마다 단타로 얼마나 벌었고 수동으로 얼마를 벌었고 총 얼마나 벌었는지 알려줘"):
 * the KST day's result of the Gate.io real account at midnight. 합계 is Gate's own account book (realized PnL + fees +
 * funding, scalp and manual together); 단타 is the scalp's own closed trades of that day (net after fees as Gate settled
 * them); 수동 is the rest (합계 - 단타), because the account book cannot be split by owner. With no account-book value
 * the total is unknown and only 단타 is shown. Display only: nothing here reads or changes a position or an order. */
export function formatGateDailyReport({day,scalpClosed=[],manualClosed=[],netClosed=[],weakClosed=[],weakByDay=null,dailyByDay=null,flowsByDay=null,late=false}){
 const onDay=list=>(Array.isArray(list)?list:[]).filter(x=>Number(x?.closedAt)>0&&kstDay(x.closedAt)===day);
 const sc=onDay(scalpClosed).filter(x=>x?.netUSD!=null&&Number.isFinite(Number(x.netUSD)));
 const scalpNet=Math.round(sc.reduce((a,x)=>a+Number(x.netUSD),0)*100)/100,wins=sc.filter(x=>Number(x.netUSD)>0).length;
 const manualCount=onDay(manualClosed).length;
 const total=dailyByDay&&dailyByDay[day]!=null&&Number.isFinite(Number(dailyByDay[day]))?Math.round(Number(dailyByDay[day])*100)/100:null;
 // 급락 그물 (gate_net_live.mjs) has its own record too, so it does not end up in 수동.
 const nc=onDay(netClosed).filter(x=>Number.isFinite(Number(x?.netUSD))),netNet=Math.round(nc.reduce((a,x)=>a+Number(x.netUSD),0)*100)/100;
 // 처진 알트 숏 (gate_weak_live.mjs) holds for days: what it did to the account that day (realized, fees, funding), not only its closes.
 const wk=onDay(weakClosed).filter(x=>x.direction==='SHORT'),weakDay=Number(weakByDay?.[day])||0,weakNet=Math.round(weakDay*100)/100,hasWeak=wk.length>0||weakNet!==0;
 const manualNet=total==null?null:Math.round((total-scalpNet-netNet-weakNet)*100)/100;
 const lines=[
  `📅 <b>하루 손익 · ${escHtml(day)}</b>`,
  '',
  `단타: <b>${escHtml(money(scalpNet))}</b> (${sc.length}건${sc.length?` · 승 ${wins}`:''})`,
  ...(nc.length?[`급락 그물: <b>${escHtml(money(netNet))}</b> (${nc.length}건 · 승 ${nc.filter(x=>Number(x.netUSD)>0).length})`]:[]),
  ...(hasWeak?[`처진 알트 숏: <b>${escHtml(money(weakNet))}</b>${wk.length?` (정리 ${wk.length}건 · 승 ${wk.filter(x=>Number(x.netUSD)>0).length})`:' (수수료·펀딩)'}`]:[]),
  `수동: <b>${escHtml(manualNet==null?'—':money(manualNet))}</b>${manualCount?` (${manualCount}건)`:''}`,
  `합계: <b>${escHtml(total==null?'—':money(total))}</b>`,
  // 입출금 (gate_capital_flows.mjs, Sung 2026-12-19): money moved in or out that day, shown apart and never in the 합계.
  ...(flowsByDay&&Number.isFinite(Number(flowsByDay[day]))&&Number(flowsByDay[day])!==0?[`입출금: ${escHtml(money(Math.round(Number(flowsByDay[day])*100)/100))} <i>(손익에 넣지 않음)</i>`]:[]),
  '',
  total==null?'Gate 거래 내역을 읽지 못해 합계와 수동을 계산하지 못했습니다.':`수수료·펀딩 포함 · 합계는 Gate 거래 내역 기준 · 수동은 합계에서 ${['단타',...(nc.length?['급락 그물']:[]),...(hasWeak?['처진 알트 숏']:[])].join('·')}${nc.length||hasWeak?'을':'를'} 뺀 값`,
  ...(late?['(자정 직후 거래 내역이 늦게 읽혀 마지막 몇 분 청산분이 빠졌을 수 있습니다)']:[]),
 ];
 return lines.join('\n');
}

export function formatStatusReply({equityUSD,availableUSD,positions=[],copy,marginUsage=null}){
 const list=Array.isArray(positions)?positions:[];
 const totalMargin=list.reduce((s,p)=>s+(Number(p.margin)||0),0);
 const totalUnreal=list.reduce((s,p)=>s+(Number(p.unrealized)||0),0);
 const marginPct=equityUSD>0?totalMargin/equityUSD*100:null;
 const copyState=copy?.killed?'⛔ 손실 한도 정지':!copy?.enabled?'○ 카피 꺼짐':copy?.controls?.cooldownActive?`⏸ 쿨다운 (${copy.controls.cooldownLeftMin}분 남음)`:copy?.armed?'● 활성화':'○ 비활성';
 const lines=[
  `📋 <b>실계좌 현황</b>`,
  `순자산 ${usd(equityUSD)} · 가용 ${usd(availableUSD)}`,
  `증거금 ${usd(totalMargin)}${marginPct!=null?` (${marginPct.toFixed(1)}%)`:''} · 미실현 ${money(totalUnreal)}`,
  `카피 상태: ${copyState}${copy?.traderBalanceUSD?` · 기준 $${Number(copy.traderBalanceUSD).toLocaleString()}`:''}`,
 ];
 // Exchange margin usage (real_margin_alert.mjs, user decision 2026-11-24 17:34): used margin ÷ equity, alert only.
 const mu=marginUsage?.current;
 if(mu&&Number.isFinite(Number(mu.pct))){
  const lv=Array.isArray(marginUsage.levels)&&marginUsage.levels.length?`경보 ${marginUsage.levels.join('·')}%`:'경보 꺼짐';
  lines.splice(3,0,`증거금 사용률(거래소) ${Number(mu.pct).toFixed(1)}% · ${lv} (알림만)`);
 }
 if(!list.length)lines.push('보유 포지션 없음');
 else{
  const sorted=[...list].sort((a,b)=>(Number(b?.unrealized)||0)-(Number(a?.unrealized)||0));
  lines.push('',`<b>보유 포지션 (${sorted.length}개)</b>`,formatPositionsTable(sorted.slice(0,20)));
  if(sorted.length>20)lines.push(`…외 ${sorted.length-20}개`);
 }
 return lines.join('\n');
}

export function formatScalpStatusReply(rt,{now=Date.now()}={}){
 if(!rt)return '⚠️ 테스트넷 단타 상태를 조회하지 못했습니다.';
 const state=rt.mode!=='TESTNET'?'○ 꺼짐 (TESTNET 아님)':!rt.armed?'○ 비활성':rt.blocked?`■ 진입 중지 (${reasonLabel(rt.blocked)})`:rt.scanning?'● 5분봉 스캔 진행 중':'● 활성화 (5분 감시 중)';
 const rules=[
  `4H 추세: ${rt.trendMode==='on'?'역추세 차단':rt.trendMode==='off'?'미사용':'기록만'}`,
  `손절: ${rt.stopLossEnabled?'ON':'무손절'}`,
  `반복추매: ${rt.repeatedScaleIn?'ON':'OFF'}`,
  `보유: ${rt.open??0}개`,
 ].join(' · ');
 const ls=rt.lastScan;
 let scanLine='마지막 스캔: 아직 기록 없음 (다음 5분봉 마감 대기)';
 if(ls?.at){
  const kstTime=new Date(Number(ls.at)+KST_MS).toISOString().slice(5,16).replace('T',' ');
  const ageMin=Math.max(0,Math.floor((now-Number(ls.at))/60000));
  const denom=Number(rt.universeCount)||Number(ls.checked)||0;
  const det=(Number(ls.signals)||0)+(Number(ls.zoneSignals)||0);
  const extras=[
   ls.failed>0?`실패 ${ls.failed}건${ls.lastFailure?`(${ls.lastFailure})`:''}`:null,
   ls.error?`오류 ${ls.error}`:null,
  ].filter(Boolean).join(' · ');
  scanLine=`마지막 스캔: ${kstTime} KST (${ageMin===0?'방금':ageMin+'분 전'}) · 검사 ${ls.checked??0}/${denom}종목 · 감지 ${det}건 · 진입 ${ls.entered??0}건${extras?' · ⚠️ '+extras:''}`;
 }
 return ['⚡ 테스트넷 단타 현황',`상태: ${state}`,rules,scanLine].join('\n');
}

const finiteOrNull=v=>v!=null&&Number.isFinite(Number(v))?Number(v):null;
function sanitizeVenueFlat(raw){
 const out={};
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return out;
 for(const [venue,v] of Object.entries(raw)){
  if(!v||typeof v!=='object')continue;
  const p=v.pending&&typeof v.pending==='object'&&finiteOrNull(v.pending.since)!=null&&finiteOrNull(v.pending.lastSeenAt)!=null
   ?{since:Number(v.pending.since),lastSeenAt:Number(v.pending.lastSeenAt)}:null;
  out[venue]={seenAt:finiteOrNull(v.seenAt),sig:typeof v.sig==='string'&&v.sig?v.sig:null,count:finiteOrNull(v.count)??0,pending:p};
 }
 return out;
}

export class AccountAlerts{
 // 포지션 모두 종료 (checkAllClosed), in memory only: per venue, the read time of the newest read taken in (an older read that
 // arrives later is ignored) and when "positions seen" was last written to disk (written on a change, else once a minute).
 #flatReadAt=new Map();
 #flatSavedAt=new Map();
 constructor({directory=null,fileName='account-alerts.json',now=()=>Date.now(),log=()=>{},
  sendText=async()=>({ok:false}),sendSummaryText=null,sendWeakSummaryText=null,post=null,allowedChatId='',
  getSnapshot=async()=>null,getScalpStatus=async()=>null,getReadiness=async()=>null,getTradeAdvice=null,onControls=null,
  onPause=async()=>null,onResume=async()=>null,onClose=async()=>null,onPanic=null,onlyCommands=null}={}){
  // onlyCommands: when set, every other command answers that it is no longer available (BingX retired 2026-12-16).
  this.onlyCommands=Array.isArray(onlyCommands)?new Set(onlyCommands.map(c=>String(c).toLowerCase())):null;
  const summarySender=typeof sendSummaryText==='function'?sendSummaryText:sendText;
  Object.assign(this,{now,log,sendText,sendSummaryText:summarySender,sendWeakSummaryText:typeof sendWeakSummaryText==='function'?sendWeakSummaryText:summarySender,allowedChatId:String(allowedChatId||'').trim(),getSnapshot,getScalpStatus,getReadiness,getTradeAdvice,onControls,onPause,onResume,onClose,onPanic});
  this.file=directory?path.join(directory,fileName):null;
  const saved=this.file&&fs.existsSync(this.file)?readStore(this.file):null;
  this.store={
   riskAlerts:saved?.riskAlerts!==false,
   marginWarnPcts:Array.isArray(saved?.marginWarnPcts)?saved.marginWarnPcts:[...ACCOUNT_ALERTS_DEFAULTS.marginWarnPcts],
   lossWarnPcts:Array.isArray(saved?.lossWarnPcts)?saved.lossWarnPcts:[...ACCOUNT_ALERTS_DEFAULTS.lossWarnPcts],
   dailyReport:saved?.dailyReport!==false,
   roiAlerts:saved?.roiAlerts!==false,
   profitRoiPcts:Array.isArray(saved?.profitRoiPcts)?saved.profitRoiPcts:[...ACCOUNT_ALERTS_DEFAULTS.profitRoiPcts],
   lossRoiPcts:Array.isArray(saved?.lossRoiPcts)?saved.lossRoiPcts:[...ACCOUNT_ALERTS_DEFAULTS.lossRoiPcts],
   positionSummaryAlerts:saved?.positionSummaryAlerts!==false,
   positionSummaryIntervalCustom:saved?.positionSummaryIntervalCustom===true,
   positionSummaryDefaultVer:2,
   positionSummaryIntervalMin:(()=>{
    const n=Math.round(Number(saved?.positionSummaryIntervalMin));
    if(!Number.isFinite(n)||n<1||n>1440)return ACCOUNT_ALERTS_DEFAULTS.positionSummaryIntervalMin;
    if(!(Number(saved?.positionSummaryDefaultVer)>=2)&&(n===30||n===5))return ACCOUNT_ALERTS_DEFAULTS.positionSummaryIntervalMin;
    return n;
   })(),
   positionSummaryMinDeltaUSD:(()=>{
    const n=Number(saved?.positionSummaryMinDeltaUSD);
    if(saved?.positionSummaryMinDeltaUSD==null||!Number.isFinite(n)||n<0||n>1000)return ACCOUNT_ALERTS_DEFAULTS.positionSummaryMinDeltaUSD;
    if(!(Number(saved?.positionSummaryDefaultVer)>=2)&&n===2)return ACCOUNT_ALERTS_DEFAULTS.positionSummaryMinDeltaUSD;
    return +n.toFixed(2);
   })(),
   skipAlerts:saved?.skipAlerts!==false,
   remoteCommands:saved?.remoteCommands!==false,
   lastDailyReportDay:typeof saved?.lastDailyReportDay==='string'?saved.lastDailyReportDay:null,
   lastGateDailyReportDay:typeof saved?.lastGateDailyReportDay==='string'?saved.lastGateDailyReportDay:null,
   lastPositionSummaryAt:Number.isFinite(Number(saved?.lastPositionSummaryAt))?Number(saved.lastPositionSummaryAt):null,
   lastPositionSummarySig:typeof saved?.lastPositionSummarySig==='string'?saved.lastPositionSummarySig:null,
   lastPositionSummaryTotal:saved?.lastPositionSummaryTotal!=null&&Number.isFinite(Number(saved?.lastPositionSummaryTotal))?Number(saved.lastPositionSummaryTotal):null,
   lastUpdateId:Number.isSafeInteger(saved?.lastUpdateId)?saved.lastUpdateId:null,
   // 포지션 모두 종료 (checkAllClosed): per venue, the last successful read that saw a position, kept across a restart.
   venueFlat:sanitizeVenueFlat(saved?.venueFlat),
  };
  this.bootAt=this.now();
  this.riskSent=new Map(); // key -> {at, armed}
  this.positionTiers=new Map(); // posKey -> {profit:number, loss:number}
  this.skipDedup=new Map(); // skipKey -> at
  this.pendingAction=null; // {kind:'CLOSE'|'RESUME'|'SIZE', code, expiresAt, ...}
  this.polling=false;
  this.getUpdatesRequest=typeof post==='function'
   ?createTelegramNetworkRecovery((payload,options)=>post(payload,{...options,method:'getUpdates'}))
   :null;
  this.replyRequest=typeof post==='function'?createTelegramNetworkRecovery(post):null;
 }

 #save(){
  if(!this.file)return;
  fs.mkdirSync(path.dirname(this.file),{recursive:true});
  atomicWriteStore(this.file,{version:1,...this.store});
 }

 configure(patch={}){
  if(!patch||typeof patch!=='object'||Array.isArray(patch))throw err('JSON object required');
  const next={...this.store};
  for(const k of ['riskAlerts','dailyReport','roiAlerts','positionSummaryAlerts','skipAlerts','remoteCommands']){
   if(Object.hasOwn(patch,k)){
    if(typeof patch[k]!=='boolean')throw err(`${k} must be a boolean`);
    next[k]=patch[k];
   }
  }
  if(Object.hasOwn(patch,'positionSummaryIntervalMin')){
   const n=Math.round(Number(patch.positionSummaryIntervalMin));
   if(!Number.isFinite(n)||n<1||n>1440)throw err('positionSummaryIntervalMin must be 1..1440');
   next.positionSummaryIntervalMin=n;
   next.positionSummaryIntervalCustom=true;
  }
  if(Object.hasOwn(patch,'positionSummaryMinDeltaUSD')){
   const n=Number(patch.positionSummaryMinDeltaUSD);
   if(!Number.isFinite(n)||n<0||n>1000)throw err('positionSummaryMinDeltaUSD must be 0..1000');
   next.positionSummaryMinDeltaUSD=+n.toFixed(2);
  }
  if(Object.hasOwn(patch,'marginWarnPcts'))next.marginWarnPcts=parseTierList(patch.marginWarnPcts,10,95,'marginWarnPcts');
  if(Object.hasOwn(patch,'lossWarnPcts'))next.lossWarnPcts=parseTierList(patch.lossWarnPcts,2,80,'lossWarnPcts');
  if(Object.hasOwn(patch,'profitRoiPcts'))next.profitRoiPcts=parseTierList(patch.profitRoiPcts,10,1000,'profitRoiPcts');
  if(Object.hasOwn(patch,'lossRoiPcts'))next.lossRoiPcts=parseTierList(patch.lossRoiPcts,10,95,'lossRoiPcts');
  this.store=next;
  this.#save();
  return this.status();
 }

 status(){
  return {
   riskAlerts:this.store.riskAlerts,
   marginWarnPcts:[...this.store.marginWarnPcts],
   lossWarnPcts:[...this.store.lossWarnPcts],
   dailyReport:this.store.dailyReport,
   roiAlerts:this.store.roiAlerts,
   profitRoiPcts:[...this.store.profitRoiPcts],
   lossRoiPcts:[...this.store.lossRoiPcts],
   positionSummaryAlerts:this.store.positionSummaryAlerts,
   positionSummaryIntervalMin:this.store.positionSummaryIntervalMin,
   positionSummaryMinDeltaUSD:this.store.positionSummaryMinDeltaUSD,
   skipAlerts:this.store.skipAlerts,
   remoteCommands:this.store.remoteCommands,
   lastDailyReportDay:this.store.lastDailyReportDay,
   lastGateDailyReportDay:this.store.lastGateDailyReportDay,
   lastPositionSummaryAt:this.store.lastPositionSummaryAt,
  };
 }

 /** #8 Filter + 5-min deduplication for copy SKIPPED / ADD_SKIPPED Telegram alerts. */
 shouldSendSkip(e,now=this.now()){
  if(!this.store.skipAlerts||!e)return false;
  if(NOISY_SKIPS.has(e.reason))return false;
  const key=`${e.symbol||''}|${e.direction||''}|${e.type||''}|${e.reason||''}`;
  const prev=this.skipDedup.get(key)||0;
  if(now-prev<SKIP_DEDUP_MS)return false;
  this.skipDedup.set(key,now);
  if(this.skipDedup.size>300){
   for(const [k,at] of this.skipDedup)if(now-at>=SKIP_DEDUP_MS)this.skipDedup.delete(k);
  }
  return true;
 }

 /** #2 Combined manual + copy margin usage & unrealized loss alerts. */
 async checkRisk({equityUSD,positions=[],now=this.now(),skipMarginAlert=false}={}){
  if(!this.store.riskAlerts||!(Number(equityUSD)>0))return [];
  const list=Array.isArray(positions)?positions:[];
  const eq=Number(equityUSD);
  const totalMargin=list.reduce((s,p)=>s+(Number(p.margin)||0),0);
  const totalUnreal=list.reduce((s,p)=>s+(Number(p.unrealized)||0),0);
  const copyN=list.filter(p=>p.origin==='copy').length,manN=list.length-copyN;
  const marginPct=totalMargin/eq*100;
  const lossPct=totalUnreal<0?(-totalUnreal/eq*100):0;
  const sent=[];

  const evaluate=(kind,value,tiers,buildText)=>{
   for(const tier of tiers){
    const key=`${kind}:${tier}`;
    const st=this.riskSent.get(key)||{at:0,active:false};
    if(value<Math.max(0,tier-5)){
     if(st.active)this.riskSent.set(key,{...st,active:false});
     continue;
    }
    if(value>=tier&&!st.active&&now-st.at>=RISK_COOLDOWN_MS){
     this.riskSent.set(key,{at:now,active:true});
     sent.push({kind,tier,text:buildText(tier)});
    }
   }
  };

  if(!skipMarginAlert)evaluate('margin',marginPct,this.store.marginWarnPcts,tier=>
   `⚠️ 실계좌 통합 위험 경보 · 증거금 사용률 ${marginPct.toFixed(1)}% (기준 ${tier}%)\n순자산 ${usd(eq)} · 사용 증거금 ${usd(totalMargin)} · 포지션 ${list.length}개 (카피 ${copyN} · 수동 ${manN})\n합산 미실현 ${money(totalUnreal)}`);

  evaluate('loss',lossPct,this.store.lossWarnPcts,tier=>
   `🚨 실계좌 통합 손실 경보 · 합산 미실현 ${money(totalUnreal)} (−${lossPct.toFixed(1)}%, 기준 −${tier}%)\n순자산 ${usd(eq)} · 사용 증거금 ${usd(totalMargin)} (${marginPct.toFixed(1)}%) · 포지션 ${list.length}개 (카피 ${copyN} · 수동 ${manN})`);

  // Send only the highest newly crossed tier per kind to avoid double messages on a sudden jump.
  const highestByKind=new Map();
  for(const item of sent)highestByKind.set(item.kind,item);
  const delivered=[];
  for(const item of highestByKind.values()){
   try{await this.sendText(item.text);delivered.push(item)}catch(e){this.log('[ALERTS] risk send failed',e?.message)}
  }
  return delivered;
 }

 /** #7 Position ROI milestone alerts for both manual and copy positions. */
 async checkPositions({positions=[],now=this.now()}={}){
  if(!this.store.roiAlerts)return [];
  const list=Array.isArray(positions)?positions:[];
  const openKeys=new Set();
  const delivered=[];

  for(const p of list){
   const key=`${p.venueSymbol||p.symbol}|${p.direction}`;
   openKeys.add(key);
   const roe=Number(p.roePct);
   if(!Number.isFinite(roe))continue;
   const prev=this.positionTiers.get(key)||{profit:0,loss:0};

   if(roe>0){
    const hit=[...this.store.profitRoiPcts].filter(t=>roe>=t&&t>prev.profit).at(-1);
    if(hit){
     prev.profit=hit;
     this.positionTiers.set(key,prev);
     const text=`🎯 포지션 수익 도달 · ${originKo(p.origin)} ${displaySymbol(p.symbol)} ${sideKo(p.direction)}\n수익률 +${roe.toFixed(1)}% (${money(p.unrealized)}) · 기준 +${hit}%\n평단 ${px(p.avg)} · 현재 ${px(p.mark)} · 증거금 ${usd(p.margin)}`;
     try{await this.sendText(text);delivered.push({key,kind:'profit',tier:hit,text})}catch{}
    }
   }else if(roe<0){
    const mag=Math.abs(roe);
    const hit=[...this.store.lossRoiPcts].filter(t=>mag>=t&&t>prev.loss).at(-1);
    if(hit){
     prev.loss=hit;
     this.positionTiers.set(key,prev);
     const text=`🔻 포지션 손실 경고 · ${originKo(p.origin)} ${displaySymbol(p.symbol)} ${sideKo(p.direction)}\n수익률 −${mag.toFixed(1)}% (${money(p.unrealized)}) · 기준 −${hit}%\n평단 ${px(p.avg)} · 현재 ${px(p.mark)} · 증거금 ${usd(p.margin)}`;
     try{await this.sendText(text);delivered.push({key,kind:'loss',tier:hit,text})}catch{}
    }
   }
  }
  for(const k of this.positionTiers.keys())if(!openKeys.has(k))this.positionTiers.delete(k);
  return delivered;
 }

 /** #5 Daily summary report at 00:00 KST rollover (or on-demand when force=true). */
 async checkDailyReport({copyClosed=[],manualClosed=[],dailyByDay=null,equityUSD=null,openCount=0,now=this.now(),force=false}={}){
  if(!force&&!this.store.dailyReport)return {sent:false,reason:'DISABLED'};
  const targetDay=force?kstDay(now):kstDay(now-86400000);
  if(!force&&this.store.lastDailyReportDay===targetDay)return {sent:false,reason:'ALREADY_SENT'};
  if(!force&&this.store.lastDailyReportDay===null){
   // First run ever: mark yesterday as seen if we booted well after midnight (past 01:00 KST) so we don't fire mid-day.
   const hourKst=new Date(now+KST_MS).getUTCHours();
   if(hourKst>=1){
    this.store.lastDailyReportDay=targetDay;
    this.#save();
    return {sent:false,reason:'INITIALIZED'};
   }
  }
  const text=formatDailyReport({day:targetDay,copyClosed,manualClosed,dailyByDay,equityUSD,openCount,liveToday:force});
  await this.sendText(text);
  if(!force){this.store.lastDailyReportDay=targetDay;this.#save()}
  return {sent:true,day:targetDay,text};
 }

 /** Gate.io 하루 손익 at 00:00 KST for the day that just ended (formatGateDailyReport), or today so far with force.
  * daily = the Gate account-book cache's status() ({at, byDay}); refresh() asks it for a fresh read. At midnight the
  * report waits for a read taken at least freshMs after 00:00 (refresh is asked once), and goes after waitMs anyway,
  * marked late. Same switch as the daily report (dailyReport). Sent once per day; the day is marked after the send. */
 async checkGateDailyReport({scalpClosed=[],manualClosed=[],netClosed=[],weakClosed=[],weakByDay=null,daily=null,flowsByDay=null,refresh=null,now=this.now(),force=false,freshMs=50000,waitMs=5*60000}={}){
  if(!force&&!this.store.dailyReport)return {sent:false,reason:'DISABLED'};
  const midnight=Math.floor((now+KST_MS)/86400000)*86400000-KST_MS;
  const targetDay=force?kstDay(now):kstDay(now-86400000);
  if(!force&&this.store.lastGateDailyReportDay===targetDay)return {sent:false,reason:'ALREADY_SENT'};
  if(!force&&this.store.lastGateDailyReportDay===null&&now-midnight>=3600000){
   // First run: started well after midnight, so yesterday is not sent mid-day; tonight's is the first.
   this.store.lastGateDailyReportDay=targetDay;this.#save();
   return {sent:false,reason:'INITIALIZED'};
  }
  let late=false;
  if(!force){
   const fresh=Number(daily?.at)>=midnight+freshMs;
   if(!fresh){
    if(this.gateRefreshAskedFor!==targetDay){this.gateRefreshAskedFor=targetDay;try{refresh?.(midnight-1)}catch{}}
    if(now-midnight<waitMs)return {sent:false,reason:'WAITING_FOR_READ'};
    late=true;
   }
  }
  const text=formatGateDailyReport({day:targetDay,scalpClosed,manualClosed,netClosed,weakClosed,weakByDay,dailyByDay:daily?.byDay??null,flowsByDay,late});
  await this.sendText(text);
  if(!force){this.store.lastGateDailyReportDay=targetDay;this.#save()}
  return {sent:true,day:targetDay,text};
 }

 /** Periodic open-position PnL summary alert (one compact line per open position). */
 async checkPositionSummary({positions=[],dailyByDay=null,dailyPnlUSD=null,dailySettling=false,now=this.now(),force=false,venue=null,title=null,layout=null,weakDayUSD=null,sinceUSD=null,weakMove=null}={}){
  // venue (user 2026-12-11 "bingX 때처럼 1분마다 현재 포지션 현황 보내주고"): another exchange's summary (Gate.io) with its
  // own last-sent slot, same switch and period as the BingX one; without it the BingX fields below, as before.
  const vs=venue?((this.store.venueSummaries??={})[venue]??={at:null,sig:null,total:null}):null;
  const last=vs?{at:vs.at,sig:vs.sig,total:vs.total,totalPct:vs.totalPct??null,byPos:vs.byPos??null}:{at:this.store.lastPositionSummaryAt,sig:this.store.lastPositionSummarySig,total:this.store.lastPositionSummaryTotal,totalPct:null,byPos:null};
  if(!force&&!this.store.positionSummaryAlerts)return {sent:false,reason:'DISABLED'};
  const list=Array.isArray(positions)?positions:[];
  if(!list.length)return {sent:false,reason:'NO_POSITIONS'};
  const intervalMs=(this.store.positionSummaryIntervalMin||ACCOUNT_ALERTS_DEFAULTS.positionSummaryIntervalMin)*60000;
  // One summary per clock slot (user 2026-12-06 "4시 42분 00초에 갱신되어야하는데 거의 4시 42분 50초"): due once a new
  // interval slot (KST-aligned minute / n minutes) has started, so it never drifts through the minute.
  if(!force&&last.at!=null&&Math.floor(now/intervalMs)<=Math.floor(last.at/intervalMs))
   return {sent:false,reason:'COOLDOWN'};
  const sig=list.map(p=>`${displaySymbol(p?.symbol||p?.venueSymbol||'')}|${String(p?.direction||p?.side||'').toUpperCase()}`).sort().join(',');
  const hasTotal=list.some(p=>p?.unrealized!=null&&Number.isFinite(Number(p.unrealized)));
  const total=hasTotal?list.reduce((s,p)=>s+(Number(p?.unrealized)||0),0):null;
  let weakTotalPct=null,weakByPos=null;
  if(layout==='weak'){
   // 처진 알트 숏 (Sung 2026-12-29 "유지되고 있는 포지션마다 큰 폭의 변화가 있을 때, 미실현의 큰폭의 변화가 잇을 때만 알림을 보내줘"):
   // send only on first sighting, lineup change, a big per-position ROE/PnL move, or a big total unrealized move.
   const th={...WEAK_SUMMARY_MOVE_DEFAULTS,...(weakMove&&typeof weakMove==='object'?weakMove:{})};
   weakByPos={};
   let marginSum=0,allPctKnown=true;
   for(const p of list){
    const k=`${displaySymbol(p?.symbol||p?.venueSymbol||'')}|${String(p?.direction||p?.side||'').toUpperCase()}`;
    const u=p?.unrealized!=null&&Number.isFinite(Number(p.unrealized))?Number(p.unrealized):null;
    const rm=Number(p?.roeMargin),margin=rm>0&&Number.isFinite(rm)?rm:posMarginOf(p);
    const pct=u!=null&&margin>0?u/margin*100:null;
    if(pct==null)allPctKnown=false;
    else marginSum+=margin;
    weakByPos[k]={u,pct};
   }
   if(hasTotal&&allPctKnown&&marginSum>0)weakTotalPct=total/marginSum*100;
   if(!force&&last.at!=null&&sig===last.sig){
    const bigTotalUsd=total!=null&&last.total!=null&&Math.abs(total-last.total)>=th.totalUsd;
    const bigTotalPct=weakTotalPct!=null&&last.totalPct!=null&&Math.abs(weakTotalPct-last.totalPct)>=th.totalRoePct;
    let bigPos=false;
    for(const [k,cur] of Object.entries(weakByPos)){
     const prev=last.byPos?.[k];
     if(!prev){bigPos=true;break}
     if(cur.pct!=null&&prev.pct!=null){if(Math.abs(cur.pct-prev.pct)>=th.posRoePct){bigPos=true;break}}
     else if(cur.u!=null&&prev.u!=null){if(Math.abs(cur.u-prev.u)>=th.posUsd){bigPos=true;break}}
    }
    if(!bigTotalUsd&&!bigTotalPct&&!bigPos)return {sent:false,reason:'UNCHANGED'};
   }
  }else{
   const minDelta=Number(this.store.positionSummaryMinDeltaUSD)||0;
   const heartbeatMs=Math.max(intervalMs,30*60000);
   if(!force&&minDelta>0&&last.at!=null&&now-last.at<heartbeatMs
    &&sig===last.sig&&total!==null&&last.total!==null
    &&Math.abs(total-last.total)<minDelta){
    return {sent:false,reason:'UNCHANGED'};
   }
  }
  const dayKey=kstDay(now);
  const resolvedDayPnl=dailyPnlUSD!=null&&Number.isFinite(Number(dailyPnlUSD))
   ?Number(dailyPnlUSD)
   :(dailyByDay&&Number.isFinite(Number(dailyByDay[dayKey]))?Number(dailyByDay[dayKey]):null);
  const text=layout==='weak'?formatWeakSummary(list,{sinceUSD}):formatPositionsSummary(list,{dailyPnlUSD:resolvedDayPnl,dailySettling:resolvedDayPnl!=null&&dailySettling===true,title,layout,weakDayUSD,now});
  await (layout==='weak'?this.sendWeakSummaryText:this.sendSummaryText)(text);
  if(vs)Object.assign(vs,{at:now,sig,total,...(layout==='weak'?{totalPct:weakTotalPct,byPos:weakByPos}:{})});
  else{
   this.store.lastPositionSummaryAt=now;
   this.store.lastPositionSummarySig=sig;
   this.store.lastPositionSummaryTotal=total;
  }
  this.#save();
  return {sent:true,count:list.length,text};
 }

 /** 포지션 모두 종료 (user 2026-12-18 "포지션 모두 종료되면 텔레그램 알림에 누적 실현, 오늘 실현, 매매 횟수로 알림주고 원화도
  * 표시해줘", 19:15 환율 줄 없음, 19:16 "진행"): one message when the venue goes from one or more positions to none.
  * positions: the list of a SUCCESSFUL read only (the caller never passes a failed read; anything not an array is NO_READ and
  * changes nothing). The previous state is the last successful read that saw a position (kept on disk, so a close during a
  * restart is still told unless that read is older than staleMs). On the change to none: refresh() asks the account book
  * for a re-read, then the alert waits (up to waitMs, on the next calls) while the ledgers still hold an open record or a
  * close since lastSeenAt - recentMs is not final; past waitMs it goes with the estimates, marked (정산 대기 포함). A
  * position seen again while waiting cancels it; no positions afterwards sends nothing more until one is seen again.
  * Same switch as the 1-min summary (positionSummaryAlerts) and the same channel (sendSummaryText).
  * Callers (user 2026-12-18 20:07 KST "적용이 안된 것 같은데?": a scalp that opened and closed between two :00 summaries was
  * never seen, so no alert): every successful Gate.io position read (~5 s) and the :00 summary. readAt = when that read was
  * taken; a read older than one already taken in is ignored (OLDER_READ: e.g. the :00 summary's cached list after a fresh
  * read). Concurrent calls are safe: every state change, the save and the decision to send happen synchronously before the
  * one await (the send), and the state is cleared before it, so two calls can never both send the same alert.
  * ledger() -> {trades (gate_flat_alert.mjs gateFlatTrades), openCount}; krwPerUsd() -> a rate or null (no won figure).
  * Display only: reads the ledgers and sends a message; never reads or changes a position or an order. */
 async checkAllClosed({venue='GATEIO',positions,now=this.now(),readAt=now,ledger=()=>({trades:[],openCount:0}),refresh=null,krwPerUsd=null,
  resetAt=null,waitMs=GATE_FLAT_SETTLE_WAIT_MS,staleMs=GATE_FLAT_STALE_MS,recentMs=GATE_FLAT_RECENT_MS}={}){
  if(!Array.isArray(positions))return {sent:false,reason:'NO_READ'};
  const readTime=Number.isFinite(Number(readAt))?Number(readAt):now,lastRead=this.#flatReadAt.get(venue);
  if(Number.isFinite(lastRead)&&readTime<lastRead)return {sent:false,reason:'OLDER_READ'};
  this.#flatReadAt.set(venue,readTime);
  const all=(this.store.venueFlat??={});
  const st=(all[venue]??={seenAt:null,sig:null,count:0,pending:null});
  const rate=()=>{try{return typeof krwPerUsd==='function'?krwPerUsd():krwPerUsd}catch{return null}};
  if(positions.length){
   const hadPending=Boolean(st.pending);
   const sig=positions.map(p=>`${displaySymbol(p?.symbol||p?.venueSymbol||'')}|${String(p?.direction||p?.side||'').toUpperCase()}`).sort().join(',')||'?';
   const changed=hadPending||sig!==st.sig||positions.length!==st.count;
   st.seenAt=now;st.count=positions.length;st.pending=null;st.sig=sig;
   // Read every ~5 s: written to disk on a change, else at most once a minute (only a restart reads it, against the 30-min staleMs).
   const savedAt=this.#flatSavedAt.get(venue);
   if(changed||!Number.isFinite(savedAt)||now-savedAt>=60000||now<savedAt){this.#flatSavedAt.set(venue,now);this.#save()}
   rate(); // keeps the (throttled) won-rate cache warm while positions are open, so the alert has one at once
   return {sent:false,reason:hadPending?'REOPENED':'OPEN'};
  }
  if(!st.pending){
   if(!st.sig)return {sent:false,reason:'FLAT'};
   const lastSeenAt=st.seenAt;
   st.sig=null;st.count=0;
   if(!(Number.isFinite(lastSeenAt)&&now-lastSeenAt<=staleMs)){this.#save();return {sent:false,reason:'STALE'}}
   st.pending={since:now,lastSeenAt};
   this.#save();
   try{refresh?.(now)}catch{}
  }
  if(now-st.pending.since>staleMs){st.pending=null;this.#save();return {sent:false,reason:'STALE'}}
  if(!this.store.positionSummaryAlerts){st.pending=null;this.#save();return {sent:false,reason:'DISABLED'}}
  let l;try{l=ledger()||{}}catch{l={}}
  const trades=Array.isArray(l.trades)?l.trades:[],openCount=Math.max(0,Number(l.openCount)||0);
  const waitingFrom=st.pending.lastSeenAt-recentMs;
  const waiting=openCount>0||trades.some(t=>!t.final&&t.closedAt>=waitingFrom);
  if(waiting&&now-st.pending.since<waitMs)return {sent:false,reason:'WAITING_SETTLE'};
  st.pending=null;this.#save();
  const s=summarizeGateRealized(trades,{now,resetAt,waitingFrom});
  // A close the ledgers have not written yet (an open record left): both lines may miss it.
  if(openCount>0){s.total.settling=true;s.today.settling=true}
  const text=formatGateFlatAlert({total:s.total,today:s.today,krwPerUsd:rate()});
  await this.sendSummaryText(text);
  return {sent:true,text,settling:waiting};
 }

 /** #6 Execute a single authorized Telegram command and return reply text. */
 async handleCommand(rawText,chatId,now=this.now()){
  if(!this.store.remoteCommands)return null;
  if(!this.allowedChatId||String(chatId??'').trim()!==this.allowedChatId)return null;
  const text=String(rawText||'').trim();
  if(!text.startsWith('/'))return null;
  const parts=text.split(/\s+/);
  const cmd=parts[0].split('@')[0].toLowerCase();
  if(this.onlyCommands&&!this.onlyCommands.has(cmd))return '⚠️ 이 명령은 더 이상 쓰지 않습니다. 쓸 수 있는 명령: /pos · /분석 · /help';
  if(this.onlyCommands&&(cmd==='/help'||cmd==='/도움'||cmd==='/start'))return [
   '🤖 Signal Lab 원격 명령어',
   '/pos [분] — Gate.io 진행 중 포지션 손익 요약 (숫자 입력 시 알림 주기 변경)',
   '/분석 종목 [배율] [비중%] — 종목 추천 매매·추매라인·손절·익절 (예: /분석 HYPE 10)',
  ].join('\n');

  if(cmd==='/help'||cmd==='/도움'||cmd==='/start'){
   return [
    '🤖 Signal Lab 원격 명령어',
    '/status — 실계좌 잔고·증거금·보유 포지션',
    '/분석 종목 [배율] [비중%] — 종목 추천 매매·추매라인·손절·익절 (예: /분석 HYPE 10)',
    '/pos [분] — 진행 중 포지션 손익 요약 (숫자 입력 시 알림 주기 변경)',
    '/scalp — 테스트넷 단타 5분 스캔 상태',
    '/ready — 실계좌 준비 점검 진행 상황 (조회 전용)',
    '/report — 오늘 KST 손익 중간 리포트',
    '/size [금액|0.5x|1x|2x] — 카피 기준 잔고 조회·변경',
    '/block [종목] — 카피 제외 목록 조회·추가',
    '/unblock 종목 — 카피 제외 목록에서 제거',
    '/pause · /resume — 실계좌 카피 일시정지·재개 (재개는 2단계 확인, 손실 한도 정지는 화면에서만 해제)',
    '/close 종목 [LONG|SHORT] 또는 /close ALL — 청산 (2단계 확인)',
    '/panic — 🚨 비상 일괄 청산 (전체 자동매매 중지 + 미체결 취소 + 전 포지션 시장가 청산, 2단계 확인)',
    '/confirm 코드 — /close · /resume · /size · /panic 실행 확인 (60초 안)',
   ].join('\n');
  }

  if(cmd==='/분석'||cmd==='/plan'||cmd==='/advise'){
   const sym=String(parts[1]||'').trim();
   if(!sym)return '사용법: /분석 종목명 [배율] [가용비중%]\n예) /분석 HYPE 10  또는  /분석 SOL 3 20';
   if(typeof this.getTradeAdvice!=='function')return '⚠️ 종목 매매 도우미가 아직 연결되어 있지 않습니다.';
   const levArg=String(parts[2]||'').replace(/[배xX]/g,'');
   const pctArg=String(parts[3]||'').replace(/%/g,'');
   const leverage=levArg&&Number.isFinite(Number(levArg))?Math.max(1,Math.min(50,Math.round(Number(levArg)))):3;
   const budgetPct=pctArg&&Number.isFinite(Number(pctArg))?Math.max(5,Math.min(50,Math.round(Number(pctArg)))):20;
   try{
    const snap=await this.getSnapshot().catch(()=>null);
    return await this.getTradeAdvice({
     symbol:sym,
     leverage,
     budgetPct,
     availableUSD:snap?.availableUSD??null,
     equityUSD:snap?.equityUSD??null,
    });
   }catch(e){
    return `⚠️ 종목 분석 실패: ${e?.message||'UNKNOWN'}`;
   }
  }

  if(cmd==='/pos'||cmd==='/포지션'){
   const arg=String(parts[1]||'').trim().replace(/분$/,'');
   if(arg){
    const mins=Math.round(Number(arg));
    if(!Number.isFinite(mins)||mins<1||mins>1440)return '⚠️ 알림 주기는 1 ~ 1440분 사이 숫자로 입력하세요. (예: /pos 5 또는 /pos 1)';
    this.configure({positionSummaryAlerts:true,positionSummaryIntervalMin:mins});
    return `✅ 진행 중 포지션 알림 주기를 ${mins}분으로 변경했습니다.`;
   }
   const snap=await this.getSnapshot();
   if(!snap)return '⚠️ 현재 포지션을 조회하지 못했습니다.';
   const dayKey=kstDay(now);
   const dayPnl=snap.dailyByDay&&Number.isFinite(Number(snap.dailyByDay[dayKey]))?Number(snap.dailyByDay[dayKey]):null;
   // 처진 알트 숏 apart from the rest and with the same figures, as in the messages of the minute.
   const all=snap.positions||[],weak=all.filter(p=>p?.origin==='weak'),rest=all.filter(p=>p?.origin!=='weak'),settling=dayPnl!=null&&snap.dailySettling===true;
   if(!weak.length)return formatPositionsSummary(all,{dailyPnlUSD:dayPnl,dailySettling:settling});
   const own=formatWeakSummary(weak,{sinceUSD:snap.weakSinceUSD??null}),day=dayPnl===null?'':`\n\n📅 오늘 실현(계좌 전체) <b>${escHtml(money(dayPnl))}</b>${settling?DAILY_SETTLING_NOTE:''}`;
   return rest.length?`${formatPositionsSummary(rest,{dailyPnlUSD:dayPnl,dailySettling:settling})}\n\n${own}`:own+day;
  }

  if(cmd==='/status'||cmd==='/상태'){
   const snap=await this.getSnapshot();
   if(!snap)return '⚠️ 현재 실계좌 상태를 조회하지 못했습니다.';
   return formatStatusReply(snap);
  }

  if(cmd==='/scalp'||cmd==='/단타'){
   const rt=await this.getScalpStatus();
   return formatScalpStatusReply(rt,{now});
  }

  // 실계좌 준비 점검 (user 2026-11-24 13:35): read only, no /confirm; changes nothing.
  if(cmd==='/ready'||cmd==='/준비'){
   try{const r=await this.getReadiness();return typeof r==='string'?r:'⚠️ 실계좌 준비 점검 결과를 아직 계산하지 못했습니다.'}
   catch(e){return `⚠️ 실계좌 준비 점검 조회 실패: ${e?.message||'ERROR'}`}
  }

  if(cmd==='/size'||cmd==='/비중'){
   if(typeof this.onControls!=='function')return '⚠️ 카피 비중 제어가 연결되어 있지 않습니다.';
   const arg=String(parts[1]||'').trim().toLowerCase().replace(/[,$]/g,'');
   if(!arg){
    const cur=await this.onControls(null);
    const tb=cur?.traderBalanceUSD??20000;
    return `⚖️ 현재 카피 기준 잔고: $${Number(tb).toLocaleString()}\n변경 예: /size 20000 (1배) · /size 40000 (0.5배) · /size 10000 (2배)\n또는 /size 0.5x · /size 1x · /size 1.5x · /size 2x`;
   }
   const presetMap={'0.5x':40000,'1x':20000,'1.5x':13333,'2x':10000};
   let next=presetMap[arg]??null;
   if(next==null){
    const km=/^(\d+(?:\.\d+)?)k$/.exec(arg);
    next=km?Math.round(Number(km[1])*1000):Number(arg);
   }
   if(!Number.isFinite(next)||next<1000||next>1000000)return '⚠️ 기준 잔고는 1,000 ~ 1,000,000 USD 사이로 입력하세요. (예: /size 20000 또는 /size 0.5x)';
   next=Math.round(next);
   // 2-step (user decision 2026-11-23 (c)): shows the before / after copy size before anything changes.
   let cur=null;try{cur=await this.onControls(null)}catch{}
   const before=Number(cur?.traderBalanceUSD)||null;
   const factor=before?before/next:null;
   const code=String(randomInt(1000,10000));
   this.pendingAction={kind:'SIZE',code,traderBalanceUSD:next,before,expiresAt:now+CONFIRM_TTL_MS};
   const big=factor&&(factor>3||factor<1/3)?`\n⚠️ 한 번에 ${factor>1?factor.toFixed(1)+'배로 커지는':(1/factor).toFixed(1)+'분의 1로 줄어드는'} 큰 변경입니다.`:'';
   return `⚠️ 카피 기준 잔고 변경 확인\n변경 전: ${before?'$'+before.toLocaleString():'확인 불가'} → 변경 후: $${next.toLocaleString()}\n카피 수량: ${factor?`지금의 ${factor.toFixed(2)}배`:'확인 불가'} (내 가용 증거금 ÷ 기준 잔고, 진입·추매마다 다시 계산)${big}\n실행하려면 60초 안에 아래 명령을 보내세요:\n/confirm ${code}`;
  }

  if(cmd==='/block'||cmd==='/제외'){
   if(typeof this.onControls!=='function')return '⚠️ 종목 필터 제어가 연결되어 있지 않습니다.';
   const sym=String(parts[1]||'').trim();
   if(!sym){
    const cur=await this.onControls(null);
    const c=cur?.controls||{};
    const mode=c.filterMode==='ALLOWLIST'?'허용 목록(화이트리스트)':'제외 목록(블랙리스트)';
    const list=(c.filterMode==='ALLOWLIST'?c.allowedSymbols:c.blockedSymbols)||[];
    return `🚫 종목 필터 (${mode})\n${list.length?list.map(displaySymbol).join(', '):'등록된 종목 없음'}\n추가: /block BTC · 제거: /unblock BTC`;
   }
   try{
    const res=await this.onControls({addBlocked:sym});
    const list=(res?.controls?.blockedSymbols||[]).map(displaySymbol);
    return `🚫 ${displaySymbol(sym.toUpperCase().endsWith('USDT')?sym.toUpperCase():sym.toUpperCase()+'USDT')} 종목을 카피 제외 목록에 추가했습니다.\n현재 제외 목록 (${list.length}개): ${list.join(', ')||'없음'}`;
   }catch(e){return `⚠️ 제외 추가 실패: ${e?.message||'ERROR'}`}
  }

  if(cmd==='/unblock'||cmd==='/해제'){
   if(typeof this.onControls!=='function')return '⚠️ 종목 필터 제어가 연결되어 있지 않습니다.';
   const sym=String(parts[1]||'').trim();
   if(!sym)return '사용법: /unblock 종목 (예: /unblock BTC)';
   try{
    const res=await this.onControls({removeBlocked:sym});
    const list=(res?.controls?.blockedSymbols||[]).map(displaySymbol);
    return `✅ ${displaySymbol(sym.toUpperCase().endsWith('USDT')?sym.toUpperCase():sym.toUpperCase()+'USDT')} 종목을 제외 목록에서 제거했습니다.\n현재 제외 목록 (${list.length}개): ${list.join(', ')||'없음'}`;
   }catch(e){return `⚠️ 제외 제거 실패: ${e?.message||'ERROR'}`}
  }

  if(cmd==='/pause'||cmd==='/정지'){
   this.pendingAction=null;
   await this.onPause();
   return '⏸ 실계좌 카피 매매를 일시정지(비활성화)했습니다.\n기존 포지션은 유지되며 새 진입만 멈춥니다.';
  }

  if(cmd==='/resume'||cmd==='/재개'){
   const code=String(randomInt(1000,10000));
   this.pendingAction={kind:'RESUME',code,expiresAt:now+CONFIRM_TTL_MS};
   // The resume also ends an active copy cooldown (연속 손실·하루 손실 휴식): said before /confirm (review 2026-11-23).
   let cur=null;try{if(typeof this.onControls==='function')cur=await this.onControls(null)}catch{}
   const cd=cur?.controls?.cooldownActive?`\n⚠️ 지금 카피 휴식 중입니다${cur.controls.cooldownReason?` (${cur.controls.cooldownReason})`:''}: 재개하면 휴식도 해제됩니다.`:'';
   return `⚠️ 실계좌 카피 재개 확인\n새 진입·추매가 다시 실행됩니다. (손실 한도 정지는 텔레그램으로 풀 수 없고 화면에서만 해제합니다)${cd}\n실행하려면 60초 안에 아래 명령을 보내세요:\n/confirm ${code}`;
  }

  if(cmd==='/report'||cmd==='/리포트'){
   const snap=await this.getSnapshot();
   if(!snap)return '⚠️ 리포트 데이터를 조회하지 못했습니다.';
   return formatDailyReport({
    day:kstDay(now),
    copyClosed:snap.copyClosed||[],
    manualClosed:snap.manualClosed||[],
    dailyByDay:snap.dailyByDay||null,
    equityUSD:snap.equityUSD??null,
    openCount:(snap.positions||[]).length,
    liveToday:true,
   });
  }

  if(cmd==='/close'||cmd==='/청산'){
   const rawSym=String(parts[1]||'').trim().toUpperCase();
   if(!rawSym)return '사용법: /close BTCUSDT [LONG|SHORT] 또는 /close ALL';
   const dirRaw=String(parts[2]||'').trim().toUpperCase();
   const direction=['LONG','SHORT'].includes(dirRaw)?dirRaw:null;
   const target=rawSym==='ALL'?'ALL':displaySymbol(rawSym.endsWith('USDT')?rawSym:`${rawSym}USDT`);
   if(target!=='ALL'&&!/^[A-Z0-9]{4,30}$/.test(target))return '⚠️ 종목 형식이 올바르지 않습니다.';
   let preview='';
   try{
    const snap=await this.getSnapshot();
    const matched=(snap?.positions||[]).filter(p=>p&&(target==='ALL'||displaySymbol(p.symbol)===target)&&(!direction||p.direction===direction));
    if(matched.length){
     const items=matched.slice(0,5).map(p=>{
      const r=positionRowParts(p);
      return {r,sym:r.sym||'—',size:p.size!=null?String(p.size):'—',pnl:tabMinus(r.pnl)};
     });
     const symW=Math.max(...items.map(x=>propWidth(x.sym)));
     const sizeW=Math.max(...items.map(x=>x.size.length));
     const pnlW=Math.max(...items.map(x=>x.pnl.length));
     const rows=items.map(({r,sym,size,pnl})=>`${r.dot} <b>${escHtml(sym)}</b>${propPadSuffix(sym,symW)} │ ${r.side||'—'} │ 수량 ${escHtml(padFig(size,sizeW))} │ <b>${escHtml(padFig(pnl,pnlW))}</b>`);
     const more=matched.length>5?`\n…외 ${matched.length-5}건`:'';
     preview=`\n현재 포지션:\n${rows.join('\n')}${more}`;
    }
   }catch{}
   const code=String(randomInt(1000,10000));
   this.pendingAction={kind:'CLOSE',code,symbol:target,direction,expiresAt:now+CONFIRM_TTL_MS};
   const label=target==='ALL'?'전체 보유 포지션':`${target}${direction?` ${sideKo(direction)}`:' (전체 방향)'}`;
   return `⚠️ 실계좌 시장가 청산 확인\n대상: ${preview?escHtml(label):label}${preview}\n실행하려면 60초 안에 아래 명령을 보내세요:\n/confirm ${code}`;
  }

  if(cmd==='/panic'||cmd==='/비상청산'){
   if(typeof this.onPanic!=='function')return '⚠️ 비상 일괄 청산 기능이 연결되어 있지 않습니다.';
   const code=String(randomInt(1000,10000));
   this.pendingAction={kind:'PANIC',code,expiresAt:now+CONFIRM_TTL_MS};
   return `🚨 실계좌 비상 일괄 청산 확인\n1) 카피·단타·시그널 자동매매 전체 중지\n2) BingX 모든 미체결 주문 취소\n3) BingX 보유 전 포지션 즉시 시장가 청산\n실행하려면 60초 안에 아래 명령을 보내세요:\n/confirm ${code}`;
  }

  if(cmd==='/confirm'||cmd==='/확인'){
   const code=String(parts[1]||'').trim();
   const pending=this.pendingAction;
   if(!pending||now>pending.expiresAt){
    this.pendingAction=null;
    return '⚠️ 유효한 확인 요청이 없거나 만료되었습니다. /close · /resume · /size · /panic 명령부터 다시 입력하세요.';
   }
   if(code!==pending.code)return '⚠️ 확인 코드가 일치하지 않습니다.';
   this.pendingAction=null;
   if(pending.kind==='PANIC'){
    if(typeof this.onPanic!=='function')return '⚠️ 비상 일괄 청산 기능이 연결되어 있지 않습니다.';
    try{
     const res=await this.onPanic();
     if(res?.ok===false)return `⚠️ 비상 청산 일부 실패\n${res.summary||res.message||res.error||'잔여 포지션을 거래소에서 확인하세요'}`;
     return `🚨 비상 일괄 청산 완료\n${res?.summary||'전체 자동매매 중지 + 미체결 취소 + 전 포지션 청산 완료'}`;
    }catch(e){return `⚠️ 비상 청산 오류: ${e?.message||'PANIC_FAILED'}`}
   }
   if(pending.kind==='RESUME'){
    try{
     const res=await this.onResume();
     if(res?.ok===false){
      if(res.reason==='COPY_LOSS_LIMIT')return '⛔ 카피 손실 한도 정지 상태라 텔레그램으로 재개할 수 없습니다.\n실계좌 화면(#real)의 "손실 한도 해제"(COPY_RESUME) 확인 버튼으로만 풀 수 있습니다.';
      if(res.reason==='DAILY_LOSS_CIRCUIT_BREAKER')return '⛔ 오늘 실계좌 일일 손실 차단이 발동 중이라 카피를 켤 수 없습니다. (한국 시간 자정에 풀리며, 화면의 계좌 안전 가드에서만 해제할 수 있습니다)';
      return `⚠️ 재개 실패: ${res.message||res.reason||'알 수 없는 오류'}`;
     }
     return '▶️ 실계좌 카피 매매를 재개(활성화)했습니다.';
    }catch(e){return `⚠️ 재개 오류: ${e?.message||'ERROR'}`}
   }
   if(pending.kind==='SIZE'){
    try{
     const res=await this.onControls({sizing:'BALANCE_RATIO',traderBalanceUSD:pending.traderBalanceUSD});
     const tb=res?.traderBalanceUSD??pending.traderBalanceUSD;
     return `✅ 카피 기준 잔고를 $${Number(tb).toLocaleString()}로 변경했습니다.\n(잔고 비례 모드 · 내 가용 증거금 ÷ $${Number(tb).toLocaleString()} 비율 자동 적용)`;
    }catch(e){return `⚠️ 변경 실패: ${e?.message||'ERROR'}`}
   }
   try{
    const res=await this.onClose({symbol:pending.symbol,direction:pending.direction});
    if(res?.ok===false)return `⚠️ 청산 실패: ${res.message||res.error||'알 수 없는 오류'}`;
    return `✅ 청산 완료\n${res?.summary||`${pending.symbol} 시장가 청산 요청 완료`}`;
   }catch(e){
    return `⚠️ 청산 오류: ${e?.message||'EXECUTION_FAILED'}`;
   }
  }

  return null;
 }

 /** A plain-text message to the allowed private chat (the chat the commands come from). Throws unless delivered. */
 async sendToAllowedChat(text){
  if(!this.replyRequest||!this.allowedChatId)throw Error('TELEGRAM_NOT_CONFIGURED');
  const {response,error}=await this.replyRequest({chat_id:this.allowedChatId,text:String(text||'')});
  if(!response?.ok)throw Error(error||`HTTP_${response?.status??'NO_RESPONSE'}`);
  return true;
 }

 /** Poll Telegram Bot API getUpdates safely using the network-recovery transport. */
 async pollCommands(){
  if(!this.store.remoteCommands||!this.allowedChatId||!this.getUpdatesRequest||this.polling)return;
  this.polling=true;
  try{
   const payload={limit:10,timeout:0,allowed_updates:['message']};
   if(this.store.lastUpdateId!=null)payload.offset=this.store.lastUpdateId+1;
   const {response}=await this.getUpdatesRequest(payload);
   if(!response?.ok)return;
   const body=await response.json().catch(()=>null);
   if(!body?.ok||!Array.isArray(body.result)||!body.result.length)return;
   let maxId=this.store.lastUpdateId??-1;
   for(const u of body.result){
    if(Number.isSafeInteger(u?.update_id)&&u.update_id>maxId)maxId=u.update_id;
    const msg=u?.message;
    if(!msg||typeof msg.text!=='string')continue;
    if(msg.forward_date||msg.forward_origin)continue;
    // Always (not only on the first boot, audit 2026-11-23): a command sent before this process started or more
    // than 2 minutes ago is dropped (Telegram dates are whole seconds); one without a date is dropped too.
    const msgSec=Number(msg.date);
    if(!Number.isFinite(msgSec)||msgSec<Math.floor(this.bootAt/1000)||msgSec*1000<this.now()-COMMAND_MAX_AGE_MS){
     this.log('[ALERTS] stale command dropped',String(msg.text).split(/\s+/)[0].slice(0,20));
     continue;
    }
    const reply=await this.handleCommand(msg.text,msg.chat?.id,this.now());
    if(reply){
     const isHtml=isHtmlMessage(reply);
     if(this.replyRequest)await this.replyRequest({chat_id:this.allowedChatId,text:reply,...(isHtml?{parse_mode:'HTML'}:{})}).catch(()=>{});
     else await this.sendText(reply).catch(()=>{});
    }
   }
   if(maxId>=(this.store.lastUpdateId??-1)&&maxId>=0){
    this.store.lastUpdateId=maxId;
    this.#save();
   }
  }catch(e){
   this.log('[ALERTS] pollCommands failed',e?.message||'ERROR');
  }finally{
   this.polling=false;
  }
 }
}
