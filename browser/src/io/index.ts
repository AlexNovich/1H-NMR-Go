import { annotations, IntervalGrid } from './annotations';
import { indexFiles, type Entry } from './archive';
import { checked, plane, processedLayout, rawLayout, scalar, type Layout } from './binary';
import { restoreMarkup } from './markup';
import { cleanTitle, localText, number, status } from './status';
import { fail, issue, type Candidate, type Fid, type Params, type Processed } from './types';

export type { Annotations, Candidate, Fid, Grid, Normalization, Params, Peak, Processed, Region } from './types';

const parent = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const name = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const child = (path: string, basename: string) => path ? path + '/' + basename : basename;
const acquisitionNames = new Set(['acqus', 'acqu', 'fid', 'ser', 'acqu2s']);
const processingNames = new Set(['procs', 'proc', '1r', '1i']);

interface RecordPaths { experiment: string; processing?: string }

type Entries = Map<string, Entry>;

async function acquisition(files: Entries, path: string, signal?: AbortSignal): Promise<Params> {
  const result = await status(files.get(child(path, 'acqus')), 'acqus', signal);
  if (number(result, 'PARMODE', true) !== 0 || files.has(child(path, 'ser')) ||
      files.has(child(path, 'acqu2s'))) fail('unsupported_dimension');
  if (result.NUC1 !== '1H') fail('unsupported_nucleus');
  number(result, 'SFO1', false, true);
  number(result, 'SW_h', false, true);
  return result;
}

async function processing(files: Entries, path: string, signal?: AbortSignal) {
  if (files.has(child(path, '2rr')) || files.has(child(path, 'proc2s'))) fail('unsupported_dimension');
  const params = await status(files.get(child(path, 'procs')), 'procs', signal);
  return { params, ...processedLayout(params) };
}

async function rawData(entry: Entry | undefined, format: Layout, load: boolean, signal?: AbortSignal) {
  const data = await checked(entry, format, load || format.width === 8, signal);
  if (format.width === 8) {
    for (let i = 0; i < format.points; i++) {
      if (!Number.isFinite(scalar(data!, format, i))) fail('nonfinite_fid_values');
    }
  }
  return data;
}

async function readTitle(entry: Entry | undefined, signal?: AbortSignal): Promise<string> {
  if (!entry || entry.size > 4096) return '';
  try {
    const bytes = await entry.read(signal);
    return bytes.includes(0) ? '' : cleanTitle(localText(bytes));
  } catch {
    signal?.throwIfAborted();
    return '';
  }
}

export class Source {
  readonly choices: Candidate[];

  constructor(
    choices: Candidate[],
    private readonly records: Map<string, RecordPaths>,
    private readonly files: Entries,
  ) {
    // Selection uses the internal record keyed by the stable id, independent of caller edits to labels.
    this.choices = choices;
  }

  async processed(id: string, signal?: AbortSignal): Promise<Processed> {
    const record = this.records.get(id);
    if (!record) fail('unknown_selection');
    if (record.processing === undefined) fail('missing_procs');
    try {
      const get = (basename: string) => this.files.get(child(record.processing!, basename));
      const acqus = await acquisition(this.files, record.experiment, signal);
      const { params: procs, layout, grid, exponent } = await processing(this.files, record.processing, signal);
      const real = await plane(get('1r'), layout, exponent, signal);
      const imaginaryEntry = get('1i');
      const imaginary = imaginaryEntry ? await plane(imaginaryEntry, layout, exponent, signal) : undefined;
      const result = new IntervalGrid(grid, real);
      const native = await annotations(get, result, procs, signal);
      const markup = await restoreMarkup(native, get, result, signal);
      const title = await readTitle(get('title'), signal);
      return { grid, real, imaginary, acqus, procs, title, ...markup };
    } catch (error) {
      return fail(issue(error, 'processed_read_failed', signal));
    }
  }

  async fid(id: string, signal?: AbortSignal): Promise<Fid> {
    const record = this.records.get(id);
    if (!record) fail('unknown_selection');
    try {
      const acqus = await acquisition(this.files, record.experiment, signal);
      const layout = rawLayout(acqus);
      const data = (await rawData(this.files.get(child(record.experiment, 'fid')), layout, true, signal))!;
      const real = new Float64Array(layout.points / 2);
      const imaginary = new Float64Array(real.length);
      for (let i = 0; i < real.length; i++) {
        real[i] = scalar(data, layout, i * 2);
        imaginary[i] = scalar(data, layout, i * 2 + 1);
      }
      return { real, imaginary, acqus };
    } catch (error) {
      return fail(issue(error, 'fid_read_failed', signal));
    }
  }
}

export async function discover(selection: File[], signal?: AbortSignal): Promise<Source> {
  const files = await indexFiles(selection, signal);
  const experiments = new Set<string>();
  const processes = new Map<string, Set<string>>();
  for (const path of files.keys()) {
    if (acquisitionNames.has(name(path))) experiments.add(parent(path));
    const processing = parent(path);
    const pdata = parent(processing);
    if (name(pdata) === 'pdata') {
      const experiment = parent(pdata);
      if (processingNames.has(name(path))) experiments.add(experiment);
      const choices = processes.get(experiment) ?? new Set<string>();
      choices.add(processing);
      processes.set(experiment, choices);
    }
  }
  if (!experiments.size) {
    if ([...files.keys()].some(path => processingNames.has(name(path)))) fail('select_experiment_folder_with_acqus');
    fail('no_experiments');
  }
  const choices: Candidate[] = [];
  const records = new Map<string, RecordPaths>();
  const alias = (path: string, fallback: string) => /^\d{1,12}$/u.test(name(path)) ? name(path) : fallback;
  for (const [experimentIndex, experiment] of [...experiments].sort().entries()) {
    const alternatives = processes.has(experiment) ? [...processes.get(experiment)!].sort() : [undefined];
    if (choices.length + alternatives.length > 128) fail('candidate_count_limit');
    let a: Params | undefined;
    let raw = false;
    const shared: string[] = [];
    try { a = await acquisition(files, experiment, signal); }
    catch (error) { shared.push(issue(error, 'status_read_failed', signal)); }
    if (a) {
      try {
        await rawData(files.get(child(experiment, 'fid')), rawLayout(a), false, signal);
        raw = true;
      } catch (error) { shared.push('raw:' + issue(error, 'fid_read_failed', signal)); }
    }
    for (const [processingIndex, proc] of alternatives.entries()) {
      let processed = false;
      const issues = [...shared];
      if (a && proc !== undefined) {
        try {
          const { layout } = await processing(files, proc, signal);
          for (const basename of ['1r', '1i']) {
            const entry = files.get(child(proc, basename));
            if (basename === '1r' || entry) await checked(entry, layout, false, signal);
          }
          processed = true;
        } catch (error) { issues.push('processed:' + issue(error, 'processed_read_failed', signal)); }
      } else if (proc === undefined) issues.push('processed:missing_procs');
      const id = String(choices.length);
      const selectedName = selection[0]?.webkitRelativePath?.split('/')[0] ?? '';
      choices.push({
        id, raw, processed, issues, location: experiment || ".",
        experiment: alias(experiment || selectedName, 'Experiment ' + (experimentIndex + 1)),
        processing: proc === undefined ? '' : alias(proc, 'Processing ' + (processingIndex + 1)),
      });
      records.set(id, { experiment, processing: proc });
    }
  }
  signal?.throwIfAborted();
  return new Source(choices, records, files);
}
