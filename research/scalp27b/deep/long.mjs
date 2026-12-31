// Round 1 of the three-way scalp review, the next question (2026-12-31): the two deep resting orders (6% and 8% beyond the signal, out after 1, 2 and 3 hours or at +8%)
// for LONGS ONLY and whatever BTC does. Written before it was looked at:
//   Why: a fall of another 6 to 8% within the hour is mostly people being sold out, and that ends; a rise of that kind can go on for hours and the loss of a short has no
//   end (UNFI 2022-06-08 twelvefold in five hours, NKN 2025-04-20). The running ledger takes both sides and only when BTC is flat, about seven trades a month.
//   Known already: both sides together by BTC's trend, and long +9.08 million / short +1.47 million won when BTC is flat. Not looked at: longs when BTC rises or falls.
//   The one rule that is judged: longs of 70 points or more, every BTC trend, everything else as in the running split ledger. The other cells are shown to explain it only.
//   It holds up only if all six do: (1) at least five of the six years 2021~2026-11 end above 0, (2) the data it was not chosen with (2021~22, coins gone since,
//   2026-12-01~26) sums above 0, (3) it stays above 0 when an order needs 10 bp through and every fill costs 10 bp more, (4) in 95% of draws of four-week blocks the sum is
//   above 0, (5) without its five best days it is above 0, (6) the average year's gain is at least the deepest fall of the account.
// node long.mjs DIR
import fs from 'node:fs';
import readline from 'node:readline';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createBook,trade,eventOrder,feeModel,normal,MIN,BAR} from './replay_m.mjs';
import {ladderTpPrice} from '../../../scalp_ladder.mjs';
const DIR=process.argv[2],FUND=480*MIN,K=9,here=path.dirname(fileURLToPath(import.meta.url)),OLD=new Set(fs.readFileSync(here+'/survivors.txt','utf8').trim().split(' ')),qv=new Map(),W=[];
for(const f of fs.readdirSync(DIR).filter(f=>/^sig\d+\.jsonl$/.test(f)).sort())for await(const l of readline.createInterface({input:fs.createReadStream(DIR+'/'+f)})){const r=JSON.parse(l);if(r.coin){const b=Buffer.from(r.qv,'base64');qv.set(r.coin,new Int32Array(b.buffer.slice(b.byteOffset,b.byteOffset+b.length)))}else W.push(r)}
const N=[...qv.values()][0].length,names=[...qv.keys()],kst=t=>new Date(t+324e5).toISOString();
const rankOf=()=>{const R=new Map(names.map(n=>[n,new Uint16Array(N)]));for(let s=0;s<N;s++)names.filter(n=>qv.get(n)[s]>0).sort((a,b)=>qv.get(b)[s]-qv.get(a)[s]).forEach((n,i)=>{R.get(n)[s]=i+1});return R},RK=rankOf();
for(const w of W){w.year=kst(w.entryAt).slice(0,7)==='2026-12'?'26-12월':kst(w.entryAt).slice(0,4);w.rank=RK.get(w.symbol)?.[w.slot]??0}
const all=W.filter(w=>w.rank>0&&w.rank<=120),fresh=all.filter(w=>w.year<'2023'||w.year==='26-12월'||!OLD.has(w.symbol)),seen=all.filter(w=>!fresh.includes(w));
const UP={...normal,steps:[1,2,4,9],adds:'market',partial:100,total:100},SPLIT={off:[6,8],hold:[1,2,3]};
function pair(e,env){const {w,t,rows,i,ms}=e,{off,hold}=env.shape??SPLIT,d=w.d,c={...feeModel,...env.costs},th=c.tradeThrough/1e4,L=off.map(o=>({px:rows[i][1]*(1-d*o/100),q:0,left:0,at:null,done:false,k:new Set()})),sh=1/off.length;
 let cash=0,fees=0,fund=0,imp=0,to=0,filled=0,entryAt=0,prev=0,exitAt=0,last='TIME';const end=t+60*MIN,tl=[],sell=(l,q,px,mk)=>{const p=mk?px:px*(1-d*c.exit/1e4);cash+=d*q*(p-l.px);fees+=q*p*((mk?c.maker:c.fee)+c.extra/1e4);to+=q*p;imp+=q*Math.abs(p-px);l.left-=q;if(l.left<1e-12*l.q){l.left=0;l.done=true}};
 for(let j=i;j<rows.length;j++){const [at,o,h,lo,cl]=rows[j],be=at+ms-1,bad=d>0?lo:h,good=d>0?h:lo;if(prev&&Math.floor(at/FUND)>Math.floor(prev/FUND))for(const l of L)fund+=l.left*o*c.funding;prev=at;
  for(const l of L){if(l.at==null){if(at<end&&at+ms<=end&&!(env.skipFirst&&j===i)&&d*(bad-l.px)<=-l.px*th){l.at=at;l.q=l.left=sh/l.px;fees+=sh*(c.maker+c.extra/1e4);to+=sh;filled++;if(!entryAt)entryAt=be;l.tp=ladderTpPrice({direction:w.direction,avg:l.px,tpNetPct:8});if(d*(cl-l.tp)>=l.tp*th)sell(l,l.left,l.tp,true)}continue}
   if(l.done)continue;const n=(at-l.at)/(60*MIN);hold.forEach((x,k)=>{if(!l.done&&n>=x&&!l.k.has(k)){l.k.add(k);sell(l,k===hold.length-1?l.left:Math.min(l.left,l.q/hold.length),o,false)}});if(!l.done&&d*(good-l.tp)>=l.tp*th){sell(l,l.left,l.tp,true);last='TAKE'}}
  tl.push([be,cash+L.reduce((a,l)=>a+(l.left?d*l.left*(cl-l.px):0),0)-fees-fund,L.reduce((a,l)=>a+l.left*l.px,0),filled]);const wait=at+ms<end;if(!wait&&L.every(l=>l.at==null))return{exitAt:be,filled:0,reason:'MISS',net:0,timeline:null};
  if(!wait&&L.every(l=>l.at==null||l.done)){exitAt=be;break}if(j===rows.length-1){for(const l of L)if(l.left)sell(l,l.left,cl,false);exitAt=be;last='TRUNCATED'}}
 return{entryAt,entryPx:0,addAt:null,fullAt:null,runnerAt:null,exitAt,reason:last,lev:1,filled,held:1,net:cash-fees-fund,fees,funding:fund,impact:imp,turnover:to,timeline:tl,gaps:0,ambiguous:0}}
