import type { Candle, SymbolDef, TrackerRegion } from '../types';

export const SYMBOLS: readonly SymbolDef[] = [
  {
    symbol: 'DAX',
    name: 'DAX 40',
    assetClass: 'Index',
    yahooSymbol: '^GDAXI',
    exchangeTz: 'Europe/Berlin',
    decimals: 0,
    issuers: { hsbc: 'DAX_POOL', sg: 389, ubs: 1, vontobel: 64 },
  },
  {
    symbol: 'SPX',
    name: 'S&P 500',
    assetClass: 'Index',
    yahooSymbol: '^GSPC',
    exchangeTz: 'America/New_York',
    decimals: 0,
    issuers: { hsbc: 'US78378X1072', sg: 693, ubs: 451413, vontobel: 70 },
  },
  {
    symbol: 'NDX',
    name: 'NASDAQ 100',
    assetClass: 'Index',
    yahooSymbol: '^NDX',
    exchangeTz: 'America/New_York',
    decimals: 0,
    issuers: { hsbc: 'US6311011026', sg: 315, ubs: 526295, vontobel: 65 },
  },
  {
    symbol: 'SXXP',
    name: 'STOXX 600',
    assetClass: 'Index',
    yahooSymbol: '^STOXX',
    exchangeTz: 'Europe/Zurich',
    decimals: 2,
    issuers: { vontobel: 141202225 },
  },
  {
    symbol: 'UKX',
    name: 'FTSE 100',
    assetClass: 'Index',
    yahooSymbol: '^FTSE',
    exchangeTz: 'Europe/London',
    decimals: 0,
    issuers: { sg: 461, vontobel: 69 },
  },
  {
    symbol: 'NVDA',
    name: 'NVIDIA',
    assetClass: 'Equity',
    yahooSymbol: 'NVDA',
    exchangeTz: 'America/New_York',
    decimals: 2,
    issuers: { hsbc: 'US67066G1040', sg: 320, ubs: 633421, vontobel: 223 },
  },
  {
    symbol: 'ANT',
    name: 'Anthropic',
    assetClass: 'Equity',
    yahooSymbol: 'ANT',
    exchangeTz: 'America/New_York',
    decimals: 2,
    issuers: { hsbc: 'US03703U1079', sg: 5963, ubs: 70166469, vontobel: 8008039004 },
  },
  {
    symbol: 'SPCX',
    name: 'SpaceX',
    assetClass: 'Equity',
    yahooSymbol: 'SPCX',
    exchangeTz: 'America/New_York',
    decimals: 2,
    issuers: { hsbc: 'US84615Q1031', sg: 5816, ubs: 65120375, vontobel: 5909457359 },
  },
  {
    symbol: 'SAP',
    name: 'SAP SE',
    assetClass: 'Equity',
    yahooSymbol: 'SAP.DE',
    exchangeTz: 'Europe/Berlin',
    decimals: 2,
    issuers: { hsbc: 'DE0007164600', sg: 476, ubs: 451645, vontobel: 82 },
  },
  {
    symbol: 'MSTR',
    name: 'MicroStrategy',
    assetClass: 'Equity',
    yahooSymbol: 'MSTR',
    exchangeTz: 'America/New_York',
    decimals: 2,
    issuers: { hsbc: 'US5949724083', sg: 4016 },
  },
  {
    symbol: 'EURUSD',
    name: 'EUR/USD',
    assetClass: 'FX',
    yahooSymbol: 'EURUSD=X',
    exchangeTz: 'UTC',
    decimals: 4,
    issuers: { hsbc: 'EU0009652759', sg: 317, ubs: 624769, vontobel: 5 },
  },
];

export const SYMBOL_BY_ID: ReadonlyMap<string, SymbolDef> = new Map(
  SYMBOLS.map((item) => [item.symbol, item]),
);

export function hasIssuers(symbolDef: SymbolDef): boolean {
  const { hsbc, sg, ubs, vontobel } = symbolDef.issuers;
  return hsbc !== undefined || sg !== undefined || ubs !== undefined || vontobel !== undefined;
}

