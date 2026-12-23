import type {
  CachedEod,
  CachedFan,
  CachedKnockouts,
  CachedSolvedKnockouts,
  Candle,
  ChartOverlayMode,
  Direction,
  FanPoint,
  FinancingRatePreset,
  IssuerId,
  KnockoutCert,
  KoPosition,
  PositionCertInfo,
  SolverSettings,
  TargetPMode,
  VolatilityWindowKey,
} from './types';

const HISTORY_KEY = 'pk.history.v1';
const EOD_KEY_PREFIX = 'pk.eod.v2.';
const FAN_KEY_PREFIX = 'pk.fan.v1.';
const KO_KEY_PREFIX = 'pk.ko.v1.';
const M1_KO_KEY_PREFIX = 'pk.m1ko.v1.';
const POSITIONS_KEY_PREFIX = 'pk.positions.v1.';
const POS_CERT_KEY_PREFIX = 'pk.poscert.v1.';
const SOLVER_SETTINGS_KEY = 'pk.solver.v1';
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{10}$/;
const VALID_ISSUERS = new Set<IssuerId>(['HSBC', 'SG', 'UBS', 'VON']);
const VALID_WINDOWS = new Set<VolatilityWindowKey>(['1y', '1q', '1m']);
const VALID_DIRECTIONS = new Set<Direction>(['long', 'short']);
const VALID_TARGET_P_MODES = new Set<TargetPMode>(['auto', 0.05, 0.02, 0.01]);
const VALID_FINANCING_RATES = new Set<FinancingRatePreset>([0, 0.045, 0.07]);
const VALID_CHART_OVERLAYS = new Set<ChartOverlayMode>(['both', 'm1', 'sigma']);

export const DEFAULT_SOLVER_SETTINGS: SolverSettings = {
  targetPMode: 'auto',
  financingRate: 0.045,
  chartOverlay: 'both',
};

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
    (d.trailingNullDate !== undefined &&
      (typeof d.trailingNullDate !== 'string' || !ISO_DATE_RE.test(d.trailingNullDate))) ||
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

export function loadSolverSettings(): SolverSettings {
  try {
    const raw = localStorage.getItem(SOLVER_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SOLVER_SETTINGS };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_SOLVER_SETTINGS };
    const s = parsed as Partial<SolverSettings>;
    return {
      targetPMode:
        s.targetPMode !== undefined && VALID_TARGET_P_MODES.has(s.targetPMode)
          ? s.targetPMode
          : DEFAULT_SOLVER_SETTINGS.targetPMode,
      financingRate:
        s.financingRate !== undefined && VALID_FINANCING_RATES.has(s.financingRate)
          ? s.financingRate
          : DEFAULT_SOLVER_SETTINGS.financingRate,
      chartOverlay:
        s.chartOverlay !== undefined && VALID_CHART_OVERLAYS.has(s.chartOverlay)
          ? s.chartOverlay
          : DEFAULT_SOLVER_SETTINGS.chartOverlay,
    };
  } catch {
    return { ...DEFAULT_SOLVER_SETTINGS };
  }
}

