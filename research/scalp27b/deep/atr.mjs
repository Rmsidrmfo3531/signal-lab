// Round 1 of the three-way scalp review (2026-12-31): recover against recover with a 1-hour ATR of 3% or more (REC_atr3), on data nobody chose it with.
// Written before any of it was looked at:
//   Data: the repository's own signal rules on every coin ever listed, 2021-02 ~ 2026-12-26 (sig.mjs). "New" is 2021~2022, the coins of 2023~2026-11 that the
//   47-month study did not have (gone since), and 2026-12-01~26. "Seen" is the 516 coins of that study, 2023~2026-11.
//   Rules: finalists.recover of research/gate_scalp/candidates.mjs as it is; the measured 1h ATR, not rounded, of closed hours; a missing one is in neither group.
//   REC_atr3 is held up only if all five hold: (1) on the new data its sum is above 0 and its average trade above recover's, (2) what it leaves out (ATR below 3%)
//   sums to 0 or less there, (3) its sum there stays above 0 when a limit order needs 10 bp through and every fill costs 10 bp more, (4) over all the data the
//   average trade with 3% or more is above the one below 3% in 95% of draws of four-week blocks, (5) fewer than 5% of random removals of as many coin-days do as well.
// node atr.mjs DIR
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {fileURLToPath} from 'node:url';
import {finalists} from '../../gate_scalp/candidates.mjs';
import {replay,entryEvent,trade,normal} from '../../gate_scalp/replay.mjs';
const DIR=process.argv[2],here=path.dirname(fileURLToPath(import.meta.url)),OLD=new Set(fs.readFileSync(here+'/survivors.txt','utf8').trim().split(' ')),qv=new Map(),W=[];
for(const f of fs.readdirSync(DIR).filter(f=>/^sig\d+\.jsonl$/.test(f)).sort())for await(const l of readline.createInterface({input:fs.createReadStream(DIR+'/'+f)})){const r=JSON.parse(l);if(r.coin){const b=Buffer.from(r.qv,'base64');qv.set(r.coin,new Int32Array(b.buffer.slice(b.byteOffset,b.byteOffset+b.length)))}else W.push(r)}
const N=[...qv.values()][0].length,names=[...qv.keys()],kst=t=>new Date(t+324e5).toISOString();
const rankOf=set=>{const L=names.filter(n=>!set||set.has(n)),R=new Map(L.map(n=>[n,new Uint16Array(N)]));for(let s=0;s<N;s++)L.filter(n=>qv.get(n)[s]>0).sort((a,b)=>qv.get(b)[s]-qv.get(a)[s]).forEach((n,i)=>{R.get(n)[s]=i+1});return R};
for(const w of W)w.year=kst(w.entryAt).slice(0,7)==='2026-12'?'26-12월':kst(w.entryAt).slice(0,4);
const pick=set=>{const R=rankOf(set);return W.filter(w=>(!set||set.has(w.symbol))&&(r=>r>0&&r<=120)(R.get(w.symbol)?.[w.slot]??0))};
const all=pick(null),old=pick(OLD),base=finalists.recover.filter,has=w=>w.atrRaw!=null&&w.atrRaw>0,rule=f=>({...finalists.recover,filter:w=>base(w)&&f(w)});
const R={'recover, 결측도 넣음':rule(()=>true),recover:rule(has),'ATR 3% 이상':rule(w=>has(w)&&w.atrRaw>=3),'ATR 3% 미만':rule(w=>has(w)&&w.atrRaw<3)};
const fx=(v,k=1)=>(v>=0?'+':'')+v.toFixed(k),YS=['2021','2022','2023','2024','2025','2026','26-12월'],sum=a=>a.reduce((x,t)=>x+t.net,0),wins=a=>a.filter(t=>t.net>0).length;
const pf=a=>{const g=a.filter(t=>t.net>0).reduce((x,t)=>x+t.net,0),l=g-sum(a);return l>1e-9?(g/l).toFixed(2):'—'};
const show=(n,r)=>{const T=r.trades,s=r.summary;console.log(n.padEnd(26),YS.map(y=>{const q=T.filter(t=>t.year===y);return `${y} ${fx(sum(q))}(${q.length})`}).join(' '),`| 합 ${fx(s.net)}% ${s.n}건 승률 ${s.wr?.toFixed(1)}% PF ${s.pf?.toFixed(2)} 낙폭 ${s.mdd?.toFixed(1)} 최악 ${s.worst.toFixed(1)} 큰 손절 ${s.stops}`)};
console.log('신호',W.length,'| 상위 120 전 코인',all.length,'| 516개 코인만',old.length,'| recover가 받는 신호',all.filter(w=>base(w)&&w.score>=75).length,'결측 ATR',all.filter(w=>base(w)&&w.score>=75&&!has(w)).length);
const fresh=all.filter(w=>w.year<'2023'||w.year==='26-12월'||!OLD.has(w.symbol)),seen=old.filter(w=>w.year>='2023'&&w.year!=='26-12월');
const envs={'기준':{},'10bp 지나야 체결 + 체결마다 10bp 더':{costs:{tradeThrough:10,extra:10}},'한 봉(5분) 늦게':{delay:5}};
for(const [tag,S] of [['전 코인, 전 기간',all],['새 자료만 (2021~22, 사라진 코인, 2026-12월)',fresh],['이미 본 자료 (516개 코인, 2023~2026-11)',seen]]){console.log(`\n==== ${tag}: 신호 ${S.length}`);for(const [e,env] of Object.entries(envs)){console.log(' -- '+e);for(const [n,p] of Object.entries(R))show('  '+n,replay(S,p,env))}}
// the worth of one trade by itself, without the places and limits of the account: the same signals cut by ATR
console.log('\n==== ATR 구간마다 한 건의 값 (자리 제한 없이, 예약 증거금 대비 %)');
const single=S=>{const p={...normal,...R.recover};return S.map(w=>{const e=entryEvent(w,p,{}),r=e&&trade(e,p,{});return r?.filled?{w,net:100*r.net,n:r.filled,why:r.reason,at:r.entryAt}:null}).filter(Boolean)};
const cut=[[0,1.5],[1.5,2],[2,2.5],[2.5,3],[3,3.5],[3.5,4],[4,5],[5,7],[7,1e9]],mean=a=>a.reduce((x,y)=>x+y,0)/(a.length||1);
for(const [tag,S] of [['새 자료',fresh],['이미 본 자료',seen]]){const T=single(S);console.log(` ${tag}: 체결 ${T.length}`);for(const [a,b] of cut){const q=T.filter(t=>t.w.atrRaw>=a&&t.w.atrRaw<b);if(q.length)console.log(`   ${a}~${b>1e8?'':b}%`.padEnd(14),String(q.length).padStart(5)+'건',`평균 ${fx(mean(q.map(t=>t.net)),2)}`,`승률 ${(100*q.filter(t=>t.net>0).length/q.length).toFixed(1)}%`,`큰 손절 ${(100*q.filter(t=>/FINAL|STOP/.test(t.why)).length/q.length).toFixed(1)}%`,`가장 나쁜 ${Math.min(...q.map(t=>t.net)).toFixed(0)}`)}}
// (4) four-week blocks drawn again, (5) the same number of coin-days taken out at random
let sd=1;const rnd=()=>{sd=(sd*1664525+1013904223)%4294967296;return sd/4294967296},q=(a,p)=>a.sort((x,y)=>x-y)[Math.floor(p*(a.length-1))];
for(const [tag,S] of [['전체',all],['새 자료',fresh]]){const T=single(S),B=new Map();if(!T.length)continue;for(const t of T){const k=Math.floor(t.w.entryAt/(28*864e5));if(!B.has(k))B.set(k,[]);B.get(k).push(t)}
 const L=[...B.values()],d=[],hi=[];for(let i=0;i<4000;i++){let a=0,na=0,b=0,nb=0;for(let k=0;k<L.length;k++)for(const t of L[Math.floor(rnd()*L.length)])if(t.w.atrRaw>=3){a+=t.net;na++}else{b+=t.net;nb++}if(na&&nb){d.push(a/na-b/nb);hi.push(a/na)}}
 const A=T.filter(t=>t.w.atrRaw>=3),C=T.filter(t=>t.w.atrRaw<3),real=mean(A.map(t=>t.net))-mean(T.map(t=>t.net));
 console.log(`\n(4) ${tag}: 한 건 평균 3% 이상 ${fx(mean(A.map(t=>t.net)),2)} (${A.length}건), 미만 ${fx(mean(C.map(t=>t.net)),2)} (${C.length}건), 차이 ${fx(mean(A.map(t=>t.net))-mean(C.map(t=>t.net)),2)} | 다시 뽑기 5~95% ${fx(q(d,.05),2)}~${fx(q(d,.95),2)}, 차이가 0보다 큰 비율 ${(100*d.filter(x=>x>0).length/d.length).toFixed(1)}% | 3% 이상 평균의 5~95% ${fx(q(hi,.05),2)}~${fx(q(hi,.95),2)}`);
 const G=new Map();for(const t of T){const k=t.w.symbol+Math.floor((t.w.entryAt+324e5)/864e5);if(!G.has(k))G.set(k,[]);G.get(k).push(t)}const gs=[...G.values()];let as=0;for(let i=0;i<4000;i++){for(let k=gs.length-1;k>0;k--){const j=Math.floor(rnd()*(k+1));[gs[k],gs[j]]=[gs[j],gs[k]]}let s=0,n=0;for(const g of gs){if(n>=A.length)break;for(const t of g){s+=t.net;n++}}if(s/n-mean(T.map(t=>t.net))>=real)as++}
 console.log(`(5) ${tag}: 3% 이상만 남겨 한 건 평균이 ${fx(real,2)} 좋아짐. 아무 코인·날이나 같은 수만큼 남겼을 때 이만큼 좋아질 확률 ${(as/40).toFixed(1)}%`)}
// how the money comes in: many small gains and a few large losses
for(const [n,p] of Object.entries(R).slice(1,3)){const T=replay(all,p).trades,g=T.filter(t=>t.net>0),l=T.filter(t=>t.net<=0),sdv=Math.sqrt(mean(T.map(t=>t.net**2))-mean(T.map(t=>t.net))**2),m=mean(T.map(t=>t.net));console.log(`\n${n}: 이긴 거래 평균 ${fx(mean(g.map(t=>t.net)),2)}, 진 거래 평균 ${fx(mean(l.map(t=>t.net)),2)} (계좌 %), ${(T.length/Math.max(1,l.length)).toFixed(0)}건에 한 번 짐, 한 건 평균 ${fx(m,3)} 흔들림 ${sdv.toFixed(2)}, 우연과 가리는 데(2배) 필요한 거래 ${m>0?Math.ceil((2*sdv/m)**2):'—'}건, 많이 번 5일 빼면 ${fx(sum(T)-Object.values(T.reduce((o,t)=>{const k=Math.floor((t.exitAt+324e5)/864e5);o[k]=(o[k]||0)+t.net;return o},{})).sort((a,b)=>b-a).slice(0,5).reduce((a,b)=>a+b,0))}`)}
