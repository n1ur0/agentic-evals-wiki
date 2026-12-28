// Hermetic validator tests: the valid fixture passes, each negative fixture
// fails with a message naming the id and the rule.  Every fixture lives under
// tools/fixtures/<case>/ and nothing here reads the real dataset.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const VALIDATE = join(HERE, "validate.mjs");
const FIXTURES = join(HERE, "fixtures");

function runValidate(dir) {
  const r = spawnSync(process.execPath, [VALIDATE], {
    env: { ...process.env, WIKI_CONTENT_DIR: dir },
    encoding: "utf8",
  });
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    lines: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split(/\r?\n/).filter(Boolean),
  };
}

test("valid fixture passes and prints the counts", () => {
  const r = runValidate(join(FIXTURES, "valid"));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /frameworks: 13 \(kinds: 4 of 4; tooling kinds: 12\)/);
  assert.match(r.stdout, /metrics: 15 \(categories: 5 of 5\)/);
  assert.match(r.stdout, /sources: 41 \(excerpts present: 41\)/);
});

const today = new Date().toISOString().slice(0, 10);

const NEGATIVES = [
  ["dropped-source-id", 'framework fw-01: rule2-resolution: source_ids entry "fw-01-s2" does not resolve to a source', 1],
  ["dropped-evidence-key", "framework fw-01: rule2-resolution: evidence.capabilities.llm_judge missing", 1],
  ["dropped-metric-evidence-key", "framework fw-01: rule2-resolution: metric_evidence.mt-01 missing", 1],
  ["broken-symmetry", 'framework fw-01: rule3-symmetry: metric_ids includes "mt-01" but metric mt-01.framework_ids does not include "fw-01"', 1],
  ["future-accessed", `source fw-01-s1: rule1-schema: accessed 2099-01-01 is in the future (today is ${today})`, 1],
  ["non-https-url", 'source fw-01-s1: rule1-schema: url must be an https URL (got "http://example.org/fw-01-s1")', 1],
  ["duplicate-id", "source fw-01-s1: rule1-schema: duplicate id", 1],
  ["formula-without-evidence", "metric mt-02: rule2-resolution: evidence.formula missing (formula is non-null)", 1],
  ["evidence-note-missing", "framework fw-01: rule2d-evidence-note: false flag(s) trajectory require evidence_note", 1],
  ["third-party-evidence", 'framework fw-01: rule6-tiers: evidence.license points at third-party source "fw-01-s1" — evidence must be official-*', 9],
  ["counts-under-minimum", "dataset frameworks: rule4-minima: count 11 < minimum 12", 1],
  ["missing-excerpt", "source fw-01-s1: rule5-hermetic: missing excerpt .sources/fw-01-s1.json", 1],
  [
    "excerpt-url-mismatch",
    'source fw-01-s1: rule5-hermetic: excerpt.url "https://example.org/some-other-page" does not match source.url "https://example.org/fw-01-s1" (normalised: "https://example.org/some-other-page" vs "https://example.org/fw-01-s1")',
    1,
  ],
];

for (const [name, expectedFirstLine, expectedErrors] of NEGATIVES) {
  test(`negative fixture ${name} exits 1 and names the id and the rule`, () => {
    const r = runValidate(join(FIXTURES, name));
    assert.notEqual(r.status, 0, `expected a non-zero exit for ${name}`);
    assert.equal(r.lines[0], expectedFirstLine);
    const ruleLines = r.lines.filter((l) => /: rule[1-6][a-z0-9]*-/.test(l));
    assert.equal(ruleLines.length, expectedErrors, r.lines.join("\n"));
    assert.match(r.stderr, /validate: FAILED/);
  });
}

function copyValid() {
  const dir = mkdtempSync(join(tmpdir(), "wiki-validate-"));
  cpSync(join(FIXTURES, "valid"), dir, { recursive: true });
  return dir;
}

