import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeAtr14,
  computeCurrentLeverage,
  computeKnockoutProbability,
  computeMarketContext,
  computeMarketHistory,
  computePositionLimitTargets,
  computeTrailingStopTargets,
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

test('computeMarketContext classifies stretch, vol state, tail risk, and biases', () => {
  // Too few candles
  assert.equal(computeMarketContext(makeRegimeCandles(50, 0.001, 0.008, 1)), null);

  // Calm baseline market (mid stretch, constant vol, sma200 available)
  const calm = computeMarketContext(makeRegimeCandles(280, 0, 0.008, 1.0))!;
  assert.equal(calm.stretchState, 'mid');
  assert.ok(calm.sma200 !== null && calm.sma200Pct !== null);
  assert.ok(calm.gapShare >= 0 && calm.gapShare <= 1);
  assert.ok(Number.isFinite(calm.downUpRatio) && calm.downUpRatio > 0);
  assert.ok(calm.dd63Pct <= 0);
  assert.equal(calm.volState, 'calm');
  assert.equal(calm.autoTargetP, 0.05);

  // Stretched high after sharp rally (low vol, then strong up move over last 15 days)
  const highCandles = makeRegimeCandles(280, 0, 0.006, 1.0);
  let lastClose = highCandles[highCandles.length - 16].close;
  for (let i = highCandles.length - 15; i < highCandles.length; i += 1) {
    const open = lastClose;
    const close = open * Math.exp(0.015);
    highCandles[i] = {
      time: highCandles[i].time,
      open,
      high: close * 1.002,
      low: open * 0.998,
      close,
    };
    lastClose = close;
  }
  const highCtx = computeMarketContext(highCandles)!;
  assert.equal(highCtx.stretchState, 'high');
  assert.ok(highCtx.z20 >= 1.25);
  assert.equal(highCtx.longBias, 'trim');

  // Stretched low after selloff, calm/easing vol -> long fav, short trim
  const lowCandles = makeRegimeCandles(280, 0, 0.006, 1.0);
  lastClose = lowCandles[lowCandles.length - 16].close;
  for (let i = lowCandles.length - 15; i < lowCandles.length; i += 1) {
    const open = lastClose;
    const close = open * Math.exp(-0.015);
    lowCandles[i] = {
      time: lowCandles[i].time,
      open,
      high: open * 1.002,
      low: close * 0.998,
      close,
    };
    lastClose = close;
  }
  const lowCtx = computeMarketContext(lowCandles)!;
  assert.equal(lowCtx.stretchState, 'low');
  assert.ok(lowCtx.z20 <= -1.25);
  assert.ok(lowCtx.dd63Pct < 0);
  assert.equal(lowCtx.shortBias, 'trim');

  // Active vol spike: high 21d vol percentile AND expanding 5d > 21d vol
  const spikeCandles = makeRegimeCandles(280, 0, 0.006, 1.0);
  for (let i = spikeCandles.length - 20; i < spikeCandles.length; i += 1) {
    const sign = i % 2 === 0 ? 1 : -1;
    const prev = spikeCandles[i - 1].close;
    const amp = i >= spikeCandles.length - 5 ? 0.035 : 0.018;
    const close = prev * Math.exp(sign * amp);
    spikeCandles[i] = {
      time: spikeCandles[i].time,
      open: prev,
      high: Math.max(prev, close) * 1.005,
      low: Math.min(prev, close) * 0.995,
      close,
    };
  }
  const spikeCtx = computeMarketContext(spikeCandles)!;
  assert.equal(spikeCtx.volState, 'spike');
  assert.equal(spikeCtx.autoTargetP, 0.01);
  assert.equal(spikeCtx.longBias, 'trim');

  // Elevated vol that is rolling over (5d calm after big 21d move) -> easing
  const easingCandles = makeRegimeCandles(280, 0, 0.006, 1.0);
  for (let i = easingCandles.length - 21; i < easingCandles.length - 5; i += 1) {
    const sign = i % 2 === 0 ? 1 : -1;
    const prev = easingCandles[i - 1].close;
    const close = prev * Math.exp(sign * 0.025);
    easingCandles[i] = {
      time: easingCandles[i].time,
      open: prev,
      high: Math.max(prev, close) * 1.004,
      low: Math.min(prev, close) * 0.996,
      close,
    };
  }
  for (let i = easingCandles.length - 5; i < easingCandles.length; i += 1) {
    const prev = easingCandles[i - 1].close;
    const close = prev * Math.exp(i % 2 === 0 ? 0.002 : -0.002);
    easingCandles[i] = {
      time: easingCandles[i].time,
      open: prev,
      high: Math.max(prev, close) * 1.001,
      low: Math.min(prev, close) * 0.999,
      close,
    };
  }
  const easingCtx = computeMarketContext(easingCandles)!;
  assert.equal(easingCtx.volState, 'easing');
  assert.equal(easingCtx.autoTargetP, 0.02);
  assert.equal(easingCtx.shortBias, 'trim');

  // resolveEffectiveTargetP and solveDirectionBarriers
  assert.equal(resolveEffectiveTargetP(calm, 'auto'), 0.05);
  assert.equal(resolveEffectiveTargetP(spikeCtx, 'auto'), 0.01);
  assert.equal(resolveEffectiveTargetP(calm, 0.02), 0.02);

  const solvedLong = solveDirectionBarriers(1000, calm, 'long', 0.05, 0.045);
  assert.equal(solvedLong.length, 2);
  assert.equal(solvedLong[0].key, '1m');
  assert.equal(solvedLong[1].key, '1q');
  assert.ok(solvedLong[1].barrier < solvedLong[0].barrier);
  assert.ok(solvedLong[0].terminalBarrier > solvedLong[0].barrier);
  assert.ok(solvedLong[1].terminalBarrier > solvedLong[1].barrier);
});

