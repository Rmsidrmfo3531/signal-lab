// Keep the venue order symbol distinct from the Binance signal instrument.
import {displaySymbol} from './public/symbol_display.js';

const categories=[
 [/^NCSK/,/STOCK|EQUITY|PRE.?IPO/],
 [/^NCSI/,/INDEX/],
 [/^NCCO/,/COMMODITY|METAL|ENERGY/],
 [/^NCFX/,/FOREX|CURRENCY|^FX$/],
];
export function testnetTradfiUniverse(contracts,vst,info,tickers){
 const prices=new Map(tickers.map(t=>[t.symbol,Number(t.quoteVolume)]));
 const references=new Map((info?.symbols??[]).map(s=>[s.symbol,s]));
 const eligible=[],held=[];
 for(const c of contracts.values()){
  if(!c.venueSymbol.startsWith('NC'))continue;
  const sim=vst?.get(c.symbol),signalSymbol=c.displaySymbol??displaySymbol(c.symbol);
  const ref=references.get(signalSymbol),category=categories.find(([prefix])=>prefix.test(c.venueSymbol))?.[1];
  let reason;
  if(!c.tradable)reason='BINGX_INACTIVE';
  else if(!vst)reason='VST_CATALOG_UNAVAILABLE';
  else if(!sim?.tradable)reason='VST_CONTRACT_UNAVAILABLE';
  else if(!info)reason='BINANCE_CATALOG_UNAVAILABLE';
  else if(!category||!ref||ref.status!=='TRADING'||ref.quoteAsset!=='USDT'||!['PERPETUAL','TRADIFI_PERPETUAL'].includes(ref.contractType)||
    ref.baseAsset+'USDT'!==signalSymbol||![ref.underlyingType,...(ref.underlyingSubType??[])].some(t=>category.test(String(t).toUpperCase())))reason='REFERENCE_UNVERIFIED';
  else if(!(prices.get(c.venueSymbol)>0))reason='NO_VOLUME';
  if(reason)held.push({symbol:c.symbol,reason});
  else eligible.push({symbol:c.symbol,venueSymbol:c.venueSymbol,signalSymbol,quoteVolume:prices.get(c.venueSymbol)});
 }
 return {eligible,held,total:eligible.length+held.length};
}
