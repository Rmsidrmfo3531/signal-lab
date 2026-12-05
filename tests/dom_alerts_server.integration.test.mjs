// 도미넌스·비율 알림 (dom_alerts.mjs) on the real server from mocked public data (CoinGecko /global, Binance spot ratio
// klines) with a fake CVD Telegram bot: scheduled summary sent at a configured KST hour, status on /api/dom-alerts and
// /api/market-ratios, state file written, no secret in status / files / logs; off without the bot or with DOM_ALERTS=off.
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
 const sandbox=await fs.mkdtemp(path.join(os.tmpdir(),'signal-lab-domal-'));
 const project=path.join(sandbox,'project'),data=path.join(sandbox,'user-records'),p=await port(),tgLog=path.join(sandbox,'tg.log');
 await fs.cp(root,project,{recursive:true,filter:src=>!['.env','.git','node_modules','.updates','store.json','scanner_diagnostics.txt'].includes(path.basename(src))});
 await fs.mkdir(data,{recursive:true});
 const child=trackChild(spawn(process.execPath,['--import','./tests/mock_dom_alerts.mjs','server.mjs'],{
  cwd:project,env:{...process.env,LIQ_ALERTS:'off',...env,MOCK_TG_LOG:tgLog,SIGNAL_LAB_DATA_DIR:data,PORT:String(p),HOST:'127.0.0.1',AUTO_UPDATE:'false',TELEGRAM_NEWS_ALERTS:'false'},stdio:'pipe'}));
 let logs='';child.stdout.on('data',d=>logs+=String(d));child.stderr.on('data',d=>logs+=String(d));
 const base=`http://127.0.0.1:${p}`;
 for(let n=0;n<150;n++){try{const r=await request(base+'/api/status');if(r.ok){await r.arrayBuffer();break}}catch{await nap(150)}}
 return {request,base,data,child,sandbox,tgLog,logs:()=>logs};
}
const stop=async s=>{await stopChild(s.child);await fs.rm(s.sandbox,{recursive:true,force:true,maxRetries:8,retryDelay:100})};

test('도미넌스·비율 알림: summary at the configured KST hour to the fake CVD bot, status + state file without secrets',{timeout:90000},async t=>{
 const token='test-dom-cvd-token-not-real',chat='-100777888';
 const kst=new Date(Date.now()+9*3600000),hour=kst.getUTCHours(),minute=kst.getUTCMinutes();
 // Within the 50-minute grace the summary is due now; near the end of an hour only the schedule is checked.
 const dueNow=minute<45;
 const s=await startServer(t,{TELEGRAM_CVD_BOT_TOKEN:token,TELEGRAM_CVD_CHAT_ID:chat,DOM_ALERT_FIRST_DELAY_MS:'300',DOM_REPORT_HOURS:String(dueNow?hour:(hour+2)%24)});
 try{
  let st=null;
  for(let n=0;n<160;n++){st=await(await s.request(s.base+'/api/dom-alerts')).json();if(st.lastEventCheckAt)break;await nap(150)}
  assert.equal(st.ok,true);assert.equal(st.enabled,true,JSON.stringify(st)+' logs='+s.logs().slice(-800));assert.equal(st.reason,'ON');
  assert.equal(st.channel,'CVD');assert.ok(st.lastEventCheckAt>0);assert.equal(st.lastError,null,String(st.lastError));
  if(dueNow){
   assert.equal(st.recent[0]?.kind,'REPORT',JSON.stringify(st));assert.equal(st.recent[0].sent,true);
   const lines=(await fs.readFile(s.tgLog,'utf8')).trim().split('\n').map(l=>JSON.parse(l).text).filter(x=>/도미넌스·비율/.test(x));
   assert.equal(lines.length,1,lines.join('\n---\n'));
   const msg=lines[0];
   assert.match(msg,/📊 <b>도미넌스·비율 정기 요약<\/b>/);
   assert.match(msg,/BTC\.D 58\.42%/);assert.match(msg,/USDT\.D 4\.90%/);assert.match(msg,/스테이블 합 7\.00%/);
   assert.match(msg,/OTHERS 19\.40% .*100 − CoinGecko 상위 5개 합/);
   assert.match(msg,/24h 비교 기록 쌓는 중/,'one CoinGecko sample: no 24h change claimed');
   assert.match(msg,/ETH\/BTC \d/);assert.match(msg,/SOL\/BTC \d/);assert.match(msg,/SOL\/ETH \d/);
   assert.match(msg,/<b>해석<\/b>/);assert.match(msg,/매매 신호 아님/);
   const saved=JSON.parse(await fs.readFile(path.join(s.data,'dom-alerts.json'),'utf8'));
   assert.match(saved.lastReportSlot,new RegExp(` ${String(hour).padStart(2,'0')}$`));
   assert.ok(saved.pairs.ETHBTC.trendBarAt>0);
   assert.doesNotMatch(JSON.stringify(saved),new RegExp(token+'|'+chat));
  }else{
   assert.ok(st.nextReportAt>Date.now());
  }
  const mr=await(await s.request(s.base+'/api/market-ratios')).json();
  assert.equal(mr.domAlerts.enabled,true);assert.ok(Array.isArray(mr.domAlerts.recent));
  assert.doesNotMatch(JSON.stringify(st)+JSON.stringify(mr.domAlerts),new RegExp(token+'|'+chat));
  assert.doesNotMatch(s.logs(),new RegExp(token));
  const status=await(await s.request(s.base+'/api/status')).json();assert.equal(status.actualOrdersEnabled,false);
 }finally{await stop(s)}
});

test('도미넌스·비율 알림: off without the CVD bot / with DOM_ALERTS=off (no read, no file, no message)',{timeout:90000},async t=>{
 for(const [env,reason] of [[{TELEGRAM_CVD_BOT_TOKEN:'',TELEGRAM_CVD_CHAT_ID:''},'NO_CVD_TELEGRAM'],[{TELEGRAM_CVD_BOT_TOKEN:'x-not-real',TELEGRAM_CVD_CHAT_ID:'-1',DOM_ALERTS:'off'},'OFF']]){
  const s=await startServer(t,{...env,DOM_ALERT_FIRST_DELAY_MS:'100'});
  try{
   await nap(800);
   const st=await(await s.request(s.base+'/api/dom-alerts')).json();
   assert.equal(st.enabled,false);assert.equal(st.reason,reason);assert.equal(st.lastEventCheckAt,null);assert.equal(st.nextReportAt,null);
   await assert.rejects(fs.stat(path.join(s.data,'dom-alerts.json')));
   const tg=await fs.readFile(s.tgLog,'utf8').catch(()=>'');assert.doesNotMatch(tg,/도미넌스·비율/);
   const mr=await(await s.request(s.base+'/api/market-ratios')).json();assert.equal(mr.domAlerts.enabled,false);
  }finally{await stop(s)}
 }
});
