import { useEffect, useRef } from 'preact/hooks';
import {
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  LineSeries,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
} from 'lightweight-charts';
import type { LinePoint } from '../data/candles';
import type { MarketSignalMarker } from '../types';

interface SimpleLineChartProps {
  decimals: number;
  points: readonly LinePoint[];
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

export function SimpleLineChart({ decimals, points, markers }: SimpleLineChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Line'> | null>(null);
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

    const lineSeries = chart.addSeries(LineSeries, {
      color: '#e6edf3',
      lineWidth: 2,
      priceFormat: {
        type: 'price',
        precision: decimals,
        minMove,
      },
      priceLineVisible: false,
      lastValueVisible: true,
      crosshairMarkerVisible: false,
    });

    const markersPlugin = createSeriesMarkers(lineSeries, []);

    chartRef.current = chart;
    seriesRef.current = lineSeries;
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

    series.setData([...points]);
    markersPlugin.setMarkers(toSeriesMarkers(markers));
    if (points.length > 0) {
      chart.timeScale().fitContent();
    }
  }, [decimals, points, markers]);

  return <div ref={containerRef} class="simple-chart-container" />;
}
