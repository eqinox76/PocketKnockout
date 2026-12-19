export type AssetClass = 'Index' | 'Equity' | 'FX';

export type Direction = 'long' | 'short';

export interface Candle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface KnockoutCert {
  isin: string;
  direction: Direction;
  leverage: number;
  koBarrier: number;
  spreadPct: number;
}

export interface SymbolDef {
  symbol: string;
  name: string;
  assetClass: AssetClass;
  yahooSymbol: string;
  exchangeTz: string;
  decimals: number;
  seriesCode: number;
  koDistancesPct: readonly number[];
}

export interface CachedEod {
  candles: Candle[];
  eodThrough: string;
  fetchedAt: number;
}

export type VolatilityWindowKey = '1y' | '1q' | '1m';

export interface VolatilityBand {
  key: VolatilityWindowKey;
  label: '1Y' | '1Q' | '1M';
  horizonDays: number;
  sampleReturns: number;
  annualizedVol: number;
  lower: number;
  upper: number;
  lowerPct: number;
  upperPct: number;
}

export interface FanPoint {
  time: string;
  p05: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
}

export interface CachedFan {
  asOf: string;
  sourceCount: number;
  horizonDays: number;
  runs: number;
  blockSize: number;
  points: FanPoint[];
}
