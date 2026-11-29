import { changeRegions, reference, start, type State } from "../document/state.ts";
import { boundedBin, bounds, ppm } from "./grid.ts";

interface Line {
  shift: number;
  height: number;
  width: number;
  pick?: boolean;
}

const W = 0.0028;
const LINES: readonly Line[] = [
  // Aromatic para-substituted doublet (2H)
  { shift: 8.001, height: 0.96, width: W, pick: true },
  { shift: 7.979, height: 1.04, width: W, pick: true },
  // Residual CDCl3 solvent singlet
  { shift: 7.260, height: 0.42, width: 0.0019, pick: true },
  // Aromatic para-substituted doublet (2H)
  { shift: 6.941, height: 1.04, width: W, pick: true },
  { shift: 6.919, height: 0.96, width: W, pick: true },
  // Ethyl -OCH2- quartet (2H, J = 7.1 Hz at 400 MHz)
  { shift: 4.377, height: 0.25, width: W, pick: true },
  { shift: 4.359, height: 0.75, width: W, pick: true },
  { shift: 4.341, height: 0.75, width: W, pick: true },
  { shift: 4.323, height: 0.25, width: W, pick: true },
  // Methoxy -OCH3 singlet (3H, equal integrated area at slightly broader width)
  { shift: 3.855, height: 2.625, width: 0.0032, pick: true },
  // Ethyl -CH3 triplet (3H, J = 7.1 Hz at 400 MHz)
  { shift: 1.398, height: 0.75, width: W, pick: true },
  { shift: 1.380, height: 1.50, width: W, pick: true },
  { shift: 1.362, height: 0.75, width: W, pick: true },
  // TMS reference singlet (0.000 ppm)
  { shift: 0.000, height: 0.55, width: 0.0018, pick: true },
];

const INTEGRALS: readonly [number, number][] = [
  [8.13, 7.85],
  [7.07, 6.79],
  [4.46, 4.24],
  [3.99, 3.72],
  [1.52, 1.24],
];

export function demo(): State {
  const size = 16384;
  const offset = 9.2;
  const step = 9.9 / (size - 1);
  const grid = { offset, step, size };
  const real = new Float64Array(size);
  const imaginary = new Float64Array(size);

  for (let i = 0; i < size; i++) {
    const x = offset - i * step;
    let re = 0;
    let im = 0;
    for (let j = 0; j < LINES.length; j++) {
      const line = LINES[j]!;
      const delta = (x - line.shift) / line.width;
      const denom = 1 + delta * delta;
      re += line.height / denom;
      im -= (line.height * delta) / denom;
    }
    real[i] = re;
    imaginary[i] = im;
  }

  const base = start({
    grid,
    real,
    imaginary,
    mode: "demo",
    name: "Demo ¹H NMR",
    caption: "¹H NMR · 400 MHz · CDCl₃",
    acq: {
      NUC1: "<1H>",
      SOLVENT: "CDCl3",
      SFO1: 400.13,
      NS: 16,
      TD: 32768,
    },
    proc: {
      SI: size,
      SF: 400.13,
      OFFSET: offset,
    },
    issues: [],
  });

  const regions = INTEGRALS.map(([high, low], i) => ({
    ...bounds(grid, high, low, true),
    id: 200 + i,
  }));
  const withRegions = changeRegions(base, regions);
  const anchor = regions[3]!;
  const normalization = reference(withRegions, anchor, 3);
  const peaks = LINES.filter(line => line.pick).map((line, i) => {
    const bin = boundedBin(grid, line.shift);
    return {
      id: 100 + i,
      ppm: ppm(grid, bin),
      intensity: real[bin]!,
      type: 0,
    };
  });

  return {
    ...withRegions,
    referenced: true,
    normalization,
    peaks,
  };
}
