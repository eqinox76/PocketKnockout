import type { Candle } from '../types';

export type CandleResolution = '1d' | '1w';

const MS_PER_DAY = 86_400_000;
const SWITCH_TO_WEEKLY_DAYS = 260;
const SWITCH_TO_DAILY_DAYS = 180;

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

export function calendarSpanDays(fromIso: string, toIso: string): number {
  return Math.max(0, (parseIsoDateUtcMs(toIso) - parseIsoDateUtcMs(fromIso)) / MS_PER_DAY);
}

export function pickInitialResolution(candles: readonly Candle[]): CandleResolution {
  if (candles.length < 2) return '1d';
  const span = calendarSpanDays(candles[0].time, candles[candles.length - 1].time);
  return span > SWITCH_TO_WEEKLY_DAYS ? '1w' : '1d';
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
