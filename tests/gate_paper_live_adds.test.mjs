import test from 'node:test';
import assert from 'node:assert/strict';
import {paperRun,paperAddInputs,GatePaperAccount,PAPER_LIVE_ADDS} from '../gate_paper.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {paperBodyHTML} from '../public/gate_virtual_ui.js';

const config=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
const BAR=300000,H=3600000,S=1000,end=Date.parse('2026-12-16T03:05:00Z');
const sig={kind:'MOVE_REVERSAL',at:end-2*H+20*S,barAt:end-2*H,entered:true,symbol:'AAAUSDT',score:{score:85},plan:{entry:100},direction:'LONG'};
const zone={low:98.0,high:98.3,tf:'4h',kind:'VOLUME',why:['TOP_VOLUME_NODE']};
const run=(bars,liveAdds,addLog)=>paperRun({config,signals:[sig],bars:new Map([['AAAUSDT',bars]]),samples:new Map(),entryOpens:{},rates:new Map([['AAAUSDT',0.0005]]),
 capitalUSD:7544,krwPerUsd:1330,startedAt:end-3*H,end,now:end+20*S,liveAdds,addLog});
const flat=()=>{const l=[];for(let t=end-6*H;t<end;t+=BAR)l.push({t,o:100,h:100.05,l:99.95,c:100});return l};

test('paperAddInputs: the zones and CVD known at each time; a CVD older than 30 s is not used',()=>{
 const log={'A|LONG':{z:[[100,[zone]],[500,[]]],c:[[1000,-0.5],[2000,0.1]]}};
 const x=paperAddInputs(log,'A','LONG');
 assert.deepEqual(x.addZones(50),[]);assert.deepEqual(x.addZones(100),[zone]);assert.deepEqual(x.addZones(499),[zone]);assert.deepEqual(x.addZones(600),[]);
 assert.equal(x.cvdAt(999),null);assert.equal(x.cvdAt(1500),-0.5);assert.equal(x.cvdAt(2500),0.1);assert.equal(x.cvdAt(2000+31000),null);
 assert.deepEqual(paperAddInputs(null,'B','SHORT').addZones(1),[]);
});

test('paperRun: after the switch the next add moves to a strong zone; before it, the fixed step stays',()=>{
 const log={'AAAUSDT|LONG':{z:[[0,[zone]]],c:[]}};
 const off=run(flat(),null,null).positions[0],on=run(flat(),{from:0},log),later=run(flat(),{from:end},log).positions[0];
 assert.equal(off.nextAddPrice,97);assert.equal(later.nextAddPrice,97,'entries before the switch keep the fixed step');
 const p=on.positions[0];
 assert.equal(p.nextAddPrice,98.3);assert.equal(p.nextAddZone.tf,'4h');assert.equal(p.zoneAdds,0);assert.equal(p.lastFillPrice,100);
 assert.equal(on.liveAdds.label,PAPER_LIVE_ADDS.label);assert.equal(on.liveAdds.from,0);
 assert.equal(run(flat(),null,null).liveAdds,null);
});

test('paperRun: price reaching the zone adds there (2x), where the fixed step adds nothing',()=>{
 const l=flat();for(const b of l)if(b.t>=end-H&&b.t<end-H+3*BAR)Object.assign(b,{o:98.6,h:98.7,l:98.2,c:98.4});
 const log={'AAAUSDT|LONG':{z:[[0,[zone]]],c:[]}};
 const off=run(l,null,null).positions[0],on=run(l,{from:0},log).positions[0];
 assert.equal(off.filled,1,'fixed step: no add at 98.2');
 assert.equal(on.filled,2,'zone add filled');assert.equal(on.zoneAdds,1);assert.ok(on.lastFillPrice<=98.3&&on.lastFillPrice>=98.2,String(on.lastFillPrice));
});

test('gatherAddInputs records zones (4H/1D + whale) and the CVD near the next 3rd add, with its time',async()=>{
 const a=Object.create(GatePaperAccount.prototype);
 const now=end;let ofReads=0;
 a.now=()=>now;a.isBusy=()=>false;a.config=()=>({...config,ladderDelayMinStep:3});a.zoneMemo=new Map();a.gathering=false;
 a.market={rawContracts:new Map([['AAAUSDT',{order_price_round:'0.01'}]])};
 a.addInputs={zoneCandles:async()=>[],orderflow:async()=>{ofReads++;return {ok:true,cvd:{lastDeltaNorm:-0.41234}}},whaleZones:async()=>({ok:false})};
 a.volumeZones=async()=>[zone];a.whaleZonesNow=async()=>[{low:97.5,high:97.8,tf:'whale',kind:'WHALE',why:['WHALE_BUY']}];
 const pos={symbol:'AAAUSDT',direction:'LONG',at:now-H,filled:2,stepsPlanned:4,runner:false,nextAddPrice:98,currentPrice:98.3,lastFillPrice:99};
 a.state={liveAdds:{from:0},addLog:{},result:{positions:[pos]},cut:null};
 assert.ok(await a.gatherAddInputs(now)>=2);
 const e=a.state.addLog['AAAUSDT|LONG'];
 assert.equal(e.z.length,1);assert.deepEqual(e.z[0][1].map(z=>z.tf),['4h','whale']);assert.deepEqual(e.c,[[now,-0.4123]]);
 await a.gatherAddInputs(now+1000);assert.equal(ofReads,1,'CVD read at most every 5 s');assert.equal(e.z.length,1,'same zones are not stored twice');
 pos.currentPrice=100;await a.gatherAddInputs(now+10000);assert.equal(ofReads,1,'far from the next add: no CVD read');
 a.state.result.positions=[{...pos,runner:true}];a.state.addLog={};assert.equal(await a.gatherAddInputs(now),0,'runner: nothing to gather');
 a.addInputs=null;assert.equal(await a.gatherAddInputs(now),0);assert.equal(a.liveAddsState(now),null);
});

test('page shows the live add rules chip next to the combination',()=>{
 const html=paperBodyHTML({enabled:true,startedAt:1,capitalUSD:7544,capitalKRW:1e7,lastRunAt:2,result:{positions:[],recent:[],days:[],
  combo:{key:'best-s75',label:'최고 조합 · 숏 0.75배',detail:'x',from:Date.UTC(2026,11,16,4)},liveAdds:{label:PAPER_LIVE_ADDS.label,detail:PAPER_LIVE_ADDS.detail,from:Date.UTC(2026,11,16,5)}}});
 assert.match(html,/gp-liveadds[^>]*>실계좌 추매 규칙 \(매물대·CVD\) · .*부터 진입/);
});
