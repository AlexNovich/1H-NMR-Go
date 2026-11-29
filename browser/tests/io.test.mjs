import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { crc32, deflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/io/index.ts', import.meta.url))],
  bundle: true, format: 'esm', write: false,
});
const { discover } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));

const acquire = {
  PARMODE: 0, NUC1: '<1H>', SFO1: 400, SW_h: 4000, AQ_mod: 3, TD: 8,
  DTYPA: 0, BYTORDA: 0, GRPDLY: 0.375, NC: -2, O1: 100, BF1: 400, PKNL: 'yes',
};
const processInfo = {
  PPARMOD: 0, FT_mod: 6, SI: 8, DTYPP: 0, BYTORDP: 0,
  SF: 400, SW_p: 1600, OFFSET: 5, NC_proc: -1, STSR: 0, STSI: 0, XDIM: 8, INTSCL: 1,
};
const jcamp = document => Object.entries(document).map(([key, value]) => '##$' + key + '= ' + value).join('\n') + '\n##END=\n';
const words = [1, -2, 7, 8, 0, -1, 10, 2];
function binary(values, { dtype = 0, big = false, padding = false } = {}) {
  const width = dtype === 0 ? 4 : 8;
  const result = Buffer.alloc(padding ? 1024 : values.length * width);
  for (const [i, value] of values.entries()) {
    if (dtype === 0) {
      if (big) result.writeInt32BE(value, i * width);
      else result.writeInt32LE(value, i * width);
    } else if (big) result.writeDoubleBE(value, i * width);
    else result.writeDoubleLE(value, i * width);
  }
  return result;
}

function files({ p = {}, a = {}, raw = true, processed = true, imaginary = true, padding = false } = {}) {
  const proc = { ...processInfo, ...p };
  const acqus = { ...acquire, ...a };
  const result = { acqus: jcamp(acqus) };
  if (raw) result.fid = binary(words, { dtype: acqus.DTYPA, big: !!acqus.BYTORDA, padding });
  if (processed) {
    result['pdata/1/procs'] = jcamp(proc);
    const format = { dtype: proc.DTYPP, big: !!proc.BYTORDP, padding };
    result['pdata/1/1r'] = binary(words, format);
    if (imaginary) result['pdata/1/1i'] = binary(words.slice().reverse(), format);
  }
  return result;
}

function grant(entries) {
  return Object.entries(entries).map(([path, bytes]) => {
    const file = new File([bytes], path.split('/').at(-1));
    Object.defineProperty(file, 'webkitRelativePath', { value: 'selected/' + path });
    return file;
  });
}

