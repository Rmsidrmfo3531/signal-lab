// Synthetic Binance-spot-shaped klines for market_ratios tests and screenshots (deterministic, no network).
const H=3600000;
/** rows [openTime, o, h, l, c, volume, closeTime, quoteVolume]; the last row is still open at `now`. */
export function syntheticKlines({now,intervalMs=H,count=300,start=0.035,drift=0,wave=0.04,seed=1,volume=1000}){
 const rows=[];let price=start,s=seed;
 const rand=()=>{s=(s*16807)%2147483647;return s/2147483647};
 const lastOpen=Math.floor(now/intervalMs)*intervalMs;
 for(let i=count-1;i>=0;i--){
  const t=lastOpen-i*intervalMs,k=count-1-i;
  const o=price,c=Math.max(1e-9,o*(1+drift+wave*Math.sin(k/9)*0.05+(rand()-.5)*0.01));
  const h=Math.max(o,c)*(1+rand()*0.004),l=Math.min(o,c)*(1-rand()*0.004);
  rows.push([t,String(o),String(h),String(l),String(c),String(volume*(0.5+rand())),t+intervalMs-1,String(volume*o)]);
  price=c;
 }
 return rows;
}
