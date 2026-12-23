// 처진 알트 숏의 실계좌 코드(gate_weak_live.mjs)를 과거 4시간봉에 그대로 돌립니다. 주문은 가짜 거래소로만 나갑니다.
// 자료: signal-lab-reports `scalp-gate/slow-study/gate_4h_<연도>.csv.gz` (symbol,t,open,high,low,close,volume_usd,funding)
// 실행: node --max-old-space-size=6000 research/weak_replay.mjs <slow-study 폴더> [시작 연도] [끝 연도] [봉 수]
// 가정: 봉 시작 가격에 체결, 미끄러짐 상위 20위 0.05% · 100위 0.10% · 그 밖 0.20% (손절은 2배), 수수료 0.05%, 1배 크기, 복리 없음, 손실 한도 없음
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import zlib from 'node:zlib';
import {GateWeakLive,WEAK_LOOK_AFTER} from '../gate_weak_live.mjs';
import {WEAK_BAR as BAR} from '../gate_weak.mjs';
const [dir,y0='2025',y1='2026',limit='0']=process.argv.slice(2),CAP=1_000_000,HOUR=3_600_000;
if(!dir)throw Error('slow-study 폴더를 적어 주세요');
const by=new Map();
for(let y=Number(y0)-1;y<=Number(y1);y++){
 const f=['','_sealed'].map(x=>`${dir}/gate_4h_${y}${x}.csv.gz`).find(f=>fs.existsSync(f));if(!f)continue;
 const text=zlib.gunzipSync(fs.readFileSync(f)).toString();let at=text.indexOf('\n')+1;
 while(at<text.length){let end=text.indexOf('\n',at);if(end<0)end=text.length;const x=text.slice(at,end).split(',');at=end+1;if(x.length<7||Number(x[1])<Date.UTC(Number(y0)-1,9,15))continue;
  let a=by.get(x[0]);if(!a)by.set(x[0],a=new Map());a.set(+x[1],[+x[1],+x[2],+x[3],+x[4],+x[5],1,+x[1]+BAR-1,x[6]===''?NaN:+x[6],+x[7]||0])}
}
const names=[...by.keys()],symOf=n=>n.replace('_',''),nameOf=s=>s.replace(/USDT$/,'_USDT');
const mult=new Map(),tick=new Map();
for(const n of names){const c=[...by.get(n).values()].map(r=>r[4]);mult.set(n,10**-Math.round(Math.log10(c[0])));tick.set(n,(10**(Math.floor(Math.log10(Math.min(...c)))-5)).toFixed(20).replace(/0+$/,''))}
let bar=Date.UTC(Number(y0),0,1),now=bar+HOUR,seq=1,phase=1;const start=bar,end=Math.min(Date.UTC(Number(y1)+1,0,1),Math.max(...[...by.get('BTC_USDT').keys()]));
const last=new Map(),px=(n,k=phase)=>by.get(n).get(bar)?.[k]??last.get(n)*1.01;
const pos=new Map(),trig=new Map(),orders=new Map();let income=[],rankOf=new Map(),live=[],rows=[],contracts=new Map(),cash=0,btcFills=0,fills=0;
const slip=n=>{const r=rankOf.get(n)??200;return (n==='BTC_USDT'||r<20?5:r<100?10:20)/1e4};
const book=(n,signed,fill)=>{const v=signed*mult.get(n)*fill;cash-=v+Math.abs(v)*.0005;fills++;if(n==='BTC_USDT')btcFills++};
const equity=()=>{let v=cash;for(const [k,q] of pos)if(q>0){const [n,s]=k.split('|');v+=Number(s)*q*mult.get(n)*px(n)}return v};
const http=(code,m)=>Object.assign(Error(m),{code}),side=s=>({leverage:'0',cross_leverage_limit:'10',mode:s>0?'dual_long':'dual_short'});
const trade={
 account:async()=>({total:String(CAP),available:String(CAP),position_mode:'dual',in_dual_mode:true}),
 positions:async()=>[...pos].filter(([,q])=>q>0).map(([k,q])=>{const [contract,s]=k.split('|');return {contract,size:Number(s)*q,mark_price:String(px(contract)),...side(Number(s))}}),
 dualPositions:async n=>[1,-1].map(s=>({contract:n,size:s*(pos.get(n+'|'+s)??0),mark_price:String(px(n)),...side(s)})),
 openOrders:async()=>[],myTrades:async()=>[],openTriggers:async n=>[...trig.values()].filter(t=>t.status==='open'&&(!n||t.initial.contract===n)),
 placeOrder:async(b,{beforeSend}={})=>{
  const stop=beforeSend?.();if(stop)throw Object.assign(Error(stop),{code:'ENTRY_NOT_SENT'});
  const s=Math.sign(b.reduce_only?-b.size:b.size),k=b.contract+'|'+s,have=pos.get(k)??0,n=Math.min(Math.abs(b.size),b.reduce_only?have:Infinity);
  if(!n)throw http('HTTP_400','POSITION_EMPTY');
  const fill=px(b.contract)*(1+Math.sign(b.size)*slip(b.contract)),o={id:String(seq++),contract:b.contract,size:b.size,left:b.size-Math.sign(b.size)*n,text:b.text,status:'finished',finish_as:'ioc',fill_price:String(fill),tkfr:'0.0005'};
  book(b.contract,Math.sign(b.size)*n,fill);pos.set(k,have+(b.reduce_only?-n:n));orders.set(o.id,o);return o},
 getOrder:async id=>{const o=orders.get(String(id));if(!o)throw http('HTTP_404','ORDER_NOT_FOUND');return o},cancelOrder:async()=>{throw http('HTTP_404','ORDER_NOT_FOUND')},setDualCrossLeverage:async()=>[side(1),side(-1)],
 placeTrigger:async b=>{const t={id:String(seq++),status:'open',...structuredClone(b)};trig.set(t.id,t);return {id:t.id}},getTrigger:async id=>{const t=trig.get(String(id));if(!t)throw http('HTTP_404','AUTO_ORDER_NOT_FOUND');return t},
 cancelTrigger:async id=>{const t=trig.get(String(id));if(t?.status!=='open')throw http('HTTP_404','AUTO_ORDER_NOT_FOUND');trig.delete(t.id);return t}};
