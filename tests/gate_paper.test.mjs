import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {GatePaperAccount,fetchKrwPerUsd,GATE_PAPER_FILE,GATE_PAPER_DEFAULTS} from '../gate_paper.mjs';
import {scalpGateExecConfig} from '../gateio_scalp_adapter.mjs';
import {ladderReplayConfig,replayCapitalUSD} from '../daily_backtest.mjs';

const BAR=300000,H=3600000;
const config=scalpGateExecConfig({SCALP_GATE_MODE:'LIVE',SCALP_GATE_CONFIRM:'REAL_MONEY_SCALP'});
const start=Date.parse('2026-12-13T15:00:00Z'); // 00:00 KST
const sig=(symbol,at,extra={})=>({kind:'MOVE_REVERSAL',at,barAt:Math.floor(at/BAR)*BAR,entered:true,symbol,score:{score:85},plan:{entry:100},direction:'LONG',...extra});
const okJson=j=>({ok:true,json:async()=>j});
function bars(from,to,priceAt){const out=[];for(let x=from;x<to;x+=BAR){const p=priceAt(x),q=priceAt(x+BAR);out.push([x,p,Math.max(p,q)*1.001,Math.min(p,q)*0.999,q])}return out}
function fixture({dir=fs.mkdtempSync(path.join(os.tmpdir(),'gp-')),records=[],priceAt=()=>100}={}){
 const calls=[];let now=start+60000,busy=false;
 const raw={loadContracts:async()=>{calls.push('loadContracts')},rawContracts:new Map([['SOLUSDT',{taker_fee_rate:'0.0005'}],['ETHUSDT',{taker_fee_rate:'0.0005'}]]),
  klines:async(s,iv,n)=>{calls.push(`klines:${s}`);assert.equal(iv,'5m');assert.ok(n<=2000);const end=Math.floor(now/BAR)*BAR;return bars(end-n*BAR,end+BAR,priceAt)}};
 // Any other property the account touches (an order, a balance, a position) fails the test.
 const market=new Proxy(raw,{get(o,k){if(!(k in o))throw Error('touched '+String(k));return o[k]}});
 const fetchFn=async url=>url.includes('er-api')?okJson({rates:{KRW:1350}}):okJson({});
 const mk=(o={})=>new GatePaperAccount({directory:dir,config:()=>config,records:()=>records,market,fetchFn,now:()=>now,wait:async()=>{},isBusy:()=>busy,...o});
 return {dir,calls,mk,records,set:x=>{now=x},busy:b=>{busy=b}};
}

test('the KRW rate: the first source that answers, else the next, else none', async () => {
 assert.deepEqual((await fetchKrwPerUsd({fetchFn:async u=>okJson({rates:{KRW:1351.2}}),now:()=>5})), {rate:1351.2,source:'open.er-api.com',at:5});
 const r=await fetchKrwPerUsd({fetchFn:async u=>u.includes('er-api')?{ok:false}:okJson({rates:{KRW:1349}}),now:()=>5});
 assert.equal(r.source,'frankfurter.app'); assert.equal(r.rate,1349);
 assert.equal(await fetchKrwPerUsd({fetchFn:async()=>{throw Error('down')}}), null);
 assert.equal(await fetchKrwPerUsd({fetchFn:async()=>okJson({rates:{KRW:3}})}), null, 'an absurd rate is refused');
});

test('₩10,000,000 at the start rate; no rate -> nothing read and the start waits', async () => {
 const f=fixture();
 const none=f.mk({fetchFn:async()=>{throw Error('down')}});
 assert.equal(await none.tick(), null);
 assert.equal(none.status().error, 'FX_UNAVAILABLE'); assert.equal(none.status().startedAt, null); assert.deepEqual(f.calls, []);
 const a=f.mk(); await a.tick();
 const s=a.status();
 assert.equal(s.capitalKRW, 10_000_000); assert.equal(s.fx.rate, 1350); assert.equal(s.capitalUSD, 7407.41);
 assert.equal(s.kind, 'PAPER'); assert.equal(s.result.equityKRW, 10_000_000); assert.equal(s.result.trades, 0);
 const fixed=fixture().mk({krwPerUsd:1400}); await fixed.tick();
 assert.equal(fixed.status().fx.source, 'GATE_PAPER_KRW_PER_USD'); assert.equal(fixed.status().capitalUSD, 7142.86);
});

