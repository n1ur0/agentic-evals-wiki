#!/usr/bin/env node
// tools/verify-sources.mjs — live, READ-ONLY quote verification.
//
//   node tools/verify-sources.mjs [contentDir]      # default $WIKI_CONTENT_DIR or ./content
//
// Fetches every unique normalised URL once, classifies every source, prints the
// full report (`id | url | status | class | date`) and only then exits.  A
// source whose quote matches only hidden containers (not rendered text) is
// classified quote-missing: right after its report line verify prints
// `id | quote-missing (hidden-only: <container>)` and exits 1.  It never writes
// a file: excerpts are produced by tools/fetch-sources.mjs.
//
// Exit codes (precedence 1 > 3 > 2 decides which single code is printed;
// every line is reported regardless):
//   0 all quotes verified · 1 quote-missing · 3 HTTP status · 2 network error
import { exitCodeFor, hiddenOnlyLine, reportLine, resolveContentDir, summaryLine, verifySources } from "./sources-core.mjs";

const contentDir = resolveContentDir();

let results;
try {
  results = await verifySources({
    contentDir,
    onSource: (r) => {
      console.log(reportLine(r));
      const ho = hiddenOnlyLine(r);
      if (ho) console.log(ho);
    },
  });
} catch (e) {
  console.error(`verify-sources: cannot verify ${contentDir}: ${e.message}`);
  process.exit(1);
}

const code = exitCodeFor(results);
console.log(summaryLine("verify-sources", results, code));
if (code !== 0) {
  const failed = results.filter((r) => r.cls !== "ok");
  console.log(`verify-sources: failed ids: ${failed.map((r) => r.id).join(", ")}`);
}
process.exit(code);
