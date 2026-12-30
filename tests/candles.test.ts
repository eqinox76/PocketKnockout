import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateWeeklyCandles,
  buildInitialDailyRange,
  buildTimeline,
  computeSmaSeries,
  findDailyCandleTime,
  findWeeklyCandleTime,
  logicalSpanDays,
  mapLogicalRange,
  nextResolutionForSpan,
  sampleWeeklyLinePoints,
  sampleWeeklyMarkers,
  sliceTrailingCloseSeries,
  TRACKER_WINDOW_TRADING_DAYS,
  zoomLogicalRange,
} from '../src/data/candles.ts';
import type { Candle, MarketSignalMarker } from '../src/types.ts';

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

test('resolution helpers build zoomed-in 1d initial range and switch with hysteresis on zoom', () => {
  assert.equal(logicalSpanDays({ from: 100, to: 200 }, '1d'), 140);
  assert.equal(logicalSpanDays({ from: 10, to: 50 }, '1w'), 280);
  assert.equal(logicalSpanDays({ from: 50, to: 10 }, '1w'), 0);

  // Standard 5Y series with 6M fan opens at 2M past + 1M future, well below the 260-day switch threshold
  const fullRange = buildInitialDailyRange(1250, 1376);
  assert.deepEqual(fullRange, { from: 1207, to: 1270 });
  assert.ok(logicalSpanDays(fullRange, '1d') < 260);

  // Short series without fan clamps from to 0 and adds 5-bar right margin
  assert.deepEqual(buildInitialDailyRange(20, 20), { from: 0, to: 24 });

  // Single candle series
  assert.deepEqual(buildInitialDailyRange(1, 1), { from: 0, to: 5 });

  // Hysteresis avoids thrashing between 180 and 260 days
  assert.equal(nextResolutionForSpan('1d', 220), '1d');
  assert.equal(nextResolutionForSpan('1w', 220), '1w');

  assert.equal(nextResolutionForSpan('1d', 261), '1w');
  assert.equal(nextResolutionForSpan('1w', 179), '1d');
});

test('buildTimeline merges candles and fan points without duplicating anchor date', () => {
  const timeline = buildTimeline(
    [{ time: '2026-12-16' }, { time: '2026-12-17' }, { time: '2026-12-18' }],
    [{ time: '2026-12-18' }, { time: '2026-12-21' }, { time: '2026-12-22' }],
  );
  assert.deepEqual(timeline, [
    '2026-12-16',
    '2026-12-17',
    '2026-12-18',
    '2026-12-21',
    '2026-12-22',
  ]);
  assert.deepEqual(buildTimeline([{ time: '2026-12-18' }], []), ['2026-12-18']);
});

test('mapLogicalRange preserves time span and empty margins across 1d and 1w', () => {
  const dailyTimes: string[] = [];
  const weeklyTimes: string[] = [];
  const start = Date.UTC(2026, 0, 5); // Monday
  for (let w = 0; w < 20; w += 1) {
    const mon = new Date(start + w * 7 * 86_400_000).toISOString().slice(0, 10);
    weeklyTimes.push(mon);
    for (let d = 0; d < 5; d += 1) {
      dailyTimes.push(new Date(start + (w * 7 + d) * 86_400_000).toISOString().slice(0, 10));
    }
  }

  // Interior range: week 4 Monday (index 20) to week 14 Monday (index 70)
  const toWeekly = mapLogicalRange(
    { from: 20, to: 70 },
    dailyTimes,
    '1d',
    weeklyTimes,
    '1w',
  );
  assert.ok(Math.abs(toWeekly.from - 4) < 1e-9);
  assert.ok(Math.abs(toWeekly.to - 14) < 1e-9);

  // Round-trip back to daily
  const backToDaily = mapLogicalRange(toWeekly, weeklyTimes, '1w', dailyTimes, '1d');
  assert.ok(Math.abs(backToDaily.from - 20) < 1e-9);
  assert.ok(Math.abs(backToDaily.to - 70) < 1e-9);

  // Out-of-bounds margins: 5 daily bars (= 7 days = 1 week) before start, 10 daily bars (= 14 days = 2 weeks) after end
  const lastDaily = dailyTimes.length - 1;
  const lastWeekly = weeklyTimes.length - 1;
  const withMargins = mapLogicalRange(
    { from: -5, to: lastDaily + 10 },
    dailyTimes,
    '1d',
    weeklyTimes,
    '1w',
  );
  assert.ok(Math.abs(withMargins.from - -1) < 1e-9);
  assert.ok(withMargins.to > lastWeekly + 1);
});

