// 주도권 변경 알림 (lead_alerts.mjs) on the real server from mocked public data with a fake CVD Telegram bot: monitor on
// with the bot (status on /api/lead-alerts and /api/market-ratios, checks run, no secret in status / logs, no order
// path), off without the bot or with LEAD_ALERTS=off (no check, no file, no message).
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
 const sandbox=await fs.mkdtemp(path.join(os.tmpdir(),'signal-lab-leadal-'));
 const project=path.join(sandbox,'project'),data=path.join(sandbox,'user-records'),p=await port(),tgLog=path.join(sandbox,'tg.log');
 await fs.cp(root,project,{recursive:true,filter:src=>!['.env','.git','node_modules','.updates','store.json','scanner_diagnostics.txt'].includes(path.basename(src))});
 await fs.mkdir(data,{recursive:true});
 const child=trackChild(spawn(process.execPath,['--import','./tests/mock_dom_alerts.mjs','server.mjs'],{
  cwd:project,env:{...process.env,LIQ_ALERTS:'off',DOM_ALERTS:'off',...env,MOCK_TG_LOG:tgLog,SIGNAL_LAB_DATA_DIR:data,PORT:String(p),HOST:'127.0.0.1',AUTO_UPDATE:'false',TELEGRAM_NEWS_ALERTS:'false'},stdio:'pipe'}));
 let logs='';child.stdout.on('data',d=>logs+=String(d));child.stderr.on('data',d=>logs+=String(d));
 const base=`http://127.0.0.1:${p}`;
 for(let n=0;n<150;n++){try{const r=await request(base+'/api/status');if(r.ok){await r.arrayBuffer();break}}catch{await nap(150)}}
 return {request,base,data,child,sandbox,tgLog,logs:()=>logs};
}
const stop=async s=>{await stopChild(s.child);await fs.rm(s.sandbox,{recursive:true,force:true,maxRetries:8,retryDelay:100})};

test('주도권 알림: on with the fake CVD bot, status on /api/lead-alerts and /api/market-ratios without secrets',{timeout:90000},async t=>{
 const token='test-lead-cvd-token-not-real',chat='-100777999';
 const s=await startServer(t,{TELEGRAM_CVD_BOT_TOKEN:token,TELEGRAM_CVD_CHAT_ID:chat,LEAD_ALERT_FIRST_DELAY_MS:'300',LEAD_ALERT_HOLD_MIN:'5',LEAD_ALERT_TFS:'1h,4h'});
 try{
  let st=null;
  for(let n=0;n<160;n++){st=await(await s.request(s.base+'/api/lead-alerts')).json();if(st.lastCheckAt)break;await nap(150)}
  assert.equal(st.ok,true);assert.equal(st.enabled,true,JSON.stringify(st)+' logs='+s.logs().slice(-800));assert.equal(st.reason,'ON');
  assert.equal(st.channel,'CVD');assert.ok(st.lastCheckAt>0,JSON.stringify(st));
  assert.deepEqual(st.tfs,['1h','4h']);assert.equal(st.holdMin,5);assert.equal(st.minGapPct,0.15);assert.equal(st.cooldownMin,20);assert.equal(st.maxPerDay,12);
  assert.deepEqual(st.minGapPoints,{'1h':9.75,'4h':2.52});
  assert.equal(st.alertsToday,0,'first run only sets a baseline');
  const mr=await(await s.request(s.base+'/api/market-ratios')).json();
  assert.equal(mr.leadAlerts.enabled,true);assert.ok(Array.isArray(mr.leadAlerts.recent));
  assert.ok(mr.leader?.live==null||mr.leader.live.tf,'server card carries per-timeframe ranking');
  assert.doesNotMatch(JSON.stringify(st)+JSON.stringify(mr.leadAlerts),new RegExp(token+'|'+chat));
  assert.doesNotMatch(s.logs(),new RegExp(token));
  const tg=await fs.readFile(s.tgLog,'utf8').catch(()=>'');assert.doesNotMatch(tg,/주도권 변경/,'no message without a confirmed change');
  const status=await(await s.request(s.base+'/api/status')).json();assert.equal(status.actualOrdersEnabled,false);
 }finally{await stop(s)}
});

test('주도권 알림: off without the CVD bot / with LEAD_ALERTS=off (no check, no file, no message)',{timeout:90000},async t=>{
 for(const [env,reason] of [[{TELEGRAM_CVD_BOT_TOKEN:'',TELEGRAM_CVD_CHAT_ID:''},'NO_CVD_TELEGRAM'],[{TELEGRAM_CVD_BOT_TOKEN:'x-not-real',TELEGRAM_CVD_CHAT_ID:'-1',LEAD_ALERTS:'off'},'OFF']]){
  const s=await startServer(t,{...env,LEAD_ALERT_FIRST_DELAY_MS:'100'});
  try{
   await nap(800);
   const st=await(await s.request(s.base+'/api/lead-alerts')).json();
   assert.equal(st.enabled,false);assert.equal(st.reason,reason);assert.equal(st.lastCheckAt,null);
   await assert.rejects(fs.stat(path.join(s.data,'lead-alerts.json')));
   const tg=await fs.readFile(s.tgLog,'utf8').catch(()=>'');assert.doesNotMatch(tg,/주도권/);
   const mr=await(await s.request(s.base+'/api/market-ratios')).json();assert.equal(mr.leadAlerts.enabled,false);
  }finally{await stop(s)}
 }
});
