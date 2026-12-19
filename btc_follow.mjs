// BTC-led alt follow (user 2026-12-19 "비트코인이 반등하면 다른 종목들도 거의 오르는데 이것에 대한 눌림롱을 진행하고 싶어 물론
// 하락할 때는 반등숏을 하고 싶고", "한 번 테스트해보고 싶어 가상매매에 일단"): when BTC has bounced off a recent low (or dropped
// off a recent high) on closed 1H candles, alts that move with BTC and have followed it are entered on their first short
// pullback: long after a dip in a BTC bounce, short after a pop in a BTC drop. Exit at the alt's stop (the pullback's extreme),
// its target, BTC breaking the swing the move started from, or the time cap. Pure functions on candle rows
// [t, o, h, l, c, ...]: the backtest (research/majors_follow.mjs) and the paper ledger (btc_follow_paper.mjs) share them.
export const BTC_FOLLOW_DEFAULTS=Object.freeze({
 lookback:48,      // 1H candles the BTC swing low / high is taken from
 swingWithin:24,   // the swing is one of the last 24 candles
 rallyPct:2.5,     // BTC has come back at least this far from the swing (%)
 emaLen:20,        // ... and closed on the right side of EMA(20) of 1H closes
 followShare:0.7,  // the alt has moved at least followShare x rallyPct from its own swing
 depth:0.382,      // the pullback: the alt gave back at least this share of its move ...
 keep:0.2,         // ... and still holds at least this share of it
 minStopPct:0.3,   // the stop is at least this far from the close (%)
 maxStopPct:5,     // a wider stop is not taken (%)
 exit:'high',      // 'high': take profit at the alt's move extreme; 'r2': at 2 x the risk
 maxBars:24,       // time cap (1H candles)
 corrBars:720,     // correlation of 1H log returns with BTC over the last 30 days ...
 minCorr:0.6,      // ... at least this
});
export const BTC_FOLLOW_ALTS=Object.freeze(['ETHUSDT','SOLUSDT','XRPUSDT','DOGEUSDT','BNBUSDT','ADAUSDT','AVAXUSDT','LINKUSDT','LTCUSDT','DOTUSDT','SUIUSDT','BCHUSDT']);

export function emaSeries(xs,n){const out=new Array(xs.length).fill(null),k=2/(n+1);let e=null,s=0;
 for(let i=0;i<xs.length;i++){if(i<n-1){s+=xs[i];continue}if(i===n-1){s+=xs[i];e=s/n}else e=xs[i]*k+e*(1-k);out[i]=e}return out}

/** BTC's state on its closed 1H candle b: {side: 1 bounce | -1 drop | 0, swing (the extreme's price), swingAt (its open time)}. */
export function btcRegime(rows,b,P=BTC_FOLLOW_DEFAULTS,ema=null){
 if(b<P.lookback)return {side:0};
 let lo=Infinity,loI=-1,hi=-Infinity,hiI=-1;
 for(let i=b-P.lookback+1;i<=b;i++){if(rows[i][3]<lo){lo=rows[i][3];loI=i}if(rows[i][2]>hi){hi=rows[i][2];hiI=i}}
 const c=rows[b][4],e=ema?ema[b]:null;
 const up=b-loI<=P.swingWithin&&(c/lo-1)*100>=P.rallyPct&&(e===null||c>e);
 const dn=b-hiI<=P.swingWithin&&(1-c/hi)*100>=P.rallyPct&&(e===null||c<e);
 if(up&&(!dn||loI>hiI))return {side:1,swing:lo,swingAt:rows[loI][0]};
 if(dn)return {side:-1,swing:hi,swingAt:rows[hiI][0]};
 return {side:0};
}

