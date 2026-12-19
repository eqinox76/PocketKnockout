import type {
  AutoscaleInfo,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  Logical,
  SeriesAttachedParameter,
  Time,
} from 'lightweight-charts';
import type { FanPoint } from '../types';

interface PixelFanPoint {
  x: number;
  y05: number;
  y25: number;
  y75: number;
  y95: number;
}

class FanPaneRenderer implements IPrimitivePaneRenderer {
  private points: PixelFanPoint[] = [];

  setPoints(points: PixelFanPoint[]) {
    this.points = points;
  }

  draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]) {
    if (this.points.length < 2) return;

    target.useMediaCoordinateSpace(({ context: ctx }) => {
      this.fillBand(ctx, 'y95', 'y05', 'rgba(88, 166, 255, 0.12)');
      this.fillBand(ctx, 'y75', 'y25', 'rgba(88, 166, 255, 0.24)');
    });
  }

  private fillBand(
    ctx: CanvasRenderingContext2D,
    upperKey: 'y75' | 'y95',
    lowerKey: 'y25' | 'y05',
    fillStyle: string,
  ) {
    const pts = this.points;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0][upperKey]);
    for (let i = 1; i < pts.length; i += 1) {
      ctx.lineTo(pts[i].x, pts[i][upperKey]);
    }
    for (let i = pts.length - 1; i >= 0; i -= 1) {
      ctx.lineTo(pts[i].x, pts[i][lowerKey]);
    }
    ctx.closePath();
    ctx.fillStyle = fillStyle;
    ctx.fill();
  }
}

class FanPaneView implements IPrimitivePaneView {
  private readonly rendererImpl = new FanPaneRenderer();

  zOrder(): 'bottom' {
    return 'bottom';
  }

  setPoints(points: PixelFanPoint[]) {
    this.rendererImpl.setPoints(points);
  }

  renderer(): IPrimitivePaneRenderer {
    return this.rendererImpl;
  }
}

export class FanPrimitive implements ISeriesPrimitive<Time> {
  private readonly view = new FanPaneView();
  private readonly views: readonly IPrimitivePaneView[] = [this.view];
  private param: SeriesAttachedParameter<Time> | null = null;
  private points: readonly FanPoint[] = [];

  attached(param: SeriesAttachedParameter<Time>): void {
    this.param = param;
    this.updateAllViews();
  }

  detached(): void {
    this.param = null;
  }

  setPoints(points: readonly FanPoint[]): void {
    this.points = points;
    this.updateAllViews();
    this.param?.requestUpdate();
  }

  updateAllViews(): void {
    const param = this.param;
    if (!param || this.points.length < 2) {
      this.view.setPoints([]);
      return;
    }

    const timeScale = param.chart.timeScale();
    const series = param.series;
    const pixelPoints: PixelFanPoint[] = [];

    for (const pt of this.points) {
      const x = timeScale.timeToCoordinate(pt.time as Time);
      if (x === null) continue;
      const y05 = series.priceToCoordinate(pt.p05);
      const y25 = series.priceToCoordinate(pt.p25);
      const y75 = series.priceToCoordinate(pt.p75);
      const y95 = series.priceToCoordinate(pt.p95);
      if (y05 === null || y25 === null || y75 === null || y95 === null) continue;
      pixelPoints.push({ x, y05, y25, y75, y95 });
    }

    this.view.setPoints(pixelPoints);
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  autoscaleInfo(startTimePoint: Logical, endTimePoint: Logical): AutoscaleInfo | null {
    const param = this.param;
    if (!param || this.points.length === 0) return null;

    const timeScale = param.chart.timeScale();
    let minValue = Number.POSITIVE_INFINITY;
    let maxValue = Number.NEGATIVE_INFINITY;

    for (const pt of this.points) {
      const idx = timeScale.timeToIndex(pt.time as Time, true);
      if (idx === null || idx < startTimePoint || idx > endTimePoint) continue;
      if (pt.p05 < minValue) minValue = pt.p05;
      if (pt.p95 > maxValue) maxValue = pt.p95;
    }

    if (!Number.isFinite(minValue) || !Number.isFinite(maxValue)) return null;
    return { priceRange: { minValue, maxValue } };
  }
}
