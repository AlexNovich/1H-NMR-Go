import type { Entry } from './archive';
import { choice, number } from './status';
import { fail, type Grid, type Params } from './types';

const pointLimit = 2 ** 22;
export interface Layout { points: number; width: number; littleEndian: boolean; }
export interface ProcessedLayout { layout: Layout; grid: Grid; exponent: number; }

function layout(points: number, dtype: number, order: number): Layout {
  if (points < 2 || points > pointLimit) fail('point_count_limit');
  return { points, width: dtype === 0 ? 4 : 8, littleEndian: order === 0 };
}

export function rawLayout(a: Params): Layout {
  choice(a, 'AQ_mod', [3]);
  const points = number(a, 'TD', true, true);
  if (points % 2) fail('unpaired_fid_values');
  const delay = number(a, 'GRPDLY');
  if (delay < 0 || delay >= points / 2) fail('unverified_digital_filter_delay');
  number(a, 'BF1', false, true);
  number(a, 'O1');
  const nc = number(a, 'NC', true);
  if (nc < -128 || nc > 128) fail('unsupported_acquisition_scale');
  if (Object.hasOwn(a, 'PKNL') && a.PKNL !== true && a.PKNL !== 'yes') fail('unsupported_pknl');
  return layout(points, choice(a, 'DTYPA', [0, 2]), choice(a, 'BYTORDA', [0, 1]));
}

export function validateGrid({ offset, step, size }: Grid): void {
  if (!Number.isFinite(step) || step <= 0 || !Number.isFinite(offset) || !Number.isFinite(offset - step * (size - 1))) {
    fail('invalid_ppm_grid');
  }
  let previous = offset;
  for (let index = 1; index < size; index++) {
    const current = offset - index * step;
    if (!(current < previous)) fail('invalid_ppm_grid');
    previous = current;
  }
}

export function processedLayout(p: Params): ProcessedLayout {
  choice(p, 'PPARMOD', [0]);
  choice(p, 'FT_mod', [6]);
  const size = number(p, 'SI', true, true);
  const format = layout(size, choice(p, 'DTYPP', [0, 2]), choice(p, 'BYTORDP', [0, 1]));
  const exponent = number(p, 'NC_proc', true);
  if (exponent < -128 || exponent > 128) fail('processed_scale_limit');
  if (number(p, 'STSR', true) !== 0 || ![0, size].includes(number(p, 'STSI', true))) fail('unsupported_processed_window');
  const xdim = number(p, 'XDIM', true);
  if (xdim < 0 || xdim > size || (xdim !== 0 && size % xdim !== 0)) fail('unsupported_processed_layout');
  const offset = number(p, 'OFFSET');
  const step = number(p, 'SW_p', false, true) / number(p, 'SF', false, true) / size;
  const grid = { offset, step, size };
  validateGrid(grid);
  return { layout: format, grid, exponent };
}

export async function checked(
  entry: Entry | undefined, format: Layout, load: boolean, signal?: AbortSignal,
): Promise<DataView | undefined> {
  if (!entry) fail('missing_binary');
  const length = format.points * format.width;
  if (entry.size !== length && entry.size !== Math.ceil(length / 1024) * 1024) fail('binary_size_mismatch');
  if (!load && entry.size === length) return undefined;
  const bytes = await entry.read(signal);
  if (bytes.subarray(length).some(value => value !== 0)) fail('nonzero_binary_padding');
  return new DataView(bytes.buffer, bytes.byteOffset, length);
}

export function scalar(data: DataView, format: Layout, index: number): number {
  return format.width === 4 ? data.getInt32(index * 4, format.littleEndian) :
    data.getFloat64(index * 8, format.littleEndian);
}

export async function plane(
  entry: Entry | undefined, format: Layout, exponent: number, signal?: AbortSignal,
): Promise<Float64Array> {
  const data = (await checked(entry, format, true, signal))!;
  const output = new Float64Array(format.points);
  const factor = 2 ** exponent;
  for (let i = 0; i < output.length; i++) {
    const value = scalar(data, format, i) * factor;
    if (!Number.isFinite(value)) fail('nonfinite_processed_values');
    output[i] = value;
  }
  return output;
}