export function saveSolverSettings(settings: SolverSettings): void {
  try {
    localStorage.setItem(SOLVER_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function isValidCachedSolvedKnockouts(data: unknown): data is CachedSolvedKnockouts {
  if (!data || typeof data !== 'object') return false;
  const d = data as Partial<CachedSolvedKnockouts>;
  if (
    typeof d.asOf !== 'string' ||
    !ISO_DATE_RE.test(d.asOf) ||
    typeof d.paramsKey !== 'string' ||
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

export function loadCachedSolvedKnockouts(symbol: string): CachedSolvedKnockouts | null {
  try {
    const raw = localStorage.getItem(`${M1_KO_KEY_PREFIX}${symbol}`);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidCachedSolvedKnockouts(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveCachedSolvedKnockouts(symbol: string, data: CachedSolvedKnockouts): void {
  try {
    localStorage.setItem(`${M1_KO_KEY_PREFIX}${symbol}`, JSON.stringify(data));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function normalizeIsin(raw: string): string | null {
  const normalized = raw.replace(/\s+/g, '').toUpperCase();
  return ISIN_RE.test(normalized) ? normalized : null;
}

export function parsePositionPrice(raw: string): number | null {
  const normalized = raw.replace(/\s+/g, '').replace(',', '.');
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  const value = Number(normalized);
  return isPositiveFinite(value) ? value : null;
}

export function isValidIsoDate(raw: string): boolean {
  if (!ISO_DATE_RE.test(raw)) return false;
  const [y, m, d] = raw.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function parseKoPosition(item: unknown): KoPosition | null {
  if (!item || typeof item !== 'object') return null;
  const p = item as Partial<KoPosition>;
  if (
    typeof p.id !== 'string' ||
    p.id.length === 0 ||
    typeof p.isin !== 'string' ||
    !ISIN_RE.test(p.isin) ||
    typeof p.buyDate !== 'string' ||
    !isValidIsoDate(p.buyDate) ||
    !isPositiveFinite(p.buyPrice)
  ) {
    return null;
  }

  let size = 1;
  if (p.size !== undefined) {
    if (!isPositiveFinite(p.size)) return null;
    size = p.size;
  }

  return {
    id: p.id,
    isin: p.isin,
    buyDate: p.buyDate,
    buyPrice: p.buyPrice,
    size,
  };
}

export function loadPositions(symbol: string): KoPosition[] {
  try {
    const raw = localStorage.getItem(`${POSITIONS_KEY_PREFIX}${symbol}`);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const seen = new Set<string>();
    const result: KoPosition[] = [];
    for (const item of parsed) {
      const pos = parseKoPosition(item);
      if (pos && !seen.has(pos.id)) {
        seen.add(pos.id);
        result.push(pos);
      }
    }
    return result;
  } catch {
    return [];
  }
}

export function savePositions(symbol: string, positions: readonly KoPosition[]): void {
  try {
    const key = `${POSITIONS_KEY_PREFIX}${symbol}`;
    if (positions.length === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(positions));
    }
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function isValidPositionCertInfo(data: unknown): data is PositionCertInfo {
  if (!data || typeof data !== 'object') return false;
  const c = data as Partial<PositionCertInfo>;
  if (
    typeof c.isin !== 'string' ||
    !ISIN_RE.test(c.isin) ||
    typeof c.issuer !== 'string' ||
    !VALID_ISSUERS.has(c.issuer as IssuerId) ||
    typeof c.direction !== 'string' ||
    !VALID_DIRECTIONS.has(c.direction as Direction) ||
    !isPositiveFinite(c.leverage) ||
    !isPositiveFinite(c.koBarrier) ||
    typeof c.asOf !== 'string' ||
    !isValidIsoDate(c.asOf) ||
    typeof c.fetchedAt !== 'number' ||
    !Number.isFinite(c.fetchedAt)
  ) {
    return false;
  }

  const allNull = c.bid === null && c.ask === null && c.spreadPct === null;
  const allValid =
    isPositiveFinite(c.bid) &&
    isPositiveFinite(c.ask) &&
    c.ask >= c.bid &&
    typeof c.spreadPct === 'number' &&
    Number.isFinite(c.spreadPct) &&
    c.spreadPct >= 0;

  return allNull || allValid;
}

export function loadPositionCert(isin: string): PositionCertInfo | null {
  try {
    const raw = localStorage.getItem(`${POS_CERT_KEY_PREFIX}${isin}`);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidPositionCertInfo(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function savePositionCert(info: PositionCertInfo): void {
  try {
    localStorage.setItem(`${POS_CERT_KEY_PREFIX}${info.isin}`, JSON.stringify(info));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}
