// Live-path tests through the real fetch path: a local http.createServer stands
// in for the web.  Covers fetch-sources.mjs (writes excerpts only on success)
// and verify-sources.mjs (read-only, exit taxonomy 0 / 1 / 2 / 3).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, cpSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { normaliseQuote, pdfToText, stripHtml } from "./normalise.mjs";
import { excerptBaseText, githubBlobVariant, githubRawLinesText, hiddenOnlyLine, htmlMatchTexts, matchQuote, stripChromeHtml, stripHiddenHtml, visibleHtmlTexts } from "./sources-core.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FETCH_SOURCES = join(HERE, "fetch-sources.mjs");
const VERIFY_SOURCES = join(HERE, "verify-sources.mjs");
const FETCH_ESCAPE_FIXTURE = join(HERE, "fixtures", "fetch-escape-id");
const TODAY = new Date().toISOString().slice(0, 10);

function runScript(script, contentDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      env: { ...process.env, WIKI_CONTENT_DIR: contentDir },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${script} timed out\n${stdout}\n${stderr}`));
    }, 60_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      const text = `${stdout}${stderr}`.trim();
      resolve({ status: code, stdout, stderr, lines: text ? text.split(/\r?\n/) : [] });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    return await fn(`http://127.0.0.1:${port}`, port);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

async function refusedPort() {
  const server = http.createServer(() => {});
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  await new Promise((r) => server.close(r));
  return port;
}

function makeContentDir(sources, excerpts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "wiki-live-"));
  writeFileSync(join(dir, "sources.json"), JSON.stringify({ sources }, null, 2) + "\n");
  if (Object.keys(excerpts).length > 0) {
    mkdirSync(join(dir, ".sources"), { recursive: true });
    for (const [id, ex] of Object.entries(excerpts)) {
      writeFileSync(join(dir, ".sources", `${id}.json`), JSON.stringify(ex, null, 2) + "\n");
    }
  }
  return dir;
}

function hashTree(dir) {
  if (!existsSync(dir)) return "absent";
  const h = createHash("sha256");
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) {
        h.update(`D:${relative(dir, p)}\n`);
        walk(p);
      } else {
        h.update(`F:${relative(dir, p)}\n`);
        h.update(readFileSync(p));
      }
    }
  };
  walk(dir);
  return h.digest("hex");
}