test('computeMarketHistory emits stretch bands and matches computeMarketContext FAV signals', () => {
  assert.deepEqual(computeMarketHistory(makeRegimeCandles(50, 0, 0.008, 1)), {
    markers: [],
    stretchBands: [],
  });

  // Build candles with a clear non-spike selloff at the end
  const candles = makeRegimeCandles(280, 0, 0.006, 1.0);
  let lastClose = candles[candles.length - 16].close;
  for (let i = candles.length - 15; i < candles.length; i += 1) {
    const open = lastClose;
    const close = open * Math.exp(-0.015);
    candles[i] = {
      time: candles[i].time,
      open,
      high: open * 1.002,
      low: close * 0.998,
      close,
    };
    lastClose = close;
  }

  const history = computeMarketHistory(candles);
  assert.equal(history.stretchBands.length, candles.length - 63);
  for (const band of history.stretchBands) {
    assert.ok(band.low < band.high);
  }

  const lastCtx = computeMarketContext(candles)!;
  assert.equal(lastCtx.longBias, 'fav');
  const lastMarker = history.markers[history.markers.length - 1];
  assert.ok(lastMarker);
  assert.equal(lastMarker.time, candles[candles.length - 1].time);
  assert.equal(lastMarker.direction, 'long');
});

test('computeMarketContext exposes ema20, stretchLow, and stretchHigh matching computeMarketHistory', () => {
  const candles = makeRegimeCandles(280, 0, 0.006, 1.0);
  const ctx = computeMarketContext(candles)!;
  const history = computeMarketHistory(candles);
  const lastBand = history.stretchBands[history.stretchBands.length - 1];

  assert.ok(ctx.stretchLow < ctx.ema20 && ctx.ema20 < ctx.stretchHigh);
  assert.ok(Math.abs(ctx.stretchLow - lastBand.low) < 1e-10);
  assert.ok(Math.abs(ctx.stretchHigh - lastBand.high) < 1e-10);
});

