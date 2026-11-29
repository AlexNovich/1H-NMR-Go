import { DocumentHistory, area, changeRegions, full, reference, replaceSignal, start, value, withCalibration,
  type Normalization, type Recipe, type Region, type Spectrum, type State } from "../document/state.ts";
import { demo } from "../science/demo.ts";
import { boundedBin, bounds, nearestExtremum, ppm, rectangleMaxima, type Bins, type Grid, type View } from "../science/grid.ts";
import type { Source } from "../io/index.ts";
import { renderPrint, type PrintSnapshot } from "../print/index.ts";
import { Plot, type Position } from "./plot.ts";
import { Jobs } from "./jobs.ts";
import { icon, type IconName } from "./icons.ts";
import { ampText, button, byId, choice, cleanValue, element, field, fields, group, numberInput, numeric, row, slider, table, toggle } from "./elements.ts";

declare const BUILD_ID: string;

type Candidate = Source["choices"][number];
type Processed = Awaited<ReturnType<Source["processed"]>>;
type Fid = Awaited<ReturnType<Source["fid"]>>;
type Transform = { grid: Grid; real: Float64Array; imaginary: Float64Array };
type Phase = { p0: number; p1: number; pivot: number };
type Tool = "zoom" | "pan" | "integrate" | "pick" | "anchor" | "pivot";
type Handle =
  | { kind: "peak"; id: number }
  | { kind: "region"; id: number; end: keyof Bins }
  | { kind: "pivot" };
type Drag = { id: number; mode: Tool; from: Position; to: Position; view: View; handle?: Handle };

const inputMax = 4 * 1024 * 1024;
const maxTabBytes = 512 * 1024 * 1024;
const traceSwatches = [
  { label: "Bruker indigo", color: "#1e0080" },
  { label: "Deep slate", color: "#182430" },
  { label: "Lab teal", color: "#115e59" },
  { label: "Crimson", color: "#8f1d2c" },
];
const toolHints: Record<Tool, string> = {
  zoom: "Drag to zoom · wheel scales Y · Ctrl+wheel zooms ppm · Ctrl+drag pans",
  pan: "Drag to pan · wheel scales Y · Ctrl+wheel zooms ppm · F for full view",
  integrate: "Drag horizontally to add an integral · drag bracket handles to adjust",
  pick: "Click near a peak or drag a rectangle over local maxima",
  anchor: "Drag horizontally over quiet baseline regions · Esc when finished",
  pivot: "Click on the spectrum to place the phase pivot · Esc to cancel",
};

const plot = new Plot(byId<HTMLCanvasElement>("plot"));
const modal = byId<HTMLDialogElement>("modal");
const panel = byId("panel");
let doc = new DocumentHistory(demo());
let nextId = 1000;
let kept: { files: File[]; id: string; raw: boolean; fid?: Fid } | undefined;
let pendingImport: Jobs | undefined;
let running: Jobs | undefined;
let tab = "integrals";
let tool: Tool = "zoom";
let drag: Drag | undefined;
let transientView: View | undefined;
let hoverPos: Position | undefined;
let selectedPeak: number | undefined;
let selectedRegion: number | undefined;
let regionPage = 0;
let peakPage = 0;
let processTab: "fid" | "phase" | "baseline" = "phase";
let phaseValues: Phase = { p0: 0, p1: 0, pivot: 0.5 };
let compare = false;
let phaseDraft: { state: State; params: Phase; real: Float64Array; imaginary: Float64Array } | undefined;
let baselineDraft: { state: State; fit: Float64Array; real: Float64Array; warnings: string[]; candidate: State } | undefined;
let anchors: Bins[] = [];
let baselineMode: "constant" | "linear" = "constant";
let exclusion = true;
let previewGeneration = 0;
let guardedUnload = false;
let phaseDebounce: ReturnType<typeof setTimeout> | undefined;

// Decorate static toolbar and tool buttons with crisp inline icons (aria-hidden)
const staticIcons: Record<string, IconName> = {
  openZip: "zip",
  openFolder: "folder",
  demo: "demo",
  undo: "undo",
  redo: "redo",
  reset: "reset",
  full: "full",
  previous: "previous",
  preview: "print",
  help: "help",
};
for (const [id, name] of Object.entries(staticIcons)) {
  const btn = byId(id);
  const label = btn.textContent ?? "";
  btn.replaceChildren(icon(name), element("span", label));
}
const toolIcons: Record<string, IconName> = {
  zoom: "zoom",
  pan: "pan",
  integrate: "integrate",
  pick: "pick",
};
for (const node of document.querySelectorAll<HTMLButtonElement>("[data-tool]")) {
  const glyph = toolIcons[node.dataset.tool ?? ""];
  if (glyph) {
    const label = node.textContent ?? "";
    node.replaceChildren(icon(glyph), element("span", label));
  }
}

const status = (message: string) => { byId("status").textContent = message; };
const issueLabel = (code: string) => {
  const messages: Record<string, string> = {
    select_experiment_folder_with_acqus: "Select the experiment folder containing acqus, or a ZIP.",
    no_experiments: "No Bruker experiment was found.",
    source_byte_limit: "The selected source exceeds the input size limit.",
    archive_member_crc_or_size: "A ZIP member is damaged or has an inconsistent length.",
    invalid_archive_directory: "The ZIP directory could not be read.",
    invalid_archive_payload: "ZIP data could not be decompressed.",
    nonfinite_processed_values: "The processed data contain invalid numeric values.",
    zip_or_folder_required: "Select a Bruker ZIP or an experiment folder.",
    "markup:stale_or_invalid": "Saved NMR-Go markup could not be verified. Native annotations were used.",
    "intrng:unsupported_bias_slope": "Imported bias or slope is unsupported. Assign a valid reference before using H values.",
    "integrals:reference_required": "Imported integral normalization is unverified.",
  };
  return messages[code] ?? code.replaceAll("_", " ");
};
const report = (error: unknown) => status(error instanceof Error ? issueLabel(error.message) : "The operation failed.");
const safely = (action: () => void) => { try { action(); } catch (error) { report(error); } };
const fmt = (n: number | undefined, digits = 6) => n === undefined ? "—" : Number(n.toPrecision(digits)).toString();
const fmtPpm = (n: number) => (Math.abs(n) < 0.0005 ? 0 : n).toFixed(3);
const native = (x: number) => x - doc.state.calibration;
const displayed = (bin: number) => ppm(doc.state.grid, bin) + doc.state.calibration;
const when = (id: string, handler: () => void) => { byId<HTMLButtonElement>(id).onclick = () => safely(handler); };
const disable = (id: string, disabled: boolean) => { byId<HTMLButtonElement>(id).disabled = disabled; };

function printFallback() {
  byId("printSheet").replaceChildren(element("p", "Open Print / PDF in NMR-Go to prepare a spectrum for printing."));
}
function show(title: string, ...body: Node[]) {
  byId("modalTitle").textContent = title;
  byId("modalBody").replaceChildren(...body);
  if (!modal.open) modal.showModal();
}
function busy(message?: string) {
  const isBusy = !!running || !!pendingImport;
  byId("cancelJob").hidden = !isBusy;
  document.querySelector(".status")?.classList.toggle("busy", isBusy);
  if (message) status(message);
  buttons();
}
function cancel() {
  clearTimeout(phaseDebounce);
  const work = running;
  const source = pendingImport;
  running = undefined;
  pendingImport = undefined;
  work?.stop();
  source?.stop();
  if (source && modal.open) modal.close();
  previewGeneration++;
  busy("Cancelled.");
}
function invalidatePreview() {
  clearTimeout(phaseDebounce);
  phaseDraft = undefined;
  baselineDraft = undefined;
  compare = false;
  previewGeneration++;
  printFallback();
}
function resetEditors() {
  drag = undefined;
  transientView = undefined;
  hoverPos = undefined;
  clearTimeout(wheelTimeout);
  invalidatePreview();
  selectedPeak = undefined;
  selectedRegion = undefined;
  regionPage = peakPage = 0;
  phaseValues = { p0: 0, p1: 0, pivot: 0.5 };
  anchors = [];
}
function commit(state: State, message: string, view?: View, clearDrafts = true) {
  if (running || pendingImport) throw new Error("Wait for or cancel the current job.");
  doc.commit(state, view);
  if (clearDrafts) invalidatePreview();
  status(message);
  redraw();
}
function askDiscard(): Promise<boolean> {
  if (!doc.dirty) return Promise.resolve(true);
  return new Promise(resolve => {
    const discarded = button("Discard edits", () => { modal.close("discard"); }, "danger");
    modal.returnValue = "";
    modal.addEventListener("close", () => resolve(modal.returnValue === "discard"), { once: true });
    show("Replace this spectrum?", element("p", "Changes are held in this tab. Print a PDF to keep the current view."), row(
      button("Cancel", () => modal.close()), discarded));
  });
}
const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
function buttons() {
  disable("undo", !!running || !doc.undoStack.length);
  disable("redo", !!running || !doc.redoStack.length);
  disable("previous", !doc.views.length);
  disable("preview", !!running || !!pendingImport || !!phaseDraft || !!baselineDraft || !!drag || !!transientView);
  for (const id of ["openZip", "openFolder", "demo", "reset"]) disable(id, !!running || !!pendingImport);
  if (!("webkitdirectory" in byId<HTMLInputElement>("folder"))) disable("openFolder", true);
}

