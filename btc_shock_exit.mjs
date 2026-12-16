// BTC 급변 청산 (Sung 2026-12-16 18:28 KST "내가 가지고 있는 포지션에 한해서 비트코인이 급등하면 숏 포지션을 강제 청산,
// 급락하면 롱 포지션들을 강제 청산하는 걸로 테스트넷과 실계좌 둘 다 적용시켜줘"; 18:30 "1. 단타만 해줘 2. 지금 현재 비트코인이
// 급락한 정도면 청산하는데 청산 하기 전에 텔레그램으로 주의로 알림 알려줘").
//
// Scalp positions only: the live executor's store and the Gate 가상 ledger hold scalp positions alone, so a manual position is
// never read or closed here ("수동은 절대 건들지마").
//
// Judged on closed Gate BTCUSDT 5m candles only (a forming bar that snaps back never closes anything):
//   5m  : the last closed bar's open → close        (a whipsaw bar is ignored, as the entry guard does)
//   15m : the last 3 closed bars                    (ignored when it chopped, or the last bar already turned back)
//   1h  : the last 12 closed bars, open → close
//   4h  : the last 48 closed bars, open → close     (16 Dec 2026 evening: BTC −2.72 % in four hours, $45,017 → $43,795)
// A dump past any line closes the scalp LONGs and holds new LONGs back while it lasts (+ blockMin); a pump the SHORTs.
// A move past warnFrac of a line (and no line crossed) is the 주의 notice first, once per side per warnGapMin.
import {analyzeBtcShockBars} from './scalp_executor.mjs';

export const BTC_SHOCK_BAR_MS=5*60000;
export const BTC_SHOCK_EXIT_DEFAULTS=Object.freeze({m5:1.5,m15:2.5,h1:2,h4:2.5,warnFrac:0.7,warnGapMin:60,blockMin:30});
export const BTC_SHOCK_WINDOWS=Object.freeze([['m5',1,'5분'],['m15',3,'15분'],['h1',12,'1시간'],['h4',48,'4시간']]);
export const BTC_SHOCK_BARS_NEEDED=50;
const num=v=>{const x=Number(v);return Number.isFinite(x)?x:null};
const r2=v=>Math.round(v*100)/100;

/** The thresholds in force: defaults, then the overrides given (a 0 turns that window off). */
export function btcShockLimits(over={}){
 const o={...BTC_SHOCK_EXIT_DEFAULTS};
 for(const k of Object.keys(o)){const v=num(over?.[k]);if(v!==null&&v>=0)o[k]=v}
 return o;
}

/** Kline arrays [openTime,o,h,l,c,...,closeTime] or {t,o,h,l,c} bars → closed {t,o,h,l,c}, oldest first, 5m grid only. */
export function btcShockBars(rows,now){
 const out=new Map();
 for(const r of Array.isArray(rows)?rows:[]){
  const b=Array.isArray(r)?{t:Number(r[0]),o:Number(r[1]),h:Number(r[2]),l:Number(r[3]),c:Number(r[4])}:{t:Number(r?.t),o:Number(r?.o),h:Number(r?.h),l:Number(r?.l),c:Number(r?.c)};
  if(!(b.t>0&&b.o>0&&b.c>0&&b.h>0&&b.l>0)||b.t%BTC_SHOCK_BAR_MS!==0||b.t+BTC_SHOCK_BAR_MS>now)continue;
  out.set(b.t,b);
 }
 return [...out.values()].sort((a,b)=>a.t-b.t);
}

const asKline=b=>[b.t,b.o,b.h,b.l,b.c,0,b.t+BTC_SHOCK_BAR_MS-1];
const pctOver=(bars,n)=>{if(bars.length<n)return null;const first=bars[bars.length-n],last=bars.at(-1);
 // A gap in the candles: the window would span more than its own time, so it is not judged.
 if(last.t-first.t!==(n-1)*BTC_SHOCK_BAR_MS)return null;return r2((last.c/first.o-1)*100)};

/**
 * The BTC move as of the last closed 5m bar: {at (that bar's close = the decision time), pct:{m5,m15,h1,h4},
 * fire:{LONG,SHORT} (the window that crossed, or null), warn:{LONG,SHORT}}. null without a closed bar.
 */