/** The alt's pullback entry on its closed 1H candle j in a BTC regime: {side, stop, target, ref} or null. */
export function altPullback(rows,j,regime,P=BTC_FOLLOW_DEFAULTS){
 if(!regime?.side)return null;
 let k=j;while(k>0&&rows[k][0]>regime.swingAt-2*3600000)k--; // from two candles before BTC's swing
 const side=regime.side;
 // the alt's own swing (same side as BTC's) since then, and its move extreme after it
 let ext=side>0?Infinity:-Infinity,extI=-1;
 for(let i=k;i<=j;i++){const v=side>0?rows[i][3]:rows[i][2];if(side>0?v<ext:v>ext){ext=v;extI=i}}
 let top=side>0?-Infinity:Infinity,topI=-1;
 for(let i=extI+1;i<j;i++){const v=side>0?rows[i][2]:rows[i][3];if(side>0?v>top:v<top){top=v;topI=i}}
 if(topI<0)return null;
 const move=Math.abs(top-ext),c=rows[j][4],o=rows[j][1];
 if(move/ext*100<P.followShare*P.rallyPct)return null;
 const back=side>0?(top-c)/move:(c-top)/move;
 if(back<P.depth||back>1-P.keep)return null;
 if(side>0?c<=o:c>=o)return null; // the candle turned back the move's way
 let pb=side>0?Infinity:-Infinity;for(let i=topI+1;i<=j;i++){const v=side>0?rows[i][3]:rows[i][2];if(side>0?v<pb:v>pb)pb=v}
 let stop=side>0?pb*(1-0.001):pb*(1+0.001);
 const dist=Math.abs(c-stop)/c*100;
 if(dist>P.maxStopPct)return null;
 if(dist<P.minStopPct)stop=side>0?c*(1-P.minStopPct/100):c*(1+P.minStopPct/100);
 const target=P.exit==='r2'?c+side*2*Math.abs(c-stop):top;
 if(side>0?target<=c:target>=c)return null;
 return {side,stop,target,ref:c,btcSwing:regime.swing,btcSwingAt:regime.swingAt};
}

/** Pearson correlation of 1H log returns, alt vs BTC, over the n candles up to each alt candle (BTC aligned by open time). */
export function rollingCorr(altRows,btcRows,n){
 const bi=new Map(btcRows.map((r,i)=>[r[0],i])),out=new Array(altRows.length).fill(null),xs=[],ys=[];
 let sx=0,sy=0,sxx=0,syy=0,sxy=0;
 for(let j=1;j<altRows.length;j++){
  const b=bi.get(altRows[j][0]),bp=bi.get(altRows[j-1][0]);
  if(b===undefined||bp===undefined||b!==bp+1){continue}
  const x=Math.log(altRows[j][4]/altRows[j-1][4]),y=Math.log(btcRows[b][4]/btcRows[bp][4]);
  xs.push(x);ys.push(y);sx+=x;sy+=y;sxx+=x*x;syy+=y*y;sxy+=x*y;
  if(xs.length>n){const a=xs.shift(),c=ys.shift();sx-=a;sy-=c;sxx-=a*a;syy-=c*c;sxy-=a*c}
  if(xs.length===n){const cov=sxy-sx*sy/n,vx=sxx-sx*sx/n,vy=syy-sy*sy/n;out[j]=vx>0&&vy>0?cov/Math.sqrt(vx*vy):null}
 }
 return out;
}

/** The decide() of research/majors_strategies runStrategy for one alt: decisions on the alt's 1H candles, BTC read by open time.
 * One trade per BTC swing per alt. */
export function makeFollowDecide(altRows,btcRows,params={}){
 const P={...BTC_FOLLOW_DEFAULTS,...params};
 const bi=new Map(btcRows.map((r,i)=>[r[0],i])),ema=emaSeries(btcRows.map(r=>r[4]),P.emaLen),corr=rollingCorr(altRows,btcRows,P.corrBars);
 const used=new Set(),inv=new Map();
 return (j,pos)=>{
  const b=bi.get(altRows[j][0]);
  if(pos){
   const x=inv.get(pos.entryIdx);
   if(b!==undefined&&x){const c=btcRows[b][4];if(pos.side>0?c<x.btcSwing:c>x.btcSwing)return {side:0}}
   if(j-pos.entryIdx>=P.maxBars)return {side:0};
   return {side:pos.side};
  }
  if(b===undefined||corr[j]===null||corr[j]<P.minCorr)return {side:0};
  const reg=btcRegime(btcRows,b,P,ema);if(!reg.side)return {side:0};
  const key=`${reg.side}|${reg.swingAt}`;if(used.has(key))return {side:0};
  const s=altPullback(altRows,j,reg,P);if(!s)return {side:0};
  used.add(key);inv.set(j+1,s);inv.set(j,s);
  return {side:s.side,stop:s.stop,target:s.target,tag:{corr:+corr[j].toFixed(2),btcSwing:s.btcSwing}};
 };
}
