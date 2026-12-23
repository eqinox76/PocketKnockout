import type { CachedEod, Candle } from '../types';

interface ExchangeDayInfo {
  isoDate: string;
  isTradingDay: boolean;
  latestTradingDate: string;
}

function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

function resolveTimeZone(preferred: string | undefined, fallback: string): string {
  if (typeof preferred === 'string' && preferred.length > 0 && isValidTimeZone(preferred)) {
    return preferred;
  }
  if (isValidTimeZone(fallback)) {
    return fallback;
  }
  return 'UTC';
}

function getDateParts(
  date: Date,
  timeZone: string,
): { year: string; month: string; day: string; weekday: string } {
  const safeTz = resolveTimeZone(timeZone, 'UTC');
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  }).formatToParts(date);

  let year = '';
  let month = '';
  let day = '';
  let weekday = '';

  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
    else if (part.type === 'weekday') weekday = part.value;
  }

  return { year, month, day, weekday };
}

export function formatDateInTimeZone(date: Date, timeZone: string): string {
  const { year, month, day } = getDateParts(date, timeZone);
  return `${year}-${month}-${day}`;
}

export function getExchangeDayInfo(now: Date, timeZone: string): ExchangeDayInfo {
  const { year, month, day, weekday } = getDateParts(now, timeZone);
  const isoDate = `${year}-${month}-${day}`;
  const isTradingDay = weekday !== 'Sat' && weekday !== 'Sun';

  if (isTradingDay) {
    return { isoDate, isTradingDay, latestTradingDate: isoDate };
  }

  const offsetDays = weekday === 'Sat' ? 1 : 2;
  const latestUtc = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day) - offsetDays));
  return {
    isoDate,
    isTradingDay,
    latestTradingDate: latestUtc.toISOString().slice(0, 10),
  };
}

export function shouldUpdateEod(
  cached: CachedEod | null,
  now: Date,
  timeZone: string,
): boolean {
  if (!cached || cached.candles.length === 0) return true;
  const { latestTradingDate } = getExchangeDayInfo(now, timeZone);
  return cached.eodThrough < latestTradingDate;
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function parseYahooChartResponse(
  payload: unknown,
  fallbackTz: string,
  nowMs: number,
): CachedEod {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Invalid Yahoo Finance response');
  }

  const chart = (payload as { chart?: unknown }).chart;
  if (!chart || typeof chart !== 'object') {
    throw new Error('Missing chart object in Yahoo Finance response');
  }

  const chartObj = chart as {
    error?: { description?: string; code?: string } | null;
    result?: unknown[];
  };

  if (chartObj.error) {
    const msg =
      chartObj.error.description ?? chartObj.error.code ?? 'Yahoo Finance returned an error';
    throw new Error(msg);
  }

  const first = Array.isArray(chartObj.result) ? chartObj.result[0] : undefined;
  if (!first || typeof first !== 'object') {
    throw new Error('No chart result in Yahoo Finance response');
  }

  const result = first as {
    meta?: {
      exchangeTimezoneName?: string;
      currentTradingPeriod?: {
        regular?: {
          start?: unknown;
          end?: unknown;
        };
      };
    };
    timestamp?: unknown[];
    indicators?: {
      quote?: Array<{
        open?: unknown[];
        high?: unknown[];
        low?: unknown[];
        close?: unknown[];
      }>;
    };
  };

  const tz = resolveTimeZone(result.meta?.exchangeTimezoneName, fallbackTz);
  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const quote = result.indicators?.quote?.[0];

  if (!quote || timestamps.length === 0) {
    throw new Error('No historical bars in Yahoo Finance response');
  }

  const byDate = new Map<string, Candle>();
  let latestNullDate = '';

  for (let i = 0; i < timestamps.length; i += 1) {
    const ts = timestamps[i];
    if (typeof ts !== 'number' || !Number.isFinite(ts)) {
      continue;
    }

    const open = quote.open?.[i];
    const high = quote.high?.[i];
    const low = quote.low?.[i];
    const close = quote.close?.[i];
    const date = new Date(ts * 1000);

    if (
      !isPositiveFinite(open) ||
      !isPositiveFinite(high) ||
      !isPositiveFinite(low) ||
      !isPositiveFinite(close)
    ) {
      const { year, month, day, weekday } = getDateParts(date, tz);
      if (weekday !== 'Sat' && weekday !== 'Sun') {
        const nullDate = `${year}-${month}-${day}`;
        if (nullDate > latestNullDate) latestNullDate = nullDate;
      }
      continue;
    }

    const time = formatDateInTimeZone(date, tz);
    byDate.set(time, {
      time,
      open,
      high: Math.max(open, high, low, close),
      low: Math.min(open, high, low, close),
      close,
    });
  }

  const candles = Array.from(byDate.values()).sort((a, b) => a.time.localeCompare(b.time));
  if (candles.length === 0) {
    throw new Error('No valid EOD candles in Yahoo Finance response');
  }

  const lastDate = candles[candles.length - 1].time;
  const todayInTz = formatDateInTimeZone(new Date(nowMs), tz);
  const regular = result.meta?.currentTradingPeriod?.regular;

  const isTodaySessionActive =
    lastDate === todayInTz &&
    typeof regular?.start === 'number' &&
    Number.isFinite(regular.start) &&
    typeof regular?.end === 'number' &&
    Number.isFinite(regular.end) &&
    formatDateInTimeZone(new Date(regular.start * 1000), tz) === todayInTz &&
    nowMs < regular.end * 1000;

  const eodThrough = isTodaySessionActive
    ? candles.length >= 2
      ? candles[candles.length - 2].time
      : ''
    : lastDate;

  const trailingNullDate = latestNullDate > lastDate ? latestNullDate : undefined;

  return {
    candles,
    eodThrough,
    fetchedAt: nowMs,
    ...(trailingNullDate ? { trailingNullDate } : {}),
  };
}
