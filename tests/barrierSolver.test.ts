import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeKnockoutProbability,
  computeRegimeGate,
  computeYangZhangVol,
  normalCdf,
  resolveEffectiveTargetP,
  solveDirectionBarriers,
  solveKnockoutBarrier,
  TRADING_DAYS_PER_YEAR,
} from '../src/data/barrierSolver.ts';
import type { Candle } from '../src/types.ts';

function makeDate(index: number): string {
  const d = new Date(Date.UTC(2025, 0, 1 + index));
  return d.toISOString().slice(0, 10);
}

function makeCloseOnlyCandles(startClose: number, logReturns: readonly number[]): Candle[] {
  const candles: Candle[] = [
    { time: makeDate(0), open: startClose, high: startClose, low: startClose, close: startClose },
  ];
  let close = startClose;
  for (let i = 0; i < logReturns.length; i += 1) {
    close *= Math.exp(logReturns[i]);
    candles.push({
      time: makeDate(i + 1),
      open: close,
      high: close,
      low: close,
      close,
    });
  }
  return candles;
}

function makeRegimeCandles(
  count: number,
  dailyDrift: number,
  baseAmp: number,
  recentVolMultiplier: number,
  recentDays = 21,
): Candle[] {
  const candles: Candle[] = [];
  let price = 100;
  for (let i = 0; i < count; i += 1) {
    const isRecent = i >= count - recentDays;
    const amp = isRecent ? baseAmp * recentVolMultiplier : baseAmp;
    const open = price;
    const close = price * Math.exp(dailyDrift + (i % 2 === 0 ? amp * 0.25 : -amp * 0.25));
    const high = Math.max(open, close) * Math.exp(amp);
    const low = Math.min(open, close) * Math.exp(-amp);
    candles.push({
      time: makeDate(i),
      open,
      high,
      low,
      close,
    });
    price = close;
  }
  return candles;
}

test('computeYangZhangVol matches close-to-close on close-only bars and reflects intraday range', () => {
  const r = 0.01;
  const returns = Array.from({ length: 64 }, (_, i) => (i % 2 === 0 ? r : -r));
  const closeOnly = makeCloseOnlyCandles(100, returns);

  const yzCloseOnly = computeYangZhangVol(closeOnly, 63);
  // Sample std dev of the last 63 alternating returns
  const window = returns.slice(-63);
  const mean = window.reduce((acc, v) => acc + v, 0) / window.length;
  const varC = window.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (window.length - 1);
  const expectedAnn = Math.sqrt(varC * TRADING_DAYS_PER_YEAR);
  assert.ok(Math.abs(yzCloseOnly - expectedAnn) < 1e-12);

  // Adding intraday wicks increases YZ vol above close-to-close
  const withWicks = closeOnly.map((c) => ({
    ...c,
    high: c.high * 1.015,
    low: c.low * 0.985,
  }));
  assert.ok(computeYangZhangVol(withWicks, 63) > yzCloseOnly);

  // Flat and short arrays return 0 safely
  const flat = Array.from({ length: 30 }, (_, i) => ({
    time: makeDate(i),
    open: 100,
    high: 100,
    low: 100,
    close: 100,
  }));
  assert.equal(computeYangZhangVol(flat, 21), 0);
  assert.equal(computeYangZhangVol(flat.slice(0, 2), 21), 0);
});

