import { bounds, ppm, prepareGrid, type Bins, type Grid, type View } from "../science/grid.ts";

export interface Region extends Bins { id: number; value?: number; bias?: number; slope?: number }
export interface Peak { id: number; ppm: number; intensity: number; type: number; labelVisible?: boolean; needsReview?: boolean }
export interface Normalization {
  kind: "absent" | "imported" | "unverified" | "anchor" | "frozen";
  scale?: number; anchor?: number; protons?: number;
}
export interface Recipe { si: number; lb: number }
export interface Spectrum {
  mode: "demo" | "operator" | "raw";
  grid: Grid; real: Float64Array; imaginary?: Float64Array;
  acq: Record<string, unknown>; proc: Record<string, unknown>; name: string; caption: string; issues: string[];
  recipe?: Recipe; phaseSteps?: { p0: number; p1: number; pivot: number }[];
}
export interface State extends Spectrum {
  math: ReturnType<typeof prepareGrid>;
  calibration: number; referenced: boolean;
  color: string; lineWidth: number; gridVisible: boolean; markersVisible: boolean;
  labelMode: "auto" | "all" | "hidden"; showIntegrals: boolean;
  regions: Region[]; peaks: Peak[]; normalization: Normalization;
  preBaseline?: State; baselineFit?: Float64Array;
}

export function start(spectrum: Spectrum): State {
  return {
    ...spectrum, math: prepareGrid(spectrum.grid, spectrum.real), calibration: 0, referenced: false,
    color: "#1e0080", lineWidth: 0.8, gridVisible: false, markersVisible: true, labelMode: "auto",
    showIntegrals: true, regions: [], peaks: [], normalization: { kind: "absent" },
  };
}
export function full(state: State): View {
  return { ...state.math.full, xMin: state.math.full.xMin + state.calibration, xMax: state.math.full.xMax + state.calibration };
}
export const area = (state: State, r: Bins) => state.grid.step * (state.math.prefix[r.right] - state.math.prefix[r.left]);
export const compatible = (region: Region) => !region.bias && !region.slope;
export function value(state: State, region: Region) {
  const scale = state.normalization.scale;
  if (scale === undefined || !compatible(region)) return undefined;
  const result = area(state, region) * scale;
  return Number.isFinite(result) ? result : undefined;
}
export function reference(state: State, region: Region, protons: number): Normalization {
  const signal = area(state, region);
  const scale = protons / signal;
  if (!(protons > 0 && protons <= 1e6 && signal > state.math.floor && scale > 0 && Number.isFinite(scale)) || !compatible(region)) {
    throw new Error("A reference needs a positive, supported area and an assignment between 0 and 1,000,000 H.");
  }
  return { kind: "anchor", scale, protons, anchor: region.id };
}

export function changeRegions(state: State, regions: Region[], added?: Region): State {
  if (regions.length > 4096) throw new Error("The integral limit is 4096.");
  const next = { ...state, regions };
  const norm = state.normalization;
  if (norm.kind === "anchor") {
    const target = regions.find(region => region.id === norm.anchor);
    next.normalization = target ? reference(next, target, norm.protons!) : { kind: "frozen", scale: norm.scale };
  } else if (norm.kind === "absent" && added && area(state, added) > state.math.floor) {
    next.normalization = reference(next, added, 1);
  }
  return next;
}

export function replaceSignal(state: State, spectrum: Spectrum, reason: "phase" | "baseline" | "recipe"): State {
  const next: State = {
    ...state, mode: spectrum.mode, grid: spectrum.grid, real: spectrum.real, imaginary: spectrum.imaginary,
    acq: spectrum.acq, proc: spectrum.proc, name: spectrum.name, caption: spectrum.caption, issues: spectrum.issues,
    recipe: spectrum.recipe, phaseSteps: spectrum.phaseSteps, math: prepareGrid(spectrum.grid, spectrum.real),
    peaks: state.peaks.map(peak => ({ ...peak, needsReview: true })),
    preBaseline: undefined, baselineFit: undefined,
  };
  if (reason === "recipe") {
    next.regions = state.regions.map(region => ({
      ...region, ...bounds(next.grid, ppm(state.grid, region.left), ppm(state.grid, region.right)),
    }));
    if (next.peaks.some(peak => peak.ppm < ppm(next.grid, next.grid.size - 1) || peak.ppm > next.grid.offset)) {
      throw new Error("A peak falls outside the new grid. Move or delete it before reprocessing.");
    }
  }
  const norm = state.normalization;
  if (norm.kind === "anchor") {
    try {
      next.normalization = reference(next, next.regions.find(region => region.id === norm.anchor)!, norm.protons!);
    } catch (error) {
      if (reason !== "recipe") throw error;
      next.normalization = { kind: "unverified" };
    }
  } else if (norm.kind !== "absent" && reason !== "baseline") {
    next.normalization = { kind: "unverified" };
  }
  return next;
}
export function withCalibration(state: State, calibration: number) {
  if (!Number.isFinite(calibration) || Math.abs(calibration) > 1e6 ||
      state.grid.offset + calibration - state.grid.step === state.grid.offset + calibration) {
    throw new Error("The selected reference would exceed the ppm precision limit.");
  }
  return { ...state, calibration, referenced: true };
}

