import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  computeKnockoutProbability,
  computeRegimeGate,
  resolveEffectiveTargetP,
  solveDirectionBarriers,
} from '../data/barrierSolver';
import { fetchFiveYearEod } from '../data/eod';
import { shouldUpdateEod } from '../data/eodLogic';
import { computeBlockBootstrapFan, isFanFresh } from '../data/fan';
import {
  filterKnockoutBands,
  getSolvedBarrierTargetRanges,
  isKnockoutsFresh,
  isSolvedKnockoutsFresh,
} from '../data/knockoutLogic';
import { fetchKnockoutsForBands, fetchKnockoutsForTargets } from '../data/knockouts';
import { formatPrice, formatSignedPct, getSpotStats } from '../data/symbols';
import { computeVolatilityBands } from '../data/volatility';
import {
  loadCachedFan,
  loadCachedKnockouts,
  loadCachedSolvedKnockouts,
  loadSolverSettings,
  saveCachedFan,
  saveCachedKnockouts,
  saveCachedSolvedKnockouts,
  saveSolverSettings,
} from '../storage';
import type {
  CachedEod,
  CachedFan,
  CachedKnockouts,
  CachedSolvedKnockouts,
  ChartOverlayMode,
  Direction,
  DirectionGate,
  FinancingRatePreset,
  KnockoutCert,
  RegimeGate,
  SolvedBarrier,
  SolverSettings,
  SymbolDef,
  TargetPMode,
  VolatilityBand,
} from '../types';
import { BAND_COLORS, Chart } from './Chart';

interface AnalysisViewProps {
  symbolDef: SymbolDef;
  cachedEod: CachedEod | null;
  onEodLoaded: (symbol: string, data: CachedEod) => void;
  onBack: () => void;
}

const TARGET_P_OPTIONS: readonly { value: TargetPMode; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 0.05, label: '5%' },
  { value: 0.02, label: '2%' },
  { value: 0.01, label: '1%' },
];

const FINANCING_OPTIONS: readonly { value: FinancingRatePreset; label: string }[] = [
  { value: 0, label: '0%' },
  { value: 0.045, label: '4.5%' },
  { value: 0.07, label: '7%' },
];

const OVERLAY_ORDER: readonly ChartOverlayMode[] = ['both', 'm1', 'sigma'];
const OVERLAY_LABELS: Record<ChartOverlayMode, string> = {
  both: 'Both',
  m1: 'M1',
  sigma: '±2σ',
};

function formatEurPrice(value: number): string {
  const decimals = value < 0.1 ? 3 : 2;
  return `${value.toFixed(decimals)} €`;
}

function formatSignedNumber(value: number, decimals = 2): string {
  const rounded = Number(value.toFixed(decimals));
  const clean = Object.is(rounded, -0) ? 0 : rounded;
  return `${clean > 0 ? '+' : ''}${clean.toFixed(decimals)}`;
}

function verdictMeta(gate: RegimeGate): { label: string; toneClass: string } {
  switch (gate.verdict) {
    case 'go-long':
      return { label: 'GO LONG', toneClass: 'gate-pill--long' };
    case 'tight-long':
      return { label: 'TIGHT LONG', toneClass: 'gate-pill--warn' };
    case 'go-short':
      return { label: 'GO SHORT', toneClass: 'gate-pill--short' };
    case 'tight-short':
      return { label: 'TIGHT SHORT', toneClass: 'gate-pill--warn' };
    case 'no-go-vol':
      return { label: 'NO-GO · VOL', toneClass: 'gate-pill--vol' };
    case 'no-go-trend':
      return { label: 'NO-GO', toneClass: 'gate-pill--muted' };
  }
}

