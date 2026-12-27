// 점수 단타 (Sung 2026-12-26 "단타는 무조건 켠다는 생각으로 다시 연구해봐 지표를 추가해서 승률을 높이든 조건을 추가, 삭제, 수정 등등 해서 개선한 다음 …";
// research/score_scalp.md): the pure part. After a 5m spike has turned, 59 figures of the coin, of BTC, of the market and of Binance's order flow are put
// into one score: by how many per cent the coin should move against BTC in the next four hours. The trade goes the way of the score, long or short, when the
// score is worth more than the costs.
//
// Every figure is worked out here exactly as in the study (scripts/feat.py of the reports repository), from candles that had closed by then. A figure that
// cannot be had is NaN, which the model knows how to read. No network, no order, no file in this module.
import {detectScalpReversal} from './scalp_reversal.mjs';
import {replayNetRR} from './long_backtest.mjs';

export const SCORE_BAR=300_000,SCORE_MIN=60_000,SCORE_HOUR=3_600_000,SCORE_DAY=86_400_000;
/** The detector, loosened: it only says when a coin is looked at. Its own side is not used, the score picks the side. */
export const SCORE_DETECT=Object.freeze({minMovePct:2.5,minMoveAtr:1.5,climaxVolume:0,rsiExtreme:50,wickShare:.35,maxRetracedBeforeEntry:.5,retracements:Object.freeze([.382,.5,.618]),stopAtr:.25});
/** universe: the largest coins by 24h turnover. share: of the account, one place at size 1. volPct: the size is share x volPct / (what the coin moves in four hours),
 * within minSize and maxSize. sameSide: places that may point one way. holdMs: from the close of the signal's candle, not from the entry (as in the study). gapPct: no entry when the price jumped by more than this between two candles. */
export const SCORE_RULES=Object.freeze({universe:200,slots:10,sameSide:6,share:.1,volPct:5,minSize:.4,maxSize:1.5,holdMs:4*SCORE_HOUR,gapPct:30,minAgeBars:864,history:2400,
 /** As in the study the entry is five minutes after the candle closed: right away was worse there. An order later than lateMs is not taken. */
 enterMs:5*SCORE_MIN,lateMs:7*SCORE_MIN});
/** The two books. edge: how much the score must be above the costs, in per cent. tp: of the price. stop: an emergency stop, far away; none: null. */
export const SCORE_BOOKS=Object.freeze([
 Object.freeze({key:'main',label:'기본',edge:3,tp:6,stop:50}),
 Object.freeze({key:'win',label:'승률형',edge:2,tp:3,stop:null}),
]);
/** What one round trip is taken to cost when a trade is chosen, in per cent, by turnover rank (from 0). */
export const scoreCost=rank=>rank<20?.21:rank<100?.31:.51;
/** Shares of the price. maker / taker: fees. touch: how far past the target a trade must go. stopSlip, lateSlip: how much worse than the stop, and than the
 * price after four hours, it sells when no book could be read. */
export const SCORE_COSTS=Object.freeze({maker:.0002,taker:.0005,touch:.0003,stopSlip:.002,lateSlip:.0012});

const LOG=Math.log,NAN=Number.NaN;
const fin=Number.isFinite;

