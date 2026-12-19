import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateWeeklyCandles,
  calendarSpanDays,
  nextResolutionForSpan,
  pickInitialResolution,
} from '../src/data/candles.ts';
import type { Candle } from '../src/types.ts';

test('aggregateWeeklyCandles groups trading days by ISO week with accurate OHLC', () => {
  const daily: Candle[] = [
    // Week 1 (Mon 2026-12-07 .. Fri 2026-12-11)
    { time: '2026-12-07', open: 100, high: 105, low: 98, close: 102 },
    { time: '2026-12-08', open: 102, high: 110, low: 101, close: 108 },
    { time: '2026-12-11', open: 108, high: 109, low: 95, close: 99 },
    // Week 2 (Tue 2026-12-15 .. Thu 2026-12-17, Monday missing)
    { time: '2026-12-15', open: 101, high: 104, low: 100, close: 103 },
    { time: '2026-12-17', open: 103, high: 112, low: 102, close: 111 },
  ];

  const weekly = aggregateWeeklyCandles(daily);
  assert.deepEqual(weekly, [
    { time: '2026-12-07', open: 100, high: 110, low: 95, close: 99 },
    { time: '2026-12-15', open: 101, high: 112, low: 100, close: 111 },
  ]);
  assert.deepEqual(aggregateWeeklyCandles([]), []);
});

test('resolution helpers pick weekly for 5Y and switch with hysteresis on zoom', () => {
  assert.equal(calendarSpanDays('2026-01-01', '2026-12-31'), 364);
  assert.equal(calendarSpanDays('2026-12-31', '2026-01-01'), 0);

  assert.equal(
    pickInitialResolution([
      { time: '2021-12-18', open: 1, high: 1, low: 1, close: 1 },
      { time: '2026-12-18', open: 1, high: 1, low: 1, close: 1 },
    ]),
    '1w',
  );
  assert.equal(
    pickInitialResolution([
      { time: '2026-09-01', open: 1, high: 1, low: 1, close: 1 },
      { time: '2026-12-18', open: 1, high: 1, low: 1, close: 1 },
    ]),
    '1d',
  );

  // Hysteresis avoids thrashing between 180 and 260 days
  assert.equal(nextResolutionForSpan('1d', 220), '1d');
  assert.equal(nextResolutionForSpan('1w', 220), '1w');

  assert.equal(nextResolutionForSpan('1d', 261), '1w');
  assert.equal(nextResolutionForSpan('1w', 179), '1d');
});
