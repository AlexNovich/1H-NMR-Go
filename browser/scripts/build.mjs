import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { buildIdentity } from "./build-inputs.mjs";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const sha = (bytes, encoding = "hex") => createHash("sha256").update(bytes).digest(encoding);
const config = {
  platform: "browser", format: "iife", target: "es2022", bundle: true,
  minify: true, write: false, legalComments: "inline", logLevel: "warning",
};
const python = process.env.NMR_FONT_PYTHON || "python3";
const fontInfo = JSON.parse(execFileSync(python, ["scripts/font.py"], { encoding: "utf8" }));
const font = await readFile(fontInfo.font);
const license = await readFile(fontInfo.license);
if (sha(font) !== "3fdf69cabf06049ea70a00b5919340e2ce1e6d02b0cc3c4b44fb6801bd1e0d22" ||
    sha(license) !== "d75938dec098f06f0ac3c00853065d94f020be1c3c62ef1dc2975ba15b4d9b0e") {
  throw new Error("The print font or notice does not match the reviewed Matplotlib distribution.");
}
const identity = await buildIdentity(process.cwd());
const worker = (await build({ ...config, entryPoints: ["src/worker.ts"] })).outputFiles[0].text;
const script = (await build({
  ...config, entryPoints: ["src/ui/main.ts"], define: {
    BUNDLED_WORKER: JSON.stringify(worker),
    BUILD_ID: JSON.stringify(identity),
    PRINT_GLYPHS: JSON.stringify(fontInfo.glyphs),
  },
})).outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const style = ('@font-face{font-family:"DejaVu Sans";src:url(data:font/ttf;base64,' +
  font.toString("base64") + ') format("truetype");font-display:block}\n' +
  await readFile("src/ui/workbench.css", "utf8")).replace(/<\/style/gi, "<\\/style");
const template = await readFile("src/ui/page.html", "utf8");
const escape = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const notices = await Promise.all([
  ["Application", "LICENSE"],
  ["saxes", "notices/saxes-6.0.0.txt"],
  ["xmlchars", "node_modules/xmlchars/LICENSE"],
  ["Unicode case folding data", "notices/unicode-data.txt"],
].map(async ([label, path]) => label + "\n" + await readFile(path, "utf8")));
const csp = [
  "default-src 'none'", "connect-src 'none'", "object-src 'none'", "base-uri 'none'",
  "form-action 'none'", "worker-src blob:", "font-src data:", "img-src data:",
  "script-src 'sha256-" + sha(script, "base64") + "'",
  "style-src 'sha256-" + sha(style, "base64") + "'",
].join("; ");
const replacements = { CSP: csp, BUILD: identity, SCRIPT: script, STYLE: style, NOTICES: escape([...notices, "DejaVu Sans\n" + license].join("\n\n")) };
const html = template.replace(/<!-- (CSP|BUILD|SCRIPT|STYLE|NOTICES) -->/g, (_, key) => replacements[key]);
if (await buildIdentity(process.cwd()) !== identity) throw new Error("Build inputs changed during bundling. Rebuild from a stable tree.");
await mkdir("dist", { recursive: true });
await writeFile("dist/1H-NMR-Go.html", html);
console.log("dist/1H-NMR-Go.html", Buffer.byteLength(html), "bytes", sha(html), identity);
