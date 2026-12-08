import { useEffect, useRef } from 'preact/hooks';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  LineSeries,
  LineStyle,
} from 'lightweight-charts';
import type { Underlying } from '../types';

interface ChartProps {
  underlying: Underlying;
}

export function Chart({ underlying }: ChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const minMove = Number((10 ** -underlying.decimals).toFixed(underlying.decimals));
    const priceFormat = {
      type: 'price' as const,
      precision: underlying.decimals,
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
      },
      autoSize: true,
    });

    const candles = chart.addSeries(CandlestickSeries, {
      upColor: '#2ea043',
      downColor: '#f85149',
      borderVisible: false,
      wickUpColor: '#2ea043',
      wickDownColor: '#f85149',
      priceFormat,
    });
    candles.setData(underlying.candles);

    const shortKOs = underlying.knockouts.filter((k) => k.direction === 'short');
    const longKOs = underlying.knockouts.filter((k) => k.direction === 'long');

    if (shortKOs.length > 0) {
      const tightestShortKo = Math.min(...shortKOs.map((k) => k.koBarrier));
      candles.createPriceLine({
        price: tightestShortKo,
        color: '#f85149',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        title: 'Short KO',
      });
    }

    if (longKOs.length > 0) {
      const tightestLongKo = Math.max(...longKOs.map((k) => k.koBarrier));
      candles.createPriceLine({
        price: tightestLongKo,
        color: '#2ea043',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        title: 'Long KO',
      });

      const lastIndex = underlying.candles.length - 1;
      const drift = chart.addSeries(LineSeries, {
        color: '#d29922',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        title: 'Financing Drift',
        priceFormat,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      drift.setData(
        underlying.candles.map((c, idx) => ({
          time: c.time,
          value: tightestLongKo * (1 - 0.0002 * (lastIndex - idx)),
        })),
      );
    }

    chart.timeScale().fitContent();

    return () => chart.remove();
  }, [underlying]);

  return <div ref={containerRef} class="chart-container" />;
}
