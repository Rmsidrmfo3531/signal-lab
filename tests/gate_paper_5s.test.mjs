// 가상 Gate 5초 판단 (user 2026-12-15 "가상도 5초로 맞춰"): the held paper positions are checked on the Gate mark every 5
// seconds, each check's mark is kept so every later replay decides the same, and the replay goes on from a saved point.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {GatePaperAccount,paperBars,GATE_PAPER_TICKS_FILE} from '../gate_paper.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {runExposureReplay,selectReplaySignals,defaultReplayPackages,ladderReplayStepper} from '../daily_backtest.mjs';
import {syntheticReplayInput} from './fixtures/daily_backtest_synthetic.mjs';

const BAR=300000,H=3600000,S=1000;
const config=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
const start=Date.parse('2026-12-13T15:00:00Z');
const key=r=>`${r.symbol}|${r.direction}|${r.at}`;
const byKey=rows=>Object.fromEntries(rows.filter(Boolean).map(r=>[key(r),r]));
const json=x=>JSON.parse(JSON.stringify(x));

test('a replay cut and resumed from its saved point decides exactly as one replay end to end (5m bars and 5-second bars)', async () => {
 const inp=syntheticReplayInput(4242,{signals:260,symbols:8,days:12}),bars=new Map();
 const recs=inp.signals.map(s=>({kind:'MOVE_REVERSAL',venue:'TESTNET',...s}));
 for(const s of inp.signals)if(!bars.has(s.symbol))bars.set(s.symbol,await inp.fetchBars(s.symbol,0,inp.now));
 const cfg=defaultReplayPackages().live,list=selectReplaySignals(recs,cfg).signals;
 // A stretch of 5-second bars (each 5m bar split into its open, low, high, close at 0 / 60 / 150 / 240 s) on two coins.
 const fine=new Map(bars);
 for(const sym of [...bars.keys()].slice(0,2)){
  const out=[];
  for(const b of bars.get(sym)){
   if(b.t<inp.now-6*86400000||b.t>inp.now-4*86400000){out.push(b);continue}
   const pts=[[0,b.o],[60,b.l],[150,b.h],[240,b.c]];let o=null,h=-Infinity,l=Infinity;
   for(const [sec,p] of pts){if(o===null)o=p;h=Math.max(h,p);l=Math.min(l,p);out.push({t:b.t+sec*S,o:p,h:p,l:p,c:p,sub:true,f:{o,h,l,c:p}})}
  }
  fine.set(sym,out);
 }
 for(const [name,B] of [['5m',bars],['5s',fine]]){
  const opts={rule:{dayStopPct:10},capitalUSD:312.5,now:inp.now};
  const full=runExposureReplay(list,B,cfg,opts);
  for(const cutAt of [inp.now-9*86400000,inp.now-5*86400000+7*BAR,inp.now-2*86400000]){
   const a=runExposureReplay(list,B,cfg,{...opts,cutAt});
   const seed=json(a.cut);
   assert.ok(seed.open.length>0||cutAt>0);
   const b=runExposureReplay(list.filter(s=>Math.floor(s.at/BAR)*BAR>=cutAt),B,cfg,{...opts,seed});
   const got={...byKey(seed.closed),...byKey(b.rows)};
   assert.deepEqual(Object.keys(got).sort(),Object.keys(byKey(full.rows)).sort(),`${name} ${cutAt}: same trades`);
   for(const [k,r] of Object.entries(byKey(full.rows)))assert.deepEqual(json(got[k]),json(r),`${name} ${k}`);
   assert.ok(Math.abs(b.curve.at(-1).eq-full.curve.at(-1).eq)<1e-6,`${name}: same end value`);
   assert.deepEqual(b.stopDays.map(d=>d.day),full.stopDays.map(d=>d.day),`${name}: same day stops`);
   const sk={...seed.skipped};for(const [r,n] of Object.entries(b.skipped))sk[r]=(sk[r]||0)+n;
   assert.deepEqual(sk,full.skipped,`${name}: same skips`);
  }
  assert.ok(full.rows.some(r=>r.filled>=3),'deep ladders inside');
 }
});

