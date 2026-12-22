// 급락 그물 규칙(gate_net.mjs)을 연구 자료(signal-lab-reports scalp-gate/slow-study, 4시간봉)로 다시 계산해 연구 결과와 맞는지 봅니다.
// 실행: node --max-old-space-size=6000 research/gate_net_check.mjs <slow-study 폴더> [종목 수, 기본 40 = 연구 기준]
// 기준(2021-01~2026-11): BASE 4,212건 +60.57% / HARSH 3,536건 +40.09%
import fs from 'node:fs';import zlib from 'node:zlib';
import * as N from '../gate_net.mjs';
const dir=process.argv[2],topN=Number(process.argv[3])||N.NET_RULES.studyN;
const by=new Map();
for(const y of ['2021','2022','2023','2024','2025','2026_sealed']){
 const L=zlib.gunzipSync(fs.readFileSync(`${dir}/gate_4h_${y}.csv.gz`)).toString().split('\n');
 for(let i=1;i<L.length;i++){if(!L[i])continue;const f=L[i].split(',');let a=by.get(f[0]);if(!a)by.set(f[0],a=[]);
  a.push([+f[1],+f[2],+f[3],+f[4],+f[5],0,+f[1]+N.NET_BAR-1,f[6]===''?NaN:+f[6],+f[7]||0])}
}
for(const a of by.values())a.sort((x,y)=>x[0]-y[0]);
const lb=(a,t)=>{let l=0,h=a.length;while(l<h){const m=(l+h)>>1;if(a[m][0]<t)l=m+1;else h=m}return l};
const tot={BASE:{n:0,net:0,w:0},HARSH:{n:0,net:0,w:0}},yr={};
for(let y=2021;y<=2026;y++)for(let m=0;m<12;m++){
 const s=Date.UTC(y,m,1),e=Date.UTC(y,m+1,1);if(s>=Date.UTC(2026,11,1))continue;
 const ent=[];
 for(const [symbol,a] of by){const i=lb(a,s-125*N.DAY),j=lb(a,s);if(j<=i)continue;ent.push({symbol,value:N.netRankValue(a.slice(i,j),s)})}
 for(const {symbol} of N.netRank(ent,topN)){
  const a=by.get(symbol);
  for(let k=lb(a,s);k<a.length&&a[k][0]<e;k++){
   const t=a[k][0],win=a.slice(Math.max(0,lb(a,Math.min(s,t-50*N.NET_BAR))-1),k+1),p=N.netCoinPlan(win,t,{since:s});
   if(p.skip)continue;
   for(const x of p.levels)for(const c of ['BASE','HARSH']){
    const nx=a[k+1],brk=!nx||nx[0]-t>=N.DAY||nx[1]>a[k][4]*3||nx[1]<a[k][4]/3;
    const net=N.netFill({side:x.side,price:x.price,adverse:x.side>0?a[k][3]:a[k][2],exit:brk?a[k][4]*(1-x.side*.01):nx[1],notional:100/3,funding:brk?0:nx[8]},N.NET_COSTS[c]);
    if(net===null)continue;tot[c].n++;tot[c].net+=net;if(net>0)tot[c].w++;const q=c+y;yr[q]=(yr[q]??0)+net/100;
   }
  }
 }
}
console.log(JSON.stringify(tot),JSON.stringify(Object.fromEntries(Object.entries(yr).map(([k,v])=>[k,+v.toFixed(2)]))));