function pivotDisplayed(state: State): number {
  return state.grid.offset + state.calibration - phaseValues.pivot * state.grid.size * state.grid.step;
}

function focusRange(highPpm: number, lowPpm: number) {
  const span = Math.max(0.08, Math.abs(highPpm - lowPpm));
  const pad = Math.max(0.15, span * 1.4);
  const fullView = full(doc.state);
  const xMin = Math.max(fullView.xMin, Math.min(highPpm, lowPpm) - pad);
  const xMax = Math.min(fullView.xMax, Math.max(highPpm, lowPpm) + pad);
  if (xMax > xMin) navigate({ ...doc.view, xMin, xMax });
}

function autoScaleY() {
  const state = doc.state;
  const view = doc.view;
  const left = boundedBin(state.grid, native(view.xMax));
  const right = boundedBin(state.grid, native(view.xMin));
  const lo = Math.min(left, right);
  const hi = Math.max(left, right);
  const arr = phaseDraft && !compare ? phaseDraft.real : baselineDraft ? baselineDraft.real : state.real;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (let i = lo; i <= hi; i++) {
    const v = arr[i]!;
    if (v < yMin) yMin = v;
    if (v > yMax) yMax = v;
  }
  if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) return;
  const span = yMax - yMin || Math.abs(yMax) || 1;
  navigate({ ...view, yMin: yMin - span * 0.08, yMax: yMax + span * 0.12 });
}

function updateCursorStyle(point?: Position) {
  const canvas = plot.canvas;
  if (drag) {
    if (drag.mode === "pan") canvas.style.cursor = "grabbing";
    else if (drag.handle) canvas.style.cursor = "ew-resize";
    else canvas.style.cursor = "crosshair";
    return;
  }
  if (point && handleAt(point)) {
    canvas.style.cursor = "ew-resize";
    return;
  }
  canvas.style.cursor = tool === "pan" ? "grab" : "crosshair";
}

function paint() {
  const state = doc.state;
  const view = transientView ?? doc.view;
  const showPivot = tab === "process" && processTab === "phase" && !!state.imaginary;
  const showAnchors = tab === "process" && processTab === "baseline";

  let ghost: { x: number; y: number } | undefined;
  let hoverX: number | undefined;
  if (hoverPos && !drag && hoverPos.x >= plot.box.l && hoverPos.x <= plot.box.r && hoverPos.y >= plot.box.t && hoverPos.y <= plot.box.b) {
    if (tool === "integrate" || tool === "anchor" || tool === "pivot") hoverX = hoverPos.x;
    if (tool === "pick") {
      const coords = plot.position(hoverPos, view);
      const radius = Math.max(state.grid.step * 2, (view.xMax - view.xMin) / 160);
      try {
        const bin = nearestExtremum(state.grid, state.real, native(coords.x), radius);
        ghost = { x: displayed(bin), y: state.real[bin]! };
      } catch { /* outside spectrum */ }
    }
  }

  let draft: { from: Position; to: Position; horizontal: boolean; label?: string } | undefined;
  if (drag && !drag.handle && drag.mode !== "pan" && drag.mode !== "pivot") {
    const horizontal = drag.mode === "integrate" || drag.mode === "anchor";
    const a = plot.position(drag.from, drag.view);
    const b = plot.position(drag.to, drag.view);
    const hi = Math.max(a.x, b.x);
    const lo = Math.min(a.x, b.x);
    const label = Math.abs(drag.to.x - drag.from.x) > 8
      ? `${fmtPpm(hi)} → ${fmtPpm(lo)} ppm (Δ ${Math.abs(hi - lo).toFixed(2)})`
      : undefined;
    draft = { from: drag.from, to: drag.to, horizontal, label };
  }

  plot.draw({
    state,
    view,
    selection: selectedPeak,
    region: selectedRegion,
    preview: compare ? undefined : phaseDraft?.real ?? baselineDraft?.real,
    comparePreview: compare && phaseDraft ? phaseDraft.real : undefined,
    fit: baselineDraft?.fit,
    pivot: showPivot ? pivotDisplayed(state) : undefined,
    anchors: showAnchors ? anchors : undefined,
    ghost,
    hoverX,
    draft,
  });
}

function redraw(renderPanel = true) {
  const state = doc.state;
  byId("documentName").textContent = state.name;
  byId("modeText").textContent = state.mode === "operator"
    ? "Bruker processed"
    : state.mode === "raw"
      ? "Independent FID"
      : "400 MHz · CDCl₃";
  const parts = [
    state.grid.size.toLocaleString("en-US") + " pts",
    state.regions.length + (state.regions.length === 1 ? " integral" : " integrals"),
    state.peaks.length + (state.peaks.length === 1 ? " peak" : " peaks"),
  ];
  byId("summaryText").textContent = parts.join(" · ");
  byId("plotMessage").textContent = toolHints[tool];

  const special = byId("specialMode");
  if (tool === "anchor" || tool === "pivot") {
    special.hidden = false;
    special.replaceChildren(
      element("span", tool === "anchor" ? "Drawing quiet ranges" : "Click spectrum for pivot"),
      button("Done", () => selectTool("zoom")),
    );
  } else {
    special.hidden = true;
    special.replaceChildren();
  }

  for (const node of document.querySelectorAll<HTMLElement>("[data-tool]")) {
    node.setAttribute("aria-pressed", String(node.dataset.tool === tool));
  }
  for (const node of document.querySelectorAll<HTMLElement>("[data-tab]")) {
    node.setAttribute("aria-pressed", String(node.dataset.tab === tab));
  }
  if (guardedUnload !== doc.dirty) {
    guardedUnload = doc.dirty;
    if (guardedUnload) window.addEventListener("beforeunload", unload);
    else window.removeEventListener("beforeunload", unload);
  }
  updateCursorStyle(hoverPos);
  paint();
  buttons();
  if (renderPanel) drawPanel();
}

function selectTool(value: Tool) { tool = value; redraw(false); }

function applyOpened(data: Processed, candidate: Candidate) {
  const name = experimentName(candidate) + (candidate.processing ? " · " +
    (/^\d/.test(candidate.processing) ? "Processing " : "") + candidate.processing : "");
  const acq = data.acqus;
  const facts = [
    typeof acq.SOLVENT === "string" ? acq.SOLVENT : "",
    typeof acq.NUC1 === "string" ? acq.NUC1.replace(/[<>]/g, "") : "",
    typeof acq.SFO1 === "number" && acq.SFO1 > 0 ? fmt(acq.SFO1, 8) + " MHz" : "",
    Number.isInteger(acq.NS) && Number(acq.NS) > 0 ? "NS " + acq.NS : "",
  ].filter(Boolean);
  const state = start({
    ...data, mode: "operator", name,
    caption: [data.title || name, facts.join(" · ")].filter(Boolean).join("\n"),
    acq: data.acqus, proc: data.procs,
  });
  const regions = data.regions.map(region => ({ ...region, value: region.operatorValue, id: nextId++ }));
  const normalization = {
    ...data.normalization,
    anchor: data.normalization.anchor === undefined ? undefined : regions[data.normalization.anchor]?.id,
  } as Normalization;
  const display = data.referenced ? withCalibration(state, data.calibration ?? 0) : state;
  return {
    ...display, regions, normalization, markersVisible: data.markersVisible ?? true,
    labelMode: data.labelMode === "all" || data.labelMode === "hidden" ? data.labelMode : "auto" as const,
    peaks: data.peaks.map(peak => ({ ...peak, id: nextId++ })),
  } satisfies State;
}

const experimentName = (candidate: Candidate) => (/^\d/.test(candidate.experiment) ? "Experiment " : "") + candidate.experiment;

async function open(files: File[]) {
  if (!files.length || !(await askDiscard())) return;
  if (pendingImport || running) return;
  const job = new Jobs();
  pendingImport = job;
  busy("Checking the selected source…");
  try {
    const choices = await job.call<Candidate[]>("discover", files);
    if (pendingImport !== job) return;
    if (!choices.some(candidate => candidate.processed || candidate.raw)) {
      throw new Error(choices.length ? "No supported spectrum. " + choices.flatMap(item => item.issues).slice(0, 5).map(issueLabel).join(" · ") :
        "No Bruker experiment found. Select an experiment folder containing acqus or a ZIP.");
    }
    const candidate = choices.length === 1 ? choices[0]! : await chooseExperiment(choices);
    if (!candidate || pendingImport !== job) { if (pendingImport === job) cancel(); return; }
    busy("Reading the chosen experiment…");
    let state: State;
    let fid: Fid | undefined;
    if (candidate.processed) {
      state = applyOpened(await job.call<Processed>("processed", candidate.id), candidate);
    } else {
      fid = await job.call<Fid>("fid", candidate.id);
      const recipe = await chooseRecipe(fid.real.length);
      if (pendingImport !== job) return;
      if (!recipe) { cancel(); return; }
      const arrays = await job.call<Transform>("processFid", fid.real, fid.imaginary, fid.acqus, recipe);
      state = start(rawSpectrum(arrays, fid.acqus, recipe, experimentName(candidate)));
    }
    if (pendingImport !== job) return;
    const created = new DocumentHistory(state);
    job.stop();
    kept = { files, id: candidate.id, raw: candidate.raw, fid };
    pendingImport = undefined;
    doc = created;
    resetEditors();
    processTab = state.mode === "raw" ? "phase" : candidate.raw ? "fid" : "phase";
    tab = "integrals";
    busy(state.issues.length ? "Opened with notices. See Details." : "Spectrum opened.");
    redraw();
  } catch (error) {
    if (pendingImport !== job) return;
    pendingImport = undefined;
    job.stop();
    busy();
    report(error);
  }
}

