// 점수 롱·숏 (research/scalp27, scalp27b): the pure part. At every fourth hour the 150 most traded coins of Gate.io are held against each other: 145 figures of
// price, turnover, funding and Binance's order flow, and where each coin stands in them among the others, go into three sets of trees (4, 12 and 24 hours ahead).
// Of the 100 most traded the twelve best are held long and the twelve worst short.
//
// Every figure is worked out here exactly as in the study (hour.py, feat.py and feat2.py), from candles that had closed by then. A figure that cannot be had is
// NaN, which the trees know how to read. No network, no order, no file in this module.
export const RANK_BAR=300_000,RANK_HOUR=3_600_000,RANK_EPOCH=Date.UTC(2021,0,1);
/** Hours are counted from 2021-01-01 00:00 UTC, as in the study. */
export const rankHour=ms=>Math.floor((ms-RANK_EPOCH)/RANK_HOUR),rankTime=hour=>RANK_EPOCH+hour*RANK_HOUR;
/** seats: coins that are compared. trade: of these the most traded may be held. minTurnover: USD a day over seven days. minHours: younger coins are left out. */
export const RANK_UNIVERSE=Object.freeze({seats:150,trade:100,minTurnover:1e6,minHours:72});
/** Hours of a coin that are kept: the longest look back is 720 and one before it. */
export const RANK_KEEP=744;

const NAN=Number.NaN,fin=Number.isFinite,{log,sqrt,min,max,abs,exp}=Math,f32=Math.fround;

// ---- Hours -------------------------------------------------------------------------------------------------------------
/** What is kept of an hour. The first 19 are sums of its twelve 5m candles, the rest is carried on from the first hour of the coin: the highest price and four slow means. */
export const HOUR_COLUMNS=Object.freeze(['O','H','L','C','V','RV','UP','SV','MX','MN','AB','CV','VW','R15','R30','R5','V15','NT','RL','TOP','E12','E48','E200','E800']);
const NC=HOUR_COLUMNS.length,I=Object.freeze(Object.fromEntries(HOUR_COLUMNS.map((k,i)=>[k,i]))),SPANS=[12,48,200,800];
/**
 * A coin's hours. from: the hour its trading began; open: its first price. rows: RANK_KEEP hours at most, the oldest first; first: the hour of the oldest;
 * count: how many. last: close and return of the newest 5m candle.
 */
