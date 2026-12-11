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
const project=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
async function freePort(){const socket=net.createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));return port}
const nap=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function boot(t,extraEnv){
 const port=await freePort(),sandbox=await fs.mkdtemp(path.join(os.tmpdir(),'gate-kill-'));
 await fs.cp(project,sandbox,{recursive:true,filter:src=>!['.env','.git','node_modules','.updates','store.json','scanner_diagnostics.txt'].includes(path.basename(src))});
 const env={...process.env,SIGNAL_LAB_DATA_DIR:path.join(sandbox,'data'),PORT:String(port),HOST:'127.0.0.1',AUTO_UPDATE:'false',UPDATE_MANIFEST_URL:'',
  TELEGRAM_NEWS_ALERTS:'false',TELEGRAM_BOT_TOKEN:'',TELEGRAM_CHAT_ID:'',TWELVE_DATA_API_KEY:'',...extraEnv};
 const child=trackChild(spawn(process.execPath,['--import','./tests/mock_runtime.mjs','server.mjs'],{cwd:sandbox,env,stdio:'pipe'}));
 let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
 const base=`http://127.0.0.1:${port}`,request=(target,options={})=>fetchLocal(base+target,{...options,signal:t.signal});
 let ready=false;for(let i=0;i<100&&!ready;i++){await nap(80);try{const r=await request('/api/status');await r.arrayBuffer();ready=r.ok}catch{}}
 assert.ok(ready,logs);
 return {request,base,logs:()=>logs,async close(){await stopChild(child);await fs.rm(sandbox,{recursive:true,force:true,maxRetries:8,retryDelay:100})}};
}
const post=(app,target,body)=>app.request(target,{method:'POST',headers:{'content-type':'application/json',origin:app.base,'sec-fetch-site':'same-origin'},body:JSON.stringify(body)});

// User 2026-12-11 "둘 다 맞추기": 긴급 정지 switches the Gate.io testnet scalp off too, as it does the BingX testnet scalp.
test('긴급 정지 (/api/live/kill) switches the Gate.io testnet scalp off',{timeout:40000},async t=>{
 const app=await boot(t,{LIVE_TRADING_MODE:'TESTNET',BINGX_API_KEY:'bingxKEYvalue0123456789abcdef',BINGX_API_SECRET:'bingxSECRETvalue0123456789abcdef',
  SCALP_GATE_MODE:'TESTNET',GATEIO_TESTNET_API_KEY:'gateKEYvalue0123456789abcdef',GATEIO_TESTNET_API_SECRET:'gateSECRETvalue0123456789abcdef'});
 try{
  const armed=await post(app,'/api/scalp/gate/arm',{confirm:'SCALP_GATE_ARM'});
  assert.equal(armed.status,200,app.logs());
  assert.equal((await(await app.request('/api/scalp/gate')).json()).armed,true);
  const killed=await post(app,'/api/live/kill',{});assert.equal(killed.status,200);await killed.arrayBuffer();
  const after=await(await app.request('/api/scalp/gate')).json();
  assert.equal(after.mode,'TESTNET');assert.equal(after.armed,false,'긴급 정지 turns the Gate.io testnet scalp off');
 }finally{await app.close()}
});
