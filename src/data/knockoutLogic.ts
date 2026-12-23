import type {
  CachedKnockouts,
  CachedSolvedKnockouts,
  Direction,
  IssuerId,
  KnockoutCert,
  PositionCertInfo,
  SolvedBarrier,
  VolatilityBand,
  VolatilityWindowKey,
} from '../types';

export const MAX_BARRIER_BUFFER_PCT = 0.01;

export interface RawKnockoutCandidate {
  isin: string;
  issuer: IssuerId;
  direction: Direction;
  koBarrier: number;
  leverage: number;
  bid: number;
  ask: number;
}

export interface RawPositionCert {
  isin: string;
  issuer: IssuerId;
  direction: Direction;
  koBarrier: number;
  leverage: number;
  bid: number | null;
  ask: number | null;
}

export interface BandTarget {
  bandKey: VolatilityWindowKey;
  direction: Direction;
  boundary: number;
  minBarrier: number;
  maxBarrier: number;
}

export interface UbsPendingPush {
  isin: string;
  koBarrier: number;
  leverage: number;
  bidSub: string;
  askSub: string;
}

const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{10}$/;
const HSBC_ROW_RE = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
const HSBC_ISIN_RE = /expandable-([A-Z]{2}[A-Z0-9]{10})-pre/;

export function filterKnockoutBands(bands: readonly VolatilityBand[]): VolatilityBand[] {
  return bands.filter(
    (band) =>
      !bands.some(
        (other) =>
          other.horizonDays < band.horizonDays && other.annualizedVol > band.annualizedVol,
      ),
  );
}

export function getBandTargetRanges(bands: readonly VolatilityBand[]): BandTarget[] {
  const targets: BandTarget[] = [];

  for (const band of bands) {
    if (Number.isFinite(band.upper) && band.upper > 0) {
      targets.push({
        bandKey: band.key,
        direction: 'short',
        boundary: band.upper,
        minBarrier: band.upper,
        maxBarrier: band.upper * (1 + MAX_BARRIER_BUFFER_PCT),
      });
    }

    if (Number.isFinite(band.lower) && band.lower > 0) {
      targets.push({
        bandKey: band.key,
        direction: 'long',
        boundary: band.lower,
        minBarrier: band.lower * (1 - MAX_BARRIER_BUFFER_PCT),
        maxBarrier: band.lower,
      });
    }
  }

  return targets;
}

export function getSolvedBarrierTargetRanges(barriers: readonly SolvedBarrier[]): BandTarget[] {
  const targets: BandTarget[] = [];

  for (const item of barriers) {
    if (!Number.isFinite(item.barrier) || item.barrier <= 0) continue;

    if (item.direction === 'short') {
      targets.push({
        bandKey: item.key,
        direction: 'short',
        boundary: item.barrier,
        minBarrier: item.barrier,
        maxBarrier: item.barrier * (1 + MAX_BARRIER_BUFFER_PCT),
      });
    } else {
      targets.push({
        bandKey: item.key,
        direction: 'long',
        boundary: item.barrier,
        minBarrier: item.barrier * (1 - MAX_BARRIER_BUFFER_PCT),
        maxBarrier: item.barrier,
      });
    }
  }

  return targets;
}

export function computeSpreadPct(bid: number, ask: number): number | null {
  if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask < bid) {
    return null;
  }
  return ((ask - bid) / ask) * 100;
}

export function selectBestKnockoutsForTargets(
  candidates: readonly RawKnockoutCandidate[],
  targets: readonly BandTarget[],
): KnockoutCert[] {
  const selected: KnockoutCert[] = [];

  for (const target of targets) {
    const byIsin = new Map<string, KnockoutCert>();

    for (const c of candidates) {
      if (c.direction !== target.direction) continue;
      if (!ISIN_RE.test(c.isin)) continue;
      if (!Number.isFinite(c.koBarrier) || c.koBarrier <= 0) continue;
      if (c.koBarrier < target.minBarrier || c.koBarrier > target.maxBarrier) continue;
      if (!Number.isFinite(c.leverage) || c.leverage <= 0) continue;

      const spreadPct = computeSpreadPct(c.bid, c.ask);
      if (spreadPct === null) continue;

      const existing = byIsin.get(c.isin);
      if (!existing || spreadPct < existing.spreadPct) {
        byIsin.set(c.isin, {
          isin: c.isin,
          issuer: c.issuer,
          bandKey: target.bandKey,
          direction: target.direction,
          leverage: c.leverage,
          koBarrier: c.koBarrier,
          bid: c.bid,
          ask: c.ask,
          spreadPct,
        });
      }
    }

    let best: KnockoutCert | null = null;
    for (const cert of byIsin.values()) {
      if (!best) {
        best = cert;
        continue;
      }

      if (cert.spreadPct < best.spreadPct) {
        best = cert;
      } else if (cert.spreadPct === best.spreadPct) {
        const certDist = Math.abs(cert.koBarrier - target.boundary);
        const bestDist = Math.abs(best.koBarrier - target.boundary);
        if (certDist < bestDist || (certDist === bestDist && cert.isin < best.isin)) {
          best = cert;
        }
      }
    }

    if (best) {
      selected.push(best);
    }
  }

  return selected;
}

