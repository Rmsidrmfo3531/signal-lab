// BTC 도미넌스 + 비율 차트(ETH/BTC, SOL/BTC, SOL/ETH) 시장 참고 정보 (user 2026-12-01 17:54~17:56 KST:
// "도미넌스에 대한 지지대 저항대도 알려주고, BTC/ETH, BTC/SOL, ETH/SOL도 알려주고 ... 추세도 알려줘").
// Read only. Nothing here feeds a score, an entry, an exit, an order or a size.
//  - Ratios: Binance spot public klines of the real pairs ETHBTC / SOLBTC / SOLETH (1H / 4H / 1D). Analysis uses
//    closed candles only (the open candle gives just the current value and the sparkline end).
//  - Dominance: CoinGecko /api/v3/global (market_cap_percentage) as the existing market_dominance.mjs reads it, plus
//    this server's own hourly BTC.D / ETH.D record (CoinGecko has no free keyless dominance history; TradingView
//    has no public API), capped in size.
//  - Trend: scalp_reversal.mjs fourHourTrend (EMA100 / EMA200 + close vs EMA200, the 4H rule of the 1H strategy),
//    applied as is to 1H / 4H / 1D candles.
//  - Support / resistance: backtest.mjs zoneBook (4H / 1D volume zones, the scalp 매물대) and engine.mjs levels
//    (1H / 4H swing pivots, the scanner's supports / resistances). No new indicator formula.
import {fourHourTrend} from './scalp_reversal.mjs';
import {zoneBook,ZONE_TOUCH_PCT} from './backtest.mjs';
import {levels,normalizedKlines} from './engine.mjs';
import {seededEMA} from './indicators.mjs';

const HOUR=3600000,DAY=24*HOUR;
export const RATIO_INTERVALS=Object.freeze({
 // limit: 1H / 1D 300 candles (fourHourTrend needs 200 closed), 4H 541 (zoneBook reads up to 540 closed 4H candles).
 '1h':Object.freeze({ms:HOUR,limit:300,ttlMs:60000}),
 '4h':Object.freeze({ms:4*HOUR,limit:541,ttlMs:5*60000}),
 '1d':Object.freeze({ms:DAY,limit:300,ttlMs:15*60000}),
});
export const TREND_MIN_BARS=200; // fourHourTrend: closes.length<200 -> null
export const RATIO_PAIRS=Object.freeze([
 Object.freeze({key:'ETHBTC',symbol:'ETHBTC',label:'ETH/BTC',inverseLabel:'BTC/ETH',tvSymbol:'BINANCE:ETHBTC',base:'ETH',quote:'BTC'}),
 Object.freeze({key:'SOLBTC',symbol:'SOLBTC',label:'SOL/BTC',inverseLabel:'BTC/SOL',tvSymbol:'BINANCE:SOLBTC',base:'SOL',quote:'BTC'}),
 Object.freeze({key:'SOLETH',symbol:'SOLETH',label:'SOL/ETH',inverseLabel:'ETH/SOL',tvSymbol:'BINANCE:SOLETH',base:'SOL',quote:'ETH'}),
]);
export const DOMINANCE_TV=Object.freeze({btc:'CRYPTOCAP:BTC.D',eth:'CRYPTOCAP:ETH.D'});
export const DOMINANCE_SOURCE_NOTE='CoinGecko 기준 · TradingView BTC.D와 소폭 다를 수 있음';
export const RATIO_SOURCE_NOTE='Binance 현물 공개 캔들 · 분석은 마감된 봉만';
// Own dominance record: one row per UTC hour, at most 300 days (about 7,200 rows, under 1 MB on disk).
export const DOMINANCE_CANDLE_MAX_ROWS=300*24;

const num=v=>{const n=Number(v);return Number.isFinite(n)?n:null};
const pos=v=>{const n=Number(v);return Number.isFinite(n)&&n>0?n:null};
const round=(v,d=8)=>v==null||!Number.isFinite(v)?null:+Number(v).toPrecision(d);

