import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  computeCurrentLeverage,
  computeKnockoutProbability,
  computeMarketContext,
  computePositionLimitTargets,
  computeTrailingStopTargets,
  resolveEffectiveTargetP,
  solveDirectionBarriers,
} from '../data/barrierSolver';
import { fetchFiveYearEod } from '../data/eod';
import { shouldUpdateEod } from '../data/eodLogic';
import { computeBlockBootstrapFan, isFanFresh } from '../data/fan';
import {
  getSolvedBarrierTargetRanges,
  isPositionCertFresh,
  isSolvedKnockoutsFresh,
} from '../data/knockoutLogic';
import {
  fetchKnockoutByIsin,
  fetchKnockoutsForTargets,
} from '../data/knockouts';
import { formatPrice, formatSignedPct, getSpotStats, hasIssuers } from '../data/symbols';
import {
  isValidIsoDate,
  loadCachedFan,
  loadCachedSolvedKnockouts,
  loadPositionCert,
  loadPositions,
  loadSolverSettings,
  normalizeIsin,
  parsePositionPrice,
  saveCachedFan,
  saveCachedSolvedKnockouts,
  savePositionCert,
  savePositions,
  saveSolverSettings,
} from '../storage';
import type {
  CachedEod,
  CachedFan,
  CachedSolvedKnockouts,
  Direction,
  DirectionBias,
  FinancingRatePreset,
  KnockoutCert,
  KoPosition,
  PositionCertInfo,
  PositionLimitTarget,
  SolvedBarrier,
  SolverSettings,
  StretchState,
  SymbolDef,
  TargetPMode,
  TrailingStopTarget,
  VolState,
} from '../types';
import {
  BAND_COLORS,
  Chart,
  LIMIT_COLORS,
  TRAILING_STOP_COLORS,
  type SelectedPositionChart,
} from './Chart';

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

function formatEurNumber(value: number): string {
  return value.toFixed(value < 0.1 ? 3 : 2);
}

function formatEurPrice(value: number): string {
  return `${formatEurNumber(value)} €`;
}

function formatSignedEur(value: number): string {
  const rounded = Number(value.toFixed(2));
  const clean = Object.is(rounded, -0) ? 0 : rounded;
  return `${clean > 0 ? '+' : ''}${clean.toFixed(2)} €`;
}

function formatPositionSize(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(4)));
}

function formatSignedNumber(value: number, decimals = 2): string {
  const rounded = Number(value.toFixed(decimals));
  const clean = Object.is(rounded, -0) ? 0 : rounded;
  return `${clean > 0 ? '+' : ''}${clean.toFixed(decimals)}`;
}

function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const STRETCH_META: Record<StretchState, { label: string; toneClass: string }> = {
  low: { label: 'LOW', toneClass: 'gate-pill--long' },
  mid: { label: 'MID', toneClass: 'gate-pill--muted' },
  high: { label: 'HIGH', toneClass: 'gate-pill--short' },
};

const VOL_STATE_LABELS: Record<VolState, string> = {
  calm: 'CALM',
  easing: 'EASING',
  rising: 'RISING',
  spike: 'SPIKE',
};

type GateInfoKey =
  | 'stretch20'
  | 'stretch50'
  | 'drawdown'
  | 'volTrend'
  | 'volatility'
  | 'volRank'
  | 'downUp'
  | 'gap'
  | 'targetP'
  | 'financing';

const GATE_INFO: Record<GateInfoKey, { title: string; text: string }> = {
  stretch20: {
    title: 'Stretch 20d',
    text: 'Distance from 20-day EMA in volatility units. Beyond ±1.25 marks a stretched move.',
  },
  stretch50: {
    title: 'Stretch 50d',
    text: 'Distance from 50-day EMA in volatility units, showing medium-term extension.',
  },
  drawdown: {
    title: '3M drawdown',
    text: 'Drop from the highest closing price in the last 63 trading days (1 quarter).',
  },
  volTrend: {
    title: 'Vol trend (5d/21d)',
    text: '5-day vs. 21-day volatility. Above 1.05x means volatility is expanding.',
  },
  volatility: {
    title: 'Volatility (1M / 1Q / 1Y)',
    text: 'Annualized Yang–Zhang volatility over 21, 63, and 252 trading days.',
  },
  volRank: {
    title: '1Y vol rank',
    text: 'Percentile of current 21-day volatility over the last year. 80%+ is high.',
  },
  downUp: {
    title: 'Down / Up vol',
    text: 'Ratio of downside to upside volatility over 21 days. Above 1.0 means bigger drops.',
  },
  gap: {
    title: 'Overnight gap',
    text: 'Share of 21-day variance coming from overnight open-to-previous-close gaps.',
  },
  targetP: {
    title: 'Target KO prob',
    text: 'Target knockout probability for KO barriers. Auto uses 5% calm, 2% rising/easing, 1% spike.',
  },
  financing: {
    title: 'Financing rate',
    text: 'Annual drift rate applied to KO barriers when estimating hit probabilities.',
  },
};

