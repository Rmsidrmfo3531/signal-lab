// A made-up Gate.io and Binance for the tests of the paper ledger: the same public answers, from a price that any five minutes can be asked for. Nothing here reaches a network.
import {RANK_BAR as B,RANK_EPOCH as E,RANK_HOUR as H} from '../../gate_rank.mjs';
const hash=(a,b)=>{let x=(a*374761393+b*668265263)|0;x=Math.imul(x^(x>>>13),1274126177);x^=x>>>16;return (x>>>0)/4294967296};
export class FakeVenue{
 /** coins: how many. from: the first 5m slot of prices. age(i): hours before `from`+… a coin began, see born. */
 constructor({coins=130,start,end,now,born=()=>0,money=i=>3e6/(1+i/20),interval=i=>i%3?8:4}){
  Object.assign(this,{n:coins,s0:Math.floor((start-E)/B),s1:Math.floor((end-E)/B),now,born,interval});this.calls=[];this.fail=()=>null;/** Coins the venue has taken off its list. */this.gone=new Set();/** Index -> when a coin says it was listed, where that is not when its prices began. */this.launch=new Map();this.p=[];this.v=[];
  for(let i=0;i<coins;i++){
   const N=this.s1-this.s0,c=new Float64Array(N+1),v=new Float64Array(N);let x=Math.log(1+i*3.7);c[0]=x;
   for(let k=0;k<N;k++){const u=hash(i+1,k)+hash(i+77,k)+hash(i+991,k)-1.5;x+=u*(.0018+.0001*(i%17));c[k+1]=x;v[k]=money(i)/288*(.3+1.4*hash(i+5,k))}
   this.p.push(c);this.v.push(v);
  }
 }
 name(i){return i?`C${i}_USDT`:'BTC_USDT'}
 index(name){return name==='BTC_USDT'?0:Number(name.slice(1,-5))}
 mult(i){return i%4===1?10:i%4===2?.01:1}
 /** One 5m candle [open, high, low, close, contracts] or null before the coin began. */
 bar(i,s){
  const k=s-this.s0;if(k<0||k>=this.s1-this.s0||s*B+E<this.bornAt(i))return null;const o=Math.exp(this.p[i][k]),c=Math.exp(this.p[i][k+1]),h=Math.max(o,c)*(1+.0004*hash(i+3,k)),l=Math.min(o,c)*(1-.0004*hash(i+9,k)),f=this.shock?.(i,s)??1;
  return [o*f,h*f,l*f,c*f,Math.round(this.v[i][k]/(c*this.mult(i)))];
 }
 bornAt(i){return E+this.s0*B+this.born(i)*H}
 price(i,t){const s=Math.floor((t-E)/B),b=this.bar(i,s)??this.bar(i,s-1);return b?.[0]??null}
 candles(i,step,from,to){
  // As the venue does: the last candle is cut off at `to`.
  const m=step/B,o=[];for(let t=Math.ceil(from/step)*step;t<=Math.min(to,this.now());t+=step){let r=null,v=0;for(let k=0;k<m;k++){const s=(t-E)/B+k;if(s*B+E>=Math.max(to,t+1)||s*B+E>this.now())break;const b=this.bar(i,s);if(!b)continue;r=r?[r[0],Math.max(r[1],b[1]),Math.min(r[2],b[2]),b[3]]:[...b.slice(0,4)];v+=b[4]}if(r)o.push({t:t/1000,o:String(r[0]),h:String(r[1]),l:String(r[2]),c:String(r[3]),v,sum:String(v*this.mult(i)*r[3])})}
  return o;
 }
 /** Gate.io's public futures. */
 read=async(path,q={})=>{
  this.calls.push([path,q]);const bad=this.fail(path,q)??(this.gone.has(q.contract)?'HTTP_400':null);if(bad)throw Error(bad);const now=this.now(),i=q.contract?this.index(q.contract):0;
  if(path==='/contracts')return Array.from({length:this.n},(_,k)=>k).filter(k=>this.bornAt(k)<=now&&!this.gone.has(this.name(k))).map(k=>{const iv=this.interval(k)*3600;return {name:this.name(k),contract_type:'',status:'trading',type:'direct',in_delisting:false,quanto_multiplier:String(this.mult(k)),order_size_min:1,enable_decimal:false,launch_time:(this.launch.get(k)??this.bornAt(k))/1000,create_time:(this.launch.get(k)??this.bornAt(k))/1000,funding_interval:iv,funding_next_apply:(Math.floor(now/1000/iv)+1)*iv}}).concat([{name:'TSLAX_USDT',contract_type:'stocks',status:'trading',type:'direct',quanto_multiplier:'1'},{name:'USD1_USDT',contract_type:'',status:'trading',type:'direct',quanto_multiplier:'1'},{name:'GONE_USDT',contract_type:'',status:'delisted',in_delisting:true,quanto_multiplier:'1'}]);
  if(path==='/tickers')return Array.from({length:this.n},(_,k)=>{let v=0;const s=Math.floor((now-E)/B);for(let j=1;j<=288;j++){const b=this.bar(k,s-j);if(b)v+=b[4]*b[3]*this.mult(k)}return {contract:this.name(k),volume_24h_quote:String(v),last:String(this.price(k,now))}});
  if(path==='/candlesticks'){const step={'5m':B,'1h':H,'1d':24*H}[q.interval];if(q.from===undefined){const to=now;return this.candles(i,step,Math.floor(to/step)*step-(q.limit-1)*step,to)}if((q.to-q.from)*1000/step>2000||(now-q.from*1000)/step>10_000)throw Error('HTTP_400');return this.candles(i,step,q.from*1000,q.to*1000)}
  if(path==='/funding_rate'){const iv=this.interval(i)*H,o=[];for(let t=Math.floor(now/iv)*iv;o.length<q.limit&&t>=this.bornAt(i);t-=iv)o.push({t:t/1000,r:String(this.rate(i,t))});return o}
  if(path==='/order_book'){const p=this.price(i,now),w=.0002+.0001*(i%5);return {bids:Array.from({length:5},(_,k)=>({p:String(p*(1-w*(k+1))),s:Math.ceil(120/(p*this.mult(i)))})),asks:Array.from({length:5},(_,k)=>({p:String(p*(1+w*(k+1))),s:Math.ceil(120/(p*this.mult(i)))}))}}
  throw Error('NO_PATH '+path);
 };
 rate(i,t){return +((hash(i+13,t/H)-.45)*4e-4).toFixed(6)}
 twin(i){return i%5===4?null:i%4===2?`1000C${i}USDT`:i?`C${i}USDT`:'BTCUSDT'}
 /** Binance's public futures. */
 binance=async path=>{
  this.calls.push([path]);const bad=this.fail(path);if(bad)throw Error(bad);const u=new URL('https://x'+path),q=k=>u.searchParams.get(k),now=this.now();
  if(u.pathname==='/fapi/v1/exchangeInfo')return {symbols:Array.from({length:this.n},(_,k)=>this.twin(k)).filter(Boolean).map(symbol=>({symbol,status:'TRADING',contractType:'PERPETUAL'}))};
  const s=q('symbol'),i=s==='BTCUSDT'?0:Number(s.replace(/^1000/,'').slice(1,-4)),f=s.startsWith('1000')?1000:1,limit=Number(q('limit')??30),end=q('endTime')?Number(q('endTime')):now,step=(q('interval')??q('period'))==='1h'?H:B,o=[];
  if(u.pathname.endsWith('/klines')){for(let t=Math.floor(end/step)*step;o.length<limit&&t>=this.bornAt(i);t-=step){let v=0,c=null;for(let k=0;k<step/B;k++){const b=this.bar(i,(t-E)/B+k);if(b&&t+k*B<=now){v+=b[4]*b[3]*this.mult(i)*2.5;c=b[3]}}if(c)o.unshift([t,'0','0','0',String(c*f*(1+.0004*(hash(i,t/H)-.5))),'0',t+step-1,String(v),Math.round(v/900),'0',String(v*(.4+.2*hash(i+21,t/H)))])}return o}
  if(u.pathname.endsWith('/premiumIndexKlines')){for(let t=Math.floor(end/step)*step;o.length<limit&&t>=this.bornAt(i);t-=step)o.unshift([t,'0','0','0',String((hash(i+31,t/H)-.5)*.002)]);return o}
  // Positions come out for every five minutes, some seconds later; an hour's figure is that of its full hour.
  for(let t=Math.floor((end-(this.lag??20_000))/step)*step;o.length<limit&&t>=Math.max(this.bornAt(i),now-30*24*H);t-=step){const x=hash(i+41,Math.floor(t/H/3)),y=t/B;o.unshift({timestamp:t,sumOpenInterest:String(1e5*(1+x)+hash(i+42,y)*100),sumOpenInterestValue:String(1e6*(1+x)+hash(i+42,y)*1000),longShortRatio:String(.8+hash(i+(path.includes('Account')?path.includes('top')?51:53:52),y)),buySellRatio:String(.7+.6*hash(i+61,y))})}
  return o;
 };
}
