export const TO_RADIANS = Math.PI / 180;
export const MIN_NORMAL = 2 ** -1022;
export const CHUNK = 65_536;

export async function checkpoint(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (signal) await new Promise<void>(resolve => setTimeout(resolve, 0));
  signal?.throwIfAborted();
}

export function median(values: Float64Array): number {
  values.sort();
  const mid = values.length >>> 1;
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

export function finitePair(real: Float64Array, imaginary: Float64Array, minimum: number): void {
  if (real.length !== imaginary.length || real.length < minimum) {
    throw new Error('Complex data must contain matching real and imaginary samples');
  }
}

export function checkComplex(real: number, imaginary: number): void {
  if (!Number.isFinite(real) || !Number.isFinite(imaginary)) {
    throw new Error('Complex data contains nonfinite values');
  }
}
