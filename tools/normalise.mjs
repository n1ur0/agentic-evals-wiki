// tools/normalise.mjs — the ONE shared normaliser for the Agentic Evals Wiki.
//
// Used by validate.mjs (hermetic excerpt check), sources-core.mjs (live fetch
// check), fetch-sources.mjs and QA.  Nothing else may implement its own
// whitespace/quote/URL folding: if two places normalise differently, a quote
// can pass one gate and fail the other.
//
// Rules (orchestrator rulings 1 and 2):
//   normaliseQuote(s) = Unicode NFC · drop soft hyphen, ZWSP, BOM, (R), (TM) ·
//                       curly quotes -> straight · en/em/minus dash -> '-' ·
//                       collapse every whitespace run (incl. NBSP) -> one space ·
//                       trim · NEVER lowercase.
//   normaliseUrl(u)   = lowercase scheme+host · drop default port · drop
//                       #fragment · drop utm_* / fbclid / gclid params ·
//                       strip trailing slash except a bare root · keep query
//                       order (no sorting).
//   HTML is matched under two tag strippers: "block-inline" (block elements
//   -> space, inline elements -> nothing) and "every-tag" (every tag ->
//   space).  A quote must survive BOTH for an HTML page to count as a match.
//   PDF is detected by the %PDF- magic bytes, never by the file suffix.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ── quote / text normalisation ──────────────────────────────────────────────

// Soft hyphen, zero-width space, BOM/zero-width no-break space.
const DROP_INVISIBLE = /[\u00ad\u200b\ufeff]/g;
// (R) and (TM) marks.
const DROP_MARKS = /[\u00ae\u2122]/g;
// Curly single quotes and primes -> '
const SINGLE_QUOTES = /[\u2018\u2019\u201a\u201b\u2032]/g;
// Curly double quotes -> "
const DOUBLE_QUOTES = /[\u201c\u201d\u201e\u201f\u2033]/g;
// en dash, em dash, minus sign -> -
const DASHES = /[\u2013\u2014\u2212]/g;
// Every Unicode whitespace run, including NBSP (U+00A0), narrow NBSP
// (U+202F), ideographic space (U+3000), line/paragraph separators.
const WHITESPACE = /[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\u2028\u2029]+/g;

export function normaliseQuote(input) {
  return String(input)
    .normalize("NFC")
    .replace(DROP_INVISIBLE, "")
    .replace(DROP_MARKS, "")
    .replace(SINGLE_QUOTES, "'")
    .replace(DOUBLE_QUOTES, '"')
    .replace(DASHES, "-")
    .replace(WHITESPACE, " ")
    .trim();
}

// ── URL normalisation ───────────────────────────────────────────────────────

const TRACKING_PARAMS = new Set(["fbclid", "gclid"]);

export function normaliseUrl(input) {
  const raw = String(input).trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  const scheme = url.protocol.toLowerCase();
  const host = url.hostname.toLowerCase();
  let port = url.port;
  if ((scheme === "https:" && port === "443") || (scheme === "http:" && port === "80")) {
    port = "";
  }
  const drop = [];
  for (const k of url.searchParams.keys()) {
    const lk = k.toLowerCase();
    if (lk.startsWith("utm_") || TRACKING_PARAMS.has(lk)) drop.push(k);
  }
  for (const k of drop) url.searchParams.delete(k);
  let path = url.pathname;
  if (path.length > 1) path = path.replace(/\/+$/, "");
  if (path === "") path = "/";
  const query = url.searchParams.toString();
  const auth = url.username ? `${url.username}${url.password ? ":" + url.password : ""}@` : "";
  return `${scheme}//${auth}${host}${port ? ":" + port : ""}${path}${query ? "?" + query : ""}`;
}

// ── HTML -> text ────────────────────────────────────────────────────────────

const NAMED_ENTITIES = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  trade: "\u2122",
  reg: "\u00ae",
  copy: "\u00a9",
  mdash: "\u2014",
  ndash: "\u2013",
  rsquo: "\u2019",
  lsquo: "\u2018",
  ldquo: "\u201c",
  rdquo: "\u201d",
  hellip: "\u2026",
  times: "\u00d7",
  deg: "\u00b0",
  middot: "\u00b7",
  bull: "\u2022",
  laquo: "\u00ab",
  raquo: "\u00bb",
};