test('computePositionLimitTargets computes Long and Short presets and handles edge cases', () => {
  const ctx = { ema20: 100, stretchLow: 90, stretchHigh: 110 };

  // Long with spot below ema20 (both targets ahead)
  const longBelow = computePositionLimitTargets({
    spot: 95,
    ctx,
    direction: 'long',
    koBarrier: 75,
    bid: 2.0, // effRatio = 2.0 / (95 - 75) = 0.1
    buyPrice: 1.5,
    size: 100,
  });
  assert.equal(longBelow.length, 2);
  assert.equal(longBelow[0].key, 'mean');
  assert.equal(longBelow[0].label, 'Mean');
  assert.equal(longBelow[0].underlyingPrice, 100);
  assert.ok(Math.abs(longBelow[0].underlyingPct - ((100 - 95) / 95) * 100) < 1e-12);
  assert.ok(Math.abs(longBelow[0].certPrice! - 2.5) < 1e-12);
  assert.ok(Math.abs(longBelow[0].pnlEur! - 100) < 1e-12);
  assert.ok(Math.abs(longBelow[0].pnlPct! - ((2.5 - 1.5) / 1.5) * 100) < 1e-12);
  assert.equal(longBelow[0].isAhead, true);

  assert.equal(longBelow[1].key, 'trim');
  assert.equal(longBelow[1].label, 'Trim');
  assert.equal(longBelow[1].underlyingPrice, 110);
  assert.ok(Math.abs(longBelow[1].underlyingPct - ((110 - 95) / 95) * 100) < 1e-12);
  assert.ok(Math.abs(longBelow[1].certPrice! - 3.5) < 1e-12);
  assert.ok(Math.abs(longBelow[1].pnlEur! - 200) < 1e-12);
  assert.ok(Math.abs(longBelow[1].pnlPct! - ((3.5 - 1.5) / 1.5) * 100) < 1e-12);
  assert.equal(longBelow[1].isAhead, true);

  // Long with spot above ema20 (Mean is behind, Trim is ahead)
  const longAbove = computePositionLimitTargets({
    spot: 105,
    ctx,
    direction: 'long',
    koBarrier: 85,
    bid: 2.0, // effRatio = 0.1
    buyPrice: 2.0,
    size: 50,
  });
  assert.equal(longAbove[0].underlyingPrice, 100);
  assert.ok(Math.abs(longAbove[0].underlyingPct - ((100 - 105) / 105) * 100) < 1e-12);
  assert.ok(Math.abs(longAbove[0].certPrice! - 1.5) < 1e-12);
  assert.ok(Math.abs(longAbove[0].pnlEur! - -25) < 1e-12);
  assert.ok(Math.abs(longAbove[0].pnlPct! - -25) < 1e-12);
  assert.equal(longAbove[0].isAhead, false);
  assert.equal(longAbove[1].isAhead, true);

  // Short position (Mean = ema20, Trim = stretchLow)
  const shortTargets = computePositionLimitTargets({
    spot: 105,
    ctx,
    direction: 'short',
    koBarrier: 125,
    bid: 4.0, // effRatio = 4.0 / (125 - 105) = 0.2
    buyPrice: 3.0,
    size: 20,
  });
  assert.equal(shortTargets.length, 2);
  assert.equal(shortTargets[0].key, 'mean');
  assert.equal(shortTargets[0].underlyingPrice, 100);
  assert.ok(Math.abs(shortTargets[0].underlyingPct - ((100 - 105) / 105) * 100) < 1e-12);
  assert.ok(Math.abs(shortTargets[0].certPrice! - 5.0) < 1e-12);
  assert.ok(Math.abs(shortTargets[0].pnlEur! - 40) < 1e-12);
  assert.ok(Math.abs(shortTargets[0].pnlPct! - ((5.0 - 3.0) / 3.0) * 100) < 1e-12);
  assert.equal(shortTargets[0].isAhead, true);

  assert.equal(shortTargets[1].key, 'trim');
  assert.equal(shortTargets[1].underlyingPrice, 90);
  assert.ok(Math.abs(shortTargets[1].underlyingPct - ((90 - 105) / 105) * 100) < 1e-12);
  assert.ok(Math.abs(shortTargets[1].certPrice! - 7.0) < 1e-12);
  assert.ok(Math.abs(shortTargets[1].pnlEur! - 80) < 1e-12);
  assert.ok(Math.abs(shortTargets[1].pnlPct! - ((7.0 - 3.0) / 3.0) * 100) < 1e-12);
  assert.equal(shortTargets[1].isAhead, true);

  // Edge case: bid is null
  const noBid = computePositionLimitTargets({
    spot: 95,
    ctx,
    direction: 'long',
    koBarrier: 75,
    bid: null,
    buyPrice: 1.5,
    size: 10,
  });
  assert.equal(noBid.length, 2);
  assert.equal(noBid[0].certPrice, null);
  assert.equal(noBid[0].pnlEur, null);
  assert.equal(noBid[0].pnlPct, null);
  assert.equal(noBid[1].certPrice, null);

  // Edge case: already knocked out (intrinsic0 <= 0)
  const knockedOut = computePositionLimitTargets({
    spot: 75,
    ctx,
    direction: 'long',
    koBarrier: 75,
    bid: 0.5,
    buyPrice: 1.5,
    size: 10,
  });
  assert.equal(knockedOut[0].certPrice, null);
  assert.equal(knockedOut[0].pnlEur, null);
  assert.equal(knockedOut[0].pnlPct, null);

  // Edge case: target beyond KO barrier clamps certPrice to 0
  const beyondKo = computePositionLimitTargets({
    spot: 105,
    ctx,
    direction: 'long',
    koBarrier: 102,
    bid: 0.3, // effRatio = 0.3 / 3 = 0.1; Mean at 100 < 102 => intrinsicTarget = -2
    buyPrice: 1.0,
    size: 10,
  });
  assert.equal(beyondKo[0].certPrice, 0);
  assert.equal(beyondKo[0].pnlEur, -10);
  assert.equal(beyondKo[0].pnlPct, -100);
  assert.ok(Math.abs(beyondKo[1].certPrice! - 0.8) < 1e-12);
});