export function rankCoin({from,open,first=from,top=null,means=null,last=null}){
 return {from,open:f32(open),first,count:0,rows:new Float64Array(NC*RANK_KEEP),last:last??{c:f32(open),r:0},carry:top===null?null:{top,means:[...means]}};
}
/** The hour after the newest one that is kept. */
export const rankNext=coin=>coin.first+coin.count;
/** Adds the next hour. bars: twelve of [open, high, low, close, money], null where nothing was traded. */
export function rankPush(coin,bars){
 if(coin.count===RANK_KEEP){coin.rows.copyWithin(0,NC);coin.count--;coin.first++}
 const at=coin.count*NC,R=coin.rows,last=coin.last,r=new Float64Array(12);let c0=last.c,prev=last.r,O=0,H=-Infinity,L=Infinity,V=0,RV=0,UP=0,SV=0,MX=-Infinity,MN=Infinity,AB=0,CV=0,VW=0,V15=0,NT=0,RL=0;
 for(let i=0;i<12;i++){
  // The study kept its candles as 32-bit numbers.
  const b=bars[i],has=Boolean(b),c=has?f32(b[3]):c0,o=has?f32(b[0]):c,h=max(has?f32(b[1]):c,o,c),l=min(has?f32(b[2]):c,o,c),v=has?f32(b[4]):0,x=log(c)-log(c0),g=h-l;
  if(!i)O=o;H=max(H,h);L=min(L,l);V+=v;RV+=x*x;if(x>0)UP+=x*x;SV+=v*Math.sign(x);MX=max(MX,x);MN=min(MN,x);AB+=abs(x);if(g>0)CV+=v*(((c-l)-(h-c))/g);VW+=v*(h+l+c)/3;if(i>8)V15+=v;if(v>0)NT++;RL+=x*prev;r[i]=x;prev=x;c0=c;
 }
 const before=coin.count?at-NC:-1,carry=coin.carry,lc=log(c0);coin.carry=null;last.c=c0;last.r=prev;
 R.set([O,H,L,c0,V,RV,UP,SV,MX,MN,AB,CV,VW,r[9]+r[10]+r[11],r[6]+r[7]+r[8]+r[9]+r[10]+r[11],r[11],V15,NT,RL],at);
 // What was carried in from outside goes before what the kept hours say.
 R[at+I.TOP]=max(H,carry?carry.top:before>=0?R[before+I.TOP]:-Infinity);
 for(let k=0;k<4;k++){const was=carry?carry.means[k]:before>=0?R[before+I.E12+k]:null,a=2/(SPANS[k]+1);R[at+I.E12+k]=was===null?lc:(1-a)*was+a*lc}
 coin.count++;
}
/** The close of an hour that is kept, else NaN. */
const closeOf=(coin,hour)=>{const i=hour-coin.first;return i>=0&&i<coin.count?coin.rows[i*NC+I.C]:NAN};
/** BTC's return of every hour up to `hour` (not included), the newest last, 0 where there is none. */
export function rankBtc(coin,hour,n=721){
 const o=new Float64Array(n);for(let i=0;i<n;i++){const h=hour-n+i,a=closeOf(coin,h),b=h===coin.from?coin.open:closeOf(coin,h-1),x=log(a)-log(b);o[i]=fin(x)?x:0}
 return o;
}
/** Money a day over the last seven days at `hour`, null when the coin is too young, was not traded for a day or is too small. */
export function rankTurnover(coin,hour,rules=RANK_UNIVERSE){
 const e=hour-coin.from,w=min(e,168),j=hour-1-coin.first;if(e<rules.minHours||j<w-1||j>=coin.count)return null;
 let s=0,day=0;for(let i=0;i<w;i++){const v=coin.rows[(j-i)*NC+I.V];s+=v;if(i<24)day+=v}
 const x=s/w*24;return x>=rules.minTurnover&&day>0?f32(x):null;
}

// ---- Figures of a coin on Gate.io --------------------------------------------------------------------------------------
export const PRICE_FIGURES=Object.freeze('atr r1 r2 r4 r8 r12 r24 r48 r72 r168 r336 r720 r5m r15m r30m beta corr ivol res1 res4 res24 res72 res168 v7 z1 z4 z24 z168 vv1 vv24 vv168 usd24 usd168 usd720 max24 min24 max168 min168 hmax168 hmin168 skew ac1h ac5m vr4 vr5m dhi24 dlo24 dhi72 dlo72 dhi168 dlo168 dhi720 dlo720 ath age sfirst tshi tslo ema12 ema48 ema200 ema800 rsi14 rsi56 bb20 bb80 vs15 vs1 vs4 vs24 vs168 lvol obv1 clv1 obv4 obv24 obv72 obv168 obv720 cmf24 ill24 cmf168 ill168 vwap24 vwap72 vwap168 vwap720 upw4 low4 nt flast f24 f72 f168 f720 same4'.split(' '));
const lastSum=(a,k)=>{let s=0;for(let i=max(0,a.length-k);i<a.length;i++)s+=a[i];return s};
const lastMax=(a,k)=>{let s=-Infinity;for(let i=max(0,a.length-k);i<a.length;i++)if(a[i]>s)s=a[i];return s},lastMin=(a,k)=>{let s=Infinity;for(let i=max(0,a.length-k);i<a.length;i++)if(a[i]<s)s=a[i];return s};
/**
 * The 96 figures of a coin at the full hour `hour`, from its hours before it: a Float32Array in the order of PRICE_FIGURES, or null when hours are missing.
 * btc: rankBtc(…) of the same hour. funding: Map hour -> rate that was settled at that hour, as far back as 720 hours.
 */
