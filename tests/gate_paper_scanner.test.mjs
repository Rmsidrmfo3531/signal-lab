import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {gateLiveRunConfig,scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {ScalpExecutor} from '../scalp_executor.mjs';
import {GATE_PAPER_ACCOUNT_REASONS} from '../gate_paper.mjs';
import {eligibleGateSignals} from '../gate_risk_replay.mjs';
const I=300000,H=3600000,BUCKET=Math.floor(Date.parse('2026-11-16T03:00:00Z')/I),T0=BUCKET*I+5000;
function crash({lastOpen=(BUCKET-1)*I}={}){
 const rows=[];let p=100;const push=(o,h,l,c,v)=>rows.push([0,o,h,l,c,v]);
 for(let i=0;i<50;i++){const o=p,c=p+(i%2?.05:-.05);push(o,Math.max(o,c)+.1,Math.min(o,c)-.1,c,100);p=c}
 for(let i=0;i<4;i++){const o=p,c=p-6/4;push(o,o+.05,c-.1,c,100*10*(i===3?1:.5));p=c}
 push(p,p+.15,p-.8,p+.1,800);
 return rows.map((r,i)=>{const t=lastOpen-(rows.length-1-i)*I;return [t,...r.slice(1,6).map(String),t+I-1,String(r[5]*r[4])]});
}
const up4h=now=>Array.from({length:301},(_,i)=>{const t=now-(301-i)*4*H-1000,c=50+i*.1;return [t,String(c),String(c+.2),String(c-.2),String(c),'1000',t+4*H-1,'1']});
const hourly=now=>Array.from({length:40},(_,i)=>{const t=now-(40-i)*H-1000,c=94;return [t,String(c),String(c*1.002),String(c*.998),String(c),'1000',t+H-1,'1']});
const ENTRY=Number(crash().at(-1)[4]),PX=+(ENTRY+.02).toFixed(2);
const SOL={symbol:'SOLUSDT',venueSymbol:'SOL-USDT',tickSize:'0.01',quantityStep:'0.01',minQuantityBase:'0.01',minNotionalUSDT:2,tradable:true};

const config={...gateLiveRunConfig(scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'})),
 minScore:0,zoneSignals:false,btcGuard:false,scanDelayMs:1500};
test('unarmed public scanner records a paper-only candidate once without orders, balance or live journal',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'paper-scan-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const observed=[];
 const options={config,paperScanDirectory:dir,now:()=>T0,contracts:async()=>new Map([['SOLUSDT',{...SOL,contractSizeBase:0.01}]]),
  tickers:async()=>[{symbol:'SOL-USDT',lastPrice:String(PX),quoteVolume:'50000000'}],
  candles:async(s,iv)=>iv==='5m'?crash():iv==='1h'?hourly(T0):up4h(T0),trendCandles:async()=>up4h(T0),zoneCandles:async()=>[],
  priceOf:async()=>PX,bookOf:async()=>({ok:true,bid:PX-.01,ask:PX+.01,mid:PX}),
  balance:async()=>{throw Error('NO_PRIVATE_READ')},onEntryObservation:e=>observed.push(e)};
 for(const bad of [{client:{mode:'LIVE'}},{directory:dir}])assert.throws(()=>new ScalpExecutor({...options,...bad}),/INVALID_PAPER_SCANNER/);
 const p=new ScalpExecutor(options);
 assert.throws(()=>p.arm(),/PAPER_ONLY/);
 assert.equal(await p.scanDue(BUCKET*I+500),null);
 const st=await p.scanDue();
 assert.equal(st.entered,0);
 assert.equal(st.checked,1,JSON.stringify(st));
 assert.equal(await p.scanDue(),null);
 assert.equal(p.armed,false);
 assert.equal(p.store.open.length,0);
 const rows=new ScalpExecutor(options).recentSignals(2);
 assert.equal(rows.length,1);
 assert.equal(rows[0].reason,'PAPER_ONLY',JSON.stringify(p.store.skips));
 assert.equal(rows[0].entered,false);
 assert.ok(Math.abs(rows[0].signalAtr1hPct-.4)<.0001,'hourly ATR is retained on the public decision');
 assert.equal(eligibleGateSignals(rows,{from:1,to:T0}).length,0);
 assert.equal(eligibleGateSignals([...rows,...rows],{from:1,to:T0,alsoReasons:GATE_PAPER_ACCOUNT_REASONS}).length,1);
 assert.ok(fs.readdirSync(dir).every(f=>f.startsWith('gate-paper-signals-')));
 await new Promise(r=>setImmediate(r));
 assert.ok(observed[0]?.qty>0);
});
