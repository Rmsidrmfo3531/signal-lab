// node replay.mjs DIR: runs the paper ledger over December's candles as the server would, with an order book that has the open price and nothing else, and compares its trades with those of the study's calculator (sim.json).
import fs from 'node:fs';
import {FLOW_COLUMNS,PRICE_FIGURES,RANK_BAR as B,RANK_EPOCH as E,RANK_HOUR as H,flowFigures,priceFigures,rankBtc,rankCoin,rankPush,rankTime,rankTurnover} from './gate_rank.mjs';
import {GateRankPaper} from './gate_rank_paper.mjs';
const D=process.argv[2],M=JSON.parse(fs.readFileSync(D+'/meta.json','utf8')),sim=JSON.parse(fs.readFileSync(D+'/sim.json','utf8')),raw=(f,T)=>{const b=fs.readFileSync(D+'/'+f);return new T(b.buffer.slice(b.byteOffset,b.byteOffset+b.length))},FC=FLOW_COLUMNS.length;
const coins=M.coins.map(c=>{const t=raw(c.i+'.t',Int32Array),x=raw(c.i+'.x',Float32Array),from=Math.max(M.from_,c.h0),slots=new Map();for(let i=0;i<t.length;i++)slots.set(t[i],i);return {...c,t,x,slots,at:0,flow:c.b?raw(c.i+'.b',Float32Array):null,funding:c.f.reduce((m,[h,r])=>m.set(h,(m.get(h)??0)+r),new Map()),coin:rankCoin({from:c.h0,open:c.open,first:from,top:c.top??null,means:c.means??null,last:c.last??null})}}),btc=coins.find(c=>c.g==='BTC_USDT'),live=new Map();
const bar=(c,s)=>{const i=c.slots.get(s);return i===undefined?null:[c.x[i*5],c.x[i*5+1],c.x[i*5+2],c.x[i*5+3],c.x[i*5+4]]};
let clock=rankTime(M.rounds[0])-60_000;
const feed={coins:new Map(),ready:()=>true,listed:async()=>true,contract:n=>({name:n,quanto_multiplier:1}),
 async look(hour){
  for(const c of coins)while(c.coin.first+c.coin.count<Math.min(hour,c.h1)){const h=c.coin.first+c.coin.count;rankPush(c.coin,Array.from({length:12},(_,i)=>bar(c,h*12+i)))}
  const list=[];for(const c of coins){if(c.h1<hour)continue;const v=rankTurnover(c.coin,hour);if(v!==null)list.push([v,c])}list.sort((a,b)=>b[0]-a[0]||a[1].i-b[1].i);list.length=Math.min(list.length,M.top);const bl=rankBtc(btc.coin,hour);
  return {hour,ms:0,unread:0,why:[],seats:list.map(([turnover,c],seat)=>{live.set(c.g,c);const price=priceFigures(c.coin,hour,bl,c.funding);let flow=null;if(c.flow){const e=hour-M.flowFrom,a=Math.max(0,e-726);flow=flowFigures(c.flow.subarray(a*FC,e*FC),price[PRICE_FIGURES.indexOf('lvol')])}return {name:c.g,symbol:c.g,seat,turnover,price,flow,none:c.i===0,ageHours:hour-c.h0,close:c.coin.rows[(c.coin.count-1)*24+3],contract:{name:c.g,quanto_multiplier:1e-9,order_size_min:1}}})};
 },
 async book(n){const c=live.get(n),s=Math.floor((clock-E)/B);let b=bar(c,s),k=s;while(!b&&k>s-300)b=bar(c,--k);const o=k===s?b[0]:b[3];return {at:clock,bid:o,ask:o,mid:o,bids:[[o,1e30]],asks:[[o,1e30]]}},
 async bars(c,from,to){const m=new Map(),x=live.get(c.name);for(let s=Math.round((from-E)/B);s<Math.round((to-E)/B);s++){const b=bar(x,s);if(b)m.set(s,b)}return m},
 async fundingSince(n){return [...live.get(n).funding].filter(([h])=>rankTime(h)<=clock).map(([h,rate])=>({t:rankTime(h),rate}))}};
const P=new GateRankPaper({feed,model:JSON.parse(fs.readFileSync(D+'/gate_rank_check.json','utf8')),now:()=>clock,log:(...a)=>console.log(...a)});
// The ledger keeps only its newest trades in full: they are taken down as they are.
const all=new Map();for(clock=rankTime(M.rounds[0])+9000;clock<rankTime(M.nh);clock+=B){await P.tick();for(const t of P.state.trades)if(t.status==='CLOSED'&&t.entryAt!==undefined)all.set(t.id,{...t})}
const s=P.status(),why={RANK:'R',GONE:'U',STOP:'S',TP:'P'};console.log('ledger rounds',s.totals,s.error);
for(const b of s.books){
 const mine=new Map([...all.values()].filter(t=>t.book===b.key).map(t=>[`${t.name}|${t.dir}|${Math.floor((t.entryAt-E)/B)}`,t])),theirs=new Map(sim[b.key].map(t=>[`${t[0]}|${t[1]}|${t[2]}`,t]));let same=0,late=0,px=0,fd=0,sum=0,sumT=0;const odd=[];
 for(const [k,t] of theirs){const m=mine.get(k);if(!m){odd.push('빠짐 '+t.slice(0,5).join(' '));continue}
  const x=t[4]==='S'||t[4]==='P'?Math.round((m.exitAt-E)/B)-1:Math.floor((m.exitAt-E)/B);if(why[m.reason]!==t[4]||x!==t[3]){late++;odd.push(`다름 ${t.slice(0,5).join(' ')} ↔ ${x} ${m.reason}`);continue}
  same++;const a=m.dir*(m.exit/m.entry-1),c=t[1]*(t[6]/t[5]-1);px=Math.max(px,m.reason==='STOP'?0:Math.abs(a-c));fd=Math.max(fd,Math.abs(m.funding/m.usd-t[7]));sum+=a;sumT+=c}
 for(const k of mine.keys())if(!theirs.has(k))odd.push('더 있음 '+k+' '+mine.get(k).reason);
 console.log(`${b.label}: 연구 계산기 ${theirs.size}건, 가상 장부 ${mine.size}건, 들어간 때·나온 때·이유가 모두 같은 것 ${same}건, 다른 것 ${odd.length}건 | 같은 매매의 값 움직임 차이 최대 ${(1e4*px).toFixed(3)}bp, 펀딩 차이 최대 ${(1e4*fd).toFixed(3)}bp`);if(odd.length)console.log('   ',odd.slice(0,8).join(' · '));
}
