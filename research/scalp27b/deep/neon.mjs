// Round 1, Neon's five survivors of 130 levers (msg 20261231-2302-Ne-scalp-tail-study), on the data that none of them was chosen with. Written before it was looked at.
//   They were found on the 516 coins that are left, 2023~2026-11. The same yardstick as in atr.mjs and RULES.md: a rule is held up only if (1) its sum on the new data
//   (2021-02~2022, coins gone since, 2026-12-01~26) is above 0 and (2) stays above 0 there with 10 bp through and 10 bp more a fill. Nothing is chosen here.
//   The rule on 24-hour funding (fnd500) cannot be told from these signals: they carry no funding. LONG alone is shown because Neon found nearly all the gain there.
// node neon.mjs DIR
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {fileURLToPath} from 'node:url';
import {finalists} from '../../gate_scalp/candidates.mjs';
import {replay} from './replay_m.mjs';
const DIR=process.argv[2],here=path.dirname(fileURLToPath(import.meta.url)),OLD=new Set(fs.readFileSync(here+'/survivors.txt','utf8').trim().split(' ')),qv=new Map(),W=[];
for(const f of fs.readdirSync(DIR).filter(f=>/^sig\d+\.jsonl$/.test(f)).sort())for await(const l of readline.createInterface({input:fs.createReadStream(DIR+'/'+f)})){const r=JSON.parse(l);if(r.coin){const b=Buffer.from(r.qv,'base64');qv.set(r.coin,new Int32Array(b.buffer.slice(b.byteOffset,b.byteOffset+b.length)))}else W.push(r)}
const N=[...qv.values()][0].length,names=[...qv.keys()],kst=t=>new Date(t+324e5).toISOString();
const rankOf=set=>{const L=names.filter(n=>!set||set.has(n)),R=new Map(L.map(n=>[n,new Uint16Array(N)]));for(let s=0;s<N;s++)L.filter(n=>qv.get(n)[s]>0).sort((a,b)=>qv.get(b)[s]-qv.get(a)[s]).forEach((n,i)=>{R.get(n)[s]=i+1});return R};
for(const w of W)w.year=kst(w.entryAt).slice(0,7)==='2026-12'?'26-12월':kst(w.entryAt).slice(0,4);
const pick=set=>{const R=rankOf(set);return W.filter(w=>(!set||set.has(w.symbol))&&(r=>r>0&&r<=120)(R.get(w.symbol)?.[w.slot]??0))},all=pick(null),old=pick(OLD);
const base=finalists.recover.filter,ok=w=>base(w)&&w.atrRaw!=null&&w.atrRaw>=3,A={...finalists.recover,filter:ok},t13=(_,n)=>n===1?1.3:3;
const R={'REC_atr3':A,'+ symStop1':{...A,symStop:true},'+ tp1 1.30':{...A,target:t13},'+ symStop1 + tp1 1.30 (C5)':{...A,symStop:true,target:t13},'+ 숏은 급변 6% 이상':{...A,shortMove:6},'롱만':{...A,filter:w=>ok(w)&&w.d>0},'숏만':{...A,filter:w=>ok(w)&&w.d<0}};
const P={'본 자료 (남은 516개, 2023~26-11)':old.filter(w=>w.year>='2023'&&w.year!=='26-12월'),'새 자료 전체':all.filter(w=>w.year<'2023'||w.year==='26-12월'||!OLD.has(w.symbol)),'  2021-02~2022':all.filter(w=>w.year<'2023'),'  사라진 코인 2023~26-11':all.filter(w=>w.year>='2023'&&w.year!=='26-12월'&&!OLD.has(w.symbol)),'  2026-12-01~26':all.filter(w=>w.year==='26-12월'),'전부':all};
const fx=(v,k=1)=>(v>=0?'+':'')+v.toFixed(k);
for(const [tag,S] of Object.entries(P)){console.log(`==== ${tag}: 신호 ${S.length}`);for(const [n,p] of Object.entries(R)){const r=replay(S,p),s=r.summary,h=replay(S,p,{costs:{tradeThrough:10,extra:10}}).summary;console.log(`  ${n.padEnd(28)} ${String(s.n).padStart(5)}건 승률 ${(s.wr??0).toFixed(1)}% 합 ${fx(s.net).padStart(7)}% PF ${(s.pf??0).toFixed(2)} 낙폭 ${s.mdd.toFixed(1)} 최악일 ${s.worstDay.toFixed(1)} 큰 손절 ${s.stops} | 체결 나쁘게 ${fx(h.net)}%`)}}
