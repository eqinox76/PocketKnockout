import { useEffect, useRef } from 'preact/hooks';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  LineSeries,
  LineStyle,
} from 'lightweight-charts';

const SAMPLE_CANDLES = [
  { time: '2026-01-05', open: 585, high: 592, low: 581, close: 590 },
  { time: '2026-01-06', open: 590, high: 596, low: 587, close: 594 },
  { time: '2026-01-07', open: 594, high: 598, low: 588, close: 589 },
  { time: '2026-01-08', open: 589, high: 595, low: 586, close: 593 },
  { time: '2026-01-09', open: 593, high: 601, low: 591, close: 599 },
  { time: '2026-01-12', open: 599, high: 605, low: 596, close: 603 },
  { time: '2026-01-13', open: 603, high: 606, low: 597, close: 598 },
  { time: '2026-01-14', open: 598, high: 604, low: 595, close: 602 },
];

export function App() {
  const chartContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = chartContainerRef.current;
    if (!container) return;

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: '#0d1117' },
        textColor: '#8b949e',
      },
      grid: {
        vertLines: { color: '#161b22' },
        horzLines: { color: '#161b22' },
      },
      autoSize: true,
    });

    const candles = chart.addSeries(CandlestickSeries, {
      upColor: '#2ea043',
      downColor: '#f85149',
      borderVisible: false,
      wickUpColor: '#2ea043',
      wickDownColor: '#f85149',
    });
    candles.setData(SAMPLE_CANDLES);

    candles.createPriceLine({
      price: 580,
      color: '#f85149',
      lineWidth: 2,
      lineStyle: LineStyle.Dashed,
      title: 'KO Barrier',
    });

    const drift = chart.addSeries(LineSeries, {
      color: '#d29922',
      lineWidth: 1,
      lineStyle: LineStyle.Dotted,
      title: 'Financing Drift',
    });
    drift.setData(
      SAMPLE_CANDLES.map((c, idx) => ({
        time: c.time,
        value: 579 + idx * 0.35,
      })),
    );

    chart.timeScale().fitContent();

    return () => chart.remove();
  }, []);

  return (
    <div class="app-shell">
      <header class="top-bar">
        <span>PocketKnockout</span>
      </header>
      <div ref={chartContainerRef} class="chart-container" />
    </div>
  );
}