// ---- The model ---------------------------------------------------------------------------------------------------------
const bytes=(s,T)=>{const b=Buffer.from(String(s??''),'base64'),a=new ArrayBuffer(b.length);if(b.length%T.BYTES_PER_ELEMENT)throw Error('SCORE_MODEL_INVALID');new Uint8Array(a).set(b);return new T(a)};
/** The trees of models/gate_score_4h.json. predict(values): the mean of the bags for figures in the order of `features`. Throws on a damaged file. */
export function scoreModel(raw){
 if(raw?.v!==1||!Array.isArray(raw.features)||!(raw.bags>0)||!(raw.horizonBars>0))throw Error('SCORE_MODEL_INVALID');
 const root=bytes(raw.root,Int32Array),feature=bytes(raw.feature,Uint8Array),flags=bytes(raw.flags,Uint8Array),threshold=bytes(raw.threshold,Float64Array),left=bytes(raw.left,Int32Array),right=bytes(raw.right,Int32Array),leaf=bytes(raw.leaf,Float64Array);
 const n=feature.length,ok=c=>c>=0?c<n:-c-1<leaf.length;
 if(root.length!==raw.trees||!n||[flags,threshold,left,right].some(a=>a.length!==n)||!root.every(ok)||!left.every(ok)||!right.every(ok)||!feature.every(f=>f<raw.features.length)||!leaf.every(fin))throw Error('SCORE_MODEL_INVALID');
 const predict=values=>{
  let sum=0;
  for(let t=0;t<root.length;t++){
   let i=root[t];
   while(i>=0){
    let v=values[feature[i]];const f=flags[i];
    // LightGBM: flags = 2 x missing type (2: NaN) + default left. A NaN where training had none is read as 0.
    if(v!==v){if(f>>1===2){i=f&1?left[i]:right[i];continue}v=0}
    i=v<=threshold[i]?left[i]:right[i];
   }
   sum+=leaf[-i-1];
  }
  return sum/raw.bags;
 };
 return {name:raw.name,trainedTo:raw.trainedTo,features:raw.features,horizonBars:raw.horizonBars,sdFloor:raw.sdFloor,predict,
  /** The score: the expected move against BTC in per cent, + up. null when the coin has no history to go by. */
  score(f){
   const s=f.sd1d*Math.sqrt(raw.horizonBars)+raw.sdFloor;if(!fin(s))return null;
   // The study kept its figures as 32-bit numbers, and the thresholds were cut between those.
   return predict(Float32Array.from(raw.features,k=>f[k]??NAN))*s;
  }};
}

// ---- Candles -> arrays -------------------------------------------------------------------------------------------------
/** The last `n` 5m slots before `at` from rows [openTime, open, high, low, close, baseVolume, closeTime, quoteVolume]. A slot without a candle takes the last
 * close, for an hour at most, as the study did. first: slots since the first candle there is. */
export function scoreGrid(rows,at,n=SCORE_RULES.history){
 const h=new Float64Array(n).fill(NAN),l=new Float64Array(n).fill(NAN),c=new Float64Array(n).fill(NAN),q=new Float64Array(n);
 for(const r of rows){const i=n-(at-r[0])/SCORE_BAR;if(!Number.isInteger(i)||i<0||i>=n||!(r[4]>0))continue;h[i]=r[2];l[i]=r[3];c[i]=r[4];q[i]=r[5]*r[4]}
 for(let i=1,gap=0;i<n;i++){if(fin(c[i])){gap=0;continue}if(++gap<=12&&fin(c[i-1]))h[i]=l[i]=c[i]=c[i-1]}
 return {n,h,l,c,q};
}
const sumLast=(v,k,end=v.length)=>{let s=0;for(let i=Math.max(0,end-k);i<end;i++)if(v[i]===v[i])s+=v[i];return s};
const LAGS=[['5m',1],['15m',3],['1h',12],['4h',48],['24h',288],['72h',864],['7d',2016]];
/** Returns and calm of one coin: the part that BTC has as well. */
function own(g){
 const {n,c}=g,p=c[n-1],f={};
 for(const [k,lag] of LAGS)f['r'+k]=(p/(c[n-1-lag]??NAN)-1)*100;
 const sd=k=>{let s=0;for(let i=n-k;i<n;i++){const r=LOG(c[i])-LOG(c[i-1]);if(r===r)s+=Math.min(.3,Math.max(-.3,r))**2}return Math.sqrt(s/k)*100};
 f.sd1d=sd(288);f.sd2h=sd(24);return f;
}
/** What of BTC goes into every coin's figures. */
export function scoreBtc(rows,at){const f=own(scoreGrid(rows,at,2020));return {r15m:f.r15m,r1h:f.r1h,r4h:f.r4h,r24h:f.r24h,r7d:f.r7d,sd1d:f.sd1d}}
/** The mean move of the largest coins at a full hour, from their closed 1h candles: {m_r1h, m_r4h, m_r24h}. rows: one list a coin; launched: when each began (ms). */
export function scoreMarket(coins,hour){
 const out={},sums={m_r1h:[0,0],m_r4h:[0,0],m_r24h:[0,0]};
 for(const {rows,launched} of coins){
  if(launched&&hour-launched<=3*SCORE_DAY)continue;
  const at=t=>rows.find(r=>r[0]===t)?.[4]??NAN,p=at(hour-SCORE_HOUR);
  for(const [k,h] of [['m_r1h',1],['m_r4h',4],['m_r24h',24]]){const v=(p/at(hour-(h+1)*SCORE_HOUR)-1)*100;if(fin(v)){sums[k][0]+=v;sums[k][1]++}}
 }
 for(const [k,[s,n]] of Object.entries(sums))out[k]=n?s/n:NAN;
 return out;
}

