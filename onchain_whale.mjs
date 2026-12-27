// Step 1: On-chain Whale & Insider Wallet Monitor (CEX Inflow/Outflow & Reference Wallet Tracking)
// - Tracks EVM chains (ETH, BSC, Base, Arbitrum, Optimism, Polygon) via Etherscan V2 unified API
// - Tracks Solana via Helius Enhanced Transactions API (optional HELIUS_API_KEY)
// - Detects:
//   1) INSIDER_CEX_INFLOW / CEX_INFLOW: large transfer to known CEX hot wallets (top/dump warning)
//   2) INSIDER_CEX_OUTFLOW / CEX_OUTFLOW: large withdrawal from CEX hot wallets (accumulation / supply squeeze)
//   3) INSIDER_MOVE: user-registered reference/insider/MM wallet moving large size
import fs from 'node:fs';
import path from 'node:path';
import {
  getBundledCexFlatMap,
  getOnchainLabelStats,
  lookupCexWallet,
  lookupProtocolAddress,
  isProtocolNoiseAddress,
} from './onchain_labels.mjs';

// Addresses are normalized at the provider boundary (Solana addresses remain case-sensitive).
const SCAN_WINDOW = 6 * 3600_000;
const DAY = 24 * 3600_000;

function transferKey(tr) {
  const leg = tr.logIndex ?? [tr.contract, tr.from, tr.to, tr.rawAmount ?? tr.amount].join('/');
  return `transfer:${tr.chain}:${tr.txHash}:${leg}`;
}

async function fetchTokenMarket(chain, contract, fetchImpl) {
  const response = await fetchImpl(`https://api.dexscreener.com/token-pairs/v1/${encodeURIComponent(chain)}/${encodeURIComponent(contract)}`, {
    signal: AbortSignal.timeout(6000),
  });
  if (!response?.ok) throw Error('TOKEN_MARKET_UNAVAILABLE');
  const pairs = await response.json();
  if (!Array.isArray(pairs)) throw Error('INVALID_TOKEN_MARKET');
  const addr = value => chain === 'solana' ? value : value?.toLowerCase();
  const pools = pairs.filter(p => p?.chainId === chain && addr(p.baseToken?.address) === contract &&
    p.pairAddress && p.quoteToken?.address && Number(p.liquidity?.usd) >= 50_000 && Number(p.priceUsd) > 0)
    .sort((a, b) => b.liquidity.usd - a.liquidity.usd)
    .map(p => ({
      address: addr(p.pairAddress), quote: addr(p.quoteToken.address),
      quotePrice: Number(p.priceNative) > 0 ? Number(p.priceUsd) / Number(p.priceNative) : null,
      price: Number(p.priceUsd), symbol: String(p.baseToken.symbol || '').toUpperCase(),
      volume: Number(p.volume?.h24) || null,
    }));
  return pools;
}

// A direct pool swap has exactly two wallet legs in opposite directions.
// Require an independent pool/asset match. Ambiguous router paths remain unclassified.
async function directPoolSwaps(transfers, wallet, getPools, now) {
  const groups = new Map();
  for (const tr of new Map(transfers.map(tr => [transferKey(tr), tr])).values()) {
    if (!tr.txHash || !tr.timestamp || now - tr.timestamp > SCAN_WINDOW || tr.timestamp > now + 60_000) continue;
    if (tr.from !== wallet && tr.to !== wallet) continue;
    const legs = groups.get(tr.txHash) || [];
    legs.push(tr);
    groups.set(tr.txHash, legs);
  }
  const swaps = [];
  for (const legs of groups.values()) {
    if (legs.length !== 2) continue;
    const sent = legs.find(l => l.from === wallet && l.to !== wallet);
    const received = legs.find(l => l.to === wallet && l.from !== wallet);
    if (!sent || !received || sent.to !== received.from) continue;
    for (const target of [received, sent]) {
      const buy = target === received;
      const quote = buy ? sent : received;
      const pools = await getPools(target.chain, target.contract);
      const pool = pools.find(p => p.address === sent.to && p.quote === quote.contract && p.quotePrice > 0);
      if (!pool) continue;
      const usdValue = quote.amount * pool.quotePrice;
      if (Number.isFinite(usdValue) && usdValue > 0 && target.amount > 0) {
        swaps.push({ target, quote, buy, usdValue, pool });
      }
      break;
    }
  }
  return swaps;
}

// keccak256 of the Swap events emitted by Uniswap V2, V3 and PancakeSwap V3 pools.
const SWAP_TOPICS = new Set([
  '0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822',
  '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67',
  '0x19b47279256b2a23a1665c810c8d55a1758940ee09377d4f8d26497a3577dc83',
]);

export const EVM_CHAIN_IDS = Object.freeze({
  ethereum: 1,
  eth: 1,
  bsc: 56,
  bnb: 56,
  base: 8453,
  arbitrum: 42161,
  arb: 42161,
  optimism: 10,
  op: 10,
  polygon: 137,
  matic: 137,
  avalanche: 43114,
  avax: 43114,
});

export const EXPLORER_TX_BASE = Object.freeze({
  ethereum: 'https://etherscan.io/tx/',
  bsc: 'https://bscscan.com/tx/',
  base: 'https://basescan.org/tx/',
  arbitrum: 'https://arbiscan.io/tx/',
  optimism: 'https://optimistic.etherscan.io/tx/',
  polygon: 'https://polygonscan.com/tx/',
  avalanche: 'https://snowtrace.io/tx/',
  solana: 'https://solscan.io/tx/',
});

export const EXPLORER_ADDR_BASE = Object.freeze({
  ethereum: 'https://etherscan.io/address/',
  bsc: 'https://bscscan.com/address/',
  base: 'https://basescan.org/address/',
  arbitrum: 'https://arbiscan.io/address/',
  optimism: 'https://optimistic.etherscan.io/address/',
  polygon: 'https://polygonscan.com/address/',
  avalanche: 'https://snowtrace.io/address/',
  solana: 'https://solscan.io/account/',
});

const CURATED_CEX_OVERRIDES = Object.freeze({
  // Binance EVM hot/cold wallets
  '0x28c6c06298d514db089934071355e5743bf21d60': 'Binance',
  '0x21a31ee1afc51d94c2efccaa2092ad1028285549': 'Binance',
  '0xdfd5293d8e347dfe59e90efd55b2956a1343963d': 'Binance',
  '0x56eddb7aa87536c09ccc2793473599fd21a8b17f': 'Binance',
  '0x9696f59e4d72e237be84ffd425dcad154bf96976': 'Binance',
  '0x8894e0a0c962cb723c1976a4421c95949be2d4e3': 'Binance (BSC)',
  '0xe2fc31f816a9b94326492132018c3aecc4a93ae1': 'Binance (BSC)',
  '0xf977814e90da44bfa03b6295a0616a897441acec': 'Binance Cold',
  // Bybit EVM hot wallets
  '0xf89d7b9c864f589bbf53a82105107622b35eaa40': 'Bybit',
  '0x1db92e2eebc8e0c075a02bea49a2935bcd2dfcf4': 'Bybit',
  // OKX EVM hot wallets
  '0x6cc5f688a315f3dc28a7781717a9a798a59fda7b': 'OKX',
  '0x98ec059dc3adfbdd63429454aeb0c990fba4a128': 'OKX',
  '0x5041ed759dd4afc3a72b8192c143f72f4724081a': 'OKX',
  // Gate.io EVM hot wallets
  '0x0d0707963952f2fba59dd06f2b425ace40b492fe': 'Gate.io',
  '0x1c4b70a3968436b9a0a9cf5205c787eb81bb558c': 'Gate.io',
  '0xd793281182a0e3e023116004778f45c29fc14f19': 'Gate.io',
  // Bitget EVM hot wallets
  '0x97b9d2102a9a65a26e1ee82d59e42d1b73b68689': 'Bitget',
  '0x1ab4973a48dc892cd9971ece8e01dcc7688f8f23': 'Bitget',
  '0x0639556f03714a74a5feeaf5736a1a64947f203c': 'Bitget',
  // MEXC / BingX EVM hot wallets
  '0x75e89d5979e4f6fba9f97c104c2f0afb3f1dcb88': 'MEXC',
  '0x4982085c9e2f89f2ecb8131eca71afad896e89cb': 'MEXC',
  '0x18709e89bd403f470088abdacebe86cc60dda12e': 'BingX',
  // Coinbase EVM
  '0x71660c4005ba85c37ccec55d0c4493e66fe775d3': 'Coinbase',
  '0xa9d1e08c7793af67e9d92fe308d5697fb81d3e43': 'Coinbase',
  // Upbit / Bithumb EVM
  '0xba826fec90cefdf6706858e5fbafcb27a290fbe0': 'Upbit',
  '0x5e032243d507c743b061ef021e2ec7fcc6d3ab89': 'Bithumb',
  // Major Solana CEX hot wallets
  '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9': 'Binance (SOL)',
  '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM': 'Binance (SOL)',
  'AC5RDfQFmDS1deWZos921JfqscXdByf8BKHs5ACWjtW2': 'Bybit (SOL)',
  '5VCwKtCXgCJ6kit5FybXjvriW3xELsFDhYrPSqtJNmcD': 'OKX (SOL)',
  'u6PJ8DtQuPFnfmwHbGFULQ4u4EgjDiyYKjVEsynXq2w': 'Gate.io (SOL)',
  'A77HErqtfN1hLLpvZ9pCtu66FEtM8BveoaKbbMoZ4RiR': 'Bitget (SOL)',
  'ASTyfSima4LLAdDgoFGkgqoKowG1LZFDr9fAQrg7iaJZ': 'MEXC (SOL)',
  'H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS': 'Coinbase (SOL)',
});

/** Bundled MIT-licensed CEX hot/cold wallets (3,479 chain-entries across 10 CEXs + curated overrides). Extensible via onchain-watch.json. */
export const KNOWN_CEX_WALLETS = Object.freeze({
  ...getBundledCexFlatMap(),
  ...CURATED_CEX_OVERRIDES,
});

