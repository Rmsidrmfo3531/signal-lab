// Pre-entry catalyst & news check for Crime Radar candidates (user 2026-12-02):
// Before entering a Crime Radar long (or flipping short), check whether the move is driven by
// an exchange listing spike, a bearish event (delisting / hack / exploit / fraud), or a bullish catalyst.
import { parseRSS } from './news.mjs';

const BEARISH_RE = /\b(delist(?:s|ed|ing)?|hack(?:ed|ing)?|exploit(?:ed|s)?|rug\s*pull|fraud|scam|bankrupt(?:cy)?|insolvency|lawsuit|indict(?:ed|ment)?|sec\s+(?:sues?|charges?|lawsuit)|suspended|halt(?:ed|s)?\s+(?:deposit|withdraw|trading)|massive\s+unlock)\b|상장폐지|상폐|유의종목|투자유의|거래지원\s*종료|해킹|먹튀|러그풀|사기|파산|입출금\s*중단|거래\s*정지|대량\s*언락/i;

const LISTING_RE = /(?:upbit|bithumb|coinone|korbit|binance|coinbase|okx|bybit|bitget|kucoin|gate\.io|업비트|빗썸|코인원|코빗|바이낸스|코인베이스)\s*[^.]{0,40}(?:list(?:s|ed|ing)?|perpetual|거래지원|신규\s*상장|원화\s*마켓|상장)|(?:new\s+listing|will\s+list|신규\s*상장|거래지원\s*안내|원화\s*마켓\s*추가|상장\s*공지)/i;

const BULLISH_RE = /\b(partnership|partner(?:s|ed)?|mainnet|upgrade|buyback|token\s*burn|burn(?:s|ed|ing)?|etf|investment|funding\s*round|airdrop|integrat(?:e|ed|es|ion)|adoption|collaborat(?:e|ion)|launch(?:es|ed)?|post[- ]?quantum|quantum[- ]?(?:resistant|safe|proof|computing|security)|quantum|strategic\s+reserve|treasury|institutional\s+(?:buy|buying|adoption|inflow)|rebrand(?:ing|ed)?|staking\s+(?:launch|live|approval)|rwa)\b|파트너십|협업|제휴|메인넷|업그레이드|바이백|소각|투자\s*유치|에어드랍|채택|출시|양자\s*내성|양자\s*컴|양자\s*보안|양자|전략\s*비축|기관\s*매수|현물\s*etf|리브랜딩|스테이킹\s*승인/i;

const CRYPTO_CONTEXT_RE = /\b(crypto(?:currency)?|tokens?|coins?|usdt|perp(?:etual)?|binance|upbit|bithumb|coinbase|bybit|okx|gate\.io|defi|blockchain|web3|mainnet|airdrop|staking|altcoins?|on-chain|tokenomics|delist(?:ing)?)\b|코인|토큰|가상자산|암호화폐|업비트|빗썸|바이낸스|상폐|거래지원|메인넷|에어드랍|스테이킹/i;
const SECURITY_UPGRADE_RE = /\b(?:post[- ]quantum|quantum[- ](?:resistant|safe|proof))\b|양자\s*내성/i;

/** Strip quote currency and 1000x/10000x contract prefixes to get the clean base ticker. */
export function extractBaseTicker(symbol) {
  let s = String(symbol || '').trim().toUpperCase().replace(/[-_\s/]/g, '');
  if (s.endsWith('USDT')) s = s.slice(0, -4);
  else if (s.endsWith('USD')) s = s.slice(0, -3);
  s = s.replace(/^(?:1000000|100000|10000|1000)/, '');
  return s;
}