interface Snapshot { state: State; view: View }
const sameView = (a: View, b: View) => a.xMin === b.xMin && a.xMax === b.xMax && a.yMin === b.yMin && a.yMax === b.yMax;
const maxBytes = 256 * 1024 * 1024;
function bytes(states: State[]) {
  const arrays = new Set<ArrayBufferLike>();
  const annotations = new Set<Region[] | Peak[]>();
  for (const state of states) {
    for (const item of [state, state.preBaseline]) {
      if (!item) continue;
      for (const array of [item.real, item.imaginary, item.math.prefix, item.baselineFit]) if (array) arrays.add(array.buffer);
      annotations.add(item.regions);
      annotations.add(item.peaks);
    }
  }
  return [...arrays].reduce((sum, array) => sum + array.byteLength, 0) +
    [...annotations].reduce((sum, records) => sum + records.length * 128, 0);
}
export class DocumentHistory {
  opening: State;
  rawOpening?: State;
  state: State;
  view: View;
  undoStack: Snapshot[] = [];
  redoStack: Snapshot[] = [];
  views: View[] = [];
  constructor(state: State) {
    this.state = this.opening = state;
    this.view = full(state);
    if (state.mode === "raw") this.rawOpening = state;
    if (bytes([state]) > maxBytes - 12 * 1024 * 1024) throw new Error("This spectrum exceeds the reversible document memory budget.");
  }
  get dirty() { return this.state !== this.opening; }
  get retainedBytes() {
    return bytes([this.opening, ...(this.rawOpening ? [this.rawOpening] : []), this.state,
      ...this.undoStack.map(entry => entry.state), ...this.redoStack.map(entry => entry.state)]);
  }
  commit(state: State, view = this.view) {
    if (state === this.state) return;
    if (state.normalization.scale !== undefined && state.regions.some(region =>
      compatible(region) && !Number.isFinite(area(state, region) * state.normalization.scale!))) {
      throw new Error("A normalized integral exceeds the numerical range.");
    }
    const rawOpening = this.rawOpening ?? (state.mode === "raw" ? state : undefined);
    const pinned = [state, this.state, this.opening, ...(rawOpening ? [rawOpening] : [])];
    if (bytes(pinned) > maxBytes - 12 * 1024 * 1024) throw new Error("This edit would exceed the reversible history memory budget.");
    const stack = [...this.undoStack, { state: this.state, view: this.view }].slice(-100);
    while (bytes([...pinned, ...stack.map(entry => entry.state)]) > maxBytes) stack.shift();
    this.rawOpening = rawOpening;
    this.undoStack = stack;
    this.redoStack = [];
    this.views = [];
    this.state = state;
    this.view = view;
  }
  history(undo: boolean) {
    const from = undo ? this.undoStack : this.redoStack;
    const to = undo ? this.redoStack : this.undoStack;
    const snapshot = from.pop();
    if (!snapshot) return;
    to.push({ state: this.state, view: this.view });
    this.views = [];
    this.state = snapshot.state;
    this.view = snapshot.view;
  }
  navigate(view: View) {
    if (![view.xMin, view.xMax, view.yMin, view.yMax, view.xMax - view.xMin, view.yMax - view.yMin].every(Number.isFinite) ||
        !(view.xMin < view.xMax && view.yMin < view.yMax)) throw new Error("Enter increasing, finite view limits.");
    if (!sameView(this.view, view)) {
      this.views.push(this.view);
      if (this.views.length > 50) this.views.shift();
      this.view = view;
    }
  }
  previous() { this.view = this.views.pop() ?? this.view; }
  reset() {
    const state = this.state.mode === "raw" ? this.rawOpening ?? this.opening : this.opening;
    if (state === this.state) this.navigate(full(state));
    else this.commit(state, full(state));
  }
}