function chooseExperiment(choices: Candidate[]): Promise<Candidate | undefined> {
  return new Promise(resolve => {
    let result: Candidate | undefined;
    const grid = table(["Location", "Experiment", "Processing", "Processed", "FID", "Details", ""]);
    for (const candidate of choices) {
      const tr = grid.body.insertRow();
      for (const label of [candidate.location, candidate.experiment, candidate.processing || "—", candidate.processed ? "Yes" : "—",
        candidate.raw ? "Yes" : "—", candidate.issues.map(issueLabel).join(" · ")]) tr.insertCell().textContent = label;
      const select = button("Open", () => { result = candidate; modal.close(); }, candidate.processed || candidate.raw ? "primary mini" : "mini");
      select.disabled = !candidate.processed && !candidate.raw;
      tr.insertCell().append(select);
    }
    modal.addEventListener("close", () => resolve(result), { once: true });
    const wrap = element("div", undefined, "table-wrap");
    wrap.append(grid.table);
    show("Choose experiment", wrap);
    status("Select the experiment and processing number.");
  });
}

function siOptions(n: number) {
  const minimum = Math.max(2, 2 ** Math.ceil(Math.log2(n)));
  return {
    automatic: Math.min(inputMax, Math.max(2, 2 ** Math.ceil(Math.log2(2 * n)))),
    options: [minimum, minimum * 2, minimum * 4].filter(value => value <= inputMax),
  };
}

function chooseRecipe(length: number, old?: Recipe): Promise<Recipe | undefined> {
  return new Promise(resolve => {
    let result: Recipe | undefined;
    const { automatic, options } = siOptions(length);
    const select = choice([
      { value: "auto", text: "Automatic (" + automatic + ")" },
      ...options.map(si => ({ value: String(si), text: String(si) })),
    ], old ? String(old.si) : "auto", "FFT points");
    const lb = numberInput(old?.lb ?? 0.3, "Line broadening (Hz)");
    lb.min = "0"; lb.max = "100";
    modal.addEventListener("close", () => resolve(result), { once: true });
    show("Independent FID processing",
      element("p", "Applies the verified Bruker digital filter delay and an exponential window before FFT.", "muted"),
      fields(field("FFT points", select), field("Line broadening (Hz)", lb)),
      row(button("Cancel", () => modal.close()), button("Process FID", () => safely(() => {
        const width = numeric(lb);
        if (width < 0 || width > 100) throw new Error("Line broadening must be between 0 and 100 Hz.");
        result = { si: select.value === "auto" ? automatic : Number(select.value), lb: width };
        if (!result.si || result.si < length) { result = undefined; throw new Error("Choose a supported FFT size."); }
        modal.close();
      }), "primary", "fid")));
  });
}

function rawSpectrum(arrays: Transform, acq: Fid["acqus"], recipe: Recipe, name: string): Spectrum {
  const facts = [typeof acq.SFO1 === "number" && acq.SFO1 > 0 ? fmt(acq.SFO1, 8) + " MHz" : "",
    "SI " + recipe.si, "LB " + fmt(recipe.lb) + " Hz"].filter(Boolean).join(" · ");
  return { ...arrays, acq, proc: {}, mode: "raw", recipe, name, caption: name + "\nIndependent ¹H FID · " + facts,
    issues: [], phaseSteps: [] };
}

async function compute<T>(message: string, action: string, ...args: unknown[]) {
  if (running || pendingImport) return undefined;
  const memory = args.filter(item => item instanceof Float64Array).reduce((sum, item) => sum + item.byteLength, 0);
  const cached = kept?.fid ? kept.fid.real.byteLength + kept.fid.imaginary.byteLength : 0;
  const recipe = action === "processFid" ? args[3] as Recipe : undefined;
  if (doc.retainedBytes + cached + memory * 3 + (recipe ? recipe.si * 32 : 0) > maxTabBytes) {
    report(new Error("Insufficient memory budget. Use fewer FFT points or reopen the document."));
    return undefined;
  }
  const job = new Jobs();
  running = job;
  busy(message);
  try {
    const result = await job.call<T>(action, ...args);
    return running === job ? result : undefined;
  } catch (error) {
    if (running === job) report(error);
    return undefined;
  } finally {
    if (running === job) running = undefined;
    job.stop();
    busy();
  }
}

async function runFid() {
  const source = kept;
  const old = doc.state;
  if (!source?.raw || running || pendingImport) return;
  try {
    if (!source.fid) {
      source.fid = await compute<Fid>("Reading FID…", "loadFid", source.files, source.id);
    }
    if (!source.fid || old !== doc.state) return;
    const recipe = await chooseRecipe(source.fid.real.length, old.recipe);
    if (!recipe || old !== doc.state) return;
    const arrays = await compute<Transform>("Processing FID…", "processFid", source.fid.real, source.fid.imaginary, source.fid.acqus, recipe);
    if (!arrays || old !== doc.state) return;
    const spectrum = { ...rawSpectrum(arrays, source.fid.acqus, recipe, old.name.split(" · ")[0]!), proc: old.proc };
    const state = old.mode === "raw" ? replaceSignal(old, spectrum, "recipe") :
      { ...start(spectrum), color: old.color, lineWidth: old.lineWidth, gridVisible: old.gridVisible, showIntegrals: old.showIntegrals };
    const oldFull = full(old);
    const view = old.mode === "raw" && JSON.stringify(oldFull) !== JSON.stringify(doc.view) ? doc.view : full(state);
    resetEditors();
    commit(state, "FID processed using the selected recipe.", view);
  } catch (error) { report(error); }
}

function rangeFields(region?: Region) {
  const a = numberInput(region ? displayed(region.left) : doc.view.xMax, "High ppm", "any", 4);
  const b = numberInput(region ? displayed(region.right) : doc.view.xMin, "Low ppm", "any", 4);
  return { a, b, node: fields(field("High ppm", a), field("Low ppm", b)) };
}

function addRange(a: number, b: number) {
  const state = doc.state;
  const region = { ...bounds(state.grid, native(a), native(b), true), id: nextId++ };
  selectedRegion = region.id;
  commit(changeRegions(state, [...state.regions, region], region), "Integral added.");
}
function removeRegion(id: number) {
  const state = doc.state;
  selectedRegion = undefined;
  commit(changeRegions(state, state.regions.filter(item => item.id !== id)), "Integral removed.");
}
function removePeak(id: number) {
  selectedPeak = undefined;
  commit({ ...doc.state, peaks: doc.state.peaks.filter(item => item.id !== id) }, "Peak removed.");
}

function pager(count: number, current: number, set: (page: number) => void) {
  const last = Math.max(0, Math.ceil(count / 60) - 1);
  const index = Math.min(last, current);
  const before = button("Previous", () => set(index - 1), "mini");
  const after = button("Next", () => set(index + 1), "mini");
  before.disabled = !index;
  after.disabled = index === last;
  return { index, node: row(before, element("span", (index + 1) + " / " + (last + 1), "muted"), after) };
}
const back = (action: () => void) => () => safely(action);

function normalizationBadge(state: State): HTMLElement {
  const n = state.normalization;
  if (n.kind === "anchor" && n.protons !== undefined) {
    return element("span", `Ref: ${Number(n.protons.toPrecision(4))}* H`, "pill ok");
  }
  if (n.kind === "frozen") return element("span", "Scale frozen", "pill");
  if (n.kind === "imported") return element("span", "Imported scale", "pill ok");
  if (n.kind === "unverified") return element("span", "Unverified scale", "pill warn");
  return element("span", "No reference", "pill");
}

