import { checkComplex, checkpoint, CHUNK, finitePair, median, MIN_NORMAL, TO_RADIANS } from './processing-numeric';
import { phasePeaks } from './processing-peaks';
import { optimizePhase, type Vertex } from './processing-simplex';

export async function autoPhase(real: Float64Array, imaginary: Float64Array, signal?: AbortSignal) {
  signal?.throwIfAborted();
  finitePair(real, imaginary, 16);
  const size = real.length;
  const magnitude = new Float64Array(size);
  let scale = 0;
  for (let i = 0; i < size; i++) {
    if (i && i % CHUNK === 0) await checkpoint(signal);
    checkComplex(real[i], imaginary[i]);
    magnitude[i] = Math.hypot(real[i], imaginary[i]);
    scale = Math.max(scale, magnitude[i]);
  }
  if (scale <= MIN_NORMAL) throw new Error('No signal for automatic phase');
  if (!Number.isFinite(scale)) throw new Error('Signal magnitude exceeds floating-point limits');
  const differences = new Float64Array(size - 1);
  for (let i = 0; i < size; i++) {
    if (i && i % CHUNK === 0) await checkpoint(signal);
    magnitude[i] /= scale;
    if (i) {
      differences[i - 1] = Math.hypot(
        real[i] / scale - real[i - 1] / scale, imaginary[i] / scale - imaginary[i - 1] / scale,
      );
    }
  }
  await checkpoint(signal);
  const noise = median(differences) / .954;

  const indices = [];
  const block = Math.max(8, Math.ceil(size / 1024));
  for (let start = 0; start < size; start += block) {
    let strongest = start;
    for (let i = start + 1; i < Math.min(size, start + block); i++) {
      if (magnitude[i] > magnitude[strongest]) strongest = i;
    }
    const first = Math.max(0, strongest - 4, (indices.at(-1) ?? -1) + 1);
    const last = Math.min(size - 1, strongest + 3);
    for (let i = first; i <= last; i++) indices.push(i);
  }

  const sampled = indices.map(index => ({
    index, x: index / size - .5, real: real[index] / scale, imaginary: imaginary[index] / scale,
    weight: magnitude[index] < noise * 6 ? 0 : 1 / Math.max(magnitude[index], noise * 6, .01),
  }));
  if (sampled.filter(point => point.weight > 0).length < 8) {
    return {
      p0: 0, p1: 0, pivot: .5, confident: false,
      reason: 'Low confidence: insufficient signal above noise. Use manual controls.',
    };
  }
  const stepWeights = sampled.slice(1).map((point, i) => point.index === sampled[i].index + 1 ?
    Math.sqrt(point.weight * sampled[i].weight) : 0);
  const penaltyScale = Math.max(sampled.reduce((sum, point) => sum +
    (point.weight * magnitude[point.index]) ** 2, 0), 1e-30);

  function score(p0: number, p1: number): number {
    let previous = 0;
    let total = 0;
    let weightedLog = 0;
    let penalty = 0;
    for (let i = 0; i < sampled.length; i++) {
      const point = sampled[i];
      const angle = (p0 + p1 * point.x) * TO_RADIANS;
      const value = point.real * Math.cos(angle) - point.imaginary * Math.sin(angle);
      if (i && stepWeights[i - 1]) {
        const derivative = Math.abs(value - previous) * stepWeights[i - 1];
        total += derivative;
        if (derivative > 0) weightedLog += derivative * Math.log(derivative);
      }
      if (value < 0) penalty += (value * point.weight) ** 2;
      previous = value;
    }
    return total <= 1e-30 ? 1e6 : Math.log(total) - weightedLog / total + 1000 * penalty / penaltyScale;
  }

  const seeds: Vertex[] = [];
  for (let p0 = -180; p0 < 180; p0 += 45) {
    for (let p1 = -360; p1 <= 360; p1 += 90) seeds.push({ p0, p1, score: score(p0, p1) });
    await checkpoint(signal);
  }
  seeds.sort((a, b) => a.score - b.score);
  const solutions = [];
  for (const seed of seeds.slice(0, 5)) solutions.push(await optimizePhase(seed, score, signal));
  const best = solutions.reduce((a, b) => b.score < a.score ? b : a);
  const p0 = ((best.p0 + 180) % 360 + 360) % 360 - 180;
  const p1 = best.p1;
  const pivot = .5;

  const corrected = (i: number) => {
    const angle = (p0 + p1 * (i / size - pivot)) * TO_RADIANS;
    return real[i] / scale * Math.cos(angle) - imaginary[i] / scale * Math.sin(angle);
  };
  let energy = 0;
  let negativeEnergy = 0;
  for (let i = 0; i < size; i++) {
    if (i && i % CHUNK === 0) await checkpoint(signal);
    const value = corrected(i);
    energy += value ** 2;
    if (value < 0) negativeEnergy += value ** 2;
  }
  const { found, broad } = await phasePeaks(magnitude, Math.max(10 * noise, .01), signal);
  const spread = found.length ? (Math.max(...found) - Math.min(...found)) / size : 0;
  const heights = found.map(i => magnitude[i]);
  const dominant = heights.length > 1 && Math.max(...heights) > 10 * Math.min(...heights);
  const confident = best.converged && found.length >= 3 && spread > .25 &&
    negativeEnergy / Math.max(energy, 1e-30) < .02 && noise < .02 && Math.abs(p1) < 355 &&
    !broad && !dominant && Math.abs(best.p0) < 535 && found.every(i => corrected(i) >= .95 * magnitude[i]);
  return {
    p0, p1, pivot, confident,
    reason: confident ? 'Review every signal before Apply; confidence is heuristic.' :
      'Low confidence: broad/dominant/sparse/noisy, negative signals, bounds or ambiguous phase. Use manual controls.',
  };
}