test('computeAtr14 computes exact Wilder smoothing including gaps and requires 15 valid bars', () => {
  const shortCandles: Candle[] = Array.from({ length: 14 }, (_, i) => ({
    time: makeDate(i),
    open: 100,
    high: 102,
    low: 98,
    close: 100,
  }));
  assert.equal(computeAtr14(shortCandles), null);

  // 16 bars: bar 0 close=100; bars 1..14 have H=102, L=98, C=100 (TR=4 each => seed ATR=4);
  // bar 15 gaps up to O=108, H=110, L=106, C=109 => TR = max(4, |110-100|, |106-100|) = 10;
  // Wilder ATR = (4 * 13 + 10) / 14 = 62 / 14.
  const candles: Candle[] = [
    { time: makeDate(0), open: 100, high: 101, low: 99, close: 100 },
    ...Array.from({ length: 14 }, (_, i) => ({
      time: makeDate(i + 1),
      open: 100,
      high: 102,
      low: 98,
      close: 100,
    })),
    { time: makeDate(15), open: 108, high: 110, low: 106, close: 109 },
  ];
  const atr = computeAtr14(candles);
  assert.ok(atr !== null && Math.abs(atr - 62 / 14) < 1e-12);
});

test('computeTrailingStopTargets computes 1x/1.5x Chandelier ATR stops and handles edge cases', () => {
  // 16 bars: seed TR=4 for bars 1..14; bar 10 has a pre-buy extreme H=120 / L=80;
  // wait — keep bars 0..14 identical (H=102, L=98, C=100) so ATR seed is exact=4,
  // and put pre-buy spike at bar 0 (which is ignored by TR=prevClose only via close=100, and ignored by anchor since buyDate is bar 15!).
  const candles: Candle[] = [
    { time: makeDate(0), open: 100, high: 130, low: 70, close: 100 },
    ...Array.from({ length: 14 }, (_, i) => ({
      time: makeDate(i + 1),
      open: 100,
      high: 102,
      low: 98,
      close: 100,
    })),
    // buyDate = bar 15: H=110, L=94, C=100 => TR=16 => ATR = (4*13 + 16) / 14 = 68/14
    { time: makeDate(15), open: 100, high: 110, low: 94, close: 100 },
    // bar 16: H=106, L=96, C=102 => TR=10 => ATR = ((68/14)*13 + 10) / 14
    { time: makeDate(16), open: 100, high: 106, low: 96, close: 102 },
  ];
  const atr = ((68 / 14) * 13 + 10) / 14;
  const buyDate = makeDate(15);

  // Long: anchors to H=110 (ignores bar 0 H=130)
  const longStops = computeTrailingStopTargets({
    candles,
    buyDate,
    spot: 102,
    direction: 'long',
    koBarrier: 72,
    bid: 3.0, // effRatio = 3.0 / (102 - 72) = 0.1
    buyPrice: 2.0,
    size: 50,
  });
  assert.equal(longStops.length, 2);
  assert.deepEqual(
    longStops.map((s) => s.label),
    ['1× ATR', '1.5× ATR'],
  );
  assert.ok(Math.abs(longStops[0].underlyingPrice - (110 - atr)) < 1e-12);
  assert.ok(Math.abs(longStops[1].underlyingPrice - (110 - 1.5 * atr)) < 1e-12);
  assert.equal(longStops[0].beyondKo, false);
  assert.equal(longStops[1].beyondKo, false);
  for (const s of longStops) {
    const expectedCert = 0.1 * (s.underlyingPrice - 72);
    assert.ok(Math.abs(s.certPrice! - expectedCert) < 1e-12);
    assert.ok(Math.abs(s.pnlEur! - (expectedCert - 2.0) * 50) < 1e-10);
    assert.ok(Math.abs(s.pnlPct! - ((expectedCert - 2.0) / 2.0) * 100) < 1e-10);
  }

  // Short: anchors to L=94 (ignores bar 0 L=70)
  const shortStops = computeTrailingStopTargets({
    candles,
    buyDate,
    spot: 102,
    direction: 'short',
    koBarrier: 132,
    bid: 6.0, // effRatio = 6.0 / (132 - 102) = 0.2
    buyPrice: 5.0,
    size: 20,
  });
  assert.equal(shortStops.length, 2);
  assert.ok(Math.abs(shortStops[0].underlyingPrice - (94 + atr)) < 1e-12);
  assert.ok(Math.abs(shortStops[1].underlyingPrice - (94 + 1.5 * atr)) < 1e-12);
  for (const s of shortStops) {
    const expectedCert = 0.2 * (132 - s.underlyingPrice);
    assert.ok(Math.abs(s.certPrice! - expectedCert) < 1e-12);
    assert.ok(Math.abs(s.pnlEur! - (expectedCert - 5.0) * 20) < 1e-10);
    assert.ok(Math.abs(s.pnlPct! - ((expectedCert - 5.0) / 5.0) * 100) < 1e-10);
  }

  // Edge case: buyDate after latest candle falls back to spot
  const futureBuy = computeTrailingStopTargets({
    candles,
    buyDate: makeDate(99),
    spot: 102,
    direction: 'long',
    koBarrier: 72,
    bid: 3.0,
    buyPrice: 2.0,
    size: 10,
  });
  assert.ok(Math.abs(futureBuy[0].underlyingPrice - (102 - atr)) < 1e-12);
  assert.ok(Math.abs(futureBuy[1].underlyingPrice - (102 - 1.5 * atr)) < 1e-12);

  // Edge case: stop beyond KO barrier sets beyondKo: true and nulls cert/PnL (110 - atr ~104.78 <= 105)
  const tightKo = computeTrailingStopTargets({
    candles,
    buyDate,
    spot: 106,
    direction: 'long',
    koBarrier: 105,
    bid: 0.5,
    buyPrice: 0.5,
    size: 10,
  });
  assert.equal(tightKo[0].beyondKo, true);
  assert.equal(tightKo[0].certPrice, null);
  assert.equal(tightKo[0].pnlEur, null);
  assert.equal(tightKo[0].pnlPct, null);

  // Edge case: bid is null
  const noBid = computeTrailingStopTargets({
    candles,
    buyDate,
    spot: 102,
    direction: 'long',
    koBarrier: 72,
    bid: null,
    buyPrice: 2.0,
    size: 10,
  });
  assert.equal(noBid[0].beyondKo, false);
  assert.equal(noBid[0].certPrice, null);
  assert.equal(noBid[0].pnlEur, null);
  assert.equal(noBid[0].pnlPct, null);

  // Edge case: insufficient candles (< 15) returns []
  assert.deepEqual(
    computeTrailingStopTargets({
      candles: candles.slice(0, 14),
      buyDate,
      spot: 102,
      direction: 'long',
      koBarrier: 72,
      bid: 3.0,
      buyPrice: 2.0,
      size: 10,
    }),
    [],
  );
});