function biasBadgeMeta(
  bias: DirectionBias,
  direction: Direction,
): { label: string; toneClass: string } {
  if (bias === 'fav') {
    return {
      label: 'FAV',
      toneClass: direction === 'long' ? 'ko-col-badge--long' : 'ko-col-badge--short',
    };
  }
  if (bias === 'trim') {
    return { label: 'TRIM', toneClass: 'ko-col-badge--warn' };
  }
  return { label: 'NEUT', toneClass: 'ko-col-badge--muted' };
}

export function AnalysisView({
  symbolDef,
  cachedEod,
  onEodLoaded,
  onBack,
}: AnalysisViewProps) {
  const supportsKo = hasIssuers(symbolDef);
  const [isLoading, setIsLoading] = useState(() =>
    shouldUpdateEod(cachedEod, new Date(), symbolDef.exchangeTz),
  );
  const [error, setError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [cachedKo, setCachedKo] = useState<CachedSolvedKnockouts | null>(() =>
    loadCachedSolvedKnockouts(symbolDef.symbol),
  );
  const [koLoading, setKoLoading] = useState(false);
  const [koError, setKoError] = useState<string | null>(null);
  const [koRetryToken, setKoRetryToken] = useState(0);
  const [solverSettings, setSolverSettings] = useState<SolverSettings>(() =>
    loadSolverSettings(),
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [showBarriers, setShowBarriers] = useState(false);
  const [activeInfoKey, setActiveInfoKey] = useState<GateInfoKey | null>(null);
  const [eodInfoOpen, setEodInfoOpen] = useState(false);
  const [copiedIsin, setCopiedIsin] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [positions, setPositions] = useState<KoPosition[]>(() =>
    loadPositions(symbolDef.symbol),
  );
  const [posCerts, setPosCerts] = useState<Record<string, PositionCertInfo>>(() => {
    const map: Record<string, PositionCertInfo> = {};
    for (const pos of positions) {
      if (map[pos.isin]) continue;
      const cached = loadPositionCert(pos.isin);
      if (cached) map[pos.isin] = cached;
    }
    return map;
  });
  const [posCertLoading, setPosCertLoading] = useState<Record<string, boolean>>({});
  const [posCertRetryToken, setPosCertRetryToken] = useState(0);
  const [selectedPositionId, setSelectedPositionId] = useState<string | null>(null);
  const [addingPosition, setAddingPosition] = useState(false);
  const [posIsin, setPosIsin] = useState('');
  const [posDate, setPosDate] = useState(() => todayIsoDate());
  const [posPrice, setPosPrice] = useState('');
  const [posSize, setPosSize] = useState('');
  const [posError, setPosError] = useState<string | null>(null);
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
  const marketCtx = useMemo(
    () => computeMarketContext(candles, symbolDef.assetClass),
    [candles, symbolDef.assetClass],
  );

  const solvedBarriers = useMemo<SolvedBarrier[]>(() => {
    if (!stats || !marketCtx) return [];
    const effectiveP = resolveEffectiveTargetP(marketCtx, solverSettings.targetPMode);
    return [
      ...solveDirectionBarriers(
        stats.spot,
        marketCtx,
        'short',
        effectiveP,
        solverSettings.financingRate,
      ),
      ...solveDirectionBarriers(
        stats.spot,
        marketCtx,
        'long',
        effectiveP,
        solverSettings.financingRate,
      ),
    ];
  }, [stats?.spot, marketCtx, solverSettings.targetPMode, solverSettings.financingRate]);

  const barrierParamsKey = useMemo(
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
    if (!supportsKo || !stats || solvedBarriers.length === 0 || !barrierParamsKey) {
      setKoLoading(false);
      setKoError(null);
      return;
    }

    if (koRetryToken === 0 && isSolvedKnockoutsFresh(cachedKo, stats.asOf, barrierParamsKey)) {
      setKoLoading(false);
      setKoError(null);
      return;
    }

    let cancelled = false;
    setKoLoading(true);
    setKoError(null);

    const targets = getSolvedBarrierTargetRanges(solvedBarriers);
    fetchKnockoutsForTargets(symbolDef, targets)
      .then((certs) => {
        if (cancelled) return;
        const fresh: CachedSolvedKnockouts = {
          asOf: stats.asOf,
          paramsKey: barrierParamsKey,
          fetchedAt: Date.now(),
          certs,
        };
        saveCachedSolvedKnockouts(symbolDef.symbol, fresh);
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
  }, [supportsKo, symbolDef.symbol, stats?.asOf, barrierParamsKey, koRetryToken]);

  useEffect(() => {
    if (!supportsKo || !stats?.asOf || positions.length === 0) return;

    const asOf = stats.asOf;
    const uniqueIsins = Array.from(new Set(positions.map((p) => p.isin)));
    const cachedList: KnockoutCert[] = [];
    if (cachedKo && cachedKo.asOf === asOf) cachedList.push(...cachedKo.certs);

    const hydrated: Record<string, PositionCertInfo> = {};
    const toFetch: string[] = [];

    for (const isin of uniqueIsins) {
      const stored = loadPositionCert(isin);
      if (isPositionCertFresh(stored, asOf) && stored) {
        hydrated[isin] = stored;
        continue;
      }

      const existing = cachedList.find((c) => c.isin === isin);
      if (existing) {
        const info: PositionCertInfo = {
          isin: existing.isin,
          issuer: existing.issuer,
          direction: existing.direction,
          leverage: existing.leverage,
          koBarrier: existing.koBarrier,
          bid: existing.bid,
          ask: existing.ask,
          spreadPct: existing.spreadPct,
          asOf,
          fetchedAt: Date.now(),
        };
        savePositionCert(info);
        hydrated[isin] = info;
        continue;
      }

      toFetch.push(isin);
    }

    if (Object.keys(hydrated).length > 0) {
      setPosCerts((prev) => ({ ...prev, ...hydrated }));
    }

    if (toFetch.length === 0) return;

    let cancelled = false;
    setPosCertLoading((prev) => {
      const next = { ...prev };
      for (const isin of toFetch) next[isin] = true;
      return next;
    });

    for (const isin of toFetch) {
      fetchKnockoutByIsin(isin, asOf)
        .then((info) => {
          if (cancelled) return;
          if (info) {
            savePositionCert(info);
            setPosCerts((prev) => ({ ...prev, [isin]: info }));
          }
          setPosCertLoading((prev) => ({ ...prev, [isin]: false }));
        })
        .catch(() => {
          if (cancelled) return;
          setPosCertLoading((prev) => ({ ...prev, [isin]: false }));
        });
    }

    return () => {
      cancelled = true;
    };
  }, [positions, stats?.asOf, cachedKo, posCertRetryToken]);

  const computePosProbs = (
    cert: PositionCertInfo,
  ): { prob1mPct: number | null; prob1qPct: number | null } => {
    if (!stats || !marketCtx) return { prob1mPct: null, prob1qPct: null };
    const prob1mPct =
      computeKnockoutProbability({
        spot: stats.spot,
        barrier: cert.koBarrier,
        direction: cert.direction,
        sigma: marketCtx.yzVol1m,
        horizonDays: 21,
        financingRate: solverSettings.financingRate,
      }) * 100;
    const prob1qPct =
      computeKnockoutProbability({
        spot: stats.spot,
        barrier: cert.koBarrier,
        direction: cert.direction,
        sigma: Math.max(marketCtx.yzVol1m, marketCtx.yzVol1q),
        horizonDays: 63,
        financingRate: solverSettings.financingRate,
      }) * 100;
    return { prob1mPct, prob1qPct };
  };

  const computePosLimitTargets = (
    pos: KoPosition,
    cert: PositionCertInfo,
  ): PositionLimitTarget[] => {
    if (!stats || !marketCtx) return [];
    return computePositionLimitTargets({
      spot: stats.spot,
      ctx: marketCtx,
      direction: cert.direction,
      koBarrier: cert.koBarrier,
      bid: cert.bid,
      buyPrice: pos.buyPrice,
      size: pos.size,
    });
  };

  const computePosTrailingStops = (
    pos: KoPosition,
    cert: PositionCertInfo,
  ): TrailingStopTarget[] => {
    if (!stats || candles.length === 0) return [];
    return computeTrailingStopTargets({
      candles,
      buyDate: pos.buyDate,
      spot: stats.spot,
      direction: cert.direction,
      koBarrier: cert.koBarrier,
      bid: cert.bid,
      buyPrice: pos.buyPrice,
      size: pos.size,
    });
  };

  const selectedPositionChart = useMemo<SelectedPositionChart | null>(() => {
    if (!selectedPositionId) return null;
    const pos = positions.find((p) => p.id === selectedPositionId);
    if (!pos) return null;
    const cert = posCerts[pos.isin];
    if (!cert) return null;
    const { prob1mPct, prob1qPct } = computePosProbs(cert);
    return {
      isin: pos.isin,
      direction: cert.direction,
      koBarrier: cert.koBarrier,
      buyDate: pos.buyDate,
      financingRate: solverSettings.financingRate,
      prob1mPct,
      prob1qPct,
      limitTargets: computePosLimitTargets(pos, cert),
      trailingStops: computePosTrailingStops(pos, cert),
    };
  }, [
    selectedPositionId,
    positions,
    posCerts,
    candles,
    stats?.spot,
    marketCtx,
    solverSettings.financingRate,
  ]);

  const certsBySlot = useMemo(() => {
    const map = new Map<string, KnockoutCert>();
    if (
      !cachedKo ||
      !stats ||
      cachedKo.asOf !== stats.asOf ||
      cachedKo.paramsKey !== barrierParamsKey
    ) {
      return map;
    }
    for (const cert of cachedKo.certs) {
      map.set(`${cert.direction}:${cert.bandKey}`, cert);
    }
    return map;
  }, [cachedKo, stats?.asOf, barrierParamsKey]);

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

  function showToast(message: string) {
    setToastMessage(message);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      setCopiedIsin(null);
      timerRef.current = null;
    }, 1500);
  }

  async function handleCopyIsin(isin: string) {
    try {
      await navigator.clipboard.writeText(isin);
      setCopiedIsin(isin);
      showToast(`Copied ${isin}`);
    } catch {
      // Clipboard write unavailable or denied
    }
  }

  async function handleCopyLimitPrice(certPrice: number) {
    try {
      await navigator.clipboard.writeText(formatEurNumber(certPrice));
      setCopiedIsin(null);
      showToast(`Copied ${formatEurPrice(certPrice)}`);
    } catch {
      // Clipboard write unavailable or denied
    }
  }

  function renderInfoButton(key: GateInfoKey) {
    const isActive = activeInfoKey === key;
    return (
      <button
        type="button"
        class={`info-btn ${isActive ? 'info-btn--active' : ''}`}
        aria-label={`About ${GATE_INFO[key].title}`}
        onClick={() => setActiveInfoKey(isActive ? null : key)}
      >
        i
      </button>
    );
  }

  function openAddPosition() {
    setPosIsin('');
    setPosDate(todayIsoDate());
    setPosPrice('');
    setPosSize('');
    setPosError(null);
    setAddingPosition(true);
  }

  function cancelAddPosition() {
    setAddingPosition(false);
    setPosError(null);
  }

  function handleAddPosition(e: Event) {
    e.preventDefault();
    const isin = normalizeIsin(posIsin);
    if (!isin) {
      setPosError('Enter a valid 12-character ISIN');
      return;
    }
    if (!isValidIsoDate(posDate)) {
      setPosError('Enter a valid buy date');
      return;
    }
    const price = parsePositionPrice(posPrice);
    if (price === null) {
      setPosError('Enter a positive buy price');
      return;
    }
    const size = parsePositionPrice(posSize);
    if (size === null) {
      setPosError('Enter a positive position size');
      return;
    }

    const entry: KoPosition = {
      id: crypto.randomUUID(),
      isin,
      buyDate: posDate,
      buyPrice: price,
      size,
    };
    const next = [entry, ...positions].sort((a, b) => b.buyDate.localeCompare(a.buyDate));
    savePositions(symbolDef.symbol, next);
    setPositions(next);
    setAddingPosition(false);
    setPosError(null);
  }

  function handleDeletePosition(id: string) {
    const next = positions.filter((p) => p.id !== id);
    savePositions(symbolDef.symbol, next);
    setPositions(next);
    if (selectedPositionId === id) {
      setSelectedPositionId(null);
    }
  }

  function renderKoCard({
    key,
    label,
    dotColor,
    cert,
    spot,
    probPct,
  }: {
    key: string;
    label: string;
    dotColor: string;
    cert: KnockoutCert;
    spot: number;
    probPct?: number;
  }) {
    const distPct = spot !== 0 ? ((cert.koBarrier - spot) / spot) * 100 : 0;
    const isCopied = copiedIsin === cert.isin;
    const dirClass = cert.direction === 'long' ? 'ko-card--long' : 'ko-card--short';
    const copiedClass = isCopied ? 'ko-card--copied' : '';

    return (
      <button
        key={key}
        type="button"
        class={`ko-card ${dirClass} ${copiedClass}`}
        onClick={() => void handleCopyIsin(cert.isin)}
      >
        <div class="ko-card-row">
          <span class="ko-band-tag">
            <span class="vol-dot" style={{ backgroundColor: dotColor }} />
            <span>{label}</span>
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
        {probPct !== undefined && (
          <div class="ko-card-row ko-price-row num">
            <span>KO prob</span>
            <span class="ko-prob">{probPct.toFixed(1)}%</span>
          </div>
        )}
      </button>
    );
  }

  function renderSolvedSlot(barrier: SolvedBarrier, spot: number) {
    const cert = certsBySlot.get(`${barrier.direction}:${barrier.key}`);
    if (!cert) {
      return (
        <div
          key={`ko:${barrier.direction}:${barrier.key}`}
          class="ko-card ko-card--empty"
        >
          <span class="ko-band-tag">
            <span class="vol-dot" style={{ backgroundColor: BAND_COLORS[barrier.key] }} />
            <span>{barrier.label}</span>
          </span>
          <span class="ko-spread">{koLoading ? 'Loading…' : 'No KO ≤ 1%'}</span>
        </div>
      );
    }

    const actualProbPct =
      computeKnockoutProbability({
        spot,
        barrier: cert.koBarrier,
        direction: cert.direction,
        sigma: barrier.sigma,
        horizonDays: barrier.horizonDays,
        financingRate: barrier.financingRate,
      }) * 100;

    return renderKoCard({
      key: `ko:${cert.isin}:${barrier.key}`,
      label: barrier.label,
      dotColor: BAND_COLORS[barrier.key],
      cert,
      spot,
      probPct: actualProbPct,
    });
  }

  function renderColumnHeaderBadge(direction: Direction) {
    if (!marketCtx) return null;
    const bias = direction === 'long' ? marketCtx.longBias : marketCtx.shortBias;
    const meta = biasBadgeMeta(bias, direction);
    return <span class={`ko-col-badge ${meta.toneClass} num`}>{meta.label}</span>;
  }

  function renderBarrierColumnSection(direction: Direction, spot: number) {
    if (!marketCtx) {
      return <div class="ko-gate-blocked">Need 3M EOD for model</div>;
    }

    return barriersByDir[direction].map((barrier) => renderSolvedSlot(barrier, spot));
  }

  const subtitle = isLoading
    ? `${symbolDef.name} · Updating…`
    : stats
      ? `${symbolDef.name} · EOD ${stats.asOf}`
      : symbolDef.name;

  const eodNullInfo =
    !isLoading &&
    stats &&
    cachedEod?.trailingNullDate &&
    cachedEod.trailingNullDate > stats.asOf
      ? cachedEod.trailingNullDate
      : null;

  const activeTargetP =
    solverSettings.targetPMode !== 'auto'
      ? `${Math.round(solverSettings.targetPMode * 100)}%`
      : marketCtx
        ? `${Math.round(marketCtx.autoTargetP * 100)}%`
        : '—';

  const statusText = koLoading ? 'Updating KO quotes…' : null;

  const statusError = koError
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
            <span class="analysis-name-row">
              <span class="analysis-name">{subtitle}</span>
              {eodNullInfo && (
                <button
                  type="button"
                  class={`info-btn ${eodInfoOpen ? 'info-btn--active' : ''}`}
                  aria-label="About missing EOD data"
                  aria-expanded={eodInfoOpen}
                  onClick={() => setEodInfoOpen((open) => !open)}
                >
                  i
                </button>
              )}
            </span>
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

      {eodInfoOpen && eodNullInfo && (
        <div class="gate-info-box eod-info-banner" role="note">
          <strong class="gate-info-title">Incomplete Yahoo data:</strong> Last load returned null
          values for {eodNullInfo}. Showing the latest complete EOD bar instead.
        </div>
      )}

      <section class={`analysis-chart-pane ${supportsKo ? '' : 'analysis-chart-pane--expanded'}`}>
        {candles.length > 0 ? (
          <>
            <Chart
              symbol={symbolDef.symbol}
              assetClass={symbolDef.assetClass}
              decimals={symbolDef.decimals}
              candles={candles}
              fanPoints={fan?.points ?? []}
              solvedBarriers={solvedBarriers}
              showBarriers={showBarriers}
              selectedPosition={selectedPositionChart}
            />
            <div class="chart-status">
              {selectedPositionChart ? (
                <button
                  type="button"
                  class={`chart-badge chart-overlay-btn num ${
                    selectedPositionChart.direction === 'long'
                      ? 'chart-badge--long'
                      : 'chart-badge--short'
                  }`}
                  aria-label="Clear selected position from chart"
                  onClick={() => setSelectedPositionId(null)}
                >
                  {selectedPositionChart.direction === 'long' ? 'LONG' : 'SHORT'}
                  {selectedPositionChart.prob1mPct !== null &&
                  selectedPositionChart.prob1qPct !== null
                    ? ` · P1M ${selectedPositionChart.prob1mPct.toFixed(1)}% · P1Q ${selectedPositionChart.prob1qPct.toFixed(1)}%`
                    : ' · KO'}{' '}
                  · ×
                </button>
              ) : (
                solvedBarriers.length > 0 && (
                  <button
                    type="button"
                    class={`chart-badge chart-overlay-btn ${showBarriers ? 'chart-badge--active' : ''}`}
                    aria-pressed={showBarriers}
                    aria-label={showBarriers ? 'Hide KO barrier lines' : 'Show KO barrier lines'}
                    onClick={() => setShowBarriers((v) => !v)}
                  >
                    1M/1Q
                  </button>
                )
              )}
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

      {(supportsKo || marketCtx) && (
        <section class={`analysis-ko-pane ${supportsKo ? '' : 'analysis-ko-pane--compact'}`}>
          <div class="analysis-lower-scroll">
            {stats ? (
            <>
              {marketCtx && (
                <div class="gate-wrap">
                  <button
                    type="button"
                    class="gate-strip"
                    aria-expanded={drawerOpen}
                    onClick={() =>
                      setDrawerOpen((open) => {
                        if (open) setActiveInfoKey(null);
                        return !open;
                      })
                    }
                  >
                    <span class={`gate-pill ${STRETCH_META[marketCtx.stretchState].toneClass}`}>
                      {STRETCH_META[marketCtx.stretchState].label}
                    </span>
                    <span class="gate-metrics num">
                      <span>z {formatSignedNumber(marketCtx.z20, 1)}</span>
                      <span>{VOL_STATE_LABELS[marketCtx.volState]}</span>
                      {marketCtx.sma200Pct !== null && (
                        <span>200d {formatSignedPct(marketCtx.sma200Pct, 1)}</span>
                      )}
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
                      <div class="gate-diag-grid num">
                        <div class="gate-diag-item">
                          <span class="gate-diag-label">
                            Stretch 20d {renderInfoButton('stretch20')}
                          </span>
                          <span class="gate-diag-value">{formatSignedNumber(marketCtx.z20)}</span>
                        </div>
                        <div class="gate-diag-item">
                          <span class="gate-diag-label">
                            Stretch 50d {renderInfoButton('stretch50')}
                          </span>
                          <span class="gate-diag-value">{formatSignedNumber(marketCtx.z50)}</span>
                        </div>
                        <div class="gate-diag-item">
                          <span class="gate-diag-label">
                            3M drawdown {renderInfoButton('drawdown')}
                          </span>
                          <span class="gate-diag-value">{formatSignedPct(marketCtx.dd63Pct, 1)}</span>
                        </div>
                        <div class="gate-diag-item">
                          <span class="gate-diag-label">
                            Vol trend {renderInfoButton('volTrend')}
                          </span>
                          <span class="gate-diag-value">{marketCtx.volAccel.toFixed(2)}x</span>
                        </div>
                        <div class="gate-diag-item gate-diag-item--wide">
                          <span class="gate-diag-label">
                            Volatility (1M / 1Q / 1Y) {renderInfoButton('volatility')}
                          </span>
                          <span class="gate-diag-value">
                            {(marketCtx.yzVol1m * 100).toFixed(1)}% /{' '}
                            {(marketCtx.yzVol1q * 100).toFixed(1)}% /{' '}
                            {(marketCtx.yzVol1y * 100).toFixed(1)}%
                          </span>
                        </div>
                        <div class="gate-diag-item">
                          <span class="gate-diag-label">
                            1Y vol rank {renderInfoButton('volRank')}
                          </span>
                          <span class="gate-diag-value">{Math.round(marketCtx.volPct1y)}%</span>
                        </div>
                        <div class="gate-diag-item">
                          <span class="gate-diag-label">
                            Down / Up vol {renderInfoButton('downUp')}
                          </span>
                          <span class="gate-diag-value">{marketCtx.downUpRatio.toFixed(2)}</span>
                        </div>
                        <div class="gate-diag-item">
                          <span class="gate-diag-label">
                            Overnight gap {renderInfoButton('gap')}
                          </span>
                          <span class="gate-diag-value">{Math.round(marketCtx.gapShare * 100)}%</span>
                        </div>
                      </div>
                      {activeInfoKey && (
                        <div class="gate-info-box" role="note">
                          <strong class="gate-info-title">{GATE_INFO[activeInfoKey].title}:</strong>{' '}
                          {GATE_INFO[activeInfoKey].text}
                        </div>
                      )}
                      <div class="gate-control-row">
                        <span class="gate-control-label">
                          Target KO prob {renderInfoButton('targetP')}
                        </span>
                        <div class="gate-pills">
                          {TARGET_P_OPTIONS.map((opt) => (
                            <button
                              key={String(opt.value)}
                              type="button"
                              class={`solver-pill ${
                                solverSettings.targetPMode === opt.value
                                  ? 'solver-pill--active'
                                  : ''
                              }`}
                              onClick={() => updateSolverSettings({ targetPMode: opt.value })}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div class="gate-control-row">
                        <span class="gate-control-label">
                          Financing rate {renderInfoButton('financing')}
                        </span>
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

              {supportsKo && (statusText || statusError) && (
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

              {supportsKo && (
                <div class="ko-columns">
                  <div class="ko-column">
                    <div class="ko-col-header ko-col-header--short">
                      <span>SHORT</span>
                      {renderColumnHeaderBadge('short')}
                    </div>
                    <div class="ko-list">
                      {renderBarrierColumnSection('short', stats.spot)}
                    </div>
                  </div>
                  <div class="ko-column">
                    <div class="ko-col-header ko-col-header--long">
                      <span>LONG</span>
                      {renderColumnHeaderBadge('long')}
                    </div>
                    <div class="ko-list">
                      {renderBarrierColumnSection('long', stats.spot)}
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div class="ko-empty">
              {isLoading ? 'Loading certificates…' : 'Waiting for EOD spot price'}
            </div>
          )}

          {supportsKo && (
            <div class="positions-section">
            <div class="positions-header">
              <span class="positions-title num">
                {positions.length > 0 ? `POSITIONS · ${positions.length}` : 'POSITIONS'}
              </span>
              <button
                type="button"
                class="pos-add-btn"
                onClick={addingPosition ? cancelAddPosition : openAddPosition}
              >
                {addingPosition ? 'Cancel' : '+ Add'}
              </button>
            </div>

            {addingPosition && (
              <form class="pos-form" onSubmit={handleAddPosition}>
                <input
                  type="text"
                  class="pos-input num"
                  value={posIsin}
                  onInput={(e) => setPosIsin(e.currentTarget.value)}
                  placeholder="ISIN (e.g. DE000...)"
                  aria-label="ISIN"
                  autocapitalize="characters"
                  autocomplete="off"
                  spellcheck={false}
                />
                <div class="pos-form-row">
                  <input
                    type="text"
                    inputMode="decimal"
                    class="pos-input num"
                    value={posPrice}
                    onInput={(e) => setPosPrice(e.currentTarget.value)}
                    placeholder="Price (€)"
                    aria-label="Buy price in EUR"
                  />
                  <input
                    type="text"
                    inputMode="decimal"
                    class="pos-input num"
                    value={posSize}
                    onInput={(e) => setPosSize(e.currentTarget.value)}
                    placeholder="Size"
                    aria-label="Position size"
                  />
                </div>
                <input
                  type="date"
                  class="pos-input num"
                  value={posDate}
                  onInput={(e) => setPosDate(e.currentTarget.value)}
                  aria-label="Buy date"
                />
                {posError && <div class="pos-form-error">{posError}</div>}
                <div class="pos-form-actions">
                  <button type="button" class="pos-btn" onClick={cancelAddPosition}>
                    Cancel
                  </button>
                  <button type="submit" class="pos-btn pos-btn--primary">
                    Save
                  </button>
                </div>
              </form>
            )}

            <div class="pos-list">
              {positions.length === 0 && !addingPosition ? (
                <div class="pos-empty">No positions yet</div>
              ) : (
                positions.map((pos) => {
                  const cert = posCerts[pos.isin] ?? null;
                  const loading = Boolean(posCertLoading[pos.isin]);
                  const isSelected = selectedPositionId === pos.id;
                  const cost = pos.size * pos.buyPrice;
                  const sizePriceDate = `${formatPositionSize(pos.size)} × ${formatEurPrice(pos.buyPrice)} · ${pos.buyDate}`;

                  if (!cert) {
                    return (
                      <div key={pos.id} class="ko-card pos-card-wrap">
                        <div class="ko-card-row pos-card-top">
                          <span class="pos-isin num">{pos.isin}</span>
                          <div class="pos-card-actions">
                            {loading ? (
                              <span class="ko-spread">Loading…</span>
                            ) : (
                              <button
                                type="button"
                                class="pos-retry-btn"
                                onClick={() => setPosCertRetryToken((n) => n + 1)}
                              >
                                Retry
                              </button>
                            )}
                            <button
                              type="button"
                              class="pos-delete-btn"
                              aria-label={`Delete position ${pos.isin}`}
                              onClick={() => handleDeletePosition(pos.id)}
                            >
                              ×
                            </button>
                          </div>
                        </div>
                        <div class="ko-card-row ko-price-row num">
                          <span>{sizePriceDate}</span>
                          <span>Cost {formatEurPrice(cost)}</span>
                        </div>
                      </div>
                    );
                  }

                  const dirClass =
                    cert.direction === 'long' ? 'ko-card--long' : 'ko-card--short';
                  const dirPillClass =
                    cert.direction === 'long' ? 'pos-dir-pill--long' : 'pos-dir-pill--short';
                  const currentLeverage = stats
                    ? computeCurrentLeverage(stats.spot, cert.koBarrier, cert.direction)
                    : cert.leverage;
                  const distPct =
                    stats && stats.spot !== 0
                      ? ((cert.koBarrier - stats.spot) / stats.spot) * 100
                      : null;
                  const { prob1mPct, prob1qPct } = computePosProbs(cert);
                  const pnlEur =
                    cert.bid !== null ? (cert.bid - pos.buyPrice) * pos.size : null;
                  const pnlPct =
                    cert.bid !== null && pos.buyPrice > 0
                      ? ((cert.bid - pos.buyPrice) / pos.buyPrice) * 100
                      : null;
                  const toggleSelect = () =>
                    setSelectedPositionId((prev) => (prev === pos.id ? null : pos.id));
                  const limitTargets = isSelected ? computePosLimitTargets(pos, cert) : [];
                  const trailingStops = isSelected ? computePosTrailingStops(pos, cert) : [];

                  return (
                    <div
                      key={pos.id}
                      role="button"
                      tabIndex={0}
                      aria-pressed={isSelected}
                      class={`ko-card pos-card-wrap ${dirClass} ${
                        isSelected ? 'pos-card--selected' : ''
                      }`}
                      onClick={toggleSelect}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          toggleSelect();
                        }
                      }}
                    >
                      <div class="ko-card-row pos-card-top">
                        <span class="pos-title-group">
                          <span class={`pos-dir-pill ${dirPillClass}`}>
                            {cert.direction === 'long' ? 'LONG' : 'SHORT'}
                          </span>
                          <span class="ko-leverage num">
                            {currentLeverage !== null ? `${currentLeverage.toFixed(1)}x` : '—'}
                          </span>
                          <span class="pos-isin num">{pos.isin}</span>
                        </span>
                        <div class="pos-card-actions">
                          <span class="ko-spread num">
                            <span class="ko-issuer">{cert.issuer}</span>
                            {cert.spreadPct !== null
                              ? ` Spr ${cert.spreadPct.toFixed(2)}%`
                              : ''}
                          </span>
                          <button
                            type="button"
                            class="pos-delete-btn"
                            aria-label={`Delete position ${pos.isin}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeletePosition(pos.id);
                            }}
                          >
                            ×
                          </button>
                        </div>
                      </div>
                      <div class="ko-card-row">
                        <span class="ko-barrier num">
                          KO {formatPrice(cert.koBarrier, symbolDef.decimals)}
                          {distPct !== null && (
                            <span class="ko-distance"> ({formatSignedPct(distPct)})</span>
                          )}
                        </span>
                        {prob1mPct !== null && prob1qPct !== null && (
                          <span class="ko-price-row num">
                            KO prob{' '}
                            <span class="ko-prob">
                              1M {prob1mPct.toFixed(1)}% · 1Q {prob1qPct.toFixed(1)}%
                            </span>
                          </span>
                        )}
                      </div>
                      <div class="ko-card-row ko-price-row num">
                        <span>{sizePriceDate}</span>
                        {cert.bid !== null && pnlEur !== null && pnlPct !== null ? (
                          <span>
                            Bid {formatEurPrice(cert.bid)}{' '}
                            <span class={pnlEur >= 0 ? 'pct-long' : 'pct-short'}>
                              ({formatSignedEur(pnlEur)} / {formatSignedPct(pnlPct, 1)})
                            </span>
                          </span>
                        ) : (
                          <span>Cost {formatEurPrice(cost)}</span>
                        )}
                      </div>
                      {(limitTargets.length > 0 || trailingStops.length > 0) && (
                        <div class="pos-limits">
                          {limitTargets.map((t) => (
                            <button
                              key={t.key}
                              type="button"
                              class="pos-limit-row"
                              disabled={t.certPrice === null}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (t.certPrice !== null) void handleCopyLimitPrice(t.certPrice);
                              }}
                            >
                              <span class="pos-limit-left">
                                <span
                                  class="vol-dot"
                                  style={{ backgroundColor: LIMIT_COLORS[t.key] }}
                                />
                                <span class="pos-limit-label">{t.label}</span>
                                <span class="pos-limit-sub num">
                                  {formatPrice(t.underlyingPrice, symbolDef.decimals)} (
                                  {formatSignedPct(t.underlyingPct, 1)})
                                </span>
                              </span>
                              <span class="pos-limit-right num">
                                {t.certPrice !== null ? (
                                  <>
                                    <span class="pos-limit-eur">
                                      {formatEurPrice(t.certPrice)}
                                    </span>
                                    {t.pnlPct !== null && (
                                      <span class={t.pnlPct >= 0 ? 'pct-long' : 'pct-short'}>
                                        {formatSignedPct(t.pnlPct, 1)}
                                      </span>
                                    )}
                                  </>
                                ) : (
                                  <span class="ko-distance">—</span>
                                )}
                              </span>
                            </button>
                          ))}
                          {trailingStops.length > 0 && (
                            <>
                              <div class="pos-limits-heading">ATR TRAILING STOP</div>
                              {trailingStops.map((s) => (
                                <button
                                  key={s.label}
                                  type="button"
                                  class="pos-limit-row"
                                  disabled={s.certPrice === null}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (s.certPrice !== null) {
                                      void handleCopyLimitPrice(s.certPrice);
                                    }
                                  }}
                                >
                                  <span class="pos-limit-left">
                                    <span
                                      class="vol-dot"
                                      style={{ backgroundColor: TRAILING_STOP_COLORS[s.multiple] }}
                                    />
                                    <span class="pos-limit-label">{s.label}</span>
                                    <span class="pos-limit-sub num">
                                      {formatPrice(s.underlyingPrice, symbolDef.decimals)} (
                                      {formatSignedPct(s.underlyingPct, 1)})
                                    </span>
                                  </span>
                                  <span class="pos-limit-right num">
                                    {s.certPrice !== null ? (
                                      <>
                                        <span class="pos-limit-eur">
                                          {formatEurPrice(s.certPrice)}
                                        </span>
                                        {s.pnlPct !== null && (
                                          <span class={s.pnlPct >= 0 ? 'pct-long' : 'pct-short'}>
                                            {formatSignedPct(s.pnlPct, 1)}
                                          </span>
                                        )}
                                      </>
                                    ) : s.beyondKo ? (
                                      <span class="ko-distance">Past KO</span>
                                    ) : (
                                      <span class="ko-distance">—</span>
                                    )}
                                  </span>
                                </button>
                              ))}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
          )}
        </div>

        {toastMessage && (
          <div class="copy-toast num" role="status" aria-live="polite">
            {toastMessage}
          </div>
        )}
      </section>
      )}
    </div>
  );
}