function zip(entries) {
  const local = [], central = [];
  let position = 0;
  for (const { path, payload, deflate = false, descriptor = 0, cp437 = false, corrupt = false,
    external = 0, flags = 0, mismatch = false } of entries) {
    const ordinary = Buffer.from(payload);
    const compressed = deflate ? deflateRawSync(ordinary) : ordinary;
    const name = Buffer.from(path);
    const header = Buffer.alloc(30);
    const member = Buffer.alloc(46);
    const crc = (crc32(ordinary) ^ (corrupt ? 8 : 0)) >>> 0;
    const options = flags | (cp437 ? 0 : 2048) | (descriptor ? 8 : 0);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(options, 6);
    header.writeUInt16LE(deflate ? 8 : 0, 8);
    if (!descriptor) {
      header.writeUInt32LE(crc, 14);
      header.writeUInt32LE(compressed.length, 18);
      header.writeUInt32LE(ordinary.length, 22);
    }
    header.writeUInt16LE(name.length, 26);
    member.writeUInt32LE(0x02014b50);
    member.writeUInt16LE(20, 6);
    member.writeUInt16LE(options, 8);
    member.writeUInt16LE(deflate ? 8 : 0, 10);
    member.writeUInt32LE(crc, 16);
    member.writeUInt32LE(compressed.length, 20);
    member.writeUInt32LE(ordinary.length, 24);
    member.writeUInt16LE(name.length, 28);
    member.writeUInt32LE(external, 38);
    member.writeUInt32LE(position, 42);
    let tail = Buffer.alloc(0);
    if (descriptor) {
      tail = Buffer.alloc(descriptor === 2 ? 16 : 12);
      const start = descriptor === 2 ? 4 : 0;
      if (start) tail.writeUInt32LE(0x08074b50);
      tail.writeUInt32LE(crc, start);
      tail.writeUInt32LE(compressed.length, start + 4);
      tail.writeUInt32LE(ordinary.length, start + 8);
    }
    const localName = Buffer.from(name);
    if (mismatch) localName[0] ^= 1;
    local.push(header, localName, compressed, tail);
    position += header.length + name.length + compressed.length + tail.length;
    central.push(member, name);
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(position, 16);
  return [new File([...local, directory, end], 'synthetic.zip')];
}

test('both binary types and byte orders with exact scaling, raw pairing and legal padding', async () => {
  for (const dtype of [0, 2]) {
    for (const endian of [0, 1]) {
      const entries = files({ p: { DTYPP: dtype, BYTORDP: endian }, a: { DTYPA: dtype, BYTORDA: endian }, padding: true });
      const source = await discover(grant(entries));
      assert.deepEqual(source.choices.map(({ raw, processed }) => [raw, processed]), [[true, true]]);
      const data = await source.processed('0');
      assert.deepEqual(data.grid, { offset: 5, step: 0.5, size: 8 });
      assert.deepEqual(Array.from(data.real), words.map(n => n * 0.5));
      assert.deepEqual(Array.from(data.imaginary), words.slice().reverse().map(n => n * 0.5));
      const fid = await source.fid('0');
      assert.deepEqual(Array.from(fid.real), [1, 7, 0, 10]);
      assert.deepEqual(Array.from(fid.imaginary), [-2, 8, -1, 2]);
    }
  }
});

test('select exact processing choice and require independently granted status', async () => {
  const entries = files({ imaginary: false });
  entries['pdata/2/proc'] = entries['pdata/1/procs'];
  entries['pdata/2/1r'] = entries['pdata/1/1r'];
  const source = await discover(grant(entries));
  assert.deepEqual(source.choices.map(({ processed, raw }) => [processed, raw]), [[true, true], [false, true]]);
  await assert.rejects(source.processed('1'), { message: 'missing_procs' });
  await assert.rejects(source.processed('unknown'), { message: 'unknown_selection' });
  assert.equal((await source.processed('0')).imaginary, undefined);
  assert.deepEqual((await source.fid('1')).real, new Float64Array([1, 7, 0, 10]));
  const pdata = Object.fromEntries(Object.entries(entries).filter(([path]) => path.startsWith('pdata/'))
    .map(([path, bytes]) => [path.slice(6), bytes]));
  await assert.rejects(discover(grant(pdata)), { message: 'select_experiment_folder_with_acqus' });
  const rawOnly = await discover(grant(files({ processed: false })));
  assert.equal(rawOnly.choices[0].raw, true);
  assert.equal(rawOnly.choices[0].processed, false);
});

test('wrong padding, collapsed ppm, unsupported raw and corrupt float imaginary are mode-specific', async () => {
  const entries = files({ p: { DTYPP: 2 }, a: { GRPDLY: -1 } });
  entries['pdata/1/1i'].writeDoubleLE(NaN, 8);
  const source = await discover(grant(entries));
  assert.equal(source.choices[0].raw, false);
  assert.equal(source.choices[0].processed, true);
  await assert.rejects(source.processed('0'), { message: 'nonfinite_processed_values' });

  const padded = files({ padding: true });
  padded['pdata/1/1i'][1023] = 1;
  const bad = await discover(grant(padded));
  assert.equal(bad.choices[0].processed, false);
  assert.ok(bad.choices[0].issues.includes('processed:nonzero_binary_padding'));

  const collapsed = await discover(grant(files({ p: { OFFSET: 1e99 } })));
  assert.ok(collapsed.choices[0].issues.includes('processed:invalid_ppm_grid'));
});

test('JCAMP preserves metadata and rejects invalid parameter framing', async () => {
  const entries = files({ raw: false, a: { ARRAY: '(0..2) 1\n <text> -3.5e1', STRING: '<first\nsecond>', FLAG: 'yes' } });
  const editable = { ...entries, acqu: jcamp({ NUC1: '<13C>' }), 'pdata/1/proc': jcamp({ SI: 11 }) };
  const source = await discover(grant(editable));
  const data = await source.processed('0');
  assert.deepEqual(data.acqus.ARRAY, [1, 'text', -35]);
  assert.equal(data.acqus.STRING, 'first\nsecond');
  assert.equal(data.acqus.FLAG, true);
  assert.equal(data.acqus.NUC1, '1H');
  for (const [fragment, reason] of [
    ['##$NUC1= <1H>', 'duplicate_or_invalid_parameter'],
    ['##$A= (0..9) 2 4', 'truncated_status_value'],
    ['##$A= (0..1) 3 4 5', 'status_array_count_mismatch'],
    ['##$A= (0..100000)', 'status_array_limit'],
  ]) {
    const bad = await discover(grant({ ...entries, acqus: fragment + '\n' + entries.acqus }));
    assert.ok(bad.choices[0].issues.includes(reason));
  }
});

test('ZIP streams every member and supports stored, deflate, descriptors and CP437', async () => {
  const entries = Object.entries(files()).map(([path, payload], index) =>
    ({ path, payload, deflate: index % 2 !== 0, descriptor: index % 3 }));
  entries.push({ path: Buffer.from([0x82, 0x78, 0x74]), payload: 'ordinary', cp437: true });
  const a = await discover(zip(entries));
  const b = await discover(grant(files()));
  assert.deepEqual(await a.processed('0'), await b.processed('0'));
  for (const [invalid, message] of [
    [{ path: 'unused', payload: 'non-spectral', corrupt: true, deflate: true }, 'archive_member_crc_or_size'],
    [{ path: 'unused', payload: 'non-spectral', mismatch: true }, 'archive_header_mismatch'],
    [{ path: 'unused', payload: 'x', flags: 1 }, 'encrypted_archive_member'],
    [{ path: 'unused', payload: 'x', external: 0xa0000000 }, 'archive_link_or_special_file'],
    [{ path: 'unused', payload: Buffer.from([0x50, 0x4b, 3, 4]) }, 'nested_archive'],
    [{ path: 'unused.zip', payload: 'x' }, 'nested_archive'],
    [{ path: '../unused', payload: 'x' }, 'unsafe_source_path'],
    [{ path: 'unused/aux.txt', payload: 'x' }, 'unsafe_source_path'],
    [{ path: 'pdata', payload: 'x' }, 'source_path_collision'],
    [{ path: 'PData/extra', payload: 'x' }, 'source_path_collision'],
    [{ path: 'unused', payload: 'a'.repeat(100000), deflate: true }, 'archive_ratio_limit'],
  ]) await assert.rejects(discover(zip([...entries, invalid])), { message });
  for (const paths of [['ß/a', 'SS/b'], ['Café/a', 'Café/b'], ['ﬃ/a', 'ffi/b'], ['ς/a', 'Σ/b']]) {
    const collision = paths.map(path => ({ path, payload: 'x' }));
    await assert.rejects(discover(zip([...entries, ...collision])), { message: 'source_path_collision' });
  }
  const folder = await discover(grant({ ...files(), 'backup.zip': 'existing archive' }));
  assert.equal(folder.choices[0].processed, true);
});

test('native ranges, decimal matching, namespace peaks and optional fallback', async () => {
  const entries = files({ p: { INTSCL: '' }, raw: false });
  const prefix = 'pdata/1/';
  entries[prefix + 'intrng'] = '#regions 1 ppm\n5.0 4.0 0 0\n3.5 2.5 0 0\n';
  entries[prefix + 'integrals.txt'] = '2 3.5 2.5 0.80000e1\n1 5.0 4.0 -1.0000e0\n';
  entries[prefix + 'peaklist.xml'] = '<?xml version="1.0"?>' +
    '<n:PeakList xmlns:n="urn:demo" units="ppm"><n:Peak1D F1="4.&#x35;" intensity="3" type="2"/>' +
    '<n:Peak1D F1="0" intensity="3" type="2"/></n:PeakList>';
  const result = await (await discover(grant(entries))).processed('0');
  assert.deepEqual(result.regions.map(r => [r.left, r.right, r.value, r.operatorTolerance]), [
    [0, 2, -1, 0.00005], [3, 5, 8, 0.00005],
  ]);
  assert.deepEqual(result.normalization, { kind: 'imported', scale: 4 });
  assert.deepEqual(result.peaks.map(p => [p.ppm, p.intensity, p.type]), [[4.5, 3, 2]]);
  assert.ok(result.issues.includes('peaklist.xml:invalid_rows:1'));

  const badEntries = { ...entries, [prefix + 'peaklist.xml']: '<!DOCTYPE PeakList><PeakList/>',
    [prefix + 'intrng']: '5 4 0.01 0', [prefix + 'title']: 'C:\\internal folder' };
  const bad = await (await discover(grant(badEntries))).processed('0');
  assert.equal(bad.title, '');
  assert.equal(bad.normalization.kind, 'unverified');
  assert.equal(bad.regions[0].value, undefined);
  assert.equal(bad.regions[0].bias, 0.01);
  assert.equal(bad.peaks.length, 0);
});

test('sidecar hash, display flags, anchored/frozen/empty peak metadata and stale restore', async () => {
  const prefix = 'pdata/1/';
  const entries = files({ raw: false, imaginary: false, p: { INTSCL: '' } });
  entries[prefix + 'intrng'] = '3.5 2.5 0 0';
  const makeMarkup = async peak => {
    if (peak) entries[prefix + 'peaklist.xml'] = '<PeakList><Peak1D F1="3.5" intensity="3" type="1"/></PeakList>';
    else delete entries[prefix + 'peaklist.xml'];
    const inputs = {};
    for (const name of ['1r', '1i', 'intrng', 'integrals.txt', 'peaklist.xml', 'peakrng', 'peaks', 'procs']) {
      const value = entries[prefix + name];
      inputs[name] = value === undefined ? null : Buffer.from(await crypto.subtle.digest('SHA-256', Buffer.from(value))).toString('hex');
    }
    return { version: 1, inputs, bins: [[3, 5]], peaks: peak ? [[false, true]] : [], calibration: -3.5,
      referenced: true, label_mode: 'all', markers_visible: false,
      normalization: peak ? ['anchor', 2, 0, 4] : ['frozen', 2, null, null] };
  };
  const load = async markup => (await discover(grant({ ...entries, [prefix + 'nmr-go-markup.json']: JSON.stringify(markup) }))).processed('0');
  const anchored = await makeMarkup(true);
  const first = await load(anchored);
  assert.deepEqual(first.normalization, { kind: 'anchor', scale: 2, anchor: 0, protons: 4 });
  assert.equal(first.regions[0].value, 4);
  assert.equal(first.calibration, -3.5);
  assert.equal(first.referenced, true);
  assert.equal(first.markersVisible, false);
  assert.equal(first.labelMode, 'all');
  assert.equal(first.peaks[0].labelVisible, false);
  assert.equal(first.peaks[0].needsReview, true);

  const empty = await makeMarkup(false);
  const second = await load(empty);
  assert.equal(second.normalization.kind, 'frozen');
  assert.deepEqual(second.peaks, []);
  entries[prefix + 'procs'] += '\n';
  const stale = await load(empty);
  assert.equal(stale.normalization.kind, 'unverified');
  assert.deepEqual(stale.issues, ['integrals:reference_required', 'markup:stale_or_invalid']);
  assert.equal(stale.calibration, undefined);
});

test('aborted discovery and decode leave a previous document available', async () => {
  const source = await discover(grant(files()));
  const controller = new AbortController();
  const entries = Object.entries(files()).map(([path, payload]) => ({ path, payload }));
  const attempt = discover(zip(entries), controller.signal);
  controller.abort();
  await assert.rejects(attempt, { name: 'AbortError' });
  await assert.rejects(source.processed('0', controller.signal), { name: 'AbortError' });
  assert.equal((await source.processed('0')).real[0], 0.5);
});