export function priceFigures(coin,hour,btc,funding){
 const n=hour-coin.from,j=hour-1-coin.first,m=min(n,721);if(n<1||j>=coin.count||j<m-1)return null;
 // The newest m hours, oldest first. ix: how many hours the coin has, at most k.
 const R=coin.rows,base=(j-m+1)*NC,col=k=>{const o=new Float64Array(m);for(let i=0;i<m;i++)o[i]=R[base+i*NC+I[k]];return o},ct=k=>min(n,k),J=m-1;
 const O=col('O'),H=col('H'),L=col('L'),C=col('C'),V=col('V'),RV=col('RV'),UP=col('UP'),SV=col('SV'),MX=col('MX'),MN=col('MN'),AB=col('AB'),CV=col('CV'),VW=col('VW'),NT=col('NT'),RL=col('RL'),lc=C.map(log),lr=new Float64Array(m),tr=new Float64Array(m),born=j-m+1+coin.first===coin.from;
 // The oldest of them has nothing before it, unless the coin began there. No window but the return of 720 hours reaches it when there are 721.
 for(let i=0;i<m;i++){const pc=i?C[i-1]:born?O[0]:closeOf(coin,coin.first+j-m);lr[i]=lc[i]-(i?lc[i-1]:log(pc));tr[i]=(max(H[i],pc)-min(L[i],pc))/C[i]}
 const at=(k)=>R[base+J*NC+I[k]],F={},w=ct(720),lag=(k)=>n>k?lc[J]-lc[J-k]:NAN,p=lc[J];
 const atr=lastSum(tr,168)/ct(168);F.atr=atr;
 for(const k of [1,2,4,8,12,24,48,72,168,336,720])F['r'+k]=k>1?lag(k):lr[J];
 F.r5m=at('R5');F.r15m=at('R15');F.r30m=at('R30');
 const bl=btc.subarray(btc.length-m),mul=(a,b)=>{const o=new Float64Array(m);for(let i=0;i<m;i++)o[i]=a[i]*b[i];return o},lr2=mul(lr,lr),sr=lastSum(lr,720),sb=lastSum(bl,720);
 const cov=lastSum(mul(lr,bl),720)/w-sr/w*sb/w,vb=lastSum(mul(bl,bl),720)/w-(sb/w)**2,vx=lastSum(lr2,720)/w-(sr/w)**2,beta=min(4,max(-1,cov/max(vb,1e-12)));
 F.beta=beta;F.corr=cov/sqrt(max(vx*vb,1e-16));F.ivol=sqrt(max(vx-cov**2/max(vb,1e-12),0));
 for(const k of [1,4,24,72,168])F['res'+k]=k>1?(n>k?F['r'+k]-beta*lastSum(bl,k):NAN):lr[J]-beta*bl[J];
 const v7=sqrt(lastSum(RV,168)/ct(168));F.v7=v7;for(const k of [1,4,24,168])F['z'+k]=F['r'+k]/(v7*sqrt(k)+1e-6);
 const rv24=lastSum(RV,24)/ct(24),rv168=lastSum(RV,168)/ct(168);
 F.vv1=log((RV[J]+1e-9)/(rv24+1e-9));F.vv24=log((rv24+1e-9)/(rv168+1e-9));F.vv168=log((rv168+1e-9)/(lastSum(RV,720)/ct(720)+1e-9));
 for(const k of [24,168,720]){const u=lastSum(UP,k);F['usd'+k]=log((u+1e-7)/(lastSum(RV,k)-u+1e-7))}
 for(const k of [24,168]){F['max'+k]=lastMax(MX,k);F['min'+k]=lastMin(MN,k)}
 F.hmax168=lastMax(lr,168);F.hmin168=lastMin(lr,168);
 let s3=0,s2=0,s11=0;for(let i=max(0,m-168);i<m;i++){s3+=lr[i]**3;s2+=lr2[i];if(i>0)s11+=lr[i]*lr[i-1]}
 F.skew=min(8,max(-8,s3/(s2**1.5+1e-12)*sqrt(ct(168))));F.ac1h=s11/(s2+1e-9);F.ac5m=lastSum(RL,24)/(lastSum(RV,24)+1e-9);
 let s4=0;for(let i=max(4,m-168);i<m;i++){const x=lc[i]-lc[i-4];s4+=x*x}
 F.vr4=log((s4/4+1e-9)/(s2+1e-9));F.vr5m=log((s2+1e-9)/(lastSum(RV,168)+1e-9));
 for(const k of [24,72,168,720]){F['dhi'+k]=p-log(lastMax(H,k));F['dlo'+k]=p-log(lastMin(L,k))}
 F.ath=p-log(at('TOP'));F.age=log(n);F.sfirst=p-log(coin.open);
 // How long ago the week's highest and lowest price were; of two alike the newer one.
 let hi=J,lo=J;for(let i=J-1;i>=max(0,m-168);i--){if(H[i]>H[hi])hi=i;if(L[i]<L[lo])lo=i}F.tshi=(J-hi)/168;F.tslo=(J-lo)/168;
 for(const k of SPANS)F['ema'+k]=(p-at('E'+k))/atr;
 for(const k of [14,56]){let a=0,b=0;for(let i=max(0,m-k);i<m;i++)if(lr[i]>0)a+=lr[i];else b-=lr[i];F['rsi'+k]=a/(a+b+1e-9)}
 for(const k of [20,80]){const c=ct(k);let a=0,b=0;for(let i=max(0,m-k);i<m;i++){const x=lc[i]-p;a+=x;b+=x*x}F['bb'+k]=-(a/c)/sqrt(max(b/c-(a/c)**2,1e-10))}
 const vm=lastSum(V,168)/ct(168)+1,v24=lastSum(V,24);F.vs15=log((at('V15')*4+1)/vm);F.vs1=log((V[J]+1)/vm);F.vs4=log((lastSum(V,4)/ct(4)+1)/vm);F.vs24=log((v24/ct(24)+1)/vm);F.vs168=log(vm/(lastSum(V,720)/ct(720)+1));F.lvol=log(v24+1);
 F.obv1=SV[J]/(V[J]+1);F.clv1=CV[J]/(V[J]+1);for(const k of [4,24,72,168,720])F['obv'+k]=lastSum(SV,k)/(lastSum(V,k)+1);
 for(const k of [24,168]){F['cmf'+k]=lastSum(CV,k)/(lastSum(V,k)+1);F['ill'+k]=log(lastSum(AB,k)/(lastSum(V,k)/1e6+1e-3)+1e-9)}
 for(const k of [24,72,168,720]){const z=lastSum(V,k);F['vwap'+k]=z>0?p-log(max(lastSum(VW,k),1e-12)/max(z,1e-12)):NAN}
 const c=C[J],h4=lastMax(H,4),l4=lastMin(L,4),o4=n>3?O[J-3]:coin.open;F.upw4=(h4-max(o4,c))/c/atr;F.low4=(min(o4,c)-l4)/c/atr;F.nt=lastSum(NT,24)/ct(24)/12;
 // Funding that was known at the hour: settled at it or before.
 F.flast=0;for(let h=hour;h>coin.from&&h>hour-721;h--){const x=funding.get(h);if(x){F.flast=x;break}}
 for(const k of [24,72,168,720]){let s=0;for(let h=max(hour-k+1,coin.from+1);h<=hour;h++)s+=funding.get(h)??0;F['f'+k]=s}
 // The same four hours of the day on the ten days before.
 let z=0,q=0;for(let d=1;d<=10;d++){const a=J-24*d;if(n-24*d>0&&a>=0){z+=lc[a+4]-lc[a];q++}}F.same4=q?z/q:NAN;
 return Float32Array.from(PRICE_FIGURES,k=>F[k]);
}

