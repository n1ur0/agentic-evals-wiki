#!/usr/bin/env node
// tools/budgets.mjs — the ONE committed budget measurement for the built site.
//
//   node tools/budgets.mjs [dir]          # default ./dist
//
// Per class (css / js / fonts / html) it prints uncompressed bytes and gzipped
// bytes measured with Node's zlib.gzipSync at its default level (gzip -9
// numbers are NOT evidence).  Exits 1 when over budget:
//   JS > 0 B · fonts > 0 B · CSS gzip > 100 KB (102400 B)
//
// CSS is the whole style payload, not only .css files:
//   css_files_gz  = .css files under the dist dir
//   css_inline_gz = every <style>…</style> block inside every .html/.htm file
//                   under the dist dir, gzipped ONE BLOCK AT A TIME (inline
//                   blocks ship uncompressed inside the document, so each is
//                   its own gzip stream) and summed
//   css_total_gz  = css_files_gz + css_inline_gz  ← the budget is checked here
//   css.totalRaw  = .css raw bytes + raw bytes of the <style> block contents
// The same inline bytes still count in the html class as part of the document;
// the css class is where their size is budgeted.  style="" attributes are NOT
// counted — only <style>…</style> element blocks.  An unclosed <style> tag has
// no block to extract and is ignored.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

export const CSS_GZIP_BUDGET = 100 * 1024;
export const JS_BUDGET = 0;
export const FONTS_BUDGET = 0;

const CLASS_BY_EXT = {
  ".css": "css",
  ".js": "js",
  ".mjs": "js",
  ".cjs": "js",
  ".woff": "fonts",
  ".woff2": "fonts",
  ".ttf": "fonts",
  ".otf": "fonts",
  ".eot": "fonts",
  ".html": "html",
  ".htm": "html",
};
const CLASSES = ["css", "js", "fonts", "html", "other"];

// Returns the inner bytes of each <style>…</style> block in an HTML buffer.
// latin1 maps 1 char ↔ 1 byte, so regex match indices are byte offsets into
// the original buffer and the extracted slices are the exact shipped bytes.
export function extractInlineStyleBlocks(buf) {
  const text = buf.toString("latin1");
  const re = /<style(?:\s[^>]*)?>([\s\S]*?)<\/style\s*>/gid;
  const blocks = [];
  for (const m of text.matchAll(re)) {
    const [start, end] = m.indices[1];
    blocks.push(buf.subarray(start, end));
  }
  return blocks;
}

export function measureDir(dir) {
  const totals = Object.fromEntries(CLASSES.map((c) => [c, { files: 0, raw: 0, gz: 0, names: [] }]));
  const inlineFiles = []; // [{ file, blocks, raw, gz }]
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) {
        walk(p);
        continue;
      }
      const buf = readFileSync(p);
      const cls = CLASS_BY_EXT[extname(name).toLowerCase()] ?? "other";
      const t = totals[cls];
      const rel = relative(dir, p).replace(/\\/g, "/");
      t.files++;
      t.raw += buf.length;
      t.gz += gzipSync(buf).length;
      t.names.push(rel);
      if (cls === "html") {
        let blocks = 0;
        let raw = 0;
        let gz = 0;
        for (const block of extractInlineStyleBlocks(buf)) {
          blocks++;
          raw += block.length;
          if (block.length > 0) gz += gzipSync(block).length;
        }
        if (blocks > 0) inlineFiles.push({ file: rel, blocks, raw, gz });
      }
    }
  };
  walk(dir);

  const inlineRaw = inlineFiles.reduce((n, f) => n + f.raw, 0);
  const inlineGz = inlineFiles.reduce((n, f) => n + f.gz, 0);
  const inlineBlocks = inlineFiles.reduce((n, f) => n + f.blocks, 0);
  totals.css.inlineRaw = inlineRaw;
  totals.css.inlineGz = inlineGz;
  totals.css.inlineBlocks = inlineBlocks;
  totals.css.inlineFiles = inlineFiles;
  totals.css.totalRaw = totals.css.raw + inlineRaw;
  totals.css.totalGz = totals.css.gz + inlineGz;
  totals.css_files_gz = totals.css.gz;
  totals.css_inline_gz = inlineGz;
  totals.css_total_gz = totals.css.totalGz;
  return totals;
}

export function budgetViolations(totals) {
  const v = [];
  if (totals.js.raw > JS_BUDGET || totals.js.files > 0) v.push(`js: ${totals.js.files} file(s), ${totals.js.raw} B raw — budget is 0 B (files: ${totals.js.names.join(", ")})`);
  if (totals.fonts.raw > FONTS_BUDGET || totals.fonts.files > 0) v.push(`fonts: ${totals.fonts.files} file(s), ${totals.fonts.raw} B raw — budget is 0 B (files: ${totals.fonts.names.join(", ")})`);
  if (totals.css_total_gz > CSS_GZIP_BUDGET) {
    const inlineNames = (totals.css.inlineFiles ?? []).filter((f) => f.raw > 0).map((f) => f.file);
    const where = inlineNames.length > 0 ? ` — inline <style> in: ${inlineNames.join(", ")}` : "";
    v.push(`css: ${totals.css_total_gz} B gzipped (files ${totals.css.gz} B + inline <style> ${totals.css.inlineGz} B) — budget is ${CSS_GZIP_BUDGET} B gzipped${where}`);
  }
  return v;
}

function isMain() {
  return process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
}

if (isMain()) {
  const arg = process.argv.slice(2).find((a) => !a.startsWith("--"));
  const dir = resolve(process.cwd(), arg || "dist");
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    console.error(`budgets: directory not found: ${dir}`);
    process.exit(1);
  }
  const totals = measureDir(dir);
  console.log(`budgets: ${dir} (gzip = zlib.gzipSync default level)`);
  for (const cls of CLASSES) {
    const t = totals[cls];
    console.log(`  ${cls.padEnd(5)} files ${String(t.files).padStart(4)}  raw ${String(t.raw).padStart(9)} B  gz ${String(t.gz).padStart(9)} B`);
  }
  console.log(`  css   inline ${String(totals.css.inlineBlocks).padStart(3)}  raw ${String(totals.css.inlineRaw).padStart(9)} B  gz ${String(totals.css.inlineGz).padStart(9)} B`);
  console.log(`  css    total    -  raw ${String(totals.css.totalRaw).padStart(9)} B  gz ${String(totals.css.totalGz).padStart(9)} B`);
  console.log(`  css_files_gz ${totals.css_files_gz} B  css_inline_gz ${totals.css_inline_gz} B  css_total_gz ${totals.css_total_gz} B`);
  const violations = budgetViolations(totals);
  if (violations.length > 0) {
    for (const v of violations) console.error(`budgets: FAIL: ${v}`);
    process.exit(1);
  }
  console.log(`budgets: OK — js 0 B (0 files), fonts 0 B (0 files), css total gz ${totals.css_total_gz} B <= ${CSS_GZIP_BUDGET} B (files ${totals.css_files_gz} B + inline ${totals.css_inline_gz} B)`);
  process.exit(0);
}
