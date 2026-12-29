// Budget measurement tests: zlib.gzipSync default level, per class, over-budget
// exits non-zero (one script over 8 KB gzip, a second script, fonts > 0 B,
// CSS gzip > 100 KB).  CSS includes
// inline <style>…</style> blocks from HTML files, each block gzipped on its
// own; style="" attributes are not counted.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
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
    assert.match(r.stdout, /budgets: OK — js 0 B gz \(0 files, 0 inline\), fonts 0 B \(0 files\)/);
    const totals = measureDir(dir);
    assert.equal(totals.html.files, 1);
    assert.equal(totals.css.files, 1);
    assert.ok(totals.css.gz > 0 && totals.css.gz < 1024);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("one small external script passes the one-script 8 KB budget", () => {
  const dir = tempDist();
  try {
    writeFileSync(join(dir, "index.html"), '<html><body><p>hi</p><script src="assets/app.js" defer></script></body></html>');
    writeFileSync(join(dir, "assets", "app.js"), "console.log('x')");
    const totals = measureDir(dir);
    assert.equal(totals.js.files, 1);
    assert.equal(totals.js.inlineBlocks, 1);
    assert.equal(totals.js_inline_raw, 0);
    assert.deepEqual(budgetViolations(totals), []);
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /budgets: OK — js \d+ B gz \(1 files, 1 inline\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a second JS file fails the one-script budget", () => {
  const dir = tempDist();
  try {
    writeFileSync(join(dir, "index.html"), '<html><body><script src="assets/app.js"></script></body></html>');
    writeFileSync(join(dir, "assets", "app.js"), "console.log('x')");
    writeFileSync(join(dir, "assets", "extra.js"), "console.log('y')");
    const totals = measureDir(dir);
    assert.equal(totals.js.files, 2);
    assert.equal(budgetViolations(totals).length, 1);
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /budgets: FAIL: js: 2 script\(s\)/);
    assert.match(r.stderr, /budget is 1 script, 8192 B gzipped/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a second <script> tag fails the one-script budget", () => {
  const dir = tempDist();
  try {
    writeFileSync(
      join(dir, "index.html"),
      '<html><body><script src="assets/app.js"></script><script src="assets/app.js"></script></body></html>',
    );
    writeFileSync(join(dir, "assets", "app.js"), "console.log('x')");
    const totals = measureDir(dir);
    assert.equal(totals.js.files, 1);
    assert.equal(totals.js.inlineBlocks, 2);
    assert.equal(budgetViolations(totals).length, 1);
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /budgets: FAIL: js: 2 script\(s\)/);
    assert.match(r.stderr, /2 inline <script> block\(s\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a script over 8 KB gzip fails the JS budget", () => {
  const dir = tempDist();
  try {
    writeFileSync(join(dir, "index.html"), '<html><body><script src="assets/app.js"></script></body></html>');
    writeFileSync(join(dir, "assets", "app.js"), `var big = "${randomBytes(24 * 1024).toString("base64")}";`);
    const totals = measureDir(dir);
    assert.ok(totals.js_total_gz > 8192, `expected js_total_gz > 8192, got ${totals.js_total_gz}`);
    assert.equal(budgetViolations(totals).length, 1);
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /budgets: FAIL: js: \d+ B gzipped/);
    assert.match(r.stderr, /budget is 8192 B gzipped/);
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
    assert.equal(totals.css_inline_gz, 0);
    assert.equal(totals.css_total_gz, totals.css_files_gz);
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /budgets: FAIL: css:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inline <style> block with zero .css files reports css_inline_gz > 0", () => {
  const dir = tempDist();
  try {
    const css = "body{margin:0;color:#111;background:#e7eef2}main{max-width:60ch;margin:2rem auto}";
    writeFileSync(join(dir, "404.html"), `<!doctype html><html><head><style>${css}</style></head><body>not found</body></html>`);
    const totals = measureDir(dir);
    assert.equal(totals.css.files, 0);
    assert.equal(totals.css_files_gz, 0);
    assert.equal(totals.css_inline_gz, gzipSync(Buffer.from(css)).length);
    assert.ok(totals.css_inline_gz > 0);
    assert.equal(totals.css.totalRaw, Buffer.byteLength(css));
    assert.equal(totals.css_total_gz, totals.css_files_gz + totals.css_inline_gz);
    assert.deepEqual(totals.css.inlineFiles.map((f) => f.file), ["404.html"]);
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`css_inline_gz ${totals.css_inline_gz} B  css_total_gz ${totals.css_total_gz} B`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("multiple <style> blocks are gzipped separately and summed with .css files", () => {
  const dir = tempDist();
  try {
    const a = "body{margin:0}";
    const b = "p{color:#222}";
    const sheet = "h1{font-size:2rem}";
    writeFileSync(join(dir, "index.html"), `<html><head><style>${a}</style><STYLE media="print">${b}</STYLE></head><body></body></html>`);
    writeFileSync(join(dir, "assets", "site.css"), sheet);
    const totals = measureDir(dir);
    assert.equal(totals.css.files, 1);
    assert.equal(totals.css_files_gz, gzipSync(Buffer.from(sheet)).length);
    assert.equal(totals.css_inline_gz, gzipSync(Buffer.from(a)).length + gzipSync(Buffer.from(b)).length);
    assert.equal(totals.css.totalRaw, Buffer.byteLength(sheet) + Buffer.byteLength(a) + Buffer.byteLength(b));
    assert.equal(totals.css_total_gz, totals.css_files_gz + totals.css_inline_gz);
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("style=\"\" attributes are not counted as CSS", () => {
  const dir = tempDist();
  try {
    writeFileSync(
      join(dir, "index.html"),
      `<html><body><p style="color:#f00;background:#fff">hi</p><div style="margin:0 auto">x</div></body></html>`,
    );
    const totals = measureDir(dir);
    assert.equal(totals.css_inline_gz, 0);
    assert.equal(totals.css.totalRaw, 0);
    assert.equal(totals.css.inlineBlocks, 0);
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("one inline <script> block passes as the one script and is measured", () => {
  const dir = tempDist();
  try {
    const js = "console.log('inline script');";
    writeFileSync(join(dir, "index.html"), `<html><body><p>hi</p><script>${js}</script></body></html>`);
    const totals = measureDir(dir);
    assert.equal(totals.js.files, 0);
    assert.equal(totals.js.raw, 0);
    assert.equal(totals.js_files_raw, 0);
    assert.equal(totals.js_inline_raw, Buffer.byteLength(js));
    assert.equal(totals.js_inline_gz, gzipSync(Buffer.from(js)).length);
    assert.equal(totals.js_total_raw, Buffer.byteLength(js));
    assert.equal(totals.js_total_gz, totals.js_inline_gz);
    assert.deepEqual(totals.js.inlineFiles.map((f) => f.file), ["index.html"]);
    assert.deepEqual(budgetViolations(totals), []);
    const r = run(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`js_inline_raw ${Buffer.byteLength(js)} B  js_inline_gz ${totals.js_inline_gz} B`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inline <script> blocks are gzipped separately, summed, and added to .js files in the js class", () => {
  const dir = tempDist();
  try {
    const a = "var a = 1;";
    const b = "function b(){return 2;}";
    const ext = "console.log('external');";
    writeFileSync(join(dir, "index.html"), `<html><body><SCRIPT>${a}</SCRIPT><script type="module">${b}</script></body></html>`);
    writeFileSync(join(dir, "assets", "app.js"), ext);
    const totals = measureDir(dir);
    assert.equal(totals.js.files, 1);
    assert.equal(totals.js_files_raw, Buffer.byteLength(ext));
    assert.equal(totals.js_files_gz, gzipSync(Buffer.from(ext)).length);
    assert.equal(totals.js_inline_raw, Buffer.byteLength(a) + Buffer.byteLength(b));
    assert.equal(totals.js_inline_gz, gzipSync(Buffer.from(a)).length + gzipSync(Buffer.from(b)).length);
    assert.equal(totals.js_total_raw, Buffer.byteLength(ext) + Buffer.byteLength(a) + Buffer.byteLength(b));
    assert.equal(totals.js_total_gz, totals.js_files_gz + totals.js_inline_gz);
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /budgets: FAIL: js: 3 script\(s\)/);
    assert.match(r.stderr, /1 file\(s\), \d+ B raw \(files: assets\/app\.js\)/);
    assert.match(r.stderr, /2 inline <script> block\(s\)/);
    assert.match(r.stderr, /in: index\.html/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inline <style> stays CSS and inline <script> stays JS (no cross-class counting)", () => {
  const dir = tempDist();
  try {
    const css = "body{margin:0}";
    const js = "var x = 1;";
    writeFileSync(join(dir, "index.html"), `<html><head><style>${css}</style></head><body><script>${js}</script></body></html>`);
    const totals = measureDir(dir);
    assert.equal(totals.css_inline_gz, gzipSync(Buffer.from(css)).length);
    assert.equal(totals.js_inline_gz, gzipSync(Buffer.from(js)).length);
    assert.equal(totals.js_inline_raw, Buffer.byteLength(js));
    assert.equal(totals.css.inlineBlocks, 1);
    assert.equal(totals.js.inlineBlocks, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a 150 KB inline <style> block fails the budget and names the file", () => {
  const dir = tempDist();
  try {
    // incompressible-ish hex so the gzipped inline size stays above 102400 B
    const payload = randomBytes(150 * 1024).toString("hex");
    const blocks = Array.from({ length: 10 }, (_, i) => `.r${i}{content:"${payload}"}`).join("\n");
    writeFileSync(join(dir, "huge-inline.html"), `<!doctype html><html><head><style>${blocks}</style></head><body>x</body></html>`);
    const totals = measureDir(dir);
    assert.ok(totals.css_inline_gz > 100 * 1024, `expected css_inline_gz > 102400, got ${totals.css_inline_gz}`);
    assert.equal(totals.css_files_gz, 0);
    assert.equal(budgetViolations(totals).length, 1);
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /budgets: FAIL: css:/);
    assert.match(r.stderr, /inline <style> in: huge-inline\.html/);
    assert.match(r.stderr, /css_inline_gz|inline <style> \d+ B/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
