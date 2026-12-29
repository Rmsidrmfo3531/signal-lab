import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {annualReader,annualSummary,ReversalPaper} from '../gate_reversal_paper.mjs';
import {payoffStats} from '../public/gate_reversal_ui.js';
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

test('break-even uses the same denominator as the win rate, including flat exits',()=>{
  // Nine wins, one loss, two flats. Mean positive +4, mean non-positive -12.
  assert.deepEqual(payoffStats({n:12,wins:9,profit:36,loss:36}),
    {up:4,down:12,multiple:3,threshold:75,room:0});
  const losing=payoffStats({n:20,wins:19,profit:19,loss:30});
  assert.ok(losing.room<0);
  assert.equal(losing.multiple,30);
  for(const patch of [{wins:0},{wins:5},{wins:2.1},{n:0},{profit:0},{loss:0},{loss:null},
    {loss:Infinity},{profit:'5'},{profit:NaN}]){
    assert.equal(payoffStats({n:5,wins:4,profit:5,loss:2,...patch}),null);
  }
});

test('the live comparison uses settled net, leaves an unseen loss blank and does not mutate books',()=>{
  const s=status();
  const b=s.books.current;
  Object.assign(b,{trades:2,wins:2,net:2,profit:2,wr:100});
  const read=()=>reversalHTML({reversal:s,scanAt:now}).split('data-gs="rev-payoff"')[1].split('</details>')[0];
  assert.match(read(),/100\.00%<\/td><td>—<\/td><td>—/);
  assert.doesNotMatch(read(),/₩|NaN|Infinity|undefined/);
  Object.assign(b,{trades:10,wins:9,losses:1,wr:90,profit:9,loss:8,net:1,worst:-8,floating:40});
  const before=structuredClone(s),html=read();
  assert.match(html,/90\.00%<\/td><td>88\.89%<\/td><td>\+1\.11%p/);
  assert.match(html,/8\.0회/);
  assert.match(html,/−₩9,800/); // (1 - 8) * 1400, no open-position marks
  assert.deepEqual(s,before);
});

test('runner and immediate exits are separately identified, including exits with no remainder',()=>{
  const d=archive();
  for(const id of ['current','recover','grow5Rest','foreign']) {
    for (const [phase,scenario,n,net] of [['base','runner',45,13.87],['minute','m1Runner',41,2.83]]) {
      d.rows.push({phase,scenario,id,n,net,mdd:-14.06,daily:[{unexpected:'secret'}]});
    }
    const minute=d.rows.find(t=>t.id===id&&t.scenario==='m1');
    Object.assign(minute,{n:200,wins:196,profit:20.0685,loss:18.4659,wr:98,net:1.6026,worst:-7.3858});
  }
  const history=annualSummary(d);
  const [control,five,all]=history.rows;
  assert.equal(control.trail5.n,45);
  assert.equal(control.trail1.n,41);
  assert.equal(five.trail1.net,2.83);
  assert.equal(all.trail1,null);
  assert.equal(all.trail5,null);
  assert.doesNotMatch(JSON.stringify(history),/foreign|secret|daily/);
  const page=reversalHTML({history,reversal:status(),scanAt:now});
  assert.match(page,/\+13\.87%<\/td><td>45<\/td><td>\+1\.60%<\/td><td>\+2\.83%<\/td><td>41/);
  assert.match(page,/97\.83%<\/td><td>\+0\.17%p/);
  assert.match(page,/-5\.78%/);
  assert.match(page,/−0\.0040%/);
  assert.doesNotMatch(page,/undefined|NaN|secret|<input|<button/);
  const partial=archive();
  partial.rows.push({phase:'base',scenario:'runner',id:'current',n:28,net:12});
  const read=reversalHTML({history:annualSummary(partial),reversal:status()});
  assert.match(read,/\+12\.00%<\/td><td>28<\/td><td>\+9\.74%<\/td><td>—<\/td><td>—/);
  assert.doesNotMatch(read,/undefined|NaN/);
});

test('recent evidence is bounded, distinguishes unavailable and zero and explains passive waiting',()=>{
  const s=status(),b=s.books.recover;
  b.trades=75;
  b.evidence={n:48, symbols:1, net:15,top:{symbol:'<img/>',net:15},withoutTop:null,
    clean:0, gaps:47,unknown:1,cleanNet:null,paired:0,pairedDelta:null,
    timed:45,signalMs:2000,registerMs:2100,fillMs:563400};
  const render=()=>reversalHTML({reversal:s,scanAt:now});
  const original=structuredClone(s);
  const html=render();
  assert.match(html,/최근 48건 단일 종목<br>공백 여부 확인 필요/);
  assert.doesNotMatch(html,/모두 시세 공백/);
  assert.match(html,/장부별 최근 최대 48건/);
  assert.match(html,/시세 간격 또는 거래 식별 정보/);
  assert.match(html,/지정가 대기/);
  assert.match(html,/2\.00초<\/td><td>2\.10초<\/td><td>563\.40초/);
  assert.match(html,/&lt;img\/&gt;/);
  assert.doesNotMatch(html,/NaN|undefined|Infinity|<img|<input|<button/);
  assert.deepEqual(s,original);
  b.evidence.gaps=48;
  b.evidence.unknown=0;
  assert.match(render(),/최근 48건 단일 종목<br>모두 시세 공백/);
  b.evidence.clean=1;
  b.evidence.cleanNet=0;
  b.evidence.symbols=2;
  b.evidence.withoutTop=0;
  b.evidence.gaps=47;
  const r=render().split('data-gs="rev-evidence"')[1].split('</details>')[0];
  assert.equal((r.match(/₩0/g)??[]).length,2);
  delete b.evidence;
  assert.doesNotMatch(render(),/rev-evidence|단일 종목|undefined|NaN|Infinity/);
});

test('default 4-arm status hides the 6 retired arms in UI and flags a draining retired arm clearly',()=>{
  const s=status();
  assert.deepEqual(Object.keys(s.books),['current','growFast','stepFlat','recover']);
  assert.equal(s.retiredIds.length,6);
  const html=reversalHTML({reversal:s,scanAt:now});
  for (const active of ['현행형','초기 축소 · 즉시','종목 횡보 · 단계별 익절','종목 또는 BTC 횡보 · 회복 익절'])
    assert.ok(html.includes(active),active);
  for (const retired of ['현행형 · 즉시','초기 축소 · 대기','초기 축소 · 지정가','5단 · 즉시','5단 · 지정가','종목 횡보 · 회복 익절'])
    assert.ok(!html.includes(retired),'retired arm should stay hidden: '+retired);
  assert.match(html,/중복된 6개 장부는 신규 진입을 중지하고 화면에서 숨겼습니다/);
  // Temporarily draining retired arm is visibly labelled without mutating active books.
  s.profiles.growRest={label:'초기 축소 · 지정가',adds:'limit',steps:[1,2,4,9],entry:'market',gap:3,partial:20,cap:10,retired:true};
  s.books.growRest={...structuredClone(s.books.growFast),open:[{symbol:'BTCUSDT',direction:'LONG',n:1,avg:100,mark:100,floating:0,next:97,deadline:now+3600000}]};
  assert.match(reversalHTML({reversal:s,scanAt:now}),/초기 축소 · 지정가[\s\S]{0,120}종료 대기\(신규 중지\)/);
});