function escapeRe(v) {
  return String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesTicker(ticker, title, summary = '') {
  if (!ticker || ticker.length < 2) return false;
  // Names of companies, medicines and common words can match even an uppercase ticker.
  // A related article in an RSS summary or a publication name is not a mention in the headline.
  const headline = title.replace(/\s+[-|]\s+[^-|]{1,45}$/, '');
  const esc = escapeRe(ticker);
  const explicit = new RegExp(`\\$${esc}\\b|\\b${esc}[-_/]?(?:USDT|USDC|KRW)\\b`, 'i');
  if (explicit.test(headline)) return true;
  const upper = new RegExp(`(^|[^A-Za-z0-9])${esc}([^A-Za-z0-9]|$)`).test(headline);
  if (!upper) return false;
  const attached = new RegExp(`\\b${esc}\\s*(?:코인|토큰|상장|상폐|유의|거래지원|선물|시세)`);
  const majorETF = /^(BTC|ETH|SOL|XRP|DOGE|LTC|ADA|BNB)$/.test(ticker) && /\bETF\b/i.test(headline);
  return majorETF || attached.test(headline) || CRYPTO_CONTEXT_RE.test(headline) || SECURITY_UPGRADE_RE.test(headline)
    || LISTING_RE.test(headline) || BEARISH_RE.test(headline)
    || (ticker.length > 3 && CRYPTO_CONTEXT_RE.test(summary) && explicit.test(summary));
}

/**
 * Classify recent news/announcement items for a Crime Radar symbol.
 * Priority: BEARISH (block long) > LISTING (block chasing listing spike) > BULLISH (allow long, block short flip) > NONE (pure flow).
 */
export function classifyCrimeCatalyst(symbol, items = [], { now = Date.now(), maxAgeMs = 48 * 3600_000, allowListingLong = false } = {}) {
  const ticker = extractBaseTicker(symbol);
  const matched = [];
  const seenTitle = new Set();

  for (const item of Array.isArray(items) ? items : []) {
    const title = String(item?.title || '').trim();
    const summary = String(item?.summary || '').trim();
    if (!title) continue;
    const pub = Number(item?.published);
    if (Number.isFinite(pub) && pub > 0 && now - pub > maxAgeMs) continue;
    if (!matchesTicker(ticker, title, summary)) continue;
    const key = title.toLowerCase().slice(0, 80);
    if (seenTitle.has(key)) continue;
    seenTitle.add(key);

    const text = `${title} ${summary}`;
    const isBearish = BEARISH_RE.test(text);
    const isListing = !isBearish && LISTING_RE.test(text);
    const isBullish = !isBearish && !isListing && BULLISH_RE.test(text);
    const tag = isBearish ? 'BEARISH' : isListing ? 'LISTING' : isBullish ? 'BULLISH' : 'NEUTRAL';
    matched.push({
      tag,
      title: title.slice(0, 140),
      source: String(item?.source || '').slice(0, 40),
      link: item?.link || null,
      published: Number.isFinite(pub) ? pub : null,
    });
  }

  const bearish = matched.filter(x => x.tag === 'BEARISH');
  const listing = matched.filter(x => x.tag === 'LISTING');
  const bullish = matched.filter(x => x.tag === 'BULLISH');

  if (bearish.length > 0) {
    return {
      checked: true,
      checkedAt: now,
      symbol,
      ticker,
      kind: 'BEARISH',
      allowLong: false,
      allowShort: true,
      blockReason: 'CATALYST_BEARISH',
      shortBlockReason: null,
      labelKo: '악재 확인 (상폐·해킹·유의 등)',
      summaryKo: `악재 ${bearish.length}건 확인 · 롱 진입 차단 — "${bearish[0].title}"`,
      headlines: bearish.slice(0, 3),
    };
  }

  if (listing.length > 0) {
    return {
      checked: true,
      checkedAt: now,
      symbol,
      ticker,
      kind: 'LISTING',
      allowLong: Boolean(allowListingLong),
      allowShort: true,
      blockReason: allowListingLong ? null : 'CATALYST_LISTING_SPIKE',
      shortBlockReason: null,
      labelKo: '거래소 상장 이슈 확인',
      summaryKo: allowListingLong
        ? `상장 이슈 ${listing.length}건 확인 (진입 허용 설정) — "${listing[0].title}"`
        : `상장 이슈 ${listing.length}건 확인 · 상장빔 추격 롱 차단 — "${listing[0].title}"`,
      headlines: listing.slice(0, 3),
    };
  }

  if (bullish.length > 0) {
    return {
      checked: true,
      checkedAt: now,
      symbol,
      ticker,
      kind: 'BULLISH',
      allowLong: true,
      allowShort: false,
      blockReason: null,
      shortBlockReason: 'CATALYST_BULLISH_NO_SHORT',
      labelKo: '호재 확인',
      summaryKo: `호재 ${bullish.length}건 확인 (롱 허용 · 숏 전환 보류) — "${bullish[0].title}"`,
      headlines: bullish.slice(0, 3),
    };
  }

  return {
    checked: true,
    checkedAt: now,
    symbol,
    ticker,
    kind: 'NONE',
    allowLong: true,
    allowShort: true,
    blockReason: null,
    shortBlockReason: null,
    labelKo: '확인된 상장·호재·악재 없음',
    summaryKo: matched.length > 0
      ? `중립 뉴스 ${matched.length}건 (특이 상장·악재 없음) — "${matched[0].title}"`
      : '최근 48시간 내 확인된 상장·호재·악재 없음 (순수 수급/세력 펌핑 추정)',
    headlines: matched.slice(0, 2),
  };
}

/**
 * Fetch recent crypto news/listing announcements for a symbol (local server RSS + live Google News EN/KO RSS).
 * Fail-open on network errors so Crime Radar never stalls.
 */
export async function fetchCrimeCatalyst(symbol, {
  newsItems = [],
  fetchFn = globalThis.fetch,
  now = Date.now(),
  timeoutMs = 3500,
  allowListingLong = false,
} = {}) {
  const ticker = extractBaseTicker(symbol);
  if (!ticker) {
    return {
      checked: false,
      checkedAt: now,
      symbol,
      ticker: '',
      kind: 'UNAVAILABLE',
      allowLong: true,
      allowShort: true,
      blockReason: null,
      shortBlockReason: null,
      labelKo: '티커 파싱 불가 (통과)',
      summaryKo: '종목 티커 파싱 불가로 뉴스 확인 생략',
      headlines: [],
    };
  }

  const combined = Array.isArray(newsItems) ? [...newsItems] : [];
  let fetchedAny = false;

  if (typeof fetchFn === 'function') {
    const qEn = encodeURIComponent(`"${ticker}" (crypto OR token OR listing OR delist OR hack OR quantum OR ETF OR partnership OR upgrade)`);
    const qKo = encodeURIComponent(`"${ticker}" (업비트 OR 빗썸 OR 상장 OR 상폐 OR 해킹 OR 호재 OR 악재 OR 양자 OR 업그레이드)`);
    const urls = [
      { source: 'GoogleNews-EN', url: `https://news.google.com/rss/search?q=${qEn}&hl=en-US&gl=US&ceid=US:en` },
      { source: 'GoogleNews-KR', url: `https://news.google.com/rss/search?q=${qKo}&hl=ko&gl=KR&ceid=KR:ko` },
    ];
    await Promise.all(urls.map(async ({ source, url }) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      timer.unref?.();
      try {
        const res = await fetchFn(url, { signal: ctrl.signal, headers: { 'user-agent': 'signal-lab-crime-radar/1.0' } });
        if (!res?.ok) return;
        const xml = await res.text();
        fetchedAny = true;
        const parsed = parseRSS(xml, source, now);
        for (const item of parsed) combined.push(item);
      } catch {}
      finally { clearTimeout(timer); }
    }));
  }

  if (!fetchedAny && combined.length === 0) {
    return {
      checked: false,
      checkedAt: now,
      symbol,
      ticker,
      kind: 'UNAVAILABLE',
      allowLong: true,
      allowShort: true,
      blockReason: null,
      shortBlockReason: null,
      labelKo: '뉴스 조회 실패 (통과)',
      summaryKo: '실시간 뉴스 조회 실패로 확인 생략 (fail-open)',
      headlines: [],
    };
  }

  return classifyCrimeCatalyst(symbol, combined, { now, allowListingLong });
}
