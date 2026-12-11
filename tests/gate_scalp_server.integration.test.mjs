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
 const port=await freePort(),sandbox=await fs.mkdtemp(path.join(os.tmpdir(),'gate-scalp-server-'));
 await fs.cp(project,sandbox,{recursive:true,filter:src=>!['.env','.git','node_modules','.updates','store.json','scanner_diagnostics.txt'].includes(path.basename(src))});
 const child=trackChild(spawn(process.execPath,['--import','./tests/mock_runtime.mjs','server.mjs'],{
  cwd:sandbox,env:{...process.env,SIGNAL_LAB_DATA_DIR:path.join(sandbox,'persistent-data'),PORT:String(port),HOST:'127.0.0.1',AUTO_UPDATE:'false',
   UPDATE_MANIFEST_URL:'',TELEGRAM_NEWS_ALERTS:'false',TELEGRAM_BOT_TOKEN:'',TELEGRAM_CHAT_ID:'',TWELVE_DATA_API_KEY:'',...extraEnv},stdio:'pipe'}));
 let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
 const base=`http://127.0.0.1:${port}`,request=(target,options={})=>fetchLocal(base+target,{timeoutMs:20000,...options,signal:t.signal});
 let ready=false;
 for(let i=0;i<150&&!ready;i++){t.signal.throwIfAborted();await nap(80);if(child.exitCode!==null)break;try{const r=await request('/api/status');await r.arrayBuffer();ready=r.ok}catch{}}
 return {ready,request,base,logs:()=>logs,async close(){await stopChild(child);await fs.rm(sandbox,{recursive:true,force:true,maxRetries:8,retryDelay:100})}};
}

// Regression (2026-12-11): with SCALP_GATE_MODE and Gate.io keys set, server.mjs stopped at start-up (ReferenceError) and
// systemd restarted it every 15 s. The server must start with the real-account Gate.io scalp, off until 시작 is pressed.
test('server starts with the real-account Gate.io scalp configured and off',{timeout:40000},async(t)=>{
 const app=await boot(t,{SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP',GATEIO_API_KEY:'test-key-not-real',GATEIO_API_SECRET:'test-secret-not-real',
  SCALP_UNIVERSE_SIZE:'90',SCALP_MAX_SPREAD_PCT:'0.4'});
 try{
  assert.ok(app.ready,app.logs());
  assert.doesNotMatch(app.logs(),/ReferenceError|TypeError|SyntaxError/);
  const r=await app.request('/api/scalp/gate');const g=await r.json();
  assert.equal(r.status,200,JSON.stringify(g));
  assert.equal(g.configured,true);assert.equal(g.mode,'LIVE');assert.equal(g.credentials,true);assert.equal(g.armed,false);
  assert.equal(JSON.stringify(g).includes('test-secret-not-real'),false);
  // Gate 트레일링: there, off by default; 시작 also covers manual positions, 중지 turns it off.
  const tr=await(await app.request('/api/real/gate/trailing')).json();
  assert.equal(tr.trailing.enabled,false);
  const post=body=>app.request('/api/real/gate/trailing',{method:'POST',headers:{'content-type':'application/json',origin:app.base,'sec-fetch-site':'same-origin'},body:JSON.stringify(body)});
  let r2=await post({enabled:true});const on=await r2.json();
  assert.equal(r2.status,200,JSON.stringify(on));assert.equal(on.trailing.enabled,true);assert.equal(on.trailing.applyToManual,true);assert.equal(on.trailing.applyToCopy,false);
  r2=await post({enabled:false});assert.equal((await r2.json()).trailing.enabled,false);
  assert.doesNotMatch(app.logs(),/\[GATE_TRAIL\].*(Reference|Type)Error/);
  // Gate 수동 주문: there, off by default; an order while off is refused before any exchange call; the switch saves.
  const ms=await(await app.request('/api/real/gate/trade/status')).json();
  assert.equal(ms.enabled,false);
  const jpost=(path,body)=>app.request(path,{method:'POST',headers:{'content-type':'application/json',origin:app.base,'sec-fetch-site':'same-origin'},body:JSON.stringify(body)});
  let r3=await jpost('/api/real/gate/trade/order',{confirm:'GATE_MANUAL_ORDER',symbol:'SOLUSDT',side:'BUY',orderType:'MARKET',amount:10,leverage:5,marginMode:'CROSSED'});
  const off=await r3.json();assert.equal(r3.status,409,JSON.stringify(off));assert.equal(off.error,'GATE_MANUAL_OFF');
  r3=await jpost('/api/real/gate/trade/switch',{enabled:true});assert.equal((await r3.json()).enabled,true);
  r3=await jpost('/api/real/gate/trade/switch',{enabled:false});assert.equal((await r3.json()).enabled,false);
  assert.doesNotMatch(app.logs(),/\[GATE_MANUAL\].*(Reference|Type)Error/);
  // Gate 하루 손익 달력: served from the background read (the fake key's read fails, the route still answers).
  const dr=await app.request('/api/real/gate/daily-pnl');const dj=await dr.json();
  assert.equal(dr.status,200,JSON.stringify(dj));assert.equal(typeof dj.daily,'object');assert.ok(dj.daily.byDay&&typeof dj.daily.byDay==='object');
 }finally{await app.close()}
});

// User 2026-12-11 "테스트넷 gate 도 지워줘": an .env still saying SCALP_GATE_MODE=TESTNET with testnet keys must not stop the
// server; the Gate.io scalp just stays off and says why.
test('server starts with the removed Gate.io testnet still in .env; the Gate.io scalp stays off',{timeout:40000},async(t)=>{
 const app=await boot(t,{SCALP_GATE_MODE:'TESTNET',GATEIO_TESTNET_API_KEY:'test-key-not-real',GATEIO_TESTNET_API_SECRET:'test-secret-not-real'});
 try{
  assert.ok(app.ready,app.logs());
  assert.doesNotMatch(app.logs(),/ReferenceError|TypeError|SyntaxError/);
  const g=await(await app.request('/api/scalp/gate')).json();
  assert.equal(g.mode,'OFF');assert.equal(g.armed,false);assert.equal(g.refused,'GATE_TESTNET_REMOVED');
  assert.equal((await app.request('/api/real/gate/trailing')).status,404,'no Gate trailing without the Gate.io real account');
  assert.equal((await app.request('/api/real/gate/trade/status')).status,404,'no Gate manual orders without the Gate.io real account');
  assert.equal((await app.request('/api/real/gate/daily-pnl')).status,404,'no Gate calendar without the Gate.io real account');
  const page=await(await app.request('/')).text();
  assert.doesNotMatch(page,/테스트넷 - Gate/);
 }finally{await app.close()}
});
