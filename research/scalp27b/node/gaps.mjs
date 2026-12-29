// How often has a coin of the first 200 no one-minute candle on Gate.io, and how long does one wait for the next? For CO's question on gate_uptrend.mjs upRows (2026-12-29). GET only.
import {gatePublicReader} from './gate_rank_feed.mjs';
const isCoin=c=>c?.contract_type===''&&(c.type===undefined||c.type==='direct')&&!/^(BUSD|FDUSD|USD1|USDC|DAI|TUSD|USDE|PYUSD|USDD|EURC|FRAX)_/.test(c.name);
const read=gatePublicReader(),M=60,log=console.log,cs=(await read('/contracts',{})).filter(c=>isCoin(c)&&c.status==='trading'&&!c.in_delisting),tk=new Map((await read('/tickers',{})).map(t=>[t.contract,Number(t.volume_24h_quote)])),top=cs.filter(c=>tk.get(c.name)>0).sort((a,b)=>tk.get(b.name)-tk.get(a.name)).slice(0,200);
const all=[];for(const [i,c] of top.entries()){try{const l=await read('/candlesticks',{contract:c.name,interval:'1m',limit:2000});all.push({name:c.name,rank:i+1,l:l.map(k=>[Number(k.t),Number(k.o),Number(k.h),Number(k.l),Number(k.c),Number(k.v)]).sort((a,b)=>a[0]-b[0])})}catch(e){log('실패',c.name,e.message)}}
const pc=(a,b)=>b?(100*a/b).toFixed(3)+'%':'없음';let zero=0,rows=0;for(const x of all){rows+=x.l.length;zero+=x.l.filter(r=>r[5]===0).length}log(`코인 ${all.length}, 받은 1분봉 ${rows}, 그 가운데 거래량 0인 봉 ${zero}`);
for(const [t,lo,hi] of [['1~50위',1,50],['51~120위',51,120],['121~200위',121,200]]){
 let n=0,miss=0,w1=0,w5=0,w31=0,big=0,bn=0,b1=0,b5=0,b31=0,longest=0,who='';
 for(const x of all.filter(x=>x.rank>=lo&&x.rank<=hi)){
  const have=new Map(x.l.filter(r=>r[5]>0).map(r=>[r[0],r])),a=x.l[0][0],b=x.l.at(-1)[0];let next=Infinity;
  for(let s=b;s>=a;s-=M){if(have.has(s))next=s;const wait=(next-s)/M;if(!Number.isFinite(wait))continue;n++;if(wait>=1)w1++,miss++;if(wait>=5)w5++;if(wait>=31)w31++;if(wait>longest){longest=wait;who=x.name}}
  // the minute after a five-minute move of 3 % or more
  for(let s=a+6*M;s<=b-40*M;s+=M){const p=have.get(s-M),q=have.get(s-6*M);if(!p||!q)continue;if(Math.abs(p[4]/q[4]-1)<.03)continue;bn++;let k=0;while(!have.has(s+k*M)&&k<60)k++;if(k>=1)b1++;if(k>=5)b5++;if(k>=31)b31++}
 }
 log(`${t}: 아무 1분에나 주문하면 그 1분에 거래가 없을 확률 ${pc(w1,n)}, 5분 넘게 ${pc(w5,n)}, 31분 넘게 ${pc(w31,n)} (가장 긴 공백 ${longest}분 ${who}) | 5분에 3% 넘게 움직인 직후 ${bn}번: 바로 다음 1분에 거래 없음 ${pc(b1,bn)}, 5분 넘게 ${pc(b5,bn)}, 31분 넘게 ${pc(b31,bn)}`);
}
