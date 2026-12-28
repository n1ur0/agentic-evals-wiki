#!/usr/bin/env node
// tools/budgets.mjs — the ONE committed budget measurement for the built site.
//
//   node tools/budgets.mjs [dir]          # default ./dist
//
// Per class (css / js / fonts / html) it prints uncompressed bytes and gzipped
// bytes measured with Node's zlib.gzipSync at its default level (gzip -9
// numbers are NOT evidence).  Exits 1 when over budget:
//   JS > 0 B · fonts > 0 B · CSS gzip > 100 KB (102400 B)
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

export function measureDir(dir) {
  const totals = Object.fromEntries(CLASSES.map((c) => [c, { files: 0, raw: 0, gz: 0, names: [] }]));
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
      t.files++;
      t.raw += buf.length;
      t.gz += gzipSync(buf).length;
      t.names.push(relative(dir, p).replace(/\\/g, "/"));
    }
  };
  walk(dir);
  return totals;
}

export function budgetViolations(totals) {
  const v = [];
  if (totals.js.raw > JS_BUDGET || totals.js.files > 0) v.push(`js: ${totals.js.files} file(s), ${totals.js.raw} B raw — budget is 0 B (files: ${totals.js.names.join(", ")})`);
  if (totals.fonts.raw > FONTS_BUDGET || totals.fonts.files > 0) v.push(`fonts: ${totals.fonts.files} file(s), ${totals.fonts.raw} B raw — budget is 0 B (files: ${totals.fonts.names.join(", ")})`);
  if (totals.css.gz > CSS_GZIP_BUDGET) v.push(`css: ${totals.css.gz} B gzipped — budget is ${CSS_GZIP_BUDGET} B gzipped`);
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
  const violations = budgetViolations(totals);
  if (violations.length > 0) {
    for (const v of violations) console.error(`budgets: FAIL: ${v}`);
    process.exit(1);
  }
  console.log(`budgets: OK — js 0 B (0 files), fonts 0 B (0 files), css gz ${totals.css.gz} B <= ${CSS_GZIP_BUDGET} B`);
  process.exit(0);
}