export const tradingViewUrl=tvSymbol=>`https://www.tradingview.com/chart/?symbol=${encodeURIComponent(String(tvSymbol||'')).replace(/%3A/gi,':')}`;

/** Price grid for the volume-zone builder: about 6 significant digits below the price, as a plain decimal string. */
export function ratioTickSize(price){
 const p=pos(price);if(!p)return null;
 const exp=Math.floor(Math.log10(p))-5;
 return exp>=0?String(10**exp):'0.'+'0'.repeat(-exp-1)+'1';
}

/** 1H / 4H / 1D trend with the 4H strategy rule (fourHourTrend), plus the EMA values behind it for the reason text. */
export function trendOf(rows,now=Date.now()){
 const closed=(Array.isArray(rows)?rows:[]).filter(r=>Number(r?.[6])<now);
 const trend=fourHourTrend(closed,now);
 // barAt: open time of the last closed candle (dom_alerts.mjs keys its 4H-close events on it).
 const barAt=closed.length&&Number.isFinite(Number(closed.at(-1)[0]))?Number(closed.at(-1)[0]):null;
 if(!trend)return {trend:null,labelKo:'자료 부족',reasonKo:`마감 봉 ${closed.length}/${TREND_MIN_BARS}개`,closedBars:closed.length,barAt};
 const closes=closed.map(r=>Number(r[4])),e100=seededEMA(closes,100).at(-1),e200=seededEMA(closes,200).at(-1),c=closes.at(-1);
 const labelKo=trend==='up'?'상승':trend==='down'?'하락':'횡보';
 const reasonKo=`EMA100${e100>e200?'>':e100<e200?'<':'='}EMA200 · 종가 EMA200 ${c>e200?'위':c<e200?'아래':'동일'}`;
 return {trend,labelKo,reasonKo,closedBars:closed.length,barAt,close:round(c),ema100:round(e100),ema200:round(e200)};
}

const sideOf=(lvl,price)=>lvl.high<price?'support':lvl.low>price?'resistance':'inside';
const distPct=(lvl,price)=>{const edge=lvl.high<price?lvl.high:lvl.low>price?lvl.low:price;return round(Math.abs(price-edge)/price*100,4)};

/** Supports below and resistances above the price: 4H / 1D volume zones (zoneBook) first, then 1H / 4H swing pivots
 * (engine.mjs levels), nearest first, at most `max` per side; a level within ZONE_TOUCH_PCT % of one already listed is
 * skipped. `inside`: a volume zone the price is in now. */
export function supportResistance({h1=[],h4=[],d1=[],price,symbol='RATIO',now=Date.now(),useZones=true,max=3}={}){
 const p=pos(price);if(!p)return {supports:[],resistances:[],inside:[]};
 const cands=[];
 if(useZones){
  const tick=ratioTickSize(p);
  // The profile builder only accepts USDT-style labels; the label only names its evidence record.
  const label=`${String(symbol).replace(/[^A-Z0-9]/g,'').slice(0,20)||'RATIO'}USDT`;
  for(const [interval,rows,tf] of [['4h',h4,'4H'],['1d',d1,'1D']]){
   let zones=null;
   try{zones=zoneBook(Array.isArray(rows)?rows:[],{symbol:label,tickSize:tick,interval})(now)}catch{zones=null}
   for(const z of zones||[]){const low=num(z.low),high=num(z.high);if(!(low>0&&high>=low))continue;
    cands.push({low,high,price:num(z.price)??(low+high)/2,kind:'ZONE',tf,sourceKo:`${tf} 매물대`,rank:z.rank??null,sharePct:z.sharePct!=null?round(z.sharePct,3):null})}
  }
 }
 const c1=normalizedKlines(Array.isArray(h1)?h1:[],now).filter(c=>c.closed),c4=normalizedKlines(Array.isArray(h4)?h4:[],now).filter(c=>c.closed);
 if(c1.length>=5){
  let lv=null;try{lv=levels(c1,c4,p)}catch{lv=null}
  for(const x of [...(lv?.supports||[]),...(lv?.resistances||[])]){const v=num(x.price);if(!(v>0))continue;
   const tf=String(x.source||'').toUpperCase().replace(' RANGE','');
   cands.push({low:v,high:v,price:v,kind:'SWING',tf,sourceKo:/range/.test(x.source)?`${tf} 24봉 고저`:`${tf} 스윙 ${x.kind==='support'?'저점':'고점'}`,time:x.time??null})}
 }
 const near=(a,b)=>{const t=ZONE_TOUCH_PCT/100;return a.low<=b.high*(1+t)&&b.low<=a.high*(1+t)};
 const pick=side=>{
  const list=cands.filter(c=>sideOf(c,p)===side).map(c=>({...c,distPct:distPct(c,p)}))
   .sort((a,b)=>a.distPct-b.distPct||(a.kind==='ZONE'?-1:1));
  const out=[];
  for(const c of list){if(out.length>=max)break;if(out.some(o=>near(o,c)))continue;out.push(c)}
  return out.map(c=>({low:round(c.low),high:round(c.high),price:round(c.price),kind:c.kind,tf:c.tf,sourceKo:c.sourceKo,distPct:c.distPct,
   ...(c.rank!=null?{rank:c.rank}:{}),...(c.sharePct!=null?{sharePct:c.sharePct}:{})}));
 };
 const inside=cands.filter(c=>c.kind==='ZONE'&&sideOf(c,p)==='inside').map(c=>({low:round(c.low),high:round(c.high),tf:c.tf,sourceKo:c.sourceKo}));
 return {supports:pick('support'),resistances:pick('resistance'),inside};
}

