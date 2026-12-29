import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  LineSeries,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type LogicalRange,
  type SeriesMarker,
  type Time,
} from 'lightweight-charts';
import { computeMarketHistory } from '../data/barrierSolver';
import {
  aggregateWeeklyCandles,
  buildInitialDailyRange,
  buildTimeline,
  computeSmaSeries,
  findDailyCandleTime,
  findWeeklyCandleTime,
  logicalSpanDays,
  mapLogicalRange,
  nextResolutionForSpan,
  sampleWeeklyLinePoints,
  sampleWeeklyMarkers,
  zoomLogicalRange,
  type CandleResolution,
  type LinePoint,
} from '../data/candles';
import { aggregateWeeklyFanPoints } from '../data/fan';
import type {
  AssetClass,
  BarrierHorizonKey,
  Candle,
  Direction,
  FanPoint,
  MarketSignalMarker,
  PositionLimitTarget,
  SolvedBarrier,
  TrailingStopMultiple,
  TrailingStopTarget,
} from '../types';
import {
  BarrierDriftPrimitive,
  buildBarrierDriftPoints,
  type BarrierDriftSpec,
} from './BarrierDriftPrimitive';
import { FanPrimitive } from './FanPrimitive';

export const BAND_COLORS: Record<BarrierHorizonKey, string> = {
  '1q': '#d29922',
  '1m': '#58a6ff',
};

export const LIMIT_COLORS: Record<PositionLimitTarget['key'], string> = {
  mean: '#58a6ff',
  trim: '#d29922',
};

export const TRAILING_STOP_COLORS: Record<TrailingStopMultiple, string> = {
  1: '#a371f7',
  1.5: 'rgba(163, 113, 247, 0.65)',
};

const DIRECTION_COLORS: Record<Direction, string> = {
  long: '#2ea043',
  short: '#f85149',
};

const MIN_BAR_SPACING = 0.25;
const TAP_MAX_DURATION_MS = 250;
const DOUBLE_TAP_MAX_DELAY_MS = 300;
const TAP_MAX_MOVE_PX = 14;
const DOUBLE_TAP_MAX_DIST_PX = 36;
const ZOOM_SENSITIVITY_PX = 160;
const MIN_VISIBLE_BARS = 5;

export interface SelectedPositionChart {
  isin: string;
  direction: Direction;
  koBarrier: number;
  buyDate: string;
  financingRate: number;
  prob1mPct: number | null;
  prob1qPct: number | null;
  limitTargets: readonly PositionLimitTarget[];
  trailingStops: readonly TrailingStopTarget[];
}

function formatLimitEur(value: number): string {
  return `${value.toFixed(value < 0.1 ? 3 : 2)} €`;
}

interface ChartProps {
  symbol: string;
  assetClass: AssetClass;
  decimals: number;
  candles: readonly Candle[];
  fanPoints: readonly FanPoint[];
  solvedBarriers: readonly SolvedBarrier[];
  showBarriers: boolean;
  selectedPosition: SelectedPositionChart | null;
}

function buildBarrierSpecs(
  barriers: readonly SolvedBarrier[],
  asOf: string,
  dailyFanPoints: readonly FanPoint[],
  activeFanPoints: readonly FanPoint[],
): BarrierDriftSpec[] {
  if (!asOf || barriers.length === 0) return [];
  return barriers.map((barrier) => ({
    color: BAND_COLORS[barrier.key],
    dashed: barrier.key === '1q',
    barrier0: barrier.barrier,
    asOf,
    futurePoints: buildBarrierDriftPoints(barrier, dailyFanPoints, activeFanPoints),
  }));
}

