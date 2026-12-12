import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scoreCrimeCandidate, formatCrimeRadarAlert, summarizeBingxWhaleCvd, computeCrimeEntryPlan, CrimePumpRadar } from '../crime_radar.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'signal-lab-crime-radar-'));

test('scoreCrimeCandidate ranks small-cap OI buildup + negative funding + on-chain outflow high and flags CEX inflow as TOP_WARNING', () => {
  // Majors & TradFi excluded
  assert.equal(scoreCrimeCandidate({ symbol: 'BTCUSDT', lastPrice: 60000, quoteVolume24hUSD: 50_000_000 }), null);
  assert.equal(scoreCrimeCandidate({ symbol: 'NCSKANTHROPIC2USDUSDT', lastPrice: 105, quoteVolume24hUSD: 10_000_000 }), null);

  // High-conviction pre-pump candidate
  const cand = scoreCrimeCandidate({
    symbol: 'EVAAUSDT',
    lastPrice: 3.2,
    change24hPct: 28,
    quoteVolume24hUSD: 20_000_000,
    oiUSD: 14_000_000,
    prevOiUSD: 9_000_000,
    fundingRate: -0.0018,
    onchainEvents: [{ symbol: 'EVAA', kind: 'INSIDER_CEX_OUTFLOW' }],
  });
  assert.ok(cand.score >= 85, `expected >= 85, got ${cand.score}`);
  assert.equal(cand.stage, 'HIGH_ALERT');
  assert.equal(cand.onchainFlag, 'INSIDER_OUTFLOW');
  assert.equal(cand.topWarning, false);
  const txt = formatCrimeRadarAlert(cand);
  assert.match(txt, /크라임 후보/);
  assert.match(txt, /EVAAUSDT/);
  assert.doesNotMatch(txt, /매집|품절/);

  // Top warning when insider CEX inflow arrives
  const top = scoreCrimeCandidate({
    symbol: 'EVAAUSDT',
    lastPrice: 13.0,
    change24hPct: 450,
    quoteVolume24hUSD: 80_000_000,
    oiUSD: 25_000_000,
    fundingRate: -0.0002,
    onchainEvents: [{ symbol: 'EVAA', kind: 'INSIDER_CEX_INFLOW' }],
  });
  assert.equal(top.topWarning, true);
  assert.equal(top.stage, 'TOP_WARNING');
  assert.match(formatCrimeRadarAlert(top), /크라임·위험 점검/);
  assert.match(formatCrimeRadarAlert(top), /참고지갑 거래소 입금/);
  assert.doesNotMatch(formatCrimeRadarAlert(top), /고점|설거지/);
});

