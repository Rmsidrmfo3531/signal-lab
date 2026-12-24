// 가상 Gate, Sung 2026-12-25 06:00 "그러면 종목 늘리는 건 냅두고 추매횟수를 늘리고 최대 포지션을 무제한으로 늘린 조건을 가상매매에 적용시켜줘 지금": four adds, each twice
// the one before, no limit on the number of positions but the account's own money, filled as the real account is.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {GatePaperAccount,paperRun,paperBars,paperAccountRules,paperSignalConfig,PAPER_COMBOS,GATE_PAPER_COMBO_DEFAULT} from '../gate_paper.mjs';
import {ladderReplayConfig,replayCapitalUSD,ladderReplayStepper} from '../daily_backtest.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {formatPositionsSummary} from '../account_alerts.mjs';
import {paperSummaryText,PAPER_SUMMARY_SHOW} from '../gate_paper_alerts.mjs';
import {paperBodyHTML,paperComboHTML,applyLiveMarks} from '../public/gate_virtual_ui.js';
import {scalpHoldBadgeHTML} from '../public/live_control.js';

const BAR=300000,H=3600000,S=1000,KEY='adds4-free';
const config=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'}),cfg=ladderReplayConfig(config),C=replayCapitalUSD(cfg);
const end=Date.parse('2026-12-24T03:00:00Z'),near=(a,b,e=1e-9)=>assert.ok(Math.abs(a-b)<=e,`${a} vs ${b}`);
const sym=i=>`C${i}USDT`;
const signal=(symbol,at,direction='LONG',score=85)=>({kind:'MOVE_REVERSAL',at:at+20*S,barAt:at,entered:true,symbol,score:{score},plan:{entry:100,leverage:10},direction,trend4h:'range',btcTrend4h:'range',
 evidence:{movePct:6,moveAtr:4,retracedPct:22,climaxVolumeRatio:6,rsiPeak:direction==='LONG'?20:80,rejection:'WICK',interval:'5m'}});
/** The most one coin may take: a fifth of the account x 0.8, by the grade (a short at 0.75). */
const capOf=p=>C*.2*.8*Math.min(1.25,cfg.scoreTierMults[p.grade]*(p.direction==='SHORT'?.75:1));
/** Flat candles at 100 and, from `from` on, 5-second checks: path(symbol, t) -> [mark, last] or a price for both. */
function run(signals,{path=()=>100,from=end-2*H,to=end,combo={key:KEY,from:0},...o}={}){
 const bars=new Map(),samples=new Map(),rates=new Map(),stop=Math.floor(to/BAR)*BAR;
 for(const s of new Set(signals.map(x=>x.symbol))){
  const l=[];for(let t=end-30*H;t<stop;t+=BAR)l.push({t,o:100,h:100.05,l:99.95,c:100});
  const k=[];for(let t=from+5*S;t<=to;t+=5*S){const p=path(s,t),[m,x]=Array.isArray(p)?p:[p,p];k.push([t,m,x])}
  bars.set(s,l);samples.set(s,k);rates.set(s,.00075);
 }
 return paperRun({config,signals,bars,samples,entryOpens:Object.fromEntries(signals.map(s=>[`${s.symbol}|${s.direction}|${s.barAt}`,100])),rates,capitalUSD:C,krwPerUsd:1335,startedAt:end-5*H,end:stop,now:to,combo,realFee:{from:0},...o});
}

test('it is the paper default and changes the paper only: v2 and the comparisons keep their rules, the real account its own',()=>{
 assert.equal(GATE_PAPER_COMBO_DEFAULT,KEY);
 const c=paperSignalConfig(cfg,{at:10},{key:KEY,from:5,prev:{key:'best-s75-v2',from:1}}),v2=PAPER_COMBOS['best-s75-v2'].apply(cfg);
 assert.deepEqual(c.steps,[1,2,4,8,16]);
 const {steps,tradeFills,entrySlipBps,addSlipBps,exitSlipBps,stopSlipBps,...same}=c;assert.deepEqual(same,(({steps,...x})=>x)(v2),'everything else is v2');
 assert.deepEqual([tradeFills,entrySlipBps,addSlipBps,exitSlipBps,stopSlipBps],[true,10,5,12,25]);
 assert.deepEqual(paperSignalConfig(cfg,{at:4},{key:KEY,from:5,prev:{key:'best-s75-v2',from:1}}),v2);
 assert.deepEqual(v2.steps,[4,2,4,6]);assert.equal(v2.tradeFills,undefined);
 assert.equal(config.maxOpen,3);assert.equal(cfg.maxOpen,3,'the real account still holds three');
});

