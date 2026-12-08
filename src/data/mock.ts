import type { Candle, Direction, KnockoutCert, Underlying } from '../types';

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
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

function getWeekdayDates(endIsoDate: string, count: number): string[] {
  const [year, month, day] = endIsoDate.split('-').map(Number);
  const cursor = new Date(Date.UTC(year, month - 1, day));
  const dates: string[] = [];

  while (dates.length < count) {
    const weekday = cursor.getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      dates.push(cursor.toISOString().slice(0, 10));
    }
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }

  return dates.reverse();
}

function generateCandles(
  startPrice: number,
  driftPerDay: number,
  volatility: number,
  seed: number,
  decimals: number,
  count = 65,
): Candle[] {
  const rand = mulberry32(seed);
  const dates = getWeekdayDates('2026-03-06', count);
  const candles: Candle[] = [];
  let prevClose = startPrice;

  for (const time of dates) {
    const gap = (rand() - 0.5) * volatility * 0.25;
    const open = roundTo(prevClose * (1 + gap), decimals);
    const bodyMove = driftPerDay + (rand() - 0.48) * volatility;
    const close = roundTo(open * (1 + bodyMove), decimals);
    const upperWick = rand() * volatility * 0.45 * open;
    const lowerWick = rand() * volatility * 0.45 * open;
    const high = roundTo(Math.max(open, close) + upperWick, decimals);
    const low = roundTo(Math.min(open, close) - lowerWick, decimals);

    candles.push({ time, open, high, low, close });
    prevClose = close;
  }

  return candles;
}

function buildKnockouts(
  seriesCode: number,
  spot: number,
  decimals: number,
  distancesPct: readonly number[],
): KnockoutCert[] {
  const directions: Direction[] = ['short', 'long'];
  const knockouts: KnockoutCert[] = [];

  for (const direction of directions) {
    const dirCode = direction === 'short' ? 1 : 2;
    distancesPct.forEach((distPct, idx) => {
      const factor = direction === 'short' ? 1 + distPct / 100 : 1 - distPct / 100;
      const koBarrier = roundTo(spot * factor, decimals);
      const leverage = roundTo(spot / Math.abs(spot - koBarrier), 1);
      const spreadPct = roundTo(0.26 + idx * 0.22 + (direction === 'short' ? 0.05 : 0), 2);
      const isin = `DE000PK${seriesCode}${dirCode}${String(idx + 1).padStart(2, '0')}`;

      knockouts.push({
        isin,
        direction,
        leverage,
        koBarrier,
        spreadPct,
      });
    });
  }

  return knockouts;
}

const INDEX_EQUITY_DISTANCES = [18, 12, 8, 5] as const;
const FX_DISTANCES = [6.5, 4.5, 3, 2] as const;

function createUnderlying(
  seriesCode: number,
  symbol: string,
  name: string,
  assetClass: Underlying['assetClass'],
  decimals: number,
  startPrice: number,
  driftPerDay: number,
  volatility: number,
  seed: number,
  distancesPct: readonly number[],
): Underlying {
  const candles = generateCandles(startPrice, driftPerDay, volatility, seed, decimals);
  const spot = candles[candles.length - 1].close;
  return {
    symbol,
    name,
    assetClass,
    decimals,
    candles,
    knockouts: buildKnockouts(seriesCode, spot, decimals, distancesPct),
  };
}

export const UNDERLYINGS: Underlying[] = [
  createUnderlying(10, 'DAX', 'DAX 40', 'Index', 0, 19850, 0.0011, 0.011, 101, INDEX_EQUITY_DISTANCES),
  createUnderlying(20, 'SPX', 'S&P 500', 'Index', 0, 5620, 0.0008, 0.009, 204, INDEX_EQUITY_DISTANCES),
  createUnderlying(30, 'NDX', 'NASDAQ 100', 'Index', 0, 19900, 0.0009, 0.013, 309, INDEX_EQUITY_DISTANCES),
  createUnderlying(40, 'NVDA', 'NVIDIA', 'Equity', 2, 124.5, 0.0014, 0.024, 412, INDEX_EQUITY_DISTANCES),
  createUnderlying(50, 'SAP', 'SAP SE', 'Equity', 2, 231.0, 0.001, 0.015, 515, INDEX_EQUITY_DISTANCES),
  createUnderlying(60, 'EURUSD', 'EUR/USD', 'FX', 4, 1.062, 0.0003, 0.0045, 622, FX_DISTANCES),
];

export const UNDERLYING_BY_SYMBOL: ReadonlyMap<string, Underlying> = new Map(
  UNDERLYINGS.map((item) => [item.symbol, item]),
);

export const DEFAULT_HISTORY = ['DAX', 'SPX', 'NVDA'] as const;

export function getSpotStats(underlying: Underlying): { spot: number; changePct: number } {
  const len = underlying.candles.length;
  const spot = underlying.candles[len - 1].close;
  const prev = len >= 2 ? underlying.candles[len - 2].close : spot;
  const changePct = prev !== 0 ? ((spot - prev) / prev) * 100 : 0;
  return { spot, changePct };
}

export function formatPrice(value: number, decimals: number): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatSignedPct(pct: number, decimals = 1): string {
  const normalized = Number(pct.toFixed(decimals));
  const value = Object.is(normalized, -0) ? 0 : normalized;
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(decimals)}%`;
}