function buildPdf(stream, mediaBox) {
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [${mediaBox}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n`,
    `4 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];
  let out = "%PDF-1.4\n";
  const offs = [];
  for (const o of objs) {
    offs.push(out.length);
    out += o;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offs) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

function makePdf(text) {
  return buildPdf(`BT /F1 12 Tf 20 100 Td (${text}) Tj ET`, "0 0 2000 144");
}

// Two-column page: a left-column paragraph wrapping mid-sentence beside a
// right-column code listing.  pdftotext -layout puts a right-column line on
// every left-column line, so the sentence is contiguous only in pdftotext
// plain (non-layout) reading-order output — the Chen et al. arXiv:2107.03374
// shape (the paper's pass@k body sentence sits beside the code listing).
const TWO_COLUMN_QUOTE =
  "we generate n >= k samples per task and count the number of correct samples which pass unit tests, and calculate the unbiased estimator.";

function makeTwoColumnPdf() {
  const esc = (s) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const left = [
    "Instead, to evaluate pass at k,",
    "we generate n >= k samples per task",
    "and count the number of correct",
    "samples which pass unit tests, and",
    "calculate the unbiased estimator.",
  ];
  const right = [
    "def estimate(n: int, c: int, k: int):",
    "    return 1.0 - comb(n - c, k)",
    "    / comb(n, k)",
    "print(estimate(200, 10, 1))",
  ];
  let ops = "";
  for (const [i, line] of left.entries()) ops += `BT /F1 9 Tf 50 ${700 - i * 12} Td (${esc(line)}) Tj ET\n`;
  for (const [i, line] of right.entries()) ops += `BT /F1 9 Tf 340 ${700 - i * 12} Td (${esc(line)}) Tj ET\n`;
  return buildPdf(ops, "0 0 612 792");
}

const html = (body) => `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;

function excerptOf(dir, id) {
  return JSON.parse(readFileSync(join(dir, ".sources", `${id}.json`), "utf8"));
}

test("fetch-sources: clean page exits 0 and writes an excerpt with status 200", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html("<p>Alpha context. The quote sentence survives whitespace checks. Omega context.</p>"));
    },
    async (base) => {
      const url = `${base}/page`;
      const dir = makeContentDir([{ id: "s1", url, quote: "The quote sentence survives whitespace checks" }]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.ok(r.lines.includes(`s1 | ${url} | 200 | ok | ${TODAY}`), r.stdout);
        assert.match(r.stdout, /fetch-sources: written 1 \/ unchanged 0 \/ kept-old 0/);
        const ex = excerptOf(dir, "s1");
        assert.equal(ex.url, url);
        assert.equal(ex.status, 200);
        assert.equal(ex.rendering, "html");
        assert.match(ex.fetchedAt, /^\d{4}-\d{2}-\d{2}$/);
        assert.ok(ex.excerpt.includes("The quote sentence survives whitespace checks."));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("fetch-sources: mutated quote exits 1 and writes nothing", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html("<p>The page was edited and no longer carries the sentence.</p>"));
    },
    async (base) => {
      const url = `${base}/page`;
      const dir = makeContentDir([{ id: "s1", url, quote: "this sentence is not on the page" }]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.ok(r.lines.includes(`s1 | ${url} | 200 | quote-missing | ${TODAY}`), r.stdout);
        assert.match(r.stdout, /fetch-sources: written 0 \/ unchanged 0 \/ kept-old 1 \(s1\)/);
        assert.equal(existsSync(join(dir, ".sources", "s1.json")), false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("fetch-sources: 403 exits 3 and writes nothing", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(403, { "content-type": "text/html" });
      res.end("<h1>Forbidden</h1>");
    },
    async (base) => {
      const url = `${base}/blocked`;
      const dir = makeContentDir([{ id: "s1", url, quote: "anything" }]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 3, r.stdout + r.stderr);
        assert.ok(r.lines.includes(`s1 | ${url} | 403 | http-error | ${TODAY}`), r.stdout);
        assert.equal(existsSync(join(dir, ".sources", "s1.json")), false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("fetch-sources: refused port exits 2", async () => {
  const port = await refusedPort();
  const url = `http://127.0.0.1:${port}/page`;
  const dir = makeContentDir([{ id: "s1", url, quote: "anything" }]);
  try {
    const r = await runScript(FETCH_SOURCES, dir);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.ok(r.lines.includes(`s1 | ${url} | - | network-error | ${TODAY}`), r.stdout);
    assert.equal(existsSync(join(dir, ".sources", "s1.json")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fetch-sources: an HTML quote must survive BOTH tag strippers", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html("<div>alpha<span>beta</span>gamma</div>"));
    },
    async (base) => {
      const url = `${base}/page`;
      const dir = makeContentDir([
        { id: "s-both", url, quote: "alpha" },
        { id: "s-every-only", url, quote: "alpha beta gamma" },
        { id: "s-block-only", url, quote: "alphabetagamma" },
      ]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.ok(r.lines.includes(`s-both | ${url} | 200 | ok | ${TODAY}`), r.stdout);
        assert.ok(r.lines.includes(`s-every-only | ${url} | 200 | quote-missing | ${TODAY}`), r.stdout);
        assert.ok(r.lines.includes(`s-block-only | ${url} | 200 | quote-missing | ${TODAY}`), r.stdout);
        assert.match(r.stdout, /written 1 \/ unchanged 0 \/ kept-old 2 \(s-every-only, s-block-only\)/);
        assert.equal(excerptOf(dir, "s-both").rendering, "html");
        assert.equal(existsSync(join(dir, ".sources", "s-every-only.json")), false);
        assert.equal(existsSync(join(dir, ".sources", "s-block-only.json")), false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("fetch-sources: quote inside a script payload records rendering script-payload", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html('<div id="app">shell only</div><script>window.__DATA__ = {"body":"the payload carries this sentence"}</script>'));
    },
    async (base) => {
      const url = `${base}/app`;
      const dir = makeContentDir([{ id: "s1", url, quote: "the payload carries this sentence" }]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        const ex = excerptOf(dir, "s1");
        assert.equal(ex.rendering, "script-payload");
        assert.equal("variant" in ex, false, "a generic script payload is not the GitHub blob JSON-only variant");
        assert.ok(ex.excerpt.includes("the payload carries this sentence"));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("fetch-sources: Discourse shell falls back to <url>.md and records discourse-md", async () => {
  await withServer(
    (req, res) => {
      if (req.url === "/t/topic/1.md") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("# Topic\n\nThe discourse markdown carries this sentence.\n");
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html('<meta name="generator" content="Discourse 3.2"><div id="main">loading…</div>'));
    },
    async (base) => {
      const url = `${base}/t/topic/1`;
      const dir = makeContentDir([{ id: "s1", url, quote: "The discourse markdown carries this sentence" }]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        const ex = excerptOf(dir, "s1");
        assert.equal(ex.rendering, "discourse-md");
        assert.ok(ex.excerpt.includes("The discourse markdown carries this sentence"));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("fetch-sources: PDF is recognised by %PDF- magic bytes even at a .txt URL", async () => {
  const pdf = makePdf("PDF quote sentence survives.");
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(pdf);
    },
    async (base) => {
      const url = `${base}/document.txt`;
      const dir = makeContentDir([{ id: "s1", url, quote: "PDF quote sentence survives." }]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        const ex = excerptOf(dir, "s1");
        assert.equal(ex.rendering, "pdf");
        assert.equal(ex.variant, "layout");
        assert.ok(ex.excerpt.includes("PDF quote sentence survives."));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("fetch-sources: two-column PDF — a sentence contiguous only in pdftotext plain matches with excerpt variant plain", async () => {
  const pdf = makeTwoColumnPdf();
  const layout = pdfToText(pdf, { layout: true });
  const plain = pdfToText(pdf, { layout: false });
  assert.ok(layout && plain, "pdftotext binary must be on PATH for the PDF tests");
  assert.ok(normaliseQuote(plain).includes(normaliseQuote(TWO_COLUMN_QUOTE)), "fixture premise: plain carries the sentence");
  assert.ok(
    !normaliseQuote(layout).includes(normaliseQuote(TWO_COLUMN_QUOTE)),
    "fixture premise: -layout interleaves the right-hand column",
  );
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "application/pdf" });
      res.end(pdf);
    },
    async (base) => {
      const url = `${base}/paper.pdf`;
      const dir = makeContentDir([{ id: "s-twocol", url, quote: TWO_COLUMN_QUOTE }]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.ok(r.lines.includes(`s-twocol | ${url} | 200 | ok | ${TODAY}`), r.stdout);
        const ex = excerptOf(dir, "s-twocol");
        assert.equal(ex.rendering, "pdf");
        assert.equal(ex.variant, "plain");
        assert.ok(ex.excerpt.includes(TWO_COLUMN_QUOTE));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("verify-sources: clean run exits 0 and leaves the content dir byte-identical", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html("<p>The live page still carries the verified sentence.</p>"));
    },
    async (base) => {
      const url = `${base}/page`;
      const dir = makeContentDir([{ id: "s1", url, quote: "The live page still carries the verified sentence" }], {
        s1: { url, fetchedAt: "2020-01-01", rendering: "html", status: 200, excerpt: "stale excerpt that is never refreshed by verify" },
      });
      try {
        const before = hashTree(dir);
        const r = await runScript(VERIFY_SOURCES, dir);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.ok(r.lines.includes(`s1 | ${url} | 200 | ok | ${TODAY}`), r.stdout);
        assert.match(r.stdout, /verify-sources: 1 sources — 1 ok, 0 quote-missing, 0 http-error, 0 network-error — exit 0/);
        assert.equal(hashTree(dir), before, "verify-sources must never write to the content dir");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("verify-sources: mutated page exits 1 and leaves the committed excerpt untouched", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html("<p>The page changed.</p>"));
    },
    async (base) => {
      const url = `${base}/page`;
      const dir = makeContentDir([{ id: "s1", url, quote: "The live page still carries the verified sentence" }], {
        s1: { url, fetchedAt: "2020-01-01", rendering: "html", status: 200, excerpt: "committed excerpt stays put" },
      });
      try {
        const before = hashTree(dir);
        const r = await runScript(VERIFY_SOURCES, dir);
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.ok(r.lines.includes(`s1 | ${url} | 200 | quote-missing | ${TODAY}`), r.stdout);
        assert.equal(hashTree(dir), before);
        assert.equal(excerptOf(dir, "s1").excerpt, "committed excerpt stays put");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("verify-sources: reports every source and applies exit precedence 1 > 3 > 2", async () => {
  await withServer(
    (req, res) => {
      if (req.url === "/forbidden") {
        res.writeHead(403);
        res.end("no");
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html("<p>page without the quote</p>"));
    },
    async (base) => {
      const deadPort = await refusedPort();
      const dir = makeContentDir(
        [
          { id: "s-http", url: `${base}/forbidden`, quote: "x" },
          { id: "s-net", url: `http://127.0.0.1:${deadPort}/page`, quote: "x" },
          { id: "s-rot", url: `${base}/page`, quote: "missing quote sentence" },
        ],
      );
      try {
        const r = await runScript(VERIFY_SOURCES, dir);
        // quote-missing (1) beats http-error (3) which beats network-error (2)
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.ok(r.lines.includes(`s-http | ${base}/forbidden | 403 | http-error | ${TODAY}`), r.stdout);
        assert.ok(r.lines.includes(`s-net | http://127.0.0.1:${deadPort}/page | - | network-error | ${TODAY}`), r.stdout);
        assert.ok(r.lines.includes(`s-rot | ${base}/page | 200 | quote-missing | ${TODAY}`), r.stdout);
        assert.match(r.stdout, /verify-sources: failed ids: s-http, s-net, s-rot/);
        assert.equal(existsSync(join(dir, ".sources")), false, "verify-sources must not create .sources");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("verify-sources: http-error (3) beats network-error (2); network alone exits 2", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(403);
      res.end("no");
    },
    async (base) => {
      const deadPort = await refusedPort();
      const dir = makeContentDir([
        { id: "s-http", url: `${base}/forbidden`, quote: "x" },
        { id: "s-net", url: `http://127.0.0.1:${deadPort}/page`, quote: "x" },
      ]);
      try {
        const mixed = await runScript(VERIFY_SOURCES, dir);
        assert.equal(mixed.status, 3, mixed.stdout + mixed.stderr);

        const netDir = makeContentDir([{ id: "s-net", url: `http://127.0.0.1:${deadPort}/page`, quote: "x" }]);
        try {
          const net = await runScript(VERIFY_SOURCES, netDir);
          assert.equal(net.status, 2, net.stdout + net.stderr);
        } finally {
          rmSync(netDir, { recursive: true, force: true });
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

// ── B3: fetch-sources path guard ────────────────────────────────────────────

test("fetch-sources: an id that escapes .sources/ is rejected (exit 1) before any fetch or write", async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "wiki-live-escape-"));
  const contentDir = join(sandbox, "content");
  try {
    mkdirSync(contentDir, { recursive: true });
    cpSync(join(FETCH_ESCAPE_FIXTURE, "sources.json"), join(contentDir, "sources.json"));
    const before = hashTree(sandbox);
    const r = await runScript(FETCH_SOURCES, contentDir);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /fetch-sources: invalid source id "\.\.\/\.\.\/escaped" — must match \^\[a-z0-9\]\+\(-\[a-z0-9\]\+\)\*\$; refusing to write/);
    assert.equal(r.stdout, "", "nothing is fetched or written when an id is unsafe");
    // nothing written anywhere: no escaped.json beside content/, no .sources/ created
    assert.equal(hashTree(sandbox), before);
    assert.equal(existsSync(join(sandbox, "escaped.json")), false);
    assert.equal(existsSync(join(contentDir, ".sources")), false);
    assert.deepEqual(readdirSync(sandbox), ["content"]);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("fetch-sources: valid kebab ids still write (guard does not reject normal ids)", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html("<p>A normal kebab id passes the guard.</p>"));
    },
    async (base) => {
      const url = `${base}/page`;
      const dir = makeContentDir([{ id: "a-normal-id-2", url, quote: "A normal kebab id passes the guard" }]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.equal(existsSync(join(dir, ".sources", "a-normal-id-2.json")), true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

// ── hidden-DOM rejection (hard failure) ─────────────────────────────────────

test("excerpt chrome: stripChromeHtml / excerptBaseText cut the window from the content scope", () => {
  const page = html(
    '<header><nav href="#">Site Home Docs</nav><button>Copy page</button></header>' +
      '<main><header id="title-block"><h1>Title heading</h1></header><aside>On this page Next steps</aside>' +
      "<p>Before sentence. The quoted sentence sits in the article body. After sentence.</p></main>" +
      "<footer>Copyright footer text</footer>",
  );
  const texts = htmlMatchTexts(page);
  const q = "The quoted sentence sits in the article body.";
  const hit = matchQuote(texts, q);
  assert.equal(hit.rendering, "html");
  const base = excerptBaseText(texts, q, hit.text);
  for (const chrome of ["Copy page", "Site Home", "On this page", "Copyright footer text"]) {
    assert.ok(!base.includes(chrome), `chrome leaked: ${chrome}`);
  }
  assert.ok(base.includes("Title heading"), "header inside <main> is article content, not page chrome");
  assert.ok(base.includes(q), "excerpt base still contains the quote");

  // stripChromeHtml itself: page-level drops header/footer; scoped keeps them.
  const stripped = stripChromeHtml(page);
  assert.ok(!stripped.includes("Site Home") && !stripped.includes("Copyright footer text"));
  assert.ok(!stripped.includes("On this page"));
  const scoped = stripChromeHtml(page, { scoped: true });
  assert.ok(scoped.includes("Title heading"));

  // A quote that exists only inside dropped chrome still matches (matching is
  // unchanged) and the excerpt falls back to the matched text, so the quoted
  // sentence is never lost.
  const navPage = html("<nav>Nav-only quoted sentence lives here.</nav><p>body</p>");
  const navTexts = htmlMatchTexts(navPage);
  const navQ = "Nav-only quoted sentence lives here.";
  const navHit = matchQuote(navTexts, navQ);
  assert.equal(navHit.rendering, "html");
  assert.equal(excerptBaseText(navTexts, navQ, navHit.text), navHit.text);
  assert.ok(navHit.text.includes(navQ));
});

test("excerpt chrome: GitHub blob file header (sticky header, size banner, per-file History link) is dropped", () => {
  const page = html(
    '<main><div id="StickyHeader" class="StickyHeader__WXzXSk"><nav id="repos-header-breadcrumb"><a href="#">evals</a></nav>' +
      '<h1 id="file-name-id" class="filenameHeading__MTKryR">README.md</h1><button>Blame</button></div>' +
      '<div class="d-flex flex-column border rounded-2 tmp-mb-3"><h2 class="sr-only">Latest commit</h2>' +
      '<a data-component="LinkButton" href="/openai/evals/commits/main/README.md">History</a></div>' +
      '<div class="d-flex flex-row"><div class="container blobContainer__ds2DJS">' +
      '<div class="react-code-size-details-banner codeSizeDetails__TwyI5R"><span>101 lines (60 loc) · 6.31 KB</span></div>' +
      '<div id="repos-sticky-header" class="react-blob-view-header-sticky stickyHeader__iOrrW6">' +
      '<h1 id="sticky-file-name-id">README.md</h1><a data-component="LinkButton" href="https://github.com/openai/evals/raw/refs/heads/main/README.md" data-testid="raw-button">Raw</a>' +
      "<span>101 lines (60 loc) · 6.31 KB</span></div>" +
      "<article class=\"markdown-body\"><h1>OpenAI Evals</h1><p>Lead. The quoted sentence sits in the file body. Tail.</p></article>" +
      "</div></div></main>",
  );
  const q = "The quoted sentence sits in the file body.";
  const texts = htmlMatchTexts(page);
  const hit = matchQuote(texts, q);
  assert.equal(hit.rendering, "html");
  const base = excerptBaseText(texts, q, hit.text);
  assert.ok(base.includes(q), "excerpt base still contains the quote");
  assert.ok(base.includes("OpenAI Evals"), "the file's own heading is article content");
  for (const chrome of ["README.md", "History", "Raw", "Blame", "101 lines (60 loc)"]) {
    assert.ok(!base.includes(chrome), `GitHub blob header chrome leaked: ${chrome}`);
  }

  // A repo-level commit-count link is not the per-file History action and stays.
  const repoPage = html(
    '<main><a data-component="LinkButton" href="/openai/evals/commits/main/">691 Commits</a>' +
      "<p>The quoted sentence sits in the repository landing copy.</p></main>",
  );
  const repoQ = "The quoted sentence sits in the repository landing copy.";
  const repoTexts = htmlMatchTexts(repoPage);
  const repoHit = matchQuote(repoTexts, repoQ);
  const repoBase = excerptBaseText(repoTexts, repoQ, repoHit.text);
  assert.ok(repoBase.includes("691 Commits"), "a repository-level history link is not file-header chrome");
});

test("excerpt chrome: AWS docs banner and breadcrumbs before div#main-content are dropped", () => {
  const page = html(
    '<body class="awsdocs"><div class="awsdocs-container">' +
      '<p><a href="built-in-evaluators-overview.md">View a markdown version of this page</a></p>' +
      "<awsdocs-header></awsdocs-header>" +
      '<div id="main"><div id="breadcrumbs" class="breadcrumb"><a href="/index.html">Documentation</a>' +
      '<a href="/bedrock-agentcore/index.html">Amazon Web Services</a><a href="what-is.html">Developer Guide</a></div>' +
      '<div id="main-content" class="awsui-util-container"><div id="main-col-body"><h1 class="topictitle">Built-in evaluators</h1>' +
      "<p>Lead sentence. The AWS quoted sentence must be found here. Tail sentence.</p></div></div></div></div></body>",
  );
  const q = "The AWS quoted sentence must be found here.";
  const texts = htmlMatchTexts(page);
  const hit = matchQuote(texts, q);
  assert.equal(hit.rendering, "html");
  const base = excerptBaseText(texts, q, hit.text);
  assert.ok(base.includes(q), "excerpt base still contains the quote");
  assert.ok(base.includes("Built-in evaluators"), "the page title inside #main-content is content");
  for (const chrome of ["View a markdown version", "Documentation", "Amazon Web Services", "Developer Guide"]) {
    assert.ok(!base.includes(chrome), `AWS docs banner chrome leaked: ${chrome}`);
  }
});

test("fetch-sources: excerpt drops page chrome around the quote; a chrome-only quote still writes its sentence", async () => {
  const page = html(
    '<header><nav>Site banner Docs Blog Pricing</nav><button>Copy page</button></header>' +
      '<div role="region" aria-label="Skip to main content"><a class="skipToContent_x">Skip to main content</a></div>' +
      "<main><aside>On this page Overview Next steps</aside>" +
      "<p>Lead in. The body quote sentence must be found by Ctrl-F. Lead out.</p></main>" +
      "<footer>Copyright footer text</footer>",
  );
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(page);
    },
    async (base) => {
      const url = `${base}/page`;
      const dir = makeContentDir([
        { id: "s-body", url, quote: "The body quote sentence must be found by Ctrl-F" },
        { id: "s-nav", url, quote: "Site banner Docs Blog Pricing" },
      ]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        const body = excerptOf(dir, "s-body");
        assert.ok(body.excerpt.includes("The body quote sentence must be found by Ctrl-F"));
        for (const chrome of ["Site banner", "Copy page", "On this page", "Skip to main content", "Copyright footer text"]) {
          assert.ok(!body.excerpt.includes(chrome), `chrome leaked into s-body excerpt: ${chrome}`);
        }
        const nav = excerptOf(dir, "s-nav");
        assert.ok(nav.excerpt.includes("Site banner Docs Blog Pricing"), "fallback keeps the quoted sentence");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("hidden-DOM: hidden-only matches are rejected with the container kind named; visible, <details> and class-hidden still match", () => {
  const page = html(
    "<p>The visible sentence is rendered.</p>" +
      "<details><summary>More</summary><p>The details sentence is rendered text.</p></details>" +
      "<template><p>The template sentence is hidden.</p></template>" +
      "<noscript>The noscript sentence is hidden.</noscript>" +
      '<div style="display:none">The display-none sentence is hidden.</div>' +
      '<div style="visibility: hidden">The visibility-hidden sentence is hidden.</div>' +
      "<section hidden>The hidden-attribute sentence is hidden.</section>" +
      '<div class="hidden">The class-hidden sentence cannot be seen without a browser.</div>',
  );
  const texts = htmlMatchTexts(page);
  const hit = (q) => matchQuote(texts, q);
  assert.deepEqual(hit("The visible sentence is rendered."), {
    rendering: "html",
    variant: "block-inline",
    text: texts[0].text,
  });
  for (const q of [
    "The details sentence is rendered text.", // <details> expands on click: rendered text
    "The class-hidden sentence cannot be seen without a browser.", // documented limit
  ]) {
    assert.equal(hit(q)?.rendering, "html", q);
    assert.equal(hit(q)?.hiddenOnly, undefined, q);
  }
  const containers = [
    ["The template sentence is hidden.", "template"],
    ["The noscript sentence is hidden.", "noscript"],
    ["The display-none sentence is hidden.", "display:none"],
    ["The visibility-hidden sentence is hidden.", "visibility:hidden"],
    ["The hidden-attribute sentence is hidden.", "hidden"],
  ];
  for (const [q, kind] of containers) {
    assert.deepEqual(hit(q), { rendering: null, hiddenOnly: kind }, q);
  }

  // <head> text is hidden-only too
  const headTexts = htmlMatchTexts("<html><head><title>Title sentence in head.</title></head><body><p>body</p></body></html>");
  assert.deepEqual(matchQuote(headTexts, "Title sentence in head."), { rendering: null, hiddenOnly: "head" });

  // the same quote in a hidden container AND the visible body passes (visible wins)
  const bothTexts = htmlMatchTexts(
    html("<template><p>Duplicated sentence body.</p></template><p>Duplicated sentence body.</p>"),
  );
  assert.equal(matchQuote(bothTexts, "Duplicated sentence body.").rendering, "html");
  assert.equal(matchQuote(bothTexts, "Duplicated sentence body.").hiddenOnly, undefined);

  // <script> bodies stay dropped everywhere: not a match at all (fail-safe)
  const scriptTexts = htmlMatchTexts("<p>body</p><script>var scriptOnly = 'script quote sentence';</script>");
  assert.equal(matchQuote(scriptTexts, "script quote sentence"), null);
});

test("hidden-DOM: stripHiddenHtml / visibleHtmlTexts / hiddenOnlyLine shape", () => {
  const page =
    '<div><p>keep</p><div style="display: none"><span>drop me</span><div>nested drop</div></div><p>also keep</p></div>' +
    '<span data-x="a" aria-hidden="true">aria-hidden stays (not dropped)</span>';
  const reduced = stripHiddenHtml(page);
  assert.ok(!reduced.includes("drop me") && !reduced.includes("nested drop"), reduced);
  assert.ok(reduced.includes("keep") && reduced.includes("also keep"), reduced);
  assert.equal(stripHtml(page, "block-inline").includes("drop me"), true, "full text still includes hidden text");
  const vis = visibleHtmlTexts(page);
  assert.ok(!vis.blockInline.includes("drop me") && !vis.everyTag.includes("drop me"));
  // per-kind stripping drops only the requested container kind
  const kindsPage = '<p>keep</p><template><p>tpl sentence</p></template><div style="display:none">dn sentence</div>';
  assert.ok(stripHiddenHtml(kindsPage, ["display:none"]).includes("tpl sentence"));
  assert.ok(!stripHiddenHtml(kindsPage, ["display:none"]).includes("dn sentence"));
  assert.ok(!stripHiddenHtml(kindsPage, ["template"]).includes("tpl sentence"));
  assert.ok(stripHiddenHtml(kindsPage, ["template"]).includes("dn sentence"));
  assert.equal(hiddenOnlyLine({ id: "x", hidden_only: "template" }), "x | quote-missing (hidden-only: template)");
  assert.equal(hiddenOnlyLine({ id: "x" }), null);
  assert.equal(hiddenOnlyLine({ id: "x", hidden_only: null }), null);
});

test("fetch-sources: hidden-only quotes are quote-missing (exit 1, never written, container named); visible, <details> and duplicate-in-both quotes pass", async () => {
  const page = html(
    "<p>This sentence is rendered for the reader.</p>" +
      "<details><summary>More</summary><p>This sentence sits in an open details block.</p></details>" +
      '<div style="display:none">This sentence sits in a display-none panel.</div>' +
      "<template><p>This sentence sits in a template.</p></template>" +
      "<template><p>This sentence is both hidden and visible.</p></template><p>This sentence is both hidden and visible.</p>",
  );
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(page);
    },
    async (base) => {
      const url = `${base}/page`;
      const dir = makeContentDir([
        { id: "s-visible", url, quote: "This sentence is rendered for the reader" },
        { id: "s-details", url, quote: "This sentence sits in an open details block" },
        { id: "s-both", url, quote: "This sentence is both hidden and visible" },
        { id: "s-display", url, quote: "This sentence sits in a display-none panel" },
        { id: "s-template", url, quote: "This sentence sits in a template" },
      ]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 1, r.stdout + r.stderr);
        for (const id of ["s-visible", "s-details", "s-both"]) {
          assert.ok(r.lines.includes(`${id} | ${url} | 200 | ok | ${TODAY}`), r.stdout);
        }
        for (const id of ["s-display", "s-template"]) {
          assert.ok(r.lines.includes(`${id} | ${url} | 200 | quote-missing | ${TODAY}`), r.stdout);
        }
        assert.ok(r.lines.includes("s-display | quote-missing (hidden-only: display:none)"), r.stdout);
        assert.ok(r.lines.includes("s-template | quote-missing (hidden-only: template)"), r.stdout);
        assert.ok(!r.lines.some((l) => l.includes("s-visible") && l.includes("hidden-only")), r.stdout);
        assert.match(r.stdout, /fetch-sources: written 3 \/ unchanged 0 \/ kept-old 2 \(s-display, s-template\)/);
        for (const id of ["s-visible", "s-details", "s-both"]) {
          const ex = excerptOf(dir, id);
          assert.equal(ex.rendering, "html");
          assert.equal("hidden_suspect" in ex, false);
        }
        assert.equal(existsSync(join(dir, ".sources", "s-display.json")), false);
        assert.equal(existsSync(join(dir, ".sources", "s-template.json")), false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("verify-sources: hidden-only quote is quote-missing (exit 1), prints `(hidden-only: display:none)` and stays read-only", async () => {
  const page = html(
    '<p>Rendered sentence stays visible.</p><div style="display:none">Panel-only sentence is hidden.</div>',
  );
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(page);
    },
    async (base) => {
      const url = `${base}/page`;
      const dir = makeContentDir([
        { id: "s-visible", url, quote: "Rendered sentence stays visible" },
        { id: "s-hidden", url, quote: "Panel-only sentence is hidden" },
      ]);
      try {
        const before = hashTree(dir);
        const r = await runScript(VERIFY_SOURCES, dir);
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.ok(r.lines.includes(`s-visible | ${url} | 200 | ok | ${TODAY}`), r.stdout);
        assert.ok(r.lines.includes(`s-hidden | ${url} | 200 | quote-missing | ${TODAY}`), r.stdout);
        assert.ok(r.lines.includes("s-hidden | quote-missing (hidden-only: display:none)"), r.stdout);
        assert.ok(!r.lines.some((l) => l.includes("s-visible") && l.includes("hidden-only")), r.stdout);
        assert.match(r.stdout, /verify-sources: 2 sources — 1 ok, 1 quote-missing, 0 http-error, 0 network-error — exit 1/);
        assert.match(r.stdout, /verify-sources: failed ids: s-hidden/);
        assert.equal(hashTree(dir), before, "verify-sources must never write to the content dir");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

// ── B5: deterministic rendering selection + idempotent fetch-sources ─────────

const BLOB_QUOTE = 'Licensed under the Apache License, Version 2.0 (the "License");';
const BLOB_RENDERED = readFileSync(join(HERE, "fixtures", "github-blob", "rendered.html"), "utf8");
const BLOB_JSON_ONLY = readFileSync(join(HERE, "fixtures", "github-blob", "json-only.html"), "utf8");
const BLOB_SPAN_SPLIT = readFileSync(join(HERE, "fixtures", "github-blob", "reactive-span-split.html"), "utf8");
// The real terminal-bench LICENSE quote: line 2 of the file, wrapped in
// syntax-highlight <span>s by current GitHub markup.
const SPAN_SPLIT_QUOTE = "Version 2.0, January 2004";

// Serves `bodies` round-robin: one body per request, alternating on repeat.
function blobServer(bodies) {
  let i = 0;
  return (req, res) => {
    const body = bodies[i++ % bodies.length];
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(body);
  };
}

test("rendering order: fixed priority html -> pdf -> discourse-md -> script-payload (first match wins)", () => {
  const q = "the fixed priority sentence";
  const script = { rendering: "script-payload", variant: "blob-json-only", text: `prefix ${q} suffix` };
  const discourse = { rendering: "discourse-md", variant: "md", text: `prefix ${q} suffix` };
  const pdf = { rendering: "pdf", variant: "layout", text: `prefix ${q} suffix` };
  // discourse-md beats script-payload regardless of array order
  assert.equal(matchQuote([script, discourse], q).rendering, "discourse-md");
  assert.equal(matchQuote([discourse, script], q).rendering, "discourse-md");
  // pdf beats discourse-md and script-payload
  assert.equal(matchQuote([script, discourse, pdf], q).rendering, "pdf");
  assert.equal(matchQuote([pdf, script, discourse], q).rendering, "pdf");
  // html beats every later rendering even when the payload also carries the quote
  const htmlTexts = htmlMatchTexts(html(`<p>${q}</p>`));
  assert.equal(matchQuote([script, discourse, ...htmlTexts], q).rendering, "html");
});

test("fetch-sources: GitHub blob rendering follows the page bytes, not request order (rendered lines vs JSON-only)", async () => {
  // Same URL, two page shapes, served first-request-first in both orders.
  for (const bodies of [
    [BLOB_RENDERED, BLOB_JSON_ONLY],
    [BLOB_JSON_ONLY, BLOB_RENDERED],
  ]) {
    await withServer(blobServer(bodies), async (base) => {
      const url = `${base}/harbor-framework/terminal-bench-1/blob/main/LICENSE`;
      for (const body of bodies) {
        const dir = makeContentDir([{ id: "s-blob", url, quote: BLOB_QUOTE }]);
        try {
          const r = await runScript(FETCH_SOURCES, dir);
          assert.equal(r.status, 0, r.stdout + r.stderr);
          assert.match(r.stdout, /fetch-sources: written 1 \/ unchanged 0 \/ kept-old 0/);
          const ex = excerptOf(dir, "s-blob");
          assert.equal(ex.url, url);
          assert.ok(ex.excerpt.includes(BLOB_QUOTE), ex.excerpt);
          if (body === BLOB_RENDERED) {
            assert.equal(ex.rendering, "html");
            assert.equal("variant" in ex, false, "script-payload must never be recorded when the html rendering matches");
          } else {
            assert.equal(ex.rendering, "script-payload");
            assert.equal(ex.variant, "blob-json-only");
            // the window is cut from rawLines (the file's text), never from the payload start
            assert.ok(ex.excerpt.startsWith("Apache License Version 2.0, January 2004"), ex.excerpt);
            assert.equal(ex.excerpt.includes("copilotSpacesEnabled"), false, ex.excerpt);
          }
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    });
  }
});

test("fetch-sources: re-run on unchanged pages preserves fetchedAt, leaves bytes intact and reports unchanged", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(req.url === "/json-only" ? BLOB_JSON_ONLY : BLOB_RENDERED);
    },
    async (base) => {
      const dir = makeContentDir([
        { id: "s-rendered", url: `${base}/blob/main/LICENSE`, quote: BLOB_QUOTE },
        { id: "s-json-only", url: `${base}/json-only`, quote: BLOB_QUOTE },
      ]);
      try {
        const first = await runScript(FETCH_SOURCES, dir);
        assert.equal(first.status, 0, first.stdout + first.stderr);
        assert.match(first.stdout, /fetch-sources: written 2 \/ unchanged 0 \/ kept-old 0/);
        // age both excerpts so a rewrite would be observable
        for (const id of ["s-rendered", "s-json-only"]) {
          const ex = excerptOf(dir, id);
          ex.fetchedAt = "2020-01-01";
          writeFileSync(join(dir, ".sources", `${id}.json`), JSON.stringify(ex, null, 2) + "\n");
        }
        const before = hashTree(dir);
        const second = await runScript(FETCH_SOURCES, dir);
        assert.equal(second.status, 0, second.stdout + second.stderr);
        assert.match(second.stdout, /fetch-sources: written 0 \/ unchanged 2 \/ kept-old 0/);
        assert.equal(hashTree(dir), before, "unchanged excerpts must be left byte-identical");
        assert.equal(excerptOf(dir, "s-rendered").fetchedAt, "2020-01-01");
        assert.equal(excerptOf(dir, "s-rendered").rendering, "html");
        assert.equal(excerptOf(dir, "s-json-only").fetchedAt, "2020-01-01");
        assert.equal(excerptOf(dir, "s-json-only").rendering, "script-payload");
        assert.equal(excerptOf(dir, "s-json-only").variant, "blob-json-only");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("fetch-sources: a re-run that would flip the rendering rewrites the excerpt and reports written", async () => {
  let shape = "html";
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(shape === "json-only" ? BLOB_JSON_ONLY : BLOB_RENDERED);
    },
    async (base) => {
      const url = `${base}/blob/main/LICENSE`;
      const dir = makeContentDir([{ id: "s-blob", url, quote: BLOB_QUOTE }]);
      try {
        const first = await runScript(FETCH_SOURCES, dir);
        assert.equal(first.status, 0, first.stdout + first.stderr);
        assert.match(first.stdout, /written 1 \/ unchanged 0 \/ kept-old 0/);
        const ex = excerptOf(dir, "s-blob");
        assert.equal(ex.rendering, "html");
        ex.fetchedAt = "2020-01-01";
        writeFileSync(join(dir, ".sources", "s-blob.json"), JSON.stringify(ex, null, 2) + "\n");

        // html -> script-payload (JSON-only page bytes) rewrites
        shape = "json-only";
        const second = await runScript(FETCH_SOURCES, dir);
        assert.equal(second.status, 0, second.stdout + second.stderr);
        assert.match(second.stdout, /written 1 \/ unchanged 0 \/ kept-old 0/);
        const flipped = excerptOf(dir, "s-blob");
        assert.equal(flipped.rendering, "script-payload");
        assert.equal(flipped.variant, "blob-json-only");
        assert.equal(flipped.fetchedAt, TODAY);
        assert.ok(flipped.excerpt.includes(BLOB_QUOTE));

        // script-payload -> html (rendered page bytes) rewrites back, variant gone
        shape = "html";
        const third = await runScript(FETCH_SOURCES, dir);
        assert.equal(third.status, 0, third.stdout + third.stderr);
        assert.match(third.stdout, /written 1 \/ unchanged 0 \/ kept-old 0/);
        const back = excerptOf(dir, "s-blob");
        assert.equal(back.rendering, "html");
        assert.equal("variant" in back, false);
        assert.ok(back.excerpt.includes(BLOB_QUOTE));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("fetch-sources: an excerpt that lacks the quote, has a stale variant or no fetchedAt is rewritten", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(BLOB_RENDERED);
    },
    async (base) => {
      const url = `${base}/blob/main/LICENSE`;
      const dir = makeContentDir([
        { id: "s-stale-excerpt", url, quote: BLOB_QUOTE },
        { id: "s-stale-variant", url, quote: BLOB_QUOTE },
        { id: "s-no-date", url, quote: BLOB_QUOTE },
      ]);
      try {
        const first = await runScript(FETCH_SOURCES, dir);
        assert.equal(first.status, 0, first.stdout + first.stderr);
        const good = excerptOf(dir, "s-stale-excerpt");
        writeFileSync(
          join(dir, ".sources", "s-stale-excerpt.json"),
          JSON.stringify({ ...good, excerpt: "stale excerpt without the sentence" }, null, 2) + "\n",
        );
        writeFileSync(
          join(dir, ".sources", "s-stale-variant.json"),
          JSON.stringify({ ...good, variant: "block-inline" }, null, 2) + "\n",
        );
        const { fetchedAt, ...noDate } = good;
        writeFileSync(join(dir, ".sources", "s-no-date.json"), JSON.stringify(noDate, null, 2) + "\n");

        const second = await runScript(FETCH_SOURCES, dir);
        assert.equal(second.status, 0, second.stdout + second.stderr);
        assert.match(second.stdout, /written 3 \/ unchanged 0 \/ kept-old 0/);
        assert.equal("variant" in excerptOf(dir, "s-stale-variant"), false);
        assert.equal(excerptOf(dir, "s-no-date").fetchedAt, TODAY);
        assert.ok(excerptOf(dir, "s-stale-excerpt").excerpt.includes(BLOB_QUOTE));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

// ── B6: blob-json-only means JSON-only; blob-rendered-span-split; rawLines window ──

test("githubBlobVariant: blob-json-only only when the page carries no rendered lines", () => {
  // Current GitHub markup: rendered react-file-line cells AND the payload -> the
  // payload winning is a span-split match, not a JSON-only page.
  assert.equal(githubBlobVariant(BLOB_SPAN_SPLIT), "blob-rendered-span-split");
  assert.equal(githubBlobVariant(BLOB_RENDERED), "blob-rendered-span-split");
  // JSON-only shell: payload with no rendered line markup.
  assert.equal(githubBlobVariant(BLOB_JSON_ONLY), "blob-json-only");
  // Line markers that appear only INSIDE the payload's file text are not rendered lines.
  const fakeMarkup = html(
    '<div id="blob-code-view">Loading…</div><script type="application/json" data-target="react-app.embeddedData">' +
      '{"payload":{"codeViewBlobLayoutRoute.StyledBlob":{"rawLines":["<td data-line-number=\\"1\\">x</td>","<td class=\\"blob-code-inner\\">y</td>"]}}}' +
      "</script>",
  );
  assert.equal(githubBlobVariant(fakeMarkup), "blob-json-only");
  // A page without the blob payload carries no blob variant at all.
  assert.equal(githubBlobVariant(html("<p>hello</p>")), null);
  // Each of the three rendered-line markers alone counts as rendered lines.
  for (const markup of [
    '<td data-line-number="2">x</td>',
    '<div class="react-file-line html-div">x</div>',
    '<td class="blob-code blob-code-inner">x</td>',
  ]) {
    const page = html(
      `${markup}<script type="application/json">{"payload":{"codeViewBlobLayoutRoute.StyledBlob":{"rawLines":["x"]}}}</script>`,
    );
    assert.equal(githubBlobVariant(page), "blob-rendered-span-split", markup);
  }
});

test("reactive span-split fixture: inline spans match block-inline, fail every-tag, so the payload wins", () => {
  const q = normaliseQuote(SPAN_SPLIT_QUOTE);
  const texts = htmlMatchTexts(BLOB_SPAN_SPLIT);
  const byVariant = (v) => texts.find((t) => t.rendering === "html" && t.variant === v).text;
  assert.ok(byVariant("block-inline").includes(q), "block-inline should render Version 2.0, January 2004");
  assert.equal(byVariant("every-tag").includes(q), false, "every-tag splits `</span>,` into ` ,`");
  assert.ok(byVariant("visible-block-inline").includes(q));
  assert.equal(byVariant("visible-every-tag").includes(q), false);
  // Therefore the html gate cannot pass and the payload is what matches.
  assert.equal(matchQuote(texts, SPAN_SPLIT_QUOTE), null);
});

test("githubRawLinesText: extracts the payload's rawLines as file text, null without rawLines", () => {
  assert.equal(
    githubRawLinesText(BLOB_SPAN_SPLIT),
    "Apache License Version 2.0, January 2004 http://www.apache.org/licenses/",
  );
  assert.equal(githubRawLinesText(BLOB_JSON_ONLY), "Apache License Version 2.0, January 2004 Licensed under the Apache License, Version 2.0 (the \"License\");");
  assert.equal(githubRawLinesText(BLOB_RENDERED), "Apache License Version 2.0, January 2004 Licensed under the Apache License, Version 2.0 (the \"License\");");
  assert.equal(githubRawLinesText(html("<p>no payload here</p>")), null);
  assert.equal(githubRawLinesText(html('<script type="application/json">{"rawLines": []}</script>')), null);
});

test("fetch-sources: span-split GitHub blob page records script-payload / blob-rendered-span-split with a rawLines window", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(BLOB_SPAN_SPLIT);
    },
    async (base) => {
      const url = `${base}/harbor-framework/terminal-bench-1/blob/main/LICENSE`;
      const dir = makeContentDir([{ id: "s-blob", url, quote: SPAN_SPLIT_QUOTE }]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.match(r.stdout, /fetch-sources: written 1 \/ unchanged 0 \/ kept-old 0/);
        const ex = excerptOf(dir, "s-blob");
        assert.equal(ex.rendering, "script-payload");
        assert.equal(ex.variant, "blob-rendered-span-split");
        assert.ok(ex.excerpt.includes(SPAN_SPLIT_QUOTE), ex.excerpt);
        // The ±200 window is cut from rawLines: it opens on the file's text, never on
        // the embedded config JSON ("copilotSpacesEnabled":false,…).
        assert.equal(ex.excerpt, "Apache License Version 2.0, January 2004 http://www.apache.org/licenses/");
        assert.equal(ex.excerpt.includes("copilotSpacesEnabled"), false, ex.excerpt);
        assert.equal(ex.excerpt.includes("rawLines"), false, ex.excerpt);

        // Idempotence: re-run on the unchanged span-split excerpt -> unchanged, bytes intact.
        ex.fetchedAt = "2020-01-01";
        writeFileSync(join(dir, ".sources", "s-blob.json"), JSON.stringify(ex, null, 2) + "\n");
        const before = hashTree(dir);
        const again = await runScript(FETCH_SOURCES, dir);
        assert.equal(again.status, 0, again.stdout + again.stderr);
        assert.match(again.stdout, /fetch-sources: written 0 \/ unchanged 1 \/ kept-old 0/);
        assert.equal(hashTree(dir), before, "an unchanged blob-rendered-span-split excerpt must be left byte-identical");
        assert.equal(excerptOf(dir, "s-blob").variant, "blob-rendered-span-split");
        assert.equal(excerptOf(dir, "s-blob").fetchedAt, "2020-01-01");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
