// tools/sources-core.mjs — fetch/classify/extract shared by verify-sources.mjs
// (read-only) and fetch-sources.mjs (writes excerpts).  Two entry points, one
// implementation.
//
// Exit taxonomy (orchestrator ruling 2):
//   0  all quotes verified
//   1  quote-missing  (page fetched 200, quote not found — "quote rotted")
//   3  http-error     (HTTP status != 200: 403 / 429 / 5xx — "bot wall")
//   2  network-error  (DNS, timeout, connection refused)
// Mixed run: every source is fetched and reported, then the precedence
// 1 > 3 > 2 picks the single exit code.
//
// Fetch discipline: one fetch per normalised URL; one retry on 429/5xx
// honouring Retry-After; fixed UA; 30 s timeout.
//
// Hidden-DOM rejection (hard failure — quote-missing): the two HTML strippers
// are blind to CSS, so text in a display:none panel (e.g. a Fumadocs "copy
// markdown" block) looks rendered.  A third, reduced rendering drops <head>,
// <template>, <noscript>, and any element carrying a `hidden` attribute or an
// inline style with display:none / visibility:hidden.  A quote must match this
// reduced rendering under BOTH strippers: a quote that exists only in the full
// HTML is classified quote-missing (exit 1) and fetch / verify print
// `id | quote-missing (hidden-only: <container>)`.  A hidden-only quote is
// never written to an excerpt.  <details> content IS rendered text (it expands
// on click) and is never treated as hidden.
// LIMITS: hiding by class (Tailwind `hidden`), external stylesheet, media
// query, aria-hidden or off-screen position cannot be seen without a browser —
// the rendered Ctrl-F gate at QA covers those.
//
// Deterministic rendering selection: given the same page bytes the recorded
// rendering is always the first that matches in the fixed order
// html -> pdf -> discourse-md -> script-payload (never a later one, regardless
// of the order texts were produced).  When the html rendering finds the quote,
// script-payload is never recorded.  GitHub serves a blob page in two shapes:
// rendered line-numbered HTML, or a JSON-only shell whose file lines live in
// the embedded `react-app.embeddedData` payload ("rawLines").  When the
// payload wins AND the page carries that embedded blob data:
//   - no rendered line markup (data-line-number= / react-file-line /
//     blob-code-inner) -> variant "blob-json-only" (a JSON-only page);
//   - rendered lines present -> variant "blob-rendered-span-split": the page
//     DOES render the file, the payload won only because the strict every-tag
//     stripper splits syntax-highlight tokens (`</span>,` -> " ,").
// Either variant is recorded on the excerpt by classifySource so an auditor
// sees why the excerpt is payload text rather than rendered lines.  The
// excerpt's ±200 window for a payload match is cut from the payload's
// `rawLines` segment (the file's own lines), never from the payload start, so
// the Context <details> opens on the file's text rather than on embedded
// config JSON ("copilotSpacesEnabled":false,…).
//
// Excerpt chrome removal: matching is unchanged, but the ±200 char excerpt
// window is cut from a chrome-reduced rendering of the content scope
// (<main>, else a unique <article>, else an element with id="main-content",
// else the whole page with header/footer dropped) when the quote survives
// that reduction.  nav/aside/button, role landmarks, aria-hidden,
// sr-only/visually-hidden, skip-link, sticky-header bands, file-size banners
// and per-file History action links are dropped.  If the quote is not in the
// reduced text the excerpt falls back to the matched rendering, so no excerpt
// can lose the sentence it quotes.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  excerptAround,
  isPdfBuffer,
  looksLikeDiscourse,
  normaliseQuote,
  normaliseUrl,
  pdfToText,
  scriptPayloadText,
  stripHtml,
} from "./normalise.mjs";