test('zoomLogicalRange zooms exponentially around the anchor and clamps span and anchor', () => {
  const opts = { sensitivityPx: 160, minSpan: 5, maxSpan: 200 };
  const initial = { from: 100, to: 200 }; // span = 100
  const anchorFraction = 0.7;
  const anchor = initial.from + (initial.to - initial.from) * anchorFraction; // 170

  // Dragging up (deltaY < 0) zooms in (reduces span) and keeps anchor fixed
  const zoomedIn = zoomLogicalRange(initial, anchorFraction, -80, opts);
  const inSpan = zoomedIn.to - zoomedIn.from;
  assert.ok(inSpan < 100);
  assert.ok(Math.abs(inSpan - 100 * Math.exp(-0.5)) < 1e-9);
  assert.ok(Math.abs(zoomedIn.from + inSpan * anchorFraction - anchor) < 1e-9);

  // Dragging down (deltaY > 0) zooms out (increases span) and keeps anchor fixed
  const zoomedOut = zoomLogicalRange(initial, anchorFraction, 80, opts);
  const outSpan = zoomedOut.to - zoomedOut.from;
  assert.ok(outSpan > 100);
  assert.ok(Math.abs(outSpan - 100 * Math.exp(0.5)) < 1e-9);
  assert.ok(Math.abs(zoomedOut.from + outSpan * anchorFraction - anchor) < 1e-9);

  // Zero movement returns range unchanged
  assert.equal(zoomLogicalRange(initial, anchorFraction, 0, opts), initial);

  // Degenerate ranges return unchanged
  const empty = { from: 50, to: 50 };
  assert.equal(zoomLogicalRange(empty, 0.5, -50, opts), empty);

  // Clamps to minSpan and maxSpan
  const clampedMin = zoomLogicalRange(initial, 0.5, -2000, opts);
  assert.equal(clampedMin.to - clampedMin.from, opts.minSpan);
  assert.ok(Math.abs((clampedMin.from + clampedMin.to) / 2 - 150) < 1e-9);

  const clampedMax = zoomLogicalRange(initial, 0.5, 2000, opts);
  assert.equal(clampedMax.to - clampedMax.from, opts.maxSpan);
  assert.ok(Math.abs((clampedMax.from + clampedMax.to) / 2 - 150) < 1e-9);

  // Clamps anchorFraction to [0, 1]
  const clampedLeft = zoomLogicalRange(initial, -0.5, -80, opts);
  assert.ok(Math.abs(clampedLeft.from - initial.from) < 1e-9);

  const clampedRight = zoomLogicalRange(initial, 1.5, -80, opts);
  assert.ok(Math.abs(clampedRight.to - initial.to) < 1e-9);
});

test('computeSmaSeries and sampleWeeklyLinePoints align with ISO week timestamps', () => {
  const daily: Candle[] = [
    { time: '2026-12-07', open: 10, high: 10, low: 10, close: 10 },
    { time: '2026-12-08', open: 20, high: 20, low: 20, close: 20 },
    { time: '2026-12-09', open: 30, high: 30, low: 30, close: 30 },
    { time: '2026-12-14', open: 40, high: 40, low: 40, close: 40 },
    { time: '2026-12-15', open: 50, high: 50, low: 50, close: 50 },
  ];
  assert.deepEqual(computeSmaSeries(daily, 6), []);
  const sma = computeSmaSeries(daily, 3);
  assert.deepEqual(sma, [
    { time: '2026-12-09', value: 20 },
    { time: '2026-12-14', value: 30 },
    { time: '2026-12-15', value: 40 },
  ]);
  assert.deepEqual(sampleWeeklyLinePoints(sma), [
    { time: '2026-12-09', value: 20 },
    { time: '2026-12-14', value: 40 },
  ]);

  const weekly = aggregateWeeklyCandles(daily);
  assert.deepEqual(
    sampleWeeklyMarkers(weekly, [
      { time: '2026-12-08', direction: 'long' },
      { time: '2026-12-09', direction: 'long' },
      { time: '2026-12-15', direction: 'short' },
    ]),
    [
      { time: '2026-12-07', direction: 'long' },
      { time: '2026-12-14', direction: 'short' },
    ],
  );
});

