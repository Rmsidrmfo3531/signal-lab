// Twentieth question: the ladder while BTC rises, exactly as the paper book runs it, on coins with Binance data. Written down on 2027-01-02 before any result.
//   Why: all sums so far for this rule on the archive with the delisted coins were longs of the top 120 with money by the score. The book on paper takes longs AND shorts
//   of every rank up to 200 (half the money from rank 121 on) with the same money for each score. Nobody has judged that book on this archive. And its deepest falls come from
//   single trades, so more coins at once with less in each is the plain way to less loss without leaving coins out.
//   A      : the paper book's rule. steps 1,2,4,9, take 0.8 %, 16 % of 9 million a coin (shorts half, rank 121-200 half), 3 at once (2 once one has added), 60 % in all.
//   B      : the same with half the money in each coin and twice the seats (6, 4 once one has added). Two rules judged.
//   judged : coins with Binance data at that time, the six points of RULES.md, the common costs (feeModel); point 3 is 10 bp more on every fill and 10 bp through for a limit.
//            (7) neighbours of the rule that passes the six, each must keep points 2, 3 and 6: rank 120 at most / longs alone / entry 25 bp instead of 14 / one five-minute bar later
//            (8) B is better than A only if its average year over its deepest fall is higher by a tenth or more.
//   shown  : all coins; by direction and rank; the paper book's own costs (12.6/6/10/35); how dear the entry may get before nothing is left (the paper book has paid 16.3 bp
//            on average on 43 signals, its rule reckons with 12.6); what stops a signal from being taken; how many trades it takes to tell the gain from chance
//   guess  : A fails point 6 (one sale at the stop is as large as half a year), B helps little because the seats are seldom full, ranks 121-200 and the shorts add next to nothing.
//   All of this archive was seen in part: a pass is a find, not a confirmation. The one-minute question of a later entry is CO's and is not asked here. node live200.mjs DIR
import fs from 'node:fs';
import readline from 'node:readline';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createBook,trade,signalPass,eventOrder,feeModel,normal,MIN,BAR} from './replay_m.mjs';
import {ladderTpPrice} from '../../../scalp_ladder.mjs';
const DIR=process.argv[2],FUND=480*MIN,K=9,here=path.dirname(fileURLToPath(import.meta.url)),OLD=new Set(fs.readFileSync(here+'/survivors.txt','utf8').trim().split(' ')),qv=new Map(),W=[];
for(const f of fs.readdirSync(DIR).filter(f=>/^sig\d+\.jsonl$/.test(f)).sort())for await(const l of readline.createInterface({input:fs.createReadStream(DIR+'/'+f)})){const r=JSON.parse(l);if(r.coin){const b=Buffer.from(r.qv,'base64');qv.set(r.coin,new Int32Array(b.buffer.slice(b.byteOffset,b.byteOffset+b.length)))}else W.push(r)}
const N=[...qv.values()][0].length,names=[...qv.keys()],kst=t=>new Date(t+324e5).toISOString();
const rankOf=()=>{const R=new Map(names.map(n=>[n,new Uint16Array(N)]));for(let s=0;s<N;s++)names.filter(n=>qv.get(n)[s]>0).sort((a,b)=>qv.get(b)[s]-qv.get(a)[s]).forEach((n,i)=>{R.get(n)[s]=i+1});return R},RK=rankOf();
for(const w of W){w.year=kst(w.entryAt).slice(0,7)==='2026-12'?'26-12월':kst(w.entryAt).slice(0,4);w.rank=RK.get(w.symbol)?.[w.slot]??0}
const all=W.filter(w=>w.rank>0&&w.rank<=120),fresh=all.filter(w=>w.year<'2023'||w.year==='26-12월'||!OLD.has(w.symbol)),seen=all.filter(w=>!fresh.includes(w));
const grow=[1,2,4,9],tail=w=>w.rank>120?.5:1,A={...normal,steps:grow,adds:'market',partial:100,flat:true,size:tail},B={...A,coin:A.coin/2,maxOpen:6,adding:4},PAPER={costs:{entry:12.6,add:6,exit:10,stop:35}},BAD={costs:{tradeThrough:10,extra:10}};
const YS=['2021','2022','2023','2024','2025','2026','26-12월'],sum=a=>a.reduce((x,t)=>x+t.net,0),mean=a=>a.reduce((x,y)=>x+y,0)/(a.length||1),f=v=>(v>=0?'+':'')+(K*v).toFixed(0),BN=JSON.parse(fs.readFileSync(DIR+'/bn.json','utf8')),has=w=>BN[w.symbol+w.entryAt]===1;
const wide=W.filter(w=>w.rank>0&&w.rank<=200&&w.btc?.trend==='up'),isFresh=w=>w.year<'2023'||w.year==='26-12월'||!OLD.has(w.symbol),key=t=>t.symbol+t.signalAt+t.direction,late=S=>S.map(w=>w.bars.length>1?{...w,bars:w.bars.slice(1),entryAt:w.bars[1][0]}:w);
function run(S,p,env={}){const E=S.filter(w=>signalPass(w,p)&&w.bars[0]?.[0]===w.entryAt).map(w=>({w,t:w.entryAt,i:0,rows:w.bars,ms:BAR})).sort(eventOrder),b=createBook(p,{...env,execution:(e,r,v)=>trade(e,r,v)});for(const e of E)b.feed(e);return b.finish()}
const yr=r=>r.summary.net/5.9,ratio=r=>yr(r)/(-r.summary.draw||1e-9);
const show=(n,r)=>{const T=r.trades,w=T.filter(t=>t.net>0),l=T.filter(t=>t.net<=0);console.log('== '+n.padEnd(26),YS.map(y=>{const q=T.filter(t=>t.year===y);return `${y} ${f(sum(q))}(${q.length})`}).join(' | '),`| 합 ${f(r.summary.net)} ${T.length}건 승 ${(100*w.length/(T.length||1)).toFixed(0)}% 낙폭 ${f(r.summary.draw)} 한 해/낙폭 ${ratio(r).toFixed(2)} 최악 ${f(r.summary.worst)} 이긴 평균 ${(K*mean(w.map(t=>t.net))).toFixed(2)} 진 평균 ${(K*mean(l.map(t=>t.net))).toFixed(2)} 손절 ${r.summary.stops} 최대 자리 ${r.summary.maxPositions}`)};
function six(nm,S,p){const r=run(S,p),T=r.trades,y=YS.slice(0,6).map(k=>sum(T.filter(t=>t.year===k))),D={};for(const t of T){const k=Math.floor((t.exitAt+324e5)/864e5);D[k]=(D[k]||0)+t.net}const best=Object.values(D).sort((a,b)=>b-a).slice(0,5).reduce((a,b)=>a+b,0);let sd=1;const rnd=()=>{sd=(sd*1664525+1013904223)%4294967296;return sd/4294967296},M=new Map();for(const t of T){const k=Math.floor(t.signalAt/(28*864e5));M.set(k,(M.get(k)||0)+t.net)}
 const k0=Math.floor(Date.UTC(2021,1,1)/(28*864e5)),k1=Math.floor(Date.UTC(2026,11,26)/(28*864e5)),V=[];for(let k=k0;k<=k1;k++)V.push(M.get(k)||0);const Z=[];for(let i=0;i<5000;i++){let s=0;for(let k=0;k<V.length;k++)s+=V[Math.floor(rnd()*V.length)];Z.push(s)}const up=Z.filter(s=>s>0).length/Z.length,fr=run(S.filter(isFresh),p).summary.net,bad=run(S,p,BAD).summary.net,ok=[y.filter(v=>v>0).length>=5,fr>0,bad>0,up>=.95,r.summary.net-best>0,ratio(r)>=1],m=mean(T.map(t=>t.net)),s=Math.sqrt(mean(T.map(t=>(t.net-m)**2)));
 console.log('판정',nm,ok.map((v,i)=>`(${i+1}) ${v?'통과':'탈락'}`).join(' '),`| 이익인 해 ${y.filter(v=>v>0).length}/6 안 쓴 자료 ${f(fr)} 나쁘게 ${f(bad)} 다시 뽑아 이익 ${(100*up).toFixed(1)}% 5일 빼고 ${f(r.summary.net-best)} 한 해 ${f(yr(r))} 낙폭 ${f(r.summary.draw)} | 우연과 가리는 데 ${m>0?Math.ceil((2*s/m)**2):'-'}건, 한 달 ${(T.length/70.8).toFixed(1)}건`);
 console.log('== ',nm,'가장 나쁜 거래',T.slice().sort((a,b)=>a.net-b.net).slice(0,6).map(t=>new Date(t.signalAt+324e5).toISOString().slice(0,10)+' '+t.symbol+' '+t.direction+' '+t.reason+' '+f(t.net)).join(', '),'| 못 들어간 까닭',JSON.stringify(r.rejects));return ok.every(Boolean)}
