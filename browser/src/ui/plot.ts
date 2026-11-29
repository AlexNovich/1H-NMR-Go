import { value, type State } from "../document/state.ts";
import { boundedBin, envelope, ppm, type View } from "../science/grid.ts";
import { ampText } from "./elements.ts";

export interface Position { x: number; y: number }
export interface PlotData {
  state: State;
  view: View;
  selection?: number;
  region?: number;
  preview?: Float64Array;
  comparePreview?: Float64Array;
  fit?: Float64Array;
  pivot?: number;
  anchors?: readonly { left: number; right: number }[];
  ghost?: { x: number; y: number };
  hoverX?: number;
  draft?: { from: Position; to: Position; horizontal: boolean; label?: string };
}

const UI_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

function formatTick(val: number, step: number): string {
  if (Math.abs(val) < step * 1e-7) val = 0;
  return Number(val.toPrecision(7)).toString().replace("-", "−");
}

export class Plot {
  private width = 1;
  private height = 1;
  private scaleX = 1;
  private scaleY = 1;
  private lastDpr = 0;
  private data?: PlotData;
  private cache = new WeakMap<Float64Array, { xMin: number; xMax: number; buckets: number; indices: number[] }>();
  readonly context: CanvasRenderingContext2D;

  constructor(readonly canvas: HTMLCanvasElement) {
    // Opaque 2D context enables native subpixel/ClearType font rendering in Chromium/Edge.
    this.context = (canvas.getContext("2d", { alpha: false }) ?? canvas.getContext("2d"))!;
    const observer = new ResizeObserver(entries => {
      const entry = entries[entries.length - 1];
      this.syncSize(entry);
      if (this.data) this.draw(this.data);
    });
    try {
      observer.observe(canvas, { box: "device-pixel-content-box" });
    } catch {
      observer.observe(canvas);
    }
    window.addEventListener("resize", () => {
      this.syncSize();
      if (this.data) this.draw(this.data);
    });
    const watchDpr = () => {
      try {
        window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener("change", () => {
          this.syncSize();
          if (this.data) this.draw(this.data);
          watchDpr();
        }, { once: true });
      } catch { /* fallback handled on draw/resize */ }
    };
    watchDpr();
    this.syncSize();
  }

  private syncSize(entry?: ResizeObserverEntry) {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(1, rect.width || this.canvas.clientWidth || 1);
    const cssH = Math.max(1, rect.height || this.canvas.clientHeight || 1);
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const expectedW = Math.round(cssW * dpr);
    const expectedH = Math.round(cssH * dpr);
    const devBox = entry?.devicePixelContentBoxSize?.[0];
    const useDevBox = !!devBox &&
      Math.abs(devBox.inlineSize - expectedW) <= 2 &&
      Math.abs(devBox.blockSize - expectedH) <= 2;
    const physW = Math.max(1, useDevBox ? Math.round(devBox!.inlineSize) : expectedW);
    const physH = Math.max(1, useDevBox ? Math.round(devBox!.blockSize) : expectedH);
    this.width = cssW;
    this.height = cssH;
    this.scaleX = physW / cssW;
    this.scaleY = physH / cssH;
    this.lastDpr = dpr;
    if (this.canvas.width !== physW || this.canvas.height !== physH) {
      this.canvas.width = physW;
      this.canvas.height = physH;
    }
    this.context.setTransform(this.scaleX, 0, 0, this.scaleY, 0, 0);
  }

  get box() {
    return {
      l: 58,
      r: Math.max(59, this.width - 16),
      t: 52,
      b: Math.max(53, this.height - 74),
    };
  }

  pixel(event: MouseEvent) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  position(point: Position, view: View): Position {
    const { l, r, t, b } = this.box;
    return {
      x: view.xMax - (point.x - l) / (r - l) * (view.xMax - view.xMin),
      y: view.yMax - (point.y - t) / (b - t) * (view.yMax - view.yMin),
    };
  }