function formatBlockReason(gate: RegimeGate, dirGate: DirectionGate): string {
  if (dirGate.reason === 'vol_spike') {
    return `Vol spike ${gate.volRatio.toFixed(2)}x > 1.25`;
  }
  if (dirGate.reason === 'weak_trend') {
    return `Weak trend (${formatSignedNumber(gate.tsmom)})`;
  }
  return `Counter-trend · TSMOM ${formatSignedNumber(gate.tsmom)}`;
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
  const [cachedM1Ko, setCachedM1Ko] = useState<CachedSolvedKnockouts | null>(() =>
    loadCachedSolvedKnockouts(symbolDef.symbol),
  );
  const [m1Loading, setM1Loading] = useState(false);
  const [m1Error, setM1Error] = useState<string | null>(null);
  const [m1RetryToken, setM1RetryToken] = useState(0);
  const [solverSettings, setSolverSettings] = useState<SolverSettings>(() =>
    loadSolverSettings(),
  );
  const [overrideDirs, setOverrideDirs] = useState<{ short: boolean; long: boolean }>({
    short: false,
    long: false,
  });
  const [drawerOpen, setDrawerOpen] = useState(false);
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
  const koBands = useMemo(() => filterKnockoutBands(bands), [bands]);
  const regimeGate = useMemo(() => computeRegimeGate(candles), [candles]);

  const solvedBarriers = useMemo<SolvedBarrier[]>(() => {
    if (!stats || !regimeGate) return [];
    const list: SolvedBarrier[] = [];
    for (const direction of ['short', 'long'] as const) {
      const effectiveP = resolveEffectiveTargetP(
        regimeGate,
        direction,
        solverSettings.targetPMode,
        overrideDirs[direction],
      );
      if (effectiveP !== null) {
        list.push(
          ...solveDirectionBarriers(
            stats.spot,
            regimeGate,
            direction,
            effectiveP,
            solverSettings.financingRate,
          ),
        );
      }
    }
    return list;
  }, [
    stats?.spot,
    regimeGate,
    solverSettings.targetPMode,
    solverSettings.financingRate,
    overrideDirs,
  ]);

  const m1ParamsKey = useMemo(
    () =>
      solvedBarriers
        .map((b) => `${b.direction}:${b.key}:${b.barrier.toFixed(symbolDef.decimals)}`)
        .join('|'),
    [solvedBarriers, symbolDef.decimals],
  );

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
    if (!stats || koBands.length === 0) return;

    if (koRetryToken === 0 && isKnockoutsFresh(cachedKo, stats.asOf, Date.now())) {
      setKoLoading(false);
      setKoError(null);
      return;
    }

    let cancelled = false;
    setKoLoading(true);
    setKoError(null);

    fetchKnockoutsForBands(symbolDef, koBands, stats.asOf)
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
  }, [symbolDef.symbol, stats?.asOf, koBands, koRetryToken]);

  useEffect(() => {
    if (!stats || solvedBarriers.length === 0 || !m1ParamsKey) {
      setM1Loading(false);
      setM1Error(null);
      return;
    }

    if (
      m1RetryToken === 0 &&
      isSolvedKnockoutsFresh(cachedM1Ko, stats.asOf, m1ParamsKey, Date.now())
    ) {
      setM1Loading(false);
      setM1Error(null);
      return;
    }

    let cancelled = false;
    setM1Loading(true);
    setM1Error(null);

    const targets = getSolvedBarrierTargetRanges(solvedBarriers);
    fetchKnockoutsForTargets(symbolDef, targets)
      .then((certs) => {
        if (cancelled) return;
        const fresh: CachedSolvedKnockouts = {
          asOf: stats.asOf,
          paramsKey: m1ParamsKey,
          fetchedAt: Date.now(),
          certs,
        };
        saveCachedSolvedKnockouts(symbolDef.symbol, fresh);
        setCachedM1Ko(fresh);
        setM1Loading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setM1Error(err instanceof Error ? err.message : 'Failed to load M1 quotes');
        setM1Loading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [symbolDef.symbol, stats?.asOf, m1ParamsKey, m1RetryToken]);

  const certsBySlot = useMemo(() => {
    const map = new Map<string, KnockoutCert>();
    if (!cachedKo || !stats || cachedKo.asOf !== stats.asOf) return map;
    for (const cert of cachedKo.certs) {
      map.set(`${cert.direction}:${cert.bandKey}`, cert);
    }
    return map;
  }, [cachedKo, stats?.asOf]);

  const m1CertsBySlot = useMemo(() => {
    const map = new Map<string, KnockoutCert>();
    if (
      !cachedM1Ko ||
      !stats ||
      cachedM1Ko.asOf !== stats.asOf ||
      cachedM1Ko.paramsKey !== m1ParamsKey
    ) {
      return map;
    }
    for (const cert of cachedM1Ko.certs) {
      map.set(`${cert.direction}:${cert.bandKey}`, cert);
    }
    return map;
  }, [cachedM1Ko, stats?.asOf, m1ParamsKey]);

  const barriersByDir = useMemo(() => {
    const map: Record<Direction, SolvedBarrier[]> = { short: [], long: [] };
    for (const b of solvedBarriers) {
      map[b.direction].push(b);
    }
    return map;
  }, [solvedBarriers]);

  function updateSolverSettings(patch: Partial<SolverSettings>) {
    setSolverSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSolverSettings(next);
      return next;
    });
  }

  function cycleOverlayMode() {
    const idx = OVERLAY_ORDER.indexOf(solverSettings.chartOverlay);
    const next = OVERLAY_ORDER[(idx + 1) % OVERLAY_ORDER.length];
    updateSolverSettings({ chartOverlay: next });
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

  function renderSolvedSlot(
    barrier: SolvedBarrier,
    spot: number,
    isOverride: boolean,
  ) {
    const cert = m1CertsBySlot.get(`${barrier.direction}:${barrier.key}`);
    if (!cert) {
      return (
        <div
          key={`m1:${barrier.direction}:${barrier.key}`}
          class={`ko-card ko-card--empty ${isOverride ? 'ko-card--override' : ''}`}
        >
          <span class="ko-band-tag">
            <span class="vol-dot" style={{ backgroundColor: BAND_COLORS[barrier.key] }} />
            <span>{barrier.label}</span>
          </span>
          <span class="ko-spread">{m1Loading ? 'Loading…' : 'No KO ≤ 1%'}</span>
        </div>
      );
    }

    const distPct = spot !== 0 ? ((cert.koBarrier - spot) / spot) * 100 : 0;
    const actualProbPct =
      computeKnockoutProbability({
        spot,
        barrier: cert.koBarrier,
        direction: cert.direction,
        sigma: barrier.sigma,
        horizonDays: barrier.horizonDays,
        financingRate: barrier.financingRate,
      }) * 100;
    const isCopied = copiedIsin === cert.isin;
    const dirClass = cert.direction === 'long' ? 'ko-card--long' : 'ko-card--short';
    const overrideClass = isOverride ? 'ko-card--override' : '';
    const copiedClass = isCopied ? 'ko-card--copied' : '';

    return (
      <button
        key={`m1:${cert.isin}:${barrier.key}`}
        type="button"
        class={`ko-card ${dirClass} ${overrideClass} ${copiedClass}`}
        onClick={() => void handleCopyIsin(cert.isin)}
      >
        <div class="ko-card-row">
          <span class="ko-band-tag">
            <span class="vol-dot" style={{ backgroundColor: BAND_COLORS[barrier.key] }} />
            <span>{barrier.label}</span>
            <span class="ko-leverage num">{cert.leverage.toFixed(1)}x</span>
          </span>
          <span class="ko-spread num">
            <span class="ko-issuer">{cert.issuer}</span> {cert.spreadPct.toFixed(2)}%
          </span>
        </div>
        <div class="ko-card-row">
          <span class="ko-barrier num">
            KO {formatPrice(cert.koBarrier, symbolDef.decimals)}
          </span>
          <span class="ko-distance num">{formatSignedPct(distPct)}</span>
        </div>
        <div class="ko-card-row ko-price-row num">
          <span>
            {formatEurPrice(cert.bid)} / {formatEurPrice(cert.ask)}
          </span>
          <span class="ko-prob">P {actualProbPct.toFixed(1)}%</span>
        </div>
      </button>
    );
  }

  function renderColumnHeaderBadge(direction: Direction) {
    if (!regimeGate) return null;
    const dirGate = direction === 'long' ? regimeGate.long : regimeGate.short;
    const activeBarriers = barriersByDir[direction];
    if (dirGate.status === 'blocked') {
      if (overrideDirs[direction]) {
        return <span class="ko-col-badge ko-col-badge--warn">OVERRIDE</span>;
      }
      return <span class="ko-col-badge ko-col-badge--muted">NO-GO</span>;
    }
    const pPct = activeBarriers[0]
      ? Math.round(activeBarriers[0].targetP * 100)
      : dirGate.targetP !== null
        ? Math.round(dirGate.targetP * 100)
        : 0;
    const toneClass =
      dirGate.status === 'tight'
        ? 'ko-col-badge--warn'
        : direction === 'long'
          ? 'ko-col-badge--long'
          : 'ko-col-badge--short';
    return (
      <span class={`ko-col-badge ${toneClass} num`}>
        {dirGate.status === 'tight' ? 'TIGHT' : 'GO'} · {pPct}%
      </span>
    );
  }

  function renderM1ColumnSection(direction: Direction, spot: number) {
    if (!regimeGate) {
      return <div class="ko-gate-blocked">Need 6M EOD for gate</div>;
    }

    const dirGate = direction === 'long' ? regimeGate.long : regimeGate.short;
    const isBlocked = dirGate.status === 'blocked';
    const isOverride = isBlocked && overrideDirs[direction];

    if (isBlocked && !isOverride) {
      return (
        <div class="ko-gate-blocked">
          <span class="ko-gate-reason">{formatBlockReason(regimeGate, dirGate)}</span>
          <button
            type="button"
            class="ko-override-btn"
            onClick={() => setOverrideDirs((prev) => ({ ...prev, [direction]: true }))}
          >
            Show anyway
          </button>
        </div>
      );
    }

    return barriersByDir[direction].map((barrier) =>
      renderSolvedSlot(barrier, spot, isOverride),
    );
  }

  const subtitle = isLoading
    ? `${symbolDef.name} · Updating…`
    : stats
      ? `${symbolDef.name} · EOD ${stats.asOf}`
      : symbolDef.name;

  const activeTargetP =
    solverSettings.targetPMode !== 'auto'
      ? `${Math.round(solverSettings.targetPMode * 100)}%`
      : regimeGate?.autoTargetP !== null && regimeGate?.autoTargetP !== undefined
        ? `${Math.round(regimeGate.autoTargetP * 100)}%`
        : '—';

  const statusText = m1Loading
    ? 'Updating M1 quotes…'
    : koLoading
      ? 'Updating KO quotes…'
      : null;

  const statusError = m1Error
    ? { message: m1Error, retry: () => setM1RetryToken((n) => n + 1) }
    : koError
      ? { message: koError, retry: () => setKoRetryToken((n) => n + 1) }
      : null;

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
              solvedBarriers={solvedBarriers}
              overlayMode={solverSettings.chartOverlay}
            />
            <div class="chart-status">
              <button
                type="button"
                class="chart-badge chart-overlay-btn"
                aria-label={`Chart overlay mode ${OVERLAY_LABELS[solverSettings.chartOverlay]}`}
                onClick={cycleOverlayMode}
              >
                {OVERLAY_LABELS[solverSettings.chartOverlay]}
              </button>
              {isLoading ? (
                <span class="chart-badge">Updating…</span>
              ) : error ? (
                <button
                  type="button"
                  class="chart-badge chart-badge--error"
                  onClick={() => setRetryToken((n) => n + 1)}
                >
                  Update failed · Retry
                </button>
              ) : fan ? (
                <span class="chart-badge">6M fan · {fan.runs} runs</span>
              ) : null}
            </div>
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

      <section class="analysis-ko-pane">
        {stats ? (
          <>
            {regimeGate && (
              <div class="gate-wrap">
                <button
                  type="button"
                  class="gate-strip"
                  aria-expanded={drawerOpen}
                  onClick={() => setDrawerOpen((open) => !open)}
                >
                  <span class={`gate-pill ${verdictMeta(regimeGate).toneClass}`}>
                    {verdictMeta(regimeGate).label}
                  </span>
                  <span class="gate-metrics num">
                    <span>TSMOM {formatSignedNumber(regimeGate.tsmom)}</span>
                    <span>Vol {regimeGate.volRatio.toFixed(2)}x</span>
                    <span>
                      p* {activeTargetP}
                      {solverSettings.targetPMode !== 'auto' ? '·m' : ''}
                    </span>
                  </span>
                  <span class="gate-chevron" aria-hidden="true">
                    {drawerOpen ? '▴' : '▾'}
                  </span>
                </button>

                {drawerOpen && (
                  <div class="gate-drawer">
                    <div class="gate-diag num">
                      <span>1M {(regimeGate.yzVol1m * 100).toFixed(1)}%</span>
                      <span>1Q {(regimeGate.yzVol1q * 100).toFixed(1)}%</span>
                      <span>1Y {(regimeGate.yzVol1y * 100).toFixed(1)}%</span>
                      <span>μ=0</span>
                    </div>
                    <div class="gate-control-row">
                      <span class="gate-control-label">p*</span>
                      <div class="gate-pills">
                        {TARGET_P_OPTIONS.map((opt) => (
                          <button
                            key={String(opt.value)}
                            type="button"
                            class={`solver-pill ${
                              solverSettings.targetPMode === opt.value ? 'solver-pill--active' : ''
                            }`}
                            onClick={() => updateSolverSettings({ targetPMode: opt.value })}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div class="gate-control-row">
                      <span class="gate-control-label">r_fin</span>
                      <div class="gate-pills">
                        {FINANCING_OPTIONS.map((opt) => (
                          <button
                            key={String(opt.value)}
                            type="button"
                            class={`solver-pill ${
                              solverSettings.financingRate === opt.value
                                ? 'solver-pill--active'
                                : ''
                            }`}
                            onClick={() => updateSolverSettings({ financingRate: opt.value })}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {(statusText || statusError) && (
              <div class="ko-status-bar">
                {statusText ? (
                  <span class="ko-status-text">{statusText}</span>
                ) : statusError ? (
                  <button
                    type="button"
                    class="ko-status-retry"
                    onClick={statusError.retry}
                  >
                    {statusError.message} · Retry
                  </button>
                ) : null}
              </div>
            )}

            <div class="ko-columns">
              <div class="ko-column">
                <div class="ko-col-header ko-col-header--short">
                  <span>SHORT</span>
                  {renderColumnHeaderBadge('short')}
                </div>
                <div class="ko-list">
                  {renderM1ColumnSection('short', stats.spot)}
                  {koBands.length > 0 && <div class="ko-section-divider">±2σ</div>}
                  {koBands.map((band) => renderBandSlot(band, 'short', stats.spot))}
                </div>
              </div>
              <div class="ko-column">
                <div class="ko-col-header ko-col-header--long">
                  <span>LONG</span>
                  {renderColumnHeaderBadge('long')}
                </div>
                <div class="ko-list">
                  {renderM1ColumnSection('long', stats.spot)}
                  {koBands.length > 0 && <div class="ko-section-divider">±2σ</div>}
                  {koBands.map((band) => renderBandSlot(band, 'long', stats.spot))}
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
