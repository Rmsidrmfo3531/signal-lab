// BTC 급변 청산 (Sung 2026-12-16 "급등하면 숏 포지션을 강제 청산, 급락하면 롱 포지션들을 강제 청산", "1. 단타만 해줘 2. 지금
// 현재 비트코인이 급락한 정도면 청산하는데 청산 하기 전에 텔레그램으로 주의로 알림 알려줘"): the closed-bar BTC read, the
// lines, the notices, the real-account switch and the Gate 가상 close. No network, no orders.
import test from 'node:test';
import assert from 'node:assert/strict';
import {btcShockState,btcShockDayMoves,btcShockNotice,btcShockLimits,BTC_SHOCK_EXIT_DEFAULTS} from '../btc_shock_exit.mjs';
import {gateBtcShockExitConfig,gateLiveRunConfig,scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {scalpEventText} from '../scalp_telegram.mjs';
import {paperRun,GatePaperAccount} from '../gate_paper.mjs';
import {reasonInfo} from '../public/scalp_reasons.js';

const BAR=300000,H=3600000,S=1000;
const now0=Date.parse('2026-12-16T09:20:10Z'),lastOpen=Math.floor(now0/BAR)*BAR-BAR;
/** 60 closed 5m BTC bars ending at lastOpen; the last `n` bars move `pct` % in all, evenly (each bar open = the last close). */
function btc({pct=0,n=48,last=lastOpen,count=60,whip=false}={}){
 const rows=[];let p=45000;const step=(1+pct/100)**(1/n);
 for(let i=0;i<count;i++){const t=last-(count-1-i)*BAR,o=p,c=i>=count-n?p*step:p;
  const h=Math.max(o,c)*1.0004,l=Math.min(o,c)*0.9996;
  rows.push(whip&&i===count-1?[t,String(o),String(o*1.001),String(o*0.966),String(o*0.984),'1',t+BAR-1]:[t,String(o),String(h),String(l),String(c),'1',t+BAR-1]);p=c}
 return rows;
}

test('btcShockState: a 4-hour dump like 16 Dec (−2.72 %) crosses the 4h line for LONGs only; −1.9 % is the 주의 only',()=>{
 const st=btcShockState(btc({pct:-2.72}),now0);
 assert.equal(st.at,lastOpen+BAR);assert.ok(Math.abs(st.pct.h4+2.72)<0.02,String(st.pct.h4));
 assert.equal(st.fire.LONG.window,'h4');assert.equal(st.fire.SHORT,null);assert.equal(st.warn.LONG,null);
 const w=btcShockState(btc({pct:-1.9}),now0);
 assert.equal(w.fire.LONG,null);assert.equal(w.warn.LONG.window,'h4');assert.equal(w.warn.SHORT,null);
 const up=btcShockState(btc({pct:2.6}),now0);
 assert.equal(up.fire.SHORT.window,'h4');assert.equal(up.fire.LONG,null);
 // A one-hour drop of −2 % and a single 5m bar of −1.6 % each cross on their own.
 assert.equal(btcShockState(btc({pct:-2.05,n:12}),now0).fire.LONG.window,'h1');
 assert.equal(btcShockState(btc({pct:-1.6,n:1}),now0).fire.LONG.window,'m5');
 // Quiet market: nothing.
 const q=btcShockState(btc({pct:-0.3}),now0);assert.equal(q.fire.LONG,null);assert.equal(q.warn.LONG,null);
});

test('btcShockState: only closed bars count, a whipsaw 5m bar is ignored, a gap is not judged, a 0 line is off',()=>{
 // The forming bar (opened at now) is never read, however far it moved.
 const rows=[...btc(),[lastOpen+BAR,'45000','45000','43000','43100','1',lastOpen+2*BAR-1]];
 assert.equal(btcShockState(rows,now0).fire.LONG,null);
 // A long-wick bar that closed −1.6 % after a −3.4 % low, half of the bar a lower wick: the 5m line skips it (whipsaw).
 const whip=btcShockState(btc({whip:true}),now0);assert.ok(whip.pct.m5<=-1.5,String(whip.pct.m5));assert.equal(whip.fire.LONG,null);
 // A missing bar inside the 4-hour window: 4h is not judged.
 const gap=btc({pct:-3}).filter((_,i)=>i!==30);assert.equal(btcShockState(gap,now0).pct.h4,null);
 assert.equal(btcShockState(btc({pct:-2.72}),now0,{h4:0}).fire.LONG,null);
 assert.deepEqual(btcShockLimits({}),{...BTC_SHOCK_EXIT_DEFAULTS});
});

test('btcShockDayMoves: the biggest drop and rise per window over the last day',()=>{
 const m=btcShockDayMoves(btc({pct:-2.72,count:300}),now0);
 assert.ok(Math.abs(m.h4.down.pct+2.72)<0.02);assert.ok(m.m5.down.pct<0);assert.equal(m.h4.down.at,lastOpen+BAR);
});

test('notices: 주의 first, then 청산 시작, both naming the scalp positions and saying manual positions stay',()=>{
 const x={window:'h4',label:'4시간',pct:-2.72,limit:2.5};
 const warn=btcShockNotice('WARN','LONG',{...x,pct:-1.9},[{symbol:'STRKUSDT'}]);
 assert.match(warn,/^⚠️ 주의 \[단타\] BTC 급락 중 · BTC 4시간 −1\.90% \(기준 −2\.5%\)/);assert.match(warn,/단타 롱 1개 \(STRKUSDT\)/);assert.match(warn,/수동 포지션은 건드리지 않습니다/);
 const start=scalpEventText({type:'BTC_SHOCK_EXIT_START',mode:'LIVE',direction:'SHORT',shock:{...x,pct:2.6},symbols:['TRUMPUSDT','HUSDT']});
 assert.match(start,/^🚨 \[단타\] BTC 급등 청산 시작 · BTC 4시간 \+2\.60% \(기준 \+2\.5%\)/);assert.match(start,/단타 숏 2개 \(TRUMPUSDT, HUSDT\)/);
 assert.equal(scalpEventText({type:'BTC_SHOCK_EXIT',mode:'LIVE',symbol:'STRKUSDT'}),null,'each close is told by its CLOSED notice');
 assert.match(scalpEventText({type:'CLOSED',mode:'LIVE',symbol:'STRKUSDT',direction:'LONG',reason:'BTC_SHOCK_EXIT',netUSD:-1}),/BTC 급변 청산/);
 assert.equal(reasonInfo('BTC_SHOCK_EXIT',{}).label,'BTC 급변 청산');assert.ok(reasonInfo('BTC_SHOCK_EXIT_BLOCK',{}).label);
});

test('real account: off unless SCALP_GATE_BTC_SHOCK_EXIT=on; lines from env; best combo unchanged',()=>{
 const cfg=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
 assert.equal(gateBtcShockExitConfig({}),null);assert.equal(gateLiveRunConfig(cfg,{}).btcShockExit,undefined);
 const on=gateLiveRunConfig(cfg,{SCALP_GATE_BTC_SHOCK_EXIT:'on',SCALP_GATE_BTC_SHOCK_4H_PCT:'3',SCALP_GATE_BTC_SHOCK_1H_PCT:''});
 assert.equal(on.btcShockExit.on,true);assert.equal(on.btcShockExit.limits.h4,3);assert.equal(on.btcShockExit.limits.h1,2);
 assert.equal(on.bestCombo,true);assert.deepEqual(on.ladderSteps,[4,2,4,6]);
 const noBest=gateLiveRunConfig(cfg,{SCALP_GATE_BEST_COMBO:'off',SCALP_GATE_BTC_SHOCK_EXIT:'on'});assert.equal(noBest.bestCombo,undefined);assert.equal(noBest.btcShockExit.on,true);
 assert.equal(gateLiveRunConfig({mode:'OFF'},{SCALP_GATE_BTC_SHOCK_EXIT:'on'}).btcShockExit,undefined);
});

const config=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
const end=Date.parse('2026-12-16T09:05:00Z');
const mk=(dir)=>({kind:'MOVE_REVERSAL',at:end-2*H+20*S,barAt:end-2*H,entered:true,symbol:dir==='LONG'?'AAAUSDT':'BBBUSDT',score:{score:85},plan:{entry:100},direction:dir});
const flat=()=>{const l=[];for(let t=end-6*H;t<end;t+=BAR)l.push({t,o:100,h:100.05,l:99.95,c:100});return l};
const run=(btcShock,signals=[mk('LONG'),mk('SHORT')])=>paperRun({config,signals,bars:new Map([['AAAUSDT',flat()],['BBBUSDT',flat()]]),samples:new Map(),entryOpens:{},
 rates:new Map([['AAAUSDT',0.0005],['BBBUSDT',0.0005]]),capitalUSD:7544,krwPerUsd:1330,startedAt:end-3*H,end,now:end+20*S,btcShock});

test('Gate 가상: a recorded BTC close shuts that paper position at the next open as BTC_SHOCK_EXIT; the other side stays',()=>{
 const base=run(null);assert.equal(base.positions.length,2);assert.equal(base.btcShock,null);
 const key=base.positions.find(p=>p.direction==='LONG').key;
 const r=run({from:end-3*H,closes:{[key]:{at:end-H,window:'h4',pct:-2.7,limit:2.5}},blocks:[],limits:btcShockLimits({})});
 assert.equal(r.positions.length,1);assert.equal(r.positions[0].direction,'SHORT');
 const c=r.recent.find(t=>t.direction==='LONG');assert.equal(c.reason,'BTC_SHOCK_EXIT');assert.equal(c.exitAt,end-H);
 assert.equal(r.btcShock.closes,1);
 // A LONG signal inside a block window is not entered.
 const b=run({from:end-3*H,closes:{},blocks:[{dir:'LONG',from:end-3*H,to:end}]});
 assert.equal(b.positions.length,1);assert.equal(b.positions[0].direction,'SHORT');assert.equal(b.signals.btcBlocked,1);
});

test('Gate 가상 account: 주의 on a near line, then 청산 시작 + the close time for the held LONG only, once per bar',async()=>{
 let t=now0,series=btc({pct:-1.9});
 const acct=new GatePaperAccount({directory:null,config:()=>config,records:()=>[],market:{klines:async()=>series},now:()=>t,btcShock:{limits:{}}});
 acct.state.result={positions:[{key:'AAAUSDT|LONG|1',symbol:'AAAUSDT',direction:'LONG',at:lastOpen-6*H},{key:'BBBUSDT|SHORT|1',symbol:'BBBUSDT',direction:'SHORT',at:lastOpen-6*H}]};
 acct.state.btcShock={from:lastOpen-H,closes:{},blocks:[],notes:{}};
 const w=await acct.btcShockCheck(t);
 assert.equal(w.length,1);assert.match(w[0],/^⚠️ 주의 🧪 \[가상 Gate\] BTC 급락 중/);assert.match(w[0],/AAAUSDT/);assert.doesNotMatch(w[0],/BBBUSDT/);
 assert.deepEqual(await acct.btcShockCheck(t+10*S),[],'same bar: read once');
 t+=BAR;series=btc({pct:-2.72,last:lastOpen+BAR});
 const f=await acct.btcShockCheck(t);
 assert.equal(f.length,1);assert.match(f[0],/^🚨 🧪 \[가상 Gate\] BTC 급락 청산 시작/);assert.match(f[0],/실제 주문 없음/);
 assert.deepEqual(Object.keys(acct.state.btcShock.closes),['AAAUSDT|LONG|1']);assert.equal(acct.state.btcShock.closes['AAAUSDT|LONG|1'].at,lastOpen+2*BAR);
 assert.equal(acct.state.btcShock.blocks[0].dir,'LONG');assert.equal(acct.state.btcShock.blocks[0].to,lastOpen+2*BAR+30*60000);
 // Off: nothing read.
 const off=new GatePaperAccount({directory:null,config:()=>config,records:()=>[],market:{klines:async()=>{throw new Error('read')}},now:()=>t});
 assert.deepEqual(await off.btcShockCheck(t),[]);
});
