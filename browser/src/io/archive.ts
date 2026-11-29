import { collisionKey } from './casefold';
import { fail, InputError } from './types';

const MiB = 1024 * 1024;
const entryLimit = 4096;
const memberLimit = 128 * MiB;
const sourceLimit = 512 * MiB;
const cp437 = Array.from('ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ');
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});
export interface Entry { size: number; read(signal?: AbortSignal): Promise<Uint8Array>; }

function pathParts(path: string): string[] {
  const parts = path.split('/');
  if (parts.length > 8) fail('source_depth_limit');
  for (const part of parts) {
    if (!part || /[\\:*?"<>|\x00-\x1f]/u.test(part) || /[ .]$/u.test(part) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part)) fail('unsafe_source_path');
  }
  return parts;
}

class Paths {
  private seen = new Map<string, { path: string; directory: boolean; explicit: boolean }>();

  add(path: string, directory: boolean): void {
    const parts = pathParts(path);
    let ancestor = '';
    for (const [i, part] of parts.entries()) {
      ancestor += (i ? '/' : '') + part;
      const explicit = i === parts.length - 1;
      const isDirectory = !explicit || directory;
      const key = collisionKey(ancestor);
      const known = this.seen.get(key);
      if (known && (known.path !== ancestor || known.directory !== isDirectory || (explicit && known.explicit))) {
        fail('source_path_collision');
      }
      this.seen.set(key, { path: ancestor, directory: isDirectory, explicit: explicit || !!known?.explicit });
      if (this.seen.size > entryLimit) fail('source_entry_limit');
    }
  }
}

async function slice(file: Blob, offset: number, length: number): Promise<DataView> {
  if (offset < 0 || length < 0 || offset + length > file.size) fail('invalid_archive_extent');
  return new DataView(await file.slice(offset, offset + length).arrayBuffer());
}

interface Member {
  path: string;
  directory: boolean;
  name: Uint8Array;
  flags: number;
  method: number;
  crc: number;
  compressed: number;
  size: number;
  local: number;
}

function extraFields(view: DataView, offset: number, length: number): void {
  const end = offset + length;
  while (offset < end) {
    if (offset + 4 > end) fail('invalid_archive_extra');
    if (view.getUint16(offset, true) === 1) fail('unsupported_zip64');
    offset += 4 + view.getUint16(offset + 2, true);
  }
  if (offset !== end) fail('invalid_archive_extra');
}

async function directory(file: File, signal?: AbortSignal): Promise<{ members: Member[]; start: number }> {
  if (file.size > sourceLimit) fail('source_byte_limit');
  const tailStart = Math.max(0, file.size - 65557);
  const tail = await slice(file, tailStart, file.size - tailStart);
  let eocd = tail.byteLength - 22;
  while (eocd >= 0 && (tail.getUint32(eocd, true) !== 0x06054b50 ||
         tail.getUint16(eocd + 20, true) !== tail.byteLength - eocd - 22)) eocd--;
  if (eocd < 0) fail('invalid_archive_directory');
  const count = tail.getUint16(eocd + 10, true);
  const length = tail.getUint32(eocd + 12, true);
  const start = tail.getUint32(eocd + 16, true);
  if (tail.getUint32(eocd + 4, true) !== 0 || tail.getUint16(eocd + 8, true) !== count ||
      start + length !== tailStart + eocd) fail('unsupported_archive_layout');
  if (count > entryLimit || length > 16 * MiB) fail('source_entry_limit');
  const data = await slice(file, start, length);
  const names = new Paths();
  const members: Member[] = [];
  let total = 0;
  let pos = 0;
  for (let i = 0; i < count; i++) {
    signal?.throwIfAborted();
    if (pos + 46 > length || data.getUint32(pos, true) !== 0x02014b50) fail('invalid_archive_directory');
    const flags = data.getUint16(pos + 8, true);
    const method = data.getUint16(pos + 10, true);
    const crc = data.getUint32(pos + 16, true);
    const compressed = data.getUint32(pos + 20, true);
    const size = data.getUint32(pos + 24, true);
    const nameLength = data.getUint16(pos + 28, true);
    const extraLength = data.getUint16(pos + 30, true);
    const next = pos + 46 + nameLength + extraLength + data.getUint16(pos + 32, true);
    const external = data.getUint32(pos + 38, true);
    const local = data.getUint32(pos + 42, true);
    if (next > length || data.getUint16(pos + 34, true) !== 0) fail('invalid_archive_directory');
    if (flags & 1) fail('encrypted_archive_member');
    if ((flags & ~(method === 8 ? 0x80e : 0x808)) !== 0) fail('unsupported_archive_flags');
    if (method !== 0 && method !== 8) fail('unsupported_archive_compression');
    if (method === 0 && compressed !== size) fail('invalid_archive_size');
    extraFields(data, pos + 46 + nameLength, extraLength);
    const name = new Uint8Array(data.buffer, pos + 46, nameLength);
    const decoded = (flags & 0x800) ? utf8.decode(name) :
      Array.from(name, word => word < 128 ? String.fromCharCode(word) : cp437[word - 128]).join('');
    const isDirectory = decoded.endsWith('/');
    const path = isDirectory ? decoded.slice(0, -1) : decoded;
    const kind = (external >>> 16) & 0xf000;
    if ((kind && kind !== (isDirectory ? 0x4000 : 0x8000)) || (external & 0x400) ||
        ((external & 0x10) && !isDirectory)) fail('archive_link_or_special_file');
    if (isDirectory && size !== 0) fail('invalid_archive_directory_member');
    if (/\.(zip|rar|7z)$/iu.test(path)) fail('nested_archive');
    names.add(path, isDirectory);
    total += size;
    if (size > memberLimit || total > sourceLimit) fail('source_byte_limit');
    if (size > 200 * Math.max(1, compressed)) fail('archive_ratio_limit');
    members.push({ path, directory: isDirectory, name, flags, method, crc, compressed, size, local });
    pos = next;
  }
  if (pos !== length) fail('invalid_archive_directory');
  return { members, start };
}

async function localEntry(file: File, member: Member, limit: number): Promise<{ data: Blob; end: number }> {
  const local = await slice(file, member.local, 30);
  if (local.getUint32(0, true) !== 0x04034b50 ||
      local.getUint16(6, true) !== member.flags ||
      local.getUint16(8, true) !== member.method ||
      local.getUint16(26, true) !== member.name.length) fail('archive_header_mismatch');
  const usesDescriptor = (member.flags & 8) !== 0;
  const values = [member.crc, member.compressed, member.size];
  for (const [index, value] of values.entries()) {
    const header = local.getUint32(14 + index * 4, true);
    if (header !== value && !(usesDescriptor && header === 0)) fail('archive_header_mismatch');
  }
  const extraLength = local.getUint16(28, true);
  const payloadStart = member.local + 30 + member.name.length + extraLength;
  let end = payloadStart + member.compressed;
  if (end > limit) fail('archive_member_overlap');
  const nameAndExtra = await slice(file, member.local + 30, member.name.length + extraLength);
  if (member.name.some((value, i) => value !== nameAndExtra.getUint8(i))) fail('archive_header_mismatch');
  extraFields(nameAndExtra, member.name.length, extraLength);
  const data = file.slice(payloadStart, end);
  if (usesDescriptor) {
    if (limit - end < 12) fail('invalid_archive_descriptor');
    const descriptor = await slice(file, end, Math.min(16, limit - end));
    const matches = (at: number) => values.every((value, i) => descriptor.getUint32(at + 4 * i, true) === value);
    if (descriptor.byteLength === 16 && descriptor.getUint32(0, true) === 0x08074b50 && matches(4)) end += 16;
    else if (matches(0)) end += 12;
    else fail('invalid_archive_descriptor');
  }
  return { data, end };
}

async function decode(data: Blob, member: Member, keep: boolean, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted();
  const result = new Uint8Array(keep ? member.size : 0);
  const prefix = new Uint8Array(4);
  const stream = member.method === 8 ? data.stream().pipeThrough(new DecompressionStream('deflate-raw')) : data.stream();
  const reader = stream.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  let count = 0;
  let crc = 0xffffffff;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      if (count + value.length > member.size) fail('archive_member_size_mismatch');
      if (count < 4) prefix.set(value.subarray(0, 4 - count), count);
      if (keep) result.set(value, count);
      count += value.length;
      for (const byte of value) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]!;
    }
    if (count !== member.size || ((crc ^ 0xffffffff) >>> 0) !== member.crc) fail('archive_member_crc_or_size');
    if (count >= 4) {
      const magic = new DataView(prefix.buffer).getUint32(0);
      if ([0x504b0304, 0x504b0506, 0x52617221, 0x377abcaf].includes(magic)) fail('nested_archive');
    }
    return result;
  } catch (error) {
    cancel();
    signal?.throwIfAborted();
    if (error instanceof InputError) throw error;
    return fail('invalid_archive_payload');
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

async function archive(file: File, signal?: AbortSignal): Promise<Map<string, Entry>> {
  const { members, start } = await directory(file, signal);
  const files = new Map<string, Entry>();
  const ordered = members.sort((a, b) => a.local - b.local);
  let end = 0;
  for (const [i, member] of ordered.entries()) {
    signal?.throwIfAborted();
    if (member.local < end) fail('archive_member_overlap');
    const entry = await localEntry(file, member, ordered[i + 1]?.local ?? start);
    end = entry.end;
    await decode(entry.data, member, false, signal);
    if (!member.directory) {
      files.set(member.path, { size: member.size, read: active => decode(entry.data, member, true, active) });
    }
  }
  return files;
}

export async function indexFiles(selection: File[], signal?: AbortSignal): Promise<Map<string, Entry>> {
  signal?.throwIfAborted();
  if (selection.length === 1 && !selection[0]!.webkitRelativePath && /\.zip$/iu.test(selection[0]!.name)) {
    try { return await archive(selection[0]!, signal); }
    catch (error) {
      signal?.throwIfAborted();
      if (error instanceof InputError) throw error;
      return fail('source_read_failed');
    }
  }
  if (!selection.length || selection.some(file => !file.webkitRelativePath)) fail('zip_or_folder_required');
  const files = new Map<string, Entry>();
  const names = new Paths();
  const root = selection[0]!.webkitRelativePath.split('/')[0]!;
  if (pathParts(root).length !== 1) fail('invalid_folder_grant');
  let total = 0;
  for (const file of selection) {
    signal?.throwIfAborted();
    // The picker includes one extra component for the selected root.
    const separator = file.webkitRelativePath.indexOf('/');
    if (separator <= 0 || file.webkitRelativePath.slice(0, separator) !== root) fail('invalid_folder_grant');
    const path = file.webkitRelativePath.slice(separator + 1);
    names.add(path, false);
    total += file.size;
    if (file.size > memberLimit || total > sourceLimit) fail('source_byte_limit');
    files.set(path, { size: file.size, read: async active => {
      active?.throwIfAborted();
      const data = new Uint8Array(await file.arrayBuffer());
      active?.throwIfAborted();
      return data;
    } });
  }
  return files;
}
