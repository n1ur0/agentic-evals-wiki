// Budget measurement tests: zlib.gzipSync default level, per class, over-budget
// exits non-zero (JS > 0 B, fonts > 0 B, CSS gzip > 100 KB).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { budgetViolations, measureDir } from "./budgets.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BUDGETS = join(HERE, "budgets.mjs");

function tempDist() {
  const dir = mkdtempSync(join(tmpdir(), "wiki-budgets-"));
  mkdirSync(join(dir, "assets"), { recursive: true });
  return dir;
}

function run(dir) {
  const r = spawnSync(process.execPath, [BUDGETS, dir], { encoding: "utf8" });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

test("clean dist (html + small css) passes", () => {
  const dir = tempDist();
  try {
    writeFileSync(join(dir, "index.html"), "<html><body><p>hi</p></body></html>");
    writeFileSync(join(dir, "assets", "site.css"), "body{margin:0;color:#111;background:#fff}");
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /budgets: OK — js 0 B \(0 files\), fonts 0 B \(0 files\)/);
    const totals = measureDir(dir);
    assert.equal(totals.html.files, 1);
    assert.equal(totals.css.files, 1);
    assert.ok(totals.css.gz > 0 && totals.css.gz < 1024);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("any JS file exceeds the 0 B budget", () => {
  const dir = tempDist();
  try {
    writeFileSync(join(dir, "index.html"), "<html></html>");
    writeFileSync(join(dir, "assets", "app.js"), "console.log('x')");
    const totals = measureDir(dir);
    assert.equal(totals.js.files, 1);
    assert.equal(budgetViolations(totals).length, 1);
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /budgets: FAIL: js:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("any font file exceeds the 0 B budget", () => {
  const dir = tempDist();
  try {
    writeFileSync(join(dir, "index.html"), "<html></html>");
    writeFileSync(join(dir, "assets", "font.woff2"), randomBytes(64));
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /budgets: FAIL: fonts:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("css gzipped bytes over 100 KB fail the budget", () => {
  const dir = tempDist();
  try {
    writeFileSync(join(dir, "index.html"), "<html></html>");
    // incompressible bytes so the gzipped size stays above 102400 B
    writeFileSync(join(dir, "assets", "big.css"), randomBytes(120 * 1024));
    const totals = measureDir(dir);
    assert.ok(totals.css.gz > 100 * 1024);
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /budgets: FAIL: css:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
