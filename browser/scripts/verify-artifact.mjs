import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const html = await readFile(process.argv[2] || "dist/1H-NMR-Go.html", "utf8");
const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1];
assert.ok(csp?.includes("default-src 'none'") && csp.includes("connect-src 'none'"));
const hash = text => createHash("sha256").update(text).digest("base64");
for (const tag of ["script", "style"]) {
  const matches = [...html.matchAll(new RegExp("<" + tag + "([^>]*)>([\\s\\S]*?)</" + tag + ">", "gi"))];
  assert.equal(matches.length, 1);
  assert.equal(matches[0][1], "");
  assert.ok(csp.includes(tag + "-src 'sha256-" + hash(matches[0][2]) + "'"));
}
const staticMarkup = html.replace(/<script>[\s\S]*?<\/script>/, "").replace(/<style>[\s\S]*?<\/style>/, "");
assert.doesNotMatch(staticMarkup, /\b(?:src|srcset|href|action)\s*=\s*["'](?!data:)[^"']+/i);
assert.doesNotMatch(html, /sourceMappingURL=|\/home\/pi\/|\b(?:fetch\(|XMLHttpRequest|WebSocket\(|sendBeacon\()/);
assert.match(html, /data:font\/ttf;base64,/);
console.log("Artifact CSP, embedded font and static references verified.");
