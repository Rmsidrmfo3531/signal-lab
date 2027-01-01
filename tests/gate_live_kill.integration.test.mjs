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

// 전체 매매 정지 switches the real-account Gate.io scalp off (the Gate.io testnet was removed on 2026-12-11; BingX's
// /api/live/kill went with BingX on 2026-12-16, so the halt-all route is the one stop for every automatic trade).
test('전체 매매 정지 (/api/trading/halt-all) switches the real-account Gate.io scalp off',{timeout:40000},async t=>{
 const app=await boot(t,{SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP',GATEIO_API_KEY:'gateKEYvalue0123456789abcdef',GATEIO_API_SECRET:'gateSECRETvalue0123456789abcdef'});
 try{
  const armed=await post(app,'/api/scalp/gate/arm',{confirm:'SCALP_GATE_ARM'});
  assert.equal(armed.status,200,app.logs());await armed.arrayBuffer();
  assert.equal((await(await app.request('/api/scalp/gate')).json()).armed,true);
  const killed=await post(app,'/api/trading/halt-all',{});assert.equal(killed.status,200);await killed.arrayBuffer();
  const after=await(await app.request('/api/scalp/gate')).json();
  assert.equal(after.mode,'LIVE');assert.equal(after.armed,false,'전체 매매 정지 turns the real-account Gate.io scalp off');
  // Default env (without GATE_PAPER=on): legacy gatePaper and 33-book ladder/grow/grid are OFF, while 4-arm reversalTrial stays ON.
  const paperSt=await(await app.request('/api/gate/paper')).json();
  assert.equal(paperSt.enabled,false);
  const stratSt=await(await app.request('/api/shadow/gate/strategies')).json();
  assert.equal(stratSt.enabled,true);assert.equal(stratSt.legacyRetired,true);
  assert.equal(stratSt.ladder,null);assert.equal(stratSt.grow,null);assert.equal(stratSt.grid,null);
  const revSt=await(await app.request('/api/shadow/gate/strategies?view=reversal')).json();
  assert.equal(revSt.reversal.enabled,true);assert.notEqual(revSt.reversal.error,'MODULE_FAILED');
 }finally{await app.close()}
});

test('direction buttons change only the Gate live direction and cannot arm it',{timeout:40000},async t=>{
 const app=await boot(t,{SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP',GATE_PAPER:'on',GATEIO_API_KEY:'gateKEYvalue0123456789abcdef',GATEIO_API_SECRET:'gateSECRETvalue0123456789abcdef'});
 try{
  const live='/api/scalp/gate',paper='/api/gate/paper';
  const set=async (path,confirm,revision,mode)=>{const res=await post(app,path+'/direction',{confirm,revision,mode});return [res.status,await res.json()]};
  const read=async path=>(await app.request(path)).json();
  assert.equal((await set(live,'GATE_PAPER_DIRECTION',0,'LONG'))[0],400);
  assert.equal((await set(live,'GATE_LIVE_DIRECTION',0,'BOTH'))[0],400);
  assert.equal((await set(live,'GATE_LIVE_DIRECTION',0,'LONG'))[0],200);
  assert.equal((await set(live,'GATE_LIVE_DIRECTION',0,'SHORT'))[0],409);
  assert.equal((await read(paper)).directionPreference,undefined);
  const pair='/api/shadow/gate/slots',comparison=await read(pair);
  assert.equal(comparison.enabled,false);assert.equal(comparison.directionPreference,undefined);
  const strat='/api/shadow/gate/strategies',stratSt=await read(strat);
  assert.equal(stratSt.enabled,true);assert.equal(stratSt.legacyRetired,true);assert.equal(stratSt.directionPreference,undefined);
  const target=strat+'?view=reversal',panel=await read(target);
  assert.deepEqual(Object.keys(panel).sort(),['history','reversal','scanAt','stream']);
  assert.equal(panel.reversal.enabled,true);assert.notEqual(panel.reversal.error,'MODULE_FAILED');
  assert.equal(panel.history,null);
  assert.notEqual((await post(app,target,{enabled:true})).status,200);
  const revAudit='/api/shadow/gate/reversal-audit',revAuditSt=await read(revAudit);
  assert.equal(revAuditSt.enabled,true);assert.equal(revAuditSt.version,1);assert.equal(typeof revAuditSt.runId,'string');
  assert.notEqual((await post(app,revAudit,{enabled:false})).status,200);
  const quality='/api/shadow/gate/entry-quality',probe=await read(quality);
  assert.equal(probe.enabled,true);assert.equal(probe.observations,0);assert.equal(probe.variants.length,15);
  assert.notEqual((await post(app,quality,{mode:'LIVE'})).status,200);
  assert.notEqual((await post(app,pair,{mode:'LONG'})).status,200);
  assert.notEqual((await set(paper,'GATE_PAPER_DIRECTION',0,'SHORT'))[0],200);
  const st=await read(live);
  assert.equal(st.directionPreference.mode,'LONG');assert.equal(st.armed,false);
  assert.equal((await set(live,'GATE_LIVE_DIRECTION',1,'AUTO'))[1].preference.mode,'AUTO');
  assert.equal((await read(paper)).directionPreference,undefined);
 }finally{await app.close()}
});
