// Rule 2d: a framework with any false capability flag (capabilities.agents ===
// "none", or capabilities.trajectory / llm_judge / human_eval === false) must
// carry a top-level non-empty evidence_note.  agents: "partial" alone does not
// trigger it; a framework with only truthy flags needs no note.  Two committed
// fixtures prove the exit codes; the rest copy tools/fixtures/valid to a tmp
// dir and mutate one framework.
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
const VALID = join(FIXTURES, "valid");
const RULE_LINE = /: rule[1-6][a-z0-9]*-/;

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
  const dir = mkdtempSync(join(tmpdir(), "wiki-2d-"));
  try {
    cpSync(VALID, dir, { recursive: true });
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function editFramework(dir, fwId, mutate) {
  const p = join(dir, "frameworks.json");
  const doc = JSON.parse(readFileSync(p, "utf8"));
  const fw = doc.frameworks.find((f) => f.id === fwId);
  assert.ok(fw, `fixtures/valid has framework ${fwId}`);
  mutate(fw);
  writeFileSync(p, `${JSON.stringify(doc, null, 2)}\n`);
}

test("fixture evidence-note-missing exits 1 naming the framework and the false flag", () => {
  const r = runValidate(join(FIXTURES, "evidence-note-missing"));
  assert.equal(r.status, 1, r.stdout);
  assert.equal(r.lines[0], "framework fw-01: rule2d-evidence-note: false flag(s) trajectory require evidence_note");
  const ruleLines = r.lines.filter((l) => RULE_LINE.test(l));
  assert.equal(ruleLines.length, 1, r.lines.join("\n"));
  assert.match(r.stderr, /validate: FAILED/);
});

test("fixture evidence-note-present exits 0", () => {
  const r = runValidate(join(FIXTURES, "evidence-note-present"));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /frameworks: 13 \(kinds: 4 of 4; tooling kinds: 12\)/);
});

test("valid fixture: only truthy flags and no evidence_note passes", () => {
  const r = runValidate(VALID);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.lines.filter((l) => /rule2d-evidence-note/.test(l)).length, 0);
});

test("agents: none with no note fails rule 2d naming agents=none", () => {
  withValidCopy((dir) => {
    editFramework(dir, "fw-01", (fw) => {
      fw.capabilities.agents = "none";
      delete fw.evidence_note;
    });
    const r = runValidate(dir);
    assert.equal(r.status, 1, r.stdout);
    assert.equal(r.lines[0], "framework fw-01: rule2d-evidence-note: false flag(s) agents=none require evidence_note");
  });
});

test("agents: partial alone does not trigger rule 2d", () => {
  withValidCopy((dir) => {
    editFramework(dir, "fw-01", (fw) => {
      fw.capabilities.agents = "partial";
      assert.deepEqual(
        [fw.capabilities.trajectory, fw.capabilities.llm_judge, fw.capabilities.human_eval],
        [true, true, true],
        "fixture precondition",
      );
      delete fw.evidence_note;
    });
    const r = runValidate(dir);
    assert.equal(r.status, 0, r.stderr);
  });
});

test("multiple false flags are named in capability order: agents, trajectory, llm_judge, human_eval", () => {
  withValidCopy((dir) => {
    editFramework(dir, "fw-01", (fw) => {
      fw.capabilities = { agents: "none", trajectory: false, llm_judge: true, human_eval: false };
    });
    const r = runValidate(dir);
    assert.equal(r.status, 1, r.stdout);
    assert.equal(
      r.lines[0],
      "framework fw-01: rule2d-evidence-note: false flag(s) agents=none, trajectory, human_eval require evidence_note",
    );
    const ruleLines = r.lines.filter((l) => RULE_LINE.test(l));
    assert.equal(ruleLines.length, 1, r.lines.join("\n"));
  });
});

test("a blank evidence_note still fails rule 2d (rule 1 reports the bad value too)", () => {
  withValidCopy((dir) => {
    editFramework(dir, "fw-01", (fw) => {
      fw.capabilities.human_eval = false;
      fw.evidence_note = "   ";
    });
    const r = runValidate(dir);
    assert.equal(r.status, 1, r.stdout);
    const ruleLines = r.lines.filter((l) => RULE_LINE.test(l));
    assert.deepEqual(ruleLines, [
      'framework fw-01: rule1-schema: evidence_note must be a non-empty string (got "   ")',
      "framework fw-01: rule2d-evidence-note: false flag(s) human_eval require evidence_note",
    ]);
  });
});

test("evidence_note over the 600-char cap fails rule 1 (cap is owned by rule 1)", () => {
  withValidCopy((dir) => {
    editFramework(dir, "fw-01", (fw) => {
      fw.capabilities.llm_judge = false;
      fw.evidence_note = "x".repeat(601);
    });
    const r = runValidate(dir);
    assert.equal(r.status, 1, r.stdout);
    const ruleLines = r.lines.filter((l) => RULE_LINE.test(l));
    assert.deepEqual(ruleLines, ["framework fw-01: rule1-schema: evidence_note is 601 chars, cap is 600"]);
  });
});

test("evidence_note at the 600-char boundary with a false flag passes", () => {
  withValidCopy((dir) => {
    editFramework(dir, "fw-01", (fw) => {
      fw.capabilities.llm_judge = false;
      fw.evidence_note = "x".repeat(600);
    });
    const r = runValidate(dir);
    assert.equal(r.status, 0, r.stderr);
  });
});

test("evidence_note present with every flag false passes", () => {
  withValidCopy((dir) => {
    editFramework(dir, "fw-01", (fw) => {
      fw.capabilities = { agents: "none", trajectory: false, llm_judge: false, human_eval: false };
      fw.evidence_note = "No capability is advertised: the official page only documents the harness.";
    });
    const r = runValidate(dir);
    assert.equal(r.status, 0, r.stderr);
  });
});
