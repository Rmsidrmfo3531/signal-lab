import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';
import {FLOW_FIGURES,PRICE_FIGURES,RANK_BAR as B,RANK_EPOCH as E,RANK_HOUR as H,flowFigures,priceFigures,rankBtc,rankCoin,rankHour,rankPush,rankTime} from './gate_rank.mjs';
import {GateRankFeed} from './gate_rank_feed.mjs';import {FakeVenue} from './fake_venue.mjs';
let clock=Date.UTC(2027,0,20,6)+9000;const start=Date.UTC(2026,11,5),V=new FakeVenue({coins:125,start,end:Date.UTC(2027,1,1),now:()=>clock,born:i=>i===120?24*40:i===121?24*20:0});
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rank-'));const hour=rankHour(clock);
// What the study would have known of every coin on 2026-12-26 24:00
const at=rankHour(Date.UTC(2026,11,27)),starts={at,coins:{}};
const plain=(i,upTo)=>{const from=Math.floor((V.bornAt(i)-E)/H);let c=null;for(let h=from;h<upTo;h++){const bars=Array.from({length:12},(_,k)=>{const b=V.bar(i,h*12+k);return b?[b[0],b[1],b[2],b[3],b[4]*b[3]*V.mult(i)]:null});c??=rankCoin({from,open:bars.find(Boolean)[0]});rankPush(c,bars)}return c};
for(let i=0;i<V.n;i++){if(V.bornAt(i)>=rankTime(at-24))continue;const c=plain(i,at),r=c.rows.subarray((c.count-1)*24,c.count*24);starts.coins[V.name(i)]=[c.from,c.open,r[19],r[20],r[21],r[22],r[23]]}
const feed=new GateRankFeed({read:V.read,binance:V.binance,starts,directory:dir,now:()=>clock,log:(...a)=>console.log(...a),sleep:async()=>{}});
let t=performance.now(),x=await feed.look(hour);console.log('첫 조회: 자리',x.seats.length,'못 읽음',x.unread,x.why,'호출',V.calls.length,Math.round(performance.now()-t)+'ms');
const compare=(x,hour,label)=>{
 const btc=plain(0,hour),bl=rankBtc(btc,hour);let worst=[0,''],wf=[0,''],twins=0,blank=0;
 for(const s of x.seats){
  const i=V.index(s.name),c=plain(i,hour),fund=new Map();for(let h=hour-745;h<=hour;h++)if((h*H+E)%(V.interval(i)*H)===0&&rankTime(h)>=V.bornAt(i))fund.set(h,V.rate(i,rankTime(h)));
  const want=priceFigures(c,hour,bl,fund);want.forEach((v,k)=>{const g=s.price[k];if((v!==v)!==(g!==g))throw Error(s.name+' '+PRICE_FIGURES[k]+' '+v+' '+g);const d=Math.abs(v-g)/Math.max(Math.abs(v),1e-3);if(d>worst[0])worst=[d,s.name+' '+PRICE_FIGURES[k]+' '+v+' '+g]});
  if(V.twin(i)){twins++;assert.equal(s.twin,V.twin(i));if(!s.flow)throw Error('no flow '+s.name);s.flow.forEach((v,k)=>{if(v!==v)blank++})}else assert.equal(s.flow,null);
 }
 console.log(label,'자리',x.seats.length,'짝',twins,'가장 큰 상대 차이',worst,'바이낸스 빈칸',blank);
};
compare(x,hour,'처음');
const calls=V.calls.length;clock+=4*H;t=performance.now();const y=await feed.look(hour+4,clock+5*60e3);console.log('다음 조회 호출',V.calls.length-calls,'못 읽음',y.unread,y.why,Math.round(performance.now()-t)+'ms');compare(y,hour+4,'4시간 뒤');
// a restart reads the file, and the next look is the same as that of a store that never stopped
const again=new GateRankFeed({read:V.read,binance:V.binance,starts,directory:dir,now:()=>clock,log:(...a)=>console.log(...a),sleep:async()=>{}});console.log('파일',fs.statSync(path.join(dir,'gate-rank-hours.bin')).size,'코인',again.coins.size,again.loadError);
clock+=4*H;const z1=await feed.look(hour+8,clock+5*60e3),z2=await again.look(hour+8,clock+5*60e3);assert.deepEqual(z1.seats.map(s=>[s.name,...s.price,...(s.flow??[])]),z2.seats.map(s=>[s.name,...s.price,...(s.flow??[])]));console.log('재시작 뒤 같음',z2.seats.length);
// flows made in one go against flows made hour by hour from the five minutes that were out
const w=z1.seats.find(s=>s.twin&&s.name!=='BTC_USDT');console.log(w.name,FLOW_FIGURES.map((k,i)=>k+' '+w.flow[i].toFixed(4)).join(' ').slice(0,400));
