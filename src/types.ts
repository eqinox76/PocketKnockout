export type AssetClass = 'Index' | 'Equity' | 'FX';

export type TrackerRegion = 'world' | 'europe';

export type Direction = 'long' | 'short';

export interface Candle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type IssuerId = 'HSBC' | 'SG' | 'UBS' | 'VON';

export interface SymbolIssuerIds {
  hsbc?: string;
  sg?: number;
  ubs?: number;
  vontobel?: number;
}

export interface KnockoutCert {
  isin: string;
  issuer: IssuerId;
  bandKey: BarrierHorizonKey;
  direction: Direction;
  leverage: number;
  koBarrier: number;
  bid: number;
  ask: number;
  spreadPct: number;
}

export interface SymbolDef {
  symbol: string;
  name: string;
  assetClass: AssetClass;
  yahooSymbol: string;
  exchangeTz: string;
  decimals: number;
  issuers: SymbolIssuerIds;
}

export interface CachedEod {
  candles: Candle[];
  eodThrough: string;
  fetchedAt: number;
  trailingNullDate?: string;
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

export type BarrierHorizonKey = '1m' | '1q';

export type StretchState = 'low' | 'mid' | 'high';

export type VolState = 'calm' | 'easing' | 'rising' | 'spike';

export type DirectionBias = 'fav' | 'neut' | 'trim';

export interface MarketContext {
  asOf: string;
  yzVol5d: number;
  yzVol1m: number;
  yzVol1q: number;
  yzVol1y: number;
  volAccel: number;
  volPct1y: number;
  volState: VolState;
  downUpRatio: number;
  gapShare: number;
  z20: number;
  z50: number;
  ema20: number;
  stretchLow: number;
  stretchHigh: number;
  dd63Pct: number;
  stretchState: StretchState;
  sma200: number | null;
  sma200Pct: number | null;
  autoTargetP: 0.05 | 0.02 | 0.01;
  shortBias: DirectionBias;
  longBias: DirectionBias;
}

export interface MarketSignalMarker {
  time: string;
  direction: Direction;
}

export interface StretchBandPoint {
  time: string;
  low: number;
  high: number;
}

export interface MarketHistory {
  markers: MarketSignalMarker[];
  stretchBands: StretchBandPoint[];
}

export interface SolvedBarrier {
  key: BarrierHorizonKey;
  label: '1M' | '1Q';
  horizonDays: 21 | 63;
  direction: Direction;
  sigma: number;
  targetP: number;
  financingRate: number;
  barrier: number;
  barrierPct: number;
  terminalBarrier: number;
}

export type TargetPMode = 'auto' | 0.05 | 0.02 | 0.01;

export type FinancingRatePreset = 0 | 0.045 | 0.07;

export interface SolverSettings {
  targetPMode: TargetPMode;
  financingRate: FinancingRatePreset;
}

export interface CachedSolvedKnockouts {
  asOf: string;
  paramsKey: string;
  fetchedAt: number;
  certs: KnockoutCert[];
}

export interface KoPosition {
  id: string;
  isin: string;
  buyDate: string;
  buyPrice: number;
  size: number;
}

export interface PositionCertInfo {
  isin: string;
  issuer: IssuerId;
  direction: Direction;
  leverage: number;
  koBarrier: number;
  bid: number | null;
  ask: number | null;
  spreadPct: number | null;
  asOf: string;
  fetchedAt: number;
}

export type PositionLimitPresetKey = 'mean' | 'trim';

export interface PositionLimitTarget {
  key: PositionLimitPresetKey;
  label: 'Mean' | 'Trim';
  underlyingPrice: number;
  underlyingPct: number;
  certPrice: number | null;
  pnlEur: number | null;
  pnlPct: number | null;
  isAhead: boolean;
}

export type TrailingStopMultiple = 1 | 1.5;

export interface TrailingStopTarget {
  multiple: TrailingStopMultiple;
  label: '1× ATR' | '1.5× ATR';
  underlyingPrice: number;
  underlyingPct: number;
  certPrice: number | null;
  pnlEur: number | null;
  pnlPct: number | null;
  beyondKo: boolean;
}
