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

async function startServer(t,env){
 const request=(input,options={})=>fetchLocal(input,{...options,signal:t.signal});
 const sandbox=await fs.mkdtemp(path.join(os.tmpdir(),'signal-lab-liqhm-'));
 const project=path.join(sandbox,'project'),data=path.join(sandbox,'user-records'),p=await port();
 await fs.cp(root,project,{recursive:true,filter:src=>!['.env','.git','node_modules','.updates','store.json','scanner_diagnostics.txt'].includes(path.basename(src))});
 await fs.mkdir(data,{recursive:true});
 const child=trackChild(spawn(process.execPath,['--import','./tests/mock_liq_heatmap.mjs','server.mjs'],{
  cwd:project,env:{...process.env,...env,SIGNAL_LAB_DATA_DIR:data,PORT:String(p),HOST:'127.0.0.1',AUTO_UPDATE:'false',TELEGRAM_NEWS_ALERTS:'false'},stdio:'pipe'}));
 let logs='';child.stdout.on('data',d=>logs+=String(d));child.stderr.on('data',d=>logs+=String(d));
 const base=`http://127.0.0.1:${p}`;
 for(let n=0;n<150;n++){try{const r=await request(base+'/api/status');if(r.ok){await r.arrayBuffer();break}}catch{await nap(150)}}
 return {request,base,data,child,sandbox,logs:()=>logs};
}

test('GET /api/liq-heatmap: estimate columns + Gate.io real liquidation dots from mocked public data, snapshot file written, bad input 400',{timeout:60000},async t=>{
 const s=await startServer(t,{});
 try{
  const r=await s.request(s.base+'/api/liq-heatmap?symbol=btc&interval=1h');
  const body=await r.json();
  assert.equal(r.status,200,JSON.stringify(body).slice(0,300)+' logs='+s.logs().slice(-600));
  assert.equal(body.ok,true);assert.equal(body.symbol,'BTCUSDT');assert.equal(body.interval,'1h');assert.equal(body.isEstimated,true);
  assert.equal(body.source,'BINANCE');
  assert.equal(body.range,'3d');
  assert.equal(body.columns.length,73);assert.equal(body.columns.at(-1).src,'live');
  assert.equal(body.shortUsd.length,73);assert.equal(body.longUsd[0].length,60);
  assert.ok(body.maxCellUsd>0);
  assert.ok(body.liquidationMap?.nearestLongMagnet||body.liquidationMap?.nearestShortMagnet);
  assert.equal(body.realLiquidations.available,true);
  // 추정 청산맵 분포 (bars + KPI + TOP 5): read-only fields from the same snapshot.
  const d=body.distribution;
  assert.equal(d.isEstimated,true);assert.equal(d.bins.length,50);assert.equal(d.interval,'1h');
  assert.ok(d.totals.longUsd>0&&d.totals.shortUsd>0);assert.ok(d.maxLong.usd>0&&d.maxShort.usd>0);
  assert.ok(d.topLong.length<=5&&d.topShort.length<=5);
  assert.ok(d.oiUsd>0);assert.equal(d.lsrSource,'TOP_TRADER');assert.ok(d.longSharePct>50);
  const dj=await s.request(s.base+'/liq_dist_ui.js');assert.equal(dj.status,200);assert.match(await dj.text(),/export function liqDistSvg/);
  assert.ok(body.realLiquidations.dots.length>0);
  assert.ok(body.realLiquidations.dots.every(d=>['LONG_LIQ','SHORT_LIQ'].includes(d.side)&&d.usd>0&&d.price>0));
  // The live estimate is saved (first write is immediate) under the data folder, keyed at the bar in progress.
  const saved=JSON.parse(await fs.readFile(path.join(s.data,'liq-heatmap-snapshots.json'),'utf8'));
  assert.equal(saved.keys['BTCUSDT|1h'].list.at(-1).t,body.columns.at(-1).t);
  for(const [q,err] of [['symbol=BTCUSDT&interval=1m','INVALID_INTERVAL'],['interval=5m&range=180d','INVALID_RANGE'],['interval=1d&range=','INVALID_RANGE'],['symbol='+'A'.repeat(30)+'&interval=1h','INVALID_SYMBOL']]){
   const bad=await s.request(s.base+'/api/liq-heatmap?'+q);assert.equal(bad.status,400);assert.equal((await bad.json()).error,err);
  }
  for (const [interval, range, count] of [['5m','24h',288],['15m','3d',288],['1h','12d',288],['4h','30d',180],['1d','180d',180]]) {
   const extended=await s.request(`${s.base}/api/liq-heatmap?symbol=BTCUSDT&interval=${interval}&range=${range}`);
   assert.equal(extended.status,200);
   const heat=await extended.json();
   assert.equal(heat.range,range);
   assert.equal(heat.history.requestedColumns,count);
   assert.equal(heat.history.availableColumns,count);
   assert.equal(heat.columns.length,count+1);
   assert.equal(heat.columns.at(-1).t-heat.columns[0].t,count*heat.intervalMs);
   if(interval==='1d'){
    assert.equal(heat.history.volumeProxyColumns,150);
    assert.equal(heat.columns[149].oiBasis,'VOLUME_PROXY');
    assert.equal(heat.columns[150].oiBasis,'HISTORICAL_OI');
    assert.equal(heat.realLiquidations.coveredColumns,40);
    assert.ok(heat.realLiquidations.dots.every(dot=>dot.t>=heat.columns[140].t));
   }
  }
  const js=await s.request(s.base+'/liq_heatmap_ui.js');assert.equal(js.status,200);assert.match(await js.text(),/export function drawLiqHeatmap/);
  const status=await(await s.request(s.base+'/api/status')).json();
  assert.equal(status.actualOrdersEnabled,false);
 }finally{await stopChild(s.child);await fs.rm(s.sandbox,{recursive:true,force:true,maxRetries:8,retryDelay:100})}
});

