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

/** Gate.io TradFi perpetuals (stocks, indices, metals, forex, commodities: contract_type), all of them, for the testnet
 * scalp. Unlike BingX there is no Binance reference: the signal reads Gate.io's own candles (venueOnly), and the
 * Binance-keyed inputs (orderflow, whale zones, news, crime radar, pump / sweep / box-retest) are not used for them. */
export function gateTradfiUniverse(contracts,tickers){
 const volume=new Map((Array.isArray(tickers)?tickers:[]).map(t=>[String(t?.symbol||''),Number(t?.quoteVolume)]));
 const eligible=[],held=[],types={};
 for(const c of contracts?.values?.()??[]){
  if(!c?.tradfi)continue;
  const type=c.contractType||'?';types[type]=(types[type]||0)+1;
  const vs=String(c.venueSymbol||''),qv=volume.get(vs);
  let reason;
  if(!c.tradable)reason=(c.reasons||[])[0]||'GATE_INACTIVE';
  else if(!/^[A-Z0-9]{1,20}-USDT$/.test(vs))reason='SYMBOL_FORMAT';
  else if(!(qv>0))reason='NO_VOLUME';
  if(reason)held.push({symbol:c.symbol,reason});
  else eligible.push({symbol:c.symbol,venueSymbol:vs,quoteVolume:qv,venueOnly:true,category:type});
 }
 eligible.sort((a,b)=>b.quoteVolume-a.quoteVolume);
 return {eligible,held,total:eligible.length+held.length,types};
}
