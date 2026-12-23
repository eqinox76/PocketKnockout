import { CapacitorHttp } from '@capacitor/core';
import type {
  CachedKnockouts,
  Direction,
  KnockoutCert,
  PositionCertInfo,
  SymbolDef,
  VolatilityBand,
} from '../types';
import {
  computeSpreadPct,
  getBandTargetRanges,
  parseGermanNumber,
  parseHsbcSnapshotResponse,
  parseHsbcUidlResponse,
  parseSgSearchResponse,
  parseUbsDetailResponse,
  parseUbsListResponse,
  parseVontobelSearchResponse,
  selectBestKnockoutsForTargets,
  type BandTarget,
  type RawKnockoutCandidate,
  type RawPositionCert,
  type UbsPendingPush,
} from './knockoutLogic';

const USER_AGENT =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const TIMEOUT_MS = 8_000;
const PAGE_SIZE = 50;

const HSBC_ORIGIN = 'https://www.hsbc-zertifikate.de';
const HSBC_PAGE_URL = `${HSBC_ORIGIN}/home/produkte/hebelprodukte/knock-out-produkte.html`;
const HSBC_COMPONENTS = encodeURIComponent(
  btoa("filter:ResponsiveFilteredTable('PageKnockOut')"),
);
const HSBC_PAGEPATH = encodeURIComponent(HSBC_PAGE_URL);
const HSBC_DETAIL_PAGE_URL = `${HSBC_ORIGIN}/home/details`;
const HSBC_DETAIL_COMPONENTS = encodeURIComponent(
  btoa("isin:ResponsiveSnapshotComponent('false')"),
);
const HSBC_DETAIL_PAGEPATH = encodeURIComponent(HSBC_DETAIL_PAGE_URL);

const SG_SEARCH_URL = 'https://www.sg-zertifikate.de/EmcWebApi/api/ProductSearch/Search';
const SG_OPEN_END_TYPES = [47, 45] as const;

const VONTOBEL_SEARCH_URL = 'https://markets.vontobel.com/api/v1/products/search?c=de-de';
const VONTOBEL_OPEN_END_SPECS: readonly { productType: 5 | 2; barrierProp: 10 | 9 }[] = [
  { productType: 5, barrierProp: 10 },
  { productType: 2, barrierProp: 9 },
];

const UBS_DISCLAIMER_URL = 'https://keyinvest-de.ubs.com/disclaimer/disclaimer-page/accept';
const UBS_LIST_URL = 'https://keyinvest-de.ubs.com/api/v2/page-api/product/list';
const UBS_DETAIL_URL = 'https://keyinvest-de.ubs.com/api/v2/page-api/product/detail/index/isin';
const UBS_WS_URL = 'wss://solvians-push1.ubs.com/websocket';
const UBS_WS_TIMEOUT_MS = 2_500;

let ubsCookieHeader: string | null = null;

function formatBound(value: number, decimals: number): string {
  return value.toFixed(Math.max(0, decimals));
}

function parseJsonPayload(data: unknown): unknown {
  return typeof data === 'string' ? JSON.parse(data) : data;
}

function extractCookieHeader(headers: Record<string, string>): string | null {
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === 'set-cookie');
  const rawSetCookie = entry?.[1];
  if (!rawSetCookie) return null;

  const parts = rawSetCookie
    .split(/,(?=[^;,=\s]+=[^;,]*)/)
    .map((segment) => segment.split(';')[0]?.trim() ?? '')
    .filter((pair) => pair.includes('='));

  return parts.length > 0 ? parts.join('; ') : null;
}

async function collectSettled<T>(tasks: readonly Promise<T[]>[]): Promise<T[]> {
  const results = await Promise.allSettled(tasks);
  const out: T[] = [];
  let firstError: unknown = null;

  for (const res of results) {
    if (res.status === 'fulfilled') out.push(...res.value);
    else if (firstError === null) firstError = res.reason;
  }

  if (out.length === 0 && firstError !== null) throw firstError;
  return out;
}