test('computeCurrentLeverage computes gearing from spot and barrier and handles edge cases', () => {
  assert.equal(computeCurrentLeverage(24000, 22000, 'long'), 12);
  assert.equal(computeCurrentLeverage(24000, 26000, 'short'), 12);
  assert.equal(computeCurrentLeverage(23000, 22000, 'long'), 23);
  assert.equal(computeCurrentLeverage(22000, 22000, 'long'), null);
  assert.equal(computeCurrentLeverage(21000, 22000, 'long'), null);
  assert.equal(computeCurrentLeverage(26000, 26000, 'short'), null);
  assert.equal(computeCurrentLeverage(27000, 26000, 'short'), null);
  assert.equal(computeCurrentLeverage(0, 22000, 'long'), null);
  assert.equal(computeCurrentLeverage(24000, 0, 'long'), null);
});

function invertCandles(candles: readonly Candle[]): Candle[] {
  return candles.map((c) => ({
    time: c.time,
    open: 1 / c.open,
    high: 1 / c.low,
    low: 1 / c.high,
    close: 1 / c.close,
  }));
}

function applySmoothRamp(
  candles: Candle[],
  days: number,
  dailyLogMove: number,
  wickAmp = 0.002,
): Candle[] {
  const copy = candles.map((c) => ({ ...c }));
  let lastClose = copy[copy.length - days - 1].close;
  for (let i = copy.length - days; i < copy.length; i += 1) {
    const open = lastClose;
    const close = open * Math.exp(dailyLogMove);
    copy[i] = {
      time: copy[i].time,
      open,
      high: Math.max(open, close) * Math.exp(wickAmp),
      low: Math.min(open, close) * Math.exp(-wickAmp),
      close,
    };
    lastClose = close;
  }
  return copy;
}

