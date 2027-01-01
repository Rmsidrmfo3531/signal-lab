// Gate.io의 공개 5분봉 시가를 2026-12-27 00:00(한국 시각)부터 지금까지, 모든 USDT 계약에서 읽어 압축해 로그에 적습니다. 공개 조회만, 주문 없음.
// 가상 장부의 진입가를 과거 계산이 쓰는 진입가(신호 5분 뒤 봉의 시가)와 견주는 데 씁니다. 견주는 기준은 값을 보기 전에 따로 적었습니다.
import zlib from 'node:zlib';
const FROM=Date.UTC(2026,11,26,15)/1000,TO=Math.floor(Date.now()/3e5)*300,wait=ms=>new Promise(s=>setTimeout(s,ms));
const get=async u=>{for(let i=0;i<5;i++){try{const r=await fetch('https://api.gateio.ws/api/v4/futures/usdt/'+u);if(r.ok)return r.json();if(r.status===400||r.status===404)return null}catch{}await wait(2000*(i+1))}return null};
const C=(await get('contracts')).map(c=>c.name),out={},bad=[];let i=0;
await Promise.all([0,1,2,3,4].map(async()=>{while(i<C.length){const c=C[i++],o={};let ok=true;for(let f=FROM;f<TO;f+=1500*300){const r=await get(`candlesticks?contract=${c}&interval=5m&from=${f}&to=${Math.min(TO,f+1500*300-300)}`);if(!Array.isArray(r)){ok=false;continue}for(const x of r)o[x.t]=x.o;await wait(120)}if(!ok)bad.push(c);
 // 첫 봉부터 5분 간격으로, 없는 봉은 빈칸
 const t=Object.keys(o).map(Number).sort((a,b)=>a-b);if(t.length){const n=(t.at(-1)-t[0])/300+1;out[c]=[t[0],Array.from({length:n},(_,k)=>o[t[0]+300*k]??'').join(',')]}}}));
const z=zlib.brotliCompressSync(Buffer.from(JSON.stringify(out)),{params:{[zlib.constants.BROTLI_PARAM_QUALITY]:9,[zlib.constants.BROTLI_PARAM_LGWIN]:24}}).toString('base64');
console.log('계약',C.length,'읽음',Object.keys(out).length,'빠진 구간',bad.length,bad.join(' '),'글자',z.length);
for(let k=0;k<z.length;k+=8000)console.log('@@'+z.slice(k,k+8000));
