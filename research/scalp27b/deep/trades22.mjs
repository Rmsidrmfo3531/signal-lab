// What is in Gate.io's public monthly trade files of 2022, and which months are there at all? Looks only, decides nothing: the sixth question found
// no trades in the entry bar for most of 2022. Public files only.
import {gunzipSync} from 'node:zlib';
const G='https://gateio-public-data.s3.ap-northeast-1.amazonaws.com/',get=async u=>{for(let i=0;i<4;i++)try{const r=await fetch(u,{signal:AbortSignal.timeout(90000)});if(r.status===404||r.status===403)return null;if(r.ok)return Buffer.from(await r.arrayBuffer())}catch{}return null};
const months=[];for(let y=2021;y<=2026;y++)for(let m=1;m<=12;m++)months.push(`${y}${String(m).padStart(2,'0')}`);
async function list(kind,m){let n=0,b=0,tok='';for(;;){const x=String(await get(`${G}?list-type=2&prefix=${kind}/${m}/&max-keys=1000${tok?'&continuation-token='+encodeURIComponent(tok):''}`));const s=[...x.matchAll(/<Size>(\d+)</g)];n+=s.length;b+=s.reduce((q,v)=>q+ +v[1],0);tok=/<NextContinuationToken>([^<]+)</.exec(x)?.[1];if(!tok)return [n,Math.round(b/1e6)]}}
for(const m of months)if(m>='202110'&&m<='202303'||m>='202609'){const a=await list('futures_usdt/trades',m),b=await list('futures_usdt/candlesticks_5m',m);console.log('목록',m,'체결 파일',...a,'MB | 5분봉 파일',...b,'MB')}
for(const s of ['SUSHI_USDT','FIL_USDT','GMT_USDT','APE_USDT'])for(const m of ['202201','202202','202203','202204','202205','202206','202207','202208','202209','202210','202211','202212','202301','202302']){
 const z=await get(`${G}futures_usdt/trades/${m}/${s}-${m}.csv.gz`),k=await get(`${G}futures_usdt/candlesticks_5m/${m}/${s}-${m}.csv.gz`);if(!z){console.log(s,m,'파일 없음');continue}
 const t=gunzipSync(z).toString().trim().split('\n'),T=t.map(x=>+x.split(',')[0]).filter(Number.isFinite),d={};let lo=Infinity,hi=-Infinity;for(const x of T){if(x<lo)lo=x;if(x>hi)hi=x;const q=new Date(x*1000).getUTCDate();d[q]=(d[q]??0)+1}
 let bars=0,hit=0,vb=0;if(k){const B=new Set(T.map(x=>Math.floor(x/300)));for(const l of gunzipSync(k).toString().trim().split('\n')){const f=l.split(',').map(Number);if(f[1]>0){bars++;hit+=B.has(f[0]/300);vb+=f[1]}}}
 console.log(s,m,'줄',t.length,'처음',t[0],'| 끝',t.at(-1),'| 시각',lo>1e8&&lo<1e11?new Date(lo*1000).toISOString()+' ~ '+new Date(hi*1000).toISOString():`${lo} ~ ${hi}`,'| 날 수',Object.keys(d).length,'| 거래 있는 5분봉',bars,'중 체결이 있는 것',hit)}
const api=await get('https://api.gateio.ws/api/v4/futures/usdt/trades?contract=AKE_USDT&from=1794000000&to=1794000300&limit=5');console.log('공개 조회로 11월 체결',api?String(api).slice(0,300):'안 됨');