function integralsPanel(state: State) {
  const topBar = element("div", undefined, "panel-bar");
  const drawBtn = button("Draw on spectrum", () => selectTool("integrate"), tool === "integrate" ? "mini primary" : "mini", "integrate");
  topBar.append(row(element("span", state.regions.length + (state.regions.length === 1 ? " integral" : " integrals"), "pill"), normalizationBadge(state)), drawBtn);
  panel.append(topBar);

  const current = state.regions.find(region => region.id === selectedRegion);
  if (current) {
    const editor = rangeFields(current);
    editor.a.setAttribute("aria-label", "Selected high ppm");
    editor.b.setAttribute("aria-label", "Selected low ppm");
    const count = numberInput(state.normalization.anchor === current.id ? state.normalization.protons! : 1, "Reference protons", "any", 3);
    const assignRef = (protons: number) => safely(() => {
      commit({ ...state, normalization: reference(state, current, protons) }, "Integral reference assigned.");
    });
    const quickH = row(
      ...[1, 2, 3].map(h => button(h + "H", () => { count.value = String(h); assignRef(h); }, "chip")),
      button("Set reference", () => assignRef(numeric(count)), "primary mini"),
    );
    const card = group("Selected integral",
      editor.node,
      row(
        button("Update range", back(() => {
          const changed = { ...current, ...bounds(state.grid, native(numeric(editor.a)), native(numeric(editor.b)), true) };
          commit(changeRegions(state, state.regions.map(region => region.id === current.id ? changed : region)), "Integral updated.");
        }), "mini"),
        button("Focus", () => focusRange(displayed(current.left), displayed(current.right)), "mini", "focus"),
        button("Delete", back(() => removeRegion(current.id)), "mini danger", "trash"),
      ),
      field("Reference protons (H)", count),
      quickH,
    );
    card.classList.add("highlight");
    panel.append(card);
  }

  if (state.regions.length) {
    const grid = table(["Range (ppm)", "Area", "H", "Imp."]);
    const pages = pager(state.regions.length, regionPage, page => { regionPage = page; drawPanel(); });
    for (const region of state.regions.slice(pages.index * 60, pages.index * 60 + 60)) {
      const tr = grid.body.insertRow();
      tr.classList.toggle("active", region.id === selectedRegion);
      const hi = displayed(region.left);
      const lo = displayed(region.right);
      const cellBtn = button(fmtPpm(hi) + " → " + fmtPpm(lo), () => {
        selectedRegion = region.id;
        redraw();
      }, "cell-btn");
      cellBtn.title = "Click to select · double-click to zoom";
      tr.ondblclick = () => focusRange(hi, lo);
      tr.insertCell().append(cellBtn);
      const contents = [
        fmt(area(state, region)),
        fmt(value(state, region)) + (state.normalization.anchor === region.id ? "*" : ""),
        fmt(region.value),
      ];
      for (const text of contents) tr.insertCell().textContent = text;
      if (region.bias || region.slope) tr.title = "Imported correction is unsupported; normalized H is unavailable.";
    }
    const wrap = element("div", undefined, "table-wrap");
    wrap.append(grid.table);
    panel.append(wrap);
    if (state.regions.length > 60) panel.append(pages.node);
  } else {
    panel.append(element("p", "Switch to Integrate (I) and drag across a signal, or enter endpoints below.", "muted"));
  }

  const add = rangeFields();
  panel.append(group("Add integral", add.node, row(
    button("Add range", back(() => addRange(numeric(add.a), numeric(add.b))), "mini"),
    ...(state.regions.length ? [button("Clear integrals", back(() => {
      selectedRegion = undefined;
      commit({ ...state, regions: [], normalization: { kind: "absent" } }, "Integrals cleared.");
    }), "mini danger", "trash")] : []),
  )));
}

function appendPeaks(indices: number[]) {
  const state = doc.state;
  const existing = new Set(state.peaks.map(peak => boundedBin(state.grid, peak.ppm)));
  const added = [];
  for (const index of indices) if (!existing.has(index)) {
    existing.add(index);
    added.push({ id: nextId++, ppm: ppm(state.grid, index), intensity: state.real[index]!, type: 0 });
  }
  if (!added.length) throw new Error(indices.length ? "These peak positions are already present." : "No local maxima in the selected rectangle.");
  if (state.peaks.length + added.length > 20000) throw new Error("The peak limit is 20000.");
  selectedPeak = added[0]!.id;
  commit({ ...state, peaks: [...state.peaks, ...added] }, added.length === 1 ? "Peak picked." : added.length + " peaks picked.");
}

function peaksPanel(state: State) {
  const apply = (update: Partial<State>, label: string) => safely(() => commit({ ...state, ...update }, label));
  const labelSelect = choice([
    { value: "auto", text: "Auto" },
    { value: "all", text: "All" },
    { value: "hidden", text: "Hidden" },
  ], state.labelMode, "Peak labels");
  labelSelect.onchange = () => apply({ labelMode: labelSelect.value as State["labelMode"] }, "Peak label mode updated.");

  const hiddenCount = state.peaks.filter(p => p.labelVisible === false).length;
  const reviewCount = state.peaks.filter(p => p.needsReview).length;
  const topBar = element("div", undefined, "panel-bar");
  const pickBtn = button("Pick on spectrum", () => selectTool("pick"), tool === "pick" ? "mini primary" : "mini", "pick");
  const countChips = row(
    element("span", state.peaks.length + (state.peaks.length === 1 ? " peak" : " peaks"), "pill"),
    ...(reviewCount ? [element("span", reviewCount + " review", "pill warn")] : []),
  );
  topBar.append(countChips, pickBtn);
  panel.append(topBar);

  panel.append(group("Display",
    row(
      toggle("Show markers", state.markersVisible, enabled => apply({ markersVisible: enabled }, "Peak markers updated.")),
      ...(hiddenCount ? [button("Show all labels", back(() =>
        commit({ ...state, peaks: state.peaks.map(p => ({ ...p, labelVisible: true })) }, "All peak labels shown.")), "mini")] : []),
    ),
    field("Labels", labelSelect),
  ));

  const current = state.peaks.find(peak => peak.id === selectedPeak);
  if (current) {
    const x = numberInput(current.ppm + state.calibration, "Selected peak position (ppm)", "any", 4);
    const card = group("Selected peak",
      field("Position (ppm)", x),
      row(
        button("Move peak", back(() => {
          const position = native(numeric(x));
          if (position < ppm(state.grid, state.grid.size - 1) || position > state.grid.offset) throw new Error("Choose a position inside the spectrum.");
          commit({ ...state, peaks: state.peaks.map(item => item.id === current.id ? { ...item, ppm: position } : item) }, "Peak moved.");
        }), "mini"),
        button("Set to 0 ppm", back(() => {
          const calibrated = withCalibration(state, -current.ppm);
          const delta = calibrated.calibration - state.calibration;
          commit(calibrated, "Chemical shift referenced.", { ...doc.view, xMin: doc.view.xMin + delta, xMax: doc.view.xMax + delta });
        }), "primary mini"),
        button("Focus", () => focusRange(current.ppm + state.calibration + 0.15, current.ppm + state.calibration - 0.15), "mini", "focus"),
      ),
      row(
        button(current.labelVisible === false ? "Show label" : "Hide label", back(() =>
          commit({ ...state, peaks: state.peaks.map(peak => peak.id === current.id ? { ...peak, labelVisible: peak.labelVisible === false } : peak) }, "Peak label updated.")),
          "mini", current.labelVisible === false ? "eye" : "eyeOff"),
        ...(current.needsReview ? [button("Mark reviewed", back(() =>
          commit({ ...state, peaks: state.peaks.map(peak => peak.id === current.id ? { ...peak, needsReview: false } : peak) }, "Peak marked reviewed.")), "mini")] : []),
        button("Delete", back(() => removePeak(current.id)), "mini danger", "trash"),
      ),
    );
    card.classList.add("highlight");
    panel.append(card);
  }

  if (state.peaks.length) {
    const grid = table(["Lbl", "ppm", "Amp.", "?"]);
    const pages = pager(state.peaks.length, peakPage, page => { peakPage = page; drawPanel(); });
    for (const peak of state.peaks.slice(pages.index * 60, pages.index * 60 + 60)) {
      const tr = grid.body.insertRow();
      tr.classList.toggle("active", peak.id === selectedPeak);
      const vis = element("input");
      vis.type = "checkbox";
      vis.checked = peak.labelVisible !== false;
      vis.setAttribute("aria-label", "Show label for " + fmtPpm(peak.ppm + state.calibration) + " ppm");
      vis.onchange = () => safely(() => commit({
        ...state,
        peaks: state.peaks.map(p => p.id === peak.id ? { ...p, labelVisible: vis.checked } : p),
      }, "Peak label updated."));
      tr.insertCell().append(vis);

      const pos = peak.ppm + state.calibration;
      const ppmBtn = button(fmtPpm(pos), () => { selectedPeak = peak.id; redraw(); }, "cell-btn");
      ppmBtn.title = "Click to select · double-click to zoom";
      tr.ondblclick = () => focusRange(pos + 0.15, pos - 0.15);
      tr.insertCell().append(ppmBtn);

      tr.insertCell().textContent = ampText(state.real[boundedBin(state.grid, peak.ppm)]!);
      const revCell = tr.insertCell();
      if (peak.needsReview) revCell.append(element("span", "?", "review-badge"));
      else revCell.textContent = "—";
    }
    const wrap = element("div", undefined, "table-wrap");
    wrap.append(grid.table);
    panel.append(wrap);
    if (state.peaks.length > 60) panel.append(pages.node);
  } else {
    panel.append(element("p", "Switch to Pick peaks (K) to click extrema or drag a rectangle over maxima.", "muted"));
  }

  const center = numberInput((doc.view.xMin + doc.view.xMax) / 2, "Peak position (ppm)", "any", 4);
  const radius = numberInput(Math.max(state.grid.step * 2, (doc.view.xMax - doc.view.xMin) / 100), "Search radius (ppm)", "any", 4);
  panel.append(group("Pick by position", fields(field("Near ppm", center), field("Radius", radius)), row(
    button("Find extremum", back(() => appendPeaks([nearestExtremum(state.grid, state.real, native(numeric(center)), numeric(radius))])), "mini"),
    ...(state.peaks.length ? [button("Clear peaks", back(() => {
      selectedPeak = undefined;
      commit({ ...state, peaks: [] }, "Peaks cleared.");
    }), "mini danger", "trash")] : []),
  )));
}