function open(){
 live=names.filter(n=>by.get(n).has(bar));
 rows=live.map(n=>{const a=by.get(n);let v=0;for(let i=1;i<=6;i++)v+=a.get(bar-i*BAR)?.[7]||0;return {contract:n,mark_price:String(a.get(bar)[1]),volume_24h_quote:String(v)}});
 contracts=new Map(live.map(n=>[symOf(n),{symbol:symOf(n),tradable:true,tradfi:false,contractSizeBase:String(mult.get(n)),contractStep:'1',minContracts:1,tickSize:tick.get(n),raw:{leverage_max:'50'}}]));
 if(bar%86_400_000===0||!rankOf.size)rankOf=new Map(live.map(n=>{const a=by.get(n);let v=0,m=0;for(let i=1;i<=42;i++){const q=a.get(bar-i*BAR)?.[7];if(Number.isFinite(q)){v+=q;m++}}return [n,m?v/m:0]}).sort((a,b)=>b[1]-a[1]).map(([n],i)=>[n,i]));
}
const run=new GateWeakLive({directory:fs.mkdtempSync(path.join(os.tmpdir(),'weak-replay-')),trade,contracts:async()=>contracts,tickers:async()=>rows,now:()=>now,sleep:async ms=>{now+=ms},
 klines:async(s,n)=>{const a=by.get(nameOf(s)),out=[];for(let i=n-1;i>=0;i--){const r=a?.get(bar-i*BAR);if(r)out.push(r)}return out},income:async(a,b)=>income.filter(x=>x.time>=a&&x.time<=b)});
open();await run.arm({scale:1,confirm:'GATE_WEAK_ARM'});
const curve=[],year={};let off=0,errors=new Map(),before=0;
for(let k=0;bar+BAR<=end&&(!Number(limit)||k<Number(limit));k++){
 for(const n of live)last.set(n,by.get(n).get(bar)[4]);
 bar+=BAR;phase=1;now=bar;open();income=income.filter(x=>x.time>bar-3*86_400_000);
 for(const [key,q] of pos)if(q>0){const [n,s]=key.split('|'),fr=by.get(n).get(bar)?.[8];if(fr){const v=-Number(s)*fr*q*mult.get(n)*px(n);cash+=v;income.push({symbol:n.replace('_','-'),incomeType:'FUNDING_FEE',income:String(v),time:bar})}}
 const tickAt=async t=>{now=Math.max(now,bar+t);if(!await run.tick())errors.set(run.lastError,(errors.get(run.lastError)??0)+1)};
 await tickAt(5000);await tickAt(WEAK_LOOK_AFTER+5000);for(let i=0;i<4&&(run.state.lastBar!==bar||run.state.sent.length);i++)await tickAt(now-bar+31_000);
 for(const t of [...trig.values()]){
  if(t.status!=='open'){trig.delete(t.id);continue}
  const n=t.initial.contract,r=by.get(n).get(bar),X=Number(t.trigger.price);if(!r||!(r[2]>=X))continue;
  const have=pos.get(n+'|-1')??0,q=Math.min(have,t.initial.size),fill=Math.max(r[1],X)*(1+2*slip(n)),o={id:String(seq++),contract:n,size:t.initial.size,left:t.initial.size-q,status:'finished',fill_price:String(fill),tkfr:'0.0005'};
  orders.set(o.id,o);book(n,q,fill);pos.set(n+'|-1',have-q);Object.assign(t,{status:'finished',finish_as:'succeeded',trade_id:o.id});
 }
 phase=4;for(let i=0;i<3;i++)await tickAt(3*HOUR+i*9000);
 const s=run.status();off=Math.max(off,Math.abs(equity()-s.stats.net-s.openNetUSD));
 // 연구에는 손실 한도가 없습니다: 매 봉 새로 셉니다.
 run.state.realizedSinceArm=0;run.state.openAtArm=s.openNetUSD;
 const y=new Date(bar).getUTCFullYear();year[y]=equity()/CAP;curve.push(equity()/CAP);if(orders.size>5000)for(const id of [...orders.keys()].slice(0,4000))orders.delete(id);
}
let peak=0,dd=0;for(const x of curve){peak=Math.max(peak,x);dd=Math.max(dd,peak-x)}
const s=run.status().stats,p=x=>(100*x).toFixed(1)+'%';
console.log(`${new Date(start).toISOString().slice(0,10)} ~ ${new Date(bar).toISOString().slice(0,16)} · 합계 ${p(curve.at(-1))} · 최대 낙폭 ${p(dd)} · 숏 ${s.trades}건 승률 ${s.winPct?.toFixed(1)}% · 숏 ${p(s.shortNet/CAP)} BTC ${p(s.btcNet/CAP)} · 펀딩 ${p(s.funding/CAP)} 수수료 ${p(s.fees/CAP)}`);
console.log('해마다',Object.entries(year).map(([y,v])=>{const d=v-before;before=v;return `${y} ${p(d)}`}).join(' · '),`· 체결 ${fills}번(BTC ${btcFills}) · 스스로 적은 손익과 현금 장부의 최대 차이 ${(100*off/CAP).toFixed(4)}%p · 오류 ${[...errors].map(x=>x.join(' ')).join(', ')||'없음'}`);
