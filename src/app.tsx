import { useEffect, useState } from 'preact/hooks';
import { AnalysisView } from './components/AnalysisView';
import { HomeView } from './components/HomeView';
import { DEFAULT_HISTORY, UNDERLYING_BY_SYMBOL } from './data/mock';
import { loadHistory, recordHistory } from './storage';

const VALID_SYMBOLS = new Set(UNDERLYING_BY_SYMBOL.keys());

interface HistoryState {
  symbol?: string;
}

export function App() {
  const [history, setHistory] = useState<string[]>(() =>
    loadHistory(VALID_SYMBOLS, DEFAULT_HISTORY),
  );
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const symbol = (event.state as HistoryState | null)?.symbol;
      setSelectedSymbol(
        typeof symbol === 'string' && UNDERLYING_BY_SYMBOL.has(symbol) ? symbol : null,
      );
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  function openUnderlying(symbol: string) {
    if (!UNDERLYING_BY_SYMBOL.has(symbol)) return;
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

  const selectedUnderlying = selectedSymbol
    ? UNDERLYING_BY_SYMBOL.get(selectedSymbol) ?? null
    : null;

  return (
    <div class="app-shell">
      {selectedUnderlying ? (
        <AnalysisView underlying={selectedUnderlying} onBack={goBack} />
      ) : (
        <HomeView historySymbols={history} onSelect={openUnderlying} />
      )}
    </div>
  );
}
