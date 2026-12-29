#!/usr/bin/env node
// tools/budgets.mjs — the ONE committed budget measurement for the built site.
//
//   node tools/budgets.mjs [dir]          # default $WIKI_DIST_DIR or ./dist
//
// Per class (css / js / fonts / html) it prints uncompressed bytes and gzipped
// bytes measured with Node's zlib.gzipSync at its default level (gzip -9
// numbers are NOT evidence).  Exits 1 when over budget:
//   JS: more than ONE script, or js_total_gz > 8 KB (8192 B) · fonts > 0 B ·
//   CSS gzip > 100 KB (102400 B)
//
// CSS is the whole style payload, not only .css files:
//   css_files_gz  = .css files under the dist dir
//   css_inline_gz = every <style>…</style> block inside every .html/.htm file
//                   under the dist dir, gzipped ONE BLOCK AT A TIME (inline
//                   blocks ship uncompressed inside the document, so each is
//                   its own gzip stream) and summed
//   css_total_gz  = css_files_gz + css_inline_gz  ← the budget is checked here
//   css.totalRaw  = .css raw bytes + raw bytes of the <style> block contents
//
// JS is the whole script payload, not only .js files:
//   js_files_raw / js_files_gz   = .js/.mjs/.cjs files under the dist dir
//   js_inline_raw / js_inline_gz = every <script>…</script> block inside every
//                                  .html/.htm file, each block gzipped on its
//                                  own and summed (same rule as inline <style>)
//   js_total_raw / js_total_gz   = files + inline  ← js_total_gz budget is 8 KB
//   One script is allowed (search page: one .js file + its <script src> tag,
//   or one inline block).  A second script — a second .js file, a second
//   <script> element, or a .js file plus an inline block — fails and names
//   the files.  <script src="…"> counts as a block with empty body.
//
// The same inline bytes still count in the html class as part of the document;
// the css / js classes are where their size is budgeted.  style="" attributes
// are NOT counted — only <style>…</style> and <script>…</script> element
// blocks.  An unclosed <style>/<script> tag has no block to extract and is
// ignored (the document itself still counts in html, and an unclosed script
// still shows up in the html byte total if it is large).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

