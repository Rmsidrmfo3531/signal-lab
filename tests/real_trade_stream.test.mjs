// Real-account user data stream -> Telegram trade alerts within 1-2 s (user 2026-12-05 17:22 / 17:53).
// No network: a fake WebSocket, a fake signed client and fake timers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {tagOrigins,createVenuePositionsReader} from '../venue_positions.mjs';
import {BingXTradeClient} from '../live_clients.mjs';
import {realTradeStreamHTML} from '../public/live_control.js';

const KEY='LkTestListenKey0123456789abcdefABCDEF0123456789';
const gz=obj=>{const b=gzipSync(Buffer.from(typeof obj==='string'?obj:JSON.stringify(obj)));return b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)};
function timers(){
 let t=1_800_000_000_000,seq=0;const list=new Map();
 return {now:()=>t,set:(fn,ms)=>{const id=++seq;list.set(id,{fn,at:t+ms});return id},clear:id=>list.delete(id),
  async advance(ms){const end=t+ms;for(;;){const due=[...list.entries()].filter(([,x])=>x.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
   if(!due)break;list.delete(due[0]);t=due[1].at;due[1].fn();await new Promise(r=>setImmediate(r))}t=end;await new Promise(r=>setImmediate(r))},
  pending:()=>list.size};
}
function fakeSockets(){
 const all=[];
 class FakeWS{constructor(url){this.url=url;this.sent=[];this.closed=false;all.push(this)}send(x){this.sent.push(x)}close(){this.closed=true}
  open(){this.onopen?.()}push(data){this.onmessage?.({data})}drop(){this.onclose?.({code:1006})}}
 return {FakeWS,all,last:()=>all.at(-1)};
}
function keyClient(){
 const c={issued:0,extended:[],deleted:[],failCreate:0,failExtend:false,
  async createListenKey(){if(c.failCreate>0){c.failCreate--;throw Object.assign(Error('down'),{code:'NETWORK_UNREACHABLE'})}c.issued++;return KEY+c.issued},
  async extendListenKey(k){if(c.failExtend)throw Object.assign(Error('gone'),{code:'VENUE_ERROR_80001'});c.extended.push(k)},
  async deleteListenKey(k){c.deleted.push(k)}};
 return c;
}
const flush=()=>new Promise(r=>setImmediate(r));
const order=(o={})=>({e:'ORDER_TRADE_UPDATE',E:1_800_000_000_500,o:{s:'BTC-USDT',c:'',i:'1711312357852147712',S:'BUY',o:'MARKET',q:'0.01',p:'0',ap:'50000',x:'TRADE',X:'FILLED',
 N:'USDT',n:'-0.25',T:1_800_000_000_400,wt:'MARK_PRICE',ps:'BOTH',rp:'0',z:'0.01',...o}});

test('signed client: listenKey POST / PUT / DELETE accept the unwrapped answer and an empty body; errors never carry the key',async()=>{
 const calls=[];let answer=JSON.stringify({listenKey:KEY});let status=200;
 const fetcher=async(url,init)=>{calls.push({url,method:init.method,apiKey:init.headers['X-BX-APIKEY']});
  return new Response(answer,{status,headers:{'content-type':'application/json'}})};
 const c=new BingXTradeClient({apiKey:'test-api-key',secret:'test-secret',mode:'LIVE',fetcher,now:()=>1_800_000_000_000});
 assert.equal(await c.createListenKey(),KEY);
 assert.match(calls[0].url,/^https:\/\/open-api\.bingx\.com\/openApi\/user\/auth\/userDataStream\?recvWindow=5000&timestamp=1800000000000&signature=[0-9a-f]{64}$/);
 assert.equal(calls[0].method,'POST');assert.equal(calls[0].apiKey,'test-api-key');
 answer=JSON.stringify({code:0,data:{listenKey:KEY}});assert.equal(await c.createListenKey(),KEY,'wrapped answer too');
 answer='';assert.equal(await c.extendListenKey(KEY),null);assert.equal(calls.at(-1).method,'PUT');assert.match(calls.at(-1).url,new RegExp(`listenKey=${KEY}`));
 answer='{}';await c.deleteListenKey(KEY);assert.equal(calls.at(-1).method,'DELETE');
 answer=JSON.stringify({code:80001,msg:`listenKey ${KEY} not found`});
 await assert.rejects(c.extendListenKey(KEY),e=>e.code==='VENUE_ERROR_80001'&&!e.message.includes(KEY));
 answer=JSON.stringify({listenKey:'short'});await assert.rejects(c.createListenKey(),e=>e.code==='LISTEN_KEY_INVALID');
 status=500;answer='oops';await assert.rejects(c.createListenKey(),e=>e.code==='HTTP_500');
});