  coordinate(point: Position, view: View): Position {
    const { l, r, t, b } = this.box;
    return {
      x: l + (view.xMax - point.x) / (view.xMax - view.xMin) * (r - l),
      y: t + (view.yMax - point.y) / (view.yMax - view.yMin) * (b - t),
    };
  }

  draw(data: PlotData) {
    this.data = data;
    const currentDpr = Math.min(window.devicePixelRatio || 1, 3);
    if (this.width <= 1 || currentDpr !== this.lastDpr) this.syncSize();

    const { state, view } = data;
    const { grid } = state;
    const ctx = this.context;
    const sx = this.scaleX;
    const sy = this.scaleY;
    const pxX = (v: number) => Math.round(v * sx) / sx;
    const pxY = (v: number) => Math.round(v * sy) / sy;
    const hairX = (v: number) => (Math.floor(v * sx) + 0.5) / sx;
    const hairY = (v: number) => (Math.floor(v * sy) + 0.5) / sy;
    const onePx = 1 / sx;
    const snapWidth = (cssPx: number) => Math.max(1, Math.round(cssPx * sx)) / sx;

    const { l, r, t, b } = this.box;
    const plotW = r - l;
    const plotH = b - t;

    ctx.setTransform(sx, 0, 0, sy, 0, 0);
    // Paint full opaque canvas white (required when alpha: false and enables ClearType text)
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, this.width, this.height);

    const xSpan = view.xMax - view.xMin;
    const rawTick = xSpan / Math.max(2, Math.floor(plotW / 86));
    const magnitude = 10 ** Math.floor(Math.log10(rawTick));
    const step = xSpan >= 6 && xSpan <= 18 && plotW / xSpan >= 44
      ? 1
      : ([1, 2, 2.5, 5, 10].find(size => size * magnitude >= rawTick) ?? 10) * magnitude;
    const minorStep = step / 5;

    // Clipped plot interior: bands, grid, baseline, trace, fit, markers, pivot, ghost
    ctx.save();
    ctx.beginPath();
    ctx.rect(pxX(l), pxY(t), pxX(r) - pxX(l), pxY(b) - pxY(t));
    ctx.clip();