test('summarizeBingxWhaleCvd merges same-ms fills and scoreCrimeCandidate rewards CVD whale accumulation & flags distribution', () => {
  const t0 = 1_700_000_000_000;
  // Two split fills at the exact same timestamp/side merge into one $18k purple whale buy; shrimp sells $150 x 20
  const accTrades = [
    { time: t0, price: '1', qty: '10000', quoteQty: '10000', isBuyerMaker: false },
    { time: t0, price: '1', qty: '8000', quoteQty: '8000', isBuyerMaker: false },
    { time: t0 + 5000, price: '1', qty: '25000', quoteQty: '25000', isBuyerMaker: false },
    ...Array.from({ length: 20 }, (_, i) => ({
      time: t0 + 10_000 + i * 1000,
      price: '1',
      qty: '150',
      quoteQty: '150',
      isBuyerMaker: true,
    })),
  ];
  const whaleAcc = summarizeBingxWhaleCvd(accTrades, {
    quoteVolume24h: 15_000_000,
    referenceQuoteVolume24h: 2_000_000_000,
  });
  assert.equal(whaleAcc.whaleCount, 2);
  assert.equal(whaleAcc.whaleCvdUSD, 43_000);
  assert.ok(whaleAcc.shrimpCvdUSD < 0);
  assert.equal(whaleAcc.divergence, 'ACCUMULATION');

  const base = scoreCrimeCandidate({
    symbol: 'BARUSDT',
    lastPrice: 0.5,
    change24hPct: 18,
    quoteVolume24hUSD: 15_000_000,
    oiUSD: 7_000_000,
    fundingRate: -0.0008,
  });
  const boosted = scoreCrimeCandidate({
    symbol: 'BARUSDT',
    lastPrice: 0.5,
    change24hPct: 18,
    quoteVolume24hUSD: 15_000_000,
    oiUSD: 7_000_000,
    fundingRate: -0.0008,
    whaleCvd: whaleAcc,
  });
  assert.equal(boosted.score - base.score, 18);
  assert.equal(boosted.cvdWhale.flag, 'WHALE_ACCUMULATION');
  const alertText = formatCrimeRadarAlert(boosted);
  assert.match(alertText, /🐋 CVD 고래/);
  assert.match(alertText, /대형 체결 순매수\/소형 체결 순매도/);

  // Whale distribution on a pumped coin (+65%) triggers TOP_WARNING
  const distTrades = [
    { time: t0, price: '1', qty: '40000', quoteQty: '40000', isBuyerMaker: true },
    ...Array.from({ length: 15 }, (_, i) => ({
      time: t0 + 1000 + i * 1000,
      price: '1',
      qty: '200',
      quoteQty: '200',
      isBuyerMaker: false,
    })),
  ];
  const whaleDist = summarizeBingxWhaleCvd(distTrades, {
    quoteVolume24h: 15_000_000,
    referenceQuoteVolume24h: 2_000_000_000,
  });
  assert.equal(whaleDist.divergence, 'DISTRIBUTION');
  const dumped = scoreCrimeCandidate({
    symbol: 'BARUSDT',
    lastPrice: 0.85,
    change24hPct: 65,
    quoteVolume24hUSD: 15_000_000,
    oiUSD: 7_000_000,
    fundingRate: -0.0002,
    whaleCvd: whaleDist,
  });
  assert.equal(dumped.topWarning, true);
  assert.equal(dumped.stage, 'TOP_WARNING');
  assert.equal(dumped.cvdWhale.flag, 'WHALE_DISTRIBUTION');
});

