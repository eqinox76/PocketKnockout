import type { Candle, VolatilityBand, VolatilityWindowKey } from '../types';

const SIGMA_MULTIPLIER = 2;
const TRADING_DAYS_PER_YEAR = 252;
const INFLATION_DRIFT_PA = 0.02;

interface VolatilityWindowSpec {
  key: VolatilityWindowKey;
  label: '1Y' | '1Q' | '1M';
  horizonDays: number;
}

const VOLATILITY_WINDOWS: readonly VolatilityWindowSpec[] = [
  { key: '1y', label: '1Y', horizonDays: 252 },
  { key: '1q', label: '1Q', horizonDays: 63 },
  { key: '1m', label: '1M', horizonDays: 21 },
];

function sampleStdDev(values: readonly number[]): number {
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

  return Math.sqrt(sqDiffSum / (n - 1));
}

export function computeVolatilityBands(candles: readonly Candle[]): VolatilityBand[] {
  if (candles.length < 3) return [];

  const spot = candles[candles.length - 1].close;
  if (!Number.isFinite(spot) || spot <= 0) return [];

  const logReturns: number[] = [];
  for (let i = 1; i < candles.length; i += 1) {
    const prev = candles[i - 1].close;
    const curr = candles[i].close;
    if (Number.isFinite(prev) && Number.isFinite(curr) && prev > 0 && curr > 0) {
      logReturns.push(Math.log(curr / prev));
    }
  }

  const bands: VolatilityBand[] = [];
  const sqrtYear = Math.sqrt(TRADING_DAYS_PER_YEAR);
  const annualLogDrift = Math.log(1 + INFLATION_DRIFT_PA);

  for (const spec of VOLATILITY_WINDOWS) {
    const windowReturns = logReturns.slice(-spec.horizonDays);
    if (windowReturns.length < 2) continue;

    const dailyVol = sampleStdDev(windowReturns);
    const annualizedVol = dailyVol * sqrtYear;
    const horizonMove = SIGMA_MULTIPLIER * dailyVol * Math.sqrt(spec.horizonDays);
    const horizonDrift = annualLogDrift * (spec.horizonDays / TRADING_DAYS_PER_YEAR);
    const lowerLog = horizonDrift - horizonMove;
    const upperLog = horizonDrift + horizonMove;

    bands.push({
      key: spec.key,
      label: spec.label,
      horizonDays: spec.horizonDays,
      sampleReturns: windowReturns.length,
      annualizedVol,
      lower: spot * Math.exp(lowerLog),
      upper: spot * Math.exp(upperLog),
      lowerPct: (Math.exp(lowerLog) - 1) * 100,
      upperPct: (Math.exp(upperLog) - 1) * 100,
    });
  }

  return bands;
}