export function normalizeChain(chain) {
  const c = String(chain || '').trim().toLowerCase();
  if (c === 'eth' || c === 'ethereum' || c === 'erc20') return 'ethereum';
  if (c === 'bsc' || c === 'bnb' || c === 'bep20') return 'bsc';
  if (c === 'base') return 'base';
  if (c === 'arb' || c === 'arbitrum') return 'arbitrum';
  if (c === 'op' || c === 'optimism') return 'optimism';
  if (c === 'matic' || c === 'polygon') return 'polygon';
  if (c === 'avax' || c === 'avalanche') return 'avalanche';
  if (c === 'sol' || c === 'solana' || c === 'spl') return 'solana';
  return c || 'ethereum';
}

export function normalizeAddress(addr, chain = 'ethereum') {
  const s = String(addr || '').trim();
  if (!s) return '';
  return normalizeChain(chain) === 'solana' ? s : s.toLowerCase();
}

export function shortAddr(addr) {
  const s = String(addr || '').trim();
  if (s.length <= 12) return s;
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

function fmtUsd(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '$0';
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (Math.abs(n) >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}

function fmtQty(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0';
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return n.toLocaleString('en-US', { maximumFractionDigits: 1 });
  return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

/** Classify a token transfer against known CEX hot wallets and user-registered reference/insider wallets. */
export function classifyTransfer({
  from,
  to,
  amount,
  priceUSD = null,
  symbol = '',
  chain = 'ethereum',
  txHash = '',
  timestamp = Date.now(),
  watchWallets = [],
  cexWallets = KNOWN_CEX_WALLETS,
  minUSD = 100_000,
  supplyTotal = null,
} = {}) {
  const ch = normalizeChain(chain);
  const f = normalizeAddress(from, ch);
  const t = normalizeAddress(to, ch);
  const qty = Number(amount);
  if (!f || !t || f === t || !(qty > 0)) return null;

  const px = Number(priceUSD);
  const usdValue = Number.isFinite(px) && px > 0 ? qty * px : null;
  const supplyPct = Number(supplyTotal) > 0 ? (qty / Number(supplyTotal)) * 100 : null;

  const useBundled = cexWallets === KNOWN_CEX_WALLETS;
  const cexMetaOf = a => {
    if (useBundled) return lookupCexWallet(a, ch, CURATED_CEX_OVERRIDES);
    const direct = cexWallets[a] || (ch !== 'solana' ? cexWallets[a.toLowerCase()] : null) || null;
    if (!direct) return null;
    return lookupCexWallet(a, ch, { [a]: direct }) || { name: direct, exchange: direct, role: 'other', category: 'cex' };
  };
  const fromCexMeta = cexMetaOf(f);
  const toCexMeta = cexMetaOf(t);
  const fromCex = fromCexMeta?.name || null;
  const toCex = toCexMeta?.name || null;
  const fromProto = fromCex ? null : lookupProtocolAddress(f, ch);
  const toProto = toCex ? null : lookupProtocolAddress(t, ch);

  const watchMap = new Map();
  for (const w of watchWallets || []) {
    if (w.chain && normalizeChain(w.chain) !== ch) continue;
    const wa = normalizeAddress(w?.address, w?.chain || ch);
    if (wa) watchMap.set(wa, w);
  }
  const fromWatch = watchMap.get(f) || null;
  const toWatch = watchMap.get(t) || null;
  const hasWatch = Boolean(fromWatch || toWatch);

  // Determine effective USD threshold (watch wallet can specify a positive custom minUSD)
  const watchMin = Math.min(
    ...[fromWatch?.minUSD, toWatch?.minUSD]
      .filter(v => v !== null && v !== undefined && v !== '')
      .map(Number)
      .filter(v => Number.isFinite(v) && v > 0),
    Infinity,
  );
  const threshold = Number.isFinite(watchMin) ? Math.min(minUSD, watchMin) : minUSD;

  // If price is known, require >= threshold (unless supplyPct >= 0.5% for unpriced tokens)
  if (usdValue !== null) {
    if (usdValue < threshold) return null;
  } else if (!hasWatch && !(supplyPct !== null && supplyPct >= 0.5)) {
    return null;
  }

  // Ignore routine CEX-to-CEX & same-exchange hot<->cold internal rebalancing unless a user reference wallet is involved
  if (fromCex && toCex && !hasWatch) return null;

  let kind = null;
  let severity = 'MEDIUM';
  if (ZERO_OR_BURN_ADDRS.has(f) || ZERO_OR_BURN_ADDRS.has(t)) {
    if (ZERO_OR_BURN_ADDRS.has(f) && f !== ZERO_ADDRESS) return null;
    if (!hasWatch) return null;
    kind = f === ZERO_ADDRESS ? 'TOKEN_MINT' : 'TOKEN_BURN';
  } else if (fromWatch && toCex) {
    kind = 'INSIDER_CEX_INFLOW';
    severity = 'HIGH';
  } else if (!fromCex && toCex) {
    kind = 'CEX_INFLOW';
    severity = (usdValue >= threshold * 3 || (supplyPct !== null && supplyPct >= 1.0)) ? 'HIGH' : 'MEDIUM';
  } else if (fromCex && toWatch) {
    kind = 'INSIDER_CEX_OUTFLOW';
    severity = 'HIGH';
  } else if (fromCex && !toCex) {
    kind = 'CEX_OUTFLOW';
    severity = (usdValue >= threshold * 3 || (supplyPct !== null && supplyPct >= 1.0)) ? 'HIGH' : 'MEDIUM';
  } else if (hasWatch) {
    kind = 'INSIDER_MOVE';
    severity = 'MEDIUM';
  } else {
    return null;
  }

  const fmtCex = (label, meta) => {
    if (!label) return '';
    if (/(?:핫|콜드|금고|Hot|Cold)$/i.test(label)) return label;
    return meta?.role === 'cold' ? `${label} 콜드월렛` : meta?.role === 'hot' ? `${label} 핫월렛` : `${label} 지갑`;
  };
  const fromLabel = fromWatch
    ? `참고지갑(${fromWatch.label || fromWatch.tag || '내부자'})`
    : fromCex
      ? fmtCex(fromCex, fromCexMeta)
      : fromProto
        ? `${fromProto.name} (${fromProto.category})`
        : '외부 지갑';
  const toLabel = toWatch
    ? `참고지갑(${toWatch.label || toWatch.tag || '내부자'})`
    : toCex
      ? fmtCex(toCex, toCexMeta)
      : toProto
        ? `${toProto.name} (${toProto.category})`
        : '외부 지갑';

  return {
    kind,
    severity,
    symbol: String(symbol || '').toUpperCase().replace(/USDT$/, ''),
    chain: ch,
    from: f,
    to: t,
    fromLabel,
    toLabel,
    fromCex,
    toCex,
    fromCexRole: fromCexMeta?.role || null,
    toCexRole: toCexMeta?.role || null,
    fromProtocol: fromProto ? { name: fromProto.name, category: fromProto.category } : null,
    toProtocol: toProto ? { name: toProto.name, category: toProto.category } : null,
    fromWatchLabel: fromWatch?.label || null,
    toWatchLabel: toWatch?.label || null,
    amount: qty,
    priceUSD: Number.isFinite(px) && px > 0 ? px : null,
    usdValue: usdValue !== null ? Math.round(usdValue * 100) / 100 : null,
    supplyPct: supplyPct !== null ? Math.round(supplyPct * 1000) / 1000 : null,
    txHash: String(txHash || ''),
    timestamp: Number(timestamp) || Date.now(),
  };
}

export const STABLE_QUOTE_SYMBOLS = new Set(['USDT', 'USDC', 'USD1', 'DAI', 'FDUSD', 'BUSD', 'USDE', 'TUSD', 'PYUSD']);
export const NATIVE_QUOTE_MAP = Object.freeze({
  WETH: 'ETHUSDT',
  ETH: 'ETHUSDT',
  WBNB: 'BNBUSDT',
  BNB: 'BNBUSDT',
  WSOL: 'SOLUSDT',
  SOL: 'SOLUSDT',
  WPOL: 'POLUSDT',
  WMATIC: 'POLUSDT',
});
export const EXCLUDED_MAJOR_SYMBOLS = new Set([
  'BTC', 'WBTC', 'ETH', 'WETH', 'STETH', 'WSTETH', 'SOL', 'WSOL', 'BNB', 'WBNB',
  'XRP', 'DOGE', 'ADA', 'TRX', 'AVAX', 'LINK', 'DOT', 'LTC', 'BCH', 'SUI',
  'TON', 'UNI', 'ATOM', 'NEAR', 'APT', 'ARB', 'OP',
]);

/**
 * Compute a per-coin dynamic market-impact USD threshold from its 24h trading volume.
 * Small-cap coins ($2M vol) trigger at ~$25K (~1% of daily vol); larger mid-caps scale up to capUSD.
 */
export function computeImpactMinUSD(quoteVolume24hUSD, { capUSD = 250_000, floorUSD = 25_000, pct = 0.01 } = {}) {
  const cap = Number(capUSD) > 0 ? Number(capUSD) : 250_000;
  const floor = Math.min(cap, Math.max(5_000, Number(floorUSD) || 25_000));
  const vol = Number(quoteVolume24hUSD);
  if (!(vol > 0)) return cap;
  return Math.round(Math.max(floor, Math.min(cap, vol * pct)));
}

/** Format an on-chain whale/insider event into a clean, aligned Korean Telegram alert card. */
export function formatOnchainAlert(ev) {
  if (!ev) return '';
  const chainTag = ev.chain.toUpperCase();
  const sym = ev.symbol || 'TOKEN';
  const pairSym = ev.usdValue == null || sym.endsWith('USDT') ? sym : `${sym}USDT`;
  const events = {
    INSIDER_CEX_INFLOW: ['거래소 입금', `참고지갑 → ${ev.toCex || '거래소'}`],
    CEX_INFLOW: ['거래소 입금', `외부 지갑 → ${ev.toCex || '거래소'}`],
    INSIDER_CEX_OUTFLOW: ['거래소 출금', `${ev.fromCex || '거래소'} → 참고지갑`],
    CEX_OUTFLOW: ['거래소 출금', `${ev.fromCex || '거래소'} → 외부 지갑`],
    INSIDER_DEX_BUY: ['DEX매수', '참고지갑의 DEX 매수 스왑 확인'],
    INSIDER_DEX_SELL: ['DEX매도', '참고지갑의 DEX 매도 스왑 확인'],
    COORDINATED_CEX_INFLOW: ['거래소 입금 합산', `30분 내 ${ev.splitCount}건 입금 · ${ev.uniqueWallets}개 지갑 → ${ev.toCex || '거래소'}`],
    COORDINATED_CEX_OUTFLOW: ['거래소 출금 합산', `30분 내 ${ev.splitCount}건 출금 · ${ev.fromCex || '거래소'} → ${ev.uniqueWallets}개 지갑`],
    INSIDER_MOVE: ['지갑 이동', '참고지갑 관련 토큰 전송'],
    TOKEN_MINT: ['토큰 발행', '영 주소에서 토큰 수령'],
    TOKEN_BURN: ['소각 주소 전송', '소각 주소로 토큰 전송'],
  };
  const [title, observation] = events[ev.kind] || ['토큰 이동', '토큰 전송'];
  const valPart = ev.usdValue != null ? `${fmtUsd(ev.usdValue)} (${fmtQty(ev.amount)} ${sym})` : `${fmtQty(ev.amount)} ${sym} · 달러 가치 미확인`;
  const supPart = ev.supplyPct != null ? ` · 유통량 ${ev.supplyPct.toFixed(2)}%` : '';
  const volPart = ev.volImpactPct != null ? ` · 참조 DEX 풀 24h 거래대금의 ${ev.volImpactPct.toFixed(1)}%` : '';
  const txBase = EXPLORER_TX_BASE[ev.chain] || '';
  const lines = [
    `[온체인·${title}] ${sym} (${chainTag})`,
    '━━━━━━━━━━━━━━━━━━',
    `• 종목: ${pairSym} (${chainTag})`,
    `• 관측: ${observation}`,
    `• 규모: ${valPart}${volPart}${supPart}`,
    `• 이동: ${ev.fromLabel} ${shortAddr(ev.from)}`,
    `      → ${ev.toLabel} ${shortAddr(ev.to)}`,
    txBase && ev.txHash ? `• 링크: ${txBase}${ev.txHash}` : '',
  ].filter(Boolean);
  return lines.join('\n');
}

const DEXSCREENER_CHAIN_MAP = Object.freeze({
  ethereum: 'ethereum',
  bsc: 'bsc',
  base: 'base',
  arbitrum: 'arbitrum',
  optimism: 'optimism',
  polygon: 'polygon',
  solana: 'solana',
});

/**
 * Resolve the primary liquid token contract for a symbol using DexScreener's free public search API.
 * Filters out low-liquidity imposter pools (< minLiquidityUSD) and unsupported chains.
 */
export async function discoverTokenContract(symbol, {
  fetchImpl = globalThis.fetch,
  minLiquidityUSD = 50_000,
} = {}) {
  const sym = String(symbol || '').trim().toUpperCase().replace(/[-_]/g, '').replace(/USDT$/, '');
  if (!sym || !/^[A-Z0-9]{2,20}$/.test(sym)) return null;
  const res = await fetchImpl(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(sym)}`, {
    signal: AbortSignal.timeout(8_000),
  });
  if (!res?.ok) return null;
  const json = await res.json().catch(() => null);
  const pairs = Array.isArray(json?.pairs) ? json.pairs : [];
  const matches = pairs
    .map(p => {
      const chain = DEXSCREENER_CHAIN_MAP[String(p?.chainId || '').toLowerCase()];
      const baseSym = String(p?.baseToken?.symbol || '').trim().toUpperCase();
      const contract = p?.baseToken?.address ? normalizeAddress(p.baseToken.address, chain || 'ethereum') : '';
      const liq = Number(p?.liquidity?.usd) || 0;
      const vol24h = Number(p?.volume?.h24) || 0;
      const priceUSD = Number(p?.priceUsd) > 0 ? Number(p.priceUsd) : null;
      return { chain, baseSym, contract, liq, vol24h, priceUSD, dexId: String(p?.dexId || '') };
    })
    .filter(x => x.chain && x.baseSym === sym && x.contract && x.liq >= minLiquidityUSD)
    .sort((a, b) => b.liq - a.liq);

  if (!matches.length) return null;
  const best = matches[0];
  return {
    symbol: sym,
    chain: best.chain,
    contract: best.contract,
    liquidityUSD: Math.round(best.liq),
    volume24hUSD: Math.round(best.vol24h),
    priceUSD: best.priceUSD,
    dexId: best.dexId,
  };
}

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const ZERO_OR_BURN_ADDRS = new Set([
  ZERO_ADDRESS,
  '0x000000000000000000000000000000000000dead',
  '0x0000000000000000000000000000000000000001',
]);

/**
 * Aggregate a token's recent on-chain transfers and rank the largest non-CEX whale/insider wallets
 * (prioritizing large CEX withdrawals = accumulation and CEX deposits = dump risk).
 */
export function rankTokenWhales(transfers, {
  chain = 'ethereum',
  priceUSD = null,
  cexWallets = KNOWN_CEX_WALLETS,
  minUSD = 50_000,
  topN = 15,
} = {}) {
  const ch = normalizeChain(chain);
  const px = Number(priceUSD) > 0 ? Number(priceUSD) : null;
  const cexLookup = a => cexWallets[a] || (ch !== 'solana' ? cexWallets[a.toLowerCase()] : null) || null;
  const isIgnored = a => !a || ZERO_OR_BURN_ADDRS.has(a.toLowerCase()) || Boolean(cexLookup(a)) || isProtocolNoiseAddress(a, ch);

  const map = new Map();
  const getRec = addr => {
    let r = map.get(addr);
    if (!r) {
      r = {
        address: addr,
        chain: ch,
        cexOutflowUSD: 0,
        cexInflowUSD: 0,
        inUSD: 0,
        outUSD: 0,
        inQty: 0,
        outQty: 0,
        txCount: 0,
        cexes: new Set(),
        lastAt: 0,
      };
      map.set(addr, r);
    }
    return r;
  };

  for (const tr of Array.isArray(transfers) ? transfers : []) {
    const from = normalizeAddress(tr?.from, ch);
    const to = normalizeAddress(tr?.to, ch);
    const qty = Number(tr?.amount);
    if (!from || !to || from === to || !(qty > 0)) continue;
    if (ZERO_OR_BURN_ADDRS.has(from) || ZERO_OR_BURN_ADDRS.has(to)) continue;
    const usd = px ? qty * px : 0;
    const ts = Number(tr?.timestamp) || 0;
    const fromCex = cexLookup(from);
    const toCex = cexLookup(to);

    if (!isIgnored(to)) {
      const r = getRec(to);
      r.inQty += qty;
      r.inUSD += usd;
      r.txCount += 1;
      if (ts > r.lastAt) r.lastAt = ts;
      if (fromCex) {
        r.cexOutflowUSD += usd;
        r.cexes.add(fromCex);
      }
    }
    if (!isIgnored(from)) {
      const r = getRec(from);
      r.outQty += qty;
      r.outUSD += usd;
      r.txCount += 1;
      if (ts > r.lastAt) r.lastAt = ts;
      if (toCex) {
        r.cexInflowUSD += usd;
        r.cexes.add(toCex);
      }
    }
  }

  const addrBase = EXPLORER_ADDR_BASE[ch] || '';
  const ranked = [];
  for (const r of map.values()) {
    const netUSD = r.inUSD - r.outUSD;
    const totalUSD = r.inUSD + r.outUSD;
    const cexTotalUSD = r.cexOutflowUSD + r.cexInflowUSD;
    if (px && Math.max(r.cexOutflowUSD, r.cexInflowUSD, Math.abs(netUSD)) < minUSD) continue;

    let role = 'WHALE_MOVER';
    if (r.cexOutflowUSD >= minUSD && r.cexOutflowUSD >= r.cexInflowUSD) role = 'CEX_ACCUMULATOR';
    else if (r.cexInflowUSD >= minUSD && r.cexInflowUSD > r.cexOutflowUSD) role = 'CEX_DUMPER';
    else if (netUSD >= minUSD) role = 'NET_RECEIVER';
    else if (-netUSD >= minUSD) role = 'NET_SENDER';

    ranked.push({
      address: r.address,
      chain: ch,
      role,
      cexOutflowUSD: Math.round(r.cexOutflowUSD),
      cexInflowUSD: Math.round(r.cexInflowUSD),
      netUSD: Math.round(netUSD),
      totalUSD: Math.round(totalUSD),
      netQty: Math.round((r.inQty - r.outQty) * 100) / 100,
      txCount: r.txCount,
      cexes: [...r.cexes],
      lastAt: r.lastAt || null,
      explorerUrl: addrBase ? `${addrBase}${r.address}` : null,
      _sortKey: cexTotalUSD * 2 + Math.abs(netUSD) + totalUSD * 0.1,
    });
  }

  ranked.sort((a, b) => (px ? b._sortKey - a._sortKey : Math.abs(b.netQty) - Math.abs(a.netQty)));
  return ranked.slice(0, topN).map(({ _sortKey, ...rest }) => rest);
}

/** Format a Korean Telegram alert when a new whale/insider wallet is auto-discovered in real time. */
export function formatAutoDiscoveryAlert(wallet, ev, stats = {}) {
  if (!wallet || !ev) return '';
  const chainTag = wallet.chain.toUpperCase();
  const isRepeat = wallet.tag === 'AUTO_INSIDER';
  const isOut = ev.kind === 'CEX_OUTFLOW' || ev.kind === 'INSIDER_CEX_OUTFLOW';
  const sym = ev.symbol || 'TOKEN';
  const pairSym = sym.endsWith('USDT') ? sym : `${sym}USDT`;
  const head = isRepeat
    ? `🕵️ [여러 종목 입출금 지갑] ${sym} (${chainTag})`
    : `🕵️ [신규 입출금 지갑 등록] ${sym} (${chainTag})`;
  const signalText = isOut ? '거래소 대량 출금 수신' : '거래소 대량 입금 관측';
  const action = isOut
    ? `${ev.fromCex || '거래소'} → 신규지갑 ${fmtUsd(ev.usdValue)} 대량 출금`
    : `신규지갑 → ${ev.toCex || '거래소'} ${fmtUsd(ev.usdValue)} 대량 입금`;
  const syms = Array.isArray(stats.symbols) && stats.symbols.length ? stats.symbols.join(', ') : sym;
  const addrBase = EXPLORER_ADDR_BASE[wallet.chain] || '';
  return [
    head,
    '━━━━━━━━━━━━━━━━━━',
    `• 종목: ${pairSym} (${chainTag})`,
    `• 신호: ${signalText}`,
    `• 지갑: ${wallet.address}`,
    `• 라벨: ${wallet.label}`,
    `• 포착: ${action}`,
    `• 누적: ${Array.isArray(stats.symbols) ? stats.symbols.length : 1}종목 (${syms}) · 총 ${fmtUsd(stats.totalUsd || ev.usdValue)}`,
    addrBase ? `• 링크: ${addrBase}${wallet.address}` : '',
  ].filter(Boolean).join('\n');
}

function readJsonSafe(file, fallback) {
  try {
    if (file && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  return fallback;
}

function writeJsonSafe(file, obj) {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
    fs.renameSync(tmp, file);
  } catch {}
}

/**
 * Step 1 On-chain Whale & Reference Wallet Monitor.
 * Polls watched token contracts and/or user-registered reference wallets on EVM (Etherscan V2) & Solana (Helius).
 */
export class OnchainWhaleMonitor {
  constructor({
    directory = null,
    enabled = false,
    etherscanApiKey = '',
    heliusApiKey = '',
    minUSD = 100_000,
    cooldownMs = 15 * 60_000,
    autoDiscover = true,
    notifyDiscovery = false,
    onlyListedSymbols = false,
    dexMinUSD = null,
    etherscanGapMs = 0,
    maxAutoTokens = 25,
    maxAutoWallets = 80,
    fetchImpl = globalThis.fetch,
    priceOf = async () => null,
    tickerOf = null,
    sendText = async () => {},
    log = () => {},
    now = () => Date.now(),
  } = {}) {
    this.directory = directory;
    this.enabled = Boolean(enabled);
    this.etherscanApiKey = String(etherscanApiKey || '').trim();
    this.heliusApiKey = String(heliusApiKey || '').trim();
    this.minUSD = Number(minUSD) > 0 ? Number(minUSD) : 100_000;
    this.dexMinUSD = Number(dexMinUSD) > 0 ? Number(dexMinUSD) : Math.min(this.minUSD, 150_000);
    this.cooldownMs = Number(cooldownMs) >= 0 ? Number(cooldownMs) : 15 * 60_000;
    this.autoDiscover = Boolean(autoDiscover);
    this.notifyDiscovery = Boolean(notifyDiscovery);
    this.onlyListedSymbols = Boolean(onlyListedSymbols);
    this.etherscanGapMs = Math.max(0, Math.min(2000, Number(etherscanGapMs) || 0));
    this._lastEtherscanAt = 0;
    this.maxAutoTokens = Math.max(5, Math.min(100, Number(maxAutoTokens) || 25));
    this.maxAutoWallets = Math.max(10, Math.min(200, Number(maxAutoWallets) || 80));
    this.fetchImpl = fetchImpl;
    this.marketCache = new Map();
    this.receipts = new Map();
    this.splitClusters = new Map();
    this.priceOf = priceOf;
    this.tickerOf = typeof tickerOf === 'function' ? tickerOf : null;
    this.sendText = sendText;
    this.log = log;
    this.now = now;

    this.watchFile = directory ? path.join(directory, 'onchain-watch.json') : null;
    this.stateFile = directory ? path.join(directory, 'onchain-whale-state.json') : null;

    const savedWatch = readJsonSafe(this.watchFile, null);
    this.watch = {
      tokens: Array.isArray(savedWatch?.tokens) ? savedWatch.tokens : [],
      wallets: Array.isArray(savedWatch?.wallets) ? savedWatch.wallets : [],
      cexWallets: savedWatch?.cexWallets && typeof savedWatch.cexWallets === 'object' ? savedWatch.cexWallets : {},
    };
    const savedState = readJsonSafe(this.stateFile, null);
    this.state = {
      seenEvents: savedState?.seenEvents || {},
      referenceBuys: savedState?.referenceBuys || {},
      discoveryChecks: savedState?.discoveryChecks || {},
      cooldowns: savedState?.cooldowns && typeof savedState.cooldowns === 'object' ? savedState.cooldowns : {},
      recentAlerts: Array.isArray(savedState?.recentAlerts) ? savedState.recentAlerts.slice(0, 50) : [],
      discoveredCandidates: savedState?.discoveredCandidates && typeof savedState.discoveredCandidates === 'object' ? savedState.discoveredCandidates : {},
      symbolLookupAt: savedState?.symbolLookupAt && typeof savedState.symbolLookupAt === 'object' ? savedState.symbolLookupAt : {},
      symbolHuntAt: savedState?.symbolHuntAt && typeof savedState.symbolHuntAt === 'object' ? savedState.symbolHuntAt : {},
      lastPollAt: Number(savedState?.lastPollAt) || 0,
      lastError: savedState?.lastError || null,
    };
    for (const key of savedState?.seenTx || []) this.state.seenEvents[key] = this.now();
    for (const ev of savedState?.seenEvents ? [] : this.state.recentAlerts) {
      if (ev.txHash && ev.chain && ev.timestamp && this.now() - ev.timestamp <= SCAN_WINDOW) {
        this.state.seenEvents[`legacy:${ev.chain}:${ev.txHash}`] = ev.timestamp;
      }
    }
    // Wallets that an earlier version registered by itself and that are now known as an exchange's or a contract: as a
    // "reference wallet" they would turn every move inside the exchange into an alert. What the user added stays.
    const notWhale = w => w.auto && (this.#allCexWallets()[normalizeAddress(w.address, w.chain)] || isProtocolNoiseAddress(w.address, w.chain));
    const dropped = this.watch.wallets.filter(notWhale);
    if (dropped.length) {
      this.watch.wallets = this.watch.wallets.filter(w => !dropped.includes(w));
      this.#saveWatch();
      this.log(`DROPPED ${dropped.length} auto wallets now known as exchange or contract addresses`);
    }
    for (const w of this.watch.wallets) {
      if (!w.auto || typeof w.label !== 'string') continue;
      if (w.tag === 'AUTO_ALT' && /^(연관 수신지|지갑갈이)\(/.test(w.label)) {
        w.label = '참고지갑 전송 수신지';
      } else {
        w.label = w.label.replace(/ 대량 순매수$/, ' 대량 순유입').replace(/ 대량 순매도$/, ' 대량 순유출')
          .replace(/ 거래소출금 매집/, ' 거래소 출금').replace(/ 거래소입금 매도/, ' 거래소 입금')
          .replace(/ 매집\)$/, ' 거래소 출금)').replace(/ 고점입금\)$/, ' 거래소 입금)');
      }
    }
  }

  #saveWatch() { writeJsonSafe(this.watchFile, this.watch); }
  #saveState() {

    this.state.recentAlerts = this.state.recentAlerts.slice(0, 50);
    writeJsonSafe(this.stateFile, this.state);
  }

  #allCexWallets() {
    return { ...KNOWN_CEX_WALLETS, ...(this.watch.cexWallets || {}) };
  }

  #trimAutoTokens() {
    const autos = this.watch.tokens.filter(t => t.auto);
    if (autos.length <= this.maxAutoTokens) return;
    autos.sort((a, b) => (Number(a.addedAt) || 0) - (Number(b.addedAt) || 0));
    const drop = new Set(autos.slice(0, autos.length - this.maxAutoTokens));
    this.watch.tokens = this.watch.tokens.filter(t => !drop.has(t));
  }

  #trimAutoWallets() {
    const autos = this.watch.wallets.filter(w => w.auto);
    if (autos.length <= this.maxAutoWallets) return;
    // Keep repeat AUTO_INSIDER and AUTO_ALT wallets over single-hit AUTO_WHALE when trimming
    const prio = tag => (tag === 'AUTO_SIMILAR' ? 3 : tag === 'AUTO_INSIDER' ? 2 : tag === 'AUTO_ALT' ? 1 : 0);
    autos.sort((a, b) => {
      const pa = prio(a.tag);
      const pb = prio(b.tag);
      if (pa !== pb) return pa - pb;
      return (Number(a.addedAt) || 0) - (Number(b.addedAt) || 0);
    });
    const drop = new Set(autos.slice(0, autos.length - this.maxAutoWallets));
    this.watch.wallets = this.watch.wallets.filter(w => !drop.has(w));
  }

  addToken({ symbol, chain = 'bsc', contract, decimals = 18, minUSD = null, supplyTotal = null, auto = false }) {
    const ch = normalizeChain(chain);
    const addr = normalizeAddress(contract, ch);
    const sym = String(symbol || '').trim().toUpperCase().replace(/USDT$/, '');
    if (!sym || !addr) throw Object.assign(Error('symbol and contract are required'), { httpStatus: 400 });
    const existing = this.watch.tokens.find(t => normalizeChain(t.chain) === ch && normalizeAddress(t.contract, ch) === addr);
    if (existing && !existing.auto && auto) return existing; // never downgrade manual token to auto
    this.watch.tokens = this.watch.tokens.filter(t => !(normalizeChain(t.chain) === ch && normalizeAddress(t.contract, ch) === addr));
    const entry = {
      symbol: sym,
      chain: ch,
      contract: addr,
      decimals: Number.isFinite(Number(decimals)) ? Number(decimals) : 18,
      minUSD: Number(minUSD) > 0 ? Number(minUSD) : null,
      supplyTotal: Number(supplyTotal) > 0 ? Number(supplyTotal) : null,
      auto: Boolean(auto),
      addedAt: this.now(),
    };
    this.watch.tokens.push(entry);
    if (entry.auto) this.#trimAutoTokens();
    this.#saveWatch();
    return entry;
  }

  removeToken({ chain, contract, symbol } = {}) {
    const before = this.watch.tokens.length;
    const ch = chain ? normalizeChain(chain) : null;
    const addr = contract ? normalizeAddress(contract, ch || 'ethereum') : null;
    const sym = symbol ? String(symbol).trim().toUpperCase().replace(/USDT$/, '') : null;
    this.watch.tokens = this.watch.tokens.filter(t => {
      if (addr && normalizeAddress(t.contract, t.chain) === addr && (!ch || normalizeChain(t.chain) === ch)) return false;
      if (!addr && sym && t.symbol === sym && (!ch || normalizeChain(t.chain) === ch)) return false;
      return true;
    });
    this.#saveWatch();
    return { removed: before - this.watch.tokens.length };
  }

  addWallet({ address, chain = 'ethereum', label = '', tag = 'INSIDER', minUSD = null, auto = false }) {
    const ch = normalizeChain(chain);
    const addr = normalizeAddress(address, ch);
    if (!addr) throw Object.assign(Error('address is required'), { httpStatus: 400 });
    const t = String(tag || 'INSIDER').trim().toUpperCase();
    if (t === 'CEX') {
      this.watch.cexWallets[addr] = String(label || 'CEX').trim();
      this.#saveWatch();
      return { address: addr, chain: ch, label: this.watch.cexWallets[addr], tag: 'CEX' };
    }
    const existing = this.watch.wallets.find(w => normalizeChain(w.chain) === ch && normalizeAddress(w.address, ch) === addr);
    if (existing && !existing.auto && auto) return existing; // never overwrite manual reference wallet
    this.watch.wallets = this.watch.wallets.filter(w => !(normalizeChain(w.chain) === ch && normalizeAddress(w.address, ch) === addr));
    const entry = {
      address: addr,
      chain: ch,
      label: String(label || `${t}-${shortAddr(addr)}`).trim(),
      tag: t,
      minUSD: Number(minUSD) >= 0 && minUSD !== null && minUSD !== '' ? Number(minUSD) : null,
      auto: Boolean(auto),
      addedAt: this.now(),
    };
    this.watch.wallets.push(entry);
    if (entry.auto) this.#trimAutoWallets();
    this.#saveWatch();
    return entry;
  }

  addWalletsBulk(wallets = []) {
    const added = [];
    const errors = [];
    for (const item of Array.isArray(wallets) ? wallets : []) {
      try {
        added.push(this.addWallet(item));
      } catch (e) {
        errors.push({ item, error: e?.message || 'INVALID_WALLET' });
      }
    }
    return { added: added.length, errors, wallets: added };
  }

  /**
   * Automatically resolve & watch token contracts for top crime-radar candidates via DexScreener.
   * Respects 24h per-symbol lookup cache and only watches chains with an active API key.
   */
  async syncCrimeCandidates(candidates = [], { minScore = 45, maxNewPerSync = 5, lookupTtlMs = 24 * 3600_000 } = {}) {
    if (!this.autoDiscover) return { ok: true, discovered: [] };
    const tNow = this.now();
    const watchedSyms = new Set(this.watch.tokens.map(t => String(t.symbol || '').toUpperCase()));
    const discovered = [];

    for (const c of Array.isArray(candidates) ? candidates : []) {
      if (discovered.length >= maxNewPerSync) break;
      if (Number(c?.score || 0) < minScore && !c?.topWarning) continue;
      const sym = String(c?.symbol || '').toUpperCase().replace(/[-_]/g, '').replace(/USDT$/, '');
      if (!sym || watchedSyms.has(sym)) continue;
      const lastLookup = Number(this.state.symbolLookupAt[sym]) || 0;
      if (tNow - lastLookup < lookupTtlMs) continue;
      this.state.symbolLookupAt[sym] = tNow;

      try {
        const hit = await discoverTokenContract(sym, { fetchImpl: this.fetchImpl });
        if (!hit) continue;
        const canPoll = hit.chain === 'solana' ? Boolean(this.heliusApiKey) : Boolean(this.etherscanApiKey);
        if (!canPoll) continue;
        const tok = this.addToken({ symbol: hit.symbol, chain: hit.chain, contract: hit.contract, auto: true });
        watchedSyms.add(sym);
        let hunted = 0;
        try {
          const hr = await this.huntTokenWhales({
            symbol: tok.symbol,
            chain: tok.chain,
            contract: tok.contract,
            priceFallbackUSD: hit.priceUSD,
            minUSD: this.minUSD,
            limit: 150,
            autoRegisterTop: 3,
            notify: this.notifyDiscovery,
          });
          hunted = hr?.registered?.length || 0;
        } catch {}
        discovered.push({ ...tok, liquidityUSD: hit.liquidityUSD, huntedWallets: hunted });
        this.log(`AUTO_TOKEN ${tok.symbol} (${tok.chain}) ${shortAddr(tok.contract)} liq=${fmtUsd(hit.liquidityUSD)} hunted=${hunted}`);
      } catch (e) {
        this.log(`AUTO_TOKEN_ERR ${sym}: ${e?.message || e}`);
      }
    }
    if (discovered.length) this.#saveState();
    return { ok: true, discovered };
  }

  /**
   * Scan recent on-chain transfers (up to 200 txs) of a single coin's contract to find & rank its
   * largest whale/insider wallets by CEX withdrawal (accumulation), CEX deposit (dump), and net flow.
   * Optionally auto-registers the top N discovered whales and sends a Korean Telegram summary.
   */
  async huntTokenWhales({
    symbol,
    chain = null,
    contract = null,
    priceFallbackUSD = null,
    minUSD = null,
    limit = 200,
    topN = 10,
    autoRegisterTop = 0,
    notify = false,
  } = {}) {
    const sym = String(symbol || '').trim().toUpperCase().replace(/[-_]/g, '').replace(/USDT$/, '');
    if (!sym && !contract) throw Object.assign(Error('symbol or contract is required'), { httpStatus: 400 });

    let ch = chain ? normalizeChain(chain) : null;
    let addr = contract ? normalizeAddress(contract, ch || 'ethereum') : null;
    let dexPrice = Number(priceFallbackUSD) > 0 ? Number(priceFallbackUSD) : null;

    if (!addr) {
      const existing = this.watch.tokens.find(t => t.symbol === sym && (!ch || normalizeChain(t.chain) === ch));
      if (existing) {
        ch = normalizeChain(existing.chain);
        addr = existing.contract;
      } else {
        const hit = await discoverTokenContract(sym, { fetchImpl: this.fetchImpl });
        if (!hit || (ch && hit.chain !== ch)) return { ok: false, error: 'CONTRACT_NOT_FOUND', symbol: sym, whales: [], registered: [] };
        ch = hit.chain;
        addr = hit.contract;
        if (!dexPrice && hit.priceUSD) dexPrice = hit.priceUSD;
      }
    }
    ch = ch || 'ethereum';

    const pools = await this.#tokenPools(ch, addr);
    const priceUSD = pools[0]?.price || dexPrice;
    const poolAddresses = new Set(pools.map(p => p.address));
    const txs = ch === 'solana'
      ? await this.#fetchSolanaAddressTxs({ address: addr, limit: Math.min(50, Number(limit) || 50) })
      : await this.#fetchEvmTokenTxs({ chain: ch, contract: addr, limit: Math.min(200, Number(limit) || 200) });

    const threshold = Number(minUSD) > 0 ? Number(minUSD) : Math.min(this.minUSD, 50_000);
    const whales = rankTokenWhales([...new Map(txs.filter(t => t.contract === addr).map(t => [transferKey(t), t])).values()], {
      chain: ch,
      priceUSD,
      cexWallets: this.#allCexWallets(),
      minUSD: threshold,
      topN: Math.max(1, Math.min(30, Number(topN) || 10)),
    });

    const registered = [];
    const regCap = Math.max(0, Math.min(15, Number(autoRegisterTop) || 0));
    const roleLabel = {
      CEX_ACCUMULATOR: '대량 거래소 출금',
      CEX_DUMPER: '대량 거래소 입금',
      NET_RECEIVER: '대량 순유입',
      NET_SENDER: '대량 순유출',
      WHALE_MOVER: '대량 이동',
    };
    for (const w of whales.filter(w => priceUSD > 0 && !poolAddresses.has(w.address) &&
      (w.role === 'CEX_ACCUMULATOR' || w.role === 'CEX_DUMPER')).slice(0, regCap)) {
      if (this.watch.wallets.some(item => item.address === w.address && item.chain === ch)) continue;
      const cexHint = w.cexes.length ? `·${w.cexes[0]}` : '';
      const label = `${sym} ${roleLabel[w.role] || '고래'}${cexHint}`;
      const saved = this.addWallet({
        address: w.address,
        chain: ch,
        label,
        tag: w.role === 'CEX_ACCUMULATOR' || w.role === 'CEX_DUMPER' ? 'AUTO_WHALE' : 'WHALE',
        auto: true,
      });
      registered.push(saved);
    }

    if (notify && whales.length) {
      const pairSym = sym.endsWith('USDT') ? sym : `${sym}USDT`;
      const topLines = whales.slice(0, 5).map((w, idx) => {
        const tag = roleLabel[w.role] || w.role;
        const amt = w.cexOutflowUSD > 0
          ? `출금 ${fmtUsd(w.cexOutflowUSD)}`
          : w.cexInflowUSD > 0
            ? `입금 ${fmtUsd(w.cexInflowUSD)}`
            : `순유입 ${fmtUsd(Math.abs(w.netUSD))}`;
        return `  ${idx + 1}. ${shortAddr(w.address)} · ${tag} (${amt}${w.cexes.length ? ` · ${w.cexes.join('/')}` : ''})`;
      });
      const msg = [
        `🔎 [종목 고래 사냥] ${sym} (${ch.toUpperCase()})`,
        '━━━━━━━━━━━━━━━━━━',
        `• 종목: ${pairSym} (${ch.toUpperCase()}) · 최근 ${txs.length}건 분석`,
        `• 신호: 대형 입출금 고래 ${whales.length}개 포착`,
        ...topLines,
        registered.length ? `• 등록: 상위 ${registered.length}개 지갑 자동 감시 추가` : '',
      ].filter(Boolean).join('\n');
      try { await this.sendText(msg); } catch {}
    }

    return {
      ok: true,
      symbol: sym,
      chain: ch,
      contract: addr,
      priceUSD: priceUSD || null,
      scannedTxs: txs.length,
      minUSD: threshold,
      whales,
      registered,
    };
  }

  /**
   * Continuously rotate through BingX small/mid-cap mover symbols, resolve their on-chain contracts,
   * scan recent transfers, and auto-register newly discovered whale/insider wallets (respecting huntTtlMs).
   */
  async huntRotatingBatch(symbols = [], {
    batchSize = 2,
    huntTtlMs = 12 * 3600_000,
    minUSD = null,
    limit = 150,
    autoRegisterTop = 2,
    notify = true,
  } = {}) {
    if (!this.autoDiscover) return { ok: true, hunted: [], newlyRegistered: 0 };
    const tNow = this.now();
    const maxBatch = Math.max(1, Math.min(10, Number(batchSize) || 2));
    const hunted = [];
    let newlyRegistered = 0;

    for (const rawSym of Array.isArray(symbols) ? symbols : []) {
      if (hunted.length >= maxBatch) break;
      const sym = String(rawSym || '').toUpperCase().replace(/[-_]/g, '').replace(/USDT$/, '');
      if (!sym || !/^[A-Z0-9]{2,20}$/.test(sym)) continue;
      const lastHunt = Number(this.state.symbolHuntAt[sym]) || 0;
      if (tNow - lastHunt < huntTtlMs) continue;
      this.state.symbolHuntAt[sym] = tNow;

      try {
        const existingSet = new Set(this.watch.wallets.map(w => `${normalizeChain(w.chain)}:${normalizeAddress(w.address, w.chain)}`));
        const res = await this.huntTokenWhales({
          symbol: sym,
          minUSD: minUSD ?? Math.min(this.minUSD, 100_000),
          limit,
          autoRegisterTop,
          notify: false,
        });
        if (!res?.ok) continue;
        const fresh = (res.registered || []).filter(w => !existingSet.has(`${normalizeChain(w.chain)}:${normalizeAddress(w.address, w.chain)}`));
        newlyRegistered += fresh.length;
        hunted.push({ symbol: sym, chain: res.chain, whales: res.whales.length, fresh: fresh.length });
        if (notify && fresh.length) {
          const pairSym = sym.endsWith('USDT') ? sym : `${sym}USDT`;
          const lines = [
            `🕵️ [신규 고래 지갑 자동등록] ${sym} (${res.chain.toUpperCase()}) · +${fresh.length}개`,
            '━━━━━━━━━━━━━━━━━━',
            `• 종목: ${pairSym} (${res.chain.toUpperCase()})`,
            `• 신호: 자동 순회 발굴 · 신규 고래 ${fresh.length}개 등록`,
            ...fresh.map((w, i) => `  ${i + 1}. ${w.label} (${shortAddr(w.address)})`),
            `• 현황: 총 감시 지갑 ${this.watch.wallets.length}개`,
          ];
          try { await this.sendText(lines.join('\n')); } catch {}
        }
        this.log(`ROTATE_HUNT ${sym} (${res.chain}) whales=${res.whales.length} fresh=${fresh.length}`);
      } catch (e) {
        this.log(`ROTATE_HUNT_ERR ${sym}: ${e?.message || e}`);
      }
    }

    if (hunted.length || Object.keys(this.state.symbolHuntAt).length) this.#saveState();
    return { ok: true, hunted, newlyRegistered };
  }

  removeWallet({ address, chain } = {}) {
    const ch = chain ? normalizeChain(chain) : null;
    const addr = normalizeAddress(address, ch || 'ethereum');
    const before = this.watch.wallets.length;
    this.watch.wallets = this.watch.wallets.filter(w => !(normalizeAddress(w.address, w.chain) === addr && (!ch || normalizeChain(w.chain) === ch)));
    if (this.watch.cexWallets[addr]) delete this.watch.cexWallets[addr];
    this.#saveWatch();
    return { removed: before - this.watch.wallets.length };
  }

  async #etherscan(qs) {
    if (this.etherscanGapMs > 0) {
      const wait = this.etherscanGapMs - (Date.now() - this._lastEtherscanAt);
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      this._lastEtherscanAt = Date.now();
    }
    const res = await this.fetchImpl(`https://api.etherscan.io/v2/api?${qs.toString()}`, { signal: AbortSignal.timeout(8000) });
    if (!res?.ok) throw Error(`ETHERSCAN_HTTP_${res?.status}`);
    return res.json();
  }

  async #confirmedSwap({ target, pool }) {
    if (target.chain === 'solana') return target.transactionType === 'SWAP';
    const key = `${target.chain}:${target.txHash}`;
    let receipt = this.receipts.get(key);
    if (!receipt || receipt.until <= this.now()) {
      const qs = new URLSearchParams({ chainid: String(EVM_CHAIN_IDS[target.chain]), module: 'proxy',
        action: 'eth_getTransactionReceipt', txhash: target.txHash, apikey: this.etherscanApiKey });
      const body = await this.#etherscan(qs);
      const result = body?.result;
      if (!Array.isArray(result?.logs)) return false;
      const pools = new Set(result.status === '0x1' ? result.logs.filter(log =>
        !log.removed && SWAP_TOPICS.has(log.topics?.[0]?.toLowerCase())).map(log => normalizeAddress(log.address, target.chain)) : []);
      receipt = { pools, until: this.now() + SCAN_WINDOW };
      this.receipts.set(key, receipt);
    }
    return receipt.pools.has(pool.address);
  }

  async #fetchEvmTokenTxs({ chain, contract = null, address = null, limit = 25 }) {
    const chainId = EVM_CHAIN_IDS[normalizeChain(chain)];
    if (!chainId || !this.etherscanApiKey) return [];
    const qs = new URLSearchParams({
      chainid: String(chainId),
      module: 'account',
      action: 'tokentx',
      page: '1',
      offset: String(limit),
      sort: 'desc',
      apikey: this.etherscanApiKey,
    });
    if (contract) qs.set('contractaddress', contract);
    if (address) qs.set('address', address);
    const body = await this.#etherscan(qs);
    if (!Array.isArray(body?.result)) {
      if (/no transactions found/i.test(String(body?.message))) return [];
      throw Error('ETHERSCAN_TRANSFERS_UNAVAILABLE');
    }
    return body.result.map(tx => {
      const dec = Number(tx.tokenDecimal ?? 18);
      const rawVal = Number(tx.value);
      const amount = Number.isFinite(rawVal) ? rawVal / Math.pow(10, Number.isFinite(dec) ? dec : 18) : 0;
      return {
        rawAmount: tx.value,
        logIndex: tx.logIndex != null && tx.logIndex !== '' ? String(Number(tx.logIndex)) : null,
        legacyKey: `${tx.hash}:${tx.from}:${tx.to}:${String(tx.contractAddress || contract || '').toLowerCase() || tx.tokenSymbol}`,
        txHash: String(tx.hash || '').toLowerCase(),
        from: normalizeAddress(tx.from, chain),
        to: normalizeAddress(tx.to, chain),
        amount,
        symbol: String(tx.tokenSymbol || '').toUpperCase(),
        contract: String(tx.contractAddress || contract || '').toLowerCase(),
        chain: normalizeChain(chain),
        timestamp: Number(tx.timeStamp) ? Number(tx.timeStamp) * 1000 : 0,
      };
    });
  }

  async #fetchSolanaAddressTxs({ address, limit = 20 }) {
    if (!this.heliusApiKey || !address) return [];
    const url = `https://api.helius.xyz/v0/addresses/${encodeURIComponent(address)}/transactions?api-key=${encodeURIComponent(this.heliusApiKey)}&limit=${limit}`;
    const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(8000) });
    if (!res?.ok) throw Error(`HELIUS_HTTP_${res?.status}`);
    const txs = await res.json();
    if (!Array.isArray(txs)) return [];
    const out = [];
    for (const tx of txs) {
      const hash = String(tx.signature || '');
      const ts = Number(tx.timestamp) ? Number(tx.timestamp) * 1000 : 0;
      for (const [logIndex, tr] of (tx.tokenTransfers || []).entries()) {
        const amt = Number(tr.tokenAmount);
        if (!(amt > 0)) continue;
        out.push({
          logIndex, txHash: hash, transactionType: tx.type,
          from: tr.fromUserAccount || '',
          to: tr.toUserAccount || '',
          amount: amt,
          symbol: String(tr.symbol || '').toUpperCase(),
          contract: String(tr.mint || ''),
          chain: 'solana',
          timestamp: ts,
        });
      }
    }
    return out;
  }

  async #maybeDiscoverWallet(ev, cexWallets, { minSplitUSD = null } = {}) {
    if (!this.autoDiscover || !ev) return null;
    const ch = normalizeChain(ev.chain);
    const isCexAddr = a => Boolean(cexWallets[a] || (ch !== 'solana' && cexWallets[a.toLowerCase()]));
    const splitFloor = Number(minSplitUSD) > 0 ? Number(minSplitUSD) : this.minUSD;

    // Case A: Watched insider/whale sends large size to a fresh unknown wallet ("지갑갈이/지갑 분산" alt wallet)
    if (ev.kind === 'INSIDER_MOVE' && ev.fromWatchLabel && !ev.toWatchLabel && !ev.toCex && Number(ev.usdValue) >= splitFloor) {
      const addr = ev.to;
      if (!addr || ZERO_OR_BURN_ADDRS.has(addr.toLowerCase()) || isCexAddr(addr) || isProtocolNoiseAddress(addr, ch)) return null;
      const existing = this.watch.wallets.find(w => normalizeChain(w.chain) === ch && normalizeAddress(w.address, ch) === addr);
      if (existing) return null;
      const label = `전송 수신지(보낸 주소 ${shortAddr(ev.from)})`;
      const wallet = this.addWallet({ address: addr, chain: ch, label, tag: 'AUTO_ALT', auto: true });
      const addrBase = EXPLORER_ADDR_BASE[ch] || '';
      const pairSym = ev.symbol && !ev.symbol.endsWith('USDT') ? `${ev.symbol}USDT` : (ev.symbol || 'TOKEN');
      const msg = [
        `🕵️ [대량 수신 주소 자동추적] ${ev.symbol} (${ch.toUpperCase()})`,
        '━━━━━━━━━━━━━━━━━━',
        `• 종목: ${pairSym} (${ch.toUpperCase()})`,
        '• 신호: 참고 지갑에서 대량 수령 · 수신 주소 자동 등록',
        `• 원본: ${ev.fromLabel} ${shortAddr(ev.from)}`,
        `• 신규: ${addr}`,
        `• 규모: ${fmtUsd(ev.usdValue)} (${fmtQty(ev.amount)} ${ev.symbol})`,
        addrBase ? `• 링크: ${addrBase}${addr}` : '',
      ].filter(Boolean).join('\n');
      if (this.notifyDiscovery) {
        try {
          await this.sendText(msg);
          this.log(`DISCOVERED AUTO_ALT ${ev.symbol} ${shortAddr(addr)} from ${ev.fromWatchLabel}`);
        } catch (e) {
          this.log(`DISCOVER_ALT_SEND_FAILED ${e?.message || e}`);
        }
      }
      return wallet;
    }

    if (!['CEX_OUTFLOW', 'CEX_INFLOW', 'INSIDER_CEX_OUTFLOW', 'INSIDER_CEX_INFLOW'].includes(ev.kind)) return null;
    const isOut = ev.kind === 'CEX_OUTFLOW' || ev.kind === 'INSIDER_CEX_OUTFLOW';
    const addr = isOut ? ev.to : ev.from;
    if (!addr || ZERO_OR_BURN_ADDRS.has(addr.toLowerCase()) || isCexAddr(addr) || isProtocolNoiseAddress(addr, ch)) return null;

    const existing = this.watch.wallets.find(w => normalizeChain(w.chain) === ch && normalizeAddress(w.address, ch) === addr);
    if (existing && (!existing.auto || existing.tag === 'AUTO_SIMILAR')) return null; // manual user reference wallet — keep untouched

    const key = `${ch}:${addr}`;
    const prev = this.state.discoveredCandidates[key] || {
      address: addr,
      chain: ch,
      symbols: [],
      totalUsd: 0,
      outflowCount: 0,
      inflowCount: 0,
      firstSeenAt: this.now(),
      lastSeenAt: 0,
    };
    const syms = new Set(Array.isArray(prev.symbols) ? prev.symbols : []);
    if (ev.symbol) syms.add(ev.symbol);
    const updated = {
      ...prev,
      symbols: [...syms],
      totalUsd: Math.round((Number(prev.totalUsd) || 0) + (Number(ev.usdValue) || 0)),
      outflowCount: (Number(prev.outflowCount) || 0) + (isOut ? 1 : 0),
      inflowCount: (Number(prev.inflowCount) || 0) + (isOut ? 0 : 1),
      lastSeenAt: this.now(),
    };
    this.state.discoveredCandidates[key] = updated;

    const isRepeat = updated.symbols.length >= 2;
    const tag = isRepeat ? 'AUTO_INSIDER' : 'AUTO_WHALE';
    const label = isRepeat
      ? `반복 거래소 입출금(${updated.symbols.slice(0, 4).join(',')})`
      : `자동발굴 고래(${ev.symbol} ${isOut ? '거래소 출금' : '거래소 입금'})`;

    const shouldNotify = this.notifyDiscovery && (!existing || (existing.tag !== 'AUTO_INSIDER' && tag === 'AUTO_INSIDER'));
    const wallet = this.addWallet({ address: addr, chain: ch, label, tag, auto: true });
    if (shouldNotify) {
      const msg = formatAutoDiscoveryAlert(wallet, ev, updated);
      try {
        await this.sendText(msg);
        this.log(`DISCOVERED ${tag} ${ev.symbol} ${shortAddr(addr)}`);
      } catch (e) {
        this.log(`DISCOVER_SEND_FAILED ${e?.message || e}`);
      }
    }
    return wallet;
  }

  async #tokenPools(chain, contract) {
    if (!contract) return [];
    const key = `${chain}:${contract}`;
    const cached = this.marketCache.get(key);
    if (cached?.until > this.now()) return cached.pools;
    const pools = await fetchTokenMarket(chain, contract, this.fetchImpl).catch(() => []);
    this.marketCache.set(key, { until: this.now() + (pools.length ? 300_000 : 60_000), pools });
    return pools;
  }

  async #walletSwaps(transfers, wallet) {
    const swaps = await directPoolSwaps(transfers, wallet.address, (ch, addr) => this.#tokenPools(ch, addr), this.now());
    const qualified = [];
    for (const swap of swaps) {
      const sym = swap.pool.symbol;
      if (!sym || STABLE_QUOTE_SYMBOLS.has(sym) || EXCLUDED_MAJOR_SYMBOLS.has(sym)) continue;
      if (this.onlyListedSymbols && !((await this.#resolveTicker(sym)).price > 0)) continue;
      const capUSD = Math.min(wallet.minUSD || this.dexMinUSD, this.dexMinUSD);
      if (swap.usdValue >= computeImpactMinUSD(swap.pool.volume, { capUSD, floorUSD: 20_000, pct: 0.008 }) && await this.#confirmedSwap(swap)) qualified.push(swap);
    }
    return qualified;
  }

  async #discoverSimilar(transfers, chain, contract, budget) {
    const ref = this.state.referenceBuys[`${chain}:${contract}`];
    if (!this.autoDiscover || !ref || this.now() - ref.timestamp > SCAN_WINDOW || budget.left <= 0) return;
    if (!this.watch.wallets.some(w => w.chain === chain && w.address === ref.address && w.tag !== 'AUTO_SIMILAR')) return;
    const pools = await this.#tokenPools(chain, contract);
    const cex = this.#allCexWallets();
    const known = new Set(this.watch.wallets.filter(w => w.chain === chain).map(w => w.address));
    const poolSet = new Set(pools.map(p => p.address));
    for (const tr of transfers) {
      const address = tr.to;
      if (!address || tr.contract !== contract || !poolSet.has(tr.from) || poolSet.has(address) ||
          known.has(address) || cex[address] || ZERO_OR_BURN_ADDRS.has(address) ||
          Math.abs(tr.timestamp - ref.timestamp) > SCAN_WINDOW || this.now() - tr.timestamp > SCAN_WINDOW) continue;
      const key = `${chain}:${address}:${contract}`;
      if (budget.left <= 0) break;
      if (this.state.discoveryChecks[key] > this.now() - 15 * 60_000) continue;
      budget.left--;
      const history = chain === 'solana' ? await this.#fetchSolanaAddressTxs({ address }) : await this.#fetchEvmTokenTxs({ chain, address });
      const matches = (await this.#walletSwaps(history, { address })).filter(s => s.buy && s.target.contract === contract &&
        s.target.txHash !== ref.txHash && Math.abs(s.target.timestamp - ref.timestamp) <= SCAN_WINDOW);
      this.state.discoveryChecks[key] = this.now();
      if (matches.length < 2 || this.watch.wallets.some(w => w.chain === chain && w.address === address)) continue;
      const evidence = matches.slice(0, 2).map(s => ({ txHash: s.target.txHash, timestamp: s.target.timestamp, usdValue: s.usdValue }));
      this.state.discoveredCandidates[`${chain}:${address}`] = { address, chain, symbols: [ref.symbol], contract, reference: ref, buys: evidence, lastSeenAt: this.now() };
      this.#saveState();
      this.addWallet({ chain, address, auto: true, tag: 'AUTO_SIMILAR', label: `${ref.symbol} 반복 DEX 매수 · 참고지갑과 일치` });
      known.add(address);
    }
  }

  async #resolveTicker(sym) {
    if (!sym) return { price: null, quoteVolume24h: null };
    const pair = sym.endsWith('USDT') ? sym : `${sym}USDT`;
    if (this.tickerOf) {
      const tk = await Promise.resolve(this.tickerOf(pair)).catch(() => null);
      if (tk && typeof tk === 'object') {
        return {
          price: Number(tk.price) > 0 ? Number(tk.price) : null,
          quoteVolume24h: Number(tk.quoteVolume24h) > 0 ? Number(tk.quoteVolume24h) : null,
        };
      }
    }
    const px = await Promise.resolve(this.priceOf(pair)).catch(() => null);
    return { price: Number(px) > 0 ? Number(px) : null, quoteVolume24h: null };
  }

  async #processTransfers(transfers, { wallet, defaultSymbol = '', minUSD = null, supplyTotal = null } = {}) {
    const seen = this.state.seenEvents;
    const cexWallets = this.#allCexWallets();
    const alerts = [];
    const tNow = this.now();

    const emitEvent = async ev => {
      const cdKey = `${ev.chain}:${ev.contract || ev.symbol}:${ev.kind}`;
      const lastSent = Number(this.state.cooldowns[cdKey]) || 0;
      if (this.cooldownMs > 0 && tNow - lastSent < this.cooldownMs) return;
      this.state.cooldowns[cdKey] = tNow;
      this.state.recentAlerts.unshift(ev);
      alerts.push(ev);
      this.#saveState();
      const text = formatOnchainAlert(ev);
      try {
        await this.sendText(text);
        this.log(`ALERT ${ev.kind} ${ev.symbol} ${fmtUsd(ev.usdValue)}`);
      } catch (e) {
        this.log(`SEND_FAILED ${e?.message || e}`);
      }
    };

    if (wallet) {
      for (const { target, quote, buy, pool, usdValue } of await this.#walletSwaps(transfers, wallet)) {
        const { chain, contract, txHash, timestamp, amount } = target;
        const swapKey = `swap:${chain}:${txHash}:${wallet.address}`;
        if (seen[swapKey] || seen[`SWAP:${chain}:${txHash}`] || seen[`legacy:${chain}:${txHash}`]) continue;
        seen[swapKey] = seen[transferKey(target)] = seen[transferKey(quote)] = timestamp;
        if (this.autoDiscover && buy && wallet.tag !== 'AUTO_SIMILAR') {
          const refKey = `${chain}:${contract}`;
          if (!(this.state.referenceBuys[refKey]?.timestamp >= timestamp)) {
            this.state.referenceBuys[refKey] = { chain, contract, symbol: pool.symbol, address: wallet.address, txHash, timestamp };
          }
          if (!this.watch.tokens.some(t => t.chain === chain && t.contract === contract)) {
            this.addToken({ chain, contract, symbol: pool.symbol, auto: true });
          }
        }
        const label = `참고지갑(${wallet.label})`;
        await emitEvent({
          kind: buy ? 'INSIDER_DEX_BUY' : 'INSIDER_DEX_SELL', severity: 'HIGH',
          chain, contract, symbol: pool.symbol, txHash, timestamp, amount,
          from: target.from, to: target.to, fromLabel: buy ? 'DEX 풀' : label, toLabel: buy ? label : 'DEX 풀',
          usdValue, priceUSD: usdValue / amount,
          volImpactPct: pool.volume > 0 ? Math.round(usdValue / pool.volume * 1000) / 10 : null,
        });
      }
    }
    for (const tr of transfers) {
      const key = transferKey(tr);
      const legacy = tr.legacyKey || `${tr.txHash}:${tr.from}:${tr.to}:${tr.contract || tr.symbol}`;
      if (!tr.txHash || !tr.timestamp || tNow - tr.timestamp > SCAN_WINDOW || tr.timestamp > tNow + 60_000 ||
          seen[key] || seen[legacy] || seen[`legacy:${tr.chain}:${tr.txHash}`]) continue;
      const rawSymbol = tr.symbol || defaultSymbol;
      if (STABLE_QUOTE_SYMBOLS.has(rawSymbol) || EXCLUDED_MAJOR_SYMBOLS.has(rawSymbol)) continue;
      const pools = await this.#tokenPools(tr.chain, tr.contract);
      if (pools.some(p => p.address === tr.from || p.address === tr.to)) continue;
      const sym = pools[0]?.symbol || rawSymbol;
      if (!sym || STABLE_QUOTE_SYMBOLS.has(sym) || EXCLUDED_MAJOR_SYMBOLS.has(sym)) continue;
      if (this.onlyListedSymbols && !((await this.#resolveTicker(sym)).price > 0)) continue;
      const volume = pools[0]?.volume;
      const priceUSD = pools[0]?.price || null;
      const baseMin = minUSD ?? this.minUSD;
      const effectiveMin = computeImpactMinUSD(volume, { capUSD: baseMin, floorUSD: 25_000, pct: 0.01 });
      // Allow 0.5x threshold for silent wallet-split ("지갑 분산") discovery, while alerting only at >= effectiveMin
      const splitMin = Math.round(effectiveMin * 0.5);
      const ev = classifyTransfer({
        from: tr.from,
        to: tr.to,
        amount: tr.amount,
        priceUSD,
        symbol: sym,
        chain: tr.chain,
        txHash: tr.txHash,
        timestamp: tr.timestamp,
        watchWallets: this.watch.wallets,
        cexWallets,
        minUSD: splitMin,
        supplyTotal,
      });
      if (!priceUSD && !['TOKEN_MINT', 'TOKEN_BURN'].includes(ev?.kind) && !(ev?.supplyPct >= 0.5)) continue;
      seen[key] = tr.timestamp;
      if (!ev) continue;

      ev.contract = tr.contract;
      if (volume > 0 && ev.usdValue != null) {
        ev.volImpactPct = Math.round((ev.usdValue / volume) * 1000) / 10;
      }

      // Silently follow wallet splits ("지갑 분산") even at 0.5x threshold, and CEX whales at >= effectiveMin
      if (ev.kind === 'INSIDER_MOVE' || (ev.usdValue != null && ev.usdValue >= effectiveMin)) {
        await this.#maybeDiscoverWallet(ev, cexWallets, { minSplitUSD: splitMin });
      }
      if (ev.usdValue != null && ev.usdValue < effectiveMin) {
        const isInflow = ev.kind === 'CEX_INFLOW' || ev.kind === 'INSIDER_CEX_INFLOW';
        const isOutflow = ev.kind === 'CEX_OUTFLOW' || ev.kind === 'INSIDER_CEX_OUTFLOW';
        if (isInflow || isOutflow) {
          const cDir = isInflow ? 'INFLOW' : 'OUTFLOW';
          const cKey = `${sym}:${cDir}`;
          const winMs = 30 * 60_000;
          const prevList = (this.splitClusters.get(cKey) || []).filter(x => ev.timestamp - x.timestamp <= winMs && x.txHash !== ev.txHash);
          prevList.push({
            txHash: ev.txHash,
            wallet: isInflow ? ev.from : ev.to,
            usdValue: ev.usdValue,
            amount: ev.amount,
            timestamp: ev.timestamp,
          });
          const sumUSD = prevList.reduce((s, x) => s + (Number(x.usdValue) || 0), 0);
          if (prevList.length >= 2 && sumUSD >= effectiveMin) {
            this.splitClusters.delete(cKey);
            const sumAmt = prevList.reduce((s, x) => s + (Number(x.amount) || 0), 0);
            const uniqueWallets = new Set(prevList.map(x => x.wallet).filter(Boolean)).size;
            const aggEv = {
              ...ev,
              kind: isInflow ? 'COORDINATED_CEX_INFLOW' : 'COORDINATED_CEX_OUTFLOW',
              severity: isInflow ? 'HIGH' : 'MEDIUM',
              usdValue: Math.round(sumUSD),
              amount: sumAmt,
              splitCount: prevList.length,
              uniqueWallets,
              volImpactPct: volume > 0 ? Math.round((sumUSD / volume) * 1000) / 10 : ev.volImpactPct,
            };
            await emitEvent(aggEv);
          } else {
            this.splitClusters.set(cKey, prevList);
          }
        }
        continue;
      }
      // Only send Telegram for wallet-to-wallet INSIDER_MOVE when truly massive (>= 2x effectiveMin)
      if (ev.kind === 'INSIDER_MOVE' && !(Number(ev.usdValue) >= effectiveMin * 2)) continue;
      await emitEvent(ev);
    }
    return alerts;
  }

  pollOnce() {
    if (!this.polling) this.polling = this.#poll().finally(() => { this.polling = null; });
    return this.polling;
  }

  async #poll() {
    const now = this.now();
    for (const [key, ts] of Object.entries(this.state.seenEvents)) if (now - ts > DAY) delete this.state.seenEvents[key];
    for (const [key, ref] of Object.entries(this.state.referenceBuys)) if (now - ref.timestamp > SCAN_WINDOW) delete this.state.referenceBuys[key];
    for (const [key, ts] of Object.entries(this.state.discoveryChecks)) if (now - ts > DAY) delete this.state.discoveryChecks[key];
    for (const [key, entry] of this.marketCache) if (entry.until <= now) this.marketCache.delete(key);
    for (const [key, entry] of this.receipts) if (entry.until <= now) this.receipts.delete(key);
    const budget = { left: 6 };
    if (!this.watch.tokens.length && !this.watch.wallets.length) {
      this.state.lastPollAt = this.now();
      return { ok: true, alerts: [], checkedTokens: 0, checkedWallets: 0 };
    }
    const alerts = [];
    let lastError = null;

    for (const w of [...this.watch.wallets]) {
      try {
        const txs = w.chain === 'solana'
          ? await this.#fetchSolanaAddressTxs({ address: w.address })
          : await this.#fetchEvmTokenTxs({ chain: w.chain, address: w.address });
        const hit = await this.#processTransfers(txs, {
          wallet: w, minUSD: w.minUSD ?? this.minUSD,
        });
        alerts.push(...hit);
      } catch (e) {
        lastError = `${w.label}:${e?.message || e}`;
        this.log(`WALLET_POLL_ERR ${lastError}`);
      }
    }

    for (const tok of [...this.watch.tokens]) {
      try {
        const txs = tok.chain === 'solana'
          ? await this.#fetchSolanaAddressTxs({ address: tok.contract })
          : await this.#fetchEvmTokenTxs({ chain: tok.chain, contract: tok.contract });
        const scoped = txs.filter(tr => tr.contract === tok.contract);
        const hit = await this.#processTransfers(scoped, {
          defaultSymbol: tok.symbol,
          minUSD: tok.minUSD ?? this.minUSD,
          supplyTotal: tok.supplyTotal,
        });
        alerts.push(...hit);
        await this.#discoverSimilar(scoped, tok.chain, tok.contract, budget);
      } catch (e) {
        lastError = `${tok.symbol}:${e?.message || e}`;
        this.log(`TOKEN_POLL_ERR ${lastError}`);
      }
    }

    this.state.lastPollAt = this.now();
    this.state.lastError = lastError;
    this.#saveState();
    return { ok: true, alerts, checkedTokens: this.watch.tokens.length, checkedWallets: this.watch.wallets.length, lastError };
  }

  status() {
    return {
      enabled: this.enabled,
      autoDiscover: this.autoDiscover,
      onlyListedSymbols: this.onlyListedSymbols,
      hasEtherscanKey: Boolean(this.etherscanApiKey),
      hasHeliusKey: Boolean(this.heliusApiKey),
      minUSD: this.minUSD,
      cooldownMin: Math.round(this.cooldownMs / 60_000),
      tokens: this.watch.tokens,
      wallets: this.watch.wallets.map(w => w.tag === 'AUTO_SIMILAR' ? { ...w, evidence: this.state.discoveredCandidates[`${w.chain}:${w.address}`] } : w),
      autoTokenCount: this.watch.tokens.filter(t => t.auto).length,
      autoWalletCount: this.watch.wallets.filter(w => w.auto).length,
      discoveredCount: Object.keys(this.state.discoveredCandidates || {}).length,
      huntedSymbolsCount: Object.keys(this.state.symbolHuntAt || {}).length,
      customCexCount: Object.keys(this.watch.cexWallets || {}).length,
      builtinCexCount: Object.keys(KNOWN_CEX_WALLETS).length,
      builtinCexChainEntries: getOnchainLabelStats().cexChainEntries,
      builtinProtocolCount: getOnchainLabelStats().protocolUniqueAddresses,
      builtinProtocolChainEntries: getOnchainLabelStats().protocolChainEntries,
      lastPollAt: this.state.lastPollAt || null,
      lastError: this.state.lastError || null,
      recentAlerts: this.state.recentAlerts.slice(0, 20),
    };
  }
}