test('GET /api/liq-heatmap: every public read failing → 502 for this screen only, server keeps answering; no liquidations → empty dots',{timeout:60000},async t=>{
 const s=await startServer(t,{MOCK_LIQ_FAIL:'1'});
 try{
  const r=await s.request(s.base+'/api/liq-heatmap?symbol=ETHUSDT&interval=4h');
  assert.equal(r.status,502);
  const body=await r.json();assert.equal(body.ok,false);assert.match(body.error,/ORDERFLOW_UNAVAILABLE/);
  const status=await s.request(s.base+'/api/status');assert.equal(status.status,200);await status.arrayBuffer();
 }finally{await stopChild(s.child);await fs.rm(s.sandbox,{recursive:true,force:true,maxRetries:8,retryDelay:100})}
 const s2=await startServer(t,{MOCK_LIQ_NO_LIQ:'1'});
 try{
  const body=await(await s2.request(s2.base+'/api/liq-heatmap?symbol=BTCUSDT&interval=15m')).json();
  assert.equal(body.ok,true);assert.deepEqual(body.realLiquidations.dots,[]);assert.ok(body.columns.length>1);
  assert.equal(body.realLiquidations.coveredColumns,72);
 }finally{await stopChild(s2.child);await fs.rm(s2.sandbox,{recursive:true,force:true,maxRetries:8,retryDelay:100})}
});

// 청산 근접 알림 (liq_alerts.mjs): runs on the server from mocked public data with a fake CVD bot (mock_network answers
// api.telegram.org), status on /api/liq-alerts and in /api/liq-heatmap; off without the CVD bot or with LIQ_ALERTS=off.
test('청산 근접 알림: server round over BTC/ETH/SOL with a fake CVD bot, state file written; off without the bot / LIQ_ALERTS=off',{timeout:90000},async t=>{
 const token='test-cvd-token-not-real';
 const s=await startServer(t,{TELEGRAM_CVD_BOT_TOKEN:token,TELEGRAM_CVD_CHAT_ID:'-100200300',LIQ_ALERT_FIRST_DELAY_MS:'300'});
 try{
  let st=null;
  for(let n=0;n<100;n++){st=await(await s.request(s.base+'/api/liq-alerts')).json();if(st.lastCheckAt)break;await nap(150)}
  assert.equal(st.ok,true);assert.equal(st.enabled,true,JSON.stringify(st)+' logs='+s.logs().slice(-600));assert.equal(st.reason,'ON');
  assert.ok(st.lastCheckAt>0);assert.deepEqual(st.symbols.slice(0,3),['BTCUSDT','ETHUSDT','SOLUSDT']);
  assert.equal(st.proximityPct,1);assert.equal(st.interval,'1h');assert.equal(st.lastError,null,String(st.lastError));
  assert.ok(Array.isArray(st.recent));
  const saved=JSON.parse(await fs.readFile(path.join(s.data,'liq-alerts.json'),'utf8'));
  assert.ok(saved.symbols.BTCUSDT&&saved.symbols.BTCUSDT.checkedAt>0);
  const hm=await(await s.request(s.base+'/api/liq-heatmap?symbol=BTCUSDT&interval=1h')).json();
  assert.equal(hm.liqAlerts.enabled,true);
  assert.doesNotMatch(JSON.stringify(st)+JSON.stringify(hm.liqAlerts)+JSON.stringify(saved),new RegExp(token+'|-100200300'));
  assert.doesNotMatch(s.logs(),new RegExp(token));
  const status=await(await s.request(s.base+'/api/status')).json();assert.equal(status.actualOrdersEnabled,false);
 }finally{await stopChild(s.child);await fs.rm(s.sandbox,{recursive:true,force:true,maxRetries:8,retryDelay:100})}
 for(const [env,reason] of [[{TELEGRAM_CVD_BOT_TOKEN:'',TELEGRAM_CVD_CHAT_ID:''},'NO_CVD_TELEGRAM'],[{TELEGRAM_CVD_BOT_TOKEN:token,TELEGRAM_CVD_CHAT_ID:'-1',LIQ_ALERTS:'off'},'OFF']]){
  const s2=await startServer(t,{...env,LIQ_ALERT_FIRST_DELAY_MS:'100'});
  try{
   await nap(600);
   const st=await(await s2.request(s2.base+'/api/liq-alerts')).json();
   assert.equal(st.enabled,false);assert.equal(st.reason,reason);assert.equal(st.lastCheckAt,null);
   await assert.rejects(fs.stat(path.join(s2.data,'liq-alerts.json')));
  }finally{await stopChild(s2.child);await fs.rm(s2.sandbox,{recursive:true,force:true,maxRetries:8,retryDelay:100})}
 }
});