export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, g) => {
    if (g[0] === "#") {
      const cp = g[1] === "x" || g[1] === "X" ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    const v = NAMED_ENTITIES[g.toLowerCase()];
    return v === undefined ? m : v;
  });
}

export const BLOCK_TAGS =
  "address|article|aside|blockquote|br|dd|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul";

// Two tag strippers, both ending in normaliseQuote():
//   "block-inline" — block elements become a space, inline elements vanish
//   "every-tag"    — every tag becomes a space
//
// The every-tag stripper is deliberately kept strict (fail-safe): a LaTeXML
// page can put `</span>,` next to a quote, which every-tag renders `" ,"` and
// so reports a false quote-missing on arXiv HTML.  That false miss is accepted
// over the alternative — loosening it would let real mismatches pass as a
// false pass.  Expect recurring friction on arXiv LaTeXML sources; re-cut the
// quote rather than weaken the stripper.
export function stripHtml(html, mode = "block-inline") {
  let s = String(html)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, " ")
    .replace(/<![^>]*>/g, " ")
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
  if (mode === "block-inline") {
    s = s
      .replace(new RegExp(`</?(?:${BLOCK_TAGS})\\b[^>]*>`, "gi"), " ")
      .replace(/<\/?[a-zA-Z][^>]*>/g, "");
  } else if (mode === "every-tag") {
    s = s.replace(/<[^>]*>/g, " ");
  } else {
    throw new Error(`stripHtml: unknown mode ${mode}`);
  }
  return normaliseQuote(decodeEntities(s));
}

// Text carried inside <script> blocks (RSC / Next.js flight / JSON payloads),
// unescaped one level.  A match here is recorded as rendering "script-payload".
export function scriptPayloadText(html) {
  const parts = [...String(html).matchAll(/<script[^>]*>([\s\S]*?)<\/script\s*>/gi)].map((m) => m[1]);
  if (parts.length === 0) return "";
  const s = parts
    .join(" ")
    .replace(/\\+n/g, " ")
    .replace(/\\+r/g, " ")
    .replace(/\\+t/g, " ")
    .replace(/\\+"/g, '"')
    .replace(/\\+u003c/gi, "<")
    .replace(/\\+u003e/gi, ">")
    .replace(/\\+u0026/gi, "&")
    .replace(/\\+u0027/gi, "'");
  return stripHtml(s, "every-tag");
}

// A page that is a Discourse shell serves its rendered markdown at <url>.md.
export function looksLikeDiscourse(html) {
  return /<meta[^>]+name=["']generator["'][^>]+content=["']Discourse/i.test(String(html)) ||
    /<meta[^>]+content=["']Discourse[^"']*["'][^>]+name=["']generator["']/i.test(String(html));
}

// ── PDF ─────────────────────────────────────────────────────────────────────

// PDF is detected by the %PDF- magic bytes, NOT by the URL/suffix.
export function isPdfBuffer(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  return b.length >= 5 && b.subarray(0, 5).toString("latin1") === "%PDF-";
}

// pdftotext -layout when the binary is on PATH, else null.
export function pdfToText(buf, { layout = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "wiki-pdf-"));
  const file = join(dir, "doc.pdf");
  try {
    writeFileSync(file, buf);
    const args = layout ? ["-layout", file, "-"] : [file, "-"];
    return execFileSync("pdftotext", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── matching / excerpt ──────────────────────────────────────────────────────

export function containsQuote(text, quote) {
  const q = normaliseQuote(quote);
  return q.length > 0 && normaliseQuote(text).includes(q);
}

// ±radius normalised chars around the first occurrence of quote in text, or
// null when the quote is not in the text.
export function excerptAround(text, quote, radius = 200) {
  const t = normaliseQuote(text);
  const q = normaliseQuote(quote);
  if (q.length === 0) return null;
  const i = t.indexOf(q);
  if (i < 0) return null;
  return t.slice(Math.max(0, i - radius), i + q.length + radius);
}