const IN=wide.filter(has),un=wide.filter(w=>BN[w.symbol+w.entryAt]===undefined).length;console.log('== 표시 없는 신호',un,'| 상승장 신호',wide.length,'있음',IN.length);console.log('== (만 원, 원금 900만 고정)');
// the known number first: longs, rank 120 at most, money by the score, coins with data: +394, 544 trades, fall -86; all coins +373, 683, -112
const OLDP={...normal,steps:grow,adds:'market',partial:100,total:100},old=S=>run(S.filter(w=>w.rank<=120&&w.d>0).map(w=>({...w,mode:'up'})),OLDP);show('재현 있음 (+394/544/-86)',old(IN));show('재현 모두 (+373/683/-112)',old(wide));
for(const [n,p] of [['A 가상 장부 그대로',A],['B 절반 크기, 두 배 자리',B]]){const rs=[['있음 (판정)',IN],['모두',wide]];for(const [m,S] of rs)show(n+' '+m,run(S,p));show(n+' 나쁘게',run(IN,p,BAD));show(n+' 안 쓴 자료',run(IN.filter(isFresh),p));show(n+' 장부의 비용',run(IN,p,PAPER));
 const r=run(IN,p),by=new Map(IN.map(w=>[w.symbol+w.entryAt+w.direction,w]));for(const d of ['LONG','SHORT'])for(const [q,g] of [['120위까지',t=>by.get(key(t)).rank<=120],['121~200위',t=>by.get(key(t)).rank>120]]){const T=r.trades.filter(t=>t.direction===d&&g(t));console.log(`==   나누기만 ${d} ${q}: ${T.length}건 합 ${f(sum(T))} 넣은 돈 대비 한 건 ${(100*mean(T.map(t=>t.net/t.budget))).toFixed(2)}% 최악 ${f(Math.min(0,...T.map(t=>t.net)))}`)}
 console.log('==   진입 비용(bp)별 합/낙폭/한 해÷낙폭:',[14,16.3,20,25,30,40,60,80].map(e=>{const q=run(IN,p,{costs:{entry:e}});return `${e}: ${f(q.summary.net)}/${f(q.summary.draw)}/${ratio(q).toFixed(2)}`}).join(' | '));
 const pass=six(n+' 있음',IN,p);six(n+' 모두(참고)',wide,p);
 const nb=[['120위까지',IN.filter(w=>w.rank<=120),{}],['롱만',IN.filter(w=>w.d>0),{}],['진입 25bp',IN,{entry:25}],['5분 늦게',late(IN),{}]].map(([m,S,c])=>{const r=run(S,p,{costs:c}),a=run(S.filter(isFresh),p,{costs:c}).summary.net,b=run(S,p,{costs:{...c,...BAD.costs}}).summary.net;console.log(`==   이웃 ${m}: ${r.trades.length}건 합 ${f(r.summary.net)} 낙폭 ${f(r.summary.draw)} 한 해/낙폭 ${ratio(r).toFixed(2)} 안 쓴 자료 ${f(a)} 나쁘게 ${f(b)}`);return a>0&&b>0&&ratio(r)>=1});
 console.log('판정 (7)',n,nb.every(Boolean)?'통과':'탈락',JSON.stringify(nb),'| 여섯 기준',pass?'통과':'탈락')}
{const a=ratio(run(IN,A)),b=ratio(run(IN,B));console.log(`판정 (8) B가 A보다 나은가: ${b.toFixed(2)} 대 ${a.toFixed(2)} → ${b>=1.1*a?'예':'아니오'}`)}