test('CrimePumpRadar scans BingX tickers, tracks OI delta across scans, alerts once per cooldown, and persists state', async () => {
  const dir = tmp();
  const sent = [];
  let oiVal = 8_000_000;
  const radar = new CrimePumpRadar({
    directory: dir,
    enabled: true,
    sendTelegram: true,
    alertMinScore: 70,
    cooldownMs: 3600_000,
    fetchTickers: async () => [
      { symbol: 'BTC-USDT', lastPrice: '60000', quoteVolume: '900000000', priceChangePercent: '2' },
      { symbol: 'FOOUSDT', venueSymbol: 'FOO-USDT', lastPrice: '1.25', quoteVolume: '12000000', priceChangePercent: '24' },
    ],
    fetchSymbolMetrics: async () => ({ oiUSD: oiVal, fundingRate: -0.0016 }),
    getOnchainEvents: () => [{ symbol: 'FOO', kind: 'CEX_OUTFLOW', timestamp: Date.now() - 60_000 }],
    sendText: async text => { sent.push(text); },
  });

  const r1 = await radar.scanOnce();
  assert.equal(r1.ok, true);
  assert.equal(r1.candidates.length, 1);
  assert.equal(r1.candidates[0].symbol, 'FOOUSDT');
  assert.ok(r1.candidates[0].score >= 70);
  assert.equal(sent.length, 1);

  // Second scan with higher OI still respects cooldown (no duplicate spam)
  oiVal = 12_000_000;
  const r2 = await radar.scanOnce();
  assert.equal(r2.candidates[0].oiChangePct, 50);
  assert.equal(sent.length, 1);

  // Reload from disk preserves candidates & prevOi
  const reloaded = new CrimePumpRadar({ directory: dir });
  assert.equal(reloaded.status().candidates.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('joined scans persist one detection per symbol and type even with Telegram off', async t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const ticker = {symbol:'FOO-USDT',lastPrice:'1',quoteVolume:'12000000',priceChangePercent:'24'};
  let now = Date.now(), rows = [ticker, ticker], reads = 0;
  const radar = new CrimePumpRadar({directory:dir,now:()=>now,alertMinScore:55,
    fetchTickers:async()=>rows,fetchSymbolMetrics:async()=>{reads++;return {oiUSD:8000000,fundingRate:-0.0016}}});
  await Promise.all([radar.scanOnce(),radar.scanOnce()]);
  assert.equal(reads,1);
  assert.equal(radar.status().candidates.length,1);
  now+=900000;
  await radar.scanOnce();
  assert.equal(radar.status().detections.length,1);
  assert.equal(radar.status().detections[0].detectedAt,now);
  rows=[];
  assert.equal((await radar.scanOnce()).ok,false);
  assert.equal(radar.status().candidates.length,1);
  rows=[{...ticker,symbol:'BTC-USDT'}];
  await radar.scanOnce();
  const saved=new CrimePumpRadar({directory:dir}).status();
  assert.equal(saved.candidates.length,0);
  assert.equal(saved.detections[0].symbol,'FOOUSDT');
});

test('candidate cards show warning, score, reason and escaped text',async()=>{
  const {candidateCards}=await import('../public/crime_radar_ui.js');
  const html=candidateCards([{symbol:'FOOUSDT',score:60,topWarning:true,reasons:['<b>거래소 입금</b>'],detectedAt:1}],75,{history:true});
  for(const phrase of ['FOOUSDT','위험 경보','60점','최근 감지','KST','&lt;b&gt;거래소 입금'])assert.ok(html.includes(phrase));
});

test('entry review uses the configured cutoff and places market warnings above score',async()=>{
  const {candidatePriority,scanNeedsRefresh}=await import('../public/crime_radar_ui.js');
  assert.equal(candidatePriority({score:79},80)[0],'watch');
  assert.equal(candidatePriority({score:54},80)[0],'neutral');
  assert.equal(candidatePriority({score:80},80)[0],'ready');
  assert.equal(candidatePriority({score:100,stage:'OVERHEATED'},80)[0],'caution');
  assert.equal(candidatePriority({score:100,cvdWhale:{flag:'WHALE_DISTRIBUTION'}},80)[0],'caution');
  assert.equal(candidatePriority({score:100,topWarning:true,stage:'OVERHEATED'},80,{stale:true})[0],'danger');
  assert.equal(candidatePriority({score:100},80,{history:true})[0],'neutral');
  const data={ready:true,enabled:true,pollSec:900,lastScanAt:100000};
  assert.equal(scanNeedsRefresh(data,1899999),false);
  assert.equal(scanNeedsRefresh(data,1900000),true);
  assert.equal(scanNeedsRefresh({...data,lastError:'BINGX_TICKERS_UNAVAILABLE'},100000),true);
  assert.match(candidatePriority({score:100},80,{stale:true})[1],/진입 보류/);
});

test('open longs outside the candidate inspection limit get fresh warnings, cleared on exit or re-entry',async()=>{
  const {holdingCards}=await import('../public/crime_radar_ui.js');
  const now=1700000000000;
  const ticker=(symbol,change)=>({symbol,lastPrice:'1',quoteVolume:'10000000',priceChangePercent:change});
  const tickers=[...Array.from({length:6},(_,i)=>ticker('FAKE'+i+'-USDT',200+i)),ticker('HOLD-USDT',9)];
  let holdings=[{symbol:'HOLDUSDT',inProfit:true,openedAt:now-60000}];
  const radar=new CrimePumpRadar({maxInspect:5,now:()=>now,fetchTickers:async()=>tickers,getHeldLongs:async()=>holdings,
    getOnchainEvents:()=>[{symbol:'HOLD',kind:'CEX_INFLOW',timestamp:now-1000}]});
  await radar.scanOnce();
  const status=await radar.holdingStatus();
  assert.equal(status.warnings[0].symbol,'HOLDUSDT');
  assert.equal(radar.status().candidates.some(row=>row.symbol==='HOLDUSDT'),false);
  assert.match(holdingCards(status),/익절 검토/);
  assert.doesNotMatch(holdingCards(status,{stale:true}),/익절 검토/);
  holdings[0].inProfit=false;
  assert.match(holdingCards(await radar.holdingStatus()),/위험 점검/);
  holdings[0].openedAt=now+1000;
  assert.deepEqual((await radar.holdingStatus()).warnings,[]);
  holdings=[];
  assert.deepEqual((await radar.holdingStatus()).warnings,[]);
  holdings=null;
  assert.equal((await radar.holdingStatus()).verified,false);
});

test('automatic orders use complete current metrics and monitor owned longs beyond the entry volume range',async()=>{
 const at=1700000000000,calls=[];
 let complete=true;
 const radar=new CrimePumpRadar({now:()=>at,alertMinScore:60,getStrategyLongs:()=>['HOLDUSDT'],
  fetchTickers:async()=>['HOLD','READY'].map(s=>({symbol:s+'-USDT',quoteVolume:s==='HOLD'?400000000:2000000,lastPrice:1,priceChangePercent:20})),
  fetchSymbolMetrics:async()=>({oiUSD:3000000,fundingRate:-.002,marketDataComplete:complete}),
  getOnchainEvents:()=>[{symbol:'HOLD',kind:'CEX_INFLOW',timestamp:at}],
  onTradingScan:s=>calls.push(s)});
 await radar.scanOnce();
 assert.deepEqual(calls[0].tops.map(x=>x.symbol),['HOLDUSDT']);
 assert.deepEqual(calls[0].entries.map(x=>x.symbol),['READYUSDT']);
 complete=false;await radar.scanOnce();assert.deepEqual(calls[1].entries,[]);
});

test('CrimePumpRadar sends downgrade alert when a HIGH_ALERT candidate drops back to WATCH and does not spam', async t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sent = [];
  let funding = -0.0018;
  let onchain = [{ symbol: 'FOO', kind: 'INSIDER_CEX_OUTFLOW', timestamp: Date.now() - 30_000 }];
  const radar = new CrimePumpRadar({
    directory: dir,
    enabled: true,
    sendTelegram: true,
    alertMinScore: 75,
    cooldownMs: 3600_000,
    fetchTickers: async () => [
      { symbol: 'FOO-USDT', lastPrice: '1.25', quoteVolume: '12000000', priceChangePercent: '24' },
    ],
    fetchSymbolMetrics: async () => ({ oiUSD: 8_000_000, fundingRate: funding, marketDataComplete: true }),
    getOnchainEvents: () => onchain,
    sendText: async text => { sent.push(text); },
  });

  // Scan 1: HIGH_ALERT (>= 75) -> sends 크라임 후보 alert
  const r1 = await radar.scanOnce();
  assert.equal(r1.ok, true);
  assert.ok(r1.candidates[0].score >= 75, `expected >= 75, got ${r1.candidates[0].score}`);
  const highScore = r1.candidates[0].score;
  assert.equal(sent.length, 1);
  assert.match(sent[0], /크라임 후보/);

  // Scan 2: drops to WATCH (55..74) -> sends 크라임 → 관찰 후보 downgrade alert
  onchain = [];
  funding = -0.0008;
  const r2 = await radar.scanOnce();
  assert.equal(r2.ok, true);
  assert.ok(r2.candidates[0].score >= 55 && r2.candidates[0].score < 75, `expected WATCH score 55..74, got ${r2.candidates[0].score}`);
  assert.equal(sent.length, 2);
  assert.match(sent[1], /크라임 → 관찰 후보/);
  assert.match(sent[1], new RegExp(`이전 ${highScore}점`));
  assert.match(sent[1], /• 의미:/);

  // Scan 3: remains in WATCH -> no duplicate downgrade alert
  const r3 = await radar.scanOnce();
  assert.equal(r3.ok, true);
  assert.equal(sent.length, 2);
});

test('CrimePumpRadar auto-exits held TOP_WARNING longs in profit or loss, deduplicates same position, and resets after close', async t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = 1_700_000_000_000;
  const sent = [];
  const execCalls = [];
  let holdings = [
    { symbol: 'WINUSDT', inProfit: true, openedAt: now - 60_000 },
    { symbol: 'LOSSUSDT', inProfit: false, openedAt: now - 60_000 },
  ];
  const radar = new CrimePumpRadar({
    directory: dir,
    enabled: true,
    sendTelegram: true,
    autoExitEnabled: true,
    now: () => now,
    fetchTickers: async () => [
      { symbol: 'WIN-USDT', lastPrice: '2.5', quoteVolume: '15000000', priceChangePercent: '45' },
      { symbol: 'LOSS-USDT', lastPrice: '0.8', quoteVolume: '15000000', priceChangePercent: '-5' },
    ],
    fetchSymbolMetrics: async () => ({ oiUSD: 5_000_000, fundingRate: -0.0002, marketDataComplete: true }),
    getOnchainEvents: () => [
      { symbol: 'WIN', kind: 'INSIDER_CEX_INFLOW', timestamp: now - 10_000 },
      { symbol: 'LOSS', kind: 'CEX_INFLOW', timestamp: now - 10_000 },
    ],
    getHeldLongs: async () => holdings,
    onHeldTopWarning: async (cand, held) => {
      execCalls.push({ symbol: cand.symbol, inProfit: held.inProfit });
      return held.inProfit
        ? { ok: true, halfClosed: true, fullClosed: false, stopResult: { ok: true, stopPrice: 2.01 } }
        : { ok: true, halfClosed: true, fullClosed: false, stopResult: { ok: false, error: 'NOT_IN_PROFIT' } };
    },
    sendText: async text => { sent.push(text); },
  });

  // Scan 1: both profitable and loss-making held longs trigger auto-exit
  const r1 = await radar.scanOnce();
  assert.equal(r1.ok, true);
  assert.equal(execCalls.length, 2);
  assert.equal(r1.autoExits.length, 2);
  const autoMsgs = sent.filter(m => m.includes('실계좌 자동 청산·익절'));
  assert.equal(autoMsgs.length, 2);
  assert.ok(autoMsgs.some(m => m.includes('WINUSDT') && m.includes('본전 스탑 설정 (2.01 USDT)')));
  assert.ok(autoMsgs.some(m => m.includes('LOSSUSDT') && m.includes('본전 스탑 불가 (손실 구간')));

  // Scan 2: same positions still open -> no duplicate 50% close!
  const r2 = await radar.scanOnce();
  assert.equal(r2.autoExits.length, 0);
  assert.equal(execCalls.length, 2);

  // Scan 3: positions closed on exchange -> clears autoExitedPositions
  holdings = [];
  await radar.scanOnce();
  assert.equal(radar.status().autoExitedCount, 0);

  // Scan 4: re-entered WINUSDT -> fresh auto-exit protection triggers again
  holdings = [{ symbol: 'WINUSDT', inProfit: true, openedAt: now - 1_000 }];
  const r4 = await radar.scanOnce();
  assert.equal(r4.autoExits.length, 1);
  assert.equal(execCalls.length, 3);
});

