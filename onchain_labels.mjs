// Bundled MIT-licensed CEX (3,479 entries) and protocol (1,055 entries) on-chain label loader.
// Data sourced from extb001-afk/DG-Wallet-Tracker (MIT; see THIRD_PARTY_NOTICES.md).
// Zero external dependencies; synchronously loaded once from local JSON files via import.meta.url.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'onchain_labels_data.json');

export const LABEL_CHAIN_IDS = Object.freeze({
  ethereum: '1',
  eth: '1',
  erc20: '1',
  optimism: '10',
  op: '10',
  bsc: '56',
  bnb: '56',
  bep20: '56',
  polygon: '137',
  matic: '137',
  solana: '501',
  sol: '501',
  spl: '501',
  base: '8453',
  arbitrum: '42161',
  arb: '42161',
  avalanche: '43114',
  avax: '43114',
});

const SUPPORTED_CHAIN_IDS = Object.freeze(['1', '10', '56', '137', '501', '8453', '42161', '43114']);

// Categories representing infrastructure/routers/bridges/DEXs that should not be ranked as whale wallets or AUTO_ALT.
export const PROTOCOL_NOISE_CATEGORIES = new Set([
  'router',
  'bridge',
  'dex',
  'intent_settlement',
  'lp_manager',
  'entrypoint',
  'permit2',
  'launchpad',
  'lending',
  'staking',
  'tip',
  'nft_market',
  'nft_mint',
  'program',
]);

const EXCHANGE_NAME_MAP = Object.freeze({
  바이낸스: 'Binance',
  바이빗: 'Bybit',
  OKX: 'OKX',
  게이트: 'Gate.io',
  쿠코인: 'KuCoin',
  MEXC: 'MEXC',
  비트겟: 'Bitget',
  코인베이스: 'Coinbase',
  업비트: 'Upbit',
  빗썸: 'Bithumb',
});

/** Parse CEX wallet display name + optional behavioral `acts` tag into normalized exchange & hot/cold role. */
export function parseCexMeta(raw) {
  const name = String(typeof raw === 'string' ? raw : raw?.name || '').trim();
  if (!name) return null;
  const parts = name.split(/\s+/);
  const first = parts[0] || '';
  const last = parts.length > 1 ? parts[parts.length - 1] : '';
  const exchange = EXCHANGE_NAME_MAP[first] || first;
  let role = 'other';
  if (last === '핫' || /\bhot\b/i.test(name)) role = 'hot';
  else if (last === '콜드' || last === '금고' || /\bcold\b/i.test(name)) role = 'cold';
  else if (raw && typeof raw === 'object' && (raw.acts === 'hot' || raw.acts === 'cold')) role = raw.acts;
  return { name, exchange, role, category: 'cex' };
}

function chainIdOf(chain) {
  const key = String(chain || '').trim().toLowerCase();
  if (SUPPORTED_CHAIN_IDS.includes(key)) return key;
  return LABEL_CHAIN_IDS[key] || null;
}

function normAddr(addr, chainId) {
  const s = String(addr || '').trim();
  if (!s) return '';
  return chainId === '501' ? s : s.toLowerCase();
}

function readBundle() {
  try {
    if (!fs.existsSync(DATA_FILE)) return { exchanges: {}, protocols: {} };
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return {
      exchanges: parsed?.exchanges && typeof parsed.exchanges === 'object' ? parsed.exchanges : {},
      protocols: parsed?.protocols && typeof parsed.protocols === 'object' ? parsed.protocols : {},
    };
  } catch {
    return { exchanges: {}, protocols: {} };
  }
}

let _cache = null;

