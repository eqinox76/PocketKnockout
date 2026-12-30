import type {
  AssetClass,
  BarrierHorizonKey,
  Candle,
  Direction,
  DirectionBias,
  MarketContext,
  MarketHistory,
  MarketSignalMarker,
  PositionLimitTarget,
  SolvedBarrier,
  StretchBandPoint,
  StretchState,
  TargetPMode,
  TrailingStopMultiple,
  TrailingStopTarget,
  VolState,
} from '../types';

export const TRADING_DAYS_PER_YEAR = 252;
export const STRETCH_Z_THRESHOLD = 1.25;
export const FX_PULLBACK_BASE_Z = 0.6;
export const FX_PULLBACK_TREND_SLOPE = 0.2;
export const FX_PULLBACK_MIN_Z = 0.05;
export const FX_PULLBACK_MAX_Z = 1.0;
export const VOL_ACCEL_EXPANDING = 1.05;
export const VOL_HIGH_PERCENTILE = 80;
export const CALM_TARGET_P = 0.05;
export const TIGHT_TARGET_P = 0.02;
export const SPIKE_TARGET_P = 0.01;

const MIN_CONTEXT_CANDLES = 64;
const EMA_SHORT_DAYS = 20;
const EMA_LONG_DAYS = 50;
const SMA_REGIME_DAYS = 200;
const VOL_RANK_WINDOW = 252;
const BISECTION_ITERATIONS = 40;
const LONG_MIN_FACTOR = 0.01;
const LONG_MAX_FACTOR = 0.999;
const SHORT_MIN_FACTOR = 1.001;
const SHORT_MAX_FACTOR = 5;

export interface SolverHorizonSpec {
  key: BarrierHorizonKey;
  label: '1M' | '1Q';
  horizonDays: 21 | 63;
}

export const SOLVER_HORIZONS: readonly SolverHorizonSpec[] = [
  { key: '1m', label: '1M', horizonDays: 21 },
  { key: '1q', label: '1Q', horizonDays: 63 },
];

export interface KnockoutProbabilityParams {
  spot: number;
  barrier: number;
  direction: Direction;
  sigma: number;
  horizonDays: number;
  financingRate: number;
  drift?: number;
}

export interface SolveBarrierParams {
  spot: number;
  direction: Direction;
  sigma: number;
  horizonDays: number;
  targetP: number;
  financingRate: number;
  drift?: number;
}

function isPositiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function sampleVariance(values: readonly number[]): number {
  const n = values.length;
  if (n < 2) return 0;

  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    sum += values[i];
  }
  const mean = sum / n;

  let sqDiffSum = 0;
  for (let i = 0; i < n; i += 1) {
    const diff = values[i] - mean;
    sqDiffSum += diff * diff;
  }

  return sqDiffSum / (n - 1);
}

interface YzPair {
  o: number;
  u: number;
  h: number;
  l: number;
}

function computeYangZhangFromPairs(
  pairs: readonly YzPair[],
  endExclusive: number,
  windowDays: number,
): { vol: number; gapShare: number } {
  const start = Math.max(0, endExclusive - windowDays);
  const n = endExclusive - start;
  if (n < 2) return { vol: 0, gapShare: 0 };

  let sumO = 0;
  let sumC = 0;
  let rsSum = 0;
  for (let i = start; i < endExclusive; i += 1) {
    const { o, u, h, l } = pairs[i];
    sumO += o;
    sumC += u;
    rsSum += h * (h - u) + l * (l - u);
  }
  const meanO = sumO / n;
  const meanC = sumC / n;

  let sqO = 0;
  let sqC = 0;
  for (let i = start; i < endExclusive; i += 1) {
    const dO = pairs[i].o - meanO;
    const dC = pairs[i].u - meanC;
    sqO += dO * dO;
    sqC += dC * dC;
  }

  const sigmaO2 = sqO / (n - 1);
  const sigmaC2 = sqC / (n - 1);
  const sigmaRs2 = rsSum / n;
  const k = 0.34 / (1.34 + (n + 1) / (n - 1));
  const dailyVar = Math.max(0, sigmaO2 + k * sigmaC2 + (1 - k) * sigmaRs2);
  const gapShare = dailyVar > 0 ? Math.min(1, Math.max(0, sigmaO2 / dailyVar)) : 0;

  return {
    vol: Math.sqrt(dailyVar * TRADING_DAYS_PER_YEAR),
    gapShare,
  };
}