const median=a=>{const s=Float64Array.from(a).sort(),m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2};
/** Binance's figures. b: {klines: rows as /fapi/v1/klines, oi: [{t, oi, usd}], topAccounts, topPositions, accounts: [{t, v}], premium: rows as premiumIndexKlines}. */
function flow(b,g,at,q24,f){
 const n=g.n,N=600,qb=new Float64Array(N).fill(NAN),ct=new Float64Array(N).fill(NAN),tb=new Float64Array(N).fill(NAN),bc=new Float64Array(N).fill(NAN);
 for(const r of b.klines??[]){const i=N-(at-Number(r[0]))/SCORE_BAR;if(!Number.isInteger(i)||i<0||i>=N)continue;bc[i]=+r[4];qb[i]=+r[7];ct[i]=+r[8];tb[i]=+r[10]}
 const Q24=sumLast(qb,288);
 if(Q24>0){
  for(const [k,m] of [['tk15m',3],['tk1h',12],['tk4h',48],['tk24h',288]]){const Q=sumLast(qb,m);f[k]=Q>0?2*sumLast(tb,m)/Math.max(Q,1)-1:NAN}
  const C1=sumLast(ct,12),C24=sumLast(ct,288),Q4=Math.max(sumLast(qb,48),1);
  f.sz1h=LOG((sumLast(qb,12)/Math.max(C1,1)+1)/(Q24/Math.max(C24,1)+1));f.ct1h=C1*24/Math.max(C24,1);f.bnr=LOG((Q24+1)/(q24+1));
  // The two venues quote some coins in lots of 1000: the power of ten between them is taken out.
  const ratio=[];for(let i=0;i<Math.min(N,n);i++){const v=g.c[n-1-i]/bc[N-1-i];if(fin(v))ratio.push(v)}
  const unit=ratio.length?10**Math.round(Math.log10(median(ratio))):NAN;f.bdev=(g.c[n-1]/(bc[N-1]*unit)-1)*100;
  // The side of the 5m candles with larger trades than usual (the day before each), and of the others, over four hours.
  let big=0,small=0;
  for(let i=N-48;i<N;i++){
   const size=x=>qb[x]/Math.max(ct[x],1),before=[];for(let x=i-288;x<i;x++){const v=size(x);if(v===v)before.push(v)}
   const d=2*tb[i]-qb[i];if(d!==d)continue;
   if(before.length>=100&&size(i)>median(before))big+=d;else small+=d;
  }
  f.bigtk=big/Q4;f.smltk=small/Q4;
 }
 // Positions: the state at the last quarter of an hour that was over five minutes ago; a gap of two hours at most is bridged.
 const Q=900_000,last=Math.floor((at-SCORE_BAR)/Q)*Q,state=(list,key)=>{const m=new Map((list??[]).map(x=>[Number(x.t),Number(x[key])]));return back=>{for(let i=0;i<=8;i++){const v=m.get(last-(back+i)*Q);if(fin(v))return v}return NAN}};
 const oi=state(b.oi,'oi'),worth=state(b.oi,'usd');
 for(const [k,m] of [['oi15m',1],['oi1h',4],['oi4h',16],['oi24h',96]]){const was=oi(m);f[k]=was>0?(oi(0)/was-1)*100:NAN}
 f.oiq=LOG(Math.max(worth(0),1))-LOG(q24+1);
 for(const [k,list] of [['tlc',b.topAccounts],['tlp',b.topPositions],['gl',b.accounts]]){const at_=state(list,'v'),v=x=>{const y=at_(x);return y>0?LOG(y):NAN};f[k]=v(0);f[k+'d']=v(0)-v(96)}
 const pm=new Float64Array(288).fill(NAN);for(const r of b.premium??[]){const i=288-(at-Number(r[0]))/SCORE_BAR;if(Number.isInteger(i)&&i>=0&&i<288)pm[i]=+r[4]*100}
 for(let i=1,gap=0;i<288;i++){if(fin(pm[i])){gap=0;continue}if(++gap<=3&&fin(pm[i-1]))pm[i]=pm[i-1]}
 f.pm=pm[287];if(fin(f.pm)){f.pm1h=sumLast(pm,12)/12;f.pm24h=sumLast(pm,288)/288}
}
/**
 * All figures of a coin at `at`, the open of the candle after the signal, or null while it is younger than three days.
 * rows: its 5m candles (2,400 of them); btc: scoreBtc; market: scoreMarket; binance: see flow(), null when it is not listed there; funding: [{t, rate}] of
 * Gate.io; launched: when its trading began (ms); rank: by turnover, from 0.
 */
