// Excerpt chrome marker sweep: every committed excerpt (content/.sources/*.json)
// must be free of the page-chrome markers in tools/excerpt-chrome-check.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHROME_MARKERS, scanExcerpt, sweepSourcesDir } from "./excerpt-chrome-check.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECK = join(HERE, "excerpt-chrome-check.mjs");
const CONTENT_DIR = join(HERE, "..", "content");
const SOURCES_DIR = join(CONTENT_DIR, ".sources");

test("excerpt chrome sweep: no committed excerpt carries a page-chrome marker", () => {
  const { files, hits } = sweepSourcesDir(SOURCES_DIR);
  assert.ok(files > 0, "content/.sources must have excerpts");
  assert.deepEqual(hits, [], hits.map((h) => `${h.id}: ${h.marker} — ${h.context}`).join("\n"));
});

test("excerpt chrome sweep: each marker matches the chrome it is meant to catch", () => {
  const samples = {
    "Copy page": "Next section Copy page The quoted sentence.",
    "Copy Markdown": "Copy MarkdownOpen The quoted sentence.",
    "On this page": "On this page Overview The quoted sentence.",
    "Next steps": "Next steps Observe The quoted sentence.",
    "View source / Report an issue": "View source Report an issue The quoted sentence.",
    "Skip to main content": "Skip to main content The quoted sentence.",
    "GitHub blob file header": "README.md History 101 lines (60 loc) · 6.31 KB README.md 101 lines (60 loc) · 6.31 KB Raw OpenAI Evals",
    "AWS markdown-version banner": "View a markdown version of this page DocumentationAmazon Bedrock AgentCoreDeveloper Guide Built-in evaluators",
    "AWS docs breadcrumb banner": "DocumentationAmazon Bedrock AgentCoreDeveloper Guide Built-in evaluators",
  };
  for (const [marker] of CHROME_MARKERS) {
    assert.ok(marker in samples, `no sample for marker ${marker}`);
    const hits = scanExcerpt("s-x", samples[marker]);
    assert.ok(hits.some((h) => h.marker === marker), `marker ${marker} did not fire`);
  }
});

test("excerpt chrome sweep: a clean excerpt with quote words like Raw or History does not fire", () => {
  const clean =
    "The quoted sentence mentions Raw data, the History feature and Documentation in prose, and names LICENSE.md once.";
  assert.deepEqual(scanExcerpt("s-clean", clean), []);
});

test("excerpt chrome sweep: the CLI exits 0 and prints the sweep line", () => {
  const r = spawnSync(process.execPath, [CHECK, CONTENT_DIR], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /excerpt chrome sweep: \d+ excerpts, \d+ markers, 0 hits/);
});