function computeYangZhangStats(
  candles: readonly Candle[],
  windowDays: number,
): { vol: number; gapShare: number } {
  if (candles.length < 3 || windowDays < 2) return { vol: 0, gapShare: 0 };

  const pairs: YzPair[] = [];
  for (let i = 1; i < candles.length; i += 1) {
    const prev = candles[i - 1];
    const curr = candles[i];
    if (
      isPositiveFinite(prev.close) &&
      isPositiveFinite(curr.open) &&
      isPositiveFinite(curr.high) &&
      isPositiveFinite(curr.low) &&
      isPositiveFinite(curr.close)
    ) {
      pairs.push({
        o: Math.log(curr.open / prev.close),
        u: Math.log(curr.close / curr.open),
        h: Math.log(curr.high / curr.open),
        l: Math.log(curr.low / curr.open),
      });
    }
  }

  return computeYangZhangFromPairs(pairs, pairs.length, windowDays);
}

/**
 * Annualized Yang-Zhang volatility estimator on daily OHLC bars.
 */
export function computeYangZhangVol(candles: readonly Candle[], windowDays: number): number {
  return computeYangZhangStats(candles, windowDays).vol;
}

/**
 * Scaled complementary error function erfcx(u) = exp(u^2) * erfc(u) for u >= 0.
 * Abramowitz & Stegun 7.1.26 approximation (max error ~1.5e-7).
 */
function erfcx(u: number): number {
  const absU = Math.max(0, u);
  const t = 1 / (1 + 0.3275911 * absU);
  return (
    t *
    (0.254829592 +
      t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))))
  );
}

export function normalCdf(z: number): number {
  if (!Number.isFinite(z)) {
    return z > 0 ? 1 : z < 0 ? 0 : 0.5;
  }
  const tail = 0.5 * Math.exp(-0.5 * z * z) * erfcx(Math.abs(z) / Math.SQRT2);
  return z >= 0 ? 1 - tail : tail;
}

/**
 * Exact first-passage knock-out touch probability under GBM with financing drift.
 */
export function computeKnockoutProbability({
  spot,
  barrier,
  direction,
  sigma,
  horizonDays,
  financingRate,
  drift = 0,
}: KnockoutProbabilityParams): number {
  if (!isPositiveFinite(spot) || !isPositiveFinite(barrier) || horizonDays <= 0) {
    return 0;
  }

  if (direction === 'long' ? barrier >= spot : barrier <= spot) {
    return 1;
  }

  const tau = horizonDays / TRADING_DAYS_PER_YEAR;
  const x = direction === 'long' ? Math.log(spot / barrier) : Math.log(barrier / spot);
  const nu =
    direction === 'long'
      ? -drift + financingRate + 0.5 * sigma * sigma
      : drift + financingRate - 0.5 * sigma * sigma;

  const s = sigma * Math.sqrt(tau);
  if (!Number.isFinite(s) || s <= 0) {
    return nu * tau >= x ? 1 : 0;
  }

  const z1 = (-x + nu * tau) / s;
  const z2 = (-x - nu * tau) / s;
  const a = (2 * nu * x) / (sigma * sigma);

  const term1 = normalCdf(z1);
  // Use identity a - z2^2 / 2 === -z1^2 / 2 when a > 0 to prevent exp(a) overflow.
  const term2 =
    a <= 0
      ? Math.exp(a) * normalCdf(z2)
      : 0.5 * Math.exp(-0.5 * z1 * z1) * erfcx(-z2 / Math.SQRT2);

  const prob = term1 + term2;
  if (!Number.isFinite(prob)) {
    return nu * tau >= x ? 1 : 0;
  }
  return Math.min(1, Math.max(0, prob));
}