// ---- Figures of Binance ------------------------------------------------------------------------------------------------
/** What is kept of an hour of the same coin on Binance: close, traded money, trades, takers' bought money, premium at the close, open interest in coins and in USD, the
 * three long/short ratios and the mean logarithm of the takers' ratio. NaN where there is nothing. The positions are those out five minutes before the hour ended. */
export const FLOW_COLUMNS=Object.freeze(['c','qv','n','tb','pc','oi','oiv','tta','ttp','gla','tkr']);
const FC=FLOW_COLUMNS.length,K=Object.freeze(Object.fromEntries(FLOW_COLUMNS.map((k,i)=>[k,i])));
export const FLOW_FIGURES=Object.freeze('tb1 tb4 tb24 tb72 tb168 ats24 atsd atsd4 bvol pr pr4 pr24 pr72 pr168 prd4 prd24 oi1 oi4 oi24 oi72 oi168 oivol oimean ta ta4 ta24 ta72 ta168 tam tp tp4 tp24 tp72 tp168 tpm gl gl4 gl24 gl72 gl168 glm tpgl tk4 tk24 tk72 gb'.split(' '));
/**
 * The figures of Binance at `hour`: a Float32Array in the order of FLOW_FIGURES, or null when the coin had no price there in the hour before. rows: hours of FLOW_COLUMNS,
 * oldest first, the last one is hour-1 and there may be up to 720 + 6 of them. gateVolume: PRICE_FIGURES' lvol of the coin.
 */
