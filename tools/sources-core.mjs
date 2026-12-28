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
// Hidden-DOM suspicion (WARNING ONLY, exit code unchanged): the two HTML
// strippers are blind to CSS, so text in a display:none panel (e.g. a
// Fumadocs "copy markdown" block) looks rendered.  A third, reduced rendering
// drops <template>, <noscript>, <head>, and any element carrying a `hidden`
// attribute or an inline style with display:none / visibility:hidden.  When
// the quote matches the full HTML text but NOT this reduced rendering the
// result (and the written excerpt) carries hidden_suspect: true and fetch /
// verify print `id | hidden-suspect`.
// LIMITS: hiding by class (Tailwind `hidden`), external stylesheet, media
// query, aria-hidden, collapsed <details> or off-screen position cannot be
// seen without a browser — the rendered Ctrl-F gate at QA covers those.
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
export const RENDERINGS = ["html", "pdf", "script-payload", "discourse-md"];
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

// ── hidden-DOM suspicion (warning only) ─────────────────────────────────────
// Regex-level approximation: no browser, no CSS engine.  See the header for
// what is dropped and what this cannot see (class-based hiding).

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);

function attrsSayHidden(attrs) {
  // `hidden` attribute (not aria-hidden / data-hidden), bare or hidden="".
  if (/(?:^|[\t\n\f\r ])hidden(?:[\t\n\f\r \/=>]|$)/i.test(attrs)) return true;
  const m = attrs.match(/(?:^|[\t\n\f\r ])style[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r >]+))/i);
  if (!m) return false;
  const style = (m[1] ?? m[2] ?? m[3] ?? "").replace(/\/\*[\s\S]*?\*\//g, "");
  return /(?:^|;|\s)display\s*:\s*none\b/i.test(style) || /(?:^|;|\s)visibility\s*:\s*hidden\b/i.test(style);
}

// Drops <head>, <template>, <noscript> and every element (with its subtree)
// whose opening tag carries `hidden` or an inline display:none /
// visibility:hidden style.  Unclosed hidden elements drop to end of document,
// as a browser keeps them hidden.  Returns the reduced HTML string.
export function stripHiddenHtml(html) {
  let s = String(html)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(head|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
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
    if (!attrsSayHidden(m[2])) {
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

// normalise.mjs's shared stripper drops <template>/<noscript> bodies outright.
// If the full-text renderings did the same, a quote inside <template> would be
// a hard quote-missing before the reduced rendering could even see it.  For the
// FULL-text renderings only, unmask those two containers as <div> so their
// text is matchable; the reduced rendering drops them again and the match is
// flagged hidden_suspect (warning, exit code unchanged).  <script>/<style>/<svg>
// bodies stay dropped everywhere — they never render text.
function unmaskHiddenContainers(html) {
  return String(html).replace(/<(\/?)(template|noscript)\b([^>]*)>/gi, "<$1div$3>");
}

// The four HTML text renderings for one page: full text under both strippers
// (match) plus the hidden-DOM reduced rendering under both strippers (flag).
export function htmlMatchTexts(html) {
  const full = unmaskHiddenContainers(html);
  const visible = visibleHtmlTexts(html);
  return [
    { rendering: "html", variant: "block-inline", text: stripHtml(full, "block-inline") },
    { rendering: "html", variant: "every-tag", text: stripHtml(full, "every-tag") },
    { rendering: "html", variant: "visible-block-inline", text: visible.blockInline },
    { rendering: "html", variant: "visible-every-tag", text: visible.everyTag },
  ];
}

// Every text rendering of one fetched page, in match priority order.
async function renderingsFor(url, buf, fetchImpl) {
  const texts = [];
  if (isPdfBuffer(buf)) {
    const layout = pdfToText(buf, { layout: true });
    if (layout !== null) texts.push({ rendering: "pdf", variant: "layout", text: normaliseQuote(layout) });
    texts.push({ rendering: "pdf", variant: "plain", text: normaliseQuote(buf.toString("utf8")) });
    return texts;
  }
  const html = buf.toString("utf8");
  texts.push(...htmlMatchTexts(html));
  const payload = scriptPayloadText(html);
  if (payload) texts.push({ rendering: "script-payload", variant: "payload", text: payload });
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
  return texts;
}

async function loadPage(url, fetchImpl) {
  const res = await fetchWithRetry(url, fetchImpl);
  if (!res.ok) return { cls: res.cls, status: res.status, error: res.error, texts: [] };
  return { cls: CLASSES.OK, status: 200, error: null, texts: await renderingsFor(url, res.body, fetchImpl) };
}

// HTML must match under BOTH tag strippers (block-inline and every-tag);
// PDF, script-payload and discourse-md match under any one of their texts.
// An HTML match that does NOT survive the hidden-DOM reduced rendering is
// returned with hiddenSuspect: true (warning only — never changes the class).
export function matchQuote(texts, quote) {
  const q = normaliseQuote(quote);
  if (q.length === 0) return null;
  const block = texts.find((t) => t.rendering === "html" && t.variant === "block-inline");
  const every = texts.find((t) => t.rendering === "html" && t.variant === "every-tag");
  if (block && every && block.text.includes(q) && every.text.includes(q)) {
    const visBlock = texts.find((t) => t.rendering === "html" && t.variant === "visible-block-inline");
    const visEvery = texts.find((t) => t.rendering === "html" && t.variant === "visible-every-tag");
    const visible = Boolean(visBlock && visEvery && visBlock.text.includes(q) && visEvery.text.includes(q));
    return { rendering: "html", text: block.text, hiddenSuspect: !visible };
  }
  for (const name of ["pdf", "script-payload", "discourse-md"]) {
    for (const t of texts) {
      if (t.rendering === name && t.text.includes(q)) return { rendering: name, text: t.text, hiddenSuspect: false };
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
  const excerpt = excerptAround(hit.text, source.quote, 200);
  const r = { ...base, status: 200, cls: CLASSES.OK, rendering: hit.rendering, excerpt, error: null };
  if (hit.hiddenSuspect) r.hidden_suspect = true;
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

// Extra warning line printed after the report line (never affects the exit code).
export function hiddenSuspectLine(r) {
  return r.hidden_suspect === true ? `${r.id} | hidden-suspect` : null;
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
