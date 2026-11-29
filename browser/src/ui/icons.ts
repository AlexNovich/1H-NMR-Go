const NS = "http://www.w3.org/2000/svg";

export type IconName =
  | "zip"
  | "folder"
  | "demo"
  | "undo"
  | "redo"
  | "reset"
  | "full"
  | "previous"
  | "zoom"
  | "pan"
  | "integrate"
  | "pick"
  | "print"
  | "help"
  | "fid"
  | "phase"
  | "baseline"
  | "trash"
  | "focus"
  | "eye"
  | "eyeOff";

const PATHS: Record<IconName, string[]> = {
  zip: [
    "M6 21V3h9l5 5v13H6Z",
    "M15 3v5h5",
    "M9 12h3l-3 5h3",
    "M15 12v5",
  ],
  folder: [
    "M3 7a2 2 0 0 1 2-2h4.5l2 2.5H19a2 2 0 0 1 2 2V10",
    "M2.5 10.5h19l-2 8.5a1.5 1.5 0 0 1-1.46 1.15H5.96A1.5 1.5 0 0 1 4.5 19l-2-8.5Z",
  ],
  demo: [
    "M2.5 18h3.5l1.8-6 1.8 6h2l2-12 2 12h1.9l1.3-4.2L20 18h1.5",
  ],
  undo: [
    "M8 5 3.5 9.5 8 14",
    "M4 9.5h10a5.5 5.5 0 1 1 0 11H11",
  ],
  redo: [
    "M16 5l4.5 4.5L16 14",
    "M20 9.5H10a5.5 5.5 0 1 0 0 11h3",
  ],
  reset: [
    "M4 12a8 8 0 1 0 2.3-5.6L4 8.7",
    "M4 4v4.7h4.7",
  ],
  full: [
    "M8.5 3.5H3.5v5",
    "M15.5 3.5h5v5",
    "M3.5 15.5v5h5",
    "M20.5 15.5v5h-5",
  ],
  previous: [
    "M14.5 4.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11Z",
    "M18.5 14l3 3.5",
    "M2.5 10h5",
    "M5 7.5 2.5 10 5 12.5",
  ],
  zoom: [
    "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Z",
    "M15.3 15.3 20.5 20.5",
    "M8 10.5h5",
    "M10.5 8v5",
  ],
  pan: [
    "M12 3v18",
    "M3 12h18",
    "M9.5 5.5 12 3l2.5 2.5",
    "M9.5 18.5 12 21l2.5-2.5",
    "M5.5 9.5 3 12l2.5 2.5",
    "M18.5 9.5 21 12l-2.5 2.5",
  ],
  integrate: [
    "M16.5 4.5c-4.5-1.5-2.5 16.5-8 15",
    "M9 12h6",
  ],
  pick: [
    "M3 19h4.5l2.5-3.5L12 7l2 8.5L16.5 19H21",
    "M12 3.5v1.5",
    "M10.5 5h3",
  ],
  print: [
    "M7 9V4h10v5",
    "M6 17H4.5A1.5 1.5 0 0 1 3 15.5v-5A1.5 1.5 0 0 1 4.5 9h15A1.5 1.5 0 0 1 21 10.5v5a1.5 1.5 0 0 1-1.5 1.5H18",
    "M7 14h10v6H7v-6Z",
  ],
  help: [
    "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
    "M9.5 9.3a2.7 2.7 0 0 1 5.1.9c0 1.8-2.6 2.1-2.6 3.5",
    "M12 17.2h.01",
  ],
  fid: [
    "M3 12c1-7 2-7 3 0s2 6 3 0 2-4.5 3 0 2 3 3 0 2-1.8 3 0 2 .9 3 0",
  ],
  phase: [
    "M12 3v18",
    "M5 12a7 5 0 1 0 14 0 7 5 0 1 0-14 0Z",
  ],
  baseline: [
    "M3 16h4.5l2-3L12 5.5l2.5 7.5 2 3H21",
    "M3 19.5h3.5M9.5 19.5h5M17.5 19.5H21",
  ],
  trash: [
    "M4.5 7h15",
    "M9.5 4.5h5",
    "M7 7l1 12.5a1.5 1.5 0 0 0 1.5 1.5h5a1.5 1.5 0 0 0 1.5-1.5L17 7",
  ],
  focus: [
    "M12 4v3M12 17v3M4 12h3M17 12h3",
    "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z",
  ],
  eye: [
    "M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z",
    "M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z",
  ],
  eyeOff: [
    "M3 3l18 18",
    "M10.6 10.6a2.5 2.5 0 0 0 2.8 2.8",
    "M6.5 6.8C4.2 8.4 2.5 12 2.5 12s3.5 6 9.5 6c1.9 0 3.5-.5 4.9-1.3",
    "M9.7 6.2A10 10 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-2.5 3.1",
  ],
};

export function icon(name: IconName, size = 15): SVGSVGElement {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.85");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("ico");
  for (const d of PATHS[name]) {
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}
