import type { Entry } from './archive';
import type { IntervalGrid } from './annotations';
import { validateGrid } from './binary';
import { fail, type Annotations, type Normalization, type Region } from './types';

const inputs = ['intrng', 'integrals.txt', 'peaklist.xml', 'peakrng', 'peaks', 'procs', '1r', '1i'];
const extra = 'nmr-go-markup.json';

async function hash(entry: Entry, signal?: AbortSignal): Promise<string> {
  const bytes = await entry.read(signal);
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  signal?.throwIfAborted();
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function readNormalization(raw: unknown, regions: Region[], grid: IntervalGrid): Normalization {
  if (!Array.isArray(raw) || raw.length !== 4) fail('invalid_markup_normalization');
  const [kind, scale, anchor, protons] = raw;
  if (!['absent', 'unverified', 'imported', 'frozen', 'anchor'].includes(kind)) fail('invalid_markup_normalization');
  const scaled = ['imported', 'frozen', 'anchor'].includes(kind);
  if (scaled ? typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0 : scale !== null) {
    fail('invalid_markup_normalization');
  }
  if (kind === 'anchor') {
    if (!Number.isInteger(anchor) || anchor < 0 || anchor >= regions.length ||
        typeof protons !== 'number' || !Number.isFinite(protons) || grid.reference(regions[anchor]!, protons) !== scale) {
      fail('invalid_markup_reference');
    }
    return { kind, scale, anchor, protons };
  }
  if (anchor !== null || protons !== null) fail('invalid_markup_reference');
  return scaled ? { kind, scale } : { kind };
}

export async function restoreMarkup(
  native: Annotations, get: (name: string) => Entry | undefined, grid: IntervalGrid, signal?: AbortSignal,
): Promise<Annotations> {
  const entry = get(extra);
  if (!entry) return native;
  try {
    if (entry.size > 4 * 1024 * 1024) fail('markup_size_limit');
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await entry.read(signal)));
    if (data?.version !== 1 || !data.inputs || typeof data.inputs !== 'object' || Array.isArray(data.inputs) ||
        Object.keys(data.inputs).length !== inputs.length) fail('invalid_markup');
    if (!Array.isArray(data.bins) || data.bins.length !== native.regions.length ||
        !native.regions.every((row, i) => Array.isArray(data.bins[i]) && data.bins[i].length === 2 &&
                                      row.left === data.bins[i][0] && row.right === data.bins[i][1])) fail('invalid_markup_bins');
    if (!Array.isArray(data.peaks) || data.peaks.length !== native.peaks.length ||
        !data.peaks.every((row: unknown) => Array.isArray(row) && row.length === 2 &&
                                           row.every(flag => typeof flag === 'boolean'))) fail('invalid_markup_flags');
    const { calibration, referenced, markers_visible: markersVisible, label_mode: labelMode } = data;
    if (typeof calibration !== 'number' || !Number.isFinite(calibration) || Math.abs(calibration) > 1e100 ||
        typeof referenced !== 'boolean' || (calibration !== 0 && !referenced) ||
        typeof markersVisible !== 'boolean' || !['auto', 'all', 'hidden'].includes(labelMode)) fail('invalid_markup_display');
    validateGrid({ ...grid.grid, offset: grid.grid.offset + calibration });
    const normalization = readNormalization(data.normalization, native.regions, grid);
    for (const name of inputs) {
      const expected = data.inputs[name];
      const original = get(name);
      if (!Object.hasOwn(data.inputs, name) || (original ?
          typeof expected !== 'string' || !/^[0-9a-f]{64}$/u.test(expected) || await hash(original, signal) !== expected :
          expected !== null)) fail('stale_markup');
    }
    const regions = grid.values(native.regions.map(({ value: _value, ...region }) => region), normalization);
    return {
      regions, normalization, calibration, referenced, markersVisible, labelMode,
      peaks: native.peaks.map((peak, i) => ({ ...peak, labelVisible: data.peaks[i][0], needsReview: data.peaks[i][1] })),
      issues: native.issues.filter(code => code !== 'integrals:reference_required'),
    };
  } catch {
    signal?.throwIfAborted();
    return { ...native, issues: [...native.issues, 'markup:stale_or_invalid'] };
  }
}
