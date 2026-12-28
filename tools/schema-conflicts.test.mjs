// Rule 2c: optional framework.conflicts array — "sources disagree" is an
// explicit, validated field so the site never infers a conflict from prose.
// Every negative asserts the error code rule2c-conflicts, the framework id,
// the entry index (conflicts[i]) and the offending value.  Hermetic: each test
// copies tools/fixtures/valid to a tmp dir and mutates one record.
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
  const dir = mkdtempSync(join(tmpdir(), "wiki-conflicts-"));
  try {
    cpSync(VALID, dir, { recursive: true });
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function editFrameworks(dir, mutate) {
  const p = join(dir, "frameworks.json");
  const doc = JSON.parse(readFileSync(p, "utf8"));
  mutate(doc);
  writeFileSync(p, `${JSON.stringify(doc, null, 2)}\n`);
}

function setConflicts(dir, fwId, conflicts) {
  editFrameworks(dir, (doc) => {
    const fw = doc.frameworks.find((f) => f.id === fwId);
    assert.ok(fw, `fixtures/valid has framework ${fwId}`);
    fw.conflicts = conflicts;
  });
}

// Phoenix shape: the licence field, two official-tier source ids that are in
// the framework's source_ids, and a note saying what each side claims.
const phoenixNote =
  "The docs call the platform open-source; the LICENSE file quotes Elastic License 2.0. The catalogue records Elastic-2.0.";

function conflict(overrides = {}) {
  return {
    field: "license",
    source_ids: ["fw-01-s1", "fw-01-s2"],
    note: phoenixNote,
    ...overrides,
  };
}

test("fixture with no conflicts still passes (key absent)", () => {
  withValidCopy((dir) => {
    const r = runValidate(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /frameworks: 13 \(kinds: 4 of 4; tooling kinds: 12\)/);
  });
});

test("Phoenix-shaped conflict (license, two official ids, note) passes", () => {
  withValidCopy((dir) => {
    setConflicts(dir, "fw-01", [conflict()]);
    const r = runValidate(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /frameworks: 13 \(kinds: 4 of 4; tooling kinds: 12\)/);
    assert.match(r.stdout, /metrics: 15 \(categories: 5 of 5\)/);
    assert.match(r.stdout, /sources: 41 \(excerpts present: 41\)/);
  });
});

test("null-valued final key and dotted paths resolve (repo is null; capabilities.agents is dotted)", () => {
  withValidCopy((dir) => {
    setConflicts(dir, "fw-01", [
      conflict({ field: "repo" }),
      conflict({ field: "capabilities.agents" }),
    ]);
    const r = runValidate(dir);
    assert.equal(r.status, 0, r.stderr);
  });
});

const NEGATIVES = [
  [
    "empty array",
    "fw-01",
    (fw) => {
      fw.conflicts = [];
    },
    "framework fw-01: rule2c-conflicts: conflicts must be a non-empty array (got [])",
  ],
  [
    "null",
    "fw-01",
    (fw) => {
      fw.conflicts = null;
    },
    "framework fw-01: rule2c-conflicts: conflicts must be a non-empty array (got null)",
  ],
  [
    "non-array string",
    "fw-01",
    (fw) => {
      fw.conflicts = "license";
    },
    'framework fw-01: rule2c-conflicts: conflicts must be a non-empty array (got "license")',
  ],
  [
    "entry with an unknown key",
    "fw-01",
    (fw) => {
      fw.conflicts = [conflict({ severity: "high" })];
    },
    'framework fw-01: rule2c-conflicts: conflicts[0] has unknown key "severity"',
  ],
  [
    "entry missing a required key",
    "fw-01",
    (fw) => {
      const { note, ...entry } = conflict();
      fw.conflicts = [entry];
    },
    "framework fw-01: rule2c-conflicts: conflicts[0].note missing",
  ],
  [
    "non-object entry",
    "fw-01",
    (fw) => {
      fw.conflicts = [null];
    },
    "framework fw-01: rule2c-conflicts: conflicts[0] must be an object (got null)",
  ],
  [
    "source_ids with 1 id",
    "fw-01",
    (fw) => {
      fw.conflicts = [conflict({ source_ids: ["fw-01-s1"] })];
    },
    'framework fw-01: rule2c-conflicts: conflicts[0].source_ids must have at least 2 ids (got ["fw-01-s1"])',
  ],
  [
    "duplicate source ids",
    "fw-01",
    (fw) => {
      fw.conflicts = [conflict({ source_ids: ["fw-01-s1", "fw-01-s1"] })];
    },
    'framework fw-01: rule2c-conflicts: conflicts[0].source_ids[1] "fw-01-s1" is a duplicate id',
  ],
  [
    "id not in framework.source_ids",
    "fw-01",
    (fw) => {
      fw.conflicts = [conflict({ source_ids: ["fw-01-s1", "fw-02-s1"] })];
    },
    'framework fw-01: rule2c-conflicts: conflicts[0].source_ids[1] "fw-02-s1" is not listed in framework source_ids',
  ],
  [
    "id whose source.tier is not official",
    "fw-13",
    (fw) => {
      fw.conflicts = [conflict({ source_ids: ["fw-13-s1", "fw-13-s2"] })];
    },
    'framework fw-13: rule2c-conflicts: conflicts[0].source_ids[1] "fw-13-s2" has tier "third-party" — must be one of official-docs | official-repo | official-blog',
  ],
  [
    "field path that does not resolve",
    "fw-01",
    (fw) => {
      fw.conflicts = [conflict({ field: "licence" })];
    },
    'framework fw-01: rule2c-conflicts: conflicts[0].field "licence" does not resolve on the framework record',
  ],
  [
    "field path with an unknown nested key",
    "fw-01",
    (fw) => {
      fw.conflicts = [conflict({ field: "capabilities.missing" })];
    },
    'framework fw-01: rule2c-conflicts: conflicts[0].field "capabilities.missing" does not resolve on the framework record',
  ],
  [
    "field path whose intermediate segment is not an object",
    "fw-01",
    (fw) => {
      fw.conflicts = [conflict({ field: "license.length" })];
    },
    'framework fw-01: rule2c-conflicts: conflicts[0].field "license.length" does not resolve on the framework record',
  ],
  [
    "duplicate field within one framework",
    "fw-01",
    (fw) => {
      fw.conflicts = [conflict(), conflict({ field: "license", source_ids: ["fw-01-s1", "fw-01-s2"] })];
    },
    'framework fw-01: rule2c-conflicts: conflicts[1].field "license" is a duplicate (already conflicts[0])',
  ],
  [
    "empty note",
    "fw-01",
    (fw) => {
      fw.conflicts = [conflict({ note: "" })];
    },
    'framework fw-01: rule2c-conflicts: conflicts[0].note must be a non-empty string (got "")',
  ],
  [
    "note > 600 chars",
    "fw-01",
    (fw) => {
      fw.conflicts = [conflict({ note: "x".repeat(601) })];
    },
    `framework fw-01: rule2c-conflicts: conflicts[0].note is 601 chars, cap is 600 (got "${"x".repeat(601)}")`,
  ],
  [
    "field > 80 chars",
    "fw-01",
    (fw) => {
      fw.conflicts = [conflict({ field: "a".repeat(81) })];
    },
    `framework fw-01: rule2c-conflicts: conflicts[0].field is 81 chars, cap is 80 (got "${"a".repeat(81)}")`,
  ],
];

for (const [name, fwId, mutate, expected] of NEGATIVES) {
  test(`rule2c: ${name} — error names framework ${fwId}, entry index and offending value`, () => {
    withValidCopy((dir) => {
      editFrameworks(dir, (doc) => {
        const fw = doc.frameworks.find((f) => f.id === fwId);
        assert.ok(fw, `fixtures/valid has framework ${fwId}`);
        mutate(fw);
      });
      const r = runValidate(dir);
      assert.equal(r.status, 1, `expected exit 1 for ${name}`);
      const ruleLines = r.lines.filter((l) => /: rule[1-6][a-z0-9]*-/.test(l));
      assert.equal(ruleLines.length, 1, r.lines.join("\n"));
      assert.equal(ruleLines[0], expected);
      assert.match(ruleLines[0], /: rule2c-conflicts: /);
      assert.ok(ruleLines[0].startsWith(`framework ${fwId}: `), ruleLines[0]);
      if (ruleLines[0].includes("conflicts[")) {
        assert.match(ruleLines[0], /conflicts\[\d+\]/);
      }
      assert.match(r.stderr, /validate: FAILED/);
    });
  });
}
