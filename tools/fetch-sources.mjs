#!/usr/bin/env node
// tools/fetch-sources.mjs — live quote check that WRITES the committed excerpts.
//
//   node tools/fetch-sources.mjs [contentDir]       # default $WIKI_CONTENT_DIR or ./content
//
// Writes <CONTENT_DIR>/.sources/<id>.json = { url, fetchedAt, rendering, status,
// excerpt } ONLY when the fetch returned 200 and the normalised quote is
// contained in the page text.  On any failure that source's excerpt is left
// untouched (never overwritten with a failure) and reported.  Shares all
// fetch/classify/normalise code with verify-sources.mjs (tools/sources-core.mjs).
//
// Exit codes: 0 all verified · 1 quote-missing · 3 HTTP status · 2 network error
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exitCodeFor, reportLine, resolveContentDir, summaryLine, today, verifySources } from "./sources-core.mjs";

const contentDir = resolveContentDir();
const outDir = join(contentDir, ".sources");
const date = today();

let results;
try {
  results = await verifySources({ contentDir });
} catch (e) {
  console.error(`fetch-sources: cannot verify ${contentDir}: ${e.message}`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
let written = 0;
const keptOld = [];
for (const r of results) {
  console.log(reportLine(r, date));
  if (r.cls !== "ok" || !r.excerpt) {
    keptOld.push(r.id);
    continue;
  }
  const record = { url: r.url, fetchedAt: date, rendering: r.rendering, status: r.status, excerpt: r.excerpt };
  writeFileSync(join(outDir, `${r.id}.json`), JSON.stringify(record, null, 2) + "\n");
  written++;
}

console.log(`fetch-sources: written ${written} / kept-old ${keptOld.length}${keptOld.length ? ` (${keptOld.join(", ")})` : ""}`);
const code = exitCodeFor(results);
console.log(summaryLine("fetch-sources", results, code));
process.exit(code);