function buildActiveBarrierSpecs(
  barriers: readonly SolvedBarrier[],
  showBarriers: boolean,
  selectedPosition: SelectedPositionChart | null,
  asOf: string,
  dailyFanPoints: readonly FanPoint[],
  activeFanPoints: readonly FanPoint[],
): BarrierDriftSpec[] {
  if (!asOf) return [];
  if (selectedPosition !== null) {
    return [
      {
        color: DIRECTION_COLORS[selectedPosition.direction],
        dashed: false,
        barrier0: selectedPosition.koBarrier,
        asOf,
        futurePoints: buildBarrierDriftPoints(
          {
            direction: selectedPosition.direction,
            barrier: selectedPosition.koBarrier,
            financingRate: selectedPosition.financingRate,
            horizonDays: Math.max(1, dailyFanPoints.length - 1),
          },
          dailyFanPoints,
          activeFanPoints,
        ),
      },
    ];
  }
  if (!showBarriers) return [];
  return buildBarrierSpecs(barriers, asOf, dailyFanPoints, activeFanPoints);
}

function buildPositionBuyMarkers(
  candles: readonly { time: string }[],
  selectedPosition: SelectedPositionChart,
  resolution: CandleResolution,
): SeriesMarker<Time>[] {
  const time =
    resolution === '1w'
      ? findWeeklyCandleTime(candles, selectedPosition.buyDate)
      : findDailyCandleTime(candles, selectedPosition.buyDate);
  if (!time) return [];
  return [
    {
      time: time as Time,
      position: selectedPosition.direction === 'long' ? 'belowBar' : 'aboveBar',
      shape: selectedPosition.direction === 'long' ? 'arrowUp' : 'arrowDown',
      color: DIRECTION_COLORS[selectedPosition.direction],
      text: 'BUY',
      size: 2,
    },
  ];
}

function toMedianLineData(points: readonly FanPoint[]) {
  return points.map((pt) => ({ time: pt.time, value: pt.p50 }));
}

function toSeriesMarkers(markers: readonly MarketSignalMarker[]): SeriesMarker<Time>[] {
  return markers.map((m) =>
    m.direction === 'long'
      ? {
          time: m.time as Time,
          position: 'belowBar',
          shape: 'arrowUp',
          color: '#2ea043',
          size: 1,
        }
      : {
          time: m.time as Time,
          position: 'aboveBar',
          shape: 'arrowDown',
          color: '#f85149',
          size: 1,
        },
  );
}