test('computeKnockoutProbability matches reflection principle, respects monotonicity, and avoids overflow', () => {
  const spot = 5000;
  const barrierLong = 4500;
  const sigma = 0.2;
  const horizonDays = 21;
  const tau = horizonDays / TRADING_DAYS_PER_YEAR;
  const x = Math.log(spot / barrierLong);

  // Zero effective drift (nu = 0 => drift = +0.5*sigma^2, financingRate = 0 for Long)
  const zeroDriftProb = computeKnockoutProbability({
    spot,
    barrier: barrierLong,
    direction: 'long',
    sigma,
    horizonDays,
    financingRate: 0,
    drift: 0.5 * sigma * sigma,
  });
  const reflection = 2 * normalCdf(-x / (sigma * Math.sqrt(tau)));
  assert.ok(Math.abs(zeroDriftProb - reflection) < 1e-6);

  // Monotonicity for Long (higher barrier -> higher KO probability)
  const pLow = computeKnockoutProbability({
    spot,
    barrier: 4200,
    direction: 'long',
    sigma,
    horizonDays,
    financingRate: 0.045,
  });
  const pHigh = computeKnockoutProbability({
    spot,
    barrier: 4700,
    direction: 'long',
    sigma,
    horizonDays,
    financingRate: 0.045,
  });
  assert.ok(pHigh > pLow);

  // Monotonicity for Short (lower barrier -> higher KO probability)
  const pShortNear = computeKnockoutProbability({
    spot,
    barrier: 5300,
    direction: 'short',
    sigma,
    horizonDays,
    financingRate: 0.045,
  });
  const pShortFar = computeKnockoutProbability({
    spot,
    barrier: 5800,
    direction: 'short',
    sigma,
    horizonDays,
    financingRate: 0.045,
  });
  assert.ok(pShortNear > pShortFar);

  // Higher financing rate increases KO probability for both Long and Short
  const pLongFin0 = computeKnockoutProbability({
    spot,
    barrier: 4600,
    direction: 'long',
    sigma,
    horizonDays: 63,
    financingRate: 0,
  });
  const pLongFin7 = computeKnockoutProbability({
    spot,
    barrier: 4600,
    direction: 'long',
    sigma,
    horizonDays: 63,
    financingRate: 0.07,
  });
  assert.ok(pLongFin7 > pLongFin0);

  const pShortFin0 = computeKnockoutProbability({
    spot,
    barrier: 5400,
    direction: 'short',
    sigma,
    horizonDays: 63,
    financingRate: 0,
  });
  const pShortFin7 = computeKnockoutProbability({
    spot,
    barrier: 5400,
    direction: 'short',
    sigma,
    horizonDays: 63,
    financingRate: 0.07,
  });
  assert.ok(pShortFin7 > pShortFin0);

  // Extreme low vol / large distance where naive exp(2*nu*x/sigma^2) would overflow to Infinity
  const extremeProb = computeKnockoutProbability({
    spot: 100,
    barrier: 20,
    direction: 'long',
    sigma: 0.01,
    horizonDays: 252,
    financingRate: 0.1,
  });
  assert.ok(Number.isFinite(extremeProb));
  assert.ok(extremeProb >= 0 && extremeProb <= 1);
  assert.equal(
    computeKnockoutProbability({
      spot: 100,
      barrier: 100,
      direction: 'long',
      sigma: 0.2,
      horizonDays: 21,
      financingRate: 0.045,
    }),
    1,
  );
  assert.equal(
    computeKnockoutProbability({
      spot: 100,
      barrier: 100,
      direction: 'short',
      sigma: 0.2,
      horizonDays: 21,
      financingRate: 0.045,
    }),
    1,
  );
});

test('solveKnockoutBarrier inverts computeKnockoutProbability accurately across regimes', () => {
  const spot = 20000;
  const sigma = 0.22;

  for (const direction of ['long', 'short'] as const) {
    for (const horizonDays of [21, 63] as const) {
      for (const financingRate of [0, 0.045, 0.07]) {
        const targetP = 0.05;
        const barrier = solveKnockoutBarrier({
          spot,
          direction,
          sigma,
          horizonDays,
          targetP,
          financingRate,
        });
        const actualP = computeKnockoutProbability({
          spot,
          barrier,
          direction,
          sigma,
          horizonDays,
          financingRate,
        });
        assert.ok(Math.abs(actualP - targetP) < 1e-5, `Expected ~${targetP}, got ${actualP}`);
        if (direction === 'long') {
          assert.ok(barrier < spot);
        } else {
          assert.ok(barrier > spot);
        }
      }
    }
  }

  // Higher financing rate pushes Long barrier lower and Short barrier higher
  const longFin0 = solveKnockoutBarrier({
    spot,
    direction: 'long',
    sigma,
    horizonDays: 63,
    targetP: 0.05,
    financingRate: 0,
  });
  const longFin7 = solveKnockoutBarrier({
    spot,
    direction: 'long',
    sigma,
    horizonDays: 63,
    targetP: 0.05,
    financingRate: 0.07,
  });
  assert.ok(longFin7 < longFin0);

  const shortFin0 = solveKnockoutBarrier({
    spot,
    direction: 'short',
    sigma,
    horizonDays: 63,
    targetP: 0.05,
    financingRate: 0,
  });
  const shortFin7 = solveKnockoutBarrier({
    spot,
    direction: 'short',
    sigma,
    horizonDays: 63,
    targetP: 0.05,
    financingRate: 0.07,
  });
  assert.ok(shortFin7 > shortFin0);
});

