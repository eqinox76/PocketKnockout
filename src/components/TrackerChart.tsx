import { useEffect, useRef } from 'preact/hooks';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
} from 'lightweight-charts';
import type { Candle, MarketSignalMarker } from '../types';

interface TrackerChartProps {
  decimals: number;
  candles: readonly Candle[];
  markers: readonly MarketSignalMarker[];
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

export function TrackerChart({ decimals, candles, markers }: TrackerChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const minMove = Number((10 ** -decimals).toFixed(decimals));
    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: '#0d1117' },
        textColor: '#8b949e',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: '#161b22' },
        horzLines: { color: '#161b22' },
      },
      rightPriceScale: {
        borderColor: '#21262d',
        scaleMargins: { top: 0.18, bottom: 0.18 },
      },
      timeScale: {
        borderColor: '#21262d',
        fixLeftEdge: true,
        fixRightEdge: true,
      },
      handleScroll: false,
      handleScale: false,
      crosshair: {
        mode: CrosshairMode.Hidden,
      },
      autoSize: true,
    });

    const series = chart.addSeries(CandlestickSeries, {
      upColor: '#2ea043',
      downColor: '#f85149',
      borderVisible: false,
      wickUpColor: '#2ea043',
      wickDownColor: '#f85149',
      priceFormat: {
        type: 'price',
        precision: decimals,
        minMove,
      },
    });

    const markersPlugin = createSeriesMarkers(series, [], { autoScale: false });

    chartRef.current = chart;
    seriesRef.current = series;
    markersPluginRef.current = markersPlugin;

    return () => {
      markersPlugin.detach();
      markersPluginRef.current = null;
      seriesRef.current = null;
      chartRef.current = null;
      chart.remove();
    };
  }, [decimals]);

  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    const markersPlugin = markersPluginRef.current;
    if (!chart || !series || !markersPlugin) return;

    series.setData([...candles]);
    markersPlugin.setMarkers(toSeriesMarkers(markers));
    if (candles.length > 0) {
      chart.timeScale().fitContent();
    }
  }, [decimals, candles, markers]);

  return <div ref={containerRef} class="tracker-chart-container" />;
}
