import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { fetchFiveYearEod } from '../data/eod';
import { shouldUpdateEod } from '../data/eodLogic';
import { computeBlockBootstrapFan, isFanFresh } from '../data/fan';
import { isKnockoutsFresh } from '../data/knockoutLogic';
import { fetchKnockoutsForBands } from '../data/knockouts';
import { formatPrice, formatSignedPct, getSpotStats } from '../data/symbols';
import { computeVolatilityBands } from '../data/volatility';
import {
  loadCachedFan,
  loadCachedKnockouts,
  saveCachedFan,
  saveCachedKnockouts,
} from '../storage';
import type {
  CachedEod,
  CachedFan,
  CachedKnockouts,
  Direction,
  KnockoutCert,
  SymbolDef,
  VolatilityBand,
  VolatilityWindowKey,
} from '../types';
import { BAND_COLORS, Chart } from './Chart';

interface AnalysisViewProps {
  symbolDef: SymbolDef;
  cachedEod: CachedEod | null;
  onEodLoaded: (symbol: string, data: CachedEod) => void;
  onBack: () => void;
}

const DEFAULT_VISIBLE_WINDOWS: readonly VolatilityWindowKey[] = ['1y', '1q', '1m'];

function formatEurPrice(value: number): string {
  const decimals = value < 0.1 ? 3 : 2;
  return `${value.toFixed(decimals)} €`;
}