/** Latest value, 1H/4H/24H reference prices & changes, and up to `points` hourly closes for the sparkline. */
function ratioSnapshot(h1,now,points=48){
 const rows=(Array.isArray(h1)?h1:[]).filter(r=>pos(r?.[4])&&Number(r?.[0])<=now);
 if(!rows.length)return null;
 const last=rows.at(-1),price=Number(last[4]);
 const ref1h=pos(last[1])??(rows.length>=2?pos(rows.at(-2)[4]):null);
 const r4=[...rows].reverse().find(r=>Number(r[6])<=now-4*HOUR);
 const ref4h=r4?pos(r4[4]):(rows.length>=5?pos(rows.at(-5)[4]):null);
 const ref=[...rows].reverse().find(r=>Number(r[6])<=now-DAY);
 const ref24=ref?Number(ref[4]):null;
 return {price,priceAt:Math.min(now,Number(last[6])||now),
  ref1h,ref4h,ref24h:ref24,
  change1hPct:ref1h?round((price/ref1h-1)*100,4):null,
  change4hPct:ref4h?round((price/ref4h-1)*100,4):null,
  change24hPct:ref24?round((price/ref24-1)*100,4):null,
  spark:rows.slice(-points).map(r=>round(Number(r[4])))};
}

/** One ratio card (ETH/BTC ...): the inverse is shown too (the user calls it BTC/ETH). */
export function buildRatioCard(pair,{h1=null,h4=null,d1=null,now=Date.now(),error='',fetchedAt=null,stale=false}={}){
 const base={key:pair.key,kind:'RATIO',symbol:pair.symbol,label:pair.label,inverseLabel:pair.inverseLabel,tvSymbol:pair.tvSymbol,tvUrl:tradingViewUrl(pair.tvSymbol),
  sourceKo:RATIO_SOURCE_NOTE,fetchedAt:fetchedAt??null,stale:Boolean(stale)};
 const snap=ratioSnapshot(h1,now);
 if(!snap)return {...base,ok:false,errorKo:'조회 실패',error:String(error||'NO_DATA').slice(0,160),trends:null,supports:[],resistances:[],inside:[],spark:[]};
 const sr=supportResistance({h1,h4,d1,price:snap.price,symbol:pair.symbol,now});
 return {...base,ok:true,error:error?String(error).slice(0,160):'',price:round(snap.price),inverse:round(1/snap.price),priceAt:snap.priceAt,
  ref1h:round(snap.ref1h),ref4h:round(snap.ref4h),ref24h:round(snap.ref24h),
  change1hPct:snap.change1hPct,change4hPct:snap.change4hPct,change24hPct:snap.change24hPct,spark:snap.spark,
  trends:{'1h':trendOf(h1,now),'4h':trendOf(h4,now),'1d':trendOf(d1,now)},
  supports:sr.supports,resistances:sr.resistances,inside:sr.inside};
}

