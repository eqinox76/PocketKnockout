import type { Candle, Direction, KnockoutCert, SymbolDef } from '../types';

const INDEX_EQUITY_DISTANCES = [18, 12, 8, 5] as const;
const FX_DISTANCES = [6.5, 4.5, 3, 2] as const;

export const SYMBOLS: readonly SymbolDef[] = [
  {
    symbol: 'DAX',
    name: 'DAX 40',
    assetClass: 'Index',
    yahooSymbol: '^GDAXI',
    exchangeTz: 'Europe/Berlin',
    decimals: 0,
    seriesCode: 10,
    koDistancesPct: INDEX_EQUITY_DISTANCES,
  },
  {
    symbol: 'SPX',
    name: 'S&P 500',
    assetClass: 'Index',
    yahooSymbol: '^GSPC',
    exchangeTz: 'America/New_York',
    decimals: 0,
    seriesCode: 20,
    koDistancesPct: INDEX_EQUITY_DISTANCES,
  },
  {
    symbol: 'NDX',
    name: 'NASDAQ 100',
    assetClass: 'Index',
    yahooSymbol: '^NDX',
    exchangeTz: 'America/New_York',
    decimals: 0,
    seriesCode: 30,
    koDistancesPct: INDEX_EQUITY_DISTANCES,
  },
  {
    symbol: 'NVDA',
    name: 'NVIDIA',
    assetClass: 'Equity',
    yahooSymbol: 'NVDA',
    exchangeTz: 'America/New_York',
    decimals: 2,
    seriesCode: 40,
    koDistancesPct: INDEX_EQUITY_DISTANCES,
  },
  {
    symbol: 'SAP',
    name: 'SAP SE',
    assetClass: 'Equity',
    yahooSymbol: 'SAP.DE',
    exchangeTz: 'Europe/Berlin',
    decimals: 2,
    seriesCode: 50,
    koDistancesPct: INDEX_EQUITY_DISTANCES,
  },
  {
    symbol: 'EURUSD',
    name: 'EUR/USD',
    assetClass: 'FX',
    yahooSymbol: 'EURUSD=X',
    exchangeTz: 'UTC',
    decimals: 4,
    seriesCode: 60,
    koDistancesPct: FX_DISTANCES,
  },
];

export const SYMBOL_BY_ID: ReadonlyMap<string, SymbolDef> = new Map(
  SYMBOLS.map((item) => [item.symbol, item]),
);

export const DEFAULT_HISTORY = ['DAX', 'SPX', 'NVDA'] as const;

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function buildKnockouts(symbolDef: SymbolDef, spot: number): KnockoutCert[] {
  if (!Number.isFinite(spot) || spot <= 0) return [];

  const directions: Direction[] = ['short', 'long'];
  const knockouts: KnockoutCert[] = [];

  for (const direction of directions) {
    const dirCode = direction === 'short' ? 1 : 2;
    symbolDef.koDistancesPct.forEach((distPct, idx) => {
      const factor = direction === 'short' ? 1 + distPct / 100 : 1 - distPct / 100;
      const koBarrier = roundTo(spot * factor, symbolDef.decimals);
      const barrierDiff = Math.abs(spot - koBarrier);
      if (barrierDiff <= 0) return;

      const leverage = roundTo(spot / barrierDiff, 1);
      const spreadPct = roundTo(0.26 + idx * 0.22 + (direction === 'short' ? 0.05 : 0), 2);
      const isin = `DE000PK${symbolDef.seriesCode}${dirCode}${String(idx + 1).padStart(2, '0')}`;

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

export function getSpotStats(
  candles: readonly Candle[],
): { spot: number; changePct: number; asOf: string } | null {
  const len = candles.length;
  if (len === 0) return null;

  const last = candles[len - 1];
  const spot = last.close;
  const prev = len >= 2 ? candles[len - 2].close : spot;
  const changePct = prev !== 0 ? ((spot - prev) / prev) * 100 : 0;
  return { spot, changePct, asOf: last.time };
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
