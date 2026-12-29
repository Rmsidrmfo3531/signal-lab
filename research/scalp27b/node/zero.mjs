// What is a one-minute candle of Gate.io with volume 0? Held against the venue's own list of trades: those that stand still, those at another price, those that move. For CO's question of 2026-12-29. GET only.
import {gatePublicReader} from './gate_rank_feed.mjs';
const isCoin=c=>c?.contract_type===''&&(c.type===undefined||c.type==='direct')&&!/^(BUSD|FDUSD|USD1|USDC|DAI|TUSD|USDE|PYUSD|USDD|EURC|FRAX)_/.test(c.name);
const read=gatePublicReader({minIntervalMs:80,maxInFlight:4}),M=60,log=console.log,cs=(await read('/contracts',{})).filter(c=>isCoin(c)&&c.status==='trading'&&!c.in_delisting),dec=new Map(cs.map(c=>[c.name,Boolean(c.enable_decimal)])),tk=new Map((await read('/tickers',{})).map(t=>[t.contract,Number(t.volume_24h_quote)]));
const top=cs.filter(c=>tk.get(c.name)>0).sort((a,b)=>tk.get(b.name)-tk.get(a.name)).slice(0,200),kinds={still:[],other:[],moved:[],traded:[]};let rows=0,miss=0;
for(const c of top){let l;try{l=(await read('/candlesticks',{contract:c.name,interval:'1m',limit:2000})).map(k=>({t:Number(k.t),o:Number(k.o),h:Number(k.h),l:Number(k.l),c:Number(k.c),v:Number(k.v)})).sort((a,b)=>a.t-b.t)}catch{continue}
 rows+=l.length;for(let i=1;i<l.length-3;i++){const p=l[i-1],r=l[i];if(r.t-p.t!==M)miss++;if(r.v!==0){if(Math.random()<.0003)kinds.traded.push([c.name,r]);continue}
  const flat=r.o===r.h&&r.h===r.l&&r.l===r.c;(flat&&r.c===p.c?(Math.random()<.002?kinds.still:[]):flat?kinds.other:kinds.moved).push([c.name,r,p])}}
log(`봉 ${rows}, 빠진 분 ${miss} | 거래량 0: 값이 다른 평평한 봉 ${kinds.other.length}, 움직인 봉 ${kinds.moved.length}, 그대로인 봉 표본 ${kinds.still.length}`);
const pick=(l,n)=>l.sort(()=>Math.random()-.5).slice(0,n);
for(const [k,name] of [['still','그대로인 봉'],['other','값이 다른 평평한 봉'],['moved','움직인 봉'],['traded','거래량이 있는 봉(비교)']]){
 let n=0,none=0,small=0,big=0,same=0,decimal=0;const ex=[];
 for(const [c,r] of pick(kinds[k],80)){let l;try{l=await read('/trades',{contract:c,from:r.t,to:r.t+M-1,limit:1000})}catch(e){continue}
  l=l.filter(x=>{const t=Number(x.create_time_ms??x.create_time);return t>=r.t&&t<r.t+M});n++;if(dec.get(c))decimal++;if(!l.length){none++;continue}
  const size=l.reduce((a,x)=>a+Math.abs(Number(x.size)),0),px=l.map(x=>Number(x.price));if(size<1)small++;else big++;if(Math.max(...px)<=r.h&&Math.min(...px)>=r.l)same++;if(ex.length<4)ex.push([c,l.length,size,r.h,r.l,Math.max(...px),Math.min(...px)])}
 log(`${name}: 확인 ${n}개(소수 계약 코인 ${decimal}) → 체결 없음 ${none}, 체결 합계 1계약 미만 ${small}, 1계약 이상 ${big}, 체결가가 봉의 고저 안 ${same} | 예 ${JSON.stringify(ex)}`);
}
