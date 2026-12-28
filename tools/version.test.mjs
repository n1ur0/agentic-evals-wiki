// toolsVersion(): sha256 hex over every tools/*.mjs concatenated in sorted-filename order.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { toolsVersion } from "./version.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

test("toolsVersion is a stable 64-hex sha256", () => {
  const v = toolsVersion();
  assert.match(v, /^[0-9a-f]{64}$/);
  assert.equal(toolsVersion(), v);
});

test("toolsVersion hashes *.mjs files in sorted-filename order, ignoring other files", () => {
  const dir = mkdtempSync(join(tmpdir(), "wiki-version-"));
  try {
    writeFileSync(join(dir, "b.mjs"), "export const b = 2;\n");
    writeFileSync(join(dir, "a.mjs"), "export const a = 1;\n");
    writeFileSync(join(dir, "notes.md"), "ignored\n");
    const expected = createHash("sha256")
      .update("export const a = 1;\n")
      .update("export const b = 2;\n")
      .digest("hex");
    assert.equal(toolsVersion(dir), expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("version.mjs CLI prints the hash", () => {
  const r = spawnSync(process.execPath, [join(HERE, "version.mjs")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), toolsVersion());
});

test("toolsVersion hashes LF, CRLF and a leading BOM to the same digest", () => {
  const dir = mkdtempSync(join(tmpdir(), "wiki-version-eol-"));
  const lf = "export const a = 1;\nexport const b = 2;\n";
  try {
    writeFileSync(join(dir, "a.mjs"), lf);
    const expected = toolsVersion(dir);

    writeFileSync(join(dir, "a.mjs"), lf.replaceAll("\n", "\r\n"));
    assert.equal(toolsVersion(dir), expected);

    writeFileSync(join(dir, "a.mjs"), `\uFEFF${lf}`);
    assert.equal(toolsVersion(dir), expected);

    writeFileSync(join(dir, "a.mjs"), Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(lf.replaceAll("\n", "\r\n"), "utf8"),
    ]));
    assert.equal(toolsVersion(dir), expected);

    const rawCrlf = createHash("sha256").update(lf.replaceAll("\n", "\r\n")).digest("hex");
    assert.notEqual(rawCrlf, expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
