import type { CachedEod, Candle } from './types';

const HISTORY_KEY = 'pk.history.v1';
const EOD_KEY_PREFIX = 'pk.eod.v1.';
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isValidCandle(item: unknown): item is Candle {
  if (!item || typeof item !== 'object') return false;
  const c = item as Partial<Candle>;
  return (
    typeof c.time === 'string' &&
    ISO_DATE_RE.test(c.time) &&
    isPositiveFinite(c.open) &&
    isPositiveFinite(c.high) &&
    isPositiveFinite(c.low) &&
    isPositiveFinite(c.close)
  );
}

function isValidCachedEod(data: unknown): data is CachedEod {
  if (!data || typeof data !== 'object') return false;
  const d = data as Partial<CachedEod>;
  if (
    typeof d.eodThrough !== 'string' ||
    (d.eodThrough !== '' && !ISO_DATE_RE.test(d.eodThrough)) ||
    typeof d.fetchedAt !== 'number' ||
    !Number.isFinite(d.fetchedAt) ||
    !Array.isArray(d.candles) ||
    d.candles.length === 0
  ) {
    return false;
  }

  let prevTime = '';
  for (const item of d.candles) {
    if (!isValidCandle(item) || item.time <= prevTime) {
      return false;
    }
    prevTime = item.time;
  }

  return true;
}

export function loadHistory(
  validSymbols: ReadonlySet<string>,
  fallback: readonly string[],
): string[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [...fallback];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...fallback];

    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && validSymbols.has(item) && !seen.has(item)) {
        seen.add(item);
        result.push(item);
      }
    }
    return result.length > 0 ? result : [...fallback];
  } catch {
    return [...fallback];
  }
}

export function recordHistory(current: readonly string[], symbol: string): string[] {
  const next = [symbol, ...current.filter((s) => s !== symbol)];
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or private-mode errors
  }
  return next;
}

export function loadCachedEod(symbol: string): CachedEod | null {
  try {
    const raw = localStorage.getItem(`${EOD_KEY_PREFIX}${symbol}`);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidCachedEod(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveCachedEod(symbol: string, data: CachedEod): void {
  try {
    localStorage.setItem(`${EOD_KEY_PREFIX}${symbol}`, JSON.stringify(data));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function loadAllCachedEod(symbols: readonly string[]): Record<string, CachedEod> {
  const result: Record<string, CachedEod> = {};
  for (const symbol of symbols) {
    const cached = loadCachedEod(symbol);
    if (cached) {
      result[symbol] = cached;
    }
  }
  return result;
}