export function scoreFeatures({rows,at,btc,market,binance=null,funding=[],launched,rank}){
 // The study's candles begin in October 2020: no coin is older than that to the model.
 const age=(at-Math.max(launched,Date.UTC(2020,9,1)))/SCORE_BAR;if(!(age>SCORE_RULES.minAgeBars))return null;
 const g=scoreGrid(rows,at),{n,h,l,c,q}=g,p=c[n-1];if(!fin(p))return null;
 const f=own(g);
 f.z1h=f.r1h/(f.sd1d*12**.5+1e-6);f.z4h=f.r4h/(f.sd1d*48**.5+1e-6);
 for(const [k,m] of [['pos1d',288],['pos7d',2016]]){let hi=-Infinity,lo=Infinity,seen=0;for(let i=n-m;i<n;i++)if(h[i]===h[i]){hi=Math.max(hi,h[i]);lo=Math.min(lo,l[i]);seen++}f[k]=seen>=m/2?(p-lo)/(hi-lo+1e-12):NAN}
 const q24=sumLast(q,288);f.vr1h=sumLast(q,12)*24/(q24+1);f.vr15=sumLast(q,3)*96/(q24+1);
 let mean=0,k=0;for(const v of c)if(v===v){mean+=v;k++}f.ema=(p/(mean/k)-1)*100;
 for(const x of ['r15m','r1h','r4h','r24h','r7d']){f['b_'+x]=btc[x];f['x_'+x]=f[x]-btc[x]}f.b_sd=btc.sd1d;
 if(binance)flow(binance,g,at,q24,f);
 const H=Math.floor(at/SCORE_HOUR)*SCORE_HOUR;f.fund24=0;for(const r of funding)if(r.t>=H-SCORE_DAY&&r.t<H)f.fund24+=r.rate*100;
 f.age=age/288;f.rk=rank;Object.assign(f,market);
 const day=new Date(at);f.hr=(day.getUTCHours()+9)%24;f.dow=(day.getUTCDay()+6)%7;
 return f;
}

// ---- Signals and trades ------------------------------------------------------------------------------------------------
/** Has a spike just turned in the 60 closed candles before `at`? The evidence, or null. */
export function scoreEvent({rows,symbol,at}){
 const before=rows.filter(r=>r[0]<at&&r[0]>=at-60*SCORE_BAR);if(before.length!==60||before.at(-1)[0]!==at-SCORE_BAR)return null;
 const win=before.slice(-7);let hi=-Infinity,lo=Infinity;for(const r of win){hi=Math.max(hi,r[2]);lo=Math.min(lo,r[3])}
 if(!(lo>0)||(hi-lo)/lo*100<SCORE_DETECT.minMovePct)return null;
 const det=detectScalpReversal(before,{symbol,now:at+1000,interval:'5m',settings:SCORE_DETECT});
 return det.ok&&replayNetRR(det,before.at(-1)[4])!==null?{movePct:det.evidence.movePct,spike:det.direction==='LONG'?'DOWN':'UP'}:null;
}
/** The size of a place against `share` of the account: smaller for a coin that moves more. */
export const scoreSize=sd1d=>Math.min(SCORE_RULES.maxSize,Math.max(SCORE_RULES.minSize,SCORE_RULES.volPct/(sd1d*Math.sqrt(48))));
/**
 * Which of a candle's signals a book takes, best first. signals: [{symbol, score, edge}]; held: its open trades [{symbol, direction}].
 * -> [{signal, why}], why null: taken.
 */