export function btcShockState(rows,now,limits=BTC_SHOCK_EXIT_DEFAULTS,{release=0.15}={}){
 const bars=btcShockBars(rows,now);
 if(!bars.length)return null;
 const L=btcShockLimits(limits),last=bars.at(-1);
 const sh=analyzeBtcShockBars(bars.slice(-3).map(asKline),last.t+BTC_SHOCK_BAR_MS);
 const pct={m5:sh?sh.pct5m:null,m15:bars.length>=3?pctOver(bars,3):null,h1:pctOver(bars,12),h4:pctOver(bars,48)};
 const ignore={m5:Boolean(sh?.whipsaw5m),m15:Boolean(sh?.whipsaw15m)};
 const side=(dir)=>{
  const s=dir==='LONG'?-1:1;let fire=null,warn=null;
  for(const [k,,label] of BTC_SHOCK_WINDOWS){
   const lim=Number(L[k]),p=pct[k];
   if(!(lim>0)||p===null)continue;
   if(ignore[k])continue;
   // The 15-minute move that the last bar already turned back on (the entry guard's release).
   if(k==='m15'&&release>0&&pct.m5!==null&&s*pct.m5<=-release)continue;
   const move=s*p;
   if(move>=lim){if(!fire)fire={window:k,label,pct:p,limit:lim};continue}
   if(L.warnFrac>0&&move>=lim*L.warnFrac&&!warn)warn={window:k,label,pct:p,limit:lim};
  }
  return {fire,warn:fire?null:warn};
 };
 const lo=side('LONG'),sht=side('SHORT');
 return {at:last.t+BTC_SHOCK_BAR_MS,barAt:last.t,price:last.c,pct,limits:L,fire:{LONG:lo.fire,SHORT:sht.fire},warn:{LONG:lo.warn,SHORT:sht.warn}};
}

/** The biggest BTC drop and rise in each window over the closed bars given (the report's "오늘 BTC 움직임"). */
export function btcShockDayMoves(rows,now,{hours=24}={}){
 const bars=btcShockBars(rows,now).filter(b=>b.t>=now-hours*3600000-48*BTC_SHOCK_BAR_MS);
 if(bars.length<2)return null;
 const out={from:bars[0].t,to:bars.at(-1).t+BTC_SHOCK_BAR_MS,bars:bars.length};
 for(const [k,n] of BTC_SHOCK_WINDOWS){
  let down=null,up=null;
  for(let i=n-1;i<bars.length;i++){
   if(bars[i].t<now-hours*3600000)continue;
   const first=bars[i-n+1];if(bars[i].t-first.t!==(n-1)*BTC_SHOCK_BAR_MS)continue;
   const p=r2((bars[i].c/first.o-1)*100),at=bars[i].t+BTC_SHOCK_BAR_MS;
   if(!down||p<down.pct)down={pct:p,at};
   if(!up||p>up.pct)up={pct:p,at};
  }
  out[k]={down,up};
 }
 return out;
}

/** Korean text: "BTC 4시간 −2.72% (기준 −2.5%)". */
export function btcShockText(x,dir){
 if(!x)return '';
 const sign=v=>(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(2)+'%';
 const lim=(dir==='LONG'?'−':'+')+Number(x.limit)+'%';
 return `BTC ${x.label} ${sign(Number(x.pct))} (기준 ${lim})`;
}

/** The two Telegram notices: the 주의 (a line nearly reached) and the 청산 시작 (a line crossed), with the positions it touches. */
export function btcShockNotice(kind,dir,x,positions,{label='[단타]'}={}){
 const sideKo=dir==='LONG'?'롱':'숏',moveKo=dir==='LONG'?'급락':'급등';
 const list=(positions||[]).map(p=>p.symbol).filter(Boolean);
 const names=list.length?` (${list.slice(0,8).join(', ')}${list.length>8?` 외 ${list.length-8}개`:''})`:'';
 if(kind==='WARN')return `⚠️ 주의 ${label} BTC ${moveKo} 중 · ${btcShockText(x,dir)}\n5분봉이 기준을 넘겨 닫히면 단타 ${sideKo} ${list.length}개${names}를 시장가로 청산합니다. 수동 포지션은 건드리지 않습니다.`;
 return `🚨 ${label} BTC ${moveKo} 청산 시작 · ${btcShockText(x,dir)}\n단타 ${sideKo} ${list.length}개${names}를 지금 시장가로 청산합니다. 수동 포지션은 그대로 둡니다.`;
}
