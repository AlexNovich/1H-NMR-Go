import { SaxesParser } from 'saxes';
import type { Entry } from './archive';
import { lines, numeric, textLimit } from './status';
import { fail, type Annotations, type Grid, type Normalization, type Params, type Peak, type Region } from './types';

const utf8 = new TextDecoder('utf-8', { fatal: true });
const regionLimit = 4096;
const peakLimit = 20000;
const minimumNormal = 2 ** -1022;
const supported = (region: Region) => !region.bias && !region.slope;

export class IntervalGrid {
  readonly minimum: number;
  readonly referenceFloor: number;
  private readonly prefix: Float64Array;

  constructor(readonly grid: Grid, real: Float64Array) {
    const { offset, size, step } = grid;
    this.minimum = offset - (size - 1) * step;
    this.prefix = new Float64Array(size + 1);
    let sum = 0;
    let absolute = 0;
    for (const [i, value] of real.entries()) {
      sum += value;
      absolute += Math.abs(value);
      if (!Number.isFinite(sum)) fail('integration_range_limit');
      this.prefix[i + 1] = sum;
    }
    if (!Number.isFinite(absolute)) fail('integration_range_limit');
    this.referenceFloor = Math.max(minimumNormal, 64 * Number.EPSILON * step * absolute);
  }

  bounds(a: number, b: number, tolerance = 0): Region {
    const { offset, step, size } = this.grid;
    const limit = Math.max(tolerance, step * 1e-9);
    if (Math.max(a, b) > offset + limit || Math.min(a, b) < this.minimum - limit) fail('integral_out_of_grid');
    const snap = (ppm: number) => {
      const index = (offset - Math.min(offset, Math.max(this.minimum, ppm))) / step;
      const low = Math.floor(index);
      const fraction = index - low;
      return fraction > 0.5 || (fraction === 0.5 && low % 2 !== 0) ? low + 1 : low;
    };
    const left = snap(Math.max(a, b));
    const right = Math.min(size - 1, snap(Math.min(a, b)));
    if (left >= right) fail('integral_empty');
    return { left, right };
  }

  area(region: Region): number {
    const value = this.grid.step * (this.prefix[region.right]! - this.prefix[region.left]!);
    if (!Number.isFinite(value)) fail('integration_range_limit');
    return value;
  }

  reference(region: Region, protons: number): number {
    const area = this.area(region);
    const scale = protons / area;
    if (!supported(region) || protons <= 0 || protons > 1e6 || area <= this.referenceFloor ||
        !Number.isFinite(scale) || scale <= 0) fail('invalid_reference');
    return scale;
  }

  values(regions: Region[], normalization: Normalization): Region[] {
    return regions.map(region => {
      const scale = normalization.scale;
      if (scale === undefined || !supported(region)) return region;
      const value = this.area(region) * scale;
      if (!Number.isFinite(value)) fail('integration_range_limit');
      return { ...region, value };
    });
  }
}

type NativeRegion = Region & { high: number; low: number };
interface TableRow { high: number; low: number; value: number; coordinates: number; precision: number }

async function optional<T>(
  read: (name: string) => Entry | undefined, name: string, issues: string[], parser: (text: string) => T,
  signal?: AbortSignal,
): Promise<T | undefined> {
  const entry = read(name);
  if (!entry) return undefined;
  try {
    if (entry.size > textLimit) fail('annotation_size_limit');
    const text = utf8.decode(await entry.read(signal));
    lines(text);
    return parser(text);
  } catch {
    signal?.throwIfAborted();
    issues.push(name + ':unreadable_or_unsupported');
    return undefined;
  }
}

