// 시장 전체 급락 때만 사는 단타: 다른 계산기로 다시 계산 (무작위 경로 없음, 봉 안에서는 불리한 쪽을 먼저 지난다고 봄)
// 사용: node crash_long.mjs <gate_4yr_top120_windows.json.gz> [동시 개수=20] [늦게 들어갈 봉 수=1] [추가 비용 bp=0]
import fs from 'node:fs';import zlib from 'node:zlib';
const [file,TH=20,LATE=1,XC=0]=process.argv.slice(2);const th=+TH,late=+LATE,xc=+XC/1e4;
const J=JSON.parse(zlib.gunzipSync(fs.readFileSync(file)));const W=Array.isArray(J)?J:J.windows;
const FEE=.00047,cE=14.5e-4+xc,cA=6e-4+xc,cR=12e-4+xc,cS=35e-4+xc,TK=.0006,RES=.0004,M5=300000,TP=3;
export function trade(w,st=[1,2,4,9],mode='bad'){
 const b=w.bars.slice(late),lev=w.lev,sp=Math.min(Math.max(3,(w.atr>0?w.atr:0)*1.1),.45*75/lev)/100,u=100/st.reduce((a,c)=>a+c,0);
 let px=b[0][1]*(1+cE),q=st[0]*u*lev/px,avg=px,last=px,la=b[0][0],m=1,cost=px*q*FEE;const at=b[0][0];
 const out=(e,why,t)=>({x:q*(e-avg)-cost-e*q*FEE,why,t,m});
 for(let j=0;j<b.length;j++){const [t,o,h,l,c]=b[j];
  if(t%28800000===0&&t>at)cost+=1e-4*q*o;
  const dead=Math.min(at+360*60000,m===st.length?la+180*60000:1/0);if(t>=dead)return out(o*(1-cR),'시간',t);
  let hi=o,lo=o,p=o;
  const tp=()=>avg*(1+TK+RES+TP/100)/(1-TK),fl=()=>avg*(1-(m===st.length?.60:.75)/lev),np=()=>m<st.length?last*(1-sp):0;
  const slow=p=>{const r=Math.max(hi,p)-Math.min(lo,p);return m+1>=3&&r/o*100>=.5&&(o-p)/r>.65};
  const add=(f0,tt)=>{const f=f0*(1+cA),a=st[m]*u*lev/f;avg=(avg*q+f*a)/(q+a);q+=a;last=f;la=tt;m++;cost+=f*a*FEE};
  if(o<=fl())return out(o*(1-cS),'손절',t);
  if(np()&&o<=np()&&!slow(o))add(o,t);
  const path=mode==='bad'||c>=o?[l,h,c]:[h,l,c];
  for(const y of path){
   if(y>=p){if(y>=tp())return out(tp(),'익절',t)}
   else for(;;){const f=fl(),n=np(),hf=y<=f,hn=n&&y<=n&&p>n;if(!hf&&!hn)break;
    if(hn&&(!hf||n>=Math.min(p,f))){if(slow(n)){if(hf)return out(Math.min(p,f)*(1-cS),'손절',t);break}add(n,t);p=n;continue}
    return out(Math.min(p,f)*(1-cS),'손절',t)}
   hi=Math.max(hi,y);lo=Math.min(lo,y);p=y;
   if(np()&&p<=np()&&p>fl()&&!slow(p))add(p,t)}
 }
 const z=b.at(-1);return out(z[4]*(1-cR),'끝',z[0]+M5)}
const long=W.filter(w=>w.direction==='LONG').sort((a,b)=>a.entryAt-b.entryAt),T=long.map(w=>w.entryAt);
let lo=0;if(long[0]?.same===undefined)long.forEach((w,i)=>{while(T[lo]<w.entryAt-15*60000)lo++;let hi=i;while(hi+1<T.length&&T[hi+1]===w.entryAt)hi++;w.same=hi-lo+1});
const C=long.filter(w=>w.same>=th&&w.bars.length>late+1);
for(const mode of ['bad','color']){
 const X=C.map(w=>trade(w,[1,2,4,9],mode)),av=X.reduce((a,x)=>a+x.x,0)/X.length;
 let open=[],P=0,pk=0,dd=0,n=0,win=0;const yr={},done=[];
 C.forEach((w,i)=>{const t=w.bars[late][0];open=open.filter(o=>o.t>t);if(open.length>=3||open.some(o=>o.s===w.symbol))return;open.push({t:X[i].t,s:w.symbol});done.push({t:X[i].t,x:9*.2*X[i].x,y:new Date(w.entryAt).getUTCFullYear()})});
 done.sort((a,b)=>a.t-b.t).forEach(d=>{P+=d.x;pk=Math.max(pk,P);dd=Math.max(dd,pk-P);n++;win+=d.x>0;yr[d.y]=(yr[d.y]||0)+d.x});
 console.log(mode==='bad'?'불리한 쪽 먼저':'봉 색깔 순서',`신호 ${C.length}개 건당 ${av.toFixed(2)}% 손절 ${X.filter(x=>x.why==='손절').length}건 | 900만 원·동시 3개·코인당 20%: ${n}건 ${P.toFixed(0)}만 원, 낙폭(정리 기준) ${dd.toFixed(0)}만 원, 승률 ${(100*win/n).toFixed(0)}%`,Object.fromEntries(Object.entries(yr).map(([k,v])=>[k,Math.round(v)])))}

if(process.env.OUT){const X=C.map(w=>trade(w,[1,2,4,9],'bad')),Y=C.map(w=>trade(w,[4,2,4,6],'bad'));fs.writeFileSync(process.env.OUT,JSON.stringify(C.map((w,i)=>[w.symbol,w.entryAt,w.same,X[i].x,X[i].why,X[i].t,X[i].m,Y[i].x])))}