test("rule2b: framework evidence id not listed in source_ids names the framework and the id", () => {
  const dir = copyValid();
  try {
    const p = join(dir, "frameworks.json");
    const doc = JSON.parse(readFileSync(p, "utf8"));
    const fw = doc.frameworks.find((f) => f.id === "fw-01");
    assert.deepEqual(fw.source_ids, ["fw-01-s1", "fw-01-s2"], "fixture precondition");
    fw.evidence.model = "mt-01-src"; // resolves to a real source, but is not in fw-01.source_ids
    writeFileSync(p, JSON.stringify(doc, null, 2) + "\n");
    const r = runValidate(dir);
    assert.equal(r.status, 1);
    const ruleLines = r.lines.filter((l) => /: rule[1-6][a-z0-9]*-/.test(l));
    assert.deepEqual(ruleLines, [
      'framework fw-01: rule2b-evidence-subset: evidence.model references source "mt-01-src" which is not listed in source_ids',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rule2b: framework metric_evidence id not listed in source_ids names the framework and the id", () => {
  const dir = copyValid();
  try {
    const p = join(dir, "frameworks.json");
    const doc = JSON.parse(readFileSync(p, "utf8"));
    const fw = doc.frameworks.find((f) => f.id === "fw-01");
    fw.metric_evidence["mt-01"] = "mt-01-src";
    writeFileSync(p, JSON.stringify(doc, null, 2) + "\n");
    const r = runValidate(dir);
    assert.equal(r.status, 1);
    const ruleLines = r.lines.filter((l) => /: rule[1-6][a-z0-9]*-/.test(l));
    assert.deepEqual(ruleLines, [
      'framework fw-01: rule2b-evidence-subset: metric_evidence.mt-01 references source "mt-01-src" which is not listed in source_ids',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rule2b: metric evidence id not listed in source_ids names the metric and the id", () => {
  const dir = copyValid();
  try {
    const p = join(dir, "metrics.json");
    const doc = JSON.parse(readFileSync(p, "utf8"));
    const metric = doc.metrics.find((m) => m.id === "mt-01");
    metric.evidence.definition = "fw-01-s1"; // resolves to a source, not in mt-01.source_ids
    writeFileSync(p, JSON.stringify(doc, null, 2) + "\n");
    const r = runValidate(dir);
    assert.equal(r.status, 1);
    const ruleLines = r.lines.filter((l) => /: rule[1-6][a-z0-9]*-/.test(l));
    assert.deepEqual(ruleLines, [
      'metric mt-01: rule2b-evidence-subset: evidence.definition references source "fw-01-s1" which is not listed in source_ids',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("excerpt with a non-200 status fails rule 5", () => {
  const dir = copyValid();
  try {
    const p = join(dir, ".sources", "fw-01-s1.json");
    const ex = JSON.parse(readFileSync(p, "utf8"));
    ex.status = 403;
    writeFileSync(p, JSON.stringify(ex, null, 2) + "\n");
    const r = runValidate(dir);
    assert.equal(r.status, 1);
    assert.equal(r.lines[0], 'source fw-01-s1: rule5-hermetic: excerpt.status is 403, rule requires 200');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("excerpt.url is compared after normaliseUrl: case, :443, utm_* and #frag still match", () => {
  const dir = copyValid();
  try {
    const p = join(dir, ".sources", "fw-01-s1.json");
    const ex = JSON.parse(readFileSync(p, "utf8"));
    ex.url = "HTTPS://Example.ORG:443/fw-01-s1/?utm_source=x&fbclid=1#section";
    writeFileSync(p, JSON.stringify(ex, null, 2) + "\n");
    const r = runValidate(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /sources: 41 \(excerpts present: 41\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("duplicate (normalised url, normalised quote) across two ids fails rule 1", () => {
  const dir = copyValid();
  try {
    const sPath = join(dir, "sources.json");
    const doc = JSON.parse(readFileSync(sPath, "utf8"));
    const first = doc.sources.find((s) => s.id === "fw-01-s1");
    const second = doc.sources.find((s) => s.id === "fw-01-s2");
    second.url = "https://EXAMPLE.org:443/fw-01-s1/?utm_source=dup#frag";
    second.quote = first.quote;
    writeFileSync(sPath, JSON.stringify(doc, null, 2) + "\n");
    const ex = JSON.parse(readFileSync(join(dir, ".sources", "fw-01-s2.json"), "utf8"));
    ex.url = second.url;
    ex.excerpt = `context. ${second.quote} context.`;
    writeFileSync(join(dir, ".sources", "fw-01-s2.json"), JSON.stringify(ex, null, 2) + "\n");
    const r = runValidate(dir);
    assert.equal(r.status, 1);
    const ruleLines = r.lines.filter((l) => /: rule[1-6][a-z0-9]*-/.test(l));
    assert.equal(ruleLines.length, 1, r.lines.join("\n"));
    assert.equal(ruleLines[0], "source fw-01-s2: rule1-schema: duplicate (normalised url, normalised quote) — already source fw-01-s1");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