function viewPanel(state: State) {
  const xMax = numberInput(doc.view.xMax, "High ppm", "any", 4);
  const xMin = numberInput(doc.view.xMin, "Low ppm", "any", 4);
  const yMin = numberInput(doc.view.yMin, "Low intensity", "any", 4);
  const yMax = numberInput(doc.view.yMax, "High intensity", "any", 4);
  const line = numberInput(state.lineWidth, "Trace width (pt)", "0.1", 2);
  const color = element("input");
  color.type = "color";
  color.value = state.color;
  color.setAttribute("aria-label", "Trace color");
  const labels = choice([
    { value: "auto", text: "Auto" }, { value: "all", text: "All" }, { value: "hidden", text: "Hidden" },
  ], state.labelMode, "Peak labels");

  const apply = (update: Partial<State>, label: string) => safely(() => commit({ ...state, ...update }, label));
  color.onchange = () => apply({ color: color.value }, "Trace color updated.");
  labels.onchange = () => apply({ labelMode: labels.value as State["labelMode"] }, "Peak labels updated.");

  const swatchRow = element("div", undefined, "swatches");
  for (const sw of traceSwatches) {
    const s = element("button", undefined, "swatch");
    s.type = "button";
    s.title = sw.label;
    s.setAttribute("aria-label", sw.label);
    s.setAttribute("aria-pressed", String(state.color.toLowerCase() === sw.color));
    s.style.backgroundColor = sw.color;
    s.onclick = () => apply({ color: sw.color }, "Trace color updated.");
    swatchRow.append(s);
  }
  swatchRow.append(color);

  const widthPresets = row(
    ...[0.6, 0.8, 1.2, 1.6].map(w => button(w + " pt", () => apply({ lineWidth: w }, "Trace width updated."),
      Math.abs(state.lineWidth - w) < 0.05 ? "chip active" : "chip")),
  );

  panel.append(
    group("View limits",
      fields(field("High ppm", xMax), field("Low ppm", xMin), field("Low intensity", yMin), field("High intensity", yMax)),
      row(
        button("Apply view", back(() => navigate({ xMin: numeric(xMin), xMax: numeric(xMax), yMin: numeric(yMin), yMax: numeric(yMax) })), "primary mini"),
        button("Auto Y", back(autoScaleY), "mini"),
        button("Fit spectrum", back(() => navigate(full(doc.state))), "mini", "full"),
      ),
    ),
    group("Appearance",
      field("Trace color", swatchRow),
      field("Trace width (pt)", line),
      widthPresets,
      field("Peak labels", labels),
      row(button("Apply appearance", back(() => {
        const width = numeric(line);
        if (width < 0.25 || width > 4) throw new Error("Trace width must be between 0.25 and 4 pt.");
        apply({ color: color.value, lineWidth: width, labelMode: labels.value as State["labelMode"] }, "Appearance updated.");
      }), "mini")),
      toggle("Grid", state.gridVisible, enabled => apply({ gridVisible: enabled }, "Grid visibility updated.")),
      toggle("Peak markers", state.markersVisible, enabled => apply({ markersVisible: enabled }, "Peak markers updated.")),
      toggle("Integral brackets", state.showIntegrals, enabled => apply({ showIntegrals: enabled }, "Integral brackets updated.")),
    ),
  );
}

function detailsPanel(state: State) {
  const params = choice([{ value: "acq", text: "Acquisition (acqus)" }, { value: "proc", text: "Processing (procs)" }], "acq", "Status parameter set");
  const search = element("input");
  search.placeholder = "Filter parameters…";
  search.setAttribute("aria-label", "Filter parameters");
  const records = element("pre");
  const display = () => {
    const entries = Object.entries(params.value === "acq" ? state.acq : state.proc);
    const term = search.value.toLowerCase();
    records.textContent = entries.filter(([key]) => key.toLowerCase().includes(term))
      .map(([key, value]) => key + " = " + JSON.stringify(value)).join("\n") || "No matching verified parameters.";
  };
  params.onchange = search.oninput = display;
  display();

  const dl = element("dl", undefined, "kv");
  const entries: [string, string][] = [
    ["Grid", `Grid ${state.grid.size} points · ${fmt(state.grid.step, 4)} ppm/pt`],
    ["Shift scale", state.referenced ? `Referenced (${cleanValue(state.calibration, 4)} ppm)` : "As acquired"],
    ["Baseline", state.preBaseline ? "Applied" : "Off"],
    ["Phase steps", String(state.phaseSteps?.length ?? 0)],
    ["Source", state.recipe ? `FID · SI ${state.recipe.si} · LB ${state.recipe.lb} Hz` : state.mode === "operator" ? "Bruker processed" : "Demo spectrum"],
  ];
  for (const [k, v] of entries) {
    dl.append(element("dt", k), element("dd", v));
  }

  panel.append(
    group("Current document", dl, ...state.issues.map(message => element("div", issueLabel(message), "notice-box"))),
    group("Verified source parameters", fields(field("Parameter set", params), field("Filter", search)), records),
  );
}

async function previewPhase(automatic = false, silentRedraw = false) {
  const state = doc.state;
  const source = state.preBaseline ?? state;
  if (!source.imaginary) return;
  const generation = ++previewGeneration;
  let params = { ...phaseValues };
  let notice = "Phase preview ready. Apply to keep it.";
  if (automatic) {
    const proposal = await compute<Phase & { reason: string; confident: boolean }>("Searching for a phase proposal…",
      "autoPhase", source.real, source.imaginary);
    if (generation !== previewGeneration || state !== doc.state || !proposal) return;
    params = { p0: proposal.p0, p1: proposal.p1, pivot: proposal.pivot };
    phaseValues = params;
    notice = (proposal.confident ? "Proposal: " : "Low confidence: ") + proposal.reason;
  }
  const transformed = await compute<{ real: Float64Array; imaginary: Float64Array }>("Calculating phase preview…",
    "phase", source.real, source.imaginary, params.p0, params.p1, params.pivot);
  if (generation !== previewGeneration || state !== doc.state || !transformed) return;
  phaseDraft = { state, ...transformed, params };
  baselineDraft = undefined;
  status(notice);
  if (silentRedraw) {
    paint();
    buttons();
    const applyBtn = panel.querySelector<HTMLButtonElement>("[data-apply-phase]");
    if (applyBtn) applyBtn.disabled = false;
  } else {
    redraw();
  }
}

function scheduleLivePhase() {
  clearTimeout(phaseDebounce);
  phaseDebounce = setTimeout(() => {
    if (!running && !pendingImport) void previewPhase(false, true);
  }, 45);
}

function phasePanel(state: State) {
  if (!state.imaginary) {
    panel.append(group("Phase correction", element("p", "Phase requires a valid imaginary spectrum (1i or raw FID).", "muted")));
    return;
  }
  const p0 = numberInput(phaseValues.p0, "PH0", "any", 2);
  const p1 = numberInput(phaseValues.p1, "PH1", "any", 2);
  const pivot = numberInput(pivotDisplayed(state), "Pivot ppm", "any", 4);
  const s0 = slider(-180, 180, 0.2, phaseValues.p0, "PH0 slider");
  const s1 = slider(-360, 360, 0.5, phaseValues.p1, "PH1 slider");

  const updateFromInputs = () => {
    phaseValues = {
      p0: numeric(p0),
      p1: numeric(p1),
      pivot: Math.max(0, Math.min(1, (state.grid.offset - native(numeric(pivot))) / (state.grid.size * state.grid.step))),
    };
  };

  const apply = button("Apply phase", back(() => {
    const draft = phaseDraft;
    if (!draft || draft.state !== state) return;
    if (!state.preBaseline && draft.params.p0 === 0 && draft.params.p1 === 0) {
      invalidatePreview();
      status("The phase is unchanged.");
      redraw();
      return;
    }
    const base = state.preBaseline ?? state;
    const mixed = replaceSignal(state, { ...base, real: draft.real, imaginary: draft.imaginary,
      phaseSteps: [...(base.phaseSteps ?? []), draft.params] }, "phase");
    phaseValues = { p0: 0, p1: 0, pivot: draft.params.pivot };
    commit(mixed, "Phase applied. Review existing peak positions.");
  }), "primary mini");
  apply.dataset.applyPhase = "1";
  apply.disabled = !phaseDraft || !!running;

  const invalidateManual = () => {
    invalidatePreview();
    apply.disabled = true;
    buttons();
    paint();
  };

  const adjust = (input: HTMLInputElement, range: HTMLInputElement, delta: number, label: string, tip: string) => {
    const node = button(label, () => {});
    node.title = tip;
    node.onclick = event => safely(() => {
      const next = Number((numeric(input) + delta * (event.shiftKey ? 10 : event.altKey ? 0.1 : 1)).toFixed(3));
      input.value = String(next);
      range.value = String(Math.max(Number(range.min), Math.min(Number(range.max), next)));
      updateFromInputs();
      if (!running) void previewPhase(false, true);
    });
    return node;
  };

  p0.oninput = () => {
    if (Number.isFinite(p0.valueAsNumber)) s0.value = String(Math.max(-180, Math.min(180, p0.valueAsNumber)));
    invalidateManual();
  };
  p1.oninput = () => {
    if (Number.isFinite(p1.valueAsNumber)) s1.value = String(Math.max(-360, Math.min(360, p1.valueAsNumber)));
    invalidateManual();
  };
  pivot.oninput = invalidateManual;

  s0.oninput = () => {
    p0.value = s0.value;
    phaseValues.p0 = Number(s0.value);
    scheduleLivePhase();
  };
  s1.oninput = () => {
    p1.value = s1.value;
    phaseValues.p1 = Number(s1.value);
    scheduleLivePhase();
  };

  const ph0Box = element("div", undefined, "phase-ctrl");
  const ph0Top = element("div", undefined, "phase-ctrl-top");
  ph0Top.append(
    element("span", "PH0 (°)", "field-label"),
    p0,
    adjust(p0, s0, -0.1, "−", "−0.1° (Shift ×10, Alt ÷10)"),
    adjust(p0, s0, 0.1, "+", "+0.1° (Shift ×10, Alt ÷10)"),
  );
  ph0Box.append(ph0Top, s0);

  const ph1Box = element("div", undefined, "phase-ctrl");
  const ph1Top = element("div", undefined, "phase-ctrl-top");
  ph1Top.append(
    element("span", "PH1 (°)", "field-label"),
    p1,
    adjust(p1, s1, -0.5, "−", "−0.5° (Shift ×10, Alt ÷10)"),
    adjust(p1, s1, 0.5, "+", "+0.5° (Shift ×10, Alt ÷10)"),
  );
  ph1Box.append(ph1Top, s1);

  const pivotRow = row(field("Pivot (ppm)", pivot), button("Pick pivot", () => selectTool("pivot"), tool === "pivot" ? "mini primary" : "mini"));
  pivotRow.classList.add("end");
  panel.append(group("Phase correction",
    ph0Box,
    ph1Box,
    pivotRow,
    row(
      button("Preview phase", back(() => { updateFromInputs(); void previewPhase(); }), "mini"),
      button("Auto phase", () => { void previewPhase(true); }, "mini"),
      toggle("Compare original", compare, checked => { compare = checked; paint(); }),
    ),
    row(
      apply,
      button("Cancel preview", () => { invalidatePreview(); redraw(); }, "mini"),
    ),
    element("p", "Drag sliders or dashed pivot line for live preview. Hold Shift on −/+ for ×10 steps; Space compares original.", "muted"),
  ));
}