function loadAllLabels() {
  if (_cache) return _cache;
  const bundle = readBundle();
  const cexByChain = new Map();
  const protoByChain = new Map();
  const cexFlat = Object.create(null);
  const protoFlat = Object.create(null);
  let cexChainEntries = 0;
  let protoChainEntries = 0;

  for (const cid of SUPPORTED_CHAIN_IDS) {
    const rawCex = bundle.exchanges[cid] && typeof bundle.exchanges[cid] === 'object' ? bundle.exchanges[cid] : {};
    const cm = new Map();
    for (const [addr, val] of Object.entries(rawCex)) {
      const key = normAddr(addr, cid);
      const meta = parseCexMeta(val);
      if (!key || !meta) continue;
      cm.set(key, meta);
      cexChainEntries += 1;
      if (!cexFlat[key]) cexFlat[key] = meta.name;
    }
    cexByChain.set(cid, cm);

    const rawProto = bundle.protocols[cid] && typeof bundle.protocols[cid] === 'object' ? bundle.protocols[cid] : {};
    const pm = new Map();
    for (const [addr, val] of Object.entries(rawProto)) {
      const key = normAddr(addr, cid);
      if (!key || !val || typeof val !== 'object') continue;
      const meta = {
        name: String(val.name || '').trim() || 'Protocol',
        category: String(val.category || 'protocol').trim().toLowerCase(),
        trust: val.trust !== false,
      };
      pm.set(key, meta);
      protoChainEntries += 1;
      if (!protoFlat[key]) protoFlat[key] = meta;
    }
    protoByChain.set(cid, pm);
  }

  _cache = {
    cexByChain,
    protoByChain,
    cexFlat: Object.freeze(cexFlat),
    protoFlat: Object.freeze(protoFlat),
    stats: Object.freeze({
      cexChainEntries,
      cexUniqueAddresses: Object.keys(cexFlat).length,
      protocolChainEntries: protoChainEntries,
      protocolUniqueAddresses: Object.keys(protoFlat).length,
      chains: SUPPORTED_CHAIN_IDS.length,
    }),
  };
  return _cache;
}

export function getOnchainLabelStats() {
  return loadAllLabels().stats;
}

export function getBundledCexFlatMap() {
  return loadAllLabels().cexFlat;
}

/**
 * Look up a CEX wallet with chain preference and cross-chain fallback.
 * Optional `customMap` (e.g. legacy curated overrides + user-added CEX wallets) takes precedence.
 */
export function lookupCexWallet(address, chain = 'ethereum', customMap = null) {
  const cid = chainIdOf(chain);
  const key = normAddr(address, cid || (String(chain).toLowerCase() === 'solana' ? '501' : '1'));
  if (!key) return null;
  const { cexByChain, cexFlat } = loadAllLabels();
  const bundled = (cid && cexByChain.get(cid)?.get(key)) || (cexFlat[key] ? parseCexMeta(cexFlat[key]) : null);
  if (customMap) {
    const hit = customMap[key] || (cid !== '501' ? customMap[key.toLowerCase()] : null);
    if (hit) {
      const parsed = parseCexMeta(hit);
      if (parsed) {
        return {
          ...parsed,
          role: parsed.role !== 'other' ? parsed.role : (bundled?.role || 'other'),
        };
      }
    }
  }
  return bundled || null;
}

/** Look up a known protocol contract (router, bridge, DEX, Safe, Permit2, launchpad, etc.). */
export function lookupProtocolAddress(address, chain = 'ethereum') {
  const cid = chainIdOf(chain);
  const key = normAddr(address, cid || (String(chain).toLowerCase() === 'solana' ? '501' : '1'));
  if (!key) return null;
  const { protoByChain, protoFlat } = loadAllLabels();
  if (cid) {
    const exact = protoByChain.get(cid)?.get(key);
    if (exact) return exact;
  }
  return protoFlat[key] || null;
}

/** True if address is a protocol router/bridge/DEX/infra contract that should be excluded from whale/AUTO_ALT ranking. */
export function isProtocolNoiseAddress(address, chain = 'ethereum') {
  const meta = lookupProtocolAddress(address, chain);
  return Boolean(meta && PROTOCOL_NOISE_CATEGORIES.has(meta.category));
}

/** True when both sides belong to CEX wallets (internal hot<->cold rebalancing or CEX-to-CEX transfer). */
export function isCexInternalRebalance(fromMeta, toMeta) {
  if (!fromMeta || !toMeta) return false;
  return true;
}

/** True specifically when both sides belong to the same exchange (e.g. Binance cold <-> Binance hot). */
export function isSameExchangeHotColdShift(fromMeta, toMeta) {
  if (!fromMeta || !toMeta) return false;
  return Boolean(fromMeta.exchange && toMeta.exchange && fromMeta.exchange.toLowerCase() === toMeta.exchange.toLowerCase());
}