export function selectBestKnockouts(
  candidates: readonly RawKnockoutCandidate[],
  bands: readonly VolatilityBand[],
): KnockoutCert[] {
  return selectBestKnockoutsForTargets(candidates, getBandTargetRanges(bands));
}

export function isKnockoutsFresh(
  cached: CachedKnockouts | null,
  asOf: string,
): boolean {
  return cached !== null && cached.asOf === asOf;
}

export function isSolvedKnockoutsFresh(
  cached: CachedSolvedKnockouts | null,
  asOf: string,
  paramsKey: string,
): boolean {
  return cached !== null && cached.asOf === asOf && cached.paramsKey === paramsKey;
}

export function parseGermanNumber(raw: string): number | null {
  const cleaned = raw
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\u00a0/g, ' ')
    .trim();

  if (!cleaned || /^(--|-|n\/a|k\.a\.)$/i.test(cleaned)) {
    return null;
  }

  const stripped = cleaned
    .replace(/(?:^|\s)(?:EUR|Euro|USD|CHF|GBP|Pkt\.?)(?=\s|$)/gi, '')
    .replace(/%/g, '')
    .replace(/\s+/g, '');

  if (!/^-?[\d.]+(?:,\d+)?$/.test(stripped)) {
    return null;
  }

  const normalized = stripped.replace(/\./g, '').replace(',', '.');
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

function collectStrings(node: unknown, out: string[]): void {
  if (typeof node === 'string') {
    if (node.includes('<tr')) out.push(node);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectStrings(item, out);
    return;
  }
  if (node && typeof node === 'object') {
    for (const value of Object.values(node)) collectStrings(value, out);
  }
}

function extractHsbcCell(rowHtml: string, field: string): string | null {
  const re = new RegExp(`id="cid\\d+${field}"[^>]*>([\\s\\S]*?)</td>`, 'i');
  const match = re.exec(rowHtml);
  return match ? match[1] : null;
}

export function parseHsbcUidlResponse(
  payload: unknown,
  expectedDirection: Direction,
): RawKnockoutCandidate[] {
  const uidlObj = parseHsbcUidlObject(payload);
  if (!uidlObj) return [];

  const htmlFragments: string[] = [];
  collectStrings(uidlObj, htmlFragments);

  const candidates: RawKnockoutCandidate[] = [];

  for (const html of htmlFragments) {
    HSBC_ROW_RE.lastIndex = 0;
    let rowMatch: RegExpExecArray | null;
    while ((rowMatch = HSBC_ROW_RE.exec(html)) !== null) {
      const rowHtml = rowMatch[1];
      const isinMatch = HSBC_ISIN_RE.exec(rowHtml);
      if (!isinMatch) continue;

      const isin = isinMatch[1];
      const optTypeRaw = extractHsbcCell(rowHtml, 'option_type');
      const expiryRaw = extractHsbcCell(rowHtml, 'expiry');
      const barrierRaw = extractHsbcCell(rowHtml, 'barrier');
      const bidRaw = extractHsbcCell(rowHtml, 'bid');
      const askRaw = extractHsbcCell(rowHtml, 'ask');
      const hebelRaw = extractHsbcCell(rowHtml, 'hebel');

      if (!optTypeRaw || !expiryRaw || !barrierRaw || !bidRaw || !askRaw || !hebelRaw) {
        continue;
      }

      const expiryText = expiryRaw.replace(/<[^>]*>/g, '').trim();
      if (!/open\s*end/i.test(expiryText)) continue;

      const optText = optTypeRaw.replace(/<[^>]*>/g, '').trim().toLowerCase();
      const direction: Direction | null =
        optText === 'call' ? 'long' : optText === 'put' ? 'short' : null;
      if (direction !== expectedDirection) continue;

      const koBarrier = parseGermanNumber(barrierRaw);
      const leverage = parseGermanNumber(hebelRaw);
      const bid = parseGermanNumber(bidRaw);
      const ask = parseGermanNumber(askRaw);

      if (
        koBarrier === null ||
        koBarrier <= 0 ||
        leverage === null ||
        leverage <= 0 ||
        bid === null ||
        ask === null ||
        computeSpreadPct(bid, ask) === null
      ) {
        continue;
      }

      candidates.push({
        isin,
        issuer: 'HSBC',
        direction,
        koBarrier,
        leverage,
        bid,
        ask,
      });
    }
  }

  return candidates;
}

