// The ten rules that the server's paper ledgers follow (gate_reversal_engine.mjs, ARMS), measured on the same signals as atr.mjs, apart for each part of the data.
// Nothing is chosen here: it says which of them, if any, holds up where it was not chosen. The worst trades are shown with their prices, so that a wrong bar would be seen.
// node ten.mjs DIR
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {fileURLToPath} from 'node:url';
import {ARMS} from '../../../gate_reversal_engine.mjs';
import {replay} from '../../gate_scalp/replay.mjs';
const DIR=process.argv[2],here=path.dirname(fileURLToPath(import.meta.url)),OLD=new Set(fs.readFileSync(here+'/survivors.txt','utf8').trim().split(' ')),qv=new Map(),W=[];
for(const f of fs.readdirSync(DIR).filter(f=>/^sig\d+\.jsonl$/.test(f)).sort())for await(const l of readline.createInterface({input:fs.createReadStream(DIR+'/'+f)})){const r=JSON.parse(l);if(r.coin){const b=Buffer.from(r.qv,'base64');qv.set(r.coin,new Int32Array(b.buffer.slice(b.byteOffset,b.byteOffset+b.length)))}else W.push(r)}
const N=[...qv.values()][0].length,names=[...qv.keys()],kst=t=>new Date(t+324e5).toISOString();
const rankOf=set=>{const L=names.filter(n=>!set||set.has(n)),R=new Map(L.map(n=>[n,new Uint16Array(N)]));for(let s=0;s<N;s++)L.filter(n=>qv.get(n)[s]>0).sort((a,b)=>qv.get(b)[s]-qv.get(a)[s]).forEach((n,i)=>{R.get(n)[s]=i+1});return R};
for(const w of W)w.year=kst(w.entryAt).slice(0,7)==='2026-12'?'26-12월':kst(w.entryAt).slice(0,4);
const pick=set=>{const R=rankOf(set);return W.filter(w=>(!set||set.has(w.symbol))&&(r=>r>0&&r<=120)(R.get(w.symbol)?.[w.slot]??0))},all=pick(null),old=pick(OLD);
const P={'이미 본 자료 (남은 516개, 2023~26-11)':old.filter(w=>w.year>='2023'&&w.year!=='26-12월'),'2021~22 (전 코인)':all.filter(w=>w.year<'2023'),'2021~22 (남은 516개만)':old.filter(w=>w.year<'2023'),'사라진 코인 (2023~26-11)':all.filter(w=>w.year>='2023'&&w.year!=='26-12월'&&!OLD.has(w.symbol)),'2026-12-01~26':all.filter(w=>w.year==='26-12월'),'전부 (전 코인, 2021-02~26-12-26)':all};
const fx=(v,k=1)=>(v>=0?'+':'')+v.toFixed(k),sum=a=>a.reduce((x,t)=>x+t.net,0),out={};
for(const [tag,S] of Object.entries(P)){console.log(`\n==== ${tag}: 신호 ${S.length}`);for(const [id,arm] of Object.entries(ARMS)){const r=replay(S,arm),s=r.summary,h=replay(S,arm,{costs:{tradeThrough:10,extra:10}}).summary;(out[id]??={})[tag]=r;console.log(`  ${id.padEnd(12)} ${String(s.n).padStart(5)}건 승률 ${(s.wr??0).toFixed(1)}% 합 ${fx(s.net).padStart(7)}% 한 건 ${fx(s.avg??0,3)} PF ${(s.pf??0).toFixed(2)} 낙폭 ${s.mdd.toFixed(1)} 최악 ${s.worst.toFixed(1)} 큰 손절 ${s.stops} | 체결 나쁘게 ${fx(h.net)}%`)}}
const by=new Map(all.map(w=>[w.symbol+w.entryAt,w])),line=t=>{const w=by.get(t.symbol+t.signalAt),B=w?.bars??[],b0=w?.entry;return `   ${kst(t.signalAt).slice(0,16)} ${t.symbol} ${t.direction} ${fx(t.net,2)}% ${t.reason} ${t.filled}단계 배율 ${t.lev} ATR ${w?.atrRaw?.toFixed(2)} BTC ${w?.btc?.trend} | 신호가 대비 30분마다 ${[0,6,12,18,24,30,36,48,60].map(i=>B[i]?fx(100*(B[i][4]/b0-1),1):'—').join(' ')} | 6시간 안 최고 ${fx(100*(Math.max(...B.slice(0,78).map(x=>x[2]))/b0-1),1)} 최저 ${fx(100*(Math.min(...B.slice(0,78).map(x=>x[3]))/b0-1),1)}${OLD.has(t.symbol)?'':' (지금 없는 코인)'}`};
for(const tag of ['2021~22 (전 코인)','사라진 코인 (2023~26-11)','2026-12-01~26']){console.log(`\n== recover, ${tag}: 가장 나쁜 10건`);for(const t of out.recover[tag].trades.slice().sort((a,b)=>a.net-b.net).slice(0,10))console.log(line(t))}
{const T=out.recover['2026-12-01~26'].trades,D={};for(const t of T){const k=kst(t.exitAt).slice(5,10);(D[k]??=[]).push(t.net)}console.log('\n== recover, 12월 하루씩: '+Object.entries(D).sort().map(([d,a])=>`${d} ${fx(a.reduce((x,y)=>x+y,0))}(${a.length})`).join(' '))}
{const T=out.recover['전부 (전 코인, 2021-02~26-12-26)'].trades,run=[];let k=0;for(const t of T.sort((a,b)=>a.exitAt-b.exitAt)){if(t.net>0)k++;else{run.push(k);k=0}}run.push(k);const n=T.length,w=T.filter(t=>t.net>0).length/n;let c=0;for(let i=0;i+23<=n;i++)if(T.slice(i,i+23).every(t=>t.net>0))c++;console.log(`\n== 23번 잇따라 이기는 일: 거래 ${n}건 승률 ${(100*w).toFixed(1)}%, 아무 때나 23건을 이어 보면 모두 이긴 경우 ${(100*c/(n-22)).toFixed(1)}%, 가장 긴 연승 ${Math.max(...run)}`)}