// ---- Own dominance record (hourly OHLC of BTC.D and ETH.D) ----

/** Fold one CoinGecko sample ({at, btcDomPct, ethDomPct}) into the hourly rows [hourStart, bo,bh,bl,bc, eo,eh,el,ec, samples]. */
export function appendDominanceCandle(rows,point,{maxRows=DOMINANCE_CANDLE_MAX_ROWS}={}){
 const list=Array.isArray(rows)?rows.filter(r=>Array.isArray(r)&&Number.isFinite(r[0])&&pos(r[4])):[];
 const at=Number(point?.at),b=pos(point?.btcDomPct),e=num(point?.ethDomPct);
 if(!Number.isFinite(at)||!b)return list;
 const t=Math.floor(at/HOUR)*HOUR,ev=e!=null&&e>0?e:null;
 const i=list.findIndex(r=>r[0]===t);
 if(i>=0){
  const r=[...list[i]];
  r[2]=Math.max(r[2],b);r[3]=Math.min(r[3],b);r[4]=b;
  if(ev!=null){if(pos(r[5])){r[6]=Math.max(r[6],ev);r[7]=Math.min(r[7],ev);r[8]=ev}else{r[5]=r[6]=r[7]=r[8]=ev}}
  r[9]=(Number(r[9])||1)+1;list[i]=r;
 }else{
  // An out-of-order sample older than the newest row is ignored (no rewriting of the past).
  if(list.length&&t<list.at(-1)[0])return list;
  list.push([t,b,b,b,b,ev,ev,ev,ev,1]);
 }
 return list.length>maxRows?list.slice(-maxRows):list;
}

/** First fill from the existing 7-day dominance-history.json points (market_dominance.mjs). */
export function seedDominanceCandles(history,rows=[]){
 let out=Array.isArray(rows)?rows:[];
 const pts=(Array.isArray(history)?history:[]).filter(x=>x&&Number.isFinite(x.at)&&pos(x.btcDomPct)).sort((a,b)=>a.at-b.at);
 const known=new Set(out.map(r=>r[0]));
 const extra=[];
 for(const p of pts){const t=Math.floor(p.at/HOUR)*HOUR;if(known.has(t))continue;extra.push(p)}
 if(!extra.length)return out;
 // Older points than the record: rebuild those hours first, then keep the record's rows.
 let seeded=[];for(const p of extra)seeded=appendDominanceCandle(seeded,p);
 const merged=new Map([...seeded,...out].map(r=>[r[0],r]));
 return [...merged.values()].sort((a,b)=>a[0]-b[0]).slice(-DOMINANCE_CANDLE_MAX_ROWS);
}

/** Kline-shaped rows [open, o, h, l, c, 0, closeTime] of one series ('btc' | 'eth') at 1H / 4H / 1D (UTC buckets). */
export function dominanceKlines(rows,series='btc',intervalMs=HOUR){
 const off=series==='eth'?4:0,out=[];
 for(const r of Array.isArray(rows)?rows:[]){
  const o=pos(r[1+off]),h=pos(r[2+off]),l=pos(r[3+off]),c=pos(r[4+off]);if(!o||!h||!l||!c)continue;
  const t=Math.floor(r[0]/intervalMs)*intervalMs,last=out.at(-1);
  if(last&&last[0]===t){last[2]=Math.max(last[2],h);last[3]=Math.min(last[3],l);last[4]=c}
  else out.push([t,o,h,l,c,0,t+intervalMs-1]);
 }
 return out;
}

/** BTC.D card (ETH.D in the same card): current value from CoinGecko, 24h change from market_dominance deltas,
 * trend and levels from the own hourly record (no volume: swing pivots only). */