export const TOP_EQUITIES_BY_REGION: Readonly<Record<TrackerRegion, readonly SymbolDef[]>> = {
  world: [
    SYMBOL_BY_ID.get('NVDA')!,
    {
      symbol: 'AAPL',
      name: 'Apple',
      assetClass: 'Equity',
      yahooSymbol: 'AAPL',
      exchangeTz: 'America/New_York',
      decimals: 2,
      issuers: {},
    },
    {
      symbol: 'MSFT',
      name: 'Microsoft',
      assetClass: 'Equity',
      yahooSymbol: 'MSFT',
      exchangeTz: 'America/New_York',
      decimals: 2,
      issuers: {},
    },
    {
      symbol: 'GOOGL',
      name: 'Alphabet',
      assetClass: 'Equity',
      yahooSymbol: 'GOOGL',
      exchangeTz: 'America/New_York',
      decimals: 2,
      issuers: {},
    },
    {
      symbol: 'AMZN',
      name: 'Amazon',
      assetClass: 'Equity',
      yahooSymbol: 'AMZN',
      exchangeTz: 'America/New_York',
      decimals: 2,
      issuers: {},
    },
    {
      symbol: 'META',
      name: 'Meta',
      assetClass: 'Equity',
      yahooSymbol: 'META',
      exchangeTz: 'America/New_York',
      decimals: 2,
      issuers: {},
    },
    {
      symbol: 'AVGO',
      name: 'Broadcom',
      assetClass: 'Equity',
      yahooSymbol: 'AVGO',
      exchangeTz: 'America/New_York',
      decimals: 2,
      issuers: {},
    },
    {
      symbol: 'TSM',
      name: 'TSMC',
      assetClass: 'Equity',
      yahooSymbol: 'TSM',
      exchangeTz: 'America/New_York',
      decimals: 2,
      issuers: {},
    },
    {
      symbol: 'TSLA',
      name: 'Tesla',
      assetClass: 'Equity',
      yahooSymbol: 'TSLA',
      exchangeTz: 'America/New_York',
      decimals: 2,
      issuers: {},
    },
    {
      symbol: 'BRK-B',
      name: 'Berkshire Hathaway',
      assetClass: 'Equity',
      yahooSymbol: 'BRK-B',
      exchangeTz: 'America/New_York',
      decimals: 2,
      issuers: {},
    },
  ],
  europe: [
    {
      symbol: 'ASML.AS',
      name: 'ASML',
      assetClass: 'Equity',
      yahooSymbol: 'ASML.AS',
      exchangeTz: 'Europe/Amsterdam',
      decimals: 2,
      issuers: {},
    },
    SYMBOL_BY_ID.get('SAP')!,
    {
      symbol: 'MC.PA',
      name: 'LVMH',
      assetClass: 'Equity',
      yahooSymbol: 'MC.PA',
      exchangeTz: 'Europe/Paris',
      decimals: 2,
      issuers: {},
    },
    {
      symbol: 'NOVO-B.CO',
      name: 'Novo Nordisk',
      assetClass: 'Equity',
      yahooSymbol: 'NOVO-B.CO',
      exchangeTz: 'Europe/Copenhagen',
      decimals: 2,
      issuers: {},
    },
    {
      symbol: 'NESN.SW',
      name: 'Nestlé',
      assetClass: 'Equity',
      yahooSymbol: 'NESN.SW',
      exchangeTz: 'Europe/Zurich',
      decimals: 2,
      issuers: {},
    },
    {
      symbol: 'ROG.SW',
      name: 'Roche',
      assetClass: 'Equity',
      yahooSymbol: 'ROG.SW',
      exchangeTz: 'Europe/Zurich',
      decimals: 2,
      issuers: {},
    },
    {
      symbol: 'NOVN.SW',
      name: 'Novartis',
      assetClass: 'Equity',
      yahooSymbol: 'NOVN.SW',
      exchangeTz: 'Europe/Zurich',
      decimals: 2,
      issuers: {},
    },
    {
      symbol: 'AZN.L',
      name: 'AstraZeneca',
      assetClass: 'Equity',
      yahooSymbol: 'AZN.L',
      exchangeTz: 'Europe/London',
      decimals: 2,
      issuers: {},
    },
    {
      symbol: 'RMS.PA',
      name: 'Hermès',
      assetClass: 'Equity',
      yahooSymbol: 'RMS.PA',
      exchangeTz: 'Europe/Paris',
      decimals: 2,
      issuers: {},
    },
    {
      symbol: 'OR.PA',
      name: "L'Oréal",
      assetClass: 'Equity',
      yahooSymbol: 'OR.PA',
      exchangeTz: 'Europe/Paris',
      decimals: 2,
      issuers: {},
    },
  ],
};

const allSymbolsMap = new Map<string, SymbolDef>(SYMBOL_BY_ID);
for (const region of ['world', 'europe'] as const) {
  for (const item of TOP_EQUITIES_BY_REGION[region]) {
    if (!allSymbolsMap.has(item.symbol)) {
      allSymbolsMap.set(item.symbol, item);
    }
  }
}

export const ALL_SYMBOL_BY_ID: ReadonlyMap<string, SymbolDef> = allSymbolsMap;

export const ALL_SYMBOL_IDS: readonly string[] = Array.from(ALL_SYMBOL_BY_ID.keys());

export function sortUnderlyingsByPosition(
  symbols: readonly SymbolDef[],
  positionValueBySymbol: Readonly<Record<string, number>>,
): SymbolDef[] {
  return [...symbols].sort((a, b) => {
    const valueDiff = (positionValueBySymbol[b.symbol] ?? 0) - (positionValueBySymbol[a.symbol] ?? 0);
    if (valueDiff !== 0) return valueDiff;
    return b.name.localeCompare(a.name);
  });
}

export function getSpotStats(
  candles: readonly Candle[],
): { spot: number; changePct: number; asOf: string } | null {
  const len = candles.length;
  if (len === 0) return null;

  const last = candles[len - 1];
  const spot = last.close;
  const prev = len >= 2 ? candles[len - 2].close : spot;
  const changePct = prev !== 0 ? ((spot - prev) / prev) * 100 : 0;
  return { spot, changePct, asOf: last.time };
}

export function formatPrice(value: number, decimals: number): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatSignedPct(pct: number, decimals = 1): string {
  const normalized = Number(pct.toFixed(decimals));
  const value = Object.is(normalized, -0) ? 0 : normalized;
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(decimals)}%`;
}
