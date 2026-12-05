// Offline fixture for the 도미넌스·비율 알림 server test: mock_market_ratios.mjs (Binance spot klines, CoinGecko /global)
// plus a fake Telegram that appends only the message text (never the URL, which holds the bot token) to MOCK_TG_LOG.
// Never imported in production.
import fs from 'node:fs';
import './mock_market_ratios.mjs';
const inner=globalThis.fetch;
globalThis.fetch=async(input,options)=>{
 const url=String(input);
 if(url.startsWith('https://api.telegram.org')){
  try{const body=JSON.parse(String(options?.body||'{}'));if(process.env.MOCK_TG_LOG&&typeof body.text==='string')fs.appendFileSync(process.env.MOCK_TG_LOG,JSON.stringify({text:body.text})+'\n')}catch{}
  return new Response(JSON.stringify({ok:true,result:{message_id:1}}),{status:200,headers:{'Content-Type':'application/json'}});
 }
 return inner(input,options);
};