export function buildDominanceCard({global=null,deltas=null,candles=[],now=Date.now(),error='',fetchedAt=null}={}){
 const rows=Array.isArray(candles)?candles:[];
 const spanDays=rows.length?round((Math.min(now,rows.at(-1)[0]+HOUR)-rows[0][0])/DAY,3):0;
 const days=spanDays?Math.floor(spanDays*10)/10:0;
 const base={key:'BTC.D',kind:'DOMINANCE',symbol:'BTC.D',label:'BTC.D',inverseLabel:null,tvSymbol:DOMINANCE_TV.btc,tvUrl:tradingViewUrl(DOMINANCE_TV.btc),
  ethTvUrl:tradingViewUrl(DOMINANCE_TV.eth),sourceKo:DOMINANCE_SOURCE_NOTE,fetchedAt:fetchedAt??null,
  history:{source:'OWN_HOURLY_RECORD',rows:rows.length,days,firstAt:rows[0]?.[0]??null,lastAt:rows.at(-1)?.[0]??null,
   noteKo:`자체 기록 ${days}일 (CoinGecko 무료 API에 도미넌스 과거 이력이 없어 서버가 직접 쌓는 중)`}};
 const price=pos(global?.btcDomPct);
 if(!price)return {...base,ok:false,errorKo:'조회 실패',error:String(error||'NO_DATA').slice(0,160),trends:null,supports:[],resistances:[],inside:[],spark:[]};
 const h1=dominanceKlines(rows,'btc',HOUR),h4=dominanceKlines(rows,'btc',4*HOUR),d1=dominanceKlines(rows,'btc',DAY);
 const sr=supportResistance({h1,h4,d1,price,symbol:'BTCD',now,useZones:false});
 const tr=(k,list,ms)=>{const t=trendOf(list,now);if(t.trend)return t;
  const need=TREND_MIN_BARS*ms/DAY;
  return {...t,labelKo:'기록 쌓는 중',reasonKo:`${days}일 / 약 ${need>=1?Math.ceil(need):+need.toFixed(1)}일 필요 (마감 봉 ${t.closedBars}/${TREND_MIN_BARS})`}};
 // 24h change: market_dominance deltas (7-day point history); without them, the own record's hourly close 24 h ago.
 let chg=deltas?.btcDomDelta??null,win=deltas?.windowHours??null,ethChg=deltas?.ethDomDelta??null;
 if(chg==null){
  const ref=[...rows].reverse().find(r=>r[0]+HOUR<=now-DAY&&r[0]+HOUR>=now-DAY-3*HOUR);
  if(ref){chg=round(price-ref[4],4);win=round((now-(ref[0]+HOUR))/HOUR,3);const e=num(global.ethDomPct);ethChg=e!=null&&pos(ref[8])?round(e-ref[8],4):null}
 }
 const curHourStart=Math.floor(now/HOUR)*HOUR;
 const curRow=[...rows].reverse().find(r=>r[0]===curHourStart)||rows.at(-1);
 const ref1hDom=curRow?pos(curRow[1]):null;
 const r4Dom=[...rows].reverse().find(r=>r[0]+HOUR<=now-4*HOUR&&r[0]+HOUR>=now-6*HOUR)||rows.at(-5);
 const ref4hDom=r4Dom?pos(r4Dom[4]):null;
 return {...base,ok:true,error:error?String(error).slice(0,160):'',price:round(price,6),valueAt:Number(global.at)||null,
  ref1h:round(ref1hDom,6),ref4h:round(ref4hDom,6),
  change1hPoint:ref1hDom!=null?round(price-ref1hDom,4):null,
  change4hPoint:ref4hDom!=null?round(price-ref4hDom,4):null,
  change24hPoint:chg,changeWindowHours:win,
  eth:{price:num(global.ethDomPct),change24hPoint:ethChg},
  spark:h1.slice(-168).map(r=>round(r[4],6)),
  trends:{'1h':tr('1h',h1,HOUR),'4h':tr('4h',h4,4*HOUR),'1d':tr('1d',d1,DAY)},
  supports:sr.supports,resistances:sr.resistances,inside:[]};
}

const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));

