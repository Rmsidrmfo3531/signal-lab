// 상장 뒤 숏 (Sung 2026-12-23 21:24 "그럼 단타 후보는 계속 꺼놔? 다른 대안을 꺼내봐야지"; research/listing_short.md): the pure rules.
//
// A coin that Gate.io has traded for a week or longer gets a market on Upbit, Bithumb, Binance or Coinbase. Its price has run up by then, and
// those who wanted it have bought it. A day after the first trade there it is sold short on Gate.io against as much BTC, held for seven days,
// with a stop 30 % above the entry. No 5m signal, no averaging in. No network, no order and no file in this module.
export const LISTING_BAR=14_400_000,LISTING_HOUR=3_600_000,LISTING_DAY=86_400_000;
/** ageDays: how long Gate.io must have had the coin before. tolerance / priceHours: the price of the new market in its first hours must be the
 * price on Gate.io, or it is another coin of the same name. share: of the account, each side of one trade at size 1; slots: trades at a time.
 * careful: what a real account would add (the review of 2026-12-24): only coins with a turnover of a million dollars a day on Gate.io, as
 * 처진 알트 숏 has it, and out at the next 4H open once the short has paid 5 % in funding. The ledger counts both. */
export const LISTING_RULES=Object.freeze({ageDays:7,tolerance:.25,priceHours:6,delayHours:24,holdBars:42,stopPct:30,stopSlipPct:1,slots:10,share:.1,
 careful:Object.freeze({minDayUSD:1e6,maxFundingPaid:.05})});
/** When the paper trades are judged, written down on 2026-12-24 with ten of them known: at `trades` of them, whether the sum is a gain and one trade
 * is worth `avgPct` or more on average. Under that it is not proposed for the real account. */
export const LISTING_REVIEW=Object.freeze({trades:40,avgPct:1});
/** What the ledger takes off, each way: the study's fee, its slippage for a small coin, and BTC's. */
export const LISTING_COSTS=Object.freeze({fee:.0005,slip:.002,btcSlip:.0005});
export const LISTING_VENUE_KO=Object.freeze({upbit:'업비트',bithumb:'빗썸','binance-spot':'바이낸스 현물','binance-futures':'바이낸스 선물',coinbase:'코인베이스'});

export const listingBarOf=t=>Math.floor(t/LISTING_BAR)*LISTING_BAR;
/** The 4H open it is sold at: the first one a whole day after the hour of the first trade is over. t0: the start of that hour (ms). */
export const listingEntryAt=t0=>Math.ceil((t0+LISTING_HOUR*(1+LISTING_RULES.delayHours))/LISTING_BAR)*LISTING_BAR;

const PACKS=[['1000000',1e6],['10000',1e4],['1000',1e3],['1M',1e6]];
/** Names a coin may have on Gate.io, with how many of Gate.io's units one unit of the venue is: 1000PEPE is a thousand PEPE. */
export function listingAliases(base){
 const out=[[base,1]];
 for(const [pack,x] of PACKS)if(base.startsWith(pack)&&base.length>pack.length){out.push([base.slice(pack.length),x]);break}
 for(const [pack,x] of PACKS)out.push([pack+base,1/x]);
 return out;
}
/** The price of the new market to compare: the close of the last of its first hours with a trade. hours: [[hour since t0, o, h, l, c, …]]. */
export function listingFirstPrice(hours){
 const row=(hours??[]).slice(0,LISTING_RULES.priceHours).filter(r=>r[4]>0).at(-1);
 return row?{hour:row[0],price:row[4]}:null;
}
export const listingSamePrice=(usd,gate)=>usd>0&&gate>0&&Math.abs(usd/gate-1)<=LISTING_RULES.tolerance;

// Rows: [openTime,open,high,low,close,baseVolume,closeTime,quoteVolume], oldest first (GateMarketData.klines).
/** The turnover of the day before `at` in USD, and the funding rate due then: written down with each trade. */
export function listingNote(rows,funding,at){
 return {dayUSD:Math.round(rows.filter(r=>r[0]<at&&r[0]>=at-LISTING_DAY).reduce((a,r)=>a+(Number(r[7])||0),0)),rate:funding.findLast(f=>f.t<=at+60_000&&f.t>at-LISTING_DAY)?.rate??null};
}
/** One short with its BTC long, worked out from 4H candles and the funding paid: as of `now`. at: the bar it is entered at. null when a candle
 * of the entry is missing. net and the parts are shares of the short's amount. out: from when its place is free again. maxFundingPaid: out at
 * the first 4H open at which the short has paid that much. */