async function previewBaseline() {
  const state = doc.state;
  const source = state.preBaseline ?? state;
  const generation = ++previewGeneration;
  const result = await compute<{ real: Float64Array; fit: Float64Array; warnings: string[] }>("Fitting selected baseline anchors…",
    "baseline", state.grid, source.real, anchors, exclusion ? state.regions : [],
    state.peaks.map(peak => boundedBin(state.grid, peak.ppm)), baselineMode);
  if (generation !== previewGeneration || state !== doc.state || !result) return;
  try {
    baselineDraft = { state, ...result, candidate: replaceSignal(state, { ...source, real: result.real }, "baseline") };
  } catch (error) {
    baselineDraft = undefined;
    report(error);
    redraw();
    return;
  }
  phaseDraft = undefined;
  status(result.warnings.length ? "Baseline preview ready with cautions." : "Baseline preview ready. Apply to keep it.");
  redraw();
}

function addAnchor(a: number, b: number) {
  bounds(doc.state.grid, native(a), native(b));
  if (anchors.length >= 64) throw new Error("The baseline anchor limit is 64.");
  anchors = [...anchors, { left: native(a), right: native(b) }];
  invalidatePreview();
  redraw();
}

function baselinePanel(state: State) {
  const mode = choice([{ value: "constant", text: "Constant" }, { value: "linear", text: "Linear" }], baselineMode, "Baseline model");
  mode.onchange = () => { baselineMode = mode.value as typeof baselineMode; invalidatePreview(); redraw(); };
  const inputs = rangeFields();
  const list = element("div", undefined, "anchor-list");
  for (const [index, anchor] of anchors.entries()) {
    const hi = Math.max(anchor.left, anchor.right) + state.calibration;
    const lo = Math.min(anchor.left, anchor.right) + state.calibration;
    const item = element("div", undefined, "anchor-item");
    item.append(
      element("span", `A${index + 1}: ${fmtPpm(hi)} → ${fmtPpm(lo)} ppm`),
      button("Remove", () => { anchors = anchors.filter((_, i) => i !== index); invalidatePreview(); redraw(); }, "mini subtle danger"),
    );
    list.append(item);
  }
  const apply = button("Apply baseline", back(() => {
    if (baselineDraft?.state !== state) return;
    const source = state.preBaseline ?? state;
    const fit = baselineDraft.fit;
    commit({ ...baselineDraft.candidate, preBaseline: source, baselineFit: fit }, "Baseline applied.");
  }), "primary mini");
  apply.disabled = !baselineDraft || !!running;
  const off = button("Disable baseline", back(() => {
    const source = state.preBaseline;
    if (source) commit(replaceSignal(state, { ...source }, "baseline"), "Baseline disabled.");
  }), "mini");
  off.disabled = !state.preBaseline;

  panel.append(group("Baseline correction",
    field("Model", mode),
    row(
      button("Draw quiet ranges", () => selectTool("anchor"), tool === "anchor" ? "mini primary" : "mini", "baseline"),
      ...(anchors.length ? [button("Clear anchors", () => { anchors = []; invalidatePreview(); redraw(); }, "mini danger")] : []),
    ),
    ...(anchors.length ? [list] : [element("p", "Draw quiet regions on the spectrum or enter endpoints below.", "muted")]),
    inputs.node,
    row(
      button("Add anchor", back(() => addAnchor(numeric(inputs.a), numeric(inputs.b))), "mini"),
      toggle("Exclude integral bins", exclusion, checked => { exclusion = checked; invalidatePreview(); redraw(); }),
    ),
    row(
      button("Preview baseline", () => { void previewBaseline(); }, "mini"),
      apply,
      off,
      button("Cancel preview", () => { invalidatePreview(); redraw(); }, "mini"),
    ),
    element("p", "Choose quiet regions deliberately so broad signals are not subtracted.", "muted"),
  ));

  if (baselineDraft) {
    const draft = baselineDraft.candidate;
    for (const warning of baselineDraft.warnings) panel.append(element("div", warning, "notice-box"));
    if (state.regions.length) {
      const grid = table(["Integral", "Area", "Preview", "H", "Prev. H"]);
      for (const region of state.regions.slice(0, 60)) {
        const tr = grid.body.insertRow();
        for (const text of [
          fmtPpm(displayed(region.left)) + "→" + fmtPpm(displayed(region.right)),
          fmt(area(state, region), 4),
          fmt(area(draft, region), 4),
          fmt(value(state, region), 4),
          fmt(value(draft, region), 4),
        ]) {
          tr.insertCell().textContent = text;
        }
      }
      const wrap = element("div", undefined, "table-wrap");
      wrap.append(grid.table);
      panel.append(wrap);
    }
  }
}

function processPanel(state: State) {
  const seg = element("div", undefined, "segmented process-tabs");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "Processing operation");
  const tabs: { id: typeof processTab; label: string; glyph: IconName }[] = [
    { id: "fid", label: "FID", glyph: "fid" },
    { id: "phase", label: "Phase", glyph: "phase" },
    { id: "baseline", label: "Baseline", glyph: "baseline" },
  ];
  for (const item of tabs) {
    const btn = button(item.label, () => {
      if (processTab !== item.id) {
        processTab = item.id;
        tool = "zoom";
        invalidatePreview();
        redraw();
      }
    }, undefined, item.glyph);
    btn.setAttribute("aria-pressed", String(processTab === item.id));
    seg.append(btn);
  }
  panel.append(seg);

  if (processTab === "phase") phasePanel(state);
  else if (processTab === "baseline") baselinePanel(state);
  else {
    const process = button(state.mode === "raw" ? "Change FID recipe" : "Process FID", () => { void runFid(); }, "primary", "fid");
    process.disabled = !kept?.raw || !!running;
    panel.append(group("Independent FID",
      process,
      element("p", kept?.raw ? "Reconstruct an independent spectrum from the original Bruker acquisition." :
        "The current spectrum has no attached Bruker FID. Open a Bruker ZIP or folder with a fid file.", "muted"),
      ...(state.recipe ? [element("span", `Active recipe · SI ${state.recipe.si} · LB ${state.recipe.lb} Hz`, "pill ok")] : []),
    ));
  }
}

function drawPanel() {
  panel.replaceChildren();
  try {
    switch (tab) {
      case "peaks": peaksPanel(doc.state); break;
      case "process": processPanel(doc.state); break;
      case "view": viewPanel(doc.state); break;
      case "details": detailsPanel(doc.state); break;
      default: integralsPanel(doc.state);
    }
  } catch (error) { report(error); }
}

function navigate(view: View) {
  doc.navigate(view);
  printFallback();
  redraw();
}

function selectAt(point: Position) {
  const state = doc.state;
  const box = plot.box;
  if (point.y > box.b + 38) {
    const shift = native(plot.position(point, doc.view).x);
    const region = state.regions.find(r => shift <= ppm(state.grid, r.left) && shift >= ppm(state.grid, r.right));
    if (region) { selectedRegion = region.id; tab = "integrals"; redraw(); return true; }
  }
  if (point.y < box.t || tool === "pick") {
    const found = state.peaks.find(peak => {
      const pixel = plot.coordinate({ x: peak.ppm + state.calibration, y: state.real[boundedBin(state.grid, peak.ppm)]! }, doc.view);
      return Math.abs(pixel.x - point.x) <= 7 && (point.y < box.t || Math.abs(pixel.y - point.y) <= 8);
    });
    if (found) { selectedPeak = found.id; tab = "peaks"; redraw(); return true; }
  }
  return false;
}