/**
 * Real-time short-horizon (1H 65% + 4H 35%) BTC vs ETH vs SOL dominance comparison.
 * Reacts immediately when BTC.D bounces or ETH/BTC·SOL/BTC pull back, even before 24h / EMA trends flip.
 */
export function buildLiveMomentumLeader({dominance=null,ratios=[]}={}){
 const okRatios=(Array.isArray(ratios)?ratios:[]).filter(c=>c&&c.ok&&c.kind==='RATIO');
 if(!okRatios.length)return null;
 const score={BTC:0,ETH:0,SOL:0};
 const pairMeta=Object.fromEntries(RATIO_PAIRS.map(p=>[p.key,p]));
 const parts=[];
 let hasSignal=false;

 for(const c of okRatios){
  const meta=pairMeta[c.key];if(!meta)continue;
  const {base,quote}=meta;
  const c1=num(c.change1hPct),c4=num(c.change4hPct);
  if(c1!=null){
   const pts=clamp(c1/1.2,-1,1)*26;
   score[base]+=pts;score[quote]-=pts;hasSignal=true;
  }
  if(c4!=null){
   const pts=clamp(c4/2.5,-1,1)*14;
   score[base]+=pts;score[quote]-=pts;hasSignal=true;
  }
  if(c1!=null)parts.push(`${c.label} 1H ${c1>=0?'+':''}${c1.toFixed(2)}%`);
 }

 const d1=num(dominance?.change1hPoint),d4=num(dominance?.change4hPoint);
 if(d1!=null){
  const pts=clamp(d1/0.4,-1,1)*22;
  score.BTC+=pts;score.ETH-=pts/2;score.SOL-=pts/2;hasSignal=true;
  parts.unshift(`BTC.D 1H ${d1>=0?'+':''}${d1.toFixed(2)}%p`);
 }
 if(d4!=null){
  const pts=clamp(d4/0.8,-1,1)*12;
  score.BTC+=pts;score.ETH-=pts/2;score.SOL-=pts/2;hasSignal=true;
 }
 if(!hasSignal)return null;

 const ranking=['BTC','ETH','SOL']
  .map(coin=>({coin,score:+score[coin].toFixed(1)}))
  .sort((a,b)=>b.score-a.score);
 const top=ranking[0],second=ranking[1];
 const gap=+(top.score-second.score).toFixed(1);
 const clear=gap>=6;
 const labelKo=clear?`실시간 ${top.coin} 강세`:`실시간 ${top.coin}·${second.coin} 경합`;
 return {best:top.coin,clear,gap,labelKo,summaryKo:parts.join(' · '),ranking};
}

/**
 * Rank BTC / ETH / SOL relative upside favorability from the 3 live ratio pairs (ETH/BTC, SOL/BTC, SOL/ETH)
 * and BTC.D corroboration, plus near-resistance (R1 <= 0.5%) caution for the #1 coin and real-time 1H/4H leader.
 */
