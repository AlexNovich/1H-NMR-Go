import { autoPhase } from './processing-auto';
import { baseline } from './processing-baseline';
import { checkComplex, checkpoint, CHUNK, finitePair, TO_RADIANS } from './processing-numeric';

export { autoPhase, baseline };

export interface ProcessingGrid {
  offset: number;
  step: number;
  size: number;
}

export const MAX_SI = 2 ** 22;

function roundedSize(points: number): number {
  return Math.max(2, 2 ** Math.ceil(Math.log2(points)));
}

export function siChoices(points: number): number[] {
  if (!Number.isInteger(points) || points < 1 || points > MAX_SI) return [];
  const size = roundedSize(points);
  return [size, size * 2, size * 4].filter(value => value <= MAX_SI);
}

export function automaticSi(points: number): number {
  if (!siChoices(points).length) throw new Error('Unsupported zero-fill size');
  return Math.min(MAX_SI, roundedSize(points * 2));
}

interface FidRecipe {
  si: number;
  lb: number;
  knownPhase?: [number, number];
}

export async function processFid(
  real: Float64Array, imaginary: Float64Array, acqus: Record<string, unknown>,
  recipe: FidRecipe, signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  finitePair(real, imaginary, 1);
  const { si, lb, knownPhase } = recipe;
  if (!Number.isInteger(si) || si < Math.max(2, real.length) || si > MAX_SI || (si & (si - 1))) {
    throw new Error('Unsupported zero-fill size');
  }
  if (!Number.isFinite(lb) || lb < 0 || lb > 100) throw new Error('Invalid line broadening');
  if (knownPhase && (knownPhase.length !== 2 || !knownPhase.every(Number.isFinite))) {
    throw new Error('Invalid known operator phase');
  }
  const { SW_h: sw, BF1: frequency, O1: carrier, GRPDLY: delay } = acqus;
  if (typeof sw !== 'number' || !Number.isFinite(sw) || sw <= 0 ||
      typeof frequency !== 'number' || !Number.isFinite(frequency) || frequency <= 0 ||
      typeof carrier !== 'number' || !Number.isFinite(carrier)) {
    throw new Error('Invalid acquisition axis');
  }
  if (typeof delay !== 'number' || !Number.isFinite(delay) || delay < 0 || delay >= real.length) {
    throw new Error('Unverified digital filter delay');
  }
  const step = sw / frequency / si;
  const offset = carrier / frequency + sw / 2 / frequency;
  if (!Number.isFinite(step) || !Number.isFinite(offset) || step <= 0) {
    throw new Error('Invalid acquisition axis');
  }
  // Store the windowed samples in bit-reversed order for the in-place FFT.
  const outputReal = new Float64Array(si);
  const outputImaginary = new Float64Array(si);
  let reversed = 0;
  for (let index = 0; index < real.length; index++) {
    if (index && index % CHUNK === 0) await checkpoint(signal);
    checkComplex(real[index], imaginary[index]);
    const weight = Math.exp(-Math.PI * lb * index / sw);
    outputReal[reversed] = real[index] * weight;
    outputImaginary[reversed] = imaginary[index] * weight;
    let bit = si >>> 1;
    while (bit && (reversed & bit)) {
      reversed ^= bit;
      bit >>>= 1;
    }
    reversed ^= bit;
  }

  let butterflies = 0;
  for (let width = 2; width <= si; width *= 2) {
    const half = width / 2;
    const angle = 2 * Math.PI / width;
    const stepCos = Math.cos(angle);
    const stepSin = Math.sin(angle);
    for (let start = 0; start < si; start += width) {
      let cosine = 1;
      let sine = 0;
      for (let index = 0; index < half; index++) {
        if (++butterflies % CHUNK === 0) await checkpoint(signal);
        // Periodic direct evaluation limits twiddle recurrence error.
        if (index % 128 === 0) {
          cosine = Math.cos(angle * index);
          sine = Math.sin(angle * index);
        }
        const first = start + index;
        const second = first + half;
        const a = outputReal[second] * cosine - outputImaginary[second] * sine;
        const b = outputReal[second] * sine + outputImaginary[second] * cosine;
        outputReal[second] = outputReal[first] - a;
        outputImaginary[second] = outputImaginary[first] - b;
        outputReal[first] += a;
        outputImaginary[first] += b;
        const nextCos = cosine * stepCos - sine * stepSin;
        sine = sine * stepCos + cosine * stepSin;
        cosine = nextCos;
      }
    }
  }
  let previousPpm = Number.POSITIVE_INFINITY;
  for (let index = 0; index < si; index++) {
    if (index && index % CHUNK === 0) await checkpoint(signal);
    const ppm = offset - index * step;
    if (!Number.isFinite(ppm) || ppm >= previousPpm) throw new Error('Invalid acquisition axis');
    previousPpm = ppm;

    if (index < si / 2) {
      const other = index + si / 2;
      const a = outputReal[index];
      const b = outputImaginary[index];
      outputReal[index] = outputReal[other];
      outputImaginary[index] = outputImaginary[other];
      outputReal[other] = a;
      outputImaginary[other] = b;
    }
    let angle = 2 * Math.PI * delay * index / si;
    if (knownPhase) angle += (knownPhase[0] + knownPhase[1] * index / si) * TO_RADIANS;
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    const a = outputReal[index] / si;
    const b = -outputImaginary[index] / si;
    outputReal[index] = a * cosine - b * sine;
    outputImaginary[index] = a * sine + b * cosine;
    checkComplex(outputReal[index], outputImaginary[index]);
  }
  return { grid: { offset, step, size: si }, real: outputReal, imaginary: outputImaginary };
}

export async function phase(
  real: Float64Array, imaginary: Float64Array, p0: number, p1: number, pivot: number,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  finitePair(real, imaginary, 2);
  if (![p0, p1, pivot].every(Number.isFinite) || Math.abs(p0) > 720 ||
      Math.abs(p1) > 1440 || pivot < 0 || pivot > 1) {
    throw new Error('Phase outside supported bounds');
  }
  const resultReal = new Float64Array(real.length);
  const resultImaginary = new Float64Array(real.length);
  for (let k = 0; k < real.length; k++) {
    if (k && k % CHUNK === 0) await checkpoint(signal);
    checkComplex(real[k], imaginary[k]);
    const angle = (p0 + p1 * (k / real.length - pivot)) * TO_RADIANS;
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    resultReal[k] = real[k] * cosine - imaginary[k] * sine;
    resultImaginary[k] = real[k] * sine + imaginary[k] * cosine;
    checkComplex(resultReal[k], resultImaginary[k]);
  }
  return { real: resultReal, imaginary: resultImaginary };
}
