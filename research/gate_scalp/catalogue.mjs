// Offline only. Reads a checked-out report directory. No API, trading client or account mutation.
import fs from 'node:fs';
import path from 'node:path';
import {gzipSync, gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {scalpItems} from '../../scalp_study.mjs';
import {historicalContext, priorStats, H4} from './context.mjs';

const ARC = 'four-year-study/';
const readGz = file => JSON.parse(gunzipSync(fs.readFileSync(file)));
const key = ({symbol, entryAt}) => symbol + ':' + entryAt;
const group = (xs, keyOf) => {
  const out = new Map();
  for (const x of xs) {
    const k = keyOf(x);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(x);
  }
  return out;
};
function check(x, why) { if (!x) throw Error(why); }
function histogram(rows, f) {
  return Object.fromEntries([...group(rows, f)].map(([k, vs]) => [k, vs.length]));
}

export function addFourHour(records, file, include) {
  let prev = '';
  let rows;
  const data = gunzipSync(fs.readFileSync(file), {maxOutputLength: 256 * 1024 * 1024}).toString('utf8');
  let from = data.indexOf('\n') + 1;
  check(data.slice(0, from).trim() === 'symbol,t,open,high,low,close,volume_usd,funding', '4H_SCHEMA');
  for (let end; from < data.length; from = end + 1) {
    end = data.indexOf('\n', from);
    if (end < 0) end = data.length;
    const line = data.slice(from, end).trim();
    if (!line) continue;
    const contract = line.slice(0, line.indexOf(','));
    if (prev !== contract) {
      prev = contract;
      if (!records.has(contract)) records.set(contract, []);
      rows = records.get(contract);
    }
    if (!include.has(contract)) continue;
    const [, ts, o, h, l, c, v, f] = line.split(',');
    const t = Number(ts);
    check(Number.isSafeInteger(t) && t % H4 === 0 && (!rows.length || t > rows.at(-1)[0]), '4H_TIME ' + contract);
    check(+l > 0 && +l <= Math.min(+o, +c) && +h >= Math.max(+o, +c), '4H_PRICE ' + contract);
    rows.push([t, +o, +h, +l, +c, v ? +v : null, t + H4 - 1, f ? +f : null]);
  }
}

function attachStats(file, groups, field, step) {
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  for (const line of lines) {
    const raw = JSON.parse(line);
    const windows = groups.get(raw.contract);
    if (!windows) continue;
    const rows = raw.rows.map(([i, ...row]) => [raw.t0 * 1000 + i * step, ...row]);
    for (const w of windows) w[field] = priorStats(rows, w.entryAt, step);
  }
}

function attachSeconds(dir, byId) {
  const map = new Map(scalpItems().map(x => [[x.contract, x.month].join(':'), x.signals]));
  let linked = 0;
  const info = JSON.parse(fs.readFileSync(path.join(dir, 'info.json')));
  for (const f of fs.readdirSync(dir).filter(f => /^trades-\d{4}-\d{2}\.jsonl$/.test(f))) {
    for (const line of fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n')) {
      const r = JSON.parse(line);
      const signals = map.get(r.contract + ':' + r.month);
      check(signals?.length === r.signals, 'SECOND_INDEX');
      for (const [i, s] of signals.entries()) {
        const w = byId.get(r.contract.replace('_USDT', 'USDT') + ':' + s.at * 1000);
        check(w && !w.second && s.lev === w.lev && s.d === w.d, 'SECOND_MISMATCH');
        const rows = r.trades.filter(t => t[0] === i).sort((a, b) => a[1] - b[1]);
        check(rows.length === info.ladders.length && rows.every((t, k) => t[1] === k), 'SECOND_ROWS');
        w.second = {drawn: r.drawn, opens: r.opens[i], rows};
        linked++;
      }
    }
  }
  check(linked * info.ladders.length === info.trades, 'SECOND_COUNT');
}

export function cleanBars(w, step) {
  check(w.bars.length > 0, 'EMPTY_WINDOW');
  let prev = w.entryAt - step;
  let gaps = 0;
  for (const [t, o, h, l, c] of w.bars) {
    check(Number.isSafeInteger(t) && t > prev && t % step === 0, 'BAD_TIME');
    if (t - prev !== step) gaps++;
    check(l > 0 && l <= Math.min(o, c) && h >= Math.max(o, c), 'BAD_PRICE');
    prev = t;
  }
  return gaps;
}

export function prepare(root, out) {
  fs.mkdirSync(out, {recursive: true});
  const inputs = {};
  const open = f => {
    const file = path.join(root, f);
    inputs[f] = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    return file;
  };
  const signals = new Map();
  for (const i of [0, 1]) {
    const cache = readGz(open(ARC + 'gate_4yr_mega_chunk' + i + '.json.gz'));
    for (const {res, ...s} of cache.signals) {
      check(!signals.has(key(s)), 'DUPLICATE_SIGNAL');
      signals.set(key(s), s);
    }
  }
  const windows = readGz(open(ARC + 'gate_4yr_top120_windows.json.gz')).windows;
  const byId = new Map();
  for (const w of windows) {
    const s = signals.get(key(w));
    check(s && !byId.has(key(w)) && s.direction === w.direction && s.score === w.score && s.barAt === w.entryAt - 300_000, 'SIGNAL_INDEX');
    w.d = w.direction === 'LONG' ? 1 : -1;
    Object.assign(w, s, {gaps: cleanBars(w, 300_000)});
    byId.set(key(w), w);
  }
  const groups = group(windows, w => w.venueSymbol);
  const rows = new Map();
  const contracts = new Set([...groups.keys(), 'BTC_USDT']);
  for (let y = 2022; y <= 2026; y++) {
    addFourHour(rows, open('slow-study/gate_4h_' + y + (y === 2026 ? '_sealed' : '') + '.csv.gz'), contracts);
  }
  const contexts = new Map();
  const contextAt = (contract, at) => {
    const id = contract + ':' + Math.floor(at / H4);
    if (!contexts.has(id)) contexts.set(id, historicalContext(rows.get(contract) ?? [], at));
    return contexts.get(id);
  };
  for (const w of windows) {
    w.x = contextAt(w.venueSymbol, w.entryAt);
    w.btc = contextAt('BTC_USDT', w.entryAt);
    w.legacy = w.score >= 75 && w.trend4h === 'range';
    w.strict = w.score >= 75 && w.x.trend === 'range';
  }
  rows.clear();
  attachStats(open('stats-study/daily.jsonl'), groups, 'daily', 6 * H4);
  for (let i = 0; i < 4; i++) attachStats(open('stats-study/4h-' + i + '.jsonl'), groups, 'flow', H4);
  const secDir = path.join(root, 'fill-study');
  for (const f of fs.readdirSync(secDir)) open('fill-study/' + f);
  attachSeconds(secDir, byId);
  for (const [sample, file] of [['month', '2030'], ['shock', 'oos_move7']]) {
    const {windows: subset} = readGz(open(ARC + 'gate_4yr_1m_' + file + '_windows.json.gz'));
    for (const s of subset) {
      const w = byId.get(key(s));
      check(w && !w.sample && w.direction === s.direction && s.entry === w.entry, 'MINUTE_MISMATCH');
      w.sample = sample;
      w.minuteGaps = cleanBars(s, 60_000);
      w.minute = s.bars;
    }
  }
  const meta = {
    signals: signals.size, symbols: groups.size, windows: windows.length,
    legacy: histogram(windows.filter(w => w.legacy), w => w.x.trend ?? w.x.missing),
    strict: histogram(windows.filter(w => w.strict), w => w.trend4h),
    matrix: histogram(windows, w => w.trend4h + ' -> ' + (w.x.trend ?? w.x.missing)),
    coverage: {},
    inputs,
  };
  const lines = [];
  for (const [sample, sub] of Object.entries({all: windows, strict: windows.filter(w => w.strict)})) {
    meta.coverage[sample] = {
      annual: histogram(sub, w => w.year), minute: histogram(sub, w => w.sample || 'missing'),
      seconds: sub.filter(w => w.second).length, gap5m: sub.filter(w => w.gaps).length,
      gap4h: sub.filter(w => w.x.gaps > 0).length,
      day: sub.filter(w => w.daily).length, flow: sub.filter(w => w.flow).length,
    };
  }
  // One gzip member per 128 events: bounded serialization memory and unambiguous timestamp keys.
  const temp = path.join(out, 'input.jsonl.gz.tmp');
  fs.writeFileSync(temp, '');
  for (const [i, w] of windows.entries()) {
    lines.push(JSON.stringify(w) + '\n');
    if (lines.length >= 128 || i === windows.length - 1) {
      fs.appendFileSync(temp, gzipSync(lines.join(''), {level: 2}));
      lines.length = 0;
    }
  }
  fs.renameSync(temp, path.join(out, 'input.jsonl.gz'));
  fs.writeFileSync(path.join(out, 'meta.json'), JSON.stringify(meta, null, 2));
  return meta;
}

export function loadInput(dir) {
  const raw = gunzipSync(fs.readFileSync(path.join(dir, 'input.jsonl.gz')), {maxOutputLength: 512 * 1024 * 1024});
  return raw.toString('utf8').trim().split('\n').map(line => JSON.parse(line));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , root, out] = process.argv;
  if (!root || !out) throw Error('node catalogue.mjs <scalp-gate directory> <output directory>');
  const {inputs, ...coverage} = prepare(root, out);
  console.log(JSON.stringify(coverage, null, 2));
}