export function buildRelativeStrengthLeader({dominance=null,ratios=[]}={}){
 const okRatios=(Array.isArray(ratios)?ratios:[]).filter(c=>c&&c.ok&&c.kind==='RATIO');
 if(!okRatios.length)return null;
 const score={BTC:0,ETH:0,SOL:0};
 const notes={BTC:[],ETH:[],SOL:[]};
 const cautions={BTC:[],ETH:[],SOL:[]};
 const tfW={'1h':6,'4h':10,'1d':14};
 const pairMeta=Object.fromEntries(RATIO_PAIRS.map(p=>[p.key,p]));

 for(const c of okRatios){
  const meta=pairMeta[c.key];if(!meta)continue;
  const {base,quote}=meta;
  let upTfs=[],downTfs=[];
  for(const [tf,w] of Object.entries(tfW)){
   const tr=c.trends?.[tf]?.trend;
   if(tr==='up'){score[base]+=w;score[quote]-=w;upTfs.push(tf.toUpperCase())}
   else if(tr==='down'){score[base]-=w;score[quote]+=w;downTfs.push(tf.toUpperCase())}
  }
  const chg=num(c.change24hPct);
  if(chg!=null){
   const pts=clamp(chg/5,-1,1)*15;
   score[base]+=pts;score[quote]-=pts;
  }
  if(upTfs.length){
   const chgTxt=chg!=null?` (${chg>=0?'+':''}${chg.toFixed(2)}%)`:'';
   notes[base].push(`${c.label} ${upTfs.join('·')} 상승${chgTxt}`);
  }else if(downTfs.length){
   const chgTxt=chg!=null?` (${chg>=0?'+':''}${chg.toFixed(2)}%)`:'';
   notes[quote].push(`${c.label} ${downTfs.join('·')} 하락${chgTxt}`);
  }else if(chg!=null&&Math.abs(chg)>=1){
   if(chg>0)notes[base].push(`${c.label} +${chg.toFixed(2)}%`);
   else notes[quote].push(`${c.label} ${chg.toFixed(2)}%`);
  }
  const r1=c.resistances?.[0];
  if(r1&&num(r1.distPct)!=null&&Number(r1.distPct)<=0.5){
   cautions[base].push(`${c.label} R1(${round(r1.price,5)}, +${Number(r1.distPct).toFixed(2)}%) 근접`);
  }
  const s1=c.supports?.[0];
  if(s1&&num(s1.distPct)!=null&&Number(s1.distPct)<=0.5){
   cautions[quote].push(`${c.label} S1(${round(s1.price,5)}, -${Number(s1.distPct).toFixed(2)}%) 근접`);
  }
 }

 if(dominance?.ok){
  const tr1h=dominance.trends?.['1h']?.trend;
  if(tr1h==='up'){score.BTC+=6;score.ETH-=3;score.SOL-=3;notes.BTC.push('BTC.D 1H 상승')}
  else if(tr1h==='down'){score.BTC-=6;score.ETH+=3;score.SOL+=3}
  const chgD=num(dominance.change24hPoint);
  if(chgD!=null){
   const pts=clamp(chgD/1.5,-1,1)*8;
   score.BTC+=pts;score.ETH-=pts/2;score.SOL-=pts/2;
   if(chgD>=0.4)notes.BTC.push(`BTC.D +${chgD.toFixed(2)}%p`);
  }
 }

 const ranking=['SOL','ETH','BTC']
  .map(coin=>({coin,score:+score[coin].toFixed(1),reasons:notes[coin].slice(0,2),cautions:cautions[coin].slice(0,2)}))
  .sort((a,b)=>b.score-a.score);
 const top=ranking[0],second=ranking[1];
 const gap=+(top.score-second.score).toFixed(1);
 const clear=gap>=8;
 const labelKo=clear?`${top.coin} 상승 가장 유리`:`${top.coin} 근소 우위 (${second.coin} 경합)`;
 const reasonParts=[...top.reasons];
 if(dominance?.ok&&top.coin!=='BTC'&&num(dominance.change24hPoint)!=null&&dominance.change24hPoint<=-0.4){
  reasonParts.push(`BTC.D ${dominance.change24hPoint.toFixed(2)}%p 하락`);
 }
 const summaryKo=reasonParts.length?reasonParts.join(' · '):`${top.coin} 상대강도 우세`;
 const cautionKo=top.cautions.length?`${top.cautions.join(' · ')} — 돌파 확인 또는 눌림 대응 유의`:'';
 const live=buildLiveMomentumLeader({dominance,ratios});
 return {best:top.coin,clear,gap,labelKo,summaryKo,cautionKo,ranking,live};
}

export function buildMarketRatiosReport({dominance=null,ratios=[],now=Date.now()}={}){
 const cards=[dominance,...ratios].filter(Boolean);
 const leader=buildRelativeStrengthLeader({dominance,ratios});
 return {ok:cards.some(c=>c.ok),updatedAt:now,readOnly:true,
  leader,
  sources:{dominance:DOMINANCE_SOURCE_NOTE,ratios:RATIO_SOURCE_NOTE,
   methodKo:'추세: 1H·4H·1D 각각 EMA100·EMA200과 마감 종가(4H 전략 추세 판정과 같은 기준) · 지지/저항: 4H·1D 매물대 + 1H·4H 스윙 고저'},
  cards};
}