export function flowFigures(rows,gateVolume){
 const n=rows.length/FC,J=n-1;if(!(n>=1)||!fin(rows[J*FC]))return null;
 const get=(k,i)=>i>=0?rows[i*FC+K[k]]:NAN,sum=(k,w)=>{let s=0;for(let i=max(0,n-w);i<n;i++){const v=rows[i*FC+K[k]];if(v===v)s+=v}return s};
 const mean=(f,w)=>{let s=0,q=0;for(let i=n-w;i<n;i++){const v=f(i);if(fin(v)){s+=v;q++}}return q>=max(1,w*.3)?s/max(q,1):NAN};
 // The newest value of the last six hours.
 const last=f=>i=>{for(let a=0;a<6;a++){const v=f(i-a);if(fin(v))return v}return NAN},ln=k=>i=>{const v=get(k,i);return v>0?log(v):NAN},F={},Q={};
 for(const k of [1,4,24,72,168]){const q=Q[k]=sum('qv',k);F['tb'+k]=q>0?2*sum('tb',k)/max(q,1e-9)-1:NAN}
 const a=log(Q[24]+1)-log(sum('n',24)+1),b=log(Q[168]+1)-log(sum('n',168)+1);F.ats24=a;F.atsd=a-b;F.atsd4=log(Q[4]+1)-log(sum('n',4)+1)-b;F.bvol=log(Q[24]+1);
 const pc=i=>get('pc',i),pr=last(pc)(J);F.pr=pr;for(const k of [4,24,72,168])F['pr'+k]=mean(pc,k);F.prd4=pr-F.pr24;F.prd24=F.pr24-F.pr168;
 const ol=last(ln('oi')),worth=ln('oiv'),ov=last(worth)(J);for(const k of [1,4,24,72,168])F['oi'+k]=ol(J)-ol(J-k);F.oivol=ov-log(Q[24]+1);F.oimean=ov-mean(worth,720);
 for(const [k,c] of [['ta','tta'],['tp','ttp'],['gl','gla']]){const z=last(ln(c)),v=z(J);F[k]=v;for(const x of [4,24,72,168])F[k+x]=v-z(J-x);F[k+'m']=v-mean(z,720)}
 F.tpgl=F.tp-F.gl;const tk=i=>get('tkr',i);for(const k of [4,24,72])F['tk'+k]=mean(tk,k);
 F.gb=f32(gateVolume)-f32(F.bvol);return Float32Array.from(FLOW_FIGURES,k=>F[k]);
}

// ---- The standing among the others, and the trees ----------------------------------------------------------------------
/** Halves go to the even number, as in numpy. */
const even=x=>{const f=Math.floor(x),d=x-f;return d>.5?f+1:d<.5?f:f%2?f+1:f};
/** rows: one Float32Array of figures a seat, null for a seat without. -> as many Float32Arrays: the standing of each figure among the seats, 0 to 250, NaN where there is none. */
export function rankStanding(rows,width){
 const out=rows.map(()=>new Float32Array(width).fill(NAN));
 for(let f=0;f<width;f++){
  const l=[];for(let s=0;s<rows.length;s++){const v=rows[s]?.[f];if(fin(v))l.push([v,s])}
  l.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);l.forEach(([,s],r)=>{out[s][f]=even((r+.5)/l.length*250)});
 }
 return out;
}
const bytes=(s,T)=>{const b=Buffer.from(String(s??''),'base64'),a=new ArrayBuffer(b.length);if(b.length%T.BYTES_PER_ELEMENT)throw Error('RANK_MODEL_INVALID');new Uint8Array(a).set(b);return new T(a)};
/**
 * The trees of models/gate_rank_4h.json. features: 'c_atr' the figure atr itself, 'r_atr' its standing, 'C_tb1' and 'R_tb1' the same of Binance's, 'k' the seat by turnover, from 0.
 * sets: [{hours, trees: [from, to), bags}]. Throws on a damaged file.
 */
