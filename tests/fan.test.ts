import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateWeeklyFanPoints,
  computeBlockBootstrapFan,
  FAN_BLOCK_SIZE,
  FAN_HORIZON_DAYS,
  FAN_RUNS,
  getNextTradingDates,
  isFanFresh,
} from '../src/data/fan.ts';
import type { Candle } from '../src/types.ts';

function makeSeries(count: number): Candle[] {
  const start = Date.UTC(2021, 11, 20);
  const candles: Candle[] = [];
  let price = 100;
  let offset = 0;

  while (candles.length < count) {
    const d = new Date(start + offset * 86_400_000);
    offset += 1;
    const day = d.getUTCDay();
    if (day === 0 || day === 6) continue;
    const step = (candles.length % 7) - 3;
    price *= Math.exp(step * 0.004);
    candles.push({
      time: d.toISOString().slice(0, 10),
      open: price,
      high: price * 1.01,
      low: price * 0.99,
      close: price,
    });
  }

  return candles;
}

test('getNextTradingDates skips weekends and returns ascending ISO dates', () => {
  // 2026-12-18 is a Friday
  const dates = getNextTradingDates('2026-12-18', 5);
  assert.deepEqual(dates, [
    '2026-12-21',
    '2026-12-22',
    '2026-12-23',
    '2026-12-24',
    '2026-12-25',
  ]);
});

test('computeBlockBootstrapFan is deterministic, anchored at spot, and ordered by percentile', () => {
  const candles = makeSeries(260);
  const last = candles[candles.length - 1];

  const a = computeBlockBootstrapFan('DAX', candles);
  const b = computeBlockBootstrapFan('DAX', candles);
  assert.ok(a && b);
  assert.deepEqual(a, b);

  assert.equal(a.asOf, last.time);
  assert.equal(a.sourceCount, candles.length);
  assert.equal(a.horizonDays, FAN_HORIZON_DAYS);
  assert.equal(a.runs, FAN_RUNS);
  assert.equal(a.blockSize, FAN_BLOCK_SIZE);
  assert.equal(a.points.length, FAN_HORIZON_DAYS + 1);

  assert.deepEqual(a.points[0], {
    time: last.time,
    p05: last.close,
    p25: last.close,
    p50: last.close,
    p75: last.close,
    p95: last.close,
  });

  for (let i = 1; i < a.points.length; i += 1) {
    const pt = a.points[i];
    assert.ok(pt.time > a.points[i - 1].time);
    assert.ok(pt.p05 > 0);
    assert.ok(pt.p05 <= pt.p25 && pt.p25 <= pt.p50 && pt.p50 <= pt.p75 && pt.p75 <= pt.p95);
  }

  // Spread widens over 6 months compared to day 1
  const day1 = a.points[1];
  const dayEnd = a.points[a.points.length - 1];
  assert.ok(dayEnd.p95 - dayEnd.p05 > day1.p95 - day1.p05);
});

test('isFanFresh invalidates when new EOD candle arrives or params change', () => {
  const candles = makeSeries(120);
  const fan = computeBlockBootstrapFan('SPX', candles);
  assert.ok(fan);

  assert.equal(isFanFresh(fan, candles), true);
  assert.equal(isFanFresh(null, candles), false);
  assert.equal(isFanFresh(fan, candles.slice(0, -1)), false);
  assert.equal(isFanFresh({ ...fan, runs: 200 }, candles), false);
  assert.equal(computeBlockBootstrapFan('SPX', candles.slice(0, 2)), null);
});

test('aggregateWeeklyFanPoints preserves anchor and reduces daily points to weekly steps', () => {
  const candles = makeSeries(60);
  const fan = computeBlockBootstrapFan('NVDA', candles)!;
  const weekly = aggregateWeeklyFanPoints(fan.points);

  assert.deepEqual(weekly[0], fan.points[0]);
  assert.deepEqual(weekly[weekly.length - 1], fan.points[fan.points.length - 1]);
  assert.ok(weekly.length < fan.points.length / 3);
  for (let i = 1; i < weekly.length; i += 1) {
    assert.ok(weekly[i].time > weekly[i - 1].time);
  }
});
