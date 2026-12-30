import { useMemo, useState } from 'preact/hooks';
import {
  formatPrice,
  formatSignedPct,
  getSpotStats,
  sortUnderlyingsByPosition,
  SYMBOLS,
} from '../data/symbols';
import { loadPositionValuesBySymbol } from '../storage';
import type { CachedEod, SymbolDef, TrackerRegion } from '../types';

interface HomeViewProps {
  eodBySymbol: Readonly<Record<string, CachedEod>>;
  onSelect: (symbol: string) => void;
  onOpenTracker: (region: TrackerRegion) => void;
}

export function HomeView({ eodBySymbol, onSelect, onOpenTracker }: HomeViewProps) {
  const [query, setQuery] = useState('');
  const normalizedQuery = query.trim().toLowerCase();
  const isSearching = normalizedQuery.length > 0;

  const sortedSymbols = useMemo<SymbolDef[]>(() => {
    const positionValues = loadPositionValuesBySymbol(SYMBOLS.map((s) => s.symbol));
    return sortUnderlyingsByPosition(SYMBOLS, positionValues);
  }, []);

  const items: SymbolDef[] = isSearching
    ? sortedSymbols.filter(
        (u) =>
          u.symbol.toLowerCase().includes(normalizedQuery) ||
          u.name.toLowerCase().includes(normalizedQuery) ||
          u.assetClass.toLowerCase().includes(normalizedQuery),
      )
    : sortedSymbols;

  return (
    <div class="view">
      <header class="top-bar">
        <span class="app-title">PocketKnockout</span>
      </header>

      <div class="tracker-nav">
        <button
          type="button"
          class="tracker-nav-btn"
          onClick={() => onOpenTracker('world')}
        >
          <span class="tracker-nav-title">World</span>
          <span class="tracker-nav-sub">Top 10</span>
        </button>
        <button
          type="button"
          class="tracker-nav-btn"
          onClick={() => onOpenTracker('europe')}
        >
          <span class="tracker-nav-title">Europe</span>
          <span class="tracker-nav-sub">Top 10</span>
        </button>
      </div>

      <div class="search-bar">
        <div class="search-input-wrap">
          <input
            type="search"
            class="search-input"
            value={query}
            onInput={(e) => setQuery(e.currentTarget.value)}
            placeholder="Search underlyings..."
            autocomplete="off"
            autocapitalize="characters"
            spellcheck={false}
          />
          {isSearching && (
            <button
              type="button"
              class="search-clear"
              aria-label="Clear search"
              onClick={() => setQuery('')}
            >
              ×
            </button>
          )}
        </div>
      </div>

      <div class="section-label">{isSearching ? 'Results' : 'Underlyings'}</div>

      <div class="underlying-list">
        {items.length === 0 ? (
          <div class="empty-state">No matching underlyings</div>
        ) : (
          items.map((item) => {
            const cached = eodBySymbol[item.symbol];
            const stats = cached ? getSpotStats(cached.candles) : null;

            return (
              <button
                key={item.symbol}
                type="button"
                class="underlying-row"
                onClick={() => onSelect(item.symbol)}
              >
                <div class="underlying-meta">
                  <div class="underlying-primary">
                    <span class="underlying-symbol">{item.symbol}</span>
                    <span class="asset-pill">{item.assetClass}</span>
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
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