test('signals after the start only, on Gate candles, sized on the paper capital; reads only public candles', async () => {
 const sAt=start+2*H+30000,entryAt=Math.ceil(sAt/BAR)*BAR;
 // Flat at 100, then +3 % after the entry: the ladder's take profit.
 const f=fixture({priceAt:x=>x<entryAt?100:Math.min(103,100+(x-entryAt)/BAR)});
 f.records.push(sig('ETHUSDT',start-H), sig('SOLUSDT',sAt));
 const a=f.mk(); await a.tick();
 f.set(entryAt+4*H); const r=await a.tick();
 assert.equal(r.signals.logged, 1, 'the signal before the start is not taken');
 assert.equal(r.trades, 1); assert.ok(r.pnlUSD>0); assert.equal(r.recent[0].symbol, 'SOLUSDT');
 assert.equal(r.equityUSD, +(7407.41+r.pnlUSD).toFixed(2));
 // Scaled from the normalized replay capital to $7,407.41: the margin is that share of it.
 const k=7407.41/replayCapitalUSD(ladderReplayConfig(config));
 assert.ok(r.recent[0].marginUSD>10*k && r.recent[0].marginUSD<=100*k*1.5, String(r.recent[0].marginUSD));
 assert.ok(f.calls.every(c=>c==='loadContracts'||c==='klines:SOLUSDT'), f.calls.join());
 assert.ok(Math.abs(r.pnlKRW-r.pnlUSD*1350)<2); assert.equal(r.equityKRW, 10_000_000+r.pnlKRW);
 // The page's testnet tiles and table: PF (no loss yet: null), realized in won, adds and the signal kind per trade.
 assert.equal(r.profitFactor, null); assert.equal(r.dayStopPct, 10); assert.ok(Math.abs(r.realizedKRW-r.realizedUSD*1350)<2);
 assert.equal(r.recent[0].adds, 0); assert.equal(r.recent[0].kind, 'MOVE_REVERSAL');
 // Compound (user 2026-12-16 "복리로 바꿔"): the next entry sizes on start + realized.
 assert.equal(r.compound, true); assert.equal(r.sizingUSD, +(7407.41+r.realizedUSD).toFixed(2));
 // 하루 손실 한도 the real account's way (Sung 2026-12-16 "실계좌처럼 맞춰"): 10% of the day's highest paper balance, not of
 // the start capital; today's closed loss against it.
 const dl=r.dayLimit;
 assert.equal(dl.day, new Date(entryAt+4*H+9*H).toISOString().slice(0,10));
 assert.ok(dl.baseUSD>=r.equityUSD-0.01 && dl.baseUSD>7407.41, JSON.stringify(dl));
 assert.ok(Math.abs(dl.limitUSD-dl.baseUSD*0.1)<0.02); assert.ok(dl.limitUSD>740.74, 'above the start-capital limit after a win');
 assert.equal(dl.lossUSD, 0); assert.equal(dl.stopped, false);
});

test('a trade still running is a position; the list survives a restart and a rotated scan log', async () => {
 const sAt=start+H+30000,entryAt=Math.ceil(sAt/BAR)*BAR;
 const f=fixture({priceAt:x=>x<entryAt?100:99.9});
 f.records.push(sig('SOLUSDT',sAt));
 const a=f.mk(); await a.tick();
 f.set(entryAt+H); let r=await a.tick();
 assert.equal(r.positions.length, 1); assert.equal(r.positions[0].exitAt, null); assert.ok(r.unrealizedUSD<0);
 f.records.length=0;
 const b=f.mk(); r=await b.tick();
 assert.equal(b.status().startedAt, a.status().startedAt); assert.equal(r.signals.logged, 1); assert.equal(r.positions.length, 1);
 assert.ok(fs.existsSync(path.join(f.dir, GATE_PAPER_FILE)));
 assert.doesNotMatch(fs.readFileSync(path.join(f.dir, GATE_PAPER_FILE),'utf8'), /secret|apiKey|API_KEY/i);
});

test('never reads while the live scan runs, and off means off', async () => {
 const sAt=start+H+30000;
 const f=fixture(); f.records.push(sig('SOLUSDT',sAt));
 const a=f.mk(); await a.tick();
 f.set(sAt+H); f.busy(true); f.calls.length=0;
 await a.tick();
 assert.ok(!f.calls.some(c=>c.startsWith('klines')), 'no candle read during the live scan');
 const off=fixture().mk({enabled:false});
 assert.equal(await off.tick(), null); assert.equal(off.status().startedAt, null);
 assert.equal(GATE_PAPER_DEFAULTS.capitalKRW, 10_000_000);
});

