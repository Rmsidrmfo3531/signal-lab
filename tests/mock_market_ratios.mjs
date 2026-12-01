// Offline fixture for GET /api/market-ratios: Binance spot klines (ETHBTC / SOLBTC; SOLETH fails with HTTP 400)
// and CoinGecko /api/v3/global, on top of mock_network.mjs. Never imported in production.
import './mock_network.mjs';
import {syntheticKlines} from './fixtures/market_ratios_data.mjs';
const inner=globalThis.fetch;
const respond=(obj,status=200)=>new Response(JSON.stringify(obj),{status,headers:{'Content-Type':'application/json'}});
const spec={ETHBTC:{start:0.034,drift:0.0002,seed:3},SOLBTC:{start:0.0021,drift:-0.0002,seed:7},SOLETH:{start:0.062,drift:0,seed:11}};
globalThis.__marketRatioCalls=[];
globalThis.fetch=async(input,options)=>{
 const url=new URL(String(input));
 if(url.hostname==='api.binance.com'&&url.pathname==='/api/v3/klines'){
  const symbol=url.searchParams.get('symbol'),interval=url.searchParams.get('interval'),limit=Number(url.searchParams.get('limit'));
  globalThis.__marketRatioCalls.push(symbol+'|'+interval);
  if(process.env.MOCK_MARKET_RATIOS_FAIL===symbol||!spec[symbol])return respond({code:-1121,msg:'Invalid symbol.'},400);
  const ms={'1h':3600000,'4h':4*3600000,'1d':86400000}[interval];
  return respond(syntheticKlines({now:Date.now(),intervalMs:ms,count:limit,...spec[symbol],start:spec[symbol].start*(interval==='1d'?1.15:interval==='4h'?1.05:1)}));
 }
 if(url.hostname==='api.coingecko.com'&&url.pathname==='/api/v3/global'){
  if(process.env.MOCK_COINGECKO_429==='1')return respond({status:{error_code:429}},429);
  return respond({data:{market_cap_percentage:{btc:58.42,eth:12.08,usdt:4.9,usdc:2.1,sol:3.1},total_market_cap:{usd:3.2e12},total_volume:{usd:1.4e11},market_cap_change_percentage_24h_usd:1.2}});
 }
 return inner(input,options);
};
