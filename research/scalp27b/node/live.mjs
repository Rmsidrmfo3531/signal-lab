// node live.mjs DIR HOUR AT [AT …]: the Gate.io half of gate_rank_feed.mjs on the real public addresses. For every AT it starts from what the coins were at that hour (DIR/starts_AT.json) and
// looks at HOUR as the server would; n2l.py holds that against the study. Then: is a candle final eight seconds after it closed, and what do the order books give right now? GET only.
import fs from 'node:fs';
import {GateRankFeed,gatePublicReader} from './gate_rank_feed.mjs';
import {rankFill,rankSlip,rankStep} from './gate_rank_paper.mjs';
import {RANK_BAR as B,RANK_EPOCH as E,rankTime} from './gate_rank.mjs';
const [D,H,...AT]=process.argv.slice(2),hour=Number(H),log=(...a)=>console.log(...a),wait=ms=>new Promise(r=>setTimeout(r,ms)),mean=l=>l.reduce((a,x)=>a+x,0)/l.length;
// No Binance here: a list without twins, so that every coin is read without order flow.
const binance=async p=>{if(p.includes('exchangeInfo'))return {symbols:[{symbol:'NOTHINGUSDT',status:'TRADING',contractType:'PERPETUAL'}]};throw Error('NOT_ASKED')};
let feed,look;
for(const at of AT){
 let n=0;const raw=gatePublicReader(),read=(p,q)=>{n++;return raw(p,q)};feed=new GateRankFeed({read,binance,starts:JSON.parse(fs.readFileSync(`${D}/starts_${at}.json`,'utf8')),now:()=>rankTime(hour)+10_000,log});
 const t=Date.now();try{look=await feed.look(hour)}catch(e){look=e.result;log('look',e.message)}
 log(`출발 ${at}: 읽은 코인 ${look?.asked}, 자리 ${look?.seats.length}, 못 읽은 것 ${look?.unread} ${JSON.stringify(look?.why)} ${look?.failed?.slice(0,12)}, 공개 조회 ${n}번, ${((Date.now()-t)/1000).toFixed(0)}초`);
 fs.writeFileSync(`${D}/live_${at}.json`,JSON.stringify(look.seats.map(s=>({name:s.name,seat:s.seat,turnover:s.turnover,age:s.ageHours,grew:s.grew,price:s.price&&Array.from(s.price,v=>Number.isFinite(v)?v:null)}))));
}
feed.now=Date.now;const top=look.seats.slice(0,100);
// ---- a candle that has just closed
{
 const list=top.filter((_,i)=>i%2===0).map(s=>s.contract),slot=Math.floor((Date.now()-E)/B)+1,close=E+slot*B;await wait(close+8000-Date.now());const a=new Map();for(const c of list)a.set(c.name,(await feed.bars(c,close-3*B,close)).get(slot-1));const took=Date.now()-close;await wait(close+180_000-Date.now());let odd=0,none=0,big=0;
 for(const c of list){const y=(await feed.bars(c,close-3*B,close)).get(slot-1),x=a.get(c.name);if(!x){none++;continue}if(x.some((v,i)=>v!==y?.[i])){odd++;big=Math.max(big,Math.abs(x[3]/y[3]-1),Math.abs(x[4]/y[4]-1))}}
 log(`닫히고 8~${(took/1000).toFixed(0)}초에 읽은 5분봉 ${list.length}개: 3분 뒤와 다른 것 ${odd}개 (가장 큰 차이 ${(100*big).toFixed(3)}%), 아직 없던 것 ${none}개`);
}
// ---- the order books
const S=[70.33,281.31,1125.2],rows=[];for(let k=0;k<Number(process.env.TIMES??6);k++){
 if(k)await wait(600_000);
 for(const s of top)try{const b=await feed.book(s.name),m=Number(s.contract.quanto_multiplier),{step,least}=rankStep(s.contract),r={name:s.name,seat:s.seat,k,spread:1e4*(b.ask/b.bid-1),mid:b.mid};S.forEach((usd,i)=>{const q=+(Math.floor(usd/(b.mid*m)/step+1e-9)*step).toPrecision(12);if(q>=least){const u=rankFill(b.asks,q),d=rankFill(b.bids,q);r['b'+i]=1e4*(u.price/b.mid-1);r['s'+i]=1e4*(1-d.price/b.mid);if(u.thin||d.thin)r['t'+i]=1}});rows.push(r)}catch(e){rows.push({name:s.name,seat:s.seat,k,error:e.message})}
 log(new Date().toISOString(),'호가',rows.filter(r=>r.k===k&&!r.error).length);
}
const ok=rows.filter(r=>!r.error),pc=(l,p)=>[...l].sort((a,b)=>a-b)[Math.floor(p*(l.length-1))],f=v=>Number.isFinite(v)?v.toFixed(1):'없음';
for(const [t,lo,hi] of [['1~20위',0,20],['21~50위',20,50],['51~100위',50,100],['모두',0,100]]){const g=ok.filter(r=>r.seat>=lo&&r.seat<hi),a=S.map((usd,i)=>{const l=g.flatMap(r=>[r['b'+i],r['s'+i]]).filter(Number.isFinite);return `$${usd.toFixed(0)}: 평균 ${f(mean(l))}bp 가운데 ${f(pc(l,.5))} 95% ${f(pc(l,.95))} (못 사는 크기 ${g.filter(r=>r['b'+i]===undefined).length}, 호가 모자람 ${g.filter(r=>r['t'+i]).length})`});log(`${t}: 자리 ${g.length}, 호가 차이 평균 ${f(mean(g.map(r=>r.spread)))}bp | 가운데 값에서 한 번 살 때 ${a.join(' | ')} | 연구의 가정 ${f(mean(g.map(r=>1e4*rankSlip(r.seat))))}bp`)}
const by=new Map();for(const r of ok)if(Number.isFinite(r.b1))(by.get(r.name)??by.set(r.name,[]).get(r.name)).push((r.b1+r.s1)/2);log('가장 비싼 코인 ($281, 한 번)',[...by].map(([n,l])=>[n,mean(l)]).sort((a,b)=>b[1]-a[1]).slice(0,12).map(([n,v])=>`${n} ${v.toFixed(0)}bp`).join(', '));