export function scorePick(signals,held,book){
 const R=SCORE_RULES,open=[...held],out=[];
 for(const s of [...signals].filter(s=>s.edge>book.edge).sort((a,b)=>b.edge-a.edge||(a.symbol<b.symbol?-1:1))){
  const direction=s.score>0?'LONG':'SHORT',why=open.some(o=>o.symbol===s.symbol)?'SAME_COIN':open.length>=R.slots?'SLOTS_FULL':open.filter(o=>o.direction===direction).length>=R.sameSide?'SIDE_FULL':null;
  if(!why)open.push({symbol:s.symbol,direction});out.push({signal:s,why});
 }
 return out;
}
/** What a market order of `qty` contracts gets from the book: the average price, null when the book is too thin for it. */
export function scoreBookPrice(levels,qty){
 let left=qty,paid=0;for(const [p,q] of levels??[]){const x=Math.min(left,q);paid+=x*p;left-=x;if(left<=1e-9)return paid/qty}
 return null;
}
/** The order in whole contracts: {qty, usd} or null when it is below the venue's smallest. */
export function scoreOrder({price,usd,contract}){
 const mult=Number(contract?.contractSizeBase),step=Number(contract?.contractStep)||1;if(!(mult>0)||!(price>0))return null;
 const qty=+(Math.floor(usd/(price*mult)/step+1e-9)*step).toPrecision(12);
 return qty>=Math.max(step,Number(contract.minContracts)||0)&&qty>0?{qty,usd:qty*mult*price}:null;
}
/**
 * An entered trade from its 1m candles (rows, traded prices), as of `now`. Only whole minutes after the entry count. The target is a resting order: filled
 * when the price has traded beyond it. When a minute holds both, the stop is taken to have come first. exitBook: what the book gave when the four hours were
 * over, if it was read then. at: the close of the signal's candle, from which the four hours count. Shares of the amount.
 */
export function scoreTrade({rows,funding=[],entryAt,at=entryAt,entry,direction,tp,stop,now,exitBook=null,costs=SCORE_COSTS}){
 const d=direction==='LONG'?1:-1,end=at+SCORE_RULES.holdMs,target=entry*(1+d*tp/100),out=stop?entry*(1-d*stop/100):null,from=Math.ceil(entryAt/SCORE_MIN)*SCORE_MIN,over=Math.ceil(end/SCORE_MIN)*SCORE_MIN;
 let mark=entry,worst=0,exit=null,exitAt=null,reason=null,fee=costs.taker,next=null;
 for(const r of rows){
  if(r[0]<from||!(r[4]>0))continue;
  if(r[0]>=over){next??=r;break}
  if(r[0]+SCORE_MIN>now)break;
  const bad=d>0?r[3]:r[2],good=d>0?r[2]:r[3];
  if(out!==null&&d*(bad-out)<=0){worst=Math.min(worst,d*(bad/entry-1));exit=(d>0?Math.min(out,r[1]):Math.max(out,r[1]))*(1-d*costs.stopSlip);exitAt=r[0];reason='STOP';break}
  worst=Math.min(worst,d*(bad/entry-1));mark=r[4];
  if(d*(good-target*(1+d*costs.touch))>=0){exit=target;exitAt=r[0];reason='TP';fee=costs.maker;break}
 }
 if(!reason&&now>=end){
  if(exitBook?.price>0){exit=exitBook.price;exitAt=exitBook.at;reason='TIME'}
  else if(next){exit=next[1]*(1-d*costs.lateSlip);exitAt=next[0];reason='TIME'}
  // No trade for half an hour after the four hours: gone from the venue. The last price, 1 % worse.
  else if(now>=end+30*SCORE_MIN){exit=mark*(1-d*.01);exitAt=end;reason='GONE'}
 }
 const price=reason?exit:mark,until=reason?exitAt:now,paid=funding.filter(f=>f.t>entryAt&&f.t<=until).reduce((a,f)=>a+f.rate,0),move=d*(price/entry-1),cost=costs.taker+fee*price/entry;
 return {status:reason?'CLOSED':'OPEN',reason,mark:price,exit:reason?exit:null,exitAt,target,stop:out,endAt:end,move,funding:-d*paid,cost,net:move-d*paid-cost,worst};
}
/**
 * The mean result of closed trades in per cent and how far chance alone may have moved it: 2.6 standard errors either way. Trades of one day go up and down
 * together, so the day and not the trade is the unit. 2.6 and not 1.645: neighbouring days are alike as well and the profit is looked at three times. With it a
 * book that earns nothing passes 4 to 7 times in a hundred, with 1.645 16 to 21 times (scripts/neon5.py of the study). {avg, low, high}; low and high are null with fewer than ten days.
 */
