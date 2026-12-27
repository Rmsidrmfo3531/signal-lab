// 처진 알트 숏 (Sung 2026-12-23 "아니 현재 실계좌에 넣어보고 또 해볼 만한 시도들이 있는지 검증해줘"): the pure rules of the
// strategy the studies call W1 (research/weak_short.md). It has nothing to do with the scalp: no 5m signal, no averaging in.
//
// Once a day (09:00 KST) the ten coins that hang lowest under their own 50-bar average of 4H closes are sold short. A coin leaves
// when it is no longer among the twenty weakest, or 20 % above its entry. After a sharp BTC rise everything is closed for 48 hours.
// No network, no order and no file in this module.
import {DAY,NET_EXCLUDED,netSegmentStart} from './gate_net.mjs';

export const WEAK_BAR=14_400_000;
/** checkHour: UTC hour of the daily look (0 = 09:00 KST). keep / fill: ranks (0 = weakest) a held coin may keep, a new one may have. */
export const WEAK_RULES=Object.freeze({top:100,minDayUSD:1e6,minAge:18,window:42,minBars:17,ema:50,slots:10,keep:20,fill:30,minCoins:15,
 stopPct:20,coolBars:6,restBars:12,shockZ:2,shockBars:180,shockMin:60,refAtr:.025,sizeMin:.4,sizeMax:1.5,hedgeBandPct:5,checkHour:0});
export const WEAK_BTC='BTCUSDT';
/** Until 2026-12-28 as much BTC was bought as the shorts were worth. Taken out: it got in the way of Sung's own BTC trades (Sung
 * 2026-12-28 "처진 알트 숏에 btc롱은 빼줬으면 해 자꾸 내 수동매매에 방해가 돼"). In the study the largest fall from a peak goes from
 * 30 % to 52 % at size 1 without it (research/weak_short.md). true brings it back; what is left of one is sold while this is false. */
export const WEAK_BTC_SIDE=false;

export const weakBarOf=t=>Math.floor(t/WEAK_BAR)*WEAK_BAR;
/** The last daily look that should have happened by the open of bar `bar`. */
export const weakDueBar=bar=>{const h=WEAK_RULES.checkHour*3_600_000;return Math.floor((bar-h)/DAY)*DAY+h};
/** An ordinary coin: no stock, index, metal or currency contract, no stablecoin. */
export const weakCoin=c=>Boolean(c)&&!c.tradfi&&!NET_EXCLUDED.has(c.symbol);

// Rows: [openTime,open,high,low,close,baseVolume,closeTime,quoteVolume], oldest first (GateMarketData.klines).
/** One coin as known at the open of bar `bar` (only finished bars are read): {day, atrPct, score, close} or null when it has too
 * little history or no candle for the bar just closed. score: how far the close is from its average, in ATRs. */
export function weakFeatures(rows,bar){
 const R=WEAK_RULES,past=rows.filter(r=>r[0]<bar);
 if(!past.length||past.at(-1)[0]!==bar-WEAK_BAR)return null;
 const seg=past.slice(netSegmentStart(past)),last=seg.at(-1),from=bar-R.window*WEAK_BAR;
 if((last[0]-seg[0][0])/WEAK_BAR<R.minAge)return null;
 let ema=null,vol=0,nv=0,tr=0,nt=0;
 for(let i=0;i<seg.length;i++){
  const [at,,h,l,c]=seg[i];
  ema=ema===null?c:ema+2/(R.ema+1)*(c-ema);
  if(at<from)continue;
  if(Number.isFinite(seg[i][7])){vol+=seg[i][7];nv++}
  if(i>0&&seg[i-1][0]===at-WEAK_BAR){const p=seg[i-1][4];tr+=Math.max(h-l,Math.abs(h-p),Math.abs(l-p));nt++}
 }
 if(nv<R.minBars||nt<R.minBars)return null;
 const close=last[4],atrPct=tr/nt/close,score=(close/ema-1)/atrPct,day=vol/nv*6;
 return atrPct>0&&Number.isFinite(score)&&Number.isFinite(day)?{day,atrPct,score,close}:null;
}
/** Until when it rests after a sharp BTC rise: the close of the last 4H bar that rose more than shockZ standard deviations of the
 * 180 bars before it, plus 48 hours; null when there was none in that time. Throws when BTC's candles do not reach far enough or
 * the bar just closed is missing: "no rise" must never come from a hole. */
export function weakRestUntil(rows,bar){
 const R=WEAK_RULES,past=rows.filter(r=>r[0]<bar);
 if(past.at(-1)?.[0]!==bar-WEAK_BAR)throw Error('WEAK_BTC_CANDLE_MISSING');
 const ret=past.map((r,i)=>i>0&&past[i-1][0]===r[0]-WEAK_BAR?Math.log(r[4]/past[i-1][4]):null);
 for(let j=0;j<R.restBars;j++){
  const i=past.length-1-j,at=bar-(j+1)*WEAK_BAR;
  if(past[i]?.[0]!==at||ret[i]===null)throw Error('WEAK_BTC_CANDLE_MISSING');
  const before=ret.slice(Math.max(0,i-R.shockBars),i).filter(x=>x!==null);
  if(before.length<R.shockMin)throw Error('WEAK_BTC_HISTORY_SHORT');
  const mean=before.reduce((a,x)=>a+x,0)/before.length,sd=Math.sqrt(before.reduce((a,x)=>a+(x-mean)**2,0)/before.length);
  if(sd>0&&ret[i]/sd>R.shockZ)return at+WEAK_BAR+R.restBars*WEAK_BAR;
 }
 return null;
}
/** How much BTC rose (%) in the 4H bar that began the rest which ends at `until`; null when those candles are not there. */
export function weakShockPct(rows,until){
 const at=until-(WEAK_RULES.restBars+1)*WEAK_BAR,i=rows.findIndex(r=>r[0]===at);
 return i>0&&rows[i-1][0]===at-WEAK_BAR&&rows[i-1][4]>0?(rows[i][4]/rows[i-1][4]-1)*100:null;
}
/** What the daily look asks for. coins: [{symbol, day, atrPct, score}] of every coin that could be read; held: symbols short now.
 * -> {coins, size, exits:[symbol], wants:[symbol] weakest first (more than the free seats, so a coin that is taken can be passed
 * over), rank: Map symbol -> 0 for the weakest} or null when there are too few coins to rank. BTC counts among the largest 100 but
 * is never sold: it was the other side of the trade in the study, and is traded by hand. */
export function weakPlan(coins,held=new Set()){
 const R=WEAK_RULES;
 const top=coins.filter(c=>c&&c.day>=R.minDayUSD).sort((a,b)=>b.day-a.day||(a.symbol<b.symbol?-1:1)).slice(0,R.top);
 const list=top.filter(c=>c.symbol!==WEAK_BTC).sort((a,b)=>a.score-b.score||(a.symbol<b.symbol?-1:1));
 if(list.length<R.minCoins)return null;
 const a=top.map(c=>c.atrPct).sort((x,y)=>x-y),mid=a.length%2?a[(a.length-1)/2]:(a[a.length/2-1]+a[a.length/2])/2;
 const rank=new Map(list.map((c,i)=>[c.symbol,i]));
 return {coins:top.length,medianAtrPct:mid,size:Math.min(R.sizeMax,Math.max(R.sizeMin,R.refAtr/mid)),rank,
  exits:[...held].filter(s=>!(rank.get(s)<R.keep)),wants:list.slice(0,R.fill).map(c=>c.symbol).filter(s=>!held.has(s))};
}