/** Compact form for reports_push latest.json (no spark lines, no reasons). */
export function marketRatiosSummary(report){
 if(!report||!Array.isArray(report.cards))return null;
 const lv=list=>(list||[]).map(l=>l.low===l.high?l.price:[l.low,l.high]);
 return {updatedAt:report.updatedAt?new Date(report.updatedAt).toISOString():null,
  ...(report.leader?{leader:{best:report.leader.best,clear:report.leader.clear,ranking:report.leader.ranking.map(x=>({coin:x.coin,score:x.score}))}}:{}),
  cards:report.cards.map(c=>c.ok?{key:c.key,label:c.label,value:c.price,...(c.inverse!=null?{inverse:c.inverse,inverseLabel:c.inverseLabel}:{}),
   ...(c.change24hPct!==undefined?{change24hPct:c.change24hPct}:{}),...(c.change24hPoint!==undefined?{change24hPoint:c.change24hPoint}:{}),
   ...(c.eth?{ethD:c.eth.price}:{}),
   trend:Object.fromEntries(Object.entries(c.trends||{}).map(([k,t])=>[k,t.trend??null])),
   supports:lv(c.supports),resistances:lv(c.resistances),...(c.history?{historyDays:c.history.days}:{}),...(c.stale?{stale:true}:{})}
   :{key:c.key,label:c.label,error:'조회 실패'})};
}

/** Cached Binance spot kline reads for the ratio pairs. fetchRows(symbol, interval, limit) -> raw kline rows.
 * A failed read keeps the last rows for up to 30 minutes (marked stale), then the card shows 조회 실패. */
export class MarketRatioReader{
 constructor({fetchRows,now=Date.now,pairs=RATIO_PAIRS,staleMaxMs=30*60000}={}){
  if(typeof fetchRows!=='function')throw Error('MARKET_RATIO_FETCH_REQUIRED');
  Object.assign(this,{fetchRows,now,pairs,staleMaxMs});this.cache=new Map();
 }
 async #rows(symbol,interval){
  const cfg=RATIO_INTERVALS[interval],key=symbol+'|'+interval,hit=this.cache.get(key),now=this.now();
  if(hit?.rows&&now-hit.at<cfg.ttlMs)return {rows:hit.rows,at:hit.at,stale:false};
  if(hit?.pending)return hit.pending;
  if(hit?.failedAt&&now-hit.failedAt<60000)return hit.rows&&now-hit.at<this.staleMaxMs?{rows:hit.rows,at:hit.at,stale:true,error:hit.error}:{rows:null,error:hit.error};
  const pending=(async()=>{
   try{
    const rows=await this.fetchRows(symbol,interval,cfg.limit);
    if(!Array.isArray(rows)||!rows.length)throw Error('EMPTY_KLINES');
    const at=this.now();this.cache.set(key,{rows,at});return {rows,at,stale:false};
   }catch(e){
    const error=String(e?.message||e).slice(0,160),t=this.now();
    this.cache.set(key,{rows:hit?.rows??null,at:hit?.at??0,failedAt:t,error});
    return hit?.rows&&t-hit.at<this.staleMaxMs?{rows:hit.rows,at:hit.at,stale:true,error}:{rows:null,error};
   }
  })();
  this.cache.set(key,{...(hit||{}),pending});
  return pending;
 }
 /** All ratio cards. Never throws. */
 async cards(){
  const out=[];
  for(const pair of this.pairs){
   const got={};
   for(const iv of Object.keys(RATIO_INTERVALS))got[iv]=await this.#rows(pair.symbol,iv);
   const err=Object.values(got).map(g=>g.error).find(Boolean)||'';
   out.push(buildRatioCard(pair,{h1:got['1h'].rows,h4:got['4h'].rows,d1:got['1d'].rows,now:this.now(),error:err,
    fetchedAt:got['1h'].at??null,stale:Object.values(got).some(g=>g.stale)}));
  }
  return out;
 }
}
