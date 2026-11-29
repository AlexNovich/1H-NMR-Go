import { printableText } from "./glyphs";
import { formatTick, ppmTicks, routeLevels, spread, validateRoutes, type Point } from "./layout";
import { number, tracePath } from "./trace";

export const PAGE_WIDTH = 297 / 25.4 * 72;
export const PAGE_HEIGHT = 210 / 25.4 * 72;

const NS = "http://www.w3.org/2000/svg";
const LEFT = 30;
const RIGHT = PAGE_WIDTH - 24;
const TOP = 24;
const BOTTOM = PAGE_HEIGHT - 22;
const WIDTH = RIGHT - LEFT;
const LABEL_INSET = 6.5;
const LABEL_SPACING = 16;
const CAPACITY = Math.floor((WIDTH - 2 * LABEL_INSET) / LABEL_SPACING) + 1;
const LEADER = "#31556f";
const AXIS = "#38424c";
const FONT = "DejaVu Sans";
let pageId = 0;

export interface PrintSnapshot {
  grid: { offset: number; step: number; size: number };
  real: Float64Array;
  calibration: number;
  view: { xMin: number; xMax: number; yMin: number; yMax: number };
  caption: string;
  color: string;
  lineWidth: number;
  gridVisible: boolean;
  markersVisible: boolean;
  labelMode: "auto" | "all" | "hidden";
  showIntegrals: boolean;
  regions: readonly { left: number; right: number; value?: number; reference?: boolean }[];
  peaks: readonly { ppm: number; intensity: number; labelVisible?: boolean; needsReview?: boolean }[];
  selectedPeak?: number;
  normalization?: "absent" | "unverified" | "reference" | "frozen";
  notes: readonly string[];
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number>) {
  const result = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) {
    result.setAttribute(key, typeof value === "number" ? number(value) : value);
  }
  return result;
}

function path(points: readonly Point[], color: string, width: number, attributes = {}) {
  return svg("path", {
    d: points.map(([x, y], index) => (index ? "L" : "M") + number(x) + " " + number(y)).join(""),
    fill: "none", stroke: color, "stroke-width": width, ...attributes,
  });
}

function text(x: number, y: number, value: string, size: number, attributes = {}) {
  const result = svg("text", { x, y, "font-size": size, ...attributes });
  result.textContent = value;
  return result;
}

function wrap(value: string, measure: (value: string) => number, kind: string): string[] {
  if (!value) return [];
  if (value.length > 4096 || !printableText(value) || /[\p{Cc}\p{Cf}]/u.test(value.replaceAll("\n", ""))) {
    throw new Error(`${kind} contains unsupported text. Shorten it or use standard text and symbols.`);
  }
  const lines: string[] = [];
  for (const paragraph of value.split("\n")) {
    let current = "";
    for (const character of paragraph) {
      if (current && measure(current + character) > WIDTH) {
        const split = current.lastIndexOf(" ");
        lines.push(split <= 0 ? current : current.slice(0, split));
        current = split <= 0 ? "" : current.slice(split + 1);
      }
      current += character;
    }
    lines.push(current.trimEnd());
    if (lines.length > 3) throw new Error(`${kind} is too long for three readable lines. Shorten it before printing.`);
  }
  return lines;
}

function addNote(notes: string[], note: string): void {
  if (!notes.includes(note)) notes.push(note);
}