export function rankModel(raw){
 const bad=()=>{throw Error('RANK_MODEL_INVALID')};if(raw?.v!==1||!Array.isArray(raw.features)||!Array.isArray(raw.sets)||!raw.sets.length)bad();
 const root=bytes(raw.root,Int32Array),feature=bytes(raw.feature,Uint16Array),flags=bytes(raw.flags,Uint8Array),threshold=bytes(raw.threshold,Float64Array),left=bytes(raw.left,Int32Array),right=bytes(raw.right,Int32Array),leaf=bytes(raw.leaf,Float64Array),n=feature.length,ok=c=>c>=0?c<n:-c-1<leaf.length;
 if(!n||[flags,threshold,left,right].some(a=>a.length!==n)||!root.every(ok)||!left.every(ok)||!right.every(ok)||!feature.every(f=>f<raw.features.length)||!leaf.every(fin))bad();
 if(raw.sets.some((s,i)=>!(s.hours>0)||!(s.bags>0)||s.trees?.[0]!==(i?raw.sets[i-1].trees[1]:0)||!(s.trees[1]>s.trees[0]))||raw.sets.at(-1).trees[1]!==root.length)bad();
 const where=raw.features.map(f=>{if(f==='k')return [4,0];const t={c:0,r:1,C:2,R:3}[f[0]],i=(t<2?PRICE_FIGURES:FLOW_FIGURES).indexOf(f.slice(2));if(t===undefined||f[1]!=='_'||i<0)bad();return [t,i]});
 const values=(price,pr,flow,fr,seat)=>{const t=[price,pr,flow,fr];return Float32Array.from(where,([a,i])=>a===4?seat:t[a]?.[i]??NAN)};
 const predict=(x,s)=>{
  let sum=0;
  for(let t=s.trees[0];t<s.trees[1];t++){
   let i=root[t];
   while(i>=0){
    let v=x[feature[i]];const f=flags[i];
    // LightGBM: flags = 2 x missing type (2: NaN) + default left. A NaN where the learning had none is read as 0.
    if(v!==v){if(f>>1===2){i=f&1?left[i]:right[i];continue}v=0}
    i=v<=threshold[i]?left[i]:right[i];
   }
   sum+=leaf[-i-1];
  }
  return sum/s.bags;
 };
 return {name:raw.name,trainedTo:raw.trainedTo,features:raw.features,sets:raw.sets.map(s=>({...s})),values,predict};
}
/**
 * The score of every seat: for 4, 12 and 24 hours ahead how much better than the others it should do, each put on the same scale over the seats and added up.
 * seats: [{symbol, price: priceFigures, flow: flowFigures or null}] in the order of turnover; a seat with `none` (BTC) is compared but gets no score.
 */
export function rankScores(model,seats,width=RANK_UNIVERSE.seats){
 const price=seats.map(s=>s.price),flow=seats.map(s=>s.flow??null),pr=rankStanding(price,PRICE_FIGURES.length),fr=rankStanding(flow,FLOW_FIGURES.length),total=new Array(seats.length).fill(0),parts=[];
 if(seats.length>width)throw Error('RANK_SEATS');
 const x=seats.map((s,i)=>s.none||!s.price?null:model.values(price[i],pr[i],flow[i],fr[i],i));
 for(const set of model.sets){
  const p=x.map((v,i)=>v?f32(model.predict(v,set)*f32(price[i][0]*sqrt(set.hours)+.004)):NAN),l=p.filter(fin),m=l.reduce((a,v)=>a+v,0)/l.length,sd=sqrt(l.reduce((a,v)=>a+(v-m)**2,0)/l.length);
  parts.push(p);p.forEach((v,i)=>{total[i]+=(v-m)/(sd+1e-9)});
 }
 return {score:total,parts};
}
