// node live2.mjs: the ledger's Gate.io reads right now, on the real public addresses, with the coins' own starting points (starts.json). One feed looks four hours back and then goes on to this
// hour, as a server that has been running does; another reads everything anew. Both have to say the same. GET only.
import fs from 'node:fs';
import path from 'node:path';
import {GateRankFeed,gatePublicReader} from './gate_rank_feed.mjs';
import {PRICE_FIGURES,rankHour,rankTime} from './gate_rank.mjs';
const here=path.dirname(new URL(import.meta.url).pathname),starts=JSON.parse(fs.readFileSync(here+'/starts.json','utf8')),binance=async p=>{if(p.includes('exchangeInfo'))return {symbols:[{symbol:'NOTHINGUSDT',status:'TRADING',contractType:'PERPETUAL'}]};throw Error('NOT_ASKED')};
const H=rankHour(Date.now()-120_000);let at=0,n=0;const raw=gatePublicReader(),make=()=>new GateRankFeed({read:(p,q)=>{n++;return raw(p,q)},binance,starts,now:()=>at,log:(...a)=>console.log(...a)});
const look=async(f,h,t)=>{at=rankTime(h)+10_000;n=0;const s=Date.now();let x;try{x=await f.look(h)}catch(e){x=e.result;console.log(t,e.message)}console.log(`${t}: 읽은 코인 ${x?.asked}, 자리 ${x?.seats.length}, 못 읽은 것 ${x?.unread}, 실패 ${JSON.stringify(x?.failed)} ${JSON.stringify(x?.why)}, 조회 ${n}번, ${((Date.now()-s)/1000).toFixed(0)}초`);return x};
const a=make();await look(a,H-4,'네 시간 전부터');const x=await look(a,H,'이어서 네 시간 뒤'),y=await look(make(),H,'처음부터 새로');
const by=new Map(y.seats.map(s=>[s.name,s]));let cells=0,odd=0,big=0,where='';for(const s of x.seats){const o=by.get(s.name);if(!o){console.log('이어 읽은 쪽에만',s.name);continue}if(o.seat!==s.seat)console.log('자리가 다름',s.name,s.seat,o.seat);s.price.forEach((v,i)=>{cells++;const w=o.price[i],d=Number.isNaN(v)&&Number.isNaN(w)?0:Math.abs(v-w)/(1e-9+Math.abs(w));if(!(d<=1e-5)){odd++;if(!(d<=big)){big=d;where=s.name+' '+PRICE_FIGURES[i]+' '+v+' '+w}}})}
console.log(`이어 읽은 것과 새로 읽은 것: 자리 ${x.seats.length} / ${y.seats.length}, 숫자 ${cells}칸 가운데 다른 것 ${odd} (가장 큰 것 ${big} ${where})`);
const age=y.seats.filter(s=>!starts.coins[s.name]);console.log('연구에 없던 코인 가운데 자리에 든 것',age.map(s=>`${s.name} ${s.seat+1}위 상장 ${(s.ageHours/24).toFixed(0)}일`).join(', ')||'없음');console.log('새로 상장 30일 안',y.seats.filter(s=>s.ageHours<720).map(s=>s.name).join(', ')||'없음','| 바깥 거래대금 배수(7일/30일) 3배 이상',y.seats.filter(s=>s.grew>=3).map(s=>`${s.name} ${s.grew.toFixed(1)}`).join(', ')||'없음');