test('the account rules over time: the three-step block until the switch, no limit on the number from it',()=>{
 assert.deepEqual(paperAccountRules(null),{});
 assert.deepEqual(paperAccountRules({key:'best-s75-v2',from:7,prev:{key:'best-s75',from:1}}),{blockSideDepth:3,blockSideDepthFrom:7});
 assert.deepEqual(paperAccountRules({key:KEY,from:9,prev:{key:'best-s75-v2',from:7,prev:{key:'best-s75',from:1}}}),
  {blockSideDepth:3,blockSideDepthFrom:7,blockSideDepthUntil:9,unlimited:{from:9,until:null,minFreePct:20}});
 assert.deepEqual(paperAccountRules({key:'best-s75-v2',from:12,prev:{key:KEY,from:9}}),{blockSideDepth:3,blockSideDepthFrom:12,unlimited:{from:9,until:12,minFreePct:20}});
});

test('as many positions as there are signals from the switch on; the entries before it keep three, and the coin still one',()=>{
 const at=end-H,list=Array.from({length:14},(_,i)=>signal(sym(i),at,i%2?'LONG':'SHORT'));
 assert.equal(run(list,{combo:{key:'best-s75-v2',from:0}}).positions.length,3);
 const free=run(list);assert.equal(free.positions.length,14);assert.deepEqual(free.skipped,{});
 // The switch between two bars: the first bar's entries are decided as before in every later replay.
 const two=[...list,...Array.from({length:6},(_,i)=>signal(sym(20+i),at+2*BAR))],r=run(two,{combo:{key:KEY,from:at+BAR,prev:{key:'best-s75-v2',from:0}}});
 assert.equal(r.positions.filter(p=>p.at===at).length,3);assert.equal(r.positions.filter(p=>p.at===at+2*BAR).length,6);
 assert.equal(r.skipped.MAX_OPEN_POSITIONS,11);assert.deepEqual([r.combo.since.open,r.combo.since.trades],[6,0]);
 const again=run([signal(sym(1),end-23*BAR),signal(sym(1),end-2*BAR,'SHORT')]);assert.equal(again.positions.length,1);assert.equal(again.skipped.SYMBOL_ALREADY_HELD,1);
});

test('no block on the side of a deep ladder after the switch',()=>{
 const at=end-H,deep=(s,t)=>s===sym(0)?100-Math.min(9,Math.max(0,(t-at)/BAR*.9)):100; // a slow slide: no strong adverse candle
 const list=[signal(sym(0),at),signal(sym(1),end-BAR)];
 const old=run(list,{path:deep,combo:{key:'best-s75-v2',from:0}});assert.ok(old.positions.find(p=>p.symbol===sym(0)).filled>=3);assert.equal(old.skipped.ALT_SIDE_DEPTH,1);
 assert.equal(run(list,{path:deep}).positions.length,2);
});

test('five steps of 1·2·4·8·16 on the same coin limit, then −60 % and three hours',()=>{
 const at=end-BAR*20,sp=run([signal(sym(0),at)],{to:at+10*S}).positions[0];
 const cap=capOf(sp);near(sp.openMarginUSD,cap/31,.006);assert.equal(sp.stepsPlanned,5);
 const slide=(s,t)=>100*Math.exp(-Math.max(0,(t-at)/BAR)*.008);let r=run([signal(sym(0),at)],{path:slide});
 const p=r.positions[0]??r.recent[0];
 const full=Array.from({length:240},(_,i)=>at+(i+1)*30*S).map(to=>run([signal(sym(0),at)],{path:slide,to}).positions[0]).filter(Boolean).at(-1);
 assert.equal(full.filled,5);near(full.openMarginUSD,cap,.02);assert.equal(full.lineRoePct,60);assert.equal(full.holdCapKind,'FULL_STEP');assert.equal(full.holdCapRuleMin,180);
 assert.ok(p);r=run([signal(sym(0),at)],{path:slide,to:at+32*BAR});assert.equal(r.recent[0].reason,'FINAL_LINE');assert.equal(r.recent[0].steps,'5/5');
});