export function parseSgSearchResponse(payload: unknown): RawKnockoutCandidate[] {
  if (!payload || typeof payload !== 'object') return [];
  const products = (payload as { Products?: unknown }).Products;
  if (!Array.isArray(products)) return [];

  const candidates: RawKnockoutCandidate[] = [];

  for (const item of products) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;

    if (p.MaturityDate != null || p.TodayBarrierHitDate != null) continue;

    const isin = typeof p.Isin === 'string' ? p.Isin.trim() : '';
    if (!ISIN_RE.test(isin)) continue;

    const putOrCall = typeof p.PutOrCall === 'string' ? p.PutOrCall.toLowerCase() : '';
    const direction: Direction | null =
      putOrCall === 'call' ? 'long' : putOrCall === 'put' ? 'short' : null;
    if (!direction) continue;

    const koBarrier = Number(p.BarrierTurboCertificate);
    const leverage = Number(p.CurrentLeverage);
    const bid = Number(p.Bid);
    const ask = Number(p.Offer);

    if (
      !Number.isFinite(koBarrier) ||
      koBarrier <= 0 ||
      !Number.isFinite(leverage) ||
      leverage <= 0 ||
      computeSpreadPct(bid, ask) === null
    ) {
      continue;
    }

    candidates.push({
      isin,
      issuer: 'SG',
      direction,
      koBarrier,
      leverage,
      bid,
      ask,
    });
  }

  return candidates;
}

function readNestedValue(obj: unknown): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  return (obj as { value?: unknown }).value;
}

function readUbsPushSub(cell: unknown): string | null {
  const inner = readNestedValue(cell);
  if (!inner || typeof inner !== 'object') return null;
  const meta = (inner as { pushMetaData?: unknown }).pushMetaData;
  if (!meta || typeof meta !== 'object') return null;
  const sub = (meta as { subscribeString?: unknown }).subscribeString;
  return typeof sub === 'string' && sub.length > 0 ? sub : null;
}

function readUbsQuoteValue(cell: unknown): number | null {
  const inner = readNestedValue(cell);
  if (!inner || typeof inner !== 'object') return null;
  const val = (inner as { value?: unknown }).value;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string') return parseGermanNumber(val);
  return null;
}

export function parseUbsListResponse(
  payload: unknown,
  direction: Direction,
): { candidates: RawKnockoutCandidate[]; pendingPush: UbsPendingPush[] } {
  const candidates: RawKnockoutCandidate[] = [];
  const pendingPush: UbsPendingPush[] = [];

  if (!payload || typeof payload !== 'object') {
    return { candidates, pendingPush };
  }

  const data = (payload as { data?: unknown }).data;
  if (!data || typeof data !== 'object') {
    return { candidates, pendingPush };
  }

  const rows = (data as { rows?: unknown }).rows;
  if (!Array.isArray(rows)) {
    return { candidates, pendingPush };
  }

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;

    const isinRaw = readNestedValue(r.isin);
    const isin = typeof isinRaw === 'string' ? isinRaw.trim() : '';
    if (!ISIN_RE.test(isin)) continue;

    const koRaw = readNestedValue(r.koLevelRefCurAbsolute);
    const levRaw = readNestedValue(r.leverage);
    const koBarrier =
      typeof koRaw === 'number'
        ? koRaw
        : typeof koRaw === 'string'
          ? parseGermanNumber(koRaw)
          : null;
    const leverage =
      typeof levRaw === 'number'
        ? levRaw
        : typeof levRaw === 'string'
          ? parseGermanNumber(levRaw)
          : null;

    if (koBarrier === null || koBarrier <= 0 || leverage === null || leverage <= 0) {
      continue;
    }

    const bid = readUbsQuoteValue(r.bid);
    const ask = readUbsQuoteValue(r.ask);

    if (bid !== null && ask !== null && computeSpreadPct(bid, ask) !== null) {
      candidates.push({
        isin,
        issuer: 'UBS',
        direction,
        koBarrier,
        leverage,
        bid,
        ask,
      });
      continue;
    }

    const bidSub = readUbsPushSub(r.bid);
    const askSub = readUbsPushSub(r.ask);
    if (bidSub && askSub) {
      pendingPush.push({ isin, koBarrier, leverage, bidSub, askSub });
    }
  }

  return { candidates, pendingPush };
}

