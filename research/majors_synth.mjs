// Synthetic candles for the BTC/ETH study's offline tests (no network): a seeded random walk with regimes, 5m bars aggregated to 1h / 4h.
export function synthStore(symbols,fromMs,toMs,seed=7){
 let a=seed>>>0;const rnd=()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296};
 const out={};
 for(const [k,s] of symbols.entries()){
  const m5=[];let p=k?3000:60000,drift=0;
  for(let t=Math.floor(fromMs/300000)*300000;t<toMs;t+=300000){
   if(rnd()<0.002)drift=(rnd()-0.5)*0.0006;
   const shock=rnd()<0.0008?(rnd()-0.5)*0.05:0;
   const o=p,c=Math.max(1,o*(1+drift+(rnd()-0.5)*0.004+shock));const h=Math.max(o,c)*(1+rnd()*0.002),l=Math.min(o,c)*(1-rnd()*0.002);
   m5.push([t,o,h,l,c,100+rnd()*900,t+299999,(100+rnd()*900)*c]);p=c;
  }
  const agg=ms=>{const res=[];let cur=null;for(const r of m5){const b=Math.floor(r[0]/ms)*ms;if(!cur||cur[0]!==b){if(cur)res.push(cur);cur=[b,r[1],r[2],r[3],r[4],r[5],b+ms-1,r[7]]}else{cur[2]=Math.max(cur[2],r[2]);cur[3]=Math.min(cur[3],r[3]);cur[4]=r[4];cur[5]+=r[5];cur[7]+=r[7]}}if(cur)res.push(cur);return res};
  const funding=[];for(let t=Math.floor(fromMs/28800000)*28800000;t<toMs;t+=28800000)funding.push([t,0.0001*(rnd()-0.3)]);
  out[s]={'5m':m5,'1h':agg(3600000),'4h':agg(14400000),funding};
 }
 return out;
}
