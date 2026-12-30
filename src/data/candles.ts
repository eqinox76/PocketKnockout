import type { Candle, MarketSignalMarker } from '../types';

export type CandleResolution = '1d' | '1w';

export interface LogicalTimeRange {
  from: number;
  to: number;
}

const MS_PER_DAY = 86_400_000;
const SWITCH_TO_WEEKLY_DAYS = 260;
const SWITCH_TO_DAILY_DAYS = 180;
const DAYS_PER_BAR: Record<CandleResolution, number> = {
  '1d': 7 / 5,
  '1w': 7,
};

function parseIsoDateUtcMs(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function getIsoWeekKey(isoDate: string): string {
  const ms = parseIsoDateUtcMs(isoDate);
  const date = new Date(ms);
  const day = date.getUTCDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  const monday = new Date(ms + diffToMonday * MS_PER_DAY);
  return monday.toISOString().slice(0, 10);
}

export function logicalSpanDays(range: LogicalTimeRange, resolution: CandleResolution): number {
  return Math.max(0, (range.to - range.from) * DAYS_PER_BAR[resolution]);
}

export function buildTimeline(
  candles: readonly { time: string }[],
  fanPoints: readonly { time: string }[],
): string[] {
  const times: string[] = [];
  let i = 0;
  let j = 0;

  while (i < candles.length || j < fanPoints.length) {
    let next: string;
    if (j >= fanPoints.length || (i < candles.length && candles[i].time <= fanPoints[j].time)) {
      next = candles[i].time;
      i += 1;
    } else {
      next = fanPoints[j].time;
      j += 1;
    }
    if (times.length === 0 || times[times.length - 1] !== next) {
      times.push(next);
    }
  }

  return times;
}

function indexToUtcMs(index: number, times: readonly string[], stepDays: number): number {
  const lastIdx = times.length - 1;
  if (lastIdx < 0) return 0;
  if (index <= 0) {
    return parseIsoDateUtcMs(times[0]) + index * stepDays * MS_PER_DAY;
  }
  if (index >= lastIdx) {
    return parseIsoDateUtcMs(times[lastIdx]) + (index - lastIdx) * stepDays * MS_PER_DAY;
  }
  const lo = Math.floor(index);
  const loMs = parseIsoDateUtcMs(times[lo]);
  const hiMs = parseIsoDateUtcMs(times[lo + 1]);
  return loMs + (index - lo) * (hiMs - loMs);
}

function utcMsToIndex(ms: number, times: readonly string[], stepDays: number): number {
  const lastIdx = times.length - 1;
  if (lastIdx < 0) return 0;
  const firstMs = parseIsoDateUtcMs(times[0]);
  if (ms <= firstMs) {
    return (ms - firstMs) / (stepDays * MS_PER_DAY);
  }
  const lastMs = parseIsoDateUtcMs(times[lastIdx]);
  if (ms >= lastMs) {
    return lastIdx + (ms - lastMs) / (stepDays * MS_PER_DAY);
  }

  let lo = 0;
  let hi = lastIdx;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (parseIsoDateUtcMs(times[mid]) <= ms) lo = mid;
    else hi = mid;
  }

  const loMs = parseIsoDateUtcMs(times[lo]);
  const hiMs = parseIsoDateUtcMs(times[hi]);
  if (hiMs === loMs) return lo;
  return lo + (ms - loMs) / (hiMs - loMs);
}

export function mapLogicalRange(
  range: LogicalTimeRange,
  fromTimes: readonly string[],
  fromResolution: CandleResolution,
  toTimes: readonly string[],
  toResolution: CandleResolution,
): LogicalTimeRange {
  const fromStep = DAYS_PER_BAR[fromResolution];
  const toStep = DAYS_PER_BAR[toResolution];
  return {
    from: utcMsToIndex(indexToUtcMs(range.from, fromTimes, fromStep), toTimes, toStep),
    to: utcMsToIndex(indexToUtcMs(range.to, fromTimes, fromStep), toTimes, toStep),
  };
}

export interface ZoomLogicalRangeOptions {
  sensitivityPx: number;
  minSpan: number;
  maxSpan: number;
}

export function zoomLogicalRange(
  range: LogicalTimeRange,
  anchorFraction: number,
  deltaY: number,
  options: ZoomLogicalRangeOptions,
): LogicalTimeRange {
  const span = range.to - range.from;
  if (span <= 0 || !Number.isFinite(span) || deltaY === 0) {
    return range;
  }

  const clampedAnchor = Math.min(1, Math.max(0, anchorFraction));
  const anchor = range.from + span * clampedAnchor;
  const scale = Math.exp(deltaY / options.sensitivityPx);
  const clampedMax = Math.max(options.maxSpan, options.minSpan);
  const nextSpan = Math.min(clampedMax, Math.max(options.minSpan, span * scale));
  const from = anchor - nextSpan * clampedAnchor;
  return {
    from,
    to: from + nextSpan,
  };
}

const INITIAL_DAILY_PAST_BARS = 42;
const INITIAL_DAILY_FUTURE_BARS = 21;
const INITIAL_DAILY_EMPTY_MARGIN_BARS = 5;

export function buildInitialDailyRange(
  candleCount: number,
  timelineLength: number,
): LogicalTimeRange {
  const spotIdx = Math.max(0, candleCount - 1);
  const futureBars = Math.max(0, timelineLength - 1 - spotIdx);
  const rightBars =
    futureBars > 0
      ? Math.min(futureBars, INITIAL_DAILY_FUTURE_BARS)
      : INITIAL_DAILY_EMPTY_MARGIN_BARS;
  return {
    from: Math.max(0, spotIdx - INITIAL_DAILY_PAST_BARS),
    to: spotIdx + rightBars,
  };
}

