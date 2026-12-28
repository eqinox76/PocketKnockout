import type { CachedEod, SymbolDef } from '../types';
import { parseYahooChartResponse } from './eodLogic';
import { httpGet } from './http';

const USER_AGENT =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

export async function fetchFiveYearEod(symbolDef: SymbolDef): Promise<CachedEod> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    symbolDef.yahooSymbol,
  )}?range=5y&interval=1d&includePrePost=false`;

  const response = await httpGet({
    url,
    headers: {
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    },
    timeoutMs: 10_000,
  });

  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Yahoo Finance HTTP ${response.status}`);
  }

  const payload: unknown =
    typeof response.data === 'string' ? JSON.parse(response.data) : response.data;

  return parseYahooChartResponse(payload, symbolDef.exchangeTz, Date.now());
}
