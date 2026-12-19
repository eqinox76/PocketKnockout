import type {
  CachedEod,
  CachedFan,
  CachedKnockouts,
  Candle,
  Direction,
  FanPoint,
  IssuerId,
  KnockoutCert,
  VolatilityWindowKey,
} from './types';

const HISTORY_KEY = 'pk.history.v1';
const EOD_KEY_PREFIX = 'pk.eod.v2.';
const FAN_KEY_PREFIX = 'pk.fan.v1.';
const KO_KEY_PREFIX = 'pk.ko.v1.';
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{10}$/;
const VALID_ISSUERS = new Set<IssuerId>(['HSBC', 'SG', 'UBS', 'VON']);
const VALID_WINDOWS = new Set<VolatilityWindowKey>(['1y', '1q', '1m']);
const VALID_DIRECTIONS = new Set<Direction>(['long', 'short']);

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

function isValidFanPoint(item: unknown): item is FanPoint {
  if (!item || typeof item !== 'object') return false;
  const p = item as Partial<FanPoint>;
  return (
    typeof p.time === 'string' &&
    ISO_DATE_RE.test(p.time) &&
    isPositiveFinite(p.p05) &&
    isPositiveFinite(p.p25) &&
    isPositiveFinite(p.p50) &&
    isPositiveFinite(p.p75) &&
    isPositiveFinite(p.p95) &&
    p.p05 <= p.p25 &&
    p.p25 <= p.p50 &&
    p.p50 <= p.p75 &&
    p.p75 <= p.p95
  );
}

function isValidCachedFan(data: unknown): data is CachedFan {
  if (!data || typeof data !== 'object') return false;
  const d = data as Partial<CachedFan>;
  if (
    typeof d.asOf !== 'string' ||
    !ISO_DATE_RE.test(d.asOf) ||
    !isPositiveFinite(d.sourceCount) ||
    !isPositiveFinite(d.horizonDays) ||
    !isPositiveFinite(d.runs) ||
    !isPositiveFinite(d.blockSize) ||
    !Array.isArray(d.points) ||
    d.points.length < 2
  ) {
    return false;
  }

  let prevTime = '';
  for (const item of d.points) {
    if (!isValidFanPoint(item) || item.time <= prevTime) {
      return false;
    }
    prevTime = item.time;
  }

  return true;
}

export function loadCachedFan(symbol: string): CachedFan | null {
  try {
    const raw = localStorage.getItem(`${FAN_KEY_PREFIX}${symbol}`);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidCachedFan(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveCachedFan(symbol: string, data: CachedFan): void {
  try {
    localStorage.setItem(`${FAN_KEY_PREFIX}${symbol}`, JSON.stringify(data));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function isValidKnockoutCert(item: unknown): item is KnockoutCert {
  if (!item || typeof item !== 'object') return false;
  const c = item as Partial<KnockoutCert>;
  return (
    typeof c.isin === 'string' &&
    ISIN_RE.test(c.isin) &&
    typeof c.issuer === 'string' &&
    VALID_ISSUERS.has(c.issuer as IssuerId) &&
    typeof c.bandKey === 'string' &&
    VALID_WINDOWS.has(c.bandKey as VolatilityWindowKey) &&
    typeof c.direction === 'string' &&
    VALID_DIRECTIONS.has(c.direction as Direction) &&
    isPositiveFinite(c.leverage) &&
    isPositiveFinite(c.koBarrier) &&
    isPositiveFinite(c.bid) &&
    isPositiveFinite(c.ask) &&
    c.ask >= c.bid &&
    typeof c.spreadPct === 'number' &&
    Number.isFinite(c.spreadPct) &&
    c.spreadPct >= 0
  );
}

function isValidCachedKnockouts(data: unknown): data is CachedKnockouts {
  if (!data || typeof data !== 'object') return false;
  const d = data as Partial<CachedKnockouts>;
  if (
    typeof d.asOf !== 'string' ||
    !ISO_DATE_RE.test(d.asOf) ||
    typeof d.fetchedAt !== 'number' ||
    !Number.isFinite(d.fetchedAt) ||
    !Array.isArray(d.certs)
  ) {
    return false;
  }

  for (const item of d.certs) {
    if (!isValidKnockoutCert(item)) return false;
  }

  return true;
}

export function loadCachedKnockouts(symbol: string): CachedKnockouts | null {
  try {
    const raw = localStorage.getItem(`${KO_KEY_PREFIX}${symbol}`);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidCachedKnockouts(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveCachedKnockouts(symbol: string, data: CachedKnockouts): void {
  try {
    localStorage.setItem(`${KO_KEY_PREFIX}${symbol}`, JSON.stringify(data));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}
