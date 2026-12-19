import type { CachedFan, Candle, FanPoint } from '../types';

export const FAN_HORIZON_DAYS = 126; // ~6 months of trading days (252 / 2)
export const FAN_RUNS = 1000;
export const FAN_BLOCK_SIZE = 5; // 1 trading week per block

const MS_PER_DAY = 86_400_000;

function seedFromKey(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseIsoDateUtcMs(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function getIsoWeekKey(isoDate: string): string {
  const ms = parseIsoDateUtcMs(isoDate);
  const date = new Date(ms);
  const day = date.getUTCDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  return new Date(ms + diffToMonday * MS_PER_DAY).toISOString().slice(0, 10);
}

export function getNextTradingDates(startIso: string, count: number): string[] {
  const cursor = new Date(parseIsoDateUtcMs(startIso));
  const dates: string[] = [];

  while (dates.length < count) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const weekday = cursor.getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      dates.push(cursor.toISOString().slice(0, 10));
    }
  }

  return dates;
}

function quantileSorted(sorted: readonly number[], p: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  if (n === 1) return sorted[0];

  const pos = (n - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const weight = pos - lo;
  return sorted[lo] * (1 - weight) + sorted[hi] * weight;
}

export function isFanFresh(fan: CachedFan | null, candles: readonly Candle[]): boolean {
  if (!fan || candles.length === 0 || fan.points.length === 0) return false;
  const last = candles[candles.length - 1];
  return (
    fan.asOf === last.time &&
    fan.sourceCount === candles.length &&
    fan.horizonDays === FAN_HORIZON_DAYS &&
    fan.runs === FAN_RUNS &&
    fan.blockSize === FAN_BLOCK_SIZE
  );
}

export function computeBlockBootstrapFan(
  symbol: string,
  candles: readonly Candle[],
  options: { horizonDays?: number; runs?: number; blockSize?: number } = {},
): CachedFan | null {
  if (candles.length < 3) return null;

  const last = candles[candles.length - 1];
  const spot = last.close;
  if (!Number.isFinite(spot) || spot <= 0) return null;

  const logReturns: number[] = [];
  for (let i = 1; i < candles.length; i += 1) {
    const prev = candles[i - 1].close;
    const curr = candles[i].close;
    if (Number.isFinite(prev) && Number.isFinite(curr) && prev > 0 && curr > 0) {
      logReturns.push(Math.log(curr / prev));
    }
  }
  if (logReturns.length < 2) return null;

  const horizonDays = options.horizonDays ?? FAN_HORIZON_DAYS;
  const runs = options.runs ?? FAN_RUNS;
  const blockSize = Math.max(1, Math.min(options.blockSize ?? FAN_BLOCK_SIZE, logReturns.length));
  const maxStart = logReturns.length - blockSize;
  const rand = mulberry32(seedFromKey(`${symbol}:${last.time}:${candles.length}`));

  // Store simulated prices per future day column for cache-friendly sorting
  const columns: number[][] = Array.from({ length: horizonDays }, () => new Array<number>(runs));

  for (let r = 0; r < runs; r += 1) {
    let cumLogReturn = 0;
    let step = 0;

    while (step < horizonDays) {
      const start = Math.floor(rand() * (maxStart + 1));
      const limit = Math.min(blockSize, horizonDays - step);
      for (let j = 0; j < limit; j += 1) {
        cumLogReturn += logReturns[start + j];
        columns[step][r] = spot * Math.exp(cumLogReturn);
        step += 1;
      }
    }
  }

  const futureDates = getNextTradingDates(last.time, horizonDays);
  const points: FanPoint[] = [
    { time: last.time, p05: spot, p25: spot, p50: spot, p75: spot, p95: spot },
  ];

  for (let step = 0; step < horizonDays; step += 1) {
    const col = columns[step];
    col.sort((a, b) => a - b);
    points.push({
      time: futureDates[step],
      p05: quantileSorted(col, 0.05),
      p25: quantileSorted(col, 0.25),
      p50: quantileSorted(col, 0.5),
      p75: quantileSorted(col, 0.75),
      p95: quantileSorted(col, 0.95),
    });
  }

  return {
    asOf: last.time,
    sourceCount: candles.length,
    horizonDays,
    runs,
    blockSize,
    points,
  };
}

export function aggregateWeeklyFanPoints(points: readonly FanPoint[]): FanPoint[] {
  if (points.length <= 1) return [...points];

  const result: FanPoint[] = [points[0]];
  let lastWeekKey = '';

  for (let i = 1; i < points.length; i += 1) {
    const pt = points[i];
    const weekKey = getIsoWeekKey(pt.time);
    if (weekKey !== lastWeekKey) {
      lastWeekKey = weekKey;
      result.push(pt);
    } else {
      result[result.length - 1] = pt;
    }
  }

  return result;
}