test('paperBars: a 5m period with kept marks is those marks (entry price first, the candle so far on each); else the candle', () => {
 const t0=start;
 const candles=[0,1,2].map(i=>({t:t0+i*BAR,o:100,h:101,l:99,c:100}));
 const out=paperBars(candles,[[t0+BAR+7*S,99.5],[t0+BAR+12*S,100.4],[t0+3*BAR+3*S,100.1]],[{at:t0+BAR,entry:99.8}],t0+3*BAR);
 assert.deepEqual(out.map(b=>[b.t-t0,b.sub===true,b.c]),[[0,false,100],[BAR,true,99.8],[BAR+7*S,true,99.5],[BAR+12*S,true,100.4],[2*BAR,false,100],[3*BAR+3*S,true,100.1]]);
 assert.deepEqual(out[3].f,{o:99.8,h:100.4,l:99.5,c:100.4});
});

function fixture({priceAt=()=>100}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gp5-'));
 let now=start+60000;const marks=new Map();const records=[];
 const bars=(from,to)=>{const out=[];for(let x=from;x<to;x+=BAR){const p=priceAt(x),q=priceAt(x+BAR);out.push([x,p,Math.max(p,q)*1.001,Math.min(p,q)*0.999,q])}return out};
 const raw={loadContracts:async()=>{},rawContracts:new Map([['SOLUSDT',{taker_fee_rate:'0.0005'}]]),
  klines:async(s,iv,n)=>{const end=Math.floor(now/BAR)*BAR;return bars(end-n*BAR,end+BAR)}};
 const market=new Proxy(raw,{get(o,k){if(!(k in o))throw Error('touched '+String(k));return o[k]}});
 const fetchFn=async()=>({ok:true,json:async()=>({rates:{KRW:1350}})});
 const mk=()=>new GatePaperAccount({directory:dir,config:()=>config,records:()=>records,market,fetchFn,now:()=>now,wait:async()=>{},marks:()=>marks});
 const mark=(p,at=now)=>marks.set('SOLUSDT',{mark:p,at});
 return {dir,mk,records,mark,set:x=>{now=x},get now(){return now}};
}
const sig=(at,barAt)=>({kind:'MOVE_REVERSAL',at,barAt,entered:true,symbol:'SOLUSDT',score:{score:85},plan:{entry:100},direction:'LONG'});
// Run the 5-second loop from the current time to `to`, the mark from markAt(t) (null: no mark that second).
async function loop(f,a,to,markAt){while(f.now<to){f.set(f.now+5*S);const p=markAt(f.now);if(p)f.mark(p);await a.check()}}

test('5-second checks: the entry shows at once, the take profit acts on the mark of that second, and a restart decides the same', async () => {
 const close=start+2*H;
 // The candles stay flat at 100 (they never reach the TP); only the marks do.
 const f=fixture();
 f.records.push(sig(close+20*S,close));
 const a=f.mk();await a.tick();          // the account starts
 f.set(close+20*S);await a.check();       // 20 s after the 5m close: the full tick, the entry bar's open read while forming
 let r=a.status().result;
 assert.equal(r.positions.length,1,'held right after the entry, not 5 minutes later');
 const p=r.positions[0];assert.equal(p.at,close);assert.equal(p.firstEntryPrice,100);
 const tp=p.tpPrice;assert.ok(tp>100);
 // Marks just below the TP for 2 minutes, then one second at the TP.
 const hit=close+3*60*S;
 await loop(f,a,hit+30*S,t=>t<hit?tp*0.999:tp*1.0002);
 r=a.status().result;
 const t=r.recent.find(x=>x.symbol==='SOLUSDT')??r.positions[0];
 assert.equal(r.positions.length===0||r.positions[0].runner!=null,true);
 const closedOrPartial=r.recent.length?r.recent[0]:null;
 if(closedOrPartial){assert.ok(closedOrPartial.exitAt>=hit&&closedOrPartial.exitAt<hit+10*S,`closed within seconds: ${closedOrPartial.exitAt-hit}`)}
 else{assert.ok(r.positions[0].runner,'the partial take at the TP')}
 assert.ok(t);
 assert.ok(fs.existsSync(path.join(f.dir,GATE_PAPER_TICKS_FILE)),'the marks are kept on disk');
 // A restart, later, with the candles still flat: the same decision from the kept marks.
 const before=JSON.stringify(a.status().result.recent);
 f.set(hit+40*S);const b=f.mk();await b.check();
 assert.equal(JSON.stringify(b.status().result.recent),before);
});