async function fetchHsbcTarget(
  symbolDef: SymbolDef,
  target: BandTarget,
): Promise<RawKnockoutCandidate[]> {
  const hsbcId = symbolDef.issuers.hsbc;
  if (!hsbcId) return [];

  const now = Date.now();
  const dirFlag = target.direction === 'long' ? 'is-call' : 'is-put';
  const min = formatBound(target.minBarrier, symbolDef.decimals);
  const max = formatBound(target.maxBarrier, symbolDef.decimals);
  const vLoc = encodeURIComponent(
    `${HSBC_PAGE_URL}#!/filter:underlyings=${encodeURIComponent(hsbcId)}/category=OpenEndTurbo,MiniCert,SmartMiniCert,XEndlosTurbos/${dirFlag}/barrier_from=${min};barrier_to=${max}/pn=0;ps=${PAGE_SIZE}`,
  );

  const url = `${HSBC_ORIGIN}/web-htde-tip-zertifikate-main/?components=${HSBC_COMPONENTS}&pagepath=${HSBC_PAGEPATH}&ctx=&v-${now}`;
  const body = `v-browserDetails=1&theme=hsbc&v-appId=myApp&v-sh=900&v-sw=1440&v-cw=1440&v-ch=900&v-curdate=${now}&v-tzo=-60&v-dstd=0&v-rtzo=-60&v-dston=false&v-vw=1440&v-vh=900&v-loc=${vLoc}`;

  const response = await CapacitorHttp.post({
    url,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: HSBC_ORIGIN,
      Referer: HSBC_PAGE_URL,
      'User-Agent': USER_AGENT,
    },
    data: body,
    connectTimeout: TIMEOUT_MS,
    readTimeout: TIMEOUT_MS,
  });

  if (response.status < 200 || response.status >= 300) {
    throw new Error(`HSBC HTTP ${response.status}`);
  }

  return parseHsbcUidlResponse(response.data, target.direction);
}

function fetchHsbcForTargets(
  symbolDef: SymbolDef,
  targets: readonly BandTarget[],
): Promise<RawKnockoutCandidate[]> {
  return collectSettled(targets.map((t) => fetchHsbcTarget(symbolDef, t)));
}

function fetchSgForTargets(
  symbolDef: SymbolDef,
  targets: readonly BandTarget[],
): Promise<RawKnockoutCandidate[]> {
  const sgId = symbolDef.issuers.sg;
  if (sgId === undefined) return Promise.resolve([]);

  const tasks: Promise<RawKnockoutCandidate[]>[] = [];

  for (const target of targets) {
    const callPut = target.direction === 'long' ? 0 : 1;
    const min = formatBound(target.minBarrier, symbolDef.decimals);
    const max = formatBound(target.maxBarrier, symbolDef.decimals);

    for (const classId of SG_OPEN_END_TYPES) {
      const url = `${SG_SEARCH_URL}?AssetId=${sgId}&ProductClassificationId=${classId}&CallPutRadio=${callPut}&Barrier1From=${min}&Barrier1To=${max}&PageNum=1&PageSize=${PAGE_SIZE}`;
      tasks.push(
        CapacitorHttp.get({
          url,
          headers: {
            Accept: 'application/json',
            'User-Agent': USER_AGENT,
          },
          connectTimeout: TIMEOUT_MS,
          readTimeout: TIMEOUT_MS,
        }).then((response) => {
          if (response.status < 200 || response.status >= 300) {
            throw new Error(`SG HTTP ${response.status}`);
          }
          return parseSgSearchResponse(parseJsonPayload(response.data));
        }),
      );
    }
  }

  return collectSettled(tasks);
}

function fetchVontobelForTargets(
  symbolDef: SymbolDef,
  targets: readonly BandTarget[],
): Promise<RawKnockoutCandidate[]> {
  const vontobelId = symbolDef.issuers.vontobel;
  if (vontobelId === undefined) return Promise.resolve([]);

  const tasks: Promise<RawKnockoutCandidate[]>[] = [];

  for (const target of targets) {
    const dirKey = target.direction === 'long' ? 1 : 2;
    const min = Number(formatBound(target.minBarrier, symbolDef.decimals));
    const max = Number(formatBound(target.maxBarrier, symbolDef.decimals));

    for (const spec of VONTOBEL_OPEN_END_SPECS) {
      tasks.push(
        CapacitorHttp.post({
          url: VONTOBEL_SEARCH_URL,
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'User-Agent': USER_AGENT,
          },
          data: {
            productType: spec.productType,
            page: 0,
            pageSize: PAGE_SIZE,
            filters: [
              { property: 1, selectedItems: [{ key: vontobelId }] },
              { property: 4, selectedItem: { key: dirKey } },
              { property: spec.barrierProp, selectedItem: { min, max } },
            ],
          },
          connectTimeout: TIMEOUT_MS,
          readTimeout: TIMEOUT_MS,
        }).then((response) => {
          if (response.status < 200 || response.status >= 300) {
            throw new Error(`Vontobel HTTP ${response.status}`);
          }
          return parseVontobelSearchResponse(parseJsonPayload(response.data), spec.productType);
        }),
      );
    }
  }

  return collectSettled(tasks);
}

