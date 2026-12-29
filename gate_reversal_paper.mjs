// Independent prospective comparison. Only normalized records and simultaneous
// public prices enter these books. A new feed subscription is shared by all arms.
// Positions, costs, limits and daily clocks are NEVER shared across books.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {ARMS, ACTIVE_ARMS, MODEL, accepts, budget, openTrade, advanceTrade, limitReached, marked} from './gate_reversal_engine.mjs';
import {signalKey, candidate, validSymbol, usableQuote} from './gate_reversal_signals.mjs';
import {kstDay, dayStr, MIN, DAY} from './research/gate_scalp/replay.mjs';

export const REVERSAL_FILE = 'gate-reversal-paper-v1.json';
const VERSION = 1, HISTORY = 48;
const ids = Object.keys(ARMS);
const allIdSet = new Set(ids);
const activeDefaultSet = new Set(ACTIVE_ARMS);
const signature = createHash('sha256').update(JSON.stringify({VERSION, ARMS, MODEL})).digest('hex');
const positive = x => Number.isFinite(x) && x > 0;
const sum = (arr, fn) => arr.reduce((n, v) => n + fn(v), 0);
const count = (dict, key) => { dict[key] = (dict[key] ?? 0) + 1; };
const fields = (o, keys) => Object.fromEntries(keys.map(k => [k, o[k]]));
const day = (t,peak) => ({key:dayStr(kstDay(t)), peak, net:0, trades:0, losses:{}, stopped:false});
const equity = (s,b) => s.capital + b.net + sum(b.open, marked);
const draw = (a, peak) => 100 * (a / peak - 1);

function book(t, capital) {
  return {pending:[], open:[], recent:[], cooldown:{}, rejects:{}, day:day(t,capital),
    admitted:0, expired:0, trades:0, wins:0, losses:0, full:0, stops:0, finalStops:0,
    net:0, profit:0, loss:0, turnover:0, impact:0, fees:0, funding:0,
    worst:0, worstDay:0, best:0, peak:capital, drawdown:0, settledPeak:capital, settledDD:0,
    stoppedDays:0, gaps:0, delays:0, skipped:0, latency:0, drift:0,
    indicators:{}, comparison:{common:0, sameDelta:0, only:0, onlyNet:0, missed:0, missedNet:0},
  };
}

function start(t, fx) {
  const capital = MODEL.capitalKRW / fx;
  return {version:VERSION, signature, capital, fx, startedAt:t, asOf:t, heartbeat:t,
    signalAt:null, quoteAt:null, gaps:0, gapMs:0, observed:0, accepted:0, core:0, missingRank:0, missingAtr:0,
    missingIndicators:0, expired:0, duplicateTicks:0, invalidTicks:0, quotes:0,
    rejected:{}, seen:{}, inbox:[], pairs:{}, cooldown:{}, extendedCooldown:{}, ticks:{},
    books:Object.fromEntries(ids.map(id=>[id, book(t,capital)]))};
}

function checkDay(s,b,t) {
  if (b.day.key !== dayStr(kstDay(t))) b.day = day(t,equity(s,b));
}

function updateDraw(s,b) {
  const nav = equity(s,b);
  b.day.peak = Math.max(b.day.peak, nav);
  b.peak = Math.max(b.peak, nav);
  b.drawdown = Math.min(b.drawdown, draw(nav,b.peak));
}

// Do not compare a closed baseline against the still-floating result of
// another book. Every completed event enters the decomposition exactly once.
function match(s,key,activeIds=allIdSet) {
  const pair = s.pairs[key];
  if (Object.values(pair).includes(null)) return;
  for (const id of ids) {
    if (!activeIds.has(id) && !(id in pair)) continue;
    const c = s.books[id].comparison;
    if (id in pair && 'current' in pair) {
      c.common++;
      c.sameDelta += pair[id] - pair.current;
    } else if (id in pair) {
      c.only++;
      c.onlyNet += pair[id];
    } else if ('current' in pair) {
      c.missed++;
      c.missedNet += pair.current;
    }
  }
  delete s.pairs[key];
}

