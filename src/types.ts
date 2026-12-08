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

export interface Underlying {
  symbol: string;
  name: string;
  assetClass: AssetClass;
  decimals: number;
  candles: Candle[];
  knockouts: KnockoutCert[];
}