test('fills at the traded price: the mark decides an add and the line, the last price the take profit and what everything sells at',()=>{
 const at=end-H,one=[signal(sym(0),at)],go=(path,o)=>run(one,{path,...o});
 // The mark 1.5 % above from the first check on: no take profit while nobody trades there.
 let r=go(()=>[101.5,100]);assert.equal(r.positions.length,1);assert.equal(r.positions[0].runner,null);assert.equal(r.positions[0].tradeFills,true);
 near(r.positions[0].averageEntryPrice,100*1.001);
 const v2=go(()=>[101.5,100],{combo:{key:'best-s75-v2',from:0}});assert.ok(v2.positions[0].runner,'the rules before took it at the mark');assert.equal(v2.positions[0].tradeFills,undefined);
 // An add: at the mark's touch of its level, at the last price then.
 const lv=r.positions[0].nextAddPrice;
 r=go((s,t)=>t<at+5*60*S?100:[lv-.01,lv-.8],{to:at+5*60*S+4*S+S});assert.equal(r.positions[0].filled,2);
 const e=100.1,q1=1/e,q2=2/((lv-.8)*1.0005);near(r.positions[0].averageEntryPrice,3/(q1+q2),1e-6);
 assert.equal(go((s,t)=>t<at+5*60*S?100:[lv+.01,lv-.8],{to:at+6*60*S}).positions[0].filled,1,'the last price alone adds nothing');
 // The take profit, the rest with 0.3 % back, sold at the last price less 0.12 %.
 const tp=go(()=>100).positions[0].tpPrice,t1=at+10*60*S;
 r=go((s,t)=>t<t1?100:t<t1+10*S?[tp-.05,tp+.2]:[tp+.1,tp-.25]);const x=r.recent[0];assert.equal(x.reason,'RUNNER_TRAIL');assert.equal(x.exitAt,t1+10*S);
 const m=x.marginUSD,n=capOf(x)/31*10/e,fee=.00047,out=(tp-.25)*(1-.0012),net=.2*n*(tp-e)+.8*n*(out-e)-fee*n*(e+.2*tp+.8*out);near(m,capOf(x)/31,.006);near(x.pnlUSD,net,.006);
 // The final line on the mark, sold at the last price less 0.25 %.
 const drop=at+7*60*S;r=go((s,t)=>t<drop?100:[60,59]);const z=r.recent[0];assert.equal(z.reason,'EMERGENCY_ROE_STOP');near(z.pnlUSD,n*(59*(1-.0025)-e)-fee*n*(e+59*(1-.0025)),.006);
 // Without a last price (an older kept check) the mark, as before.
 const st=ladderReplayStepper({symbol:'X',direction:'LONG',at,entry:100,score:85,leverage:10},[{t:at,o:100,h:100,l:100,c:100,sub:true},{t:at+5*S,o:102,h:102,l:102,c:102,sub:true}],{...PAPER_COMBOS[KEY].apply(cfg),takerRate:.0006});
 st.step();st.step();assert.equal(st.state().runner,true);
});

test('the last price rides on the kept checks, and the candle so far of the traded prices with it',()=>{
 const t0=end,out=paperBars([{t:t0,o:100,h:101,l:99,c:100}],[[t0+7*S,99.5,99.1],[t0+12*S,100.4,99.9],[t0+17*S,100.2]],[{at:t0,entry:99.8}],t0+BAR);
 assert.deepEqual(out.map(b=>[b.c,b.x??null]),[[99.8,99.8],[99.5,99.1],[100.4,99.9],[100.2,null]]);
 assert.deepEqual(out[2].f,{o:99.8,h:100.4,l:99.5,c:100.4});assert.deepEqual(out[2].fx,{o:99.8,h:99.9,l:99.1,c:99.9});assert.equal(out[3].fx,undefined);
});