function mixed(S,env={}){const last=new Map(),E=[],side=env.side??['range'];for(const w0 of [...S].sort((a,b)=>a.entryAt-b.entryAt)){const r=w0.btc?.trend;let w=null;if(env.only!=='side'&&r==='up'&&w0.d>0&&w0.score>=75&&w0.x?.trend==='range')w={...w0,mode:'up'};
  if(env.only!=='up'&&side.includes(r)&&(w0.d>0?w0.score>=70:w0.score>=75)){const k=last.get(w0.symbol);if(k==null||w0.entryAt-k>=60*MIN){last.set(w0.symbol,w0.entryAt);w={...w0,mode:'side'}}}if(!w||w.bars[0]?.[0]!==w.entryAt)continue;E.push({w,t:w.entryAt,i:0,rows:w.bars,ms:BAR})}
 E.sort(eventOrder);const B=createBook({...UP,adding:2,maxOpen:3},{...env,execution:(e,p,v)=>e.w.mode==='side'?pair(e,v):trade(e,p,v)});for(const e of E)B.feed(e);return B.finish()}
const f=v=>(v>=0?'+':'')+(K*v).toFixed(0),YS=['2021','2022','2023','2024','2025','2026','26-12월'],sum=a=>a.reduce((x,t)=>x+t.net,0),mean=a=>a.reduce((x,y)=>x+y,0)/(a.length||1),ANY=['up','down','range'];
const show=(n,r)=>{const T=r.trades;console.log(n.padEnd(30),YS.map(y=>{const q=T.filter(t=>t.year===y);return `${y} ${f(sum(q))}(${q.length}건${q.length?' '+Math.round(100*q.filter(t=>t.net>0).length/q.length)+'%':''})`}).join(' | '),'| 합',f(r.summary.net),T.length+'건 낙폭',f(r.summary.draw),'최악',f(r.summary.worst))};
const L=S=>S.filter(w=>w.d>0),X=S=>S.filter(w=>w.d<0),go=(S,side=ANY,env={})=>mixed(S,{only:'side',side,...env}),BAD={costs:{tradeThrough:10,extra:10}};
console.log('(만 원, 원금 900만 고정, 한 건 300만, 동시 3개)');
const main=go(L(all));show('** 롱만, BTC 상관없이',main);show('   체결 나쁘게',go(L(all),ANY,BAD));show('   첫 5분 체결 빼고',go(L(all),ANY,{skipFirst:true}));show('   새 자료만',go(L(fresh)));show('   이미 본 자료만',go(L(seen)));
console.log('-- 설명용');for(const b of ANY)show('   롱만, BTC '+b,go(L(all),[b]));for(const b of ANY)show('   숏만, BTC '+b,go(X(all),[b]));show('   숏만, BTC 상관없이',go(X(all)));show('   양쪽, BTC 횡보 (지금 장부)',go(all,['range']));show('   롱만, 횡보 + 상승',go(L(all),['range','up']));
const T=main.trades,y=YS.slice(0,6).map(k=>sum(T.filter(t=>t.year===k))),D={};for(const t of T){const k=Math.floor((t.exitAt+324e5)/864e5);D[k]=(D[k]||0)+t.net}const best=Object.values(D).sort((a,b)=>b-a).slice(0,5).reduce((a,b)=>a+b,0);
let sd=1;const rnd=()=>{sd=(sd*1664525+1013904223)%4294967296;return sd/4294967296},B=new Map();for(const t of T){const k=Math.floor(t.signalAt/(28*864e5));B.set(k,(B.get(k)||0)+t.net)}
{const k0=Math.floor(Date.UTC(2021,1,1)/(28*864e5)),k1=Math.floor(Date.UTC(2026,11,26)/(28*864e5)),V=[];for(let k=k0;k<=k1;k++)V.push(B.get(k)||0);const S=[];for(let i=0;i<5000;i++){let s=0;for(let k=0;k<V.length;k++)s+=V[Math.floor(rnd()*V.length)];S.push(s)}S.sort((a,b)=>a-b);
 const up=S.filter(s=>s>0).length/S.length,years=(Date.UTC(2026,11,26)-Date.UTC(2021,1,1))/(365.25*864e5),g=main.summary.net/years,fr=go(L(fresh)).summary.net,bad=go(L(all),ANY,BAD).summary.net,ok=[y.filter(v=>v>0).length>=5,fr>0,bad>0,up>=.95,main.summary.net-best>0,g>=-main.summary.draw];
 console.log('\n판정',ok.map((v,i)=>`(${i+1}) ${v?'통과':'탈락'}`).join(' '),`| 이익인 해 ${y.filter(v=>v>0).length}/6, 새 자료 ${f(fr)}, 체결 나쁘게 ${f(bad)}, 다시 뽑아 이익 ${(100*up).toFixed(1)}% (5% ${f(S[Math.floor(.05*S.length)])}), 많이 번 5일 빼고 ${f(main.summary.net-best)}, 한 해 ${f(g)} 대 낙폭 ${f(main.summary.draw)}`)}
{const m=mean(T.map(t=>t.net)),s=Math.sqrt(mean(T.map(t=>(t.net-m)**2)));console.log(`한 건 평균 ${(3*m).toFixed(2)}% (300만 대비), 흔들림 ${(3*s).toFixed(1)}%, 한 달 ${(T.length/70.8).toFixed(1)}건, 우연과 가리는 데(2배) 필요한 거래 ${m>0?Math.ceil((2*s/m)**2):'—'}건`)}
const by=new Map(all.map(w=>[w.symbol+w.entryAt,w]));console.log('\n가장 나쁜 12건');for(const t of T.slice().sort((a,b)=>a.net-b.net).slice(0,12)){const w=by.get(t.symbol+t.signalAt),b=w.bars,o=b[0][1];console.log(`   ${kst(t.signalAt).slice(0,16)} ${t.symbol} ${f(t.net)}만 (300만의 ${(300*t.net/100).toFixed(0)}%) BTC ${w.btc?.trend} 상장 ${w.age}일 | 30분마다 ${[0,6,12,18,24,30,36,42,48].map(i=>b[i]?((b[i][4]/o-1)*100).toFixed(0)+'%':'—').join(' ')}${OLD.has(t.symbol)?'':' (지금 없는 코인)'}`)}
{const M={};for(const t of T){const m=kst(t.exitAt).slice(2,7);M[m]=(M[m]||0)+K*t.net}const v=Object.values(M);console.log('\n달마다 '+Object.entries(M).sort().map(([m,x])=>m+':'+x.toFixed(0)).join(' '));console.log(`이익인 달 ${v.filter(x=>x>0).length}/${v.length}, 가장 나쁜 달 ${Math.min(...v).toFixed(0)}만`)}
console.log('\n코인 나이와 순위 (롱만, BTC 상관없이)');for(const [n,q] of [['상장 0~90일',w=>w.age<=90],['90~365일',w=>w.age>90&&w.age<=365],['1년 넘음',w=>w.age>365],['거래대금 1~40위',w=>w.rank<=40],['41~80위',w=>w.rank>40&&w.rank<=80],['81~120위',w=>w.rank>80]]){const a=T.filter(t=>q(by.get(t.symbol+t.signalAt)));console.log('  ',n.padEnd(14),a.length+'건',f(sum(a)),'만, 한 건',(3*mean(a.map(t=>t.net))).toFixed(2)+'%','승률',Math.round(100*a.filter(t=>t.net>0).length/(a.length||1))+'%')}
