import { useState } from 'preact/hooks';
import { computeRegimeGate } from '../data/barrierSolver';
import {
  formatPrice,
  formatSignedPct,
  getSpotStats,
  SYMBOL_BY_ID,
  SYMBOLS,
} from '../data/symbols';
import type { CachedEod, RegimeGate, SymbolDef } from '../types';

function regimePillMeta(gate: RegimeGate): { label: string; cls: string } {
  switch (gate.verdict) {
    case 'go-long':
      return { label: 'LONG', cls: 'regime-pill--long' };
    case 'tight-long':
      return { label: 'LONG 2%', cls: 'regime-pill--warn' };
    case 'go-short':
      return { label: 'SHORT', cls: 'regime-pill--short' };
    case 'tight-short':
      return { label: 'SHORT 2%', cls: 'regime-pill--warn' };
    case 'no-go-vol':
    case 'no-go-trend':
      return { label: 'WAIT', cls: 'regime-pill--wait' };
  }
}

interface HomeViewProps {
  historySymbols: string[];
  eodBySymbol: Readonly<Record<string, CachedEod>>;
  onSelect: (symbol: string) => void;
}

export function HomeView({ historySymbols, eodBySymbol, onSelect }: HomeViewProps) {
  const [query, setQuery] = useState('');
  const normalizedQuery = query.trim().toLowerCase();
  const isSearching = normalizedQuery.length > 0;

  const items: SymbolDef[] = isSearching
    ? SYMBOLS.filter(
        (u) =>
          u.symbol.toLowerCase().includes(normalizedQuery) ||
          u.name.toLowerCase().includes(normalizedQuery) ||
          u.assetClass.toLowerCase().includes(normalizedQuery),
      )
    : historySymbols
        .map((symbol) => SYMBOL_BY_ID.get(symbol))
        .filter((u): u is SymbolDef => u !== undefined);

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
            const cached = eodBySymbol[item.symbol];
            const stats = cached ? getSpotStats(cached.candles) : null;
            const gate = cached ? computeRegimeGate(cached.candles) : null;
            const pill = gate ? regimePillMeta(gate) : null;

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
                    {pill && <span class={`regime-pill ${pill.cls}`}>{pill.label}</span>}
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
