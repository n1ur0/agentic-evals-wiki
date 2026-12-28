// tools/version.mjs — the tools fingerprint recorded in the build manifest.
//
// toolsVersion() = sha256 hex over the bytes of every tools/*.mjs concatenated
// in sorted-filename order.  build.mjs records it; QA recomputes it on the
// frozen SHA and must get the same value.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TOOLS_DIR = dirname(fileURLToPath(import.meta.url));

export function toolsVersion(dir = TOOLS_DIR) {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".mjs") && statSync(join(dir, f)).isFile())
    .sort();
  const hash = createHash("sha256");
  for (const f of files) hash.update(readFileSync(join(dir, f)));
  return hash.digest("hex");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(toolsVersion());
}
