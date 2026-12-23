// 가상 - 알트 추종 (btc_follow_paper.mjs): public reads only, entry on a BTC bounce pullback, stop / target on the tickers,
// BTC-break exit, its own file, its own Telegram tag, the env switches.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {BtcFollowPaper,btcFollowPaperConfig,BTC_FOLLOW_ALERT_LABEL,BTC_FOLLOW_PAPER_FILE} from '../btc_follow_paper.mjs';

const H=3600000;
// BTC: flat, a low at candle 780, back up 4% by the last closed candle (799). ALT follows BTC and pulls back on candle 799.
function fixture(t0){
 const n=800,btc=[],alt=[];
 for(let i=0;i<n;i++){
  const w=Math.sin(i/3)*0.002; // shared wiggle: correlation
  const b=i<780?100*(1+w):i===780?96:Math.min(100,96+(i-780)*0.25)*(1+w);
  btc.push([t0+i*H,b,b*1.001,i===780?95:b*0.999,b,1,t0+(i+1)*H-1,b]);
  let a=10*(1+2*w);
  if(i===780)a=9.2;else if(i>780){const up=Math.min(10.4,9.2+(i-780)*0.1);a=up*(1+2*w);if(i>=797)a=10.0}
  const o=i===799?9.85:a,l=i===780?9:Math.min(o,a)*0.999;
  alt.push([t0+i*H,o,Math.max(o,a)*1.001,l,i===799?9.95:a,1,t0+(i+1)*H-1,a]);
 }
 return {btc,alt};
}
function market(t0,state){
 const {btc,alt}=fixture(t0);
 return {klines:async s=>s==='BTCUSDT'?btc:s==='ALTUSDT'?alt:[],tickers:async()=>[{contract:'ALT_USDT',last:String(state.alt),mark_price:String(state.alt),funding_rate:'0.0001'}],
  order:()=>{throw Error('no orders')}};
}
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'bf-'));

test('config: retired off by default, opt-in on switch, alt list',()=>{
 assert.equal(btcFollowPaperConfig({}).enabled,false);assert.equal(btcFollowPaperConfig({}).telegram,true);
 assert.equal(btcFollowPaperConfig({BTC_FOLLOW_PAPER:'on'}).enabled,true);
 assert.equal(btcFollowPaperConfig({BTC_FOLLOW_PAPER:'off'}).enabled,false);
 assert.equal(btcFollowPaperConfig({BTC_FOLLOW_PAPER_TELEGRAM:'off'}).telegram,false);
 assert.deepEqual(btcFollowPaperConfig({BTC_FOLLOW_ALTS:'solusdt, BTCUSDT,bad'}).alts,['SOLUSDT']);
});

test('public reads only, a pullback entry, then the target on the tickers',async()=>{
 const t0=Date.UTC(2025,0,1),now=t0+800*H+60000,dir=tmp(),said=[],st={alt:9.96};
 const p=new BtcFollowPaper({directory:dir,market:market(t0,st),alts:['ALTUSDT'],params:{rallyPct:2.5,minCorr:0.3,depth:0.25},notify:t=>said.push(t),now:()=>now});
 assert.deepEqual(Object.keys(p.market).sort(),['klines','tickers']);
 const r=await p.scan();
 assert.equal(r.ok,true);assert.equal(r.regime,1);
 assert.equal(p.state.positions.length,1,JSON.stringify(p.state.lastScan));
 const pos=p.state.positions[0];assert.equal(pos.side,1);assert.equal(pos.entry,9.96);
 assert.ok(said[0].startsWith(BTC_FOLLOW_ALERT_LABEL)&&said[0].includes('실제 주문 없음'));
 assert.ok(fs.existsSync(path.join(dir,BTC_FOLLOW_PAPER_FILE)));
 // the same swing does not enter twice
 await p.scan();assert.equal(p.state.positions.length,1);
 st.alt=pos.target+0.01;await p.check();
 assert.equal(p.state.positions.length,0);
 const c=p.state.closed[0];assert.equal(c.reason,'TARGET');assert.ok(c.netUSD>0);
 assert.ok(said.at(-1).includes('익절'));
 const s=p.status();assert.equal(s.trades,1);assert.equal(s.positions.length,0);assert.ok(s.equityUSD>s.capitalUSD);
 // a new instance resumes from the file
 const q=new BtcFollowPaper({directory:dir,market:market(t0,st),alts:['ALTUSDT'],now:()=>now});assert.equal(q.status().trades,1);
});

test('stop on the tickers and the manual close',async()=>{
 const t0=Date.UTC(2025,0,1),now=t0+800*H+60000,st={alt:9.96};
 const p=new BtcFollowPaper({directory:tmp(),market:market(t0,st),alts:['ALTUSDT'],params:{rallyPct:2.5,minCorr:0.3,depth:0.25},now:()=>now});
 await p.scan();const pos=p.state.positions[0];
 st.alt=pos.stop-0.01;await p.check();
 assert.equal(p.state.closed[0].reason,'STOP');assert.ok(p.state.closed[0].netUSD<0);
 assert.deepEqual(await p.closeManual('nope'),{ok:false,error:'POSITION_NOT_FOUND'});
});