test('CrimePumpRadar auto-enters new HIGH_ALERT candidates ($200~$300, 2~3x), skips held/cooldown/cap, and requires verified holdings', async t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Verify score-adaptive sizing within $200~$300 and 2~3x
  const p76 = computeCrimeEntryPlan({ symbol: 'AUSDT', score: 76, lastPrice: 2.0 });
  assert.equal(p76.marginUSD, 200);
  assert.equal(p76.leverage, 2);
  assert.equal(p76.slPrice, 1.76);
  const p82 = computeCrimeEntryPlan({ symbol: 'BUSDT', score: 82, lastPrice: 2.0 });
  assert.equal(p82.marginUSD, 250);
  assert.equal(p82.leverage, 3);
  const p88 = computeCrimeEntryPlan({ symbol: 'CUSDT', score: 88, lastPrice: 2.0 });
  assert.equal(p88.marginUSD, 300);
  assert.equal(p88.leverage, 3);

  const now = 1_700_000_000_000;
  const sent = [];
  const entries = [];
  let holdings = null; // Unverified holdings -> must NOT enter
  const radar = new CrimePumpRadar({
    directory: dir,
    enabled: true,
    sendTelegram: true,
    alertMinScore: 75,
    autoEntryEnabled: true,
    maxAutoEntryOpen: 1,
    now: () => now,
    fetchTickers: async () => [
      { symbol: 'HELD-USDT', lastPrice: '1.5', quoteVolume: '12000000', priceChangePercent: '24' },
      { symbol: 'NEW1-USDT', lastPrice: '1.25', quoteVolume: '12000000', priceChangePercent: '24' },
      { symbol: 'NEW2-USDT', lastPrice: '0.80', quoteVolume: '12000000', priceChangePercent: '22' },
    ],
    fetchSymbolMetrics: async () => ({ oiUSD: 8_000_000, fundingRate: -0.0018, marketDataComplete: true }),
    getOnchainEvents: () => [
      { symbol: 'HELD', kind: 'INSIDER_CEX_OUTFLOW', timestamp: now - 10_000 },
      { symbol: 'NEW1', kind: 'INSIDER_CEX_OUTFLOW', timestamp: now - 10_000 },
      { symbol: 'NEW2', kind: 'INSIDER_CEX_OUTFLOW', timestamp: now - 10_000 },
    ],
    getHeldLongs: async () => holdings,
    onCrimeEntry: async (cand, plan) => {
      entries.push({ symbol: cand.symbol, plan });
      return { ok: true, orderId: `ord-${entries.length}`, filledQty: 500 };
    },
    sendText: async text => { sent.push(text); },
  });

  // Scan 1: holdings === null -> zero auto entries
  const r0 = await radar.scanOnce();
  assert.equal(r0.autoEntries.length, 0);
  assert.equal(entries.length, 0);

  // Scan 2: HELDUSDT already held, maxAutoEntryOpen=1 -> enters NEW1USDT only, skips HELDUSDT and caps NEW2USDT
  holdings = [{ symbol: 'HELDUSDT', inProfit: true, openedAt: now - 60_000 }];
  const r1 = await radar.scanOnce();
  assert.equal(r1.autoEntries.length, 1);
  assert.equal(entries[0].symbol, 'NEW1USDT');
  assert.ok(entries[0].plan.marginUSD >= 200 && entries[0].plan.marginUSD <= 300);
  assert.ok(entries[0].plan.leverage >= 2 && entries[0].plan.leverage <= 3);
  assert.ok(sent.some(m => m.includes('실계좌 크라임 후보 자동 진입') && m.includes('NEW1USDT')));

  // Scan 3: NEW1USDT now held -> no duplicate entry
  holdings = [
    { symbol: 'HELDUSDT', inProfit: true, openedAt: now - 60_000 },
    { symbol: 'NEW1USDT', inProfit: false, openedAt: now },
  ];
  const r2 = await radar.scanOnce();
  assert.equal(r2.autoEntries.length, 0);
  assert.equal(entries.length, 1);
});

