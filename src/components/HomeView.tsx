import { useState } from 'preact/hooks';
import {
  formatPrice,
  formatSignedPct,
  getSpotStats,
  UNDERLYINGS,
  UNDERLYING_BY_SYMBOL,
} from '../data/mock';
import type { Underlying } from '../types';

interface HomeViewProps {
  historySymbols: string[];
  onSelect: (symbol: string) => void;
}

export function HomeView({ historySymbols, onSelect }: HomeViewProps) {
  const [query, setQuery] = useState('');
  const normalizedQuery = query.trim().toLowerCase();
  const isSearching = normalizedQuery.length > 0;

  const items: Underlying[] = isSearching
    ? UNDERLYINGS.filter(
        (u) =>
          u.symbol.toLowerCase().includes(normalizedQuery) ||
          u.name.toLowerCase().includes(normalizedQuery) ||
          u.assetClass.toLowerCase().includes(normalizedQuery),
      )
    : historySymbols
        .map((symbol) => UNDERLYING_BY_SYMBOL.get(symbol))
        .filter((u): u is Underlying => u !== undefined);

  return (
    <div class="view">
      <header class="top-bar">
        <span class="app-title">PocketKnockout</span>
      </header>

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

      <div class="section-label">{isSearching ? 'Results' : 'Recent'}</div>

      <div class="underlying-list">
        {items.length === 0 ? (
          <div class="empty-state">No matching underlyings</div>
        ) : (
          items.map((item) => {
            const { spot, changePct } = getSpotStats(item);
            const changeClass = changePct >= 0 ? 'pct-long' : 'pct-short';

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
                <div class="underlying-quote num">
                  <span class="underlying-price">{formatPrice(spot, item.decimals)}</span>
                  <span class={`underlying-change ${changeClass}`}>
                    {formatSignedPct(changePct)}
                  </span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
