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
  texts.push({ rendering: "html", variant: "block-inline", text: stripHtml(html, "block-inline") });
  texts.push({ rendering: "html", variant: "every-tag", text: stripHtml(html, "every-tag") });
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
export function matchQuote(texts, quote) {
  const q = normaliseQuote(quote);
  if (q.length === 0) return null;
  const block = texts.find((t) => t.rendering === "html" && t.variant === "block-inline");
  const every = texts.find((t) => t.rendering === "html" && t.variant === "every-tag");
  if (block && every && block.text.includes(q) && every.text.includes(q)) {
    return { rendering: "html", text: block.text };
  }
  for (const name of ["pdf", "script-payload", "discourse-md"]) {
    for (const t of texts) {
      if (t.rendering === name && t.text.includes(q)) return { rendering: name, text: t.text };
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
  return { ...base, status: 200, cls: CLASSES.OK, rendering: hit.rendering, excerpt, error: null };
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