test('a signal the real account skipped for its own money (no margin left, its day stop, too small) still reaches the paper account; other skips do not', async () => {
 const sAt=start+2*H+30000,entryAt=Math.ceil(sAt/BAR)*BAR;
 const f=fixture({priceAt:x=>x<entryAt?100:Math.min(103,100+(x-entryAt)/BAR)});
 const skipped=(symbol,at,reason)=>sig(symbol,at,{entered:false,reason});
 f.records.push(skipped('SOLUSDT',sAt,'ACCOUNT_MARGIN_RESERVE'),skipped('ETHUSDT',sAt+H,'SPREAD_TOO_WIDE'));
 const a=f.mk(); await a.tick();
 f.set(entryAt+4*H); const r=await a.tick();
 assert.equal(r.signals.logged, 1, 'the margin-reserve skip is taken, the wide-spread skip is not');
 assert.equal(r.trades, 1); assert.equal(r.recent[0].symbol, 'SOLUSDT');
});

test('the paper fill is the open of the bar right after the signal bar, as the live scan orders (user 2026-12-14 HEIUSDT)', async () => {
 const {paperEntryBar}=await import('../gate_paper.mjs');
 const close=Date.parse('2026-12-13T16:30:00Z'); // the 01:25-01:30 KST bar closed; the live scan logs at 01:30:08 and orders seconds later
 assert.equal(paperEntryBar({at:close+8739,barAt:close}), close, 'the 01:30 open, not the 01:35 one');
 assert.equal(paperEntryBar({at:close+BAR+5000,barAt:close}), close+2*BAR, 'a record written in a later bar keeps the next open after it');
 assert.equal(paperEntryBar({at:close+8739}), close+BAR, 'no barAt: the next open after the record');
 assert.equal(paperEntryBar({at:close+8739,barAt:close+1234}), close+BAR, 'a barAt off the 5m grid is not trusted');
 // In the replay: the price jumps at the second bar, so the fill shows which open was taken.
 const sAt=start+2*H+8000,closeAt=start+2*H;
 const f=fixture({priceAt:x=>x<=closeAt?100:x<closeAt+2*BAR?102:102});
 f.records.push(sig('SOLUSDT',sAt));
 const a=f.mk(); await a.tick();
 f.set(closeAt+2*H); const r=await a.tick();
 const t=[...r.recent,...r.positions][0];
 assert.equal(t.at, closeAt, 'entered at the bar opening when the signal bar closed');
});

test('보유 중 card data like the testnet card, and 전량 청산 closes the paper position only (user 2026-12-14 "이런식으로 보유중인 것도 자세하게 알려줘야지")', async () => {
 const sAt=start+H+30000,entryAt=Math.floor(sAt/BAR)*BAR; // the bar opening as the signal bar closed (paperEntryBar)
 const f=fixture({priceAt:x=>x<=entryAt?100:99.5});
 f.records.push(sig('SOLUSDT',sAt,{evidence:{movePct:4.3,moveAtr:7.5,retracedPct:35,climaxVolumeRatio:9.7,rsiPeak:22,rejection:"WICK",interval:"5m"},withTrend:true,trend4h:'up'}));
 const a=f.mk(); await a.tick();
 f.set(entryAt+H); let r=await a.tick();
 const p=r.positions[0];
 assert.equal(p.key, `SOLUSDT|LONG|${entryAt}`);
 assert.equal(p.firstEntryPrice, 100); assert.equal(p.averageEntryPrice, 100); assert.ok(p.currentPrice<100);
 assert.ok(p.quantity>0); assert.ok(p.openMarginUSD>0); assert.ok(p.unrealizedUSD<0); assert.ok(p.unrealizedPct<0);
 assert.ok(p.realizedOpenUSD<0, 'the entry fee so far'); assert.equal(p.filled, 1); assert.equal(p.stepsPlanned, 4);
 assert.ok(p.tpPrice>100); assert.ok(p.nextAddPrice<100); assert.ok(p.linePrice<p.nextAddPrice*1.0001||p.linePrice<100); assert.equal(p.lineRoePct, 75);
 assert.ok(p.scalpScore?.breakdown && typeof p.scalpScore.breakdown.movePct==='number', 'score items for 진입 이유');
 assert.equal(p.closeRequestedAt, null);
 // Money and quantity at the paper capital: margin = qty x avg / leverage.
 assert.ok(Math.abs(p.quantity*p.averageEntryPrice/p.leverage-p.openMarginUSD)<0.05, `${p.quantity} ${p.openMarginUSD}`);
 assert.deepEqual(a.closePaper('NOPE|LONG|1'), {ok:false,status:404,error:'POSITION_NOT_FOUND'});
 const press=entryAt+H+60000; f.set(press);
 const c=a.closePaper(p.key);
 assert.equal(c.ok, true); assert.equal(c.paper, true); assert.equal(c.closeAt, entryAt+H+BAR);
 f.set(entryAt+H+2*BAR); r=await a.tick();
 assert.equal(r.positions.length, 0);
 assert.equal(r.recent[0].reason, 'MANUAL_CLOSE'); assert.equal(r.recent[0].exitAt, entryAt+H+BAR, 'closed at the next 5m open');
 // A restart keeps the press, and the market proxy shows nothing but candles was touched.
 const b=f.mk(); r=await b.tick(); assert.equal(r.recent[0].reason, 'MANUAL_CLOSE');
 assert.ok(f.calls.every(x=>x==='loadContracts'||x.startsWith('klines:')), f.calls.join());
});