// Descriptive slices only. They never gate an entry, size or add.
// Freeze features on the signal bar, then account once on final close.
// A missing value has its own count and must not enter the "no" group.
const slices = {
  rsi: p => [p.five?.rsiDelta, x=>x*p.d>0],
  trend: p => [p.five?.adx, x=>x>=35],
  mfi: p => [p.five?.mfi, x=>(x-50)*p.d<=-10],
  divergence: p => [p.five?.divergence, x=>x*p.d>0],
  vwap: p => [p.five?.vwap, x=>p.d*(p.reference/x-1)<-.03],
  poc: p => [p.five?.poc, x=>Math.abs(p.reference/x-1)<.05],
  retrace: p => [p.retrace, x=>x>=12],
  oi: p => [p.oi, x=>x<=-1],
  // orderflow.mjs already normalizes the CVD sign for shorts.
  cvd: p => [p.cvd, x=>x>.15],
  funding: p => [p.fundingPct, x=>p.d*x<0],
};
const group = () => ({n:0,w:0,net:0,worst:0});
function observe(b,p,net) {
  for (const [id,read] of Object.entries(slices)) {
    const bucket = b.indicators[id] ??= {yes:group(),no:group(),missing:0};
    const [x,test] = read(p);
    if (!Number.isFinite(x)) { bucket.missing++; continue; }
    const side = test(x) ? bucket.yes : bucket.no;
    side.n++;
    if (net>0) side.w++;
    side.net+=net;
    side.worst=Math.min(side.worst,net);
  }
}

function settle(s, b, id, p, reason, t, activeIds) {
  const net = marked(p);
  b.net += net;
  b.trades++;
  if (['current','growFast','recover'].includes(id)) observe(b,p,net);
  if (net > 0) { b.profit += net; b.wins++; }
  if (net < 0) {
    b.loss -= net;
    b.losses++;
    b.cooldown[p.symbol] = t + 120 * MIN;
    count(b.day.losses, p.symbol);
  }
  if (p.fullAt) b.full++;
  if (p.gaps) b.gaps++;
  if (reason === 'FINAL' || reason === 'STOP') b.stops++;
  if (reason === 'FINAL') b.finalStops++;
  b.delays += p.delayed;
  b.skipped += p.skipped;
  b.latency += p.entryAt - p.close;
  b.drift += p.entryDriftBp;
  for (const k of ['turnover','fees','funding','impact']) b[k] += p[k];
  b.best = Math.max(b.best,net);
  b.worst = Math.min(b.worst,net);
  b.day.net += net;
  b.day.trades++;
  if (!b.day.stopped && b.day.net <= -b.day.peak * ARMS[id].daily / 100) {
    b.day.stopped = true;
    b.stoppedDays++;
  }
  b.worstDay = Math.min(b.worstDay, b.day.net);
  b.settledPeak = Math.max(b.settledPeak, s.capital + b.net);
  b.settledDD = Math.min(b.settledDD, draw(s.capital + b.net, b.settledPeak));
  b.recent.push({...p, exitAt:t, reason, net});
  if (b.recent.length > HISTORY) b.recent.shift();
  s.pairs[p.key][id] = net;
  match(s,p.key,activeIds);
}

function reject(b, reason) {
  count(b.rejects,reason);
  return null;
}

function canEnter(s, b, arm, r, q) {
  if (b.day.stopped) return reject(b,'DAY_STOP');
  if (b.cooldown[r.symbol] > q.at) return reject(b,'AFTER_LOSS');
  if (b.day.losses[r.symbol] >= 2) return reject(b,'TWO_LOSSES');
  if (b.open.some(p=>p.symbol === r.symbol) || b.pending.some(p=>p.r.symbol === r.symbol)) return reject(b,'HELD');
  if (b.open.some(p=>q.at - p.at > MODEL.gapMs)) return reject(b,'STALE_POSITION');
  const active = b.open.filter(p=>!p.runnerAt);
  if (active.length + b.pending.length >= (active.some(p=>p.addAt) ? arm.adding : arm.maxOpen))
    return reject(b,'CAPACITY');
  const reserved = sum(b.open,p=>p.runnerAt ? p.margin : p.reserve) + sum(b.pending,p=>p.reserve);
  const available = Math.max(0,s.capital - sum(b.open,p=>p.margin));
  const cash = Math.min(budget(r, arm, available), available * arm.total / 100 - reserved);
  if (!(cash > .01 * s.capital) || cash + reserved > equity(s,b) + 1e-8) return reject(b,'MARGIN');
  return cash;
}

