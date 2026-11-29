import type { Point } from "./layout";

const BUCKET_PT = 72 / 600;

type TraceInput = {
  offset: number;
  step: number;
  real: Float64Array;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  x: (ppm: number) => number;
  y: (value: number) => number;
  plotLeft: number;
};

function segmentRange(a: number, b: number, low: number, high: number): Point | undefined {
  if (a === b) return a >= low && a <= high ? [0, 1] : undefined;
  if (Math.max(a, b) < low || Math.min(a, b) > high) return undefined;
  const difference = b - a;
  const fraction = (value: number) => Number.isFinite(difference)
    ? (value - a) / difference
    : (value / 2 - a / 2) / (b / 2 - a / 2);
  const first = a >= low && a <= high ? 0 : fraction(b > a ? low : high);
  const last = b >= low && b <= high ? 1 : fraction(b > a ? high : low);
  return [first, last];
}

function interpolate(a: number, b: number, fraction: number): number {
  return fraction === 0 ? a : fraction === 1 ? b : a * (1 - fraction) + b * fraction;
}

export function number(value: number): string {
  return Number(value.toFixed(5)).toString();
}

export function tracePath(input: TraceInput): { path: string; upperClips: number[] } {
  const { offset, step, real, xMin, xMax, yMin, yMax, x, y, plotLeft } = input;
  const start = (xMin - offset) / step;
  const end = (xMax - offset) / step;
  const low = Math.max(0, Math.min(start, end));
  const high = Math.min(real.length - 1, Math.max(start, end));
  if (low >= high) return { path: "", upperClips: [] };

  function sample(index: number): Point {
    const lower = Math.floor(index);
    const upper = Math.ceil(index);
    const value = interpolate(real[lower]!, real[upper]!, index - lower);
    if (!Number.isFinite(value)) throw new Error("The visible spectrum contains nonfinite values.");
    return [x(offset + index * step), value];
  }

  const path: string[] = [];
  const upperClips: number[] = [];
  let bucket: Point[] = [];
  let bucketId = -1;
  let position: Point | undefined;
  let clipped: Point | undefined;
  let clipBucket = -1;

  function output(point: Point): void {
    if (point[0] === position?.[0] && point[1] === position[1]) return;
    path.push(position ? "L" : "M", number(point[0]), " ", number(y(point[1])));
    position = point;
  }

  function flush(): void {
    if (bucket.length) {
      for (const point of [...new Set(bucket)].sort((a, b) => step > 0 ? b[0] - a[0] : a[0] - b[0])) {
        output(point);
      }
    }
    bucket = [];
    bucketId = -1;
  }

  function add(point: Point): void {
    const id = Math.floor((point[0] - plotLeft) / BUCKET_PT);
    if (id !== bucketId) flush();
    bucketId = id;
    if (!bucket.length) {
      // First, minimum, maximum, last. Keep each in input order when flushing.
      bucket = [point, point, point, point];
    } else {
      if (point[1] < bucket[1]![1]) bucket[1] = point;
      if (point[1] > bucket[2]![1]) bucket[2] = point;
      bucket[3] = point;
    }
  }

  function detectUpper(point: Point): void {
    if (point[1] > yMax) {
      if (!clipped || point[1] > clipped[1]) clipped = point;
    } else if (clipped) {
      const id = Math.floor((clipped[0] - plotLeft) / 6);
      if (id !== clipBucket) upperClips.push(clipped[0]);
      clipBucket = id;
      clipped = undefined;
    }
  }

  let prior = sample(low);
  detectUpper(prior);
  for (let index = Math.floor(low) + 1; ; index++) {
    const last = index >= high;
    const next = sample(last ? high : index);
    detectUpper(next);
    const range = segmentRange(prior[1], next[1], yMin, yMax);
    if (range) {
      const [first, end] = range;
      if (first > 0) {
        flush();
        position = undefined;
      }
      add([interpolate(prior[0], next[0], first), first === 0 ? prior[1] : next[1] > prior[1] ? yMin : yMax]);
      add([interpolate(prior[0], next[0], end), end === 1 ? next[1] : next[1] > prior[1] ? yMax : yMin]);
      if (end < 1) {
        flush();
        position = undefined;
      }
    } else {
      flush();
      position = undefined;
    }
    if (last) break;
    prior = next;
  }
  flush();
  detectUpper([0, yMax]);
  return { path: path.join(""), upperClips };
}
