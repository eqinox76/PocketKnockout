import { useCallback, useEffect, useState } from 'preact/hooks';
import { AnalysisView } from './components/AnalysisView';
import { HomeView } from './components/HomeView';
import { DEFAULT_HISTORY, SYMBOL_BY_ID, SYMBOLS } from './data/symbols';
import { loadAllCachedEod, loadHistory, recordHistory, saveCachedEod } from './storage';
import type { CachedEod } from './types';

const VALID_SYMBOLS = new Set(SYMBOL_BY_ID.keys());

interface HistoryState {
  symbol?: string;
}

export function App() {
  const [history, setHistory] = useState<string[]>(() =>
    loadHistory(VALID_SYMBOLS, DEFAULT_HISTORY),
  );
  const [eodBySymbol, setEodBySymbol] = useState<Record<string, CachedEod>>(() =>
    loadAllCachedEod(SYMBOLS.map((s) => s.symbol)),
  );
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const symbol = (event.state as HistoryState | null)?.symbol;
      setSelectedSymbol(
        typeof symbol === 'string' && SYMBOL_BY_ID.has(symbol) ? symbol : null,
      );
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleEodLoaded = useCallback((symbol: string, data: CachedEod) => {
    saveCachedEod(symbol, data);
    setEodBySymbol((prev) => ({ ...prev, [symbol]: data }));
  }, []);

  function openUnderlying(symbol: string) {
    if (!SYMBOL_BY_ID.has(symbol)) return;
    setHistory((prev) => recordHistory(prev, symbol));
    setSelectedSymbol(symbol);
    window.history.pushState({ symbol } satisfies HistoryState, '');
  }

  function goBack() {
    if ((window.history.state as HistoryState | null)?.symbol) {
      window.history.back();
    } else {
      setSelectedSymbol(null);
    }
  }

  const selectedSymbolDef = selectedSymbol
    ? SYMBOL_BY_ID.get(selectedSymbol) ?? null
    : null;

  return (
    <div class="app-shell">
      {selectedSymbolDef ? (
        <AnalysisView
          key={selectedSymbolDef.symbol}
          symbolDef={selectedSymbolDef}
          cachedEod={eodBySymbol[selectedSymbolDef.symbol] ?? null}
          onEodLoaded={handleEodLoaded}
          onBack={goBack}
        />
      ) : (
        <HomeView
          historySymbols={history}
          eodBySymbol={eodBySymbol}
          onSelect={openUnderlying}
        />
      )}
    </div>
  );
}