test('5-second checks: an add fills at the mark when it reaches the add level; the 3rd add waits 30 s on a strong adverse 5m candle so far', async () => {
 const close=start+2*H;
 const f=fixture();
 f.records.push(sig(close+20*S,close));
 const a=f.mk();await a.tick();
 f.set(close+20*S);await a.check();
 const p=a.status().result.positions[0];
 const lvl2=p.nextAddPrice;assert.ok(lvl2<100);
 // A slow slide to just past the 2nd add level: filled at that second's mark.
 const t2=close+2*60*S;
 await loop(f,a,t2+10*S,t=>t<t2?100:lvl2*0.999);
 let q=a.status().result.positions[0];
 assert.equal(q.filled,2,'2nd step filled on the mark');
 const lvl3=q.nextAddPrice;assert.ok(lvl3<lvl2);
 // The next 5m bar: a sharp fall through the 3rd level inside it (a strong adverse candle so far): the add waits.
 const b2=close+2*BAR;
 await loop(f,a,b2,()=>lvl2*0.999);
 await loop(f,a,b2+20*S,t=>t<b2+10*S?lvl2*0.999:lvl3*0.995);
 q=a.status().result.positions[0];
 assert.equal(q.filled,2,'held while the 5m candle so far is a strong adverse one');
 assert.ok(q.addWaitUntil>f.now-30*S&&q.addWaitUntil<=f.now+30*S,'the wait and its retry time are on the position');assert.ok(q.addDelays>=1);
 const {crossText}=await import('../public/gate_virtual_ui.js');
 assert.match(crossText({...q,liveCross:'ADD'},f.now),/추매 대기 \(실계좌와 같은 규칙\) · 5초마다 다시 확인/);
 assert.equal(crossText({...q,addWaitUntil:null,liveCross:'ADD'},f.now),'현재가가 다음 추매가에 닿음 · 5초 안에 반영');
 // It is tried again after 30 s; the price back above the 3rd level by then keeps it at 2.
 await loop(f,a,b2+60*S,()=>lvl3*1.01);
 assert.equal(a.status().result.positions[0].filled,2);
});

test('5-second checks: 전량 청산 closes at the next check of that coin', async () => {
 const close=start+2*H;
 const f=fixture();
 f.records.push(sig(close+20*S,close));
 const a=f.mk();await a.tick();
 f.set(close+20*S);await a.check();
 await loop(f,a,close+60*S,()=>99.9);
 const p=a.status().result.positions[0];
 const c=a.closePaper(p.key);assert.equal(c.ok,true);
 assert.ok(c.closeAt-f.now<=10*S,'the next 5-second check');
 await loop(f,a,f.now+10*S,()=>99.8);
 const r=a.status().result;
 assert.equal(r.positions.length,0);assert.equal(r.recent[0].reason,'MANUAL_CLOSE');
 assert.ok(r.recent[0].exitAt%BAR!==0,'at the check, not the next 5m open');
});