function handleAt(point: Position): Handle | undefined {
  const state = doc.state;
  if (tab === "process" && processTab === "phase" && state.imaginary && point.y >= plot.box.t && point.y <= plot.box.b) {
    const px = plot.coordinate({ x: pivotDisplayed(state), y: 0 }, doc.view).x;
    if (Math.abs(px - point.x) <= 7) return { kind: "pivot" };
  }
  const region = state.regions.find(item => item.id === selectedRegion);
  if (region && state.showIntegrals && point.y >= plot.box.b + 38 && point.y <= plot.box.b + 58) {
    for (const end of ["left", "right"] as const) {
      const x = plot.coordinate({ x: displayed(region[end]), y: 0 }, doc.view).x;
      if (x >= plot.box.l && x <= plot.box.r && Math.abs(x - point.x) <= 9) return { kind: "region", id: region.id, end };
    }
  }
  const peak = state.peaks.find(item => item.id === selectedPeak);
  if (peak && state.markersVisible) {
    const x = peak.ppm + state.calibration;
    const y = state.real[boundedBin(state.grid, peak.ppm)]!;
    const at = plot.coordinate({ x, y }, doc.view);
    if (Math.hypot(at.x - point.x, at.y - point.y) <= 8) return { kind: "peak", id: peak.id };
  }
  return undefined;
}

function moveHandle(handle: Handle, x: number) {
  const state = doc.state;
  if (handle.kind === "pivot") {
    phaseValues.pivot = Math.max(0, Math.min(1, (state.grid.offset - native(x)) / (state.grid.size * state.grid.step)));
    invalidatePreview();
    redraw();
    if (phaseValues.p0 !== 0 || phaseValues.p1 !== 0) void previewPhase();
    return;
  }
  if (handle.kind === "region") {
    const current = state.regions.find(region => region.id === handle.id);
    if (!current) return;
    const other = handle.end === "left" ? current.right : current.left;
    const range = bounds(state.grid, native(x), ppm(state.grid, other), true);
    commit(changeRegions(state, state.regions.map(item => item.id === current.id ? { ...item, ...range } : item)), "Integral endpoint moved.");
  } else {
    const location = ppm(state.grid, boundedBin(state.grid, native(x)));
    commit({ ...state, peaks: state.peaks.map(peak => peak.id === handle.id ? { ...peak, ppm: location } : peak) }, "Peak moved.");
  }
}

const canvas = plot.canvas;
canvas.addEventListener("contextmenu", event => {
  if (running || pendingImport) return;
  const point = plot.pixel(event);
  if (!selectAt(point)) return;
  event.preventDefault();
  const state = doc.state;
  const currentRegion = selectedRegion;
  const currentPeak = selectedPeak;
  const actions = row(button("Edit selection", () => { modal.close(); drawPanel(); }));
  actions.append(button("Delete selection", back(() => {
    modal.close();
    if (state !== doc.state) return;
    if (tab === "peaks" && currentPeak !== undefined) removePeak(currentPeak);
    if (tab === "integrals" && currentRegion !== undefined) removeRegion(currentRegion);
  }), "danger"));
  show(tab === "peaks" ? "Peak" : "Integral", actions);
});

canvas.addEventListener("pointerdown", event => {
  if (event.button !== 0 || running || pendingImport) return;
  const from = plot.pixel(event);
  const pan = event.ctrlKey || event.metaKey || tool === "pan";
  drag = { id: event.pointerId, from, to: from, view: doc.view, mode: pan ? "pan" : tool,
    handle: pan ? undefined : handleAt(from) };
  canvas.setPointerCapture(event.pointerId);
  updateCursorStyle(from);
  buttons();
});

let animation = 0;
canvas.addEventListener("pointermove", event => {
  const point = plot.pixel(event);
  hoverPos = point;
  const coordinates = plot.position(point, transientView ?? doc.view);
  const state = doc.state;
  const bin = boundedBin(state.grid, native(coordinates.x));
  const x = native(coordinates.x);
  byId("cursor").textContent = fmtPpm(coordinates.x) + " ppm · " +
    (x < ppm(state.grid, state.grid.size - 1) || x > state.grid.offset ? "Outside spectrum" : ampText(state.real[bin]!));
  updateCursorStyle(point);

  if (drag?.id === event.pointerId) {
    const updated = drag;
    updated.to = point;
    if (updated.handle?.kind === "pivot") {
      phaseValues.pivot = Math.max(0, Math.min(1, (state.grid.offset - native(coordinates.x)) / (state.grid.size * state.grid.step)));
    } else if (updated.mode === "pan") {
      const a = plot.position(updated.from, updated.view);
      const b = plot.position(updated.to, updated.view);
      transientView = { xMin: updated.view.xMin + a.x - b.x, xMax: updated.view.xMax + a.x - b.x,
        yMin: updated.view.yMin + a.y - b.y, yMax: updated.view.yMax + a.y - b.y };
    }
    if (!animation) animation = requestAnimationFrame(() => { animation = 0; paint(); });
  } else if (tool === "pick" || tool === "integrate" || tool === "anchor" || tool === "pivot") {
    if (!animation) animation = requestAnimationFrame(() => { animation = 0; paint(); });
  }
});

canvas.addEventListener("pointerleave", () => {
  hoverPos = undefined;
  if (!drag) paint();
});

function endDrag(event: PointerEvent) {
  if (drag?.id !== event.pointerId) return;
  const action = drag;
  const to = plot.pixel(event);
  const panned = transientView;
  drag = undefined;
  transientView = undefined;
  const a = plot.position(action.from, action.view), b = plot.position(to, action.view);
  const distance = Math.hypot(to.x - action.from.x, to.y - action.from.y);
  const horizontal = Math.abs(to.x - action.from.x);
  safely(() => {
    if (action.handle && distance > 3) { moveHandle(action.handle, b.x); return; }
    switch (action.mode) {
      case "pan": if (panned) navigate(panned); break;
      case "pivot":
        invalidatePreview();
        phaseValues.pivot = Math.max(0, Math.min(1, (doc.state.grid.offset - native(b.x)) / (doc.state.grid.size * doc.state.grid.step)));
        selectTool("zoom"); redraw();
        if (phaseValues.p0 !== 0 || phaseValues.p1 !== 0) void previewPhase();
        break;
      case "anchor": if (horizontal > 3) addAnchor(a.x, b.x); break;
      case "integrate": if (horizontal > 3) { tab = "integrals"; addRange(a.x, b.x); } else selectAt(to); break;
      case "pick":
        tab = "peaks";
        if (distance <= 4) {
          if (!selectAt(to)) appendPeaks([nearestExtremum(doc.state.grid, doc.state.real, native(b.x),
            Math.max(doc.state.grid.step * 2, (doc.view.xMax - doc.view.xMin) / 160))]);
        } else appendPeaks(rectangleMaxima(doc.state.grid, doc.state.real, {
          xMin: native(Math.min(a.x, b.x)), xMax: native(Math.max(a.x, b.x)),
          yMin: Math.min(a.y, b.y), yMax: Math.max(a.y, b.y),
        }));
        break;
      case "zoom":
        if (horizontal > 4 && Math.abs(to.y - action.from.y) > 4)
          navigate({ xMin: Math.min(a.x, b.x), xMax: Math.max(a.x, b.x), yMin: Math.min(a.y, b.y), yMax: Math.max(a.y, b.y) });
        else selectAt(to);
        break;
    }
  });
  updateCursorStyle(to);
  buttons();
  paint();
}
canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", () => { drag = undefined; transientView = undefined; redraw(false); });

let wheelTimeout: ReturnType<typeof setTimeout> | undefined;
canvas.addEventListener("wheel", event => {
  if (drag || running || pendingImport) return;
  event.preventDefault();
  const view = transientView ?? doc.view;
  const point = plot.pixel(event);
  const pivot = plot.position(point, view);
  const factor = Math.exp(Math.max(-3, Math.min(3, event.deltaY * 0.002)));
  if (event.shiftKey) {
    const move = (view.xMax - view.xMin) * (factor - 1) / 4;
    transientView = { ...view, xMin: view.xMin + move, xMax: view.xMax + move };
  } else if (event.ctrlKey || event.metaKey || point.y >= plot.box.b) {
    transientView = { ...view, xMin: pivot.x + (view.xMin - pivot.x) * factor, xMax: pivot.x + (view.xMax - pivot.x) * factor };
  } else {
    const y = view.yMin < 0 && view.yMax > 0 ? 0 : pivot.y;
    transientView = { ...view, yMin: y + (view.yMin - y) * factor, yMax: y + (view.yMax - y) * factor };
  }
  clearTimeout(wheelTimeout);
  wheelTimeout = setTimeout(() => {
    const next = transientView;
    transientView = undefined;
    if (next) safely(() => navigate(next));
  }, 120);
  paint();
}, { passive: false });

// Drag-and-drop Bruker ZIP files onto the workspace
let dragDepth = 0;
const dropOverlay = byId("dropOverlay");
window.addEventListener("dragenter", event => {
  if (!event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  dragDepth++;
  dropOverlay.hidden = false;
});
window.addEventListener("dragover", event => {
  if (!event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
});
window.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dropOverlay.hidden = true;
});
window.addEventListener("drop", event => {
  dragDepth = 0;
  dropOverlay.hidden = true;
  if (!event.dataTransfer?.files?.length) return;
  event.preventDefault();
  const dropped = [...event.dataTransfer.files];
  if (dropped.length === 1 && /\.zip$/iu.test(dropped[0]!.name)) {
    void open(dropped).catch(report);
  } else {
    status("Drop a Bruker .zip archive, or use Open folder for an extracted experiment folder.");
  }
});