test('computeRegimeGate classifies calm/rising/spike vol and trend directions symmetrically', () => {
  // Too few candles
  assert.equal(computeRegimeGate(makeRegimeCandles(100, 0.001, 0.008, 1)), null);

  // Calm uptrend
  const calmUp = computeRegimeGate(makeRegimeCandles(280, 0.0015, 0.008, 1.0))!;
  assert.equal(calmUp.verdict, 'go-long');
  assert.equal(calmUp.autoTargetP, 0.05);
  assert.deepEqual(calmUp.long, {
    direction: 'long',
    status: 'go',
    targetP: 0.05,
    reason: null,
  });
  assert.deepEqual(calmUp.short, {
    direction: 'short',
    status: 'blocked',
    targetP: null,
    reason: 'counter_trend',
  });

  // Rising-vol uptrend (1.10 < ratio <= 1.25)
  const risingUp = computeRegimeGate(makeRegimeCandles(280, 0.0015, 0.008, 1.18))!;
  assert.equal(risingUp.volState, 'rising');
  assert.equal(risingUp.verdict, 'tight-long');
  assert.equal(risingUp.autoTargetP, 0.02);
  assert.equal(risingUp.long.status, 'tight');
  assert.equal(risingUp.long.targetP, 0.02);

  // Calm downtrend
  const calmDown = computeRegimeGate(makeRegimeCandles(280, -0.0015, 0.008, 1.0))!;
  assert.equal(calmDown.verdict, 'go-short');
  assert.equal(calmDown.short.status, 'go');
  assert.equal(calmDown.long.reason, 'counter_trend');

  // Vol spike (> 1.25)
  const spike = computeRegimeGate(makeRegimeCandles(280, 0.0015, 0.008, 1.5))!;
  assert.equal(spike.verdict, 'no-go-vol');
  assert.equal(spike.autoTargetP, null);
  assert.equal(spike.long.reason, 'vol_spike');
  assert.equal(spike.short.reason, 'vol_spike');

  // Weak/flat trend (|tsmom| <= 0.25)
  const flatTrend = computeRegimeGate(makeRegimeCandles(280, 0, 0.008, 1.0))!;
  assert.equal(flatTrend.verdict, 'no-go-trend');
  assert.equal(flatTrend.long.reason, 'weak_trend');
  assert.equal(flatTrend.short.reason, 'weak_trend');

  // resolveEffectiveTargetP and solveDirectionBarriers
  assert.equal(resolveEffectiveTargetP(calmUp, 'short', 'auto', false), null);
  assert.equal(resolveEffectiveTargetP(calmUp, 'short', 'auto', true), 0.05);
  assert.equal(resolveEffectiveTargetP(spike, 'long', 'auto', true), 0.02);
  assert.equal(resolveEffectiveTargetP(calmUp, 'long', 0.01, false), 0.01);

  const solvedLong = solveDirectionBarriers(1000, calmUp, 'long', 0.05, 0.045);
  assert.equal(solvedLong.length, 2);
  assert.equal(solvedLong[0].key, '1m');
  assert.equal(solvedLong[1].key, '1q');
  assert.ok(solvedLong[1].barrier < solvedLong[0].barrier);
  assert.ok(solvedLong[0].terminalBarrier > solvedLong[0].barrier);
  assert.ok(solvedLong[1].terminalBarrier > solvedLong[1].barrier);
});