test('held score (long study part 2): below the minimum stops the adds, or closes at the next open', () => {
 const t0=start,B=[];
 for(let i=0;i<60;i++){const p=i<3?100:i<10?97-(i-3)*0.3:94;B.push({t:t0+i*BAR,o:p,h:p+0.05,l:p-0.6,c:p})}
 const s={symbol:'X',direction:'LONG',at:t0+5000,entry:100,leverage:10,spacingPct:3,spacingSource:'TEST',sizeMult:1,score:82,grade:'A'};
 const cfg=defaultReplayPackages().live;
 const run=o=>{const st=ladderReplayStepper(s,B,{...cfg,...o});let r=null;while(st.hasNext()&&!(r=st.step()));return r??st.finish()};
 const base=run({});
 assert.ok(base.filled>=3,String(base.filled));
 const stop=run({heldScore:{min:70,mode:'stopAdds',scoreAt:t=>t>=t0+2*BAR?60:80}});
 assert.ok(stop.filled<base.filled,`${stop.filled} < ${base.filled}`);assert.ok(stop.addsStopped);
 const close=run({heldScore:{min:70,mode:'close',scoreAt:t=>t>=t0+2*BAR?60:80}});
 assert.equal(close.reason,'HELD_SCORE_CLOSE');assert.equal(close.exitAt,t0+2*BAR);
 const never=run({heldScore:{min:70,mode:'close',scoreAt:()=>null}});
 assert.deepEqual(never,base,'no score: nothing changes');
});

test('5-second checks: a new account starts from the check loop alone (tried once a minute)', async () => {
 const f=fixture();
 const a=f.mk();
 await a.check();
 assert.ok(a.status().startedAt,'started by the first check');
 const g=fixture();g.mk;
 const b=new GatePaperAccount({directory:g.dir,config:()=>config,records:()=>[],market:{loadContracts:async()=>{throw Error('down')},rawContracts:new Map(),klines:async()=>[]},
  fetchFn:async()=>{throw Error('offline')},now:()=>g.now,wait:async()=>{},marks:()=>new Map()});
 await b.check();assert.equal(b.status().startedAt,null);
 g.set(g.now+30000);const t0=b.startTriedAt;await b.check();assert.equal(b.startTriedAt,t0,'not again within a minute');
 g.set(g.now+31000);await b.check();assert.ok(b.startTriedAt>t0);
});

test('won figures at the latest rate (user 2026-12-15 "실시간으로 바꿔줘"): read again each minute, trading stays in dollars', async () => {
 const close=start+2*H;
 const f=fixture();
 f.records.push(sig(close+20*S,close));
 let live=1400;const urls=[];
 const fetchFn=async url=>{urls.push(url);return {ok:true,json:async()=>String(url).includes('dunamu')?[{code:'FRX.KRWUSD',basePrice:live}]:{rates:{KRW:1350}}}};
 const mk=()=>{const a=f.mk();a.fetchFn=fetchFn;return a};
 const a=mk();await a.tick();
 const s0=a.status();assert.equal(s0.fx.rate,1350,'the start rate fixes the dollars');const cap=s0.capitalUSD;
 f.set(close+20*S);await a.check();await new Promise(r=>setImmediate(r));
 assert.equal(a.status().fxLive.rate,1400);assert.equal(a.status().fxLive.source,'dunamu');
 await loop(f,a,close+60*S,()=>101);
 let r=a.status().result;
 assert.equal(a.status().capitalUSD,cap,'the start capital in dollars is unchanged');
 assert.equal(r.krwPerUsd,1400);
 assert.ok(Math.abs(r.equityKRW-r.equityUSD*1400)<=20,`${r.equityKRW} vs ${r.equityUSD}`);
 assert.ok(Math.abs(r.positions[0].pnlKRW-r.positions[0].pnlUSD*1400)<=10);
 // A minute-level source is read again each minute (user "다른 출처 넣기"), not sooner; the next replay uses it.
 const n=urls.filter(u=>u.includes('dunamu')).length;
 live=1410;await loop(f,a,close+75*S,()=>101.2);
 assert.equal(urls.filter(u=>u.includes('dunamu')).length,n);
 await loop(f,a,close+90*S,()=>101.3);await new Promise(r=>setImmediate(r));await loop(f,a,close+100*S,()=>101.35);
 assert.equal(urls.filter(u=>u.includes('dunamu')).length,n+1);
 assert.equal(a.status().result.krwPerUsd,1410);
 // A failed read keeps the last rate.
 const b=mk();b.fetchFn=async()=>{throw Error('down')};
 assert.equal(b.status().fxLive.rate,1410,'kept on disk');
});

