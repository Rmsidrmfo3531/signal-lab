import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {runBingxRetire,bingxFiles,isBingxFile,stripBingxEnv,bingxEnvNames,openPositions,bingxRetireSummary,BINGX_RETIRE_HOSTS} from '../bingx_retire.mjs';

const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'bingx-retire-'));
const ok=data=>({ok:true,status:200,json:async()=>({code:0,data})});

function fakeVenue({testnetPositions=[],livePositions=[],liveFails=0}={}){
 const calls=[];let tn=testnetPositions.slice(),liveLeft=liveFails;
 const fetcher=async(url,{method})=>{
  const u=new URL(url),host=u.origin,p=u.pathname,q=Object.fromEntries(u.searchParams);
  calls.push({host,method,path:p,q});
  assert.ok(q.signature&&!url.includes('SECRETVALUE'),'signed, secret never in the URL');
  if(host===BINGX_RETIRE_HOSTS.LIVE){
   assert.equal(method,'GET','the real account is only read');
   if(liveLeft-->0)throw Error('fetch failed');
   return ok(livePositions);
  }
  if(p.endsWith('/positionSide/dual'))return ok({dualSidePosition:'false'});
  if(p.endsWith('/openOrders'))return ok({orders:[{symbol:'BTC-USDT',orderId:7}]});
  if(method==='DELETE')return ok({});
  if(p.endsWith('/user/positions'))return ok(tn);
  if(method==='POST'){tn=tn.filter(r=>r.symbol!==q.symbol);return ok({order:{orderId:1}})}
  throw Error('unexpected '+p);
 };
 return {fetcher,calls};
}

test('file patterns: BingX files only, never Gate or shared files',()=>{
 for(const f of ['scalp-store.json','scalp-store-live.json','scalp-journal.jsonl','scalp-journal-live.1.jsonl','scalp-signals.jsonl','scalp-signals-2026-12-14.jsonl','scalp-signals-live-2026-12-14.1.jsonl','copy-store-live.json',
  'copy-controls.json','live-orders.json','manual-trades-live.json','real-safety.json','testnet-budget.json','testnet-history-reset-2026-11-18.json',
  'testnet-pnl-reset-manual.json','readiness.json','live-readiness.json','crime-radar-state.json','pump-alerts.json','halt-all-2026-12-03.done'])assert.ok(isBingxFile(f),f);
 for(const f of ['store.json','scalp-store-gate-live.json','scalp-journal-gate-live.jsonl','scalp-signals-gate-live.jsonl','gate-paper.json','gate-manual-trades-live.json',
  'account-alerts.json','scalp-signals-gate-live-2026-12-14.jsonl','scalp-journal-gate-live.jsonl','scalp-store-gate-live.json','rearm-after-update.json','long-study-state.json','cvd-sr-alerts.json','.env','bingx-retired.json'])assert.ok(!isBingxFile(f),f);
});

test('env: every BINGX_ line is removed, other lines and the file mode stay',()=>{
 const dir=tmp(),env=path.join(dir,'.env');
 fs.writeFileSync(env,'GATEIO_API_KEY=g\nBINGX_API_KEY=SECRETVALUE\nexport BINGX_API_SECRET=SECRETVALUE\n# BINGX_API_KEY note\nSCALP_GATE_MODE=LIVE\nBINGX_TESTNET_API_KEY=x\n',{mode:0o600});
 fs.chmodSync(env,0o600);
 assert.deepEqual(bingxEnvNames(fs.readFileSync(env,'utf8')),['BINGX_API_KEY','BINGX_API_SECRET','BINGX_TESTNET_API_KEY']);
 assert.deepEqual(stripBingxEnv(env),['BINGX_API_KEY','BINGX_API_SECRET','BINGX_TESTNET_API_KEY']);
 assert.equal(fs.readFileSync(env,'utf8'),'GATEIO_API_KEY=g\n# BINGX_API_KEY note\nSCALP_GATE_MODE=LIVE\n');
 if(process.platform!=='win32')assert.equal(fs.statSync(env).mode&0o777,0o600); // Windows has no POSIX file modes
 assert.deepEqual(stripBingxEnv(env),[]);
 assert.deepEqual(stripBingxEnv(path.join(dir,'missing.env')),[]);
});

test('openPositions reads one-way and hedge rows',()=>{
 assert.deepEqual(openPositions([{symbol:'A-USDT',positionAmt:'-2',positionSide:'BOTH'},{symbol:'B-USDT',positionAmt:'0'},{symbol:'C-USDT',positionAmt:'3',positionSide:'SHORT'}]),
  [{venueSymbol:'A-USDT',direction:'SHORT',size:2,positionSide:'BOTH'},{venueSymbol:'C-USDT',direction:'SHORT',size:3,positionSide:'SHORT'}]);
 assert.equal(openPositions({}),null);
});