test('paper replay records per-symbol skips and counts (signal filter + portfolio limit) and preserves them across checkpoints', async () => {
 const sAt=start+2*H+30000,entryAt=Math.floor(sAt/BAR)*BAR;
 // Flat price so SOLUSDT stays open while a later SOLUSDT signal arrives after the 1h cooldown -> SYMBOL_ALREADY_HELD.
 const f=fixture({priceAt:()=>100});
 f.records.push(
  sig('SOLUSDT',sAt,{score:{score:85,grade:'A'}}),
  // Low score signal -> excluded by selectReplaySignals as SCORE_BELOW_MINIMUM.
  sig('ETHUSDT',sAt+BAR,{entered:false,reason:'SCORE_BELOW_MINIMUM',score:{score:61,grade:'C',breakdown:{movePct:10}}}),
  // Second SOLUSDT signal within 1h cooldown -> COOLDOWN.
  sig('SOLUSDT',sAt+20*60000,{score:{score:84,grade:'A'}}),
  // Third SOLUSDT signal after 1h cooldown while SOLUSDT is still open -> portfolio skip SYMBOL_ALREADY_HELD.
  sig('SOLUSDT',sAt+70*60000,{score:{score:84,grade:'A'}}),
 );
 const a=f.mk(); await a.tick();
 f.set(entryAt+4*H); const r=await a.tick();
 assert.ok(Array.isArray(r.skipCounts)&&r.skipCounts.length>=3, JSON.stringify(r.skipCounts));
 assert.ok(Array.isArray(r.skips)&&r.skips.length>=3, JSON.stringify(r.skips));
 const ethSkip=r.skips.find(x=>x.symbol==='ETHUSDT'&&x.reason==='SCORE_BELOW_MINIMUM');
 assert.ok(ethSkip, 'filtered signal recorded with symbol and reason: '+JSON.stringify(r.skips));
 assert.equal(ethSkip.score, 61);
 assert.deepEqual(ethSkip.breakdown, {movePct:10});
 const cdSkip=r.skips.find(x=>x.symbol==='SOLUSDT'&&x.reason==='COOLDOWN');
 assert.ok(cdSkip, 'cooldown skip recorded: '+JSON.stringify(r.skips));
 const heldSkip=r.skips.find(x=>x.symbol==='SOLUSDT'&&x.reason==='SYMBOL_ALREADY_HELD');
 assert.ok(heldSkip, 'portfolio skip recorded with symbol and reason: '+JSON.stringify(r.skips));
 assert.ok(r.skipCounts.some(c=>c.reason==='SCORE_BELOW_MINIMUM'&&c.count===1));
 assert.ok(r.skipCounts.some(c=>c.reason==='COOLDOWN'&&c.count===1));
 assert.ok(r.skipCounts.some(c=>c.reason==='SYMBOL_ALREADY_HELD'&&c.count===1));
 // Checkpoint persistence: advancing time past cutLagMs keeps the portfolio skip in frozen.skipLog.
 f.set(entryAt+5*H);
 const r2=await a.tick();
 assert.ok(r2.skips.some(x=>x.symbol==='SOLUSDT'&&x.reason==='SYMBOL_ALREADY_HELD'), 'skip preserved after checkpoint');
});