test('남은 보유 시간 (user 2026-12-15): each open position carries its time cap, shown on the card and in the hourly summary', async () => {
 const {paperHoldText,paperSummaryText}=await import('../gate_paper_alerts.mjs');
 const {holdLine}=await import('../public/gate_virtual_ui.js');
 const {formatPositionsSummary}=await import('../account_alerts.mjs');
 const close=start+2*H;
 const f=fixture();
 f.records.push(sig(close+20*S,close));
 const a=f.mk();await a.tick();
 f.set(close+20*S);await a.check();
 await loop(f,a,close+60*S,()=>99.9);
 const p=a.status().result.positions[0];
 assert.ok(p,'held');
 // The live Gate setting: 16 h from the entry while steps are left.
 assert.equal(config.ladderMaxHoldMin,960);
 assert.equal(p.holdCapMin,960);assert.equal(p.holdCapKind,'MAX');assert.equal(p.holdCapRuleMin,960);assert.equal(p.holdCapAt,p.at+960*60000);
 // 남은 시간 as HH:MM until the limit (Sung "차라리 남은 시간을 표시 하면 좋겠따 07:27 이런식으로").
 const now=p.holdCapAt-(7*60+27)*60000-30000;
 assert.equal(paperHoldText(p,{now}),'07:27');
 assert.match(holdLine(p,now),/^남은 시간 07:27$/);
 assert.match(paperSummaryText({...a.status().result,positions:[p]},{now}),/⏱ 남은 시간 07:27/);
 assert.equal(paperHoldText(p,{now:p.at+5*60000}),'15:55');
 assert.equal(paperHoldText(p,{now:p.holdCapAt+60000}),'00:00','never below zero');
 assert.equal(paperHoldText({...p,holdCapKind:'FULL_STEP',holdCapRuleMin:240},{now}),'07:27 (마지막 추매 후 4시간)');
 assert.equal(holdLine({...p,holdCapKind:'RUNNER',holdCapRuleMin:120},now),'남은 시간 07:27 (익절 후 남은 물량 2시간)');
 assert.equal(paperHoldText({...p,holdCapAt:null},{now}),null);
 // The real account's summary rows carry no holdText, so its message is unchanged.
 const row={symbol:'SOLUSDT',direction:'LONG',origin:'scalp',unrealized:1,roePct:1,margin:10,mark:100,avg:99};
 assert.doesNotMatch(formatPositionsSummary([row],{layout:'stacked'}),/⏱/);
});

test('minute-level USD/KRW sources (user 2026-12-15 "다른 출처 넣기"): tried in order, each miss recorded, then the daily rates', async () => {
 const {fetchKrwPerUsd,FX_LIVE_SOURCES}=await import('../gate_paper.mjs');
 assert.deepEqual(FX_LIVE_SOURCES.map(x=>x[0]),['dunamu','yahoo','naver','naver-m']);
 const body={dunamu:[{basePrice:1401.5}],yahoo:{chart:{result:[{meta:{regularMarketPrice:1402.25}}]}},
  naver:{exchangeInfo:{closePrice:'1,403.50'}},'naver-m':{result:{closePrice:'1,404.00'}},er:{rates:{KRW:1350}}};
 const run=async ok=>{const seen=[];const r=await fetchKrwPerUsd({live:true,fetchFn:async(url,o)=>{
  const k=url.includes('dunamu')?'dunamu':url.includes('yahoo')?'yahoo':url.includes('m.stock.naver')?'naver-m':url.includes('naver')?'naver':'er';
  seen.push([k,o.headers['User-Agent']]);if(!ok.includes(k))return {ok:false,status:403};return {ok:true,json:async()=>body[k]}}});return {r,seen}};
 let {r,seen}=await run(['dunamu','yahoo','naver','naver-m','er']);
 assert.equal(r.rate,1401.5);assert.equal(r.source,'dunamu');assert.equal(r.misses,undefined);
 assert.match(seen[0][1],/Mozilla/,'a browser user agent for the live sources');
 ({r}=await run(['yahoo','er']));assert.equal(r.source,'yahoo');assert.equal(r.rate,1402.25);assert.deepEqual(r.misses,[{source:'dunamu',why:'HTTP 403'}]);
 ({r}=await run(['naver','er']));assert.equal(r.rate,1403.5,'comma figures read');
 ({r}=await run(['naver-m','er']));assert.equal(r.rate,1404);
 ({r,seen}=await run(['er']));assert.equal(r.source,'open.er-api.com');assert.equal(r.misses.length,4);assert.equal(seen.at(-1)[1],'SignalLab/1.0');
 // Without live (the start rate), only the daily rates.
 const s2=await fetchKrwPerUsd({fetchFn:async url=>({ok:true,json:async()=>url.includes('er-api')?body.er:{}})});
 assert.equal(s2.source,'open.er-api.com');
});