test('full run: testnet closed, records archived then deleted, keys removed after a flat real-account read',async()=>{
 const dir=tmp(),envPath=path.join(dir,'.env');
 fs.writeFileSync(envPath,'BINGX_API_KEY=SECRETVALUE\nBINGX_API_SECRET=SECRETVALUE\nGATEIO_API_KEY=g\n',{mode:0o600});
 for(const f of ['scalp-store.json','scalp-journal.jsonl','copy-store-live.json','scalp-store-gate-live.json','store.json'])fs.writeFileSync(path.join(dir,f),'{"x":1}');
 fs.writeFileSync(path.join(dir,'copy.session'),'telegram');
 const env={BINGX_API_KEY:'SECRETVALUE',BINGX_API_SECRET:'SECRETVALUE',GATEIO_API_KEY:'g'};
 const v=fakeVenue({testnetPositions:[{symbol:'ETH-USDT',positionAmt:'1.5',positionSide:'BOTH'},{symbol:'SOL-USDT',positionAmt:'-4',positionSide:'BOTH'}]});
 const m=await runBingxRetire({dir,envPath,env,fetcher:v.fetcher,sleep:async()=>{},now:()=>Date.UTC(2026,11,16,0,0)});
 assert.equal(m.testnet.state,'flat');
 assert.deepEqual(m.testnet.closed.map(x=>x.symbol),['ETH-USDT','SOL-USDT']);
 const closes=v.calls.filter(c=>c.method==='POST');
 assert.deepEqual(closes.map(c=>[c.q.side,c.q.reduceOnly,c.q.type]),[['SELL','true','MARKET'],['BUY','true','MARKET']]);
 assert.ok(v.calls.every(c=>c.method==='GET'||c.host===BINGX_RETIRE_HOSTS.TESTNET),'orders only on the testnet host');
 assert.equal(m.live.state,'flat');
 assert.deepEqual(m.keys.removed,['BINGX_API_KEY','BINGX_API_SECRET']);
 assert.equal(fs.readFileSync(envPath,'utf8'),'GATEIO_API_KEY=g\n');
 assert.deepEqual(Object.keys(env),['GATEIO_API_KEY']);
 assert.equal(m.archive.archive,'archive/bingx-20261216-0900.tar.gz');
 assert.deepEqual(m.archive.files,['copy-store-live.json','scalp-journal.jsonl','scalp-store.json']);
 assert.equal(m.archive.sessionsDeleted,1);
 const listed=execFileSync('tar',['-tzf',path.join(dir,m.archive.archive)]).toString().trim().split(/\r?\n/).sort();
 assert.deepEqual(listed,['copy-store-live.json','scalp-journal.jsonl','scalp-store.json']);
 assert.deepEqual(bingxFiles(dir),[]);
 for(const f of ['scalp-store-gate-live.json','store.json'])assert.ok(fs.existsSync(path.join(dir,f)),f+' kept');
 assert.ok(!fs.existsSync(path.join(dir,'copy.session')));
 const marker=fs.readFileSync(path.join(dir,'bingx-retired.json'),'utf8');
 assert.ok(!marker.includes('SECRETVALUE'));
 assert.ok(bingxRetireSummary(dir).doneAt);
 // Done once: a second run changes nothing and calls nothing.
 const again=fakeVenue();
 await runBingxRetire({dir,envPath,env:{BINGX_API_KEY:'k',BINGX_API_SECRET:'s'},fetcher:again.fetcher,sleep:async()=>{}});
 assert.equal(again.calls.length,0);
});

test('keys are kept when the real account holds a position or cannot be read',async()=>{
 for(const [opts,state] of [[{livePositions:[{symbol:'BTC-USDT',positionAmt:'0.01',positionSide:'LONG'}]},'positions'],[{liveFails:99},'unreadable']]){
  const dir=tmp(),envPath=path.join(dir,'.env');
  fs.writeFileSync(envPath,'BINGX_API_KEY=SECRETVALUE\nBINGX_API_SECRET=SECRETVALUE\n');
  const v=fakeVenue(opts);
  const m=await runBingxRetire({dir,envPath,env:{BINGX_API_KEY:'SECRETVALUE',BINGX_API_SECRET:'SECRETVALUE'},fetcher:v.fetcher,sleep:async()=>{},tries:2});
  assert.equal(m.live.state,state);
  assert.equal(m.keys.kept,true);
  assert.match(fs.readFileSync(envPath,'utf8'),/BINGX_API_KEY/);
  assert.ok(v.calls.filter(c=>c.host===BINGX_RETIRE_HOSTS.LIVE).every(c=>c.method==='GET'));
 }
});

test('a testnet position that will not close is reported after the tries, and the rest still runs',async()=>{
 const dir=tmp(),envPath=path.join(dir,'.env');fs.writeFileSync(envPath,'BINGX_API_KEY=k\nBINGX_API_SECRET=s\n');
 const v=fakeVenue({testnetPositions:[{symbol:'X-USDT',positionAmt:'1',positionSide:'BOTH'}]});
 const stuck=async(url,o)=>o.method==='POST'?{ok:true,status:200,json:async()=>({code:101208,msg:'no'})}:v.fetcher(url,o);
 const m=await runBingxRetire({dir,envPath,env:{BINGX_API_KEY:'k',BINGX_API_SECRET:'s'},fetcher:stuck,sleep:async()=>{},tries:2});
 assert.equal(m.testnet.state,'left');
 assert.equal(m.testnet.left[0].venueSymbol,'X-USDT');
 assert.equal(m.testnet.attempts,2);
 assert.equal(m.live.state,'flat');
 assert.ok(m.doneAt);
});

test('no BingX key: nothing is called, records are still archived',async()=>{
 const dir=tmp();fs.writeFileSync(path.join(dir,'live-orders.json'),'{}');
 const v=fakeVenue();
 const m=await runBingxRetire({dir,envPath:path.join(dir,'.env'),env:{},fetcher:v.fetcher,sleep:async()=>{}});
 assert.equal(v.calls.length,0);
 assert.equal(m.testnet.state,'no-key');
 assert.equal(m.live.state,'no-key');
 assert.deepEqual(m.archive.files,['live-orders.json']);
 assert.deepEqual(m.keys.removed,[]);
});