function submit(s,r,q,activeIds) {
  const pair = s.pairs[r.key] = {};
  for (const id of ids) {
    if (!activeIds.has(id)) continue;
    const b=s.books[id], arm=ARMS[id];
    if (!accepts(r,arm)) { reject(b,'TREND'); continue; }
    if (!(arm.trend==='known' ? r.extendedEligible : r.coreEligible)) { reject(b,'COOLDOWN'); continue; }
    const reserve=canEnter(s,b,arm,r,q);
    if (reserve === null) continue;
    b.admitted++;
    pair[id]=null;
    if (arm.entry === 'limit') {
      // This limit is first published now. No retroactive maker fill if the
      // market has already moved past it; charge market costs, capped at limit.
      const level=r.reference*(1-r.d*arm.offset/100);
      if (r.d*(q.last-level)>0) {
        b.pending.push({r,level,reserve,until:r.close+arm.patience*MIN});
        continue;
      }
      b.open.push(openTrade(r,arm,reserve,q,null,level));
    } else b.open.push(openTrade(r,arm,reserve,q));
    updateDraw(s,b);
  }
  match(s,r.key,activeIds);
}

function expireOrders(s,b,id,t,activeIds) {
  b.pending=b.pending.filter(order=>{
    if (t < order.until && !b.day.stopped) return true;
    b.expired++;
    delete s.pairs[order.r.key][id];
    match(s,order.r.key,activeIds);
    return false;
  });
}

function expire(s,t,activeIds) {
  s.inbox = s.inbox.filter(r=>{
    if (t < r.close + MODEL.quoteTimeoutMs) return true;
    s.expired++;
    return false;
  });
  for (const id of ids) {
    const b=s.books[id];
    checkDay(s,b,t);
    if (b.pending.length) expireOrders(s,b,id,t,activeIds);
  }
}


function consume(s,symbol,q,activeIds) {
  s.asOf = s.quoteAt = s.ticks[symbol] = q.at;
  s.quotes++;
  expire(s,q.at,activeIds);
  for (const id of ids) {
    const b = s.books[id], arm = ARMS[id];
    const index = b.open.findIndex(p=>p.symbol === symbol);
    if (index >= 0) {
      const p = b.open[index];
      const done = advanceTrade(p,arm,q);
      if (done) {
        b.open.splice(index,1);
        settle(s,b,id,p,done,q.at,activeIds);
        if (b.day.stopped && b.pending.length) expireOrders(s,b,id,q.at,activeIds);
      }
    }
    const waiting = b.pending.findIndex(o=>o.r.symbol === symbol);
    if (waiting >= 0 && !b.day.stopped) {
      const o = b.pending[waiting];
      if (limitReached(o.r,q.last,o.level)) {
        b.pending.splice(waiting,1);
        b.open.push(openTrade(o.r,arm,o.reserve,q,o.level));
      }
    }
    if (index >= 0 || waiting >= 0) updateDraw(s,b);
  }
  s.inbox = s.inbox.filter(r=>{
    if (r.symbol !== symbol || Math.min(q.markAt,q.lastAt) < Math.max(r.close+MODEL.entryMs,r.registered))
      return true;
    submit(s,r,q,activeIds);
    return false;
  });
}

function scan(s,input,activeIds) {
  const {now, signals=[]} = input;
  const gap = now-s.heartbeat;
  if (gap>MODEL.gapMs) { s.gaps++; s.gapMs+=gap; }
  s.heartbeat = s.asOf = now;
  expire(s,now,activeIds);
  for (const m of [s.cooldown,s.extendedCooldown,s.ticks,...ids.map(id=>s.books[id].cooldown)])
    for (const [k,t] of Object.entries(m)) if (t < now-DAY) delete m[k];
  for (const [k,t] of Object.entries(s.seen)) if (t < now-DAY) delete s.seen[k];
  for (const r of signals.filter(Boolean).sort((a,b)=>a.at-b.at || (b.evidence?.movePct||0)-(a.evidence?.movePct||0))) {
    const stamp = signalKey(r,now,s.startedAt);
    if (!stamp || s.seen[stamp.key]) continue;
    s.seen[stamp.key] = now;
    s.observed++;
    s.signalAt = Math.max(r.at,s.signalAt??0);
    const {record,reason} = candidate(r,stamp,input);
    if (!record) { count(s.rejected,reason); continue; }
    // Register a signal once, but never let BTC-only admissions change the
    // symbol cooldown of any range-only book (or vice versa).
    record.coreEligible = record.trend==='range' && !(r.at < s.cooldown[r.symbol]);
    record.extendedEligible = !(r.at < s.extendedCooldown[r.symbol]);
    if (!record.coreEligible && !record.extendedEligible) { count(s.rejected,'COOLDOWN'); continue; }
    if (record.coreEligible) s.cooldown[r.symbol] = r.at + 60*MIN;
    if (record.extendedEligible) s.extendedCooldown[r.symbol] = r.at + 60*MIN;
    s.accepted++;
    if (record.trend==='range') s.core++;
    if (record.rank===null) s.missingRank++;
    if (!record.atr1h) s.missingAtr++;
    if (!record.five) s.missingIndicators++;
    s.inbox.push(record);
  }
}