async function ensureUbsCookie(): Promise<string> {
  if (ubsCookieHeader) return ubsCookieHeader;

  const response = await CapacitorHttp.get({
    url: UBS_DISCLAIMER_URL,
    disableRedirects: true,
    headers: {
      'User-Agent': USER_AGENT,
    },
    connectTimeout: TIMEOUT_MS,
    readTimeout: TIMEOUT_MS,
  });

  const cookie = extractCookieHeader(response.headers);
  if (!cookie) {
    throw new Error(`UBS disclaimer cookie missing (HTTP ${response.status})`);
  }

  ubsCookieHeader = cookie;
  return cookie;
}

function readWsQuoteNumber(msg: Record<string, unknown>): number | null {
  for (const key of ['value', 'price', 'v']) {
    const val = msg[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string') {
      const parsed = parseGermanNumber(val);
      if (parsed !== null) return parsed;
    }
  }
  return null;
}

async function fetchUbsPushQuotes(
  items: readonly (UbsPendingPush & { direction: Direction })[],
): Promise<RawKnockoutCandidate[]> {
  if (items.length === 0 || typeof WebSocket === 'undefined') return [];

  const subSet = new Set<string>();
  const capped = items.slice(0, 60);
  for (const item of capped) {
    subSet.add(item.bidSub);
    subSet.add(item.askSub);
  }
  const quotes = new Map<string, number>();

  await new Promise<void>((resolve) => {
    let settled = false;
    let ws: WebSocket | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (ws) {
        try {
          ws.close();
        } catch {
          // Ignore close errors
        }
      }
      resolve();
    };

    const timer = window.setTimeout(finish, UBS_WS_TIMEOUT_MS);

    try {
      ws = new WebSocket(UBS_WS_URL);
      ws.onopen = () => {
        ws?.send(
          JSON.stringify({
            application: 'de',
            user: 'ubs-keyinvest',
            subscribe: Array.from(subSet),
          }),
        );
      };
      ws.onmessage = (event) => {
        try {
          const raw = typeof event.data === 'string' ? JSON.parse(event.data) : null;
          if (!raw || typeof raw !== 'object') return;
          const entries = Array.isArray(raw) ? raw : [raw];
          for (const entry of entries) {
            if (!entry || typeof entry !== 'object') continue;
            const rec = entry as Record<string, unknown>;
            const id =
              typeof rec.subscribeString === 'string'
                ? rec.subscribeString
                : typeof rec.id === 'string'
                  ? rec.id
                  : null;
            const val = readWsQuoteNumber(rec);
            if (id && val !== null && val > 0) {
              quotes.set(id, val);
            }
          }
          if (quotes.size >= subSet.size) finish();
        } catch {
          // Ignore non-JSON push frames
        }
      };
      ws.onerror = finish;
      ws.onclose = finish;
    } catch {
      finish();
    }
  });

  const resolved: RawKnockoutCandidate[] = [];
  for (const item of capped) {
    const bid = quotes.get(item.bidSub);
    const ask = quotes.get(item.askSub);
    if (bid !== undefined && ask !== undefined && computeSpreadPct(bid, ask) !== null) {
      resolved.push({
        isin: item.isin,
        issuer: 'UBS',
        direction: item.direction,
        koBarrier: item.koBarrier,
        leverage: item.leverage,
        bid,
        ask,
      });
    }
  }
  return resolved;
}