test('the account never uses more than its money: a fifth stays free, a held add goes in once there is room, an entry is not made',()=>{
 // Every coin slides through four add levels: 10 coins would need 160 % of the account.
 const at=end-BAR*20,list=Array.from({length:10},(_,i)=>signal(sym(i),at)),slide=(s,t)=>100*Math.exp(-Math.max(0,(t-at)/BAR)*.008);
 let used=0,held=false,prev=null;
 for(let to=at+BAR;to<=at+18*BAR;to+=25*S){
  const r=run(list,{path:slide,to}),eq=C+r.realizedUSD+r.unrealizedUSD,sum=r.positions.reduce((a,p)=>a+p.openMarginUSD,0);
  used=Math.max(used,sum);assert.equal(r.positions.length,10);
  if(prev&&sum>prev.sum+.05)assert.ok(sum<=.8*prev.eq+.2,`${sum} of ${prev.eq}`); // what was added fitted then
  if(prev)for(const p of r.positions)assert.ok(p.filled>=prev.f[p.symbol],'an add already shown stays');
  const lv=r.positions.filter(p=>p.nextAddPrice&&p.currentPrice<p.nextAddPrice);if(lv.length&&sum>.5*C)held=true;
  prev={sum,eq,f:Object.fromEntries(r.positions.map(p=>[p.symbol,p.filled]))};
 }
 assert.ok(used>.5*C&&used<.8*C);assert.ok(held,'adds wait at their level');
 // A new entry then: skipped with its own reason. Once the first coins are out, the waiting add of another goes in.
 const last=at+18*BAR,full=run([...list,...Array.from({length:12},(_,i)=>signal(sym(30+i),last))],{path:(s,t)=>Number(s.slice(1,-4))>=30?100:slide(s,t),to:last+30*S});
 assert.deepEqual(full.skipped,{PAPER_MONEY_FULL:12});assert.ok(full.skips.some(x=>x.reason==='PAPER_MONEY_FULL'));
 const stuck=run(list,{path:slide,to:last}).positions.filter(p=>p.nextAddPrice&&p.currentPrice<p.nextAddPrice).at(-1);assert.ok(stuck);
 const freed=run(list,{path:(s,t)=>t>last&&s!==stuck.symbol&&t<last+20*S?120:t>last&&s!==stuck.symbol?100:slide(s,Math.min(t,last)),to:last+60*S});
 assert.ok(freed.recent.length>=8,'the others took their profit');assert.equal(freed.positions.find(p=>p.symbol===stuck.symbol).filled,stuck.filled+1);
});

test('a replay from the saved point decides the same as one from the start',()=>{
 let seed=9;const R=()=>{seed=(seed*1103515245+12345)%2147483648;return seed/2147483648};
 const at=end-4*H,walk=new Map(),price=(s,t)=>{let w=walk.get(s);if(!w){w=new Map();let p=100,b=0;for(let u=at;u<=end;u+=5*S){p*=1+(R()-.5)*.006-(u>at+H&&u<at+H+20*60*S?.0004:0);b=b*.97+(R()-.5)*.001;w.set(u,[p*(1+b),p])}walk.set(s,w)}return w.get(t)};
 const list=Array.from({length:40},(_,i)=>signal(sym(i%16),at+BAR*(1+i),i%3?'LONG':'SHORT',75+i%25)).map(s=>s);
 const combo={key:KEY,from:at+10*BAR,prev:{key:'best-s75-v2',from:0}},o={path:price,from:at,combo,entryOpens:Object.fromEntries(list.map(s=>[`${s.symbol}|${s.direction}|${s.barAt}`,price(s.symbol,s.barAt)[1]]))};
 const whole=run(list,o);assert.ok(whole.trades>20);assert.ok(whole.combo.since.trades>5);
 for(const cutAt of [at+8*BAR,at+14*BAR,end-6*BAR]){
  const a=JSON.parse(JSON.stringify(run(list,{...o,cutAt})))._next,b=run(list,{...o,cut:a.cut,frozen:a.frozen}),j=x=>JSON.parse(JSON.stringify(x));
  for(const k of ['recent','positions','skipped','combo','realizedUSD','unrealizedUSD','stopDays'])assert.deepEqual(j(b[k]),j(whole[k]),k);
 }
});

