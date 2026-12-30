import { useCallback, useEffect, useState } from 'preact/hooks';
import { AnalysisView } from './components/AnalysisView';
import { EquityTrackerView } from './components/EquityTrackerView';
import { HomeView } from './components/HomeView';
import { ALL_SYMBOL_BY_ID, ALL_SYMBOL_IDS } from './data/symbols';
import { loadAllCachedEod, saveCachedEod } from './storage';
import type { CachedEod, TrackerRegion } from './types';

type Route =
  | { view: 'home' }
  | { view: 'tracker'; region: TrackerRegion }
  | { view: 'analysis'; symbol: string; fromTracker?: TrackerRegion };

function parseHistoryRoute(state: unknown): Route {
  if (!state || typeof state !== 'object') return { view: 'home' };
  const s = state as Partial<{
    view: string;
    region: string;
    symbol: string;
    fromTracker: string;
  }>;

  if (s.view === 'tracker' && (s.region === 'world' || s.region === 'europe')) {
    return { view: 'tracker', region: s.region };
  }

  if (s.view === 'analysis' && typeof s.symbol === 'string' && ALL_SYMBOL_BY_ID.has(s.symbol)) {
    const fromTracker =
      s.fromTracker === 'world' || s.fromTracker === 'europe' ? s.fromTracker : undefined;
    return fromTracker
      ? { view: 'analysis', symbol: s.symbol, fromTracker }
      : { view: 'analysis', symbol: s.symbol };
  }

  return { view: 'home' };
}

export function App() {
  const [eodBySymbol, setEodBySymbol] = useState<Record<string, CachedEod>>(() =>
    loadAllCachedEod(ALL_SYMBOL_IDS),
  );
  const [route, setRoute] = useState<Route>({ view: 'home' });

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      setRoute(parseHistoryRoute(event.state));
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleEodLoaded = useCallback((symbol: string, data: CachedEod) => {
    saveCachedEod(symbol, data);
    setEodBySymbol((prev) => ({ ...prev, [symbol]: data }));
  }, []);

  function navigateTo(next: Route) {
    setRoute(next);
    window.history.pushState(next, '');
  }

  function openUnderlying(symbol: string) {
    if (!ALL_SYMBOL_BY_ID.has(symbol)) return;
    navigateTo({ view: 'analysis', symbol });
  }

  function openTracker(region: TrackerRegion) {
    navigateTo({ view: 'tracker', region });
  }

  function openTrackerSymbol(symbol: string, region: TrackerRegion) {
    if (!ALL_SYMBOL_BY_ID.has(symbol)) return;
    navigateTo({ view: 'analysis', symbol, fromTracker: region });
  }

  function goBack() {
    const current = parseHistoryRoute(window.history.state);
    if (current.view !== 'home') {
      window.history.back();
    } else if (route.view === 'analysis' && route.fromTracker) {
      setRoute({ view: 'tracker', region: route.fromTracker });
    } else {
      setRoute({ view: 'home' });
    }
  }

  const selectedSymbolDef =
    route.view === 'analysis' ? ALL_SYMBOL_BY_ID.get(route.symbol) ?? null : null;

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
      ) : route.view === 'tracker' ? (
        <EquityTrackerView
          key={route.region}
          region={route.region}
          eodBySymbol={eodBySymbol}
          onEodLoaded={handleEodLoaded}
          onSelectSymbol={(symbol) => openTrackerSymbol(symbol, route.region)}
          onBack={goBack}
        />
      ) : (
        <HomeView
          eodBySymbol={eodBySymbol}
          onSelect={openUnderlying}
          onOpenTracker={openTracker}
        />
      )}
    </div>
  );
}