/**
 * Inverts computeKnockoutProbability via bisection to find the barrier for targetP.
 */
export function solveKnockoutBarrier({
  spot,
  direction,
  sigma,
  horizonDays,
  targetP,
  financingRate,
  drift = 0,
}: SolveBarrierParams): number {
  if (!isPositiveFinite(spot)) return 0;

  const evalProb = (barrier: number) =>
    computeKnockoutProbability({
      spot,
      barrier,
      direction,
      sigma,
      horizonDays,
      financingRate,
      drift,
    });

  if (direction === 'long') {
    let lo = spot * LONG_MIN_FACTOR;
    let hi = spot * LONG_MAX_FACTOR;

    if (evalProb(lo) >= targetP) return lo;
    if (evalProb(hi) <= targetP) return hi;

    for (let i = 0; i < BISECTION_ITERATIONS; i += 1) {
      const mid = 0.5 * (lo + hi);
      if (evalProb(mid) > targetP) {
        hi = mid;
      } else {
        lo = mid;
      }
    }
    return lo;
  }

  let lo = spot * SHORT_MIN_FACTOR;
  let hi = spot * SHORT_MAX_FACTOR;

  if (evalProb(hi) >= targetP) return hi;
  if (evalProb(lo) <= targetP) return lo;

  for (let i = 0; i < BISECTION_ITERATIONS; i += 1) {
    const mid = 0.5 * (lo + hi);
    if (evalProb(mid) > targetP) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return hi;
}

function computeLastEma(values: readonly number[], period: number): number | null {
  if (values.length < period || period < 1) return null;
  let sum = 0;
  for (let i = 0; i < period; i += 1) {
    sum += values[i];
  }
  let ema = sum / period;
  const alpha = 2 / (period + 1);
  for (let i = period; i < values.length; i += 1) {
    ema = values[i] * alpha + ema * (1 - alpha);
  }
  return ema;
}

function computeVolPercentile1y(logReturns: readonly number[], windowDays = 21): number {
  const n = logReturns.length;
  if (n < windowDays) return 50;

  const end = n - windowDays;
  const start = Math.max(0, end - (VOL_RANK_WINDOW - 1));
  const series: number[] = [];

  for (let i = start; i <= end; i += 1) {
    series.push(sampleVariance(logReturns.slice(i, i + windowDays)));
  }

  const current = series[series.length - 1];
  let countLt = 0;
  let countEq = 0;
  for (let i = 0; i < series.length; i += 1) {
    if (series[i] < current) countLt += 1;
    else if (series[i] === current) countEq += 1;
  }
  return ((countLt + 0.5 * countEq) / series.length) * 100;
}

function computeDownUpRatio(logReturns: readonly number[], windowDays = 21): number {
  const slice = logReturns.slice(-windowDays);
  const n = slice.length;
  if (n === 0) return 1;

  let downSq = 0;
  let upSq = 0;
  for (let i = 0; i < n; i += 1) {
    const r = slice[i];
    if (r < 0) downSq += r * r;
    else if (r > 0) upSq += r * r;
  }
  if (upSq === 0) return downSq > 0 ? 9.99 : 1;
  return Math.sqrt(downSq / upSq);
}

/**
 * 2-axis EOD & volatility market context (Stretch + Vol/Tail-Risk state).
 */
export function computeMarketContext(
  candles: readonly Candle[],
  assetClass: AssetClass = 'Equity',
): MarketContext | null {
  if (candles.length < MIN_CONTEXT_CANDLES) return null;

  const last = candles[candles.length - 1];
  const spot = last.close;
  if (!isPositiveFinite(spot)) return null;

  const closes: number[] = [];
  const logReturns: number[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    const close = candles[i].close;
    if (!isPositiveFinite(close)) continue;
    if (closes.length > 0) {
      logReturns.push(Math.log(close / closes[closes.length - 1]));
    }
    closes.push(close);
  }
  if (closes.length < MIN_CONTEXT_CANDLES) return null;

  const yzVol5d = computeYangZhangVol(candles, 5);
  const { vol: yzVol1m, gapShare } = computeYangZhangStats(candles, 21);
  const yzVol1q = computeYangZhangVol(candles, 63);
  const yzVol1y = computeYangZhangVol(candles, 252);
  if (!isPositiveFinite(yzVol1m) || !isPositiveFinite(yzVol1q)) return null;

  const volAccel = yzVol5d / yzVol1m;
  const volPct1y = computeVolPercentile1y(logReturns, 21);
  const volState = classifyVolState(volAccel, volPct1y);

  const autoTargetP: 0.05 | 0.02 | 0.01 =
    volState === 'spike'
      ? SPIKE_TARGET_P
      : volState === 'calm'
        ? CALM_TARGET_P
        : TIGHT_TARGET_P;

  const ema20 = computeLastEma(closes, EMA_SHORT_DAYS);
  const ema50 = computeLastEma(closes, EMA_LONG_DAYS);
  if (!ema20 || !ema50 || !isPositiveFinite(ema20) || !isPositiveFinite(ema50)) return null;

  const sqrtYear = Math.sqrt(TRADING_DAYS_PER_YEAR);
  const dailyVol21 = yzVol1m / sqrtYear;
  const dailyVol63 = yzVol1q / sqrtYear;
  const z20 = Math.log(spot / ema20) / (dailyVol21 * EMA_SHORT_NOISE_SCALE);
  const z50 = Math.log(spot / ema50) / (dailyVol63 * EMA_LONG_NOISE_SCALE);
  const stretchHalfWidth = STRETCH_Z_THRESHOLD * dailyVol21 * EMA_SHORT_NOISE_SCALE;
  const stretchLow = ema20 * Math.exp(-stretchHalfWidth);
  const stretchHigh = ema20 * Math.exp(stretchHalfWidth);

  const stretchState: StretchState =
    z20 <= -STRETCH_Z_THRESHOLD ? 'low' : z20 >= STRETCH_Z_THRESHOLD ? 'high' : 'mid';

  const recent63 = closes.slice(-63);
  let max63 = spot;
  for (let i = 0; i < recent63.length; i += 1) {
    if (recent63[i] > max63) max63 = recent63[i];
  }
  const dd63Pct = ((spot - max63) / max63) * 100;

  let sma200: number | null = null;
  let sma200Pct: number | null = null;
  if (closes.length >= SMA_REGIME_DAYS) {
    let sum = 0;
    for (let i = closes.length - SMA_REGIME_DAYS; i < closes.length; i += 1) {
      sum += closes[i];
    }
    sma200 = sum / SMA_REGIME_DAYS;
    sma200Pct = ((spot - sma200) / sma200) * 100;
  }

  const downUpRatio = computeDownUpRatio(logReturns, 21);
  const { longBias, shortBias } = classifyBiases(z20, stretchState, volState, sma200Pct, assetClass);

  return {
    asOf: last.time,
    yzVol5d,
    yzVol1m,
    yzVol1q,
    yzVol1y,
    volAccel,
    volPct1y,
    volState,
    downUpRatio,
    gapShare,
    z20,
    z50,
    ema20,
    stretchLow,
    stretchHigh,
    dd63Pct,
    stretchState,
    sma200,
    sma200Pct,
    autoTargetP,
    shortBias,
    longBias,
  };
}

const EMA_SHORT_NOISE_SCALE = (EMA_SHORT_DAYS - 1) / (2 * Math.sqrt(EMA_SHORT_DAYS));
const EMA_LONG_NOISE_SCALE = (EMA_LONG_DAYS - 1) / (2 * Math.sqrt(EMA_LONG_DAYS));

function classifyVolState(volAccel: number, volPct1y: number): VolState {
  const volExpanding = volAccel > VOL_ACCEL_EXPANDING;
  const volHigh = volPct1y >= VOL_HIGH_PERCENTILE;
  return volExpanding && volHigh
    ? 'spike'
    : volExpanding
      ? 'rising'
      : volHigh
        ? 'easing'
        : 'calm';
}

function classifyFxBiases(
  z20: number,
  stretchState: StretchState,
  volState: VolState,
  sma200Pct: number | null,
): { longBias: DirectionBias; shortBias: DirectionBias } {
  if (volState === 'spike') {
    return { longBias: 'trim', shortBias: 'trim' };
  }

  if (sma200Pct === null || sma200Pct === 0) {
    if (z20 <= -FX_PULLBACK_MAX_Z) {
      return { longBias: 'fav', shortBias: 'trim' };
    }
    if (z20 >= FX_PULLBACK_MAX_Z) {
      return { longBias: 'trim', shortBias: 'fav' };
    }
    return { longBias: 'neut', shortBias: 'neut' };
  }

  const pullbackZ = Math.max(
    FX_PULLBACK_MIN_Z,
    FX_PULLBACK_BASE_Z - FX_PULLBACK_TREND_SLOPE * Math.abs(sma200Pct),
  );

  if (sma200Pct > 0) {
    if (z20 <= -pullbackZ && z20 > -FX_PULLBACK_MAX_Z) {
      return { longBias: 'fav', shortBias: 'trim' };
    }
    if (stretchState === 'high') {
      return { longBias: 'trim', shortBias: 'neut' };
    }
    return { longBias: 'neut', shortBias: 'neut' };
  }

  if (z20 >= pullbackZ && z20 < FX_PULLBACK_MAX_Z) {
    return { longBias: 'trim', shortBias: 'fav' };
  }
  if (stretchState === 'low') {
    return { longBias: 'neut', shortBias: 'trim' };
  }
  return { longBias: 'neut', shortBias: 'neut' };
}

function classifyBiases(
  z20: number,
  stretchState: StretchState,
  volState: VolState,
  sma200Pct: number | null,
  assetClass: AssetClass = 'Equity',
): { longBias: DirectionBias; shortBias: DirectionBias } {
  if (assetClass === 'FX') {
    return classifyFxBiases(z20, stretchState, volState, sma200Pct);
  }

  const longBias: DirectionBias =
    stretchState === 'high' || volState === 'spike'
      ? 'trim'
      : stretchState === 'low'
        ? 'fav'
        : 'neut';

  const shortBias: DirectionBias =
    (stretchState === 'low' && volState !== 'spike') || volState === 'easing'
      ? 'trim'
      : stretchState === 'high' && (volState !== 'calm' || (sma200Pct !== null && sma200Pct < 0))
        ? 'fav'
        : 'neut';

  return { longBias, shortBias };
}

/**
 * Computes rolling z20 = ±1.25 stretch envelope and historical FAV signal markers
 * in a single fast pass over daily candles.
 */
export function computeMarketHistory(
  candles: readonly Candle[],
  assetClass: AssetClass = 'Equity',
): MarketHistory {
  if (candles.length < MIN_CONTEXT_CANDLES) {
    return { markers: [], stretchBands: [] };
  }

  const validCandles: Candle[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    if (
      isPositiveFinite(c.open) &&
      isPositiveFinite(c.high) &&
      isPositiveFinite(c.low) &&
      isPositiveFinite(c.close)
    ) {
      validCandles.push(c);
    }
  }
  const n = validCandles.length;
  if (n < MIN_CONTEXT_CANDLES) {
    return { markers: [], stretchBands: [] };
  }

  const pairs = new Array<YzPair>(n - 1);
  const logReturns = new Array<number>(n - 1);
  for (let i = 1; i < n; i += 1) {
    const prev = validCandles[i - 1];
    const curr = validCandles[i];
    pairs[i - 1] = {
      o: Math.log(curr.open / prev.close),
      u: Math.log(curr.close / curr.open),
      h: Math.log(curr.high / curr.open),
      l: Math.log(curr.low / curr.open),
    };
    logReturns[i - 1] = Math.log(curr.close / prev.close);
  }

  // Rolling 21-day close-to-close return variance for 1Y percentile rank
  const volWin = 21;
  const var21 = new Array<number>(n - 1).fill(0);
  for (let rEnd = volWin; rEnd <= logReturns.length; rEnd += 1) {
    let sum = 0;
    for (let j = rEnd - volWin; j < rEnd; j += 1) sum += logReturns[j];
    const mean = sum / volWin;
    let sq = 0;
    for (let j = rEnd - volWin; j < rEnd; j += 1) {
      const d = logReturns[j] - mean;
      sq += d * d;
    }
    var21[rEnd - 1] = sq / (volWin - 1);
  }

  const markers: MarketSignalMarker[] = [];
  const stretchBands: StretchBandPoint[] = [];
  const sqrtYear = Math.sqrt(TRADING_DAYS_PER_YEAR);
  const alpha20 = 2 / (EMA_SHORT_DAYS + 1);

  let ema20 = 0;
  let sma200Sum = 0;

  for (let i = 0; i < n; i += 1) {
    const close = validCandles[i].close;
    sma200Sum += close;
    if (i >= SMA_REGIME_DAYS) {
      sma200Sum -= validCandles[i - SMA_REGIME_DAYS].close;
    }

    if (i < EMA_SHORT_DAYS - 1) {
      ema20 += close;
      continue;
    }
    if (i === EMA_SHORT_DAYS - 1) {
      ema20 = (ema20 + close) / EMA_SHORT_DAYS;
    } else {
      ema20 = close * alpha20 + ema20 * (1 - alpha20);
    }

    if (i < MIN_CONTEXT_CANDLES - 1) continue;

    const yzVol5d = computeYangZhangFromPairs(pairs, i, 5).vol;
    const yzVol1m = computeYangZhangFromPairs(pairs, i, 21).vol;
    if (!isPositiveFinite(yzVol1m)) continue;

    const halfWidth = STRETCH_Z_THRESHOLD * (yzVol1m / sqrtYear) * EMA_SHORT_NOISE_SCALE;
    const lowBand = ema20 * Math.exp(-halfWidth);
    const highBand = ema20 * Math.exp(halfWidth);
    const time = validCandles[i].time;
    stretchBands.push({ time, low: lowBand, high: highBand });

    // Compute 1Y percentile of current 21d variance
    const rIdx = i - 1;
    const rankStart = Math.max(volWin - 1, rIdx - (VOL_RANK_WINDOW - 1));
    const currentVar = var21[rIdx];
    let countLt = 0;
    let countEq = 0;
    const rankCount = rIdx - rankStart + 1;
    for (let j = rankStart; j <= rIdx; j += 1) {
      if (var21[j] < currentVar) countLt += 1;
      else if (var21[j] === currentVar) countEq += 1;
    }
    const volPct1y = ((countLt + 0.5 * countEq) / rankCount) * 100;
    const volState = classifyVolState(yzVol5d / yzVol1m, volPct1y);

    const z20 = Math.log(close / ema20) / ((yzVol1m / sqrtYear) * EMA_SHORT_NOISE_SCALE);
    const stretchState: StretchState =
      z20 <= -STRETCH_Z_THRESHOLD ? 'low' : z20 >= STRETCH_Z_THRESHOLD ? 'high' : 'mid';
    const sma200Pct =
      i >= SMA_REGIME_DAYS - 1
        ? ((close - sma200Sum / SMA_REGIME_DAYS) / (sma200Sum / SMA_REGIME_DAYS)) * 100
        : null;

    const { longBias, shortBias } = classifyBiases(
      z20,
      stretchState,
      volState,
      sma200Pct,
      assetClass,
    );
    if (longBias === 'fav') {
      markers.push({ time, direction: 'long' });
    } else if (shortBias === 'fav') {
      markers.push({ time, direction: 'short' });
    }
  }

  return { markers, stretchBands };
}

export function resolveEffectiveTargetP(
  ctx: MarketContext,
  targetPMode: TargetPMode,
): number {
  return targetPMode === 'auto' ? ctx.autoTargetP : targetPMode;
}

export function solveDirectionBarriers(
  spot: number,
  ctx: MarketContext,
  direction: Direction,
  targetP: number,
  financingRate: number,
): SolvedBarrier[] {
  if (!isPositiveFinite(spot)) return [];

  const sign = direction === 'long' ? 1 : -1;
  return SOLVER_HORIZONS.map((horizon) => {
    const horizonVol = horizon.key === '1m' ? ctx.yzVol1m : ctx.yzVol1q;
    const sigma = Math.max(ctx.yzVol1m, horizonVol);
    const barrier = solveKnockoutBarrier({
      spot,
      direction,
      sigma,
      horizonDays: horizon.horizonDays,
      targetP,
      financingRate,
    });
    const terminalBarrier =
      barrier * Math.exp(sign * financingRate * (horizon.horizonDays / TRADING_DAYS_PER_YEAR));

    return {
      key: horizon.key,
      label: horizon.label,
      horizonDays: horizon.horizonDays,
      direction,
      sigma,
      targetP,
      financingRate,
      barrier,
      barrierPct: ((barrier - spot) / spot) * 100,
      terminalBarrier,
    };
  });
}

export interface PositionLimitTargetsParams {
  spot: number;
  ctx: Pick<MarketContext, 'ema20' | 'stretchLow' | 'stretchHigh'>;
  direction: Direction;
  koBarrier: number;
  bid: number | null;
  buyPrice: number;
  size: number;
}

export function computePositionLimitTargets(
  params: PositionLimitTargetsParams,
): PositionLimitTarget[] {
  const { spot, ctx, direction, koBarrier, bid, buyPrice, size } = params;
  if (!isPositiveFinite(spot)) return [];

  const intrinsic0 = direction === 'long' ? spot - koBarrier : koBarrier - spot;
  const effRatio =
    bid !== null && isPositiveFinite(bid) && isPositiveFinite(intrinsic0)
      ? bid / intrinsic0
      : null;

  const presets = [
    { key: 'mean' as const, label: 'Mean' as const, underlyingPrice: ctx.ema20 },
    {
      key: 'trim' as const,
      label: 'Trim' as const,
      underlyingPrice: direction === 'long' ? ctx.stretchHigh : ctx.stretchLow,
    },
  ];

  const targets: PositionLimitTarget[] = [];
  for (const { key, label, underlyingPrice } of presets) {
    if (!isPositiveFinite(underlyingPrice)) continue;

    const underlyingPct = ((underlyingPrice - spot) / spot) * 100;
    const isAhead = direction === 'long' ? underlyingPrice > spot : underlyingPrice < spot;

    if (effRatio !== null) {
      const intrinsicTarget =
        direction === 'long' ? underlyingPrice - koBarrier : koBarrier - underlyingPrice;
      const certPrice = Math.max(0, effRatio * intrinsicTarget);
      const pnlEur = (certPrice - buyPrice) * size;
      const pnlPct = isPositiveFinite(buyPrice) ? ((certPrice - buyPrice) / buyPrice) * 100 : null;
      targets.push({ key, label, underlyingPrice, underlyingPct, certPrice, pnlEur, pnlPct, isAhead });
    } else {
      targets.push({
        key,
        label,
        underlyingPrice,
        underlyingPct,
        certPrice: null,
        pnlEur: null,
        pnlPct: null,
        isAhead,
      });
    }
  }

  return targets;
}

export const ATR_PERIOD = 14;
export const TRAILING_STOP_MULTIPLES: readonly TrailingStopMultiple[] = [1, 1.5];

/**
 * Wilder-smoothed Average True Range over ATR_PERIOD (14) daily OHLC bars.
 */
export function computeAtr14(candles: readonly Candle[]): number | null {
  const valid: Candle[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    if (isPositiveFinite(c.high) && isPositiveFinite(c.low) && isPositiveFinite(c.close)) {
      valid.push(c);
    }
  }
  if (valid.length < ATR_PERIOD + 1) return null;

  let trSum = 0;
  for (let i = 1; i <= ATR_PERIOD; i += 1) {
    const prev = valid[i - 1];
    const curr = valid[i];
    trSum += Math.max(
      curr.high - curr.low,
      Math.abs(curr.high - prev.close),
      Math.abs(curr.low - prev.close),
    );
  }
  let atr = trSum / ATR_PERIOD;

  for (let i = ATR_PERIOD + 1; i < valid.length; i += 1) {
    const prev = valid[i - 1];
    const curr = valid[i];
    const tr = Math.max(
      curr.high - curr.low,
      Math.abs(curr.high - prev.close),
      Math.abs(curr.low - prev.close),
    );
    atr = (atr * (ATR_PERIOD - 1) + tr) / ATR_PERIOD;
  }

  return isPositiveFinite(atr) ? atr : null;
}

export interface TrailingStopTargetsParams {
  candles: readonly Candle[];
  buyDate: string;
  spot: number;
  direction: Direction;
  koBarrier: number;
  bid: number | null;
  buyPrice: number;
  size: number;
}

export function computeTrailingStopTargets(
  params: TrailingStopTargetsParams,
): TrailingStopTarget[] {
  const { candles, buyDate, spot, direction, koBarrier, bid, buyPrice, size } = params;
  if (!isPositiveFinite(spot)) return [];

  const atr = computeAtr14(candles);
  if (atr === null) return [];

  let anchor = direction === 'long' ? -Infinity : Infinity;
  let matched = false;
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    if (c.time < buyDate || !isPositiveFinite(c.high) || !isPositiveFinite(c.low)) continue;
    matched = true;
    if (direction === 'long') {
      if (c.high > anchor) anchor = c.high;
    } else if (c.low < anchor) {
      anchor = c.low;
    }
  }
  if (!matched) anchor = spot;

  const intrinsic0 = direction === 'long' ? spot - koBarrier : koBarrier - spot;
  const effRatio =
    bid !== null && isPositiveFinite(bid) && isPositiveFinite(intrinsic0)
      ? bid / intrinsic0
      : null;

  const targets: TrailingStopTarget[] = [];
  for (const multiple of TRAILING_STOP_MULTIPLES) {
    const underlyingPrice =
      direction === 'long' ? anchor - multiple * atr : anchor + multiple * atr;
    if (!isPositiveFinite(underlyingPrice)) continue;

    const underlyingPct = ((underlyingPrice - spot) / spot) * 100;
    const beyondKo =
      direction === 'long' ? underlyingPrice <= koBarrier : underlyingPrice >= koBarrier;
    const label = (multiple === 1 ? '1× ATR' : '1.5× ATR') as TrailingStopTarget['label'];

    if (!beyondKo && effRatio !== null) {
      const intrinsicTarget =
        direction === 'long' ? underlyingPrice - koBarrier : koBarrier - underlyingPrice;
      const certPrice = Math.max(0, effRatio * intrinsicTarget);
      const pnlEur = (certPrice - buyPrice) * size;
      const pnlPct = isPositiveFinite(buyPrice) ? ((certPrice - buyPrice) / buyPrice) * 100 : null;
      targets.push({
        multiple,
        label,
        underlyingPrice,
        underlyingPct,
        certPrice,
        pnlEur,
        pnlPct,
        beyondKo,
      });
    } else {
      targets.push({
        multiple,
        label,
        underlyingPrice,
        underlyingPct,
        certPrice: null,
        pnlEur: null,
        pnlPct: null,
        beyondKo,
      });
    }
  }

  return targets;
}

/**
 * Current leverage (gearing) of a KO certificate at the given underlying spot price.
 */
export function computeCurrentLeverage(
  spot: number,
  koBarrier: number,
  direction: Direction,
): number | null {
  if (!isPositiveFinite(spot) || !isPositiveFinite(koBarrier)) return null;
  const distance = direction === 'long' ? spot - koBarrier : koBarrier - spot;
  return isPositiveFinite(distance) ? spot / distance : null;
}
