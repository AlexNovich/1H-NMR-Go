export interface Grid { offset: number; step: number; size: number }
export interface View { xMin: number; xMax: number; yMin: number; yMax: number }
export interface Bins { left: number; right: number }

export const ppm = (grid: Grid, index: number) => grid.offset - grid.step * index;
export function roundEven(value: number) {
  const whole = Math.floor(value);
  const remainder = value - whole;
  return remainder > 0.5 || (remainder === 0.5 && whole % 2 !== 0) ? whole + 1 : whole;
}
export const indexAt = (grid: Grid, x: number) => roundEven((grid.offset - x) / grid.step);
export const boundedBin = (grid: Grid, x: number) => Math.max(0, Math.min(grid.size - 1, indexAt(grid, x)));

export function bounds(grid: Grid, a: number, b: number, clip = false): Bins {
  if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error("Enter finite ppm endpoints.");
  const fuzz = grid.step * 1e-9;
  if (!clip && (Math.max(a, b) > grid.offset + fuzz || Math.min(a, b) < ppm(grid, grid.size - 1) - fuzz)) {
    throw new Error("Integral endpoints must lie on the measured spectrum.");
  }
  const left = boundedBin(grid, Math.max(a, b));
  const right = boundedBin(grid, Math.min(a, b));
  if (left >= right) throw new Error("Select at least one grid interval.");
  return { left, right };
}

export function prepareGrid(grid: Grid, real: Float64Array) {
  const prefix = new Float64Array(real.length + 1);
  let minimum = 0;
  let maximum = 0;
  let absolute = 0;
  let previous = Infinity;
  if (real.length !== grid.size || real.length < 2 || !(grid.step > 0)) throw new Error("Invalid spectrum grid.");
  for (let i = 0; i < real.length; i++) {
    const x = ppm(grid, i);
    if (!Number.isFinite(x) || !(x < previous)) throw new Error("The ppm axis is not strictly decreasing.");
    previous = x;
    const y = real[i];
    minimum = Math.min(y, minimum);
    maximum = Math.max(y, maximum);
    prefix[i + 1] = prefix[i] + y;
    absolute += Math.abs(y);
  }
  if (!Number.isFinite(absolute) || !Number.isFinite(grid.step * absolute)) throw new Error("Intensity range exceeds numerical limits.");
  const floor = Math.max(2 ** -1022, 64 * Number.EPSILON * grid.step * absolute);
  const height = (maximum - minimum) || 1;
  return {
    prefix, floor,
    full: { xMin: ppm(grid, grid.size - 1), xMax: grid.offset, yMin: minimum - height * 0.06, yMax: maximum + height * 0.09 },
  };
}

export function envelope(grid: Grid, y: Float64Array, xMin: number, xMax: number, pixels: number) {
  if (xMax < ppm(grid, grid.size - 1) || xMin > grid.offset) return [];
  const first = Math.max(0, Math.floor((grid.offset - xMax) / grid.step));
  const last = Math.min(grid.size - 1, Math.ceil((grid.offset - xMin) / grid.step));
  const block = Math.max(1, Math.ceil((last - first + 1) / Math.max(1, pixels)));
  const indices = [first];
  for (let start = first; start <= last; start += block) {
    let low = start;
    let high = start;
    for (let i = start + 1; i <= Math.min(last, start + block - 1); i++) {
      if (y[i] < y[low]) low = i;
      if (y[i] > y[high]) high = i;
    }
    for (const index of [Math.min(low, high), Math.max(low, high)]) {
      if (index !== indices.at(-1)) indices.push(index);
    }
  }
  if (indices.at(-1) !== last) indices.push(last);
  return indices;
}

export function nearestExtremum(grid: Grid, y: Float64Array, x: number, radius: number) {
  if (!Number.isFinite(x) || !(radius > 0) || !Number.isFinite(radius) ||
      x < ppm(grid, grid.size - 1) || x > grid.offset) throw new Error("Choose a position on the measured spectrum and a positive radius.");
  let best = -1;
  let distance = Infinity;
  const from = Math.max(1, Math.floor((grid.offset - x - radius) / grid.step));
  const to = Math.min(grid.size - 2, Math.ceil((grid.offset - x + radius) / grid.step));
  for (let i = from; i <= to; i++) {
    const a = y[i - 1], b = y[i], c = y[i + 1];
    if (!((b >= a && b > c) || (b > a && b >= c) || (b <= a && b < c) || (b < a && b <= c))) continue;
    const candidate = Math.abs(ppm(grid, i) - x);
    if (candidate <= radius && (candidate < distance || (candidate === distance && Math.abs(b) > Math.abs(y[best])))) {
      best = i;
      distance = candidate;
    }
  }
  if (best < 0) throw new Error("No local extremum in that search window.");
  return best;
}

export function rectangleMaxima(grid: Grid, y: Float64Array, view: View) {
  const result: number[] = [];
  let i = Math.max(1, Math.floor((grid.offset - view.xMax) / grid.step));
  const last = Math.min(y.length - 2, Math.ceil((grid.offset - view.xMin) / grid.step));
  if (i > last) return result;
  // A visible plateau midpoint can have its rising edge just outside the rectangle.
  while (i > 1 && y[i] === y[i - 1]) i--;
  while (i <= last) {
    const start = i;
    if (y[start] > y[start - 1]) {
      while (i + 1 < y.length && y[i] === y[i + 1]) i++;
      const middle = Math.floor((start + i) / 2);
      const x = ppm(grid, middle), value = y[middle];
      if (i + 1 < y.length && value > y[i + 1] && x >= view.xMin && x <= view.xMax &&
          value >= view.yMin && value <= view.yMax) result.push(middle);
    }
    i++;
  }
  return result;
}
