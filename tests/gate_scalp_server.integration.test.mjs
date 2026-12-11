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

// Regression (2026-12-11): with SCALP_GATE_MODE and Gate.io keys set, server.mjs stopped at start-up (ReferenceError) and
// systemd restarted it every 15 s. The server must start, and the Gate.io testnet scalp must use the BingX testnet scalp's
// settings and its own testnet budget.
test('server starts with the Gate.io testnet scalp on and reports it with the BingX testnet settings',{timeout:40000},async(t)=>{
 const port=await freePort(),sandbox=await fs.mkdtemp(path.join(os.tmpdir(),'gate-scalp-server-'));
 await fs.cp(project,sandbox,{recursive:true,filter:src=>!['.env','.git','node_modules','.updates','store.json','scanner_diagnostics.txt'].includes(path.basename(src))});
 const child=trackChild(spawn(process.execPath,['--import','./tests/mock_runtime.mjs','server.mjs'],{
  cwd:sandbox,env:{...process.env,SIGNAL_LAB_DATA_DIR:path.join(sandbox,'persistent-data'),PORT:String(port),HOST:'127.0.0.1',AUTO_UPDATE:'false',
   UPDATE_MANIFEST_URL:'',TELEGRAM_NEWS_ALERTS:'false',TELEGRAM_BOT_TOKEN:'',TELEGRAM_CHAT_ID:'',TWELVE_DATA_API_KEY:'',
   SCALP_GATE_MODE:'TESTNET',GATEIO_TESTNET_API_KEY:'test-key-not-real',GATEIO_TESTNET_API_SECRET:'test-secret-not-real',
   SCALP_UNIVERSE_SIZE:'90',SCALP_MAX_SPREAD_PCT:'0.4'},stdio:'pipe'}));
 let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
 const base=`http://127.0.0.1:${port}`,request=(target,options={})=>fetchLocal(base+target,{timeoutMs:20000,...options,signal:t.signal});
 try{
  let ready=false;
  for(let i=0;i<150&&!ready;i++){t.signal.throwIfAborted();await nap(80);if(child.exitCode!==null)break;try{const r=await request('/api/status');await r.arrayBuffer();ready=r.ok}catch{}}
  assert.ok(ready,logs);
  assert.doesNotMatch(logs,/ReferenceError|TypeError/);
  const r=await request('/api/scalp/gate');const g=await r.json();
  assert.equal(r.status,200,JSON.stringify(g));
  assert.equal(g.configured,true);assert.equal(g.mode,'TESTNET');assert.equal(g.credentials,true);assert.equal(g.armed,false);
  assert.equal(g.settings.universeSize,90,'follows SCALP_UNIVERSE_SIZE like the BingX testnet scalp');
  assert.equal(g.settings.sharedBudget,true,'the Gate.io testnet budget is on');
  assert.equal(JSON.stringify(g).includes('test-secret-not-real'),false);
 }finally{await stopChild(child);await fs.rm(sandbox,{recursive:true,force:true,maxRetries:8,retryDelay:100})}
});
