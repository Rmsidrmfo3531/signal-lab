import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {annualReader,annualSummary,ReversalPaper} from '../gate_reversal_paper.mjs';
import {reversalHTML} from '../public/gate_slot_pair_ui.js';

const now=Date.now(),day=86400000;
function archive(){
  const rows=[];
  for (const id of ['current','recover','grow5Rest','foreign']) {
    for (const [phase,scenario,net] of [['base','standard',43.51],['minute','same5',-10],
      ['minute','m1',9.74],['minute','m1Extra',.73],['minute','m1Late',-.004]]) {
      rows.push({phase,scenario,id,net,n:35,wr:94.29,pf:1.13,mdd:-15.89,noBest5:-9.87,daily:'omit'});
    }
  }
  return {schema:1,venue:'GATEIO',complete:true,partial:false,rows,
    window:{from:now-365*day,to:now,days:365},coverage:{base:{signals:12079},minute:{accepted:2873,requested:7617}}};
}
function status(){
  const p=new ReversalPaper();
  p.tick({now,fx:1400});
  return p.status();
}
test('history API accepts only a complete Gate year; the compact panel never returns raw curves',()=>{
  const d=archive(),history=annualSummary(d);
  assert.deepEqual(history.rows.map(r=>r.id),['current','fiveRest','recover']);
  for (const patch of [{venue:'OTHER'},{partial:true},{schema:2},{complete:false},{window:{days:364}},{rows:[]}])
    assert.equal(annualSummary({...d,...patch}),null);
  assert.doesNotMatch(JSON.stringify(history),/omit|foreign/);
  const html=reversalHTML({history,reversal:status(),scanAt:now});
  for(const token of ['+43.51%','+9.74%','-9.87%','94.29%','-15.89%','+0.73%','7,617','2,873']) assert.ok(html.includes(token),token);
  assert.doesNotMatch(html,/NaN|undefined|Infinity|<button/);
});

test('missing, archived and partial output can never conceal the forward controls',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'reversal-panel-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const file=path.join(dir,'summary-v1.json');
  const read=annualReader(), job=(status='DONE',finishedAt=1)=>({dir,status:()=>({status,finishedAt})});
  assert.equal(read(null),null);
  fs.writeFileSync(file,JSON.stringify(archive()));
  assert.equal(read(job('RUNNING')),null);
  assert.ok(read(job()));
  fs.writeFileSync(file,'{');
  assert.equal(read(job('DONE',2)),null);
  const html=reversalHTML({reversal:status(),scanAt:now});
  assert.doesNotMatch(html,/365일 백테스트/);
  assert.match(html,/종료 거래가 없어/);
  assert.match(html,/초기 축소/);
  assert.match(html,/지표별/);
});

test('freshness, failure and disabled states, escaped labels and symbols, no execution settings',()=>{
  const reversal=status(),render=()=>reversalHTML({reversal,scanAt:now});
  assert.match(render(),/관측 중/);
  assert.match(reversalHTML({reversal:{enabled:false}}),/꺼져/);
  assert.match(reversalHTML({reversal:new ReversalPaper().status()}),/환율/);
  assert.match(reversalHTML({reversal:{enabled:true,error:'INIT_FAILED'}}),/기존 기록/);
  reversal.asOf=now-100000;
  reversal.stale=['<iframe>'];
  reversal.profiles.recover.label='<script/>';
  reversal.books.current.pending.push({symbol:'<img>',direction:'SHORT',until:now,level:2});
  assert.match(render(),/90초/);
  assert.match(render(),/&lt;iframe&gt;/);
  assert.match(render(),/&lt;script/);
  assert.doesNotMatch(render(),/<iframe|<script|<img|<button|<input/);
  reversal.asOf=now;
  assert.match(reversalHTML({reversal,scanAt:now-660000}),/10분/);
});
