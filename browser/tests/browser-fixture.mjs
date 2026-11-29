import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const phase = Math.PI / 6;
const n = 128;
export const offset = 5;
export const step = 10 / n;
export const peakBin = 24;
export const negativeBin = 79;
const referenceBins = [18, 32];
const negativeBins = [69, 90];
const pulse = (k, center, width) => Math.max(0, 1 - Math.abs(k - center) / width) ** 2;
const signal = Array.from({ length: n }, (_, k) =>
  pulse(k, peakBin, 8) - 0.6 * pulse(k, negativeBin, 10));
const sum = ([a, b]) => signal.slice(a, b).reduce((x, y) => x + y, 0);
export const expected = { signal, referenceBins, negativeBins,
  negativeH: 2 * sum(negativeBins) / sum(referenceBins), referenceArea: step * sum(referenceBins),
  negativeArea: step * sum(negativeBins) };

const status = values => Object.entries(values).map(([key, value]) => "##$" + key + "= " + value).join("\n") + "\n##END=\n";
export async function fixture(root, processed = false) {
  const directory = join(root, "experiment", "1");
  await mkdir(directory, { recursive: true });
  const acq = { PARMODE: 0, NUC1: "<1H>", SFO1: 400, BF1: 400, SW_h: 4000, O1: 0, GRPDLY: 0,
    NC: 0, AQ_mod: 3, DTYPA: 2, BYTORDA: 0, TD: 2 * n };
  const fid = Buffer.alloc(16 * n);
  for (let j = 0; j < n; j++) {
    let r = 0, i = 0;
    for (let k = 0; k < n; k++) {
      const angle = -2 * Math.PI * ((k + n / 2) % n) * j / n + phase;
      r += (signal[k] + 0.02) * Math.cos(angle);
      i += (signal[k] + 0.02) * Math.sin(angle);
    }
    fid.writeDoubleLE(r, 16 * j);
    fid.writeDoubleLE(i, 16 * j + 8);
  }
  const paths = [join(directory, "acqus"), join(directory, "fid")];
  await writeFile(paths[0], status(acq));
  await writeFile(paths[1], fid);
  if (processed) {
    const pdata = join(directory, "pdata", "1");
    await mkdir(pdata, { recursive: true });
    paths.push(join(pdata, "procs"), join(pdata, "1r"));
    await writeFile(paths[2], status({ PPARMOD: 0, SI: n, SF: 400, SW_p: 4000, OFFSET: offset,
      NC_proc: 0, DTYPP: 2, BYTORDP: 0, FT_mod: 6, STSR: 0, STSI: 0, XDIM: n }));
    const raw = Buffer.alloc(8 * n);
    signal.forEach((value, k) => raw.writeDoubleLE(value, k * 8));
    await writeFile(paths[3], raw);
  }
  const archive = join(root, "experiment.zip");
  execFileSync("python3", ["-c", "import pathlib,sys,zipfile; root=pathlib.Path(sys.argv[1]); z=zipfile.ZipFile(sys.argv[2],'w',zipfile.ZIP_DEFLATED); [z.write(p,p.relative_to(root)) for p in root.rglob('*') if p.is_file()]; z.close()", directory, archive]);
  paths.push(archive);
  return { directory, archive, async hashes() {
    return Promise.all(paths.map(async path => createHash("sha256").update(await readFile(path)).digest("hex")));
  } };
}
