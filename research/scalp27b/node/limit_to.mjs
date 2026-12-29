// Does Gate.io take limit and to together for one-minute candles, and which ones does it send? The uptrend ledger's correction asks that way for a trade that is hours or days old. GET only.
import {GateMarketData} from '../../../gateio_market.mjs';
const m=new GateMarketData({minIntervalMs:100,maxInFlight:2,timeoutMs:8000,bookCacheMs:0}),M=6e4,log=console.log;await m.loadContracts();
for(const [s,back] of [['BTCUSDT',1],['INITUSDT',1],['SOLUSDT',3],['BANKUSDT',5],['EDENUSDT',6],['FIGHTUSDT',6.9],['BTCUSDT',7.5]]){
 const from=Math.floor((Date.now()-back*864e5)/M)*M,end=from+400*M,want=Math.ceil((end-from)/M)+2;
 try{const l=await m.klines(s,'1m',want,{priority:false,to:end});let holes=0;for(let i=1;i<l.length;i++)if(l[i][0]-l[i-1][0]!==M)holes++;log(`LIMITTO ${s} ${back}일 전: 부탁 ${want}개, 받음 ${l.length}개, 첫 봉이 시작보다 ${(from-l[0][0])/M}분 앞, 끝 봉 ${(l.at(-1)[0]-end)/M}분, 빠진 분 ${holes}, 시작 봉 있음 ${l.some(r=>r[0]===from)}`)}catch(e){log(`LIMITTO ${s} ${back}일 전: 오류 ${e.code??e.message}`)}
}