test('findDailyCandleTime and findWeeklyCandleTime map buy dates accurately', () => {
  const daily = [
    { time: '2026-12-07' }, // Mon
    { time: '2026-12-08' }, // Tue
    { time: '2026-12-11' }, // Fri
    { time: '2026-12-15' }, // Tue (Mon 2026-12-14 holiday)
    { time: '2026-12-18' }, // Fri
  ];

  // Empty & before range
  assert.equal(findDailyCandleTime([], '2026-12-08'), null);
  assert.equal(findDailyCandleTime(daily, '2026-12-06'), null);

  // Exact match
  assert.equal(findDailyCandleTime(daily, '2026-12-08'), '2026-12-08');
  assert.equal(findDailyCandleTime(daily, '2026-12-07'), '2026-12-07');

  // Weekend / holiday snap back to preceding trading bar
  assert.equal(findDailyCandleTime(daily, '2026-12-12'), '2026-12-11'); // Sat
  assert.equal(findDailyCandleTime(daily, '2026-12-14'), '2026-12-11'); // Mon holiday

  // Post-EOD date snaps to latest candle
  assert.equal(findDailyCandleTime(daily, '2026-12-23'), '2026-12-18');

  const weekly = [
    { time: '2026-12-07' }, // Week of Mon 2026-12-07
    { time: '2026-12-15' }, // Week of Mon 2026-12-14 (Monday holiday)
  ];

  assert.equal(findWeeklyCandleTime([], '2026-12-08'), null);
  assert.equal(findWeeklyCandleTime(weekly, '2026-12-06'), null);
  assert.equal(findWeeklyCandleTime(weekly, '2026-12-09'), '2026-12-07');
  // Monday holiday in the same ISO week matches Tuesday's weekly bar
  assert.equal(findWeeklyCandleTime(weekly, '2026-12-14'), '2026-12-15');
  assert.equal(findWeeklyCandleTime(weekly, '2026-12-18'), '2026-12-15');
  // Post-EOD date snaps to latest weekly bar
  assert.equal(findWeeklyCandleTime(weekly, '2026-12-23'), '2026-12-15');
});

test('sliceTrailingCloseSeries slices trailing 63 trading days and filters markers to window', () => {
  assert.equal(TRACKER_WINDOW_TRADING_DAYS, 63);
  assert.deepEqual(sliceTrailingCloseSeries([], []), { points: [], markers: [] });

  const candles: Candle[] = Array.from({ length: 80 }, (_, idx) => {
    const dt = new Date(Date.UTC(2026, 0, 1 + idx));
    const time = dt.toISOString().slice(0, 10);
    return {
      time,
      open: 100 + idx,
      high: 102 + idx,
      low: 99 + idx,
      close: 101 + idx,
    };
  });

  const startInWindow = candles[candles.length - 63].time;
  const beforeWindow = candles[candles.length - 64].time;
  const midWindow = candles[candles.length - 30].time;
  const endWindow = candles[candles.length - 1].time;
  const afterWindow = '2027-01-01';

  const markers: MarketSignalMarker[] = [
    { time: beforeWindow, direction: 'long' },
    { time: startInWindow, direction: 'short' },
    { time: midWindow, direction: 'long' },
    { time: endWindow, direction: 'short' },
    { time: afterWindow, direction: 'long' },
  ];

  const sliced = sliceTrailingCloseSeries(candles, markers);
  assert.equal(sliced.points.length, 63);
  assert.equal(sliced.points[0].time, startInWindow);
  assert.equal(sliced.points[0].value, candles[17].close);
  assert.equal(sliced.points[62].time, endWindow);
  assert.equal(sliced.points[62].value, candles[79].close);
  assert.deepEqual(sliced.markers, [
    { time: startInWindow, direction: 'short' },
    { time: midWindow, direction: 'long' },
    { time: endWindow, direction: 'short' },
  ]);

  const shortSlice = sliceTrailingCloseSeries(candles.slice(-10), markers);
  assert.equal(shortSlice.points.length, 10);
  assert.equal(shortSlice.points[0].time, candles[70].time);
  assert.deepEqual(shortSlice.markers, [{ time: endWindow, direction: 'short' }]);

  assert.deepEqual(sliceTrailingCloseSeries(candles, markers, 0), {
    points: [],
    markers: [],
  });
});

