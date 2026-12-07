// Multi-exchange BTC perpetual futures funding rate & 24h volume comparison.
// Queries public endpoints in parallel, normalizes to 8H funding + APR, and sorts by 24h volume descending.

const num=v=>{const n=Number(v);return Number.isFinite(n)?n:null};

async function fetchJson(url,{fetcher=globalThis.fetch,timeoutMs=4500,method='GET',body=null,headers={}}={}){
 const res=await fetcher(url,{
  method,
  headers,
  body,
  signal:typeof AbortSignal?.timeout==='function'?AbortSignal.timeout(timeoutMs):undefined,
 });
 if(!res.ok)throw Error(`HTTP ${res.status}`);
 return res.json();
}

export const BTC_FUNDING_EXCHANGES=[
 {
  id:'BINANCE',label:'Binance',labelKo:'바이낸스',intervalH:8,
  async read(opt){
   const [p,t]=await Promise.all([
    fetchJson('https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT',opt),
    fetchJson('https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=BTCUSDT',opt),
   ]);
   return {vol24hUSD:num(t?.quoteVolume),fundingPct:num(p?.lastFundingRate)!=null?num(p.lastFundingRate)*100:null,mark:num(p?.markPrice),nextFundingAt:num(p?.nextFundingTime)};
  },
 },
 {
  id:'OKX',label:'OKX',labelKo:'OKX',intervalH:8,
  async read(opt){
   const [t,fr]=await Promise.all([
    fetchJson('https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT-SWAP',opt),
    fetchJson('https://www.okx.com/api/v5/public/funding-rate?instId=BTC-USDT-SWAP',opt),
   ]);
   const td=t?.data?.[0],fd=fr?.data?.[0];
   const px=num(td?.last),volCcy=num(td?.volCcy24h);
   return {vol24hUSD:px&&volCcy?volCcy*px:null,fundingPct:num(fd?.fundingRate)!=null?num(fd.fundingRate)*100:null,mark:px,nextFundingAt:num(fd?.nextFundingTime)};
  },
 },
 {
  id:'BYBIT',label:'Bybit',labelKo:'바이비트',intervalH:8,
  async read(opt){
   const r=await fetchJson('https://api.bybit.com/v5/market/tickers?category=linear&symbol=BTCUSDT',opt);
   const d=r?.result?.list?.[0];
   return {vol24hUSD:num(d?.turnover24h),fundingPct:num(d?.fundingRate)!=null?num(d.fundingRate)*100:null,mark:num(d?.markPrice),nextFundingAt:num(d?.nextFundingTime)};
  },
 },
 {
  id:'HYPERLIQUID',label:'Hyperliquid',labelKo:'하리(HL)',intervalH:1,
  async read(opt){
   const r=await fetchJson('https://api.hyperliquid.xyz/info',{...opt,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'metaAndAssetCtxs'})});
   const idx=Array.isArray(r?.[0]?.universe)?r[0].universe.findIndex(u=>u?.name==='BTC'):-1;
   const ctx=idx>=0?r?.[1]?.[idx]:null;
   return {vol24hUSD:num(ctx?.dayNtlVlm),fundingPct:num(ctx?.funding)!=null?num(ctx.funding)*100:null,mark:num(ctx?.markPx),nextFundingAt:null};
  },
 },
 {
  id:'GATE',label:'Gate.io',labelKo:'게이트',intervalH:8,
  async read(opt){
   const r=await fetchJson('https://api.gateio.ws/api/v4/futures/usdt/tickers?contract=BTC_USDT',opt);
   const d=Array.isArray(r)?r[0]:null;
   return {vol24hUSD:num(d?.volume_24h_quote),fundingPct:num(d?.funding_rate)!=null?num(d.funding_rate)*100:null,mark:num(d?.mark_price),nextFundingAt:null};
  },
 },
 {
  id:'MEXC',label:'MEXC',labelKo:'MEXC',intervalH:8,
  async read(opt){
   const r=await fetchJson('https://contract.mexc.com/api/v1/contract/ticker?symbol=BTC_USDT',opt);
   const d=r?.data;
   return {vol24hUSD:num(d?.amount24),fundingPct:num(d?.fundingRate)!=null?num(d.fundingRate)*100:null,mark:num(d?.fairPrice),nextFundingAt:null};
  },
 },
 {
  id:'BITGET',label:'Bitget',labelKo:'비트겟',intervalH:8,
  async read(opt){
   const r=await fetchJson('https://api.bitget.com/api/v2/mix/market/ticker?symbol=BTCUSDT&productType=USDT-FUTURES',opt);
   const d=r?.data?.[0];
   return {vol24hUSD:num(d?.usdtVolume),fundingPct:num(d?.fundingRate)!=null?num(d.fundingRate)*100:null,mark:num(d?.markPrice),nextFundingAt:null};
  },
 },
 {
  id:'BINGX',label:'BingX',labelKo:'빙엑스',intervalH:8,
  async read(opt){
   const [t,p]=await Promise.all([
    fetchJson('https://open-api.bingx.com/openApi/swap/v2/quote/ticker?symbol=BTC-USDT',opt),
    fetchJson('https://open-api.bingx.com/openApi/swap/v2/quote/premiumIndex?symbol=BTC-USDT',opt),
   ]);
   return {vol24hUSD:num(t?.data?.quoteVolume),fundingPct:num(p?.data?.lastFundingRate)!=null?num(p.data.lastFundingRate)*100:null,mark:num(p?.data?.markPrice),nextFundingAt:num(p?.data?.nextFundingTime)};
  },
 },
 {
  id:'DERIBIT',label:'Deribit',labelKo:'데리빗',intervalH:8,
  async read(opt){
   const r=await fetchJson('https://www.deribit.com/api/v2/public/ticker?instrument_name=BTC-PERPETUAL',opt);
   const d=r?.result;
   return {vol24hUSD:num(d?.stats?.volume_usd),fundingPct:num(d?.funding_8h)!=null?num(d.funding_8h)*100:null,mark:num(d?.mark_price),nextFundingAt:null};
  },
 },
 {
  id:'KUCOIN',label:'KuCoin',labelKo:'쿠코인',intervalH:8,
  async read(opt){
   const r=await fetchJson('https://api-futures.kucoin.com/api/v1/contracts/XBTUSDTM',opt);
   const d=r?.data;
   return {vol24hUSD:num(d?.turnoverOf24h),fundingPct:num(d?.fundingFeeRate)!=null?num(d.fundingFeeRate)*100:null,mark:num(d?.markPrice),nextFundingAt:num(d?.nextFundingRateDateTime)};
  },
 },
];