export function parseVontobelSearchResponse(
  payload: unknown,
  productType: 2 | 5,
): RawKnockoutCandidate[] {
  if (!payload || typeof payload !== 'object') return [];
  const inner = (payload as { payload?: unknown }).payload;
  if (!inner || typeof inner !== 'object') return [];
  const items = (inner as { items?: unknown }).items;
  if (!Array.isArray(items)) return [];

  const candidates: RawKnockoutCandidate[] = [];

  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;

    let isin = typeof item.isin === 'string' ? item.isin.trim() : '';
    if (!isin && Array.isArray(item.primaryFeatures)) {
      for (const feat of item.primaryFeatures) {
        if (feat && typeof feat === 'object') {
          const maybeIsin = (feat as { isin?: unknown }).isin;
          if (typeof maybeIsin === 'string' && ISIN_RE.test(maybeIsin.trim())) {
            isin = maybeIsin.trim();
            break;
          }
        }
      }
    }
    if (!ISIN_RE.test(isin)) continue;

    const direction: Direction | null =
      item.direction === 1 ? 'long' : item.direction === 2 ? 'short' : null;
    if (!direction) continue;

    const koBarrier = Number(productType === 5 ? item.knockOut : item.stopLoss);
    const leverage = Number(item.leverage);
    const price = item.price && typeof item.price === 'object'
      ? (item.price as Record<string, unknown>)
      : null;
    const bid = price ? Number(price.bid) : Number.NaN;
    const ask = price ? Number(price.ask) : Number.NaN;

    if (
      !Number.isFinite(koBarrier) ||
      koBarrier <= 0 ||
      !Number.isFinite(leverage) ||
      leverage <= 0 ||
      computeSpreadPct(bid, ask) === null
    ) {
      continue;
    }

    candidates.push({
      isin,
      issuer: 'VON',
      direction,
      koBarrier,
      leverage,
      bid,
      ask,
    });
  }

  return candidates;
}

export function isPositionCertFresh(
  cached: PositionCertInfo | null,
  asOf: string,
): boolean {
  return cached !== null && cached.asOf === asOf;
}

function parseHsbcUidlObject(payload: unknown): unknown {
  try {
    if (typeof payload === 'string') {
      const outer = JSON.parse(payload) as { uidl?: unknown };
      return typeof outer.uidl === 'string' ? JSON.parse(outer.uidl) : outer;
    }
    if (payload && typeof payload === 'object') {
      const outer = payload as { uidl?: unknown };
      return typeof outer.uidl === 'string' ? JSON.parse(outer.uidl) : payload;
    }
  } catch {
    return null;
  }
  return null;
}

const HSBC_KV_ROW_RE =
  /<tr[^>]*>\s*<td[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>\s*<\/tr>/gi;

function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\u00a0/g, ' ')
    .trim();
}

