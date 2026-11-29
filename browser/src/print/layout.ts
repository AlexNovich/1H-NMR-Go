export type Point = readonly [number, number];

export function ppmTicks(low: number, high: number): { major: number[]; minor: number[]; step: number } {
  const span = high - low;
  const target = span / 8;
  const power = 10 ** Math.floor(Math.log10(target));
  const step = span >= 6 && span <= 18 ? 1 :
    ([1, 2, 2.5, 5, 10].find(scale => scale * power >= target) ?? 10) * power;
  const minorStep = step / 5;
  const ticks = { major: [] as number[], minor: [] as number[], step };
  const first = Math.ceil(low / minorStep - 1e-9);
  const last = Math.floor(high / minorStep + 1e-9);
  if (!Number.isFinite(minorStep) || minorStep <= 0 ||
      !Number.isSafeInteger(first) || !Number.isSafeInteger(last)) {
    throw new Error("The ppm span cannot be labelled accurately. Zoom out before printing.");
  }
  for (let index = first; index <= last; index++) {
    ticks[index % 5 === 0 ? "major" : "minor"].push(index * minorStep);
  }
  return ticks;
}

export function formatTick(value: number, step: number): string {
  if (Math.abs(value) < step * 1e-8) value = 0;
  let decimals = 0;
  for (; decimals < 12; decimals++) {
    const scaled = step * 10 ** decimals;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-7 && scaled > 0.5) break;
  }
  const formatted = step < 1e-6 || Math.abs(value) >= 1e6
    ? Number(value.toPrecision(Math.min(16, Math.max(5, Math.ceil(Math.log10(Math.max(Math.abs(value), step) / step)) + 2)))).toString()
    : value.toFixed(decimals);
  return formatted.replaceAll("-", "−");
}

// Pool adjacent violators after subtracting the minimum spacing from each anchor.
export function spread(anchors: number[], left: number, right: number, spacing: number): number[] {
  const blocks: { sum: number; size: number }[] = [];
  for (const [index, anchor] of anchors.entries()) {
    blocks.push({ sum: anchor - index * spacing, size: 1 });
    while (blocks.length > 1) {
      const top = blocks[blocks.length - 1]!;
      const previous = blocks[blocks.length - 2]!;
      if (previous.sum / previous.size <= top.sum / top.size) break;
      previous.sum += top.sum;
      previous.size += top.size;
      blocks.pop();
    }
  }
  const high = Math.max(left, right - (anchors.length - 1) * spacing);
  const offsets = blocks.flatMap(({ sum, size }) => Array<number>(size).fill(Math.min(high, Math.max(left, sum / size))));
  return offsets.map((value, index) => value + index * spacing);
}

function overlaps(a: number, b: number, c: number, d: number): boolean {
  return Math.max(Math.min(a, b), Math.min(c, d)) <= Math.min(Math.max(a, b), Math.max(c, d)) + 1e-7;
}

export function routeLevels(anchors: number[], centers: number[]): number[] {
  const levels = anchors.map(() => 0);
  const indices = anchors.map((_, index) => index);
  for (const direction of [1, -1]) {
    const prior: number[] = [];
    for (const index of direction === 1 ? indices : [...indices].reverse()) {
      const start = anchors[index]!;
      const end = centers[index]!;
      if ((end - start) * direction <= 1e-7) continue;
      for (const previous of prior) {
        if (overlaps(start, end, anchors[previous]!, centers[previous]!)) {
          levels[index] = Math.max(levels[index]!, levels[previous]! + 1);
        }
      }
      prior.push(index);
    }
  }
  return levels;
}

export function validateRoutes(routes: Point[][]): void {
  for (const [index, route] of routes.entries()) {
    for (let step = 1; step < route.length; step++) {
      const [a, b] = [route[step - 1]!, route[step]!];
      for (const other of routes.slice(0, index)) {
        for (let second = 1; second < other.length; second++) {
          const [c, d] = [other[second - 1]!, other[second]!];
          if (overlaps(a[0], b[0], c[0], d[0]) && overlaps(a[1], b[1], c[1], d[1])) {
            throw new Error("Integral leaders collide. Adjust overlapping ranges or zoom before printing.");
          }
        }
      }
    }
  }
}
