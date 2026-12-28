#!/usr/bin/env node
// tools/fetch-sources.mjs — live quote check that WRITES the committed excerpts.
//
//   node tools/fetch-sources.mjs [contentDir]       # default $WIKI_CONTENT_DIR or ./content
//
// Writes <CONTENT_DIR>/.sources/<id>.json = { url, fetchedAt, rendering,
// status, excerpt, variant? } ONLY when the fetch returned 200 and the
// normalised quote is contained in the rendered page text.  `variant` is
// recorded for PDF sources (layout | plain) — the extraction path that matched
// — and for GitHub blob payload matches (rendering "script-payload"):
// "blob-json-only" when the page carries no rendered line markup, else
// "blob-rendered-span-split" (rendered lines present; the payload won because
// the every-tag stripper splits syntax-highlight spans).  The excerpt window
// for such a match is cut from the payload's rawLines (the file's text); see
// sources-core.mjs.
// On any failure that source's excerpt is left untouched (never overwritten
// with a failure) and reported.  A quote that matches only hidden containers
// (display:none panel, <template>, <head>, ...) is NOT rendered text: it is
// classified quote-missing and never written.
//
// Idempotent on re-run: when the committed excerpt already has the same url,
// rendering, variant and excerpt text and still contains the quote (and a
// valid fetchedAt), the file is left byte-identical — fetchedAt is preserved.
// A file is rewritten only when the rendering, variant or excerpt text would
// change (or the file is missing / unreadable / lacks the quote).
// The closing report is `written N / unchanged M / kept-old K (ids)` so a
// freeze can tell "no change" (unchanged) from "failure" (kept-old).
//
// Every source id must match ^[a-z0-9]+(-[a-z0-9]+)*$ BEFORE anything is
// fetched or written: an id like `../../escaped` is rejected (exit 1) so no
// write can escape .sources/.
// Shares all fetch/classify/normalise code with verify-sources.mjs (tools/sources-core.mjs).
//
// Exit codes: 0 all verified · 1 quote-missing / invalid source id · 3 HTTP status · 2 network error
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { containsQuote } from "./normalise.mjs";
import {
  exitCodeFor,
  hiddenOnlyLine,
  isSafeId,
  loadSources,
  reportLine,
  resolveContentDir,
  summaryLine,
  today,
  verifySources,
} from "./sources-core.mjs";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function readExcerpt(file) {
  if (!existsSync(file)) return null;
  try {
    const ex = JSON.parse(readFileSync(file, "utf8"));
    return ex && typeof ex === "object" && !Array.isArray(ex) ? ex : null;
  } catch {
    return null;
  }
}

// True when the committed excerpt is exactly what this fetch would write, so
// the file can be left untouched (fetchedAt preserved).
function isUnchanged(ex, r, quote) {
  if (!ex) return false;
  if (ex.url !== r.url) return false;
  if (ex.rendering !== r.rendering) return false;
  if (ex.variant !== r.variant) return false;
  if (ex.status !== r.status) return false;
  if (typeof ex.fetchedAt !== "string" || !DATE_RE.test(ex.fetchedAt)) return false;
  if (typeof ex.excerpt !== "string" || ex.excerpt !== r.excerpt) return false;
  return containsQuote(ex.excerpt, quote);
}

const contentDir = resolveContentDir();
const outDir = join(contentDir, ".sources");
const date = today();

let sources;
let results;
try {
  // Path guard: reject unsafe ids before any fetch or write.
  sources = loadSources(contentDir);
  const badIds = sources.map((s) => (s && typeof s === "object" ? s.id : undefined)).filter((id) => !isSafeId(id));
  if (badIds.length > 0) {
    for (const id of badIds) {
      console.error(`fetch-sources: invalid source id ${JSON.stringify(id)} — must match ^[a-z0-9]+(-[a-z0-9]+)*$; refusing to write`);
    }
    process.exit(1);
  }
  results = await verifySources({ contentDir });
} catch (e) {
  console.error(`fetch-sources: cannot verify ${contentDir}: ${e.message}`);
  process.exit(1);
}
const quoteById = new Map(sources.filter((s) => s && typeof s === "object").map((s) => [s.id, s.quote]));

mkdirSync(outDir, { recursive: true });
let written = 0;
let unchanged = 0;
const keptOld = [];
for (const r of results) {
  console.log(reportLine(r, date));
  const ho = hiddenOnlyLine(r);
  if (ho) console.log(ho);
  if (r.cls !== "ok" || !r.excerpt) {
    keptOld.push(r.id);
    continue;
  }
  if (!isSafeId(r.id)) {
    console.error(`fetch-sources: invalid source id ${JSON.stringify(r.id)} — must match ^[a-z0-9]+(-[a-z0-9]+)*$; refusing to write`);
    process.exit(1);
  }
  const file = join(outDir, `${r.id}.json`);
  if (isUnchanged(readExcerpt(file), r, quoteById.get(r.id))) {
    unchanged++;
    continue;
  }
  const record = { url: r.url, fetchedAt: date, rendering: r.rendering, status: r.status, excerpt: r.excerpt };
  if (r.variant) record.variant = r.variant;
  writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
  written++;
}

console.log(
  `fetch-sources: written ${written} / unchanged ${unchanged} / kept-old ${keptOld.length}${keptOld.length ? ` (${keptOld.join(", ")})` : ""}`,
);
const code = exitCodeFor(results);
console.log(summaryLine("fetch-sources", results, code));
process.exit(code);