test('held positions whose prices stop just before a new entry still count for the open-position limit (2026-12-15 JOEUSDT/LABUSDT); a dropped entry gets one correction alert', async () => {
 const {paperRun}=await import('../gate_paper.mjs');
 const {paperAlertEvents,paperAlertText}=await import('../gate_paper_alerts.mjs');
 const end=Date.parse('2026-12-15T09:05:00Z');
 const s=(symbol,close)=>({kind:'MOVE_REVERSAL',at:close+20*S,barAt:close,entered:true,symbol,score:{score:85},plan:{entry:100},direction:'LONG'});
 const syms=['AAAUSDT','BBBUSDT','CCCUSDT','DDDUSDT'];
 const signals=[s('AAAUSDT',end-2*H),s('BBBUSDT',end-H),s('CCCUSDT',end-30*60*S),s('DDDUSDT',end)];
 const bars=new Map(),rates=new Map();
 for(const x of syms){const l=[];for(let t=end-6*H;t<end;t+=BAR)l.push({t,o:100,h:100.05,l:99.95,c:100});bars.set(x,l);rates.set(x,0.0005)}
 const entryOpens={[`DDDUSDT|LONG|${end}`]:100};
 const run=samples=>paperRun({config,signals,bars,samples,entryOpens,rates,capitalUSD:7544,krwPerUsd:1330,startedAt:end-3*H,end,now:end+20*S});
 // Three held (the live limit is 3): the 4th entry is skipped whether or not the held coins have a price past its moment.
 const before=run(new Map());
 const after=run(new Map(syms.slice(0,3).map(x=>[x,[[end+5*S,100]]])));
 for(const r of [before,after]){assert.deepEqual(r.positions.map(p=>p.symbol).sort(),syms.slice(0,3));assert.equal(r.skipped.MAX_OPEN_POSITIONS,1)}
 // An entry alerted before and gone from a later replay without a close: one correction.
 const k=`DDDUSDT|LONG|${end}`;
 const {events}=paperAlertEvents({open:{[k]:{filled:1,runner:false}},closed:[]},after);
 const v=events.filter(e=>e.type==='VOID');assert.equal(v.length,1);assert.equal(v[0].key,k);
 assert.match(paperAlertText(v[0]),/DDDUSDT 롱 진입 취소/);assert.match(paperAlertText(v[0]),/실제 주문 없음/);
 // A close is still a close, not a correction.
 assert.equal(paperAlertEvents({open:{[k]:{filled:1}},closed:[]},{positions:[],recent:[{symbol:'DDDUSDT',direction:'LONG',at:end,exitAt:end+H,pnlUSD:1}]}).events[0].type,'CLOSE');
});

test('add-delay recheck is 5 s for the Gate real account and 가상 Gate (Sung 2026-12-16 "둘 다 5초로")', async () => {
 const {scalpGateExecConfig}=await import('../gateio_scalp_adapter.mjs');
 assert.equal(scalpGateExecConfig({SCALP_GATE_MODE:'LIVE'}).ladderDelayMs,5000);
 assert.equal(scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_LADDER_DELAY_MS:'30000'}).ladderDelayMs,30000,'still settable');
});