export const USER_AGENT = "Mozilla/5.0 (compatible; agentic-evals-wiki-verify/1.0; quote verification)";
export const FETCH_TIMEOUT_MS = 30_000;
export const MAX_RETRY_WAIT_MS = 30_000;
// Fixed match priority order (deterministic given the same page bytes).
export const RENDERINGS = ["html", "pdf", "discourse-md", "script-payload"];
export const DEFAULT_CONCURRENCY = 6;
export const SAFE_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function isSafeId(id) {
  return typeof id === "string" && SAFE_ID.test(id);
}

export const CLASSES = {
  OK: "ok",
  QUOTE_MISSING: "quote-missing",
  HTTP_ERROR: "http-error",
  NETWORK_ERROR: "network-error",
};

export function resolveContentDir(argv = process.argv.slice(2), env = process.env) {
  const positional = argv.find((a) => !a.startsWith("--"));
  const dir = positional || env.WIKI_CONTENT_DIR || "content";
  return resolve(process.cwd(), dir);
}

export function today() {
  return new Date().toISOString().slice(0, 10);
}

export function loadSources(contentDir) {
  const data = JSON.parse(readFileSync(join(contentDir, "sources.json"), "utf8"));
  if (!data || !Array.isArray(data.sources)) {
    throw new Error(`${join(contentDir, "sources.json")}: expected { "sources": Source[] }`);
  }
  return data.sources;
}

function describeError(e) {
  const cause = e?.cause?.code || e?.cause?.message;
  const msg = e?.name === "TimeoutError" ? "timeout" : e?.message || String(e);
  return cause ? `${msg} (${cause})` : msg;
}