export function parseHsbcSnapshotResponse(
  payload: unknown,
  expectedIsin: string,
): RawPositionCert | null {
  if (!ISIN_RE.test(expectedIsin)) return null;
  const uidlObj = parseHsbcUidlObject(payload);
  if (!uidlObj) return null;

  const htmlFragments: string[] = [];
  collectStrings(uidlObj, htmlFragments);
  if (htmlFragments.length === 0) return null;

  const serialized = JSON.stringify(uidlObj);
  if (!serialized.includes(expectedIsin)) return null;

  let koBarrier: number | null = null;
  let direction: Direction | null = null;
  let leverage: number | null = null;
  let bid: number | null = null;
  let ask: number | null = null;

  for (const html of htmlFragments) {
    HSBC_KV_ROW_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = HSBC_KV_ROW_RE.exec(html)) !== null) {
      const label = stripHtmlTags(match[1]);
      const valueHtml = match[2];

      if (koBarrier === null && /^(?:Knock-out-Barriere|Stop-Loss-Barriere)$/i.test(label)) {
        const parsed = parseGermanNumber(valueHtml);
        if (parsed !== null && parsed > 0) koBarrier = parsed;
      } else if (direction === null && /^Optionsscheintyp$/i.test(label)) {
        const text = stripHtmlTags(valueHtml).toLowerCase();
        if (text === 'call' || text === 'long') direction = 'long';
        else if (text === 'put' || text === 'short') direction = 'short';
      } else if (leverage === null && /^Hebel$/i.test(label)) {
        const parsed = parseGermanNumber(valueHtml);
        if (parsed !== null && parsed > 0) leverage = parsed;
      } else if (bid === null && /^Geldkurs\*?$/i.test(label)) {
        bid = parseGermanNumber(valueHtml);
      } else if (ask === null && /^Briefkurs\*?$/i.test(label)) {
        ask = parseGermanNumber(valueHtml);
      }
    }
  }

  if (direction === null || koBarrier === null || leverage === null) {
    return null;
  }

  const hasValidQuote =
    bid !== null && ask !== null && computeSpreadPct(bid, ask) !== null;

  return {
    isin: expectedIsin,
    issuer: 'HSBC',
    direction,
    koBarrier,
    leverage,
    bid: hasValidQuote ? bid : null,
    ask: hasValidQuote ? ask : null,
  };
}

function readUbsFieldString(obj: Record<string, unknown> | undefined, field: string): string | null {
  if (!obj) return null;
  const val = readNestedValue(obj[field]);
  return typeof val === 'string' ? val.trim() : null;
}

export function parseUbsDetailResponse(
  payload: unknown,
  expectedIsin: string,
): {
  cert: RawPositionCert | null;
  pendingPush: (UbsPendingPush & { direction: Direction }) | null;
} {
  if (!ISIN_RE.test(expectedIsin) || !payload || typeof payload !== 'object') {
    return { cert: null, pendingPush: null };
  }

  const data = (payload as { data?: Record<string, unknown> }).data;
  if (!data || typeof data !== 'object') {
    return { cert: null, pendingPush: null };
  }

  const left = data.instrumentDataLeft as { keyFacts?: { data?: Record<string, unknown> } } | undefined;
  const right = data.instrumentDataRight as { keyFigures?: { data?: Record<string, unknown> } } | undefined;
  const box = data.sellBuyBoxData as Record<string, unknown> | undefined;

  const keyFacts = left?.keyFacts?.data;
  const keyFigures = right?.keyFigures?.data;
  if (!keyFacts) {
    return { cert: null, pendingPush: null };
  }

  const actualIsin = readUbsFieldString(keyFacts, 'isin');
  if (actualIsin !== expectedIsin) {
    return { cert: null, pendingPush: null };
  }

  const typeText = readUbsFieldString(keyFacts, 'type') ?? '';
  const direction: Direction | null =
    /call|long/i.test(typeText) ? 'long' : /put|short/i.test(typeText) ? 'short' : null;
  if (!direction) {
    return { cert: null, pendingPush: null };
  }

  const koStr =
    readUbsFieldString(keyFacts, 'koLevelRefCurAbsolute') ??
    readUbsFieldString(keyFacts, 'financingLevelRefCurAbsolute');
  const levStr = readUbsFieldString(keyFigures, 'leverage');
  const koBarrier = koStr ? parseGermanNumber(koStr) : null;
  const leverage = levStr ? parseGermanNumber(levStr) : null;

  if (koBarrier === null || koBarrier <= 0 || leverage === null || leverage <= 0) {
    return { cert: null, pendingPush: null };
  }

  const bid = box ? readUbsQuoteValue(box.bid) : null;
  const ask = box ? readUbsQuoteValue(box.ask) : null;

  if (bid !== null && ask !== null && computeSpreadPct(bid, ask) !== null) {
    return {
      cert: {
        isin: expectedIsin,
        issuer: 'UBS',
        direction,
        koBarrier,
        leverage,
        bid,
        ask,
      },
      pendingPush: null,
    };
  }

  const bidSub = box ? readUbsPushSub(box.bid) : null;
  const askSub = box ? readUbsPushSub(box.ask) : null;

  return {
    cert: {
      isin: expectedIsin,
      issuer: 'UBS',
      direction,
      koBarrier,
      leverage,
      bid: null,
      ask: null,
    },
    pendingPush:
      bidSub && askSub
        ? { isin: expectedIsin, direction, koBarrier, leverage, bidSub, askSub }
        : null,
  };
}
