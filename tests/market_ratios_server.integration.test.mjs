import {fetchLocal} from './helpers/http_request.mjs';
import {trackChild,stopChild} from './helpers/child_process.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import net from 'node:net';
import {once} from 'node:events';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const nap=ms=>new Promise(r=>setTimeout(r,ms));
async function port(){const sock=net.createServer();sock.listen(0,'127.0.0.1');await once(sock,'listening');const p=sock.address().port;await new Promise(r=>sock.close(r));return p}

test('GET /api/market-ratios: BTC.D + ratio cards from mocked public data; a failed pair shows 조회 실패 and the server is unaffected',{timeout:40000},async t=>{
 const request=(input,options={})=>fetchLocal(input,{...options,signal:t.signal});
 const sandbox=await fs.mkdtemp(path.join(os.tmpdir(),'signal-lab-mratio-'));
 const project=path.join(sandbox,'project'),data=path.join(sandbox,'user-records'),p=await port();
 await fs.cp(root,project,{recursive:true,filter:src=>!['.env','.git','node_modules','.updates','store.json','scanner_diagnostics.txt'].includes(path.basename(src))});
 // Own record already 10 days long (one row per hour), as the server would have written it.
 await fs.mkdir(data,{recursive:true});
 const H=3600000,now=Date.now(),rows=[];
 for(let t0=Math.floor((now-10*86400000)/H)*H;t0<Math.floor(now/H)*H;t0+=H){const v=58+Math.sin(t0/3e7);rows.push([t0,v,v+.1,v-.1,v,12,12.1,11.9,12,4])}
 await fs.writeFile(path.join(data,'dominance-candles.json'),JSON.stringify({v:1,rows}));
 const child=trackChild(spawn(process.execPath,['--import','./tests/mock_market_ratios.mjs','server.mjs'],{
  cwd:project,env:{...process.env,MOCK_MARKET_RATIOS_FAIL:'SOLETH',SIGNAL_LAB_DATA_DIR:data,PORT:String(p),HOST:'127.0.0.1',AUTO_UPDATE:'false',TELEGRAM_NEWS_ALERTS:'false'},stdio:'pipe'}));
 let logs='';child.stdout.on('data',d=>logs+=String(d));child.stderr.on('data',d=>logs+=String(d));
 const base=`http://127.0.0.1:${p}`;
 try{
  let body=null;
  for(let n=0;n<150&&!body;n++){try{const r=await request(base+'/api/market-ratios');if(r.ok)body=await r.json()}catch{await nap(150)}}
  assert.ok(body,'endpoint answered; logs='+logs.slice(-800));
  assert.equal(body.readOnly,true);
  assert.deepEqual(body.cards.map(c=>[c.key,c.ok]),[['BTC.D',true],['ETHBTC',true],['SOLBTC',true],['SOLETH',false]]);
  const [dom,eth,,sol]=body.cards;
  assert.equal(dom.price,58.42);assert.equal(dom.eth.price,12.08);assert.ok(dom.history.days>=10);
  assert.ok(['up','down','range'].includes(dom.trends['1h'].trend));assert.equal(dom.trends['1d'].labelKo,'기록 쌓는 중');
  assert.equal(eth.label,'ETH/BTC');assert.ok(eth.inverse>0);assert.ok(eth.supports.length>0||eth.resistances.length>0);
  for(const k of ['1h','4h','1d'])assert.ok(['up','down','range'].includes(eth.trends[k].trend),k);
  assert.equal(sol.errorKo,'조회 실패');
  // The failed spot read did not mark Binance offline for the scanner.
  const status=await(await request(base+'/api/status')).json();
  assert.notEqual(status.rest,'offline');assert.doesNotMatch(String(status.error||''),/400|SOLETH/);
  assert.equal(status.actualOrdersEnabled,false);
  // The CoinGecko sample was folded into the own hourly record on disk.
  const saved=JSON.parse(await fs.readFile(path.join(data,'dominance-candles.json'),'utf8'));
  assert.equal(saved.rows.at(-1)[0],Math.floor(Date.now()/H)*H);assert.equal(saved.rows.at(-1)[4],58.42);
  const html=await(await request(base+'/')).text();
  assert.match(html,/id="marketRatios"/);
  const js=await request(base+'/market_ratios_ui.js');assert.equal(js.status,200);await js.arrayBuffer();
 }finally{await stopChild(child);await fs.rm(sandbox,{recursive:true,force:true,maxRetries:8,retryDelay:100})}
});