export function AnalysisView({
  symbolDef,
  cachedEod,
  onEodLoaded,
  onBack,
}: AnalysisViewProps) {
  const [isLoading, setIsLoading] = useState(() =>
    shouldUpdateEod(cachedEod, new Date(), symbolDef.exchangeTz),
  );
  const [error, setError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [cachedKo, setCachedKo] = useState<CachedKnockouts | null>(() =>
    loadCachedKnockouts(symbolDef.symbol),
  );
  const [koLoading, setKoLoading] = useState(false);
  const [koError, setKoError] = useState<string | null>(null);
  const [koRetryToken, setKoRetryToken] = useState(0);
  const [visibleWindows, setVisibleWindows] = useState<Set<VolatilityWindowKey>>(
    () => new Set(DEFAULT_VISIBLE_WINDOWS),
  );
  const [copiedIsin, setCopiedIsin] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (retryToken === 0 && !shouldUpdateEod(cachedEod, new Date(), symbolDef.exchangeTz)) {
      setIsLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    setError(null);

    fetchFiveYearEod(symbolDef)
      .then((fresh) => {
        if (cancelled) return;
        onEodLoaded(symbolDef.symbol, fresh);
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load EOD data');
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [symbolDef.symbol, retryToken]);

  const candles = cachedEod?.candles ?? [];
  const stats = useMemo(() => getSpotStats(candles), [candles]);
  const bands = useMemo(() => computeVolatilityBands(candles), [candles]);
  const fanResult = useMemo<{ fan: CachedFan | null; computed: boolean }>(() => {
    if (candles.length === 0) return { fan: null, computed: false };
    const stored = loadCachedFan(symbolDef.symbol);
    if (isFanFresh(stored, candles)) {
      return { fan: stored, computed: false };
    }
    return {
      fan: computeBlockBootstrapFan(symbolDef.symbol, candles),
      computed: true,
    };
  }, [symbolDef.symbol, candles]);
  const fan = fanResult.fan;

  useEffect(() => {
    if (fanResult.computed && fanResult.fan) {
      saveCachedFan(symbolDef.symbol, fanResult.fan);
    }
  }, [symbolDef.symbol, fanResult]);

  useEffect(() => {
    if (!stats || bands.length === 0) return;

    if (koRetryToken === 0 && isKnockoutsFresh(cachedKo, stats.asOf, Date.now())) {
      setKoLoading(false);
      setKoError(null);
      return;
    }

    let cancelled = false;
    setKoLoading(true);
    setKoError(null);

    fetchKnockoutsForBands(symbolDef, bands, stats.asOf)
      .then((fresh) => {
        if (cancelled) return;
        saveCachedKnockouts(symbolDef.symbol, fresh);
        setCachedKo(fresh);
        setKoLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setKoError(err instanceof Error ? err.message : 'Failed to load KO quotes');
        setKoLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [symbolDef.symbol, stats?.asOf, bands, koRetryToken]);

  const certsBySlot = useMemo(() => {
    const map = new Map<string, KnockoutCert>();
    if (!cachedKo || !stats || cachedKo.asOf !== stats.asOf) return map;
    for (const cert of cachedKo.certs) {
      map.set(`${cert.direction}:${cert.bandKey}`, cert);
    }
    return map;
  }, [cachedKo, stats?.asOf]);

  function toggleWindow(key: VolatilityWindowKey) {
    setVisibleWindows((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function handleCopyIsin(isin: string) {
    try {
      await navigator.clipboard.writeText(isin);
      setCopiedIsin(isin);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        setCopiedIsin(null);
        timerRef.current = null;
      }, 1500);
    } catch {
      // Clipboard write unavailable or denied
    }
  }

  function renderBandSlot(band: VolatilityBand, direction: Direction, spot: number) {
    const cert = certsBySlot.get(`${direction}:${band.key}`);
    if (!cert) {
      return (
        <div key={`${direction}:${band.key}`} class="ko-card ko-card--empty">
          <span class="ko-band-tag">
            <span class="vol-dot" style={{ backgroundColor: BAND_COLORS[band.key] }} />
            <span>{band.label}</span>
          </span>
          <span class="ko-spread">{koLoading ? 'Loading…' : 'No KO ≤ 1%'}</span>
        </div>
      );
    }

    const distPct = spot !== 0 ? ((cert.koBarrier - spot) / spot) * 100 : 0;
    const isCopied = copiedIsin === cert.isin;
    const dirClass = cert.direction === 'long' ? 'ko-card--long' : 'ko-card--short';
    const copiedClass = isCopied ? 'ko-card--copied' : '';

    return (
      <button
        key={cert.isin}
        type="button"
        class={`ko-card ${dirClass} ${copiedClass}`}
        onClick={() => void handleCopyIsin(cert.isin)}
      >
        <div class="ko-card-row">
          <span class="ko-band-tag">
            <span class="vol-dot" style={{ backgroundColor: BAND_COLORS[cert.bandKey] }} />
            <span>{band.label}</span>
            <span class="ko-leverage num">{cert.leverage.toFixed(1)}x</span>
          </span>
          <span class="ko-spread num">
            <span class="ko-issuer">{cert.issuer}</span> Spr {cert.spreadPct.toFixed(2)}%
          </span>
        </div>
        <div class="ko-card-row">
          <span class="ko-barrier num">
            KO {formatPrice(cert.koBarrier, symbolDef.decimals)}
          </span>
          <span class="ko-distance num">{formatSignedPct(distPct)}</span>
        </div>
        <div class="ko-card-row ko-price-row num">
          <span>Bid {formatEurPrice(cert.bid)}</span>
          <span>Ask {formatEurPrice(cert.ask)}</span>
        </div>
      </button>
    );
  }

  const subtitle = isLoading
    ? `${symbolDef.name} · Updating…`
    : stats
      ? `${symbolDef.name} · EOD ${stats.asOf}`
      : symbolDef.name;

  return (
    <div class="view">
      <header class="top-bar analysis-header">
        <div class="analysis-title-group">
          <button type="button" class="back-btn" aria-label="Back" onClick={onBack}>
            ←
          </button>
          <div class="analysis-names">
            <span class="analysis-symbol">{symbolDef.symbol}</span>
            <span class="analysis-name">{subtitle}</span>
          </div>
        </div>
        <div class="analysis-quote num">
          {stats ? (
            <>
              <span class="analysis-price">{formatPrice(stats.spot, symbolDef.decimals)}</span>
              <span class={`analysis-change ${stats.changePct >= 0 ? 'pct-long' : 'pct-short'}`}>
                {formatSignedPct(stats.changePct)}
              </span>
            </>
          ) : (
            <span class="analysis-price">—</span>
          )}
        </div>
      </header>

      <section class="analysis-chart-pane">
        {candles.length > 0 ? (
          <>
            <Chart
              symbol={symbolDef.symbol}
              decimals={symbolDef.decimals}
              candles={candles}
              fanPoints={fan?.points ?? []}
              bands={bands}
              visibleWindows={visibleWindows}
            />
            {isLoading ? (
              <div class="chart-status">
                <span class="chart-badge">Updating…</span>
              </div>
            ) : error ? (
              <div class="chart-status">
                <button
                  type="button"
                  class="chart-badge chart-badge--error"
                  onClick={() => setRetryToken((n) => n + 1)}
                >
                  Update failed · Retry
                </button>
              </div>
            ) : fan ? (
              <div class="chart-status">
                <span class="chart-badge">6M fan · {fan.runs} runs</span>
              </div>
            ) : null}
          </>
        ) : isLoading ? (
          <div class="chart-empty">Loading 5Y EOD…</div>
        ) : (
          <div class="chart-empty chart-empty--error">
            <span>{error ?? 'No EOD data available'}</span>
            <button
              type="button"
              class="retry-btn"
              onClick={() => setRetryToken((n) => n + 1)}
            >
              Retry
            </button>
          </div>
        )}
      </section>

      {bands.length > 0 && (
        <section class="vol-panel" aria-label="2-sigma volatility bands">
          <div class="vol-header">
            <span>±2σ BANDS</span>
            <span>LOWER</span>
            <span>UPPER</span>
            <span>VOL</span>
          </div>
          <div class="vol-rows">
            {bands.map((band) => {
              const isVisible = visibleWindows.has(band.key);
              return (
                <button
                  key={band.key}
                  type="button"
                  class={`vol-row ${isVisible ? '' : 'vol-row--off'}`}
                  aria-pressed={isVisible}
                  onClick={() => toggleWindow(band.key)}
                >
                  <span class="vol-win">
                    <span
                      class="vol-dot"
                      style={{ backgroundColor: BAND_COLORS[band.key] }}
                    />
                    <span>{band.label}</span>
                  </span>
                  <span class="vol-cell num">
                    <span class="vol-val">{formatPrice(band.lower, symbolDef.decimals)}</span>
                    <span class="vol-pct pct-short">{formatSignedPct(band.lowerPct)}</span>
                  </span>
                  <span class="vol-cell num">
                    <span class="vol-val">{formatPrice(band.upper, symbolDef.decimals)}</span>
                    <span class="vol-pct pct-long">{formatSignedPct(band.upperPct)}</span>
                  </span>
                  <span class="vol-ann num">{(band.annualizedVol * 100).toFixed(1)}%</span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      <section class="analysis-ko-pane">
        {stats ? (
          <>
            {(koLoading || koError) && (
              <div class="ko-status-bar">
                {koLoading ? (
                  <span class="ko-status-text">Updating KO quotes…</span>
                ) : (
                  <button
                    type="button"
                    class="ko-status-retry"
                    onClick={() => setKoRetryToken((n) => n + 1)}
                  >
                    {koError} · Retry
                  </button>
                )}
              </div>
            )}
            <div class="ko-columns">
              <div class="ko-column">
                <div class="ko-col-header ko-col-header--short">SHORT</div>
                <div class="ko-list">
                  {bands.map((band) => renderBandSlot(band, 'short', stats.spot))}
                </div>
              </div>
              <div class="ko-column">
                <div class="ko-col-header ko-col-header--long">LONG</div>
                <div class="ko-list">
                  {bands.map((band) => renderBandSlot(band, 'long', stats.spot))}
                </div>
              </div>
            </div>
          </>
        ) : (
          <div class="ko-empty">
            {isLoading ? 'Loading certificates…' : 'Waiting for EOD spot price'}
          </div>
        )}

        {copiedIsin && (
          <div class="copy-toast num" role="status" aria-live="polite">
            Copied {copiedIsin}
          </div>
        )}
      </section>
    </div>
  );
}