export function summarizeBtcFundingRows(rawRows,at=Date.now()){
 const rows=rawRows
  .filter(r=>r&&r.fundingPct!=null&&Number.isFinite(r.fundingPct))
  .map(r=>{
   const intervalH=r.intervalH||8;
   const funding8hPct=+(r.fundingPct*(8/intervalH)).toFixed(4);
   const aprPct=+(funding8hPct*3*365).toFixed(1);
   return {
    id:r.id,
    exchange:r.label||r.id,
    labelKo:r.labelKo||r.label||r.id,
    intervalH,
    vol24hUSD:r.vol24hUSD!=null&&r.vol24hUSD>0?Math.round(r.vol24hUSD):0,
    fundingPct:+r.fundingPct.toFixed(5),
    funding8hPct,
    aprPct,
    mark:r.mark!=null?+r.mark.toFixed(1):null,
    nextFundingAt:r.nextFundingAt||null,
   };
  })
  .sort((a,b)=>b.vol24hUSD-a.vol24hUSD);

 const totalVol24hUSD=rows.reduce((s,r)=>s+r.vol24hUSD,0);
 const weightedFunding8hPct=totalVol24hUSD>0
  ?+(rows.reduce((s,r)=>s+r.funding8hPct*r.vol24hUSD,0)/totalVol24hUSD).toFixed(4)
  :(rows.length?+(rows.reduce((s,r)=>s+r.funding8hPct,0)/rows.length).toFixed(4):null);
 const bias=weightedFunding8hPct==null?'NEUTRAL'
  :weightedFunding8hPct<=-0.005?'SHORT_CROWDED'
  :weightedFunding8hPct>=0.015?'LONG_CROWDED'
  :'NEUTRAL';
 return {at,totalVol24hUSD,weightedFunding8hPct,bias,rows};
}

let fundingCache={at:0,data:null};
const CACHE_TTL_MS=30_000;

export async function fetchBtcFundingByExchange({fetcher=globalThis.fetch,timeoutMs=4500,force=false,now=Date.now(),exchanges=BTC_FUNDING_EXCHANGES}={}){
 if(!force&&fundingCache.data&&now-fundingCache.at<CACHE_TTL_MS)return fundingCache.data;
 const settled=await Promise.all(exchanges.map(async ex=>{
  try{
   const d=await ex.read({fetcher,timeoutMs});
   if(d?.fundingPct==null)return {ok:false,id:ex.id,exchange:ex.label,error:'NO_DATA'};
   return {ok:true,id:ex.id,label:ex.label,labelKo:ex.labelKo,intervalH:ex.intervalH,...d};
  }catch(e){
   return {ok:false,id:ex.id,exchange:ex.label,error:e?.message||'FETCH_FAILED'};
  }
 }));
 const okRows=settled.filter(x=>x.ok);
 const failed=settled.filter(x=>!x.ok).map(x=>({id:x.id,exchange:x.exchange,error:x.error}));
 const summary=summarizeBtcFundingRows(okRows,now);
 const result={ok:summary.rows.length>0,...summary,failed};
 if(result.ok)fundingCache={at:now,data:result};
 return result;
}
