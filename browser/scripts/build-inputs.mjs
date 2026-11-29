import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";

const sha = data => createHash("sha256").update(data).digest("hex");

export async function buildIdentity(root) {
  const entries = await readdir(join(root, "src"), { recursive: true, withFileTypes: true });
  if (entries.some(entry => !entry.isFile() && !entry.isDirectory())) throw new Error("Build inputs must be regular files.");
  const source = entries.filter(entry => entry.isFile()).map(entry =>
    relative(root, resolve(entry.parentPath, entry.name)).split(sep).join("/"));
  const files = [...source, "package-lock.json", "tsconfig.json", "scripts/build.mjs", "scripts/build-inputs.mjs",
    "scripts/font.py", "LICENSE", "notices/saxes-6.0.0.txt", "notices/unicode-data.txt"].sort();
  const inputs = await Promise.all(files.map(async name => [name, sha(await readFile(join(root, name)))]));
  return sha(JSON.stringify(inputs)).slice(0, 16);
}
