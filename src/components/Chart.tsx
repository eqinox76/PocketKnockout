import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type IRange,
  type Time,
} from 'lightweight-charts';
import {
  aggregateWeeklyCandles,
  calendarSpanDays,
  nextResolutionForSpan,
  pickInitialResolution,
  type CandleResolution,
} from '../data/candles';
import type { Candle, VolatilityBand, VolatilityWindowKey } from '../types';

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
  bands: readonly VolatilityBand[];
  visibleWindows: ReadonlySet<VolatilityWindowKey>;
}

export function Chart({ symbol, decimals, candles, bands, visibleWindows }: ChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const dailyRef = useRef<readonly Candle[]>([]);
  const weeklyRef = useRef<readonly Candle[]>([]);
  const resolutionRef = useRef<CandleResolution>('1d');
  const isSwitchingRef = useRef(false);
  const didFitRef = useRef(false);
  const [resolution, setResolution] = useState<CandleResolution>('1d');

  const weeklyCandles = useMemo(() => aggregateWeeklyCandles(candles), [candles]);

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

    const onVisibleTimeRangeChange = (range: IRange<Time> | null) => {
      if (
        !range ||
        isSwitchingRef.current ||
        dailyRef.current.length === 0 ||
        typeof range.from !== 'string' ||
        typeof range.to !== 'string'
      ) {
        return;
      }

      const spanDays = calendarSpanDays(range.from, range.to);
      const next = nextResolutionForSpan(resolutionRef.current, spanDays);
      if (next === resolutionRef.current) return;

      isSwitchingRef.current = true;
      try {
        resolutionRef.current = next;
        setResolution(next);
        const nextData = next === '1w' ? weeklyRef.current : dailyRef.current;
        series.setData([...nextData]);
        chart.timeScale().setVisibleRange({ from: range.from, to: range.to });
      } finally {
        isSwitchingRef.current = false;
      }
    };

    chart.timeScale().subscribeVisibleTimeRangeChange(onVisibleTimeRangeChange);

    chartRef.current = chart;
    seriesRef.current = series;
    priceLinesRef.current = [];
    didFitRef.current = false;

    return () => {
      chart.timeScale().unsubscribeVisibleTimeRangeChange(onVisibleTimeRangeChange);
      priceLinesRef.current = [];
      seriesRef.current = null;
      chartRef.current = null;
      chart.remove();
    };
  }, [symbol, decimals]);

  useEffect(() => {
    const series = seriesRef.current;
    const chart = chartRef.current;
    if (!series || !chart) return;

    dailyRef.current = candles;
    weeklyRef.current = weeklyCandles;

    if (candles.length === 0) {
      series.setData([]);
      return;
    }

    if (!didFitRef.current) {
      const initial = pickInitialResolution(candles);
      isSwitchingRef.current = true;
      try {
        resolutionRef.current = initial;
        setResolution(initial);
        const data = initial === '1w' ? weeklyCandles : candles;
        series.setData([...data]);
        chart.timeScale().fitContent();
        didFitRef.current = true;
      } finally {
        isSwitchingRef.current = false;
      }
      return;
    }

    const activeData = resolutionRef.current === '1w' ? weeklyCandles : candles;
    series.setData([...activeData]);
  }, [symbol, decimals, candles, weeklyCandles]);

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
