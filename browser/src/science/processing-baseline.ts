import type { ProcessingGrid } from './processing';
import { checkpoint, CHUNK, median, MIN_NORMAL } from './processing-numeric';

interface Range {
  left: number;
  right: number;
}

function nearestBin(value: number): number {
  const floor = Math.floor(value);
  const fraction = value - floor;
  return fraction < .5 || (fraction === .5 && floor % 2 === 0) ? floor : floor + 1;
}

export async function baseline(
  grid: ProcessingGrid, real: Float64Array, anchors: readonly Range[], excluded: readonly Range[],
  peakBins: readonly number[], mode: 'constant' | 'linear', signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const { offset, step, size } = grid;
  const last = offset - (size - 1) * step;
  if ((mode !== 'constant' && mode !== 'linear') || size !== real.length || size < 5 ||
      !Number.isFinite(offset) || !Number.isFinite(last) || !Number.isFinite(step) || step <= 0) {
    throw new Error('Baseline requires a finite uniform grid and a supported mode');
  }
  if (anchors.length > 64 || anchors.length < (mode === 'linear' ? 2 : 1)) {
    throw new Error('Choose at least two separated anchors for Linear, one for Constant (max 64)');
  }
  if (peakBins.some(index => !Number.isInteger(index) || index < 0 || index >= size)) {
    throw new Error('Invalid baseline peak index');
  }
  const ranges: Range[] = [];
  for (const anchor of anchors) {
    if (!Number.isFinite(anchor.left) || !Number.isFinite(anchor.right)) {
      throw new Error('Anchor bounds must be finite');
    }
    const high = Math.min(offset, Math.max(anchor.left, anchor.right));
    const low = Math.max(last, Math.min(anchor.left, anchor.right));
    const left = nearestBin((offset - high) / step);
    const right = nearestBin((offset - low) / step);
    if (left < 0 || right > size - 1 || right - left < 5) {
      throw new Error('Each anchor must overlap at least five measured bins');
    }
    if (ranges.some(previous => left < previous.right && right > previous.left)) {
      throw new Error('Anchor ranges must not overlap after grid snapping');
    }
    ranges.push({ left, right });
  }

  const exclusions: Range[] = [];
  for (const range of [...excluded].sort((a, b) => a.left - b.left)) {
    if (!Number.isInteger(range.left) || !Number.isInteger(range.right) ||
        range.left < 0 || range.right > size - 1 || range.right <= range.left) {
      throw new Error('Invalid baseline exclusion range');
    }
    const previous = exclusions.at(-1);
    if (previous && range.left <= previous.right) previous.right = Math.max(previous.right, range.right);
    else exclusions.push({ ...range });
  }

  let minimum = Number.POSITIVE_INFINITY;
  let maximum = Number.NEGATIVE_INFINITY;
  let previousPpm = Number.POSITIVE_INFINITY;
  for (let index = 0; index < size; index++) {
    if (index && index % CHUNK === 0) await checkpoint(signal);
    const ppm = offset - index * step;
    if (ppm >= previousPpm || !Number.isFinite(real[index])) {
      throw new Error('Baseline requires a finite uniform grid and real data');
    }
    previousPpm = ppm;
    minimum = Math.min(minimum, real[index]);
    maximum = Math.max(maximum, real[index]);
  }

  const samples = [];
  for (const { left, right } of ranges) {
    const indices = new Uint32Array(right - left);
    let count = 0;
    let exclusion = 0;
    for (let index = left; index < right; index++) {
      if (index > left && (index - left) % CHUNK === 0) await checkpoint(signal);
      while (exclusion < exclusions.length && exclusions[exclusion].right <= index) exclusion++;
      if (exclusion === exclusions.length || exclusions[exclusion].left > index) indices[count++] = index;
    }
    if (count < 5) throw new Error('Anchor has fewer than five bins after integral exclusions');
    const ordered = indices.subarray(0, count);
    const center = (ordered[Math.floor((count - 1) / 2)] + ordered[Math.floor(count / 2)]) / 2;
    await checkpoint(signal);
    const values = Float64Array.from(ordered, index => real[index]);
    samples.push({ indices: ordered, ppm: offset - center * step, level: median(values) });
  }
  const centers = Float64Array.from(samples, sample => sample.ppm);
  const origin = median(centers);
  const coverage = centers[centers.length - 1] - centers[0];
  let slope = 0;
  if (mode === 'linear') {
    const minimumGap = Math.max(8 * step, (offset - last) * .001);
    if (coverage < minimumGap) throw new Error('Linear anchors are too close; select separated quiet regions');
    const slopes = [];
    for (let i = 0; i < samples.length; i++) {
      for (let j = i + 1; j < samples.length; j++) {
        const gap = samples[j].ppm - samples[i].ppm;
        if (Math.abs(gap) >= minimumGap) slopes.push((samples[j].level - samples[i].level) / gap);
      }
    }
    slope = median(Float64Array.from(slopes));
  }
  const intercept = median(Float64Array.from(samples, sample => sample.level - slope * (sample.ppm - origin)));
  if (![intercept, slope, origin].every(Number.isFinite)) {
    throw new Error('Baseline coefficients exceed floating-point limits');
  }

  const warnings = [];
  if (ranges.some(range => (range.right - range.left) * step > .25 * (offset - last))) {
    warnings.push('An anchor spans more than 25% of the measured range; signals may be subtracted.');
  }
  if (ranges.some(range => peakBins.some(index => index >= range.left && index < range.right))) {
    warnings.push('Anchor bounds contain a recorded peak; verify exclusions and choose quiet ranges.');
  }
  const fit = new Float64Array(size);
  const corrected = new Float64Array(size);
  for (let index = 0; index < size; index++) {
    if (index && index % CHUNK === 0) await checkpoint(signal);
    const ppm = offset - index * step;
    fit[index] = intercept + slope * (ppm - origin);
    corrected[index] = real[index] - fit[index];
    if (!Number.isFinite(corrected[index])) throw new Error('Baseline correction exceeds floating-point limits');
  }
  const scale = Math.max(maximum - minimum, MIN_NORMAL);
  for (const { indices } of samples) {
    const residual = new Float64Array(indices.length);
    const differences = new Float64Array(indices.length - 1);
    let count = 0;
    for (let i = 0; i < indices.length; i++) {
      if (i && i % CHUNK === 0) await checkpoint(signal);
      residual[i] = corrected[indices[i]];
      if (i && indices[i] === indices[i - 1] + 1) {
        differences[count++] = Math.abs(residual[i] - residual[i - 1]);
      }
    }
    await checkpoint(signal);
    const noise = count ? median(differences.subarray(0, count)) : 0;
    const center = median(residual);
    for (let i = 0; i < residual.length; i++) residual[i] = Math.abs(residual[i] - center);
    if (Math.max(Math.abs(center), median(residual)) > Math.max(8 * noise, .005 * scale)) {
      warnings.push('Anchors disagree or contain curvature; selected signals may be subtracted.');
      break;
    }
  }
  if (mode === 'linear' && Math.max(offset - centers.at(-1)!, centers[0] - last) > 5 * coverage) {
    warnings.push('Large extrapolation beyond anchor centers; review the entire spectrum.');
  }
  await checkpoint(signal);
  return { real: corrected, fit, warnings };
}