const totals = ['admitted','expired','trades','wins','losses','full','stops','finalStops','profit','loss',
  'gaps','delays','skipped','stoppedDays','worst','worstDay','best','net','drawdown','settledDD','turnover','impact','fees','funding'];
const tradeKeys = ['symbol','direction','n','lev','score','rank','close','reserve','avg','mark','entryAt','addAt',
  'fullAt','entryDriftBp','runnerAt','deadline','stop','next','tp','at','gaps','fees','funding','impact','spacing'];

// A descriptive window of closed trades. Read only the existing retained
// history, so old checkpoints and new checkpoints have identical accounting.
// A gap here refers to two successive usable prices WHILE HOLDING a position.
function indexedCloses(rows) {
  const index = new Map();
  if (!Array.isArray(rows)) return null;
  for (const p of rows.slice(-HISTORY)) {
    if (!validSymbol(p?.symbol) || !Number.isSafeInteger(p.close) ||
        !['LONG', 'SHORT'].includes(p.direction) || !Number.isFinite(p.net)) return null;
    const key = [p.close,p.symbol,p.direction].join('|');
    if (index.has(key)) return null;
    index.set(key,p);
  }
  return index;
}

function evidence(index, baseline) {
  if (!index?.size) return null;
  const symbols = new Map();
  let net=0, clean=0, gaps=0, cleanNet=0, paired=0, pairedDelta=0;
  let timed=0, signal=0, register=0, fill=0;
  for (const [key,p] of index) {
    symbols.set(p.symbol,(symbols.get(p.symbol) ?? 0) + p.net);
    net+=p.net;
    if (p.gaps===0) {
      clean++;
      cleanNet+=p.net;
      const ref=baseline?.get(key);
      if (ref?.gaps===0) { paired++; pairedDelta+=p.net-ref.net; }
    } else if (Number.isSafeInteger(p.gaps) && p.gaps>0) gaps++;
    // The last interval also includes the deliberate delay and any limit wait.
    if ([p.signalAt,p.registered,p.entryAt].every(Number.isSafeInteger) &&
        p.close<=p.signalAt && p.signalAt<=p.registered && p.registered<=p.entryAt) {
      timed++;
      signal+=p.signalAt-p.close;
      register+=p.registered-p.signalAt;
      fill+=p.entryAt-p.registered;
    }
  }
  let top=null;
  for (const [symbol,pnl] of symbols) {
    if (pnl>0 && (!top || pnl>top.net)) top={symbol,net:pnl};
  }
  return {n:index.size, symbols:symbols.size, net, top,
    withoutTop:top && symbols.size>1 ? net-top.net : null,
    gaps, unknown:index.size-clean-gaps, clean, cleanNet:clean ? cleanNet : null,
    paired:baseline ? paired : null, pairedDelta:paired ? pairedDelta : null,
    timed, signalMs:timed ? signal/timed : null, registerMs:timed ? register/timed : null,
    fillMs:timed ? fill/timed : null};
}

// Expose aggregates only. A repeated key on either side must not inflate
// the match count or silently replace an earlier exit.
export function recentEvidence(trades, control) {
  return evidence(indexedCloses(trades),indexedCloses(control));
}