function retryAfterMs(value) {
  if (!value) return 0;
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return Math.min(n * 1000, MAX_RETRY_WAIT_MS);
  const t = Date.parse(value);
  if (Number.isFinite(t)) return Math.min(Math.max(0, t - Date.now()), MAX_RETRY_WAIT_MS);
  return 0;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function fetchWithRetry(url, fetchImpl = fetch) {
  let attempt = 0;
  for (;;) {
    attempt++;
    let res;
    try {
      res = await fetchImpl(url, {
        redirect: "follow",
        headers: { "user-agent": USER_AGENT, accept: "*/*" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (e) {
      return { ok: false, cls: CLASSES.NETWORK_ERROR, status: null, error: describeError(e) };
    }
    let buf;
    try {
      buf = Buffer.from(await res.arrayBuffer());
    } catch (e) {
      return { ok: false, cls: CLASSES.NETWORK_ERROR, status: res?.status ?? null, error: describeError(e) };
    }
    const retryable = res.status === 429 || res.status >= 500;
    if (retryable && attempt === 1) {
      const wait = retryAfterMs(res.headers?.get?.("retry-after"));
      if (wait > 0) await sleep(wait);
      continue;
    }
    if (res.status !== 200) {
      return { ok: false, cls: CLASSES.HTTP_ERROR, status: res.status, error: `HTTP ${res.status}` };
    }
    return { ok: true, cls: CLASSES.OK, status: 200, body: buf };
  }
}

function discourseMdUrl(url) {
  try {
    const u = new URL(url);
    u.hash = "";
    const p = u.pathname.replace(/\/+$/, "");
    if (/\.(md|json)$/i.test(p)) return null;
    u.pathname = `${p}.md`;
    return u.toString();
  } catch {
    return null;
  }
}

// ── hidden-DOM rejection (hard failure) ─────────────────────────────────────
// Regex-level approximation: no browser, no CSS engine.  See the header for
// what is dropped and what this cannot see (class-based hiding).

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);

// Container kinds that never render text for a reader.  <details> is
// deliberately NOT here: its content is rendered text (it expands on click).
// The order is the reporting order when more than one container could hide a
// quote (outer/policy containers first, template/noscript last).
export const HIDDEN_KINDS = ["head", "hidden", "display:none", "visibility:hidden", "template", "noscript"];

function styleFromAttrs(attrs) {
  const m = attrs.match(/(?:^|[\t\n\f\r ])style[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r >]+))/i);
  if (!m) return "";
  return (m[1] ?? m[2] ?? m[3] ?? "").replace(/\/\*[\s\S]*?\*\//g, "");
}

// The hidden container kinds an opening tag's attributes announce.
function attrsHiddenKinds(attrs) {
  const kinds = [];
  // `hidden` attribute (not aria-hidden / data-hidden), bare or hidden="".
  if (/(?:^|[\t\n\f\r ])hidden(?:[\t\n\f\r \/=>]|$)/i.test(attrs)) kinds.push("hidden");
  const style = styleFromAttrs(attrs);
  if (/(?:^|;|\s)display\s*:\s*none\b/i.test(style)) kinds.push("display:none");
  if (/(?:^|;|\s)visibility\s*:\s*hidden\b/i.test(style)) kinds.push("visibility:hidden");
  return kinds;
}

// Drops the hidden container kinds in `kinds` (default: all of HIDDEN_KINDS):
// <head>, <template>, <noscript>, and every element (with its subtree) whose
// opening tag carries `hidden` or an inline display:none / visibility:hidden
// style.  Unclosed hidden elements drop to end of document, as a browser keeps
// them hidden.  Returns the reduced HTML string.
export function stripHiddenHtml(html, kinds = HIDDEN_KINDS) {
  const set = new Set(kinds);
  let s = String(html).replace(/<!--[\s\S]*?-->/g, " ");
  for (const tag of ["head", "template", "noscript"]) {
    if (set.has(tag)) s = s.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, "gi"), " ");
  }
  const tagRe = /<([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>/g;
  let out = "";
  let i = 0;
  while (i < s.length) {
    tagRe.lastIndex = i;
    const m = tagRe.exec(s);
    if (!m) {
      out += s.slice(i);
      break;
    }
    if (!attrsHiddenKinds(m[2]).some((k) => set.has(k))) {
      out += s.slice(i, m.index + m[0].length);
      i = m.index + m[0].length;
      continue;
    }
    out += s.slice(i, m.index) + " ";
    const tag = m[1].toLowerCase();
    const start = m.index + m[0].length;
    if (VOID_TAGS.has(tag) || /\/\s*$/.test(m[2])) {
      i = start;
      continue;
    }
    const open = new RegExp(`<${tag}\\b[^>]*>`, "gi");
    const close = new RegExp(`<\\/${tag}\\s*>`, "gi");
    let depth = 1;
    let pos = start;
    let end = s.length; // unclosed hidden element hides to the end
    while (pos < s.length) {
      open.lastIndex = pos;
      close.lastIndex = pos;
      const o = open.exec(s);
      const c = close.exec(s);
      if (!c) break;
      if (o && o.index < c.index && !/\/\s*>$/.test(o[0])) {
        depth++;
        pos = o.index + o[0].length;
      } else {
        depth--;
        pos = c.index + c[0].length;
        if (depth === 0) {
          end = pos;
          break;
        }
      }
    }
    i = end;
  }
  return out;
}

// The reduced rendering: hidden regions removed, then both strippers applied.
export function visibleHtmlTexts(html) {
  const reduced = stripHiddenHtml(html);
  return {
    blockInline: stripHtml(reduced, "block-inline"),
    everyTag: stripHtml(reduced, "every-tag"),
  };
}

// ── excerpt chrome removal ──────────────────────────────────────────────────
// Quote matching is unchanged.  The excerpt context window is cut from a
// chrome-reduced rendering of the content scope when the quote survives that
// reduction, so site header/footer, navigation, sidebars, buttons, skip links,
// screen-reader helper blocks and aria-hidden chrome do not leak into a stored
// excerpt.  Scope order: <main>, a unique <article>, the whole page (the
// whole-page pass also drops <header>/<footer>; inside a content scope they
// can be an article title or footer — e.g. Quarto's title block).  If the
// quote is absent from the reduced text the caller falls back to the matched
// rendering's text, so no excerpt can lose the sentence it quotes.

const CHROME_TAGS_PAGE = new Set(["nav", "aside", "header", "footer", "button"]);
const CHROME_TAGS_SCOPED = new Set(["nav", "aside", "button"]);
const CHROME_ROLES = new Set(["navigation", "banner", "contentinfo", "complementary", "search", "dialog", "region"]);
// Class tokens that name viewport chrome rather than article text: screen-
// reader helpers, skip links, sticky-header bands (a header pinned to the
// viewport — e.g. GitHub's blob header shows the file name, line/size stats
// and Raw/Blame actions above the file) and file-size/line-count banners.
const CHROME_CLASS = /sr-only|visually-?hidden|^skip|^sticky-?header|^react-code-size-details|^codeSizeDetails|^code-size-details/i;
const CHROME_ID = /sticky-?header/i;
// A GitHub "History" action link (data-component="LinkButton") that points at
// the commit log of a single file: /<owner>/<repo>/commits/<ref>/<path>.
const FILE_HISTORY_HREF = /\/commits\/[^/?#]+\/.+/;

function attrValue(attrs, name) {
  const m = attrs.match(
    new RegExp(`(?:^|[\\t\\n\\f\\r ])${name}[\\t\\n\\f\\r ]*=[\\t\\n\\f\\r ]*(?:"([^"]*)"|'([^']*)'|([^\\t\\n\\f\\r >]+))`, "i"),
  );
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
}

function chromePredicate(scoped) {
  const tags = scoped ? CHROME_TAGS_SCOPED : CHROME_TAGS_PAGE;
  return (tag, attrs) => {
    if (tags.has(tag)) return true;
    const hidden = attrValue(attrs, "aria-hidden");
    if (hidden !== null && hidden.trim().toLowerCase() === "true") return true;
    const role = attrValue(attrs, "role");
    if (role !== null && CHROME_ROLES.has(role.trim().toLowerCase())) return true;
    const label = attrValue(attrs, "aria-label");
    if (label !== null && /^skip to /i.test(label.trim())) return true;
    const id = attrValue(attrs, "id");
    if (id !== null && CHROME_ID.test(id)) return true;
    const cls = attrValue(attrs, "class");
    if (cls !== null && cls.split(/\s+/).some((t) => CHROME_CLASS.test(t))) return true;
    if (tag === "a" && attrValue(attrs, "data-component") === "LinkButton") {
      const href = attrValue(attrs, "href") ?? "";
      if (FILE_HISTORY_HREF.test(href)) return true;
    }
    return false;
  };
}

// End offset of the element opened just before `start` (matching close tag,
// nesting-aware; an unclosed element runs to the end of the string).
function elementEnd(s, tag, start) {
  const open = new RegExp(`<${tag}\\b[^>]*>`, "gi");
  const close = new RegExp(`<\\/${tag}\\s*>`, "gi");
  let depth = 1;
  let pos = start;
  let end = s.length;
  while (pos < s.length) {
    open.lastIndex = pos;
    close.lastIndex = pos;
    const o = open.exec(s);
    const c = close.exec(s);
    if (!c) break;
    if (o && o.index < c.index && !/\/\s*>$/.test(o[0])) {
      depth++;
      pos = o.index + o[0].length;
    } else {
      depth--;
      pos = c.index + c[0].length;
      if (depth === 0) {
        end = pos;
        break;
      }
    }
  }
  return end;
}

export function stripChromeHtml(html, { scoped = false } = {}) {
  const isChrome = chromePredicate(scoped);
  const s = String(html).replace(/<!--[\s\S]*?-->/g, " ");
  const tagRe = /<([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>/g;
  let out = "";
  let i = 0;
  while (i < s.length) {
    tagRe.lastIndex = i;
    const m = tagRe.exec(s);
    if (!m) {
      out += s.slice(i);
      break;
    }
    const tag = m[1].toLowerCase();
    if (!isChrome(tag, m[2])) {
      out += s.slice(i, m.index + m[0].length);
      i = m.index + m[0].length;
      continue;
    }
    out += s.slice(i, m.index) + " ";
    const start = m.index + m[0].length;
    if (VOID_TAGS.has(tag) || /\/\s*$/.test(m[2])) {
      i = start;
      continue;
    }
    i = elementEnd(s, tag, start);
  }
  return out;
}

function contentScope(html) {
  const main = /<main\b[^>]*>/i.exec(html);
  if (main) {
    const start = main.index + main[0].length;
    return { kind: "main", html: html.slice(start, elementEnd(html, "main", start)) };
  }
  const articles = [...html.matchAll(/<article\b[^>]*>/gi)];
  if (articles.length === 1) {
    const start = articles[0].index + articles[0][0].length;
    return { kind: "article", html: html.slice(start, elementEnd(html, "article", start)) };
  }
  // Docs sites without <main>/<article> often mark the content host by id
  // (e.g. AWS docs: div#main-content inside div#main, after the page banner
  // and breadcrumbs).  Scoping to it keeps those banners out of the window.
  const mainContent = /<([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*\bid="main-content"[^>]*>/i.exec(html);
  if (mainContent) {
    const start = mainContent.index + mainContent[0].length;
    const tag = mainContent[1].toLowerCase();
    return { kind: "main-content", html: html.slice(start, elementEnd(html, tag, start)) };
  }
  return { kind: "page", html };
}

function excerptRenderingEntries(html) {
  const entries = [];
  const push = (prefix, reduced) => {
    entries.push({ rendering: "html-excerpt", variant: `${prefix}-block-inline`, text: stripHtml(reduced, "block-inline") });
    entries.push({ rendering: "html-excerpt", variant: `${prefix}-every-tag`, text: stripHtml(reduced, "every-tag") });
  };
  const scope = contentScope(html);
  if (scope.kind !== "page") {
    push(scope.kind, stripChromeHtml(stripHiddenHtml(scope.html), { scoped: true }));
  }
  push("page", stripChromeHtml(stripHiddenHtml(html)));
  return entries;
}

// The text to cut the ±window excerpt from: the chrome-reduced content scope
// when the quote survives it under both strippers, else `fallback` (the
// matched rendering's own text).  Matching is never changed here.
export function excerptBaseText(texts, quote, fallback) {
  const q = normaliseQuote(quote);
  if (q.length === 0) return fallback;
  for (const prefix of ["main", "article", "main-content", "page"]) {
    const block = texts.find((t) => t.rendering === "html-excerpt" && t.variant === `${prefix}-block-inline`);
    const every = texts.find((t) => t.rendering === "html-excerpt" && t.variant === `${prefix}-every-tag`);
    if (block && every && block.text.includes(q) && every.text.includes(q)) return block.text;
  }
  return fallback;
}

// normalise.mjs's shared stripper drops <template>/<noscript> bodies outright.
// If the full-text renderings did the same, a quote inside <template> would be
// indistinguishable from a quote that is not there at all.  For the FULL-text
// renderings only, unmask those two containers as <div> so their text is
// matchable; the reduced rendering drops them again and the match is reported
// as hidden-only (quote-missing).  <script>/<style>/<svg> bodies stay dropped
// everywhere — they never render text.
function unmaskHiddenContainers(html) {
  return String(html).replace(/<(\/?)(template|noscript)\b([^>]*)>/gi, "<$1div$3>");
}

// The HTML text renderings for one page: full text under both strippers, the
// hidden-DOM reduced rendering under both strippers (the gate), and per hidden
// container kind the text with only that kind removed (names the container
// when a quote is hidden-only).
export function htmlMatchTexts(html) {
  const full = unmaskHiddenContainers(html);
  const visible = visibleHtmlTexts(html);
  const texts = [
    { rendering: "html", variant: "block-inline", text: stripHtml(full, "block-inline") },
    { rendering: "html", variant: "every-tag", text: stripHtml(full, "every-tag") },
    { rendering: "html", variant: "visible-block-inline", text: visible.blockInline },
    { rendering: "html", variant: "visible-every-tag", text: visible.everyTag },
  ];
  for (const kind of HIDDEN_KINDS) {
    const without = unmaskHiddenContainers(stripHiddenHtml(html, [kind]));
    texts.push({
      rendering: "html-hidden",
      variant: kind,
      blockInline: stripHtml(without, "block-inline"),
      everyTag: stripHtml(without, "every-tag"),
    });
  }
  texts.push(...excerptRenderingEntries(html));
  return texts;
}

// Every text rendering of one fetched page, in match priority order.
async function renderingsFor(url, buf, fetchImpl) {
  const texts = [];
  if (isPdfBuffer(buf)) {
    const layout = pdfToText(buf, { layout: true });
    if (layout !== null) texts.push({ rendering: "pdf", variant: "layout", text: normaliseQuote(layout) });
    // pdftotext plain (non-layout) is the reading-order extraction: on a
    // two-column paper -layout interleaves the right column line by line, so
    // the plain variant is the only one that can carry column text.  Raw buffer
    // bytes are a last resort when the pdftotext binary is unavailable.
    const plain = pdfToText(buf, { layout: false });
    texts.push({ rendering: "pdf", variant: "plain", text: normaliseQuote(plain ?? buf.toString("utf8")) });
    return texts;
  }
  const html = buf.toString("utf8");
  // Fixed order: html -> discourse-md -> script-payload (pdf is the buffer
  // branch above).  matchQuote scans by rendering name in RENDERINGS order, so
  // this push order only keeps the texts array legible.
  texts.push(...htmlMatchTexts(html));
  if (looksLikeDiscourse(html)) {
    const mdUrl = discourseMdUrl(url);
    if (mdUrl) {
      const md = await fetchWithRetry(mdUrl, fetchImpl);
      if (md.ok) {
        texts.push({
          rendering: "discourse-md",
          variant: "md",
          text: normaliseQuote(stripHtml(md.body.toString("utf8"), "every-tag")),
        });
      }
    }
  }
  const payload = scriptPayloadText(html);
  if (payload) {
    texts.push({
      rendering: "script-payload",
      variant: githubBlobVariant(html) ?? "payload",
      excerptBase: githubRawLinesText(html),
      text: payload,
    });
  }
  return texts;
}

// GitHub's blob view embeds the file's raw lines as JSON in a <script> block
// ("rawLines" under "codeViewBlobLayoutRoute.StyledBlob").  A page carrying
// that shape but no rendered lines is the JSON-only blob variant.
function hasGithubBlobPayload(html) {
  const scripts = [...String(html).matchAll(/<script[^>]*>([\s\S]*?)<\/script\s*>/gi)];
  return scripts.some((m) => /"rawLines"\s*:|codeViewBlobLayoutRoute/.test(m[1]));
}

// Rendered-line markup of a GitHub blob view: the line-number cells and the
// code cells (current React markup uses react-file-line + data-line-number;
// pre-React markup used blob-code-inner).  Script bodies are dropped first so
// a file whose OWN text contains these strings (e.g. an HTML file quoted in
// rawLines) is not mistaken for rendered lines.
const RENDERED_LINE_MARKUP = /data-line-number\s*=|react-file-line|blob-code-inner/i;

export function hasGithubRenderedLines(html) {
  const markup = String(html).replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ");
  return RENDERED_LINE_MARKUP.test(markup);
}

// The variant name for a script-payload match on a GitHub blob page, or null
// when the page does not carry the blob payload.  "blob-json-only" is reserved
// for a page with NO rendered lines; when the page renders line-numbered
// cells and the payload still won, the real cause is the every-tag stripper
// splitting highlight tokens — "blob-rendered-span-split".
export const BLOB_VARIANTS = ["blob-json-only", "blob-rendered-span-split"];

export function githubBlobVariant(html) {
  if (!hasGithubBlobPayload(html)) return null;
  return hasGithubRenderedLines(html) ? "blob-rendered-span-split" : "blob-json-only";
}

// End index of the JSON array opening at `start` (string-aware), or -1.
function jsonArrayEnd(s, start) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "[") depth++;
    else if (c === "]") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// The file's own lines from a GitHub blob payload's `"rawLines"` JSON array,
// normalised for windowing — the excerpt base for a payload match.  Null when
// the page carries no non-empty rawLines array, so the window falls back to
// the matched payload text.
export function githubRawLinesText(html) {
  const scripts = [...String(html).matchAll(/<script[^>]*>([\s\S]*?)<\/script\s*>/gi)];
  for (const m of scripts) {
    const body = m[1];
    const key = body.search(/"rawLines"\s*:/);
    if (key < 0) continue;
    const start = body.indexOf("[", key);
    if (start < 0) continue;
    const end = jsonArrayEnd(body, start);
    if (end < 0) continue;
    let lines;
    try {
      lines = JSON.parse(body.slice(start, end + 1));
    } catch {
      continue;
    }
    if (!Array.isArray(lines)) continue;
    const text = normaliseQuote(lines.filter((l) => typeof l === "string").join("\n"));
    if (text.length > 0) return text;
  }
  return null;
}

async function loadPage(url, fetchImpl) {
  const res = await fetchWithRetry(url, fetchImpl);
  if (!res.ok) return { cls: res.cls, status: res.status, error: res.error, texts: [] };
  return { cls: CLASSES.OK, status: 200, error: null, texts: await renderingsFor(url, res.body, fetchImpl) };
}

// HTML must match under BOTH tag strippers (block-inline and every-tag) in the
// hidden-DOM reduced rendering — that is rendered text.  A quote that matches
// only the full HTML (hidden containers unmasked) is NOT rendered text: the
// match returns { hiddenOnly: <container kind> } so the caller classifies it
// quote-missing.  PDF, script-payload and discourse-md match under any one of
// their texts and report which variant matched.
export function matchQuote(texts, quote) {
  const q = normaliseQuote(quote);
  if (q.length === 0) return null;
  const pick = (variant) => texts.find((t) => t.rendering === "html" && t.variant === variant);
  const block = pick("block-inline");
  const every = pick("every-tag");
  const visBlock = pick("visible-block-inline");
  const visEvery = pick("visible-every-tag");
  if (visBlock && visEvery && visBlock.text.includes(q) && visEvery.text.includes(q)) {
    return { rendering: "html", variant: "block-inline", text: block ? block.text : visBlock.text };
  }
  if (block && every && block.text.includes(q) && every.text.includes(q)) {
    // Hidden-only: the kind whose removal makes the quote disappear is the
    // container hiding it (HIDDEN_KINDS order picks the outermost candidate).
    const hiding = texts.find(
      (t) => t.rendering === "html-hidden" && !(t.blockInline.includes(q) && t.everyTag.includes(q)),
    );
    return { rendering: null, hiddenOnly: hiding ? hiding.variant : "hidden" };
  }
  // First matching rendering in the fixed priority order wins; a later
  // rendering never overrides an earlier hit (html was checked above).
  for (const name of RENDERINGS) {
    if (name === "html") continue;
    for (const t of texts) {
      if (t.rendering === name && t.text.includes(q)) {
        return { rendering: name, variant: t.variant, text: t.text, excerptBase: t.excerptBase ?? null };
      }
    }
  }
  return null;
}

function classifySource(source, normUrl, page) {
  const base = { id: source.id, url: source.url, normUrl };
  if (page.cls === CLASSES.NETWORK_ERROR) {
    return { ...base, status: page.status ?? null, cls: CLASSES.NETWORK_ERROR, rendering: null, excerpt: null, error: page.error };
  }
  if (page.cls === CLASSES.HTTP_ERROR) {
    return { ...base, status: page.status, cls: CLASSES.HTTP_ERROR, rendering: null, excerpt: null, error: page.error };
  }
  const hit = matchQuote(page.texts, source.quote);
  if (!hit) {
    return { ...base, status: 200, cls: CLASSES.QUOTE_MISSING, rendering: null, excerpt: null, error: "quote not found" };
  }
  if (hit.hiddenOnly) {
    return {
      ...base,
      status: 200,
      cls: CLASSES.QUOTE_MISSING,
      rendering: null,
      excerpt: null,
      hidden_only: hit.hiddenOnly,
      error: `quote only inside hidden container (${hit.hiddenOnly})`,
    };
  }
  // The ±200 window: html cuts from the chrome-reduced content scope; a
  // payload match cuts from the payload's rawLines segment (the file's text)
  // when the quote is there, else from the matched payload text.
  let excerptText = hit.text;
  if (hit.rendering === "html") excerptText = excerptBaseText(page.texts, source.quote, hit.text);
  else if (hit.excerptBase) excerptText = hit.excerptBase;
  const excerpt = excerptAround(excerptText, source.quote, 200) ?? excerptAround(hit.text, source.quote, 200);
  const r = { ...base, status: 200, cls: CLASSES.OK, rendering: hit.rendering, excerpt, error: null };
  // Which variant matched is recorded on the excerpt so an auditor sees the
  // extraction path that produced it: PDF layout | plain, and the GitHub blob
  // payload shapes (script-payload with embedded "rawLines"): "blob-json-only"
  // (no rendered lines on the page) or "blob-rendered-span-split" (rendered
  // lines present; the payload won because every-tag splits highlight spans).
  // A generic script-payload match carries no variant marker.
  if (hit.rendering === "pdf" && hit.variant) r.variant = hit.variant;
  if (hit.rendering === "script-payload" && BLOB_VARIANTS.includes(hit.variant)) r.variant = hit.variant;
  return r;
}

async function mapPool(items, concurrency, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

// Live check of every source.  Never writes anything.
export async function verifySources({ contentDir, fetchImpl = fetch, concurrency = DEFAULT_CONCURRENCY, onSource = null } = {}) {
  const sources = loadSources(contentDir);
  const uniqueUrls = [];
  const seen = new Set();
  for (const s of sources) {
    const key = normaliseUrl(s.url);
    if (!seen.has(key)) {
      seen.add(key);
      uniqueUrls.push(key);
    }
  }
  const pages = new Map();
  const loaded = await mapPool(uniqueUrls, concurrency, async (url) => loadPage(url, fetchImpl));
  uniqueUrls.forEach((url, i) => pages.set(url, loaded[i]));

  const results = [];
  for (const s of sources) {
    const key = normaliseUrl(s.url);
    const r = classifySource(s, key, pages.get(key));
    results.push(r);
    if (onSource) onSource(r);
  }
  return results;
}

export function reportLine(r, date = today()) {
  return `${r.id} | ${r.url} | ${r.status ?? "-"} | ${r.cls} | ${date}`;
}

// Extra detail line printed after a quote-missing report line when the only
// match was inside a hidden container (not rendered text — also quote-missing).
export function hiddenOnlyLine(r) {
  return r.hidden_only ? `${r.id} | quote-missing (hidden-only: ${r.hidden_only})` : null;
}

// Precedence 1 > 3 > 2; 0 only when every source is ok.
export function exitCodeFor(results) {
  if (results.some((r) => r.cls === CLASSES.QUOTE_MISSING)) return 1;
  if (results.some((r) => r.cls === CLASSES.HTTP_ERROR)) return 3;
  if (results.some((r) => r.cls === CLASSES.NETWORK_ERROR)) return 2;
  return 0;
}

export function summarise(results) {
  const counts = { ok: 0, "quote-missing": 0, "http-error": 0, "network-error": 0 };
  for (const r of results) counts[r.cls] = (counts[r.cls] ?? 0) + 1;
  return counts;
}

export function summaryLine(name, results, code) {
  const c = summarise(results);
  return `${name}: ${results.length} sources — ${c.ok} ok, ${c["quote-missing"]} quote-missing, ${c["http-error"]} http-error, ${c["network-error"]} network-error — exit ${code}`;
}