function printSnapshot(caption: string): PrintSnapshot {
  const state = doc.state;
  const overlap = state.regions.slice().sort((a, b) => a.left - b.left).some((region, i, all) =>
    i > 0 && region.left < all[i - 1]!.right);
  return {
    ...state, grid: { ...state.grid, step: -state.grid.step }, view: { ...doc.view }, caption,
    regions: state.regions.map(region => ({
      left: ppm(state.grid, region.left), right: ppm(state.grid, region.right),
      value: value(state, region), reference: state.normalization.anchor === region.id,
    })),
    selectedPeak: state.peaks.findIndex(peak => peak.id === selectedPeak),
    normalization: state.normalization.kind === "anchor" ? "reference" :
      state.normalization.kind === "imported" ? undefined : state.normalization.kind,
    notes: [
      ...(state.mode === "raw" && !state.referenced ? ["Chemical shift zero is unverified for this independent FID."] : []),
      ...(overlap ? ["Some integral ranges overlap."] : []),
      ...(state.peaks.some(peak => peak.needsReview) ? ["Some peak positions need review."] : []),
    ],
  };
}

async function showPrint() {
  if (running || pendingImport || phaseDraft || baselineDraft || drag || transientView) return;
  const state = doc.state;
  const view = doc.view;
  const generation = ++previewGeneration;
  await document.fonts.load('11.5px "DejaVu Sans"');
  if (generation !== previewGeneration || state !== doc.state || view !== doc.view || running || pendingImport || drag) return;

  const stage = element("div", undefined, "preview-stage");
  const paper = element("div", undefined, "preview-paper zoom-fit");
  stage.append(paper);

  const caption = element("textarea");
  caption.rows = 2;
  caption.maxLength = 1024;
  caption.value = state.caption.slice(0, 1024);

  const note = element("p", undefined, "muted");
  note.setAttribute("role", "status");

  const print = button("Print or save as PDF", () => {
    if (generation === previewGeneration && modal.open && !print.disabled) window.print();
  }, "primary", "print");

  const zoomBar = element("div", undefined, "segmented");
  zoomBar.setAttribute("role", "group");
  zoomBar.setAttribute("aria-label", "Preview zoom");
  const zoomModes: { id: string; label: string }[] = [
    { id: "zoom-fit", label: "Fit" },
    { id: "zoom-100", label: "100%" },
    { id: "zoom-150", label: "150%" },
  ];
  for (const mode of zoomModes) {
    const zBtn = button(mode.label, () => {
      paper.className = "preview-paper " + mode.id;
      for (const b of zoomBar.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === zBtn));
    }, "mini");
    zBtn.setAttribute("aria-pressed", String(mode.id === "zoom-fit"));
    zoomBar.append(zBtn);
  }

  const update = () => {
    printFallback();
    try {
      const scene = renderPrint(printSnapshot(caption.value));
      paper.replaceChildren(scene);
      byId("printSheet").replaceChildren(scene.cloneNode(true));
      for (const part of byId("printSheet").querySelectorAll("[id]")) {
        const oldId = part.id;
        part.id = oldId + "-sheet";
        for (const shape of byId("printSheet").querySelectorAll("[clip-path]")) {
          if (shape.getAttribute("clip-path") === "url(#" + oldId + ")") shape.setAttribute("clip-path", "url(#" + part.id + ")");
        }
      }
      const warnings = JSON.parse(scene.dataset.printWarnings || "[]") as string[];
      note.textContent = warnings.length ? warnings.join(" ") : "Ready · single vector A4 landscape sheet.";
      print.disabled = false;
    } catch (error) {
      paper.replaceChildren();
      note.textContent = error instanceof Error ? error.message : "The page could not be prepared.";
      print.disabled = true;
    }
  };
  caption.oninput = update;
  modal.addEventListener("close", printFallback, { once: true });

  const topBar = element("div", undefined, "print-bar");
  topBar.append(row(print, zoomBar), element("span", "Use A4 landscape · 100% scale · disable browser headers/footers", "muted"));

  show("Print preview · A4 landscape",
    topBar,
    field("Caption", caption),
    note,
    stage,
  );
  update();
}

when("help", () => {
  const shortcuts = element("div", undefined, "shortcuts");
  const keys: [string, string][] = [
    ["Z / P / I / K", "Zoom / Pan / Integrate / Pick"],
    ["F / Backspace", "Full view / Previous view"],
    ["Ctrl + Drag", "Pan in any tool"],
    ["Wheel", "Scale intensity (Y)"],
    ["Ctrl + Wheel", "Zoom chemical shift (ppm)"],
    ["Shift + Wheel", "Pan horizontally"],
    ["Ctrl + Z / Y", "Undo / Redo"],
    ["Space", "Compare original in Phase"],
    ["Delete / Esc", "Delete selected / Cancel"],
  ];
  for (const [k, desc] of keys) {
    const item = element("div", undefined, "shortcut-item");
    item.append(element("span", desc), element("kbd", k));
    shortcuts.append(item);
  }
  const license = element("details");
  license.append(element("summary", "Licenses and notices"), element("pre", byId<HTMLTemplateElement>("notices").content.textContent ?? ""));
  show("Using NMR-Go",
    group("Quick start",
      element("p", "Open a Bruker ZIP (or drag and drop it onto the window) or an experiment folder containing acqus. Existing Bruker integrals and peaks are imported automatically.", "muted"),
      element("p", "Use Integrals, Peaks, and Process (FID, Phase, Baseline) to prepare the spectrum. Click Print / PDF to preview and save or print a clean vector A4 sheet.", "muted"),
      element("p", "All processing runs locally inside your browser tab with zero uploads. Reopening a source reads the original files again.", "muted"),
    ),
    group("Shortcuts", shortcuts),
    row(element("span", "Build " + BUILD_ID, "pill"), element("span", "Project: github.com/AlexNovich/1H-NMR-Go", "muted")),
    license,
  );
});

when("dismiss", () => modal.close());
when("cancelJob", cancel);
when("openZip", () => byId<HTMLInputElement>("zip").click());
when("openFolder", () => byId<HTMLInputElement>("folder").click());
when("preview", () => { void showPrint().catch(report); });
when("full", () => navigate(full(doc.state)));
when("previous", () => { doc.previous(); printFallback(); redraw(); });
when("undo", () => { if (!running && !pendingImport) { doc.history(true); resetEditors(); redraw(); } });
when("redo", () => { if (!running && !pendingImport) { doc.history(false); resetEditors(); redraw(); } });
when("reset", () => { doc.reset(); resetEditors(); status("Document reset."); redraw(); });
when("demo", () => {
  void askDiscard().then(allow => {
    if (!allow) return;
    kept = undefined;
    doc = new DocumentHistory(demo());
    resetEditors();
    status("Demo spectrum opened.");
    redraw();
  });
});

for (const id of ["zip", "folder"]) {
  const input = byId<HTMLInputElement>(id);
  input.onchange = () => {
    const files = [...(input.files ?? [])];
    input.value = "";
    void open(files).catch(report);
  };
}
for (const node of document.querySelectorAll<HTMLButtonElement>("[data-tool]")) {
  node.onclick = () => selectTool(node.dataset.tool as Tool);
}
for (const node of document.querySelectorAll<HTMLButtonElement>("[data-tab]")) {
  node.onclick = () => {
    if (node.dataset.tab !== tab) { invalidatePreview(); if (tool === "anchor" || tool === "pivot") tool = "zoom"; }
    tab = node.dataset.tab!;
    redraw();
  };
}

document.addEventListener("keydown", event => {
  if (modal.open || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement ||
      event.target instanceof HTMLTextAreaElement || (event.target instanceof HTMLElement && event.target.isContentEditable)) return;
  const key = event.key.toLowerCase();
  const actions: Record<string, () => void> = {
    z: () => selectTool("zoom"), p: () => selectTool("pan"), i: () => selectTool("integrate"),
    k: () => selectTool("pick"), f: () => navigate(full(doc.state)),
    backspace: () => { doc.previous(); redraw(); },
    escape: () => {
      if (running || pendingImport) cancel();
      else if (drag || transientView) { drag = undefined; transientView = undefined; }
      else if (phaseDraft || baselineDraft) invalidatePreview();
      else if (tool === "anchor" || tool === "pivot") tool = "zoom";
      else { selectedPeak = undefined; selectedRegion = undefined; tool = "zoom"; }
      redraw();
    },
    delete: () => {
      if (tab === "peaks" && selectedPeak !== undefined) removePeak(selectedPeak);
      else if (tab === "integrals" && selectedRegion !== undefined) removeRegion(selectedRegion);
    },
    " ": () => { if (phaseDraft) { compare = !compare; paint(); } },
  };
  if ((event.ctrlKey || event.metaKey) && (key === "z" || key === "y")) {
    event.preventDefault();
    byId<HTMLButtonElement>(key === "y" || event.shiftKey ? "redo" : "undo").click();
  } else if (!event.ctrlKey && !event.metaKey && !event.altKey && actions[key] && (key !== " " || phaseDraft)) {
    event.preventDefault();
    safely(actions[key]);
  }
});

window.addEventListener("beforeprint", () => {
  if (!modal.open || running || pendingImport || phaseDraft || baselineDraft || drag) printFallback();
});

byId("build").textContent = BUILD_ID;
status("Ready · runs locally");
redraw();