test('summarizeBingxWhaleCvd detects TWAP stealth whale splitting and scoreCrimeCandidate avoids false TOP_WARNING on early CVD-accumulation conflict or stale inflow', () => {
  const t0 = 1_700_000_010_000;
  // 8 uniform $1,600 buys within 12s (each below $10k purple threshold, sum $12.8k >= $10k)
  const twapTrades = Array.from({ length: 8 }, (_, i) => ({
    time: t0 + i * 1500,
    price: '1',
    qty: '1600',
    quoteQty: '1600',
    isBuyerMaker: false,
  }));
  const sw = summarizeBingxWhaleCvd(twapTrades, { quoteVolume24h: 10_000_000, referenceQuoteVolume24h: 2_000_000_000 });
  assert.ok(sw.stealthWhale, 'expected stealthWhale detection');
  assert.equal(sw.stealthWhale.side, 'BUY');
  assert.equal(sw.stealthWhale.count, 8);
  assert.equal(sw.stealthWhale.totalUSD, 12_800);

  const boosted = scoreCrimeCandidate({
    symbol: 'TWAPUSDT',
    lastPrice: 1.0,
    change24hPct: 12,
    quoteVolume24hUSD: 10_000_000,
    oiUSD: 6_000_000,
    fundingRate: -0.0006,
    whaleCvd: sw,
  });
  assert.equal(boosted.cvdWhale.flag, 'STEALTH_ACCUMULATION');
  assert.match(formatCrimeRadarAlert(boosted), /유사 규모 연속 체결/);

  // WLFI-style: early +9.8% + strong whale CVD accumulation + fresh CEX inflow -> INFLOW_CONFLICT (no false TOP_WARNING)
  const whaleAcc = {
    whaleCvdUSD: 42_600, bigCvdUSD: 39_300, shrimpCvdUSD: -108, whaleCount: 2, whaleSharePct: 44.5, divergence: 'ACCUMULATION', trades: 100, totalNotionalUSD: 95_700,
  };
  const conflict = scoreCrimeCandidate({
    symbol: 'WLFIUSDT',
    lastPrice: 0.0151,
    change24hPct: 9.8,
    quoteVolume24hUSD: 2_280_000,
    oiUSD: 1_950_000,
    fundingRate: -0.00035,
    whaleCvd: whaleAcc,
    onchainEvents: [{ symbol: 'WLFI', kind: 'INSIDER_CEX_INFLOW', timestamp: t0 - 600_000 }],
    nowMs: t0,
  });
  assert.equal(conflict.topWarning, false);
  assert.equal(conflict.onchainFlag, 'INFLOW_CONFLICT');

  // Stale CEX inflow (> 4h old) does not trigger TOP_WARNING
  const stale = scoreCrimeCandidate({
    symbol: 'STALEUSDT',
    lastPrice: 1.0,
    change24hPct: 45,
    quoteVolume24hUSD: 10_000_000,
    oiUSD: 6_000_000,
    fundingRate: -0.0005,
    onchainEvents: [{ symbol: 'STALE', kind: 'INSIDER_CEX_INFLOW', timestamp: t0 - 6 * 3600_000 }],
    nowMs: t0,
  });
  assert.equal(stale.topWarning, false);
});





