// node round.mjs HOUR: a round of the paper ledger looked at from outside. What a fresh reading of Gate.io says of that hour (seats, turnover, age, growth, close, price figures), and what was traded in
// the minutes in which the paper orders were filled. One JSON line a coin, compared elsewhere with what the server wrote down. GET only.
import fs from 'node:fs';
import path from 'node:path';
import {GateRankFeed,gatePublicReader} from './gate_rank_feed.mjs';
import {rankTime} from './gate_rank.mjs';
const here=path.dirname(new URL(import.meta.url).pathname),starts=JSON.parse(fs.readFileSync(here+'/starts.json','utf8')),H=Number(process.argv[2]),raw=gatePublicReader({minIntervalMs:80,maxInFlight:4});
const binance=async p=>{if(p.includes('exchangeInfo'))return {symbols:[{symbol:'NOTHINGUSDT',status:'TRADING',contractType:'PERPETUAL'}]};throw Error('NOT_ASKED')};
const f=new GateRankFeed({read:raw,binance,starts,now:()=>rankTime(H)+20_000,log:(...a)=>console.log(...a)});let x;const s=Date.now();try{x=await f.look(H)}catch(e){x=e.result;console.log('look',e.message)}
console.log(`ROUND ${H} seats ${x?.seats.length} unread ${x?.unread} ${JSON.stringify(x?.why)} ${((Date.now()-s)/1000).toFixed(0)}s`);
const T=rankTime(H)/1000,num=v=>Number.isFinite(v)?Number(v.toPrecision(9)):null;
for(const c of x.seats){
 let m=[];try{m=(await raw('/candlesticks',{contract:c.name,interval:'1m',from:T+240,to:T+420})).map(k=>[Number(k.t)-T,Number(k.o),Number(k.h),Number(k.l),Number(k.c),Number(k.v)])}catch(e){m=String(e.message)}
 console.log('SEAT '+JSON.stringify([c.name,c.seat,num(c.turnover),c.ageHours,num(c.grew),num(c.close),m,c.price?[...c.price].map(num):null]));
}
