import type { Entry } from './archive';
import { fail, type Params } from './types';

export const textLimit = 2 * 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const windows = new TextDecoder('windows-1252');
const framing = /\r\n|[\n\r\v\f\x1c-\x1e\u0085\u2028\u2029]/u;
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u;

export function localText(bytes: Uint8Array): string {
  try { return utf8.decode(bytes); }
  catch {
    if (bytes.some(value => [0x81, 0x8d, 0x8f, 0x90, 0x9d].includes(value))) fail('invalid_local_text');
    return windows.decode(bytes);
  }
}

export function lines(text: string): string[] {
  if (text.includes('\0')) fail('invalid_text');
  const rows = text.split(framing);
  if (rows.at(-1) === '') rows.pop();
  if (rows.length > 32000) fail('line_limit');
  return rows;
}

export function numeric(token: string): number {
  const value = decimal.test(token) ? Number(token) : NaN;
  if (!Number.isFinite(value) || Math.abs(value) > 1e100) fail('invalid_number');
  return value;
}

function atom(token: string): unknown {
  if (!token) return null;
  if (token.startsWith('<') && token.endsWith('>')) return token.slice(1, -1);
  if (decimal.test(token)) {
    const value = Number(token);
    return Number.isFinite(value) ? value : token;
  }
  return token;
}

export async function status(entry: Entry | undefined, key: 'acqus' | 'procs', signal?: AbortSignal): Promise<Params> {
  if (!entry) fail('missing_' + key);
  if (entry.size > textLimit) fail('status_size_limit');
  const rows = lines(localText(await entry.read(signal)));
  const params: Params = Object.create(null);
  let i = 0;
  const continuation = () => {
    const line = rows[i++]?.trimEnd();
    if (line === undefined || line.startsWith('##')) fail('truncated_status_value');
    return line;
  };
  while (i < rows.length) {
    const line = rows[i++]!.trimEnd();
    if (!line || line.startsWith('$$')) continue;
    if (line.startsWith('##END=')) break;
    if (!line.startsWith('##')) fail('invalid_status');
    if (!line.startsWith('##$')) continue;
    const match = /^##\$([A-Za-z0-9_]+)=\s*(.*)$/u.exec(line);
    if (!match || Object.hasOwn(params, match[1]!)) fail('duplicate_or_invalid_parameter');
    const name = match[1]!;
    let token = match[2]!;
    if (token.startsWith('(')) {
      const bounds = /^\(0\.\.(\d+)\)(.*)$/u.exec(token);
      const count = bounds ? Number(bounds[1]) + 1 : Infinity;
      if (count > 100000) fail('status_array_limit');
      const values: unknown[] = [];
      let rest = bounds![2]!;
      while (values.length < count) {
        if (rest.trim() && !rest.startsWith('$$')) {
          for (const element of rest.trim().split(/\s+/u)) values.push(atom(element));
        }
        if (values.length < count) rest = continuation();
      }
      if (values.length !== count) fail('status_array_count_mismatch');
      params[name] = values;
    } else if (token.startsWith('<')) {
      while (!token.includes('>')) token += '\n' + continuation();
      if (!token.endsWith('>')) fail('invalid_status_string');
      params[name] = token.slice(1, -1);
    } else if (token === 'yes' || token === 'no') {
      params[name] = token === 'yes';
    } else {
      params[name] = atom(token);
    }
  }
  return params;
}

export function number(params: Params, key: string, integer = false, positive = false): number {
  const n = params[key];
  if (typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > 1e100 ||
      (integer && !Number.isInteger(n)) || (positive && n <= 0)) fail('invalid_or_missing_' + key.toLowerCase());
  return n;
}

export function choice(params: Params, key: string, permitted: number[]): number {
  const n = number(params, key, true);
  if (!permitted.includes(n)) fail('unsupported_' + key.toLowerCase());
  return n;
}

export function cleanTitle(text: string): string {
  const plain = text.replace(/\p{C}/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (/(?:^|\s)(?:[A-Za-z]:[\\/]|\/|\\\\)/u.test(plain)) return '';
  const chars = Array.from(plain);
  return chars.length > 384 ? chars.slice(0, 383).join('') + '…' : plain;
}