export function nextResolutionForSpan(
  current: CandleResolution,
  spanDays: number,
): CandleResolution {
  if (current === '1d' && spanDays > SWITCH_TO_WEEKLY_DAYS) return '1w';
  if (current === '1w' && spanDays < SWITCH_TO_DAILY_DAYS) return '1d';
  return current;
}

export function aggregateWeeklyCandles(candles: readonly Candle[]): Candle[] {
  const result: Candle[] = [];
  let currentKey = '';
  let current: Candle | null = null;

  for (const candle of candles) {
    const weekKey = getIsoWeekKey(candle.time);
    if (weekKey !== currentKey || current === null) {
      currentKey = weekKey;
      current = {
        time: candle.time,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
      };
      result.push(current);
    } else {
      if (candle.high > current.high) current.high = candle.high;
      if (candle.low < current.low) current.low = candle.low;
      current.close = candle.close;
    }
  }

  return result;
}

export interface LinePoint {
  time: string;
  value: number;
}

export function computeSmaSeries(candles: readonly Candle[], period = 200): LinePoint[] {
  if (period < 1 || candles.length < period) return [];

  const result: LinePoint[] = [];
  let sum = 0;
  let validCount = 0;
  const values = new Array<number>(candles.length);

  for (let i = 0; i < candles.length; i += 1) {
    const close = candles[i].close;
    values[i] = close;
    if (Number.isFinite(close) && close > 0) {
      sum += close;
      validCount += 1;
    }

    if (i >= period) {
      const drop = values[i - period];
      if (Number.isFinite(drop) && drop > 0) {
        sum -= drop;
        validCount -= 1;
      }
    }

    if (i >= period - 1 && validCount === period) {
      result.push({ time: candles[i].time, value: sum / period });
    }
  }

  return result;
}

/**
 * Collapses daily line points to ISO weeks using the first trading day's timestamp
 * (matching aggregateWeeklyCandles) and the last value in that week.
 */
export function sampleWeeklyLinePoints(points: readonly LinePoint[]): LinePoint[] {
  const result: LinePoint[] = [];
  let currentKey = '';
  let current: LinePoint | null = null;

  for (const pt of points) {
    const weekKey = getIsoWeekKey(pt.time);
    if (weekKey !== currentKey || current === null) {
      currentKey = weekKey;
      current = { time: pt.time, value: pt.value };
      result.push(current);
    } else {
      current.value = pt.value;
    }
  }

  return result;
}

/**
 * Maps daily signal markers onto weekly candle timestamps by ISO week,
 * deduplicating same-direction markers within the same week.
 */
export function sampleWeeklyMarkers(
  weeklyCandles: readonly { time: string }[],
  dailyMarkers: readonly { time: string; direction: 'long' | 'short' }[],
): { time: string; direction: 'long' | 'short' }[] {
  if (weeklyCandles.length === 0 || dailyMarkers.length === 0) return [];

  const weekToCandleTime = new Map<string, string>();
  for (const c of weeklyCandles) {
    weekToCandleTime.set(getIsoWeekKey(c.time), c.time);
  }

  const seen = new Set<string>();
  const result: { time: string; direction: 'long' | 'short' }[] = [];
  for (const m of dailyMarkers) {
    const candleTime = weekToCandleTime.get(getIsoWeekKey(m.time));
    if (!candleTime) continue;
    const key = `${candleTime}:${m.direction}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ time: candleTime, direction: m.direction });
  }
  return result;
}

/**
 * Finds the daily candle time matching a buy date, snapping weekends,
 * holidays, or post-EOD dates back to the latest candle on or before buyDate.
 */
export function findDailyCandleTime(
  candles: readonly { time: string }[],
  buyDate: string,
): string | null {
  if (candles.length === 0 || buyDate < candles[0].time) return null;

  let lo = 0;
  let hi = candles.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (candles[mid].time <= buyDate) lo = mid;
    else hi = mid - 1;
  }

  return candles[lo].time;
}

/**
 * Finds the weekly candle time matching a buy date, checking the same ISO week
 * first (for Monday holidays where the week's bar starts Tuesday).
 */
export function findWeeklyCandleTime(
  weeklyCandles: readonly { time: string }[],
  buyDate: string,
): string | null {
  if (weeklyCandles.length === 0) return null;

  const targetWeek = getIsoWeekKey(buyDate);
  for (const candle of weeklyCandles) {
    if (getIsoWeekKey(candle.time) === targetWeek) {
      return candle.time;
    }
  }

  return findDailyCandleTime(weeklyCandles, buyDate);
}

export const TRACKER_WINDOW_TRADING_DAYS = 63;

/**
 * Slices the trailing tradingDays close prices and filters markers to that window.
 * Compute markers on the full candle history first so 200d SMA / 1Y vol rank stay exact.
 */
export function sliceTrailingCloseSeries(
  candles: readonly Candle[],
  markers: readonly MarketSignalMarker[],
  tradingDays = TRACKER_WINDOW_TRADING_DAYS,
): { points: LinePoint[]; markers: MarketSignalMarker[] } {
  if (candles.length === 0 || tradingDays <= 0) {
    return { points: [], markers: [] };
  }

  const slice = candles.slice(-tradingDays);
  const startTime = slice[0].time;
  const endTime = slice[slice.length - 1].time;

  return {
    points: slice.map((c) => ({ time: c.time, value: c.close })),
    markers: markers.filter((m) => m.time >= startTime && m.time <= endTime),
  };
}
