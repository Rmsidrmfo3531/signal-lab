import test from 'node:test';
import assert from 'node:assert/strict';
import {testnetTradfiUniverse} from '../scalp_tradfi.mjs';
import {compareTradfi} from '../scalp_tradfi_replay.mjs';
import {scalpExecConfig} from '../scalp_executor.mjs';
test('requires an API-tradable VST contract and a matching non-crypto Binance perpetual',()=>{
 const c={symbol:'NCSKAAPL2USDUSDT',venueSymbol:'NCSKAAPL2USD-USDT',tradable:true};
 const contracts=new Map([[c.symbol,c]]),ref={symbol:'AAPLUSDT',baseAsset:'AAPL',quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL',underlyingType:'EQUITY'};
 const build=(vst,reference)=>testnetTradfiUniverse(contracts,vst,{symbols:[reference]},[{symbol:c.venueSymbol,quoteVolume:1000}]);
 for(const contractType of ['TRADIFI_PERPETUAL','PERPETUAL'])assert.equal(build(contracts,{...ref,contractType}).eligible[0].signalSymbol,'AAPLUSDT');
 assert.equal(build(contracts,{...ref,contractType:'CURRENT_QUARTER'}).eligible.length,0);
 assert.equal(build(null,ref).held[0].reason,'VST_CATALOG_UNAVAILABLE');
 assert.equal(build(contracts,{...ref,underlyingType:'COIN'}).eligible.length,0);
});
test('both replay variants report missing history instead of counting it as coverage',async()=>{
 const rep=await compareTradfi({config:scalpExecConfig({}),eligible:[{symbol:'X',signalSymbol:'Y'}],readSignal:async()=>[],readVenue:async()=>[]});
 assert.deepEqual(rep.missing,['X']);assert.equal(rep.covered,0);assert.equal(rep.results.length,2);
});
