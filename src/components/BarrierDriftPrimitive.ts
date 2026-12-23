import type {
  AutoscaleInfo,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  Logical,
  SeriesAttachedParameter,
  Time,
} from 'lightweight-charts';
import { TRADING_DAYS_PER_YEAR } from '../data/barrierSolver';
import type { FanPoint, SolvedBarrier } from '../types';

export interface BarrierDriftSpec {
  color: string;
  dashed: boolean;
  barrier0: number;
  asOf: string;
  futurePoints: readonly { time: string; price: number }[];
}

interface PixelBarrierDrift {
  color: string;
  dashed: boolean;
  y0: number;
  x0: number | null;
  points: readonly { x: number; y: number }[];
}

export function buildBarrierDriftPoints(
  barrier: Pick<SolvedBarrier, 'direction' | 'barrier' | 'financingRate'> & { horizonDays: number },
  dailyFanPoints: readonly FanPoint[],
  activeFanPoints: readonly FanPoint[],
): { time: string; price: number }[] {
  if (dailyFanPoints.length === 0) return [];

  const sign = barrier.direction === 'long' ? 1 : -1;
  const maxDay = Math.min(barrier.horizonDays, dailyFanPoints.length - 1);
  const priceAtDay = (day: number) =>
    barrier.barrier * Math.exp(sign * barrier.financingRate * (day / TRADING_DAYS_PER_YEAR));

  if (activeFanPoints === dailyFanPoints) {
    const out: { time: string; price: number }[] = [];
    for (let i = 0; i <= maxDay; i += 1) {
      out.push({ time: dailyFanPoints[i].time, price: priceAtDay(i) });
    }
    return out;
  }

  const dailyIndexByTime = new Map<string, number>();
  for (let i = 0; i < dailyFanPoints.length; i += 1) {
    dailyIndexByTime.set(dailyFanPoints[i].time, i);
  }

  const out: { time: string; price: number }[] = [];
  let lastIdx = -1;

  for (const pt of activeFanPoints) {
    const idx = dailyIndexByTime.get(pt.time);
    if (idx === undefined) continue;
    if (idx <= barrier.horizonDays) {
      out.push({ time: pt.time, price: priceAtDay(idx) });
      lastIdx = idx;
    } else if (lastIdx < barrier.horizonDays && out.length < 2) {
      out.push({ time: pt.time, price: priceAtDay(idx) });
      lastIdx = idx;
      break;
    } else {
      break;
    }
  }

  if (out.length === 0 && maxDay >= 0) {
    out.push({ time: dailyFanPoints[0].time, price: priceAtDay(0) });
  }
  return out;
}

class BarrierDriftRenderer implements IPrimitivePaneRenderer {
  private items: PixelBarrierDrift[] = [];

  setItems(items: PixelBarrierDrift[]) {
    this.items = items;
  }

  draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]) {
    if (this.items.length === 0) return;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      for (const item of this.items) {
        ctx.save();
        ctx.strokeStyle = item.color;
        ctx.fillStyle = item.color;
        ctx.lineWidth = 1.75;
        ctx.setLineDash(item.dashed ? [5, 4] : []);

        // Historical horizontal segment at B0 up to asOf
        const histEndX =
          item.x0 !== null ? Math.min(mediaSize.width, item.x0) : mediaSize.width;
        if (histEndX > 0) {
          ctx.beginPath();
          ctx.moveTo(0, item.y0);
          ctx.lineTo(histEndX, item.y0);
          ctx.stroke();
        }

        // Forward financing-drift segment from asOf to horizon T
        if (item.points.length >= 2) {
          ctx.beginPath();
          ctx.moveTo(item.points[0].x, item.points[0].y);
          for (let i = 1; i < item.points.length; i += 1) {
            ctx.lineTo(item.points[i].x, item.points[i].y);
          }
          ctx.stroke();

          const end = item.points[item.points.length - 1];
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(end.x, end.y, 3, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.restore();
      }
    });
  }
}

class BarrierDriftPaneView implements IPrimitivePaneView {
  private readonly rendererImpl = new BarrierDriftRenderer();

  zOrder(): 'top' {
    return 'top';
  }

  setItems(items: PixelBarrierDrift[]) {
    this.rendererImpl.setItems(items);
  }

  renderer(): IPrimitivePaneRenderer {
    return this.rendererImpl;
  }
}

export class BarrierDriftPrimitive implements ISeriesPrimitive<Time> {
  private readonly view = new BarrierDriftPaneView();
  private readonly views: readonly IPrimitivePaneView[] = [this.view];
  private param: SeriesAttachedParameter<Time> | null = null;
  private specs: readonly BarrierDriftSpec[] = [];

  attached(param: SeriesAttachedParameter<Time>): void {
    this.param = param;
    this.updateAllViews();
  }

  detached(): void {
    this.param = null;
  }

  setBarriers(specs: readonly BarrierDriftSpec[]): void {
    this.specs = specs;
    this.updateAllViews();
    this.param?.requestUpdate();
  }

  updateAllViews(): void {
    const param = this.param;
    if (!param || this.specs.length === 0) {
      this.view.setItems([]);
      return;
    }

    const timeScale = param.chart.timeScale();
    const series = param.series;
    const pixelItems: PixelBarrierDrift[] = [];

    for (const spec of this.specs) {
      const y0 = series.priceToCoordinate(spec.barrier0);
      if (y0 === null) continue;

      const asOfIdx = timeScale.timeToIndex(spec.asOf as Time, true);
      const x0 = asOfIdx !== null ? timeScale.logicalToCoordinate(asOfIdx as unknown as Logical) : null;

      const points: { x: number; y: number }[] = [];
      for (const pt of spec.futurePoints) {
        const idx = timeScale.timeToIndex(pt.time as Time, true);
        if (idx === null) continue;
        const x = timeScale.logicalToCoordinate(idx as unknown as Logical);
        const y = series.priceToCoordinate(pt.price);
        if (x === null || y === null) continue;
        points.push({ x, y });
      }

      pixelItems.push({
        color: spec.color,
        dashed: spec.dashed,
        y0,
        x0,
        points,
      });
    }

    this.view.setItems(pixelItems);
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  autoscaleInfo(startTimePoint: Logical, endTimePoint: Logical): AutoscaleInfo | null {
    const param = this.param;
    if (!param || this.specs.length === 0) return null;

    const timeScale = param.chart.timeScale();
    let minValue = Number.POSITIVE_INFINITY;
    let maxValue = Number.NEGATIVE_INFINITY;

    for (const spec of this.specs) {
      const asOfIdx = timeScale.timeToIndex(spec.asOf as Time, true);
      const endPt = spec.futurePoints[spec.futurePoints.length - 1];
      const endIdx = endPt ? timeScale.timeToIndex(endPt.time as Time, true) : asOfIdx;

      const overlaps =
        asOfIdx !== null &&
        endIdx !== null &&
        endIdx >= startTimePoint &&
        asOfIdx <= endTimePoint;
      const histVisible = asOfIdx !== null && asOfIdx >= startTimePoint;

      if (overlaps || histVisible) {
        if (spec.barrier0 < minValue) minValue = spec.barrier0;
        if (spec.barrier0 > maxValue) maxValue = spec.barrier0;
        if (endPt) {
          if (endPt.price < minValue) minValue = endPt.price;
          if (endPt.price > maxValue) maxValue = endPt.price;
        }
      }
    }

    if (!Number.isFinite(minValue) || !Number.isFinite(maxValue)) return null;
    return { priceRange: { minValue, maxValue } };
  }
}