export function scoreInterval(trades){
 const days=new Map(),n=trades.length;if(!n)return {avg:null,low:null,high:null};
 let sum=0;for(const t of trades){const x=100*t.trade.net,d=kstDay(t.at??t.trade.exitAt),e=days.get(d)??[0,0];e[0]+=x;e[1]++;days.set(d,e);sum+=x}
 const avg=sum/n,m=days.size;if(m<10)return {avg,low:null,high:null};
 let v=0;for(const [s,k] of days.values())v+=(s-k*avg)**2;const w=2.6*Math.sqrt(v*m/(m-1))/n;return {avg,low:avg-w,high:avg+w};
}
const kstDay=t=>new Date(t+9*SCORE_HOUR).toISOString().slice(0,10);
/** Trades -> the figures of the page and the report. capital: USD, never compounded. */
export function scoreStats(trades,capital){
 const done=trades.filter(t=>t.trade.status==='CLOSED').sort((a,b)=>a.trade.exitAt-b.trade.exitAt||(a.id<b.id?-1:1)),open=trades.filter(t=>t.trade.status==='OPEN'),days={},side=k=>{const l=done.filter(t=>t.direction===k);return {trades:l.length,netUSD:l.reduce((a,t)=>a+t.trade.net*t.usd,0)}};
 let sum=0,peak=0,mdd=0,gain=0,loss=0,wins=0;
 for(const t of done){const x=t.trade.net*t.usd;sum+=x;if(x>0){wins++;gain+=x}else loss-=x;peak=Math.max(peak,sum);mdd=Math.max(mdd,peak-sum);const d=kstDay(t.trade.exitAt);days[d]=(days[d]??0)+x}
 const n=done.length,mean=k=>{const l=trades.map(t=>t[k]).filter(fin);return l.length?l.reduce((a,x)=>a+x,0)/l.length:null},range=scoreInterval(done);
 return {trades:n,wins,winPct:n?100*wins/n:null,netUSD:sum,netPct:100*sum/capital,avgPct:range.avg,avgLowPct:range.low,avgHighPct:range.high,profitFactor:loss>0?gain/loss:null,maxDrawdownUSD:mdd,worstUSD:n?Math.min(...done.map(t=>t.trade.net*t.usd)):null,
  worstDayUSD:n?Math.min(...Object.values(days)):null,takeProfits:done.filter(t=>t.trade.reason==='TP').length,long:side('LONG'),short:side('SHORT'),open:open.length,openUSD:open.reduce((a,t)=>a+t.trade.net*t.usd,0),
  /** How much worse than the middle of the book the entries were, on average, in per cent. */
  slipPct:mean('slipPct'),
  /** How far the price had gone the trade's way between the signal's close and the entry: + is a worse entry. */
  driftPct:mean('driftPct')};
}