test('restored radar cards show the observation that triggered older alerts', t => {
  const directory = tmp();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const card = { symbol: 'NILUSDT', score: 40, stage: 'TOP_WARNING', topWarning: true,
    reasons: ['⚠️ 참고지갑 거래소 입금(고점경보)', '온체인 참고지갑 대량 출금(매집)'] };
  fs.writeFileSync(path.join(directory, 'crime-radar-state.json'), JSON.stringify({ candidates: [card], detections: [card] }));
  const status = new CrimePumpRadar({ directory }).status();
  for (const restored of [status.candidates[0], status.detections[0]]) {
    assert.deepEqual(restored.reasons, ['⚠️ 참고지갑 거래소 입금', '온체인 참고지갑 대량 출금']);
    assert.equal(restored.stage, card.stage);
  }
});

test('pre-entry catalyst check classifies listing spikes, bearish news, bullish news, and gates CrimePumpRadar auto-entry', async t => {
  const { extractBaseTicker, classifyCrimeCatalyst } = await import('../crime_catalyst.mjs');
  const now = 1_796_200_000_000;

  assert.equal(extractBaseTicker('1000PEPEUSDT'), 'PEPE');
  assert.equal(extractBaseTicker('TRUMPSOL-USDT'), 'TRUMPSOL');

  // 1) Bearish (delisting / hack) -> block LONG
  const bear = classifyCrimeCatalyst('FOOUSDT', [
    { title: '업비트 FOO 유의종목 지정 및 상장폐지 검토', source: 'GoogleNews-KR', published: now - 3600_000 },
  ], { now });
  assert.equal(bear.kind, 'BEARISH');
  assert.equal(bear.allowLong, false);
  assert.equal(bear.blockReason, 'CATALYST_BEARISH');

  // 2) Listing spike (Upbit / Binance listing) -> block LONG by default, allow if allowListingLong=true
  const list = classifyCrimeCatalyst('BARUSDT', [
    { title: 'Upbit announces BAR KRW market new listing today', source: 'GoogleNews-EN', published: now - 1800_000 },
  ], { now });
  assert.equal(list.kind, 'LISTING');
  assert.equal(list.allowLong, false);
  assert.equal(list.blockReason, 'CATALYST_LISTING_SPIKE');
  const listAllowed = classifyCrimeCatalyst('BARUSDT', [
    { title: 'Upbit announces BAR KRW market new listing today', source: 'GoogleNews-EN', published: now - 1800_000 },
  ], { now, allowListingLong: true });
  assert.equal(listAllowed.allowLong, true);

  // 3) Bullish catalyst -> allow LONG, block SHORT flip (including quantum / 양자 호재)
  const bull = classifyCrimeCatalyst('BAZUSDT', [
    { title: 'BAZ token announces major partnership and token burn', source: 'CoinDesk', published: now - 7200_000 },
  ], { now });
  assert.equal(bull.kind, 'BULLISH');
  assert.equal(bull.allowLong, true);
  assert.equal(bull.allowShort, false);
  assert.equal(bull.shortBlockReason, 'CATALYST_BULLISH_NO_SHORT');

  const quantumEn = classifyCrimeCatalyst('ALGOUSDT', [
    { title: 'ALGO surges as Algorand unveils post-quantum security milestone', source: 'GoogleNews-EN', published: now - 3600_000 },
  ], { now });
  assert.equal(quantumEn.kind, 'BULLISH');
  assert.equal(quantumEn.shortBlockReason, 'CATALYST_BULLISH_NO_SHORT');

  const quantumKo = classifyCrimeCatalyst('ZECUSDT', [
    { title: 'ZEC 급등 — 양자내성 보안 업그레이드 기대감 확산', source: 'GoogleNews-KR', published: now - 1800_000 },
  ], { now });
  assert.equal(quantumKo.kind, 'BULLISH');
  assert.equal(quantumKo.shortBlockReason, 'CATALYST_BULLISH_NO_SHORT');

  // 4) Stale news (>48h) ignored -> NONE (pure flow allowed)
  const none = classifyCrimeCatalyst('BAZUSDT', [
    { title: 'Upbit announces BAZ new listing', source: 'GoogleNews-EN', published: now - 72 * 3600_000 },
  ], { now });
  assert.equal(none.kind, 'NONE');
  assert.equal(none.allowLong, true);

  // 5) Integration in CrimePumpRadar.scanOnce: listing-blocked coin does NOT enter LIVE or testnet; pure-flow coin enters & includes catalyst line
  const directory = tmp();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const entered = [], tradingScans = [], sentTexts = [];
  const radar = new CrimePumpRadar({
    directory,
    enabled: true,
    sendTelegram: true,
    alertMinScore: 75,
    autoEntryEnabled: true,
    now: () => now,
    fetchTickers: async () => [
      { symbol: 'LIST-USDT', lastPrice: '1.0', priceChangePercent: '35', quoteVolume: '15000000' },
      { symbol: 'FLOW-USDT', lastPrice: '2.0', priceChangePercent: '25', quoteVolume: '12000000' },
    ],
    fetchSymbolMetrics: async () => ({
      oiUSD: 10_000_000,
      fundingRate: -0.002,
      marketDataComplete: true,
    }),
    getOnchainEvents: () => [
      { symbol: 'LIST', kind: 'INSIDER_CEX_OUTFLOW', timestamp: now - 10_000 },
      { symbol: 'FLOW', kind: 'INSIDER_CEX_OUTFLOW', timestamp: now - 10_000 },
    ],
    getHeldLongs: async () => [],
    checkCatalyst: async sym => sym === 'LISTUSDT' ? list : none,
    onTradingScan: scan => tradingScans.push(scan),
    onCrimeEntry: async (cand, plan) => { entered.push(cand.symbol); return { ok: true, orderId: 'ord-1', filledQty: 100 }; },
    sendText: async text => sentTexts.push(text),
  });

  const res = await radar.scanOnce();
  assert.equal(res.ok, true);
  assert.deepEqual(entered, ['FLOWUSDT'], 'LISTUSDT blocked by listing catalyst; FLOWUSDT entered');
  assert.deepEqual(tradingScans.at(-1).entries.map(c => c.symbol), ['FLOWUSDT']);
  assert.equal(res.catalystBlocks.length, 1);
  assert.equal(res.catalystBlocks[0].symbol, 'LISTUSDT');
  assert.equal(res.catalystBlocks[0].reason, 'CATALYST_LISTING_SPIKE');
  assert.ok(sentTexts.some(t => t.includes('크라임 진입 차단') && t.includes('LISTUSDT')), 'Telegram block alert sent');
  assert.ok(sentTexts.some(t => t.includes('실계좌 크라임 후보 자동 진입') && t.includes('재료/뉴스:')), 'Telegram entry alert includes catalyst line');
});


test('ticker collisions in non-crypto headlines do not issue catalyst vetoes',async()=>{
 const {classifyCrimeCatalyst:check}=await import('../crime_catalyst.mjs');
 for(const [coin,title] of [
  ['BEAT','Two-qubit Beat Revivals Tune Sensitivity In Quantum Sensors - Quantum Zeitgeist'],
  ['ARIA','FDA Approves SIMPONI ARIA Biosimilars From Teva/Alvotech Partnership'],
  ['FF','ECB Vice-Chair Warns Banks: AI and Quantum Threats Demand Urgent Response'],
  ['AI','ECB Vice-Chair Warns Banks: AI and Quantum Threats Demand Urgent Response'],
 ]){
  assert.equal(check(coin+'USDT',[{title,summary:coin+' ETF'}]).kind,'NONE');
  assert.equal(check(coin+'USDT',[{title:coin+' token announces partnership'}]).kind,'BULLISH');
  assert.equal(check(coin+'USDT',[{title:'Binance will list '+coin+'/USDT'}]).kind,'LISTING');
 }
});
