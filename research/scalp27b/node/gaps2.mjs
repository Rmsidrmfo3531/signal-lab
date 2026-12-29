// Does Gate.io send a one-minute candle for a minute without a trade, at what price, and how soon? For CO's question on gate_uptrend.mjs upRows (2026-12-29). GET only.
import {gatePublicReader} from './gate_rank_feed.mjs';
const isCoin=c=>c?.contract_type===''&&(c.type===undefined||c.type==='direct')&&!/^(BUSD|FDUSD|USD1|USDC|DAI|TUSD|USDE|PYUSD|USDD|EURC|FRAX)_/.test(c.name);
const read=gatePublicReader(),M=60,log=console.log,cs=(await read('/contracts',{})).filter(c=>isCoin(c)&&c.status==='trading'&&!c.in_delisting),tk=new Map((await read('/tickers',{})).map(t=>[t.contract,Number(t.volume_24h_quote)])),top=cs.filter(c=>tk.get(c.name)>0).sort((a,b)=>tk.get(b.name)-tk.get(a.name)).slice(0,200);
const get=async(n,l)=>(await read('/candlesticks',{contract:n,interval:'1m',limit:l})).map(k=>({t:Number(k.t),o:Number(k.o),h:Number(k.h),l:Number(k.l),c:Number(k.c),v:Number(k.v)})).sort((a,b)=>a.t-b.t);
// 1. Past: are the minutes complete, and what price stands in one without a trade?
let rows=0,holes=0,holeCoins=new Set(),zero=0,flatPrev=0,flatOther=0,moved=0,openGap=0,openRows=0;const ex=[];
for(const c of top){let l;try{l=await get(c.name,2000)}catch(e){log('실패',c.name,e.message);continue}
 rows+=l.length;for(let i=1;i<l.length;i++){const p=l[i-1],r=l[i];if(r.t-p.t!==M){holes+=(r.t-p.t)/M-1;holeCoins.add(c.name)}
  if(r.v===0){zero++;const flat=r.o===r.h&&r.h===r.l&&r.l===r.c;if(flat&&r.c===p.c)flatPrev++;else if(flat)flatOther++;else{moved++;if(ex.length<4)ex.push([c.name,p,r])}}
  else{openRows++;if(r.o!==p.c)openGap++}}}
log(`지난 봉: ${rows}개, 빠진 분 ${holes}개 (${[...holeCoins].slice(0,5)}), 거래량 0인 봉 ${zero}개 → 앞 봉 종가 그대로 ${flatPrev}, 다른 값으로 평평 ${flatOther}, 움직임 있음 ${moved} | 거래가 있는 봉 ${openRows}개 중 시가가 앞 종가와 다른 것 ${(100*openGap/openRows).toFixed(1)}%`);if(ex.length)log('예:',JSON.stringify(ex));
// 2. Live: 2.5 s after a minute closed, is the candle of that minute there for a coin that did not trade in it?
const few=top.slice(140).map(c=>c.name),late=new Map();let seen=0,zeroSeen=0,absent=0,absentZero=0,changed=0;const wait=ms=>new Promise(r=>setTimeout(r,ms)),first=new Map();
for(let k=0;k<7;k++){
 const next=Math.ceil(Date.now()/60000)*60000+2500;await wait(next-Date.now());const want=Math.floor((next-2500)/1000)-M;
 for(const n of few){let l;try{l=await get(n,8)}catch{continue}
  const r=l.find(x=>x.t===want);seen++;if(!r){absent++;late.set(n+want,{n,want,at:Date.now(),last:l.at(-1)})}else{if(r.v===0)zeroSeen++;first.set(n+want,r)}
  for(const x of l){const was=first.get(n+x.t);if(was&&(was.o!==x.o||was.c!==x.c||was.h!==x.h||was.l!==x.l)){changed++;first.set(n+x.t,x)}const g=late.get(n+x.t);if(g&&!g.came){g.came=Date.now();g.row=x}}}
}
const came=[...late.values()].filter(x=>x.came);log(`실시간 (141~200위 ${few.length}개, 7분): 닫힌 지 2.5초 뒤 봉이 있음 ${seen-absent}/${seen} (그중 거래량 0인 봉 ${zeroSeen}), 없음 ${absent} | 없던 것 가운데 다음 1~6분에 나타난 것 ${came.length}, 그 봉의 거래량 0 ${came.filter(x=>x.row.v===0).length}, 앞 종가 그대로 ${came.filter(x=>x.row.o===x.last.c&&x.row.c===x.last.c).length} | 나중에 값이 바뀐 봉 ${changed}`);
