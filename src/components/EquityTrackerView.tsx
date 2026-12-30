import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { computeMarketHistory } from '../data/barrierSolver';
import { sliceTrailingCandles } from '../data/candles';
import { fetchFiveYearEod } from '../data/eod';
import { shouldUpdateEod } from '../data/eodLogic';
import {
  formatPrice,
  formatSignedPct,
  getSpotStats,
  hasIssuers,
  TOP_EQUITIES_BY_REGION,
} from '../data/symbols';
import type { CachedEod, SymbolDef, TrackerRegion } from '../types';
import { TrackerChart } from './TrackerChart';

interface EquityTrackerViewProps {
  region: TrackerRegion;
  eodBySymbol: Readonly<Record<string, CachedEod>>;
  onEodLoaded: (symbol: string, data: CachedEod) => void;
  onSelectSymbol: (symbol: string) => void;
  onBack: () => void;
}

const MAX_CONCURRENT_FETCHES = 4;

const REGION_TITLES: Record<TrackerRegion, string> = {
  world: 'Top 10 World',
  europe: 'Top 10 Europe',
};

export function EquityTrackerView({
  region,
  eodBySymbol,
  onEodLoaded,
  onSelectSymbol,
  onBack,
}: EquityTrackerViewProps) {
  const items = TOP_EQUITIES_BY_REGION[region];
  const [loadingBySymbol, setLoadingBySymbol] = useState<Record<string, boolean>>({});
  const [errorBySymbol, setErrorBySymbol] = useState<Record<string, string>>({});
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const activeRunRef = useRef(0);
  const eodRef = useRef(eodBySymbol);
  eodRef.current = eodBySymbol;

  useEffect(() => {
    const runId = ++activeRunRef.current;
    const isStale = () => activeRunRef.current !== runId;

    const now = new Date();
    const queue = items.filter((item) =>
      shouldUpdateEod(eodRef.current[item.symbol] ?? null, now, item.exchangeTz),
    );

    if (queue.length === 0) {
      setLoadingBySymbol({});
      setErrorBySymbol({});
      setBatchProgress(null);
      return;
    }

    const initialLoading: Record<string, boolean> = {};
    for (const item of queue) {
      initialLoading[item.symbol] = true;
    }
    setLoadingBySymbol(initialLoading);
    setErrorBySymbol({});
    setBatchProgress({ done: 0, total: queue.length });

    let nextIndex = 0;
    let doneCount = 0;

    async function worker() {
      while (!isStale()) {
        const idx = nextIndex;
        if (idx >= queue.length) return;
        nextIndex += 1;

        const item = queue[idx];
        try {
          const fresh = await fetchFiveYearEod(item);
          if (isStale()) return;
          onEodLoaded(item.symbol, fresh);
          setErrorBySymbol((prev) => {
            if (!(item.symbol in prev)) return prev;
            const next = { ...prev };
            delete next[item.symbol];
            return next;
          });
        } catch (err: unknown) {
          if (isStale()) return;
          const message = err instanceof Error ? err.message : 'Failed to load EOD data';
          setErrorBySymbol((prev) => ({ ...prev, [item.symbol]: message }));
        } finally {
          if (!isStale()) {
            doneCount += 1;
            setLoadingBySymbol((prev) => ({ ...prev, [item.symbol]: false }));
            setBatchProgress(
              doneCount >= queue.length ? null : { done: doneCount, total: queue.length },
            );
          }
        }
      }
    }

    const workerCount = Math.min(MAX_CONCURRENT_FETCHES, queue.length);
    for (let i = 0; i < workerCount; i += 1) {
      void worker();
    }

    return () => {
      if (activeRunRef.current === runId) {
        activeRunRef.current += 1;
      }
    };
  }, [region, items, onEodLoaded]);

  function retrySymbol(item: SymbolDef) {
    const runId = activeRunRef.current;
    setLoadingBySymbol((prev) => ({ ...prev, [item.symbol]: true }));
    setErrorBySymbol((prev) => {
      const next = { ...prev };
      delete next[item.symbol];
      return next;
    });

    fetchFiveYearEod(item)
      .then((fresh) => {
        if (activeRunRef.current !== runId) return;
        onEodLoaded(item.symbol, fresh);
      })
      .catch((err: unknown) => {
        if (activeRunRef.current !== runId) return;
        const message = err instanceof Error ? err.message : 'Failed to load EOD data';
        setErrorBySymbol((prev) => ({ ...prev, [item.symbol]: message }));
      })
      .finally(() => {
        if (activeRunRef.current !== runId) return;
        setLoadingBySymbol((prev) => ({ ...prev, [item.symbol]: false }));
      });
  }

  const derivedCacheRef = useRef<
    Map<
      string,
      {
        eod: CachedEod;
        stats: ReturnType<typeof getSpotStats>;
        candles: ReturnType<typeof sliceTrailingCandles>['candles'];
        markers: ReturnType<typeof sliceTrailingCandles>['markers'];
      }
    >
  >(new Map());

  const seriesBySymbol = useMemo(() => {
    const cache = derivedCacheRef.current;
    const map: Record<
      string,
      {
        stats: ReturnType<typeof getSpotStats>;
        candles: ReturnType<typeof sliceTrailingCandles>['candles'];
        markers: ReturnType<typeof sliceTrailingCandles>['markers'];
      }
    > = {};

    for (const item of items) {
      const eod = eodBySymbol[item.symbol];
      if (!eod || eod.candles.length === 0) continue;
      const hit = cache.get(item.symbol);
      if (hit && hit.eod === eod) {
        map[item.symbol] = hit;
        continue;
      }
      const history = computeMarketHistory(eod.candles, 'Equity');
      const sliced = sliceTrailingCandles(eod.candles, history.markers);
      const entry = {
        eod,
        stats: getSpotStats(eod.candles),
        candles: sliced.candles,
        markers: sliced.markers,
      };
      cache.set(item.symbol, entry);
      map[item.symbol] = entry;
    }

    return map;
  }, [items, eodBySymbol]);

  const subtitle = batchProgress
    ? `3M · Updating ${batchProgress.done}/${batchProgress.total}…`
    : '3M · EOD signals';

  return (
    <div class="view">
      <header class="top-bar analysis-header">
        <div class="analysis-title-group">
          <button type="button" class="back-btn" aria-label="Back" onClick={onBack}>
            ←
          </button>
          <div class="analysis-names">
            <span class="analysis-symbol">{REGION_TITLES[region]}</span>
            <span class="analysis-name num">{subtitle}</span>
          </div>
        </div>
      </header>

      <div class="tracker-list">
        <div class="tracker-grid">
          {items.map((item, index) => {
            const derived = seriesBySymbol[item.symbol];
            const stats = derived?.stats ?? null;
            const candles = derived?.candles ?? [];
            const markers = derived?.markers ?? [];
            const isLoading = Boolean(loadingBySymbol[item.symbol]);
            const error = errorBySymbol[item.symbol] ?? null;
            const supportsKo = hasIssuers(item);

            return (
              <div key={item.symbol} class="tracker-card">
                <div
                  role="button"
                  tabIndex={0}
                  class="tracker-card-btn"
                  onClick={() => onSelectSymbol(item.symbol)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectSymbol(item.symbol);
                    }
                  }}
                >
                  <div class="tracker-card-header">
                    <div class="underlying-meta">
                      <div class="underlying-primary">
                        <span class="tracker-rank num">#{index + 1}</span>
                        <span class="underlying-symbol">{item.symbol}</span>
                        {supportsKo && <span class="asset-pill">KO</span>}
                      </div>
                      <span class="underlying-name">{item.name}</span>
                    </div>
                    {stats ? (
                      <div class="underlying-quote num">
                        <span class="underlying-price">
                          {formatPrice(stats.spot, item.decimals)}
                        </span>
                        <span
                          class={`underlying-change ${
                            stats.changePct >= 0 ? 'pct-long' : 'pct-short'
                          }`}
                        >
                          {formatSignedPct(stats.changePct)}
                        </span>
                      </div>
                    ) : (
                      <div class="underlying-quote underlying-quote--empty num">
                        <span class="underlying-price">—</span>
                      </div>
                    )}
                  </div>

                  {candles.length > 0 ? (
                    <div class="tracker-chart-area">
                      <TrackerChart
                        decimals={item.decimals}
                        candles={candles}
                        markers={markers}
                      />
                    </div>
                  ) : isLoading ? (
                    <div class="tracker-chart-area tracker-chart-empty">Loading…</div>
                  ) : null}
                </div>

                {candles.length === 0 && !isLoading && error && (
                  <div class="tracker-card-error">
                    <span class="tracker-error-text">{error}</span>
                    <button
                      type="button"
                      class="retry-btn"
                      onClick={() => retrySymbol(item)}
                    >
                      Retry
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
