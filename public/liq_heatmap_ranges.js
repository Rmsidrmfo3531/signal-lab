export const LIQ_HM_DEFAULT_INTERVAL = '1h';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const TIMEFRAMES = {
  '5m': { ms: 5 * minute, label: '5분봉', ranges: ['6h', '12h', '24h'] },
  '15m': { ms: 15 * minute, label: '15분봉', ranges: ['18h', '1d', '3d'] },
  '1h': { ms: hour, label: '1시간봉', ranges: ['3d', '7d', '12d'] },
  '4h': { ms: 4 * hour, label: '4시간봉', ranges: ['12d', '14d', '30d'] },
  '1d': { ms: day, label: '일봉', ranges: ['30d', '90d', '180d'] },
};

export const LIQ_HM_INTERVALS = Object.freeze(Object.entries(TIMEFRAMES).map(([key, { label }]) => [key, label]));
export const LIQ_HEATMAP_INTERVALS = Object.freeze(Object.fromEntries(Object.entries(TIMEFRAMES).map(([key, { ms }]) => [key, ms])));

export function liqHeatmapRanges(interval) {
  return Object.hasOwn(TIMEFRAMES, interval) ? TIMEFRAMES[interval].ranges.slice() : [];
}

export function liqHeatmapRangeLabel(range) {
  return range.endsWith('d') ? `${range.slice(0, -1)}일` : `${range.slice(0, -1)}시간`;
}

export function resolveLiqHeatmapRange(interval, range = null) {
  const ranges = liqHeatmapRanges(interval);
  const key = range ?? ranges[0];
  if (!ranges.includes(key)) return null;
  const duration = Number(key.slice(0, -1)) * (key.endsWith('d') ? day : hour);
  return { range: key, columns: duration / TIMEFRAMES[interval].ms };
}
