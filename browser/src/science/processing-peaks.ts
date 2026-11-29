import { checkpoint, CHUNK } from './processing-numeric';

const BLOCK = 512;

export async function phasePeaks(magnitude: Float64Array, threshold: number, signal?: AbortSignal) {
  // Detect plateau midpoints. Resolve distance conflicts by magnitude before
  // measuring prominence, as in the reference peak finder.
  const size = magnitude.length;
  const locations = new Uint32Array(size >>> 1);
  let count = 0;
  let sinceYield = 0;
  for (let index = 1; index + 1 < size; index++) {
    if (++sinceYield === CHUNK) {
      sinceYield = 0;
      await checkpoint(signal);
    }
    if (magnitude[index] <= magnitude[index - 1]) continue;
    let end = index;
    while (end + 1 < size && magnitude[end + 1] === magnitude[index]) {
      end++;
      if (++sinceYield === CHUNK) {
        sinceYield = 0;
        await checkpoint(signal);
      }
    }
    if (end + 1 < size && magnitude[end + 1] < magnitude[index]) {
      locations[count++] = Math.floor((index + end) / 2);
    }
    index = end;
  }
  const candidates = locations.subarray(0, count);
  candidates.sort((a, b) => magnitude[b] - magnitude[a] || b - a);
  await checkpoint(signal);

  const distance = Math.max(2, Math.floor(size / 2048));
  const taken = new Uint8Array(size);
  const retained = [];
  for (let i = 0; i < candidates.length; i++) {
    if (i && i % CHUNK === 0) await checkpoint(signal);
    const index = candidates[i];
    if (taken[index]) continue;
    taken.fill(1, Math.max(0, index - distance + 1), Math.min(size, index + distance));
    retained.push(index);
  }

  const maxima = new Float64Array(Math.ceil(size / BLOCK)).fill(-Infinity);
  const minima = new Float64Array(maxima.length).fill(Infinity);
  for (let i = 0; i < size; i++) {
    if (i && i % CHUNK === 0) await checkpoint(signal);
    const block = Math.floor(i / BLOCK);
    maxima[block] = Math.max(maxima[block], magnitude[i]);
    minima[block] = Math.min(minima[block], magnitude[i]);
  }

  function limitAndBase(peak: number, direction: number) {
    let minimum = magnitude[peak];
    let index = peak + direction;
    while (index >= 0 && index < size && magnitude[index] <= magnitude[peak]) {
      const block = Math.floor(index / BLOCK);
      const edge = direction > 0 ? block * BLOCK : Math.min(size, (block + 1) * BLOCK) - 1;
      if (index === edge && maxima[block] <= magnitude[peak]) {
        minimum = Math.min(minimum, minima[block]);
        index = direction > 0 ? (block + 1) * BLOCK : block * BLOCK - 1;
      } else {
        minimum = Math.min(minimum, magnitude[index]);
        index += direction;
      }
    }
    return { minimum, index };
  }

  function crossing(peak: number, limit: number, level: number, direction: number): number {
    // Exclude the higher neighbor or the domain edge from the prominence interval.
    let index = peak;
    while (index + direction !== limit && magnitude[index] > level) {
      const next = index + direction;
      const block = Math.floor(next / BLOCK);
      const start = block * BLOCK;
      const end = Math.min(size, start + BLOCK) - 1;
      const edge = direction > 0 ? end : start;
      if (next === (direction > 0 ? start : end) && direction * (limit - edge) > 0 &&
          minima[block] > level) {
        index = edge;
      } else {
        index = next;
      }
    }
    if (magnitude[index] >= level) return index;
    const previous = index - direction;
    return index - direction * (level - magnitude[index]) / (magnitude[previous] - magnitude[index]);
  }

  const found = [];
  let broad = false;
  for (let i = 0; i < retained.length; i++) {
    if (i && i % 32 === 0) await checkpoint(signal);
    const peak = retained[i];
    const left = limitAndBase(peak, -1);
    const right = limitAndBase(peak, 1);
    const prominence = magnitude[peak] - Math.max(left.minimum, right.minimum);
    if (prominence < threshold) continue;
    found.push(peak);
    const level = magnitude[peak] - .5 * prominence;
    if (crossing(peak, right.index, level, 1) - crossing(peak, left.index, level, -1) > size * .008) {
      broad = true;
    }
  }
  return { found, broad };
}