export function Chart({
  symbol,
  assetClass,
  decimals,
  candles,
  fanPoints,
  solvedBarriers,
  showBarriers,
  selectedPosition,
}: ChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const medianSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const smaSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const stretchLowSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const stretchHighSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const fanPrimitiveRef = useRef<FanPrimitive | null>(null);
  const barrierPrimitiveRef = useRef<BarrierDriftPrimitive | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const dailyRef = useRef<readonly Candle[]>([]);
  const weeklyRef = useRef<readonly Candle[]>([]);
  const dailySmaRef = useRef<readonly LinePoint[]>([]);
  const weeklySmaRef = useRef<readonly LinePoint[]>([]);
  const dailyStretchLowRef = useRef<readonly LinePoint[]>([]);
  const weeklyStretchLowRef = useRef<readonly LinePoint[]>([]);
  const dailyStretchHighRef = useRef<readonly LinePoint[]>([]);
  const weeklyStretchHighRef = useRef<readonly LinePoint[]>([]);
  const dailyMarkersRef = useRef<readonly SeriesMarker<Time>[]>([]);
  const weeklyMarkersRef = useRef<readonly SeriesMarker<Time>[]>([]);
  const dailyFanRef = useRef<readonly FanPoint[]>([]);
  const weeklyFanRef = useRef<readonly FanPoint[]>([]);
  const dailyTimelineRef = useRef<readonly string[]>([]);
  const weeklyTimelineRef = useRef<readonly string[]>([]);
  const solvedBarriersRef = useRef<readonly SolvedBarrier[]>(solvedBarriers);
  const showBarriersRef = useRef<boolean>(showBarriers);
  const selectedPositionRef = useRef<SelectedPositionChart | null>(selectedPosition);
  const asOfRef = useRef<string>('');
  const resolutionRef = useRef<CandleResolution>('1d');
  const isSwitchingRef = useRef(false);
  const didFitRef = useRef(false);
  const unlockRafRef = useRef(0);
  const [resolution, setResolution] = useState<CandleResolution>('1d');

  const scheduleSwitchUnlock = () => {
    if (unlockRafRef.current !== 0) {
      window.cancelAnimationFrame(unlockRafRef.current);
    }
    unlockRafRef.current = window.requestAnimationFrame(() => {
      unlockRafRef.current = 0;
      if (chartRef.current !== null) {
        isSwitchingRef.current = false;
      }
    });
  };

  const asOf = candles.length > 0 ? candles[candles.length - 1].time : '';
  const weeklyCandles = useMemo(() => aggregateWeeklyCandles(candles), [candles]);
  const dailySma200 = useMemo(() => computeSmaSeries(candles, 200), [candles]);
  const weeklySma200 = useMemo(() => sampleWeeklyLinePoints(dailySma200), [dailySma200]);
  const marketHistory = useMemo(
    () => computeMarketHistory(candles, assetClass),
    [candles, assetClass],
  );
  const dailyStretchLow = useMemo<LinePoint[]>(
    () => marketHistory.stretchBands.map((p) => ({ time: p.time, value: p.low })),
    [marketHistory],
  );
  const dailyStretchHigh = useMemo<LinePoint[]>(
    () => marketHistory.stretchBands.map((p) => ({ time: p.time, value: p.high })),
    [marketHistory],
  );
  const weeklyStretchLow = useMemo(
    () => sampleWeeklyLinePoints(dailyStretchLow),
    [dailyStretchLow],
  );
  const weeklyStretchHigh = useMemo(
    () => sampleWeeklyLinePoints(dailyStretchHigh),
    [dailyStretchHigh],
  );
  const dailyMarkers = useMemo(
    () => toSeriesMarkers(marketHistory.markers),
    [marketHistory],
  );
  const weeklyMarkers = useMemo(
    () => toSeriesMarkers(sampleWeeklyMarkers(weeklyCandles, marketHistory.markers)),
    [weeklyCandles, marketHistory],
  );
  const weeklyFanPoints = useMemo(() => aggregateWeeklyFanPoints(fanPoints), [fanPoints]);
  const dailyTimeline = useMemo(() => buildTimeline(candles, fanPoints), [candles, fanPoints]);
  const weeklyTimeline = useMemo(
    () => buildTimeline(weeklyCandles, weeklyFanPoints),
    [weeklyCandles, weeklyFanPoints],
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const minMove = Number((10 ** -decimals).toFixed(decimals));
    const priceFormat = {
      type: 'price' as const,
      precision: decimals,
      minMove,
    };

    const desktopQuery = window.matchMedia('(min-width: 768px)');
    const getChartSizing = (isDesktop: boolean) => ({
      fontSize: isDesktop ? 13 : 12,
      lineWidth: (isDesktop ? 2 : 1) as 1 | 2,
      smaColor: isDesktop ? 'rgba(227, 179, 65, 0.85)' : 'rgba(227, 179, 65, 0.7)',
      stretchLowColor: isDesktop ? 'rgba(46, 160, 67, 0.65)' : 'rgba(46, 160, 67, 0.45)',
      stretchHighColor: isDesktop ? 'rgba(248, 81, 73, 0.65)' : 'rgba(248, 81, 73, 0.45)',
    });
    const initialSizing = getChartSizing(desktopQuery.matches);

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: '#0d1117' },
        textColor: '#8b949e',
        fontSize: initialSizing.fontSize,
      },
      grid: {
        vertLines: { color: '#161b22' },
        horzLines: { color: '#161b22' },
      },
      rightPriceScale: {
        borderColor: '#21262d',
      },
      timeScale: {
        borderColor: '#21262d',
        minBarSpacing: MIN_BAR_SPACING,
      },
      autoSize: true,
    });

    const series = chart.addSeries(CandlestickSeries, {
      upColor: '#2ea043',
      downColor: '#f85149',
      borderVisible: false,
      wickUpColor: '#2ea043',
      wickDownColor: '#f85149',
      priceFormat,
    });

    const barrierPrimitive = new BarrierDriftPrimitive();
    series.attachPrimitive(barrierPrimitive);
    const markersPlugin = createSeriesMarkers(series, []);

    const smaSeries = chart.addSeries(LineSeries, {
      color: initialSizing.smaColor,
      lineWidth: initialSizing.lineWidth,
      priceFormat,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });

    const stretchLowSeries = chart.addSeries(LineSeries, {
      color: initialSizing.stretchLowColor,
      lineWidth: initialSizing.lineWidth,
      lineStyle: LineStyle.Dotted,
      priceFormat,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });

    const stretchHighSeries = chart.addSeries(LineSeries, {
      color: initialSizing.stretchHighColor,
      lineWidth: initialSizing.lineWidth,
      lineStyle: LineStyle.Dotted,
      priceFormat,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });

    const medianSeries = chart.addSeries(LineSeries, {
      color: '#58a6ff',
      lineWidth: 2,
      priceFormat,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });
    const fanPrimitive = new FanPrimitive();
    medianSeries.attachPrimitive(fanPrimitive);

    const onDesktopQueryChange = (event: MediaQueryListEvent) => {
      const sizing = getChartSizing(event.matches);
      chart.applyOptions({ layout: { fontSize: sizing.fontSize } });
      smaSeries.applyOptions({ color: sizing.smaColor, lineWidth: sizing.lineWidth });
      stretchLowSeries.applyOptions({
        color: sizing.stretchLowColor,
        lineWidth: sizing.lineWidth,
      });
      stretchHighSeries.applyOptions({
        color: sizing.stretchHighColor,
        lineWidth: sizing.lineWidth,
      });
    };
    desktopQuery.addEventListener('change', onDesktopQueryChange);

    let disposed = false;

    const onVisibleLogicalRangeChange = (range: LogicalRange | null) => {
      if (!range || isSwitchingRef.current || dailyRef.current.length === 0) {
        return;
      }

      const spanDays = logicalSpanDays(range, resolutionRef.current);
      const next = nextResolutionForSpan(resolutionRef.current, spanDays);
      if (next === resolutionRef.current) return;

      isSwitchingRef.current = true;
      queueMicrotask(() => {
        if (disposed) return;

        const currentRange = chart.timeScale().getVisibleLogicalRange();
        if (!currentRange || dailyRef.current.length === 0) {
          isSwitchingRef.current = false;
          return;
        }

        const prevRes = resolutionRef.current;
        const targetRes = nextResolutionForSpan(prevRes, logicalSpanDays(currentRange, prevRes));
        if (targetRes === prevRes) {
          isSwitchingRef.current = false;
          return;
        }

        const fromTimes = prevRes === '1w' ? weeklyTimelineRef.current : dailyTimelineRef.current;
        const toTimes = targetRes === '1w' ? weeklyTimelineRef.current : dailyTimelineRef.current;
        const mappedRange = mapLogicalRange(currentRange, fromTimes, prevRes, toTimes, targetRes);

        resolutionRef.current = targetRes;
        setResolution(targetRes);
        const nextCandles = targetRes === '1w' ? weeklyRef.current : dailyRef.current;
        const nextSma = targetRes === '1w' ? weeklySmaRef.current : dailySmaRef.current;
        const nextStretchLow =
          targetRes === '1w' ? weeklyStretchLowRef.current : dailyStretchLowRef.current;
        const nextStretchHigh =
          targetRes === '1w' ? weeklyStretchHighRef.current : dailyStretchHighRef.current;
        const nextMarkers =
          selectedPositionRef.current !== null
            ? buildPositionBuyMarkers(nextCandles, selectedPositionRef.current, targetRes)
            : targetRes === '1w'
              ? weeklyMarkersRef.current
              : dailyMarkersRef.current;
        const nextFan = targetRes === '1w' ? weeklyFanRef.current : dailyFanRef.current;
        series.setData([...nextCandles]);
        smaSeries.setData([...nextSma]);
        stretchLowSeries.setData([...nextStretchLow]);
        stretchHighSeries.setData([...nextStretchHigh]);
        markersPlugin.setMarkers([...nextMarkers]);
        medianSeries.setData(toMedianLineData(nextFan));
        fanPrimitive.setPoints(nextFan);
        barrierPrimitive.setBarriers(
          buildActiveBarrierSpecs(
            solvedBarriersRef.current,
            showBarriersRef.current,
            selectedPositionRef.current,
            asOfRef.current,
            dailyFanRef.current,
            nextFan,
          ),
        );
        chart.timeScale().setVisibleLogicalRange(mappedRange);

        // Keep switching locked until the queued ApplyRange executes in the next animation frame.
        scheduleSwitchUnlock();
      });
    };

    chart.timeScale().subscribeVisibleLogicalRangeChange(onVisibleLogicalRangeChange);

    interface TapPoint {
      time: number;
      x: number;
      y: number;
    }

    let firstTapStart: TapPoint | null = null;
    let lastTap: TapPoint | null = null;
    let zoomGesture: { lastY: number; anchorFraction: number } | null = null;

    const getPlotBounds = () => {
      const rect = container.getBoundingClientRect();
      return {
        left: rect.left,
        top: rect.top,
        plotWidth: Math.max(1, rect.width - chart.priceScale('right').width()),
        plotHeight: Math.max(1, rect.height - chart.timeScale().height()),
      };
    };

    const resetTouchState = () => {
      firstTapStart = null;
      lastTap = null;
      zoomGesture = null;
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        resetTouchState();
        return;
      }

      const touch = e.touches[0];
      const bounds = getPlotBounds();
      const localX = touch.clientX - bounds.left;
      const localY = touch.clientY - bounds.top;

      if (localX < 0 || localX >= bounds.plotWidth || localY < 0 || localY >= bounds.plotHeight) {
        firstTapStart = null;
        lastTap = null;
        return;
      }

      const now = e.timeStamp;
      if (
        lastTap !== null &&
        now - lastTap.time <= DOUBLE_TAP_MAX_DELAY_MS &&
        Math.hypot(touch.clientX - lastTap.x, touch.clientY - lastTap.y) <= DOUBLE_TAP_MAX_DIST_PX
      ) {
        zoomGesture = {
          lastY: touch.clientY,
          anchorFraction: localX / bounds.plotWidth,
        };
        firstTapStart = null;
        lastTap = null;
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      firstTapStart = { time: now, x: touch.clientX, y: touch.clientY };
    };

    const onTouchMove = (e: TouchEvent) => {
      if (zoomGesture) {
        if (e.touches.length !== 1) {
          zoomGesture = null;
          return;
        }

        const touch = e.touches[0];
        e.preventDefault();
        e.stopPropagation();

        const deltaY = touch.clientY - zoomGesture.lastY;
        zoomGesture.lastY = touch.clientY;
        if (deltaY === 0 || isSwitchingRef.current) return;

        const currentRange = chart.timeScale().getVisibleLogicalRange();
        if (!currentRange) return;

        const bounds = getPlotBounds();
        const timelineLen =
          resolutionRef.current === '1w'
            ? weeklyTimelineRef.current.length
            : dailyTimelineRef.current.length;
        const maxSpan = Math.min(
          bounds.plotWidth / MIN_BAR_SPACING,
          Math.max(timelineLen * 1.35, 60),
        );
        const nextRange = zoomLogicalRange(currentRange, zoomGesture.anchorFraction, deltaY, {
          sensitivityPx: ZOOM_SENSITIVITY_PX,
          minSpan: MIN_VISIBLE_BARS,
          maxSpan,
        });
        chart.timeScale().setVisibleLogicalRange(nextRange);
        return;
      }

      if (firstTapStart && e.touches.length === 1) {
        const touch = e.touches[0];
        if (
          Math.hypot(touch.clientX - firstTapStart.x, touch.clientY - firstTapStart.y) >
          TAP_MAX_MOVE_PX
        ) {
          firstTapStart = null;
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (zoomGesture) {
        e.preventDefault();
        e.stopPropagation();
        if (e.touches.length === 0) {
          zoomGesture = null;
        }
        return;
      }

      if (firstTapStart && e.touches.length === 0 && e.changedTouches.length === 1) {
        const touch = e.changedTouches[0];
        const withinTime = e.timeStamp - firstTapStart.time <= TAP_MAX_DURATION_MS;
        const withinDist =
          Math.hypot(touch.clientX - firstTapStart.x, touch.clientY - firstTapStart.y) <=
          TAP_MAX_MOVE_PX;
        lastTap =
          withinTime && withinDist ? { time: e.timeStamp, x: touch.clientX, y: touch.clientY } : null;
        firstTapStart = null;
      }
    };

    const onTouchCancel = () => {
      resetTouchState();
    };

    container.addEventListener('touchstart', onTouchStart, { capture: true, passive: false });
    container.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
    container.addEventListener('touchend', onTouchEnd, { capture: true, passive: false });
    container.addEventListener('touchcancel', onTouchCancel, { capture: true });

    chartRef.current = chart;
    seriesRef.current = series;
    markersPluginRef.current = markersPlugin;
    smaSeriesRef.current = smaSeries;
    stretchLowSeriesRef.current = stretchLowSeries;
    stretchHighSeriesRef.current = stretchHighSeries;
    medianSeriesRef.current = medianSeries;
    fanPrimitiveRef.current = fanPrimitive;
    barrierPrimitiveRef.current = barrierPrimitive;
    priceLinesRef.current = [];
    didFitRef.current = false;
    isSwitchingRef.current = false;

    return () => {
      disposed = true;
      if (unlockRafRef.current !== 0) {
        window.cancelAnimationFrame(unlockRafRef.current);
        unlockRafRef.current = 0;
      }
      isSwitchingRef.current = false;
      container.removeEventListener('touchstart', onTouchStart, { capture: true });
      container.removeEventListener('touchmove', onTouchMove, { capture: true });
      container.removeEventListener('touchend', onTouchEnd, { capture: true });
      container.removeEventListener('touchcancel', onTouchCancel, { capture: true });
      desktopQuery.removeEventListener('change', onDesktopQueryChange);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onVisibleLogicalRangeChange);
      markersPlugin.detach();
      series.detachPrimitive(barrierPrimitive);
      medianSeries.detachPrimitive(fanPrimitive);
      priceLinesRef.current = [];
      seriesRef.current = null;
      markersPluginRef.current = null;
      smaSeriesRef.current = null;
      stretchLowSeriesRef.current = null;
      stretchHighSeriesRef.current = null;
      medianSeriesRef.current = null;
      fanPrimitiveRef.current = null;
      barrierPrimitiveRef.current = null;
      chartRef.current = null;
      chart.remove();
    };
  }, [symbol, decimals]);

  useEffect(() => {
    const series = seriesRef.current;
    const markersPlugin = markersPluginRef.current;
    const smaSeries = smaSeriesRef.current;
    const stretchLowSeries = stretchLowSeriesRef.current;
    const stretchHighSeries = stretchHighSeriesRef.current;
    const medianSeries = medianSeriesRef.current;
    const fanPrimitive = fanPrimitiveRef.current;
    const barrierPrimitive = barrierPrimitiveRef.current;
    const chart = chartRef.current;
    if (
      !series ||
      !markersPlugin ||
      !smaSeries ||
      !stretchLowSeries ||
      !stretchHighSeries ||
      !medianSeries ||
      !fanPrimitive ||
      !barrierPrimitive ||
      !chart
    ) {
      return;
    }

    dailyRef.current = candles;
    weeklyRef.current = weeklyCandles;
    dailySmaRef.current = dailySma200;
    weeklySmaRef.current = weeklySma200;
    dailyStretchLowRef.current = dailyStretchLow;
    weeklyStretchLowRef.current = weeklyStretchLow;
    dailyStretchHighRef.current = dailyStretchHigh;
    weeklyStretchHighRef.current = weeklyStretchHigh;
    dailyMarkersRef.current = dailyMarkers;
    weeklyMarkersRef.current = weeklyMarkers;
    dailyFanRef.current = fanPoints;
    weeklyFanRef.current = weeklyFanPoints;
    dailyTimelineRef.current = dailyTimeline;
    weeklyTimelineRef.current = weeklyTimeline;
    asOfRef.current = asOf;

    if (candles.length === 0) {
      series.setData([]);
      smaSeries.setData([]);
      stretchLowSeries.setData([]);
      stretchHighSeries.setData([]);
      markersPlugin.setMarkers([]);
      medianSeries.setData([]);
      fanPrimitive.setPoints([]);
      barrierPrimitive.setBarriers([]);
      return;
    }

    if (!didFitRef.current) {
      isSwitchingRef.current = true;
      let scheduledUnlock = false;
      try {
        resolutionRef.current = '1d';
        setResolution('1d');
        const activeMarkers =
          selectedPositionRef.current !== null
            ? buildPositionBuyMarkers(candles, selectedPositionRef.current, '1d')
            : dailyMarkers;
        series.setData([...candles]);
        smaSeries.setData([...dailySma200]);
        stretchLowSeries.setData([...dailyStretchLow]);
        stretchHighSeries.setData([...dailyStretchHigh]);
        markersPlugin.setMarkers([...activeMarkers]);
        medianSeries.setData(toMedianLineData(fanPoints));
        fanPrimitive.setPoints(fanPoints);
        barrierPrimitive.setBarriers(
          buildActiveBarrierSpecs(
            solvedBarriersRef.current,
            showBarriersRef.current,
            selectedPositionRef.current,
            asOf,
            fanPoints,
            fanPoints,
          ),
        );
        chart
          .timeScale()
          .setVisibleLogicalRange(buildInitialDailyRange(candles.length, dailyTimeline.length));
        didFitRef.current = true;
        scheduleSwitchUnlock();
        scheduledUnlock = true;
      } finally {
        if (!scheduledUnlock) {
          isSwitchingRef.current = false;
        }
      }
      return;
    }

    const activeData = resolutionRef.current === '1w' ? weeklyCandles : candles;
    const activeSma = resolutionRef.current === '1w' ? weeklySma200 : dailySma200;
    const activeStretchLow =
      resolutionRef.current === '1w' ? weeklyStretchLow : dailyStretchLow;
    const activeStretchHigh =
      resolutionRef.current === '1w' ? weeklyStretchHigh : dailyStretchHigh;
    const activeMarkers =
      selectedPositionRef.current !== null
        ? buildPositionBuyMarkers(activeData, selectedPositionRef.current, resolutionRef.current)
        : resolutionRef.current === '1w'
          ? weeklyMarkers
          : dailyMarkers;
    const activeFan = resolutionRef.current === '1w' ? weeklyFanPoints : fanPoints;
    series.setData([...activeData]);
    smaSeries.setData([...activeSma]);
    stretchLowSeries.setData([...activeStretchLow]);
    stretchHighSeries.setData([...activeStretchHigh]);
    markersPlugin.setMarkers([...activeMarkers]);
    medianSeries.setData(toMedianLineData(activeFan));
    fanPrimitive.setPoints(activeFan);
    barrierPrimitive.setBarriers(
      buildActiveBarrierSpecs(
        solvedBarriersRef.current,
        showBarriersRef.current,
        selectedPositionRef.current,
        asOf,
        fanPoints,
        activeFan,
      ),
    );
  }, [
    symbol,
    decimals,
    candles,
    weeklyCandles,
    dailySma200,
    weeklySma200,
    dailyStretchLow,
    weeklyStretchLow,
    dailyStretchHigh,
    weeklyStretchHigh,
    dailyMarkers,
    weeklyMarkers,
    fanPoints,
    weeklyFanPoints,
    dailyTimeline,
    weeklyTimeline,
    asOf,
  ]);

  useEffect(() => {
    solvedBarriersRef.current = solvedBarriers;
    showBarriersRef.current = showBarriers;
    selectedPositionRef.current = selectedPosition;

    const series = seriesRef.current;
    const markersPlugin = markersPluginRef.current;
    const smaSeries = smaSeriesRef.current;
    const stretchLowSeries = stretchLowSeriesRef.current;
    const stretchHighSeries = stretchHighSeriesRef.current;
    const barrierPrimitive = barrierPrimitiveRef.current;
    if (
      !series ||
      !markersPlugin ||
      !smaSeries ||
      !stretchLowSeries ||
      !stretchHighSeries ||
      !barrierPrimitive
    ) {
      return;
    }

    const showNormal = selectedPosition === null;
    smaSeries.applyOptions({ visible: showNormal });
    stretchLowSeries.applyOptions({ visible: showNormal });
    stretchHighSeries.applyOptions({ visible: showNormal });

    const activeRes = resolutionRef.current;
    const activeCandles = activeRes === '1w' ? weeklyRef.current : dailyRef.current;
    markersPlugin.setMarkers(
      selectedPosition !== null
        ? buildPositionBuyMarkers(activeCandles, selectedPosition, activeRes)
        : [...(activeRes === '1w' ? weeklyMarkersRef.current : dailyMarkersRef.current)],
    );

    const activeFan = activeRes === '1w' ? weeklyFanPoints : fanPoints;
    barrierPrimitive.setBarriers(
      buildActiveBarrierSpecs(
        solvedBarriers,
        showBarriers,
        selectedPosition,
        asOf,
        fanPoints,
        activeFan,
      ),
    );

    for (const line of priceLinesRef.current) {
      series.removePriceLine(line);
    }
    priceLinesRef.current = [];

    if (selectedPosition !== null) {
      priceLinesRef.current.push(
        series.createPriceLine({
          price: selectedPosition.koBarrier,
          color: DIRECTION_COLORS[selectedPosition.direction],
          lineWidth: 2,
          lineVisible: false,
          axisLabelVisible: true,
          title:
            selectedPosition.prob1mPct !== null
              ? `KO · P ${selectedPosition.prob1mPct.toFixed(1)}%`
              : 'KO',
        }),
      );
      for (const target of selectedPosition.limitTargets) {
        priceLinesRef.current.push(
          series.createPriceLine({
            price: target.underlyingPrice,
            color: LIMIT_COLORS[target.key],
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            lineVisible: true,
            axisLabelVisible: true,
            title:
              target.certPrice !== null
                ? `${target.label} · ${formatLimitEur(target.certPrice)}`
                : target.label,
          }),
        );
      }
      for (const stop of selectedPosition.trailingStops) {
        if (stop.beyondKo) continue;
        priceLinesRef.current.push(
          series.createPriceLine({
            price: stop.underlyingPrice,
            color: TRAILING_STOP_COLORS[stop.multiple],
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            lineVisible: true,
            axisLabelVisible: true,
            title:
              stop.certPrice !== null
                ? `${stop.label} · ${formatLimitEur(stop.certPrice)}`
                : stop.label,
          }),
        );
      }
    } else if (showBarriers) {
      for (const item of solvedBarriers) {
        priceLinesRef.current.push(
          series.createPriceLine({
            price: item.barrier,
            color: BAND_COLORS[item.key],
            lineWidth: 2,
            lineVisible: false,
            axisLabelVisible: true,
            title: `${item.label} ${Math.round(item.targetP * 100)}%`,
          }),
        );
      }
    }

    const chart = chartRef.current;
    if (chart && didFitRef.current && !isSwitchingRef.current) {
      const ts = chart.timeScale();
      ts.scrollToPosition(ts.scrollPosition(), false);
    }
  }, [
    symbol,
    decimals,
    solvedBarriers,
    showBarriers,
    selectedPosition,
    asOf,
    fanPoints,
    weeklyFanPoints,
  ]);

  return (
    <div class="chart-wrap">
      <div ref={containerRef} class="chart-container" />
      <span class="chart-res-badge" aria-label={`Chart resolution ${resolution.toUpperCase()}`}>
        {resolution.toUpperCase()}
      </span>
    </div>
  );
}