export const CSS_GZIP_BUDGET = 100 * 1024;
export const JS_GZIP_BUDGET = 8 * 1024;
export const JS_SCRIPT_BUDGET = 1;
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
function extractInlineBlocks(buf, tag) {
  const text = buf.toString("latin1");
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}\\s*>`, "gid");
  const blocks = [];
  for (const m of text.matchAll(re)) {
    const [start, end] = m.indices[1];
    blocks.push(buf.subarray(start, end));
  }
  return blocks;
}

export function extractInlineStyleBlocks(buf) {
  return extractInlineBlocks(buf, "style");
}

export function extractInlineScriptBlocks(buf) {
  return extractInlineBlocks(buf, "script");
}

export function measureDir(dir) {
  const totals = Object.fromEntries(CLASSES.map((c) => [c, { files: 0, raw: 0, gz: 0, names: [] }]));
  const inlineByClass = { css: [], js: [] }; // [{ file, blocks, raw, gz }]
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
        for (const [key, tag] of [["css", "style"], ["js", "script"]]) {
          let blocks = 0;
          let raw = 0;
          let gz = 0;
          for (const block of extractInlineBlocks(buf, tag)) {
            blocks++;
            raw += block.length;
            if (block.length > 0) gz += gzipSync(block).length;
          }
          if (blocks > 0) inlineByClass[key].push({ file: rel, blocks, raw, gz });
        }
      }
    }
  };
  walk(dir);

  for (const key of ["css", "js"]) {
    const inlineFiles = inlineByClass[key];
    const inlineRaw = inlineFiles.reduce((n, f) => n + f.raw, 0);
    const inlineGz = inlineFiles.reduce((n, f) => n + f.gz, 0);
    const inlineBlocks = inlineFiles.reduce((n, f) => n + f.blocks, 0);
    const t = totals[key];
    t.inlineRaw = inlineRaw;
    t.inlineGz = inlineGz;
    t.inlineBlocks = inlineBlocks;
    t.inlineFiles = inlineFiles;
    t.totalRaw = t.raw + inlineRaw;
    t.totalGz = t.gz + inlineGz;
  }
  totals.css_files_gz = totals.css.gz;
  totals.css_inline_gz = totals.css.inlineGz;
  totals.css_total_gz = totals.css.totalGz;
  totals.js_files_raw = totals.js.raw;
  totals.js_files_gz = totals.js.gz;
  totals.js_inline_raw = totals.js.inlineRaw;
  totals.js_inline_gz = totals.js.inlineGz;
  totals.js_total_raw = totals.js.totalRaw;
  totals.js_total_gz = totals.js.totalGz;
  return totals;
}

export function budgetViolations(totals) {
  const v = [];
  const jsInlineRaw = totals.js.inlineRaw ?? 0;
  const jsInlineBlocks = totals.js.inlineBlocks ?? 0;
  // An empty inline block is a <script src> tag; a non-empty one is an inline
  // script.  Files + non-empty inline blocks = the actual script count.
  const jsInlineNonEmpty = (totals.js.inlineFiles ?? []).reduce((n, f) => n + (f.raw > 0 ? f.blocks : 0), 0);
  const jsScripts = Math.max(totals.js.files + jsInlineNonEmpty, jsInlineBlocks, totals.js.files);
  if (jsScripts > JS_SCRIPT_BUDGET || totals.js.files > JS_SCRIPT_BUDGET || jsInlineBlocks > JS_SCRIPT_BUDGET) {
    const parts = [];
    if (totals.js.files > 0 || totals.js.raw > 0) parts.push(`${totals.js.files} file(s), ${totals.js.raw} B raw (files: ${totals.js.names.join(", ")})`);
    if (jsInlineBlocks > 0 || jsInlineRaw > 0) {
      const inlineNames = (totals.js.inlineFiles ?? []).filter((f) => f.raw > 0 || f.blocks > 0).map((f) => f.file);
      parts.push(`${jsInlineBlocks} inline <script> block(s), ${jsInlineRaw} B raw in: ${inlineNames.join(", ")}`);
    }
    v.push(`js: ${jsScripts} script(s) — ${parts.join(" + ")} — budget is ${JS_SCRIPT_BUDGET} script, ${JS_GZIP_BUDGET} B gzipped`);
  }
  if (totals.js_total_gz > JS_GZIP_BUDGET) {
    v.push(`js: ${totals.js_total_gz} B gzipped (files ${totals.js_files_gz} B + inline ${totals.js_inline_gz} B) — budget is ${JS_GZIP_BUDGET} B gzipped`);
  }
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
  const dir = resolve(process.cwd(), arg || process.env.WIKI_DIST_DIR || "dist");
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
  console.log(`  js    inline ${String(totals.js.inlineBlocks).padStart(3)}  raw ${String(totals.js.inlineRaw).padStart(9)} B  gz ${String(totals.js.inlineGz).padStart(9)} B`);
  console.log(`  js     total    -  raw ${String(totals.js.totalRaw).padStart(9)} B  gz ${String(totals.js.totalGz).padStart(9)} B`);
  console.log(`  js_files_raw ${totals.js_files_raw} B  js_files_gz ${totals.js_files_gz} B  js_inline_raw ${totals.js_inline_raw} B  js_inline_gz ${totals.js_inline_gz} B  js_total_raw ${totals.js_total_raw} B  js_total_gz ${totals.js_total_gz} B`);
  const violations = budgetViolations(totals);
  if (violations.length > 0) {
    for (const v of violations) console.error(`budgets: FAIL: ${v}`);
    process.exit(1);
  }
  console.log(`budgets: OK — js ${totals.js_total_gz} B gz (${totals.js.files} files, ${totals.js.inlineBlocks} inline), fonts 0 B (0 files), css total gz ${totals.css_total_gz} B <= ${CSS_GZIP_BUDGET} B (files ${totals.css_files_gz} B + inline ${totals.css_inline_gz} B)`);
  process.exit(0);
}