function reportBook(s,id,baseline) {
  const b=s.books[id];
  const floating=sum(b.open,marked);
  const points=100/s.capital;
  const unresolved = Object.values(s.pairs).filter(p=>Object.hasOwn(p,id)&&p[id]!==null);
  return {...fields(b,totals), indicators:structuredClone(b.indicators), floating, netPct:b.net*points, equityPct:(b.net+floating)*points,
    evidence:evidence(id==='current' ? baseline : indexedCloses(b.recent),baseline),
    netPlus10:b.net-b.turnover*.001, comparison:{...b.comparison,unmatched:unresolved.length},
    day:fields(b.day,['key','net','trades','stopped']), rejects:{...b.rejects},
    avgLatencyMs:b.trades?b.latency/b.trades:null, avgDriftBp:b.trades?b.drift/b.trades:null,
    wr:b.trades?b.wins/b.trades*100:null, pf:b.loss>0?b.profit/b.loss:null,
    pending:b.pending.map(o=>({symbol:o.r.symbol,direction:o.r.direction,level:o.level,until:o.until})),
    open:b.open.map(p=>({...fields(p,tradeKeys),floating:marked(p),exitPending:p.out?.reason??null})),
    recent:b.recent.slice(-6).map(p=>fields(p,[...tradeKeys,'exitAt','reason','net']))};
}

const list = s => [...new Set([...s.inbox.map(r=>r.symbol),
  ...ids.flatMap(id=>[...s.books[id].open.map(p=>p.symbol),...s.books[id].pending.map(o=>o.r.symbol)])])];

function checkRecord(r) {
  return validSymbol(r.symbol) && ['LONG','SHORT'].includes(r.direction) &&
    r.d === (r.direction === 'LONG'?1:-1) && r.key === [r.close,r.symbol,r.direction].join('|') &&
    [r.score,r.reference,r.close,r.lev,r.signalAt,r.registered].every(positive) &&
    r.lev<=10 && r.score>=75 && r.score<=100;
}

// Corrupt, foreign or incompatible ledgers must not silently become blank,
// profitable-looking books. No repair or overwrite is attempted on read failure.
function verify(s) {
  const fail=()=>{throw Error('REVERSAL_STATE')};
  if (s?.version!==VERSION || s.signature!==signature || !(s.fx>=500&&s.fx<=5000) ||
      !positive(s.capital) || Math.abs(s.fx*s.capital-MODEL.capitalKRW)>.01 ||
      !positive(s.startedAt) || !(s.asOf>=s.heartbeat&&s.heartbeat>=s.startedAt) ||
      !Array.isArray(s.inbox) || !s.inbox.every(checkRecord) || !s.pairs || !s.ticks || !s.seen || !s.cooldown || !s.extendedCooldown ||
      Object.keys(s.books).length!==ids.length) fail();
  for (const id of ids) {
    const b=s.books[id];
    if (!b || ![...totals,'peak','settledPeak','latency','drift'].every(k=>Number.isFinite(b[k])) ||
        !b.day || !b.cooldown || !b.rejects || !b.comparison ||
        !Array.isArray(b.open) || !Array.isArray(b.pending) || !Array.isArray(b.recent) ||
        b.admitted!==b.trades+b.open.length+b.pending.length+b.expired ||
        b.trades<b.losses+b.wins || b.trades<b.full || b.stops<b.finalStops ||
        Math.abs(b.net-b.profit+b.loss)>.00001 || !(b.peak>=s.capital && b.settledPeak>=s.capital)) fail();
    if (!b.indicators) fail();
    for (const [key,cell] of Object.entries(b.indicators)) {
      if (!Object.hasOwn(slices,key) || cell.yes.n+cell.no.n+cell.missing!==b.trades) fail();
      for (const g of [cell.yes,cell.no]) if (g.n<g.w || ![g.net,g.worst].every(Number.isFinite)) fail();
    }
    const held=new Set();
    for (const p of b.open) {
      if (!checkRecord(p) || held.has(p.symbol) || s.pairs[p.key]?.[id]!==null ||
          !Number.isInteger(p.n) || p.n<1 || p.n>ARMS[id].steps.length ||
          ![p.qty,p.mark,p.avg,p.stop,p.tp,p.deadline,p.reserve,p.margin,p.at,p.entryAt,p.bar?.o].every(positive) ||
          !Array.isArray(p.fills) || !Number.isFinite(marked(p))) fail();
      held.add(p.symbol);
    }
    for (const o of b.pending) {
      if (!checkRecord(o.r) || held.has(o.r.symbol) || ![o.reserve,o.until,o.level].every(positive) ||
          s.pairs[o.r.key]?.[id]!==null || ARMS[id].entry!=='limit') fail();
      held.add(o.r.symbol);
    }
    for (const [k,pair] of Object.entries(s.pairs)) {
      if (Object.hasOwn(pair,id) && !Number.isFinite(pair[id]) &&
          !(pair[id]===null && (b.open.some(p=>p.key===k)||b.pending.some(o=>o.r.key===k)))) fail();
    }
  }
}