function* rows(text: string): Iterable<string[]> {
  for (const line of lines(text)) {
    if (line.length > 4096) fail('annotation_line_limit');
    const unit = /\bunits?\s*[:=(]\s*([a-z]+)/iu.exec(line)?.[1];
    const header = /#regions/iu.test(line);
    if ((unit && unit.toLowerCase() !== 'ppm') ||
        (/(regions|units?)/iu.test(line) && /\b(hz|points?|seconds?|radians?)\b/iu.test(line)) ||
        (header && !/\bppm\b/iu.test(line))) fail('unsupported_annotation_units');
    if (header) continue;
    const content = line.split('#', 1)[0]!.trim();
    if (!content) continue;
    const fields = content.split(/\s+/u);
    if (/^[+\-\d.]|^(nan|inf)\b/iu.test(content) ||
        (fields.length === 4 && fields[3] && !Number.isNaN(Number(fields[3])))) yield fields;
  }
}

function parseRows<T>(text: string, source: string, issues: string[], parser: (fields: string[]) => T): T[] {
  const result: T[] = [];
  let invalid = 0;
  for (const fields of rows(text)) {
    if (result.length >= regionLimit) {
      issues.push(source + ':region_limit');
      break;
    }
    try {
      if (fields.length !== 4) fail('invalid_annotation_row');
      result.push(parser(fields));
    } catch { invalid++; }
  }
  if (invalid) issues.push(source + ':invalid_rows:' + invalid);
  return result;
}

function precision(token: string): number {
  const [mantissa, exponent] = token.toLowerCase().split('e');
  const decimals = mantissa!.split('.')[1]?.length ?? 0;
  const result = (10 ** (Number(exponent ?? '0') - decimals)) / 2;
  if (!Number.isFinite(result)) fail('invalid_precision');
  return result;
}

function xmlPeaks(text: string, grid: IntervalGrid, issues: string[]): Peak[] {
  if (/<!DOCTYPE|<!ENTITY/iu.test(text)) fail('xml_declarations_forbidden');
  const parser = new SaxesParser({ xmlns: true });
  const peaks: Peak[] = [];
  let depth = 0;
  let invalid = 0;
  let records = 0;
  let elements = 0;
  parser.on('error', () => fail('invalid_peak_xml'));
  parser.on('opentag', tag => {
    if (++depth > 32 || ++elements > 32000 || Object.keys(tag.attributes).length > 64) fail('xml_structure_limit');
    if (depth === 1 && !['PeakList', 'PeakList1D'].includes(tag.local)) fail('invalid_peak_document');
    for (const attr of Object.values(tag.attributes)) {
      if (!attr.uri && ['unit', 'units', 'f1unit'].includes(attr.local.toLowerCase()) &&
          attr.value.toLowerCase() !== 'ppm') fail('invalid_peak_units');
    }
    if (tag.local !== 'Peak1D') return;
    if (++records > peakLimit) fail('peak_count_limit');
    try {
      const ppm = numeric(tag.attributes.F1?.value ?? '');
      const intensity = numeric(tag.attributes.intensity?.value ?? '');
      const type = numeric(tag.attributes.type?.value ?? '');
      if (ppm < grid.minimum || ppm > grid.grid.offset || !Number.isInteger(type)) fail('invalid_peak');
      peaks.push({ ppm, intensity, type, labelVisible: true, needsReview: false });
    } catch { invalid++; }
  });
  parser.on('closetag', () => { depth--; });
  parser.write(text).close();
  if (invalid) issues.push('peaklist.xml:invalid_rows:' + invalid);
  return peaks;
}

function normalize(regions: NativeRegion[], table: TableRow[], grid: IntervalGrid, p: Params, issues: string[]): Normalization {
  if (!regions.length) {
    return { kind: issues.some(i => i.startsWith('intrng:') || i.startsWith('integrals.txt:')) ? 'unverified' : 'absent' };
  }
  const matches: [NativeRegion, TableRow][] = [];
  const used = new Set<TableRow>();
  let conflict = false;
  for (const region of regions) {
    const candidates = table.filter(row => Math.abs(row.high - region.high) <= grid.grid.step + row.coordinates &&
                                          Math.abs(row.low - region.low) <= grid.grid.step + row.coordinates);
    if (candidates.length > 1) conflict = true;
    if (candidates.length === 1) {
      const row = candidates[0]!;
      if (used.has(row)) conflict = true;
      used.add(row);
      matches.push([region, row]);
      region.operatorValue = row.value;
      region.operatorTolerance = row.precision;
    }
  }
  if (used.size !== table.length) conflict = true;
  if (regions.some(region => !supported(region))) {
    issues.push('intrng:unsupported_bias_slope');
    return { kind: 'unverified' };
  }
  let scale: number | undefined;
  const intscl = p.INTSCL;
  if (typeof intscl === 'number' && intscl > 0 && intscl <= 1e100) {
    const calculated = intscl * (2 ** -(p.NC_proc as number)) / grid.grid.step;
    if (Number.isFinite(calculated) && calculated > 0) scale = calculated;
  } else if (intscl !== undefined && intscl !== null) {
    issues.push('procs:invalid_intscl');
  }
  if (scale !== undefined) {
    for (const [region, row] of matches) {
      const estimate = scale * grid.area(region);
      if (!Number.isFinite(estimate) ||
          Math.abs(estimate - row.value) > Math.max(row.precision, Math.abs(estimate) * 1e-12)) conflict = true;
    }
  } else {
    let lower = 0;
    let upper = Infinity;
    const candidates: number[] = [];
    for (const [region, row] of matches) {
      const area = grid.area(region);
      if (Math.abs(area) <= grid.referenceFloor) {
        if (Math.abs(row.value) > row.precision) conflict = true;
        continue;
      }
      const a = (row.value - row.precision) / area;
      const b = (row.value + row.precision) / area;
      lower = Math.max(lower, Math.min(a, b));
      upper = Math.min(upper, Math.max(a, b));
      candidates.push(row.value / area);
    }
    if (candidates.length && upper > 0 && lower <= upper) {
      candidates.sort((a, b) => a - b);
      const midpoint = Math.min(upper, Math.max(lower, candidates[Math.floor(candidates.length / 2)]!));
      if (Number.isFinite(midpoint) && midpoint > 0) scale = midpoint;
    } else if (candidates.length) conflict = true;
  }
  if (conflict || scale === undefined) {
    issues.push(conflict ? 'integrals:source_conflict' : 'integrals:reference_required');
    return { kind: 'unverified' };
  }
  return { kind: 'imported', scale };
}

export async function annotations(
  read: (name: string) => Entry | undefined, grid: IntervalGrid, p: Params, signal?: AbortSignal,
): Promise<Annotations> {
  const issues: string[] = [];
  const ranges: NativeRegion[] = await optional(read, 'intrng', issues, text => parseRows(text, 'intrng', issues, fields => {
    const [a, b, bias, slope] = fields.map(numeric) as [number, number, number, number];
    return { ...grid.bounds(a, b), high: Math.max(a, b), low: Math.min(a, b), bias, slope };
  }), signal) ?? [];
  const table = await optional(read, 'integrals.txt', issues, text => parseRows(text, 'integrals.txt', issues, fields => {
    const [index, a, b, value] = fields.map(numeric) as [number, number, number, number];
    if (!Number.isInteger(index) || index < 1) fail('invalid_integral_row');
    const coordinates = Math.max(precision(fields[1]!), precision(fields[2]!));
    grid.bounds(a, b, coordinates);
    return { high: Math.max(a, b), low: Math.min(a, b), value, coordinates, precision: precision(fields[3]!) };
  }), signal) ?? [];
  const peaks = await optional(read, 'peaklist.xml', issues, text => xmlPeaks(text, grid, issues), signal) ?? [];
  if (!read('peaklist.xml') && (read('peaks') || read('peakrng'))) issues.push('peaks:binary_or_ranges_not_imported');
  if (!ranges.length && table.length) {
    issues.push('integrals:table_geometry_reduced_precision');
    for (const row of table) ranges.push({ ...grid.bounds(row.high, row.low, row.coordinates), high: row.high, low: row.low });
  }
  let normalization: Normalization;
  try {
    normalization = normalize(ranges, table, grid, p, issues);
  } catch {
    issues.push('integrals:normalization_unavailable');
    normalization = { kind: 'unverified' };
  }
  const plain = ranges.map(({ high: _high, low: _low, ...region }) => region);
  let regions = plain;
  try { regions = grid.values(plain, normalization); }
  catch {
    issues.push('integrals:normalization_unavailable');
    normalization = { kind: 'unverified' };
  }
  return { regions, normalization, peaks, issues };
}
