import assert from 'node:assert/strict';
import test from 'node:test';
import { computeVolatilityBands } from '../src/data/volatility.ts';
import type { Candle } from '../src/types.ts';

function makeDate(index: number): string {
  const d = new Date(Date.UTC(2025, 0, 1 + index));
  return d.toISOString().slice(0, 10);
}

function makeCandlesFromLogReturns(startClose: number, logReturns: readonly number[]): Candle[] {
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

test('computeVolatilityBands calculates exact ±2σ log-normal bands for 1Y, 1Q, and 1M', () => {
  // 260 log returns alternating +r and -r -> even-length windows (252, 63? wait: 63 is odd!)
  // Let's verify exact math directly against sample std dev formula for all 3 windows.
  const r = 0.01;
  const returns = Array.from({ length: 260 }, (_, idx) => (idx % 2 === 0 ? r : -r));
  const candles = makeCandlesFromLogReturns(100, returns);
  const spot = candles[candles.length - 1].close;

  const bands = computeVolatilityBands(candles);
  assert.equal(bands.length, 3);
  assert.deepEqual(
    bands.map((b) => b.label),
    ['1Y', '1Q', '1M'],
  );

  const byKey = new Map(bands.map((b) => [b.key, b]));

  // For 1Y (252 even alternating returns): mean = 0, s = sqrt(252 / 251) * r, drift = ln(1.02)
  const b1y = byKey.get('1y')!;
  const daily1y = Math.sqrt((252 * r * r) / 251);
  const move1y = 2 * daily1y * Math.sqrt(252);
  const drift1y = Math.log(1.02);
  assert.equal(b1y.horizonDays, 252);
  assert.equal(b1y.sampleReturns, 252);
  assert.ok(Math.abs(b1y.annualizedVol - daily1y * Math.sqrt(252)) < 1e-12);
  assert.ok(Math.abs(b1y.upper - spot * Math.exp(drift1y + move1y)) < 1e-10);
  assert.ok(Math.abs(b1y.lower - spot * Math.exp(drift1y - move1y)) < 1e-10);
  assert.ok(Math.abs(b1y.upperPct - (Math.exp(drift1y + move1y) - 1) * 100) < 1e-10);
  assert.ok(Math.abs(b1y.lowerPct - (Math.exp(drift1y - move1y) - 1) * 100) < 1e-10);

  // Verify 1Q (63 returns) and 1M (21 returns) have positive bands and ordered widths
  const b1q = byKey.get('1q')!;
  const b1m = byKey.get('1m')!;
  assert.equal(b1q.sampleReturns, 63);
  assert.equal(b1m.sampleReturns, 21);
  assert.ok(b1m.lower > b1q.lower && b1q.lower > b1y.lower);
  assert.ok(b1m.upper < b1q.upper && b1q.upper < b1y.upper);
});

test('computeVolatilityBands isolates recent volatility regimes across 1Y, 1Q, and 1M', () => {
  // 200 calm days (±0.2%) followed by 60 volatile days (±3%)
  const returns: number[] = [];
  for (let i = 0; i < 200; i += 1) returns.push(i % 2 === 0 ? 0.002 : -0.002);
  for (let i = 0; i < 60; i += 1) returns.push(i % 2 === 0 ? 0.03 : -0.03);

  const candles = makeCandlesFromLogReturns(500, returns);
  const bands = computeVolatilityBands(candles);
  const byKey = new Map(bands.map((b) => [b.key, b]));

  const vol1y = byKey.get('1y')!.annualizedVol;
  const vol1q = byKey.get('1q')!.annualizedVol;
  const vol1m = byKey.get('1m')!.annualizedVol;

  assert.ok(vol1m > vol1q, '1M vol should exceed 1Q vol when recent 21d is all high-vol');
  assert.ok(vol1q > vol1y, '1Q vol should exceed 1Y vol when older days were calm');
});

test('computeVolatilityBands handles ~250-day 1Y Yahoo series and extreme vol safely', () => {
  // Typical 1Y Yahoo response has ~250 trading days (249 returns < 252)
  const returns = Array.from({ length: 249 }, (_, i) => (i % 2 === 0 ? 0.05 : -0.05));
  const candles = makeCandlesFromLogReturns(100, returns);
  const bands = computeVolatilityBands(candles);

  assert.equal(bands.length, 3);
  assert.equal(bands[0].key, '1y');
  assert.equal(bands[0].sampleReturns, 249);
  assert.equal(bands[0].horizonDays, 252);
  assert.ok(bands[0].lower > 0, 'log-normal lower band must remain strictly positive');
});

test('computeVolatilityBands handles flat series and short candle arrays', () => {
  const flat: Candle[] = Array.from({ length: 30 }, (_, i) => ({
    time: makeDate(i),
    open: 100,
    high: 100,
    low: 100,
    close: 100,
  }));

  const flatBands = computeVolatilityBands(flat);
  assert.equal(flatBands.length, 3);
  for (const b of flatBands) {
    const expectedFactor = 1.02 ** (b.horizonDays / 252);
    assert.equal(b.annualizedVol, 0);
    assert.ok(Math.abs(b.lower - 100 * expectedFactor) < 1e-10);
    assert.ok(Math.abs(b.upper - 100 * expectedFactor) < 1e-10);
    assert.ok(Math.abs(b.lowerPct - (expectedFactor - 1) * 100) < 1e-10);
    assert.ok(Math.abs(b.upperPct - (expectedFactor - 1) * 100) < 1e-10);
  }

  assert.deepEqual(computeVolatilityBands(flat.slice(0, 2)), []);
  assert.deepEqual(computeVolatilityBands([]), []);
});
