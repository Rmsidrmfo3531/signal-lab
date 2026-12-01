// Addresses are normalized at the provider boundary (Solana addresses remain case-sensitive).
export const SCAN_WINDOW = 6 * 3600_000;
export const DAY = 24 * 3600_000;

export function transferKey(tr) {
  const leg = tr.logIndex ?? [tr.contract, tr.from, tr.to, tr.rawAmount ?? tr.amount].join('/');
  return `transfer:${tr.chain}:${tr.txHash}:${leg}`;
}

export async function fetchTokenMarket(chain, contract, fetchImpl) {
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
export async function directPoolSwaps(transfers, wallet, getPools, now) {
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