test('the account switches once, keeps the time over a restart, and its open trades their own rules',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gpu-'));let now=end+60*S,price=100;const records=[],marks=new Map();
 const market={loadContracts:async()=>{},rawContracts:new Map([1,2,3,4,5].map(i=>[sym(i),{taker_fee_rate:'0.00075'}])),klines:async(s,iv,n)=>{const e=Math.floor(now/BAR)*BAR;return Array.from({length:n+1},(_,i)=>[e-(n-i)*BAR,100,100.05,99.95,100])}};
 const mk=combo=>new GatePaperAccount({directory:dir,config:()=>config,records:()=>records,market,fetchFn:async()=>({ok:true,json:async()=>({rates:{KRW:1335}})}),now:()=>now,wait:async()=>{},marks:()=>marks,combo,realFee:true});
 const step=async(a,ms)=>{const to=now+ms;while(now<to){now+=5*S;for(const i of [1,2,3,4,5])marks.set(sym(i),{mark:price,last:price-.1,at:now});await a.check()}};
 let a=mk('best-s75-v2');await a.tick();records.push(signal(sym(1),end+BAR));now=end+BAR+20*S;await a.check();assert.equal(a.status().result.positions[0].stepsPlanned,4);await step(a,60*S);
 a=mk(GATE_PAPER_COMBO_DEFAULT);await a.check();const from=a.state.combo.from;assert.equal(a.state.combo.key,KEY);assert.equal(a.state.combo.prev.key,'best-s75-v2');
 for(const i of [2,3,4,5])records.push(signal(sym(i),end+2*BAR));now=end+2*BAR+20*S;await a.check();await step(a,40*S);
 const p=a.status().result.positions;assert.deepEqual(p.map(x=>[x.symbol,x.stepsPlanned]).sort(),[[sym(1),4],[sym(2),5],[sym(3),5],[sym(4),5],[sym(5),5]]);
 assert.deepEqual(a.samples.get(sym(2)).at(-1).slice(1),[100,99.9],'the last price is kept with the mark');a.saveTicks();a.save();
 const b=mk(GATE_PAPER_COMBO_DEFAULT);assert.equal(b.samples.get(sym(2)).at(-1).length,3);now+=5*S;for(const i of [1,2,3,4,5])marks.set(sym(i),{mark:price,last:price-.1,at:now});await b.check();
 assert.equal(b.state.combo.from,from);assert.deepEqual(b.status().result.positions.map(x=>[x.symbol,x.averageEntryPrice,x.openMarginUSD]),a.status().result.positions.map(x=>[x.symbol,x.averageEntryPrice,x.openMarginUSD]));
});

test('the page: the new conditions by themselves, the money rule, traded prices, five steps; the summary lists eight',()=>{
 const from=end-H,r=run([...Array.from({length:3},(_,i)=>signal(sym(i),from-2*BAR)),...Array.from({length:12},(_,i)=>signal(sym(10+i),from))],{combo:{key:KEY,from,prev:{key:'best-s75-v2',from:0}},path:(s,t)=>s===sym(10)&&t>from+BAR?t<from+BAR+20*S?103:102:100});
 const line=paperComboHTML(r).replace(/<[^>]+>/g,'');assert.match(line,/^새 조건 성적 · .+부터 들어간 거래만 · 종료 1건 \(1승 0패 · 승률 100\.0%\) · 실현 \+\$[\d.]+ \(\+₩[\d,]+\) · 보유 11개 · 미실현 /);
 const html=paperBodyHTML({enabled:true,startedAt:1,capitalUSD:C,capitalKRW:1e7,lastRunAt:2,result:r});
 assert.match(html,/추매 4번 · 포지션 무제한/);assert.match(html,/동시 보유 개수에 제한이 없습니다\. 대신 주문을 넣으면 남는 돈이 잔고의 20%보다 적어질 때/);assert.match(html,/실제로 거래된 가격으로 셉니다.*진입 0\.10%, 추매 0\.05%, 시장가 청산 0\.12%, 손절 0\.25%/);
 assert.equal(paperComboHTML({combo:{key:'x',from:1}}),'');assert.equal(paperComboHTML(null),'');
 // The take profit is "touched" at the last traded price.
 const p=r.positions.find(x=>x.symbol===sym(11)),live=(mark,last)=>applyLiveMarks(r,{at:end,marks:{[p.symbol]:{mark,last,at:end}}},{now:end}).positions.find(x=>x.symbol===p.symbol).liveCross;
 assert.equal(live(p.tpPrice+1,p.tpPrice-1),null);assert.equal(live(p.tpPrice-.5,p.tpPrice+.1),'TP');
 const badge=of=>scalpHoldBadgeHTML({management:'TRADER_LADDER',ladderView:{of},holdCap:{at:Date.now()+60*60*S,kind:'FULL_STEP',ruleMin:180}});assert.match(badge(5),/5단계 기준/);assert.match(badge(undefined),/4단계 기준/);
 const text=paperSummaryText(r,{now:end});assert.equal(PAPER_SUMMARY_SHOW,8);assert.match(text,/포지션 14개/);assert.match(text,/외 6개는 화면에서 볼 수 있습니다/);assert.ok(text.length<4096);
 const rows=Array.from({length:4},(_,i)=>({symbol:`Z${i}USDT`,direction:'LONG',unrealized:i-1.5,margin:1,mark:1,avg:1}));
 assert.doesNotMatch(formatPositionsSummary(rows,{layout:'stacked'}),/외 \d+개/);const two=formatPositionsSummary(rows,{layout:'stacked',show:2});assert.match(two,/외 2개/);assert.match(two,/Z0/);assert.match(two,/Z3/);assert.doesNotMatch(two,/Z1/);
});