test('computeMarketContext and computeMarketHistory use calibrated trend-scaled rules for FX', () => {
  // Downtrend with deep dip (z20 <= -1.25): suppress falling-knife LONG FAV and marker
  const downDip = applySmoothRamp(makeRegimeCandles(280, -0.001, 0.006, 1.0), 15, -0.015);
  const downDipCtx = computeMarketContext(downDip, 'FX')!;
  assert.ok(downDipCtx.sma200Pct !== null && downDipCtx.sma200Pct < 0);
  assert.equal(downDipCtx.stretchState, 'low');
  assert.notEqual(downDipCtx.volState, 'spike');
  assert.equal(downDipCtx.longBias, 'neut');
  assert.equal(downDipCtx.shortBias, 'trim');
  const downDipHist = computeMarketHistory(downDip, 'FX');
  const downDipLastMarker = downDipHist.markers[downDipHist.markers.length - 1];
  assert.notEqual(downDipLastMarker?.time, downDip[downDip.length - 1].time);
  // Equity default still emits LONG FAV on the same selloff
  assert.equal(computeMarketContext(downDip, 'Equity')!.longBias, 'fav');

  // Mild downtrend pullback (-1% < sma200Pct < 0%, pullbackZ <= z20 < 1.0): old 1% deadband no longer blocks it
  const mildDownBounce = applySmoothRamp(makeRegimeCandles(280, -0.00025, 0.006, 1.0), 8, 0.003);
  const mildDownBounceCtx = computeMarketContext(mildDownBounce, 'FX')!;
  assert.ok(
    mildDownBounceCtx.sma200Pct !== null &&
      mildDownBounceCtx.sma200Pct > -1 &&
      mildDownBounceCtx.sma200Pct < 0,
    `Expected -1 < sma200Pct < 0, got ${mildDownBounceCtx.sma200Pct}`,
  );
  assert.ok(
    mildDownBounceCtx.z20 >= 0.5 && mildDownBounceCtx.z20 < 1.0,
    `Expected 0.5 <= z20 < 1.0, got ${mildDownBounceCtx.z20}`,
  );
  assert.notEqual(mildDownBounceCtx.volState, 'spike');
  assert.equal(mildDownBounceCtx.shortBias, 'fav');
  assert.equal(mildDownBounceCtx.longBias, 'trim');
  const mildDownHist = computeMarketHistory(mildDownBounce, 'FX');
  const mildDownLast = mildDownHist.markers[mildDownHist.markers.length - 1];
  assert.equal(mildDownLast?.time, mildDownBounce[mildDownBounce.length - 1].time);
  assert.equal(mildDownLast?.direction, 'short');

  // Strong downtrend shallow EMA20 touch (sma200Pct <= -2.5%, 0.05 <= z20 < 0.4): SHORT FAV + marker
  const strongDownBounce = applySmoothRamp(makeRegimeCandles(280, -0.0008, 0.006, 1.0), 6, 0.002);
  const strongDownCtx = computeMarketContext(strongDownBounce, 'FX')!;
  assert.ok(
    strongDownCtx.sma200Pct !== null && strongDownCtx.sma200Pct <= -2.5,
    `Expected sma200Pct <= -2.5, got ${strongDownCtx.sma200Pct}`,
  );
  assert.ok(
    strongDownCtx.z20 >= 0.05 && strongDownCtx.z20 < 0.4,
    `Expected 0.05 <= z20 < 0.4, got ${strongDownCtx.z20}`,
  );
  assert.notEqual(strongDownCtx.volState, 'spike');
  assert.equal(strongDownCtx.shortBias, 'fav');
  assert.equal(strongDownCtx.longBias, 'trim');
  const strongDownHist = computeMarketHistory(strongDownBounce, 'FX');
  const strongDownLast = strongDownHist.markers[strongDownHist.markers.length - 1];
  assert.equal(strongDownLast?.time, strongDownBounce[strongDownBounce.length - 1].time);
  assert.equal(strongDownLast?.direction, 'short');

  // Downtrend sharp reversal (sma200Pct < 0, z20 >= 1.0, non-spike): suppressed
  const downReversal = applySmoothRamp(makeRegimeCandles(280, -0.0015, 0.006, 1.0), 10, 0.008);
  const downReversalCtx = computeMarketContext(downReversal, 'FX')!;
  assert.ok(
    downReversalCtx.sma200Pct !== null && downReversalCtx.sma200Pct < 0,
    `Expected sma200Pct < 0, got ${downReversalCtx.sma200Pct}`,
  );
  assert.ok(downReversalCtx.z20 >= 1.0, `Expected z20 >= 1.0, got ${downReversalCtx.z20}`);
  assert.notEqual(downReversalCtx.volState, 'spike');
  assert.equal(downReversalCtx.longBias, 'neut');
  assert.equal(downReversalCtx.shortBias, 'neut');
  const downReversalHist = computeMarketHistory(downReversal, 'FX');
  assert.notEqual(
    downReversalHist.markers[downReversalHist.markers.length - 1]?.time,
    downReversal[downReversal.length - 1].time,
  );

  // Pair-inversion symmetry: inverting the downtrend pullback becomes an uptrend pullback
  const upDipInverted = invertCandles(strongDownBounce);
  const upDipInvertedCtx = computeMarketContext(upDipInverted, 'FX')!;
  assert.ok(upDipInvertedCtx.sma200Pct !== null && upDipInvertedCtx.sma200Pct > 0);
  assert.equal(upDipInvertedCtx.longBias, strongDownCtx.shortBias);
  assert.equal(upDipInvertedCtx.shortBias, strongDownCtx.longBias);

  // Uptrend with extended rally (z20 >= +1.25): suppress counter-trend SHORT FAV and marker
  const upRally = applySmoothRamp(makeRegimeCandles(280, 0.001, 0.006, 1.0), 15, 0.015);
  const upRallyCtx = computeMarketContext(upRally, 'FX')!;
  assert.ok(upRallyCtx.sma200Pct !== null && upRallyCtx.sma200Pct > 0);
  assert.equal(upRallyCtx.stretchState, 'high');
  assert.notEqual(upRallyCtx.volState, 'spike');
  assert.equal(upRallyCtx.longBias, 'trim');
  assert.equal(upRallyCtx.shortBias, 'neut');
  const upRallyHist = computeMarketHistory(upRally, 'FX');
  assert.notEqual(
    upRallyHist.markers[upRallyHist.markers.length - 1]?.time,
    upRally[upRally.length - 1].time,
  );

  // Uptrend with moderate pullback (sma200Pct > 0, -1.0 < z20 <= -pullbackZ): LONG FAV + marker
  const upDip = applySmoothRamp(makeRegimeCandles(280, 0.0008, 0.006, 1.0), 6, -0.003);
  const upDipCtx = computeMarketContext(upDip, 'FX')!;
  assert.ok(upDipCtx.sma200Pct !== null && upDipCtx.sma200Pct > 0);
  assert.ok(upDipCtx.z20 <= -0.05 && upDipCtx.z20 > -1.0, `Expected -1.0 < z20 <= -0.05, got ${upDipCtx.z20}`);
  assert.notEqual(upDipCtx.volState, 'spike');
  assert.equal(upDipCtx.longBias, 'fav');
  assert.equal(upDipCtx.shortBias, 'trim');
  const upDipHist = computeMarketHistory(upDip, 'FX');
  const upDipLast = upDipHist.markers[upDipHist.markers.length - 1];
  assert.equal(upDipLast?.time, upDip[upDip.length - 1].time);
  assert.equal(upDipLast?.direction, 'long');

  // Uptrend sharp breakdown (sma200Pct > 0, z20 <= -1.0, non-spike): suppressed
  const upBreakdown = applySmoothRamp(makeRegimeCandles(280, 0.0015, 0.006, 1.0), 10, -0.008);
  const upBreakdownCtx = computeMarketContext(upBreakdown, 'FX')!;
  assert.ok(
    upBreakdownCtx.sma200Pct !== null && upBreakdownCtx.sma200Pct > 0,
    `Expected sma200Pct > 0, got ${upBreakdownCtx.sma200Pct}`,
  );
  assert.ok(upBreakdownCtx.z20 <= -1.0, `Expected z20 <= -1.0, got ${upBreakdownCtx.z20}`);
  assert.notEqual(upBreakdownCtx.volState, 'spike');
  assert.equal(upBreakdownCtx.longBias, 'neut');
  assert.equal(upBreakdownCtx.shortBias, 'neut');

  // Insufficient SMA200 history (sma200Pct === null): symmetric mean-reversion at ±1.0
  const shortLow = applySmoothRamp(makeRegimeCandles(100, 0, 0.006, 1.0), 12, -0.008);
  const shortLowCtx = computeMarketContext(shortLow, 'FX')!;
  assert.equal(shortLowCtx.sma200Pct, null);
  assert.ok(shortLowCtx.z20 <= -1.0, `Expected z20 <= -1.0, got ${shortLowCtx.z20}`);
  assert.equal(shortLowCtx.longBias, 'fav');
  assert.equal(shortLowCtx.shortBias, 'trim');

  const shortHigh = applySmoothRamp(makeRegimeCandles(100, 0, 0.006, 1.0), 12, 0.008);
  const shortHighCtx = computeMarketContext(shortHigh, 'FX')!;
  assert.equal(shortHighCtx.sma200Pct, null);
  assert.ok(shortHighCtx.z20 >= 1.0, `Expected z20 >= 1.0, got ${shortHighCtx.z20}`);
  assert.equal(shortHighCtx.longBias, 'trim');
  assert.equal(shortHighCtx.shortBias, 'fav');

  // Symmetric vol spike: trims both long and short
  const spikeCandles = makeRegimeCandles(280, 0, 0.006, 1.0);
  for (let i = spikeCandles.length - 20; i < spikeCandles.length; i += 1) {
    const sign = i % 2 === 0 ? 1 : -1;
    const prev = spikeCandles[i - 1].close;
    const amp = i >= spikeCandles.length - 5 ? 0.035 : 0.018;
    const close = prev * Math.exp(sign * amp);
    spikeCandles[i] = {
      time: spikeCandles[i].time,
      open: prev,
      high: Math.max(prev, close) * 1.005,
      low: Math.min(prev, close) * 0.995,
      close,
    };
  }
  const spikeFxCtx = computeMarketContext(spikeCandles, 'FX')!;
  assert.equal(spikeFxCtx.volState, 'spike');
  assert.equal(spikeFxCtx.longBias, 'trim');
  assert.equal(spikeFxCtx.shortBias, 'trim');

  // Symmetric vol easing: FX downtrend pullback (z20 in [pullbackZ, 1.0)) still returns SHORT FAV
  const easingDown = makeRegimeCandles(280, -0.0012, 0.006, 1.0);
  for (let i = easingDown.length - 21; i < easingDown.length - 5; i += 1) {
    const sign = i % 2 === 0 ? 1 : -1;
    const prev = easingDown[i - 1].close;
    const close = prev * Math.exp(sign * 0.025);
    easingDown[i] = {
      time: easingDown[i].time,
      open: prev,
      high: Math.max(prev, close) * 1.004,
      low: Math.min(prev, close) * 0.996,
      close,
    };
  }
  for (let i = easingDown.length - 5; i < easingDown.length; i += 1) {
    const prev = easingDown[i - 1].close;
    const close = prev * Math.exp(0.005);
    easingDown[i] = {
      time: easingDown[i].time,
      open: prev,
      high: close * 1.001,
      low: prev * 0.999,
      close,
    };
  }
  const easingFxCtx = computeMarketContext(easingDown, 'FX')!;
  assert.equal(easingFxCtx.volState, 'easing');
  assert.ok(easingFxCtx.sma200Pct !== null && easingFxCtx.sma200Pct < 0);
  assert.ok(
    easingFxCtx.z20 >= 0.05 && easingFxCtx.z20 < 1.0,
    `Expected 0.05 <= z20 < 1.0, got ${easingFxCtx.z20}`,
  );
  assert.equal(easingFxCtx.shortBias, 'fav');
  assert.equal(computeMarketContext(easingDown, 'Equity')!.shortBias, 'trim');
});