async function fetchUbsForTargets(
  symbolDef: SymbolDef,
  targets: readonly BandTarget[],
): Promise<RawKnockoutCandidate[]> {
  const ubsId = symbolDef.issuers.ubs;
  if (ubsId === undefined) return [];

  const cookie = await ensureUbsCookie();
  const productTypes =
    symbolDef.symbol === 'DAX'
      ? ['OpenEndTurbos', 'XOpenEndTurbos', 'MiniFutures']
      : ['OpenEndTurbos', 'MiniFutures'];

  const tasks: Promise<{
    direction: Direction;
    candidates: RawKnockoutCandidate[];
    pendingPush: UbsPendingPush[];
  }>[] = [];

  for (const target of targets) {
    const dir = target.direction === 'long' ? 'call' : 'put';
    const min = formatBound(target.minBarrier, symbolDef.decimals);
    const max = formatBound(target.maxBarrier, symbolDef.decimals);

    for (const productType of productTypes) {
      const url = `${UBS_LIST_URL}?productType=${productType}&underlying=${ubsId}&formattedDirection=${dir}&koLevelRefCurAbsolute-start=${min}&koLevelRefCurAbsolute-end=${max}&page=1&pageSize=${PAGE_SIZE}`;
      tasks.push(
        CapacitorHttp.get({
          url,
          headers: {
            Accept: 'application/json',
            Cookie: cookie,
            'User-Agent': USER_AGENT,
          },
          connectTimeout: TIMEOUT_MS,
          readTimeout: TIMEOUT_MS,
        }).then((response) => {
          if (response.status < 200 || response.status >= 300) {
            throw new Error(`UBS HTTP ${response.status}`);
          }
          const payload = parseJsonPayload(response.data);
          if (
            payload &&
            typeof payload === 'object' &&
            (payload as { disclaimerAcceptanceRequired?: boolean }).disclaimerAcceptanceRequired
          ) {
            ubsCookieHeader = null;
            throw new Error('UBS disclaimer cookie expired');
          }
          const parsed = parseUbsListResponse(payload, target.direction);
          return { direction: target.direction, ...parsed };
        }),
      );
    }
  }

  const results = await Promise.allSettled(tasks);
  const out: RawKnockoutCandidate[] = [];
  const pending: (UbsPendingPush & { direction: Direction })[] = [];
  let firstError: unknown = null;

  for (const res of results) {
    if (res.status === 'fulfilled') {
      out.push(...res.value.candidates);
      for (const item of res.value.pendingPush) {
        pending.push({ ...item, direction: res.value.direction });
      }
    } else if (firstError === null) {
      firstError = res.reason;
    }
  }

  if (out.length === 0 && pending.length === 0 && firstError !== null) {
    throw firstError;
  }

  if (pending.length > 0) {
    const pushed = await fetchUbsPushQuotes(pending);
    out.push(...pushed);
  }

  return out;
}

export async function fetchKnockoutsForTargets(
  symbolDef: SymbolDef,
  targets: readonly BandTarget[],
): Promise<KnockoutCert[]> {
  if (targets.length === 0) return [];

  const tasks: Promise<RawKnockoutCandidate[]>[] = [];
  if (symbolDef.issuers.hsbc) {
    tasks.push(fetchHsbcForTargets(symbolDef, targets));
  }
  if (symbolDef.issuers.sg !== undefined) {
    tasks.push(fetchSgForTargets(symbolDef, targets));
  }
  if (symbolDef.issuers.vontobel !== undefined) {
    tasks.push(fetchVontobelForTargets(symbolDef, targets));
  }
  if (symbolDef.issuers.ubs !== undefined) {
    tasks.push(fetchUbsForTargets(symbolDef, targets));
  }
  if (tasks.length === 0) return [];

  const results = await Promise.allSettled(tasks);

  const allCandidates: RawKnockoutCandidate[] = [];
  let firstError: unknown = null;
  let fulfilledCount = 0;

  for (const res of results) {
    if (res.status === 'fulfilled') {
      fulfilledCount += 1;
      allCandidates.push(...res.value);
    } else if (firstError === null) {
      firstError = res.reason;
    }
  }

  if (fulfilledCount === 0 && firstError !== null) {
    throw firstError instanceof Error ? firstError : new Error('Failed to fetch KO certificates');
  }

  return selectBestKnockoutsForTargets(allCandidates, targets);
}

export async function fetchKnockoutsForBands(
  symbolDef: SymbolDef,
  bands: readonly VolatilityBand[],
  asOf: string,
): Promise<CachedKnockouts> {
  const targets = getBandTargetRanges(bands);
  const certs = await fetchKnockoutsForTargets(symbolDef, targets);
  return {
    asOf,
    fetchedAt: Date.now(),
    certs,
  };
}

async function fetchSgByIsin(isin: string): Promise<RawPositionCert | null> {
  const url = `${SG_SEARCH_URL}?FreeText=${encodeURIComponent(isin)}&PageNum=1&PageSize=5`;
  const response = await CapacitorHttp.get({
    url,
    headers: {
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    },
    connectTimeout: TIMEOUT_MS,
    readTimeout: TIMEOUT_MS,
  });

  if (response.status < 200 || response.status >= 300) {
    throw new Error(`SG HTTP ${response.status}`);
  }

  const parsed = parseSgSearchResponse(parseJsonPayload(response.data));
  return parsed.find((c) => c.isin === isin) ?? null;
}

