// tools/version.mjs — the tools fingerprint recorded in the build manifest.
//
// toolsVersion() = sha256 hex over every tools/*.mjs, concatenated in
// sorted-filename order. Before hashing, each file is decoded as UTF-8, a
// single leading U+FEFF is stripped, and CRLF is folded to LF. A checkout or
// an editor that rewrites line endings must not change dist/manifest.json.
// build.mjs records the digest; QA recomputes it on the frozen SHA.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TOOLS_DIR = dirname(fileURLToPath(import.meta.url));

export function normaliseToolSource(buf) {
  const text = Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf);
  const stripped = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return stripped.replaceAll("\r\n", "\n");
}

export function toolsVersion(dir = TOOLS_DIR) {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".mjs") && statSync(join(dir, f)).isFile())
    .sort();
  const hash = createHash("sha256");
  for (const f of files) hash.update(normaliseToolSource(readFileSync(join(dir, f))));
  return hash.digest("hex");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(toolsVersion());
}