export function listingTrade({rows,btc,funding=[],btcFunding=[],at,now,maxFundingPaid=null,costs=LISTING_COSTS}){
 const R=LISTING_RULES,first=rows.find(r=>r[0]===at),b0=btc.find(r=>r[0]===at);
 if(!(first?.[1]>0)||!(b0?.[1]>0))return null;
 const entry=first[1],btcEntry=b0[1],end=at+R.holdBars*LISTING_BAR,stopPrice=entry*(1+R.stopPct/100),held=rows.filter(r=>r[0]>=at&&r[0]<end&&r[0]<=now);
 let exit=null,exitAt=null,reason=null,out=null;
 const got=(list,until)=>list.filter(f=>f.t>at+60_000&&f.t<=until+60_000).reduce((a,f)=>a+f.rate,0);
 const dear=maxFundingPaid===null?null:held.find(r=>r[0]>at&&-got(funding,r[0])>=maxFundingPaid),hit=held.find(r=>r[2]>=stopPrice&&!(dear&&r[0]>=dear[0]));
 // The bar of a stop is over before it counts: until then the same candle could still be growing.
 if(hit&&hit[0]+LISTING_BAR<=now){exit=Math.max(entry*(1+(R.stopPct+R.stopSlipPct)/100),hit[0]>at?hit[1]:0);exitAt=hit[0];out=hit[0]+LISTING_BAR;reason='STOP'}
 else if(!hit&&dear){exit=dear[1];exitAt=out=dear[0];reason='FUNDING'}
 else if(!hit&&now>=end){
  const x=rows.find(r=>r[0]===end);
  if(x){exit=x[1];exitAt=out=end;reason='TIME'}
  // No candle at the end: the coin is gone from the venue, or nobody traded it. The study closes at the last price, 1 % worse.
  else if(now>=end+LISTING_BAR&&held.length){exit=held.at(-1)[4]*1.01;exitAt=out=end;reason='GONE'}
 }
 const closed=reason!==null,last=held.at(-1),mark=closed?exit:last[4],until=closed?(reason==='GONE'?end:exitAt):now;
 const b=closed?btc.find(r=>r[0]===out)?.[1]??btc.findLast(r=>r[0]<out)?.[4]:btc.findLast(r=>r[0]<=now)?.[4];
 const short=1-mark/entry,long=b/btcEntry-1,fund=got(funding,until)-got(btcFunding,until);
 const cost=(costs.fee+costs.slip)*(1+(closed?mark/entry:0))+(costs.fee+costs.btcSlip)*(closed?2:1);
 return {entry,btcEntry,stopPrice,endAt:end,mark,btcMark:b,closed,exit,exitAt,out,reason,short,long,funding:fund,cost,net:short+long+fund-cost,worst:held.length?Math.max(...held.map(r=>r[2]))/entry-1:0};
}
/** Trades [{at, out, net}] (closed) -> the figures of the page and the report; amount: USD of one side, capital: the account. */
export function listingStats(trades,{amount,capital}){
 const list=[...trades].sort((a,b)=>a.out-b.out);let sum=0,peak=0,mdd=0,gain=0,loss=0,wins=0;
 for(const t of list){const x=t.net*amount;sum+=x;if(x>0){wins++;gain+=x}else loss-=x;peak=Math.max(peak,sum);mdd=Math.max(mdd,peak-sum)}
 return {trades:list.length,wins,winPct:list.length?100*wins/list.length:null,netUSD:sum,netPct:capital>0?100*sum/capital:null,avgPct:list.length?100*list.reduce((a,t)=>a+t.net,0)/list.length:null,
  profitFactor:loss>0?gain/loss:null,maxDrawdownUSD:mdd,stops:list.filter(t=>t.reason==='STOP').length};
}
