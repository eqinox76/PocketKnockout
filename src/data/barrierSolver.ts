import type {
  BarrierHorizonKey,
  Candle,
  Direction,
  DirectionGate,
  RegimeGate,
  RegimeVerdict,
  SolvedBarrier,
  TargetPMode,
  VolRegimeState,
} from '../types';

export const TRADING_DAYS_PER_YEAR = 252;
export const VOL_RATIO_TIGHTEN = 1.1;
export const VOL_RATIO_CUTOFF = 1.25;
export const TSMOM_DEADBAND = 0.25;
export const CALM_TARGET_P = 0.05;
export const TIGHT_TARGET_P = 0.02;

const TSMOM_SHORT_DAYS = 126;
const TSMOM_LONG_DAYS = 252;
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

/**
 * Annualized Yang-Zhang volatility estimator on daily OHLC bars.
 */
export function computeYangZhangVol(candles: readonly Candle[], windowDays: number): number {
  if (candles.length < 3 || windowDays < 2) return 0;

  const pairs: { o: number; u: number; h: number; l: number }[] = [];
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

  const slice = pairs.slice(-windowDays);
  const n = slice.length;
  if (n < 2) return 0;

  const overnightReturns = new Array<number>(n);
  const openToCloseReturns = new Array<number>(n);
  let rsSum = 0;

  for (let i = 0; i < n; i += 1) {
    const { o, u, h, l } = slice[i];
    overnightReturns[i] = o;
    openToCloseReturns[i] = u;
    rsSum += h * (h - u) + l * (l - u);
  }

  const sigmaO2 = sampleVariance(overnightReturns);
  const sigmaC2 = sampleVariance(openToCloseReturns);
  const sigmaRs2 = rsSum / n;
  const k = 0.34 / (1.34 + (n + 1) / (n - 1));
  const dailyVar = Math.max(0, sigmaO2 + k * sigmaC2 + (1 - k) * sigmaRs2);

  return Math.sqrt(dailyVar * TRADING_DAYS_PER_YEAR);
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

function buildDirectionGate(
  direction: Direction,
  trendDirection: Direction | null,
  volState: VolRegimeState,
  autoTargetP: number | null,
): DirectionGate {
  if (volState === 'spike' || autoTargetP === null) {
    return { direction, status: 'blocked', targetP: null, reason: 'vol_spike' };
  }
  if (trendDirection === null) {
    return { direction, status: 'blocked', targetP: null, reason: 'weak_trend' };
  }
  if (trendDirection !== direction) {
    return { direction, status: 'blocked', targetP: null, reason: 'counter_trend' };
  }
  return {
    direction,
    status: volState === 'calm' ? 'go' : 'tight',
    targetP: autoTargetP,
    reason: null,
  };
}

/**
 * Method 3 trend & volatility regime entry gate.
 */
export function computeRegimeGate(candles: readonly Candle[]): RegimeGate | null {
  if (candles.length < TSMOM_SHORT_DAYS + 1) return null;

  const last = candles[candles.length - 1];
  const spot = last.close;
  if (!isPositiveFinite(spot)) return null;

  const yzVol1m = computeYangZhangVol(candles, 21);
  const yzVol1q = computeYangZhangVol(candles, 63);
  const yzVol1y = computeYangZhangVol(candles, 252);
  if (!isPositiveFinite(yzVol1y)) return null;

  const volRatio = yzVol1m / yzVol1y;
  const volState: VolRegimeState =
    volRatio > VOL_RATIO_CUTOFF
      ? 'spike'
      : volRatio > VOL_RATIO_TIGHTEN
        ? 'rising'
        : 'calm';
  const autoTargetP =
    volState === 'calm' ? CALM_TARGET_P : volState === 'rising' ? TIGHT_TARGET_P : null;

  const shortRef = candles[candles.length - 1 - TSMOM_SHORT_DAYS].close;
  const longLookback =
    candles.length > TSMOM_LONG_DAYS ? TSMOM_LONG_DAYS : candles.length - 1;
  const longRef = candles[candles.length - 1 - longLookback].close;
  if (!isPositiveFinite(shortRef) || !isPositiveFinite(longRef)) return null;

  const tsmomShort =
    Math.log(spot / shortRef) / (yzVol1y * Math.sqrt(TSMOM_SHORT_DAYS / TRADING_DAYS_PER_YEAR));
  const tsmomLong =
    Math.log(spot / longRef) / (yzVol1y * Math.sqrt(longLookback / TRADING_DAYS_PER_YEAR));
  const tsmom = 0.5 * (tsmomShort + tsmomLong);

  const trendDirection: Direction | null =
    tsmom > TSMOM_DEADBAND ? 'long' : tsmom < -TSMOM_DEADBAND ? 'short' : null;

  const short = buildDirectionGate('short', trendDirection, volState, autoTargetP);
  const long = buildDirectionGate('long', trendDirection, volState, autoTargetP);

  let verdict: RegimeVerdict;
  if (volState === 'spike') {
    verdict = 'no-go-vol';
  } else if (trendDirection === 'long') {
    verdict = volState === 'calm' ? 'go-long' : 'tight-long';
  } else if (trendDirection === 'short') {
    verdict = volState === 'calm' ? 'go-short' : 'tight-short';
  } else {
    verdict = 'no-go-trend';
  }

  return {
    asOf: last.time,
    yzVol1m,
    yzVol1q,
    yzVol1y,
    volRatio,
    volState,
    tsmom,
    trendDirection,
    autoTargetP,
    verdict,
    short,
    long,
  };
}

export function resolveEffectiveTargetP(
  gate: RegimeGate | null,
  direction: Direction,
  targetPMode: TargetPMode,
  allowOverride: boolean,
): number | null {
  if (!gate) return null;

  const dirGate = direction === 'long' ? gate.long : gate.short;
  if (targetPMode !== 'auto') {
    return dirGate.status !== 'blocked' || allowOverride ? targetPMode : null;
  }
  if (dirGate.targetP !== null) {
    return dirGate.targetP;
  }
  if (allowOverride) {
    return gate.volState === 'calm' ? CALM_TARGET_P : TIGHT_TARGET_P;
  }
  return null;
}

export function solveDirectionBarriers(
  spot: number,
  gate: RegimeGate,
  direction: Direction,
  targetP: number,
  financingRate: number,
): SolvedBarrier[] {
  if (!isPositiveFinite(spot)) return [];

  const sign = direction === 'long' ? 1 : -1;
  return SOLVER_HORIZONS.map((horizon) => {
    const horizonVol = horizon.key === '1m' ? gate.yzVol1m : gate.yzVol1q;
    const sigma = Math.max(gate.yzVol1m, horizonVol);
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
