import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeGateContract,gateContractClass} from '../venue_market_data.mjs';
import {GateScalpAdapter} from '../gateio_scalp_adapter.mjs';
import {scalpUniverse} from '../scalp_executor.mjs';

const raw=(name,extra={})=>({name,type:'direct',status:'trading',quanto_multiplier:'1',order_price_round:'0.01',order_size_min:'1',mark_price:'10',...extra});

test('Gate.io contract_type: stocks, indices, metals, forex and commodities are TradFi; an empty or crypto type is a coin',()=>{
 for(const t of ['stocks','Stock','indices','metals','forex','commodities','commodity','ETF'])assert.equal(gateContractClass({contract_type:t}).tradfi,true,t);
 for(const t of [undefined,'','crypto'])assert.equal(gateContractClass({contract_type:t}).tradfi,false,String(t));
 const xom=normalizeGateContract(raw('XOM_USDT',{contract_type:'stocks'}));
 assert.equal(xom.symbol,'XOMUSDT');assert.equal(xom.tradfi,true);assert.equal(xom.contractType,'stocks');assert.equal(xom.tradable,true);
 const sol=normalizeGateContract(raw('SOL_USDT'));
 assert.equal(sol.tradfi,false);assert.equal(sol.contractType,null);
});

test('scalpUniverse: Gate.io TradFi contracts stay out of the coin volume ranking',()=>{
 const contracts=new Map([['SOLUSDT',{tradable:true,venueSymbol:'SOL-USDT'}],['XOMUSDT',{tradable:true,tradfi:true,venueSymbol:'XOM-USDT'}]]);
 const u=scalpUniverse([{symbol:'XOM-USDT',quoteVolume:9e9},{symbol:'SOL-USDT',quoteVolume:1e6}],contracts,10);
 assert.deepEqual(u.map(x=>x.symbol),['SOLUSDT']);
});

test('Gate.io LIVE scalp: TradFi contracts are not scanned (coins only; the testnet that watched them was removed)',async()=>{
 const contracts=new Map([['SOLUSDT',{tradable:true,venueSymbol:'SOL-USDT'}],['XOMUSDT',{tradable:true,tradfi:true,venueSymbol:'XOM-USDT'}]]);
 assert.deepEqual(scalpUniverse([{symbol:'XOM-USDT',quoteVolume:1},{symbol:'SOL-USDT',quoteVolume:1}],contracts,100).map(x=>x.symbol),['SOLUSDT']);
});