export class ReversalPaper {
  #file;
  #activeIds;
  #state=null;
  #dirty=false;
  #watch=new Set();
  #persisted=0;
  #saving=null;
  #storageError=false;
  #serial=0;
  #failed=false;
  constructor({directory=null,allArms=false}={}) {
    this.#file=directory ? path.join(directory,REVERSAL_FILE) : null;
    this.#activeIds=allArms ? allIdSet : activeDefaultSet;
    if (this.#file && fs.existsSync(this.#file)) {
      const envelope = JSON.parse(fs.readFileSync(this.#file,'utf8'));
      const data=JSON.stringify(envelope?.data);
      if (!data || createHash('sha256').update(data).digest('hex')!==envelope.digest) throw Error('REVERSAL_INTEGRITY');
      verify(envelope.data);
      this.#state=envelope.data;
      this.#persisted=this.#state.asOf;
      this.#watch=new Set(list(this.#state));
    }
  }

  watched() { return this.#failed ? [] : [...this.#watch]; }

  tick(input) {
    if (this.#failed) throw Error('REVERSAL_HALTED');
    const {now,fx}=input;
    if (!Number.isSafeInteger(now) || now<=0 || now<(this.#state?.asOf??0)) throw Error('REVERSAL_CLOCK');
    if (!this.#state) {
      if (!Number.isFinite(fx)||fx<500||fx>5000) return;
      this.#state=start(now,fx);
      this.#dirty=true;
    }
    const s=this.#state;
    const before=s.observed, active=this.#watch.size;
    try {
      scan(s,input,this.#activeIds);
      this.#watch=new Set(list(s));
    } catch(err) {
      this.#failed=true;
      throw err;
    }
    // No IO on a price callback. Checkpoint active books on the 5s cadence
    // and unchanged, idle books no more than once per minute.
    if (this.#dirty || s.observed!==before || active || now-this.#persisted>=MIN) this.#schedule();
  }

  onQuote(symbol,q,now) {
    const s=this.#state;
    if (this.#failed || !s || !this.#watch.has(symbol)) return false;
    const prev=s.ticks[symbol];
    if (!Number.isSafeInteger(now) || q?.at<s.asOf || !usableQuote(q,prev,now)) {
      if (prev && q?.at<=prev) s.duplicateTicks++; else s.invalidTicks++;
      return false;
    }
    try {
      consume(s,symbol,q,this.#activeIds);
      this.#watch=new Set(list(s));
      this.#dirty=true;
      return true;
    } catch(err) {
      this.#failed=true;
      throw err;
    }
  }

  #encode() {
    try { verify(this.#state); } catch (err) { this.#failed=true; throw err; }
    const data=JSON.stringify(this.#state);
    const digest=createHash('sha256').update(data).digest('hex');
    return '{"digest":"'+digest+'","data":'+data+'}';
  }

  #schedule() {
    if (this.#saving) { this.#dirty=true; return; }
    if (!this.#file) { this.flush(); return; }
    const payload=this.#encode(), at=this.#state.asOf, serial=++this.#serial;
    this.#dirty=false;
    const tmp=this.#file+'.async.tmp';
    // Keep the fsync off the price path. An explicit exit checkpoint supersedes
    // this snapshot even if the write finishes out of order.
    this.#saving=fs.promises.writeFile(tmp,payload,{mode:0o600,flush:true}).then(()=>{
      if (serial!==this.#serial) { fs.rmSync(tmp,{force:true}); return; }
      fs.renameSync(tmp,this.#file);
      this.#persisted=at;
      this.#storageError=false;
    }).catch(()=>{
      if (serial===this.#serial) { this.#storageError=true; this.#dirty=true; }
    }).finally(()=>{this.#saving=null;});
  }

  async saved() {
    await this.#saving;
    return !this.#storageError;
  }

  flush() {
    if (this.#failed || !this.#state) return;
    ++this.#serial;
    const payload=this.#encode();
    if (this.#file) {
      const tmp=this.#file+'.tmp';
      fs.writeFileSync(tmp,payload,{mode:0o600,flush:true});
      fs.renameSync(tmp,this.#file);
    }
    this.#storageError=false;
    this.#persisted=this.#state.asOf;
    this.#dirty=false;
  }

  status() {
    if (this.#failed) return {enabled:true,ready:false,error:'HALTED'};
    const s=this.#state;
    if (!s) return {enabled:true,ready:false,waiting:'FX'};
    const baseline=indexedCloses(s.books.current.recent);
    const visibleIds=ids.filter(id=>this.#activeIds.has(id)||s.books[id].open.length>0||s.books[id].pending.length>0);
    const profiles=Object.fromEntries(visibleIds.map(id=>[id,{
      ...fields(ARMS[id],['label','adds','steps','entry','gap','partial','cap','patience','offset']),
      ...(this.#activeIds.has(id)?{}:{retired:true}),
    }]));
    return {enabled:true,ready:true,version:VERSION,model:MODEL,profiles,
      activeIds:[...this.#activeIds],retiredIds:ids.filter(id=>!this.#activeIds.has(id)),
      error:this.#storageError?'SAVE_FAILED':null,
      ...fields(s,['startedAt','asOf','fx','heartbeat','signalAt','quoteAt','gaps','gapMs','observed',
        'accepted','core','missingRank','missingAtr','missingIndicators','expired','quotes','invalidTicks','duplicateTicks']),
      persistedAt:this.#persisted, capitalUSD:s.capital, capitalKRW:MODEL.capitalKRW, waiting:s.inbox.length,
      stale:this.watched().filter(k=>s.asOf-(s.ticks[k]??s.inbox.find(r=>r.symbol===k)?.registered??0)>MODEL.gapMs),
      rejected:{...s.rejected}, unresolved:Object.keys(s.pairs).length,
      books:Object.fromEntries(visibleIds.map(id=>[id,reportBook(s,id,baseline)]))};
  }
}


// The panel needs only summaries from the completed local study. Never send
// underlying price histories, daily curves or partial/interrupted results.
export function annualSummary(data) {
  if (data?.schema !== 1 || data.venue !== 'GATEIO' || data.partial || data.complete !== true ||
      data.window?.days!==365 || !Array.isArray(data.rows)) return null;
  const index = new Map(data.rows.map(r=>[[r.phase,r.scenario,r.id].join('/'),r]));
  const rows = [];
  for (const id of ids) {
    const key = id==='fiveRest'?'grow5Rest':id;
    const get=(phase,test)=>index.get([phase,test,key].join('/'));
    const base=get('base','standard'), minute=get('minute','m1');
    if (!base || !minute) continue;
    // A carried remainder can change how long a slot is occupied. It has
    // its own fills and losses, so never borrow the target-only trade count.
    const compact = r => r ? fields(r,['n','wins','profit','loss','wr','net','mdd','pf','worst','noBest5']) : null;
    const trails = ARMS[id].partial < 100;
    rows.push({id,base:compact(base),minute:compact(minute),same:get('minute','same5')?.net,
      extra:get('minute','m1Extra')?.net,late:get('minute','m1Late')?.net, trails,
      trail5:trails ? compact(get('base','runner')) : null,
      trail1:trails ? compact(get('minute','m1Runner')) : null});
  }
  if (!rows.length) return null;
  return {from:data.window.from, to:data.window.to, input:data.coverage?.base?.signals,
    minute:data.coverage?.minute?.accepted, eligible:data.coverage?.minute?.requested, rows};
}

export function annualReader() {
  let key=null, result=null;
  return job=>{
    const state=job?.status();
    if (state?.status!=='DONE' || !state.finishedAt) return null;
    if (key!==state.finishedAt) {
      try {
        const file=path.join(job.dir,'summary-v1.json');
        result=fs.statSync(file).size<=5_000_000 ? annualSummary(JSON.parse(fs.readFileSync(file,'utf8'))) : null;
      } catch { result=null; }
      key=state.finishedAt;
    }
    return result;
  };
}
