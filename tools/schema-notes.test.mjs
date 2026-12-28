// Optional free-text note fields: evidence_note (framework) and formula_note
// (metric or source).  Strings are accepted; every non-string or empty value is
// rejected under rule 1 with the entry id in the message.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const VALIDATE = join(HERE, "validate.mjs");
const VALID = join(HERE, "fixtures", "valid");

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

function withValidCopy(fn) {
  const dir = mkdtempSync(join(tmpdir(), "wiki-notes-"));
  try {
    cpSync(VALID, dir, { recursive: true });
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function editJson(dir, file, mutate) {
  const p = join(dir, file);
  const doc = JSON.parse(readFileSync(p, "utf8"));
  mutate(doc);
  writeFileSync(p, `${JSON.stringify(doc, null, 2)}\n`);
}

test("valid fixture without notes still passes", () => {
  withValidCopy((dir) => {
    const r = runValidate(dir);
    assert.equal(r.status, 0, r.stderr);
  });
});

test("evidence_note on a framework and formula_note on a metric and a source are accepted", () => {
  withValidCopy((dir) => {
    editJson(dir, "frameworks.json", (doc) => {
      doc.frameworks[0].evidence_note = "Indirect: no official sentence states the negative; the cited page is the only official page.";
    });
    editJson(dir, "metrics.json", (doc) => {
      doc.metrics[0].formula_note = "The estimator appears in Figure 3 of the paper.";
    });
    editJson(dir, "sources.json", (doc) => {
      doc.sources[0].formula_note = "The formula is displayed in the bottom-right column of page 2.";
    });
    const r = runValidate(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /frameworks: 13 \(kinds: 4 of 4; tooling kinds: 12\)/);
  });
});

const BAD_VALUES = [
  ["number", 42, "42"],
  ["boolean", true, "true"],
  ["null", null, "null"],
  ["object", { text: "note" }, '{"text":"note"}'],
  ["array", ["note"], '["note"]'],
  ["empty string", "", '""'],
  ["whitespace string", "   ", '"   "'],
];

const TARGETS = [
  ["framework", "frameworks.json", "frameworks", "fw-01", "evidence_note"],
  ["metric", "metrics.json", "metrics", "mt-01", "formula_note"],
  ["source", "sources.json", "sources", "fw-01-s1", "formula_note"],
];

for (const [kind, file, listKey, id, field] of TARGETS) {
  for (const [label, value, printed] of BAD_VALUES) {
    test(`${field} on ${kind} ${id} rejects a ${label} value under rule 1`, () => {
      withValidCopy((dir) => {
        editJson(dir, file, (doc) => {
          const entry = doc[listKey].find((item) => item.id === id);
          assert.ok(entry, `${listKey} fixture has ${id}`);
          entry[field] = value;
        });
        const r = runValidate(dir);
        assert.notEqual(r.status, 0, `expected a non-zero exit for ${label}`);
        assert.equal(r.lines[0], `${kind} ${id}: rule1-schema: ${field} must be a non-empty string (got ${printed})`);
        const ruleLines = r.lines.filter((l) => /: rule[1-6]-/.test(l));
        assert.equal(ruleLines.length, 1, r.lines.join("\n"));
        assert.match(r.stderr, /validate: FAILED/);
      });
    });
  }

  test(`${field} on ${kind} ${id} rejects a value over the 600-char cap`, () => {
    withValidCopy((dir) => {
      editJson(dir, file, (doc) => {
        const entry = doc[listKey].find((item) => item.id === id);
        entry[field] = "x".repeat(601);
      });
      const r = runValidate(dir);
      assert.notEqual(r.status, 0);
      assert.equal(r.lines[0], `${kind} ${id}: rule1-schema: ${field} is 601 chars, cap is 600`);
    });
  });
}