async function fetchVontobelByIsin(isin: string): Promise<RawPositionCert | null> {
  const results = await Promise.allSettled(
    VONTOBEL_OPEN_END_SPECS.map((spec) =>
      CapacitorHttp.post({
        url: VONTOBEL_SEARCH_URL,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': USER_AGENT,
        },
        data: {
          productType: spec.productType,
          page: 0,
          pageSize: 5,
          query: isin,
        },
        connectTimeout: TIMEOUT_MS,
        readTimeout: TIMEOUT_MS,
      }).then((response) => {
        if (response.status < 200 || response.status >= 300) {
          throw new Error(`Vontobel HTTP ${response.status}`);
        }
        return parseVontobelSearchResponse(parseJsonPayload(response.data), spec.productType);
      }),
    ),
  );

  for (const res of results) {
    if (res.status !== 'fulfilled') continue;
    const match = res.value.find((c) => c.isin === isin);
    if (match) return match;
  }

  return null;
}

async function fetchUbsByIsin(isin: string): Promise<RawPositionCert | null> {
  const cookie = await ensureUbsCookie();
  const response = await CapacitorHttp.get({
    url: `${UBS_DETAIL_URL}/${encodeURIComponent(isin)}`,
    headers: {
      Accept: 'application/json',
      Cookie: cookie,
      'User-Agent': USER_AGENT,
    },
    connectTimeout: TIMEOUT_MS,
    readTimeout: TIMEOUT_MS,
  });

  if (response.status < 200 || response.status >= 300) {
    throw new Error(`UBS HTTP ${response.status}`);
  }

  const payload = parseJsonPayload(response.data);
  if (
    payload &&
    typeof payload === 'object' &&
    (payload as { disclaimerAcceptanceRequired?: boolean }).disclaimerAcceptanceRequired
  ) {
    ubsCookieHeader = null;
    throw new Error('UBS disclaimer cookie expired');
  }

  const parsed = parseUbsDetailResponse(payload, isin);
  if (!parsed.cert) return null;

  if (parsed.pendingPush) {
    const pushed = await fetchUbsPushQuotes([parsed.pendingPush]);
    if (pushed.length > 0) {
      return {
        ...parsed.cert,
        bid: pushed[0].bid,
        ask: pushed[0].ask,
      };
    }
  }

  return parsed.cert;
}

async function fetchHsbcByIsin(isin: string): Promise<RawPositionCert | null> {
  const now = Date.now();
  const vLoc = encodeURIComponent(`${HSBC_DETAIL_PAGE_URL}#!/isin:${isin}`);
  const url = `${HSBC_ORIGIN}/web-htde-tip-zertifikate-main/?components=${HSBC_DETAIL_COMPONENTS}&pagepath=${HSBC_DETAIL_PAGEPATH}&ctx=&v-${now}`;
  const body = `v-browserDetails=1&theme=hsbc&v-appId=myApp&v-sh=900&v-sw=1440&v-cw=1440&v-ch=900&v-curdate=${now}&v-tzo=-60&v-dstd=0&v-rtzo=-60&v-dston=false&v-vw=1440&v-vh=900&v-loc=${vLoc}`;

  const response = await CapacitorHttp.post({
    url,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: HSBC_ORIGIN,
      Referer: HSBC_DETAIL_PAGE_URL,
      'User-Agent': USER_AGENT,
    },
    data: body,
    connectTimeout: TIMEOUT_MS,
    readTimeout: TIMEOUT_MS,
  });

  if (response.status < 200 || response.status >= 300) {
    throw new Error(`HSBC HTTP ${response.status}`);
  }

  return parseHsbcSnapshotResponse(response.data, isin);
}

export async function fetchKnockoutByIsin(
  isin: string,
  asOf: string,
): Promise<PositionCertInfo | null> {
  const results = await Promise.allSettled([
    fetchSgByIsin(isin),
    fetchVontobelByIsin(isin),
    fetchUbsByIsin(isin),
    fetchHsbcByIsin(isin),
  ]);

  let fallback: RawPositionCert | null = null;
  for (const res of results) {
    if (res.status !== 'fulfilled' || !res.value) continue;
    if (res.value.bid !== null && res.value.ask !== null) {
      const spreadPct = computeSpreadPct(res.value.bid, res.value.ask);
      return {
        ...res.value,
        spreadPct,
        asOf,
        fetchedAt: Date.now(),
      };
    }
    if (!fallback) fallback = res.value;
  }

  if (!fallback) return null;

  return {
    ...fallback,
    bid: null,
    ask: null,
    spreadPct: null,
    asOf,
    fetchedAt: Date.now(),
  };
}
