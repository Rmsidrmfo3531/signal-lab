// Daily results upload with the real-account Gate.io scalp (the Gate.io testnet was removed on 2026-12-11; the daily check
// now watches the real-account Gate.io scalp). Read only: the files, the ledger summary and the latency block.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {appendJsonl,signalsPath,scalpReportFiles,scalpLatencyReport,journalLine} from '../scalp_journal.mjs';
import {buildReport,pushReport} from '../reports_push.mjs';

const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'reports-gate-'));

test('Gate.io scalp files go under scalp-gate/ next to the BingX scalp/ files, and are pushed with the report',async()=>{
 const dir=tmp(),now=Date.parse('2026-12-11T05:00:00Z'),at=Date.parse('2026-12-11T01:10:00Z');
 const jf=path.join(dir,'scalp-journal-gate.jsonl'),sf=path.join(dir,'scalp-signals-gate.jsonl');
 appendJsonl(jf,journalLine({id:'g1',symbol:'BTCUSDT',venueSymbol:'BTC_USDT',direction:'LONG',barAt:at-5000,openedAt:at,closedAt:at+600000,avg:100,filled:1,
  entry:100,closeReason:'LADDER_TP',netUSD:1.5,estimate:{netUSD:1.5}}));
 appendJsonl(signalsPath(sf,now-1000),{at:now-1000,symbol:'ETHUSDT',venueSymbol:'ETH_USDT',entered:false,reason:'SPREAD_TOO_WIDE'});
 const gate=scalpReportFiles({journalFile:jf,signalsFile:sf,now,dir:'scalp-gate'});
 assert.deepEqual(Object.keys(gate.files).sort(),['scalp-gate/signals-2026-12-11.jsonl','scalp-gate/trades.jsonl']);
 const trade=JSON.parse(gate.files['scalp-gate/trades.jsonl'].trim());
 assert.equal(trade.symbol,'BTCUSDT');assert.equal('id' in trade,false);assert.equal('venueSymbol' in trade,false);
 const skip=JSON.parse(gate.files['scalp-gate/signals-2026-12-11.jsonl'].trim());assert.equal(skip.reason,'SPREAD_TOO_WIDE');assert.equal('venueSymbol' in skip,false);
 assert.equal(gate.summary.all.trades,1);
 // The BingX files keep their names (the default folder).
 assert.deepEqual(Object.keys(scalpReportFiles({journalFile:jf,now}).files),['scalp/trades.jsonl']);
 assert.throws(()=>scalpReportFiles({journalFile:jf,now,dir:'../x'}),/SCALP_REPORT_DIR_INVALID/);
 // Pushed together with the BingX scalp files, as the server does.
 const report=buildReport({readiness:{ready:false},records:[],now});report.scalpGate={venue:'GATEIO',mode:'LIVE',configured:true,armed:true,...gate.summary};
 const bare=path.join(dir,'remote.git'),work=path.join(dir,'reports');
 execFileSync('git',['init','-q','--bare',bare]);execFileSync('git',['clone','-q',bare,work],{stdio:'ignore'});
 const files={...scalpReportFiles({journalFile:jf,now}).files,...gate.files};
 assert.equal((await pushReport(work,report,{now,files})).pushed,true);
 const listed=execFileSync('git',['--git-dir',bare,'ls-tree','-r','--name-only','HEAD'],{encoding:'utf8'});
 assert.match(listed,/^scalp-gate\/trades\.jsonl$/m);assert.match(listed,/^scalp-gate\/signals-2026-12-11\.jsonl$/m);assert.match(listed,/^scalp\/trades\.jsonl$/m);
 const latest=JSON.parse(fs.readFileSync(path.join(work,'latest.json'),'utf8'));assert.equal(latest.scalpGate.all.trades,1);assert.equal(latest.scalpGate.mode,'LIVE');
 fs.rmSync(dir,{recursive:true,force:true});
});

test('scalpLatency: a gate block only while the Gate.io scalp runs; testnet / live unchanged',()=>{
 const off=scalpLatencyReport({testnet:null,live:null});assert.equal('gate' in off,false);
 const on=scalpLatencyReport({testnet:null,live:null,gate:[]});assert.equal(on.gate.n,0);assert.equal(on.testnet,null);assert.equal(on.live,null);
});

test('server: the upload carries scalpGate, ledgers.scalpGate and the scalp-gate/ files, read only',()=>{
 const srv=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8').replace(/\r\n/g,'\n'); // Windows checkouts may be CRLF
 assert.match(srv,/scalpGate:pack\(gateScalpFiles\('LIVE'\)\.fileName\)/);
 assert.match(srv,/scalpReportFiles\(\{journalFile:scalpGateExec\.journalFile,signalsFile:scalpGateExec\.signalsFile,dir:'scalp-gate'\}\)/);
 assert.match(srv,/report\.scalpGate=await gateScalpReport\(gateExport\?\.summary\?\?null\)/);
 assert.match(srv,/files:\{\.\.\.\(gateExport\?\.files\?\?\{\}\)\}/);
 const fn=srv.slice(srv.indexOf('async function gateScalpReport('),srv.indexOf('\n}\n',srv.indexOf('async function gateScalpReport(')));
 assert.ok(fn.length>100);
 // Reads only: no arming, closing, ordering or settings call in the report block.
 assert.doesNotMatch(fn,/\.(arm|disarm|close\w*|configure|clearDailyStop|reset\w*|delete\w*|placeOrder|order)\(/);
});

test('Gate settled journal exposes fees and funding without subtracting them twice',async()=>{
 const {ledgerSummary}=await import('../reports_push.mjs');
 const x={netUSD:8.7852,netSource:'EXCHANGE',realized:{pnlUSD:10.0305,feeUSD:-1.095,fundingUSD:-0.1503}};
 const r=ledgerSummary({closed:[x]});
 assert.deepEqual([r.grossUSD,r.feeUSD,r.fundingUSD,r.netUSD],[10.0305,-1.095,-0.1503,8.7852]);
 assert.equal(ledgerSummary({closed:[{...x,feeUSD:0}]}).feeUSD,0);
});