/** Render an already committed view. The caller loads the bundled font before layout. */
export function renderPrint(snapshot: PrintSnapshot): SVGSVGElement {
  const { calibration, grid, real, view } = snapshot;
  const xMin = Math.min(view.xMin, view.xMax);
  const xMax = Math.max(view.xMin, view.xMax);
  const { yMin, yMax } = view;
  const ySpan = yMax - yMin;
  const xSpan = xMax - xMin;
  if (!(xSpan > 0 && ySpan > 0 && Number.isFinite(xSpan) && Number.isFinite(ySpan))) {
    throw new Error("Use finite, nonempty view limits before printing.");
  }
  const offset = grid.offset + calibration;
  if (!Number.isFinite(offset) || !Number.isFinite(grid.step) || !grid.step ||
      grid.size !== real.length || real.length < 2) {
    throw new Error("The spectrum grid is invalid.");
  }
  if (!/^#[\da-f]{6}$/i.test(snapshot.color) || !Number.isFinite(snapshot.lineWidth) || snapshot.lineWidth <= 0) {
    throw new Error("Use a valid opaque RGB trace colour and a positive stroke width.");
  }

  const canvas = document.createElement("canvas").getContext("2d");
  if (!canvas) throw new Error("Print font measurement is unavailable.");
  const measure = (value: string, size: number): number => {
    canvas.font = `${size}px "${FONT}"`;
    return canvas.measureText(value).width;
  };
  const caption = wrap(snapshot.caption, value => measure(value, 11.5), "Header");
  const x = (ppm: number) => LEFT + (xMax - ppm) / xSpan * WIDTH;

  const visiblePeaks = snapshot.peaks.flatMap((peak, index) => {
    const ppm = peak.ppm + calibration;
    return ppm >= xMin && ppm <= xMax ? [{ ...peak, index, ppm }] : [];
  });
  const candidates = snapshot.labelMode === "hidden" ? [] : visiblePeaks.filter(peak => peak.labelVisible !== false);
  const ranked = candidates.sort((a, b) => {
    if (a.index === snapshot.selectedPeak) return -1;
    if (b.index === snapshot.selectedPeak) return 1;
    return Math.abs(b.intensity) - Math.abs(a.intensity) || b.ppm - a.ppm || a.index - b.index;
  });
  const peaks = (snapshot.labelMode === "auto" ? ranked.slice(0, CAPACITY) : ranked)
    .sort((a, b) => b.ppm - a.ppm || a.index - b.index)
    .map(peak => ({
      anchor: x(peak.ppm),
      value: (Math.abs(peak.ppm) < 0.0005 ? 0 : peak.ppm).toFixed(3) + (peak.needsReview ? " ?" : ""),
    }));
  const peakSpacing = Math.min(LABEL_SPACING, (WIDTH - 2 * LABEL_INSET) / Math.max(1, peaks.length - 1));
  const peakCenters = spread(peaks.map(peak => peak.anchor), LEFT + LABEL_INSET, RIGHT - LABEL_INSET, peakSpacing);

  const ranges = snapshot.showIntegrals ? snapshot.regions.flatMap(region => {
    const high = Math.max(region.left, region.right) + calibration;
    const low = Math.min(region.left, region.right) + calibration;
    if (high < xMin || low > xMax) return [];
    const a = x(Math.min(high, xMax));
    const b = x(Math.max(low, xMin));
    const raw = region.value !== undefined && Number.isFinite(region.value) ? region.value : undefined;
    const value = (high > xMax ? "‹" : "") +
      (raw === undefined ? "?" : (Math.abs(raw) < 0.005 ? 0 : raw).toFixed(2).replace("-", "−")) +
      (region.reference ? "*" : "") + (low < xMin ? "›" : "");
    return [{ a, b, anchor: (a + b) / 2, value, raw, reference: region.reference }];
  }).sort((a, b) => a.anchor - b.anchor) : [];
  if (ranges.length > CAPACITY) {
    throw new Error("Integral values do not fit in one readable row. Zoom to fewer ranges before printing.");
  }
  const rangeAnchors = ranges.map(range => range.anchor);
  const rangeCenters = spread(rangeAnchors, LEFT + LABEL_INSET, RIGHT - LABEL_INSET, LABEL_SPACING);
  const levels = routeLevels(rangeAnchors, rangeCenters);

  const notes = [...snapshot.notes];
  if (ranges.length) {
    if (snapshot.normalization === "absent" || snapshot.normalization === "unverified" ||
        ranges.some(range => range.raw === undefined)) {
      addNote(notes, "Integral normalization unverified; assign a reference before interpreting values.");
    } else {
      addNote(notes, "Integrals in H." + (ranges.some(range => range.reference) ? " * Reference integral." : ""));
      if (snapshot.normalization === "frozen") addNote(notes, "Integral scale retained after deleting the reference.");
    }
    const endpoints = [...ranges].sort((a, b) => a.a - b.a);
    let last = -Infinity;
    for (const range of endpoints) {
      if (range.a < last) {
        addNote(notes, "Integration ranges overlap; values are per range.");
        break;
      }
      last = Math.max(last, range.b);
    }
  }
  if (visiblePeaks.some(peak => peak.needsReview)) addNote(notes, "Picked peak positions require review.");
  const footer = notes.flatMap(note => wrap(note, value => measure(value, 8), "Scientific note"));
  const maxWidth = (entries: { value: string }[]) =>
    entries.reduce((maximum, entry) => Math.max(maximum, measure(entry.value, 9.5)), 0);
  const maxLength = maxWidth(ranges);
  const base = BOTTOM - (footer.length ? 10 * footer.length + 6 : 0);
  const upper = TOP + (caption.length ? 15 * caption.length + 10 : 0) + (peaks.length ? maxWidth(peaks) + 20 : 0);
  const lower = base - (ranges.length ? maxLength + 8 + 2 * Math.max(0, ...levels) + 38 : 32);
  if (lower - upper < 150) throw new Error("Annotations leave too little room. Zoom to fewer ranges or labels before printing.");
  const y = (value: number) => upper + (yMax - value) / ySpan * (lower - upper);
  const bracket = lower + 30;
  const routes = ranges.map((range, index): Point[] => {
    const center = rangeCenters[index]!;
    const end = base - measure(range.value, 9.5) - 2;
    if (Math.abs(center - range.anchor) < 1e-7) return [[range.anchor, bracket], [range.anchor, end]];
    const elbow = base - maxLength - 4 - 2 * levels[index]!;
    return [[range.anchor, bracket], [range.anchor, elbow], [center, elbow], [center, end]];
  });
  validateRoutes(routes);

  const trace = tracePath({ offset, step: grid.step, real, xMin, xMax, yMin, yMax, x, y, plotLeft: LEFT });
  const hidden = candidates.length - peaks.length;
  const warnings = [...notes];
  if (hidden) warnings.push(`Auto hides ${hidden} peak labels on this page.`);
  if (!snapshot.showIntegrals && snapshot.regions.length) warnings.push("Integrals are hidden by the current appearance choice.");
  if (snapshot.labelMode === "all" && peaks.length > CAPACITY) warnings.push("All peak labels may overlap. Choose Auto or zoom before printing.");
  if (trace.upperClips.length) warnings.push(`Upper-edge clipping indicators: ${trace.upperClips.length}.`);

  const page = svg("svg", {
    xmlns: NS, viewBox: `0 0 ${number(PAGE_WIDTH)} ${number(PAGE_HEIGHT)}`,
    width: `${PAGE_WIDTH}pt`, height: `${PAGE_HEIGHT}pt`,
    "font-family": FONT, fill: AXIS,
    role: "img", "aria-label": "Printable spectrum",
    "data-hidden-peaks": hidden, "data-print-warnings": JSON.stringify(warnings),
  });
  page.append(svg("rect", { width: PAGE_WIDTH, height: PAGE_HEIGHT, fill: "#ffffff" }));
  caption.forEach((line, index) => page.append(text(LEFT, TOP + 11.5 + index * 15, line, 11.5)));
  const clipId = `nmr-print-clip-${++pageId}`;
  const clip = svg("clipPath", { id: clipId });
  clip.append(svg("rect", { x: LEFT, y: upper, width: WIDTH, height: lower - upper }));
  page.append(clip);
  const plot = svg("g", { "clip-path": `url(#${clipId})`, "data-print-plot": "" });
  page.append(plot);
  const ticks = ppmTicks(xMin, xMax);
  if (snapshot.gridVisible) {
    const gridStyle = { "stroke-dasharray": "5 5" };
    for (const ppm of ticks.major) {
      const at = x(ppm);
      plot.append(path([[at, upper], [at, lower]], "#a5afb8", 0.3, gridStyle));
    }
    for (const value of ppmTicks(yMin, yMax).major) {
      const at = y(value);
      plot.append(path([[LEFT, at], [RIGHT, at]], "#a5afb8", 0.3, gridStyle));
    }
  }
  if (trace.path) plot.append(svg("path", {
    d: trace.path, stroke: snapshot.color, "stroke-width": snapshot.lineWidth,
    fill: "none", "stroke-linejoin": "round", "data-print-trace": "",
  }));
  if (snapshot.markersVisible) {
    const marks: string[] = [];
    for (const peak of visiblePeaks) {
      const index = Math.round((peak.ppm - offset) / grid.step);
      const amplitude = real[index];
      if (amplitude === undefined || amplitude < yMin || amplitude > yMax) continue;
      const cx = x(peak.ppm);
      const cy = y(amplitude);
      marks.push(`M${number(cx - 2.625)} ${number(cy)}h5.25M${number(cx)} ${number(cy - 2.625)}v5.25`);
    }
    if (marks.length) plot.append(svg("path", { d: marks.join(""), stroke: "#a24422", "stroke-width": 0.8, "data-print-markers": "" }));
  }
  for (const cx of trace.upperClips) {
    plot.append(svg("polygon", {
      points: `${number(cx)},${number(upper + 1.25)} ${number(cx - 1.75)},${number(upper + 4.75)} ${number(cx + 1.75)},${number(upper + 4.75)}`,
      fill: snapshot.color, "data-print-upper-clip": "",
    }));
  }
  const axis = lower + 4;
  page.append(path([[LEFT, axis], [RIGHT, axis]], AXIS, 0.6, { "data-print-axis": "" }));
  for (const ppm of ticks.minor) {
    const at = x(ppm);
    page.append(path([[at, axis], [at, axis + 2]], AXIS, 0.45));
  }
  for (const ppm of ticks.major) {
    const at = x(ppm);
    page.append(path([[at, axis], [at, axis + 4]], AXIS, 0.6));
    const value = formatTick(ppm, ticks.step);
    page.append(text(at, axis + 17, value, 9, { "text-anchor": "middle" }));
  }
  page.append(text(RIGHT + 2, axis + 7, "ppm", 8));
  for (const [index, peak] of peaks.entries()) {
    const center = peakCenters[index]!;
    const label = upper - 18;
    page.append(path([[peak.anchor, upper - 1], [peak.anchor, upper - 5], [center, upper - 12], [center, label + 2]], LEADER, 0.6));
    page.append(text(center, label, peak.value, 9.5, { transform: `rotate(-90 ${number(center)} ${number(label)})`, "dominant-baseline": "central" }));
  }
  for (const [index, range] of ranges.entries()) {
    const center = rangeCenters[index]!;
    page.append(path([[range.a, bracket - 5], [range.a, bracket], [range.b, bracket], [range.b, bracket - 5]], LEADER, 0.6, { "data-print-bracket": "" }));
    page.append(path(routes[index]!, LEADER, 0.6, { "data-print-integral-leader": "" }));
    page.append(text(center, base, range.value, 9.5, {
      transform: `rotate(-90 ${number(center)} ${number(base)})`, "dominant-baseline": "central",
    }));
  }
  footer.forEach((line, index) => page.append(text(LEFT, BOTTOM - (footer.length - 1 - index) * 10, line, 8)));
  return page;
}