    // Optional crisp dashed grid
    if (state.gridVisible) {
      ctx.save();
      ctx.strokeStyle = "#cfdcd7";
      ctx.lineWidth = onePx;
      ctx.setLineDash([4, 4]);
      const firstMajor = Math.ceil(view.xMin / step - 1e-9);
      for (let i = 0; i < 120 && (firstMajor + i) * step <= view.xMax + 1e-9; i++) {
        const x = hairX(this.coordinate({ x: (firstMajor + i) * step, y: 0 }, view).x);
        ctx.beginPath();
        ctx.moveTo(x, pxY(t));
        ctx.lineTo(x, pxY(b));
        ctx.stroke();
      }
      for (let i = 1; i < 4; i++) {
        const y = hairY(t + plotH * i / 4);
        ctx.beginPath();
        ctx.moveTo(pxX(l), y);
        ctx.lineTo(pxX(r), y);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Baseline quiet-range anchors
    if (data.anchors?.length) {
      ctx.save();
      for (const [idx, anchor] of data.anchors.entries()) {
        const high = Math.max(anchor.left, anchor.right) + state.calibration;
        const low = Math.min(anchor.left, anchor.right) + state.calibration;
        if (high < view.xMin || low > view.xMax) continue;
        const x1 = pxX(Math.max(l, this.coordinate({ x: high, y: 0 }, view).x));
        const x2 = pxX(Math.min(r, this.coordinate({ x: low, y: 0 }, view).x));
        ctx.fillStyle = "rgba(26, 83, 76, 0.11)";
        ctx.fillRect(x1, pxY(t), Math.max(onePx, x2 - x1), pxY(b) - pxY(t));
        ctx.strokeStyle = "rgba(26, 83, 76, 0.62)";
        ctx.lineWidth = onePx;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(hairX(x1), pxY(t)); ctx.lineTo(hairX(x1), pxY(b));
        ctx.moveTo(hairX(x2), pxY(t)); ctx.lineTo(hairX(x2), pxY(b));
        ctx.stroke();
        ctx.setLineDash([]);
        if (x2 - x1 >= 18) {
          ctx.fillStyle = "#164b44";
          ctx.font = `600 10.5px ${UI_FONT}`;
          ctx.textAlign = "center";
          ctx.fillText("A" + (idx + 1), pxX((x1 + x2) / 2), pxY(t + 14));
        }
      }
      ctx.restore();
    }

    // Subtle shaded vertical bands for integral ranges
    if (state.showIntegrals && state.regions.length) {
      for (const region of state.regions) {
        const x1 = this.coordinate({ x: ppm(grid, region.left) + state.calibration, y: 0 }, view).x;
        const x2 = this.coordinate({ x: ppm(grid, region.right) + state.calibration, y: 0 }, view).x;
        if (x2 < l || x1 > r) continue;
        const a = pxX(Math.max(l, x1));
        const c = pxX(Math.min(r, x2));
        const isSelected = region.id === data.region;
        ctx.fillStyle = isSelected ? "rgba(180, 83, 42, 0.10)" : "rgba(26, 83, 76, 0.055)";
        ctx.fillRect(a, pxY(t), Math.max(onePx, c - a), pxY(b) - pxY(t));
        ctx.strokeStyle = isSelected ? "rgba(180, 83, 42, 0.72)" : "rgba(26, 83, 76, 0.36)";
        ctx.lineWidth = isSelected ? snapWidth(1.25) : onePx;
        const tickTop = pxY(Math.max(t, b - 24));
        ctx.beginPath();
        if (x1 >= l && x1 <= r) { ctx.moveTo(hairX(x1), tickTop); ctx.lineTo(hairX(x1), pxY(b)); }
        if (x2 >= l && x2 <= r) { ctx.moveTo(hairX(x2), tickTop); ctx.lineTo(hairX(x2), pxY(b)); }
        ctx.stroke();
      }
    }

    // Zero baseline hairline
    if (view.yMin <= 0 && view.yMax >= 0) {
      const zero = hairY(this.coordinate({ x: 0, y: 0 }, view).y);
      ctx.strokeStyle = "#dce4e0";
      ctx.lineWidth = onePx;
      ctx.beginPath();
      ctx.moveTo(pxX(l), zero);
      ctx.lineTo(pxX(r), zero);
      ctx.stroke();
    }

    const buckets = Math.max(1, Math.round(plotW * sx));
    const drawTrace = (array: Float64Array, color: string, lineWidth: number, dash?: number[]) => {
      ctx.save();
      ctx.beginPath();
      const xMin = view.xMin - state.calibration;
      const xMax = view.xMax - state.calibration;
      let cache = this.cache.get(array);
      if (!cache || cache.xMin !== xMin || cache.xMax !== xMax || cache.buckets !== buckets) {
        cache = { xMin, xMax, buckets, indices: envelope(grid, array, xMin, xMax, buckets) };
        this.cache.set(array, cache);
      }
      for (const [i, index] of cache.indices.entries()) {
        const point = this.coordinate({ x: ppm(grid, index) + state.calibration, y: array[index]! }, view);
        if (i) ctx.lineTo(point.x, point.y);
        else ctx.moveTo(point.x, point.y);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = snapWidth(lineWidth);
      ctx.lineJoin = "round";
      if (dash) ctx.setLineDash(dash);
      ctx.stroke();
      ctx.restore();
    };

    if (data.comparePreview) {
      ctx.save();
      ctx.globalAlpha = 0.28;
      drawTrace(data.comparePreview, "#1a534c", Math.max(1, state.lineWidth * 4 / 3));
      ctx.restore();
    }
    drawTrace(data.preview ?? state.real, state.color, state.lineWidth * 4 / 3);
    if (data.fit) drawTrace(data.fit, "#c05621", 1.35, [6, 3]);

    // Phase pivot vertical guide
    if (data.pivot !== undefined) {
      const px = this.coordinate({ x: data.pivot, y: 0 }, view).x;
      if (px >= l && px <= r) {
        const hpx = hairX(px);
        ctx.save();
        ctx.strokeStyle = "#b4532a";
        ctx.lineWidth = snapWidth(1.2);
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(hpx, pxY(t));
        ctx.lineTo(hpx, pxY(b));
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "#b4532a";
        ctx.beginPath();
        ctx.moveTo(hpx, pxY(t + 10));
        ctx.lineTo(hpx - 5, pxY(t + 2));
        ctx.lineTo(hpx + 5, pxY(t + 2));
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    // Subtle vertical hover crosshair for active drawing modes
    if (data.hoverX !== undefined && data.hoverX >= l && data.hoverX <= r && !data.draft) {
      const hx = hairX(data.hoverX);
      ctx.save();
      ctx.strokeStyle = "rgba(26, 83, 76, 0.32)";
      ctx.lineWidth = onePx;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, pxY(t));
      ctx.lineTo(hx, pxY(b));
      ctx.stroke();
      ctx.restore();
    }

    // Peak markers (+)
    if (state.markersVisible) {
      ctx.save();
      ctx.strokeStyle = "#b24520";
      ctx.lineWidth = snapWidth(1.15);
      ctx.beginPath();
      let selPoint: Position | undefined;
      for (const peak of state.peaks) {
        const x = peak.ppm + state.calibration;
        if (x < view.xMin || x > view.xMax) continue;
        const point = this.coordinate({ x, y: state.real[boundedBin(grid, peak.ppm)]! }, view);
        const cx = hairX(point.x);
        const cy = hairY(point.y);
        const radius = peak.id === data.selection ? 6 : 3.5;
        if (peak.id === data.selection) selPoint = { x: cx, y: cy };
        ctx.moveTo(cx - radius, cy); ctx.lineTo(cx + radius, cy);
        ctx.moveTo(cx, cy - radius); ctx.lineTo(cx, cy + radius);
      }
      ctx.stroke();
      if (selPoint) {
        ctx.strokeStyle = "rgba(178, 69, 32, 0.45)";
        ctx.lineWidth = snapWidth(1.4);
        ctx.beginPath();
        ctx.arc(selPoint.x, selPoint.y, 9, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Live ghost snap circle in Pick mode
    if (data.ghost) {
      const gp = this.coordinate(data.ghost, view);
      if (gp.x >= l && gp.x <= r && gp.y >= t && gp.y <= b) {
        ctx.save();
        ctx.strokeStyle = "#b24520";
        ctx.fillStyle = "rgba(178, 69, 32, 0.14)";
        ctx.lineWidth = snapWidth(1.4);
        ctx.beginPath();
        ctx.arc(hairX(gp.x), hairY(gp.y), 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    ctx.restore();

    // Crisp 1-physical-pixel plot border frame
    const fl = hairX(l);
    const fr = hairX(r);
    const ft = hairY(t);
    const fb = hairY(b);
    ctx.strokeStyle = "#bcc9c3";
    ctx.lineWidth = onePx;
    ctx.strokeRect(fl, ft, fr - fl, fb - ft);

    // Minor X ticks (crisp 1-physical-pixel lines)
    ctx.strokeStyle = "#8a9b95";
    ctx.lineWidth = onePx;
    const minorPx = minorStep / xSpan * plotW;
    if (minorPx >= 5) {
      const firstMinor = Math.ceil(view.xMin / minorStep - 1e-9);
      ctx.beginPath();
      for (let i = 0; i < 600 && (firstMinor + i) * minorStep <= view.xMax + 1e-9; i++) {
        if ((firstMinor + i) % 5 === 0) continue;
        const x = this.coordinate({ x: (firstMinor + i) * minorStep, y: 0 }, view).x;
        if (x < l || x > r) continue;
        const hx = hairX(x);
        ctx.moveTo(hx, fb);
        ctx.lineTo(hx, pxY(b + 3.5));
      }
      ctx.stroke();
    }

    // Major X ticks and crisp pixel-snapped ppm labels
    const firstMajor = Math.ceil(view.xMin / step - 1e-9);
    ctx.font = `500 12px ${UI_FONT}`;
    ctx.fillStyle = "#1d2f2b";
    ctx.textAlign = "center";
    ctx.strokeStyle = "#5b6e68";
    ctx.lineWidth = onePx;
    for (let i = 0; i < 120 && (firstMajor + i) * step <= view.xMax + 1e-9; i++) {
      const shift = (firstMajor + i) * step;
      const x = this.coordinate({ x: shift, y: 0 }, view).x;
      if (x < l - 0.5 || x > r + 0.5) continue;
      const hx = hairX(x);
      ctx.beginPath();
      ctx.moveTo(hx, fb);
      ctx.lineTo(hx, pxY(b + 6));
      ctx.stroke();
      ctx.fillText(formatTick(shift, step), pxX(x), pxY(b + 20));
    }

    ctx.textAlign = "right";
    ctx.fillStyle = "#334742";
    ctx.font = `600 11.5px ${UI_FONT}`;
    ctx.fillText("ppm", pxX(r), pxY(b + 35));

    // Y ticks and crisp amplitude labels
    ctx.font = `11.5px ${UI_FONT}`;
    ctx.fillStyle = "#2d403b";
    ctx.strokeStyle = "#8a9b95";
    ctx.lineWidth = onePx;
    for (let i = 0; i <= 4; i++) {
      const y = t + plotH * i / 4;
      const hy = hairY(y);
      ctx.beginPath();
      ctx.moveTo(pxX(l - 4), hy);
      ctx.lineTo(fl, hy);
      ctx.stroke();
      const amplitude = view.yMax - (view.yMax - view.yMin) * i / 4;
      ctx.fillText(ampText(amplitude), pxX(l - 8), pxY(y + 4));
    }

    // Peak labels above top axis (3 decimals, rotated, exact pixel-snapped stems)
    if (state.labelMode !== "hidden") {
      const placed: number[] = [];
      ctx.textAlign = "left";
      const ordered = state.peaks.slice().sort((a, b) =>
        Number(b.id === data.selection) - Number(a.id === data.selection) ||
        Math.abs(b.intensity) - Math.abs(a.intensity));
      for (const peak of ordered) {
        const x = this.coordinate({ x: peak.ppm + state.calibration, y: 0 }, view).x;
        if (peak.labelVisible === false || x < l || x > r) continue;
        if (state.labelMode === "auto" && placed.some(px => Math.abs(px - x) < 16)) continue;
        placed.push(x);
        const isSel = peak.id === data.selection;
        const hx = hairX(x);
        ctx.strokeStyle = isSel ? "#b24520" : "#6f857e";
        ctx.lineWidth = isSel ? snapWidth(1.2) : onePx;
        ctx.beginPath();
        ctx.moveTo(hx, pxY(t - 1));
        ctx.lineTo(hx, pxY(t - 6));
        ctx.stroke();
        ctx.save();
        ctx.translate(pxX(x), pxY(t - 8));
        ctx.rotate(-Math.PI / 2);
        ctx.fillStyle = isSel ? "#b24520" : "#1e332e";
        ctx.font = (isSel ? "600 " : "500 ") + `11px ${UI_FONT}`;
        const val = peak.ppm + state.calibration;
        const text = (Math.abs(val) < 0.0005 ? 0 : val).toFixed(3) + (peak.needsReview ? " ?" : "");
        ctx.fillText(text, 0, 3.5);
        ctx.restore();
      }
    }

    // Integral brackets & crisp normalized H values below X axis
    if (state.showIntegrals) {
      ctx.textAlign = "center";
      let lastLabel = -Infinity;
      const bTop = pxY(b + 41);
      const bBar = hairY(b + 49);
      const bText = pxY(b + 65);
      for (const region of [...state.regions].sort((a, b) => a.left - b.left)) {
        const x1 = this.coordinate({ x: ppm(grid, region.left) + state.calibration, y: 0 }, view).x;
        const x2 = this.coordinate({ x: ppm(grid, region.right) + state.calibration, y: 0 }, view).x;
        if (x2 < l || x1 > r) continue;
        const a = hairX(Math.max(l, x1));
        const c = hairX(Math.min(r, x2));
        const isSel = region.id === data.region;
        ctx.strokeStyle = isSel ? "#b4532a" : "#245952";
        ctx.lineWidth = isSel ? snapWidth(1.6) : snapWidth(1.1);
        ctx.beginPath();
        ctx.moveTo(a, bTop);
        ctx.lineTo(a, bBar);
        ctx.lineTo(c, bBar);
        ctx.lineTo(c, bTop);
        ctx.stroke();
        if (isSel) {
          for (const hx of [x1, x2]) {
            if (hx < l || hx > r) continue;
            ctx.fillStyle = "#b4532a";
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = snapWidth(1.5);
            ctx.beginPath();
            ctx.arc(hairX(hx), bBar, 4.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
        }
        const mid = (a + c) / 2;
        if (mid - lastLabel < 30) continue;
        lastLabel = mid;
        const normalized = value(state, region);
        ctx.fillStyle = isSel ? "#b4532a" : "#18312c";
        ctx.font = `600 12px ${UI_FONT}`;
        const label = normalized === undefined
          ? "—"
          : (Math.abs(normalized) < 0.005 ? 0 : normalized).toFixed(2).replace("-", "−") +
            (state.normalization.anchor === region.id ? "*" : "");
        ctx.fillText(label, pxX(mid), bText);
      }
    }

    // Active drag selection rectangle + live span pill
    if (data.draft) {
      const { from, to, horizontal, label } = data.draft;
      const x = hairX(Math.min(from.x, to.x));
      const w = Math.max(onePx, pxX(Math.abs(from.x - to.x)));
      const top = horizontal ? ft : hairY(Math.min(from.y, to.y));
      const height = horizontal ? fb - ft : Math.max(onePx, pxY(Math.abs(from.y - to.y)));
      ctx.save();
      ctx.strokeStyle = "#1a534c";
      ctx.fillStyle = "rgba(26, 83, 76, 0.14)";
      ctx.lineWidth = snapWidth(1.2);
      ctx.fillRect(x, top, w, height);
      ctx.strokeRect(x, top, w, height);
      if (label && w > 8) {
        ctx.font = `600 11.5px ${UI_FONT}`;
        const tw = ctx.measureText(label).width;
        const pillW = Math.ceil(tw + 14);
        const pillH = 21;
        const pillX = pxX(Math.max(l + 4, Math.min(r - pillW - 4, x + w / 2 - pillW / 2)));
        const pillY = pxY(Math.max(t + 6, Math.min(b - pillH - 6, top + 8)));
        ctx.fillStyle = "#112522e8";
        ctx.beginPath();
        ctx.roundRect(pillX, pillY, pillW, pillH, 4);
        ctx.fill();
        ctx.fillStyle = "#fcf4e6";
        ctx.textAlign = "center";
        ctx.fillText(label, pxX(pillX + pillW / 2), pxY(pillY + 14.5));
      }
      ctx.restore();
    }
  }
}
