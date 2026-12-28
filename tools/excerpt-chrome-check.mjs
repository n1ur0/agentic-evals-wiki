#!/usr/bin/env node
// tools/excerpt-chrome-check.mjs — sweep every committed excerpt
// (content/.sources/*.json) for page chrome that leaked into the ±200 window.
//
//   node tools/excerpt-chrome-check.mjs [contentDir]   # default $WIKI_CONTENT_DIR or ./content
//
// Exit 0 when no excerpt carries a marker, 1 when one does; each hit is printed
// as `<id>: <marker> — <context>`, then the summary line.
//
// Markers are chrome phrases, not bare words: bare "Raw", "History" or
// "Documentation" occur legitimately inside quotes and inside pre-existing
// fallback excerpts (a GitHub code blob whose aria-hidden code is dropped from
// the reduced rendering falls back to the full text).  So the GitHub blob file
// header is matched by its run-together signature (`<file>.md History <n>
// lines …`) and the AWS docs banner by its own wording and the concatenated
// breadcrumb (`DocumentationAmazon …`).
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const CHROME_MARKERS = [
  // docs-site chrome around the quote (83fdbf8 set)
  ["Copy page", /Copy page/],
  ["Copy Markdown", /Copy Markdown/],
  ["On this page", /On this page/],
  ["Next steps", /Next steps/],
  ["View source / Report an issue", /View source|Report an issue/],
  ["Skip to main content", /Skip to main content/],
  // GitHub blob file header, AWS docs banner + breadcrumb run (v3 additions)
  ["GitHub blob file header", /[A-Za-z0-9._-]+\.md History \d+ lines/],
  ["AWS markdown-version banner", /View a markdown version/],
  ["AWS docs breadcrumb banner", /DocumentationAmazon/],
];

// All marker hits for one excerpt: [{ id, marker, context }].
export function scanExcerpt(id, excerpt) {
  const hits = [];
  const text = typeof excerpt === "string" ? excerpt : "";
  for (const [marker, re] of CHROME_MARKERS) {
    const m = re.exec(text);
    if (!m) continue;
    const from = Math.max(0, m.index - 30);
    hits.push({ id, marker, context: text.slice(from, m.index + m[0].length + 30) });
  }
  return hits;
}

// Sweep every <sourcesDir>/*.json; returns { files, hits }.
export function sweepSourcesDir(sourcesDir) {
  const files = readdirSync(sourcesDir).filter((f) => f.endsWith(".json")).sort();
  const hits = [];
  for (const file of files) {
    const doc = JSON.parse(readFileSync(join(sourcesDir, file), "utf8"));
    const id = doc.id ?? file.replace(/\.json$/, "");
    hits.push(...scanExcerpt(id, doc.excerpt));
  }
  return { files: files.length, hits };
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]).toLowerCase() === resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (invokedDirectly) {
  const positional = process.argv.slice(2).find((a) => !a.startsWith("--"));
  const contentDir = resolve(process.cwd(), positional || process.env.WIKI_CONTENT_DIR || "content");
  const { files, hits } = sweepSourcesDir(join(contentDir, ".sources"));
  for (const h of hits) console.log(`${h.id}: ${h.marker} — ${JSON.stringify(h.context)}`);
  console.log(
    `excerpt chrome sweep: ${files} excerpts, ${CHROME_MARKERS.length} markers, ${hits.length} hit${hits.length === 1 ? "" : "s"}`,
  );
  process.exit(hits.length === 0 ? 0 : 1);
}
