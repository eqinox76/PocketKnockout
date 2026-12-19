import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  LineSeries,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type LogicalRange,
} from 'lightweight-charts';
import {
  aggregateWeeklyCandles,
  buildTimeline,
  logicalSpanDays,
  mapLogicalRange,
  nextResolutionForSpan,
  pickInitialResolution,
  type CandleResolution,
} from '../data/candles';
import { aggregateWeeklyFanPoints } from '../data/fan';
import type { Candle, FanPoint, VolatilityBand, VolatilityWindowKey } from '../types';
import { FanPrimitive } from './FanPrimitive';

export const BAND_COLORS: Record<VolatilityWindowKey, string> = {
  '1y': '#bc8cff',
  '1q': '#d29922',
  '1m': '#58a6ff',
};

const BAND_LINE_STYLES: Record<VolatilityWindowKey, LineStyle> = {
  '1y': LineStyle.Dotted,
  '1q': LineStyle.Dashed,
  '1m': LineStyle.Dashed,
};

interface ChartProps {
  symbol: string;
  decimals: number;
  candles: readonly Candle[];
  fanPoints: readonly FanPoint[];
  bands: readonly VolatilityBand[];
  visibleWindows: ReadonlySet<VolatilityWindowKey>;
}

function toMedianLineData(points: readonly FanPoint[]) {
  return points.map((pt) => ({ time: pt.time, value: pt.p50 }));
}

export function Chart({
  symbol,
  decimals,
  candles,
  fanPoints,
  bands,
  visibleWindows,
}: ChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const medianSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const fanPrimitiveRef = useRef<FanPrimitive | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const dailyRef = useRef<readonly Candle[]>([]);
  const weeklyRef = useRef<readonly Candle[]>([]);
  const dailyFanRef = useRef<readonly FanPoint[]>([]);
  const weeklyFanRef = useRef<readonly FanPoint[]>([]);
  const dailyTimelineRef = useRef<readonly string[]>([]);
  const weeklyTimelineRef = useRef<readonly string[]>([]);
  const resolutionRef = useRef<CandleResolution>('1d');
  const isSwitchingRef = useRef(false);
  const didFitRef = useRef(false);
  const [resolution, setResolution] = useState<CandleResolution>('1d');

  const weeklyCandles = useMemo(() => aggregateWeeklyCandles(candles), [candles]);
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

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: '#0d1117' },
        textColor: '#8b949e',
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
        minBarSpacing: 0.25,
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

    let disposed = false;
    let unlockRafId = 0;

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
        const nextFan = targetRes === '1w' ? weeklyFanRef.current : dailyFanRef.current;
        series.setData([...nextCandles]);
        medianSeries.setData(toMedianLineData(nextFan));
        fanPrimitive.setPoints(nextFan);
        chart.timeScale().setVisibleLogicalRange(mappedRange);

        // Keep switching locked until the queued ApplyRange executes in the next animation frame.
        unlockRafId = window.requestAnimationFrame(() => {
          unlockRafId = 0;
          if (!disposed) {
            isSwitchingRef.current = false;
          }
        });
      });
    };

    chart.timeScale().subscribeVisibleLogicalRangeChange(onVisibleLogicalRangeChange);

    chartRef.current = chart;
    seriesRef.current = series;
    medianSeriesRef.current = medianSeries;
    fanPrimitiveRef.current = fanPrimitive;
    priceLinesRef.current = [];
    didFitRef.current = false;
    isSwitchingRef.current = false;

    return () => {
      disposed = true;
      if (unlockRafId !== 0) {
        window.cancelAnimationFrame(unlockRafId);
      }
      isSwitchingRef.current = false;
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onVisibleLogicalRangeChange);
      medianSeries.detachPrimitive(fanPrimitive);
      priceLinesRef.current = [];
      seriesRef.current = null;
      medianSeriesRef.current = null;
      fanPrimitiveRef.current = null;
      chartRef.current = null;
      chart.remove();
    };
  }, [symbol, decimals]);

  useEffect(() => {
    const series = seriesRef.current;
    const medianSeries = medianSeriesRef.current;
    const fanPrimitive = fanPrimitiveRef.current;
    const chart = chartRef.current;
    if (!series || !medianSeries || !fanPrimitive || !chart) return;

    dailyRef.current = candles;
    weeklyRef.current = weeklyCandles;
    dailyFanRef.current = fanPoints;
    weeklyFanRef.current = weeklyFanPoints;
    dailyTimelineRef.current = dailyTimeline;
    weeklyTimelineRef.current = weeklyTimeline;

    if (candles.length === 0) {
      series.setData([]);
      medianSeries.setData([]);
      fanPrimitive.setPoints([]);
      return;
    }

    if (!didFitRef.current) {
      const initial = pickInitialResolution(candles);
      isSwitchingRef.current = true;
      try {
        resolutionRef.current = initial;
        setResolution(initial);
        const data = initial === '1w' ? weeklyCandles : candles;
        const activeFan = initial === '1w' ? weeklyFanPoints : fanPoints;
        series.setData([...data]);
        medianSeries.setData(toMedianLineData(activeFan));
        fanPrimitive.setPoints(activeFan);
        chart.timeScale().fitContent();
        didFitRef.current = true;
      } finally {
        isSwitchingRef.current = false;
      }
      return;
    }

    const activeData = resolutionRef.current === '1w' ? weeklyCandles : candles;
    const activeFan = resolutionRef.current === '1w' ? weeklyFanPoints : fanPoints;
    series.setData([...activeData]);
    medianSeries.setData(toMedianLineData(activeFan));
    fanPrimitive.setPoints(activeFan);
  }, [
    symbol,
    decimals,
    candles,
    weeklyCandles,
    fanPoints,
    weeklyFanPoints,
    dailyTimeline,
    weeklyTimeline,
  ]);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;

    for (const line of priceLinesRef.current) {
      series.removePriceLine(line);
    }
    priceLinesRef.current = [];

    for (const band of bands) {
      if (!visibleWindows.has(band.key)) continue;

      const color = BAND_COLORS[band.key];
      const lineStyle = BAND_LINE_STYLES[band.key];

      priceLinesRef.current.push(
        series.createPriceLine({
          price: band.upper,
          color,
          lineWidth: 1,
          lineStyle,
          axisLabelVisible: true,
          title: `${band.label} +2σ`,
        }),
        series.createPriceLine({
          price: band.lower,
          color,
          lineWidth: 1,
          lineStyle,
          axisLabelVisible: true,
          title: `${band.label} -2σ`,
        }),
      );
    }
  }, [symbol, decimals, bands, visibleWindows]);

  return (
    <div class="chart-wrap">
      <div ref={containerRef} class="chart-container" />
      <span class="chart-res-badge" aria-label={`Chart resolution ${resolution.toUpperCase()}`}>
        {resolution.toUpperCase()}
      </span>
    </div>
  );
}
