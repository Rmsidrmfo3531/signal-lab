// node check.mjs DIR: makes December's figures, standing and scores with gate_rank.mjs from the candles, flows and funding that n2m.py wrote, hour by hour as a server would, and holds them against the study's.
import fs from 'node:fs';
import {FLOW_COLUMNS,FLOW_FIGURES,PRICE_FIGURES,flowFigures,priceFigures,rankBtc,rankCoin,rankModel,rankPush,rankScores,rankStanding,rankTurnover} from './gate_rank.mjs';
const D=process.argv[2],M=JSON.parse(fs.readFileSync(D+'/meta.json','utf8')),raw=(f,T)=>{const b=fs.readFileSync(D+'/'+f);return new T(b.buffer.slice(b.byteOffset,b.byteOffset+b.length))},TOP=M.top,FC=FLOW_COLUMNS.length;
const same=(a,b,t)=>{if(a.join()!==b.join())throw Error(t+' differ')};same([...M.names],[...PRICE_FIGURES],'price figures');same([...M.names2],[...FLOW_FIGURES],'flow figures');
const X=raw('X.f32',Float32Array),X2=raw('X2.f32',Float32Array),Q=raw('Q.u8',Uint8Array),Q2=raw('Q2.u8',Uint8Array),J=raw('J.i16',Int16Array),P={check:raw('p_check.f32',Float32Array),'4h':raw('p_4h.f32',Float32Array)},N1=PRICE_FIGURES.length,N2=FLOW_FIGURES.length;
const models=Object.fromEntries([['check','gate_rank_check'],['4h','gate_rank_4h']].map(([k,f])=>[k,rankModel(JSON.parse(fs.readFileSync(`${D}/${f}.json`,'utf8')))]));
const coins=M.coins.map(c=>{const t=raw(c.i+'.t',Int32Array),x=raw(c.i+'.x',Float32Array),from=Math.max(M.from_,c.h0);return {...c,t,x,at:0,flow:c.b?raw(c.i+'.b',Float32Array):null,funding:c.f.reduce((m,[h,r])=>m.set(h,(m.get(h)??0)+r),new Map()),coin:rankCoin({from:c.h0,open:c.open,first:from,top:c.top??null,means:c.means??null,last:c.last??null})}}),by=new Map(coins.map(c=>[c.i,c])),btc=coins.find(c=>c.g==='BTC_USDT');
const upTo=(c,hour)=>{while(c.coin.first+c.coin.count<Math.min(hour,c.h1)){const h=c.coin.first+c.coin.count,bars=new Array(12).fill(null);while(c.at<c.t.length&&c.t[c.at]<(h+1)*12){const i=c.t[c.at]-h*12;if(i>=0)bars[i]=[c.x[c.at*5],c.x[c.at*5+1],c.x[c.at*5+2],c.x[c.at*5+3],c.x[c.at*5+4]];c.at++}rankPush(c.coin,bars)}};
const worst=n=>Array.from({length:n},()=>({n:0,diff:0,rel:0,nan:0})),w1=worst(N1),w2=worst(N2);let seatsSame=0,seatsOff=0,seatN=0,qn=0,qoff=0,qmax=0,q2off=0,q2n=0,ms=0;const pq={check:[],'4h':[]},pick={rounds:0,same:0,swap:0,hold:0},off={check:0,'4h':0};
const cmp=(w,a,b)=>{const na=a!==a,nb=b!==b;w.n++;if(na||nb){if(na!==nb)w.nan++;return}const d=Math.abs(a-b);if(d>w.diff){w.diff=d}const r=d/Math.max(Math.abs(b),1e-3);if(r>w.rel)w.rel=r};
M.rounds.forEach((hour,r)=>{
 for(const c of coins)upTo(c,hour);
 const t0=performance.now(),list=[];for(const c of coins){if(c.h1<hour)continue;const v=rankTurnover(c.coin,hour);if(v!==null)list.push([v,c.i])}
 list.sort((a,b)=>b[0]-a[0]||a[1]-b[1]);const mine=list.slice(0,TOP).map(x=>x[1]),theirs=[...J.subarray(r*TOP,(r+1)*TOP)].filter(i=>i>=0);seatN+=theirs.length;if(mine.join()===theirs.join())seatsSame++;else seatsOff+=theirs.filter((x,i)=>x!==mine[i]).length;
 const bl=rankBtc(btc.coin,hour),seats=theirs.map(i=>{const c=by.get(i),price=priceFigures(c.coin,hour,bl,c.funding);let flow=null;if(c.flow){const e=hour-M.flowFrom,a=Math.max(0,e-726);flow=flowFigures(c.flow.subarray(a*FC,e*FC),price[PRICE_FIGURES.indexOf('lvol')])}return {symbol:c.g,price,flow,none:i===0}});
 const pr=rankStanding(seats.map(s=>s.price),N1),fr=rankStanding(seats.map(s=>s.flow),N2);
 seats.forEach((s,k)=>{const a=(r*TOP+k)*N1,b=(r*TOP+k)*N2;for(let f=0;f<N1;f++){cmp(w1[f],s.price[f],X[a+f]);const u=Q[a+f],v=pr[k][f];qn++;const d=v!==v||u===255?(v!==v&&u===255?0:255):Math.abs(v-u);if(d){qoff++;qmax=Math.max(qmax,d)}}
  for(let f=0;f<N2;f++){cmp(w2[f],s.flow?s.flow[f]:NaN,X2[b+f]);const u=Q2[b+f],v=fr[k][f];q2n++;const d=v!==v||u===255?(v!==v&&u===255?0:255):Math.abs(v-u);if(d)q2off++}});
 const out={};for(const [k,m] of Object.entries(models)){const o=rankScores(m,seats);out[k]=o;o.parts.forEach((p,h)=>p.forEach((v,s)=>{const u=P[k][(r*TOP+s)*3+h];if((v!==v)!==(u!==u)){off[k]++;return}if(v===v)pq[k].push([v,u,h])}))}
 ms+=performance.now()-t0;
 // who would be held: the first 100 seats by score, theirs from their own numbers put together the same way
 const z=(a)=>{const l=a.filter(Number.isFinite),m=l.reduce((x,y)=>x+y,0)/l.length,sd=Math.sqrt(l.reduce((x,y)=>x+(y-m)**2,0)/l.length);return a.map(v=>(v-m)/(sd+1e-9))},tz=[0,1,2].map(h=>z(theirs.map((_,s)=>P['4h'][(r*TOP+s)*3+h]))),ts=theirs.map((_,s)=>tz[0][s]+tz[1][s]+tz[2][s]),order=a=>a.slice(0,100).map((v,s)=>[v,s]).filter(x=>Number.isFinite(x[0])).sort((a,b)=>b[0]-a[0]).map(x=>x[1]),A=order(out['4h'].score),B=order(ts);
 pick.rounds++;const ends=l=>new Set([...l.slice(0,12).map(x=>'L'+x),...l.slice(-12).map(x=>'S'+x)]),ea=ends(A),eb=ends(B);let miss=0;for(const x of eb)if(!ea.has(x))miss++;if(!miss)pick.same++;pick.swap+=miss;if(A.join()===B.join())pick.hold++;
});
const show=(names,w)=>names.map((n,i)=>[n,w[i]]).sort((a,b)=>b[1].rel-a[1].rel).slice(0,12).map(([n,v])=>`${n} ${v.diff.toExponential(1)} (${v.rel.toExponential(1)}${v.nan?', 빈칸 다름 '+v.nan:''})`).join(' · ');
console.log(`회차 ${M.rounds.length}, 자리 ${seatN} | 자리(거래대금 순위)가 모두 같은 회차 ${seatsSame}, 다른 자리 ${seatsOff}`);
console.log('Gate 값: 가장 큰 차이 (상대 차이)',show(PRICE_FIGURES,w1));console.log('바이낸스 값:',show(FLOW_FIGURES,w2));console.log('빈칸이 다른 값',[...w1,...w2].reduce((a,x)=>a+x.nan,0));
console.log(`순위 칸 Gate ${qn} 가운데 다른 것 ${qoff} (가장 큰 차이 ${qmax}), 바이낸스 ${q2n} 가운데 ${q2off}`);
for(const [k,l] of Object.entries(pq)){const n=l.length,mx=Math.max(...[0,1,2].map(h=>l.filter(x=>x[2]===h).reduce((a,[v,u])=>Math.max(a,Math.abs(v-u)),0))),sd=Math.sqrt(l.reduce((a,[,u])=>a+u*u,0)/n),ma=l.reduce((a,x)=>a+x[0],0)/n,mb=l.reduce((a,x)=>a+x[1],0)/n;let sab=0,saa=0,sbb=0,ex=0;for(const [v,u] of l){sab+=(v-ma)*(u-mb);saa+=(v-ma)**2;sbb+=(u-mb)**2;if(Math.abs(v-u)<1e-7)ex++}console.log(`점수(${k==='check'?'4분기 모형':'새 모형'}) ${n}칸: 상관 ${(sab/Math.sqrt(saa*sbb)).toFixed(9)}, 가장 큰 차이 ${mx.toExponential(2)} (점수의 표준편차 ${sd.toExponential(2)}), 차이 0.0000001 안 ${(100*ex/n).toFixed(3)}%, 빈칸 다름 ${off[k]}`)}
console.log(`고르는 코인: ${pick.rounds}회 가운데 위아래 12개가 모두 같은 것 ${pick.same}회, 바뀐 자리 ${pick.swap}개 / ${pick.rounds*24}, 100개 순서까지 같은 것 ${pick.hold}회 | 한 회 계산 ${(ms/M.rounds.length).toFixed(0)}ms`);
